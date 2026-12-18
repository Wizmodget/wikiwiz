/**
 * `wikiwiz update` — privacy-respecting release update check (`D014` §1a, `D016`, `WOS-112`).
 *
 * Performs a plain, zero-identifier `GET https://registry.npmjs.org/wikiwiz/latest` check cached
 * locally for 24 hours in `$WIKIWIZ_HOME/update-check.json`, compares SemVer strictly locally, and
 * prints host-aware upgrade instructions. `--check` bypasses the 24-hour cache for an explicit
 * manual check. Always fails open when offline.
 */

import { checkForUpdates } from "@wikiwiz/runtime";
import type { AppCheckUpdateResult, CheckForUpdatesOptions } from "@wikiwiz/runtime";

import { parseUpdateArgs } from "../args.js";
import type { UpdateArgs } from "../args.js";
import { jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";

export const UPDATE_USAGE = `Usage: wikiwiz update [options]

Checks whether a newer version of WikiWiz is available on npm using a zero-identifier request
cached locally for 24 hours (~/.wikiwiz/update-check.json).

Options:
  --check       Bypass the 24-hour local cache and check the registry now
  --json        Print exactly one AppCheckUpdateResult JSON document
  -h, --help    Show this help

Opt-out environment variables (skipped unless --check is passed):
  WIKIWIZ_NO_UPDATE_CHECK=1, DO_NOT_TRACK=1, CI=true, WIKIWIZ_NO_TELEMETRY=1

Exit codes: 0 success (including offline/disabled) / 2 invalid arguments.
`;

function formatUpdateReport(result: AppCheckUpdateResult): string {
  switch (result.status) {
    case "update-available":
      return [
        `wikiwiz update: new version available (${result.currentVersion} -> ${result.latestVersion ?? "unknown"})`,
        `  ${result.upgradeHint}`,
        `  release notes: ${result.releaseUrl}`,
        "",
      ].join("\n");
    case "up-to-date": {
      const cacheSuffix = result.fromCache ? " (cached)" : "";
      return `wikiwiz update: up to date (${result.currentVersion})${cacheSuffix}\n`;
    }
    case "disabled": {
      const reason =
        result.optOutEnvVar !== null && result.optOutEnvVar !== undefined
          ? `${result.optOutEnvVar} is set`
          : "disabled in preferences";
      return `wikiwiz update: automatic checks are disabled (${reason}; run "wikiwiz update --check" to check now)\n`;
    }
    case "offline":
      return `wikiwiz update: offline — could not reach npm registry (current: ${result.currentVersion})\n`;
    case "error":
      return `wikiwiz update: could not verify latest version (current: ${result.currentVersion})\n`;
  }
}

/** Executes `wikiwiz update [--check] [--json]` and returns its process exit code. */
export async function runUpdateCommand(
  argv: readonly string[],
  io: CliStreams,
  options: Omit<CheckForUpdatesOptions, "force" | "hostChannel"> = {},
): Promise<number> {
  const args: UpdateArgs = parseUpdateArgs(argv);
  if (args.help) {
    io.stdout.write(UPDATE_USAGE);
    return 0;
  }

  const result = await checkForUpdates({
    ...options,
    force: args.check,
    hostChannel: "cli",
  });

  if (args.json) {
    io.stdout.write(jsonDocument(result));
    return 0;
  }

  io.stdout.write(formatUpdateReport(result));
  return 0;
}
