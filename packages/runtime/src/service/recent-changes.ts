/**
 * Two-Tier Undo & Unified `Recent changes` RPC Service (`D018` §4, `D019` §5, `WOS-133`).
 *
 * Implements the three `changes.*` Sprint 15 RPC handlers (`Sprint15RpcMethodMap` in
 * `packages/runtime/src/contracts.ts`):
 * - `changes.listRecent`
 * - `changes.undo`
 * - `changes.askNextTime`
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_APPROVAL_PRESET,
  isApprovalCategory,
  isApprovalCategoryAction,
  openRecentChangesStore,
  parseWorkspaceManifest,
} from "@wikiwiz/core";
import type {
  ApprovalCategoryAction,
  ApprovalSettingsConfig,
  ProposalUndoReceipt,
  RecentChangeReceipt,
  RecentChangesStore,
  RecordRecentChangeInput,
  WorkspaceManifest,
} from "@wikiwiz/core";

import type {
  ChangesAskNextTimeParams,
  ChangesAskNextTimeResult,
  ChangesListRecentParams,
  ChangesListRecentResult,
  ChangesUndoParams,
  ChangesUndoResult,
  ChangesUndoSweepFileOutcome,
  ChangesUndoSweepParams,
  ChangesUndoSweepResult,
  WikiWizHostService,
} from "../contracts.js";
import { conflict, notFound, validationError } from "../errors.js";
import {
  commitWikiChanges,
  inspectGitCommitSafety,
  QuietBackgroundCommitQueue,
} from "../git-sync.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import {
  readManifestExtendedFields,
  resolveVaultLocation,
  updateManifestExtendedSections,
  WORKSPACE_MANIFEST_RELATIVE_PATH,
} from "../vault.js";
import type { ResolveStorageHomeOptions } from "../vault.js";
import {
  deleteVaultMarkdown,
  readVaultMarkdown,
  resolveVaultWriteTarget,
  writeVaultMarkdown,
  writeVaultMarkdownWithReceipt,
} from "../write.js";
import { getSharedBackgroundCommitQueue } from "./storage.js";

export interface RecentChangesServiceOptions extends ResolveStorageHomeOptions {
  readonly queue?: QuietBackgroundCommitQueue;
  readonly refreshRuntime?: (workspacePath: string) => WorkspaceRuntime;
  readonly author?: { readonly name: string; readonly email: string };
}

function resolveRequestedWorkspacePath(
  target: WorkspaceRuntime | string | undefined,
  paramsWorkspacePath: string | undefined,
): string {
  if (typeof paramsWorkspacePath === "string" && paramsWorkspacePath.trim().length > 0) {
    return path.resolve(paramsWorkspacePath.trim());
  }
  if (typeof target === "string" && target.trim().length > 0) {
    return path.resolve(target.trim());
  }
  if (target !== undefined && typeof target === "object" && "workspacePath" in target) {
    return path.resolve(target.workspacePath);
  }
  throw validationError("changes RPC requires a workspacePath.");
}

function readVaultManifest(vaultRoot: string): WorkspaceManifest {
  const manifestPath = path.join(vaultRoot, WORKSPACE_MANIFEST_RELATIVE_PATH);
  let raw: string;
  try {
    raw = fs.readFileSync(manifestPath, "utf8");
  } catch {
    throw validationError(
      "changes RPC requires an initialized WikiWiz vault (.wikiwiz/config.yaml).",
      { vaultRoot },
    );
  }
  const parsed = parseWorkspaceManifest(raw, { relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH });
  if (parsed.manifest === null) {
    throw validationError("Workspace manifest (.wikiwiz/config.yaml) is invalid.", {
      vaultRoot,
      diagnostics: parsed.diagnostics,
    });
  }
  return parsed.manifest;
}

function resolveStagingDbPath(vaultRoot: string, manifest: WorkspaceManifest): string {
  const rel = manifest.storage.stagingStore || ".wikiwiz/staging.sqlite";
  return path.resolve(vaultRoot, rel);
}

function startOfUtcDayIso(now = new Date()): string {
  const utc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  return utc.toISOString();
}

/**
 * Writes a Markdown update atomically, persists a durable `recent_changes` receipt with
 * `beforeMarkdown` (`auto_saved_receipts_persist_before_markdown: true`), and queues a quiet-window
 * isolated-index background commit when the vault uses `managed-separate` or `auto-background`.
 */
