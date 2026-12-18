/**
 * Pass 4 orchestration, `dryRun` isolation, quarantine routing, run receipts, watermarks,
 * and idempotent coalescing (`WOS-19`).
 *
 * These suites use the *real* in-memory `staging.sqlite` / `telemetry.sqlite` stores so the
 * persistence half of the acceptance criteria (MetabolismRunRecord with
 * `cadence: "weekly-gardener"`, `modelTier: "frontier"`, watermark advancement) is exercised
 * end to end, fully offline.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { GARDENER_DRIFT_KINDS } from "../contracts/metabolism.js";
import type {
  WeeklyGardenOptions,
  WeeklyGardenReport,
} from "../contracts/metabolism.js";
import { HARVESTER_PLAYBOOK_NODE_ID } from "../contracts/metabolism.js";
import type { ProposalReviewTelemetryEvent } from "../contracts/proposals.js";
import { openStagingStoreInMemory } from "../storage/staging-store.js";
import { openTelemetryStoreInMemory } from "../storage/telemetry-store.js";
import { createWeeklyGardener, runWeeklyGarden } from "./weekly-gardener.js";
import {
  GARDENER_FIXTURE_CHURN_COMMIT,
  GARDENER_FIXTURE_SNAPSHOT,
  GARDENER_FIXTURE_WINDOW_SINCE,
  GARDENER_FIXTURE_WINDOW_UNTIL,
  GARDENER_FIXTURE_WORKSPACE_ID,
  createFixtureExecutionAdapter,
  gardenerFixtureNode,
  makeContextMiss,
  makeReviewEvent,
} from "./test-support.js";

/** Two Context Misses sharing one `path:` selector -> one formalization cluster. */
function formalizationMisses() {
  return [
    makeContextMiss({
      missId: "miss-gardener-internal-1",
      requestedScopes: ["path:packages/core/src/gardener/internal.ts"],
      queryText: "how do the gardener passes compose",
    }),
    makeContextMiss({
      missId: "miss-gardener-internal-2",
      requestedScopes: ["path:packages/core/src/gardener/internal.ts"],
      queryText: "what are the locked pass interfaces",
    }),
  ];
}

/** `daily-harvester`: 3 rejects / 10 reviewed == 0.30 >= 0.3 threshold -> tuning triggers. */
function tuningReviewEvents(): readonly ProposalReviewTelemetryEvent[] {
  const events: ProposalReviewTelemetryEvent[] = [];
  for (let index = 0; index < 7; index += 1) {
    events.push(
      makeReviewEvent({
        reviewId: `gardener-accept-${index}`,
        decision: "accept",
        producerId: "daily-harvester",
      }),
    );
  }
  for (let index = 0; index < 3; index += 1) {
    events.push(
      makeReviewEvent({
        reviewId: `gardener-reject-${index}`,
        decision: "reject",
        producerId: "daily-harvester",
        reason: "too generic",
      }),
    );
  }
  return events;
}

function baseOptions(overrides: Partial<WeeklyGardenOptions> = {}): WeeklyGardenOptions {
  return {
    workspaceRoot: GARDENER_FIXTURE_SNAPSHOT.workspaceRoot,
    vaultSource: { readSnapshot: () => GARDENER_FIXTURE_SNAPSHOT },
    commitSource: {
      scanCommits: async () => ({
        headCommitSha: GARDENER_FIXTURE_CHURN_COMMIT.commitSha,
        commits: [GARDENER_FIXTURE_CHURN_COMMIT],
      }),
    },
    executionAdapter: createFixtureExecutionAdapter(),
    sinceIso: GARDENER_FIXTURE_WINDOW_SINCE,
    untilIso: GARDENER_FIXTURE_WINDOW_UNTIL,
    completedCutLinePhases: ["cut-2"],
    unresolvedMissesOverride: formalizationMisses(),
    reviewEventsOverride: tuningReviewEvents(),
    ...overrides,
  };
}

function pendingProposalCount(
  stagingStore: ReturnType<typeof openStagingStoreInMemory>,
): number {
  return stagingStore.listProposals({ status: "pending", limit: 500 }).length;
}

/* -------------------------------------------------------------------------------------------- */
/* Pass 4a: `dryRun` isolation                                                                   */
/* -------------------------------------------------------------------------------------------- */

