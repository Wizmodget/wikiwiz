/**
 * Sprint 16 Wave 2b MCP Wiring E2E Tests (`WOS-156`, `D017`, `D018`, `D019`, `D022`, `D023`):
 * - `initialize` `serverInfo.title`, `clientInfo` -> dynamic `harness` & `hostLabel`
 * - `wikiwiz_capture` through real MCP server -> writes `recent_changes` row & `"antigravity"` harness
 * - `managed-separate` vault searchable via `wikiwiz_search` MCP tool
 * - `workspace.discoverOpenFolders` returns recently observed `workspace_path` roots & `isLocalDesktopPickerSupported()`
 * - `workspace.pickFolder` honors injected `pickFolder` (no real OS dialog) & `CI=1` fallback
 * - `app/main.ts` `ui/message` sends `_meta["com.google.antigravity/message"].target === "new"` and
 *   global-view `hostCapabilities` without `message` yields `supportsCodingAgentHandoff: false`
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { openRecentChangesStore } from "@wikiwiz/core";
import { isLocalDesktopPickerSupported } from "@wikiwiz/runtime";
import {
  ANTIGRAVITY_MESSAGE_META_KEY,
  MCP_APP_EXTENSION_ID,
  MCP_APP_PROTOCOL_VERSION,
  MCP_APP_RESOURCE_MIME_TYPE,
  WIKIWIZ_MCP_APP_BOOT_ID,
  WIKIWIZ_MCP_APP_ROOT_ID,
  WIKIWIZ_MCP_SERVER_TITLE,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  createWikiWizMcpServer,
} from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { commitRepo, initRepo, makeTempRoot, manifestYaml, nodeMarkdown, seedVault, writeRepoFile } from "./support/vault-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

function successResult<T = Record<string, unknown>>(frame: unknown): T {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected success frame, got ${JSON.stringify(frame)}`,
  );
  return (frame as { readonly result: T }).result;
}

test("WOS-156 E2E: Antigravity clientInfo sets serverInfo.title, harness, hostLabel, and writes recent_changes receipt", async (t) => {
  const vault = seedVault(t, {
    nodes: [{ id: "home", title: "Home", type: "playbook", body: "Home body." }],
  });
  const homeDir = makeTempRoot(t, "wos156-home-");
  const server = createWikiWizMcpServer(
    {
      workspacePath: vault.dir,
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

  const initResult = successResult<{
    serverInfo: { name: string; title?: string; version: string };
  }>(
    await client.request("initialize", {
      protocolVersion: "2025-03-26",
      clientInfo: { name: "Antigravity", version: "2.0.0" },
      capabilities: {
        extensions: {
          [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE] },
        },
      },
    }),
  );
  assert.equal(initResult.serverInfo.title, WIKIWIZ_MCP_SERVER_TITLE);
  assert.equal(initResult.serverInfo.title, "WikiWiz by Wizmodget");

  // Verify hostLabel via `ai.getGlobalSettings`
  const globalSettingsRes = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          capabilities: { hostLabel?: string; hostId?: string };
        };
      };
    };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "gs-1",
        method: "ai.getGlobalSettings",
        params: { workspacePath: vault.dir },
      },
    }),
  );
  assert.equal(globalSettingsRes.structuredContent.response.ok, true);
  assert.equal(globalSettingsRes.structuredContent.response.result.capabilities.hostLabel, "Antigravity");

  // Submit an exploratory note via `proposals_submit` (auto-saved Tier 2) and assert `recent_changes` row + `antigravity` harness
  const captureRes = successResult<{
    isError?: boolean;
    content?: Array<{ text?: string }>;
  }>(
    await client.request("tools/call", {
      name: "proposals_submit",
      arguments: {
        workspace_path: vault.dir,
        operation: "create-node",
        target_node_id: "note-sprint16-receipt",
        candidate_node_type: "note",
        candidate_epistemic_status: "exploratory",
        target_relative_path: "wiki/notes/note-sprint16-receipt.md",
        proposed_markdown: nodeMarkdown({
          id: "note-sprint16-receipt",
          title: "Sprint 16 receipt verification",
          type: "note",
          status: "exploratory",
          body: "Verify recent_changes row and antigravity harness wiring.",
        }),
        rationale: "Verify recent_changes row and antigravity harness wiring.",
        scopes: ["domain:general"],
      },
    }),
  );
  assert.notEqual(captureRes.isError, true, JSON.stringify(captureRes));

  // Verify `recent_changes` row exists in `.wikiwiz/staging.sqlite` and `changes.listRecent`
  const recentRes = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          items?: Array<{
            changeId: string;
            nodeTitle?: string;
            summary?: string;
          }>;
        };
      };
    };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "rc-1",
        method: "changes.listRecent",
        params: { workspacePath: vault.dir },
      },
    }),
  );
  assert.equal(recentRes.structuredContent.response.ok, true);
  const stagingDbPath = path.join(vault.dir, ".wikiwiz", "staging.sqlite");
  assert.ok(fs.existsSync(stagingDbPath), "expected .wikiwiz/staging.sqlite to exist");
  const store = openRecentChangesStore(stagingDbPath);
  t.after(() => {
    store.close();
  });
  const storedRows = store.listChanges({ limit: 10 });
  const storedRow = storedRows.find((r) => r.nodeId === "note-sprint16-receipt");
  assert.ok(storedRow !== undefined, "expected recent_changes row in SQLite");

  // Verify `harness` is "antigravity" (not "generic"): `approvals.getSettings` reports
  // `transcriptVerificationSupported: true` for antigravity (vs false for generic).
  const approvalsRes = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: { transcriptVerificationSupported: boolean };
      };
    };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "app-1",
        method: "approvals.getSettings",
        params: { workspacePath: vault.dir },
      },
    }),
  );
  assert.equal(approvalsRes.structuredContent.response.ok, true);
  assert.equal(approvalsRes.structuredContent.response.result.transcriptVerificationSupported, true);
});

test("WOS-156 E2E: managed-separate vault is searchable via wikiwiz_search MCP tool", async (t) => {
  const root = makeTempRoot(t, "wos156-managed-sep-");
  const projectDir = path.join(root, "project-repo");
  const managedVaultDir = path.join(root, "managed-vault");
  const homeDir = path.join(root, "wikiwiz-home");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(managedVaultDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  // Seed managed-separate vault repository
  initRepo(managedVaultDir);
  writeRepoFile(
    managedVaultDir,
    ".wikiwiz/config.yaml",
    manifestYaml({ workspaceId: "managed-sep-test", name: "Managed Separate Vault" }),
  );
  writeRepoFile(
    managedVaultDir,
    "wiki/home.md",
    nodeMarkdown({
      id: "home",
      title: "Managed Separate Home",
      type: "playbook",
      status: "active-truth",
      body: "Unique token: xylophone-managed-separate-42.",
    }),
  );
  commitRepo(managedVaultDir, "seed managed-separate vault");

  // Bind projectDir -> managedVaultDir via `.wikiwiz/location.json` and `registry.json`
  fs.mkdirSync(path.join(projectDir, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, ".wikiwiz", "location.json"),
    JSON.stringify({ mode: "managed-separate", managedVaultPath: managedVaultDir }, null, 2),
    "utf8",
  );
  const registryPath = path.join(homeDir, "registry.json");
  fs.writeFileSync(
    registryPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        workspaces: [
          {
            workspaceId: "managed-sep-test",
            name: "Managed Separate Vault",
            workspacePath: projectDir,
            role: "product-workspace",
            storageMode: "managed-separate",
            managedVaultPath: managedVaultDir,
            updatedAt: "2026-12-17T00:00:00.000Z",
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );

  const server = createWikiWizMcpServer(
    {
      workspaceRegistryPath: registryPath,
      uiApps: "never",
    },
    { env: { WIKIWIZ_HOME: homeDir }, cwd: root },
  );
  t.after(async () => {
    await server.close();
  });

  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", {
    protocolVersion: "2025-03-26",
    clientInfo: { name: "Claude Code", version: "1.0.0" },
  });

  const searchRes = successResult<{
    isError?: boolean;
    content?: Array<{ text?: string }>;
  }>(
    await client.request("tools/call", {
      name: "wikiwiz_search",
      arguments: {
        workspace_path: managedVaultDir,
        query: "xylophone-managed-separate-42",
      },
    }),
  );
  assert.notEqual(searchRes.isError, true, JSON.stringify(searchRes));
  const searchText = searchRes.content?.map((c) => c.text ?? "").join("\n") ?? "";
  assert.ok(
    searchText.includes("`home`") && searchText.includes("Managed Separate Home"),
    `expected managed-separate vault hit for "home", got ${searchText}`,
  );
});

test("WOS-156 E2E: discoverOpenFolders merges recent workspace_path roots, reflects isLocalDesktopPickerSupported, and pickFolder uses injected picker", async (t) => {
  const vault = seedVault(t, {
    nodes: [{ id: "home", title: "Home", type: "playbook", body: "Home body." }],
  });
  const recentFolder = fs.mkdtempSync(path.join(os.tmpdir(), "wos156-recent-folder-"));
  fs.writeFileSync(path.join(recentFolder, "package.json"), '{"name":"recent-app"}\n', "utf8");
  t.after(() => {
    fs.rmSync(recentFolder, { recursive: true, force: true });
  });

  // Case 1: Desktop picker supported (with injected pickFolder — never spawns real osascript)
  const desktopEnv = { DISPLAY: ":0" };
  let pickerCalls = 0;
  const server = createWikiWizMcpServer(
    {
      workspacePath: vault.dir,
      uiApps: "always",
      pickFolder: async () => {
        pickerCalls += 1;
        return recentFolder;
      },
    },
    { env: desktopEnv },
  );
  t.after(async () => {
    await server.close();
  });

  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", {
    protocolVersion: "2025-03-26",
    clientInfo: { name: "Antigravity", version: "2.0.0" },
  });

  // Observe `workspace_path` via a tools/call so it enters recent roots
  await client.request("tools/call", {
    name: "wikiwiz_search",
    arguments: { workspace_path: recentFolder, query: "anything" },
  });

  const discoverRes = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          folders: Array<{ folderPath: string; source: string }>;
          supportsNativePicker: boolean;
        };
      };
    };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "disc-recent", method: "workspace.discoverOpenFolders", params: {} },
    }),
  );
  assert.equal(discoverRes.structuredContent.response.ok, true);
  assert.equal(discoverRes.structuredContent.response.result.supportsNativePicker, true);
  const recentHit = discoverRes.structuredContent.response.result.folders.find(
    (f) => f.folderPath === fs.realpathSync(recentFolder),
  );
  assert.ok(recentHit, "expected recent workspace_path in discoverOpenFolders");
  assert.equal(recentHit.source, "recent");

  const pickRes = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: { folderPath: string | null; cancelled: boolean; supportsNativePicker: boolean };
      };
    };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "pick-1", method: "workspace.pickFolder", params: {} },
    }),
  );
  assert.equal(pickRes.structuredContent.response.ok, true);
  assert.equal(pickerCalls, 1);
  assert.equal(pickRes.structuredContent.response.result.folderPath, fs.realpathSync(recentFolder));
  assert.equal(pickRes.structuredContent.response.result.supportsNativePicker, true);

  // Case 2: CI=1 environment forces isLocalDesktopPickerSupported() -> false and pickFolder -> null
  const ciServer = createWikiWizMcpServer(
    {
      workspacePath: vault.dir,
      uiApps: "always",
    },
    { env: { CI: "1" } },
  );
  t.after(async () => {
    await ciServer.close();
  });
  const ciClient = connectClient(ciServer);
  t.after(async () => {
    await ciClient.close();
  });
  await ciClient.request("initialize", { protocolVersion: "2025-03-26" });

  const ciDiscover = successResult<{
    structuredContent: {
      response: { ok: boolean; result: { supportsNativePicker: boolean } };
    };
  }>(
    await ciClient.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "disc-ci", method: "workspace.discoverOpenFolders", params: {} },
    }),
  );
  assert.equal(ciDiscover.structuredContent.response.result.supportsNativePicker, isLocalDesktopPickerSupported({ CI: "1" }));
  assert.equal(ciDiscover.structuredContent.response.result.supportsNativePicker, false);

  const ciPick = successResult<{
    structuredContent: {
      response: { ok: boolean; result: { folderPath: string | null; supportsNativePicker: boolean } };
    };
  }>(
    await ciClient.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "pick-ci", method: "workspace.pickFolder", params: {} },
    }),
  );
  assert.equal(ciPick.structuredContent.response.result.folderPath, null);
});

test("WOS-156/WOS-182 E2E: global-view hostCapabilities without message preserves coding-agent-handoff (clipboard-prompt) and never emits ui/message", async (t) => {
  const vault = seedVault(t, {
    nodes: [{ id: "home", title: "Home", type: "playbook", body: "Home body." }],
  });
  const server = createWikiWizMcpServer(
    { workspacePath: vault.dir, uiApps: "always" },
    { env: { CI: "1" } },
  );
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", {
    protocolVersion: "2025-03-26",
    clientInfo: { name: "Antigravity", version: "2.0.0" },
  });

  class MiniElement {
    id = "";
    className = "";
    nodeType = 1;
    dataset: Record<string, string> = {};
    style = { colorScheme: "dark", setProperty() {}, removeProperty() {}, getPropertyValue: () => "" };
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
      return { width: 420, height: 700 };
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

  const bundleCode = fs.readFileSync(path.join(pkgRoot, "dist/mcp-app.js"), "utf8");
  const wrappedBundle = bundleCode.replace(
    /bootWikiWizMcpApp\(\);/gu,
    "globalThis.__mountedMcpApp = bootWikiWizMcpApp();",
  );
  const listeners = new Set<(ev: { data?: unknown; source?: unknown }) => void>();
  const hostCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const parentWindow = {
    postMessage(rawMessage: unknown): void {
      const frame = rawMessage as Record<string, unknown>;
      const method = frame["method"];
      if (typeof method !== "string") return;
      const params = (frame["params"] ?? {}) as Record<string, unknown>;
      hostCalls.push({ method, params });
      const respond = (result: unknown): void => {
        queueMicrotask(() => {
          for (const listener of [...listeners]) {
            listener({ data: { jsonrpc: "2.0", id: frame["id"], result }, source: parentWindow });
          }
        });
      };
      if (method === "ui/initialize") {
        // Global sidebar view: Antigravity omits `message` and `updateModelContext`
        respond({
          protocolVersion: MCP_APP_PROTOCOL_VERSION,
          hostInfo: { name: "Antigravity", version: "2.0.0" },
          hostCapabilities: { serverTools: {}, openLinks: {} },
          hostContext: { theme: "dark", displayMode: "inline" },
        });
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
  const eventWindow = {
    innerWidth: 420,
    parent: parentWindow,
    addEventListener(type: string, fn: (ev: { data?: unknown; source?: unknown }) => void): void {
      if (type === "message") listeners.add(fn);
    },
    removeEventListener(type: string, fn: (ev: { data?: unknown; source?: unknown }) => void): void {
      if (type === "message") listeners.delete(fn);
    },
  };
  const htmlEl = new MiniElement("html");
  htmlEl.setAttribute("data-ww-color-scheme", "dark");
  const headEl = htmlEl.appendChild(new MiniElement("head"));
  const bodyEl = htmlEl.appendChild(new MiniElement("body"));
  const bootEl = bodyEl.appendChild(new MiniElement("div"));
  bootEl.setAttribute("id", WIKIWIZ_MCP_APP_BOOT_ID);
  const rootEl = bodyEl.appendChild(new MiniElement("div"));
  rootEl.setAttribute("id", WIKIWIZ_MCP_APP_ROOT_ID);
  const fakeDoc: Record<string, unknown> = {
    readyState: "complete",
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    createElement: (tag: string) => {
      const el = new MiniElement(tag);
      el.ownerDocument = fakeDoc;
      return el;
    },
    createElementNS: (_ns: string, tag: string) => {
      const el = new MiniElement(tag);
      el.ownerDocument = fakeDoc;
      return el;
    },
    createTextNode: () => {
      const el = new MiniElement("text");
      el.ownerDocument = fakeDoc;
      return el;
    },
    getElementById: (id: string) => htmlEl.findById(id),
    querySelector: () => null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  htmlEl.ownerDocument = fakeDoc;
  headEl.ownerDocument = fakeDoc;
  bodyEl.ownerDocument = fakeDoc;
  bootEl.ownerDocument = fakeDoc;
  rootEl.ownerDocument = fakeDoc;

  const sandbox = vm.createContext({
    window: eventWindow,
    document: fakeDoc,
    navigator: { language: "en-US" },
    innerWidth: 420,
    innerHeight: 700,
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
  vm.runInContext(wrappedBundle, sandbox, { filename: "dist/mcp-app.js" });
  const mounted = (
    sandbox as {
      __mountedMcpApp?: {
        ready: Promise<void>;
        dispose(): void;
        rpc: {
          getGlobalAiSettings?(params: Record<string, unknown>): Promise<{
            capabilities?: { planeA?: string; hostLabel?: string };
          }>;
          handoffAiAction?(params: Record<string, unknown>): Promise<{
            dispatched?: boolean;
          }>;
        };
      };
    }
  ).__mountedMcpApp;
  assert.ok(mounted);
  t.after(() => mounted.dispose());
  await mounted.ready;

  const globalSettings = await mounted.rpc.getGlobalAiSettings?.({ workspacePath: vault.dir });
  assert.equal(globalSettings?.capabilities?.hostLabel, "Antigravity");
  assert.equal(
    globalSettings?.capabilities?.planeA,
    "coding-agent-handoff",
    "WOS-182: global sidebar without message capability must preserve planeA coding-agent-handoff (clipboard-prompt)",
  );

  const handoff = await mounted.rpc.handoffAiAction?.({
    action: "ask-in-chat",
    workspacePath: vault.dir,
    prompt: "Should not dispatch ui/message in global view",
    target: "new",
  });
  assert.equal(handoff?.dispatched, false);
  assert.equal((handoff as { mode?: string } | undefined)?.mode, "clipboard-fallback");
  assert.equal(
    hostCalls.filter((c) => c.method === "ui/message").length,
    0,
    "must not emit ui/message when hostCapabilities.message is absent",
  );
  assert.equal(ANTIGRAVITY_MESSAGE_META_KEY, "com.google.antigravity/message");
  assert.equal(WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME, "wikiwiz_ui_mutate");
});

test("WOS-162: global MCP server authorizes and searches managed-separate vault by projectRoot workspace_path", async (t) => {
  const { createWikiWizHostService, resolveVaultLocation } = await import("@wikiwiz/runtime");
  const outerCwd = makeTempRoot(t, "wos162-mcp-cwd-");
  const projectDir = path.join(outerCwd, "my-managed-app");
  fs.mkdirSync(projectDir, { recursive: true });
  initRepo(projectDir);
  writeRepoFile(projectDir, "README.md", "# Managed App\n");
  commitRepo(projectDir, "init");

  const homeDir = makeTempRoot(t, "wos162-mcp-home-");
  const registryPath = path.join(homeDir, "registry.json");

  const svc = createWikiWizHostService({
    defaultWorkspacePath: projectDir,
    workspaceRegistryPath: registryPath,
  });
  await svc.service["storage.configure"](
    { workspacePath: projectDir, mode: "managed-separate" },
    {},
  );
  const loc = resolveVaultLocation(projectDir, { registryPath });
  assert.equal(loc.mode, "managed-separate");
  writeRepoFile(
    loc.vaultRoot,
    "wiki/decisions/D042-managed-visibility.md",
    nodeMarkdown({
      id: "D042-managed-visibility",
      title: "Managed visibility check",
      type: "decision",
      status: "ratified-decision",
      body: "Unique token zirconium-omega proves global MCP boundary authorizes managed-separate vaults.",
    }),
  );
  commitRepo(loc.vaultRoot, "seed managed doc");
  svc.close();

  const server = createWikiWizMcpServer(
    { workspaceRegistryPath: registryPath, uiApps: "always" },
    { cwd: outerCwd, env: { ...process.env, WIKIWIZ_HOME: homeDir } },
  );
  t.after(async () => {
    await server.close();
  });

  await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        clientInfo: { name: "Antigravity", version: "2.0.0" },
        capabilities: {},
      },
    }),
  );
  await server.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));

  const searchRes = await server.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "wikiwiz_search",
        arguments: { query: "zirconium-omega", workspace_path: projectDir },
      },
    }),
  );
  const result = successResult<{ content?: Array<{ text?: string }>; isError?: boolean }>(searchRes);
  assert.notEqual(result.isError, true, `unexpected error: ${JSON.stringify(result)}`);
  const text = result.content?.[0]?.text ?? "";
  assert.ok(text.includes("D042-managed-visibility"), `expected D042 hit, got:\n${text}`);
});
