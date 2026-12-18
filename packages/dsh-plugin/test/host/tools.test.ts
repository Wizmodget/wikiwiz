/**
 * Model-facing Host tool suite (`WOS-5`, `test/host/tools.test.ts`).
 *
 * Covers the four locked Cut 2 tools end-to-end against disposable Git-backed vault fixtures:
 * registration on a fake `ctx.tools` registry, author-schema invariants (optional properties MUST
 * omit `required`; never `required: false`), canonical `refs/heads/main` execution, workspace
 * resolution/override, structured not-found handling, cooperative cancellation, the 8,000-char
 * render cap + honest `truncatedForPruner` flags, `graph.impact` anomalies/focal BFS/scope modes,
 * and `proposals_submit` staging (`D003`: never a direct canonical write).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { openStagingStore } from "@wikiwiz/core";

import type {
  DshAgentContext,
  DshAgentHandle,
  DshHostContext,
  DshJsonSchemaNode,
  DshToolDefinition,
  DshToolExecutionContext,
  DshToolsService,
} from "../../src/contracts/dsh-sdk.js";
import {
  DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  WIKIWIZ_ALL_HOST_TOOL_NAMES,
  measureToolPrunerBudget,
} from "../../src/contracts/dsh-sdk.js";
import type { GraphEdgeRecord, GraphImpactResult } from "../../src/contracts/rpc.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { graphImpact } from "@wikiwiz/runtime/service/graph.js";
import { assertWithinPrunerBudget, truncateForPruner } from "@wikiwiz/runtime/tools/format.js";
import {
  SessionGuardrailLedger,
  setDefaultSessionGuardrailLedger,
} from "../../src/host/pre-execute-gate.js";
import {
  createDefaultHostToolDependencies,
  registerWikiWizHostTools,
} from "../../src/host/tools.js";
import { createVaultFixture, relativeVaultPath } from "./helpers/vault-fixture.js";
import type { FixtureNode, VaultFixture } from "./helpers/vault-fixture.js";

// ============================================================================
// Fakes & helpers
// ============================================================================

type AnyTool = DshToolDefinition<any, any>;
type TextBlock = { readonly type: "text"; readonly text: string };

interface FakeHost {
  readonly ctx: DshHostContext;
  readonly registered: AnyTool[];
  tool(name: string): AnyTool;
}

function createFakeHost(includeTools = true): FakeHost {
  const registered: AnyTool[] = [];
  const registry: DshToolsService = {
    register<TArgs = any, TResult = any>(
      definition: DshToolDefinition<TArgs, TResult>,
    ) {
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
    ctx: includeTools ? { tools: registry } : {},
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

interface ExecOptions {
  readonly workingDirectory?: string;
  readonly signal?: AbortSignal;
  readonly sessionId?: string;
  readonly agentId?: string;
}

function makeExec(options: ExecOptions = {}): DshToolExecutionContext {
  const workingDirectory = options.workingDirectory;
  const agentContext: DshAgentContext = {
    get: ((key: string) => (key === "workingDirectory" ? workingDirectory : undefined)) as DshAgentContext["get"],
  };
  const agent: DshAgentHandle | undefined =
    workingDirectory === undefined &&
    options.sessionId === undefined &&
    options.agentId === undefined
      ? undefined
      : {
          ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
          ...(options.agentId !== undefined ? { id: options.agentId } : {}),
          ctx: agentContext,
        };
  return {
    signal: options.signal ?? new AbortController().signal,
    ...(agent !== undefined ? { agent } : {}),
  };
}

function abortedExec(): DshToolExecutionContext {
  const controller = new AbortController();
  controller.abort();
  return makeExec({ signal: controller.signal });
}

function textOf(blocks: readonly TextBlock[]): string {
  return blocks.map((block) => block.text).join("\n");
}

function renderTool(
  tool: AnyTool,
  args: unknown,
  value: unknown,
): { readonly text: string; readonly length: number } {
  const blocks = tool.output.render(args as never, value as never) as readonly TextBlock[];
  const text = textOf(blocks);
  assert.ok(
    text.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
    `${tool.name} render produced ${text.length} chars (> ${WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS})`,
  );
  assert.equal(measureToolPrunerBudget(text).exceedsThreshold, false);
  return { text, length: text.length };
}

function makeFixture(
  t: { after(fn: () => void): void },
  options: Parameters<typeof createVaultFixture>[0] = {},
): VaultFixture {
  const fixture = createVaultFixture({ workspaceId: "fixture-workspace", ...options });
  t.after(() => fixture.cleanup());
  return fixture;
}

function expectHostError(error: unknown, code: WikiWizHostError["code"]): true {
  assert.ok(error instanceof WikiWizHostError, `expected WikiWizHostError, got ${String(error)}`);
  assert.equal(error.code, code);
  return true;
}

function expectAbort(error: unknown): true {
  assert.equal((error as { name?: unknown }).name, "AbortError");
  return true;
}

/** Flattens every JSON Schema node reachable from a tool schema (for author-schema invariants). */
function collectSchemaNodes(schema: DshJsonSchemaNode): DshJsonSchemaNode[] {
  const collected: DshJsonSchemaNode[] = [schema];
  for (const child of schema.oneOf ?? []) {
    collected.push(...collectSchemaNodes(child));
  }
  if (schema.items !== undefined) {
    collected.push(...collectSchemaNodes(schema.items));
  }
  for (const property of Object.values(schema.properties ?? {})) {
    collected.push(...collectSchemaNodes(property));
  }
  return collected;
}

