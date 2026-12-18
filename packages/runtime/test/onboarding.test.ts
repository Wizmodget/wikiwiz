/**
 * Smart empty/existing project onboarding detection, zero-LLM empty-vault auto-init,
 * and `planning` pass-through tests (`D016`, `WOS-115`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import test from "node:test";

import {
  buildOnboardingWorkspaceManifest,
  createWikiWizHostService,
  findRegisteredWorkspace,
  readWorkspaceRegistry,
  scanProjectForOnboarding,
} from "../src/index.js";
import type { BuiltLlmPrompt, WikiWizLlmAdapter } from "../src/index.js";

function makeTempDir(t: TestContext, prefix = "wos115-onboarding-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function createCountingLlmAdapter(): {
  readonly adapter: WikiWizLlmAdapter;
  calls(): number;
} {
  let count = 0;
  return {
    adapter: {
      isAvailable: () => true,
      resolveRoute: async () => ({ provider: "test", model: "test-model" }),
      complete: async (_prompt: BuiltLlmPrompt) => {
        count += 1;
        return null;
      },
      listModels: async () => [],
    },
    calls: () => count,
  };
}

test("onboarding.preview detects empty folders, git-init with 0 commits, and OS/metadata noise as empty-vault", async (t) => {
  const registryDir = makeTempDir(t, "wos115-reg-");
  const registryPath = path.join(registryDir, "registry.json");

  // Case 1: genuinely empty folder
  const emptyDir = makeTempDir(t, "wos115-empty-");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: emptyDir,
    workspaceRegistryPath: registryPath,
  });
  t.after(() => handle.close());

  const emptyPreview = await handle.service["onboarding.preview"]({ workspacePath: emptyDir }, {});
  assert.equal(emptyPreview.alreadyInitialized, false);
  assert.equal(emptyPreview.hasExistingProjectSignals, false);
  assert.equal(emptyPreview.recommendedMode, "empty-vault");
  assert.deepEqual(emptyPreview.sources, []);
  assert.deepEqual(emptyPreview.recentCommitSubjects, []);

  // Case 2: `.git` initialized with 0 commits
  const gitZeroDir = makeTempDir(t, "wos115-git0-");
  execFileSync("git", ["init", "-q", gitZeroDir], { stdio: "ignore" });
  const gitZeroPreview = await handle.service["onboarding.preview"](
    { workspacePath: gitZeroDir },
    {},
  );
  assert.equal(gitZeroPreview.hasExistingProjectSignals, false);
  assert.equal(gitZeroPreview.recommendedMode, "empty-vault");
  assert.deepEqual(gitZeroPreview.recentCommitSubjects, []);

  // Case 3: OS noise + `.wikiwiz/` + empty subdirectories
  const noiseDir = makeTempDir(t, "wos115-noise-");
  fs.writeFileSync(path.join(noiseDir, ".DS_Store"), "noise", "utf8");
  fs.writeFileSync(path.join(noiseDir, "Thumbs.db"), "noise", "utf8");
  fs.writeFileSync(path.join(noiseDir, "._metadata"), "noise", "utf8");
  fs.mkdirSync(path.join(noiseDir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(noiseDir, "wiki"), { recursive: true });
  fs.mkdirSync(path.join(noiseDir, "src", "nested"), { recursive: true });
  fs.mkdirSync(path.join(noiseDir, "docs"), { recursive: true });

  const noisePreview = await handle.service["onboarding.preview"]({ workspacePath: noiseDir }, {});
  assert.equal(noisePreview.hasExistingProjectSignals, false);
  assert.equal(noisePreview.recommendedMode, "empty-vault");
});

test("onboarding.preview detects existing docs, source files, and Git history as starter-pack", async (t) => {
  const registryDir = makeTempDir(t, "wos115-reg-");
  const registryPath = path.join(registryDir, "registry.json");

  // Case 1: README.md / package.json
  const readmeDir = makeTempDir(t, "wos115-readme-");
  fs.writeFileSync(path.join(readmeDir, "README.md"), "# Existing App\n\nDoes real work.\n", "utf8");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: readmeDir,
    workspaceRegistryPath: registryPath,
  });
  t.after(() => handle.close());

  const readmePreview = await handle.service["onboarding.preview"]({ workspacePath: readmeDir }, {});
  assert.equal(readmePreview.hasExistingProjectSignals, true);
  assert.equal(readmePreview.recommendedMode, "starter-pack");
  assert.equal(readmePreview.sources.length, 1);

  // Case 2: source file only (no README, no manifest, no Git)
  const srcOnlyDir = makeTempDir(t, "wos115-src-");
  fs.mkdirSync(path.join(srcOnlyDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(srcOnlyDir, "src", "index.ts"), "export const x = 1;\n", "utf8");
  const srcPreview = await handle.service["onboarding.preview"]({ workspacePath: srcOnlyDir }, {});
  assert.equal(srcPreview.hasExistingProjectSignals, true);
  assert.equal(srcPreview.recommendedMode, "starter-pack");

  // Case 3: Git repo with >= 1 commit (even if working tree files were removed)
  const gitCommitDir = makeTempDir(t, "wos115-git1-");
  execFileSync("git", ["init", "-q", gitCommitDir], { stdio: "ignore" });
  execFileSync("git", ["-C", gitCommitDir, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", gitCommitDir, "config", "user.name", "Test User"]);
  fs.writeFileSync(path.join(gitCommitDir, "hello.txt"), "hello\n", "utf8");
  execFileSync("git", ["-C", gitCommitDir, "add", "-A"]);
  execFileSync("git", ["-C", gitCommitDir, "commit", "-q", "-m", "Initial commit"]);
  fs.rmSync(path.join(gitCommitDir, "hello.txt"));

  const scan = scanProjectForOnboarding({ workspacePath: gitCommitDir });
  assert.equal(scan.recentCommitSubjects.length, 1);
  assert.equal(scan.hasExistingProjectSignals, true);
  assert.equal(scan.recommendedMode, "starter-pack");
});

test("onboarding.run auto-initializes empty folders with 0 LLM calls, registers in registry.json, and clears future ingest nag", async (t) => {
  const emptyDir = makeTempDir(t, "wos115-auto-empty-");
  const registryDir = makeTempDir(t, "wos115-reg-");
  const registryPath = path.join(registryDir, "registry.json");
  const llm = createCountingLlmAdapter();

  const handle = createWikiWizHostService({
    defaultWorkspacePath: emptyDir,
    workspaceRegistryPath: registryPath,
    llm: llm.adapter,
  });
  t.after(() => handle.close());

  // Before onboarding: workspace.status reports initialized: false
  const before = await handle.service["workspace.status"]({ workspacePath: emptyDir }, {});
  assert.equal(before.initialized, false);

  // Omit `mode`: empty folder must auto-select `"empty-vault"` with 0 LLM calls
  const result = await handle.service["onboarding.run"](
    {
      workspacePath: emptyDir,
      projectName: "Fresh Lab",
      planning: {
        mode: "knowledge-only",
        preset: "none",
      },
    },
    {},
  );

  assert.equal(result.initialized, true);
  assert.equal(result.mode, "empty-vault");
  assert.equal(result.usedLlm, false);
  assert.deepEqual(result.stagedProposals, []);
  assert.deepEqual(result.starterDrafts, []);
  assert.equal(llm.calls(), 0, "empty folder auto-init must make 0 LLM calls");
  assert.equal(fs.existsSync(path.join(emptyDir, ".wikiwiz", "config.yaml")), true);
  assert.equal(fs.statSync(path.join(emptyDir, "wiki")).isDirectory(), true);
  assert.equal(fs.existsSync(path.join(emptyDir, ".wikiwiz", "staging.sqlite")), false);

  // Registered in `$WIKIWIZ_HOME/registry.json`
  const reg = readWorkspaceRegistry(registryPath);
  const entry = findRegisteredWorkspace(reg.registry, emptyDir);
  assert.ok(entry !== null, "empty-vault onboarding must register workspace in registry.json");
  assert.equal(entry.name, "Fresh Lab");

  // After onboarding: workspace.status reports initialized: true with 0 nodes (no future ingest nag)
  // and round-tripped `planning` persisted in `.wikiwiz/config.yaml` (via WOS-111).
  const after = await handle.service["workspace.status"]({ workspacePath: emptyDir }, {});
  assert.equal(after.initialized, true);
  assert.equal(after.currentWorkspace.nodeCount, 0);
  assert.equal(after.currentWorkspace.pendingProposalCount, 0);
  assert.deepEqual(after.currentWorkspace.planning, {
    mode: "knowledge-only",
    preset: "none",
  });
});

test("buildOnboardingWorkspaceManifest passes optional planning cleanly and onboarding.run rejects invalid planning", async (t) => {
  const planning = {
    mode: "external-tracker" as const,
    preset: "github-issues" as const,
    trackerLabel: "GitHub Issues",
    uriSchemes: ["github"],
    issueKeyPrefixes: ["GH"],
  };
  const manifest = buildOnboardingWorkspaceManifest({
    workspaceId: "demo-app",
    workspaceName: "Demo App",
    planning,
  });
  assert.deepEqual(manifest.planning, planning);

  const emptyDir = makeTempDir(t, "wos115-invalid-plan-");
  const registryDir = makeTempDir(t, "wos115-reg-");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: emptyDir,
    workspaceRegistryPath: path.join(registryDir, "registry.json"),
  });
  t.after(() => handle.close());

  await assert.rejects(
    async () =>
      await handle.service["onboarding.run"](
        {
          workspacePath: emptyDir,
          mode: "empty-vault",
          planning: { mode: "bogus" as "knowledge-only" },
        },
        {},
      ),
    /planning\.mode/u,
  );
});
