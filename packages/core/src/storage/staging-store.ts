/**
 * Open Proposal Bus Staging Store (`.wikiwiz/staging.sqlite`).
 *
 * Implements `wiki/specs/spec-sqlite-ddl-v1.md` §3 and `StagingStoreContract`
 * (`packages/core/src/contracts/storage.ts`):
 * - `submitProposal` validates a `ProposalSubmission`, computes a deterministic SHA-256
 *   fingerprint over its full semantics, and stages it as a `pending` card for the
 *   Ratification Inbox.
 * - The partial unique index `idx_proposals_fingerprint_pending` (partial over
 *   `fingerprint_sha256 WHERE status = 'pending'`) coalesces duplicate Context Diffs
 *   harvested from parallel sessions: a repeated pending submission refreshes the existing
 *   card's `updated_at` (and provenance refs) rather than creating a second card or tripping
 *   the unique constraint. A concurrent-insert race is re-read and coalesced.
 * - Reviewing a card resolves it (`accepted` / `edited-and-accepted` / `rejected`), which
 *   removes it from the partial index and therefore permits a later identical resubmission.
 *
 * Fingerprinting uses canonical JSON (recursively lexicographically key-sorted objects,
 * arrays in caller order) so semantically identical submissions hash identically across
 * re-serializations and processes.
 *
 * All SQL literals are single-quoted (`node:sqlite` compiles SQLite with `DQS=0`);
 * caller-controlled values are always bound via `?` parameters.
 */

import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { STAGING_SQLITE_DDL } from "../contracts/ddl.js";
import {
  isApprovalCategory,
  isEpistemicStatus,
  isNodeType,
  isRoutingTier,
  parseScopeSelector,
} from "../contracts/ontology.js";
import type { ApprovalCategory, RoutingTier, ScopeSelector } from "../contracts/ontology.js";
import {
  PROPOSAL_ADDITIVE_PATCH_MODES,
  PROPOSAL_OPERATIONS,
  PROPOSAL_PRODUCER_TIERS,
  PROPOSAL_REVIEW_DECISIONS,
  PROPOSAL_REVIEW_RESOLUTIONS,
  PROVENANCE_REF_KINDS,
  computeProposalBaseFreshness,
  isProposalAdditivePatchMode,
  isProposalAdditiveStructuredPatch,
  isProposalReviewResolution,
} from "../contracts/proposals.js";
import type {
  ProposalBaseFreshness,
  ProposalBriefV2,
  ProposalOperation,
  ProposalProducerTier,
  ProposalReviewInput,
  ProposalStatus,
  ProposalStructuredPatch,
  ProposalSubmission,
  ProvenanceRef,
  ProvenanceRefKind,
  StagedProposalRecord,
} from "../contracts/proposals.js";
import type { StagingStoreContract } from "../contracts/storage.js";
import { openSidecarInMemory, openStagingSidecar, withTransaction } from "./sidecar.js";

/** Default page size for `listProposals` (Ratification Inbox). */
export const DEFAULT_PROPOSAL_LIST_LIMIT = 50;

/** Hard ceiling so a hostile/typo `limit` cannot exhaust memory. */
export const MAX_PROPOSAL_LIST_LIMIT = 500;

const PROPOSAL_OPERATION_SET: ReadonlySet<string> = new Set(PROPOSAL_OPERATIONS);
const PROPOSAL_PRODUCER_TIER_SET: ReadonlySet<string> = new Set(PROPOSAL_PRODUCER_TIERS);
const PROPOSAL_REVIEW_DECISION_SET: ReadonlySet<string> = new Set(PROPOSAL_REVIEW_DECISIONS);
const PROVENANCE_REF_KIND_SET: ReadonlySet<string> = new Set(PROVENANCE_REF_KINDS);

const STAGING_ERROR_PREFIX = "[wikiwiz]";

export interface ProposalCountFilters {
  readonly producerId?: string;
  readonly modelTier?: ProposalProducerTier;
  readonly candidateNodeType?: StagedProposalRecord["candidateNodeType"];
  readonly candidateEpistemicStatus?: StagedProposalRecord["candidateEpistemicStatus"];
  readonly targetNodeId?: string;
}

export interface StagingRevisionSnapshot {
  readonly revision: string;
  readonly pendingCount: number;
  readonly latestUpdatedAt: string | null;
}

export interface RetireStaleProposalsOptions {
  readonly headSha256ByNodeId:
    | ReadonlyMap<string, string>
    | Readonly<Record<string, string>>;
  readonly producerIds?: readonly string[];
  readonly operations?: readonly ProposalSubmission["operation"][];
  readonly reviewedBy?: string;
  readonly reason?: string;
  /**
   * Optional `D007` Sprint 18 predicate (`WOS-190` / `WOS-191`): returns `true` when a proposal
   * whose `baseContentSha256` differs from `currentHeadSha256` cleanly auto-rebases against the
   * current document head, preventing Harvester from auto-retiring still-valid concurrent drafts.
   */
  readonly canAutoRebase?: (record: StagedProposalRecord) => boolean;
  /**
   * When `true`, disables the default preservation of additive `structuredPatch` drafts targeting
   * still-existing documents (used only when forcing full retirement).
   */
  readonly retireRebasableAdditiveDrafts?: boolean;
}

export interface StagingStore extends StagingStoreContract {
  readonly database: DatabaseSync;
  /**
   * Required on the concrete store: every `staging.sqlite` handle supports stale-base draft
   * retirement (`D007`, `WOS-45`, amended in `WOS-190` to preserve cleanly rebasable drafts).
   */
  retireStaleProposals(options: RetireStaleProposalsOptions): readonly StagedProposalRecord[];
  /**
   * Counts staged proposals grouped by canonical status using SQL `GROUP BY` without hydrating
   * `proposed_markdown` blobs or provenance refs.
   */
  countProposalsByStatus(filters?: ProposalCountFilters): Record<ProposalStatus, number>;
  /**
   * Lightweight revision snapshot for live Inbox polling (`< 1 ms`, zero `proposed_markdown`
   * reads and zero `runtime.prepare()` full-vault scan).
   */
  getStagingRevision(): StagingRevisionSnapshot;
}

/** Row shape of the locked `proposals` table (`spec-sqlite-ddl-v1` §3). */
interface ProposalRow {
  readonly proposal_id: string;
  readonly fingerprint_sha256: string;
  readonly status: string;
  readonly operation: string;
  readonly target_node_id: string;
  readonly supersedes_node_id: string | null;
  readonly candidate_node_type: string;
  readonly candidate_epistemic_status: string;
  readonly target_relative_path: string;
  readonly base_content_sha256: string | null;
  readonly base_markdown?: string | null;
  readonly proposed_markdown: string;
  readonly structured_patch_json: string | null;
  readonly rationale: string;
  readonly producer_id: string;
  readonly model_tier: string;
  readonly confidence: number | null;
  readonly scopes_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly reviewed_at: string | null;
  readonly reviewed_by: string | null;
  readonly review_note: string | null;
  readonly applied_commit_sha: string | null;
  readonly metadata_json?: string | null;
}

