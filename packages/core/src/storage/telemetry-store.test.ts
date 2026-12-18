/**
 * Offline unit tests for `.wikiwiz/telemetry.sqlite` receipts (`WOS-10`).
 *
 * Covers `wiki/specs/spec-sqlite-ddl-v1.md` §4 invariants for `compile_events`,
 * `context_misses`, and `proposal_review_events` across `:memory:` and temporary
 * `.wikiwiz/telemetry.sqlite` files.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { CUT1_FIXTURE_COMMIT_SHA, CUT1_FIXTURE_MANIFEST } from "../contracts/fixtures.js";
import {
  formatSessionGuardrailCoverageMetaKey,
  formatSessionWatermarkMetaKey,
  serializeSessionGuardrailCoverage,
  serializeSessionWatermarkCursor,
  SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX,
  SESSION_WATERMARK_META_KEY_PREFIX,
} from "../contracts/metabolism.js";
import type { ScopeSelector } from "../contracts/ontology.js";
import type {
  CompileTelemetryEvent,
  ProposalReviewTelemetryEvent,
} from "../contracts/proposals.js";
import { openTelemetrySidecar } from "./sidecar.js";
import {
  createTelemetryStore,
  openTelemetryStore,
  openTelemetryStoreInMemory,
} from "./telemetry-store.js";
import type { TelemetryStore } from "./telemetry-store.js";
import { createTempWorkspace } from "./test-support.js";

const workspaceId = CUT1_FIXTURE_MANIFEST.workspace.id;

const requestedScopes: readonly ScopeSelector[] = [
  "path:App/AdBanner.swift",
  "domain:monetization",
];

type CompileInput = Parameters<TelemetryStore["recordCompileEvent"]>[0];
type ReviewInput = Parameters<TelemetryStore["recordProposalReviewEvent"]>[0];

function compileInput(overrides: Partial<CompileInput> = {}): CompileInput {
  return {
    workspaceId,
    callerId: "dsh-session:wos-10-telemetry",
    workRef: "linear://WOS-10",
    audiencePosture: "builder",
    sourceRef: "refs/heads/main",
    commitSha: CUT1_FIXTURE_COMMIT_SHA,
    requestedScopes,
    queryText: "ad banner snapshot layout",
    tokenBudget: 6000,
    tokensUsed: 1234,
    includedNodeIds: ["D116-ad-block-sizing", "spec-ad-rendering"],
    tombstoneCount: 1,
    governingHitCount: 2,
    durationMs: 12.5,
    ...overrides,
  };
}

function reviewInput(overrides: Partial<ReviewInput> = {}): ReviewInput {
  return {
    proposalId: "proposal-wos-10",
    producerId: "daily-harvester",
    producerModelTier: "economy",
    operation: "create-node",
    candidateNodeType: "note",
    targetNodeId: "note-banner-animation",
    decision: "accept",
    reason: null,
    editDistanceChars: 0,
    reviewer: "john",
    ...overrides,
  };
}

function readRow(
  store: TelemetryStore,
  sql: string,
  ...params: ReadonlyArray<string | number | null>
): Record<string, unknown> {
  const row = store.database.prepare(sql).get(...params) as Record<string, unknown> | undefined;
  assert.ok(row !== undefined, "expected a persisted telemetry row");
  return row;
}

function uuidPattern(): RegExp {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
}

/* -------------------------------------------------------------------------------------------- */
/* compile_events                                                                                */
/* -------------------------------------------------------------------------------------------- */

test("recordCompileEvent round-trips every field including JSON scope/node arrays", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const event = store.recordCompileEvent({
      ...compileInput(),
      eventId: "evt-roundtrip-1",
      createdAt: "2026-11-27T05:00:00.000Z",
    });

    const expected: CompileTelemetryEvent = {
      ...compileInput(),
      eventId: "evt-roundtrip-1",
      createdAt: "2026-11-27T05:00:00.000Z",
    };
    assert.deepEqual(event, expected);
    assert.deepEqual(event.requestedScopes, requestedScopes);
    assert.deepEqual(event.includedNodeIds, ["D116-ad-block-sizing", "spec-ad-rendering"]);

    // The JSON arrays persist as JSON text (DQS=0-safe, `json_valid` constrained columns).
    const row = readRow(store, "SELECT * FROM compile_events WHERE event_id = ?", event.eventId);
    assert.equal(row.requested_scopes_json, JSON.stringify(requestedScopes));
    assert.equal(
      row.included_node_ids_json,
      JSON.stringify(["D116-ad-block-sizing", "spec-ad-rendering"]),
    );
    assert.equal(row.workspace_id, workspaceId);
    assert.equal(row.caller_id, "dsh-session:wos-10-telemetry");
    assert.equal(row.work_ref, "linear://WOS-10");
    assert.equal(row.audience_posture, "builder");
    assert.equal(row.source_ref, "refs/heads/main");
    assert.equal(row.commit_sha, CUT1_FIXTURE_COMMIT_SHA);
    assert.equal(row.query_text, "ad banner snapshot layout");
    assert.equal(row.token_budget, 6000);
    assert.equal(row.tokens_used, 1234);
    assert.equal(row.tombstone_count, 1);
    assert.equal(row.governing_hit_count, 2);
    assert.equal(row.duration_ms, 12.5);
    assert.equal(row.created_at, "2026-11-27T05:00:00.000Z");
  } finally {
    store.close();
  }
});

test("recordCompileEvent preserves NULL optional columns and empty JSON arrays", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const event = store.recordCompileEvent(
      compileInput({
        callerId: null,
        workRef: null,
        commitSha: null,
        queryText: null,
        requestedScopes: [],
        includedNodeIds: [],
        audiencePosture: "critic",
      }),
    );

    assert.equal(event.callerId, null);
    assert.equal(event.workRef, null);
    assert.equal(event.commitSha, null);
    assert.equal(event.queryText, null);
    assert.deepEqual(event.requestedScopes, []);
    assert.deepEqual(event.includedNodeIds, []);

    const row = readRow(store, "SELECT * FROM compile_events WHERE event_id = ?", event.eventId);
    assert.equal(row.caller_id, null);
    assert.equal(row.work_ref, null);
    assert.equal(row.commit_sha, null);
    assert.equal(row.query_text, null);
    assert.equal(row.requested_scopes_json, "[]");
    assert.equal(row.included_node_ids_json, "[]");
  } finally {
    store.close();
  }
});

test("recordCompileEvent defaults eventId/createdAt and honors explicit values", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const first = store.recordCompileEvent(compileInput());
    const second = store.recordCompileEvent(compileInput());

    assert.match(first.eventId, uuidPattern());
    assert.match(second.eventId, uuidPattern());
    assert.notEqual(first.eventId, second.eventId, "default ids must be unique across calls");
    assert.equal(Number.isNaN(Date.parse(first.createdAt)), false);
    assert.equal(Number.isNaN(Date.parse(second.createdAt)), false);

    const explicit = store.recordCompileEvent({
      ...compileInput(),
      eventId: "evt-explicit",
      createdAt: "2020-01-02T03:04:05.000Z",
    });
    assert.equal(explicit.eventId, "evt-explicit");
    assert.equal(explicit.createdAt, "2020-01-02T03:04:05.000Z");
    assert.equal(
      store.database.prepare("SELECT count(*) AS count FROM compile_events").get()?.count,
      3,
    );
  } finally {
    store.close();
  }
});

