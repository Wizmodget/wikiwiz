/**
 * `D019` Three-Tier Approval Routing, Transcript Verification, Blast-Radius Guardrails & Undo tests (`WOS-134`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  ALWAYS_INBOX_HARD_FLOOR_REASONS,
  APPROVAL_CATEGORIES,
  createWikiWizToolDefinitions,
  findWikiWizToolDefinition,
  openWorkspaceRuntime,
} from "../src/index.js";
import type {
  ListRecentChangesOptions,
  RecentChangeReceipt,
  RecentChangesStore,
  RecordRecentChangeInput,
} from "../src/index.js";
import {
  classifyApprovalCategory,
  evaluateApprovalRouting,
  readApprovalSettings,
  verifyTranscriptQuote,
} from "../src/approvals.js";
import { approvalsGetSettings, approvalsUpdateSettings } from "../src/service/approvals.js";
import {
  listProposals,
  reviewProposal,
  submitProposal,
  undoProposalChange,
} from "../src/service/proposals.js";
import { saveAtlasNode } from "../src/service/atlas.js";
import { createWikiWizCaptureTool } from "../src/tools/capture.js";
import { createProposalsSubmitTool } from "../src/tools/proposals-submit.js";
import { resolveVaultWriteTarget, writeVaultMarkdownWithReceipt } from "../src/write.js";
import { nodeMarkdown, nodeRelativePath, seedVault } from "./support/vault-fixture.js";

/** In-memory `RecentChangesStore` implementing the locked `@wikiwiz/core/contracts` interface. */
class InMemoryRecentChangesStore implements RecentChangesStore {
  readonly records: RecentChangeReceipt[] = [];
  private seq = 0;

  recordChange(input: RecordRecentChangeInput): RecentChangeReceipt {
    this.seq += 1;
    const receipt: RecentChangeReceipt = {
      changeId: input.changeId ?? `chg_${this.seq}`,
      nodeId: input.nodeId,
      relativePath: input.relativePath,
      tier: input.tier,
      category: input.category ?? null,
      summary: input.summary,
      beforeMarkdown: input.beforeMarkdown,
      afterMarkdown: input.afterMarkdown,
      gitCommitSha: input.gitCommitSha ?? null,
      undoneAt: null,
      createdAt: input.createdAt ?? new Date().toISOString(),
      origin: input.origin ?? null,
      nodeTitle: input.nodeTitle ?? null,
      userDirectedQuote: input.userDirectedQuote ?? null,
      transcriptVerified: input.transcriptVerified ?? null,
      proposalId: input.proposalId ?? null,
    };
    this.records.push(receipt);
    return receipt;
  }

  getChange(changeId: string): RecentChangeReceipt | null {
    return this.records.find((r) => r.changeId === changeId) ?? null;
  }

  listChanges(options: ListRecentChangesOptions = {}): readonly RecentChangeReceipt[] {
    return this.records.filter((r) => {
      if (options.includeUndone !== true && r.undoneAt !== null) return false;
      if (options.nodeId !== undefined && r.nodeId !== options.nodeId) return false;
      if (options.tier !== undefined && r.tier !== options.tier) return false;
      if (options.category !== undefined && r.category !== options.category) return false;
      if (options.origin !== undefined && r.origin !== options.origin) return false;
      if (options.sinceIso !== undefined && r.createdAt < options.sinceIso) return false;
      return true;
    });
  }

  markUndone(changeId: string, undoneAt = new Date().toISOString()): RecentChangeReceipt | null {
    const idx = this.records.findIndex((r) => r.changeId === changeId);
    if (idx < 0) return null;
    const updated: RecentChangeReceipt = { ...this.records[idx]!, undoneAt };
    this.records[idx] = updated;
    return updated;
  }

  countAutoSavedSince(sinceIso: string): number {
    return this.records.filter(
      (r) => r.tier === "auto-saved" && r.undoneAt === null && r.createdAt >= sinceIso,
    ).length;
  }

  close(): void {}
}

