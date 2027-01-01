/**
 * `wikiwiz distill` — out-of-band Engine 2 distillation (`D015`).
 *
 * The in-host distiller (`wikiwiz-dsh-plugin`) runs on `turn/end`. Every other harness only has
 * process boundaries, so the same engine is driven from outside: a `SessionEnd` hook, an optional Git
 * `post-commit`, a nightly job, or a human running `wikiwiz distill`.
 *
 * Two paths, one command:
 *
 * 1. **LLM path (opt-in)** — when a human configured BYOK / local Ollama (`WIKIWIZ_BYOK_*`), the run
 *    uses `createHostNeutralSessionDistiller` over `IncrementalSessionSlice`s read by the locked
 *    `@wikiwiz/core` transcript adapters. Watermarking, clipping, batching, `D003`-safe capture, and
 *    retry semantics are the engine's. Nothing is enabled by default (`D014`): without an explicit
 *    opt-in this path is not even constructed.
 * 2. **Deterministic path (default, zero API keys)** — `D015`'s "always falls back to an upgraded
 *    deterministic synthesizer". The run reuses the locked `DailyHarvester` +
 *    `DeterministicRuleSynthesizer` over the *same* harness-scoped transcripts (and no commit or
 *    tracker source), so a migration turn still lands `flag-needs-review` / capture candidates in
 *    `.wikiwiz/staging.sqlite` with `0` keys and `0` network calls.
 *
 * `--dry-run` never mutates: the deterministic path passes `dryRun` straight through the harvester
 * (which computes candidates without staging), and the LLM path stops after discovery.
 */

import fs from "node:fs";
import * as path from "node:path";

import {
  CompositeSessionTrajectorySource,
  createDailyHarvester,
  defaultTranscriptAdapters,
} from "@wikiwiz/core";
import type {
  DshSessionTrajectorySummary,
  GitCommitHarvestSourceContract,
  SessionTrajectoryScanOptions,
  SessionTrajectorySourceContract,
  StagedProposalRecord,
  TranscriptHarnessId,
} from "@wikiwiz/core";
import {
  HOST_TOOL_READ_MODE,
  createByokLlmAdapter,
  createCredentialVault,
  createGlobalAiSettingsStore,
  createHostAgentCliAdapter,
  createHostNeutralSessionDistiller,
  createNoopLlmAdapter,
  createTwoPlaneLlmAdapters,
  createWikiWizAiSettingsStore,
  detectAvailableHostAgentCli,
  evaluateAutoSweepEligibility,
  isWikiWizSweepSubprocess,
  openWorkspaceRuntime,
  readByokConfigFromEnv,
  readWorkspaceManifestAt,
  resolveCanonicalWorkspaceRoot,
  resolveSweepVaultTarget,
  resolveWikiWizHomeDir,
  WORKSPACE_MANIFEST_RELATIVE_PATH,
} from "@wikiwiz/runtime";
import type {
  AiGlobalSettings,
  CredentialVault,
  HostNeutralDistillationResult,
  WikiWizLlmAdapter,
} from "@wikiwiz/runtime";

