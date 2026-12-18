/**
 * Canonical Cut 1 Fixture Test Contracts (`P-WOS-15`).
 *
 * Shared deterministic fixtures consumed by downstream `[Economy]` modules:
 * - Git-tree / YAML parser tests (`packages/core/src/parser/**`)
 * - SQLite sidecar indexer & FTS5 tests (`packages/core/src/storage/**`)
 * - 4-stage `context.compile` golden suite (`packages/core/src/compiler/**`)
 */

import { createHash } from "node:crypto";
import type { ContextCompileRequest } from "./compiler.js";
import { formatSupersessionTombstone } from "./compiler.js";
import type {
  CompletedWorkReceipt,
  EscalationThreadReceipt,
  QuarantinedFindingSubmission,
} from "./execution.js";
import type {
  DshSessionTrajectorySummary,
  HarvestedGitCommit,
} from "./metabolism.js";
import type { WikiNode, WorkspaceManifest } from "./ontology.js";
import type { ProposalSubmission } from "./proposals.js";
import type { VaultSnapshot } from "./validation.js";

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export const CUT1_FIXTURE_COMMIT_SHA =
  "1111111111111111111111111111111111111111" as const;

export const CUT1_FIXTURE_INHERITED_COMMIT_SHA =
  "2222222222222222222222222222222222222222" as const;

export const CUT1_FIXTURE_MANIFEST: WorkspaceManifest = {
  schemaVersion: "0.1.0",
  workspace: {
    id: "explore-fixture",
    name: "Explore Fixture Workspace",
    role: "product-workspace",
    inheritsFrom: "../wizos-org-wiki",
    nodesDir: "wiki",
  },
  storage: {
    canonicalRef: "refs/heads/main",
    derivedIndex: ".wikiwiz/index.sqlite",
    stagingStore: ".wikiwiz/staging.sqlite",
    telemetryStore: ".wikiwiz/telemetry.sqlite",
  },
  ontology: {
    packs: ["wizos-core-v1"],
  },
  modelTiers: {
    frontier: {
      posture: "Ambiguity resolution, architecture, contradiction synthesis, strategic red-teaming",
    },
    economy: {
      posture: "Spec-locked execution, bulk session harvesting, digest generation, deterministic hygiene",
    },
  },
};

const D082_RAW = `---
id: D082-legacy-banners
type: decision
status: superseded
owners: [john]
scopes:
  - path:App/AdBanner.swift
  - domain:monetization
invariants:
  ad_block_height_pt: 320
---

# D082: Legacy 320pt Ad Banner Sizing

Legacy alpha decision setting ad banners to 320pt height. Replaced by [[D116-ad-block-sizing]].
`;

const D116_RAW = `---
id: D116-ad-block-sizing
type: decision
status: ratified-decision
owners: [john]
scopes:
  - path:App/AdBanner.swift
  - domain:monetization
  - surface:feed-ads
invariants:
  ad_block_height_pt: 244
links:
  supersedes:
    - D082-legacy-banners
  constrains:
    - spec-ad-rendering
  tracked-by:
    - linear://WOS-2
---

# D116: Compact 244pt Ad Block Sizing

We standardize feed ad containers at exactly 244pt height to preserve reading rhythm and prevent viewport crowding.
`;

const LANDMINE_GEOMETRY_RAW = `---
id: landmine-swiftui-geometryreader-loop
type: landmine
status: active-truth
owners: [john]
scopes:
  - path:App/*.swift
links:
  derives-from:
    - D116-ad-block-sizing
---

# Landmine: GeometryReader Infinite Layout Loop in LazyVStack

Mutating @State height directly inside a GeometryReader preference callback inside LazyVStack triggers a runaway 60fps relayout loop. Bind container height to the fixed 244pt invariant instead.
`;

const SPEC_AD_RENDERING_RAW = `---
id: spec-ad-rendering
type: spec
status: active-truth
delivery: planned
owners: [john]
scopes:
  - path:App/AdBanner.swift
  - surface:feed-ads
invariants:
  skeleton_fade_ms: 120
links:
  derives-from:
    - D116-ad-block-sizing
    - principle-calm-surfaces
---

# Spec: Native Feed Ad Rendering

Feed ad slots reserve a deterministic 244pt frame prior to network payload arrival so surrounding prose never shifts vertically.
`;

