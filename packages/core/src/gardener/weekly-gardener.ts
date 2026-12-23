/**
 * Speed 2 Weekly `Frontier` Epistemic Gardener — Pass 4 orchestration (`WOS-19`, `Cut 3`).
 *
 * Wires the three pure passes into one watermarked weekly run:
 *
 *   Pass 1 `drift-audit.ts`      spec-to-reality & `delivery` drift sweep  -> Context Diffs + quarantine
 *   Pass 2 `formalization.ts`    Context Miss / `exploratory` clustering   -> `playbook`/`landmine` nodes
 *   Pass 3 `meta-learning.ts`    Ratification Inbox feedback               -> self-tuning playbook patch
 *   Pass 4 `weekly-gardener.ts`  persistence, quarantine, run receipt, watermark
 *
 * Governance invariants (`D003`, `AGENTS.md` §6):
 * - Knowledge updates only ever travel through `StagingStoreContract.submitProposal`.
 * - Code/gate defects only ever travel through `FullExecutionAdapterContract.fileQuarantinedFinding`
 *   (Backlog + `[Triage]` + `finding` labels are enforced by the adapter contract).
 * - `dryRun: true` performs ZERO SQLite writes and ZERO execution-adapter mutations; all passes
 *   still compute, so a dry run is a truthful preview of the real run.
 * - The canonical `wiki/` tree is never mutated by this module.
 */

import { randomUUID } from "node:crypto";

import type {
  FullExecutionAdapterContract,
  QuarantinedFindingReceipt,
  QuarantinedFindingSubmission,
} from "../contracts/execution.js";
import {
  HARVESTER_PLAYBOOK_NODE_ID,
  WEEKLY_GARDENER_PRODUCER_ID,
} from "../contracts/metabolism.js";
import type {
  GardenerDriftFinding,
  MetabolismRunRecord,
  MetabolismWatermarkRecord,
  VaultEntropyReport,
  WeeklyGardenOptions,
  WeeklyGardenReport,
  WeeklyGardenerContract,
} from "../contracts/metabolism.js";
import type { HarvestedGitCommit } from "../contracts/metabolism.js";
import type { WikiNode } from "../contracts/ontology.js";
import type { ProposalSubmission, StagedProposalRecord } from "../contracts/proposals.js";
import type { StagingStoreContract, TelemetryStoreContract } from "../contracts/storage.js";
import type { VaultSnapshot } from "../contracts/validation.js";
import {
  auditDrift,
  auditVaultEntropy,
  recordLandmineFrictionHit,
} from "./drift-audit.js";
import type { TelemetryMetaDatabaseLike } from "./drift-audit.js";
import { clusterFormalization } from "./formalization.js";
import {
  AUTOMATED_PRODUCER_IDS,
  DEFAULT_FORMALIZATION_CLUSTER_THRESHOLD,
  DEFAULT_GARDENER_WINDOW_MS,
  DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD,
  DEFAULT_PLAYBOOK_EDIT_DISTANCE_THRESHOLD_CHARS,
  DEFAULT_PLAYBOOK_REJECTION_RATE_THRESHOLD,
  GARDENER_TELEMETRY_LIST_LIMIT,
  createGardenerGraph,
  dedupeProvenanceRefs,
  nodePathScopePatterns,
  throwIfAborted,
  wikiProvenanceRef,
  workRefProvenanceRef,
} from "./internal.js";
import { analyzeMetaLearning } from "./meta-learning.js";

/** Cadence key persisted in `.wikiwiz/telemetry.sqlite` watermarks and run receipts. */
const GARDENER_CADENCE = "weekly-gardener" as const;

/** Durable stores injected once per gardener instance (mirrors `createContextCompiler`). */
export interface WeeklyGardenerDeps {
  readonly stagingStore?: StagingStoreContract;
  readonly telemetryStore?: TelemetryStoreContract;
}

/** The Speed 2 Weekly `Frontier` Epistemic Gardener (`WeeklyGardenerContract`). */
export interface WeeklyGardener extends WeeklyGardenerContract {
  readonly runWeeklyGarden: (options: WeeklyGardenOptions) => Promise<WeeklyGardenReport>;
}

/* -------------------------------------------------------------------------------------------- */
/* Factory                                                                                       */
/* -------------------------------------------------------------------------------------------- */

