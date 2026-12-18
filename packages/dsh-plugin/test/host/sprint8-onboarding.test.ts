/**
 * Sprint 8 guided brownfield onboarding suite (`D011`, `WOS-74`,
 * `test/host/sprint8-onboarding.test.ts`).
 *
 * Covers the three Host surfaces this ticket owns, 100% offline:
 *
 * 1. Calm uninitialized `workspace.status` (`initialized: false`, synthetic `0`-node summary, zero
 *    `.wikiwiz/*.sqlite` sidecars, zero `VAULT_NOT_FOUND`) while initialized vaults keep their
 *    existing counters.
 * 2. The bounded, secret-safe repository scanner: orientation docs, manifests, `docs/` + `adr/`
 *    trees, `20`-commit ceiling, excluded build/secret paths, and non-Git resilience.
 * 3. `onboarding.preview` (`0` `ctx.llm` calls, live `ai.settings` disclosure) and `onboarding.run`
 *    (`"empty-vault"` with `0` calls, `"starter-pack"` LLM synthesis + deterministic fallback,
 *    `D003` staging into `staging.sqlite` with zero uncertified `wiki/` files, and refusal to
 *    clobber a real vault).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { parseWorkspaceManifest } from "@wikiwiz/core";
import { ONBOARDING_MAX_RECENT_COMMITS } from "../../src/contracts/host-prompts.js";
import type { BuiltLlmPrompt } from "../../src/contracts/host-prompts.js";
import { createWikiWizAiSettingsStore } from "../../src/host/ai-settings.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import { createOfflineLlmAdapter } from "../../src/host/llm.js";
import type { WikiWizLlmAdapter } from "../../src/host/llm.js";
import {
  deriveOnboardingProjectName,
  hasOnboardingWorkspaceManifest,
  humanizeProjectLabel,
  isOnboardingSourceExcluded,
  readRecentCommitSubjects,
  resolveOnboardingScanRoot,
  scanProjectForOnboarding,
  summarizeOnboardingSource,
} from "@wikiwiz/runtime/onboarding.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import {
  ONBOARDING_CREATED_CONFIG_PATH,
  ONBOARDING_LLM_REJECTED_FALLBACK_REASON,
  ONBOARDING_OFFLINE_FALLBACK_REASON,
  onboardingPreview,
  onboardingRun,
  renderOnboardingWorkspaceConfig,
  slugifyOnboardingWorkspaceId,
} from "@wikiwiz/runtime/service/onboarding.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import { workspaceStatus } from "@wikiwiz/runtime/service/workspace.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { CreateVaultFixtureOptions, VaultFixture } from "./helpers/vault-fixture.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

/** One disposable plain directory that is *not* a WikiWiz vault. */
function makeTempDir(prefix = "wikiwiz-onboarding-"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

/** One disposable directory named after a clean folder slug (`D022`). */
function makeNamedTempDir(folderName: string, prefix = "wikiwiz-onboarding-"): string {
  const parent = makeTempDir(prefix);
  const root = path.join(parent, folderName);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function makeFixture(options: CreateVaultFixtureOptions = {}): VaultFixture {
  const fixture = createVaultFixture(options);
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

function makeRuntime(workspacePath: string): WorkspaceRuntime {
  const runtime = openWorkspaceRuntime({ workspacePath, mode: "worktree" });
  cleanups.push(() => {
    runtime.close();
  });
  return runtime;
}

/** Writes one file, creating parent directories as needed. */
function writeFile(root: string, relativePath: string, content: string): void {
  const absolute = path.join(root, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content, "utf8");
}

const SECRET_VALUE = "postgres://admin:hunter2-prod-password@db.internal/ledger";
const SECRET_ENV = [
  `DATABASE_URL=${SECRET_VALUE}`,
  "STRIPE_SECRET_KEY=sk_live_do_not_leak",
  "",
].join("\n");

/**
 * A representative brownfield repository: orientation docs, a manifest, a workspace file, an ADR
 * tree, plus every category of file that onboarding must never surface.
 */
function seedBrownfieldRepo(root: string): void {
  writeFile(
    root,
    "README.md",
    [
      "# Acme Ledger Core",
      "",
      "Ledger Core records immutable double-entry journal entries for Acme merchants.",
      "",
      "## Getting started",
      "",
      "Run the service locally with the commands below.",
      "",
    ].join("\n"),
  );
  writeFile(root, "AGENTS.md", "# Agent guide\n\nAlways run `pnpm test` before committing.\n");
  writeFile(root, "CONTRIBUTING.md", "# Contributing\n\nOpen a pull request against `main`.\n");
  writeFile(
    root,
    "ARCHITECTURE.md",
    "# Architecture\n\nThe posting pipeline validates idempotency keys before writing journal rows.\n",
  );
  writeFile(
    root,
    "package.json",
    JSON.stringify(
      {
        name: "@acme/ledger-core",
        description: "Double-entry payment ledger for Acme merchants.",
        scripts: { test: "node --test", build: "tsc -b", lint: "eslint ." },
      },
      null,
      2,
    ),
  );
  writeFile(root, "pnpm-workspace.yaml", "packages:\n  - packages/*\n  - apps/*\n");
  writeFile(root, "go.mod", "module github.com/acme/ledger-core\n\ngo 1.22\n");
  writeFile(
    root,
    "docs/overview.md",
    "# Overview\n\nLedger Core stores amounts as integer minor units to avoid float drift.\n",
  );
  writeFile(
    root,
    "docs/adr/0001-immutable-journal.md",
    "# ADR 0001: Immutable journal entries\n\nEvery balance change appends balanced debit and credit legs.\n",
  );
  writeFile(
    root,
    "adr/0002-webhook-replay.md",
    "# ADR 0002: Webhook replay guard\n\nReplayed webhook deliveries are deduplicated by idempotency key.\n",
  );

  // Everything below must be excluded from the scan, the preview, and any LLM prompt.
  writeFile(root, ".env", SECRET_ENV);
  writeFile(root, ".env.local", SECRET_ENV);
  writeFile(root, "certs/tls.pem", "-----BEGIN PRIVATE KEY-----\nMIIE-secret\n");
  writeFile(root, "config/client_secret.json", "{\"client_secret\":\"shhh\"}");
  writeFile(root, "node_modules/react/README.md", "# React\n\nVendored dependency README.\n");
  writeFile(root, "dist/bundle.md", "# Built bundle\n\nGenerated output.\n");
  writeFile(root, "coverage/report.md", "# Coverage\n\nGenerated report.\n");
  writeFile(root, "vendor/lib/notes.md", "# Vendored notes\n\nThird-party copy.\n");
  writeFile(root, ".worktrees/wos-1/README.md", "# Worktree README\n\nDisposable checkout.\n");
  writeFile(root, ".wikiwiz/index.sqlite", "not-a-real-sqlite-file");
  writeFile(root, "pnpm-lock.yaml", "lockfileVersion: 9.0\n");
  fs.writeFileSync(path.join(root, "docs", "diagram.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
}

interface RecordingAdapter {
  readonly adapter: WikiWizLlmAdapter;
  readonly prompts: BuiltLlmPrompt[];
  readonly calls: () => number;
  /** Flattened `system` + `user` text of every captured prompt (never the model's own output). */
  readonly text: () => string;
}

/** Deterministic fake `ctx.llm` adapter that records every prompt it receives. */
function createRecordingAdapter(output: string | null | ((prompt: BuiltLlmPrompt) => string | null)): RecordingAdapter {
  const prompts: BuiltLlmPrompt[] = [];
  return {
    prompts,
    calls: () => prompts.length,
    text: () => prompts.map((prompt) => `${prompt.system}\n\n${prompt.user}`).join("\n"),
    adapter: {
      isAvailable: () => true,
      resolveRoute: async () => ({ provider: "fake-provider", model: "fake-model" }),
      async complete(prompt: BuiltLlmPrompt): Promise<string | null> {
        prompts.push(prompt);
        return typeof output === "function" ? output(prompt) : output;
      },
    },
  };
}

/** A schema-valid `parseProjectOnboardingLlmOutput` payload (`home.md` + 4 typed starters). */
function validStarterPackJson(): string {
  return `<project_onboarding>${JSON.stringify({
    homeMarkdown: [
      "# Home",
      "",
      "Acme Ledger Core is the double-entry payment ledger for Acme merchants ([[vision-acme-ledger-core]]).",
      "",
      "## History",
      "",
      "Ledger Core started around immutable journal entries and integer minor units.",
      "",
      "## Principles and values",
      "",
      "Every balance change records balanced debit and credit legs.",
      "",
      "## Current state",
      "",
      "The service ships journal posting and webhook replay guards ([[arch-acme-ledger-core-overview]], [[playbook-acme-ledger-core-workflows]], [[landmine-acme-ledger-core-guardrails]]).",
      "",
      "## Future direction",
      "",
      "Upcoming work expands multi-currency settlement boundaries.",
    ].join("\n"),
    companionNodes: [
      {
        id: "vision-acme-ledger-core",
        type: "vision",
        title: "Vision: Immutable Double-Entry Ledger",
        navTitle: "Ledger Core vision",
        topic: "Strategy & mission",
        scopes: ["domain:billing"],
        rationale: "Captures Ledger Core's accounting guarantee for new engineers.",
        body: "## Purpose\n\nLedger Core records every movement of funds as balanced immutable journal legs.",
      },
      {
        id: "arch-acme-ledger-core-overview",
        type: "architecture",
        title: "Architecture: Journal Posting Pipeline",
        navTitle: "Journal posting pipeline",
        topic: "System architecture",
        scopes: ["domain:architecture", "path:src/posting/**"],
        rationale: "Documents the posting pipeline and its idempotency boundary.",
        body: "## Pipeline\n\nPosting validates idempotency keys before committing journal rows ([[vision-acme-ledger-core]]).",
      },
      {
        id: "playbook-acme-ledger-core-workflows",
        type: "playbook",
        title: "Playbook: Running Ledger Verification",
        navTitle: "Ledger verification",
        topic: "Workflows",
        scopes: ["domain:billing"],
        rationale: "Captures the local verification command declared in AGENTS.md.",
        body: "## Verification\n\nRun `pnpm test` locally before landing changes ([[arch-acme-ledger-core-overview]]).",
      },
      {
        id: "landmine-acme-ledger-core-guardrails",
        type: "landmine",
        title: "Landmine: Never Use Floats for Currency Amounts",
        navTitle: "No float currency math",
        topic: "Engineering guardrails",
        scopes: ["path:src/**"],
        rationale: "Prevents binary floating-point rounding drift in ledger balances.",
        body: "## The Trap\n\nRepresenting cents as JavaScript floats corrupts balances, so store `bigint` minor units instead.",
      },
    ],
  })}</project_onboarding>`;
}

/** Asserts a rejected call is the expected locked Host error code. */
async function assertHostErrorCode(
  promise: Promise<unknown>,
  code: string,
  label: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof WikiWizHostError, `${label}: expected WikiWizHostError, got ${String(error)}`);
    assert.equal(error.code, code, `${label}: unexpected error code (${error.message})`);
    return;
  }
  assert.fail(`${label}: expected ${code}, but the call resolved`);
}

/** All `.md` files under a directory (recursive), used for the `D003` zero-write assertion. */
function listMarkdownFiles(root: string): readonly string[] {
  if (!fs.existsSync(root)) {
    return [];
  }
  const found: string[] = [];
  const walk = (absoluteDir: string): void => {
    for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
      const absolute = path.join(absoluteDir, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (entry.name.toLowerCase().endsWith(".md")) {
        found.push(absolute);
      }
    }
  };
  walk(root);
  return found;
}

function gitRun(root: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/* ================================================================================================ */
/* 1. Calm uninitialized `workspace.status` (`D011`)                                                */
/* ================================================================================================ */

describe("Sprint 8 onboarding (`D011`, `WOS-74`): calm uninitialized workspace.status", () => {
  it("reports initialized:false with a synthetic 0-node summary and creates zero sidecars", () => {
    const root = makeTempDir();
    writeFile(root, "README.md", "# Acme Payments\n\nSettlement service.\n");
    const runtime = makeRuntime(root);

    const status = workspaceStatus(runtime, {});

    assert.equal(status.initialized, false);
    assert.equal(status.activeScopeMode, "unified-wizos");
    assert.equal(status.currentWorkspace.workspacePath, root);
    assert.equal(status.currentWorkspace.name, path.basename(root));
    assert.equal(status.currentWorkspace.role, "product-workspace");
    assert.equal(status.currentWorkspace.commitSha, null);
    assert.equal(status.currentWorkspace.inheritedCommitSha, null);
    assert.equal(status.currentWorkspace.nodeCount, 0);
    assert.equal(status.currentWorkspace.inheritedNodeCount, 0);
    assert.equal(status.currentWorkspace.pendingProposalCount, 0);
    assert.equal(status.currentWorkspace.needsReviewCount, 0);
    assert.equal(status.currentWorkspace.unresolvedMissCount, 0);
    assert.equal(status.availableWorkspaces.length, 1);
    assert.deepEqual(status.availableWorkspaces[0], status.currentWorkspace);

    // Not one byte is written into a plain folder: no manifest, no SQLite sidecars.
    assert.equal(fs.existsSync(path.join(root, ".wikiwiz")), false);
    assert.equal(hasOnboardingWorkspaceManifest(root), false);
  });

  it("never climbs to an ancestor vault for a nested non-vault directory (`WOS-53`)", () => {
    const fixture = makeFixture();
    const nested = path.join(fixture.root, "some", "nested", "folder");
    fs.mkdirSync(nested, { recursive: true });
    const runtime = makeRuntime(nested);

    const status = workspaceStatus(runtime, {});

    assert.equal(status.initialized, false);
    assert.equal(status.currentWorkspace.workspacePath, nested);
    assert.equal(status.currentWorkspace.nodeCount, 0);
    assert.equal(fs.existsSync(path.join(nested, ".wikiwiz")), false);
  });

  it("keeps every existing initialized counter behavior intact and reports initialized:true", () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture.root);

    const status = workspaceStatus(runtime, { scopeMode: "workspace" });

    assert.equal(status.initialized, true);
    assert.equal(status.activeScopeMode, "workspace");
    assert.ok(status.currentWorkspace.workspaceId.length > 0);
    assert.equal(status.currentWorkspace.name, "WikiWiz Fixture");
    assert.equal(status.currentWorkspace.nodeCount, fixture.nodes.length);
    assert.equal(status.currentWorkspace.inheritedNodeCount, 0);
    assert.equal(status.currentWorkspace.pendingProposalCount, 0);
    assert.equal(status.currentWorkspace.needsReviewCount, 1);
    assert.equal(status.currentWorkspace.unresolvedMissCount, 0);
    // `HOST_RPC_READ_MODE` serves the live working tree, which carries no commit OID.
    assert.equal(status.currentWorkspace.commitSha, null);
    assert.equal(status.currentWorkspace.canonicalRef, "refs/heads/main");
  });

  it("still rejects an unknown scopeMode before reporting initialization", () => {
    const root = makeTempDir();
    const runtime = makeRuntime(root);
    assert.throws(
      () => workspaceStatus(runtime, { scopeMode: "nonsense" as never }),
      (error: unknown) =>
        error instanceof WikiWizHostError && error.code === "VALIDATION_ERROR",
    );
  });
});

/* ================================================================================================ */
/* 2. Bounded, secret-safe scanner                                                                  */
/* ================================================================================================ */

describe("Sprint 8 onboarding (`D011`, `WOS-74`): bounded secret-safe project scanner", () => {
  it("discovers orientation docs, manifests, docs and ADR trees in priority order", () => {
    const root = makeNamedTempDir("ledger-core");
    seedBrownfieldRepo(root);

    const scan = scanProjectForOnboarding({ workspacePath: root });

    const paths = scan.sources.map((source) => source.relativePath);
    const kindOf = (relativePath: string): string => {
      const source = scan.sources.find((item) => item.relativePath === relativePath);
      assert.ok(source !== undefined, `expected "${relativePath}" to be discovered`);
      return source.kind;
    };

    assert.equal(kindOf("README.md"), "readme");
    assert.equal(kindOf("AGENTS.md"), "agent-guide");
    assert.equal(kindOf("CONTRIBUTING.md"), "doc");
    assert.equal(kindOf("ARCHITECTURE.md"), "doc");
    assert.equal(kindOf("package.json"), "manifest");
    assert.equal(kindOf("pnpm-workspace.yaml"), "manifest");
    assert.equal(kindOf("go.mod"), "manifest");
    assert.equal(kindOf("docs/overview.md"), "doc");
    assert.equal(kindOf("docs/adr/0001-immutable-journal.md"), "doc");
    assert.equal(kindOf("adr/0002-webhook-replay.md"), "adr");

    // Orientation and manifests precede the documentation tree so the prompt budget is spent well.
    assert.ok(paths.indexOf("README.md") < paths.indexOf("docs/overview.md"));
    assert.ok(paths.indexOf("package.json") < paths.indexOf("docs/overview.md"));

    assert.equal(scan.projectName, "Ledger Core");
    assert.equal(scan.workspacePath, root);
    assert.equal(scan.gitAvailable, false);
    assert.deepEqual(scan.recentCommitSubjects, []);
    assert.ok(scan.totalScannedBytes > 0);
    assert.equal(
      scan.totalScannedBytes,
      scan.sources.reduce((sum, source) => sum + source.byteLength, 0),
    );
    assert.match(
      scan.sources.find((source) => source.relativePath === "README.md")?.summary ?? "",
      /double-entry journal entries/u,
    );
  });

  it("never surfaces secrets, credentials, lockfiles, binaries, or excluded build directories", () => {
    const root = makeTempDir();
    seedBrownfieldRepo(root);

    const scan = scanProjectForOnboarding({ workspacePath: root });
    const paths = scan.sources.map((source) => source.relativePath);

    for (const excluded of [
      ".env",
      ".env.local",
      "certs/tls.pem",
      "config/client_secret.json",
      "node_modules/react/README.md",
      "dist/bundle.md",
      "coverage/report.md",
      "vendor/lib/notes.md",
      ".worktrees/wos-1/README.md",
      ".wikiwiz/index.sqlite",
      "pnpm-lock.yaml",
      "docs/diagram.png",
    ]) {
      assert.equal(paths.includes(excluded), false, `"${excluded}" must never be scanned`);
    }
    for (const relativePath of paths) {
      assert.equal(
        isOnboardingSourceExcluded(relativePath),
        false,
        `"${relativePath}" passed the locked secret/excluded predicate`,
      );
    }

    const serialized = JSON.stringify(scan);
    assert.equal(serialized.includes("hunter2-prod-password"), false);
    assert.equal(serialized.includes("sk_live_do_not_leak"), false);
    assert.equal(serialized.includes("BEGIN PRIVATE KEY"), false);
  });

  it("bounds the scan by file count and per-file byte cap", () => {
    const root = makeTempDir();
    writeFile(root, "README.md", "# Bounded\n\nSmall orientation document.\n");
    writeFile(root, "package.json", JSON.stringify({ name: "bounded-project" }));
    writeFile(root, "docs/huge.md", `# Huge\n\n${"x".repeat(80 * 1024)}\n`);
    for (let index = 0; index < 24; index += 1) {
      writeFile(
        root,
        `docs/page-${String(index).padStart(2, "0")}.md`,
        `# Page ${index}\n\nDocumentation page ${index} for the bounded scan.\n`,
      );
    }

    const scan = scanProjectForOnboarding({ workspacePath: root });

    assert.equal(
      scan.sources.some((source) => source.relativePath === "docs/huge.md"),
      false,
      "a file above the per-file byte cap must be skipped",
    );
    assert.ok(scan.sources.length <= 32, `expected a bounded source list, got ${scan.sources.length}`);
    assert.ok(
      scan.sources.filter((source) => source.relativePath.startsWith("docs/")).length <= 12,
      "the documentation tree is capped",
    );
    assert.ok(scan.totalScannedBytes <= 512 * 1024);
  });

  it("degrades gracefully on non-Git folders and repositories without commits", () => {
    const plain = makeTempDir();
    writeFile(plain, "README.md", "# Plain folder\n\nNo Git repository lives here.\n");
    assert.deepEqual(readRecentCommitSubjects(plain), []);
    assert.equal(scanProjectForOnboarding({ workspacePath: plain }).gitAvailable, false);

    const emptyRepo = makeTempDir();
    writeFile(emptyRepo, "README.md", "# Fresh repo\n\nInitialized but never committed.\n");
    gitRun(emptyRepo, ["init", "--initial-branch=main"]);
    assert.deepEqual(readRecentCommitSubjects(emptyRepo), []);
    assert.equal(scanProjectForOnboarding({ workspacePath: emptyRepo }).gitAvailable, true);
  });

  it("reads at most 20 recent commit subjects from a real repository", () => {
    const repo = makeTempDir();
    writeFile(repo, "README.md", "# History\n\nCommit history fixture.\n");
    gitRun(repo, ["init", "--initial-branch=main"]);
    gitRun(repo, ["config", "user.email", "onboarding@example.com"]);
    gitRun(repo, ["config", "user.name", "Onboarding Fixture"]);
    gitRun(repo, ["add", "-A"]);
    gitRun(repo, ["commit", "-m", "Seed repository"]);
    for (let index = 0; index < 24; index += 1) {
      fs.appendFileSync(path.join(repo, "README.md"), `\nChange ${index}\n`);
      gitRun(repo, ["add", "-A"]);
      gitRun(repo, ["commit", "-m", `Add idempotency guard ${index}`]);
    }

    const subjects = readRecentCommitSubjects(repo);
    assert.equal(subjects.length, ONBOARDING_MAX_RECENT_COMMITS);
    assert.equal(subjects[0], "Add idempotency guard 23");
    assert.equal(readRecentCommitSubjects(repo, 2).length, 2);

    const scan = scanProjectForOnboarding({ workspacePath: repo });
    assert.equal(scan.recentCommitSubjects.length, ONBOARDING_MAX_RECENT_COMMITS);
  });

  it("rejects a missing directory and a non-directory scan root", () => {
    const root = makeTempDir();
    const missing = path.join(root, "does-not-exist");
    assert.throws(
      () => resolveOnboardingScanRoot(missing),
      (error: unknown) => error instanceof WikiWizHostError && error.code === "NOT_FOUND",
    );
    writeFile(root, "README.md", "# File\n\nNot a directory.\n");
    assert.throws(
      () => resolveOnboardingScanRoot(path.join(root, "README.md")),
      (error: unknown) => error instanceof WikiWizHostError && error.code === "VALIDATION_ERROR",
    );
  });

  it("humanizes project labels and summarizes manifests deterministically", () => {
    assert.equal(humanizeProjectLabel("@acme/ledger-core"), "Ledger Core");
    assert.equal(humanizeProjectLabel("acme_payments"), "Acme Payments");
    assert.equal(humanizeProjectLabel(""), "Project");
    assert.equal(
      deriveOnboardingProjectName("/tmp/acme-payments", null),
      "Acme Payments",
    );
    assert.equal(
      deriveOnboardingProjectName("/tmp/unknown-folder", JSON.stringify({ name: "@acme/ledger-core" })),
      "Unknown Folder",
    );
    assert.match(
      summarizeOnboardingSource(
        "package.json",
        JSON.stringify({ name: "@acme/ledger", scripts: { test: "node --test" } }),
        "manifest",
      ),
      /Package @acme\/ledger\./u,
    );
    assert.match(
      summarizeOnboardingSource("pnpm-workspace.yaml", "packages:\n  - packages/*\n", "manifest"),
      /Workspace package globs: packages\/\*\./u,
    );
  });
});

/* ================================================================================================ */
/* 3. `onboarding.preview`                                                                          */
/* ================================================================================================ */

describe("Sprint 8 onboarding (`D011`, `WOS-74`): onboarding.preview", () => {
  it("returns bounded secret-free sources and live aiSettings with zero sidecars", async () => {
    const root = makeNamedTempDir("ledger-core");
    seedBrownfieldRepo(root);
    const aiSettings = createWikiWizAiSettingsStore({});

    const preview = await onboardingPreview(root, {}, undefined, { aiSettings });

    assert.equal(preview.workspacePath, root);
    assert.equal(preview.projectName, "Ledger Core");
    assert.equal(preview.alreadyInitialized, false);
    assert.ok(preview.sources.length >= 6);
    assert.deepEqual(preview.recentCommitSubjects, []);
    assert.ok(preview.totalScannedBytes > 0);
    assert.equal(preview.totalScannedBytes, preview.sources.reduce((sum, item) => sum + item.byteLength, 0));

    const readme = preview.sources.find((source) => source.relativePath === "README.md");
    assert.ok(readme !== undefined);
    assert.equal(readme.kind, "readme");
    assert.ok(readme.byteLength > 0);
    assert.match(readme.summary, /double-entry journal entries/u);

    // `D010`: the live model/token disclosure travels with the preview.
    assert.equal(typeof preview.aiSettings.autoCaptureEnabled, "boolean");
    assert.equal(Array.isArray(preview.aiSettings.availableModels), true);
    assert.equal(preview.aiSettings.persistenceMode, "memory");

    // Secret-free wire payload. The fixture seeds a decoy `.wikiwiz/index.sqlite`; preview must
    // add no manifest and no new sidecar before explicit onboarding.
    const serialized = JSON.stringify(preview);
    assert.equal(serialized.includes("hunter2-prod-password"), false);
    assert.equal(serialized.includes("sk_live_do_not_leak"), false);
    assert.deepEqual(fs.readdirSync(path.join(root, ".wikiwiz")), ["index.sqlite"]);
    assert.equal(hasOnboardingWorkspaceManifest(root), false);
  });

  it("reports alreadyInitialized:true for an existing vault without touching it", async () => {
    const fixture = makeFixture();
    fixture.write(
      "README.md",
      "# Fixture Project\n\nAn already initialized WikiWiz vault being inspected.\n",
    );
    fixture.gitCommitAll("add orientation readme");
    const aiSettings = createWikiWizAiSettingsStore({});

    const preview = await onboardingPreview(fixture.root, {}, undefined, { aiSettings });

    assert.equal(preview.alreadyInitialized, true);
    assert.ok(preview.projectName.length > 0);
    assert.deepEqual(
      preview.sources.map((source) => source.relativePath),
      ["README.md"],
      "the WikiWiz wiki/ tree is not a project source",
    );
  });

  it("rejects a missing directory with NOT_FOUND instead of VAULT_NOT_FOUND", async () => {
    const root = makeTempDir();
    const aiSettings = createWikiWizAiSettingsStore({});
    await assertHostErrorCode(
      onboardingPreview(path.join(root, "missing"), {}, undefined, { aiSettings }),
      "NOT_FOUND",
      "onboarding.preview missing directory",
    );
  });

  it("is reachable through the composed Host service with calm uninitialized status", async () => {
    const root = makeNamedTempDir("ledger-core");
    seedBrownfieldRepo(root);
    const registryPath = path.join(makeTempDir(), "registry.json");
    const handle = createWikiWizHostService({
      defaultWorkspacePath: root,
      workspaceRegistryPath: registryPath,
    });
    cleanups.push(() => {
      handle.close();
    });

    const status = await handle.service["workspace.status"]({}, {});
    assert.equal(status.initialized, false);

    const preview = await handle.service["onboarding.preview"]({}, {});
    assert.equal(preview.alreadyInitialized, false);
    assert.equal(preview.projectName, "Ledger Core");
    assert.ok(preview.sources.length >= 1);
  });
});

/* ================================================================================================ */
/* 4. `onboarding.run`                                                                              */
/* ================================================================================================ */

describe("Sprint 8 onboarding (`D011`, `WOS-74`): onboarding.run", () => {
  it("empty-vault mode writes a schema-valid manifest, an empty wiki/, zero proposals, zero LLM calls", async () => {
    const root = makeNamedTempDir("ledger-core");
    seedBrownfieldRepo(root);
    const runtime = makeRuntime(root);
    const recording = createRecordingAdapter(validStarterPackJson());

    const result = await onboardingRun(root, { mode: "empty-vault" }, undefined, {
      runtime,
      llm: recording.adapter,
    });

    assert.equal(result.initialized, true);
    assert.equal(result.mode, "empty-vault");
    assert.equal(result.createdConfigPath, ONBOARDING_CREATED_CONFIG_PATH);
    assert.deepEqual(result.stagedProposals, []);
    assert.deepEqual(result.starterDrafts, []);
    assert.equal(result.usedLlm, false);
    assert.equal(recording.calls(), 0, "empty-vault must make zero ctx.llm calls");

    const manifestPath = path.join(root, ".wikiwiz", "config.yaml");
    const raw = fs.readFileSync(manifestPath, "utf8");
    const parsed = parseWorkspaceManifest(raw, { relativePath: ".wikiwiz/config.yaml" });
    assert.ok(parsed.manifest !== null, "generated manifest must parse");
    assert.deepEqual(
      parsed.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
      [],
    );
    assert.equal(parsed.manifest.workspace.id, "ledger-core");
    assert.equal(parsed.manifest.workspace.name, "Ledger Core");
    assert.equal(parsed.manifest.workspace.role, "product-workspace");
    assert.equal(parsed.manifest.workspace.nodesDir, "wiki");
    assert.equal(parsed.manifest.storage.canonicalRef, "refs/heads/main");
    assert.deepEqual(parsed.manifest.ontology.packs, ["wizos-core-v1"]);

    const nodesDir = path.join(root, "wiki");
    assert.equal(fs.statSync(nodesDir).isDirectory(), true);
    assert.deepEqual(fs.readdirSync(nodesDir), []);
    assert.deepEqual(listMarkdownFiles(nodesDir), []);

    // `empty-vault` never opens a sidecar: staging stays untouched.
    assert.equal(fs.existsSync(path.join(root, ".wikiwiz", "staging.sqlite")), false);

    // The vault now answers as initialized with zero nodes.
    const status = workspaceStatus(runtime, {});
    assert.equal(status.initialized, true);
    assert.equal(status.currentWorkspace.nodeCount, 0);
  });

  it("starter-pack mode stages home.md plus 3..6 curated drafts and writes zero wiki/ files (D003)", async () => {
    const root = makeTempDir();
    seedBrownfieldRepo(root);
    const runtime = makeRuntime(root);
    const recording = createRecordingAdapter(validStarterPackJson());

    const result = await onboardingRun(root, {}, undefined, {
      runtime,
      llm: recording.adapter,
    });

    assert.equal(result.initialized, true);
    assert.equal(result.mode, "starter-pack");
    assert.equal(result.usedLlm, true);
    assert.equal(result.fallbackReason, undefined);
    assert.equal(recording.calls(), 1, "starter-pack makes exactly one ctx.llm call");

    assert.ok(result.stagedProposals.length >= 4, "expected wiki/home.md plus >= 3 companions");
    assert.ok(result.stagedProposals.length <= 7, "expected at most 6 companions plus home");
    assert.equal(result.stagedProposals[0]?.targetRelativePath, "wiki/home.md");
    assert.equal(result.stagedProposals[0]?.targetNodeId, "home");
    assert.ok(result.starterDrafts !== undefined);
    assert.equal(result.starterDrafts.length, result.stagedProposals.length);

    for (const summary of result.stagedProposals) {
      assert.equal(summary.operation, "create-node");
      assert.equal(summary.targetNodeExists, false);
      assert.equal(summary.producerId, "wikiwiz-onboarding");
      assert.equal(summary.modelTier, "economy");
      assert.ok(summary.proposalId.length > 0);
      assert.ok(summary.humanBrief !== undefined);
      // Uncut 4-part `D010` Human Review Brief.
      assert.ok(summary.humanBrief.context.length >= 12);
      assert.ok(summary.humanBrief.proposedChange.length >= 12);
      assert.ok(summary.humanBrief.whyItMatters.length >= 12);
      assert.ok(summary.humanBrief.whyHumanNeeded.length >= 12);
    }
    assert.deepEqual(
      result.stagedProposals.map((summary) => summary.candidateNodeType).slice(1).sort(),
      ["architecture", "landmine", "playbook", "vision"],
    );

    // `D003`: no uncertified `active-truth` document is written to disk before human sign-off.
    assert.deepEqual(listMarkdownFiles(path.join(root, "wiki")), []);

    // Every draft reached `.wikiwiz/staging.sqlite` as a pending proposal.
    const prepared = runtime.prepare();
    const pending = prepared.stagingStore.listProposals({ status: "pending" });
    assert.equal(pending.length, result.stagedProposals.length);
    for (const record of pending) {
      assert.equal(record.operation, "create-node");
      assert.equal(record.candidateEpistemicStatus, "active-truth");
      assert.equal(record.targetRelativePath.endsWith(".md"), true);
    }
  });

  it("feeds only secret-free repository excerpts into the synthesis prompt", async () => {
    const root = makeTempDir();
    seedBrownfieldRepo(root);
    const runtime = makeRuntime(root);
    const recording = createRecordingAdapter(validStarterPackJson());

    await onboardingRun(root, {}, undefined, { runtime, llm: recording.adapter });

    assert.equal(recording.prompts.length, 1);
    const captured = recording.prompts[0];
    assert.ok(captured !== undefined);
    assert.equal(captured.purpose, "wikiwiz-project-onboarding");
    const prompt = recording.text();
    assert.match(prompt, /Ledger Core records immutable double-entry journal entries/u);
    assert.equal(prompt.includes("hunter2-prod-password"), false);
    assert.equal(prompt.includes("sk_live_do_not_leak"), false);
    assert.equal(prompt.includes(".env"), false);
    assert.equal(prompt.includes("BEGIN PRIVATE KEY"), false);
  });

  it("falls back deterministically when the model output is rejected", async () => {
    const root = makeTempDir();
    seedBrownfieldRepo(root);
    const runtime = makeRuntime(root);
    const recording = createRecordingAdapter("not a starter pack at all");

    const result = await onboardingRun(root, {}, undefined, { runtime, llm: recording.adapter });

    assert.equal(result.usedLlm, false);
    assert.equal(result.fallbackReason, ONBOARDING_LLM_REJECTED_FALLBACK_REASON);
    assert.equal(recording.calls(), 1);
    assert.equal(result.stagedProposals.length, 5, "deterministic fallback stages home + 4 companions");
    assert.deepEqual(listMarkdownFiles(path.join(root, "wiki")), []);
    assert.deepEqual(
      result.stagedProposals.map((summary) => summary.candidateNodeType).sort(),
      ["architecture", "landmine", "playbook", "playbook", "vision"],
    );
  });

  it("stages the deterministic starter pack offline with zero ctx.llm calls", async () => {
    const root = makeTempDir();
    seedBrownfieldRepo(root);
    const runtime = makeRuntime(root);

    const offline = createOfflineLlmAdapter();
    const result = await onboardingRun(root, {}, undefined, { runtime, llm: offline });

    assert.equal(result.usedLlm, false);
    assert.equal(result.fallbackReason, ONBOARDING_OFFLINE_FALLBACK_REASON);
    assert.equal(result.stagedProposals.length, 5);
    assert.deepEqual(listMarkdownFiles(path.join(root, "wiki")), []);

    // A completely omitted adapter behaves the same way.
    const second = makeTempDir();
    seedBrownfieldRepo(second);
    const secondRuntime = makeRuntime(second);
    const withoutAdapter = await onboardingRun(second, {}, undefined, { runtime: secondRuntime });
    assert.equal(withoutAdapter.usedLlm, false);
    assert.equal(withoutAdapter.fallbackReason, ONBOARDING_OFFLINE_FALLBACK_REASON);
    assert.equal(withoutAdapter.stagedProposals.length, 5);
  });

  it("refuses to clobber an existing vault that already holds canonical nodes", async () => {
    const fixture = makeFixture();
    const runtime = makeRuntime(fixture.root);
    const configPath = path.join(fixture.root, ".wikiwiz", "config.yaml");
    const before = fs.readFileSync(configPath, "utf8");
    const beforeNodes = listMarkdownFiles(path.join(fixture.root, "wiki"));
    const recording = createRecordingAdapter(validStarterPackJson());

    await assertHostErrorCode(
      onboardingRun(fixture.root, {}, undefined, { runtime, llm: recording.adapter }),
      "VALIDATION_ERROR",
      "onboarding.run over an initialized vault",
    );

    assert.equal(recording.calls(), 0, "no model call is spent on a refused run");
    assert.equal(fs.readFileSync(configPath, "utf8"), before, "the existing manifest is untouched");
    assert.deepEqual(
      listMarkdownFiles(path.join(fixture.root, "wiki")),
      beforeNodes,
      "a refused run writes no canonical node",
    );
  });

  it("allows re-running onboarding over an already-initialized 0-node vault", async () => {
    const fixture = makeFixture({ nodes: [], initGit: true });
    const runtime = makeRuntime(fixture.root);
    const configPath = path.join(fixture.root, ".wikiwiz", "config.yaml");
    const before = fs.readFileSync(configPath, "utf8");
    const recording = createRecordingAdapter(validStarterPackJson());

    const result = await onboardingRun(fixture.root, {}, undefined, {
      runtime,
      llm: recording.adapter,
    });

    assert.equal(result.usedLlm, true);
    assert.ok(result.stagedProposals.length >= 4);
    assert.equal(
      fs.readFileSync(configPath, "utf8"),
      before,
      "an existing manifest is never rewritten",
    );
    assert.deepEqual(listMarkdownFiles(path.join(fixture.root, "wiki")), []);
  });

  it("rejects an unsupported mode and a missing directory before writing anything", async () => {
    const root = makeTempDir();
    const runtime = makeRuntime(root);

    await assertHostErrorCode(
      onboardingRun(root, { mode: "auto-commit" as never }, undefined, { runtime }),
      "VALIDATION_ERROR",
      "onboarding.run unsupported mode",
    );
    assert.equal(fs.existsSync(path.join(root, ".wikiwiz")), false);

    await assertHostErrorCode(
      onboardingRun(path.join(root, "missing"), {}, undefined, { runtime: makeRuntime(root) }),
      "NOT_FOUND",
      "onboarding.run missing directory",
    );
    assert.equal(fs.existsSync(path.join(root, "missing")), false);

    await assertHostErrorCode(
      onboardingRun(root, { projectName: "   " }, undefined, { runtime }),
      "VALIDATION_ERROR",
      "onboarding.run blank projectName",
    );
  });

  it("honors an explicit projectName override in the manifest and starter prose", async () => {
    const root = makeTempDir();
    seedBrownfieldRepo(root);
    const runtime = makeRuntime(root);
    const recording = createRecordingAdapter(validStarterPackJson());

    const result = await onboardingRun(root, { projectName: "Acme Settlement" }, undefined, {
      runtime,
      llm: recording.adapter,
    });

    assert.equal(result.workspaceId, "acme-settlement");
    const parsed = parseWorkspaceManifest(
      fs.readFileSync(path.join(root, ".wikiwiz", "config.yaml"), "utf8"),
      { relativePath: ".wikiwiz/config.yaml" },
    );
    assert.equal(parsed.manifest?.workspace.id, "acme-settlement");
    assert.equal(parsed.manifest?.workspace.name, "Acme Settlement");
  });

  it("is reachable through the composed Host service end to end", async () => {
    const root = makeTempDir();
    seedBrownfieldRepo(root);
    const registryPath = path.join(makeTempDir(), "registry.json");
    const handle = createWikiWizHostService({
      defaultWorkspacePath: root,
      workspaceRegistryPath: registryPath,
    });
    cleanups.push(() => {
      handle.close();
    });

    const run = await handle.service["onboarding.run"]({ mode: "empty-vault" }, {});
    assert.equal(run.initialized, true);
    assert.equal(run.mode, "empty-vault");

    const status = await handle.service["workspace.status"]({}, {});
    assert.equal(status.initialized, true);
    assert.equal(status.currentWorkspace.nodeCount, 0);
  });
});

/* ================================================================================================ */
/* 5. Manifest rendering helpers (`D011` config bootstrap)                                          */
/* ================================================================================================ */

describe("Sprint 8 onboarding (`D011`, `WOS-74`): generated manifest hygiene", () => {
  it("slugifies ids and keeps YAML labels free of structural characters", () => {
    assert.equal(slugifyOnboardingWorkspaceId("Acme Ledger Core"), "acme-ledger-core");
    assert.equal(slugifyOnboardingWorkspaceId("!!!"), "workspace");
    assert.equal(slugifyOnboardingWorkspaceId("  Acme: Payments #1  "), "acme-payments-1");

    const yaml = renderOnboardingWorkspaceConfig({
      workspaceId: "acme-ledger-core",
      workspaceName: "Acme: Payments #1",
    });
    assert.equal(yaml.includes("#1"), false, "a '#' must not start a YAML comment mid-value");
    const parsed = parseWorkspaceManifest(yaml, { relativePath: ".wikiwiz/config.yaml" });
    assert.ok(parsed.manifest !== null);
    assert.deepEqual(
      parsed.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
      [],
    );
    assert.equal(parsed.manifest.workspace.id, "acme-ledger-core");
    assert.equal(parsed.manifest.workspace.name, "Acme Payments 1");
  });
});