const SPEC_FEED_CORE_RAW = `---
id: spec-feed-core
type: spec
status: active-truth
delivery: shipped
owners: [john]
scopes:
  - surface:feed-ads
  - channel:launch-copy
links:
  derives-from:
    - principle-calm-surfaces
---

# Spec: Shipped Core Feed Layout

Production feed layout with zero-jank card virtualization and offline reading cache.
`;

const PRINCIPLE_CALM_RAW = `---
id: principle-calm-surfaces
type: principle
status: active-truth
owners: [john]
scopes:
  - domain:design
---

# Principle: Calm Zero-Jank Surfaces

WizOS product surfaces never reflow unexpectedly beneath a reader's fingertips or interrupt deep focus with modal nag banners.
`;

const NG_NO_VIDEO_ADS_RAW = `---
id: ng-cut1-no-video-ads
type: non-goal
status: active-truth
owners: [john]
scopes:
  - domain:monetization
invariants:
  cut_line_phase: ads-v1
links:
  constrains:
    - spec-ad-rendering
---

# Non-Goal: No Autoplay Video Ads in V1

Autoplay video creatives are excluded from the ads-v1 cut-line to protect battery life and calm reading ergonomics.
`;

const ARCHIVED_ALPHA_RAW = `---
id: archived-alpha-notes
type: note
status: archived
owners: [john]
scopes:
  - path:App/AdBanner.swift
---

# Archived Alpha Brainstorm

Retired prototype scratchpad from pre-alpha experiments. Must never appear in compiled context packs.
`;

const PLAYBOOK_SNAPSHOT_RAW = `---
id: playbook-ad-snapshot-testing
type: playbook
status: active-truth
owners: [john]
scopes:
  - gate:ui-snapshots
---

# Playbook: Deterministic Ad Banner Snapshot Layout Verification

Run offline snapshot layout verification across compact and regular dynamic-type traits to confirm zero vertical shift at 244pt.
`;

const NOTE_EXPLORATORY_RAW = `---
id: note-exploratory-banner-animation
type: note
status: exploratory
owners: [agent-harvester]
scopes:
  - domain:monetization
  - surface:feed-ads
---

# Exploratory Note: Subtle Shimmer vs Static Placeholder

Unratified observation from session harvest comparing static warm-gray placeholders against a single-pass opacity fade.
`;

function makeFixtureNode(params: {
  id: string;
  type: WikiNode["type"];
  status: WikiNode["status"];
  delivery?: WikiNode["delivery"];
  owners: readonly string[];
  scopes: WikiNode["scopes"];
  invariants?: WikiNode["invariants"];
  links?: WikiNode["links"];
  title: string;
  rawMarkdown: string;
  wikilinks?: readonly string[];
  relativePath: string;
  inherited?: boolean;
}): WikiNode {
  const fmMatch = params.rawMarkdown.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  const body = fmMatch ? fmMatch[1].trimStart() : params.rawMarkdown;
  const inherited = params.inherited ?? false;
  return {
    id: params.id,
    type: params.type,
    status: params.status,
    ...(params.delivery !== undefined ? { delivery: params.delivery } : {}),
    owners: params.owners,
    scopes: params.scopes,
    invariants: params.invariants ?? {},
    links: params.links ?? {},
    title: params.title,
    body,
    rawMarkdown: params.rawMarkdown,
    wikilinks: params.wikilinks ?? [],
    provenance: {
      workspaceId: inherited ? "wizos" : CUT1_FIXTURE_MANIFEST.workspace.id,
      vaultRole: inherited ? "org-root" : "product-workspace",
      inherited,
      sourceRef: "refs/heads/main",
      commitSha: inherited ? CUT1_FIXTURE_INHERITED_COMMIT_SHA : CUT1_FIXTURE_COMMIT_SHA,
      blobSha: null,
      contentSha256: sha256Hex(params.rawMarkdown),
      relativePath: params.relativePath,
    },
  };
}

/**
 * Deterministic ID-sorted fixture node set exercising every Stage 1–4 rule.
 */
