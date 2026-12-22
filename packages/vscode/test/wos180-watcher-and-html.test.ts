/**
 * Regression tests for `WOS-180` in `@wikiwiz/vscode`:
 * - `renderWebviewHtml()` sets `background: var(--dsw-alias-bg-base)` on `html` and `body`
 * - `dist/webview.js` passes `verifyWebviewBundle` with comments stripped and wires `subscribeInboxChanges`
 * - `activate()` pushes `ww:inbox-changed` when `.wikiwiz/staging.sqlite` changes,
 *   never throws on uninitialized workspaces missing `.wikiwiz/`, and disposes cleanly
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { renderWebviewHtml } from "../src/webview-html.js";
import {
  MockUri,
  createMockVscode,
  installMockVscode,
  type MockWebviewView,
} from "./helpers/mock-vscode.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

interface MockVscodeModule {
  __install(api: unknown): void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function createExtensionContext(root: string): Record<string, unknown> {
  const store = new Map<string, unknown>();
  const memento = {
    keys: () => [...store.keys()],
    get: <T>(key: string): T | undefined => store.get(key) as T | undefined,
    update: async (key: string, value: unknown): Promise<void> => {
      store.set(key, value);
    },
  };
  return {
    subscriptions: [],
    extensionUri: MockUri.file(pkgRoot),
    extensionPath: pkgRoot,
    workspaceState: memento,
    globalState: memento,
    storageUri: MockUri.file(path.join(root, "vscode-storage")),
    globalStorageUri: MockUri.file(path.join(root, "vscode-global-storage")),
  };
}

test("renderWebviewHtml applies background token to both html and body", () => {
  const html = renderWebviewHtml({
    cspSource: "vscode-webview://test",
    nonce: "abcdefghijklmnopqrstuvwx",
    scriptUri: "vscode-webview://test/dist/webview.js",
    colorScheme: "dark",
    surface: "sidebar",
  });
  assert.match(html, /html,\s*body\s*\{[^}]*background:\s*var\(--dsw-alias-bg-base\);/su);
});

test("compiled dist/webview.js verifies cleanly with comments stripped and wires subscribeInboxChanges", async () => {
  const bundlerUrl = pathToFileURL(path.join(pkgRoot, "scripts/build-webview.mjs")).href;
  const bundler = (await import(bundlerUrl)) as {
    verifyWebviewBundle(bundleText: string): void;
    WEBVIEW_OUT_PATH: string;
  };
  const bundleText = fs.readFileSync(bundler.WEBVIEW_OUT_PATH, "utf8");
  bundler.verifyWebviewBundle(bundleText);
  assert.equal(bundleText.includes("ww:inbox-changed"), true);
  assert.equal(bundleText.includes("subscribeInboxChanges"), true);
});

test("activate watches .wikiwiz/staging.sqlite and pushes ww:inbox-changed without throwing on uninitialized workspaces", async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ww-vscode-wos180-"));
  const registryPath = path.join(tempRoot, "registry.json");
  const uninitWorkspace = path.join(tempRoot, "uninit");
  const initWorkspace = path.join(tempRoot, "init");
  const initWikiwizDir = path.join(initWorkspace, ".wikiwiz");
  fs.mkdirSync(uninitWorkspace, { recursive: true });
  fs.mkdirSync(initWikiwizDir, { recursive: true });
  t.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  // 1. Uninitialized workspace (no `.wikiwiz/` directory) activates cleanly without throwing.
  const mockUninit = createMockVscode({ workspaceRoots: [uninitWorkspace] });
  installMockVscode(mockUninit);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mockUninit.api);
  const extension = await import("../src/extension.js");

  const runtimeUninit = extension.activate(createExtensionContext(tempRoot) as never, {
    workspaceRoots: { primary: uninitWorkspace, additional: [] },
    workspaceRegistryPath: registryPath,
    skipLlmProbe: true,
  });
  runtimeUninit.dispose();

  // 2. Initialized workspace with `.wikiwiz/` pushes `ww:inbox-changed` to mounted sidebar & editor webviews.
  const mock = createMockVscode({ workspaceRoots: [initWorkspace] });
  installMockVscode(mock);
  vscodeRuntime.__install(mock.api);

  const runtime = extension.activate(createExtensionContext(tempRoot) as never, {
    workspaceRoots: { primary: initWorkspace, additional: [] },
    workspaceRegistryPath: registryPath,
    skipLlmProbe: true,
  });
  t.after(() => {
    runtime.dispose();
  });

  const sidebarView: MockWebviewView = mock.openSidebarView();
  const panel = runtime.openPanel();
  assert.ok(panel);
  const editorWebview = mock.panel()?.webview;
  assert.ok(editorWebview);

  fs.writeFileSync(path.join(initWikiwizDir, "staging.sqlite-wal"), "change-1", "utf8");
  let sawSidebar = false;
  let sawEditor = false;
  for (let tick = 0; tick < 30; tick += 1) {
    await delay(50);
    sawSidebar = sidebarView.webview.sent.some(
      (msg) => (msg as { type?: unknown }).type === extension.WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE,
    );
    sawEditor = editorWebview.sent.some(
      (msg) => (msg as { type?: unknown }).type === extension.WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE,
    );
    if (sawSidebar && sawEditor) {
      break;
    }
  }
  assert.equal(sawSidebar, true, "expected sidebar webview to receive ww:inbox-changed");
  assert.equal(sawEditor, true, "expected editor webview to receive ww:inbox-changed");

  // 3. After dispose, further writes do not deliver more messages.
  const countBefore = sidebarView.webview.sent.filter(
    (msg) => (msg as { type?: unknown }).type === extension.WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE,
  ).length;
  runtime.dispose();
  fs.writeFileSync(path.join(initWikiwizDir, "staging.sqlite-wal"), "change-2", "utf8");
  await delay(450);
  const countAfter = sidebarView.webview.sent.filter(
    (msg) => (msg as { type?: unknown }).type === extension.WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE,
  ).length;
  assert.equal(countAfter, countBefore);
});
