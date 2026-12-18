/**
 * End-to-end Host integration test (`WOS-5`, `test/host/host-integration.test.ts`).
 *
 * Mounts the real plugin `apply(ctx)` on a full fake Host (tools + skills + connection + `on`) over
 * a disposable Git-backed WikiWiz fixture, then proves the acceptance surfaces compose:
 *
 * 1. `ctx.tools` gets exactly `context_compile`, `node_read`, `graph_impact`, `proposals_submit`.
 * 2. `ctx.skills` gets the bundled `wikiwiz` provider at rank `600` (model + user invocable,
 *    `SKILL.md` < 7,500 chars).
 * 3. `/api/wikiwiz/rpc` round-trips every read method against the live working tree, applies a
 *    governed Atlas write, and stages + reviews a proposal with telemetry.
 * 4. Model-facing tools execute against canonical `refs/heads/main` (`D001`) while the RPC surface
 *    sees the uncommitted working-tree edit — the documented WOS-5 read-mode split.
 * 5. `tools/pre-execute` (`D008` / `WOS-55`) is mounted prepended, shares ONE ledger with the
 *    `wikiwiz_check` tool (deny once → check → allow → post-edit Git gate), and every listener is
 *    disposed in reverse registration order.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  BUNDLED_SKILL_RANK,
  DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  WIKIWIZ_ALL_HOST_TOOL_NAMES,
  WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE,
  WIKIWIZ_RPC_ROUTE_PATH,
  WIKIWIZ_SKILL_MAX_CHARS,
  WIKIWIZ_SKILL_NAME,
  WIKIWIZ_SKILL_PROVIDER_NAME,
} from "../../src/contracts/index.js";
import type {
  DshConnectionPeer,
  DshDisposer,
  DshHostContext,
  DshPreExecuteDecision,
  DshPreExecuteListener,
  DshSessionEventRecord,
  DshSessionHandle,
  DshSkillCandidate,
  DshSkillDefinition,
  DshSkillProvider,
  DshSkillProviderControl,
  DshToolDefinition,
  DshToolExecutionContext,
  DshToolExecution,
} from "../../src/contracts/index.js";
import { discoverDshVaultPaths } from "../../src/host/dsh-workspaces.js";
import { apply } from "../../src/index.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { VaultFixture } from "./helpers/vault-fixture.js";

const OWNER_PEER: DshConnectionPeer = { principal: { kind: "owner" } };

interface RpcResult {
  readonly status: number;
  readonly body: Record<string, any>;
}

interface HostHarness {
  readonly fixture: VaultFixture;
  readonly toolDefinitions: ReadonlyMap<string, DshToolDefinition<any, any>>;
  readonly skillProvider: DshSkillProvider;
  readonly route: {
    readonly path: string;
    readonly methods: readonly string[];
    readonly requestBody: string;
    readonly fetch: (request: Request, peer?: DshConnectionPeer) => Promise<Response>;
  };
  readonly dispose: DshDisposer;
  /** Host `on()` registrations in call order, keyed `<event>#<n>`. */
  readonly listenerRegistrations: readonly string[];
  /** Listener disposals in the order the plugin disposed them. */
  readonly listenerDisposals: readonly string[];
  /** `prepend` flags passed to `ctx.on`, keyed by registration id. */
  readonly listenerPrependFlags: ReadonlyMap<string, boolean>;
  rpc(body: unknown, peer?: DshConnectionPeer): Promise<RpcResult>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { readonly signal?: AbortSignal; readonly workspacePath?: string | null },
  ): Promise<any>;
  /** Runs the mounted `tools/pre-execute` waterfall for one synthetic tool execution. */
  dispatchPreExecute(input: {
    readonly name: string;
    readonly arguments?: unknown;
    readonly agent?: unknown;
  }): Promise<DshPreExecuteDecision>;
  cleanup(): void;
}

interface FakeHostListener {
  readonly id: string;
  readonly event: string;
  readonly prepend: boolean;
  readonly listener: (...args: any[]) => unknown;
}

