/**
 * Offline unit tests for the Open Proposal Bus staging store (`wiki/specs/spec-sqlite-ddl-v1.md` §3).
 *
 * Covers `StagingStoreContract` behavior against `:memory:` and temporary file-backed
 * `.wikiwiz/staging.sqlite` databases: canonical SHA-256 fingerprinting, pending-card
 * coalescing through `idx_proposals_fingerprint_pending`, provenance refs, list filters /
 * ordering / limits, the three review transitions, post-review resubmission, and reopen
 * persistence.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { STAGING_SQLITE_DDL } from "../contracts/ddl.js";
import { CUT1_PROPOSAL_SUBMISSION_FIXTURE } from "../contracts/fixtures.js";
import type { ScopeSelector } from "../contracts/ontology.js";
import type {
  ProposalReviewDecision,
  ProposalSubmission,
  ProvenanceRef,
  ProvenanceRefKind,
  StagedProposalRecord,
} from "../contracts/proposals.js";
import {
  DEFAULT_PROPOSAL_LIST_LIMIT,
  MAX_PROPOSAL_LIST_LIMIT,
  computeProposalFingerprint,
  createStagingStore,
  openStagingStore,
  openStagingStoreInMemory,
} from "./staging-store.js";
import type { StagingStore } from "./staging-store.js";
import { openSidecarInMemory } from "./sidecar.js";
import { createTempWorkspace } from "./test-support.js";

const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/u;

/** Returns a fresh fixture-derived submission so tests never share mutable state. */
function submission(overrides: Partial<ProposalSubmission> = {}): ProposalSubmission {
  return { ...CUT1_PROPOSAL_SUBMISSION_FIXTURE, ...overrides };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function assertIsoTimestamp(value: string): void {
  assert.equal(new Date(value).toISOString(), value, `expected ISO-8601 timestamp, got ${value}`);
}

function proposalCount(store: StagingStore): number {
  const row = store.database
    .prepare("SELECT count(*) AS count FROM proposals")
    .get() as { readonly count: number };
  return Number(row.count);
}

/** Canonical `created_at DESC, proposal_id DESC` ordering used by `listProposals`. */
function compareProposalOrder(left: StagedProposalRecord, right: StagedProposalRecord): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt < right.createdAt ? 1 : -1;
  }
  if (left.proposalId !== right.proposalId) {
    return left.proposalId < right.proposalId ? 1 : -1;
  }
  return 0;
}

function fixtureProvenanceRefsSortedByUri(): readonly ProvenanceRef[] {
  return [
    { uri: "git://commit/a748d71", kind: "git-commit" },
    {
      uri: "linear://WOS-2",
      kind: "work-ref",
      excerpt: "Verified node:sqlite DQS=0 behavior in Node v24.21.0.",
    },
  ];
}

test("computeProposalFingerprint returns a stable 64-char lowercase hex SHA-256", () => {
  const fingerprint = computeProposalFingerprint(submission());
  assert.match(fingerprint, FINGERPRINT_PATTERN);
  assert.equal(fingerprint, computeProposalFingerprint(submission()));
  assert.equal(fingerprint, fingerprint.toLowerCase());

  // Re-serialization through JSON (a process/wire boundary) must not change the fingerprint.
  const reserialized = JSON.parse(JSON.stringify(CUT1_PROPOSAL_SUBMISSION_FIXTURE)) as ProposalSubmission;
  assert.equal(computeProposalFingerprint(reserialized), fingerprint);

  // Explicit `undefined`/`null` for absent optional fields canonicalizes like omission.
  assert.equal(
    computeProposalFingerprint({
      ...submission(),
      supersedesNodeId: undefined,
      baseContentSha256: undefined,
      structuredPatch: undefined,
    }),
    fingerprint,
  );
  assert.equal(
    computeProposalFingerprint({
      ...submission(),
      supersedesNodeId: null as unknown as string,
      baseContentSha256: null as unknown as string,
      structuredPatch: null as unknown as Readonly<Record<string, unknown>>,
    }),
    fingerprint,
  );
});

test("computeProposalFingerprint is order-insensitive for object keys, including nested patches", () => {
  const left = submission({
    structuredPatch: { zeta: { beta: 1, alpha: 2 }, alpha: [1, 2, 3] },
  });
  const right = submission({
    structuredPatch: { alpha: [1, 2, 3], zeta: { alpha: 2, beta: 1 } },
  });
  assert.equal(computeProposalFingerprint(left), computeProposalFingerprint(right));

  // Arrays are semantic sequences: reordering them changes the fingerprint.
  assert.notEqual(
    computeProposalFingerprint(submission({ structuredPatch: { ops: ["a", "b"] } })),
    computeProposalFingerprint(submission({ structuredPatch: { ops: ["b", "a"] } })),
  );
});

test("computeProposalFingerprint covers every full-semantics field", () => {
  const baseFingerprint = computeProposalFingerprint(submission());
  const mutations = [
    submission({ operation: "patch-node" }),
    submission({ targetNodeId: "another-node" }),
    submission({ supersedesNodeId: "node-being-superseded" }),
    submission({ candidateNodeType: "note" }),
    submission({ candidateEpistemicStatus: "hypothesis" }),
    submission({ targetRelativePath: "wiki/notes/another.md" }),
    submission({ baseContentSha256: "a".repeat(64) }),
    submission({ proposedMarkdown: `${CUT1_PROPOSAL_SUBMISSION_FIXTURE.proposedMarkdown}\nExtra.` }),
    submission({ structuredPatch: { frontmatter: { status: "active-truth" } } }),
    submission({ rationale: "A different rationale." }),
    submission({ producerId: "weekly-gardener" }),
    submission({ modelTier: "frontier" }),
    submission({ confidence: 0.42 }),
    submission({ scopes: ["domain:design"] }),
    submission({ provenanceRefs: [{ uri: "linear://WOS-3", kind: "work-ref" }] }),
  ];

  const fingerprints = new Set([baseFingerprint, ...mutations.map((item) => computeProposalFingerprint(item))]);
  assert.equal(fingerprints.size, mutations.length + 1, "every semantic field must affect the fingerprint");
  for (const value of fingerprints) {
    assert.match(value, FINGERPRINT_PATTERN);
  }
});

