/**
 * Three-Speed Knowledge Metabolism & Meta-Learning Contracts — `WOS-16` (`Cut 3`).
 *
 * Derived from:
 * - `wiki/specs/spec-context-compiler-and-metabolism.md` §2
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md` §2–§3
 * - `wiki/landmines/landmine-dsh-session-jsonl-concatenated-zstd-frames.md`
 * - `wiki/playbooks/playbook-session-and-receipt-harvesting.md`
 */

import type {
  CompletedWorkReceipt,
  EscalationThreadReceipt,
  FullExecutionAdapterContract,
  QuarantinedFindingReceipt,
  ResolvedExecutionWorkRef,
} from "./execution.js";
import type { ModelTier, NodeType, ScopeSelector, WikiNode } from "./ontology.js";
import { parseScopeSelector } from "./ontology.js";
import type {
  ContextMissRecord,
  ProposalReviewTelemetryEvent,
  ProposalSubmission,
  StagedProposalRecord,
} from "./proposals.js";
import type {
  IndexStoreContract,
  StagingStoreContract,
  TelemetryStoreContract,
} from "./storage.js";
import type { VaultReadProvider } from "./validation.js";

export const METABOLISM_CADENCES = ["daily-harvester", "weekly-gardener"] as const;
export type MetabolismCadence = (typeof METABOLISM_CADENCES)[number];

export const METABOLISM_RUN_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "skipped",
] as const;
export type MetabolismRunStatus = (typeof METABOLISM_RUN_STATUSES)[number];

export function isMetabolismCadence(value: string): value is MetabolismCadence {
  return (METABOLISM_CADENCES as readonly string[]).includes(value);
}

export function isMetabolismRunStatus(value: string): value is MetabolismRunStatus {
  return (METABOLISM_RUN_STATUSES as readonly string[]).includes(value);
}

/** Canonical node ID of the harvester & gardener rubric playbook tuned by the meta-learning loop. */
export const HARVESTER_PLAYBOOK_NODE_ID =
  "playbook-session-and-receipt-harvesting" as const;

/** Canonical vault-relative path for `HARVESTER_PLAYBOOK_NODE_ID`. */
export const HARVESTER_PLAYBOOK_RELATIVE_PATH =
  "wiki/playbooks/playbook-session-and-receipt-harvesting.md" as const;

export const DAILY_HARVESTER_PRODUCER_ID = "daily-harvester" as const;
export const WEEKLY_GARDENER_PRODUCER_ID = "weekly-gardener" as const;

/**
 * Target daily output band (`spec-context-compiler-and-metabolism` §2 Speed 1.3):
 * stage 3–7 high-signal cards rather than flooding morning review.
 */
export const DAILY_HARVESTER_TARGET_PROPOSAL_BAND = {
  min: 3,
  max: 7,
} as const;

/* -------------------------------------------------------------------------------------------- */
/* Watermarks & Run Receipts (`.wikiwiz/telemetry.sqlite`)                                       */
/* -------------------------------------------------------------------------------------------- */

export interface MetabolismWatermarkInput {
  readonly workspaceId: string;
  readonly cadence: MetabolismCadence;
  readonly lastWindowUntil: string;
  readonly lastCommitSha?: string | null;
  readonly lastSessionMtimeMs?: number | null;
  readonly sessionWatermarkSeq?: number | null;
  readonly lastRunId: string;
  readonly updatedAt?: string;
}

export interface MetabolismWatermarkRecord {
  readonly workspaceId: string;
  readonly cadence: MetabolismCadence;
  readonly lastWindowUntil: string;
  readonly lastCommitSha: string | null;
  readonly lastSessionMtimeMs: number | null;
  readonly sessionWatermarkSeq?: number | null;
  readonly lastRunId: string;
  readonly updatedAt: string;
}

/* -------------------------------------------------------------------------------------------- */
/* Incremental Per-Session Distillation Watermark Cursor (`D007`, `WOS-44` / `WOS-45` / `WOS-46`) */
/* -------------------------------------------------------------------------------------------- */

export const SESSION_WATERMARK_META_KEY_PREFIX = "session_watermark:" as const;

export interface SessionWatermarkCursorInput {
  readonly workspaceId: string;
  readonly sessionId: string;
  /** Inclusive highest DSH session event `seq` already distilled (`-1` when none). */
  readonly sessionWatermarkSeq: number;
  readonly updatedAt?: string;
}

export interface SessionWatermarkCursor {
  readonly workspaceId: string;
  readonly sessionId: string;
  /** Inclusive highest DSH session event `seq` already distilled (`-1` when none). */
  readonly sessionWatermarkSeq: number;
  /** Alias of `sessionWatermarkSeq` (`WOS-46` `lastDistilledSeq` naming parity). */
  readonly lastDistilledSeq: number;
  readonly updatedAt: string;
}

export function formatSessionWatermarkMetaKey(workspaceId: string, sessionId: string): string {
  const ws = workspaceId.trim();
  const sid = sessionId.trim();
  if (ws.length === 0 || sid.length === 0) {
    throw new Error("formatSessionWatermarkMetaKey requires non-empty workspaceId and sessionId.");
  }
  return `${SESSION_WATERMARK_META_KEY_PREFIX}${ws}:${sid}`;
}

export function serializeSessionWatermarkCursor(input: SessionWatermarkCursorInput): string {
  const seq = Math.trunc(input.sessionWatermarkSeq);
  if (!Number.isSafeInteger(seq) || seq < -1) {
    throw new RangeError(
      `sessionWatermarkSeq must be an integer >= -1 (received ${String(input.sessionWatermarkSeq)}).`,
    );
  }
  const updatedAt =
    typeof input.updatedAt === "string" && input.updatedAt.trim().length > 0
      ? input.updatedAt.trim()
      : new Date().toISOString();
  const payload: SessionWatermarkCursor = {
    workspaceId: input.workspaceId.trim(),
    sessionId: input.sessionId.trim(),
    sessionWatermarkSeq: seq,
    lastDistilledSeq: seq,
    updatedAt,
  };
  return JSON.stringify(payload);
}

