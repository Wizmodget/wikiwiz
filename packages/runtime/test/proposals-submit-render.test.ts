/**
 * Regression tests for `proposals_submit` top-level description and rendered result footers (`WOS-168`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  PROPOSAL_OPERATIONS,
  WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
  createDefaultHostToolDependencies,
} from "../src/index.js";
import type { ProposalsSubmitToolArgs, ProposalsSubmitToolOutput } from "../src/index.js";
import { createProposalsSubmitTool } from "../src/tools/proposals-submit.js";
import { nodeMarkdown, seedVault } from "./support/vault-fixture.js";

const SAMPLE_ARGS: ProposalsSubmitToolArgs = {
  operation: "create-node",
  target_node_id: "arch-render-check",
  candidate_node_type: "architecture",
  candidate_epistemic_status: "active-truth",
  target_relative_path: "wiki/architecture/arch-render-check.md",
  proposed_markdown: "# Render check\n",
  rationale: "Check proposals_submit description and rendered output.",
};

test("proposals_submit description concisely lists all 5 operation enum values", () => {
  const tool = createProposalsSubmitTool(createDefaultHostToolDependencies());
  assert.equal(PROPOSAL_OPERATIONS.length, 5);
  for (const operation of [
    "create-node",
    "patch-node",
    "supersede-node",
    "flag-needs-review",
    "archive-node",
  ] as const) {
    assert.ok(
      tool.description.includes(operation),
      `expected proposals_submit description to include "${operation}": ${tool.description}`,
    );
  }
  for (const operation of PROPOSAL_OPERATIONS) {
    assert.ok(
      tool.description.includes(operation),
      `expected proposals_submit description to include "${operation}" from PROPOSAL_OPERATIONS`,
    );
  }
  assert.ok(
    tool.description.length < 500,
    `expected compact description (< 500 chars), got ${tool.description.length}`,
  );
});

test("proposals_submit Tier 2 auto-save render clarifies vault save and background sync commit while preserving compatibility substrings", () => {
  const tool = createProposalsSubmitTool(createDefaultHostToolDependencies());
  const output: ProposalsSubmitToolOutput = {
    proposalId: "prop-1",
    status: "accepted",
    fingerprintSha256: "a".repeat(64),
    targetNodeId: "arch-render-check",
    targetRelativePath: "wiki/architecture/arch-render-check.md",
    routingTier: "auto-saved",
    changeId: "chg-123",
  };

  const rendered = tool
    .renderResult(SAMPLE_ARGS, output)
    .map((block) => block.text)
    .join("\n\n");

  assert.ok(rendered.includes("Auto-saved directly (Tier 2)"), rendered);
  assert.ok(rendered.includes("1-click Undo"), rendered);
  assert.ok(rendered.includes("Recent changes"), rendered);
  assert.match(rendered, /saved directly to the vault/i);
  assert.match(rendered, /committed via background sync on Git-backed vaults/i);
  assert.ok(rendered.includes("changeId: chg-123"), rendered);
  assert.ok(rendered.length <= WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS);
});

test("proposals_submit staged and escalated renders keep Inbox staging wording without auto-save footer", () => {
  const tool = createProposalsSubmitTool(createDefaultHostToolDependencies());

  const staged = tool
    .renderResult(SAMPLE_ARGS, {
      proposalId: "prop-2",
      status: "pending",
      fingerprintSha256: "b".repeat(64),
      targetNodeId: "D099-render-check",
      targetRelativePath: "wiki/decisions/D099-render-check.md",
      routingTier: "inbox",
    })
    .map((block) => block.text)
    .join("\n\n");
  assert.ok(staged.includes("Staged in `.wikiwiz/staging.sqlite`"), staged);
  assert.ok(!staged.includes("Auto-saved directly (Tier 2)"), staged);

  const escalated = tool
    .renderResult(SAMPLE_ARGS, {
      proposalId: "prop-3",
      status: "pending",
      fingerprintSha256: "c".repeat(64),
      targetNodeId: "D099-render-check",
      targetRelativePath: "wiki/decisions/D099-render-check.md",
      routingTier: "inbox",
      escalationNote: "transcript unavailable",
    })
    .map((block) => block.text)
    .join("\n\n");
  assert.ok(escalated.includes("transcript unavailable"), escalated);
  assert.ok(!escalated.includes("Auto-saved directly (Tier 2)"), escalated);
});

test("proposals_submit execute renders the updated Tier 2 auto-save footer against a real vault", async (t) => {
  const vault = seedVault(t, { nodes: [] });
  const deps = createDefaultHostToolDependencies();
  const tool = createProposalsSubmitTool(deps);

  const result = await tool.execute(
    {
      ...SAMPLE_ARGS,
      proposed_markdown: nodeMarkdown({
        id: "arch-render-check",
        title: "Render check",
        type: "architecture",
        status: "active-truth",
        body: "Operational architecture fact for render verification.",
      }),
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "wos-168-render-test" },
  );

  assert.equal(result.value.routingTier, "auto-saved");
  assert.ok(result.renderedMarkdown.includes("Auto-saved directly (Tier 2)"));
  assert.match(result.renderedMarkdown, /saved directly to the vault/i);
  assert.match(result.renderedMarkdown, /committed via background sync/i);
  assert.ok(result.renderedMarkdown.includes("1-click Undo"));
  assert.ok(result.renderedMarkdown.includes("Recent changes"));
  assert.equal(result.prunerBudget.exceedsThreshold, false);
});
