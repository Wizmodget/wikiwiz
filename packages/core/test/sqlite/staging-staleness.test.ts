/**
 * `baseFreshness` staleness detection & stale-draft retirement (`D007`, `WOS-45`).
 *
 * Covers every WOS-45 staging acceptance criterion:
 * 1. `getProposal` / `listProposals` populate `baseFreshness` (`"fresh" | "stale-base"`) and
 *    `currentHeadSha256` by comparing `baseContentSha256` against canonical `refs/heads/main`.
 * 2. `retireStaleProposals` auto-supersedes unreviewed Harvester `patch-node` drafts whose target
 *    file was rewritten on `main` since staging — and never touches reviewed or fresh cards.
 * 3. Retirement is producer/operation scoped, idempotent, and rejects unknown operations.
 *
 * Every test runs against the in-memory SQLite staging sidecar (`openStagingStoreInMemory`), so
 * the suite is offline and leaves no files behind.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ProposalSubmission, StagedProposalRecord } from "@wikiwiz/core";
import { openStagingStoreInMemory } from "@wikiwiz/core";

/** Canonical `contentSha256` of the fixture node before it was rewritten on `main`. */
const BASE_SHA = "a".repeat(64);

/** Canonical `contentSha256` after the fixture node was rewritten on `main`. */
const REWRITTEN_SHA = "b".repeat(64);

/** Third distinct digest, used to prove per-node lookups never collide. */
const OTHER_SHA = "c".repeat(64);

function patchSubmission(overrides: Partial<ProposalSubmission> = {}): ProposalSubmission {
  const targetNodeId = overrides.targetNodeId ?? "landmine-fixture-node";
  return {
    operation: "patch-node",
    targetNodeId,
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: `wiki/landmines/${targetNodeId}.md`,
    baseContentSha256: BASE_SHA,
    proposedMarkdown: `---\nid: ${targetNodeId}\ntype: landmine\nstatus: active-truth\n---\n\n# Fixture: ${targetNodeId}\n`,
    rationale: "Fixture patch proposal.",
    producerId: "daily-harvester",
    modelTier: "economy",
    scopes: ["path:packages/core/src/harvester/**"],
    provenanceRefs: [{ uri: "dsh://session/session-fixture-1", kind: "dsh-session" }],
    ...overrides,
  };
}

function createSubmission(overrides: Partial<ProposalSubmission> = {}): ProposalSubmission {
  const targetNodeId = overrides.targetNodeId ?? "spec-fixture-new";
  return {
    operation: "create-node",
    targetNodeId,
    candidateNodeType: "spec",
    candidateEpistemicStatus: "exploratory",
    targetRelativePath: `wiki/specs/${targetNodeId}.md`,
    proposedMarkdown: `---\nid: ${targetNodeId}\ntype: spec\nstatus: exploratory\n---\n\n# Invariant: ${targetNodeId}\n`,
    rationale: "Fixture create proposal.",
    producerId: "daily-harvester",
    modelTier: "economy",
    scopes: ["path:packages/core/src/harvester/**"],
    provenanceRefs: [{ uri: "dsh://session/session-fixture-1", kind: "dsh-session" }],
    ...overrides,
  };
}

/** The `patch-node` default retirement scope: only `daily-harvester` drafts. */
const HARVESTER = ["daily-harvester"] as const;

