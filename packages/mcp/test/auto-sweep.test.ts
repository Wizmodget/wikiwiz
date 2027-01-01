/**
 * Layer A MCP-server automatic Sweeper tests (`D023` §6):
 * - Hookless MCP clients (Claude Desktop, Grok Build CLI) that never open the MCP App UI still
 *   trigger debounced idle sweeps on agent tool calls (`wikiwiz_check`).
 * - Opening the UI surface reports honest `Sweeper · Auto` when `autoReviewFinishedChats` is ON
 *   and flips to `Sweeper · Manual` when toggled OFF via `ai.updateGlobalSettings`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_RESOURCE_MIME_TYPE,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  createWikiWizMcpServer,
} from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { makeTempRoot, seedVault } from "./support/vault-fixture.js";

function successResult<T = Record<string, unknown>>(frame: unknown): T {
  assert.ok(
    typeof frame === "object" && frame !== null && "result" in frame,
    `expected success frame, got ${JSON.stringify(frame)}`,
  );
  return (frame as { readonly result: T }).result;
}

test("D023 §6 MCP E2E: headless MCP agent activity triggers debounced idle sweep and UI footer reflects Auto/Manual toggle", async (t) => {
  const vault = seedVault(t, {
    nodes: [{ id: "home", title: "Home", type: "playbook", body: "Home body." }],
  });
  const homeDir = makeTempRoot(t, "mcp-autosweep-home-");

  const settledEvents: Array<{ trigger: string; executed: boolean; reason: string }> = [];
  let resolveIdle: (() => void) | null = null;
  const idleSettled = new Promise<void>((resolve) => {
    resolveIdle = resolve;
  });

  const server = createWikiWizMcpServer(
    {
      workspacePath: vault.dir,
      uiApps: "always",
      autoSweep: {
        enabled: true,
        // Keep boot settle long so the agent tool call's idle timer fires first without opening UI.
        bootSettleMs: 60_000,
        quietSettleMs: 40,
        inSessionCooldownMs: 10,
        transcriptAdapters: [],
        onSweepSettled: (event) => {
          settledEvents.push({
            trigger: event.trigger,
            executed: event.executed,
            reason: event.reason,
          });
          if (event.trigger === "idle") {
            resolveIdle?.();
          }
        },
      },
    },
    {
      env: {
        HOME: homeDir,
        WIKIWIZ_HOME: `${homeDir}/.wikiwiz`,
        WIKIWIZ_DISABLE_OS_KEYCHAIN: "1",
        WIKIWIZ_DISABLE_HOST_AGENT_CLI: "1",
      },
    },
  );
  t.after(async () => {
    await server.close();
  });

  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", {
    protocolVersion: "2025-03-26",
    clientInfo: { name: "claude-desktop", version: "1.0.0" },
    capabilities: {
      extensions: {
        [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE] },
      },
    },
  });

  // 1. Agent calls `wikiwiz_check` WITHOUT ever calling any UI tool -> triggers debounced idle sweep!
  await client.request("tools/call", {
    name: "wikiwiz_check",
    arguments: {
      workspace_path: vault.dir,
      scopes: ["domain:fixture"],
      plan_summary: "Inspect baseline before edits",
    },
  });

  await Promise.race([
    idleSettled,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("timed out waiting for MCP agent idle sweep")), 5_000),
    ),
  ]);
  const idleEvent = settledEvents.find((e) => e.trigger === "idle");
  assert.ok(idleEvent !== undefined, "expected an idle sweep triggered by MCP agent activity");
  assert.equal(idleEvent.executed, true);

  // 2. Query UI `telemetry.catchUp` -> reports honest `Sweeper · Auto` (`scheduled: true`).
  const catchUpAuto = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          sweeperSchedule?: { localScheduleLabel: string; scheduled: boolean };
        };
      };
    };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "cu-auto",
        method: "telemetry.catchUp",
        params: { workspacePath: vault.dir },
      },
    }),
  );
  assert.equal(catchUpAuto.structuredContent.response.ok, true);
  assert.equal(
    catchUpAuto.structuredContent.response.result.sweeperSchedule?.localScheduleLabel,
    "Auto",
  );
  assert.equal(catchUpAuto.structuredContent.response.result.sweeperSchedule?.scheduled, true);

  // 3. Toggle `autoReviewFinishedChats: false` via `ai.updateGlobalSettings` -> flips to `Manual`.
  await client.request("tools/call", {
    name: WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
    arguments: {
      id: "ai-off",
      method: "ai.updateGlobalSettings",
      params: { autoReviewFinishedChats: false },
    },
  });
  const catchUpManual = successResult<{
    structuredContent: {
      response: {
        ok: boolean;
        result: {
          sweeperSchedule?: { localScheduleLabel: string; scheduled: boolean };
        };
      };
    };
  }>(
    await client.request("tools/call", {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      arguments: {
        id: "cu-manual",
        method: "telemetry.catchUp",
        params: { workspacePath: vault.dir },
      },
    }),
  );
  assert.equal(catchUpManual.structuredContent.response.ok, true);
  assert.equal(
    catchUpManual.structuredContent.response.result.sweeperSchedule?.localScheduleLabel,
    "Manual",
  );
  assert.equal(catchUpManual.structuredContent.response.result.sweeperSchedule?.scheduled, false);
});
