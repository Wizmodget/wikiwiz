/**
 * Storage-first onboarding, humanized folder defaults, expanded scanner, and starter-model
 * selection tests (`D018`, `D022`, `WOS-135`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { parseWorkspaceManifest } from "@wikiwiz/core";

import { createWikiWizAiSettingsStore } from "../src/ai-settings.js";
import type { BuiltLlmPrompt, WikiWizLlmAdapter, WikiWizLlmCompleteOptions } from "../src/contracts.js";
import {
  deriveOnboardingProjectName,
  humanizeProjectLabel,
  scanProjectForOnboarding,
} from "../src/onboarding.js";
import { openWorkspaceRuntime } from "../src/runtime.js";
import { onboardingInitialize, onboardingPreview, onboardingRun } from "../src/service/onboarding.js";
import { storageGetStatus } from "../src/service/storage.js";
import { deriveManagedVaultPath, readStorageBindings, resolveCanonicalProjectRoot } from "../src/vault.js";
import { findRegisteredWorkspace, readWorkspaceRegistry } from "../src/workspace-registry.js";
import { makeTempRoot } from "./support/vault-fixture.js";

function validStarterPackJson(): string {
  return `<project_onboarding>${JSON.stringify({
    homeMarkdown: [
      "# Home",
      "",
      "Customer Portal overview ([[vision-customer-portal]]).",
      "",
      "## History",
      "",
      "Started recently.",
      "",
      "## Principles and values",
      "",
      "Keep docs clean ([[arch-customer-portal]]).",
      "",
      "## Current state",
      "",
      "Active development ([[playbook-customer-portal]]).",
      "",
      "## Future direction",
      "",
      "Scale cleanly.",
    ].join("\n"),
    companionNodes: [
      {
        id: "vision-customer-portal",
        type: "vision",
        title: "Vision: Customer Portal",
        navTitle: "Portal vision",
        topic: "Foundations",
        scopes: ["domain:onboarding"],
        rationale: "Captures portal vision.",
        body: "## Purpose\n\nCustomer Portal serves users cleanly.",
      },
      {
        id: "arch-customer-portal",
        type: "architecture",
        title: "Architecture: Portal Flow",
        navTitle: "Portal flow",
        topic: "Live systems",
        scopes: ["domain:architecture"],
        rationale: "Documents core architecture.",
        body: "## Overview\n\nExplains the core architecture ([[vision-customer-portal]]).",
      },
      {
        id: "playbook-customer-portal",
        type: "playbook",
        title: "Playbook: Portal Workflows",
        navTitle: "Portal workflows",
        topic: "Workflows",
        scopes: ["domain:docs"],
        rationale: "Documents verification workflows.",
        body: "## Workflows\n\nKeep docs concise and verified.",
      },
    ],
  })}</project_onboarding>`;
}

function createModelTrackingAdapter(): {
  readonly adapter: WikiWizLlmAdapter;
  readonly completedRoutes: { provider: string; model: string }[];
} {
  const completedRoutes: { provider: string; model: string }[] = [];
  const adapter: WikiWizLlmAdapter = {
    isAvailable: () => true,
    resolveRoute: async (preferred) =>
      preferred ?? { provider: "anthropic", model: "claude-haiku-3-5" },
    listModels: async () => [
      {
        provider: "anthropic",
        providerName: "Anthropic",
        model: "claude-haiku-3-5",
        modelName: "Claude Haiku 3.5",
      },
      {
        provider: "anthropic",
        providerName: "Anthropic",
        model: "claude-opus-4-1",
        modelName: "Claude Opus 4.1",
      },
      {
        provider: "openai",
        providerName: "OpenAI",
        model: "gpt-4o-mini",
        modelName: "GPT-4o mini",
      },
    ],
    complete: async (_prompt: BuiltLlmPrompt, options?: WikiWizLlmCompleteOptions) => {
      if (options?.route !== undefined) {
        completedRoutes.push({
          provider: options.route.provider,
          model: options.route.model,
        });
      }
      return validStarterPackJson();
    },
  };
  return { adapter, completedRoutes };
}

test("deriveOnboardingProjectName humanizes folder basename and ignores package.json name (D022)", () => {
  assert.equal(humanizeProjectLabel("customer-portal"), "Customer Portal");
  assert.equal(humanizeProjectLabel("WikiWiz"), "WikiWiz");
  assert.equal(humanizeProjectLabel("weekend_notes"), "Weekend Notes");

  assert.equal(
    deriveOnboardingProjectName(
      "/tmp/customer-portal",
      JSON.stringify({ name: "@acme/web-monorepo" }),
    ),
    "Customer Portal",
  );
  assert.equal(
    deriveOnboardingProjectName("/tmp/WikiWiz", JSON.stringify({ name: "root" })),
    "WikiWiz",
  );
});

test("scanProjectForOnboarding expands discovery to packages/*/README.md, rfcs/, architecture/, and pre-existing wiki/", (t) => {
  const root = makeTempRoot(t, "wos135-scan-");
  const projectDir = path.join(root, "customer-portal");
  fs.mkdirSync(path.join(projectDir, "packages", "core"), { recursive: true });
  fs.mkdirSync(path.join(projectDir, "rfcs"), { recursive: true });
  fs.mkdirSync(path.join(projectDir, "architecture"), { recursive: true });
  fs.mkdirSync(path.join(projectDir, "wiki"), { recursive: true });

  fs.writeFileSync(
    path.join(projectDir, "package.json"),
    JSON.stringify({ name: "@acme/ignored-monorepo-name" }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(projectDir, "packages", "core", "README.md"),
    "# Core Package\n\nCore package documentation.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(projectDir, "rfcs", "0001-storage.md"),
    "# RFC 0001\n\nDecoupled storage proposal.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(projectDir, "architecture", "overview.md"),
    "# Architecture Overview\n\nSystem topology notes.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(projectDir, "wiki", "legacy-guide.md"),
    "# Legacy Guide\n\nPre-existing brownfield wiki notes.\n",
    "utf8",
  );

  const scan = scanProjectForOnboarding({ workspacePath: projectDir });
  assert.equal(scan.projectName, "Customer Portal");
  const paths = scan.sources.map((s) => s.relativePath);
  assert.equal(paths.includes("packages/core/README.md"), true);
  assert.equal(paths.includes("rfcs/0001-storage.md"), true);
  assert.equal(paths.includes("architecture/overview.md"), true);
  assert.equal(paths.includes("wiki/legacy-guide.md"), true);
  assert.equal(scan.scannedDirectories.includes("packages"), true);
  assert.equal(scan.scannedDirectories.includes("rfcs"), true);
  assert.equal(scan.scannedDirectories.includes("architecture"), true);
  assert.equal(scan.scannedDirectories.includes("wiki"), true);
});

