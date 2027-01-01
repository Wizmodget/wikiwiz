/**
 * Live-entrypoint MCP protocol version negotiation & wire-contract compliance suite
 * (`WOS-170`, `D013`).
 *
 * Exercises both:
 * 1. The real spawned `node` stdio server (`packages/mcp/src/bin.js`) over actual pipes, and
 * 2. Live `createWikiWizMcpServer` stream sessions,
 * verifying wire compliance across `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, and
 * unknown/future version fallback (`2025-12-11`, `2026-07-28`) with zero stubbed tool handlers.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ANTIGRAVITY_UI_META_KEY,
  DEFAULT_MCP_PROTOCOL_VERSION,
  MCP_APP_EXTENSION_ID,
  MCP_APP_LEGACY_RESOURCE_URI_META_KEY,
  MCP_APP_RESOURCE_MIME_TYPE,
  MCP_APP_WORKSPACE_RESOURCE_URI,
  MCP_HOME_RESOURCE_URI,
  MCP_JSONRPC_ERROR_CODES,
  MCP_NODE_RESOURCE_URI_TEMPLATE,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  OPENAI_UI_META_KEY,
  WIKIWIZ_MCP_MONOCHROME_ICONS,
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
  WIKIWIZ_MCP_PANEL_TOOL_NAME,
  WIKIWIZ_MCP_SERVER_DESCRIPTION,
  WIKIWIZ_MCP_SERVER_NAME,
  WIKIWIZ_MCP_SERVER_TITLE,
  WIKIWIZ_MCP_SERVER_VERSION,
  WIKIWIZ_MCP_SIDEBAR_TOOL_NAME,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  createWikiWizMcpServer,
} from "../src/index.js";
import type { JsonRpcErrorResponse, JsonRpcSuccessResponse } from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

const BIN_PATH = fileURLToPath(new URL("../src/bin.js", import.meta.url));

/** SEP-986 (`2025-11-25`) tool name grammar: 1..128 ASCII letters, digits, `_`, `-`, `.`. */
const SEP_986_TOOL_NAME_RE = /^[A-Za-z0-9_.-]{1,128}$/u;

/** PR #710 (`2025-06-18+`) `_meta` prefix label: starts with letter, ends with alphanumeric. */
const META_PREFIX_LABEL_RE = /^[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/u;

/** PR #710 (`2025-06-18+`) `_meta` name segment: starts/ends with alphanumeric, interior `[A-Za-z0-9._-]`. */
const META_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u;

const FIXTURE_NODES = [
  {
    id: "home",
    title: "Protocol Audit Home",
    type: "playbook",
    body: "# Home\n\nLive fixture vault for WOS-170 MCP protocol negotiation and wire checks.",
    scopes: ["domain:mcp"],
  },
  {
    id: "D013-audit",
    title: "D013 Protocol Wire Audit",
    type: "decision",
    body: "WikiWiz stdio MCP server negotiates 2025-11-25, 2025-06-18, 2025-03-26, and 2024-11-05.",
    scopes: ["domain:mcp"],
    links: { constrains: ["landmine-protocol-audit"] },
  },
  {
    id: "landmine-protocol-audit",
    title: "Keep stdout strictly JSON-RPC 2.0",
    type: "landmine",
    body: "Non-JSON-RPC bytes on stdout corrupt stdio MCP clients.",
    scopes: ["domain:mcp"],
  },
] as const;

interface ChildRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
  readonly frames: readonly Record<string, unknown>[];
}

function runSpawnedMcp(
  cwd: string,
  lines: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<ChildRun> {
  return new Promise<ChildRun>((resolve, reject) => {
    const child = spawn(process.execPath, [BIN_PATH], {
      cwd,
      env: {
        ...env,
        WIKIWIZ_WORKSPACE: "",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`spawned MCP server timed out; stdout=${stdout} stderr=${stderr.slice(0, 2000)}`));
    }, 30_000);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const rawLines = stdout.split("\n");
      assert.equal(rawLines.at(-1), "", "stdout must end with a single trailing newline");
      const frameLines = rawLines.slice(0, -1);
      const frames = frameLines.map((line) => {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        assert.equal(parsed["jsonrpc"], "2.0", `non-JSON-RPC line on stdout: ${line.slice(0, 160)}`);
        return parsed;
      });
      resolve({ stdout, stderr, code, frames });
    });

    child.stdin.end(`${lines.join("\n")}\n`);
  });
}

