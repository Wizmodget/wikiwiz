/**
 * Regression tests for `WOS-175`: `server.ts` must NOT record rejected top-level
 * `workspace_path` / `workspacePath` into `recentWorkspacePaths` before `callMcpUiTool`
 * validates the call, while still recording validated nested `params.workspacePath`
 * for accepted UI RPC calls and valid top-level `workspace_path` for `wikiwiz_open`
 * and the 7 canonical agent tools.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  MCP_JSONRPC_ERROR_CODES,
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  createWikiWizMcpServer,
} from "../src/index.js";
import type { JsonRpcErrorResponse, JsonRpcSuccessResponse } from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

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

async function listDiscoveredFolders(
  client: ReturnType<typeof connectClient>,
): Promise<readonly string[]> {
  const res = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "disc-check",
        method: "workspace.discoverOpenFolders",
        params: { includeInitialized: true },
      },
    }),
  ).result as {
    structuredContent: {
      response: {
        ok: boolean;
        result: { folders: Array<{ folderPath: string }> };
      };
    };
  };
  assert.equal(res.structuredContent.response.ok, true);
  return res.structuredContent.response.result.folders.map((folder) => folder.folderPath);
}

test("WOS-175: rejected UI calls with top-level workspace_path/workspacePath do not leak into workspace.discoverOpenFolders, while accepted calls record properly", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-wos175-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  t.after(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  const makeVault = (title: string) =>
    seedVault(t, {
      nodes: [
        {
          id: "home",
          title,
          type: "playbook",
          body: `# ${title}\n\nSeeded vault.`,
        },
      ],
    });

  const defaultVault = makeVault("Default Vault");
  const rejectedQueryTopSnake = makeVault("Rejected Query Top Snake");
  const rejectedQueryTopCamel = makeVault("Rejected Query Top Camel");
  const rejectedMutateTopSnake = makeVault("Rejected Mutate Top Snake");
  const rejectedQueryParamSnake = makeVault("Rejected Query Param Snake");
  const rejectedMismatchTool = makeVault("Rejected Mismatch Tool");
  const acceptedQueryVault = makeVault("Accepted Query Vault");
  const acceptedOpenVault = makeVault("Accepted Open Vault");
  const acceptedAgentVault = makeVault("Accepted Agent Vault");

  // Seed registry so the global server starts workspace-neutral (no bound agent workspace),
  // matching global MCP installs while keeping the UI switcher active.
  fs.writeFileSync(
    registryPath,
    JSON.stringify({
      version: 1,
      workspaces: [
        {
          workspacePath: fs.realpathSync(defaultVault.dir),
          displayName: "Default",
          updatedAt: new Date().toISOString(),
        },
      ],
    }),
    "utf8",
  );

  const server = createWikiWizMcpServer(
    {
      workspaceRegistryPath: registryPath,
      uiApps: "always",
    },
    {
      env: { WIKIWIZ_HOME: homeDir },
      cwd: homeDir,
    },
  );
  t.after(async () => {
    await server.close();
  });

  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", { protocolVersion: "2025-03-26" });

  // 1. Extraneous top-level workspace_path on wikiwiz_ui_query -> -32602, not recorded.
  const qTopSnake = errorFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "q-top-snake",
        method: "workspace.status",
        params: {},
        workspace_path: rejectedQueryTopSnake.dir,
      },
    }),
  );
  assert.equal(qTopSnake.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);

  // 2. Extraneous top-level workspacePath on wikiwiz_ui_query -> -32602, not recorded.
  const qTopCamel = errorFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "q-top-camel",
        method: "workspace.status",
        params: {},
        workspacePath: rejectedQueryTopCamel.dir,
      },
    }),
  );
  assert.equal(qTopCamel.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);

  // 3. Extraneous top-level workspace_path on wikiwiz_ui_mutate -> -32602, not recorded.
  const mTopSnake = errorFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
      arguments: {
        id: "m-top-snake",
        method: "proposals.review",
        params: {},
        workspace_path: rejectedMutateTopSnake.dir,
      },
    }),
  );
  assert.equal(mTopSnake.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);

  // 4. Snake-case params.workspace_path on wikiwiz_ui_query -> -32602, not recorded.
  const qParamSnake = errorFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "q-param-snake",
        method: "workspace.status",
        params: { workspace_path: rejectedQueryParamSnake.dir },
      },
    }),
  );
  assert.equal(qParamSnake.error.code, MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS);

  // 5. Mutating RPC sent via wikiwiz_ui_query -> response.ok === false (BAD_REQUEST), not recorded.
  const mismatch = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "q-mismatch",
        method: "proposals.submit",
        params: { workspacePath: rejectedMismatchTool.dir },
      },
    }),
  ).result as { structuredContent: { response: { ok: boolean } } };
  assert.equal(mismatch.structuredContent.response.ok, false);

  const afterRejected = await listDiscoveredFolders(client);
  for (const rejectedVault of [
    rejectedQueryTopSnake,
    rejectedQueryTopCamel,
    rejectedMutateTopSnake,
    rejectedQueryParamSnake,
    rejectedMismatchTool,
  ]) {
    assert.equal(
      afterRejected.includes(fs.realpathSync(rejectedVault.dir)),
      false,
      `rejected vault ${rejectedVault.dir} must not appear in discoverOpenFolders`,
    );
  }

  // 6. Valid wikiwiz_ui_query with nested params.workspacePath -> ok: true, recorded.
  const validQuery = successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "q-valid",
        method: "workspace.status",
        params: { workspacePath: acceptedQueryVault.dir },
      },
    }),
  ).result as { structuredContent: { response: { ok: boolean } } };
  assert.equal(validQuery.structuredContent.response.ok, true);

  // 7. Valid wikiwiz_open with top-level workspace_path -> succeeds, recorded.
  successFrame(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_OPEN_TOOL_NAME,
      arguments: { workspace_path: acceptedOpenVault.dir },
    }),
  );

  // 8. Valid canonical agent tool (wikiwiz_search) with top-level workspace_path -> succeeds, recorded.
  const agentSearch = successFrame(
    await client.request("tools/call", {
      name: "wikiwiz_search",
      arguments: {
        query: "Home",
        workspace_path: acceptedAgentVault.dir,
      },
    }),
  ).result as { isError?: boolean };
  assert.notEqual(agentSearch.isError, true);

  const afterAccepted = await listDiscoveredFolders(client);
  for (const acceptedVault of [acceptedQueryVault, acceptedOpenVault, acceptedAgentVault]) {
    assert.equal(
      afterAccepted.includes(fs.realpathSync(acceptedVault.dir)),
      true,
      `accepted vault ${acceptedVault.dir} should appear in discoverOpenFolders`,
    );
  }
  for (const rejectedVault of [
    rejectedQueryTopSnake,
    rejectedQueryTopCamel,
    rejectedMutateTopSnake,
    rejectedQueryParamSnake,
    rejectedMismatchTool,
  ]) {
    assert.equal(
      afterAccepted.includes(fs.realpathSync(rejectedVault.dir)),
      false,
      `rejected vault ${rejectedVault.dir} must still not appear in discoverOpenFolders`,
    );
  }
});