/**
 * Creates a reusable weekly gardener bound to durable sidecar stores. Per-run options may also
 * inject stores (`WeeklyGardenOptions.stagingStore` / `.telemetryStore`), which take precedence.
 */
export function createWeeklyGardener(deps: WeeklyGardenerDeps = {}): WeeklyGardener {
  return {
    runWeeklyGarden(options: WeeklyGardenOptions): Promise<WeeklyGardenReport> {
      return executeWeeklyGarden(options, deps);
    },
  };
}

/** One-shot convenience wrapper: `createWeeklyGardener().runWeeklyGarden(options)`. */
export function runWeeklyGarden(options: WeeklyGardenOptions): Promise<WeeklyGardenReport> {
  return executeWeeklyGarden(options, {});
}

/* -------------------------------------------------------------------------------------------- */
/* Orchestration                                                                                 */
/* -------------------------------------------------------------------------------------------- */

interface LoadedVault {
  readonly nodes: readonly WikiNode[];
  readonly workspaceId: string;
  readonly sourceCommitSha: string | null;
  readonly planning?: VaultSnapshot["manifest"]["planning"];
}

function loadVault(options: WeeklyGardenOptions): LoadedVault {
  let snapshot: VaultSnapshot | null = null;
  let nodes: readonly WikiNode[];

  if (options.vaultSource !== undefined) {
    snapshot = options.vaultSource.readSnapshot({ workspaceRoot: options.workspaceRoot });
    nodes = snapshot.nodes;
  } else if (options.indexStore !== undefined) {
    nodes = options.indexStore.listNodes();
  } else {
    throw new Error(
      "[wikiwiz] weekly gardener needs a canonical node source: pass `vaultSource` " +
        "(preferred, reads refs/heads/main) or `indexStore` (derived sidecar).",
    );
  }

  const workspaceId = snapshot?.manifest.workspace.id ?? nodes[0]?.provenance.workspaceId;
  if (workspaceId === undefined || workspaceId.length === 0) {
    throw new Error(
      "[wikiwiz] weekly gardener cannot determine the workspace id: " +
        "the vault snapshot and index store are both empty.",
    );
  }
  return {
    nodes,
    workspaceId,
    sourceCommitSha: snapshot?.commitSha ?? null,
    ...(snapshot?.manifest.planning !== undefined ? { planning: snapshot.manifest.planning } : {}),
  };
}

async function loadCommits(
  options: WeeklyGardenOptions,
  windowSince: string,
  windowUntil: string,
  watermark: MetabolismWatermarkRecord | null,
): Promise<{ readonly commits: readonly HarvestedGitCommit[]; readonly headCommitSha: string | null }> {
  if (options.commitSource === undefined) {
    return { commits: [], headCommitSha: null };
  }
  throwIfAborted(options.signal);
  const scan = await options.commitSource.scanCommits({
    workspaceRoot: options.workspaceRoot,
    sinceCommitSha: watermark?.lastCommitSha ?? null,
    sinceIso: windowSince,
    untilIso: windowUntil,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return { commits: scan.commits, headCommitSha: scan.headCommitSha };
}

function countDriftFindingsByKind(
  findings: readonly GardenerDriftFinding[],
): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const finding of findings) {
    counts[finding.kind] = (counts[finding.kind] ?? 0) + 1;
  }
  return counts;
}

