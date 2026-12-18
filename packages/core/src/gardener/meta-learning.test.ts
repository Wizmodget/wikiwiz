/**
 * Deterministic, offline unit suite for the Weekly `Frontier` Gardener's Pass 3 meta-learning
 * feedback loop (`WOS-19`, `Cut 3` Speed 2): `proposal_review_events` -> `ProducerReviewStats` ->
 * rejection-theme extraction -> self-tuning `patch-node` against the harvesting playbook.
 *
 * Everything runs against `./test-support.ts` fixtures (no SQLite, no Git, no network, no clock).
 * The suite pins the locked thresholds (`0.3` rejection rate, `240` mean edit-distance chars) and
 * their inclusive (`>=`) boundary behavior.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  HARVESTER_PLAYBOOK_NODE_ID,
  HARVESTER_PLAYBOOK_RELATIVE_PATH,
} from "../contracts/metabolism.js";
import type {
  MetaLearningFeedbackReport,
  ProducerReviewStats,
} from "../contracts/metabolism.js";
import type {
  ProposalReviewDecision,
  ProposalReviewTelemetryEvent,
} from "../contracts/proposals.js";
import {
  AUTOMATED_PRODUCER_IDS,
  DEFAULT_PLAYBOOK_EDIT_DISTANCE_THRESHOLD_CHARS,
  DEFAULT_PLAYBOOK_REJECTION_RATE_THRESHOLD,
  GARDENER_MODEL_TIER,
  GARDENER_PRODUCER_ID,
} from "./internal.js";
import type { MetaLearningInput } from "./internal.js";
import {
  MAX_TOP_REJECTION_THEMES,
  META_LEARNING_TUNING_HEADING,
  analyzeMetaLearning,
  summarizeProducerReviews,
} from "./meta-learning.js";
import type { MetaLearningTuningPatch } from "./meta-learning.js";
import {
  GARDENER_FIXTURE_NOW,
  GARDENER_FIXTURE_WINDOW_SINCE,
  GARDENER_FIXTURE_WINDOW_UNTIL,
  gardenerFixtureNode,
  makeReviewEvent,
} from "./test-support.js";

/* -------------------------------------------------------------------------------------------- */
/* Fixtures & helpers                                                                            */
/* -------------------------------------------------------------------------------------------- */

const PLAYBOOK_NODE = gardenerFixtureNode(HARVESTER_PLAYBOOK_NODE_ID);

let reviewCounter = 0;

function reviewEvent(params: {
  readonly producerId?: string;
  readonly decision: ProposalReviewDecision;
  readonly reason?: string | null;
  readonly editDistanceChars?: number;
}): ProposalReviewTelemetryEvent {
  reviewCounter += 1;
  return makeReviewEvent({
    reviewId: `meta-review-${reviewCounter}`,
    decision: params.decision,
    ...(params.producerId === undefined ? {} : { producerId: params.producerId }),
    ...(params.reason === undefined ? {} : { reason: params.reason }),
    ...(params.editDistanceChars === undefined
      ? {}
      : { editDistanceChars: params.editDistanceChars }),
  });
}

function acceptEvent(
  producerId = "daily-harvester",
  editDistanceChars = 0,
): ProposalReviewTelemetryEvent {
  return reviewEvent({ producerId, decision: "accept", editDistanceChars });
}

function editAndRatifyEvent(
  producerId = "daily-harvester",
  editDistanceChars = 0,
): ProposalReviewTelemetryEvent {
  return reviewEvent({ producerId, decision: "edit-and-ratify", editDistanceChars });
}

function rejectEvent(
  producerId: string,
  reason: string | null,
  editDistanceChars = 0,
): ProposalReviewTelemetryEvent {
  return reviewEvent({ producerId, decision: "reject", reason, editDistanceChars });
}

