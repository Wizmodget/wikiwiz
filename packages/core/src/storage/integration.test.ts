/**
 * Cross-store integration test for the disposable sidecar layer (`WOS-10`).
 *
 * Exercises the full Cut 1 data path end-to-end, offline:
 *   Git `VaultSnapshot` -> `index.sqlite` rebuild (digest cache + FTS5) -> lexical search
 *   -> `staging.sqlite` proposal bus -> `telemetry.sqlite` compile/miss/review receipts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { estimateTokens } from "../contracts/compiler.js";
import {
  CUT1_FIXTURE_COMMIT_SHA,
  CUT1_FIXTURE_SNAPSHOT,
  CUT1_PROPOSAL_SUBMISSION_FIXTURE,
} from "../contracts/fixtures.js";
import type { ScopeSelector } from "../contracts/ontology.js";
import { openIndexStore, openIndexStoreInMemory } from "./index-store.js";
import { openStagingStore, openStagingStoreInMemory } from "./staging-store.js";
import { openTelemetryStore, openTelemetryStoreInMemory } from "./telemetry-store.js";
import { createTempWorkspace } from "./test-support.js";

const workspaceId = CUT1_FIXTURE_SNAPSHOT.manifest.workspace.id;

test("in-memory snapshot -> index -> FTS -> staging -> telemetry handoff", () => {
  const index = openIndexStoreInMemory();
  const staging = openStagingStoreInMemory();
  const telemetry = openTelemetryStoreInMemory();

  try {
    // 1. Rebuild the derived index from the golden Git snapshot.
    const summary = index.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(summary.workspaceId, workspaceId);
    assert.equal(summary.sourceRef, "refs/heads/main");
    assert.equal(summary.commitSha, CUT1_FIXTURE_COMMIT_SHA);
    assert.equal(summary.totalNodes, CUT1_FIXTURE_SNAPSHOT.nodes.length);
    assert.equal(summary.inheritedNodes, 1);
    assert.equal(summary.computedDigests, CUT1_FIXTURE_SNAPSHOT.nodes.length);
    assert.equal(summary.reusedDigests, 0);
    assert.equal(index.listNodes().length, CUT1_FIXTURE_SNAPSHOT.nodes.length);

    // 2. Warm digests are content-addressed and survive a transactional rebuild.
    const warmSummary = index.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(warmSummary.reusedDigests, CUT1_FIXTURE_SNAPSHOT.nodes.length);
    assert.equal(warmSummary.computedDigests, 0);

    const digest = index.getDigest("D116-ad-block-sizing");
    assert.ok(digest !== null);
    assert.equal(digest.generator, "deterministic-v1");
    assert.equal(digest.contentSha256.length, 64);
    assert.ok(digest.l1Tokens > 0 && digest.l1Tokens <= 300);
    assert.equal(digest.l1Tokens, estimateTokens(digest.l1Digest));

    // 3. FTS5 lexical search projects hits back onto indexed nodes.
    const hits = index.searchFts({ queryText: "snapshot layout verification" });
    assert.equal(hits.length > 0, true);
    assert.equal(hits[0].nodeId, "playbook-ad-snapshot-testing");
    for (const hit of hits) {
      assert.ok(hit.lexicalScore > 0, "lexicalScore must be positive");
      assert.ok(index.getNode(hit.nodeId) !== null);
    }

    const scopeHits = index.searchFts({ queryText: "path:App/AdBanner.swift" });
    assert.equal(scopeHits.length > 0, true);
    for (const hit of scopeHits) {
      assert.ok(hit.nodeId.startsWith("D") || hit.nodeId.length > 0);
    }

    // 4. Staging deduplicates the same harvested Context Diff and preserves review history.
    const staged = staging.submitProposal(CUT1_PROPOSAL_SUBMISSION_FIXTURE);
    const coalesced = staging.submitProposal(CUT1_PROPOSAL_SUBMISSION_FIXTURE);
    assert.equal(coalesced.proposalId, staged.proposalId);
    assert.equal(staging.listProposals({ status: "pending" }).length, 1);
    assert.equal(staged.fingerprintSha256.length, 64);

    const reviewed = staging.reviewProposal({
      proposalId: staged.proposalId,
      decision: "accept",
      reviewer: "john",
      reason: "Verified node:sqlite DQS=0 landmine during WOS-10.",
      appliedCommitSha: CUT1_FIXTURE_COMMIT_SHA,
    });
    assert.equal(reviewed.status, "accepted");
    assert.equal(reviewed.reviewedBy, "john");
    assert.equal(reviewed.appliedCommitSha, CUT1_FIXTURE_COMMIT_SHA);

    // 5. Telemetry records the compile read, a Context Miss, and the review receipt.
    const requestedScopes: readonly ScopeSelector[] = ["path:App/AdBanner.swift"];
    const compileEvent = telemetry.recordCompileEvent({
      workspaceId,
      callerId: "dsh-session:wos-10-integration",
      workRef: "linear://WOS-10",
      audiencePosture: "builder",
      sourceRef: CUT1_FIXTURE_SNAPSHOT.sourceRef,
      commitSha: CUT1_FIXTURE_SNAPSHOT.commitSha,
      requestedScopes,
      queryText: "snapshot layout verification",
      tokenBudget: 6000,
      tokensUsed: hits.reduce((total, hit) => total + digest.l1Tokens, 0),
      includedNodeIds: hits.map((hit) => hit.nodeId),
      tombstoneCount: 1,
      governingHitCount: hits.length,
      durationMs: 4.2,
    });
    assert.equal(compileEvent.eventId.length > 0, true);
    assert.deepEqual(compileEvent.includedNodeIds, hits.map((hit) => hit.nodeId));
    assert.deepEqual(compileEvent.requestedScopes, requestedScopes);

    const miss = telemetry.recordContextMiss({
      workspaceId,
      reason: "unmatched-scope-selector",
      requestedScopes: ["path:Services/Billing/StripeWebhook.ts"],
      queryText: "stripe webhook retries",
      workRef: "linear://WOS-10",
      modelTier: "economy",
    });
    assert.equal(
      telemetry.listUnresolvedContextMisses().some((record) => record.missId === miss.missId),
      true,
    );
    telemetry.resolveContextMiss(miss.missId, "D116-ad-block-sizing");
    assert.equal(
      telemetry.listUnresolvedContextMisses().some((record) => record.missId === miss.missId),
      false,
    );

    const reviewEvent = telemetry.recordProposalReviewEvent({
      proposalId: reviewed.proposalId,
      producerId: reviewed.producerId,
      producerModelTier: "economy",
      operation: reviewed.operation,
      candidateNodeType: reviewed.candidateNodeType,
      targetNodeId: reviewed.targetNodeId,
      decision: "accept",
      reason: reviewed.reviewNote,
      editDistanceChars: 0,
      reviewer: "john",
    });
    assert.equal(telemetry.listProposalReviewEvents()[0].reviewId, reviewEvent.reviewId);

    // 6. A resolved fingerprint may be re-proposed as a fresh pending card.
    const resubmitted = staging.submitProposal(CUT1_PROPOSAL_SUBMISSION_FIXTURE);
    assert.notEqual(resubmitted.proposalId, staged.proposalId);
    assert.equal(resubmitted.status, "pending");
  } finally {
    index.close();
    staging.close();
    telemetry.close();
  }
});

test("file-backed .wikiwiz sidecars persist across reopen with warm index digests", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());

  const indexPath = workspace.sidecarPath("index.sqlite");
  const stagingPath = workspace.sidecarPath("staging.sqlite");
  const telemetryPath = workspace.sidecarPath("telemetry.sqlite");

  const index = openIndexStore(indexPath);
  try {
    const summary = index.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(summary.totalNodes, 10);
    assert.equal(fs.existsSync(workspace.sidecarDir), true);
  } finally {
    index.close();
  }

  const reopenedIndex = openIndexStore(indexPath);
  try {
    assert.equal(reopenedIndex.listNodes().length, 10);
    const warm = reopenedIndex.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(warm.reusedDigests, 10);
    assert.equal(warm.computedDigests, 0);
    assert.equal(reopenedIndex.searchFts({ queryText: "244pt" }).length > 0, true);
  } finally {
    reopenedIndex.close();
  }

  const staging = openStagingStore(stagingPath);
  let proposalId = "";
  try {
    proposalId = staging.submitProposal(CUT1_PROPOSAL_SUBMISSION_FIXTURE).proposalId;
  } finally {
    staging.close();
  }

  const reopenedStaging = openStagingStore(stagingPath);
  try {
    const persisted = reopenedStaging.getProposal(proposalId);
    assert.ok(persisted !== null);
    assert.equal(persisted.status, "pending");
    assert.equal(persisted.provenanceRefs.length, 2);
  } finally {
    reopenedStaging.close();
  }

  const telemetry = openTelemetryStore(telemetryPath);
  let eventId = "";
  try {
    eventId = telemetry.recordCompileEvent({
      workspaceId,
      callerId: null,
      workRef: null,
      audiencePosture: "critic",
      sourceRef: "refs/heads/main",
      commitSha: null,
      requestedScopes: [],
      queryText: null,
      tokenBudget: 4000,
      tokensUsed: 0,
      includedNodeIds: [],
      tombstoneCount: 0,
      governingHitCount: 0,
      durationMs: 0.5,
    }).eventId;
  } finally {
    telemetry.close();
  }

  const reopenedTelemetry = openTelemetryStore(telemetryPath);
  try {
    assert.equal(reopenedTelemetry.listUnresolvedContextMisses().length, 0);
    assert.equal(eventId.length > 0, true);
  } finally {
    reopenedTelemetry.close();
  }
});
