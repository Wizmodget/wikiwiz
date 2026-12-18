/**
 * Pass 1 — Weekly `Frontier` Epistemic Gardener "spec-to-reality" drift audit
 * (`WOS-19`, `Cut 3` Speed 2).
 *
 * Derived from:
 * - `wiki/specs/spec-context-compiler-and-metabolism.md` §2 Speed 2
 * - `wiki/playbooks/playbook-session-and-receipt-harvesting.md` §3
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md` §3
 * - `AGENTS.md` §6 (quarantine unplanned findings in `Backlog`, never self-route)
 *
 * Detects every locked `GARDENER_DRIFT_KINDS` drift class over the in-memory node graph:
 *
 * 1. `all-tracked-work-completed` — every external `tracked-by` work item is `completed` while
 *    the node's `delivery` is still `planned` / `in-progress`. Stages a `patch-node` proposal
 *    flipping `delivery: shipped` for human ratification.
 * 2. `governed-paths-churned-on-needs-review` — a `needs_review` node keeps being invalidated by
 *    landed commits under its `path:` scopes. Quarantined to `Backlog` (code/docs defect, not a
 *    knowledge proposal).
 * 3. `broken-external-work-ref` — unparsable `tracked-by` URIs (always) plus adapter-unresolved
 *    parseable URIs (only when live resolution is available). Quarantined to `Backlog`.
 * 4. `unaddressed-contradiction` — an `active-truth` / `ratified-decision` node still contradicts
 *    a live (non-`superseded`, non-`archived`) node. Stages `flag-needs-review`.
 * 5. `hypothesis-challenge-threshold` — `hypothesis` node whose inbound `challenges` edge count
 *    reaches the configured threshold. Stages `flag-needs-review`.
 * 6. `expired-cut-line-non-goal` — `non-goal` whose `invariants.cut_line_phase` is already
 *    complete. Stages `archive-node`.
 *
 * Governance (`D003`): this pass is pure. It never mutates `wiki/**`, never touches SQLite
 * stores, and never calls the execution adapter's mutation methods. The only I/O is the injected
 * read-only `resolveWorkRefs` seam inside `resolveNodeWorkRefs`.
 */

import type { ResolvedExecutionWorkRef } from "../contracts/execution.js";
import {
  GARDENER_DRIFT_KINDS,
  PROMOTED_NOTE_MATCH_REASONS,
} from "../contracts/metabolism.js";
import type {
  GardenerDriftFinding,
  GardenerDriftKind,
  PromotedNoteCandidate,
  PromotedNoteMatchReason,
} from "../contracts/metabolism.js";
import { isExternalWorkRefUri } from "../contracts/ontology.js";
import type { WikiNode } from "../contracts/ontology.js";
import type { ProposalProducerTier, ProposalSubmission } from "../contracts/proposals.js";
import {
  DELIVERY_RECONCILIATION_NODE_TYPES,
  GARDENER_MODEL_TIER,
  GARDENER_PRODUCER_ID,
  compareStrings,
  createGardenerGraph,
  dedupeProvenanceRefs,
  dedupeSorted,
  externalTrackedByUris,
  isActiveTruthNode,
  nodeArchivedMarkdown,
  nodeDeliveryShippedMarkdown,
  nodeGovernsPath,
  nodeNeedsReviewMarkdown,
  nodePathScopePatterns,
  nodeTargetRelativePath,
  resolveNodeWorkRefs,
  throwIfAborted,
  wikiProvenanceRef,
  workRefProvenanceRef,
} from "./internal.js";
import type {
  DriftAuditInput,
  DriftAuditResult,
  GardenerGraph,
  WorkRefResolution,
} from "./internal.js";

/* -------------------------------------------------------------------------------------------- */
/* Locked dispatch table                                                                         */
/* -------------------------------------------------------------------------------------------- */

/**
 * Locked disposition per drift kind (WOS-19 acceptance criteria).
 *
 * Knowledge drift that a human can ratify is a staged Context Diff (`stage-proposal`); code/gate
 * or tracker hygiene defects are quarantined in `Backlog` (`quarantine-backlog`).
 */
export const DRIFT_DISPOSITIONS: Readonly<
  Record<GardenerDriftKind, "stage-proposal" | "quarantine-backlog">