function repeatEvents(
  count: number,
  make: (index: number) => ProposalReviewTelemetryEvent,
): ProposalReviewTelemetryEvent[] {
  return Array.from({ length: count }, (_unused, index) => make(index));
}

function baseInput(
  events: readonly ProposalReviewTelemetryEvent[],
  overrides: Partial<MetaLearningInput> = {},
): MetaLearningInput {
  return {
    events,
    playbookNode: PLAYBOOK_NODE,
    windowSince: GARDENER_FIXTURE_WINDOW_SINCE,
    windowUntil: GARDENER_FIXTURE_WINDOW_UNTIL,
    rejectionRateThreshold: DEFAULT_PLAYBOOK_REJECTION_RATE_THRESHOLD,
    editDistanceThresholdChars: DEFAULT_PLAYBOOK_EDIT_DISTANCE_THRESHOLD_CHARS,
    ...overrides,
  };
}

function producerStats(
  report: MetaLearningFeedbackReport,
  producerId: string,
): ProducerReviewStats {
  const found = report.byProducer.find((stats) => stats.producerId === producerId);
  assert.ok(found !== undefined, `expected producer stats for '${producerId}'`);
  return found;
}

function structuredTuning(patch: NonNullable<MetaLearningFeedbackReport["proposedPlaybookPatch"]>): MetaLearningTuningPatch {
  const structured = patch.structuredPatch;
  assert.ok(structured !== undefined && structured !== null);
  const tuning = structured["tuning"];
  assert.ok(tuning !== undefined);
  return tuning as MetaLearningTuningPatch;
}

/* -------------------------------------------------------------------------------------------- */
/* Aggregation                                                                                   */
/* -------------------------------------------------------------------------------------------- */

test("summarizeProducerReviews aggregates counts, rates, and edit distance per producer", () => {
  const events: ProposalReviewTelemetryEvent[] = [
    acceptEvent("daily-harvester", 0),
    acceptEvent("daily-harvester", 0),
    editAndRatifyEvent("daily-harvester", 120),
    rejectEvent("daily-harvester", "Too generic!!", 40),
    rejectEvent("weekly-gardener", "Missing provenance", 0),
    acceptEvent("weekly-gardener", 0),
    acceptEvent("weekly-gardener", 0),
    acceptEvent("weekly-gardener", 0),
    acceptEvent("cli", 0),
  ];
  const report = analyzeMetaLearning(baseInput(events));

  assert.equal(report.totalReviews, 9);
  assert.equal(report.windowSince, GARDENER_FIXTURE_WINDOW_SINCE);
  assert.equal(report.windowUntil, GARDENER_FIXTURE_WINDOW_UNTIL);
  assert.deepEqual(
    report.byProducer.map((stats) => stats.producerId),
    ["cli", "daily-harvester", "weekly-gardener"],
  );
  // `analyzeMetaLearning` must reuse the exported summarizer verbatim.
  assert.deepEqual(summarizeProducerReviews(events), report.byProducer);

  const daily = producerStats(report, "daily-harvester");
  assert.equal(daily.acceptCount, 2);
  assert.equal(daily.editAndRatifyCount, 1);
  assert.equal(daily.rejectCount, 1);
  assert.equal(daily.totalReviewed, 4);
  assert.equal(daily.acceptanceRate, 3 / 4);
  assert.equal(daily.meanEditDistanceChars, 40);
  assert.deepEqual(daily.rejectionReasons, ["Too generic!!"]);

  const weekly = producerStats(report, "weekly-gardener");
  assert.equal(weekly.acceptCount, 3);
  assert.equal(weekly.editAndRatifyCount, 0);
  assert.equal(weekly.rejectCount, 1);
  assert.equal(weekly.totalReviewed, 4);
  assert.equal(weekly.acceptanceRate, 3 / 4);
  assert.equal(weekly.meanEditDistanceChars, 0);
  assert.deepEqual(weekly.rejectionReasons, ["Missing provenance"]);

  const cli = producerStats(report, "cli");
  assert.equal(cli.acceptCount, 1);
  assert.equal(cli.totalReviewed, 1);
  assert.equal(cli.acceptanceRate, 1);
  assert.equal(cli.meanEditDistanceChars, 0);
  assert.deepEqual(cli.rejectionReasons, []);

  assert.deepEqual(report.topRejectionThemes, ["missing provenance", "too generic"]);
  // Every producer is below both default thresholds (max rate 0.25, max mean 40).
  assert.equal(report.tuningTriggered, false);
  assert.equal(report.proposedPlaybookPatch, null);
});

