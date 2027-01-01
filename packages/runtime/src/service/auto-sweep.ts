/**
 * Automated cross-harness Sweeper eligibility, dirty-gating & host coordinator (`D023` §6).
 *
 * Unifies Layer A (in-process idle / on-open auto-sweeps in DSH, VS Code, and MCP hosts) and
 * Layer B (non-blocking detached `wikiwiz sweep --background` spawns from `Stop` / `SessionEnd`
 * hooks) behind one cooldown + dirty-check + cooperative-lease policy:
 *
 * - In-session (`idle` / `stop-hook`): 30-minute cooldown + 3-minute quiet settle for host timers.
 * - Explicit `SessionEnd` (`session-end`): 10-minute cooldown (no quiet settle wait).
 * - On-open catch-up (`on-open`): 4-hour stale threshold + 20-second boot settle.
 * - Manual `Run` (`manual`): always bypasses cooldown (still honors the 10-minute `SweepLease`).
 *
 * Clean vaults exit in milliseconds with zero LLM calls and zero outbound network calls.
 */

import fs from "node:fs";
import path from "node:path";

import {
  defaultTranscriptAdapters,
  openStagingStore,
  resolveSidecarPath,
} from "@wikiwiz/core";
import type { SessionTranscriptAdapter, TranscriptHarnessId } from "@wikiwiz/core";

import { createGlobalAiSettingsStore } from "../ai-settings.js";
import { readHeadSha } from "../git-sync.js";
import { isWikiWizSweepSubprocess } from "../llm.js";
import { resolveCanonicalWorkspaceRoot } from "../runtime.js";
import { withWorkspaceTelemetry } from "../telemetry.js";
import { hasWikiWizManifest, resolveVaultLocation } from "../vault.js";
import { resolveWikiWizHomeDir } from "../workspace-registry.js";
import type { StorageMode } from "@wikiwiz/core";

/** Opt-out env var disabling background automatic sweep spawning/scheduling (tests / CI). */
export const WIKIWIZ_NO_BACKGROUND_SWEEP_ENV_VAR = "WIKIWIZ_NO_BACKGROUND_SWEEP" as const;

/** Minimum interval between automatic in-session sweeps per vault (`30` minutes). */
export const AUTO_SWEEP_IN_SESSION_COOLDOWN_MS = 30 * 60 * 1000;

/** Minimum interval before an explicit `SessionEnd` trigger re-sweeps (`10` minutes). */
export const AUTO_SWEEP_SESSION_END_COOLDOWN_MS = 10 * 60 * 1000;

/** Quiet settle window after host activity before firing an idle sweep (`3` minutes). */
export const AUTO_SWEEP_QUIET_SETTLE_MS = 3 * 60 * 1000;

/** Minimum staleness before an on-open catch-up sweep runs automatically (`4` hours). */
export const AUTO_SWEEP_ON_OPEN_STALE_MS = 4 * 60 * 60 * 1000;

/** Delay after host boot / workspace open before checking catch-up eligibility (`20` seconds). */
export const AUTO_SWEEP_BOOT_SETTLE_MS = 20 * 1000;

/** Fallback transcript scan lookback when a vault has never been swept yet (`24` hours). */
const COLD_START_TRANSCRIPT_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** Supported automatic + manual Sweeper trigger kinds. */
export const AUTO_SWEEP_TRIGGER_KINDS = [
  "idle",
  "on-open",
  "stop-hook",
  "session-end",
  "manual",
] as const;

export type AutoSweepTriggerKind = (typeof AUTO_SWEEP_TRIGGER_KINDS)[number];

export type AutoSweepDirtyReason =
  | "new-commits"
  | "new-transcripts"
  | "new-context-misses"
  | "new-pending-proposals";

export type AutoSweepSkipReason =
  | "background-sweep-disabled"
  | "sweep-subprocess"
  | "auto-review-disabled"
  | "uninitialized-vault"
  | "lease-held"
  | "cooldown-active"
  | "not-dirty";

/** Resolved vault + linked project target for both `in-repo` and `managed-separate` layouts. */
export interface SweepVaultTarget {
  readonly mode: StorageMode;
  readonly vaultRoot: string;
  readonly projectRoot: string;
}

export interface ResolveSweepVaultOptions {
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly registryPath?: string;
}

