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

/** The locked six-tool model-facing registry every harness publishes (`D007`, `D013`, `WOS-203`). */
const CANONICAL_TOOL_NAMES = [
  "wikiwiz_search",
  "node_read",
  "graph_impact",
  "wikiwiz_check",
  "wikiwiz_capture",
  "proposals_submit",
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

interface ManagedSeparateFixture {
  readonly home: string;
  readonly wikiwizHome: string;
  readonly registryPath: string;
  readonly codeRepo: string;
  readonly worktreeDir: string;
  readonly managedVault: string;
}

function seedManagedSeparateFixture(t: TestContext): ManagedSeparateFixture {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos195-mcp-")));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  const home = path.join(root, "home");
  const wikiwizHome = path.join(home, ".wikiwiz");
  const registryPath = path.join(wikiwizHome, "registry.json");
  const codeRepo = path.join(root, "orbit");
  const worktreeDir = path.join(root, "orbit-wt-a");
  const managedVault = path.join(wikiwizHome, "vaults", "orbit");

  fs.mkdirSync(path.join(codeRepo, "src"), { recursive: true });
  fs.mkdirSync(path.join(managedVault, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(managedVault, "wiki", "landmines"), { recursive: true });

  // Seed code repository (zero `.wikiwiz/` pointer files inside).
  execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
  fs.writeFileSync(path.join(codeRepo, "src", "app.ts"), "export const value = 1;\n", "utf8");
  execFileSync("git", ["-C", codeRepo, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      codeRepo,
      "-c",
      "user.name=WOS-195",
      "-c",
      "user.email=wos195@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "seed code repo",
    ],
    { encoding: "utf8" },
  );
  execFileSync("git", ["-C", codeRepo, "worktree", "add", "-q", "-b", "feat/wt-a", worktreeDir, "main"], {
    encoding: "utf8",
  });

  // Seed managed-separate vault repository.
  execFileSync("git", ["init", "-q", "-b", "main", managedVault], { encoding: "utf8" });
  fs.writeFileSync(path.join(managedVault, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
  fs.writeFileSync(
    path.join(managedVault, ".gitignore"),
    [".wikiwiz/*.sqlite", ".wikiwiz/*.sqlite-shm", ".wikiwiz/*.sqlite-wal", ""].join("\n"),
    "utf8",
  );
  fs.writeFileSync(path.join(managedVault, "wiki", "landmines", "guarded.md"), FIXTURE_NODE, "utf8");
  execFileSync("git", ["-C", managedVault, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      managedVault,
      "-c",
      "user.name=WOS-195",
      "-c",
      "user.email=wos195@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "seed managed vault",
    ],
    { encoding: "utf8" },
  );

  const commonDir = fs.realpathSync(
    execFileSync("git", ["-C", codeRepo, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
    }).trim(),
  );
  fs.writeFileSync(
    path.join(wikiwizHome, "storage-bindings.json"),
    JSON.stringify(
      {
        version: 1,
        bindings: [
          {
            canonicalProjectKey: commonDir,
            projectRoot: codeRepo,
            workspaceId: "mcp-fixture",
            workspaceName: "MCP Fixture Workspace",
            isGitRepo: true,
            mode: "managed-separate",
            managedVaultPath: managedVault,
            updatedAt: "2026-12-23T00:00:00.000Z",
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );
  fs.writeFileSync(
    registryPath,
    JSON.stringify(
      {
        version: 1,
        workspaces: [
          {
            workspaceId: "mcp-fixture",
            name: "MCP Fixture Workspace",
            workspacePath: managedVault,
            boundaryMode: "walled-garden",
            updatedAt: "2026-12-23T00:00:00.000Z",
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );

  return { home, wikiwizHome, registryPath, codeRepo, worktreeDir, managedVault };
}

function runGlobalMcp(fixture: ManagedSeparateFixture, methods: readonly string[]): McpRun {
  const input = [
    initializeFrame(),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    ...methods,
  ]
    .join("\n")
    .concat("\n");
  const result = spawnSync(
    process.execPath,
    [CLI_PATH, "mcp", "--workspace-registry", fixture.registryPath],
    {
      cwd: fixture.home,
      encoding: "utf8",
      input,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        NO_COLOR: "1",
        HOME: fixture.home,
        WIKIWIZ_HOME: fixture.wikiwizHome,
        WIKIWIZ_WORKSPACE: "",
        WIKIWIZ_SESSION_ID: "",
      },
    },
  );
  assert.equal(result.error, undefined, `failed to spawn global wikiwiz mcp: ${String(result.error)}`);
  const lines = result.stdout.split("\n").filter((line) => line.trim().length > 0);
  const frames = lines.map((line) => JSON.parse(line) as JsonRpcFrame);
  return { status: result.status ?? -1, frames, stdout: result.stdout, stderr: result.stderr };
}

function runClaudePreToolUse(
  fixture: ManagedSeparateFixture,
  cwd: string,
  payload: Readonly<Record<string, unknown>>,
): { readonly status: number; readonly decision: string | null; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(
    process.execPath,
    [CLI_PATH, "hook", "pre-tool-use", "--harness", "claude-code"],
    {
      cwd,
      encoding: "utf8",
      input: JSON.stringify(payload),
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        NO_COLOR: "1",
        HOME: fixture.home,
        WIKIWIZ_HOME: fixture.wikiwizHome,
        WIKIWIZ_WORKSPACE: "",
        WIKIWIZ_SESSION_ID: "",
      },
    },
  );
  assert.equal(result.error, undefined, `failed to spawn wikiwiz hook pre-tool-use: ${String(result.error)}`);
  let decision: string | null = null;
  if (result.stdout.trim().length > 0) {
    const parsed = JSON.parse(result.stdout) as {
      readonly hookSpecificOutput?: { readonly permissionDecision?: string };
    };
    decision = parsed.hookSpecificOutput?.permissionDecision ?? null;
  }
  return { status: result.status ?? -1, decision, stdout: result.stdout, stderr: result.stderr };
}

describe("WOS-195: managed-separate MCP -> hook coverage canonicalization", () => {
  it("unlocks pre-tool-use when wikiwiz_check passes the managed-separate projectRoot", (t) => {
    const fixture = seedManagedSeparateFixture(t);

    // 1. Before any wikiwiz_check, editing src/app.ts in codeRepo is blocked.
    const blocked = runClaudePreToolUse(fixture, fixture.codeRepo, {
      hook_event_name: "PreToolUse",
      session_id: "claude-managed-primary",
      cwd: fixture.codeRepo,
      tool_name: "Edit",
      tool_input: { file_path: path.join(fixture.codeRepo, "src", "app.ts") },
    });
    assert.equal(blocked.decision, "deny", `expected deny before check: ${blocked.stdout} ${blocked.stderr}`);

    // 2. Global MCP wikiwiz_check called with codeRepo (NOT managedVault) records coverage in managedVault.
    const mcp = runGlobalMcp(fixture, [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "wikiwiz_check",
          arguments: {
            workspace_path: fixture.codeRepo,
            paths: ["src/app.ts"],
            plan_summary: "Update app value",
          },
        },
      }),
    ]);
    assert.equal(mcp.status, 0, mcp.stderr);
    const checkFrame = mcp.frames.find((frame) => frame.id === 2);
    assert.equal(checkFrame?.result?.["isError"], undefined, JSON.stringify(checkFrame));
    assert.equal(
      fs.existsSync(path.join(fixture.codeRepo, ".wikiwiz")),
      false,
      "managed-separate code repo must remain pointer-free",
    );

    // 3. Subsequent pre-tool-use on codeRepo sees the unlock from managedVault telemetry.sqlite.
    const allowed = runClaudePreToolUse(fixture, fixture.codeRepo, {
      hook_event_name: "PreToolUse",
      session_id: "claude-managed-primary",
      cwd: fixture.codeRepo,
      tool_name: "Edit",
      tool_input: { file_path: path.join(fixture.codeRepo, "src", "app.ts") },
    });
    assert.notEqual(allowed.decision, "deny", `expected allow after check: ${allowed.stdout} ${allowed.stderr}`);
  });

  it("unlocks pre-tool-use from a linked worktreeRoot and preserves WOS-174 commit-gate isolation", (t) => {
    const fixture = seedManagedSeparateFixture(t);

    // 1. Global MCP wikiwiz_check called with the linked worktreeDir unlocks edits in that worktree.
    const mcp = runGlobalMcp(fixture, [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "wikiwiz_check",
          arguments: {
            workspace_path: fixture.worktreeDir,
            paths: ["src/app.ts"],
            plan_summary: "Update app value inside linked worktree",
          },
        },
      }),
    ]);
    assert.equal(mcp.status, 0, mcp.stderr);
    const checkFrame = mcp.frames.find((frame) => frame.id === 2);
    assert.equal(checkFrame?.result?.["isError"], undefined, JSON.stringify(checkFrame));

    // 2. Editing src/app.ts inside worktreeDir is allowed and records a worktree-scoped pending edit.
    const wtEdit = runClaudePreToolUse(fixture, fixture.worktreeDir, {
      hook_event_name: "PreToolUse",
      session_id: "claude-managed-wt",
      cwd: fixture.worktreeDir,
      tool_name: "Edit",
      tool_input: { file_path: path.join(fixture.worktreeDir, "src", "app.ts") },
    });
    assert.notEqual(wtEdit.decision, "deny", `expected worktree edit allow: ${wtEdit.stdout} ${wtEdit.stderr}`);

    // 3. Committing inside worktreeDir is blocked until a post-edit wikiwiz_check clears it.
    const wtCommit = runClaudePreToolUse(fixture, fixture.worktreeDir, {
      hook_event_name: "PreToolUse",
      session_id: "claude-managed-wt",
      cwd: fixture.worktreeDir,
      tool_name: "Bash",
      tool_input: { command: 'git commit -m "wt-a change"' },
    });
    assert.equal(wtCommit.decision, "deny", `expected worktree commit blocked: ${wtCommit.stdout} ${wtCommit.stderr}`);

    // 4. Committing inside primary codeRepo is NOT blocked by worktreeDir's pending edit (WOS-174).
    const primaryCommit = runClaudePreToolUse(fixture, fixture.codeRepo, {
      hook_event_name: "PreToolUse",
      session_id: "claude-managed-wt",
      cwd: fixture.codeRepo,
      tool_name: "Bash",
      tool_input: { command: 'git commit -m "primary change"' },
    });
    assert.notEqual(
      primaryCommit.decision,
      "deny",
      `primary commit must not be blocked by worktreeDir pending edit: ${primaryCommit.stdout} ${primaryCommit.stderr}`,
    );

    assert.equal(fs.existsSync(path.join(fixture.codeRepo, ".wikiwiz")), false);
    assert.equal(fs.existsSync(path.join(fixture.worktreeDir, ".wikiwiz")), false);
  });
});
