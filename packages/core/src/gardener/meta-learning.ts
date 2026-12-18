/**
 * Pass 3 — Meta-Learning Feedback Loop for the Weekly `Frontier` Epistemic Gardener
 * (`WOS-19`, `Cut 3` Speed 2, `spec-context-compiler-and-metabolism` §2).
 *
 * The Ratification Inbox records one `ProposalReviewTelemetryEvent` per human decision
 * (`accept` / `edit-and-ratify` / `reject + brief reason`). This pass aggregates that telemetry
 * into deterministic `ProducerReviewStats`, extracts the normalized "why was it rejected" themes,
 * and — when an automated producer (`daily-harvester` / `weekly-gardener`) is being rejected or
 * rewritten too often — proposes a single self-tuning `patch-node` Context Diff against
 * `HARVESTER_PLAYBOOK_NODE_ID` (`wiki/playbooks/playbook-session-and-receipt-harvesting.md` §4).
 *
 * Governance (`D003`): this module is a pure function. It never writes `wiki/**`, never mutates a
 * store, and never reads the clock or filesystem. The returned `ProposalSubmission` travels
 * through `StagingStoreContract.submitProposal` for human ratification.
 */

import type {
  MetaLearningFeedbackReport,
  ProducerReviewStats,
} from "../contracts/metabolism.js";
import {
  HARVESTER_PLAYBOOK_NODE_ID,
  HARVESTER_PLAYBOOK_RELATIVE_PATH,
} from "../contracts/metabolism.js";
import type { WikiNode } from "../contracts/ontology.js";
import type {
  ProposalReviewTelemetryEvent,
  ProposalSubmission,
} from "../contracts/proposals.js";
import {
  AUTOMATED_PRODUCER_IDS,
  appendMarkdownSection,
  compareStrings,
  dedupeProvenanceRefs,
  dedupeSorted,
  GARDENER_MODEL_TIER,
  GARDENER_PRODUCER_ID,
  throwIfAborted,
  wikiProvenanceRef,
} from "./internal.js";
import type { MetaLearningInput } from "./internal.js";

/* -------------------------------------------------------------------------------------------- */
/* Locked constants                                                                              */
/* -------------------------------------------------------------------------------------------- */

/** Maximum number of normalized rejection themes surfaced in the report and the playbook patch. */
export const MAX_TOP_REJECTION_THEMES = 5;

/** Exactly one `##` section is appended to the harvesting playbook by this pass. */
export const META_LEARNING_TUNING_HEADING = "## 4. Meta-Learning Tuning";

/* -------------------------------------------------------------------------------------------- */
/* Types                                                                                         */
/* -------------------------------------------------------------------------------------------- */

/** One normalized rejection theme plus its occurrence count across the review window. */
export interface RejectionThemeCount {
  readonly theme: string;
  readonly count: number;
}

/** An automated producer whose Inbox telemetry crossed a tuning threshold. */
export interface TriggeredProducerSummary {
  readonly producerId: string;
  readonly acceptCount: number;
  readonly editAndRatifyCount: number;
  readonly rejectCount: number;
  readonly totalReviewed: number;
  readonly acceptanceRate: number;
  readonly rejectionRate: number;
  readonly meanEditDistanceChars: number;
}

/** Deterministic metadata embedded in `ProposalSubmission.structuredPatch`. */
export interface MetaLearningTuningPatch {
  readonly triggeredProducers: readonly TriggeredProducerSummary[];
  readonly rejectionRateThreshold: number;
  readonly editDistanceThresholdChars: number;
  readonly topRejectionThemes: readonly string[];
}

/* -------------------------------------------------------------------------------------------- */
/* Deterministic primitives                                                                      */
/* -------------------------------------------------------------------------------------------- */

/**
 * Normalizes one reviewer rejection note into a comparable theme:
 * lowercase, replace every character outside `[a-z0-9 ]` with a space, collapse whitespace runs,
 * then trim. Returns `""` for reasons with no alphanumeric signal (e.g. `"!!!"`).
 */