export function recordVaultWriteAndQueueBackgroundSync(input: {
  readonly workspacePath: string;
  readonly markdown: string;
  readonly receipt: Omit<RecordRecentChangeInput, "relativePath" | "beforeMarkdown" | "afterMarkdown"> & {
    readonly targetRelativePath: string;
  };
  readonly options?: RecentChangesServiceOptions;
}): RecentChangeReceipt {
  const location = resolveVaultLocation(input.workspacePath, input.options);
  const manifest = readVaultManifest(location.vaultRoot);
  const target = resolveVaultWriteTarget(
    location.vaultRoot,
    manifest,
    input.receipt.targetRelativePath,
  );
  const stagingDbPath = resolveStagingDbPath(location.vaultRoot, manifest);
  const store = openRecentChangesStore(stagingDbPath);
  let receipt: RecentChangeReceipt;
  try {
    const { targetRelativePath: _omitPath, ...restReceipt } = input.receipt;
    receipt = writeVaultMarkdownWithReceipt(target, input.markdown, store, restReceipt);
  } finally {
    store.close();
  }

  const inRepoHistoryMode =
    location.binding?.inRepoHistoryMode ??
    readManifestExtendedFields(location.vaultRoot).storageConfig?.inRepoHistoryMode;

  const shouldBackgroundCommit =
    location.mode === "managed-separate" || inRepoHistoryMode === "auto-background";
  if (shouldBackgroundCommit) {
    const queue = input.options?.queue ?? getSharedBackgroundCommitQueue();
    queue.enqueue({
      vaultPath: location.vaultRoot,
      manifest,
      relativePath: target.relativePath,
      changeId: receipt.changeId,
      stagingDbPath,
      ...(input.options?.author !== undefined ? { author: input.options.author } : {}),
    });
  }

  return receipt;
}

export function changesListRecent(
  target: WorkspaceRuntime | string | undefined,
  params: ChangesListRecentParams,
  signal?: AbortSignal,
  options: RecentChangesServiceOptions = {},
): ChangesListRecentResult {
  assertNotAborted(signal);
  const requested = resolveRequestedWorkspacePath(target, params?.workspacePath);
  const location = resolveVaultLocation(requested, options);
  const manifest = readVaultManifest(location.vaultRoot);
  const stagingDbPath = resolveStagingDbPath(location.vaultRoot, manifest);

  const store = openRecentChangesStore(stagingDbPath);
  try {
    const items = store.listChanges({
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
      ...(params.nodeId !== undefined ? { nodeId: params.nodeId } : {}),
      ...(params.tier !== undefined ? { tier: params.tier } : {}),
      ...(params.category !== undefined ? { category: params.category } : {}),
      ...(params.origin !== undefined ? { origin: params.origin } : {}),
      ...(params.includeUndone !== undefined ? { includeUndone: params.includeUndone } : {}),
      ...(params.sinceIso !== undefined ? { sinceIso: params.sinceIso } : {}),
    });
    const allForCount = store.listChanges({
      limit: 500,
      ...(params.nodeId !== undefined ? { nodeId: params.nodeId } : {}),
      ...(params.tier !== undefined ? { tier: params.tier } : {}),
      ...(params.category !== undefined ? { category: params.category } : {}),
      ...(params.origin !== undefined ? { origin: params.origin } : {}),
      ...(params.includeUndone !== undefined ? { includeUndone: params.includeUndone } : {}),
      ...(params.sinceIso !== undefined ? { sinceIso: params.sinceIso } : {}),
    });
    const autoSavedTodayCount = store.countAutoSavedSince(startOfUtcDayIso());

    return {
      workspaceId: manifest.workspace.id,
      items,
      totalCount: allForCount.length,
      autoSavedTodayCount,
    };
  } finally {
    store.close();
  }
}