test("submitProposal stages a pending proposal that round-trips the fixture semantics", () => {
  const store = openStagingStoreInMemory();
  try {
    const record = store.submitProposal(submission());
    assertIsoTimestamp(record.createdAt);
    assert.equal(record.updatedAt, record.createdAt);
    assert.equal(record.fingerprintSha256, computeProposalFingerprint(submission()));
    assert.match(record.fingerprintSha256, FINGERPRINT_PATTERN);
    assert.ok(record.proposalId.length > 0);
    assert.equal(record.status, "pending");
    assert.equal(record.operation, "create-node");
    assert.equal(record.targetNodeId, "landmine-sqlite-double-quoted-strings");
    assert.equal(record.supersedesNodeId, null);
    assert.equal(record.candidateNodeType, "landmine");
    assert.equal(record.candidateEpistemicStatus, "exploratory");
    assert.equal(
      record.targetRelativePath,
      "wiki/landmines/landmine-sqlite-double-quoted-strings.md",
    );
    assert.equal(record.baseContentSha256, null);
    assert.equal(record.baseMarkdown, null);
    assert.equal(record.proposedMarkdown, CUT1_PROPOSAL_SUBMISSION_FIXTURE.proposedMarkdown);
    assert.equal(record.structuredPatch, null);
    assert.equal(record.rationale, CUT1_PROPOSAL_SUBMISSION_FIXTURE.rationale);
    assert.equal(record.producerId, "daily-harvester");
    assert.equal(record.modelTier, "economy");
    assert.equal(record.confidence, 0.94);
    assert.deepEqual(record.scopes, CUT1_PROPOSAL_SUBMISSION_FIXTURE.scopes);
    assert.deepEqual(record.provenanceRefs, fixtureProvenanceRefsSortedByUri());
    assert.equal(record.reviewedAt, null);
    assert.equal(record.reviewedBy, null);
    assert.equal(record.reviewNote, null);
    assert.equal(record.appliedCommitSha, null);

    assert.deepEqual(store.getProposal(record.proposalId), record);
    assert.equal(store.getProposal("does-not-exist"), null);
    assert.equal(proposalCount(store), 1);

    const refCount = store.database
      .prepare("SELECT count(*) AS count FROM proposal_provenance_refs")
      .get() as { readonly count: number };
    assert.equal(Number(refCount.count), 2);
  } finally {
    store.close();
  }
});

test("duplicate pending submissions coalesce onto one card with createdAt preserved", async () => {
  const store = openStagingStoreInMemory();
  try {
    const first = store.submitProposal(submission());
    await delay(10);
    const second = store.submitProposal(submission());

    assert.equal(second.proposalId, first.proposalId);
    assert.equal(second.fingerprintSha256, first.fingerprintSha256);
    assert.equal(second.createdAt, first.createdAt);
    assert.ok(
      second.updatedAt > first.updatedAt,
      `updatedAt must advance on coalesce (${first.updatedAt} -> ${second.updatedAt})`,
    );
    assert.equal(second.status, "pending");
    assert.equal(proposalCount(store), 1);
    assert.equal(store.listProposals().length, 1);

    const refCount = store.database
      .prepare("SELECT count(*) AS count FROM proposal_provenance_refs")
      .get() as { readonly count: number };
    assert.equal(Number(refCount.count), 2, "coalescing must upsert, never duplicate, provenance refs");
  } finally {
    store.close();
  }
});

test("different proposal content produces a distinct fingerprint and a new pending card", () => {
  const store = openStagingStoreInMemory();
  try {
    const first = store.submitProposal(submission());
    const second = store.submitProposal(submission({ rationale: "A materially different rationale." }));

    assert.notEqual(second.proposalId, first.proposalId);
    assert.notEqual(second.fingerprintSha256, first.fingerprintSha256);
    assert.equal(second.fingerprintSha256, computeProposalFingerprint(submission({ rationale: "A materially different rationale." })));
    assert.equal(second.status, "pending");
    assert.equal(proposalCount(store), 2);
    assert.equal(store.listProposals({ status: "pending" }).length, 2);
  } finally {
    store.close();
  }
});

test("provenance refs round-trip ordered by ref_uri with null excerpts omitted", () => {
  const store = openStagingStoreInMemory();
  try {
    const record = store.submitProposal(
      submission({
        provenanceRefs: [
          { uri: "zeta://receipt", kind: "file-path" },
          { uri: "alpha://work", kind: "wiki-node", excerpt: "seed excerpt" },
          { uri: "mid://session", kind: "dsh-session" },
        ],
      }),
    );
    const refs = store.getProposal(record.proposalId)?.provenanceRefs ?? [];
    assert.deepEqual(
      refs.map((ref) => ref.uri),
      ["alpha://work", "mid://session", "zeta://receipt"],
    );
    assert.equal(refs[0].excerpt, "seed excerpt");
    assert.equal("excerpt" in refs[1], false, "a NULL excerpt must be omitted");
    assert.equal(refs[1].kind, "dsh-session");

    // Duplicate URIs collapse onto the single-row primary key, last write winning.
    const deduped = store.submitProposal(
      submission({
        rationale: "dedupe provenance refs",
        provenanceRefs: [
          { uri: "alpha://work", kind: "wiki-node", excerpt: "first" },
          { uri: "alpha://work", kind: "work-ref", excerpt: "second" },
        ],
      }),
    );
    const dedupedRefs = store.getProposal(deduped.proposalId)?.provenanceRefs ?? [];
    assert.equal(dedupedRefs.length, 1);
    assert.deepEqual(dedupedRefs[0], { uri: "alpha://work", kind: "work-ref", excerpt: "second" });
  } finally {
    store.close();
  }
});