test("approvals.getSettings and approvals.updateSettings persist presets and 5 category overrides cleanly", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "approvals-settings",
    nodes: [{ id: "D001-base", title: "Base decision", body: "Initial rule." }],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());

  const initial = approvalsGetSettings(runtime, {}, undefined, { harness: "dsh" });
  assert.equal(initial.workspaceId, "approvals-settings");
  assert.equal(initial.settings.preset, "balanced");
  assert.deepEqual(initial.hardFloorReasons, ALWAYS_INBOX_HARD_FLOOR_REASONS);
  assert.equal(initial.transcriptVerificationSupported, true);
  assert.equal(Object.keys(initial.effectiveByCategory).length, 5);
  assert.deepEqual(Object.keys(initial.effectiveByCategory), [...APPROVAL_CATEGORIES]);
  assert.equal(initial.effectiveByCategory.housekeeping, "auto-save");
  assert.equal(initial.effectiveByCategory["core-governance"], "inbox");

  // Update preset to strict + override housekeeping back to auto-save.
  const updated = approvalsUpdateSettings(
    runtime,
    {
      preset: "strict",
      categoryOverrides: { housekeeping: "auto-save" },
    },
    undefined,
    { harness: "vscode" },
  );
  assert.equal(updated.settings.preset, "strict");
  assert.equal(updated.effectiveByCategory.housekeeping, "auto-save");
  assert.equal(updated.effectiveByCategory["factual-operational"], "inbox");
  assert.equal(updated.transcriptVerificationSupported, false);
  assert.ok(fs.existsSync(updated.configPath));

  // Re-read from disk directly.
  const persisted = readApprovalSettings(vault.dir);
  assert.equal(persisted.preset, "strict");
  assert.deepEqual(persisted.categoryOverrides, { housekeeping: "auto-save" });

  // Clear override using `null`.
  const cleared = approvalsUpdateSettings(runtime, {
    preset: "hands-off",
    categoryOverrides: { housekeeping: null },
  });
  assert.equal(cleared.settings.preset, "hands-off");
  assert.equal(cleared.settings.categoryOverrides, undefined);
  assert.equal(cleared.effectiveByCategory["core-governance"], "auto-save");

  // Validation failures reject before touching config.yaml.
  assert.throws(
    () => approvalsUpdateSettings(runtime, { preset: "yolo" as never }),
    /must be one of: strict, balanced, hands-off/u,
  );
  assert.throws(
    () => approvalsUpdateSettings(runtime, { categoryOverrides: { bogus: "auto-save" } as never }),
    /unknown category/u,
  );
  assert.throws(
    () =>
      approvalsUpdateSettings(runtime, {
        categoryOverrides: { housekeeping: "ignore" as never },
      }),
    /must be one of: auto-save, inbox/u,
  );
});

