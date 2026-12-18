/**
 * Open Proposal Bus (`proposals.submit`), Telemetry (`telemetry.sqlite`),
 * and Execution Seam (`ExecutionAdapter`) Contracts.
 *
 * Derived from:
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md`
 * - `wiki/decisions/D003-tiered-epistemic-governance.md`
 * - `wiki/specs/spec-context-compiler-and-metabolism.md`
 */

import type { AudiencePosture } from "./compiler.js";
import type {
  ApprovalCategory,
  EpistemicStatus,
  ModelTier,
  NodeType,
  RoutingTier,
  ScopeSelector,
} from "./ontology.js";

export const PROPOSAL_OPERATIONS = [
  "create-node",
  "patch-node",
  "supersede-node",
  "flag-needs-review",
  "archive-node",
] as const;

export type ProposalOperation = (typeof PROPOSAL_OPERATIONS)[number];

export const PROPOSAL_STATUSES = [
  "pending",
  "accepted",
  "edited-and-accepted",
  "rejected",
  "superseded",
] as const;

export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const PROPOSAL_BASE_FRESHNESS_VALUES = [
  "fresh",
  "stale-base",
] as const;

export type ProposalBaseFreshness = (typeof PROPOSAL_BASE_FRESHNESS_VALUES)[number];

export function isProposalBaseFreshness(value: unknown): value is ProposalBaseFreshness {
  return (
    typeof value === "string" &&
    (PROPOSAL_BASE_FRESHNESS_VALUES as readonly string[]).includes(value)
  );
}

/**
 * Evaluates whether a staged proposal's recorded `baseContentSha256` still matches the
 * canonical target node on `refs/heads/main` (`D007`, `WOS-44` / `WOS-45` / `WOS-46` / `WOS-47`).
 */
export function computeProposalBaseFreshness(input: {
  readonly operation: ProposalOperation;
  readonly baseContentSha256: string | null | undefined;
  readonly currentHeadSha256: string | null | undefined;
}): ProposalBaseFreshness {
  const baseSha =
    typeof input.baseContentSha256 === "string" && input.baseContentSha256.trim().length > 0
      ? input.baseContentSha256.trim()
      : null;
  const headSha =
    typeof input.currentHeadSha256 === "string" && input.currentHeadSha256.trim().length > 0
      ? input.currentHeadSha256.trim()
      : null;

  if (baseSha !== null) {
    if (headSha === null || headSha !== baseSha) {
      return "stale-base";
    }
    return "fresh";
  }

  if (input.operation === "create-node" && headSha !== null) {
    return "stale-base";
  }

  if (
    (input.operation === "patch-node" ||
      input.operation === "flag-needs-review" ||
      input.operation === "archive-node") &&
    headSha === null
  ) {
    return "stale-base";
  }

  return "fresh";
}

export const PROPOSAL_PRODUCER_TIERS = [
  "frontier",
  "economy",
  "human",
] as const;

export type ProposalProducerTier = (typeof PROPOSAL_PRODUCER_TIERS)[number];

export const PROVENANCE_REF_KINDS = [
  "work-ref",
  "git-commit",
  "dsh-session",
  "wiki-node",
  "file-path",
  "escalation-comment",
] as const;

export type ProvenanceRefKind = (typeof PROVENANCE_REF_KINDS)[number];

export interface ProvenanceRef {
  /** Canonical URI such as `"linear://WOS-2"`, `"git://commit/a748d71"`, or `"dsh://session/xyz"`. */
  readonly uri: string;
  readonly kind: ProvenanceRefKind;
  readonly excerpt?: string;
}

/**
 * Standardized input contract for `proposals.submit` (`arch-federated-context-and-execution-seam` §2).
 * Stages candidate Context Diffs into `.wikiwiz/staging.sqlite` for human Ratification Inbox triage.
 */
