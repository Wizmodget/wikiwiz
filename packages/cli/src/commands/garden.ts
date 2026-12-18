/**
 * `wikiwiz garden` command (`WOS-20`, Speed 2 of `spec-context-compiler-and-metabolism`).
 *
 * Runs the Weekly `Frontier` Epistemic Gardener against the canonical `refs/heads/main` snapshot
 * and the durable `.wikiwiz/` sidecars:
 * - Pass 1 drift audit (`delivery` drift, stale governed paths, broken work refs, contradictions)
 * - Pass 2 Context Miss / exploratory-note formalization clustering
 * - Pass 3 Ratification Inbox meta-learning (self-tuning `patch-node` for the harvesting playbook)
 * - Pass 4 persistence: Context Diffs into `staging.sqlite`, run receipt + watermark into
 *   `telemetry.sqlite`, and quarantined findings only when a live execution adapter is available.
 *
 * `--no-linear` passes `executionAdapter: null`: no network, no Linear mutations (quarantined
 * findings stay visible in the report but are not filed). With Linear enabled but unavailable,
 * the run degrades honestly and says so on stderr.
 */

import { GitCommitHarvestSource, runWeeklyGarden } from "@wikiwiz/core";
import type { WeeklyGardenReport } from "@wikiwiz/core";

import type { GardenArgs } from "../args.js";
import { parseGardenArgs } from "../args.js";
import { resolveExecutionAdapter } from "../execution.js";
import { formatGardenReport, jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";
import {
  closeWorkspaceSidecars,
  openWorkspaceSidecars,
  readCanonicalSnapshot,
} from "../workspace.js";

/** Executes `wikiwiz garden` and returns its process exit code. */
export async function runGardenCommand(
  args: readonly string[],
  io: CliStreams,
): Promise<number> {
  const parsed: GardenArgs = parseGardenArgs(args, io.cwd);
  if (parsed.help) {
    io.stdout.write(GARDEN_USAGE);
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
    io.stderr.write(`wikiwiz garden: warning: ${execution.degradedReason}\n`);
  }

  const effectiveTeamKey = parsed.teamKey ?? planning?.teamKey;
  const sidecars = openWorkspaceSidecars(parsed.workspaceRoot);
  try {
    const report: WeeklyGardenReport = await runWeeklyGarden({
      workspaceRoot: parsed.workspaceRoot,
      // Local Git read only (`refs/heads/main`): feeds the drift audit's commit-churn signal
      // without any network access.
      commitSource: new GitCommitHarvestSource(
        planning?.issueKeyPrefixes !== undefined
          ? { issueKeyPrefixes: planning.issueKeyPrefixes }
          : {},
      ),
      vaultSource: { readSnapshot: () => snapshot },
      stagingStore: sidecars.stagingStore,
      telemetryStore: sidecars.telemetryStore,
      executionAdapter: execution.adapter,
      completedCutLinePhases: parsed.completedCutLinePhases,
      dryRun: parsed.dryRun,
      ...(parsed.sinceIso !== undefined ? { sinceIso: parsed.sinceIso } : {}),
      ...(parsed.untilIso !== undefined ? { untilIso: parsed.untilIso } : {}),
      ...(effectiveTeamKey !== undefined ? { teamKey: effectiveTeamKey } : {}),
    });
    io.stdout.write(parsed.json ? jsonDocument(report) : formatGardenReport(report));
    return 0;
  } finally {
    closeWorkspaceSidecars(sidecars);
  }
}

export const GARDEN_USAGE = `Usage: wikiwiz garden [options]

Runs the Speed 2 Weekly Frontier Epistemic Gardener against canonical
refs/heads/main truth: drift audit (delivery drift, stale governed paths, broken
work refs, contradictions), Context Miss formalization clustering, Ratification
Inbox meta-learning, then stages candidate Context Diffs into
.wikiwiz/staging.sqlite and records the run receipt + watermark in
.wikiwiz/telemetry.sqlite.

Options:
  --workspace <dir>        Workspace root (default: current directory)
  --team <key>             Tracker team key for quarantined findings (default: planning.team_key)
  --since <iso>            Review/commit window start (default: persisted watermark or now - 7d)
  --until <iso>            Scan window end (default: now)
  --completed-phase <id>   Completed cut-line phase eligible for non-goal archival (repeatable)
  --no-linear              Never construct a live external tracker adapter (fully offline)
  --dry-run                Compute the full report without staging or advancing watermarks
                           (sidecar databases may be bootstrapped; no cards/receipts are written)
  --json                   Print exactly one WeeklyGardenReport JSON document
  -h, --help               Show this help

Quarantined drift findings are only filed to the tracker when a live execution
adapter is configured and authenticated; in knowledge-only mode or with --no-linear
they remain visible in the report offline.
Exit codes: 0 success, 1 runtime failure, 2 invalid arguments.
`;
