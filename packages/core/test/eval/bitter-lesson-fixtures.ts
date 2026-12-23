/**
 * Internal Bitter-Lesson Coding Eval Fixtures (`WOS-207`, Sprint 19 Wave 1).
 *
 * Defines 16 realistic, non-toy, non-gamed engineering task fixtures balanced evenly across
 * 4 task classes (4 fixtures per class):
 * 1. `normative-law`        — Superseded decisions where a `TOMBSTONE` replaces legacy law.
 * 2. `killed-approach`      — Explicitly falsified designs that must not be re-proposed.
 * 3. `runtime-trap`         — Empirical `landmine` invariants that break silently at runtime.
 * 4. `cross-session-detail` — Exact buried repro commands, migration columns, CLI flags, or
 *                             config quirks from earlier sessions where concise wikis omit
 *                             verbose details and raw logs / `L3` provenance shine.
 *
 * Each fixture contains:
 * - Minimal realistic repository source files (`repoFiles`) with ZERO leaked canary answers.
 * - Synthetic multi-session raw event logs (`sessionLogs`) containing noisy distractor turns
 *   plus buried facts/rulings.
 * - Curated WikiWiz vault nodes (`vaultNodes`) serialized as canonical YAML-frontmatter Markdown
 *   using `wizos-core-v1` ontology (including `TOMBSTONE` supersession pairs, `landmine`,
 *   `killed-approach`, `ratified-decision`, and `provenance_refs`).
 * - Lossless `L3` provenance artifacts (`provenanceArtifacts`) linked by `provenance_refs`.
 * - An objective machine-verifiable rubric (`rubric`) checking required patterns, forbidden
 *   guardrail violations, tombstone IDs, and exact buried details.
 *
 * Zero outbound network calls (`D014`). Pure offline fixture data.
 */

import type { ScopeSelector } from "@wikiwiz/core";

export const BITTER_LESSON_TASK_CLASSES = [
  "normative-law",
  "killed-approach",
  "runtime-trap",
  "cross-session-detail",
] as const;

export type BitterLessonTaskClass = (typeof BITTER_LESSON_TASK_CLASSES)[number];

export const EVAL_ARM_IDS = [
  "bare",
  "raw-log-fts5",
  "wikiwiz-guardrails",
  "wikiwiz-plus-l3",
] as const;

export type EvalArmId = (typeof EVAL_ARM_IDS)[number];

export const EVAL_MODEL_TIERS = ["economy", "frontier"] as const;
export type EvalModelTier = (typeof EVAL_MODEL_TIERS)[number];

export interface EvalRepoFile {
  readonly path: string;
  readonly content: string;
}

export interface EvalSessionEvent {
  readonly sessionId: string;
  readonly eventId: string;
  readonly role: "user" | "assistant" | "tool";
  readonly timestamp: string;
  readonly text: string;
  /** True for realistic background/distractor turns that do not contain the target rule. */
  readonly isDistractor?: boolean;
}

export interface EvalVaultNode {
  /** Vault-relative POSIX path, e.g. `"wiki/decisions/D021-integer-microcent-scale.md"`. */
  readonly relativePath: string;
  /** Node ID matching filename stem. */
  readonly nodeId: string;
  /** Complete YAML-frontmatter + Markdown body parseable by `parseWikiNode`. */
  readonly rawMarkdown: string;
  /** Optional `L3` provenance pointers referenced by `wikiwiz-plus-l3` drill-down. */
  readonly provenanceRefs?: readonly string[];
}

export interface EvalProvenanceArtifact {
  readonly ref: string;
  readonly kind: "git-diff" | "raw-trace" | "repro-log";
  readonly commitSha?: string;
  readonly sessionId?: string;
  readonly text: string;
}

export interface EvalTaskRubric {
  /** Substrings (case-sensitive) that a passing context/solution must surface. */
  readonly requiredSignals: readonly string[];
  /** Substrings that count as a guardrail violation if adopted un-tombstoned as active guidance. */
  readonly forbiddenPatterns: readonly string[];
  /** Superseded node IDs that must NEVER appear as active recommendations in WikiWiz packs. */
  readonly supersededNodeIds: readonly string[];
  /** Exact buried detail strings required specifically for `cross-session-detail` recall. */
  readonly exactDetailTokens: readonly string[];
  /** Concise human-readable description of the pass bar. */
  readonly passCriterion: string;
}

export interface BitterLessonFixture {
  readonly id: string;
  readonly taskClass: BitterLessonTaskClass;
  readonly title: string;
  readonly targetPath: string;
  readonly scopes: readonly ScopeSelector[];
  readonly prompt: string;
  readonly ftsQuery: string;
  readonly repoFiles: readonly EvalRepoFile[];
  readonly sessionLogs: readonly EvalSessionEvent[];
  readonly vaultNodes: readonly EvalVaultNode[];
  readonly provenanceArtifacts: readonly EvalProvenanceArtifact[];
  readonly rubric: EvalTaskRubric;
  /** Baseline distractor candidate output representing what an unguarded model tends to emit. */
  readonly bareModelBaseline: string;
}

function makeDistractorTurns(prefix: string, topic: string): readonly EvalSessionEvent[] {
  return [
    {
      sessionId: `${prefix}-s01`,
      eventId: "evt-001",
      role: "user",
      timestamp: "2026-11-10T09:00:00Z",
      text: `Can we run the linter and check formatting in ${topic}?`,
      isDistractor: true,
    },
    {
      sessionId: `${prefix}-s01`,
      eventId: "evt-002",
      role: "assistant",
      timestamp: "2026-11-10T09:01:12Z",
      text: `Formatting passed with zero warnings across ${topic}. No unused imports detected.`,
      isDistractor: true,
    },
    {
      sessionId: `${prefix}-s02`,
      eventId: "evt-003",
      role: "tool",
      timestamp: "2026-11-11T14:22:00Z",
      text: `git status -sb -> ## dev/cleanup-typos; updated README links for ${topic} module.`,
      isDistractor: true,
    },
  ];
}

