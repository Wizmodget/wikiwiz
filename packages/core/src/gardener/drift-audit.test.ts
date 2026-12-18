/**
 * Pass 1 drift-audit conformance tests (`WOS-19`, `Cut 3` Speed 2).
 *
 * Every case runs offline and deterministically against the locked
 * `GARDENER_FIXTURE_SNAPSHOT` + `createFixtureExecutionAdapter` doubles from
 * `./test-support.ts`; nothing here touches Git, SQLite, the network, or `wiki/**`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { GARDENER_DRIFT_KINDS } from "../contracts/metabolism.js";
import type { GardenerDriftFinding } from "../contracts/metabolism.js";
import {
  DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD,
  createGardenerGraph,
} from "./internal.js";
import type { DriftAuditInput } from "./internal.js";
import {
  DRIFT_DISPOSITIONS,
  auditDrift,
  buildPromotedNoteArchiveProposal,
  detectPromotedExploratoryNotes,
} from "./drift-audit.js";
import {
  GARDENER_FIXTURE_CHURN_COMMIT,
  GARDENER_FIXTURE_SNAPSHOT,
  GARDENER_FIXTURE_UNRELATED_COMMIT,
  createFixtureExecutionAdapter,
  gardenerFixtureNode,
  makeGardenerCommit,
  makeGardenerNode,
  snapshotWithGardenerNodes,
} from "./test-support.js";

const FIXTURE_GRAPH = createGardenerGraph(GARDENER_FIXTURE_SNAPSHOT.nodes);

function makeInput(overrides: Partial<DriftAuditInput> = {}): DriftAuditInput {
  return {
    graph: FIXTURE_GRAPH,
    commits: [GARDENER_FIXTURE_CHURN_COMMIT],
    executionAdapter: createFixtureExecutionAdapter(),
    hypothesisChallengeThreshold: DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD,
    completedCutLinePhases: ["cut-2"],
    ...overrides,
  };
}

function findingsOfKind(
  findings: readonly GardenerDriftFinding[],
  kind: (typeof GARDENER_DRIFT_KINDS)[number],
): readonly GardenerDriftFinding[] {
  return findings.filter((finding) => finding.kind === kind);
}

function nodeIdsOfKind(
  findings: readonly GardenerDriftFinding[],
  kind: (typeof GARDENER_DRIFT_KINDS)[number],
): readonly string[] {
  return findingsOfKind(findings, kind).map((finding) => finding.nodeId);
}

/* -------------------------------------------------------------------------------------------- */
/* Dispatch table                                                                                */
/* -------------------------------------------------------------------------------------------- */

