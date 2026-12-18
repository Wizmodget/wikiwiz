/**
 * Independent adversarial suite for `@wikiwiz/core/execution/registry`.
 * (`WOS-17`, `[Economy]`, `Cut 3`.)
 *
 * Derived from:
 * - `packages/core/src/contracts/execution.ts` (`ExecutionAdapterContract`,
 *   `FullExecutionAdapterContract`, `ExecutionWorkRef`, `ResolvedExecutionWorkRef`)
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md` §3: V1 bridges `linear://`
 *   while a future `wizwork://` plugin "slots into the exact same `ExecutionAdapter` seam".
 *
 * Each case registers in-memory fake adapters, so the suite exercises pure dispatch/merge
 * behaviour without any transport, network call, or filesystem access.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type {
  ExecutionAdapterContract,
  ExecutionWorkRef,
  FullExecutionAdapterContract,
  ResolvedExecutionWorkRef,
} from "../contracts/execution.js";
import {
  ExecutionAdapterRegistry,
  ExecutionAdapterRegistryError,
  createDefaultExecutionAdapterRegistry,
  createExecutionAdapterRegistry,
} from "./registry.js";
import { createScriptedLinearTransport } from "./test-helpers.js";

interface FakeAdapterHandle {
  readonly adapter: ExecutionAdapterContract;
  readonly parseCalls: string[];
  readonly resolveCalls: (readonly string[])[];
  readonly signals: (AbortSignal | undefined)[];
}

interface FakeAdapterOptions {
  readonly scheme: string;
  readonly full: boolean;
  readonly parsed?: ExecutionWorkRef | null;
  readonly resolved?: ReadonlyMap<string, ResolvedExecutionWorkRef>;
}

function fakeRef(uri: string): ExecutionWorkRef {
  const externalId = uri.slice(uri.indexOf("://") + 3);
  return {
    uri,
    scheme: uri.slice(0, uri.indexOf("://")),
    externalId,
    entityKind: externalId.startsWith("P-") ? "project" : "issue",
  };
}

function resolvedRef(uri: string): ResolvedExecutionWorkRef {
  const base = fakeRef(uri);
  return {
    ...base,
    entityKind: base.entityKind ?? "issue",
    title: `Title ${base.externalId}`,
    state: "Todo",
    stateType: "unstarted",
    labels: [],
    updatedAt: "2026-11-20T00:00:00.000Z",
    completedAt: null,
    projectRef: null,
    blockedByRefs: [],
  };
}

/** Builds a spy adapter; `full: false` deliberately omits the Cut 3 methods. */
function createFakeAdapter(options: FakeAdapterOptions): FakeAdapterHandle {
  const parseCalls: string[] = [];
  const resolveCalls: (readonly string[])[] = [];
  const signals: (AbortSignal | undefined)[] = [];

  const partial: Partial<FullExecutionAdapterContract> = {
    scheme: options.scheme,
    parseWorkRef(uri: string): ExecutionWorkRef | null {
      parseCalls.push(uri);
      return options.parsed ?? null;
    },
  };

  if (options.full) {
    partial.resolveWorkRefs = async (uris, resolveOptions) => {
      resolveCalls.push([...uris]);
      signals.push(resolveOptions?.signal);
      return options.resolved ?? new Map<string, ResolvedExecutionWorkRef>();
    };
    partial.listCompletedReceipts = async () => [];
    partial.listEscalationThreads = async () => [];
    partial.fileQuarantinedFinding = async () => {
      throw new Error("fileQuarantinedFinding is not exercised by registry tests.");
    };
  }

  return { adapter: partial as ExecutionAdapterContract, parseCalls, resolveCalls, signals };
}

test("register rejects a duplicate scheme with ExecutionAdapterRegistryError and keeps the first adapter", () => {
  const registry = createExecutionAdapterRegistry();
  const first = createFakeAdapter({ scheme: "linear", full: false });
  const duplicate = createFakeAdapter({ scheme: "linear", full: false });

  registry.register(first.adapter);
  assert.throws(
    () => registry.register(duplicate.adapter),
    (error: unknown) => {
      assert.ok(error instanceof ExecutionAdapterRegistryError);
      assert.equal(error.scheme, "linear");
      assert.match(error.message, /already registered/i);
      return true;
    },
  );
  assert.equal(registry.get("linear"), first.adapter, "the original adapter must survive a failed duplicate register");
  assert.deepEqual(registry.listSchemes(), ["linear"]);
});

