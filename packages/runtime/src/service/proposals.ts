/**
 * `proposals.list` / `proposals.submit` / `proposals.review` Host handlers (`WOS-5`).
 *
 * Backs the Ratification Inbox: lists staged Context Diffs joined with their canonical target
 * node, stages new proposals from producer sessions, and applies ratified Markdown to the vault
 * while recording telemetry receipts in `.wikiwiz/telemetry.sqlite`.
 *
 * `D003` invariants enforced here:
 * - `proposals.submit` only ever stages; it can never mutate canonical Markdown.
 * - `proposals.review` is the sole handler that promotes a staged Context Diff to canonical
 *   Markdown, and only on an explicit human `accept` / `edit-and-ratify` decision.
 * - `reject` requires a non-empty reason and leaves the vault untouched.
 * - Ratification never commits: the Markdown is written into the working tree and the runtime
 *   re-reads it, rebuilding `.wikiwiz/index.sqlite` before the result is returned.
 * - Staged optimistic-CAS bases (`baseContentSha256`) are re-checked at review time so a
 *   proposal can never overwrite a target a human edited after the proposal was staged.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  PROPOSAL_OPERATIONS,
  PROPOSAL_PRODUCER_TIERS,
  PROPOSAL_REVIEW_DECISIONS,
  PROPOSAL_REVIEW_RESOLUTIONS,
  PROPOSAL_STATUSES,
  TWO_TIER_UNDO_QUIET_WINDOW_MS,
  computeProposalBaseFreshness,
  isEpistemicStatus,
  isNodeType,
  isProposalAdditiveStructuredPatch,
  isProposalReviewResolution,
  openStagingStore,
  parseWikiNode,
} from "@wikiwiz/core";
import type {
  ApprovalSettingsConfig,
  ProposalAncestorSource,
  ProposalDirectApproveReceipt,
  ProposalOperation,
  ProposalProducerTier,
  ProposalRebaseEvaluation,
  ProposalReviewDecision,
  ProposalReviewInput,
  ProposalReviewResolution,
  ProposalReviewTelemetryEvent,
  ProposalStatus,
  ProposalSubmission,
  ProposalUndoReceipt,
  RecentChangesStore,
  StagedProposalRecord,
  TelemetryStore,
  VaultSnapshot,
  WikiNode,
} from "@wikiwiz/core";

import { threeWayMergeMarkdownWithInput } from "../merge.js";

import { readApprovalSettings, evaluateApprovalRouting } from "../approvals.js";
import {
  buildProposalPlainSummary,
  stripCaptureProvenanceFooter,
} from "../prompts.js";
import { createUninitializedWorkspaceSummary } from "../contracts.js";
import type {
  ChangesUndoResult,
  InboxProposalItem,
  ProposalReviewParams,
  ProposalReviewResult,
  ProposalSubmitParams,
  ProposalSubmitResult,
  ProposalTargetNodeSnapshot,
  ProposalsDraftCombinedParams,
  ProposalsDraftCombinedResult,
  ProposalsGetRevisionParams,
  ProposalsGetRevisionResult,
  ProposalsListParams,
  ProposalsListResult,
  ProposalsRestoreSupersededParams,
  ProposalsRestoreSupersededResult,
} from "../contracts.js";
import type { WikiWizLlmAdapter } from "../llm.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { formatSecretRedactionNotice, scrubInlineSecrets } from "../secret-scrubber.js";
import { conflict, notFound, validationError } from "../errors.js";
import { isExistingUninitializedWorkspaceDir } from "../onboarding.js";
import { readWorkspaceManifestIdentity } from "../workspace-registry.js";
import {
  buildProposalBriefV2,
  buildProposalBriefV2ForRecord,
  buildProposalHumanBriefForRecord,
  sanitizeStagedProposalProse,
} from "../proposal-brief.js";
import {
  assertBaseContentMatches,
  assertCreateTargetIsFree,
  assertTargetNodeExists,
  computeEditDistanceChars,
  isNodePathForId,
  nodeIdFromRelativePath,
  readVaultMarkdown,
  resolveVaultWriteTarget,
  writeVaultMarkdown,
} from "../write.js";
import type { VaultWriteTarget } from "../write.js";
import {
  commitWikiChanges,
  resolveRatificationCommitMode,
  WikiCommitError,
} from "../git-sync.js";
import {
  applySupersedeAndStalenessCascade,
  findAppliedLocalNode,
  findSnapshotNode,
  findSnapshotNodeByPath,
  parseCandidateNodeMarkdown,
  validateContentSha256,
  validateProvenanceRefs,
  validateScopeSelectors,
} from "./atlas.js";
import {
  lookupRecentChangeUndoneAtByProposalIds,
  recordVaultWriteAndQueueBackgroundSync,
  type RecentChangesServiceOptions,
} from "./recent-changes.js";

/** Default page size for `proposals.list` (Ratification Inbox). */
const DEFAULT_PROPOSAL_LIST_LIMIT = 50;

/** Hard ceiling matching the staging store's own clamp. */
const MAX_PROPOSAL_LIST_LIMIT = 500;

const PROPOSAL_OPERATION_SET: ReadonlySet<string> = new Set(PROPOSAL_OPERATIONS);
const PROPOSAL_STATUS_SET: ReadonlySet<string> = new Set(PROPOSAL_STATUSES);
const PROPOSAL_PRODUCER_TIER_SET: ReadonlySet<string> = new Set(PROPOSAL_PRODUCER_TIERS);
const PROPOSAL_REVIEW_DECISION_SET: ReadonlySet<string> = new Set(PROPOSAL_REVIEW_DECISIONS);
const ATLAS_STAGEABLE_OPERATIONS: ReadonlySet<ProposalOperation> = new Set<ProposalOperation>([
  "create-node",
  "patch-node",
  "supersede-node",
]);

/* -------------------------------------------------------------------------------------------- */
/* Runtime guards                                                                                */
/* -------------------------------------------------------------------------------------------- */

function isProposalOperation(value: unknown): value is ProposalOperation {
  return typeof value === "string" && PROPOSAL_OPERATION_SET.has(value);
}

function isProposalStatus(value: unknown): value is ProposalStatus {
  return typeof value === "string" && PROPOSAL_STATUS_SET.has(value);
}

function isProposalProducerTier(value: unknown): value is ProposalProducerTier {
  return typeof value === "string" && PROPOSAL_PRODUCER_TIER_SET.has(value);
}

function isProposalReviewDecision(value: unknown): value is ProposalReviewDecision {
  return typeof value === "string" && PROPOSAL_REVIEW_DECISION_SET.has(value);
}

function requireNonEmptyText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError(`${field} must be a non-empty string.`);
  }
  return value.trim();
}

/** Deterministic Inbox ordering: newest first, then proposal id ascending as the tie-breaker. */
function compareProposalOrder(left: StagedProposalRecord, right: StagedProposalRecord): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt < right.createdAt ? 1 : -1;
  }
  return left.proposalId < right.proposalId
    ? -1
    : left.proposalId > right.proposalId
      ? 1
      : 0;
}

function clampListLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return DEFAULT_PROPOSAL_LIST_LIMIT;
  }
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    throw validationError("limit must be a finite number when provided.");
  }
  const floored = Math.trunc(limit);
  if (floored < 1) {
    return 1;
  }
  return Math.min(floored, MAX_PROPOSAL_LIST_LIMIT);
}

/** Reads every staged proposal from the sidecar (bounded per status by the store's own clamp). */
function readAllProposals(stagingStore: {
  listProposals(options?: {
    readonly status?: ProposalStatus;
    readonly targetNodeId?: string;
    readonly limit?: number;
  }): readonly StagedProposalRecord[];
}): readonly StagedProposalRecord[] {
  const byId = new Map<string, StagedProposalRecord>();
  for (const status of PROPOSAL_STATUSES) {
    const records = stagingStore.listProposals({ status, limit: MAX_PROPOSAL_LIST_LIMIT });
    for (const record of records) {
      if (!byId.has(record.proposalId)) {
        byId.set(record.proposalId, record);
      }
    }
  }
  return [...byId.values()];
}

/** Non-status Inbox filters shared by the page and its `countsByStatus` summary. */
function matchesInboxFilters(
  record: StagedProposalRecord,
  params: ProposalsListParams,
): boolean {
  if (params.producerId !== undefined && params.producerId.trim().length > 0) {
    if (record.producerId !== params.producerId.trim()) {
      return false;
    }
  }
  if (params.modelTier !== undefined && record.modelTier !== params.modelTier) {
    return false;
  }
  if (params.candidateNodeType !== undefined && record.candidateNodeType !== params.candidateNodeType) {
    return false;
  }
  if (
    params.candidateEpistemicStatus !== undefined &&
    record.candidateEpistemicStatus !== params.candidateEpistemicStatus
  ) {
    return false;
  }
  if (params.targetNodeId !== undefined && record.targetNodeId !== params.targetNodeId.trim()) {
    return false;
  }
  return true;
}

function countByStatus(
  records: readonly StagedProposalRecord[],
): Readonly<Record<ProposalStatus, number>> {
  const counts: Record<ProposalStatus, number> = {
    pending: 0,
    accepted: 0,
    "edited-and-accepted": 0,
    rejected: 0,
    superseded: 0,
  };
  for (const record of records) {
    counts[record.status] += 1;
  }
  return counts;
}

function toTargetNodeSnapshot(node: WikiNode): ProposalTargetNodeSnapshot {
  return {
    id: node.id,
    title: node.title,
    type: node.type,
    status: node.status,
    ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
    owners: node.owners,
    scopes: node.scopes,
    invariants: node.invariants,
    relativePath: node.provenance.relativePath,
    contentSha256: node.provenance.contentSha256,
    rawMarkdown: node.rawMarkdown,
  };
}

function targetNodeById(snapshot: VaultSnapshot): ReadonlyMap<string, WikiNode> {
  const byId = new Map<string, WikiNode>();
  for (const node of snapshot.nodes) {
    byId.set(node.id, node);
  }
  return byId;
}

/* -------------------------------------------------------------------------------------------- */
/* `proposals.list`                                                                              */
/* -------------------------------------------------------------------------------------------- */

function validateListFilters(params: ProposalsListParams): {
  readonly statuses: ReadonlySet<ProposalStatus> | null;
  readonly limit: number;
} {
  if (params.statuses !== undefined) {
    if (!Array.isArray(params.statuses)) {
      throw validationError("statuses must be an array of proposal statuses.");
    }
    for (const status of params.statuses) {
      if (!isProposalStatus(status)) {
        throw validationError(`status is not a canonical proposal status: ${String(status)}`);
      }
    }
  }
  if (params.modelTier !== undefined && !isProposalProducerTier(params.modelTier)) {
    throw validationError(
      `modelTier is not a canonical producer tier: ${String(params.modelTier)}`,
    );
  }
  if (params.candidateNodeType !== undefined && !isNodeType(params.candidateNodeType)) {
    throw validationError(
      `candidateNodeType is not a canonical node type: ${String(params.candidateNodeType)}`,
    );
  }
  if (
    params.candidateEpistemicStatus !== undefined &&
    !isEpistemicStatus(params.candidateEpistemicStatus)
  ) {
    throw validationError(
      `candidateEpistemicStatus is not a canonical epistemic status: ${String(params.candidateEpistemicStatus)}`,
    );
  }
  if (params.producerId !== undefined && typeof params.producerId !== "string") {
    throw validationError("producerId must be a string when provided.");
  }
  if (params.targetNodeId !== undefined) {
    requireNonEmptyText(params.targetNodeId, "targetNodeId");
  }
  return {
    statuses:
      params.statuses !== undefined && params.statuses.length > 0
        ? new Set(params.statuses)
        : null,
    limit: clampListLimit(params.limit),
  };
}