export const CUT1_FIXTURE_NODES: readonly WikiNode[] = [
  makeFixtureNode({
    id: "D082-legacy-banners",
    type: "decision",
    status: "superseded",
    owners: ["john"],
    scopes: ["path:App/AdBanner.swift", "domain:monetization"],
    invariants: { ad_block_height_pt: 320 },
    title: "D082: Legacy 320pt Ad Banner Sizing",
    rawMarkdown: D082_RAW,
    wikilinks: ["D116-ad-block-sizing"],
    relativePath: "wiki/decisions/D082-legacy-banners.md",
  }),
  makeFixtureNode({
    id: "D116-ad-block-sizing",
    type: "decision",
    status: "ratified-decision",
    owners: ["john"],
    scopes: ["path:App/AdBanner.swift", "domain:monetization", "surface:feed-ads"],
    invariants: { ad_block_height_pt: 244 },
    links: {
      supersedes: ["D082-legacy-banners"],
      constrains: ["spec-ad-rendering"],
      "tracked-by": ["linear://WOS-2"],
    },
    title: "D116: Compact 244pt Ad Block Sizing",
    rawMarkdown: D116_RAW,
    relativePath: "wiki/decisions/D116-ad-block-sizing.md",
  }),
  makeFixtureNode({
    id: "archived-alpha-notes",
    type: "note",
    status: "archived",
    owners: ["john"],
    scopes: ["path:App/AdBanner.swift"],
    title: "Archived Alpha Brainstorm",
    rawMarkdown: ARCHIVED_ALPHA_RAW,
    relativePath: "wiki/notes/archived-alpha-notes.md",
  }),
  makeFixtureNode({
    id: "landmine-swiftui-geometryreader-loop",
    type: "landmine",
    status: "active-truth",
    owners: ["john"],
    scopes: ["path:App/*.swift"],
    links: {
      "derives-from": ["D116-ad-block-sizing"],
    },
    title: "Landmine: GeometryReader Infinite Layout Loop in LazyVStack",
    rawMarkdown: LANDMINE_GEOMETRY_RAW,
    relativePath: "wiki/landmines/landmine-swiftui-geometryreader-loop.md",
  }),
  makeFixtureNode({
    id: "ng-cut1-no-video-ads",
    type: "non-goal",
    status: "active-truth",
    owners: ["john"],
    scopes: ["domain:monetization"],
    invariants: { cut_line_phase: "ads-v1" },
    links: {
      constrains: ["spec-ad-rendering"],
    },
    title: "Non-Goal: No Autoplay Video Ads in V1",
    rawMarkdown: NG_NO_VIDEO_ADS_RAW,
    relativePath: "wiki/non-goals/ng-cut1-no-video-ads.md",
  }),
  makeFixtureNode({
    id: "note-exploratory-banner-animation",
    type: "note",
    status: "exploratory",
    owners: ["agent-harvester"],
    scopes: ["domain:monetization", "surface:feed-ads"],
    title: "Exploratory Note: Subtle Shimmer vs Static Placeholder",
    rawMarkdown: NOTE_EXPLORATORY_RAW,
    relativePath: "wiki/notes/note-exploratory-banner-animation.md",
  }),
  makeFixtureNode({
    id: "playbook-ad-snapshot-testing",
    type: "playbook",
    status: "active-truth",
    owners: ["john"],
    scopes: ["gate:ui-snapshots"],
    title: "Playbook: Deterministic Ad Banner Snapshot Layout Verification",
    rawMarkdown: PLAYBOOK_SNAPSHOT_RAW,
    relativePath: "wiki/playbooks/playbook-ad-snapshot-testing.md",
  }),
  makeFixtureNode({
    id: "principle-calm-surfaces",
    type: "principle",
    status: "active-truth",
    owners: ["john"],
    scopes: ["domain:design"],
    title: "Principle: Calm Zero-Jank Surfaces",
    rawMarkdown: PRINCIPLE_CALM_RAW,
    relativePath: "wiki/principles/principle-calm-surfaces.md",
    inherited: true,
  }),
  makeFixtureNode({
    id: "spec-ad-rendering",
    type: "spec",
    status: "active-truth",
    delivery: "planned",
    owners: ["john"],
    scopes: ["path:App/AdBanner.swift", "surface:feed-ads"],
    invariants: { skeleton_fade_ms: 120 },
    links: {
      "derives-from": ["D116-ad-block-sizing", "principle-calm-surfaces"],
    },
    title: "Spec: Native Feed Ad Rendering",
    rawMarkdown: SPEC_AD_RENDERING_RAW,
    relativePath: "wiki/specs/spec-ad-rendering.md",
  }),
  makeFixtureNode({
    id: "spec-feed-core",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    owners: ["john"],
    scopes: ["surface:feed-ads", "channel:launch-copy"],
    links: {
      "derives-from": ["principle-calm-surfaces"],
    },
    title: "Spec: Shipped Core Feed Layout",
    rawMarkdown: SPEC_FEED_CORE_RAW,
    relativePath: "wiki/specs/spec-feed-core.md",
  }),
];