test("compile events are persisted newest-first by created_at", () => {
  const store = openTelemetryStoreInMemory();
  try {
    store.recordCompileEvent({
      ...compileInput(),
      eventId: "evt-older",
      createdAt: "2026-11-26T00:00:00.000Z",
    });
    store.recordCompileEvent({
      ...compileInput(),
      eventId: "evt-newer",
      createdAt: "2026-11-27T00:00:00.000Z",
    });

    const rows = store.database
      .prepare("SELECT event_id FROM compile_events ORDER BY created_at DESC, event_id ASC")
      .all() as unknown as ReadonlyArray<{ readonly event_id: string }>;
    assert.deepEqual(
      rows.map((row) => row.event_id),
      ["evt-newer", "evt-older"],
    );
  } finally {
    store.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* context_misses                                                                                */
/* -------------------------------------------------------------------------------------------- */

test("recordContextMiss round-trips full and minimal inputs (absent optionals become NULL)", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const compileEvent = store.recordCompileEvent({ ...compileInput(), eventId: "evt-miss-link" });
    const fullInput = {
      workspaceId,
      reason: "needs-frontier-escalation" as const,
      requestedScopes: ["domain:monetization", "path:App/AdBanner.swift"],
      compileEventId: compileEvent.eventId,
      queryText: "who governs banner animation?",
      workRef: "linear://WOS-10",
      modelTier: "economy" as const,
      escalationSummary: "No governing node for banner animation timing.",
    };
    const full = store.recordContextMiss(fullInput);

    assert.match(full.missId, uuidPattern());
    assert.equal(full.resolvedByNodeId, null);
    assert.equal(Number.isNaN(Date.parse(full.createdAt)), false);
    assert.deepEqual(full, {
      ...fullInput,
      missId: full.missId,
      createdAt: full.createdAt,
      resolvedByNodeId: null,
    });

    const minimal = store.recordContextMiss({
      workspaceId,
      reason: "zero-governing-nodes",
      requestedScopes: [],
    });
    assert.equal(minimal.compileEventId, undefined);
    assert.equal(minimal.queryText, undefined);
    assert.equal(minimal.workRef, undefined);
    assert.equal(minimal.modelTier, undefined);
    assert.equal(minimal.escalationSummary, undefined);
    assert.equal(minimal.resolvedByNodeId, null);
    assert.deepEqual(minimal.requestedScopes, []);

    const row = readRow(store, "SELECT * FROM context_misses WHERE miss_id = ?", minimal.missId);
    assert.equal(row.compile_event_id, null);
    assert.equal(row.query_text, null);
    assert.equal(row.work_ref, null);
    assert.equal(row.model_tier, null);
    assert.equal(row.escalation_summary, null);
    assert.equal(row.resolved_by_node_id, null);
    assert.equal(row.requested_scopes_json, "[]");
  } finally {
    store.close();
  }
});

test("listUnresolvedContextMisses excludes resolved misses and orders created_at DESC", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const oldest = store.recordContextMiss({
      workspaceId,
      reason: "zero-governing-nodes",
      requestedScopes: ["path:App/AdBanner.swift"],
    });
    const middle = store.recordContextMiss({
      workspaceId,
      reason: "unmatched-scope-selector",
      requestedScopes: ["path:Services/Billing/StripeWebhook.ts"],
    });
    const newest = store.recordContextMiss({
      workspaceId,
      reason: "needs-frontier-escalation",
      requestedScopes: ["domain:monetization"],
    });

    // `recordContextMiss` always stamps "now"; backdate deterministically through the exposed
    // connection so the ordering contract is exercised instead of clock resolution.
    const backdate = store.database.prepare(
      "UPDATE context_misses SET created_at = ? WHERE miss_id = ?",
    );
    backdate.run("2026-11-25T00:00:00.000Z", oldest.missId);
    backdate.run("2026-11-26T00:00:00.000Z", middle.missId);
    backdate.run("2026-11-27T00:00:00.000Z", newest.missId);

    assert.deepEqual(
      store.listUnresolvedContextMisses().map((miss) => miss.missId),
      [newest.missId, middle.missId, oldest.missId],
    );

    store.resolveContextMiss(middle.missId, "D116-ad-block-sizing");
    assert.deepEqual(
      store.listUnresolvedContextMisses().map((miss) => miss.missId),
      [newest.missId, oldest.missId],
    );

    const resolvedRow = readRow(
      store,
      "SELECT resolved_by_node_id FROM context_misses WHERE miss_id = ?",
      middle.missId,
    );
    assert.equal(resolvedRow.resolved_by_node_id, "D116-ad-block-sizing");

    // Resolving an already-resolved miss is idempotent (the row still exists to update).
    store.resolveContextMiss(middle.missId, "D116-ad-block-sizing");
    assert.equal(
      store.listUnresolvedContextMisses().some((miss) => miss.missId === middle.missId),
      false,
    );
  } finally {
    store.close();
  }
});

test("resolveContextMiss throws a clear Error for an unknown miss id", () => {
  const store = openTelemetryStoreInMemory();
  try {
    assert.throws(
      () => store.resolveContextMiss("miss-does-not-exist", "D116-ad-block-sizing"),
      /cannot resolve unknown context miss 'miss-does-not-exist'/u,
    );
  } finally {
    store.close();
  }
});

