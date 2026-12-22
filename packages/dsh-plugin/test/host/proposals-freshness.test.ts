/**
 * Host proposal freshness & plain-English summaries (`D007`, `test/host/proposals-freshness.test.ts`).
 *
 * `proposals.list` and `telemetry.catchUp` must both tell a reviewer, without extra clicks:
 *
 * 1. **`baseFreshness`** — whether the staged `baseContentSha256` still matches the canonical
 *    `refs/heads/main` target (`fresh` / `stale-base`).
 * 2. **`currentHeadSha256`** — the canonical target's current content hash (`null` when absent).
 * 3. **`plainSummary`** — a 1-2 sentence plain-English description of the change with zero raw
 *    Markdown headings, YAML fences, `<del>`/`<ins>` tags, or em dashes (`buildProposalPlainSummary`).
 */

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { ProposalSubmission } from "@wikiwiz/core";

import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { telemetryCatchUp } from "@wikiwiz/runtime/service/catchup.js";
import { listProposals } from "@wikiwiz/runtime/service/proposals.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { FixtureNode, VaultFixture } from "./helpers/vault-fixture.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

const SPEC_NODE: FixtureNode = {
  id: "spec-freshness-target",
  type: "spec",
  status: "active-truth",
  delivery: "in-progress",
  scopes: ["path:packages/dsh-plugin/**"],
  body: "## Daily Loop\n\nOld paragraph about the daily loop.",
};

function makeFixture(): VaultFixture {
  const fixture = createVaultFixture({
    workspaceId: "freshness-fixture",
    name: "Freshness Fixture",
    nodes: [SPEC_NODE],
  });
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

function makeRuntime(
  fixture: VaultFixture,
  mode: "git-ref" | "worktree" = "git-ref",
): WorkspaceRuntime {
  const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode });
  cleanups.push(() => {
    runtime.close();
  });
  return runtime;
}

/** Canonical `refs/heads/main` content hash of one fixture node. */
function headShaFor(fixture: VaultFixture, nodeId: string): string {
  const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "git-ref" });
  try {
    const node = runtime.prepare().snapshot.nodes.find((candidate) => candidate.id === nodeId);
    assert.ok(node !== undefined, `fixture is missing node ${nodeId}`);
    return node!.provenance.contentSha256;
  } finally {
    runtime.close();
  }
}

function proposedMarkdownFor(fixture: VaultFixture): string {
  const current = fixture.read("wiki/spec-freshness-target.md").replace(/\s+$/u, "");
  return `${current}\n\n## Daily Loop\n\nUpdated paragraph that prioritizes human turns.\n`;
}

function submissionFor(
  fixture: VaultFixture,
  options: { readonly baseContentSha256?: string } = {},
): ProposalSubmission {
  return {
    operation: "patch-node",
    targetNodeId: "spec-freshness-target",
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: "wiki/spec-freshness-target.md",
    ...(options.baseContentSha256 !== undefined
      ? { baseContentSha256: options.baseContentSha256 }
      : {}),
    proposedMarkdown: proposedMarkdownFor(fixture),
    rationale: "Prioritize human steering and mark the daily loop shipped",
    producerId: "test-producer",
    modelTier: "economy",
    scopes: ["path:packages/dsh-plugin/**"],
    provenanceRefs: [{ uri: "dsh-session:test", kind: "dsh-session" }],
  };
}

function stageProposal(runtime: WorkspaceRuntime, submission: ProposalSubmission): string {
  const record = runtime.prepare().stagingStore.submitProposal(submission);
  return record.proposalId;
}

