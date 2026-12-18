/**
 * Dual-Transport RPC Client Offline Tests (`D013`, `WOS-88`).
 *
 * Covers `createFetchRpcClient` (DSH Web/Electron IPC), `createPostMessageRpcClient` (Code-OSS
 * Webviews / MCP Apps frames), and `createWikiWizRpcClient({ transport })` (any host), including
 * request/response correlation, timeout, `AbortSignal` cancellation, and error hydration into
 * `WikiWizRpcClientError`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS,
  WikiWizRpcClientError,
} from "../src/contracts.js";
import type {
  WikiWizPostMessageBridge,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizRpcTransport,
} from "../src/contracts.js";
import {
  createFetchRpcClient,
  createPostMessageRpcClient,
  createWikiWizRpcClient,
} from "../src/index.js";

const NODES_RESULT = {
  nodes: [],
  total: 0,
  scopes: [],
} as unknown as { readonly nodes: readonly never[] };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface RecordedFetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

function createFetchStub(
  handler: (request: WikiWizRpcRequest, call: RecordedFetchCall) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: RecordedFetchCall[] } {
  const calls: RecordedFetchCall[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as WikiWizRpcRequest;
    const call = { url, init: init ?? {} };
    calls.push(call);
    return handler(body, call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

test("createFetchRpcClient unwraps a success envelope and stays document-relative", async () => {
  const { fetchImpl, calls } = createFetchStub((request) => {
    if (request.method === "workspace.status") {
      return jsonResponse({
        ok: true,
        id: request.id,
        result: {
          activeScopeMode: "single",
          currentWorkspace: {
            workspaceId: "w",
            name: "w",
            workspacePath: "/w",
            nodeCount: 0,
            proposalCount: 0,
            canonicalRef: "refs/heads/main",
          },
          availableWorkspaces: [],
        },
      });
    }
    return jsonResponse({ ok: true, id: request.id, result: NODES_RESULT });
  });
  const client = createFetchRpcClient({ fetchImpl });

  const status = await client.workspaceStatus();
  assert.equal(status.activeScopeMode, "single");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "api/wikiwiz/rpc", "endpoint must stay document-relative");
  assert.equal(calls[0]?.url.startsWith("/"), false);
  assert.equal(calls[0]?.init.method, "POST");
  assert.match(String(calls[0]?.init.headers && JSON.stringify(calls[0].init.headers)), /application\/json/u);
});

test("createFetchRpcClient rejects a leading-slash endpoint (subpath proxy + Electron IPC)", () => {
  assert.throws(
    () => createFetchRpcClient({ endpoint: "/api/wikiwiz/rpc" }),
    (error: unknown) =>
      error instanceof WikiWizRpcClientError && error.code === "BAD_REQUEST",
  );
});

test("createFetchRpcClient hydrates an error envelope into WikiWizRpcClientError", async () => {
  const { fetchImpl } = createFetchStub((request) =>
    jsonResponse(
      {
        ok: false,
        id: request.id,
        error: { code: "GOVERNANCE_VIOLATION", message: "Read-only peer node", details: { n: 1 } },
      },
      403,
    ),
  );
  const client = createFetchRpcClient({ fetchImpl });
  await assert.rejects(
    () => client.getNode({ nodeId: "D001" }),
    (error: unknown) => {
      assert.ok(error instanceof WikiWizRpcClientError);
      assert.equal(error.code, "GOVERNANCE_VIOLATION");
      assert.equal(error.status, 403);
      assert.equal(error.message, "Read-only peer node");
      assert.deepEqual(error.details, { n: 1 });
      return true;
    },
  );
});

test("createFetchRpcClient reports non-JSON bodies and aborts as INTERNAL_ERROR", async () => {
  const nonJson = createFetchStub(() => new Response("<html>proxy error</html>", { status: 502 }));
  await assert.rejects(
    () => createFetchRpcClient({ fetchImpl: nonJson.fetchImpl }).listNodes(),
    (error: unknown) =>
      error instanceof WikiWizRpcClientError &&
      error.code === "INTERNAL_ERROR" &&
      error.status === 502,
  );

  const aborted = createFetchStub(() => {
    const abortError = new Error("The operation was aborted.");
    abortError.name = "AbortError";
    throw abortError;
  });
  await assert.rejects(
    () => createFetchRpcClient({ fetchImpl: aborted.fetchImpl }).listNodes(),
    (error: unknown) =>
      error instanceof WikiWizRpcClientError &&
      error.code === "INTERNAL_ERROR" &&
      (error.details as { aborted?: boolean } | undefined)?.aborted === true,
  );
});

interface LoopbackBridge extends WikiWizPostMessageBridge {
  readonly sent: Array<{ type: string; request: WikiWizRpcRequest }>;
  respond(response: WikiWizRpcResponse): void;
  listenerCount(): number;
}

function createLoopbackBridge(): LoopbackBridge {
  const listeners = new Set<(message: unknown) => void>();
  const sent: Array<{ type: string; request: WikiWizRpcRequest }> = [];
  return {
    sent,
    postMessage(message: unknown) {
      sent.push(message as { type: string; request: WikiWizRpcRequest });
    },
    subscribe(listener: (message: unknown) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    respond(response: WikiWizRpcResponse) {
      for (const listener of [...listeners]) {
        listener({ type: "ww:rpc-response", response });
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

test("createPostMessageRpcClient correlates by request id over the locked WW envelopes", async () => {
  const bridge = createLoopbackBridge();
  const client = createPostMessageRpcClient(bridge);

  const pending = client.workspaceStatus();
  assert.equal(bridge.sent.length, 1);
  assert.equal(bridge.sent[0]?.type, "ww:rpc-request");
  const requestId = bridge.sent[0]?.request.id as string;
  assert.match(requestId, /^ww-pm-\d+$/u);

  // An unrelated id must never resolve the pending call.
  bridge.respond({ ok: true, id: "someone-else", result: NODES_RESULT as never } as never);
  bridge.respond({
    ok: true,
    id: requestId,
    result: {
      activeScopeMode: "single",
      currentWorkspace: {
        workspaceId: "w",
        name: "w",
        workspacePath: "/w",
        nodeCount: 0,
        proposalCount: 0,
        canonicalRef: "refs/heads/main",
      },
      availableWorkspaces: [],
    },
  } as never);

  const status = await pending;
  assert.equal(status.activeScopeMode, "single");
  assert.equal(
    bridge.listenerCount(),
    1,
    "exactly one bridge subscription regardless of request count",
  );
});

test("createPostMessageRpcClient hydrates host errors and times out silent hosts", async () => {
  const bridge = createLoopbackBridge();
  const client = createPostMessageRpcClient(bridge, { timeoutMs: 10 });

  const failing = client.listNodes();
  bridge.respond({
    ok: false,
    id: (bridge.sent[0]?.request.id as string) ?? null,
    error: { code: "NOT_FOUND", message: "no such node" },
  } as never);
  await assert.rejects(
    () => failing,
    (error: unknown) =>
      error instanceof WikiWizRpcClientError && error.code === "NOT_FOUND",
  );

  await assert.rejects(
    () => client.listNodes(),
    (error: unknown) =>
      error instanceof WikiWizRpcClientError &&
      error.code === "INTERNAL_ERROR" &&
      /timed out after 10ms/u.test(error.message),
  );
});

test("createPostMessageRpcClient honours AbortSignal and defaults to a 30s timeout", async () => {
  const bridge = createLoopbackBridge();
  const client = createPostMessageRpcClient(bridge);

  const controller = new AbortController();
  const pending = client.listNodes({}, { signal: controller.signal });
  controller.abort();
  await assert.rejects(
    () => pending,
    (error: unknown) =>
      error instanceof WikiWizRpcClientError &&
      (error.details as { aborted?: boolean } | undefined)?.aborted === true,
  );

  // A pre-aborted signal rejects without ever reaching the bridge.
  const sentBefore = bridge.sent.length;
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () => client.listNodes({}, { signal: preAborted.signal }),
    (error: unknown) => error instanceof WikiWizRpcClientError,
  );
  assert.equal(bridge.sent.length, sentBefore, "a pre-aborted call must not post to the host");

  assert.equal(DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS, 30_000);
});

test("createPostMessageRpcClient dispose detaches the bridge and rejects in-flight calls", async () => {
  const bridge = createLoopbackBridge();
  const client = createPostMessageRpcClient(bridge);
  const pending = client.listNodes();
  const disposer = (client as unknown as { dispose?: () => void }).dispose;
  assert.equal(typeof disposer, "function");
  disposer?.();
  await assert.rejects(
    () => pending,
    (error: unknown) =>
      error instanceof WikiWizRpcClientError &&
      (error.details as { disposed?: boolean } | undefined)?.disposed === true,
  );
  assert.equal(bridge.listenerCount(), 0);
});

test("createWikiWizRpcClient delegates to an arbitrary transport", async () => {
  const seen: string[] = [];
  const transport: WikiWizRpcTransport = {
    async send(request) {
      seen.push(request.method);
      return { ok: true, id: request.id, result: NODES_RESULT } as never;
    },
  };
  const client = createWikiWizRpcClient({ transport, createRequestId: () => "fixed-1" });
  const result = await client.listNodes();
  assert.deepEqual(result, NODES_RESULT);
  assert.deepEqual(seen, ["nodes.list"]);

  assert.throws(
    () => createWikiWizRpcClient({ transport: {} as never }),
    (error: unknown) => error instanceof WikiWizRpcClientError,
  );
});

test("WOS-116 RPC helpers forward configurePlanning, registerWorkspace, checkUpdate, and updateAppSettings", async () => {
  const seen: Array<{ readonly method: string; readonly params: unknown }> = [];
  const transport: WikiWizRpcTransport = {
    async send(request) {
      seen.push({ method: request.method, params: request.params });
      return { ok: true, id: request.id, result: { ok: true } } as never;
    },
  };
  const client = createWikiWizRpcClient({ transport, createRequestId: () => "wos-116" });

  await client.configurePlanning?.({
    workspacePath: "/proj/a",
    planning: { mode: "external-tracker", preset: "linear", trackerLabel: "Linear", uriSchemes: ["linear"] },
  });
  await client.registerWorkspace?.({ workspacePath: "/proj/b", name: "Project B", siloId: "work" });
  await client.checkUpdate?.({ force: true });
  await client.updateAppSettings?.({ updateCheckEnabled: false });

  assert.deepEqual(
    seen.map((entry) => entry.method),
    [
      "workspace.configurePlanning",
      "workspace.register",
      "app.checkUpdate",
      "app.updateSettings",
    ],
  );
  assert.deepEqual(seen[0]?.params, {
    workspacePath: "/proj/a",
    planning: { mode: "external-tracker", preset: "linear", trackerLabel: "Linear", uriSchemes: ["linear"] },
  });
  assert.deepEqual(seen[1]?.params, { workspacePath: "/proj/b", name: "Project B", siloId: "work" });
  assert.deepEqual(seen[2]?.params, { force: true });
  assert.deepEqual(seen[3]?.params, { updateCheckEnabled: false });
});