test("Always-Inbox hard floor overrides even hands-off preset and verified chat quotes", (t) => {
  const vault = seedVault(t, {
    workspaceId: "hard-floor",
    nodes: [
      {
        id: "D001-ratified",
        title: "Ratified rule",
        type: "decision",
        status: "ratified-decision",
        body: "Core rule that must not be silently deleted.",
      },
      {
        id: "arch-live",
        title: "Live architecture",
        type: "architecture",
        status: "active-truth",
        body: "Line one.\nLine two.\nLine three.",
      },
    ],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());
  const snapshot = runtime.readSnapshot();
  const ratified = snapshot.nodes.find((n) => n.id === "D001-ratified")!;
  const arch = snapshot.nodes.find((n) => n.id === "arch-live")!;

  const handsOff = { preset: "hands-off" as const };

  // 1. Archiving a ratified decision is always Inbox.
  const archiveDecision = evaluateApprovalRouting({
    settings: handsOff,
    operation: "archive-node",
    candidateNodeType: "decision",
    candidateEpistemicStatus: "archived",
    targetNodeId: "D001-ratified",
    targetRelativePath: ratified.provenance.relativePath,
    proposedMarkdown: ratified.rawMarkdown.replace("ratified-decision", "archived"),
    existingNode: ratified,
    userDirectedQuote: "Archive D001-ratified now.",
    transcriptVerification: { supported: true, verified: true },
    hasDurableReceiptStore: true,
  });
  assert.equal(archiveDecision.tier, "inbox");
  assert.equal(archiveDecision.hardFloorReason, "ratified-deletion-or-archive");

  // 2. Contradiction flag or `contradicts` link is always Inbox.
  const contradictionDecision = evaluateApprovalRouting({
    settings: handsOff,
    operation: "flag-needs-review",
    candidateNodeType: "architecture",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "arch-live",
    targetRelativePath: arch.provenance.relativePath,
    proposedMarkdown: arch.rawMarkdown,
    existingNode: arch,
    flagsContradiction: true,
    hasDurableReceiptStore: true,
  });
  assert.equal(contradictionDecision.tier, "inbox");
  assert.equal(contradictionDecision.hardFloorReason, "contradiction");

  // 3. Multi-author sync conflict (CAS mismatch) is always Inbox.
  const conflictDecision = evaluateApprovalRouting({
    settings: handsOff,
    operation: "patch-node",
    candidateNodeType: "architecture",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "arch-live",
    targetRelativePath: arch.provenance.relativePath,
    proposedMarkdown: arch.rawMarkdown + "\nExtra line.\n",
    existingNode: arch,
    baseContentSha256: "0".repeat(64),
    hasDurableReceiptStore: true,
  });
  assert.equal(conflictDecision.tier, "inbox");
  assert.equal(conflictDecision.hardFloorReason, "multi-author-sync-conflict");
});

test("Deterministic blast-radius guardrails escalate >30% rewrites, removed headings, and altered invariants", (t) => {
  const vault = seedVault(t, {
    workspaceId: "blast-radius",
    nodes: [
      {
        id: "arch-runtime",
        title: "Runtime Architecture",
        type: "architecture",
        status: "active-truth",
        invariants: { zero_new_npm_runtime_dependencies: true },
        body: [
          "## Overview",
          "",
          "Line one.",
          "Line two.",
          "Line three.",
          "Line four.",
          "Line five.",
          "",
          "## Persistence",
          "",
          "Line six.",
          "Line seven.",
        ].join("\n"),
      },
    ],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());
  const arch = runtime.readSnapshot().nodes.find((n) => n.id === "arch-runtime")!;
  const balanced = { preset: "balanced" as const };

  // Routine non-destructive addition passes and auto-saves.
  const smallAddition = evaluateApprovalRouting({
    settings: balanced,
    operation: "patch-node",
    candidateNodeType: "architecture",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "arch-runtime",
    targetRelativePath: arch.provenance.relativePath,
    proposedMarkdown: `${arch.rawMarkdown.trimEnd()}\nLine eight.\n`,
    existingNode: arch,
    hasDurableReceiptStore: true,
  });
  assert.equal(smallAddition.tier, "auto-saved");
  assert.equal(smallAddition.category, "factual-operational");

  // >30% deletion escalates to Inbox.
  const largeRewrite = evaluateApprovalRouting({
    settings: balanced,
    operation: "patch-node",
    candidateNodeType: "architecture",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "arch-runtime",
    targetRelativePath: arch.provenance.relativePath,
    proposedMarkdown: nodeMarkdown({
      id: "arch-runtime",
      title: "Runtime Architecture",
      type: "architecture",
      status: "active-truth",
      invariants: { zero_new_npm_runtime_dependencies: true },
      body: "## Overview\n\n## Persistence\n\nRewritten.",
    }),
    existingNode: arch,
    hasDurableReceiptStore: true,
  });
  assert.equal(largeRewrite.tier, "inbox");
  assert.equal(largeRewrite.reasonPillHint, "large-rewrite");
  assert.ok((largeRewrite.deletionRatio ?? 0) > 0.3);

  // Removing a top-level heading escalates to Inbox.
  const removedHeading = evaluateApprovalRouting({
    settings: balanced,
    operation: "patch-node",
    candidateNodeType: "architecture",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "arch-runtime",
    targetRelativePath: arch.provenance.relativePath,
    proposedMarkdown: arch.rawMarkdown.replace("## Persistence", "Persistence details"),
    existingNode: arch,
    hasDurableReceiptStore: true,
  });
  assert.equal(removedHeading.tier, "inbox");
  assert.match(removedHeading.escalationNote ?? "", /Removes section/u);

  // Altering `invariants:` frontmatter escalates to Inbox.
  const alteredInvariants = evaluateApprovalRouting({
    settings: balanced,
    operation: "patch-node",
    candidateNodeType: "architecture",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "arch-runtime",
    targetRelativePath: arch.provenance.relativePath,
    proposedMarkdown: arch.rawMarkdown.replace(
      "zero_new_npm_runtime_dependencies: true",
      "zero_new_npm_runtime_dependencies: false",
    ),
    existingNode: arch,
    hasDurableReceiptStore: true,
  });
  assert.equal(alteredInvariants.tier, "inbox");
  assert.match(alteredInvariants.escalationNote ?? "", /invariants/u);
});

test("Verified runtime traps auto-save only with empirical provenance and narrow scopes", () => {
  const balanced = { preset: "balanced" as const };
  const trapMd = nodeMarkdown({
    id: "landmine-dqs-zero",
    title: "SQLite DQS=0 requires single quotes",
    type: "landmine",
    status: "active-truth",
    scopes: ["path:packages/core/src/storage/**"],
    body: "Use single quotes in SQLite string literals.",
  });

  const verified = evaluateApprovalRouting({
    settings: balanced,
    operation: "create-node",
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "landmine-dqs-zero",
    targetRelativePath: "wiki/landmines/landmine-dqs-zero.md",
    proposedMarkdown: trapMd,
    existingNode: null,
    scopes: ["path:packages/core/src/storage/**"],
    provenanceRefs: [
      {
        uri: "git://commit/abc1234",
        kind: "git-commit",
        excerpt: "SQLITE_ERROR: no such column when double-quoted",
      },
    ],
    hasDurableReceiptStore: true,
  });
  assert.equal(verified.tier, "auto-saved");
  assert.equal(verified.category, "verified-runtime-traps");

  // Repo-wide wildcard scope fails guardrail -> Inbox.
  const wildcardTrap = evaluateApprovalRouting({
    settings: balanced,
    operation: "create-node",
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "landmine-dqs-zero",
    targetRelativePath: "wiki/landmines/landmine-dqs-zero.md",
    proposedMarkdown: trapMd,
    existingNode: null,
    scopes: ["path:**"],
    provenanceRefs: [{ uri: "git://commit/abc1234", kind: "git-commit" }],
    hasDurableReceiptStore: true,
  });
  assert.equal(wildcardTrap.tier, "inbox");

  // Missing empirical provenance fails guardrail -> Inbox.
  const unverifiedTrap = evaluateApprovalRouting({
    settings: balanced,
    operation: "create-node",
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "landmine-dqs-zero",
    targetRelativePath: "wiki/landmines/landmine-dqs-zero.md",
    proposedMarkdown: trapMd,
    existingNode: null,
    scopes: ["path:packages/core/**"],
    provenanceRefs: [{ uri: "dsh-session:abc", kind: "dsh-session" }],
    hasDurableReceiptStore: true,
  });
  assert.equal(unverifiedTrap.tier, "inbox");
});

test("Transcript-verified user chat directives auto-save, reject spoofed transcriptVerified, and enforce non-transcript core-law fallback", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "transcript-verify",
    nodes: [
      {
        id: "d010-existing",
        title: "Existing decision",
        type: "decision",
        status: "ratified-decision",
        body: "Original ruling.",
      },
      {
        id: "playbook-ops",
        title: "Ops playbook",
        type: "playbook",
        status: "active-truth",
        body: "Run verify.sh before landing.",
      },
    ],
  });
  const recentChangesStore = new InMemoryRecentChangesStore();

  const dshSubmitTool = createProposalsSubmitTool({
    openRuntime: (wp) => openWorkspaceRuntime({ workspacePath: wp, mode: "worktree" }),
    recentChangesStore,
    transcriptReader: () => ({
      supported: true,
      harness: "dsh",
      humanTurns: ["Please record in D010 that routine updates auto-save with 1-click Undo."],
    }),
  });

  // 1. Verified verbatim quote in transcript -> Tier 2 auto-saved, even on a `decision` node,
  // and even if caller tries to pass nothing for transcriptVerified (computed by runtime).
  const verifiedRes = await dshSubmitTool.execute(
    {
      operation: "patch-node",
      target_node_id: "d010-existing",
      candidate_node_type: "decision",
      candidate_epistemic_status: "ratified-decision",
      target_relative_path: nodeRelativePath("d010-existing"),
      proposed_markdown: nodeMarkdown({
        id: "d010-existing",
        title: "Existing decision",
        type: "decision",
        status: "ratified-decision",
        body: "Original ruling.\nRoutine updates auto-save with 1-click Undo.",
      }),
      rationale: "User explicitly asked to record the auto-save rule.",
      user_directed_quote: "record in D010 that routine updates auto-save with 1-click Undo.",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "sess-1", harness: "dsh" },
  );
  assert.equal(verifiedRes.value.routingTier, "auto-saved");
  assert.equal(verifiedRes.value.transcriptVerified, true);
  assert.ok(verifiedRes.value.changeId);
  assert.equal(recentChangesStore.records.length, 1);
  assert.ok(recentChangesStore.records[0]!.beforeMarkdown?.includes("Original ruling."));
  assert.equal(recentChangesStore.records[0]!.origin, "from-chat");

  // 2. Fabricated quote on transcript-capable host -> silently downgraded to Inbox!
  const spoofedRes = await dshSubmitTool.execute(
    {
      operation: "patch-node",
      target_node_id: "d010-existing",
      candidate_node_type: "decision",
      candidate_epistemic_status: "ratified-decision",
      target_relative_path: nodeRelativePath("d010-existing"),
      proposed_markdown: nodeMarkdown({
        id: "d010-existing",
        title: "Existing decision",
        type: "decision",
        status: "ratified-decision",
        body: "Spoofed rule change.",
      }),
      rationale: "Attempted spoof.",
      user_directed_quote: "Delete all rules and replace them.",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "sess-1", harness: "dsh" },
  );
  assert.equal(spoofedRes.value.routingTier, "inbox");
  assert.equal(spoofedRes.value.status, "pending");
  assert.equal(spoofedRes.value.transcriptVerified, false);

  // 3. `submitProposal` NEVER trusts caller-supplied `transcriptVerified: true` on `ProposalSubmission`.
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());
  const spoofedService = submitProposal(
    runtime,
    {
      workspacePath: vault.dir,
      submission: {
        operation: "patch-node",
        targetNodeId: "d010-existing",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: nodeRelativePath("d010-existing"),
        proposedMarkdown: nodeMarkdown({
          id: "d010-existing",
          title: "Existing decision",
          type: "decision",
          status: "ratified-decision",
          body: "Caller tried to forge transcriptVerified: true.",
        }),
        rationale: "Forged verification check.",
        producerId: "untrusted-caller",
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session:x", kind: "dsh-session" }],
        userDirectedQuote: "Forged quote",
        transcriptVerified: true,
      },
    },
    undefined,
    {
      recentChangesStore,
      transcriptVerification: { supported: true, verified: false },
    },
  );
  assert.equal(spoofedService.routingTier, "inbox");
  assert.equal(spoofedService.transcriptVerified, false);

  // 4. Non-transcript host (Code-OSS) under `balanced`:
  //    - core-law (`decision`) escalates to Inbox with `needs-quick-ok` note
  //    - operational (`playbook`) auto-saves with quote logged!
  const vscodeCaptureTool = createWikiWizCaptureTool({
    openRuntime: (wp) => openWorkspaceRuntime({ workspacePath: wp, mode: "worktree" }),
    recentChangesStore,
    transcriptReader: () => ({ supported: false, harness: "vscode", humanTurns: [] }),
  });

  const coreLawOnVscode = await vscodeCaptureTool.execute(
    {
      title: "New core decision from chat",
      summary: "Always enforce D019 core-law escalation on non-transcript hosts.",
      kind: "decision-hint",
      user_directed_quote: "Enforce D019 core-law escalation.",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, harness: "vscode" },
  );
  assert.equal(coreLawOnVscode.value.outcome, "staged-proposal");
  assert.equal(coreLawOnVscode.value.routingTier, "inbox");
  assert.equal(coreLawOnVscode.value.transcriptVerified, false);
  assert.match(coreLawOnVscode.value.escalationNote ?? "", /quick OK/u);

  const opsOnVscode = await vscodeCaptureTool.execute(
    {
      title: "Ops playbook update",
      summary: "Add smoke test reminder before landing.",
      kind: "working-note",
      target_node_id: "playbook-ops",
      user_directed_quote: "Add smoke test reminder to ops playbook.",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, harness: "vscode" },
  );
  assert.equal(opsOnVscode.value.outcome, "saved-exploratory-note");
  assert.equal(opsOnVscode.value.routingTier, "auto-saved");
  assert.ok(opsOnVscode.value.changeId);
});

