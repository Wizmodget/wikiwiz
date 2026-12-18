/**
 * Host read-handler suites (`WOS-5`, `test/host/service-reads.test.ts`).
 *
 * Exercises `workspace.status`, `nodes.list`, and `nodes.get` against disposable temp vaults
 * (`test/host/helpers/vault-fixture.ts`): summary counters, federated parent summaries, both
 * WikiWeb scope modes, every catalog filter, FTS ranking, limit clamping, digest-derived token
 * counts, edge/wikilink records, the unknown-id null shape, and cooperative cancellation.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { NODE_TYPE_LAYER, getGovernanceZone } from "@wikiwiz/core";

import type { WikiWebScopeMode } from "../../src/contracts/rpc.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { getNode, listNodes } from "@wikiwiz/runtime/service/nodes.js";
import { workspaceStatus } from "@wikiwiz/runtime/service/workspace.js";
import {
  DEFAULT_FIXTURE_NODES,
  createVaultFixture,
  relativeVaultPath,
} from "./helpers/vault-fixture.js";
import type { CreateVaultFixtureOptions, FixtureNode, VaultFixture } from "./helpers/vault-fixture.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function makeFixture(options: CreateVaultFixtureOptions = {}): VaultFixture {
  const fixture = createVaultFixture(options);
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

function makeRuntime(
  fixture: VaultFixture,
  mode: "git-ref" | "worktree" = "worktree",
): WorkspaceRuntime {
  const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode });
  cleanups.push(() => {
    runtime.close();
  });
  return runtime;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** One readable inherited `org-root` node with no id collision against the child fixture. */
const ORG_ROOT_NODES: readonly FixtureNode[] = [
  {
    id: "org-principle-federated",
    type: "principle",
    status: "active-truth",
    scopes: ["domain:governance"],
    body: "Org-root constitutional principle shared across every product workspace.",
  },
];

interface LinkedFixtures {
  readonly child: VaultFixture;
  readonly parent: VaultFixture;
}

/** Creates a product-workspace fixture whose `inherits_from` points at a real org-root vault. */
function createLinkedFixtures(): LinkedFixtures {
  const childRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-product-"));
  const parent = makeFixture({
    nodes: ORG_ROOT_NODES,
    workspaceId: "org-root",
    name: "Org Root",
    role: "org-root",
  });
  const child = makeFixture({
    root: childRoot,
    workspaceId: "product-workspace",
    name: "Product Workspace",
    inheritsFrom: relativeVaultPath(childRoot, parent.root),
  });
  return { child, parent };
}

const BASE_WORKSPACE = {
  workspaceId: "wikiwiz-fixture",
  name: "WikiWiz Fixture",
} as const;

/**
 * The canonical frontmatter flag is `needs_review` (underscore); `createVaultFixture` currently
 * renders `needs-review` (hyphen), which the parser correctly ignores. Overwrite the node with
 * canonical Markdown so `needsReview` counters/catalog badges are exercised for real.
 */
const NEEDS_REVIEW_MARKDOWN = [
  "---",
  "id: needs-review-node",
  "type: spec",
  "status: active-truth",
  "owners: [john]",
  "needs_review: true",
  "scopes:",
  "  - domain:context",
  "links:",
  "  derives-from:",
  "    - decision-ratified-compiler",
  "---",
  "",
  "# needs-review-node",
  "",
  "Freshly edited spec that awaits human re-reading.",
  "",
].join("\n");

function flagNeedsReviewNode(fixture: VaultFixture): void {
  fixture.write("wiki/needs-review-node.md", NEEDS_REVIEW_MARKDOWN);
}

function assertValidationError(run: () => unknown, label: string): void {
  assert.throws(
    run,
    (error: unknown) => {
      assert.equal(
        (error as { code?: unknown }).code,
        "VALIDATION_ERROR",
        `${label} should raise VALIDATION_ERROR`,
      );
      return true;
    },
  );
}