import { parseDistillArgs } from "../args.js";
import type { DistillArgs, TranscriptHarnessOption } from "../args.js";
import { jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";
import {
  closeWorkspaceSidecars,
  openWorkspaceSidecars,
  readCanonicalSnapshot,
} from "../workspace.js";
import {
  spawnDetachedBackgroundSweep,
  type SpawnDetachedBackgroundSweepInput,
} from "./sweep.js";

/** One session's outcome in a `wikiwiz distill --json` report. */
export interface DistillSessionReport {
  readonly sessionId: string;
  readonly harnessId: string;
  readonly distilled: boolean;
  readonly reason: string;
  readonly watermarkSeq: number;
  readonly captured: readonly string[];
}

/** Harnesses without a stable local transcript format for offline distillation (`D016`, `WOS-113`). */
export const NO_LOCAL_TRANSCRIPT_ADAPTER_HARNESSES = [
  "vscode",
  "windsurf",
  "kiro",
  "cline",
  "grok-build",
] as const;

export type NoLocalTranscriptAdapterHarness =
  (typeof NO_LOCAL_TRANSCRIPT_ADAPTER_HARNESSES)[number];

export type DistillHarnessSelector = TranscriptHarnessOption | NoLocalTranscriptAdapterHarness;

/** JSON document printed by `wikiwiz distill --json`. */
export interface DistillReport {
  readonly workspacePath: string;
  readonly mode: "llm" | "deterministic";
  readonly harness: DistillHarnessSelector;
  readonly sessionsScanned: number;
  readonly sessions: readonly DistillSessionReport[];
  readonly stagedProposals: readonly StagedProposalRecord[];
  readonly candidatePaths: readonly string[];
  readonly dryRun: boolean;
  /** Honest explanation when the requested harness exposes no local transcript adapter (`D016`). */
  readonly note?: string;
  /** Always `0`: every code path in this command is offline (`D014`). */
  readonly networkCalls: 0;
}

export const DISTILL_USAGE = `Usage: wikiwiz distill [options]

Runs out-of-band Engine 2 distillation over discovered harness transcripts. Without an opt-in
LLM (WIKIWIZ_BYOK_*) it falls back to the deterministic synthesizer, so a run needs zero API keys
and makes zero network calls. Suitable for a SessionEnd hook, an optional Git post-commit hook, or
a manual run.

Options:
  --workspace <dir>     Workspace root (default: current directory)
  --harness <id|all>    all (default) | dsh | antigravity | claude-code | cursor | codex
                        (also accepts vscode | windsurf | kiro | cline | grok-build with a no-adapter notice)
  --session <id>        Distil exactly one harness session id
  --since <iso>         Ignore sessions whose last event predates this ISO-8601 timestamp
  --max-sessions <n>    Cap the sessions distilled in one run (default: 25)
  --dry-run             Discover and compute without staging proposals or advancing watermarks
  --json                Print exactly one DistillReport JSON document
  -h, --help            Show this help

Exit codes: 0 success / 1 not a WikiWiz vault or runtime failure / 2 invalid arguments.
`;

const DEFAULT_DISTILL_SESSION_LIMIT = 25 as const;

/** A commit source that reports nothing: `distill` is session-scoped, `harvest` owns commits. */
const EMPTY_COMMIT_SOURCE: GitCommitHarvestSourceContract = {
  async scanCommits() {
    return { headCommitSha: null, commits: [] };
  },
};

/** True when the harness selector includes this transcript adapter id. */
function includesHarness(
  selector: TranscriptHarnessOption,
  harnessId: TranscriptHarnessId,
): boolean {
  return selector === "all" || selector === harnessId;
}

/**
 * Resolves the opt-in LLM adapter for `wikiwiz distill` (`D014`, `D023`).
 *
 * Precedence:
 * 1. Explicit legacy `WIKIWIZ_BYOK_*` env vars (headless CI / script compatibility).
 * 2. Global `~/.wikiwiz/ai-settings.json` (`source: "ollama"` | `"api-key"` via OS `CredentialVault`
 *    | explicitly saved `"host-builtin"` with an available host-agent CLI).
 * 3. Otherwise `createNoopLlmAdapter()` (deterministic fallback, zero network calls).
 */
function resolveDistillLlm(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly workspacePath: string;
  readonly globalSettings: AiGlobalSettings;
  readonly globalSettingsExists: boolean;
  readonly credentialVault: CredentialVault;
}): WikiWizLlmAdapter {
  const legacyConfig = readByokConfigFromEnv(
    input.env as Readonly<Record<string, string | undefined>>,
  );
  if (legacyConfig.enabled) {
    const adapter = createByokLlmAdapter({ config: legacyConfig });
    return adapter.isAvailable() ? adapter : createNoopLlmAdapter();
  }

  const { globalSettings, globalSettingsExists, credentialVault } = input;
  if (globalSettings.source === "off") {
    return createNoopLlmAdapter();
  }
  if (globalSettings.source === "host-builtin" && !globalSettingsExists) {
    // Default unconfigured state: stay deterministic with zero subprocess spawns or network calls.
    return createNoopLlmAdapter();
  }

  const hostAgentAdapter =
    globalSettings.source === "host-builtin" && globalSettingsExists
      ? (() => {
          const spec = detectAvailableHostAgentCli({ env: input.env });
          if (spec === null) {
            return undefined;
          }
          return createHostAgentCliAdapter({
            spec,
            env: input.env,
            cwd: input.workspacePath,
          });
        })()
      : undefined;

  const { planeA } = createTwoPlaneLlmAdapters({
    globalSettings,
    credentialVault,
    ...(hostAgentAdapter !== undefined ? { hostAgentAdapter } : {}),
  });
  return planeA.isAvailable() ? planeA : createNoopLlmAdapter();
}