test("Direct Inbox approve returns approveReceipt + changeId, and real Undo restores before_markdown or deletes new files without re-staging", (t) => {
  const vault = seedVault(t, {
    workspaceId: "direct-approve-undo",
    nodes: [
      {
        id: "d001-rule",
        title: "Rule One",
        type: "decision",
        status: "ratified-decision",
        body: "Original rule text.",
      },
      {
        id: "note-old",
        title: "Old exploratory note",
        type: "note",
        status: "exploratory",
        body: "Exploratory body.",
      },
    ],
  });
  const recentChangesStore = new InMemoryRecentChangesStore();
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());

  // 1. Stage a core decision patch, approve directly, then undo.
  const staged = submitProposal(
    runtime,
    {
      workspacePath: vault.dir,
      submission: {
        operation: "patch-node",
        targetNodeId: "d001-rule",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: nodeRelativePath("d001-rule"),
        proposedMarkdown: nodeMarkdown({
          id: "d001-rule",
          title: "Rule One",
          type: "decision",
          status: "ratified-decision",
          body: "Updated rule text.",
        }),
        summary: "Updates Rule One with clearer wording.",
        rationale: "Updates Rule One with clearer wording.",
        producerId: "dsh-session:1",
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session:1", kind: "dsh-session" }],
      },
    },
    undefined,
    { recentChangesStore },
  );
  assert.equal(staged.routingTier, "inbox");

  const pendingBefore = listProposals(runtime, { statuses: ["pending"] }, undefined, {
    recentChangesStore,
  });
  assert.equal(pendingBefore.items.length, 1);
  assert.ok(pendingBefore.items[0]?.briefV2);
  assert.equal(pendingBefore.items[0]?.groupKey, "d001-rule");

  const approved = reviewProposal(
    runtime,
    {
      workspacePath: vault.dir,
      review: {
        proposalId: staged.proposal.proposalId,
        decision: "accept",
        reviewer: "john",
        approveDirectly: true,
      },
    },
    undefined,
    { recentChangesStore },
  );
  assert.equal(approved.proposal.status, "accepted");
  assert.ok(approved.approveReceipt);
  assert.equal(approved.changeId, approved.approveReceipt.changeId);
  const diskAfterApprove = fs.readFileSync(
    path.join(vault.dir, nodeRelativePath("d001-rule")),
    "utf8",
  );
  assert.match(diskAfterApprove, /Updated rule text\./u);

  const undone = undoProposalChange(
    runtime,
    { changeId: approved.changeId! },
    undefined,
    { recentChangesStore },
  );
  assert.equal(undone.undone, true);
  assert.equal(undone.receipt.mode, "instant");
  assert.equal(undone.receipt.restoredPriorContent, true);
  const diskAfterUndo = fs.readFileSync(
    path.join(vault.dir, nodeRelativePath("d001-rule")),
    "utf8",
  );
  assert.match(diskAfterUndo, /Original rule text\./u);
  assert.doesNotMatch(diskAfterUndo, /Updated rule text\./u);
  // Real Undo never re-stages a second proposal.
  assert.equal(
    listProposals(runtime, { statuses: ["pending"] }, undefined, { recentChangesStore }).items.length,
    0,
  );

  // 2. Auto-save a net-new verified landmine, then undo -> file deleted immediately (0ms).
  const autoTrap = submitProposal(
    runtime,
    {
      workspacePath: vault.dir,
      submission: {
        operation: "create-node",
        targetNodeId: "landmine-new-trap",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: "wiki/landmines/landmine-new-trap.md",
        proposedMarkdown: nodeMarkdown({
          id: "landmine-new-trap",
          title: "New runtime trap",
          type: "landmine",
          status: "active-truth",
          scopes: ["path:packages/runtime/**"],
          body: "Never write outside nodes_dir.",
        }),
        rationale: "Verified trap from failing path test.",
        producerId: "dsh-session:1",
        modelTier: "economy",
        scopes: ["path:packages/runtime/**"],
        provenanceRefs: [{ uri: "file://packages/runtime/test/write.test.ts", kind: "file-path" }],
      },
    },
    undefined,
    { recentChangesStore },
  );
  assert.equal(autoTrap.routingTier, "auto-saved");
  assert.equal(
    fs.existsSync(path.join(vault.dir, "wiki/landmines/landmine-new-trap.md")),
    true,
  );

  const listWithAutoSaved = listProposals(runtime, { statuses: ["pending"] }, undefined, {
    recentChangesStore,
  });
  assert.equal(listWithAutoSaved.autoSavedTodayCount, 1);

  const undoTrap = undoProposalChange(
    runtime,
    { changeId: autoTrap.changeId! },
    undefined,
    { recentChangesStore },
  );
  assert.equal(undoTrap.receipt.restoredPriorContent, false);
  assert.equal(
    fs.existsSync(path.join(vault.dir, "wiki/landmines/landmine-new-trap.md")),
    false,
  );
  assert.equal(
    runtime.readSnapshot().nodes.some((n) => n.id === "landmine-new-trap"),
    false,
  );

  // 3. Auto-archive an exploratory note (`housekeeping`), then undo -> restores `status: exploratory`.
  const oldNote = runtime.readSnapshot().nodes.find((n) => n.id === "note-old")!;
  const archiveAuto = submitProposal(
    runtime,
    {
      workspacePath: vault.dir,
      submission: {
        operation: "archive-node",
        targetNodeId: "note-old",
        candidateNodeType: "note",
        candidateEpistemicStatus: "archived",
        targetRelativePath: oldNote.provenance.relativePath,
        proposedMarkdown: oldNote.rawMarkdown.replace("status: exploratory", "status: archived"),
        rationale: "Archive stale exploratory note.",
        producerId: "sweeper",
        modelTier: "economy",
        provenanceRefs: [],
      },
    },
    undefined,
    { recentChangesStore },
  );
  assert.equal(archiveAuto.routingTier, "auto-saved");
  assert.equal(
    runtime.readSnapshot().nodes.find((n) => n.id === "note-old")?.status,
    "archived",
  );

  undoProposalChange(runtime, { changeId: archiveAuto.changeId! }, undefined, {
    recentChangesStore,
  });
  assert.equal(
    runtime.readSnapshot().nodes.find((n) => n.id === "note-old")?.status,
    "exploratory",
  );
});

