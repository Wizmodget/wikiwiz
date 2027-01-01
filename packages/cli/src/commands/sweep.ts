/**
 * `wikiwiz sweep` — unified full Sweeper CLI & detached background worker (`D023` §6).
 *
 * Unlike the low-level `wikiwiz harvest` (Speed 1 `DailyHarvester` only) and `wikiwiz distill`
 * (transcript-only Engine 2), `wikiwiz sweep` executes the complete `metabolism.runNow` pipeline:
 *
 * - Multi-harness session transcripts (`CompositeSessionTrajectorySource`)
 * - Landed Git commits & exact symbol/file-path staleness (`detectSymbolStaleness`)
 * - Corpus-wide audits (explicit & semantic contradictions, stale specs, promoted/duplicate notes,
 *   Vault Entropy) and `wiki/home.md` story-drift synthesis
 * - Cooperative 10-minute `SweepLease`, 25-entry `SweepJournal`, `AmbientSignalAccumulator`, and
 *   `D019` Untrusted-Transcript Tripwire Fence + `sweep_run_id` whole-sweep Undo
 * - Full `D018` `in-repo` + `managed-separate` vault resolution and `D023` global Background AI
 *   (`~/.wikiwiz/ai-settings.json`, OS credential vault, Plane A host-agent CLI, Ollama, API key,
 *   or 0-network deterministic rules-only floor)
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createHostAgentCliAdapter,
  createWikiWizHostService,
  detectAvailableHostAgentCli,
  evaluateAutoSweepEligibility,
  hasWikiWizManifest,
  isBackgroundSweepDisabledByEnv,
  isWikiWizSweepSubprocess,
  readWorkspaceRegistry,
  resolveSweepVaultTarget,
  resolveWorkspaceRegistryPath,
  resolveWikiWizHomeDir,
} from "@wikiwiz/runtime";
import type {
  AutoSweepDirtyReason,
  AutoSweepSkipReason,
  AutoSweepTriggerKind,
  MetabolismRunNowResult,
  WikiWizLlmAdapter,
} from "@wikiwiz/runtime";

import { parseSweepArgs } from "../args.js";
import type { SweepArgs } from "../args.js";
import { jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";

export const SWEEP_USAGE = `Usage: wikiwiz sweep [options]

Runs the full WikiWiz Sweeper (transcript scan, Git commits, symbol staleness, contradictions,
duplicate/promoted notes, Vault Entropy, Home story drift, Sweep Journal & cooperative Lease),
honoring both in-repo and managed-separate vaults plus Settings -> Background AI (D023).

Options:
  --workspace <dir>         Project or vault root (default: current directory)
  --all-registered          Sweep all vaults registered in ~/.wikiwiz/registry.json
  --registry <file>         Workspace registry.json override (with --all-registered)
  --trigger <kind>          manual (default) | idle | on-open | stop-hook | session-end
  --if-dirty                Skip cleanly (exit 0) when clean, in cooldown, lease-held, or paused
  --background              Background worker mode (implies --if-dirty, quiet on skip)
  --since <iso>             Scan window start (ISO-8601 instant)
  --until <iso>             Scan window end (ISO-8601 instant)
  --team <key>              Tracker team key for opted-in adapter scans
  --max-proposals <n>       Cap on staged proposals
  --no-linear               Disable live external tracker adapter (offline commits/transcripts)
  --dry-run                 Compute findings without staging proposals or advancing watermarks
  --json                    Print exactly one JSON summary document
  -h, --help                Show this help

Exit codes: 0 success (or clean skip under --if-dirty/--background) / 1 failure / 2 invalid args.
`;

export interface SweepWorkspaceOutcome {
  readonly workspacePath: string;
  readonly vaultRoot: string | null;
  readonly projectRoot: string | null;
  readonly executed: boolean;
  readonly skipped: boolean;
  readonly skipReason?: AutoSweepSkipReason;
  readonly dirtyReasons: readonly AutoSweepDirtyReason[];
  readonly statusLine?: string;
  readonly report?: MetabolismRunNowResult;
  readonly error?: string;
}

export interface SweepCommandReport {
  readonly trigger: AutoSweepTriggerKind;
  readonly ifDirty: boolean;
  readonly background: boolean;
  readonly dryRun: boolean;
  readonly workspaces: readonly SweepWorkspaceOutcome[];
}

export interface SweepCommandDependencies {
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly nowMs?: number;
  readonly llm?: WikiWizLlmAdapter;
  readonly hostAgentAdapter?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
}

export interface SpawnDetachedBackgroundSweepInput {
  readonly workspacePath: string;
  readonly trigger: Exclude<AutoSweepTriggerKind, "manual">;
  readonly nodeBin?: string;
  readonly cliEntry?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/** Resolves the installed CLI entrypoint (`dist/index.js` or bundled `dist/cli-bundle.mjs`). */