export const CUT1_FIXTURE_SNAPSHOT: VaultSnapshot = {
  manifest: CUT1_FIXTURE_MANIFEST,
  workspaceRoot: "/virtual/explore-fixture",
  sourceRef: "refs/heads/main",
  commitSha: CUT1_FIXTURE_COMMIT_SHA,
  inheritedCommitSha: CUT1_FIXTURE_INHERITED_COMMIT_SHA,
  nodes: CUT1_FIXTURE_NODES,
  diagnostics: [],
};

export interface CompileGoldenExpectation {
  readonly name: string;
  readonly request: ContextCompileRequest;
  readonly mustIncludeEntryIds: readonly string[];
  readonly mustExcludeEntryIds: readonly string[];
  readonly expectedTombstoneLines: readonly string[];
  readonly expectedContextMiss: boolean;
  readonly mustIsolateExploratoryIds: readonly string[];
}

export const CUT1_COMPILER_GOLDEN_CASES: readonly CompileGoldenExpectation[] = [
  {
    name: "builder-ad-banner-scope-and-causal-expansion",
    request: {
      scopes: ["path:App/AdBanner.swift"],
      audiencePosture: "builder",
      tokenBudget: 6000,
      queryText: "snapshot layout verification",
    },
    mustIncludeEntryIds: [
      "landmine-swiftui-geometryreader-loop",
      "D116-ad-block-sizing",
      "spec-ad-rendering",
      "principle-calm-surfaces",
      "ng-cut1-no-video-ads",
      "playbook-ad-snapshot-testing",
    ],
    mustExcludeEntryIds: [
      "D082-legacy-banners",
      "archived-alpha-notes",
    ],
    expectedTombstoneLines: [
      formatSupersessionTombstone("D082-legacy-banners", "D116-ad-block-sizing"),
    ],
    expectedContextMiss: false,
    mustIsolateExploratoryIds: [],
  },
  {
    name: "external-claims-strictly-shipped-delivery-only",
    request: {
      scopes: ["surface:feed-ads"],
      audiencePosture: "external-claims",
      tokenBudget: 4000,
    },
    mustIncludeEntryIds: [
      "D116-ad-block-sizing",
      "spec-feed-core",
      "principle-calm-surfaces",
    ],
    mustExcludeEntryIds: [
      "spec-ad-rendering",
      "note-exploratory-banner-animation",
      "D082-legacy-banners",
      "archived-alpha-notes",
    ],
    expectedTombstoneLines: [
      formatSupersessionTombstone("D082-legacy-banners", "D116-ad-block-sizing"),
    ],
    expectedContextMiss: false,
    mustIsolateExploratoryIds: [],
  },
  {
    name: "builder-monetization-isolates-exploratory-notes",
    request: {
      scopes: ["domain:monetization"],
      audiencePosture: "builder",
      tokenBudget: 4000,
      includeExploratory: true,
    },
    mustIncludeEntryIds: [
      "D116-ad-block-sizing",
      "ng-cut1-no-video-ads",
      "note-exploratory-banner-animation",
    ],
    mustExcludeEntryIds: [
      "D082-legacy-banners",
      "archived-alpha-notes",
    ],
    expectedTombstoneLines: [
      formatSupersessionTombstone("D082-legacy-banners", "D116-ad-block-sizing"),
    ],
    expectedContextMiss: false,
    mustIsolateExploratoryIds: [
      "note-exploratory-banner-animation",
    ],
  },
  {
    name: "unmatched-scope-records-context-miss",
    request: {
      scopes: ["path:Services/Billing/StripeWebhook.ts"],
      audiencePosture: "builder",
      tokenBudget: 4000,
    },
    mustIncludeEntryIds: [],
    mustExcludeEntryIds: [
      "D082-legacy-banners",
      "archived-alpha-notes",
    ],
    expectedTombstoneLines: [],
    expectedContextMiss: true,
    mustIsolateExploratoryIds: [],
  },
];

