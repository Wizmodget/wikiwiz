/**
 * Multi-process `wikiwiz hook pre-tool-use` + `wikiwiz mcp` seam test (`WOS-92`, `D012`, `D013`).
 *
 * Unlike an in-memory unit test, every step here spawns a **real `node` child process** running the
 * built CLI, because the property under test is precisely the thing an in-process fake cannot prove:
 * a `wikiwiz_check` executed in one process (the MCP server) unlocks a guarded mutation evaluated in
 * a *different* process (the hook subprocess) through `.wikiwiz/telemetry.sqlite`.
 *
 * The suite walks the exact acceptance chain:
 *
 * 1. Process #1: a guarded `Edit` is denied once, naming the `wikiwiz_check` call to run.
 * 2. Process #2: `wikiwiz mcp` serves `tools/call wikiwiz_check`, writing the coverage row (the test
 *    also reads the row back directly so the SQLite persistence is asserted, not inferred).
 * 3. Process #3: the same `Edit` is allowed (silent, exit `0`) despite the hook and MCP processes
 *    carrying *different* session identities — the workspace-level `session:active` mirror is what
 *    bridges them.
 * 4. Process #4: `git commit` is denied until a post-edit `wikiwiz_check`, then allowed.
 * 5. Fail-open: a non-WikiWiz directory, malformed stdin, and empty stdin all exit `0`.
 * 6. Harness output contracts: Cursor JSON, `--exit-code-on-deny`, and the Two-Horizon tracker gate.
 * 7. Latency: a cold allow stays inside the `< 100 ms` budget on this fixture vault.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  WIKIWIZ_MCP_ACTIVE_SESSION_KEY,
  WIKIWIZ_SESSION_ID_ENV_VAR,
  WIKIWIZ_WORKSPACE_ENV_VAR,
} from "@wikiwiz/mcp";
import { createWorkspaceSessionCoverageStore } from "@wikiwiz/runtime";

import { HOOK_ACTIVE_SESSION_KEY } from "./hook-coverage.js";
import {
  WIKIWIZ_SESSION_ID_ENV_VAR as HOOK_SESSION_ID_ENV_VAR,
  WIKIWIZ_WORKSPACE_ENV_VAR as HOOK_WORKSPACE_ENV_VAR,
} from "./commands/hook.js";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

/** The locked allow budget from the `WOS-92` acceptance criteria. */
const COLD_ALLOW_BUDGET_MS = 100;

/** Session the simulated coding harness ("Claude Code") reports in its hook payload. */
const HARNESS_SESSION_ID = "claude-chat-1";

/** Session the simulated MCP client declares — deliberately different, to prove the SQLite seam. */
const MCP_SESSION_ID = "mcp-client-1";

const MANIFEST_YAML = [
  "# Throwaway WOS-92 hook fixture",
  "schema_version: 0.1.0",
  "workspace:",
  "  id: hook-fixture",
  "  name: Hook Fixture Workspace",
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

function nodeMarkdown(options: {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly body: string;
  readonly scopes: readonly string[];
}): string {
  return [
    "---",
    `id: ${options.id}`,
    `type: ${options.type}`,
    "status: active-truth",
    "owners: [john]",
    "scopes:",
    ...options.scopes.map((scope) => `  - ${scope}`),
    "---",
    "",
    `# ${options.title}`,
    "",
    options.body,
    "",
  ].join("\n");
}

/** A guardrail that binds every mutation under `src/**`. */
const GUARDED_LANDMINE = nodeMarkdown({
  id: "landmine-hook-fixture-guardrail",
  type: "landmine",
  title: "Landmine: src mutations need a check",
  body: "Never edit `src/**` before inspecting this landmine with `wikiwiz_check`.",
  scopes: ["path:src/**"],
});

/** The canonical federated execution seam node (`D009` Two-Horizon routing). */
const TWO_HORIZON_SEAM = nodeMarkdown({
  id: "arch-federated-context-and-execution-seam",
  type: "architecture",
  title: "Federated context and execution seam",
  body: "Tracker issues and wiki nodes are two horizons; never mix them.",
  scopes: ["domain:context-management"],
});

/** The canonical Two-Horizon decision node (`D009`). */
const TWO_HORIZON_DECISION = nodeMarkdown({
  id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
  type: "decision",
  title: "Two-horizon routing",
  body: "Committed future work goes to the wiki; active work goes to the tracker.",
  scopes: ["domain:context-management"],
});

interface CliRunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

interface RunCliOptions {
  readonly cwd?: string;
  readonly input?: string;
  readonly env?: NodeJS.ProcessEnv;
}

function runCli(args: readonly string[], options: RunCliOptions = {}): CliRunResult {
  const startedAt = performance.now();
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: options.cwd ?? process.cwd(),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...(options.input !== undefined ? { input: options.input } : {}),
    env: { ...process.env, NO_COLOR: "1", ...options.env },
  });
  const durationMs = performance.now() - startedAt;
  assert.equal(result.error, undefined, `failed to spawn CLI: ${String(result.error)}`);
  return {
    status: result.status ?? -1,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs,
  };
}

function runHook(
  payload: string,
  options: { readonly cwd?: string; readonly args?: readonly string[] } = {},
): CliRunResult {
  return runCli(["hook", "pre-tool-use", ...(options.args ?? [])], {
    cwd: options.cwd,
    input: payload,
  });
}

function claudePayload(
  cwd: string,
  toolName: string,
  toolInput: Readonly<Record<string, unknown>>,
  sessionId: string = HARNESS_SESSION_ID,
): string {
  return JSON.stringify({
    hook_event_name: "PreToolUse",
    session_id: sessionId,
    cwd,
    tool_name: toolName,
    tool_input: toolInput,
  });
}

