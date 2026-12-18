/**
 * `wikiwiz index` command (`WOS-12`, `D001`).
 *
 * Reads the resolved canonical snapshot (Git ref by default, or the explicit `--worktree`
 * working tree), rebuilds the disposable `.wikiwiz/index.sqlite` derived index, and ensures the
 * `.wikiwiz/staging.sqlite` + `.wikiwiz/telemetry.sqlite` operational sidecars are initialized.
 * Every artifact written here is gitignored derived state, never canonical truth.
 */

import type { IndexArgs } from "../args.js";
import { parseIndexArgs } from "../args.js";
import { formatIndexSummary, jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";
import {
  ensureOperationalSidecars,
  readWorkspaceSnapshot,
  rebuildDerivedIndex,
} from "../workspace.js";

/** Executes `wikiwiz index` and returns its process exit code. */
export function runIndexCommand(args: readonly string[], io: CliStreams): number {
  const parsed: IndexArgs = parseIndexArgs(args, io.cwd);
  if (parsed.help) {
    io.stdout.write(INDEX_USAGE);
    return 0;
  }

  const snapshot = readWorkspaceSnapshot(parsed);
  const { store, summary } = rebuildDerivedIndex(parsed.workspaceRoot, snapshot);
  try {
    ensureOperationalSidecars(parsed.workspaceRoot);
  } finally {
    store.close();
  }

  io.stdout.write(parsed.json ? jsonDocument(summary) : formatIndexSummary(summary));
  return 0;
}

export const INDEX_USAGE = `Usage: wikiwiz index [options]

Rebuilds the disposable .wikiwiz/index.sqlite derived index and initializes the
staging + telemetry sidecars from a canonical WikiWiz vault snapshot.

Options:
  --ref <git-ref>     Read the snapshot from this Git ref (default: refs/heads/main)
  --worktree          Read the current working tree instead of a Git ref
  --workspace <dir>   Workspace root (default: current directory)
  --json              Print the full IndexRebuildSummary as JSON
  -h, --help          Show this help

Exit codes: 0 success, 1 runtime failure, 2 invalid arguments.
`;
