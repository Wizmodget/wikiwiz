/**
 * `/api/wikiwiz/rpc` Fetch Dispatcher (`WOS-5`).
 *
 * A single owner-authenticated POST endpoint serves both transports
 * (`landmine-dsh-electron-ipc-vs-webserver-routes`):
 * - Web profiles reach it through `@deepseek-ai/dsh-host-webserver` HTTP.
 * - Electron Desktop reaches the identical handler through `createSharedFetchHandler('/api')` IPC.
 *
 * The dispatcher is transport-only: envelope parsing/validation, method routing, and locked
 * success/error envelopes. Owner authentication is enforced by DSH's shared fetch handler before
 * this function is invoked; when a peer is supplied we defensively re-check `principal.kind`.
 */

import type { DshConnectionPeer } from "../contracts/dsh-sdk.js";
import {
  createRpcErrorEnvelope,
  createRpcSuccessEnvelope,
  isWikiWizRpcMethod,
} from "../contracts/rpc.js";
import type { WikiWizRpcMethod, WikiWizRpcMethodMap } from "../contracts/rpc.js";
import { badRequest, scrubSecretsFromText, toRpcError } from "@wikiwiz/runtime";
import type { WikiWizHostService } from "@wikiwiz/runtime/contracts";

export type WikiWizRpcFetchHandler = (
  request: Request,
  peer?: DshConnectionPeer,
) => Promise<Response>;

export interface WikiWizRpcFetchHandlerOptions {
  /**
   * Test-only escape hatch for exercising the dispatcher without a DSH peer. Production always
   * keeps the owner check enabled.
   */
  readonly allowNonOwnerPeer?: boolean;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Creates the Fetch handler registered via
 * `ctx.connection.fetch.register({ path: '/api/wikiwiz/rpc', methods: ['POST'], requestBody: 'buffered', fetch })`.
 */
export function createWikiWizRpcFetchHandler(
  service: WikiWizHostService,
  options: WikiWizRpcFetchHandlerOptions = {},
): WikiWizRpcFetchHandler {
  return async (request, peer) => {
    const principalKind = peer?.principal?.kind;
    if (
      options.allowNonOwnerPeer !== true &&
      principalKind !== undefined &&
      principalKind !== "owner"
    ) {
      return jsonResponse(
        403,
        createRpcErrorEnvelope(
          null,
          "GOVERNANCE_VIOLATION",
          "WikiWiz RPC requires an owner-authenticated connection.",
        ),
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(
        400,
        createRpcErrorEnvelope(null, "BAD_REQUEST", "Invalid JSON body in /api/wikiwiz/rpc request."),
      );
    }

    if (!isPlainObject(body)) {
      return jsonResponse(
        400,
        createRpcErrorEnvelope(null, "BAD_REQUEST", "RPC request body must be a JSON object."),
      );
    }

    const requestId = typeof body.id === "string" && body.id.length > 0 ? body.id : null;
    if (requestId === null) {
      return jsonResponse(
        400,
        createRpcErrorEnvelope(null, "BAD_REQUEST", "RPC request must include a non-empty string id."),
      );
    }

    const method = typeof body.method === "string" ? body.method : "";
    if (method.length === 0) {
      return jsonResponse(
        400,
        createRpcErrorEnvelope(requestId, "BAD_REQUEST", "RPC request must include a string method."),
      );
    }
    if (!isWikiWizRpcMethod(method)) {
      return jsonResponse(
        404,
        createRpcErrorEnvelope(requestId, "UNKNOWN_METHOD", `Unknown WikiWiz RPC method: ${method}`),
      );
    }

    let params: unknown = body.params;
    if (params === undefined) {
      params = {};
    }
    if (!isPlainObject(params)) {
      return jsonResponse(
        400,
        createRpcErrorEnvelope(
          requestId,
          "VALIDATION_ERROR",
          "RPC request `params` must be a JSON object.",
        ),
      );
    }

    const handler = service[method as WikiWizRpcMethod] as (
      params: WikiWizRpcMethodMap[WikiWizRpcMethod]["params"],
      context: { readonly signal?: AbortSignal },
    ) =>
      | WikiWizRpcMethodMap[WikiWizRpcMethod]["result"]
      | Promise<WikiWizRpcMethodMap[WikiWizRpcMethod]["result"]>;

    const maybeSecret =
      method === "ai.saveApiKey" && typeof params.apiKey === "string"
        ? params.apiKey
        : null;

    try {
      const result = await handler(
        params as WikiWizRpcMethodMap[WikiWizRpcMethod]["params"],
        { signal: request.signal },
      );
      // The handler erased the per-method generic, so bind the envelope to the method union.
      return jsonResponse(200, createRpcSuccessEnvelope<WikiWizRpcMethod>(requestId, result));
    } catch (error) {
      const normalized = toRpcError(error);
      const safeMessage =
        maybeSecret !== null
          ? scrubSecretsFromText(normalized.payload.message, [maybeSecret])
          : normalized.payload.message;
      if (normalized.aborted) {
        return jsonResponse(
          normalized.status,
          createRpcErrorEnvelope(requestId, normalized.payload.code, safeMessage),
        );
      }
      return jsonResponse(
        normalized.status,
        createRpcErrorEnvelope(
          requestId,
          normalized.payload.code,
          safeMessage,
          normalized.payload.details,
        ),
      );
    }
  };
}

/** Convenience validator reused by tools/tests to reject non-object RPC params early. */
export function requireObjectParams(params: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(params)) {
    throw badRequest(`${label} must be a JSON object.`);
  }
  return params;
}