export interface ProposalsListOptions {
  readonly recentChangesStore?: RecentChangesStore;
  readonly now?: () => Date;
}

export interface SubmitProposalOptions {
  readonly recentChangesStore?: RecentChangesStore;
  readonly approvalSettings?: ApprovalSettingsConfig;
  readonly transcriptVerification?: {
    readonly supported: boolean;
    readonly verified: boolean;
  };
  readonly hostLabel?: string;
  readonly harness?: string;
  /**
   * Model-facing `proposals_submit` tool allows legacy fixture path casing (such as
   * `wiki/d003-human.md` for `D003-human`) when staging into Inbox, while still running full
   * structural validation before any Tier 2 auto-save.
   */
  readonly allowCaseInsensitivePathId?: boolean;
  /** Optional `recent_changes` / background commit queue options (`D018` / `D019`). */
  readonly recentChangesOptions?: RecentChangesServiceOptions;
}

export interface ReviewProposalOptions {
  readonly recentChangesStore?: RecentChangesStore;
  readonly now?: () => Date;
  /** Optional `recent_changes` / background commit queue options (`D018` / `D019`). */
  readonly recentChangesOptions?: RecentChangesServiceOptions;
}

export interface UndoProposalChangeOptions {
  readonly recentChangesStore: RecentChangesStore;
  readonly now?: () => Date;
}

function startOfUtcDayIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

function readCountsByStatus(
  stagingStore: {
    countProposalsByStatus?: (filters?: {
      readonly producerId?: string;
      readonly modelTier?: ProposalProducerTier;
      readonly candidateNodeType?: ProposalSubmission["candidateNodeType"];
      readonly candidateEpistemicStatus?: ProposalSubmission["candidateEpistemicStatus"];
      readonly targetNodeId?: string;
    }) => Readonly<Record<ProposalStatus, number>>;
  },
  params: ProposalsListParams,
): Readonly<Record<ProposalStatus, number>> | null {
  if (typeof stagingStore.countProposalsByStatus !== "function") {
    return null;
  }
  return stagingStore.countProposalsByStatus({
    ...(params.producerId !== undefined && params.producerId.trim().length > 0
      ? { producerId: params.producerId.trim() }
      : {}),
    ...(params.modelTier !== undefined ? { modelTier: params.modelTier } : {}),
    ...(params.candidateNodeType !== undefined
      ? { candidateNodeType: params.candidateNodeType }
      : {}),
    ...(params.candidateEpistemicStatus !== undefined
      ? { candidateEpistemicStatus: params.candidateEpistemicStatus }
      : {}),
    ...(params.targetNodeId !== undefined && params.targetNodeId.trim().length > 0
      ? { targetNodeId: params.targetNodeId.trim() }
      : {}),
  });
}

function readProposalsForStatuses(
  stagingStore: {
    listProposals(options?: {
      readonly status?: ProposalStatus;
      readonly targetNodeId?: string;
      readonly limit?: number;
    }): readonly StagedProposalRecord[];
  },
  statuses: ReadonlySet<ProposalStatus> | null,
  params: ProposalsListParams,
): readonly StagedProposalRecord[] {
  const targetNodeId =
    params.targetNodeId !== undefined && params.targetNodeId.trim().length > 0
      ? params.targetNodeId.trim()
      : undefined;
  if (statuses === null) {
    const records = stagingStore.listProposals({
      ...(targetNodeId !== undefined ? { targetNodeId } : {}),
      limit: MAX_PROPOSAL_LIST_LIMIT,
    });
    return records;
  }
  const byId = new Map<string, StagedProposalRecord>();
  for (const status of statuses) {
    const records = stagingStore.listProposals({
      status,
      ...(targetNodeId !== undefined ? { targetNodeId } : {}),
      limit: MAX_PROPOSAL_LIST_LIMIT,
    });
    for (const record of records) {
      if (!byId.has(record.proposalId)) {
        byId.set(record.proposalId, record);
      }
    }
  }
  return [...byId.values()];
}