test("dryRun computes every pass while performing zero SQLite or adapter mutations", async () => {
  const stagingStore = openStagingStoreInMemory();
  const telemetryStore = openTelemetryStoreInMemory();
  const executionAdapter = createFixtureExecutionAdapter();
  try {
    const report: WeeklyGardenReport = await runWeeklyGarden(
      baseOptions({
        stagingStore,
        telemetryStore,
        executionAdapter,
        dryRun: true,
      }),
    );

    // The report is a truthful preview of the real run...
    assert.equal(report.dryRun, true);
    assert.ok(report.driftFindings.length >= 6);
    assert.deepEqual(
      [...new Set(report.driftFindings.map((finding) => finding.kind))].sort(),
      [...GARDENER_DRIFT_KINDS].sort(),
      "the fixture graph must exercise all six GardenerDriftKinds",
    );
    assert.ok(report.contextMissClusters.length >= 1);
    assert.equal(report.metaLearning.tuningTriggered, true);
    assert.ok(report.candidateProposals.length > 0);

    // ...but nothing was persisted or filed.
    assert.equal(report.watermark, null);
    assert.deepEqual(report.stagedProposals, []);
    assert.deepEqual(report.quarantinedFindings, []);
    assert.equal(report.coalescedCount, 0);
    assert.equal(pendingProposalCount(stagingStore), 0);
    assert.deepEqual(telemetryStore.listMetabolismRuns(), []);
    assert.equal(
      telemetryStore.getMetabolismWatermark(GARDENER_FIXTURE_WORKSPACE_ID, "weekly-gardener"),
      null,
    );
    assert.equal(executionAdapter.quarantinedSubmissions.length, 0);

    // The synthesized run receipt mirrors the computed window without being recorded.
    assert.equal(report.run.cadence, "weekly-gardener");
    assert.equal(report.run.modelTier, "frontier");
    assert.equal(report.run.status, "succeeded");
    assert.equal(report.run.windowSince, GARDENER_FIXTURE_WINDOW_SINCE);
    assert.equal(report.run.windowUntil, GARDENER_FIXTURE_WINDOW_UNTIL);
    assert.equal(report.run.proposalsSubmitted, 0);
    assert.equal(report.run.findingsQuarantined, 0);
  } finally {
    stagingStore.close();
    telemetryStore.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Pass 4b: real run persistence                                                                 */
/* -------------------------------------------------------------------------------------------- */

test("non-dry run stages proposals, quarantines drift defects, records the run, and advances the watermark", async () => {
  const stagingStore = openStagingStoreInMemory();
  const telemetryStore = openTelemetryStoreInMemory();
  const executionAdapter = createFixtureExecutionAdapter();
  try {
    const report = await runWeeklyGarden(
      baseOptions({ stagingStore, telemetryStore, executionAdapter, teamKey: "WOS" }),
    );

    assert.equal(report.dryRun, false);
    assert.ok(report.candidateProposals.length > 0);

    // Every candidate travelled through `proposals.submit`; nothing coalesced on a cold store.
    assert.equal(report.coalescedCount, 0);
    assert.equal(report.stagedProposals.length, report.candidateProposals.length);
    assert.equal(pendingProposalCount(stagingStore), report.candidateProposals.length);
    assert.equal(report.run.proposalsSubmitted, report.candidateProposals.length);
    assert.equal(report.run.proposalsCoalesced, 0);

    // MetabolismRunRecord: weekly-gardener cadence, frontier posture, persisted exactly once.
    const runs = telemetryStore.listMetabolismRuns({ cadence: "weekly-gardener" });
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.runId, report.run.runId);
    assert.equal(runs[0]?.modelTier, "frontier");
    assert.equal(runs[0]?.status, "succeeded");
    assert.equal(runs[0]?.commitsScanned, 1);
    assert.equal(runs[0]?.receiptsScanned, tuningReviewEvents().length);
    assert.equal(runs[0]?.findingsQuarantined, report.quarantinedFindings.length);

    // Watermark advanced to this window / commit / run.
    assert.ok(report.watermark !== null);
    assert.equal(report.watermark?.lastWindowUntil, GARDENER_FIXTURE_WINDOW_UNTIL);
    assert.equal(report.watermark?.lastCommitSha, GARDENER_FIXTURE_CHURN_COMMIT.commitSha);
    assert.equal(report.watermark?.lastRunId, report.run.runId);

    // Quarantine routing: churned needs-review decision + two broken external work refs.
    assert.equal(report.quarantinedFindings.length, 3);
    assert.equal(executionAdapter.quarantinedSubmissions.length, 3);
    const dedupKeys = new Set<string>();
    for (const submission of executionAdapter.quarantinedSubmissions) {
      assert.ok(submission.title.startsWith("[Triage] "), submission.title);
      assert.ok(submission.dedupKey.startsWith("weekly-gardener:"));
      dedupKeys.add(submission.dedupKey);
      assert.ok(submission.labels?.includes("finding"));
      assert.ok(submission.labels?.includes("wikiwiz"));
      assert.ok(submission.descriptionMarkdown.includes(submission.dedupKey));
      assert.ok(submission.provenanceRefs.length > 0);
    }
    assert.equal(dedupKeys.size, 3, "quarantine dedup keys must be unique per kind + node");
  } finally {
    stagingStore.close();
    telemetryStore.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Idempotent coalescing                                                                         */
/* -------------------------------------------------------------------------------------------- */

test("a repeated run over the same window coalesces onto pending cards instead of duplicating them", async () => {
  const stagingStore = openStagingStoreInMemory();
  const telemetryStore = openTelemetryStoreInMemory();
  try {
    const first = await runWeeklyGarden(
      baseOptions({
        stagingStore,
        telemetryStore,
        executionAdapter: createFixtureExecutionAdapter(),
      }),
    );
    const pendingAfterFirst = pendingProposalCount(stagingStore);
    assert.equal(pendingAfterFirst, first.candidateProposals.length);

    const second = await runWeeklyGarden(
      baseOptions({
        stagingStore,
        telemetryStore,
        executionAdapter: createFixtureExecutionAdapter(),
      }),
    );

    assert.equal(second.candidateProposals.length, first.candidateProposals.length);
    assert.equal(second.coalescedCount, second.candidateProposals.length);
    assert.equal(second.run.proposalsSubmitted, 0);
    assert.equal(second.run.proposalsCoalesced, second.candidateProposals.length);
    assert.equal(pendingProposalCount(stagingStore), pendingAfterFirst);
    assert.equal(telemetryStore.listMetabolismRuns({ cadence: "weekly-gardener" }).length, 2);
  } finally {
    stagingStore.close();
    telemetryStore.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Store requirements & candidate ordering                                                       */
/* -------------------------------------------------------------------------------------------- */

test("non-dry runs fail loudly without durable stores, while dry runs still compute", async () => {
  await assert.rejects(
    runWeeklyGarden(baseOptions({ dryRun: false })),
    /requires a telemetry store for non-dry runs/u,
  );

  const telemetryOnly = openTelemetryStoreInMemory();
  try {
    await assert.rejects(
      runWeeklyGarden(baseOptions({ dryRun: false, telemetryStore: telemetryOnly })),
      /requires a staging store for non-dry runs/u,
    );
  } finally {
    telemetryOnly.close();
  }

  const dry = await runWeeklyGarden(baseOptions({ dryRun: true }));
  assert.equal(dry.dryRun, true);
  assert.ok(dry.candidateProposals.length > 0);
});

test("candidate order is Pass 1 drift, then Pass 2 clusters, then the Pass 3 playbook patch", async () => {
  const report = await runWeeklyGarden(baseOptions({ dryRun: true }));

  assert.equal(report.metaLearning.tuningTriggered, true);
  assert.ok(report.metaLearning.proposedPlaybookPatch !== null);
  assert.ok(report.contextMissClusters.length >= 1);

  const last = report.candidateProposals.at(-1);
  assert.equal(last?.targetNodeId, HARVESTER_PLAYBOOK_NODE_ID);
  assert.equal(last?.operation, "patch-node");
  assert.equal(
    last?.baseContentSha256,
    gardenerFixtureNode(HARVESTER_PLAYBOOK_NODE_ID).provenance.contentSha256,
  );

  assert.ok(
    report.candidateProposals.some(
      (proposal) => proposal.operation === "create-node" && proposal.targetRelativePath.startsWith("wiki/"),
    ),
  );
  assert.ok(
    report.candidateProposals.some(
      (proposal) =>
        proposal.operation === "patch-node" && proposal.targetNodeId !== HARVESTER_PLAYBOOK_NODE_ID,
    ),
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Factory reuse & abort propagation                                                             */
/* -------------------------------------------------------------------------------------------- */

test("createWeeklyGardener reuses injected stores and propagates an aborted signal", async () => {
  const stagingStore = openStagingStoreInMemory();
  const telemetryStore = openTelemetryStoreInMemory();
  const gardener = createWeeklyGardener({ stagingStore, telemetryStore });
  try {
    const first = await gardener.runWeeklyGarden(baseOptions({ dryRun: true }));
    const second = await gardener.runWeeklyGarden(baseOptions({ dryRun: true }));
    assert.equal(first.dryRun, true);
    assert.equal(second.dryRun, true);

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      gardener.runWeeklyGarden(baseOptions({ dryRun: true, signal: controller.signal })),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  } finally {
    stagingStore.close();
    telemetryStore.close();
  }
});