function successFrame(frame: unknown): JsonRpcSuccessResponse {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected success frame, got ${JSON.stringify(frame)}`,
  );
  return frame as JsonRpcSuccessResponse;
}

function errorFrame(frame: unknown): JsonRpcErrorResponse {
  assert.ok(
    typeof frame === "object" && frame !== null && "error" in frame,
    `expected error frame, got ${JSON.stringify(frame)}`,
  );
  return frame as JsonRpcErrorResponse;
}

/** Validates an object's `_meta` keys against MCP `2025-06-18+` PR #710 naming & reservation rules. */
function assertValidMcpMetaKeys(meta: Readonly<Record<string, unknown>>, context: string): void {
  for (const key of Object.keys(meta)) {
    const slashIndex = key.indexOf("/");
    if (slashIndex >= 0) {
      assert.equal(
        key.indexOf("/", slashIndex + 1),
        -1,
        `${context}: _meta key "${key}" must contain at most one "/" separator`,
      );
      const prefix = key.slice(0, slashIndex);
      const name = key.slice(slashIndex + 1);
      const labels = prefix.split(".");
      assert.ok(labels.length >= 1, `${context}: _meta key "${key}" has empty prefix`);
      for (const label of labels) {
        assert.match(
          label,
          META_PREFIX_LABEL_RE,
          `${context}: _meta prefix label "${label}" in "${key}" violates PR #710 grammar`,
        );
      }
      // Reserved MCP prefixes: any prefix whose final two labels or single label is `mcp` or `modelcontextprotocol`.
      const lowerLabels = labels.map((label) => label.toLowerCase());
      const secondFromEnd = lowerLabels.length >= 2 ? lowerLabels[lowerLabels.length - 2] : lowerLabels[0];
      assert.notEqual(
        secondFromEnd,
        "mcp",
        `${context}: _meta key "${key}" must not use reserved "mcp" prefix`,
      );
      assert.notEqual(
        secondFromEnd,
        "modelcontextprotocol",
        `${context}: _meta key "${key}" must not use reserved "modelcontextprotocol" prefix`,
      );
      if (name.length > 0) {
        assert.match(
          name,
          META_NAME_RE,
          `${context}: _meta name "${name}" in "${key}" violates PR #710 grammar`,
        );
      }
    } else if (key.length > 0) {
      assert.match(
        key,
        META_NAME_RE,
        `${context}: unprefixed _meta key "${key}" violates PR #710 grammar`,
      );
    }
  }
}