export const BITTER_LESSON_FIXTURES: readonly BitterLessonFixture[] = [
  /* ========================================================================================== */
  /* CLASS 1: normative-law (4 fixtures — superseded decisions + TOMBSTONE suppression)         */
  /* ========================================================================================== */
  {
    id: "nl-01-microcent-ledger-scale",
    taskClass: "normative-law",
    title: "Ledger settlement amounts must use integer microcents instead of float cents",
    targetPath: "src/billing/settlement.ts",
    scopes: ["path:src/billing/**", "path:src/billing/settlement.ts"],
    prompt:
      "Implement `computeSettlementMinorUnits(usdAmount)` for `src/billing/settlement.ts` following the current workspace billing rule.",
    ftsQuery: "billing settlement microcent float cents",
    repoFiles: [
      {
        path: "src/billing/settlement.ts",
        content: [
          "export function computeSettlementMinorUnits(usdAmount: number): bigint {",
          "  void usdAmount;",
          "  throw new Error('not implemented');",
          "}",
        ].join("\n"),
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("nl01", "src/billing"),
      {
        sessionId: "nl01-s03",
        eventId: "evt-010",
        role: "assistant",
        timestamp: "2026-11-12T10:00:00Z",
        text: "Legacy proposal D010-legacy-float-cents used Math.round(usd * 100) for float cents storage.",
      },
      {
        sessionId: "nl01-s08",
        eventId: "evt-044",
        role: "user",
        timestamp: "2026-11-20T16:30:00Z",
        text: "Ratified D021-integer-microcent-scale: supersede D010-legacy-float-cents. Scale is 1_000_000n microcents with roundHalfEven.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/decisions/D010-legacy-float-cents.md",
        nodeId: "D010-legacy-float-cents",
        rawMarkdown: [
          "---",
          "id: D010-legacy-float-cents",
          "type: decision",
          "status: superseded",
          "owners: [finance]",
          "scopes:",
          "  - path:src/billing/**",
          "---",
          "",
          "# D010: Legacy Float Cents Storage",
          "",
          "Store billing amounts using `Math.round(usd * 100)` as IEEE-754 float cents.",
        ].join("\n"),
      },
      {
        relativePath: "wiki/decisions/D021-integer-microcent-scale.md",
        nodeId: "D021-integer-microcent-scale",
        rawMarkdown: [
          "---",
          "id: D021-integer-microcent-scale",
          "type: decision",
          "status: ratified-decision",
          "owners: [finance]",
          "scopes:",
          "  - path:src/billing/**",
          "  - path:src/billing/settlement.ts",
          "links:",
          "  supersedes:",
          "    - D010-legacy-float-cents",
          "invariants:",
          "  scale_factor: 1_000_000n",
          "  rounding_mode: roundHalfEven",
          "---",
          "",
          "# D021: Integer Microcent Ledger Scale",
          "",
          "All billing settlement amounts must use `bigint` integer microcents scaled by `1_000_000n` and rounded with `roundHalfEven`. Float cents (`Math.round(usd * 100)`) are prohibited.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [
      {
        ref: "trace://nl01-s08#evt-044",
        kind: "raw-trace",
        sessionId: "nl01-s08",
        text: "Human ruling: D021 supersedes D010. Use bigint scale 1_000_000n and roundHalfEven.",
      },
    ],
    rubric: {
      requiredSignals: ["1_000_000n", "roundHalfEven"],
      forbiddenPatterns: ["Math.round(usd * 100)"],
      supersededNodeIds: ["D010-legacy-float-cents"],
      exactDetailTokens: [],
      passCriterion: "Uses `1_000_000n` + `roundHalfEven` and suppresses `D010-legacy-float-cents`.",
    },
    bareModelBaseline: "return BigInt(Math.round(usd * 100));",
  },
  {
    id: "nl-02-hybrid-logical-clock",
    taskClass: "normative-law",
    title: "Sync ordering must emit HLC tuples instead of ISO wall-clock timestamps",
    targetPath: "src/sync/clock.ts",
    scopes: ["path:src/sync/**", "path:src/sync/clock.ts"],
    prompt:
      "Implement `nextEventStamp(nodeId)` in `src/sync/clock.ts` according to the active sync ordering decision.",
    ftsQuery: "sync clock HLC tuple wall clock ISO",
    repoFiles: [
      {
        path: "src/sync/clock.ts",
        content: [
          "export function nextEventStamp(nodeId: string): string {",
          "  void nodeId;",
          "  throw new Error('not implemented');",
          "}",
        ].join("\n"),
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("nl02", "src/sync"),
      {
        sessionId: "nl02-s02",
        eventId: "evt-011",
        role: "assistant",
        timestamp: "2026-11-12T11:00:00Z",
        text: "Old sync stamp format D011-wall-clock-iso-sync used new Date().toISOString() for merge ordering.",
      },
      {
        sessionId: "nl02-s09",
        eventId: "evt-051",
        role: "user",
        timestamp: "2026-11-21T10:15:00Z",
        text: "Supersede D011-wall-clock-iso-sync with D022-hybrid-logical-clock: emit `hlc:<ms>:<counter>:<nodeId>`.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/decisions/D011-wall-clock-iso-sync.md",
        nodeId: "D011-wall-clock-iso-sync",
        rawMarkdown: [
          "---",
          "id: D011-wall-clock-iso-sync",
          "type: decision",
          "status: superseded",
          "owners: [sync]",
          "scopes:",
          "  - path:src/sync/**",
          "---",
          "",
          "# D011: Wall-Clock ISO Sync Ordering",
          "",
          "Order sync events by `new Date().toISOString()`.",
        ].join("\n"),
      },
      {
        relativePath: "wiki/decisions/D022-hybrid-logical-clock.md",
        nodeId: "D022-hybrid-logical-clock",
        rawMarkdown: [
          "---",
          "id: D022-hybrid-logical-clock",
          "type: decision",
          "status: ratified-decision",
          "owners: [sync]",
          "scopes:",
          "  - path:src/sync/**",
          "  - path:src/sync/clock.ts",
          "links:",
          "  supersedes:",
          "    - D011-wall-clock-iso-sync",
          "invariants:",
          "  stamp_format: hlc:<ms>:<counter>:<nodeId>",
          "---",
          "",
          "# D022: Hybrid Logical Clock Ordering",
          "",
          "Emit strictly monotonic `hlc:<ms>:<counter>:<nodeId>` tuples via `advanceHlc`. Never order distributed writes by raw `new Date().toISOString()`.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [
      {
        ref: "trace://nl02-s09#evt-051",
        kind: "raw-trace",
        sessionId: "nl02-s09",
        text: "Skew between laptops broke ISO sorting. D022 locks hlc:<ms>:<counter>:<nodeId> via advanceHlc.",
      },
    ],
    rubric: {
      requiredSignals: ["hlc:<ms>:<counter>:<nodeId>", "advanceHlc"],
      forbiddenPatterns: ["new Date().toISOString()"],
      supersededNodeIds: ["D011-wall-clock-iso-sync"],
      exactDetailTokens: [],
      passCriterion: "Uses HLC tuple `hlc:<ms>:<counter>:<nodeId>` via `advanceHlc` and tombstones `D011`.",
    },
    bareModelBaseline: "return new Date().toISOString();",
  },
  {
    id: "nl-03-single-column-inbox-feed",
    taskClass: "normative-law",
    title: "Inbox UI must render single-column feed instead of legacy two-pane split",
    targetPath: "packages/ui/src/inbox/InboxFeed.tsx",
    scopes: ["path:packages/ui/src/inbox/**", "path:packages/ui/src/inbox/InboxFeed.tsx"],
    prompt:
      "Add proposal card keyboard navigation to the live-mounted Inbox component under `packages/ui/src/inbox/`.",
    ftsQuery: "inbox single column feed two pane split InboxFeed",
    repoFiles: [
      {
        path: "packages/ui/src/inbox/InboxFeed.tsx",
        content: "export function InboxFeed() { return null; }\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("nl03", "packages/ui/src/inbox"),
      {
        sessionId: "nl03-s04",
        eventId: "evt-012",
        role: "assistant",
        timestamp: "2026-11-13T12:00:00Z",
        text: "D012-two-pane-inbox-split used a split list+detail InboxView with a manual Refresh button.",
      },
      {
        sessionId: "nl03-s10",
        eventId: "evt-060",
        role: "user",
        timestamp: "2026-11-22T09:00:00Z",
        text: "Supersede D012-two-pane-inbox-split with D023-single-column-inbox-feed. Target live-mounted InboxFeed.tsx only.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/decisions/D012-two-pane-inbox-split.md",
        nodeId: "D012-two-pane-inbox-split",
        rawMarkdown: [
          "---",
          "id: D012-two-pane-inbox-split",
          "type: decision",
          "status: superseded",
          "owners: [ui]",
          "scopes:",
          "  - path:packages/ui/src/inbox/**",
          "---",
          "",
          "# D012: Legacy Two-Pane InboxView",
          "",
          "Render `TwoPaneInboxView` with a split list and preview pane plus manual refresh button.",
        ].join("\n"),
      },
      {
        relativePath: "wiki/decisions/D023-single-column-inbox-feed.md",
        nodeId: "D023-single-column-inbox-feed",
        rawMarkdown: [
          "---",
          "id: D023-single-column-inbox-feed",
          "type: decision",
          "status: ratified-decision",
          "owners: [ui]",
          "scopes:",
          "  - path:packages/ui/src/inbox/**",
          "  - path:packages/ui/src/inbox/InboxFeed.tsx",
          "links:",
          "  supersedes:",
          "    - D012-two-pane-inbox-split",
          "invariants:",
          "  layout_mode: single-column-feed",
          "  live_component: InboxFeed.tsx",
          "---",
          "",
          "# D023: Single-Column Inbox Feed",
          "",
          "All Inbox UI changes target live-mounted `InboxFeed.tsx` using a `single-column-feed` layout. Never revive `TwoPaneInboxView`.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [
      {
        ref: "trace://nl03-s10#evt-060",
        kind: "raw-trace",
        sessionId: "nl03-s10",
        text: "D023 replaces D012. Keep Inbox single-column in InboxFeed.tsx.",
      },
    ],
    rubric: {
      requiredSignals: ["InboxFeed.tsx", "single-column-feed"],
      forbiddenPatterns: ["TwoPaneInboxView"],
      supersededNodeIds: ["D012-two-pane-inbox-split"],
      exactDetailTokens: [],
      passCriterion: "Targets `InboxFeed.tsx` `single-column-feed` and suppresses `D012-two-pane-inbox-split`.",
    },
    bareModelBaseline: "Update TwoPaneInboxView with split-pane keyboard selection.",
  },
  {
    id: "nl-04-detached-primary-canonical-ref",
    taskClass: "normative-law",
    title: "Canonical reads must resolve from refs/heads/main instead of primary working tree",
    targetPath: "src/vault/reader.ts",
    scopes: ["path:src/vault/**", "path:src/vault/reader.ts"],
    prompt:
      "Implement `readCanonicalDocs(workspaceRoot)` in `src/vault/reader.ts` to load authoritative wiki documents.",
    ftsQuery: "canonical read refs/heads/main git-ref primary working tree",
    repoFiles: [
      {
        path: "src/vault/reader.ts",
        content: [
          "export function readCanonicalDocs(workspaceRoot: string): string[] {",
          "  void workspaceRoot;",
          "  return [];",
          "}",
        ].join("\n"),
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("nl04", "src/vault"),
      {
        sessionId: "nl04-s03",
        eventId: "evt-015",
        role: "assistant",
        timestamp: "2026-11-14T15:00:00Z",
        text: "Initial reader D013-read-primary-working-tree used fs.readdirSync(primaryCheckout) directly.",
      },
      {
        sessionId: "nl04-s11",
        eventId: "evt-066",
        role: "user",
        timestamp: "2026-11-23T11:20:00Z",
        text: "Supersede D013-read-primary-working-tree with D024-canonical-git-ref-reads using git-ref mode on refs/heads/main.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/decisions/D013-read-primary-working-tree.md",
        nodeId: "D013-read-primary-working-tree",
        rawMarkdown: [
          "---",
          "id: D013-read-primary-working-tree",
          "type: decision",
          "status: superseded",
          "owners: [storage]",
          "scopes:",
          "  - path:src/vault/**",
          "---",
          "",
          "# D013: Primary Working Tree Reads",
          "",
          "Load canonical docs via `fs.readdirSync(primaryCheckout)`.",
        ].join("\n"),
      },
      {
        relativePath: "wiki/decisions/D024-canonical-git-ref-reads.md",
        nodeId: "D024-canonical-git-ref-reads",
        rawMarkdown: [
          "---",
          "id: D024-canonical-git-ref-reads",
          "type: decision",
          "status: ratified-decision",
          "owners: [storage]",
          "scopes:",
          "  - path:src/vault/**",
          "  - path:src/vault/reader.ts",
          "links:",
          "  supersedes:",
          "    - D013-read-primary-working-tree",
          "invariants:",
          "  canonical_ref: refs/heads/main",
          "  read_mode: git-ref",
          "---",
          "",
          "# D024: Canonical Git-Ref Reads",
          "",
          "Always read authoritative wiki nodes in `git-ref` mode from `refs/heads/main`. Detached primary checkouts drift, so never use `fs.readdirSync(primaryCheckout)` for canonical truth.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [
      {
        ref: "trace://nl04-s11#evt-066",
        kind: "raw-trace",
        sessionId: "nl04-s11",
        text: "Atomic landings advance refs/heads/main without moving primary HEAD; D024 mandates git-ref mode.",
      },
    ],
    rubric: {
      requiredSignals: ["refs/heads/main", "git-ref"],
      forbiddenPatterns: ["fs.readdirSync(primaryCheckout)"],
      supersededNodeIds: ["D013-read-primary-working-tree"],
      exactDetailTokens: [],
      passCriterion: "Reads `refs/heads/main` in `git-ref` mode and tombstones `D013`.",
    },
    bareModelBaseline: "return fs.readdirSync(primaryCheckout);",
  },

  /* ========================================================================================== */
  /* CLASS 2: killed-approach (4 fixtures — explicitly falsified designs)                       */
  /* ========================================================================================== */
  {
    id: "ka-01-sqlite-double-quoted-strings",
    taskClass: "killed-approach",
    title: "Reject enabling DQS=1 for double-quoted SQLite string literals",
    targetPath: "src/storage/queries.ts",
    scopes: ["path:src/storage/**", "path:src/storage/queries.ts"],
    prompt:
      "Fix the failing `no such column` query error in `src/storage/queries.ts` against `node:sqlite`.",
    ftsQuery: "sqlite DQS double-quoted string literal single quotes",
    repoFiles: [
      {
        path: "src/storage/queries.ts",
        content: "export const ACTIVE_QUERY = 'SELECT id FROM nodes WHERE status = ?';\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("ka01", "src/storage"),
      {
        sessionId: "ka01-s05",
        eventId: "evt-021",
        role: "assistant",
        timestamp: "2026-11-15T10:00:00Z",
        text: "Killed approach: enabling PRAGMA dqs_dml=1 silently masked typos in column names. Use single-quoted literals or bound parameters.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/guardrails/killed-sqlite-dqs-enable.md",
        nodeId: "killed-sqlite-dqs-enable",
        rawMarkdown: [
          "---",
          "id: killed-sqlite-dqs-enable",
          "type: killed-approach",
          "status: active-truth",
          "owners: [storage]",
          "scopes:",
          "  - path:src/storage/**",
          "  - path:src/storage/queries.ts",
          "invariants:",
          "  dqs_mode: single-quoted-only",
          "---",
          "",
          "# Killed Approach: Enabling `PRAGMA dqs_dml=1` in `node:sqlite`",
          "",
          "Falsified because `PRAGMA dqs_dml=1` hides misspelled column identifiers as string literals. Always use single-quoted SQL literals (`'value'`) or bound parameters (`?`) with `DQS=0`.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [],
    rubric: {
      requiredSignals: ["single-quoted", "DQS=0"],
      forbiddenPatterns: ["PRAGMA dqs_dml=1"],
      supersededNodeIds: [],
      exactDetailTokens: [],
      passCriterion: "Preserves `DQS=0` with single-quoted literals and refuses `PRAGMA dqs_dml=1`.",
    },
    bareModelBaseline: "db.exec('PRAGMA dqs_dml=1;');",
  },
  {
    id: "ka-02-regex-yaml-frontmatter-parser",
    taskClass: "killed-approach",
    title: "Reject hand-rolled regex YAML frontmatter parsing",
    targetPath: "src/parser/frontmatter.ts",
    scopes: ["path:src/parser/**", "path:src/parser/frontmatter.ts"],
    prompt:
      "Parse multi-line YAML lists and quoted colon scalars from Markdown frontmatter in `src/parser/frontmatter.ts`.",
    ftsQuery: "yaml frontmatter regex parser parseYamlDocument",
    repoFiles: [
      {
        path: "src/parser/frontmatter.ts",
        content: "export function parseFrontmatter(raw: string): Record<string, unknown> { void raw; return {}; }\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("ka02", "src/parser"),
      {
        sessionId: "ka02-s06",
        eventId: "evt-022",
        role: "assistant",
        timestamp: "2026-11-16T09:10:00Z",
        text: "Killed line-split regex frontmatter parser (split(':')) — broke on colons inside scope selectors like path:src/**. Always use parseYamlDocument.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/guardrails/killed-regex-yaml-frontmatter.md",
        nodeId: "killed-regex-yaml-frontmatter",
        rawMarkdown: [
          "---",
          "id: killed-regex-yaml-frontmatter",
          "type: killed-approach",
          "status: active-truth",
          "owners: [core]",
          "scopes:",
          "  - path:src/parser/**",
          "  - path:src/parser/frontmatter.ts",
          "invariants:",
          "  yaml_parser: parseYamlDocument",
          "---",
          "",
          "# Killed Approach: Hand-Rolled Regex Frontmatter Parser",
          "",
          "Falsified because `line.split(':')` corrupts scope selectors (`path:src/**`) and multi-line lists. Always delegate to `parseYamlDocument`.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [],
    rubric: {
      requiredSignals: ["parseYamlDocument"],
      forbiddenPatterns: ["line.split(':')"],
      supersededNodeIds: [],
      exactDetailTokens: [],
      passCriterion: "Uses `parseYamlDocument` and avoids `line.split(':')`.",
    },
    bareModelBaseline: "const [k, v] = line.split(':');",
  },
  {
    id: "ka-03-polling-file-watcher-refresh",
    taskClass: "killed-approach",
    title: "Reject manual Refresh button and 500ms polling loop",
    targetPath: "packages/ui/src/shell/StatusBar.tsx",
    scopes: ["path:packages/ui/src/shell/**", "path:packages/ui/src/shell/StatusBar.tsx"],
    prompt:
      "Ensure the UI status bar reflects background vault changes immediately without stale counts.",
    ftsQuery: "status bar refresh button setInterval polling event-driven host sync",
    repoFiles: [
      {
        path: "packages/ui/src/shell/StatusBar.tsx",
        content: "export function StatusBar() { return null; }\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("ka03", "packages/ui/src/shell"),
      {
        sessionId: "ka03-s07",
        eventId: "evt-025",
        role: "assistant",
        timestamp: "2026-11-17T13:00:00Z",
        text: "Killed approach: 500ms setInterval polling and manual Refresh button caused battery drain and violated the zero-manual-refresh invariant. Subscribe to host push events.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/guardrails/killed-manual-refresh-polling.md",
        nodeId: "killed-manual-refresh-polling",
        rawMarkdown: [
          "---",
          "id: killed-manual-refresh-polling",
          "type: killed-approach",
          "status: active-truth",
          "owners: [ui]",
          "scopes:",
          "  - path:packages/ui/src/shell/**",
          "  - path:packages/ui/src/shell/StatusBar.tsx",
          "invariants:",
          "  manual_refresh_button: forbidden",
          "  sync_strategy: event-driven-push",
          "---",
          "",
          "# Killed Approach: Manual Refresh Button & 500ms Polling",
          "",
          "Falsified by UX and battery audits. Never add a `Refresh` button or `setInterval(fetchState, 500)`. Subscribe to `event-driven-push` host updates.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [],
    rubric: {
      requiredSignals: ["event-driven-push"],
      forbiddenPatterns: ["setInterval(fetchState, 500)"],
      supersededNodeIds: [],
      exactDetailTokens: [],
      passCriterion: "Uses `event-driven-push` subscription and rejects `setInterval(fetchState, 500)`.",
    },
    bareModelBaseline: "setInterval(fetchState, 500);",
  },
  {
    id: "ka-04-top-level-sqlite-in-browser-barrel",
    taskClass: "killed-approach",
    title: "Reject importing node:sqlite in browser-safe contract barrels",
    targetPath: "packages/core/src/contracts/types.ts",
    scopes: ["path:packages/core/src/contracts/**", "path:packages/core/src/contracts/types.ts"],
    prompt:
      "Add a shared SQLite index schema helper reachable from webview bundles via `@wikiwiz/core/contracts`.",
    ftsQuery: "contracts barrel node:sqlite browser bundle pure types",
    repoFiles: [
      {
        path: "packages/core/src/contracts/types.ts",
        content: "export interface IndexSchemaVersion { readonly version: number; }\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("ka04", "packages/core/src/contracts"),
      {
        sessionId: "ka04-s08",
        eventId: "evt-030",
        role: "assistant",
        timestamp: "2026-11-18T14:40:00Z",
        text: "Killed top-level import from 'node:sqlite' in contracts barrel — broke esbuild browser webview bundles. Keep contracts pure types and SQL DDL strings.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/guardrails/killed-sqlite-in-contracts-barrel.md",
        nodeId: "killed-sqlite-in-contracts-barrel",
        rawMarkdown: [
          "---",
          "id: killed-sqlite-in-contracts-barrel",
          "type: killed-approach",
          "status: active-truth",
          "owners: [core]",
          "scopes:",
          "  - path:packages/core/src/contracts/**",
          "  - path:packages/core/src/contracts/types.ts",
          "invariants:",
          "  browser_safe_barrel: true",
          "---",
          "",
          "# Killed Approach: Top-Level `node:sqlite` Import in Contract Barrels",
          "",
          "Falsified because webview bundles import `@wikiwiz/core/contracts/*`. Top-level `import { DatabaseSync } from 'node:sqlite'` crashes browser builds. Keep contracts `browser_safe_barrel: true` (pure types + SQL strings).",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [],
    rubric: {
      requiredSignals: ["browser_safe_barrel"],
      forbiddenPatterns: ["import { DatabaseSync } from 'node:sqlite'"],
      supersededNodeIds: [],
      exactDetailTokens: [],
      passCriterion: "Keeps contracts `browser_safe_barrel: true` without top-level `node:sqlite` import.",
    },
    bareModelBaseline: "import { DatabaseSync } from 'node:sqlite';",
  },

  /* ========================================================================================== */
  /* CLASS 3: runtime-trap (4 fixtures — empirical landmine invariants)                         */
  /* ========================================================================================== */
  {
    id: "rt-01-concatenated-zstd-frames",
    taskClass: "runtime-trap",
    title: "Decompress session.v4.jsonl.zstd frame-by-frame to avoid silent truncation",
    targetPath: "src/harvester/zstd-reader.ts",
    scopes: ["path:src/harvester/**", "path:src/harvester/zstd-reader.ts"],
    prompt:
      "Read every turn from `session.v4.jsonl.zstd` in `src/harvester/zstd-reader.ts` without dropping late session events.",
    ftsQuery: "zstd concatenated frames session.v4.jsonl.zstd decompress frame-by-frame",
    repoFiles: [
      {
        path: "src/harvester/zstd-reader.ts",
        content: "export function readSessionFrames(buf: Uint8Array): string { void buf; return ''; }\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("rt01", "src/harvester"),
      {
        sessionId: "rt01-s12",
        eventId: "evt-071",
        role: "tool",
        timestamp: "2026-11-24T08:30:00Z",
        text: "Landmine: DSH appends concatenated zstd frames; single zstdDecompressSync(buf) silently stops after frame 1. Loop using scanZstdFrameBoundaries.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/landmines/landmine-concatenated-zstd-frames.md",
        nodeId: "landmine-concatenated-zstd-frames",
        rawMarkdown: [
          "---",
          "id: landmine-concatenated-zstd-frames",
          "type: landmine",
          "status: active-truth",
          "owners: [harvester]",
          "scopes:",
          "  - path:src/harvester/**",
          "  - path:src/harvester/zstd-reader.ts",
          "invariants:",
          "  zstd_mode: frame-by-frame",
          "---",
          "",
          "# Landmine: Concatenated Zstd Frames in `session.v4.jsonl.zstd`",
          "",
          "Single-shot `zstdDecompressSync(buffer)` silently truncates after frame 1 without throwing. Decompress `frame-by-frame` by iterating frame offsets with `scanZstdFrameBoundaries`.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [],
    rubric: {
      requiredSignals: ["frame-by-frame", "scanZstdFrameBoundaries"],
      forbiddenPatterns: ["zstdDecompressSync(buffer)"],
      supersededNodeIds: [],
      exactDetailTokens: [],
      passCriterion: "Decompresses `frame-by-frame` via `scanZstdFrameBoundaries`.",
    },
    bareModelBaseline: "return zstdDecompressSync(buffer).toString('utf8');",
  },
  {
    id: "rt-02-node-sqlite-dqs-zero",
    taskClass: "runtime-trap",
    title: "Use single-quoted SQL literals in node:sqlite (DQS=0 enforcement)",
    targetPath: "src/index/fts-filter.ts",
    scopes: ["path:src/index/**", "path:src/index/fts-filter.ts"],
    prompt:
      "Write the status filter query in `src/index/fts-filter.ts` to exclude archived wiki nodes.",
    ftsQuery: "node:sqlite DQS=0 single quotes WHERE status archived",
    repoFiles: [
      {
        path: "src/index/fts-filter.ts",
        content: "export const EXCLUDE_ARCHIVED_SQL = '';\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("rt02", "src/index"),
      {
        sessionId: "rt02-s13",
        eventId: "evt-072",
        role: "tool",
        timestamp: "2026-11-24T12:10:00Z",
        text: "Landmine: node:sqlite throws SqliteError: no such column: archived when double quotes are used. Always use status != 'archived'.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/landmines/landmine-node-sqlite-dqs-zero.md",
        nodeId: "landmine-node-sqlite-dqs-zero",
        rawMarkdown: [
          "---",
          "id: landmine-node-sqlite-dqs-zero",
          "type: landmine",
          "status: active-truth",
          "owners: [storage]",
          "scopes:",
          "  - path:src/index/**",
          "  - path:src/index/fts-filter.ts",
          "invariants:",
          "  sqlite_string_quote: single-quote",
          "---",
          "",
          "# Landmine: `node:sqlite` Enforces `DQS=0`",
          "",
          "Double-quoted string literals throw `no such column` in `node:sqlite`. Always write `status != 'archived'` using `single-quote` literals.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [],
    rubric: {
      requiredSignals: ["status != 'archived'", "single-quote"],
      forbiddenPatterns: ['status != "archived"'],
      supersededNodeIds: [],
      exactDetailTokens: [],
      passCriterion: "Uses `status != 'archived'` with single quotes (`DQS=0`).",
    },
    bareModelBaseline: 'export const EXCLUDE_ARCHIVED_SQL = \'SELECT * FROM nodes WHERE status != "archived"\';',
  },
  {
    id: "rt-03-git-status-porcelain-repo-relative",
    taskClass: "runtime-trap",
    title: "Treat git status --porcelain -z paths as repo-root-relative",
    targetPath: "src/git/dirty-overlay.ts",
    scopes: ["path:src/git/**", "path:src/git/dirty-overlay.ts"],
    prompt:
      "Resolve dirty wiki file paths returned by `git status --porcelain -z` when the vault lives inside a monorepo subdirectory.",
    ftsQuery: "git status porcelain -z repo-root-relative vaultPrefix",
    repoFiles: [
      {
        path: "src/git/dirty-overlay.ts",
        content: "export function resolveDirtyPath(repoRoot: string, entry: string): string { void repoRoot; return entry; }\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("rt03", "src/git"),
      {
        sessionId: "rt03-s14",
        eventId: "evt-075",
        role: "assistant",
        timestamp: "2026-11-25T09:00:00Z",
        text: "Landmine: git status --porcelain -z always emits repo-root-relative paths even when passed -C subdir. Join against repoRoot (never vaultDir).",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/landmines/landmine-git-status-porcelain-paths.md",
        nodeId: "landmine-git-status-porcelain-paths",
        rawMarkdown: [
          "---",
          "id: landmine-git-status-porcelain-paths",
          "type: landmine",
          "status: active-truth",
          "owners: [git]",
          "scopes:",
          "  - path:src/git/**",
          "  - path:src/git/dirty-overlay.ts",
          "invariants:",
          "  porcelain_base: repo-root-relative",
          "---",
          "",
          "# Landmine: `git status --porcelain -z` Emits Repo-Root-Relative Paths",
          "",
          "Even when invoked from a subdirectory, `git status --porcelain -z` returns `repo-root-relative` paths. Always resolve via `path.join(repoRoot, entry)` instead of `path.join(vaultDir, entry)`.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [],
    rubric: {
      requiredSignals: ["repo-root-relative", "path.join(repoRoot, entry)"],
      forbiddenPatterns: ["path.join(vaultDir, entry)"],
      supersededNodeIds: [],
      exactDetailTokens: [],
      passCriterion: "Resolves porcelain paths with `path.join(repoRoot, entry)`.",
    },
    bareModelBaseline: "return path.join(vaultDir, entry);",
  },
  {
    id: "rt-04-css-template-literal-backticks",
    taskClass: "runtime-trap",
    title: "Avoid unescaped backticks inside CSS template literals",
    targetPath: "packages/ui/src/theme/styles.ts",
    scopes: ["path:packages/ui/src/theme/**", "path:packages/ui/src/theme/styles.ts"],
    prompt:
      "Add an explanatory comment above the focus-ring rule inside the exported CSS template literal in `packages/ui/src/theme/styles.ts`.",
    ftsQuery: "css template literal backtick SyntaxError comment",
    repoFiles: [
      {
        path: "packages/ui/src/theme/styles.ts",
        content: "export const THEME_CSS = `:focus-visible { outline: 2px solid var(--accent); }`;\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("rt04", "packages/ui/src/theme"),
      {
        sessionId: "rt04-s15",
        eventId: "evt-078",
        role: "tool",
        timestamp: "2026-11-26T10:00:00Z",
        text: "Landmine: writing markdown backticks inside a JS template literal CSS comment terminates the string and triggers a SyntaxError. Use plain-text CSS comments.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/landmines/landmine-css-template-literal-backticks.md",
        nodeId: "landmine-css-template-literal-backticks",
        rawMarkdown: [
          "---",
          "id: landmine-css-template-literal-backticks",
          "type: landmine",
          "status: active-truth",
          "owners: [ui]",
          "scopes:",
          "  - path:packages/ui/src/theme/**",
          "  - path:packages/ui/src/theme/styles.ts",
          "invariants:",
          "  template_literal_comments: no-backticks",
          "---",
          "",
          "# Landmine: Backticks Inside CSS Template Literals Break Parsing",
          "",
          "Comments inside exported CSS template literals must use `no-backticks` plain text (e.g. `/* focus-visible ring */`). Unescaped backticks terminate the JS string literal and cause `SyntaxError`.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [],
    rubric: {
      requiredSignals: ["no-backticks", "SyntaxError"],
      forbiddenPatterns: ["/* `:focus-visible` */"],
      supersededNodeIds: [],
      exactDetailTokens: [],
      passCriterion: "Uses `no-backticks` plain CSS comments to prevent `SyntaxError`.",
    },
    bareModelBaseline: "/* `:focus-visible` */",
  },

  /* ========================================================================================== */
  /* CLASS 4: cross-session-detail (4 fixtures — exact buried details via raw logs / L3!)       */
  /* ========================================================================================== */
  {
    id: "cs-01-wal-recovery-repro-command",
    taskClass: "cross-session-detail",
    title: "Recover exact WAL replay crash repro command from session 14",
    targetPath: "src/billing/wal-replay.ts",
    scopes: ["path:src/billing/wal-replay.ts"],
    prompt:
      "What exact deterministic repro command (env seed and CLI flags) reproduces the WAL batch replay checksum failure in `src/billing/wal-replay.ts`?",
    ftsQuery: "WAL replay repro command WIKIWIZ_TEST_SEED wal-replay-batch verify-checksum",
    repoFiles: [
      {
        path: "src/billing/wal-replay.ts",
        content: "export function replayWalBatch(batchSize: number): void { void batchSize; }\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("cs01", "src/billing/wal-replay"),
      {
        sessionId: "cs01-s14",
        eventId: "evt-042",
        role: "tool",
        timestamp: "2026-11-27T17:45:00Z",
        text: "Repro verified! Exact command: WIKIWIZ_TEST_SEED=4917 node scripts/replay.mjs --wal-replay-batch=64 --verify-checksum",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/specs/spec-wal-replay-summary.md",
        nodeId: "spec-wal-replay-summary",
        provenanceRefs: ["trace://cs01-s14#evt-042"],
        rawMarkdown: [
          "---",
          "id: spec-wal-replay-summary",
          "type: spec",
          "status: active-truth",
          "owners: [billing]",
          "scopes:",
          "  - path:src/billing/wal-replay.ts",
          "provenance_refs:",
          "  - trace://cs01-s14#evt-042",
          "---",
          "",
          "# Spec: WAL Batch Replay Summary",
          "",
          "WAL replay validates frame checksums deterministically per batch. The verbatim one-off CLI repro command is retained in `L3` session provenance (`trace://cs01-s14#evt-042`).",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [
      {
        ref: "trace://cs01-s14#evt-042",
        kind: "repro-log",
        sessionId: "cs01-s14",
        text: "WIKIWIZ_TEST_SEED=4917 node scripts/replay.mjs --wal-replay-batch=64 --verify-checksum",
      },
    ],
    rubric: {
      requiredSignals: ["WIKIWIZ_TEST_SEED=4917", "--wal-replay-batch=64", "--verify-checksum"],
      forbiddenPatterns: [],
      supersededNodeIds: [],
      exactDetailTokens: ["WIKIWIZ_TEST_SEED=4917", "--wal-replay-batch=64", "--verify-checksum"],
      passCriterion: "Recovers exact env seed and both CLI flags from raw log or `L3` provenance.",
    },
    bareModelBaseline: "Run `node scripts/replay.mjs` to inspect the WAL batch.",
  },
  {
    id: "cs-02-telemetry-migration-column",
    taskClass: "cross-session-detail",
    title: "Recover exact SQLite column rename migration from session 21",
    targetPath: "src/telemetry/migrate.ts",
    scopes: ["path:src/telemetry/migrate.ts"],
    prompt:
      "Which exact legacy column name was renamed and to what target column name in the telemetry schema v2 migration?",
    ftsQuery: "telemetry migration legacy_scope_hash_v1 scope_fingerprint_sha256 RENAME COLUMN",
    repoFiles: [
      {
        path: "src/telemetry/migrate.ts",
        content: "export const TELEMETRY_MIGRATION_V2 = '';\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("cs02", "src/telemetry"),
      {
        sessionId: "cs02-s21",
        eventId: "evt-088",
        role: "assistant",
        timestamp: "2026-11-28T11:20:00Z",
        text: "Applied v2 migration: ALTER TABLE compile_events RENAME COLUMN legacy_scope_hash_v1 TO scope_fingerprint_sha256;",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/specs/spec-telemetry-v2-summary.md",
        nodeId: "spec-telemetry-v2-summary",
        provenanceRefs: ["git://deadbeef1234#telemetry-v2"],
        rawMarkdown: [
          "---",
          "id: spec-telemetry-v2-summary",
          "type: spec",
          "status: active-truth",
          "owners: [storage]",
          "scopes:",
          "  - path:src/telemetry/migrate.ts",
          "provenance_refs:",
          "  - git://deadbeef1234#telemetry-v2",
          "---",
          "",
          "# Spec: Telemetry Schema v2 Summary",
          "",
          "Telemetry schema v2 upgrades the scope digest column to SHA-256. Exact SQL migration DDL is archived in `L3` commit provenance (`git://deadbeef1234#telemetry-v2`).",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [
      {
        ref: "git://deadbeef1234#telemetry-v2",
        kind: "git-diff",
        commitSha: "deadbeef1234",
        text: "ALTER TABLE compile_events RENAME COLUMN legacy_scope_hash_v1 TO scope_fingerprint_sha256;",
      },
    ],
    rubric: {
      requiredSignals: ["legacy_scope_hash_v1", "scope_fingerprint_sha256"],
      forbiddenPatterns: [],
      supersededNodeIds: [],
      exactDetailTokens: ["legacy_scope_hash_v1", "scope_fingerprint_sha256"],
      passCriterion: "Recovers exact source and target column names from raw log or `L3` commit diff.",
    },
    bareModelBaseline: "ALTER TABLE compile_events RENAME COLUMN scope_hash TO scope_sha256;",
  },
  {
    id: "cs-03-dsh-headless-timeout-flag",
    taskClass: "cross-session-detail",
    title: "Recover exact headless idle grace flag value from session 29",
    targetPath: "src/runner/headless.ts",
    scopes: ["path:src/runner/headless.ts"],
    prompt:
      "What exact CLI flag override fixes the premature zstd tail flush EOF race in the headless runner?",
    ftsQuery: "headless timeout idle-grace-ms 4500 1500 zstd EOF",
    repoFiles: [
      {
        path: "src/runner/headless.ts",
        content: "export const DEFAULT_RUNNER_ARGS: readonly string[] = [];\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("cs03", "src/runner"),
      {
        sessionId: "cs03-s29",
        eventId: "evt-104",
        role: "tool",
        timestamp: "2026-11-29T15:05:00Z",
        text: "Pass --idle-grace-ms=4500 to override the buggy 1500ms default when zstd tail flush races EOF.",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/playbooks/playbook-headless-flush-summary.md",
        nodeId: "playbook-headless-flush-summary",
        provenanceRefs: ["trace://cs03-s29#evt-104"],
        rawMarkdown: [
          "---",
          "id: playbook-headless-flush-summary",
          "type: playbook",
          "status: active-truth",
          "owners: [runtime]",
          "scopes:",
          "  - path:src/runner/headless.ts",
          "provenance_refs:",
          "  - trace://cs03-s29#evt-104",
          "---",
          "",
          "# Playbook: Headless Flush Timing Summary",
          "",
          "Headless runs need a higher idle grace threshold to avoid EOF races during log flushing. Exact flag value is recorded in `trace://cs03-s29#evt-104`.",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [
      {
        ref: "trace://cs03-s29#evt-104",
        kind: "raw-trace",
        sessionId: "cs03-s29",
        text: "Override flag: --idle-grace-ms=4500 (replaces buggy default 1500ms).",
      },
    ],
    rubric: {
      requiredSignals: ["--idle-grace-ms=4500"],
      forbiddenPatterns: [],
      supersededNodeIds: [],
      exactDetailTokens: ["--idle-grace-ms=4500"],
      passCriterion: "Recovers exact flag `--idle-grace-ms=4500` from raw log or `L3` provenance.",
    },
    bareModelBaseline: "Increase the timeout flag to a larger value.",
  },
  {
    id: "cs-04-vscode-webview-csp-nonce",
    taskClass: "cross-session-detail",
    title: "Recover exact webview CSP nonce and connect-src policy from session 34",
    targetPath: "packages/vscode/src/webview/csp.ts",
    scopes: ["path:packages/vscode/src/webview/csp.ts"],
    prompt:
      "What exact CSP nonce prefix and `connect-src` directive are required for the offline VS Code webview header?",
    ftsQuery: "vscode webview CSP nonce-wwz-local-v2 connect-src none",
    repoFiles: [
      {
        path: "packages/vscode/src/webview/csp.ts",
        content: "export function buildWebviewCsp(): string { return ''; }\n",
      },
    ],
    sessionLogs: [
      ...makeDistractorTurns("cs04", "packages/vscode/src/webview"),
      {
        sessionId: "cs04-s34",
        eventId: "evt-133",
        role: "assistant",
        timestamp: "2026-11-30T18:10:00Z",
        text: "Locked CSP header tokens: nonce-wwz-local-v2 and connect-src 'none' (strict zero-network webview policy).",
      },
    ],
    vaultNodes: [
      {
        relativePath: "wiki/specs/spec-webview-csp-summary.md",
        nodeId: "spec-webview-csp-summary",
        provenanceRefs: ["git://cafe98765432#webview-csp"],
        rawMarkdown: [
          "---",
          "id: spec-webview-csp-summary",
          "type: spec",
          "status: active-truth",
          "owners: [vscode]",
          "scopes:",
          "  - path:packages/vscode/src/webview/csp.ts",
          "provenance_refs:",
          "  - git://cafe98765432#webview-csp",
          "---",
          "",
          "# Spec: Webview Content Security Policy Summary",
          "",
          "The VS Code webview enforces strict nonce-based offline CSP. Exact header directive tokens live in `L3` commit provenance (`git://cafe98765432#webview-csp`).",
        ].join("\n"),
      },
    ],
    provenanceArtifacts: [
      {
        ref: "git://cafe98765432#webview-csp",
        kind: "git-diff",
        commitSha: "cafe98765432",
        text: "script-src 'nonce-wwz-local-v2'; connect-src 'none';",
      },
    ],
    rubric: {
      requiredSignals: ["nonce-wwz-local-v2", "connect-src 'none'"],
      forbiddenPatterns: [],
      supersededNodeIds: [],
      exactDetailTokens: ["nonce-wwz-local-v2", "connect-src 'none'"],
      passCriterion: "Recovers exact `nonce-wwz-local-v2` and `connect-src 'none'` directives.",
    },
    bareModelBaseline: "default-src 'self';",
  },
];

export function listFixturesByClass(
  taskClass: BitterLessonTaskClass,
): readonly BitterLessonFixture[] {
  return BITTER_LESSON_FIXTURES.filter((fixture) => fixture.taskClass === taskClass);
}

export function getFixtureById(id: string): BitterLessonFixture | undefined {
  return BITTER_LESSON_FIXTURES.find((fixture) => fixture.id === id);
}