test("optional fields and NULLs are preserved, structured patches round-trip", () => {
  const store = openStagingStoreInMemory();
  try {
    const minimal: ProposalSubmission = {
      operation: "patch-node",
      targetNodeId: "note-minimal",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/notes/note-minimal.md",
      proposedMarkdown: "# Minimal\n",
      rationale: "Smallest possible proposal.",
      producerId: "cli",
      modelTier: "human",
      provenanceRefs: [],
    };
    const minimalRecord = store.submitProposal(minimal);
    assert.equal(minimalRecord.supersedesNodeId, null);
    assert.equal(minimalRecord.baseContentSha256, null);
    assert.equal(minimalRecord.structuredPatch, null);
    assert.equal(minimalRecord.confidence, null);
    assert.deepEqual(minimalRecord.scopes, []);
    assert.deepEqual(minimalRecord.provenanceRefs, []);

    const supersede: ProposalSubmission = {
      ...submission({ operation: "supersede-node", supersedesNodeId: "D082-legacy-banners" }),
      baseContentSha256: "b".repeat(64),
    };
    const supersedeRecord = store.submitProposal(supersede);
    assert.equal(supersedeRecord.supersedesNodeId, "D082-legacy-banners");
    assert.equal(supersedeRecord.baseContentSha256, "b".repeat(64));

    const structured: ProposalSubmission = submission({
      rationale: "structured patch roundtrip",
      structuredPatch: {
        frontmatter: { status: "active-truth", owners: ["john"] },
        operations: [{ op: "replace", path: "/status" }],
      },
    });
    const structuredRecord = store.submitProposal(structured);
    const reloaded = store.getProposal(structuredRecord.proposalId);
    assert.ok(reloaded);
    assert.deepEqual(reloaded.structuredPatch, {
      frontmatter: { status: "active-truth", owners: ["john"] },
      operations: [{ op: "replace", path: "/status" }],
    });
  } finally {
    store.close();
  }
});

test("listProposals filters by status and target node, orders by created_at DESC then id DESC, clamps limit", () => {
  const store = openStagingStoreInMemory();
  try {
    const created: StagedProposalRecord[] = [];
    for (let index = 0; index < 5; index += 1) {
      created.push(
        store.submitProposal(
          submission({ targetNodeId: `node-${index}`, rationale: `rationale-${index}` }),
        ),
      );
    }
    // Force a deterministic history independent of the wall clock; node-4 ties with node-3.
    const timestamps = [
      "2026-01-01T00:00:03.000Z",
      "2026-01-01T00:00:05.000Z",
      "2026-01-01T00:00:01.000Z",
      "2026-01-01T00:00:04.000Z",
      "2026-01-01T00:00:04.000Z",
    ];
    for (let index = 0; index < created.length; index += 1) {
      store.database
        .prepare("UPDATE proposals SET created_at = ? WHERE proposal_id = ?")
        .run(timestamps[index], created[index].proposalId);
    }

    const all = store.listProposals();
    assert.equal(all.length, 5);
    assert.deepEqual(all.map((record) => record.proposalId), [...all].sort(compareProposalOrder).map((record) => record.proposalId));
    assert.equal(all[0].proposalId, created[1].proposalId, "newest created_at must sort first");
    assert.equal(all.at(-1)?.proposalId, created[2].proposalId, "oldest created_at must sort last");
    assert.deepEqual(
      new Set([all[1].proposalId, all[2].proposalId]),
      new Set([created[3].proposalId, created[4].proposalId]),
    );
    for (const record of all) {
      assert.equal(record.provenanceRefs.length, 2, "listProposals must hydrate provenance refs");
    }

    store.reviewProposal({ proposalId: created[0].proposalId, decision: "accept", reviewer: "john" });
    const pending = store.listProposals({ status: "pending" });
    assert.equal(pending.length, 4);
    assert.equal(pending.some((record) => record.proposalId === created[0].proposalId), false);
    const accepted = store.listProposals({ status: "accepted" });
    assert.deepEqual(accepted.map((record) => record.proposalId), [created[0].proposalId]);
    assert.equal(store.listProposals({ status: "rejected" }).length, 0);
    assert.equal(
      store.listProposals({ status: "bogus" as unknown as StagedProposalRecord["status"] }).length,
      0,
    );
    // Reviewing must not disturb created_at ordering.
    assert.deepEqual(store.listProposals().map((record) => record.proposalId), all.map((record) => record.proposalId));

    const targetFiltered = store.listProposals({ targetNodeId: "node-2" });
    assert.deepEqual(targetFiltered.map((record) => record.proposalId), [created[2].proposalId]);

    const limited = store.listProposals({ limit: 2 });
    assert.deepEqual(limited.map((record) => record.proposalId), all.slice(0, 2).map((record) => record.proposalId));
    assert.equal(store.listProposals({ limit: 0 }).length, 1);
    assert.equal(store.listProposals({ limit: Number.NaN }).length, 5);
    assert.equal(store.listProposals({ limit: 10_000 }).length, 5);
    assert.equal(store.listProposals({ limit: MAX_PROPOSAL_LIST_LIMIT + 1 }).length, 5);
  } finally {
    store.close();
  }
});

test("listProposals defaults to the documented page size", () => {
  const store = openStagingStoreInMemory();
  try {
    for (let index = 0; index < DEFAULT_PROPOSAL_LIST_LIMIT + 5; index += 1) {
      store.submitProposal(submission({ rationale: `paged-rationale-${index}` }));
    }
    assert.equal(proposalCount(store), DEFAULT_PROPOSAL_LIST_LIMIT + 5);

    const defaultPage = store.listProposals();
    assert.equal(defaultPage.length, DEFAULT_PROPOSAL_LIST_LIMIT);

    const everything = store.listProposals({ limit: MAX_PROPOSAL_LIST_LIMIT });
    assert.equal(everything.length, DEFAULT_PROPOSAL_LIST_LIMIT + 5);
    assert.deepEqual(
      defaultPage.map((record) => record.proposalId),
      everything.slice(0, DEFAULT_PROPOSAL_LIST_LIMIT).map((record) => record.proposalId),
    );
  } finally {
    store.close();
  }
});

test("reviewProposal accept resolves a pending card and records the review receipt", () => {
  const store = openStagingStoreInMemory();
  try {
    const pending = store.submitProposal(submission());
    assertIsoTimestamp(pending.createdAt);
    const reviewed = store.reviewProposal({
      proposalId: pending.proposalId,
      decision: "accept",
      reviewer: "john",
      reason: "Grounded in the WOS-2 verification fixture.",
      appliedCommitSha: "c0ffee1234567890",
    });

    assert.equal(reviewed.status, "accepted");
    assert.equal(reviewed.reviewedBy, "john");
    assert.equal(reviewed.reviewNote, "Grounded in the WOS-2 verification fixture.");
    assert.equal(reviewed.appliedCommitSha, "c0ffee1234567890");
    assert.ok(reviewed.reviewedAt);
    assertIsoTimestamp(reviewed.reviewedAt);
    assert.equal(reviewed.updatedAt, reviewed.reviewedAt);
    assert.ok(reviewed.updatedAt >= pending.updatedAt);
    assert.equal(reviewed.createdAt, pending.createdAt);
    assert.equal(reviewed.fingerprintSha256, pending.fingerprintSha256);
    assert.equal(reviewed.proposedMarkdown, pending.proposedMarkdown);
    assert.deepEqual(store.getProposal(pending.proposalId), reviewed);
    assert.equal(store.listProposals({ status: "pending" }).length, 0);
    assert.equal(store.listProposals({ status: "accepted" }).length, 1);
  } finally {
    store.close();
  }
});

