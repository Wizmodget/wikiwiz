/**
 * JSON-RPC 2.0 framing & envelope validation (`D013`, `WOS-90`).
 *
 * These assertions cover the transport contract only: one message per line, exactly one trailing
 * newline, and an envelope classifier that never confuses a notification with a request (that
 * distinction decides whether a frame is owed).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  JSONRPC_VERSION,
  MCP_JSONRPC_ERROR_CODES,
  createJsonRpcError,
  createJsonRpcSuccess,
  encodeJsonRpcFrame,
  encodeJsonRpcMessage,
  parseError,
} from "../src/index.js";
import {
  McpJsonRpcError,
  classifyJsonRpcEnvelope,
  invalidParams,
  invalidRequest,
  isJsonRpcId,
  methodNotFound,
  parseJsonRpcLine,
} from "../src/index.js";

test("encodeJsonRpcFrame emits exactly one newline-terminated line", () => {
  const encoded = encodeJsonRpcFrame(createJsonRpcSuccess(7, { tools: [] }));
  assert.equal(encoded, `{"jsonrpc":"2.0","id":7,"result":{"tools":[]}}\n`);
  assert.equal(encoded?.split("\n").length, 2);
  assert.equal(encoded?.endsWith("\n"), true);
});

test("encodeJsonRpcFrame never emits a raw newline inside a string payload", () => {
  const encoded = encodeJsonRpcFrame(
    createJsonRpcSuccess(1, { text: "line one\nline two\r\nline three" }),
  );
  assert.ok(encoded !== null);
  assert.equal(encoded.split("\n").length, 2);
  assert.equal(encoded.includes("\\n"), true);
  assert.deepEqual(JSON.parse(encoded.trimEnd()), {
    jsonrpc: "2.0",
    id: 1,
    result: { text: "line one\nline two\r\nline three" },
  });
});

test("encodeJsonRpcMessage serializes notifications (no id) as their own frame", () => {
  const encoded = encodeJsonRpcMessage({ jsonrpc: JSONRPC_VERSION, method: "ping" });
  assert.deepEqual(JSON.parse(String(encoded).trimEnd()), { jsonrpc: "2.0", method: "ping" });
});

test("encodeJsonRpcFrame degrades to null instead of throwing on unserializable payloads", () => {
  const circular: Record<string, unknown> = {};
  circular["self"] = circular;
  // A BigInt is the realistic failure: `JSON.stringify` throws a TypeError for it.
  const encoded = encodeJsonRpcFrame(
    createJsonRpcSuccess(1, { big: BigInt(1) } as unknown as Record<string, unknown>),
  );
  assert.equal(encoded, null);
  assert.equal(encodeJsonRpcFrame(createJsonRpcSuccess(1, circular)), null);
});

test("parseJsonRpcLine raises -32700 for malformed JSON", () => {
  assert.throws(
    () => parseJsonRpcLine('{"jsonrpc":"2.0"'),
    (error: unknown) =>
      error instanceof McpJsonRpcError &&
      error.code === MCP_JSONRPC_ERROR_CODES.PARSE_ERROR,
  );
  assert.equal(parseError("boom").code, -32700);
  // A JSON *value* that is not an object parses fine; envelope classification rejects it later.
  assert.equal(parseJsonRpcLine("null"), null);
});

test("classifyJsonRpcEnvelope separates requests, notifications, responses and invalid frames", () => {
  const request = classifyJsonRpcEnvelope({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/list",
    params: {},
  });
  assert.equal(request.kind, "request");

  const notification = classifyJsonRpcEnvelope({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notification.kind, "notification");

  // A client reply to a server request this server never made.
  assert.equal(
    classifyJsonRpcEnvelope({ jsonrpc: "2.0", id: 4, result: {} }).kind,
    "response",
  );
  assert.equal(
    classifyJsonRpcEnvelope({ jsonrpc: "2.0", id: 5, error: { code: 1, message: "x" } }).kind,
    "response",
  );

  const batch = classifyJsonRpcEnvelope([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
  assert.equal(batch.kind, "invalid");
  assert.equal(batch.kind === "invalid" ? batch.id : "n/a", null);

  const wrongVersion = classifyJsonRpcEnvelope({ jsonrpc: "1.0", id: 9, method: "ping" });
  assert.equal(wrongVersion.kind, "invalid");
  assert.equal(wrongVersion.kind === "invalid" ? wrongVersion.id : "n/a", 9);

  const nonStringMethod = classifyJsonRpcEnvelope({ jsonrpc: "2.0", id: 10, method: 12 });
  assert.equal(nonStringMethod.kind, "invalid");

  const arrayParams = classifyJsonRpcEnvelope({
    jsonrpc: "2.0",
    id: 11,
    method: "ping",
    params: [],
  });
  assert.equal(arrayParams.kind, "invalid");

  const nullId = classifyJsonRpcEnvelope({ jsonrpc: "2.0", id: null, method: "ping" });
  assert.equal(nullId.kind, "invalid");
  assert.equal(nullId.kind === "invalid" ? nullId.id : "n/a", null);

  assert.equal(classifyJsonRpcEnvelope(42).kind, "invalid");
  assert.equal(classifyJsonRpcEnvelope("hello").kind, "invalid");
});

test("JSON-RPC id guard accepts strings and finite numbers only", () => {
  assert.equal(isJsonRpcId("abc"), true);
  assert.equal(isJsonRpcId(0), true);
  assert.equal(isJsonRpcId(-1.5), true);
  assert.equal(isJsonRpcId(null), false);
  assert.equal(isJsonRpcId(Number.NaN), false);
  assert.equal(isJsonRpcId(Number.POSITIVE_INFINITY), false);
  assert.equal(isJsonRpcId({}), false);
});

test("error helpers carry the locked codes", () => {
  assert.equal(invalidRequest("x").code, MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST);
  assert.equal(methodNotFound("x").code, MCP_JSONRPC_ERROR_CODES.METHOD_NOT_FOUND);
  assert.equal(invalidParams("x").code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);
  assert.deepEqual(invalidParams("x", { a: 1 }).data, { a: 1 });

  const errorFrame = createJsonRpcError(null, -32700, "Parse error");
  assert.equal(errorFrame.jsonrpc, "2.0");
  assert.equal(errorFrame.id, null);
  assert.equal(errorFrame.error.code, -32700);
});