function buildSummaryJson(input: {
  readonly dryRun: boolean;
  readonly findings: readonly GardenerDriftFinding[];
  readonly clusters: number;
  readonly misses: number;
  readonly metaLearning: {
    readonly totalReviews: number;
    readonly tuningTriggered: boolean;
    readonly topRejectionThemes: readonly string[];
  };
  readonly candidateCount: number;
  readonly proposalsSubmitted: number;
  readonly proposalsCoalesced: number;
  readonly findingsQuarantined: number;
  readonly adapterAvailable: boolean;
  readonly vaultEntropy?: VaultEntropyReport;
}): Readonly<Record<string, unknown>> {
  return {
    dryRun: input.dryRun,
    driftFindingCount: input.findings.length,
    driftFindingsByKind: countDriftFindingsByKind(input.findings),
    contextMissClusterCount: input.clusters,
    unresolvedContextMissCount: input.misses,
    metaLearning: {
      totalReviews: input.metaLearning.totalReviews,
      tuningTriggered: input.metaLearning.tuningTriggered,
      topRejectionThemes: [...input.metaLearning.topRejectionThemes],
    },
    candidateProposalCount: input.candidateCount,
    proposalsSubmitted: input.proposalsSubmitted,
    proposalsCoalesced: input.proposalsCoalesced,
    findingsQuarantined: input.findingsQuarantined,
    executionAdapterAvailable: input.adapterAvailable,
    ...(input.vaultEntropy !== undefined
      ? {
          vaultEntropy: {
            metrics: input.vaultEntropy.metrics,
            findingCount: input.vaultEntropy.findings.length,
            totalLiveNodes: input.vaultEntropy.totalLiveNodes,
            landmineCount: input.vaultEntropy.landmineCount,
          },
        }
      : {}),
  };
}

function buildQuarantinedFindingSubmission(
  finding: GardenerDriftFinding,
  node: WikiNode | null,
  teamKey: string,
): QuarantinedFindingSubmission {
  const dedupKey = `${WEEKLY_GARDENER_PRODUCER_ID}:${finding.kind}:${finding.nodeId}`;
  const relatedWorkRefs = [...finding.relatedWorkRefs];
  const writeScopes = node === null ? [] : nodePathScopePatterns(node);
  const descriptionLines: string[] = [
    "## Weekly Gardener Drift Finding",
    "",
    `- **Kind:** \`${finding.kind}\``,
    `- **Node:** \`${finding.nodeId}\` (\`${finding.nodeType}\`)`,
    `- **Disposition:** \`${finding.disposition}\``,
    `- **Dedup key:** \`${dedupKey}\``,
    "",
    "### Summary",
    "",
    finding.summary,
    "",
  ];
  if (relatedWorkRefs.length > 0) {
    descriptionLines.push(
      "### Related work refs",
      "",
      ...relatedWorkRefs.map((uri) => `- \`${uri}\``),
      "",
    );
  }
  descriptionLines.push(
    "### Agent notes",
    "",
    "Filed by the WikiWiz Weekly Epistemic Gardener (`spec-context-compiler-and-metabolism` §2",
    "Speed 2). This is a **quarantined code/gate drift finding**, not a ready work item: it",
    "must be triaged before it is promoted into an execution queue (`AGENTS.md` §6).",
    "",
    writeScopes.length === 0
      ? "- **Write scopes:** (none declared on the governing node)"
      : [
          "- **Write scopes:**",
          ...writeScopes.map((scope) => `  - \`${scope}\``),
        ].join("\n"),
    "",
  );

  return {
    teamKey,
    title: `[Triage] Weekly gardener drift: ${finding.kind} on ${finding.nodeId}`,
    descriptionMarkdown: descriptionLines.join("\n"),
    dedupKey,
    labels: ["finding", "wikiwiz"],
    ...(writeScopes.length === 0 ? {} : { writeScopes }),
    provenanceRefs: dedupeProvenanceRefs([
      wikiProvenanceRef(finding.nodeId),
      ...relatedWorkRefs.map((uri) => workRefProvenanceRef(uri)),
    ]),
  };
}

interface QuarantineOutcome {
  readonly receipts: readonly QuarantinedFindingReceipt[];
  /**
   * Quarantine findings whose filing was skipped because no `executionAdapter` was injected.
   * They remain visible in `report.driftFindings`, and the run summary records the gap.
   */
  readonly skipped: number;
}

async function fileQuarantinedFindings(
  findings: readonly GardenerDriftFinding[],
  graph: ReturnType<typeof createGardenerGraph>,
  executionAdapter: FullExecutionAdapterContract | null,
  teamKey: string | undefined,
  signal: AbortSignal | undefined,
): Promise<QuarantineOutcome> {
  const quarantineFindings = findings.filter(
    (finding) => finding.disposition === "quarantine-backlog",
  );
  if (executionAdapter === null || teamKey === undefined || teamKey.trim().length === 0) {
    return { receipts: [], skipped: quarantineFindings.length };
  }

  const receipts: QuarantinedFindingReceipt[] = [];
  const filedDedupKeys = new Set<string>();
  for (const finding of quarantineFindings) {
    throwIfAborted(signal);
    const submission = buildQuarantinedFindingSubmission(
      finding,
      graph.getNode(finding.nodeId),
      teamKey,
    );
    if (filedDedupKeys.has(submission.dedupKey)) {
      continue;
    }
    filedDedupKeys.add(submission.dedupKey);
    receipts.push(
      await executionAdapter.fileQuarantinedFinding({
        ...submission,
        ...(signal === undefined ? {} : { signal }),
      }),
    );
  }
  return { receipts, skipped: 0 };
}