function editPayload(cwd: string, filePath: string): string {
  return claudePayload(cwd, "Edit", { file_path: filePath });
}

function parseJsonLine<T>(text: string, context: string): T {
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new Error(`${context}: expected one JSON document, got ${JSON.stringify(text)} (${String(error)})`);
  }
}

function makeTempRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos92-hook-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function writeRepoFile(dir: string, relativePath: string, contents: string): void {
  const absolutePath = path.join(dir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, "utf8");
}

/** Creates a throwaway Git-backed vault with the given `wiki/` nodes and a clean initial commit. */
function seedVault(
  t: TestContext,
  options: { readonly nodes?: Readonly<Record<string, string>>; readonly files?: Readonly<Record<string, string>> } = {},
): string {
  const dir = makeTempRoot(t);
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  writeRepoFile(dir, ".wikiwiz/config.yaml", MANIFEST_YAML);
  writeRepoFile(
    dir,
    ".gitignore",
    ".wikiwiz/*.sqlite\n.wikiwiz/*.sqlite-shm\n.wikiwiz/*.sqlite-wal\n",
  );
  for (const [relativePath, contents] of Object.entries(options.nodes ?? {})) {
    writeRepoFile(dir, relativePath, contents);
  }
  for (const [relativePath, contents] of Object.entries(options.files ?? {})) {
    writeRepoFile(dir, relativePath, contents);
  }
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

interface JsonRpcFrame {
  readonly jsonrpc?: string;
  readonly id?: number | string | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string };
}

/** Runs one `tools/call wikiwiz_check` through a real spawned `wikiwiz mcp` server. */
function runMcpCheck(
  vaultDir: string,
  args: Readonly<Record<string, unknown>>,
): { readonly run: CliRunResult; readonly result: Record<string, unknown> } {
  const input = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        clientInfo: { name: "wos92-hook-test", version: "1.0.0" },
        _meta: { sessionId: MCP_SESSION_ID },
      },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "wikiwiz_check",
        arguments: args,
        _meta: { sessionId: MCP_SESSION_ID },
      },
    }),
  ]
    .join("\n")
    .concat("\n");

  const run = runCli(["mcp", "--workspace", vaultDir], { cwd: vaultDir, input });
  assert.equal(run.status, 0, `wikiwiz mcp must exit 0: ${run.stderr}`);
  const frames = run.stdout
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line, index) => parseJsonLine<JsonRpcFrame>(line, `wikiwiz mcp stdout line ${index + 1}`));
  for (const frame of frames) {
    assert.equal(frame.jsonrpc, "2.0", "every stdout frame must be JSON-RPC 2.0");
  }
  const response = frames.find((frame) => frame.id === 2);
  assert.ok(response !== undefined, `expected a tools/call response, saw ${run.stdout}`);
  assert.equal(response?.error, undefined, `tools/call returned an error: ${JSON.stringify(response?.error)}`);
  const result = response?.result;
  assert.ok(result !== undefined, "tools/call must return a result");
  return { run, result: result as Record<string, unknown> };
}

interface CoverageRow {
  readonly coveredPaths: readonly string[];
  readonly pendingEditPaths: readonly string[];
  readonly horizonRuleRead: boolean;
}

function readCoverage(vaultDir: string, sessionKey: string): CoverageRow | null {
  const store = createWorkspaceSessionCoverageStore(vaultDir);
  try {
    const record = store.readCoverage(sessionKey);
    if (record === null) {
      return null;
    }
    return {
      coveredPaths: record.coveredPaths,
      pendingEditPaths: record.pendingEditPaths ?? [],
      horizonRuleRead: record.horizonRuleRead,
    };
  } finally {
    store.close();
  }
}