// ============================================================================
// Fixtures for graph.impact / anomalies
// ============================================================================

const GRAPH_NODES: readonly FixtureNode[] = [
  {
    id: "chain-a",
    type: "note",
    status: "exploratory",
    scopes: ["domain:graph"],
    links: { "tracked-by": ["linear://WOS-9"] },
    body: "Upstream root of the BFS chain.",
  },
  {
    id: "chain-b",
    type: "note",
    status: "exploratory",
    scopes: ["domain:graph"],
    links: { "derives-from": ["chain-a"] },
    body: "Middle of the BFS chain.",
  },
  {
    id: "chain-c",
    type: "note",
    status: "exploratory",
    scopes: ["domain:graph"],
    links: { "derives-from": ["chain-b"] },
    body: "Downstream of chain-b.",
  },
  {
    id: "chain-d",
    type: "note",
    status: "exploratory",
    scopes: ["domain:graph"],
    links: { "derives-from": ["chain-c"] },
    body: "Two hops downstream of chain-b.",
  },
  {
    id: "problem-unaddressed",
    type: "problem",
    status: "active-truth",
    scopes: ["domain:graph"],
    body: "A problem nobody addresses yet.",
  },
  {
    id: "problem-addressed",
    type: "problem",
    status: "active-truth",
    scopes: ["domain:graph"],
    body: "A problem with an addressing note.",
  },
  {
    id: "note-addresses",
    type: "note",
    status: "exploratory",
    scopes: ["domain:graph"],
    links: { addresses: ["problem-addressed"] },
    body: "Addresses problem-addressed.",
  },
  {
    id: "spec-stale-upstream",
    type: "spec",
    status: "active-truth",
    needsReview: true,
    scopes: ["domain:graph"],
    body: "Freshly edited upstream spec awaiting human re-reading.",
  },
  {
    id: "arch-stale-dependent",
    type: "architecture",
    status: "active-truth",
    scopes: ["domain:graph"],
    links: { "derives-from": ["spec-stale-upstream"] },
    body: "Depends on the stale upstream spec.",
  },
  {
    id: "decision-old",
    type: "decision",
    status: "superseded",
    scopes: ["domain:graph"],
    body: "Superseded decision body.",
  },
  {
    id: "decision-new",
    type: "decision",
    status: "active-truth",
    scopes: ["domain:graph"],
    links: { supersedes: ["decision-old"] },
    body: "Current decision.",
  },
  {
    id: "arch-superseded-dependent",
    type: "architecture",
    status: "active-truth",
    scopes: ["domain:graph"],
    links: { "derives-from": ["decision-old"] },
    body: "Still derives from the superseded decision.",
  },
  {
    id: "note-contradicts",
    type: "note",
    status: "exploratory",
    scopes: ["domain:graph"],
    links: { contradicts: ["decision-new"] },
    body: "Contradicts the live decision.",
  },
  {
    id: "note-contradicts-archived",
    type: "note",
    status: "exploratory",
    scopes: ["domain:graph"],
    links: { contradicts: ["note-archived"] },
    body: "Contradicts an archived note (not an unresolved alert).",
  },
  {
    id: "note-archived",
    type: "note",
    status: "archived",
    scopes: ["domain:graph"],
    body: "Retired note.",
  },
];

const OVERSIZED_BODY = "Guardrail sentence with concrete constraints. ".repeat(400);

/**
 * Ensures one fixture node declares the canonical `needs_review:` frontmatter key that
 * `packages/core/src/parser/node.ts` actually reads, then commits. The shared helper already
 * emits `needs_review:`; the legacy `needs-review:` rewrite stays supported so the helper and
 * this fixture cannot silently drift apart (regression guard for both key spellings).
 */
function markNeedsReview(fixture: VaultFixture, nodeId: string): string {
  const relativePath = `${fixture.nodesDir}/${nodeId}.md`;
  const raw = fixture.read(relativePath);
  const canonical = raw.includes("needs_review: true")
    ? raw
    : raw.replace("needs-review: true", "needs_review: true");
  assert.ok(canonical.includes("needs_review: true"), "fixture node must declare needs_review");
  if (canonical === raw) {
    return fixture.gitHead();
  }
  fixture.write(relativePath, canonical);
  return fixture.gitCommitAll("fixture: parser-compatible needs_review frontmatter");
}

// ============================================================================
// 1. Registration & schema invariants
// ============================================================================