test("listUnresolvedContextMisses defaults to 50 and clamps caller limits", () => {
  const store = openTelemetryStoreInMemory();
  try {
    for (let index = 0; index < 55; index += 1) {
      store.recordContextMiss({
        workspaceId,
        reason: "zero-governing-nodes",
        requestedScopes: [`path:App/AdBanner-${index}.swift`],
      });
    }

    assert.equal(store.listUnresolvedContextMisses().length, 50, "default limit is 50");
    assert.equal(store.listUnresolvedContextMisses(0).length, 1, "0 clamps up to 1");
    assert.equal(store.listUnresolvedContextMisses(-9).length, 1, "negatives clamp up to 1");
    assert.equal(store.listUnresolvedContextMisses(7).length, 7);
    assert.equal(
      store.listUnresolvedContextMisses(10_000).length,
      55,
      "large limits are capped but still return every stored row",
    );
  } finally {
    store.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* proposal_review_events                                                                        */
/* -------------------------------------------------------------------------------------------- */

test("recordProposalReviewEvent round-trips accept / edit-and-ratify / reject decisions", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const accept = store.recordProposalReviewEvent({
      ...reviewInput(),
      reviewId: "review-accept",
      createdAt: "2026-11-27T05:00:00.000Z",
    });
    const acceptExpected: ProposalReviewTelemetryEvent = {
      ...reviewInput(),
      reason: null,
      editDistanceChars: 0,
      reviewId: "review-accept",
      createdAt: "2026-11-27T05:00:00.000Z",
    };
    assert.deepEqual(accept, acceptExpected);

    const edit = store.recordProposalReviewEvent({
      ...reviewInput({
        decision: "edit-and-ratify",
        reason: "Tightened wording to match CUT1 tone.",
        editDistanceChars: 37,
      }),
      reviewId: "review-edit",
      createdAt: "2026-11-27T05:01:00.000Z",
    });
    assert.equal(edit.decision, "edit-and-ratify");
    assert.equal(edit.reason, "Tightened wording to match CUT1 tone.");
    assert.equal(edit.editDistanceChars, 37);

    const reject = store.recordProposalReviewEvent({
      ...reviewInput({
        decision: "reject",
        reason: "Duplicate of D116-ad-block-sizing.",
        producerModelTier: "human",
      }),
      reviewId: "review-reject",
      createdAt: "2026-11-27T05:02:00.000Z",
    });
    assert.equal(reject.decision, "reject");
    assert.equal(reject.reason, "Duplicate of D116-ad-block-sizing.");
    assert.equal(reject.producerModelTier, "human");
    assert.equal(reject.editDistanceChars, 0);

    const refinedReject = store.updateLatestRejectionReason?.({
      proposalId: reject.proposalId,
      reason: "Contradicts D005 calm reading column.",
      reviewer: "wikiweb-human",
    });
    assert.equal(refinedReject?.reviewId, "review-reject");
    assert.equal(refinedReject?.reason, "Contradicts D005 calm reading column.");
    assert.equal(refinedReject?.reviewer, "wikiweb-human");
    assert.equal(store.listProposalReviewEvents().length, 3);

    const acceptRow = readRow(
      store,
      "SELECT * FROM proposal_review_events WHERE review_id = ?",
      "review-accept",
    );
    assert.equal(acceptRow.reason, null);
    assert.equal(acceptRow.edit_distance_chars, 0);
    assert.equal(acceptRow.decision, "accept");

    const editRow = readRow(
      store,
      "SELECT * FROM proposal_review_events WHERE review_id = ?",
      "review-edit",
    );
    assert.equal(editRow.edit_distance_chars, 37);
    assert.equal(editRow.proposal_id, "proposal-wos-10");
    assert.equal(editRow.producer_id, "daily-harvester");
    assert.equal(editRow.producer_model_tier, "economy");
    assert.equal(editRow.operation, "create-node");
    assert.equal(editRow.candidate_node_type, "note");
    assert.equal(editRow.target_node_id, "note-banner-animation");
    assert.equal(editRow.reviewer, "john");
  } finally {
    store.close();
  }
});

test("listProposalReviewEvents orders created_at DESC then review_id ASC and clamps limits", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const events = [
      { reviewId: "review-old", createdAt: "2026-11-25T00:00:00.000Z" },
      { reviewId: "review-tie-b", createdAt: "2026-11-26T00:00:00.000Z" },
      { reviewId: "review-tie-a", createdAt: "2026-11-26T00:00:00.000Z" },
      { reviewId: "review-new", createdAt: "2026-11-27T00:00:00.000Z" },
    ] as const;
    for (const event of events) {
      store.recordProposalReviewEvent({
        ...reviewInput(),
        reviewId: event.reviewId,
        createdAt: event.createdAt,
      });
    }

    assert.deepEqual(
      store.listProposalReviewEvents().map((event) => event.reviewId),
      ["review-new", "review-tie-a", "review-tie-b", "review-old"],
    );
    assert.deepEqual(
      store.listProposalReviewEvents(2).map((event) => event.reviewId),
      ["review-new", "review-tie-a"],
    );
    assert.equal(store.listProposalReviewEvents(0).length, 1, "0 clamps up to 1");
    assert.equal(store.listProposalReviewEvents(-4).length, 1, "negatives clamp up to 1");
    assert.equal(store.listProposalReviewEvents(10_000).length, 4);
  } finally {
    store.close();
  }
});

