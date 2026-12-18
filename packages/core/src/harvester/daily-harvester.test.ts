/**
 * Daily harvester pipeline tests (`WOS-18`): watermark cold start/advance, dry-run write
 * isolation, idempotent re-staging/coalescing, `executionAdapter` receipt & escalation wiring,
 * and failed-run receipts.
 *
 * Trajectory and commit sources are injected fakes so the suite stays hermetic (no `$DSH_HOME`
 * dependency); sidecars use the real in-memory SQLite stores so persistence semantics are exact.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import type {
  DshSessionTrajectorySummary,
  EscalationThreadReceipt,
  FullExecutionAdapterContract,
  GitCommitHarvestSourceContract,
  GitCommitScanOptions,
  HarvestedGitCommit,
  ProposalSubmission,
  SessionTrajectoryScanOptions,
  SessionTrajectorySourceContract,
  VaultSnapshot,
  WorkspaceManifest,
} from "../contracts/index.js";
import {
  openStagingStoreInMemory,
  openTelemetryStoreInMemory,
} from "../storage/index.js";
import {
  DAILY_HARVESTER_CADENCE,
  DEFAULT_HARVEST_LOOKBACK_MS,
  DailyHarvester,
  createDailyHarvester,
} from "./daily-harvester.js";
import { DEFAULT_ACTIVE_SESSION_WINDOW_MS } from "./trajectory-source.js";
import {
  TEST_WORKSPACE_ID,
  makeCommit,
  makeEscalation,
  makeReceipt,
  makeTrajectory,
  makeWikiNode,
} from "./test-support.js";

/** Fixed window end used across assertions so the run is fully deterministic. */
const UNTIL_ISO = "2026-11-27T12:00:00.000Z";

/** Builds a complete `WorkspaceManifest` for fake vault snapshots. */
function makeManifest(
  workspaceId = TEST_WORKSPACE_ID,
  planning?: WorkspaceManifest["planning"],
): WorkspaceManifest {
  return {
    schemaVersion: "0.1.0",
    workspace: {
      id: workspaceId,
      name: "Fixture Workspace",
      role: "product-workspace",
      nodesDir: "wiki",
    },
    storage: {
      canonicalRef: "refs/heads/main",
      derivedIndex: ".wikiwiz/index.sqlite",
      stagingStore: ".wikiwiz/staging.sqlite",
      telemetryStore: ".wikiwiz/telemetry.sqlite",
    },
    ontology: { packs: ["wizos-core-v1"] },
    modelTiers: {
      frontier: { posture: "ambiguity" },
      economy: { posture: "spec-locked execution" },
    },
    ...(planning !== undefined ? { planning } : {}),
  };
}

/** Builds a fake vault read provider exposing a fixed node set + manifest. */
function makeVaultSource(
  nodes: readonly ReturnType<typeof makeWikiNode>[] = [],
  workspaceId = TEST_WORKSPACE_ID,
  planning?: WorkspaceManifest["planning"],
): { readSnapshot(options: { workspaceRoot: string }): VaultSnapshot } {
  const snapshot: VaultSnapshot = {
    manifest: makeManifest(workspaceId, planning),
    workspaceRoot: "/fixture",
    sourceRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodes,
    diagnostics: [],
  };
  return { readSnapshot: () => snapshot };
}

/** Builds a fake trajectory source recording the scan options it received. */
function makeTrajectorySource(
  trajectories: readonly DshSessionTrajectorySummary[],
  captured: SessionTrajectoryScanOptions[] = [],
): SessionTrajectorySourceContract {
  return {
    async scanTrajectories(options: SessionTrajectoryScanOptions) {
      captured.push(options);
      return trajectories;
    },
  };
}

/** Builds a fake commit source recording the scan options it received. */
function makeCommitSource(
  headCommitSha: string | null,
  commits: readonly HarvestedGitCommit[],
  captured: GitCommitScanOptions[] = [],
): GitCommitHarvestSourceContract {
  return {
    async scanCommits(options: GitCommitScanOptions) {
      captured.push(options);
      return { headCommitSha, commits };
    },
  };
}