export const CUT1_PROPOSAL_SUBMISSION_FIXTURE: ProposalSubmission = {
  operation: "create-node",
  targetNodeId: "landmine-sqlite-double-quoted-strings",
  candidateNodeType: "landmine",
  candidateEpistemicStatus: "exploratory",
  targetRelativePath: "wiki/landmines/landmine-sqlite-double-quoted-strings.md",
  proposedMarkdown: `---
id: landmine-sqlite-double-quoted-strings
type: landmine
status: exploratory
owners: [daily-harvester]
scopes:
  - path:packages/core/src/storage/**
  - domain:storage-architecture
---

# Landmine: Node.js node:sqlite Disables Double-Quoted String Literals (DQS=0)

Node 24's built-in SQLite compiles with SQLITE_DBCONFIG_DQS_DDL=0 and SQLITE_DBCONFIG_DQS_DML=0; always use single quotes for SQL string literals and FTS5 tokenize options.
`,
  rationale:
    "Harvested from WOS-2 verification run where double-quoted string literals raised ERR_SQLITE_ERROR under Node v24.21.0.",
  producerId: "daily-harvester",
  modelTier: "economy",
  confidence: 0.94,
  scopes: ["path:packages/core/src/storage/**", "domain:storage-architecture"],
  provenanceRefs: [
    {
      uri: "linear://WOS-2",
      kind: "work-ref",
      excerpt: "Verified node:sqlite DQS=0 behavior in Node v24.21.0.",
    },
    {
      uri: "git://commit/a748d71",
      kind: "git-commit",
    },
  ],
};

/* -------------------------------------------------------------------------------------------- */
/* Canonical Cut 3 Metabolism & Execution Seam Fixtures (`P-WOS-17`, `WOS-16`)                   */
/* -------------------------------------------------------------------------------------------- */

export const CUT3_COMPLETED_RECEIPT_FIXTURE: CompletedWorkReceipt = {
  workRef: {
    uri: "linear://WOS-12",
    scheme: "linear",
    externalId: "WOS-12",
    entityKind: "issue",
    teamKey: "WOS",
    number: 12,
  },
  entityKind: "issue",
  title: "[Economy] Implement @wikiwiz/cli (verify, index, compile) and wire sub-second gate into Scripts/verify.sh",
  summaryMarkdown:
    "Implement the zero-dependency `@wikiwiz/cli` package and enforce sub-second offline verification.",
  closingReceiptMarkdown:
    "Landed `dev/wos-12-economy-implement-wikiwizcli-verify` onto `main` @ `de7ccb4` (`82/82` CLI tests passing, `wikiwiz verify` `< 1ms` cold/warm).",
  referencedCommitShas: ["de7ccb4"],
  referencedBranches: ["dev/wos-12-economy-implement-wikiwizcli-verify"],
  labels: ["tier:economy", "engine", "wikiwiz", "factory"],
  modelTier: "economy",
  projectRef: "linear://P-WOS-15",
  completedAt: "2026-11-27T15:12:56.832Z",
  updatedAt: "2026-11-27T15:12:56.855Z",
  url: "https://linear.app/wizmodget/issue/WOS-12",
};

export const CUT3_ESCALATION_RECEIPT_FIXTURE: EscalationThreadReceipt = {
  workRef: {
    uri: "linear://WOS-18",
    scheme: "linear",
    externalId: "WOS-18",
    entityKind: "issue",
    teamKey: "WOS",
    number: 18,
  },
  issueTitle: "[Economy] Implement DSH trajectory reader and Daily Harvester",
  commentId: "comment-escalation-1",
  author: "Economy Worker",
  escalationMarkdown:
    "[NEEDS FRONTIER] `node:zlib` `zstdDecompressSync` stops after frame 0 on concatenated `session.v4.jsonl.zstd` logs (`1` row returned instead of `480`). Need multi-frame Zstandard scanner contract.",
  createdAt: "2026-11-27T16:30:00.000Z",
  updatedAt: "2026-11-27T16:30:00.000Z",
  resolved: true,
  url: "https://linear.app/wizmodget/issue/WOS-18#comment-escalation-1",
};

export const CUT3_TRAJECTORY_SUMMARY_FIXTURE: DshSessionTrajectorySummary = {
  sessionId: "04242cad-9692-4262-b239-36ecd95562d0",
  cwd: "/Users/dev/projects/wikiwiz",
  origin: "subagent",
  parentSessionId: "session-ce65cf51-a053-46df-9600-dcbec6c15ef0",
  title: "Independent adversarial CLI test author + WOS-12 auditor",
  providerId: "deepseek-official",
  modelId: "deepseek-flash",
  createdAtIso: "2026-11-27T14:58:40.039Z",
  lastEventAtIso: "2026-11-27T15:11:23.027Z",
  mtimeMs: 1795792283027,
  frameCount: 238,
  eventCount: 480,
  completedTurnCount: 1,
  interruptedTurnCount: 0,
  toolErrorExcerpts: ["packages/cli/dist/index.js: Permission denied [exit code: 126]"],
  escalationExcerpts: [],
  referencedPaths: ["packages/cli/src/cli-audit.test.ts", "Scripts/verify.sh"],
  referencedWorkRefs: ["linear://WOS-12"],
};

