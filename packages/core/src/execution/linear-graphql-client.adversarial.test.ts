/**
 * Independent adversarial suite for `@wikiwiz/core/execution/linear-graphql-client`.
 * (`WOS-17`, `[Economy]`, `Cut 3`.)
 *
 * Derived from:
 * - `packages/core/src/contracts/execution.ts` (`ExecutionWorkRef`, `FullExecutionAdapterContract`)
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md` §3 (pluggable execution seam)
 * - `wiki/specs/spec-context-compiler-and-metabolism.md` §2 Speed 1 (receipt harvesting must be
 *   offline-testable and fail loudly)
 *
 * Every case injects a scripted transport or a recording `fetchImpl`; `globalThis.fetch` is
 * trapped in the live-path cases, so this suite performs zero network calls.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_LINEAR_ENDPOINT,
  DEFAULT_LINEAR_MAX_PAGES,
  DEFAULT_LINEAR_PAGE_SIZE,
  LinearGraphQLError,
  createFetchLinearGraphQLTransport,
  createLinearGraphQLClient,
  resolveLinearApiKey,
} from "./linear-graphql-client.js";
import {
  createRecordingFetch,
  createScriptedLinearTransport,
  createTempEnvFile,
  envelope,
  errorsEnvelope,
  missingEnvFilePath,
  trapFetch,
  withEnvVar,
} from "./test-helpers.js";

const SAMPLE_QUERY = `query ResolveLinearIssues($filter: IssueFilter!) {
  issues(filter: $filter) { nodes { id identifier } }
}`;

test("client defaults mirror the locked Linear endpoint/page constants", () => {
  const client = createLinearGraphQLClient({ transport: createScriptedLinearTransport({ handlers: [] }) });
  assert.equal(DEFAULT_LINEAR_ENDPOINT, "https://api.linear.app/graphql");
  assert.equal(DEFAULT_LINEAR_PAGE_SIZE, 50);
  assert.equal(DEFAULT_LINEAR_MAX_PAGES, 20);
  assert.equal(client.pageSize, DEFAULT_LINEAR_PAGE_SIZE);
  assert.equal(client.maxPages, DEFAULT_LINEAR_MAX_PAGES);
});

test("pageSize clamps to 1..250 and maxPages clamps to 1..100 instead of trusting caller input", () => {
  const make = (pageSize?: number, maxPages?: number) =>
    createLinearGraphQLClient({
      transport: createScriptedLinearTransport({ handlers: [] }),
      ...(pageSize === undefined ? {} : { pageSize }),
      ...(maxPages === undefined ? {} : { maxPages }),
    });

  assert.equal(make(0, 0).pageSize, 1);
  assert.equal(make(0, 0).maxPages, 1);
  assert.equal(make(-40, -9).pageSize, 1);
  assert.equal(make(-40, -9).maxPages, 1);
  assert.equal(make(9_999, 9_999).pageSize, 250);
  assert.equal(make(9_999, 9_999).maxPages, 100);
  assert.equal(make(12.9, 3.9).pageSize, 12);
  assert.equal(make(12.9, 3.9).maxPages, 3);
  assert.equal(make(Number.NaN, Number.NaN).pageSize, DEFAULT_LINEAR_PAGE_SIZE);
  assert.equal(make(Number.NaN, Number.NaN).maxPages, DEFAULT_LINEAR_MAX_PAGES);
});

test("execute unwraps `data` and forwards operation/query/variables/signal verbatim", async () => {
  const transport = createScriptedLinearTransport({
    handlers: [{ name: "ok", respond: () => envelope({ issues: { nodes: [] } }) }],
  });
  const client = createLinearGraphQLClient({ transport });
  const controller = new AbortController();
  const variables = { filter: { team: { key: { eq: "WOS" } } }, first: 50, after: null };

  const result = await client.execute<{ issues: { nodes: unknown[] } }>(
    "ResolveLinearIssues",
    SAMPLE_QUERY,
    variables,
    { signal: controller.signal },
  );

  assert.deepEqual(result, { issues: { nodes: [] } });
  assert.equal(transport.callCount(), 1);
  const call = transport.calls[0];
  assert.ok(call !== undefined);
  assert.equal(call.operation, "ResolveLinearIssues");
  assert.equal(call.query, SAMPLE_QUERY);
  assert.deepEqual(call.variables, variables);
  assert.equal(call.signal, controller.signal);
});

test("a non-empty GraphQL `errors` envelope throws LinearGraphQLError naming the operation", async () => {
  const transport = createScriptedLinearTransport({
    handlers: [
      {
        name: "errors",
        respond: () =>
          errorsEnvelope("Field 'issues' is not defined", "Rate limit exhausted"),
      },
    ],
  });
  const client = createLinearGraphQLClient({ transport });

  await assert.rejects(client.execute("ResolveLinearIssues", SAMPLE_QUERY, {}), (error: unknown) => {
    assert.ok(error instanceof LinearGraphQLError, `expected LinearGraphQLError, got ${String(error)}`);
    assert.equal(error.operation, "ResolveLinearIssues");
    assert.equal(error.errors?.length, 2);
    assert.match(error.errors?.[0]?.message ?? "", /Field 'issues' is not defined/);
    assert.match(error.message, /ResolveLinearIssues/);
    return true;
  });
});

test("malformed envelopes (non-object, missing data, null data) throw instead of returning undefined", async () => {
  const malformed: readonly { readonly label: string; readonly payload: unknown }[] = [
    { label: "null", payload: null },
    { label: "string", payload: "not-an-envelope" },
    { label: "number", payload: 42 },
    { label: "array", payload: [] },
    { label: "empty-object", payload: {} },
    { label: "empty-errors-no-data", payload: { errors: [] } },
    { label: "null-data", payload: { data: null } },
    { label: "undefined-data", payload: { data: undefined } },
  ];

  for (const { label, payload } of malformed) {
    const transport = createScriptedLinearTransport({
      handlers: [{ name: label, respond: () => payload }],
    });
    const client = createLinearGraphQLClient({ transport });
    await assert.rejects(
      client.execute("CompletedLinearIssues", SAMPLE_QUERY, {}),
      (error: unknown) => {
        assert.ok(error instanceof LinearGraphQLError, `${label}: expected LinearGraphQLError`);
        assert.equal(error.operation, "CompletedLinearIssues", `${label}: operation must be named`);
        return true;
      },
    );
  }
});

test("an already-aborted signal rejects with AbortError BEFORE any transport dispatch", async () => {
  const transport = createScriptedLinearTransport({
    handlers: [{ name: "must-not-run", respond: () => envelope({ issues: { nodes: [] } }) }],
  });
  const client = createLinearGraphQLClient({ transport });
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    client.execute("ResolveLinearIssues", SAMPLE_QUERY, {}, { signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.equal(transport.callCount(), 0, "no request may be dispatched when the signal is already tripped");
});

test("a signal tripped INSIDE transport dispatch is observed after dispatch and rejects AbortError", async () => {
  const controller = new AbortController();
  const transport = createScriptedLinearTransport({
    handlers: [
      {
        name: "abort-during-dispatch",
        respond: () => {
          controller.abort();
          return envelope({ issues: { nodes: [] } });
        },
      },
    ],
  });
  const client = createLinearGraphQLClient({ transport });

  await assert.rejects(
    client.execute("ResolveLinearIssues", SAMPLE_QUERY, {}, { signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.equal(transport.callCount(), 1, "post-dispatch abort still requires one dispatch");
});

test("resolveLinearApiKey precedence is explicit apiKey -> process.env -> env file (never the reverse)", () => {
  const envFile = createTempEnvFile('export LINEAR_API_KEY="from-file"\n');
  try {
    withEnvVar("LINEAR_API_KEY", "from-env", () => {
      assert.equal(
        resolveLinearApiKey({ apiKey: "  explicit-key  ", envFilePath: envFile.filePath }),
        "explicit-key",
      );
      assert.equal(resolveLinearApiKey({ envFilePath: envFile.filePath }), "from-env");
      assert.equal(resolveLinearApiKey({ apiKey: "   ", envFilePath: envFile.filePath }), "from-env");
    });
    withEnvVar("LINEAR_API_KEY", undefined, () => {
      assert.equal(resolveLinearApiKey({ envFilePath: envFile.filePath }), "from-file");
    });
  } finally {
    envFile.cleanup();
  }
});

test("env-file parsing tolerates `export `, single/double quotes, and comments", () => {
  const quotedDouble = createTempEnvFile('# comment line\nLINEAR_API_KEY="  double-quoted-key  "\n');
  const quotedSingle = createTempEnvFile("export LINEAR_API_KEY='single-quoted-key'\n");
  const bare = createTempEnvFile("LINEAR_API_KEY=bare-key\n");
  try {
    withEnvVar("LINEAR_API_KEY", undefined, () => {
      assert.equal(resolveLinearApiKey({ envFilePath: quotedDouble.filePath }), "double-quoted-key");
      assert.equal(resolveLinearApiKey({ envFilePath: quotedSingle.filePath }), "single-quoted-key");
      assert.equal(resolveLinearApiKey({ envFilePath: bare.filePath }), "bare-key");
    });
  } finally {
    quotedDouble.cleanup();
    quotedSingle.cleanup();
    bare.cleanup();
  }
});

test("missing or blank API keys throw LinearGraphQLError mentioning LINEAR_API_KEY", () => {
  const blank = createTempEnvFile('LINEAR_API_KEY=""\n');
  const whitespace = createTempEnvFile("LINEAR_API_KEY=   \n");
  try {
    withEnvVar("LINEAR_API_KEY", undefined, () => {
      for (const envFilePath of [missingEnvFilePath(), blank.filePath, whitespace.filePath]) {
        assert.throws(
          () => resolveLinearApiKey({ envFilePath }),
          (error: unknown) => {
            assert.ok(error instanceof LinearGraphQLError);
            assert.equal(error.operation, "resolveLinearApiKey");
            assert.match(error.message, /LINEAR_API_KEY/);
            return true;
          },
        );
      }
    });
  } finally {
    blank.cleanup();
    whitespace.cleanup();
  }
});

test("the live fetch transport is lazy: construction is inert and dispatch fails before touching fetch", async () => {
  const trap = trapFetch();
  try {
    const transport = createFetchLinearGraphQLTransport({ envFilePath: missingEnvFilePath() });
    await withEnvVar("LINEAR_API_KEY", undefined, async () => {
      await assert.rejects(
        transport.execute({ operation: "ResolveLinearIssues", query: SAMPLE_QUERY, variables: {} }),
        (error: unknown) => {
          assert.ok(error instanceof LinearGraphQLError);
          assert.equal(error.operation, "resolveLinearApiKey");
          assert.match(error.message, /LINEAR_API_KEY/);
          return true;
        },
      );
    });
    assert.equal(trap.calls.length, 0, "credential resolution must fail before any fetch()");
  } finally {
    trap.restore();
  }
});

test("an injected fetchImpl receives exactly one POST with the default endpoint, JSON body, and API key", async () => {
  const trap = trapFetch();
  try {
    const { fetchImpl, calls } = createRecordingFetch({
      body: { data: { issues: { nodes: [{ id: "issue-1", identifier: "WOS-12" }] } } },
    });
    const client = createLinearGraphQLClient({ fetchImpl, apiKey: "test-key-123" });
    const variables = { filter: { team: { key: { eq: "WOS" } } } };

    const data = await client.execute<{ issues: { nodes: unknown[] } }>(
      "ResolveLinearIssues",
      SAMPLE_QUERY,
      variables,
    );

    assert.deepEqual(data, { issues: { nodes: [{ id: "issue-1", identifier: "WOS-12" }] } });
    assert.equal(trap.calls.length, 0, "the global fetch must not be used when fetchImpl is injected");
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.ok(call !== undefined);
    assert.equal(call.url, DEFAULT_LINEAR_ENDPOINT);
    assert.equal(call.init?.method, "POST");
    const headers = call.init?.headers as Record<string, string> | undefined;
    assert.equal(headers?.["content-type"], "application/json");
    assert.equal(headers?.["authorization"], "test-key-123");
    const body = JSON.parse(String(call.init?.body)) as {
      query: string;
      variables: Record<string, unknown>;
    };
    assert.equal(body.query, SAMPLE_QUERY);
    assert.deepEqual(body.variables, variables);
  } finally {
    trap.restore();
  }
});

test("a non-2xx HTTP response maps to LinearGraphQLError carrying the status", async () => {
  const trap = trapFetch();
  try {
    const { fetchImpl } = createRecordingFetch({
      status: 500,
      body: { errors: [{ message: "internal error" }] },
    });
    const client = createLinearGraphQLClient({ fetchImpl, apiKey: "test-key-123" });
    await assert.rejects(client.execute("CompletedLinearIssues", SAMPLE_QUERY, {}), (error: unknown) => {
      assert.ok(error instanceof LinearGraphQLError);
      assert.equal(error.operation, "CompletedLinearIssues");
      assert.equal(error.status, 500);
      return true;
    });
    assert.equal(trap.calls.length, 0);
  } finally {
    trap.restore();
  }
});

test("the client resolves its transport lazily (no dispatch at construction)", async () => {
  const trap = trapFetch();
  try {
    const { fetchImpl, calls } = createRecordingFetch({ body: { data: { ok: true } } });
    const client = createLinearGraphQLClient({ fetchImpl, apiKey: "test-key-123" });
    assert.equal(calls.length, 0, "constructing the client must not dispatch");
    await client.execute("TeamQuarantineContext", "query TeamQuarantineContext { teams { nodes { id } } }", {
      teamKey: "WOS",
    });
    assert.equal(calls.length, 1);
  } finally {
    trap.restore();
  }
});