test("onboarding.preview surfaces humanizedFolderName, isGitRepo, defaultStorageMode, and best starter model", async (t) => {
  const root = makeTempRoot(t, "wos135-preview-");
  const projectDir = path.join(root, "WikiWiz");
  fs.mkdirSync(projectDir, { recursive: true });
  execFileSync("git", ["init", "-q", projectDir], { stdio: "ignore" });
  fs.writeFileSync(path.join(projectDir, "README.md"), "# WikiWiz\n\nLiving wiki.\n", "utf8");

  const tracking = createModelTrackingAdapter();
  const aiSettings = createWikiWizAiSettingsStore({ llm: tracking.adapter });

  const preview = await onboardingPreview(projectDir, {}, undefined, { aiSettings });
  assert.equal(preview.projectName, "WikiWiz");
  assert.equal(preview.humanizedFolderName, "WikiWiz");
  assert.equal(preview.isGitRepo, true);
  assert.equal(preview.defaultStorageMode, "managed-separate");
  assert.equal(preview.recommendedStarterModelId, "claude-opus-4-1");
  assert.equal(preview.availableStarterModels?.length, 3);
});

test("onboarding.initialize requires explicit storageMode and supports managed-separate + starterModelId (D018 + D022)", async (t) => {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const wikiwizHome = makeTempRoot(t, "wos135-onb-home-");
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });

  const registryPath = path.join(wikiwizHome, "registry.json");
  const root = makeTempRoot(t, "wos135-onb-");
  const emptyDir = path.join(root, "weekend_notes");
  fs.mkdirSync(emptyDir, { recursive: true });

  const emptyRuntime = openWorkspaceRuntime({ workspacePath: emptyDir, mode: "worktree" });
  t.after(() => emptyRuntime.close());

  // Missing storageMode must fail loudly on onboarding.initialize
  await assert.rejects(
    async () =>
      onboardingInitialize(emptyDir, {} as never, undefined, {
        runtime: emptyRuntime,
        registryPath,
      }),
    /storageMode/u,
  );

  // Managed-separate on empty folder creates zero files inside project folder
  const emptyInit = await onboardingInitialize(
    emptyDir,
    { storageMode: "managed-separate" },
    undefined,
    { runtime: emptyRuntime, registryPath },
  );
  assert.equal(emptyInit.initialized, true);
  assert.equal(emptyInit.mode, "empty-vault");
  assert.equal(emptyInit.storageMode, "managed-separate");
  assert.ok(emptyInit.vaultPath !== undefined);
  assert.notEqual(path.resolve(emptyInit.vaultPath), path.resolve(emptyDir));
  assert.equal(fs.existsSync(path.join(emptyDir, ".wikiwiz")), false);
  assert.equal(fs.existsSync(path.join(emptyDir, "wiki")), false);
  assert.equal(fs.existsSync(path.join(emptyInit.vaultPath, ".wikiwiz", "config.yaml")), true);
  assert.equal(fs.existsSync(path.join(emptyInit.vaultPath, "wiki")), true);

  const reg = readWorkspaceRegistry(registryPath).registry;
  const regEntry = findRegisteredWorkspace(reg, emptyDir);
  assert.ok(regEntry !== null);
  assert.equal(regEntry.name, "Weekend Notes");
  assert.equal(regEntry.storageMode, "managed-separate");
  assert.equal(regEntry.managedVaultPath, fs.realpathSync(emptyInit.vaultPath));

  // Existing project with in-repo storage + explicit starterModelId (and default best model)
  const existingDir = path.join(root, "customer-portal");
  fs.mkdirSync(existingDir, { recursive: true });
  execFileSync("git", ["init", "-q", existingDir], { stdio: "ignore" });
  fs.writeFileSync(
    path.join(existingDir, "README.md"),
    "# Customer Portal\n\nCustomer facing portal.\n",
    "utf8",
  );
  const existingRuntime = openWorkspaceRuntime({ workspacePath: existingDir, mode: "worktree" });
  t.after(() => existingRuntime.close());
  const tracking = createModelTrackingAdapter();

  const existingInit = await onboardingInitialize(
    existingDir,
    {
      storageMode: "in-repo",
      inRepoHistoryMode: "auto-background",
    },
    undefined,
    {
      runtime: existingRuntime,
      llm: tracking.adapter,
      registryPath,
    },
  );
  assert.equal(existingInit.initialized, true);
  assert.equal(existingInit.storageMode, "in-repo");
  assert.equal(existingInit.usedLlm, true);
  assert.ok((existingInit.stagedProposals.length ?? 0) >= 3);
  assert.deepEqual(tracking.completedRoutes[0], {
    provider: "anthropic",
    model: "claude-opus-4-1",
  });

  const parsedManifest = parseWorkspaceManifest(
    fs.readFileSync(path.join(existingDir, ".wikiwiz", "config.yaml"), "utf8"),
  );
  assert.equal(parsedManifest.manifest?.storage.mode, "in-repo");
  assert.equal(parsedManifest.manifest?.storage.inRepoHistoryMode, "auto-background");

  // Backwards-compatible onboarding.run still works when storageMode is omitted
  const legacyDir = path.join(root, "legacy-app");
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacyRuntime = openWorkspaceRuntime({ workspacePath: legacyDir, mode: "worktree" });
  t.after(() => legacyRuntime.close());
  const legacyRun = await onboardingRun(legacyDir, {}, undefined, {
    runtime: legacyRuntime,
    registryPath,
  });
  assert.equal(legacyRun.initialized, true);
  assert.equal(legacyRun.mode, "empty-vault");
});

