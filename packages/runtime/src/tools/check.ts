/**
 * `wikiwiz_check` model-facing Host tool (`D007` / `WOS-46`).
 *
 * The active replacement for passive context dumping: an agent states the files it plans to touch
 * (and optionally what it already changed) and the Host resolves every guardrail that governs
 * them, straight from `refs/heads/main` (`D001`):
 *
 * 1. `landmine` nodes — standing traps.
 * 2. `ratified-decision` nodes — human-signed rulings.
 * 3. Node `invariants` — locked machine-checkable properties.
 * 4. `killed-approach` nodes — explicitly rejected paths.
 * 5. Live `spec` nodes — the locked behavioral contract.
 * 6. Superseded tombstones — `TOMBSTONE: X is superseded by Y` lines the agent must never revive.
 *
 * Scope resolution reuses the locked `scopesFromWorkspacePaths` mapping, so a plan naming
 * `packages/dsh-plugin/src/host/tools/check.ts` joins both the exact file scope and
 * `path:packages/dsh-plugin/**`. Joins are bidirectional glob matches (`matchNodeScopes`), which is
 * what lets a one-file landmine bind a whole-package plan.
 *
 * Output is a short checklist of constraints to confirm before finishing, not document bodies.
 */

import {
  evaluateEligibility,
  formatSupersessionTombstone,
  matchNodeScopes,
  parseScopeSelectors,
} from "@wikiwiz/core";
import type {
  NodeInvariants,
  NodeType,
  ScopeSelector,
  VaultSnapshot,
  WikiNode,
} from "@wikiwiz/core";

import { defineWikiWizTool } from "./define-tool.js";
import type { WikiWizToolCallContext } from "../contracts.js";
import { WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS, isScopeSelector } from "../contracts.js";
import { validationError } from "../errors.js";
import { scopesFromWorkspacePaths } from "../prompts.js";
import {
  WIKIWIZ_CHECK_CONSTRAINT_KINDS,
  WIKIWIZ_CHECK_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_CHECK_TOOL_PARAMETERS,
} from "../contracts.js";
import type {
  WikiWizCheckConstraintItem,
  WikiWizCheckConstraintKind,
  WikiWizCheckRelatedDocItem,
  WikiWizCheckToolArgs,
  WikiWizCheckToolOutput,
} from "../contracts.js";
import {
  WIKIWIZ_CHECK_TOOL_NAME,
  getDefaultSessionGuardrailLedger,
  sessionKeyForContext,
} from "../guardrail.js";
import { assertNotAborted, resolveToolWorkspacePath } from "../runtime.js";
import {
  asArgsRecord,
  readOptionalString,
  readOptionalStringArray,
  readRequiredString,
} from "./args.js";
import {
  assertWithinPrunerBudget,
  joinSections,
  renderTextBlocks,
  truncateForPruner,
} from "./format.js";
import type { HostToolDependencies } from "./index.js";
import { summarizeNodeBody } from "./search.js";

/** Tool name registered on the Host `ctx.tools` plane (canonical constant lives in the gate). */
export { WIKIWIZ_CHECK_TOOL_NAME };

/** Upper bound on tombstone lines reported per check (they are one line each). */
const MAX_TOMBSTONES = 12 as const;

/**
 * Canonical doc types surfaced as non-blocking `relatedDocs` recall (`D015`).
 *
 * These documents describe *how the project works* rather than forbidding a specific file, so they
 * must never become `PreToolUse` edit friction (`D008`). The canonical `home` node is type
 * `playbook`, so it is covered without a special case.
 */
const RELATED_DOC_TYPES: readonly NodeType[] = [
  "architecture",
  "playbook",
  "vision",
  "strategic-bet",
  "principle",
];

/** Deterministic precedence when several related docs tie on match strength. */
const RELATED_DOC_TYPE_RANK: ReadonlyMap<NodeType, number> = new Map(
  RELATED_DOC_TYPES.map((type, index) => [type, index] as const),
);

/** Maximum `relatedDocs` items rendered per check (`D015` cap). */
const MAX_RELATED_DOCS = 8 as const;

/** How many FTS candidates to over-fetch before filtering by type and scope. */
const RELATED_DOC_FTS_OVERFETCH = 24 as const;

/** Statuses whose guidance is retired and must never surface as an active constraint. */
const RETIRED_STATUSES: ReadonlySet<WikiNode["status"]> = new Set<WikiNode["status"]>([
  "superseded",
  "archived",
]);