describe("workspace.status", () => {
  it("summarizes the local workspace and reports staging/telemetry/review counters", () => {
    const fixture = makeFixture({ ...BASE_WORKSPACE });
    flagNeedsReviewNode(fixture);
    const runtime = makeRuntime(fixture);

    // Seed one pending proposal and one unresolved Context Miss through the seam's stores.
    const prepared = runtime.prepare();
    prepared.stagingStore.submitProposal({
      operation: "patch-node",
      targetNodeId: "decision-ratified-compiler",
      candidateNodeType: "decision",
      candidateEpistemicStatus: "ratified-decision",
      targetRelativePath: "wiki/decision-ratified-compiler.md",
      proposedMarkdown: "# decision-ratified-compiler\n\nProposed body.\n",
      rationale: "Fixture proposal for the workspace summary counter.",
      producerId: "test-producer",
      modelTier: "economy",
      provenanceRefs: [],
    });
    prepared.telemetryStore.recordContextMiss({
      workspaceId: prepared.snapshot.manifest.workspace.id,
      reason: "needs-frontier-escalation",
      requestedScopes: ["domain:context"],
    });

    const result = workspaceStatus(runtime, {});

    assert.equal(result.activeScopeMode, "unified-wizos");
    assert.deepEqual(result.availableWorkspaces, [result.currentWorkspace]);

    const current = result.currentWorkspace;
    assert.equal(current.workspaceId, "wikiwiz-fixture");
    assert.equal(current.name, "WikiWiz Fixture");
    assert.equal(current.role, "product-workspace");
    assert.equal(current.workspacePath, fixture.root);
    assert.equal(current.canonicalRef, "refs/heads/main");
    assert.equal(current.commitSha, null, "worktree reads have no commit SHA");
    assert.equal(current.inheritsFrom, undefined);
    assert.equal(current.inheritedCommitSha, null);
    assert.equal(current.nodeCount, DEFAULT_FIXTURE_NODES.length);
    assert.equal(current.inheritedNodeCount, 0);
    assert.equal(current.pendingProposalCount, 1);
    assert.equal(current.needsReviewCount, 1, "needs-review-node is flagged");
    assert.equal(current.unresolvedMissCount, 1);

    const workspaceScoped = workspaceStatus(runtime, { scopeMode: "workspace" });
    assert.equal(workspaceScoped.activeScopeMode, "workspace");
    assert.equal(workspaceScoped.currentWorkspace.nodeCount, DEFAULT_FIXTURE_NODES.length);

    assertValidationError(
      () => workspaceStatus(runtime, { scopeMode: "bogus-mode" as WikiWebScopeMode }),
      "workspace.status scopeMode",
    );
  });

  it("lists the readable inherited parent vault after the current workspace", () => {
    const { child, parent } = createLinkedFixtures();
    const runtime = makeRuntime(child);

    const result = workspaceStatus(runtime, {});

    assert.equal(result.availableWorkspaces.length, 2);
    const [current, parentSummary] = result.availableWorkspaces;
    assert.equal(current.workspacePath, child.root);
    assert.equal(current.workspaceId, "product-workspace");
    assert.equal(current.nodeCount, DEFAULT_FIXTURE_NODES.length);
    assert.equal(current.inheritedNodeCount, ORG_ROOT_NODES.length);
    assert.equal(current.inheritsFrom, relativeVaultPath(child.root, parent.root));

    assert.equal(parentSummary.workspacePath, parent.root);
    assert.equal(parentSummary.workspaceId, "org-root");
    assert.equal(parentSummary.name, "Org Root");
    assert.equal(parentSummary.role, "org-root");
    assert.equal(parentSummary.nodeCount, ORG_ROOT_NODES.length);
    assert.equal(parentSummary.inheritedNodeCount, 0);
    assert.equal(parentSummary.pendingProposalCount, 0);
    assert.equal(parentSummary.unresolvedMissCount, 0);
  });

  it("swallows an unreadable inherited parent vault instead of failing", () => {
    const fixture = makeFixture({ inheritsFrom: "../wikiwiz-no-such-parent-vault" });
    const runtime = makeRuntime(fixture);

    const result = workspaceStatus(runtime, {});

    assert.equal(result.currentWorkspace.inheritsFrom, "../wikiwiz-no-such-parent-vault");
    assert.equal(result.availableWorkspaces.length, 1);
    assert.equal(result.availableWorkspaces[0].workspacePath, fixture.root);
  });

  it("reports the canonical commit SHA when the runtime serves git-ref mode", () => {
    const fixture = makeFixture({ ...BASE_WORKSPACE });
    assert.ok(fixture.commitSha, "fixture repo must have an initial commit");
    const runtime = makeRuntime(fixture, "git-ref");

    const result = workspaceStatus(runtime, {});

    assert.equal(result.currentWorkspace.commitSha, fixture.commitSha);
    assert.equal(result.currentWorkspace.nodeCount, DEFAULT_FIXTURE_NODES.length);
  });

  it("rejects a pre-aborted signal cooperatively", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    assert.throws(() => workspaceStatus(runtime, {}, AbortSignal.abort()), isAbortError);
  });
});

