/**
 * Real spawned-`node` stdio integration test (`D013`, `WOS-90`).
 *
 * Everything else in this suite drives the in-memory transport. This test is the one that proves the
 * actual process contract an MCP client depends on:
 *
 * 1. A child `node` process reaches a full handshake, tool call, and error frame over real pipes.
 * 2. **`stdout` carries exactly the JSON-RPC frames and nothing else** — asserted byte-for-byte, not
 *    by sampling, so a stray log line or banner anywhere in the process fails the test.
 * 3. Diagnostics land on `stderr`.
 * 4. EOF on `stdin` drains every in-flight request and exits `0` instead of truncating replies.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS, estimateUtf8Tokens } from "@wikiwiz/runtime";

import { seedVault } from "./support/vault-fixture.js";

const BIN_PATH = fileURLToPath(new URL("../src/bin.js", import.meta.url));

const FIXTURE_NODES = [
  {
    id: "D001-stdio",
    title: "Stdio transport decision",
    body: "The MCP server speaks newline-delimited JSON-RPC 2.0 over a child process's stdio.",
    scopes: ["domain:stdio"],
    links: { constrains: ["landmine-stdio"] },
  },
  {
    id: "landmine-stdio",
    title: "Never log to stdout",
    type: "landmine",
    body: "Any byte on stdout that is not a JSON-RPC frame corrupts the client connection.",
    scopes: ["domain:stdio"],
  },
] as const;

interface ChildRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
}

/** Spawns the built `bin.js`, feeds `input`, and resolves once the child exits. */
function runChild(cwd: string, input: string, env: NodeJS.ProcessEnv): Promise<ChildRun> {
  return new Promise<ChildRun>((resolve, reject) => {
    const child = spawn(process.execPath, [BIN_PATH], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`child did not exit; stdout=${stdout} stderr=${stderr.slice(0, 2000)}`));
    }, 30_000);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });

    child.stdin.end(input);
  });
}

test("a spawned node process serves a full MCP session with zero non-JSON-RPC stdout bytes", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });

  const input = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        clientInfo: { name: "spawned-test-client", version: "1.0.0" },
        _meta: { sessionId: "spawned-session" },
      },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "wikiwiz_search",
        arguments: { query: "stdio transport", limit: 5 },
        _meta: { sessionId: "spawned-session" },
      },
    }),
    '{"jsonrpc":"2.0","id":4,"method":', // deliberately malformed
  ].join("\n").concat("\n");

  const run = await runChild(vault.dir, input, {
    ...process.env,
    // No `WIKIWIZ_WORKSPACE`: the server must discover the vault from its own `cwd`.
    WIKIWIZ_WORKSPACE: "",
    WIKIWIZ_SESSION_ID: "spawned-session",
  });

  assert.equal(run.code, 0, `child exited ${String(run.code)}; stderr=${run.stderr}`);
  assert.ok(run.stderr.includes("[wikiwiz-mcp]"), `expected diagnostics on stderr, got: ${run.stderr}`);

  // Byte-for-byte stdout cleanliness: exactly the frames, each terminated by one newline.
  const lines = run.stdout.split("\n");
  assert.equal(lines.at(-1), "", "stdout must end with a newline");
  const frames = lines.slice(0, -1);
  assert.equal(
    run.stdout,
    frames.map((line) => `${line}\n`).join(""),
    "stdout contained bytes that are not part of a newline-terminated frame",
  );

  const parsed = frames.map((line) => {
    const message = JSON.parse(line) as { readonly jsonrpc?: unknown; readonly [key: string]: unknown };
    assert.equal(message.jsonrpc, "2.0", `non-JSON-RPC stdout line: ${line.slice(0, 160)}`);
    return message;
  });

  // 3 request responses + 1 parse-error frame; the notification must not be answered.
  assert.equal(parsed.length, 4, `unexpected frames: ${run.stdout}`);

  const byId = new Map<unknown, Record<string, unknown>>();
  for (const message of parsed) {
    byId.set(message["id"], message);
  }
  assert.equal(byId.has(null), true, "expected a -32700 frame with a null id");

  const initialize = byId.get(1)?.result as
    | {
        protocolVersion: string;
        capabilities: Record<string, unknown>;
        serverInfo: { name: string; version: string };
        instructions?: string;
      }
    | undefined;
  assert.ok(initialize !== undefined);
  assert.equal(initialize.protocolVersion, "2025-03-26");
  assert.deepEqual(initialize.capabilities, { tools: {}, prompts: {}, resources: {} });
  assert.equal(initialize.serverInfo.name, "wikiwiz-mcp");
  assert.equal(typeof initialize.instructions, "string");
  assert.ok(
    estimateUtf8Tokens(String(initialize.instructions)) <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
  );

  const tools = byId.get(2)?.result as { tools: Array<{ name: string }> } | undefined;
  assert.equal(tools?.tools.length, 7);
  assert.equal(tools?.tools[0]?.name, "context_compile");

  const search = byId.get(3)?.result as
    | { content: Array<{ type: string; text: string }>; isError?: boolean }
    | undefined;
  assert.notEqual(search?.isError, true);
  assert.equal(search?.content[0]?.type, "text");
  assert.equal(search?.content[0]?.text.includes("D001-stdio"), true);

  const parseFailure = byId.get(null) as { error: { code: number; message: string } };
  assert.equal(parseFailure.error.code, -32700);
});

test("the spawned process records guardrail coverage for subprocess hooks", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const { createWorkspaceSessionCoverageStore } = await import("@wikiwiz/runtime");

  const input = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "wikiwiz_check",
        arguments: {
          paths: ["packages/mcp/src/stdio.ts"],
          plan_summary: "Verify the spawned process records durable coverage.",
        },
        _meta: { sessionId: "spawned-coverage-session" },
      },
    }),
  ].join("\n").concat("\n");

  const run = await runChild(vault.dir, input, {
    ...process.env,
    WIKIWIZ_WORKSPACE: "",
  });
  assert.equal(run.code, 0, `stderr=${run.stderr}`);

  const store = createWorkspaceSessionCoverageStore(vault.dir);
  try {
    const record = store.readCoverage("session:spawned-coverage-session");
    assert.ok(record !== null, "expected the spawned process to persist guardrail coverage");
    assert.equal((record?.coveredPaths ?? []).includes("packages/mcp/src/stdio.ts"), true);
    const active = store.readCoverage("session:active");
    assert.ok(active !== null, "expected the workspace-level active session coverage row");
  } finally {
    store.close();
  }
});