> = {
  "all-tracked-work-completed": "stage-proposal",
  "governed-paths-churned-on-needs-review": "quarantine-backlog",
  "broken-external-work-ref": "quarantine-backlog",
  "unaddressed-contradiction": "stage-proposal",
  "hypothesis-challenge-threshold": "stage-proposal",
  "expired-cut-line-non-goal": "stage-proposal",
};

/** Canonical kind ordering index; findings sort by this index and then by `nodeId`. */
const DRIFT_KIND_ORDER: ReadonlyMap<GardenerDriftKind, number> = new Map(
  GARDENER_DRIFT_KINDS.map((kind, index) => [kind, index] as const),
);

const DELIVERY_RECONCILIATION_NODE_TYPE_SET: ReadonlySet<string> = new Set(
  DELIVERY_RECONCILIATION_NODE_TYPES,
);

/* -------------------------------------------------------------------------------------------- */
/* Internal draft shape                                                                          */
/* -------------------------------------------------------------------------------------------- */

/** One finding plus the optional Context Diff it stages (proposals keep finding order). */
interface DriftDraft {
  readonly finding: GardenerDriftFinding;
  readonly proposal: ProposalSubmission | null;
}

function makeFinding(params: {
  readonly kind: GardenerDriftKind;
  readonly node: WikiNode;
  readonly summary: string;
  readonly relatedWorkRefs: readonly string[];
  readonly resolvedWorkRefs: readonly ResolvedExecutionWorkRef[];
}): GardenerDriftFinding {
  return {
    kind: params.kind,
    nodeId: params.node.id,
    nodeType: params.node.type,
    summary: params.summary,
    relatedWorkRefs: dedupeSorted(params.relatedWorkRefs),
    resolvedWorkRefs: params.resolvedWorkRefs,
    disposition: DRIFT_DISPOSITIONS[params.kind],
  };
}

function pluralize(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural;
}

/** Deterministically sorted resolved live tracker refs for one node. */
function sortedResolvedRefs(
  resolution: WorkRefResolution | undefined,
): readonly ResolvedExecutionWorkRef[] {
  if (resolution === undefined) {
    return [];
  }
  return [...resolution.resolved.values()].sort((left, right) =>
    compareStrings(left.uri, right.uri),
  );
}

/* -------------------------------------------------------------------------------------------- */
/* Kind 1 — `all-tracked-work-completed`                                                         */
/* -------------------------------------------------------------------------------------------- */

