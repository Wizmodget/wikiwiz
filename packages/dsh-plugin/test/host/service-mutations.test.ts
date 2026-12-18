/**
 * Host mutation RPC tests (`WOS-5`, `test/host/service-mutations.test.ts`).
 *
 * Covers `atlas.saveNode` (`D003` governed direct write vs staged Context Diff) and the
 * Ratification Inbox trio (`proposals.list` / `proposals.submit` / `proposals.review`) against
 * disposable `os.tmpdir()` vaults built by `./helpers/vault-fixture.ts` only.
 *
 * Every assertion runs 100% offline against a real working-tree runtime + the disposable
 * `.wikiwiz/*.sqlite` sidecars the runtime lazily opens.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

import { openRecentChangesStore } from "@wikiwiz/core";

import type {
  EpistemicStatus,
  NodeType,
  ProposalOperation,
  ProposalProducerTier,
  ProposalReviewInput,
  ProposalSubmission,
  StagedProposalRecord,
  WikiNode,
} from "@wikiwiz/core";

import type { ProposalsListResult } from "../../src/contracts/rpc.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { saveAtlasNode } from "@wikiwiz/runtime/service/atlas.js";
import {
  listProposals,
  reviewProposal,
  submitProposal,
} from "@wikiwiz/runtime/service/proposals.js";
import { DEFAULT_FIXTURE_NODES, createVaultFixture } from "./helpers/vault-fixture.js";
import type { VaultFixture } from "./helpers/vault-fixture.js";

const EXPLORATORY_NOTE_ID = "note-exploratory-scratch";
const EXPLORATORY_NOTE_PATH = `wiki/${EXPLORATORY_NOTE_ID}.md`;
const RATIFIED_PRINCIPLE_ID = "principle-context-first";
const RATIFIED_PRINCIPLE_PATH = `wiki/${RATIFIED_PRINCIPLE_ID}.md`;

interface Harness {
  readonly fixture: VaultFixture;
  readonly runtime: WorkspaceRuntime;
  close(): void;
}

function createHarness(): Harness {
  const fixture = createVaultFixture();
  const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "worktree" });
  return {
    fixture,
    runtime,
    close(): void {
      runtime.close();
      fixture.cleanup();
    },
  };
}

/** Renders one canonical node document (frontmatter + title + body) for write fixtures. */
function nodeMarkdown(id: string, type: NodeType, status: EpistemicStatus, body: string): string {
  return [
    "---",
    `id: ${id}`,
    `type: ${type}`,
    `status: ${status}`,
    "owners: [john]",
    "---",
    "",
    `# ${id}`,
    "",
    body,
    "",
  ].join("\n");
}

function currentNode(harness: Harness, nodeId: string): WikiNode {
  const prepared = harness.runtime.prepare();
  const node = prepared.snapshot.nodes.find((candidate) => candidate.id === nodeId);
  assert.ok(node, `fixture node "${nodeId}" must exist`);
  return node;
}

function stagingRecord(harness: Harness, proposalId: string): StagedProposalRecord {
  const record = harness.runtime.prepare().stagingStore.getProposal(proposalId);
  assert.ok(record, `proposal "${proposalId}" must be staged`);
  return record;
}

function reviewEvents(harness: Harness) {
  return harness.runtime.prepare().telemetryStore.listProposalReviewEvents();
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

function captureThrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  assert.fail("expected the call to throw");
}

interface SubmissionOptions {
  readonly targetNodeId: string;
  readonly targetRelativePath: string;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly proposedMarkdown: string;
  readonly operation?: ProposalOperation;
  readonly baseContentSha256?: string;
  readonly producerId?: string;
  readonly modelTier?: ProposalProducerTier;
  readonly rationale?: string;
}

function proposalSubmission(options: SubmissionOptions): ProposalSubmission {
  return {
    operation: options.operation ?? "create-node",
    targetNodeId: options.targetNodeId,
    candidateNodeType: options.candidateNodeType,
    candidateEpistemicStatus: options.candidateEpistemicStatus,
    targetRelativePath: options.targetRelativePath,
    ...(options.baseContentSha256 !== undefined
      ? { baseContentSha256: options.baseContentSha256 }
      : {}),
    proposedMarkdown: options.proposedMarkdown,
    rationale: options.rationale ?? "Staged by the WOS-5 mutation test suite.",
    producerId: options.producerId ?? "economy-harvester",
    modelTier: options.modelTier ?? "economy",
    provenanceRefs: [{ uri: "git://commit/d0f0448", kind: "git-commit" }],
  };
}

