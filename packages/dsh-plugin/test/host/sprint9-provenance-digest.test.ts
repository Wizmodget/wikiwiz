/**
 * Multi-workspace provenance, write-guard & snapshot-digest suites (`D012`, `WOS-81` / `WOS-83`).
 *
 * 1. `nodes.list` / `nodes.get` expose `originKind` + the owning upstream vault so the Atlas can
 *    label inherited-parent and peer-workspace documents as read-only.
 * 2. `atlas.saveNode` refuses a *direct* overwrite of a non-local node with `GOVERNANCE_VIOLATION`
 *    naming the upstream vault (`D003`), while staging a Context Diff still works.
 * 3. `WorkspaceRuntime.prepare()` reports `skippedUnchanged` on consecutive reads of an unchanged
 *    snapshot, and `compile()` keeps returning the identical pack for that digest while picking up
 *    a changed node as soon as the digest moves.
 */

import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import type { ContextCompileRequest, NodeType } from "@wikiwiz/core";

import type { AtlasSaveNodeParams } from "../../src/contracts/rpc.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { saveAtlasNode } from "@wikiwiz/runtime/service/atlas.js";
import { getNode, listNodes } from "@wikiwiz/runtime/service/nodes.js";
import { createVaultFixture, relativeVaultPath } from "./helpers/vault-fixture.js";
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

function makeRuntime(fixture: VaultFixture): WorkspaceRuntime {
  const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "worktree" });
  cleanups.push(() => {
    runtime.close();
  });
  return runtime;
}

function captureHostError(run: () => unknown): WikiWizHostError {
  try {
    run();
  } catch (error) {
    assert.ok(
      error instanceof WikiWizHostError,
      `expected a WikiWizHostError, received ${String(error)}`,
    );
    return error;
  }
  assert.fail("expected a WikiWizHostError to be thrown");
}

const PARENT_NODE: FixtureNode = {
  id: "org-constitution",
  type: "principle",
  status: "active-truth",
  scopes: ["domain:org"],
  body: "Organization-wide constitution owned by the parent vault.",
};

const PEER_NODE: FixtureNode = {
  id: "peer-shared-playbook",
  type: "playbook",
  status: "active-truth",
  scopes: ["domain:peer"],
  body: "A playbook owned by a sibling peer vault.",
};

/** Minimal valid `atlas.saveNode` direct-write payload for one node id. */
function directSaveParams(nodeId: string, type: NodeType): AtlasSaveNodeParams {
  return {
    mode: "auto-governed",
    operation: "patch-node",
    nodeId,
    candidateNodeType: type,
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: `wiki/${nodeId}.md`,
    rawMarkdown: [
      "---",
      `id: ${nodeId}`,
      `type: ${type}`,
      "status: active-truth",
      "owners: [john]",
      "scopes:",
      "  - domain:org",
      "---",
      "",
      `# ${nodeId}`,
      "",
      "Locally edited body.",
      "",
    ].join("\n"),
    scopes: ["domain:org"],
  };
}