/**
 * Resolves a project directory, linked Git worktree, or managed vault path into its canonical
 * `{ vaultRoot, projectRoot, mode }` pair (`D008`, `D018`), or `null` when uninitialized.
 */
export function resolveSweepVaultTarget(
  candidateDir: string | undefined,
  options: ResolveSweepVaultOptions = {},
): SweepVaultTarget | null {
  if (typeof candidateDir !== "string" || candidateDir.trim().length === 0) {
    return null;
  }
  const resolvedCandidate = path.resolve(candidateDir.trim());
  const resolvedHomeDir =
    options.homeDir ??
    (options.env !== undefined ? resolveWikiWizHomeDir(options.env) : undefined);
  const storageHomeOptions = {
    ...(resolvedHomeDir !== undefined ? { homeDir: resolvedHomeDir } : {}),
    ...(options.registryPath !== undefined ? { registryPath: options.registryPath } : {}),
  };

  try {
    const location = resolveVaultLocation(resolvedCandidate, storageHomeOptions);
    if (location.mode === "managed-separate" && hasWikiWizManifest(location.vaultRoot)) {
      return {
        mode: "managed-separate",
        vaultRoot: path.resolve(location.vaultRoot),
        projectRoot: path.resolve(location.projectRoot),
      };
    }
  } catch {
    // Fall through to in-repo canonical resolution below.
  }

  const canonical = resolveCanonicalWorkspaceRoot(resolvedCandidate);
  if (canonical !== null && hasWikiWizManifest(canonical)) {
    return {
      mode: "in-repo",
      vaultRoot: canonical,
      projectRoot: canonical,
    };
  }

  if (hasWikiWizManifest(resolvedCandidate)) {
    return {
      mode: "in-repo",
      vaultRoot: resolvedCandidate,
      projectRoot: resolvedCandidate,
    };
  }

  return null;
}