/* -------------------------------------------------------------------------------------------- */
/* The locked MCP <-> hook coverage seam                                                         */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz hook pre-tool-use + wikiwiz mcp — SQLite coverage seam", () => {
  it("denies once, unlocks through an MCP wikiwiz_check in another process, then gates commits", (t) => {
    const vaultDir = seedVault(t, {
      nodes: {
        "wiki/landmines/guarded.md": GUARDED_LANDMINE,
        "wiki/decisions/unrelated.md": nodeMarkdown({
          id: "unrelated-decision",
          type: "decision",
          title: "Unrelated decision",
          body: "Governs nothing this test touches.",
          scopes: ["domain:unrelated"],
        }),
      },
      files: { "src/app.ts": "export const value = 1;\n", "docs/readme.md": "docs\n" },
    });
    const planSummary = "Refactor src/app.ts to use the shared helper.";

    // 1. Guarded Edit is denied once, naming the exact wikiwiz_check call.
    const first = runHook(editPayload(vaultDir, "src/app.ts"));
    assert.equal(first.status, 0, `deny must exit 0 (JSON-deny convention): ${first.stderr}`);
    const denial = parseJsonLine<{
      hookSpecificOutput: {
        hookEventName: string;
        permissionDecision: string;
        permissionDecisionReason: string;
      };
    }>(first.stdout, "process #1 deny payload");
    assert.equal(denial.hookSpecificOutput.hookEventName, "PreToolUse");
    assert.equal(denial.hookSpecificOutput.permissionDecision, "deny");
    assert.match(denial.hookSpecificOutput.permissionDecisionReason, /wikiwiz_check/);
    assert.match(denial.hookSpecificOutput.permissionDecisionReason, /src\/app\.ts/);
    assert.match(
      denial.hookSpecificOutput.permissionDecisionReason,
      /landmine-hook-fixture-guardrail/,
    );
    assert.match(first.stderr, /wikiwiz_check/, "the stderr reason must name the unlocking call");
    assert.equal(readCoverage(vaultDir, HOOK_ACTIVE_SESSION_KEY)?.coveredPaths.length ?? 0, 0);

    // 2. A separate `wikiwiz mcp` process records coverage in `.wikiwiz/telemetry.sqlite`.
    const check = runMcpCheck(vaultDir, {
      paths: ["src/**"],
      plan_summary: planSummary,
    });
    const checkText = JSON.stringify(check.result);
    assert.match(checkText, /landmine-hook-fixture-guardrail/);
    const mcpCoverage = readCoverage(vaultDir, `session:${MCP_SESSION_ID}`);
    assert.ok(mcpCoverage !== null, "expected the MCP session coverage row");
    assert.ok(
      mcpCoverage?.coveredPaths.includes("src/**"),
      `expected src/** in coveredPaths, got ${JSON.stringify(mcpCoverage?.coveredPaths)}`,
    );
    const activeCoverage = readCoverage(vaultDir, HOOK_ACTIVE_SESSION_KEY);
    assert.ok(activeCoverage !== null, "expected the workspace-level active coverage row");
    assert.ok(
      activeCoverage?.coveredPaths.includes("src/**"),
      "the MCP server must mirror coverage onto session:active for hook subprocesses",
    );

    // 3. The retried Edit (different session identity) is allowed, silently.
    const second = runHook(editPayload(vaultDir, "src/app.ts"));
    assert.equal(second.status, 0, `allowed edit must exit 0: ${second.stderr}`);
    assert.equal(second.stdout, "", "allow must emit nothing (never auto-approve)");

    // The allow recorded a pending post-edit verification for the governed edit.
    const pendingAfterEdit = readCoverage(vaultDir, HOOK_ACTIVE_SESSION_KEY);
    assert.ok(
      pendingAfterEdit?.pendingEditPaths.includes("src/app.ts"),
      `expected a pending governed edit, got ${JSON.stringify(pendingAfterEdit?.pendingEditPaths)}`,
    );

    // 4. `git commit` is denied until a post-edit check clears the pending edit...
    const commitDenied = runHook(claudePayload(vaultDir, "Bash", { command: "git commit -m 'wos-92'" }));
    assert.equal(commitDenied.status, 0, `pre-commit deny must exit 0: ${commitDenied.stderr}`);
    const commitDenial = parseJsonLine<{
      hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
    }>(commitDenied.stdout, "process #4 pre-commit deny payload");
    assert.equal(commitDenial.hookSpecificOutput.permissionDecision, "deny");
    assert.match(commitDenial.hookSpecificOutput.permissionDecisionReason, /changes_summary/);

    runMcpCheck(vaultDir, {
      paths: ["src/app.ts"],
      plan_summary: planSummary,
      changes_summary: "Refactored src/app.ts onto the shared helper.",
    });

    // ...then allowed.
    const commitAllowed = runHook(claudePayload(vaultDir, "Bash", { command: "git commit -m 'wos-92'" }));
    assert.equal(commitAllowed.status, 0, `post-check commit must be allowed: ${commitAllowed.stderr}`);
    assert.equal(commitAllowed.stdout, "");
  });

  it("allows unguarded paths without any check", (t) => {
    const vaultDir = seedVault(t, {
      nodes: { "wiki/landmines/guarded.md": GUARDED_LANDMINE },
      files: { "docs/readme.md": "docs\n" },
    });
    const allowed = runHook(editPayload(vaultDir, "docs/readme.md"));
    assert.equal(allowed.status, 0);
    assert.equal(allowed.stdout, "");
    assert.equal(allowed.stderr, "");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Fail-open safety (`D008`)                                                                     */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz hook pre-tool-use — fail-open safety", () => {
  it("allows (exit 0) when the directory is not an initialized WikiWiz workspace", (t) => {
    const dir = makeTempRoot(t);
    writeRepoFile(dir, "src/app.ts", "export const value = 1;\n");
    const result = runHook(editPayload(dir, "src/app.ts"));
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /not an initialized WikiWiz workspace/);
  });

  it("allows (exit 0) for malformed JSON on stdin", (t) => {
    const vaultDir = seedVault(t, { nodes: { "wiki/landmines/guarded.md": GUARDED_LANDMINE } });
    const result = runHook('{"hook_event_name": "PreToolUse", ');
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /malformed or empty stdin payload/);
    assert.equal(readCoverage(vaultDir, HOOK_ACTIVE_SESSION_KEY), null, "must not touch the sidecar");
  });

  it("allows (exit 0) for empty stdin", () => {
    const result = runHook("");
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /malformed or empty stdin payload/);
  });

  it("allows (exit 0) for a recognized but ungoverned tool call", (t) => {
    const vaultDir = seedVault(t, { nodes: { "wiki/landmines/guarded.md": GUARDED_LANDMINE } });
    const result = runHook(claudePayload(vaultDir, "Read", { file_path: "src/app.ts" }));
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Harness output contracts                                                                      */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz hook pre-tool-use — harness output contracts", () => {
  it("emits the Cursor deny shape under --harness cursor", (t) => {
    const vaultDir = seedVault(t, { nodes: { "wiki/landmines/guarded.md": GUARDED_LANDMINE } });
    const result = runHook(editPayload(vaultDir, "src/app.ts"), {
      args: ["--harness", "cursor"],
    });
    assert.equal(result.status, 0);
    const payload = parseJsonLine<{
      permission: string;
      user_message: string;
      agent_message: string;
    }>(result.stdout, "cursor deny payload");
    assert.equal(payload.permission, "deny");
    assert.match(payload.agent_message, /wikiwiz_check/);
    assert.ok(payload.user_message.length > 0);
  });

  it("handles native Antigravity 2.0 PreToolUse protojson envelopes end-to-end without a wrapper script", (t) => {
    const vaultDir = seedVault(t, {
      nodes: { "wiki/landmines/guarded.md": GUARDED_LANDMINE },
      files: { "src/app.ts": "export const value = 1;\n" },
    });
    const agyPayload = JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "agy-conv-live-1",
      workspacePaths: [vaultDir],
      cwd: vaultDir,
      stepIdx: 2,
      toolCall: {
        id: "toolu_agy_1",
        name: "write_file",
        args: { Path: "src/app.ts" },
      },
    });

    // 1. First guarded write_file is denied with exit 0 + PreToolHookResult protojson on stdout.
    const denied = runHook(agyPayload);
    assert.equal(denied.status, 0, `Antigravity PreToolUse must exit 0 on deny: ${denied.stderr}`);
    const denyOut = parseJsonLine<{ decision: string; reason: string }>(
      denied.stdout,
      "antigravity deny protojson",
    );
    assert.equal(denyOut.decision, "deny");
    assert.match(denyOut.reason, /wikiwiz_check/);

    // 2. Unguarded read/edit emits `{"decision":"allow"}` on stdout (Antigravity requires
    // `decision`; `"allow"` delegates to default policy, unlike `"auto_approve"`).
    const unguarded = runHook(
      JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "agy-conv-live-1",
        workspacePaths: [vaultDir],
        cwd: vaultDir,
        toolCall: {
          id: "toolu_agy_2",
          name: "view_file",
          args: { Path: "src/app.ts" },
        },
      }),
    );
    assert.equal(unguarded.status, 0);
    assert.deepEqual(
      parseJsonLine<Record<string, unknown>>(unguarded.stdout, "antigravity allow protojson"),
      { decision: "allow" },
    );

    // 3. `call_mcp_tool` invoking WikiWiz's own MCP tools passes through with `{"decision":"allow"}`.
    const mcpSearch = runHook(
      JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "agy-conv-live-1",
        workspacePaths: [vaultDir],
        cwd: vaultDir,
        toolCall: {
          id: "toolu_agy_3",
          name: "call_mcp_tool",
          args: {
            ServerName: "wikiwiz_wikiwiz",
            ToolName: "wikiwiz_search",
            Arguments: { query: "guardrails" },
          },
        },
      }),
      { args: ["--harness", "antigravity"] },
    );
    assert.equal(mcpSearch.status, 0);
    assert.deepEqual(
      parseJsonLine<Record<string, unknown>>(mcpSearch.stdout, "antigravity mcp allow protojson"),
      { decision: "allow" },
    );

    // 4. Fail-open in a non-vault directory and on malformed stdin still emits `{"decision":"allow"}`.
    const nonVaultDir = makeTempRoot(t);
    const nonVault = runHook(
      JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "agy-conv-live-1",
        workspacePaths: [nonVaultDir],
        cwd: nonVaultDir,
        toolCall: {
          id: "toolu_agy_4",
          name: "run_command",
          args: { CommandLine: "git status" },
        },
      }),
      { args: ["--harness", "antigravity"] },
    );
    assert.equal(nonVault.status, 0);
    assert.deepEqual(
      parseJsonLine<Record<string, unknown>>(nonVault.stdout, "antigravity non-vault allow"),
      { decision: "allow" },
    );

    const malformed = runHook("{bad json", { args: ["--harness", "antigravity"] });
    assert.equal(malformed.status, 0);
    assert.deepEqual(
      parseJsonLine<Record<string, unknown>>(malformed.stdout, "antigravity malformed allow"),
      { decision: "allow" },
    );
  });

  it("uses the exit-code convention under --exit-code-on-deny", (t) => {
    const vaultDir = seedVault(t, { nodes: { "wiki/landmines/guarded.md": GUARDED_LANDMINE } });
    const result = runHook(editPayload(vaultDir, "src/app.ts"), {
      args: ["--exit-code-on-deny"],
    });
    assert.equal(result.status, 2, "a deny must exit 2 under the exit-code convention");
    assert.equal(result.stdout, "", "the exit code carries the block; no JSON is emitted");
    assert.match(result.stderr, /wikiwiz_check/);
  });

  it("rejects an unknown --harness as a usage error", () => {
    const result = runCli(["hook", "pre-tool-use", "--harness", "not-a-harness"], { input: "" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /invalid --harness/);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Two-Horizon tracker gate (`D009`)                                                             */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz hook pre-tool-use — Two-Horizon tracker gate", () => {
  it("denies the first tracker issue creation once, then allows it for the session", (t) => {
    const vaultDir = seedVault(t, {
      nodes: {
        "wiki/architecture/federated-context-and-execution-seam.md": TWO_HORIZON_SEAM,
        "wiki/decisions/D009-two-horizon.md": TWO_HORIZON_DECISION,
      },
    });
    const createIssue = (): string =>
      claudePayload(vaultDir, "mcp__linear__save_issue", {
        team: "WizOS",
        title: "[Triage] Something out of scope",
      });

    const first = runHook(createIssue());
    assert.equal(first.status, 0);
    assert.equal(
      parseJsonLine<{ hookSpecificOutput: { permissionDecision: string } }>(
        first.stdout,
        "tracker deny payload",
      ).hookSpecificOutput.permissionDecision,
      "deny",
      `expected the Two-Horizon gate to deny, stderr: ${first.stderr}`,
    );

    const second = runHook(createIssue());
    assert.equal(second.status, 0);
    assert.equal(second.stdout, "", "the gate prompts at most once per session");
  });

  it("WOS-107: triggers Two-Horizon gate for Antigravity linear_linear MCP server alias", (t) => {
    const vaultDir = seedVault(t, {
      nodes: {
        "wiki/architecture/federated-seam.md": TWO_HORIZON_SEAM,
        "wiki/decisions/D009-two-horizon.md": TWO_HORIZON_DECISION,
      },
    });
    const agyCreateIssue = JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "agy-linear-alias-conv",
      workspacePaths: [vaultDir],
      cwd: vaultDir,
      toolCall: {
        id: "tc-linear-1",
        name: "call_mcp_tool",
        args: {
          ServerName: "linear_linear",
          ToolName: "save_issue",
          Arguments: { team: "WizOS", title: "[Triage] Out-of-scope defect" },
        },
      },
    });

    const first = runHook(agyCreateIssue, { args: ["--harness", "antigravity"] });
    assert.equal(first.status, 0);
    const decision = parseJsonLine<{ decision: string; reason: string }>(
      first.stdout,
      "antigravity linear_linear deny",
    );
    assert.equal(decision.decision, "deny");
    assert.match(decision.reason, /Two-Horizon/u);
    assert.ok(decision.reason.includes(`workspace_path: "${fs.realpathSync(vaultDir)}"`));

    const second = runHook(agyCreateIssue, { args: ["--harness", "antigravity"] });
    assert.equal(second.status, 0);
    assert.deepEqual(
      parseJsonLine(second.stdout, "antigravity linear_linear second allow"),
      { decision: "allow" },
    );
  });

  it("WOS-188: triggers Two-Horizon gate for direct CreateIssue (mcp__ and mcp_) and wrapped call_mcp_tool CreateIssue", (t) => {
    // 1. Direct `mcp__linear__CreateIssue` (Claude Code / canonical MCP naming)
    const vaultDouble = seedVault(t, {
      nodes: {
        "wiki/architecture/federated-seam.md": TWO_HORIZON_SEAM,
        "wiki/decisions/D009-two-horizon.md": TWO_HORIZON_DECISION,
      },
    });
    const directDouble = claudePayload(
      vaultDouble,
      "mcp__linear__CreateIssue",
      { team: "WizOS", title: "[Triage] Direct double underscore" },
      "wos188-direct-double",
    );
    const firstDouble = runHook(directDouble);
    assert.equal(firstDouble.status, 0);
    assert.equal(
      parseJsonLine<{ hookSpecificOutput: { permissionDecision: string } }>(
        firstDouble.stdout,
        "mcp__linear__CreateIssue deny",
      ).hookSpecificOutput.permissionDecision,
      "deny",
    );
    const secondDouble = runHook(directDouble);
    assert.equal(secondDouble.status, 0);
    assert.equal(secondDouble.stdout, "");

    // 2. Direct `mcp_linear_linear_CreateIssue` (single-underscore naming)
    const vaultSingle = seedVault(t, {
      nodes: {
        "wiki/architecture/federated-seam.md": TWO_HORIZON_SEAM,
        "wiki/decisions/D009-two-horizon.md": TWO_HORIZON_DECISION,
      },
    });
    const directSingle = claudePayload(
      vaultSingle,
      "mcp_linear_linear_CreateIssue",
      { team: "WizOS", title: "[Triage] Direct single underscore" },
      "wos188-direct-single",
    );
    const firstSingle = runHook(directSingle);
    assert.equal(firstSingle.status, 0);
    assert.equal(
      parseJsonLine<{ hookSpecificOutput: { permissionDecision: string } }>(
        firstSingle.stdout,
        "mcp_linear_linear_CreateIssue deny",
      ).hookSpecificOutput.permissionDecision,
      "deny",
    );
    const secondSingle = runHook(directSingle);
    assert.equal(secondSingle.status, 0);
    assert.equal(secondSingle.stdout, "");

    // 3. Antigravity `call_mcp_tool` wrapped `linear_linear` / `CreateIssue`
    const vaultWrapped = seedVault(t, {
      nodes: {
        "wiki/architecture/federated-seam.md": TWO_HORIZON_SEAM,
        "wiki/decisions/D009-two-horizon.md": TWO_HORIZON_DECISION,
      },
    });
    const agyCreateIssue = JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "wos188-agy-createissue",
      workspacePaths: [vaultWrapped],
      cwd: vaultWrapped,
      toolCall: {
        id: "tc-linear-create-1",
        name: "call_mcp_tool",
        args: {
          ServerName: "linear_linear",
          ToolName: "CreateIssue",
          Arguments: { team: "WizOS", title: "[Triage] Wrapped CreateIssue" },
        },
      },
    });
    const firstWrapped = runHook(agyCreateIssue, { args: ["--harness", "antigravity"] });
    assert.equal(firstWrapped.status, 0);
    const wrappedDecision = parseJsonLine<{ decision: string; reason: string }>(
      firstWrapped.stdout,
      "antigravity CreateIssue deny",
    );
    assert.equal(wrappedDecision.decision, "deny");
    assert.match(wrappedDecision.reason, /Two-Horizon/u);

    const secondWrapped = runHook(agyCreateIssue, { args: ["--harness", "antigravity"] });
    assert.equal(secondWrapped.status, 0);
    assert.deepEqual(
      parseJsonLine(secondWrapped.stdout, "antigravity CreateIssue second allow"),
      { decision: "allow" },
    );

    // 4. Read-only `ListIssues` passes straight through without tripping the gate.
    const vaultRead = seedVault(t, {
      nodes: {
        "wiki/architecture/federated-seam.md": TWO_HORIZON_SEAM,
        "wiki/decisions/D009-two-horizon.md": TWO_HORIZON_DECISION,
      },
    });
    const listIssues = runHook(
      JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "wos188-agy-listissues",
        workspacePaths: [vaultRead],
        cwd: vaultRead,
        toolCall: {
          id: "tc-linear-list-1",
          name: "call_mcp_tool",
          args: {
            ServerName: "linear_linear",
            ToolName: "ListIssues",
            Arguments: { team: "WizOS" },
          },
        },
      }),
      { args: ["--harness", "antigravity"] },
    );
    assert.equal(listIssues.status, 0);
    assert.deepEqual(
      parseJsonLine(listIssues.stdout, "antigravity ListIssues allow"),
      { decision: "allow" },
    );
  });
});

