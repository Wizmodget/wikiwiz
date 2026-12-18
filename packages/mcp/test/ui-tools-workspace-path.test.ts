/**
 * Regression tests for `WOS-165`: `wikiwiz_ui_query` and `wikiwiz_ui_mutate` must reject
 * extraneous top-level keys (including `workspace_path`) and snake_case `params.workspace_path`
 * instead of silently ignoring them and falling back to the default/registered vault.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { WikiWizHostService } from "@wikiwiz/runtime";

import {
  MCP_JSONRPC_ERROR_CODES,
  McpJsonRpcError,
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  callMcpUiTool,
  createWikiWizMcpServer,
} from "../src/index.js";
import type { JsonRpcErrorResponse, JsonRpcSuccessResponse } from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

function createSpyService(): {
  readonly getService: () => WikiWizHostService;
  readonly getServiceCalls: () => number;
  readonly invokedMethods: () => readonly string[];
} {
  let serviceLookups = 0;
  const calls: string[] = [];
  const service = new Proxy(
    {},
    {
      get(_target, property: string | symbol) {
        if (typeof property !== "string") {
          return undefined;
        }
        return async () => {
          calls.push(property);
          return { ok: true, method: property };
        };
      },
    },
  ) as WikiWizHostService;
  return {
    getService() {
      serviceLookups += 1;
      return service;
    },
    getServiceCalls: () => serviceLookups,
    invokedMethods: () => calls,
  };
}

function assertInvalidParamsError(error: unknown, pattern: RegExp): asserts error is McpJsonRpcError {
  assert.ok(error instanceof McpJsonRpcError, `expected McpJsonRpcError, got ${String(error)}`);
  assert.equal(error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);
  assert.match(error.message, pattern);
}

function errorFrame(frame: unknown): JsonRpcErrorResponse {
  assert.ok(
    typeof frame === "object" && frame !== null && "error" in frame,
    `expected JSON-RPC error frame, got ${JSON.stringify(frame)}`,
  );
  return frame as JsonRpcErrorResponse;
}

function successFrame(frame: unknown): JsonRpcSuccessResponse {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected JSON-RPC success frame, got ${JSON.stringify(frame)}`,
  );
  return frame as JsonRpcSuccessResponse;
}

const UI_TOOL_CASES = [
  { toolName: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME, method: "workspace.status" },
  { toolName: WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME, method: "proposals.submit" },
] as const;

for (const { toolName, method } of UI_TOOL_CASES) {
  test(`${toolName} rejects top-level workspace_path with invalidParams without invoking service`, async () => {
    const spy = createSpyService();
    await assert.rejects(
      () =>
        callMcpUiTool({
          name: toolName,
          rawArguments: {
            id: "req-1",
            method,
            params: {},
            workspace_path: "/tmp/other-vault",
          },
          defaultWorkspacePath: "/tmp/default-vault",
          getService: spy.getService,
          signal: new AbortController().signal,
        }),
      (error: unknown) => {
        assertInvalidParamsError(error, /workspace_path.*workspacePath.*params/u);
        return true;
      },
    );
    assert.equal(spy.getServiceCalls(), 0);
    assert.deepEqual(spy.invokedMethods(), []);
  });

  test(`${toolName} rejects extraneous top-level keys (sorted, without workspacePath hint for unrelated keys)`, async () => {
    const spy = createSpyService();
    await assert.rejects(
      () =>
        callMcpUiTool({
          name: toolName,
          rawArguments: {
            method,
            zeta: true,
            alpha: 1,
          },
          defaultWorkspacePath: "/tmp/default-vault",
          getService: spy.getService,
          signal: new AbortController().signal,
        }),
      (error: unknown) => {
        assertInvalidParamsError(error, /"alpha", "zeta"/u);
        assert.equal(error.message.includes("workspacePath"), false);
        return true;
      },
    );
    assert.equal(spy.getServiceCalls(), 0);
    assert.deepEqual(spy.invokedMethods(), []);
  });

  test(`${toolName} rejects top-level workspacePath as an unexpected key`, async () => {
    const spy = createSpyService();
    await assert.rejects(
      () =>
        callMcpUiTool({
          name: toolName,
          rawArguments: {
            method,
            workspacePath: "/tmp/other-vault",
          },
          defaultWorkspacePath: "/tmp/default-vault",
          getService: spy.getService,
          signal: new AbortController().signal,
        }),
      (error: unknown) => {
        assertInvalidParamsError(error, /"workspacePath"/u);
        return true;
      },
    );
    assert.equal(spy.getServiceCalls(), 0);
    assert.deepEqual(spy.invokedMethods(), []);
  });

  test(`${toolName} rejects snake_case params.workspace_path and hints params.workspacePath`, async () => {
    const spy = createSpyService();
    await assert.rejects(
      () =>
        callMcpUiTool({
          name: toolName,
          rawArguments: {
            id: "req-2",
            method,
            params: { workspace_path: "/tmp/other-vault" },
          },
          defaultWorkspacePath: "/tmp/default-vault",
          getService: spy.getService,
          signal: new AbortController().signal,
        }),
      (error: unknown) => {
        assertInvalidParamsError(error, /params\.workspace_path.*params\.workspacePath/u);
        return true;
      },
    );
    assert.equal(spy.getServiceCalls(), 0);
    assert.deepEqual(spy.invokedMethods(), []);
  });

  test(`${toolName} rejects params.workspace_path even when workspacePath is also supplied or empty`, async () => {
    for (const badParams of [
      { workspace_path: "/tmp/other-vault", workspacePath: "/tmp/default-vault" },
      { workspace_path: "" },
      { workspace_path: null },
    ]) {
      const spy = createSpyService();
      await assert.rejects(
        () =>
          callMcpUiTool({
            name: toolName,
            rawArguments: {
              method,
              params: badParams,
            },
            defaultWorkspacePath: "/tmp/default-vault",
            getService: spy.getService,
            signal: new AbortController().signal,
          }),
        (error: unknown) => {
          assertInvalidParamsError(error, /params\.workspace_path/u);
          return true;
        },
      );
      assert.equal(spy.getServiceCalls(), 0);
      assert.deepEqual(spy.invokedMethods(), []);
    }
  });
}

test("wikiwiz_ui_query allows camelCase params.workspacePath, omitted optional keys, and wikiwiz_open still accepts top-level workspace_path", async () => {
  const spy = createSpyService();
  await callMcpUiTool({
    name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
    rawArguments: {
      id: "req-ok",
      method: "workspace.status",
      params: { workspacePath: "/tmp/default-vault" },
    },
    defaultWorkspacePath: "/tmp/default-vault",
    getService: spy.getService,
    signal: new AbortController().signal,
  });
  await callMcpUiTool({
    name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
    rawArguments: { method: "workspace.status" },
    defaultWorkspacePath: "/tmp/default-vault",
    getService: spy.getService,
    signal: new AbortController().signal,
  });
  assert.deepEqual(spy.invokedMethods(), ["workspace.status", "workspace.status"]);

  const openSpy = createSpyService();
  const opened = await callMcpUiTool({
    name: WIKIWIZ_MCP_OPEN_TOOL_NAME,
    rawArguments: { workspace_path: "/tmp/override-vault" },
    defaultWorkspacePath: "/tmp/default-vault",
    getService: openSpy.getService,
    signal: new AbortController().signal,
  });
  assert.equal(
    (opened.structuredContent as { readonly workspacePath?: string } | undefined)?.workspacePath,
    "/tmp/override-vault",
  );
  assert.equal(openSpy.getServiceCalls(), 0);
});

test("MCP server returns JSON-RPC INVALID_PARAMS (-32602) and executes no mutation against the default vault", async (t) => {
  const defaultVault = seedVault(t, {
    nodes: [
      {
        id: "home",
        title: "Home",
        type: "playbook",
        body: "# Home\n\nDefault vault.",
      },
    ],
  });
  const otherVault = seedVault(t, {
    nodes: [
      {
        id: "home",
        title: "Other Home",
        type: "playbook",
        body: "# Other Home\n\nOther vault.",
      },
    ],
  });

  const server = createWikiWizMcpServer(
    { workspacePath: defaultVault.dir, uiApps: "always" },
    { env: {} },
  );
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", { protocolVersion: "2025-03-26" });

  const submission = {
    operation: "create-node",
    targetNodeId: "d999-must-not-land",
    candidateNodeType: "decision",
    candidateEpistemicStatus: "ratified-decision",
    targetRelativePath: "wiki/decisions/d999-must-not-land.md",
    proposedMarkdown: [
      "---",
      "id: d999-must-not-land",
      "type: decision",
      "status: ratified-decision",
      "owners: [john]",
      "scopes:",
      "  - domain:wizos",
      "---",
      "",
      "# Must Not Land",
      "",
      "Should never be staged into the default vault.",
      "",
    ].join("\n"),
    rationale: "WOS-165 regression check.",
    producerId: "mcp-app-ui",
    modelTier: "human",
    provenanceRefs: [{ uri: "dsh-session://wos-165", kind: "dsh-session" }],
  };

  for (const args of [
    { id: "q-top", method: "workspace.status", params: {}, workspace_path: otherVault.dir },
    { id: "q-param", method: "workspace.status", params: { workspace_path: otherVault.dir } },
  ]) {
    const res = errorFrame(
      await client.request("tools/call", {
        name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
        arguments: args,
      }),
    );
    assert.equal(res.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);
    assert.match(res.error.message, /workspace_path/u);
    assert.match(res.error.message, /workspacePath/u);
  }

  for (const args of [
    { id: "m-top", method: "proposals.submit", params: { submission }, workspace_path: otherVault.dir },
    {
      id: "m-param",
      method: "proposals.submit",
      params: { submission, workspace_path: otherVault.dir },
    },
  ]) {
    const res = errorFrame(
      await client.request("tools/call", {
        name: WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
        arguments: args,
      }),
    );
    assert.equal(res.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);
    assert.match(res.error.message, /workspace_path/u);
    assert.match(res.error.message, /workspacePath/u);
  }

  // Confirm neither rejected mutation staged a proposal into the default vault.
  const inbox = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: { id: "inbox-check", method: "proposals.list", params: { statuses: ["pending"] } },
    }),
  ).result as {
    structuredContent: {
      response: { ok: boolean; result: { items: readonly unknown[] } };
    };
  };
  assert.equal(inbox.structuredContent.response.ok, true);
  assert.equal(inbox.structuredContent.response.result.items.length, 0);
});