interface ProposalMetadataRecord {
  readonly summary?: string;
  readonly implications?: readonly string[];
  readonly userDirectedQuote?: string | null;
  readonly transcriptVerified?: boolean | null;
  readonly routingTier?: RoutingTier;
  readonly approvalCategory?: ApprovalCategory;
  readonly briefV2?: ProposalBriefV2;
  readonly groupKey?: string;
  readonly replacesProposalIds?: readonly string[];
}

interface ProvenanceRefRow {
  readonly ref_uri: string;
  readonly ref_kind: string;
  readonly excerpt: string | null;
}

function stagingError(message: string): Error {
  return new Error(`${STAGING_ERROR_PREFIX} ${message}`);
}

/** Serializes a JSON string; `JSON.stringify(string)` never returns `undefined`. */
function quoteJsonString(value: string): string {
  return JSON.stringify(value) as string;
}

/**
 * Canonical JSON encoder: object keys are recursively sorted and `undefined`/function/symbol
 * members are omitted (mirroring `JSON.stringify`), arrays preserve caller order, and
 * `toJSON`-bearing values (e.g. `Date`) delegate to their own serializer.
 */
function canonicalizeJson(value: unknown): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "string":
      return quoteJsonString(value);
    case "number":
      // Match JSON.stringify: -0 renders as 0; NaN/Infinity are not representable.
      return Number.isFinite(value) ? (Object.is(value, -0) ? "0" : String(value)) : "null";
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      return quoteJsonString(value.toString());
    case "undefined":
    case "function":
    case "symbol":
      return "null";
    case "object":
      break;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const toJSON = (record as { toJSON?: unknown }).toJSON;
  if (typeof toJSON === "function") {
    return canonicalizeJson((toJSON as () => unknown).call(record));
  }
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const child = record[key];
    const childType = typeof child;
    if (child === undefined || childType === "function" || childType === "symbol") {
      continue;
    }
    parts.push(`${quoteJsonString(key)}:${canonicalizeJson(child)}`);
  }
  return `{${parts.join(",")}}`;
}

/**
 * Computes the 64-char lowercase hex SHA-256 fingerprint of a submission's full semantics:
 * operation, target identity, candidate node metadata, target path, optimistic-CAS base hash,
 * proposed Markdown, structured patch, rationale, producer/model identity, confidence, scopes,
 * and provenance refs. Absent optional values canonicalize exactly like explicit `null`/`[]`.
 */
export function computeProposalFingerprint(submission: ProposalSubmission): string {
  const canonicalPayload = {
    operation: submission.operation,
    targetNodeId: submission.targetNodeId,
    supersedesNodeId: submission.supersedesNodeId ?? null,
    candidateNodeType: submission.candidateNodeType,
    candidateEpistemicStatus: submission.candidateEpistemicStatus,
    targetRelativePath: submission.targetRelativePath,
    baseContentSha256: submission.baseContentSha256 ?? null,
    proposedMarkdown: submission.proposedMarkdown,
    structuredPatch: submission.structuredPatch ?? null,
    rationale: submission.rationale,
    producerId: submission.producerId,
    modelTier: submission.modelTier,
    confidence: submission.confidence ?? null,
    scopes: submission.scopes ?? [],
    provenanceRefs: (submission.provenanceRefs ?? []).map((ref) => ({
      uri: ref.uri,
      kind: ref.kind,
      excerpt: ref.excerpt ?? null,
    })),
  };
  return createHash("sha256").update(canonicalizeJson(canonicalPayload), "utf8").digest("hex");
}

function requireNonEmptyString(value: unknown, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw stagingError(`${field} must be a non-empty string`);
  }
}

/** Validates a submission before any write happens; throws a clear `Error` describing the field. */
function validateProposalSubmission(submission: ProposalSubmission): void {
  if (submission === null || typeof submission !== "object") {
    throw stagingError("proposal submission must be an object");
  }
  requireNonEmptyString(submission.targetNodeId, "targetNodeId");
  requireNonEmptyString(submission.targetRelativePath, "targetRelativePath");
  requireNonEmptyString(submission.proposedMarkdown, "proposedMarkdown");
  requireNonEmptyString(submission.rationale, "rationale");
  requireNonEmptyString(submission.producerId, "producerId");

  if (!PROPOSAL_OPERATION_SET.has(submission.operation)) {
    throw stagingError(
      `operation is not supported: ${String(submission.operation)} (expected one of ${PROPOSAL_OPERATIONS.join(", ")})`,
    );
  }
  if (!isNodeType(submission.candidateNodeType)) {
    throw stagingError(`candidateNodeType is not a canonical node type: ${String(submission.candidateNodeType)}`);
  }
  if (!isEpistemicStatus(submission.candidateEpistemicStatus)) {
    throw stagingError(
      `candidateEpistemicStatus is not a canonical epistemic status: ${String(submission.candidateEpistemicStatus)}`,
    );
  }
  if (!PROPOSAL_PRODUCER_TIER_SET.has(submission.modelTier)) {
    throw stagingError(
      `modelTier is not a valid producer tier: ${String(submission.modelTier)} (expected one of ${PROPOSAL_PRODUCER_TIERS.join(", ")})`,
    );
  }
  if (submission.supersedesNodeId !== undefined && submission.supersedesNodeId !== null) {
    requireNonEmptyString(submission.supersedesNodeId, "supersedesNodeId");
  }
  if (submission.confidence !== undefined) {
    const confidence = submission.confidence;
    if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      throw stagingError(`confidence must be a number in [0, 1], received ${String(confidence)}`);
    }
  }
  if (submission.baseContentSha256 !== undefined && submission.baseContentSha256 !== null) {
    if (typeof submission.baseContentSha256 !== "string" || submission.baseContentSha256.length !== 64) {
      throw stagingError("baseContentSha256 must be a 64-character SHA-256 hex string when provided");
    }
  }
  if (submission.baseMarkdown !== undefined && submission.baseMarkdown !== null) {
    if (typeof submission.baseMarkdown !== "string") {
      throw stagingError("baseMarkdown must be a string or null when provided");
    }
  }
  if (submission.structuredPatch !== undefined && submission.structuredPatch !== null) {
    if (typeof submission.structuredPatch !== "object" || Array.isArray(submission.structuredPatch)) {
      throw stagingError("structuredPatch must be a JSON object when provided");
    }
    const patchKind = (submission.structuredPatch as Readonly<Record<string, unknown>>).kind;
    if (patchKind === "additive-section" || patchKind === "additive-append") {
      const patchMode = (submission.structuredPatch as Readonly<Record<string, unknown>>).mode;
      if (!isProposalAdditivePatchMode(patchMode)) {
        throw stagingError(
          `structuredPatch.mode is not valid for ${patchKind}: ${String(patchMode)} (expected one of ${PROPOSAL_ADDITIVE_PATCH_MODES.join(", ")})`,
        );
      }
      if (!isProposalAdditiveStructuredPatch(submission.structuredPatch)) {
        throw stagingError(
          `structuredPatch (${patchKind}) requires a non-empty sectionBody string and valid optional heading/title/scope fields`,
        );
      }
    }
  }
  for (const scope of submission.scopes ?? []) {
    if (typeof scope !== "string" || parseScopeSelector(scope) === null) {
      throw stagingError(`scope is not a valid <namespace>:<pattern> selector: ${String(scope)}`);
    }
  }
  for (const ref of submission.provenanceRefs ?? []) {
    if (ref === null || typeof ref !== "object") {
      throw stagingError("every provenanceRef must be an object with uri and kind");
    }
    requireNonEmptyString(ref.uri, "provenanceRefs[].uri");
    if (!PROVENANCE_REF_KIND_SET.has(ref.kind)) {
      throw stagingError(
        `provenanceRefs[].kind is not a valid kind: ${String(ref.kind)} (expected one of ${PROVENANCE_REF_KINDS.join(", ")})`,
      );
    }
    if (ref.excerpt !== undefined && typeof ref.excerpt !== "string") {
      throw stagingError("provenanceRefs[].excerpt must be a string when provided");
    }
  }
  if (submission.summary !== undefined && typeof submission.summary !== "string") {
    throw stagingError("summary must be a string when provided");
  }
  if (submission.implications !== undefined) {
    if (
      !Array.isArray(submission.implications) ||
      submission.implications.some((entry) => typeof entry !== "string")
    ) {
      throw stagingError("implications must be an array of strings when provided");
    }
  }
  if (submission.userDirectedQuote !== undefined && typeof submission.userDirectedQuote !== "string") {
    throw stagingError("userDirectedQuote must be a string when provided");
  }
  if (submission.transcriptVerified !== undefined && typeof submission.transcriptVerified !== "boolean") {
    throw stagingError("transcriptVerified must be a boolean when provided");
  }
  if (submission.routingTier !== undefined && !isRoutingTier(submission.routingTier)) {
    throw stagingError(`routingTier is not valid: ${String(submission.routingTier)}`);
  }
  if (submission.approvalCategory !== undefined && !isApprovalCategory(submission.approvalCategory)) {
    throw stagingError(`approvalCategory is not valid: ${String(submission.approvalCategory)}`);
  }
  if (submission.replacesProposalIds !== undefined) {
    if (
      !Array.isArray(submission.replacesProposalIds) ||
      submission.replacesProposalIds.some(
        (entry) => typeof entry !== "string" || entry.trim().length === 0,
      )
    ) {
      throw stagingError("replacesProposalIds must be an array of non-empty strings when provided");
    }
  }
}

