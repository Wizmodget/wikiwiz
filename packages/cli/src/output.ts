/**
 * Deterministic human-readable and machine-readable output formatting for the `wikiwiz` CLI
 * (`WOS-12`, `WOS-20`).
 *
 * Machine-readable (`--json`) output is always exactly one JSON document on stdout; human
 * output is a single summary line followed by one indented line per diagnostic/proposal.
 */

import type {
  DailyHarvestReport,
  GraphVerificationReport,
  IndexRebuildSummary,
  StagedProposalRecord,
  WeeklyGardenReport,
} from "@wikiwiz/core";

/** Serializes a value as exactly one pretty-printed JSON document (trailing newline). */
export function jsonDocument(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function plural(count: number, singular: string): string {
  return count === 1 ? singular : `${singular}s`;
}

function describeSource(sourceRef: string, commitSha: string | null): string {
  return commitSha === null ? sourceRef : `${sourceRef} @ ${commitSha.slice(0, 12)}`;
}

/**
 * Formats a `GraphVerificationReport` for humans: one summary line plus every diagnostic.
 *
 * Warnings are surfaced even when `ok` is true so the offline gate never hides an
 * `UNMARKED_SUPERSEDED_TARGET`-style lifecycle finding.
 */
export function formatVerifyReport(report: GraphVerificationReport): string {
  const errors = report.diagnostics.filter(
    (diagnostic) => diagnostic.severity === "error",
  ).length;
  const warnings = report.diagnostics.length - errors;
  const source = describeSource(report.sourceRef, report.commitSha);
  const counts = `${report.nodeCount} ${plural(report.nodeCount, "node")} (${report.inheritedNodeCount} inherited), ${report.typedEdgeCount} typed edges, ${report.wikilinkCount} wikilinks, ${report.durationMs}ms`;
  const heading = report.ok
    ? `wikiwiz verify: OK — workspace "${report.workspaceId}" via ${source}, ${counts}`
    : `wikiwiz verify: FAILED — ${errors} error ${plural(errors, "diagnostic")}, ${warnings} ${plural(warnings, "warning")}, workspace "${report.workspaceId}" via ${source}, ${counts}`;

  const lines = [heading];
  for (const diagnostic of report.diagnostics) {
    const location =
      diagnostic.relativePath !== undefined
        ? ` (${diagnostic.relativePath}${diagnostic.line !== undefined ? `:${diagnostic.line}` : ""})`
        : "";
    lines.push(
      `  ${diagnostic.severity.padEnd(7)} ${diagnostic.code}  ${diagnostic.message}${location}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Formats an `IndexRebuildSummary` for humans. */
export function formatIndexSummary(summary: IndexRebuildSummary): string {
  const source = describeSource(summary.sourceRef, summary.commitSha);
  return (
    `wikiwiz index: rebuilt — workspace "${summary.workspaceId}" via ${source}, ` +
    `${summary.totalNodes} ${plural(summary.totalNodes, "node")} (${summary.inheritedNodes} inherited), ` +
    `${summary.computedDigests} ${plural(summary.computedDigests, "digest")} computed ` +
    `(${summary.reusedDigests} reused), ${summary.edgeCount} typed edges, ` +
    `${summary.wikilinkCount} wikilinks, ${summary.durationMs}ms\n`
  );
}

/** Ensures a rendered Markdown payload ends with exactly one trailing newline. */
export function ensureTrailingNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

/* -------------------------------------------------------------------------------------------- */
/* Metabolism commands (`harvest` / `garden`)                                                    */
/* -------------------------------------------------------------------------------------------- */

/** One indented line describing a staged Ratification Inbox card. */
function describeStagedProposal(proposal: StagedProposalRecord): string {
  return `  staged ${proposal.proposalId} ${proposal.operation} ${proposal.targetNodeId} -> ${proposal.targetRelativePath}`;
}

/** Formats a `DailyHarvestReport` for humans. */
export function formatHarvestReport(report: DailyHarvestReport): string {
  const run = report.run;
  const lines = [
    `wikiwiz harvest: ${report.dryRun ? "dry run" : run.status} — workspace "${run.workspaceId}", ` +
      `window ${run.windowSince ?? "(none)"} .. ${run.windowUntil}, ` +
      `${run.sessionsScanned} ${plural(run.sessionsScanned, "session")}, ` +
      `${run.commitsScanned} ${plural(run.commitsScanned, "commit")}, ` +
      `${run.receiptsScanned} ${plural(run.receiptsScanned, "receipt")}, ` +
      `${report.candidateProposals.length} candidate ${plural(report.candidateProposals.length, "proposal")}, ` +
      `${report.stagedProposals.length} staged, ${report.coalescedCount} coalesced`,
  ];
  if (report.dryRun) {
    lines.push("  (dry run: nothing staged, no run receipt recorded, watermark unchanged)");
  }
  for (const proposal of report.stagedProposals) {
    lines.push(describeStagedProposal(proposal));
  }
  if (report.watermark !== null) {
    lines.push(`  watermark advanced to ${report.watermark.lastWindowUntil}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Formats a `WeeklyGardenReport` for humans. */
export function formatGardenReport(report: WeeklyGardenReport): string {
  const run = report.run;
  const meta = report.metaLearning;
  const lines = [
    `wikiwiz garden: ${report.dryRun ? "dry run" : run.status} — workspace "${run.workspaceId}", ` +
      `window ${run.windowSince ?? "(none)"} .. ${run.windowUntil}, ` +
      `${report.driftFindings.length} drift ${plural(report.driftFindings.length, "finding")}, ` +
      `${report.contextMissClusters.length} context-miss ${plural(report.contextMissClusters.length, "cluster")}, ` +
      `${meta.totalReviews} ${plural(meta.totalReviews, "review")}, ` +
      `meta-learning ${meta.tuningTriggered ? "triggered" : "not triggered"}, ` +
      `${report.candidateProposals.length} candidate ${plural(report.candidateProposals.length, "proposal")}, ` +
      `${report.stagedProposals.length} staged, ${report.coalescedCount} coalesced, ` +
      `${report.quarantinedFindings.length} quarantined`,
  ];
  if (report.dryRun) {
    lines.push("  (dry run: nothing staged, no run receipt recorded, watermark unchanged)");
  }
  for (const finding of report.driftFindings) {
    lines.push(`  drift ${finding.kind} ${finding.nodeId}: ${finding.summary}`);
  }
  for (const producer of meta.byProducer) {
    if (producer.totalReviewed === 0) {
      continue;
    }
    lines.push(
      `  review ${producer.producerId}: reviewed ${producer.totalReviewed} ` +
        `(accept ${producer.acceptCount}, edit-and-ratify ${producer.editAndRatifyCount}, ` +
        `reject ${producer.rejectCount}), rejection rate ${(producer.rejectCount / producer.totalReviewed).toFixed(3)}, ` +
        `mean edit distance ${producer.meanEditDistanceChars.toFixed(2)} chars`,
    );
  }
  for (const theme of meta.topRejectionThemes) {
    lines.push(`  rejection theme: ${theme}`);
  }
  for (const proposal of report.stagedProposals) {
    lines.push(describeStagedProposal(proposal));
  }
  if (report.watermark !== null) {
    lines.push(`  watermark advanced to ${report.watermark.lastWindowUntil}`);
  }
  return `${lines.join("\n")}\n`;
}
