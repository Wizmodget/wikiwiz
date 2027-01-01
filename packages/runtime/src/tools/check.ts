/**
 * `wikiwiz_check` model-facing Host tool (`D007`, `D008`, `D015`, `WOS-46`, `WOS-203`).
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
 * Sprint 19 (`WOS-203`) upgrades:
 * - `include_context?: boolean` — compiles a bounded ~1,800-token contextual brief via
 *   `runtime.compile(...)` inside the `< 8,000`-char pruner ceiling.
 * - `posture?: "builder" | "external-claims"` — locks verification & compiled context to
 *   `delivery: "shipped"` under `"external-claims"`.
 * - Automatic `ContextMissRecord` telemetry in `.wikiwiz/telemetry.sqlite` when `status === "clear"`
 *   on an uncovered `path:` scope.
 * - Relevance-ranked bottom-up compaction (`full` / `tiered-tail` / `ids-only`) keeping top
 *   relevant constraints rich with titles & invariants while preserving 100% of matched IDs,
 *   `relatedDocs`, and `tombstones`.
 */

import {
  evaluateEligibility,
  formatSupersessionTombstone,
  matchNodeScopes,
  openIndexStoreInMemory,
  parseScopeSelectors,
} from "@wikiwiz/core";
import { resolveDirectionalVaultSnapshot } from "@wikiwiz/core/compiler/compiler.js";
import type {
  NodeInvariants,
  NodeType,
  ScopeSelector,
  VaultSnapshot,
  WikiNode,
} from "@wikiwiz/core";

import { defineWikiWizTool } from "./define-tool.js";
import type { WikiWizToolCallContext } from "../contracts.js";
import {
  WIKIWIZ_CHECK_CONSTRAINT_KINDS,
  WIKIWIZ_CHECK_INCLUDE_CONTEXT_TOKEN_BUDGET,
  WIKIWIZ_CHECK_POSTURES,
  WIKIWIZ_CHECK_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_CHECK_TOOL_PARAMETERS,
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  isScopeSelector,
  isWikiWizCheckPosture,
} from "../contracts.js";
import type {
  WikiWizCheckConstraintItem,
  WikiWizCheckConstraintKind,
  WikiWizCheckPosture,
  WikiWizCheckRankedCompactionMode,
  WikiWizCheckRelatedDocItem,
  WikiWizCheckToolArgs,
  WikiWizCheckToolOutput,
} from "../contracts.js";
import { validationError } from "../errors.js";
import {
  WIKIWIZ_CHECK_TOOL_NAME,
  getDefaultSessionGuardrailLedger,
  sessionKeyForContext,
} from "../guardrail.js";
import { normalizeWorktreeRelativePath, scopesFromWorkspacePaths } from "../prompts.js";
import { assertNotAborted, resolveToolWorkspacePath } from "../runtime.js";
import { withWorkspaceTelemetry } from "../telemetry.js";
import {
  asArgsRecord,
  readOptionalBoolean,
  readOptionalEnum,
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

/** Candidate counts tried when keeping top-ranked constraints rich above an `ids-only` tail. */
const TIERED_TAIL_TOP_COUNTS: readonly number[] = [15, 12, 10, 8, 6, 4, 2, 1];

/** Minimal stop-word list for lexical relevance scoring inside `wikiwiz_check`. */
const STOP_WORDS: ReadonlySet<string> = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "over", "under",
  "when", "where", "what", "which", "will", "should", "must", "only", "also",
  "are", "was", "were", "has", "have", "had", "not", "all", "any", "but", "can",
]);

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

function isAllowedByPosture(node: WikiNode, posture: WikiWizCheckPosture): boolean {
  if (posture !== "external-claims") {
    return true;
  }
  // Under `external-claims`, delivery-bearing nodes must be strictly `"shipped"`.
  return node.delivery === undefined || node.delivery === "shipped";
}

function tokenizeRelevance(text: string): ReadonlySet<string> {
  const tokens = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[a-z0-9][a-z0-9_-]{2,}/gu)) {
    const token = match[0];
    if (!STOP_WORDS.has(token)) {
      tokens.add(token);
    }
  }
  return tokens;
}