test("record* defaults produce non-empty unique identifiers across calls", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const compileIds = [
      store.recordCompileEvent(compileInput()).eventId,
      store.recordCompileEvent(compileInput()).eventId,
    ];
    const missIds = [
      store.recordContextMiss({ workspaceId, reason: "zero-governing-nodes", requestedScopes: [] })
        .missId,
      store.recordContextMiss({ workspaceId, reason: "zero-governing-nodes", requestedScopes: [] })
        .missId,
    ];
    const reviewIds = [
      store.recordProposalReviewEvent(reviewInput()).reviewId,
      store.recordProposalReviewEvent(reviewInput()).reviewId,
    ];

    for (const id of [...compileIds, ...missIds, ...reviewIds]) {
      assert.match(id, uuidPattern());
    }
    for (const ids of [compileIds, missIds, reviewIds]) {
      assert.notEqual(ids[0], ids[1]);
    }
  } finally {
    store.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Lifecycle + persistence                                                                       */
/* -------------------------------------------------------------------------------------------- */

test("close() is idempotent for in-memory and file-backed stores", (t) => {
  const workspace = createTempWorkspace("wikiwiz-telemetry-close-");
  t.after(() => workspace.cleanup());

  const memory = openTelemetryStoreInMemory();
  memory.close();
  assert.doesNotThrow(() => memory.close());
  assert.throws(() => memory.recordCompileEvent(compileInput()), "closed store must not write");

  const fileStore = openTelemetryStore(workspace.sidecarPath("telemetry.sqlite"));
  fileStore.recordCompileEvent(compileInput());
  fileStore.close();
  assert.doesNotThrow(() => fileStore.close());
});

test("createTelemetryStore wraps an injected bootstrapped connection and owns close()", () => {
  const sidecar = openTelemetrySidecar(":memory:");
  const store = createTelemetryStore(sidecar.database);
  try {
    const event = store.recordCompileEvent({ ...compileInput(), eventId: "evt-injected" });
    assert.equal(event.eventId, "evt-injected");
    assert.deepEqual(store.listUnresolvedContextMisses(), []);
  } finally {
    store.close();
    assert.doesNotThrow(() => store.close());
  }

  assert.throws(() => sidecar.database.prepare("SELECT 1").get(), "close() releases the connection");
});

test("file-backed .wikiwiz/telemetry.sqlite persists compile/miss/review receipts across reopen", (t) => {
  const workspace = createTempWorkspace("wikiwiz-telemetry-");
  t.after(() => workspace.cleanup());

  const telemetryPath = workspace.sidecarPath("telemetry.sqlite");
  assert.equal(fs.existsSync(workspace.sidecarDir), false);

  let eventId = "";
  let missId = "";
  let reviewId = "";

  const store = openTelemetryStore(telemetryPath);
  try {
    assert.equal(fs.statSync(workspace.sidecarDir).isDirectory(), true);
    eventId = store.recordCompileEvent({
      ...compileInput(),
      eventId: "evt-persisted",
      createdAt: "2026-11-27T05:00:00.000Z",
    }).eventId;
    missId = store.recordContextMiss({
      workspaceId,
      reason: "unmatched-scope-selector",
      requestedScopes: ["path:Services/Billing/StripeWebhook.ts"],
      queryText: "stripe webhook retries",
      modelTier: "economy",
    }).missId;
    reviewId = store.recordProposalReviewEvent({
      ...reviewInput(),
      reviewId: "review-persisted",
      createdAt: "2026-11-27T05:01:00.000Z",
    }).reviewId;
  } finally {
    store.close();
  }
  assert.equal(fs.existsSync(telemetryPath), true);

  const reopened = openTelemetryStore(telemetryPath);
  try {
    const unresolved = reopened.listUnresolvedContextMisses();
    assert.equal(unresolved.length, 1);
    assert.equal(unresolved[0]?.missId, missId);
    assert.deepEqual(unresolved[0]?.requestedScopes, [
      "path:Services/Billing/StripeWebhook.ts",
    ]);
    assert.equal(unresolved[0]?.queryText, "stripe webhook retries");
    assert.equal(unresolved[0]?.modelTier, "economy");
    assert.equal(unresolved[0]?.resolvedByNodeId, null);

    const reviews = reopened.listProposalReviewEvents();
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0]?.reviewId, reviewId);
    assert.equal(reviews[0]?.decision, "accept");

    const compileRow = readRow(
      reopened,
      "SELECT * FROM compile_events WHERE event_id = ?",
      eventId,
    );
    assert.equal(compileRow.workspace_id, workspaceId);
    assert.equal(compileRow.created_at, "2026-11-27T05:00:00.000Z");
    assert.equal(compileRow.requested_scopes_json, JSON.stringify(requestedScopes));

    // A miss resolved before reopen must stay resolved.
    reopened.resolveContextMiss(missId, "D116-ad-block-sizing");
  } finally {
    reopened.close();
  }

  const reopenedAgain = openTelemetryStore(telemetryPath);
  try {
    assert.deepEqual(reopenedAgain.listUnresolvedContextMisses(), []);
    assert.equal(reopenedAgain.listProposalReviewEvents().length, 1);
    const resolvedRow = readRow(
      reopenedAgain,
      "SELECT resolved_by_node_id FROM context_misses WHERE miss_id = ?",
      missId,
    );
    assert.equal(resolvedRow.resolved_by_node_id, "D116-ad-block-sizing");
  } finally {
    reopenedAgain.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Cut 3: metabolism_watermarks, metabolism_runs, and listProposalReviewEventsSince              */
/* -------------------------------------------------------------------------------------------- */

test("metabolism watermarks, runs, and review-window queries round-trip and persist across reopen", (t) => {
  const workspace = createTempWorkspace("wikiwiz-telemetry-cut3-");
  t.after(() => workspace.cleanup());

  const telemetryPath = workspace.sidecarPath("telemetry.sqlite");
  const store = openTelemetryStore(telemetryPath);
  try {
    assert.equal(store.getMetabolismWatermark(workspaceId, "daily-harvester"), null);

    store.recordProposalReviewEvent({
      ...reviewInput({ decision: "accept" }),
      reviewId: "rev-before",
      createdAt: "2026-11-26T12:00:00.000Z",
    });
    store.recordProposalReviewEvent({
      ...reviewInput({
        decision: "reject",
        reason: "Too granular; merge duplicate git stderr notes.",
      }),
      reviewId: "rev-after-1",
      createdAt: "2026-11-27T08:00:00.000Z",
    });
    store.recordProposalReviewEvent({
      ...reviewInput({
        decision: "edit-and-ratify",
        editDistanceChars: 148,
      }),
      reviewId: "rev-after-2",
      createdAt: "2026-11-27T09:00:00.000Z",
    });

    const windowReviews = store.listProposalReviewEventsSince("2026-11-27T00:00:00.000Z");
    assert.deepEqual(
      windowReviews.map((r) => r.reviewId),
      ["rev-after-2", "rev-after-1"],
    );

    const startedRun = store.recordMetabolismRun({
      runId: "run-daily-1",
      workspaceId,
      cadence: "daily-harvester",
      modelTier: "economy",
      status: "running",
      windowSince: "2026-11-26T16:00:00.000Z",
      windowUntil: "2026-11-27T16:00:00.000Z",
      startedAt: "2026-11-27T16:00:01.000Z",
    });
    assert.equal(startedRun.status, "running");
    assert.equal(startedRun.completedAt, null);

    const completedRun = store.recordMetabolismRun({
      runId: "run-daily-1",
      workspaceId,
      cadence: "daily-harvester",
      modelTier: "economy",
      status: "succeeded",
      windowSince: "2026-11-26T16:00:00.000Z",
      windowUntil: "2026-11-27T16:00:00.000Z",
      sourceCommitSha: CUT1_FIXTURE_COMMIT_SHA,
      sessionsScanned: 12,
      commitsScanned: 5,
      receiptsScanned: 4,
      proposalsSubmitted: 3,
      proposalsCoalesced: 1,
      findingsQuarantined: 0,
      summaryJson: { topTypes: ["landmine", "playbook"] },
      startedAt: "2026-11-27T16:00:01.000Z",
      completedAt: "2026-11-27T16:00:09.000Z",
    });
    assert.equal(completedRun.status, "succeeded");
    assert.equal(completedRun.proposalsSubmitted, 3);
    assert.deepEqual(completedRun.summaryJson, { topTypes: ["landmine", "playbook"] });

    const watermark = store.upsertMetabolismWatermark({
      workspaceId,
      cadence: "daily-harvester",
      lastWindowUntil: "2026-11-27T16:00:00.000Z",
      lastCommitSha: CUT1_FIXTURE_COMMIT_SHA,
      lastSessionMtimeMs: 1795792283027,
      lastRunId: completedRun.runId,
      updatedAt: "2026-11-27T16:00:09.000Z",
    });
    assert.equal(watermark.lastRunId, "run-daily-1");
    assert.equal(watermark.lastSessionMtimeMs, 1795792283027);

    // Upsert advances watermark in place without duplicating rows
    const advanced = store.upsertMetabolismWatermark({
      workspaceId,
      cadence: "daily-harvester",
      lastWindowUntil: "2026-11-28T16:00:00.000Z",
      lastCommitSha: "cd747c1f5a6d0000000000000000000000000000",
      lastSessionMtimeMs: 1795878683027,
      lastRunId: "run-daily-2",
      updatedAt: "2026-11-28T16:00:04.000Z",
    });
    assert.equal(advanced.lastRunId, "run-daily-2");
  } finally {
    store.close();
  }

  const reopened = openTelemetryStore(telemetryPath);
  try {
    const persistedWatermark = reopened.getMetabolismWatermark(workspaceId, "daily-harvester");
    assert.ok(persistedWatermark);
    assert.equal(persistedWatermark.lastRunId, "run-daily-2");
    assert.equal(persistedWatermark.lastWindowUntil, "2026-11-28T16:00:00.000Z");

    const runs = reopened.listMetabolismRuns({ workspaceId, cadence: "daily-harvester" });
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.runId, "run-daily-1");
    assert.equal(runs[0]?.sessionsScanned, 12);
  } finally {
    reopened.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Per-session distillation watermarks (`D007`, `WOS-46`, `WOS-73`)                               */
/* -------------------------------------------------------------------------------------------- */

/** Counts the `telemetry_meta` rows backing one session watermark key. */
function watermarkRowCount(store: TelemetryStore, sessionId: string, ws = workspaceId): number {
  const row = store.database
    .prepare("SELECT COUNT(*) AS row_count FROM telemetry_meta WHERE key = ?")
    .get(formatSessionWatermarkMetaKey(ws, sessionId)) as
    | { readonly row_count?: unknown }
    | undefined;
  const count = row?.row_count;
  return typeof count === "number" ? count : Number.NaN;
}

/** Reads the raw `telemetry_meta.value` for one session watermark key. */
function rawWatermarkValue(store: TelemetryStore, sessionId: string, ws = workspaceId): unknown {
  const row = store.database
    .prepare("SELECT value FROM telemetry_meta WHERE key = ?")
    .get(formatSessionWatermarkMetaKey(ws, sessionId)) as { readonly value?: unknown } | undefined;
  return row?.value;
}

/** Inserts a raw `telemetry_meta` row, exactly like the Host's pre-accessor raw-SQL fallback. */
function insertRawMetaRow(store: TelemetryStore, key: string, value: string): void {
  store.database.prepare("INSERT INTO telemetry_meta (key, value) VALUES (?, ?)").run(key, value);
}

test("session watermarks: getSessionWatermark misses, hits, and validates identifiers", () => {
  const store = openTelemetryStoreInMemory();
  try {
    assert.equal(store.getSessionWatermark(workspaceId, "sess-a"), null);

    const written = store.upsertSessionWatermark({
      workspaceId,
      sessionId: "sess-a",
      sessionWatermarkSeq: 7,
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    assert.equal(written.workspaceId, workspaceId);
    assert.equal(written.sessionId, "sess-a");
    assert.equal(written.sessionWatermarkSeq, 7);
    assert.equal(written.lastDistilledSeq, 7);
    assert.equal(written.updatedAt, "2026-12-01T10:00:00.000Z");

    const readBack = store.getSessionWatermark(workspaceId, "sess-a");
    assert.ok(readBack);
    assert.equal(readBack.sessionWatermarkSeq, 7);
    assert.equal(readBack.lastDistilledSeq, 7);
    assert.equal(readBack.updatedAt, "2026-12-01T10:00:00.000Z");

    // Identifiers are trimmed before they reach the meta key.
    insertRawMetaRow(
      store,
      formatSessionWatermarkMetaKey(workspaceId, "sess-trim"),
      serializeSessionWatermarkCursor({
        workspaceId,
        sessionId: "sess-trim",
        sessionWatermarkSeq: 2,
        updatedAt: "2026-12-01T11:00:00.000Z",
      }),
    );
    assert.equal(store.getSessionWatermark(` ${workspaceId} `, " sess-trim ")?.sessionWatermarkSeq, 2);

    assert.throws(
      () => store.getSessionWatermark("", "sess-a"),
      /non-empty workspaceId/,
    );
    assert.throws(
      () => store.getSessionWatermark(workspaceId, "   "),
      /non-empty sessionId/,
    );
    assert.throws(() => store.listSessionWatermarks(""), /non-empty workspaceId/);
    assert.throws(
      () =>
        store.upsertSessionWatermark({
          workspaceId: "",
          sessionId: "sess-a",
          sessionWatermarkSeq: 0,
        }),
      /non-empty workspaceId/,
    );
    assert.throws(
      () =>
        store.upsertSessionWatermark({
          workspaceId,
          sessionId: "sess-a",
          sessionWatermarkSeq: -1,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        store.upsertSessionWatermark({
          workspaceId,
          sessionId: "sess-a",
          sessionWatermarkSeq: Number.NaN,
        }),
      RangeError,
    );
  } finally {
    store.close();
  }
});

test("session watermarks persist idempotently and advance across store re-open", () => {
  const workspace = createTempWorkspace("wikiwiz-telemetry-watermark-");
  const telemetryPath = workspace.sidecarPath("telemetry.sqlite");

  try {
    const store = openTelemetryStore(telemetryPath);
    try {
      const inserted = store.upsertSessionWatermark({
        workspaceId,
        sessionId: "sess-persist",
        sessionWatermarkSeq: 4,
        updatedAt: "2026-12-02T09:00:00.000Z",
      });
      assert.equal(inserted.sessionWatermarkSeq, 4);

      // Re-writing the same cursor is idempotent: one row, same seq, same timestamp.
      const repeated = store.upsertSessionWatermark({
        workspaceId,
        sessionId: "sess-persist",
        sessionWatermarkSeq: 4,
        updatedAt: "2026-12-02T09:00:00.000Z",
      });
      assert.equal(repeated.sessionWatermarkSeq, 4);
      assert.equal(repeated.updatedAt, "2026-12-02T09:00:00.000Z");
      assert.equal(watermarkRowCount(store, "sess-persist"), 1);
    } finally {
      store.close();
    }

    const reopened = openTelemetryStore(telemetryPath);
    try {
      assert.equal(
        reopened.getSessionWatermark(workspaceId, "sess-persist")?.sessionWatermarkSeq,
        4,
      );

      const advanced = reopened.upsertSessionWatermark({
        workspaceId,
        sessionId: "sess-persist",
        sessionWatermarkSeq: 9,
        updatedAt: "2026-12-02T10:00:00.000Z",
      });
      assert.equal(advanced.sessionWatermarkSeq, 9);
      assert.equal(advanced.lastDistilledSeq, 9);
      assert.equal(watermarkRowCount(reopened, "sess-persist"), 1);
    } finally {
      reopened.close();
    }

    const reopenedAgain = openTelemetryStore(telemetryPath);
    try {
      const persisted = reopenedAgain.getSessionWatermark(workspaceId, "sess-persist");
      assert.equal(persisted?.sessionWatermarkSeq, 9);
      assert.equal(persisted?.lastDistilledSeq, 9);
      assert.equal(persisted?.updatedAt, "2026-12-02T10:00:00.000Z");
    } finally {
      reopenedAgain.close();
    }
  } finally {
    workspace.cleanup();
  }
});

test("session watermarks: listSessionWatermarks scopes by workspace and orders by session id", () => {
  const store = openTelemetryStoreInMemory();
  // A workspace id whose prefix collides with `workspaceId`'s own key range.
  const nestedWorkspaceId = `${workspaceId}:nested`;
  try {
    for (const sessionId of ["sess-c", "sess-a", "sess-b"]) {
      store.upsertSessionWatermark({ workspaceId, sessionId, sessionWatermarkSeq: 3 });
    }
    store.upsertSessionWatermark({
      workspaceId: nestedWorkspaceId,
      sessionId: "sess-c",
      sessionWatermarkSeq: 11,
    });
    store.upsertSessionWatermark({
      workspaceId: "elsewhere",
      sessionId: "sess-a",
      sessionWatermarkSeq: 5,
    });

    const listed = store.listSessionWatermarks(workspaceId);
    assert.deepEqual(
      listed.map((cursor) => cursor.sessionId),
      ["sess-a", "sess-b", "sess-c"],
    );
    assert.deepEqual(
      listed.map((cursor) => cursor.sessionWatermarkSeq),
      [3, 3, 3],
    );
    assert.ok(listed.every((cursor) => cursor.workspaceId === workspaceId));

    // The `wikiwiz:nested` rows live in a key range starting with `session_watermark:wikiwiz:` and
    // must still never leak into the parent workspace listing.
    const nested = store.listSessionWatermarks(nestedWorkspaceId);
    assert.deepEqual(
      nested.map((cursor) => cursor.sessionId),
      ["sess-c"],
    );
    assert.equal(nested[0]?.sessionWatermarkSeq, 11);

    // A row stored under this workspace's key but naming another workspace is foreign.
    insertRawMetaRow(
      store,
      formatSessionWatermarkMetaKey(workspaceId, "sess-foreign"),
      JSON.stringify({
        workspaceId: nestedWorkspaceId,
        sessionId: "sess-foreign",
        sessionWatermarkSeq: 2,
        lastDistilledSeq: 2,
        updatedAt: "2026-12-03T00:00:00.000Z",
      }),
    );
    assert.deepEqual(
      store.listSessionWatermarks(workspaceId).map((cursor) => cursor.sessionId),
      ["sess-a", "sess-b", "sess-c"],
    );
    assert.equal(store.getSessionWatermark(workspaceId, "sess-foreign"), null);
  } finally {
    store.close();
  }
});

test("session watermarks stay row-compatible with the Host raw-SQL fallback", () => {
  const store = openTelemetryStoreInMemory();
  const metaKey = formatSessionWatermarkMetaKey(workspaceId, "sess-fallback");
  try {
    // 1. A row the Host's raw-SQL fallback would have written is readable through the store.
    insertRawMetaRow(
      store,
      metaKey,
      serializeSessionWatermarkCursor({
        workspaceId,
        sessionId: "sess-fallback",
        sessionWatermarkSeq: 12,
        updatedAt: "2026-12-04T08:00:00.000Z",
      }),
    );

    const viaStore = store.getSessionWatermark(workspaceId, "sess-fallback");
    assert.ok(viaStore);
    assert.equal(viaStore.sessionWatermarkSeq, 12);
    assert.equal(viaStore.lastDistilledSeq, 12);
    assert.equal(viaStore.updatedAt, "2026-12-04T08:00:00.000Z");
    assert.deepEqual(
      store.listSessionWatermarks(workspaceId).map((cursor) => cursor.sessionId),
      ["sess-fallback"],
    );

    // 2. What the store writes is byte-identical to what the fallback parses.
    store.upsertSessionWatermark({
      workspaceId,
      sessionId: "sess-fallback",
      sessionWatermarkSeq: 13,
      updatedAt: "2026-12-04T09:00:00.000Z",
    });
    assert.deepEqual(JSON.parse(String(rawWatermarkValue(store, "sess-fallback"))), {
      workspaceId,
      sessionId: "sess-fallback",
      sessionWatermarkSeq: 13,
      lastDistilledSeq: 13,
      updatedAt: "2026-12-04T09:00:00.000Z",
    });

    // 3. Unrelated meta keys, malformed payloads, and legacy cursors never corrupt the listing.
    insertRawMetaRow(
      store,
      "wikiwiz_ai_settings",
      JSON.stringify({ autoCaptureFromChats: true }),
    );
    insertRawMetaRow(store, `${SESSION_WATERMARK_META_KEY_PREFIX}${workspaceId}:corrupt`, "{not-json");
    insertRawMetaRow(
      store,
      formatSessionWatermarkMetaKey(workspaceId, "sess-legacy"),
      JSON.stringify({
        workspaceId,
        sessionId: "sess-legacy",
        sessionWatermarkSeq: -1,
        lastDistilledSeq: -1,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    );

    const listed = store.listSessionWatermarks(workspaceId);
    assert.deepEqual(
      listed.map((cursor) => cursor.sessionId),
      ["sess-fallback", "sess-legacy"],
    );
    // Legacy `-1` ("nothing distilled yet") stays readable, but new writes must advance.
    assert.equal(store.getSessionWatermark(workspaceId, "sess-legacy")?.sessionWatermarkSeq, -1);
    assert.throws(
      () =>
        store.upsertSessionWatermark({
          workspaceId,
          sessionId: "sess-legacy",
          sessionWatermarkSeq: -1,
        }),
      RangeError,
    );
  } finally {
    store.close();
  }
});


/* -------------------------------------------------------------------------------------------- */
/* First-class `SessionGuardrailLedger` coverage (`D012`, `WOS-78` / `WOS-81`)                    */
/* -------------------------------------------------------------------------------------------- */

/** Counts the `telemetry_meta` rows backing one guardrail coverage key. */
function coverageRowCount(store: TelemetryStore, sessionId: string, ws = workspaceId): number {
  const row = store.database
    .prepare("SELECT COUNT(*) AS row_count FROM telemetry_meta WHERE key = ?")
    .get(formatSessionGuardrailCoverageMetaKey(ws, sessionId)) as
    | { readonly row_count?: unknown }
    | undefined;
  const count = row?.row_count;
  return typeof count === "number" ? count : Number.NaN;
}

/** Reads the raw `telemetry_meta.value` for one guardrail coverage key. */
function rawCoverageValue(
  store: TelemetryStore,
  sessionId: string,
  ws = workspaceId,
): unknown {
  const row = store.database
    .prepare("SELECT value FROM telemetry_meta WHERE key = ?")
    .get(formatSessionGuardrailCoverageMetaKey(ws, sessionId)) as
    | { readonly value?: unknown }
    | undefined;
  return row?.value;
}

test("session guardrail coverage: upsert round-trips, normalizes collections, and is idempotent", () => {
  const store = openTelemetryStoreInMemory();
  try {
    assert.equal(store.getSessionGuardrailCoverage(workspaceId, "sess-g"), null);
    assert.deepEqual(store.listSessionGuardrailCoverages(workspaceId), []);

    const input = {
      workspaceId,
      sessionId: "sess-g",
      coveredPaths: [
        " packages/core/src/storage/telemetry-store.ts",
        "packages/core/src/storage/index-store.ts",
        "packages/core/src/storage/telemetry-store.ts",
        "packages/core/src/storage/index-store.ts",
        "   ",
      ],
      coveredScopes: [
        "path:packages/core/**",
        "domain:storage-architecture",
        "path:packages/core/**",
      ],
      postEditClean: true,
      horizonRuleRead: true,
      inspectedNodeIds: [
        "spec-sqlite-ddl-v1",
        "D012-host-neutral-multi-workspace-boundaries-and-silo-registry",
        "spec-sqlite-ddl-v1",
      ],
      updatedAt: "2026-12-05T10:00:00.000Z",
    } as const;

    const written = store.upsertSessionGuardrailCoverage(input);
    assert.equal(written.workspaceId, workspaceId);
    assert.equal(written.sessionId, "sess-g");
    assert.deepEqual(written.coveredPaths, [
      "packages/core/src/storage/index-store.ts",
      "packages/core/src/storage/telemetry-store.ts",
    ]);
    assert.deepEqual(written.coveredScopes, [
      "domain:storage-architecture",
      "path:packages/core/**",
    ]);
    assert.deepEqual(written.inspectedNodeIds, [
      "D012-host-neutral-multi-workspace-boundaries-and-silo-registry",
      "spec-sqlite-ddl-v1",
    ]);
    assert.equal(written.postEditClean, true);
    assert.equal(written.horizonRuleRead, true);
    assert.equal(written.updatedAt, "2026-12-05T10:00:00.000Z");
    assert.equal(
      Object.hasOwn(written, "pendingEditPaths"),
      false,
      "an absent pending-edit list stays absent on the seven-key baseline row",
    );

    // One row, under the locked `guardrail_coverage:<ws>:<sid>` key, holding canonical JSON.
    const metaKey = formatSessionGuardrailCoverageMetaKey(workspaceId, "sess-g");
    assert.equal(metaKey, `${SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX}${workspaceId}:sess-g`);
    assert.equal(coverageRowCount(store, "sess-g"), 1);
    assert.deepEqual(JSON.parse(String(rawCoverageValue(store, "sess-g"))), written);

    const readBack = store.getSessionGuardrailCoverage(workspaceId, "sess-g");
    assert.deepEqual(readBack, written);
    assert.deepEqual(store.listSessionGuardrailCoverages(workspaceId), [written]);

    // Repeated identical calls converge byte-for-byte on the same single row.
    const repeated = store.upsertSessionGuardrailCoverage(input);
    assert.deepEqual(repeated, written);
    assert.equal(coverageRowCount(store, "sess-g"), 1);
    assert.deepEqual(JSON.parse(String(rawCoverageValue(store, "sess-g"))), written);

    // Identifiers are trimmed before they reach the meta key.
    store.upsertSessionGuardrailCoverage({
      workspaceId: ` ${workspaceId} `,
      sessionId: "  sess-trim  ",
      coveredPaths: ["packages/core/src/storage/a.ts"],
    });
    assert.deepEqual(
      store.getSessionGuardrailCoverage(workspaceId, "sess-trim")?.coveredPaths,
      ["packages/core/src/storage/a.ts"],
    );
    assert.equal(coverageRowCount(store, "sess-trim"), 1);

    // A bare upsert produces the documented defaults.
    const bare = store.upsertSessionGuardrailCoverage({ workspaceId, sessionId: "sess-bare" });
    assert.deepEqual(bare.coveredPaths, []);
    assert.deepEqual(bare.coveredScopes, []);
    assert.equal(bare.postEditClean, true);
    assert.equal(bare.horizonRuleRead, false);
    assert.ok(Number.isFinite(Date.parse(bare.updatedAt)));

    assert.throws(
      () => store.getSessionGuardrailCoverage("", "sess-g"),
      /non-empty workspaceId/,
    );
    assert.throws(
      () => store.getSessionGuardrailCoverage(workspaceId, "   "),
      /non-empty sessionId/,
    );
    assert.throws(() => store.listSessionGuardrailCoverages(""), /non-empty workspaceId/);
    assert.throws(
      () => store.upsertSessionGuardrailCoverage({ workspaceId: "", sessionId: "sess-g" }),
      /non-empty workspaceId/,
    );
    assert.throws(
      () => store.upsertSessionGuardrailCoverage({ workspaceId, sessionId: "  " }),
      /non-empty sessionId/,
    );
  } finally {
    store.close();
  }
});

test("session guardrail coverage: partial upserts accumulate coverage without clearing it", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const first = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-merge",
      coveredPaths: ["packages/core/src/storage/a.ts"],
    });
    assert.deepEqual(first.coveredPaths, ["packages/core/src/storage/a.ts"]);
    assert.deepEqual(first.coveredScopes, []);

    // A later call from another subprocess supplies only scopes: paths must survive.
    const withScope = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-merge",
      coveredScopes: ["path:packages/core/**"],
    });
    assert.deepEqual(withScope.coveredPaths, ["packages/core/src/storage/a.ts"]);
    assert.deepEqual(withScope.coveredScopes, ["path:packages/core/**"]);

    // Re-supplied paths are unioned (and re-normalized), never used to shrink the set.
    const accumulating = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-merge",
      coveredPaths: ["packages/core/src/storage/b.ts", "packages/core/src/storage/a.ts"],
      horizonRuleRead: true,
    });
    assert.deepEqual(accumulating.coveredPaths, [
      "packages/core/src/storage/a.ts",
      "packages/core/src/storage/b.ts",
    ]);
    assert.equal(accumulating.horizonRuleRead, true);

    const afterOmit = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-merge",
      coveredPaths: ["packages/core/src/storage/c.ts"],
    });
    assert.deepEqual(afterOmit.coveredPaths, [
      "packages/core/src/storage/a.ts",
      "packages/core/src/storage/b.ts",
      "packages/core/src/storage/c.ts",
    ]);
    assert.deepEqual(afterOmit.coveredScopes, ["path:packages/core/**"]);
    assert.equal(
      afterOmit.horizonRuleRead,
      true,
      "a bare upsert never revokes a Two-Horizon rule read",
    );

    const inspected = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-merge",
      inspectedNodeIds: ["D012-host-neutral-multi-workspace-boundaries-and-silo-registry"],
    });
    assert.deepEqual(inspected.coveredPaths, afterOmit.coveredPaths);
    const inspectedAgain = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-merge",
      inspectedNodeIds: ["spec-sqlite-ddl-v1"],
    });
    assert.deepEqual(inspectedAgain.inspectedNodeIds, [
      "D012-host-neutral-multi-workspace-boundaries-and-silo-registry",
      "spec-sqlite-ddl-v1",
    ]);
    assert.equal(coverageRowCount(store, "sess-merge"), 1);
  } finally {
    store.close();
  }
});

