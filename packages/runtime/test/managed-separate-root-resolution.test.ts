/**
 * `managed-separate` canonical workspace root resolution (`D018`, `WOS-222`).
 *
 * Covers `resolveCanonicalWorkspaceRoot`, `createHostNeutralSessionDistiller`, and
 * `createWikiWizAiSettingsStore` across primary Git repo, linked worktree, subdirectory,
 * non-Git bound folder, and unrelated uninitialized directories
 * (`host-runtime-must-not-climb-to-an-ancestor-vault-for`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import test from "node:test";

import {
  createHostNeutralSessionDistiller,
  createNoopLlmAdapter,
  createWikiWizAiSettingsStore,
  openWorkspaceRuntime,
  resolveCanonicalProjectRoot,
  resolveCanonicalWorkspaceRoot,
  upsertStorageBinding,
  writeStorageBindings,
} from "../src/index.js";

const MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: wos-222-managed",
  "  name: WOS-222 Managed Fixture",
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

function initGitRepo(dir: string, message = "init"): void {
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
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

interface ManagedFixture {
  readonly homeDir: string;
  readonly codeRepo: string;
  readonly worktree: string;
  readonly nestedSubdir: string;
  readonly separateGitRepo: string;
  readonly unrelatedDir: string;
  readonly vaultDir: string;
  readonly plainFolder: string;
  readonly plainVaultDir: string;
}

function createManagedFixture(t: TestContext): ManagedFixture {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos222-runtime-")));
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  const homeDir = path.join(base, "home", ".wikiwiz");
  const codeRepo = path.join(base, "code-repo");
  const nestedSubdir = path.join(codeRepo, "packages", "app");
  const worktree = path.join(base, "code-repo-wt");
  const separateGitRepo = path.join(codeRepo, "fixtures", "other-repo");
  const unrelatedDir = path.join(base, "unrelated");
  const vaultDir = path.join(homeDir, "vaults", "wos-222-managed-aaaa1111");
  const plainFolder = path.join(base, "plain-folder");
  const plainVaultDir = path.join(homeDir, "vaults", "wos-222-plain-bbbb2222");

  fs.mkdirSync(nestedSubdir, { recursive: true });
  fs.writeFileSync(path.join(codeRepo, "README.md"), "# Code Repo\n", "utf8");
  fs.writeFileSync(path.join(nestedSubdir, "index.ts"), "export const ok = true;\n", "utf8");
  initGitRepo(codeRepo);
  git(codeRepo, ["worktree", "add", "-q", "-b", "feature/wos-222", worktree, "main"]);

  // Nested independent Git repo (must NOT inherit parent repo's managed-separate binding).
  fs.mkdirSync(separateGitRepo, { recursive: true });
  fs.writeFileSync(path.join(separateGitRepo, "README.md"), "# Other Repo\n", "utf8");
  initGitRepo(separateGitRepo);

  // Completely unrelated non-Git folder.
  fs.mkdirSync(unrelatedDir, { recursive: true });

  // Bound non-Git folder.
  fs.mkdirSync(plainFolder, { recursive: true });

  // Managed vault for codeRepo (zero pointer files written into codeRepo!).
  fs.mkdirSync(path.join(vaultDir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, "wiki", "home"), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
  fs.writeFileSync(
    path.join(vaultDir, "wiki", "home", "home.md"),
    "---\nid: home\ntype: home\nstatus: active-truth\nowners: [john]\nscopes: [domain:test]\n---\n\n# Home\n\nBody.\n",
    "utf8",
  );
  initGitRepo(vaultDir, "seed vault");

  // Managed vault for plainFolder.
  fs.mkdirSync(path.join(plainVaultDir, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(
    path.join(plainVaultDir, ".wikiwiz", "config.yaml"),
    MANIFEST_YAML.replace("wos-222-managed", "wos-222-plain"),
    "utf8",
  );

  const codeCanonical = resolveCanonicalProjectRoot(codeRepo);
  const plainCanonical = resolveCanonicalProjectRoot(plainFolder);
  const now = new Date().toISOString();
  let doc = { version: 1, bindings: [] as const };
  let updated = upsertStorageBinding(doc, {
    canonicalProjectKey: codeCanonical.canonicalProjectKey,
    projectRoot: codeCanonical.projectRoot,
    workspaceId: "wos-222-managed",
    isGitRepo: true,
    mode: "managed-separate",
    managedVaultPath: vaultDir,
    updatedAt: now,
  });
  updated = upsertStorageBinding(updated, {
    canonicalProjectKey: plainCanonical.canonicalProjectKey,
    projectRoot: plainCanonical.projectRoot,
    workspaceId: "wos-222-plain",
    isGitRepo: false,
    mode: "managed-separate",
    managedVaultPath: plainVaultDir,
    updatedAt: now,
  });
  writeStorageBindings(updated, { homeDir });

  // Confirm zero pointer files exist inside codeRepo.
  assert.equal(fs.existsSync(path.join(codeRepo, ".wikiwiz")), false);

  return {
    homeDir,
    codeRepo,
    worktree,
    nestedSubdir,
    separateGitRepo,
    unrelatedDir,
    vaultDir,
    plainFolder,
    plainVaultDir,
  };
}

test("resolveCanonicalWorkspaceRoot resolves managed-separate repos, worktrees, subdirs, and plain folders", (t) => {
  const f = createManagedFixture(t);
  const opts = { homeDir: f.homeDir };

  assert.equal(resolveCanonicalWorkspaceRoot(f.codeRepo, opts), f.vaultDir);
  assert.equal(resolveCanonicalWorkspaceRoot(f.worktree, opts), f.vaultDir);
  assert.equal(resolveCanonicalWorkspaceRoot(f.nestedSubdir, opts), f.vaultDir);
  assert.equal(resolveCanonicalWorkspaceRoot(f.plainFolder, opts), f.plainVaultDir);

  // Landmine guard: unrelated uninitialized dir and nested separate Git repo stay null.
  assert.equal(resolveCanonicalWorkspaceRoot(f.unrelatedDir, opts), null);
  assert.equal(resolveCanonicalWorkspaceRoot(f.separateGitRepo, opts), null);
});

test("resolveCanonicalWorkspaceRoot returns null when managed vault manifest is missing", (t) => {
  const f = createManagedFixture(t);
  fs.rmSync(path.join(f.vaultDir, ".wikiwiz", "config.yaml"));
  assert.equal(resolveCanonicalWorkspaceRoot(f.codeRepo, { homeDir: f.homeDir }), null);
});

test("createHostNeutralSessionDistiller resolves managed-separate vault from repo and worktree", async (t) => {
  const f = createManagedFixture(t);
  const distiller = createHostNeutralSessionDistiller({
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, homeDir: f.homeDir }),
    llm: createNoopLlmAdapter(),
    homeDir: f.homeDir,
  });

  const fromRepo = await distiller.distillSlice({
    sessionId: "sess-repo",
    workspaceRoot: f.codeRepo,
    slice: {
      harnessId: "dsh",
      sessionId: "sess-repo",
      workspaceRoot: f.codeRepo,
      title: null,
      watermarkSeq: 1,
      turns: [],
      humanTurns: [],
      assistantConclusions: [],
      referencedPaths: [],
      toolErrorExcerpts: [],
      escalationExcerpts: [],
      referencedWorkRefs: [],
    },
  });
  assert.equal(fromRepo.workspacePath, f.vaultDir);
  assert.equal(fromRepo.reason, "no-llm");

  const fromWorktree = await distiller.distillSlice({
    sessionId: "sess-wt",
    workspaceRoot: f.worktree,
    slice: {
      harnessId: "dsh",
      sessionId: "sess-wt",
      workspaceRoot: f.worktree,
      title: null,
      watermarkSeq: 1,
      turns: [],
      humanTurns: [],
      assistantConclusions: [],
      referencedPaths: [],
      toolErrorExcerpts: [],
      escalationExcerpts: [],
      referencedWorkRefs: [],
    },
  });
  assert.equal(fromWorktree.workspacePath, f.vaultDir);
  assert.equal(fromWorktree.reason, "no-llm");
});

test("createWikiWizAiSettingsStore shares canonical key across managed-separate repo, worktree, and vault", async (t) => {
  const f = createManagedFixture(t);
  const store = createWikiWizAiSettingsStore({ homeDir: f.homeDir, useGlobalDefaults: false });

  await store.update(f.codeRepo, { autoCaptureEnabled: false });
  assert.equal(store.isAutoCaptureEnabled(f.codeRepo), false);
  assert.equal(store.isAutoCaptureEnabled(f.worktree), false);
  assert.equal(store.isAutoCaptureEnabled(f.vaultDir), false);
});
