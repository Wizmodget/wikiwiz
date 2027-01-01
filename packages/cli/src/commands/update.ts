/**
 * `wikiwiz update` — privacy-respecting release update check & provenance-aware self-update
 * (`D014` §1a, `D016`, `WOS-112`, `WOS-200`, `WOS-209`).
 *
 * Performs a plain, zero-identifier `GET https://registry.npmjs.org/wikiwiz/latest` check cached
 * locally for 4 hours in `$WIKIWIZ_HOME/update-check.json`, compares SemVer strictly locally, and
 * prints host-aware upgrade instructions including install provenance. `--check` bypasses the
 * 4-hour cache for an explicit manual check. `--apply` performs a provenance-aware self-update
 * (global npm install only, zero shell interpolation, zero `sudo`). Always fails open when offline.
 */

import { applySelfUpdate, checkForUpdates } from "@wikiwiz/runtime";
import type {
  AppCheckUpdateResult,
  ApplySelfUpdateOptions,
  CheckForUpdatesOptions,
  UpdateApplyResult,
} from "@wikiwiz/runtime";

import { parseUpdateArgs } from "../args.js";
import type { UpdateArgs } from "../args.js";
import { jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";

export const UPDATE_USAGE = `Usage: wikiwiz update [options]

Checks whether a newer version of WikiWiz is available on npm using a zero-identifier request
cached locally for 4 hours (~/.wikiwiz/update-check.json).

Options:
  --check       Bypass the 4-hour local cache and check the registry now
  --apply       Update WikiWiz in place when installed via a writable global npm prefix
  --json        Print exactly one JSON document (AppCheckUpdateResult or UpdateApplyResult)
  -h, --help    Show this help

Opt-out environment variables (skipped unless --check or --apply is passed):
  WIKIWIZ_NO_UPDATE_CHECK=1, DO_NOT_TRACK=1, CI=true, WIKIWIZ_NO_TELEMETRY=1

Exit codes: 0 success (including offline/disabled) / 1 apply failed / 2 invalid arguments.
`;

function formatUpdateReport(result: AppCheckUpdateResult): string {
  switch (result.status) {
    case "update-available": {
      const lines = [
        `wikiwiz update: new version available (${result.currentVersion} -> ${result.latestVersion ?? "unknown"})`,
        `  ${result.upgradeHint}`,
      ];
      if (result.installProvenance !== undefined) {
        const mode = result.canSelfUpdate ? "self-update supported" : "manual update required";
        lines.push(`  install: ${result.installProvenance} (${mode})`);
      }
      if (result.canSelfUpdate) {
        lines.push("  apply: wikiwiz update --apply");
      } else if (result.selfUpdateUnsupportedReason) {
        lines.push(`  note: ${result.selfUpdateUnsupportedReason}`);
      } else if (result.manualUpgradeCommand) {
        lines.push(`  command: ${result.manualUpgradeCommand}`);
      }
      lines.push(`  release notes: ${result.releaseNotesUrl ?? result.releaseUrl}`);
      lines.push("");
      return lines.join("\n");
    }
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

function formatApplyReport(result: UpdateApplyResult): string {
  if (result.applied) {
    const target = result.installedVersion ?? "latest";
    const lines = [`wikiwiz update: updated ${result.previousVersion} -> ${target}`];
    if (result.restartHint) {
      lines.push(`  ${result.restartHint}`);
    }
    if (result.refreshedHarnesses !== undefined && result.refreshedHarnesses.length > 0) {
      lines.push(`  refreshed harnesses: ${result.refreshedHarnesses.join(", ")}`);
    }
    lines.push("");
    return lines.join("\n");
  }
  const lines = [
    `wikiwiz update: could not apply update (${result.error ?? "unsupported install"})`,
  ];
  if (result.manualFallbackCommand) {
    lines.push(`  run manually: ${result.manualFallbackCommand}`);
  }
  lines.push("");
  return lines.join("\n");
}

/** Combined injectable options for `runUpdateCommand`. */
export type RunUpdateCommandOptions = Omit<CheckForUpdatesOptions, "force" | "hostChannel"> &
  Pick<
    ApplySelfUpdateOptions,
    "execFileImpl" | "applyUpdate" | "refreshInstalledHarnesses" | "readFileSync"
  >;

/** Executes `wikiwiz update [--check] [--apply] [--json]` and returns its process exit code. */
export async function runUpdateCommand(
  argv: readonly string[],
  io: CliStreams,
  options: RunUpdateCommandOptions = {},
): Promise<number> {
  let apply = false;
  const remainingArgs: string[] = [];
  for (const token of argv) {
    if (token === "--apply") {
      apply = true;
    } else {
      remainingArgs.push(token);
    }
  }

  const args: UpdateArgs = parseUpdateArgs(remainingArgs);
  if (args.help) {
    io.stdout.write(UPDATE_USAGE);
    return 0;
  }

  if (apply) {
    const applyResult = await applySelfUpdate({
      ...options,
      hostChannel: "cli",
    });
    if (args.json) {
      io.stdout.write(jsonDocument(applyResult));
      return applyResult.applied ? 0 : 1;
    }
    io.stdout.write(formatApplyReport(applyResult));
    return applyResult.applied ? 0 : 1;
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
