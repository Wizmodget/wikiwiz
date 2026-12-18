/**
 * Golden + adversarial coverage for the pure `verifyGraph` verifier (`WOS-9`).
 *
 * The clean baseline is `CUT1_FIXTURE_SNAPSHOT` (locked by `WOS-2`): every fixture
 * link resolves, so the report must be `ok: true` with zero diagnostics. Each test
 * below mutates a deep clone of those fixtures to exercise exactly one graph-level
 * diagnostic code at a time, keeping the code totals deterministic.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  CUT1_FIXTURE_COMMIT_SHA,
  CUT1_FIXTURE_NODES,
  CUT1_FIXTURE_SNAPSHOT,
} from "../contracts/index.js";
import type {
  GraphVerificationReport,
  NodeDiagnostic,
  NodeDiagnosticCode,
  NodeInvariants,
  NodeLinks,
  VaultSnapshot,
  WikiNode,
} from "../contracts/index.js";
import { verifyGraph } from "./verify-graph.js";

type MutableNode = { -readonly [K in keyof WikiNode]: WikiNode[K] };

function mutableNodes(): MutableNode[] {
  return structuredClone(CUT1_FIXTURE_NODES) as unknown as MutableNode[];
}

function findNode(nodes: readonly WikiNode[], id: string): MutableNode {
  const node = nodes.find((candidate) => candidate.id === id);
  assert.ok(node, `fixture node "${id}" must exist`);
  return node as MutableNode;
}

/** Replaces one node by ID without mutating the locked fixture objects. */
function patchNode(
  nodes: readonly WikiNode[],
  id: string,
  patch: Partial<MutableNode>,
): WikiNode[] {
  return nodes.map((node) => (node.id === id ? ({ ...node, ...patch } as WikiNode) : node));
}

function snapshotOf(
  nodes: readonly WikiNode[],
  diagnostics: readonly NodeDiagnostic[] = [],
): VaultSnapshot {
  return { ...CUT1_FIXTURE_SNAPSHOT, nodes, diagnostics };
}

function codeCount(report: GraphVerificationReport, code: NodeDiagnosticCode): number {
  return report.diagnostics.filter((diagnostic) => diagnostic.code === code).length;
}

function only(report: GraphVerificationReport, code: NodeDiagnosticCode): NodeDiagnostic {
  const matches = report.diagnostics.filter((diagnostic) => diagnostic.code === code);
  assert.equal(matches.length, 1, `expected exactly one ${code}, saw ${report.diagnostics.map((d) => d.code).join(", ") || "<none>"}`);
  const match = matches[0];
  assert.ok(match);
  return match;
}

test("CUT1_FIXTURE_SNAPSHOT is a clean, fully-resolvable graph", () => {
  const report = verifyGraph(CUT1_FIXTURE_SNAPSHOT);

  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.ok, true);
  assert.equal(report.workspaceId, "explore-fixture");
  assert.equal(report.sourceRef, "refs/heads/main");
  assert.equal(report.commitSha, CUT1_FIXTURE_COMMIT_SHA);
  assert.equal(report.nodeCount, 10);
  assert.equal(report.inheritedNodeCount, 1);
  // D116: 3 edges, landmine: 1, ng: 1, spec-ad-rendering: 2, spec-feed-core: 1
  assert.equal(report.typedEdgeCount, 8);
  assert.equal(report.wikilinkCount, 1);
  assert.ok(report.durationMs >= 0);
});

test("verifyGraph is deterministic apart from measured duration", () => {
  const first = verifyGraph(CUT1_FIXTURE_SNAPSHOT);
  const second = verifyGraph(CUT1_FIXTURE_SNAPSHOT);
  assert.deepEqual({ ...first, durationMs: 0 }, { ...second, durationMs: 0 });
});

test("DUPLICATE_NODE_ID: a repeated id is an error even for an otherwise clean node", () => {
  const nodes = mutableNodes();
  const duplicate = structuredClone(findNode(nodes, "D116-ad-block-sizing"));
  nodes.push(duplicate);

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, false);
  assert.equal(report.nodeCount, 11);
  assert.equal(codeCount(report, "DUPLICATE_NODE_ID"), 1);
  assert.equal(report.diagnostics.length, 1);
});