describe("registerWikiWizHostTools", () => {
  it("registers all seven locked tools in contract order", () => {
    const host = createFakeHost();
    const dispose = registerWikiWizHostTools(host.ctx);
    assert.deepEqual(
      host.registered.map((definition) => definition.name),
      [...WIKIWIZ_ALL_HOST_TOOL_NAMES],
    );
    dispose();
    assert.equal(host.registered.length, 0);
  });

  it("returns a no-op disposer when ctx.tools is absent", () => {
    const host = createFakeHost(false);
    const dispose = registerWikiWizHostTools(host.ctx);
    assert.doesNotThrow(() => dispose());
    assert.equal(host.registered.length, 0);
  });

  it("disposes every registration in reverse order", () => {
    const host = createFakeHost();
    const disposeOrder: string[] = [];
    const registry: DshToolsService = {
      register<TArgs = any, TResult = any>(definition: DshToolDefinition<TArgs, TResult>) {
        (host.ctx.tools as DshToolsService).register(definition);
        return () => {
          disposeOrder.push(definition.name);
          const index = host.registered.findIndex((entry) => entry.name === definition.name);
          if (index >= 0) {
            host.registered.splice(index, 1);
          }
        };
      },
    };
    const dispose = registerWikiWizHostTools({ tools: registry });
    assert.equal(host.registered.length, WIKIWIZ_ALL_HOST_TOOL_NAMES.length);
    dispose();
    assert.deepEqual(disposeOrder, [...WIKIWIZ_ALL_HOST_TOOL_NAMES].reverse());
  });

  it("compiles author parameter maps with `required: true` only for required keys", () => {
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);

    assert.deepEqual(host.tool("context_compile").parameters.required, ["scopes"]);
    assert.deepEqual(host.tool("node_read").parameters.required, ["node_id"]);
    assert.equal(host.tool("graph_impact").parameters.required, undefined);
    assert.deepEqual(host.tool("proposals_submit").parameters.required, [
      "operation",
      "target_node_id",
      "candidate_node_type",
      "candidate_epistemic_status",
      "target_relative_path",
      "proposed_markdown",
      "rationale",
    ]);

    for (const tool of host.registered) {
      assert.equal(tool.parameters.type, "object");
      assert.equal(tool.parameters.additionalProperties, false);
      for (const schemaNode of collectSchemaNodes(tool.parameters)) {
        // Landmine: optional author props MUST omit `required`; `required: false` is invalid.
        assert.notEqual((schemaNode as { required?: unknown }).required, false);
      }
      assert.equal(tool.output.schema.type, "object");
      assert.equal(tool.output.schema.additionalProperties, false);
      assert.equal(typeof tool.output.render, "function");
    }
  });

});

// ============================================================================
// 2. context_compile execution
// ============================================================================

describe("context_compile tool", () => {
  it("compiles canonical refs/heads/main truth with the locked output contract", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("context_compile");
    const exec = makeExec({ workingDirectory: fixture.root, sessionId: "test-session" });

    const args = { scopes: ["domain:context"], token_budget: 4000 } as const;
    const output = await tool.execute(args, exec);

    assert.equal(output.workspaceId, "fixture-workspace");
    assert.equal(output.sourceRef, "refs/heads/main");
    assert.equal(output.commitSha, fixture.commitSha);
    assert.equal(output.audiencePosture, "builder");
    assert.equal(output.tokenBudget, 4000);
    assert.ok(output.tokensUsed <= 4000);
    assert.ok(output.includedNodeIds.includes("principle-context-first"));
    assert.equal(output.contextMiss, false);
    assert.equal(output.truncatedForPruner, false);
    assert.ok(output.renderedMarkdown.includes("principle-context-first"));
    assert.deepEqual(output.tombstoneLines, []);

    const rendered = renderTool(tool, args, output);
    assert.ok(rendered.text.includes("WikiWiz context pack"));
  });

  it("clamps renderedMarkdown to the pruner budget and flags truncation honestly", async (t) => {
    const fixture = makeFixture(t, {
      nodes: [
        {
          id: "spec-oversized-guardrail",
          type: "spec",
          status: "active-truth",
          scopes: ["domain:context"],
          body: OVERSIZED_BODY,
          title: "Oversized guardrail",
        },
      ],
    });
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("context_compile");
    const exec = makeExec({ workingDirectory: fixture.root });
    const args = { scopes: ["domain:context"] } as const;

    const output = await tool.execute(args, exec);
    assert.equal(output.truncatedForPruner, true);
    assert.ok(
      output.renderedMarkdown.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
      `renderedMarkdown ${output.renderedMarkdown.length} > ${WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS}`,
    );
    assert.ok(output.renderedMarkdown.includes("8192"));
    assert.ok(output.renderedMarkdown.includes("truncated"));

    const rendered = renderTool(tool, args, output);
    assert.ok(rendered.text.includes("truncated"));
  });

  it("honors audience posture, delivery filters, hops, query text, and work ref", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("context_compile");
    const exec = makeExec({ workingDirectory: fixture.root, sessionId: "test-session" });

    const args = {
      scopes: ["path:packages/core/**", "domain:context"],
      audience_posture: "critic",
      token_budget: 1500,
      query_text: "compiler determinism",
      allowed_deliveries: ["shipped"],
      include_exploratory: false,
      max_causal_hops: 1,
      work_ref: "linear://WOS-5",
    } as const;
    const output = await tool.execute(args, exec);
    assert.equal(output.audiencePosture, "critic");
    assert.equal(output.tokenBudget, 1500);
    assert.ok(output.tokensUsed <= 1500);
    assert.ok(!output.includedNodeIds.includes("note-exploratory-scratch"));
  });

  it("rejects malformed scope selectors with VALIDATION_ERROR", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const exec = makeExec({ workingDirectory: fixture.root });
    await assert.rejects(
      host.tool("context_compile").execute({ scopes: ["not-a-scope"] }, exec),
      (error: unknown) => expectHostError(error, "VALIDATION_ERROR"),
    );
    await assert.rejects(
      host.tool("context_compile").execute({ scopes: [] }, exec),
      (error: unknown) => expectHostError(error, "VALIDATION_ERROR"),
    );
  });

  it("rejects an already-aborted signal before touching the workspace", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    await assert.rejects(
      host.tool("context_compile").execute({ scopes: ["domain:context"] }, abortedExec()),
      (error: unknown) => expectAbort(error),
    );
    // The fixture must still be intact/unread: no sidecar was opened.
    assert.equal(fs.existsSync(path.join(fixture.root, ".wikiwiz", "index.sqlite")), false);
  });
});