/**
 * Statuses that may bind an agent. `exploratory` / `hypothesis` nodes are unratified context
 * (`D003`) and are deliberately excluded: a captured draft must be certified before it becomes a
 * blocking constraint.
 */
const BINDING_STATUSES: ReadonlySet<WikiNode["status"]> = new Set<WikiNode["status"]>([
  "active-truth",
  "ratified-decision",
]);

/** Precedence used when one node qualifies for several constraint kinds. */
const CONSTRAINT_PRECEDENCE: readonly WikiWizCheckConstraintKind[] = WIKIWIZ_CHECK_CONSTRAINT_KINDS;

function hasInvariants(invariants: NodeInvariants): boolean {
  return Object.keys(invariants).length > 0;
}

/**
 * Classifies one live node into the single strongest constraint kind it represents, or `null` when
 * it is not a binding guardrail.
 */
export function classifyCheckConstraint(node: WikiNode): WikiWizCheckConstraintKind | null {
  if (RETIRED_STATUSES.has(node.status) || !BINDING_STATUSES.has(node.status)) {
    return null;
  }
  if (node.type === "landmine") {
    return "landmine";
  }
  if (node.type === "decision" && node.status === "ratified-decision") {
    return "ratified-decision";
  }
  if (node.type === "killed-approach") {
    return "killed-approach";
  }
  if (hasInvariants(node.invariants)) {
    return "invariant";
  }
  if (node.type === "spec" && node.status === "active-truth") {
    return "spec";
  }
  return null;
}

function constraintRank(kind: WikiWizCheckConstraintKind): number {
  const index = CONSTRAINT_PRECEDENCE.indexOf(kind);
  return index === -1 ? CONSTRAINT_PRECEDENCE.length : index;
}

/**
 * Resolves the scope-matched guardrails for one snapshot. Pure and deterministic: nodes are
 * ordered by constraint kind precedence then ID.
 */
export function resolveCheckConstraints(
  snapshot: VaultSnapshot,
  callerScopes: readonly ScopeSelector[],
): readonly WikiWizCheckConstraintItem[] {
  const parsedCaller = parseScopeSelectors(callerScopes);
  if (parsedCaller.length === 0) {
    return [];
  }
  const byId = new Map<string, WikiNode>();
  for (const node of snapshot.nodes) {
    byId.set(node.id, node);
  }

  const resolved: WikiWizCheckConstraintItem[] = [];
  for (const node of snapshot.nodes) {
    const kind = classifyCheckConstraint(node);
    if (kind === null) {
      continue;
    }
    const matchedScopes = matchNodeScopes(parsedCaller, node.scopes);
    if (matchedScopes.length === 0) {
      continue;
    }
    resolved.push({
      nodeId: node.id,
      title: node.title,
      kind,
      matchedScopes,
      invariants: node.invariants,
      summary: summarizeNodeBody(node.body, 180),
    });
  }
  resolved.sort(
    (left, right) =>
      constraintRank(left.kind) - constraintRank(right.kind) ||
      (left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0),
  );
  return resolved;
}

/**
 * Resolves supersession tombstones whose superseded or superseding node is governed by the
 * caller's scopes. Returns canonical `TOMBSTONE:` lines, bounded and ID-sorted.
 */
export function resolveCheckTombstones(
  snapshot: VaultSnapshot,
  callerScopes: readonly ScopeSelector[],
): readonly string[] {
  const parsedCaller = parseScopeSelectors(callerScopes);
  const byId = new Map<string, WikiNode>();
  for (const node of snapshot.nodes) {
    byId.set(node.id, node);
  }
  const eligibility = evaluateEligibility(snapshot.nodes, {
    audiencePosture: "builder",
    includeExploratory: true,
  });

  const matches = (nodeId: string): boolean => {
    const node = byId.get(nodeId);
    if (node === undefined) {
      // An unknown successor cannot be scope-checked; surfacing it is safer than hiding it.
      return true;
    }
    if (node.scopes.length === 0) {
      return true;
    }
    return parsedCaller.length > 0 && matchNodeScopes(parsedCaller, node.scopes).length > 0;
  };

  const lines: string[] = [];
  for (const pair of eligibility.supersessionCandidates) {
    if (!matches(pair.supersededNodeId) && !matches(pair.supersedingNodeId)) {
      continue;
    }
    lines.push(formatSupersessionTombstone(pair.supersededNodeId, pair.supersedingNodeId));
  }
  return [...new Set(lines)].sort().slice(0, MAX_TOMBSTONES);
}

