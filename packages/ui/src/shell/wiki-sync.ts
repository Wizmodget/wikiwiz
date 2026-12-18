/**
 * Pure presentation helpers for Sprint 15 shell sync-error & connection indicators
 * (`D018`, `D021`, `D024`, `WOS-144`), plus deprecated `D015` manual-save helpers retained for
 * downstream import compatibility.
 */

import type {
  StorageGetStatusResult,
  SyncHealthState,
  UncommittedWikiFile,
  WorkspaceSummary,
} from "../contracts.js";
import { describeWorkspaceConnectionIndicator } from "../design-system/workspace-boundary.js";

const VALID_SYNC_HEALTH_STATES: ReadonlySet<string> = new Set([
  "idle",
  "syncing",
  "synced",
  "paused",
  "conflict",
]);

/**
 * Resolves the effective sync health state from live `storage.getStatus` or the workspace summary,
 * safely ignoring unmocked `{}` test responses.
 */
export function resolveEffectiveSyncHealth(
  workspace: WorkspaceSummary | null | undefined,
  storageStatus?: StorageGetStatusResult | null,
): SyncHealthState {
  if (
    storageStatus &&
    typeof storageStatus.syncHealth === "string" &&
    VALID_SYNC_HEALTH_STATES.has(storageStatus.syncHealth)
  ) {
    return storageStatus.syncHealth;
  }
  if (
    workspace &&
    typeof workspace.syncHealth === "string" &&
    VALID_SYNC_HEALTH_STATES.has(workspace.syncHealth)
  ) {
    return workspace.syncHealth;
  }
  return "idle";
}

/**
 * Error-only `[ Sync paused ]` visibility (`D018` §4, `D024` §3):
 * Hidden when sync is healthy, syncing, or idle; shown strictly on genuine failure (`paused` or `conflict`).
 */
export function isSyncPausedVisible(
  workspace: WorkspaceSummary | null | undefined,
  storageStatus?: StorageGetStatusResult | null,
): boolean {
  if (storageStatus?.hasConflict === true) {
    return true;
  }
  const health = resolveEffectiveSyncHealth(workspace, storageStatus);
  return health === "paused" || health === "conflict";
}

/**
 * Connected-only `[ N connected ]` count (`D021` §2, `D024` §3):
 * Counts unique connected peer projects for the active workspace; returns `0` when private.
 */
export function countConnectedPeerProjects(
  workspace: WorkspaceSummary | null | undefined,
  allWorkspaces?: readonly WorkspaceSummary[],
): number {
  return describeWorkspaceConnectionIndicator(workspace, allWorkspaces).edgeCount;
}

/** @deprecated `D018` retired manual header save chrome. Kept for barrel/test compatibility. */
export interface WikiSyncSummary {
  readonly total: number;
  readonly ratified: number;
  readonly exploratory: number;
}

/** @deprecated `D018` retired manual header save chrome. Kept for barrel/test compatibility. */
export const EMPTY_WIKI_SYNC_SUMMARY: WikiSyncSummary = {
  total: 0,
  ratified: 0,
  exploratory: 0,
};

/** @deprecated `D018` retired manual header save chrome. Kept for barrel/test compatibility. */
export function summarizeUncommittedWikiFiles(
  files: readonly UncommittedWikiFile[] | null | undefined,
): WikiSyncSummary {
  let ratified = 0;
  let exploratory = 0;
  for (const file of files ?? []) {
    if (file.category === "exploratory-note") {
      exploratory += 1;
    } else {
      ratified += 1;
    }
  }
  return { total: ratified + exploratory, ratified, exploratory };
}

/** @deprecated `D018` retired manual header save chrome. Kept for barrel/test compatibility. */
export function isWikiSyncPillVisible(summary: WikiSyncSummary): boolean {
  return summary.total > 0;
}

/** @deprecated `D018` retired manual header save chrome. Kept for barrel/test compatibility. */
export function selectWikiSyncVisibleFiles(
  files: readonly UncommittedWikiFile[],
  includeExploratory: boolean,
): readonly UncommittedWikiFile[] {
  if (includeExploratory) {
    return files;
  }
  return files.filter((file) => file.category !== "exploratory-note");
}

/** @deprecated `D018` retired manual header save chrome. Kept for barrel/test compatibility. */
export function selectWikiSyncCommitPaths(
  files: readonly UncommittedWikiFile[],
  includeExploratory: boolean,
): readonly string[] {
  return selectWikiSyncVisibleFiles(files, includeExploratory).map((file) => file.relativePath);
}

/** @deprecated `D018` retired manual header save chrome. Kept for barrel/test compatibility. */
export function previewWikiSyncFiles(
  files: readonly UncommittedWikiFile[],
  max = 6,
): { readonly shown: readonly UncommittedWikiFile[]; readonly overflowCount: number } {
  const limit = Math.max(1, Math.trunc(max));
  return {
    shown: files.slice(0, limit),
    overflowCount: Math.max(0, files.length - limit),
  };
}
