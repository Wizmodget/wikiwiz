/**
 * Speed 1 Daily `Economy` Receipt & Session Harvester (`WOS-18`).
 *
 * Pipeline (`spec-context-compiler-and-metabolism` §2 Speed 1):
 * 1. Resolve the durable window from the `daily-harvester` watermark in `.wikiwiz/telemetry.sqlite`
 *    (cold start defaults to `untilIso − 24h`).
 * 2. Collect session trajectories through the default `CompositeSessionTrajectorySource` (DSH
 *    `session.v4.jsonl.zstd` plus Antigravity / Claude Code / Codex transcripts, `D015`),
 *    canonical `refs/heads/main` Git commits, and — when a `FullExecutionAdapterContract` is
 *    injected — completed work receipts and `[NEEDS FRONTIER]` escalation threads into one
 *    `HarvesterInputBundle`.
 * 3. Synthesize deduplicated candidate learnings against canonical `wiki/` nodes and pending
 *    `staging.sqlite` proposals, capped at the playbook proposal band.
 * 4. Unless `dryRun` is set: stage new cards via `StagingStoreContract.submitProposal`, record the
 *    `MetabolismRunRecord`, and advance the watermark.
 *
 * Persistence is strictly injected: a run without `stagingStore`/`telemetryStore` performs every
 * read and synthesis step but writes nothing (the report still carries an in-memory run record).
 * `dryRun: true` guarantees zero writes even when stores are supplied.
 */

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as path from "node:path";

import {
  DAILY_HARVESTER_PRODUCER_ID,
  DAILY_HARVESTER_TARGET_PROPOSAL_BAND,
  HARVESTER_PLAYBOOK_NODE_ID,
} from "../contracts/index.js";
import type {
  CompletedWorkReceipt,
  DailyHarvestOptions,
  DailyHarvestReport,
  DailyHarvesterContract,
  DshSessionTrajectorySummary,
  EscalationThreadReceipt,
  ExecutionScanWindow,
  HarvesterInputBundle,
  HarvesterSynthesizerContract,
  HarvestedGitCommit,
  MetabolismCadence,
  MetabolismRunInput,
  MetabolismRunRecord,
  MetabolismWatermarkRecord,
  ModelTier,
  WorkspaceManifest,
  ProposalSubmission,
  SessionTrajectorySourceContract,
  StagedProposalRecord,
  WikiNode,
} from "../contracts/index.js";
import { parseWorkspaceManifest } from "../parser/index.js";
import { GitCommitHarvestSource } from "./git-commit-source.js";
import { DeterministicRuleSynthesizer } from "./synthesizer.js";
import { CompositeSessionTrajectorySource } from "./adapters/index.js";
import { DEFAULT_ACTIVE_SESSION_WINDOW_MS } from "./trajectory-source.js";

/** Cadence key persisted in `telemetry.sqlite` for this pipeline. */
export const DAILY_HARVESTER_CADENCE: MetabolismCadence = "daily-harvester";

/** Cognitive posture of every harvester run (`ProposalProducerTier: "economy"`). */
export const DAILY_HARVESTER_MODEL_TIER: ModelTier = "economy";

/** Cold-start lookback window when no watermark exists yet (`untilIso − 24h`). */
export const DEFAULT_HARVEST_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** Upper bound on unresolved `ContextMissRecord` rows read for coverage-note drafting (`WOS-45`). */
const UNRESOLVED_CONTEXT_MISS_SCAN_LIMIT = 200;

/** Bounded number of pending staging proposals loaded for deduplication. */
const PENDING_PROPOSAL_SCAN_LIMIT = 200;

/** Injected clock/source overrides (tests pin the clock; production uses the defaults). */
export interface DailyHarvesterDependencies {
  /** Clock used for window defaults, `startedAt`, and timestamps. Defaults to `Date.now`. */
  readonly now?: () => Date | number;
  /** Default trajectory source; `options.trajectorySource` overrides per run. */
  readonly trajectorySource?: SessionTrajectorySourceContract;
  /** Default commit source; `options.commitSource` overrides per run. */
  readonly commitSource?: {
    scanCommits(options: {
      readonly workspaceRoot: string;
      readonly canonicalRef?: string;
      readonly sinceCommitSha?: string | null;
      readonly sinceIso?: string | null;
      readonly untilIso?: string;
      readonly limit?: number;
      readonly signal?: AbortSignal;
    }): Promise<{
      readonly headCommitSha: string | null;
      readonly commits: readonly HarvestedGitCommit[];
    }>;
  };
  /** Default synthesizer; `options.synthesizer` overrides per run. */
  readonly synthesizer?: HarvesterSynthesizerContract;
  /**
   * Optional `D007` Sprint 18 predicate (`WOS-191`) returning `true` when a pending proposal
   * whose `baseContentSha256` differs from current head cleanly auto-rebases against the
   * current canonical document, preventing Harvester from auto-retiring still-valid drafts.
   */
  readonly canAutoRebase?: (record: StagedProposalRecord) => boolean;
}

