/**
 * Cheap `.wikiwiz/telemetry.sqlite` access (`D010`, `WOS-64`).
 *
 * `ai.settings.get` / `ai.settings.update` and the disabled-auto-capture
 * `session-distiller` watermark path both need `telemetry_meta` rows **without** paying for a
 * full `WorkspaceRuntime.prepare()` (Git snapshot + derived index rebuild). This module resolves
 * the locked sidecar path straight from `.wikiwiz/config.yaml` and opens only the telemetry
 * database, so a settings read costs one small file read plus one SQLite open.
 *
 * `D008` canonical-vault rule: callers pass an already canonicalized primary-vault root, so
 * worktree sessions never fragment their settings or watermarks.
 *
 * **`D012` / `WOS-83`:** {@link createWorkspaceSessionCoverageStore} backs the Host
 * `SessionGuardrailLedger` with the locked `telemetry_meta`
 * `guardrail_coverage:<workspaceId>:<sessionId>` rows (`WOS-81`), so `wikiwiz_check` coverage,
 * `postEditClean`, and the Two-Horizon rule read survive a Host restart immediately instead of being
 * re-derived by replaying zstd session JSONLs.
 */

import fs from "node:fs";
import path from "node:path";

import { parseWorkspaceManifest } from "@wikiwiz/core/parser/manifest.js";
import { openTelemetryStore } from "@wikiwiz/core/storage/telemetry-store.js";
import type {
  SessionGuardrailCoverageInput,
  SessionGuardrailCoverageRecord,
  TelemetryStore,
} from "@wikiwiz/core";

import { WORKSPACE_MANIFEST_RELATIVE_PATH } from "./vault.js";

/** One cheap, already-resolved telemetry sidecar (caller owns `close()`). */
export interface WorkspaceTelemetryHandle {
  /** Canonical `workspace.id` from the manifest (namespaces per-workspace meta keys). */
  readonly workspaceId: string;
  /** Absolute canonical workspace root. */
  readonly workspacePath: string;
  /** Open telemetry store; never a Git-backed snapshot. */
  readonly telemetryStore: TelemetryStore;
}

/**
 * Resolves the locked `storage.telemetry_store` path for one workspace root.
 *
 * Returns `null` when the manifest is absent/unreadable/invalid or the declared path escapes the
 * workspace root — a settings read must degrade to defaults, never throw at the RPC boundary.
 */
export function resolveWorkspaceTelemetryPath(workspacePath: string): string | null {
  const root = typeof workspacePath === "string" ? workspacePath.trim() : "";
  if (root.length === 0) {
    return null;
  }
  const absoluteRoot = path.resolve(root);
  const manifestPath = path.join(absoluteRoot, WORKSPACE_MANIFEST_RELATIVE_PATH);
  let raw: string;
  try {
    raw = fs.readFileSync(manifestPath, "utf8");
  } catch {
    return null;
  }
  const { manifest } = parseWorkspaceManifest(raw, {
    relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH,
  });
  if (manifest === null) {
    return null;
  }
  const declared = manifest.storage.telemetryStore;
  if (typeof declared !== "string" || declared.trim().length === 0) {
    return null;
  }
  const resolved = path.resolve(absoluteRoot, declared);
  const relative = path.relative(absoluteRoot, resolved);
  if (relative.length === 0 || relative.startsWith("..") || path.isAbsolute(relative)) {
    return null;
  }
  return resolved;
}

/**
 * Opens the workspace telemetry sidecar.
 *
 * The path is only reachable through a valid `.wikiwiz/config.yaml` that *declares* it inside the
 * workspace root, so creating a missing sidecar is exactly the bootstrap `openTelemetryStore`
 * performs for every other Host path (`D001` disposable, gitignored sidecar). A non-vault
 * directory can never reach this function and therefore never grows a stray SQLite file.
 */
export function openWorkspaceTelemetry(workspacePath: string): WorkspaceTelemetryHandle | null {
  const telemetryPath = resolveWorkspaceTelemetryPath(workspacePath);
  if (telemetryPath === null) {
    return null;
  }
  let raw: string;
  try {
    raw = fs.readFileSync(
      path.join(path.resolve(workspacePath), WORKSPACE_MANIFEST_RELATIVE_PATH),
      "utf8",
    );
  } catch {
    return null;
  }
  const { manifest } = parseWorkspaceManifest(raw, {
    relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH,
  });
  if (manifest === null) {
    return null;
  }
  try {
    return {
      workspaceId: manifest.workspace.id,
      workspacePath: path.resolve(workspacePath),
      telemetryStore: openTelemetryStore(telemetryPath),
    };
  } catch {
    return null;
  }
}

/**
 * Runs `read` against one workspace's telemetry store, closing it afterwards.
 *
 * Returns `null` when the sidecar cannot be opened or `read` throws — callers fall back to
 * defaults instead of failing a settings read or a distillation checkpoint.
 */