export function changesUndo(
  target: WorkspaceRuntime | string | undefined,
  params: ChangesUndoParams,
  signal?: AbortSignal,
  options: RecentChangesServiceOptions = {},
): ChangesUndoResult {
  assertNotAborted(signal);
  if (typeof params?.changeId !== "string" || params.changeId.trim().length === 0) {
    throw validationError("changes.undo requires a non-empty `changeId`.");
  }
  const changeId = params.changeId.trim();
  const requested = resolveRequestedWorkspacePath(target, params.workspacePath);
  const location = resolveVaultLocation(requested, options);
  const manifest = readVaultManifest(location.vaultRoot);
  const stagingDbPath = resolveStagingDbPath(location.vaultRoot, manifest);

  const store = openRecentChangesStore(stagingDbPath);
  let change: RecentChangeReceipt | null;
  try {
    change = store.getChange(changeId);
    if (change === null) {
      throw notFound(`Unknown change "${changeId}".`, { changeId });
    }
    if (change.undoneAt !== null) {
      throw conflict(`Change "${changeId}" has already been undone.`, {
        changeId,
        undoneAt: change.undoneAt,
      });
    }

    const queue = options.queue ?? getSharedBackgroundCommitQueue();
    const cancelledInQuietWindow = queue.cancelChange(
      location.vaultRoot,
      change.relativePath,
      change.changeId,
    );
    const createdMs = Date.parse(change.createdAt);
    const withinQuietWindow =
      cancelledInQuietWindow ||
      (change.gitCommitSha === null &&
        Number.isFinite(createdMs) &&
        Date.now() - createdMs <= queue.quietWindowMs);

    const writeTarget = resolveVaultWriteTarget(
      location.vaultRoot,
      manifest,
      change.relativePath,
    );
    const restoredPriorContent = change.beforeMarkdown !== null;
    if (change.beforeMarkdown !== null) {
      writeVaultMarkdown(writeTarget, change.beforeMarkdown);
      if (readVaultMarkdown(writeTarget) !== change.beforeMarkdown) {
        throw conflict("Restored Markdown verification failed.", {
          changeId,
          relativePath: writeTarget.relativePath,
        });
      }
    } else {
      deleteVaultMarkdown(writeTarget);
    }

    const undoneAt = new Date().toISOString();
    const updatedChange = store.markUndone(change.changeId, undoneAt);
    if (updatedChange === null) {
      throw notFound(`Unknown change "${changeId}".`, { changeId });
    }

    // Refresh index immediately so deleted net-new rules (e.g. landmines) stop firing in 0ms.
    if (options.refreshRuntime !== undefined) {
      options.refreshRuntime(location.vaultRoot);
    } else if (
      target !== undefined &&
      typeof target === "object" &&
      "prepare" in target &&
      typeof target.prepare === "function"
    ) {
      target.prepare(signal);
    }

    let restoreCommitSha: string | null = null;
    const mode: ProposalUndoReceipt["mode"] =
      withinQuietWindow && change.gitCommitSha === null ? "instant" : "durable-restore";

    const inRepoHistoryMode =
      location.binding?.inRepoHistoryMode ??
      readManifestExtendedFields(location.vaultRoot).storageConfig?.inRepoHistoryMode;
    const shouldCommitRestore =
      mode === "durable-restore" &&
      (location.mode === "managed-separate" || inRepoHistoryMode === "auto-background") &&
      inspectGitCommitSafety(location.vaultRoot).safe;

    if (shouldCommitRestore) {
      try {
        const committed = commitWikiChanges({
          workspacePath: location.vaultRoot,
          manifest,
          paths: [change.relativePath],
          includeExploratory: true,
          message: `undo: restore ${change.nodeId}`,
          ...(options.author !== undefined ? { author: options.author } : {}),
        });
        restoreCommitSha = committed.commitSha;
      } catch {
        // Non-fatal: the restored file is already safely written on disk.
      }
    }

    const receipt: ProposalUndoReceipt = {
      changeId: updatedChange.changeId,
      proposalId: updatedChange.proposalId ?? null,
      targetNodeId: updatedChange.nodeId,
      targetRelativePath: updatedChange.relativePath,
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
  } finally {
    store.close();
  }
}

export function changesAskNextTime(
  target: WorkspaceRuntime | string | undefined,
  params: ChangesAskNextTimeParams,
  signal?: AbortSignal,
  options: RecentChangesServiceOptions = {},
): ChangesAskNextTimeResult {
  assertNotAborted(signal);
  if (!isApprovalCategory(params?.category)) {
    throw validationError(`changes.askNextTime invalid \`category\`: ${String(params?.category)}`);
  }
  const action: ApprovalCategoryAction = params.action ?? "inbox";
  if (!isApprovalCategoryAction(action)) {
    throw validationError(
      `changes.askNextTime \`action\` must be "auto-save" or "inbox": ${String(action)}`,
    );
  }

  const requested = resolveRequestedWorkspacePath(target, params.workspacePath);
  const location = resolveVaultLocation(requested, options);
  readVaultManifest(location.vaultRoot);

  const currentApprovals = readManifestExtendedFields(location.vaultRoot).approvals;
  const nextSettings: ApprovalSettingsConfig = {
    preset: currentApprovals?.preset ?? DEFAULT_APPROVAL_PRESET,
    categoryOverrides: {
      ...(currentApprovals?.categoryOverrides ?? {}),
      [params.category]: action,
    },
  };

  updateManifestExtendedSections(location.vaultRoot, {
    approvals: nextSettings,
  });

  if (location.mode === "managed-separate") {
    try {
      if (inspectGitCommitSafety(location.vaultRoot).safe) {
        execFileSync("git", ["-C", location.vaultRoot, "add", WORKSPACE_MANIFEST_RELATIVE_PATH], {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        const status = execFileSync("git", ["-C", location.vaultRoot, "status", "--porcelain"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }).trim();
        if (status.length > 0) {
          execFileSync(
            "git",
            [
              "-C",
              location.vaultRoot,
              "-c",
              "commit.gpgsign=false",
              "commit",
              "-q",
              "-m",
              `wiki: update approval override for ${params.category}`,
            ],
            { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
          );
        }
      }
    } catch {
      // Manifest update on disk already succeeded.
    }
  }

  options.refreshRuntime?.(location.vaultRoot);

  return {
    updated: true,
    category: params.category,
    action,
    settings: nextSettings,
  };
}

/**
 * Looks up `recent_changes.undone_at` for a page of historical accepted proposals in a single
 * lightweight query without hydrating `before_markdown` / `after_markdown` blobs (`WOS-171`, `WOS-179`).
 *
 * Matches `node_id === targetNodeId` first so undoing a sibling archived-note receipt that shared
 * `proposal_id` never falsely flags the accepted proposal itself as undone.
 */
export function lookupRecentChangeUndoneAtByProposalIds(
  database: DatabaseSync | undefined,
  recentChangesStore: RecentChangesStore | undefined,
  proposals: readonly { readonly proposalId: string; readonly targetNodeId: string }[],
): ReadonlyMap<string, string | null> {
  const result = new Map<string, string | null>();
  if (proposals.length === 0) {
    return result;
  }

  const targetByProposalId = new Map<string, string>();
  for (const proposal of proposals) {
    if (proposal.proposalId.length === 0) {
      continue;
    }
    targetByProposalId.set(proposal.proposalId, proposal.targetNodeId);
    result.set(proposal.proposalId, null);
  }
  const proposalIds = [...targetByProposalId.keys()];
  if (proposalIds.length === 0) {
    return result;
  }

  const storeDb =
    recentChangesStore !== undefined &&
    typeof (recentChangesStore as unknown as { readonly database?: unknown }).database === "object" &&
    (recentChangesStore as unknown as { readonly database?: unknown }).database !== null
      ? (recentChangesStore as unknown as { readonly database: DatabaseSync }).database
      : undefined;
  const queryDb = storeDb ?? database;

  if (queryDb !== undefined) {
    try {
      const placeholders = proposalIds.map(() => "?").join(", ");
      const rows = queryDb
        .prepare(
          `SELECT proposal_id, node_id, undone_at
             FROM recent_changes
            WHERE proposal_id IN (${placeholders})
            ORDER BY created_at DESC, rowid DESC`,
        )
        .all(...proposalIds) as unknown as readonly {
        readonly proposal_id: string | null;
        readonly node_id: string;
        readonly undone_at: string | null;
      }[];

      const matchedExact = new Set<string>();
      for (const row of rows) {
        if (typeof row.proposal_id !== "string" || !targetByProposalId.has(row.proposal_id)) {
          continue;
        }
        const expectedNodeId = targetByProposalId.get(row.proposal_id);
        if (row.node_id === expectedNodeId) {
          if (!matchedExact.has(row.proposal_id)) {
            matchedExact.add(row.proposal_id);
            result.set(row.proposal_id, row.undone_at ?? null);
          }
        }
      }
      return result;
    } catch {
      // Fall through to store API fallback when a custom test double lacks `recent_changes`.
    }
  }

  if (recentChangesStore !== undefined && typeof recentChangesStore.listChanges === "function") {
    try {
      const changes = recentChangesStore.listChanges({ includeUndone: true, limit: 500 });
      const matchedExact = new Set<string>();
      for (const change of changes) {
        if (typeof change.proposalId !== "string" || !targetByProposalId.has(change.proposalId)) {
          continue;
        }
        const expectedNodeId = targetByProposalId.get(change.proposalId);
        if (change.nodeId === expectedNodeId && !matchedExact.has(change.proposalId)) {
          matchedExact.add(change.proposalId);
          result.set(change.proposalId, change.undoneAt ?? null);
        }
      }
    } catch {
      // Non-fatal: leave undoneAt as null when store lookup fails.
    }
  }

  return result;
}

/**
 * Reverses all non-undone `recent_changes` entries sharing `sweepRunId` in reverse chronological
 * order using their durable `before_markdown` receipts (`D018` / `D019` / `D023`, `WOS-206`).
 *
 * Enforces stale-head safety: if a file's current disk contents diverge from the Sweep's written
 * `after_markdown`, that entry is skipped with an error rather than clobbering newer edits.
 */
export function changesUndoSweep(
  target: WorkspaceRuntime | string | undefined,
  params: ChangesUndoSweepParams,
  signal?: AbortSignal,
  options: RecentChangesServiceOptions = {},
): ChangesUndoSweepResult {
  assertNotAborted(signal);
  if (typeof params?.sweepRunId !== "string" || params.sweepRunId.trim().length === 0) {
    throw validationError("changes.undoSweep requires a non-empty `sweepRunId`.");
  }
  const sweepRunId = params.sweepRunId.trim();
  const requested = resolveRequestedWorkspacePath(target, params.workspacePath);
  const location = resolveVaultLocation(requested, options);
  const manifest = readVaultManifest(location.vaultRoot);
  const stagingDbPath = resolveStagingDbPath(location.vaultRoot, manifest);

  const store = openRecentChangesStore(stagingDbPath);
  const outcomes: ChangesUndoSweepFileOutcome[] = [];
  const restoredPaths: string[] = [];
  let undoneCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let needsGitCommit = false;

  try {
    const queue = options.queue ?? getSharedBackgroundCommitQueue();
    const changes = store.listChangesBySweepRunId(sweepRunId, { includeUndone: true });
    const undoneAt = new Date().toISOString();

    for (const change of changes) {
      assertNotAborted(signal);
      if (change.undoneAt !== null) {
        outcomes.push({
          changeId: change.changeId,
          relativePath: change.relativePath,
          nodeId: change.nodeId,
          undone: false,
          restoredFrom: "skipped",
        });
        skippedCount += 1;
        continue;
      }

      try {
        const writeTarget = resolveVaultWriteTarget(
          location.vaultRoot,
          manifest,
          change.relativePath,
        );
        const currentDisk = readVaultMarkdown(writeTarget);
        if (change.afterMarkdown !== null && currentDisk !== change.afterMarkdown) {
          outcomes.push({
            changeId: change.changeId,
            relativePath: change.relativePath,
            nodeId: change.nodeId,
            undone: false,
            restoredFrom: "skipped",
            error:
              "Current file contents differ from this Sweep's written state — skipped to avoid overwriting newer edits.",
          });
          failedCount += 1;
          continue;
        }

        queue.cancelChange(location.vaultRoot, change.relativePath, change.changeId);
        if (change.gitCommitSha !== null) {
          needsGitCommit = true;
        }

        if (change.beforeMarkdown !== null) {
          writeVaultMarkdown(writeTarget, change.beforeMarkdown);
          if (readVaultMarkdown(writeTarget) !== change.beforeMarkdown) {
            throw conflict("Restored Markdown verification failed.", {
              changeId: change.changeId,
              relativePath: writeTarget.relativePath,
            });
          }
          store.markUndone(change.changeId, undoneAt);
          outcomes.push({
            changeId: change.changeId,
            relativePath: change.relativePath,
            nodeId: change.nodeId,
            undone: true,
            restoredFrom: "before-markdown",
          });
        } else {
          deleteVaultMarkdown(writeTarget);
          store.markUndone(change.changeId, undoneAt);
          outcomes.push({
            changeId: change.changeId,
            relativePath: change.relativePath,
            nodeId: change.nodeId,
            undone: true,
            restoredFrom: "deleted-new-file",
          });
        }
        restoredPaths.push(writeTarget.relativePath);
        undoneCount += 1;
      } catch (error) {
        outcomes.push({
          changeId: change.changeId,
          relativePath: change.relativePath,
          nodeId: change.nodeId,
          undone: false,
          restoredFrom: "skipped",
          error: error instanceof Error ? error.message : String(error),
        });
        failedCount += 1;
      }
    }

    if (undoneCount > 0) {
      if (options.refreshRuntime !== undefined) {
        options.refreshRuntime(location.vaultRoot);
      } else if (
        target !== undefined &&
        typeof target === "object" &&
        "prepare" in target &&
        typeof target.prepare === "function"
      ) {
        target.prepare(signal);
      }

      const inRepoHistoryMode =
        location.binding?.inRepoHistoryMode ??
        readManifestExtendedFields(location.vaultRoot).storageConfig?.inRepoHistoryMode;
      const shouldCommitRestore =
        needsGitCommit &&
        (location.mode === "managed-separate" || inRepoHistoryMode === "auto-background") &&
        inspectGitCommitSafety(location.vaultRoot).safe;

      if (shouldCommitRestore) {
        try {
          commitWikiChanges({
            workspacePath: location.vaultRoot,
            manifest,
            paths: [...new Set(restoredPaths)],
            includeExploratory: true,
            message: `undo: restore sweep ${sweepRunId}`,
            ...(options.author !== undefined ? { author: options.author } : {}),
          });
        } catch {
          // Non-fatal: restored Markdown files are already safely written on disk.
        }
      }
    }

    return {
      sweepRunId,
      undoneCount,
      skippedCount,
      failedCount,
      outcomes,
    };
  } finally {
    store.close();
  }
}

/** Alias for `changesUndoSweep` (`WOS-206`). */
export const undoSweepRun = changesUndoSweep;

/** Factory returning typed `changes.*` RPC handlers wired into `service/index.ts`. */
export function createRecentChangesRpcHandlers(
  runtimeFor: (params: { readonly workspacePath?: string }) => WorkspaceRuntime,
  options: RecentChangesServiceOptions = {},
): Pick<
  WikiWizHostService,
  "changes.listRecent" | "changes.undo" | "changes.askNextTime" | "changes.undoSweep"
> {
  return {
    "changes.listRecent": (params, context) =>
      changesListRecent(runtimeFor(params), params, context.signal, options),
    "changes.undo": (params, context) =>
      changesUndo(runtimeFor(params), params, context.signal, options),
    "changes.askNextTime": (params, context) =>
      changesAskNextTime(runtimeFor(params), params, context.signal, options),
    "changes.undoSweep": (params, context) =>
      changesUndoSweep(runtimeFor(params), params, context.signal, options),
  };
}