/** Builds a fake execution adapter exposing one completed receipt and one escalation. */
function makeExecutionAdapter(
  options: {
    readonly completedReceipts?: readonly ReturnType<typeof makeReceipt>[];
    readonly escalationThreads?: readonly EscalationThreadReceipt[];
    readonly windows?: { teamKey: string; sinceIso?: string | null; untilIso: string }[];
  } = {},
): FullExecutionAdapterContract {
  return {
    scheme: "linear",
    parseWorkRef: () => null,
    async resolveWorkRefs() {
      return new Map();
    },
    async listCompletedReceipts(window) {
      options.windows?.push(window);
      return options.completedReceipts ?? [];
    },
    async listEscalationThreads(window) {
      options.windows?.push(window);
      return options.escalationThreads ?? [];
    },
    async fileQuarantinedFinding() {
      throw new Error("not used in harvester tests");
    },
  };
}

/** Creates a throwaway workspace directory removed by the caller. */
async function makeTempWorkspace(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "wos18-harvest-"));
}

/** Two distinct candidate signals (escalation + cross-session tool error). */
function makeSignals(): {
  trajectories: readonly DshSessionTrajectorySummary[];
  escalationThreads: readonly EscalationThreadReceipt[];
} {
  return {
    trajectories: [
      makeTrajectory({ sessionId: "session-one", toolErrorExcerpts: ["recurring ENOENT toolchain failure"] }),
      makeTrajectory({ sessionId: "session-two", toolErrorExcerpts: ["recurring ENOENT toolchain failure"] }),
    ],
    escalationThreads: [makeEscalation()],
  };
}