test("reviewProposal edit-and-ratify requires and replaces the proposed Markdown", () => {
  const store = openStagingStoreInMemory();
  try {
    const pending = store.submitProposal(submission());
    const editedMarkdown = "# Edited landmine\n\nRatified with human edits.\n";
    const reviewed = store.reviewProposal({
      proposalId: pending.proposalId,
      decision: "edit-and-ratify",
      reviewer: "john",
      editedMarkdown,
      reason: "Tightened wording.",
    });

    assert.equal(reviewed.status, "edited-and-accepted");
    assert.equal(reviewed.proposedMarkdown, editedMarkdown);
    assert.equal(reviewed.reviewNote, "Tightened wording.");
    assert.equal(reviewed.reviewedBy, "john");
    assert.ok(reviewed.reviewedAt);
    // The fingerprint identifies the original submission, not the ratified edit.
    assert.equal(reviewed.fingerprintSha256, computeProposalFingerprint(submission()));

    const withoutReason = store.submitProposal(submission({ rationale: "second card" }));
    const reviewedWithoutReason = store.reviewProposal({
      proposalId: withoutReason.proposalId,
      decision: "edit-and-ratify",
      reviewer: "john",
      editedMarkdown: "# Second edit\n",
    });
    assert.equal(reviewedWithoutReason.reviewNote, null);
  } finally {
    store.close();
  }
});

test("reviewProposal reject requires a non-empty reason and preserves the Markdown", () => {
  const store = openStagingStoreInMemory();
  try {
    const pending = store.submitProposal(submission());
    const reviewed = store.reviewProposal({
      proposalId: pending.proposalId,
      decision: "reject",
      reviewer: "john",
      reason: "Not grounded in a reproducible receipt.",
    });
    assert.equal(reviewed.status, "rejected");
    assert.equal(reviewed.reviewNote, "Not grounded in a reproducible receipt.");
    assert.equal(reviewed.reviewedBy, "john");
    assert.equal(reviewed.proposedMarkdown, pending.proposedMarkdown);
    assert.equal(reviewed.appliedCommitSha, null);
  } finally {
    store.close();
  }
});

test("invalid reviews throw and leave the pending card untouched", () => {
  const store = openStagingStoreInMemory();
  try {
    const pending = store.submitProposal(submission());

    assert.throws(
      () => store.reviewProposal({ proposalId: pending.proposalId, decision: "reject", reviewer: "john" }),
      /reject decision requires a non-empty reason/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: pending.proposalId,
          decision: "reject",
          reviewer: "john",
          reason: "   ",
        }),
      /reject decision requires a non-empty reason/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: pending.proposalId,
          decision: "edit-and-ratify",
          reviewer: "john",
        }),
      /edit-and-ratify decision requires editedMarkdown/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: pending.proposalId,
          decision: "edit-and-ratify",
          reviewer: "john",
          editedMarkdown: "",
        }),
      /edit-and-ratify decision requires editedMarkdown/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: pending.proposalId,
          decision: "approve" as unknown as ProposalReviewDecision,
          reviewer: "john",
        }),
      /review decision is not supported/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: pending.proposalId,
          decision: "accept",
          reviewer: "",
        }),
      /reviewer must be a non-empty string/u,
    );

    const untouched = store.getProposal(pending.proposalId);
    assert.ok(untouched);
    assert.equal(untouched.status, "pending");
    assert.equal(untouched.reviewedAt, null);
    assert.equal(untouched.reviewedBy, null);
    assert.equal(untouched.reviewNote, null);
    assert.equal(untouched.updatedAt, pending.updatedAt);
  } finally {
    store.close();
  }
});

test("unknown proposals and double reviews throw", () => {
  const store = openStagingStoreInMemory();
  try {
    assert.throws(
      () => store.reviewProposal({ proposalId: "missing-proposal", decision: "accept", reviewer: "john" }),
      /unknown proposal: missing-proposal/u,
    );

    const pending = store.submitProposal(submission());
    store.reviewProposal({ proposalId: pending.proposalId, decision: "accept", reviewer: "john" });
    assert.throws(
      () => store.reviewProposal({ proposalId: pending.proposalId, decision: "accept", reviewer: "john" }),
      /already 'accepted'|cannot be reviewed again/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: pending.proposalId,
          decision: "reject",
          reviewer: "john",
          reason: "late rejection",
        }),
      /cannot be reviewed again/u,
    );

    const rejected = store.submitProposal(submission({ rationale: "to reject" }));
    store.reviewProposal({
      proposalId: rejected.proposalId,
      decision: "reject",
      reviewer: "john",
      reason: "out of scope",
    });
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: rejected.proposalId,
          decision: "accept",
          reviewer: "john",
        }),
      /already 'rejected'|cannot be reviewed again/u,
    );

    const refined = store.updateRejectedReason?.({
      proposalId: rejected.proposalId,
      reviewer: "john",
      reason: "Superseded by newer canonical rule.",
    });
    assert.equal(refined?.status, "rejected");
    assert.equal(refined?.reviewNote, "Superseded by newer canonical rule.");

    assert.throws(
      () =>
        store.updateRejectedReason?.({
          proposalId: pending.proposalId,
          reviewer: "john",
          reason: "cannot annotate accepted card",
        }),
      /only 'rejected' proposals can update their rejection reason/u,
    );
    assert.equal(proposalCount(store), 2);
  } finally {
    store.close();
  }
});

test("resubmitting the same fingerprint after review stages a fresh pending card", () => {
  const store = openStagingStoreInMemory();
  try {
    const first = store.submitProposal(submission());
    store.reviewProposal({ proposalId: first.proposalId, decision: "accept", reviewer: "john" });

    const second = store.submitProposal(submission());
    assert.notEqual(second.proposalId, first.proposalId);
    assert.equal(second.fingerprintSha256, first.fingerprintSha256);
    assert.equal(second.status, "pending");
    assert.equal(proposalCount(store), 2);
    assert.deepEqual(
      store.listProposals({ status: "pending" }).map((record) => record.proposalId),
      [second.proposalId],
    );
    assert.deepEqual(
      store.listProposals({ status: "accepted" }).map((record) => record.proposalId),
      [first.proposalId],
    );
  } finally {
    store.close();
  }
});

