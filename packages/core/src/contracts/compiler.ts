/**
 * Deterministic 4-Stage Scope-Bound Context Compiler Contracts (`context.compile`).
 *
 * Derived from:
 * - `wiki/specs/spec-context-compiler-and-metabolism.md`
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md`
 * - `wiki/decisions/D003-tiered-epistemic-governance.md`
 */

import { Buffer } from "node:buffer";
import type {
  CrossVaultProvenance,
  DeliveryState,
  EpistemicStatus,
  LinkVerb,
  NodeOriginKind,
  NodeType,
  ResolutionTier,
  ScopeSelector,
} from "./ontology.js";
import type {
  CanonicalVaultRootResolver,
  DefaultGitRefFallback,
  GitTreeReadOptions,
  PorcelainOverlayAction,
  ResolveCanonicalVaultRootOptions,
} from "./validation.js";

export type {
  CanonicalVaultRootResolver,
  CrossVaultProvenance,
  DefaultGitRefFallback,
  GitTreeReadOptions,
  PorcelainOverlayAction,
  ResolveCanonicalVaultRootOptions,
};

export const AUDIENCE_POSTURES = [
  "builder",
  "critic",
  "external-claims",
] as const;

export type AudiencePosture = (typeof AUDIENCE_POSTURES)[number];

export const COMPILATION_STAGE_IDS = [
  "stage1-epistemic-filter",
  "stage2-exact-scope",
  "stage3-causal-neighborhood",
  "stage4-semantic-margin",
] as const;

export type CompilationStageId = (typeof COMPILATION_STAGE_IDS)[number];

/**
 * Priority bands corresponding to Stages 2, 3, and 4 of `context.compile`.
 * - `1`: Exact Scope Join (`L2` / `L1` guardrails & governing specs/decisions)
 * - `2`: Causal Graph Neighborhood (`L1` upstream `derives-from`, `constrains`, `addresses`, active `non-goal`s)
 * - `3`: Semantic Margin Fill & `L0` Workspace Map (`playbook`s, `evidence`, isolated `exploratory` notes, `L0` map)
 */
export type PriorityBand = 1 | 2 | 3;

export const DEFAULT_TOKEN_BUDGET = 6000;
export const DEFAULT_CAUSAL_MAX_HOPS = 2;

/**
 * Identifier for the deterministic offline token estimator locked for Cut 1.
 */
export const TOKEN_ESTIMATOR_ID = "utf8-byte-ceil4-v1" as const;

/**
 * Deterministic offline token estimator shared across `index.sqlite` digest indexing
 * and `context.compile` budget accounting (`ceil(utf8Bytes / 4)`).
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

/**
 * Formats the exact 1-line supersession tombstone mandated by
 * `spec-context-compiler-and-metabolism` §1 Stage 1.
 */
export function formatSupersessionTombstone(
  supersededNodeId: string,
  supersedingNodeId: string,
): string {
  return `TOMBSTONE: ${supersededNodeId} is superseded by ${supersedingNodeId}. Ignore legacy references to ${supersededNodeId}.`;
}

/**
 * Input contract for `context.compile` (`arch-federated-context-and-execution-seam` §2).
 */
export interface ContextCompileRequest {
  /** Target scope selectors (`path:`, `gate:`, `domain:`, `surface:`, `channel:`, `persona:`). */
  readonly scopes: readonly ScopeSelector[];
  /** Caller posture (`"builder"` default; `"external-claims"` enforces `delivery: "shipped"`). */
  readonly audiencePosture?: AudiencePosture;
  /** Maximum total tokens across tombstones, sections, and node entries (defaults to `6000`). */
  readonly tokenBudget?: number;
  /** Optional natural-language task summary/query for Stage 4 FTS5 + vector margin fill. */
  readonly queryText?: string;
  /** Optional explicit delivery filter override (ignored if `audiencePosture === "external-claims"`, which locks `["shipped"]`). */
  readonly allowedDeliveries?: readonly DeliveryState[];
  /** Whether Stage 4 may include clearly isolated `exploratory` notes (defaults to `true` for `builder`/`critic`, `false` for `external-claims`). */
  readonly includeExploratory?: boolean;
  /** Causal upstream hop limit for Stage 3 (`1` or `2`, defaults to `2`). */
  readonly maxCausalHops?: 1 | 2;
  /** Optional Git ref override (defaults to workspace `canonical_ref`, i.e. `"refs/heads/main"`). */
  readonly gitRef?: string;
  /** Optional fallback refs when `gitRef` is omitted and `refs/heads/main` is absent (`D008`). */
  readonly fallbackRefs?: readonly string[];
  /** Optional dirty-aware primary-vault `wiki/` overlay toggle (`D008`). */
  readonly overlayDirtyPrimaryWorktree?: boolean;
  /** Optional caller identifier for `telemetry.sqlite` read logging (e.g. `"dsh-session:abc"`). */
  readonly callerId?: string;
  /** Optional Execution Seam work reference (e.g. `"linear://WOS-4"`). */
  readonly workRef?: string;
  /** Whether to record compile + Context Miss telemetry in `telemetry.sqlite` (defaults to `true` when telemetry store is attached). */
  readonly recordTelemetry?: boolean;
}