export function resolveCliEntrypointForSpawn(): string | null {
  try {
    const currentFile = fileURLToPath(import.meta.url);
    const currentName = path.basename(currentFile);
    const candidate =
      currentName === "cli-bundle.mjs" || currentName === "index.js"
        ? path.join(path.dirname(currentFile), "index.js")
        : fileURLToPath(new URL("../index.js", import.meta.url));
    return fs.existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Spawns a detached, non-blocking `wikiwiz sweep --background --if-dirty` child process and
 * immediately `.unref()`s it so lifecycle hooks (`Stop`, `SessionEnd`) exit in milliseconds.
 */
export function spawnDetachedBackgroundSweep(input: SpawnDetachedBackgroundSweepInput): boolean {
  const env = input.env ?? process.env;
  if (isWikiWizSweepSubprocess(env) || isBackgroundSweepDisabledByEnv(env)) {
    return false;
  }
  const cliEntry = input.cliEntry ?? resolveCliEntrypointForSpawn();
  if (cliEntry === null || !fs.existsSync(cliEntry)) {
    return false;
  }
  const nodeBin = input.nodeBin ?? process.execPath;
  try {
    const child = spawn(
      nodeBin,
      [
        cliEntry,
        "sweep",
        "--workspace",
        input.workspacePath,
        "--trigger",
        input.trigger,
        "--background",
        "--if-dirty",
      ],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env,
      },
    );
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function sweepOneWorkspace(
  candidatePath: string,
  args: SweepArgs,
  deps: SweepCommandDependencies,
  env: NodeJS.ProcessEnv,
): Promise<SweepWorkspaceOutcome> {
  if (args.background && (isWikiWizSweepSubprocess(env) || isBackgroundSweepDisabledByEnv(env))) {
    return {
      workspacePath: candidatePath,
      vaultRoot: null,
      projectRoot: null,
      executed: false,
      skipped: true,
      skipReason: isWikiWizSweepSubprocess(env) ? "sweep-subprocess" : "background-sweep-disabled",
      dirtyReasons: [],
    };
  }

  const target = resolveSweepVaultTarget(candidatePath, {
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
    env,
    ...(args.registryPath !== undefined ? { registryPath: args.registryPath } : {}),
  });
  if (target === null || !hasWikiWizManifest(target.vaultRoot)) {
    return {
      workspacePath: candidatePath,
      vaultRoot: null,
      projectRoot: null,
      executed: false,
      skipped: true,
      skipReason: "uninitialized-vault",
      dirtyReasons: [],
      ...(args.background
        ? {}
        : {
            error: `"${candidatePath}" is not an initialized WikiWiz vault.`,
          }),
    };
  }

  let dirtyReasons: readonly AutoSweepDirtyReason[] = [];
  if (args.ifDirty) {
    const eligibility = await evaluateAutoSweepEligibility({
      workspacePath: target.vaultRoot,
      trigger: args.trigger,
      ...(deps.nowMs !== undefined ? { nowMs: deps.nowMs } : {}),
      env,
      ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
      ...(args.registryPath !== undefined ? { registryPath: args.registryPath } : {}),
    });
    if (!eligibility.eligible) {
      return {
        workspacePath: candidatePath,
        vaultRoot: target.vaultRoot,
        projectRoot: target.projectRoot,
        executed: false,
        skipped: true,
        skipReason: eligibility.reason === "eligible" ? "not-dirty" : eligibility.reason,
        dirtyReasons: eligibility.dirtyReasons,
      };
    }
    dirtyReasons = eligibility.dirtyReasons;
  }

  const hostAgentAdapter: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined) =
    deps.hostAgentAdapter ??
    (() => {
      const spec = detectAvailableHostAgentCli({ env, includeStandardGuiBins: true });
      if (spec === null) {
        return undefined;
      }
      return createHostAgentCliAdapter({
        spec,
        env,
        cwd: target.projectRoot,
      });
    });

  const serviceHandle = createWikiWizHostService({
    defaultWorkspacePath: target.vaultRoot,
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
    env,
    ...(args.registryPath !== undefined ? { workspaceRegistryPath: args.registryPath } : {}),
    ...(deps.llm !== undefined ? { llm: deps.llm, hostLlm: deps.llm } : {}),
    hostAgentAdapter,
    harness: "generic",
    host: () => ({
      hostId: "cli",
      hostLabel: "WikiWiz CLI",
      hostBuiltinAvailable: deps.llm !== undefined && deps.llm.isAvailable(),
      supportsCodingAgentHandoff: false,
    }),
    metabolism: {
      projectRoot: target.projectRoot,
      ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
      env,
    },
    autoSweep: { enabled: false },
  });

  try {
    const report = await serviceHandle.service["metabolism.runNow"](
      {
        workspacePath: target.vaultRoot,
        dryRun: args.dryRun,
        noLinear: !args.linear,
        ...(args.maxProposals !== undefined ? { maxProposals: args.maxProposals } : {}),
        ...(args.sinceIso !== undefined ? { sinceIso: args.sinceIso } : {}),
        ...(args.untilIso !== undefined ? { untilIso: args.untilIso } : {}),
        ...(args.teamKey !== undefined ? { teamKey: args.teamKey } : {}),
      },
      {},
    );
    return {
      workspacePath: candidatePath,
      vaultRoot: target.vaultRoot,
      projectRoot: target.projectRoot,
      executed: true,
      skipped: false,
      dirtyReasons,
      statusLine: report.statusLine,
      report,
    };
  } catch (error) {
    if (args.background && !hasWikiWizManifest(target.vaultRoot)) {
      // Workspace disappeared mid-sweep (e.g. removed worktree or ephemeral dir): exit calmly.
      return {
        workspacePath: candidatePath,
        vaultRoot: target.vaultRoot,
        projectRoot: target.projectRoot,
        executed: false,
        skipped: true,
        skipReason: "uninitialized-vault",
        dirtyReasons,
      };
    }
    return {
      workspacePath: candidatePath,
      vaultRoot: target.vaultRoot,
      projectRoot: target.projectRoot,
      executed: false,
      skipped: false,
      dirtyReasons,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    try {
      serviceHandle.close();
    } catch {
      // Best-effort teardown.
    }
  }
}

function formatSweepReport(report: SweepCommandReport): string {
  const lines: string[] = [];
  for (const ws of report.workspaces) {
    if (ws.executed) {
      lines.push(`wikiwiz sweep (${ws.vaultRoot ?? ws.workspacePath}): ${ws.statusLine ?? "done"}`);
    } else if (ws.skipped) {
      lines.push(
        `wikiwiz sweep (${ws.vaultRoot ?? ws.workspacePath}): skipped (${ws.skipReason ?? "ineligible"})`,
      );
    } else {
      lines.push(
        `wikiwiz sweep (${ws.vaultRoot ?? ws.workspacePath}): failed (${ws.error ?? "unknown error"})`,
      );
    }
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/** Executes `wikiwiz sweep` and returns its process exit code. */
export async function runSweepCommand(
  argv: readonly string[],
  io: CliStreams,
  dependencies: SweepCommandDependencies = {},
): Promise<number> {
  const args = parseSweepArgs(argv, io.cwd);
  if (args.help) {
    io.stdout.write(SWEEP_USAGE);
    return 0;
  }

  const env = dependencies.env ?? process.env;
  const targets: string[] = [];
  if (args.allRegistered) {
    const homeDir = dependencies.homeDir ?? resolveWikiWizHomeDir(env);
    const registryPath = args.registryPath ?? resolveWorkspaceRegistryPath(homeDir);
    const loaded = readWorkspaceRegistry(registryPath);
    for (const entry of loaded.registry.workspaces) {
      const candidate =
        entry.storageMode === "managed-separate" && entry.managedVaultPath !== undefined
          ? entry.managedVaultPath
          : entry.workspacePath;
      if (candidate.trim().length > 0 && !targets.includes(candidate)) {
        targets.push(candidate);
      }
    }
  } else {
    targets.push(args.workspaceRoot);
  }

  const workspaces: SweepWorkspaceOutcome[] = [];
  for (const candidate of targets) {
    workspaces.push(await sweepOneWorkspace(candidate, args, dependencies, env));
  }

  const report: SweepCommandReport = {
    trigger: args.trigger,
    ifDirty: args.ifDirty,
    background: args.background,
    dryRun: args.dryRun,
    workspaces,
  };

  if (args.json) {
    io.stdout.write(jsonDocument(report));
  } else if (!args.background) {
    io.stdout.write(formatSweepReport(report));
  }

  const hasHardFailure = workspaces.some(
    (entry) =>
      (!entry.executed && !entry.skipped) ||
      (!args.ifDirty && !args.background && entry.skipReason === "uninitialized-vault"),
  );
  if (hasHardFailure && !args.json && !args.background) {
    for (const entry of workspaces) {
      if (entry.error !== undefined) {
        io.stderr.write(`wikiwiz sweep: ${entry.error}\n`);
      }
    }
  }
  return hasHardFailure ? 1 : 0;
}
