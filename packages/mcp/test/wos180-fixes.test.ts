/**
 * Regression & E2E tests for `WOS-180`:
 * - zero-workspace plugin-dir fallback (`D022`) + MCP `roots/list` precedence
 * - `GLOBAL_MCP_INSTRUCTIONS` pre-proposal `wikiwiz_check` wording
 * - startup white-flash elimination (`html, body` bg, `prefers-color-scheme`, cached HTML, boot timeout)
 * - slim app-only MCP response `content[0].text` without duplicating `structuredContent.response`
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  GLOBAL_MCP_INSTRUCTIONS,
  WIKIWIZ_MCP_APP_BOOT_ID,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  buildMcpAppThemeCss,
  createWikiWizMcpServer,
  isNonProjectDirectory,
  renderMcpAppHtml,
  resolveMcpWorkspace,
} from "../src/index.js";
import type { JsonRpcSuccessResponse } from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("GLOBAL_MCP_INSTRUCTIONS includes pre-proposal wikiwiz_check audit wording", () => {
  assert.match(
    GLOBAL_MCP_INSTRUCTIONS,
    /wikiwiz_check.*before proposing fixes\/plans\/tickets/u,
  );
});

test("isNonProjectDirectory detects plugin dirs, $HOME, and filesystem root without false positives", (t) => {
  const fakeHome = makeTempDir(t, "ww-wos180-home-");
  const fakePluginDir = path.join(fakeHome, ".gemini", "config", "plugins", "wikiwiz");
  fs.mkdirSync(fakePluginDir, { recursive: true });

  const manifestPluginDir = makeTempDir(t, "ww-wos180-manifest-");
  fs.writeFileSync(path.join(manifestPluginDir, "plugin.json"), "{}\n", "utf8");
  fs.writeFileSync(path.join(manifestPluginDir, "mcp_config.json"), "{}\n", "utf8");

  const realProjectDir = makeTempDir(t, "ww-wos180-real-proj-");

  const env = { HOME: fakeHome };
  assert.equal(isNonProjectDirectory(path.parse(fakeHome).root, env), true);
  assert.equal(isNonProjectDirectory(fakeHome, env), true);
  assert.equal(isNonProjectDirectory(fakePluginDir, env), true);
  assert.equal(isNonProjectDirectory(manifestPluginDir, env), true);
  assert.equal(isNonProjectDirectory(realProjectDir, env), false);
});

test("zero-workspace plugin-dir fallback returns explicit noWorkspace state, honors roots/list, and preserves real cwd projects", async (t) => {
  const fakeHome = makeTempDir(t, "ww-wos180-zw-home-");
  const pluginDir = path.join(fakeHome, ".gemini", "config", "plugins", "wikiwiz");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "plugin.json"), '{"name":"wikiwiz"}\n', "utf8");
  fs.writeFileSync(path.join(pluginDir, "mcp_config.json"), "{}\n", "utf8");
  const emptyRegistry = path.join(fakeHome, "registry.json");
  fs.writeFileSync(emptyRegistry, JSON.stringify({ version: 1, workspaces: [] }), "utf8");

  // 1. Plugin dir + empty registry + no roots -> explicit zero-workspace state.
  const pluginResolution = resolveMcpWorkspace({
    cwd: pluginDir,
    workspaceRegistryPath: emptyRegistry,
    env: { HOME: fakeHome },
  });
  assert.equal(pluginResolution.workspacePath, null);

  const server = createWikiWizMcpServer(
    { workspaceRegistryPath: emptyRegistry, uiApps: "always" },
    { cwd: pluginDir, env: { HOME: fakeHome } },
  );
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", { protocolVersion: "2025-03-26" });

  const statusFrame = (await client.request("tools/call", {
    name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
    arguments: { id: "zw-1", method: "workspace.status", params: {} },
  })) as JsonRpcSuccessResponse;
  const statusResult = statusFrame.result as {
    content: Array<{ text: string }>;
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          noWorkspace?: boolean;
          currentWorkspace: unknown;
          availableWorkspaces: unknown[];
          initialized: boolean;
        };
      };
    };
  };
  assert.equal(statusResult.content[0]?.text, "ok");
  assert.equal(statusResult.structuredContent.response.ok, true);
  assert.equal(statusResult.structuredContent.response.result.noWorkspace, true);
  assert.equal(statusResult.structuredContent.response.result.currentWorkspace, null);
  assert.deepEqual(statusResult.structuredContent.response.result.availableWorkspaces, []);
  assert.equal(statusResult.structuredContent.response.result.initialized, false);

  // 2. Plugin dir + empty registry + MCP roots/list -> uses real project root candidate.
  const realProject = makeTempDir(t, "ww-wos180-real-root-");
  const rootServer = createWikiWizMcpServer(
    { workspaceRegistryPath: emptyRegistry, uiApps: "always" },
    {
      cwd: pluginDir,
      env: { HOME: fakeHome },
      requestRoots: async () => [{ uri: pathToFileURL(realProject).href, name: "real-project" }],
    },
  );
  t.after(async () => {
    await rootServer.close();
  });
  const rootClient = connectClient(rootServer);
  t.after(async () => {
    await rootClient.close();
  });
  await rootClient.request("initialize", { protocolVersion: "2025-03-26" });

  const rootStatusFrame = (await rootClient.request("tools/call", {
    name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
    arguments: { id: "zw-2", method: "workspace.status", params: {} },
  })) as JsonRpcSuccessResponse;
  const rootStatus = rootStatusFrame.result as {
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          noWorkspace?: boolean;
          currentWorkspace: { workspacePath: string } | null;
        };
      };
    };
  };
  assert.equal(rootStatus.structuredContent.response.ok, true);
  assert.notEqual(rootStatus.structuredContent.response.result.noWorkspace, true);
  assert.equal(
    fs.realpathSync(rootStatus.structuredContent.response.result.currentWorkspace?.workspacePath ?? ""),
    fs.realpathSync(realProject),
  );

  // 3. Real uninitialized project folder cwd -> continues resolving that project normally.
  const realCwdServer = createWikiWizMcpServer(
    { workspaceRegistryPath: emptyRegistry, uiApps: "always" },
    { cwd: realProject, env: { HOME: fakeHome } },
  );
  t.after(async () => {
    await realCwdServer.close();
  });
  const realCwdClient = connectClient(realCwdServer);
  t.after(async () => {
    await realCwdClient.close();
  });
  await realCwdClient.request("initialize", { protocolVersion: "2025-03-26" });

  const realCwdFrame = (await realCwdClient.request("tools/call", {
    name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
    arguments: { id: "zw-3", method: "workspace.status", params: {} },
  })) as JsonRpcSuccessResponse;
  const realCwdStatus = realCwdFrame.result as {
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          noWorkspace?: boolean;
          currentWorkspace: { workspacePath: string } | null;
        };
      };
    };
  };
  assert.equal(realCwdStatus.structuredContent.response.ok, true);
  assert.notEqual(realCwdStatus.structuredContent.response.result.noWorkspace, true);
  assert.equal(
    fs.realpathSync(realCwdStatus.structuredContent.response.result.currentWorkspace?.workspacePath ?? ""),
    fs.realpathSync(realProject),
  );
});

test("renderMcpAppHtml eliminates white flash (html/body bg, prefers-color-scheme) and caches output", () => {
  const css = buildMcpAppThemeCss("dark");
  assert.match(css, /html,\s*body\s*\{[^}]*background:\s*var\(--dsw-alias-bg-base\);/su);
  assert.match(css, /@media\s*\(prefers-color-scheme:\s*dark\)/u);
  assert.match(css, /@media\s*\(prefers-color-scheme:\s*light\)/u);
  assert.match(
    css,
    new RegExp(
      `#${WIKIWIZ_MCP_APP_BOOT_ID}\\s*\\{[^}]*position:\\s*fixed;[^}]*inset:\\s*0;[^}]*background:\\s*var\\(--dsw-alias-bg-base\\);`,
      "su",
    ),
  );

  const bundle = "/* test bundle */";
  const autoHtml = renderMcpAppHtml({ bundleJs: bundle, locale: "en", title: "WikiWiz" });
  const autoHtmlTag = autoHtml.match(/<html[^>]*>/u)?.[0] ?? "";
  assert.equal(autoHtmlTag.includes("data-theme="), false);
  assert.equal(autoHtmlTag.includes("data-ww-color-scheme="), false);
  assert.match(autoHtml, /<meta name="color-scheme" content="light dark" \/>/u);

  const first = renderMcpAppHtml({ bundleJs: bundle, colorScheme: "dark", locale: "en", title: "WikiWiz" });
  const second = renderMcpAppHtml({ bundleJs: bundle, colorScheme: "dark", locale: "en", title: "WikiWiz" });
  assert.equal(first, second);
  assert.match(first, /<html[^>]*data-theme="dark"[^>]*data-ww-color-scheme="dark"/u);

  const lightHtml = renderMcpAppHtml({ bundleJs: bundle, colorScheme: "light", locale: "en", title: "WikiWiz" });
  assert.match(lightHtml, /<html[^>]*data-theme="light"[^>]*data-ww-color-scheme="light"/u);
  assert.notEqual(autoHtml, first);
  assert.notEqual(first, lightHtml);
});