describe("baseFreshness annotation", () => {
  it("leaves the persisted record untouched when no freshness source is supplied", () => {
    const store = openStagingStoreInMemory();
    try {
      const record = store.submitProposal(patchSubmission());
      const read = store.getProposal(record.proposalId);
      assert.equal(read?.baseFreshness, undefined);
      assert.equal(read?.currentHeadSha256, undefined);
    } finally {
      store.close();
    }
  });

  it("reports fresh when the base still matches canonical main", () => {
    const store = openStagingStoreInMemory();
    try {
      const record = store.submitProposal(patchSubmission());
      const read = store.getProposal(record.proposalId, { currentHeadSha256: BASE_SHA });
      assert.equal(read?.baseFreshness, "fresh");
      assert.equal(read?.currentHeadSha256, BASE_SHA);
      // The digest itself is never rewritten by annotation.
      assert.equal(read?.baseContentSha256, BASE_SHA);
    } finally {
      store.close();
    }
  });

  it("reports stale-base when canonical main moved past the recorded base", () => {
    const store = openStagingStoreInMemory();
    try {
      const record = store.submitProposal(patchSubmission());
      const read = store.getProposal(record.proposalId, { currentHeadSha256: REWRITTEN_SHA });
      assert.equal(read?.baseFreshness, "stale-base");
      assert.equal(read?.currentHeadSha256, REWRITTEN_SHA);
      assert.equal(read?.status, "pending", "annotation must never mutate status");
    } finally {
      store.close();
    }
  });

  it("reports stale-base when the target node is absent from main", () => {
    const store = openStagingStoreInMemory();
    try {
      const record = store.submitProposal(patchSubmission());
      assert.equal(store.getProposal(record.proposalId, { currentHeadSha256: null })?.baseFreshness, "stale-base");
    } finally {
      store.close();
    }
  });

  it("resolves per-node digests from both a Map and a plain record", () => {
    const store = openStagingStoreInMemory();
    try {
      const fresh = store.submitProposal(patchSubmission({ targetNodeId: "node-fresh" }));
      const stale = store.submitProposal(
        patchSubmission({ targetNodeId: "node-stale", targetRelativePath: "wiki/landmines/node-stale.md" }),
      );
      const asMap = new Map<string, string>([
        ["node-fresh", BASE_SHA],
        ["node-stale", REWRITTEN_SHA],
      ]);
      assert.equal(store.getProposal(fresh.proposalId, { headSha256ByNodeId: asMap })?.baseFreshness, "fresh");
      assert.equal(store.getProposal(stale.proposalId, { headSha256ByNodeId: asMap })?.baseFreshness, "stale-base");

      const asRecord: Record<string, string> = {
        "node-fresh": BASE_SHA,
        "node-stale": REWRITTEN_SHA,
      };
      assert.equal(
        store.getProposal(stale.proposalId, { headSha256ByNodeId: asRecord })?.baseFreshness,
        "stale-base",
      );
      // A node missing from the supplied map is treated as absent on main.
      const unknown = store.submitProposal(
        patchSubmission({ targetNodeId: "node-unknown", targetRelativePath: "wiki/landmines/node-unknown.md" }),
      );
      assert.equal(store.getProposal(unknown.proposalId, { headSha256ByNodeId: asMap })?.baseFreshness, "stale-base");
    } finally {
      store.close();
    }
  });

  it("annotates every row returned by listProposals", () => {
    const store = openStagingStoreInMemory();
    try {
      store.submitProposal(patchSubmission({ targetNodeId: "node-fresh" }));
      store.submitProposal(
        patchSubmission({ targetNodeId: "node-stale", targetRelativePath: "wiki/landmines/node-stale.md" }),
      );
      const byNode = new Map<string, string>([
        ["node-fresh", BASE_SHA],
        ["node-stale", REWRITTEN_SHA],
      ]);
      const listed = store.listProposals({ status: "pending", headSha256ByNodeId: byNode });
      assert.equal(listed.length, 2);
      const freshness = new Map(listed.map((record) => [record.targetNodeId, record.baseFreshness]));
      assert.equal(freshness.get("node-fresh"), "fresh");
      assert.equal(freshness.get("node-stale"), "stale-base");
    } finally {
      store.close();
    }
  });
});

