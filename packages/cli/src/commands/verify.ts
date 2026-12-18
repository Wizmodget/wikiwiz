/**
 * `wikiwiz verify` command (`WOS-12`).
 *
 * Runs the locked `@wikiwiz/core` `verifyGraph` against the canonical Git-ref snapshot (or the
 * explicit `--worktree` snapshot) and exits `0` when the graph is valid (`ok`), `1` when any
 * error-severity diagnostic exists, or `2` for invalid CLI arguments. `verify` is strictly
 * read-only: it never opens or writes a `.wikiwiz/*.sqlite` sidecar.
 */

import { verifyVaultGraph } from "@wikiwiz/core";

import type { VerifyArgs } from "../args.js";
import { parseVerifyArgs } from "../args.js";
import { formatVerifyReport, jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";
import { toReadOptions } from "../workspace.js";

/** Executes `wikiwiz verify` and returns its process exit code. */
export function runVerifyCommand(args: readonly string[], io: CliStreams): number {
  const parsed: VerifyArgs = parseVerifyArgs(args, io.cwd);
  if (parsed.help) {
    io.stdout.write(VERIFY_USAGE);
    return 0;
  }

  const report = verifyVaultGraph(toReadOptions(parsed));
  io.stdout.write(parsed.json ? jsonDocument(report) : formatVerifyReport(report));
  return report.ok ? 0 : 1;
}

export const VERIFY_USAGE = `Usage: wikiwiz verify [options]

Runs the canonical wizos-core-v1 graph verifier over a WikiWiz vault.

Options:
  --ref <git-ref>     Read the snapshot from this Git ref (default: refs/heads/main)
  --worktree          Read the current working tree instead of a Git ref
  --workspace <dir>   Workspace root (default: current directory)
  --json              Print the full GraphVerificationReport as JSON
  -h, --help          Show this help

Exit codes: 0 valid, 1 error-severity diagnostics, 2 invalid arguments.
`;
