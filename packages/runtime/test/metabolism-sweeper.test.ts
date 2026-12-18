/**
 * Sweeper v1.0 runtime tests (`D016`, `WOS-114`):
 * - Actionable corpus hygiene proposals (promoted notes, duplicate clusters, contradictions, stale specs)
 * - Idempotent staging in `.wikiwiz/staging.sqlite`
 * - `MetabolismRunNowResult.{promotedNoteCount, corpusProposalsStaged, llmAvailable}`
 * - Predictable offline / no-LLM deterministic fallback
 * - Planner-agnostic `manifest.planning` handling (`knowledge-only`, non-Linear adapter, custom `teamKey`)
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  createNoopLlmAdapter,
  openWorkspaceRuntime,
} from "../src/index.js";
import { metabolismRunNow } from "../src/service/metabolism.js";

function createSweeperVault(options: {
  readonly planningLines?: readonly string[];
  readonly nodes: Readonly<Record<string, string>>;
}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-sweeper-v1-"));
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: sweeper-v1-test",
      "  name: Sweeper v1 Test",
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
      ...(options.planningLines ?? []),
      "model_tiers:",
      "  frontier:",
      "    posture: Frontier",
      "  economy:",
      "    posture: Economy",
    ].join("\n") + "\n",
    "utf8",
  );
  for (const [relPath, content] of Object.entries(options.nodes)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Sweeper Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "sweeper-test@example.com"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "chore: seed sweeper fixture vault"], { cwd: dir });
  return dir;
}

describe("Sweeper v1.0 actionable corpus hygiene & offline/planner fallback (`WOS-114`)", () => {
  it("stages actionable Inbox proposals for promoted notes, duplicate clusters, contradictions, and stale specs idempotently", async () => {
    const dir = createSweeperVault({
      planningLines: [
        "planning:",
        "  mode: knowledge-only",
        "  preset: none",
      ],
      nodes: {
        "wiki/decisions/D010-cache.md": [
          "---",
          "id: D010-cache",
          "type: decision",
          "status: ratified-decision",
          "owners: [team]",
          "scopes:",
          "  - domain:compiler",
          "links:",
          "  supersedes:",
          "    - note-cache-draft",
          "  contradicts:",
          "    - spec-old-cache",
          "---",
          "",
          "# D010: Cache decision",
          "",
          "Canonical cache decision.",
          "",
        ].join("\n"),
        "wiki/specs/spec-old-cache.md": [
          "---",
          "id: spec-old-cache",
          "type: spec",
          "status: active-truth",
          "needs_review: true",
          "owners: [team]",
          "scopes:",
          "  - domain:compiler",
          "---",
          "",
          "# Old cache spec",
          "",
          "Needs review and contradicts D010-cache.",
          "",
        ].join("\n"),
        "wiki/notes/note-cache-draft.md": [
          "---",
          "id: note-cache-draft",
          "type: note",
          "status: exploratory",
          "owners: [team]",
          "scopes:",
          "  - domain:compiler",
          "---",
          "",
          "# Cache draft note",
          "",
          "Already superseded by D010-cache.",
          "",
        ].join("\n"),
        "wiki/notes/note-dup-retry-a.md": [
          "---",
          "id: note-dup-retry-a",
          "type: note",
          "status: exploratory",
          "owners: [team]",
          "scopes:",
          "  - domain:runtime",
          "---",
          "",
          "# Retry backoff strategy for queue",
          "",
          "Detailed longer body explaining exponential retry backoff strategy for background queue workers.",
          "",
        ].join("\n"),
        "wiki/notes/note-dup-retry-b.md": [
          "---",
          "id: note-dup-retry-b",
          "type: note",
          "status: exploratory",
          "owners: [team]",
          "scopes:",
          "  - domain:runtime",
          "---",
          "",
          "# Retry backoff strategy for queue",
          "",
          "Short duplicate note.",
          "",
        ].join("\n"),
      },
    });

    const runtime = openWorkspaceRuntime({ workspacePath: dir, mode: "worktree" });
    try {
      let linearFactoryCalled = false;
      const firstRun = await metabolismRunNow(
        runtime,
        { dryRun: false },
        undefined,
        {
          readLinearApiKey: () => "lin_api_should_not_be_used_in_knowledge_only",
          createLinearAdapter: () => {
            linearFactoryCalled = true;
            throw new Error("Linear adapter must not be instantiated in knowledge-only mode");
          },
          llm: createNoopLlmAdapter(),
        },
      );

      assert.equal(linearFactoryCalled, false);
      assert.equal(firstRun.noLinear, true);
      assert.equal(firstRun.llmAvailable, false);
      assert.equal(firstRun.contradictionCount, 1);
      assert.equal(firstRun.staleSpecCount, 1);
      assert.equal(firstRun.promotedNoteCount, 1);
      assert.equal(firstRun.noteClusterCount, 1);
      assert.equal(firstRun.corpusProposalsStaged, 4);
      assert.match(firstRun.statusLine, /^Swept \d+ sessions?/u);
      assert.match(firstRun.statusLine, /1 contradiction/u);
      assert.match(firstRun.statusLine, /1 stale spec/u);
      assert.match(firstRun.statusLine, /1 promoted note/u);
      assert.match(firstRun.statusLine, /1 note cluster/u);
      assert.match(firstRun.statusLine, /4 drafts$/u);

      const pending = runtime.prepare().stagingStore.listProposals({ status: "pending", limit: 50 });
      const pendingByTargetOp = new Map(pending.map((p) => [`${p.operation}:${p.targetNodeId}`, p]));
      assert.equal(pendingByTargetOp.has("archive-node:note-cache-draft"), false);
      assert.equal(pendingByTargetOp.has("archive-node:note-dup-retry-b"), false);
      assert.ok(pendingByTargetOp.has("flag-needs-review:D010-cache"));
      assert.ok(pendingByTargetOp.has("flag-needs-review:spec-old-cache"));

      const accepted = runtime.prepare().stagingStore.listProposals({ status: "accepted", limit: 50 });
      const acceptedByTargetOp = new Map(accepted.map((p) => [`${p.operation}:${p.targetNodeId}`, p]));
      assert.ok(acceptedByTargetOp.has("archive-node:note-cache-draft"));
      assert.ok(acceptedByTargetOp.has("archive-node:note-dup-retry-b"));
      assert.match(
        fs.readFileSync(path.join(dir, "wiki/notes/note-cache-draft.md"), "utf8"),
        /^status: archived$/mu,
      );
      assert.match(
        fs.readFileSync(path.join(dir, "wiki/notes/note-dup-retry-b.md"), "utf8"),
        /^status: archived$/mu,
      );

      // Second Sweep is idempotent: already-pending corpus proposals are not duplicated.
      const secondRun = await metabolismRunNow(
        runtime,
        { dryRun: false },
        undefined,
        { llm: createNoopLlmAdapter() },
      );
      assert.equal(secondRun.promotedNoteCount, 1);
      const stagedAfterSecond = runtime.prepare().stagingStore.listProposals({
        status: "pending",
        limit: 50,
      });
      assert.equal(stagedAfterSecond.length, pending.length);
    } finally {
      runtime.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("respects manifest.planning adapter !== 'linear' and forwards custom planning.teamKey when linear is enabled", async () => {
    const githubDir = createSweeperVault({
      planningLines: [
        "planning:",
        "  mode: external-tracker",
        "  preset: github-issues",
        "  tracker_label: GitHub Issues",
        "  adapter: none",
      ],
      nodes: {
        "wiki/notes/note-seed.md": [
          "---",
          "id: note-seed",
          "type: note",
          "status: exploratory",
          "owners: [team]",
          "scopes:",
          "  - domain:general",
          "---",
          "",
          "# Seed note",
          "",
          "Seed.",
          "",
        ].join("\n"),
      },
    });

    const githubRuntime = openWorkspaceRuntime({ workspacePath: githubDir, mode: "worktree" });
    try {
      let linearCalled = false;
      const result = await metabolismRunNow(
        githubRuntime,
        { dryRun: true },
        undefined,
        {
          readLinearApiKey: () => "lin_api_key_present",
          createLinearAdapter: () => {
            linearCalled = true;
            throw new Error("Should not construct Linear adapter when planning.adapter is 'none'");
          },
        },
      );
      assert.equal(linearCalled, false);
      assert.equal(result.noLinear, true);
      assert.equal(result.llmAvailable, false);
    } finally {
      githubRuntime.close();
      fs.rmSync(githubDir, { recursive: true, force: true });
    }

    const linearDir = createSweeperVault({
      planningLines: [
        "planning:",
        "  mode: external-tracker",
        "  preset: linear",
        "  tracker_label: Linear",
        "  team_key: ENG",
        "  adapter: linear",
      ],
      nodes: {
        "wiki/notes/note-seed.md": [
          "---",
          "id: note-seed",
          "type: note",
          "status: exploratory",
          "owners: [team]",
          "scopes:",
          "  - domain:general",
          "---",
          "",
          "# Seed note",
          "",
          "Seed.",
          "",
        ].join("\n"),
      },
    });

    const linearRuntime = openWorkspaceRuntime({ workspacePath: linearDir, mode: "worktree" });
    try {
      let observedTeamKey: string | undefined;
      const result = await metabolismRunNow(
        linearRuntime,
        { dryRun: true },
        undefined,
        {
          readLinearApiKey: () => "lin_api_test_key",
          createLinearAdapter: () => ({
            scheme: "linear",
            parseWorkRef: () => null,
            resolveWorkRefs: async () => new Map(),
            listCompletedReceipts: async (window) => {
              observedTeamKey = window.teamKey;
              return [];
            },
            listEscalationThreads: async () => [],
            fileQuarantinedFinding: async () => {
              throw new Error("not used");
            },
          }),
        },
      );
      assert.equal(result.noLinear, false);
      assert.equal(observedTeamKey, "ENG");
    } finally {
      linearRuntime.close();
      fs.rmSync(linearDir, { recursive: true, force: true });
    }
  });
});