/** Index-backed keyword recall the related-doc resolver can consume. */
export interface RelatedDocKeywordHit {
  readonly nodeId: string;
}

/**
 * Recalls live `architecture` / `playbook` / `vision` / `strategic-bet` / `principle` documents that
 * a planned edit is likely to invalidate (`D015`).
 *
 * Two independent signals are joined:
 * 1. **Scope match** — the caller's resolved `path:`/`domain:` scopes match the doc's own scopes
 *    (`matchNodeScopes`, bidirectional globs).
 * 2. **Keyword recall** — BM25/FTS over `plan_summary` + `changes_summary`.
 *
 * Both are non-blocking: the result never affects `status`, never unlocks or blocks an edit, and
 * never adds `PreToolUse` friction (`D008`). Deterministic ordering: strongest match first
 * (`both` > `scope` > `keyword`), then type precedence, then node ID.
 */
export function resolveCheckRelatedDocs(input: {
  readonly snapshot: VaultSnapshot;
  readonly callerScopes: readonly ScopeSelector[];
  readonly queryText?: string;
  readonly searchFts?: (queryText: string) => readonly RelatedDocKeywordHit[];
  readonly limit?: number;
}): readonly WikiWizCheckRelatedDocItem[] {
  const limit =
    typeof input.limit === "number" && Number.isFinite(input.limit) && input.limit > 0
      ? Math.min(Math.trunc(input.limit), MAX_RELATED_DOCS)
      : MAX_RELATED_DOCS;
  const parsedCaller = parseScopeSelectors(input.callerScopes);
  const queryText = (input.queryText ?? "").trim();

  const keywordIds = new Set<string>();
  let keywordOrder: readonly string[] = [];
  if (queryText.length > 0 && input.searchFts !== undefined) {
    try {
      keywordOrder = input.searchFts(queryText)
        .map((hit) => hit.nodeId)
        .filter((nodeId): nodeId is string => typeof nodeId === "string" && nodeId.length > 0);
      for (const nodeId of keywordOrder) {
        keywordIds.add(nodeId);
      }
    } catch {
      // A malformed FTS expression must never fail a check; scope recall still works.
      keywordIds.clear();
      keywordOrder = [];
    }
  }
  const keywordRank = new Map<string, number>();
  keywordOrder.forEach((nodeId, index) => {
    if (!keywordRank.has(nodeId)) {
      keywordRank.set(nodeId, index);
    }
  });

  const items: Array<WikiWizCheckRelatedDocItem & { readonly rank: number; readonly tie: number }> = [];
  for (const node of input.snapshot.nodes) {
    if (!RELATED_DOC_TYPES.includes(node.type)) {
      continue;
    }
    if (RETIRED_STATUSES.has(node.status) || !BINDING_STATUSES.has(node.status)) {
      continue;
    }
    const scopeMatch =
      parsedCaller.length > 0 && matchNodeScopes(parsedCaller, node.scopes).length > 0;
    const keywordMatch = keywordIds.has(node.id);
    if (!scopeMatch && !keywordMatch) {
      continue;
    }
    const matchedBy = scopeMatch && keywordMatch ? "both" : scopeMatch ? "scope" : "keyword";
    items.push({
      nodeId: node.id,
      title: node.title,
      type: node.type,
      status: node.status,
      matchedBy,
      summary: summarizeNodeBody(node.body, 160),
      rank: matchedBy === "both" ? 0 : matchedBy === "scope" ? 1 : 2,
      tie: keywordRank.get(node.id) ?? Number.MAX_SAFE_INTEGER,
    });
  }

  items.sort((left, right) => {
    if (left.rank !== right.rank) {
      return left.rank - right.rank;
    }
    const leftType = RELATED_DOC_TYPE_RANK.get(left.type) ?? RELATED_DOC_TYPES.length;
    const rightType = RELATED_DOC_TYPE_RANK.get(right.type) ?? RELATED_DOC_TYPES.length;
    if (leftType !== rightType) {
      return leftType - rightType;
    }
    if (left.tie !== right.tie) {
      return left.tie - right.tie;
    }
    return left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0;
  });

  return items.slice(0, limit).map(({ rank: _rank, tie: _tie, ...item }) => item);
}

type CheckRenderTier = "full" | "no-summaries" | "invariant-keys" | "compact-titles" | "ids-only";