describe("D012 + D021 multi-workspace provenance on nodes.list / nodes.get", () => {
  it("keeps nodes.list local-only while nodes.get labels inherited parent nodes with origin kind and owning workspace", () => {
    const parent = makeFixture({
      workspaceId: "org-root",
      name: "Organization Root",
      role: "org-root",
      nodes: [PARENT_NODE],
    });
    const child = makeFixture({
      workspaceId: "alpha",
      name: "Alpha",
      inheritsFrom: relativeVaultPath(
        path.join(os.tmpdir(), "placeholder"),
        parent.root,
      ),
    });
    const runtime = makeRuntime(child);

    // D021: local sidebar catalog excludes foreign-vault docs and tags local nodes cleanly.
    const list = listNodes(runtime, {});
    assert.equal(
      list.items.some((item) => item.id === PARENT_NODE.id),
      false,
      "inherited parent node must stay excluded from local nodes.list (D021)",
    );
    assert.equal(list.items.length > 0, true);
    for (const local of list.items) {
      assert.equal(local.inherited, false);
      assert.equal(local.originKind, "local");
      assert.equal(local.originWorkspaceId, "alpha");
      assert.equal(local.owningWorkspaceId, "alpha");
      assert.equal(local.isLocal, true);
    }

    const detail = getNode(runtime, { nodeId: PARENT_NODE.id });
    assert.ok(detail.node);
    assert.equal(detail.originKind, "inherited-parent");
    assert.equal(detail.originWorkspaceId, "org-root");
    assert.equal(detail.originWorkspaceName, "Organization Root");
    assert.equal(detail.owningWorkspaceId, "org-root");
    assert.equal(detail.owningWorkspaceName, "Organization Root");
    assert.equal(detail.isLocal, false);
  });

  it("keeps peer nodes out of local nodes.list while nodes.get labels them as peer-workspace", () => {
    const peer = makeFixture({
      workspaceId: "peer-a",
      name: "Peer A",
      nodes: [PEER_NODE],
    });
    const child = makeFixture({
      workspaceId: "hub",
      name: "Hub",
      boundaryMode: "peers",
      peers: [
        relativeVaultPath(path.join(os.tmpdir(), "placeholder"), peer.root),
      ],
    });
    const runtime = makeRuntime(child);

    // D021: local sidebar catalog contains only Hub's local documents.
    const list = listNodes(runtime, {});
    assert.equal(
      list.items.some((item) => item.id === PEER_NODE.id),
      false,
      "opted-in peer node must stay excluded from local nodes.list (D021)",
    );
    assert.equal(list.items.length > 0, true);
    assert.equal(list.items.every((item) => item.inherited === false && item.isLocal === true), true);

    const peerDetail = getNode(runtime, { nodeId: PEER_NODE.id });
    assert.ok(peerDetail.node, "the opted-in peer node must be readable via nodes.get");
    assert.equal(peerDetail.originKind, "peer-workspace");
    assert.equal(peerDetail.originWorkspaceId, "peer-a");
    assert.equal(peerDetail.originWorkspaceName, "Peer A");
    assert.equal(peerDetail.owningWorkspaceId, "peer-a");
    assert.equal(peerDetail.owningWorkspaceName, "Peer A");
    // Peer nodes are read-only locally, exactly like inherited ones.
    assert.equal(peerDetail.node.provenance.inherited, true);
    assert.equal(peerDetail.isLocal, false);
  });
});

describe("D012 atlas.saveNode write-provenance guard", () => {
  it("refuses a direct overwrite of an inherited node and names the upstream vault", () => {
    const parent = makeFixture({
      workspaceId: "org-root",
      name: "Organization Root",
      role: "org-root",
      nodes: [PARENT_NODE],
    });
    const child = makeFixture({
      workspaceId: "alpha",
      inheritsFrom: relativeVaultPath(
        path.join(os.tmpdir(), "placeholder"),
        parent.root,
      ),
    });
    const runtime = makeRuntime(child);
    const parentBodyBefore = parent.read(`wiki/${PARENT_NODE.id}.md`);

    const error = captureHostError(() =>
      saveAtlasNode(runtime, directSaveParams(PARENT_NODE.id, "principle")),
    );
    assert.equal(error.code, "GOVERNANCE_VIOLATION");
    assert.match(error.message, /Organization Root/u);
    assert.match(error.message, /org-root/u);
    assert.match(error.message, /inherited-parent/u);
    assert.match(error.message, /stage-proposal/u);
    assert.equal(error.details?.originKind, "inherited-parent");
    assert.equal(error.details?.originWorkspaceId, "org-root");

    // The upstream vault's Markdown was never touched.
    assert.equal(parent.read(`wiki/${PARENT_NODE.id}.md`), parentBodyBefore);
  });

  it("refuses a direct overwrite of a peer node", () => {
    const peer = makeFixture({ workspaceId: "peer-a", name: "Peer A", nodes: [PEER_NODE] });
    const child = makeFixture({
      workspaceId: "hub",
      boundaryMode: "peers",
      peers: [
        relativeVaultPath(path.join(os.tmpdir(), "placeholder"), peer.root),
      ],
    });
    const runtime = makeRuntime(child);

    const error = captureHostError(() =>
      saveAtlasNode(runtime, directSaveParams(PEER_NODE.id, "playbook")),
    );
    assert.equal(error.code, "GOVERNANCE_VIOLATION");
    assert.match(error.message, /Peer A/u);
    assert.match(error.message, /peer-workspace/u);
  });

  it("still stages a Context Diff against an inherited node and never mutates upstream truth", () => {
    const parent = makeFixture({
      workspaceId: "org-root",
      name: "Organization Root",
      role: "org-root",
      nodes: [PARENT_NODE],
    });
    const child = makeFixture({
      workspaceId: "alpha",
      inheritsFrom: relativeVaultPath(
        path.join(os.tmpdir(), "placeholder"),
        parent.root,
      ),
    });
    const runtime = makeRuntime(child);
    const parentBodyBefore = parent.read(`wiki/${PARENT_NODE.id}.md`);

    const result = saveAtlasNode(runtime, {
      ...directSaveParams(PARENT_NODE.id, "principle"),
      mode: "stage-proposal",
    });
    assert.equal(result.outcome, "staged-proposal");
    assert.equal(parent.read(`wiki/${PARENT_NODE.id}.md`), parentBodyBefore);
  });

  it("still writes a local autonomous-zone node directly", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    const localNode = fixture.nodes.find((node) => node.type === "note");
    assert.ok(localNode);

    const result = saveAtlasNode(runtime, {
      mode: "auto-governed",
      operation: "patch-node",
      nodeId: localNode.id,
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: `wiki/${localNode.id}.md`,
      rawMarkdown: [
        "---",
        `id: ${localNode.id}`,
        "type: note",
        "status: exploratory",
        "owners: [john]",
        "---",
        "",
        `# ${localNode.id}`,
        "",
        "Locally edited body.",
        "",
      ].join("\n"),
    });
    assert.equal(result.outcome, "saved-direct");
  });
});

