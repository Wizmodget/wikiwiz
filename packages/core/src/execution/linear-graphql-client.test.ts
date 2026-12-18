/**
 * Offline unit tests for the injected Linear GraphQL transport seam (`WOS-17`).
 *
 * Covers the offline-first contract from
 * `wiki/architecture/arch-federated-context-and-execution-seam.md` §3: envelope
 * normalization, loud `LinearGraphQLError` diagnostics, bounded pagination knobs, abort
 * propagation, credential resolution precedence, and the live `fetch` transport (exercised
 * with a fake `fetchImpl`, never real network).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEFAULT_LINEAR_ENDPOINT,
  DEFAULT_LINEAR_MAX_PAGES,
  DEFAULT_LINEAR_PAGE_SIZE,
  LinearGraphQLError,
  MAX_LINEAR_MAX_PAGES,
  MAX_LINEAR_PAGE_SIZE,
  abortSignalError,
  createFetchLinearGraphQLTransport,
  createLinearGraphQLClient,
  resolveLinearApiKey,
  throwIfAborted,
} from "./linear-graphql-client.js";
import type {
  LinearGraphQLRequest,
  LinearGraphQLTransport,
} from "./linear-graphql-client.js";

interface TransportCall {
  readonly request: LinearGraphQLRequest;
  readonly signal: AbortSignal | undefined;
}

function recordingTransport(
  respond: (request: LinearGraphQLRequest) => unknown,
): { readonly calls: TransportCall[]; readonly transport: LinearGraphQLTransport } {
  const calls: TransportCall[] = [];
  return {
    calls,
    transport: {
      async execute(request, options) {
        calls.push({ request, signal: options?.signal });
        return respond(request);
      },
    },
  };
}

/** Runs `body` with `LINEAR_API_KEY` temporarily removed, restoring the ambient value after. */
function withNoAmbientLinearKey(body: () => void): void {
  const hadKey = Object.hasOwn(process.env, "LINEAR_API_KEY");
  const previous = process.env["LINEAR_API_KEY"];
  delete process.env["LINEAR_API_KEY"];
  try {
    body();
  } finally {
    if (hadKey && previous !== undefined) {
      process.env["LINEAR_API_KEY"] = previous;
    } else {
      delete process.env["LINEAR_API_KEY"];
    }
  }
}

test("client defaults and clamps page size / max pages into Linear's connection bounds", () => {
  const defaults = createLinearGraphQLClient({ transport: recordingTransport(() => ({ data: {} })).transport });
  assert.equal(defaults.pageSize, DEFAULT_LINEAR_PAGE_SIZE);
  assert.equal(defaults.maxPages, DEFAULT_LINEAR_MAX_PAGES);

  const clampedLow = createLinearGraphQLClient({
    transport: recordingTransport(() => ({ data: {} })).transport,
    pageSize: 0,
    maxPages: -4,
  });
  assert.equal(clampedLow.pageSize, 1);
  assert.equal(clampedLow.maxPages, 1);

  const clampedHigh = createLinearGraphQLClient({
    transport: recordingTransport(() => ({ data: {} })).transport,
    pageSize: 100_000,
    maxPages: 10_000,
  });
  assert.equal(clampedHigh.pageSize, MAX_LINEAR_PAGE_SIZE);
  assert.equal(clampedHigh.maxPages, MAX_LINEAR_MAX_PAGES);

  const fractional = createLinearGraphQLClient({
    transport: recordingTransport(() => ({ data: {} })).transport,
    pageSize: 12.9,
  });
  assert.equal(fractional.pageSize, 12);
});

test("client unwraps `data` and forwards operation, query, variables and signal", async () => {
  const recorder = recordingTransport(() => ({ data: { issues: { nodes: [] } } }));
  const client = createLinearGraphQLClient({ transport: recorder.transport });
  const controller = new AbortController();
  const data = await client.execute<{ issues: { nodes: unknown[] } }>(
    "ResolveLinearIssues",
    "query ResolveLinearIssues { issues { nodes { id } } }",
    { first: 5 },
    { signal: controller.signal },
  );
  assert.deepEqual(data, { issues: { nodes: [] } });
  assert.equal(recorder.calls.length, 1);
  const call = recorder.calls[0];
  assert.ok(call);
  assert.equal(call.request.operation, "ResolveLinearIssues");
  assert.equal(call.request.variables["first"], 5);
  assert.equal(call.signal, controller.signal);
});