test("cold-start dry run computes candidates without any sidecar writes", async () => {
  const workspaceRoot = await makeTempWorkspace();
  const stagingStore = openStagingStoreInMemory();
  const telemetryStore = openTelemetryStoreInMemory();
  try {
    const signals = makeSignals();
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource(signals.trajectories),
      commitSource: makeCommitSource("a".repeat(40), []),
    });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      dryRun: true,
      teamKey: "ENG",
      executionAdapter: makeExecutionAdapter({ escalationThreads: signals.escalationThreads }),
      vaultSource: makeVaultSource(),
      stagingStore,
      telemetryStore,
    });

    assert.equal(report.dryRun, true);
    assert.ok(report.candidateProposals.length >= 2);
    assert.deepEqual(report.stagedProposals, []);
    assert.equal(report.coalescedCount, 0);
    assert.equal(report.watermark, null);
    assert.equal(report.run.status, "succeeded");
    assert.equal(report.run.cadence, DAILY_HARVESTER_CADENCE);
    assert.equal(report.run.sessionsScanned, 2);
    assert.equal(report.run.commitsScanned, 0);
    assert.equal(
      report.run.windowSince,
      new Date(Date.parse(UNTIL_ISO) - DEFAULT_HARVEST_LOOKBACK_MS).toISOString(),
    );
    assert.equal(report.run.windowUntil, UNTIL_ISO);

    assert.deepEqual(stagingStore.listProposals(), []);
    assert.deepEqual(telemetryStore.listMetabolismRuns(), []);
    assert.equal(telemetryStore.getMetabolismWatermark(TEST_WORKSPACE_ID, DAILY_HARVESTER_CADENCE), null);
  } finally {
    stagingStore.close();
    telemetryStore.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("live run stages proposals, records the run, and advances the watermark", async () => {
  const workspaceRoot = await makeTempWorkspace();
  const stagingStore = openStagingStoreInMemory();
  const telemetryStore = openTelemetryStoreInMemory();
  const trajectoryScans: SessionTrajectoryScanOptions[] = [];
  const commitScans: GitCommitScanOptions[] = [];
  try {
    const signals = makeSignals();
    const headSha = "f".repeat(40);
    const harvester = new DailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource(signals.trajectories, trajectoryScans),
      commitSource: makeCommitSource(
        headSha,
        [
          makeCommit({
            defensiveComments: [
              {
                relativePath: "packages/core/src/harvester/zstd-frames.ts",
                lineNumber: 7,
                commentText:
                  "// landmine: always scan concatenated Zstandard frame boundaries before decompressing session logs because single-shot decompression stops after the initial header frame and drops subsequent turn events",
                matchedCue: "landmine",
              },
            ],
          }),
        ],
        commitScans,
      ),
    });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      teamKey: "ENG",
      executionAdapter: makeExecutionAdapter({ escalationThreads: signals.escalationThreads }),
      vaultSource: makeVaultSource(),
      stagingStore,
      telemetryStore,
    });

    assert.equal(report.dryRun, false);
    assert.ok(report.candidateProposals.length >= 3);
    assert.equal(report.stagedProposals.length, report.candidateProposals.length);
    assert.equal(report.coalescedCount, 0);
    assert.equal(report.run.proposalsSubmitted, report.stagedProposals.length);
    assert.equal(report.run.sourceCommitSha, headSha);
    assert.equal(stagingStore.listProposals({ status: "pending" }).length, report.stagedProposals.length);

    const runs = telemetryStore.listMetabolismRuns({ workspaceId: TEST_WORKSPACE_ID, cadence: DAILY_HARVESTER_CADENCE });
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.status, "succeeded");

    const watermark = telemetryStore.getMetabolismWatermark(TEST_WORKSPACE_ID, DAILY_HARVESTER_CADENCE);
    assert.ok(watermark !== null);
    assert.equal(watermark.lastWindowUntil, UNTIL_ISO);
    assert.equal(watermark.lastCommitSha, headSha);
    assert.equal(watermark.lastSessionMtimeMs, Date.parse(UNTIL_ISO) - DEFAULT_ACTIVE_SESSION_WINDOW_MS - 1);
    assert.equal(watermark.lastRunId, report.run.runId);
    assert.deepEqual(report.watermark, watermark);

    // First run's scan window starts at the cold-start lookback and passes no prior session watermark.
    assert.equal(trajectoryScans.length, 1);
    assert.equal(trajectoryScans[0]?.sinceMtimeMs, null);
    assert.equal(trajectoryScans[0]?.sinceIso, report.run.windowSince);
    assert.equal(trajectoryScans[0]?.untilIso, UNTIL_ISO);
    assert.equal(commitScans[0]?.canonicalRef, "refs/heads/main");
    assert.equal(commitScans[0]?.sinceCommitSha, null);
  } finally {
    stagingStore.close();
    telemetryStore.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("a second run resumes from the watermark and coalesces identical cards", async () => {
  const workspaceRoot = await makeTempWorkspace();
  const stagingStore = openStagingStoreInMemory();
  const telemetryStore = openTelemetryStoreInMemory();
  const secondTrajectoryScans: SessionTrajectoryScanOptions[] = [];
  const secondCommitScans: GitCommitScanOptions[] = [];
  try {
    const signals = makeSignals();
    const firstHarvester = new DailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource(signals.trajectories),
      commitSource: makeCommitSource("b".repeat(40), []),
    });
    const firstReport = await firstHarvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      teamKey: "ENG",
      executionAdapter: makeExecutionAdapter({ escalationThreads: signals.escalationThreads }),
      vaultSource: makeVaultSource(),
      stagingStore,
      telemetryStore,
    });
    assert.ok(firstReport.stagedProposals.length >= 2);

    const secondHarvester = new DailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource(signals.trajectories, secondTrajectoryScans),
      commitSource: makeCommitSource("c".repeat(40), [], secondCommitScans),
    });
    const secondReport = await secondHarvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      vaultSource: makeVaultSource(),
      stagingStore,
      telemetryStore,
    });

    assert.equal(secondReport.run.windowSince, UNTIL_ISO, "second window must resume at the prior watermark");
    // Day-2 synthesis re-reads the same signals but dedupes them against the still-pending
    // `staging.sqlite` cards, so nothing is re-staged and the Inbox is not flooded.
    assert.deepEqual(secondReport.candidateProposals, []);
    assert.deepEqual(secondReport.stagedProposals, []);
    assert.equal(secondReport.coalescedCount, 0);
    assert.equal(
      secondTrajectoryScans[0]?.sinceMtimeMs,
      firstReport.watermark?.lastSessionMtimeMs ?? -1,
    );
    assert.equal(secondCommitScans[0]?.sinceCommitSha, "b".repeat(40));
    assert.equal(telemetryStore.listMetabolismRuns().length, 2);
  } finally {
    stagingStore.close();
    telemetryStore.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("executionAdapter receipts and escalations flow into synthesis", async () => {
  const workspaceRoot = await makeTempWorkspace();
  const stagingStore = openStagingStoreInMemory();
  const telemetryStore = openTelemetryStoreInMemory();
  const windows: { teamKey: string; sinceIso?: string | null; untilIso: string }[] = [];
  try {
    const staleSpec = makeWikiNode({
      id: "spec-metabolism",
      type: "spec",
      status: "active-truth",
      title: "Metabolism Spec",
      delivery: "planned",
      links: { "tracked-by": ["linear://WOS-12"] },
      provenance: {
        workspaceId: TEST_WORKSPACE_ID,
        vaultRole: "product-workspace",
        inherited: false,
        sourceRef: "refs/heads/main",
        commitSha: null,
        blobSha: null,
        contentSha256: "d".repeat(64),
        relativePath: "wiki/specs/spec-metabolism.md",
      },
    });
    const adapter = makeExecutionAdapter({
      completedReceipts: [makeReceipt({ workRef: { uri: "linear://WOS-12", scheme: "linear", externalId: "WOS-12" } })],
      escalationThreads: [makeEscalation()],
      windows,
    });
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource([]),
      commitSource: makeCommitSource("e".repeat(40), []),
    });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      teamKey: "WIZ",
      executionAdapter: adapter,
      vaultSource: makeVaultSource([staleSpec]),
      stagingStore,
      telemetryStore,
    });

    assert.equal(report.run.receiptsScanned, 2);
    assert.equal(windows.length, 2);
    for (const window of windows) {
      assert.equal(window.teamKey, "WIZ");
      assert.equal(window.untilIso, UNTIL_ISO);
    }
    const receiptPatch = report.candidateProposals.find((proposal) => proposal.operation === "patch-node");
    assert.ok(receiptPatch !== undefined, "completed receipt should reconcile stale spec delivery");
    assert.equal(receiptPatch.targetNodeId, "spec-metabolism");
    assert.ok(report.candidateProposals.some((proposal) => proposal.targetNodeId.startsWith("landmine-")));
  } finally {
    stagingStore.close();
    telemetryStore.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("a synthesizer that ignores pending proposals still coalesces on the staging fingerprint", async () => {
  const workspaceRoot = await makeTempWorkspace();
  const stagingStore = openStagingStoreInMemory();
  const staticSubmission: ProposalSubmission = {
    operation: "create-node",
    targetNodeId: "landmine-static-coalesce-probe",
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "exploratory",
    targetRelativePath: "wiki/landmines/landmine-static-coalesce-probe.md",
    proposedMarkdown: "---\nid: landmine-static-coalesce-probe\ntype: landmine\nstatus: exploratory\n---\n\n# Landmine: probe\n",
    rationale: "Static probe submission for the coalescing safety net.",
    producerId: "daily-harvester",
    modelTier: "economy",
    confidence: 0.5,
    scopes: ["domain:automation-metabolism"],
    provenanceRefs: [{ uri: "linear://WOS-18", kind: "work-ref" }],
  };
  const synthesizer = {
    synthesizerId: "static-probe-v1",
    async synthesizeProposals(): Promise<readonly ProposalSubmission[]> {
      return [staticSubmission];
    },
  };
  try {
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource([]),
      commitSource: makeCommitSource("a".repeat(40), []),
      synthesizer,
    });
    const first = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      vaultSource: makeVaultSource(),
      stagingStore,
    });
    assert.equal(first.stagedProposals.length, 1);
    assert.equal(first.coalescedCount, 0);

    const second = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      vaultSource: makeVaultSource(),
      stagingStore,
    });
    assert.deepEqual(second.stagedProposals, []);
    assert.equal(second.coalescedCount, 1);
    assert.equal(stagingStore.listProposals({ status: "pending" }).length, 1);
  } finally {
    stagingStore.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("a run without stores writes nothing and reports an in-memory run record", async () => {
  const workspaceRoot = await makeTempWorkspace();
  try {
    const signals = makeSignals();
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource(signals.trajectories),
      commitSource: makeCommitSource(null, []),
    });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      teamKey: "ENG",
      executionAdapter: makeExecutionAdapter({ escalationThreads: signals.escalationThreads }),
    });
    assert.equal(report.run.status, "succeeded");
    assert.equal(report.run.workspaceId, path.basename(workspaceRoot));
    assert.equal(report.watermark, null);
    assert.deepEqual(report.stagedProposals, []);
    assert.ok(report.candidateProposals.length >= 2);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("workspace manifest on disk supplies workspace id and canonical ref", async () => {
  const workspaceRoot = await makeTempWorkspace();
  try {
    await mkdir(path.join(workspaceRoot, ".wikiwiz"), { recursive: true });
    await writeFile(
      path.join(workspaceRoot, ".wikiwiz", "config.yaml"),
      [
        "schema_version: 0.1.0",
        "workspace:",
        "  id: wikiwiz",
        "  name: WikiWiz",
        "  role: product-workspace",
        "  nodes_dir: wiki",
        "storage:",
        "  canonical_ref: refs/heads/main",
        "  derived_index: .wikiwiz/index.sqlite",
        "  staging_store: .wikiwiz/staging.sqlite",
        "  telemetry_store: .wikiwiz/telemetry.sqlite",
        "ontology:",
        "  packs:",
        "    - wizos-core-v1",
        "model_tiers:",
        "  frontier:",
        '    posture: "frontier"',
        "  economy:",
        '    posture: "economy"',
        "",
      ].join("\n"),
    );
    const commitScans: GitCommitScanOptions[] = [];
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource([]),
      commitSource: makeCommitSource("a".repeat(40), [], commitScans),
    });
    const report = await harvester.runDailyHarvest({ workspaceRoot, untilIso: UNTIL_ISO });
    assert.equal(report.run.workspaceId, "wikiwiz");
    assert.equal(commitScans[0]?.canonicalRef, "refs/heads/main");
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("a failing source records a failed run receipt and rethrows", async () => {
  const workspaceRoot = await makeTempWorkspace();
  const telemetryStore = openTelemetryStoreInMemory();
  try {
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: {
        async scanTrajectories() {
          throw new Error("trajectory boom");
        },
      },
      commitSource: makeCommitSource(null, []),
    });
    await assert.rejects(
      () =>
        harvester.runDailyHarvest({
          workspaceRoot,
          untilIso: UNTIL_ISO,
          vaultSource: makeVaultSource(),
          telemetryStore,
        }),
      /trajectory boom/u,
    );
    const runs = telemetryStore.listMetabolismRuns();
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.status, "failed");
    assert.match(runs[0]?.errorMessage ?? "", /trajectory boom/u);
    assert.equal(telemetryStore.getMetabolismWatermark(TEST_WORKSPACE_ID, DAILY_HARVESTER_CADENCE), null);
  } finally {
    telemetryStore.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("invalid windows and an aborted signal are rejected eagerly", async () => {
  const workspaceRoot = await makeTempWorkspace();
  try {
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource([]),
      commitSource: makeCommitSource(null, []),
    });
    await assert.rejects(
      () => harvester.runDailyHarvest({ workspaceRoot, untilIso: "not-a-date" }),
      /untilIso is not a valid ISO-8601/u,
    );
    await assert.rejects(
      () => harvester.runDailyHarvest({ workspaceRoot, untilIso: UNTIL_ISO, sinceIso: "nope" }),
      /sinceIso is not a valid ISO-8601/u,
    );
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => harvester.runDailyHarvest({ workspaceRoot, untilIso: UNTIL_ISO, signal: controller.signal }),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("maxProposals caps the staged cards", async () => {
  const workspaceRoot = await makeTempWorkspace();
  const stagingStore = openStagingStoreInMemory();
  try {
    const signals = makeSignals();
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource(signals.trajectories),
      commitSource: makeCommitSource("a".repeat(40), []),
    });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      maxProposals: 1,
      executionAdapter: makeExecutionAdapter({ escalationThreads: signals.escalationThreads }),
      vaultSource: makeVaultSource(),
      stagingStore,
    });
    assert.equal(report.candidateProposals.length, 1);
    assert.equal(report.stagedProposals.length, 1);
  } finally {
    stagingStore.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("omitting teamKey and planning.teamKey skips executionAdapter scan instead of defaulting to WOS", async () => {
  const workspaceRoot = await makeTempWorkspace();
  try {
    const windows: { teamKey: string; sinceIso?: string | null; untilIso: string }[] = [];
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource([]),
      commitSource: makeCommitSource("a".repeat(40), []),
    });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      executionAdapter: makeExecutionAdapter({
        windows,
        escalationThreads: [makeEscalation()],
      }),
      vaultSource: makeVaultSource(),
    });
    assert.equal(windows.length, 0);
    assert.equal(report.run.receiptsScanned, 0);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("forwards planning.issueKeyPrefixes to default GitCommitHarvestSource when commitSource is omitted (WOS-164)", async () => {
  const workspaceRoot = await makeTempWorkspace();
  const commitIso = "2026-11-27T10:00:00.000Z";
  try {
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Alex Rivera",
      GIT_AUTHOR_EMAIL: "alex@example.com",
      GIT_COMMITTER_NAME: "Alex Rivera",
      GIT_COMMITTER_EMAIL: "alex@example.com",
      GIT_AUTHOR_DATE: commitIso,
      GIT_COMMITTER_DATE: commitIso,
    };
    execFileSync("git", ["init", "-b", "main"], { cwd: workspaceRoot, env: gitEnv, stdio: "pipe" });
    await writeFile(path.join(workspaceRoot, "service.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["add", "service.ts"], { cwd: workspaceRoot, env: gitEnv, stdio: "pipe" });
    execFileSync("git", ["commit", "-m", "feat: handle ENG-42 (ignore WOS-99)"], {
      cwd: workspaceRoot,
      env: gitEnv,
      stdio: "pipe",
    });

    const scannedCommits: HarvestedGitCommit[] = [];
    const harvester = createDailyHarvester({
      now: () => new Date(UNTIL_ISO),
      trajectorySource: makeTrajectorySource([]),
      synthesizer: {
        synthesizerId: "test-capture",
        async synthesizeProposals(bundle) {
          scannedCommits.push(...bundle.commits);
          return [];
        },
      },
    });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      untilIso: UNTIL_ISO,
      vaultSource: makeVaultSource([], TEST_WORKSPACE_ID, {
        mode: "external-tracker",
        issueKeyPrefixes: ["ENG"],
      }),
    });
    assert.equal(report.run.commitsScanned, 1);
    assert.equal(scannedCommits.length, 1);
    assert.deepEqual(scannedCommits[0]?.referencedWorkRefs, ["linear://ENG-42"]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