function formatDistillReport(report: DistillReport): string {
  const lines: string[] = [
    `wikiwiz distill: ${report.dryRun ? "planned (dry-run)" : "complete"}`,
    `  workspace: ${report.workspacePath}`,
    `  mode: ${report.mode}${report.mode === "deterministic" ? " (zero API keys, deterministic synthesizer)" : " (opt-in BYOK/Ollama)"}`,
    `  harness: ${report.harness}`,
    `  sessions scanned: ${report.sessionsScanned}`,
  ];
  for (const session of report.sessions.slice(0, 20)) {
    lines.push(
      `    - [${session.harnessId}] ${session.sessionId}: ${session.distilled ? `captured ${session.captured.length}` : session.reason}`,
    );
  }
  if (report.stagedProposals.length > 0) {
    lines.push(`  staged proposals: ${report.stagedProposals.length}`);
    for (const proposal of report.stagedProposals.slice(0, 12)) {
      lines.push(`    - ${proposal.proposalId} ${proposal.operation} ${proposal.targetNodeId}`);
    }
  }
  if (report.candidatePaths.length > 0) {
    lines.push(`  candidate files:`);
    for (const candidatePath of report.candidatePaths.slice(0, 12)) {
      lines.push(`    - ${candidatePath}`);
    }
  }
  if (report.note !== undefined) {
    lines.push(`  note: ${report.note}`);
  }
  lines.push(`  network calls: ${report.networkCalls}`, "");
  return lines.join("\n");
}

/** Runs the opt-in LLM path over the discovered sessions. */
async function runLlmDistillation(
  input: {
    readonly args: DistillArgs;
    readonly workspacePath: string;
    readonly projectRoot: string;
    readonly llm: WikiWizLlmAdapter;
    readonly env: NodeJS.ProcessEnv;
    readonly credentialVault: CredentialVault;
    readonly userHomeDir?: string;
  },
): Promise<{ sessions: DistillSessionReport[]; summaries: readonly DshSessionTrajectorySummary[] }> {
  const adapters = defaultTranscriptAdapters().filter((adapter) =>
    includesHarness(input.args.harness, adapter.harnessId),
  );
  const distiller = createHostNeutralSessionDistiller({
    openRuntime: (workspacePath: string) =>
      openWorkspaceRuntime({ workspacePath, mode: HOST_TOOL_READ_MODE }),
    llm: input.llm,
    producerId: "cli:distill",
    modelTier: "economy",
    aiSettings: createWikiWizAiSettingsStore({
      env: input.env,
      credentialVault: input.credentialVault,
      useGlobalDefaults: true,
    }),
  });

  const sessionReports: DistillSessionReport[] = [];
  const summaries: DshSessionTrajectorySummary[] = [];
  const limit = input.args.maxSessions ?? DEFAULT_DISTILL_SESSION_LIMIT;

  const scanRoots = [...new Set([input.projectRoot, input.workspacePath])];
  const seenSessionKeys = new Set<string>();

  for (const adapter of adapters) {
    const discoveredArtifacts: Awaited<ReturnType<typeof adapter.discoverSessions>>[number][] = [];
    for (const scanRoot of scanRoots) {
      try {
        const found = await adapter.discoverSessions({
          workspaceRoot: scanRoot,
          ...(input.args.sessionId !== undefined ? { sessionId: input.args.sessionId } : {}),
          ...(input.args.sinceIso !== undefined ? { sinceIso: input.args.sinceIso } : {}),
          ...(input.userHomeDir !== undefined ? { homeDir: input.userHomeDir } : {}),
          limit,
        });
        for (const artifact of found) {
          const key = `${adapter.harnessId}:${artifact.sessionId}`;
          if (!seenSessionKeys.has(key)) {
            seenSessionKeys.add(key);
            discoveredArtifacts.push(artifact);
          }
        }
      } catch {
        // A broken harness installation must not fail the whole run.
      }
    }
    for (const artifact of discoveredArtifacts.slice(0, limit)) {
      let slice;
      try {
        slice = await adapter.readIncrementalSlice(artifact, -1);
      } catch {
        continue;
      }
      summaries.push({
        sessionId: slice.sessionId,
        cwd: artifact.workspaceRoot,
        origin: "unknown",
        parentSessionId: null,
        title: slice.title,
        providerId: null,
        modelId: null,
        createdAtIso: artifact.createdAtIso,
        lastEventAtIso: artifact.lastEventAtIso,
        mtimeMs: artifact.mtimeMs,
        frameCount: 0,
        eventCount: slice.turns.length,
        completedTurnCount: slice.turns.filter((turn) => turn.role === "assistant").length,
        interruptedTurnCount: 0,
        toolErrorExcerpts: slice.toolErrorExcerpts,
        escalationExcerpts: slice.escalationExcerpts,
        referencedPaths: slice.referencedPaths,
        referencedWorkRefs: slice.referencedWorkRefs,
      });
      if (input.args.dryRun) {
        sessionReports.push({
          sessionId: slice.sessionId,
          harnessId: adapter.harnessId,
          distilled: false,
          reason: "dry-run",
          watermarkSeq: slice.watermarkSeq,
          captured: [],
        });
        continue;
      }
      const result: HostNeutralDistillationResult = await distiller.distillSlice({
        sessionId: slice.sessionId,
        workspaceRoot: input.workspacePath,
        slice,
        sessionTitle: slice.title,
      });
      sessionReports.push({
        sessionId: result.sessionId,
        harnessId: adapter.harnessId,
        distilled: result.distilled,
        reason: result.reason ?? (result.distilled ? "captured" : "routine"),
        watermarkSeq: result.watermarkSeq,
        captured: result.captured.map((receipt) => receipt.nodeId),
      });
    }
  }
  return { sessions: sessionReports, summaries };
}