/** Receipt/escalation snapshot gathered from an injected execution adapter. */
interface ReceiptScan {
  readonly completedReceipts: readonly CompletedWorkReceipt[];
  readonly escalationThreads: readonly EscalationThreadReceipt[];
}

/** Vault-derived identity plus canonical node set used for deduplication. */
interface VaultContext {
  readonly workspaceId: string;
  readonly canonicalRef: string;
  readonly nodes: readonly WikiNode[];
  readonly planning?: WorkspaceManifest["planning"];
}

/** Raises a standard `AbortError` when the caller signals cancellation. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    const error = new Error("daily harvest aborted");
    error.name = "AbortError";
    throw error;
  }
}

/** Parses an ISO-8601 instant, throwing a labelled error for invalid input. */
function parseIsoInstant(value: string, field: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${field} is not a valid ISO-8601 instant: ${JSON.stringify(value)}`);
  }
  return parsed;
}

/** Materializes a complete `MetabolismRunRecord` when no telemetry store is present. */
function materializeRunRecord(input: MetabolismRunInput): MetabolismRunRecord {
  return {
    runId: input.runId ?? randomUUID(),
    workspaceId: input.workspaceId,
    cadence: input.cadence,
    modelTier: input.modelTier,
    status: input.status,
    windowSince: input.windowSince ?? null,
    windowUntil: input.windowUntil,
    sourceCommitSha: input.sourceCommitSha ?? null,
    sessionsScanned: input.sessionsScanned ?? 0,
    commitsScanned: input.commitsScanned ?? 0,
    receiptsScanned: input.receiptsScanned ?? 0,
    proposalsSubmitted: input.proposalsSubmitted ?? 0,
    proposalsCoalesced: input.proposalsCoalesced ?? 0,
    findingsQuarantined: input.findingsQuarantined ?? 0,
    summaryJson: input.summaryJson ?? {},
    errorMessage: input.errorMessage ?? null,
    startedAt: input.startedAt ?? new Date().toISOString(),
    completedAt: input.completedAt ?? null,
  };
}

/** Human-readable message for any thrown value. */
function errorMessageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Speed 1 daily harvester implementation.
 *
 * @example
 * ```ts
 * const harvester = new DailyHarvester();
 * const report = await harvester.runDailyHarvest({
 *   workspaceRoot, stagingStore, telemetryStore, vaultSource, dryRun: false,
 * });
 * ```
 */
export class DailyHarvester implements DailyHarvesterContract {
  private readonly now: () => Date;

  private readonly defaultTrajectorySource: SessionTrajectorySourceContract;

  private readonly injectedCommitSource:
    | NonNullable<DailyHarvesterDependencies["commitSource"]>
    | null;

  private readonly defaultSynthesizer: HarvesterSynthesizerContract;

  private readonly canAutoRebase?: ((record: StagedProposalRecord) => boolean) | undefined;

  constructor(dependencies: DailyHarvesterDependencies = {}) {
    this.now = () => {
      const value = dependencies.now?.() ?? Date.now();
      return value instanceof Date ? new Date(value.getTime()) : new Date(value);
    };
    // D015: every supported harness feeds the same harvest; DSH keeps its native-summary fast path.
    this.defaultTrajectorySource =
      dependencies.trajectorySource ?? new CompositeSessionTrajectorySource();
    this.injectedCommitSource = dependencies.commitSource ?? null;
    this.defaultSynthesizer = dependencies.synthesizer ?? new DeterministicRuleSynthesizer();
    this.canAutoRebase = dependencies.canAutoRebase;
  }

  async runDailyHarvest(options: DailyHarvestOptions): Promise<DailyHarvestReport> {
    const workspaceRoot = path.resolve(options.workspaceRoot);
    const signal = options.signal;
    throwIfAborted(signal);

    const untilDate =
      options.untilIso === undefined ? this.now() : parseIsoInstant(options.untilIso, "untilIso");
    const untilIso = untilDate.toISOString();
    const dryRun = options.dryRun === true;
    const stagingStore = options.stagingStore ?? null;
    const telemetryStore = options.telemetryStore ?? null;
    const startedAt = this.now().toISOString();
    const runId = randomUUID();

    const vaultContext = await this.loadVaultContext(workspaceRoot, options);
    const watermark =
      telemetryStore === null
        ? null
        : telemetryStore.getMetabolismWatermark(vaultContext.workspaceId, DAILY_HARVESTER_CADENCE);
    const windowSince =
      options.sinceIso === undefined
        ? (watermark?.lastWindowUntil ??
          new Date(untilDate.getTime() - DEFAULT_HARVEST_LOOKBACK_MS).toISOString())
        : parseIsoInstant(options.sinceIso, "sinceIso").toISOString();
    const maxProposals =
      options.maxProposals ?? DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max;
    const trajectorySource = options.trajectorySource ?? this.defaultTrajectorySource;
    const issueKeyPrefixes = vaultContext.planning?.issueKeyPrefixes;
    const commitSource =
      options.commitSource ??
      this.injectedCommitSource ??
      new GitCommitHarvestSource(issueKeyPrefixes !== undefined ? { issueKeyPrefixes } : {});
    const synthesizer = options.synthesizer ?? this.defaultSynthesizer;

    const baseRunInput: MetabolismRunInput = {
      runId,
      workspaceId: vaultContext.workspaceId,
      cadence: DAILY_HARVESTER_CADENCE,
      modelTier: DAILY_HARVESTER_MODEL_TIER,
      status: "running",
      windowSince,
      windowUntil: untilIso,
      startedAt,
    };

    try {
      throwIfAborted(signal);
      const [trajectories, commitScan, receiptScan] = await Promise.all([
        trajectorySource.scanTrajectories({
          workspaceRoot,
          sinceMtimeMs: watermark?.lastSessionMtimeMs ?? null,
          sinceIso: windowSince,
          untilIso,
          ...(signal === undefined ? {} : { signal }),
        }),
        commitSource.scanCommits({
          workspaceRoot,
          canonicalRef: vaultContext.canonicalRef,
          sinceCommitSha: watermark?.lastCommitSha ?? null,
          sinceIso: windowSince,
          untilIso,
          ...(signal === undefined ? {} : { signal }),
        }),
        this.scanReceipts(options, windowSince, untilIso, vaultContext.planning),
      ]);
      throwIfAborted(signal);

      const headSha256ByNodeId = new Map<string, string>();
      for (const node of vaultContext.nodes) {
        headSha256ByNodeId.set(node.id, node.provenance.contentSha256);
      }
      // Freshness is only meaningful when the canonical node set actually loaded. With an empty
      // vault every `patch-node` draft would look `stale-base` (no head SHA) and be mass-retired.
      const canEvaluateFreshness = headSha256ByNodeId.size > 0;

      // Retire before loading `pendingProposals` so a card that is about to be retired cannot
      // suppress a fresh candidate through synthesis dedupe (`D007`, `WOS-45`).
      const retiredStaleProposals: readonly StagedProposalRecord[] =
        dryRun || stagingStore === null || !canEvaluateFreshness
          ? []
          : (stagingStore.retireStaleProposals?.({
              headSha256ByNodeId,
              producerIds: [DAILY_HARVESTER_PRODUCER_ID],
              operations: ["patch-node"],
              ...(this.canAutoRebase !== undefined ? { canAutoRebase: this.canAutoRebase } : {}),
            }) ?? []);

      const pendingProposals =
        stagingStore === null
          ? []
          : stagingStore.listProposals({ status: "pending", limit: PENDING_PROPOSAL_SCAN_LIMIT });
      const playbookNode =
        vaultContext.nodes.find((node) => node.id === HARVESTER_PLAYBOOK_NODE_ID) ?? null;
      const unresolvedContextMisses =
        telemetryStore === null
          ? []
          : telemetryStore.listUnresolvedContextMisses(UNRESOLVED_CONTEXT_MISS_SCAN_LIMIT);

      const bundle: HarvesterInputBundle = {
        workspaceId: vaultContext.workspaceId,
        windowSince,
        windowUntil: untilIso,
        headCommitSha: commitScan.headCommitSha,
        trajectories,
        commits: commitScan.commits,
        completedReceipts: receiptScan.completedReceipts,
        escalationThreads: receiptScan.escalationThreads,
      };

      const candidates: readonly ProposalSubmission[] = await synthesizer.synthesizeProposals(bundle, {
        existingNodes: vaultContext.nodes,
        pendingProposals,
        playbookNode,
        unresolvedContextMisses,
        maxProposals,
        ...(signal === undefined ? {} : { signal }),
      });
      throwIfAborted(signal);

      const { stagedProposals, coalescedCount } = this.stageProposals(
        stagingStore,
        pendingProposals,
        candidates,
        dryRun,
      );

      const sessionsScanned = trajectories.length;
      const commitsScanned = commitScan.commits.length;
      const receiptsScanned = receiptScan.completedReceipts.length + receiptScan.escalationThreads.length;
      const summaryJson = this.summarizeRun({
        windowSince,
        windowUntil: untilIso,
        headCommitSha: commitScan.headCommitSha,
        trajectories,
        commits: commitScan.commits,
        receiptsScanned,
        candidateCount: candidates.length,
        stagedCount: stagedProposals.length,
        coalescedCount,
        retiredCount: retiredStaleProposals.length,
      });

      const completedRunInput: MetabolismRunInput = {
        ...baseRunInput,
        status: "succeeded",
        sourceCommitSha: commitScan.headCommitSha,
        sessionsScanned,
        commitsScanned,
        receiptsScanned,
        proposalsSubmitted: stagedProposals.length,
        proposalsCoalesced: coalescedCount,
        findingsQuarantined: 0,
        summaryJson,
        completedAt: this.now().toISOString(),
      };

      let run: MetabolismRunRecord;
      let advancedWatermark: MetabolismWatermarkRecord | null = null;
      if (!dryRun && telemetryStore !== null) {
        run = telemetryStore.recordMetabolismRun(completedRunInput);
        advancedWatermark = telemetryStore.upsertMetabolismWatermark({
          workspaceId: vaultContext.workspaceId,
          cadence: DAILY_HARVESTER_CADENCE,
          lastWindowUntil: untilIso,
          lastCommitSha: commitScan.headCommitSha,
          // Never advance the session watermark into the active-lease buffer window: sessions that
          // were skipped as potentially live must stay eligible for the next run. Re-scanning the
          // overlap is safe because candidate dedupe is deterministic.
          lastSessionMtimeMs: Math.max(
            0,
            untilDate.getTime() - DEFAULT_ACTIVE_SESSION_WINDOW_MS - 1,
          ),
          lastRunId: runId,
        });
      } else {
        run = materializeRunRecord(completedRunInput);
      }

      return {
        run,
        dryRun,
        candidateProposals: candidates,
        stagedProposals,
        coalescedCount,
        retiredStaleProposalIds: retiredStaleProposals.map((record) => record.proposalId),
        watermark: advancedWatermark,
      };
    } catch (error) {
      if (!dryRun && telemetryStore !== null) {
        try {
          telemetryStore.recordMetabolismRun({
            ...baseRunInput,
            status: "failed",
            errorMessage: errorMessageOf(error),
            completedAt: this.now().toISOString(),
          });
        } catch {
          // Preserve the original pipeline failure; the failed-run receipt is best effort.
        }
      }
      throw error;
    }
  }

  /** Stages candidates idempotently, counting proposals that coalesce onto a pending fingerprint. */
  private stageProposals(
    stagingStore: DailyHarvestOptions["stagingStore"] | null,
    pendingProposals: readonly StagedProposalRecord[],
    candidates: readonly ProposalSubmission[],
    dryRun: boolean,
  ): { stagedProposals: StagedProposalRecord[]; coalescedCount: number } {
    if (dryRun || stagingStore === undefined || stagingStore === null) {
      return { stagedProposals: [], coalescedCount: 0 };
    }
    const pendingFingerprints = new Set(pendingProposals.map((record) => record.fingerprintSha256));
    const stagedProposals: StagedProposalRecord[] = [];
    let coalescedCount = 0;
    for (const candidate of candidates) {
      const record = stagingStore.submitProposal(candidate);
      if (pendingFingerprints.has(record.fingerprintSha256)) {
        coalescedCount += 1;
      } else {
        pendingFingerprints.add(record.fingerprintSha256);
        stagedProposals.push(record);
      }
    }
    return { stagedProposals, coalescedCount };
  }

  /** Scans completed receipts and escalation threads when an execution adapter is injected. */
  private async scanReceipts(
    options: DailyHarvestOptions,
    windowSince: string,
    untilIso: string,
    planning?: WorkspaceManifest["planning"],
  ): Promise<ReceiptScan> {
    const adapter = options.executionAdapter ?? null;
    const teamKey =
      options.teamKey?.trim() ||
      planning?.teamKey?.trim() ||
      planning?.issueKeyPrefixes?.[0]?.trim() ||
      undefined;
    if (adapter === null || teamKey === undefined || teamKey.length === 0) {
      return { completedReceipts: [], escalationThreads: [] };
    }
    const window: ExecutionScanWindow = {
      teamKey,
      sinceIso: windowSince,
      untilIso,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    };
    const [completedReceipts, escalationThreads] = await Promise.all([
      adapter.listCompletedReceipts(window),
      adapter.listEscalationThreads(window),
    ]);
    return { completedReceipts, escalationThreads };
  }

  /** Resolves workspace identity, canonical ref, and the canonical node set for dedupe. */
  private async loadVaultContext(
    workspaceRoot: string,
    options: DailyHarvestOptions,
  ): Promise<VaultContext> {
    let nodes: readonly WikiNode[] = [];
    let workspaceId: string | null = null;
    let canonicalRef: string | null = null;
    let planning: WorkspaceManifest["planning"] | undefined;

    if (options.indexStore !== undefined) {
      nodes = options.indexStore.listNodes();
    }
    if (options.vaultSource !== undefined) {
      const snapshot = options.vaultSource.readSnapshot({ workspaceRoot, mode: "git-ref" });
      workspaceId = snapshot.manifest.workspace.id;
      canonicalRef = snapshot.manifest.storage.canonicalRef;
      planning = snapshot.manifest.planning;
      if (nodes.length === 0) {
        nodes = snapshot.nodes;
      }
    }

    if (workspaceId === null || canonicalRef === null || planning === undefined) {
      const manifest = await this.readManifest(workspaceRoot);
      workspaceId = workspaceId ?? manifest?.workspace.id ?? null;
      canonicalRef = canonicalRef ?? manifest?.storage.canonicalRef ?? null;
      planning = planning ?? manifest?.planning;
    }

    return {
      workspaceId: workspaceId ?? (path.basename(workspaceRoot) || "workspace"),
      canonicalRef: canonicalRef ?? "refs/heads/main",
      nodes,
      ...(planning !== undefined ? { planning } : {}),
    };
  }

  /** Best-effort `.wikiwiz/config.yaml` read used when no vault provider is injected. */
  private async readManifest(workspaceRoot: string): Promise<WorkspaceManifest | null> {
    try {
      const raw = await readFile(path.join(workspaceRoot, ".wikiwiz", "config.yaml"), "utf8");
      return parseWorkspaceManifest(raw).manifest;
    } catch {
      return null;
    }
  }

  /** Builds a compact machine-readable summary persisted on the run receipt. */
  private summarizeRun(input: {
    readonly windowSince: string;
    readonly windowUntil: string;
    readonly headCommitSha: string | null;
    readonly trajectories: readonly DshSessionTrajectorySummary[];
    readonly commits: readonly HarvestedGitCommit[];
    readonly receiptsScanned: number;
    readonly candidateCount: number;
    readonly stagedCount: number;
    readonly coalescedCount: number;
    readonly retiredCount: number;
  }): Readonly<Record<string, unknown>> {
    return {
      producerId: DAILY_HARVESTER_PRODUCER_ID,
      windowSince: input.windowSince,
      windowUntil: input.windowUntil,
      headCommitSha: input.headCommitSha,
      sessionsScanned: input.trajectories.length,
      sessionFrames: input.trajectories.reduce((total, session) => total + session.frameCount, 0),
      sessionEvents: input.trajectories.reduce((total, session) => total + session.eventCount, 0),
      commitsScanned: input.commits.length,
      defensiveComments: input.commits.reduce(
        (total, commit) => total + commit.defensiveComments.length,
        0,
      ),
      receiptsScanned: input.receiptsScanned,
      candidateProposals: input.candidateCount,
      stagedProposals: input.stagedCount,
      coalescedProposals: input.coalescedCount,
      retiredStaleProposals: input.retiredCount,
    };
  }
}

/** Convenience factory mirroring the other `createXxx` helpers in `@wikiwiz/core`. */
export function createDailyHarvester(dependencies: DailyHarvesterDependencies = {}): DailyHarvester {
  return new DailyHarvester(dependencies);
}