/** The deterministic part of a Context Pack (drops per-call telemetry diagnostics). */
function stablePack(pack: { readonly diagnostics: unknown }): Record<string, unknown> {
  const { diagnostics: _diagnostics, ...stable } = pack;
  return stable as Record<string, unknown>;
}

describe("D012 WorkspaceRuntime snapshot-digest skip & compiler memoization", () => {
  it("skips the index rebuild on a consecutive unchanged read and reports the digest", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);

    const first = runtime.prepare();
    const second = runtime.prepare();

    assert.ok(first.indexSummary.snapshotDigest, "the digest must always be reported");
    assert.equal(second.indexSummary.snapshotDigest, first.indexSummary.snapshotDigest);
    assert.notEqual(first.indexSummary.skippedUnchanged, true);
    assert.equal(second.indexSummary.skippedUnchanged, true);
    assert.equal(second.indexSummary.totalNodes, first.indexSummary.totalNodes);
    // A skipped rebuild reuses every cached digest instead of recomputing any.
    assert.equal(second.indexSummary.computedDigests, 0);
    assert.equal(second.indexSummary.reusedDigests, second.indexSummary.totalNodes);
  });

  it("keeps compile output byte-identical while the digest is unchanged and follows a real edit", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    const request: ContextCompileRequest = {
      scopes: ["domain:context"],
      tokenBudget: 800,
      queryText: "compiled context",
    };

    const first = runtime.compile(request);
    const second = runtime.compile(request);
    assert.equal(second.indexSummary.skippedUnchanged, true);
    // Compare the deterministic pack surface only: `diagnostics.durationMs` and
    // `diagnostics.telemetryEventId` are per-call by design.
    assert.deepEqual(stablePack(second.pack), stablePack(first.pack));

    // A real content change moves the digest, so the memoized compiler cannot serve stale text.
    const target = fixture.nodes.find((node) => node.type === "note");
    assert.ok(target);
    fixture.writeNode({
      ...target,
      body: "A materially different body that the compiler must now render.",
    });
    const third = runtime.compile(request);
    assert.notEqual(
      third.indexSummary.snapshotDigest,
      second.indexSummary.snapshotDigest,
      "editing a node must move the snapshot digest",
    );
    assert.notDeepEqual(stablePack(third.pack), stablePack(second.pack));
    assert.match(third.pack.renderedMarkdown, /materially different body/u);
  });
});
