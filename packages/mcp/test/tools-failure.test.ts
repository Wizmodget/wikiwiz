/**
 * Regression tests for MCP tool failure rendering (`WOS-166`).
 *
 * Verifies that `renderToolFailure` (exercised through `callMcpTool` and the real MCP server):
 * 1. Surfaces `WikiWizHostError.details.diagnostics` concisely (object and string entries), while
 *    staying bounded by the pruner ceiling and tolerating empty/malformed entries.
 * 2. Omits the self-referential `wikiwiz_search` fallback hint when `wikiwiz_search` itself fails.
 * 3. Preserves the `wikiwiz_search` fallback hint for all other tools (e.g. `node_read`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  WikiWizHostError,
} from "@wikiwiz/runtime";
import type {
  WikiWizCanonicalToolName,
  WikiWizToolCallContext,
  WikiWizToolDefinition,
} from "@wikiwiz/runtime";

import {
  callMcpTool,
  createWikiWizMcpServer,
  describeMcpTools,
} from "../src/index.js";
import type { JsonRpcSuccessResponse, McpCallToolResult } from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

const DEFAULT_FALLBACK_HINT =
  "Fix the call arguments and retry, or fall back to `wikiwiz_search` to discover valid IDs.";
const SEARCH_RETRY_HINT = "Fix the call arguments and retry.";

const TEST_CONTEXT: WikiWizToolCallContext = {
  sessionId: "tools-failure-test-session",
  workspacePath: "/tmp/unused-wikiwiz-test-workspace",
};

function stubFailingTool(
  name: WikiWizCanonicalToolName,
  error: unknown,
): WikiWizToolDefinition<any, any> {
  return {
    name,
    description: `Stub ${name} tool that throws for failure-rendering tests.`,
    inputSchema: { type: "object", properties: {} },
    outputSchema: { type: "object", properties: {} },
    renderResult: () => [],
    async execute() {
      throw error;
    },
  };
}

function callResult(frame: unknown): McpCallToolResult {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected a success frame, got ${JSON.stringify(frame)}`,
  );
  return (frame as JsonRpcSuccessResponse).result as McpCallToolResult;
}

function textOf(result: McpCallToolResult): string {
  return result.content.map((block) => block.text).join("\n");
}

test("callMcpTool renders WikiWizHostError details.diagnostics for object and string entries", async () => {
  const circular: Record<string, unknown> = {};
  circular["self"] = circular;

  const error = new WikiWizHostError(
    "VALIDATION_ERROR",
    "Candidate Markdown is not a valid WikiWiz node; fix the reported frontmatter diagnostics.",
    {
      targetRelativePath: "wiki/notes/bad-note.md",
      diagnostics: [
        {
          code: "YAML_SYNTAX_ERROR",
          message: "Unexpected\n  indentation",
          relativePath: "wiki/notes/bad-note.md",
          line: 4,
        },
        {
          code: "MISSING_NODE_ID",
          message: "Frontmatter requires an id.",
        },
        {
          line: 7,
          message: "Missing closing delimiter.",
        },
        {
          code: "BARE_CODE",
        },
        {
          relativePath: "wiki/notes/only-path.md",
        },
        {
          extra: "value",
          another: 123,
        },
        "  plain string\tdiagnostic  ",
        "   ",
        null,
        undefined,
        {},
        circular,
      ],
    },
  );
  const catalog = describeMcpTools([stubFailingTool("proposals_submit", error)]);

  const result = await callMcpTool(
    catalog,
    { name: "proposals_submit", arguments: {} },
    TEST_CONTEXT,
  );
  const text = textOf(result);

  assert.equal(result.isError, true);
  assert.ok(text.includes("# proposals_submit: failed"));
  assert.ok(text.includes("- code: VALIDATION_ERROR"));
  assert.ok(text.includes("- diagnostics:"));
  assert.ok(
    text.includes("  - line 4 [YAML_SYNTAX_ERROR]: Unexpected indentation (wiki/notes/bad-note.md)"),
    `unexpected output:\n${text}`,
  );
  assert.ok(text.includes("  - [MISSING_NODE_ID]: Frontmatter requires an id."));
  assert.ok(text.includes("  - line 7: Missing closing delimiter."));
  assert.ok(text.includes("  - [BARE_CODE]"));
  assert.ok(text.includes("  - wiki/notes/only-path.md"));
  assert.ok(text.includes('  - {"another":123,"extra":"value"}'));
  assert.ok(text.includes("  - plain string diagnostic"));
  assert.ok(text.includes("  - [unserializable diagnostic]"));
  assert.equal(text.includes("  - {}"), false);
  assert.ok(text.endsWith(DEFAULT_FALLBACK_HINT));
});

test("callMcpTool omits diagnostics section when diagnostics is empty, blank, or not an array", async () => {
  const cases: readonly (Readonly<Record<string, unknown>> | undefined)[] = [
    undefined,
    {},
    { diagnostics: [] },
    { diagnostics: ["", "   ", null, {}] },
    { diagnostics: "not-an-array" },
  ];

  for (const details of cases) {
    const error = new WikiWizHostError("VALIDATION_ERROR", "Bad arguments.", details);
    const catalog = describeMcpTools([stubFailingTool("node_read", error)]);
    const result = await callMcpTool(catalog, { name: "node_read", arguments: {} }, TEST_CONTEXT);
    const text = textOf(result);

    assert.equal(result.isError, true);
    assert.equal(text.includes("- diagnostics:"), false, `unexpected diagnostics in:\n${text}`);
  }
});

test("callMcpTool bounds oversized diagnostic lists to the pruner ceiling", async () => {
  const diagnostics = Array.from({ length: 200 }, (_, index) => ({
    code: `ERR_${index}`,
    line: index + 1,
    message: `Diagnostic detail payload ${"x".repeat(80)}`,
  }));
  const error = new WikiWizHostError("VALIDATION_ERROR", "Too many errors.", { diagnostics });
  const catalog = describeMcpTools([stubFailingTool("proposals_submit", error)]);

  const result = await callMcpTool(
    catalog,
    { name: "proposals_submit", arguments: {} },
    TEST_CONTEXT,
  );
  const text = textOf(result);

  assert.equal(result.isError, true);
  assert.ok(text.includes("- diagnostics:"));
  assert.ok(text.includes("line 1 [ERR_0]"));
  assert.ok(
    text.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
    `expected <= ${WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS} chars, got ${text.length}`,
  );
});

test("wikiwiz_search omits self-referential fallback hint while other tools keep it", async () => {
  const catalog = describeMcpTools([
    stubFailingTool("wikiwiz_search", new WikiWizHostError("VALIDATION_ERROR", "query required")),
    stubFailingTool("node_read", new WikiWizHostError("VALIDATION_ERROR", "node_id required")),
  ]);

  const searchResult = await callMcpTool(
    catalog,
    { name: "wikiwiz_search", arguments: {} },
    TEST_CONTEXT,
  );
  const searchText = textOf(searchResult);
  assert.equal(searchResult.isError, true);
  assert.ok(searchText.endsWith(SEARCH_RETRY_HINT), `unexpected output:\n${searchText}`);
  assert.equal(searchText.includes("fall back to `wikiwiz_search`"), false);
  assert.equal(searchText.includes("discover valid IDs"), false);

  const readResult = await callMcpTool(
    catalog,
    { name: "node_read", arguments: {} },
    TEST_CONTEXT,
  );
  const readText = textOf(readResult);
  assert.equal(readResult.isError, true);
  assert.ok(readText.endsWith(DEFAULT_FALLBACK_HINT), `unexpected output:\n${readText}`);
});

test("real MCP server surfaces frontmatter diagnostics for proposals_submit and adjusts retry hints", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "D001-failure-fixture",
        title: "Failure fixture decision",
        body: "Minimal canonical node for MCP tool failure integration tests.",
        scopes: ["domain:tools"],
      },
    ] as never,
  });
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", { protocolVersion: "2025-03-26" });

  // `proposals_submit` with invalid frontmatter (missing required fields).
  const invalidProposal = callResult(
    await client.request("tools/call", {
      name: "proposals_submit",
      arguments: {
        operation: "create-node",
        target_node_id: "note-invalid-frontmatter",
        candidate_node_type: "note",
        candidate_epistemic_status: "exploratory",
        target_relative_path: "wiki/notes/note-invalid-frontmatter.md",
        proposed_markdown: "# Missing frontmatter delimiters\n\nJust body prose.\n",
        rationale: "Exercises frontmatter diagnostic rendering over MCP.",
        scopes: ["domain:tools"],
      },
    }),
  );
  const proposalText = textOf(invalidProposal);
  assert.equal(invalidProposal.isError, true);
  assert.ok(proposalText.includes("- code: VALIDATION_ERROR"));
  assert.ok(proposalText.includes("- diagnostics:"), `expected diagnostics in:\n${proposalText}`);
  assert.ok(
    proposalText.includes("[MISSING_FRONTMATTER]"),
    `expected MISSING_FRONTMATTER diagnostic in:\n${proposalText}`,
  );
  assert.ok(proposalText.endsWith(DEFAULT_FALLBACK_HINT));

  // `wikiwiz_search` failure must not tell the model to fall back to `wikiwiz_search`.
  const failedSearch = callResult(
    await client.request("tools/call", {
      name: "wikiwiz_search",
      arguments: {},
    }),
  );
  const searchText = textOf(failedSearch);
  assert.equal(failedSearch.isError, true);
  assert.ok(searchText.endsWith(SEARCH_RETRY_HINT), `unexpected output:\n${searchText}`);
  assert.equal(searchText.includes("fall back to `wikiwiz_search`"), false);

  // `node_read` failure still points to `wikiwiz_search`.
  const failedRead = callResult(
    await client.request("tools/call", {
      name: "node_read",
      arguments: {},
    }),
  );
  const readText = textOf(failedRead);
  assert.equal(failedRead.isError, true);
  assert.ok(readText.endsWith(DEFAULT_FALLBACK_HINT), `unexpected output:\n${readText}`);
});