/**
 * The provenance-ref primary key is `(proposal_id, ref_uri)`, so identical URIs collapse to a
 * single row. Later duplicates win while the first occurrence keeps its position.
 */
function dedupeProvenanceRefs(refs: readonly ProvenanceRef[]): readonly ProvenanceRef[] {
  const byUri = new Map<string, ProvenanceRef>();
  for (const ref of refs) {
    byUri.set(ref.uri, ref);
  }
  return [...byUri.values()];
}

function clampListLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_PROPOSAL_LIST_LIMIT;
  }
  const floored = Math.trunc(limit);
  if (floored < 1) {
    return 1;
  }
  return Math.min(floored, MAX_PROPOSAL_LIST_LIMIT);
}

function parseStructuredPatch(text: string | null): ProposalStructuredPatch | null {
  if (text === null) {
    return null;
  }
  const parsed: unknown = JSON.parse(text);
  if (parsed === null) {
    return null;
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw stagingError("structured_patch_json must decode to a JSON object");
  }
  return parsed as ProposalStructuredPatch;
}

function parseScopesJson(text: string): readonly ScopeSelector[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) {
    throw stagingError("scopes_json must decode to a JSON array");
  }
  return parsed as readonly ScopeSelector[];
}

function toProvenanceRef(row: ProvenanceRefRow): ProvenanceRef {
  const kind = row.ref_kind as ProvenanceRefKind;
  if (row.excerpt === null) {
    return { uri: row.ref_uri, kind };
  }
  return { uri: row.ref_uri, kind, excerpt: row.excerpt };
}

function extractSubmissionMetadata(submission: ProposalSubmission): ProposalMetadataRecord | null {
  const summary =
    typeof submission.summary === "string" && submission.summary.trim().length > 0
      ? submission.summary.trim()
      : undefined;
  const implications = Array.isArray(submission.implications)
    ? submission.implications.map((line) => line.trim()).filter((line) => line.length > 0)
    : undefined;
  const userDirectedQuote =
    typeof submission.userDirectedQuote === "string" && submission.userDirectedQuote.trim().length > 0
      ? submission.userDirectedQuote.trim()
      : undefined;
  const transcriptVerified =
    typeof submission.transcriptVerified === "boolean" ? submission.transcriptVerified : undefined;
  const routingTier = submission.routingTier;
  const approvalCategory = submission.approvalCategory;
  const replacesProposalIds = Array.isArray(submission.replacesProposalIds)
    ? [...new Set(submission.replacesProposalIds.map((id) => id.trim()).filter((id) => id.length > 0))]
    : undefined;

  const hasAny =
    summary !== undefined ||
    (implications !== undefined && implications.length > 0) ||
    userDirectedQuote !== undefined ||
    transcriptVerified !== undefined ||
    routingTier !== undefined ||
    approvalCategory !== undefined ||
    (replacesProposalIds !== undefined && replacesProposalIds.length > 0);

  if (!hasAny) {
    return null;
  }

  return {
    ...(summary !== undefined ? { summary } : {}),
    ...(implications !== undefined && implications.length > 0 ? { implications } : {}),
    ...(userDirectedQuote !== undefined ? { userDirectedQuote } : {}),
    ...(transcriptVerified !== undefined ? { transcriptVerified } : {}),
    ...(routingTier !== undefined ? { routingTier } : {}),
    ...(approvalCategory !== undefined ? { approvalCategory } : {}),
    ...(replacesProposalIds !== undefined && replacesProposalIds.length > 0
      ? { replacesProposalIds }
      : {}),
    groupKey: submission.targetNodeId,
  };
}

function parseMetadataJson(text: string | null | undefined): ProposalMetadataRecord | null {
  if (typeof text !== "string" || text.trim().length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as ProposalMetadataRecord;
  } catch {
    return null;
  }
}

function mergeMetadata(
  existingJson: string | null | undefined,
  incoming: ProposalMetadataRecord | null,
): string | null {
  if (incoming === null) {
    return existingJson ?? null;
  }
  const existing = parseMetadataJson(existingJson) ?? {};
  const merged: ProposalMetadataRecord = {
    ...existing,
    ...incoming,
  };
  return JSON.stringify(merged);
}