test("the constructor rejects duplicate adapters instead of silently letting the last one win", () => {
  const first = createFakeAdapter({ scheme: "linear", full: false });
  const second = createFakeAdapter({ scheme: "linear", full: false });
  assert.throws(
    () => new ExecutionAdapterRegistry([first.adapter, second.adapter]),
    ExecutionAdapterRegistryError,
  );
});

test("require throws for unregistered schemes while get trims/lowercases and returns undefined", () => {
  const registry = createExecutionAdapterRegistry();
  const linear = createFakeAdapter({ scheme: "linear", full: false });
  registry.register(linear.adapter);

  assert.equal(registry.get("  LINEAR  "), linear.adapter);
  assert.equal(registry.get("wizwork"), undefined);
  assert.throws(
    () => registry.require("wizwork"),
    (error: unknown) => {
      assert.ok(error instanceof ExecutionAdapterRegistryError);
      assert.match(error.message, /wizwork/);
      assert.match(error.message, /linear/, "the failure must list registered schemes for diagnostics");
      return true;
    },
  );
  assert.equal(registry.require("LINEAR"), linear.adapter);
});

test("listSchemes returns registered schemes sorted deterministically", () => {
  const registry = createExecutionAdapterRegistry([
    createFakeAdapter({ scheme: "wizwork", full: false }).adapter,
    createFakeAdapter({ scheme: "linear", full: false }).adapter,
  ]);
  assert.deepEqual(registry.listSchemes(), ["linear", "wizwork"]);
});

test("parseWorkRef dispatches to the owning adapter and returns null for unregistered/scheme-less/null-parsing input", () => {
  const registry = createExecutionAdapterRegistry();
  const linear = createFakeAdapter({
    scheme: "linear",
    full: false,
    parsed: { uri: "linear://WOS-12", scheme: "linear", externalId: "WOS-12" },
  });
  const wizwork = createFakeAdapter({ scheme: "wizwork", full: false, parsed: null });
  registry.register(linear.adapter);
  registry.register(wizwork.adapter);

  assert.deepEqual(registry.parseWorkRef("linear://WOS-12"), {
    uri: "linear://WOS-12",
    scheme: "linear",
    externalId: "WOS-12",
  });
  assert.deepEqual(linear.parseCalls, ["linear://WOS-12"]);

  assert.equal(registry.parseWorkRef("wizwork://W-1"), null, "an adapter returning null must surface as null");
  assert.deepEqual(wizwork.parseCalls, ["wizwork://W-1"]);

  const unregisteredOnly = createExecutionAdapterRegistry([
    createFakeAdapter({ scheme: "wizwork", full: false }).adapter,
  ]);
  assert.equal(unregisteredOnly.parseWorkRef("linear://WOS-12"), null);
  assert.equal(unregisteredOnly.parseWorkRef(""), null);
  assert.equal(unregisteredOnly.parseWorkRef("   "), null);
  assert.equal(unregisteredOnly.parseWorkRef("WOS-12"), null, "scheme-less identifiers must not reach an adapter");
  assert.equal(unregisteredOnly.parseWorkRef("://WOS-12"), null);
});

test("resolveWorkRefs fans out to full adapters per scheme, merges maps, and forwards the signal", async () => {
  const linear = createFakeAdapter({
    scheme: "linear",
    full: true,
    resolved: new Map([["linear://WOS-1", resolvedRef("linear://WOS-1")]]),
  });
  const wizwork = createFakeAdapter({
    scheme: "wizwork",
    full: true,
    resolved: new Map([["wizwork://W-2", resolvedRef("wizwork://W-2")]]),
  });
  const registry = createExecutionAdapterRegistry([linear.adapter, wizwork.adapter]);
  const controller = new AbortController();

  const merged = await registry.resolveWorkRefs(
    ["linear://WOS-1", "  linear://WOS-1  ", "wizwork://W-2", "linear://WOS-999", "not-a-uri", "linear://bad"],
    { signal: controller.signal },
  );

  assert.deepEqual([...merged.keys()], ["linear://WOS-1", "wizwork://W-2"]);
  assert.equal(merged.get("linear://WOS-1")?.title, "Title WOS-1");
  // The registry's only filters are (a) unregistered scheme and (b) non-full adapter; per-URI
  // validity is the owning adapter's responsibility, so every linear-scheme URI is forwarded raw.
  assert.deepEqual(linear.resolveCalls, [
    ["linear://WOS-1", "  linear://WOS-1  ", "linear://WOS-999", "linear://bad"],
  ]);
  assert.deepEqual(wizwork.resolveCalls, [["wizwork://W-2"]]);
  assert.equal(linear.signals[0], controller.signal);
  assert.equal(wizwork.signals[0], controller.signal);
});

