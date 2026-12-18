/**
 * Offline `PostToolUse` activity recorder (`D015`, `WOS-100`).
 *
 * Every `PostToolUse` hook is a fresh subprocess, so the only way a later `Stop` knows what the turn
 * touched is to persist it immediately: one `capture_checkpoint:<workspaceId>:<sessionId>` row in
 * `.wikiwiz/telemetry.sqlite`.
 *
 * Budget: `< 15ms`, **zero** network calls (`D014`). It opens only the declared telemetry sidecar,
 * merges one path or one commit SHA into the existing record, and returns. It never touches Git,
 * the derived index, or a model route.
 */

import type { SessionCaptureCheckpointRecord } from "@wikiwiz/core";

import {
  createWorkspaceCaptureCheckpointStore,
  mergeCaptureCheckpoint,
  resolveCaptureSessionKey,
} from "./checkpoint.js";
import type { CaptureCheckpointStore } from "./checkpoint.js";
import { readWorkspaceManifestAt } from "../git-sync.js";

/** One `PostToolUse` observation. */
export interface PostToolUseActivityInput {
  /** Canonical primary-vault root. */
  readonly workspacePath: string;
  /** Harness session identifier; blank mirrors onto `session:active`. */
  readonly sessionId?: string;
  /** Explicit `workspace.id` (skips the manifest read in tests). */
  readonly workspaceId?: string;
  /** Vault-relative path the tool read/wrote (`./`-prefixed and Windows separators are normalized). */
  readonly path?: string;
  /** Git commit SHA observed after a commit-shaped tool call. */
  readonly commitSha?: string;
  /** Injectable store (tests / a host that already holds the sidecar open). */
  readonly store?: CaptureCheckpointStore;
  readonly at?: string;
}

/** Normalizes one vault-relative path (`""` when unusable). */
export function normalizeActivityPath(raw: string | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length === 0) {
    return "";
  }
  const normalized = trimmed
    .replace(/\\/gu, "/")
    .replace(/^\.\//u, "")
    .replace(/\/{2,}/gu, "/");
  if (normalized.length === 0 || normalized.startsWith("/") || normalized.includes("..")) {
    return "";
  }
  return normalized;
}

/** Normalizes one Git object id (`""` when it is not a plausible SHA). */
export function normalizeActivityCommitSha(raw: string | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return /^[0-9a-f]{7,64}$/iu.test(trimmed) ? trimmed.toLowerCase() : "";
}

/**
 * Merges one `PostToolUse` observation into the session's capture checkpoint.
 *
 * Returns the updated record, or `null` when there is nothing to record or no readable sidecar
 * (a non-vault directory must never grow a stray SQLite file).
 */
export function recordPostToolUseActivity(
  input: PostToolUseActivityInput,
): SessionCaptureCheckpointRecord | null {
  const relativePath = normalizeActivityPath(input.path);
  const commitSha = normalizeActivityCommitSha(input.commitSha);
  if (relativePath.length === 0 && commitSha.length === 0) {
    return null;
  }

  const workspaceId =
    input.workspaceId?.trim() ||
    readWorkspaceManifestAt(input.workspacePath)?.workspace.id ||
    "";
  if (workspaceId.length === 0) {
    return null;
  }

  const sessionId = resolveCaptureSessionKey(input.sessionId);
  const ownedStore = input.store === undefined;
  const store = input.store ?? createWorkspaceCaptureCheckpointStore(input.workspacePath);
  try {
    const current = store.read(workspaceId, sessionId);
    const merged = mergeCaptureCheckpoint(current, {
      workspaceId,
      sessionId,
      ...(relativePath.length > 0 ? { editedPaths: [relativePath] } : {}),
      ...(commitSha.length > 0 ? { committedShas: [commitSha] } : {}),
      ...(input.at !== undefined ? { updatedAt: input.at } : {}),
    });
    store.write(merged);
    return merged;
  } finally {
    if (ownedStore) {
      try {
        store.close();
      } catch {
        // Disposal must never break a hook.
      }
    }
  }
}