// ============================================================================
// 3. node_read execution
// ============================================================================

describe("node_read tool", () => {
  it("reads L0 / L1 / L2 resolutions with governance metadata and typed edges", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("node_read");
    const exec = makeExec({ workingDirectory: fixture.root, sessionId: "test-session" });

    const l0 = await tool.execute({ node_id: "architecture-cut-two-host", resolution: "L0" }, exec);
    const l1 = await tool.execute({ node_id: "architecture-cut-two-host", resolution: "L1" }, exec);
    const l2 = await tool.execute({ node_id: "architecture-cut-two-host" }, exec);

    assert.equal(l0.found, true);
    assert.equal(l0.resolution, "L0");
    assert.ok(l0.content?.includes("architecture-cut-two-host"));
    assert.ok(l1.content && l0.content && l1.content.length > l0.content.length);
    assert.equal(l2.resolution, "L2");
    assert.ok(l2.content?.includes("id: architecture-cut-two-host"));
    assert.ok((l0.tokens ?? 0) > 0);
    assert.ok((l1.tokens ?? 0) > 0);
    assert.ok((l2.tokens ?? 0) > 0);
    // L0/L1 report derived digest token counts; L2 estimates the full Markdown body.
    assert.equal(
      l2.tokens,
      Math.ceil(Buffer.byteLength(l2.content ?? "", "utf8") / 4),
    );
    assert.equal(l2.governanceZone, "human-ratified");
    assert.equal(l2.type, "architecture");
    assert.equal(l2.status, "active-truth");
    assert.deepEqual(l2.scopes, ["path:packages/dsh-plugin/**", "domain:dsh-plugin"]);
    assert.ok(l2.outboundEdges?.some((edge: GraphEdgeRecord) => edge.targetId === "decision-ratified-compiler"));
    assert.ok(l2.inboundEdges?.some((edge: GraphEdgeRecord) => edge.sourceId === "landmine-tool-result-pruner"));

    const autonomous = await tool.execute({ node_id: "note-exploratory-scratch" }, exec);
    assert.equal(autonomous.governanceZone, "autonomous-agent");

    renderTool(tool, { node_id: "architecture-cut-two-host" }, l2);
  });

  it("renders invariants as key=value pairs without raw JSON braces so model gateways preserve prose", async (t) => {
    const fixture = makeFixture(t, {
      nodes: [
        {
          id: "decision-with-invariants",
          type: "decision",
          status: "ratified-decision",
          scopes: ["domain:context"],
          invariants: {
            turn1_domain_map_max_tokens: 250,
            fallback_order: ["refs/heads/main", "refs/heads/master", "HEAD", "worktree"],
          },
          body: "Ratified decision body.",
        },
      ],
    });
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("node_read");
    const exec = makeExec({ workingDirectory: fixture.root, sessionId: "inv-session" });

    const l1 = await tool.execute({ node_id: "decision-with-invariants", resolution: "L1" }, exec);
    const rendered = renderTool(tool, { node_id: "decision-with-invariants", resolution: "L1" }, l1);
    assert.match(rendered.text, /^# node_read: /mu);
    assert.match(
      rendered.text,
      /invariants: turn1_domain_map_max_tokens=250, fallback_order=refs\/heads\/main\|refs\/heads\/master\|HEAD\|worktree/u,
    );
    assert.equal(rendered.text.includes('{"turn1_domain_map_max_tokens"'), false);
  });

  it("returns a structured found:false result for unknown node IDs", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("node_read");
    const exec = makeExec({ workingDirectory: fixture.root });

    const missing = await tool.execute({ node_id: "does-not-exist", resolution: "L1" }, exec);
    assert.equal(missing.found, false);
    assert.equal(missing.nodeId, "does-not-exist");
    assert.equal(missing.resolution, "L1");
    assert.equal(missing.content, undefined);
  });

  it("truncates oversized L2 content while keeping the render pruner-safe", async (t) => {
    const fixture = makeFixture(t, {
      nodes: [
        {
          id: "note-oversized",
          type: "note",
          status: "exploratory",
          scopes: ["domain:context"],
          body: OVERSIZED_BODY,
        },
      ],
    });
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("node_read");
    const exec = makeExec({ workingDirectory: fixture.root });

    const output = await tool.execute({ node_id: "note-oversized" }, exec);
    assert.equal(output.found, true);
    assert.ok(
      (output.content ?? "").length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
      `node content ${(output.content ?? "").length} exceeds the render budget`,
    );
    assert.ok((output.tokens ?? 0) > 1000, "token count must describe the untruncated node");
    renderTool(tool, { node_id: "note-oversized" }, output);
  });

  it("resolves the workspace from an injected runtime factory and workspace_path override", async (t) => {
    const fixture = makeFixture(t);
    const opened: string[] = [];
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx, {
      openRuntime: (workspacePath) => {
        opened.push(workspacePath);
        return openWorkspaceRuntime({ workspacePath, mode: "git-ref" });
      },
    });
    const tool = host.tool("node_read");
    // The agent's working directory is a non-vault temp dir; the explicit override must win.
    const exec = makeExec({ workingDirectory: os.tmpdir() });

    await assert.rejects(
      tool.execute({ node_id: "principle-context-first" }, exec),
      (error: unknown) => error instanceof Error,
    );
    const output = await tool.execute(
      { node_id: "principle-context-first", workspace_path: fixture.root },
      exec,
    );
    assert.equal(output.found, true);
    // First call resolved the agent cwd (a non-vault temp dir); the override wins afterwards.
    assert.deepEqual(opened, [path.resolve(os.tmpdir()), path.resolve(fixture.root)]);
  });

  it("rejects with BAD_REQUEST when no workspace can be resolved", async () => {
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    await assert.rejects(
      host.tool("node_read").execute({ node_id: "principle-context-first" }, makeExec()),
      (error: unknown) => expectHostError(error, "BAD_REQUEST"),
    );
  });

  it("rejects an already-aborted signal before opening the workspace", async () => {
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    await assert.rejects(
      host.tool("node_read").execute({ node_id: "anything" }, abortedExec()),
      (error: unknown) => expectAbort(error),
    );
  });
});