function scopeSpecificityScore(matchedScopes: readonly ScopeSelector[]): number {
  let best = 0;
  for (const scope of matchedScopes) {
    let score = 0;
    if (scope.startsWith("path:")) {
      const pattern = scope.slice("path:".length);
      if (!pattern.includes("*")) {
        // Exact file path match is strongest.
        score = 100 + pattern.split("/").length;
      } else {
        const literalSegments = pattern.split("/").filter((seg) => !seg.includes("*")).length;
        score = 40 + literalSegments * 8;
      }
    } else if (scope.startsWith("surface:")) {
      score = 25;
    } else if (scope.startsWith("domain:")) {
      score = 15;
    } else {
      score = 10;
    }
    if (score > best) {
      best = score;
    }
  }
  return best;
}

function lexicalRelevanceScore(
  item: WikiWizCheckConstraintItem,
  queryTokens: ReadonlySet<string>,
): number {
  if (queryTokens.size === 0) {
    return 0;
  }
  const idTokens = tokenizeRelevance(item.nodeId.replace(/-/gu, " "));
  const titleTokens = tokenizeRelevance(item.title);
  const bodyTokens = tokenizeRelevance(
    `${item.summary} ${Object.keys(item.invariants).join(" ")}`,
  );
  let score = 0;
  for (const token of queryTokens) {
    if (idTokens.has(token)) {
      score += 3;
    } else if (titleTokens.has(token)) {
      score += 2;
    } else if (bodyTokens.has(token)) {
      score += 1;
    }
  }
  return score;
}

/**
 * Ranks matched constraints within constraint-kind priority (`landmine` > `ratified-decision` >
 * `invariant` > `killed-approach` > `spec`), ordering by scope specificity, lexical relevance to
 * `planSummary`, and deterministic `nodeId`.
 */
export function rankCheckConstraints(
  constraints: readonly WikiWizCheckConstraintItem[],
  planSummary = "",
): readonly WikiWizCheckConstraintItem[] {
  const queryTokens = tokenizeRelevance(planSummary);
  return [...constraints]
    .map((item) => ({
      item,
      kindRank: constraintRank(item.kind),
      specificity: scopeSpecificityScore(item.matchedScopes),
      lexical: lexicalRelevanceScore(item, queryTokens),
    }))
    .sort(
      (left, right) =>
        left.kindRank - right.kindRank ||
        right.lexical - left.lexical ||
        right.specificity - left.specificity ||
        (left.item.nodeId < right.item.nodeId
          ? -1
          : left.item.nodeId > right.item.nodeId
            ? 1
            : 0),
    )
    .map((entry) => entry.item);
}

/**
 * Resolves the scope-matched guardrails for one snapshot. Pure and deterministic: nodes are
 * ordered by constraint kind precedence, relevance to optional `planSummary`, scope specificity,
 * then ID.
 */