test("app-only wikiwiz_ui_query does not duplicate large JSON payloads in content[0].text", async (t) => {
  const longBody = "Knowledge paragraph. ".repeat(600);
  const vault = seedVault(t, {
    nodes: [
      { id: "home", title: "Home", type: "playbook", body: longBody, scopes: ["domain:wizos"] },
    ] as never,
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

  const frame = (await client.request("tools/call", {
    name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
    arguments: { id: "slim-1", method: "nodes.get", params: { nodeId: "home" } },
  })) as JsonRpcSuccessResponse;
  const result = frame.result as {
    content: Array<{ type: string; text: string }>;
    structuredContent: {
      response: { ok: boolean; result: { node: { id: string; body: string } } };
    };
  };
  assert.equal(result.content[0]?.type, "text");
  assert.equal(result.content[0]?.text, "ok");
  assert.equal(result.content[0]!.text.length < 32, true);
  assert.equal(result.structuredContent.response.ok, true);
  assert.equal(result.structuredContent.response.result.node.id, "home");
  assert.equal(result.structuredContent.response.result.node.body.includes("Knowledge paragraph."), true);
});

test("dist/mcp-app.js verifies cleanly with removeComments enabled and preserves required symbols", async () => {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const pkgRoot = path.resolve(currentDir, "../../..");
  const bundlerUrl = pathToFileURL(path.join(pkgRoot, "scripts/build-mcp-app.mjs")).href;
  const bundler = (await import(bundlerUrl)) as {
    verifyMcpAppBundle(bundleText: string): void;
    MCP_APP_OUT_PATH: string;
  };
  const bundleText = fs.readFileSync(bundler.MCP_APP_OUT_PATH, "utf8");
  bundler.verifyMcpAppBundle(bundleText);
  assert.equal(bundleText.includes("DEFAULT_MCP_APP_BOOT_REVEAL_TIMEOUT_MS"), true);
});