test("submitProposal validates the full submission before writing anything", () => {
  const store = openStagingStoreInMemory();
  try {
    const invalidCases: ReadonlyArray<{ readonly submission: ProposalSubmission; readonly pattern: RegExp }> = [
      { submission: submission({ confidence: 1.01 }), pattern: /confidence must be a number in \[0, 1\]/u },
      { submission: submission({ confidence: -0.01 }), pattern: /confidence must be a number in \[0, 1\]/u },
      { submission: submission({ confidence: Number.NaN }), pattern: /confidence must be a number in \[0, 1\]/u },
      {
        submission: submission({ scopes: ["bogus:anything" as unknown as ScopeSelector] }),
        pattern: /scope is not a valid <namespace>:<pattern> selector/u,
      },
      {
        submission: submission({ scopes: ["path:" as ScopeSelector] }),
        pattern: /scope is not a valid <namespace>:<pattern> selector/u,
      },
      {
        submission: submission({ scopes: ["path" as unknown as ScopeSelector] }),
        pattern: /scope is not a valid <namespace>:<pattern> selector/u,
      },
      {
        submission: submission({ baseContentSha256: "too-short" }),
        pattern: /baseContentSha256 must be a 64-character SHA-256 hex string/u,
      },
      { submission: submission({ targetNodeId: "" }), pattern: /targetNodeId must be a non-empty string/u },
      { submission: submission({ targetRelativePath: "  " }), pattern: /targetRelativePath must be a non-empty string/u },
      { submission: submission({ proposedMarkdown: "" }), pattern: /proposedMarkdown must be a non-empty string/u },
      { submission: submission({ rationale: "" }), pattern: /rationale must be a non-empty string/u },
      { submission: submission({ producerId: "" }), pattern: /producerId must be a non-empty string/u },
      {
        submission: submission({ operation: "delete-node" as unknown as ProposalSubmission["operation"] }),
        pattern: /operation is not supported/u,
      },
      {
        submission: submission({ candidateNodeType: "widget" as unknown as ProposalSubmission["candidateNodeType"] }),
        pattern: /candidateNodeType is not a canonical node type/u,
      },
      {
        submission: submission({
          candidateEpistemicStatus: "rumor" as unknown as ProposalSubmission["candidateEpistemicStatus"],
        }),
        pattern: /candidateEpistemicStatus is not a canonical epistemic status/u,
      },
      {
        submission: submission({ modelTier: "robot" as unknown as ProposalSubmission["modelTier"] }),
        pattern: /modelTier is not a valid producer tier/u,
      },
      {
        submission: submission({ provenanceRefs: [{ uri: "", kind: "work-ref" }] }),
        pattern: /provenanceRefs\[\]\.uri must be a non-empty string/u,
      },
      {
        submission: submission({
          provenanceRefs: [{ uri: "linear://WOS-2", kind: "nonsense" as unknown as ProvenanceRefKind }],
        }),
        pattern: /provenanceRefs\[\]\.kind is not a valid kind/u,
      },
    ];

    for (const invalidCase of invalidCases) {
      assert.throws(() => store.submitProposal(invalidCase.submission), invalidCase.pattern);
    }
    assert.throws(
      () => store.submitProposal(null as unknown as ProposalSubmission),
      /proposal submission must be an object/u,
    );
    assert.equal(proposalCount(store), 0, "failed validation must never write a staging row");
    assert.deepEqual(store.listProposals(), []);
  } finally {
    store.close();
  }
});

test("createStagingStore wraps a raw DatabaseSync connection and close is idempotent", () => {
  const database = new DatabaseSync(":memory:");
  const store = createStagingStore(database);
  assert.equal(store.database, database);

  const record = store.submitProposal(submission());
  assert.equal(store.getProposal(record.proposalId)?.status, "pending");

  store.close();
  store.close();
  assert.throws(() => store.listProposals(), /staging store is closed/u);
  assert.throws(() => store.submitProposal(submission()), /staging store is closed/u);
  assert.throws(() => store.reviewProposal({ proposalId: record.proposalId, decision: "accept", reviewer: "john" }), /staging store is closed/u);
});

test("createStagingStore wraps an already-bootstrapped staging sidecar", () => {
  const handle = openSidecarInMemory("staging.sqlite");
  const store = createStagingStore(handle.database);
  try {
    const record = store.submitProposal(submission());
    assert.equal(store.listProposals().length, 1);
    assert.equal(store.getProposal(record.proposalId)?.fingerprintSha256, computeProposalFingerprint(submission()));
  } finally {
    store.close();
  }
});

test("openStagingStoreInMemory supports the full lifecycle and idempotent close", () => {
  const store = openStagingStoreInMemory();
  const first = store.submitProposal(submission());
  store.reviewProposal({ proposalId: first.proposalId, decision: "accept", reviewer: "john" });
  assert.equal(store.listProposals({ status: "accepted" }).length, 1);

  store.close();
  store.close();
  assert.throws(() => store.getProposal(first.proposalId), /staging store is closed/u);
});

test("file-backed .wikiwiz/staging.sqlite persists proposals and coalescing across reopen", async (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const stagingPath = workspace.sidecarPath("staging.sqlite");
  assert.equal(fs.existsSync(workspace.sidecarDir), false);

  const store = openStagingStore(stagingPath);
  const pending = store.submitProposal(submission());
  const toReview = store.submitProposal(submission({ rationale: "review me" }));
  const reviewed = store.reviewProposal({
    proposalId: toReview.proposalId,
    decision: "reject",
    reviewer: "john",
    reason: "superseded by a better harvest",
  });
  store.close();

  assert.equal(fs.existsSync(workspace.sidecarDir), true);
  assert.equal(fs.existsSync(stagingPath), true);

  const reopened = openStagingStore(stagingPath);
  try {
    assert.equal(reopened.listProposals().length, 2);
    assert.deepEqual(reopened.getProposal(pending.proposalId), pending);
    assert.deepEqual(reopened.getProposal(toReview.proposalId), reviewed);

    // Cross-process deduplication: the existing pending card is refreshed in place.
    await delay(10);
    const coalesced = reopened.submitProposal(submission());
    assert.equal(coalesced.proposalId, pending.proposalId);
    assert.equal(coalesced.createdAt, pending.createdAt);
    assert.ok(coalesced.updatedAt > pending.updatedAt);
    assert.equal(proposalCount(reopened), 2);

    // A resolved fingerprint may be staged as a fresh pending proposal after reopen.
    const restaged = reopened.submitProposal(submission({ rationale: "review me" }));
    assert.notEqual(restaged.proposalId, toReview.proposalId);
    assert.equal(restaged.status, "pending");
    assert.equal(proposalCount(reopened), 3);
  } finally {
    reopened.close();
    reopened.close();
  }
});