test("session guardrail coverage: pending edits gate postEditClean until cleared or forced", () => {
  const store = openTelemetryStoreInMemory();
  try {
    const pending = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-pending",
      pendingEditPaths: [
        "packages/core/src/storage/z.ts",
        "packages/core/src/storage/y.ts",
        "packages/core/src/storage/z.ts",
      ],
    });
    assert.deepEqual(pending.pendingEditPaths, [
      "packages/core/src/storage/y.ts",
      "packages/core/src/storage/z.ts",
    ]);
    assert.equal(pending.postEditClean, false);

    // `pendingEditPaths` is the one *shrinking* collection: an explicit list replaces the stored one
    // so a post-edit `wikiwiz_check` can clear the paths it just verified.
    const replaced = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-pending",
      pendingEditPaths: ["packages/core/src/storage/x.ts"],
    });
    assert.deepEqual(replaced.pendingEditPaths, ["packages/core/src/storage/x.ts"]);
    assert.equal(replaced.postEditClean, false);

    const cleared = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-pending",
      pendingEditPaths: [],
    });
    assert.deepEqual(cleared.pendingEditPaths, []);
    assert.equal(cleared.postEditClean, true);

    // Omitting the list preserves it, so a bare upsert can never silently unblock the Git gate.
    store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-pending",
      pendingEditPaths: ["packages/core/src/storage/w.ts"],
    });
    const preserved = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-pending",
      coveredPaths: ["packages/core/src/storage/v.ts"],
    });
    assert.deepEqual(preserved.pendingEditPaths, ["packages/core/src/storage/w.ts"]);
    assert.equal(preserved.postEditClean, false);

    // An explicit `postEditClean` always wins over the pending-edit derivation.
    const forced = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-forced",
      pendingEditPaths: ["packages/core/src/storage/q.ts"],
      postEditClean: true,
    });
    assert.deepEqual(forced.pendingEditPaths, ["packages/core/src/storage/q.ts"]);
    assert.equal(forced.postEditClean, true);

    // A fresh session still derives `postEditClean` from its own pending edits.
    const derived = store.upsertSessionGuardrailCoverage({
      workspaceId,
      sessionId: "sess-derived",
      pendingEditPaths: ["packages/core/src/storage/q.ts"],
    });
    assert.equal(derived.postEditClean, false);
  } finally {
    store.close();
  }
});

