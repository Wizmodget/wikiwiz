/**
 * End-to-end runtime tests for combined-draft supersession (`replaces_proposal_ids`),
 * Plane A Background AI `proposals.draftCombined`, `proposals.restoreSuperseded`, and clean
 * `ai.handoffAction` fallback copy.
 */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  createNoopLlmAdapter,
  createProposalsSubmitTool,
  createWikiWizHostService,
  openWorkspaceRuntime,
} from "../src/index.js";
import type { WikiWizLlmAdapter } from "../src/index.js";
import {
  makeTempRoot,
  nodeMarkdown,
  nodeRelativePath,
  seedVault,
} from "./support/vault-fixture.js";

function makeCombinedMarkdown(id: string, title: string, body: string): string {
  return nodeMarkdown({
    id,
    title,
    type: "landmine",
    status: "active-truth",
    scopes: ["domain:mcp"],
    body,
  });
}

test("proposals_submit with replaces_proposal_ids atomically retires same-doc pending drafts and ignores foreign-doc IDs", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "combine-vault",
    nodes: [
      {
        id: "landmine-claude-pin",
        title: "Claude Desktop Local Stdio MCP Servers Cannot Pin to the Sidebar",
        type: "landmine",
        status: "active-truth",
        scopes: ["domain:mcp"],
        body: "Original baseline body before concurrent updates.",
      },
      {
        id: "landmine-other-doc",
        title: "Unrelated Landmine",
        type: "landmine",
        status: "active-truth",
        scopes: ["domain:mcp"],
        body: "Unrelated document body.",
      },
    ],
  });

  const registryPath = path.join(makeTempRoot(t, "combine-reg-"), "registry.json");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: registryPath,
    siloHint: null,
  });
  t.after(() => handle.close());

  const targetPath = nodeRelativePath("landmine-claude-pin");
  const otherPath = nodeRelativePath("landmine-other-doc");

  // Stage 2 conflicting pending drafts on landmine-claude-pin + 1 unrelated draft on another doc.
  const stale1 = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "patch-node",
        targetNodeId: "landmine-claude-pin",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: targetPath,
        proposedMarkdown: makeCombinedMarkdown(
          "landmine-claude-pin",
          "Claude Desktop Local Stdio MCP Servers Cannot Pin to the Sidebar",
          "Conflicting draft A: + -> Plugins prompt location and 580px inline card height.",
        ),
        rationale: "Draft A from yesterday session.",
        producerId: "session-a",
        modelTier: "economy",
        scopes: ["domain:mcp"],
        provenanceRefs: [{ uri: "dsh-session:a", kind: "dsh-session" }],
      },
    },
    {},
  );
  const stale2 = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "patch-node",
        targetNodeId: "landmine-claude-pin",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: targetPath,
        proposedMarkdown: makeCombinedMarkdown(
          "landmine-claude-pin",
          "Claude Desktop Local Stdio MCP Servers Cannot Pin to the Sidebar",
          "Conflicting draft B: fullscreen user-gesture gate and pin-a-chat workflow.",
        ),
        rationale: "Draft B from yesterday session.",
        producerId: "session-b",
        modelTier: "economy",
        scopes: ["domain:mcp"],
        provenanceRefs: [{ uri: "dsh-session:b", kind: "dsh-session" }],
      },
    },
    {},
  );
  const unrelated = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "patch-node",
        targetNodeId: "landmine-other-doc",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: otherPath,
        proposedMarkdown: makeCombinedMarkdown(
          "landmine-other-doc",
          "Unrelated Landmine",
          "Unrelated pending edit that must never be retired.",
        ),
        rationale: "Unrelated draft.",
        producerId: "session-c",
        modelTier: "economy",
        scopes: ["domain:mcp"],
        provenanceRefs: [{ uri: "dsh-session:c", kind: "dsh-session" }],
      },
    },
    {},
  );

  // Invoke real model-facing `proposals_submit` tool passing both same-doc IDs plus the foreign ID.
  const tool = createProposalsSubmitTool({
    openRuntime: (wp) => openWorkspaceRuntime({ workspacePath: wp }),
  });
  const combinedResult = await tool.execute(
    {
      workspace_path: vault.dir,
      operation: "patch-node",
      target_node_id: "landmine-claude-pin",
      candidate_node_type: "landmine",
      candidate_epistemic_status: "active-truth",
      target_relative_path: targetPath,
      proposed_markdown: makeCombinedMarkdown(
        "landmine-claude-pin",
        "Claude Desktop Local Stdio MCP Servers Cannot Pin to the Sidebar",
        "Combined guidance: + -> Plugins, 580px inline height, fullscreen gesture gate, and pin-a-chat.",
      ),
      summary: "Combines both Claude Desktop 19.x drafts into one active-truth landmine.",
      rationale: "Resolved overlapping Claude Desktop findings into one clean draft.",
      scopes: ["domain:mcp"],
      replaces_proposal_ids: [
        stale1.proposal.proposalId,
        stale2.proposal.proposalId,
        unrelated.proposal.proposalId,
      ],
    },
    { workspacePath: vault.dir, sessionId: "combine-session" },
  );
  const combinedOut = combinedResult.value;

  assert.deepEqual(
    [...(combinedOut.supersededProposalIds ?? [])].sort(),
    [stale1.proposal.proposalId, stale2.proposal.proposalId].sort(),
    "only same-doc pending proposals must be retired",
  );

  const pendingList = await handle.service["proposals.list"](
    { workspacePath: vault.dir, statuses: ["pending"] },
    {},
  );
  const pendingForDoc = pendingList.items.filter(
    (entry) => entry.proposal.targetNodeId === "landmine-claude-pin",
  );
  assert.equal(pendingForDoc.length, 1, "Inbox must show only the 1 new combined draft for this doc");
  assert.equal(pendingForDoc[0]!.proposal.proposalId, combinedOut.proposalId);
  assert.equal(pendingForDoc[0]!.proposal.replacesProposalIds?.length, 2);

  // Unrelated doc draft remained pending.
  assert.equal(
    pendingList.items.some((entry) => entry.proposal.proposalId === unrelated.proposal.proposalId),
    true,
    "foreign-doc proposal must never be superseded",
  );

  // Dismiss combined draft, then restore superseded drafts via `proposals.restoreSuperseded`.
  await handle.service["proposals.review"](
    {
      workspacePath: vault.dir,
      review: {
        proposalId: combinedOut.proposalId,
        decision: "reject",
        reviewer: "human",
        reason: "Want to inspect originals again.",
      },
    },
    {},
  );
  const restored = await handle.service["proposals.restoreSuperseded"](
    {
      workspacePath: vault.dir,
      combinedProposalId: combinedOut.proposalId,
      reviewer: "human",
    },
    {},
  );
  assert.equal(restored.restoredCount, 2);
  const pendingAfterRestore = await handle.service["proposals.list"](
    { workspacePath: vault.dir, statuses: ["pending"], targetNodeId: "landmine-claude-pin" },
    {},
  );
  assert.equal(pendingAfterRestore.items.length, 2);
});

