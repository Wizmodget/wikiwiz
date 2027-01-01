/**
 * Code-OSS Extension Activation & Webview RPC Round-Trip Tests (`D013`, `WOS-91`).
 *
 * Drives the *real* `activate()` — real `@wikiwiz/runtime` host service over a disposable vault
 * fixture, real strict-CSP Webview documents, real `ww:` envelopes — against an in-memory editor mock.
 * Nothing about the RPC surface is faked here: `workspace.status`, `nodes.list`, `nodes.get`,
 * `proposals.list`, `proposals.submit`, `proposals.review`, `workspace.configureBoundary`, and
 * `onboarding.preview` all execute their production handlers.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { WIKIWIZ_VSCODE_ALL_COMMAND_IDS, buildWebviewCspDirective } from "../src/contracts.js";
import type { WikiWizExtensionRuntime } from "../src/extension.js";
import {
  createStdioHostServiceProxy,
  isSupportedNodeVersion,
  parseNodeVersion,
  resolveCompatibleNodeBinary,
} from "../src/rpc-bridge.js";
import { startRpcWorkerSession } from "../src/rpc-worker.js";
import {
  MockUri,
  createMockVscode,
  installMockVscode,
  type MockVscode,
  type MockWebview,
  type MockWebviewView,
} from "./helpers/mock-vscode.js";
import { createVaultFixture, type VaultFixture } from "./helpers/vault-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

// Isolate `$WIKIWIZ_HOME` so `workspace.configureBoundary` refreshes a disposable registry instead of
// the developer's real `~/.wikiwiz/registry.json`.
const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "wos-91-wikiwiz-home-"));
process.env.WIKIWIZ_HOME = isolatedHome;

interface Harness {
  readonly fixture: VaultFixture;
  readonly mock: MockVscode;
  readonly runtime: WikiWizExtensionRuntime;
  readonly webview: MockWebview;
  readonly chrome: {
    openPanel(intent?: Parameters<WikiWizExtensionRuntime["openPanel"]>[0]): void;
    sidebar(): MockWebviewView;
  };
  close(): void;
}

interface MockVscodeModule {
  __install(api: Record<string, unknown>): void;
}

let extensionModule: typeof import("../src/extension.js") | null = null;

async function loadExtensionModule(): Promise<typeof import("../src/extension.js")> {
  if (extensionModule !== null) {
    return extensionModule;
  }
  extensionModule = await import("../src/extension.js");
  return extensionModule;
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

function createExtensionContext(): Record<string, unknown> {
  return {
    subscriptions: [],
    extensionUri: MockUri.file(pkgRoot),
    extensionPath: pkgRoot,
    workspaceState: createMemento(),
    globalState: createMemento(),
    storageUri: MockUri.file(path.join(isolatedHome, "vscode-storage")),
    globalStorageUri: MockUri.file(path.join(isolatedHome, "vscode-global-storage")),
  };
}

async function createHarness(options: {
  readonly workspaceRoots?: readonly string[] | null;
  readonly themeKind?: number;
  readonly fixtureOptions?: Parameters<typeof createVaultFixture>[0];
} = {}): Promise<Harness> {
  const fixture = createVaultFixture({
    workspaceId: "wos-91-fixture",
    name: "WOS-91 Code-OSS Fixture",
    ...options.fixtureOptions,
  });
  const workspaceRoots =
    options.workspaceRoots !== undefined ? options.workspaceRoots : [fixture.root];
  const mock = createMockVscode({
    workspaceRoots,
    ...(options.themeKind !== undefined ? { themeKind: options.themeKind } : {}),
  });
  installMockVscode(mock);

  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mock.api);

  const extension = await loadExtensionModule();
  const runtime = extension.activate(createExtensionContext() as never, {
    skipLlmProbe: true,
    ...(workspaceRoots === null ? { workspaceRoots: null } : {}),
  });

  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel, "expected the editor panel to open for an initialized workspace");
  const webview = mock.panel()?.webview;
  assert.ok(webview, "expected the mock editor to capture the WebviewPanel");
  // Every real Code-OSS Webview boots its document and sends the handshake; without it the host holds
  // navigation intents in `pendingFocus` instead of delivering them.
  webview.fire({ type: "ww:ready", surface: "editor-panel" });

  return {
    fixture,
    mock,
    runtime,
    webview,
    chrome: {
      openPanel(intent) {
        runtime.openPanel(intent);
      },
      sidebar(): MockWebviewView {
        return mock.openSidebarView();
      },
    },
    close(): void {
      try {
        runtime.dispose();
      } finally {
        fixture.cleanup();
      }
    },
  };
}

function responseOf(envelope: unknown): {
  ok: boolean;
  result?: Record<string, unknown>;
  error?: { code: string; message: string };
} {
  const typed = envelope as {
    ok: boolean;
    result?: Record<string, unknown>;
    error?: { code: string; message: string };
  };
  return typed;
}

test("activation registers the four commands and the Activity Bar provider", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  assert.deepEqual(
    [...harness.mock.registeredCommands.keys()].sort(),
    [...WIKIWIZ_VSCODE_ALL_COMMAND_IDS].sort(),
  );
  assert.equal(harness.runtime.workspaceRoot, harness.fixture.root);
  assert.deepEqual(harness.runtime.additionalWorkspacePaths, []);
  assert.ok(harness.runtime.hostService, "expected a host service for an open folder");
  assert.ok(harness.mock.sidebarProvider(), "expected the sidebar provider to be registered");
});

test("Webview document in the editor panel is strict-CSP and zero-network", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  const html = harness.webview.html;
  assert.ok(html.length > 0, "expected rendered Webview HTML");
  const nonceMatch = /nonce-([A-Za-z0-9_-]{16,128})/u.exec(html);
  assert.ok(nonceMatch, "expected a nonce in the CSP");
  const nonce = nonceMatch?.[1] ?? "";
  const csp = buildWebviewCspDirective({
    cspSource: harness.webview.cspSource,
    nonce,
  });
  assert.ok(html.includes(`content="${csp}"`));
  assert.ok(html.includes(`<script nonce="${nonce}" src="`));
  assert.ok(html.includes("/dist/webview.js"));
  assert.ok(html.includes('data-ww-surface="editor-panel"'));
  assert.equal(/https?:\/\//u.test(html), false);
  assert.equal(harness.webview.options.enableScripts, true);
  assert.deepEqual(harness.webview.options.localResourceRoots, [MockUri.file(pkgRoot)]);
});

test("editor panel answers workspace.status and the sidebar answers it independently", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  const status = responseOf(await harness.webview.request("workspace.status"));
  assert.equal(status.ok, true, JSON.stringify(status.error));
  const current = status.result?.currentWorkspace as {
    workspaceId: string;
    nodeCount: number;
    workspacePath: string;
  };
  assert.equal(current.workspaceId, "wos-91-fixture");
  assert.ok(current.nodeCount > 0);
  assert.equal(fs.realpathSync(current.workspacePath), fs.realpathSync(harness.fixture.root));

  const view = harness.chrome.sidebar();
  harness.webview.fire({ type: "ww:ready", surface: "sidebar" });
  const themeSync = (await harness.webview.waitFor(
    (message) => (message as { type?: unknown }).type === "ww:theme-sync",
  )) as { colorScheme: string };
  assert.equal(themeSync.colorScheme, "dark");

  const sidebarStatus = responseOf(await view.webview.request("workspace.status"));
  assert.equal(sidebarStatus.ok, true, JSON.stringify(sidebarStatus.error));
  assert.equal(view.webview.html.includes('data-ww-surface="sidebar"'), true);
});

test("nodes.list and nodes.get round-trip through the Webview", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  const listed = responseOf(await harness.webview.request("nodes.list", { limit: 50 }));
  assert.equal(listed.ok, true, JSON.stringify(listed.error));
  const items = listed.result?.items as Array<{ id: string; type: string }>;
  assert.ok(items.length >= 8, `expected the fixture graph, saw ${items.length}`);
  assert.ok(items.some((item) => item.id === "principle-context-first"));

  const fetched = responseOf(
    await harness.webview.request("nodes.get", {
      nodeId: "principle-context-first",
      resolution: "L1",
    }),
  );
  assert.equal(fetched.ok, true, JSON.stringify(fetched.error));
  const node = fetched.result?.node as { id: string; type: string; status: string };
  assert.equal(node.id, "principle-context-first");
  assert.equal(node.status, "active-truth");

  const missing = responseOf(
    await harness.webview.request("nodes.get", { nodeId: "does-not-exist", resolution: "L1" }),
  );
  assert.equal(missing.ok, true);
  assert.equal(missing.result?.node, null);
});

test("proposals.submit, proposals.list and proposals.review round-trip and stage a real diff", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  const proposedMarkdown = [
    "---",
    "id: d900-from-webview",
    "type: decision",
    "status: ratified-decision",
    "owners: [john]",
    "---",
    "",
    "# d900-from-webview",
    "",
    "Captured from the Code-OSS Inbox.",
    "",
  ].join("\n");

  const submitted = responseOf(
    await harness.webview.request("proposals.submit", {
      submission: {
        operation: "create-node",
        targetNodeId: "d900-from-webview",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/d900-from-webview.md",
        proposedMarkdown,
        rationale: "WOS-91 Webview round-trip.",
        producerId: "wos-91-test",
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session://wos-91", kind: "dsh-session" }],
      },
    }),
  );
  assert.equal(submitted.ok, true, JSON.stringify(submitted.error));
  const staged = submitted.result?.proposal as { proposalId: string; status: string };
  assert.equal(staged.status, "pending");

  const listed = responseOf(await harness.webview.request("proposals.list", {}));
  assert.equal(listed.ok, true, JSON.stringify(listed.error));
  const counts = listed.result?.countsByStatus as { pending: number };
  assert.equal(counts.pending, 1);
  const inboxItems = listed.result?.items as Array<{
    proposal: { proposalId: string; targetNodeId: string };
  }>;
  assert.equal(inboxItems.length, 1);
  assert.equal(inboxItems[0]?.proposal.proposalId, staged.proposalId);

  const reviewed = responseOf(
    await harness.webview.request("proposals.review", {
      review: {
        proposalId: staged.proposalId,
        decision: "accept",
        reviewer: "wos-91-test",
        reason: "Round-trip acceptance.",
      },
    }),
  );
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed.error));
  const reviewedProposal = reviewed.result?.proposal as { status: string };
  assert.equal(reviewedProposal.status, "accepted");
  assert.ok(fs.existsSync(path.join(harness.fixture.root, "wiki/decisions/d900-from-webview.md")));
});

test("workspace.configureBoundary and onboarding.preview round-trip", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  const configured = responseOf(
    await harness.webview.request("workspace.configureBoundary", {
      boundaryMode: "walled-garden",
    }),
  );
  assert.equal(configured.ok, true, JSON.stringify(configured.error));
  const updatedManifestPath = configured.result?.updatedManifestPath as string;
  assert.equal(
    fs.realpathSync(updatedManifestPath),
    fs.realpathSync(path.join(harness.fixture.root, ".wikiwiz/config.yaml")),
  );
  const status = configured.result?.status as {
    currentWorkspace: { boundaryMode?: string };
  };
  assert.equal(status.currentWorkspace.boundaryMode, "walled-garden");

  const preview = responseOf(await harness.webview.request("onboarding.preview", {}));
  assert.equal(preview.ok, true, JSON.stringify(preview.error));
  assert.equal(preview.result?.alreadyInitialized, true);
  assert.ok(typeof preview.result?.projectName === "string");
});

test("unknown methods and malformed requests answer with RPC error envelopes", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  const unknown = responseOf(await harness.webview.request("nodes.explode", {}));
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error?.code, "UNKNOWN_METHOD");

  const missingParams = responseOf(
    await harness.webview.request("proposals.review", {
      review: { proposalId: "nope", decision: "accept", reviewer: "x" },
    }),
  );
  assert.equal(missingParams.ok, false);
  assert.ok(
    missingParams.error?.code === "NOT_FOUND" || missingParams.error?.code === "VALIDATION_ERROR",
    `unexpected code ${missingParams.error?.code}`,
  );

  harness.webview.fire({ type: "ww:not-a-real-envelope", data: 1 });
  harness.webview.fire({ type: "ww:rpc-request", request: { method: "workspace.status" } });
  const rawEnvelope = (await harness.webview.waitFor(
    (message) =>
      (message as { type?: unknown }).type === "ww:rpc-response" &&
      (message as { response?: { id?: unknown } }).response?.id === null,
  )) as { response: { ok: boolean; error?: { code: string } } };
  assert.equal(rawEnvelope.response.ok, false);
  assert.equal(rawEnvelope.response.error?.code, "BAD_REQUEST");
});

test("commands drive the panel: openInbox, search, openWorkspace and runSweeper", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  await harness.mock.executeCommand("wikiwiz.openInbox");
  const inboxFocus = (await harness.webview.waitFor(
    (message) =>
      (message as { type?: unknown }).type === "ww:focus-target" &&
      (message as { canvasMode?: unknown }).canvasMode === "flow",
  )) as { target: { kind: string } };
  assert.deepEqual(inboxFocus.target, { kind: "catchup" });

  await harness.mock.executeCommand("wikiwiz.search");
  const searchFocus = (await harness.webview.waitFor(
    (message) =>
      (message as { type?: unknown }).type === "ww:focus-target" &&
      (message as { openSearch?: unknown }).openSearch === true,
  )) as { openSearch: boolean };
  assert.equal(searchFocus.openSearch, true);

  await harness.mock.executeCommand("wikiwiz.openWorkspace");
  const panel = harness.mock.panel();
  assert.ok(panel);
  assert.ok((panel?.revealed.length ?? 0) > 0, "expected an already-open panel to be revealed");

  const panelCountBefore = harness.mock.panels.length;
  // The sweeper handler resolves `LINEAR_API_KEY` from the environment (live harvest when present);
  // an offline gate must never reach the network, so this test pins the deterministic branch.
  const previousLinearKey = process.env.LINEAR_API_KEY;
  delete process.env.LINEAR_API_KEY;
  try {
    await harness.mock.executeCommand("wikiwiz.runSweeper");
  } finally {
    if (previousLinearKey !== undefined) {
      process.env.LINEAR_API_KEY = previousLinearKey;
    }
  }
  assert.equal(harness.mock.panels.length, panelCountBefore, "sweeper reuses the open panel");
  assert.ok(
    harness.mock.infoMessages.some((message) => message.startsWith("WikiWiz sweeper:")),
    `expected a sweeper status line, saw ${JSON.stringify(harness.mock.infoMessages)}`,
  );
});

test("external links open through vscode.env.openExternal and unsafe schemes are ignored", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  harness.webview.fire({
    type: "ww:open-external",
    url: "https://wikiwiz.example/knowledge",
  });
  harness.webview.fire({ type: "ww:open-external", url: "file:///etc/passwd" });
  harness.webview.fire({ type: "ww:open-external", url: "javascript:alert(1)" });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.mock.openedExternalUrls, ["https://wikiwiz.example/knowledge"]);
});

test("the sidebar's Expand in Editor Tab action opens the full-viewport panel", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());
  harness.runtime.dispose();

  const fresh = createMockVscode({ workspaceRoots: [harness.fixture.root] });
  installMockVscode(fresh);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(fresh.api);
  const extension = await loadExtensionModule();
  const runtime = extension.activate(createExtensionContext() as never, { skipLlmProbe: true });
  t.after(() => runtime.dispose());

  const view = fresh.openSidebarView();
  assert.equal(fresh.panels.length, 0);
  view.webview.fire({
    type: "ww:open-external",
    url: "",
    expandToPanel: true,
    focusTarget: { kind: "doc", nodeId: "principle-context-first" },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fresh.panels.length, 1);
  const created = fresh.panel();
  assert.ok(created);
  // The freshly created document loads its script and sends the handshake; the host then replays the
  // intent that opened it, so the reader lands on the requested document instead of Home.
  created?.webview.fire({ type: "ww:ready", surface: "editor-panel" });
  await created?.webview.waitFor(
    (message) =>
      (message as { type?: unknown }).type === "ww:focus-target" &&
      (message as { target?: { kind?: unknown } }).target?.kind === "doc",
  );
});

test("a theme change repaints every live Webview through ww:theme-sync", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  harness.mock.setThemeKind(1);
  const sync = (await harness.webview.waitFor(
    (message) =>
      (message as { type?: unknown }).type === "ww:theme-sync" &&
      (message as { colorScheme?: unknown }).colorScheme === "light",
  )) as { colorScheme: string; vscodeThemeKind: number };
  assert.equal(sync.colorScheme, "light");
  assert.equal(sync.vscodeThemeKind, 1);
  assert.equal(harness.runtime.colorScheme(), "light");

  harness.mock.setThemeKind(3);
  const highContrast = (await harness.webview.waitFor(
    (message) =>
      (message as { type?: unknown }).type === "ww:theme-sync" &&
      (message as { colorScheme?: unknown }).colorScheme === "high-contrast",
  )) as { colorScheme: string };
  assert.equal(highContrast.colorScheme, "high-contrast");
});

test("the vscode.lm adapter warms on activation and re-probes when chat models change", async (t) => {
  const fixture = createVaultFixture({ workspaceId: "wos-91-lm", name: "WOS-91 LM Fixture" });
  t.after(() => fixture.cleanup());
  const mock = createMockVscode({
    workspaceRoots: [fixture.root],
    chatModels: [{ vendor: "copilot", family: "gpt-4o", name: "GPT-4o", chunks: ["ok"] }],
  });
  installMockVscode(mock);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mock.api);
  const extension = await loadExtensionModule();
  const runtime = extension.activate(createExtensionContext() as never);
  t.after(() => runtime.dispose());

  // The activation probe is intentionally not awaited by `activate()`; let its microtasks settle.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runtime.llm.isAvailable(), true);
  const firstProbeCount = mock.selectChatModelCalls.length;
  assert.ok(firstProbeCount >= 1);

  mock.setChatModels([]);
  mock.fireChatModelsChanged();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(mock.selectChatModelCalls.length > firstProbeCount, "expected a re-probe");
  assert.equal(runtime.llm.isAvailable(), false);
});

test("with no folder open the extension enters zero-project welcome mode cleanly (D022)", async (t) => {
  const fixture = createVaultFixture({ workspaceId: "wos-91-dormant", name: "Dormant" });
  t.after(() => fixture.cleanup());
  const mock = createMockVscode({ workspaceRoots: null });
  installMockVscode(mock);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mock.api);
  const extension = await loadExtensionModule();
  const runtime = extension.activate(createExtensionContext() as never, {
    skipLlmProbe: true,
    workspaceRoots: null,
  });
  t.after(() => runtime.dispose());

  assert.equal(runtime.workspaceRoot, null);
  assert.ok(runtime.hostService, "expected zero-project hostService for D022 welcome flow");
  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel, "expected openPanel() to open WikiWebShell into zero-project welcome mode");
  const webview = mock.panel()?.webview;
  assert.ok(webview);
  webview.fire({ type: "ww:ready", surface: "editor-panel" });
  const status = responseOf(await webview.request("workspace.status", {}));
  assert.equal(status.ok, true, JSON.stringify(status.error));
  assert.equal((status.result as { initialized: boolean }).initialized, false);
  assert.deepEqual(
    [...mock.registeredCommands.keys()].sort(),
    [...WIKIWIZ_VSCODE_ALL_COMMAND_IDS].sort(),
  );
});

test("dispatchWebviewRpcRequest validates envelopes without a Webview", async () => {
  const extension = await loadExtensionModule();
  const service = {
    "workspace.status": async () => ({ stubbed: true }),
  } as never;

  const missingId = await extension.dispatchWebviewRpcRequest(service, { method: "workspace.status" });
  assert.equal(missingId.ok, false);
  assert.equal(missingId.error.code, "BAD_REQUEST");

  const missingMethod = await extension.dispatchWebviewRpcRequest(service, { id: "req-1" });
  assert.equal(missingMethod.ok, false);
  assert.equal(missingMethod.error.code, "BAD_REQUEST");

  const badParams = await extension.dispatchWebviewRpcRequest(service, {
    id: "req-2",
    method: "workspace.status",
    params: [1, 2],
  });
  assert.equal(badParams.ok, false);
  assert.equal(badParams.error.code, "VALIDATION_ERROR");

  const success = await extension.dispatchWebviewRpcRequest(service, {
    id: "req-3",
    method: "workspace.status",
  });
  assert.equal(success.ok, true);
  assert.deepEqual(success.ok === true ? success.result : null, { stubbed: true });
});

test("isSafeExternalUrl only allows absolute http(s) targets", async () => {
  const extension = await loadExtensionModule();
  assert.equal(extension.isSafeExternalUrl("https://example.com/a"), true);
  assert.equal(extension.isSafeExternalUrl("http://example.com"), true);
  assert.equal(extension.isSafeExternalUrl("file:///etc/passwd"), false);
  assert.equal(extension.isSafeExternalUrl("javascript:alert(1)"), false);
  assert.equal(extension.isSafeExternalUrl("vscode-resource://x/y"), false);
  assert.equal(extension.isSafeExternalUrl(""), false);
  assert.equal(extension.isSafeExternalUrl("not a url"), false);
});

test("WOS-95: parseNodeVersion, isSupportedNodeVersion, and resolveCompatibleNodeBinary enforce >= 22.16.0", (t) => {
  assert.deepEqual(parseNodeVersion("v22.16.0\n"), { major: 22, minor: 16, patch: 0, raw: "22.16.0" });
  assert.equal(isSupportedNodeVersion("v20.9.0"), false);
  assert.equal(isSupportedNodeVersion("22.14.0"), false);
  assert.equal(isSupportedNodeVersion("22.15.9"), false);
  assert.equal(isSupportedNodeVersion("22.16.0"), true);
  assert.equal(isSupportedNodeVersion("v24.21.0"), true);
  assert.equal(isSupportedNodeVersion("not-a-version"), false);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "wos-95-node-probe-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const oldBin = path.join(scratch, "node-old");
  const newBin = path.join(scratch, "node-new");
  fs.writeFileSync(oldBin, "", "utf8");
  fs.writeFileSync(newBin, "", "utf8");

  const rejectedOld = resolveCompatibleNodeBinary({
    explicitNodePath: oldBin,
    disablePathDiscovery: true,
    probeVersion: () => "22.14.0",
  });
  assert.equal(rejectedOld, null);

  const acceptedNew = resolveCompatibleNodeBinary({
    explicitNodePath: newBin,
    disablePathDiscovery: true,
    probeVersion: () => "22.16.0",
  });
  assert.deepEqual(acceptedNew, { binaryPath: newBin, version: "22.16.0" });
});

test("WOS-158: stdio-worker forwards hostLabel and vscode.lm (listModels, isAvailable, complete)", async (t) => {
  const fixture = createVaultFixture({ workspaceId: "wos-158-stdio-lm", name: "Stdio LM" });
  t.after(() => fixture.cleanup());

  const mock = createMockVscode({
    workspaceRoots: [fixture.root],
    chatModels: [
      {
        vendor: "copilot",
        family: "gpt-4o",
        name: "GPT-4o",
        chunks: ["Worker-synthesized answer from ", "vscode.lm [1]."],
      },
    ],
  });
  installMockVscode(mock);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mock.api);

  const extension = await loadExtensionModule();
  const runtime = extension.activate(createExtensionContext() as never, {
    forceStdioFallback: true,
    nodeBin: process.execPath,
    workerScriptPath: path.join(pkgRoot, "dist/extension.cjs"),
    workspaceRegistryPath: path.join(isolatedHome, "wos158-registry.json"),
  });
  t.after(() => runtime.dispose());

  assert.equal(runtime.hostBackendMode, "stdio-worker");
  // Let activation's llm.refresh() settle before querying host availability.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runtime.llm.isAvailable(), true);

  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel);
  const webview = mock.panel()?.webview;
  assert.ok(webview);
  webview.fire({ type: "ww:ready", surface: "editor-panel" });

  const capsResp = responseOf(await webview.request("ai.getGlobalSettings", {}));
  assert.equal(capsResp.ok, true, JSON.stringify(capsResp.error));
  const capabilities = capsResp.result?.["capabilities"] as {
    hostLabel?: string;
    hostBuiltinAvailable?: boolean;
  };
  assert.equal(capabilities.hostLabel, "Mock Code-OSS");
  assert.equal(capabilities.hostBuiltinAvailable, true);

  const modelsResp = responseOf(await webview.request("ai.listHostModels", {}));
  assert.equal(modelsResp.ok, true, JSON.stringify(modelsResp.error));
  const models = modelsResp.result?.["models"] as Array<{ provider: string; model: string }>;
  assert.ok(
    models.some((m) => m.provider === "copilot" && m.model === "gpt-4o"),
    `expected copilot/gpt-4o in bridged listModels, got ${JSON.stringify(models)}`,
  );

  const askResp = responseOf(
    await webview.request("search.askCited", { query: "What is context first?" }),
  );
  assert.equal(askResp.ok, true, JSON.stringify(askResp.error));
  assert.match(String(askResp.result?.["answerText"] ?? ""), /Worker-synthesized answer from vscode\.lm/u);
});

test("WOS-158: rpc-worker uses noop LLM (not inert BYOK) when WIKIWIZ_BYOK_ENABLED is unset", async (t) => {
  const fixture = createVaultFixture({ workspaceId: "wos-158-noop-llm", name: "Noop LLM" });
  t.after(() => fixture.cleanup());

  const { PassThrough } = await import("node:stream");
  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Array<Record<string, unknown>> = [];
  let buf = "";
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buf += chunk;
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim().length > 0) {
        frames.push(JSON.parse(line) as Record<string, unknown>);
      }
    }
  });

  const session = startRpcWorkerSession({
    defaultWorkspacePath: fixture.root,
    input,
    output,
    env: {},
  });
  t.after(() => {
    session.close();
    input.end();
  });

  input.write(`${JSON.stringify({ id: "s-1", method: "ai.getGlobalSettings", params: {} })}\n`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const resp = frames.find((f) => f["id"] === "s-1");
  assert.ok(resp, "expected ai.getGlobalSettings response");
  assert.equal(resp["ok"], true);
  assert.equal(
    (resp["result"] as { capabilities: { hostBuiltinAvailable: boolean } }).capabilities
      .hostBuiltinAvailable,
    false,
  );
});

test("WOS-158: createStdioHostServiceProxy waits for shutdownAck flush before killing, and kills hung workers after grace timeout", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "wos158-shutdown-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const markerFile = path.join(scratch, "flushed.txt");
  const cleanWorkerScript = path.join(scratch, "clean-worker.mjs");
  fs.writeFileSync(
    cleanWorkerScript,
    [
      'import fs from "node:fs";',
      'import { createInterface } from "node:readline";',
      'const rl = createInterface({ input: process.stdin });',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.shutdown) {',
      '    setTimeout(() => {',
      `      fs.writeFileSync(${JSON.stringify(markerFile)}, "flushed");`,
      '      process.stdout.write(JSON.stringify({ shutdownAck: true }) + "\\n");',
      '      rl.close();',
      '    }, 40);',
      '    return;',
      '  }',
      '  if (msg.id) {',
      '    process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { ok: true } }) + "\\n");',
      '  }',
      '});',
    ].join("\n"),
    "utf8",
  );

  const cleanProxy = createStdioHostServiceProxy({
    nodeBin: process.execPath,
    workerScriptPath: cleanWorkerScript,
    defaultWorkspacePath: scratch,
    shutdownGraceMs: 2_000,
  });
  await cleanProxy.service["workspace.status"]({}, {});
  cleanProxy.close();
  // Wait slightly longer than the worker's 40ms flush delay; marker must be written cleanly.
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(fs.existsSync(markerFile), true, "worker must finish flush before exiting");
  assert.equal(fs.readFileSync(markerFile, "utf8"), "flushed");

  // Hung worker that ignores shutdown must be killed after `shutdownGraceMs`.
  const hungMarker = path.join(scratch, "hung-pid.txt");
  const hungWorkerScript = path.join(scratch, "hung-worker.mjs");
  fs.writeFileSync(
    hungWorkerScript,
    [
      'import fs from "node:fs";',
      'import { createInterface } from "node:readline";',
      `fs.writeFileSync(${JSON.stringify(hungMarker)}, String(process.pid));`,
      'const rl = createInterface({ input: process.stdin });',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.id) {',
      '    process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { ok: true } }) + "\\n");',
      '  }',
      '});',
      'setInterval(() => {}, 10_000);',
    ].join("\n"),
    "utf8",
  );

  const hungProxy = createStdioHostServiceProxy({
    nodeBin: process.execPath,
    workerScriptPath: hungWorkerScript,
    defaultWorkspacePath: scratch,
    shutdownGraceMs: 50,
  });
  await hungProxy.service["workspace.status"]({}, {});
  const hungPid = Number(fs.readFileSync(hungMarker, "utf8"));
  hungProxy.close();
  await new Promise((resolve) => setTimeout(resolve, 180));

  let alive = true;
  try {
    process.kill(hungPid, 0);
  } catch {
    alive = false;
  }
  assert.equal(alive, false, "hung worker must be killed after shutdownGraceMs");
});

test("ww:copy-text bridges Webview clipboard writes to native vscode.env.clipboard.writeText and correlates ww:copy-text-result (WOS-212)", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  // 1. Valid copy writes to vscode.env.clipboard and replies copied: true
  const okPromise = harness.webview.waitFor((msg) => {
    const env = msg as { type?: unknown; requestId?: unknown };
    return env?.type === "ww:copy-text-result" && env.requestId === "copy-1";
  });
  harness.webview.fire({
    type: "ww:copy-text",
    requestId: "copy-1",
    text: "npm install -g wikiwiz",
  });
  const okReply = (await okPromise) as { type: string; requestId: string; copied: boolean };
  assert.deepEqual(okReply, {
    type: "ww:copy-text-result",
    requestId: "copy-1",
    copied: true,
  });
  assert.deepEqual(harness.mock.clipboardWrites, ["npm install -g wikiwiz"]);

  // 2. Empty and oversized (> 32,768 chars) payloads return copied: false without touching clipboard
  const emptyPromise = harness.webview.waitFor((msg) => {
    const env = msg as { type?: unknown; requestId?: unknown };
    return env?.type === "ww:copy-text-result" && env.requestId === "copy-empty";
  });
  harness.webview.fire({ type: "ww:copy-text", requestId: "copy-empty", text: "" });
  const emptyReply = (await emptyPromise) as { copied: boolean };
  assert.equal(emptyReply.copied, false);

  const oversizedPromise = harness.webview.waitFor((msg) => {
    const env = msg as { type?: unknown; requestId?: unknown };
    return env?.type === "ww:copy-text-result" && env.requestId === "copy-big";
  });
  harness.webview.fire({
    type: "ww:copy-text",
    requestId: "copy-big",
    text: "x".repeat(32_769),
  });
  const oversizedReply = (await oversizedPromise) as { copied: boolean };
  assert.equal(oversizedReply.copied, false);
  assert.deepEqual(harness.mock.clipboardWrites, ["npm install -g wikiwiz"]);

  // 3. `app.copyText` RPC over ww:rpc-request also routes through native vscode.env.clipboard
  const rpcRes = responseOf(
    await harness.webview.request("app.copyText", { text: "npx wikiwiz@latest" }),
  );
  assert.equal(rpcRes.ok, true);
  assert.equal(rpcRes.result?.["copied"], true);
  assert.deepEqual(harness.mock.clipboardWrites, [
    "npm install -g wikiwiz",
    "npx wikiwiz@latest",
  ]);
});

test("ww:copy-text replies copied: false when vscode.env.clipboard.writeText rejects (WOS-212)", async (t) => {
  const fixture = createVaultFixture({
    workspaceId: "wos-212-clip-fail",
    name: "WOS-212 Clipboard Fail Fixture",
  });
  t.after(() => fixture.cleanup());

  const mock = createMockVscode({
    workspaceRoots: [fixture.root],
    failClipboard: true,
  });
  installMockVscode(mock);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mock.api);

  const extension = await loadExtensionModule();
  const runtime = extension.activate(createExtensionContext() as never, {
    skipLlmProbe: true,
  });
  t.after(() => runtime.dispose());

  runtime.openPanel({ kind: "workspace" });
  const webview = mock.panel()?.webview;
  assert.ok(webview);

  const replyPromise = webview.waitFor((msg) => {
    const env = msg as { type?: unknown; requestId?: unknown };
    return env?.type === "ww:copy-text-result" && env.requestId === "copy-fail-1";
  });
  webview.fire({
    type: "ww:copy-text",
    requestId: "copy-fail-1",
    text: "npm install -g wikiwiz",
  });
  const reply = (await replyPromise) as { type: string; requestId: string; copied: boolean };
  assert.deepEqual(reply, {
    type: "ww:copy-text-result",
    requestId: "copy-fail-1",
    copied: false,
  });
  assert.deepEqual(mock.clipboardWrites, []);
});

test("VS Code handles update.apply (dev vs prod), ww:reload-window, ww:open-extensions, and ww:visibility-changed (WOS-209)", async (t) => {
  const fixture = createVaultFixture({
    workspaceId: "wos-209-vscode-update",
    name: "WOS-209 VS Code Update Fixture",
  });
  t.after(() => fixture.cleanup());

  const executedCommands: Array<{ command: string; args: unknown[] }> = [];
  let registeredCommands: string[] = ["workbench.extensions.installExtension"];
  const mock = createMockVscode({ workspaceRoots: [fixture.root] });
  const commandsApi = mock.api.commands as unknown as {
    executeCommand: (command: string, ...rest: unknown[]) => Promise<unknown>;
    getCommands?: (filterInternal?: boolean) => Promise<string[]>;
  };
  const origExec = commandsApi.executeCommand;
  commandsApi.executeCommand = async (command: string, ...rest: unknown[]) => {
    executedCommands.push({ command, args: rest });
    if (
      command === "workbench.extensions.installExtension" ||
      command === "workbench.action.reloadWindow" ||
      command === "workbench.extensions.search"
    ) {
      return undefined;
    }
    return origExec(command, ...rest);
  };
  commandsApi.getCommands = async () => registeredCommands;

  installMockVscode(mock);
  const vscodeRuntime = (await import("vscode")) as unknown as MockVscodeModule;
  vscodeRuntime.__install(mock.api);
  const extension = await loadExtensionModule();

  // 1. Development mode returns source-checkout without executing installExtension
  const devRuntime = extension.activate(
    { ...createExtensionContext(), extensionMode: 2 } as never,
    { skipLlmProbe: true },
  );
  devRuntime.openPanel({ kind: "workspace" });
  const devWebview = mock.panel()?.webview;
  assert.ok(devWebview);
  const devRes = responseOf(await devWebview.request("update.apply", { targetVersion: "1.2.0" }));
  assert.equal(devRes.ok, true);
  assert.equal(devRes.result?.["applied"], false);
  assert.equal(devRes.result?.["installProvenance"], "source-checkout");
  assert.equal(devRes.result?.["error"], "Installed from local source.");
  assert.equal(
    executedCommands.some((c) => c.command === "workbench.extensions.installExtension"),
    false,
  );
  devRuntime.dispose();

  // 2. Production mode with installExtension succeeds with canReloadHost: true
  const prodMock = createMockVscode({ workspaceRoots: [fixture.root] });
  const prodCommandsApi = prodMock.api.commands as unknown as {
    executeCommand: (command: string, ...rest: unknown[]) => Promise<unknown>;
    getCommands?: (filterInternal?: boolean) => Promise<string[]>;
  };
  const prodOrigExec = prodCommandsApi.executeCommand;
  prodCommandsApi.executeCommand = async (command: string, ...rest: unknown[]) => {
    executedCommands.push({ command, args: rest });
    if (
      command === "workbench.extensions.installExtension" ||
      command === "workbench.action.reloadWindow" ||
      command === "workbench.extensions.search"
    ) {
      return undefined;
    }
    return prodOrigExec(command, ...rest);
  };
  prodCommandsApi.getCommands = async () => registeredCommands;
  installMockVscode(prodMock);
  vscodeRuntime.__install(prodMock.api);

  const prodRuntime = extension.activate(
    { ...createExtensionContext(), extensionMode: 1 } as never,
    { skipLlmProbe: true },
  );
  t.after(() => prodRuntime.dispose());
  prodRuntime.openPanel({ kind: "workspace" });
  const prodWebview = prodMock.panel()?.webview;
  assert.ok(prodWebview);

  const prodRes = responseOf(await prodWebview.request("update.apply", { targetVersion: "1.2.0" }));
  assert.equal(prodRes.ok, true);
  assert.equal(prodRes.result?.["applied"], true);
  assert.equal(prodRes.result?.["installProvenance"], "vscode");
  assert.equal(prodRes.result?.["canReloadHost"], true);
  assert.equal(prodRes.result?.["restartRequired"], true);
  assert.equal(prodRes.result?.["restartHint"], "Reload window to apply.");
  assert.equal(
    executedCommands.some(
      (c) =>
        c.command === "workbench.extensions.installExtension" &&
        c.args[0] === "wizmodget.wikiwiz-vscode",
    ),
    true,
  );

  // 3. ww:reload-window and ww:open-extensions dispatch VS Code commands
  prodWebview.fire({ type: "ww:reload-window" });
  prodWebview.fire({ type: "ww:open-extensions", query: "@id:wizmodget.wikiwiz-vscode" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    executedCommands.some((c) => c.command === "workbench.action.reloadWindow"),
    true,
  );
  assert.equal(
    executedCommands.some(
      (c) =>
        c.command === "workbench.extensions.search" &&
        c.args[0] === "@id:wizmodget.wikiwiz-vscode",
    ),
    true,
  );

  // 4. Production mode without installExtension falls back cleanly
  registeredCommands = [];
  const noCmdRes = responseOf(await prodWebview.request("update.apply", { targetVersion: "1.2.0" }));
  assert.equal(noCmdRes.ok, true);
  assert.equal(noCmdRes.result?.["applied"], false);
  assert.equal(noCmdRes.result?.["installProvenance"], "vscode");
  assert.equal(noCmdRes.result?.["error"], "Open Extensions to update.");

  // 5. Verify webview/main.ts wires visibility, reload, open-extensions, and 120s timeout
  const pkgRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
  const webviewSrc = fs.readFileSync(path.join(pkgRoot, "src/webview/main.ts"), "utf8");
  assert.match(webviewSrc, /ww:visibility-changed/u);
  assert.match(webviewSrc, /ww:reload-window/u);
  assert.match(webviewSrc, /ww:open-extensions/u);
  assert.match(webviewSrc, /UPDATE_APPLY_RPC_TIMEOUT_MS/u);
  assert.match(webviewSrc, /subscribeVisibilityChanged/u);
  assert.match(webviewSrc, /reloadHostWindow/u);
  assert.match(webviewSrc, /openExtensionsView/u);
});

test("D023 §6 VS Code E2E: live activate() reports honest Sweeper · Auto and flips to Manual when Auto-review is toggled OFF", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());

  const autoRes = responseOf(
    await h.webview.request("telemetry.catchUp", { workspacePath: h.fixture.root }),
  );
  assert.equal(autoRes.ok, true);
  const autoSchedule = autoRes.result?.["sweeperSchedule"] as
    | { readonly localScheduleLabel?: string; readonly scheduled?: boolean }
    | undefined;
  assert.equal(autoSchedule?.localScheduleLabel, "Auto");
  assert.equal(autoSchedule?.scheduled, true);

  const toggleOff = responseOf(
    await h.webview.request("ai.updateGlobalSettings", { autoReviewFinishedChats: false }),
  );
  assert.equal(toggleOff.ok, true);

  const manualRes = responseOf(
    await h.webview.request("telemetry.catchUp", { workspacePath: h.fixture.root }),
  );
  assert.equal(manualRes.ok, true);
  const manualSchedule = manualRes.result?.["sweeperSchedule"] as
    | { readonly localScheduleLabel?: string; readonly scheduled?: boolean }
    | undefined;
  assert.equal(manualSchedule?.localScheduleLabel, "Manual");
  assert.equal(manualSchedule?.scheduled, false);

  // Restore default ON so sibling tests sharing `isolatedHome` see the clean default.
  await h.webview.request("ai.updateGlobalSettings", { autoReviewFinishedChats: true });
});
