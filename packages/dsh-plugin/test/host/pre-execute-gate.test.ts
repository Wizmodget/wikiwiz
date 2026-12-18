/**
 * `tools/pre-execute` Guardrail Gate suite (`D008`, `WOS-54`).
 *
 * Exercises the whole seam against disposable Git-backed vault fixtures, 100% offline:
 *
 * 1. **Pure guardrail classification** — only active `landmine` / `killed-approach` / invariant-bearing
 *    `spec` / `decision` nodes gate; exploratory, superseded, and invariant-free nodes never bind
 *    (`pre_execute_unguarded_zero_friction`).
 * 2. **`0`-friction fast path** — non-WikiWiz workspaces, unguarded paths, escaping paths, malformed
 *    arguments, and non-mutating tools all delegate with `return next()` and never read the vault.
 * 3. **Deny-then-allow** — the first guarded `edit`/`write` denies with the locked formatter, and the
 *    real `wikiwiz_check` / `node_read` tools unlock every later mutation in that scope.
 * 4. **Post-edit Git gate** — `git commit` / `merge` / `push` / `gh pr create` deny while governed edits
 *    are unverified, then allow once `wikiwiz_check({ changes_summary })` runs.
 * 5. **Resume hydration** — committed `tool/call` + `tool/result` events rebuild coverage (and only
 *    successful results count).
 * 6. **Waterfall registration & adversarial robustness** — `prepend`, disposers, PTC nested calls,
 *    hostile session handles, vault read failures, and cache TTL behaviour.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { NodeInvariants, NodeType, ScopeSelector, WikiNode } from "@wikiwiz/core";

import type {
  DshAgentContext,
  DshAgentHandle,
  DshHostContext,
  DshPreExecuteDecision,
  DshPreExecuteListener,
  DshPreExecuteNext,
  DshSessionEventRecord,
  DshSessionHandle,
  DshToolDefinition,
  DshToolExecutionContext,
  DshToolExecution,
  DshToolsService,
} from "../../src/contracts/dsh-sdk.js";
import {
  WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE,
  WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME,
} from "../../src/contracts/dsh-sdk.js";
import { WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS } from "../../src/contracts/host-prompts.js";
import {
  NODE_READ_TOOL_NAME,
  SessionGuardrailLedger,
  WIKIWIZ_CHECK_TOOL_NAME,
  WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES,
  assertGuardrailInspectionToolNames,
  createWikiWizPreExecuteGate,
  isGateGuardrailNode,
  pathIsCoveredByCheckEntry,
  registerWikiWizPreExecuteGate,
  resolveGateGuardrailsForPaths,
  sessionKeyForAgent,
  toWorkspaceRelativePath,
} from "../../src/host/pre-execute-gate.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { registerWikiWizHostTools } from "../../src/host/tools.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { FixtureNode, VaultFixture } from "./helpers/vault-fixture.js";

// ============================================================================
// Fixtures
// ============================================================================

/**
 * Every guardrail family the gate must distinguish. `src/billing/**` is guarded three ways plus
 * three deliberately non-binding nodes; `docs/**` is guarded but never edited here.
 */
const GATE_NODES: readonly FixtureNode[] = [
  {
    id: "landmine-billing-rounding",
    type: "landmine",
    status: "active-truth",
    scopes: ["path:src/billing/**"],
    body: "Never round money with floats. Use integer cents everywhere.",
  },
  {
    id: "killed-approach-global-cache",
    type: "killed-approach",
    status: "active-truth",
    scopes: ["path:src/billing/**"],
    body: "Rejected a process-global invoice cache because tenant leakage is unauditable.",
  },
  {
    id: "decision-money-invariants",
    type: "decision",
    status: "ratified-decision",
    scopes: ["path:src/billing/**"],
    invariants: { money_integer_cents: true, never_round_float: true },
    body: "All money flows as integer cents.",
  },
  {
    id: "decision-plain-no-invariants",
    type: "decision",
    status: "ratified-decision",
    scopes: ["path:src/billing/**"],
    body: "A ratified decision with no machine-checkable invariant; it must never gate a mutation.",
  },
  {
    id: "spec-plain-no-invariants",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["path:src/billing/**"],
    body: "A plain active spec without invariants; reportable but not gateable.",
  },
  {
    id: "landmine-exploratory-billing",
    type: "landmine",
    status: "exploratory",
    scopes: ["path:src/billing/**"],
    body: "Unratified trap candidate that must not bind yet.",
  },
  {
    id: "landmine-docs-only",
    type: "landmine",
    status: "active-truth",
    scopes: ["path:docs/**"],
    body: "Documentation-only trap.",
  },
];

/**
 * A vault that carries the Two-Horizon seam (`D009`, `D011`). `D009` is a scope-matched ratified
 * decision, so one `wikiwiz_check` of `src/billing/**` also proves a "checked" inspection route.
 */
const TWO_HORIZON_NODES: readonly FixtureNode[] = [
  ...GATE_NODES,
  {
    id: "arch-federated-context-and-execution-seam",
    type: "architecture",
    status: "active-truth",
    scopes: ["domain:dsh-plugin"],
    body: "Sprint waves and defects go to the tracker; committed future bets belong in wiki/.",
  },
  {
    id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
    type: "decision",
    status: "ratified-decision",
    scopes: ["path:src/billing/**"],
    body: "Two horizons, never mixed: sprint work in the tracker, long-horizon bets in wiki/.",
  },
];

const GUARDED_PATH = "src/billing/charge.ts";
const UNGUARDED_PATH = "src/utils/math.ts";

const GUARDED_NODE_IDS = [
  "decision-money-invariants",
  "killed-approach-global-cache",
  "landmine-billing-rounding",
] as const;

// ============================================================================
// Pure node helpers
// ============================================================================

function fakeNode(input: {
  readonly id: string;
  readonly type: NodeType;
  readonly status: WikiNode["status"];
  readonly scopes?: readonly string[];
  readonly invariants?: Readonly<Record<string, unknown>>;
  readonly body?: string;
  readonly title?: string;
}): WikiNode {
  return {
    id: input.id,
    type: input.type,
    status: input.status,
    title: input.title ?? input.id,
    body: input.body ?? `${input.id} body.`,
    scopes: (input.scopes ?? []) as unknown as readonly ScopeSelector[],
    invariants: (input.invariants ?? {}) as unknown as NodeInvariants,
  } as unknown as WikiNode;
}

// ============================================================================
// Fakes: tools host, executions, sessions, waterfall contexts
// ============================================================================

type AnyTool = DshToolDefinition<any, any>;

interface FakeToolsHost {
  readonly ctx: DshHostContext;
  readonly registered: AnyTool[];
  tool(name: string): AnyTool;
}

function createFakeToolsHost(): FakeToolsHost {
  const registered: AnyTool[] = [];
  const registry: DshToolsService = {
    register<TArgs = any, TResult = any>(definition: DshToolDefinition<TArgs, TResult>) {
      const entry = definition as unknown as AnyTool;
      registered.push(entry);
      return () => {
        const index = registered.indexOf(entry);
        if (index >= 0) {
          registered.splice(index, 1);
        }
      };
    },
  };
  return {
    ctx: { tools: registry },
    registered,
    tool(name: string): AnyTool {
      const found = registered.find((definition) => definition.name === name);
      if (found === undefined) {
        throw new Error(`tool not registered: ${name}`);
      }
      return found;
    },
  };
}

