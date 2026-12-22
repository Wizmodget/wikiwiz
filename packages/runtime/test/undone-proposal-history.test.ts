/**
 * WOS-171: End-to-end `proposals.list` `undoneAt` join from `recent_changes` (`D018`, `D019`).
 *
 * Uses the real `createWikiWizHostService` (`WorkspaceRuntime`, `.wikiwiz/staging.sqlite`,
 * `proposals.submit`, `proposals.review`, `changes.undo`, and `proposals.list`) with zero stubs.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createWikiWizHostService } from "../src/index.js";
import {
  makeTempRoot,
  nodeMarkdown,
  seedVault,
} from "./support/vault-fixture.js";

test("WOS-171: proposals.list joins recent_changes undoneAt onto accepted and edited-and-accepted history without mutating ProposalStatus", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos171-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const vault = seedVault(t, {
    workspaceId: "undone-history-test",
    nodes: [
      { id: "D171-base", title: "Base Decision" },
    ],
  });

  const handle = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: registryPath,
    homeDir,
    siloHint: null,
    includeInherited: true,
  });
  t.after(() => handle.close());

  // 1. Stage and accept a proposal (`accept` -> status "accepted").
  const acceptSub = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "create-node",
        targetNodeId: "D171-accept",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D171-accept.md",
        proposedMarkdown: nodeMarkdown({
          id: "D171-accept",
          title: "Accepted Decision to Undo",
          type: "decision",
          status: "ratified-decision",
          body: "Original accepted decision body.",
        }),
        rationale: "Stage a decision that will be accepted and later undone.",
        producerId: "wos-171-test",
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session:wos-171", kind: "dsh-session" }],
      },
    },
    {},
  );
  const acceptReview = await handle.service["proposals.review"](
    {
      workspacePath: vault.dir,
      review: {
        proposalId: acceptSub.proposal.proposalId,
        decision: "accept",
        reviewer: "human",
      },
    },
    {},
  );
  assert.equal(acceptReview.proposal.status, "accepted");
  assert.ok(acceptReview.changeId, "review must persist a recent_changes changeId");

  // 2. Stage and edit-and-ratify a proposal (`edit-and-ratify` -> status "edited-and-accepted").
  const editSub = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "create-node",
        targetNodeId: "D171-edit",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D171-edit.md",
        proposedMarkdown: nodeMarkdown({
          id: "D171-edit",
          title: "Edited Decision to Undo",
          type: "decision",
          status: "ratified-decision",
          body: "Draft decision body before human edit.",
        }),
        rationale: "Stage a decision that will be edited, accepted, and later undone.",
        producerId: "wos-171-test",
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session:wos-171", kind: "dsh-session" }],
      },
    },
    {},
  );
  const editReview = await handle.service["proposals.review"](
    {
      workspacePath: vault.dir,
      review: {
        proposalId: editSub.proposal.proposalId,
        decision: "edit-and-ratify",
        reviewer: "human",
        editedMarkdown: nodeMarkdown({
          id: "D171-edit",
          title: "Edited Decision to Undo",
          type: "decision",
          status: "ratified-decision",
          body: "Edited decision body ratified by human.",
        }),
      },
    },
    {},
  );
  assert.equal(editReview.proposal.status, "edited-and-accepted");
  assert.ok(editReview.changeId, "edit-and-ratify review must persist a recent_changes changeId");

  // 3. Stage one proposal left `pending` and one `rejected`.
  const pendingSub = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "create-node",
        targetNodeId: "D171-pending",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D171-pending.md",
        proposedMarkdown: nodeMarkdown({
          id: "D171-pending",
          title: "Pending Decision",
          type: "decision",
          status: "ratified-decision",
          body: "Still waiting in Inbox.",
        }),
        rationale: "Pending control item.",
        producerId: "wos-171-test",
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session:wos-171", kind: "dsh-session" }],
      },
    },
    {},
  );
  const rejectSub = await handle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "create-node",
        targetNodeId: "D171-rejected",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D171-rejected.md",
        proposedMarkdown: nodeMarkdown({
          id: "D171-rejected",
          title: "Rejected Decision",
          type: "decision",
          status: "ratified-decision",
          body: "Will be dismissed.",
        }),
        rationale: "Rejected control item.",
        producerId: "wos-171-test",
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session:wos-171", kind: "dsh-session" }],
      },
    },
    {},
  );
  await handle.service["proposals.review"](
    {
      workspacePath: vault.dir,
      review: {
        proposalId: rejectSub.proposal.proposalId,
        decision: "reject",
        reviewer: "human",
        reason: "Not needed in fixture.",
      },
    },
    {},
  );

  // Before undo: accepted & edited-and-accepted items have `undoneAt === null`.
  const beforeUndo = await handle.service["proposals.list"](
    {
      workspacePath: vault.dir,
      statuses: ["accepted", "edited-and-accepted"],
    },
    {},
  );
  const beforeAcceptItem = beforeUndo.items.find(
    (entry) => entry.proposal.proposalId === acceptSub.proposal.proposalId,
  );
  const beforeEditItem = beforeUndo.items.find(
    (entry) => entry.proposal.proposalId === editSub.proposal.proposalId,
  );
  assert.ok(beforeAcceptItem);
  assert.ok(beforeEditItem);
  assert.equal(beforeAcceptItem.proposal.status, "accepted");
  assert.equal(beforeAcceptItem.undoneAt, null);
  assert.equal(beforeEditItem.proposal.status, "edited-and-accepted");
  assert.equal(beforeEditItem.undoneAt, null);

  // 4. Undo both accepted changes via `changes.undo`.
  const undoAccept = await handle.service["changes.undo"](
    { workspacePath: vault.dir, changeId: acceptReview.changeId! },
    {},
  );
  assert.equal(undoAccept.undone, true);
  assert.equal(typeof undoAccept.receipt.undoneAt, "string");

  const undoEdit = await handle.service["changes.undo"](
    { workspacePath: vault.dir, changeId: editReview.changeId! },
    {},
  );
  assert.equal(undoEdit.undone, true);
  assert.equal(typeof undoEdit.receipt.undoneAt, "string");

  // 5. After undo: `ProposalStatus` stays immutable AND `undoneAt` is populated from `recent_changes`.
  const startedMs = performance.now();
  const afterUndo = await handle.service["proposals.list"](
    {
      workspacePath: vault.dir,
      statuses: ["accepted", "edited-and-accepted", "pending", "rejected"],
    },
    {},
  );
  const elapsedMs = performance.now() - startedMs;
  assert.ok(elapsedMs < 250, `expected fast proposals.list join, got ${elapsedMs.toFixed(2)}ms`);

  const afterAcceptItem = afterUndo.items.find(
    (entry) => entry.proposal.proposalId === acceptSub.proposal.proposalId,
  );
  const afterEditItem = afterUndo.items.find(
    (entry) => entry.proposal.proposalId === editSub.proposal.proposalId,
  );
  const afterPendingItem = afterUndo.items.find(
    (entry) => entry.proposal.proposalId === pendingSub.proposal.proposalId,
  );
  const afterRejectedItem = afterUndo.items.find(
    (entry) => entry.proposal.proposalId === rejectSub.proposal.proposalId,
  );

  assert.ok(afterAcceptItem);
  assert.equal(afterAcceptItem.proposal.status, "accepted");
  assert.equal(typeof afterAcceptItem.undoneAt, "string");
  assert.equal(afterAcceptItem.undoneAt, undoAccept.receipt.undoneAt);

  assert.ok(afterEditItem);
  assert.equal(afterEditItem.proposal.status, "edited-and-accepted");
  assert.equal(typeof afterEditItem.undoneAt, "string");
  assert.equal(afterEditItem.undoneAt, undoEdit.receipt.undoneAt);

  assert.ok(afterPendingItem);
  assert.equal(afterPendingItem.proposal.status, "pending");
  assert.equal(afterPendingItem.undoneAt, undefined);

  assert.ok(afterRejectedItem);
  assert.equal(afterRejectedItem.proposal.status, "rejected");
  assert.equal(afterRejectedItem.undoneAt, undefined);

  // Unused import check avoided: makeTempRoot is used in other suites; keep clean.
  void makeTempRoot;
});