function detectAllTrackedWorkCompleted(
  node: WikiNode,
  resolution: WorkRefResolution | undefined,
): DriftDraft | null {
  if (!DELIVERY_RECONCILIATION_NODE_TYPE_SET.has(node.type)) {
    return null;
  }
  if (node.delivery !== "planned" && node.delivery !== "in-progress") {
    return null;
  }
  const trackedBy = externalTrackedByUris(node);
  if (trackedBy.length === 0 || resolution === undefined) {
    return null;
  }
  if (!resolution.resolutionAvailable) {
    return null;
  }
  if (resolution.unparsable.length > 0 || resolution.unresolved.length > 0) {
    return null;
  }
  const completed = sortedResolvedRefs(resolution);
  if (completed.length === 0 || !completed.every((ref) => ref.stateType === "completed")) {
    return null;
  }

  const completedUris = completed.map((ref) => ref.uri);
  const relatedWorkRefs = dedupeSorted(completedUris);
  const workItemCount = completed.length;
  const summary =
    `All ${workItemCount} external tracked work ` +
    `${pluralize(workItemCount, "item", "items")} ` +
    `(${relatedWorkRefs.join(", ")}) ${pluralize(workItemCount, "is", "are")} completed; ` +
    `reconcile delivery from ${node.delivery} to shipped.`;
  const provenanceRefs = dedupeProvenanceRefs([
    wikiProvenanceRef(node.id),
    ...completed.map((ref) => workRefProvenanceRef(ref.uri)),
  ]);
  const proposal: ProposalSubmission = {
    operation: "patch-node",
    targetNodeId: node.id,
    candidateNodeType: node.type,
    candidateEpistemicStatus: node.status,
    targetRelativePath: nodeTargetRelativePath(node),
    baseContentSha256: node.provenance.contentSha256,
    proposedMarkdown: nodeDeliveryShippedMarkdown(node),
    rationale:
      `Reality overtook this ${node.type}: every tracked work ref is completed ` +
      `(${relatedWorkRefs.join(", ")}), so delivery should move from ` +
      `'${node.delivery}' to 'shipped'.`,
    producerId: GARDENER_PRODUCER_ID,
    modelTier: GARDENER_MODEL_TIER,
    scopes: node.scopes,
    provenanceRefs,
  };

  return {
    finding: makeFinding({
      kind: "all-tracked-work-completed",
      node,
      summary,
      relatedWorkRefs,
      resolvedWorkRefs: completed,
    }),
    proposal,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Kind 2 — `governed-paths-churned-on-needs-review`                                             */
/* -------------------------------------------------------------------------------------------- */

function detectGovernedPathChurn(
  node: WikiNode,
  commits: DriftAuditInput["commits"],
): DriftDraft | null {
  if (node.needsReview !== true) {
    return null;
  }
  if (nodePathScopePatterns(node).length === 0) {
    return null;
  }

  const matchingCommits = commits.filter((commit) =>
    commit.changedPaths.some((changedPath) => nodeGovernsPath(node, changedPath)),
  );
  if (matchingCommits.length === 0) {
    return null;
  }

  const governedPaths: string[] = [];
  for (const commit of matchingCommits) {
    for (const changedPath of commit.changedPaths) {
      if (nodeGovernsPath(node, changedPath)) {
        governedPaths.push(changedPath);
      }
    }
  }
  const uniqueGovernedPaths = [...new Set(governedPaths)];
  const previewPaths = uniqueGovernedPaths.slice(0, 3);
  const omittedPathCount = uniqueGovernedPaths.length - previewPaths.length;
  const pathPreview =
    omittedPathCount > 0
      ? `${previewPaths.join(", ")}, +${omittedPathCount} more`
      : previewPaths.join(", ");

  const commitCount = matchingCommits.length;
  const relatedWorkRefs = dedupeSorted([
    ...externalTrackedByUris(node),
    ...matchingCommits.flatMap((commit) =>
      commit.referencedWorkRefs.filter((ref) => isExternalWorkRefUri(ref)),
    ),
  ]);
  const summary =
    `${node.id} is stale: it is flagged needs_review while ${commitCount} landed ` +
    `${pluralize(commitCount, "commit", "commits")} changed governed ` +
    `${pluralize(uniqueGovernedPaths.length, "path", "paths")} (${pathPreview}); ` +
    `re-review and re-ratify or supersede this ${node.type}.`;

  return {
    finding: makeFinding({
      kind: "governed-paths-churned-on-needs-review",
      node,
      summary,
      relatedWorkRefs,
      resolvedWorkRefs: [],
    }),
    proposal: null,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Kind 3 — `broken-external-work-ref`                                                           */
/* -------------------------------------------------------------------------------------------- */

function detectBrokenExternalWorkRefs(
  node: WikiNode,
  resolution: WorkRefResolution | undefined,
): DriftDraft | null {
  if (externalTrackedByUris(node).length === 0 || resolution === undefined) {
    return null;
  }

  const offending = dedupeSorted([
    ...resolution.unparsable,
    ...(resolution.resolutionAvailable ? resolution.unresolved : []),
  ]);
  if (offending.length === 0) {
    return null;
  }

  const resolvedWorkRefs = sortedResolvedRefs(resolution);
  const summary =
    `External tracked-by work ${pluralize(offending.length, "ref is", "refs are")} ` +
    `broken or unresolvable for ${node.id}: ${offending.join(", ")}.`;

  return {
    finding: makeFinding({
      kind: "broken-external-work-ref",
      node,
      summary,
      relatedWorkRefs: offending,
      resolvedWorkRefs,
    }),
    proposal: null,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Kind 4 — `unaddressed-contradiction`                                                          */
/* -------------------------------------------------------------------------------------------- */

function buildFlagNeedsReviewProposal(
  node: WikiNode,
  rationale: string,
): ProposalSubmission {
  return {
    operation: "flag-needs-review",
    targetNodeId: node.id,
    candidateNodeType: node.type,
    candidateEpistemicStatus: node.status,
    targetRelativePath: nodeTargetRelativePath(node),
    baseContentSha256: node.provenance.contentSha256,
    proposedMarkdown: nodeNeedsReviewMarkdown(node),
    rationale,
    producerId: GARDENER_PRODUCER_ID,
    modelTier: GARDENER_MODEL_TIER,
    scopes: node.scopes,
    provenanceRefs: [wikiProvenanceRef(node.id)],
  };
}

function detectUnaddressedContradictions(
  node: WikiNode,
  graph: GardenerGraph,
  resolution: WorkRefResolution | undefined,
): DriftDraft | null {
  if (!isActiveTruthNode(node)) {
    return null;
  }

  const liveTargets = graph
    .outboundTargets(node.id, "contradicts")
    .filter((targetId) => {
      const target = graph.getNode(targetId);
      return target !== null && target.status !== "superseded" && target.status !== "archived";
    })
    .sort(compareStrings);
  if (liveTargets.length === 0) {
    return null;
  }

  const targets = dedupeSorted(liveTargets);
  const summary =
    `${node.id} (${node.status}) still contradicts live ` +
    `${pluralize(targets.length, "node", "nodes")} ${targets.join(", ")}; ` +
    `re-review this ${node.type}.`;
  const proposal =
    node.needsReview === true
      ? null
      : buildFlagNeedsReviewProposal(
          node,
          `An ${node.status} ${node.type} contradicts still-live ` +
            `${pluralize(targets.length, "node", "nodes")} (${targets.join(", ")}). ` +
            `Flag it for human contradiction synthesis before it is compiled as truth.`,
        );

  return {
    finding: makeFinding({
      kind: "unaddressed-contradiction",
      node,
      summary,
      relatedWorkRefs: externalTrackedByUris(node),
      resolvedWorkRefs: sortedResolvedRefs(resolution),
    }),
    proposal,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Kind 5 — `hypothesis-challenge-threshold`                                                     */
/* -------------------------------------------------------------------------------------------- */

function detectChallengedHypotheses(
  node: WikiNode,
  graph: GardenerGraph,
  threshold: number,
  resolution: WorkRefResolution | undefined,
): DriftDraft | null {
  if (node.status !== "hypothesis") {
    return null;
  }

  const inboundChallengeCount = graph.inboundSources(node.id, "challenges").length;
  if (inboundChallengeCount < threshold) {
    return null;
  }

  const summary =
    `${node.id} has ${inboundChallengeCount} inbound challenge ` +
    `${pluralize(inboundChallengeCount, "edge", "edges")} ` +
    `(threshold ${threshold}); re-review or supersede this hypothesis.`;
  const proposal =
    node.needsReview === true
      ? null
      : buildFlagNeedsReviewProposal(
          node,
          `A hypothesis accumulated ${inboundChallengeCount} inbound challenge ` +
            `${pluralize(inboundChallengeCount, "edge", "edges")}, reaching the review ` +
            `threshold of ${threshold}. Flag it so the challenge evidence is promoted or ` +
            `the hypothesis is superseded.`,
        );

  return {
    finding: makeFinding({
      kind: "hypothesis-challenge-threshold",
      node,
      summary,
      relatedWorkRefs: externalTrackedByUris(node),
      resolvedWorkRefs: sortedResolvedRefs(resolution),
    }),
    proposal,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Kind 6 — `expired-cut-line-non-goal`                                                          */
/* -------------------------------------------------------------------------------------------- */

function detectExpiredCutLineNonGoals(
  node: WikiNode,
  completedCutLinePhases: readonly string[],
  resolution: WorkRefResolution | undefined,
): DriftDraft | null {
  if (node.type !== "non-goal") {
    return null;
  }

  const cutLinePhase = node.invariants["cut_line_phase"];
  if (typeof cutLinePhase !== "string" || !completedCutLinePhases.includes(cutLinePhase)) {
    return null;
  }

  const summary =
    `${node.id} is a non-goal bound to cut_line_phase '${cutLinePhase}', which is already ` +
    `complete; archive the expired non-goal.`;
  const proposal: ProposalSubmission = {
    operation: "archive-node",
    targetNodeId: node.id,
    candidateNodeType: node.type,
    candidateEpistemicStatus: "archived",
    targetRelativePath: nodeTargetRelativePath(node),
    baseContentSha256: node.provenance.contentSha256,
    proposedMarkdown: nodeArchivedMarkdown(node),
    rationale:
      `The non-goal's cut_line_phase invariant ('${cutLinePhase}') is in the completed ` +
      `cut-line phases, so the guard rail no longer constrains live work. Archive it to keep ` +
      `the active-truth surface minimal (D003).`,
    producerId: GARDENER_PRODUCER_ID,
    modelTier: GARDENER_MODEL_TIER,
    scopes: node.scopes,
    provenanceRefs: [wikiProvenanceRef(node.id)],
  };

  return {
    finding: makeFinding({
      kind: "expired-cut-line-non-goal",
      node,
      summary,
      relatedWorkRefs: externalTrackedByUris(node),
      resolvedWorkRefs: sortedResolvedRefs(resolution),
    }),
    proposal,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Public pass entry point                                                                       */
/* -------------------------------------------------------------------------------------------- */

/**
 * Runs the deterministic spec-to-reality drift sweep.
 *
 * Ordering is locked: findings sort by `GARDENER_DRIFT_KINDS` position and then by `nodeId`, and
 * proposals preserve the same finding order. `relatedWorkRefs` / `resolvedWorkRefs` /
 * provenance refs are deduplicated deterministically, so two runs over the same input are
 * deep-equal.
 */
export async function auditDrift(input: DriftAuditInput): Promise<DriftAuditResult> {
  throwIfAborted(input.signal);

  const { graph } = input;

  // Resolve every node's external `tracked-by` refs once (never throws for hostile input:
  // `resolveNodeWorkRefs` degrades unparsable/adapter-failure refs into deterministic buckets).
  const resolutions = new Map<string, WorkRefResolution>();
  for (const node of graph.nodes) {
    const trackedBy = externalTrackedByUris(node);
    if (trackedBy.length === 0) {
      continue;
    }
    resolutions.set(node.id, await resolveNodeWorkRefs(trackedBy, input.executionAdapter, input.signal));
  }

  throwIfAborted(input.signal);

  const drafts: DriftDraft[] = [];
  for (const node of graph.nodes) {
    const resolution = resolutions.get(node.id);
    const detected: readonly (DriftDraft | null)[] = [
      detectAllTrackedWorkCompleted(node, resolution),
      detectGovernedPathChurn(node, input.commits),
      detectBrokenExternalWorkRefs(node, resolution),
      detectUnaddressedContradictions(node, graph, resolution),
      detectChallengedHypotheses(
        node,
        graph,
        input.hypothesisChallengeThreshold,
        resolution,
      ),
      detectExpiredCutLineNonGoals(node, input.completedCutLinePhases, resolution),
    ];
    for (const draft of detected) {
      if (draft !== null) {
        drafts.push(draft);
      }
    }
  }

  drafts.sort((left, right) => {
    const leftOrder = DRIFT_KIND_ORDER.get(left.finding.kind) ?? 0;
    const rightOrder = DRIFT_KIND_ORDER.get(right.finding.kind) ?? 0;
    if (leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }
    return compareStrings(left.finding.nodeId, right.finding.nodeId);
  });

  const findings: GardenerDriftFinding[] = [];
  const proposals: ProposalSubmission[] = [];
  for (const draft of drafts) {
    findings.push(draft.finding);
    if (draft.proposal !== null) {
      proposals.push(draft.proposal);
    }
  }

  return { findings, proposals };
}

/* -------------------------------------------------------------------------------------------- */
/* Promoted / Subsumed Exploratory Note Detection (`D016`, `WOS-114`)                            */
/* -------------------------------------------------------------------------------------------- */

const PROMOTED_NOTE_SOURCE_TYPES: ReadonlySet<string> = new Set(["note", "evidence"]);

const PROMOTED_MATCH_REASON_PRIORITY: ReadonlyMap<PromotedNoteMatchReason, number> = new Map(
  PROMOTED_NOTE_MATCH_REASONS.map((reason, index) => [reason, index] as const),
);

/** Short words carrying no subject signal when comparing note vs. canonical titles/bodies. */
const OVERLAP_STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it",
  "must", "not", "of", "on", "or", "should", "that", "the", "their", "then", "this", "to",
  "when", "with", "without", "note", "notes", "evidence", "future", "sprint", "draft",
]);

function extractOverlapTokens(text: string, maxTokens = 200): ReadonlySet<string> {
  const result = new Set<string>();
  const rawTokens = text.toLowerCase().split(/[^a-z0-9]+/u);
  for (const token of rawTokens) {
    if (token.length <= 2 || OVERLAP_STOPWORDS.has(token)) {
      continue;
    }
    result.add(token);
    if (result.size >= maxTokens) {
      break;
    }
  }
  return result;
}

function jaccardOverlap(left: ReadonlySet<string>, right: ReadonlySet<string>): {
  readonly shared: number;
  readonly score: number;
} {
  if (left.size === 0 || right.size === 0) {
    return { shared: 0, score: 0 };
  }
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) {
      shared += 1;
    }
  }
  const union = left.size + right.size - shared;
  return { shared, score: union === 0 ? 0 : shared / union };
}

function hasSharedScope(left: WikiNode, right: WikiNode): boolean {
  if (left.scopes.length === 0 || right.scopes.length === 0) {
    return false;
  }
  const rightScopes = new Set(right.scopes);
  return left.scopes.some((scope) => rightScopes.has(scope));
}

function hasPromotionProvenance(canonical: WikiNode, exploratoryId: string): boolean {
  const wikiUri = `wiki://${exploratoryId}`;
  if (canonical.body.includes(wikiUri)) {
    return true;
  }
  for (const [key, value] of Object.entries(canonical.invariants)) {
    const normalizedKey = key.toLowerCase();
    if (
      normalizedKey !== "promoted_from" &&
      normalizedKey !== "source_note" &&
      normalizedKey !== "supersedes_note"
    ) {
      continue;
    }
    if (typeof value === "string" && (value === exploratoryId || value === wikiUri)) {
      return true;
    }
    if (
      Array.isArray(value) &&
      value.some((entry) => typeof entry === "string" && (entry === exploratoryId || entry === wikiUri))
    ) {
      return true;
    }
  }
  return false;
}

function roundScore(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Detects local `exploratory` `note` / `evidence` nodes that have already been promoted into or
 * subsumed by a live human-ratified canonical document (`active-truth` / `ratified-decision`)
 * (`D016`, `WOS-114`, `future-sprint-sweeper-cleanup-of-promoted-notes`).
 *
 * Pure and deterministic: returns at most one highest-confidence `PromotedNoteCandidate` per
 * exploratory note, sorted by `exploratoryNodeId`. Never includes inherited/peer read-only nodes.
 */
export function detectPromotedExploratoryNotes(
  graphOrNodes: GardenerGraph | readonly WikiNode[],
): readonly PromotedNoteCandidate[] {
  const graph = Array.isArray(graphOrNodes)
    ? createGardenerGraph(graphOrNodes)
    : (graphOrNodes as GardenerGraph);

  const canonicalNodes = graph.nodes.filter((node) => isActiveTruthNode(node));
  if (canonicalNodes.length === 0) {
    return [];
  }

  const canonicalTokens = new Map<
    string,
    { readonly title: ReadonlySet<string>; readonly body: ReadonlySet<string> }
  >();
  for (const canonical of canonicalNodes) {
    canonicalTokens.set(canonical.id, {
      title: extractOverlapTokens(`${canonical.title} ${canonical.id}`, 64),
      body: extractOverlapTokens(canonical.body, 200),
    });
  }

  const candidates: PromotedNoteCandidate[] = [];

  for (const node of graph.nodes) {
    if (
      node.status !== "exploratory" ||
      !PROMOTED_NOTE_SOURCE_TYPES.has(node.type) ||
      node.provenance?.inherited === true
    ) {
      continue;
    }

    const matches: PromotedNoteCandidate[] = [];

    // 1. Explicit `supersedes` edge from a live canonical node.
    for (const source of graph.inboundSources(node.id, "supersedes")) {
      if (source.id !== node.id && isActiveTruthNode(source)) {
        matches.push({
          exploratoryNodeId: node.id,
          exploratoryRelativePath: nodeTargetRelativePath(node),
          canonicalNodeId: source.id,
          canonicalNodeType: source.type,
          matchReason: "supersedes-edge",
        });
      }
    }

    // 2. Explicit `derives-from` edge from a live canonical node.
    for (const source of graph.inboundSources(node.id, "derives-from")) {
      if (source.id !== node.id && isActiveTruthNode(source)) {
        matches.push({
          exploratoryNodeId: node.id,
          exploratoryRelativePath: nodeTargetRelativePath(node),
          canonicalNodeId: source.id,
          canonicalNodeType: source.type,
          matchReason: "derives-from-edge",
        });
      }
    }

    // 3. Explicit `wiki://<id>` promotion provenance in body or invariants.
    for (const canonical of canonicalNodes) {
      if (canonical.id !== node.id && hasPromotionProvenance(canonical, node.id)) {
        matches.push({
          exploratoryNodeId: node.id,
          exploratoryRelativePath: nodeTargetRelativePath(node),
          canonicalNodeId: canonical.id,
          canonicalNodeType: canonical.type,
          matchReason: "promotion-provenance",
        });
      }
    }

    // 4. Shared scopes + high title/body overlap (low-noise fallback when explicit links were omitted).
    if (matches.length === 0) {
      const noteTitle = extractOverlapTokens(`${node.title} ${node.id}`, 64);
      const noteBody = extractOverlapTokens(node.body, 200);
      for (const canonical of canonicalNodes) {
        if (canonical.id === node.id || !hasSharedScope(node, canonical)) {
          continue;
        }
        const targetTokens = canonicalTokens.get(canonical.id);
        if (targetTokens === undefined) {
          continue;
        }
        const titleOverlap = jaccardOverlap(noteTitle, targetTokens.title);
        const bodyOverlap = jaccardOverlap(noteBody, targetTokens.body);
        const strongTitleMatch = titleOverlap.shared >= 2 && titleOverlap.score >= 0.45;
        const combinedMatch =
          titleOverlap.shared >= 2 && titleOverlap.score >= 0.3 && bodyOverlap.score >= 0.35;
        if (strongTitleMatch || combinedMatch) {
          const score = roundScore(
            Math.max(titleOverlap.score, titleOverlap.score * 0.6 + bodyOverlap.score * 0.4),
          );
          matches.push({
            exploratoryNodeId: node.id,
            exploratoryRelativePath: nodeTargetRelativePath(node),
            canonicalNodeId: canonical.id,
            canonicalNodeType: canonical.type,
            matchReason: "scope-title-overlap",
            similarityScore: score,
          });
        }
      }
    }

    if (matches.length === 0) {
      continue;
    }

    matches.sort((left, right) => {
      const leftPriority = PROMOTED_MATCH_REASON_PRIORITY.get(left.matchReason) ?? 99;
      const rightPriority = PROMOTED_MATCH_REASON_PRIORITY.get(right.matchReason) ?? 99;
      if (leftPriority !== rightPriority) {
        return leftPriority - rightPriority;
      }
      const leftScore = left.similarityScore ?? 1;
      const rightScore = right.similarityScore ?? 1;
      if (leftScore !== rightScore) {
        return rightScore - leftScore;
      }
      return compareStrings(left.canonicalNodeId, right.canonicalNodeId);
    });

    candidates.push(matches[0]!);
  }

  candidates.sort((left, right) => compareStrings(left.exploratoryNodeId, right.exploratoryNodeId));
  return candidates;
}

/**
 * Builds a low-noise `archive-node` Context Diff proposal for a promoted exploratory note (`D003`, `D016`).
 */
export function buildPromotedNoteArchiveProposal(
  exploratoryNode: WikiNode,
  candidate: PromotedNoteCandidate,
  options?: {
    readonly producerId?: string;
    readonly modelTier?: ProposalProducerTier;
  },
): ProposalSubmission {
  const reasonDetail =
    candidate.matchReason === "scope-title-overlap" && candidate.similarityScore !== undefined
      ? `scope/title overlap (${Math.round(candidate.similarityScore * 100)}%)`
      : candidate.matchReason.replaceAll("-", " ");
  return {
    operation: "archive-node",
    targetNodeId: exploratoryNode.id,
    candidateNodeType: exploratoryNode.type,
    candidateEpistemicStatus: "archived",
    targetRelativePath: nodeTargetRelativePath(exploratoryNode),
    baseContentSha256: exploratoryNode.provenance.contentSha256,
    proposedMarkdown: nodeArchivedMarkdown(exploratoryNode),
    rationale:
      `This exploratory ${exploratoryNode.type} is already covered by canonical ${candidate.canonicalNodeType} ` +
      `\`${candidate.canonicalNodeId}\` (${reasonDetail}). Archive it so duplicate working notes do not linger.`,
    producerId: options?.producerId ?? GARDENER_PRODUCER_ID,
    modelTier: options?.modelTier ?? GARDENER_MODEL_TIER,
    scopes: exploratoryNode.scopes,
    provenanceRefs: dedupeProvenanceRefs([
      wikiProvenanceRef(exploratoryNode.id),
      wikiProvenanceRef(candidate.canonicalNodeId),
    ]),
  };
}
