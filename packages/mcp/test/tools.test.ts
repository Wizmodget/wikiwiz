/**
 * Full 7-tool parity over MCP + shared `.wikiwiz/telemetry.sqlite` guardrail coverage
 * (`D007`, `D012`, `D013`, `WOS-90`).
 *
 * The assertions walk the documented pull-first order
 * (`wikiwiz_search` → `node_read` → `wikiwiz_check` → `wikiwiz_capture` → `proposals_submit` →
 * `context_compile` → `graph_impact`) so a single test proves the whole tool surface is reachable
 * through `tools/call`, pruner-safe, and recorded on the ledger a `wikiwiz hook pre-tool-use`
 * subprocess reads.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS, createWorkspaceSessionCoverageStore } from "@wikiwiz/runtime";

import { createWikiWizMcpServer } from "../src/index.js";
import type { JsonRpcSuccessResponse } from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

const SESSION_ID = "mcp-tools-session";

const FIXTURE_NODES = [
  {
    id: "D001-tools",
    title: "Tools decision",
    body: "The runtime owns the tool surface; every harness publishes the same seven definitions.",
    scopes: ["domain:tools"],
    invariants: { zero_new_npm_runtime_dependencies: true },
    links: { constrains: ["landmine-tools"] },
  },
  {
    id: "landmine-tools",
    title: "Tools landmine",
    type: "landmine",
    body: "Never render raw JSON into model-facing Markdown.",
    scopes: ["domain:tools"],
  },
  {
    id: "note-tools-related",
    title: "Related tools note",
    type: "note",
    body: "A related note so BM25 and the lineage graph have more than one edge to walk.",
    scopes: ["domain:tools"],
    links: { "derives-from": ["D001-tools"] },
  },
] as const;

const PROPOSED_MARKDOWN = [
  "---",
  "id: decision-mcp-parity",
  "type: decision",
  "status: ratified-decision",
  "owners: [john]",
  "scopes:",
  "  - domain:tools",
  "---",
  "",
  "# MCP parity decision",
  "",
  "All seven canonical tools answer identically over MCP and over the DSH tool plane.",
  "",
].join("\n");

interface ToolCallResult {
  readonly content: ReadonlyArray<{ readonly type: string; readonly text: string }>;
  readonly isError?: boolean;
}

function callResult(frame: unknown): ToolCallResult {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected a success frame, got ${JSON.stringify(frame)}`,
  );
  return (frame as JsonRpcSuccessResponse).result as ToolCallResult;
}

function textOf(result: ToolCallResult): string {
  return result.content.map((block) => block.text).join("\n");
}

test("all 7 canonical tools answer over tools/call, stay pruner-safe, and record ledger coverage", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer(
    { workspacePath: vault.dir },
    { env: {}, serverSessionId: "server-tools-session" },
  );
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", { protocolVersion: "2025-03-26" });

  const meta = { sessionId: SESSION_ID };
  const outputs: Record<string, ToolCallResult> = {};

  async function call(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    const result = callResult(
      await client.request("tools/call", { name, arguments: args, _meta: meta }),
    );
    assert.notEqual(result.isError, true, `${name} failed: ${textOf(result)}`);
    outputs[name] = result;
    return result;
  }

  // 1. wikiwiz_search — BM25 + scope discovery.
  const search = await call("wikiwiz_search", {
    query: "tool surface",
    scopes: ["domain:tools"],
    limit: 5,
  });
  assert.equal(textOf(search).includes("D001-tools"), true);
  assert.equal(textOf(search).includes("hit"), true);

  // 2. node_read — progressive disclosure (L1 digest by default in the protocol).
  const nodeRead = await call("node_read", { node_id: "D001-tools", resolution: "L1" });
  assert.equal(textOf(nodeRead).includes("Tools decision"), true);
  assert.equal(textOf(nodeRead).includes("L1 content"), true);

  // 3. wikiwiz_check — resolves governing guardrails and records coverage.
  const check = await call("wikiwiz_check", {
    paths: ["packages/mcp/src/server.ts"],
    plan_summary: "Exercise the whole MCP tool surface end to end.",
  });
  const checkText = textOf(check);
  assert.equal(checkText.startsWith("# wikiwiz_check: "), true);
  assert.equal(
    checkText.includes("clear") || checkText.includes("review-constraints"),
    true,
  );
  assert.equal(checkText.includes("packages/mcp/src/server.ts"), true);

  // 4. wikiwiz_capture — live steering / insight capture.
  const capture = await call("wikiwiz_capture", {
    title: "MCP tool parity",
    summary: "All seven canonical tools answer over MCP with identical rendering.",
    kind: "working-note",
    scopes: ["domain:tools"],
  });
  assert.equal(textOf(capture).startsWith("# wikiwiz_capture: "), true);

  // 5. proposals_submit — an authored Context Diff for human ratification.
  const proposal = await call("proposals_submit", {
    operation: "create-node",
    target_node_id: "decision-mcp-parity",
    candidate_node_type: "decision",
    candidate_epistemic_status: "ratified-decision",
    target_relative_path: "wiki/decisions/decision-mcp-parity.md",
    proposed_markdown: PROPOSED_MARKDOWN,
    rationale: "Proves the MCP transport stages canonical proposals instead of writing wiki/ files.",
    scopes: ["domain:tools"],
  });
  assert.equal(textOf(proposal).includes("decision-mcp-parity"), true);
  assert.equal(textOf(proposal).includes("pending"), true);

  // 6. context_compile — one bounded multi-node pack.
  const pack = await call("context_compile", {
    scopes: ["domain:tools"],
    token_budget: 2000,
  });
  assert.equal(textOf(pack).length > 0, true);
  assert.equal(textOf(pack).includes("D001-tools"), true);

  // 7. graph_impact — lineage and impact.
  const impact = await call("graph_impact", { focal_node_id: "D001-tools", max_hops: 2 });
  assert.equal(textOf(impact).includes("D001-tools"), true);

  // Every published text block stays inside the DSH pruner ceiling on every tool.
  assert.deepEqual(Object.keys(outputs).sort(), [
    "context_compile",
    "graph_impact",
    "node_read",
    "proposals_submit",
    "wikiwiz_capture",
    "wikiwiz_check",
    "wikiwiz_search",
  ]);
  for (const [name, result] of Object.entries(outputs)) {
    for (const block of result.content) {
      assert.equal(block.type, "text");
      assert.ok(
        block.text.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
        `${name} rendered ${block.text.length} chars (> ${WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS})`,
      );
      assert.ok(block.text.length > 0, `${name} rendered an empty block`);
    }
  }

  // `D012` / `D013`: the MCP `wikiwiz_check` coverage is durable and readable by a *subprocess*.
  const coverageStore = createWorkspaceSessionCoverageStore(vault.dir);
  try {
    const sessionCoverage = coverageStore.readCoverage(`session:${SESSION_ID}`);
    assert.ok(
      sessionCoverage !== null,
      "expected guardrail_coverage:<ws>:session:<id> in .wikiwiz/telemetry.sqlite",
    );
    assert.equal(
      (sessionCoverage?.coveredPaths ?? []).includes("packages/mcp/src/server.ts"),
      true,
    );

    // ...and the workspace-level active-session slot a `wikiwiz hook pre-tool-use` subprocess reads
    // when it has no MCP session identity of its own.
    const activeCoverage = coverageStore.readCoverage("session:active");
    assert.ok(activeCoverage !== null, "expected the workspace-level active session coverage row");
    assert.equal(
      (activeCoverage?.coveredPaths ?? []).includes("packages/mcp/src/server.ts"),
      true,
    );
  } finally {
    coverageStore.close();
  }
});

test("a failing tool reports isError: true instead of a JSON-RPC error frame", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", {});

  // Missing `node_id`: the runtime raises a validation error, which must surface as tool *data*.
  const missingArgs = callResult(
    await client.request("tools/call", { name: "node_read", arguments: {} }),
  );
  assert.equal(missingArgs.isError, true);
  assert.equal(textOf(missingArgs).includes("# node_read: failed"), true);
  assert.equal(textOf(missingArgs).includes("node_id"), true);

  // A node id that does not exist is a *successful* structured result, never an error.
  const notFound = callResult(
    await client.request("tools/call", {
      name: "node_read",
      arguments: { node_id: "nope-not-a-node" },
    }),
  );
  assert.notEqual(notFound.isError, true);
  assert.equal(textOf(notFound).includes("not found in the canonical"), true);

  // Non-object `arguments` is a params-level violation (`-32602`), not a tool error.
  const badArguments = await client.request("tools/call", {
    name: "node_read",
    arguments: "nope",
  });
  assert.ok(
    typeof badArguments === "object" && badArguments !== null && "error" in badArguments,
  );
  assert.equal(
    (badArguments as { readonly error: { readonly code: number } }).error.code,
    -32602,
  );
});