/**
 * Deterministic fallback: the locked `DailyHarvester` + `DeterministicRuleSynthesizer` over the
 * harness-scoped transcripts only.
 */
async function runDeterministicDistillation(input: {
  readonly args: DistillArgs;
  readonly workspacePath: string;
  readonly projectRoot: string;
  readonly dryRun: boolean;
  readonly userHomeDir?: string;
}): Promise<{
  sessions: readonly DistillSessionReport[];
  stagedProposals: readonly StagedProposalRecord[];
  candidatePaths: readonly string[];
  sessionsScanned: number;
}> {
  const adapters = defaultTranscriptAdapters().filter((adapter) =>
    includesHarness(input.args.harness, adapter.harnessId),
  );
  const composite = new CompositeSessionTrajectorySource({
    adapters,
    ...(input.userHomeDir !== undefined ? { homeDir: input.userHomeDir } : {}),
  });
  const limit = input.args.maxSessions ?? DEFAULT_DISTILL_SESSION_LIMIT;
  const scanRoots = [...new Set([input.projectRoot, input.workspacePath])];
  const scopedSource: SessionTrajectorySourceContract = {
    async scanTrajectories(options: SessionTrajectoryScanOptions) {
      const seenIds = new Set<string>();
      const collected: DshSessionTrajectorySummary[] = [];
      for (const scanRoot of scanRoots) {
        const summaries = await composite.scanTrajectories({
          ...options,
          workspaceRoot: scanRoot,
          limit,
        });
        for (const summary of summaries) {
          if (!seenIds.has(summary.sessionId)) {
            seenIds.add(summary.sessionId);
            collected.push(summary);
          }
        }
      }
      const sessionId = input.args.sessionId;
      return sessionId === undefined
        ? collected.slice(0, limit)
        : collected.filter((summary) => summary.sessionId === sessionId);
    },
  };

  if (input.workspacePath.length === 0) {
    return { sessions: [], stagedProposals: [], candidatePaths: [], sessionsScanned: 0 };
  }
  // Read canonical truth before creating sidecars: a broken workspace must fail without leaving
  // fresh `.wikiwiz/*.sqlite` files behind (mirrors `wikiwiz harvest`).
  const snapshot = readCanonicalSnapshot(input.workspacePath);
  const sidecars = openWorkspaceSidecars(input.workspacePath);
  try {
    const harvester = createDailyHarvester();
    const report = await harvester.runDailyHarvest({
      workspaceRoot: input.workspacePath,
      dryRun: input.dryRun,
      vaultSource: { readSnapshot: () => snapshot },
      stagingStore: sidecars.stagingStore,
      telemetryStore: sidecars.telemetryStore,
      trajectorySource: scopedSource,
      commitSource: EMPTY_COMMIT_SOURCE,
      executionAdapter: null,
      ...(input.args.sinceIso !== undefined ? { sinceIso: input.args.sinceIso } : {}),
    });
    return {
      sessions: [],
      stagedProposals: report.stagedProposals,
      candidatePaths: report.candidateProposals.map((proposal) => proposal.targetRelativePath),
      sessionsScanned: report.run.sessionsScanned ?? 0,
    };
  } finally {
    closeWorkspaceSidecars(sidecars);
  }
}