test("session guardrail coverage persists across reopen, scopes listings, and tolerates raw-SQL rows", () => {
  const workspace = createTempWorkspace("wikiwiz-telemetry-guardrail-");
  const telemetryPath = workspace.sidecarPath("telemetry.sqlite");
  const nestedWorkspaceId = `${workspaceId}:nested`;

  try {
    const store = openTelemetryStore(telemetryPath);
    try {
      for (const sessionId of ["sess-c", "sess-a", "sess-b"]) {
        store.upsertSessionGuardrailCoverage({
          workspaceId,
          sessionId,
          coveredPaths: [`packages/core/src/storage/${sessionId}.ts`],
          horizonRuleRead: true,
        });
      }
      store.upsertSessionGuardrailCoverage({
        workspaceId: nestedWorkspaceId,
        sessionId: "sess-c",
        coveredPaths: ["packages/core/src/storage/nested.ts"],
      });
      store.upsertSessionGuardrailCoverage({
        workspaceId: "elsewhere",
        sessionId: "sess-a",
        coveredPaths: ["packages/core/src/storage/elsewhere.ts"],
      });
    } finally {
      store.close();
    }

    const reopened = openTelemetryStore(telemetryPath);
    try {
      const listed = reopened.listSessionGuardrailCoverages(workspaceId);
      assert.deepEqual(
        listed.map((record) => record.sessionId),
        ["sess-a", "sess-b", "sess-c"],
      );
      assert.deepEqual(
        listed.map((record) => record.coveredPaths),
        [
          ["packages/core/src/storage/sess-a.ts"],
          ["packages/core/src/storage/sess-b.ts"],
          ["packages/core/src/storage/sess-c.ts"],
        ],
      );
      assert.equal(
        listed.every((record) => record.workspaceId === workspaceId && record.horizonRuleRead),
        true,
      );

      // A `wikiwiz:nested` workspace id keeps its own row out of the parent listing.
      assert.deepEqual(
        reopened.listSessionGuardrailCoverages(nestedWorkspaceId).map((record) => record.sessionId),
        ["sess-c"],
      );
      assert.deepEqual(
        reopened.listSessionGuardrailCoverages(nestedWorkspaceId)[0]?.coveredPaths,
        ["packages/core/src/storage/nested.ts"],
      );
      assert.deepEqual(
        reopened.listSessionGuardrailCoverages("elsewhere").map((record) => record.sessionId),
        ["sess-a"],
      );

      // A row the Host's raw-SQL hydration would have written is readable, then merged on top of.
      insertRawMetaRow(
        reopened,
        formatSessionGuardrailCoverageMetaKey(workspaceId, "sess-raw"),
        serializeSessionGuardrailCoverage({
          workspaceId,
          sessionId: "sess-raw",
          coveredPaths: ["packages/core/src/storage/raw.ts"],
          horizonRuleRead: true,
          updatedAt: "2026-12-05T12:00:00.000Z",
        }),
      );
      const hydrated = reopened.getSessionGuardrailCoverage(workspaceId, "sess-raw");
      assert.ok(hydrated);
      assert.deepEqual(hydrated.coveredPaths, ["packages/core/src/storage/raw.ts"]);
      assert.equal(hydrated.horizonRuleRead, true);
      assert.equal(hydrated.updatedAt, "2026-12-05T12:00:00.000Z");

      const merged = reopened.upsertSessionGuardrailCoverage({
        workspaceId,
        sessionId: "sess-raw",
        coveredPaths: ["packages/core/src/storage/after-restart.ts"],
      });
      assert.deepEqual(merged.coveredPaths, [
        "packages/core/src/storage/after-restart.ts",
        "packages/core/src/storage/raw.ts",
      ]);
      assert.equal(merged.horizonRuleRead, true);

      // Foreign payloads, malformed JSON, and unrelated meta keys never leak into the listing.
      insertRawMetaRow(
        reopened,
        formatSessionGuardrailCoverageMetaKey(workspaceId, "sess-foreign"),
        JSON.stringify({
          workspaceId: nestedWorkspaceId,
          sessionId: "sess-foreign",
          coveredPaths: ["packages/core/src/storage/foreign.ts"],
          coveredScopes: [],
          postEditClean: true,
          horizonRuleRead: false,
          updatedAt: "2026-12-05T13:00:00.000Z",
        }),
      );
      insertRawMetaRow(
        reopened,
        `${SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX}${workspaceId}:corrupt`,
        "{not-json",
      );
      insertRawMetaRow(
        reopened,
        "wikiwiz_ai_settings",
        JSON.stringify({ autoCaptureFromChats: true }),
      );

      assert.equal(reopened.getSessionGuardrailCoverage(workspaceId, "sess-foreign"), null);
      assert.deepEqual(
        reopened.listSessionGuardrailCoverages(workspaceId).map((record) => record.sessionId),
        ["sess-a", "sess-b", "sess-c", "sess-raw"],
      );
    } finally {
      reopened.close();
    }
  } finally {
    workspace.cleanup();
  }
});