interface StageOutcome {
  readonly stagedProposals: readonly StagedProposalRecord[];
  readonly proposalsSubmitted: number;
  readonly proposalsCoalesced: number;
}

/**
 * Stages candidate Context Diffs, counting coalescing exactly as `staging.sqlite` does: a
 * submission whose fingerprint already had a *pending* row reuses that `proposalId`, so a
 * returned id that was pending before the run (or was already produced earlier in this run)
 * is a coalesce rather than a new card.
 */
function stageCandidateProposals(
  candidates: readonly ProposalSubmission[],
  stagingStore: StagingStoreContract,
): StageOutcome {
  const pendingBefore = new Set(
    stagingStore
      .listProposals({ status: "pending", limit: GARDENER_TELEMETRY_LIST_LIMIT })
      .map((record) => record.proposalId),
  );
  const seenProposalIds = new Set<string>();
  const byProposalId = new Map<string, StagedProposalRecord>();
  let proposalsSubmitted = 0;
  let proposalsCoalesced = 0;

  for (const candidate of candidates) {
    const record = stagingStore.submitProposal(candidate);
    const coalesced =
      pendingBefore.has(record.proposalId) || seenProposalIds.has(record.proposalId);
    if (coalesced) {
      proposalsCoalesced += 1;
    } else {
      proposalsSubmitted += 1;
    }
    seenProposalIds.add(record.proposalId);
    byProposalId.set(record.proposalId, record);
  }

  return {
    stagedProposals: [...byProposalId.values()],
    proposalsSubmitted,
    proposalsCoalesced,
  };
}

function synthesizeDryRunRecord(input: {
  readonly workspaceId: string;
  readonly windowSince: string;
  readonly windowUntil: string;
  readonly sourceCommitSha: string | null;
  readonly commitsScanned: number;
  readonly nowIso: string;
  readonly summaryJson: Readonly<Record<string, unknown>>;
}): MetabolismRunRecord {
  return {
    runId: randomUUID(),
    workspaceId: input.workspaceId,
    cadence: GARDENER_CADENCE,
    modelTier: "frontier",
    status: "succeeded",
    windowSince: input.windowSince,
    windowUntil: input.windowUntil,
    sourceCommitSha: input.sourceCommitSha,
    sessionsScanned: 0,
    commitsScanned: input.commitsScanned,
    receiptsScanned: 0,
    proposalsSubmitted: 0,
    proposalsCoalesced: 0,
    findingsQuarantined: 0,
    summaryJson: input.summaryJson,
    errorMessage: null,
    startedAt: input.nowIso,
    completedAt: input.nowIso,
  };
}

