/**
 * Sprint 16 Wave 2b DSH host bridge wiring (`WOS-157`).
 *
 * Verifies:
 * 1. DSH tool context carries `harness: "dsh"` and `resolveRecentChangesStore` / `recentChangesStore`.
 * 2. `managed-separate` vaults resolve through the DSH host tool/index path without climbing to an
 *    unrelated `in-repo` ancestor vault.
 * 3. `workspace.discoverOpenFolders` reflects `supportsNativePicker` (preferring an explicit host
 *    `pickFolder` adapter when passed) and forwards `matchedBackupSlugResolver`.
 * 4. Toggling `autoReviewFinishedChats` via `ai.updateGlobalSettings` invalidates the DSH
 *    `aiSettings` read immediately.
 * 5. `createDshHostAgentCliFallbackAdapter` detects available CLI without network calls or `argv`
 *    secrets, and `service.ts` surfaces `hostAgentAvailable` when `ctx.llm` is unavailable.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { openRecentChangesStore } from "@wikiwiz/core";
import { isHostAgentLlmAdapter } from "@wikiwiz/runtime";

import type {
  DshDisposer,
  DshHostContext,
  DshToolDefinition,
  DshToolExecutionContext,
} from "../../src/contracts/dsh-sdk.js";
import { createWikiWizAiSettingsStore } from "../../src/host/ai-settings.js";
import { apply } from "../../src/host/index.js";
import { createDshHostAgentCliFallbackAdapter } from "../../src/host/llm.js";
import { SessionGuardrailLedger } from "../../src/host/pre-execute-gate.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import {
  createDefaultHostToolDependencies,
  registerWikiWizHostTools,
} from "../../src/host/tools.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";

function makeTempDir(t: { after: (fn: () => void) => void }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# Test Project\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
}

function withEnv<T>(
  overrides: Readonly<Record<string, string | undefined>>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of previous.entries()) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    });
}

describe("Sprint 16 DSH host bridge wiring (WOS-157)", () => {
  it("passes harness='dsh' and Tier 2 recentChangesStore into DSH agent tools", async (t) => {
    const fixture = createVaultFixture(t);
    const stagingDbPath = path.join(fixture.root, ".wikiwiz", "staging.sqlite");
    const store = openRecentChangesStore(stagingDbPath);
    t.after(() => store.close());

    const registered = new Map<string, DshToolDefinition<any, any>>();
    const ctx: DshHostContext = {
      tools: {
        register(def) {
          registered.set(def.name, def);
          return () => {
            registered.delete(def.name);
          };
        },
      },
    };

    const ledger = new SessionGuardrailLedger();
    const dispose = registerWikiWizHostTools(ctx, {
      ledger,
      recentChangesStore: store,
    });
    t.after(dispose);

    const submitTool = registered.get("proposals_submit");
    assert.ok(submitTool !== undefined, "proposals_submit should be registered");

    const execCtx: DshToolExecutionContext = {
      signal: new AbortController().signal,
      agent: {
        id: "agent-1",
        sessionId: "dsh-session-wos157",
        ctx: {
          get: (key: string) =>
            key === "workingDirectory" ? { ensure: async () => fixture.root } : undefined,
        },
      },
    };

    const result = (await submitTool.execute(
      {
        operation: "create-node",
        target_node_id: "note-dsh-tier2-receipt",
        candidate_node_type: "note",
        candidate_epistemic_status: "exploratory",
        target_relative_path: "wiki/note-dsh-tier2-receipt.md",
        proposed_markdown: [
          "---",
          "id: note-dsh-tier2-receipt",
          "type: note",
          "status: exploratory",
          "owners: [john]",
          "---",
          "",
          "# DSH Tier 2 auto-save receipt",
          "",
          "Captured from DSH agent tool.",
          "",
        ].join("\n"),
        rationale: "Verify harness=dsh and recentChangesStore receipt recording.",
      },
      execCtx,
    )) as {
      readonly status: string;
      readonly proposalId: string;
    };

    assert.equal(result.status, "accepted");
    const recorded = store.listChanges({ limit: 10 });
    assert.equal(recorded.length, 1, "Tier 2 recentChangesStore should record the auto-save receipt");
    assert.equal(recorded[0]?.tier, "auto-saved");
    assert.equal(recorded[0]?.nodeId, "note-dsh-tier2-receipt");
  });

  it("resolves managed-separate vaults through DSH tools and apply(ctx) without ancestor climbing", async (t) => {
    const homeDir = makeTempDir(t, "wos157-home-");
    const projectDir = makeTempDir(t, "wos157-managed-proj-");
    initGitRepo(projectDir);

    // Configure managed-separate storage via the real host service entrypoint.
    const setupHandle = createWikiWizHostService({
      defaultWorkspacePath: projectDir,
      workspaceRegistryPath: path.join(homeDir, "registry.json"),
      homeDir,
      harness: "dsh",
    });
    await setupHandle.service["storage.configure"](
      { workspacePath: projectDir, mode: "managed-separate" },
      {},
    );
    setupHandle.close();

    await withEnv({ WIKIWIZ_HOME: homeDir }, async () => {
      // 1. `createDefaultHostToolDependencies().openRuntime(projectDir)` resolves the managed vault.
      const deps = createDefaultHostToolDependencies();
      assert.ok(deps.resolveRecentChangesStore !== undefined);
      assert.ok(deps.resolveVaultLocation !== undefined);

      const runtime = deps.openRuntime(projectDir);
      const snapshot = runtime.readSnapshot();
      assert.ok(snapshot.manifest.workspace.id.length > 0);
      runtime.close();

      // 2. Non-climbing invariant: an arbitrary subdir inside an `in-repo` ancestor vault
      //    must NOT be promoted to the ancestor vault by `createDefaultHostToolDependencies`.
      const inRepoFixture = createVaultFixture(t);
      const nestedPlainDir = path.join(inRepoFixture.root, "packages", "plain-subdir");
      fs.mkdirSync(nestedPlainDir, { recursive: true });
      assert.throws(() => deps.openRuntime(nestedPlainDir).readSnapshot());

      // 3. `apply(ctx)` with `cwd` at `projectDir` recognizes the managed-separate vault and
      //    wires `/api/wikiwiz/rpc`.
      const registeredTools: DshToolDefinition<any, any>[] = [];
      let rpcFetch: ((req: Request) => Response | Promise<Response>) | undefined;
      const originalCwd = process.cwd();
      process.chdir(projectDir);
      let dispose: DshDisposer | undefined;
      try {
        const ctx: DshHostContext = {
          tools: {
            register(def) {
              registeredTools.push(def);
              return () => {};
            },
          },
          skills: {
            register() {
              return () => {};
            },
            registerProvider() {
              return () => {};
            },
          },
          connection: {
            fetch: {
              register(route) {
                rpcFetch = route.fetch;
                return () => {};
              },
            },
          },
        };
        dispose = apply(ctx);
      } finally {
        process.chdir(originalCwd);
      }
      t.after(() => dispose?.());

      assert.equal(registeredTools.length, 6);
      assert.ok(rpcFetch !== undefined);
      const res = await rpcFetch(
        new Request("http://localhost/api/wikiwiz/rpc", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: "1",
            method: "storage.getStatus",
            params: { workspacePath: projectDir },
          }),
        }),
      );
      assert.equal(res.status, 200);
      const payload = (await res.json()) as {
        readonly ok: boolean;
        readonly result?: { readonly mode?: string };
      };
      assert.equal(payload.ok, true);
      assert.equal(payload.result?.mode, "managed-separate");
    });
  });

  it("wires supportsNativePicker, prefers explicit pickFolder, and forwards matchedBackupSlugResolver", async (t) => {
    const fixture = createVaultFixture(t);
    const homeDir = makeTempDir(t, "wos157-picker-home-");
    const pickedFolder = makeTempDir(t, "wos157-picked-folder-");
    let pickerCalls = 0;

    const handleWithExplicit = createWikiWizHostService({
      defaultWorkspacePath: fixture.root,
      workspaceRegistryPath: path.join(homeDir, "registry.json"),
      homeDir,
      openFolders: () => [{ folderPath: pickedFolder, source: "dsh" }],
      pickFolder: async () => {
        pickerCalls += 1;
        return pickedFolder;
      },
      matchedBackupSlugResolver: (folderPath) =>
        fs.realpathSync(folderPath) === fs.realpathSync(pickedFolder) ? "backup-slug-157" : null,
    });
    t.after(() => handleWithExplicit.close());

    const discovered = await handleWithExplicit.service["workspace.discoverOpenFolders"]({}, {});
    assert.equal(discovered.supportsNativePicker, true);
    const realPickedFolder = fs.realpathSync(pickedFolder);
    const match = discovered.folders.find(
      (f) => fs.realpathSync(f.folderPath) === realPickedFolder,
    );
    assert.ok(match !== undefined);
    assert.equal(match.matchedBackupVaultSlug, "backup-slug-157");

    const picked = await handleWithExplicit.service["workspace.pickFolder"](
      { title: "Select Folder" },
      {},
    );
    assert.equal(pickerCalls, 1);
    assert.equal(picked.supportsNativePicker, true);
    assert.equal(picked.cancelled, false);
    assert.equal(fs.realpathSync(picked.folderPath ?? ""), realPickedFolder);

    // When `supportsNativePicker: false` is explicitly passed and no `pickFolder` is supplied:
    const handleDisabled = createWikiWizHostService({
      defaultWorkspacePath: fixture.root,
      workspaceRegistryPath: path.join(homeDir, "registry2.json"),
      homeDir,
      openFolders: () => [],
      supportsNativePicker: false,
    });
    t.after(() => handleDisabled.close());
    const discoveredDisabled = await handleDisabled.service["workspace.discoverOpenFolders"](
      {},
      {},
    );
    assert.equal(discoveredDisabled.supportsNativePicker, false);
  });

  it("invalidates DSH aiSettings cache immediately when ai.updateGlobalSettings toggles autoReviewFinishedChats", async (t) => {
    const fixture = createVaultFixture(t);
    const homeDir = makeTempDir(t, "wos157-autoreview-home-");

    await withEnv({ WIKIWIZ_HOME: homeDir }, async () => {
      const aiSettings = createWikiWizAiSettingsStore({ homeDir });
      const handle = createWikiWizHostService({
        defaultWorkspacePath: fixture.root,
        workspaceRegistryPath: path.join(homeDir, "registry.json"),
        homeDir,
        aiSettings,
      });
      t.after(() => handle.close());

      // Warm the DSH aiSettings cache before toggling global settings.
      assert.equal(aiSettings.isAutoCaptureEnabled(fixture.root), true);

      await handle.service["ai.updateGlobalSettings"](
        { autoReviewFinishedChats: false },
        {},
      );
      assert.equal(aiSettings.isAutoCaptureEnabled(fixture.root), false);
      assert.equal((await aiSettings.read(fixture.root)).autoCaptureEnabled, false);

      await handle.service["ai.updateGlobalSettings"](
        { autoReviewFinishedChats: true },
        {},
      );
      assert.equal(aiSettings.isAutoCaptureEnabled(fixture.root), true);
      assert.equal((await aiSettings.read(fixture.root)).autoCaptureEnabled, true);
    });
  });

  it("detects host-agent CLI fallback without network calls or argv secrets and reports hostAgentAvailable", async (t) => {
    const fixture = createVaultFixture(t);
    const homeDir = makeTempDir(t, "wos157-cli-home-");

    let capturedCommand = "";
    let capturedArgs: readonly string[] = [];
    let capturedStdin = "";
    const adapter = createDshHostAgentCliFallbackAdapter({
      preferredKind: "claude-code",
      commandExists: (bin) => bin === "claude",
      runCommand: async (input) => {
        capturedCommand = input.command;
        capturedArgs = input.args;
        capturedStdin = input.stdin;
        return { exitCode: 0, stdout: "CLI fallback response", stderr: "" };
      },
    });
    assert.ok(adapter !== undefined);
    assert.equal(isHostAgentLlmAdapter(adapter), true);
    assert.equal(adapter.isAvailable(), true);

    const output = await adapter.complete({
      purpose: "onboarding",
      system: "System instructions",
      user: "User prompt",
      temperature: 0,
      maxTokens: 256,
    });
    assert.equal(output, "CLI fallback response");
    assert.equal(capturedCommand, "claude");
    assert.equal(capturedArgs.includes("User prompt"), false);
    assert.ok(capturedStdin.includes("User prompt"));

    const unavailable = createDshHostAgentCliFallbackAdapter({
      commandExists: () => false,
    });
    assert.equal(unavailable, undefined);

    const handle = createWikiWizHostService({
      defaultWorkspacePath: fixture.root,
      workspaceRegistryPath: path.join(homeDir, "registry.json"),
      homeDir,
      llm: undefined,
      hostAgentAdapter: adapter,
    });
    t.after(() => handle.close());

    const globalSettings = await handle.service["ai.getGlobalSettings"]({}, {});
    assert.equal(globalSettings.capabilities.hostBuiltinAvailable, false);
    assert.equal(globalSettings.capabilities.hostAgentAvailable, true);
    assert.equal(globalSettings.capabilities.planeA, "host-agent");
    assert.equal(globalSettings.capabilities.planeB, "rules-only");
  });

  it("defaults updateCheck.defaultHostChannel='dsh' and returns Plugin Manager fallback (WOS-209)", async (t) => {
    const fixture = createVaultFixture(t);
    const homeDir = makeTempDir(t, "wos209-dsh-update-");
    const handle = createWikiWizHostService({
      defaultWorkspacePath: fixture.root,
      workspaceRegistryPath: path.join(homeDir, "registry.json"),
      homeDir,
      updateCheck: {
        homeDir,
        env: {},
        currentVersion: "1.0.0",
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ version: "1.1.0" }),
        }),
      },
    });
    t.after(() => handle.close());

    const checked = await handle.service["app.checkUpdate"]({}, {});
    assert.equal(checked.status, "update-available");
    assert.equal(checked.installProvenance, "dsh");
    assert.equal(checked.canSelfUpdate, false);
    assert.equal(checked.selfUpdateUnsupportedReason, "Update in Plugin Manager.");
    assert.equal(checked.manualUpgradeCommand, null);
    assert.equal(checked.releaseNotesUrl, checked.releaseUrl);

    const applied = await handle.service["update.apply"]({ targetVersion: "1.1.0" }, {});
    assert.equal(applied.applied, false);
    assert.equal(applied.installProvenance, "dsh");
    assert.equal(applied.restartRequired, false);
    assert.equal(applied.manualFallbackCommand, null);
    assert.equal(applied.error, "Update in Plugin Manager.");
  });
});