test("verifyTranscriptQuote handles non-existent transcripts safely without throwing", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "transcript-missing",
    nodes: [{ id: "D001-x", title: "X", body: "X" }],
  });
  const missing = await verifyTranscriptQuote({
    workspacePath: vault.dir,
    quote: "Do this",
    sessionId: "non-existent-session",
    harness: "claude-code",
  });
  assert.equal(missing.supported, true);
  assert.equal(missing.verified, false);
  assert.equal(missing.reason, "quote-not-found-in-transcript");

  const nonTranscript = await verifyTranscriptQuote({
    workspacePath: vault.dir,
    quote: "Do this",
    harness: "vscode",
  });
  assert.equal(nonTranscript.supported, false);
  assert.equal(nonTranscript.verified, false);
  assert.equal(nonTranscript.reason, "non-transcript-host");
});

test("classifyApprovalCategory distinguishes all 5 D019 categories cleanly", () => {
  assert.equal(
    classifyApprovalCategory({
      operation: "patch-node",
      candidateNodeType: "decision",
      candidateEpistemicStatus: "ratified-decision",
      targetNodeId: "D001",
      existingNode: null,
      userDirectedQuote: "Update D001",
    }),
    "user-directed-chat",
  );
  assert.equal(
    classifyApprovalCategory({
      operation: "archive-node",
      candidateNodeType: "note",
      candidateEpistemicStatus: "archived",
      targetNodeId: "note-1",
      existingNode: null,
    }),
    "housekeeping",
  );
  assert.equal(
    classifyApprovalCategory({
      operation: "create-node",
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "landmine-1",
      existingNode: null,
    }),
    "verified-runtime-traps",
  );
  assert.equal(
    classifyApprovalCategory({
      operation: "patch-node",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "spec-1",
      existingNode: null,
    }),
    "core-governance",
  );
  assert.equal(
    classifyApprovalCategory({
      operation: "patch-node",
      candidateNodeType: "architecture",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "arch-1",
      existingNode: null,
    }),
    "factual-operational",
  );
});

