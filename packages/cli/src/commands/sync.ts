/**
 * `wikiwiz sync` — isolated-index `wiki/`-only Git commit (`D015`).
 *
 * Ratified and captured Markdown can pile up uncommitted in the primary checkout: the Inbox writes
 * `wiki/` files, `wikiwiz_capture` writes exploratory notes, and neither touches Git. `wikiwiz sync`
 * is the one-command answer, and it is deliberately *not* `git add` + `git commit`:
 *
 * - {@link commitWikiChanges} builds the commit from a throwaway `GIT_INDEX_FILE`, so uncommitted code
 *   edits in the same working tree are never staged, never committed, and never reverted.
 * - The new tree is published with a compare-and-swap `git update-ref` against the parent it read, so
 *   a concurrent landing aborts cleanly instead of overwriting it.
 * - It works in a detached primary checkout (this repository's own layout) because the update targets
 *   the canonical ref, not `HEAD`.
 *
 * `--dry-run` computes the exact file list and target ref without writing a commit object or moving
 * any ref, which is what a UI "1-click sync" preview needs.
 */

import {
  readWorkspaceManifestAt,
  WikiCommitError,
  commitWikiChanges,
  readUncommittedWikiFiles,
  resolveCanonicalWorkspaceRoot,
  resolveVaultLocation,
  WORKSPACE_MANIFEST_RELATIVE_PATH,
} from "@wikiwiz/runtime";
import type { StorageMode, UncommittedWikiFile, WorkspaceCommitWikiResult } from "@wikiwiz/runtime";
import { storageSyncNow } from "@wikiwiz/runtime/service/storage.js";

import { parseSyncArgs } from "../args.js";
import type { SyncArgs } from "../args.js";
import { jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";

/** JSON document printed by `wikiwiz sync --json`. */
export interface SyncReport extends WorkspaceCommitWikiResult {
  readonly workspacePath: string;
  readonly vaultPath?: string;
  readonly storageMode?: StorageMode;
  readonly nodesDir: string;
  /** Uncommitted `<nodesDir>/` files observed *before* the commit (post-commit: empty). */
  readonly observedUncommitted: readonly UncommittedWikiFile[];
  readonly backupSynced?: boolean;
  readonly conflictProposalIds?: readonly string[];
  readonly stashedChangeIds?: readonly string[];
}

export const SYNC_USAGE = `Usage: wikiwiz sync [options]

Commits ONLY uncommitted files under the workspace's nodes_dir (wiki/) using an isolated Git
index, leaving every other working-tree change untouched. Works in checked-out branches and in
detached primary checkouts.

Options:
  --workspace <dir>    Workspace root (default: current directory)
  --message <msg>      Commit subject (default: deterministic plain-English summary)
  --no-exploratory     Skip autonomous exploratory notes (commit ratified/edited docs only)
  --dry-run            Report the exact files and target ref without writing a commit object
  --json               Print exactly one SyncReport JSON document
  -h, --help           Show this help

Exit codes: 0 success / 1 not a git repo, moved ref, or runtime failure / 2 invalid arguments.
`;

function formatSyncReport(report: SyncReport): string {
  const lines: string[] = [
    `wikiwiz sync: ${report.dryRun ? "planned (dry-run)" : report.committed ? "committed" : "nothing to commit"}`,
    `  workspace: ${report.workspacePath}`,
    ...(report.vaultPath !== undefined && report.vaultPath !== report.workspacePath
      ? [`  vault (${report.storageMode ?? "managed-separate"}): ${report.vaultPath}`]
      : []),
    `  target ref: ${report.targetRef}`,
    ...(report.commitSha !== null ? [`  commit: ${report.commitSha}`] : []),
    `  files: ${report.committedPaths.length}`,
    ...report.committedPaths.slice(0, 12).map((file) => `    - ${file}`),
    ...(report.committedPaths.length > 12
      ? [`    (+${report.committedPaths.length - 12} more)`]
      : []),
    ...(report.skippedPaths.length > 0
      ? [`  skipped directories: ${report.skippedPaths.join(", ")}`]
      : []),
    ...(report.backupSynced ? ["  backup: synced"] : []),
    ...(report.conflictProposalIds !== undefined && report.conflictProposalIds.length > 0
      ? [`  conflicts staged in Inbox: ${report.conflictProposalIds.join(", ")}`]
      : []),
    `  summary: ${report.summary}`,
    "",
  ];
  return lines.join("\n");
}

/** Executes `wikiwiz sync` and returns its process exit code. */
export async function runSyncCommand(
  argv: readonly string[],
  io: CliStreams,
): Promise<number> {
  const args: SyncArgs = parseSyncArgs(argv, io.cwd);
  if (args.help) {
    io.stdout.write(SYNC_USAGE);
    return 0;
  }

  const location = resolveVaultLocation(args.workspaceRoot);
  const workspacePath =
    location.mode === "managed-separate"
      ? location.vaultRoot
      : resolveCanonicalWorkspaceRoot(args.workspaceRoot);
  if (workspacePath === null) {
    io.stderr.write(
      `wikiwiz sync: "${args.workspaceRoot}" is not an initialized WikiWiz vault (missing ${WORKSPACE_MANIFEST_RELATIVE_PATH})\n`,
    );
    return 1;
  }
  const manifest = readWorkspaceManifestAt(workspacePath);
  if (manifest === null) {
    io.stderr.write(
      `wikiwiz sync: ${workspacePath} has an unreadable ${WORKSPACE_MANIFEST_RELATIVE_PATH}\n`,
    );
    return 1;
  }

  const observedUncommitted = readUncommittedWikiFiles(workspacePath, manifest);
  let result: WorkspaceCommitWikiResult;
  try {
    result = commitWikiChanges({
      workspacePath,
      manifest,
      includeExploratory: args.includeExploratory,
      dryRun: args.dryRun,
      ...(args.message !== undefined ? { message: args.message } : {}),
    });
  } catch (error) {
    if (error instanceof WikiCommitError) {
      io.stderr.write(`wikiwiz sync: ${error.message}\n`);
      return 1;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.stderr.write(`wikiwiz sync: ${message}\n`);
    return 1;
  }

  let backupSynced = false;
  let conflictProposalIds: readonly string[] | undefined;
  let stashedChangeIds: readonly string[] | undefined;
  if (!args.dryRun && location.binding?.backup?.enabled && location.binding.backup.remoteUrl) {
    const syncOutcome = storageSyncNow(location.projectRoot, {
      workspacePath: location.projectRoot,
    });
    backupSynced = syncOutcome.pushed === true || syncOutcome.synced;
    conflictProposalIds = syncOutcome.conflictProposalIds;
    stashedChangeIds = syncOutcome.stashedChangeIds;
  }

  const report: SyncReport = {
    ...result,
    workspacePath: location.mode === "managed-separate" ? location.projectRoot : workspacePath,
    ...(location.mode === "managed-separate"
      ? { vaultPath: workspacePath, storageMode: location.mode }
      : {}),
    nodesDir: manifest.workspace.nodesDir,
    observedUncommitted,
    ...(backupSynced ? { backupSynced } : {}),
    ...(conflictProposalIds !== undefined ? { conflictProposalIds } : {}),
    ...(stashedChangeIds !== undefined ? { stashedChangeIds } : {}),
  };
  io.stdout.write(args.json ? jsonDocument(report) : formatSyncReport(report));
  return 0;
}
