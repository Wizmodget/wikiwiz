/**
 * `.wikiwiz/telemetry.sqlite` Telemetry Store (`WOS-10`).
 *
 * Implements the `compile_events` / `context_misses` / `proposal_review_events` read/miss
 * receipts described by `wiki/specs/spec-sqlite-ddl-v1.md` §4 and `D001`:
 * telemetry is disposable local operational state, so it is never canonical truth, but it must
 * survive a process restart and remain queryable for the Weekly `Frontier` Gardener taste loop.
 *
 * Design notes:
 * - Every connection arrives bootstrapped by `openTelemetrySidecar` / `openSidecarInMemory`;
 *   `createTelemetryStore` accepts an already-bootstrapped `DatabaseSync` and takes ownership of
 *   it (its `close()` releases the connection).
 * - Caller-controlled values always bind through `?` placeholders. All SQL literals are
 *   single-quoted (`node:sqlite` ships SQLite compiled with `DQS=0`, so double-quoted string
 *   literals silently parse as identifiers).
 * - `requested_scopes_json` / `included_node_ids_json` persist as JSON text; reads rebuild plain
 *   arrays so callers never observe the storage encoding.
 * - Multi-step writes (INSERT + read-back) run inside `withTransaction` so a partially written
 *   receipt can never leak back to the caller.
 * - First-class `SessionGuardrailLedger` coverage (`D012`, `WOS-78` / `WOS-81`) reuses the `WOS-73`
 *   `telemetry_meta` pattern with zero DDL change: rows are keyed `guardrail_coverage:<ws>:<sid>`
 *   and upserts read-merge-write inside one `BEGIN IMMEDIATE` transaction so subprocess hooks
 *   accumulate coverage instead of clobbering it.
 * - `close()` is idempotent for every store construction path.
 */

import { randomUUID } from "node:crypto";

import type { DatabaseSync } from "node:sqlite";

import type { AudiencePosture } from "../contracts/compiler.js";
import type {
  AmbientSignalRecord,
  MetabolismCadence,
  MetabolismRunInput,
  MetabolismRunRecord,
  MetabolismRunStatus,
  MetabolismWatermarkInput,
  MetabolismWatermarkRecord,
  SessionCaptureCheckpointInput,
  SessionCaptureCheckpointRecord,
  SessionGuardrailCoverageInput,
  SessionGuardrailCoverageRecord,
  SessionWatermarkCursor,
  SessionWatermarkCursorInput,
  SweepJournalEntry,
  SweepJournalRecord,
  SweepLeaseRecord,
} from "../contracts/metabolism.js";
import {
  AMBIENT_SIGNAL_META_KEY_PREFIX,
  AMBIENT_SIGNAL_PROMOTION_THRESHOLD,
  formatAmbientSignalMetaKey,
  formatSessionCaptureCheckpointMetaKey,
  formatSessionGuardrailCoverageMetaKey,
  formatSessionWatermarkMetaKey,
  formatSweepJournalMetaKey,
  formatSweepLeaseMetaKey,
  normalizeSessionCaptureCheckpointRecord,
  parseSessionCaptureCheckpoint,
  parseSessionGuardrailCoverage,
  parseSessionWatermarkCursor,
  serializeSessionCaptureCheckpoint,
  serializeSessionGuardrailCoverage,
  serializeSessionWatermarkCursor,
  SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX,
  SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX,
  SESSION_WATERMARK_META_KEY_PREFIX,
  SWEEP_JOURNAL_MAX_ENTRIES,
  SWEEP_LEASE_DEFAULT_TTL_MS,
} from "../contracts/metabolism.js";
import type { ModelTier, NodeType, ScopeSelector } from "../contracts/ontology.js";
import type {
  CompileTelemetryEvent,
  ContextMissInput,
  ContextMissReason,
  ContextMissRecord,
  ProposalOperation,
  ProposalProducerTier,
  ProposalReviewDecision,
  ProposalReviewTelemetryEvent,
} from "../contracts/proposals.js";
import type { TelemetryStoreContract } from "../contracts/storage.js";
import { openSidecarInMemory, openTelemetrySidecar, withTransaction } from "./sidecar.js";

/** Default page size for telemetry listings. */
const DEFAULT_LIST_LIMIT = 50;
/** Hard ceiling for caller-supplied page sizes (telemetry receipt retention is bounded). */
const MAX_LIST_LIMIT = 500;

/** Narrowed input for `recordCompileEvent` (defaults for `eventId` / `createdAt`). */
type CompileEventInput = Parameters<TelemetryStoreContract["recordCompileEvent"]>[0];
/** Narrowed input for `recordProposalReviewEvent` (defaults for `reviewId` / `createdAt`). */
type ProposalReviewEventInput = Parameters<
  TelemetryStoreContract["recordProposalReviewEvent"]
>[0];

type SqlRow = Record<string, unknown>;

export interface AmbientSignalInput {
  readonly topicKey: string;
  readonly evidenceRef?: string;
  readonly evidenceRefs?: readonly string[];
  readonly observedAt?: string;
}

export type AcquireSweepLeaseResult =
  | { readonly acquired: true; readonly lease: SweepLeaseRecord }
  | { readonly acquired: false; readonly activeLease: SweepLeaseRecord };

/**
 * `TelemetryStoreContract` plus the underlying connection, so integration code and tests can
 * inspect persisted receipts directly without the store growing a bespoke query API.
 */
export interface TelemetryStore extends TelemetryStoreContract {
  readonly database: DatabaseSync;
  /**
   * First-class per-session distillation watermark accessors (`WOS-73`).
   *
   * The contract declares them optional so a store may lag; `SqlTelemetryStore` always implements
   * them, so callers holding a `TelemetryStore` never need a `typeof` guard.
   */
  getSessionWatermark(workspaceId: string, sessionId: string): SessionWatermarkCursor | null;
  upsertSessionWatermark(input: SessionWatermarkCursorInput): SessionWatermarkCursor;
  listSessionWatermarks(workspaceId: string): readonly SessionWatermarkCursor[];
  /**
   * First-class per-session `SessionGuardrailLedger` coverage accessors (`D012`, `WOS-78` / `WOS-81`).
   *
   * The contract declares them optional so a store may lag; `SqlTelemetryStore` always implements
   * them, so callers holding a `TelemetryStore` never need a `typeof` guard.
   */
  getSessionGuardrailCoverage(
    workspaceId: string,
    sessionId: string,
  ): SessionGuardrailCoverageRecord | null;
  upsertSessionGuardrailCoverage(
    input: SessionGuardrailCoverageInput,
  ): SessionGuardrailCoverageRecord;
  listSessionGuardrailCoverages(workspaceId: string): readonly SessionGuardrailCoverageRecord[];
  /** Hidden bounded rolling Sweeper continuity journal (`WOS-206`). */
  getSweepJournal(workspaceId: string): SweepJournalRecord | null;
  appendSweepJournalEntry(workspaceId: string, entry: SweepJournalEntry): SweepJournalRecord;
  /** Ambient-only signal accumulator (`count >= 2` promotion threshold, `WOS-206`). */
  getAmbientSignal(workspaceId: string, topicKey: string): AmbientSignalRecord | null;
  recordAmbientSignal(workspaceId: string, input: AmbientSignalInput): AmbientSignalRecord;
  promoteAmbientSignal(
    workspaceId: string,
    topicKey: string,
    promotedAt?: string,
  ): AmbientSignalRecord | null;
  listAmbientSignals(workspaceId: string): readonly AmbientSignalRecord[];
  /** Transactional `BEGIN IMMEDIATE` single-flight Sweep lease (`WOS-206`). */
  getSweepLease(workspaceId: string): SweepLeaseRecord | null;
  acquireSweepLease(
    workspaceId: string,
    ownerId: string,
    ttlMs?: number,
    options?: { readonly runId?: string; readonly nowMs?: number },
  ): AcquireSweepLeaseResult;
  releaseSweepLease(workspaceId: string, ownerId: string): boolean;
}