export const CUT3_GIT_COMMIT_FIXTURE: HarvestedGitCommit = {
  commitSha: "5605488000000000000000000000000000000015",
  shortSha: "5605488",
  subject: "WOS-15: capture Git child stderr instead of leaking it to process stderr",
  body: "Closes linear://WOS-15 without dropping VaultReadError diagnostics.",
  authorName: "WikiWiz Agent",
  committedAtIso: "2026-11-27T15:57:42.000Z",
  changedPaths: ["packages/core/src/git/git-objects.ts"],
  defensiveComments: [
    {
      relativePath: "packages/core/src/git/git-objects.ts",
      lineNumber: 42,
      commentText:
        "Invariant: never inherit parent stderr on expected bad-ref probes; capture and wrap into VaultReadError.",
      matchedCue: "invariant",
    },
  ],
  referencedWorkRefs: ["linear://WOS-15"],
};

export const CUT3_QUARANTINED_FINDING_FIXTURE: QuarantinedFindingSubmission = {
  teamKey: "WOS",
  title: "[Economy] Stale delivery badge on spec-node-anatomy-and-ontology after Cut 1 completion",
  descriptionMarkdown:
    "`spec-node-anatomy-and-ontology` still declares `delivery: planned` while all `tracked-by` work-refs (`linear://P-WOS-15`, `linear://WOS-2`) are `Completed`.",
  dedupKey: "gardener-drift:delivery:spec-node-anatomy-and-ontology",
  labels: ["metabolism", "tier:economy"],
  projectRef: "linear://P-WOS-17",
  writeScopes: ["wiki/specs/spec-node-anatomy-and-ontology.md"],
  provenanceRefs: [
    {
      uri: "wiki://spec-node-anatomy-and-ontology",
      kind: "wiki-node",
    },
    {
      uri: "linear://P-WOS-15",
      kind: "work-ref",
    },
  ],
};

/* -------------------------------------------------------------------------------------------- */
/* Canonical Sprint 4 Human-Turn & Watermark Fixture (`P-WOS-33`, `D007`, `WOS-44`)             */
/* -------------------------------------------------------------------------------------------- */

export const SPRINT4_TRAJECTORY_SUMMARY_FIXTURE: DshSessionTrajectorySummary = {
  sessionId: "9941d0f2-77ab-4c12-90f1-9e08aa44bb10",
  cwd: "/Users/dev/projects/wikiwiz",
  origin: "user",
  parentSessionId: null,
  title: "Sprint 4 UX & Pull-First Context Review",
  providerId: "google",
  modelId: "gemini-pro-latest",
  createdAtIso: "2026-12-03T15:00:00.000Z",
  lastEventAtIso: "2026-12-03T15:30:00.000Z",
  mtimeMs: 1796311800000,
  frameCount: 42,
  eventCount: 96,
  completedTurnCount: 3,
  interruptedTurnCount: 0,
  toolErrorExcerpts: [],
  escalationExcerpts: [],
  referencedPaths: [
    "packages/dsh-plugin/src/client/views/inbox/inline-hunks.tsx",
    "packages/dsh-plugin/src/host/auto-context.ts",
  ],
  referencedWorkRefs: ["linear://P-WOS-31", "linear://WOS-44"],
  humanTurns: [
    {
      seq: 4,
      timestampIso: "2026-12-03T15:01:10.000Z",
      text: "Word-by-word diffs on rewritten paragraphs are unreadable. Show a plain-English summary and clean rendered prose with a Before & after toggle instead.",
    },
    {
      seq: 28,
      timestampIso: "2026-12-03T15:14:22.000Z",
      text: "Remove Blind spots and blank Draft spec buttons from the primary spine so newcomers never see internal scope globs.",
    },
  ],
  assistantConclusions: [
    "Locked ProposalComparisonMode ('rendered' | 'before-after') with MAX_INLINE_WORD_DIFF_RATIO = 0.18 and retired Blind spots from primary navigation.",
  ],
  sessionWatermarkSeq: 95,
};