test("FILENAME_ID_MISMATCH: frontmatter id must match the .md filename", () => {
  const nodes = mutableNodes();
  const renamed = findNode(nodes, "D116-ad-block-sizing");
  renamed.id = "renamed-ad-sizing";

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(only(report, "FILENAME_ID_MISMATCH").nodeId, "renamed-ad-sizing");
  assert.equal(report.ok, false);
});

test("FILENAME_ID_MISMATCH: non-.md provenance paths are not filename-checked", () => {
  const nodes = mutableNodes();
  const node = findNode(nodes, "D116-ad-block-sizing");
  node.provenance = { ...node.provenance, relativePath: "wiki/decisions/virtual-id" };

  assert.equal(codeCount(verifyGraph(snapshotOf(nodes)), "FILENAME_ID_MISMATCH"), 0);
});

test("ontology enum violations are reported once per offending field", () => {
  const nodes = mutableNodes();
  const node = findNode(nodes, "D116-ad-block-sizing");
  node.type = "bogus-type" as unknown as WikiNode["type"];
  node.status = "bogus-status" as unknown as WikiNode["status"];
  node.delivery = "bogus-delivery" as unknown as WikiNode["delivery"];

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, false);
  assert.equal(codeCount(report, "INVALID_NODE_TYPE"), 1);
  assert.equal(codeCount(report, "INVALID_EPISTEMIC_STATUS"), 1);
  assert.equal(codeCount(report, "INVALID_DELIVERY_STATE"), 1);
});

test("INVALID_OWNERS: empty, blank, and non-string owners are rejected", () => {
  for (const owners of [[], [""], ["  "], [42], ["ok", 7]] as unknown as readonly string[][]) {
    const nodes = patchNode(mutableNodes(), "D116-ad-block-sizing", { owners });
    const report = verifyGraph(snapshotOf(nodes));
    assert.equal(report.ok, false, `owners ${JSON.stringify(owners)} must fail`);
    assert.equal(codeCount(report, "INVALID_OWNERS"), 1);
  }
});

test("INVALID_SCOPE_SELECTOR: unknown namespace, empty pattern, and bare selectors fail", () => {
  const nodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    scopes: ["path:", "unknown:thing", "domain:monetization"] as WikiNode["scopes"],
  });

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, false);
  assert.equal(codeCount(report, "INVALID_SCOPE_SELECTOR"), 2);
});

test("INVALID_INVARIANTS: nested maps and non-scalar arrays are rejected", () => {
  const nodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    invariants: {
      nested: { deep: 1 },
      array_of_objects: [1, { bad: true }],
      ok_scalar: 244,
      ok_array: [1, "two", true, null],
    } as unknown as NodeInvariants,
  });

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, false);
  assert.equal(codeCount(report, "INVALID_INVARIANTS"), 2);
});

test("UNKNOWN_LINK_VERB and INVALID_LINK_TARGET are reported", () => {
  const nodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    links: {
      constrains: ["spec-ad-rendering", 42],
      "bogus-verb": ["spec-ad-rendering"],
    } as unknown as NodeLinks,
  });

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, false);
  assert.equal(codeCount(report, "UNKNOWN_LINK_VERB"), 1);
  assert.equal(codeCount(report, "INVALID_LINK_TARGET"), 1);
});

test("non-array link values are rejected as INVALID_LINK_TARGET", () => {
  const nodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    links: { constrains: "spec-ad-rendering" } as unknown as NodeLinks,
  });

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, false);
  assert.equal(codeCount(report, "INVALID_LINK_TARGET"), 1);
});

test("BROKEN_TYPED_LINK and BROKEN_WIKILINK point at missing internal nodes", () => {
  const nodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    links: { constrains: ["spec-does-not-exist"] },
    wikilinks: ["also-missing"],
  });

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, false);
  assert.equal(only(report, "BROKEN_TYPED_LINK").nodeId, "D116-ad-block-sizing");
  assert.equal(only(report, "BROKEN_WIKILINK").nodeId, "D116-ad-block-sizing");
});

test("external work-ref URIs are valid link targets (typed and prose)", () => {
  const nodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    links: { "tracked-by": ["linear://WOS-9", "wizwork://wave/1"] },
    wikilinks: ["linear://WOS-9"],
  });

  const report = verifyGraph(snapshotOf(nodes));
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.ok, true);
});

