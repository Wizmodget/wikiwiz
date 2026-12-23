/**
 * MCP lifecycle, discovery, resources, and protocol-error behaviour over an in-memory stream pair
 * (`D013`, `WOS-90`).
 *
 * Everything here drives the real server through the real newline-delimited framing; only the
 * transport is in-memory (`connectClient`), so the same code path the spawned `node` process uses is
 * under test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS, estimateUtf8Tokens } from "@wikiwiz/runtime";
import type { SessionGuardrailLedger } from "@wikiwiz/runtime";
import type { WikiWizToolDefinition } from "@wikiwiz/runtime";
import {
  DEFAULT_MCP_PROTOCOL_VERSION,
  GLOBAL_MCP_INSTRUCTIONS,
  MCP_JSONRPC_ERROR_CODES,
  WIKIWIZ_MCP_SERVER_VERSION,
  createWikiWizMcpServer,
  measureProtocolInstructionsTokens,
} from "../src/index.js";
import type { JsonRpcErrorResponse, JsonRpcSuccessResponse } from "../src/index.js";
import { connectClient, delay } from "./support/mcp-client.js";
import { nodeMarkdown, seedVault, writeRepoFile } from "./support/vault-fixture.js";

const FIXTURE_NODES = [
  {
    id: "D001-mcp",
    title: "MCP transport decision",
    body: "The MCP server publishes the seven canonical tools over newline-delimited JSON-RPC 2.0.",
    scopes: ["domain:mcp"],
    invariants: { zero_new_npm_runtime_dependencies: true },
    links: { constrains: ["landmine-mcp"] },
  },
  {
    id: "landmine-mcp",
    title: "Never write diagnostics to stdout",
    type: "landmine",
    body: "A single stray byte on stdout corrupts the MCP frame stream.",
    scopes: ["domain:mcp"],
  },
  {
    id: "home",
    title: "Fixture home",
    type: "note",
    body: "# Home story\n\nThis workspace exists to exercise the MCP server.",
    scopes: ["domain:home"],
  },
] as const;

function successFrame(frame: unknown): JsonRpcSuccessResponse {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected a success frame, got ${JSON.stringify(frame)}`,
  );
  return frame as JsonRpcSuccessResponse;
}

function errorFrame(frame: unknown): JsonRpcErrorResponse {
  assert.ok(
    typeof frame === "object" && frame !== null && "error" in frame,
    `expected an error frame, got ${JSON.stringify(frame)}`,
  );
  return frame as JsonRpcErrorResponse;
}

test("initialize negotiates protocol versions, advertises capabilities, and injects a <= 250-token tripwire map", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer(
    { workspacePath: vault.dir },
    { env: {}, serverSessionId: "server-test-session" },
  );
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  const latest = successFrame(
    await client.request("initialize", {
      protocolVersion: "2025-03-26",
      clientInfo: { name: "test-client", version: "1.0.0" },
    }),
  );
  const latestResult = latest.result as {
    protocolVersion: string;
    capabilities: Record<string, unknown>;
    serverInfo: { name: string; version: string };
    instructions?: string;
  };
  assert.equal(latestResult.protocolVersion, "2025-03-26");
  assert.deepEqual(latestResult.capabilities, { tools: {}, prompts: {}, resources: {} });
  assert.equal(latestResult.serverInfo.name, "wikiwiz-mcp");
  assert.equal(latestResult.serverInfo.version, WIKIWIZ_MCP_SERVER_VERSION);

  assert.equal(typeof latestResult.instructions, "string");
  const instructions = String(latestResult.instructions);
  assert.equal(instructions.includes("wikiwiz_search"), true);
  assert.equal(instructions.includes("wikiwiz_check"), true);
  // `D008`/`WOS-51` budget: the Turn-1 Domain Map must stay inside the locked 250-token ceiling.
  assert.ok(
    estimateUtf8Tokens(instructions) <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
    `instructions used ${estimateUtf8Tokens(instructions)} tokens (> ${WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS})`,
  );
  assert.equal(instructions.includes("landmine-mcp"), true);

  // The older supported version is honored verbatim...
  const older = successFrame(
    await client.request("initialize", { protocolVersion: "2024-11-05" }),
  );
  assert.equal((older.result as { protocolVersion: string }).protocolVersion, "2024-11-05");

  // ...an unsupported one degrades to the locked default instead of failing the handshake.
  const unknown = successFrame(await client.request("initialize", { protocolVersion: "1999-01-01" }));
  assert.equal(
    (unknown.result as { protocolVersion: string }).protocolVersion,
    DEFAULT_MCP_PROTOCOL_VERSION,
  );
});

test("a vault-less server still handshakes, and returns neutral global instructions", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos90-not-a-vault-"));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const server = createWikiWizMcpServer({ workspacePath: dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  assert.equal(server.workspacePath, null);
  const init = successFrame(await client.request("initialize", {}));
  // `D015`: the global (workspace-neutral) server explains the global contract, naming the two
  // write tools, and never injects any vault's Turn-1 map.
  const instructions = (init.result as { instructions?: string }).instructions;
  assert.equal(instructions, GLOBAL_MCP_INSTRUCTIONS);
  assert.match(String(instructions), /wikiwiz_capture/u);
  assert.match(String(instructions), /proposals_submit/u);
  assert.doesNotMatch(String(instructions), /landmine-/u);

  const tripwirePrompt = successFrame(
    await client.request("prompts/get", { name: "wikiwiz-tripwire" }),
  );
  const messages = (tripwirePrompt.result as { messages: Array<{ content: { text: string } }> })
    .messages;
  assert.equal(messages[0]?.content.text.includes("no vault reachable"), true);
});

test("ping, tools/list, prompts/list, and resources discovery answer in locked shapes", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  assert.deepEqual(successFrame(await client.request("ping")).result, {});

  const tools = successFrame(await client.request("tools/list")).result as {
    tools: Array<{
      name: string;
      description: string;
      inputSchema: { type?: string };
      annotations?: { readOnlyHint?: boolean };
    }>;
  };
  assert.deepEqual(
    tools.tools.map((tool) => tool.name),
    [
      "wikiwiz_search",
      "node_read",
      "graph_impact",
      "wikiwiz_check",
      "wikiwiz_capture",
      "proposals_submit",
    ],
  );
  for (const tool of tools.tools) {
    assert.ok(tool.description.length > 20, `${tool.name} has a thin description`);
    assert.equal(tool.inputSchema.type, "object");
  }
  assert.equal(
    tools.tools.find((tool) => tool.name === "proposals_submit")?.annotations?.readOnlyHint,
    false,
  );
  assert.equal(
    tools.tools.find((tool) => tool.name === "node_read")?.annotations?.readOnlyHint,
    true,
  );

  const prompts = successFrame(await client.request("prompts/list")).result as {
    prompts: Array<{ name: string; description?: string }>;
  };
  assert.deepEqual(
    prompts.prompts.map((prompt) => prompt.name),
    ["wikiwiz-tripwire", "wikiwiz-protocol"],
  );

  const protocolPrompt = successFrame(
    await client.request("prompts/get", { name: "wikiwiz-protocol" }),
  ).result as { messages: Array<{ role: string; content: { text: string } }> };
  assert.equal(protocolPrompt.messages[0]?.role, "user");
  assert.equal(protocolPrompt.messages[0]?.content.text.includes("wikiwiz_check"), true);
  assert.equal(protocolPrompt.messages[0]?.content.text.includes("proposals_submit"), true);

  const tripwire = successFrame(
    await client.request("prompts/get", { name: "wikiwiz-tripwire" }),
  ).result as { messages: Array<{ content: { text: string } }> };
  const tripwireText = tripwire.messages[0]?.content.text ?? "";
  assert.ok(estimateUtf8Tokens(tripwireText) <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS);
  assert.equal(tripwireText.includes("<system-reminder>"), true);

  const resources = successFrame(await client.request("resources/list")).result as {
    resources: Array<{ uri: string; mimeType?: string }>;
  };
  assert.deepEqual(
    resources.resources.map((resource) => resource.uri),
    ["wiki://home"],
  );
  assert.equal(resources.resources[0]?.mimeType, "text/markdown");

  const templates = successFrame(await client.request("resources/templates/list")).result as {
    resourceTemplates: Array<{ uriTemplate: string }>;
  };
  assert.deepEqual(
    templates.resourceTemplates.map((template) => template.uriTemplate),
    ["wiki://node/{id}"],
  );
});

test("resources/read resolves wiki://home and wiki://node/<id> from canonical truth", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  const home = successFrame(await client.request("resources/read", { uri: "wiki://home" }))
    .result as { contents: Array<{ uri: string; mimeType?: string; text: string }> };
  assert.equal(home.contents[0]?.uri, "wiki://home");
  assert.equal(home.contents[0]?.mimeType, "text/markdown");
  assert.equal(home.contents[0]?.text.includes("Home story"), true);

  const node = successFrame(
    await client.request("resources/read", { uri: "wiki://node/D001-mcp" }),
  ).result as { contents: Array<{ text: string }> };
  assert.equal(node.contents[0]?.text.startsWith("---"), false, "no duplicated YAML frontmatter");
  assert.equal(node.contents[0]?.text.includes("MCP transport decision"), true);

  // An unknown URI and an unknown node id are both `-32602` (JSON-RPC has no "not found" code).
  const badUri = errorFrame(await client.request("resources/read", { uri: "https://example.com" }));
  assert.equal(badUri.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);

  const missingNode = errorFrame(
    await client.request("resources/read", { uri: "wiki://node/does-not-exist" }),
  );
  assert.equal(missingNode.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);
  assert.equal(missingNode.error.message.includes("not in the canonical"), true);
});

test("malformed frames map onto -32700 / -32600 / -32601 / -32602 and never kill the session", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  // -32700: malformed JSON.
  client.sendRaw('{"jsonrpc":"2.0","id":1,"method":\n');
  const parseFailure = errorFrame(await client.waitForFrame((frame) => "error" in frame));
  assert.equal(parseFailure.error.code, MCP_JSONRPC_ERROR_CODES.PARSE_ERROR);
  assert.equal(parseFailure.id, null);

  // -32600: a batch array (MCP-stdio has no batch semantics).
  client.sendRaw('[]\n');
  const batchFailure = errorFrame(
    await client.waitForFrame(
      (frame) => "error" in frame && frame.error.code === MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST,
    ),
  );
  assert.equal(batchFailure.id, null);

  // -32600: wrong jsonrpc version, echoing the recoverable id.
  client.sendRaw('{"jsonrpc":"1.0","id":77,"method":"ping"}\n');
  const versionFailure = errorFrame(
    await client.waitForFrame(
      (frame) =>
        "error" in frame &&
        frame.error.code === MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST &&
        frame.id === 77,
    ),
  );
  assert.equal(versionFailure.error.message.includes("2.0"), true);

  // -32601: unknown method.
  const unknownMethod = errorFrame(await client.request("does/not/exist"));
  assert.equal(unknownMethod.error.code, MCP_JSONRPC_ERROR_CODES.METHOD_NOT_FOUND);

  // -32602: tools/call without a name, and with an unknown tool name.
  const missingName = errorFrame(await client.request("tools/call", { arguments: {} }));
  assert.equal(missingName.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);

  const unknownTool = errorFrame(
    await client.request("tools/call", { name: "wikiwiz_open" }),
  );
  assert.equal(unknownTool.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);
  assert.equal(unknownTool.error.message.includes("unknown tool"), true);

  // -32602: prompts/get for an unregistered prompt.
  const unknownPrompt = errorFrame(await client.request("prompts/get", { name: "nope" }));
  assert.equal(unknownPrompt.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);

  // The session survived every one of those: a normal call still works.
  assert.deepEqual(successFrame(await client.request("ping")).result, {});
});

test("notifications never produce a response frame", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  assert.deepEqual(successFrame(await client.request("ping")).result, {});
  const framesBefore = client.rawLines.length;

  client.notify("notifications/initialized");
  client.notify("notifications/cancelled", { requestId: 9999 });
  client.notify("notifications/progress", { progressToken: "t", progress: 1 });
  client.notify("unknown/notification");
  await delay(40);

  assert.equal(client.rawLines.length, framesBefore);
});

test("notifications/cancelled aborts the in-flight request and suppresses its response", async (t) => {
  let aborted = false;
  const slowTool: WikiWizToolDefinition = {
    name: "wikiwiz_search",
    description: "Test double that blocks until the caller cancels it.",
    inputSchema: { type: "object", properties: {} },
    outputSchema: { type: "object" },
    renderResult: () => [{ type: "text", text: "should never be rendered" }],
    execute: (_args, context) =>
      new Promise((_resolve, reject) => {
        context.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted by test"));
        });
      }),
  };

  const ledger = { recordCheck: () => {}, recordInspectedNode: () => {} } as unknown as SessionGuardrailLedger;
  const server = createWikiWizMcpServer(
    {},
    { toolDefinitions: [slowTool], ledger, env: {}, serverSessionId: "cancel-session" },
  );
  t.after(async () => {
    await server.close();
  });

  const pending = server.dispatch({
    jsonrpc: "2.0",
    id: 42,
    method: "tools/call",
    params: { name: "wikiwiz_search", arguments: { query: "anything" } },
  });
  await delay(15);

  const cancelFrame = await server.dispatch({
    jsonrpc: "2.0",
    method: "notifications/cancelled",
    params: { requestId: 42 },
  });
  assert.equal(cancelFrame, null);

  assert.equal(await pending, null);
  assert.equal(aborted, true);

  // After cancellation the server is still healthy.
  assert.deepEqual(
    successFrame(await server.dispatch({ jsonrpc: "2.0", id: 43, method: "ping" })).result,
    {},
  );
});

test("stdout carries only JSON-RPC frames, even when the server logs", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const logLines: string[] = [];
  const server = createWikiWizMcpServer(
    { workspacePath: vault.dir, onLog: (level, message) => logLines.push(`${level}: ${message}`) },
    { env: {} },
  );
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", { protocolVersion: "2025-03-26" });
  await client.request("tools/list");
  client.sendRaw("not json\n");
  await client.waitForFrame((frame) => "error" in frame);
  await client.request("prompts/get", { name: "wikiwiz-protocol" });
  await client.request("resources/read", { uri: "wiki://home" });

  // initialize + tools/list + the -32700 frame + prompts/get + resources/read
  assert.ok(client.rawLines.length >= 5, `only ${client.rawLines.length} frames`);
  for (const line of client.rawLines) {
    const parsed = JSON.parse(line) as { readonly jsonrpc?: unknown };
    assert.equal(parsed.jsonrpc, "2.0", `non-JSON-RPC bytes on stdout: ${line.slice(0, 120)}`);
  }
  assert.ok(logLines.length > 0, "expected diagnostics to exist and be routed away from stdout");
});

test("the tripwire prompt is live: a dirty wiki/ landmine appears without a commit", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  const before = successFrame(await client.request("initialize", {})).result as {
    instructions?: string;
  };
  assert.equal(String(before.instructions).includes("landmine-fresh"), false);

  // A capture or WYSIWYG save writes an uncommitted `wiki/` file; the `D008` overlay must make it
  // tripwirable immediately, and `prompts/get` must re-resolve rather than replay a cached map.
  writeRepoFile(
    vault.dir,
    "wiki/landmine-fresh.md",
    nodeMarkdown({
      id: "landmine-fresh",
      title: "Fresh uncommitted trap",
      type: "landmine",
      body: "A trap written into the working tree but never committed.",
      scopes: ["domain:mcp"],
    }),
  );

  const after = successFrame(
    await client.request("prompts/get", { name: "wikiwiz-tripwire" }),
  ).result as { messages: Array<{ content: { text: string } }> };
  const text = after.messages[0]?.content.text ?? "";
  assert.equal(text.includes("landmine-fresh"), true);
  assert.ok(estimateUtf8Tokens(text) <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS);
});

test("the wikiwiz-protocol prompt stays inside a bounded prompt budget", () => {
  // A protocol prompt is injected into every conversation, so it must stay cheap to carry.
  const tokens = measureProtocolInstructionsTokens();
  assert.ok(tokens > 100, `protocol prompt is suspiciously thin (${tokens} tokens)`);
  assert.ok(tokens <= 1200, `protocol prompt is ${tokens} tokens (> 1200)`);
});

test("WOS-107: createWikiWizMcpServer wires opt-in WIKIWIZ_BYOK_* and stays inert by default (D014)", async (t) => {
  const vault = seedVault(t);

  // 1. Default (`WIKIWIZ_BYOK_ENABLED` unset): strictly offline noop adapter (zero network calls).
  const offlineServer = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await offlineServer.close();
  });
  assert.equal(offlineServer.llm.isAvailable(), false);
  assert.equal(await offlineServer.llm.resolveRoute(), null);

  // 2. Explicit opt-in (`WIKIWIZ_BYOK_ENABLED=1` with local Ollama): adapter becomes available
  //    without issuing any network request at construction or route-resolution time.
  const byokServer = createWikiWizMcpServer(
    { workspacePath: vault.dir },
    {
      env: {
        WIKIWIZ_BYOK_ENABLED: "1",
        WIKIWIZ_BYOK_PROVIDER: "ollama",
        WIKIWIZ_BYOK_MODEL: "llama3.2",
        WIKIWIZ_BYOK_BASE_URL: "http://127.0.0.1:11434/v1",
      },
    },
  );
  t.after(async () => {
    await byokServer.close();
  });
  assert.equal(byokServer.llm.isAvailable(), true);
  const route = await byokServer.llm.resolveRoute();
  assert.equal(route?.provider, "ollama");
  assert.equal(route?.model, "llama3.2");
});