/**
 * Extracts a known harness id that lacks a local transcript adapter so `wikiwiz distill` can
 * validate all remaining flags normally and emit an honest zero-session notice (`D016`, `WOS-113`).
 */
function extractNoAdapterHarnessArg(argv: readonly string[]): {
  readonly normalizedArgv: readonly string[];
  readonly noAdapterHarness: NoLocalTranscriptAdapterHarness | null;
} {
  const known = new Set<string>(NO_LOCAL_TRANSCRIPT_ADAPTER_HARNESSES);
  const normalized = [...argv];
  let matched: NoLocalTranscriptAdapterHarness | null = null;
  for (let index = 0; index < normalized.length; index += 1) {
    const token = normalized[index]!;
    if (token === "--") {
      break;
    }
    if (token === "--harness" && index + 1 < normalized.length) {
      const value = normalized[index + 1]!;
      if (known.has(value)) {
        matched = value as NoLocalTranscriptAdapterHarness;
        normalized[index + 1] = "all";
      }
      index += 1;
      continue;
    }
    if (token.startsWith("--harness=")) {
      const value = token.slice("--harness=".length);
      if (known.has(value)) {
        matched = value as NoLocalTranscriptAdapterHarness;
        normalized[index] = "--harness=all";
      }
    }
  }
  return { normalizedArgv: normalized, noAdapterHarness: matched };
}