// ============================================================================
// 4. graph.impact service + graph_impact tool
// ============================================================================

function findNode(result: GraphImpactResult, nodeId: string) {
  return result.nodes.find((node) => node.id === nodeId);
}

describe("graph.impact service", () => {
  it("returns id-sorted nodes, typed edges, and workspace anomalies", async (t) => {
    const fixture = makeFixture(t, { nodes: GRAPH_NODES });
    const expectedCommitSha = markNeedsReview(fixture, "spec-stale-upstream");
    const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "git-ref" });
    t.after(() => runtime.close());

    const result = graphImpact(runtime, {});

    assert.equal(result.workspaceId, "fixture-workspace");
    assert.equal(result.sourceRef, "refs/heads/main");
    assert.equal(result.commitSha, expectedCommitSha);
    assert.equal(result.focalNodeId, null);
    assert.equal(result.maxHops, 2);
    const ids = result.nodes.map((node) => node.id);
    assert.deepEqual(ids, [...ids].sort());
    assert.equal(ids.includes("note-archived"), false);
    assert.equal(result.nodes.every((node) => node.hopDistance === null), true);

    assert.deepEqual(result.nodes.find((node) => node.id === "chain-a")?.workRefUris, [
      "linear://WOS-9",
    ]);
    assert.ok(
      result.edges.some(
        (edge) =>
          edge.sourceId === "chain-b" &&
          edge.verb === "derives-from" &&
          edge.targetId === "chain-a",
      ),
    );

    assert.deepEqual(result.anomalies.stalenessCascades, [
      {
        upstreamNodeId: "decision-old",
        upstreamReason: "superseded",
        impactedNodeIds: ["arch-superseded-dependent"],
      },
      {
        upstreamNodeId: "spec-stale-upstream",
        upstreamReason: "needs-review",
        impactedNodeIds: ["arch-stale-dependent"],
      },
    ]);
    assert.deepEqual(result.anomalies.unresolvedContradictions, [
      { sourceNodeId: "note-contradicts", targetNodeId: "decision-new", verb: "contradicts" },
    ]);
    assert.deepEqual(result.anomalies.supersededTombstones, [
      {
        supersededNodeId: "decision-old",
        supersedingNodeId: "decision-new",
        tombstoneLine:
          "TOMBSTONE: decision-old is superseded by decision-new. Ignore legacy references to decision-old.",
      },
    ]);
    assert.deepEqual(result.anomalies.unaddressedProblemIds, ["problem-unaddressed"]);
  });

  it("restricts the neighborhood with focalNodeId + maxHops while keeping workspace anomalies", async (t) => {
    const fixture = makeFixture(t, { nodes: GRAPH_NODES });
    const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "git-ref" });
    t.after(() => runtime.close());

    const oneHop = graphImpact(runtime, { focalNodeId: "chain-b", maxHops: 1 });
    assert.equal(oneHop.focalNodeId, "chain-b");
    assert.equal(oneHop.maxHops, 1);
    assert.deepEqual(oneHop.nodes.map((node) => node.id), ["chain-a", "chain-b", "chain-c"]);
    assert.equal(findNode(oneHop, "chain-a")?.hopDistance, 1);
    assert.equal(findNode(oneHop, "chain-b")?.hopDistance, 0);
    assert.equal(findNode(oneHop, "chain-c")?.hopDistance, 1);
    // Focal views never hide workspace-wide anomalies.
    assert.deepEqual(oneHop.anomalies.unaddressedProblemIds, ["problem-unaddressed"]);

    const twoHops = graphImpact(runtime, { focalNodeId: "chain-b", maxHops: 2 });
    assert.deepEqual(twoHops.nodes.map((node) => node.id), [
      "chain-a",
      "chain-b",
      "chain-c",
      "chain-d",
    ]);
    assert.equal(findNode(twoHops, "chain-d")?.hopDistance, 2);
    assert.ok(
      twoHops.edges.every(
        (edge) =>
          twoHops.nodes.some((node) => node.id === edge.sourceId) &&
          (edge.isExternalUri || twoHops.nodes.some((node) => node.id === edge.targetId)),
      ),
    );
  });

  it("includes archived nodes, excludes unlinked foreign docs, and keeps linked foreign refs in unified mode (D021)", async (t) => {
    const fixture = makeFixture(t, { nodes: GRAPH_NODES });
    const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "git-ref" });
    t.after(() => runtime.close());
    const withArchived = graphImpact(runtime, { includeArchived: true });
    assert.ok(withArchived.nodes.some((node) => node.id === "note-archived"));

    const parent = createVaultFixture({
      workspaceId: "org-root-parent",
      name: "Org Root Parent",
      role: "org-root",
      nodes: [
        { id: "parent-constitution", type: "principle", status: "active-truth" },
        { id: "parent-unlinked", type: "principle", status: "active-truth" },
      ],
    });
    const childRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-child-"));
    const child = createVaultFixture({
      root: childRoot,
      workspaceId: "child-workspace",
      role: "product-workspace",
      inheritsFrom: relativeVaultPath(childRoot, parent.root),
      nodes: [
        {
          id: "child-local-note",
          type: "note",
          status: "exploratory",
          body: "Local note referencing [[parent-constitution]] across the vault boundary.",
        },
      ],
    });
    t.after(() => {
      child.cleanup();
      parent.cleanup();
    });

    const childRuntime = openWorkspaceRuntime({ workspacePath: child.root, mode: "git-ref" });
    t.after(() => childRuntime.close());
    const unified = graphImpact(childRuntime, {});
    assert.equal(unified.workspaceId, "child-workspace");
    // D021: unlinked foreign docs are excluded from System flow (`parent-unlinked`), while
    // explicitly linked foreign docs (`parent-constitution`) appear with CrossVaultProvenance.
    assert.equal(unified.nodes.some((node) => node.id === "parent-unlinked"), false);
    assert.ok(unified.nodes.some((node) => node.id === "parent-constitution"));
    const linkedParentNode = findNode(unified, "parent-constitution");
    assert.equal(linkedParentNode?.inherited, true);
    assert.equal(linkedParentNode?.originKind, "inherited-parent");
    assert.equal(linkedParentNode?.owningWorkspaceId, "org-root-parent");
    assert.equal(linkedParentNode?.isLocal, false);
    assert.ok(unified.nodes.some((node) => node.id === "child-local-note"));
    assert.equal(findNode(unified, "child-local-note")?.isLocal, true);

    const localOnly = graphImpact(childRuntime, { scopeMode: "workspace" });
    assert.deepEqual(localOnly.nodes.map((node) => node.id), ["child-local-note"]);
    assert.equal(localOnly.nodes.every((node) => node.inherited === false && node.isLocal === true), true);
  });

  it("throws NOT_FOUND for an unknown focal node", async (t) => {
    const fixture = makeFixture(t, { nodes: GRAPH_NODES });
    const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "git-ref" });
    t.after(() => runtime.close());
    assert.throws(
      () => graphImpact(runtime, { focalNodeId: "no-such-node" }),
      (error: unknown) => expectHostError(error, "NOT_FOUND"),
    );
  });
});

