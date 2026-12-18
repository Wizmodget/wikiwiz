/**
 * Offline unit tests for the execution adapter registry (`WOS-17`).
 *
 * Verifies the pluggable `ExecutionAdapter` seam from
 * `wiki/architecture/arch-federated-context-and-execution-seam.md` §3: scheme dispatch,
 * duplicate-registration loudness, graceful skipping of not-yet-installed tracker schemes,
 * and fan-out over full adapters only.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { EXECUTION_SCHEMES } from "../contracts/execution.js";
import type {
  CompletedWorkReceipt,
  EscalationThreadReceipt,
  ExecutionAdapterContract,
  ExecutionWorkRef,
  FullExecutionAdapterContract,
  QuarantinedFindingReceipt,
  QuarantinedFindingSubmission,
  ResolvedExecutionWorkRef,
} from "../contracts/execution.js";
import type { LinearGraphQLTransport } from "./linear-graphql-client.js";
import {
  ExecutionAdapterRegistry,
  ExecutionAdapterRegistryError,
  createDefaultExecutionAdapterRegistry,
  createExecutionAdapterRegistry,
  executionSchemeOf,
  isFullExecutionAdapter,
  isKnownExecutionScheme,
} from "./registry.js";

function resolvedIssue(uri: string): ResolvedExecutionWorkRef {
  return {
    uri,
    scheme: "linear",
    externalId: uri.replace("linear://", ""),
    entityKind: "issue",
    teamKey: "WOS",
    number: 1,
    title: "stub",
    state: "Todo",
    stateType: "unstarted",
    labels: [],
    updatedAt: "2026-11-27T00:00:00.000Z",
    completedAt: null,
    projectRef: null,
    blockedByRefs: [],
  };
}

interface StubAdapterOptions {
  readonly scheme: string;
  readonly parse?: (uri: string) => ExecutionWorkRef | null;
  readonly full?: boolean;
}

function stubAdapter(options: StubAdapterOptions): ExecutionAdapterContract & Partial<FullExecutionAdapterContract> {
  const parseWorkRef =
    options.parse ??
    ((uri: string): ExecutionWorkRef | null =>
      uri.startsWith(`${options.scheme}://`)
        ? { uri, scheme: options.scheme, externalId: uri.slice(options.scheme.length + 3) }
        : null);
  const adapter: ExecutionAdapterContract & Partial<FullExecutionAdapterContract> = {
    scheme: options.scheme,
    parseWorkRef,
  };
  if (options.full === true) {
    adapter.resolveWorkRefs = async (uris) =>
      new Map(uris.map((uri) => [uri, resolvedIssue(uri)]));
    adapter.listCompletedReceipts = async () =>
      [] as readonly CompletedWorkReceipt[];
    adapter.listEscalationThreads = async () =>
      [] as readonly EscalationThreadReceipt[];
    adapter.fileQuarantinedFinding = async (
      submission: QuarantinedFindingSubmission,
    ): Promise<QuarantinedFindingReceipt> => ({
      workRef: { uri: "linear://WOS-1", scheme: "linear", externalId: "WOS-1" },
      created: true,
      state: "Backlog",
      stateType: "backlog",
      title: submission.title,
      dedupKey: submission.dedupKey,
    });
  }
  return adapter;
}

test("scheme helpers degrade gracefully on malformed URIs", () => {
  assert.equal(executionSchemeOf("linear://WOS-1"), "linear");
  assert.equal(executionSchemeOf("  wizwork://W-1"), "wizwork");
  assert.equal(executionSchemeOf("WOS-1"), null);
  assert.equal(executionSchemeOf("://nope"), null);
  assert.equal(executionSchemeOf(""), null);
  assert.deepEqual([...EXECUTION_SCHEMES], ["linear", "wizwork", "github", "jira", "custom"]);
  for (const scheme of ["linear", "wizwork", "github", "jira", "custom"]) {
    assert.equal(isKnownExecutionScheme(scheme), true, `expected ${scheme} to be a known execution scheme`);
  }
  assert.equal(isKnownExecutionScheme("bogus"), false);
  assert.equal(isKnownExecutionScheme("unknown"), false);
  assert.equal(isKnownExecutionScheme(""), false);
  assert.equal(isKnownExecutionScheme("LINEAR"), false);
});

test("registry dispatches parseWorkRef by scheme and ignores unregistered schemes", () => {
  const registry = createExecutionAdapterRegistry([stubAdapter({ scheme: "linear" })]);
  assert.deepEqual(registry.listSchemes(), ["linear"]);
  assert.equal(registry.parseWorkRef("linear://WOS-3")?.externalId, "WOS-3");
  assert.equal(registry.parseWorkRef("wizwork://W-3"), null);
  assert.equal(registry.parseWorkRef("no-scheme"), null);
  assert.equal(registry.get("LINEAR")?.scheme, "linear");
  assert.equal(registry.get("jira"), undefined);
});

test("registry rejects duplicate schemes and unusable adapters loudly", () => {
  const registry = new ExecutionAdapterRegistry();
  registry.register(stubAdapter({ scheme: "linear" }));
  assert.throws(
    () => registry.register(stubAdapter({ scheme: "linear" })),
    (error: unknown) =>
      error instanceof ExecutionAdapterRegistryError && error.scheme === "linear" && /already registered/.test(error.message),
  );
  assert.throws(
    () => registry.register({ scheme: "  " } as unknown as ExecutionAdapterContract),
    ExecutionAdapterRegistryError,
  );
  assert.throws(
    () => registry.register({ scheme: "broken" } as unknown as ExecutionAdapterContract),
    (error: unknown) => error instanceof ExecutionAdapterRegistryError && /parseWorkRef/.test(error.message),
  );
  assert.throws(
    () => registry.require("wizwork"),
    (error: unknown) => error instanceof ExecutionAdapterRegistryError && error.scheme === "wizwork" && /No execution adapter/.test(error.message),
  );
});

test("isFullExecutionAdapter only accepts the complete Cut 3 seam", () => {
  assert.equal(isFullExecutionAdapter(stubAdapter({ scheme: "linear" })), false);
  assert.equal(isFullExecutionAdapter(stubAdapter({ scheme: "linear", full: true })), true);
});

test("registry fan-out calls only full adapters and merges their maps", async () => {
  const linear = stubAdapter({ scheme: "linear", full: true });
  const wizwork = stubAdapter({ scheme: "wizwork", full: true });
  const partial = stubAdapter({ scheme: "partial" });
  const registry = createExecutionAdapterRegistry([linear, wizwork, partial]);
  const calls: string[][] = [];
  linear.resolveWorkRefs = async (uris) => {
    calls.push(["linear", ...uris]);
    return new Map(uris.map((uri) => [uri, resolvedIssue(uri)]));
  };
  wizwork.resolveWorkRefs = async (uris) => {
    calls.push(["wizwork", ...uris]);
    return new Map(uris.map((uri) => [uri, { ...resolvedIssue(uri), scheme: "wizwork" }]));
  };
  const resolved = await registry.resolveWorkRefs([
    "linear://WOS-1",
    "wizwork://W-2",
    "partial://P-3",
    "linear://WOS-1",
    "garbage",
  ]);
  assert.deepEqual([...resolved.keys()].sort(), ["linear://WOS-1", "wizwork://W-2"]);
  assert.deepEqual(calls, [
    ["linear", "linear://WOS-1", "linear://WOS-1"],
    ["wizwork", "wizwork://W-2"],
  ]);
});

test("registry fan-out honors abort between adapter batches", async () => {
  const linear = stubAdapter({ scheme: "linear", full: true });
  const wizwork = stubAdapter({ scheme: "wizwork", full: true });
  const registry = createExecutionAdapterRegistry([linear, wizwork]);
  const controller = new AbortController();
  linear.resolveWorkRefs = async (uris) => {
    controller.abort();
    return new Map(uris.map((uri) => [uri, resolvedIssue(uri)]));
  };
  await assert.rejects(
    () => registry.resolveWorkRefs(["linear://WOS-1", "wizwork://W-1"], { signal: controller.signal }),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
});

test("default registry registers the V1 linear adapter with an injected transport", async () => {
  const requests: string[] = [];
  const transport: LinearGraphQLTransport = {
    async execute(request) {
      requests.push(request.operation);
      return { data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } };
    },
  };
  const registry = createDefaultExecutionAdapterRegistry({ transport });
  assert.deepEqual(registry.listSchemes(), ["linear"]);
  const resolved = await registry.resolveWorkRefs(["linear://WOS-1"]);
  assert.equal(resolved.size, 0);
  assert.deepEqual(requests, ["ResolveLinearIssues"]);
  assert.equal(registry.parseWorkRef("linear://P-WOS-6")?.entityKind, "project");
});