export interface ProposalSubmission {
  readonly operation: ProposalOperation;
  /** New node ID when `operation === "create-node"`, or existing node ID being patched/superseded/flagged. */
  readonly targetNodeId: string;
  /** Older node ID replaced when `operation === "supersede-node"`. */
  readonly supersedesNodeId?: string;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  /** Target vault-relative Markdown file path (e.g. `"wiki/landmines/landmine-sqlite-dqs.md"`). */
  readonly targetRelativePath: string;
  /** Optional expected 64-char SHA-256 of existing target file for optimistic CAS conflict detection. */
  readonly baseContentSha256?: string;
  /** Complete proposed Markdown document (or updated node representation) for Inbox preview and ratification. */
  readonly proposedMarkdown: string;
  /** Optional structured JSON patch metadata (e.g. frontmatter/section operations). */
  readonly structuredPatch?: Readonly<Record<string, unknown>>;
  /** Human-readable explanation of why this Context Diff is proposed. */
  readonly rationale: string;
  /** Producer identifier (e.g. `"daily-harvester"`, `"weekly-gardener"`, `"cli"`, `"dsh-session:..."`). */
  readonly producerId: string;
  /** Cognitive posture tier of the producer (`"economy"`, `"frontier"`, or `"human"`). */
  readonly modelTier: ProposalProducerTier;
  /** Optional confidence score in `[0.0, 1.0]`. */
  readonly confidence?: number;
  /** Governed scopes covered by the proposed node/change. */
  readonly scopes?: readonly ScopeSelector[];
  /** Supporting execution receipts, commit SHAs, or session trajectories. */
  readonly provenanceRefs: readonly ProvenanceRef[];
  /** Optional concise 1–2 sentence plain-English change summary (`D020` §1). */
  readonly summary?: string;
  /** Optional 1–2 short plain-English downstream consequence points (`D020` §1). */
  readonly implications?: readonly string[];
  /** Optional verbatim quote from the human's chat turn for `D019` §3 user-directed auto-save verification. */
  readonly userDirectedQuote?: string;
  /** Optional host/runtime verification result for `userDirectedQuote` against the active session transcript (`D019` §3). */
  readonly transcriptVerified?: boolean;
  /** Optional `D019` §1 routing tier assigned during evaluation. */
  readonly routingTier?: RoutingTier;
  /** Optional `D019` §2 approval category classified for this submission. */
  readonly approvalCategory?: ApprovalCategory;
}

/**
 * Semantic soft-tinted Inbox reason pill slugs (`D020` §1, `WOS-132`).
 */
export const PROPOSAL_REASON_PILLS = [
  "new-decision",
  "rule-update",
  "spec-update",
  "plan-update",
  "new-guardrail",
  "supersedes",
  "large-rewrite",
  "needs-quick-ok",
  "conflict",
  "team-conflict",
  "deletion",
] as const;

export type ProposalReasonPill = (typeof PROPOSAL_REASON_PILLS)[number];

export function isProposalReasonPill(value: unknown): value is ProposalReasonPill {
  return (
    typeof value === "string" &&
    (PROPOSAL_REASON_PILLS as readonly string[]).includes(value)
  );
}

/**
 * Default comparison mode values carried by `ProposalBriefV2` (`D020` §3).
 * Preserves the legacy `ProposalComparisonMode` (`"rendered" | "before-after"`) in `@wikiwiz/ui`.
 */
export const PROPOSAL_BRIEF_V2_COMPARISON_MODES = ["proposed", "before-after"] as const;
export type ProposalBriefV2ComparisonMode = (typeof PROPOSAL_BRIEF_V2_COMPARISON_MODES)[number];

export function isProposalBriefV2ComparisonMode(
  value: unknown,
): value is ProposalBriefV2ComparisonMode {
  return (
    typeof value === "string" &&
    (PROPOSAL_BRIEF_V2_COMPARISON_MODES as readonly string[]).includes(value)
  );
}