test("DRIFT_DISPOSITIONS maps every kind to its locked disposition", () => {
  assert.deepEqual(DRIFT_DISPOSITIONS, {
    "all-tracked-work-completed": "stage-proposal",
    "governed-paths-churned-on-needs-review": "quarantine-backlog",
    "broken-external-work-ref": "quarantine-backlog",
    "unaddressed-contradiction": "stage-proposal",
    "hypothesis-challenge-threshold": "stage-proposal",
    "expired-cut-line-non-goal": "stage-proposal",
  });

  for (const kind of GARDENER_DRIFT_KINDS) {
    assert.ok(
      DRIFT_DISPOSITIONS[kind] === "stage-proposal" ||
        DRIFT_DISPOSITIONS[kind] === "quarantine-backlog",
      `missing disposition for '${kind}'`,
    );
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Kind 1 — all-tracked-work-completed                                                           */
/* -------------------------------------------------------------------------------------------- */

test("all-tracked-work-completed detects completed delivery and stages a patch-node proposal", async () => {
  const result = await auditDrift(makeInput());

  const findings = findingsOfKind(result.findings, "all-tracked-work-completed");
  assert.equal(findings.length, 1);
  const finding = findings[0] as GardenerDriftFinding;
  assert.equal(finding.nodeId, "spec-gardener-delivery-ready");
  assert.equal(finding.nodeType, "spec");
  assert.equal(finding.disposition, "stage-proposal");
  assert.deepEqual([...finding.relatedWorkRefs], ["linear://WOS-19", "linear://WOS-20"]);
  assert.deepEqual(
    finding.resolvedWorkRefs.map((ref) => ref.uri),
    ["linear://WOS-19", "linear://WOS-20"],
  );
  assert.ok(finding.summary.length > 0);

  const node = gardenerFixtureNode("spec-gardener-delivery-ready");
  const proposal = result.proposals.find(
    (candidate) =>
      candidate.targetNodeId === node.id && candidate.operation === "patch-node",
  );
  assert.ok(proposal, "expected a patch-node proposal for the ready spec");
  assert.equal(proposal.targetRelativePath, node.provenance.relativePath);
  assert.equal(proposal.baseContentSha256, node.provenance.contentSha256);
  assert.equal(proposal.candidateNodeType, "spec");
  assert.equal(proposal.candidateEpistemicStatus, node.status);
  assert.match(proposal.proposedMarkdown, /^delivery: shipped$/mu);
  assert.deepEqual(proposal.scopes, node.scopes);
  assert.equal(proposal.producerId, "weekly-gardener");
  assert.equal(proposal.modelTier, "frontier");
  assert.ok(proposal.rationale.length > 0);
  assert.deepEqual(
    proposal.provenanceRefs.map((ref) => ref.uri),
    ["wiki://spec-gardener-delivery-ready", "linear://WOS-19", "linear://WOS-20"],
  );
  assert.deepEqual(
    proposal.provenanceRefs.map((ref) => ref.kind),
    ["wiki-node", "work-ref", "work-ref"],
  );
});

test("all-tracked-work-completed controls: partial, broken-ref and shipped deliveries stay unturned", async () => {
  const result = await auditDrift(makeInput());
  const ids = new Set(nodeIdsOfKind(result.findings, "all-tracked-work-completed"));

  assert.equal(ids.has("arch-gardener-delivery-partial"), false);
  assert.equal(ids.has("spec-gardener-broken-ref"), false);
  assert.equal(ids.has("spec-gardener-unresolved-ref"), false);
  assert.equal(ids.has("spec-gardener-clean"), false);
  assert.equal(ids.has("spec-gardener-contradiction"), false);

  const patchedTargets = result.proposals
    .filter((proposal) => proposal.operation === "patch-node")
    .map((proposal) => proposal.targetNodeId);
  assert.deepEqual(patchedTargets, ["spec-gardener-delivery-ready"]);
});

test("all-tracked-work-completed requires available work-ref resolution", async () => {
  const result = await auditDrift(makeInput({ executionAdapter: null }));
  assert.equal(findingsOfKind(result.findings, "all-tracked-work-completed").length, 0);
  assert.equal(
    result.proposals.some((proposal) => proposal.operation === "patch-node"),
    false,
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Kind 2 — governed-paths-churned-on-needs-review                                               */
/* -------------------------------------------------------------------------------------------- */

test("governed-paths-churned-on-needs-review quarantines a stale needs-review node", async () => {
  const result = await auditDrift(makeInput());
  const findings = findingsOfKind(result.findings, "governed-paths-churned-on-needs-review");

  assert.deepEqual(
    findings.map((finding) => finding.nodeId),
    ["decision-gardener-stale"],
  );
  const finding = findings[0] as GardenerDriftFinding;
  assert.equal(finding.nodeType, "decision");
  assert.equal(finding.disposition, "quarantine-backlog");
  assert.deepEqual([...finding.relatedWorkRefs], ["linear://WOS-19"]);
  assert.match(finding.summary, /packages\/core\/src\/gardener\/internal\.ts/u);
  assert.match(finding.summary, /stale/u);
  assert.equal(
    result.proposals.some(
      (proposal) => proposal.targetNodeId === "decision-gardener-stale",
    ),
    false,
  );
});

test("governed-paths-churned-on-needs-review control: unrelated or absent commits produce no finding", async () => {
  const noCommits = await auditDrift(makeInput({ commits: [] }));
  assert.equal(
    findingsOfKind(noCommits.findings, "governed-paths-churned-on-needs-review").length,
    0,
  );

  const unrelated = await auditDrift(makeInput({ commits: [GARDENER_FIXTURE_UNRELATED_COMMIT] }));
  assert.equal(
    findingsOfKind(unrelated.findings, "governed-paths-churned-on-needs-review").length,
    0,
  );
});

test("governed-paths-churned-on-needs-review summary names at most three changed paths", async () => {
  const commit = makeGardenerCommit({
    commitSha: "1".repeat(40),
    changedPaths: [
      "packages/core/src/gardener/a.ts",
      "packages/core/src/gardener/b.ts",
      "packages/core/src/gardener/c.ts",
      "packages/core/src/gardener/d.ts",
    ],
  });
  const result = await auditDrift(makeInput({ commits: [commit] }));
  const finding = findingsOfKind(
    result.findings,
    "governed-paths-churned-on-needs-review",
  )[0] as GardenerDriftFinding;

  assert.match(finding.summary, /packages\/core\/src\/gardener\/a\.ts/u);
  assert.match(finding.summary, /packages\/core\/src\/gardener\/c\.ts/u);
  assert.match(finding.summary, /\+1 more/u);
});

/* -------------------------------------------------------------------------------------------- */
/* Kind 3 — broken-external-work-ref                                                             */
/* -------------------------------------------------------------------------------------------- */

test("broken-external-work-ref detects unparsable and adapter-unresolved tracked-by refs", async () => {
  const result = await auditDrift(makeInput());
  const findings = findingsOfKind(result.findings, "broken-external-work-ref");

  assert.deepEqual(
    findings.map((finding) => finding.nodeId),
    ["spec-gardener-broken-ref", "spec-gardener-unresolved-ref"],
  );
  const byNode = new Map(findings.map((finding) => [finding.nodeId, finding]));

  const broken = byNode.get("spec-gardener-broken-ref");
  assert.ok(broken);
  assert.equal(broken.disposition, "quarantine-backlog");
  assert.deepEqual([...broken.relatedWorkRefs], ["linear://not-a-work-ref"]);
  assert.deepEqual([...broken.resolvedWorkRefs], []);

  const unresolved = byNode.get("spec-gardener-unresolved-ref");
  assert.ok(unresolved);
  assert.equal(unresolved.disposition, "quarantine-backlog");
  assert.deepEqual([...unresolved.relatedWorkRefs], ["linear://WOS-999"]);
  assert.deepEqual([...unresolved.resolvedWorkRefs], []);

  assert.equal(
    result.proposals.some(
      (proposal) =>
        proposal.targetNodeId === "spec-gardener-broken-ref" ||
        proposal.targetNodeId === "spec-gardener-unresolved-ref",
    ),
    false,
  );
});

test("broken-external-work-ref detects unparsable refs without an adapter but not unresolved ones", async () => {
  const result = await auditDrift(makeInput({ executionAdapter: null }));
  assert.deepEqual(nodeIdsOfKind(result.findings, "broken-external-work-ref"), [
    "spec-gardener-broken-ref",
  ]);
});

test("broken-external-work-ref tolerates malformed and hostile tracked-by links", async () => {
  const hostile = makeGardenerNode({
    id: "spec-gardener-hostile-links",
    type: "spec",
    status: "active-truth",
    delivery: "planned",
    links: {
      "tracked-by": ["", "   ", "not-a-uri", "linear://not-a-work-ref", "wizwork://wave/1"],
    },
  });
  const graph = createGardenerGraph(snapshotWithGardenerNodes([hostile]).nodes);
  const result = await auditDrift(makeInput({ graph }));

  const finding = result.findings.find(
    (candidate) =>
      candidate.kind === "broken-external-work-ref" &&
      candidate.nodeId === "spec-gardener-hostile-links",
  );
  assert.ok(finding);
  assert.deepEqual([...finding.relatedWorkRefs], [
    "linear://not-a-work-ref",
  ]);
  assert.equal(
    result.findings.some(
      (candidate) =>
        candidate.kind === "all-tracked-work-completed" &&
        candidate.nodeId === "spec-gardener-hostile-links",
    ),
    false,
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Kind 4 — unaddressed-contradiction                                                            */
/* -------------------------------------------------------------------------------------------- */

test("unaddressed-contradiction flags a node that contradicts a live target", async () => {
  const result = await auditDrift(makeInput());
  const findings = findingsOfKind(result.findings, "unaddressed-contradiction");

  assert.deepEqual(
    findings.map((finding) => finding.nodeId),
    ["spec-gardener-contradiction"],
  );
  const finding = findings[0] as GardenerDriftFinding;
  assert.equal(finding.nodeType, "spec");
  assert.equal(finding.disposition, "stage-proposal");
  assert.match(finding.summary, /decision-gardener-stale/u);

  const node = gardenerFixtureNode("spec-gardener-contradiction");
  const proposal = result.proposals.find(
    (candidate) => candidate.targetNodeId === node.id,
  );
  assert.ok(proposal);
  assert.equal(proposal.operation, "flag-needs-review");
  assert.match(proposal.proposedMarkdown, /^needs_review: true$/mu);
  assert.equal(proposal.candidateEpistemicStatus, "active-truth");
  assert.equal(proposal.baseContentSha256, node.provenance.contentSha256);
  assert.deepEqual(
    proposal.provenanceRefs.map((ref) => ref.uri),
    ["wiki://spec-gardener-contradiction"],
  );
});

test("unaddressed-contradiction controls: superseded and missing targets produce no finding", async () => {
  const result = await auditDrift(makeInput());
  const ids = new Set(nodeIdsOfKind(result.findings, "unaddressed-contradiction"));
  assert.equal(ids.has("spec-gardener-contradiction-resolved"), false);

  const dangling = makeGardenerNode({
    id: "spec-gardener-dangling-contradiction",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    links: { contradicts: ["node-that-does-not-exist"] },
  });
  const graph = createGardenerGraph(snapshotWithGardenerNodes([dangling]).nodes);
  const danglingResult = await auditDrift(makeInput({ graph }));
  assert.equal(
    danglingResult.findings.some(
      (finding) =>
        finding.kind === "unaddressed-contradiction" &&
        finding.nodeId === "spec-gardener-dangling-contradiction",
    ),
    false,
  );
});

test("unaddressed-contradiction skips the proposal when needs_review is already set", async () => {
  const flagged = makeGardenerNode({
    id: "spec-gardener-contradiction-flagged",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    needsReview: true,
    links: { contradicts: ["decision-gardener-stale"] },
  });
  const graph = createGardenerGraph(snapshotWithGardenerNodes([flagged]).nodes);
  const result = await auditDrift(makeInput({ graph }));

  const finding = result.findings.find(
    (candidate) => candidate.nodeId === "spec-gardener-contradiction-flagged",
  );
  assert.ok(finding);
  assert.equal(finding.kind, "unaddressed-contradiction");
  assert.equal(
    result.proposals.some(
      (proposal) => proposal.targetNodeId === "spec-gardener-contradiction-flagged",
    ),
    false,
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Kind 5 — hypothesis-challenge-threshold                                                       */
/* -------------------------------------------------------------------------------------------- */

test("hypothesis-challenge-threshold flags a sufficiently challenged hypothesis", async () => {
  const result = await auditDrift(makeInput());
  const findings = findingsOfKind(result.findings, "hypothesis-challenge-threshold");

  assert.deepEqual(
    findings.map((finding) => finding.nodeId),
    ["hypothesis-gardener-challenged"],
  );
  const finding = findings[0] as GardenerDriftFinding;
  assert.equal(finding.nodeType, "note");
  assert.equal(finding.disposition, "stage-proposal");
  assert.match(finding.summary, /threshold 2/u);

  const node = gardenerFixtureNode("hypothesis-gardener-challenged");
  const proposal = result.proposals.find(
    (candidate) => candidate.targetNodeId === node.id,
  );
  assert.ok(proposal);
  assert.equal(proposal.operation, "flag-needs-review");
  assert.match(proposal.proposedMarkdown, /^needs_review: true$/mu);
  assert.equal(proposal.candidateEpistemicStatus, "hypothesis");
});

test("hypothesis-challenge-threshold honors the injected threshold", async () => {
  const atThreshold = await auditDrift(makeInput({ hypothesisChallengeThreshold: 2 }));
  assert.equal(
    findingsOfKind(atThreshold.findings, "hypothesis-challenge-threshold").length,
    1,
  );

  const aboveThreshold = await auditDrift(
    makeInput({ hypothesisChallengeThreshold: 3 }),
  );
  assert.equal(
    findingsOfKind(aboveThreshold.findings, "hypothesis-challenge-threshold").length,
    0,
  );
  assert.equal(
    aboveThreshold.proposals.some(
      (proposal) => proposal.targetNodeId === "hypothesis-gardener-challenged",
    ),
    false,
  );
});

test("hypothesis-challenge-threshold skips the proposal when needs_review is already set", async () => {
  const flagged = makeGardenerNode({
    id: "hypothesis-gardener-flagged",
    type: "note",
    status: "hypothesis",
    needsReview: true,
    links: {},
  });
  const firstChallenger = makeGardenerNode({
    id: "evidence-gardener-challenge-flagged-a",
    type: "evidence",
    status: "active-truth",
    links: { challenges: ["hypothesis-gardener-flagged"] },
  });
  const secondChallenger = makeGardenerNode({
    id: "evidence-gardener-challenge-flagged-b",
    type: "evidence",
    status: "active-truth",
    links: { challenges: ["hypothesis-gardener-flagged"] },
  });
  const graph = createGardenerGraph(
    snapshotWithGardenerNodes([flagged, firstChallenger, secondChallenger]).nodes,
  );
  const result = await auditDrift(makeInput({ graph }));

  const finding = result.findings.find(
    (candidate) => candidate.nodeId === "hypothesis-gardener-flagged",
  );
  assert.ok(finding);
  assert.equal(finding.kind, "hypothesis-challenge-threshold");
  assert.equal(
    result.proposals.some(
      (proposal) => proposal.targetNodeId === "hypothesis-gardener-flagged",
    ),
    false,
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Kind 6 — expired-cut-line-non-goal                                                           */
/* -------------------------------------------------------------------------------------------- */

test("expired-cut-line-non-goal archives a non-goal on a completed cut line", async () => {
  const result = await auditDrift(makeInput());
  const findings = findingsOfKind(result.findings, "expired-cut-line-non-goal");

  assert.deepEqual(
    findings.map((finding) => finding.nodeId),
    ["non-goal-gardener-expired"],
  );
  const finding = findings[0] as GardenerDriftFinding;
  assert.equal(finding.nodeType, "non-goal");
  assert.equal(finding.disposition, "stage-proposal");
  assert.match(finding.summary, /cut-2/u);

  const node = gardenerFixtureNode("non-goal-gardener-expired");
  const proposal = result.proposals.find(
    (candidate) => candidate.targetNodeId === node.id,
  );
  assert.ok(proposal);
  assert.equal(proposal.operation, "archive-node");
  assert.equal(proposal.candidateNodeType, "non-goal");
  assert.equal(proposal.candidateEpistemicStatus, "archived");
  assert.equal(proposal.baseContentSha256, node.provenance.contentSha256);
  assert.match(proposal.proposedMarkdown, /^status: archived$/mu);
});

test("expired-cut-line-non-goal control: unfinished cut lines and empty phase lists are ignored", async () => {
  const result = await auditDrift(makeInput());
  assert.equal(
    nodeIdsOfKind(result.findings, "expired-cut-line-non-goal").includes(
      "non-goal-gardener-active",
    ),
    false,
  );

  const noCompletedPhases = await auditDrift(
    makeInput({ completedCutLinePhases: [] }),
  );
  assert.equal(
    findingsOfKind(noCompletedPhases.findings, "expired-cut-line-non-goal").length,
    0,
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Ordering, completeness, purity                                                               */
/* -------------------------------------------------------------------------------------------- */

test("fixture snapshot exercises every locked drift kind exactly once per node", async () => {
  const result = await auditDrift(makeInput());
  assert.deepEqual(
    [...new Set(result.findings.map((finding) => finding.kind))],
    [...GARDENER_DRIFT_KINDS],
  );
  assert.equal(result.findings.length, 7);
  assert.equal(result.proposals.length, 4);
});

test("findings and proposals are deterministically ordered by kind then nodeId", async () => {
  const first = await auditDrift(makeInput());
  const second = await auditDrift(makeInput());
  assert.deepEqual(first, second);

  const kindOrder = new Map(
    GARDENER_DRIFT_KINDS.map((kind, index) => [kind, index] as const),
  );
  for (let index = 1; index < first.findings.length; index += 1) {
    const previous = first.findings[index - 1] as GardenerDriftFinding;
    const current = first.findings[index] as GardenerDriftFinding;
    const previousOrder = kindOrder.get(previous.kind) ?? -1;
    const currentOrder = kindOrder.get(current.kind) ?? -1;
    assert.ok(
      previousOrder < currentOrder ||
        (previousOrder === currentOrder && previous.nodeId < current.nodeId),
      `finding ordering violated at index ${index}: ${previous.kind}/${previous.nodeId} -> ${current.kind}/${current.nodeId}`,
    );
  }

  assert.deepEqual(
    first.proposals.map((proposal) => proposal.targetNodeId),
    [
      "spec-gardener-delivery-ready",
      "spec-gardener-contradiction",
      "hypothesis-gardener-challenged",
      "non-goal-gardener-expired",
    ],
  );
});

test("quarantine findings never stage proposals", async () => {
  const result = await auditDrift(makeInput());
  const quarantined = result.findings.filter(
    (finding) => finding.disposition === "quarantine-backlog",
  );
  assert.equal(quarantined.length > 0, true);
  for (const finding of quarantined) {
    assert.equal(
      result.proposals.some((proposal) => proposal.targetNodeId === finding.nodeId),
      false,
      `quarantined finding for '${finding.nodeId}' must not stage a proposal`,
    );
  }
});

test("auditDrift never mutates the fixture vault nodes", async () => {
  const node = gardenerFixtureNode("spec-gardener-delivery-ready");
  const rawBefore = node.rawMarkdown;
  assert.match(rawBefore, /^delivery: planned$/mu);

  const result = await auditDrift(makeInput());
  assert.equal(node.rawMarkdown, rawBefore);
  assert.equal(result.findings.length > 0, true);
  assert.match(node.rawMarkdown, /^delivery: planned$/mu);
});

test("auditDrift throws a deterministic AbortError when the signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    auditDrift(makeInput({ signal: controller.signal })),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "AbortError");
      return true;
    },
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Proposal invariants                                                                          */
/* -------------------------------------------------------------------------------------------- */

test("every staged proposal carries gardener identity, rationale, CAS base and scopes", async () => {
  const result = await auditDrift(makeInput());
  assert.equal(result.proposals.length, 4);

  for (const proposal of result.proposals) {
    const node = gardenerFixtureNode(proposal.targetNodeId);
    assert.equal(proposal.producerId, "weekly-gardener");
    assert.equal(proposal.modelTier, "frontier");
    assert.ok(proposal.rationale.trim().length > 0);
    assert.equal(proposal.baseContentSha256, node.provenance.contentSha256);
    assert.equal(proposal.targetRelativePath, node.provenance.relativePath);
    assert.equal(proposal.candidateNodeType, node.type);
    assert.deepEqual(proposal.scopes, node.scopes);
    assert.ok(proposal.provenanceRefs.length > 0);
    const uris = proposal.provenanceRefs.map((ref) => ref.uri);
    assert.equal(new Set(uris).size, uris.length, "provenance refs must be deduplicated");
  }
});

test("delivery patch proposals and finding order agree", async () => {
  const result = await auditDrift(makeInput());
  const proposalOrder = result.proposals.map((proposal) => proposal.targetNodeId);
  const findingOrder = result.findings
    .filter((finding) => finding.disposition === "stage-proposal")
    .map((finding) => finding.nodeId);
  assert.deepEqual(proposalOrder, findingOrder);
});

/* -------------------------------------------------------------------------------------------- */
/* Promoted / subsumed exploratory note detection (`D016`, `WOS-114`)                            */
/* -------------------------------------------------------------------------------------------- */

test("detectPromotedExploratoryNotes matches supersedes, derives-from, promotion-provenance, and scope-title overlap", () => {
  const noteSupersedes = makeGardenerNode({
    id: "note-cache-key-idea",
    type: "note",
    status: "exploratory",
    title: "Cache key note",
    scopes: ["domain:compiler"],
    body: "Initial note about cache keys.",
  });
  const decisionSupersedes = makeGardenerNode({
    id: "D099-cache-key",
    type: "decision",
    status: "ratified-decision",
    title: "Ratified cache key decision",
    scopes: ["domain:compiler"],
    links: { supersedes: ["note-cache-key-idea"] },
  });

  const noteDerives = makeGardenerNode({
    id: "evidence-latency-run",
    type: "evidence",
    status: "exploratory",
    title: "Latency benchmark evidence",
    scopes: ["domain:perf"],
    body: "Measured 12ms latency.",
  });
  const specDerives = makeGardenerNode({
    id: "spec-latency-budget",
    type: "spec",
    status: "active-truth",
    title: "Latency budget spec",
    scopes: ["domain:perf"],
    links: { "derives-from": ["evidence-latency-run"] },
  });

  const noteProvenance = makeGardenerNode({
    id: "note-offline-fallback-plan",
    type: "note",
    status: "exploratory",
    title: "Offline fallback rough sketch",
    scopes: ["domain:metabolism"],
    body: "Draft sketch for offline fallback.",
  });
  const specProvenance = makeGardenerNode({
    id: "spec-offline-metabolism",
    type: "spec",
    status: "active-truth",
    title: "Offline metabolism contract",
    scopes: ["domain:metabolism"],
    body: "Promoted from wiki://note-offline-fallback-plan after human review.",
  });

  const noteOverlap = makeGardenerNode({
    id: "note-sweeper-promoted-cleanup",
    type: "note",
    status: "exploratory",
    title: "Sweeper promoted cleanup rules",
    scopes: ["domain:automation-metabolism"],
    body: "Sweeper should detect promoted exploratory notes and stage archive proposals.",
  });
  const specOverlap = makeGardenerNode({
    id: "spec-sweeper-promoted-cleanup",
    type: "spec",
    status: "active-truth",
    title: "Sweeper promoted cleanup rules",
    scopes: ["domain:automation-metabolism"],
    body: "Sweeper detects promoted exploratory notes and stages archive proposals cleanly.",
  });

  const unrelatedNote = makeGardenerNode({
    id: "note-unrelated-brainstorm",
    type: "note",
    status: "exploratory",
    title: "Color palette exploration",
    scopes: ["domain:design"],
    body: "Exploring neutral slate palettes.",
  });

  const inheritedNote = makeGardenerNode({
    id: "note-inherited-superseded",
    type: "note",
    status: "exploratory",
    title: "Inherited note",
    scopes: ["domain:compiler"],
    inherited: true,
  });
  const decisionSupersedesInherited = makeGardenerNode({
    id: "D100-inherited",
    type: "decision",
    status: "ratified-decision",
    title: "Decision superseding inherited note",
    scopes: ["domain:compiler"],
    links: { supersedes: ["note-inherited-superseded"] },
  });

  const candidates = detectPromotedExploratoryNotes([
    noteSupersedes,
    decisionSupersedes,
    noteDerives,
    specDerives,
    noteProvenance,
    specProvenance,
    noteOverlap,
    specOverlap,
    unrelatedNote,
    inheritedNote,
    decisionSupersedesInherited,
  ]);

  assert.deepEqual(
    candidates.map((c) => ({
      exploratoryNodeId: c.exploratoryNodeId,
      canonicalNodeId: c.canonicalNodeId,
      matchReason: c.matchReason,
    })),
    [
      {
        exploratoryNodeId: "evidence-latency-run",
        canonicalNodeId: "spec-latency-budget",
        matchReason: "derives-from-edge",
      },
      {
        exploratoryNodeId: "note-cache-key-idea",
        canonicalNodeId: "D099-cache-key",
        matchReason: "supersedes-edge",
      },
      {
        exploratoryNodeId: "note-offline-fallback-plan",
        canonicalNodeId: "spec-offline-metabolism",
        matchReason: "promotion-provenance",
      },
      {
        exploratoryNodeId: "note-sweeper-promoted-cleanup",
        canonicalNodeId: "spec-sweeper-promoted-cleanup",
        matchReason: "scope-title-overlap",
      },
    ],
  );

  const overlapCandidate = candidates.find(
    (c) => c.exploratoryNodeId === "note-sweeper-promoted-cleanup",
  )!;
  assert.ok(
    typeof overlapCandidate.similarityScore === "number" && overlapCandidate.similarityScore >= 0.45,
  );

  const archiveProposal = buildPromotedNoteArchiveProposal(noteOverlap, overlapCandidate, {
    producerId: "daily-harvester",
    modelTier: "economy",
  });
  assert.equal(archiveProposal.operation, "archive-node");
  assert.equal(archiveProposal.targetNodeId, "note-sweeper-promoted-cleanup");
  assert.equal(archiveProposal.candidateEpistemicStatus, "archived");
  assert.match(archiveProposal.proposedMarkdown, /^status: archived$/mu);
  assert.equal(archiveProposal.producerId, "daily-harvester");
  assert.equal(archiveProposal.modelTier, "economy");
  assert.deepEqual(
    archiveProposal.provenanceRefs.map((r) => r.uri),
    ["wiki://note-sweeper-promoted-cleanup", "wiki://spec-sweeper-promoted-cleanup"],
  );
});
