/**
 * End-to-end `SEP-1865` MCP Apps UI surface, Antigravity 2.0 entrypoints, app-only RPC bridges,
 * and live sandboxed guest execution (`D013`, `WOS-96`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

import {
  ANTIGRAVITY_MESSAGE_META_KEY,
  ANTIGRAVITY_UI_META_KEY,
  GLOBAL_MCP_INSTRUCTIONS,
  MCP_APP_EXTENSION_ID,
  MCP_APP_PROTOCOL_VERSION,
  MCP_APP_RESOURCE_MIME_TYPE,
  MCP_APP_WORKSPACE_RESOURCE_URI,
  OPENAI_ICON_STYLE_META_KEY,
  OPENAI_MESSAGE_META_KEY,
  OPENAI_UI_META_KEY,
  WIKIWIZ_MCP_APP_BOOT_ID,
  WIKIWIZ_MCP_APP_ROOT_ID,
  WIKIWIZ_MCP_MONOCHROME_ICONS,
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
  WIKIWIZ_MCP_PANEL_TOOL_NAME,
  WIKIWIZ_MCP_SIDEBAR_TOOL_NAME,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  createWikiWizMcpServer,
  escapeInlineScriptContent,
  renderMcpAppHtml,
} from "../src/index.js";
import type { JsonRpcSuccessResponse } from "../src/index.js";
import { connectClient, delay } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

const FIXTURE_NODES = [
  {
    id: "home",
    title: "Home",
    type: "playbook",
    body: "# Home\n\nWelcome to the shared WikiWiz organizational vault.",
    scopes: ["domain:wizos"],
  },
  {
    id: "D013-mcp-app",
    title: "D013: Multi-Harness MCP Apps Surface",
    type: "decision",
    body: "MCP Apps renders WikiWebShell inside ui://wikiwiz/workspace.",
    scopes: ["domain:ui-architecture"],
  },
] as const;

function successFrame(frame: unknown): JsonRpcSuccessResponse {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected a success frame, got ${JSON.stringify(frame)}`,
  );
  return frame as JsonRpcSuccessResponse;
}

test("SEP-1865 capability negotiation: auto keeps 6 tools for text clients and advertises MCP Apps to UI hosts", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });

  // 1. Plain text-only MCP client (`capabilities: {}`): sees only the 6 canonical tools.
  const textServer = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await textServer.close();
  });
  const textClient = connectClient(textServer);
  t.after(async () => {
    await textClient.close();
  });

  const textInit = successFrame(
    await textClient.request("initialize", { protocolVersion: "2025-03-26", capabilities: {} }),
  ).result as { capabilities: Record<string, unknown> };
  assert.equal("extensions" in textInit.capabilities, false);

  const textTools = successFrame(await textClient.request("tools/list")).result as {
    tools: Array<{ name: string }>;
  };
  assert.equal(textTools.tools.length, 6);

  // 2. SEP-1865 MCP Apps host (Antigravity 2.0 / Claude Desktop / Codex App): negotiates UI surface.
  const uiServer = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await uiServer.close();
  });
  const uiClient = connectClient(uiServer);
  t.after(async () => {
    await uiClient.close();
  });

  const uiInit = successFrame(
    await uiClient.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {
        extensions: {
          [MCP_APP_EXTENSION_ID]: {
            mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
          },
        },
      },
    }),
  ).result as { capabilities: { extensions?: Record<string, unknown> } };
  assert.deepEqual(uiInit.capabilities.extensions, {
    [MCP_APP_EXTENSION_ID]: {
      mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
    },
  });

  const uiTools = successFrame(await uiClient.request("tools/list")).result as {
    tools: Array<{
      name: string;
      title?: string;
      annotations?: { readOnlyHint?: boolean };
      icons?: unknown[];
      _meta?: Record<string, unknown>;
    }>;
  };
  const names = uiTools.tools.map((tool) => tool.name);
  assert.equal(names.includes(WIKIWIZ_MCP_OPEN_TOOL_NAME), true);
  assert.equal(names.includes(WIKIWIZ_MCP_SIDEBAR_TOOL_NAME), true);
  assert.equal(names.includes(WIKIWIZ_MCP_PANEL_TOOL_NAME), true);
  assert.equal(names.includes(WIKIWIZ_MCP_UI_QUERY_TOOL_NAME), true);
  assert.equal(names.includes(WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME), true);

  const openTool = uiTools.tools.find((tool) => tool.name === WIKIWIZ_MCP_OPEN_TOOL_NAME);
  assert.ok(openTool);
  assert.equal(openTool.title, "WikiWiz");
  assert.deepEqual(openTool.icons, WIKIWIZ_MCP_MONOCHROME_ICONS);
  assert.deepEqual(openTool._meta?.["ui"], {
    resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
    visibility: ["model", "app"],
  });
  assert.deepEqual(openTool._meta?.[ANTIGRAVITY_UI_META_KEY], {
    entrypoints: [
      { type: "global", title: "WikiWiz" },
      { type: "aux_pane", title: "WikiWiz" },
    ],
  });
  assert.equal(openTool._meta?.[OPENAI_ICON_STYLE_META_KEY], "monochrome");

  const sidebarTool = uiTools.tools.find((tool) => tool.name === WIKIWIZ_MCP_SIDEBAR_TOOL_NAME);
  assert.ok(sidebarTool);
  assert.equal(sidebarTool.title, "WikiWiz");
  assert.deepEqual(sidebarTool.icons, WIKIWIZ_MCP_MONOCHROME_ICONS);
  assert.deepEqual(sidebarTool._meta?.["ui"], {
    resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
    visibility: ["app"],
  });
  assert.deepEqual(sidebarTool._meta?.[OPENAI_UI_META_KEY], {
    entrypoints: [{ type: "global" }],
  });
  assert.equal(sidebarTool._meta?.[OPENAI_ICON_STYLE_META_KEY], "monochrome");

  const panelTool = uiTools.tools.find((tool) => tool.name === WIKIWIZ_MCP_PANEL_TOOL_NAME);
  assert.ok(panelTool);
  assert.equal(panelTool.title, "WikiWiz");
  assert.deepEqual(panelTool.icons, WIKIWIZ_MCP_MONOCHROME_ICONS);
  assert.deepEqual(panelTool._meta?.["ui"], {
    resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
    visibility: ["app"],
  });
  assert.deepEqual(panelTool._meta?.[OPENAI_UI_META_KEY], {
    entrypoints: [{ type: "thread" }],
  });
  assert.equal(panelTool._meta?.[OPENAI_ICON_STYLE_META_KEY], "monochrome");

  const queryTool = uiTools.tools.find((tool) => tool.name === WIKIWIZ_MCP_UI_QUERY_TOOL_NAME);
  assert.ok(queryTool);
  assert.equal(queryTool.annotations?.readOnlyHint, true);
  assert.deepEqual(queryTool._meta?.["ui"], {
    resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
    visibility: ["app"],
  });

  const mutateTool = uiTools.tools.find((tool) => tool.name === WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME);
  assert.ok(mutateTool);
  assert.equal(mutateTool.annotations?.readOnlyHint, false);
  assert.deepEqual(mutateTool._meta?.["ui"], {
    resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
    visibility: ["app"],
  });

  const uiResources = successFrame(await uiClient.request("resources/list")).result as {
    resources: Array<{ uri: string; mimeType?: string; _meta?: Record<string, unknown> }>;
  };
  assert.deepEqual(
    uiResources.resources.map((r) => r.uri),
    ["wiki://home", MCP_APP_WORKSPACE_RESOURCE_URI],
  );
  const appResource = uiResources.resources[1];
  assert.equal(appResource?.mimeType, MCP_APP_RESOURCE_MIME_TYPE);
  assert.deepEqual(appResource?._meta, {
    ui: { prefersBorder: false },
    [OPENAI_UI_META_KEY]: {
      availableDisplayModes: ["inline", "fullscreen"],
      preferredDisplayMode: "fullscreen",
    },
  });
});

test("compiled dist/mcp-app.js bundle passes AST sandbox verification and script-tag escaping", async () => {
  const bundlerUrl = pathToFileURL(path.join(pkgRoot, "scripts/build-mcp-app.mjs")).href;
  const bundler = (await import(bundlerUrl)) as {
    verifyMcpAppBundle(bundleText: string): void;
    MCP_APP_OUT_PATH: string;
  };
  const bundleText = fs.readFileSync(bundler.MCP_APP_OUT_PATH, "utf8");
  bundler.verifyMcpAppBundle(bundleText);

  assert.throws(
    () => bundler.verifyMcpAppBundle(`${bundleText}\nconst bad = new WebSocket("ws://localhost");`),
    /WebSocket/,
  );

  // `</script>` inside a literal must never terminate the inline `<script>` tag in HTML.
  const html = renderMcpAppHtml({ bundleJs: 'const snippet = "</script><img onerror=1>";' });
  const scriptMatches = html.match(/<\/script>/giu) ?? [];
  assert.equal(scriptMatches.length, 1, "only the closing </script> tag may appear unescaped");
  assert.equal(escapeInlineScriptContent("</SCRIPT>"), "<\\/script>");
  assert.equal(html.includes("Opening your project knowledge..."), true);
  assert.equal(html.includes("organizational context"), false);
});

test("wikiwiz_open, wikiwiz_ui_query, and wikiwiz_ui_mutate drive real Vault RPCs and enforce read-only isolation", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir, uiApps: "always" }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", { protocolVersion: "2025-03-26" });

  // 1. Entrypoint launch invokes `wikiwiz_open`, `wikiwiz_sidebar`, and `wikiwiz_panel` with `{}`.
  for (const launcher of [
    WIKIWIZ_MCP_OPEN_TOOL_NAME,
    WIKIWIZ_MCP_SIDEBAR_TOOL_NAME,
    WIKIWIZ_MCP_PANEL_TOOL_NAME,
  ]) {
    const opened = successFrame(
      await client.request("tools/call", { name: launcher, arguments: {} }),
    ).result as {
      content: Array<{ text: string }>;
      structuredContent?: { target?: { kind?: string }; canvasMode?: string; workspacePath?: string };
    };
    assert.equal(opened.structuredContent?.target?.kind, "primer", `${launcher} defaults to Home`);
    assert.equal(opened.structuredContent?.canvasMode, "read");
    assert.equal(opened.structuredContent?.workspacePath, fs.realpathSync(vault.dir));
  }

  // 2. Read-only `wikiwiz_ui_query` serves `workspace.status` and `nodes.get`.
  const statusCall = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "req-1", method: "workspace.status", params: {} },
    }),
  ).result as {
    structuredContent: {
      response: { ok: boolean; result: { currentWorkspace: { workspaceId: string } } };
    };
  };
  assert.equal(statusCall.structuredContent.response.ok, true);
  assert.ok(statusCall.structuredContent.response.result.currentWorkspace.workspaceId.length > 0);

  // 3. `wikiwiz_ui_query` refuses mutating RPC methods cleanly.
  const blockedMutate = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "req-bad",
        method: "proposals.submit",
        params: {},
      },
    }),
  ).result as { structuredContent: { response: { ok: boolean; error?: { code: string } } } };
  assert.equal(blockedMutate.structuredContent.response.ok, false);
  assert.equal(blockedMutate.structuredContent.response.error?.code, "BAD_REQUEST");

  // 4. `wikiwiz_ui_mutate` stages a core-governance proposal into `.wikiwiz/staging.sqlite`, then `wikiwiz_ui_query` sees it.
  const staged = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
      arguments: {
        id: "req-stage",
        method: "proposals.submit",
        params: {
          submission: {
            operation: "create-node",
            targetNodeId: "d900-from-mcp-app",
            candidateNodeType: "decision",
            candidateEpistemicStatus: "ratified-decision",
            targetRelativePath: "wiki/decisions/d900-from-mcp-app.md",
            proposedMarkdown: [
              "---",
              "id: d900-from-mcp-app",
              "type: decision",
              "status: ratified-decision",
              "owners: [john]",
              "scopes:",
              "  - domain:wizos",
              "---",
              "",
              "# Decision from MCP App",
              "",
              "Staged interactively from the MCP App UI.",
              "",
            ].join("\n"),
            rationale: "Verify mutating UI RPC bridge.",
            producerId: "mcp-app-ui",
            modelTier: "human",
            provenanceRefs: [{ uri: "dsh-session://mcp-app", kind: "dsh-session" }],
          },
        },
      },
    }),
  ).result as { structuredContent: { response: { ok: boolean } } };
  assert.equal(staged.structuredContent.response.ok, true);

  const inboxList = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "req-inbox", method: "proposals.list", params: { statuses: ["pending"] } },
    }),
  ).result as {
    structuredContent: {
      response: {
        ok: boolean;
        result: { items: Array<{ proposal: { targetNodeId: string } }> };
      };
    };
  };
  assert.equal(inboxList.structuredContent.response.ok, true);
  assert.equal(
    inboxList.structuredContent.response.result.items.some(
      (item) => item.proposal.targetNodeId === "d900-from-mcp-app",
    ),
    true,
  );
});

test("live ui://wikiwiz/workspace HTML bundle executes SEP-1865 handshake, mounts WikiWebShell, syncs theme, and answers ping/teardown", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir, uiApps: "always" }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", { protocolVersion: "2025-03-26" });

  const resourceFrame = successFrame(
    await client.request("resources/read", { uri: MCP_APP_WORKSPACE_RESOURCE_URI }),
  ).result as { contents: Array<{ uri: string; mimeType?: string; text: string }> };
  const html = resourceFrame.contents[0]?.text ?? "";
  assert.equal(resourceFrame.contents[0]?.mimeType, MCP_APP_RESOURCE_MIME_TYPE);
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(Buffer.byteLength(html, "utf8") < 2 * 1024 * 1024);

  // Extract the inlined script directly from the HTML document, exactly as an iframe parser does.
  const scriptOpen = html.indexOf("<script>\n");
  const scriptClose = html.lastIndexOf("\n</script>");
  assert.ok(scriptOpen > 0 && scriptClose > scriptOpen);
  const inlineScript = html.slice(scriptOpen + "<script>\n".length, scriptClose);

  // Minimal DOM + SEP-1865 host harness.
  class MiniStyle {
    colorScheme = "dark";
    readonly props = new Map<string, string>();
    setProperty(k: string, v: string): void {
      this.props.set(k, v);
    }
    removeProperty(k: string): void {
      this.props.delete(k);
    }
    getPropertyValue(k: string): string {
      return this.props.get(k) ?? "";
    }
  }
  class MiniNode {
    nodeType: number;
    nodeValue: string | null;
    parentNode: MiniElement | null = null;
    childNodes: MiniNode[] = [];
    constructor(nodeType: number, nodeValue: string | null = null) {
      this.nodeType = nodeType;
      this.nodeValue = nodeValue;
    }
    get firstChild(): MiniNode | null {
      return this.childNodes[0] ?? null;
    }
    get nextSibling(): MiniNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }
    get textContent(): string {
      if (this.nodeType === 3) return this.nodeValue ?? "";
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(next: string) {
      if (this.nodeType === 3) {
        this.nodeValue = next;
        return;
      }
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = next.length > 0 ? [new MiniNode(3, next)] : [];
      for (const child of this.childNodes) child.parentNode = this as unknown as MiniElement;
    }
  }
  class MiniElement extends MiniNode {
    readonly tagName: string;
    readonly style = new MiniStyle();
    readonly dataset: Record<string, string> = {};
    id = "";
    private readonly attrs = new Map<string, string>();
    private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
    constructor(tagName: string) {
      super(1, null);
      this.tagName = tagName.toUpperCase();
    }
    setAttribute(name: string, value: string): void {
      const str = String(value);
      this.attrs.set(name, str);
      if (name === "id") this.id = str;
    }
    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }
    removeAttribute(name: string): void {
      this.attrs.delete(name);
    }
    appendChild<T extends MiniNode>(child: T): T {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
      if (ref === null) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(ref);
      child.parentNode = this;
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild<T extends MiniNode>(child: T): T {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove(): void {
      if (this.parentNode !== null) {
        this.parentNode.removeChild(this);
      }
    }
    addEventListener(type: string, fn: (ev: unknown) => void): void {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }
    removeEventListener(type: string, fn: (ev: unknown) => void): void {
      this.listeners.get(type)?.delete(fn);
    }
    getBoundingClientRect(): { width: number; height: number } {
      return { width: 1200, height: 800 };
    }
    findById(id: string): MiniElement | null {
      if (this.getAttribute("id") === id || this.id === id) return this;
      for (const child of this.childNodes) {
        if (child instanceof MiniElement) {
          const hit = child.findById(id);
          if (hit) return hit;
        }
      }
      return null;
    }
  }

  const htmlEl = new MiniElement("html");
  htmlEl.setAttribute("data-ww-color-scheme", "dark");
  const headEl = htmlEl.appendChild(new MiniElement("head"));
  const bodyEl = htmlEl.appendChild(new MiniElement("body"));
  const bootEl = bodyEl.appendChild(new MiniElement("div"));
  bootEl.setAttribute("id", WIKIWIZ_MCP_APP_BOOT_ID);
  bootEl.textContent = "Loading...";
  const rootEl = bodyEl.appendChild(new MiniElement("div"));
  rootEl.setAttribute("id", WIKIWIZ_MCP_APP_ROOT_ID);

  const windowListeners = new Map<string, Set<(ev: { data?: unknown; source?: unknown }) => void>>();
  const outboundMethods: string[] = [];
  let sawInitialized = false;
  let toolCallBeforeInitialized = false;
  const hostReplies = new Map<string, unknown>();

  const parentWindow = {
    postMessage(rawMessage: unknown): void {
      const frame = rawMessage as Record<string, unknown>;
      if (typeof frame["method"] === "string") {
        outboundMethods.push(frame["method"]);
        if (frame["method"] === "ui/notifications/initialized") {
          sawInitialized = true;
          return;
        }
        if (frame["method"] === "tools/call" && !sawInitialized) {
          toolCallBeforeInitialized = true;
        }
        if (frame["method"] === "ui/initialize") {
          queueMicrotask(() => {
            deliverToGuest({
              jsonrpc: "2.0",
              id: frame["id"],
              result: {
                protocolVersion: MCP_APP_PROTOCOL_VERSION,
                hostInfo: { name: "antigravity", version: "2.39.0" },
                hostCapabilities: { serverTools: {}, openLinks: {} },
                hostContext: {
                  theme: "dark",
                  displayMode: "fullscreen",
                  styles: {
                    variables: {
                      "--color-background-primary": "#101216",
                      "--color-text-primary": "#f5f7fa",
                    },
                  },
                },
              },
            });
          });
          return;
        }
        if (frame["method"] === "tools/call") {
          void (async () => {
            const dispatched = await client.request("tools/call", frame["params"] as Record<string, unknown>);
            const rpcRes = successFrame(dispatched);
            deliverToGuest({
              jsonrpc: "2.0",
              id: frame["id"],
              result: rpcRes.result,
            });
          })();
        }
      } else if ("id" in frame && "result" in frame) {
        hostReplies.set(String(frame["id"]), frame["result"]);
      }
    },
  };

  const fakeWindow = {
    parent: parentWindow,
    innerWidth: 1280,
    innerHeight: 860,
    addEventListener(type: string, fn: (ev: { data?: unknown; source?: unknown }) => void): void {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: { data?: unknown; source?: unknown }) => void): void {
      windowListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  };

  function deliverToGuest(data: unknown): void {
    for (const listener of [...(windowListeners.get("message") ?? [])]) {
      listener({ data, source: parentWindow });
    }
  }

  const fakeDocument = {
    readyState: "complete",
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    createElement: (tag: string) => new MiniElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniElement(tag),
    createTextNode: (text: string) => new MiniNode(3, text),
    getElementById: (id: string) => htmlEl.findById(id),
    querySelector: () => null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };

  const sandbox = vm.createContext({
    window: fakeWindow,
    document: fakeDocument,
    navigator: { language: "en-US" },
    innerWidth: 1280,
    innerHeight: 860,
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
  // Strictly sandboxed opaque-origin SEP-1865 iframes (`sandbox="allow-scripts"`, no
  // `allow-same-origin`) throw `DOMException (SecurityError)` when `sessionStorage` is read
  // (`WOS-108`). Mirror that real browser trap here so `WikiWebShell` must never crash on mount.
  const throwOpaqueStorage = (): never => {
    throw new DOMException(
      "Failed to read the 'sessionStorage' property from 'Window': Access is denied for this document.",
      "SecurityError",
    );
  };
  Object.defineProperty(sandbox, "sessionStorage", {
    get: throwOpaqueStorage,
    configurable: true,
  });
  Object.defineProperty(fakeWindow, "sessionStorage", {
    get: throwOpaqueStorage,
    configurable: true,
  });

  vm.runInContext(inlineScript, sandbox, { filename: "ui://wikiwiz/workspace" });

  // Wait for handshake + initial `WikiWebShell` RPC hydration (`workspace.status`, `nodes.list`, `nodes.get`).
  for (let tick = 0; tick < 40; tick += 1) {
    await delay(20);
    if (rootEl.textContent.includes("Welcome to the shared WikiWiz organizational vault")) {
      break;
    }
  }

  // Handshake order: `ui/initialize` -> `ui/notifications/initialized` BEFORE any `tools/call`.
  assert.equal(outboundMethods[0], "ui/initialize");
  assert.equal(outboundMethods[1], "ui/notifications/initialized");
  assert.equal(toolCallBeforeInitialized, false, "no tools/call may fire before ui/notifications/initialized");
  assert.equal(htmlEl.findById(WIKIWIZ_MCP_APP_BOOT_ID), null, "boot placeholder removed on mount");
  assert.equal(htmlEl.style.getPropertyValue("--color-background-primary"), "#101216");
  assert.equal(
    rootEl.textContent.includes("Welcome to the shared WikiWiz organizational vault"),
    true,
    `expected Home story to render inside MCP App, got: ${rootEl.textContent.slice(0, 300)}`,
  );

  // Live theme switch from host (`ui/notifications/host-context-changed`).
  deliverToGuest({
    jsonrpc: "2.0",
    method: "ui/notifications/host-context-changed",
    params: {
      theme: "light",
      styles: {
        variables: {
          "--color-background-primary": "#ffffff",
        },
      },
    },
  });
  assert.equal(htmlEl.getAttribute("data-theme"), "light");
  assert.equal(htmlEl.style.getPropertyValue("--color-background-primary"), "#ffffff");

  // Host `ping` and graceful `ui/resource-teardown` (cloned across vm realm boundary).
  deliverToGuest({ jsonrpc: "2.0", id: "ping-1", method: "ping", params: {} });
  assert.deepEqual(JSON.parse(JSON.stringify(hostReplies.get("ping-1"))), {});

  deliverToGuest({ jsonrpc: "2.0", id: "td-1", method: "ui/resource-teardown", params: {} });
  assert.deepEqual(JSON.parse(JSON.stringify(hostReplies.get("td-1"))), {});
  assert.equal(rootEl.childNodes.length, 0, "teardown unmounts WikiWebShell cleanly");
});

test("app.copyText is blocked on wikiwiz_ui_query and validated on wikiwiz_ui_mutate (WOS-212)", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir, uiApps: "always" }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", { protocolVersion: "2025-03-26" });

  // Read-only transport must refuse mutating `app.copyText`.
  const queryDenied = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "copy-q-1", method: "app.copyText", params: { text: "npm install -g wikiwiz" } },
    }),
  ).result as {
    structuredContent: { response: { ok: boolean; error?: { code: string; message: string } } };
  };
  assert.equal(queryDenied.structuredContent.response.ok, false);
  assert.equal(queryDenied.structuredContent.response.error?.code, "BAD_REQUEST");

  // Mutating transport routes to `app.copyText` and enforces validation (empty text -> VALIDATION_ERROR)
  // without touching the real OS clipboard.
  const mutateEmpty = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
      arguments: { id: "copy-m-1", method: "app.copyText", params: { text: "" } },
    }),
  ).result as {
    structuredContent: { response: { ok: boolean; error?: { code: string; message: string } } };
  };
  assert.equal(mutateEmpty.structuredContent.response.ok, false);
  assert.equal(mutateEmpty.structuredContent.response.error?.code, "VALIDATION_ERROR");

  // Confirm the compiled MCP App bundle wires `app.copyText` onto hostAdapter.copyText.
  const bundleText = fs.readFileSync(path.join(pkgRoot, "dist/mcp-app.js"), "utf8");
  assert.equal(bundleText.includes("app.copyText"), true, "MCP App bundle must wire app.copyText");
});

test("MCP App wires explicit updateChannel='antigravity' and 120s update.apply timeout (WOS-209)", () => {
  const mainSrc = fs.readFileSync(path.join(pkgRoot, "src/app/main.ts"), "utf8");
  assert.match(mainSrc, /updateChannel:\s*"antigravity"/u);
  assert.match(mainSrc, /UPDATE_APPLY_METHOD/u);
  assert.match(mainSrc, /UPDATE_APPLY_RPC_TIMEOUT_MS/u);
  assert.match(mainSrc, /timeoutMs/u);

  const bundleText = fs.readFileSync(path.join(pkgRoot, "dist/mcp-app.js"), "utf8");
  assert.equal(bundleText.includes('"antigravity"'), true, "bundle must pass updateChannel antigravity");
  assert.equal(bundleText.includes("update.apply"), true, "bundle must special-case update.apply timeout");
  assert.equal(
    bundleText.includes("120_000") || bundleText.includes("120000") || bundleText.includes("12e4"),
    true,
    "bundle must embed 120_000ms timeout",
  );
});

test("MCP App 3-way host detection routes OpenAI, Antigravity, and generic SEP-1865 hosts cleanly", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir, uiApps: "always" }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", { protocolVersion: "2025-11-25" });

  const bundleCode = fs.readFileSync(path.join(pkgRoot, "dist/mcp-app.js"), "utf8");
  const wrappedBundle = bundleCode.replace(
    /bootWikiWizMcpApp\(\);/gu,
    "globalThis.__mountedMcpApp = bootWikiWizMcpApp();",
  );

  interface MountedMcpAppVmHandle {
    rpc: {
      call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
    };
    ready: Promise<void>;
    dispose(): void;
  }

  const runHostCase = async (input: {
    readonly hostInfo: { readonly name: string; readonly version: string };
    readonly hostCapabilities: Record<string, unknown>;
    readonly hostContext?: Record<string, unknown>;
    readonly handoffTarget: "new" | "current";
  }) => {
    const styleProps = new Map<string, string>();
    const rootStyle: Record<string, unknown> = {
      padding: "",
      setProperty(k: string, v: string) {
        styleProps.set(k, v);
      },
      removeProperty(k: string) {
        styleProps.delete(k);
      },
      getPropertyValue(k: string) {
        return styleProps.get(k) ?? "";
      },
    };
    class TinyEl {
      id = "";
      className = "";
      nodeType = 1;
      dataset: Record<string, string> = {};
      style: Record<string, unknown>;
      parentNode: TinyEl | null = null;
      childNodes: TinyEl[] = [];
      ownerDocument: unknown = null;
      textContent = "";
      private readonly attrs = new Map<string, string>();
      constructor(readonly tagName: string, styleObj?: Record<string, unknown>) {
        this.style = styleObj ?? {
          colorScheme: "dark",
          setProperty: (k: string, v: string) => styleProps.set(k, v),
          removeProperty: (k: string) => styleProps.delete(k),
          getPropertyValue: (k: string) => styleProps.get(k) ?? "",
        };
      }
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
      appendChild(child: TinyEl): TinyEl {
        child.parentNode = this;
        child.ownerDocument = this.ownerDocument;
        this.childNodes.push(child);
        return child;
      }
      insertBefore(child: TinyEl, ref: TinyEl | null): TinyEl {
        if (ref === null) return this.appendChild(child);
        child.parentNode = this;
        child.ownerDocument = this.ownerDocument;
        const idx = this.childNodes.indexOf(ref);
        if (idx < 0) this.childNodes.push(child);
        else this.childNodes.splice(idx, 0, child);
        return child;
      }
      removeChild(child: TinyEl): TinyEl {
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
      getBoundingClientRect() {
        return { width: 1200, height: 800 };
      }
      findById(id: string): TinyEl | null {
        if (this.id === id || this.getAttribute("id") === id) return this;
        for (const child of this.childNodes) {
          const hit = child.findById(id);
          if (hit !== null) return hit;
        }
        return null;
      }
    }

    const htmlEl = new TinyEl("html");
    htmlEl.setAttribute("data-ww-color-scheme", "dark");
    const headEl = htmlEl.appendChild(new TinyEl("head"));
    const bodyEl = htmlEl.appendChild(new TinyEl("body"));
    const rootEl = bodyEl.appendChild(new TinyEl("div", rootStyle));
    rootEl.setAttribute("id", WIKIWIZ_MCP_APP_ROOT_ID);

    const listeners = new Set<(ev: { data?: unknown; source?: unknown }) => void>();
    const uiMessages: Array<Record<string, unknown>> = [];

    const parentWindow = {
      postMessage(rawFrame: unknown): void {
        const frame = rawFrame as Record<string, unknown>;
        const respond = (result: unknown): void => {
          queueMicrotask(() => {
            for (const fn of [...listeners]) {
              fn({ source: parentWindow, data: { jsonrpc: "2.0", id: frame["id"], result } });
            }
          });
        };
        if (frame["method"] === "ui/initialize") {
          respond({
            protocolVersion: MCP_APP_PROTOCOL_VERSION,
            hostInfo: input.hostInfo,
            hostCapabilities: input.hostCapabilities,
            hostContext: {
              theme: "dark",
              displayMode: "fullscreen",
              ...(input.hostContext ?? {}),
            },
          });
          return;
        }
        if (frame["method"] === "ui/message") {
          uiMessages.push(JSON.parse(JSON.stringify(frame["params"] ?? {})) as Record<string, unknown>);
          respond({});
          return;
        }
        if (frame["method"] === "tools/call") {
          const params = (frame["params"] ?? {}) as Record<string, unknown>;
          const args = (params["arguments"] ?? {}) as Record<string, unknown>;
          if (args["method"] === "ai.handoffAction") {
            respond({
              content: [{ type: "text", text: "ok" }],
              structuredContent: {
                response: {
                  id: args["id"],
                  ok: true,
                  result: {
                    dispatched: false,
                    mode: "clipboard-fallback",
                    copyablePrompt: "Draft starter pack for this project.",
                    message: "Fallback",
                  },
                },
              },
            });
            return;
          }
          void (async () => {
            const dispatched = await client.request("tools/call", params);
            respond(successFrame(dispatched).result);
          })();
        }
      },
    };

    const fakeDoc: Record<string, unknown> = {
      readyState: "complete",
      documentElement: htmlEl,
      head: headEl,
      body: bodyEl,
      createElement: (tag: string) => {
        const el = new TinyEl(tag);
        el.ownerDocument = fakeDoc;
        return el;
      },
      createElementNS: (_ns: string, tag: string) => {
        const el = new TinyEl(tag);
        el.ownerDocument = fakeDoc;
        return el;
      },
      createTextNode: () => {
        const el = new TinyEl("text");
        el.nodeType = 3;
        el.ownerDocument = fakeDoc;
        return el;
      },
      getElementById: (id: string) => htmlEl.findById(id),
      querySelector: () => null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };

    const fakeWindow = {
      innerWidth: 1200,
      innerHeight: 800,
      parent: parentWindow,
      addEventListener: (type: string, fn: (ev: { data?: unknown; source?: unknown }) => void) => {
        if (type === "message") listeners.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: { data?: unknown; source?: unknown }) => void) => {
        if (type === "message") listeners.delete(fn);
      },
      matchMedia: () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    };

    const sandbox: Record<string, unknown> = {
      window: fakeWindow,
      document: fakeDoc,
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
    };
    vm.createContext(sandbox);
    vm.runInContext(wrappedBundle, sandbox, { filename: "mcp-app.3way.test.js" });
    const app = sandbox["__mountedMcpApp"] as MountedMcpAppVmHandle | null | undefined;
    assert.ok(app !== null && app !== undefined, "mounted MCP app handle missing");
    await app.ready;
    const handoff = JSON.parse(
      JSON.stringify(
        await app.rpc.call("ai.handoffAction", {
          action: "onboard-starter-pack",
          prompt: "Draft starter pack for this project.",
          target: input.handoffTarget,
          workspacePath: vault.dir,
        }),
      ),
    ) as { dispatched?: boolean };
    app.dispose();
    return { handoff, uiMessages, rootPadding: String(rootStyle["padding"] ?? "") };
  };

  // 1. OpenAI / ChatGPT Codex host -> openai/message + safeAreaInsets
  const openAi = await runHostCase({
    hostInfo: { name: "ChatGPT", version: "26.1215.22330" },
    hostCapabilities: { message: {}, experimental: { "openai/message": {} } },
    hostContext: { safeAreaInsets: { top: 8, right: 4, bottom: 12, left: 4 } },
    handoffTarget: "current",
  });
  assert.equal(openAi.handoff.dispatched, true);
  assert.equal(openAi.rootPadding, "8px 4px 12px 4px");
  assert.deepEqual(openAi.uiMessages[0]?.["_meta"], {
    [OPENAI_MESSAGE_META_KEY]: { target: "active", send: true },
  });

  // 2. Antigravity host -> com.google.antigravity/message
  const antigravity = await runHostCase({
    hostInfo: { name: "antigravity", version: "2.39.0" },
    hostCapabilities: { message: {} },
    handoffTarget: "new",
  });
  assert.equal(antigravity.handoff.dispatched, true);
  assert.deepEqual(antigravity.uiMessages[0]?.["_meta"], {
    [ANTIGRAVITY_MESSAGE_META_KEY]: { target: "new" },
  });

  // 3. Generic / Claude Desktop host -> standard SEP-1865 ui/message with NO proprietary _meta
  const claude = await runHostCase({
    hostInfo: { name: "claude-ai", version: "1.0.0" },
    hostCapabilities: { message: {} },
    handoffTarget: "new",
  });
  assert.equal(claude.handoff.dispatched, true);
  assert.equal(claude.uiMessages[0]?.["_meta"], undefined);
});

test("Claude Desktop MCP prompts, proactive Inbox surfacing, and safe inline auto-expand", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });

  // 1. Claude Desktop Chat (`claude-ai`) & Code tab (`local-agent-mode-wikiwiz`) with SEP-1865 UI
  //    expose plain-English launcher prompts first and get proactive Inbox surfacing on staged drafts.
  for (const clientName of ["claude-ai", "local-agent-mode-wikiwiz"] as const) {
    const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
    t.after(async () => {
      await server.close();
    });
    const client = connectClient(server);
    t.after(async () => {
      await client.close();
    });

    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      clientInfo: { name: clientName, version: "0.1.0" },
      capabilities: {
        extensions: {
          [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE] },
        },
      },
    });

    const prompts = successFrame(await client.request("prompts/list")).result as {
      prompts: Array<{ name: string; title?: string; description?: string }>;
    };
    assert.deepEqual(
      prompts.prompts.map((prompt) => prompt.name),
      ["open-wikiwiz", "review-inbox", "wikiwiz-tripwire", "wikiwiz-protocol"],
    );
    assert.equal(prompts.prompts[0]?.title, "Open WikiWiz");
    assert.equal(prompts.prompts[1]?.title, "Review WikiWiz Inbox");

    const openPrompt = successFrame(
      await client.request("prompts/get", { name: "open-wikiwiz" }),
    ).result as { messages: Array<{ role: string; content: { text: string } }> };
    assert.equal(openPrompt.messages[0]?.role, "user");
    assert.match(openPrompt.messages[0]?.content.text ?? "", /wikiwiz_open/u);
    assert.match(openPrompt.messages[0]?.content.text ?? "", /"home"/u);

    const inboxPrompt = successFrame(
      await client.request("prompts/get", { name: "review-inbox" }),
    ).result as { messages: Array<{ role: string; content: { text: string } }> };
    assert.equal(inboxPrompt.messages[0]?.role, "user");
    assert.match(inboxPrompt.messages[0]?.content.text ?? "", /wikiwiz_open/u);
    assert.match(inboxPrompt.messages[0]?.content.text ?? "", /"inbox"/u);

    // Staging a decision proposal -> proactive Inbox hint appended.
    const stagedProposal = successFrame(
      await client.request("tools/call", {
        name: "proposals_submit",
        arguments: {
          operation: "create-node",
          target_node_id: `d-claude-${clientName}`,
          candidate_node_type: "decision",
          candidate_epistemic_status: "ratified-decision",
          target_relative_path: `wiki/decisions/d-claude-${clientName}.md`,
          proposed_markdown: [
            "---",
            `id: d-claude-${clientName}`,
            "type: decision",
            "status: ratified-decision",
            "owners: [john]",
            "scopes:",
            "  - domain:wizos",
            "---",
            "",
            `# Claude Decision (${clientName})`,
            "",
            "Staged to verify proactive Inbox surfacing.",
            "",
          ].join("\n"),
          rationale: "Verify Claude Desktop proactive Inbox surfacing.",
        },
      }),
    ).result as { content: Array<{ text: string }>; isError?: boolean };
    assert.notEqual(stagedProposal.isError, true);
    assert.match(
      stagedProposal.content[0]?.text ?? "",
      /wikiwiz_open.*target.*inbox/u,
      `${clientName} must surface proactive Inbox hint after proposals_submit`,
    );

    // Escalated capture (`landmine-trap`) -> proactive Inbox hint appended.
    const escalatedCapture = successFrame(
      await client.request("tools/call", {
        name: "wikiwiz_capture",
        arguments: {
          title: `Runtime trap (${clientName})`,
          summary: "Stdout must remain strictly JSON-RPC frames.",
          kind: "landmine-trap",
          scopes: ["domain:wizos"],
        },
      }),
    ).result as { content: Array<{ text: string }>; isError?: boolean };
    assert.notEqual(escalatedCapture.isError, true);
    assert.match(
      escalatedCapture.content[0]?.text ?? "",
      /wikiwiz_open.*target.*inbox/u,
      `${clientName} must surface proactive Inbox hint after escalated wikiwiz_capture`,
    );

    // Quiet working-note capture (not pending in Inbox) -> NO proactive Inbox hint.
    const quietNote = successFrame(
      await client.request("tools/call", {
        name: "wikiwiz_capture",
        arguments: {
          title: `Exploratory scratch note (${clientName})`,
          summary: "Working note that stays in wiki/notes without Inbox escalation.",
          kind: "working-note",
          scopes: ["domain:wizos"],
        },
      }),
    ).result as { content: Array<{ text: string }>; isError?: boolean };
    assert.notEqual(quietNote.isError, true);
    assert.doesNotMatch(
      quietNote.content[0]?.text ?? "",
      /Next: Call `wikiwiz_open`/u,
      `${clientName} must not nag to open Inbox for an exploratory working note`,
    );
  }

  // 2. Sidebar-pinned hosts (Antigravity) stay uncluttered — zero proactive Inbox hint on staging.
  const agyServer = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await agyServer.close();
  });
  const agyClient = connectClient(agyServer);
  t.after(async () => {
    await agyClient.close();
  });
  await agyClient.request("initialize", {
    protocolVersion: "2025-11-25",
    clientInfo: { name: "antigravity", version: "2.39.0" },
    capabilities: {
      extensions: {
        [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE] },
      },
    },
  });
  const agyStaged = successFrame(
    await agyClient.request("tools/call", {
      name: "proposals_submit",
      arguments: {
        operation: "create-node",
        target_node_id: "d-agy-quiet",
        candidate_node_type: "decision",
        candidate_epistemic_status: "ratified-decision",
        target_relative_path: "wiki/decisions/d-agy-quiet.md",
        proposed_markdown: [
          "---",
          "id: d-agy-quiet",
          "type: decision",
          "status: ratified-decision",
          "owners: [john]",
          "scopes:",
          "  - domain:wizos",
          "---",
          "",
          "# Antigravity quiet staging",
          "",
          "No proactive inline prompt needed when sidebar is pinned.",
          "",
        ].join("\n"),
        rationale: "Ensure sidebar hosts remain uncluttered.",
      },
    }),
  ).result as { content: Array<{ text: string }>; isError?: boolean };
  assert.notEqual(agyStaged.isError, true);
  assert.doesNotMatch(agyStaged.content[0]?.text ?? "", /Next: Call `wikiwiz_open`/u);

  // 3. Vault-less global server appends Claude Desktop UI guidance only for Claude Desktop + UI Apps.
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "ww-claude-global-"));
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));
  const globalServer = createWikiWizMcpServer({ workspacePath: emptyDir }, { env: {} });
  t.after(async () => {
    await globalServer.close();
  });
  const globalClient = connectClient(globalServer);
  t.after(async () => {
    await globalClient.close();
  });
  const claudeGlobalInit = successFrame(
    await globalClient.request("initialize", {
      protocolVersion: "2025-11-25",
      clientInfo: { name: "claude-ai", version: "0.1.0" },
      capabilities: {
        extensions: {
          [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE] },
        },
      },
    }),
  ).result as { instructions?: string };
  assert.ok(claudeGlobalInit.instructions?.includes(GLOBAL_MCP_INSTRUCTIONS));
  assert.match(claudeGlobalInit.instructions ?? "", /Claude Desktop UI:.*wikiwiz_open/u);
  assert.match(claudeGlobalInit.instructions ?? "", /walkthrough\/tour/u);
  assert.match(claudeGlobalInit.instructions ?? "", /··· → Pin/u);
  assert.match(claudeGlobalInit.instructions ?? "", /proactively during normal work/u);

  // `wikiwiz_open` description and Claude Desktop tool result provide calm, factual product
  // context (zero imperative output scripting that triggers Claude's prompt-injection refusal),
  // explaining why pinning a chat helps and how proactive tool calls fit into normal work.
  const globalTools = successFrame(await globalClient.request("tools/list")).result as {
    tools: Array<{ name: string; description?: string }>;
  };
  const openDescriptor = globalTools.tools.find((tool) => tool.name === WIKIWIZ_MCP_OPEN_TOOL_NAME);
  assert.match(openDescriptor?.description ?? "", /no `workspace_path`/u);
  assert.match(openDescriptor?.description ?? "", /walkthrough\/tour/u);

  const claudeOpened = successFrame(
    await globalClient.request("tools/call", { name: WIKIWIZ_MCP_OPEN_TOOL_NAME, arguments: {} }),
  ).result as { content: Array<{ text: string }> };
  assert.match(claudeOpened.content[0]?.text ?? "", /Claude Desktop context:/u);
  assert.match(claudeOpened.content[0]?.text ?? "", /··· → Pin/u);
  assert.match(claudeOpened.content[0]?.text ?? "", /proactively during normal work/u);
  assert.match(claudeOpened.content[0]?.text ?? "", /\+ → Plugins → Open WikiWiz/u);
  assert.doesNotMatch(claudeOpened.content[0]?.text ?? "", /orientation rules|do NOT|VERY TOP/u);

  const agyOpened = successFrame(
    await agyClient.request("tools/call", { name: WIKIWIZ_MCP_OPEN_TOOL_NAME, arguments: {} }),
  ).result as { content: Array<{ text: string }> };
  assert.doesNotMatch(agyOpened.content[0]?.text ?? "", /Claude Desktop context/u);

  // Missing-workspace search on a UI-Apps global host keeps isError: true (D012) while steering to
  // `wikiwiz_open({})` instead of demanding a raw folder path from the user.
  const missingWorkspaceSearch = successFrame(
    await globalClient.request("tools/call", {
      name: "wikiwiz_search",
      arguments: { query: "architecture" },
    }),
  ).result as { content: Array<{ text: string }>; isError?: boolean };
  assert.equal(missingWorkspaceSearch.isError, true);
  assert.match(missingWorkspaceSearch.content[0]?.text ?? "", /Call `wikiwiz_open` with `\{\}`/u);

  // 4. Guest auto-expand sends `ui/request-display-mode` only for inline generic/Claude hosts,
  //    after `ui/notifications/initialized`, and ignores host rejection cleanly.
  const expandServer = createWikiWizMcpServer({ workspacePath: vault.dir, uiApps: "always" }, { env: {} });
  t.after(async () => {
    await expandServer.close();
  });
  const expandClient = connectClient(expandServer);
  t.after(async () => {
    await expandClient.close();
  });
  await expandClient.request("initialize", { protocolVersion: "2025-11-25" });

  const bundleCode = fs.readFileSync(path.join(pkgRoot, "dist/mcp-app.js"), "utf8");
  const wrappedBundle = bundleCode.replace(
    /bootWikiWizMcpApp\(\);/gu,
    "globalThis.__mountedMcpApp = bootWikiWizMcpApp();",
  );
  const runDisplayModeCase = async (input: {
    readonly hostName: string;
    readonly displayMode?: "inline" | "fullscreen";
    readonly availableDisplayModes?: readonly string[];
    readonly containerDimensions?: { readonly height?: number; readonly maxHeight?: number };
    readonly rejectExpand?: boolean;
    readonly afterReady?: (deliver: (msg: Record<string, unknown>) => void) => Promise<void> | void;
  }) => {
    const methods: string[] = [];
    const expandParams: unknown[] = [];
    const sizeChangedParams: unknown[] = [];
    const listeners = new Set<(ev: { data?: unknown; source?: unknown }) => void>();
    class MiniEl {
      id = "";
      nodeType = 1;
      dataset: Record<string, string> = {};
      style = {
        colorScheme: "dark",
        padding: "",
        height: "",
        setProperty() {},
        removeProperty() {},
        getPropertyValue: () => "",
      };
      parentNode: MiniEl | null = null;
      childNodes: MiniEl[] = [];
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
      appendChild(c: MiniEl): MiniEl {
        c.parentNode = this;
        c.ownerDocument = this.ownerDocument;
        this.childNodes.push(c);
        return c;
      }
      insertBefore(c: MiniEl, ref: MiniEl | null): MiniEl {
        if (ref === null) return this.appendChild(c);
        c.parentNode = this;
        c.ownerDocument = this.ownerDocument;
        const idx = this.childNodes.indexOf(ref);
        if (idx < 0) this.childNodes.push(c);
        else this.childNodes.splice(idx, 0, c);
        return c;
      }
      removeChild(c: MiniEl): MiniEl {
        const idx = this.childNodes.indexOf(c);
        if (idx >= 0) this.childNodes.splice(idx, 1);
        c.parentNode = null;
        return c;
      }
      remove(): void {
        this.parentNode?.removeChild(this);
      }
      addEventListener(): void {}
      removeEventListener(): void {}
      getBoundingClientRect() {
        return { width: 720, height: 150 };
      }
      findById(id: string): MiniEl | null {
        if (this.id === id || this.getAttribute("id") === id) return this;
        for (const child of this.childNodes) {
          const hit = child.findById(id);
          if (hit !== null) return hit;
        }
        return null;
      }
    }
    const htmlEl = new MiniEl("html");
    const headEl = htmlEl.appendChild(new MiniEl("head"));
    const bodyEl = htmlEl.appendChild(new MiniEl("body"));
    const rootEl = bodyEl.appendChild(new MiniEl("div"));
    rootEl.setAttribute("id", WIKIWIZ_MCP_APP_ROOT_ID);

    const parentWindow = {
      postMessage(rawFrame: unknown): void {
        const frame = rawFrame as Record<string, unknown>;
        const method = typeof frame["method"] === "string" ? frame["method"] : "";
        if (method) methods.push(method);
        const sendBack = (payload: Record<string, unknown>): void => {
          queueMicrotask(() => {
            for (const fn of [...listeners]) {
              fn({ source: parentWindow, data: { jsonrpc: "2.0", id: frame["id"], ...payload } });
            }
          });
        };
        if (method === "ui/initialize") {
          sendBack({
            result: {
              protocolVersion: MCP_APP_PROTOCOL_VERSION,
              hostInfo: { name: input.hostName, version: "1.0.0" },
              hostCapabilities: { serverTools: {} },
              hostContext: {
                theme: "dark",
                ...(input.displayMode !== undefined ? { displayMode: input.displayMode } : {}),
                ...(input.availableDisplayModes !== undefined
                  ? { availableDisplayModes: input.availableDisplayModes }
                  : {}),
                ...(input.containerDimensions !== undefined
                  ? { containerDimensions: input.containerDimensions }
                  : {}),
              },
            },
          });
          return;
        }
        if (method === "ui/notifications/size-changed") {
          sizeChangedParams.push(JSON.parse(JSON.stringify(frame["params"] ?? {})));
          return;
        }
        if (method === "ui/request-display-mode") {
          expandParams.push(frame["params"]);
          if (input.rejectExpand) {
            sendBack({ error: { code: -32603, message: "User gesture required" } });
          } else {
            sendBack({ result: { mode: "fullscreen" } });
          }
          return;
        }
        if (method === "tools/call") {
          const params = (frame["params"] ?? {}) as Record<string, unknown>;
          void (async () => {
            try {
              const dispatched = await expandClient.request("tools/call", params);
              sendBack({ result: successFrame(dispatched).result });
            } catch {
              // Ignore teardown races once the host case disposes.
            }
          })();
        }
      },
    };
    const fakeDoc: Record<string, unknown> = {
      readyState: "complete",
      documentElement: htmlEl,
      head: headEl,
      body: bodyEl,
      createElement: (tag: string) => {
        const el = new MiniEl(tag);
        el.ownerDocument = fakeDoc;
        return el;
      },
      createElementNS: (_ns: string, tag: string) => {
        const el = new MiniEl(tag);
        el.ownerDocument = fakeDoc;
        return el;
      },
      createTextNode: () => {
        const el = new MiniEl("text");
        el.nodeType = 3;
        el.ownerDocument = fakeDoc;
        return el;
      },
      getElementById: (id: string) => htmlEl.findById(id),
      querySelector: () => null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const fakeWindow = {
      innerWidth: 720,
      innerHeight: 600,
      parent: parentWindow,
      addEventListener: (type: string, fn: (ev: { data?: unknown; source?: unknown }) => void) => {
        if (type === "message") listeners.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: { data?: unknown; source?: unknown }) => void) => {
        if (type === "message") listeners.delete(fn);
      },
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    };
    const sandbox: Record<string, unknown> = {
      window: fakeWindow,
      document: fakeDoc,
      navigator: { language: "en-US" },
      innerWidth: 720,
      innerHeight: 600,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      Promise,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      console,
    };
    vm.createContext(sandbox);
    vm.runInContext(wrappedBundle, sandbox, { filename: "mcp-app.expand.test.js" });
    const app = sandbox["__mountedMcpApp"] as { ready: Promise<void>; dispose(): void };
    await app.ready;
    await delay(20);
    const initialHeights = {
      html: htmlEl.style.height,
      body: bodyEl.style.height,
      root: rootEl.style.height,
    };
    const deliver = (msg: Record<string, unknown>): void => {
      for (const fn of [...listeners]) {
        fn({ source: parentWindow, data: { jsonrpc: "2.0", ...msg } });
      }
    };
    if (input.afterReady !== undefined) {
      await input.afterReady(deliver);
      await delay(10);
    }
    const finalHeights = {
      html: htmlEl.style.height,
      body: bodyEl.style.height,
      root: rootEl.style.height,
    };
    app.dispose();
    return { methods, expandParams, sizeChangedParams, initialHeights, finalHeights };
  };

  const claudeInline = await runDisplayModeCase({
    hostName: "claude-ai",
    displayMode: "inline",
    availableDisplayModes: ["inline", "fullscreen"],
    rejectExpand: true,
    afterReady: (deliver) => {
      // Expanding via host card button clears fixed inline pixel heights back to 100vh.
      deliver({ method: "ui/notifications/host-context-changed", params: { displayMode: "fullscreen" } });
    },
  });
  assert.equal(claudeInline.methods[0], "ui/initialize");
  assert.equal(claudeInline.methods[1], "ui/notifications/initialized");
  assert.equal(claudeInline.methods.includes("ui/request-display-mode"), true);
  assert.deepEqual(JSON.parse(JSON.stringify(claudeInline.expandParams[0])), { mode: "fullscreen" });
  assert.deepEqual(claudeInline.initialHeights, { html: "580px", body: "580px", root: "580px" });
  assert.deepEqual(claudeInline.sizeChangedParams[0], { height: 580 });
  assert.deepEqual(claudeInline.finalHeights, { html: "", body: "", root: "" });

  // Respect host `containerDimensions.maxHeight` ceiling and restore inline height on collapse.
  const claudeCapped = await runDisplayModeCase({
    hostName: "claude-desktop",
    containerDimensions: { maxHeight: 460 },
    afterReady: (deliver) => {
      deliver({ method: "ui/notifications/host-context-changed", params: { displayMode: "fullscreen" } });
      deliver({ method: "ui/notifications/host-context-changed", params: { displayMode: "inline" } });
    },
  });
  assert.deepEqual(claudeCapped.initialHeights, { html: "460px", body: "460px", root: "460px" });
  assert.deepEqual(claudeCapped.sizeChangedParams[0], { height: 460 });
  assert.deepEqual(claudeCapped.finalHeights, { html: "460px", body: "460px", root: "460px" });

  // Antigravity sidebar keeps full-height 100vh untouched (no fixed inline pixel override).
  const agyInline = await runDisplayModeCase({
    hostName: "antigravity",
    displayMode: "inline",
    availableDisplayModes: ["inline", "fullscreen"],
  });
  assert.equal(agyInline.methods.includes("ui/request-display-mode"), false);
  assert.deepEqual(agyInline.initialHeights, { html: "", body: "", root: "" });

  const chatgptInline = await runDisplayModeCase({
    hostName: "ChatGPT",
    displayMode: "inline",
    availableDisplayModes: ["inline", "fullscreen"],
  });
  assert.equal(chatgptInline.methods.includes("ui/request-display-mode"), false);
  assert.deepEqual(chatgptInline.initialHeights, { html: "580px", body: "580px", root: "580px" });
});