function mapProposalRow(
  row: ProposalRow,
  provenanceRefs: readonly ProvenanceRef[],
): StagedProposalRecord {
  const metadata = parseMetadataJson(row.metadata_json);
  return {
    proposalId: row.proposal_id,
    fingerprintSha256: row.fingerprint_sha256,
    status: row.status as ProposalStatus,
    operation: row.operation as ProposalOperation,
    targetNodeId: row.target_node_id,
    supersedesNodeId: row.supersedes_node_id,
    candidateNodeType: row.candidate_node_type as StagedProposalRecord["candidateNodeType"],
    candidateEpistemicStatus:
      row.candidate_epistemic_status as StagedProposalRecord["candidateEpistemicStatus"],
    targetRelativePath: row.target_relative_path,
    baseContentSha256: row.base_content_sha256,
    baseMarkdown: row.base_markdown ?? null,
    proposedMarkdown: row.proposed_markdown,
    structuredPatch: parseStructuredPatch(row.structured_patch_json),
    rationale: row.rationale,
    producerId: row.producer_id,
    modelTier: row.model_tier as ProposalProducerTier,
    confidence: row.confidence,
    scopes: parseScopesJson(row.scopes_json),
    provenanceRefs,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reviewedAt: row.reviewed_at,
    reviewedBy: row.reviewed_by,
    reviewNote: row.review_note,
    appliedCommitSha: row.applied_commit_sha,
    ...(typeof metadata?.summary === "string" && metadata.summary.length > 0
      ? { summary: metadata.summary }
      : {}),
    ...(Array.isArray(metadata?.implications) && metadata.implications.length > 0
      ? { implications: metadata.implications }
      : {}),
    ...(typeof metadata?.userDirectedQuote === "string" || metadata?.userDirectedQuote === null
      ? { userDirectedQuote: metadata.userDirectedQuote }
      : {}),
    ...(typeof metadata?.transcriptVerified === "boolean" || metadata?.transcriptVerified === null
      ? { transcriptVerified: metadata.transcriptVerified }
      : {}),
    ...(isRoutingTier(metadata?.routingTier) ? { routingTier: metadata.routingTier } : {}),
    ...(isApprovalCategory(metadata?.approvalCategory)
      ? { approvalCategory: metadata.approvalCategory }
      : {}),
    ...(metadata?.briefV2 !== undefined ? { briefV2: metadata.briefV2 } : {}),
    ...(typeof metadata?.groupKey === "string" && metadata.groupKey.length > 0
      ? { groupKey: metadata.groupKey }
      : {}),
    ...(Array.isArray(metadata?.replacesProposalIds) && metadata.replacesProposalIds.length > 0
      ? {
          replacesProposalIds: metadata.replacesProposalIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0,
          ),
        }
      : {}),
  };
}

/**
 * Canonical head `contentSha256` lookup that accepts either a `Map` or a plain record.
 * Returns `undefined` when the caller supplied no freshness source at all (meaning "not
 * evaluated") and `null` when the target node is absent from `refs/heads/main`.
 */
function headShaForNode(
  source: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined,
  nodeId: string,
): string | null | undefined {
  if (source === undefined) {
    return undefined;
  }
  if (source instanceof Map) {
    return source.get(nodeId) ?? null;
  }
  const value = (source as Readonly<Record<string, string>>)[nodeId];
  return typeof value === "string" ? value : null;
}

/**
 * Annotates a staged proposal with its `baseFreshness` against canonical `refs/heads/main`
 * (`D007`, `WOS-44` / `WOS-45`).
 *
 * `currentHeadSha256 === undefined` means "not evaluated" and returns the record untouched, so
 * callers that never asked about freshness see exactly the persisted row.
 */
function withBaseFreshness(
  record: StagedProposalRecord,
  currentHeadSha256: string | null | undefined,
): StagedProposalRecord {
  if (currentHeadSha256 === undefined) {
    return record;
  }
  const baseFreshness: ProposalBaseFreshness = computeProposalBaseFreshness({
    operation: record.operation,
    baseContentSha256: record.baseContentSha256,
    currentHeadSha256,
  });
  return { ...record, baseFreshness, currentHeadSha256: currentHeadSha256 ?? null };
}

/** Validates review inputs before opening a transaction (no writes on invalid input). */
function validateProposalReviewInput(input: ProposalReviewInput): void {
  if (input === null || typeof input !== "object") {
    throw stagingError("proposal review input must be an object");
  }
  requireNonEmptyString(input.proposalId, "proposalId");
  requireNonEmptyString(input.reviewer, "reviewer");
  if (!PROPOSAL_REVIEW_DECISION_SET.has(input.decision)) {
    throw stagingError(
      `review decision is not supported: ${String(input.decision)} (expected one of ${PROPOSAL_REVIEW_DECISIONS.join(", ")})`,
    );
  }
  if (input.decision === "reject") {
    if (typeof input.reason !== "string" || input.reason.trim().length === 0) {
      throw stagingError('reject decision requires a non-empty reason');
    }
  }
  if (input.decision === "edit-and-ratify") {
    if (typeof input.editedMarkdown !== "string" || input.editedMarkdown.trim().length === 0) {
      throw stagingError("edit-and-ratify decision requires editedMarkdown");
    }
  }
  if (input.reason !== undefined && typeof input.reason !== "string") {
    throw stagingError("reason must be a string when provided");
  }
  if (input.editedMarkdown !== undefined && typeof input.editedMarkdown !== "string") {
    throw stagingError("editedMarkdown must be a string when provided");
  }
  if (input.appliedCommitSha !== undefined && typeof input.appliedCommitSha !== "string") {
    throw stagingError("appliedCommitSha must be a string when provided");
  }
  if (input.expectedHeadSha256 !== undefined && input.expectedHeadSha256 !== null) {
    if (
      typeof input.expectedHeadSha256 !== "string" ||
      !/^[0-9a-f]{64}$/iu.test(input.expectedHeadSha256)
    ) {
      throw stagingError("expectedHeadSha256 must be a 64-character SHA-256 hex string when provided");
    }
  }
  if (input.resolution !== undefined) {
    if (!isProposalReviewResolution(input.resolution)) {
      throw stagingError(
        `review resolution is not supported: ${String(input.resolution)} (expected one of ${PROPOSAL_REVIEW_RESOLUTIONS.join(", ")})`,
      );
    }
    if (input.decision === "reject") {
      throw stagingError("reject decision cannot specify a merge resolution");
    }
    if (input.resolution === "manual-combine" && input.decision !== "edit-and-ratify") {
      throw stagingError("manual-combine resolution requires decision 'edit-and-ratify'");
    }
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/u.test(error.message);
}

function isDatabaseNotOpenError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === "ERR_INVALID_STATE" &&
    /database is not open/u.test(error.message)
  );
}