describe("proposal freshness & plain summaries (`D007` / `WOS-46`)", () => {
  it("reports a fresh base and a clean plain-English summary on proposals.list", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    const baseSha = headShaFor(fixture, "spec-freshness-target");
    stageProposal(runtime, submissionFor(fixture, { baseContentSha256: baseSha }));

    const listed = listProposals(runtime, {});
    assert.equal(listed.items.length, 1);
    const item = listed.items[0]!;
    assert.equal(item.baseFreshness, "fresh");
    assert.equal(item.currentHeadSha256, baseSha);
    assert.ok(typeof item.plainSummary === "string" && item.plainSummary!.length > 0);
    assert.match(item.plainSummary!, /spec-freshness-target/);
    assert.equal(item.plainSummary!.includes("##"), false);
    assert.equal(item.plainSummary!.includes("---"), false);
    assert.equal(item.plainSummary!.includes("<del>"), false);
    assert.equal(item.plainSummary!.includes("—"), false);
  });

  it("auto-rebases a disjoint patch once the canonical target moves after staging", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    const baseSha = headShaFor(fixture, "spec-freshness-target");
    stageProposal(runtime, submissionFor(fixture, { baseContentSha256: baseSha }));

    // A human edits a different section on `main` after the proposal was staged.
    fixture.write(
      "wiki/spec-freshness-target.md",
      fixture.read("wiki/spec-freshness-target.md").replace("Old paragraph", "Rewritten paragraph"),
    );
    fixture.gitCommitAll("rewrite the spec");

    const listed = listProposals(runtime, {});
    const item = listed.items[0]!;
    assert.equal(item.baseFreshness, "rebased");
    assert.equal(item.rebaseStatus, "auto-rebased");
    assert.ok(typeof item.rebasedMarkdown === "string");
    assert.match(item.rebasedMarkdown!, /Rewritten paragraph/);
    assert.match(item.rebasedMarkdown!, /## Daily Loop/);
    assert.notEqual(item.currentHeadSha256, baseSha);
    assert.equal(item.currentHeadSha256, headShaFor(fixture, "spec-freshness-target"));
  });

  it("flags stale-base conflict when both human and proposal edit the same paragraph", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    const baseSha = headShaFor(fixture, "spec-freshness-target");
    const baseMarkdown = fixture.read("wiki/spec-freshness-target.md");
    stageProposal(runtime, {
      ...submissionFor(fixture, { baseContentSha256: baseSha }),
      baseMarkdown,
      proposedMarkdown: baseMarkdown.replace("Old paragraph", "Proposed conflicting paragraph"),
    });

    // A human edits the exact same paragraph on `main` after staging.
    fixture.write(
      "wiki/spec-freshness-target.md",
      baseMarkdown.replace("Old paragraph", "Human conflicting paragraph"),
    );
    fixture.gitCommitAll("conflicting rewrite of the same paragraph");

    const listed = listProposals(runtime, {});
    const item = listed.items[0]!;
    assert.equal(item.baseFreshness, "stale-base");
    assert.equal(item.rebaseStatus, "conflict");
    assert.notEqual(item.currentHeadSha256, baseSha);
    assert.equal(item.currentHeadSha256, headShaFor(fixture, "spec-freshness-target"));
  });

  it("treats a net-new create-node proposal whose target already exists as stale-base", () => {
    const fixture = createVaultFixture({ workspaceId: "create-node-fixture" });
    cleanups.push(() => {
      fixture.cleanup();
    });
    const runtime = makeRuntime(fixture);
    fixture.writeNode({
      id: "landmine-emerged",
      type: "landmine",
      status: "active-truth",
      scopes: ["path:packages/core/**"],
      body: "Landmine that already landed on main before the proposal.",
    });
    fixture.gitCommitAll("landmine already landed on main");

    stageProposal(runtime, {
      operation: "create-node",
      targetNodeId: "landmine-emerged",
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/landmines/landmine-emerged.md",
      proposedMarkdown: "---\nid: landmine-emerged\n---\n# Landmine that already landed\n",
      rationale: "Document the emergent trap",
      producerId: "test-producer",
      modelTier: "economy",
      provenanceRefs: [{ uri: "dsh-session:test", kind: "dsh-session" }],
    });

    const listed = listProposals(runtime, {});
    assert.equal(listed.items[0]!.baseFreshness, "stale-base");
  });

  it("carries the same freshness and summary fields into telemetry.catchUp", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture);
    const baseSha = headShaFor(fixture, "spec-freshness-target");
    const proposalId = stageProposal(
      runtime,
      submissionFor(fixture, { baseContentSha256: baseSha }),
    );

    const catchUp = telemetryCatchUp(runtime, {});
    assert.equal(catchUp.pendingProposals.length, 1);
    const pending = catchUp.pendingProposals[0]!;
    assert.equal(pending.proposalId, proposalId);
    assert.equal(pending.baseFreshness, "fresh");
    assert.equal(pending.baseContentSha256, baseSha);
    assert.equal(pending.currentHeadSha256, baseSha);
    assert.ok(typeof pending.plainSummary === "string" && pending.plainSummary!.length > 0);
    assert.equal(pending.plainSummary!.includes("##"), false);
    assert.equal(pending.plainSummary!.includes("—"), false);
  });

  it("summarizes a rejected/staged create-node without leaking Markdown", () => {
    const fixture = createVaultFixture({ workspaceId: "summary-fixture" });
    cleanups.push(() => {
      fixture.cleanup();
    });
    const runtime = makeRuntime(fixture);
    stageProposal(runtime, {
      operation: "create-node",
      targetNodeId: "landmine-sqlite-dqs",
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/landmines/landmine-sqlite-dqs.md",
      proposedMarkdown:
        "---\nid: landmine-sqlite-dqs\ntype: landmine\n---\n\n# Landmine: SQLite DQS = 0\n\nUse single quotes.\n",
      rationale: "Single-quote SQL literals in Node 24.",
      producerId: "test-producer",
      modelTier: "economy",
      provenanceRefs: [{ uri: "dsh-session:test", kind: "dsh-session" }],
    });

    const listed = listProposals(runtime, {});
    const summary = listed.items[0]!.plainSummary!;
    assert.match(summary, /Adds a new landmine document "Landmine: SQLite DQS = 0"/);
    assert.equal(summary.includes("#"), false);
    assert.equal(summary.includes("---"), false);
  });
});
