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
  "rebased",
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
 * 3-way rebase evaluation outcomes for a staged proposal against current canonical document head
 * (`D007` Sprint 18 amendment, `WOS-190` / `WOS-191` / `WOS-192`):
 * - `"up-to-date"`: recorded `baseContentSha256` still matches current head (or fresh `create-node`).
 * - `"auto-rebased"`: target advanced, but 3-way merge / additive composition succeeded with zero
 *   overlapping edits or frontmatter conflicts; proposal stays 1-click approvable (`baseFreshness: "rebased"`).
 * - `"conflict"`: genuine overlapping edit on the same paragraph/section or conflicting scalar
 *   frontmatter; requires explicit `Keep both`, `Edit & combine`, or `Dismiss`.
 * - `"missing-ancestor"`: target advanced and no common ancestor could be recovered (legacy draft
 *   without `base_markdown`, `recent_changes.before_markdown`, or Git blob); requires explicit
 *   `Keep both`, `Edit & combine`, or `Dismiss` rather than blind overwrite.
 */
export const PROPOSAL_REBASE_STATUSES = [
  "up-to-date",
  "auto-rebased",
  "conflict",
  "missing-ancestor",
] as const;

export type ProposalRebaseStatus = (typeof PROPOSAL_REBASE_STATUSES)[number];