function expectedProposalOrder(records: readonly StagedProposalRecord[]): string[] {
  return [...records]
    .sort((left, right) => {
      if (left.createdAt !== right.createdAt) {
        return left.createdAt < right.createdAt ? 1 : -1;
      }
      return left.proposalId < right.proposalId
        ? -1
        : left.proposalId > right.proposalId
          ? 1
          : 0;
    })
    .map((record) => record.proposalId);
}

function listInbox(
  harness: Harness,
  params: Parameters<typeof listProposals>[1],
): ProposalsListResult {
  return listProposals(harness.runtime, params);
}

function review(harness: Harness, input: ProposalReviewInput) {
  return reviewProposal(harness.runtime, { review: input });
}

/* -------------------------------------------------------------------------------------------- */
/* atlas.saveNode                                                                                */
/* -------------------------------------------------------------------------------------------- */

describe("atlas.saveNode (D003 governed writes)", () => {
  it("writes an autonomous-zone create directly and rebuilds the derived index", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const markdown = nodeMarkdown("note-agent-idea", "note", "exploratory", "Fresh idea.");

    const result = saveAtlasNode(harness.runtime, {
      mode: "auto-governed",
      operation: "create-node",
      nodeId: "note-agent-idea",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/note-agent-idea.md",
      rawMarkdown: markdown,
      rationale: "Capture an exploratory idea.",
      scopes: ["domain:context"],
    });

    assert.equal(result.outcome, "saved-direct");
    if (result.outcome !== "saved-direct") {
      return;
    }
    assert.equal(result.governanceZone, "autonomous-agent");
    assert.equal(result.node.id, "note-agent-idea");
    assert.equal(result.node.type, "note");
    assert.equal(result.node.status, "exploratory");
    assert.equal(result.node.rawMarkdown, markdown);
    assert.match(result.node.provenance.contentSha256, /^[a-f0-9]{64}$/u);
    assert.equal(harness.fixture.read("wiki/note-agent-idea.md"), markdown);
    assert.ok(result.indexSummary);
    assert.equal(result.indexSummary.totalNodes, DEFAULT_FIXTURE_NODES.length + 1);

    const prepared = harness.runtime.prepare();
    const indexed = prepared.indexStore.getNode("note-agent-idea");
    assert.ok(indexed);
    assert.equal(indexed.title, "note-agent-idea");
    assert.match(indexed.body, /Fresh idea\./u);
  });

  it("direct-saves a local active-truth create in auto-governed mode with a recent_changes receipt (D019 §1)", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const markdown = nodeMarkdown("note-ratified", "note", "active-truth", "Promoted insight.");

    const result = saveAtlasNode(harness.runtime, {
      mode: "auto-governed",
      operation: "create-node",
      nodeId: "note-ratified",
      candidateNodeType: "note",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/note-ratified.md",
      rawMarkdown: markdown,
    });

    assert.equal(result.outcome, "saved-direct");
    if (result.outcome !== "saved-direct") {
      return;
    }
    assert.equal(result.node.id, "note-ratified");
    assert.equal(result.node.status, "active-truth");
    assert.equal(harness.fixture.read("wiki/note-ratified.md"), markdown);
    assert.equal(listInbox(harness, {}).countsByStatus.pending, 0);

    const recentStore = openRecentChangesStore(
      harness.fixture.absolutePath(".wikiwiz/staging.sqlite"),
    );
    try {
      const receipts = recentStore.listChanges({ nodeId: "note-ratified", limit: 10 });
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0]?.beforeMarkdown, null);
      assert.equal(receipts[0]?.afterMarkdown, markdown);
      assert.equal(receipts[0]?.origin, "your-edit");
    } finally {
      recentStore.close();
    }
  });

  it("always stages when the caller explicitly requests stage-proposal", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const markdown = nodeMarkdown("note-staged", "note", "exploratory", "Review me.");

    const result = saveAtlasNode(harness.runtime, {
      mode: "stage-proposal",
      operation: "create-node",
      nodeId: "note-staged",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/note-staged.md",
      rawMarkdown: markdown,
      rationale: "Ask a human to review this note.",
    });

    assert.equal(result.outcome, "staged-proposal");
    if (result.outcome !== "staged-proposal") {
      return;
    }
    assert.equal(result.proposal.rationale, "Ask a human to review this note.");
    assert.equal(fs.existsSync(harness.fixture.absolutePath("wiki/note-staged.md")), false);
  });

  it("patches an autonomous-zone node directly and enforces optimistic CAS", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const existing = currentNode(harness, EXPLORATORY_NOTE_ID);
    assert.equal(existing.provenance.relativePath, EXPLORATORY_NOTE_PATH);

    const updated = nodeMarkdown(
      EXPLORATORY_NOTE_ID,
      "note",
      "exploratory",
      "Updated scratch idea.",
    );
    const saved = saveAtlasNode(harness.runtime, {
      mode: "auto-governed",
      operation: "patch-node",
      nodeId: EXPLORATORY_NOTE_ID,
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: EXPLORATORY_NOTE_PATH,
      rawMarkdown: updated,
      baseContentSha256: existing.provenance.contentSha256,
    });

    assert.equal(saved.outcome, "saved-direct");
    if (saved.outcome !== "saved-direct") {
      return;
    }
    assert.notEqual(saved.node.provenance.contentSha256, existing.provenance.contentSha256);
    assert.equal(harness.fixture.read(EXPLORATORY_NOTE_PATH), updated);

    const stale = captureHostError(() =>
      saveAtlasNode(harness.runtime, {
        mode: "auto-governed",
        operation: "patch-node",
        nodeId: EXPLORATORY_NOTE_ID,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        rawMarkdown: nodeMarkdown(
          EXPLORATORY_NOTE_ID,
          "note",
          "exploratory",
          "Stale editor buffer.",
        ),
        baseContentSha256: existing.provenance.contentSha256,
      }),
    );
    assert.equal(stale.code, "CONFLICT");
    assert.equal(harness.fixture.read(EXPLORATORY_NOTE_PATH), updated);
  });

  it("direct-saves a local human-ratified patch in auto-governed mode with a recent_changes receipt (D019 §1)", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const existing = currentNode(harness, RATIFIED_PRINCIPLE_ID);
    const original = harness.fixture.read(RATIFIED_PRINCIPLE_PATH);
    const candidateMarkdown = nodeMarkdown(
      RATIFIED_PRINCIPLE_ID,
      "principle",
      "active-truth",
      "Compiled context beats context dumping, with a stricter budget guarantee.",
    );

    const result = saveAtlasNode(harness.runtime, {
      mode: "auto-governed",
      operation: "patch-node",
      nodeId: RATIFIED_PRINCIPLE_ID,
      candidateNodeType: "principle",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: RATIFIED_PRINCIPLE_PATH,
      rawMarkdown: candidateMarkdown,
      baseContentSha256: existing.provenance.contentSha256,
    });

    assert.equal(result.outcome, "saved-direct");
    if (result.outcome !== "saved-direct") {
      return;
    }
    assert.equal(result.node.id, RATIFIED_PRINCIPLE_ID);
    assert.equal(harness.fixture.read(RATIFIED_PRINCIPLE_PATH), candidateMarkdown);

    const recentStore = openRecentChangesStore(
      harness.fixture.absolutePath(".wikiwiz/staging.sqlite"),
    );
    try {
      const receipts = recentStore.listChanges({ nodeId: RATIFIED_PRINCIPLE_ID, limit: 10 });
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0]?.beforeMarkdown, original);
      assert.equal(receipts[0]?.afterMarkdown, candidateMarkdown);
      assert.equal(receipts[0]?.origin, "your-edit");
    } finally {
      recentStore.close();
    }
  });

  it("stages a supersede that replaces a human-ratified node with an autonomous candidate", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const replacement = [
      "---",
      "id: note-replaces-principle",
      "type: note",
      "status: exploratory",
      "owners: [john]",
      "links:",
      "  supersedes:",
      "    - principle-context-first",
      "---",
      "",
      "# note-replaces-principle",
      "",
      "Replacement note for the old principle.",
      "",
    ].join("\n");

    const result = saveAtlasNode(harness.runtime, {
      mode: "auto-governed",
      operation: "supersede-node",
      nodeId: "note-replaces-principle",
      supersedesNodeId: RATIFIED_PRINCIPLE_ID,
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/note-replaces-principle.md",
      rawMarkdown: replacement,
      rationale: "Replace a human-ratified principle.",
    });

    assert.equal(result.outcome, "staged-proposal");
    if (result.outcome !== "staged-proposal") {
      return;
    }
    assert.equal(result.governanceZone, "human-ratified");
    assert.equal(result.proposal.operation, "supersede-node");
    assert.equal(result.proposal.supersedesNodeId, RATIFIED_PRINCIPLE_ID);
    assert.equal(
      fs.existsSync(harness.fixture.absolutePath("wiki/note-replaces-principle.md")),
      false,
    );
  });

  it("rejects un-applyable create/patch targets with CONFLICT", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());

    const createExisting = captureHostError(() =>
      saveAtlasNode(harness.runtime, {
        mode: "auto-governed",
        operation: "create-node",
        nodeId: EXPLORATORY_NOTE_ID,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        rawMarkdown: nodeMarkdown(EXPLORATORY_NOTE_ID, "note", "exploratory", "Duplicate."),
      }),
    );
    assert.equal(createExisting.code, "CONFLICT");

    const patchMissing = captureHostError(() =>
      saveAtlasNode(harness.runtime, {
        mode: "auto-governed",
        operation: "patch-node",
        nodeId: "note-does-not-exist",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: "wiki/note-does-not-exist.md",
        rawMarkdown: nodeMarkdown(
          "note-does-not-exist",
          "note",
          "exploratory",
          "Missing target.",
        ),
      }),
    );
    assert.equal(patchMissing.code, "CONFLICT");

    const pathMismatch = captureHostError(() =>
      saveAtlasNode(harness.runtime, {
        mode: "auto-governed",
        operation: "patch-node",
        nodeId: EXPLORATORY_NOTE_ID,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: "wiki/archive/note-exploratory-scratch.md",
        rawMarkdown: nodeMarkdown(EXPLORATORY_NOTE_ID, "note", "exploratory", "Moved."),
      }),
    );
    assert.equal(pathMismatch.code, "CONFLICT");
  });

  it("validates candidate Markdown against the candidate metadata", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());

    const typeMismatch = captureHostError(() =>
      saveAtlasNode(harness.runtime, {
        mode: "auto-governed",
        operation: "create-node",
        nodeId: "note-typed",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: "wiki/note-typed.md",
        rawMarkdown: nodeMarkdown("note-typed", "note", "exploratory", "Type mismatch."),
      }),
    );
    assert.equal(typeMismatch.code, "VALIDATION_ERROR");

    const statusMismatch = captureHostError(() =>
      saveAtlasNode(harness.runtime, {
        mode: "auto-governed",
        operation: "create-node",
        nodeId: "note-status",
        candidateNodeType: "note",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: "wiki/note-status.md",
        rawMarkdown: nodeMarkdown("note-status", "note", "exploratory", "Status mismatch."),
      }),
    );
    assert.equal(statusMismatch.code, "VALIDATION_ERROR");

    const malformed = captureHostError(() =>
      saveAtlasNode(harness.runtime, {
        mode: "auto-governed",
        operation: "create-node",
        nodeId: "note-malformed",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: "wiki/note-malformed.md",
        rawMarkdown: "# No frontmatter\n\nBody only.\n",
      }),
    );
    assert.equal(malformed.code, "VALIDATION_ERROR");
    assert.equal(fs.existsSync(harness.fixture.absolutePath("wiki/note-malformed.md")), false);
  });

  it("honors cooperative cancellation before mutating the vault", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const controller = new AbortController();
    controller.abort();

    const thrown = captureThrown(() =>
      saveAtlasNode(
        harness.runtime,
        {
          mode: "auto-governed",
          operation: "create-node",
          nodeId: "note-aborted",
          candidateNodeType: "note",
          candidateEpistemicStatus: "exploratory",
          targetRelativePath: "wiki/note-aborted.md",
          rawMarkdown: nodeMarkdown("note-aborted", "note", "exploratory", "Aborted."),
        },
        controller.signal,
      ),
    );
    assert.equal((thrown as Error).name, "AbortError");
    assert.equal(fs.existsSync(harness.fixture.absolutePath("wiki/note-aborted.md")), false);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* proposals.submit / proposals.list                                                             */
/* -------------------------------------------------------------------------------------------- */

describe("proposals.submit & proposals.list", () => {
  it("stages a pending Context Diff and lists it with its canonical target snapshot", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const markdown = nodeMarkdown("note-proposed", "note", "exploratory", "Proposed body.");
    const submission = proposalSubmission({
      targetNodeId: "note-proposed",
      targetRelativePath: "wiki/note-proposed.md",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      proposedMarkdown: markdown,
    });

    const submitted = submitProposal(harness.runtime, { submission });
    assert.equal(submitted.proposal.status, "pending");
    assert.match(submitted.proposal.fingerprintSha256, /^[a-f0-9]{64}$/u);
    assert.ok(submitted.proposal.proposalId.length > 0);
    assert.equal(submitted.proposal.targetRelativePath, "wiki/note-proposed.md");

    const listed = listInbox(harness, {});
    assert.equal(listed.workspaceId, harness.runtime.prepare().snapshot.manifest.workspace.id);
    assert.deepEqual(listed.countsByStatus, {
      pending: 1,
      accepted: 0,
      "edited-and-accepted": 0,
      rejected: 0,
      superseded: 0,
    });
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]?.proposal.proposalId, submitted.proposal.proposalId);
    assert.equal(listed.items[0]?.currentTargetNode, null);

    // Sidecar persistence: a fresh prepare() serves the same staged card.
    const reloaded = stagingRecord(harness, submitted.proposal.proposalId);
    assert.equal(reloaded.targetNodeId, "note-proposed");
  });

  it("filters deterministically and reports whole-queue status counts", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const existing = currentNode(harness, EXPLORATORY_NOTE_ID);

    const first = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        targetNodeId: "note-inbox-a",
        targetRelativePath: "wiki/note-inbox-a.md",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown("note-inbox-a", "note", "exploratory", "A."),
        producerId: "harvester-a",
        modelTier: "economy",
      }),
    });
    const second = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        targetNodeId: "landmine-inbox-b",
        targetRelativePath: "wiki/landmine-inbox-b.md",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown("landmine-inbox-b", "landmine", "exploratory", "B."),
        producerId: "harvester-b",
        modelTier: "frontier",
      }),
    });
    const third = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        operation: "patch-node",
        targetNodeId: EXPLORATORY_NOTE_ID,
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown(
          EXPLORATORY_NOTE_ID,
          "note",
          "exploratory",
          "C: reviewer queue target.",
        ),
        baseContentSha256: existing.provenance.contentSha256,
        producerId: "harvester-a",
        modelTier: "economy",
      }),
    });
    review(harness, {
      proposalId: third.proposal.proposalId,
      decision: "reject",
      reviewer: "john",
      reason: "Superseded by newer notes.",
    });

    const all = listInbox(harness, {});
    const expectedOrder = expectedProposalOrder(
      harness.runtime.prepare().stagingStore.listProposals({ limit: 500 }),
    );
    assert.deepEqual(
      all.items.map((item) => item.proposal.proposalId),
      expectedOrder,
    );
    assert.deepEqual(all.items.map((item) => item.proposal.proposalId), expectedOrder);
    assert.deepEqual(all.countsByStatus, {
      pending: 2,
      accepted: 0,
      "edited-and-accepted": 0,
      rejected: 1,
      superseded: 0,
    });

    assert.deepEqual(
      listInbox(harness, { statuses: ["pending"] }).items.map(
        (item) => item.proposal.proposalId,
      ),
      expectedOrder.filter((proposalId) =>
        [first.proposal.proposalId, second.proposal.proposalId].includes(proposalId),
      ),
    );
    assert.equal(listInbox(harness, { statuses: ["pending"] }).items.length, 2);

    const byProducer = listInbox(harness, { producerId: "harvester-a" });
    assert.equal(byProducer.items.length, 2);
    assert.deepEqual(byProducer.countsByStatus, {
      pending: 1,
      accepted: 0,
      "edited-and-accepted": 0,
      rejected: 1,
      superseded: 0,
    });

    const byTier = listInbox(harness, { modelTier: "frontier" });
    assert.deepEqual(
      byTier.items.map((item) => item.proposal.proposalId),
      [second.proposal.proposalId],
    );

    const byType = listInbox(harness, { candidateNodeType: "landmine" });
    assert.deepEqual(
      byType.items.map((item) => item.proposal.proposalId),
      [second.proposal.proposalId],
    );

    const byStatusFilterOnly = listInbox(harness, { candidateEpistemicStatus: "exploratory" });
    assert.equal(byStatusFilterOnly.items.length, 3);

    const byTarget = listInbox(harness, { targetNodeId: EXPLORATORY_NOTE_ID });
    assert.equal(byTarget.items.length, 1);
    const targetSnapshot = byTarget.items[0]?.currentTargetNode;
    assert.ok(targetSnapshot);
    assert.equal(targetSnapshot.id, EXPLORATORY_NOTE_ID);
    assert.equal(targetSnapshot.title, EXPLORATORY_NOTE_ID);
    assert.equal(targetSnapshot.relativePath, EXPLORATORY_NOTE_PATH);
    assert.equal(targetSnapshot.rawMarkdown, harness.fixture.read(EXPLORATORY_NOTE_PATH));
    assert.equal(targetSnapshot.contentSha256, existing.provenance.contentSha256);

    // Limit pages the newest-first deterministic order.
    assert.deepEqual(
      listInbox(harness, { limit: 1 }).items.map((item) => item.proposal.proposalId),
      expectedOrder.slice(0, 1),
    );
  });

  it("rejects invalid submissions with VALIDATION_ERROR before staging", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());

    const typeMismatch = captureHostError(() =>
      submitProposal(harness.runtime, {
        submission: proposalSubmission({
          targetNodeId: "note-bad-type",
          targetRelativePath: "wiki/note-bad-type.md",
          candidateNodeType: "landmine",
          candidateEpistemicStatus: "exploratory",
          proposedMarkdown: nodeMarkdown("note-bad-type", "note", "exploratory", "Bad type."),
        }),
      }),
    );
    assert.equal(typeMismatch.code, "VALIDATION_ERROR");

    const outsideNodesDir = captureHostError(() =>
      submitProposal(harness.runtime, {
        submission: proposalSubmission({
          targetNodeId: "note-outside",
          targetRelativePath: "outside/note-outside.md",
          candidateNodeType: "note",
          candidateEpistemicStatus: "exploratory",
          proposedMarkdown: nodeMarkdown("note-outside", "note", "exploratory", "Outside."),
        }),
      }),
    );
    assert.equal(outsideNodesDir.code, "VALIDATION_ERROR");

    const idMismatch = captureHostError(() =>
      submitProposal(harness.runtime, {
        submission: proposalSubmission({
          targetNodeId: "note-id-mismatch",
          targetRelativePath: "wiki/note-id-mismatch.md",
          candidateNodeType: "note",
          candidateEpistemicStatus: "exploratory",
          proposedMarkdown: nodeMarkdown("note-other-id", "note", "exploratory", "Wrong id."),
        }),
      }),
    );
    assert.equal(idMismatch.code, "VALIDATION_ERROR");

    const badConfidence = captureHostError(() =>
      submitProposal(harness.runtime, {
        submission: {
          ...proposalSubmission({
            targetNodeId: "note-bad-confidence",
            targetRelativePath: "wiki/note-bad-confidence.md",
            candidateNodeType: "note",
            candidateEpistemicStatus: "exploratory",
            proposedMarkdown: nodeMarkdown(
              "note-bad-confidence",
              "note",
              "exploratory",
              "Confidence.",
            ),
          }),
          confidence: 1.5,
        },
      }),
    );
    assert.equal(badConfidence.code, "VALIDATION_ERROR");

    const badBaseHash = captureHostError(() =>
      submitProposal(harness.runtime, {
        submission: proposalSubmission({
          targetNodeId: "note-bad-base",
          targetRelativePath: "wiki/note-bad-base.md",
          candidateNodeType: "note",
          candidateEpistemicStatus: "exploratory",
          proposedMarkdown: nodeMarkdown("note-bad-base", "note", "exploratory", "Base."),
          baseContentSha256: "not-a-sha",
        }),
      }),
    );
    assert.equal(badBaseHash.code, "VALIDATION_ERROR");

    assert.equal(listInbox(harness, {}).items.length, 0);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* proposals.review                                                                              */