test("rejectionReasons trims and dedupes non-empty reject notes", () => {
  const events = [
    rejectEvent("weekly-gardener", " same note "),
    rejectEvent("weekly-gardener", "same note"),
    rejectEvent("weekly-gardener", "   "),
    rejectEvent("weekly-gardener", null),
  ];
  const stats = producerStats(analyzeMetaLearning(baseInput(events)), "weekly-gardener");

  assert.equal(stats.rejectCount, 4);
  assert.equal(stats.totalReviewed, 4);
  assert.equal(stats.acceptanceRate, 0);
  assert.deepEqual(stats.rejectionReasons, ["same note"]);
});

/* -------------------------------------------------------------------------------------------- */
/* Trigger thresholds (inclusive boundaries)                                                     */
/* -------------------------------------------------------------------------------------------- */

test("rejection-rate threshold triggers exactly at 0.3 and not just below", () => {
  const atThreshold: ProposalReviewTelemetryEvent[] = [
    ...repeatEvents(7, () => acceptEvent("daily-harvester")),
    ...repeatEvents(3, () => rejectEvent("daily-harvester", "too generic")),
  ];
  const triggered = analyzeMetaLearning(
    baseInput(atThreshold, { rejectionRateThreshold: 0.3, editDistanceThresholdChars: 240 }),
  );
  const atStats = producerStats(triggered, "daily-harvester");
  assert.equal(atStats.totalReviewed, 10);
  assert.equal(atStats.rejectCount, 3);
  assert.equal(atStats.rejectCount / atStats.totalReviewed, 0.3);
  assert.equal(triggered.tuningTriggered, true);
  assert.notEqual(triggered.proposedPlaybookPatch, null);

  const justBelow: ProposalReviewTelemetryEvent[] = [
    ...repeatEvents(71, () => acceptEvent("daily-harvester")),
    ...repeatEvents(29, () => rejectEvent("daily-harvester", "too generic")),
  ];
  const below = analyzeMetaLearning(
    baseInput(justBelow, { rejectionRateThreshold: 0.3, editDistanceThresholdChars: 240 }),
  );
  const belowStats = producerStats(below, "daily-harvester");
  assert.equal(belowStats.totalReviewed, 100);
  assert.equal(belowStats.rejectCount, 29);
  assert.equal(belowStats.rejectCount / belowStats.totalReviewed, 0.29);
  assert.equal(below.tuningTriggered, false);
  assert.equal(below.proposedPlaybookPatch, null);
  // Themes are still reported when tuning does not trigger.
  assert.deepEqual(below.topRejectionThemes, ["too generic"]);
});