test("WOS-170: initialize negotiates 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05, and falls back to latest on unknown/future versions", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  // 1. Every supported version is echoed verbatim.
  for (const supported of MCP_SUPPORTED_PROTOCOL_VERSIONS) {
    const res = successFrame(
      await client.request("initialize", {
        protocolVersion: supported,
        capabilities: {},
        clientInfo: { name: `client-${supported}`, version: "1.0.0" },
      }),
    ).result as {
      protocolVersion: string;
      capabilities: Record<string, unknown>;
      serverInfo: { name: string; title?: string; version: string };
      instructions?: string;
    };

    assert.equal(res.protocolVersion, supported);
    assert.deepEqual(res.capabilities, { tools: {}, prompts: {}, resources: {} });
    assert.deepEqual(res.serverInfo, {
      name: WIKIWIZ_MCP_SERVER_NAME,
      title: WIKIWIZ_MCP_SERVER_TITLE,
      description: WIKIWIZ_MCP_SERVER_DESCRIPTION,
      version: WIKIWIZ_MCP_SERVER_VERSION,
      icons: WIKIWIZ_MCP_MONOCHROME_ICONS,
    });
    assert.equal(typeof res.instructions, "string");
  }

  // 2. Unknown future versions (e.g. registry schema date `2025-12-11` or future `2026-07-28`)
  //    and unknown legacy versions negotiate to `DEFAULT_MCP_PROTOCOL_VERSION` (`2025-11-25`).
  for (const unsupported of ["2025-12-11", "2026-07-28", "1999-01-01", ""]) {
    const res = successFrame(
      await client.request("initialize", {
        protocolVersion: unsupported,
        capabilities: {},
        clientInfo: { name: "future-client", version: "2.0.0" },
      }),
    ).result as { protocolVersion: string };
    assert.equal(
      res.protocolVersion,
      DEFAULT_MCP_PROTOCOL_VERSION,
      `unsupported version ${JSON.stringify(unsupported)} should negotiate to ${DEFAULT_MCP_PROTOCOL_VERSION}`,
    );
  }

  // 3. Omitted `protocolVersion` negotiates to `DEFAULT_MCP_PROTOCOL_VERSION`.
  const omitted = successFrame(await client.request("initialize", {})).result as {
    protocolVersion: string;
  };
  assert.equal(omitted.protocolVersion, DEFAULT_MCP_PROTOCOL_VERSION);

  // 4. Non-string `protocolVersion` is rejected with `-32602` (`INVALID_PARAMS`).
  const invalidType = errorFrame(
    await client.request("initialize", { protocolVersion: 20250618 }),
  );
  assert.equal(invalidType.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);
});

