/**
 * Automated cross-harness Sweeper eligibility, cadence, host coordinator & recursion-guard tests
 * (`D023` §6, `D014`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";

import { openStagingStore, resolveSidecarPath } from "@wikiwiz/core";
import type { SessionTranscriptAdapter } from "@wikiwiz/core";

import {
  AUTO_SWEEP_IN_SESSION_COOLDOWN_MS,
  AUTO_SWEEP_ON_OPEN_STALE_MS,
  AUTO_SWEEP_SESSION_END_COOLDOWN_MS,
  WIKIWIZ_NO_BACKGROUND_SWEEP_ENV_VAR,
  WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR,
  createAutoSweepCoordinator,
  createGlobalAiSettingsStore,
  createHostAgentCliAdapter,
  createWikiWizHostService,
  evaluateAutoSweepEligibility,
  evaluateAutoSweepEligibilitySync,
  resolveBinaryPath,
  resolveSweepVaultTarget,
} from "../src/index.js";
import { withWorkspaceTelemetry } from "../src/telemetry.js";
import {
  deriveManagedVaultPath,
  resolveCanonicalProjectRoot,
  writeStorageBindings,
} from "../src/vault.js";

function gitCommitAll(dir: string, message: string): string {
  execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=AutoSweep Test",
      "-c",
      "user.email=autosweep@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { encoding: "utf8" },
  );
  return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function seedInRepoVault(t: TestContext): {
  readonly root: string;
  readonly userHome: string;
  readonly wikiwizHome: string;
  readonly env: NodeJS.ProcessEnv;
  readonly initialSha: string;
} {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-autosweep-")));
  const root = path.join(base, "repo");
  const userHome = path.join(base, "home");
  const wikiwizHome = path.join(userHome, ".wikiwiz");
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(root, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(root, "wiki", "home"), { recursive: true });
  fs.mkdirSync(wikiwizHome, { recursive: true });

  fs.writeFileSync(
    path.join(root, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: autosweep-fixture",
      "  name: AutoSweep Fixture",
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
      "model_tiers:",
      "  frontier:",
      "    posture: Architecture",
      "  economy:",
      "    posture: Execution",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, ".gitignore"),
    [".wikiwiz/*.sqlite", ".wikiwiz/*.sqlite-shm", ".wikiwiz/*.sqlite-wal", ""].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "wiki", "home", "home.md"),
    [
      "---",
      "id: home",
      "type: home",
      "status: active-truth",
      "owners: [john]",
      "scopes:",
      "  - domain:fixture",
      "---",
      "",
      "# Home",
      "",
      "Baseline project truth.",
      "",
    ].join("\n"),
    "utf8",
  );

  execFileSync("git", ["init", "-q", "-b", "main", root], { encoding: "utf8" });
  const initialSha = gitCommitAll(root, "chore: seed vault");
  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    WIKIWIZ_HOME: wikiwizHome,
    WIKIWIZ_DISABLE_OS_KEYCHAIN: "1",
    WIKIWIZ_DISABLE_HOST_AGENT_CLI: "1",
  };
  return { root, userHome, wikiwizHome, env, initialSha };
}

function recordPriorFullSweep(vaultRoot: string, finishedAtMs: number, headSha: string): void {
  const iso = new Date(finishedAtMs).toISOString();
  withWorkspaceTelemetry(vaultRoot, ({ workspaceId, telemetryStore }) => {
    telemetryStore.appendSweepJournalEntry(workspaceId, {
      runId: `sweep-${finishedAtMs}`,
      startedAt: iso,
      finishedAt: iso,
      commitRange: { sinceSha: null, headSha },
      sessionRange: { sinceIso: null, untilIso: iso },
      stagedProposalIds: [],
      autoSavedChangeIds: [],
      skippedItems: [],
    });
  });
}

describe("D023 §6: evaluateAutoSweepEligibility dirty-gate & cadence rules", () => {
  it("skips clean vaults (not-dirty) and wakes on new commits, transcripts, context misses, or proposals", async (t) => {
    const fx = seedInRepoVault(t);
    const t0 = Date.now() - 2 * 60 * 60 * 1000;
    recordPriorFullSweep(fx.root, t0, fx.initialSha);

    const seenHomeDirs: Array<string | undefined> = [];
    let transcriptMtimeMs = t0 - 1_000;
    const mockAdapter: SessionTranscriptAdapter = {
      harnessId: "claude-code",
      async discoverSessions(opts) {
        seenHomeDirs.push(opts.homeDir);
        if (transcriptMtimeMs <= (opts.sinceMtimeMs ?? 0)) {
          return [];
        }
        return [
          {
            harnessId: "claude-code",
            sessionId: "sess-1",
            workspaceRoot: opts.workspaceRoot,
            artifactPath: path.join(fx.userHome, ".claude", "projects", "sess-1.jsonl"),
            title: "Fixture session",
            mtimeMs: transcriptMtimeMs,
            sizeBytes: 512,
            createdAtIso: new Date(transcriptMtimeMs).toISOString(),
            lastEventAtIso: new Date(transcriptMtimeMs).toISOString(),
          },
        ];
      },
      async readIncrementalSlice() {
        throw new Error("not used during eligibility check");
      },
    };

    // 1. After 31m with no new commits/transcripts/misses/proposals -> clean skip (`not-dirty`).
    const clean = await evaluateAutoSweepEligibility({
      workspacePath: fx.root,
      trigger: "idle",
      nowMs: t0 + AUTO_SWEEP_IN_SESSION_COOLDOWN_MS + 60_000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
      transcriptAdapters: [mockAdapter],
    });
    assert.equal(clean.eligible, false);
    assert.equal(clean.reason, "not-dirty");
    assert.deepEqual(clean.dirtyReasons, []);
    // Transcript discovery MUST receive OS `HOME` (~), never `$WIKIWIZ_HOME` (~/.wikiwiz).
    assert.equal(seenHomeDirs[0], fx.userHome);

    // 2. Newer transcript mtime -> wakes with `new-transcripts`.
    transcriptMtimeMs = t0 + 5 * 60 * 1000;
    const dirtyTranscript = await evaluateAutoSweepEligibility({
      workspacePath: fx.root,
      trigger: "idle",
      nowMs: t0 + AUTO_SWEEP_IN_SESSION_COOLDOWN_MS + 60_000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
      transcriptAdapters: [mockAdapter],
    });
    assert.equal(dirtyTranscript.eligible, true);
    assert.deepEqual(dirtyTranscript.dirtyReasons, ["new-transcripts"]);
    transcriptMtimeMs = t0 - 1_000;

    // 3. New unresolved Context Miss -> wakes with `new-context-misses`.
    withWorkspaceTelemetry(fx.root, ({ workspaceId, telemetryStore }) => {
      telemetryStore.recordContextMiss({
        workspaceId,
        requestedScopes: ["domain:billing"],
        reason: "zero-governing-nodes",
      });
    });
    const dirtyMiss = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "stop-hook",
      nowMs: t0 + AUTO_SWEEP_IN_SESSION_COOLDOWN_MS + 60_000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(dirtyMiss.eligible, true);
    assert.ok(dirtyMiss.dirtyReasons.includes("new-context-misses"));

    // 4. New Git commit -> wakes with `new-commits`.
    fs.writeFileSync(path.join(fx.root, "app.ts"), "export const x = 1;\n", "utf8");
    gitCommitAll(fx.root, "feat: add app.ts");
    const dirtyCommit = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "idle",
      nowMs: t0 + AUTO_SWEEP_IN_SESSION_COOLDOWN_MS + 60_000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(dirtyCommit.eligible, true);
    assert.ok(dirtyCommit.dirtyReasons.includes("new-commits"));

    // 5. New pending proposal -> wakes with `new-pending-proposals`.
    const stagingPath = resolveSidecarPath(fx.root, "staging.sqlite");
    const staging = openStagingStore(stagingPath);
    try {
      staging.submitProposal({
        operation: "create-node",
        targetNodeId: "note-fresh",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: "wiki/notes/note-fresh.md",
        proposedMarkdown: "---\nid: note-fresh\ntype: note\nstatus: exploratory\n---\n# Fresh\n",
        rationale: "fresh proposal",
        provenanceRefs: [],
        producerId: "test",
        modelTier: "economy",
      });
    } finally {
      staging.close();
    }
    const dirtyProp = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "idle",
      nowMs: t0 + AUTO_SWEEP_IN_SESSION_COOLDOWN_MS + 60_000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(dirtyProp.eligible, true);
    assert.ok(dirtyProp.dirtyReasons.includes("new-pending-proposals"));
  });

  it("enforces distinct cooldown windows (30m in-session, 10m session-end, 4h on-open), manual bypass, lease lock, and env/toggle guards", async (t) => {
    const fx = seedInRepoVault(t);
    const t0 = Date.parse("2026-12-29T12:00:00.000Z");
    recordPriorFullSweep(fx.root, t0, fx.initialSha);

    // Make the vault dirty with a new commit.
    fs.writeFileSync(path.join(fx.root, "dirty.ts"), "export const dirty = true;\n", "utf8");
    gitCommitAll(fx.root, "feat: dirty commit");

    // +5m: session-end, idle, stop-hook, on-open all blocked by cooldown; manual allowed.
    for (const trigger of ["session-end", "idle", "stop-hook", "on-open"] as const) {
      const res = evaluateAutoSweepEligibilitySync({
        workspacePath: fx.root,
        trigger,
        nowMs: t0 + 5 * 60 * 1000,
        env: fx.env,
        homeDir: fx.wikiwizHome,
      });
      assert.equal(res.eligible, false, `${trigger} at +5m must wait for cooldown`);
      assert.equal(res.reason, "cooldown-active");
    }
    const manualRes = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "manual",
      nowMs: t0 + 5 * 60 * 1000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(manualRes.eligible, true);

    // +15m: `session-end` (10m) is eligible, while `idle` / `stop-hook` (30m) and `on-open` (4h) still wait.
    const sessionEndAt15m = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "session-end",
      nowMs: t0 + AUTO_SWEEP_SESSION_END_COOLDOWN_MS + 5 * 60 * 1000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(sessionEndAt15m.eligible, true);

    const idleAt15m = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "idle",
      nowMs: t0 + 15 * 60 * 1000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(idleAt15m.eligible, false);
    assert.equal(idleAt15m.reason, "cooldown-active");

    // +2h: `idle` is eligible, while `on-open` (4h) still waits.
    const onOpenAt2h = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "on-open",
      nowMs: t0 + 2 * 60 * 60 * 1000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(onOpenAt2h.eligible, false);
    assert.equal(onOpenAt2h.reason, "cooldown-active");

    // +4h 1m: `on-open` is eligible.
    const onOpenAt4h = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "on-open",
      nowMs: t0 + AUTO_SWEEP_ON_OPEN_STALE_MS + 60_000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(onOpenAt4h.eligible, true);

    // Recursion guard & opt-out env var & auto-review OFF toggle.
    const subRes = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "stop-hook",
      nowMs: t0 + AUTO_SWEEP_ON_OPEN_STALE_MS + 60_000,
      env: { ...fx.env, [WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR]: "1" },
      homeDir: fx.wikiwizHome,
    });
    assert.equal(subRes.eligible, false);
    assert.equal(subRes.reason, "sweep-subprocess");

    const disabledEnvRes = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "idle",
      nowMs: t0 + AUTO_SWEEP_ON_OPEN_STALE_MS + 60_000,
      env: { ...fx.env, [WIKIWIZ_NO_BACKGROUND_SWEEP_ENV_VAR]: "1" },
      homeDir: fx.wikiwizHome,
    });
    assert.equal(disabledEnvRes.eligible, false);
    assert.equal(disabledEnvRes.reason, "background-sweep-disabled");

    const globalStore = createGlobalAiSettingsStore({ homeDir: fx.wikiwizHome, env: fx.env });
    await globalStore.update({ autoReviewFinishedChats: false });
    const pausedRes = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "session-end",
      nowMs: t0 + AUTO_SWEEP_ON_OPEN_STALE_MS + 60_000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(pausedRes.eligible, false);
    assert.equal(pausedRes.reason, "auto-review-disabled");
    await globalStore.update({ autoReviewFinishedChats: true });

    // Active `SweepLease` blocks both automatic AND manual triggers.
    const leaseNow = t0 + AUTO_SWEEP_ON_OPEN_STALE_MS + 60_000;
    withWorkspaceTelemetry(fx.root, ({ workspaceId, telemetryStore }) => {
      telemetryStore.acquireSweepLease(workspaceId, "other-worker", 10 * 60 * 1000, {
        nowMs: leaseNow,
      });
    });
    for (const trigger of ["idle", "manual"] as const) {
      const leased = evaluateAutoSweepEligibilitySync({
        workspacePath: fx.root,
        trigger,
        nowMs: leaseNow + 1_000,
        env: fx.env,
        homeDir: fx.wikiwizHome,
      });
      assert.equal(leased.eligible, false);
      assert.equal(leased.reason, "lease-held");
    }
  });

  it("ignores transcript-only daily-harvester runs (without sweeperScope) when checking cooldown", async (t) => {
    const fx = seedInRepoVault(t);
    const t0 = Date.parse("2026-12-29T12:00:00.000Z");

    // Simulate `wikiwiz distill` recording a transcript-only `daily-harvester` run (no `sweeperScope`).
    withWorkspaceTelemetry(fx.root, ({ workspaceId, telemetryStore }) => {
      telemetryStore.recordMetabolismRun({
        runId: "distill-only-1",
        workspaceId,
        cadence: "daily-harvester",
        modelTier: "economy",
        status: "succeeded",
        startedAt: new Date(t0).toISOString(),
        completedAt: new Date(t0 + 1_000).toISOString(),
        windowSince: null,
        windowUntil: new Date(t0 + 1_000).toISOString(),
        sessionsScanned: 1,
        summaryJson: { kind: "distill-only" },
      });
    });

    const res = evaluateAutoSweepEligibilitySync({
      workspacePath: fx.root,
      trigger: "session-end",
      nowMs: t0 + 5_000,
      env: fx.env,
      homeDir: fx.wikiwizHome,
    });
    assert.equal(res.eligible, true);
    assert.ok(res.dirtyReasons.includes("new-commits"));
  });

  it("resolves managed-separate vaults from both projectRoot and vaultRoot and tracks code-repo commits", async (t) => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-managed-sweep-")));
    const userHome = path.join(base, "home");
    const wikiwizHome = path.join(userHome, ".wikiwiz");
    const codeRepo = path.join(base, "code-repo");
    t.after(() => {
      fs.rmSync(base, { recursive: true, force: true });
    });

    fs.mkdirSync(wikiwizHome, { recursive: true });
    fs.mkdirSync(codeRepo, { recursive: true });
    fs.writeFileSync(path.join(codeRepo, "index.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
    const codeSha1 = gitCommitAll(codeRepo, "seed code repo");

    const canonical = resolveCanonicalProjectRoot(codeRepo);
    const managedVault = deriveManagedVaultPath(
      canonical.projectRoot,
      "managed-sweep",
      canonical.canonicalProjectKey,
      { homeDir: wikiwizHome },
    );
    fs.mkdirSync(path.join(managedVault, ".wikiwiz"), { recursive: true });
    fs.mkdirSync(path.join(managedVault, "wiki", "home"), { recursive: true });
    fs.writeFileSync(
      path.join(managedVault, ".wikiwiz", "config.yaml"),
      [
        "schema_version: 0.1.0",
        "workspace:",
        "  id: managed-sweep",
        "  name: Managed Sweep",
        "  role: product-workspace",
        "  nodes_dir: wiki",
        "storage:",
        "  mode: managed-separate",
        "  canonical_ref: refs/heads/main",
        "  derived_index: .wikiwiz/index.sqlite",
        "  staging_store: .wikiwiz/staging.sqlite",
        "  telemetry_store: .wikiwiz/telemetry.sqlite",
        "ontology:",
        "  packs:",
        "    - wizos-core-v1",
        "model_tiers:",
        "  frontier:",
        "    posture: Architecture",
        "  economy:",
        "    posture: Execution",
        "",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(managedVault, "wiki", "home", "home.md"),
      "---\nid: home\ntype: home\nstatus: active-truth\nowners: [john]\nscopes:\n  - domain:managed\n---\n# Home\n",
      "utf8",
    );
    execFileSync("git", ["init", "-q", "-b", "main", managedVault], { encoding: "utf8" });
    gitCommitAll(managedVault, "seed managed vault");

    writeStorageBindings(
      {
        version: 1,
        bindings: [
          {
            canonicalProjectKey: canonical.canonicalProjectKey,
            projectRoot: canonical.projectRoot,
            workspaceId: "managed-sweep",
            workspaceName: "Managed Sweep",
            isGitRepo: true,
            mode: "managed-separate",
            managedVaultPath: managedVault,
            updatedAt: "2026-12-29T12:00:00.000Z",
          },
        ],
      },
      { homeDir: wikiwizHome },
    );

    const env: NodeJS.ProcessEnv = {
      HOME: userHome,
      WIKIWIZ_HOME: wikiwizHome,
      WIKIWIZ_DISABLE_OS_KEYCHAIN: "1",
      WIKIWIZ_DISABLE_HOST_AGENT_CLI: "1",
    };

    const fromCode = resolveSweepVaultTarget(codeRepo, { homeDir: wikiwizHome, env });
    const fromVault = resolveSweepVaultTarget(managedVault, { homeDir: wikiwizHome, env });
    assert.ok(fromCode !== null);
    assert.ok(fromVault !== null);
    assert.equal(fromCode.mode, "managed-separate");
    assert.equal(fromCode.vaultRoot, managedVault);
    assert.equal(fromCode.projectRoot, canonical.projectRoot);
    assert.deepEqual(fromVault, fromCode);

    // Run real `metabolism.runNow` via host service and confirm journal records `codeSha1`.
    const handle = createWikiWizHostService({
      defaultWorkspacePath: managedVault,
      homeDir: wikiwizHome,
      env,
      autoSweep: { enabled: false },
    });
    t.after(() => handle.close());
    await handle.service["metabolism.runNow"]({ workspacePath: managedVault, noLinear: true }, {});

    const afterSweepClean = await evaluateAutoSweepEligibility({
      workspacePath: codeRepo,
      trigger: "idle",
      nowMs: Date.now() + AUTO_SWEEP_IN_SESSION_COOLDOWN_MS + 60_000,
      homeDir: wikiwizHome,
      env,
      skipTranscriptCheck: true,
    });
    assert.equal(afterSweepClean.eligible, false);
    assert.equal(afterSweepClean.reason, "not-dirty");

    // Landing a commit in the CODE repo wakes the managed-separate vault!
    fs.writeFileSync(path.join(codeRepo, "index.ts"), "export const v = 2;\n", "utf8");
    const codeSha2 = gitCommitAll(codeRepo, "feat: bump code repo");
    assert.notEqual(codeSha2, codeSha1);
    const afterCodeCommit = await evaluateAutoSweepEligibility({
      workspacePath: codeRepo,
      trigger: "idle",
      nowMs: Date.now() + AUTO_SWEEP_IN_SESSION_COOLDOWN_MS + 60_000,
      homeDir: wikiwizHome,
      env,
      skipTranscriptCheck: true,
    });
    assert.equal(afterCodeCommit.eligible, true);
    assert.ok(afterCodeCommit.dirtyReasons.includes("new-commits"));
  });
});

describe("D023 §6: Layer A Host AutoSweepCoordinator & honest footer status", () => {
  it("runs debounced idle and on-open catch-up sweeps, reports Sweeper · Auto/Manual honestly, and cancels timers on toggle OFF", async (t) => {
    const fx = seedInRepoVault(t);
    const settledEvents: Array<{ trigger: string; executed: boolean; reason: string }> = [];
    let settledResolve: (() => void) | null = null;
    const nextSettled = (): Promise<void> =>
      new Promise((resolve) => {
        settledResolve = resolve;
      });

    const handle = createWikiWizHostService({
      defaultWorkspacePath: fx.root,
      homeDir: fx.wikiwizHome,
      env: fx.env,
      autoSweep: {
        enabled: true,
        bootSettleMs: 25,
        quietSettleMs: 35,
        inSessionCooldownMs: 10,
        onOpenStaleMs: 10,
        transcriptAdapters: [],
        onSweepSettled: (event) => {
          settledEvents.push({
            trigger: event.trigger,
            executed: event.executed,
            reason: event.reason,
          });
          settledResolve?.();
          settledResolve = null;
        },
      },
    });
    t.after(() => handle.close());

    // 1. Live `telemetry.catchUp` reports honest `Sweeper · Auto` (`scheduled: true`).
    const catchUpAuto = await handle.service["telemetry.catchUp"]({ workspacePath: fx.root }, {});
    assert.equal(catchUpAuto.sweeperSchedule?.localScheduleLabel, "Auto");
    assert.equal(catchUpAuto.sweeperSchedule?.scheduled, true);

    // 2. Boot on-open catch-up runs once against the fresh unswept vault.
    if (settledEvents.length === 0) {
      await nextSettled();
    }
    assert.equal(settledEvents[0]?.trigger, "on-open");
    assert.equal(settledEvents[0]?.executed, true);

    // 3. Make the vault dirty again, burst `notifySweepActivity` 3 times -> coalesced into ONE idle sweep.
    fs.writeFileSync(path.join(fx.root, "work.ts"), "export const w = 1;\n", "utf8");
    gitCommitAll(fx.root, "feat: work commit");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const idlePromise = nextSettled();
    handle.notifySweepActivity?.(fx.root);
    handle.notifySweepActivity?.(fx.root);
    handle.notifySweepActivity?.(fx.root);
    await idlePromise;
    const idleEvents = settledEvents.filter((e) => e.trigger === "idle");
    assert.equal(idleEvents.length, 1);
    assert.equal(idleEvents[0]?.executed, true);

    // 4. Toggle `autoReviewFinishedChats: false` -> footer flips to `Sweeper · Manual` and pending timers cancel.
    await handle.service["ai.updateGlobalSettings"]({ autoReviewFinishedChats: false }, {});
    const catchUpManual = await handle.service["telemetry.catchUp"]({ workspacePath: fx.root }, {});
    assert.equal(catchUpManual.sweeperSchedule?.localScheduleLabel, "Manual");
    assert.equal(catchUpManual.sweeperSchedule?.scheduled, false);

    fs.writeFileSync(path.join(fx.root, "work.ts"), "export const w = 2;\n", "utf8");
    gitCommitAll(fx.root, "feat: commit while paused");
    const countBeforePausedActivity = settledEvents.length;
    handle.notifySweepActivity?.(fx.root);
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(
      settledEvents.length,
      countBeforePausedActivity,
      "no automatic idle sweep may run while Auto-review finished chats is OFF",
    );

    // 5. Toggle back ON -> `Sweeper · Auto` restored.
    await handle.service["ai.updateGlobalSettings"]({ autoReviewFinishedChats: true }, {});
    const catchUpRestored = await handle.service["telemetry.catchUp"](
      { workspacePath: fx.root },
      {},
    );
    assert.equal(catchUpRestored.sweeperSchedule?.localScheduleLabel, "Auto");
    assert.equal(catchUpRestored.sweeperSchedule?.scheduled, true);
  });

  it("cancels pending coordinator timers cleanly on close()", () => {
    let calls = 0;
    const coord = createAutoSweepCoordinator({
      options: { enabled: true, bootSettleMs: 50, quietSettleMs: 50 },
      isAutoReviewEnabled: () => true,
      runSweep: async () => {
        calls += 1;
      },
    });
    coord.scheduleOnOpen("/nonexistent/vault");
    coord.notifyActivity("/nonexistent/vault");
    coord.close();
    assert.equal(coord.isActive(), false);
    assert.equal(calls, 0);
  });
});

describe("D023 §6: Plane A host-agent CLI recursion sentinel & GUI PATH fallback", () => {
  it("injects WIKIWIZ_SWEEP_SUBPROCESS=1 into child env and resolves binaries in ~/.local/bin with includeStandardGuiBins", async (t) => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-guibin-")));
    t.after(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const localBin = path.join(tmp, ".local", "bin");
    fs.mkdirSync(localBin, { recursive: true });
    const fakeCli = path.join(localBin, "claude");
    fs.writeFileSync(fakeCli, "#!/bin/sh\necho ok\n", { mode: 0o755 });

    const minimalEnv: NodeJS.ProcessEnv = { HOME: tmp, PATH: "/usr/bin:/bin" };
    assert.equal(resolveBinaryPath("claude", minimalEnv, "darwin"), null);
    assert.equal(
      resolveBinaryPath("claude", minimalEnv, "darwin", { includeStandardGuiBins: true }),
      fakeCli,
    );

    let capturedEnv: NodeJS.ProcessEnv | undefined;
    const adapter = createHostAgentCliAdapter({
      spec: {
        kind: "claude-code",
        label: "Claude Code CLI",
        binary: "claude",
        args: ["-p", "--output-format", "json"],
      },
      env: minimalEnv,
      runCommand: async (input) => {
        capturedEnv = input.env;
        return { exitCode: 0, stdout: '{"ok":true}', stderr: "", timedOut: false };
      },
    });

    await adapter.complete({
      purpose: "harvester-synthesis",
      system: "sys",
      user: "user",
      maxTokens: 64,
      temperature: 0,
    });
    assert.equal(capturedEnv?.[WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR], "1");
  });
});