test("SELF_REFERENTIAL_LINK: typed and prose self-links are errors", () => {
  const nodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    links: { constrains: ["D116-ad-block-sizing"] },
    wikilinks: ["D116-ad-block-sizing"],
  });

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, false);
  assert.equal(codeCount(report, "SELF_REFERENTIAL_LINK"), 2);
});

test("UNMARKED_SUPERSEDED_TARGET: superseded targets must flip status (warning only)", () => {
  const nodes = patchNode(mutableNodes(), "D082-legacy-banners", { status: "active-truth" });

  const report = verifyGraph(snapshotOf(nodes));
  assert.equal(report.ok, true, "warnings must not fail the gate");
  assert.equal(codeCount(report, "UNMARKED_SUPERSEDED_TARGET"), 1); // D116 supersedes D082
});

test("SUPERSEDES_CYCLE: mutual supersession is a single deterministic error", () => {
  const nodes = patchNode(mutableNodes(), "D082-legacy-banners", {
    status: "superseded",
    links: { supersedes: ["D116-ad-block-sizing"] },
  });
  const withCycle = patchNode(nodes, "D116-ad-block-sizing", { status: "superseded" });

  const report = verifyGraph(snapshotOf(withCycle));
  assert.equal(report.ok, false);
  const cycle = only(report, "SUPERSEDES_CYCLE");
  assert.match(cycle.message, /D082-legacy-banners/);
  assert.match(cycle.message, /D116-ad-block-sizing/);
});

test("load-time schema findings are not duplicated by the verifier", () => {
  const nodes = mutableNodes();
  const renamed = findNode(nodes, "D116-ad-block-sizing");
  renamed.id = "renamed-ad-sizing";

  const loadDiagnostic: NodeDiagnostic = {
    code: "FILENAME_ID_MISMATCH",
    severity: "error",
    message: 'frontmatter id "renamed-ad-sizing" does not match filename "D116-ad-block-sizing.md"',
    relativePath: "wiki/decisions/D116-ad-block-sizing.md",
  };
  const report = verifyGraph(snapshotOf(nodes, [loadDiagnostic]));

  assert.equal(report.ok, false);
  const mismatches = report.diagnostics.filter((d) => d.code === "FILENAME_ID_MISMATCH");
  assert.equal(mismatches.length, 1, "the load-time finding must not be re-derived");
  assert.equal(mismatches[0], loadDiagnostic);
});

test("snapshot load diagnostics are preserved ahead of graph diagnostics", () => {
  const loadDiagnostic: NodeDiagnostic = {
    code: "MISSING_WIKI_DIR",
    severity: "error",
    message: "wiki/ directory is missing at refs/heads/main",
    relativePath: "wiki",
  };
  const report = verifyGraph(snapshotOf(CUT1_FIXTURE_NODES, [loadDiagnostic]));

  assert.equal(report.ok, false);
  assert.equal(report.diagnostics[0], loadDiagnostic);
  assert.equal(report.diagnostics.length, 1);
});

test("a snapshot with no nodes is valid but empty", () => {
  const report = verifyGraph(snapshotOf([]));
  assert.equal(report.ok, true);
  assert.equal(report.nodeCount, 0);
  assert.equal(report.inheritedNodeCount, 0);
  assert.equal(report.typedEdgeCount, 0);
  assert.equal(report.wikilinkCount, 0);
});

test("Sprint 3 (`WOS-33`): verifyGraph accepts valid navTitle/topic and flags INVALID_NAV_TITLE / INVALID_TOPIC", () => {
  const validNodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    navTitle: "D116 · Ad block sizing",
    topic: "Feed monetization",
  });
  const okReport = verifyGraph(snapshotOf(validNodes));
  assert.equal(codeCount(okReport, "INVALID_NAV_TITLE"), 0);
  assert.equal(codeCount(okReport, "INVALID_TOPIC"), 0);

  const invalidNodes = patchNode(mutableNodes(), "D116-ad-block-sizing", {
    navTitle: "a".repeat(43),
    topic: "   ",
  });
  const badReport = verifyGraph(snapshotOf(invalidNodes));
  assert.equal(badReport.ok, false);
  assert.equal(codeCount(badReport, "INVALID_NAV_TITLE"), 1);
  assert.equal(codeCount(badReport, "INVALID_TOPIC"), 1);
});