async function executeWeeklyGarden(
  options: WeeklyGardenOptions,
  deps: WeeklyGardenerDeps,
): Promise<WeeklyGardenReport> {
  const dryRun = options.dryRun === true;
  const startedAtIso = new Date().toISOString();
  const windowUntil = options.untilIso ?? startedAtIso;
  const stagingStore = options.stagingStore ?? deps.stagingStore;
  const telemetryStore = options.telemetryStore ?? deps.telemetryStore;

  if (!dryRun) {
    if (telemetryStore === undefined) {
      throw new Error(
        "[wikiwiz] weekly gardener requires a telemetry store for non-dry runs " +
          "(metabolism run receipts and watermarks live in .wikiwiz/telemetry.sqlite). " +
          "Pass `dryRun: true` to compute without persisting.",
      );
    }
    if (stagingStore === undefined) {
      throw new Error(
        "[wikiwiz] weekly gardener requires a staging store for non-dry runs " +
          "(Context Diff proposals stage into .wikiwiz/staging.sqlite). " +
          "Pass `dryRun: true` to compute without persisting.",
      );
    }
  }

  throwIfAborted(options.signal);
  const vault = loadVault(options);
  const graph = createGardenerGraph(vault.nodes);

  // Watermarks are read-only in dry runs (no mutation), so window math stays truthful.
  const watermark =
    telemetryStore?.getMetabolismWatermark(vault.workspaceId, GARDENER_CADENCE) ?? null;
  const windowSince =
    options.sinceIso ??
    watermark?.lastWindowUntil ??
    new Date(Date.parse(windowUntil) - DEFAULT_GARDENER_WINDOW_MS).toISOString();

  const commits = await loadCommits(options, windowSince, windowUntil, watermark);
  const sourceCommitSha = commits.headCommitSha ?? vault.sourceCommitSha;

  const unresolvedMisses =
    options.unresolvedMissesOverride ??
    telemetryStore?.listUnresolvedContextMisses(GARDENER_TELEMETRY_LIST_LIMIT) ??
    [];
  const reviewEvents =
    options.reviewEventsOverride ??
    telemetryStore?.listProposalReviewEventsSince(
      windowSince,
      GARDENER_TELEMETRY_LIST_LIMIT,
    ) ??
    [];

  // ---- Pass 1: spec-to-reality & delivery drift sweep ---------------------------------------
  const drift = await auditDrift({
    graph,
    commits: commits.commits,
    executionAdapter: options.executionAdapter ?? null,
    hypothesisChallengeThreshold:
      options.hypothesisChallengeThreshold ?? DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD,
    completedCutLinePhases: options.completedCutLinePhases ?? [],
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  // ---- Pass 2: progressive formalization & Context Miss clustering --------------------------
  const formalization = clusterFormalization({
    graph,
    unresolvedMisses,
    clusterThreshold:
      options.formalizationClusterThreshold ?? DEFAULT_FORMALIZATION_CLUSTER_THRESHOLD,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  // ---- Pass 3: Ratification Inbox meta-learning feedback loop ------------------------------
  const metaLearning = analyzeMetaLearning({
    events: reviewEvents,
    playbookNode: graph.getNode(HARVESTER_PLAYBOOK_NODE_ID),
    windowSince,
    windowUntil,
    rejectionRateThreshold:
      options.playbookRejectionRateThreshold ?? DEFAULT_PLAYBOOK_REJECTION_RATE_THRESHOLD,
    editDistanceThresholdChars:
      options.playbookEditDistanceThresholdChars ?? DEFAULT_PLAYBOOK_EDIT_DISTANCE_THRESHOLD_CHARS,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  // ---- Vault Entropy & Code-over-Doc self-audit (`WOS-208`) --------------------------------
  const metaDb =
    telemetryStore !== undefined &&
    "database" in telemetryStore &&
    typeof (telemetryStore as TelemetryMetaDatabaseLike).database?.prepare === "function"
      ? (telemetryStore as TelemetryMetaDatabaseLike)
      : undefined;
  const vaultEntropy = auditVaultEntropy(
    { nodes: vault.nodes },
    {
      generatedAt: startedAtIso,
      ...(metaDb !== undefined ? { telemetryStore: metaDb, workspaceId: vault.workspaceId } : {}),
    },
  );

  // Deterministic candidate order: Pass 1 -> Pass 2 -> Pass 3 playbook patch.
  const candidateProposals: readonly ProposalSubmission[] = [
    ...drift.proposals,
    ...formalization.proposals,
    ...(metaLearning.proposedPlaybookPatch === null
      ? []
      : [metaLearning.proposedPlaybookPatch]),
  ];

  // ---- Pass 4a: dry run — compute only, mutate nothing -------------------------------------
  if (dryRun) {
    const summaryJson = buildSummaryJson({
      dryRun: true,
      findings: drift.findings,
      clusters: formalization.clusters.length,
      misses: unresolvedMisses.length,
      metaLearning,
      candidateCount: candidateProposals.length,
      proposalsSubmitted: 0,
      proposalsCoalesced: 0,
      findingsQuarantined: 0,
      adapterAvailable: options.executionAdapter !== null && options.executionAdapter !== undefined,
      vaultEntropy,
    });
    return {
      run: synthesizeDryRunRecord({
        workspaceId: vault.workspaceId,
        windowSince,
        windowUntil,
        sourceCommitSha,
        commitsScanned: commits.commits.length,
        nowIso: startedAtIso,
        summaryJson,
      }),
      dryRun: true,
      driftFindings: drift.findings,
      contextMissClusters: formalization.clusters,
      metaLearning,
      candidateProposals,
      stagedProposals: [],
      coalescedCount: 0,
      quarantinedFindings: [],
      watermark: null,
    };
  }

  // ---- Pass 4b: real run — stage proposals, record receipt, advance watermark --------------
  throwIfAborted(options.signal);
  const resolvedTeamKey =
    options.teamKey?.trim() ||
    vault.planning?.teamKey?.trim() ||
    vault.planning?.issueKeyPrefixes?.[0]?.trim() ||
    undefined;
  const quarantined = await fileQuarantinedFindings(
    drift.findings,
    graph,
    options.executionAdapter ?? null,
    resolvedTeamKey,
    options.signal,
  );
  throwIfAborted(options.signal);
  const staging = stageCandidateProposals(candidateProposals, stagingStore as StagingStoreContract);
  throwIfAborted(options.signal);

  // Record landmine friction hits for recurring churn on `needs_review` landmines (`WOS-208`).
  if (metaDb !== undefined) {
    for (const finding of drift.findings) {
      if (finding.nodeType === "landmine" && finding.kind === "governed-paths-churned-on-needs-review") {
        try {
          recordLandmineFrictionHit(
            metaDb,
            vault.workspaceId,
            finding.nodeId,
            finding.summary,
            startedAtIso,
          );
        } catch {
          // Best-effort friction telemetry.
        }
      }
    }
  }

  const completedAtIso = new Date().toISOString();
  const summaryJson = buildSummaryJson({
    dryRun: false,
    findings: drift.findings,
    clusters: formalization.clusters.length,
    misses: unresolvedMisses.length,
    metaLearning,
    candidateCount: candidateProposals.length,
    proposalsSubmitted: staging.proposalsSubmitted,
    proposalsCoalesced: staging.proposalsCoalesced,
    findingsQuarantined: quarantined.receipts.length,
    adapterAvailable: options.executionAdapter !== null && options.executionAdapter !== undefined,
    vaultEntropy,
  });
  if (quarantined.skipped > 0) {
    (summaryJson as Record<string, unknown>)["quarantineFindingsSkippedNoAdapter"] =
      quarantined.skipped;
  }

  const run = (telemetryStore as TelemetryStoreContract).recordMetabolismRun({
    workspaceId: vault.workspaceId,
    cadence: GARDENER_CADENCE,
    modelTier: "frontier",
    status: "succeeded",
    windowSince,
    windowUntil,
    sourceCommitSha,
    sessionsScanned: 0,
    commitsScanned: commits.commits.length,
    receiptsScanned: reviewEvents.length,
    proposalsSubmitted: staging.proposalsSubmitted,
    proposalsCoalesced: staging.proposalsCoalesced,
    findingsQuarantined: quarantined.receipts.length,
    summaryJson,
    errorMessage: null,
    startedAt: startedAtIso,
    completedAt: completedAtIso,
  });

  const advancedWatermark = (telemetryStore as TelemetryStoreContract).upsertMetabolismWatermark({
    workspaceId: vault.workspaceId,
    cadence: GARDENER_CADENCE,
    lastWindowUntil: windowUntil,
    lastCommitSha: sourceCommitSha,
    lastSessionMtimeMs: null,
    lastRunId: run.runId,
    updatedAt: completedAtIso,
  });

  return {
    run,
    dryRun: false,
    driftFindings: drift.findings,
    contextMissClusters: formalization.clusters,
    metaLearning,
    candidateProposals,
    stagedProposals: staging.stagedProposals,
    coalescedCount: staging.proposalsCoalesced,
    quarantinedFindings: quarantined.receipts,
    watermark: advancedWatermark,
  };
}

/** Re-exported cadence for downstream `WOS-20` CLI/DSH wiring. */
export const WEEKLY_GARDENER_CADENCE = GARDENER_CADENCE;

/** Re-exported automated-producer list for downstream tuning reports. */
export { AUTOMATED_PRODUCER_IDS };
