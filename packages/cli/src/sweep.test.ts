/**
 * Live CLI & Layer B hook automation tests for `wikiwiz sweep`, `wikiwiz hook stop`, and
 * `wikiwiz distill` (`D023` §6, `D014`, `D015`).
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { encodeClaudeProjectKey } from "@wikiwiz/core";
import {
  AUTO_SWEEP_IN_SESSION_COOLDOWN_MS,
  AUTO_SWEEP_SESSION_END_COOLDOWN_MS,
  WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR,
  createGlobalAiSettingsStore,
  deriveManagedVaultPath,
  resolveCanonicalProjectRoot,
  writeStorageBindings,
  writeWorkspaceRegistry,
} from "@wikiwiz/runtime";

import { runDistillCommand } from "./commands/distill.js";
import { runHookCommand } from "./commands/hook.js";
import { runSweepCommand } from "./commands/sweep.js";
import type { SpawnDetachedBackgroundSweepInput, SweepCommandReport } from "./commands/sweep.js";
import type { CliStreams } from "./streams.js";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

function gitCommitAll(dir: string, message: string): string {
  execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=Sweep CLI Test",
      "-c",
      "user.email=sweep-cli@example.invalid",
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

function makeMemoryStreams(cwd: string): {
  readonly io: CliStreams;
  readonly stdout: () => string;
  readonly stderr: () => string;
} {
  let out = "";
  let err = "";
  return {
    io: {
      cwd,
      stdout: {
        write(chunk: string) {
          out += chunk;
          return true;
        },
      },
      stderr: {
        write(chunk: string) {
          err += chunk;
          return true;
        },
      },
    },
    stdout: () => out,
    stderr: () => err,
  };
}

function seedVaultFixture(t: TestContext): {
  readonly base: string;
  readonly vaultDir: string;
  readonly userHome: string;
  readonly wikiwizHome: string;
  readonly env: NodeJS.ProcessEnv;
} {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-cli-sweep-")));
  const vaultDir = path.join(base, "vault");
  const userHome = path.join(base, "home");
  const wikiwizHome = path.join(userHome, ".wikiwiz");
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(vaultDir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, "wiki", "home"), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, "wiki", "notes"), { recursive: true });
  fs.mkdirSync(wikiwizHome, { recursive: true });

  fs.writeFileSync(
    path.join(vaultDir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: cli-sweep-fixture",
      "  name: CLI Sweep Fixture",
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
    path.join(vaultDir, ".gitignore"),
    [".wikiwiz/*.sqlite", ".wikiwiz/*.sqlite-shm", ".wikiwiz/*.sqlite-wal", ""].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(vaultDir, "wiki", "home", "home.md"),
    "---\nid: home\ntype: home\nstatus: active-truth\nowners: [john]\nscopes:\n  - domain:fixture\n---\n# Home\nBaseline.\n",
    "utf8",
  );
  execFileSync("git", ["init", "-q", "-b", "main", vaultDir], { encoding: "utf8" });
  gitCommitAll(vaultDir, "seed vault");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: userHome,
    WIKIWIZ_HOME: wikiwizHome,
    WIKIWIZ_DISABLE_OS_KEYCHAIN: "1",
    WIKIWIZ_DISABLE_HOST_AGENT_CLI: "1",
  };
  delete env[WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR];
  delete env["WIKIWIZ_NO_BACKGROUND_SWEEP"];
  return { base, vaultDir, userHome, wikiwizHome, env };
}

function seedManagedSeparateFixture(t: TestContext): {
  readonly base: string;
  readonly codeRepo: string;
  readonly managedVault: string;
  readonly userHome: string;
  readonly wikiwizHome: string;
  readonly env: NodeJS.ProcessEnv;
} {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-cli-managed-")));
  const codeRepo = path.join(base, "code-repo");
  const userHome = path.join(base, "home");
  const wikiwizHome = path.join(userHome, ".wikiwiz");
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  fs.mkdirSync(codeRepo, { recursive: true });
  fs.mkdirSync(wikiwizHome, { recursive: true });
  fs.writeFileSync(path.join(codeRepo, "README.md"), "# Code Repo\n", "utf8");
  execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
  gitCommitAll(codeRepo, "seed code repo");

  const canonical = resolveCanonicalProjectRoot(codeRepo);
  const managedVault = deriveManagedVaultPath(
    canonical.projectRoot,
    "cli-managed-sweep",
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
      "  id: cli-managed-sweep",
      "  name: CLI Managed Sweep",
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
    "---\nid: home\ntype: home\nstatus: active-truth\nowners: [john]\nscopes:\n  - domain:managed\n---\n# Home\nManaged baseline.\n",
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
          workspaceId: "cli-managed-sweep",
          workspaceName: "CLI Managed Sweep",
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
    ...process.env,
    HOME: userHome,
    WIKIWIZ_HOME: wikiwizHome,
    WIKIWIZ_DISABLE_OS_KEYCHAIN: "1",
    WIKIWIZ_DISABLE_HOST_AGENT_CLI: "1",
  };
  delete env[WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR];
  delete env["WIKIWIZ_NO_BACKGROUND_SWEEP"];
  return { base, codeRepo, managedVault, userHome, wikiwizHome, env };
}

describe("wikiwiz sweep CLI (live entrypoint + cooldown + managed-separate)", () => {
  it("runs full Sweeper via real child process, honors --if-dirty cooldowns, --background, and --all-registered", async (t) => {
    const fx = seedVaultFixture(t);

    // 1. Live subprocess execution (`node dist/index.js sweep --workspace ... --json`).
    const child = spawnSync(
      process.execPath,
      [CLI_PATH, "sweep", "--workspace", fx.vaultDir, "--no-linear", "--json"],
      { encoding: "utf8", env: fx.env },
    );
    assert.equal(child.status, 0, `expected exit 0, stderr=${child.stderr}`);
    const firstReport = JSON.parse(child.stdout) as SweepCommandReport;
    assert.equal(firstReport.workspaces.length, 1);
    assert.equal(firstReport.workspaces[0]?.executed, true);
    assert.equal(firstReport.workspaces[0]?.skipped, false);
    assert.ok(firstReport.workspaces[0]?.report !== undefined);

    // 2. Immediate `--if-dirty --trigger idle` skips due to 30m cooldown.
    const streamsCooldown = makeMemoryStreams(fx.vaultDir);
    const codeCooldown = await runSweepCommand(
      ["--workspace", fx.vaultDir, "--trigger", "idle", "--if-dirty", "--no-linear", "--json"],
      streamsCooldown.io,
      { env: fx.env, homeDir: fx.wikiwizHome },
    );
    assert.equal(codeCooldown, 0);
    const cooldownReport = JSON.parse(streamsCooldown.stdout()) as SweepCommandReport;
    assert.equal(cooldownReport.workspaces[0]?.skipped, true);
    assert.equal(cooldownReport.workspaces[0]?.skipReason, "cooldown-active");

    // 3. Past 30m cooldown with no changes -> skips as `not-dirty`.
    const futureCleanMs = Date.now() + AUTO_SWEEP_IN_SESSION_COOLDOWN_MS + 60_000;
    const streamsClean = makeMemoryStreams(fx.vaultDir);
    const codeClean = await runSweepCommand(
      ["--workspace", fx.vaultDir, "--trigger", "idle", "--if-dirty", "--no-linear", "--json"],
      streamsClean.io,
      { env: fx.env, homeDir: fx.wikiwizHome, nowMs: futureCleanMs },
    );
    assert.equal(codeClean, 0);
    const cleanReport = JSON.parse(streamsClean.stdout()) as SweepCommandReport;
    assert.equal(cleanReport.workspaces[0]?.skipped, true);
    assert.equal(cleanReport.workspaces[0]?.skipReason, "not-dirty");

    // 4. Add a new commit: at +15m, `session-end` (10m cooldown) executes!
    fs.writeFileSync(path.join(fx.vaultDir, "feature.ts"), "export const f = 1;\n", "utf8");
    gitCommitAll(fx.vaultDir, "feat: add feature.ts");
    const future15mMs = Date.now() + AUTO_SWEEP_SESSION_END_COOLDOWN_MS + 5 * 60 * 1000;
    const streamsSessionEnd = makeMemoryStreams(fx.vaultDir);
    const codeSessionEnd = await runSweepCommand(
      [
        "--workspace",
        fx.vaultDir,
        "--trigger",
        "session-end",
        "--if-dirty",
        "--no-linear",
        "--json",
      ],
      streamsSessionEnd.io,
      { env: fx.env, homeDir: fx.wikiwizHome, nowMs: future15mMs },
    );
    assert.equal(codeSessionEnd, 0);
    const sessionEndReport = JSON.parse(streamsSessionEnd.stdout()) as SweepCommandReport;
    assert.equal(sessionEndReport.workspaces[0]?.executed, true);
    assert.ok(sessionEndReport.workspaces[0]?.dirtyReasons.includes("new-commits"));

    // 5. `--background` on an uninitialized directory exits 0 quietly.
    const emptyDir = path.join(fx.base, "not-a-vault");
    fs.mkdirSync(emptyDir, { recursive: true });
    const streamsBg = makeMemoryStreams(emptyDir);
    const codeBg = await runSweepCommand(
      ["--workspace", emptyDir, "--background", "--trigger", "idle"],
      streamsBg.io,
      { env: fx.env, homeDir: fx.wikiwizHome },
    );
    assert.equal(codeBg, 0);
    assert.equal(streamsBg.stderr(), "");

    // 6. `--all-registered` reads custom registry.json and sweeps registered workspaces.
    const registryPath = path.join(fx.wikiwizHome, "registry.json");
    writeWorkspaceRegistry(
      {
        version: 1,
        silos: [],
        collections: [],
        workspaces: [
          {
            workspacePath: fx.vaultDir,
            workspaceId: "cli-sweep-fixture",
            siloId: "default",
            name: "CLI Sweep Fixture",
            updatedAt: "2026-12-29T12:00:00.000Z",
          },
        ],
      },
      registryPath,
    );
    const streamsAll = makeMemoryStreams(fx.base);
    const codeAll = await runSweepCommand(
      ["--all-registered", "--registry", registryPath, "--no-linear", "--json"],
      streamsAll.io,
      { env: fx.env, homeDir: fx.wikiwizHome },
    );
    assert.equal(codeAll, 0);
    const allReport = JSON.parse(streamsAll.stdout()) as SweepCommandReport;
    assert.equal(allReport.workspaces.length, 1);
    assert.equal(allReport.workspaces[0]?.executed, true);
  });

  it("sweeps managed-separate vaults when invoked against the code repository path", async (t) => {
    const fx = seedManagedSeparateFixture(t);
    const streams = makeMemoryStreams(fx.codeRepo);
    const exitCode = await runSweepCommand(
      ["--workspace", fx.codeRepo, "--no-linear", "--json"],
      streams.io,
      { env: fx.env, homeDir: fx.wikiwizHome },
    );
    assert.equal(exitCode, 0, streams.stderr());
    const report = JSON.parse(streams.stdout()) as SweepCommandReport;
    assert.equal(report.workspaces[0]?.executed, true);
    assert.equal(report.workspaces[0]?.vaultRoot, fx.managedVault);
    assert.equal(report.workspaces[0]?.projectRoot, fx.codeRepo);
  });
});

describe("Layer B hooks: Stop & SessionEnd background Sweeper triggers & recursion guard", () => {
  it("wikiwiz hook stop spawns detached sweep on allowed dirty turns, skips when paused, and fails open under WIKIWIZ_SWEEP_SUBPROCESS=1", async (t) => {
    const fx = seedVaultFixture(t);
    const spawns: SpawnDetachedBackgroundSweepInput[] = [];
    const payload = JSON.stringify({
      session_id: "stop-sess-1",
      cwd: fx.vaultDir,
      hook_event_name: "Stop",
    });

    // 1. Clean allow on an unswept (dirty) vault -> spawns detached `stop-hook` sweep once.
    const s1 = makeMemoryStreams(fx.vaultDir);
    const c1 = await runHookCommand(["stop", "--harness", "claude-code", "--workspace", fx.vaultDir], s1.io, {
      stdin: Readable.from([payload]),
      env: fx.env,
      spawnBackgroundSweep: (input) => {
        spawns.push(input);
        return true;
      },
    });
    assert.equal(c1, 0);
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0]?.trigger, "stop-hook");
    assert.equal(spawns[0]?.workspacePath, fx.vaultDir);

    // 2. When `autoReviewFinishedChats` is OFF -> 0 spawns.
    const globalStore = createGlobalAiSettingsStore({ homeDir: fx.wikiwizHome, env: fx.env });
    await globalStore.update({ autoReviewFinishedChats: false });
    const s2 = makeMemoryStreams(fx.vaultDir);
    const c2 = await runHookCommand(["stop", "--harness", "claude-code", "--workspace", fx.vaultDir], s2.io, {
      stdin: Readable.from([payload]),
      env: fx.env,
      spawnBackgroundSweep: (input) => {
        spawns.push(input);
        return true;
      },
    });
    assert.equal(c2, 0);
    assert.equal(spawns.length, 1);
    await globalStore.update({ autoReviewFinishedChats: true });

    // 3. Under `WIKIWIZ_SWEEP_SUBPROCESS=1`, ALL 4 hooks fail open immediately with zero spawns.
    const subEnv = { ...fx.env, [WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR]: "1" };
    for (const subcmd of ["pre-tool-use", "session-start", "post-tool-use", "stop"] as const) {
      const sSub = makeMemoryStreams(fx.vaultDir);
      const codeSub = await runHookCommand(
        [subcmd, "--harness", "claude-code", "--workspace", fx.vaultDir],
        sSub.io,
        {
          stdin: Readable.from([payload]),
          env: subEnv,
          spawnBackgroundSweep: (input) => {
            spawns.push(input);
            return true;
          },
        },
      );
      assert.equal(codeSub, 0, `${subcmd} must exit 0 under WIKIWIZ_SWEEP_SUBPROCESS=1`);
      const trimmed = sSub.stdout().trim();
      assert.ok(
        trimmed === "" || trimmed === "{}",
        `${subcmd} must emit silent allow ("" or "{}") under sweep subprocess, got: ${JSON.stringify(trimmed)}`,
      );
    }
    assert.equal(spawns.length, 1);
  });

  it("wikiwiz distill resolves managed-separate vaults, spawns detached session-end sweep, and no-ops under WIKIWIZ_SWEEP_SUBPROCESS=1", async (t) => {
    const fx = seedManagedSeparateFixture(t);

    // Seed a Claude Code transcript tied to the code repo under isolated `HOME`.
    const claudeProjDir = path.join(
      fx.userHome,
      ".claude",
      "projects",
      encodeClaudeProjectKey(fx.codeRepo),
    );
    fs.mkdirSync(claudeProjDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeProjDir, "sess-managed.jsonl"),
      [
        JSON.stringify({
          type: "user",
          cwd: fx.codeRepo,
          timestamp: "2026-12-29T12:10:00.000Z",
          message: { role: "user", content: "Never ship debug keys to prod." },
        }),
        JSON.stringify({
          type: "assistant",
          cwd: fx.codeRepo,
          timestamp: "2026-12-29T12:10:05.000Z",
          message: { role: "assistant", content: "Confirmed: debug keys remain local-only." },
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    const spawns: SpawnDetachedBackgroundSweepInput[] = [];
    const s1 = makeMemoryStreams(fx.codeRepo);
    const code1 = await runDistillCommand(
      ["--harness", "claude-code", "--workspace", fx.codeRepo],
      s1.io,
      {
        env: fx.env,
        spawnBackgroundSweep: (input) => {
          spawns.push(input);
          return true;
        },
      },
    );
    assert.equal(code1, 0, s1.stderr());
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0]?.trigger, "session-end");
    assert.equal(spawns[0]?.workspacePath, fx.managedVault);

    // `--dry-run` never spawns a background sweep.
    const sDry = makeMemoryStreams(fx.codeRepo);
    const codeDry = await runDistillCommand(
      ["--harness", "claude-code", "--workspace", fx.codeRepo, "--dry-run"],
      sDry.io,
      {
        env: fx.env,
        spawnBackgroundSweep: (input) => {
          spawns.push(input);
          return true;
        },
      },
    );
    assert.equal(codeDry, 0);
    assert.equal(spawns.length, 1);

    // `WIKIWIZ_SWEEP_SUBPROCESS=1` short-circuits immediately with 0 spawns.
    const sSub = makeMemoryStreams(fx.codeRepo);
    const codeSub = await runDistillCommand(
      ["--harness", "claude-code", "--workspace", fx.codeRepo],
      sSub.io,
      {
        env: { ...fx.env, [WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR]: "1" },
        spawnBackgroundSweep: (input) => {
          spawns.push(input);
          return true;
        },
      },
    );
    assert.equal(codeSub, 0);
    assert.equal(spawns.length, 1);
  });
});