describe("wikiwiz hook — multi-root workspace resolution (WOS-107)", () => {
  it("routes PreToolUse in a multi-root Antigravity window to the edited file's owning vault", (t) => {
    const vaultA = seedVault(t, {
      nodes: {
        "wiki/landmines/vault-a.md": [
          "---",
          "id: landmine-multi-root-a",
          "type: landmine",
          "status: active-truth",
          "owners: [john]",
          "scopes:",
          "  - path:src/**",
          "---",
          "",
          "# Landmine A",
          "",
          "Vault A guardrail.",
          "",
        ].join("\n"),
      },
      files: { "src/a.ts": "export const a = 1;\n" },
    });
    const vaultB = seedVault(t, {
      nodes: {
        "wiki/landmines/vault-b.md": [
          "---",
          "id: landmine-multi-root-b",
          "type: landmine",
          "status: active-truth",
          "owners: [john]",
          "scopes:",
          "  - path:src/**",
          "---",
          "",
          "# Landmine B",
          "",
          "Vault B guardrail.",
          "",
        ].join("\n"),
      },
      files: { "src/b.ts": "export const b = 2;\n" },
    });
    const nonVault = fs.mkdtempSync(path.join(os.tmpdir(), "wos107-nonvault-"));
    t.after(() => fs.rmSync(nonVault, { recursive: true, force: true }));

    // 1. Editing an absolute file in Vault B while `workspacePaths` lists `[vaultA, vaultB]` and
    //    `cwd` is `vaultA` must evaluate Vault B's landmine and hint Vault B's `workspace_path`.
    const editInB = runHook(
      JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "multi-root-conv",
        workspacePaths: [vaultA, vaultB],
        cwd: vaultA,
        toolCall: {
          id: "tc-b",
          name: "edit_file",
          args: { Path: path.join(vaultB, "src", "b.ts") },
        },
      }),
      { args: ["--harness", "antigravity"] },
    );
    assert.equal(editInB.status, 0, editInB.stderr);
    const denyB = parseJsonLine<{ decision: string; reason: string }>(
      editInB.stdout,
      "multi-root edit in vaultB",
    );
    assert.equal(denyB.decision, "deny");
    assert.match(denyB.reason, /landmine-multi-root-b/u);
    assert.equal(denyB.reason.includes("landmine-multi-root-a"), false);
    assert.ok(denyB.reason.includes(`workspace_path: "${fs.realpathSync(vaultB)}"`));

    // 2. Editing a file inside a non-vault sibling folder in `[vaultA, nonVault]` must fail open
    //    (`allow`) rather than applying Vault A's guardrails.
    const editInNonVault = runHook(
      JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "multi-root-conv",
        workspacePaths: [vaultA, nonVault],
        cwd: vaultA,
        toolCall: {
          id: "tc-nonvault",
          name: "write_file",
          args: { Path: path.join(nonVault, "src", "scratch.ts") },
        },
      }),
      { args: ["--harness", "antigravity"] },
    );
    assert.equal(editInNonVault.status, 0, editInNonVault.stderr);
    assert.deepEqual(
      parseJsonLine(editInNonVault.stdout, "multi-root edit in non-vault"),
      { decision: "allow" },
    );
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Latency budget                                                                                */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz hook pre-tool-use — cold-subprocess latency", () => {
  it(`keeps an allow under ${COLD_ALLOW_BUDGET_MS} ms on the fixture vault`, (t) => {
    const vaultDir = seedVault(t, {
      nodes: { "wiki/landmines/guarded.md": GUARDED_LANDMINE },
      files: { "docs/readme.md": "docs\n" },
    });
    const payload = editPayload(vaultDir, "docs/readme.md");
    // One warm-up spawn: the very first `node` spawn after boot pays OS page-cache misses that are
    // not part of the hook's own cost. Every measured run is still a fresh cold *process*.
    runHook(payload);

    const samples: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      const result = runHook(payload);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, "");
      samples.push(result.durationMs);
    }
    samples.sort((left, right) => left - right);
    const median = samples[Math.floor(samples.length / 2)] ?? Number.POSITIVE_INFINITY;
    assert.ok(
      median < COLD_ALLOW_BUDGET_MS,
      `median cold allow was ${median.toFixed(1)} ms (samples: ${samples
        .map((sample) => sample.toFixed(1))
        .join(", ")} ms); budget is < ${COLD_ALLOW_BUDGET_MS} ms`,
    );
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Locked cross-package constants                                                                */
/* -------------------------------------------------------------------------------------------- */