test("mean edit-distance threshold triggers exactly at 240 with a low rejection rate", () => {
  const atThreshold: ProposalReviewTelemetryEvent[] = [
    rejectEvent("daily-harvester", "too verbose", 240),
    ...repeatEvents(9, () => acceptEvent("daily-harvester", 240)),
  ];
  const report = analyzeMetaLearning(
    baseInput(atThreshold, { rejectionRateThreshold: 0.3, editDistanceThresholdChars: 240 }),
  );
  const stats = producerStats(report, "daily-harvester");
  assert.equal(stats.rejectCount / stats.totalReviewed, 0.1);
  assert.equal(stats.meanEditDistanceChars, 240);
  assert.equal(report.tuningTriggered, true);
  assert.notEqual(report.proposedPlaybookPatch, null);

  const justBelow: ProposalReviewTelemetryEvent[] = [
    rejectEvent("daily-harvester", "too verbose", 239),
    ...repeatEvents(9, () => acceptEvent("daily-harvester", 239)),
  ];
  const below = analyzeMetaLearning(
    baseInput(justBelow, { rejectionRateThreshold: 0.3, editDistanceThresholdChars: 240 }),
  );
  const belowStats = producerStats(below, "daily-harvester");
  assert.equal(belowStats.meanEditDistanceChars, 239);
  assert.equal(below.tuningTriggered, false);
  assert.equal(below.proposedPlaybookPatch, null);

  // Raising the explicit edit-distance threshold also suppresses the exactly-240 mean.
  const raised = analyzeMetaLearning(
    baseInput(atThreshold, { rejectionRateThreshold: 0.3, editDistanceThresholdChars: 241 }),
  );
  assert.equal(raised.tuningTriggered, false);
});

test("a non-automated producer above both thresholds never triggers tuning", () => {
  const events = repeatEvents(10, () => rejectEvent("cli", "Too generic!!", 500));
  const report = analyzeMetaLearning(baseInput(events));
  const stats = producerStats(report, "cli");

  assert.equal(stats.totalReviewed, 10);
  assert.equal(stats.rejectCount, 10);
  assert.equal(stats.rejectCount / stats.totalReviewed, 1);
  assert.equal(stats.meanEditDistanceChars, 500);
  assert.equal(report.tuningTriggered, false);
  assert.equal(report.proposedPlaybookPatch, null);
  assert.deepEqual(report.topRejectionThemes, ["too generic"]);
});

test("every automated producer identifier is eligible for tuning", () => {
  for (const producerId of AUTOMATED_PRODUCER_IDS) {
    const events: ProposalReviewTelemetryEvent[] = [
      ...repeatEvents(7, () => acceptEvent(producerId)),
      ...repeatEvents(3, () => rejectEvent(producerId, "too generic")),
    ];
    const report = analyzeMetaLearning(baseInput(events));
    assert.equal(report.tuningTriggered, true, `expected tuning for '${producerId}'`);
    assert.notEqual(report.proposedPlaybookPatch, null);
  }
});

test("null playbook node disables tuning even when an automated producer exceeds thresholds", () => {
  const events: ProposalReviewTelemetryEvent[] = [
    ...repeatEvents(7, () => acceptEvent("daily-harvester")),
    ...repeatEvents(3, () => rejectEvent("daily-harvester", "too generic")),
  ];

  const control = analyzeMetaLearning(baseInput(events));
  assert.equal(control.tuningTriggered, true);

  const report = analyzeMetaLearning(baseInput(events, { playbookNode: null }));
  assert.equal(report.tuningTriggered, false);
  assert.equal(report.proposedPlaybookPatch, null);
  assert.equal(report.byProducer.length, 1);
  assert.deepEqual(report.topRejectionThemes, ["too generic"]);
});

/* -------------------------------------------------------------------------------------------- */
/* Rejection-theme normalization                                                                 */
/* -------------------------------------------------------------------------------------------- */

