/**
 * WOS-182: VS Code / Code-OSS fork 1-click `workbench.action.chat.open` handoff tests.
 *
 * Verifies:
 * 1. Stdio worker bridge forwards `ai.dispatchHandoff` host callback and sets
 *    `supportsCodingAgentHandoff: true` even when no `vscode.lm` model is available.
 * 2. When `dispatchHandoff` succeeds, `ai.handoffAction` returns
 *    `{ dispatched: true, mode: "chat-message" }`.
 * 3. When `dispatchHandoff` returns `null` (command unavailable/throws on a fork),
 *    `ai.handoffAction` degrades cleanly to `{ dispatched: false, mode: "clipboard-fallback" }`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import {
  VSCODE_RPC_WORKER_HANDOFF_FLAG,
  parseRpcWorkerArgs,
  startRpcWorkerSession,
} from "../src/rpc-worker.js";
import type { AiHandoffActionResult } from "@wikiwiz/runtime";

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("WOS-182: parseRpcWorkerArgs recognizes --has-handoff flag", () => {
  const parsed = parseRpcWorkerArgs([
    "--wikiwiz-rpc-worker",
    "--workspace",
    "/tmp/example",
    "--host-bridge",
    VSCODE_RPC_WORKER_HANDOFF_FLAG,
  ]);
  assert.equal(parsed.enableHostBridge, true);
  assert.equal(parsed.hasHandoff, true);
});

test("WOS-182: stdio worker enables supportsCodingAgentHandoff and dispatches/falls back cleanly", async (t) => {
  const workspaceDir = makeTempDir(t, "wos182-vscode-worker-");
  const input = new PassThrough();
  const output = new PassThrough();
  const received: Array<Record<string, unknown>> = [];

  output.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      received.push(JSON.parse(trimmed) as Record<string, unknown>);
    }
  });

  let shouldFail = false;
  const session = startRpcWorkerSession({
    defaultWorkspacePath: workspaceDir,
    input,
    output,
    env: {},
    enableHostBridge: true,
    hasHandoff: true,
    dispatchHandoff: async (params): Promise<AiHandoffActionResult | null> => {
      if (shouldFail) {
        return null;
      }
      return {
        dispatched: true,
        plane: "coding-agent-handoff",
        mode: "chat-message",
        message: "Opened chat with starter-pack instructions.",
        copyablePrompt: params.copyablePrompt,
      };
    },
  });
  t.after(() => session.close());

  const send = async (id: string, method: string, params: Record<string, unknown> = {}) => {
    input.write(`${JSON.stringify({ id, method, params })}\n`);
    for (let i = 0; i < 100; i += 1) {
      const match = received.find((f) => f["id"] === id);
      if (match) return match;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for response id=${id}`);
  };

  // 1. ai.getGlobalSettings reports coding-agent-handoff when no direct LLM is active.
  const settingsResp = await send("1", "ai.getGlobalSettings", { workspacePath: workspaceDir });
  assert.equal(settingsResp["ok"], true);
  const settings = settingsResp["result"] as { capabilities?: { planeA?: string } };
  assert.equal(settings.capabilities?.planeA, "coding-agent-handoff");

  // 2. Successful dispatch returns chat-message.
  const okResp = await send("2", "ai.handoffAction", {
    action: "onboard-starter-pack",
    workspacePath: workspaceDir,
    skillName: "wikiwiz-onboard",
    prompt: "/wikiwiz-onboard Draft starter docs",
    target: "new",
  });
  assert.equal(okResp["ok"], true);
  const okResult = okResp["result"] as AiHandoffActionResult;
  assert.equal(okResult.dispatched, true);
  assert.equal(okResult.mode, "chat-message");

  // 3. Fallback (command missing/rejected) returns clipboard-fallback cleanly.
  shouldFail = true;
  const fallbackResp = await send("3", "ai.handoffAction", {
    action: "onboard-starter-pack",
    workspacePath: workspaceDir,
    skillName: "wikiwiz-onboard",
    prompt: "/wikiwiz-onboard Draft starter docs",
    target: "new",
  });
  assert.equal(fallbackResp["ok"], true);
  const fallbackResult = fallbackResp["result"] as AiHandoffActionResult;
  assert.equal(fallbackResult.dispatched, false);
  assert.equal(fallbackResult.mode, "clipboard-fallback");
  assert.ok(fallbackResult.copyablePrompt && fallbackResult.copyablePrompt.includes("wikiwiz-onboard"));
});

test("VS Code worker falls back to hostAgentAdapter (e.g. Claude Code / Codex CLI) for Plane A when vscode.lm is absent", async (t) => {
  const workspaceDir = makeTempDir(t, "vscode-cli-fallback-");
  const input = new PassThrough();
  const output = new PassThrough();
  const received: Array<Record<string, unknown>> = [];

  output.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      received.push(JSON.parse(trimmed) as Record<string, unknown>);
    }
  });

  const session = startRpcWorkerSession({
    defaultWorkspacePath: workspaceDir,
    input,
    output,
    env: {},
    enableHostBridge: true,
    hasHandoff: true,
    hostAgentAdapter: {
      isAvailable: () => true,
      resolveRoute: async () => ({ provider: "claude-cli", model: "claude-sonnet" }),
      complete: async () => "ok",
      listModels: async () => [
        {
          provider: "claude-cli",
          providerName: "Claude CLI",
          model: "claude-sonnet",
          modelName: "Claude Sonnet",
        },
      ],
    },
  });
  t.after(() => session.close());

  const send = async (id: string, method: string, params: Record<string, unknown> = {}) => {
    input.write(`${JSON.stringify({ id, method, params })}\n`);
    for (let i = 0; i < 100; i += 1) {
      const match = received.find((f) => f["id"] === id);
      if (match) return match;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for response id=${id}`);
  };

  const settingsResp = await send("1", "ai.getGlobalSettings", { workspacePath: workspaceDir });
  assert.equal(settingsResp["ok"], true);
  const settings = settingsResp["result"] as {
    capabilities?: { planeA?: string; hostAgentAvailable?: boolean };
  };
  assert.equal(settings.capabilities?.planeA, "host-agent");
  assert.equal(settings.capabilities?.hostAgentAvailable, true);
});
