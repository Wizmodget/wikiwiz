/**
 * Live-Entrypoint E2E Tests for VS Code 1-Click Auto-Update Provenance &
 * `managed-separate` / Multi-Root `fs.watch` (`WOS-220`, `WOS-209`).
 *
 * Drives the real `activate()` entrypoint in both in-process and stdio-worker modes
 * without manually injecting `vscodeCanInstallExtension`, verifying:
 * - `extensionMode === 1` + `workbench.extensions.installExtension` present
 *   => `canSelfUpdate: true`, `installProvenance: "vscode"`, `selfUpdateUnsupportedReason: null`
 * - `extensionMode === 2` (Extension Development)
 *   => `canSelfUpdate: false`, `installProvenance: "source-checkout"`,
 *      `selfUpdateUnsupportedReason: "Installed from local source."`
 * - `extensionMode === 1` + `workbench.extensions.installExtension` absent
 *   => `canSelfUpdate: false`, `installProvenance: "vscode"`,
 *      `selfUpdateUnsupportedReason: "Open Extensions to update."`
 * - `createStagingDbWatcher` and `activate()` emit `ww:inbox-changed` when
 *   `.wikiwiz/staging.sqlite` updates inside a `managed-separate` vault bound
 *   to an open workspace folder (using an isolated temp `WIKIWIZ_HOME`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  readStorageBindings,
  resolveCanonicalProjectRoot,
  upsertStorageBinding,
  writeStorageBindings,
} from "@wikiwiz/runtime";

import {
  MockUri,
  createMockVscode,
  installMockVscode,
  type MockWebviewView,
} from "./helpers/mock-vscode.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "wos-220-wikiwiz-home-"));
process.env.WIKIWIZ_HOME = isolatedHome;
process.env.WIKIWIZ_NO_UPDATE_CHECK = "1";

interface MockVscodeModule {
  __install(api: Record<string, unknown>): void;
}

function createMemento(): {
  keys(): readonly string[];
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Promise<void>;
} {
  const store = new Map<string, unknown>();
  return {
    keys: () => [...store.keys()],
    get: <T>(key: string): T | undefined => store.get(key) as T | undefined,
    update: async (key: string, value: unknown): Promise<void> => {
      store.set(key, value);
    },
  };
}

function createExtensionContext(extensionMode: number): Record<string, unknown> {
  return {
    subscriptions: [],
    extensionMode,
    extensionUri: MockUri.file(pkgRoot),
    extensionPath: pkgRoot,
    workspaceState: createMemento(),
    globalState: createMemento(),
    storageUri: MockUri.file(path.join(isolatedHome, "vscode-storage")),
    globalStorageUri: MockUri.file(path.join(isolatedHome, "vscode-global-storage")),
  };
}

function responseOf(envelope: unknown): {
  ok: boolean;
  result?: Record<string, unknown>;
  error?: { code: string; message: string };
} {
  return envelope as {
    ok: boolean;
    result?: Record<string, unknown>;
    error?: { code: string; message: string };
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function checkUpdateViaActivate(options: {
  readonly backendMode: "in-process" | "stdio-worker";
  readonly extensionMode: number;
  readonly commands: readonly string[];
}): Promise<{
  readonly actualBackendMode: string;
  readonly result: Record<string, unknown>;
}> {
  const fixture = createVaultFixture({
    workspaceId: `wos-220-${options.backendMode}-${options.extensionMode}`,
    name: "WOS-220 Update Provenance Fixture",
  });
  const mock = createMockVscode({ workspaceRoots: [fixture.root] });
  const commandsApi = mock.api.commands as unknown as {
    getCommands?: (filterInternal?: boolean) => Promise<string[]>;
  };
  commandsApi.getCommands = async () => {
    await delay(20);
    return [...options.commands];
  };

  installMockVscode(mock);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mock.api);

  const extension = await import("../src/extension.js");
  const runtime = extension.activate(createExtensionContext(options.extensionMode) as never, {
    skipLlmProbe: true,
    workspaceRegistryPath: path.join(isolatedHome, `registry-${options.backendMode}.json`),
    ...(options.backendMode === "stdio-worker"
      ? {
          forceStdioFallback: true,
          nodeBin: process.execPath,
          workerScriptPath: path.join(pkgRoot, "dist/extension.cjs"),
        }
      : {}),
  });

  try {
    const panel = runtime.openPanel({ kind: "workspace" });
    assert.ok(panel, "expected editor panel to open");
    const webview = mock.panel()?.webview;
    assert.ok(webview, "expected mock webview");
    webview.fire({ type: "ww:ready", surface: "editor-panel" });

    // Send `workspace.status` immediately before `app.checkUpdate` (while `getCommands` is still
    // pending for 20ms) to prove zero startup race in both in-process and stdio-worker modes.
    const statusResponse = responseOf(await webview.request("workspace.status", {}));
    assert.equal(statusResponse.ok, true, JSON.stringify(statusResponse.error));

    const response = responseOf(await webview.request("app.checkUpdate", {}));
    assert.equal(response.ok, true, JSON.stringify(response.error));
    assert.ok(response.result, "expected app.checkUpdate result payload");
    return {
      actualBackendMode: runtime.hostBackendMode,
      result: response.result,
    };
  } finally {
    runtime.dispose();
    fixture.cleanup();
  }
}

for (const backendMode of ["in-process", "stdio-worker"] as const) {
  test(`${backendMode}: activate() reports canSelfUpdate=true and installProvenance=vscode when installExtension command is present`, async () => {
    const { actualBackendMode, result } = await checkUpdateViaActivate({
      backendMode,
      extensionMode: 1,
      commands: ["workbench.extensions.installExtension"],
    });
    assert.equal(actualBackendMode, backendMode);
    assert.equal(result["installProvenance"], "vscode");
    assert.equal(result["canSelfUpdate"], true);
    assert.equal(result["selfUpdateUnsupportedReason"], null);
  });

  test(`${backendMode}: activate() reports source-checkout and canSelfUpdate=false in Extension Development mode (extensionMode=2)`, async () => {
    const { actualBackendMode, result } = await checkUpdateViaActivate({
      backendMode,
      extensionMode: 2,
      commands: ["workbench.extensions.installExtension"],
    });
    assert.equal(actualBackendMode, backendMode);
    assert.equal(result["installProvenance"], "source-checkout");
    assert.equal(result["canSelfUpdate"], false);
    assert.equal(result["selfUpdateUnsupportedReason"], "Installed from local source.");
  });

  test(`${backendMode}: activate() reports canSelfUpdate=false with 'Open Extensions to update.' when installExtension is absent`, async () => {
    const { actualBackendMode, result } = await checkUpdateViaActivate({
      backendMode,
      extensionMode: 1,
      commands: ["workbench.action.reloadWindow"],
    });
    assert.equal(actualBackendMode, backendMode);
    assert.equal(result["installProvenance"], "vscode");
    assert.equal(result["canSelfUpdate"], false);
    assert.equal(result["selfUpdateUnsupportedReason"], "Open Extensions to update.");
  });
}

test("createStagingDbWatcher & activate() emit ww:inbox-changed for managed-separate and multi-root vaults", async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ww-wos220-managed-"));
  const homeDir = path.join(tempRoot, "wikiwiz-home");
  const registryPath = path.join(homeDir, "registry.json");
  const codeRepo = path.join(tempRoot, "code-repo");
  const secondaryRepo = path.join(tempRoot, "secondary-repo");
  const managedVault = path.join(homeDir, "vaults", "code-repo-vault");
  const managedWikiwizDir = path.join(managedVault, ".wikiwiz");
  const secondaryWikiwizDir = path.join(secondaryRepo, ".wikiwiz");

  fs.mkdirSync(codeRepo, { recursive: true });
  fs.mkdirSync(secondaryWikiwizDir, { recursive: true });
  fs.mkdirSync(managedWikiwizDir, { recursive: true });
  fs.writeFileSync(path.join(managedWikiwizDir, "config.yaml"), "version: 1\n", "utf8");
  fs.writeFileSync(path.join(secondaryWikiwizDir, "config.yaml"), "version: 1\n", "utf8");

  const storageOptions = { registryPath };
  const canonical = resolveCanonicalProjectRoot(codeRepo);
  const existing = readStorageBindings(storageOptions).document;
  writeStorageBindings(
    upsertStorageBinding(existing, {
      workspaceId: "wos-220-managed-vault",
      canonicalProjectKey: canonical.canonicalProjectKey,
      projectRoot: canonical.projectRoot,
      mode: "managed-separate",
      managedVaultPath: managedVault,
      isGitRepo: canonical.isGitRepo,
      updatedAt: new Date().toISOString(),
    }),
    storageOptions,
  );

  t.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const mock = createMockVscode({ workspaceRoots: [codeRepo, secondaryRepo] });
  installMockVscode(mock);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mock.api);

  const extension = await import("../src/extension.js");

  // Direct watcher check for managed-separate + missing-dir safety + deduplication.
  const directChanges: Array<string | undefined> = [];
  const missingRepo = path.join(tempRoot, "does-not-exist");
  const directWatcher = extension.createStagingDbWatcher(
    [codeRepo, codeRepo, managedVault, missingRepo],
    (workspacePath) => {
      directChanges.push(workspacePath);
    },
    50,
    storageOptions,
  );
  t.after(() => directWatcher.dispose());

  fs.writeFileSync(path.join(managedWikiwizDir, "staging.sqlite"), "update-1", "utf8");
  for (let tick = 0; tick < 30 && directChanges.length === 0; tick += 1) {
    await delay(50);
  }
  assert.ok(
    directChanges.length >= 1,
    "expected createStagingDbWatcher to fire when managed-separate staging.sqlite updates",
  );
  assert.equal(directChanges[0], codeRepo);
  directWatcher.dispose();

  // Live activate() check for multi-root: managed-separate primary + in-repo secondary.
  const runtime = extension.activate(createExtensionContext(1) as never, {
    workspaceRoots: { primary: codeRepo, additional: [secondaryRepo] },
    workspaceRegistryPath: registryPath,
    skipLlmProbe: true,
  });
  t.after(() => runtime.dispose());

  const sidebarView: MockWebviewView = mock.openSidebarView();
  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel);
  const editorWebview = mock.panel()?.webview;
  assert.ok(editorWebview);

  await delay(60);
  fs.writeFileSync(path.join(managedWikiwizDir, "staging.sqlite"), "update-2", "utf8");
  let sawManagedPush = false;
  for (let tick = 0; tick < 30; tick += 1) {
    await delay(50);
    sawManagedPush =
      sidebarView.webview.sent.some(
        (msg) => (msg as { type?: unknown }).type === extension.WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE,
      ) &&
      editorWebview.sent.some(
        (msg) => (msg as { type?: unknown }).type === extension.WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE,
      );
    if (sawManagedPush) {
      break;
    }
  }
  assert.equal(sawManagedPush, true, "expected activate() to emit ww:inbox-changed for managed-separate primary");

  // Trigger secondary workspace root update and verify ww:inbox-changed includes secondaryRepo.
  fs.writeFileSync(path.join(secondaryWikiwizDir, "staging.sqlite-wal"), "secondary-update", "utf8");
  let sawSecondaryPush = false;
  for (let tick = 0; tick < 30; tick += 1) {
    await delay(50);
    sawSecondaryPush = editorWebview.sent.some((msg) => {
      const typed = msg as { type?: unknown; workspacePath?: unknown };
      return (
        typed.type === extension.WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE &&
        typed.workspacePath === secondaryRepo
      );
    });
    if (sawSecondaryPush) {
      break;
    }
  }
  assert.equal(
    sawSecondaryPush,
    true,
    "expected activate() to emit ww:inbox-changed for secondary multi-root workspace",
  );
});