describe("hook coverage seam constants", () => {
  it("matches the MCP package's workspace-level active session key and env contracts", () => {
    assert.equal(HOOK_ACTIVE_SESSION_KEY, WIKIWIZ_MCP_ACTIVE_SESSION_KEY);
    assert.equal(HOOK_SESSION_ID_ENV_VAR, WIKIWIZ_SESSION_ID_ENV_VAR);
    assert.equal(HOOK_WORKSPACE_ENV_VAR, WIKIWIZ_WORKSPACE_ENV_VAR);
  });
});

describe("WOS-109: native PreToolUse wire contracts for grok-build, vscode, windsurf, kiro, and cline", () => {
  it("denies governed edits and allows unguarded edits in each harness's native envelope", (t) => {
    const vaultDir = seedVault(t, {
      nodes: { "wiki/landmines/src.md": GUARDED_LANDMINE },
      files: { "src/app.ts": "export const x = 1;\n", "docs/readme.md": "ok\n" },
    });

    // Windsurf: `agent_action_name` + `tool_info`, exit 2 + stderr on deny, silent exit 0 on allow.
    const wsDeny = runHook(
      JSON.stringify({
        agent_action_name: "pre_write_code",
        trajectory_id: "traj-ws-1",
        tool_info: { file_path: path.join(vaultDir, "src/app.ts") },
      }),
      { args: ["--harness", "windsurf"] },
    );
    assert.equal(wsDeny.status, 2);
    assert.equal(wsDeny.stdout, "");
    assert.match(wsDeny.stderr, /wikiwiz_check/u);
    const wsAllow = runHook(
      JSON.stringify({
        agent_action_name: "pre_write_code",
        trajectory_id: "traj-ws-1",
        tool_info: { file_path: path.join(vaultDir, "docs/readme.md") },
      }),
      { args: ["--harness", "windsurf"] },
    );
    assert.equal(wsAllow.status, 0);
    assert.equal(wsAllow.stdout, "");

    // Cline: `{ tool_call, workspaceRoots, taskId }`, `{"cancel":true,"errorMessage":...}` on deny, `{"cancel":false}` on allow.
    const clineDeny = runHook(
      JSON.stringify({
        clineVersion: "3.36.0",
        taskId: "task-cline-1",
        workspaceRoots: [vaultDir],
        tool_call: { name: "replace_in_file", input: { path: "src/app.ts" } },
      }),
      { args: ["--harness", "cline"] },
    );
    assert.equal(clineDeny.status, 0);
    const clineDenyJson = JSON.parse(clineDeny.stdout) as { cancel: boolean; errorMessage: string };
    assert.equal(clineDenyJson.cancel, true);
    assert.match(clineDenyJson.errorMessage, /wikiwiz_check/u);
    const clineAllow = runHook(
      JSON.stringify({
        clineVersion: "3.36.0",
        taskId: "task-cline-1",
        workspaceRoots: [vaultDir],
        tool_call: { name: "replace_in_file", input: { path: "docs/readme.md" } },
      }),
      { args: ["--harness", "cline"] },
    );
    assert.equal(clineAllow.status, 0);
    assert.deepEqual(JSON.parse(clineAllow.stdout), { cancel: false });

    // Grok Build: top-level `{"decision":"deny","reason":...}` + exit 2 on deny, silent exit 0 on allow.
    const grokDeny = runHook(
      JSON.stringify({
        session_id: "grok-1",
        cwd: vaultDir,
        tool_name: "Edit",
        tool_input: { file_path: path.join(vaultDir, "src/app.ts") },
      }),
      { args: ["--harness", "grok-build"] },
    );
    assert.equal(grokDeny.status, 2);
    const grokDenyJson = JSON.parse(grokDeny.stdout) as { decision: string; reason: string };
    assert.equal(grokDenyJson.decision, "deny");
    assert.match(grokDenyJson.reason, /wikiwiz_check/u);

    // VS Code Copilot: Claude-compatible `permissionDecision: "deny"` + exit 0.
    const vscDeny = runHook(
      JSON.stringify({
        session_id: "vsc-1",
        cwd: vaultDir,
        tool_name: "replace_string_in_file",
        tool_input: { filePath: path.join(vaultDir, "src/app.ts") },
      }),
      { args: ["--harness", "vscode"] },
    );
    assert.equal(vscDeny.status, 0);
    const vscDenyJson = JSON.parse(vscDeny.stdout) as {
      hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
    };
    assert.equal(vscDenyJson.hookSpecificOutput.permissionDecision, "deny");
    assert.match(vscDenyJson.hookSpecificOutput.permissionDecisionReason, /wikiwiz_check/u);

    // AWS Kiro: `fs_write` -> exit 2 + stderr on deny.
    const kiroDeny = runHook(
      JSON.stringify({
        session_id: "kiro-1",
        cwd: vaultDir,
        tool_name: "fs_write",
        tool_input: { path: "src/app.ts" },
      }),
      { args: ["--harness", "kiro"] },
    );
    assert.equal(kiroDeny.status, 2);
    assert.equal(kiroDeny.stdout, "");
    assert.match(kiroDeny.stderr, /wikiwiz_check/u);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Per-worktree commit-gate isolation (`WOS-174`)                                                */
/* -------------------------------------------------------------------------------------------- */

describe("WOS-174: wikiwiz hook pre-tool-use — multi-worktree commit-gate scoping", () => {
  function seedWithTwoWorktrees(t: TestContext): {
    readonly primary: string;
    readonly wtA: string;
    readonly wtB: string;
    readonly isolatedEnv: NodeJS.ProcessEnv;
  } {
    const primary = seedVault(t, {
      nodes: { "wiki/landmines/guarded.md": GUARDED_LANDMINE },
      files: { "src/app.ts": "export const value = 1;\n" },
    });
    const fakeHome = makeTempRoot(t);
    const wikiwizHome = path.join(fakeHome, ".wikiwiz");
    const wtA = path.join(primary, ".worktrees", "wt-a");
    const wtB = path.join(primary, ".worktrees", "wt-b");
    execFileSync("git", ["-C", primary, "worktree", "add", "-q", "-b", "feat/wt-a", wtA, "main"], {
      encoding: "utf8",
    });
    execFileSync("git", ["-C", primary, "worktree", "add", "-q", "-b", "feat/wt-b", wtB, "main"], {
      encoding: "utf8",
    });
    return {
      primary: fs.realpathSync(primary),
      wtA: fs.realpathSync(wtA),
      wtB: fs.realpathSync(wtB),
      isolatedEnv: { HOME: fakeHome, WIKIWIZ_HOME: wikiwizHome },
    };
  }

  function runHookWithEnv(
    payload: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
  ): CliRunResult {
    return runCli(["hook", "pre-tool-use"], { cwd, input: payload, env });
  }

  it("isolates edits in Worktree A from Worktree B, handles git -C / cd, and unlocks across processes", (t) => {
    const { primary, wtA, wtB, isolatedEnv } = seedWithTwoWorktrees(t);

    // Unlock pre-edit guardrail via MCP `wikiwiz_check`.
    runCli(["mcp", "--workspace", primary], {
      cwd: primary,
      env: isolatedEnv,
      input: [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            clientInfo: { name: "wos174-cli-test", version: "1.0.0" },
            _meta: { sessionId: MCP_SESSION_ID },
          },
        }),
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "wikiwiz_check",
            arguments: {
              paths: ["src/**"],
              plan_summary: "Initial check for multi-worktree commit-gate test.",
            },
            _meta: { sessionId: MCP_SESSION_ID },
          },
        }),
      ]
        .join("\n")
        .concat("\n"),
    });

    // Edit an absolute path inside Worktree A while cwd is the primary checkout:
    // pending edit must be tagged to Worktree A, NOT primary!
    const editAFromPrimary = runHookWithEnv(
      editPayload(primary, path.join(wtA, "src", "app.ts")),
      primary,
      isolatedEnv,
    );
    assert.equal(editAFromPrimary.status, 0);
    assert.equal(editAFromPrimary.stdout, "");

    // Commit in Worktree A is denied.
    const commitADenied = runHookWithEnv(
      claudePayload(wtA, "Bash", { command: "git commit -m 'wt-a'" }),
      wtA,
      isolatedEnv,
    );
    assert.equal(commitADenied.status, 0);
    assert.equal(
      parseJsonLine<{ hookSpecificOutput: { permissionDecision: string } }>(
        commitADenied.stdout,
        "wtA commit denied",
      ).hookSpecificOutput.permissionDecision,
      "deny",
    );

    // Commit in sibling Worktree B is allowed.
    const commitBAllowed = runHookWithEnv(
      claudePayload(wtB, "Bash", { command: "git commit -m 'wt-b'" }),
      wtB,
      isolatedEnv,
    );
    assert.equal(commitBAllowed.status, 0);
    assert.equal(commitBAllowed.stdout, "");

    // Commit in primary checkout is allowed (edit was attributed to Worktree A, not primary).
    const commitPrimaryAllowed = runHookWithEnv(
      claudePayload(primary, "Bash", { command: "git commit -m 'primary'" }),
      primary,
      isolatedEnv,
    );
    assert.equal(commitPrimaryAllowed.status, 0);
    assert.equal(commitPrimaryAllowed.stdout, "");

    // `git -C <wtB> commit` and `cd <wtB> && git commit` invoked from Worktree A's cwd are allowed!
    const gitCToB = runHookWithEnv(
      claudePayload(wtA, "Bash", { command: `git -C "${wtB}" commit -m 'wt-b'` }),
      wtA,
      isolatedEnv,
    );
    assert.equal(gitCToB.status, 0);
    assert.equal(gitCToB.stdout, "");

    const cdToB = runHookWithEnv(
      claudePayload(wtA, "Bash", { command: `cd "${wtB}" && git commit -m 'wt-b'` }),
      wtA,
      isolatedEnv,
    );
    assert.equal(cdToB.status, 0);
    assert.equal(cdToB.stdout, "");

    // `git -C <wtA> commit` invoked from Worktree B's cwd is denied (targets Worktree A)!
    const gitCToA = runHookWithEnv(
      claudePayload(wtB, "Bash", { command: `git -C "${wtA}" commit -m 'wt-a'` }),
      wtB,
      isolatedEnv,
    );
    assert.equal(gitCToA.status, 0);
    assert.equal(
      parseJsonLine<{ hookSpecificOutput: { permissionDecision: string } }>(
        gitCToA.stdout,
        "git -C wtA commit denied",
      ).hookSpecificOutput.permissionDecision,
      "deny",
    );

    // Edit `src/app.ts` in Worktree B too so both worktrees hold pending edits on `src/app.ts`.
    const editB = runHookWithEnv(
      editPayload(wtB, "src/app.ts"),
      wtB,
      isolatedEnv,
    );
    assert.equal(editB.status, 0);
    assert.equal(editB.stdout, "");

    // Cross-process `wikiwiz mcp` `wikiwiz_check` targeting Worktree A's absolute path clears
    // Worktree A WITHOUT clearing Worktree B!
    const mcpClearA = runCli(["mcp", "--workspace", primary], {
      cwd: primary,
      env: isolatedEnv,
      input: [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            clientInfo: { name: "wos174-cli-test", version: "1.0.0" },
            _meta: { sessionId: MCP_SESSION_ID },
          },
        }),
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "wikiwiz_check",
            arguments: {
              paths: [path.join(wtA, "src", "app.ts")],
              plan_summary: "Post-edit check for Worktree A.",
              changes_summary: "Updated src/app.ts in Worktree A.",
            },
            _meta: { sessionId: MCP_SESSION_ID },
          },
        }),
      ]
        .join("\n")
        .concat("\n"),
    });
    assert.equal(mcpClearA.status, 0, mcpClearA.stderr);

    // Worktree A commit is now allowed.
    const commitAAllowed = runHookWithEnv(
      claudePayload(wtA, "Bash", { command: "git commit -m 'wt-a'" }),
      wtA,
      isolatedEnv,
    );
    assert.equal(commitAAllowed.status, 0);
    assert.equal(commitAAllowed.stdout, "");

    // Worktree B commit is still denied!
    const commitBStillDenied = runHookWithEnv(
      claudePayload(wtB, "Bash", { command: "git commit -m 'wt-b'" }),
      wtB,
      isolatedEnv,
    );
    assert.equal(commitBStillDenied.status, 0);
    assert.equal(
      parseJsonLine<{ hookSpecificOutput: { permissionDecision: string } }>(
        commitBStillDenied.stdout,
        "wtB commit still denied",
      ).hookSpecificOutput.permissionDecision,
      "deny",
    );
  });
});
