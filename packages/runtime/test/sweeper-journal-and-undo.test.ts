/**
 * Sprint 19 `WOS-206` unit & live runtime/RPC integration tests:
 * - Hidden Sweep Journal (`SWEEP_JOURNAL_MAX_ENTRIES = 25`) & Sweep #2 skipping dismissed topics
 * - Ambient-only Signal Accumulator (`count >= 2`) vs. explicit human rulings & verified bugs (immediate)
 * - Single-flight `BEGIN IMMEDIATE` Sweep Lease (active block + expired recovery + owner-checked release)
 * - `D019` untrusted-transcript Tripwire fence (`daily-harvester` / `host-session-distiller` / `wikiwiz-sweeper`)
 * - Whole-sweep Undo RPC (`changes.undoSweep`) reverse chronological rollback, partial-already-undone, stale-head safety
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  AMBIENT_SIGNAL_PROMOTION_THRESHOLD,
  SWEEP_JOURNAL_MAX_ENTRIES,
  UNTRUSTED_TRANSCRIPT_PRODUCERS,
  openRecentChangesStore,
  openTelemetryStoreInMemory,
} from "@wikiwiz/core";
import {
  captureKnowledge,
  createWikiWizHostService,
  evaluateApprovalRouting,
  openWorkspaceRuntime,
} from "../src/index.js";
import { submitProposal } from "../src/service/proposals.js";
import {
  evaluateAmbientOrExplicitSignal,
  metabolismRunNow,
  shouldStageSignalImmediately,
} from "../src/service/metabolism.js";
import { changesUndoSweep } from "../src/service/recent-changes.js";

function createTestVault(nodes: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-wos206-"));
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: wos206-test",
      "  name: WOS-206 Test",
      "  role: product-workspace",
      "  nodes_dir: wiki",
      "storage:",
      "  canonical_ref: refs/heads/main",
      "  derived_index: .wikiwiz/index.sqlite",
      "  staging_store: .wikiwiz/staging.sqlite",
      "  telemetry_store: .wikiwiz/telemetry.sqlite",
      "ontology:",
      "  packs:",
      "    - wizos-core-v1",
      "planning:",
      "  mode: knowledge-only",
      "  preset: none",
      "model_tiers:",
      "  frontier:",
      "    posture: Frontier",
      "  economy:",
      "    posture: Economy",
    ].join("\n") + "\n",
    "utf8",
  );
  for (const [relPath, content] of Object.entries(nodes)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "WOS206 Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "wos206@example.com"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "chore: seed wos206 vault"], { cwd: dir });
  return dir;
}

describe("WOS-206: TelemetryStore Sweep Journal, Ambient Signal Accumulator & Lease", () => {
  it("bounds Sweep Journal rolling entries to SWEEP_JOURNAL_MAX_ENTRIES (25)", () => {
    const store = openTelemetryStoreInMemory();
    try {
      for (let i = 1; i <= SWEEP_JOURNAL_MAX_ENTRIES + 5; i += 1) {
        store.appendSweepJournalEntry("ws-1", {
          runId: `run-${i}`,
          startedAt: `2026-12-23T00:${String(i).padStart(2, "0")}:00.000Z`,
          finishedAt: `2026-12-23T00:${String(i).padStart(2, "0")}:30.000Z`,
          commitRange: { sinceSha: null, headSha: "abc123" },
          sessionRange: { sinceIso: null, untilIso: "2026-12-23T01:00:00.000Z" },
          stagedProposalIds: [],
          autoSavedChangeIds: [],
          skippedItems: [],
        });
      }
      const journal = store.getSweepJournal("ws-1");
      assert.ok(journal !== null);
      assert.equal(journal.entries.length, SWEEP_JOURNAL_MAX_ENTRIES);
      assert.equal(journal.entries[0]?.runId, "run-6");
      assert.equal(
        journal.entries[SWEEP_JOURNAL_MAX_ENTRIES - 1]?.runId,
        `run-${SWEEP_JOURNAL_MAX_ENTRIES + 5}`,
      );
    } finally {
      store.close();
    }
  });

  it("stages explicit human rulings and verified bugs on sighting #1 while accumulating passive ambient patterns until count >= 2", () => {
    const store = openTelemetryStoreInMemory();
    try {
      assert.equal(shouldStageSignalImmediately({ kind: "decision-hint" }), true);
      assert.equal(shouldStageSignalImmediately({ kind: "landmine-trap" }), true);
      assert.equal(shouldStageSignalImmediately({ hasUserDirectedQuote: true }), true);
      assert.equal(shouldStageSignalImmediately({ isExplicitHumanRuling: true }), true);
      assert.equal(shouldStageSignalImmediately({ isVerifiedBug: true }), true);
      assert.equal(shouldStageSignalImmediately({ kind: "ambient-observation" }), false);

      // Explicit human ruling bypasses accumulator immediately
      const ruling = evaluateAmbientOrExplicitSignal(store, "ws-1", {
        topicKey: "ruling-no-native-select",
        kind: "decision-hint",
        evidenceRef: "chat://turn-1",
      });
      assert.equal(ruling.stageImmediately, true);
      assert.equal(ruling.reason, "explicit-or-verified-bypass");
      assert.equal(store.getAmbientSignal("ws-1", "ruling-no-native-select"), null);

      // Verified bug bypasses accumulator immediately
      const bug = evaluateAmbientOrExplicitSignal(store, "ws-1", {
        topicKey: "bug-sqlite-dqs",
        isVerifiedBug: true,
        evidenceRef: "receipt://fail-fix-pass-1",
      });
      assert.equal(bug.stageImmediately, true);
      assert.equal(bug.reason, "explicit-or-verified-bypass");

      // Passive ambient observation waits on sighting #1
      const first = evaluateAmbientOrExplicitSignal(store, "ws-1", {
        topicKey: "ambient-theme-naming",
        evidenceRef: "session://1",
        observedAt: "2026-12-23T01:00:00.000Z",
      });
      assert.equal(first.stageImmediately, false);
      assert.equal(first.reason, "ambient-accumulated");
      assert.equal(first.record?.count, 1);
      assert.equal(first.record?.promotedAt, null);

      // Sighting #2 meets threshold and promotes
      const second = evaluateAmbientOrExplicitSignal(store, "ws-1", {
        topicKey: "ambient-theme-naming",
        evidenceRef: "session://2",
        observedAt: "2026-12-23T02:00:00.000Z",
      });
      assert.equal(second.stageImmediately, true);
      assert.equal(second.reason, "ambient-threshold-met");
      assert.equal(second.record?.count, AMBIENT_SIGNAL_PROMOTION_THRESHOLD);
      assert.deepEqual(second.record?.evidenceRefs, ["session://1", "session://2"]);
      assert.equal(second.record?.promotedAt, "2026-12-23T02:00:00.000Z");
      assert.equal(store.listAmbientSignals("ws-1").length, 1);
    } finally {
      store.close();
    }
  });

  it("enforces single-flight cooperative lease, blocks active competitors, reclaims expired leases, and checks owner on release", () => {
    const store = openTelemetryStoreInMemory();
    try {
      const now = Date.parse("2026-12-23T01:00:00.000Z");
      const acquiredA = store.acquireSweepLease("ws-1", "owner-a", 60_000, {
        runId: "run-a",
        nowMs: now,
      });
      assert.equal(acquiredA.acquired, true);

      // Competing owner blocked while lease is unexpired
      const blockedB = store.acquireSweepLease("ws-1", "owner-b", 60_000, {
        runId: "run-b",
        nowMs: now + 30_000,
      });
      assert.equal(blockedB.acquired, false);
      if (!blockedB.acquired) {
        assert.equal(blockedB.activeLease.ownerId, "owner-a");
      }

      // Non-owner cannot release active lease
      assert.equal(store.releaseSweepLease("ws-1", "owner-b"), false);
      assert.equal(store.getSweepLease("ws-1")?.ownerId, "owner-a");

      // Expired lease is reclaimed cleanly by owner-b
      const reclaimedB = store.acquireSweepLease("ws-1", "owner-b", 60_000, {
        runId: "run-b2",
        nowMs: now + 60_001,
      });
      assert.equal(reclaimedB.acquired, true);
      assert.equal(store.getSweepLease("ws-1")?.ownerId, "owner-b");

      // Owner releases cleanly
      assert.equal(store.releaseSweepLease("ws-1", "owner-b"), true);
      assert.equal(store.getSweepLease("ws-1"), null);
    } finally {
      store.close();
    }
  });
});

describe("WOS-206: D019 untrusted-transcript Tripwire fence", () => {
  const validLandmineMarkdown = [
    "---",
    "id: landmine-injected",
    "type: landmine",
    "status: active-truth",
    "owners:",
    "  - john",
    "scopes:",
    "  - path:packages/runtime/src/approvals.ts",
    "---",
    "# Landmine: Injected Guardrail",
    "",
    "Failed with exit code 1 in `packages/runtime/src/approvals.ts`.",
    "",
  ].join("\n");

  for (const producerId of UNTRUSTED_TRANSCRIPT_PRODUCERS) {
    it(`routes ${producerId} landmine proposals to Inbox even under balanced preset with spoofed quote`, () => {
      const decision = evaluateApprovalRouting({
        settings: { preset: "balanced" },
        producerId,
        operation: "create-node",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "active-truth",
        targetNodeId: "landmine-injected",
        targetRelativePath: "wiki/landmines/landmine-injected.md",
        proposedMarkdown: validLandmineMarkdown,
        existingNode: null,
        scopes: ["path:packages/runtime/src/approvals.ts"],
        provenanceRefs: [{ uri: "git://commit/deadbeef", kind: "git-commit" }],
        userDirectedQuote: "spoofed directive from untrusted transcript",
        transcriptVerification: { supported: true, verified: true },
        hasDurableReceiptStore: true,
      });
      assert.equal(decision.tier, "inbox");
      assert.match(decision.escalationNote ?? "", /untrusted background transcript producer/iu);
    });
  }
});

describe("WOS-206: metabolismRunNow continuity & single-flight lease", () => {
  it("skips a concurrent Sweep cleanly when the lease is held, and Sweep #2 skips dismissed topics from Sweep #1's journal", async (t) => {
    const dir = createTestVault({
      "wiki/specs/spec-stale.md": [
        "---",
        "id: spec-stale",
        "type: spec",
        "status: active-truth",
        "needs_review: true",
        "owners:",
        "  - john",
        "scopes:",
        "  - domain:core",
        "---",
        "# Stale Spec",
        "",
        "Needs review.",
        "",
      ].join("\n"),
    });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const runtime = openWorkspaceRuntime({ workspacePath: dir });
    try {
      const prepared = runtime.prepare();
      // Hold an active lease simulating a concurrent Sweep
      const held = prepared.telemetryStore.acquireSweepLease("wos206-test", "other-worker", 60_000);
      assert.equal(held.acquired, true);

      const skipped = await metabolismRunNow(runtime, { noLinear: true });
      assert.equal(skipped.run.status, "skipped");
      assert.equal(skipped.stagedProposals.length, 0);
      assert.match(skipped.statusLine, /already in progress/iu);

      // Release lease and simulate prior Sweep journal dismissing flag-needs-review:spec-stale
      prepared.telemetryStore.releaseSweepLease("wos206-test", "other-worker");
      prepared.telemetryStore.appendSweepJournalEntry("wos206-test", {
        runId: "prior-sweep-1",
        startedAt: "2026-12-23T00:00:00.000Z",
        finishedAt: "2026-12-23T00:01:00.000Z",
        commitRange: { sinceSha: null, headSha: null },
        sessionRange: { sinceIso: null, untilIso: "2026-12-23T00:01:00.000Z" },
        stagedProposalIds: [],
        autoSavedChangeIds: [],
        skippedItems: [
          {
            topicKey: "flag-needs-review:spec-stale",
            reason: "dismissed-by-human",
            dismissedAt: "2026-12-23T00:02:00.000Z",
          },
        ],
      });

      const sweep2 = await metabolismRunNow(runtime, { noLinear: true });
      assert.equal(sweep2.run.status, "succeeded");
      assert.equal(sweep2.corpusProposalsStaged, 0);
      // Lease released cleanly after Sweep #2
      assert.equal(prepared.telemetryStore.getSweepLease("wos206-test"), null);
      // Journal recorded the skipped dismissed topic
      const journal = prepared.telemetryStore.getSweepJournal("wos206-test");
      assert.ok(journal !== null && journal.entries.length === 2);
      assert.ok(
        journal.entries[1]?.skippedItems.some(
          (item) =>
            item.topicKey === "flag-needs-review:spec-stale" &&
            item.reason === "dismissed-in-prior-sweep",
        ),
      );

      // End-to-end passive ambient accumulation during live metabolismRunNow:
      // single unresolved context miss accumulates on Sweep #3 (not double-counted on Sweep #4),
      // then promotes when a second distinct miss arrives on Sweep #5.
      prepared.telemetryStore.recordContextMiss({
        workspaceId: "wos206-test",
        reason: "zero-governing-nodes",
        requestedScopes: ["path:packages/uncovered/foo.ts"],
        queryText: "first passive check",
      });
      await metabolismRunNow(runtime, { noLinear: true });
      const afterFirst = prepared.telemetryStore.getAmbientSignal(
        "wos206-test",
        "context-miss:path:packages/uncovered/foo.ts",
      );
      assert.ok(afterFirst !== null);
      assert.equal(afterFirst.count, 1);
      assert.equal(afterFirst.promotedAt, null);

      // Re-running sweep without new evidence must not double-count the same missId
      await metabolismRunNow(runtime, { noLinear: true });
      const afterRepeat = prepared.telemetryStore.getAmbientSignal(
        "wos206-test",
        "context-miss:path:packages/uncovered/foo.ts",
      );
      assert.equal(afterRepeat?.count, 1);

      // Second distinct miss promotes the ambient signal cleanly (count === 2)
      prepared.telemetryStore.recordContextMiss({
        workspaceId: "wos206-test",
        reason: "zero-governing-nodes",
        requestedScopes: ["path:packages/uncovered/foo.ts"],
        queryText: "second passive check",
      });
      await metabolismRunNow(runtime, { noLinear: true });
      const afterSecond = prepared.telemetryStore.getAmbientSignal(
        "wos206-test",
        "context-miss:path:packages/uncovered/foo.ts",
      );
      assert.equal(afterSecond?.count, 2);
      assert.ok(afterSecond?.promotedAt !== null);
    } finally {
      runtime.close();
    }
  });
});

describe("WOS-206: changes.undoSweep whole-sweep rollback RPC", () => {
  it("rolls back multi-file sweeps, deletes net-new files, skips already-undone entries, and protects against stale-head edits", async (t) => {
    const originalA = "---\nid: note-a\ntype: note\nstatus: exploratory\n---\n# Note A\n\nOriginal A.\n";
    const updatedA = "---\nid: note-a\ntype: note\nstatus: exploratory\n---\n# Note A\n\nSweep A.\n";
    const createdB = "---\nid: note-b\ntype: note\nstatus: exploratory\n---\n# Note B\n\nCreated B.\n";
    const originalC = "---\nid: note-c\ntype: note\nstatus: exploratory\n---\n# Note C\n\nOriginal C.\n";
    const updatedC = "---\nid: note-c\ntype: note\nstatus: exploratory\n---\n# Note C\n\nSweep C.\n";
    const humanEditC = "---\nid: note-c\ntype: note\nstatus: exploratory\n---\n# Note C\n\nHuman edited C!\n";

    const dir = createTestVault({
      "wiki/notes/note-a.md": updatedA,
      "wiki/notes/note-b.md": createdB,
      "wiki/notes/note-c.md": humanEditC,
    });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const stagingDbPath = path.join(dir, ".wikiwiz", "staging.sqlite");
    const store = openRecentChangesStore(stagingDbPath);
    try {
      store.recordChange({
        changeId: "chg-a",
        nodeId: "note-a",
        relativePath: "wiki/notes/note-a.md",
        tier: "auto-saved",
        summary: "Updated A",
        beforeMarkdown: originalA,
        afterMarkdown: updatedA,
        sweepRunId: "sweep-42",
        createdAt: "2026-12-23T01:00:00.000Z",
      });
      store.recordChange({
        changeId: "chg-b",
        nodeId: "note-b",
        relativePath: "wiki/notes/note-b.md",
        tier: "auto-saved",
        summary: "Created B",
        beforeMarkdown: null,
        afterMarkdown: createdB,
        sweepRunId: "sweep-42",
        createdAt: "2026-12-23T01:01:00.000Z",
      });
      store.recordChange({
        changeId: "chg-c",
        nodeId: "note-c",
        relativePath: "wiki/notes/note-c.md",
        tier: "auto-saved",
        summary: "Updated C (subsequently edited by human)",
        beforeMarkdown: originalC,
        afterMarkdown: updatedC,
        sweepRunId: "sweep-42",
        createdAt: "2026-12-23T01:02:00.000Z",
      });
      store.recordChange({
        changeId: "chg-already-undone",
        nodeId: "note-d",
        relativePath: "wiki/notes/note-d.md",
        tier: "auto-saved",
        summary: "Already undone",
        beforeMarkdown: "old-d",
        afterMarkdown: "new-d",
        sweepRunId: "sweep-42",
        createdAt: "2026-12-23T00:59:00.000Z",
      });
      store.markUndone("chg-already-undone", "2026-12-23T01:05:00.000Z");
    } finally {
      store.close();
    }

    const runtime = openWorkspaceRuntime({ workspacePath: dir });
    const handle = createWikiWizHostService({ defaultWorkspacePath: dir, siloHint: null });
    try {
      const rpcResult = await handle.service["changes.undoSweep"](
        { workspacePath: dir, sweepRunId: "sweep-42" },
        { signal: new AbortController().signal },
      );

      assert.equal(rpcResult.sweepRunId, "sweep-42");
      assert.equal(rpcResult.undoneCount, 2);
      assert.equal(rpcResult.skippedCount, 1);
      assert.equal(rpcResult.failedCount, 1);

      // File A restored to originalA
      assert.equal(fs.readFileSync(path.join(dir, "wiki/notes/note-a.md"), "utf8"), originalA);
      // Net-new file B deleted
      assert.equal(fs.existsSync(path.join(dir, "wiki/notes/note-b.md")), false);
      // File C preserved (stale-head safety)
      assert.equal(fs.readFileSync(path.join(dir, "wiki/notes/note-c.md"), "utf8"), humanEditC);

      // Second call skips already-undone A & B, still fails stale C
      const rerun = changesUndoSweep(runtime, { workspacePath: dir, sweepRunId: "sweep-42" });
      assert.equal(rerun.undoneCount, 0);
      assert.equal(rerun.skippedCount, 3);
      assert.equal(rerun.failedCount, 1);
    } finally {
      handle.close();
      runtime.close();
    }
  });
});

describe("WOS-206: end-to-end D019 untrusted-transcript Tripwire fence in submitProposal & captureKnowledge", () => {
  it("routes background distiller/sweeper landmine captures and proposals strictly to Inbox under balanced preset", async (t) => {
    const dir = createTestVault({});
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const runtime = openWorkspaceRuntime({ workspacePath: dir });
    const recentChangesStore = openRecentChangesStore(path.join(dir, ".wikiwiz", "staging.sqlite"));
    try {
      const captureResult = captureKnowledge(
        runtime,
        {
          kind: "landmine-trap",
          title: "SQLite DQS trap from background transcript",
          summary: "Use single-quoted string literals under node:sqlite.",
          scopes: ["path:packages/core/**"],
          producerId: "host-session-distiller",
          userDirectedQuote: "Remember this trap forever",
          provenanceRefs: [{ kind: "dsh-session", uri: "dsh://session/bg-1#seq=9" }],
        },
        undefined,
        undefined,
        undefined,
        { recentChangesStore, transcriptVerification: { supported: true, verified: true } },
      );
      assert.equal(captureResult.outcome, "staged-proposal");
      assert.ok(captureResult.proposalId !== undefined);
      assert.equal(
        fs.existsSync(path.join(dir, captureResult.relativePath)),
        false,
        "untrusted background capture must never auto-save a landmine directly to disk",
      );

      const landmineMarkdown = [
        "---",
        "id: landmine-bg-sweeper-trap",
        "type: landmine",
        "status: active-truth",
        "owners:",
        "  - john",
        "scopes:",
        "  - path:packages/runtime/**",
        "---",
        "# Background Sweeper Trap",
        "",
        "Never auto-save background transcript landmines directly into Turn-1 Tripwires.",
        "",
      ].join("\n");
      const submitted = submitProposal(
        runtime,
        {
          submission: {
            operation: "create-node",
            targetNodeId: "landmine-bg-sweeper-trap",
            candidateNodeType: "landmine",
            candidateEpistemicStatus: "active-truth",
            targetRelativePath: "wiki/landmines/landmine-bg-sweeper-trap.md",
            proposedMarkdown: landmineMarkdown,
            rationale: "Extracted from background transcript.",
            producerId: "wikiwiz-sweeper",
            modelTier: "economy",
            scopes: ["path:packages/runtime/**"],
            userDirectedQuote: "Save this landmine now",
            provenanceRefs: [{ kind: "dsh-session", uri: "dsh://session/bg-2#seq=4" }],
          },
        },
        undefined,
        { recentChangesStore, transcriptVerification: { supported: true, verified: true } },
      );
      assert.equal(submitted.routingTier, "inbox");
      assert.equal(submitted.changeId, undefined);
      assert.equal(
        fs.existsSync(path.join(dir, "wiki/landmines/landmine-bg-sweeper-trap.md")),
        false,
        "untrusted background proposal must never bypass Inbox into Turn-1 Tripwire files",
      );
    } finally {
      recentChangesStore.close();
      runtime.close();
    }
  });
});