export function resolveCheckConstraints(
  snapshot: VaultSnapshot,
  callerScopes: readonly ScopeSelector[],
  options?: {
    readonly posture?: WikiWizCheckPosture;
    readonly planSummary?: string;
  },
): readonly WikiWizCheckConstraintItem[] {
  const posture = options?.posture ?? "builder";
  const parsedCaller = parseScopeSelectors(callerScopes);
  if (parsedCaller.length === 0) {
    return [];
  }

  const resolved: WikiWizCheckConstraintItem[] = [];
  for (const node of snapshot.nodes) {
    const kind = classifyCheckConstraint(node);
    if (kind === null) {
      continue;
    }
    if (!isAllowedByPosture(node, posture)) {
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
  return rankCheckConstraints(resolved, options?.planSummary ?? "");
}

/**
 * Resolves supersession tombstones whose superseded or superseding node is governed by the
 * caller's scopes. Returns canonical `TOMBSTONE:` lines, bounded and ID-sorted.
 */
export function resolveCheckTombstones(
  snapshot: VaultSnapshot,
  callerScopes: readonly ScopeSelector[],
  posture: WikiWizCheckPosture = "builder",
): readonly string[] {
  const parsedCaller = parseScopeSelectors(callerScopes);
  const byId = new Map<string, WikiNode>();
  for (const node of snapshot.nodes) {
    byId.set(node.id, node);
  }
  const eligibility = evaluateEligibility(snapshot.nodes, {
    audiencePosture: posture,
    includeExploratory: posture !== "external-claims",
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
 */
export function resolveCheckRelatedDocs(input: {
  readonly snapshot: VaultSnapshot;
  readonly callerScopes: readonly ScopeSelector[];
  readonly queryText?: string;
  readonly posture?: WikiWizCheckPosture;
  readonly searchFts?: (queryText: string) => readonly RelatedDocKeywordHit[];
  readonly limit?: number;
}): readonly WikiWizCheckRelatedDocItem[] {
  const posture = input.posture ?? "builder";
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
    if (!isAllowedByPosture(node, posture)) {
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
  const title = tier === "compact-titles" ? truncateInline(item.title, 64) : item.title;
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
    readonly posture?: WikiWizCheckPosture;
  },
  tier: CheckRenderTier,
): string {
  const postureLine =
    input.posture === "external-claims" ? "Posture: external-claims (shipped only)" : undefined;
  if (tier === "ids-only") {
    return [
      `Plan: ${truncateInline(input.planSummary, 140)}`,
      postureLine,
      input.checkedPaths.length > 0 ? `Paths: ${input.checkedPaths.length} checked` : undefined,
      input.resolvedScopes.length > 0 ? `Scopes: ${input.resolvedScopes.length} resolved` : undefined,
    ]
      .filter((line): line is string => line !== undefined)
      .join("\n");
  }
  if (tier === "invariant-keys" || tier === "compact-titles") {
    return [
      `Plan: ${truncateInline(input.planSummary, 220)}`,
      postureLine,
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
    postureLine,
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

function buildIncludedContextSection(
  includedContextMarkdown: string | undefined,
  maxCharsForContext: number,
): string | undefined {
  if (includedContextMarkdown === undefined || includedContextMarkdown.trim().length === 0) {
    return undefined;
  }
  const heading = "## Compiled context\n";
  const bodyBudget = Math.max(0, maxCharsForContext - heading.length);
  if (bodyBudget < 120) {
    return undefined;
  }
  const clipped = truncateForPruner(includedContextMarkdown.trim(), bodyBudget).text;
  return `${heading}${clipped}`;
}

function compactionFooterNote(
  mode: WikiWizCheckRankedCompactionMode,
  constraintCount: number,
  compactedTailCount: number,
): string {
  const readHint = 'Pull any body you need with `node_read` (node_id, resolution: "L1").';
  if (mode === "full") {
    return readHint;
  }
  if (mode === "tiered-tail") {
    const topCount = constraintCount - compactedTailCount;
    return `Ranked compaction (top ${topCount} detailed, bottom ${compactedTailCount} IDs-only) to preserve all ${constraintCount} constraint IDs, relatedDocs, and tombstones under ${WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS} chars. ${readHint}`;
  }
  return `Compacted (compacted to IDs only) to preserve all ${constraintCount} constraint IDs, relatedDocs, and tombstones under ${WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS} chars. ${readHint}`;
}

/**
 * Result of ranked, pruner-safe checklist rendering (`WOS-203`).
 */
export interface RenderCheckOutputResult {
  readonly markdown: string;
  readonly rankedCompactionMode: WikiWizCheckRankedCompactionMode;
  readonly compactedTailCount: number;
  readonly includedContextMarkdown?: string;
}

/**
 * Deterministic, pruner-safe checklist rendering with relevance-ranked bottom-up compaction
 * (`D007`, `D015`, `WOS-203`, `landmine-dsh-web-presets-and-tool-result-pruner`).
 */
export function renderCheckOutputWithStats(input: {
  readonly status: WikiWizCheckToolOutput["status"];
  readonly planSummary: string;
  readonly checkedPaths: readonly string[];
  readonly resolvedScopes: readonly ScopeSelector[];
  readonly constraints: readonly WikiWizCheckConstraintItem[];
  readonly relatedDocs?: readonly WikiWizCheckRelatedDocItem[];
  readonly tombstones: readonly string[];
  readonly posture?: WikiWizCheckPosture;
  readonly includedContextMarkdown?: string;
  readonly maxChars?: number;
}): RenderCheckOutputResult {
  const maxChars =
    typeof input.maxChars === "number" && Number.isFinite(input.maxChars) && input.maxChars >= 1
      ? Math.floor(input.maxChars)
      : WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS;
  const header = `# wikiwiz_check: ${input.status}`;

  if (input.status === "clear") {
    const clearTiers: readonly CheckRenderTier[] = ["full", "compact-titles", "ids-only"];
    let lastRendered = "";
    for (const tier of clearTiers) {
      const base = joinSections([
        header,
        buildCheckContextSection(input, tier),
        "No matching landmine, ratified decision, invariant, killed approach, or spec governs these paths or scopes.",
        buildRelatedSection(input.relatedDocs, tier),
        input.checkedPaths.length > 0
          ? "These files are unguarded — edit directly with no follow-up `wikiwiz_check` needed."
          : "Re-run `wikiwiz_check` once you know the exact files you will edit.",
      ]);
      const contextSection = buildIncludedContextSection(
        input.includedContextMarkdown,
        maxChars - base.length - 2,
      );
      const rendered = contextSection ? joinSections([base, contextSection]) : base;
      lastRendered = rendered;
      if (rendered.length <= maxChars) {
        return {
          markdown: rendered,
          rankedCompactionMode: "full",
          compactedTailCount: 0,
          ...(contextSection !== undefined
            ? {
                includedContextMarkdown: contextSection.slice("## Compiled context\n".length),
              }
            : {}),
        };
      }
    }
    return {
      markdown: truncateForPruner(lastRendered, maxChars).text,
      rankedCompactionMode: "full",
      compactedTailCount: 0,
    };
  }

  // Reserve a modest share for compiled context when requested, without starving constraints.
  const hasContext =
    input.includedContextMarkdown !== undefined &&
    input.includedContextMarkdown.trim().length > 0;

  const assemble = (
    constraintLines: readonly string[],
    metaTier: CheckRenderTier,
    mode: WikiWizCheckRankedCompactionMode,
    compactedTailCount: number,
  ): { readonly rendered: string; readonly contextBody?: string } => {
    const base = joinSections([
      header,
      buildCheckContextSection(input, metaTier),
      `Constraints to verify before finishing (${input.constraints.length}):\n${constraintLines.join("\n")}`,
      buildRelatedSection(input.relatedDocs, metaTier),
      input.tombstones.length > 0
        ? `Superseded guidance (never revive):\n${input.tombstones.map((line) => `- ${line}`).join("\n")}`
        : undefined,
      compactionFooterNote(mode, input.constraints.length, compactedTailCount),
    ]);
    if (!hasContext) {
      return { rendered: base };
    }
    const available = maxChars - base.length - 2;
    const contextSection = buildIncludedContextSection(input.includedContextMarkdown, available);
    if (!contextSection) {
      return { rendered: base };
    }
    return {
      rendered: joinSections([base, contextSection]),
      contextBody: contextSection.slice("## Compiled context\n".length),
    };
  };

  // Pass 1: Everything in `full` mode.
  const fullAttempt = assemble(
    input.constraints.map((item) => renderConstraintLine(item, "full")),
    "full",
    "full",
    0,
  );
  if (fullAttempt.rendered.length <= maxChars) {
    return {
      markdown: fullAttempt.rendered,
      rankedCompactionMode: "full",
      compactedTailCount: 0,
      ...(fullAttempt.contextBody !== undefined
        ? { includedContextMarkdown: fullAttempt.contextBody }
        : {}),
    };
  }

  // Pass 2: Relevance-ranked `tiered-tail` — top N retain titles + invariants (trying `full`
  // first, then `no-summaries`, then `invariant-keys`), tail compacts to `ids-only`.
  const topTiers: readonly CheckRenderTier[] = ["full", "no-summaries", "invariant-keys", "compact-titles"];
  const candidateCounts = TIERED_TAIL_TOP_COUNTS.filter(
    (count) => count > 0 && count < input.constraints.length,
  );
  for (const topCount of candidateCounts) {
    const compactedTailCount = input.constraints.length - topCount;
    for (const topTier of topTiers) {
      const lines = input.constraints.map((item, index) =>
        renderConstraintLine(item, index < topCount ? topTier : "ids-only"),
      );
      const attempt = assemble(lines, "ids-only", "tiered-tail", compactedTailCount);
      if (attempt.rendered.length <= maxChars) {
        return {
          markdown: attempt.rendered,
          rankedCompactionMode: "tiered-tail",
          compactedTailCount,
          ...(attempt.contextBody !== undefined
            ? { includedContextMarkdown: attempt.contextBody }
            : {}),
        };
      }
    }
  }

  // Pass 3: Fall back to `ids-only` for every constraint so 100% of IDs remain intact.
  const idsAttempt = assemble(
    input.constraints.map((item) => renderConstraintLine(item, "ids-only")),
    "ids-only",
    "ids-only",
    input.constraints.length,
  );
  const finalMarkdown =
    idsAttempt.rendered.length <= maxChars
      ? idsAttempt.rendered
      : truncateForPruner(idsAttempt.rendered, maxChars).text;
  return {
    markdown: finalMarkdown,
    rankedCompactionMode: "ids-only",
    compactedTailCount: input.constraints.length,
    ...(idsAttempt.contextBody !== undefined
      ? { includedContextMarkdown: idsAttempt.contextBody }
      : {}),
  };
}

/**
 * Backward-compatible wrapper returning only the rendered Markdown string.
 */
export function renderCheckOutput(input: {
  readonly status: WikiWizCheckToolOutput["status"];
  readonly planSummary: string;
  readonly checkedPaths: readonly string[];
  readonly resolvedScopes: readonly ScopeSelector[];
  readonly constraints: readonly WikiWizCheckConstraintItem[];
  readonly relatedDocs?: readonly WikiWizCheckRelatedDocItem[];
  readonly tombstones: readonly string[];
  readonly posture?: WikiWizCheckPosture;
  readonly includedContextMarkdown?: string;
  readonly maxChars?: number;
}): string {
  return renderCheckOutputWithStats(input).markdown;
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
      "refs/heads/main for the given `paths` and/or `scopes` (`domain:*`, `surface:*`, `path:*`). " +
      "Set `include_context: true` to append a bounded ~1,800-token contextual brief, and " +
      "`posture: \"external-claims\"` to restrict verification to `delivery: shipped` truth.",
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
        if (entry.startsWith("path:")) {
          const normalized = normalizeWorktreeRelativePath(entry.slice("path:".length));
          const normalizedScope = `path:${normalized}`;
          explicitScopes.push(isScopeSelector(normalizedScope) ? normalizedScope : entry);
        } else {
          explicitScopes.push(entry);
        }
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
      const includeContext =
        readOptionalBoolean(
          record,
          "include_context",
          `${WIKIWIZ_CHECK_TOOL_NAME}.include_context`,
        ) ?? false;
      const rawPosture = readOptionalEnum(
        record,
        "posture",
        `${WIKIWIZ_CHECK_TOOL_NAME}.posture`,
        WIKIWIZ_CHECK_POSTURES,
      );
      const posture: WikiWizCheckPosture =
        rawPosture !== undefined && isWikiWizCheckPosture(rawPosture) ? rawPosture : "builder";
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
        const directional = resolveDirectionalVaultSnapshot({
          snapshot: prepared.snapshot,
          includeInherited: true,
          mode: runtime.mode,
          overlayDirtyPrimaryWorktree: runtime.overlayDirtyPrimaryWorktree,
        });
        const snapshot = directional.snapshot;
        const needsEphemeralIndex = directional.changed;
        const activeIndexStore = needsEphemeralIndex
          ? openIndexStoreInMemory()
          : prepared.indexStore;
        try {
          if (needsEphemeralIndex) {
            activeIndexStore.rebuildFromSnapshot(snapshot);
          }

          const fullPlan =
            changesSummary === undefined
              ? planSummary
              : `${planSummary} (changes: ${changesSummary})`;
          const constraints = resolveCheckConstraints(snapshot, resolvedScopes, {
            posture,
            planSummary: fullPlan,
          });
          const tombstones = resolveCheckTombstones(snapshot, resolvedScopes, posture);
          const status: WikiWizCheckToolOutput["status"] =
            constraints.length > 0 || tombstones.length > 0 ? "review-constraints" : "clear";

          // `D015`: non-blocking recall of the `architecture` / `playbook` / `vision` /
          // `strategic-bet` / `principle` / `home` docs this plan is likely to invalidate. Scope match
          // and FTS keyword recall are joined; neither changes `status` or edit friction (`D008`).
          const relatedDocs = resolveCheckRelatedDocs({
            snapshot,
            callerScopes: resolvedScopes,
            queryText: fullPlan,
            posture,
            searchFts: (queryText) => {
              try {
                return activeIndexStore.searchFts({
                  queryText,
                  limit: RELATED_DOC_FTS_OVERFETCH,
                  allowedTypes: RELATED_DOC_TYPES,
                });
              } catch {
                return [];
              }
            },
          });

          let rawIncludedContext: string | undefined;
          if (includeContext) {
            try {
              const compiled = runtime.compile(
                {
                  scopes: resolvedScopes,
                  audiencePosture: posture,
                  tokenBudget: WIKIWIZ_CHECK_INCLUDE_CONTEXT_TOKEN_BUDGET,
                  queryText: fullPlan,
                },
                context.signal,
              );
              rawIncludedContext = compiled.pack.renderedMarkdown;
            } catch {
              // Compiled context is additive; never fail a guardrail check if compile cannot run.
              rawIncludedContext = undefined;
            }
          }

          const rendered = renderCheckOutputWithStats({
            status,
            planSummary: fullPlan,
            checkedPaths: paths,
            resolvedScopes,
            constraints,
            ...(relatedDocs.length > 0 ? { relatedDocs } : {}),
            tombstones,
            posture,
            ...(rawIncludedContext !== undefined
              ? { includedContextMarkdown: rawIncludedContext }
              : {}),
          });
          assertWithinPrunerBudget(rendered.markdown, `${WIKIWIZ_CHECK_TOOL_NAME} render`);

          // Feed `context_misses` telemetry when a check clears an uncovered `path:` scope (`WOS-203`).
          const hasPathScope =
            paths.length > 0 || explicitScopes.some((scope) => scope.startsWith("path:"));
          let contextMissRecorded: boolean | undefined;
          if (status === "clear" && hasPathScope) {
            const recorded = withWorkspaceTelemetry(workspacePath, (handle) => {
              handle.telemetryStore.recordContextMiss({
                workspaceId: snapshot.manifest.workspace.id,
                reason: "zero-governing-nodes",
                requestedScopes: resolvedScopes,
                queryText: fullPlan,
              });
              return true;
            });
            contextMissRecorded = recorded === true;
          }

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
            checklistMarkdown: rendered.markdown,
            ...(contextMissRecorded !== undefined ? { contextMissRecorded } : {}),
            ...(rendered.includedContextMarkdown !== undefined
              ? { includedContextMarkdown: rendered.includedContextMarkdown }
              : {}),
            rankedCompactionMode: rendered.rankedCompactionMode,
            compactedTailCount: rendered.compactedTailCount,
          };
        } finally {
          if (needsEphemeralIndex) {
            activeIndexStore.close();
          }
        }
      } finally {
        runtime.close();
      }
    },
  });
}