test("topRejectionThemes normalizes, dedupes, orders, and caps at five", () => {
  const rejectReasons: readonly (string | null)[] = [
    "Too generic!!",
    "too  generic",
    "TOO GENERIC",
    "Missing provenance — too vague?",
    "speculative",
    "duplicate",
    "ephemeral typo",
    "no provenance",
    "routing",
    "",
    "!!!",
    null,
  ];
  const events: ProposalReviewTelemetryEvent[] = [
    ...rejectReasons.map((reason) => rejectEvent("daily-harvester", reason)),
    // A non-reject decision carrying a reason must not contribute a theme.
    makeReviewEvent({
      reviewId: "accept-with-reason",
      decision: "accept",
      reason: "Too generic!!",
    }),
  ];
  const report = analyzeMetaLearning(baseInput(events));

  assert.equal(MAX_TOP_REJECTION_THEMES, 5);
  assert.equal(report.topRejectionThemes.length, MAX_TOP_REJECTION_THEMES);
  assert.deepEqual(report.topRejectionThemes, [
    "too generic",
    "duplicate",
    "ephemeral typo",
    "missing provenance too vague",
    "no provenance",
  ]);

  const stats = producerStats(report, "daily-harvester");
  assert.ok(stats.rejectionReasons.includes("Too generic!!"));
  assert.ok(!stats.rejectionReasons.includes(""));
  assert.equal(new Set(stats.rejectionReasons).size, stats.rejectionReasons.length);
});

/* -------------------------------------------------------------------------------------------- */
/* The self-tuning playbook patch                                                                */
/* -------------------------------------------------------------------------------------------- */

test("triggered tuning specializes a patch-node against the harvesting playbook", () => {
  const events: ProposalReviewTelemetryEvent[] = [
    ...repeatEvents(7, () => acceptEvent("daily-harvester")),
    ...repeatEvents(3, () => rejectEvent("daily-harvester", "too generic")),
  ];
  const report = analyzeMetaLearning(
    baseInput(events, { rejectionRateThreshold: 0.3, editDistanceThresholdChars: 240 }),
  );
  assert.equal(report.tuningTriggered, true);
  const patch = report.proposedPlaybookPatch;
  assert.ok(patch !== null);

  assert.equal(patch.operation, "patch-node");
  assert.equal(patch.targetNodeId, HARVESTER_PLAYBOOK_NODE_ID);
  assert.equal(patch.candidateNodeType, "playbook");
  assert.equal(patch.candidateEpistemicStatus, PLAYBOOK_NODE.status);
  assert.equal(patch.targetRelativePath, HARVESTER_PLAYBOOK_RELATIVE_PATH);
  assert.equal(patch.baseContentSha256, PLAYBOOK_NODE.provenance.contentSha256);
  assert.equal(patch.baseContentSha256?.length, 64);
  assert.equal(patch.producerId, GARDENER_PRODUCER_ID);
  assert.equal(patch.modelTier, GARDENER_MODEL_TIER);
  assert.ok(patch.rationale.length > 0);
  assert.deepEqual(patch.provenanceRefs, [
    { uri: `wiki://${HARVESTER_PLAYBOOK_NODE_ID}`, kind: "wiki-node" },
  ]);

  // The preview is the untouched playbook Markdown plus one deterministic section.
  assert.ok(patch.proposedMarkdown.startsWith(PLAYBOOK_NODE.rawMarkdown.trimEnd()));
  assert.ok(
    patch.proposedMarkdown.includes(`\n\n${META_LEARNING_TUNING_HEADING}\n\n`),
  );
  assert.ok(patch.proposedMarkdown.includes("daily-harvester"));
  assert.ok(patch.proposedMarkdown.includes("too generic"));
  assert.ok(patch.proposedMarkdown.endsWith("\n"));
  // The fixture node itself is never mutated by the pass.
  assert.ok(PLAYBOOK_NODE.rawMarkdown.endsWith("\n"));

  const tuning = structuredTuning(patch);
  assert.deepEqual(tuning.topRejectionThemes, ["too generic"]);
  assert.equal(tuning.rejectionRateThreshold, 0.3);
  assert.equal(tuning.editDistanceThresholdChars, 240);
  assert.equal(tuning.triggeredProducers.length, 1);
  const triggered = tuning.triggeredProducers[0];
  assert.equal(triggered.producerId, "daily-harvester");
  assert.equal(triggered.acceptCount, 7);
  assert.equal(triggered.editAndRatifyCount, 0);
  assert.equal(triggered.rejectCount, 3);
  assert.equal(triggered.totalReviewed, 10);
  assert.equal(triggered.acceptanceRate, 7 / 10);
  assert.equal(triggered.rejectionRate, 0.3);
  assert.equal(triggered.meanEditDistanceChars, 0);
});