/**
 * Compact 1-pill + 2-part implication-first human review brief (`D020` §1, `WOS-132`).
 * Replaces canned 4-row boilerplate; `impactLines` is empty (omitted in UI) when no grounded
 * graph or diff fact exists beyond `summary`.
 */
export interface ProposalBriefV2 {
  readonly reasonPill: ProposalReasonPill;
  readonly originLabel: string;
  readonly summary: string;
  readonly impactLines: readonly string[];
  readonly defaultComparisonMode: ProposalBriefV2ComparisonMode;
  /** Grouping key uniting multiple pending drafts targeting the same document (`D020` §2). */
  readonly groupKey: string;
  /** Optional verbatim user quote surfaced on `"needs-quick-ok"` cards (`D019` §3). */
  readonly userDirectedQuote?: string;
  /** Optional deleted-line ratio `[0, 1]` when escalated for a `>30%` rewrite (`D019` §4). */
  readonly deletionRatio?: number;
  /** Optional count of removed paragraphs surfaced in `Proposed` mode (`D020` §3). */
  readonly removedParagraphCount?: number;
  /** Optional count of auto-merged sections for `"team-conflict"` cards (`D018` §5, `D020` §2). */
  readonly autoMergedSectionCount?: number;
}

/**
 * Receipt returned when a proposal is approved directly from Inbox or inline (`D018` / `D020`).
 */
export interface ProposalDirectApproveReceipt {
  readonly proposalId: string;
  readonly targetNodeId: string;
  readonly targetRelativePath: string;
  /** Matching `recent_changes.change_id` backing instant quiet-window & durable Undo. */
  readonly changeId: string;
  /** ISO-8601 deadline until which instant Undo reverses the write before background commit flush. */
  readonly undoQuietWindowUntil: string;
  readonly approvedAt: string;
  readonly approvedBy: string;
}

/**
 * Receipt returned when an approval or auto-saved change is reversed via real Undo (`D018` / `D019` / `D020`).
 */
export interface ProposalUndoReceipt {
  readonly changeId: string;
  readonly proposalId?: string | null;
  readonly targetNodeId: string;
  readonly targetRelativePath: string;
  /** `"instant"` when reversed inside the quiet window before commit; `"durable-restore"` otherwise. */
  readonly mode: "instant" | "durable-restore";
  /** `true` when prior `before_markdown` was restored; `false` when a net-new file was removed. */
  readonly restoredPriorContent: boolean;
  readonly restoreCommitSha: string | null;
  readonly undoneAt: string;
}