let callCounter = 0;

interface ExecInput {
  readonly name: string;
  readonly args: unknown;
  readonly cwd: string | undefined;
  readonly sessionId?: string;
  readonly session?: DshSessionHandle;
  readonly parent?: symbol;
  readonly signal?: AbortSignal;
}

function makeExec(input: ExecInput): DshToolExecution {
  const sessionId = input.sessionId ?? "sess-gate";
  const agentContext: DshAgentContext = {
    get: ((key: string) =>
      key === "workingDirectory" ? input.cwd : undefined) as DshAgentContext["get"],
  };
  const agent = {
    id: `agent-${sessionId}`,
    sessionId,
    ctx: agentContext,
    ...(input.session !== undefined ? { session: input.session } : {}),
  } as unknown as DshAgentHandle;
  callCounter += 1;
  return {
    callId: `call-${callCounter}`,
    rootCallId: "root-call",
    token: Symbol(`token-${callCounter}`),
    ...(input.parent !== undefined ? { parent: input.parent } : {}),
    name: input.name,
    arguments: input.args,
    agent,
    signal: input.signal ?? new AbortController().signal,
  };
}

interface NextSpy {
  readonly next: DshPreExecuteNext;
  readonly calls: number[];
}

function makeNext(): NextSpy {
  const calls: number[] = [];
  return {
    calls,
    next: async (): Promise<DshPreExecuteDecision> => {
      calls.push(calls.length + 1);
      return { kind: "allow" };
    },
  };
}

interface SessionEventSpec {
  readonly type: string;
  readonly data: unknown;
}

interface SessionOptions {
  readonly withSurface?: boolean;
  readonly hostile?: boolean;
  readonly seq?: number;
}

function makeSession(
  id: string,
  events: readonly SessionEventSpec[],
  options: SessionOptions = {},
): DshSessionHandle {
  const handle = {
    id,
    seq: options.seq ?? events.length,
    surface: options.withSurface === false ? undefined : { nodes: events.map((_, index) => index) },
    eventAt(seq: number): DshSessionEventRecord | undefined {
      if (options.hostile === true) {
        throw new Error("hostile session handle");
      }
      const spec = events[seq];
      return spec === undefined ? undefined : { seq, type: spec.type, data: spec.data };
    },
  };
  return handle as unknown as DshSessionHandle;
}

function toolCallEvent(
  callId: string,
  name: string,
  args: unknown,
): SessionEventSpec {
  return {
    type: "tool/call",
    data: {
      turn: 1,
      step: 1,
      callId,
      name,
      arguments: typeof args === "string" ? args : JSON.stringify(args),
    },
  };
}

function toolResultEvent(
  callId: string,
  options: { readonly isError?: boolean; readonly metaPath?: string } = {},
): SessionEventSpec {
  return {
    type: "tool/result",
    data: {
      turn: 1,
      step: 1,
      message: {
        role: "tool",
        toolCallId: callId,
        content: [{ type: "text", text: "ok" }],
        isError: options.isError === true,
      },
      ...(options.metaPath !== undefined ? { meta: { path: options.metaPath } } : {}),
    },
  };
}

interface FakeWaterfallHost {
  readonly ctx: DshHostContext;
  readonly listeners: Map<string, Array<(...args: any[]) => unknown>>;
  emit(event: string, ...args: unknown[]): void;
}

function createFakeWaterfallHost(): FakeWaterfallHost {
  const listeners = new Map<string, Array<(...args: any[]) => unknown>>();
  const ctx = {
    on(event: string, listener: (...args: any[]) => unknown) {
      const bucket = listeners.get(event) ?? [];
      bucket.push(listener);
      listeners.set(event, bucket);
      return () => {
        const current = listeners.get(event) ?? [];
        const index = current.indexOf(listener);
        if (index >= 0) {
          current.splice(index, 1);
        }
      };
    },
  } as unknown as DshHostContext;
  return {
    ctx,
    listeners,
    emit(event: string, ...args: unknown[]): void {
      for (const listener of listeners.get(event) ?? []) {
        listener(...args);
      }
    },
  };
}

// ============================================================================
// Harness
// ============================================================================

interface GateHarness {
  readonly fixture: VaultFixture;
  readonly ledger: SessionGuardrailLedger;
  readonly gate: DshPreExecuteListener;
  readonly tools: FakeToolsHost;
  readonly runtimeReads: () => number;
  addGuardedFile(relativePath?: string): void;
  cleanup(): void;
}

interface HarnessOptions {
  readonly nodes?: readonly FixtureNode[];
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
  readonly warn?: (message: string, error?: unknown) => void;
  readonly openRuntime?: (workspacePath: string) => ReturnType<typeof openWorkspaceRuntime>;
  readonly initGit?: boolean;
}

function createHarness(options: HarnessOptions = {}): GateHarness {
  const fixture = createVaultFixture({
    workspaceId: "gate-fixture",
    name: "Guardrail Gate Fixture",
    nodes: options.nodes ?? GATE_NODES,
    ...(options.initGit !== undefined ? { initGit: options.initGit } : {}),
  });
  const ledger = new SessionGuardrailLedger();
  const tools = createFakeToolsHost();
  const disposeTools = registerWikiWizHostTools(tools.ctx, { ledger });
  let reads = 0;
  const baseOpen =
    options.openRuntime ??
    ((workspacePath: string) => openWorkspaceRuntime({ workspacePath, mode: "git-ref" }));
  const gate = createWikiWizPreExecuteGate({
    ledger,
    openRuntime: (workspacePath: string) => {
      reads += 1;
      return baseOpen(workspacePath);
    },
    guardrailCacheTtlMs: options.cacheTtlMs ?? 0,
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.warn !== undefined ? { warn: options.warn } : {}),
  });
  return {
    fixture,
    ledger,
    gate,
    tools,
    runtimeReads: () => reads,
    addGuardedFile(relativePath = GUARDED_PATH): void {
      fixture.write(relativePath, "export const charge = 1;\n");
      fixture.gitCommitAll(`add ${relativePath}`);
    },
    cleanup(): void {
      try {
        disposeTools();
      } finally {
        fixture.cleanup();
      }
    },
  };
}

async function runGate(
  harness: GateHarness,
  exec: DshToolExecution,
): Promise<{ readonly decision: DshPreExecuteDecision; readonly nextCalls: number }> {
  const spy = makeNext();
  const decision = await harness.gate(exec, spy.next);
  return { decision, nextCalls: spy.calls.length };
}

async function runTool(
  harness: GateHarness,
  toolName: string,
  args: Record<string, unknown>,
  exec: DshToolExecution,
): Promise<unknown> {
  const tool = harness.tools.tool(toolName);
  return tool.execute(args, exec as unknown as DshToolExecutionContext);
}

function editExec(
  harness: GateHarness,
  relativePath: string,
  options: {
    readonly toolName?: string;
    readonly sessionId?: string;
    readonly session?: DshSessionHandle;
    readonly parent?: symbol;
  } = {},
): DshToolExecution {
  return makeExec({
    name: options.toolName ?? "edit",
    args: { file_path: harness.fixture.absolutePath(relativePath), old_string: "a", new_string: "b" },
    cwd: harness.fixture.root,
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    ...(options.session !== undefined ? { session: options.session } : {}),
    ...(options.parent !== undefined ? { parent: options.parent } : {}),
  });
}