export function isProposalRebaseStatus(value: unknown): value is ProposalRebaseStatus {
  return (
    typeof value === "string" &&
    (PROPOSAL_REBASE_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Where the 3-way proposal merger recovered the common ancestor Markdown (`WOS-190` / `WOS-191`).
 */
export type ProposalAncestorSource =
  | "proposal-base-markdown"
  | "recent-changes-receipt"
  | "git-blob"
  | "structured-patch"
  | "none";

/**
 * Explicit additive composition modes carried by `ProposalAdditiveStructuredPatch`
 * (`D007` Sprint 18 amendment, `WOS-190` / `WOS-191`).
 */
export const PROPOSAL_ADDITIVE_PATCH_MODES = [
  "append-section",
  "append-to-section",
  "append-document-end",
] as const;

export type ProposalAdditivePatchMode = (typeof PROPOSAL_ADDITIVE_PATCH_MODES)[number];

export function isProposalAdditivePatchMode(value: unknown): value is ProposalAdditivePatchMode {
  return (
    typeof value === "string" &&
    (PROPOSAL_ADDITIVE_PATCH_MODES as readonly string[]).includes(value)
  );
}

/**
 * Typed additive patch metadata persisted in `proposals.structured_patch_json` for `wikiwiz_capture`
 * and append-only `patch-node` proposals (`WOS-190` / `WOS-191`).
 *
 * Preserving the descriptive heading, target section, and appended Markdown body explicitly allows
 * concurrent independent captures targeting the same document to compose cleanly without colliding
 * on a hardcoded heading or invalidating sibling drafts.
 */
export interface ProposalAdditiveStructuredPatch {
  readonly kind: "additive-section" | "additive-append";
  readonly mode: ProposalAdditivePatchMode;
  /** Descriptive section heading (e.g. `"## Rate limit fallback"` or `"## Notes"`). */
  readonly heading?: string;
  /** Existing section heading to append under when `mode === "append-to-section"`. */
  readonly targetSectionHeading?: string;
  /** Concise plain-English capture title used to derive the heading. */
  readonly captureTitle?: string;
  /** Appended Markdown prose (paragraphs or bullets) added by this draft. */
  readonly sectionBody: string;
  /** Optional `wikiwiz_capture` kind (`"decision-hint" | "design-research" | "landmine-trap" | "working-note"`). */
  readonly captureKind?: string;
  /** Optional extra scopes introduced by the additive capture. */
  readonly addedScopes?: readonly ScopeSelector[];
  readonly [key: string]: unknown;
}

/**
 * Structured JSON patch metadata persisted in `proposals.structured_patch_json`.
 * Covers typed additive patches (`ProposalAdditiveStructuredPatch`), `D018` multi-author sync
 * conflicts, Harvester plain titles, housekeeping markers, and forward-compatible patch objects.
 */
export type ProposalStructuredPatch =
  | ProposalAdditiveStructuredPatch
  | (Readonly<Record<string, unknown>> & {
      readonly kind?: string;
      readonly housekeeping?: boolean;
      readonly harvesterPlainTitle?: string;
    });

/**
 * Runtime type guard validating a `ProposalAdditiveStructuredPatch` payload (`WOS-190` / `WOS-191`).
 */
export function isProposalAdditiveStructuredPatch(
  value: unknown,
): value is ProposalAdditiveStructuredPatch {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.kind !== "additive-section" && record.kind !== "additive-append") {
    return false;
  }
  if (!isProposalAdditivePatchMode(record.mode)) {
    return false;
  }
  if (typeof record.sectionBody !== "string" || record.sectionBody.trim().length === 0) {
    return false;
  }
  for (const optionalTextKey of [
    "heading",
    "targetSectionHeading",
    "captureTitle",
    "captureKind",
  ] as const) {
    if (record[optionalTextKey] !== undefined && typeof record[optionalTextKey] !== "string") {
      return false;
    }
  }
  if (
    record.addedScopes !== undefined &&
    (!Array.isArray(record.addedScopes) ||
      record.addedScopes.some((entry) => typeof entry !== "string"))
  ) {
    return false;
  }
  return true;
}

/** One section-level overlap reported by the 3-way Markdown merger (zero Git conflict markers). */
export interface MarkdownConflictSection {
  readonly key: string;
  readonly heading: string;
  /** Current canonical document text (`ours`) for this section. */
  readonly oursText: string;
  /** Incoming/proposed draft text (`theirs`) for this section. */
  readonly theirsText: string;
  /** Common ancestor text for this section (`null` when unavailable or absent in base). */
  readonly baseText: string | null;
}

/**
 * Shared 3-way Markdown merger input contract (`packages/runtime/src/merge.ts`, `WOS-190` / `WOS-191`),
 * reused by both `D018` Git sync (`storage.ts`) and `D007` Inbox proposal auto-rebasing (`proposals.ts`).
 */
export interface ThreeWayMarkdownMergeInput {
  /** Common ancestor Markdown (`null` when unavailable). */
  readonly baseMarkdown: string | null;
  /** Current canonical document Markdown on disk / head (`ours`). */
  readonly currentMarkdown: string;
  /** Incoming or proposed Markdown document (`theirs`). */
  readonly proposedMarkdown: string;
  /** Optional additive patch intent enabling clean append/section composition. */
  readonly structuredPatch?: ProposalStructuredPatch | null;
}

/**
 * Deterministic 3-way frontmatter + section + append/paragraph-level Markdown merge result
 * (`D018` §5 + `D007` Sprint 18 amendment, `sync_never_writes_git_conflict_markers: true`).
 */
export interface ThreeWayMarkdownMergeResult {
  /** `true` when frontmatter and every body section composed cleanly with zero overlaps. */
  readonly clean: boolean;
  /** Composed Markdown preferring `currentMarkdown` (`ours`) on any conflicting section. */
  readonly mergedMarkdown: string;
  /** Composed Markdown preferring `proposedMarkdown` (`theirs`) on any conflicting section. */
  readonly theirsPreferredMarkdown: string;
  /**
   * Deterministic non-destructive "Keep both" candidate composing current head plus incoming
   * changes with zero Git `<<<<<<<` conflict markers (`WOS-190` / `WOS-191` / `WOS-192`).
   */
  readonly keepBothMarkdown?: string;
  /** Conflicting sections requiring explicit human resolution (empty when `clean === true`). */
  readonly conflictingSections: readonly MarkdownConflictSection[];
  /** Count of disjoint or append-only sections composed automatically (collapsible in `Before & after`). */
  readonly autoMergedSectionCount: number;
  /** `true` when scalar YAML frontmatter keys conflicted (outside auto-merged `scopes` / `links`). */
  readonly frontmatterConflict: boolean;
  /** Conflicting frontmatter field names when `frontmatterConflict === true`. */
  readonly conflictingFrontmatterKeys?: readonly string[];
}

/** Alias matching `storage.ts` naming so Git sync and proposal auto-rebase share one contract. */
export type ThreeWayMergeResult = ThreeWayMarkdownMergeResult;

/** Function contract implemented by `packages/runtime/src/merge.ts` (`WOS-191`). */
export type ThreeWayMarkdownMerger = (
  input: ThreeWayMarkdownMergeInput,
) => ThreeWayMarkdownMergeResult;

/**
 * Complete 3-way rebase evaluation for one staged proposal against current canonical head
 * (`D007` Sprint 18 amendment, `WOS-190` / `WOS-191`).
 */
export interface ProposalRebaseEvaluation {
  readonly baseFreshness: ProposalBaseFreshness;
  readonly rebaseStatus: ProposalRebaseStatus;
  readonly ancestorSource: ProposalAncestorSource;
  readonly headContentSha256: string | null;
  /** Cleanly composed Markdown when `rebaseStatus === "auto-rebased"` (`null` otherwise). */
  readonly rebasedMarkdown: string | null;
  /** Non-destructive keep-both Markdown candidate on `"conflict"` / `"missing-ancestor"` (`null` when clean). */
  readonly keepBothMarkdown: string | null;
  readonly conflictSections: readonly MarkdownConflictSection[];
  readonly autoMergedSectionCount: number;
  readonly frontmatterConflict: boolean;
  readonly conflictingFrontmatterKeys?: readonly string[];
}

/**
 * Evaluates whether a staged proposal's recorded `baseContentSha256` still matches the
 * canonical target node on `refs/heads/main` (`D007`, `WOS-44` / `WOS-45` / `WOS-46` / `WOS-47`,
 * amended in Sprint 18 `WOS-190` for 3-way auto-rebase).
 *
 * Callers supplying only SHAs keep exact legacy `"fresh" | "stale-base"` behavior. Callers
 * supplying an evaluated `rebaseStatus` map `"auto-rebased"` -> `"rebased"` so cleanly rebased
 * sibling drafts stay 1-click approvable while true conflicts and missing-ancestor drafts stay
 * `"stale-base"` until resolved via `Keep both`, `Edit & combine`, or `Dismiss`.
 */
export function computeProposalBaseFreshness(input: {
  readonly operation: ProposalOperation;
  readonly baseContentSha256: string | null | undefined;
  readonly currentHeadSha256: string | null | undefined;
  readonly rebaseStatus?: ProposalRebaseStatus;
}): ProposalBaseFreshness {
  if (input.rebaseStatus !== undefined && isProposalRebaseStatus(input.rebaseStatus)) {
    switch (input.rebaseStatus) {
      case "up-to-date":
        return "fresh";
      case "auto-rebased":
        return "rebased";
      case "conflict":
      case "missing-ancestor":
        return "stale-base";
    }
  }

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
  /**
   * Optional full canonical ancestor Markdown at staging time (`proposals.base_markdown`, `WOS-190`),
   * enabling deterministic 3-way auto-rebase and conflict resolution when concurrent edits land.
   */
  readonly baseMarkdown?: string | null;
  /** Complete proposed Markdown document (or updated node representation) for Inbox preview and ratification. */
  readonly proposedMarkdown: string;
  /** Optional structured JSON patch metadata (e.g. additive capture intent or frontmatter/section operations). */
  readonly structuredPatch?: ProposalStructuredPatch | null;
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
  /** Optional pending proposal IDs on the same `targetNodeId` superseded by this combined draft. */
  readonly replacesProposalIds?: readonly string[];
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
  /** Persisted 3-way ancestor Markdown at staging time (`null` for legacy/create-node rows, `WOS-190`). */
  readonly baseMarkdown?: string | null;
  readonly proposedMarkdown: string;
  readonly structuredPatch: ProposalStructuredPatch | null;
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
  /** Freshness of `baseContentSha256` against canonical `refs/heads/main` (`D007`, `WOS-44` / `WOS-190`). */
  readonly baseFreshness?: ProposalBaseFreshness;
  /** Optional 3-way rebase evaluation status when evaluated against current head (`WOS-190` / `WOS-191`). */
  readonly rebaseStatus?: ProposalRebaseStatus;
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
  /** Optional earlier pending proposal IDs superseded when this combined draft was staged. */
  readonly replacesProposalIds?: readonly string[];
}

/** Alias matching Sprint 4 (`WOS-44`) `ProposalRecord` naming across core & plugin callers. */
export type ProposalRecord = StagedProposalRecord;

export const PROPOSAL_REVIEW_DECISIONS = [
  "accept",
  "edit-and-ratify",
  "reject",
] as const;

export type ProposalReviewDecision = (typeof PROPOSAL_REVIEW_DECISIONS)[number];

/**
 * Explicit merge/conflict resolution mode supplied alongside `ProposalReviewInput.decision`
 * (`D007` Sprint 18 amendment, `WOS-190` / `WOS-191` / `WOS-192`).
 *
 * Preserves immutable `ProposalReviewDecision` (`telemetry.sqlite` CHECK constraint) and
 * `ProposalStatus` (`staging.sqlite` CHECK constraint) while encoding how a diverged draft
 * applies atomically against `expectedHeadSha256`:
 * - `"rebased"` — apply the cleanly 3-way auto-rebased Markdown (`decision: "accept"`).
 * - `"keep-both"` — apply the deterministic non-destructive keep-both candidate (`decision: "accept"` or `"edit-and-ratify"`).
 * - `"manual-combine"` — apply human-edited combined Markdown (`decision: "edit-and-ratify"` with `editedMarkdown`).
 */
export const PROPOSAL_REVIEW_RESOLUTIONS = [
  "rebased",
  "keep-both",
  "manual-combine",
] as const;

export type ProposalReviewResolution = (typeof PROPOSAL_REVIEW_RESOLUTIONS)[number];

export function isProposalReviewResolution(value: unknown): value is ProposalReviewResolution {
  return (
    typeof value === "string" &&
    (PROPOSAL_REVIEW_RESOLUTIONS as readonly string[]).includes(value)
  );
}

export interface ProposalReviewInput {
  readonly proposalId: string;
  readonly decision: ProposalReviewDecision;
  readonly reviewer: string;
  /** Required explanation on `"reject"`, optional note on `"accept"` / `"edit-and-ratify"`. */
  readonly reason?: string;
  /** Edited Markdown supplied when `decision === "edit-and-ratify"` (or applied rebased Markdown). */
  readonly editedMarkdown?: string;
  /** Commit SHA recorded once the ratified Markdown change is committed. */
  readonly appliedCommitSha?: string;
  /** `true` when approved directly from the Inbox card without opening the inline document (`D020` §2). */
  readonly approveDirectly?: boolean;
  /**
   * Optional 64-char SHA-256 hex digest of the target document head observed at preview time
   * (`D007` Sprint 18 atomic CAS, `WOS-190` / `WOS-191`). Allows approving cleanly rebased drafts,
   * applying `"keep-both"`, or saving `"edit-and-ratify"` against the current document head while
   * still rejecting with `409 CONFLICT` if the document changed *again* between preview and review.
   */
  readonly expectedHeadSha256?: string | null;
  /**
   * Optional conflict/rebase resolution strategy (`"rebased" | "keep-both" | "manual-combine"`).
   */
  readonly resolution?: ProposalReviewResolution;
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