function truncateInline(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function formatBoundedList(items: readonly string[], maxShown: number): string {
  if (items.length <= maxShown) {
    return items.join(", ");
  }
  const shown = items.slice(0, maxShown).join(", ");
  return `${shown} (+${items.length - maxShown} more)`;
}

function renderRelatedDocLine(item: WikiWizCheckRelatedDocItem, tier: CheckRenderTier): string {
  if (tier === "ids-only") {
    return `- [${item.type}] \`${item.nodeId}\` (${item.matchedBy})`;
  }
  const title =
    tier === "compact-titles" ? truncateInline(item.title, 64) : item.title;
  return `- [${item.type}] \`${item.nodeId}\` · ${title} (matched by ${item.matchedBy})`;
}

function renderConstraintLine(item: WikiWizCheckConstraintItem, tier: CheckRenderTier): string {
  if (tier === "ids-only") {
    return `- [${item.kind}] \`${item.nodeId}\``;
  }
  if (tier === "compact-titles") {
    return `- [${item.kind}] \`${item.nodeId}\` · ${truncateInline(item.title, 68)}`;
  }
  const invariantEntries = Object.entries(item.invariants);
  const invariantSuffix =
    invariantEntries.length === 0
      ? ""
      : tier === "invariant-keys"
        ? ` · invariants: ${invariantEntries.map(([key]) => key).join(", ")}`
        : ` · invariants: ${invariantEntries
            .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join("|") : String(value)}`)
            .join(", ")}`;
  const head = `- [${item.kind}] \`${item.nodeId}\` · ${item.title}${invariantSuffix}`;
  if (tier === "full" && item.summary.length > 0) {
    return `${head}\n  ${item.summary}`;
  }
  return head;
}