describe("nodes.list", () => {
  it("returns an id-sorted unified catalog with digest tokens, edges, and zones", () => {
    const fixture = makeFixture({ ...BASE_WORKSPACE });
    flagNeedsReviewNode(fixture);
    const runtime = makeRuntime(fixture);
    const prepared = runtime.prepare();

    const result = listNodes(runtime, {});

    assert.equal(result.workspaceId, "wikiwiz-fixture");
    assert.equal(result.sourceRef, "worktree");
    assert.equal(result.commitSha, null);
    assert.equal(result.totalCount, DEFAULT_FIXTURE_NODES.length);
    assert.equal(result.items.length, DEFAULT_FIXTURE_NODES.length);

    const ids = result.items.map((item) => item.id);
    assert.deepEqual(ids, [...ids].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)));
    assert.equal(new Set(ids).size, ids.length);

    for (const item of result.items) {
      assert.equal(item.layer, NODE_TYPE_LAYER[item.type]);
      assert.equal(item.governanceZone, getGovernanceZone(item.type, item.status));
      assert.equal(item.inherited, false);
      assert.equal(item.workspaceId, "wikiwiz-fixture");
      assert.match(item.contentSha256, /^[0-9a-f]{64}$/);
      assert.ok(item.relativePath.startsWith("wiki/"));
    }

    const decision = result.items.find((item) => item.id === "decision-ratified-compiler");
    assert.ok(decision);
    const digest = prepared.indexStore.getDigest(
      decision.id,
      decision.contentSha256,
    );
    assert.ok(digest, "the derived index must hold a digest row for every snapshot node");
    assert.equal(decision.l0Signature, digest.l0Signature);
    assert.equal(decision.l0Tokens, digest.l0Tokens);
    assert.equal(decision.l1Tokens, digest.l1Tokens);
    assert.equal(decision.l2Tokens, digest.l2Tokens);
    assert.ok(decision.l0Signature.length > 0);
    assert.ok(decision.l0Tokens > 0);
    assert.ok(decision.l1Tokens > 0);
    assert.ok(decision.l2Tokens > 0);

    assert.equal(decision.governanceZone, "human-ratified");
    assert.equal(decision.layer, "choices");
    assert.equal(decision.outboundEdgeCount, 1, "derives-from principle-context-first");
    assert.equal(decision.inboundEdgeCount, 2, "architecture + needs-review nodes link to it");
    assert.equal(decision.lexicalScore, undefined, "no lexical score without a query");

    const note = result.items.find((item) => item.id === "note-exploratory-scratch");
    assert.ok(note);
    assert.equal(note.governanceZone, "autonomous-agent");
    assert.equal(note.layer, "raw-entry");

    const needsReview = result.items.find((item) => item.id === "needs-review-node");
    assert.ok(needsReview);
    assert.equal(needsReview.needsReview, true);
  });

  it("filters by type, status, delivery, and their intersection", () => {
    const fixture = makeFixture({ ...BASE_WORKSPACE });
    const runtime = makeRuntime(fixture);

    const specs = listNodes(runtime, { types: ["spec"] });
    assert.equal(specs.totalCount, 2);
    assert.deepEqual(
      specs.items.map((item) => item.id),
      ["needs-review-node", "spec-shipped-export-surface"],
    );

    const exploratory = listNodes(runtime, { statuses: ["exploratory"] });
    assert.deepEqual(
      exploratory.items.map((item) => item.id),
      ["note-exploratory-scratch"],
    );

    const shipped = listNodes(runtime, { deliveries: ["shipped"] });
    assert.deepEqual(
      shipped.items.map((item) => item.id),
      ["spec-shipped-export-surface"],
    );

    const shippedSpecs = listNodes(runtime, { types: ["spec"], deliveries: ["shipped"] });
    assert.deepEqual(
      shippedSpecs.items.map((item) => item.id),
      ["spec-shipped-export-surface"],
    );

    const planned = listNodes(runtime, { deliveries: ["planned"] });
    assert.equal(planned.totalCount, 0);
    assert.deepEqual(planned.items, []);

    // A provided-but-empty allowlist matches nothing (same convention as the FTS allowlists).
    assert.equal(listNodes(runtime, { types: [] }).totalCount, 0);
  });

  it("ranks FTS query hits by descending lexical score, then id", () => {
    const fixture = makeFixture({ ...BASE_WORKSPACE });
    const runtime = makeRuntime(fixture);

    const pruner = listNodes(runtime, { query: "pruner" });
    assert.equal(pruner.totalCount, 1);
    assert.equal(pruner.items[0]?.id, "landmine-tool-result-pruner");
    assert.ok((pruner.items[0]?.lexicalScore ?? 0) > 0);
    assert.ok(
      typeof pruner.items[0]?.snippet === "string" && pruner.items[0].snippet.length > 0,
      "FTS query hits in nodes.list must carry non-empty body snippets for / search palette",
    );

    const compiler = listNodes(runtime, { query: "compiler" });
    assert.ok(compiler.totalCount >= 2);
    for (let index = 0; index + 1 < compiler.items.length; index += 1) {
      const left = compiler.items[index]?.lexicalScore ?? 0;
      const right = compiler.items[index + 1]?.lexicalScore ?? 0;
      assert.ok(left >= right, "FTS hits must be ordered by descending lexicalScore");
      if (left === right) {
        assert.ok(
          (compiler.items[index]?.id ?? "") < (compiler.items[index + 1]?.id ?? ""),
          "equal lexical scores must tie-break by ascending node id",
        );
      }
    }

    // The FTS allowlist and the snapshot filters intersect rather than widen each other.
    assert.equal(listNodes(runtime, { query: "pruner", types: ["note"] }).totalCount, 0);
    assert.equal(
      listNodes(runtime, { query: "pruner", statuses: ["exploratory"] }).totalCount,
      0,
    );

    // Blank queries are treated as absent, not as "match nothing".
    assert.equal(listNodes(runtime, { query: "   " }).totalCount, DEFAULT_FIXTURE_NODES.length);
  });

  it("defaults the page size to 100 and clamps limit to 1..500", () => {
    const fixture = makeFixture({ ...BASE_WORKSPACE });
    const runtime = makeRuntime(fixture);

    const limited = listNodes(runtime, { limit: 2 });
    assert.equal(limited.totalCount, DEFAULT_FIXTURE_NODES.length);
    assert.equal(limited.items.length, 2);

    assert.equal(listNodes(runtime, { limit: 0 }).items.length, 1, "limit clamps up to 1");
    assert.equal(
      listNodes(runtime, { limit: 5000 }).items.length,
      DEFAULT_FIXTURE_NODES.length,
      "limit clamps down to 500 (catalog has fewer nodes)",
    );
    assertValidationError(
      () => listNodes(runtime, { limit: Number.NaN }),
      "nodes.list limit",
    );
  });

  it("excludes foreign org-root nodes from local nodes.list while keeping nodes.get cross-vault provenance (D021)", () => {
    const { child } = createLinkedFixtures();
    const runtime = makeRuntime(child);

    const unified = listNodes(runtime, {});
    assert.equal(unified.totalCount, DEFAULT_FIXTURE_NODES.length);
    assert.equal(unified.items.some((item) => item.id === "org-principle-federated"), false);
    assert.equal(unified.items.every((item) => item.isLocal === true && item.inherited === false), true);

    const localOnly = listNodes(runtime, { scopeMode: "workspace" });
    assert.equal(localOnly.totalCount, DEFAULT_FIXTURE_NODES.length);
    assert.equal(
      localOnly.items.some((item) => item.inherited),
      false,
    );

    const inheritedDetail = getNode(runtime, { nodeId: "org-principle-federated" });
    assert.ok(inheritedDetail.node);
    assert.equal(inheritedDetail.originKind, "inherited-parent");
    assert.equal(inheritedDetail.originWorkspaceId, "org-root");
    assert.equal(inheritedDetail.isLocal, false);
  });

  it("rejects malformed filters with VALIDATION_ERROR", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);

    assertValidationError(
      () => listNodes(runtime, { types: ["not-a-type" as never] }),
      "nodes.list types",
    );
    assertValidationError(
      () => listNodes(runtime, { statuses: ["not-a-status" as never] }),
      "nodes.list statuses",
    );
    assertValidationError(
      () => listNodes(runtime, { deliveries: ["not-a-delivery" as never] }),
      "nodes.list deliveries",
    );
    assertValidationError(
      () => listNodes(runtime, { query: 42 as never }),
      "nodes.list query",
    );
    assertValidationError(
      () => listNodes(runtime, { scopeMode: "bogus" as never }),
      "nodes.list scopeMode",
    );
  });

  it("rejects a pre-aborted signal cooperatively", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    assert.throws(() => listNodes(runtime, {}, AbortSignal.abort()), isAbortError);
  });
});

