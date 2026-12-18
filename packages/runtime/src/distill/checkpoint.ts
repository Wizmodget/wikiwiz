/**
 * SQLite-backed `SessionCaptureCheckpoint` access (`D015`, `WOS-100`).
 *
 * A harness `Stop` / `PostToolUse` hook runs as a short-lived subprocess, so the knowledge it
 * accumulates (edited paths, landed commits, captured/proposed node IDs, the last checked
 * `(headSha, dirtyDiffDigest, transcriptSeq)`) cannot live in memory. It persists as one row in
 * `<nodesDir>/../.wikiwiz/telemetry.sqlite` under
 * `capture_checkpoint:<workspaceId>:<sessionId>` (`SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX`).
 *
 * Two read/write paths, one shape:
 * 1. **First-class accessors** when the installed `@wikiwiz/core` implements
 *    `getSessionCaptureCheckpoint` / `upsertSessionCaptureCheckpoint` (the optional contract
 *    accessors).
 * 2. **Raw `telemetry_meta` fallback** against the same table, so a store that predates those
 *    accessors still persists and rehydrates the exact same record.
 *
 * The workspace-keyed store (`createWorkspaceCaptureCheckpointStore`) opens only the declared
 * telemetry sidecar (no Git snapshot, no derived index rebuild), which keeps
 * {@link recordPostToolUseActivity} inside its `< 15ms` budget.
 */

import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  formatSessionCaptureCheckpointMetaKey,
  normalizeSessionCaptureCheckpointRecord,
  parseSessionCaptureCheckpoint,
  serializeSessionCaptureCheckpoint,
} from "@wikiwiz/core";
import type {
  SessionCaptureCheckpointInput,
  SessionCaptureCheckpointRecord,
  TelemetryStoreContract,
} from "@wikiwiz/core";

import { openWorkspaceTelemetry } from "../telemetry.js";
import type { WorkspaceTelemetryHandle } from "../telemetry.js";

/**
 * Session key used when a harness hook payload carries no stable session ID (`D015`).
 *
 * Mirrors posture, not identity: every hook in that harness shares one "active session" row so a
 * `PostToolUse` write is still visible to the `Stop` evaluator that runs in a later process.
 */
export const ACTIVE_CAPTURE_SESSION_ID = "session:active" as const;

/** Resolves the checkpoint session key, falling back to `session:active` for blank payloads. */
export function resolveCaptureSessionKey(value: string | null | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : ACTIVE_CAPTURE_SESSION_ID;
}

/** Structural view of the telemetry store this module needs (no SQLite import required). */
export interface CaptureCheckpointTelemetry {
  readonly getSessionCaptureCheckpoint?: TelemetryStoreContract["getSessionCaptureCheckpoint"];
  readonly upsertSessionCaptureCheckpoint?: TelemetryStoreContract["upsertSessionCaptureCheckpoint"];
  /** Present on `SqlTelemetryStore`; absent on a store-only double. */
  readonly database?: DatabaseSync;
}

/** Narrow port so the `Stop` / `PostToolUse` evaluators never import SQLite directly. */
export interface CaptureCheckpointStore {
  read(workspaceId: string, sessionId: string): SessionCaptureCheckpointRecord | null;
  write(input: SessionCaptureCheckpointInput): SessionCaptureCheckpointRecord | null;
  /** Closes the cached sidecar handle (idempotent). */
  close(): void;
}

/**
 * Merges one checkpoint patch into the current record.
 *
 * Arrays union (so a burst of `PostToolUse` writes never loses a path), `lastChecked*` scalars are
 * last-write-wins, and `lastStopPromptedAt` / `stopPromptCount` keep the highest observed values so
 * the anti-nag guard can never be reset by a later patch that omits them.
 */