/** One synthetic agent handle bound to the fixture root (the gate resolves its workspace from it). */
function createGateAgent(root: string): unknown {
  return {
    id: "agent-fixture",
    sessionId: "session-fixture",
    ctx: {
      get: (key: string) => (key === "workingDirectory" ? root : undefined),
    },
  };
}

function runFixtureGit(root: string, args: readonly string[]): string {
  return execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.name=WikiWiz Integration",
      "-c",
      "user.email=wikiwiz-integration@example.com",
      ...args,
    ],
    { encoding: "utf8" },
  );
}

function writeDshWorkspaceStorage(
  dshHome: string,
  entries: ReadonlyArray<{ readonly path: string; readonly updatedAt: string }>,
): void {
  fs.mkdirSync(path.join(dshHome, "storages"), { recursive: true });
  const workspaces: Record<string, { path: string; updatedAt: string }> = {};
  entries.forEach((entry, index) => {
    workspaces[`ws${index + 1}`] = { path: entry.path, updatedAt: entry.updatedAt };
  });
  fs.writeFileSync(
    path.join(dshHome, "storages", "workspace.json"),
    JSON.stringify({ unit: { name: "workspace", version: 2 }, tables: { workspaces } }),
    "utf8",
  );
}

async function createHostHarness(): Promise<HostHarness> {
  const fixture = createVaultFixture();
  const previousWorkspace = process.env.WIKIWIZ_WORKSPACE;
  process.env.WIKIWIZ_WORKSPACE = fixture.root;

  const toolDefinitions = new Map<string, DshToolDefinition<any, any>>();
  const toolDisposers: DshDisposer[] = [];
  let skillProvider: DshSkillProvider | null = null;
  let route: HostHarness["route"] | null = null;
  let routeDisposed = false;

  const listeners: FakeHostListener[] = [];
  const listenerRegistrations: string[] = [];
  const listenerDisposals: string[] = [];
  const listenerPrependFlags = new Map<string, boolean>();

  const on = (
    event: string,
    listener: (...args: any[]) => unknown,
    options?: { readonly prepend?: boolean },
  ): DshDisposer => {
    const prepend = options?.prepend === true;
    const id = `${event}#${listenerRegistrations.length}`;
    const entry: FakeHostListener = { id, event, prepend, listener };
    if (prepend) {
      const firstForEvent = listeners.findIndex((candidate) => candidate.event === event);
      if (firstForEvent === -1) {
        listeners.push(entry);
      } else {
        listeners.splice(firstForEvent, 0, entry);
      }
    } else {
      listeners.push(entry);
    }
    listenerRegistrations.push(id);
    listenerPrependFlags.set(id, prepend);
    let disposed = false;
    return () => {
      if (disposed) {
        return;
      }
      disposed = true;
      const index = listeners.indexOf(entry);
      if (index !== -1) {
        listeners.splice(index, 1);
      }
      listenerDisposals.push(id);
    };
  };

  const tools = {
    register<TArgs, TResult>(definition: DshToolDefinition<TArgs, TResult>): DshDisposer {
      toolDefinitions.set(definition.name, definition as DshToolDefinition<any, any>);
      return () => {
        toolDefinitions.delete(definition.name);
      };
    },
  };

  const skills = {
    registerProvider<TLocator>(create: (control: DshSkillProviderControl) => DshSkillProvider<TLocator>): DshDisposer {
      skillProvider = create({
        signal: new AbortController().signal,
        invalidate: () => {},
      }) as unknown as DshSkillProvider;
      return () => {
        skillProvider = null;
      };
    },
    register(): DshDisposer {
      return () => {};
    },
  };

  const ctx = {
    tools,
    skills,
    connection: {
      fetch: {
        register(definition: unknown): DshDisposer {
          route = definition as unknown as HostHarness["route"];
          return () => {
            routeDisposed = true;
          };
        },
      },
    },
    on,
  } as unknown as DshHostContext;

  const dispose = apply(ctx);
  // The registrations happen inside `apply`; cast through `unknown` so TS keeps the harness types
  // (and `assert.ok` still fails the test loudly if a registration is missing at runtime).
  const provider = skillProvider as unknown as DshSkillProvider;
  const registeredRoute = route as unknown as HostHarness["route"];
  assert.ok(provider, "expected bundled skill provider to be registered");
  assert.ok(registeredRoute, "expected /api/wikiwiz/rpc route to be registered");

  const runPreExecuteWaterfall = async (
    exec: DshToolExecution,
  ): Promise<DshPreExecuteDecision> => {
    const waterfall = listeners.filter((entry) => entry.event === "tools/pre-execute");
    const step = async (index: number): Promise<DshPreExecuteDecision> => {
      const entry = waterfall[index];
      if (entry === undefined) {
        return { kind: "allow" };
      }
      return (await entry.listener(exec, () => step(index + 1))) as DshPreExecuteDecision;
    };
    return step(0);
  };

  const harness: HostHarness = {
    fixture,
    toolDefinitions,
    skillProvider: provider,
    route: registeredRoute,
    dispose,
    listenerRegistrations,
    listenerDisposals,
    listenerPrependFlags,
    async rpc(body, peer = OWNER_PEER): Promise<RpcResult> {
      const response = await registeredRoute.fetch(
        new Request(`http://127.0.0.1${WIKIWIZ_RPC_ROUTE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
        peer,
      );
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    },
    async callTool(name, args, options = {}): Promise<any> {
      const definition = toolDefinitions.get(name);
      assert.ok(definition, `expected tool "${name}" to be registered`);
      const workingDirectory =
        options.workspacePath === null ? undefined : (options.workspacePath ?? fixture.root);
      const exec = {
        signal: options.signal ?? new AbortController().signal,
        agent: {
          id: "agent-fixture",
          sessionId: "session-fixture",
          ctx: {
            get: (key: string) => (key === "workingDirectory" ? workingDirectory : undefined),
          },
        },
      } as unknown as DshToolExecutionContext;
      return definition.execute(args, exec);
    },
    async dispatchPreExecute(input): Promise<DshPreExecuteDecision> {
      const exec = {
        callId: "call-pre-execute",
        rootCallId: "call-pre-execute",
        token: Symbol("wikiwiz-test"),
        name: input.name,
        arguments: input.arguments ?? {},
        agent: input.agent ?? createGateAgent(fixture.root),
        signal: new AbortController().signal,
      } as unknown as DshToolExecution;
      return runPreExecuteWaterfall(exec);
    },
    cleanup(): void {
      try {
        harness.dispose();
      } finally {
        if (previousWorkspace === undefined) {
          delete process.env.WIKIWIZ_WORKSPACE;
        } else {
          process.env.WIKIWIZ_WORKSPACE = previousWorkspace;
        }
        fixture.cleanup();
      }
    },
  };

  void routeDisposed;
  return harness;
}

describe("WOS-5 Host integration (tools + skill + /api/wikiwiz/rpc)", () => {
  it("mounts all seven tools, the ranked skill provider, and the RPC route", async () => {
    const harness = await createHostHarness();
    try {
      assert.deepEqual([...harness.toolDefinitions.keys()].sort(), [...WIKIWIZ_ALL_HOST_TOOL_NAMES].sort());
      for (const name of WIKIWIZ_ALL_HOST_TOOL_NAMES) {
        const definition = harness.toolDefinitions.get(name);
        assert.ok(definition);
        assert.ok(definition.description.length > 0);
        assert.equal(definition.parameters.type, "object");
        assert.equal(typeof definition.output.render, "function");
      }

      assert.equal(harness.skillProvider.name, WIKIWIZ_SKILL_PROVIDER_NAME);
      const candidates = (await harness.skillProvider.list({})) as readonly DshSkillCandidate[];
      assert.equal(candidates.length, 1);
      const candidate = candidates[0] as DshSkillCandidate;
      assert.equal(candidate.name, WIKIWIZ_SKILL_NAME);
      assert.equal(candidate.rank, BUNDLED_SKILL_RANK);
      assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });

      const definition = (await harness.skillProvider.get(candidate, {})) as DshSkillDefinition;
      assert.ok(definition.content.length < WIKIWIZ_SKILL_MAX_CHARS);
      assert.match(definition.content, /context_compile/);
      assert.match(definition.content, /proposals_submit/);
      assert.equal(harness.route.path, WIKIWIZ_RPC_ROUTE_PATH);
      assert.deepEqual(harness.route.methods, ["POST"]);
      assert.equal(harness.route.requestBody, "buffered");
    } finally {
      harness.cleanup();
    }
  });

  it("serves every read RPC over the live working tree", async () => {
    const harness = await createHostHarness();
    try {
      const status = await harness.rpc({ id: "s1", method: "workspace.status", params: {} });
      assert.equal(status.status, 200);
      assert.equal(status.body.ok, true);
      const summary = status.body.result.currentWorkspace;
      assert.equal(summary.workspacePath, harness.fixture.root);
      assert.equal(summary.nodeCount, harness.fixture.nodes.length);
      assert.equal(summary.pendingProposalCount, 0);
      assert.equal(status.body.result.availableWorkspaces.length >= 1, true);

      const list = await harness.rpc({
        id: "s2",
        method: "nodes.list",
        params: { scopeMode: "workspace" },
      });
      assert.equal(list.status, 200);
      assert.equal(list.body.result.items.length, harness.fixture.nodes.length);
      assert.equal(list.body.result.sourceRef, "worktree");

      const get = await harness.rpc({
        id: "s3",
        method: "nodes.get",
        params: { nodeId: "decision-ratified-compiler" },
      });
      assert.equal(get.status, 200);
      assert.equal(get.body.result.node.id, "decision-ratified-compiler");
      assert.ok(get.body.result.digest !== null);
      assert.ok(get.body.result.inboundEdges.length >= 1);

      const missing = await harness.rpc({
        id: "s4",
        method: "nodes.get",
        params: { nodeId: "does-not-exist" },
      });
      assert.equal(missing.status, 200);
      assert.equal(missing.body.result.node, null);

      const impact = await harness.rpc({ id: "s5", method: "graph.impact", params: {} });
      assert.equal(impact.status, 200);
      assert.equal(impact.body.result.nodes.length, harness.fixture.nodes.length);
      assert.ok(impact.body.result.edges.length > 0);
      assert.ok(Array.isArray(impact.body.result.anomalies.stalenessCascades));

      const compile = await harness.rpc({
        id: "s6",
        method: "context.compile",
        params: { request: { scopes: ["domain:context"], tokenBudget: 1200 } },
      });
      assert.equal(compile.status, 200);
      assert.ok(compile.body.result.pack.renderedMarkdown.length > 0);
      assert.equal(
        compile.body.result.prunerBudget.renderedChars,
        compile.body.result.pack.renderedMarkdown.length,
      );
      assert.equal(compile.body.result.prunerBudget.exceedsThreshold, false);
    } finally {
      harness.cleanup();
    }
  });

  it("applies a governed Atlas write, stages a proposal, and reviews it", async () => {
    const harness = await createHostHarness();
    try {
      const directMarkdown = [
        "---",
        "id: note-integration-direct",
        "type: note",
        "status: exploratory",
        "owners: [john]",
        "scopes:",
        "  - domain:context",
        "---",
        "",
        "# Direct autonomous note",
        "",
        "Written through atlas.saveNode in the autonomous-agent zone.",
        "",
      ].join("\n");

      const save = await harness.rpc({
        id: "m1",
        method: "atlas.saveNode",
        params: {
          mode: "auto-governed",
          operation: "create-node",
          nodeId: "note-integration-direct",
          candidateNodeType: "note",
          candidateEpistemicStatus: "exploratory",
          targetRelativePath: "wiki/note-integration-direct.md",
          rawMarkdown: directMarkdown,
        },
      });
      assert.equal(save.status, 200);
      assert.equal(save.body.result.outcome, "saved-direct");
      assert.equal(save.body.result.node.id, "note-integration-direct");
      assert.match(
        harness.fixture.read("wiki/note-integration-direct.md"),
        /Direct autonomous note/,
      );

      const afterWrite = await harness.rpc({
        id: "m2",
        method: "nodes.list",
        params: { scopeMode: "workspace" },
      });
      assert.equal(afterWrite.body.result.items.length, harness.fixture.nodes.length + 1);

      // Human-Ratified Zone candidate must be staged, never written directly.
      const governedMarkdown = directMarkdown
        .replace("id: note-integration-direct", "id: decision-integration-staged")
        .replace("type: note", "type: decision")
        .replace("status: exploratory", "status: active-truth");

      const staged = await harness.rpc({
        id: "m3",
        method: "atlas.saveNode",
        params: {
          mode: "stage-proposal",
          operation: "create-node",
          nodeId: "decision-integration-staged",
          candidateNodeType: "decision",
          candidateEpistemicStatus: "active-truth",
          targetRelativePath: "wiki/decision-integration-staged.md",
          rawMarkdown: governedMarkdown,
          rationale: "Ratification required for a ratified decision.",
        },
      });
      assert.equal(staged.status, 200);
      assert.equal(staged.body.result.outcome, "staged-proposal");
      assert.equal(staged.body.result.governanceZone, "human-ratified");

      const pending = await harness.rpc({
        id: "m4",
        method: "proposals.list",
        params: { statuses: ["pending"] },
      });
      assert.equal(pending.body.result.items.length, 1);
      const proposalId = pending.body.result.items[0].proposal.proposalId;

      const reject = await harness.rpc({
        id: "m5",
        method: "proposals.review",
        params: {
          review: {
            proposalId,
            decision: "reject",
            reviewer: "john",
            reason: "Not ready for the vault yet.",
          },
        },
      });
      assert.equal(reject.status, 200);
      assert.equal(reject.body.result.proposal.status, "rejected");
      assert.equal(reject.body.result.telemetryEvent.decision, "reject");
      assert.equal(
        (() => {
          try {
            harness.fixture.read("wiki/decision-integration-staged.md");
            return false;
          } catch {
            return true;
          }
        })(),
        true,
        "rejected proposal must not write Markdown",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("executes the four tools on canonical refs/heads/main while RPC sees the working tree", async () => {
    const harness = await createHostHarness();
    try {
      const compileResult = await harness.callTool("context_compile", {
        scopes: ["domain:context"],
        token_budget: 1200,
      });
      assert.ok(compileResult.renderedMarkdown.length > 0);
      assert.ok(compileResult.renderedMarkdown.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
      assert.ok(compileResult.renderedMarkdown.length < DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS);
      assert.equal(typeof compileResult.truncatedForPruner, "boolean");
      assert.ok(compileResult.includedNodeIds.length > 0);
      const compileRender = harness.toolDefinitions
        .get("context_compile")!
        .output.render({ scopes: ["domain:context"] }, compileResult);
      assert.equal(compileRender.length, 1);
      assert.ok((compileRender[0]?.text.length ?? 0) < DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS);

      const nodeRead = await harness.callTool("node_read", {
        node_id: "decision-ratified-compiler",
        resolution: "L1",
      });
      assert.equal(nodeRead.found, true);
      assert.equal(nodeRead.nodeId, "decision-ratified-compiler");
      assert.equal(nodeRead.resolution, "L1");
      assert.ok(typeof nodeRead.content === "string" && nodeRead.content.length > 0);

      const impact = await harness.callTool("graph_impact", {});
      assert.ok(Array.isArray(impact.nodes));
      assert.ok(impact.nodes.length >= 1);

      const submit = await harness.callTool("proposals_submit", {
        operation: "create-node",
        target_node_id: "decision-tool-proposal",
        candidate_node_type: "decision",
        candidate_epistemic_status: "ratified-decision",
        target_relative_path: "wiki/decisions/decision-tool-proposal.md",
        proposed_markdown: [
          "---",
          "id: decision-tool-proposal",
          "type: decision",
          "status: ratified-decision",
          "owners: [john]",
          "---",
          "",
          "# Tool proposal",
          "",
          "Staged through the proposals_submit model-facing tool.",
          "",
        ].join("\n"),
        rationale: "Capture an autonomous learning from a DSH session.",
      });
      assert.equal(typeof submit.proposalId, "string");
      assert.equal(submit.status, "pending");

      const pending = await harness.rpc({
        id: "t1",
        method: "proposals.list",
        params: { statuses: ["pending"] },
      });
      assert.equal(pending.body.result.items.length, 1);

      // Write an uncommitted node through RPC, then prove the git-ref tool face cannot see it.
      const save = await harness.rpc({
        id: "t2",
        method: "atlas.saveNode",
        params: {
          mode: "auto-governed",
          operation: "create-node",
          nodeId: "note-worktree-only",
          candidateNodeType: "note",
          candidateEpistemicStatus: "exploratory",
          targetRelativePath: "wiki/note-worktree-only.md",
          rawMarkdown: [
            "---",
            "id: note-worktree-only",
            "type: note",
            "status: exploratory",
            "owners: [john]",
            "---",
            "",
            "# Worktree only",
            "",
            "Uncommitted autonomous note.",
            "",
          ].join("\n"),
        },
      });
      assert.equal(save.body.result.outcome, "saved-direct");

      const worktreeRead = await harness.rpc({
        id: "t3",
        method: "nodes.get",
        params: { nodeId: "note-worktree-only" },
      });
      assert.equal(worktreeRead.body.result.node.id, "note-worktree-only");

      // `D008` (superseding the strict `D001`-only expectation above): Host tool runtimes read
      // `refs/heads/main` **with `overlayDirtyPrimaryWorktree: true`**, so an uncommitted
      // primary-vault save is visible to `node_read` immediately (WYSIWYG save, `Certify change`,
      // captured `exploratory` note) before `git commit`.
      const overlaidRead = await harness.callTool("node_read", { node_id: "note-worktree-only" });
      assert.equal(
        overlaidRead.found,
        true,
        "D008: tools overlay uncommitted primary-vault saves onto the canonical snapshot",
      );
      assert.equal(overlaidRead.nodeId, "note-worktree-only");
      assert.match(String(overlaidRead.content ?? ""), /Uncommitted autonomous note/u);

      // The overlay is commit-independent: once the human/agent commits, the node still reads.
      harness.fixture.gitCommitAll("WOS-53: commit the saved note");
      const committedRead = await harness.callTool("node_read", { node_id: "note-worktree-only" });
      assert.equal(committedRead.found, true);

      // Clean `refs/heads/main` blobs are never shadowed by a drifted checkout (`D001`/`D008`).
      const cleanRead = await harness.callTool("node_read", {
        node_id: "decision-ratified-compiler",
        resolution: "L0",
      });
      assert.equal(cleanRead.found, true);
      assert.equal(cleanRead.nodeId, "decision-ratified-compiler");
    } finally {
      harness.cleanup();
    }
  });
});

describe("WOS-55 Host entrypoint wiring (D008)", () => {
  it("mounts the tools/pre-execute gate prepended and disposes listeners in reverse registration order", async () => {
    const harness = await createHostHarness();
    const registrations = [...harness.listenerRegistrations];
    try {
      const preExecute = registrations.filter((id) => id.startsWith("tools/pre-execute#"));
      assert.equal(preExecute.length, 1, "exactly one tools/pre-execute listener must be mounted");
      assert.equal(
        harness.listenerPrependFlags.get(preExecute[0] as string),
        true,
        "the guardrail gate registers prepended so a later allow cannot bypass it",
      );
      assert.ok(
        registrations.some((id) => id.startsWith("session/event#")),
        "session/event observers (distiller + ledger) must be mounted",
      );
      assert.ok(
        registrations.some((id) => id.startsWith("agent/pre-step#")),
        "the Turn-1 tripwire map must still be mounted",
      );
    } finally {
      harness.cleanup();
    }
    // `apply` disposes its registrations in reverse order, so listener teardown must mirror it.
    assert.deepEqual(harness.listenerDisposals, [...registrations].reverse());
    assert.equal(harness.toolDefinitions.size, 0, "every registered tool must be disposed");
  });

  it("denies once, shares ledger coverage with wikiwiz_check, then gates git commit (D008)", async () => {
    const harness = await createHostHarness();
    try {
      const governedPath = "packages/dsh-plugin/src/host/index.ts";
      const editCall = () => ({
        name: "edit",
        arguments: { file_path: path.join(harness.fixture.root, ...governedPath.split("/")) },
      });

      // 1. First governed edit is denied once, naming the exact check to run.
      const denied = await harness.dispatchPreExecute(editCall());
      assert.equal(denied.kind, "deny");
      const reason = denied.kind === "deny" ? denied.reason : "";
      assert.match(reason, /WikiWiz guardrail gate paused `edit`/u);
      assert.match(reason, /landmine-tool-result-pruner/u);
      assert.match(
        reason,
        /`wikiwiz_check` \(paths: "packages\/dsh-plugin\/src\/host\/index\.ts"/u,
      );
      assert.equal(
        denied.kind === "deny" ? denied.info?.code : undefined,
        WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE,
      );

      // 2. The real tool records coverage in the SAME ledger the gate reads (one instance, `WOS-55`).
      const checked = await harness.callTool("wikiwiz_check", {
        paths: [governedPath],
        plan_summary: "Wire the pre-execute guardrail gate into the Host entrypoint.",
      });
      assert.equal(checked.status, "review-constraints");
      assert.match(checked.checklistMarkdown, /landmine-tool-result-pruner/u);

      // 3. The identical edit now passes with zero extra calls.
      assert.deepEqual(
        await harness.dispatchPreExecute(editCall()),
        { kind: "allow" },
        "wikiwiz_check coverage recorded through ctx.tools must unlock the governed edit",
      );

      // 4. Post-edit Git gate: a governed edit pending verification blocks the commit.
      const commitCall = () => ({
        name: "bash",
        arguments: { command: 'git commit -m "WOS-55: wire the gate"' },
      });
      const commitDenied = await harness.dispatchPreExecute(commitCall());
      assert.equal(commitDenied.kind, "deny");
      assert.match(commitDenied.kind === "deny" ? commitDenied.reason : "", /git commit/u);

      await harness.callTool("wikiwiz_check", {
        paths: [governedPath],
        plan_summary: "Post-edit verification before committing.",
        changes_summary: "Mounted the gate and shared the ledger.",
      });
      assert.deepEqual(await harness.dispatchPreExecute(commitCall()), { kind: "allow" });

      // 5. Ungoverned paths keep zero friction (`pre_execute_unguarded_zero_friction`).
      assert.deepEqual(
        await harness.dispatchPreExecute({
          name: "edit",
          arguments: { file_path: path.join(harness.fixture.root, "README.md") },
        }),
        { kind: "allow" },
      );
    } finally {
      harness.cleanup();
    }
  });

  it("deduplicates linked git worktrees onto the canonical primary vault (WOS-52/WOS-55)", () => {
    const fixture = createVaultFixture();
    const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-dsh-home-"));
    const worktreePath = path.join(os.tmpdir(), `wikiwiz-linked-wt-${process.pid}-${Date.now()}`);
    try {
      runFixtureGit(fixture.root, [
        "worktree",
        "add",
        "-q",
        worktreePath,
        "-b",
        "wos-55-linked-worktree",
      ]);
      const primaryRoot = fs.realpathSync(fixture.root);
      const linkedRoot = fs.realpathSync(worktreePath);
      assert.notEqual(linkedRoot, primaryRoot, "precondition: the worktree is a distinct checkout");
      assert.equal(
        fs.statSync(path.join(linkedRoot, ".wikiwiz", "config.yaml")).isFile(),
        true,
        "precondition: the linked worktree is itself a vault root",
      );

      // DSH persists every opened directory, including linked worktrees of the same repository.
      writeDshWorkspaceStorage(tmpDshHome, [
        { path: fixture.root, updatedAt: "2026-12-01T00:00:00.000Z" },
        { path: worktreePath, updatedAt: "2026-12-02T00:00:00.000Z" },
      ]);
      assert.deepEqual(discoverDshVaultPaths(tmpDshHome), [primaryRoot]);

      // A worktree-only row still surfaces the canonical primary vault, never the sidecar-fragmenting
      // worktree path (`D008`).
      writeDshWorkspaceStorage(tmpDshHome, [
        { path: worktreePath, updatedAt: "2026-12-02T00:00:00.000Z" },
      ]);
      assert.deepEqual(discoverDshVaultPaths(tmpDshHome), [primaryRoot]);
    } finally {
      fs.rmSync(worktreePath, { recursive: true, force: true });
      fs.rmSync(tmpDshHome, { recursive: true, force: true });
      fixture.cleanup();
    }
  });
});