function bashExec(
  harness: GateHarness,
  command: string,
  options: { readonly sessionId?: string; readonly session?: DshSessionHandle } = {},
): DshToolExecution {
  return makeExec({
    name: "bash",
    args: { description: "git operation", command },
    cwd: harness.fixture.root,
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    ...(options.session !== undefined ? { session: options.session } : {}),
  });
}

async function runCheck(
  harness: GateHarness,
  args: Record<string, unknown>,
  options: { readonly sessionId?: string; readonly session?: DshSessionHandle } = {},
): Promise<void> {
  await runTool(
    harness,
    WIKIWIZ_CHECK_TOOL_NAME,
    { plan_summary: "verify guardrails", ...args },
    makeExec({
      name: WIKIWIZ_CHECK_TOOL_NAME,
      args: {},
      cwd: harness.fixture.root,
      ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
      ...(options.session !== undefined ? { session: options.session } : {}),
    }),
  );
}

async function runNodeRead(
  harness: GateHarness,
  nodeId: string,
  options: { readonly sessionId?: string } = {},
): Promise<void> {
  await runTool(
    harness,
    NODE_READ_TOOL_NAME,
    { node_id: nodeId, resolution: "L1" },
    makeExec({
      name: NODE_READ_TOOL_NAME,
      args: {},
      cwd: harness.fixture.root,
      ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    }),
  );
}

function denialReason(decision: DshPreExecuteDecision): string {
  assert.equal(decision.kind, "deny", `expected deny, got ${decision.kind}`);
  return decision.kind === "deny" ? decision.reason : "";
}

/** Builds one tracker issue-creation execution (defaults to Linear's create path). */
function trackerExec(
  harness: GateHarness,
  options: {
    readonly toolName?: string;
    readonly args?: Record<string, unknown>;
    readonly sessionId?: string;
    readonly session?: DshSessionHandle;
  } = {},
): DshToolExecution {
  return makeExec({
    name: options.toolName ?? "mcp__linear__save_issue",
    args: options.args ?? { team: "WizOS", title: "Ship the horizon gate" },
    cwd: harness.fixture.root,
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    ...(options.session !== undefined ? { session: options.session } : {}),
  });
}

// ============================================================================
// 1. Pure guardrail classification & resolution
// ============================================================================

describe("guardrail classification — only mutation-violable guardrails bind (D008)", () => {
  it("binds active landmines and killed approaches", () => {
    assert.equal(
      isGateGuardrailNode(
        fakeNode({ id: "l", type: "landmine", status: "active-truth", scopes: ["path:src/**"] }),
      ),
      true,
    );
    assert.equal(
      isGateGuardrailNode(
        fakeNode({ id: "k", type: "killed-approach", status: "active-truth" }),
      ),
      true,
    );
  });

  it("binds invariant-bearing specs and decisions only", () => {
    assert.equal(
      isGateGuardrailNode(
        fakeNode({
          id: "d-inv",
          type: "decision",
          status: "ratified-decision",
          invariants: { x: true },
        }),
      ),
      true,
    );
    assert.equal(
      isGateGuardrailNode(fakeNode({ id: "d-plain", type: "decision", status: "ratified-decision" })),
      false,
    );
    assert.equal(
      isGateGuardrailNode(
        fakeNode({ id: "s-inv", type: "spec", status: "active-truth", invariants: { x: 1 } }),
      ),
      true,
    );
    assert.equal(
      isGateGuardrailNode(fakeNode({ id: "s-plain", type: "spec", status: "active-truth" })),
      false,
    );
    assert.equal(
      isGateGuardrailNode(
        fakeNode({ id: "a-inv", type: "architecture", status: "active-truth", invariants: { x: 1 } }),
      ),
      false,
    );
  });

  it("never binds exploratory, hypothesis, superseded, or archived nodes (D003)", () => {
    for (const status of ["exploratory", "hypothesis", "superseded", "archived"] as const) {
      for (const type of ["landmine", "killed-approach", "decision", "spec"] as const) {
        assert.equal(
          isGateGuardrailNode(
            fakeNode({ id: `${type}-${status}`, type, status, invariants: { x: true } }),
          ),
          false,
          `${type}/${status} must not bind`,
        );
      }
    }
  });

  it("resolves by exact path, package glob, dedupe and deterministic order", () => {
    const nodes = [
      fakeNode({
        id: "b-guardrail",
        type: "landmine",
        status: "active-truth",
        scopes: ["path:src/billing/**", "domain:billing"],
      }),
      fakeNode({
        id: "a-guardrail",
        type: "decision",
        status: "ratified-decision",
        scopes: ["path:src/billing/charge.ts"],
        invariants: { cents: true },
      }),
      fakeNode({
        id: "unrelated",
        type: "landmine",
        status: "active-truth",
        scopes: ["path:docs/**"],
      }),
      fakeNode({
        id: "exploratory",
        type: "landmine",
        status: "exploratory",
        scopes: ["path:src/billing/**"],
      }),
    ];
    const resolved = resolveGateGuardrailsForPaths(nodes, [GUARDED_PATH]);
    assert.deepEqual(
      resolved.map((guardrail) => guardrail.nodeId),
      ["a-guardrail", "b-guardrail"],
    );
    assert.equal(resolved[0]?.kind, "invariant");
    assert.equal(resolved[1]?.kind, "landmine");
  });

  it("returns nothing for empty or workspace-escaping paths", () => {
    const nodes = [
      fakeNode({ id: "l", type: "landmine", status: "active-truth", scopes: ["path:src/**"] }),
    ];
    assert.deepEqual(resolveGateGuardrailsForPaths(nodes, []), []);
    assert.deepEqual(resolveGateGuardrailsForPaths(nodes, ["", "   "]), []);
    assert.deepEqual(resolveGateGuardrailsForPaths(nodes, ["../outside/file.ts"]), []);
  });

  it("normalizes absolute and relative file paths into workspace-relative form", () => {
    assert.equal(
      toWorkspaceRelativePath("/repo", "/repo/src/billing/charge.ts"),
      "src/billing/charge.ts",
    );
    assert.equal(
      toWorkspaceRelativePath("/repo", "src/billing/charge.ts"),
      "src/billing/charge.ts",
    );
    assert.equal(toWorkspaceRelativePath("/repo", "/repo"), null);
    assert.equal(toWorkspaceRelativePath("/repo", "/elsewhere/x.ts"), null);
    assert.equal(toWorkspaceRelativePath("/repo", "../x.ts"), null);
  });

  it("treats directory, glob, and repo-wide check entries as coverage", () => {
    assert.equal(pathIsCoveredByCheckEntry("src/billing/charge.ts", "src/billing/charge.ts"), true);
    assert.equal(pathIsCoveredByCheckEntry("src/billing/charge.ts", "src/billing"), true);
    assert.equal(pathIsCoveredByCheckEntry("src/billing/charge.ts", "src/billing/**"), true);
    assert.equal(pathIsCoveredByCheckEntry("src/billing/charge.ts", "src/*"), false);
    assert.equal(pathIsCoveredByCheckEntry("src/billing/charge.ts", "."), true);
    assert.equal(pathIsCoveredByCheckEntry("src/billing/charge.ts", "**"), true);
    assert.equal(pathIsCoveredByCheckEntry("src/billing/charge.ts", "src/other"), false);
  });

  it("keeps the canonical inspection tool-name contract in sync", () => {
    assert.deepEqual([...WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES].sort(), [
      "node_read",
      "wikiwiz_check",
    ]);
    assert.doesNotThrow(() =>
      assertGuardrailInspectionToolNames([
        "wikiwiz_check",
        "node_read",
        "edit",
        "bash",
        "graph_impact",
      ]),
    );
    assert.throws(
      () => assertGuardrailInspectionToolNames(["wikiwiz_check", "edit", "bash"]),
      /guardrail inspection tool drift/u,
    );
  });

  it("derives a stable per-session ledger key", () => {
    const agent = (sessionId?: string, id?: string, session?: DshSessionHandle) =>
      ({ id, sessionId, ctx: {} as DshAgentContext, ...(session ? { session } : {}) }) as unknown as DshAgentHandle;
    assert.equal(sessionKeyForAgent(agent("s-1", "a-1")), "session:s-1");
    assert.equal(sessionKeyForAgent(agent(undefined, "a-1")), "session:a-1");
    assert.equal(
      sessionKeyForAgent(agent("s-1", "a-1", makeSession("s-2", []))),
      "session:s-2",
    );
    assert.equal(sessionKeyForAgent(undefined), "session:anonymous");
  });
});

