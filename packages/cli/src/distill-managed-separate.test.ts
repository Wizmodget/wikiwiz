/**
 * Live-entrypoint tests for `wikiwiz distill` on `managed-separate` repos and `D023` global AI
 * settings (`WOS-222`).
 *
 * All runs use an isolated temp `WIKIWIZ_HOME` and `WIKIWIZ_DISABLE_OS_KEYCHAIN=1` so developer
 * keychains and real vaults are never touched.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

const MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: wos-222-cli-managed",
  "  name: WOS-222 CLI Managed",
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

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function commitAll(dir: string, message: string): void {
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-222",
      "-c",
      "user.email=wos222@example.invalid",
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

interface ManagedCliFixture {
  readonly home: string;
  readonly wikiwizHome: string;
  readonly codeRepo: string;
  readonly worktree: string;
  readonly vaultDir: string;
}

function seedManagedCliFixture(t: TestContext): ManagedCliFixture {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos222-cli-")));
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  const home = path.join(base, "home");
  const wikiwizHome = path.join(home, ".wikiwiz");
  const codeRepo = path.join(base, "code-repo");
  const worktree = path.join(base, "code-repo-wt");
  const vaultDir = path.join(wikiwizHome, "vaults", "wos-222-cli-managed-12345678");

  // Code repo with zero WikiWiz pointer files.
  fs.mkdirSync(path.join(codeRepo, "src"), { recursive: true });
  fs.writeFileSync(path.join(codeRepo, "src", "app.ts"), "export const app = 1;\n", "utf8");
  fs.writeFileSync(path.join(codeRepo, "README.md"), "# Managed Code Repo\n", "utf8");
  execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
  commitAll(codeRepo, "seed code repo");
  git(codeRepo, ["worktree", "add", "-q", "-b", "feature/wt", worktree, "main"]);

  // Managed vault.
  for (const dir of ["home", "architecture", "landmine", "notes"]) {
    fs.mkdirSync(path.join(vaultDir, "wiki", dir), { recursive: true });
  }
  fs.mkdirSync(path.join(vaultDir, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
  fs.writeFileSync(
    path.join(vaultDir, "wiki", "home", "home.md"),
    "---\nid: home\ntype: home\nstatus: active-truth\nowners: [john]\nscopes: [domain:fixture]\n---\n\n# Home\n\nLegacy Vercel setup.\n",
    "utf8",
  );
  execFileSync("git", ["init", "-q", "-b", "main", vaultDir], { encoding: "utf8" });
  commitAll(vaultDir, "seed managed vault");

  // Bind codeRepo -> vaultDir in $WIKIWIZ_HOME/storage-bindings.json.
  const canonical = resolveCanonicalProjectRoot(codeRepo);
  const doc = upsertStorageBinding(
    { version: 1, bindings: [] },
    {
      canonicalProjectKey: canonical.canonicalProjectKey,
      projectRoot: canonical.projectRoot,
      workspaceId: "wos-222-cli-managed",
      isGitRepo: true,
      mode: "managed-separate",
      managedVaultPath: vaultDir,
      updatedAt: new Date().toISOString(),
    },
  );
  writeStorageBindings(doc, { homeDir: wikiwizHome });

  // Verify zero pointer files in code repo.
  assert.equal(fs.existsSync(path.join(codeRepo, ".wikiwiz")), false);

  return { home, wikiwizHome, codeRepo, worktree, vaultDir };
}

function seedClaudeTranscript(fixture: ManagedCliFixture, cwd: string, sessionId: string): void {
  const projectDir = path.join(fixture.home, ".claude", "projects", encodeClaudeProjectKey(cwd));
  fs.mkdirSync(projectDir, { recursive: true });
  const now = new Date().toISOString();
  const lines = [
    JSON.stringify({
      type: "user",
      cwd,
      timestamp: now,
      message: { role: "user", content: "Decided to move DNS off Vercel onto Cloudflare Workers." },
    }),
    JSON.stringify({
      type: "assistant",
      cwd,
      timestamp: now,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Updated deployment plan for Cloudflare Workers." }],
      },
    }),
  ];
  fs.writeFileSync(path.join(projectDir, `${sessionId}.jsonl`), `${lines.join("\n")}\n`, "utf8");
}

function runCli(
  fixture: ManagedCliFixture,
  argv: readonly string[],
  extraEnv: NodeJS.ProcessEnv = {},
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const run = spawnSync(process.execPath, [CLI_PATH, ...argv], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: fixture.home,
      WIKIWIZ_HOME: fixture.wikiwizHome,
      WIKIWIZ_DISABLE_OS_KEYCHAIN: "1",
      WIKIWIZ_WORKSPACE: "",
      WIKIWIZ_BYOK_ENABLED: "",
      WIKIWIZ_BYOK_API_KEY: "",
      WIKIWIZ_BYOK_PROVIDER: "",
      WIKIWIZ_BYOK_MODEL: "",
      ...extraEnv,
    },
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

describe("wikiwiz distill managed-separate & D023 global settings (WOS-222)", () => {
  it("resolves managed-separate vault from codeRepo and linked worktree without manual vault path", (t) => {
    const f = seedManagedCliFixture(t);
    seedClaudeTranscript(f, f.vaultDir, "sess-managed-1");

    const fromRepo = runCli(f, ["distill", "--workspace", f.codeRepo, "--harness", "claude-code", "--json"]);
    assert.equal(fromRepo.status, 0, fromRepo.stderr);
    const repoReport = JSON.parse(fromRepo.stdout) as DistillReport;
    assert.equal(repoReport.workspacePath, f.vaultDir);
    assert.equal(repoReport.mode, "deterministic");
    assert.equal(repoReport.networkCalls, 0);
    assert.ok(repoReport.sessionsScanned >= 1);

    // Seed a second session for the linked worktree run (so the watermark doesn't skip it).
    seedClaudeTranscript(f, f.vaultDir, "sess-managed-2");
    const fromWorktree = runCli(f, ["distill", "--workspace", f.worktree, "--harness", "claude-code", "--json"]);
    assert.equal(fromWorktree.status, 0, fromWorktree.stderr);
    const wtReport = JSON.parse(fromWorktree.stdout) as DistillReport;
    assert.equal(wtReport.workspacePath, f.vaultDir);
    assert.equal(wtReport.mode, "deterministic");
    assert.equal(wtReport.networkCalls, 0);
    assert.ok(wtReport.sessionsScanned >= 1);
  });

  it("skips distillation when autoReviewFinishedChats is false in ~/.wikiwiz/ai-settings.json", (t) => {
    const f = seedManagedCliFixture(t);
    seedClaudeTranscript(f, f.vaultDir, "sess-skip-1");

    fs.mkdirSync(f.wikiwizHome, { recursive: true });
    fs.writeFileSync(
      path.join(f.wikiwizHome, "ai-settings.json"),
      JSON.stringify({
        version: 1,
        source: "off",
        autoReviewFinishedChats: false,
      }),
      "utf8",
    );

    const res = runCli(f, ["distill", "--workspace", f.codeRepo, "--harness", "claude-code", "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const report = JSON.parse(res.stdout) as DistillReport;
    assert.equal(report.workspacePath, f.vaultDir);
    assert.equal(report.sessionsScanned, 0);
    assert.deepEqual(report.stagedProposals, []);
    assert.equal(report.networkCalls, 0);
    assert.match(report.note ?? "", /disabled/iu);
  });

  it("stays deterministic with zero network calls for source: off and api-key without credential", (t) => {
    const f = seedManagedCliFixture(t);
    seedClaudeTranscript(f, f.vaultDir, "sess-offline-1");

    fs.mkdirSync(f.wikiwizHome, { recursive: true });
    fs.writeFileSync(
      path.join(f.wikiwizHome, "ai-settings.json"),
      JSON.stringify({
        version: 1,
        source: "off",
        autoReviewFinishedChats: true,
      }),
      "utf8",
    );
    const offRes = runCli(f, ["distill", "--workspace", f.codeRepo, "--dry-run", "--json"]);
    assert.equal(offRes.status, 0, offRes.stderr);
    const offReport = JSON.parse(offRes.stdout) as DistillReport;
    assert.equal(offReport.mode, "deterministic");
    assert.equal(offReport.networkCalls, 0);

    fs.writeFileSync(
      path.join(f.wikiwizHome, "ai-settings.json"),
      JSON.stringify({
        version: 1,
        source: "api-key",
        provider: "openai",
        apiKeyModel: "gpt-4o-mini",
        autoReviewFinishedChats: true,
      }),
      "utf8",
    );
    const noKeyRes = runCli(f, ["distill", "--workspace", f.codeRepo, "--dry-run", "--json"]);
    assert.equal(noKeyRes.status, 0, noKeyRes.stderr);
    const noKeyReport = JSON.parse(noKeyRes.stdout) as DistillReport;
    assert.equal(noKeyReport.mode, "deterministic");
    assert.equal(noKeyReport.networkCalls, 0);
  });
});