function buildCheckContextSection(
  input: {
    readonly planSummary: string;
    readonly checkedPaths: readonly string[];
    readonly resolvedScopes: readonly ScopeSelector[];
  },
  tier: CheckRenderTier,
): string {
  if (tier === "ids-only") {
    return [
      `Plan: ${truncateInline(input.planSummary, 140)}`,
      input.checkedPaths.length > 0 ? `Paths: ${input.checkedPaths.length} checked` : undefined,
      input.resolvedScopes.length > 0 ? `Scopes: ${input.resolvedScopes.length} resolved` : undefined,
    ]
      .filter((line): line is string => line !== undefined)
      .join("\n");
  }
  if (tier === "invariant-keys" || tier === "compact-titles") {
    return [
      `Plan: ${truncateInline(input.planSummary, 220)}`,
      input.checkedPaths.length > 0 ? `Paths: ${formatBoundedList(input.checkedPaths, 6)}` : undefined,
      input.resolvedScopes.length > 0
        ? `Scopes: ${formatBoundedList(input.resolvedScopes, 6)}`
        : undefined,
    ]
      .filter((line): line is string => line !== undefined)
      .join("\n");
  }
  return [
    `Plan: ${input.planSummary}`,
    input.checkedPaths.length > 0 ? `Paths: ${input.checkedPaths.join(", ")}` : undefined,
    input.resolvedScopes.length > 0 ? `Scopes: ${input.resolvedScopes.join(", ")}` : undefined,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

function buildRelatedSection(
  relatedDocs: readonly WikiWizCheckRelatedDocItem[] | undefined,
  tier: CheckRenderTier,
): string | undefined {
  if (relatedDocs === undefined || relatedDocs.length === 0) {
    return undefined;
  }
  const footer =
    tier === "ids-only"
      ? "Non-blocking recall (`D015`): inspect stale docs with `node_read` and stage diffs via `proposals_submit`."
      : "Non-blocking recall (`D015`): inspect any that this work makes stale with `node_read`, then stage real diffs via `proposals_submit`.";
  return [
    "## Related canonical docs to keep in sync",
    relatedDocs.map((item) => renderRelatedDocLine(item, tier)).join("\n"),
    footer,
  ].join("\n");
}

function compactionFooterNote(tier: CheckRenderTier, constraintCount: number): string {
  const readHint = 'Pull any body you need with `node_read` (node_id, resolution: "L1").';
  if (tier === "full") {
    return readHint;
  }
  const omitted =
    tier === "no-summaries"
      ? "body summaries omitted"
      : tier === "invariant-keys"
        ? "body summaries omitted, invariants compacted to key names"
        : tier === "compact-titles"
          ? "body summaries and inline invariants omitted, titles trimmed"
          : "compacted to IDs only";
  return `Compacted (${omitted}) to preserve all ${constraintCount} constraint IDs, relatedDocs, and tombstones under ${WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS} chars. ${readHint}`;
}

/**
 * Deterministic, pruner-safe checklist rendering for one `wikiwiz_check` call (`D007`, `D015`,
 * `require-pre-proposal-context-check-before-plans-fixe`).
 *
 * Uses progressive compaction inside `maxChars` (default `8,000` chars per
 * `landmine-dsh-web-presets-and-tool-result-pruner`), dropping verbose 180-char body summaries
 * first, then collapsing invariant values to key names, then trimming titles, before ever
 * truncating matched constraint IDs, `relatedDocs`, or `tombstones`.
 */
export function renderCheckOutput(input: {
  readonly status: WikiWizCheckToolOutput["status"];
  readonly planSummary: string;
  readonly checkedPaths: readonly string[];
  readonly resolvedScopes: readonly ScopeSelector[];
  readonly constraints: readonly WikiWizCheckConstraintItem[];
  readonly relatedDocs?: readonly WikiWizCheckRelatedDocItem[];
  readonly tombstones: readonly string[];
  readonly maxChars?: number;
}): string {
  const maxChars =
    typeof input.maxChars === "number" && Number.isFinite(input.maxChars) && input.maxChars >= 1
      ? Math.floor(input.maxChars)
      : WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS;
  const header = `# wikiwiz_check: ${input.status}`;

  if (input.status === "clear") {
    const clearTiers: readonly CheckRenderTier[] = ["full", "compact-titles", "ids-only"];
    let lastRendered = "";
    for (const tier of clearTiers) {
      const rendered = joinSections([
        header,
        buildCheckContextSection(input, tier),
        "No matching landmine, ratified decision, invariant, killed approach, or spec governs these paths or scopes.",
        buildRelatedSection(input.relatedDocs, tier),
        "Re-run `wikiwiz_check` once you know the exact files you will edit.",
      ]);
      lastRendered = rendered;
      if (rendered.length <= maxChars) {
        return rendered;
      }
    }
    return truncateForPruner(lastRendered, maxChars).text;
  }

  const tiers: readonly CheckRenderTier[] = [
    "full",
    "no-summaries",
    "invariant-keys",
    "compact-titles",
    "ids-only",
  ];
  let lastRendered = "";
  for (const tier of tiers) {
    const constraintLines = input.constraints.map((item) => renderConstraintLine(item, tier));
    const rendered = joinSections([
      header,
      buildCheckContextSection(input, tier),
      `Constraints to verify before finishing (${input.constraints.length}):\n${constraintLines.join("\n")}`,
      buildRelatedSection(input.relatedDocs, tier),
      input.tombstones.length > 0
        ? `Superseded guidance (never revive):\n${input.tombstones.map((line) => `- ${line}`).join("\n")}`
        : undefined,
      compactionFooterNote(tier, input.constraints.length),
    ]);
    lastRendered = rendered;
    if (rendered.length <= maxChars) {
      return rendered;
    }
  }
  return truncateForPruner(lastRendered, maxChars).text;
}

/**
 * Creates the `wikiwiz_check` tool definition bound to the shared Host tool dependencies.
 */
export function createWikiWizCheckTool(deps: HostToolDependencies) {
  return defineWikiWizTool<WikiWizCheckToolArgs, WikiWizCheckToolOutput>({
    name: WIKIWIZ_CHECK_TOOL_NAME,
    description:
      "Mandatory Pre-Proposal, Pre-Plan & Pre-Ticketing Context Audit — and pre-edit / pre-commit " +
      "guardrail check. Call BEFORE proposing fixes, recommending product/architecture/UX changes, " +
      "writing implementation plans, or filing sprint tickets, as well as before editing governed " +
      "files and before committing. Resolves every governing landmine, ratified decision, " +
      "invariant, killed approach, spec, related canonical doc, and superseded tombstone on " +
      "refs/heads/main for the given `paths` and/or `scopes` (`domain:*`, `surface:*`, `path:*`).",
    parameters: WIKIWIZ_CHECK_TOOL_PARAMETERS,
    output: {
      schema: WIKIWIZ_CHECK_TOOL_OUTPUT_SCHEMA,
      render: (_args: WikiWizCheckToolArgs, value: WikiWizCheckToolOutput) =>
        renderTextBlocks(value.checklistMarkdown),
    },
    isConcurrencySafe: () => true,
    execute: async (args: WikiWizCheckToolArgs, context: WikiWizToolCallContext) => {
      assertNotAborted(context.signal);
      const record = asArgsRecord(args, WIKIWIZ_CHECK_TOOL_NAME);
      const paths = readOptionalStringArray(record, "paths", `${WIKIWIZ_CHECK_TOOL_NAME}.paths`) ?? [];
      const rawScopes =
        readOptionalStringArray(record, "scopes", `${WIKIWIZ_CHECK_TOOL_NAME}.scopes`) ?? [];
      if (paths.length === 0 && rawScopes.length === 0) {
        throw validationError(
          `${WIKIWIZ_CHECK_TOOL_NAME} requires at least 1 entry in paths or scopes`,
        );
      }
      const explicitScopes: ScopeSelector[] = [];
      for (const [index, entry] of rawScopes.entries()) {
        if (!isScopeSelector(entry)) {
          throw validationError(
            `${WIKIWIZ_CHECK_TOOL_NAME}.scopes[${index}] must be a valid scope selector (path:, domain:, or surface:)`,
          );
        }
        explicitScopes.push(entry);
      }
      const planSummary = readRequiredString(
        record,
        "plan_summary",
        `${WIKIWIZ_CHECK_TOOL_NAME}.plan_summary`,
      );
      const changesSummary = readOptionalString(
        record,
        "changes_summary",
        `${WIKIWIZ_CHECK_TOOL_NAME}.changes_summary`,
      );
      const workspacePath = await resolveToolWorkspacePath(
        context,
        readOptionalString(record, "workspace_path", `${WIKIWIZ_CHECK_TOOL_NAME}.workspace_path`),
      );
      assertNotAborted(context.signal);

      const resolvedScopes: readonly ScopeSelector[] = [
        ...new Set([...scopesFromWorkspacePaths(paths), ...explicitScopes]),
      ];
      const runtime = deps.openRuntime(workspacePath);
      try {
        const prepared = runtime.prepare(context.signal);
        assertNotAborted(context.signal);
        const snapshot = prepared.snapshot;

        const constraints = resolveCheckConstraints(snapshot, resolvedScopes);
        const tombstones = resolveCheckTombstones(snapshot, resolvedScopes);
        const status: WikiWizCheckToolOutput["status"] =
          constraints.length > 0 || tombstones.length > 0 ? "review-constraints" : "clear";

        const fullPlan =
          changesSummary === undefined ? planSummary : `${planSummary} (changes: ${changesSummary})`;
        // `D015`: non-blocking recall of the `architecture` / `playbook` / `vision` /
        // `strategic-bet` / `principle` / `home` docs this plan is likely to invalidate. Scope match
        // and FTS keyword recall are joined; neither changes `status` or edit friction (`D008`).
        const relatedDocs = resolveCheckRelatedDocs({
          snapshot,
          callerScopes: resolvedScopes,
          queryText: fullPlan,
          searchFts: (queryText) => {
            try {
              return prepared.indexStore.searchFts({
                queryText,
                limit: RELATED_DOC_FTS_OVERFETCH,
                allowedTypes: RELATED_DOC_TYPES,
              });
            } catch {
              return [];
            }
          },
        });

        const checklistMarkdown = renderCheckOutput({
          status,
          planSummary: fullPlan,
          checkedPaths: paths,
          resolvedScopes,
          constraints,
          ...(relatedDocs.length > 0 ? { relatedDocs } : {}),
          tombstones,
        });
        assertWithinPrunerBudget(checklistMarkdown, `${WIKIWIZ_CHECK_TOOL_NAME} render`);

        // `D008` / `WOS-54`: a *successful* check unlocks mutations of every guardrail it resolved
        // for this session and satisfies the post-edit verification the Git gate waits for.
        const ledger =
          deps.resolveLedger?.(workspacePath) ??
          deps.ledger ??
          getDefaultSessionGuardrailLedger();
        ledger.recordCheck(sessionKeyForContext(context), {
          paths,
          ...(explicitScopes.length > 0 ? { scopes: explicitScopes } : {}),
          nodeIds: constraints.map((constraint) => constraint.nodeId),
          workspacePath,
        });

        return {
          workspaceId: snapshot.manifest.workspace.id,
          sourceRef: snapshot.sourceRef,
          commitSha: snapshot.commitSha,
          status,
          checkedPaths: paths,
          resolvedScopes,
          constraints,
          ...(relatedDocs.length > 0 ? { relatedDocs } : {}),
          tombstones,
          checklistMarkdown,
        };
      } finally {
        runtime.close();
      }
    },
  });
}
