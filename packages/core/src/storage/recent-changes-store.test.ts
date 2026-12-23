/**
 * Offline unit tests for `SqlRecentChangesStore` (`D018` / `D019`, `WOS-133`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  createRecentChangesStore,
  openRecentChangesStore,
  openRecentChangesStoreInMemory,
} from "./recent-changes-store.js";
import { openStagingSidecar } from "./sidecar.js";
import { createTempWorkspace } from "./test-support.js";

test("recordChange persists before_markdown across reopen and supports net-new null beforeMarkdown", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const dbPath = workspace.sidecarPath("staging.sqlite");

  const store = openRecentChangesStore(dbPath);
  const patchReceipt = store.recordChange({
    changeId: "chg-1",
    nodeId: "arch-sync",
    relativePath: "wiki/architecture/arch-sync.md",
    tier: "auto-saved",
    category: "factual-operational",
    origin: "auto-saved",
    nodeTitle: "Sync architecture",
    summary: "Updated sync timeout details.",
    beforeMarkdown: "# Sync architecture\n\nOld body.\n",
    afterMarkdown: "# Sync architecture\n\nNew body.\n",
    createdAt: "2026-12-16T10:00:00.000Z",
  });
  const createReceipt = store.recordChange({
    changeId: "chg-2",
    nodeId: "landmine-new",
    relativePath: "wiki/landmines/landmine-new.md",
    tier: "auto-saved",
    category: "verified-runtime-traps",
    origin: "from-chat",
    nodeTitle: "New landmine",
    userDirectedQuote: "remember this trap",
    transcriptVerified: true,
    summary: "Recorded verified runtime trap.",
    beforeMarkdown: null,
    afterMarkdown: "# New landmine\n\nTrap details.\n",
    createdAt: "2026-12-16T10:05:00.000Z",
  });
  store.close();

  assert.equal(patchReceipt.beforeMarkdown, "# Sync architecture\n\nOld body.\n");
  assert.equal(createReceipt.beforeMarkdown, null);
  assert.equal(createReceipt.transcriptVerified, true);

  const reopened = openRecentChangesStore(dbPath);
  try {
    const fetched1 = reopened.getChange("chg-1");
    assert.ok(fetched1 !== null);
    assert.equal(fetched1.beforeMarkdown, "# Sync architecture\n\nOld body.\n");
    assert.equal(fetched1.origin, "auto-saved");

    const fetched2 = reopened.getChange("chg-2");
    assert.ok(fetched2 !== null);
    assert.equal(fetched2.beforeMarkdown, null);
    assert.equal(fetched2.userDirectedQuote, "remember this trap");
    assert.equal(fetched2.transcriptVerified, true);
  } finally {
    reopened.close();
  }
});

test("listChanges filters by nodeId, tier, category, origin, sinceIso, and includeUndone", () => {
  const store = openRecentChangesStoreInMemory();
  try {
    store.recordChange({
      changeId: "c1",
      nodeId: "n1",
      relativePath: "wiki/n1.md",
      tier: "auto-saved",
      category: "housekeeping",
      origin: "auto-saved",
      summary: "Housekeeping cleanup",
      beforeMarkdown: "old",
      afterMarkdown: "new",
      createdAt: "2026-12-16T08:00:00.000Z",
    });
    store.recordChange({
      changeId: "c2",
      nodeId: "n2",
      relativePath: "wiki/n2.md",
      tier: "inbox",
      category: "core-governance",
      origin: "inbox-approved",
      summary: "Approved decision",
      beforeMarkdown: "old2",
      afterMarkdown: "new2",
      proposalId: "prop-1",
      createdAt: "2026-12-16T09:00:00.000Z",
    });
    store.recordChange({
      changeId: "c3",
      nodeId: "n1",
      relativePath: "wiki/n1.md",
      tier: "auto-saved",
      category: "user-directed-chat",
      origin: "from-chat",
      summary: "Chat edit",
      beforeMarkdown: "new",
      afterMarkdown: "newer",
      createdAt: "2026-12-16T10:00:00.000Z",
    });

    assert.equal(store.countAutoSavedSince("2026-12-16T00:00:00.000Z"), 2);
    assert.equal(store.countAutoSavedSince("2026-12-16T09:30:00.000Z"), 1);

    const marked = store.markUndone("c1", "2026-12-16T10:05:00.000Z");
    assert.equal(marked?.undoneAt, "2026-12-16T10:05:00.000Z");
    // Idempotent second call preserves original undone_at
    assert.equal(store.markUndone("c1", "2026-12-16T11:00:00.000Z")?.undoneAt, "2026-12-16T10:05:00.000Z");

    assert.equal(store.countAutoSavedSince("2026-12-16T00:00:00.000Z"), 1);
    assert.deepEqual(
      store.listChanges().map((c) => c.changeId),
      ["c3", "c2"],
    );
    assert.deepEqual(
      store.listChanges({ includeUndone: true }).map((c) => c.changeId),
      ["c3", "c2", "c1"],
    );
    assert.deepEqual(
      store.listChanges({ origin: "from-chat" }).map((c) => c.changeId),
      ["c3"],
    );
    assert.deepEqual(
      store.listChanges({ nodeId: "n1", includeUndone: true }).map((c) => c.changeId),
      ["c3", "c1"],
    );

    const attached = store.attachCommitSha(["c3", "c2"], "abc1234def");
    assert.equal(attached, 2);
    assert.equal(store.getChange("c3")?.gitCommitSha, "abc1234def");
    assert.equal(store.getChange("c2")?.gitCommitSha, "abc1234def");
  } finally {
    store.close();
  }
});

test("createRecentChangesStore shares a staging.sqlite connection without closing caller handle", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const sidecar = openStagingSidecar(workspace.sidecarPath("staging.sqlite"));
  try {
    const store = createRecentChangesStore(sidecar.database);
    store.recordChange({
      changeId: "shared-1",
      nodeId: "node-a",
      relativePath: "wiki/node-a.md",
      tier: "auto-saved",
      summary: "Shared connection write",
      beforeMarkdown: null,
      afterMarkdown: "# Node A\n",
    });
    store.close();
    assert.equal(store.getChange("shared-1")?.nodeId, "node-a");
  } finally {
    sidecar.close();
  }
});

test("recent-changes-store.ts never top-level imports node:sqlite (WOS-95)", () => {
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, "../../src/storage/recent-changes-store.ts"),
    "utf8",
  );
  assert.equal(
    /^\s*import\s+\{[^}]*\}\s+from\s+["']node:sqlite["']/mu.test(src),
    false,
  );
});

test("legacy pre-Sprint-19 recent_changes table without sweep_run_id migrates cleanly on open (WOS-206)", async (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const dbPath = workspace.sidecarPath("staging.sqlite");
  const { DatabaseSync } = await import("node:sqlite");

  // Create a pre-Sprint-19 staging.sqlite lacking sweep_run_id column & index.
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE recent_changes (
      change_id TEXT PRIMARY KEY NOT NULL,
      node_id TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      tier TEXT NOT NULL,
      category TEXT,
      summary TEXT NOT NULL,
      before_markdown TEXT,
      after_markdown TEXT,
      git_commit_sha TEXT,
      undone_at TEXT,
      created_at TEXT NOT NULL,
      origin TEXT,
      node_title TEXT,
      user_directed_quote TEXT,
      transcript_verified INTEGER,
      proposal_id TEXT
    );
    INSERT INTO recent_changes (
      change_id, node_id, relative_path, tier, category, summary,
      before_markdown, after_markdown, created_at
    ) VALUES (
      'legacy-1', 'old-node', 'wiki/old-node.md', 'auto-saved', 'housekeeping',
      'Pre-Sprint-19 receipt', 'before', 'after', '2026-12-01T00:00:00.000Z'
    );
  `);
  legacyDb.close();

  const store = openRecentChangesStore(dbPath);
  try {
    const legacy = store.getChange("legacy-1");
    assert.ok(legacy !== null);
    assert.equal(legacy.sweepRunId, null);

    store.recordChange({
      changeId: "swp-1",
      nodeId: "node-1",
      relativePath: "wiki/node-1.md",
      tier: "auto-saved",
      category: "housekeeping",
      summary: "Sweep change 1",
      beforeMarkdown: "old-1",
      afterMarkdown: "new-1",
      sweepRunId: "sweep-abc",
      createdAt: "2026-12-23T01:00:00.000Z",
    });
    store.recordChange({
      changeId: "swp-2",
      nodeId: "node-2",
      relativePath: "wiki/node-2.md",
      tier: "auto-saved",
      category: "housekeeping",
      summary: "Sweep change 2",
      beforeMarkdown: null,
      afterMarkdown: "new-2",
      sweepRunId: "sweep-abc",
      createdAt: "2026-12-23T01:01:00.000Z",
    });
    store.recordChange({
      changeId: "other-1",
      nodeId: "node-3",
      relativePath: "wiki/node-3.md",
      tier: "auto-saved",
      summary: "Unrelated change",
      beforeMarkdown: "a",
      afterMarkdown: "b",
      sweepRunId: "sweep-other",
      createdAt: "2026-12-23T01:02:00.000Z",
    });

    assert.deepEqual(
      store.listChanges({ sweepRunId: "sweep-abc" }).map((c) => c.changeId),
      ["swp-2", "swp-1"],
    );
    assert.deepEqual(
      store.listChangesBySweepRunId("sweep-abc").map((c) => c.changeId),
      ["swp-2", "swp-1"],
    );
  } finally {
    store.close();
  }
});