export function mergeCaptureCheckpoint(
  current: SessionCaptureCheckpointRecord | null,
  patch: SessionCaptureCheckpointInput,
): SessionCaptureCheckpointRecord {
  const base =
    current ??
    normalizeSessionCaptureCheckpointRecord({
      workspaceId: patch.workspaceId,
      sessionId: patch.sessionId,
    });
  const promptCount =
    patch.stopPromptCount !== undefined
      ? Math.max(0, Math.trunc(patch.stopPromptCount))
      : base.stopPromptCount;
  return normalizeSessionCaptureCheckpointRecord({
    workspaceId: patch.workspaceId,
    sessionId: patch.sessionId,
    editedPaths: [...base.editedPaths, ...(patch.editedPaths ?? [])],
    committedShas: [...base.committedShas, ...(patch.committedShas ?? [])],
    capturedNodeIds: [...base.capturedNodeIds, ...(patch.capturedNodeIds ?? [])],
    proposedNodeIds: [...base.proposedNodeIds, ...(patch.proposedNodeIds ?? [])],
    lastCheckedHeadSha:
      patch.lastCheckedHeadSha !== undefined ? patch.lastCheckedHeadSha : base.lastCheckedHeadSha,
    lastCheckedDiffDigest:
      patch.lastCheckedDiffDigest !== undefined
        ? patch.lastCheckedDiffDigest
        : base.lastCheckedDiffDigest,
    lastCheckedTranscriptSeq:
      patch.lastCheckedTranscriptSeq !== undefined
        ? patch.lastCheckedTranscriptSeq
        : base.lastCheckedTranscriptSeq,
    lastStopPromptedAt:
      patch.lastStopPromptedAt !== undefined && patch.lastStopPromptedAt !== null
        ? patch.lastStopPromptedAt
        : base.lastStopPromptedAt,
    stopPromptCount: promptCount,
    ...(patch.updatedAt !== undefined ? { updatedAt: patch.updatedAt } : {}),
  });
}

/** Builds the `Stop`-prompt patch: stamps the checked triple and increments the anti-nag counter. */
export function buildStopPromptPatch(input: {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly headSha: string | null;
  readonly dirtyDiffDigest: string | null;
  readonly transcriptSeq: number | null;
  readonly current?: SessionCaptureCheckpointRecord | null;
  readonly at?: string;
}): SessionCaptureCheckpointInput {
  return {
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    lastCheckedHeadSha: input.headSha,
    lastCheckedDiffDigest: input.dirtyDiffDigest,
    lastCheckedTranscriptSeq: input.transcriptSeq,
    lastStopPromptedAt: input.at ?? new Date().toISOString(),
    stopPromptCount: (input.current?.stopPromptCount ?? 0) + 1,
  };
}

/** Builds the capture/proposal stamp applied by `wikiwiz_capture` and `proposals_submit`. */
export function buildCaptureStampPatch(input: {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly capturedNodeIds?: readonly string[];
  readonly proposedNodeIds?: readonly string[];
  readonly headSha?: string | null;
  readonly dirtyDiffDigest?: string | null;
  readonly transcriptSeq?: number | null;
  readonly at?: string;
}): SessionCaptureCheckpointInput {
  return {
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    ...(input.capturedNodeIds !== undefined ? { capturedNodeIds: input.capturedNodeIds } : {}),
    ...(input.proposedNodeIds !== undefined ? { proposedNodeIds: input.proposedNodeIds } : {}),
    ...(input.headSha !== undefined ? { lastCheckedHeadSha: input.headSha } : {}),
    ...(input.dirtyDiffDigest !== undefined
      ? { lastCheckedDiffDigest: input.dirtyDiffDigest }
      : {}),
    ...(input.transcriptSeq !== undefined ? { lastCheckedTranscriptSeq: input.transcriptSeq } : {}),
    ...(input.at !== undefined ? { updatedAt: input.at } : {}),
  };
}

const CAPTURE_CHECKPOINT_UPSERT_SQL =
  "INSERT INTO telemetry_meta (key, value) VALUES (?, ?) " +
  "ON CONFLICT(key) DO UPDATE SET value = excluded.value";

function readRawCheckpoint(
  database: DatabaseSync,
  workspaceId: string,
  sessionId: string,
): SessionCaptureCheckpointRecord | null {
  const key = formatSessionCaptureCheckpointMetaKey(workspaceId, sessionId);
  const row = database.prepare("SELECT value FROM telemetry_meta WHERE key = ?").get(key) as
    | { readonly value?: unknown }
    | undefined;
  return typeof row?.value === "string" ? parseSessionCaptureCheckpoint(row.value) : null;
}