test("Sprint 15 brief/provenance metadata round-trips and migrates legacy staging.sqlite rows cleanly", () => {
  // 1. Seed a legacy v1 staging.sqlite database (without metadata_json column) and 3 legacy rows.
  const legacyDb = new DatabaseSync(":memory:");
  legacyDb.exec(STAGING_SQLITE_DDL);
  for (let idx = 1; idx <= 3; idx += 1) {
    legacyDb
      .prepare(
        `INSERT INTO proposals (
           proposal_id, fingerprint_sha256, operation, status, target_node_id,
           supersedes_node_id, candidate_node_type, candidate_epistemic_status,
           target_relative_path, base_content_sha256, proposed_markdown,
           structured_patch_json, rationale, producer_id, model_tier, confidence,
           scopes_json, created_at, updated_at
         ) VALUES (?, ?, 'patch-node', 'pending', ?, NULL, 'spec', 'active-truth', ?, NULL, '# Legacy\n', NULL, 'Legacy rationale', 'daily-harvester', 'economy', NULL, '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run(
        `legacy-${idx}`,
        `${idx}`.repeat(64),
        `legacy-node-${idx}`,
        `wiki/specs/legacy-node-${idx}.md`,
      );
  }

  const store = createStagingStore(legacyDb);
  try {
    const legacyRows = store.listProposals();
    assert.equal(legacyRows.length, 3);
    assert.equal(legacyRows[0]?.summary, undefined);
    assert.equal(legacyRows[0]?.routingTier, undefined);

    // 2. Submit a Sprint 15 proposal carrying summary, implications, quote, verification, and tier.
    const staged = store.submitProposal(
      submission({
        summary: "Adds tiered approval presets without bypassing core-law sign-off.",
        implications: ["Affects 2 linked docs: Inbox, Runtime"],
        userDirectedQuote: "Always keep core decisions in Inbox on VS Code.",
        transcriptVerified: false,
        routingTier: "inbox",
        approvalCategory: "user-directed-chat",
      }),
    );

    assert.equal(staged.summary, "Adds tiered approval presets without bypassing core-law sign-off.");
    assert.deepEqual(staged.implications, ["Affects 2 linked docs: Inbox, Runtime"]);
    assert.equal(staged.userDirectedQuote, "Always keep core decisions in Inbox on VS Code.");
    assert.equal(staged.transcriptVerified, false);
    assert.equal(staged.routingTier, "inbox");
    assert.equal(staged.approvalCategory, "user-directed-chat");
    assert.equal(staged.groupKey, staged.targetNodeId);

    assert.deepEqual(store.getProposal(staged.proposalId), staged);

    // 3. Invalid metadata inputs fail validation before writing.
    assert.throws(
      () => store.submitProposal(submission({ routingTier: "invalid-tier" as never })),
      /routingTier is not valid/u,
    );
    assert.throws(
      () => store.submitProposal(submission({ approvalCategory: "bogus" as never })),
      /approvalCategory is not valid/u,
    );
    assert.throws(
      () => store.submitProposal(submission({ implications: [123 as never] })),
      /implications must be an array of strings/u,
    );
  } finally {
    store.close();
  }
});

test("countProposalsByStatus uses SQL GROUP BY across all 5 statuses and getStagingRevision tracks mutations deterministically", () => {
  const store = openStagingStoreInMemory();
  try {
    const emptyRev = store.getStagingRevision();
    assert.equal(emptyRev.pendingCount, 0);
    assert.equal(emptyRev.latestUpdatedAt, null);
    assert.deepEqual(store.countProposalsByStatus(), {
      pending: 0,
      accepted: 0,
      "edited-and-accepted": 0,
      rejected: 0,
      superseded: 0,
    });

    const p1 = store.submitProposal(
      submission({ targetNodeId: "D010-one", producerId: "agent-a", modelTier: "economy" }),
    );
    const revAfterStage1 = store.getStagingRevision();
    assert.equal(revAfterStage1.pendingCount, 1);
    assert.ok(revAfterStage1.latestUpdatedAt !== null);
    assert.notEqual(revAfterStage1.revision, emptyRev.revision);

    const p2 = store.submitProposal(
      submission({ targetNodeId: "D011-two", producerId: "agent-b", modelTier: "frontier" }),
    );
    const p3 = store.submitProposal(
      submission({ targetNodeId: "D012-three", producerId: "agent-a", modelTier: "economy" }),
    );
    const p4 = store.submitProposal(
      submission({ targetNodeId: "D013-four", producerId: "agent-a", modelTier: "economy" }),
    );
    const p5 = store.submitProposal(
      submission({
        targetNodeId: "D014-five",
        producerId: "agent-a",
        modelTier: "economy",
        operation: "patch-node",
        baseContentSha256: "a".repeat(64),
      }),
    );

    const revAfterAllStaged = store.getStagingRevision();
    assert.equal(revAfterAllStaged.pendingCount, 5);
    assert.notEqual(revAfterAllStaged.revision, revAfterStage1.revision);

    // Approve, edit-and-ratify, reject, and supersede one each.
    store.reviewProposal({ proposalId: p2.proposalId, decision: "accept", reviewer: "john" });
    const revAfterApprove = store.getStagingRevision();
    assert.equal(revAfterApprove.pendingCount, 4);
    assert.notEqual(revAfterApprove.revision, revAfterAllStaged.revision);

    store.reviewProposal({
      proposalId: p3.proposalId,
      decision: "edit-and-ratify",
      reviewer: "john",
      editedMarkdown: "# Edited\n\nUpdated text.\n",
    });
    const revAfterEdit = store.getStagingRevision();
    assert.equal(revAfterEdit.pendingCount, 3);
    assert.notEqual(revAfterEdit.revision, revAfterApprove.revision);

    store.reviewProposal({
      proposalId: p4.proposalId,
      decision: "reject",
      reviewer: "john",
      reason: "Out of scope",
    });
    const revAfterReject = store.getStagingRevision();
    assert.equal(revAfterReject.pendingCount, 2);
    assert.notEqual(revAfterReject.revision, revAfterEdit.revision);

    store.retireStaleProposals({
      headSha256ByNodeId: { "D014-five": "b".repeat(64) },
    });
    const revAfterRetire = store.getStagingRevision();
    assert.equal(revAfterRetire.pendingCount, 1);
    assert.notEqual(revAfterRetire.revision, revAfterReject.revision);

    assert.deepEqual(store.countProposalsByStatus(), {
      pending: 1,
      accepted: 1,
      "edited-and-accepted": 1,
      rejected: 1,
      superseded: 1,
    });
    assert.deepEqual(store.countProposalsByStatus({ producerId: "agent-a", modelTier: "economy" }), {
      pending: 1,
      accepted: 0,
      "edited-and-accepted": 1,
      rejected: 1,
      superseded: 1,
    });
    assert.deepEqual(store.countProposalsByStatus({ targetNodeId: p1.targetNodeId }), {
      pending: 1,
      accepted: 0,
      "edited-and-accepted": 0,
      rejected: 0,
      superseded: 0,
    });
    void p5;
  } finally {
    store.close();
  }
});

test("Sprint 18 WOS-190 persists base_markdown + additive structuredPatch, migrates legacy DBs, validates CAS reviews, and preserves rebasable drafts", async (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());

  const shaA = "a".repeat(64);
  const shaB = "b".repeat(64);
  const shaC = "c".repeat(64);
  const baseMarkdown = "---\nid: spec-sync\nnav_title: \"Sync spec\"\n---\n\n# Sync spec\n\nOriginal prose.\n";
  const proposedMarkdown = `${baseMarkdown}\n## Retry backoff\n\nUse exponential backoff on HTTP 429.\n`;
  const additivePatch = {
    kind: "additive-section" as const,
    mode: "append-section" as const,
    heading: "## Retry backoff",
    captureTitle: "Retry backoff",
    sectionBody: "Use exponential backoff on HTTP 429.",
    captureKind: "decision-hint",
  };

  // 1. Legacy pre-Sprint-18 SQLite database lacking `base_markdown` and `metadata_json`
  const legacyDb = new DatabaseSync(":memory:");
  legacyDb.exec(`
    CREATE TABLE proposals (
      proposal_id TEXT PRIMARY KEY NOT NULL,
      fingerprint_sha256 TEXT NOT NULL CHECK (length(fingerprint_sha256) = 64),
      operation TEXT NOT NULL CHECK (operation IN (
        'create-node', 'patch-node', 'supersede-node', 'flag-needs-review', 'archive-node'
      )),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
        'pending', 'accepted', 'edited-and-accepted', 'rejected', 'superseded'
      )),
      target_node_id TEXT NOT NULL,
      supersedes_node_id TEXT,
      candidate_node_type TEXT NOT NULL,
      candidate_epistemic_status TEXT NOT NULL,
      target_relative_path TEXT NOT NULL,
      base_content_sha256 TEXT CHECK (base_content_sha256 IS NULL OR length(base_content_sha256) = 64),
      proposed_markdown TEXT NOT NULL,
      structured_patch_json TEXT CHECK (structured_patch_json IS NULL OR json_valid(structured_patch_json)),
      rationale TEXT NOT NULL,
      producer_id TEXT NOT NULL,
      model_tier TEXT NOT NULL CHECK (model_tier IN ('frontier', 'economy', 'human')),
      confidence REAL,
      scopes_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(scopes_json)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewed_by TEXT,
      review_note TEXT,
      applied_commit_sha TEXT
    );
    CREATE TABLE proposal_provenance_refs (
      proposal_id TEXT NOT NULL REFERENCES proposals(proposal_id) ON DELETE CASCADE,
      ref_uri TEXT NOT NULL,
      ref_kind TEXT NOT NULL,
      excerpt TEXT,
      PRIMARY KEY (proposal_id, ref_uri)
    );
  `);
  legacyDb
    .prepare(
      `INSERT INTO proposals (
         proposal_id, fingerprint_sha256, operation, status, target_node_id,
         supersedes_node_id, candidate_node_type, candidate_epistemic_status,
         target_relative_path, base_content_sha256, proposed_markdown,
         structured_patch_json, rationale, producer_id, model_tier, confidence,
         scopes_json, created_at, updated_at
       ) VALUES ('legacy-pre-s18', ?, 'patch-node', 'pending', 'spec-legacy', NULL,
         'spec', 'active-truth', 'wiki/specs/spec-legacy.md', ?, '# Legacy\n', NULL,
         'Legacy draft before base_markdown existed', 'daily-harvester', 'economy', NULL,
         '[]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    )
    .run("1".repeat(64), shaA);

  const migratedStore = createStagingStore(legacyDb);
  try {
    const legacyRow = migratedStore.getProposal("legacy-pre-s18");
    assert.ok(legacyRow);
    assert.equal(legacyRow.baseMarkdown, null, "legacy rows without base_markdown must read as null");
    assert.equal(legacyRow.structuredPatch, null);

    // New proposal persists base_markdown + additive structuredPatch in the migrated table
    const migratedNew = migratedStore.submitProposal(
      submission({
        operation: "patch-node",
        targetNodeId: "spec-sync",
        targetRelativePath: "wiki/specs/spec-sync.md",
        baseContentSha256: shaA,
        baseMarkdown,
        proposedMarkdown,
        structuredPatch: additivePatch,
      }),
    );
    assert.equal(migratedNew.baseMarkdown, baseMarkdown);
    assert.deepEqual(migratedNew.structuredPatch, additivePatch);
    assert.equal(migratedStore.getProposal(migratedNew.proposalId)?.baseMarkdown, baseMarkdown);
  } finally {
    migratedStore.close();
  }

  // 2. File-backed persistence, coalesce base_markdown backfill, CAS review validation, and Harvester non-retirement
  const stagingPath = workspace.sidecarPath("staging.sqlite");
  const store = openStagingStore(stagingPath);
  try {
    // Coalescing backfills base_markdown without changing proposalId or fingerprintSha256
    const withoutBase = store.submitProposal(
      submission({
        operation: "patch-node",
        targetNodeId: "spec-sync",
        targetRelativePath: "wiki/specs/spec-sync.md",
        baseContentSha256: shaA,
        proposedMarkdown,
        structuredPatch: additivePatch,
      }),
    );
    assert.equal(withoutBase.baseMarkdown, null);

    const withBase = store.submitProposal(
      submission({
        operation: "patch-node",
        targetNodeId: "spec-sync",
        targetRelativePath: "wiki/specs/spec-sync.md",
        baseContentSha256: shaA,
        baseMarkdown,
        proposedMarkdown,
        structuredPatch: additivePatch,
      }),
    );
    assert.equal(withBase.proposalId, withoutBase.proposalId);
    assert.equal(withBase.fingerprintSha256, withoutBase.fingerprintSha256);
    assert.equal(withBase.baseMarkdown, baseMarkdown);

    // Invalid baseMarkdown or malformed additive structuredPatch is rejected before write
    assert.throws(
      () => store.submitProposal(submission({ baseMarkdown: 42 as unknown as string })),
      /baseMarkdown must be a string or null/u,
    );
    assert.throws(
      () =>
        store.submitProposal(
          submission({
            structuredPatch: {
              kind: "additive-section",
              mode: "bad-mode" as never,
              sectionBody: "Body",
            },
          }),
        ),
      /structuredPatch\.mode is not valid/u,
    );
    assert.throws(
      () =>
        store.submitProposal(
          submission({
            structuredPatch: {
              kind: "additive-section",
              mode: "append-section",
              sectionBody: "   ",
            },
          }),
        ),
      /requires a non-empty sectionBody/u,
    );

    // Harvester stale-base retirement preserves additive drafts targeting existing docs and honors canAutoRebase
    const plainStale = store.submitProposal(
      submission({
        operation: "patch-node",
        targetNodeId: "spec-plain-stale",
        targetRelativePath: "wiki/specs/spec-plain-stale.md",
        baseContentSha256: shaA,
        rationale: "Plain stale patch",
      }),
    );
    const disjointRebasable = store.submitProposal(
      submission({
        operation: "patch-node",
        targetNodeId: "spec-disjoint",
        targetRelativePath: "wiki/specs/spec-disjoint.md",
        baseContentSha256: shaA,
        baseMarkdown,
        rationale: "Disjoint section edit",
      }),
    );
    const additiveDeletedTarget = store.submitProposal(
      submission({
        operation: "patch-node",
        targetNodeId: "spec-deleted",
        targetRelativePath: "wiki/specs/spec-deleted.md",
        baseContentSha256: shaA,
        baseMarkdown,
        structuredPatch: additivePatch,
        rationale: "Additive capture on deleted doc",
      }),
    );

    // Default additive guard preserves `withBase` (target exists at shaB) while retiring plainStale & deleted target
    const retiredDefault = store.retireStaleProposals({
      headSha256ByNodeId: new Map([
        ["spec-sync", shaB],
        ["spec-plain-stale", shaB],
        ["spec-disjoint", shaA], // still fresh during this pass
      ]),
    });
    assert.deepEqual(
      retiredDefault.map((r) => r.proposalId).sort(),
      [plainStale.proposalId, additiveDeletedTarget.proposalId].sort(),
    );
    assert.equal(store.getProposal(withBase.proposalId)?.status, "pending");

    // Caller-supplied `canAutoRebase` predicate preserves cleanly rebasable disjoint-section drafts
    const retiredWithPredicate = store.retireStaleProposals({
      headSha256ByNodeId: new Map([
        ["spec-sync", shaB],
        ["spec-disjoint", shaB],
      ]),
      canAutoRebase: (record) => record.targetNodeId === "spec-disjoint" || record.targetNodeId === "spec-sync",
    });
    assert.deepEqual(retiredWithPredicate, []);
    assert.equal(store.getProposal(disjointRebasable.proposalId)?.status, "pending");

    // CAS-against-head & merge resolution review validation
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: withBase.proposalId,
          decision: "accept",
          reviewer: "john",
          expectedHeadSha256: "not-a-sha",
        }),
      /expectedHeadSha256 must be a 64-character SHA-256 hex string/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: withBase.proposalId,
          decision: "accept",
          reviewer: "john",
          resolution: "invalid-mode" as never,
        }),
      /review resolution is not supported/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: withBase.proposalId,
          decision: "accept",
          reviewer: "john",
          resolution: "manual-combine",
        }),
      /manual-combine resolution requires decision 'edit-and-ratify'/u,
    );
    assert.throws(
      () =>
        store.reviewProposal({
          proposalId: withBase.proposalId,
          decision: "reject",
          reviewer: "john",
          reason: "nope",
          resolution: "keep-both",
        }),
      /reject decision cannot specify a merge resolution/u,
    );

    // Valid accept + resolution: "rebased" persists rebased Markdown while keeping status "accepted"
    const rebasedApplied = `${baseMarkdown}\n## Existing note\n\nKept.\n\n## Retry backoff\n\nUse exponential backoff on HTTP 429.\n`;
    const acceptedRebased = store.reviewProposal({
      proposalId: withBase.proposalId,
      decision: "accept",
      reviewer: "john",
      expectedHeadSha256: shaB,
      resolution: "rebased",
      editedMarkdown: rebasedApplied,
    });
    assert.equal(acceptedRebased.status, "accepted");
    assert.equal(acceptedRebased.proposedMarkdown, rebasedApplied);

    // Valid edit-and-ratify + resolution: "manual-combine" resolves as "edited-and-accepted"
    const combinedMarkdown = `${baseMarkdown}\n## Combined\n\nBoth edits combined.\n`;
    const editedCombined = store.reviewProposal({
      proposalId: disjointRebasable.proposalId,
      decision: "edit-and-ratify",
      reviewer: "john",
      expectedHeadSha256: shaC,
      resolution: "manual-combine",
      editedMarkdown: combinedMarkdown,
    });
    assert.equal(editedCombined.status, "edited-and-accepted");
    assert.equal(editedCombined.proposedMarkdown, combinedMarkdown);
  } finally {
    store.close();
  }

  // Reopen file-backed staging.sqlite and verify base_markdown & structured_patch survived on disk
  const reopened = openStagingStore(stagingPath);
  try {
    const accepted = reopened.listProposals({ status: "accepted" });
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0]?.baseMarkdown, baseMarkdown);
    assert.deepEqual(accepted[0]?.structuredPatch, additivePatch);
  } finally {
    reopened.close();
  }
});