export function normalizeRejectionTheme(reason: string): string {
  return reason
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** `true` when `producerId` is one of the automated producers this loop is allowed to tune. */
export function isAutomatedProducerId(producerId: string): boolean {
  return (AUTOMATED_PRODUCER_IDS as readonly string[]).includes(producerId);
}

/**
 * Counts normalized rejection themes across every `reject` event carrying a non-empty reason,
 * sorted by count descending then theme ascending (code-unit order, never locale-dependent).
 */
export function extractRejectionThemeCounts(
  events: readonly ProposalReviewTelemetryEvent[],
): readonly RejectionThemeCount[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (event.decision !== "reject") {
      continue;
    }
    const reason = event.reason;
    if (reason === null || reason.trim().length === 0) {
      continue;
    }
    const theme = normalizeRejectionTheme(reason);
    if (theme.length === 0) {
      continue;
    }
    counts.set(theme, (counts.get(theme) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([theme, count]): RejectionThemeCount => ({ theme, count }))
    .sort(
      (left, right) => right.count - left.count || compareStrings(left.theme, right.theme),
    );
}

/* -------------------------------------------------------------------------------------------- */
/* Producer aggregation                                                                          */
/* -------------------------------------------------------------------------------------------- */

function summarizeProducerGroup(
  producerId: string,
  events: readonly ProposalReviewTelemetryEvent[],
): ProducerReviewStats {
  let acceptCount = 0;
  let editAndRatifyCount = 0;
  let rejectCount = 0;
  let editDistanceTotal = 0;
  const rejectionReasons: string[] = [];

  for (const event of events) {
    editDistanceTotal += event.editDistanceChars;
    switch (event.decision) {
      case "accept":
        acceptCount += 1;
        break;
      case "edit-and-ratify":
        editAndRatifyCount += 1;
        break;
      case "reject": {
        rejectCount += 1;
        const reason = event.reason?.trim() ?? "";
        if (reason.length > 0) {
          rejectionReasons.push(reason);
        }
        break;
      }
    }
  }

  const totalReviewed = events.length;
  return {
    producerId,
    acceptCount,
    editAndRatifyCount,
    rejectCount,
    totalReviewed,
    acceptanceRate:
      totalReviewed === 0 ? 1 : (acceptCount + editAndRatifyCount) / totalReviewed,
    meanEditDistanceChars: totalReviewed === 0 ? 0 : editDistanceTotal / totalReviewed,
    rejectionReasons: dedupeSorted(rejectionReasons),
  };
}

/**
 * Aggregates review telemetry into one `ProducerReviewStats` row per `producerId`, sorted by
 * `producerId`. Only `decision` / `reason` / `editDistanceChars` matter: `producerModelTier`,
 * `operation`, and `candidateNodeType` are deliberately ignored so behavior is identical across
 * every producer surface.
 */
export function summarizeProducerReviews(
  events: readonly ProposalReviewTelemetryEvent[],
): readonly ProducerReviewStats[] {
  const groups = new Map<string, ProposalReviewTelemetryEvent[]>();
  for (const event of events) {
    const bucket = groups.get(event.producerId);
    if (bucket === undefined) {
      groups.set(event.producerId, [event]);
    } else {
      bucket.push(event);
    }
  }

  return [...groups.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([producerId, group]) => summarizeProducerGroup(producerId, group));
}

/* -------------------------------------------------------------------------------------------- */
/* Tuning trigger detection                                                                      */
/* -------------------------------------------------------------------------------------------- */

function findTriggeredProducers(
  byProducer: readonly ProducerReviewStats[],
  rejectionRateThreshold: number,
  editDistanceThresholdChars: number,
): readonly TriggeredProducerSummary[] {
  const triggered: TriggeredProducerSummary[] = [];
  for (const producer of byProducer) {
    if (!isAutomatedProducerId(producer.producerId) || producer.totalReviewed === 0) {
      continue;
    }
    const rejectionRate = producer.rejectCount / producer.totalReviewed;
    // Exactly-at-threshold must trigger: both comparisons are inclusive (`>=`).
    if (
      rejectionRate < rejectionRateThreshold &&
      producer.meanEditDistanceChars < editDistanceThresholdChars
    ) {
      continue;
    }
    triggered.push({
      producerId: producer.producerId,
      acceptCount: producer.acceptCount,
      editAndRatifyCount: producer.editAndRatifyCount,
      rejectCount: producer.rejectCount,
      totalReviewed: producer.totalReviewed,
      acceptanceRate: producer.acceptanceRate,
      rejectionRate,
      meanEditDistanceChars: producer.meanEditDistanceChars,
    });
  }
  return triggered;
}

/* -------------------------------------------------------------------------------------------- */
/* Deterministic Markdown body & proposal construction                                           */
/* -------------------------------------------------------------------------------------------- */

function formatRatio(value: number): string {
  return value.toFixed(3);
}

function formatChars(value: number): string {
  return value.toFixed(2);
}

function renderTuningBody(
  triggeredProducers: readonly TriggeredProducerSummary[],
  rejectionThemeCounts: readonly RejectionThemeCount[],
): string {
  const lines: string[] = [
    "This section is proposed by the Weekly `Frontier` Gardener's meta-learning loop from",
    "Ratification Inbox review telemetry. It records which automated producers are drafting",
    "proposals humans keep rejecting or rewriting, and why.",
    "",
    "Triggering automated producers (ordered by `producerId`):",
    "",
  ];

  for (const producer of triggeredProducers) {
    lines.push(
      `- \`${producer.producerId}\`: reviewed ${producer.totalReviewed} ` +
        `(accept ${producer.acceptCount}, edit-and-ratify ${producer.editAndRatifyCount}, ` +
        `reject ${producer.rejectCount}), acceptance rate ${formatRatio(producer.acceptanceRate)}, ` +
        `rejection rate ${formatRatio(producer.rejectionRate)}, mean edit distance ` +
        `${formatChars(producer.meanEditDistanceChars)} chars.`,
    );
  }

  lines.push(
    "",
    "Top rejection themes (normalized reviewer reasons, count descending then theme ascending):",
    "",
  );

  if (rejectionThemeCounts.length === 0) {
    lines.push("- (no rejection reasons were recorded in this review window)");
  } else {
    for (const entry of rejectionThemeCounts) {
      lines.push(
        `- \`${entry.theme}\` (${entry.count} rejection${entry.count === 1 ? "" : "s"})`,
      );
    }
  }

  return lines.join("\n");
}

function buildPlaybookPatch(params: {
  readonly playbookNode: WikiNode;
  readonly triggeredProducers: readonly TriggeredProducerSummary[];
  readonly rejectionThemeCounts: readonly RejectionThemeCount[];
  readonly topRejectionThemes: readonly string[];
  readonly rejectionRateThreshold: number;
  readonly editDistanceThresholdChars: number;
}): ProposalSubmission {
  const {
    playbookNode,
    triggeredProducers,
    rejectionThemeCounts,
    topRejectionThemes,
    rejectionRateThreshold,
    editDistanceThresholdChars,
  } = params;

  const body = renderTuningBody(triggeredProducers, rejectionThemeCounts);
  const tuning: MetaLearningTuningPatch = {
    triggeredProducers,
    rejectionRateThreshold,
    editDistanceThresholdChars,
    topRejectionThemes,
  };

  return {
    operation: "patch-node",
    targetNodeId: HARVESTER_PLAYBOOK_NODE_ID,
    candidateNodeType: "playbook",
    candidateEpistemicStatus: playbookNode.status,
    targetRelativePath: HARVESTER_PLAYBOOK_RELATIVE_PATH,
    baseContentSha256: playbookNode.provenance.contentSha256,
    proposedMarkdown: appendMarkdownSection(
      playbookNode.rawMarkdown,
      META_LEARNING_TUNING_HEADING,
      body,
    ),
    structuredPatch: { tuning },
    rationale:
      "Automated producer review telemetry crossed the harvesting playbook's locked tuning " +
      `thresholds (rejection rate >= ${String(rejectionRateThreshold)} or mean edit distance ` +
      `>= ${String(editDistanceThresholdChars)} chars), so the Weekly Frontier Gardener proposes ` +
      "codifying the human reviewer's rejection themes into the playbook.",
    producerId: GARDENER_PRODUCER_ID,
    modelTier: GARDENER_MODEL_TIER,
    provenanceRefs: dedupeProvenanceRefs([wikiProvenanceRef(playbookNode.id)]),
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Pass entry point                                                                              */
/* -------------------------------------------------------------------------------------------- */

/**
 * Deterministically analyzes the review window and (when automated producers are being rejected
 * or rewritten past the locked thresholds) proposes one self-tuning playbook `patch-node`.
 *
 * Pure: no stores, no clock, no filesystem, never mutates `wiki/**`.
 */
export function analyzeMetaLearning(input: MetaLearningInput): MetaLearningFeedbackReport {
  throwIfAborted(input.signal);

  const byProducer = summarizeProducerReviews(input.events);
  const rejectionThemeCounts = extractRejectionThemeCounts(input.events);
  const topRejectionThemes = rejectionThemeCounts
    .slice(0, MAX_TOP_REJECTION_THEMES)
    .map((entry) => entry.theme);

  const playbookNode = input.playbookNode;
  const triggeredProducers =
    playbookNode === null
      ? []
      : findTriggeredProducers(
          byProducer,
          input.rejectionRateThreshold,
          input.editDistanceThresholdChars,
        );
  const tuningTriggered = playbookNode !== null && triggeredProducers.length > 0;
  const proposedPlaybookPatch =
    playbookNode !== null && tuningTriggered
      ? buildPlaybookPatch({
          playbookNode,
          triggeredProducers,
          rejectionThemeCounts,
          topRejectionThemes,
          rejectionRateThreshold: input.rejectionRateThreshold,
          editDistanceThresholdChars: input.editDistanceThresholdChars,
        })
      : null;

  return {
    windowSince: input.windowSince,
    windowUntil: input.windowUntil,
    totalReviews: input.events.length,
    byProducer,
    topRejectionThemes,
    tuningTriggered,
    proposedPlaybookPatch,
  };
}