/* -------------------------------------------------------------------------------------------- */
/* SQLite -> contract row mapping                                                                */
/* -------------------------------------------------------------------------------------------- */

function asRow(value: unknown, what: string): SqlRow {
  if (value === undefined || value === null || typeof value !== "object") {
    throw new Error(`[wikiwiz] telemetry.sqlite is missing the expected ${what} row`);
  }
  return value as SqlRow;
}

function requireString(row: SqlRow, column: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new Error(
      `[wikiwiz] telemetry.sqlite corrupt: column '${column}' is not TEXT (got ${typeof value})`,
    );
  }
  return value;
}

function optionalString(row: SqlRow, column: string): string | null {
  const value = row[column];
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(
      `[wikiwiz] telemetry.sqlite corrupt: column '${column}' is not TEXT or NULL (got ${typeof value})`,
    );
  }
  return value;
}

function requireInteger(row: SqlRow, column: string): number {
  const value = row[column];
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  throw new Error(
    `[wikiwiz] telemetry.sqlite corrupt: column '${column}' is not INTEGER (got ${typeof value})`,
  );
}

function requireNumber(row: SqlRow, column: string): number {
  const value = row[column];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  throw new Error(
    `[wikiwiz] telemetry.sqlite corrupt: column '${column}' is not REAL (got ${typeof value})`,
  );
}

function parseJsonArrayColumn<T>(row: SqlRow, column: string): readonly T[] {
  const text = requireString(row, column);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `[wikiwiz] telemetry.sqlite corrupt: column '${column}' is not valid JSON`,
      { cause: error },
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      `[wikiwiz] telemetry.sqlite corrupt: column '${column}' is not a JSON array`,
    );
  }
  return parsed as readonly T[];
}

function mapCompileEventRow(row: SqlRow): CompileTelemetryEvent {
  return {
    eventId: requireString(row, "event_id"),
    workspaceId: requireString(row, "workspace_id"),
    callerId: optionalString(row, "caller_id"),
    workRef: optionalString(row, "work_ref"),
    audiencePosture: requireString(row, "audience_posture") as AudiencePosture,
    sourceRef: requireString(row, "source_ref"),
    commitSha: optionalString(row, "commit_sha"),
    requestedScopes: parseJsonArrayColumn<ScopeSelector>(row, "requested_scopes_json"),
    queryText: optionalString(row, "query_text"),
    tokenBudget: requireInteger(row, "token_budget"),
    tokensUsed: requireInteger(row, "tokens_used"),
    includedNodeIds: parseJsonArrayColumn<string>(row, "included_node_ids_json"),
    tombstoneCount: requireInteger(row, "tombstone_count"),
    governingHitCount: requireInteger(row, "governing_hit_count"),
    durationMs: requireNumber(row, "duration_ms"),
    createdAt: requireString(row, "created_at"),
  };
}

/**
 * Rebuilds a `ContextMissRecord` from a row. Optional input fields that were absent are stored
 * as SQL `NULL` and omitted from the returned record (rather than surfacing as explicit
 * `undefined` keys), so a `{ ...input, missId, resolvedByNodeId, createdAt }` roundtrip matches.
 */
function mapContextMissRow(row: SqlRow): ContextMissRecord {
  const compileEventId = optionalString(row, "compile_event_id");
  const queryText = optionalString(row, "query_text");
  const workRef = optionalString(row, "work_ref");
  const modelTier = optionalString(row, "model_tier");
  const escalationSummary = optionalString(row, "escalation_summary");

  const record: ContextMissRecord = {
    missId: requireString(row, "miss_id"),
    workspaceId: requireString(row, "workspace_id"),
    reason: requireString(row, "reason") as ContextMissReason,
    requestedScopes: parseJsonArrayColumn<string>(row, "requested_scopes_json"),
    resolvedByNodeId: optionalString(row, "resolved_by_node_id"),
    createdAt: requireString(row, "created_at"),
    ...(compileEventId === null ? {} : { compileEventId }),
    ...(queryText === null ? {} : { queryText }),
    ...(workRef === null ? {} : { workRef }),
    ...(modelTier === null ? {} : { modelTier: modelTier as ModelTier }),
    ...(escalationSummary === null ? {} : { escalationSummary }),
  };
  return record;
}

function optionalInteger(row: SqlRow, column: string): number | null {
  const value = row[column];
  if (value === null) {
    return null;
  }
  return requireInteger(row, column);
}

function parseJsonObjectColumn(row: SqlRow, column: string): Readonly<Record<string, unknown>> {
  const text = requireString(row, column);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `[wikiwiz] telemetry.sqlite corrupt: column '${column}' is not valid JSON`,
      { cause: error },
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      `[wikiwiz] telemetry.sqlite corrupt: column '${column}' is not a JSON object`,
    );
  }
  return parsed as Readonly<Record<string, unknown>>;
}

function mapProposalReviewEventRow(row: SqlRow): ProposalReviewTelemetryEvent {
  return {
    reviewId: requireString(row, "review_id"),
    proposalId: requireString(row, "proposal_id"),
    producerId: requireString(row, "producer_id"),
    producerModelTier: requireString(row, "producer_model_tier") as ProposalProducerTier,
    operation: requireString(row, "operation") as ProposalOperation,
    candidateNodeType: requireString(row, "candidate_node_type") as NodeType,
    targetNodeId: requireString(row, "target_node_id"),
    decision: requireString(row, "decision") as ProposalReviewDecision,
    reason: optionalString(row, "reason"),
    editDistanceChars: requireInteger(row, "edit_distance_chars"),
    reviewer: requireString(row, "reviewer"),
    createdAt: requireString(row, "created_at"),
  };
}

function mapMetabolismWatermarkRow(row: SqlRow): MetabolismWatermarkRecord {
  return {
    workspaceId: requireString(row, "workspace_id"),
    cadence: requireString(row, "cadence") as MetabolismCadence,
    lastWindowUntil: requireString(row, "last_window_until"),
    lastCommitSha: optionalString(row, "last_commit_sha"),
    lastSessionMtimeMs: optionalInteger(row, "last_session_mtime_ms"),
    lastRunId: requireString(row, "last_run_id"),
    updatedAt: requireString(row, "updated_at"),
  };
}

