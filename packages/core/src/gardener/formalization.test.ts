/**
 * Pass 2 suite — progressive formalization & Context-Miss clustering (`WOS-19`, `Cut 3` Speed 2).
 *
 * Every case runs offline against the shared deterministic gardener fixtures: no
 * `context.compile` call is really made, no `wiki/` file is written, and no SQLite sidecar is
 * opened. The cluster threshold is always injected explicitly, exactly like the orchestrator
 * injects `DEFAULT_FORMALIZATION_CLUSTER_THRESHOLD`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { ScopeSelector } from "../contracts/ontology.js";
import type { ContextMissRecord } from "../contracts/proposals.js";
import {
  GARDENER_MODEL_TIER,
  GARDENER_PRODUCER_ID,
  createGardenerGraph,
  stableNodeId,
  type FormalizationResult,
  type GardenerGraph,
} from "./internal.js";
import {
  FORMALIZATION_SAMPLE_QUERY_LIMIT,
  clusterFormalization,
  clusterKeyForSelector,
} from "./formalization.js";
import {
  GARDENER_FIXTURE_SNAPSHOT,
  makeContextMiss,
  makeGardenerNode,
  snapshotWithGardenerNodes,
} from "./test-support.js";

/** Fixture vault graph; its only `exploratory` notes are `note-gardener-exploratory-a/b`. */
const FIXTURE_GRAPH: GardenerGraph = createGardenerGraph(GARDENER_FIXTURE_SNAPSHOT.nodes);

const EMPTY_GRAPH: GardenerGraph = createGardenerGraph([]);

/** Selector of the two shared `exploratory` fixture notes (`domain:gardener-formalization`). */
const FIXTURE_EXPLORATORY_SELECTOR = "domain:gardener-formalization" as const;

function miss(
  missId: string,
  requestedScopes: readonly string[],
  queryText?: string,
): ContextMissRecord {
  return makeContextMiss({
    missId,
    requestedScopes,
    ...(queryText === undefined ? {} : { queryText }),
  });
}