export function withWorkspaceTelemetry<T>(
  workspacePath: string,
  read: (handle: WorkspaceTelemetryHandle) => T,
): T | null {
  const handle = openWorkspaceTelemetry(workspacePath);
  if (handle === null) {
    return null;
  }
  try {
    return read(handle);
  } catch {
    return null;
  } finally {
    try {
      handle.telemetryStore.close();
    } catch {
      // Disposal must never mask the originating failure.
    }
  }
}

/** Reads one raw `telemetry_meta` value, or `null` when absent/unreadable. */
export function readTelemetryMetaValue(
  handle: WorkspaceTelemetryHandle,
  key: string,
): string | null {
  const row = handle.telemetryStore.database
    .prepare("SELECT value FROM telemetry_meta WHERE key = ?")
    .get(key) as { readonly value?: unknown } | undefined;
  return typeof row?.value === "string" ? row.value : null;
}

/** Upserts one raw `telemetry_meta` value. */
export function writeTelemetryMetaValue(
  handle: WorkspaceTelemetryHandle,
  key: string,
  value: string,
): void {
  handle.telemetryStore.database
    .prepare(
      "INSERT INTO telemetry_meta (key, value) VALUES (?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(key, value);
}

/* ---------------------------------------------------------------------------------------------- */
/* `D012` / `WOS-83`: SQLite-backed `SessionGuardrailLedger` coverage                               */
/* ---------------------------------------------------------------------------------------------- */

/**
 * The field-specific coverage patch the ledger sends (`D012`, `WOS-81` contract).
 *
 * Deliberately **not** a pre-merged record: `TelemetryStore.upsertSessionGuardrailCoverage` owns the
 * merge rules, and the two layers would disagree about `pendingEditPaths` if the Host merged first.
 * - `coveredPaths` / `coveredScopes` / `inspectedNodeIds` are unioned into the stored row.
 * - `pendingEditPaths` **replaces** the stored list (so a passing post-edit check can shrink it).
 * - `postEditClean` is derived from `pendingEditPaths` unless supplied explicitly.
 * - `horizonRuleRead` is sticky: once `true` it can never be revoked by a later upsert.
 */
export type SessionGuardrailCoveragePatch = Omit<
  SessionGuardrailCoverageInput,
  "workspaceId" | "sessionId"
>;

/**
 * Narrow port the `SessionGuardrailLedger` depends on, so the gate never imports SQLite directly and
 * offline tests can inject a plain in-memory double.
 */
export interface SessionGuardrailCoverageStore {
  /** Reads the persisted row for one session key (`null` when this session has none). */
  readCoverage(sessionKey: string): SessionGuardrailCoverageRecord | null;
  /** Applies one field-specific patch. Never throws. */
  writeCoverage(sessionKey: string, patch: SessionGuardrailCoveragePatch): void;
  /** Closes the cached SQLite handle (idempotent). */
  close(): void;
}

/**
 * Opens a lazily-initialized, never-throwing `SessionGuardrailCoverageStore` for one workspace root.
 *
 * Creation performs no I/O, so a Host that never exercises the gate never creates a sidecar. The
 * first read/write opens `.wikiwiz/telemetry.sqlite` once and keeps it open for the process
 * lifetime; a directory that is not a vault (or a `@wikiwiz/core` that predates `WOS-81`) degrades
 * to a no-op store that simply reports "no row", which leaves JSONL hydration in charge.
 */
export function createWorkspaceSessionCoverageStore(
  workspacePath: string,
): SessionGuardrailCoverageStore {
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

  return {
    readCoverage(sessionKey: string): SessionGuardrailCoverageRecord | null {
      const sessionId = typeof sessionKey === "string" ? sessionKey.trim() : "";
      if (sessionId.length === 0) {
        return null;
      }
      try {
        const resolved = resolveHandle();
        if (resolved === null) {
          return null;
        }
        const read = resolved.telemetryStore.getSessionGuardrailCoverage;
        if (typeof read !== "function") {
          return null;
        }
        return read.call(resolved.telemetryStore, resolved.workspaceId, sessionId) ?? null;
      } catch {
        return null;
      }
    },

    writeCoverage(sessionKey: string, patch: SessionGuardrailCoveragePatch): void {
      const sessionId = typeof sessionKey === "string" ? sessionKey.trim() : "";
      if (sessionId.length === 0) {
        return;
      }
      try {
        const resolved = resolveHandle();
        if (resolved === null) {
          return;
        }
        const write = resolved.telemetryStore.upsertSessionGuardrailCoverage;
        if (typeof write !== "function") {
          return;
        }
        write.call(resolved.telemetryStore, {
          ...patch,
          workspaceId: resolved.workspaceId,
          sessionId,
        });
      } catch {
        // A disposable sidecar failure must never break the guardrail gate.
      }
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
