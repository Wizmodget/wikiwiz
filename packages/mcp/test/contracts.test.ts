import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_MCP_PROTOCOL_VERSION,
  JSONRPC_VERSION,
  MCP_ALL_PROMPT_NAMES,
  MCP_CANONICAL_PROMPT_NAMES,
  MCP_HOME_RESOURCE_URI,
  MCP_JSONRPC_ERROR_CODES,
  MCP_NODE_RESOURCE_URI_PREFIX,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  MCP_UI_PROMPT_NAMES,
  createJsonRpcError,
  createJsonRpcSuccess,
  isSupportedMcpProtocolVersion,
  negotiateMcpProtocolVersion,
} from "../src/index.js";
import type {
  McpCallToolResult,
  McpPromptDescriptor,
  McpResourceDescriptor,
  McpToolDescriptor,
  WikiWizMcpServerOptions,
} from "../src/index.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

test("@wikiwiz/mcp contracts lock protocol versions, JSON-RPC 2.0 envelopes, and zero-DSH purity", () => {
  const contractsSrc = fs.readFileSync(path.join(pkgRoot, "src/contracts.ts"), "utf8");
  assert.equal(contractsSrc.includes("@deepseek-ai/"), false);

  assert.deepEqual(MCP_SUPPORTED_PROTOCOL_VERSIONS, [
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
  ]);
  assert.equal(DEFAULT_MCP_PROTOCOL_VERSION, "2025-11-25");
  assert.equal(isSupportedMcpProtocolVersion("2025-11-25"), true);
  assert.equal(isSupportedMcpProtocolVersion("2025-06-18"), true);
  assert.equal(isSupportedMcpProtocolVersion("2025-03-26"), true);
  assert.equal(isSupportedMcpProtocolVersion("2024-11-05"), true);
  assert.equal(isSupportedMcpProtocolVersion("2025-12-11"), false);
  assert.equal(isSupportedMcpProtocolVersion("1999-01-01"), false);
  assert.equal(negotiateMcpProtocolVersion("2025-11-25"), "2025-11-25");
  assert.equal(negotiateMcpProtocolVersion("2025-06-18"), "2025-06-18");
  assert.equal(negotiateMcpProtocolVersion("2025-03-26"), "2025-03-26");
  assert.equal(negotiateMcpProtocolVersion("2024-11-05"), "2024-11-05");
  assert.equal(negotiateMcpProtocolVersion("2025-12-11"), "2025-11-25");
  assert.equal(negotiateMcpProtocolVersion("unknown"), "2025-11-25");

  assert.equal(JSONRPC_VERSION, "2.0");
  assert.equal(MCP_JSONRPC_ERROR_CODES.PARSE_ERROR, -32700);
  assert.equal(MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST, -32600);
  assert.equal(MCP_JSONRPC_ERROR_CODES.METHOD_NOT_FOUND, -32601);
  assert.equal(MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS, -32602);
  assert.equal(MCP_JSONRPC_ERROR_CODES.INTERNAL_ERROR, -32603);

  const ok = createJsonRpcSuccess(1, { tools: [] });
  assert.deepEqual(ok, { jsonrpc: "2.0", id: 1, result: { tools: [] } });

  const err = createJsonRpcError(null, MCP_JSONRPC_ERROR_CODES.PARSE_ERROR, "Invalid JSON");
  assert.deepEqual(err, {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32700, message: "Invalid JSON" },
  });

  assert.deepEqual(MCP_CANONICAL_PROMPT_NAMES, ["wikiwiz-tripwire", "wikiwiz-protocol"]);
  assert.deepEqual(MCP_UI_PROMPT_NAMES, ["open-wikiwiz", "review-inbox"]);
  assert.deepEqual(MCP_ALL_PROMPT_NAMES, [
    "open-wikiwiz",
    "review-inbox",
    "wikiwiz-tripwire",
    "wikiwiz-protocol",
  ]);
  assert.equal(MCP_HOME_RESOURCE_URI, "wiki://home");
  assert.equal(MCP_NODE_RESOURCE_URI_PREFIX, "wiki://node/");

  const toolDesc: McpToolDescriptor = {
    name: "wikiwiz_search",
    description: "Fast BM25 search",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  };
  const callRes: McpCallToolResult = {
    content: [{ type: "text", text: "hit" }],
  };
  const promptDesc: McpPromptDescriptor = { name: "wikiwiz-tripwire" };
  const resourceDesc: McpResourceDescriptor = { uri: "wiki://home", name: "Home" };
  const opts: WikiWizMcpServerOptions = { workspacePath: "/tmp/vault", sessionId: "sess-1" };

  assert.equal(toolDesc.name, "wikiwiz_search");
  assert.equal(callRes.content[0]?.type, "text");
  assert.equal(promptDesc.name, "wikiwiz-tripwire");
  assert.equal(resourceDesc.uri, "wiki://home");
  assert.equal(opts.sessionId, "sess-1");
});