test("client defaults missing variables to an empty object", async () => {
  const recorder = recordingTransport(() => ({ data: { ok: true } }));
  const client = createLinearGraphQLClient({ transport: recorder.transport });
  await client.execute("Noop", "query Noop { ok }");
  assert.deepEqual(recorder.calls[0]?.request.variables, {});
});

test("GraphQL `errors` envelopes surface as LinearGraphQLError naming the operation", async () => {
  const client = createLinearGraphQLClient({
    transport: recordingTransport(() => ({
      errors: [{ message: "Entity not found", path: ["issues", 0], extensions: { code: "NOT_FOUND" } }],
    })).transport,
  });
  await assert.rejects(
    () => client.execute("ResolveLinearIssues", "query { issues { nodes { id } } }"),
    (error: unknown) => {
      assert.ok(error instanceof LinearGraphQLError);
      assert.equal(error.name, "LinearGraphQLError");
      assert.equal(error.operation, "ResolveLinearIssues");
      assert.match(error.message, /Entity not found/);
      assert.equal(error.errors?.length, 1);
      assert.equal(error.errors?.[0]?.extensions?.["code"], "NOT_FOUND");
      return true;
    },
  );
});

test("malformed envelopes and missing `data` throw instead of returning undefined", async () => {
  for (const envelope of [null, 42, "envelope", [], {}, { data: null }]) {
    const client = createLinearGraphQLClient({
      transport: recordingTransport(() => envelope).transport,
    });
    await assert.rejects(
      () => client.execute("Malformed", "query { ok }"),
      (error: unknown) => error instanceof LinearGraphQLError && error.operation === "Malformed",
    );
  }
});

test("blank operation or query names throw before touching the transport", async () => {
  const recorder = recordingTransport(() => ({ data: {} }));
  const client = createLinearGraphQLClient({ transport: recorder.transport });
  await assert.rejects(() => client.execute("", "query { ok }"), LinearGraphQLError);
  await assert.rejects(() => client.execute("Noop", "   "), LinearGraphQLError);
  assert.equal(recorder.calls.length, 0);
});

test("an already-aborted signal prevents any transport dispatch", async () => {
  const recorder = recordingTransport(() => ({ data: {} }));
  const client = createLinearGraphQLClient({ transport: recorder.transport });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => client.execute("Noop", "query { ok }", {}, { signal: controller.signal }),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
  assert.equal(recorder.calls.length, 0);
});