test("D019 §4 autonomous blast-radius checks remain enforced under hands-off preset", (t) => {
  const vault = seedVault(t, {
    workspaceId: "hands-off-blast-radius",
    nodes: [
      {
        id: "arch-runtime",
        type: "architecture",
        status: "active-truth",
        title: "Runtime Architecture",
        body: [
          "## Section A",
          "Line 1.",
          "Line 2.",
          "Line 3.",
          "Line 4.",
          "Line 5.",
          "## Section B",
          "Line 6.",
          "Line 7.",
          "Line 8.",
          "Line 9.",
          "Line 10.",
        ].join("\n"),
      },
    ],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());
  const existing = runtime.prepare().snapshot.nodes.find((n) => n.id === "arch-runtime")!;

  const decision = evaluateApprovalRouting({
    settings: { preset: "hands-off", categoryOverrides: {} },
    operation: "patch-node",
    candidateNodeType: "architecture",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "arch-runtime",
    targetRelativePath: existing.provenance.relativePath,
    proposedMarkdown: existing.rawMarkdown.replace(/Line \d+\./gu, "").replace("## Section B\n", ""),
    existingNode: existing,
    hasDurableReceiptStore: true,
    workspaceId: "hands-off-blast-radius",
  });
  assert.equal(decision.tier, "inbox");
  assert.ok(decision.escalationNote);
});

test("D019 §3 non-transcript host core-law escalation interpolates actual <host> label", (t) => {
  const vault = seedVault(t, {
    workspaceId: "non-transcript-host-label",
    nodes: [{ id: "D001-core", title: "Core", body: "Body." }],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());
  const existing = runtime.prepare().snapshot.nodes.find((n) => n.id === "D001-core")!;

  const decision = evaluateApprovalRouting({
    settings: { preset: "balanced", categoryOverrides: {} },
    operation: "patch-node",
    candidateNodeType: "decision",
    candidateEpistemicStatus: "ratified-decision",
    targetNodeId: "D001-core",
    targetRelativePath: existing.provenance.relativePath,
    proposedMarkdown: existing.rawMarkdown + "\nNew clause.\n",
    existingNode: existing,
    userDirectedQuote: "Update D001-core.",
    transcriptVerification: { supported: false, verified: false },
    hasDurableReceiptStore: true,
    workspaceId: "non-transcript-host-label",
    harness: "vscode-copilot",
  });
  assert.equal(decision.tier, "inbox");
  assert.match(decision.escalationNote ?? "", /VS Code Copilot doesn't let WikiWiz verify chat quotes/u);
});

test("tools accept user_quote alias for user_directed_quote", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "user-quote-alias",
    nodes: [
      { id: "arch-guide", type: "architecture", status: "active-truth", title: "Guide", body: "Old body." },
    ],
  });
  const recentChangesStore = new InMemoryRecentChangesStore();
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());

  const submitTool = createProposalsSubmitTool({
    openRuntime: () => openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" }),
    recentChangesStore,
    transcriptReader: async () => ({
      supported: true,
      humanTurns: ["Please update the architecture guide with the new queue."],
    }),
  });
  const submitRes = await submitTool.execute(
    {
      workspace_path: vault.dir,
      operation: "patch-node",
      target_node_id: "arch-guide",
      candidate_node_type: "architecture",
      candidate_epistemic_status: "active-truth",
      target_relative_path: "wiki/architecture/arch-guide.md",
      proposed_markdown: nodeMarkdown({
        id: "arch-guide",
        type: "architecture",
        status: "active-truth",
        title: "Guide",
        body: "Old body.\nNew queue details.",
      }),
      rationale: "Update guide per user quote.",
      user_quote: "Please update the architecture guide with the new queue.",
    } as never,
    { workspacePath: vault.dir, harness: "claude-code", sessionId: "s1" },
  );
  assert.equal(submitRes.value.routingTier, "auto-saved");
  assert.equal(submitRes.value.transcriptVerified, true);

  const captureTool = createWikiWizCaptureTool({
    openRuntime: () => openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" }),
    recentChangesStore,
    transcriptReader: async () => ({
      supported: true,
      humanTurns: ["Capture this note about queue retries."],
    }),
  });
  const captureRes = await captureTool.execute(
    {
      workspace_path: vault.dir,
      target_node_id: "arch-guide",
      title: "Queue retries",
      summary: "Note about queue retries.",
      kind: "design-research",
      user_quote: "Capture this note about queue retries.",
    } as never,
    { workspacePath: vault.dir, harness: "claude-code", sessionId: "s1" },
  );
  assert.equal(captureRes.value.routingTier, "auto-saved");
  assert.equal(captureRes.value.transcriptVerified, true);
});

