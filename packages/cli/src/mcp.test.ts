/**
 * `wikiwiz mcp` stdio entrypoint contract test (`WOS-92`, `WOS-90`, `D013`).
 *
 * The acceptance criterion is a *byte-level* property — "zero CLI banner/spinner noise ever touches
 * `stdout`" — so this test drives a real spawned `node packages/cli/dist/index.js mcp` child and
 * parses **every** non-empty stdout line as a JSON-RPC 2.0 frame. A single stray banner line fails
 * the test, which is exactly what happens to an MCP client whose transport is corrupted.
 *
 * It also proves the practical wiring an external harness depends on: a full handshake, a stable
 * seven-tool surface, and a graceful exit `0` on EOF.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

/** The locked seven-tool registry every harness publishes (`D007`, `D013`). */
const CANONICAL_TOOL_NAMES = [
  "context_compile",
  "node_read",
  "graph_impact",
  "proposals_submit",
  "wikiwiz_search",
  "wikiwiz_check",
  "wikiwiz_capture",
].sort();

const MANIFEST_YAML = [
  "# Throwaway WOS-92 MCP fixture",
  "schema_version: 0.1.0",
  "workspace:",
  "  id: mcp-fixture",
  "  name: MCP Fixture Workspace",
  "  role: product-workspace",
  "  nodes_dir: wiki",
  "storage:",
  "  canonical_ref: refs/heads/main",
  "  derived_index: .wikiwiz/index.sqlite",
  "  staging_store: .wikiwiz/staging.sqlite",
  "  telemetry_store: .wikiwiz/telemetry.sqlite",
  "ontology:",
  "  packs:",
  "    - wizos-core-v1",
  "model_tiers:",
  "  frontier:",
  '    posture: "Ambiguity resolution, architecture"',
  "  economy:",
  '    posture: "Spec-locked execution, deterministic hygiene"',
  "",
].join("\n");

const FIXTURE_NODE = [
  "---",
  "id: landmine-mcp-fixture",
  "type: landmine",
  "status: active-truth",
  "owners: [john]",
  "scopes:",
  "  - path:src/**",
  "---",
  "",
  "# Landmine: src mutations need a check",
  "",
  "Never edit `src/**` before a `wikiwiz_check`.",
  "",
].join("\n");

interface JsonRpcFrame {
  readonly jsonrpc?: string;
  readonly id?: number | string | null;
  readonly method?: string;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string };
  readonly params?: Record<string, unknown>;
}

interface McpRun {
  readonly status: number;
  readonly frames: readonly JsonRpcFrame[];
  readonly stdout: string;
  readonly stderr: string;
}

function seedVault(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos92-mcp-"));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(dir, "wiki", "landmines"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
  fs.writeFileSync(path.join(dir, ".gitignore"), ".wikiwiz/*.sqlite\n", "utf8");
  fs.writeFileSync(path.join(dir, "wiki", "landmines", "guarded.md"), FIXTURE_NODE, "utf8");
  fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const value = 1;\n", "utf8");
  execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-92",
      "-c",
      "user.email=wos92@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "fixture seed",
    ],
    { encoding: "utf8" },
  );
  return dir;
}

function initializeFrame(): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      clientInfo: { name: "wos92-mcp-test", version: "1.0.0" },
      _meta: { sessionId: "mcp-test-session" },
    },
  });
}

/** Runs the real `wikiwiz mcp` child and parses every stdout line as a JSON-RPC frame. */
function runMcp(vaultDir: string | null, methods: readonly string[]): McpRun {
  const input = [initializeFrame(), JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), ...methods]
    .join("\n")
    .concat("\n");
  const args = ["mcp", ...(vaultDir !== null ? ["--workspace", vaultDir] : [])];
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: vaultDir ?? os.tmpdir(),
    encoding: "utf8",
    input,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1", WIKIWIZ_WORKSPACE: "", WIKIWIZ_SESSION_ID: "" },
  });
  assert.equal(result.error, undefined, `failed to spawn wikiwiz mcp: ${String(result.error)}`);
  const lines = result.stdout.split("\n").filter((line) => line.trim().length > 0);
  const frames: JsonRpcFrame[] = [];
  for (const [index, line] of lines.entries()) {
    let frame: JsonRpcFrame;
    try {
      frame = JSON.parse(line) as JsonRpcFrame;
    } catch (error) {
      throw new Error(
        `stdout line ${index + 1} is not a JSON-RPC frame (banner/log leaked to stdout): ` +
          `${JSON.stringify(line)} (${String(error)})`,
      );
    }
    assert.equal(frame.jsonrpc, "2.0", `stdout line ${index + 1} must be JSON-RPC 2.0`);
    frames.push(frame);
  }
  return {
    status: result.status ?? -1,
    frames,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe("wikiwiz mcp — stdio MCP server entrypoint", () => {
  it("serves a full handshake and the seven canonical tools with pure JSON-RPC stdout", (t) => {
    const vaultDir = seedVault(t);
    const run = runMcp(vaultDir, [
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "prompts/list" }),
    ]);
    assert.equal(run.status, 0, `wikiwiz mcp must exit 0 on EOF: ${run.stderr}`);

    const initialize = run.frames.find((frame) => frame.id === 1);
    assert.ok(initialize?.result !== undefined, "initialize must answer with a result");
    assert.equal(initialize?.error, undefined);

    const toolsList = run.frames.find((frame) => frame.id === 2);
    const tools = toolsList?.result?.["tools"];
    assert.ok(Array.isArray(tools), "tools/list must return a tools array");
    const names = (tools as Array<{ name?: string }>).map((tool) => tool.name ?? "").sort();
    assert.deepEqual(names, CANONICAL_TOOL_NAMES, "the MCP surface must publish the locked seven tools");

    assert.ok(
      run.frames.some((frame) => frame.id === 3),
      "prompts/list must be answered",
    );
    assert.ok(run.stderr.length > 0, "diagnostics belong on stderr");
    assert.doesNotMatch(run.stdout, /\[wikiwiz-mcp\]/, "diagnostics must never reach stdout");
  });

  it("prints help without touching the transport", () => {
    const result = spawnSync(process.execPath, [CLI_PATH, "mcp", "--help"], {
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage: wikiwiz mcp/);
    assert.match(result.stdout, /JSON-RPC 2\.0/);
  });

  it("still completes an initialize handshake outside a WikiWiz vault", () => {
    const run = runMcp(null, [
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    ]);
    assert.equal(run.status, 0, `a vault-less server must still exit 0: ${run.stderr}`);
    assert.ok(run.frames.some((frame) => frame.id === 1 && frame.result !== undefined));
    assert.ok(run.frames.some((frame) => frame.id === 2 && Array.isArray(frame.result?.["tools"])));
  });
});