test("proposals.draftCombined runs Plane A Background AI directly and degrades cleanly when offline", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "ai-combine-vault",
    nodes: [
      {
        id: "landmine-auth-ttl",
        title: "Refresh Token Rotation",
        type: "landmine",
        status: "active-truth",
        scopes: ["domain:auth"],
        body: "Refresh tokens rotate every 7 days.",
      },
    ],
  });

  const targetPath = nodeRelativePath("landmine-auth-ttl");
  const mergedMd = nodeMarkdown({
    id: "landmine-auth-ttl",
    title: "Refresh Token Rotation",
    type: "landmine",
    status: "active-truth",
    scopes: ["domain:auth"],
    body: "Refresh tokens rotate every 7 days by default and support 14-day sliding windows on hardware-backed desktops.",
  });

  const mockPlaneALlm: WikiWizLlmAdapter = {
    isAvailable: () => true,
    resolveRoute: async () => ({ provider: "mock", model: "mock-frontier" }),
    complete: async () => `\`\`\`markdown\n${mergedMd}\n\`\`\``,
  };

  const registryPath = path.join(makeTempRoot(t, "ai-combine-reg-"), "registry.json");
  const homeDir = makeTempRoot(t, "ai-combine-home-");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: registryPath,
    homeDir,
    llm: mockPlaneALlm,
    hostLlm: mockPlaneALlm,
    siloHint: null,
  });
  t.after(() => handle.close());

  const p1 = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "patch-node",
        targetNodeId: "landmine-auth-ttl",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: targetPath,
        proposedMarkdown: nodeMarkdown({
          id: "landmine-auth-ttl",
          title: "Refresh Token Rotation",
          type: "landmine",
          status: "active-truth",
          scopes: ["domain:auth"],
          body: "Use 14-day sliding refresh windows on desktop.",
        }),
        rationale: "Desktop sliding window note.",
        producerId: "session-1",
        modelTier: "economy",
        scopes: ["domain:auth"],
        provenanceRefs: [{ uri: "dsh-session:1", kind: "dsh-session" }],
      },
    },
    {},
  );
  const p2 = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "patch-node",
        targetNodeId: "landmine-auth-ttl",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: targetPath,
        proposedMarkdown: nodeMarkdown({
          id: "landmine-auth-ttl",
          title: "Refresh Token Rotation",
          type: "landmine",
          status: "active-truth",
          scopes: ["domain:auth"],
          body: "Keep 7-day rotation baseline from audit.",
        }),
        rationale: "Audit baseline note.",
        producerId: "session-2",
        modelTier: "economy",
        scopes: ["domain:auth"],
        provenanceRefs: [{ uri: "dsh-session:2", kind: "dsh-session" }],
      },
    },
    {},
  );

  const combined = await handle.service["proposals.draftCombined"](
    {
      workspacePath: vault.dir,
      proposalIds: [p1.proposal.proposalId, p2.proposal.proposalId],
      targetNodeId: "landmine-auth-ttl",
    },
    {},
  );

  assert.equal(combined.mode, "ai-combined");
  assert.ok(combined.proposal);
  assert.equal(combined.proposal.producerId, "background-ai:combine");
  assert.deepEqual(
    [...combined.supersededProposalIds].sort(),
    [p1.proposal.proposalId, p2.proposal.proposalId].sort(),
  );

  const pending = await handle.service["proposals.list"](
    { workspacePath: vault.dir, statuses: ["pending"], targetNodeId: "landmine-auth-ttl" },
    {},
  );
  assert.equal(pending.items.length, 1);
  assert.equal(pending.items[0]!.proposal.proposalId, combined.proposal.proposalId);

  // Offline / no-LLM host degrades cleanly to `fallback` and keeps clean handoff fallback copy.
  const offlineHandle = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: registryPath,
    homeDir: makeTempRoot(t, "ai-combine-offline-home-"),
    llm: createNoopLlmAdapter(),
    hostLlm: createNoopLlmAdapter(),
    siloHint: null,
  });
  t.after(() => offlineHandle.close());

  const fallbackRes = await offlineHandle.service["proposals.draftCombined"](
    {
      workspacePath: vault.dir,
      proposalIds: [combined.proposal.proposalId],
      targetNodeId: "landmine-auth-ttl",
    },
    {},
  );
  assert.equal(fallbackRes.mode, "fallback");
  assert.deepEqual(fallbackRes.supersededProposalIds, []);

  const handoffRes = await offlineHandle.service["ai.handoffAction"](
    {
      workspacePath: vault.dir,
      action: "combine-conflict",
      prompt: "Combine updates",
    },
    {},
  );
  assert.equal(handoffRes.mode, "clipboard-fallback");
  assert.equal(/without extra API keys/iu.test(handoffRes.message), false);
  assert.match(handoffRes.message, /merge prompt/iu);
});