export function parseSessionWatermarkCursor(
  rawJson: string | null | undefined,
): SessionWatermarkCursor | null {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as {
      readonly workspaceId?: unknown;
      readonly sessionId?: unknown;
      readonly sessionWatermarkSeq?: unknown;
      readonly lastDistilledSeq?: unknown;
      readonly updatedAt?: unknown;
    };
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const workspaceId = typeof parsed.workspaceId === "string" ? parsed.workspaceId.trim() : "";
    const sessionId = typeof parsed.sessionId === "string" ? parsed.sessionId.trim() : "";
    const rawSeq =
      typeof parsed.sessionWatermarkSeq === "number"
        ? parsed.sessionWatermarkSeq
        : typeof parsed.lastDistilledSeq === "number"
          ? parsed.lastDistilledSeq
          : Number.NaN;
    const seq = Math.trunc(rawSeq);
    if (workspaceId.length === 0 || sessionId.length === 0 || !Number.isSafeInteger(seq) || seq < -1) {
      return null;
    }
    const updatedAt =
      typeof parsed.updatedAt === "string" && parsed.updatedAt.trim().length > 0
        ? parsed.updatedAt.trim()
        : new Date(0).toISOString();
    return {
      workspaceId,
      sessionId,
      sessionWatermarkSeq: seq,
      lastDistilledSeq: seq,
      updatedAt,
    };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Session Guardrail Ledger Coverage (`D012`, `WOS-78` / `WOS-81` / `WOS-83`)                    */
/* -------------------------------------------------------------------------------------------- */

/**
 * `telemetry_meta` key prefix for the SQLite-backed `SessionGuardrailLedger` (`D012`):
 * full row key is `` `${SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX}${workspaceId}:${sessionId}` ``.
 *
 * Subprocess `PreToolUse` hooks in Claude Code, Codex, Cursor, and Google Antigravity exit after
 * every tool call, so once-per-session `wikiwiz_check` coverage and Two-Horizon rule reads MUST
 * persist in `.wikiwiz/telemetry.sqlite` rather than an in-memory `Map`.
 */
export const SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX = "guardrail_coverage:" as const;

/**
 * Caller-supplied upsert payload for one session's guardrail coverage (`WOS-81`).
 * Every collection field is optional so a partial update never clears previously recorded coverage.
 */
export interface SessionGuardrailCoverageInput {
  readonly workspaceId: string;
  readonly sessionId: string;
  /** Workspace-relative file paths resolved by `wikiwiz_check` (deduplicated + sorted on write). */
  readonly coveredPaths?: readonly string[];
  /** Guardrail `ScopeSelector`s resolved by `wikiwiz_check` (deduplicated + sorted on write). */
  readonly coveredScopes?: readonly ScopeSelector[];
  /** `true` when no governed edit is awaiting post-edit verification (Git gate unblocked). */
  readonly postEditClean?: boolean;
  /** `true` once the Two-Horizon governance rule (`D009`) has been inspected this session. */
  readonly horizonRuleRead?: boolean;
  /** Guardrail node IDs inspected through `node_read` (deduplicated + sorted on write). */
  readonly inspectedNodeIds?: readonly string[];
  /** Governed workspace-relative paths edited but not yet re-checked (deduplicated + sorted on write). */
  readonly pendingEditPaths?: readonly string[];
  readonly updatedAt?: string;
}

/**
 * Persisted `SessionGuardrailLedger` row (`telemetry_meta`, prefix
 * `SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX`) consumed by the `tools/pre-execute` gate.
 */
export interface SessionGuardrailCoverageRecord {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly coveredPaths: readonly string[];
  readonly coveredScopes: readonly ScopeSelector[];
  readonly postEditClean: boolean;
  readonly horizonRuleRead: boolean;
  readonly inspectedNodeIds?: readonly string[];
  readonly pendingEditPaths?: readonly string[];
  readonly updatedAt: string;
}

/**
 * Formats the exact `telemetry_meta` row key for one `(workspaceId, sessionId)` pair.
 * Throws on blank identifiers so a malformed key can never silently overwrite another session.
 */
export function formatSessionGuardrailCoverageMetaKey(
  workspaceId: string,
  sessionId: string,
): string {
  const ws = workspaceId.trim();
  const sid = sessionId.trim();
  if (ws.length === 0 || sid.length === 0) {
    throw new Error(
      "formatSessionGuardrailCoverageMetaKey requires non-empty workspaceId and sessionId.",
    );
  }
  return `${SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX}${ws}:${sid}`;
}

/**
 * Deduplicates, trims, and code-unit sorts a coverage string list so repeated tool calls across
 * subprocess invocations converge on one canonical ordering (`WOS-81` idempotency requirement).
 */
export function normalizeGuardrailCoverageValues(
  values: readonly string[] | undefined,
): readonly string[] {
  if (!Array.isArray(values) || values.length === 0) {
    return [];
  }
  const unique = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") {
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  return [...unique].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function normalizeCoverageScopes(
  values: readonly string[] | undefined,
): readonly ScopeSelector[] {
  if (!Array.isArray(values) || values.length === 0) {
    return [];
  }
  const unique = new Set<ScopeSelector>();
  for (const value of values) {
    if (typeof value !== "string") {
      continue;
    }
    const parsed = parseScopeSelector(value);
    if (parsed !== null) {
      unique.add(parsed.raw);
    }
  }
  return [...unique].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * Normalizes a `SessionGuardrailCoverageInput` into a canonical `SessionGuardrailCoverageRecord`.
 *
 * When `postEditClean` is omitted, defaults to `true` unless `pendingEditPaths` is non-empty,
 * matching `SessionGuardrailLedger`'s empty-pending-edits baseline (`D012`, `WOS-81` / `WOS-83`).
 */
export function normalizeSessionGuardrailCoverageRecord(
  input: SessionGuardrailCoverageInput,
): SessionGuardrailCoverageRecord {
  const workspaceId = input.workspaceId.trim();
  const sessionId = input.sessionId.trim();
  if (workspaceId.length === 0 || sessionId.length === 0) {
    throw new Error(
      "serializeSessionGuardrailCoverage requires non-empty workspaceId and sessionId.",
    );
  }
  const updatedAt =
    typeof input.updatedAt === "string" && input.updatedAt.trim().length > 0
      ? input.updatedAt.trim()
      : new Date().toISOString();
  const pendingEditPaths =
    input.pendingEditPaths !== undefined
      ? normalizeGuardrailCoverageValues(input.pendingEditPaths)
      : undefined;
  const postEditClean =
    typeof input.postEditClean === "boolean"
      ? input.postEditClean
      : (pendingEditPaths?.length ?? 0) === 0;

  return {
    workspaceId,
    sessionId,
    coveredPaths: normalizeGuardrailCoverageValues(input.coveredPaths),
    coveredScopes: normalizeCoverageScopes(input.coveredScopes),
    postEditClean,
    horizonRuleRead: input.horizonRuleRead === true,
    ...(input.inspectedNodeIds !== undefined
      ? { inspectedNodeIds: normalizeGuardrailCoverageValues(input.inspectedNodeIds) }
      : {}),
    ...(pendingEditPaths !== undefined ? { pendingEditPaths } : {}),
    updatedAt,
  };
}

/**
 * Serializes one `SessionGuardrailCoverageInput` into canonical JSON for `telemetry_meta`.
 *
 * Optional collections are emitted only when the caller supplied them, so a seven-key row
 * (`workspaceId`, `sessionId`, `coveredPaths`, `coveredScopes`, `postEditClean`, `horizonRuleRead`,
 * `updatedAt`) round-trips byte-for-byte through `parseSessionGuardrailCoverage`.
 */
export function serializeSessionGuardrailCoverage(input: SessionGuardrailCoverageInput): string {
  return JSON.stringify(normalizeSessionGuardrailCoverageRecord(input));
}

export const serializeSessionGuardrailCoverageRecord = serializeSessionGuardrailCoverage;

/**
 * Parses a persisted coverage row, returning `null` for blank/malformed JSON so a corrupted
 * `telemetry_meta` value can never crash the guardrail gate (it degrades to a cold session).
 */
export function parseSessionGuardrailCoverage(
  rawJson: string | null | undefined,
): SessionGuardrailCoverageRecord | null {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as {
      readonly workspaceId?: unknown;
      readonly sessionId?: unknown;
      readonly coveredPaths?: unknown;
      readonly coveredScopes?: unknown;
      readonly postEditClean?: unknown;
      readonly horizonRuleRead?: unknown;
      readonly inspectedNodeIds?: unknown;
      readonly pendingEditPaths?: unknown;
      readonly updatedAt?: unknown;
    };
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const workspaceId = typeof parsed.workspaceId === "string" ? parsed.workspaceId.trim() : "";
    const sessionId = typeof parsed.sessionId === "string" ? parsed.sessionId.trim() : "";
    if (workspaceId.length === 0 || sessionId.length === 0) {
      return null;
    }
    const updatedAt =
      typeof parsed.updatedAt === "string" && parsed.updatedAt.trim().length > 0
        ? parsed.updatedAt.trim()
        : new Date(0).toISOString();
    const asStringList = (value: unknown): readonly string[] =>
      Array.isArray(value)
        ? normalizeGuardrailCoverageValues(value.filter((item) => typeof item === "string"))
        : [];
    const pendingEditPaths = Array.isArray(parsed.pendingEditPaths)
      ? asStringList(parsed.pendingEditPaths)
      : undefined;
    const postEditClean =
      typeof parsed.postEditClean === "boolean"
        ? parsed.postEditClean
        : (pendingEditPaths?.length ?? 0) === 0;

    return {
      workspaceId,
      sessionId,
      coveredPaths: asStringList(parsed.coveredPaths),
      coveredScopes: Array.isArray(parsed.coveredScopes)
        ? normalizeCoverageScopes(
            parsed.coveredScopes.filter((item): item is string => typeof item === "string"),
          )
        : [],
      postEditClean,
      horizonRuleRead: parsed.horizonRuleRead === true,
      ...(Array.isArray(parsed.inspectedNodeIds)
        ? { inspectedNodeIds: asStringList(parsed.inspectedNodeIds) }
        : {}),
      ...(pendingEditPaths !== undefined ? { pendingEditPaths } : {}),
      updatedAt,
    };
  } catch {
    return null;
  }
}

export const parseSessionGuardrailCoverageRecord = parseSessionGuardrailCoverage;

/* -------------------------------------------------------------------------------------------- */
/* Session Capture Checkpoint Ledger (`D015`, Sprint 12)                                        */
/* -------------------------------------------------------------------------------------------- */

/**
 * `telemetry_meta` key prefix for the SQLite-backed `SessionCaptureCheckpoint` (`D015`):
 * full row key is `` `${SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX}${workspaceId}:${sessionId}` ``.
 *
 * Subprocess `PostToolUse` and `Stop` hooks exit after each invocation, so edited paths,
 * landed commits, staged/captured node IDs, and already-checked stop digests persist in
 * `.wikiwiz/telemetry.sqlite` (and mirror onto `session:active` when harness hook payloads omit a
 * stable session ID).
 */
export const SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX = "capture_checkpoint:" as const;

export interface SessionCaptureCheckpointInput {
  readonly workspaceId: string;
  readonly sessionId: string;
  /** Workspace-relative file paths edited during this session (deduplicated + sorted on write). */
  readonly editedPaths?: readonly string[];
  /** Git commit SHAs observed during this session (deduplicated + sorted on write). */
  readonly committedShas?: readonly string[];
  /** Node IDs recorded via `wikiwiz_capture` during this session. */
  readonly capturedNodeIds?: readonly string[];
  /** Node IDs staged via `proposals_submit` during this session. */
  readonly proposedNodeIds?: readonly string[];
  /** Git `HEAD` commit SHA at the last capture/stop sync checkpoint. */
  readonly lastCheckedHeadSha?: string | null;
  /** Digest of uncommitted workspace diff at the last capture/stop sync checkpoint. */
  readonly lastCheckedDiffDigest?: string | null;
  /** Highest session transcript sequence number already checked/distilled (`>= -1`). */
  readonly lastCheckedTranscriptSeq?: number | null;
  /** ISO-8601 timestamp of the most recent `Stop` hook continuation prompt. */
  readonly lastStopPromptedAt?: string | null;
  /** Total `Stop` hook continuation prompts emitted for this session (bounded anti-nag guard). */
  readonly stopPromptCount?: number;
  readonly updatedAt?: string;
}

export interface SessionCaptureCheckpointRecord {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly editedPaths: readonly string[];
  readonly committedShas: readonly string[];
  readonly capturedNodeIds: readonly string[];
  readonly proposedNodeIds: readonly string[];
  readonly lastCheckedHeadSha: string | null;
  readonly lastCheckedDiffDigest: string | null;
  readonly lastCheckedTranscriptSeq: number | null;
  readonly lastStopPromptedAt: string | null;
  readonly stopPromptCount: number;
  readonly updatedAt: string;
}

export function formatSessionCaptureCheckpointMetaKey(
  workspaceId: string,
  sessionId: string,
): string {
  const ws = workspaceId.trim();
  const sid = sessionId.trim();
  if (ws.length === 0 || sid.length === 0) {
    throw new Error(
      "formatSessionCaptureCheckpointMetaKey requires non-empty workspaceId and sessionId.",
    );
  }
  return `${SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX}${ws}:${sid}`;
}

function normalizeNullableString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeNullableSeq(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  const truncated = Math.trunc(value);
  return Number.isSafeInteger(truncated) && truncated >= -1 ? truncated : null;
}

export function normalizeSessionCaptureCheckpointRecord(
  input: SessionCaptureCheckpointInput,
): SessionCaptureCheckpointRecord {
  const workspaceId = input.workspaceId.trim();
  const sessionId = input.sessionId.trim();
  if (workspaceId.length === 0 || sessionId.length === 0) {
    throw new Error(
      "normalizeSessionCaptureCheckpointRecord requires non-empty workspaceId and sessionId.",
    );
  }
  const updatedAt =
    typeof input.updatedAt === "string" && input.updatedAt.trim().length > 0
      ? input.updatedAt.trim()
      : new Date().toISOString();
  const rawPromptCount =
    typeof input.stopPromptCount === "number" && Number.isFinite(input.stopPromptCount)
      ? Math.max(0, Math.trunc(input.stopPromptCount))
      : 0;

  return {
    workspaceId,
    sessionId,
    editedPaths: normalizeGuardrailCoverageValues(input.editedPaths),
    committedShas: normalizeGuardrailCoverageValues(input.committedShas),
    capturedNodeIds: normalizeGuardrailCoverageValues(input.capturedNodeIds),
    proposedNodeIds: normalizeGuardrailCoverageValues(input.proposedNodeIds),
    lastCheckedHeadSha: normalizeNullableString(input.lastCheckedHeadSha),
    lastCheckedDiffDigest: normalizeNullableString(input.lastCheckedDiffDigest),
    lastCheckedTranscriptSeq: normalizeNullableSeq(input.lastCheckedTranscriptSeq),
    lastStopPromptedAt: normalizeNullableString(input.lastStopPromptedAt),
    stopPromptCount: rawPromptCount,
    updatedAt,
  };
}

export function serializeSessionCaptureCheckpoint(input: SessionCaptureCheckpointInput): string {
  return JSON.stringify(normalizeSessionCaptureCheckpointRecord(input));
}

export function parseSessionCaptureCheckpoint(
  rawJson: string | null | undefined,
): SessionCaptureCheckpointRecord | null {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as {
      readonly workspaceId?: unknown;
      readonly sessionId?: unknown;
      readonly editedPaths?: unknown;
      readonly committedShas?: unknown;
      readonly capturedNodeIds?: unknown;
      readonly proposedNodeIds?: unknown;
      readonly lastCheckedHeadSha?: unknown;
      readonly lastCheckedDiffDigest?: unknown;
      readonly lastCheckedTranscriptSeq?: unknown;
      readonly lastStopPromptedAt?: unknown;
      readonly stopPromptCount?: unknown;
      readonly updatedAt?: unknown;
    };
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const workspaceId = typeof parsed.workspaceId === "string" ? parsed.workspaceId.trim() : "";
    const sessionId = typeof parsed.sessionId === "string" ? parsed.sessionId.trim() : "";
    if (workspaceId.length === 0 || sessionId.length === 0) {
      return null;
    }
    const asStringList = (value: unknown): readonly string[] =>
      Array.isArray(value)
        ? normalizeGuardrailCoverageValues(value.filter((item): item is string => typeof item === "string"))
        : [];
    const updatedAt =
      typeof parsed.updatedAt === "string" && parsed.updatedAt.trim().length > 0
        ? parsed.updatedAt.trim()
        : new Date(0).toISOString();
    const stopPromptCount =
      typeof parsed.stopPromptCount === "number" && Number.isFinite(parsed.stopPromptCount)
        ? Math.max(0, Math.trunc(parsed.stopPromptCount))
        : 0;

    return {
      workspaceId,
      sessionId,
      editedPaths: asStringList(parsed.editedPaths),
      committedShas: asStringList(parsed.committedShas),
      capturedNodeIds: asStringList(parsed.capturedNodeIds),
      proposedNodeIds: asStringList(parsed.proposedNodeIds),
      lastCheckedHeadSha: normalizeNullableString(parsed.lastCheckedHeadSha),
      lastCheckedDiffDigest: normalizeNullableString(parsed.lastCheckedDiffDigest),
      lastCheckedTranscriptSeq: normalizeNullableSeq(parsed.lastCheckedTranscriptSeq),
      lastStopPromptedAt: normalizeNullableString(parsed.lastStopPromptedAt),
      stopPromptCount,
      updatedAt,
    };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Multi-Harness Session Transcript Adapter Contracts (`D015`, Sprint 12)                       */
/* -------------------------------------------------------------------------------------------- */

export const TRANSCRIPT_HARNESS_IDS = [
  "dsh",
  "antigravity",
  "claude-code",
  "codex",
  "cursor",
] as const;

export type TranscriptHarnessId = (typeof TRANSCRIPT_HARNESS_IDS)[number];

export function isTranscriptHarnessId(value: unknown): value is TranscriptHarnessId {
  return (
    typeof value === "string" &&
    (TRANSCRIPT_HARNESS_IDS as readonly string[]).includes(value)
  );
}

export interface CanonicalSessionTurn {
  /** Monotonic per-session sequence number (`>= 0`, e.g. DSH `seq`, Antigravity `step_index`, or JSONL line index). */
  readonly seq: number;
  /** ISO-8601 timestamp when the turn occurred. */
  readonly timestampIso: string;
  readonly role: "human" | "assistant";
  /** Clean prose stripped of injected `<system-reminder>` and instruction frames. */
  readonly text: string;
  /** Optional tool names invoked during this turn (for capture/edit accounting). */
  readonly toolCalls?: readonly string[];
  /** Optional workspace-relative paths referenced or modified during this turn. */
  readonly touchedPaths?: readonly string[];
}

export interface DiscoveredSessionArtifact {
  readonly harnessId: TranscriptHarnessId;
  readonly sessionId: string;
  readonly artifactPath: string;
  readonly workspaceRoot: string;
  readonly title: string | null;
  readonly mtimeMs: number;
  readonly createdAtIso: string;
  readonly lastEventAtIso: string;
}

export const DISTILLATION_BATCH_MAX_CHARS = 12_000 as const;

/** Maximum tool-call failure -> recovery transition receipts retained per incremental session slice (`WOS-201` / `WOS-205`). */
export const MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE = 24 as const;

/** Maximum characters retained for each error or recovery excerpt in a `ToolTransitionReceipt` (`WOS-201` / `WOS-205`). */
export const TOOL_TRANSITION_EXCERPT_MAX_CHARS = 400 as const;

export const TOOL_TRANSITION_OUTCOMES = ["resolved", "mitigated"] as const;
export type ToolTransitionOutcome = (typeof TOOL_TRANSITION_OUTCOMES)[number];

export function isToolTransitionOutcome(value: unknown): value is ToolTransitionOutcome {
  return (
    typeof value === "string" &&
    (TOOL_TRANSITION_OUTCOMES as readonly string[]).includes(value)
  );
}

/**
 * Compact tool-call failure -> recovery transition receipt extracted from session transcripts
 * (`D007`, `D008`, `D015`, Sprint 19 `WOS-201` / `WOS-205`).
 *
 * Surfaces empirically proven traps (a failing command/tool followed by a succeeding fix) into
 * chunked session distillation without bloating prompts with raw full tool logs.
 */
export interface ToolTransitionReceipt {
  readonly commandOrTool: string;
  readonly errorExcerpt: string;
  readonly recoveryExcerpt: string;
  readonly outcome: ToolTransitionOutcome;
  readonly seq?: number;
  readonly targetPath?: string;
  readonly provenanceUri?: string;
}

export interface IncrementalSessionSlice {
  readonly harnessId: TranscriptHarnessId;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly title: string | null;
  /** Highest decoded monotonic sequence number (`-1` when empty). */
  readonly watermarkSeq: number;
  readonly turns: readonly CanonicalSessionTurn[];
  readonly humanTurns: readonly DshHumanMessageExcerpt[];
  readonly assistantConclusions: readonly string[];
  readonly referencedPaths: readonly string[];
  readonly toolErrorExcerpts: readonly string[];
  readonly escalationExcerpts: readonly string[];
  readonly referencedWorkRefs: readonly string[];
  /** Tool-call failure -> recovery transitions observed in this slice (`WOS-201` / `WOS-205`). */
  readonly toolTransitionReceipts?: readonly ToolTransitionReceipt[];
}

export interface SessionDiscoveryOptions {
  readonly workspaceRoot: string;
  readonly sinceMtimeMs?: number | null;
  readonly sinceIso?: string | null;
  readonly untilIso?: string;
  readonly sessionId?: string;
  readonly limit?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly signal?: AbortSignal;
}

/**
 * Host-neutral transcript reader implemented per coding harness (`dsh`, `antigravity`,
 * `claude-code`, `codex`, `cursor`) and composed by `CompositeSessionTrajectorySource` (`D015`).
 */
export interface SessionTranscriptAdapter {
  readonly harnessId: TranscriptHarnessId;
  discoverSessions(options: SessionDiscoveryOptions): Promise<readonly DiscoveredSessionArtifact[]>;
  readIncrementalSlice(
    artifact: DiscoveredSessionArtifact,
    afterSeq: number,
    signal?: AbortSignal,
  ): Promise<IncrementalSessionSlice>;
}

export interface MetabolismRunInput {
  readonly runId?: string;
  readonly workspaceId: string;
  readonly cadence: MetabolismCadence;
  readonly modelTier: ModelTier;
  readonly status: MetabolismRunStatus;
  readonly windowSince?: string | null;
  readonly windowUntil: string;
  readonly sourceCommitSha?: string | null;
  readonly sessionsScanned?: number;
  readonly commitsScanned?: number;
  readonly receiptsScanned?: number;
  readonly proposalsSubmitted?: number;
  readonly proposalsCoalesced?: number;
  readonly findingsQuarantined?: number;
  readonly summaryJson?: Readonly<Record<string, unknown>>;
  readonly errorMessage?: string | null;
  readonly startedAt?: string;
  readonly completedAt?: string | null;
}

export interface MetabolismRunRecord {
  readonly runId: string;
  readonly workspaceId: string;
  readonly cadence: MetabolismCadence;
  readonly modelTier: ModelTier;
  readonly status: MetabolismRunStatus;
  readonly windowSince: string | null;
  readonly windowUntil: string;
  readonly sourceCommitSha: string | null;
  readonly sessionsScanned: number;
  readonly commitsScanned: number;
  readonly receiptsScanned: number;
  readonly proposalsSubmitted: number;
  readonly proposalsCoalesced: number;
  readonly findingsQuarantined: number;
  readonly summaryJson: Readonly<Record<string, unknown>>;
  readonly errorMessage: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
}

/* -------------------------------------------------------------------------------------------- */
/* DSH Session Trajectory Source (`session.v4.jsonl.zstd`)                                       */
/* -------------------------------------------------------------------------------------------- */

export const DSH_SESSION_ORIGINS = [
  "user",
  "subagent",
  "schedule",
  "unknown",
] as const;

export type DshSessionOrigin = (typeof DSH_SESSION_ORIGINS)[number];

/**
 * Byte range `[start, end)` of one complete Zstandard frame inside a concatenated
 * `session.v4.jsonl.zstd` container (`landmine-dsh-session-jsonl-concatenated-zstd-frames`).
 */
export interface ZstdFrameRange {
  readonly start: number;
  readonly end: number;
}

export interface ZstdFrameScanResult {
  readonly frames: readonly ZstdFrameRange[];
  /** Byte offset where an incomplete trailing frame started, if a crash/flush tore the tail. */
  readonly tornStart?: number;
}

/**
 * Non-human `user/message` `source.kind` tags injected by DSH or WikiWiz that MUST be excluded
 * when extracting human steering (`humanTurns`, `D007`, `WOS-44` / `WOS-45`).
 */
export const DSH_IGNORED_USER_MESSAGE_SOURCE_KINDS = [
  "agent-instructions",
  "wikiwiz-auto-context",
] as const;

export type DshIgnoredUserMessageSourceKind =
  (typeof DSH_IGNORED_USER_MESSAGE_SOURCE_KINDS)[number];

export function isIgnoredDshUserMessageSourceKind(
  value: unknown,
): value is DshIgnoredUserMessageSourceKind {
  return (
    typeof value === "string" &&
    (DSH_IGNORED_USER_MESSAGE_SOURCE_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Strips `<system-reminder>...</system-reminder>` blocks (including escaped inner closing tags)
 * from raw `user/message` text so only genuine human prose enters `DshHumanMessageExcerpt.text`.
 */
export function stripSystemReminderBlocks(rawText: string): string {
  if (!rawText || rawText.length === 0) {
    return "";
  }
  return rawText
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/giu, " ")
    .replace(/[ \t]+\r?\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export interface DshHumanMessageExcerpt {
  /** Monotonic DSH session event sequence number (`SessionSeq`, `>= 0`). */
  readonly seq: number;
  /** ISO-8601 timestamp of the `user/message` event. */
  readonly timestampIso: string;
  /** Plain human message text stripped of `<system-reminder>` blocks. */
  readonly text: string;
}

export interface DshSessionTrajectorySummary {
  readonly sessionId: string;
  readonly cwd: string;
  readonly origin: DshSessionOrigin;
  readonly parentSessionId: string | null;
  readonly title: string | null;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly createdAtIso: string;
  readonly lastEventAtIso: string;
  readonly mtimeMs: number;
  readonly frameCount: number;
  readonly eventCount: number;
  readonly completedTurnCount: number;
  readonly interruptedTurnCount: number;
  /** Compact excerpts of non-zero bash/tool failures encountered before resolution. */
  readonly toolErrorExcerpts: readonly string[];
  /** Explicit `[NEEDS FRONTIER]` or escalation snippets emitted during the trajectory. */
  readonly escalationExcerpts: readonly string[];
  /** Workspace-relative file paths touched or inspected during the session. */
  readonly referencedPaths: readonly string[];
  /** External work-ref URIs or `WOS-*` / `WIZ-*` identifiers mentioned in prompts/comments. */
  readonly referencedWorkRefs: readonly string[];
  /** Real human `user/message` turns excluding `<system-reminder>` frames (`D007`, `WOS-44` / `WOS-45`). */
  readonly humanTurns?: readonly DshHumanMessageExcerpt[];
  /** Final `assistant/message` turn conclusions (`D007`, `WOS-44` / `WOS-45`). */
  readonly assistantConclusions?: readonly string[];
  /** Highest DSH event `seq` decoded in this summary (`-1` when zero events carry `seq`). */
  readonly sessionWatermarkSeq?: number;
  /** Tool-call failure -> recovery transitions observed in this session (`WOS-201` / `WOS-205`). */
  readonly toolTransitionReceipts?: readonly ToolTransitionReceipt[];
}

export interface SessionTrajectoryScanOptions {
  /** Absolute workspace root path (encoded via `encodeDshProjectKey` to locate session dirs). */
  readonly workspaceRoot: string;
  /** Override `$DSH_HOME` root (defaults to `process.env.DSH_HOME ?? ~/.dsh`). */
  readonly dshHomeDir?: string;
  /** Optional single session ID filter when distilling one specific session (`D007`, `WOS-46`). */
  readonly sessionId?: string;
  /** Exclusive lower bound on DSH event `seq` (`event.seq > afterSeq`) for incremental scanning (`WOS-45`). */
  readonly afterSeq?: number;
  /** Optional per-session `seq` watermarks (`sessionId -> sessionWatermarkSeq`) for incremental scans. */
  readonly sessionWatermarks?: Readonly<Record<string, number>>;
  /** Include idle/archived sessions regardless of recent `session.lock` mtime (`D007`, `WOS-45`). */
  readonly includeIdleAndArchived?: boolean;
  /** Exclusive lower bound on artifact `mtimeMs` or `lastEventAtIso`. */
  readonly sinceMtimeMs?: number | null;
  readonly sinceIso?: string | null;
  readonly untilIso?: string;
  /** Maximum sessions to decode (newest `mtimeMs` first). Defaults to `50`. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface SessionTrajectorySourceContract {
  scanTrajectories(
    options: SessionTrajectoryScanOptions,
  ): Promise<readonly DshSessionTrajectorySummary[]>;
}

/**
 * Exact replica of `@deepseek-ai/dsh-session-persistence-jsonl`'s `projectKey(cwd)` encoding.
 *
 * Maps e.g. `"/Users/dev/projects/wikiwiz"` to
 * `"--Users-dev-projects-wikiwiz--"`, escaping non-`[A-Za-z0-9._-]`
 * characters (such as spaces or `@`) as uppercase 4-hex-digit `~XXXX` sequences.
 */
export function encodeDshProjectKey(workspacePath: string): string {
  if (workspacePath.length === 0) {
    throw new Error("Cannot encode an empty workspace path for DSH session lookup.");
  }
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < workspacePath.length; i += 1) {
    const code = workspacePath.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) {
        readable += "-";
      }
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/u.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
      separatorRun = false;
    }
  }
  const body = (readable.replace(/^-+/u, "") || "root").slice(0, 251);
  return `--${body}--`;
}

/* -------------------------------------------------------------------------------------------- */
/* Git Commit & Defensive Comment Diff Source (`refs/heads/main`)                                */
/* -------------------------------------------------------------------------------------------- */

export const DEFENSIVE_COMMENT_CUES = [
  "landmine",
  "workaround",
  "invariant",
  "must not",
  "do not",
  "never ",
  "caveat",
  "quirk",
  "footgun",
  "race",
  "subtle",
] as const;

export interface DefensiveCommentExcerpt {
  readonly relativePath: string;
  readonly lineNumber: number;
  readonly commentText: string;
  readonly matchedCue: string;
}

export interface HarvestedGitCommit {
  readonly commitSha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly body: string;
  readonly authorName: string;
  readonly committedAtIso: string;
  readonly changedPaths: readonly string[];
  readonly defensiveComments: readonly DefensiveCommentExcerpt[];
  /** Canonicalized `linear://WOS-*` / `linear://P-WOS-*` references mentioned in commit text. */
  readonly referencedWorkRefs: readonly string[];
}

export interface GitCommitScanOptions {
  readonly workspaceRoot: string;
  /** Canonical Git ref to scan (defaults to manifest `storage.canonicalRef`, i.e. `refs/heads/main`). */
  readonly canonicalRef?: string;
  /** Exclusive ancestor commit SHA from the prior watermark (`lastCommitSha..canonicalRef`). */
  readonly sinceCommitSha?: string | null;
  /** Fallback ISO-8601 lower bound when `sinceCommitSha` is absent or no longer an ancestor. */
  readonly sinceIso?: string | null;
  readonly untilIso?: string;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface GitCommitHarvestSourceContract {
  scanCommits(
    options: GitCommitScanOptions,
  ): Promise<{
    readonly headCommitSha: string | null;
    readonly commits: readonly HarvestedGitCommit[];
  }>;
}

/* -------------------------------------------------------------------------------------------- */
/* Speed 1: Daily `Economy` Harvester ("The Receipt & Session Harvester")                        */
/* -------------------------------------------------------------------------------------------- */

export interface HarvesterInputBundle {
  readonly workspaceId: string;
  readonly windowSince: string | null;
  readonly windowUntil: string;
  readonly headCommitSha: string | null;
  readonly trajectories: readonly DshSessionTrajectorySummary[];
  readonly commits: readonly HarvestedGitCommit[];
  readonly completedReceipts: readonly CompletedWorkReceipt[];
  readonly escalationThreads: readonly EscalationThreadReceipt[];
}

export interface HarvesterSynthesisContext {
  readonly existingNodes: readonly WikiNode[];
  readonly pendingProposals: readonly StagedProposalRecord[];
  readonly playbookNode: WikiNode | null;
  /** Optional unresolved `ContextMissRecord` rows so Harvester can auto-draft coverage notes (`>= 2` misses, `WOS-45`). */
  readonly unresolvedContextMisses?: readonly ContextMissRecord[];
  readonly maxProposals: number;
  readonly signal?: AbortSignal;
}

/**
 * Pluggable proposal synthesizer: runs a deterministic rule-based extractor offline by default,
 * or delegates to an injected `Economy`-tier model callback in scheduled DSH sessions.
 */
export interface HarvesterSynthesizerContract {
  readonly synthesizerId: string;
  synthesizeProposals(
    bundle: HarvesterInputBundle,
    context: HarvesterSynthesisContext,
  ): Promise<readonly ProposalSubmission[]>;
}

export interface DailyHarvestOptions {
  readonly workspaceRoot: string;
  /** Override scan window start; defaults to persisted `daily-harvester` watermark or `now - 24h`. */
  readonly sinceIso?: string;
  /** Override scan window end; defaults to current UTC ISO-8601 timestamp. */
  readonly untilIso?: string;
  /** Tracker team key when an `executionAdapter` is supplied (defaults to `"WOS"`). */
  readonly teamKey?: string;
  /** Upper bound on staged proposals for this run (defaults to `7` per `DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max`). */
  readonly maxProposals?: number;
  /** Compute candidate proposals without mutating `staging.sqlite` or advancing watermarks. */
  readonly dryRun?: boolean;
  readonly vaultSource?: Pick<VaultReadProvider, "readSnapshot">;
  readonly indexStore?: IndexStoreContract;
  readonly stagingStore?: StagingStoreContract;
  readonly telemetryStore?: TelemetryStoreContract;
  readonly trajectorySource?: SessionTrajectorySourceContract;
  readonly commitSource?: GitCommitHarvestSourceContract;
  readonly executionAdapter?: FullExecutionAdapterContract | null;
  readonly synthesizer?: HarvesterSynthesizerContract;
  readonly signal?: AbortSignal;
}

export interface DailyHarvestReport {
  readonly run: MetabolismRunRecord;
  readonly dryRun: boolean;
  readonly candidateProposals: readonly ProposalSubmission[];
  readonly stagedProposals: readonly StagedProposalRecord[];
  readonly coalescedCount: number;
  /** Proposal IDs of outdated Harvester `patch-node` drafts auto-retired on `stale-base` (`D007`, `WOS-45`). */
  readonly retiredStaleProposalIds?: readonly string[];
  readonly watermark: MetabolismWatermarkRecord | null;
}

export interface DailyHarvesterContract {
  runDailyHarvest(options: DailyHarvestOptions): Promise<DailyHarvestReport>;
}

/* -------------------------------------------------------------------------------------------- */
/* Speed 2: Weekly `Frontier` Gardener & Meta-Learning Feedback Loop                             */
/* -------------------------------------------------------------------------------------------- */

export const GARDENER_DRIFT_KINDS = [
  "all-tracked-work-completed",
  "governed-paths-churned-on-needs-review",
  "broken-external-work-ref",
  "unaddressed-contradiction",
  "hypothesis-challenge-threshold",
  "expired-cut-line-non-goal",
] as const;

export type GardenerDriftKind = (typeof GARDENER_DRIFT_KINDS)[number];

export interface GardenerDriftFinding {
  readonly kind: GardenerDriftKind;
  readonly nodeId: string;
  readonly nodeType: NodeType;
  readonly summary: string;
  readonly relatedWorkRefs: readonly string[];
  readonly resolvedWorkRefs: readonly ResolvedExecutionWorkRef[];
  /** Whether this finding produces a `staging.sqlite` Context Diff vs. a quarantined `Backlog` defect. */
  readonly disposition: "stage-proposal" | "quarantine-backlog";
}

/**
 * Actionable corpus-hygiene finding classes staged by Sweeper v1.0 (`D016`, `WOS-110` / `WOS-114`).
 */
export const SWEEPER_CORPUS_FINDING_KINDS = [
  "unaddressed-contradiction",
  "stale-spec",
  "promoted-exploratory-note",
  "duplicate-exploratory-cluster",
] as const;

export type SweeperCorpusFindingKind = (typeof SWEEPER_CORPUS_FINDING_KINDS)[number];

export const PROMOTED_NOTE_MATCH_REASONS = [
  "supersedes-edge",
  "derives-from-edge",
  "promotion-provenance",
  "scope-title-overlap",
] as const;

export type PromotedNoteMatchReason = (typeof PROMOTED_NOTE_MATCH_REASONS)[number];

/**
 * Exploratory note detected as already subsumed or promoted into a live canonical document
 * (`D016`, `future-sprint-sweeper-cleanup-of-promoted-notes`).
 */
export interface PromotedNoteCandidate {
  readonly exploratoryNodeId: string;
  readonly exploratoryRelativePath: string;
  readonly canonicalNodeId: string;
  readonly canonicalNodeType: NodeType;
  readonly matchReason: PromotedNoteMatchReason;
  readonly similarityScore?: number;
}

export interface SweeperCorpusFinding {
  readonly kind: SweeperCorpusFindingKind;
  readonly nodeId: string;
  readonly relatedNodeIds: readonly string[];
  readonly summary: string;
  readonly proposedOperation: "archive-node" | "flag-needs-review" | "patch-node";
}

export interface ContextMissCluster {
  /** Shared `ScopeSelector` or normalized domain/path prefix uniting the cluster. */
  readonly clusterKey: string;
  readonly scopes: readonly ScopeSelector[];
  readonly missIds: readonly string[];
  readonly exploratoryNodeIds: readonly string[];
  readonly sampleQueries: readonly string[];
  readonly totalSignalCount: number;
}

export interface ProducerReviewStats {
  readonly producerId: string;
  readonly acceptCount: number;
  readonly editAndRatifyCount: number;
  readonly rejectCount: number;
  readonly totalReviewed: number;
  /** `(acceptCount + editAndRatifyCount) / totalReviewed`, or `1` when `totalReviewed === 0`. */
  readonly acceptanceRate: number;
  readonly meanEditDistanceChars: number;
  readonly rejectionReasons: readonly string[];
}

export interface MetaLearningFeedbackReport {
  readonly windowSince: string | null;
  readonly windowUntil: string;
  readonly totalReviews: number;
  readonly byProducer: readonly ProducerReviewStats[];
  /** Deterministic normalized rejection themes extracted from reviewer notes. */
  readonly topRejectionThemes: readonly string[];
  /** `true` when rejection rate or edit distance exceeds thresholds and triggers a playbook patch. */
  readonly tuningTriggered: boolean;
  readonly proposedPlaybookPatch: ProposalSubmission | null;
}

export interface WeeklyGardenOptions {
  readonly workspaceRoot: string;
  /** Override scan window start; defaults to persisted `weekly-gardener` watermark or `now - 7d`. */
  readonly sinceIso?: string;
  /** Override scan window end; defaults to current UTC ISO-8601 timestamp. */
  readonly untilIso?: string;
  readonly teamKey?: string;
  /** Inbound `challenges` edge count that triggers hypothesis review (defaults to `2`). */
  readonly hypothesisChallengeThreshold?: number;
  /** Minimum combined misses + exploratory notes sharing a scope to propose formalization (defaults to `2`). */
  readonly formalizationClusterThreshold?: number;
  /** Rejection-rate threshold in `[0, 1]` that triggers a playbook tuning proposal (defaults to `0.3`). */
  readonly playbookRejectionRateThreshold?: number;
  /** Mean edit-distance threshold (characters) that triggers a playbook tuning proposal (defaults to `240`). */
  readonly playbookEditDistanceThresholdChars?: number;
  /** Completed cut-line phase identifiers whose `non-goal` nodes are eligible for archival. */
  readonly completedCutLinePhases?: readonly string[];
  /** Compute drift, formalization, and meta-learning outputs without mutating SQLite or Linear. */
  readonly dryRun?: boolean;
  readonly vaultSource?: Pick<VaultReadProvider, "readSnapshot">;
  readonly indexStore?: IndexStoreContract;
  readonly stagingStore?: StagingStoreContract;
  readonly telemetryStore?: TelemetryStoreContract;
  readonly commitSource?: GitCommitHarvestSourceContract;
  readonly executionAdapter?: FullExecutionAdapterContract | null;
  /** Pre-loaded review events override (defaults to querying `telemetryStore`). */
  readonly reviewEventsOverride?: readonly ProposalReviewTelemetryEvent[];
  /** Pre-loaded unresolved Context Misses override (defaults to querying `telemetryStore`). */
  readonly unresolvedMissesOverride?: readonly ContextMissRecord[];
  readonly signal?: AbortSignal;
}

export interface WeeklyGardenReport {
  readonly run: MetabolismRunRecord;
  readonly dryRun: boolean;
  readonly driftFindings: readonly GardenerDriftFinding[];
  readonly contextMissClusters: readonly ContextMissCluster[];
  readonly metaLearning: MetaLearningFeedbackReport;
  readonly candidateProposals: readonly ProposalSubmission[];
  readonly stagedProposals: readonly StagedProposalRecord[];
  readonly coalescedCount: number;
  readonly quarantinedFindings: readonly QuarantinedFindingReceipt[];
  readonly watermark: MetabolismWatermarkRecord | null;
}

export interface WeeklyGardenerContract {
  runWeeklyGarden(options: WeeklyGardenOptions): Promise<WeeklyGardenReport>;
}

/* -------------------------------------------------------------------------------------------- */
/* Sprint 19 Sweeper Continuity, Ambient Signal Accumulator, Lease & Landmine Friction          */
/* (`D018`, `D019`, `D023`, `spec-sqlite-ddl-v1`, `WOS-201` / `WOS-206` / `WOS-208`)            */
/* -------------------------------------------------------------------------------------------- */

/** `telemetry_meta` key prefix for the bounded rolling Sweeper continuity journal. */
export const SWEEP_JOURNAL_META_KEY_PREFIX = "sweep_journal:" as const;
/** Maximum rolling `SweepJournalEntry` items retained per workspace in `telemetry_meta`. */
export const SWEEP_JOURNAL_MAX_ENTRIES = 25 as const;

export interface SweepJournalSkippedItem {
  readonly topicKey: string;
  readonly reason: string;
  readonly dismissedAt?: string;
}

export interface SweepJournalEntry {
  readonly runId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly commitRange: {
    readonly sinceSha: string | null;
    readonly headSha: string | null;
  } | null;
  readonly sessionRange: {
    readonly sinceIso: string | null;
    readonly untilIso: string;
    readonly scannedSessionIds?: readonly string[];
  } | null;
  readonly stagedProposalIds: readonly string[];
  readonly autoSavedChangeIds: readonly string[];
  readonly skippedItems: readonly SweepJournalSkippedItem[];
}

export interface SweepJournalRecord {
  readonly workspaceId: string;
  readonly entries: readonly SweepJournalEntry[];
  readonly updatedAt: string;
}

export function formatSweepJournalMetaKey(workspaceId: string): string {
  const ws = workspaceId.trim();
  if (ws.length === 0) {
    throw new Error("formatSweepJournalMetaKey requires a non-empty workspaceId.");
  }
  return `${SWEEP_JOURNAL_META_KEY_PREFIX}${ws}`;
}

/** `telemetry_meta` key prefix for repeated low-signal ambient observations across Sweeper runs. */
export const AMBIENT_SIGNAL_META_KEY_PREFIX = "ambient_signal:" as const;
/** Sightings required before a low-signal ambient observation promotes into a candidate draft. */
export const AMBIENT_SIGNAL_PROMOTION_THRESHOLD = 2 as const;

/**
 * Persisted ambient signal accumulator row (`telemetry_meta`, prefix `AMBIENT_SIGNAL_META_KEY_PREFIX`).
 *
 * IMPORTANT (`D007` / `D019` / `D023`): Explicit human rulings (`decision-hint`, verbatim chat
 * directives) and empirically confirmed runtime bugs/traps (`landmine-trap` with error/recovery
 * evidence) ALWAYS bypass the ambient signal accumulator and surface immediately on sighting #1.
 */
export interface AmbientSignalRecord {
  readonly topicKey: string;
  readonly count: number;
  readonly evidenceRefs: readonly string[];
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly promotedAt?: string | null;
}

export function formatAmbientSignalMetaKey(workspaceId: string, topicKey: string): string {
  const ws = workspaceId.trim();
  const topic = topicKey.trim();
  if (ws.length === 0 || topic.length === 0) {
    throw new Error("formatAmbientSignalMetaKey requires non-empty workspaceId and topicKey.");
  }
  return `${AMBIENT_SIGNAL_META_KEY_PREFIX}${ws}:${topic}`;
}

/** `telemetry_meta` key prefix for cooperative cross-process Sweeper run leases. */
export const SWEEP_LEASE_META_KEY_PREFIX = "sweep_lease:" as const;
/** Default Sweeper lease TTL (10 minutes) preventing concurrent overlapping runs while recovering cleanly after crashes. */
export const SWEEP_LEASE_DEFAULT_TTL_MS = 10 * 60 * 1000;

export interface SweepLeaseRecord {
  readonly runId: string;
  readonly ownerId: string;
  readonly acquiredAt: string;
  readonly expiresAt: string;
}

export function formatSweepLeaseMetaKey(workspaceId: string): string {
  const ws = workspaceId.trim();
  if (ws.length === 0) {
    throw new Error("formatSweepLeaseMetaKey requires a non-empty workspaceId.");
  }
  return `${SWEEP_LEASE_META_KEY_PREFIX}${ws}`;
}

/** `telemetry_meta` key prefix tracking repeated guardrail denials/hits per landmine node. */
export const LANDMINE_FRICTION_META_KEY_PREFIX = "landmine_friction:" as const;
/** Friction hit count at or above which a landmine qualifies as a `code-over-doc` enforcement candidate. */
export const CODE_OVER_DOC_FRICTION_THRESHOLD = 5 as const;

export interface LandmineFrictionRecord {
  readonly nodeId: string;
  readonly hitCount: number;
  readonly lastHitAt: string;
  readonly recentReasons: readonly string[];
}

export function formatLandmineFrictionMetaKey(workspaceId: string, nodeId: string): string {
  const ws = workspaceId.trim();
  const id = nodeId.trim();
  if (ws.length === 0 || id.length === 0) {
    throw new Error("formatLandmineFrictionMetaKey requires non-empty workspaceId and nodeId.");
  }
  return `${LANDMINE_FRICTION_META_KEY_PREFIX}${ws}:${id}`;
}

/* -------------------------------------------------------------------------------------------- */
/* Sprint 19 Corpus Quality Audits: Symbol Staleness, Semantic Contradictions & Vault Entropy   */
/* (`WOS-201` / `WOS-208`)                                                                      */
/* -------------------------------------------------------------------------------------------- */

export const SYMBOL_STALENESS_MATCH_KINDS = ["file-path", "code-symbol"] as const;
export type SymbolStalenessMatchKind = (typeof SYMBOL_STALENESS_MATCH_KINDS)[number];

export const SYMBOL_STALENESS_CHANGE_KINDS = ["deleted", "renamed", "symbol-removed"] as const;
export type SymbolStalenessChangeKind = (typeof SYMBOL_STALENESS_CHANGE_KINDS)[number];

/** Deterministic drift finding emitted when a canonical doc cites a deleted/renamed file or removed code symbol. */
export interface SymbolStalenessFinding {
  readonly nodeId: string;
  readonly relativePath: string;
  readonly symbolOrPath: string;
  readonly matchKind: SymbolStalenessMatchKind;
  readonly changeKind: SymbolStalenessChangeKind;
  readonly commitSha: string;
  readonly changedFilePath: string;
}

export const SEMANTIC_CONTRADICTION_SEVERITIES = ["high", "medium"] as const;
export type SemanticContradictionSeverity = (typeof SEMANTIC_CONTRADICTION_SEVERITIES)[number];

/** Semantic conflict finding pairing a pending proposal against an overlapping ratified/active node. */
export interface SemanticContradictionFinding {
  readonly proposalId: string;
  readonly targetNodeId: string;
  readonly conflictingNodeId: string;
  readonly conflictingNodeTitle: string;
  readonly overlappingScopes: readonly ScopeSelector[];
  readonly severity: SemanticContradictionSeverity;
  readonly explanation: string;
  readonly suggestedResolution: string;
}

/** Scope cluster threshold for micro-landmine consolidation (`>= 4` landmines in one scope). */
export const VAULT_ENTROPY_MICRO_LANDMINE_CLUSTER_THRESHOLD = 4 as const;
/** Supersession/amendment chain depth threshold (`>= 3` chained nodes). */
export const VAULT_ENTROPY_AMENDMENT_CHAIN_THRESHOLD = 3 as const;

export const VAULT_ENTROPY_FINDING_KINDS = [
  "micro-landmine-cluster",
  "amendment-chain",
  "code-over-doc",
] as const;
export type VaultEntropyFindingKind = (typeof VAULT_ENTROPY_FINDING_KINDS)[number];

export interface VaultEntropyMetrics {
  /** Scope clusters containing `>= 4` (`VAULT_ENTROPY_MICRO_LANDMINE_CLUSTER_THRESHOLD`) micro-landmines. */
  readonly microLandmineClusters: number;
  /** Supersession/amendment chains of depth `>= 3` (`VAULT_ENTROPY_AMENDMENT_CHAIN_THRESHOLD`). */
  readonly amendmentChains: number;
  /** Landmines with `>= 5` (`CODE_OVER_DOC_FRICTION_THRESHOLD`) friction hits suggesting a code/lint check. */
  readonly codeOverDocCandidates: number;
}

export interface VaultEntropyFinding {
  readonly kind: VaultEntropyFindingKind;
  readonly summary: string;
  readonly suggestedAction: string;
  readonly nodeIds: readonly string[];
  readonly scope?: ScopeSelector;
}

export interface VaultEntropyReport {
  readonly generatedAt: string;
  readonly metrics: VaultEntropyMetrics;
  readonly findings: readonly VaultEntropyFinding[];
  readonly totalLiveNodes: number;
  readonly landmineCount: number;
}
