/**
 * Sprint 15 VS Code Host Bridge Tests (`D022`, `D023`, `WOS-138`):
 * - `context.secrets` (`SecretStorage`) bridge for `ai.saveApiKey` / `ai.deleteApiKey`
 * - `vscode.window.showOpenDialog` -> `workspace.pickFolder`
 * - `vscode.workspace.workspaceFolders` + `onDidChangeWorkspaceFolders` -> `workspace.discoverOpenFolders`
 *   and `ww:workspace-folders-changed` webview notification
 * - Zero-project welcome flow when `workspaceRoots` is `null`
 * - `vscode.lm.selectChatModels()` returning `[]` or hanging (bounded timeout) without blocking
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE } from "../src/contracts.js";
import { createVscodeLmAdapter } from "../src/llm.js";
import { startRpcWorkerSession } from "../src/rpc-worker.js";
import {
  MockUri,
  createMockVscode,
  installMockVscode,
  type MockVscode,
} from "./helpers/mock-vscode.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-vscode-home-"));
process.env.WIKIWIZ_HOME = isolatedHome;

function createInMemorySecrets() {
  const store = new Map<string, string>();
  return {
    storeMap: store,
    api: {
      async get(key: string): Promise<string | undefined> {
        return store.get(key);
      },
      async store(key: string, value: string): Promise<void> {
        store.set(key, value);
      },
      async delete(key: string): Promise<void> {
        store.delete(key);
      },
    },
  };
}

function createMemento() {
  const store = new Map<string, unknown>();
  return {
    keys: () => [...store.keys()],
    get: <T>(key: string): T | undefined => store.get(key) as T | undefined,
    update: async (key: string, value: unknown): Promise<void> => {
      store.set(key, value);
    },
  };
}

function createContextWithSecrets(secrets: ReturnType<typeof createInMemorySecrets>["api"], storageRoot: string) {
  return {
    subscriptions: [],
    extensionUri: MockUri.file(pkgRoot),
    extensionPath: pkgRoot,
    workspaceState: createMemento(),
    globalState: createMemento(),
    storageUri: MockUri.file(path.join(storageRoot, "storage")),
    globalStorageUri: MockUri.file(path.join(storageRoot, "global-storage")),
    secrets,
  };
}

async function setupActivatedExtension(options: {
  readonly mock: MockVscode;
  readonly secrets: ReturnType<typeof createInMemorySecrets>["api"];
  readonly registryPath: string;
  readonly storageRoot: string;
  readonly workspaceRoots?: null;
}) {
  installMockVscode(options.mock);
  const vscodeRuntime = (await import("vscode")) as unknown as {
    __install(api: Record<string, unknown>): void;
  };
  vscodeRuntime.__install(options.mock.api);
  const extension = await import("../src/extension.js");
  return extension.activate(createContextWithSecrets(options.secrets, options.storageRoot) as never, {
    skipLlmProbe: true,
    workspaceRegistryPath: options.registryPath,
    ...(options.workspaceRoots === null ? { workspaceRoots: null } : {}),
  });
}

test("context.secrets backs ai.saveApiKey / ai.deleteApiKey without leaking plaintext secrets", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-sec-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const fixture = createVaultFixture({ workspaceId: "wos138-sec", name: "Secrets Test" });
  t.after(() => fixture.cleanup());

  const prevHome = process.env.WIKIWIZ_HOME;
  process.env.WIKIWIZ_HOME = homeDir;
  t.after(() => {
    process.env.WIKIWIZ_HOME = prevHome;
  });

  const secrets = createInMemorySecrets();
  const mock = createMockVscode({ workspaceRoots: [fixture.root] });
  const runtime = await setupActivatedExtension({
    mock,
    secrets: secrets.api,
    registryPath,
    storageRoot: homeDir,
  });
  t.after(() => runtime.dispose());

  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel);
  const webview = mock.panel()?.webview;
  assert.ok(webview);
  webview.fire({ type: "ww:ready", surface: "editor-panel" });

  const plaintextKey = "sk-ant-vscode-secret-4321";
  const saveResp = await webview.request("ai.saveApiKey", {
    provider: "anthropic",
    apiKey: plaintextKey,
    preferredStorageKind: "vscode-secret-storage",
  });
  assert.equal(saveResp.ok, true, JSON.stringify(saveResp.error));
  assert.equal(JSON.stringify(saveResp).includes(plaintextKey), false);
  const savedResult = saveResp.result as {
    saved: boolean;
    credential: { hasApiKey: boolean; storageKind: string; keyHint: string | null };
  };
  assert.equal(savedResult.saved, true);
  assert.equal(savedResult.credential.hasApiKey, true);
  assert.equal(savedResult.credential.storageKind, "vscode-secret-storage");
  assert.equal(savedResult.credential.keyHint, "••••4321");

  // Stored inside `context.secrets` under `wikiwiz.ai.apiKey.anthropic` (CredentialVault key)
  // and never written in plaintext to disk under `homeDir`.
  assert.equal(secrets.storeMap.get("wikiwiz.ai.apiKey.anthropic"), plaintextKey);
  const metaJson = fs.readFileSync(path.join(homeDir, "credentials.meta.json"), "utf8");
  assert.equal(metaJson.includes(plaintextKey), false);

  const deleteResp = await webview.request("ai.deleteApiKey", { provider: "anthropic" });
  assert.equal(deleteResp.ok, true, JSON.stringify(deleteResp.error));
  assert.equal(secrets.storeMap.has("wikiwiz.ai.apiKey.anthropic"), false);
});

test("showOpenDialog wires workspace.pickFolder and workspaceFolders + onDidChangeWorkspaceFolders drive discovery", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-pick-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  const openFolder = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-open-folder-"));
  const pickedFolder = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-picked-folder-"));
  fs.writeFileSync(path.join(openFolder, "README.md"), "# Open\n", "utf8");
  fs.writeFileSync(path.join(pickedFolder, "package.json"), '{"name":"picked"}\n', "utf8");
  t.after(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(openFolder, { recursive: true, force: true });
    fs.rmSync(pickedFolder, { recursive: true, force: true });
  });

  const secrets = createInMemorySecrets();
  const mock = createMockVscode({ workspaceRoots: [openFolder] });
  let dialogSelection: readonly MockUri[] | undefined = [MockUri.file(pickedFolder)];
  let lastDialogOptions: Record<string, unknown> | undefined;
  (mock.api.window as Record<string, unknown>).showOpenDialog = async (
    opts: Record<string, unknown>,
  ) => {
    lastDialogOptions = opts;
    return dialogSelection;
  };

  const runtime = await setupActivatedExtension({
    mock,
    secrets: secrets.api,
    registryPath,
    storageRoot: homeDir,
  });
  t.after(() => runtime.dispose());

  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel);
  const webview = mock.panel()?.webview;
  assert.ok(webview);
  webview.fire({ type: "ww:ready", surface: "editor-panel" });

  // 1. workspace.pickFolder returns selected path and passes folder-only dialog flags.
  const pickedRes = await webview.request("workspace.pickFolder", { title: "Select repo" });
  assert.equal(pickedRes.ok, true, JSON.stringify(pickedRes.error));
  assert.deepEqual(lastDialogOptions, {
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    title: "Select repo",
  });
  assert.equal((pickedRes.result as { cancelled: boolean }).cancelled, false);
  assert.equal(
    (pickedRes.result as { folderPath: string }).folderPath,
    fs.realpathSync(pickedFolder),
  );
  assert.equal((pickedRes.result as { supportsNativePicker: boolean }).supportsNativePicker, true);

  // Cancelled dialog returns cancelled: true honestly.
  dialogSelection = undefined;
  const cancelledRes = await webview.request("workspace.pickFolder", {});
  assert.equal(cancelledRes.ok, true);
  assert.equal((cancelledRes.result as { cancelled: boolean }).cancelled, true);
  assert.equal((cancelledRes.result as { folderPath: string | null }).folderPath, null);

  // 2. workspace.discoverOpenFolders reflects live workspaceFolders and updates on onDidChangeWorkspaceFolders.
  const initialDisc = await webview.request("workspace.discoverOpenFolders", {});
  assert.equal(initialDisc.ok, true);
  const initialFolders = (initialDisc.result as { folders: Array<{ folderPath: string; source: string }> }).folders;
  assert.equal(initialFolders.length, 1);
  assert.equal(initialFolders[0]?.folderPath, fs.realpathSync(openFolder));
  assert.equal(initialFolders[0]?.source, "vscode");

  mock.setWorkspaceRoots([openFolder, pickedFolder]);
  mock.fireWorkspaceFoldersChange();

  const changeMsg = (await webview.waitFor(
    (msg) =>
      typeof msg === "object" &&
      msg !== null &&
      (msg as { type?: unknown }).type === WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE,
  )) as { folders: Array<{ folderPath: string }> };
  assert.deepEqual(
    changeMsg.folders.map((f) => f.folderPath),
    [fs.realpathSync(openFolder), fs.realpathSync(pickedFolder)],
  );
});

test("zero-project welcome flow opens WebviewPanel and serves discovery/onboarding when no folder is open", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-zero-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const secrets = createInMemorySecrets();
  const mock = createMockVscode({ workspaceRoots: null });
  const runtime = await setupActivatedExtension({
    mock,
    secrets: secrets.api,
    registryPath,
    storageRoot: homeDir,
    workspaceRoots: null,
  });
  t.after(() => runtime.dispose());

  assert.equal(runtime.workspaceRoot, null);
  assert.ok(runtime.hostService, "zero-project welcome mode must still provide a hostService");
  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel, "zero-project mode must open the WebviewPanel into WikiWebShell instead of failing");

  const webview = mock.panel()?.webview;
  assert.ok(webview);
  webview.fire({ type: "ww:ready", surface: "editor-panel" });

  const statusRes = await webview.request("workspace.status", {});
  assert.equal(statusRes.ok, true, JSON.stringify(statusRes.error));
  assert.equal((statusRes.result as { initialized: boolean }).initialized, false);

  const discRes = await webview.request("workspace.discoverOpenFolders", {});
  assert.equal(discRes.ok, true);
  assert.deepEqual((discRes.result as { folders: unknown[] }).folders, []);

  // `welcome-root` must be created on disk under `globalStorageUri` so zero-project startup never
  // hits NOT_FOUND.
  assert.equal(fs.existsSync(path.join(homeDir, "global-storage", "welcome-root")), true);
});

test("zero-project welcome flow tolerates non-creatable globalStorageUri without throwing", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos158-readonly-storage-"));
  const registryPath = path.join(homeDir, "registry.json");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  // Place a regular file at `global-storage` so `mkdirSync(..., "welcome-root")` throws ENOTDIR/EEXIST.
  const blockingFile = path.join(homeDir, "global-storage");
  fs.writeFileSync(blockingFile, "not-a-dir", "utf8");

  const secrets = createInMemorySecrets();
  const mock = createMockVscode({ workspaceRoots: null });
  const runtime = await setupActivatedExtension({
    mock,
    secrets: secrets.api,
    registryPath,
    storageRoot: homeDir,
    workspaceRoots: null,
  });
  t.after(() => runtime.dispose());
  assert.equal(runtime.workspaceRoot, null);
});

test("matchedBackupSlugResolver is forwarded to createWikiWizHostService", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos158-backup-slug-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  const openFolder = fs.mkdtempSync(path.join(os.tmpdir(), "wos158-matched-repo-"));
  t.after(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(openFolder, { recursive: true, force: true });
  });

  const secrets = createInMemorySecrets();
  const mock = createMockVscode({ workspaceRoots: [openFolder] });
  installMockVscode(mock);
  const vscodeRuntime = (await import("vscode")) as unknown as {
    __install(api: Record<string, unknown>): void;
  };
  vscodeRuntime.__install(mock.api);
  const extension = await import("../src/extension.js");
  const runtime = extension.activate(createContextWithSecrets(secrets.api, homeDir) as never, {
    skipLlmProbe: true,
    workspaceRegistryPath: registryPath,
    matchedBackupSlugResolver: (folderPath) =>
      folderPath === fs.realpathSync(openFolder) ? "matched-backup-slug" : null,
  });
  t.after(() => runtime.dispose());

  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel);
  const webview = mock.panel()?.webview;
  assert.ok(webview);
  webview.fire({ type: "ww:ready", surface: "editor-panel" });

  const discRes = await webview.request("workspace.discoverOpenFolders", {});
  assert.equal(discRes.ok, true);
  const folders = (discRes.result as { folders: Array<{ matchedBackupVaultSlug?: string | null }> }).folders;
  assert.equal(folders[0]?.matchedBackupVaultSlug, "matched-backup-slug");
});

test("rpc-worker interactive pickFolder does not time out after 15s and honors cancelId abort", async (t) => {
  const fixture = createVaultFixture({ workspaceId: "wos158-pick-worker", name: "Pick Worker" });
  t.after(() => fixture.cleanup());

  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Array<Record<string, unknown>> = [];
  let buffer = "";
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim().length > 0) {
        frames.push(JSON.parse(line) as Record<string, unknown>);
      }
    }
  });

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = startRpcWorkerSession({
    defaultWorkspacePath: fixture.root,
    input,
    output,
    enableHostBridge: true,
    supportsNativePicker: true,
  });
  t.after(() => {
    session.close();
    input.end();
  });

  // 1. Send workspace.pickFolder and advance fake timers past 15s (20s) before replying.
  input.write(`${JSON.stringify({ id: "pick-1", method: "workspace.pickFolder", params: {} })}\n`);
  await new Promise((resolve) => setImmediate(resolve));
  const hostReq = frames.find((f) => f["op"] === "workspace.pickFolder");
  assert.ok(hostReq, "expected worker to emit workspace.pickFolder host callback");

  t.mock.timers.tick(20_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    frames.some((f) => f["id"] === "pick-1"),
    false,
    "pickFolder must not time out at 15s while user is browsing",
  );

  input.write(
    `${JSON.stringify({ hostResId: hostReq["hostReqId"], ok: true, result: fixture.root })}\n`,
  );
  await new Promise((resolve) => setImmediate(resolve));
  const pickResp = frames.find((f) => f["id"] === "pick-1");
  assert.ok(pickResp, "expected pick-1 response after delayed host reply");
  assert.equal(pickResp["ok"], true);
  assert.equal((pickResp["result"] as { folderPath: string }).folderPath, fs.realpathSync(fixture.root));

  // 2. Abort via cancelId cancels the pending host callback cleanly.
  input.write(`${JSON.stringify({ id: "pick-2", method: "workspace.pickFolder", params: {} })}\n`);
  await new Promise((resolve) => setImmediate(resolve));
  input.write(`${JSON.stringify({ cancelId: "pick-2" })}\n`);
  await new Promise((resolve) => setImmediate(resolve));
  const cancelledResp = frames.find((f) => f["id"] === "pick-2");
  assert.ok(cancelledResp, "expected pick-2 abort response");
  assert.equal(cancelledResp["ok"], false);
  assert.equal((cancelledResp["error"] as { aborted?: boolean }).aborted, true);
});

test("webview/main.ts handles ww:workspace-folders-changed without breaking envelope validation", () => {
  class MiniNode {
    id = "";
    className = "";
    nodeType = 1;
    style = {
      colorScheme: "dark",
      setProperty() {},
      removeProperty() {},
      getPropertyValue: () => "",
    };
    parentNode: MiniNode | null = null;
    childNodes: MiniNode[] = [];
    ownerDocument: unknown = null;
    textContent = "";
    private readonly attrs = new Map<string, string>();
    constructor(readonly tagName = "div") {}
    setAttribute(name: string, value: string): void {
      this.attrs.set(name, String(value));
      if (name === "id") this.id = String(value);
    }
    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }
    removeAttribute(name: string): void {
      this.attrs.delete(name);
    }
    appendChild(child: MiniNode): MiniNode {
      child.parentNode = this;
      child.ownerDocument = this.ownerDocument;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child: MiniNode): MiniNode {
      return this.appendChild(child);
    }
    removeChild(child: MiniNode): MiniNode {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      return child;
    }
    addEventListener(): void {}
    removeEventListener(): void {}
    findById(id: string): MiniNode | null {
      if (this.id === id) return this;
      for (const child of this.childNodes) {
        const hit = child.findById(id);
        if (hit !== null) return hit;
      }
      return null;
    }
  }

  const rootEl = new MiniNode("div");
  rootEl.setAttribute("id", "ww-webview-root");
  const bodyEl = new MiniNode("body");
  bodyEl.setAttribute("data-ww-surface", "editor-panel");
  bodyEl.appendChild(rootEl);
  const htmlEl = new MiniNode("html");
  htmlEl.appendChild(bodyEl);

  const listeners = new Set<(event: { data?: unknown }) => void>();
  const dispatchedEvents: Array<{ type: string; detail?: unknown }> = [];
  const postedMessages: unknown[] = [];

  const fakeDoc = {
    readyState: "complete",
    documentElement: htmlEl,
    body: bodyEl,
    getElementById: (id: string) => htmlEl.findById(id),
    createElement: (tag: string) => {
      const el = new MiniNode(tag);
      el.ownerDocument = fakeDoc;
      return el;
    },
    createElementNS: (_ns: string, tag: string) => {
      const el = new MiniNode(tag);
      el.ownerDocument = fakeDoc;
      return el;
    },
    createTextNode: () => {
      const el = new MiniNode("text");
      el.ownerDocument = fakeDoc;
      return el;
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  htmlEl.ownerDocument = fakeDoc;
  bodyEl.ownerDocument = fakeDoc;
  rootEl.ownerDocument = fakeDoc;

  const fakeWindow = {
    innerWidth: 1200,
    addEventListener(type: string, fn: (ev: { data?: unknown }) => void) {
      if (type === "message") listeners.add(fn);
    },
    removeEventListener(type: string, fn: (ev: { data?: unknown }) => void) {
      if (type === "message") listeners.delete(fn);
    },
    dispatchEvent(event: { type: string; detail?: unknown }) {
      dispatchedEvents.push(event);
      return true;
    },
  };

  const webviewBundle = fs.readFileSync(path.join(pkgRoot, "dist/webview.js"), "utf8").replace(
    /bootWikiWizWebview\(\);/gu,
    "globalThis.__mountedWebview = bootWikiWizWebview();",
  );
  const sandbox = vm.createContext({
    document: fakeDoc,
    window: fakeWindow,
    navigator: { language: "en-US" },
    acquireVsCodeApi: () => ({
      postMessage(msg: unknown) {
        postedMessages.push(msg);
      },
    }),
    CustomEvent: class MockCustomEvent {
      constructor(readonly type: string, init?: { readonly detail?: unknown }) {
        this.detail = init?.detail;
      }
      readonly detail: unknown;
    },
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Promise,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    console,
  });
  vm.runInContext(webviewBundle, sandbox, { filename: "dist/webview.js" });
  const mounted = (sandbox as { __mountedWebview?: { dispose(): void } }).__mountedWebview;
  assert.ok(mounted);
  try {
    const sample = [
      {
        folderPath: "/tmp/my-repo",
        displayName: "My Repo",
        source: "vscode",
        alreadyInitialized: false,
        alreadyRegistered: false,
      },
    ];
    for (const listener of listeners) {
      listener({
        data: {
          type: WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE,
          folders: sample,
        },
      });
    }
    const event = dispatchedEvents.find(
      (ev) => ev.type === WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE,
    );
    assert.ok(event, "expected ww:workspace-folders-changed CustomEvent to be dispatched");
    assert.deepEqual(JSON.parse(JSON.stringify(event.detail)), { folders: sample });
  } finally {
    mounted.dispose();
  }
});

test("vscode.lm adapter reports empty [] and bounded timeout cleanly on forks without hanging", async () => {
  const emptyAdapter = createVscodeLmAdapter({
    selectChatModels: async () => [],
  });
  assert.equal(await emptyAdapter.refresh(), 0);
  assert.equal(emptyAdapter.isAvailable(), false);
  assert.deepEqual(await emptyAdapter.listModels?.(), []);
  assert.equal(
    await emptyAdapter.complete({
      system: "sys",
      user: "hello",
      maxTokens: 100,
      temperature: 0,
      purpose: "search.askCited",
    }),
    null,
  );

  // Hung selectChatModels never blocks beyond bounded `selectTimeoutMs`.
  const hungAdapter = createVscodeLmAdapter({
    selectChatModels: () => new Promise(() => {}),
    selectTimeoutMs: 30,
  });
  const start = Date.now();
  assert.equal(await hungAdapter.refresh(), 0);
  const elapsedMs = Date.now() - start;
  assert.ok(elapsedMs < 1_000, `expected bounded timeout, took ${elapsedMs}ms`);
  assert.equal(hungAdapter.isAvailable(), false);
  assert.deepEqual(await hungAdapter.listModels?.(), []);
  assert.match(hungAdapter.lastFailureReason() ?? "", /timed out/u);
});