export interface SupersessionTombstone {
  readonly supersededNodeId: string;
  readonly supersedingNodeId: string;
  /** Exact 1-line string: `TOMBSTONE: <old> is superseded by <new>. Ignore legacy references to <old>.` */
  readonly line: string;
  readonly tokens: number;
}

export interface CompiledNodeMatchReason {
  readonly stage: Exclude<CompilationStageId, "stage1-epistemic-filter">;
  readonly priorityBand: PriorityBand;
  /** Scope selectors matched in Stage 2 (empty for Stages 3–4). */
  readonly matchedScopes: readonly ScopeSelector[];
  /** Causal path from a Stage 2 seed node when included via Stage 3 (`hopDistance >= 1`). */
  readonly causalVia?: {
    readonly fromNodeId: string;
    readonly verb: LinkVerb;
    readonly hopDistance: number;
  };
  /** Hybrid lexical/vector relevance score when included via Stage 4. */
  readonly relevanceScore?: number;
}

export interface CompiledNodeEntry {
  readonly nodeId: string;
  readonly title: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly inherited: boolean;
  readonly workspaceId: string;
  readonly relativePath: string;
  readonly contentSha256: string;
  /** Multi-workspace provenance origin (`D012`, `WOS-78` / `WOS-80`); absent on pre-`D012` callers. */
  readonly originKind?: NodeOriginKind;
  readonly originWorkspaceId?: string;
  readonly originWorkspaceName?: string;
  /** Directional 1-hop cross-vault provenance (`D021` §3, `WOS-132` / `WOS-137`). */
  readonly owningWorkspaceId?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
  readonly resolution: ResolutionTier;
  readonly tokens: number;
  /**
   * Compiler Isolation Guarantee (`D003` §3):
   * `true` whenever `status` is `"exploratory"` or `"hypothesis"` so callers and prompt
   * renderers strictly isolate unratified context from human-signed rulings.
   */
  readonly epistemicWarning: boolean;
  readonly needsReview: boolean;
  readonly match: CompiledNodeMatchReason;
  /** Rendered text at the chosen `resolution` (`L0` signature, `L1` digest, or `L2` full Markdown). */
  readonly renderedContent: string;
}

export type ContextPackSectionId =
  | "supersession-tombstones"
  | "ratified-guardrails-and-truth"
  | "causal-lineage-context"
  | "unratified-exploratory-notes"
  | "workspace-l0-map";

export interface ContextPackSection {
  readonly id: ContextPackSectionId;
  readonly heading: string;
  readonly epistemicAuthority: "tombstone" | "human-ratified" | "unratified-exploratory" | "navigation-map";
  readonly nodeIds: readonly string[];
  readonly tokens: number;
}

export interface ContextPackBudgetSummary {
  readonly tokenEstimatorId: typeof TOKEN_ESTIMATOR_ID;
  readonly tokenBudget: number;
  readonly tokensUsed: number;
  readonly tokensRemaining: number;
  readonly tombstoneTokens: number;
  readonly band1Tokens: number;
  readonly band2Tokens: number;
  readonly band3Tokens: number;
  readonly downgradedCount: number;
  readonly droppedForBudgetIds: readonly string[];
}

export interface ContextPackDiagnostics {
  readonly excludedArchivedIds: readonly string[];
  readonly excludedDeliveryIds: readonly string[];
  readonly excludedSupersededIds: readonly string[];
  readonly governingHitCount: number;
  readonly contextMiss: boolean;
  readonly contextMissReason?: "zero-governing-nodes" | "unmatched-scope-selector";
  readonly telemetryEventId?: string;
  readonly durationMs: number;
}

/**
 * Deterministic compiled output returned by `context.compile`.
 */
export interface ContextPack {
  readonly packVersion: "1.0";
  readonly workspaceId: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly audiencePosture: AudiencePosture;
  readonly requestedScopes: readonly ScopeSelector[];
  readonly tombstones: readonly SupersessionTombstone[];
  /** Authoritative & exploratory entries packed at `L2` or `L1`, ordered deterministically by priority band. */
  readonly entries: readonly CompiledNodeEntry[];
  /** Compact `L0` domain map of adjacent active nodes not already present in `entries`. */
  readonly workspaceMap: readonly CompiledNodeEntry[];
  /** Pre-grouped epistemic sections enforcing `D003` isolation between ratified truth and exploratory notes. */
  readonly sections: readonly ContextPackSection[];
  /** Ready-to-inject deterministic Markdown prompt payload with explicit epistemic headers and tombstones. */
  readonly renderedMarkdown: string;
  readonly budget: ContextPackBudgetSummary;
  readonly diagnostics: ContextPackDiagnostics;
}

export interface ContextCompilerContract {
  compile(request: ContextCompileRequest): ContextPack;
}