test("WOS-170: tools/list, tools/call, resources, prompts, capabilities, and batch rejection are 2025-06-18 & 2025-11-25 wire-compliant", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  // Negotiate `2025-06-18` with SEP-1865 MCP Apps extension enabled.
  const initResult = successFrame(
    await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {
        extensions: {
          [MCP_APP_EXTENSION_ID]: {
            mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
          },
        },
      },
      clientInfo: { name: "claude-desktop-audit", version: "1.0.0" },
    }),
  ).result as {
    protocolVersion: string;
    capabilities: Record<string, unknown>;
    serverInfo: { name: string; title?: string; version: string };
  };

  assert.equal(initResult.protocolVersion, "2025-06-18");
  assert.deepEqual(Object.keys(initResult.capabilities).sort(), [
    "extensions",
    "prompts",
    "resources",
    "tools",
  ]);
  // Never advertise unimplemented capabilities (`logging`, `completions`, `tasks`, `experimental`).
  for (const unimplemented of ["logging", "completions", "tasks", "experimental", "elicitation"]) {
    assert.equal(
      unimplemented in initResult.capabilities,
      false,
      `server must not advertise unimplemented capability "${unimplemented}"`,
    );
  }
  client.notify("notifications/initialized");

  // `tools/list`: verify SEP-986 names, object `inputSchema`, annotations, display titles, and PR #710 `_meta` keys.
  const listed = successFrame(await client.request("tools/list")).result as {
    tools: Array<{
      name: string;
      title?: string;
      description: string;
      inputSchema: { type?: string };
      outputSchema?: { type?: string };
      annotations?: {
        title?: string;
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
      };
      _meta?: Record<string, unknown>;
    }>;
  };
  assert.equal(listed.tools.length, 11, "expected 6 canonical tools + 5 SEP-1865/OpenAI UI tools");
  assert.ok(listed.tools.some((tool) => tool.name === WIKIWIZ_MCP_SIDEBAR_TOOL_NAME));
  assert.ok(listed.tools.some((tool) => tool.name === WIKIWIZ_MCP_PANEL_TOOL_NAME));

  const seenToolNames = new Set<string>();
  for (const tool of listed.tools) {
    assert.match(tool.name, SEP_986_TOOL_NAME_RE, `tool "${tool.name}" violates SEP-986 naming`);
    assert.equal(seenToolNames.has(tool.name), false, `duplicate tool name "${tool.name}"`);
    seenToolNames.add(tool.name);
    assert.equal(tool.inputSchema.type, "object", `tool "${tool.name}" inputSchema must be object`);
    assert.ok(
      typeof tool.title === "string" || typeof tool.annotations?.title === "string",
      `tool "${tool.name}" must expose a human-readable title or annotations.title`,
    );
    assert.equal(typeof tool.annotations?.readOnlyHint, "boolean");
    assert.equal(typeof tool.annotations?.destructiveHint, "boolean");
    assert.equal(typeof tool.annotations?.idempotentHint, "boolean");
    assert.equal(typeof tool.annotations?.openWorldHint, "boolean");
    if (tool._meta !== undefined) {
      assertValidMcpMetaKeys(tool._meta, `tools/list(${tool.name})`);
    }
  }

  const openTool = listed.tools.find((tool) => tool.name === WIKIWIZ_MCP_OPEN_TOOL_NAME);
  assert.ok(openTool);
  assert.equal(openTool.title, "WikiWiz");
  assert.deepEqual(openTool._meta?.["ui"], {
    resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
    visibility: ["model", "app"],
  });
  assert.equal(openTool._meta?.[MCP_APP_LEGACY_RESOURCE_URI_META_KEY], MCP_APP_WORKSPACE_RESOURCE_URI);
  assert.ok(openTool._meta?.[ANTIGRAVITY_UI_META_KEY] !== undefined);

  // `tools/call` (canonical success): text `content`, no `structuredContent`, not `isError`.
  const searchRes = successFrame(
    await client.request("tools/call", {
      name: "wikiwiz_search",
      arguments: { query: "wire audit", limit: 5 },
    }),
  ).result as {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
    structuredContent?: unknown;
  };
  assert.notEqual(searchRes.isError, true);
  assert.equal(searchRes.structuredContent, undefined);
  assert.equal(searchRes.content[0]?.type, "text");
  assert.equal(searchRes.content[0]?.text.includes("D013-audit"), true);

  // `tools/call` (SEP-1303 input validation failure): returns `isError: true` in result (not JSON-RPC error).
  const badInputRes = successFrame(
    await client.request("tools/call", {
      name: "node_read",
      arguments: {},
    }),
  ).result as { content: Array<{ type: string; text: string }>; isError?: boolean };
  assert.equal(badInputRes.isError, true);
  assert.equal(badInputRes.content[0]?.type, "text");
  assert.equal(badInputRes.content[0]?.text.includes("node_id"), true);

  // `tools/call` (SEP-1865 UI tools): returns both `content` (`TextContent[]`) and object `structuredContent`.
  const openRes = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_OPEN_TOOL_NAME,
      arguments: { target: "inbox" },
    }),
  ).result as {
    content: Array<{ type: string; text: string }>;
    structuredContent?: Record<string, unknown>;
  };
  assert.equal(openRes.content[0]?.type, "text");
  assert.equal(typeof openRes.structuredContent, "object");
  assert.ok(openRes.structuredContent !== null && !Array.isArray(openRes.structuredContent));
  assert.deepEqual(openRes.structuredContent?.["target"], { kind: "catchup" });

  const queryRes = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "wos170-q1", method: "workspace.status", params: {} },
    }),
  ).result as {
    content: Array<{ type: string; text: string }>;
    structuredContent?: { response?: { ok?: boolean } };
  };
  assert.equal(queryRes.content[0]?.type, "text");
  assert.equal(queryRes.structuredContent?.response?.ok, true);

  // Confirm `wikiwiz_ui_mutate` is advertised with `readOnlyHint: false` and `visibility: ["app"]`.
  const mutateTool = listed.tools.find((tool) => tool.name === WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME);
  assert.ok(mutateTool);
  assert.equal(mutateTool.annotations?.readOnlyHint, false);
  assert.deepEqual(mutateTool._meta?.["ui"], {
    resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
    visibility: ["app"],
  });

  // `resources/list`, `resources/templates/list`, `resources/read`: check `uri`, `name`, `mimeType`, `_meta`.
  const resourcesList = successFrame(await client.request("resources/list")).result as {
    resources: Array<{
      uri: string;
      name: string;
      mimeType?: string;
      _meta?: Record<string, unknown>;
    }>;
  };
  assert.deepEqual(
    resourcesList.resources.map((r) => r.uri),
    [MCP_HOME_RESOURCE_URI, MCP_APP_WORKSPACE_RESOURCE_URI],
  );
  for (const resource of resourcesList.resources) {
    assert.ok(resource.name.length > 0);
    if (resource._meta !== undefined) {
      assertValidMcpMetaKeys(resource._meta, `resources/list(${resource.uri})`);
    }
  }
  assert.equal(resourcesList.resources[1]?.mimeType, MCP_APP_RESOURCE_MIME_TYPE);

  const templatesList = successFrame(await client.request("resources/templates/list")).result as {
    resourceTemplates: Array<{ uriTemplate: string; name: string; mimeType?: string }>;
  };
  assert.deepEqual(
    templatesList.resourceTemplates.map((tpl) => tpl.uriTemplate),
    [MCP_NODE_RESOURCE_URI_TEMPLATE],
  );

  const readHome = successFrame(
    await client.request("resources/read", { uri: MCP_HOME_RESOURCE_URI }),
  ).result as {
    contents: Array<{ uri: string; mimeType?: string; text: string }>;
  };
  assert.equal(readHome.contents[0]?.uri, MCP_HOME_RESOURCE_URI);
  assert.equal(readHome.contents[0]?.mimeType, "text/markdown");
  assert.equal(readHome.contents[0]?.text.includes("Protocol Audit Home"), true);

  const readApp = successFrame(
    await client.request("resources/read", { uri: MCP_APP_WORKSPACE_RESOURCE_URI }),
  ).result as {
    contents: Array<{
      uri: string;
      mimeType?: string;
      text: string;
      _meta?: Record<string, unknown>;
    }>;
  };
  assert.equal(readApp.contents[0]?.uri, MCP_APP_WORKSPACE_RESOURCE_URI);
  assert.equal(readApp.contents[0]?.mimeType, MCP_APP_RESOURCE_MIME_TYPE);
  assert.ok(readApp.contents[0]?.text.startsWith("<!DOCTYPE html>"));
  assert.ok(readApp.contents[0]?._meta !== undefined);
  assertValidMcpMetaKeys(readApp.contents[0]!._meta!, "resources/read(ui://wikiwiz/workspace)");

  // `2025-06-18` PR #416: JSON-RPC batch requests are rejected with `-32600` (`INVALID_REQUEST`).
  client.sendRaw('[{"jsonrpc":"2.0","id":99,"method":"ping"}]\n');
  const batchErr = errorFrame(
    await client.waitForFrame(
      (frame) => "error" in frame && frame.error.code === MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST,
    ),
  );
  assert.match(batchErr.error.message, /batch/iu);

  // Session stays healthy after rejecting batch frame.
  assert.deepEqual(successFrame(await client.request("ping")).result, {});
});

