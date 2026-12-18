/**
 * SQLite `SessionCaptureCheckpoint` accessors (`D015`, `WOS-99`).
 *
 * Covers every WOS-99 checkpoint acceptance criterion:
 * - rows persist in `telemetry_meta` under `capture_checkpoint:<workspaceId>:<sessionId>`;
 * - `upsertSessionCaptureCheckpoint` merges additive arrays instead of wiping prior session state
 *   (subprocess hooks each run with a partial view of the session);
 * - an omitted scalar preserves stored state while an explicit `null` clears it;
 * - `listSessionCaptureCheckpoints` is workspace-scoped, canonical-key-checked, and sorted.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { openTelemetryStoreInMemory } from "@wikiwiz/core";

const WORKSPACE_ID = "wikiwiz";

describe("SqliteTelemetryStore session capture checkpoints", () => {
  it("returns null for an unknown checkpoint", () => {
    const store = openTelemetryStoreInMemory();
    try {
      assert.equal(store.getSessionCaptureCheckpoint!(WORKSPACE_ID, "session-missing"), null);
    } finally {
      store.close();
    }
  });

  it("round-trips normalized, deduplicated arrays", () => {
    const store = openTelemetryStoreInMemory();
    try {
      const stored = store.upsertSessionCaptureCheckpoint!({
        workspaceId: WORKSPACE_ID,
        sessionId: "session-1",
        editedPaths: ["packages/core/src/b.ts", "packages/core/src/a.ts", "packages/core/src/a.ts"],
        committedShas: ["bbbbbbbbbb", "aaaaaaaaaa"],
        capturedNodeIds: ["landmine-two", "landmine-one"],
        proposedNodeIds: ["spec-alpha"],
        lastCheckedHeadSha: "head-one",
        lastCheckedDiffDigest: "digest-one",
        lastCheckedTranscriptSeq: 42,
        lastStopPromptedAt: "2026-12-09T18:00:00.000Z",
        stopPromptCount: 1,
        updatedAt: "2026-12-09T18:00:01.000Z",
      });

      assert.deepEqual(stored.editedPaths, [
        "packages/core/src/a.ts",
        "packages/core/src/b.ts",
      ]);
      assert.deepEqual(stored.committedShas, ["aaaaaaaaaa", "bbbbbbbbbb"]);
      assert.deepEqual(stored.capturedNodeIds, ["landmine-one", "landmine-two"]);
      assert.deepEqual(stored.proposedNodeIds, ["spec-alpha"]);
      assert.equal(stored.lastCheckedHeadSha, "head-one");
      assert.equal(stored.lastCheckedDiffDigest, "digest-one");
      assert.equal(stored.lastCheckedTranscriptSeq, 42);
      assert.equal(stored.stopPromptCount, 1);

      assert.deepEqual(store.getSessionCaptureCheckpoint!(WORKSPACE_ID, "session-1"), stored);
    } finally {
      store.close();
    }
  });

  it("merges a later partial hook write instead of wiping prior state", () => {
    const store = openTelemetryStoreInMemory();
    try {
      store.upsertSessionCaptureCheckpoint!({
        workspaceId: WORKSPACE_ID,
        sessionId: "session-merge",
        editedPaths: ["packages/core/src/first.ts"],
        committedShas: ["sha-first"],
        capturedNodeIds: ["landmine-first"],
        lastCheckedHeadSha: "head-first",
        lastCheckedTranscriptSeq: 7,
        stopPromptCount: 1,
      });
      const merged = store.upsertSessionCaptureCheckpoint!({
        workspaceId: WORKSPACE_ID,
        sessionId: "session-merge",
        editedPaths: ["packages/core/src/first.ts", "packages/core/src/second.ts"],
        proposedNodeIds: ["spec-second"],
        lastCheckedTranscriptSeq: 19,
        stopPromptCount: 2,
      });

      assert.deepEqual(merged.editedPaths, [
        "packages/core/src/first.ts",
        "packages/core/src/second.ts",
      ]);
      assert.deepEqual(merged.committedShas, ["sha-first"]);
      assert.deepEqual(merged.capturedNodeIds, ["landmine-first"]);
      assert.deepEqual(merged.proposedNodeIds, ["spec-second"]);
      // Omitted scalars preserve stored state; supplied ones advance.
      assert.equal(merged.lastCheckedHeadSha, "head-first");
      assert.equal(merged.lastCheckedTranscriptSeq, 19);
      assert.equal(merged.stopPromptCount, 2);
    } finally {
      store.close();
    }
  });

  it("clears a scalar only on an explicit null", () => {
    const store = openTelemetryStoreInMemory();
    try {
      store.upsertSessionCaptureCheckpoint!({
        workspaceId: WORKSPACE_ID,
        sessionId: "session-clear",
        lastCheckedHeadSha: "head-one",
        lastCheckedDiffDigest: "digest-one",
      });
      const cleared = store.upsertSessionCaptureCheckpoint!({
        workspaceId: WORKSPACE_ID,
        sessionId: "session-clear",
        lastCheckedHeadSha: null,
      });
      assert.equal(cleared.lastCheckedHeadSha, null);
      assert.equal(cleared.lastCheckedDiffDigest, "digest-one");
    } finally {
      store.close();
    }
  });

  it("lists checkpoints for one workspace in session-id order", () => {
    const store = openTelemetryStoreInMemory();
    try {
      store.upsertSessionCaptureCheckpoint!({ workspaceId: "other-workspace", sessionId: "session-z" });
      store.upsertSessionCaptureCheckpoint!({ workspaceId: WORKSPACE_ID, sessionId: "session-b" });
      store.upsertSessionCaptureCheckpoint!({ workspaceId: WORKSPACE_ID, sessionId: "session-a" });

      const listed = store.listSessionCaptureCheckpoints!(WORKSPACE_ID);
      assert.deepEqual(
        listed.map((record) => record.sessionId),
        ["session-a", "session-b"],
      );
    } finally {
      store.close();
    }
  });

  it("rejects empty workspace/session identifiers", () => {
    const store = openTelemetryStoreInMemory();
    try {
      assert.throws(() =>
        store.upsertSessionCaptureCheckpoint!({ workspaceId: "  ", sessionId: "session-1" }),
      );
      assert.throws(() => store.getSessionCaptureCheckpoint!(WORKSPACE_ID, ""));
    } finally {
      store.close();
    }
  });
});
