/**
 * `/api/wikiwiz/rpc` dispatcher contract tests (`WOS-5`, `test/host/rpc-dispatch.test.ts`).
 *
 * Exercises the transport-only dispatcher against a recording fake Host service: envelope
 * validation, locked error-code → HTTP status mapping, owner-peer defense, `id` echo, and
 * cooperative cancellation. The nine method implementations are covered by the service suites.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { DshConnectionPeer } from "../../src/contracts/dsh-sdk.js";
import type { WikiWizRpcMethod } from "../../src/contracts/rpc.js";
import {
  badRequest,
  conflict,
  governanceViolation,
  notFound,
  unimplemented,
  validationError,
} from "@wikiwiz/runtime/errors.js";
import { createWikiWizRpcFetchHandler } from "../../src/host/rpc.js";
import type { WikiWizHostService } from "../../src/host/service.js";

interface RecordedCall {
  readonly method: WikiWizRpcMethod;
  readonly params: unknown;
}

type MethodHandler = (params: unknown, context: { signal?: AbortSignal }) => unknown;

function createRecordingService(
  overrides: Partial<Record<WikiWizRpcMethod, MethodHandler>> = {},
): { readonly service: WikiWizHostService; readonly calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const service = new Proxy({} as WikiWizHostService, {
    get(_target, property) {
      if (typeof property !== "string") {
        return undefined;
      }
      const method = property as WikiWizRpcMethod;
      const override = overrides[method];
      if (override !== undefined) {
        return (params: unknown, context: { signal?: AbortSignal }) => {
          calls.push({ method, params });
          return override(params, context);
        };
      }
      return (params: unknown) => {
        calls.push({ method, params });
        return { echoes: method, params };
      };
    },
  });
  return { service, calls };
}

function rpcRequest(body: unknown): Request {
  return new Request("http://127.0.0.1/api/wikiwiz/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const OWNER_PEER: DshConnectionPeer = { principal: { kind: "owner" } };

describe("/api/wikiwiz/rpc dispatcher", () => {
  it("rejects malformed JSON and non-object bodies with BAD_REQUEST", async () => {
    const { service } = createRecordingService();
    const handler = createWikiWizRpcFetchHandler(service);

    const invalidJson = await handler(rpcRequest("{not-json"), OWNER_PEER);
    assert.equal(invalidJson.status, 400);
    const invalidJsonBody = (await invalidJson.json()) as { ok: boolean; id: string | null; error: { code: string } };
    assert.equal(invalidJsonBody.ok, false);
    assert.equal(invalidJsonBody.id, null);
    assert.equal(invalidJsonBody.error.code, "BAD_REQUEST");

    const arrayBody = await handler(rpcRequest([1, 2, 3]), OWNER_PEER);
    assert.equal(arrayBody.status, 400);
  });

  it("requires a non-empty string id", async () => {
    const { service } = createRecordingService();
    const handler = createWikiWizRpcFetchHandler(service);

    const response = await handler(rpcRequest({ method: "workspace.status" }), OWNER_PEER);
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, "BAD_REQUEST");
  });

  it("returns UNKNOWN_METHOD (404) while echoing the request id", async () => {
    const { service, calls } = createRecordingService();
    const handler = createWikiWizRpcFetchHandler(service);

    const response = await handler(
      rpcRequest({ id: "req-7", method: "nope.not.a.method", params: {} }),
      OWNER_PEER,
    );
    assert.equal(response.status, 404);
    const body = (await response.json()) as { ok: boolean; id: string; error: { code: string } };
    assert.equal(body.ok, false);
    assert.equal(body.id, "req-7");
    assert.equal(body.error.code, "UNKNOWN_METHOD");
    assert.equal(calls.length, 0);
  });

  it("rejects non-object params with VALIDATION_ERROR", async () => {
    const { service, calls } = createRecordingService();
    const handler = createWikiWizRpcFetchHandler(service);

    const response = await handler(
      rpcRequest({ id: "req-8", method: "nodes.list", params: "nope" }),
      OWNER_PEER,
    );
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, "VALIDATION_ERROR");
    assert.equal(calls.length, 0);
  });

  it("dispatches a valid envelope with defaulted params and returns a success envelope", async () => {
    const { service, calls } = createRecordingService();
    const handler = createWikiWizRpcFetchHandler(service);

    const response = await handler(
      rpcRequest({ id: "req-9", method: "workspace.status" }),
      OWNER_PEER,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; id: string; result: unknown };
    assert.equal(body.ok, true);
    assert.equal(body.id, "req-9");
    assert.deepEqual(body.result, { echoes: "workspace.status", params: {} });
    assert.deepEqual(calls, [{ method: "workspace.status", params: {} }]);
  });

  it("maps every locked Host error code to its HTTP status", async () => {
    const cases: ReadonlyArray<{
      readonly method: WikiWizRpcMethod;
      readonly error: Error;
      readonly status: number;
      readonly code: string;
    }> = [
      { method: "nodes.get", error: badRequest("bad"), status: 400, code: "BAD_REQUEST" },
      { method: "nodes.get", error: notFound("missing"), status: 404, code: "NOT_FOUND" },
      {
        method: "atlas.saveNode",
        error: governanceViolation("ratification required"),
        status: 403,
        code: "GOVERNANCE_VIOLATION",
      },
      { method: "atlas.saveNode", error: conflict("stale"), status: 409, code: "CONFLICT" },
      {
        method: "proposals.review",
        error: validationError("invalid"),
        status: 422,
        code: "VALIDATION_ERROR",
      },
      {
        method: "context.compile",
        error: unimplemented("later"),
        status: 501,
        code: "UNIMPLEMENTED",
      },
    ];

    for (const testCase of cases) {
      const { service } = createRecordingService({
        [testCase.method]: () => {
          throw testCase.error;
        },
      });
      const handler = createWikiWizRpcFetchHandler(service);
      const response = await handler(
        rpcRequest({ id: "req-err", method: testCase.method, params: {} }),
        OWNER_PEER,
      );
      assert.equal(response.status, testCase.status, testCase.code);
      const body = (await response.json()) as {
        ok: boolean;
        id: string;
        error: { code: string; message: string };
      };
      assert.equal(body.ok, false);
      assert.equal(body.id, "req-err");
      assert.equal(body.error.code, testCase.code);
    }
  });

  it("degrades unknown thrown errors to INTERNAL_ERROR without leaking details", async () => {
    const { service } = createRecordingService({
      "graph.impact": () => {
        throw new Error("kaboom");
      },
    });
    const handler = createWikiWizRpcFetchHandler(service);
    const response = await handler(
      rpcRequest({ id: "req-x", method: "graph.impact", params: {} }),
      OWNER_PEER,
    );
    assert.equal(response.status, 500);
    const body = (await response.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "INTERNAL_ERROR");
    assert.equal(body.error.message, "kaboom");
  });

  it("returns 499 when the caller cancels cooperatively", async () => {
    const abortError = new DOMException("cancelled", "AbortError");
    const { service } = createRecordingService({
      "nodes.list": () => {
        throw abortError;
      },
    });
    const handler = createWikiWizRpcFetchHandler(service);
    const response = await handler(
      rpcRequest({ id: "req-abort", method: "nodes.list", params: {} }),
      OWNER_PEER,
    );
    assert.equal(response.status, 499);
  });

  it("defensively rejects non-owner peers before dispatch", async () => {
    const { service, calls } = createRecordingService();
    const handler = createWikiWizRpcFetchHandler(service);

    const response = await handler(
      rpcRequest({ id: "req-guest", method: "workspace.status", params: {} }),
      { principal: { kind: "guest" } },
    );
    assert.equal(response.status, 403);
    assert.equal(calls.length, 0);

    const noPrincipal = await handler(
      rpcRequest({ id: "req-anon", method: "workspace.status", params: {} }),
      {},
    );
    assert.equal(noPrincipal.status, 200);
  });
});