export function getProposalsRevision(
  runtime: WorkspaceRuntime,
  _params: ProposalsGetRevisionParams,
  signal?: AbortSignal,
  options: {
    readonly getStagingStore?: (stagingDbPath: string) => {
      getStagingRevision(): {
        readonly revision: string;
        readonly pendingCount: number;
        readonly latestUpdatedAt: string | null;
      };
    };
  } = {},
): ProposalsGetRevisionResult {
  assertNotAborted(signal);
  const vaultRoot = path.resolve(runtime.workspacePath);
  if (isExistingUninitializedWorkspaceDir(vaultRoot)) {
    const uninitialized = createUninitializedWorkspaceSummary({ workspacePath: vaultRoot });
    return {
      workspaceId: uninitialized.workspaceId,
      revision: "0:none:empty",
      pendingCount: 0,
      latestUpdatedAt: null,
    };
  }
  const identity = readWorkspaceManifestIdentity(vaultRoot);
  if (identity === null) {
    const uninitialized = createUninitializedWorkspaceSummary({ workspacePath: vaultRoot });
    return {
      workspaceId: uninitialized.workspaceId,
      revision: "0:none:empty",
      pendingCount: 0,
      latestUpdatedAt: null,
    };
  }
  const rel = identity.manifest.storage.stagingStore || ".wikiwiz/staging.sqlite";
  const stagingDbPath = path.resolve(vaultRoot, rel);
  const relativeToRoot = path.relative(vaultRoot, stagingDbPath);
  if (
    relativeToRoot.length === 0 ||
    relativeToRoot.startsWith("..") ||
    path.isAbsolute(relativeToRoot) ||
    !fs.existsSync(stagingDbPath)
  ) {
    return {
      workspaceId: identity.workspaceId,
      revision: "0:none:missing",
      pendingCount: 0,
      latestUpdatedAt: null,
    };
  }
  if (options.getStagingStore !== undefined) {
    const rev = options.getStagingStore(stagingDbPath).getStagingRevision();
    return {
      workspaceId: identity.workspaceId,
      revision: rev.revision,
      pendingCount: rev.pendingCount,
      latestUpdatedAt: rev.latestUpdatedAt,
    };
  }
  const store = openStagingStore(stagingDbPath);
  try {
    const rev = store.getStagingRevision();
    return {
      workspaceId: identity.workspaceId,
      revision: rev.revision,
      pendingCount: rev.pendingCount,
      latestUpdatedAt: rev.latestUpdatedAt,
    };
  } finally {
    store.close();
  }
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const MAX_GIT_ANCESTOR_COMMITS = 20 as const;

function lookupGitBlobBySha256(
  workspacePath: string | undefined,
  relativePath: string,
  targetSha256: string,
): string | null {
  if (!workspacePath) {
    return null;
  }
  try {
    const logOut = execFileSync(
      "git",
      ["-C", workspacePath, "log", `-n`, String(MAX_GIT_ANCESTOR_COMMITS), "--format=%H", "--", relativePath],
      { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    if (!logOut) {
      return null;
    }
    for (const commitSha of logOut.split(/\r?\n/u)) {
      const trimmed = commitSha.trim();
      if (!trimmed) continue;
      try {
        const content = execFileSync(
          "git",
          ["-C", workspacePath, "show", `${trimmed}:${relativePath}`],
          { encoding: "utf8", timeout: 3000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
        );
        if (sha256Hex(content) === targetSha256) {
          return content;
        }
      } catch {
        // Blob absent or unreadable in this commit; continue.
      }
    }
  } catch {
    return null;
  }
  return null;
}

function lookupRecentChangeAncestor(
  recentChangesStore: RecentChangesStore | undefined,
  nodeId: string,
  targetSha256: string,
): string | null {
  if (recentChangesStore === undefined || typeof recentChangesStore.listChanges !== "function") {
    return null;
  }
  try {
    const changes = recentChangesStore.listChanges({ limit: 100 });
    for (const change of changes) {
      if (change.nodeId !== nodeId) {
        continue;
      }
      if (typeof change.beforeMarkdown === "string" && sha256Hex(change.beforeMarkdown) === targetSha256) {
        return change.beforeMarkdown;
      }
      if (typeof change.afterMarkdown === "string" && sha256Hex(change.afterMarkdown) === targetSha256) {
        return change.afterMarkdown;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export interface EvaluateProposalRebaseContext {
  readonly recentChangesStore?: RecentChangesStore | undefined;
  readonly workspacePath?: string | undefined;
}

/**
 * Resolves the common ancestor Markdown for a diverged proposal in strict priority order
 * (`D007` Sprint 18 amendment, `WOS-191`):
 * `proposal.baseMarkdown` -> `recent_changes` receipt -> bounded Git blob -> additive `structuredPatch` -> `none`.
 */
export function resolveProposalAncestor(
  proposal: StagedProposalRecord,
  context: EvaluateProposalRebaseContext = {},
): { readonly source: ProposalAncestorSource; readonly markdown: string | null } {
  if (typeof proposal.baseMarkdown === "string") {
    return { source: "proposal-base-markdown", markdown: proposal.baseMarkdown };
  }
  if (proposal.baseContentSha256 !== null) {
    const fromReceipt = lookupRecentChangeAncestor(
      context.recentChangesStore,
      proposal.targetNodeId,
      proposal.baseContentSha256,
    );
    if (fromReceipt !== null) {
      return { source: "recent-changes-receipt", markdown: fromReceipt };
    }
    const fromGit = lookupGitBlobBySha256(
      context.workspacePath,
      proposal.targetRelativePath,
      proposal.baseContentSha256,
    );
    if (fromGit !== null) {
      return { source: "git-blob", markdown: fromGit };
    }
  }
  if (isProposalAdditiveStructuredPatch(proposal.structuredPatch)) {
    return { source: "structured-patch", markdown: null };
  }
  return { source: "none", markdown: null };
}

/**
 * Evaluates a staged proposal against the current canonical document head (`D007` Sprint 18
 * amendment, `WOS-191`). Cleanly composable sibling/append/disjoint edits return
 * `rebaseStatus: "auto-rebased"` and `baseFreshness: "rebased"` while true overlaps and
 * missing-ancestor drafts return `"stale-base"` with a non-destructive `keepBothMarkdown`.
 */
export function evaluateProposalRebase(
  proposal: StagedProposalRecord,
  currentTarget: WikiNode | null,
  context: EvaluateProposalRebaseContext = {},
): ProposalRebaseEvaluation {
  const headContentSha256 = currentTarget?.provenance.contentSha256 ?? null;

  if (proposal.operation === "create-node") {
    const hasCollision = currentTarget !== null;
    const rebaseStatus = hasCollision ? "conflict" : "up-to-date";
    return {
      baseFreshness: computeProposalBaseFreshness({
        operation: proposal.operation,
        baseContentSha256: proposal.baseContentSha256,
        currentHeadSha256: headContentSha256,
        rebaseStatus,
      }),
      rebaseStatus,
      ancestorSource: "none",
      headContentSha256,
      rebasedMarkdown: null,
      keepBothMarkdown: null,
      conflictSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }

  if (currentTarget === null) {
    return {
      baseFreshness: "stale-base",
      rebaseStatus: "missing-ancestor",
      ancestorSource: "none",
      headContentSha256: null,
      rebasedMarkdown: null,
      keepBothMarkdown: null,
      conflictSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }

  if (proposal.baseContentSha256 === null || headContentSha256 === proposal.baseContentSha256) {
    return {
      baseFreshness: "fresh",
      rebaseStatus: "up-to-date",
      ancestorSource:
        typeof proposal.baseMarkdown === "string" ? "proposal-base-markdown" : "none",
      headContentSha256,
      rebasedMarkdown: null,
      keepBothMarkdown: null,
      conflictSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }

  const ancestor = resolveProposalAncestor(proposal, context);
  const merge = threeWayMergeMarkdownWithInput({
    baseMarkdown: ancestor.markdown,
    currentMarkdown: currentTarget.rawMarkdown,
    proposedMarkdown: proposal.proposedMarkdown,
    structuredPatch: proposal.structuredPatch,
  });

  if (ancestor.source === "none") {
    return {
      baseFreshness: "stale-base",
      rebaseStatus: "missing-ancestor",
      ancestorSource: "none",
      headContentSha256,
      rebasedMarkdown: null,
      keepBothMarkdown: merge.keepBothMarkdown ?? merge.mergedMarkdown,
      conflictSections: merge.conflictingSections,
      autoMergedSectionCount: merge.autoMergedSectionCount,
      frontmatterConflict: merge.frontmatterConflict,
      ...(merge.conflictingFrontmatterKeys !== undefined
        ? { conflictingFrontmatterKeys: merge.conflictingFrontmatterKeys }
        : {}),
    };
  }

  if (merge.clean) {
    return {
      baseFreshness: "rebased",
      rebaseStatus: "auto-rebased",
      ancestorSource: ancestor.source,
      headContentSha256,
      rebasedMarkdown: merge.mergedMarkdown,
      keepBothMarkdown: null,
      conflictSections: [],
      autoMergedSectionCount: merge.autoMergedSectionCount,
      frontmatterConflict: false,
    };
  }

  return {
    baseFreshness: "stale-base",
    rebaseStatus: "conflict",
    ancestorSource: ancestor.source,
    headContentSha256,
    rebasedMarkdown: null,
    keepBothMarkdown: merge.keepBothMarkdown ?? merge.mergedMarkdown,
    conflictSections: merge.conflictingSections,
    autoMergedSectionCount: merge.autoMergedSectionCount,
    frontmatterConflict: merge.frontmatterConflict,
    ...(merge.conflictingFrontmatterKeys !== undefined
      ? { conflictingFrontmatterKeys: merge.conflictingFrontmatterKeys }
      : {}),
  };
}

export function listProposals(
  runtime: WorkspaceRuntime,
  params: ProposalsListParams,
  signal?: AbortSignal,
  options: ProposalsListOptions = {},
): ProposalsListResult {
  assertNotAborted(signal);
  const { statuses, limit } = validateListFilters(params);
  if (isExistingUninitializedWorkspaceDir(runtime.workspacePath)) {
    const uninitialized = createUninitializedWorkspaceSummary({
      workspacePath: runtime.workspacePath,
    });
    return {
      workspaceId: uninitialized.workspaceId,
      countsByStatus: countByStatus([]),
      items: [],
    };
  }
  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  const sqlCounts = readCountsByStatus(prepared.stagingStore, params);
  let countsByStatus: Readonly<Record<ProposalStatus, number>>;
  let candidateRecords: readonly StagedProposalRecord[];
  if (sqlCounts !== null) {
    // Fast path: SQL `GROUP BY` computes all 5 status counts without hydrating historical blobs,
    // and we fetch only the requested `statuses` rows (e.g. `["pending"]` for Inbox).
    countsByStatus = sqlCounts;
    candidateRecords = readProposalsForStatuses(prepared.stagingStore, statuses, params).filter(
      (record) => matchesInboxFilters(record, params),
    );
  } else {
    const scopedRecords = readAllProposals(prepared.stagingStore).filter((record) =>
      matchesInboxFilters(record, params),
    );
    countsByStatus = countByStatus(scopedRecords);
    candidateRecords = scopedRecords.filter(
      (record) => statuses === null || statuses.has(record.status),
    );
  }
  const pageRecords = [...candidateRecords].sort(compareProposalOrder).slice(0, limit);
  const acceptedForUndoneJoin = pageRecords
    .filter(
      (record) => record.status === "accepted" || record.status === "edited-and-accepted",
    )
    .map((record) => ({
      proposalId: record.proposalId,
      targetNodeId: record.targetNodeId,
    }));
  const undoneAtByProposalId =
    acceptedForUndoneJoin.length > 0
      ? lookupRecentChangeUndoneAtByProposalIds(
          prepared.stagingStore.database,
          options.recentChangesStore,
          acceptedForUndoneJoin,
        )
      : new Map<string, string | null>();
  const nodesById = targetNodeById(prepared.snapshot);
  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const items: readonly InboxProposalItem[] = pageRecords.map((proposal) => {
    const isAcceptedHistory =
      proposal.status === "accepted" || proposal.status === "edited-and-accepted";
    const target = nodesById.get(proposal.targetNodeId) ?? null;
    const currentHeadSha256 = target?.provenance.contentSha256 ?? null;
    // Legacy pre-`D010` drafts are healed on the wire copy only (`capture_prose_forbids_tool_tags`).
    const wireProposal = sanitizeStagedProposalProse(proposal);
    const rebaseEval = evaluateProposalRebase(wireProposal, target, {
      recentChangesStore: options.recentChangesStore,
      workspacePath: runtime.workspacePath,
    });
    const effectiveProposedMarkdown =
      rebaseEval.rebaseStatus === "auto-rebased" && rebaseEval.rebasedMarkdown !== null
        ? rebaseEval.rebasedMarkdown
        : wireProposal.proposedMarkdown;
    const diffProposal: StagedProposalRecord =
      effectiveProposedMarkdown === wireProposal.proposedMarkdown
        ? wireProposal
        : { ...wireProposal, proposedMarkdown: effectiveProposedMarkdown };
    const inboundEdges = prepared.indexStore.getInboundEdges(wireProposal.targetNodeId);
    const inboundLinkedTitles: string[] = [];
    const seenInbound = new Set<string>();
    for (const edge of inboundEdges) {
      if (edge.isExternalUri || edge.sourceId === wireProposal.targetNodeId) {
        continue;
      }
      if (seenInbound.has(edge.sourceId)) {
        continue;
      }
      seenInbound.add(edge.sourceId);
      const sourceNode = nodesById.get(edge.sourceId);
      inboundLinkedTitles.push(sourceNode?.navTitle ?? sourceNode?.title ?? edge.sourceId);
    }
    const supersededTitle = wireProposal.supersedesNodeId
      ? (nodesById.get(wireProposal.supersedesNodeId)?.title ?? wireProposal.supersedesNodeId)
      : null;
    const briefV2 = buildProposalBriefV2ForRecord(diffProposal, target, {
      inboundLinkedTitles,
      inboundLinkedCount: inboundLinkedTitles.length,
      supersededTitle,
      nowIso,
      ...(rebaseEval.autoMergedSectionCount > 0
        ? { autoMergedSectionCount: rebaseEval.autoMergedSectionCount }
        : {}),
    });
    const groupKey = wireProposal.groupKey ?? wireProposal.targetNodeId;
    return {
      proposal: { ...wireProposal, briefV2, groupKey },
      currentTargetNode: target === null ? null : toTargetNodeSnapshot(target),
      baseFreshness: rebaseEval.baseFreshness,
      currentHeadSha256,
      headContentSha256: rebaseEval.headContentSha256,
      rebaseStatus: rebaseEval.rebaseStatus,
      ancestorSource: rebaseEval.ancestorSource,
      rebasedMarkdown: rebaseEval.rebasedMarkdown,
      keepBothMarkdown: rebaseEval.keepBothMarkdown,
      conflictSections: rebaseEval.conflictSections,
      autoMergedSectionCount: rebaseEval.autoMergedSectionCount,
      frontmatterConflict: rebaseEval.frontmatterConflict,
      ...(rebaseEval.conflictingFrontmatterKeys !== undefined
        ? { conflictingFrontmatterKeys: rebaseEval.conflictingFrontmatterKeys }
        : {}),
      ...(isAcceptedHistory
        ? { undoneAt: undoneAtByProposalId.get(proposal.proposalId) ?? null }
        : {}),
      plainSummary: buildProposalPlainSummary({
        operation: wireProposal.operation,
        candidateNodeType: wireProposal.candidateNodeType,
        candidateEpistemicStatus: wireProposal.candidateEpistemicStatus,
        targetNodeId: wireProposal.targetNodeId,
        ...(target !== null ? { targetTitle: target.title } : {}),
        rationale: wireProposal.rationale,
        proposedMarkdown: effectiveProposedMarkdown,
        currentMarkdown: target?.rawMarkdown ?? null,
      }),
      // `D010`: keep `humanBrief` for backwards-compatible callers while `briefV2` powers D020.
      humanBrief: buildProposalHumanBriefForRecord(diffProposal, target),
      briefV2,
      groupKey,
      ...(wireProposal.userDirectedQuote !== undefined
        ? { userDirectedQuote: wireProposal.userDirectedQuote }
        : {}),
      ...(wireProposal.transcriptVerified !== undefined
        ? { transcriptVerified: wireProposal.transcriptVerified }
        : {}),
      ...(wireProposal.approvalCategory !== undefined
        ? { approvalCategory: wireProposal.approvalCategory }
        : {}),
    };
  });

  const autoSavedTodayCount =
    typeof options.recentChangesStore?.countAutoSavedSince === "function"
      ? options.recentChangesStore.countAutoSavedSince(
          startOfUtcDayIso(options.now?.() ?? new Date()),
        )
      : undefined;

  return {
    workspaceId: prepared.snapshot.manifest.workspace.id,
    countsByStatus,
    items,
    ...(autoSavedTodayCount !== undefined ? { autoSavedTodayCount } : {}),
  };
}

/* -------------------------------------------------------------------------------------------- */
/* `proposals.submit`                                                                            */
/* -------------------------------------------------------------------------------------------- */

/** Validates a submission and returns its normalized form (trimmed ids, normalized path). */
function normalizeProposalSubmission(
  rawSubmission: ProposalSubmission,
  runtime: WorkspaceRuntime,
  snapshot: VaultSnapshot,
  options: { readonly allowCaseInsensitivePathId?: boolean } = {},
): ProposalSubmission {
  if (rawSubmission === null || typeof rawSubmission !== "object") {
    throw validationError("submission must be a proposal submission object.");
  }
  if (!isProposalOperation(rawSubmission.operation)) {
    throw validationError(
      `operation is not supported: ${String(rawSubmission.operation)} (expected one of ${PROPOSAL_OPERATIONS.join(", ")})`,
    );
  }
  const targetNodeId = requireNonEmptyText(rawSubmission.targetNodeId, "targetNodeId");
  if (!isNodeType(rawSubmission.candidateNodeType)) {
    throw validationError(
      `candidateNodeType is not a canonical node type: ${String(rawSubmission.candidateNodeType)}`,
    );
  }
  if (!isEpistemicStatus(rawSubmission.candidateEpistemicStatus)) {
    throw validationError(
      `candidateEpistemicStatus is not a canonical epistemic status: ${String(rawSubmission.candidateEpistemicStatus)}`,
    );
  }
  if (!isProposalProducerTier(rawSubmission.modelTier)) {
    throw validationError(
      `modelTier is not a valid producer tier: ${String(rawSubmission.modelTier)} (expected one of ${PROPOSAL_PRODUCER_TIERS.join(", ")})`,
    );
  }
  const rawRationale = requireNonEmptyText(rawSubmission.rationale, "rationale");
  const rationaleScrub = scrubInlineSecrets(rawRationale);
  const markdownScrub = scrubInlineSecrets(rawSubmission.proposedMarkdown);
  const scrubbedProposedMarkdown = markdownScrub.text;

  let totalRedactedCount = rationaleScrub.redactedCount + markdownScrub.redactedCount;
  const matchedKindsSet = new Set<string>([
    ...rationaleScrub.matchedKinds,
    ...markdownScrub.matchedKinds,
  ]);
  const addScrubMetrics = (count: number, kinds: readonly string[]): void => {
    totalRedactedCount += count;
    for (const kind of kinds) {
      matchedKindsSet.add(kind);
    }
  };

  const producerId = requireNonEmptyText(rawSubmission.producerId, "producerId");
  const baseContentSha256 = validateContentSha256(rawSubmission.baseContentSha256);
  const scopes = validateScopeSelectors(rawSubmission.scopes);
  const provenanceRefs = validateProvenanceRefs(rawSubmission.provenanceRefs);
  if (
    rawSubmission.confidence !== undefined &&
    (typeof rawSubmission.confidence !== "number" ||
      !Number.isFinite(rawSubmission.confidence) ||
      rawSubmission.confidence < 0 ||
      rawSubmission.confidence > 1)
  ) {
    throw validationError("confidence must be a number in [0, 1] when provided.");
  }
  let supersedesNodeId: string | undefined;
  if (rawSubmission.supersedesNodeId !== undefined && rawSubmission.supersedesNodeId !== null) {
    supersedesNodeId = requireNonEmptyText(rawSubmission.supersedesNodeId, "supersedesNodeId");
    if (supersedesNodeId === targetNodeId) {
      throw validationError("supersedesNodeId must differ from targetNodeId.");
    }
  }

  const target = resolveVaultWriteTarget(
    runtime.workspacePath,
    snapshot.manifest,
    requireNonEmptyText(rawSubmission.targetRelativePath, "targetRelativePath"),
  );
  const pathMatchesId = options.allowCaseInsensitivePathId
    ? nodeIdFromRelativePath(target.relativePath).toLowerCase() === targetNodeId.toLowerCase()
    : isNodePathForId(target.relativePath, targetNodeId);
  if (!pathMatchesId) {
    throw validationError(
      `targetRelativePath must point at "<targetNodeId>.md" for targetNodeId "${targetNodeId}".`,
      { targetRelativePath: target.relativePath, targetNodeId },
    );
  }
  let candidate: WikiNode;
  if (options.allowCaseInsensitivePathId) {
    const parsed = parseWikiNode({
      rawMarkdown: scrubbedProposedMarkdown,
      relativePath: target.relativePath,
      workspaceId: snapshot.manifest.workspace.id,
      vaultRole: snapshot.manifest.workspace.role,
      inherited: false,
      sourceRef: "worktree",
      commitSha: null,
      blobSha: null,
    });
    const errors = parsed.diagnostics.filter(
      (d) => d.severity === "error" && d.code !== "FILENAME_ID_MISMATCH",
    );
    if (parsed.node === null || errors.length > 0) {
      // Delegate to `parseCandidateNodeMarkdown` so error message and `details.diagnostics` match.
      candidate = parseCandidateNodeMarkdown(
        scrubbedProposedMarkdown,
        target,
        snapshot.manifest,
      );
    } else {
      candidate = parsed.node;
    }
  } else {
    candidate = parseCandidateNodeMarkdown(
      scrubbedProposedMarkdown,
      target,
      snapshot.manifest,
    );
  }
  if (candidate.id !== targetNodeId) {
    throw validationError(
      `proposedMarkdown declares id "${candidate.id}" but targetNodeId is "${targetNodeId}".`,
      { targetNodeId, proposedNodeId: candidate.id },
    );
  }
  if (ATLAS_STAGEABLE_OPERATIONS.has(rawSubmission.operation)) {
    if (candidate.type !== rawSubmission.candidateNodeType) {
      throw validationError(
        `proposedMarkdown declares type "${candidate.type}" but candidateNodeType is "${rawSubmission.candidateNodeType}".`,
        { targetNodeId, markdownType: candidate.type },
      );
    }
    if (candidate.status !== rawSubmission.candidateEpistemicStatus) {
      throw validationError(
        `proposedMarkdown declares status "${candidate.status}" but candidateEpistemicStatus is "${rawSubmission.candidateEpistemicStatus}".`,
        { targetNodeId, markdownStatus: candidate.status },
      );
    }
  }

  let summary: string | undefined;
  if (rawSubmission.summary !== undefined) {
    if (typeof rawSubmission.summary !== "string") {
      throw validationError("summary must be a string when provided.");
    }
    const trimmedSummary = rawSubmission.summary.trim();
    if (trimmedSummary.length > 0) {
      const summaryScrub = scrubInlineSecrets(trimmedSummary);
      addScrubMetrics(summaryScrub.redactedCount, summaryScrub.matchedKinds);
      summary = summaryScrub.text;
    }
  }

  let implications: readonly string[] | undefined;
  if (rawSubmission.implications !== undefined) {
    if (
      !Array.isArray(rawSubmission.implications) ||
      rawSubmission.implications.some((entry) => typeof entry !== "string")
    ) {
      throw validationError("implications must be an array of strings when provided.");
    }
    const cleaned = rawSubmission.implications
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .map((entry) => {
        const entryScrub = scrubInlineSecrets(entry);
        addScrubMetrics(entryScrub.redactedCount, entryScrub.matchedKinds);
        return entryScrub.text;
      });
    if (cleaned.length > 0) {
      implications = cleaned;
    }
  }

  let userDirectedQuote: string | undefined;
  if (rawSubmission.userDirectedQuote !== undefined) {
    if (typeof rawSubmission.userDirectedQuote !== "string") {
      throw validationError("userDirectedQuote must be a string when provided.");
    }
    const trimmedQuote = rawSubmission.userDirectedQuote.trim();
    if (trimmedQuote.length > 0) {
      const quoteScrub = scrubInlineSecrets(trimmedQuote);
      addScrubMetrics(quoteScrub.redactedCount, quoteScrub.matchedKinds);
      userDirectedQuote = quoteScrub.text;
    }
  }

  let replacesProposalIds: readonly string[] | undefined;
  if (rawSubmission.replacesProposalIds !== undefined) {
    if (
      !Array.isArray(rawSubmission.replacesProposalIds) ||
      rawSubmission.replacesProposalIds.some(
        (entry) => typeof entry !== "string" || entry.trim().length === 0,
      )
    ) {
      throw validationError("replacesProposalIds must be an array of non-empty strings when provided.");
    }
    const deduped = [
      ...new Set(rawSubmission.replacesProposalIds.map((entry) => entry.trim())),
    ];
    if (deduped.length > 0) {
      replacesProposalIds = deduped;
    }
  }

  const rationale =
    totalRedactedCount > 0
      ? `${rationaleScrub.text}\n\n${formatSecretRedactionNotice(totalRedactedCount, [...matchedKindsSet])}`
      : rationaleScrub.text;

  // Note: `transcriptVerified` is NEVER accepted from raw submission input (`D019` §3).
  return {
    operation: rawSubmission.operation,
    targetNodeId,
    ...(supersedesNodeId !== undefined ? { supersedesNodeId } : {}),
    candidateNodeType: rawSubmission.candidateNodeType,
    candidateEpistemicStatus: rawSubmission.candidateEpistemicStatus,
    targetRelativePath: target.relativePath,
    ...(baseContentSha256 !== undefined ? { baseContentSha256 } : {}),
    ...(rawSubmission.baseMarkdown !== undefined ? { baseMarkdown: rawSubmission.baseMarkdown } : {}),
    proposedMarkdown: scrubbedProposedMarkdown,
    ...(rawSubmission.structuredPatch !== undefined && rawSubmission.structuredPatch !== null
      ? { structuredPatch: rawSubmission.structuredPatch }
      : {}),
    rationale,
    producerId,
    modelTier: rawSubmission.modelTier,
    ...(rawSubmission.confidence !== undefined
      ? { confidence: rawSubmission.confidence }
      : {}),
    ...(scopes.length > 0 ? { scopes } : {}),
    provenanceRefs,
    ...(summary !== undefined ? { summary } : {}),
    ...(implications !== undefined ? { implications } : {}),
    ...(userDirectedQuote !== undefined ? { userDirectedQuote } : {}),
    ...(replacesProposalIds !== undefined ? { replacesProposalIds } : {}),
  };
}

export function submitProposal(
  runtime: WorkspaceRuntime,
  params: ProposalSubmitParams,
  signal?: AbortSignal,
  options: SubmitProposalOptions = {},
): ProposalSubmitResult {
  assertNotAborted(signal);
  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  const submission = normalizeProposalSubmission(params.submission, runtime, prepared.snapshot, {
    ...(options.allowCaseInsensitivePathId !== undefined
      ? { allowCaseInsensitivePathId: options.allowCaseInsensitivePathId }
      : {}),
  });

  const settings =
    options.approvalSettings ??
    readApprovalSettings(runtime.workspacePath, prepared.snapshot.manifest);
  const existingById = findSnapshotNode(prepared.snapshot, submission.targetNodeId);
  const target = resolveVaultWriteTarget(
    runtime.workspacePath,
    prepared.snapshot.manifest,
    submission.targetRelativePath,
  );
  const existingByPath = findSnapshotNodeByPath(prepared.snapshot, target.relativePath);

  const routing = evaluateApprovalRouting({
    settings,
    operation: submission.operation,
    candidateNodeType: submission.candidateNodeType,
    candidateEpistemicStatus: submission.candidateEpistemicStatus,
    targetNodeId: submission.targetNodeId,
    targetRelativePath: target.relativePath,
    proposedMarkdown: submission.proposedMarkdown,
    existingNode: existingById,
    ...(submission.baseContentSha256 !== undefined
      ? { baseContentSha256: submission.baseContentSha256 }
      : {}),
    ...(submission.scopes !== undefined ? { scopes: submission.scopes } : {}),
    provenanceRefs: submission.provenanceRefs,
    ...(submission.structuredPatch !== undefined
      ? { structuredPatch: submission.structuredPatch }
      : {}),
    ...(submission.userDirectedQuote !== undefined
      ? { userDirectedQuote: submission.userDirectedQuote }
      : {}),
    transcriptVerification: options.transcriptVerification ?? null,
    hasDurableReceiptStore: options.recentChangesStore !== undefined,
    workspaceId: prepared.snapshot.manifest.workspace.id,
    producerId: submission.producerId,
    ...(options.hostLabel !== undefined ? { hostLabel: options.hostLabel } : {}),
    ...(options.harness !== undefined ? { harness: options.harness } : {}),
  });

  if (routing.tier === "auto-saved" && options.recentChangesStore !== undefined) {
    // Check path/create/CAS invariants before writing directly.
    if (existingByPath !== null && existingByPath.id !== submission.targetNodeId) {
      throw conflict(
        `Target path "${target.relativePath}" is already occupied by node "${existingByPath.id}".`,
        { targetNodeId: submission.targetNodeId, occupiedBy: existingByPath.id },
      );
    }
    if (submission.operation === "create-node") {
      assertCreateTargetIsFree(existingByPath, existingById);
    } else if (
      submission.operation === "patch-node" ||
      submission.operation === "flag-needs-review" ||
      submission.operation === "archive-node"
    ) {
      assertTargetNodeExists(existingById, submission.targetNodeId);
    }
    assertBaseContentMatches(existingById, submission.baseContentSha256);

    const cleanedMarkdown = stripCaptureProvenanceFooter(submission.proposedMarkdown);
    const parsedNode = parseCandidateNodeMarkdown(
      cleanedMarkdown,
      target,
      prepared.snapshot.manifest,
    );
    const beforeMarkdown = existingById?.rawMarkdown ?? readVaultMarkdown(target);
    const brief = buildProposalBriefV2({
      operation: submission.operation,
      candidateNodeType: submission.candidateNodeType,
      candidateEpistemicStatus: submission.candidateEpistemicStatus,
      targetNodeId: submission.targetNodeId,
      targetTitle: parsedNode.title,
      targetNodeExists: existingById !== null,
      ...(submission.supersedesNodeId !== undefined
        ? { supersedesNodeId: submission.supersedesNodeId }
        : {}),
      producerId: submission.producerId,
      ...(submission.summary !== undefined ? { summary: submission.summary } : {}),
      rationale: submission.rationale,
      ...(submission.implications !== undefined ? { implications: submission.implications } : {}),
      proposedMarkdown: cleanedMarkdown,
      currentMarkdown: beforeMarkdown,
      ...(submission.scopes !== undefined ? { scopes: submission.scopes } : {}),
      provenanceRefs: submission.provenanceRefs,
      ...(submission.userDirectedQuote !== undefined
        ? { userDirectedQuote: submission.userDirectedQuote }
        : {}),
      ...(routing.transcriptVerified !== undefined
        ? { transcriptVerified: routing.transcriptVerified }
        : {}),
      approvalCategory: routing.category,
    });

    const persistedBaseMarkdown =
    submission.baseMarkdown !== undefined
      ? submission.baseMarkdown
      : existingById !== null && submission.operation !== "create-node"
        ? existingById.rawMarkdown
        : null;

  const staged = prepared.stagingStore.submitProposal({
      ...submission,
      ...(persistedBaseMarkdown !== null ? { baseMarkdown: persistedBaseMarkdown } : {}),
      proposedMarkdown: cleanedMarkdown,
      routingTier: "auto-saved",
      approvalCategory: routing.category,
      ...(routing.transcriptVerified !== undefined
        ? { transcriptVerified: routing.transcriptVerified }
        : {}),
    });

    // `auto_saved_receipts_persist_before_markdown: true`: persist receipt BEFORE writing disk Markdown
    // and enqueue into `QuietBackgroundCommitQueue` (`D018` §4.2, `D019` §1).
    const receipt = recordVaultWriteAndQueueBackgroundSync({
      workspacePath: runtime.workspacePath,
      markdown: cleanedMarkdown,
      receipt: {
        nodeId: submission.targetNodeId,
        targetRelativePath: target.relativePath,
        tier: "auto-saved",
        category: routing.category,
        summary: brief.summary,
        gitCommitSha: null,
        origin: routing.category === "user-directed-chat" ? "from-chat" : "auto-saved",
        nodeTitle: parsedNode.title,
        userDirectedQuote: submission.userDirectedQuote ?? null,
        transcriptVerified: routing.transcriptVerified ?? null,
        proposalId: staged.proposalId,
      },
      ...(options.recentChangesOptions !== undefined
        ? { options: options.recentChangesOptions }
        : {}),
    });
    if (options.recentChangesStore.getChange(receipt.changeId) === null) {
      options.recentChangesStore.recordChange({
        changeId: receipt.changeId,
        nodeId: submission.targetNodeId,
        relativePath: target.relativePath,
        tier: "auto-saved",
        category: routing.category,
        summary: brief.summary,
        beforeMarkdown,
        afterMarkdown: cleanedMarkdown,
        gitCommitSha: null,
        origin: routing.category === "user-directed-chat" ? "from-chat" : "auto-saved",
        nodeTitle: parsedNode.title,
        userDirectedQuote: submission.userDirectedQuote ?? null,
        transcriptVerified: routing.transcriptVerified ?? null,
        proposalId: staged.proposalId,
      });
    }

    const accepted = prepared.stagingStore.reviewProposal({
      proposalId: staged.proposalId,
      decision: "accept",
      reviewer: "system:tier2-auto-save",
      reason: `Tier 2 auto-saved (${routing.category})`,
    });
    const cascadeResult = applySupersedeAndStalenessCascade({
      runtime,
      snapshot: prepared.snapshot,
      operation: submission.operation,
      primaryWrittenNode: parsedNode,
      existingPrimaryNode: existingById,
      supersedesNodeId: submission.supersedesNodeId,
      allowSupersedeFlip: true,
      tier: "auto-saved",
      supersedeCategory: "housekeeping",
      supersedeOrigin: routing.category === "user-directed-chat" ? "from-chat" : "auto-saved",
      cascadeOrigin: "auto-saved",
      proposalId: staged.proposalId,
      recentChangesStore: options.recentChangesStore,
      recentChangesOptions: options.recentChangesOptions,
    });
    runtime.prepare(signal);

    return {
      proposal: accepted,
      routingTier: "auto-saved",
      changeId: receipt.changeId,
      ...(routing.transcriptVerified !== undefined
        ? { transcriptVerified: routing.transcriptVerified }
        : {}),
      ...(cascadeResult.supersededNodeIds.length > 0
        ? { supersededNodeIds: cascadeResult.supersededNodeIds }
        : {}),
      ...(cascadeResult.flaggedStaleNodeIds.length > 0
        ? { flaggedStaleNodeIds: cascadeResult.flaggedStaleNodeIds }
        : {}),
      ...(staged.replacesProposalIds !== undefined && staged.replacesProposalIds.length > 0
        ? { supersededProposalIds: staged.replacesProposalIds }
        : {}),
    };
  }

  const persistedBaseMarkdown =
    submission.baseMarkdown !== undefined
      ? submission.baseMarkdown
      : existingById !== null && submission.operation !== "create-node"
        ? existingById.rawMarkdown
        : null;

  const staged = prepared.stagingStore.submitProposal({
    ...submission,
    ...(persistedBaseMarkdown !== null ? { baseMarkdown: persistedBaseMarkdown } : {}),
    routingTier: "inbox",
    approvalCategory: routing.category,
    ...(routing.transcriptVerified !== undefined
      ? { transcriptVerified: routing.transcriptVerified }
      : {}),
  });
  return {
    proposal: staged,
    routingTier: "inbox",
    ...(routing.transcriptVerified !== undefined
      ? { transcriptVerified: routing.transcriptVerified }
      : {}),
    ...(routing.escalationNote !== undefined ? { escalationNote: routing.escalationNote } : {}),
    ...(staged.replacesProposalIds !== undefined && staged.replacesProposalIds.length > 0
      ? { supersededProposalIds: staged.replacesProposalIds }
      : {}),
  };
}

/* -------------------------------------------------------------------------------------------- */
/* `proposals.review`                                                                            */
/* -------------------------------------------------------------------------------------------- */

function validateReviewInput(review: ProposalReviewInput): {
  readonly proposalId: string;
  readonly reviewer: string;
  readonly reason: string | null;
} {
  if (review === null || typeof review !== "object") {
    throw validationError("review must be a proposal review input object.");
  }
  const proposalId = requireNonEmptyText(review.proposalId, "proposalId");
  const reviewer = requireNonEmptyText(review.reviewer, "reviewer");
  if (!isProposalReviewDecision(review.decision)) {
    throw validationError(
      `review decision is not supported: ${String(review.decision)} (expected one of ${PROPOSAL_REVIEW_DECISIONS.join(", ")})`,
    );
  }
  if (review.reason !== undefined && typeof review.reason !== "string") {
    throw validationError("reason must be a string when provided.");
  }
  const reason = review.reason?.trim() ?? "";
  if (review.decision === "reject" && reason.length === 0) {
    throw validationError("reject decision requires a non-empty reason.");
  }
  if (review.decision === "edit-and-ratify") {
    if (typeof review.editedMarkdown !== "string" || review.editedMarkdown.trim().length === 0) {
      throw validationError("edit-and-ratify decision requires non-empty editedMarkdown.");
    }
  } else if (review.editedMarkdown !== undefined && typeof review.editedMarkdown !== "string") {
    throw validationError("editedMarkdown must be a string when provided.");
  }
  if (review.appliedCommitSha !== undefined && typeof review.appliedCommitSha !== "string") {
    throw validationError("appliedCommitSha must be a string when provided.");
  }
  if (review.expectedHeadSha256 !== undefined && review.expectedHeadSha256 !== null) {
    if (
      typeof review.expectedHeadSha256 !== "string" ||
      !/^[0-9a-f]{64}$/iu.test(review.expectedHeadSha256)
    ) {
      throw validationError(
        "expectedHeadSha256 must be a 64-character SHA-256 hex string when provided.",
      );
    }
  }
  if (review.resolution !== undefined) {
    if (!isProposalReviewResolution(review.resolution)) {
      throw validationError(
        `review resolution is not supported: ${String(review.resolution)} (expected one of ${PROPOSAL_REVIEW_RESOLUTIONS.join(", ")})`,
      );
    }
    if (review.decision === "reject") {
      throw validationError("reject decision cannot specify a merge resolution.");
    }
    if (review.resolution === "manual-combine" && review.decision !== "edit-and-ratify") {
      throw validationError("manual-combine resolution requires decision 'edit-and-ratify'.");
    }
  }
  return { proposalId, reviewer, reason: reason.length > 0 ? reason : null };
}

/**
 * Re-checks optimistic-CAS + operation invariants at ratification time so an accepted proposal can
 * never clobber a target that changed since it was staged, and a `create-node` can never overwrite
 * an existing node.
 */
function assertReviewTargets(
  proposal: StagedProposalRecord,
  existingById: WikiNode | null,
  existingByPath: WikiNode | null,
  target: VaultWriteTarget,
): void {
  if (existingByPath !== null && existingByPath.id !== proposal.targetNodeId) {
    throw conflict(
      `Target path "${target.relativePath}" is already occupied by node "${existingByPath.id}".`,
      {
        proposalId: proposal.proposalId,
        targetNodeId: proposal.targetNodeId,
        occupiedBy: existingByPath.id,
      },
    );
  }
  // `create-node` may never overwrite an existing target, even when the staged row happens to
  // carry a matching CAS base.
  if (proposal.operation === "create-node") {
    assertCreateTargetIsFree(existingByPath, existingById);
  }
  if (proposal.baseContentSha256 !== null) {
    if (existingById === null) {
      throw conflict(
        "The proposal recorded a baseContentSha256 but its target node no longer exists; reload and re-stage.",
        { proposalId: proposal.proposalId, targetNodeId: proposal.targetNodeId },
      );
    }
    if (existingById.provenance.contentSha256 !== proposal.baseContentSha256) {
      throw conflict(
        "The target node changed after this proposal was staged (content SHA-256 mismatch); reload and re-stage.",
        {
          proposalId: proposal.proposalId,
          targetNodeId: proposal.targetNodeId,
          expectedContentSha256: proposal.baseContentSha256,
          actualContentSha256: existingById.provenance.contentSha256,
        },
      );
    }
    return;
  }
  switch (proposal.operation) {
    case "create-node":
      // Already guarded above.
      return;
    case "patch-node":
    case "flag-needs-review":
    case "archive-node":
      assertTargetNodeExists(existingById, proposal.targetNodeId);
      return;
    case "supersede-node":
      // A supersede with no recorded base may either patch an existing target or introduce a
      // brand-new replacement node at a free path.
      return;
  }
}

function recordReviewTelemetry(
  telemetryStore: TelemetryStore,
  proposal: StagedProposalRecord,
  decision: ProposalReviewDecision,
  reason: string | null,
  editDistanceChars: number,
  reviewer: string,
): ProposalReviewTelemetryEvent {
  return telemetryStore.recordProposalReviewEvent({
    proposalId: proposal.proposalId,
    producerId: proposal.producerId,
    producerModelTier: proposal.modelTier,
    operation: proposal.operation,
    candidateNodeType: proposal.candidateNodeType,
    targetNodeId: proposal.targetNodeId,
    decision,
    reason,
    editDistanceChars,
    reviewer,
  });
}

export function reviewProposal(
  runtime: WorkspaceRuntime,
  params: ProposalReviewParams,
  signal?: AbortSignal,
  options: ReviewProposalOptions = {},
): ProposalReviewResult {
  assertNotAborted(signal);
  const review = params.review;
  const { proposalId, reviewer, reason } = validateReviewInput(review);
  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  const proposal = prepared.stagingStore.getProposal(proposalId);
  if (proposal === null) {
    throw notFound(`Unknown proposal "${proposalId}".`, { proposalId });
  }
  if (
    proposal.status === "rejected" &&
    review.decision === "reject" &&
    reason !== null &&
    typeof prepared.stagingStore.updateRejectedReason === "function"
  ) {
    const updated = prepared.stagingStore.updateRejectedReason({
      proposalId: proposal.proposalId,
      reason,
      reviewer,
    });
    const telemetryEvent =
      prepared.telemetryStore.updateLatestRejectionReason?.({
        proposalId: proposal.proposalId,
        reason,
        reviewer,
      }) ??
      recordReviewTelemetry(
        prepared.telemetryStore,
        proposal,
        "reject",
        reason,
        0,
        reviewer,
      );
    return { proposal: updated, telemetryEvent };
  }
  if (proposal.status !== "pending") {
    throw conflict(
      `Proposal "${proposal.proposalId}" is '${proposal.status}' and can no longer be reviewed.`,
      { proposalId: proposal.proposalId, status: proposal.status },
    );
  }

  if (review.decision === "reject") {
    const updated = prepared.stagingStore.reviewProposal({
      proposalId: proposal.proposalId,
      decision: "reject",
      reviewer,
      ...(reason !== null ? { reason } : {}),
      ...(review.appliedCommitSha !== undefined
        ? { appliedCommitSha: review.appliedCommitSha }
        : {}),
    });
    const telemetryEvent = recordReviewTelemetry(
      prepared.telemetryStore,
      proposal,
      "reject",
      reason,
      0,
      reviewer,
    );
    return { proposal: updated, telemetryEvent };
  }

  const markdown =
    review.decision === "edit-and-ratify"
      ? stripCaptureProvenanceFooter(review.editedMarkdown ?? "")
      : stripCaptureProvenanceFooter(proposal.proposedMarkdown);
  const target = resolveVaultWriteTarget(
    runtime.workspacePath,
    prepared.snapshot.manifest,
    proposal.targetRelativePath,
  );
  if (!isNodePathForId(target.relativePath, proposal.targetNodeId)) {
    throw validationError(
      `Proposal target path "${target.relativePath}" does not match node id "${proposal.targetNodeId}".`,
      { proposalId: proposal.proposalId },
    );
  }
  const ratified = parseCandidateNodeMarkdown(
    markdown,
    target,
    prepared.snapshot.manifest,
  );
  if (ratified.id !== proposal.targetNodeId) {
    throw validationError(
      `Ratified Markdown declares id "${ratified.id}" but the proposal targets "${proposal.targetNodeId}".`,
      { proposalId: proposal.proposalId },
    );
  }
  if (review.decision === "accept") {
    if (ratified.type !== proposal.candidateNodeType) {
      throw validationError(
        `Accept requires the proposal Markdown type "${proposal.candidateNodeType}" but it declares "${ratified.type}".`,
        { proposalId: proposal.proposalId },
      );
    }
    if (ratified.status !== proposal.candidateEpistemicStatus) {
      throw validationError(
        `Accept requires the proposal Markdown status "${proposal.candidateEpistemicStatus}" but it declares "${ratified.status}".`,
        { proposalId: proposal.proposalId },
      );
    }
  }

  const existingById = findSnapshotNode(prepared.snapshot, proposal.targetNodeId);
  const existingByPath = findSnapshotNodeByPath(prepared.snapshot, target.relativePath);
  if (existingByPath !== null && existingByPath.id !== proposal.targetNodeId) {
    throw conflict(
      `Target path "${target.relativePath}" is already occupied by node "${existingByPath.id}".`,
      {
        proposalId: proposal.proposalId,
        targetNodeId: proposal.targetNodeId,
        occupiedBy: existingByPath.id,
      },
    );
  }
  if (proposal.operation === "create-node") {
    assertCreateTargetIsFree(existingByPath, existingById);
  }

  // Atomic CAS check against `expectedHeadSha256` when supplied by preview (`WOS-191`).
  const currentHeadSha256 = existingById?.provenance.contentSha256 ?? null;
  if (
    review.expectedHeadSha256 !== undefined &&
    review.expectedHeadSha256 !== null &&
    currentHeadSha256 !== review.expectedHeadSha256
  ) {
    throw conflict(
      "The target document changed again since your preview (expectedHeadSha256 mismatch); reload before saving.",
      {
        proposalId: proposal.proposalId,
        targetNodeId: proposal.targetNodeId,
        expectedHeadSha256: review.expectedHeadSha256,
        actualHeadSha256: currentHeadSha256,
      },
    );
  }

  let effectiveMarkdown = markdown;
  let appliedResolution: ProposalReviewResolution | undefined;
  const targetDiverged =
    proposal.baseContentSha256 !== null &&
    existingById !== null &&
    currentHeadSha256 !== proposal.baseContentSha256;

  if (targetDiverged) {
    const rebaseEval = evaluateProposalRebase(proposal, existingById, {
      recentChangesStore: options.recentChangesStore,
      workspacePath: runtime.workspacePath,
    });
    if (review.decision === "edit-and-ratify") {
      if (review.expectedHeadSha256 === undefined || review.expectedHeadSha256 === null) {
        assertReviewTargets(proposal, existingById, existingByPath, target);
      }
      effectiveMarkdown = markdown;
      appliedResolution = review.resolution ?? "manual-combine";
    } else if (review.resolution === "keep-both") {
      if (rebaseEval.keepBothMarkdown === null && rebaseEval.rebasedMarkdown === null) {
        assertReviewTargets(proposal, existingById, existingByPath, target);
      }
      effectiveMarkdown = stripCaptureProvenanceFooter(
        rebaseEval.keepBothMarkdown ?? rebaseEval.rebasedMarkdown ?? markdown,
      );
      appliedResolution = "keep-both";
    } else if (rebaseEval.rebaseStatus === "auto-rebased" && rebaseEval.rebasedMarkdown !== null) {
      effectiveMarkdown = stripCaptureProvenanceFooter(rebaseEval.rebasedMarkdown);
      appliedResolution = "rebased";
    } else {
      assertReviewTargets(proposal, existingById, existingByPath, target);
    }
  } else {
    assertReviewTargets(proposal, existingById, existingByPath, target);
  }

  const effectiveRatified =
    effectiveMarkdown === markdown
      ? ratified
      : parseCandidateNodeMarkdown(effectiveMarkdown, target, prepared.snapshot.manifest);

  const beforeMarkdown = existingById?.rawMarkdown ?? readVaultMarkdown(target);
  const summaryText =
    proposal.summary?.trim() ||
    buildProposalBriefV2ForRecord(
      effectiveMarkdown === proposal.proposedMarkdown
        ? proposal
        : { ...proposal, proposedMarkdown: effectiveMarkdown },
      existingById,
    ).summary;

  assertNotAborted(signal);
  // `auto_saved_receipts_persist_before_markdown: true`: persist receipt BEFORE writing disk Markdown
  // and enqueue into `QuietBackgroundCommitQueue` (`D018` §4.2, `D019` §1).
  const reviewReceipt = recordVaultWriteAndQueueBackgroundSync({
    workspacePath: runtime.workspacePath,
    markdown: effectiveMarkdown,
    receipt: {
      nodeId: proposal.targetNodeId,
      targetRelativePath: target.relativePath,
      tier: "inbox",
      category: proposal.approvalCategory ?? null,
      summary: summaryText,
      gitCommitSha: null,
      origin: "inbox-approved",
      nodeTitle: effectiveRatified.title,
      userDirectedQuote: proposal.userDirectedQuote ?? null,
      transcriptVerified: proposal.transcriptVerified ?? null,
      proposalId: proposal.proposalId,
    },
    ...(options.recentChangesOptions !== undefined
      ? { options: options.recentChangesOptions }
      : {}),
  });
  if (readVaultMarkdown(target) !== effectiveMarkdown) {
    throw validationError(
      "Ratified Markdown read-back differs from the accepted content; check the vault filesystem.",
      { proposalId: proposal.proposalId, targetRelativePath: target.relativePath },
    );
  }

  // Contract A & B (`WOS-219` / `WOS-225`): flip superseded local targets to `status: superseded`
  // and cascade `needs_review: true` onto directly dependent 1-hop local specs/architecture/playbooks.
  const cascadeResult = applySupersedeAndStalenessCascade({
    runtime,
    snapshot: prepared.snapshot,
    operation: proposal.operation,
    primaryWrittenNode: effectiveRatified,
    existingPrimaryNode: existingById,
    supersedesNodeId: proposal.supersedesNodeId,
    allowSupersedeFlip: true,
    tier: "inbox",
    supersedeCategory: "housekeeping",
    supersedeOrigin: "inbox-approved",
    cascadeOrigin: "inbox-approved",
    proposalId: proposal.proposalId,
    recentChangesStore: options.recentChangesStore,
    recentChangesOptions: options.recentChangesOptions,
  });

  // `D016` / `WOS-114`: when an Inbox ratification promotes a source `exploratory` note
  // (via `supersedesNodeId`, `links.supersedes`, or explicit `wiki://` promotion provenance),
  // cleanly archive the source exploratory note in the same ratification step so duplicates never linger.
  const retiredRelativePaths = retirePromotedSourceExploratoryNotes(
    runtime,
    prepared.snapshot,
    proposal,
    effectiveRatified,
    options.recentChangesStore,
    options.recentChangesOptions,
  );

  const after = runtime.prepare(signal);
  const applied = findAppliedLocalNode(after.snapshot, target.relativePath, proposal.targetNodeId);
  if (applied === null) {
    throw conflict(
      "Ratified Markdown was written but did not parse as the proposal's target node; the vault index is inconsistent.",
      { proposalId: proposal.proposalId, targetRelativePath: target.relativePath },
    );
  }

  const editDistanceChars =
    review.decision === "edit-and-ratify"
      ? computeEditDistanceChars(proposal.proposedMarkdown, effectiveMarkdown)
      : 0;

  // `D015` `storage.ratification_commit_mode`: `manual` (default) leaves the ratified Markdown
  // uncommitted and surfaces the calm `workspace.status.uncommittedWikiFiles` indicator instead.
  // `commit-on-ratify` / `wiki-branch` auto-commit **only** these paths through the isolated index, so
  // unrelated uncommitted code edits stay untouched. A failed auto-commit is benign: the ratified
  // file is already on disk and the uncommitted indicator still reports it honestly.
  const appliedCommitSha =
    review.appliedCommitSha !== undefined
      ? review.appliedCommitSha
      : autoCommitRatifiedPaths(
          prepared.snapshot.manifest,
          runtime.workspacePath,
          [target.relativePath, ...cascadeResult.modifiedRelativePaths, ...retiredRelativePaths],
          {
            proposalId: proposal.proposalId,
            decision: review.decision,
            reviewer,
          },
        );

  const updated = prepared.stagingStore.reviewProposal({
    proposalId: proposal.proposalId,
    decision: review.decision,
    reviewer,
    ...(reason !== null ? { reason } : {}),
    ...(review.decision === "edit-and-ratify" ? { editedMarkdown: effectiveMarkdown } : {}),
    ...(appliedCommitSha !== undefined ? { appliedCommitSha } : {}),
    ...(review.expectedHeadSha256 !== undefined ? { expectedHeadSha256: review.expectedHeadSha256 } : {}),
    ...(appliedResolution !== undefined ? { resolution: appliedResolution } : {}),
  });
  const telemetryEvent = recordReviewTelemetry(
    prepared.telemetryStore,
    proposal,
    review.decision,
    reason,
    editDistanceChars,
    reviewer,
  );

  let approveReceipt: ProposalDirectApproveReceipt | undefined;
  let changeId: string | undefined;
  if (options.recentChangesStore !== undefined) {
    const approvedAtDate = options.now?.() ?? new Date();
    const approvedAt = approvedAtDate.toISOString();
    const undoQuietWindowUntil = new Date(
      approvedAtDate.getTime() + TWO_TIER_UNDO_QUIET_WINDOW_MS,
    ).toISOString();
    if (options.recentChangesStore.getChange(reviewReceipt.changeId) === null) {
      options.recentChangesStore.recordChange({
        changeId: reviewReceipt.changeId,
        nodeId: proposal.targetNodeId,
        relativePath: target.relativePath,
        tier: "inbox",
        category: proposal.approvalCategory ?? null,
        summary: summaryText,
        beforeMarkdown,
        afterMarkdown: effectiveMarkdown,
        gitCommitSha: appliedCommitSha ?? null,
        origin: "inbox-approved",
        nodeTitle: effectiveRatified.title,
        userDirectedQuote: proposal.userDirectedQuote ?? null,
        transcriptVerified: proposal.transcriptVerified ?? null,
        proposalId: proposal.proposalId,
      });
    }
    changeId = reviewReceipt.changeId;
    approveReceipt = {
      proposalId: proposal.proposalId,
      targetNodeId: proposal.targetNodeId,
      targetRelativePath: target.relativePath,
      changeId: reviewReceipt.changeId,
      undoQuietWindowUntil,
      approvedAt,
      approvedBy: reviewer,
    };
  }

  return {
    proposal: updated,
    telemetryEvent,
    appliedRelativePath: target.relativePath,
    indexSummary: after.indexSummary,
    ...(approveReceipt !== undefined ? { approveReceipt } : {}),
    ...(changeId !== undefined ? { changeId } : {}),
    ...(appliedResolution !== undefined ? { appliedResolution } : {}),
    resultingHeadSha256: applied.provenance.contentSha256,
    ...(cascadeResult.supersededNodeIds.length > 0
      ? { supersededNodeIds: cascadeResult.supersededNodeIds }
      : {}),
    ...(cascadeResult.flaggedStaleNodeIds.length > 0
      ? { flaggedStaleNodeIds: cascadeResult.flaggedStaleNodeIds }
      : {}),
  };
}

/**
 * Reverses a Tier 2 auto-saved update or an Inbox-approved change using its persisted
 * `before_markdown` receipt (`D018`, `D019` §5, `D020` §4) without re-staging a duplicate proposal.
 */
export function undoProposalChange(
  runtime: WorkspaceRuntime,
  params: { readonly changeId: string },
  signal?: AbortSignal,
  options?: UndoProposalChangeOptions,
): ChangesUndoResult {
  assertNotAborted(signal);
  if (options?.recentChangesStore === undefined) {
    throw validationError("undoProposalChange requires a recentChangesStore.");
  }
  const changeId = requireNonEmptyText(params.changeId, "changeId");
  const existing = options.recentChangesStore.getChange(changeId);
  if (existing === null) {
    throw notFound(`Unknown recent change "${changeId}".`, { changeId });
  }
  if (existing.undoneAt !== null) {
    throw conflict(`Recent change "${changeId}" has already been undone.`, { changeId });
  }

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  const target = resolveVaultWriteTarget(
    runtime.workspacePath,
    prepared.snapshot.manifest,
    existing.relativePath,
  );

  let restoredPriorContent: boolean;
  if (existing.beforeMarkdown !== null) {
    writeVaultMarkdown(target, existing.beforeMarkdown);
    restoredPriorContent = true;
  } else {
    fs.rmSync(target.absolutePath, { force: true });
    restoredPriorContent = false;
  }

  runtime.prepare(signal);

  const undoneAt = (options.now?.() ?? new Date()).toISOString();
  const mode: ProposalUndoReceipt["mode"] =
    existing.gitCommitSha === null ? "instant" : "durable-restore";
  const restoreCommitSha =
    mode === "durable-restore"
      ? (autoCommitRatifiedPaths(
          prepared.snapshot.manifest,
          runtime.workspacePath,
          [target.relativePath],
          {
            proposalId: existing.proposalId ?? existing.changeId,
            decision: "undo",
            reviewer: "human",
          },
        ) ?? null)
      : null;

  const updatedChange =
    options.recentChangesStore.markUndone(changeId, undoneAt) ?? {
      ...existing,
      undoneAt,
    };

  const receipt: ProposalUndoReceipt = {
    changeId,
    proposalId: existing.proposalId ?? null,
    targetNodeId: existing.nodeId,
    targetRelativePath: target.relativePath,
    mode,
    restoredPriorContent,
    restoreCommitSha,
    undoneAt,
  };

  return {
    undone: true,
    receipt,
    change: updatedChange,
  };
}

const PROMOTION_OPERATIONS: ReadonlySet<ProposalOperation> = new Set<ProposalOperation>([
  "create-node",
  "patch-node",
  "supersede-node",
]);

const RETIRABLE_EXPLORATORY_TYPES: ReadonlySet<string> = new Set(["note", "evidence"]);

function extractWikiProvenanceNodeId(uri: string): string | null {
  if (!uri.startsWith("wiki://")) {
    return null;
  }
  const raw = uri.slice("wiki://".length).split("#")[0]?.replace(/\/+$/u, "").trim() ?? "";
  return raw.length > 0 ? raw : null;
}

function setStatusArchivedInMarkdown(rawMarkdown: string): string | null {
  const opening = rawMarkdown.startsWith("---\n")
    ? 4
    : rawMarkdown.startsWith("---\r\n")
      ? 5
      : -1;
  if (opening === -1) {
    return null;
  }
  const closingMatch = /\r?\n---(?:\r?\n|$)/u.exec(rawMarkdown.slice(opening - 1));
  if (closingMatch === null) {
    return null;
  }
  const closeStart = opening - 1 + closingMatch.index;
  const frontmatter = rawMarkdown.slice(0, closeStart);
  const remainder = rawMarkdown.slice(closeStart);
  const statusPattern = /^status:[^\r\n]*$/mu;
  if (statusPattern.test(frontmatter)) {
    return `${frontmatter.replace(statusPattern, "status: archived")}${remainder}`;
  }
  const trimmedFrontmatter = frontmatter.replace(/\r?\n$/u, "");
  return `${trimmedFrontmatter}\nstatus: archived${remainder.startsWith("\n") ? "" : "\n"}${remainder}`;
}

/**
 * Cleanly archives any local `exploratory` `note` / `evidence` source nodes promoted by this
 * ratification (`D016`, `WOS-114`), returning the vault-relative paths that were archived.
 */
function retirePromotedSourceExploratoryNotes(
  runtime: WorkspaceRuntime,
  snapshot: VaultSnapshot,
  proposal: StagedProposalRecord,
  ratified: WikiNode,
  recentChangesStore?: RecentChangesStore,
  recentChangesOptions?: RecentChangesServiceOptions,
): readonly string[] {
  if (!PROMOTION_OPERATIONS.has(proposal.operation)) {
    return [];
  }

  const candidateIds = new Set<string>();
  if (
    typeof proposal.supersedesNodeId === "string" &&
    proposal.supersedesNodeId.trim().length > 0 &&
    proposal.supersedesNodeId !== proposal.targetNodeId
  ) {
    candidateIds.add(proposal.supersedesNodeId.trim());
  }

  const supersedesLinks = ratified.links["supersedes"] ?? [];
  for (const linkedId of supersedesLinks) {
    if (linkedId !== proposal.targetNodeId) {
      candidateIds.add(linkedId);
    }
  }

  const isPromotionTarget =
    ratified.status === "active-truth" ||
    ratified.status === "ratified-decision" ||
    !RETIRABLE_EXPLORATORY_TYPES.has(ratified.type);
  if (isPromotionTarget) {
    for (const ref of proposal.provenanceRefs) {
      if (ref.kind !== "wiki-node") {
        continue;
      }
      const sourceId = extractWikiProvenanceNodeId(ref.uri);
      if (sourceId !== null && sourceId !== proposal.targetNodeId) {
        candidateIds.add(sourceId);
      }
    }
  }

  if (candidateIds.size === 0) {
    return [];
  }

  const retiredPaths: string[] = [];
  for (const sourceId of candidateIds) {
    const sourceNode = findSnapshotNode(snapshot, sourceId);
    if (
      sourceNode === null ||
      sourceNode.provenance.inherited === true ||
      sourceNode.status !== "exploratory" ||
      !RETIRABLE_EXPLORATORY_TYPES.has(sourceNode.type)
    ) {
      continue;
    }
    const archivedMarkdown = setStatusArchivedInMarkdown(sourceNode.rawMarkdown);
    if (archivedMarkdown === null || archivedMarkdown === sourceNode.rawMarkdown) {
      continue;
    }
    const sourceTarget = resolveVaultWriteTarget(
      runtime.workspacePath,
      snapshot.manifest,
      sourceNode.provenance.relativePath,
    );
    const retireSummary = `Archived promoted exploratory note "${sourceNode.title}"`;
    const retireReceipt = recordVaultWriteAndQueueBackgroundSync({
      workspacePath: runtime.workspacePath,
      markdown: archivedMarkdown,
      receipt: {
        nodeId: sourceNode.id,
        targetRelativePath: sourceTarget.relativePath,
        tier: "inbox",
        category: "housekeeping",
        summary: retireSummary,
        gitCommitSha: null,
        origin: "inbox-approved",
        nodeTitle: sourceNode.title,
        userDirectedQuote: null,
        transcriptVerified: null,
        proposalId: proposal.proposalId,
      },
      ...(recentChangesOptions !== undefined ? { options: recentChangesOptions } : {}),
    });
    if (recentChangesStore !== undefined && recentChangesStore.getChange(retireReceipt.changeId) === null) {
      recentChangesStore.recordChange({
        changeId: retireReceipt.changeId,
        nodeId: sourceNode.id,
        relativePath: sourceTarget.relativePath,
        tier: "inbox",
        category: "housekeeping",
        summary: retireSummary,
        beforeMarkdown: sourceNode.rawMarkdown,
        afterMarkdown: archivedMarkdown,
        gitCommitSha: null,
        origin: "inbox-approved",
        nodeTitle: sourceNode.title,
        userDirectedQuote: null,
        transcriptVerified: null,
        proposalId: proposal.proposalId,
      });
    }
    retiredPaths.push(sourceTarget.relativePath);
  }

  return retiredPaths;
}

/**
 * Commits ratified path(s) when the workspace opts into auto-commit (`D015`).
 *
 * Returns the new commit SHA, or `undefined` for the default `manual` policy, a clean tree, or any
 * failure (the ratified Markdown is already written; `workspace.status` reports it as uncommitted).
 */
/* -------------------------------------------------------------------------------------------- */
/* `proposals.draftCombined` & `proposals.restoreSuperseded`                                    */
/* -------------------------------------------------------------------------------------------- */

function stripMarkdownCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = /^```(?:markdown|md|yaml)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/iu.exec(trimmed);
  return fenceMatch?.[1]?.trim() ?? trimmed;
}

/**
 * Combines one or more conflicting pending proposals for the same document via Plane A Background
 * AI (`D023` §1) and atomically stages the combined draft into Inbox while superseding the
 * replaced pending drafts (`replacesProposalIds`). Degrades cleanly to `{ mode: "fallback" }`
 * when no Plane A model is active or the model output fails Markdown/frontmatter validation.
 */
export async function draftCombinedProposals(
  runtime: WorkspaceRuntime,
  params: ProposalsDraftCombinedParams,
  signal: AbortSignal | undefined,
  llm: WikiWizLlmAdapter | undefined,
): Promise<ProposalsDraftCombinedResult> {
  assertNotAborted(signal);
  if (params === null || typeof params !== "object" || !Array.isArray(params.proposalIds)) {
    throw validationError("proposals.draftCombined requires a proposalIds array.");
  }
  const requestedIds = [
    ...new Set(
      params.proposalIds
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];
  if (requestedIds.length === 0) {
    throw validationError("proposals.draftCombined requires at least one non-empty proposalId.");
  }

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  const pendingProposals: StagedProposalRecord[] = [];
  for (const id of requestedIds) {
    const rec = prepared.stagingStore.getProposal(id);
    if (rec !== null && rec.status === "pending") {
      pendingProposals.push(rec);
    }
  }
  if (pendingProposals.length === 0) {
    throw notFound("No pending proposals matched the requested proposalIds.", {
      proposalIds: requestedIds,
    });
  }

  const targetNodeId =
    typeof params.targetNodeId === "string" && params.targetNodeId.trim().length > 0
      ? params.targetNodeId.trim()
      : pendingProposals[0]!.targetNodeId;
  for (const rec of pendingProposals) {
    if (rec.targetNodeId !== targetNodeId) {
      throw validationError(
        `All proposals passed to proposals.draftCombined must target "${targetNodeId}" (got "${rec.targetNodeId}").`,
      );
    }
  }

  if (llm === undefined || !llm.isAvailable()) {
    return {
      mode: "fallback",
      supersededProposalIds: [],
      message: "Background AI is not active.",
    };
  }

  const existingNode = findSnapshotNode(prepared.snapshot, targetNodeId);
  const lead = pendingProposals[0]!;
  const targetRelativePath = existingNode?.provenance.relativePath ?? lead.targetRelativePath;
  const target = resolveVaultWriteTarget(
    runtime.workspacePath,
    prepared.snapshot.manifest,
    targetRelativePath,
  );
  const currentMarkdown = existingNode?.rawMarkdown ?? "";
  const docTitle = existingNode?.title ?? targetNodeId;

  const draftSections = pendingProposals
    .map((rec, index) => {
      const label =
        pendingProposals.length > 1
          ? `### Conflicting draft ${index + 1} (${rec.proposalId})`
          : `### Conflicting draft (${rec.proposalId})`;
      const note = rec.summary ?? rec.rationale;
      return `${label}\nRationale: ${note}\n\n${rec.proposedMarkdown}`;
    })
    .join("\n\n");

  const systemPrompt =
    "You merge conflicting Markdown edits for a WikiWiz knowledge base document. " +
    "Preserve the document's canonical YAML frontmatter (keep id, type, status, owners, and merge scopes/links cleanly). " +
    "Combine every distinct, non-contradictory fact and rule from the current document and all conflicting drafts into clear, well-structured Markdown prose without duplication or conflict markers. " +
    "Return ONLY the complete merged Markdown document starting with `---`, with no commentary and no surrounding code fences.";

  const userPrompt = [
    `Combine the updates for "${docTitle}" (id: ${targetNodeId}) into a single coherent document.`,
    currentMarkdown.trim().length > 0 ? `### Current document\n\n${currentMarkdown}` : "",
    draftSections,
  ]
    .filter(Boolean)
    .join("\n\n");

  let rawOutput: string | null = null;
  try {
    rawOutput = await llm.complete(
      {
        system: systemPrompt,
        user: userPrompt,
        maxTokens: 4096,
        temperature: 0.2,
        purpose: "proposals.draftCombined",
      },
      signal !== undefined ? { signal } : undefined,
    );
  } catch {
    return {
      mode: "fallback",
      supersededProposalIds: [],
      message: "Background AI could not complete the combined draft.",
    };
  }
  assertNotAborted(signal);

  if (typeof rawOutput !== "string" || rawOutput.trim().length === 0) {
    return {
      mode: "fallback",
      supersededProposalIds: [],
      message: "Background AI returned no combined draft.",
    };
  }

  const scrubbed = scrubInlineSecrets(stripMarkdownCodeFence(rawOutput)).text;
  const cleanedMarkdown = stripCaptureProvenanceFooter(scrubbed);
  let candidate: WikiNode;
  try {
    candidate = parseCandidateNodeMarkdown(cleanedMarkdown, target, prepared.snapshot.manifest);
  } catch {
    return {
      mode: "fallback",
      supersededProposalIds: [],
      message: "Background AI draft did not pass frontmatter validation.",
    };
  }
  if (candidate.id !== targetNodeId) {
    return {
      mode: "fallback",
      supersededProposalIds: [],
      message: "Background AI draft changed the document id.",
    };
  }

  const mergedScopes = [
    ...new Set([
      ...(existingNode?.scopes ?? []),
      ...pendingProposals.flatMap((rec) => rec.scopes),
      ...candidate.scopes,
    ]),
  ];
  const mergedRefs = pendingProposals.flatMap((rec) => rec.provenanceRefs);
  const provenanceRefs =
    mergedRefs.length > 0
      ? mergedRefs
      : [{ uri: `wiki://${targetNodeId}`, kind: "wiki-node" as const }];
  const replacesProposalIds = pendingProposals.map((rec) => rec.proposalId);
  const draftCount = pendingProposals.length;
  const summary =
    draftCount > 1
      ? `Combines ${draftCount} conflicting drafts with the current document.`
      : "Combines this conflicting draft with the current document.";
  const rationale =
    draftCount > 1
      ? `Merged ${draftCount} conflicting pending drafts (${replacesProposalIds.join(", ")}) with the current canonical version of "${docTitle}".`
      : `Merged conflicting pending draft (${replacesProposalIds[0]}) with the current canonical version of "${docTitle}".`;

  const staged = prepared.stagingStore.submitProposal({
    operation: existingNode !== null ? "patch-node" : lead.operation,
    targetNodeId,
    candidateNodeType: existingNode?.type ?? candidate.type,
    candidateEpistemicStatus: existingNode?.status ?? candidate.status,
    targetRelativePath: target.relativePath,
    ...(existingNode !== null ? { baseContentSha256: existingNode.provenance.contentSha256 } : {}),
    ...(existingNode !== null ? { baseMarkdown: existingNode.rawMarkdown } : {}),
    proposedMarkdown: cleanedMarkdown,
    summary,
    rationale,
    producerId: "background-ai:combine",
    modelTier: lead.modelTier,
    ...(mergedScopes.length > 0 ? { scopes: mergedScopes } : {}),
    provenanceRefs,
    routingTier: "inbox",
    replacesProposalIds,
  });

  return {
    mode: "ai-combined",
    proposal: staged,
    supersededProposalIds: staged.replacesProposalIds ?? [],
    message: "Combined draft ready in Inbox.",
  };
}

/**
 * Restores earlier conflicting proposals that were marked `superseded` when `combinedProposalId`
 * was staged (used by the optional `Restore earlier drafts` button after dismissing a combined draft).
 */
export function restoreSupersededProposals(
  runtime: WorkspaceRuntime,
  params: ProposalsRestoreSupersededParams,
  signal?: AbortSignal,
): ProposalsRestoreSupersededResult {
  assertNotAborted(signal);
  if (params === null || typeof params !== "object") {
    throw validationError("proposals.restoreSuperseded requires an object payload.");
  }
  const combinedProposalId = requireNonEmptyText(params.combinedProposalId, "combinedProposalId");
  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  const restored =
    typeof prepared.stagingStore.restoreSupersededProposals === "function"
      ? prepared.stagingStore.restoreSupersededProposals({
          combinedProposalId,
          ...(typeof params.reviewer === "string" && params.reviewer.trim().length > 0
            ? { reviewer: params.reviewer.trim() }
            : {}),
        })
      : [];
  return {
    restoredProposals: restored,
    restoredCount: restored.length,
  };
}

function autoCommitRatifiedPaths(
  manifest: VaultSnapshot["manifest"],
  workspacePath: string,
  relativePaths: readonly string[],
  receipt: { readonly proposalId: string; readonly decision: string; readonly reviewer: string },
): string | undefined {
  const mode = resolveRatificationCommitMode(manifest, workspacePath);
  if (mode === "manual") {
    return undefined;
  }
  try {
    const result = commitWikiChanges({
      workspacePath,
      manifest,
      paths: relativePaths,
      mode,
      message: `ratify: ${receipt.decision} ${receipt.proposalId} (${receipt.reviewer})`,
    });
    return result.committed && result.commitSha !== null ? result.commitSha : undefined;
  } catch (error) {
    if (error instanceof WikiCommitError) {
      return undefined;
    }
    return undefined;
  }
}
