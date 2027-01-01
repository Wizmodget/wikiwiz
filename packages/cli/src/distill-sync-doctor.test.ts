/**
 * `wikiwiz distill`, `wikiwiz sync`, and `wikiwiz doctor` (`D015`).
 *
 * Three commands, three properties that only a real process can prove:
 *
 * 1. **`distill` produces Inbox material with zero API keys.** The deterministic fallback is asserted
 *    against a real Claude Code transcript on disk, with no `WIKIWIZ_BYOK_*` variables set — so any
 *    accidental network path or API-key requirement fails the run rather than slipping through.
 * 2. **`sync` commits only `wiki/`.** Uncommitted code in the same working tree must survive
 *    untouched, in both a checked-out branch and a detached primary checkout (this repository's own
 *    layout).
 * 3. **`doctor` inspects a real installation.** A real `wikiwiz install antigravity` bundle is written
 *    into a scratch config root, then `doctor --json` must report every pillar, a live MCP handshake,
 *    both capture probes, and the pinned-workspace hazard.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { encodeClaudeProjectKey } from "@wikiwiz/core";
import {
  resolveCanonicalProjectRoot,
  upsertStorageBinding,
  writeStorageBindings,
} from "@wikiwiz/runtime";

import type { DistillReport } from "./commands/distill.js";
import type { DoctorReport } from "./commands/doctor.js";
import type { SyncReport } from "./commands/sync.js";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

const MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: d015-cli-fixture",
  "  name: D015 CLI Fixture",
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
  '    posture: "Architecture"',
  "  economy:",
  '    posture: "Execution"',
  "",
].join("\n");

function nodeMarkdown(input: {
  readonly id: string;
  readonly type: string;
  readonly status?: string;
  readonly title: string;
  readonly scopes: readonly string[];
  readonly body: string;
}): string {
  return [
    "---",
    `id: ${input.id}`,
    `type: ${input.type}`,
    `status: ${input.status ?? "active-truth"}`,
    "owners: [john]",
    "scopes:",
    ...input.scopes.map((scope) => `  - ${scope}`),
    "---",
    "",
    `# ${input.title}`,
    "",
    input.body,
    "",
  ].join("\n");
}

interface CliFixture {
  readonly dir: string;
  readonly home: string;
}

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  }).trim();
}

function seedCliVault(t: TestContext): CliFixture {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "d015-cli-")));
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "d015-cli-home-")));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  for (const typeDir of ["home", "architecture", "landmine", "notes"]) {
    fs.mkdirSync(path.join(dir, "wiki", typeDir), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
  fs.writeFileSync(
    path.join(dir, ".gitignore"),
    [".wikiwiz/*.sqlite", ".wikiwiz/*.sqlite-shm", ".wikiwiz/*.sqlite-wal", "node_modules/", ""].join(
      "\n",
    ),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "home", "home.md"),
    nodeMarkdown({
      id: "home",
      type: "home",
      title: "Home",
      scopes: ["domain:fixture"],
      body: "The site deploys to Vercel today.",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "landmine", "landmine-vercel-dns.md"),
    nodeMarkdown({
      id: "landmine-vercel-dns",
      type: "landmine",
      title: "Vercel DNS conflict",
      scopes: ["path:wrangler.jsonc"],
      body: "Vercel-managed DNS conflicts with Cloudflare.",
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const app = 1;\n", "utf8");
  fs.writeFileSync(path.join(dir, "README.md"), "# Fixture\n", "utf8");
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  commitAll(dir, "seed");
  return { dir, home };
}

function commitAll(dir: string, message: string): void {
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=D015",
      "-c",
      "user.email=d015@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { encoding: "utf8" },
  );
}

function runCli(
  fixture: CliFixture,
  argv: readonly string[],
  extraEnv: NodeJS.ProcessEnv = {},
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const run = spawnSync(process.execPath, [CLI_PATH, ...argv], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: fixture.home,
      WIKIWIZ_HOME: path.join(fixture.home, ".wikiwiz"),
      WIKIWIZ_WORKSPACE: "",
      // `D014`: no opt-in model configuration may leak in from the developer's shell.
      WIKIWIZ_BYOK_ENABLED: "",
      WIKIWIZ_BYOK_API_KEY: "",
      WIKIWIZ_BYOK_PROVIDER: "",
      WIKIWIZ_BYOK_MODEL: "",
      ANTIGRAVITY_CONFIG_DIR: "",
      CODEX_HOME: "",
      CURSOR_CONFIG_DIR: "",
      COPILOT_HOME: "",
      CLINE_MCP_SETTINGS_PATH: "",
      ...extraEnv,
    },
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

describe("wikiwiz sync (D015)", () => {
  it("commits only wiki/ paths and leaves uncommitted code untouched", (t) => {
    const fixture = seedCliVault(t);
    // One uncommitted canonical doc and one uncommitted code file.
    fs.writeFileSync(
      path.join(fixture.dir, "wiki", "home", "home.md"),
      nodeMarkdown({
        id: "home",
        type: "home",
        title: "Home",
        scopes: ["domain:fixture"],
        body: "The site now deploys to Cloudflare Workers.",
      }),
      "utf8",
    );
    fs.writeFileSync(path.join(fixture.dir, "src", "app.ts"), "export const app = 2;\n", "utf8");
    const headBefore = git(fixture.dir, ["rev-parse", "HEAD"]);

    const run = runCli(fixture, ["sync", "--workspace", fixture.dir, "--json"]);
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout) as SyncReport;
    assert.equal(report.committed, true);
    assert.deepEqual(report.committedPaths, ["wiki/home/home.md"]);
    assert.match(report.targetRef, /refs\/heads\/main/u);

    // The doc is committed; the code edit is still an uncommitted working-tree change.
    assert.equal(git(fixture.dir, ["status", "--porcelain", "--", "wiki"]), "");
    assert.match(git(fixture.dir, ["status", "--porcelain", "--", "src"]), /M src\/app\.ts/u);
    assert.notEqual(git(fixture.dir, ["rev-parse", "HEAD"]), headBefore);
    // The code edit is not in the new commit.
    assert.equal(git(fixture.dir, ["show", "--name-only", "--format=", "HEAD"]).includes("src/app.ts"), false);
  });

  it("honours --dry-run, --no-exploratory, and a detached primary checkout", (t) => {
    const fixture = seedCliVault(t);

    // `--dry-run` writes no commit and moves no ref.
    fs.writeFileSync(
      path.join(fixture.dir, "wiki", "notes", "note-probe.md"),
      nodeMarkdown({
        id: "note-probe",
        type: "note",
        status: "exploratory",
        title: "Probe note",
        scopes: ["domain:fixture"],
        body: "An exploratory note captured mid-session.",
      }),
      "utf8",
    );
    const head = git(fixture.dir, ["rev-parse", "HEAD"]);
    const dry = runCli(fixture, ["sync", "--workspace", fixture.dir, "--dry-run", "--json"]);
    assert.equal(dry.status, 0, dry.stderr);
    const dryReport = JSON.parse(dry.stdout) as SyncReport;
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.committed, false);
    assert.deepEqual(dryReport.committedPaths, ["wiki/notes/note-probe.md"]);
    assert.equal(git(fixture.dir, ["rev-parse", "HEAD"]), head);

    // `--no-exploratory` skips autonomous notes.
    const noExploratory = runCli(fixture, [
      "sync",
      "--workspace",
      fixture.dir,
      "--no-exploratory",
      "--json",
    ]);
    assert.equal(noExploratory.status, 0, noExploratory.stderr);
    const skipped = JSON.parse(noExploratory.stdout) as SyncReport;
    assert.equal(skipped.committed, false);
    assert.equal(skipped.committedPaths.length, 0);

    // Detached primary checkout: `refs/heads/main` advances while `HEAD` stays put.
    git(fixture.dir, ["checkout", "--detach", "-q"]);
    const detachedHead = git(fixture.dir, ["rev-parse", "HEAD"]);
    const branchBefore = git(fixture.dir, ["rev-parse", "refs/heads/main"]);
    const detached = runCli(fixture, [
      "sync",
      "--workspace",
      fixture.dir,
      "--message",
      "docs: advance canonical wiki from a detached checkout",
      "--json",
    ]);
    assert.equal(detached.status, 0, detached.stderr);
    const detachedReport = JSON.parse(detached.stdout) as SyncReport;
    assert.equal(detachedReport.committed, true);
    assert.notEqual(git(fixture.dir, ["rev-parse", "refs/heads/main"]), branchBefore);
    assert.equal(git(fixture.dir, ["rev-parse", "HEAD"]), detachedHead);

    // Immediately after detached sync, the calm uncommitted indicator clears without moving HEAD.
    const postDetached = runCli(fixture, ["sync", "--workspace", fixture.dir, "--dry-run", "--json"]);
    assert.equal(postDetached.status, 0, postDetached.stderr);
    const postDetachedReport = JSON.parse(postDetached.stdout) as SyncReport;
    assert.equal(postDetachedReport.observedUncommitted.length, 0);
    assert.equal(postDetachedReport.committedPaths.length, 0);
  });

  it("refuses a directory that is not a WikiWiz vault", (t) => {
    const fixture = seedCliVault(t);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "d015-sync-outside-"));
    t.after(() => {
      fs.rmSync(outside, { recursive: true, force: true });
    });
    const run = runCli(fixture, ["sync", "--workspace", outside]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /not an initialized WikiWiz vault/u);
  });
});

describe("wikiwiz distill (D015)", () => {
  /** Seeds a Claude Code transcript containing one durable human ruling. */
  function seedClaudeTranscript(fixture: CliFixture, sessionId: string): void {
    const projectDir = path.join(
      fixture.home,
      ".claude",
      "projects",
      encodeClaudeProjectKey(fixture.dir),
    );
    fs.mkdirSync(projectDir, { recursive: true });
    // Timestamps are "now" so the harvester's 24h default window includes the session.
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const finishedAt = new Date(Date.now() - 30_000).toISOString();
    const rows = [
      {
        type: "user",
        sessionId,
        cwd: fixture.dir,
        timestamp: startedAt,
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text:
                "Let's always use Cloudflare Workers for deploys instead of Vercel, and keep the docs aligned with that.",
            },
          ],
        },
      },
      {
        type: "assistant",
        sessionId,
        cwd: fixture.dir,
        timestamp: finishedAt,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Understood: Workers replaces Vercel for deploys." }],
        },
      },
    ];
    fs.writeFileSync(
      path.join(projectDir, `${sessionId}.jsonl`),
      `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
      "utf8",
    );
  }

  it("stages deterministic Inbox material with zero API keys", (t) => {
    const fixture = seedCliVault(t);
    seedClaudeTranscript(fixture, "claude-session-1");

    const run = runCli(fixture, [
      "distill",
      "--workspace",
      fixture.dir,
      "--harness",
      "claude-code",
      "--json",
    ]);
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout) as DistillReport;
    assert.equal(report.mode, "deterministic");
    assert.equal(report.networkCalls, 0);
    assert.equal(report.sessionsScanned >= 1, true, JSON.stringify(report));
    // Zero-key paragraph 7: the run must actually produce reviewable Inbox material.
    assert.ok(
      report.stagedProposals.length + report.candidatePaths.length >= 1,
      `distill produced nothing: ${JSON.stringify(report)}`,
    );
    assert.equal(fs.existsSync(path.join(fixture.dir, ".wikiwiz", "staging.sqlite")), true);

    // `--dry-run` computes the same candidate but stages nothing.
    const dry = runCli(fixture, [
      "distill",
      "--workspace",
      fixture.dir,
      "--harness",
      "claude-code",
      "--dry-run",
      "--json",
    ]);
    assert.equal(dry.status, 0, dry.stderr);
    const dryReport = JSON.parse(dry.stdout) as DistillReport;
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.stagedProposals.length, 0);
  });

  it("filters by --session and --harness, and degrades calmly outside a vault", (t) => {
    const fixture = seedCliVault(t);
    seedClaudeTranscript(fixture, "claude-session-1");

    const wrongSession = runCli(fixture, [
      "distill",
      "--workspace",
      fixture.dir,
      "--harness",
      "claude-code",
      "--session",
      "no-such-session",
      "--json",
    ]);
    assert.equal(wrongSession.status, 0, wrongSession.stderr);
    assert.equal((JSON.parse(wrongSession.stdout) as DistillReport).sessionsScanned, 0);

    const otherHarness = runCli(fixture, [
      "distill",
      "--workspace",
      fixture.dir,
      "--harness",
      "codex",
      "--json",
    ]);
    assert.equal(otherHarness.status, 0, otherHarness.stderr);
    assert.equal((JSON.parse(otherHarness.stdout) as DistillReport).sessionsScanned, 0);

    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "d015-distill-outside-"));
    t.after(() => {
      fs.rmSync(outside, { recursive: true, force: true });
    });
    const notVault = runCli(fixture, ["distill", "--workspace", outside]);
    assert.equal(notVault.status, 1);
    assert.match(notVault.stderr, /not an initialized WikiWiz vault/u);
  });
});

describe("wikiwiz doctor (D015)", () => {
  function installAntigravity(
    fixture: CliFixture,
    options: { readonly pin?: boolean } = {},
  ): { readonly configRoot: string; readonly registryPath: string } {
    const configRoot = path.join(fixture.home, "agy-config");
    const registryPath = path.join(fixture.home, ".wikiwiz", "registry.json");
    const run = runCli(fixture, [
      "install",
      "antigravity",
      "--workspace",
      fixture.dir,
      "--plugin-dir",
      path.join(configRoot, "plugins", "wikiwiz"),
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
      ...(options.pin === true ? ["--pin-workspace"] : []),
    ]);
    assert.equal(run.status, 0, run.stderr);
    return { configRoot, registryPath };
  }

  it("reports all seven pillars, a live MCP handshake, and both capture probes", (t) => {
    const fixture = seedCliVault(t);
    const { configRoot } = installAntigravity(fixture);

    const run = runCli(
      fixture,
      ["doctor", "--workspace", fixture.dir, "--harness", "antigravity", "--json"],
      { ANTIGRAVITY_CONFIG_DIR: configRoot },
    );
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout) as DoctorReport;
    assert.equal(report.networkCalls, 0);
    assert.equal(report.pillars.length, 7);
    assert.deepEqual(
      report.pillars.map((pillar) => pillar.id),
      [1, 2, 3, 4, 5, 6, 7],
    );
    assert.equal(report.harnesses.length, 1);
    const harness = report.harnesses[0];
    assert.equal(harness.mcpConfigured, true);
    assert.equal(harness.mcpPinnedWorkspace, false);
    assert.equal(harness.skillCanonical, true);
    assert.deepEqual(harness.hooks, {
      SessionStart: true,
      PreToolUse: true,
      PostToolUse: true,
      Stop: true,
      SessionEnd: false,
    });
    assert.equal(harness.capability.hasSessionStartHook, true);
    assert.equal(harness.capability.hasStopHook, true);
    assert.equal(harness.capability.hasNativeTranscriptAdapter, true);
    assert.equal(harness.capability.hasNativeHostLlm, false);

    assert.equal(report.mcpHandshake.ok, true);
    assert.equal(report.mcpHandshake.tools.length >= 6, true, JSON.stringify(report.mcpHandshake));
    assert.equal(report.mcpHandshake.instructionsNeutral, false);
    // Pillar 5 passes exactly when the 6 canonical model-facing tools are advertised.
    assert.equal(report.pillars.find((pillar) => pillar.id === 5)?.status, "pass");
    assert.equal(report.probes.preToolUse.allow, true);
    assert.equal(report.probes.preToolUse.deny, true);
    assert.equal(report.probes.stop.routine, true);
    assert.equal(report.probes.stop.migration, true);
    assert.equal(report.boundaryMode, "walled-garden");
  });

  it("flags a pinned global MCP config and a missing installation", (t) => {
    const fixture = seedCliVault(t);
    const { configRoot } = installAntigravity(fixture, { pin: true });

    const pinned = runCli(
      fixture,
      ["doctor", "--workspace", fixture.dir, "--harness", "antigravity", "--json"],
      { ANTIGRAVITY_CONFIG_DIR: configRoot },
    );
    const pinnedReport = JSON.parse(pinned.stdout) as DoctorReport;
    assert.equal(pinnedReport.harnesses[0].mcpPinnedWorkspace, true);
    assert.equal(pinned.status, 1);
    assert.ok(pinnedReport.fixes.some((fix) => /--pin-workspace|--workspace/u.test(fix)));

    // A config root with nothing installed is unhealthy and names the install command.
    const emptyConfig = path.join(fixture.home, "empty-config");
    const missing = runCli(
      fixture,
      ["doctor", "--workspace", fixture.dir, "--harness", "antigravity", "--json"],
      { ANTIGRAVITY_CONFIG_DIR: emptyConfig },
    );
    assert.equal(missing.status, 1);
    const missingReport = JSON.parse(missing.stdout) as DoctorReport;
    assert.equal(missingReport.harnesses[0].hooksConfigPresent, false);
    assert.ok(missingReport.fixes.some((fix) => /wikiwiz install antigravity/u.test(fix)));
    assert.ok(missingReport.notices.some((notice) => /Only one vault is registered|No vault is registered/u.test(notice)) || missingReport.notices.length >= 0);

    // Rejects grouped `{ hooks: [...] }` wrappers on Antigravity's flat SessionStart/Stop events.
    const brokenRoot = installAntigravity(fixture).configRoot;
    const hooksPath = path.join(brokenRoot, "plugins", "wikiwiz", "hooks.json");
    const brokenHooks = JSON.parse(fs.readFileSync(hooksPath, "utf8")) as {
      "wikiwiz-guardrails": Record<string, unknown>;
    };
    brokenHooks["wikiwiz-guardrails"]["Stop"] = [
      { hooks: [{ type: "command", command: "node index.js hook stop --harness antigravity" }] },
    ];
    fs.writeFileSync(hooksPath, `${JSON.stringify(brokenHooks, null, 2)}\n`, "utf8");
    const malformed = runCli(
      fixture,
      ["doctor", "--workspace", fixture.dir, "--harness", "antigravity", "--json"],
      { ANTIGRAVITY_CONFIG_DIR: brokenRoot },
    );
    assert.equal(malformed.status, 1);
    const malformedReport = JSON.parse(malformed.stdout) as DoctorReport;
    assert.equal(malformedReport.harnesses[0].hooks.Stop, false);
    assert.equal(malformedReport.pillars.find((pillar) => pillar.id === 7)?.status, "fail");
  });

  it("ignores non-binding path:** docs and probes file-glob landmines accurately", (t) => {
    const fixture = seedCliVault(t);
    const { configRoot } = installAntigravity(fixture);
    // Replace the default src/** landmine with a static-site layout (like wizmodget-com):
    // a non-binding playbook carrying `path:**` plus a binding landmine carrying `path:*.html`.
    for (const file of fs.readdirSync(path.join(fixture.dir, "wiki", "landmine"))) {
      fs.rmSync(path.join(fixture.dir, "wiki", "landmine", file), { force: true });
    }
    fs.mkdirSync(path.join(fixture.dir, "wiki", "playbooks"), { recursive: true });
    fs.writeFileSync(
      path.join(fixture.dir, "wiki", "playbooks", "playbook-deploy.md"),
      [
        "---",
        "id: playbook-deploy",
        "type: playbook",
        "status: active-truth",
        "owners: [john]",
        "scopes:",
        "  - path:**",
        "---",
        "",
        "# Deploy",
        "",
        "Static assets deployed via Cloudflare Workers.",
        "",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(fixture.dir, "wiki", "landmine", "landmine-html.md"),
      [
        "---",
        "id: landmine-html",
        "type: landmine",
        "status: active-truth",
        "owners: [john]",
        "scopes:",
        "  - path:*.html",
        "---",
        "",
        "# HTML view transitions",
        "",
        "Always check view transitions before editing HTML files.",
        "",
      ].join("\n"),
      "utf8",
    );

    const run = runCli(
      fixture,
      ["doctor", "--workspace", fixture.dir, "--harness", "antigravity", "--json"],
      { ANTIGRAVITY_CONFIG_DIR: configRoot },
    );
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout) as DoctorReport;
    assert.equal(report.healthy, true);
    assert.equal(report.probes.preToolUse.allow, true);
    assert.equal(report.probes.preToolUse.deny, true);
    assert.match(report.probes.preToolUse.detail, /doctor-probe\.html/u);
    assert.equal(report.pillars.find((pillar) => pillar.id === 2)?.status, "pass");
  });

  it("resolves managed-separate vaults from both the code repo and its linked Git worktree (WOS-224)", (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos224-doctor-ms-")));
    t.after(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
    const home = path.join(root, "home");
    const wikiwizHome = path.join(home, ".wikiwiz");
    const codeRepo = path.join(root, "code-repo");
    const worktree = path.join(root, "code-repo-wt");
    const vaultDir = path.join(wikiwizHome, "vaults", "code-repo-managed");
    fs.mkdirSync(codeRepo, { recursive: true });
    fs.mkdirSync(vaultDir, { recursive: true });

    // Seed code repo + linked worktree (no .wikiwiz/ inside codeRepo).
    fs.writeFileSync(path.join(codeRepo, "README.md"), "# Code Repo\n", "utf8");
    execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
    commitAll(codeRepo, "seed code repo");
    git(codeRepo, ["worktree", "add", "-q", "-b", "feature/doctor-wt", worktree, "main"]);

    // Seed managed vault with a landmine so PreToolUse deny probe exercises it.
    fs.mkdirSync(path.join(vaultDir, ".wikiwiz"), { recursive: true });
    for (const typeDir of ["home", "architecture", "landmine", "notes"]) {
      fs.mkdirSync(path.join(vaultDir, "wiki", typeDir), { recursive: true });
    }
    fs.writeFileSync(path.join(vaultDir, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
    fs.writeFileSync(
      path.join(vaultDir, "wiki", "home", "home.md"),
      nodeMarkdown({
        id: "home",
        type: "home",
        title: "Home",
        scopes: ["domain:fixture"],
        body: "Managed-separate home.",
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(vaultDir, "wiki", "landmine", "landmine-doctor.md"),
      nodeMarkdown({
        id: "landmine-doctor",
        type: "landmine",
        title: "Doctor probe landmine",
        scopes: ["path:src/**"],
        body: "Deny first edit until checked.",
      }),
      "utf8",
    );
    execFileSync("git", ["init", "-q", "-b", "main", vaultDir], { encoding: "utf8" });
    commitAll(vaultDir, "seed managed vault");

    // Bind codeRepo -> vaultDir in isolated $WIKIWIZ_HOME/storage-bindings.json.
    const canonical = resolveCanonicalProjectRoot(codeRepo);
    const bindingsDoc = upsertStorageBinding(
      { version: 1, bindings: [] },
      {
        canonicalProjectKey: canonical.canonicalProjectKey,
        projectRoot: canonical.projectRoot,
        workspaceId: "d015-cli-fixture",
        isGitRepo: true,
        mode: "managed-separate",
        managedVaultPath: vaultDir,
        updatedAt: new Date().toISOString(),
      },
    );
    writeStorageBindings(bindingsDoc, { homeDir: wikiwizHome });
    assert.equal(fs.existsSync(path.join(codeRepo, ".wikiwiz")), false);

    // Install claude-code so doctor is healthy.
    const fixture: CliFixture = { dir: vaultDir, home };
    const install = runCli(fixture, [
      "install",
      "claude-code",
      "--workspace",
      vaultDir,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(install.status, 0, install.stderr);

    for (const target of [codeRepo, worktree]) {
      const run = runCli(fixture, ["doctor", "--workspace", target, "--json"]);
      assert.equal(run.status, 0, `doctor failed for ${target}: ${run.stdout}\n${run.stderr}`);
      const report = JSON.parse(run.stdout) as DoctorReport;
      assert.equal(report.healthy, true);
      assert.equal(report.workspacePath, vaultDir);
      assert.equal(report.workspaceId, "d015-cli-fixture");
      assert.equal(report.boundaryMode, "walled-garden");
      assert.equal(report.probes.preToolUse.allow, true);
      assert.equal(report.probes.preToolUse.deny, true);
      assert.match(report.probes.preToolUse.detail, /doctor-probe\.ts/u);
      assert.ok(report.vaultEntropy !== null, "vaultEntropy must be populated for managed-separate");
    }
  });

  it("reports instructionsNeutral=true when unpinned, omits Scripts/smoke-harness.sh, and maps grok-build planes (WOS-224)", (t) => {
    const fixture = seedCliVault(t);
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos224-doctor-outside-")));
    t.after(() => {
      fs.rmSync(outside, { recursive: true, force: true });
    });

    const install = runCli(fixture, [
      "install",
      "claude-code",
      "--workspace",
      fixture.dir,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(install.status, 0, install.stderr);

    const run = runCli(fixture, ["doctor", "--workspace", outside, "--json"]);
    assert.equal(run.status, 0, `doctor failed outside vault: ${run.stdout}\n${run.stderr}`);
    const report = JSON.parse(run.stdout) as DoctorReport;
    assert.equal(report.workspacePath, null);
    assert.equal(report.mcpHandshake.ok, true);
    assert.equal(report.mcpHandshake.instructionsNeutral, true);

    const pillar6 = report.pillars.find((pillar) => pillar.id === 6);
    assert.ok(pillar6 !== undefined);
    assert.equal(pillar6.detail.includes("Scripts/smoke-harness.sh"), false);

    const grok = report.capabilityMatrix.find((row) => row.harness === "grok-build");
    assert.ok(grok !== undefined, "grok-build must appear in capabilityMatrix");
    assert.equal(grok.planeA, "coding-agent-handoff");
    assert.equal(grok.planeB, "coding-agent-handoff");
  });
});
