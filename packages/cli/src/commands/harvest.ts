/**
 * `wikiwiz harvest` command (`WOS-20`, Speed 1 of `spec-context-compiler-and-metabolism`).
 *
 * A thin, deterministic front end over `@wikiwiz/core`'s Daily `Economy` Receipt & Session
 * Harvester: it opens the durable `.wikiwiz/` sidecars (`staging.sqlite` + `telemetry.sqlite`),
 * feeds the harvester the canonical `refs/heads/main` snapshot, and prints either the locked
 * `DailyHarvestReport` JSON (`--json`) or a human-readable summary.
 *
 * `--no-linear` passes `executionAdapter: null`, so the run is guaranteed to stay offline. When
 * Linear is enabled but no live credentials exist, the command degrades to offline sources and
 * says so on stderr — it never silently pretends receipts were scanned.
 */

import { createDailyHarvester } from "@wikiwiz/core";
import type { DailyHarvestReport } from "@wikiwiz/core";

import type { HarvestArgs } from "../args.js";
import { parseHarvestArgs } from "../args.js";
import { resolveExecutionAdapter } from "../execution.js";
import { formatHarvestReport, jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";
import {
  closeWorkspaceSidecars,
  openWorkspaceSidecars,
  readCanonicalSnapshot,
} from "../workspace.js";

/** Executes `wikiwiz harvest` and returns its process exit code. */
export async function runHarvestCommand(
  args: readonly string[],
  io: CliStreams,
): Promise<number> {
  const parsed: HarvestArgs = parseHarvestArgs(args, io.cwd);
  if (parsed.help) {
    io.stdout.write(HARVEST_USAGE);
    return 0;
  }

  // Read canonical truth before creating sidecars: a broken workspace must fail without leaving
  // fresh `.wikiwiz/*.sqlite` files behind, and `manifest.planning` drives adapter/team selection.
  const snapshot = readCanonicalSnapshot(parsed.workspaceRoot);
  const planning = snapshot.manifest.planning;
  const execution = resolveExecutionAdapter({
    linear: parsed.linear,
    ...(planning !== undefined ? { planning } : {}),
  });
  if (execution.degradedReason !== null) {
    io.stderr.write(`wikiwiz harvest: warning: ${execution.degradedReason}\n`);
  }

  const effectiveTeamKey = parsed.teamKey ?? planning?.teamKey;
  const sidecars = openWorkspaceSidecars(parsed.workspaceRoot);
  try {
    const harvester = createDailyHarvester();
    const report: DailyHarvestReport = await harvester.runDailyHarvest({
      workspaceRoot: parsed.workspaceRoot,
      dryRun: parsed.dryRun,
      vaultSource: { readSnapshot: () => snapshot },
      stagingStore: sidecars.stagingStore,
      telemetryStore: sidecars.telemetryStore,
      executionAdapter: execution.adapter,
      ...(parsed.sinceIso !== undefined ? { sinceIso: parsed.sinceIso } : {}),
      ...(parsed.untilIso !== undefined ? { untilIso: parsed.untilIso } : {}),
      ...(effectiveTeamKey !== undefined ? { teamKey: effectiveTeamKey } : {}),
      ...(parsed.maxProposals !== undefined ? { maxProposals: parsed.maxProposals } : {}),
    });
    io.stdout.write(parsed.json ? jsonDocument(report) : formatHarvestReport(report));
    return 0;
  } finally {
    closeWorkspaceSidecars(sidecars);
  }
}

export const HARVEST_USAGE = `Usage: wikiwiz harvest [options]

Runs the Speed 1 Daily Economy Receipt & Session Harvester: scans DSH session
trajectories, canonical refs/heads/main Git commits, and (when Linear is enabled)
completed-work receipts and [NEEDS FRONTIER] escalation threads, then stages
deterministic candidate Context Diffs into .wikiwiz/staging.sqlite for review.

Options:
  --workspace <dir>      Workspace root (default: current directory)
  --team <key>           Tracker team key for opted-in adapter scans (default: planning.team_key)
  --since <iso>          Scan window start (default: persisted watermark or now - 24h)
  --until <iso>          Scan window end (default: now)
  --max-proposals <n>    Cap on staged proposals (default: harvesting playbook band max)
  --no-linear            Never construct a live external tracker adapter (fully offline)
  --dry-run              Compute the full report without staging or advancing watermarks
                         (sidecar databases may be bootstrapped; no cards/receipts are written)
  --json                 Print exactly one DailyHarvestReport JSON document
  -h, --help             Show this help

External tracker receipt harvesting is controlled by .wikiwiz/config.yaml planning
settings (or disabled with --no-linear). When Linear is active without LINEAR_API_KEY,
the command continues with offline sources only and explains why on stderr.
Exit codes: 0 success, 1 runtime failure, 2 invalid arguments.
`;