test("edit-distance-driven tuning lists the triggering producer in the patch body", () => {
  const events: ProposalReviewTelemetryEvent[] = [
    rejectEvent("weekly-gardener", "too verbose", 300),
    ...repeatEvents(9, () => acceptEvent("weekly-gardener", 240)),
  ];
  const report = analyzeMetaLearning(
    baseInput(events, { rejectionRateThreshold: 0.3, editDistanceThresholdChars: 240 }),
  );
  assert.equal(report.tuningTriggered, true);
  const patch = report.proposedPlaybookPatch;
  assert.ok(patch !== null);
  assert.ok(patch.proposedMarkdown.includes("weekly-gardener"));
  assert.ok(patch.proposedMarkdown.includes("too verbose"));
  const tuning = structuredTuning(patch);
  assert.equal(tuning.triggeredProducers.length, 1);
  assert.equal(tuning.triggeredProducers[0].producerId, "weekly-gardener");
  assert.equal(tuning.triggeredProducers[0].meanEditDistanceChars, 246);
});

/* -------------------------------------------------------------------------------------------- */
/* Degenerate input, field independence, determinism, aborts                                     */
/* -------------------------------------------------------------------------------------------- */

test("empty review telemetry yields the degenerate report", () => {
  const report = analyzeMetaLearning(baseInput([]));
  assert.deepEqual(report, {
    windowSince: GARDENER_FIXTURE_WINDOW_SINCE,
    windowUntil: GARDENER_FIXTURE_WINDOW_UNTIL,
    totalReviews: 0,
    byProducer: [],
    topRejectionThemes: [],
    tuningTriggered: false,
    proposedPlaybookPatch: null,
  });
});

test("producerModelTier, operation, and candidateNodeType do not affect analysis", () => {
  const events: ProposalReviewTelemetryEvent[] = [
    ...repeatEvents(7, () => acceptEvent("daily-harvester")),
    ...repeatEvents(3, () => rejectEvent("daily-harvester", "too generic")),
    rejectEvent("weekly-gardener", "dup"),
  ];
  const baseReport = analyzeMetaLearning(baseInput(events));
  const resurfaced: ProposalReviewTelemetryEvent[] = events.map((event, index) => ({
    ...event,
    reviewId: `resurfaced-${index}`,
    proposalId: `resurfaced-proposal-${index}`,
    targetNodeId: "some-other-target-node",
    reviewer: "another-reviewer",
    createdAt: GARDENER_FIXTURE_NOW,
    producerModelTier: "frontier",
    operation: "flag-needs-review",
    candidateNodeType: "decision",
  }));
  const resurfacedReport = analyzeMetaLearning(baseInput(resurfaced));

  assert.deepEqual(resurfacedReport, baseReport);
});

test("analysis is deterministic across repeated calls", () => {
  const events: ProposalReviewTelemetryEvent[] = [
    ...repeatEvents(7, () => acceptEvent("daily-harvester")),
    ...repeatEvents(3, () => rejectEvent("daily-harvester", "Too generic!!", 260)),
    rejectEvent("weekly-gardener", "Missing provenance", 40),
    acceptEvent("weekly-gardener", 0),
    acceptEvent("weekly-gardener", 0),
    acceptEvent("cli", 0),
  ];
  const first = analyzeMetaLearning(baseInput(events));
  const second = analyzeMetaLearning(baseInput(events));

  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.tuningTriggered, true);
});

test("analysis aborts before computing when the signal is already aborted", () => {
  const controller = new AbortController();
  controller.abort();
  assert.throws(
    () =>
      analyzeMetaLearning(
        baseInput([acceptEvent("daily-harvester")], { signal: controller.signal }),
      ),
    { name: "AbortError" },
  );
});