function mapMetabolismRunRow(row: SqlRow): MetabolismRunRecord {
  return {
    runId: requireString(row, "run_id"),
    workspaceId: requireString(row, "workspace_id"),
    cadence: requireString(row, "cadence") as MetabolismCadence,
    modelTier: requireString(row, "model_tier") as ModelTier,
    status: requireString(row, "status") as MetabolismRunStatus,
    windowSince: optionalString(row, "window_since"),
    windowUntil: requireString(row, "window_until"),
    sourceCommitSha: optionalString(row, "source_commit_sha"),
    sessionsScanned: requireInteger(row, "sessions_scanned"),
    commitsScanned: requireInteger(row, "commits_scanned"),
    receiptsScanned: requireInteger(row, "receipts_scanned"),
    proposalsSubmitted: requireInteger(row, "proposals_submitted"),
    proposalsCoalesced: requireInteger(row, "proposals_coalesced"),
    findingsQuarantined: requireInteger(row, "findings_quarantined"),
    summaryJson: parseJsonObjectColumn(row, "summary_json"),
    errorMessage: optionalString(row, "error_message"),
    startedAt: requireString(row, "started_at"),
    completedAt: optionalString(row, "completed_at"),
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Shared helpers                                                                                */
/* -------------------------------------------------------------------------------------------- */

/** Normalizes a caller page size to a bounded positive integer (defaults to 50). */
function normalizeListLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_LIST_LIMIT;
  }
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_LIST_LIMIT);
}

/** Validates a workspace / session identifier for the `telemetry_meta` session-watermark rows. */
function requireWatermarkId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(
      `[wikiwiz] session watermark requires a non-empty ${field} (received ${JSON.stringify(value)}).`,
    );
  }
  return value.trim();
}

/**
 * Normalizes the inclusive highest distilled DSH session `seq`.
 *
 * `serializeSessionWatermarkCursor` only rejects values below `-1`; the store is stricter on
 * writes (`WOS-73`): persisting a watermark must record real forward progress, and both writers on
 * `main` (`session-distiller.ts`) are proven to write `>= 0` because they only write when
 * `nextWatermark > afterSeq >= -1`. Reads stay tolerant so a legacy `-1` row is still readable.
 */
function normalizeWatermarkSeq(value: unknown): number {
  const seq = typeof value === "number" ? Math.trunc(value) : Number.NaN;
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new RangeError(
      `[wikiwiz] sessionWatermarkSeq must be an integer >= 0 (received ${String(value)}).`,
    );
  }
  return seq;
}

/** Reads the raw `telemetry_meta.value` for one meta key, treating a missing row as `null`. */
function readMetaValue(database: DatabaseSync, key: string): string | null {
  const row = database.prepare("SELECT value FROM telemetry_meta WHERE key = ?").get(key) as
    | { readonly value?: unknown }
    | undefined;
  return typeof row?.value === "string" ? row.value : null;
}

/** Validates a workspace / session identifier for the `telemetry_meta` coverage rows. */
function requireCoverageId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(
      `[wikiwiz] session guardrail coverage requires a non-empty ${field} (received ${JSON.stringify(value)}).`,
    );
  }
  return value.trim();
}

/**
 * Merges one additive coverage collection with what is already persisted (`WOS-81`).
 *
 * An omitted field preserves the stored value ("a partial update never clears previously recorded
 * coverage"); a supplied field is unioned with it so a tool call in one subprocess can never drop
 * coverage recorded by another. `normalizeSessionGuardrailCoverageRecord` trims, deduplicates, and
 * code-unit sorts the merged list, which is what makes repeated calls converge byte-for-byte.
 */
function mergeCoverageValues<T extends string>(
  existing: readonly T[] | undefined,
  incoming: readonly T[] | undefined,
): readonly T[] | undefined {
  if (incoming === undefined) {
    return existing;
  }
  return [...(existing ?? []), ...incoming];
}

/**
 * Reads and validates one persisted coverage row.
 *
 * A payload naming a different workspace/session than the key it was found under is treated as
 * foreign (a miss) rather than leaked to the caller, exactly like the watermark accessors.
 */
function readGuardrailCoverage(
  database: DatabaseSync,
  metaKey: string,
  workspaceId: string,
  sessionId: string,
): SessionGuardrailCoverageRecord | null {
  const record = parseSessionGuardrailCoverage(readMetaValue(database, metaKey));
  if (record === null || record.workspaceId !== workspaceId || record.sessionId !== sessionId) {
    return null;
  }
  return record;
}

/** Validates a workspace / session identifier for the `telemetry_meta` capture-checkpoint rows. */
function requireCheckpointId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(
      `[wikiwiz] session capture checkpoint requires a non-empty ${field} (received ${JSON.stringify(value)}).`,
    );
  }
  return value.trim();
}

function parseSweepJournalRecord(
  rawJson: string | null,
  expectedWorkspaceId: string,
): SweepJournalRecord | null {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as {
      readonly workspaceId?: unknown;
      readonly entries?: unknown;
      readonly updatedAt?: unknown;
    };
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const workspaceId = typeof parsed.workspaceId === "string" ? parsed.workspaceId.trim() : "";
    if (workspaceId !== expectedWorkspaceId || !Array.isArray(parsed.entries)) {
      return null;
    }
    const entries = parsed.entries
      .filter((entry): entry is SweepJournalEntry => typeof entry === "object" && entry !== null)
      .slice(-SWEEP_JOURNAL_MAX_ENTRIES);
    const updatedAt =
      typeof parsed.updatedAt === "string" && parsed.updatedAt.trim().length > 0
        ? parsed.updatedAt.trim()
        : new Date(0).toISOString();
    return { workspaceId, entries, updatedAt };
  } catch {
    return null;
  }
}

function parseAmbientSignalRecord(
  rawJson: string | null,
  expectedTopicKey: string,
): AmbientSignalRecord | null {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as {
      readonly topicKey?: unknown;
      readonly count?: unknown;
      readonly evidenceRefs?: unknown;
      readonly firstSeenAt?: unknown;
      readonly lastSeenAt?: unknown;
      readonly promotedAt?: unknown;
    };
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const topicKey = typeof parsed.topicKey === "string" ? parsed.topicKey.trim() : "";
    const count =
      typeof parsed.count === "number" && Number.isFinite(parsed.count)
        ? Math.max(0, Math.trunc(parsed.count))
        : -1;
    if (topicKey !== expectedTopicKey || count < 0) {
      return null;
    }
    const evidenceRefs = Array.isArray(parsed.evidenceRefs)
      ? parsed.evidenceRefs.filter((ref): ref is string => typeof ref === "string" && ref.trim().length > 0)
      : [];
    const firstSeenAt =
      typeof parsed.firstSeenAt === "string" && parsed.firstSeenAt.trim().length > 0
        ? parsed.firstSeenAt.trim()
        : new Date(0).toISOString();
    const lastSeenAt =
      typeof parsed.lastSeenAt === "string" && parsed.lastSeenAt.trim().length > 0
        ? parsed.lastSeenAt.trim()
        : firstSeenAt;
    const promotedAt =
      typeof parsed.promotedAt === "string" && parsed.promotedAt.trim().length > 0
        ? parsed.promotedAt.trim()
        : null;
    return { topicKey, count, evidenceRefs, firstSeenAt, lastSeenAt, promotedAt };
  } catch {
    return null;
  }
}