/** Returns `true` when background auto-sweeping is explicitly disabled via env var. */
export function isBackgroundSweepDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[WIKIWIZ_NO_BACKGROUND_SWEEP_ENV_VAR];
  if (typeof raw !== "string") {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export interface AutoSweepEligibilityInput {
  readonly workspacePath: string;
  readonly trigger: AutoSweepTriggerKind;
  readonly nowMs?: number;
  readonly inSessionCooldownMs?: number;
  readonly sessionEndCooldownMs?: number;
  readonly onOpenStaleMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  /** `$WIKIWIZ_HOME` override (`~/.wikiwiz`) for vault bindings and `ai-settings.json`. */
  readonly homeDir?: string;
  /** OS user home directory (`~`) for harness transcript discovery (defaults to `env.HOME`). */
  readonly userHomeDir?: string;
  readonly registryPath?: string;
  /** Explicit override for `autoReviewFinishedChats` (reads `~/.wikiwiz/ai-settings.json` when omitted). */
  readonly autoReviewEnabled?: boolean;
  /** Optional harness filter when scanning transcript mtimes. */
  readonly harnessId?: TranscriptHarnessId;
  /** Optional transcript adapters override (tests). */
  readonly transcriptAdapters?: readonly SessionTranscriptAdapter[];
  /** Skip transcript mtime discovery (default `false` in async evaluator, always `true` in sync). */
  readonly skipTranscriptCheck?: boolean;
}

export interface AutoSweepEligibilityResult {
  readonly eligible: boolean;
  readonly reason: "eligible" | AutoSweepSkipReason;
  readonly trigger: AutoSweepTriggerKind;
  readonly dirtyReasons: readonly AutoSweepDirtyReason[];
  readonly vaultRoot?: string;
  readonly projectRoot?: string;
  readonly workspaceId?: string;
  readonly lastSweepAtIso?: string | null;
  readonly nextEligibleAtIso?: string | null;
}

function requiredCooldownMsForTrigger(
  trigger: AutoSweepTriggerKind,
  input: Pick<
    AutoSweepEligibilityInput,
    "inSessionCooldownMs" | "sessionEndCooldownMs" | "onOpenStaleMs"
  >,
): number {
  switch (trigger) {
    case "manual":
      return 0;
    case "session-end":
      return Math.max(0, input.sessionEndCooldownMs ?? AUTO_SWEEP_SESSION_END_COOLDOWN_MS);
    case "on-open":
      return Math.max(0, input.onOpenStaleMs ?? AUTO_SWEEP_ON_OPEN_STALE_MS);
    case "idle":
    case "stop-hook":
      return Math.max(0, input.inSessionCooldownMs ?? AUTO_SWEEP_IN_SESSION_COOLDOWN_MS);
  }
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (typeof iso !== "string" || iso.trim().length === 0) {
    return null;
  }
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

interface TelemetrySweepState {
  readonly workspaceId: string;
  readonly leaseHeld: boolean;
  readonly lastSweepAtMs: number | null;
  readonly lastSweepAtIso: string | null;
  readonly lastCommitSha: string | null;
  readonly hasNewContextMisses: boolean;
}

function readTelemetrySweepState(vaultRoot: string, nowMs: number): TelemetrySweepState | null {
  return withWorkspaceTelemetry(vaultRoot, (handle) => {
    const { workspaceId, telemetryStore } = handle;
    const activeLease = telemetryStore.getSweepLease(workspaceId);
    const leaseExpiresMs = parseIsoMs(activeLease?.expiresAt);
    const leaseHeld = leaseExpiresMs !== null && leaseExpiresMs > nowMs;

    const journal = telemetryStore.getSweepJournal(workspaceId);
    const latestJournal =
      journal !== null && journal.entries.length > 0
        ? journal.entries[journal.entries.length - 1]
        : null;
    const journalMs = parseIsoMs(latestJournal?.finishedAt ?? latestJournal?.startedAt);

    const recentRuns = telemetryStore.listMetabolismRuns({
      workspaceId,
      cadence: "daily-harvester",
      limit: 5,
    });
    // Only full Sweeper runs (`metabolismRunNow` writes `sweeperScope` into `summaryJson`) count
    // toward auto-sweep cooldown; transcript-only `wikiwiz distill` runs must not block `SessionEnd`
    // from spawning the full corpus Sweeper (`D023` §6).
    const latestFullSweepRun =
      recentRuns.find(
        (run) =>
          (run.status === "succeeded" || run.status === "failed") &&
          Array.isArray(run.summaryJson?.["sweeperScope"]),
      ) ?? null;
    const runMs = parseIsoMs(latestFullSweepRun?.completedAt ?? latestFullSweepRun?.startedAt);

    let lastSweepAtMs: number | null = null;
    let lastSweepAtIso: string | null = null;
    let lastCommitSha: string | null = null;
    if (journalMs !== null && (runMs === null || journalMs >= runMs)) {
      lastSweepAtMs = journalMs;
      lastSweepAtIso = latestJournal?.finishedAt ?? latestJournal?.startedAt ?? null;
      lastCommitSha = latestJournal?.commitRange?.headSha ?? latestFullSweepRun?.sourceCommitSha ?? null;
    } else if (runMs !== null) {
      lastSweepAtMs = runMs;
      lastSweepAtIso = latestFullSweepRun?.completedAt ?? latestFullSweepRun?.startedAt ?? null;
      lastCommitSha = latestFullSweepRun?.sourceCommitSha ?? latestJournal?.commitRange?.headSha ?? null;
    }

    const unresolvedMisses = telemetryStore.listUnresolvedContextMisses(5);
    const hasNewContextMisses = unresolvedMisses.some((miss) => {
      const createdMs = parseIsoMs(miss.createdAt);
      if (lastSweepAtMs === null) {
        return true;
      }
      return createdMs !== null && createdMs > lastSweepAtMs;
    });

    return {
      workspaceId,
      leaseHeld,
      lastSweepAtMs,
      lastSweepAtIso,
      lastCommitSha,
      hasNewContextMisses,
    };
  });
}

function hasNewPendingProposals(vaultRoot: string, lastSweepAtMs: number | null): boolean {
  let stagingPath: string;
  try {
    stagingPath = resolveSidecarPath(vaultRoot, "staging.sqlite");
  } catch {
    return false;
  }
  if (!fs.existsSync(stagingPath)) {
    return false;
  }
  let store: ReturnType<typeof openStagingStore> | null = null;
  try {
    store = openStagingStore(stagingPath);
    const pending = store.listProposals({ status: "pending", limit: 5 });
    return pending.some((proposal) => {
      if (lastSweepAtMs === null) {
        return true;
      }
      const updatedMs = parseIsoMs(proposal.updatedAt) ?? parseIsoMs(proposal.createdAt);
      return updatedMs !== null && updatedMs > lastSweepAtMs;
    });
  } catch {
    return false;
  } finally {
    try {
      store?.close();
    } catch {
      // Best-effort close.
    }
  }
}

function resolveAutoReviewEnabled(input: AutoSweepEligibilityInput): boolean {
  if (typeof input.autoReviewEnabled === "boolean") {
    return input.autoReviewEnabled;
  }
  try {
    const store = createGlobalAiSettingsStore({
      ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
      ...(input.env !== undefined ? { env: input.env } : {}),
    });
    return store.isAutoReviewEnabled();
  } catch {
    return true;
  }
}

interface SyncPrecheckInternal {
  readonly fastResult?: AutoSweepEligibilityResult;
  readonly target?: SweepVaultTarget;
  readonly state?: TelemetrySweepState;
  readonly dirtyReasons: AutoSweepDirtyReason[];
}

function evaluateSyncPrecheck(input: AutoSweepEligibilityInput): SyncPrecheckInternal {
  const env = input.env ?? process.env;
  const nowMs = input.nowMs ?? Date.now();

  if (input.trigger !== "manual" && isBackgroundSweepDisabledByEnv(env)) {
    return {
      dirtyReasons: [],
      fastResult: {
        eligible: false,
        reason: "background-sweep-disabled",
        trigger: input.trigger,
        dirtyReasons: [],
      },
    };
  }
  if (input.trigger !== "manual" && isWikiWizSweepSubprocess(env)) {
    return {
      dirtyReasons: [],
      fastResult: {
        eligible: false,
        reason: "sweep-subprocess",
        trigger: input.trigger,
        dirtyReasons: [],
      },
    };
  }
  if (input.trigger !== "manual" && !resolveAutoReviewEnabled(input)) {
    return {
      dirtyReasons: [],
      fastResult: {
        eligible: false,
        reason: "auto-review-disabled",
        trigger: input.trigger,
        dirtyReasons: [],
      },
    };
  }

  const target = resolveSweepVaultTarget(input.workspacePath, {
    ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
    env,
    ...(input.registryPath !== undefined ? { registryPath: input.registryPath } : {}),
  });
  if (target === null) {
    return {
      dirtyReasons: [],
      fastResult: {
        eligible: false,
        reason: "uninitialized-vault",
        trigger: input.trigger,
        dirtyReasons: [],
      },
    };
  }

  const state = readTelemetrySweepState(target.vaultRoot, nowMs);
  if (state === null) {
    return {
      dirtyReasons: [],
      fastResult: {
        eligible: false,
        reason: "uninitialized-vault",
        trigger: input.trigger,
        dirtyReasons: [],
        vaultRoot: target.vaultRoot,
        projectRoot: target.projectRoot,
      },
    };
  }

  if (state.leaseHeld) {
    return {
      dirtyReasons: [],
      fastResult: {
        eligible: false,
        reason: "lease-held",
        trigger: input.trigger,
        dirtyReasons: [],
        vaultRoot: target.vaultRoot,
        projectRoot: target.projectRoot,
        workspaceId: state.workspaceId,
        lastSweepAtIso: state.lastSweepAtIso,
      },
    };
  }

  const cooldownMs = requiredCooldownMsForTrigger(input.trigger, input);
  if (
    input.trigger !== "manual" &&
    state.lastSweepAtMs !== null &&
    nowMs - state.lastSweepAtMs < cooldownMs
  ) {
    return {
      dirtyReasons: [],
      fastResult: {
        eligible: false,
        reason: "cooldown-active",
        trigger: input.trigger,
        dirtyReasons: [],
        vaultRoot: target.vaultRoot,
        projectRoot: target.projectRoot,
        workspaceId: state.workspaceId,
        lastSweepAtIso: state.lastSweepAtIso,
        nextEligibleAtIso: new Date(state.lastSweepAtMs + cooldownMs).toISOString(),
      },
    };
  }

  const dirtyReasons: AutoSweepDirtyReason[] = [];
  const projectHeadSha = readHeadSha(target.projectRoot);
  const vaultHeadSha =
    target.vaultRoot !== target.projectRoot ? readHeadSha(target.vaultRoot) : null;
  const effectiveHeadSha = projectHeadSha ?? vaultHeadSha;
  if (effectiveHeadSha !== null && effectiveHeadSha !== state.lastCommitSha) {
    dirtyReasons.push("new-commits");
  }
  if (state.hasNewContextMisses) {
    dirtyReasons.push("new-context-misses");
  }
  if (hasNewPendingProposals(target.vaultRoot, state.lastSweepAtMs)) {
    dirtyReasons.push("new-pending-proposals");
  }

  return { target, state, dirtyReasons };
}

/**
 * Synchronous, sub-5ms auto-sweep eligibility check used by latency-sensitive hooks (`Stop`)
 * before spawning a detached `wikiwiz sweep --background` worker.
 */
export function evaluateAutoSweepEligibilitySync(
  input: AutoSweepEligibilityInput,
): AutoSweepEligibilityResult {
  const precheck = evaluateSyncPrecheck(input);
  if (precheck.fastResult !== undefined) {
    return precheck.fastResult;
  }
  const { target, state, dirtyReasons } = precheck;
  if (target === undefined || state === undefined) {
    return {
      eligible: false,
      reason: "uninitialized-vault",
      trigger: input.trigger,
      dirtyReasons: [],
    };
  }
  if (input.trigger !== "manual" && dirtyReasons.length === 0) {
    return {
      eligible: false,
      reason: "not-dirty",
      trigger: input.trigger,
      dirtyReasons: [],
      vaultRoot: target.vaultRoot,
      projectRoot: target.projectRoot,
      workspaceId: state.workspaceId,
      lastSweepAtIso: state.lastSweepAtIso,
    };
  }
  return {
    eligible: true,
    reason: "eligible",
    trigger: input.trigger,
    dirtyReasons,
    vaultRoot: target.vaultRoot,
    projectRoot: target.projectRoot,
    workspaceId: state.workspaceId,
    lastSweepAtIso: state.lastSweepAtIso,
  };
}

/**
 * Full async auto-sweep eligibility evaluator (`D023` §6): checks cheap O(1) Git/SQLite signals
 * first, and only scans bounded workspace transcript mtimes when no faster signal fired yet.
 */
export async function evaluateAutoSweepEligibility(
  input: AutoSweepEligibilityInput,
): Promise<AutoSweepEligibilityResult> {
  const precheck = evaluateSyncPrecheck(input);
  if (precheck.fastResult !== undefined) {
    return precheck.fastResult;
  }
  const { target, state, dirtyReasons } = precheck;
  if (target === undefined || state === undefined) {
    return {
      eligible: false,
      reason: "uninitialized-vault",
      trigger: input.trigger,
      dirtyReasons: [],
    };
  }

  if (
    input.trigger !== "manual" &&
    dirtyReasons.length === 0 &&
    input.skipTranscriptCheck !== true
  ) {
    const nowMs = input.nowMs ?? Date.now();
    const env = input.env ?? process.env;
    const transcriptHomeDir =
      input.userHomeDir ??
      (typeof env["HOME"] === "string" && env["HOME"].trim().length > 0
        ? path.resolve(env["HOME"].trim())
        : undefined);
    const sinceMtimeMs =
      state.lastSweepAtMs !== null
        ? state.lastSweepAtMs
        : Math.max(0, nowMs - COLD_START_TRANSCRIPT_LOOKBACK_MS);
    const adapters = (input.transcriptAdapters ?? defaultTranscriptAdapters()).filter(
      (adapter) => input.harnessId === undefined || adapter.harnessId === input.harnessId,
    );
    for (const adapter of adapters) {
      try {
        const discovered = await adapter.discoverSessions({
          workspaceRoot: target.projectRoot,
          sinceMtimeMs,
          limit: 1,
          ...(transcriptHomeDir !== undefined ? { homeDir: transcriptHomeDir } : {}),
        });
        if (discovered.some((artifact) => artifact.mtimeMs > (state.lastSweepAtMs ?? 0))) {
          dirtyReasons.push("new-transcripts");
          break;
        }
      } catch {
        // Broken harness transcript dirs must never block auto-sweep eligibility.
      }
    }
  }

  if (input.trigger !== "manual" && dirtyReasons.length === 0) {
    return {
      eligible: false,
      reason: "not-dirty",
      trigger: input.trigger,
      dirtyReasons: [],
      vaultRoot: target.vaultRoot,
      projectRoot: target.projectRoot,
      workspaceId: state.workspaceId,
      lastSweepAtIso: state.lastSweepAtIso,
    };
  }

  return {
    eligible: true,
    reason: "eligible",
    trigger: input.trigger,
    dirtyReasons,
    vaultRoot: target.vaultRoot,
    projectRoot: target.projectRoot,
    workspaceId: state.workspaceId,
    lastSweepAtIso: state.lastSweepAtIso,
  };
}

// ============================================================================
// Layer A Host-Process Auto-Sweep Coordinator (`D023` §6)
// ============================================================================

export interface AutoSweepServiceOptions {
  /** Must be `true` to mount Layer A automatic sweeping (default `false` for bare unit tests). */
  readonly enabled: boolean;
  /** Delay before on-open catch-up check runs (defaults to `AUTO_SWEEP_BOOT_SETTLE_MS`). */
  readonly bootSettleMs?: number;
  /** Quiet settle debounce after host activity (defaults to `AUTO_SWEEP_QUIET_SETTLE_MS`). */
  readonly quietSettleMs?: number;
  /** Cooldown between in-session sweeps (defaults to `AUTO_SWEEP_IN_SESSION_COOLDOWN_MS`). */
  readonly inSessionCooldownMs?: number;
  /** Stale age required for on-open catch-up sweeps (defaults to `AUTO_SWEEP_ON_OPEN_STALE_MS`). */
  readonly onOpenStaleMs?: number;
  /** Optional clock injection for deterministic tests. */
  readonly now?: () => number;
  /** Optional transcript adapters override for deterministic offline tests. */
  readonly transcriptAdapters?: readonly SessionTranscriptAdapter[];
  /** Optional callback after an automatic sweep finishes or skips (diagnostics / tests). */
  readonly onSweepSettled?: (event: {
    readonly workspacePath: string;
    readonly trigger: AutoSweepTriggerKind;
    readonly executed: boolean;
    readonly reason: string;
  }) => void;
}

export interface AutoSweepCoordinatorDependencies {
  readonly options: AutoSweepServiceOptions;
  readonly env?: NodeJS.ProcessEnv;
  /** `$WIKIWIZ_HOME` override (`~/.wikiwiz`) for vault bindings and `ai-settings.json`. */
  readonly homeDir?: string;
  /** OS user home directory (`~`) for harness transcript discovery (defaults to `env.HOME`). */
  readonly userHomeDir?: string;
  readonly registryPath?: string;
  readonly isAutoReviewEnabled: () => boolean;
  readonly runSweep: (workspacePath: string, signal: AbortSignal) => Promise<void>;
}

export interface AutoSweepCoordinator {
  /** `true` when Layer A automatic sweeping is mounted AND `Auto-review finished chats` is ON. */
  isActive(): boolean;
  /** Schedules a single boot-settled `on-open` catch-up check for `workspacePath`. */
  scheduleOnOpen(workspacePath: string): void;
  /** Resets the quiet-settle idle debounce timer for `workspacePath`. */
  notifyActivity(workspacePath: string): void;
  /** Immediately evaluates eligibility and runs one sweep when due (serialized per workspace). */
  runIfEligible(workspacePath: string, trigger: AutoSweepTriggerKind): Promise<boolean>;
  /** Reacts to a live toggle of `Auto-review finished chats` (`D023`). */
  onAutoReviewChanged(enabled: boolean, activeWorkspacePath?: string): void;
  /** Cancels every pending timer and aborts any in-flight background sweep. */
  close(): void;
}

/**
 * Coordinates debounced idle + on-open automatic Sweeper passes inside long-lived hosts
 * (DSH, VS Code, MCP server / Claude Desktop) with zero resident OS daemons (`D023` §6).
 */
export function createAutoSweepCoordinator(
  deps: AutoSweepCoordinatorDependencies,
): AutoSweepCoordinator {
  const bootSettleMs = Math.max(0, deps.options.bootSettleMs ?? AUTO_SWEEP_BOOT_SETTLE_MS);
  const quietSettleMs = Math.max(0, deps.options.quietSettleMs ?? AUTO_SWEEP_QUIET_SETTLE_MS);
  const env = deps.env ?? process.env;
  const nowFn = deps.options.now ?? (() => Date.now());

  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const bootTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const inFlight = new Map<string, Promise<boolean>>();
  const abortController = new AbortController();
  let closed = false;

  const isEnabled = (): boolean => {
    if (closed || deps.options.enabled !== true) {
      return false;
    }
    if (isBackgroundSweepDisabledByEnv(env) || isWikiWizSweepSubprocess(env)) {
      return false;
    }
    try {
      return deps.isAutoReviewEnabled();
    } catch {
      return false;
    }
  };

  const clearTimerMap = (map: Map<string, ReturnType<typeof setTimeout>>): void => {
    for (const timer of map.values()) {
      clearTimeout(timer);
    }
    map.clear();
  };

  const normalizeKey = (workspacePath: string): string => {
    const trimmed = typeof workspacePath === "string" ? workspacePath.trim() : "";
    return trimmed.length > 0 ? path.resolve(trimmed) : "";
  };

  const runIfEligible = (
    workspacePath: string,
    trigger: AutoSweepTriggerKind,
  ): Promise<boolean> => {
    const key = normalizeKey(workspacePath);
    if (key.length === 0 || closed) {
      return Promise.resolve(false);
    }
    if (trigger !== "manual" && !isEnabled()) {
      deps.options.onSweepSettled?.({
        workspacePath: key,
        trigger,
        executed: false,
        reason: "auto-review-disabled",
      });
      return Promise.resolve(false);
    }

    const existing = inFlight.get(key);
    if (existing !== undefined) {
      return existing;
    }

    const task = (async (): Promise<boolean> => {
      try {
        const eligibility = await evaluateAutoSweepEligibility({
          workspacePath: key,
          trigger,
          nowMs: nowFn(),
          ...(deps.options.inSessionCooldownMs !== undefined
            ? { inSessionCooldownMs: deps.options.inSessionCooldownMs }
            : {}),
          ...(deps.options.onOpenStaleMs !== undefined
            ? { onOpenStaleMs: deps.options.onOpenStaleMs }
            : {}),
          env,
          ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
          ...(deps.registryPath !== undefined ? { registryPath: deps.registryPath } : {}),
          autoReviewEnabled: isEnabled(),
          ...(deps.options.transcriptAdapters !== undefined
            ? { transcriptAdapters: deps.options.transcriptAdapters }
            : {}),
        });
        if (!eligibility.eligible || closed || abortController.signal.aborted) {
          deps.options.onSweepSettled?.({
            workspacePath: key,
            trigger,
            executed: false,
            reason: eligibility.reason,
          });
          return false;
        }
        await deps.runSweep(eligibility.vaultRoot ?? key, abortController.signal);
        deps.options.onSweepSettled?.({
          workspacePath: key,
          trigger,
          executed: true,
          reason: "succeeded",
        });
        return true;
      } catch (error) {
        deps.options.onSweepSettled?.({
          workspacePath: key,
          trigger,
          executed: false,
          reason: error instanceof Error ? error.message : "sweep-failed",
        });
        return false;
      } finally {
        inFlight.delete(key);
      }
    })();

    inFlight.set(key, task);
    return task;
  };

  const scheduleOnOpen = (workspacePath: string): void => {
    const key = normalizeKey(workspacePath);
    if (key.length === 0 || !isEnabled()) {
      return;
    }
    const existing = bootTimers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      bootTimers.delete(key);
      if (!closed) {
        void runIfEligible(key, "on-open");
      }
    }, bootSettleMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref(): void }).unref();
    }
    bootTimers.set(key, timer);
  };

  const notifyActivity = (workspacePath: string): void => {
    const key = normalizeKey(workspacePath);
    if (key.length === 0 || !isEnabled()) {
      return;
    }
    const existing = idleTimers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      idleTimers.delete(key);
      if (!closed) {
        void runIfEligible(key, "idle");
      }
    }, quietSettleMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref(): void }).unref();
    }
    idleTimers.set(key, timer);
  };

  const onAutoReviewChanged = (enabled: boolean, activeWorkspacePath?: string): void => {
    if (!enabled) {
      clearTimerMap(idleTimers);
      clearTimerMap(bootTimers);
      return;
    }
    if (activeWorkspacePath !== undefined) {
      scheduleOnOpen(activeWorkspacePath);
    }
  };

  const close = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    clearTimerMap(idleTimers);
    clearTimerMap(bootTimers);
    abortController.abort();
  };

  return {
    isActive: isEnabled,
    scheduleOnOpen,
    notifyActivity,
    runIfEligible,
    onAutoReviewChanged,
    close,
  };
}
