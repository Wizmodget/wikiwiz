/**
 * Capture-checkpoint stamping for knowledge-writing tools (`D015`, `WOS-100`).
 *
 * `wikiwiz_capture` and `proposals_submit` are the two ways an agent records knowledge. When one of
 * them succeeds, the turn has already been captured, so the `Stop` hook must never nag it again for
 * the same tree state. This module writes that fact into the session's SQLite checkpoint: the node
 * IDs it captured/proposed plus the `(headSha, dirtyDiffDigest)` of the tree at capture time.
 *
 * The transcript sequence is deliberately left `null`: a tool call cannot know it, and a tree-only
 * stamp satisfies any sequence for the same tree (`isCaptureCheckpointSatisfied`).
 */

import type { SessionCaptureCheckpointRecord } from "@wikiwiz/core";

import {
  createWorkspaceCaptureCheckpointStore,
  mergeCaptureCheckpoint,
  resolveCaptureSessionKey,
} from "./checkpoint.js";
import type { CaptureCheckpointStore } from "./checkpoint.js";
import {
  readHeadSha,
  readWorkspaceManifestAt,
  readWorktreeDiffDigest,
} from "../git-sync.js";

/** One capture/proposal stamp request. */
export interface StampCaptureCheckpointInput {
  /** Canonical primary-vault root. */
  readonly workspacePath: string;
  /** Harness session identifier; blank mirrors onto `session:active`. */
  readonly sessionId?: string;
  /** Explicit `workspace.id` (skips the manifest read in tests). */
  readonly workspaceId?: string;
  readonly capturedNodeIds?: readonly string[];
  readonly proposedNodeIds?: readonly string[];
  /** Injectable store (tests / a host that already holds the sidecar open). */
  readonly store?: CaptureCheckpointStore;
  /** Skip the Git digest read (tests that only assert the node-ID stamp). */
  readonly skipGitState?: boolean;
  readonly at?: string;
}

/**
 * Stamps one capture/proposal onto the session checkpoint.
 *
 * Never throws: an unreadable manifest, an unwritable sidecar, or a non-Git vault simply leaves the
 * checkpoint untouched (the `Stop` hook then behaves as if nothing was captured, which is safe).
 */
export function stampCaptureCheckpoint(
  input: StampCaptureCheckpointInput,
): SessionCaptureCheckpointRecord | null {
  const capturedNodeIds = (input.capturedNodeIds ?? []).filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  const proposedNodeIds = (input.proposedNodeIds ?? []).filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  if (capturedNodeIds.length === 0 && proposedNodeIds.length === 0) {
    return null;
  }

  const workspaceId =
    input.workspaceId?.trim() || readWorkspaceManifestAt(input.workspacePath)?.workspace.id || "";
  if (workspaceId.length === 0) {
    return null;
  }

  const sessionId = resolveCaptureSessionKey(input.sessionId);
  const skipGitState = input.skipGitState === true;
  const headSha = skipGitState ? undefined : readHeadSha(input.workspacePath);
  const dirtyDiffDigest = skipGitState ? undefined : readWorktreeDiffDigest(input.workspacePath);

  const ownedStore = input.store === undefined;
  const store = input.store ?? createWorkspaceCaptureCheckpointStore(input.workspacePath);
  try {
    const current = store.read(workspaceId, sessionId);
    const merged = mergeCaptureCheckpoint(current, {
      workspaceId,
      sessionId,
      ...(capturedNodeIds.length > 0 ? { capturedNodeIds } : {}),
      ...(proposedNodeIds.length > 0 ? { proposedNodeIds } : {}),
      ...(headSha !== undefined ? { lastCheckedHeadSha: headSha } : {}),
      ...(dirtyDiffDigest !== undefined ? { lastCheckedDiffDigest: dirtyDiffDigest } : {}),
      ...(input.at !== undefined ? { updatedAt: input.at } : {}),
    });
    return store.write(merged);
  } catch {
    return null;
  } finally {
    if (ownedStore) {
      try {
        store.close();
      } catch {
        // Disposal must never break a tool call.
      }
    }
  }
}