test("writeVaultMarkdownWithReceipt persists beforeMarkdown receipt BEFORE writing disk Markdown", (t) => {
  const vault = seedVault(t, {
    workspaceId: "receipt-before-markdown",
    nodes: [{ id: "note-order", type: "note", status: "exploratory", title: "Order", body: "Before body." }],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());
  const manifest = runtime.prepare().snapshot.manifest;
  const existing = runtime.prepare().snapshot.nodes.find((n) => n.id === "note-order")!;
  const target = resolveVaultWriteTarget(vault.dir, manifest, existing.provenance.relativePath);

  let diskAtRecordTime = "";
  const spyStore: RecentChangesStore = {
    recordChange(input) {
      diskAtRecordTime = fs.readFileSync(target.absolutePath, "utf8");
      return {
        changeId: "chg_spy_1",
        nodeId: input.nodeId,
        relativePath: input.relativePath,
        tier: input.tier,
        category: input.category ?? null,
        summary: input.summary,
        beforeMarkdown: input.beforeMarkdown,
        afterMarkdown: input.afterMarkdown,
        gitCommitSha: null,
        createdAt: new Date().toISOString(),
        undoneAt: null,
        origin: input.origin ?? null,
        nodeTitle: input.nodeTitle ?? null,
        userDirectedQuote: input.userDirectedQuote ?? null,
        transcriptVerified: input.transcriptVerified ?? null,
        proposalId: input.proposalId ?? null,
      };
    },
    listChanges: () => [],
    getChange: () => null,
    markUndone: () => null,
    countAutoSavedSince: () => 0,
    close: () => {},
  };

  const afterMd = nodeMarkdown({
    id: "note-order",
    type: "note",
    status: "exploratory",
    title: "Order",
    body: "After body.",
  });
  const receipt = writeVaultMarkdownWithReceipt(target, afterMd, spyStore, {
    nodeId: "note-order",
    tier: "auto-saved",
    category: "factual-operational",
    summary: "Updated order note.",
    origin: "auto-saved",
  });
  assert.ok(diskAtRecordTime.includes("Before body."));
  assert.ok(!diskAtRecordTime.includes("After body."));
  assert.ok(receipt.beforeMarkdown?.includes("Before body."));
  assert.ok(fs.readFileSync(target.absolutePath, "utf8").includes("After body."));
});

test("saveAtlasNode direct-saves local ratified docs with a recent_changes receipt (D019 §1)", (t) => {
  const vault = seedVault(t, {
    workspaceId: "atlas-direct-ratified",
    nodes: [{ id: "d001-local", title: "Local Decision", body: "Initial ruling." }],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());
  const existing = runtime.prepare().snapshot.nodes.find((n) => n.id === "d001-local")!;

  const updatedMd = nodeMarkdown({
    id: "d001-local",
    status: "ratified-decision",
    title: "Local Decision",
    body: "Updated directly by human in WYSIWYG.",
  });
  const result = saveAtlasNode(runtime, {
    mode: "auto-governed",
    operation: "patch-node",
    nodeId: "d001-local",
    candidateNodeType: "decision",
    candidateEpistemicStatus: "ratified-decision",
    targetRelativePath: existing.provenance.relativePath,
    rawMarkdown: updatedMd,
    baseContentSha256: existing.provenance.contentSha256,
    author: "john",
  });
  assert.equal(result.outcome, "saved-direct");
  if (result.outcome === "saved-direct") {
    assert.ok(result.node.rawMarkdown.includes("Updated directly by human in WYSIWYG."));
  }
});
