/**
 * Subtle 1-line passive update notice for interactive TTY runs of `wikiwiz doctor` and
 * `wikiwiz install` (`D014` §1a, `D016`, `WOS-112`).
 *
 * Strictly suppressed when:
 * - the command is not `doctor` or `install` (in particular, `mcp` and `hook` never import this
 *   module and remain 100% 0-network per `D014`),
 * - `--json`, `--help`, or `-h` was passed,
 * - stdout/stderr are not an interactive TTY,
 * - any opt-out environment variable (`WIKIWIZ_NO_UPDATE_CHECK`, `DO_NOT_TRACK`, `CI`,
 *   `WIKIWIZ_NO_TELEMETRY`) is truthy, or
 * - `updateCheckEnabled` is `false` in `$WIKIWIZ_HOME/preferences.json`.
 *
 * Always fails open: network, timeout, or filesystem errors never print noise or alter exit codes.
 */

import { checkForUpdates, detectUpdateCheckOptOutEnvVar } from "@wikiwiz/runtime";
import type { CheckForUpdatesOptions } from "@wikiwiz/runtime";

import type { CliStreams } from "./streams.js";

const NOTICE_ELIGIBLE_COMMANDS: ReadonlySet<string> = new Set(["doctor", "install"]);

export interface PassiveUpdateNoticeOptions
  extends Omit<CheckForUpdatesOptions, "force" | "hostChannel"> {
  /** Explicit TTY override for deterministic unit tests. */
  readonly isInteractiveTty?: boolean;
}

function hasSuppressingFlag(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--json" || arg === "--help" || arg === "-h") {
      return true;
    }
  }
  return false;
}

/**
 * Formats the subtle 1-line update notice written to `stderr` when a newer version is available.
 */
export function formatPassiveUpdateNoticeLine(
  currentVersion: string,
  latestVersion: string,
  upgradeCommand: string | null | undefined,
): string {
  const hint = upgradeCommand ? `Run \`${upgradeCommand}\` to update.` : "Update available.";
  return `Update available: wikiwiz ${currentVersion} -> ${latestVersion}. ${hint}\n`;
}

/**
 * Checks for a newer release (using the 24-hour local cache) and prints a single subtle notice
 * line to `stderr` if an update is available on an interactive TTY run of `doctor` or `install`.
 */
export async function maybePrintPassiveUpdateNotice(
  command: string,
  restArgs: readonly string[],
  io: CliStreams,
  options: PassiveUpdateNoticeOptions = {},
): Promise<boolean> {
  if (!NOTICE_ELIGIBLE_COMMANDS.has(command)) {
    return false;
  }
  if (hasSuppressingFlag(restArgs)) {
    return false;
  }
  const isInteractiveTty =
    options.isInteractiveTty ?? Boolean(process.stdout.isTTY && process.stderr.isTTY);
  if (!isInteractiveTty) {
    return false;
  }
  const env = options.env ?? process.env;
  if (detectUpdateCheckOptOutEnvVar(env) !== null) {
    return false;
  }

  try {
    const result = await checkForUpdates({
      ...options,
      env,
      force: false,
      hostChannel: "cli",
    });
    if (result.status === "update-available" && result.latestVersion !== null) {
      io.stderr.write(
        formatPassiveUpdateNoticeLine(
          result.currentVersion,
          result.latestVersion,
          result.upgradeCommand,
        ),
      );
      return true;
    }
  } catch {
    // Strict fail-open: never disrupt `doctor` or `install`.
  }
  return false;
}