describe("retireStaleProposals", () => {
  it("supersedes only stale unreviewed patch-node drafts", () => {
    const store = openStagingStoreInMemory();
    try {
      const head = new Map<string, string>([
        ["node-fresh", BASE_SHA],
        ["node-stale", REWRITTEN_SHA],
      ]);
      const fresh: StagedProposalRecord = store.submitProposal(
        patchSubmission({ targetNodeId: "node-fresh" }),
      );
      const stale = store.submitProposal(
        patchSubmission({ targetNodeId: "node-stale", targetRelativePath: "wiki/landmines/node-stale.md" }),
      );
      // A `create-node` draft is outside the default `patch-node` retirement scope.
      const created = store.submitProposal(createSubmission());

      const retired = store.retireStaleProposals({
        headSha256ByNodeId: head,
        producerIds: HARVESTER,
      });

      assert.deepEqual(
        retired.map((record) => record.proposalId),
        [stale.proposalId],
      );
      assert.equal(retired[0]?.status, "superseded");
      assert.equal(retired[0]?.baseFreshness, "stale-base");
      assert.equal(retired[0]?.reviewedBy, "system:stale-base-reaper");
      assert.match(retired[0]?.reviewNote ?? "", /rewritten on refs\/heads\/main/u);
      assert.notEqual(retired[0]?.reviewedAt, null);

      const stillPending = store
        .listProposals({ status: "pending" })
        .map((record) => record.proposalId)
        .sort();
      assert.deepEqual(stillPending, [fresh.proposalId, created.proposalId].sort());
      assert.equal(store.getProposal(stale.proposalId)?.status, "superseded");
    } finally {
      store.close();
    }
  });

  it("never retires reviewed cards", () => {
    const store = openStagingStoreInMemory();
    try {
      const accepted = store.submitProposal(patchSubmission({ targetNodeId: "node-accepted" }));
      store.reviewProposal({
        proposalId: accepted.proposalId,
        decision: "accept",
        reviewer: "john",
      });

      const retired = store.retireStaleProposals({
        headSha256ByNodeId: new Map([["node-accepted", REWRITTEN_SHA]]),
        producerIds: HARVESTER,
      });

      assert.deepEqual(retired, []);
      assert.equal(store.getProposal(accepted.proposalId)?.status, "accepted");
      assert.equal(store.getProposal(accepted.proposalId)?.reviewedBy, "john");
    } finally {
      store.close();
    }
  });

  it("scopes retirement to the requested producers", () => {
    const store = openStagingStoreInMemory();
    try {
      const harvesterDraft = store.submitProposal(patchSubmission({ targetNodeId: "node-harvest" }));
      const gardenerDraft = store.submitProposal(
        patchSubmission({
          targetNodeId: "node-garden",
          targetRelativePath: "wiki/landmines/node-garden.md",
          producerId: "weekly-gardener",
        }),
      );
      const head = new Map<string, string>([
        ["node-harvest", REWRITTEN_SHA],
        ["node-garden", REWRITTEN_SHA],
      ]);

      const retired = store.retireStaleProposals({
        headSha256ByNodeId: head,
        producerIds: HARVESTER,
      });
      assert.deepEqual(retired.map((record) => record.proposalId), [harvesterDraft.proposalId]);
      assert.equal(store.getProposal(gardenerDraft.proposalId)?.status, "pending");

      // With no producer filter both drafts are retired.
      const all = store.retireStaleProposals({ headSha256ByNodeId: head });
      assert.deepEqual(all.map((record) => record.proposalId), [gardenerDraft.proposalId]);
    } finally {
      store.close();
    }
  });

  it("honours an explicit operation override", () => {
    const store = openStagingStoreInMemory();
    try {
      const created = store.submitProposal(createSubmission({ targetNodeId: "node-new" }));
      // `create-node` with no recorded base against a node that now exists on main is stale.
      const retired = store.retireStaleProposals({
        headSha256ByNodeId: new Map([["node-new", OTHER_SHA]]),
        operations: ["create-node"],
      });
      assert.deepEqual(retired.map((record) => record.proposalId), [created.proposalId]);
      assert.equal(store.getProposal(created.proposalId)?.status, "superseded");
    } finally {
      store.close();
    }
  });

  it("is idempotent and returns nothing when everything is fresh", () => {
    const store = openStagingStoreInMemory();
    try {
      const record = store.submitProposal(patchSubmission({ targetNodeId: "node-fresh" }));
      const head = new Map([["node-fresh", BASE_SHA]]);
      assert.deepEqual(store.retireStaleProposals({ headSha256ByNodeId: head }), []);
      assert.equal(store.getProposal(record.proposalId)?.status, "pending");

      const staleHead = new Map([["node-fresh", REWRITTEN_SHA]]);
      assert.equal(store.retireStaleProposals({ headSha256ByNodeId: staleHead }).length, 1);
      assert.deepEqual(
        store.retireStaleProposals({ headSha256ByNodeId: staleHead }),
        [],
        "a retired card is never retired twice",
      );
    } finally {
      store.close();
    }
  });

  it("blocks a double review of a retired card", () => {
    const store = openStagingStoreInMemory();
    try {
      const record = store.submitProposal(patchSubmission({ targetNodeId: "node-stale" }));
      store.retireStaleProposals({
        headSha256ByNodeId: new Map([["node-stale", REWRITTEN_SHA]]),
      });
      assert.throws(
        () =>
          store.reviewProposal({
            proposalId: record.proposalId,
            decision: "accept",
            reviewer: "john",
          }),
        /superseded|no longer pending/u,
      );
    } finally {
      store.close();
    }
  });

  it("rejects an unknown retirement operation", () => {
    const store = openStagingStoreInMemory();
    try {
      assert.throws(
        () =>
          store.retireStaleProposals({
            headSha256ByNodeId: new Map(),
            // Deliberately invalid at the type/runtime boundary.
            operations: ["delete-everything" as ProposalSubmission["operation"]],
          }),
        /unsupported operation/u,
      );
    } finally {
      store.close();
    }
  });
});