function writeRawCheckpoint(
  database: DatabaseSync,
  record: SessionCaptureCheckpointRecord,
): void {
  database
    .prepare(CAPTURE_CHECKPOINT_UPSERT_SQL)
    .run(formatSessionCaptureCheckpointMetaKey(record.workspaceId, record.sessionId), JSON.stringify(record));
}

/**
 * Wraps one already-open telemetry store as a {@link CaptureCheckpointStore}.
 *
 * Prefers the first-class contract accessors and falls back to `telemetry_meta` SQL, so the same
 * caller works against a full `TelemetryStore`, an older store, or an in-memory test double.
 */
export function createTelemetryCaptureCheckpointStore(
  telemetry: CaptureCheckpointTelemetry | null | undefined,
): CaptureCheckpointStore {
  const canUseAccessors =
    telemetry !== null &&
    telemetry !== undefined &&
    typeof telemetry.getSessionCaptureCheckpoint === "function" &&
    typeof telemetry.upsertSessionCaptureCheckpoint === "function";
  const database = telemetry?.database;

  return {
    read(workspaceId: string, sessionId: string): SessionCaptureCheckpointRecord | null {
      if (workspaceId.trim().length === 0 || sessionId.trim().length === 0) {
        return null;
      }
      try {
        if (canUseAccessors) {
          return (
            telemetry.getSessionCaptureCheckpoint!.call(telemetry, workspaceId, sessionId) ?? null
          );
        }
        return database !== undefined ? readRawCheckpoint(database, workspaceId, sessionId) : null;
      } catch {
        return null;
      }
    },

    write(input: SessionCaptureCheckpointInput): SessionCaptureCheckpointRecord | null {
      const record = normalizeSessionCaptureCheckpointRecord(input);
      try {
        if (canUseAccessors) {
          return telemetry.upsertSessionCaptureCheckpoint!.call(telemetry, record);
        }
        if (database === undefined) {
          return null;
        }
        writeRawCheckpoint(database, record);
        return record;
      } catch {
        // A disposable sidecar failure must never break a tool call or a hook.
        return null;
      }
    },

    close(): void {
      // The caller owns the telemetry store's lifetime.
    },
  };
}

/**
 * Opens (lazily) the declared `.wikiwiz/telemetry.sqlite` sidecar for one workspace root.
 *
 * Creation performs no I/O: a workspace whose `Stop` hook never fires never grows a sidecar, and a
 * non-vault directory degrades to a no-op store that reports "no row".
 */
export function createWorkspaceCaptureCheckpointStore(workspacePath: string): CaptureCheckpointStore {
  let handle: WorkspaceTelemetryHandle | null = null;
  let opened = false;

  const resolveHandle = (): WorkspaceTelemetryHandle | null => {
    if (opened) {
      return handle;
    }
    opened = true;
    try {
      handle = openWorkspaceTelemetry(workspacePath);
    } catch {
      handle = null;
    }
    return handle;
  };

  const resolveStore = (): CaptureCheckpointStore | null => {
    const resolved = resolveHandle();
    if (resolved === null) {
      return null;
    }
    return createTelemetryCaptureCheckpointStore(resolved.telemetryStore);
  };

  return {
    read(workspaceId: string, sessionId: string): SessionCaptureCheckpointRecord | null {
      const store = resolveStore();
      if (store === null) {
        return null;
      }
      return store.read(workspaceId, sessionId);
    },

    write(input: SessionCaptureCheckpointInput): SessionCaptureCheckpointRecord | null {
      const store = resolveStore();
      if (store === null) {
        return null;
      }
      return store.write(input);
    },

    close(): void {
      const resolved = handle;
      handle = null;
      opened = false;
      if (resolved === null) {
        return;
      }
      try {
        resolved.telemetryStore.close();
      } catch {
        // Disposal must never mask the originating failure.
      }
    },
  };
}

/** `true` when `.wikiwiz/telemetry.sqlite` exists for this workspace root. */
export function hasCaptureCheckpointSidecar(workspacePath: string): boolean {
  try {
    return fs.existsSync(path.join(workspacePath, ".wikiwiz", "telemetry.sqlite"));
  } catch {
    return false;
  }
}