test("a signal tripped during dispatch surfaces as AbortError, not a partial result", async () => {
  const controller = new AbortController();
  const client = createLinearGraphQLClient({
    transport: {
      async execute() {
        controller.abort();
        return { data: { ok: true } };
      },
    },
  });
  await assert.rejects(
    () => client.execute("Noop", "query { ok }", {}, { signal: controller.signal }),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
});

test("abort helpers normalize non-Error abort reasons", () => {
  const controller = new AbortController();
  assert.doesNotThrow(() => throwIfAborted(controller.signal));
  controller.abort("plain string reason");
  const normalized = abortSignalError(controller.signal);
  assert.ok(normalized instanceof Error);
  assert.equal(normalized.name, "AbortError");
  assert.throws(() => throwIfAborted(controller.signal));
});

test("resolveLinearApiKey precedence: explicit option > process.env > dotenv file", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos17-env-"));
  const envFilePath = path.join(tempDir, ".env");
  fs.writeFileSync(
    envFilePath,
    "# comment\nexport LINEAR_API_KEY='from-dotenv-file'\nOTHER=ignored\n",
    "utf8",
  );
  try {
    withNoAmbientLinearKey(() => {
      assert.equal(
        resolveLinearApiKey({ apiKey: "  explicit-key  ", envFilePath }),
        "explicit-key",
      );
      process.env["LINEAR_API_KEY"] = "from-process-env";
      try {
        assert.equal(resolveLinearApiKey({ envFilePath }), "from-process-env");
      } finally {
        delete process.env["LINEAR_API_KEY"];
      }
      assert.equal(resolveLinearApiKey({ envFilePath }), "from-dotenv-file");
      assert.throws(
        () => resolveLinearApiKey({ envFilePath: path.join(tempDir, "missing.env") }),
        (error: unknown) =>
          error instanceof LinearGraphQLError &&
          error.operation === "resolveLinearApiKey" &&
          /LINEAR_API_KEY/.test(error.message),
      );
    });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("live fetch transport never fires without credentials", async () => {
  let fetchCalls = 0;
  const fetchImpl = (async () => {
    fetchCalls += 1;
    return new Response("{}");
  }) as unknown as typeof fetch;
  const transport = createFetchLinearGraphQLTransport({
    fetchImpl,
    envFilePath: path.join(os.tmpdir(), "wos17-definitely-missing.env"),
  });
  await withNoAmbientLinearKeyAsync(async () => {
    await assert.rejects(
      () => transport.execute({ operation: "Live", query: "query { ok }", variables: {} }),
      (error: unknown) => error instanceof LinearGraphQLError && /LINEAR_API_KEY/.test(error.message),
    );
  });
  assert.equal(fetchCalls, 0);
});

async function withNoAmbientLinearKeyAsync(body: () => Promise<void>): Promise<void> {
  const hadKey = Object.hasOwn(process.env, "LINEAR_API_KEY");
  const previous = process.env["LINEAR_API_KEY"];
  delete process.env["LINEAR_API_KEY"];
  try {
    await body();
  } finally {
    if (hadKey && previous !== undefined) {
      process.env["LINEAR_API_KEY"] = previous;
    } else {
      delete process.env["LINEAR_API_KEY"];
    }
  }
}

test("live fetch transport posts the operation with auth and parses the envelope", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ data: { ok: true } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const transport = createFetchLinearGraphQLTransport({
    fetchImpl,
    apiKey: "live-test-key",
    endpoint: "https://example.test/graphql",
  });
  const envelope = await transport.execute({
    operation: "LiveProbe",
    query: "query LiveProbe { ok }",
    variables: { first: 1 },
  });
  assert.deepEqual(envelope, { data: { ok: true } });
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.ok(request);
  assert.equal(request.url, "https://example.test/graphql");
  assert.equal(request.init.method, "POST");
  const headers = request.init.headers as Record<string, string>;
  assert.equal(headers["authorization"], "live-test-key");
  assert.equal(
    request.init.body,
    JSON.stringify({ query: "query LiveProbe { ok }", variables: { first: 1 } }),
  );
});

test("live fetch transport maps HTTP failures and non-JSON bodies to LinearGraphQLError", async () => {
  const unauthorized = createFetchLinearGraphQLTransport({
    apiKey: "k",
    fetchImpl: (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch,
  });
  await assert.rejects(
    () =>
      unauthorized.execute({ operation: "Unauthorized", query: "query { ok }", variables: {} }),
    (error: unknown) =>
      error instanceof LinearGraphQLError && error.operation === "Unauthorized" && error.status === 401,
  );

  const htmlBody = createFetchLinearGraphQLTransport({
    apiKey: "k",
    fetchImpl: (async () =>
      new Response("<html>gateway</html>", { status: 200 })) as unknown as typeof fetch,
  });
  await assert.rejects(
    () => htmlBody.execute({ operation: "HtmlBody", query: "query { ok }", variables: {} }),
    (error: unknown) => error instanceof LinearGraphQLError && /non-JSON/.test(error.message),
  );
});

test("default endpoint is Linear's documented GraphQL URL", () => {
  assert.equal(DEFAULT_LINEAR_ENDPOINT, "https://api.linear.app/graphql");
});
