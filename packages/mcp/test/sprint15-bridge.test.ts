/**
 * Sprint 15 MCP Bridge Tests (`D022`, `D023`, `WOS-138`):
 * - `roots/list` + `notifications/roots/list_changed` -> `workspace.discoverOpenFolders`
 * - `wikiwiz_ui_query` / `wikiwiz_ui_mutate` allowlist enforcement for all 22 Sprint 15 RPCs
 * - `ai.saveApiKey` secret-redaction invariant (never echoes plaintext `apiKey`)
 * - `app/main.ts` SEP-1865 `ui/message` (`target: "new"`) + `ui/update-model-context` handoff dispatch
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

import { isLocalDesktopPickerSupported } from "@wikiwiz/runtime";
import {
  ANTIGRAVITY_MESSAGE_META_KEY,
  MCP_APP_EXTENSION_ID,
  MCP_APP_PROTOCOL_VERSION,
  MCP_APP_RESOURCE_MIME_TYPE,
  MCP_APP_WORKSPACE_RESOURCE_URI,
  MCP_ROOTS_LIST_CHANGED_NOTIFICATION,
  MCP_ROOTS_LIST_METHOD,
  PLANNED_SPRINT15_UI_RPC_ACCESS_BY_METHOD,
  WIKIWIZ_MCP_APP_BOOT_ID,
  WIKIWIZ_MCP_APP_ROOT_ID,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  WIKIWIZ_UI_RPC_ACCESS_BY_METHOD,
  createWikiWizMcpServer,
  isReadOnlyWikiWizRpcMethod,
  isWikiWizRpcMethodName,
} from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

function successResult<T = Record<string, unknown>>(frame: unknown): T {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected success frame, got ${JSON.stringify(frame)}`,
  );
  return (frame as { readonly result: T }).result;
}

test("WIKIWIZ_UI_RPC_ACCESS_BY_METHOD includes all 52 RPCs and enforces query vs mutate allowlist", async (t) => {
  const sprint15Entries = Object.entries(PLANNED_SPRINT15_UI_RPC_ACCESS_BY_METHOD);
  assert.equal(sprint15Entries.length, 22);
  assert.equal(Object.keys(WIKIWIZ_UI_RPC_ACCESS_BY_METHOD).length, 52);
  assert.equal(isWikiWizRpcMethodName("proposals.draftCombined"), true);
  assert.equal(isReadOnlyWikiWizRpcMethod("proposals.draftCombined"), false);
  assert.equal(isWikiWizRpcMethodName("proposals.restoreSuperseded"), true);
  assert.equal(isReadOnlyWikiWizRpcMethod("proposals.restoreSuperseded"), false);
  assert.equal(isWikiWizRpcMethodName("proposals.getRevision"), true);
  assert.equal(isReadOnlyWikiWizRpcMethod("proposals.getRevision"), true);
  assert.equal(isWikiWizRpcMethodName("changes.undoSweep"), true);
  assert.equal(isReadOnlyWikiWizRpcMethod("changes.undoSweep"), false);
  assert.equal(isWikiWizRpcMethodName("update.apply"), true);
  assert.equal(isReadOnlyWikiWizRpcMethod("update.apply"), false);
  assert.equal(isWikiWizRpcMethodName("app.copyText"), true);
  assert.equal(isReadOnlyWikiWizRpcMethod("app.copyText"), false);

  for (const [method, access] of sprint15Entries) {
    assert.equal(isWikiWizRpcMethodName(method), true, `missing ${method}`);
    assert.equal(isReadOnlyWikiWizRpcMethod(method as never), access === "query");
  }

  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-mcp-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const vault = seedVault(t, {
    nodes: [{ id: "home", title: "Home", type: "playbook", body: "Home body." }],
  });
  const server = createWikiWizMcpServer(
    {
      workspacePath: vault.dir,
      workspaceRegistryPath: registryPath,
      uiApps: "always",
    },
    { env: { WIKIWIZ_HOME: homeDir } },
  );
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", { protocolVersion: "2025-03-26" });

  // Every mutating Sprint 15 RPC must be rejected on `wikiwiz_ui_query`.
  for (const [method, access] of sprint15Entries) {
    if (access !== "mutate") {
      continue;
    }
    const call = successResult<{
      structuredContent: { response: { ok: boolean; error?: { code: string; message: string } } };
    }>(
      await client.request("tools/call", {
        name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
        arguments: { id: `q-${method}`, method, params: {} },
      }),
    );
    assert.equal(call.structuredContent.response.ok, false, `${method} must be blocked on query`);
    assert.equal(call.structuredContent.response.error?.code, "BAD_REQUEST");
  }

  // Read-only Sprint 15 RPCs succeed cleanly through `wikiwiz_ui_query`.
  const storageRes = successResult<{
    structuredContent: { response: { ok: boolean; result: { workspaceId: string } } };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "q-storage", method: "storage.getStatus", params: {} },
    }),
  );
  assert.equal(storageRes.structuredContent.response.ok, true);
  assert.ok(storageRes.structuredContent.response.result.workspaceId.length > 0);

  const approvalsRes = successResult<{
    structuredContent: { response: { ok: boolean; result: { settings: { preset: string } } } };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "q-approvals", method: "approvals.getSettings", params: {} },
    }),
  );
  assert.equal(approvalsRes.structuredContent.response.ok, true);
  assert.equal(approvalsRes.structuredContent.response.result.settings.preset, "balanced");

  // Mutating `ai.saveApiKey` succeeds via `wikiwiz_ui_mutate` and NEVER leaks plaintext `apiKey`.
  const fakeSecret = "sk-test-mcp-never-leak-98765";
  const saveKeyFrame = await client.request("tools/call", {
    name: WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
    arguments: {
      id: "m-save-key",
      method: "ai.saveApiKey",
      params: {
        provider: "openai",
        apiKey: fakeSecret,
        preferredStorageKind: "session-memory",
      },
    },
  });
  assert.equal(JSON.stringify(saveKeyFrame).includes(fakeSecret), false);
  const saveKeyRes = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: { saved: boolean; credential: { hasApiKey: boolean; keyHint: string | null } };
      };
    };
  }>(saveKeyFrame);
  assert.equal(saveKeyRes.structuredContent.response.ok, true);
  assert.equal(saveKeyRes.structuredContent.response.result.saved, true);
  assert.equal(saveKeyRes.structuredContent.response.result.credential.hasApiKey, true);
  assert.equal(saveKeyRes.structuredContent.response.result.credential.keyHint, "••••8765");
});

test("MCP server queries client roots/list for workspace.discoverOpenFolders and refreshes on notifications/roots/list_changed", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-roots-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  const folderOne = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-root-one-"));
  const folderTwo = fs.mkdtempSync(path.join(os.tmpdir(), "wos138-root-two-"));
  fs.writeFileSync(path.join(folderOne, "README.md"), "# Project One\n", "utf8");
  fs.writeFileSync(path.join(folderTwo, "package.json"), '{"name":"project-two"}\n', "utf8");

  t.after(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(folderOne, { recursive: true, force: true });
    fs.rmSync(folderTwo, { recursive: true, force: true });
  });

  const vault = seedVault(t, {
    nodes: [{ id: "home", title: "Home", type: "playbook", body: "Home body." }],
  });
  const server = createWikiWizMcpServer(
    {
      workspacePath: vault.dir,
      workspaceRegistryPath: registryPath,
      uiApps: "always",
    },
    { env: { WIKIWIZ_HOME: homeDir } },
  );
  t.after(async () => {
    await server.close();
  });

  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const connection = server.connect(toServer, toClient);
  t.after(async () => {
    await connection.close();
    toServer.destroy();
    toClient.destroy();
  });

  let activeRoots = [{ uri: pathToFileURL(folderOne).href, name: "folder-one" }];
  let rootsRequests = 0;
  let seq = 1;
  const pendingReplies = new Map<string | number, (frame: Record<string, unknown>) => void>();

  let buffer = "";
  toClient.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let nl = buffer.indexOf("\n");
    while (nl >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf("\n");
      if (line.length === 0) {
        continue;
      }
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed["method"] === MCP_ROOTS_LIST_METHOD && parsed["id"] !== undefined) {
        rootsRequests += 1;
        toServer.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: parsed["id"],
            result: { roots: activeRoots },
          })}\n`,
        );
        continue;
      }
      const id = parsed["id"];
      if (id !== undefined && (typeof id === "string" || typeof id === "number")) {
        const resolve = pendingReplies.get(id);
        if (resolve !== undefined) {
          pendingReplies.delete(id);
          resolve(parsed);
        }
      }
    }
  });

  const sendRequest = (method: string, params?: unknown): Promise<Record<string, unknown>> => {
    const id = seq++;
    return new Promise((resolve) => {
      pendingReplies.set(id, resolve);
      toServer.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) })}\n`,
      );
    });
  };

  await sendRequest("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {
      roots: { listChanged: true },
      extensions: {
        [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE] },
      },
    },
  });
  toServer.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  const first = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          folders: Array<{ folderPath: string; source: string; hasExistingProjectSignals?: boolean }>;
          supportsNativePicker: boolean;
        };
      };
    };
  }>(
    await sendRequest("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "disc-1", method: "workspace.discoverOpenFolders", params: {} },
    }),
  );
  assert.equal(first.structuredContent.response.ok, true);
  assert.equal(
    first.structuredContent.response.result.supportsNativePicker,
    isLocalDesktopPickerSupported({ WIKIWIZ_HOME: homeDir }),
  );
  assert.equal(first.structuredContent.response.result.folders.length, 1);
  assert.equal(
    first.structuredContent.response.result.folders[0]?.folderPath,
    fs.realpathSync(folderOne),
  );
  assert.equal(first.structuredContent.response.result.folders[0]?.source, "mcp-roots");
  assert.equal(first.structuredContent.response.result.folders[0]?.hasExistingProjectSignals, true);
  assert.equal(rootsRequests, 1);

  // Subsequent call uses cached roots until `notifications/roots/list_changed`.
  await sendRequest("tools/call", {
    name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
    arguments: { id: "disc-2", method: "workspace.discoverOpenFolders", params: {} },
  });
  assert.equal(rootsRequests, 1);

  // Client adds a second root and sends `notifications/roots/list_changed`.
  activeRoots = [
    { uri: pathToFileURL(folderOne).href, name: "folder-one" },
    { uri: pathToFileURL(folderTwo).href, name: "folder-two" },
  ];
  toServer.write(
    `${JSON.stringify({ jsonrpc: "2.0", method: MCP_ROOTS_LIST_CHANGED_NOTIFICATION })}\n`,
  );

  const refreshed = successResult<{
    structuredContent: {
      response: { ok: boolean; result: { folders: Array<{ folderPath: string }> } };
    };
  }>(
    await sendRequest("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "disc-3", method: "workspace.discoverOpenFolders", params: {} },
    }),
  );
  assert.equal(rootsRequests, 2);
  assert.deepEqual(
    refreshed.structuredContent.response.result.folders.map((f) => f.folderPath),
    [fs.realpathSync(folderOne), fs.realpathSync(folderTwo)],
  );
});

test("app/main.ts dispatches ui/update-model-context and ui/message (target: new) on ai.handoffAction", async (t) => {
  const vault = seedVault(t, {
    nodes: [{ id: "home", title: "Home", type: "playbook", body: "Home body." }],
  });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir, uiApps: "always" }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", { protocolVersion: "2025-03-26" });

  // Minimal DOM + host postMessage harness driving the compiled `dist/mcp-app.js` IIFE in `vm`.
  class MiniElement {
    id = "";
    className = "";
    nodeType = 1;
    dataset: Record<string, string> = {};
    style = {
      colorScheme: "dark",
      setProperty() {},
      removeProperty() {},
      getPropertyValue: () => "",
    };
    parentNode: MiniElement | null = null;
    childNodes: MiniElement[] = [];
    ownerDocument: unknown = null;
    textContent = "";
    private readonly attrs = new Map<string, string>();
    constructor(readonly tagName: string) {}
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
    appendChild(child: MiniElement): MiniElement {
      child.parentNode = this;
      child.ownerDocument = this.ownerDocument;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child: MiniElement, ref: MiniElement | null): MiniElement {
      if (ref === null) return this.appendChild(child);
      child.parentNode = this;
      child.ownerDocument = this.ownerDocument;
      const idx = this.childNodes.indexOf(ref);
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild(child: MiniElement): MiniElement {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    remove(): void {
      this.parentNode?.removeChild(this);
    }
    addEventListener(): void {}
    removeEventListener(): void {}
    getBoundingClientRect(): { width: number; height: number } {
      return { width: 1000, height: 800 };
    }
    findById(id: string): MiniElement | null {
      if (this.id === id || this.getAttribute("id") === id) return this;
      for (const child of this.childNodes) {
        const hit = child.findById(id);
        if (hit !== null) return hit;
      }
      return null;
    }
  }

  interface MountedMcpAppTestHandle {
    rpc: {
      handoffAiAction?(params: Record<string, unknown>): Promise<Record<string, unknown>>;
    };
    ready: Promise<void>;
    dispose(): void;
  }

  const bundleCode = fs.readFileSync(path.join(pkgRoot, "dist/mcp-app.js"), "utf8");
  const wrappedBundle = bundleCode.replace(
    /bootWikiWizMcpApp\(\);/gu,
    "globalThis.__mountedMcpApp = bootWikiWizMcpApp();",
  );
  const listeners2 = new Set<(ev: { data?: unknown; source?: unknown }) => void>();
  const hostCalls2: Array<{ method: string; params: Record<string, unknown> }> = [];
  const parentWindow2 = {
    postMessage(rawMessage: unknown): void {
      const frame = rawMessage as Record<string, unknown>;
      const method = frame["method"];
      if (typeof method !== "string") return;
      const params = (frame["params"] ?? {}) as Record<string, unknown>;
      hostCalls2.push({ method, params });
      const respond = (result: unknown): void => {
        queueMicrotask(() => {
          for (const listener of [...listeners2]) {
            listener({ data: { jsonrpc: "2.0", id: frame["id"], result }, source: parentWindow2 });
          }
        });
      };
      if (method === "ui/initialize") {
        respond({
          protocolVersion: MCP_APP_PROTOCOL_VERSION,
          hostInfo: { name: "antigravity", version: "2.40.0" },
          hostCapabilities: { serverTools: {}, openLinks: {}, message: {}, updateModelContext: {} },
          hostContext: { theme: "dark", displayMode: "fullscreen" },
        });
        return;
      }
      if (method === "ui/update-model-context" || method === "ui/message") {
        respond({});
        return;
      }
      if (method === "tools/call") {
        void (async () => {
          const dispatched = await client.request("tools/call", params);
          respond((dispatched as { result: unknown }).result);
        })();
      }
    },
  };
  const eventWindow2 = {
    innerWidth: 1200,
    parent: parentWindow2,
    addEventListener(type: string, fn: (ev: { data?: unknown; source?: unknown }) => void): void {
      if (type === "message") listeners2.add(fn);
    },
    removeEventListener(type: string, fn: (ev: { data?: unknown; source?: unknown }) => void): void {
      if (type === "message") listeners2.delete(fn);
    },
  };
  const htmlEl2 = new MiniElement("html");
  htmlEl2.setAttribute("data-ww-color-scheme", "dark");
  const headEl2 = htmlEl2.appendChild(new MiniElement("head"));
  const bodyEl2 = htmlEl2.appendChild(new MiniElement("body"));
  const bootEl2 = bodyEl2.appendChild(new MiniElement("div"));
  bootEl2.setAttribute("id", WIKIWIZ_MCP_APP_BOOT_ID);
  const rootEl3 = bodyEl2.appendChild(new MiniElement("div"));
  rootEl3.setAttribute("id", WIKIWIZ_MCP_APP_ROOT_ID);
  const fakeDoc2: Record<string, unknown> = {
    readyState: "complete",
    documentElement: htmlEl2,
    head: headEl2,
    body: bodyEl2,
    createElement: (tag: string) => {
      const el = new MiniElement(tag);
      el.ownerDocument = fakeDoc2;
      return el;
    },
    createElementNS: (_ns: string, tag: string) => {
      const el = new MiniElement(tag);
      el.ownerDocument = fakeDoc2;
      return el;
    },
    createTextNode: () => {
      const el = new MiniElement("text");
      el.ownerDocument = fakeDoc2;
      return el;
    },
    getElementById: (id: string) => htmlEl2.findById(id),
    querySelector: () => null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  htmlEl2.ownerDocument = fakeDoc2;
  headEl2.ownerDocument = fakeDoc2;
  bodyEl2.ownerDocument = fakeDoc2;
  bootEl2.ownerDocument = fakeDoc2;
  rootEl3.ownerDocument = fakeDoc2;
  const sandbox2 = vm.createContext({
    window: eventWindow2,
    document: fakeDoc2,
    navigator: { language: "en-US" },
    innerWidth: 1200,
    innerHeight: 800,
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
  vm.runInContext(wrappedBundle, sandbox2, { filename: "dist/mcp-app.js" });
  const mounted = (sandbox2 as { __mountedMcpApp?: MountedMcpAppTestHandle }).__mountedMcpApp;
  assert.ok(mounted);
  t.after(() => mounted.dispose());
  await mounted.ready;

  // Trigger Plane A (`run-sweeper`) and Plane B (`ask-in-chat`) handoffs through the guest RPC client.
  const planeAResult = await mounted.rpc.handoffAiAction?.({
    action: "run-sweeper",
    skillName: "wikiwiz-sweeper",
    workspacePath: vault.dir,
    prompt: "Run a knowledge sweep for recent commits.",
    target: "new",
  });
  assert.equal(planeAResult?.dispatched, true);
  assert.equal(planeAResult?.mode, "chat-message");

  const planeBResult = await mounted.rpc.handoffAiAction?.({
    action: "ask-in-chat",
    workspacePath: vault.dir,
    prompt: "Explain D023 two-plane AI routing.",
    citedNodeIds: ["home"],
    contextMarkdown: "[1] home — Welcome to the shared WikiWiz organizational vault.",
    target: "new",
  });
  assert.equal(planeBResult?.dispatched, true);
  assert.equal(planeBResult?.mode, "chat-message");

  const contextUpdates = hostCalls2.filter((call) => call.method === "ui/update-model-context");
  assert.equal(contextUpdates.length, 2);

  const chatMessages = hostCalls2.filter((call) => call.method === "ui/message");
  assert.equal(chatMessages.length, 2);
  assert.equal(chatMessages[0]?.params["target"], undefined);
  assert.equal(chatMessages[1]?.params["target"], undefined);
  assert.equal(
    (chatMessages[0]?.params["_meta"] as Record<string, Record<string, unknown>>)?.[
      ANTIGRAVITY_MESSAGE_META_KEY
    ]?.["target"],
    "new",
  );
  assert.equal(
    (chatMessages[1]?.params["_meta"] as Record<string, Record<string, unknown>>)?.[
      ANTIGRAVITY_MESSAGE_META_KEY
    ]?.["target"],
    "new",
  );
  const msgContent = chatMessages[1]?.params["content"] as Array<{ text?: string }> | undefined;
  assert.ok(msgContent?.[0]?.text?.includes("Cited WikiWiz nodes: home"));

  const mutateCalls = hostCalls2.filter(
    (call) =>
      call.method === "tools/call" && call.params["name"] === WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  );
  assert.equal(mutateCalls.length, 2);
});