/* -------------------------------------------------------------------------------------------- */

describe("proposals.review (Ratification Inbox decisions)", () => {
  it("requires a non-empty reason to reject, leaving the queue untouched", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        targetNodeId: "note-reject-me",
        targetRelativePath: "wiki/note-reject-me.md",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown("note-reject-me", "note", "exploratory", "Reject me."),
      }),
    });

    for (const reason of [undefined, "   "]) {
      const error = captureHostError(() =>
        review(harness, {
          proposalId: submitted.proposal.proposalId,
          decision: "reject",
          reviewer: "john",
          ...(reason !== undefined ? { reason } : {}),
        }),
      );
      assert.equal(error.code, "VALIDATION_ERROR");
    }
    assert.equal(stagingRecord(harness, submitted.proposal.proposalId).status, "pending");
    assert.equal(reviewEvents(harness).length, 0);
  });

  it("rejects a proposal, records telemetry, and never writes Markdown", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const original = harness.fixture.read(EXPLORATORY_NOTE_PATH);
    const existing = currentNode(harness, EXPLORATORY_NOTE_ID);
    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        operation: "patch-node",
        targetNodeId: EXPLORATORY_NOTE_ID,
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown(
          EXPLORATORY_NOTE_ID,
          "note",
          "exploratory",
          "Proposed but rejected body.",
        ),
        baseContentSha256: existing.provenance.contentSha256,
        producerId: "daily-harvester",
      }),
    });

    const result = review(harness, {
      proposalId: submitted.proposal.proposalId,
      decision: "reject",
      reviewer: "john",
      reason: "Evidence is too thin.",
    });

    assert.equal(result.proposal.status, "rejected");
    assert.equal(result.proposal.reviewedBy, "john");
    assert.equal(result.proposal.reviewNote, "Evidence is too thin.");
    assert.notEqual(result.proposal.reviewedAt, null);
    assert.equal(result.appliedRelativePath, undefined);
    assert.equal(result.telemetryEvent.decision, "reject");
    assert.equal(result.telemetryEvent.reason, "Evidence is too thin.");
    assert.equal(result.telemetryEvent.editDistanceChars, 0);
    assert.equal(result.telemetryEvent.reviewer, "john");
    assert.equal(result.telemetryEvent.producerId, "daily-harvester");
    assert.equal(harness.fixture.read(EXPLORATORY_NOTE_PATH), original);
    assert.equal(reviewEvents(harness).length, 1);
    assert.equal(reviewEvents(harness)[0]?.proposalId, submitted.proposal.proposalId);
  });

  it("accepts a ratified patch, writes Markdown, rebuilds the index, and records telemetry", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const existing = currentNode(harness, EXPLORATORY_NOTE_ID);
    const ratifiedMarkdown = nodeMarkdown(
      EXPLORATORY_NOTE_ID,
      "note",
      "exploratory",
      "Ratified scratch idea.",
    );
    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        operation: "patch-node",
        targetNodeId: EXPLORATORY_NOTE_ID,
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: ratifiedMarkdown,
        baseContentSha256: existing.provenance.contentSha256,
      }),
    });

    const result = review(harness, {
      proposalId: submitted.proposal.proposalId,
      decision: "accept",
      reviewer: "john",
    });

    assert.equal(result.proposal.status, "accepted");
    assert.equal(result.proposal.reviewedBy, "john");
    assert.equal(result.appliedRelativePath, EXPLORATORY_NOTE_PATH);
    assert.equal(harness.fixture.read(EXPLORATORY_NOTE_PATH), ratifiedMarkdown);
    assert.ok(result.indexSummary);
    assert.equal(result.indexSummary.totalNodes, DEFAULT_FIXTURE_NODES.length);
    const prepared = harness.runtime.prepare();
    const indexed = prepared.indexStore.getNode(EXPLORATORY_NOTE_ID);
    assert.ok(indexed);
    assert.equal(indexed.rawMarkdown, ratifiedMarkdown);
    assert.equal(result.telemetryEvent.decision, "accept");
    assert.equal(result.telemetryEvent.editDistanceChars, 0);
    assert.equal(result.telemetryEvent.reviewer, "john");
    assert.equal(reviewEvents(harness).length, 1);
  });

  it("accepts a governed create proposed by atlas.saveNode (D003 round trip)", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const markdown = nodeMarkdown("note-ratified-round-trip", "note", "active-truth", "Ratified.");
    const staged = saveAtlasNode(harness.runtime, {
      mode: "stage-proposal",
      operation: "create-node",
      nodeId: "note-ratified-round-trip",
      candidateNodeType: "note",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/note-ratified-round-trip.md",
      rawMarkdown: markdown,
      rationale: "Promote an insight to active truth.",
    });
    assert.equal(staged.outcome, "staged-proposal");
    if (staged.outcome !== "staged-proposal") {
      return;
    }

    const result = review(harness, {
      proposalId: staged.proposal.proposalId,
      decision: "accept",
      reviewer: "john",
    });

    assert.equal(result.proposal.status, "accepted");
    assert.equal(harness.fixture.read("wiki/note-ratified-round-trip.md"), markdown);
    assert.equal(
      harness.runtime.prepare().indexStore.getNode("note-ratified-round-trip")?.status,
      "active-truth",
    );
    assert.equal(result.telemetryEvent.editDistanceChars, 0);
  });

  it("refuses to ratify against a target that changed after staging (CAS conflict)", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const existing = currentNode(harness, EXPLORATORY_NOTE_ID);
    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        operation: "patch-node",
        targetNodeId: EXPLORATORY_NOTE_ID,
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown(
          EXPLORATORY_NOTE_ID,
          "note",
          "exploratory",
          "Staged before the human edit.",
        ),
        baseContentSha256: existing.provenance.contentSha256,
      }),
    });

    const externallyEdited = nodeMarkdown(
      EXPLORATORY_NOTE_ID,
      "note",
      "exploratory",
      "Human edited this directly.",
    );
    harness.fixture.write(EXPLORATORY_NOTE_PATH, externallyEdited);

    const conflictError = captureHostError(() =>
      review(harness, {
        proposalId: submitted.proposal.proposalId,
        decision: "accept",
        reviewer: "john",
      }),
    );
    assert.equal(conflictError.code, "CONFLICT");
    assert.equal(conflictError.details?.expectedContentSha256, existing.provenance.contentSha256);
    assert.equal(harness.fixture.read(EXPLORATORY_NOTE_PATH), externallyEdited);
    assert.equal(stagingRecord(harness, submitted.proposal.proposalId).status, "pending");
    assert.equal(reviewEvents(harness).length, 0);
  });

  it("applies edited Markdown and records the edit distance telemetry", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const existing = currentNode(harness, EXPLORATORY_NOTE_ID);
    const submittedMarkdown = nodeMarkdown(
      EXPLORATORY_NOTE_ID,
      "note",
      "exploratory",
      "Original proposal text.",
    );
    const editedMarkdown = nodeMarkdown(
      EXPLORATORY_NOTE_ID,
      "note",
      "exploratory",
      "Reviewer-polished text with more detail.",
    );
    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        operation: "patch-node",
        targetNodeId: EXPLORATORY_NOTE_ID,
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: submittedMarkdown,
        baseContentSha256: existing.provenance.contentSha256,
      }),
    });

    const result = review(harness, {
      proposalId: submitted.proposal.proposalId,
      decision: "edit-and-ratify",
      reviewer: "john",
      editedMarkdown,
      reason: "Tightened the wording.",
    });

    assert.equal(result.proposal.status, "edited-and-accepted");
    assert.equal(result.proposal.proposedMarkdown, editedMarkdown);
    assert.equal(harness.fixture.read(EXPLORATORY_NOTE_PATH), editedMarkdown);
    assert.ok(result.telemetryEvent.editDistanceChars > 0);
    assert.equal(result.telemetryEvent.decision, "edit-and-ratify");
    assert.equal(result.telemetryEvent.reason, "Tightened the wording.");
  });

  it("refuses malformed edited Markdown before touching the vault", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const existing = currentNode(harness, EXPLORATORY_NOTE_ID);
    const original = harness.fixture.read(EXPLORATORY_NOTE_PATH);
    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        operation: "patch-node",
        targetNodeId: EXPLORATORY_NOTE_ID,
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown(
          EXPLORATORY_NOTE_ID,
          "note",
          "exploratory",
          "Valid proposal.",
        ),
        baseContentSha256: existing.provenance.contentSha256,
      }),
    });

    const error = captureHostError(() =>
      review(harness, {
        proposalId: submitted.proposal.proposalId,
        decision: "edit-and-ratify",
        reviewer: "john",
        editedMarkdown: "No frontmatter, no node.",
      }),
    );
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.equal(harness.fixture.read(EXPLORATORY_NOTE_PATH), original);
    assert.equal(stagingRecord(harness, submitted.proposal.proposalId).status, "pending");
  });

  it("refuses create-node ratification when the target appeared after staging", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        targetNodeId: "note-race",
        targetRelativePath: "wiki/note-race.md",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown("note-race", "note", "exploratory", "Racing create."),
      }),
    });
    const winner = nodeMarkdown("note-race", "note", "exploratory", "Another session won.");
    harness.fixture.write("wiki/note-race.md", winner);

    const error = captureHostError(() =>
      review(harness, {
        proposalId: submitted.proposal.proposalId,
        decision: "accept",
        reviewer: "john",
      }),
    );
    assert.equal(error.code, "CONFLICT");
    assert.equal(harness.fixture.read("wiki/note-race.md"), winner);
    assert.equal(stagingRecord(harness, submitted.proposal.proposalId).status, "pending");
  });

  it("never lets a create-node proposal overwrite an existing node, even with a matching base hash", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());
    const existing = currentNode(harness, EXPLORATORY_NOTE_ID);
    const original = harness.fixture.read(EXPLORATORY_NOTE_PATH);
    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        operation: "create-node",
        targetNodeId: EXPLORATORY_NOTE_ID,
        targetRelativePath: EXPLORATORY_NOTE_PATH,
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown(
          EXPLORATORY_NOTE_ID,
          "note",
          "exploratory",
          "Create-node overwrite attempt.",
        ),
        baseContentSha256: existing.provenance.contentSha256,
      }),
    });

    const error = captureHostError(() =>
      review(harness, {
        proposalId: submitted.proposal.proposalId,
        decision: "accept",
        reviewer: "john",
      }),
    );
    assert.equal(error.code, "CONFLICT");
    assert.equal(harness.fixture.read(EXPLORATORY_NOTE_PATH), original);
    assert.equal(stagingRecord(harness, submitted.proposal.proposalId).status, "pending");
  });

  it("maps unknown proposals to NOT_FOUND and double reviews to CONFLICT", (t) => {
    const harness = createHarness();
    t.after(() => harness.close());

    const missing = captureHostError(() =>
      review(harness, {
        proposalId: "does-not-exist",
        decision: "accept",
        reviewer: "john",
      }),
    );
    assert.equal(missing.code, "NOT_FOUND");

    const submitted = submitProposal(harness.runtime, {
      submission: proposalSubmission({
        targetNodeId: "note-once",
        targetRelativePath: "wiki/note-once.md",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        proposedMarkdown: nodeMarkdown("note-once", "note", "exploratory", "Review once."),
      }),
    });
    review(harness, {
      proposalId: submitted.proposal.proposalId,
      decision: "reject",
      reviewer: "john",
      reason: "Dismissed inline.",
    });
    const refined = review(harness, {
      proposalId: submitted.proposal.proposalId,
      decision: "reject",
      reviewer: "john",
      reason: "Not needed after newer doc revision.",
    });
    assert.equal(refined.proposal.status, "rejected");
    assert.equal(refined.proposal.reviewNote, "Not needed after newer doc revision.");
    assert.equal(refined.telemetryEvent.reason, "Not needed after newer doc revision.");

    const doubleReview = captureHostError(() =>
      review(harness, {
        proposalId: submitted.proposal.proposalId,
        decision: "accept",
        reviewer: "john",
      }),
    );
    assert.equal(doubleReview.code, "CONFLICT");
  });
});
