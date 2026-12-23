/**
 * End-to-end `SEP-1865` MCP Apps UI surface, Antigravity 2.0 entrypoints, app-only RPC bridges,
 * and live sandboxed guest execution (`D013`, `WOS-96`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

import {
  ANTIGRAVITY_UI_META_KEY,
  MCP_APP_EXTENSION_ID,
  MCP_APP_PROTOCOL_VERSION,
  MCP_APP_RESOURCE_MIME_TYPE,
  MCP_APP_WORKSPACE_RESOURCE_URI,
  WIKIWIZ_MCP_APP_BOOT_ID,
  WIKIWIZ_MCP_APP_ROOT_ID,
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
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
      _meta?: Record<string, unknown>;
    }>;
  };
  const names = uiTools.tools.map((tool) => tool.name);
  assert.equal(names.includes(WIKIWIZ_MCP_OPEN_TOOL_NAME), true);
  assert.equal(names.includes(WIKIWIZ_MCP_UI_QUERY_TOOL_NAME), true);
  assert.equal(names.includes(WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME), true);

  const openTool = uiTools.tools.find((tool) => tool.name === WIKIWIZ_MCP_OPEN_TOOL_NAME);
  assert.ok(openTool);
  assert.equal(openTool.title, "WikiWiz");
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
  assert.deepEqual(appResource?._meta, { ui: { prefersBorder: false } });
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

  // 1. Entrypoint launch invokes `wikiwiz_open` with `{}`.
  const opened = successFrame(
    await client.request("tools/call", { name: WIKIWIZ_MCP_OPEN_TOOL_NAME, arguments: {} }),
  ).result as {
    content: Array<{ text: string }>;
    structuredContent?: { target?: { kind?: string }; canvasMode?: string; workspacePath?: string };
  };
  assert.equal(opened.structuredContent?.target?.kind, "primer");
  assert.equal(opened.structuredContent?.canvasMode, "read");
  assert.equal(opened.structuredContent?.workspacePath, fs.realpathSync(vault.dir));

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