/** Executes `wikiwiz distill` and returns its process exit code. */
export async function runDistillCommand(
  argv: readonly string[],
  io: CliStreams,
  dependencies: {
    readonly env?: NodeJS.ProcessEnv;
    readonly spawnBackgroundSweep?: (input: SpawnDetachedBackgroundSweepInput) => boolean;
  } = {},
): Promise<number> {
  const { normalizedArgv, noAdapterHarness } = extractNoAdapterHarnessArg(argv);
  const args = parseDistillArgs(normalizedArgv, io.cwd);
  if (args.help) {
    io.stdout.write(DISTILL_USAGE);
    return 0;
  }

  const env = dependencies.env ?? process.env;
  if (isWikiWizSweepSubprocess(env)) {
    const emptyReport: DistillReport = {
      workspacePath: args.workspaceRoot,
      mode: "deterministic",
      harness: noAdapterHarness ?? args.harness,
      sessionsScanned: 0,
      sessions: [],
      stagedProposals: [],
      candidatePaths: [],
      dryRun: args.dryRun,
      networkCalls: 0,
    };
    if (args.json) {
      io.stdout.write(jsonDocument(emptyReport));
    }
    return 0;
  }

  const homeDir = resolveWikiWizHomeDir(env);
  const sweepTarget = resolveSweepVaultTarget(args.workspaceRoot, { homeDir, env });
  const workspacePath =
    sweepTarget?.vaultRoot ?? resolveCanonicalWorkspaceRoot(args.workspaceRoot, { homeDir });
  const projectRoot = sweepTarget?.projectRoot ?? workspacePath;
  if (workspacePath === null || projectRoot === null) {
    io.stderr.write(
      `wikiwiz distill: "${args.workspaceRoot}" is not an initialized WikiWiz vault (missing ${WORKSPACE_MANIFEST_RELATIVE_PATH})\n`,
    );
    return 1;
  }
  if (readWorkspaceManifestAt(workspacePath) === null) {
    io.stderr.write(
      `wikiwiz distill: ${workspacePath} has an unreadable ${WORKSPACE_MANIFEST_RELATIVE_PATH}\n`,
    );
    return 1;
  }

  const credentialVault = createCredentialVault({ env });
  const globalAiStore = createGlobalAiSettingsStore({ env, credentialVault });
  const globalSettingsExists = fs.existsSync(globalAiStore.getPersistencePath());
  const globalSettings = await globalAiStore.read();

  if (!globalSettings.autoReviewFinishedChats) {
    const report: DistillReport = {
      workspacePath,
      mode: "deterministic",
      harness: noAdapterHarness ?? args.harness,
      sessionsScanned: 0,
      sessions: [],
      stagedProposals: [],
      candidatePaths: [],
      dryRun: args.dryRun,
      note: "Auto-review finished chats is disabled in global AI settings (~/.wikiwiz/ai-settings.json); skipping distillation.",
      networkCalls: 0,
    };
    io.stdout.write(args.json ? jsonDocument(report) : formatDistillReport(report));
    return 0;
  }

  const llm = resolveDistillLlm({
    env,
    workspacePath,
    globalSettings,
    globalSettingsExists,
    credentialVault,
  });
  const mode: DistillReport["mode"] = llm.isAvailable() ? "llm" : "deterministic";

  if (noAdapterHarness !== null) {
    const report: DistillReport = {
      workspacePath,
      mode,
      harness: noAdapterHarness,
      sessionsScanned: 0,
      sessions: [],
      stagedProposals: [],
      candidatePaths: [],
      dryRun: args.dryRun,
      note: `"${noAdapterHarness}" does not expose a stable local transcript format for offline distillation; use wikiwiz_capture or Stop hooks during sessions instead.`,
      networkCalls: 0,
    };
    io.stdout.write(args.json ? jsonDocument(report) : formatDistillReport(report));
    return 0;
  }

  let sessions: readonly DistillSessionReport[] = [];
  let stagedProposals: readonly StagedProposalRecord[] = [];
  let candidatePaths: readonly string[] = [];
  let sessionsScanned = 0;
  const userHomeDir =
    typeof env["HOME"] === "string" && env["HOME"].trim().length > 0
      ? path.resolve(env["HOME"].trim())
      : undefined;

  if (mode === "llm") {
    const result = await runLlmDistillation({
      args,
      workspacePath,
      projectRoot,
      llm,
      env,
      credentialVault,
      ...(userHomeDir !== undefined ? { userHomeDir } : {}),
    });
    sessions = result.sessions;
    sessionsScanned = result.sessions.length;
  } else {
    const result = await runDeterministicDistillation({
      args,
      workspacePath,
      projectRoot,
      dryRun: args.dryRun,
      ...(userHomeDir !== undefined ? { userHomeDir } : {}),
    });
    sessions = result.sessions;
    stagedProposals = result.stagedProposals;
    candidatePaths = result.candidatePaths;
    sessionsScanned = Math.max(result.sessionsScanned, result.sessions.length);
  }

  // Layer B (`D023` §6): after distillation closes sidecars, check the 10-minute `session-end`
  // cooldown (including bounded transcript mtime check for this harness) and spawn the detached
  // full `wikiwiz sweep` worker without blocking the `SessionEnd` hook timeout.
  if (!args.dryRun && !args.json) {
    try {
      const eligibility = await evaluateAutoSweepEligibility({
        workspacePath,
        trigger: "session-end",
        ...(args.harness !== "all" ? { harnessId: args.harness } : {}),
        ...(userHomeDir !== undefined ? { userHomeDir } : {}),
        env,
      });
      if (eligibility.eligible) {
        const spawner = dependencies.spawnBackgroundSweep ?? spawnDetachedBackgroundSweep;
        spawner({
          workspacePath: eligibility.vaultRoot ?? workspacePath,
          trigger: "session-end",
          env,
        });
      }
    } catch {
      // Best-effort background sweep trigger must never break `wikiwiz distill`.
    }
  }

  const report: DistillReport = {
    workspacePath,
    mode,
    harness: args.harness,
    sessionsScanned,
    sessions,
    stagedProposals,
    candidatePaths,
    dryRun: args.dryRun,
    networkCalls: 0,
  };
  io.stdout.write(args.json ? jsonDocument(report) : formatDistillReport(report));
  return 0;
}
