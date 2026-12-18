/**
 * Newline-delimited JSON-RPC 2.0 framing (`D013`, `WOS-90`).
 *
 * MCP-stdio is one UTF-8 JSON-RPC 2.0 message per line. Framing is deliberately hostile-tolerant in
 * exactly one direction: a malformed line must produce a `-32700` error frame rather than crash the
 * server, because a broken client cannot recover from a dead process.
 *
 * This module owns **encoding and envelope validation only**. Method dispatch lives in
 * `server.ts`, so the same frames can be driven from a spawned `node` child process, an in-memory
 * `Readable`/`Writable` pair, or a test harness with zero I/O differences.
 */

import { JSONRPC_VERSION, MCP_JSONRPC_ERROR_CODES } from "./contracts.js";
import type {
  JsonRpcId,
  JsonRpcMessage,
  JsonRpcRequest,
  JsonRpcResponse,
} from "./contracts.js";

/** A JSON-RPC-level failure the dispatcher must surface as an error frame. */
export class McpJsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "McpJsonRpcError";
    this.code = code;
    if (data !== undefined) {
      this.data = data;
    }
  }
}

export function parseError(detail?: string): McpJsonRpcError {
  return new McpJsonRpcError(
    MCP_JSONRPC_ERROR_CODES.PARSE_ERROR,
    detail === undefined ? "Parse error" : `Parse error: ${detail}`,
  );
}

export function invalidRequest(detail: string): McpJsonRpcError {
  return new McpJsonRpcError(MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST, `Invalid Request: ${detail}`);
}

export function methodNotFound(method: string): McpJsonRpcError {
  return new McpJsonRpcError(
    MCP_JSONRPC_ERROR_CODES.METHOD_NOT_FOUND,
    `Method not found: ${method}`,
  );
}

export function invalidParams(detail: string, data?: unknown): McpJsonRpcError {
  return new McpJsonRpcError(
    MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS,
    `Invalid params: ${detail}`,
    data,
  );
}

export function internalError(detail: string, data?: unknown): McpJsonRpcError {
  return new McpJsonRpcError(
    MCP_JSONRPC_ERROR_CODES.INTERNAL_ERROR,
    `Internal error: ${detail}`,
    data,
  );
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `true` for a JSON-RPC id that can be echoed back (`string` or finite `number`, never `null`). */
export function isJsonRpcId(value: unknown): value is JsonRpcId {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/**
 * Classifies one already-parsed line.
 *
 * - `request` — carries `method` + a usable `id`; a response frame is owed.
 * - `notification` — carries `method` and **no** `id`; no response frame is ever written.
 * - `response` — a client-authored reply to a server request (this server never sends one, so it is
 *   silently ignored rather than answered with a confusing error).
 * - `invalid` — anything else, with the id to echo when one is recoverable.
 */
export type JsonRpcEnvelope =
  | { readonly kind: "request"; readonly request: JsonRpcRequest }
  | { readonly kind: "notification"; readonly method: string; readonly params: unknown }
  | { readonly kind: "response" }
  | { readonly kind: "invalid"; readonly id: JsonRpcId | null; readonly detail: string };

/** Validates the JSON-RPC 2.0 envelope of one parsed message (no method semantics yet). */
export function classifyJsonRpcEnvelope(raw: unknown): JsonRpcEnvelope {
  if (Array.isArray(raw)) {
    // MCP-stdio has no batch semantics; a batch would otherwise be answered with an array frame
    // that no client correlates.
    return { kind: "invalid", id: null, detail: "batch requests are not supported" };
  }
  if (!isPlainObject(raw)) {
    return { kind: "invalid", id: null, detail: "message must be a JSON object" };
  }
  const rawId = raw["id"];
  const recoverableId = isJsonRpcId(rawId) ? rawId : null;
  if (raw["jsonrpc"] !== JSONRPC_VERSION) {
    return {
      kind: "invalid",
      id: recoverableId,
      detail: `"jsonrpc" must be the string "2.0"`,
    };
  }

  const hasMethod = "method" in raw;
  const hasId = "id" in raw;

  if (hasMethod) {
    const method = raw["method"];
    if (typeof method !== "string" || method.trim().length === 0) {
      return { kind: "invalid", id: recoverableId, detail: `"method" must be a non-empty string` };
    }
    const params = raw["params"];
    if (params !== undefined && !isPlainObject(params)) {
      return {
        kind: "invalid",
        id: recoverableId,
        detail: `"params" must be an object when present`,
      };
    }
    if (!hasId) {
      return { kind: "notification", method, params: params ?? {} };
    }
    if (!isJsonRpcId(rawId)) {
      return {
        kind: "invalid",
        id: null,
        detail: `"id" must be a string or a finite number`,
      };
    }
    return {
      kind: "request",
      request: {
        jsonrpc: JSONRPC_VERSION,
        id: rawId,
        method,
        ...(params !== undefined ? { params: params as Readonly<Record<string, unknown>> } : {}),
      },
    };
  }

  if (hasId && ("result" in raw || "error" in raw)) {
    return { kind: "response" };
  }

  return {
    kind: "invalid",
    id: recoverableId,
    detail: `message carries neither "method" nor a response payload`,
  };
}

/** Parses one line into a JSON-RPC message, throwing a `-32700` frame on malformed JSON. */
export function parseJsonRpcLine(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch (error) {
    throw parseError(error instanceof Error ? error.message : String(error));
  }
}

/** Serializes one response (or error) frame as a single newline-terminated UTF-8 line. */
export function encodeJsonRpcFrame(message: JsonRpcResponse): string | null {
  try {
    const serialized = JSON.stringify(message);
    return serialized === undefined ? null : `${serialized}\n`;
  } catch {
    // A response that cannot be serialized must never take the process down; the caller degrades to
    // a plain `-32603` frame built from primitives.
    return null;
  }
}

/** Serializes any JSON-RPC message (`request` / `notification` / `response`) as one frame. */
export function encodeJsonRpcMessage(message: JsonRpcMessage): string | null {
  try {
    const serialized = JSON.stringify(message);
    return serialized === undefined ? null : `${serialized}\n`;
  } catch {
    return null;
  }
}