describe("graph_impact tool", () => {
  it("delegates to graph.impact and renders a pruner-safe radar", async (t) => {
    const fixture = makeFixture(t, { nodes: GRAPH_NODES });
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("graph_impact");
    const exec = makeExec({ workingDirectory: fixture.root });

    const args = { focal_node_id: "chain-b", max_hops: 1 } as const;
    const output = (await tool.execute(args, exec)) as GraphImpactResult;
    assert.deepEqual(output.nodes.map((node) => node.id), ["chain-a", "chain-b", "chain-c"]);
    assert.equal(output.maxHops, 1);
    assert.ok(output.anomalies.supersededTombstones.length > 0);

    const rendered = renderTool(tool, args, output);
    assert.ok(rendered.text.includes("graph_impact"));
    assert.ok(rendered.text.includes("chain-b"));
  });

  it("defaults to the full workspace graph and rejects invalid max_hops", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("graph_impact");
    const exec = makeExec({ workingDirectory: fixture.root });

    const output = await tool.execute({}, exec);
    assert.equal(output.focalNodeId, null);
    assert.equal(output.maxHops, 2);
    assert.equal(output.nodes.length, 8);
    renderTool(tool, {}, output);

    await assert.rejects(
      tool.execute({ max_hops: 4 }, exec),
      (error: unknown) => expectHostError(error, "VALIDATION_ERROR"),
    );
  });

  it("rejects an already-aborted signal", async () => {
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    await assert.rejects(
      host.tool("graph_impact").execute({}, abortedExec()),
      (error: unknown) => expectAbort(error),
    );
  });
});