function ensureProposalsAdditiveColumns(database: DatabaseSync): void {
  const columns = database
    .prepare("PRAGMA table_info(proposals)")
    .all() as Array<{ readonly name?: unknown }>;
  const existing = new Set(columns.map((col) => String(col.name ?? "")));
  if (!existing.has("base_markdown")) {
    database.exec("ALTER TABLE proposals ADD COLUMN base_markdown TEXT");
  }
  if (!existing.has("structured_patch_json")) {
    database.exec(
      "ALTER TABLE proposals ADD COLUMN structured_patch_json TEXT CHECK (structured_patch_json IS NULL OR json_valid(structured_patch_json))",
    );
  }
  if (!existing.has("metadata_json")) {
    database.exec(
      "ALTER TABLE proposals ADD COLUMN metadata_json TEXT CHECK (metadata_json IS NULL OR json_valid(metadata_json))",
    );
  }
}

/**
 * Builds a `StagingStore` over an already-bootstrapped `staging.sqlite` connection.
 * The idempotent v1 staging DDL is re-applied defensively so a caller-supplied raw
 * `DatabaseSync` connection also works.
 */
function buildStagingStore(database: DatabaseSync, closeDatabase: () => void): StagingStore {
  database.exec(STAGING_SQLITE_DDL);
  ensureProposalsAdditiveColumns(database);

  let closed = false;

  function ensureOpen(): void {
    if (closed) {
      throw stagingError("staging store is closed");
    }
  }

  function readProvenanceRefs(proposalId: string): readonly ProvenanceRef[] {
    const rows = database
      .prepare(
        `SELECT ref_uri, ref_kind, excerpt
           FROM proposal_provenance_refs
          WHERE proposal_id = ?
          ORDER BY ref_uri`,
      )
      .all(proposalId) as unknown as readonly ProvenanceRefRow[];
    return rows.map((row) => toProvenanceRef(row));
  }

  function readProvenanceRefsForProposals(
    proposalIds: readonly string[],
  ): ReadonlyMap<string, readonly ProvenanceRef[]> {
    if (proposalIds.length === 0) {
      return new Map();
    }
    const placeholders = proposalIds.map(() => "?").join(", ");
    const rows = database
      .prepare(
        `SELECT proposal_id, ref_uri, ref_kind, excerpt
           FROM proposal_provenance_refs
          WHERE proposal_id IN (${placeholders})
          ORDER BY proposal_id, ref_uri`,
      )
      .all(...proposalIds) as unknown as readonly (ProvenanceRefRow & { readonly proposal_id: string })[];
    const refsByProposal = new Map<string, ProvenanceRef[]>();
    for (const row of rows) {
      const refs = refsByProposal.get(row.proposal_id) ?? [];
      refs.push(toProvenanceRef(row));
      refsByProposal.set(row.proposal_id, refs);
    }
    return refsByProposal;
  }

  function readProposal(proposalId: string): StagedProposalRecord | null {
    const row = database
      .prepare("SELECT * FROM proposals WHERE proposal_id = ?")
      .get(proposalId) as unknown as ProposalRow | undefined;
    if (row === undefined) {
      return null;
    }
    return mapProposalRow(row, readProvenanceRefs(proposalId));
  }

  function findPendingProposalId(fingerprint: string): string | null {
    const row = database
      .prepare(
        `SELECT proposal_id
           FROM proposals
          WHERE fingerprint_sha256 = ? AND status = 'pending'
          LIMIT 1`,
      )
      .get(fingerprint) as { readonly proposal_id?: unknown } | undefined;
    return row === undefined ? null : String(row.proposal_id);
  }

  function upsertProvenanceRefs(
    proposalId: string,
    provenanceRefs: readonly ProvenanceRef[],
  ): void {
    const statement = database.prepare(
      `INSERT OR REPLACE INTO proposal_provenance_refs (proposal_id, ref_uri, ref_kind, excerpt)
       VALUES (?, ?, ?, ?)`,
    );
    for (const ref of provenanceRefs) {
      statement.run(proposalId, ref.uri, ref.kind, ref.excerpt ?? null);
    }
  }

  function requireProposalRecord(proposalId: string): StagedProposalRecord {
    const record = readProposal(proposalId);
    if (record === null) {
      throw stagingError(`unknown proposal: ${proposalId}`);
    }
    return record;
  }

  /** Refreshes an existing pending card for the same fingerprint (same proposalId/createdAt). */
  function coalescePendingProposal(
    proposalId: string,
    provenanceRefs: readonly ProvenanceRef[],
    incomingMetadata: ProposalMetadataRecord | null,
    incomingBaseMarkdown: string | null,
  ): StagedProposalRecord {
    const now = new Date().toISOString();
    const existingRow = database
      .prepare("SELECT metadata_json FROM proposals WHERE proposal_id = ? AND status = 'pending'")
      .get(proposalId) as { readonly metadata_json?: string | null } | undefined;
    const nextMetadataJson = mergeMetadata(existingRow?.metadata_json, incomingMetadata);
    const result = database
      .prepare(
        `UPDATE proposals
            SET updated_at = ?,
                metadata_json = ?,
                base_markdown = COALESCE(base_markdown, ?)
          WHERE proposal_id = ? AND status = 'pending'`,
      )
      .run(now, nextMetadataJson, incomingBaseMarkdown, proposalId);
    if (Number(result.changes) === 0) {
      throw stagingError(`pending proposal ${proposalId} was resolved while coalescing a duplicate`);
    }
    upsertProvenanceRefs(proposalId, provenanceRefs);
    return requireProposalRecord(proposalId);
  }

  /**
   * Atomically marks replaced pending proposals on the same `targetNodeId` as `superseded` and
   * persists the exact retired IDs on `combinedProposalId`'s metadata so Inbox hides the stale
   * originals immediately and can restore them if the combined draft is dismissed.
   */
  function supersedeReplacedProposals(
    combinedProposalId: string,
    targetNodeId: string,
    candidateIds: readonly string[] | undefined,
    now: string,
  ): void {
    if (!Array.isArray(candidateIds) || candidateIds.length === 0) {
      return;
    }
    const deduped = [
      ...new Set(
        candidateIds
          .map((id) => id.trim())
          .filter((id) => id.length > 0 && id !== combinedProposalId),
      ),
    ];
    const supersededNote = `Superseded by combined draft ${combinedProposalId}`;
    const retiredIds: string[] = [];
    const updateStmt = database.prepare(
      `UPDATE proposals
          SET status = 'superseded',
              reviewed_at = ?,
              reviewed_by = ?,
              review_note = ?,
              updated_at = ?
        WHERE proposal_id = ? AND target_node_id = ? AND status = 'pending'`,
    );
    for (const id of deduped) {
      const res = updateStmt.run(
        now,
        "system:combined-draft",
        supersededNote,
        now,
        id,
        targetNodeId,
      );
      if (Number(res.changes) > 0) {
        retiredIds.push(id);
      }
    }
    const row = database
      .prepare("SELECT metadata_json FROM proposals WHERE proposal_id = ?")
      .get(combinedProposalId) as { readonly metadata_json?: string | null } | undefined;
    const existingMeta = parseMetadataJson(row?.metadata_json) ?? {};
    const prevRetired = Array.isArray(existingMeta.replacesProposalIds)
      ? existingMeta.replacesProposalIds.filter(
          (id): id is string =>
            typeof id === "string" && id.trim().length > 0 && !deduped.includes(id),
        )
      : [];
    const finalRetired = [...new Set([...prevRetired, ...retiredIds])];
    const { replacesProposalIds: _ignored, ...restMeta } = existingMeta;
    const nextMeta: ProposalMetadataRecord =
      finalRetired.length > 0
        ? { ...restMeta, replacesProposalIds: finalRetired }
        : restMeta;
    const nextJson = Object.keys(nextMeta).length > 0 ? JSON.stringify(nextMeta) : null;
    database
      .prepare("UPDATE proposals SET metadata_json = ? WHERE proposal_id = ?")
      .run(nextJson, combinedProposalId);
  }

  function submitProposal(submission: ProposalSubmission): StagedProposalRecord {
    ensureOpen();
    validateProposalSubmission(submission);
    const fingerprint = computeProposalFingerprint(submission);
    const scopes = submission.scopes ?? [];
    const scopesJson = JSON.stringify(scopes);
    const baseMarkdown =
      typeof submission.baseMarkdown === "string" ? submission.baseMarkdown : null;
    const structuredPatchJson =
      submission.structuredPatch === undefined || submission.structuredPatch === null
        ? null
        : JSON.stringify(submission.structuredPatch);
    const provenanceRefs = dedupeProvenanceRefs(submission.provenanceRefs ?? []);
    const metadata = extractSubmissionMetadata(submission);
    const metadataJson = metadata === null ? null : JSON.stringify(metadata);

    try {
      return withTransaction(database, () => {
        const pendingProposalId = findPendingProposalId(fingerprint);
        if (pendingProposalId !== null) {
          const coalesced = coalescePendingProposal(
            pendingProposalId,
            provenanceRefs,
            metadata,
            baseMarkdown,
          );
          if (submission.replacesProposalIds !== undefined && submission.replacesProposalIds.length > 0) {
            supersedeReplacedProposals(
              coalesced.proposalId,
              submission.targetNodeId,
              submission.replacesProposalIds,
              new Date().toISOString(),
            );
            return requireProposalRecord(coalesced.proposalId);
          }
          return coalesced;
        }
        const now = new Date().toISOString();
        const proposalId = randomUUID();
        database
          .prepare(
            `INSERT INTO proposals (
               proposal_id, fingerprint_sha256, operation, status, target_node_id,
               supersedes_node_id, candidate_node_type, candidate_epistemic_status,
               target_relative_path, base_content_sha256, base_markdown, proposed_markdown,
               structured_patch_json, rationale, producer_id, model_tier, confidence,
               scopes_json, created_at, updated_at, metadata_json
             ) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            proposalId,
            fingerprint,
            submission.operation,
            submission.targetNodeId,
            submission.supersedesNodeId ?? null,
            submission.candidateNodeType,
            submission.candidateEpistemicStatus,
            submission.targetRelativePath,
            submission.baseContentSha256 ?? null,
            baseMarkdown,
            submission.proposedMarkdown,
            structuredPatchJson,
            submission.rationale,
            submission.producerId,
            submission.modelTier,
            submission.confidence ?? null,
            scopesJson,
            now,
            now,
            metadataJson,
          );
        upsertProvenanceRefs(proposalId, provenanceRefs);
        if (submission.replacesProposalIds !== undefined && submission.replacesProposalIds.length > 0) {
          supersedeReplacedProposals(
            proposalId,
            submission.targetNodeId,
            submission.replacesProposalIds,
            now,
          );
        }
        return requireProposalRecord(proposalId);
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }
      // A concurrent writer inserted the same pending fingerprint between our SELECT and
      // INSERT. The rollback above released the write lock; re-read and coalesce instead of
      // surfacing the unique-constraint failure to the producer.
      return withTransaction(database, () => {
        const pendingProposalId = findPendingProposalId(fingerprint);
        if (pendingProposalId === null) {
          throw error;
        }
        const coalesced = coalescePendingProposal(
          pendingProposalId,
          provenanceRefs,
          metadata,
          baseMarkdown,
        );
        if (submission.replacesProposalIds !== undefined && submission.replacesProposalIds.length > 0) {
          supersedeReplacedProposals(
            coalesced.proposalId,
            submission.targetNodeId,
            submission.replacesProposalIds,
            new Date().toISOString(),
          );
          return requireProposalRecord(coalesced.proposalId);
        }
        return coalesced;
      });
    }
  }

  function getProposal(
    proposalId: string,
    options: {
      readonly currentHeadSha256?: string | null;
      readonly headSha256ByNodeId?:
        | ReadonlyMap<string, string>
        | Readonly<Record<string, string>>;
    } = {},
  ): StagedProposalRecord | null {
    ensureOpen();
    const record = readProposal(proposalId);
    if (record === null) {
      return null;
    }
    const currentHeadSha256 =
      options.currentHeadSha256 !== undefined
        ? options.currentHeadSha256
        : headShaForNode(options.headSha256ByNodeId, record.targetNodeId);
    return withBaseFreshness(record, currentHeadSha256);
  }

  function listProposals(
    options: {
      readonly status?: ProposalStatus;
      readonly targetNodeId?: string;
      readonly limit?: number;
      readonly headSha256ByNodeId?:
        | ReadonlyMap<string, string>
        | Readonly<Record<string, string>>;
    } = {},
  ): readonly StagedProposalRecord[] {
    ensureOpen();
    const clauses: string[] = [];
    const parameters: Array<string | number> = [];
    if (options.status !== undefined) {
      clauses.push("status = ?");
      parameters.push(options.status);
    }
    if (options.targetNodeId !== undefined) {
      clauses.push("target_node_id = ?");
      parameters.push(options.targetNodeId);
    }
    const where = clauses.length === 0 ? "" : ` WHERE ${clauses.join(" AND ")}`;
    const limit = clampListLimit(options.limit);
    const rows = database
      .prepare(
        `SELECT * FROM proposals${where}
          ORDER BY created_at DESC, proposal_id DESC
          LIMIT ?`,
      )
      .all(...parameters, limit) as unknown as readonly ProposalRow[];
    const refsByProposal = readProvenanceRefsForProposals(rows.map((row) => row.proposal_id));
    return rows.map((row) => {
      const record = mapProposalRow(row, refsByProposal.get(row.proposal_id) ?? []);
      return withBaseFreshness(
        record,
        headShaForNode(options.headSha256ByNodeId, record.targetNodeId),
      );
    });
  }

  /**
   * Retires unreviewed Harvester `patch-node` drafts whose recorded `baseContentSha256` no longer
   * matches the target node's canonical `contentSha256` on `refs/heads/main` (`D007`, `WOS-45`).
   *
   * Retired cards move to `superseded` with a review note naming the cause, so the Inbox never
   * offers a blind one-click "accept" that would overwrite newer canonical prose. Reviewed cards
   * (`accepted` / `edited-and-accepted` / `rejected`) are never touched.
   */
  function retireStaleProposals(options: RetireStaleProposalsOptions): readonly StagedProposalRecord[] {
    ensureOpen();
    const operations: readonly ProposalOperation[] = options.operations ?? ["patch-node"];
    for (const operation of operations) {
      if (!PROPOSAL_OPERATION_SET.has(operation)) {
        throw stagingError(
          `retire operations contains an unsupported operation: ${String(operation)}`,
        );
      }
    }
    const reviewedBy =
      typeof options.reviewedBy === "string" && options.reviewedBy.trim().length > 0
        ? options.reviewedBy
        : "system:stale-base-reaper";
    const reason =
      typeof options.reason === "string" && options.reason.trim().length > 0
        ? options.reason
        : "Auto-retired: the target document was rewritten on refs/heads/main after this draft was staged (D007 stale-base invalidation).";
    const producerIds =
      options.producerIds === undefined ? null : new Set(options.producerIds);

    const pending = listProposals({ status: "pending", limit: MAX_PROPOSAL_LIST_LIMIT });
    const stale: StagedProposalRecord[] = [];
    for (const record of pending) {
      if (!operations.includes(record.operation)) {
        continue;
      }
      if (producerIds !== null && !producerIds.has(record.producerId)) {
        continue;
      }
      const annotated = withBaseFreshness(
        record,
        headShaForNode(options.headSha256ByNodeId, record.targetNodeId),
      );
      if (annotated.baseFreshness === "stale-base") {
        // `D007` Sprint 18 amendment (`WOS-190` / `WOS-191`): never auto-retire drafts that can
        // cleanly auto-rebase onto the current document head (via caller 3-way merge predicate or
        // explicit additive capture metadata targeting a still-existing document).
        if (options.canAutoRebase !== undefined) {
          if (options.canAutoRebase(annotated)) {
            continue;
          }
        } else if (
          options.retireRebasableAdditiveDrafts !== true &&
          annotated.currentHeadSha256 !== null &&
          isProposalAdditiveStructuredPatch(annotated.structuredPatch)
        ) {
          continue;
        }
        stale.push(annotated);
      }
    }
    if (stale.length === 0) {
      return [];
    }

    const now = new Date().toISOString();
    const retired: StagedProposalRecord[] = [];
    withTransaction(database, () => {
      const statement = database.prepare(
        `UPDATE proposals
            SET status = 'superseded',
                reviewed_at = ?,
                reviewed_by = ?,
                review_note = ?,
                updated_at = ?
          WHERE proposal_id = ? AND status = 'pending'`,
      );
      for (const record of stale) {
        const result = statement.run(now, reviewedBy, reason, now, record.proposalId);
        if (Number(result.changes) === 0) {
          // Another writer resolved this card between the scan and the update; leave it alone.
          continue;
        }
        const updated = readProposal(record.proposalId);
        if (updated !== null) {
          retired.push({
            ...updated,
            baseFreshness: "stale-base",
            currentHeadSha256: record.currentHeadSha256 ?? null,
          });
        }
      }
    });
    return retired;
  }

  function reviewProposal(input: ProposalReviewInput): StagedProposalRecord {
    ensureOpen();
    validateProposalReviewInput(input);
    const reviewNote =
      typeof input.reason === "string" && input.reason.trim().length > 0 ? input.reason : null;

    return withTransaction(database, () => {
      const row = database
        .prepare("SELECT status FROM proposals WHERE proposal_id = ?")
        .get(input.proposalId) as { readonly status?: unknown } | undefined;
      if (row === undefined) {
        throw stagingError(`unknown proposal: ${input.proposalId}`);
      }
      const currentStatus = String(row.status);
      if (currentStatus !== "pending") {
        throw stagingError(
          `proposal ${input.proposalId} is '${currentStatus}' and cannot be reviewed again (no double review)`,
        );
      }

      let status: ProposalStatus;
      let editedMarkdown: string | null = null;
      switch (input.decision) {
        case "accept":
          status = "accepted";
          if (
            (input.resolution === "rebased" || input.resolution === "keep-both") &&
            typeof input.editedMarkdown === "string" &&
            input.editedMarkdown.trim().length > 0
          ) {
            editedMarkdown = input.editedMarkdown;
          }
          break;
        case "edit-and-ratify":
          status = "edited-and-accepted";
          editedMarkdown = input.editedMarkdown ?? null;
          break;
        case "reject":
          status = "rejected";
          break;
      }

      const now = new Date().toISOString();
      const result = database
        .prepare(
          `UPDATE proposals
              SET status = ?,
                  proposed_markdown = COALESCE(?, proposed_markdown),
                  reviewed_at = ?,
                  reviewed_by = ?,
                  review_note = ?,
                  applied_commit_sha = ?,
                  updated_at = ?
            WHERE proposal_id = ? AND status = 'pending'`,
        )
        .run(
          status,
          editedMarkdown,
          now,
          input.reviewer,
          reviewNote,
          input.appliedCommitSha ?? null,
          now,
          input.proposalId,
        );
      if (Number(result.changes) === 0) {
        throw stagingError(`proposal ${input.proposalId} is no longer pending; review was not applied`);
      }
      return requireProposalRecord(input.proposalId);
    });
  }

  function updateRejectedReason(input: {
    readonly proposalId: string;
    readonly reason: string;
    readonly reviewer: string;
  }): StagedProposalRecord {
    ensureOpen();
    if (input === null || typeof input !== "object") {
      throw stagingError("updateRejectedReason input must be an object");
    }
    requireNonEmptyString(input.proposalId, "proposalId");
    requireNonEmptyString(input.reviewer, "reviewer");
    if (typeof input.reason !== "string" || input.reason.trim().length === 0) {
      throw stagingError("updateRejectedReason requires a non-empty reason");
    }
    const reviewNote = input.reason.trim();

    return withTransaction(database, () => {
      const row = database
        .prepare("SELECT status FROM proposals WHERE proposal_id = ?")
        .get(input.proposalId) as { readonly status?: unknown } | undefined;
      if (row === undefined) {
        throw stagingError(`unknown proposal: ${input.proposalId}`);
      }
      const currentStatus = String(row.status);
      if (currentStatus !== "rejected") {
        throw stagingError(
          `proposal ${input.proposalId} is '${currentStatus}' and only 'rejected' proposals can update their rejection reason`,
        );
      }
      const now = new Date().toISOString();
      database
        .prepare(
          `UPDATE proposals
              SET reviewed_by = ?,
                  review_note = ?,
                  updated_at = ?
            WHERE proposal_id = ? AND status = 'rejected'`,
        )
        .run(input.reviewer, reviewNote, now, input.proposalId);
      return requireProposalRecord(input.proposalId);
    });
  }

  function countProposalsByStatus(
    filters: ProposalCountFilters = {},
  ): Record<ProposalStatus, number> {
    ensureOpen();
    const counts: Record<ProposalStatus, number> = {
      pending: 0,
      accepted: 0,
      "edited-and-accepted": 0,
      rejected: 0,
      superseded: 0,
    };
    const clauses: string[] = [];
    const parameters: Array<string | number> = [];
    if (typeof filters.producerId === "string" && filters.producerId.trim().length > 0) {
      clauses.push("producer_id = ?");
      parameters.push(filters.producerId.trim());
    }
    if (filters.modelTier !== undefined) {
      clauses.push("model_tier = ?");
      parameters.push(filters.modelTier);
    }
    if (filters.candidateNodeType !== undefined) {
      clauses.push("candidate_node_type = ?");
      parameters.push(filters.candidateNodeType);
    }
    if (filters.candidateEpistemicStatus !== undefined) {
      clauses.push("candidate_epistemic_status = ?");
      parameters.push(filters.candidateEpistemicStatus);
    }
    if (typeof filters.targetNodeId === "string" && filters.targetNodeId.trim().length > 0) {
      clauses.push("target_node_id = ?");
      parameters.push(filters.targetNodeId.trim());
    }
    const where = clauses.length === 0 ? "" : ` WHERE ${clauses.join(" AND ")}`;
    const rows = database
      .prepare(`SELECT status, COUNT(*) AS count FROM proposals${where} GROUP BY status`)
      .all(...parameters) as unknown as readonly {
      readonly status?: unknown;
      readonly count?: unknown;
    }[];
    for (const row of rows) {
      const status = typeof row.status === "string" ? row.status : "";
      if (Object.prototype.hasOwnProperty.call(counts, status)) {
        const count = Number(row.count);
        counts[status as ProposalStatus] = Number.isFinite(count) ? count : 0;
      }
    }
    return counts;
  }

  function getStagingRevision(): StagingRevisionSnapshot {
    ensureOpen();
    const statusRows = database
      .prepare(
        `SELECT status, COUNT(*) AS count, MAX(updated_at) AS max_updated_at
           FROM proposals
          GROUP BY status
          ORDER BY status ASC`,
      )
      .all() as unknown as readonly {
      readonly status?: unknown;
      readonly count?: unknown;
      readonly max_updated_at?: unknown;
    }[];

    let pendingCount = 0;
    let pendingLatestUpdatedAt: string | null = null;
    const statusParts: string[] = [];
    for (const row of statusRows) {
      const status = typeof row.status === "string" ? row.status : "";
      const count = Number(row.count);
      const safeCount = Number.isFinite(count) ? count : 0;
      const maxUpdatedAt = typeof row.max_updated_at === "string" ? row.max_updated_at : null;
      statusParts.push(`${status}:${safeCount}:${maxUpdatedAt ?? ""}`);
      if (status === "pending") {
        pendingCount = safeCount;
        pendingLatestUpdatedAt = maxUpdatedAt;
      }
    }

    const pendingRows = database
      .prepare(
        `SELECT proposal_id, updated_at
           FROM proposals
          WHERE status = 'pending'
          ORDER BY proposal_id ASC`,
      )
      .all() as unknown as readonly {
      readonly proposal_id?: unknown;
      readonly updated_at?: unknown;
    }[];

    const pendingParts = pendingRows.map(
      (row) => `${String(row.proposal_id ?? "")}@${String(row.updated_at ?? "")}`,
    );
    const digest = createHash("sha256")
      .update(`${statusParts.join("|")}#${pendingParts.join(",")}`, "utf8")
      .digest("hex")
      .slice(0, 16);

    return {
      revision: `${pendingCount}:${pendingLatestUpdatedAt ?? "none"}:${digest}`,
      pendingCount,
      latestUpdatedAt: pendingLatestUpdatedAt,
    };
  }

  function restoreSupersededProposals(input: {
    readonly combinedProposalId: string;
    readonly reviewer?: string;
  }): readonly StagedProposalRecord[] {
    ensureOpen();
    if (input === null || typeof input !== "object") {
      throw stagingError("restoreSupersededProposals input must be an object");
    }
    requireNonEmptyString(input.combinedProposalId, "combinedProposalId");
    const combinedId = input.combinedProposalId.trim();
    const expectedNote = `Superseded by combined draft ${combinedId}`;

    return withTransaction(database, () => {
      const combinedRecord = readProposal(combinedId);
      const targetIds = new Set<string>(combinedRecord?.replacesProposalIds ?? []);
      const noteRows = database
        .prepare(
          `SELECT proposal_id
             FROM proposals
            WHERE status = 'superseded' AND review_note = ?`,
        )
        .all(expectedNote) as unknown as readonly { readonly proposal_id?: unknown }[];
      for (const row of noteRows) {
        if (typeof row.proposal_id === "string" && row.proposal_id.length > 0) {
          targetIds.add(row.proposal_id);
        }
      }
      if (targetIds.size === 0) {
        return [];
      }

      const now = new Date().toISOString();
      const restored: StagedProposalRecord[] = [];
      const restoreStmt = database.prepare(
        `UPDATE proposals
            SET status = 'pending',
                reviewed_at = NULL,
                reviewed_by = NULL,
                review_note = NULL,
                updated_at = ?
          WHERE proposal_id = ? AND status = 'superseded'`,
      );
      for (const id of targetIds) {
        try {
          const res = restoreStmt.run(now, id);
          if (Number(res.changes) > 0) {
            restored.push(requireProposalRecord(id));
          }
        } catch (error) {
          // If an identical pending fingerprint already exists, skip safely instead of failing.
          if (!isUniqueConstraintError(error)) {
            throw error;
          }
        }
      }
      return restored;
    });
  }

  function close(): void {
    if (closed) {
      return;
    }
    closed = true;
    try {
      closeDatabase();
    } catch (error) {
      // The surrounding sidecar handle may already have closed the shared connection.
      if (!isDatabaseNotOpenError(error)) {
        throw error;
      }
    }
  }

  return {
    database,
    submitProposal,
    getProposal,
    listProposals,
    reviewProposal,
    updateRejectedReason,
    retireStaleProposals,
    restoreSupersededProposals,
    countProposalsByStatus,
    getStagingRevision,
    close,
  };
}

/**
 * Wraps an already-bootstrapped `staging.sqlite` connection. `close()` closes that connection
 * exactly once.
 */
export function createStagingStore(database: DatabaseSync): StagingStore {
  return buildStagingStore(database, () => database.close());
}

/** Opens `.wikiwiz/staging.sqlite` (bootstrapping v1 idempotently). */
export function openStagingStore(filePath: string): StagingStore {
  const handle = openStagingSidecar(filePath);
  return buildStagingStore(handle.database, () => handle.close());
}

/** Opens a fresh in-memory staging store (tests, ephemeral CLI invocations). */
export function openStagingStoreInMemory(): StagingStore {
  const handle = openSidecarInMemory("staging.sqlite");
  return buildStagingStore(handle.database, () => handle.close());
}