function runFormalization(
  options: {
    readonly misses?: readonly ContextMissRecord[];
    readonly threshold?: number;
    readonly graph?: GardenerGraph;
    readonly signal?: AbortSignal;
  } = {},
): FormalizationResult {
  return clusterFormalization({
    // Default to the inert graph so each case isolates the signals it injects; the shared
    // fixture vault (which already contains two `exploratory` notes) is passed explicitly.
    graph: options.graph ?? EMPTY_GRAPH,
    unresolvedMisses: options.misses ?? [],
    clusterThreshold: options.threshold ?? 2,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}

/* -------------------------------------------------------------------------------------------- */
/* Threshold boundary                                                                            */
/* -------------------------------------------------------------------------------------------- */

test("threshold boundary: one signal does not cluster, two shared signals do", () => {
  const single = runFormalization({
    misses: [miss("miss-lonely", ["domain:gardener-uncovered"])],
  });
  assert.deepEqual(single, { clusters: [], proposals: [] });

  const pair = runFormalization({
    misses: [
      miss("miss-b", ["domain:gardener-uncovered"]),
      miss("miss-a", ["domain:gardener-uncovered"]),
    ],
  });
  assert.equal(pair.clusters.length, 1);
  assert.deepEqual(pair.clusters[0], {
    clusterKey: "domain:gardener-uncovered",
    scopes: ["domain:gardener-uncovered"],
    missIds: ["miss-a", "miss-b"],
    exploratoryNodeIds: [],
    sampleQueries: [],
    totalSignalCount: 2,
  });
});

test("clusterThreshold below one is clamped instead of clustering on zero evidence", () => {
  const oneSignalMisses = [miss("miss-clamped", ["domain:gardener-clamped"])];
  for (const threshold of [0, -5]) {
    const result = runFormalization({ threshold, misses: oneSignalMisses });
    assert.equal(result.clusters.length, 1, `threshold ${threshold} clamps to 1`);
    assert.equal(result.clusters[0].totalSignalCount, 1);
  }

  // Clamping to 1 still never invents a cluster with no signals at all.
  assert.deepEqual(runFormalization({ threshold: 0, misses: [], graph: EMPTY_GRAPH }), {
    clusters: [],
    proposals: [],
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Candidate type selection                                                                      */
/* -------------------------------------------------------------------------------------------- */

test("a miss-only cluster stages a playbook candidate", () => {
  const result = runFormalization({
    misses: [
      miss("miss-playbook-a", ["path:packages/core/src/gardener/**"]),
      miss("miss-playbook-b", ["path:packages/core/src/gardener/**"]),
    ],
  });

  assert.equal(result.clusters.length, 1);
  assert.equal(result.clusters[0].exploratoryNodeIds.length, 0);
  assert.equal(result.proposals.length, 1);

  const proposal = result.proposals[0];
  assert.equal(proposal.operation, "create-node");
  assert.equal(proposal.candidateNodeType, "playbook");
  assert.equal(proposal.candidateEpistemicStatus, "exploratory");
  assert.equal(proposal.producerId, GARDENER_PRODUCER_ID);
  assert.equal(proposal.modelTier, GARDENER_MODEL_TIER);
  assert.deepEqual(proposal.scopes, ["path:packages/core/src/gardener/**"]);
  assert.deepEqual(proposal.provenanceRefs, []);
  assert.ok(proposal.proposedMarkdown.includes("# Playbook:"));
});

test("an exploratory-note-assisted cluster stages a landmine candidate", () => {
  const result = runFormalization({
    graph: FIXTURE_GRAPH,
    misses: [
      miss("miss-formalization-a", [FIXTURE_EXPLORATORY_SELECTOR]),
      miss("miss-formalization-b", [FIXTURE_EXPLORATORY_SELECTOR]),
    ],
  });

  assert.equal(result.clusters.length, 1);
  const cluster = result.clusters[0];
  assert.deepEqual(cluster.exploratoryNodeIds, [
    "note-gardener-exploratory-a",
    "note-gardener-exploratory-b",
  ]);
  assert.equal(cluster.totalSignalCount, 4, "2 misses + 2 exploratory notes");

  assert.equal(result.proposals.length, 1);
  const proposal = result.proposals[0];
  assert.equal(proposal.candidateNodeType, "landmine");
  assert.ok(proposal.proposedMarkdown.includes("# Landmine:"));
});

test("exploratory notes alone are enough signal to cluster", () => {
  const result = runFormalization({ graph: FIXTURE_GRAPH, misses: [] });
  assert.deepEqual(result.clusters, [
    {
      clusterKey: FIXTURE_EXPLORATORY_SELECTOR,
      scopes: [FIXTURE_EXPLORATORY_SELECTOR],
      missIds: [],
      exploratoryNodeIds: ["note-gardener-exploratory-a", "note-gardener-exploratory-b"],
      sampleQueries: [],
      totalSignalCount: 2,
    },
  ]);
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].candidateNodeType, "landmine");
});

/* -------------------------------------------------------------------------------------------- */
/* Multi-scope signals & de-duplication                                                          */
/* -------------------------------------------------------------------------------------------- */

test("a multi-scope miss joins every matching cluster without duplicating ids", () => {
  const result = runFormalization({
    misses: [
      miss("miss-shared", [
        "domain:gardener-cluster-alpha",
        "path:packages/core/src/gardener/**",
      ]),
      // Duplicate + whitespace-padded selector normalizes to one canonical cluster key.
      miss("miss-alpha", ["domain:gardener-cluster-alpha", " domain:gardener-cluster-alpha "]),
      // Duplicate record: the same missId must still appear once per cluster.
      miss("miss-alpha", ["domain:gardener-cluster-alpha"]),
      miss("miss-path", ["path:packages/core/src/gardener/**"]),
    ],
  });

  assert.deepEqual(
    result.clusters.map((cluster) => cluster.clusterKey),
    ["domain:gardener-cluster-alpha", "path:packages/core/src/gardener/**"],
  );
  assert.deepEqual(result.clusters[0].missIds, ["miss-alpha", "miss-shared"]);
  assert.deepEqual(result.clusters[1].missIds, ["miss-path", "miss-shared"]);
  assert.equal(result.clusters[0].totalSignalCount, 2);
  assert.equal(result.clusters[1].totalSignalCount, 2);
});

/* -------------------------------------------------------------------------------------------- */
/* Sample queries                                                                                */
/* -------------------------------------------------------------------------------------------- */

test("sample queries are deduplicated, sorted, and capped", () => {
  const selector = "domain:gardener-sample-queries";
  const result = runFormalization({
    misses: [
      miss("miss-q1", [selector], "zeta query"),
      miss("miss-q2", [selector], "alpha query"),
      miss("miss-q3", [selector], "alpha query"),
      miss("miss-q4", [selector], "   "),
      miss("miss-q5", [selector], "mu"),
      miss("miss-q6", [selector], "beta"),
    ],
  });

  assert.equal(result.clusters.length, 1);
  assert.deepEqual(result.clusters[0].sampleQueries, ["alpha query", "beta", "mu"]);
  assert.equal(result.clusters[0].sampleQueries.length, FORMALIZATION_SAMPLE_QUERY_LIMIT);
});

/* -------------------------------------------------------------------------------------------- */
/* Determinism & canonical keys                                                                  */
/* -------------------------------------------------------------------------------------------- */

test("cluster keys canonicalize (clusterKeyForSelector) and reject unparsable selectors", () => {
  assert.equal(
    clusterKeyForSelector("  domain:gardener-formalization "),
    FIXTURE_EXPLORATORY_SELECTOR,
  );
  assert.equal(
    clusterKeyForSelector("path:packages/core/src/gardener/**"),
    "path:packages/core/src/gardener/**",
  );
  for (const unparsable of ["nope", "unknown:thing", "path:", "   ", "path:   "]) {
    assert.equal(clusterKeyForSelector(unparsable), null, unparsable);
  }
});

test("two identical runs produce deep-equal, selector-sorted output", () => {
  const misses = [
    miss(
      "miss-det-1",
      ["path:packages/core/src/gardener/**", "domain:gardener-determinism"],
      "how do passes compose?",
    ),
    miss("miss-det-2", ["domain:gardener-determinism"], "what is totalSignalCount"),
    miss("miss-det-3", ["path:packages/core/src/gardener/**"], "which scopes cluster"),
  ];

  const first = runFormalization({ graph: FIXTURE_GRAPH, misses });
  const second = runFormalization({ graph: FIXTURE_GRAPH, misses });

  assert.deepEqual(second, first, "identical input yields identical output");
  assert.deepEqual(
    first.clusters.map((cluster) => cluster.clusterKey),
    [
      "domain:gardener-determinism",
      FIXTURE_EXPLORATORY_SELECTOR,
      "path:packages/core/src/gardener/**",
    ],
    "clusters sorted by code-unit clusterKey order",
  );
  assert.deepEqual(
    first.proposals.map((proposal) => proposal.targetNodeId),
    first.clusters.map((cluster) =>
      proposalTargetIdFor(cluster.clusterKey, cluster.exploratoryNodeIds),
    ),
    "one proposal per cluster, in cluster order",
  );
});

/** Mirrors the pass's target-id rule so the assertion stays explicit about stable ids. */
function proposalTargetIdFor(clusterKey: string, exploratoryNodeIds: readonly string[]): string {
  return stableNodeId(exploratoryNodeIds.length > 0 ? "landmine" : "playbook", clusterKey);
}

/* -------------------------------------------------------------------------------------------- */
/* Proposal citations, paths, and idempotency                                                    */
/* -------------------------------------------------------------------------------------------- */

test("proposals cite context-miss ids in the patch and wiki:// refs for exploratory notes", () => {
  const result = runFormalization({
    graph: FIXTURE_GRAPH,
    misses: [
      miss("miss-cite-a", [FIXTURE_EXPLORATORY_SELECTOR]),
      miss("miss-cite-b", [FIXTURE_EXPLORATORY_SELECTOR]),
    ],
  });

  assert.equal(result.proposals.length, 1);
  const proposal = result.proposals[0];

  assert.deepEqual(proposal.structuredPatch, {
    clusterKey: FIXTURE_EXPLORATORY_SELECTOR,
    contextMissIds: ["miss-cite-a", "miss-cite-b"],
    exploratoryNodeIds: ["note-gardener-exploratory-a", "note-gardener-exploratory-b"],
  });
  assert.deepEqual(proposal.provenanceRefs, [
    { uri: "wiki://note-gardener-exploratory-a", kind: "wiki-node" },
    { uri: "wiki://note-gardener-exploratory-b", kind: "wiki-node" },
  ]);
  assert.ok(proposal.proposedMarkdown.includes("- `miss-cite-a`"));
  assert.ok(proposal.proposedMarkdown.includes("- `note-gardener-exploratory-a`"));
  assert.ok(proposal.rationale.includes("totalSignalCount=4"), "rationale names totalSignalCount");
  assert.ok(proposal.rationale.includes(JSON.stringify(FIXTURE_EXPLORATORY_SELECTOR)));
});

test("target node id and relative path match the candidate type", () => {
  const playbookKey = "domain:gardener-playbook-target";
  const playbookResult = runFormalization({
    misses: [miss("miss-pb-a", [playbookKey]), miss("miss-pb-b", [playbookKey])],
  });
  const playbookProposal = playbookResult.proposals[0];
  const expectedPlaybookId = stableNodeId("playbook", playbookKey);
  assert.equal(playbookProposal.targetNodeId, expectedPlaybookId);
  assert.equal(playbookProposal.targetRelativePath, `wiki/playbooks/${expectedPlaybookId}.md`);
  assert.equal(playbookProposal.candidateNodeType, "playbook");

  const landmineResult = runFormalization({
    graph: FIXTURE_GRAPH,
    misses: [
      miss("miss-lm-a", [FIXTURE_EXPLORATORY_SELECTOR]),
      miss("miss-lm-b", [FIXTURE_EXPLORATORY_SELECTOR]),
    ],
  });
  const landmineProposal = landmineResult.proposals[0];
  const expectedLandmineId = stableNodeId("landmine", FIXTURE_EXPLORATORY_SELECTOR);
  assert.equal(landmineProposal.targetNodeId, expectedLandmineId);
  assert.equal(landmineProposal.targetRelativePath, `wiki/landmines/${expectedLandmineId}.md`);
  assert.equal(landmineProposal.candidateNodeType, "landmine");
});

test("an already-existing target node id keeps the cluster but skips the proposal", () => {
  const clusterKey = "domain:gardener-ratified-target";
  const targetNodeId = stableNodeId("playbook", clusterKey);
  const ratifiedPlaybook = makeGardenerNode({
    id: targetNodeId,
    type: "playbook",
    status: "active-truth",
    scopes: [clusterKey],
    title: "Playbook: Already Ratified Context Gap",
  });
  // A graph containing only the ratified playbook keeps the fixture notes out of the tally.
  const graph = createGardenerGraph([ratifiedPlaybook]);

  const result = runFormalization({
    graph,
    misses: [miss("miss-ratified-a", [clusterKey]), miss("miss-ratified-b", [clusterKey])],
  });

  assert.equal(result.clusters.length, 1, "the cluster is still reported");
  assert.equal(result.clusters[0].clusterKey, clusterKey);
  assert.equal(result.clusters[0].totalSignalCount, 2);
  assert.deepEqual(result.proposals, [], "idempotent once the node exists");
});

/* -------------------------------------------------------------------------------------------- */
/* Markdown document shape                                                                       */
/* -------------------------------------------------------------------------------------------- */

test("proposed markdown is a complete, deterministic exploratory node document", () => {
  const clusterKey = "domain:gardener-markdown";
  const build = () =>
    runFormalization({
      misses: [
        miss("miss-md-a", [clusterKey], "how do the passes compose?"),
        miss("miss-md-b", [clusterKey]),
      ],
    });

  const result = build();
  const proposal = result.proposals[0];
  const markdown = proposal.proposedMarkdown;

  assert.ok(markdown.startsWith("---\n"), "frontmatter opens the document");
  assert.ok(markdown.includes(`id: ${proposal.targetNodeId}\n`));
  assert.ok(markdown.includes(`type: ${proposal.candidateNodeType}\n`));
  assert.ok(markdown.includes("status: exploratory\n"));
  assert.ok(
    markdown.includes(`owners: [${GARDENER_PRODUCER_ID}]\n`),
    "producer owns the candidate",
  );
  assert.ok(markdown.includes("scopes:\n"));
  assert.ok(markdown.includes(`  - ${JSON.stringify(clusterKey)}\n`), "selector is YAML-quoted");
  assert.match(markdown, /\n---\n\n# /u, "frontmatter closes before the title heading");
  assert.ok(markdown.includes("- `miss-md-a`"));
  assert.ok(markdown.includes('- "how do the passes compose?"'));
  assert.ok(markdown.endsWith("\n"));

  assert.deepEqual(build(), result, "markdown generation is deterministic");
});

/* -------------------------------------------------------------------------------------------- */
/* Defensive inputs                                                                              */
/* -------------------------------------------------------------------------------------------- */

test("unparsable scopes are ignored wherever they appear", () => {
  const invalidOnly = runFormalization({
    misses: [
      miss("miss-invalid-a", ["not-a-selector", "unknown:thing", "path:", "   "]),
      miss("miss-invalid-b", ["not-a-selector"]),
    ],
  });
  assert.deepEqual(invalidOnly, { clusters: [], proposals: [] });

  const mixed = runFormalization({
    misses: [
      miss("miss-mixed-a", ["domain:gardener-mixed", "nope"]),
      miss("miss-mixed-b", ["domain:gardener-mixed"]),
    ],
  });
  assert.deepEqual(
    mixed.clusters.map((cluster) => cluster.clusterKey),
    ["domain:gardener-mixed"],
  );

  // A corrupted fixture node scope (only reachable through a hostile snapshot) is dropped too.
  const corruptedNode = makeGardenerNode({
    id: "note-gardener-corrupted-scope",
    type: "note",
    status: "exploratory",
    // Simulates a malformed value that bypassed the vault parser.
    scopes: ["not-a-selector" as unknown as ScopeSelector],
    title: "Corrupted Scope Note",
  });
  const corruptedGraph = createGardenerGraph(
    snapshotWithGardenerNodes([corruptedNode]).nodes,
  );
  const corrupted = runFormalization({ graph: corruptedGraph, misses: [] });
  assert.deepEqual(
    corrupted.clusters.map((cluster) => cluster.clusterKey),
    [FIXTURE_EXPLORATORY_SELECTOR],
  );
  assert.ok(!corrupted.clusters[0].exploratoryNodeIds.includes(corruptedNode.id));
});

test("empty input yields an empty result without throwing", () => {
  assert.deepEqual(runFormalization({ graph: EMPTY_GRAPH, misses: [] }), {
    clusters: [],
    proposals: [],
  });
});

test("an aborted signal throws before any clustering work", () => {
  const controller = new AbortController();
  controller.abort();
  assert.throws(
    () =>
      runFormalization({
        signal: controller.signal,
        misses: [miss("miss-abort", ["domain:gardener-aborted"])],
      }),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
});

test("clustering is pure and never mutates the injected graph nodes", () => {
  const before = structuredClone(GARDENER_FIXTURE_SNAPSHOT.nodes);
  runFormalization({
    graph: FIXTURE_GRAPH,
    misses: [
      miss("miss-pure-a", [FIXTURE_EXPLORATORY_SELECTOR]),
      miss("miss-pure-b", ["path:packages/core/src/gardener/**"]),
    ],
  });
  assert.deepEqual(GARDENER_FIXTURE_SNAPSHOT.nodes, before);
});

test("archived, superseded, and already-promoted exploratory notes never distort clusterFormalization counts", () => {
  const scope: ScopeSelector = "domain:gardener-retired-filter";
  const liveNote = makeGardenerNode({
    id: "note-still-live",
    type: "note",
    status: "exploratory",
    title: "Unpromoted active note",
    scopes: [scope],
  });
  const archivedNote = makeGardenerNode({
    id: "note-already-archived",
    type: "note",
    status: "archived",
    title: "Archived note",
    scopes: [scope],
  });
  const supersededStatusNote = makeGardenerNode({
    id: "note-status-superseded",
    type: "note",
    status: "superseded",
    title: "Superseded status note",
    scopes: [scope],
  });
  const supersededByEdgeNote = makeGardenerNode({
    id: "note-superseded-by-canonical",
    type: "note",
    status: "exploratory",
    title: "Superseded by canonical edge",
    scopes: [scope],
  });
  const promotedByDerivesNote = makeGardenerNode({
    id: "note-promoted-by-derives",
    type: "note",
    status: "exploratory",
    title: "Promoted by derives-from edge",
    scopes: [scope],
  });
  const canonicalDoc = makeGardenerNode({
    id: "spec-canonical-absorber",
    type: "spec",
    status: "active-truth",
    title: "Canonical absorber",
    scopes: [scope],
    links: {
      supersedes: ["note-superseded-by-canonical"],
      "derives-from": ["note-promoted-by-derives"],
    },
  });

  const graph = createGardenerGraph([
    liveNote,
    archivedNote,
    supersededStatusNote,
    supersededByEdgeNote,
    promotedByDerivesNote,
    canonicalDoc,
  ]);

  // Only `note-still-live` qualifies (1 signal < threshold 2), so no cluster is emitted.
  const atThresholdTwo = runFormalization({ graph, misses: [], threshold: 2 });
  assert.deepEqual(atThresholdTwo, { clusters: [], proposals: [] });

  // At threshold 1, only `note-still-live` appears in `exploratoryNodeIds`.
  const atThresholdOne = runFormalization({ graph, misses: [], threshold: 1 });
  assert.equal(atThresholdOne.clusters.length, 1);
  assert.deepEqual(atThresholdOne.clusters[0].exploratoryNodeIds, ["note-still-live"]);
  assert.equal(atThresholdOne.clusters[0].totalSignalCount, 1);
});