// ============================================================================
// 5. proposals_submit execution (staging only, D003)
// ============================================================================

const PROPOSAL_ARGS = {
  operation: "create-node",
  target_node_id: "landmine-fixture-staging",
  candidate_node_type: "landmine",
  candidate_epistemic_status: "exploratory",
  target_relative_path: "wiki/landmines/landmine-fixture-staging.md",
  proposed_markdown:
    "---\nid: landmine-fixture-staging\ntype: landmine\nstatus: exploratory\nowners: [john]\n---\n\n# Fixture landmine\n\nStaged for review.\n",
  rationale: "Captured a new empirical guardrail during WOS-5 host tool verification.",
} as const;

describe("proposals_submit tool", () => {
  it("stages a proposal with default producer tier and session provenance", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("proposals_submit");
    const exec = makeExec({ workingDirectory: fixture.root, sessionId: "test-session" });

    const output = await tool.execute(PROPOSAL_ARGS, exec);
    assert.equal(output.status, "pending");
    assert.equal(output.targetNodeId, "landmine-fixture-staging");
    assert.equal(output.targetRelativePath, "wiki/landmines/landmine-fixture-staging.md");
    assert.match(output.fingerprintSha256, /^[0-9a-f]{64}$/);

    const staging = openStagingStore(path.join(fixture.root, ".wikiwiz", "staging.sqlite"));
    t.after(() => staging.close());
    const record = staging.getProposal(output.proposalId);
    assert.ok(record !== null);
    assert.equal(record.operation, "create-node");
    assert.equal(record.producerId, "dsh-session");
    assert.equal(record.modelTier, "economy");
    assert.deepEqual(record.provenanceRefs, [
      { uri: "dsh-session:test-session", kind: "dsh-session" },
    ]);
    assert.equal(record.status, "pending");

    renderTool(tool, PROPOSAL_ARGS, output);
  });

  it("honors explicit producer, tier, scopes, confidence, and provenance refs", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("proposals_submit");
    const exec = makeExec({ workingDirectory: fixture.root, sessionId: "test-session" });

    const output = await tool.execute(
      {
        ...PROPOSAL_ARGS,
        producer_id: "daily-harvester",
        model_tier: "frontier",
        confidence: 0.7,
        scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
        provenance_refs: [
          { uri: "linear://WOS-5", kind: "work-ref" as const, excerpt: "WOS-5 tool slice" },
        ],
      },
      exec,
    );

    const staging = openStagingStore(path.join(fixture.root, ".wikiwiz", "staging.sqlite"));
    t.after(() => staging.close());
    const record = staging.getProposal(output.proposalId);
    assert.ok(record !== null);
    assert.equal(record.producerId, "daily-harvester");
    assert.equal(record.modelTier, "frontier");
    assert.equal(record.confidence, 0.7);
    assert.deepEqual(record.scopes, ["path:packages/dsh-plugin/**", "domain:dsh-plugin"]);
    assert.deepEqual(record.provenanceRefs, [
      { uri: "linear://WOS-5", kind: "work-ref", excerpt: "WOS-5 tool slice" },
    ]);
  });

  it("validates scopes, vault-relative paths, and supersede targets", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const tool = host.tool("proposals_submit");
    const exec = makeExec({ workingDirectory: fixture.root, sessionId: "test-session" });

    await assert.rejects(
      tool.execute({ ...PROPOSAL_ARGS, scopes: ["nope"] }, exec),
      (error: unknown) => expectHostError(error, "VALIDATION_ERROR"),
    );
    await assert.rejects(
      tool.execute({ ...PROPOSAL_ARGS, target_relative_path: "/etc/passwd" }, exec),
      (error: unknown) => expectHostError(error, "VALIDATION_ERROR"),
    );
    await assert.rejects(
      tool.execute({ ...PROPOSAL_ARGS, target_relative_path: "wiki/../escape.md" }, exec),
      (error: unknown) => expectHostError(error, "VALIDATION_ERROR"),
    );
    await assert.rejects(
      tool.execute({ ...PROPOSAL_ARGS, operation: "supersede-node" }, exec),
      (error: unknown) => expectHostError(error, "VALIDATION_ERROR"),
    );
  });

  it("rejects an already-aborted signal before staging anything", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    await assert.rejects(
      host.tool("proposals_submit").execute(PROPOSAL_ARGS, abortedExec()),
      (error: unknown) => expectAbort(error),
    );
    assert.equal(fs.existsSync(path.join(fixture.root, ".wikiwiz", "staging.sqlite")), false);
  });
});