function parseSweepLeaseRecord(rawJson: string | null): SweepLeaseRecord | null {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as {
      readonly runId?: unknown;
      readonly ownerId?: unknown;
      readonly acquiredAt?: unknown;
      readonly expiresAt?: unknown;
    };
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const runId = typeof parsed.runId === "string" ? parsed.runId.trim() : "";
    const ownerId = typeof parsed.ownerId === "string" ? parsed.ownerId.trim() : "";
    const acquiredAt = typeof parsed.acquiredAt === "string" ? parsed.acquiredAt.trim() : "";
    const expiresAt = typeof parsed.expiresAt === "string" ? parsed.expiresAt.trim() : "";
    if (!runId || !ownerId || !acquiredAt || !expiresAt || Number.isNaN(Date.parse(expiresAt))) {
      return null;
    }
    return { runId, ownerId, acquiredAt, expiresAt };
  } catch {
    return null;
  }
}

/** Closes a raw connection, tolerating a connection the caller already closed. */
function closeDatabase(database: DatabaseSync): void {
  try {
    database.close();
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    if (code === "ERR_INVALID_STATE") {
      return;
    }
    throw error;
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Store implementation                                                                          */
/* -------------------------------------------------------------------------------------------- */

class SqliteTelemetryStore implements TelemetryStore {
  readonly #database: DatabaseSync;
  readonly #closeConnection: () => void;
  #closed = false;

  constructor(database: DatabaseSync, closeConnection: () => void) {
    this.#database = database;
    this.#closeConnection = closeConnection;
  }

  get database(): DatabaseSync {
    return this.#database;
  }

  recordCompileEvent(event: CompileEventInput): CompileTelemetryEvent {
    const eventId = event.eventId ?? randomUUID();
    const createdAt = event.createdAt ?? new Date().toISOString();

    return withTransaction(this.#database, () => {
      this.#database
        .prepare(
          `INSERT INTO compile_events (
             event_id, workspace_id, caller_id, work_ref, audience_posture, source_ref, commit_sha,
             requested_scopes_json, query_text, token_budget, tokens_used, included_node_ids_json,
             tombstone_count, governing_hit_count, duration_ms, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          event.workspaceId,
          event.callerId ?? null,
          event.workRef ?? null,
          event.audiencePosture,
          event.sourceRef,
          event.commitSha ?? null,
          JSON.stringify(event.requestedScopes),
          event.queryText ?? null,
          event.tokenBudget,
          event.tokensUsed,
          JSON.stringify(event.includedNodeIds),
          event.tombstoneCount,
          event.governingHitCount,
          event.durationMs,
          createdAt,
        );

      const row = this.#database
        .prepare("SELECT * FROM compile_events WHERE event_id = ?")
        .get(eventId);
      return mapCompileEventRow(asRow(row, `compile event '${eventId}'`));
    });
  }

  recordContextMiss(input: ContextMissInput): ContextMissRecord {
    const missId = randomUUID();
    const createdAt = new Date().toISOString();

    return withTransaction(this.#database, () => {
      this.#database
        .prepare(
          `INSERT INTO context_misses (
             miss_id, compile_event_id, workspace_id, reason, requested_scopes_json, query_text,
             work_ref, model_tier, escalation_summary, resolved_by_node_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .run(
          missId,
          input.compileEventId ?? null,
          input.workspaceId,
          input.reason,
          JSON.stringify(input.requestedScopes),
          input.queryText ?? null,
          input.workRef ?? null,
          input.modelTier ?? null,
          input.escalationSummary ?? null,
          createdAt,
        );

      const row = this.#database
        .prepare("SELECT * FROM context_misses WHERE miss_id = ?")
        .get(missId);
      return mapContextMissRow(asRow(row, `context miss '${missId}'`));
    });
  }

  resolveContextMiss(missId: string, resolvedByNodeId: string): void {
    const result = this.#database
      .prepare("UPDATE context_misses SET resolved_by_node_id = ? WHERE miss_id = ?")
      .run(resolvedByNodeId, missId);

    if (Number(result.changes) === 0) {
      throw new Error(
        `[wikiwiz] cannot resolve unknown context miss '${missId}': ` +
          "no matching row in .wikiwiz/telemetry.sqlite",
      );
    }
  }

  listUnresolvedContextMisses(limit?: number): readonly ContextMissRecord[] {
    const rows = this.#database
      .prepare(
        `SELECT * FROM context_misses
         WHERE resolved_by_node_id IS NULL
         ORDER BY created_at DESC, miss_id ASC
         LIMIT ?`,
      )
      .all(normalizeListLimit(limit));
    return rows.map((row) => mapContextMissRow(asRow(row, "unresolved context miss")));
  }

  recordProposalReviewEvent(event: ProposalReviewEventInput): ProposalReviewTelemetryEvent {
    const reviewId = event.reviewId ?? randomUUID();
    const createdAt = event.createdAt ?? new Date().toISOString();

    return withTransaction(this.#database, () => {
      this.#database
        .prepare(
          `INSERT INTO proposal_review_events (
             review_id, proposal_id, producer_id, producer_model_tier, operation,
             candidate_node_type, target_node_id, decision, reason, edit_distance_chars,
             reviewer, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          reviewId,
          event.proposalId,
          event.producerId,
          event.producerModelTier,
          event.operation,
          event.candidateNodeType,
          event.targetNodeId,
          event.decision,
          event.reason ?? null,
          event.editDistanceChars,
          event.reviewer,
          createdAt,
        );

      const row = this.#database
        .prepare("SELECT * FROM proposal_review_events WHERE review_id = ?")
        .get(reviewId);
      return mapProposalReviewEventRow(asRow(row, `proposal review event '${reviewId}'`));
    });
  }

  updateLatestRejectionReason(input: {
    readonly proposalId: string;
    readonly reason: string;
    readonly reviewer: string;
  }): ProposalReviewTelemetryEvent | null {
    const trimmedReason = input.reason.trim();
    return withTransaction(this.#database, () => {
      const existing = this.#database
        .prepare(
          `SELECT review_id FROM proposal_review_events
           WHERE proposal_id = ? AND decision = 'reject'
           ORDER BY created_at DESC, review_id DESC
           LIMIT 1`,
        )
        .get(input.proposalId) as { readonly review_id?: unknown } | undefined;
      if (existing === undefined || typeof existing.review_id !== "string") {
        return null;
      }
      const reviewId = existing.review_id;
      this.#database
        .prepare(
          `UPDATE proposal_review_events
              SET reason = ?,
                  reviewer = ?
            WHERE review_id = ?`,
        )
        .run(trimmedReason, input.reviewer, reviewId);
      const updated = this.#database
        .prepare("SELECT * FROM proposal_review_events WHERE review_id = ?")
        .get(reviewId);
      return mapProposalReviewEventRow(asRow(updated, `proposal review event '${reviewId}'`));
    });
  }

  listProposalReviewEvents(limit?: number): readonly ProposalReviewTelemetryEvent[] {
    const rows = this.#database
      .prepare(
        `SELECT * FROM proposal_review_events
         ORDER BY created_at DESC, review_id ASC
         LIMIT ?`,
      )
      .all(normalizeListLimit(limit));
    return rows.map((row) =>
      mapProposalReviewEventRow(asRow(row, "proposal review event")),
    );
  }

  listProposalReviewEventsSince(
    sinceIso: string,
    limit?: number,
  ): readonly ProposalReviewTelemetryEvent[] {
    const rows = this.#database
      .prepare(
        `SELECT * FROM proposal_review_events
         WHERE created_at > ?
         ORDER BY created_at DESC, review_id ASC
         LIMIT ?`,
      )
      .all(sinceIso, normalizeListLimit(limit));
    return rows.map((row) =>
      mapProposalReviewEventRow(asRow(row, "proposal review event")),
    );
  }

  getMetabolismWatermark(
    workspaceId: string,
    cadence: MetabolismCadence,
  ): MetabolismWatermarkRecord | null {
    const row = this.#database
      .prepare(
        `SELECT * FROM metabolism_watermarks
         WHERE workspace_id = ? AND cadence = ?`,
      )
      .get(workspaceId, cadence);
    if (row === undefined || row === null) {
      return null;
    }
    return mapMetabolismWatermarkRow(asRow(row, `metabolism watermark '${workspaceId}/${cadence}'`));
  }

  upsertMetabolismWatermark(input: MetabolismWatermarkInput): MetabolismWatermarkRecord {
    const updatedAt = input.updatedAt ?? new Date().toISOString();
    const lastSessionMtimeMs =
      input.lastSessionMtimeMs === undefined || input.lastSessionMtimeMs === null
        ? null
        : Math.trunc(input.lastSessionMtimeMs);

    return withTransaction(this.#database, () => {
      this.#database
        .prepare(
          `INSERT INTO metabolism_watermarks (
             workspace_id, cadence, last_window_until, last_commit_sha,
             last_session_mtime_ms, last_run_id, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (workspace_id, cadence) DO UPDATE SET
             last_window_until = excluded.last_window_until,
             last_commit_sha = excluded.last_commit_sha,
             last_session_mtime_ms = excluded.last_session_mtime_ms,
             last_run_id = excluded.last_run_id,
             updated_at = excluded.updated_at`,
        )
        .run(
          input.workspaceId,
          input.cadence,
          input.lastWindowUntil,
          input.lastCommitSha ?? null,
          lastSessionMtimeMs,
          input.lastRunId,
          updatedAt,
        );

      const row = this.#database
        .prepare(
          `SELECT * FROM metabolism_watermarks
           WHERE workspace_id = ? AND cadence = ?`,
        )
        .get(input.workspaceId, input.cadence);
      return mapMetabolismWatermarkRow(
        asRow(row, `metabolism watermark '${input.workspaceId}/${input.cadence}'`),
      );
    });
  }

  recordMetabolismRun(input: MetabolismRunInput): MetabolismRunRecord {
    const runId = input.runId ?? randomUUID();
    const startedAt = input.startedAt ?? new Date().toISOString();
    const completedAt =
      input.completedAt !== undefined
        ? input.completedAt
        : input.status === "running"
          ? null
          : startedAt;

    return withTransaction(this.#database, () => {
      this.#database
        .prepare(
          `INSERT INTO metabolism_runs (
             run_id, workspace_id, cadence, model_tier, status,
             window_since, window_until, source_commit_sha,
             sessions_scanned, commits_scanned, receipts_scanned,
             proposals_submitted, proposals_coalesced, findings_quarantined,
             summary_json, error_message, started_at, completed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (run_id) DO UPDATE SET
             status = excluded.status,
             source_commit_sha = excluded.source_commit_sha,
             sessions_scanned = excluded.sessions_scanned,
             commits_scanned = excluded.commits_scanned,
             receipts_scanned = excluded.receipts_scanned,
             proposals_submitted = excluded.proposals_submitted,
             proposals_coalesced = excluded.proposals_coalesced,
             findings_quarantined = excluded.findings_quarantined,
             summary_json = excluded.summary_json,
             error_message = excluded.error_message,
             completed_at = excluded.completed_at`,
        )
        .run(
          runId,
          input.workspaceId,
          input.cadence,
          input.modelTier,
          input.status,
          input.windowSince ?? null,
          input.windowUntil,
          input.sourceCommitSha ?? null,
          input.sessionsScanned ?? 0,
          input.commitsScanned ?? 0,
          input.receiptsScanned ?? 0,
          input.proposalsSubmitted ?? 0,
          input.proposalsCoalesced ?? 0,
          input.findingsQuarantined ?? 0,
          JSON.stringify(input.summaryJson ?? {}),
          input.errorMessage ?? null,
          startedAt,
          completedAt,
        );

      const row = this.#database
        .prepare("SELECT * FROM metabolism_runs WHERE run_id = ?")
        .get(runId);
      return mapMetabolismRunRow(asRow(row, `metabolism run '${runId}'`));
    });
  }

  listMetabolismRuns(options?: {
    readonly workspaceId?: string;
    readonly cadence?: MetabolismCadence;
    readonly limit?: number;
  }): readonly MetabolismRunRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.workspaceId !== undefined) {
      clauses.push("workspace_id = ?");
      params.push(options.workspaceId);
    }
    if (options?.cadence !== undefined) {
      clauses.push("cadence = ?");
      params.push(options.cadence);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    params.push(normalizeListLimit(options?.limit));

    const rows = this.#database
      .prepare(
        `SELECT * FROM metabolism_runs
         ${whereClause}
         ORDER BY started_at DESC, run_id ASC
         LIMIT ?`,
      )
      .all(...params);
    return rows.map((row) => mapMetabolismRunRow(asRow(row, "metabolism run")));
  }

  /* ------------------------------------------------------------------------------------------ */
  /* Per-session distillation watermarks (`D007`, `WOS-46`, `WOS-73`)                            */
  /*                                                                                            */
  /* Rows live in `telemetry_meta` under the locked `session_watermark:<ws>:<sid>` key format,   */
  /* serialized by the locked `@wikiwiz/core` helpers. No DDL: these are the first-class         */
  /* replacements for the raw-SQL fallback in `packages/dsh-plugin/src/host/session-distiller.ts`,*/
  /* and the row encoding is byte-identical, so both directions of compatibility hold.           */
  /* ------------------------------------------------------------------------------------------ */

  getSessionWatermark(workspaceId: string, sessionId: string): SessionWatermarkCursor | null {
    const ws = requireWatermarkId(workspaceId, "workspaceId");
    const sid = requireWatermarkId(sessionId, "sessionId");
    const cursor = parseSessionWatermarkCursor(
      readMetaValue(this.#database, formatSessionWatermarkMetaKey(ws, sid)),
    );
    // A payload that names a different workspace/session is foreign: report a miss, never a leak.
    if (cursor === null || cursor.workspaceId !== ws || cursor.sessionId !== sid) {
      return null;
    }
    return cursor;
  }

  upsertSessionWatermark(input: SessionWatermarkCursorInput): SessionWatermarkCursor {
    const ws = requireWatermarkId(input.workspaceId, "workspaceId");
    const sid = requireWatermarkId(input.sessionId, "sessionId");
    const seq = normalizeWatermarkSeq(input.sessionWatermarkSeq);
    const metaKey = formatSessionWatermarkMetaKey(ws, sid);
    const updatedAt =
      typeof input.updatedAt === "string" && input.updatedAt.trim().length > 0
        ? input.updatedAt.trim()
        : undefined;
    const serialized = serializeSessionWatermarkCursor({
      workspaceId: ws,
      sessionId: sid,
      sessionWatermarkSeq: seq,
      ...(updatedAt === undefined ? {} : { updatedAt }),
    });

    return withTransaction(this.#database, () => {
      this.#database
        .prepare(
          `INSERT INTO telemetry_meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(metaKey, serialized);

      const stored = parseSessionWatermarkCursor(readMetaValue(this.#database, metaKey));
      if (stored === null) {
        throw new Error(`[wikiwiz] failed to persist session watermark '${metaKey}'.`);
      }
      return stored;
    });
  }

  listSessionWatermarks(workspaceId: string): readonly SessionWatermarkCursor[] {
    const ws = requireWatermarkId(workspaceId, "workspaceId");
    // `:` (0x3A) sorts immediately before `;` (0x3B), so `[prefix, upperBound)` is exactly the
    // key range carrying this prefix. A range beats `LIKE`, whose `%` / `_` wildcards would be
    // live inside a caller-supplied workspace id.
    const prefix = `${SESSION_WATERMARK_META_KEY_PREFIX}${ws}:`;
    const upperBound = `${SESSION_WATERMARK_META_KEY_PREFIX}${ws};`;
    const rows = this.#database
      .prepare("SELECT key, value FROM telemetry_meta WHERE key >= ? AND key < ?")
      .all(prefix, upperBound) as readonly { readonly key?: unknown; readonly value?: unknown }[];

    const byWorkspace = new Map<string, SessionWatermarkCursor>();
    for (const row of rows) {
      const key = typeof row.key === "string" ? row.key : null;
      if (key === null || !key.startsWith(prefix)) {
        continue;
      }
      const cursor = parseSessionWatermarkCursor(
        typeof row.value === "string" ? row.value : null,
      );
      // Skip malformed JSON, foreign payloads, and keys that do not match their own canonical
      // form (e.g. a workspace id containing `:`, or untrimmed ids) instead of surfacing them.
      if (
        cursor === null ||
        cursor.workspaceId !== ws ||
        key !== formatSessionWatermarkMetaKey(cursor.workspaceId, cursor.sessionId)
      ) {
        continue;
      }
      byWorkspace.set(cursor.sessionId, cursor);
    }

    return [...byWorkspace.values()].sort((left, right) =>
      left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0,
    );
  }

  /* ------------------------------------------------------------------------------------------ */
  /* First-class `SessionGuardrailLedger` coverage (`D012`, `WOS-78` / `WOS-81`)                 */
  /*                                                                                            */
  /* Rows live in `telemetry_meta` under the locked `guardrail_coverage:<ws>:<sid>` key format    */
  /* with zero DDL change, so coverage recorded by `wikiwiz_check` / `node_read` survives DSH     */
  /* restarts and Sprint 10 subprocess `PreToolUse` hooks (Claude Code / Codex / Cursor).         */
  /* ------------------------------------------------------------------------------------------ */

  getSessionGuardrailCoverage(
    workspaceId: string,
    sessionId: string,
  ): SessionGuardrailCoverageRecord | null {
    const ws = requireCoverageId(workspaceId, "workspaceId");
    const sid = requireCoverageId(sessionId, "sessionId");
    return readGuardrailCoverage(
      this.#database,
      formatSessionGuardrailCoverageMetaKey(ws, sid),
      ws,
      sid,
    );
  }

  upsertSessionGuardrailCoverage(
    input: SessionGuardrailCoverageInput,
  ): SessionGuardrailCoverageRecord {
    const ws = requireCoverageId(input.workspaceId, "workspaceId");
    const sid = requireCoverageId(input.sessionId, "sessionId");
    const metaKey = formatSessionGuardrailCoverageMetaKey(ws, sid);
    const updatedAt =
      typeof input.updatedAt === "string" && input.updatedAt.trim().length > 0
        ? input.updatedAt.trim()
        : undefined;

    // Read-merge-write inside one `BEGIN IMMEDIATE` transaction: two hooks racing on the same
    // session must not clobber each other, and additive coverage must accumulate monotonically.
    return withTransaction(this.#database, () => {
      const existing = readGuardrailCoverage(this.#database, metaKey, ws, sid);
      // `pendingEditPaths` is the one *shrinking* collection: an explicit list replaces the stored
      // one so a successful post-edit `wikiwiz_check` can clear the paths it just verified.
      const pendingEditPaths =
        input.pendingEditPaths === undefined
          ? existing?.pendingEditPaths
          : input.pendingEditPaths;
      const postEditClean =
        typeof input.postEditClean === "boolean"
          ? input.postEditClean
          : input.pendingEditPaths === undefined
            ? (existing?.postEditClean ?? true)
            : (pendingEditPaths?.length ?? 0) === 0;
      const inspectedNodeIds = mergeCoverageValues(
        existing?.inspectedNodeIds,
        input.inspectedNodeIds,
      );

      const serialized = serializeSessionGuardrailCoverage({
        workspaceId: ws,
        sessionId: sid,
        coveredPaths: mergeCoverageValues(existing?.coveredPaths, input.coveredPaths),
        coveredScopes: mergeCoverageValues(existing?.coveredScopes, input.coveredScopes),
        postEditClean,
        // Once the Two-Horizon rule (`D009`) has been read it stays read for the whole session.
        horizonRuleRead: input.horizonRuleRead === true || existing?.horizonRuleRead === true,
        ...(inspectedNodeIds === undefined ? {} : { inspectedNodeIds }),
        ...(pendingEditPaths === undefined ? {} : { pendingEditPaths }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
      });

      this.#database
        .prepare(
          `INSERT INTO telemetry_meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(metaKey, serialized);

      const stored = readGuardrailCoverage(this.#database, metaKey, ws, sid);
      if (stored === null) {
        throw new Error(`[wikiwiz] failed to persist session guardrail coverage '${metaKey}'.`);
      }
      return stored;
    });
  }

  listSessionGuardrailCoverages(
    workspaceId: string,
  ): readonly SessionGuardrailCoverageRecord[] {
    const ws = requireCoverageId(workspaceId, "workspaceId");
    // `:` (0x3A) sorts immediately before `;` (0x3B), so `[prefix, upperBound)` is exactly the
    // key range carrying this prefix (same reasoning as `listSessionWatermarks`).
    const prefix = `${SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX}${ws}:`;
    const upperBound = `${SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX}${ws};`;
    const rows = this.#database
      .prepare("SELECT key, value FROM telemetry_meta WHERE key >= ? AND key < ?")
      .all(prefix, upperBound) as readonly { readonly key?: unknown; readonly value?: unknown }[];

    const bySession = new Map<string, SessionGuardrailCoverageRecord>();
    for (const row of rows) {
      const key = typeof row.key === "string" ? row.key : null;
      if (key === null || !key.startsWith(prefix)) {
        continue;
      }
      const record = parseSessionGuardrailCoverage(
        typeof row.value === "string" ? row.value : null,
      );
      // Skip malformed JSON, foreign payloads, and keys that do not match their own canonical form.
      if (
        record === null ||
        record.workspaceId !== ws ||
        key !== formatSessionGuardrailCoverageMetaKey(record.workspaceId, record.sessionId)
      ) {
        continue;
      }
      bySession.set(record.sessionId, record);
    }

    return [...bySession.values()].sort((left, right) =>
      left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0,
    );
  }

  /* ------------------------------------------------------------------------------------------ */
  /* SQLite `SessionCaptureCheckpoint` ledger (`D015`, `WOS-99`)                                 */
  /*                                                                                            */
  /* Rows live in `telemetry_meta` under the locked `capture_checkpoint:<ws>:<sid>` key format,  */
  /* serialized by the locked `@wikiwiz/core` helpers. Subprocess PostToolUse/Stop hooks exit     */
  /* after each invocation, so edited paths, landed commits, captured/proposed node ids, and     */
  /* anti-nag counters must survive as merged (never wiped) state.                               */
  /* ------------------------------------------------------------------------------------------ */

  getSessionCaptureCheckpoint(
    workspaceId: string,
    sessionId: string,
  ): SessionCaptureCheckpointRecord | null {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const sid = requireCheckpointId(sessionId, "sessionId");
    const record = parseSessionCaptureCheckpoint(
      readMetaValue(this.#database, formatSessionCaptureCheckpointMetaKey(ws, sid)),
    );
    // A payload naming a different workspace/session is foreign: report a miss, never a leak.
    if (record === null || record.workspaceId !== ws || record.sessionId !== sid) {
      return null;
    }
    return record;
  }

  upsertSessionCaptureCheckpoint(
    input: SessionCaptureCheckpointInput,
  ): SessionCaptureCheckpointRecord {
    const ws = requireCheckpointId(input.workspaceId, "workspaceId");
    const sid = requireCheckpointId(input.sessionId, "sessionId");
    const metaKey = formatSessionCaptureCheckpointMetaKey(ws, sid);

    return withTransaction(this.#database, () => {
      const existing = parseSessionCaptureCheckpoint(readMetaValue(this.#database, metaKey));
      const sameIdentity =
        existing !== null && existing.workspaceId === ws && existing.sessionId === sid
          ? existing
          : null;
      // Additive merge: omitted fields preserve stored state, supplied arrays union with it, so a
      // later hook invocation can never drop edits/commits captured by an earlier one.
      const merged = normalizeSessionCaptureCheckpointRecord({
        workspaceId: ws,
        sessionId: sid,
        editedPaths: [...(sameIdentity?.editedPaths ?? []), ...(input.editedPaths ?? [])],
        committedShas: [...(sameIdentity?.committedShas ?? []), ...(input.committedShas ?? [])],
        capturedNodeIds: [
          ...(sameIdentity?.capturedNodeIds ?? []),
          ...(input.capturedNodeIds ?? []),
        ],
        proposedNodeIds: [
          ...(sameIdentity?.proposedNodeIds ?? []),
          ...(input.proposedNodeIds ?? []),
        ],
        lastCheckedHeadSha:
          input.lastCheckedHeadSha !== undefined
            ? input.lastCheckedHeadSha
            : (sameIdentity?.lastCheckedHeadSha ?? null),
        lastCheckedDiffDigest:
          input.lastCheckedDiffDigest !== undefined
            ? input.lastCheckedDiffDigest
            : (sameIdentity?.lastCheckedDiffDigest ?? null),
        lastCheckedTranscriptSeq:
          input.lastCheckedTranscriptSeq !== undefined
            ? input.lastCheckedTranscriptSeq
            : (sameIdentity?.lastCheckedTranscriptSeq ?? null),
        lastStopPromptedAt:
          input.lastStopPromptedAt !== undefined
            ? input.lastStopPromptedAt
            : (sameIdentity?.lastStopPromptedAt ?? null),
        stopPromptCount: input.stopPromptCount ?? sameIdentity?.stopPromptCount ?? 0,
        ...(input.updatedAt === undefined ? {} : { updatedAt: input.updatedAt }),
      });
      this.#database
        .prepare(
          `INSERT INTO telemetry_meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(metaKey, serializeSessionCaptureCheckpoint(merged));

      const stored = parseSessionCaptureCheckpoint(readMetaValue(this.#database, metaKey));
      if (stored === null) {
        throw new Error(`[wikiwiz] failed to persist session capture checkpoint '${metaKey}'.`);
      }
      return stored;
    });
  }

  listSessionCaptureCheckpoints(
    workspaceId: string,
  ): readonly SessionCaptureCheckpointRecord[] {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    // `:` (0x3A) sorts immediately before `;` (0x3B), so `[prefix, upperBound)` is exactly the
    // key range carrying this prefix (same reasoning as `listSessionWatermarks`).
    const prefix = `${SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX}${ws}:`;
    const upperBound = `${SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX}${ws};`;
    const rows = this.#database
      .prepare("SELECT key, value FROM telemetry_meta WHERE key >= ? AND key < ?")
      .all(prefix, upperBound) as readonly { readonly key?: unknown; readonly value?: unknown }[];

    const bySession = new Map<string, SessionCaptureCheckpointRecord>();
    for (const row of rows) {
      const key = typeof row.key === "string" ? row.key : null;
      if (key === null || !key.startsWith(prefix)) {
        continue;
      }
      const record = parseSessionCaptureCheckpoint(
        typeof row.value === "string" ? row.value : null,
      );
      // Skip malformed JSON, foreign payloads, and non-canonical keys.
      if (
        record === null ||
        record.workspaceId !== ws ||
        key !== formatSessionCaptureCheckpointMetaKey(record.workspaceId, record.sessionId)
      ) {
        continue;
      }
      bySession.set(record.sessionId, record);
    }

    return [...bySession.values()].sort((left, right) =>
      left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0,
    );
  }

  /* ------------------------------------------------------------------------------------------ */
  /* Sprint 19 Sweep Journal, Ambient Signal Accumulator & Cooperative Lease (`WOS-206`)        */
  /* ------------------------------------------------------------------------------------------ */

  getSweepJournal(workspaceId: string): SweepJournalRecord | null {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const metaKey = formatSweepJournalMetaKey(ws);
    return parseSweepJournalRecord(readMetaValue(this.#database, metaKey), ws);
  }

  appendSweepJournalEntry(workspaceId: string, entry: SweepJournalEntry): SweepJournalRecord {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const metaKey = formatSweepJournalMetaKey(ws);

    return withTransaction(this.#database, () => {
      const existing = parseSweepJournalRecord(readMetaValue(this.#database, metaKey), ws);
      const nextEntries = [...(existing?.entries ?? []), entry].slice(-SWEEP_JOURNAL_MAX_ENTRIES);
      const record: SweepJournalRecord = {
        workspaceId: ws,
        entries: nextEntries,
        updatedAt: entry.finishedAt || new Date().toISOString(),
      };
      this.#database
        .prepare(
          `INSERT INTO telemetry_meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(metaKey, JSON.stringify(record));
      return record;
    });
  }

  getAmbientSignal(workspaceId: string, topicKey: string): AmbientSignalRecord | null {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const topic = requireCheckpointId(topicKey, "topicKey");
    const metaKey = formatAmbientSignalMetaKey(ws, topic);
    return parseAmbientSignalRecord(readMetaValue(this.#database, metaKey), topic);
  }

  recordAmbientSignal(workspaceId: string, input: AmbientSignalInput): AmbientSignalRecord {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const topic = requireCheckpointId(input.topicKey, "topicKey");
    const metaKey = formatAmbientSignalMetaKey(ws, topic);
    const observedAt =
      typeof input.observedAt === "string" && input.observedAt.trim().length > 0
        ? input.observedAt.trim()
        : new Date().toISOString();
    const incomingRefs = [
      ...(typeof input.evidenceRef === "string" && input.evidenceRef.trim().length > 0
        ? [input.evidenceRef.trim()]
        : []),
      ...(input.evidenceRefs ?? [])
        .map((ref) => ref.trim())
        .filter((ref) => ref.length > 0),
    ];

    return withTransaction(this.#database, () => {
      const existing = parseAmbientSignalRecord(readMetaValue(this.#database, metaKey), topic);
      const mergedRefs = [...new Set([...(existing?.evidenceRefs ?? []), ...incomingRefs])];
      const nextCount = (existing?.count ?? 0) + 1;
      const record: AmbientSignalRecord = {
        topicKey: topic,
        count: nextCount,
        evidenceRefs: mergedRefs,
        firstSeenAt: existing?.firstSeenAt ?? observedAt,
        lastSeenAt: observedAt,
        promotedAt: existing?.promotedAt ?? null,
      };
      this.#database
        .prepare(
          `INSERT INTO telemetry_meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(metaKey, JSON.stringify(record));
      return record;
    });
  }

  promoteAmbientSignal(
    workspaceId: string,
    topicKey: string,
    promotedAt?: string,
  ): AmbientSignalRecord | null {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const topic = requireCheckpointId(topicKey, "topicKey");
    const metaKey = formatAmbientSignalMetaKey(ws, topic);
    const timestamp =
      typeof promotedAt === "string" && promotedAt.trim().length > 0
        ? promotedAt.trim()
        : new Date().toISOString();

    return withTransaction(this.#database, () => {
      const existing = parseAmbientSignalRecord(readMetaValue(this.#database, metaKey), topic);
      if (existing === null) {
        return null;
      }
      if (existing.promotedAt !== null) {
        return existing;
      }
      if (existing.count < AMBIENT_SIGNAL_PROMOTION_THRESHOLD) {
        return existing;
      }
      const updated: AmbientSignalRecord = {
        ...existing,
        promotedAt: timestamp,
      };
      this.#database
        .prepare(
          `INSERT INTO telemetry_meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(metaKey, JSON.stringify(updated));
      return updated;
    });
  }

  listAmbientSignals(workspaceId: string): readonly AmbientSignalRecord[] {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const prefix = `${AMBIENT_SIGNAL_META_KEY_PREFIX}${ws}:`;
    const upperBound = `${AMBIENT_SIGNAL_META_KEY_PREFIX}${ws};`;
    const rows = this.#database
      .prepare("SELECT key, value FROM telemetry_meta WHERE key >= ? AND key < ?")
      .all(prefix, upperBound) as readonly { readonly key?: unknown; readonly value?: unknown }[];

    const signals: AmbientSignalRecord[] = [];
    for (const row of rows) {
      const key = typeof row.key === "string" ? row.key : null;
      if (key === null || !key.startsWith(prefix)) {
        continue;
      }
      const topic = key.slice(prefix.length);
      const record = parseAmbientSignalRecord(
        typeof row.value === "string" ? row.value : null,
        topic,
      );
      if (record !== null) {
        signals.push(record);
      }
    }
    return signals.sort((left, right) =>
      left.topicKey < right.topicKey ? -1 : left.topicKey > right.topicKey ? 1 : 0,
    );
  }

  getSweepLease(workspaceId: string): SweepLeaseRecord | null {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const metaKey = formatSweepLeaseMetaKey(ws);
    return parseSweepLeaseRecord(readMetaValue(this.#database, metaKey));
  }

  acquireSweepLease(
    workspaceId: string,
    ownerId: string,
    ttlMs: number = SWEEP_LEASE_DEFAULT_TTL_MS,
    options?: { readonly runId?: string; readonly nowMs?: number },
  ): AcquireSweepLeaseResult {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const owner = requireCheckpointId(ownerId, "ownerId");
    const metaKey = formatSweepLeaseMetaKey(ws);
    const effectiveTtlMs =
      typeof ttlMs === "number" && Number.isFinite(ttlMs) && ttlMs > 0
        ? Math.trunc(ttlMs)
        : SWEEP_LEASE_DEFAULT_TTL_MS;
    const nowMs =
      typeof options?.nowMs === "number" && Number.isFinite(options.nowMs)
        ? Math.trunc(options.nowMs)
        : Date.now();

    return withTransaction(this.#database, () => {
      const existing = parseSweepLeaseRecord(readMetaValue(this.#database, metaKey));
      if (existing !== null) {
        const expiresAtMs = Date.parse(existing.expiresAt);
        if (expiresAtMs > nowMs && existing.ownerId !== owner) {
          return { acquired: false, activeLease: existing };
        }
      }
      const lease: SweepLeaseRecord = {
        runId:
          typeof options?.runId === "string" && options.runId.trim().length > 0
            ? options.runId.trim()
            : randomUUID(),
        ownerId: owner,
        acquiredAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + effectiveTtlMs).toISOString(),
      };
      this.#database
        .prepare(
          `INSERT INTO telemetry_meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(metaKey, JSON.stringify(lease));
      return { acquired: true, lease };
    });
  }

  releaseSweepLease(workspaceId: string, ownerId: string): boolean {
    const ws = requireCheckpointId(workspaceId, "workspaceId");
    const owner = requireCheckpointId(ownerId, "ownerId");
    const metaKey = formatSweepLeaseMetaKey(ws);

    return withTransaction(this.#database, () => {
      const existing = parseSweepLeaseRecord(readMetaValue(this.#database, metaKey));
      if (existing === null || existing.ownerId !== owner) {
        return false;
      }
      this.#database.prepare("DELETE FROM telemetry_meta WHERE key = ?").run(metaKey);
      return true;
    });
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#closeConnection();
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Factories                                                                                     */
/* -------------------------------------------------------------------------------------------- */

/**
 * Wraps an already-bootstrapped telemetry `DatabaseSync` connection.
 *
 * The store takes ownership of the connection: `close()` releases it (idempotently).
 */
export function createTelemetryStore(database: DatabaseSync): TelemetryStore {
  return new SqliteTelemetryStore(database, () => closeDatabase(database));
}

/** Opens (and bootstraps) a file-backed `.wikiwiz/telemetry.sqlite` store. */
export function openTelemetryStore(filePath: string): TelemetryStore {
  const handle = openTelemetrySidecar(filePath);
  return new SqliteTelemetryStore(handle.database, () => handle.close());
}

/** Opens a disposable `:memory:` telemetry store with a fresh v1 schema. */
export function openTelemetryStoreInMemory(): TelemetryStore {
  const handle = openSidecarInMemory("telemetry.sqlite");
  return new SqliteTelemetryStore(handle.database, () => handle.close());
}