test("resolveWorkRefs silently skips unregistered schemes and non-full adapters", async () => {
  const full = createFakeAdapter({
    scheme: "linear",
    full: true,
    resolved: new Map([["linear://WOS-1", resolvedRef("linear://WOS-1")]]),
  });
  const parseOnly = createFakeAdapter({ scheme: "wizwork", full: false });
  const registry = createExecutionAdapterRegistry([full.adapter, parseOnly.adapter]);

  const merged = await registry.resolveWorkRefs([
    "wizwork://W-1",
    "unknown://X-1",
    "garbage",
    "linear://WOS-1",
  ]);

  assert.deepEqual([...merged.keys()], ["linear://WOS-1"]);
  assert.deepEqual(full.resolveCalls, [["linear://WOS-1"]]);
  assert.deepEqual(parseOnly.parseCalls, [], "a non-full adapter must never be asked to resolve");
});

test("resolveWorkRefs with only unresolvable input returns an empty map and dispatches nothing", async () => {
  const full = createFakeAdapter({ scheme: "linear", full: true });
  const registry = createExecutionAdapterRegistry([full.adapter]);
  const merged = await registry.resolveWorkRefs(["wizwork://W-1", "nonsense", "", "linear"]);
  assert.equal(merged.size, 0);
  assert.deepEqual(full.resolveCalls, []);
});

test("createDefaultExecutionAdapterRegistry wires the linear adapter (offline transport)", () => {
  const registry = createDefaultExecutionAdapterRegistry({
    transport: createScriptedLinearTransport({ handlers: [] }),
  });

  assert.deepEqual(registry.listSchemes(), ["linear"]);
  const adapter = registry.require("linear");
  assert.equal(adapter.scheme, "linear");
  assert.deepEqual(registry.parseWorkRef("  linear://wos-17  "), {
    uri: "linear://WOS-17",
    scheme: "linear",
    externalId: "WOS-17",
    entityKind: "issue",
    teamKey: "WOS",
    number: 17,
  });
  // Scheme dispatch is case-insensitive: the registry lowercases the URI prefix before handing
  // it to the strict `linear://` parser, while the adapter's own `parseWorkRef` stays strict.
  assert.deepEqual(registry.parseWorkRef("LINEAR://WOS-17"), {
    uri: "linear://WOS-17",
    scheme: "linear",
    externalId: "WOS-17",
    entityKind: "issue",
    teamKey: "WOS",
    number: 17,
  });
  assert.equal(registry.parseWorkRef("wizwork://W-17"), null);
});

test("the execution barrel re-exports the whole locked WOS-17 surface", async () => {
  const barrel = await import("./index.js");
  for (const exported of [
    "LinearGraphQLError",
    "createLinearGraphQLClient",
    "createFetchLinearGraphQLTransport",
    "resolveLinearApiKey",
    "DEFAULT_LINEAR_ENDPOINT",
    "DEFAULT_LINEAR_PAGE_SIZE",
    "DEFAULT_LINEAR_MAX_PAGES",
    "LinearExecutionAdapter",
    "createLinearExecutionAdapter",
    "LINEAR_ESCALATION_MARKER",
    "extractCommitShas",
    "extractBranchNames",
    "isEscalationComment",
    "buildQuarantinedFindingDescription",
    "selectClosingReceiptComment",
    "ExecutionAdapterRegistry",
    "ExecutionAdapterRegistryError",
    "createExecutionAdapterRegistry",
    "createDefaultExecutionAdapterRegistry",
  ]) {
    assert.ok(exported in barrel, `execution barrel must re-export \`${exported}\``);
  }
});