describe("nodes.get", () => {
  it("returns the canonical node, digest, typed edges, and governance zone", () => {
    const fixture = makeFixture({ ...BASE_WORKSPACE });
    const runtime = makeRuntime(fixture);
    const prepared = runtime.prepare();

    const result = getNode(runtime, { nodeId: "decision-ratified-compiler" });

    assert.ok(result.node);
    assert.equal(result.node.id, "decision-ratified-compiler");
    assert.equal(result.node.type, "decision");
    assert.equal(result.node.status, "ratified-decision");

    const digest = prepared.indexStore.getDigest(
      "decision-ratified-compiler",
      result.node.provenance.contentSha256,
    );
    assert.ok(digest);
    assert.deepEqual(result.digest, digest);

    assert.deepEqual(
      result.outboundEdges.map((edge) => `${edge.verb}:${edge.targetId}`),
      ["derives-from:principle-context-first"],
    );
    assert.equal(result.inboundEdges.length, 2);
    assert.deepEqual(
      result.inboundEdges.map((edge) => edge.sourceId).sort(),
      ["architecture-cut-two-host", "needs-review-node"],
    );
    assert.deepEqual(result.inboundWikilinks, []);
    assert.equal(result.governanceZone, "human-ratified");

    // `resolution` is accepted for contract symmetry; the full node is always returned.
    const l0 = getNode(runtime, { nodeId: "decision-ratified-compiler", resolution: "L0" });
    assert.equal(l0.node?.id, "decision-ratified-compiler");
  });

  it("returns inbound wikilink records id-sorted by source", () => {
    const linkNodes: readonly FixtureNode[] = [
      {
        id: "target-node",
        type: "principle",
        status: "active-truth",
        scopes: ["domain:context"],
        body: "The target of prose wikilinks.",
      },
      {
        id: "source-zeta",
        type: "note",
        status: "exploratory",
        scopes: ["domain:context"],
        body: "See [[target-node]] for context.",
      },
      {
        id: "source-alpha",
        type: "note",
        status: "exploratory",
        scopes: ["domain:context"],
        body: "Also [[target-node]] and [[target-node]].",
      },
    ];
    const fixture = makeFixture({ nodes: linkNodes });
    const runtime = makeRuntime(fixture);

    const result = getNode(runtime, { nodeId: "target-node" });

    assert.deepEqual(result.inboundWikilinks, [
      { sourceId: "source-alpha", targetId: "target-node", ordinal: 0 },
      { sourceId: "source-zeta", targetId: "target-node", ordinal: 0 },
    ]);
  });

  it("returns the null shape (never throws) for an unknown node id", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);

    assert.deepEqual(getNode(runtime, { nodeId: "does-not-exist" }), {
      node: null,
      digest: null,
      outboundEdges: [],
      inboundEdges: [],
      inboundWikilinks: [],
      governanceZone: null,
    });
  });

  it("hides inherited nodes in workspace scope mode but resolves them in unified mode", () => {
    const { child } = createLinkedFixtures();
    const runtime = makeRuntime(child);

    const unified = getNode(runtime, { nodeId: "org-principle-federated" });
    assert.ok(unified.node);
    assert.equal(unified.node.provenance.inherited, true);
    assert.equal(unified.governanceZone, "human-ratified");

    const workspaceScoped = getNode(runtime, {
      nodeId: "org-principle-federated",
      scopeMode: "workspace",
    });
    assert.equal(workspaceScoped.node, null);
    assert.equal(workspaceScoped.digest, null);
    assert.equal(workspaceScoped.governanceZone, null);
  });

  it("validates nodeId and resolution", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);

    assertValidationError(() => getNode(runtime, { nodeId: "" }), "nodes.get nodeId");
    assertValidationError(
      () => getNode(runtime, { nodeId: "note-exploratory-scratch", resolution: "L9" as never }),
      "nodes.get resolution",
    );
    assertValidationError(
      () => getNode(runtime, { nodeId: "note-exploratory-scratch", scopeMode: "bogus" as never }),
      "nodes.get scopeMode",
    );
  });

  it("rejects a pre-aborted signal cooperatively", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    assert.throws(
      () => getNode(runtime, { nodeId: "note-exploratory-scratch" }, AbortSignal.abort()),
      isAbortError,
    );
  });
});