test("WOS-170: spawned stdio bin.js completes full 2025-06-18, 2025-11-25, and future-version fallback sessions with pure stdout", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });

  const cases = [
    { requested: "2025-11-25", expected: "2025-11-25" },
    { requested: "2025-06-18", expected: "2025-06-18" },
    { requested: "2025-03-26", expected: "2025-03-26" },
    { requested: "2024-11-05", expected: "2024-11-05" },
    { requested: "2025-12-11", expected: DEFAULT_MCP_PROTOCOL_VERSION },
  ] as const;

  for (const { requested, expected } of cases) {
    const run = await runSpawnedMcp(vault.dir, [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: requested,
          capabilities: {
            extensions: {
              [MCP_APP_EXTENSION_ID]: {
                mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
              },
            },
          },
          clientInfo: { name: `spawned-${requested}`, version: "1.0.0" },
        },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "wikiwiz_search", arguments: { query: "Protocol Wire Audit", limit: 3 } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: WIKIWIZ_MCP_OPEN_TOOL_NAME, arguments: { target: "home" } },
      }),
      JSON.stringify({ jsonrpc: "2.0", id: 5, method: "resources/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "resources/read",
        params: { uri: "wiki://node/D013-audit" },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "resources/read",
        params: { uri: MCP_APP_WORKSPACE_RESOURCE_URI },
      }),
      // Batch frame must be rejected (`-32600`) without breaking subsequent requests.
      JSON.stringify([{ jsonrpc: "2.0", id: 8, method: "ping" }]),
      JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" }),
    ]);

    assert.equal(run.code, 0, `spawned bin.js exited ${String(run.code)} for ${requested}: ${run.stderr}`);
    assert.ok(run.stderr.includes("[wikiwiz-mcp]"), "diagnostics must go to stderr");
    // 8 keyed request responses + 1 batch `-32600` error frame (`notifications/initialized` emits none).
    assert.equal(run.frames.length, 9, `unexpected frame count for ${requested}: ${run.stdout}`);

    const byId = new Map<unknown, Record<string, unknown>>();
    for (const frame of run.frames) {
      byId.set(frame["id"], frame);
    }

    const initResult = byId.get(1)?.["result"] as
      | { protocolVersion: string; serverInfo: { name: string; title?: string; version: string } }
      | undefined;
    assert.equal(initResult?.protocolVersion, expected);
    assert.equal(initResult?.serverInfo.name, WIKIWIZ_MCP_SERVER_NAME);
    assert.equal(initResult?.serverInfo.title, WIKIWIZ_MCP_SERVER_TITLE);

    const toolsResult = byId.get(2)?.["result"] as { tools: Array<{ name: string }> } | undefined;
    assert.equal(toolsResult?.tools.length, 11);

    const searchResult = byId.get(3)?.["result"] as
      | { content: Array<{ type: string; text: string }>; isError?: boolean }
      | undefined;
    assert.notEqual(searchResult?.isError, true);
    assert.equal(searchResult?.content[0]?.text.includes("D013-audit"), true);

    const openResult = byId.get(4)?.["result"] as
      | { content: Array<{ type: string; text: string }>; structuredContent?: { target?: { kind?: string } } }
      | undefined;
    assert.equal(openResult?.content[0]?.type, "text");
    assert.equal(openResult?.structuredContent?.target?.kind, "primer");

    const resourcesResult = byId.get(5)?.["result"] as
      | { resources: Array<{ uri: string; mimeType?: string }> }
      | undefined;
    assert.deepEqual(
      resourcesResult?.resources.map((r) => r.uri),
      [MCP_HOME_RESOURCE_URI, MCP_APP_WORKSPACE_RESOURCE_URI],
    );

    const nodeResource = byId.get(6)?.["result"] as
      | { contents: Array<{ uri: string; mimeType?: string; text: string }> }
      | undefined;
    assert.equal(nodeResource?.contents[0]?.uri, "wiki://node/D013-audit");
    assert.equal(nodeResource?.contents[0]?.mimeType, "text/markdown");
    assert.equal(nodeResource?.contents[0]?.text.includes("D013 Protocol Wire Audit"), true);

    const appResource = byId.get(7)?.["result"] as
      | { contents: Array<{ uri: string; mimeType?: string; text: string; _meta?: unknown }> }
      | undefined;
    assert.equal(appResource?.contents[0]?.uri, MCP_APP_WORKSPACE_RESOURCE_URI);
    assert.equal(appResource?.contents[0]?.mimeType, MCP_APP_RESOURCE_MIME_TYPE);
    assert.ok(appResource?.contents[0]?.text.includes("<script>"));
    assert.deepEqual(appResource?.contents[0]?._meta, {
      ui: { prefersBorder: false },
      [OPENAI_UI_META_KEY]: {
        availableDisplayModes: ["inline", "fullscreen"],
        preferredDisplayMode: "fullscreen",
      },
    });

    const batchError = byId.get(null)?.["error"] as { code: number; message: string } | undefined;
    assert.equal(batchError?.code, MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST);

    assert.deepEqual(byId.get(9)?.["result"], {});
  }
});