export interface StagedProposalRecord {
  readonly proposalId: string;
  readonly fingerprintSha256: string;
  readonly status: ProposalStatus;
  readonly operation: ProposalOperation;
  readonly targetNodeId: string;
  readonly supersedesNodeId: string | null;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetRelativePath: string;
  readonly baseContentSha256: string | null;
  readonly proposedMarkdown: string;
  readonly structuredPatch: Readonly<Record<string, unknown>> | null;
  readonly rationale: string;
  readonly producerId: string;
  readonly modelTier: ProposalProducerTier;
  readonly confidence: number | null;
  readonly scopes: readonly ScopeSelector[];
  readonly provenanceRefs: readonly ProvenanceRef[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly reviewedAt: string | null;
  readonly reviewedBy: string | null;
  readonly reviewNote: string | null;
  readonly appliedCommitSha: string | null;
  /** Freshness of `baseContentSha256` against canonical `refs/heads/main` (`D007`, `WOS-44`). */
  readonly baseFreshness?: ProposalBaseFreshness;
  /** Current canonical target `contentSha256` on `refs/heads/main` when evaluated (`null` if absent). */
  readonly currentHeadSha256?: string | null;
  /** Optional 1-2 sentence plain-English change summary (`D007`, `WOS-44` / `WOS-46`). */
  readonly plainSummary?: string;
  /** Optional concise 1–2 sentence summary supplied at submission time (`D020` §1). */
  readonly summary?: string;
  /** Optional 1–2 short agent-authored consequence lines (`D020` §1). */
  readonly implications?: readonly string[];
  /** Optional verbatim user chat quote for `D019` §3 provenance. */
  readonly userDirectedQuote?: string | null;
  /** Optional transcript verification outcome for `userDirectedQuote` (`D019` §3). */
  readonly transcriptVerified?: boolean | null;
  /** Optional `D019` routing tier recorded when staged. */
  readonly routingTier?: RoutingTier;
  /** Optional `D019` approval category classified for this proposal. */
  readonly approvalCategory?: ApprovalCategory;
  /** Optional compact 1-pill + 2-part implication-first brief (`D020` §1). */
  readonly briefV2?: ProposalBriefV2;
  /** Optional grouping key uniting multiple pending drafts targeting the same document (`D020` §2). */
  readonly groupKey?: string;
}

/** Alias matching Sprint 4 (`WOS-44`) `ProposalRecord` naming across core & plugin callers. */
export type ProposalRecord = StagedProposalRecord;

export const PROPOSAL_REVIEW_DECISIONS = [
  "accept",
  "edit-and-ratify",
  "reject",
] as const;

export type ProposalReviewDecision = (typeof PROPOSAL_REVIEW_DECISIONS)[number];

export interface ProposalReviewInput {
  readonly proposalId: string;
  readonly decision: ProposalReviewDecision;
  readonly reviewer: string;
  /** Required explanation on `"reject"`, optional note on `"accept"` / `"edit-and-ratify"`. */
  readonly reason?: string;
  /** Edited Markdown supplied when `decision === "edit-and-ratify"`. */
  readonly editedMarkdown?: string;
  /** Commit SHA recorded once the ratified Markdown change is committed. */
  readonly appliedCommitSha?: string;
  /** `true` when approved directly from the Inbox card without opening the inline document (`D020` §2). */
  readonly approveDirectly?: boolean;
}

export const CONTEXT_MISS_REASONS = [
  "zero-governing-nodes",
  "needs-frontier-escalation",
  "unmatched-scope-selector",
] as const;

export type ContextMissReason = (typeof CONTEXT_MISS_REASONS)[number];

export interface ContextMissInput {
  readonly workspaceId: string;
  readonly reason: ContextMissReason;
  readonly requestedScopes: readonly string[];
  readonly compileEventId?: string;
  readonly queryText?: string;
  readonly workRef?: string;
  readonly modelTier?: ModelTier;
  readonly escalationSummary?: string;
}

export interface ContextMissRecord extends ContextMissInput {
  readonly missId: string;
  readonly resolvedByNodeId: string | null;
  readonly createdAt: string;
}

export interface CompileTelemetryEvent {
  readonly eventId: string;
  readonly workspaceId: string;
  readonly callerId: string | null;
  readonly workRef: string | null;
  readonly audiencePosture: AudiencePosture;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly requestedScopes: readonly ScopeSelector[];
  readonly queryText: string | null;
  readonly tokenBudget: number;
  readonly tokensUsed: number;
  readonly includedNodeIds: readonly string[];
  readonly tombstoneCount: number;
  readonly governingHitCount: number;
  readonly durationMs: number;
  readonly createdAt: string;
}

export interface ProposalReviewTelemetryEvent {
  readonly reviewId: string;
  readonly proposalId: string;
  readonly producerId: string;
  readonly producerModelTier: ProposalProducerTier;
  readonly operation: ProposalOperation;
  readonly candidateNodeType: NodeType;
  readonly targetNodeId: string;
  readonly decision: ProposalReviewDecision;
  readonly reason: string | null;
  readonly editDistanceChars: number;
  readonly reviewer: string;
  readonly createdAt: string;
}

export type {
  ExecutionAdapterContract,
  ExecutionWorkRef,
} from "./execution.js";