test("onboarding.run unifies managed-separate storage-bindings + git repo, onboarding.preview resolves bindings, and in-repo plain folders record initialized_as_git_repo (D018 + D022)", async (t) => {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const root = fs.realpathSync(makeTempRoot(t, "wos149-onb-"));
  const wikiwizHome = path.join(root, ".wikiwiz-home");
  fs.mkdirSync(wikiwizHome, { recursive: true });
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });
  const registryPath = path.join(wikiwizHome, "registry.json");

  // 1. Git repo with linked worktree: managed-separate hashes --git-common-dir, writes storage-bindings.json, and inits git repo.
  const mainRepo = path.join(root, "repo-main");
  fs.mkdirSync(mainRepo, { recursive: true });
  execFileSync("git", ["init"], { cwd: mainRepo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: mainRepo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: mainRepo, stdio: "ignore" });
  fs.writeFileSync(path.join(mainRepo, "README.md"), "# Main Repo\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: mainRepo, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: mainRepo, stdio: "ignore" });
  const worktreeDir = path.join(root, "repo-wt");
  execFileSync("git", ["worktree", "add", worktreeDir, "-b", "wt-branch"], {
    cwd: mainRepo,
    stdio: "ignore",
  });

  const wtRuntime = openWorkspaceRuntime({ workspacePath: worktreeDir, mode: "worktree" });
  t.after(() => wtRuntime.close());
  const managedResult = await onboardingInitialize(
    worktreeDir,
    {
      projectName: "Repo Main",
      storageMode: "managed-separate",
    },
    undefined,
    {
      runtime: wtRuntime,
      registryPath,
    },
  );
  assert.equal(managedResult.storageMode, "managed-separate");
  const canonical = resolveCanonicalProjectRoot(worktreeDir);
  const expectedVaultPath = deriveManagedVaultPath(
    canonical.projectRoot,
    "repo-main",
    canonical.canonicalProjectKey,
    { registryPath },
  );
  assert.equal(managedResult.vaultPath, expectedVaultPath);
  assert.ok(fs.existsSync(path.join(expectedVaultPath, ".git")));

  const bindings = readStorageBindings({ registryPath });
  const binding = bindings.document.bindings.find(
    (b) => b.canonicalProjectKey === canonical.canonicalProjectKey,
  );
  assert.ok(binding !== undefined);
  assert.equal(binding.mode, "managed-separate");
  assert.equal(binding.managedVaultPath, expectedVaultPath);

  // `onboarding.preview` resolves `storage-bindings.json` even without registryPath.
  const aiSettings = createWikiWizAiSettingsStore();
  const preview = await onboardingPreview(mainRepo, {}, undefined, {
    aiSettings,
  });
  assert.equal(preview.alreadyInitialized, true);

  // 2. Plain folder with in-repo storage writes initialized_as_git_repo: false -> pendingGitInitChoice: true after git init.
  const plainDir = path.join(root, "plain-in-repo");
  fs.mkdirSync(plainDir, { recursive: true });
  const plainRuntime = openWorkspaceRuntime({ workspacePath: plainDir, mode: "worktree" });
  t.after(() => plainRuntime.close());
  await onboardingInitialize(
    plainDir,
    { storageMode: "in-repo" },
    undefined,
    { runtime: plainRuntime, registryPath },
  );
  const configText = fs.readFileSync(path.join(plainDir, ".wikiwiz", "config.yaml"), "utf8");
  assert.match(configText, /initialized_as_git_repo:\s*false/u);

  execFileSync("git", ["init"], { cwd: plainDir, stdio: "ignore" });
  const statusAfterGitInit = storageGetStatus(plainDir, {}, undefined, { registryPath });
  assert.equal(statusAfterGitInit.pendingGitInitChoice, true);
});