// ============================================================================
// 2. Zero-friction fast path
// ============================================================================

describe("pre-execute gate — zero friction on unguarded work", () => {
  it("allows an unguarded file edit without reading the vault", async () => {
    const harness = createHarness();
    try {
      const { decision, nextCalls } = await runGate(harness, editExec(harness, "src/utils/math.ts"));
      assert.equal(decision.kind, "allow");
      assert.equal(nextCalls, 1);
      assert.equal(harness.runtimeReads(), 1);
    } finally {
      harness.cleanup();
    }
  });

  it("allows non-mutating tools without resolving a workspace or reading the vault", async () => {
    const harness = createHarness();
    try {
      const { decision, nextCalls } = await runGate(
        harness,
        makeExec({ name: "read", args: { file_path: GUARDED_PATH }, cwd: harness.fixture.root }),
      );
      assert.equal(decision.kind, "allow");
      assert.equal(nextCalls, 1);
      assert.equal(harness.runtimeReads(), 0);
    } finally {
      harness.cleanup();
    }
  });

  it("is inert in a workspace without .wikiwiz/config.yaml", async () => {
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-plain-repo-"));
    try {
      fs.mkdirSync(path.join(plainDir, "src", "billing"), { recursive: true });
      fs.writeFileSync(path.join(plainDir, "src", "billing", "charge.ts"), "export {};\n", "utf8");
      const ledger = new SessionGuardrailLedger();
      let reads = 0;
      const gate = createWikiWizPreExecuteGate({
        ledger,
        guardrailCacheTtlMs: 0,
        openRuntime: (workspacePath: string) => {
          reads += 1;
          return openWorkspaceRuntime({ workspacePath, mode: "git-ref" });
        },
      });
      const spy = makeNext();
      const decision = await gate(
        makeExec({
          name: "edit",
          args: { file_path: path.join(plainDir, "src", "billing", "charge.ts") },
          cwd: plainDir,
        }),
        spy.next,
      );
      assert.equal(decision.kind, "allow");
      assert.equal(spy.calls.length, 1);
      assert.equal(reads, 0, "a non-WikiWiz workspace must never be opened as a vault");
    } finally {
      fs.rmSync(plainDir, { recursive: true, force: true });
    }
  });

  it("allows malformed arguments, non-string file_path, and missing file_path", async () => {
    const harness = createHarness();
    try {
      const malformed = await runGate(
        harness,
        makeExec({ name: "edit", args: "{not json", cwd: harness.fixture.root }),
      );
      assert.equal(malformed.decision.kind, "allow");
      assert.equal(malformed.nextCalls, 1);

      const nonString = await runGate(
        harness,
        makeExec({ name: "write", args: { file_path: 42 }, cwd: harness.fixture.root }),
      );
      assert.equal(nonString.decision.kind, "allow");

      const missing = await runGate(
        harness,
        makeExec({ name: "write", args: { content: "x" }, cwd: harness.fixture.root }),
      );
      assert.equal(missing.decision.kind, "allow");
      assert.equal(missing.nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("allows edits that escape the workspace boundary", async () => {
    const harness = createHarness();
    try {
      const { decision, nextCalls } = await runGate(
        harness,
        makeExec({
          name: "edit",
          args: { file_path: "/tmp/wikiwiz-outside-file.ts" },
          cwd: harness.fixture.root,
        }),
      );
      assert.equal(decision.kind, "allow");
      assert.equal(nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("allows any call when the agent exposes no working directory", async () => {
    const harness = createHarness();
    try {
      const { decision, nextCalls } = await runGate(
        harness,
        makeExec({ name: "edit", args: { file_path: GUARDED_PATH }, cwd: undefined }),
      );
      assert.equal(decision.kind, "allow");
      assert.equal(nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// 3. Guarded edit / write: deny once, then allow
// ============================================================================

describe("pre-execute gate — guarded edit/write deny-then-allow", () => {
  it("denies the first guarded edit with the locked formatter and does not run next()", async () => {
    const harness = createHarness();
    try {
      const { decision, nextCalls } = await runGate(harness, editExec(harness, GUARDED_PATH));
      const reason = denialReason(decision);
      assert.equal(nextCalls, 0, "a deny must never delegate to next()");
      assert.equal(decision.kind, "deny");
      if (decision.kind !== "deny") {
        return;
      }
      assert.equal(decision.info?.name, WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME);
      assert.equal(decision.info?.code, WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE);
      assert.ok(reason.includes("wikiwiz_check"), "denial must name the tool to run");
      assert.ok(reason.includes(GUARDED_PATH), "denial must name the governed path");
      assert.ok(reason.includes("plan_summary"), "denial must include the exact check call");
      for (const nodeId of GUARDED_NODE_IDS) {
        assert.ok(reason.includes(nodeId), `denial must summarize ${nodeId}`);
      }
      assert.ok(
        !reason.includes("decision-plain-no-invariants"),
        "invariant-free decisions must never appear as gate guardrails",
      );
      assert.ok(
        !reason.includes("landmine-exploratory-billing"),
        "unratified guardrails must never appear",
      );
      assert.ok(reason.length <= WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS);
    } finally {
      harness.cleanup();
    }
  });

  it("unlocks every later edit in scope after one wikiwiz_check", async () => {
    const harness = createHarness();
    try {
      assert.equal((await runGate(harness, editExec(harness, GUARDED_PATH))).decision.kind, "deny");

      await runCheck(harness, { paths: [GUARDED_PATH] });

      const retry = await runGate(harness, editExec(harness, GUARDED_PATH));
      assert.equal(retry.decision.kind, "allow");
      assert.equal(retry.nextCalls, 1);

      // Zero friction: a second, different governed file in the same scope passes immediately.
      const second = await runGate(harness, editExec(harness, "src/billing/invoice.ts"));
      assert.equal(second.decision.kind, "allow");
      assert.equal(second.nextCalls, 1);

      // The governed edits are remembered for the Git gate.
      assert.deepEqual(
        harness.ledger.pendingGovernedEdits("session:sess-gate").map((edit) => edit.path),
        [GUARDED_PATH, "src/billing/invoice.ts"],
      );
    } finally {
      harness.cleanup();
    }
  });

  it("gates write exactly like edit", async () => {
    const harness = createHarness();
    try {
      const denied = await runGate(
        harness,
        editExec(harness, GUARDED_PATH, { toolName: "write" }),
      );
      assert.equal(denied.decision.kind, "deny");
      assert.ok(denialReason(denied.decision).includes("`write`"));

      await runCheck(harness, { paths: [GUARDED_PATH] });
      const allowed = await runGate(
        harness,
        editExec(harness, GUARDED_PATH, { toolName: "write" }),
      );
      assert.equal(allowed.decision.kind, "allow");
    } finally {
      harness.cleanup();
    }
  });

  it("partial node_read coverage still denies; reading every guardrail unlocks", async () => {
    const harness = createHarness();
    try {
      await runNodeRead(harness, "landmine-billing-rounding");
      const partial = await runGate(harness, editExec(harness, GUARDED_PATH));
      const reason = denialReason(partial.decision);
      assert.ok(!reason.includes("landmine-billing-rounding"));
      assert.ok(reason.includes("killed-approach-global-cache"));
      assert.ok(reason.includes("decision-money-invariants"));

      await runNodeRead(harness, "killed-approach-global-cache");
      await runNodeRead(harness, "decision-money-invariants");
      const allowed = await runGate(harness, editExec(harness, GUARDED_PATH));
      assert.equal(allowed.decision.kind, "allow");
      assert.equal(allowed.nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("isolates coverage between sessions and re-asks a fresh session", async () => {
    const harness = createHarness();
    try {
      await runCheck(harness, { paths: [GUARDED_PATH] }, { sessionId: "sess-a" });
      assert.equal(
        (await runGate(harness, editExec(harness, GUARDED_PATH, { sessionId: "sess-a" }))).decision.kind,
        "allow",
      );
      assert.equal(
        (await runGate(harness, editExec(harness, GUARDED_PATH, { sessionId: "sess-b" }))).decision.kind,
        "deny",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("gates PTC nested sub-dispatches identically", async () => {
    const harness = createHarness();
    try {
      const parent = Symbol("ptc-root");
      const denied = await runGate(
        harness,
        editExec(harness, GUARDED_PATH, { parent }),
      );
      assert.equal(denied.decision.kind, "deny");

      await runCheck(harness, { paths: [GUARDED_PATH] });
      const allowed = await runGate(harness, editExec(harness, GUARDED_PATH, { parent }));
      assert.equal(allowed.decision.kind, "allow");
    } finally {
      harness.cleanup();
    }
  });

  it("gates docs landmines for docs paths but not for unrelated source paths", async () => {
    const harness = createHarness();
    try {
      const docs = await runGate(harness, editExec(harness, "docs/readme.md"));
      assert.equal(docs.decision.kind, "deny");
      await runCheck(harness, { paths: ["docs/readme.md"] });
      assert.equal((await runGate(harness, editExec(harness, "docs/readme.md"))).decision.kind, "allow");
      assert.equal((await runGate(harness, editExec(harness, UNGUARDED_PATH))).decision.kind, "allow");
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// 4. Pre-commit / pre-push Git gate
// ============================================================================

describe("pre-execute gate — post-edit Git operation gate", () => {
  async function editThenCheck(harness: GateHarness): Promise<void> {
    assert.equal((await runGate(harness, editExec(harness, GUARDED_PATH))).decision.kind, "deny");
    await runCheck(harness, { paths: [GUARDED_PATH] });
    assert.equal((await runGate(harness, editExec(harness, GUARDED_PATH))).decision.kind, "allow");
  }

  it("denies git commit until the governed edit passes through wikiwiz_check again", async () => {
    const harness = createHarness();
    try {
      await editThenCheck(harness);

      const denied = await runGate(harness, bashExec(harness, 'git commit -m "ship it"'));
      const reason = denialReason(denied.decision);
      assert.equal(denied.nextCalls, 0);
      assert.ok(reason.includes("git commit"));
      assert.ok(reason.includes("changes_summary"), "a post-edit check must ask for changes_summary");
      assert.ok(reason.includes(GUARDED_PATH));
      assert.ok(
        denialReason(denied.decision).length <= WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS,
      );

      await runCheck(harness, {
        paths: [GUARDED_PATH],
        plan_summary: "verify the charge fix",
        changes_summary: "switched money to integer cents",
      });
      const allowed = await runGate(harness, bashExec(harness, 'git commit -m "ship it"'));
      assert.equal(allowed.decision.kind, "allow");
      assert.equal(allowed.nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("gates push, merge, gh pr create, and git -C variants", async () => {
    const harness = createHarness();
    try {
      await editThenCheck(harness);
      for (const command of [
        "git push origin main",
        "git merge --no-ff feature",
        "gh pr create --fill",
        "git -C repo commit -m x",
        "cd repo && git commit -m chained",
      ]) {
        assert.equal(
          (await runGate(harness, bashExec(harness, command))).decision.kind,
          "deny",
          `expected deny for ${command}`,
        );
      }
      await runCheck(harness, {
        paths: [GUARDED_PATH],
        plan_summary: "verify",
        changes_summary: "done",
      });
      for (const command of ["git push origin main", "git merge --no-ff feature", "gh pr create --fill"]) {
        assert.equal(
          (await runGate(harness, bashExec(harness, command))).decision.kind,
          "allow",
          `expected allow for ${command}`,
        );
      }
    } finally {
      harness.cleanup();
    }
  });

  it("allows benign bash and never false-positives on quoted strings", async () => {
    const harness = createHarness();
    try {
      await editThenCheck(harness);
      for (const command of [
        "git status --short",
        'echo "git commit"',
        "echo 'git push'",
        "# git commit in a comment",
        "npm test",
      ]) {
        const { decision } = await runGate(harness, bashExec(harness, command));
        assert.equal(decision.kind, "allow", `expected allow for ${command}`);
      }
      // The pending edit survives the benign calls.
      assert.equal(harness.ledger.pendingGovernedEdits("session:sess-gate").length, 1);

      const nonString = await runGate(
        harness,
        makeExec({ name: "bash", args: { command: 42 }, cwd: harness.fixture.root }),
      );
      assert.equal(nonString.decision.kind, "allow");
    } finally {
      harness.cleanup();
    }
  });

  it("does not gate a commit after only unguarded edits", async () => {
    const harness = createHarness();
    try {
      assert.equal((await runGate(harness, editExec(harness, UNGUARDED_PATH))).decision.kind, "allow");
      assert.equal(
        (await runGate(harness, bashExec(harness, 'git commit -m "math fix"'))).decision.kind,
        "allow",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("node_read coverage alone never satisfies the post-edit Git check", async () => {
    const harness = createHarness();
    try {
      for (const nodeId of GUARDED_NODE_IDS) {
        await runNodeRead(harness, nodeId);
      }
      assert.equal((await runGate(harness, editExec(harness, GUARDED_PATH))).decision.kind, "allow");
      assert.equal(
        (await runGate(harness, bashExec(harness, 'git commit -m "x"'))).decision.kind,
        "deny",
      );
      await runCheck(harness, {
        paths: [GUARDED_PATH],
        plan_summary: "verify",
        changes_summary: "done",
      });
      assert.equal(
        (await runGate(harness, bashExec(harness, 'git commit -m "x"'))).decision.kind,
        "allow",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("clears a pending edit covered by a directory-scoped check", async () => {
    const harness = createHarness();
    try {
      await editThenCheck(harness);
      await runCheck(harness, {
        paths: ["src/billing"],
        plan_summary: "verify the package",
        changes_summary: "cents",
      });
      assert.equal(
        (await runGate(harness, bashExec(harness, 'git commit -m "x"'))).decision.kind,
        "allow",
      );
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// 5. Resume hydration from the committed session log
// ============================================================================

describe("pre-execute gate — resume hydration from tool/call events", () => {
  it("restores coverage from a successful historical wikiwiz_check", async () => {
    const session = makeSession("sess-resume", [
      toolCallEvent("c1", WIKIWIZ_CHECK_TOOL_NAME, {
        paths: [GUARDED_PATH],
        plan_summary: "checked earlier",
      }),
      toolResultEvent("c1"),
    ]);
    const harness = createHarness();
    try {
      const { decision, nextCalls } = await runGate(
        harness,
        editExec(harness, GUARDED_PATH, { sessionId: "sess-resume", session }),
      );
      assert.equal(decision.kind, "allow", "resume must not re-ask a completed check");
      assert.equal(nextCalls, 1);
      assert.equal(harness.runtimeReads(), 1);
    } finally {
      harness.cleanup();
    }
  });

  it("ignores failed and interrupted historical checks", async () => {
    const failed = makeSession("sess-failed", [
      toolCallEvent("c1", WIKIWIZ_CHECK_TOOL_NAME, { paths: [GUARDED_PATH], plan_summary: "x" }),
      toolResultEvent("c1", { isError: true }),
    ]);
    const interrupted = makeSession("sess-interrupted", [
      toolCallEvent("c1", WIKIWIZ_CHECK_TOOL_NAME, { paths: [GUARDED_PATH], plan_summary: "x" }),
    ]);
    const harness = createHarness();
    try {
      assert.equal(
        (await runGate(
          harness,
          editExec(harness, GUARDED_PATH, { sessionId: "sess-failed", session: failed }),
        )).decision.kind,
        "deny",
      );
      assert.equal(
        (await runGate(
          harness,
          editExec(harness, GUARDED_PATH, { sessionId: "sess-interrupted", session: interrupted }),
        )).decision.kind,
        "deny",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("restores node_read coverage for one guardrail", async () => {
    const session = makeSession("sess-read", [
      toolCallEvent("c1", NODE_READ_TOOL_NAME, { node_id: "landmine-billing-rounding" }),
      toolResultEvent("c1"),
    ]);
    const harness = createHarness();
    try {
      const { decision } = await runGate(
        harness,
        editExec(harness, GUARDED_PATH, { sessionId: "sess-read", session }),
      );
      const reason = denialReason(decision);
      assert.ok(!reason.includes("landmine-billing-rounding"));
      assert.ok(reason.includes("decision-money-invariants"));
    } finally {
      harness.cleanup();
    }
  });

  it("restores governed edits from tool/result meta.path and gates the commit", async () => {
    const harness = createHarness();
    try {
      const absolute = harness.fixture.absolutePath(GUARDED_PATH);
      harness.fixture.write(GUARDED_PATH, "export const charge = 1;\n");
      harness.fixture.gitCommitAll("add charge");
      const session = makeSession("sess-edits", [
        toolCallEvent("c1", "edit", { file_path: absolute }),
        toolResultEvent("c1", { metaPath: absolute }),
      ]);
      const denied = await runGate(
        harness,
        bashExec(harness, 'git commit -m "resumed"', { sessionId: "sess-edits", session }),
      );
      const reason = denialReason(denied.decision);
      assert.ok(reason.includes(GUARDED_PATH), "hydrated absolute paths must display workspace-relative");
      assert.ok(reason.includes("landmine-billing-rounding"));

      await runCheck(
        harness,
        { paths: [GUARDED_PATH], plan_summary: "verify", changes_summary: "done" },
        { sessionId: "sess-edits", session },
      );
      assert.equal(
        (await runGate(
          harness,
          bashExec(harness, 'git commit -m "resumed"', { sessionId: "sess-edits", session }),
        )).decision.kind,
        "allow",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("hydrates once per session and reports alreadyHydrated", () => {
    const ledger = new SessionGuardrailLedger();
    const session = makeSession("sess-once", [
      toolCallEvent("c1", WIKIWIZ_CHECK_TOOL_NAME, { paths: [GUARDED_PATH], plan_summary: "x" }),
      toolResultEvent("c1"),
    ]);
    const first = ledger.hydrateFromSession(session);
    assert.equal(first.alreadyHydrated, false);
    assert.equal(first.replayedInspections, 1);
    assert.equal(first.scannedEvents, 2);
    const second = ledger.hydrateFromSession(session);
    assert.equal(second.alreadyHydrated, true);
    assert.equal(second.replayedInspections, 0);
  });

  it("never throws on hostile or malformed session logs", () => {
    const ledger = new SessionGuardrailLedger();
    const hostile = makeSession("sess-hostile", [], { hostile: true });
    assert.doesNotThrow(() => ledger.hydrateFromSession(hostile));

    const malformed = makeSession("sess-malformed", [
      { type: "tool/call", data: { callId: "c1", name: WIKIWIZ_CHECK_TOOL_NAME, arguments: "{bad" } },
      toolResultEvent("c1"),
      { type: "tool/call", data: null },
      { type: "tool/result", data: {} },
      { type: "tool/result", data: { message: { toolCallId: "ghost" } } },
    ]);
    const summary = ledger.hydrateFromSession(malformed);
    assert.equal(summary.replayedInspections, 0);
    assert.equal(ledger.isNodeCovered("session:sess-malformed", { id: "x", scopes: [] }), false);
  });

  it("falls back to probing session.seq when the surface has no nodes", () => {
    const ledger = new SessionGuardrailLedger();
    const session = makeSession(
      "sess-seq",
      [
        toolCallEvent("c1", NODE_READ_TOOL_NAME, { node_id: "landmine-billing-rounding" }),
        toolResultEvent("c1"),
      ],
      { withSurface: false },
    );
    const summary = ledger.hydrateFromSession(session);
    assert.equal(summary.replayedInspections, 1);
    assert.equal(
      ledger.isNodeCovered("session:sess-seq", {
        id: "landmine-billing-rounding",
        scopes: ["path:src/billing/**"] as readonly ScopeSelector[],
      }),
      true,
    );
  });

  it("hydrates and observes PTC tool/ptc-dispatch inspections and governed edits (D008)", async () => {
    const harness = createHarness();
    try {
      const absolute = harness.fixture.absolutePath(GUARDED_PATH);
      harness.fixture.write(GUARDED_PATH, "export const charge = 1;\n");
      harness.fixture.gitCommitAll("add charge");

      const session = makeSession("sess-ptc", [
        {
          type: "tool/ptc-dispatch",
          data: {
            rootCallId: "r1",
            parentCallId: "r1",
            subCallId: "s1",
            name: WIKIWIZ_CHECK_TOOL_NAME,
            arguments: { paths: ["src/other/**"], plan_summary: "failed check" },
            isError: true,
          },
        },
        {
          type: "tool/ptc-dispatch",
          data: {
            rootCallId: "r1",
            parentCallId: "r1",
            subCallId: "s2",
            name: WIKIWIZ_CHECK_TOOL_NAME,
            arguments: { paths: [GUARDED_PATH], plan_summary: "plan" },
            isError: false,
          },
        },
        {
          type: "tool/ptc-dispatch",
          data: {
            rootCallId: "r1",
            parentCallId: "r1",
            subCallId: "s3",
            name: "edit",
            arguments: { file_path: absolute },
            isError: false,
            meta: { path: absolute },
          },
        },
      ]);

      // Pre-resume PTC check covers subsequent edits in `src/billing/**`, while pre-resume PTC edit
      // still requires post-edit verification before `git commit`.
      assert.equal(
        (await runGate(harness, editExec(harness, GUARDED_PATH, { sessionId: "sess-ptc", session }))).decision.kind,
        "allow",
      );
      assert.equal(
        (
          await runGate(
            harness,
            bashExec(harness, 'git commit -m "ptc"', { sessionId: "sess-ptc", session }),
          )
        ).decision.kind,
        "deny",
      );

      // Failed PTC check was ignored (`src/other/**` not covered).
      assert.equal(
        harness.ledger.isNodeCovered("session:sess-ptc", {
          id: "landmine-other",
          scopes: ["path:src/other/**"] as readonly ScopeSelector[],
        }),
        false,
      );

      // Live `session/event` observation of a post-edit PTC `wikiwiz_check` clears the pending edit.
      harness.ledger.observeSessionEvent(session, {
        seq: 99,
        type: "tool/ptc-dispatch",
        data: {
          rootCallId: "r2",
          parentCallId: "r2",
          subCallId: "s4",
          name: WIKIWIZ_CHECK_TOOL_NAME,
          arguments: { paths: [GUARDED_PATH], plan_summary: "verify", changes_summary: "done" },
          isError: false,
        },
      });
      assert.equal(
        (
          await runGate(
            harness,
            bashExec(harness, 'git commit -m "ptc"', { sessionId: "sess-ptc", session }),
          )
        ).decision.kind,
        "allow",
      );
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// 6. Registration, disposers, and live session observation
// ============================================================================

describe("pre-execute gate — Two-Horizon tracker creation gate (D009 / D011)", () => {
  it("denies the first tracker issue creation once and names the governance read", async () => {
    const harness = createHarness({ nodes: TWO_HORIZON_NODES });
    try {
      const { decision, nextCalls } = await runGate(harness, trackerExec(harness));
      const reason = denialReason(decision);
      assert.equal(nextCalls, 0, "a deny must never delegate to next()");
      if (decision.kind !== "deny") {
        return;
      }
      assert.equal(decision.info?.name, WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME);
      assert.equal(decision.info?.code, WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE);
      assert.ok(reason.includes("mcp__linear__save_issue"), "denial names the paused call");
      assert.ok(reason.includes("node_read"), "denial names the tool to run");
      assert.ok(
        reason.includes("arch-federated-context-and-execution-seam"),
        "denial names the exact governance node",
      );
      assert.ok(reason.length <= WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS);
      assert.ok(
        !reason.includes("{"),
        "denial prose must stay free of raw JSON object literals",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("delivers at most one deny per session, then passes every later tracker call", async () => {
    const harness = createHarness({ nodes: TWO_HORIZON_NODES });
    try {
      assert.equal((await runGate(harness, trackerExec(harness))).decision.kind, "deny");

      const second = await runGate(
        harness,
        trackerExec(harness, {
          toolName: "mcp__github__issue_write",
          args: { method: "create", owner: "acme", repo: "app", title: "Follow-up" },
        }),
      );
      assert.equal(second.decision.kind, "allow");
      assert.equal(second.nextCalls, 1);

      const third = await runGate(
        harness,
        trackerExec(harness, { args: { team: "WizOS", title: "Third ticket" } }),
      );
      assert.equal(third.decision.kind, "allow");

      // A different session receives its own single prompt.
      const other = await runGate(harness, trackerExec(harness, { sessionId: "sess-other" }));
      assert.equal(other.decision.kind, "deny");
    } finally {
      harness.cleanup();
    }
  });

  it("unlocks after node_read inspects the Two-Horizon governance", async () => {
    const harness = createHarness({ nodes: TWO_HORIZON_NODES });
    try {
      assert.equal((await runGate(harness, trackerExec(harness))).decision.kind, "deny");
      await runNodeRead(harness, "arch-federated-context-and-execution-seam");

      const retry = await runGate(harness, trackerExec(harness));
      assert.equal(retry.decision.kind, "allow");
      assert.equal(retry.nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("treats a scope-covering wikiwiz_check as inspecting the governance", async () => {
    const harness = createHarness({ nodes: TWO_HORIZON_NODES });
    try {
      // `D009` is scope-matched to `src/billing/**`, so the check records its node ID.
      await runCheck(harness, { paths: [GUARDED_PATH] });

      const tracker = await runGate(harness, trackerExec(harness));
      assert.equal(tracker.decision.kind, "allow");
      assert.equal(tracker.nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("stays zero-friction in a vault without Two-Horizon governance", async () => {
    const harness = createHarness();
    try {
      const { decision, nextCalls } = await runGate(harness, trackerExec(harness));
      assert.equal(decision.kind, "allow");
      assert.equal(nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("is inert for tracker updates, non-creating tools, and non-WikiWiz workspaces", async () => {
    const harness = createHarness({ nodes: TWO_HORIZON_NODES });
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-plain-tracker-"));
    try {
      const update = await runGate(
        harness,
        trackerExec(harness, { args: { id: "WOS-1", state: "Done" } }),
      );
      assert.equal(update.decision.kind, "allow");

      const githubUpdate = await runGate(
        harness,
        trackerExec(harness, {
          toolName: "mcp__github__issue_write",
          args: { method: "update", issue_number: 7 },
        }),
      );
      assert.equal(githubUpdate.decision.kind, "allow");

      const list = await runGate(
        harness,
        trackerExec(harness, { toolName: "mcp__linear__list_issues", args: { team: "WizOS" } }),
      );
      assert.equal(list.decision.kind, "allow");

      const plain = await runGate(
        harness,
        makeExec({
          name: "mcp__linear__save_issue",
          args: { team: "WizOS", title: "Plain repo ticket" },
          cwd: plainDir,
        }),
      );
      assert.equal(plain.decision.kind, "allow");
    } finally {
      fs.rmSync(plainDir, { recursive: true, force: true });
      harness.cleanup();
    }
  });

  it("never re-asks after resume hydration sees a historical tracker call", async () => {
    const session = makeSession("sess-tracker-resume", [
      toolCallEvent("call-prior", "mcp__linear__save_issue", {
        team: "WizOS",
        title: "Prior ticket",
      }),
      toolResultEvent("call-prior"),
    ]);
    const harness = createHarness({ nodes: TWO_HORIZON_NODES });
    try {
      const { decision, nextCalls } = await runGate(
        harness,
        trackerExec(harness, { sessionId: "sess-tracker-resume", session }),
      );
      assert.equal(decision.kind, "allow");
      assert.equal(nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("unlocks a resumed session whose log already inspected the governance", async () => {
    const session = makeSession("sess-tracker-read", [
      toolCallEvent("call-read", NODE_READ_TOOL_NAME, {
        node_id: "arch-federated-context-and-execution-seam",
        resolution: "L1",
      }),
      toolResultEvent("call-read"),
    ]);
    const harness = createHarness({ nodes: TWO_HORIZON_NODES });
    try {
      const { decision, nextCalls } = await runGate(
        harness,
        trackerExec(harness, { sessionId: "sess-tracker-read", session }),
      );
      assert.equal(decision.kind, "allow");
      assert.equal(nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });
});

describe("registerWikiWizPreExecuteGate", () => {
  it("mounts a prepended tools/pre-execute listener plus a session/event observer", () => {
    const listeners = new Map<string, Array<(...args: any[]) => unknown>>();
    const optionsSeen: Array<{ readonly prepend?: boolean }> = [];
    const ctx = {
      on(event: string, listener: (...args: any[]) => unknown, options?: { prepend?: boolean }) {
        optionsSeen.push(options ?? {});
        const bucket = listeners.get(event) ?? [];
        bucket.push(listener);
        listeners.set(event, bucket);
        return () => {
          const current = listeners.get(event) ?? [];
          const index = current.indexOf(listener);
          if (index >= 0) {
            current.splice(index, 1);
          }
        };
      },
    } as unknown as DshHostContext;

    const ledger = new SessionGuardrailLedger();
    const dispose = registerWikiWizPreExecuteGate(ctx, { ledger, guardrailCacheTtlMs: 0 });
    assert.equal(listeners.get("tools/pre-execute")?.length, 1);
    assert.equal(listeners.get("session/event")?.length, 1);
    assert.equal(optionsSeen[0]?.prepend, true);

    dispose();
    assert.equal(listeners.get("tools/pre-execute")?.length ?? 0, 0);
    assert.equal(listeners.get("session/event")?.length ?? 0, 0);
  });

  it("observes live tool calls/results and records only successful checks", () => {
    const host = createFakeWaterfallHost();
    const ledger = new SessionGuardrailLedger();
    const dispose = registerWikiWizPreExecuteGate(host.ctx, { ledger, observeSessionEvents: true });

    const session = makeSession("sess-live", []);
    host.emit("session/event", session, {
      seq: 0,
      type: "tool/call",
      data: { callId: "c1", name: WIKIWIZ_CHECK_TOOL_NAME, arguments: '{"paths":["src/billing/charge.ts"],"plan_summary":"x"}' },
    });
    host.emit("session/event", session, {
      seq: 1,
      type: "tool/result",
      data: { message: { toolCallId: "c1", isError: false } },
    });
    assert.equal(
      ledger.isNodeCovered("session:sess-live", {
        id: "landmine-billing-rounding",
        scopes: ["path:src/billing/**"] as readonly ScopeSelector[],
      }),
      true,
    );
    dispose();
  });

  it("is a benign no-op without ctx.on and skips observation when disabled", () => {
    const bare = {} as DshHostContext;
    assert.doesNotThrow(() => registerWikiWizPreExecuteGate(bare)());

    const host = createFakeWaterfallHost();
    const dispose = registerWikiWizPreExecuteGate(host.ctx, { observeSessionEvents: false });
    assert.equal(host.listeners.get("tools/pre-execute")?.length, 1);
    assert.equal(host.listeners.get("session/event"), undefined);
    dispose();
  });
});

// ============================================================================
// 7. Adversarial robustness & cache behaviour
// ============================================================================

describe("pre-execute gate — failure and cache behaviour", () => {
  it("fails open (and warns) when the vault cannot be read", async () => {
    const warnings: string[] = [];
    const harness = createHarness({
      openRuntime: () => {
        throw new Error("vault exploded");
      },
      warn: (message) => {
        warnings.push(message);
      },
    });
    try {
      const { decision, nextCalls } = await runGate(harness, editExec(harness, GUARDED_PATH));
      assert.equal(decision.kind, "allow", "an unreadable vault must never brick editing");
      assert.equal(nextCalls, 1);
      assert.equal(warnings.length, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("picks up a new landmine when the cache is disabled", async () => {
    const harness = createHarness({ cacheTtlMs: 0 });
    try {
      assert.equal((await runGate(harness, editExec(harness, UNGUARDED_PATH))).decision.kind, "allow");
      harness.fixture.writeNode({
        id: "landmine-src-utils",
        type: "landmine",
        status: "active-truth",
        scopes: ["path:src/utils/**"],
        body: "Newly ratified trap for utils.",
      });
      harness.fixture.gitCommitAll("add utils landmine");
      const { decision } = await runGate(harness, editExec(harness, UNGUARDED_PATH));
      assert.equal(decision.kind, "deny");
      assert.ok(denialReason(decision).includes("landmine-src-utils"));
    } finally {
      harness.cleanup();
    }
  });

  it("honours the guardrail cache TTL and expiry", async () => {
    let clock = 1_000;
    const harness = createHarness({
      cacheTtlMs: 60_000,
      now: () => clock,
    });
    try {
      assert.equal((await runGate(harness, editExec(harness, UNGUARDED_PATH))).decision.kind, "allow");
      harness.fixture.writeNode({
        id: "landmine-src-utils",
        type: "landmine",
        status: "active-truth",
        scopes: ["path:src/utils/**"],
        body: "Newly ratified trap for utils.",
      });
      harness.fixture.gitCommitAll("add utils landmine");

      // Within the window the cached index is served (documented 30s freshness).
      assert.equal((await runGate(harness, editExec(harness, UNGUARDED_PATH))).decision.kind, "allow");

      clock += 60_001;
      assert.equal((await runGate(harness, editExec(harness, UNGUARDED_PATH))).decision.kind, "deny");
    } finally {
      harness.cleanup();
    }
  });

  it("bounds sessions and de-duplicates repeated coverage records", () => {
    const ledger = new SessionGuardrailLedger({ maxSessions: 2 });
    ledger.recordInspectedNode("s1", "a");
    ledger.recordInspectedNode("s2", "b");
    assert.equal(ledger.size, 2);
    ledger.recordInspectedNode("s3", "c");
    assert.equal(ledger.size, 2);
    assert.equal(ledger.hasSession("s1"), false, "oldest session must be evicted");

    ledger.reset();
    ledger.recordCheck("s", { paths: [GUARDED_PATH] });
    const second = ledger.recordCheck("s", { paths: [GUARDED_PATH] });
    assert.equal(second.addedScopes, 0, "repeated checks must not grow unbounded state");
    assert.ok(ledger.isNodeCovered("s", {
      id: "landmine-billing-rounding",
      scopes: ["path:src/billing/**"] as readonly ScopeSelector[],
    }));
  });
});