// ============================================================================
// 6. Pruner formatting helpers
// ============================================================================

describe("pruner-safe formatting", () => {
  it("leaves short text untouched and truncates long text with an explicit ceiling marker", () => {
    const short = truncateForPruner("compact output");
    assert.equal(short.truncated, false);
    assert.equal(short.text, "compact output");
    assert.equal(short.originalChars, short.renderedChars);

    const longText = "x".repeat(20_000);
    const long = truncateForPruner(longText);
    assert.equal(long.truncated, true);
    assert.ok(long.renderedChars <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
    assert.equal(long.originalChars, 20_000);
    assert.ok(long.text.includes(String(DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS)));
    assert.ok(long.text.includes("truncated"));

    const tiny = truncateForPruner(longText, 40);
    assert.ok(tiny.renderedChars <= 40);
  });

  it("asserts against the real 8,192-character pruner ceiling", () => {
    assert.doesNotThrow(() => assertWithinPrunerBudget("x".repeat(1_000)));
    assert.throws(
      () => assertWithinPrunerBudget("x".repeat(DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS + 1)),
      (error: unknown) => expectHostError(error, "INTERNAL_ERROR"),
    );
  });
});

// ============================================================================
// Default session ledger sharing with `tools/pre-execute` (`D008` / `WOS-54`)
// ============================================================================

/** Path-scoped landmine so a check on `src/**` has something real to resolve. */
const DEFAULT_LEDGER_NODES: readonly FixtureNode[] = [
  {
    id: "landmine-default-ledger",
    type: "landmine",
    status: "active-truth",
    scopes: ["path:src/**"],
    body: "Default-ledger fixture trap: every `src/` mutation must be checked first.",
  },
];

describe("tools/pre-execute default ledger sharing (D008 / WOS-54)", () => {
  it("threads the process-wide ledger into wikiwiz_check and node_read", async (t) => {
    const ledger = new SessionGuardrailLedger();
    const previous = setDefaultSessionGuardrailLedger(ledger);
    try {
      assert.equal(createDefaultHostToolDependencies().ledger, ledger);

      const fixture = makeFixture(t, { nodes: DEFAULT_LEDGER_NODES });
      const host = createFakeHost();
      const dispose = registerWikiWizHostTools(host.ctx);
      try {
        // No explicit ledger option: registering must fall back to the process-wide singleton.
        await host.tool("wikiwiz_check").execute(
          { paths: ["src/billing/charge.ts"], plan_summary: "verify default ledger" },
          makeExec({ workingDirectory: fixture.root, sessionId: "sess-default-ledger" }),
        );
        assert.equal(
          ledger.isNodeCovered("session:sess-default-ledger", {
            id: "landmine-default-ledger",
            scopes: ["path:src/**"],
          }),
          true,
          "wikiwiz_check must record into the default ledger",
        );

        await host.tool("node_read").execute(
          { node_id: "landmine-default-ledger", resolution: "L0" },
          makeExec({ workingDirectory: fixture.root, sessionId: "sess-default-read" }),
        );
        assert.equal(
          ledger.isNodeCovered("session:sess-default-read", {
            id: "landmine-default-ledger",
            scopes: ["path:src/**"],
          }),
          true,
          "node_read must record into the default ledger",
        );
        assert.equal(ledger.isNodeCovered("session:sess-default-read", {
          id: "unrelated",
          scopes: ["path:src/**"],
        }), false);
      } finally {
        dispose();
      }
    } finally {
      setDefaultSessionGuardrailLedger(previous);
    }
  });
});
