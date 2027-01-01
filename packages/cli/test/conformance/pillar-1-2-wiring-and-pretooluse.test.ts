/**
 * Tier 1 conformance — Pillar 1 (install & wiring) and Pillar 2 (`PreToolUse` allow/deny matrix)
 * across every harness the `wikiwiz hook` CLI can address (`WOS-103`, `D015`,
 * `bet-harness-conformance-and-smoke-protocol`).
 *
 * Pillar 2 is the pillar that only a process boundary can prove (`D008`): a `wikiwiz_check`
 * executed inside `wikiwiz mcp` **in one process** must unlock a guarded mutation evaluated by
 * `wikiwiz hook pre-tool-use` **in another process**, through the shared
 * `.wikiwiz/telemetry.sqlite` coverage ledger. Every assertion below therefore shells out to the
 * real built CLI rather than importing the engine.
 *
 * Harness-native output contracts asserted here:
 * - antigravity: deny `{"decision":"deny","reason":…}`, allow `{"decision":"allow"}`, exit 0 for both.
 * - claude-code: deny carries `hookSpecificOutput.permissionDecision === "deny"`, allow is silent, exit 0.
 * - cursor: deny `{"permission":"deny","user_message":…,"agent_message":…}`, allow is silent, exit 0.
 * - codex: **allow is silent exit 0; deny is silent exit code 2** (Codex reads process status).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";

import {
  CLI_PATH,
  HOOK_HARNESSES,
  assertAllow,
  assertDeny,
  isolatedEnv,
  nodeMarkdown,
  parseJson,
  preToolUsePayload,
  runCli,
  runMcpTool,
  seedVault,
} from "./harness.js";
import type { HookHarness, VaultFixture } from "./harness.js";

/** Tool name each harness uses for a file mutation. */
const EDIT_TOOL: Readonly<Record<HookHarness, string>> = {
  antigravity: "write_file",
  "claude-code": "Edit",
  cursor: "Edit",
  codex: "Edit",
};

/** A guardrail that binds every mutation under `src/**`. */
const GUARDED_LANDMINE = nodeMarkdown({
  id: "landmine-conformance-src-guardrail",
  type: "landmine",
  title: "Landmine: src mutations need a check",
  scopes: ["path:src/**"],
  body: "Never edit `src/**` before inspecting this landmine with `wikiwiz_check`.",
});

/** The canonical `D009` Two-Horizon governance pair, which arms the tracker-creation gate. */
const TWO_HORIZON_NODES = {
  "wiki/architecture/federated-context-and-execution-seam.md": nodeMarkdown({
    id: "arch-federated-context-and-execution-seam",
    type: "architecture",
    title: "Federated context and execution seam",
    scopes: ["domain:context-management"],
    body: "Tracker issues and wiki nodes are two horizons; never mix them.",
  }),
  "wiki/decisions/D009-two-horizon.md": nodeMarkdown({
    id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
    type: "decision",
    title: "Two-horizon routing",
    scopes: ["domain:context-management"],
    body: "Committed future work goes to the wiki; active work goes to the tracker.",
  }),
} as const;

function guardVault(t: TestContext): VaultFixture {
  return seedVault(t, {
    workspaceId: "wos103-pillar2",
    workspaceName: "Pillar 2 Fixture",
    nodes: {
      "wiki/landmines/src-guardrail.md": GUARDED_LANDMINE,
      ...TWO_HORIZON_NODES,
    },
    files: { "docs/readme.md": "docs\n", "src/app.ts": "export const value = 1;\n" },
  });
}

/** A shell command payload (used for the guarded `git commit` leg). */
function shellPayload(
  harness: HookHarness,
  dir: string,
  sessionId: string,
  command: string,
): unknown {
  return harness === "antigravity"
    ? {
        hookEventName: "PreToolUse",
        conversationId: sessionId,
        cwd: dir,
        workspacePaths: [dir],
        stepIdx: 3,
        toolCall: { id: "toolu_conformance_shell", name: "run_command", args: { CommandLine: command } },
      }
    : preToolUsePayloadViaTool(harness, dir, sessionId, "Bash", { command });
}

/** A `PreToolUse` payload with arbitrary tool input, keeping each harness's native envelope. */
function preToolUsePayloadViaTool(
  harness: HookHarness,
  dir: string,
  sessionId: string,
  toolName: string,
  toolInput: Record<string, unknown>,
): unknown {
  switch (harness) {
    case "antigravity":
      return {
        hookEventName: "PreToolUse",
        conversationId: sessionId,
        cwd: dir,
        workspacePaths: [dir],
        stepIdx: 3,
        toolCall: { id: "toolu_conformance_tool", name: toolName, args: toolInput },
      };
    case "cursor":
      return {
        conversation_id: sessionId,
        generation_id: `${sessionId}-gen`,
        workspace_roots: [dir],
        tool_name: toolName,
        tool_input: toolInput,
      };
    case "claude-code":
      return {
        hook_event_name: "PreToolUse",
        session_id: sessionId,
        cwd: dir,
        tool_name: toolName,
        tool_input: toolInput,
      };
    case "codex":
      return {
        hook_event_name: "PreToolUse",
        session_id: sessionId,
        cwd: dir,
        thread_id: "thread-conformance",
        turn_id: "turn-conformance",
        tool_name: toolName,
        tool_input: toolInput,
      };
  }
}

/** A `PreToolUse` payload invoking one of WikiWiz's own MCP tools (must never self-block). */
function wikiwizMcpPayload(harness: HookHarness, dir: string, sessionId: string, tool: string): unknown {
  return harness === "antigravity"
    ? preToolUsePayloadViaTool(harness, dir, sessionId, "call_mcp_tool", {
        ServerName: "wikiwiz",
        ToolName: tool,
        Arguments: {},
      })
    : preToolUsePayloadViaTool(harness, dir, sessionId, `mcp__wikiwiz__${tool}`, {});
}

/** A `PreToolUse` payload creating a tracker issue (the `D009` Two-Horizon gate). */
function trackerIssuePayload(harness: HookHarness, dir: string, sessionId: string): unknown {
  return harness === "antigravity"
    ? preToolUsePayloadViaTool(harness, dir, sessionId, "call_mcp_tool", {
        ServerName: "linear_linear",
        ToolName: "save_issue",
        Arguments: { title: "conformance probe" },
      })
    : preToolUsePayloadViaTool(harness, dir, sessionId, "mcp__linear__save_issue", {
        title: "conformance probe",
      });
}

/* -------------------------------------------------------------------------------------------- */
/* Pillar 1 — install and wiring                                                                */
/* -------------------------------------------------------------------------------------------- */

describe("Pillar 1 — install and wiring", () => {
  it("exposes every documented lifecycle subcommand", (t) => {
    const fixture = seedVault(t);
    const help = runCli(["hook", "--help"], { env: isolatedEnv(fixture) });
    assert.equal(help.status, 0, help.stderr);
    for (const subcommand of ["session-start", "pre-tool-use", "post-tool-use", "stop"]) {
      assert.match(help.stdout, new RegExp(subcommand, "u"), `hook help must document ${subcommand}`);
    }
  });

  it("plans workspace-neutral `D012` wiring for every install target (all 10 CLI harnesses)", (t) => {
    const fixture = seedVault(t, {
      workspaceId: "wos103-pillar1",
      workspaceName: "Pillar 1 Fixture",
      nodes: { "wiki/home/home.md": nodeMarkdown({ id: "home", type: "home", title: "Home", scopes: ["domain:fixture"], body: "Home." }) },
    });
    const expectedHooks: Record<string, readonly string[]> = {
      antigravity: ["SessionStart", "PreToolUse", "PostToolUse", "Stop"],
      "claude-code": ["SessionStart", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"],
      "claude-desktop": [],
      cursor: ["SessionStart", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"],
      codex: ["SessionStart", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"],
      "grok-build": ["SessionStart", "PreToolUse", "PostToolUse"],
      vscode: ["SessionStart", "PreToolUse", "PostToolUse", "Stop"],
      windsurf: ["PreToolUse", "PostToolUse"],
      kiro: ["PreToolUse", "PostToolUse", "Stop"],
      cline: ["PreToolUse", "PostToolUse"],
    };
    for (const target of Object.keys(expectedHooks)) {
      const configRoot = fs.mkdtempSync(path.join(os.tmpdir(), `wos103-${target}-`));
      t.after(() => fs.rmSync(configRoot, { recursive: true, force: true }));
      const run = runCli(
        [
          "install",
          target,
          "--config-root",
          configRoot,
          "--workspace",
          fixture.dir,
          "--node-bin",
          process.execPath,
          "--cli-entry",
          CLI_PATH,
          "--dry-run",
          "--json",
        ],
        { cwd: fixture.dir, env: isolatedEnv(fixture) },
      );
      assert.equal(run.status, 0, `install --dry-run ${target} failed: ${run.stderr}`);
      const report = parseJson<{
        harness: string;
        pinnedWorkspace: boolean;
        mcpCommand: readonly string[];
        hooks: Record<string, readonly string[]>;
        files: readonly unknown[];
      }>(run.stdout, `install --dry-run ${target}`);
      assert.equal(report.harness, target);
      // `D012`/`D015`: the global MCP entry stays workspace-neutral unless the operator pinned it.
      assert.equal(report.pinnedWorkspace, false, `${target} must not pin a workspace by default`);
      assert.equal(report.mcpCommand.includes("--workspace"), false, `${target} MCP command must not hardcode --workspace`);
      assert.equal(report.mcpCommand.includes("mcp"), true, `${target} MCP command must run the mcp subcommand`);
      for (const event of expectedHooks[target]!) {
        assert.ok(report.hooks[event]?.length, `${target} must wire ${event}`);
        if (event === "SessionEnd") {
          assert.match(String(report.hooks[event]?.[0]), /distill --harness/u);
        } else {
          assert.match(String(report.hooks[event]?.[0]), /hook (session-start|pre-tool-use|post-tool-use|stop) --harness/u);
        }
      }
      assert.ok(report.files.length > 0, `${target} dry run must plan at least one file`);
    }
  });

  it("wires Cursor preToolUse (file edits) alongside beforeShellExecution", (t) => {
    const fixture = seedVault(t, {
      workspaceId: "wos113-cursor-hooks",
      workspaceName: "Cursor Hooks Fixture",
    });
    const configRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wos113-cursor-"));
    t.after(() => fs.rmSync(configRoot, { recursive: true, force: true }));
    const run = runCli(
      [
        "install",
        "cursor",
        "--config-root",
        configRoot,
        "--workspace",
        fixture.dir,
        "--node-bin",
        process.execPath,
        "--cli-entry",
        CLI_PATH,
        "--json",
      ],
      { cwd: fixture.dir, env: isolatedEnv(fixture) },
    );
    assert.equal(run.status, 0, run.stderr);
    const hooksDoc = JSON.parse(fs.readFileSync(path.join(configRoot, "hooks.json"), "utf8")) as {
      hooks: Record<string, Array<{ command?: string; matcher?: string }>>;
    };
    assert.ok(Array.isArray(hooksDoc.hooks["preToolUse"]) && hooksDoc.hooks["preToolUse"].length > 0, "cursor must wire preToolUse");
    assert.ok(typeof hooksDoc.hooks["preToolUse"]![0]!.matcher === "string", "cursor preToolUse must carry an edit/shell matcher");
    assert.ok(Array.isArray(hooksDoc.hooks["beforeShellExecution"]) && hooksDoc.hooks["beforeShellExecution"].length > 0, "cursor must wire beforeShellExecution");
  });

  it("rejects `dsh` as a hook harness: the DSH host runs the engine in-process", (t) => {
    const fixture = seedVault(t);
    const run = runCli(["hook", "session-start", "--harness", "dsh"], {
      cwd: fixture.dir,
      input: "{}",
      env: isolatedEnv(fixture),
    });
    assert.equal(run.status, 2, "an invalid --harness value must be a usage error");
    assert.match(run.stderr, /invalid --harness "dsh"; expected one of auto, claude-code, cursor, codex, antigravity/u);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Pillar 2 — PreToolUse allow/deny matrix                                                      */
/* -------------------------------------------------------------------------------------------- */

for (const harness of HOOK_HARNESSES) {
  describe(`Pillar 2 — PreToolUse matrix (${harness})`, () => {
    it("allows unguarded edits, denies the first guarded edit, and unlocks it after a cross-process check", (t) => {
      const fixture = guardVault(t);
      const sessionId = `pillar2-${harness}`;

      // 1. Unguarded mutation: zero self-blocking.
      const unguarded = runCli(
        ["hook", "pre-tool-use", "--harness", harness],
        {
          cwd: fixture.dir,
          input: JSON.stringify(
            preToolUsePayload(harness, fixture.dir, {
              sessionId,
              toolName: EDIT_TOOL[harness],
              relativePath: "docs/readme.md",
            }),
          ),
          env: isolatedEnv(fixture),
        },
      );
      assertAllow(unguarded, harness, `${harness} unguarded edit`);

      // 2. First guarded mutation denies once and names the unlocking `wikiwiz_check` call.
      const firstGuard = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: JSON.stringify(
          preToolUsePayload(harness, fixture.dir, {
            sessionId,
            toolName: EDIT_TOOL[harness],
            relativePath: "src/app.ts",
          }),
        ),
        env: isolatedEnv(fixture),
      });
      const denyReason = assertDeny(firstGuard, harness, `${harness} first guarded edit`);
      assert.match(denyReason, /wikiwiz_check/u, `${harness} deny must name wikiwiz_check`);

      // 3. A *different process* runs the check and writes the coverage row.
      const check = runMcpTool(fixture, sessionId, "wikiwiz_check", {
        paths: ["src/app.ts"],
        plan_summary: "apply the conformance edit",
      });
      assert.equal(check.status, 0, `wikiwiz mcp must exit 0: ${check.stderr}`);
      assert.match(check.text, /landmine-conformance-src-guardrail/u, "the check must surface the governing landmine");

      // 4. The same guarded edit now passes.
      const secondGuard = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: JSON.stringify(
          preToolUsePayload(harness, fixture.dir, {
            sessionId,
            toolName: EDIT_TOOL[harness],
            relativePath: "src/app.ts",
          }),
        ),
        env: isolatedEnv(fixture),
      });
      assertAllow(secondGuard, harness, `${harness} guarded edit after check`);
    });

    it("never self-blocks WikiWiz's own MCP tools", (t) => {
      const fixture = guardVault(t);
      const run = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: JSON.stringify(wikiwizMcpPayload(harness, fixture.dir, `pillar2-self-${harness}`, "wikiwiz_check")),
        env: isolatedEnv(fixture),
      });
      assertAllow(run, harness, `${harness} wikiwiz_check tool call`);
    });

    it("denies `git commit` until a post-edit check, then allows it", (t) => {
      const fixture = guardVault(t);
      const sessionId = `pillar2-git-${harness}`;

      // A guarded edit is attempted and denied; the caller then checks *before* editing.
      const before = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: JSON.stringify(
          preToolUsePayload(harness, fixture.dir, {
            sessionId,
            toolName: EDIT_TOOL[harness],
            relativePath: "src/app.ts",
          }),
        ),
        env: isolatedEnv(fixture),
      });
      assertDeny(before, harness, `${harness} pre-edit guard`);

      assert.equal(
        runMcpTool(fixture, sessionId, "wikiwiz_check", {
          paths: ["src/app.ts"],
          plan_summary: "edit src/app.ts",
        }).status,
        0,
      );

      // The edit is allowed, which records an unverified governed edit in the ledger.
      const edit = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: JSON.stringify(
          preToolUsePayload(harness, fixture.dir, {
            sessionId,
            toolName: EDIT_TOOL[harness],
            relativePath: "src/app.ts",
          }),
        ),
        env: isolatedEnv(fixture),
      });
      assertAllow(edit, harness, `${harness} edit before commit`);

      // `git commit` is denied until a post-edit check with `changes_summary`.
      const commitDenied = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: JSON.stringify(shellPayload(harness, fixture.dir, sessionId, "git commit -m 'conformance'")),
        env: isolatedEnv(fixture),
      });
      const commitReason = assertDeny(commitDenied, harness, `${harness} unverified git commit`);
      assert.match(commitReason, /changes_summary/u, `${harness} git deny must request changes_summary`);

      assert.equal(
        runMcpTool(fixture, sessionId, "wikiwiz_check", {
          paths: ["src/app.ts"],
          plan_summary: "edit src/app.ts",
          changes_summary: "changed the value constant",
        }).status,
        0,
      );

      const commit = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: JSON.stringify(shellPayload(harness, fixture.dir, sessionId, "git commit -m 'conformance'")),
        env: isolatedEnv(fixture),
      });
      assertAllow(commit, harness, `${harness} verified git commit`);
    });

    it("fires the `D009` Two-Horizon tracker gate exactly once", (t) => {
      const fixture = guardVault(t);
      const sessionId = `pillar2-tracker-${harness}`;
      const payload = JSON.stringify(trackerIssuePayload(harness, fixture.dir, sessionId));

      const first = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: payload,
        env: isolatedEnv(fixture),
      });
      const reason = assertDeny(first, harness, `${harness} first tracker issue creation`);
      assert.match(reason, /Two-Horizon|horizon/u, `${harness} tracker deny must explain the Two-Horizon rule`);

      const second = runCli(["hook", "pre-tool-use", "--harness", harness], {
        cwd: fixture.dir,
        input: payload,
        env: isolatedEnv(fixture),
      });
      assertAllow(second, harness, `${harness} second tracker issue creation`);
    });
  });
}

describe("Pillar 2 — `--exit-code-on-deny`", () => {
  it("converts a deny into exit 2 with an empty stdout", (t) => {
    const fixture = guardVault(t);
    const run = runCli(["hook", "pre-tool-use", "--harness", "claude-code", "--exit-code-on-deny"], {
      cwd: fixture.dir,
      input: JSON.stringify(
        preToolUsePayload("claude-code", fixture.dir, {
          sessionId: "pillar2-exit-code",
          toolName: "Edit",
          relativePath: "src/app.ts",
        }),
      ),
      env: isolatedEnv(fixture),
    });
    assert.equal(run.status, 2, "--exit-code-on-deny must exit 2");
    assert.equal(run.stdout, "", "--exit-code-on-deny must not print an envelope");
    assert.match(run.stderr, /wikiwiz_check/u);
  });
});

describe("Pillar 2 — global `--workspace-registry` multi-repo unlock (WOS-106)", () => {
  it("one installed global MCP process serves and unlocks both a default vault and a walled-garden sibling without leaking guardrails", (t) => {
    const vaultA = seedVault(t, {
      workspaceId: "wos106-vault-a",
      workspaceName: "Vault A",
      nodes: {
        "wiki/landmines/vault-a-src.md": nodeMarkdown({
          id: "landmine-wos106-vault-a-src",
          type: "landmine",
          title: "Landmine: Vault A src guardrail",
          scopes: ["path:src/**"],
          body: "Inspect Vault A's src guardrail before editing src/a.ts.",
        }),
      },
      files: { "src/a.ts": "export const a = 1;\n" },
    });
    const vaultB = seedVault(t, {
      workspaceId: "wos106-vault-b",
      workspaceName: "Vault B Walled Garden",
      boundaryMode: "walled-garden",
      nodes: {
        "wiki/landmines/vault-b-src.md": nodeMarkdown({
          id: "landmine-wos106-vault-b-src",
          type: "landmine",
          title: "Landmine: Vault B walled-garden guardrail",
          scopes: ["path:src/**"],
          body: "Inspect Vault B's walled-garden guardrail before editing src/b.ts.",
        }),
      },
      files: { "src/b.ts": "export const b = 2;\n" },
    });

    // Share one isolated `HOME` / `WIKIWIZ_HOME` and one Antigravity plugin config directory
    // across both vaults, matching a real user machine with multiple repositories installed.
    const sharedEnv = isolatedEnv(vaultA);
    const pluginConfigRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wos106-ag-plugin-"));
    t.after(() => fs.rmSync(pluginConfigRoot, { recursive: true, force: true }));

    // Install from Vault B first, then Vault A second so Vault A is the most recently updated
    // registration in `registry.json` (the exact state that previously deadlocked Vault B).
    let mcpConfigPath = "";
    for (const vault of [vaultB, vaultA]) {
      const installRun = runCli(
        [
          "install",
          "antigravity",
          "--config-root",
          pluginConfigRoot,
          "--workspace",
          vault.dir,
          "--node-bin",
          process.execPath,
          "--cli-entry",
          CLI_PATH,
          "--json",
        ],
        { cwd: vault.dir, env: sharedEnv },
      );
      assert.equal(installRun.status, 0, `install antigravity failed: ${installRun.stderr}`);
      const report = parseJson<{
        files?: ReadonlyArray<{ path?: string }>;
      }>(installRun.stdout, "install antigravity report");
      const found = (report.files ?? []).find((file) =>
        typeof file.path === "string" && path.basename(file.path) === "mcp_config.json",
      );
      if (found?.path !== undefined) {
        mcpConfigPath = found.path;
      }
    }

    assert.ok(mcpConfigPath.length > 0, "install antigravity report must include mcp_config.json");
    assert.equal(fs.existsSync(mcpConfigPath), true, `missing ${mcpConfigPath}`);
    const pluginDir = path.dirname(mcpConfigPath);
    const mcpConfig = parseJson<{
      mcpServers?: { wikiwiz?: { command?: string; args?: readonly string[] } };
    }>(fs.readFileSync(mcpConfigPath, "utf8"), "antigravity mcp_config.json");
    const mcpCommand = mcpConfig.mcpServers?.wikiwiz?.command;
    const mcpArgs = mcpConfig.mcpServers?.wikiwiz?.args ?? [];
    assert.ok(mcpCommand, "mcp_config.json must define mcpServers.wikiwiz.command");
    assert.equal(mcpArgs.includes("--workspace-registry"), true, "installed MCP server must pass --workspace-registry");
    assert.equal(mcpArgs.includes("--workspace"), false, "installed MCP server must not pin --workspace");

    // 1. Both vaults independently deny their first guarded edit via `PreToolUse`.
    const sessionA = "wos106-session-a";
    const sessionB = "wos106-session-b";
    const denyA = runCli(["hook", "pre-tool-use", "--harness", "antigravity"], {
      cwd: vaultA.dir,
      input: JSON.stringify(
        preToolUsePayload("antigravity", vaultA.dir, {
          sessionId: sessionA,
          toolName: "write_file",
          relativePath: "src/a.ts",
        }),
      ),
      env: sharedEnv,
    });
    const denyAReason = assertDeny(denyA, "antigravity", "Vault A first guarded edit");
    assert.ok(
      denyAReason.includes(`workspace_path: "${vaultA.dir}"`),
      `Vault A denial must hint workspace_path for global MCP servers: ${denyAReason}`,
    );

    const denyB = runCli(["hook", "pre-tool-use", "--harness", "antigravity"], {
      cwd: vaultB.dir,
      input: JSON.stringify(
        preToolUsePayload("antigravity", vaultB.dir, {
          sessionId: sessionB,
          toolName: "write_file",
          relativePath: "src/b.ts",
        }),
      ),
      env: sharedEnv,
    });
    const denyBReason = assertDeny(denyB, "antigravity", "Vault B walled-garden first guarded edit");
    assert.ok(
      denyBReason.includes(`workspace_path: "${vaultB.dir}"`),
      `Vault B denial must hint workspace_path for global MCP servers: ${denyBReason}`,
    );

    // 2. Spawn the *exact* installed global MCP command from the non-vault plugin directory and
    //    check BOTH vaults through that one server process.
    const mcpInput = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          clientInfo: { name: "wos106-antigravity-host", version: "2.0.0" },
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
            paths: ["src/b.ts"],
            plan_summary: "edit walled-garden src/b.ts",
            workspace_path: vaultB.dir,
          },
          _meta: { sessionId: sessionB },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "wikiwiz_check",
          arguments: {
            paths: ["src/a.ts"],
            plan_summary: "edit vault-a src/a.ts",
            workspace_path: vaultA.dir,
          },
          _meta: { sessionId: sessionA },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "wikiwiz_ui_query",
          arguments: { id: "ui-status", method: "workspace.status", params: {} },
        },
      }),
    ]
      .join("\n")
      .concat("\n");

    const mcpRun = spawnSync(mcpCommand, [...mcpArgs], {
      cwd: pluginDir,
      encoding: "utf8",
      input: mcpInput,
      env: sharedEnv,
      maxBuffer: 32 * 1024 * 1024,
    });
    assert.equal(mcpRun.status, 0, `installed global wikiwiz mcp exited ${mcpRun.status}: ${mcpRun.stderr}`);

    const frames = mcpRun.stdout
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { id?: number; result?: Record<string, unknown> });

    // `initialize.instructions` stays neutral (no Vault A / Vault B landmine leak).
    const initResult = frames.find((frame) => frame.id === 1)?.result as
      | { instructions?: string }
      | undefined;
    assert.match(initResult?.instructions ?? "", /installed globally and is not bound to one vault/u);
    assert.equal((initResult?.instructions ?? "").includes("landmine-wos106-vault-a-src"), false);
    assert.equal((initResult?.instructions ?? "").includes("landmine-wos106-vault-b-src"), false);

    // Both `wikiwiz_check` calls succeed against their own vault.
    const checkB = frames.find((frame) => frame.id === 2)?.result as
      | { isError?: boolean; content?: Array<{ text?: string }> }
      | undefined;
    assert.notEqual(checkB?.isError, true, `Vault B check failed: ${JSON.stringify(checkB)}`);
    assert.match(checkB?.content?.[0]?.text ?? "", /landmine-wos106-vault-b-src/u);

    const checkA = frames.find((frame) => frame.id === 3)?.result as
      | { isError?: boolean; content?: Array<{ text?: string }> }
      | undefined;
    assert.notEqual(checkA?.isError, true, `Vault A check failed: ${JSON.stringify(checkA)}`);
    assert.match(checkA?.content?.[0]?.text ?? "", /landmine-wos106-vault-a-src/u);

    // UI Switcher still exposes both registered vaults from the same process.
    const uiStatus = frames.find((frame) => frame.id === 4)?.result as
      | {
          structuredContent?: {
            response?: {
              ok?: boolean;
              result?: { availableWorkspaces?: Array<{ workspaceId: string }> };
            };
          };
        }
      | undefined;
    assert.equal(uiStatus?.structuredContent?.response?.ok, true);
    const available = (
      uiStatus?.structuredContent?.response?.result?.availableWorkspaces ?? []
    ).map((entry) => entry.workspaceId);
    assert.equal(available.includes("wos106-vault-a"), true);
    assert.equal(available.includes("wos106-vault-b"), true);

    // 3. Cross-process `PreToolUse` now unlocks BOTH Vault A and walled-garden Vault B.
    const allowB = runCli(["hook", "pre-tool-use", "--harness", "antigravity"], {
      cwd: vaultB.dir,
      input: JSON.stringify(
        preToolUsePayload("antigravity", vaultB.dir, {
          sessionId: sessionB,
          toolName: "write_file",
          relativePath: "src/b.ts",
        }),
      ),
      env: sharedEnv,
    });
    assertAllow(allowB, "antigravity", "Vault B walled-garden edit after global MCP check");

    const allowA = runCli(["hook", "pre-tool-use", "--harness", "antigravity"], {
      cwd: vaultA.dir,
      input: JSON.stringify(
        preToolUsePayload("antigravity", vaultA.dir, {
          sessionId: sessionA,
          toolName: "write_file",
          relativePath: "src/a.ts",
        }),
      ),
      env: sharedEnv,
    });
    assertAllow(allowA, "antigravity", "Vault A edit after global MCP check");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Pillar 2b — extended 5-harness PreToolUse contracts (WOS-113)                                */
/* -------------------------------------------------------------------------------------------- */

describe("Pillar 2b — extended 5-harness PreToolUse wire contracts (grok-build, vscode, windsurf, kiro, cline)", () => {
  it("enforces native allow, deny, and cross-process unlock across all five extended harnesses", (t) => {
    const cases = [
      {
        harness: "grok-build",
        makePayload: (dir: string, sessionId: string, relPath: string) => ({
          hook_event_name: "PreToolUse",
          session_id: sessionId,
          cwd: dir,
          tool_name: "Edit",
          tool_input: { file_path: relPath },
        }),
        assertAllowOut: (run: { status: number | null; stdout: string }) => {
          assert.equal(run.status, 0);
          assert.equal(run.stdout, "");
        },
        assertDenyOut: (run: { status: number | null; stdout: string }) => {
          assert.equal(run.status, 2);
          const env = parseJson<{ decision?: string; reason?: string }>(run.stdout, "grok-build deny");
          assert.equal(env.decision, "deny");
          assert.match(env.reason ?? "", /wikiwiz_check/u);
        },
      },
      {
        harness: "vscode",
        makePayload: (dir: string, sessionId: string, relPath: string) => ({
          hook_event_name: "PreToolUse",
          session_id: sessionId,
          cwd: dir,
          tool_name: "replace_string_in_file",
          tool_input: { filePath: path.join(dir, relPath) },
        }),
        assertAllowOut: (run: { status: number | null; stdout: string }) => {
          assert.equal(run.status, 0);
          assert.equal(run.stdout, "");
        },
        assertDenyOut: (run: { status: number | null; stdout: string }) => {
          assert.equal(run.status, 0);
          const env = parseJson<{
            hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
          }>(run.stdout, "vscode deny");
          assert.equal(env.hookSpecificOutput?.permissionDecision, "deny");
          assert.match(env.hookSpecificOutput?.permissionDecisionReason ?? "", /wikiwiz_check/u);
        },
      },
      {
        harness: "windsurf",
        // Windsurf omits `cwd` and `workspace_roots` and passes only absolute `tool_info.file_path`.
        makePayload: (dir: string, sessionId: string, relPath: string) => ({
          agent_action_name: "pre_write_code",
          trajectory_id: sessionId,
          tool_info: { file_path: path.join(dir, relPath) },
        }),
        assertAllowOut: (run: { status: number | null; stdout: string }) => {
          assert.equal(run.status, 0);
          assert.equal(run.stdout, "");
        },
        assertDenyOut: (run: { status: number | null; stdout: string; stderr: string }) => {
          assert.equal(run.status, 2);
          assert.equal(run.stdout, "");
          assert.match(run.stderr, /wikiwiz_check/u);
        },
      },
      {
        harness: "kiro",
        makePayload: (dir: string, sessionId: string, relPath: string) => ({
          hook_event_name: "PreToolUse",
          session_id: sessionId,
          cwd: dir,
          tool_name: "fs_write",
          tool_input: { path: path.join(dir, relPath) },
        }),
        assertAllowOut: (run: { status: number | null; stdout: string }) => {
          assert.equal(run.status, 0);
          assert.equal(run.stdout, "");
        },
        assertDenyOut: (run: { status: number | null; stdout: string; stderr: string }) => {
          assert.equal(run.status, 2);
          assert.equal(run.stdout, "");
          assert.match(run.stderr, /wikiwiz_check/u);
        },
      },
      {
        harness: "cline",
        makePayload: (dir: string, sessionId: string, relPath: string) => ({
          clineVersion: "3.36.0",
          taskId: sessionId,
          workspaceRoots: [dir],
          preToolUse: {
            toolName: "write_to_file",
            parameters: { path: relPath },
          },
        }),
        assertAllowOut: (run: { status: number | null; stdout: string }) => {
          assert.equal(run.status, 0);
          assert.deepEqual(parseJson(run.stdout, "cline allow"), { cancel: false });
        },
        assertDenyOut: (run: { status: number | null; stdout: string }) => {
          assert.equal(run.status, 0);
          const env = parseJson<{ cancel?: boolean; errorMessage?: string }>(run.stdout, "cline deny");
          assert.equal(env.cancel, true);
          assert.match(env.errorMessage ?? "", /wikiwiz_check/u);
        },
      },
    ] as const;

    for (const item of cases) {
      const fixture = guardVault(t);
      const sessionId = `pillar2b-${item.harness}`;
      const nonVaultCwd = os.tmpdir();

      // 1. Unguarded path is allowed.
      const unguarded = runCli(["hook", "pre-tool-use", "--harness", item.harness], {
        cwd: item.harness === "windsurf" ? nonVaultCwd : fixture.dir,
        input: JSON.stringify(item.makePayload(fixture.dir, sessionId, "docs/readme.md")),
        env: isolatedEnv(fixture),
      });
      item.assertAllowOut(unguarded);

      // 2. First guarded edit is denied with native wire contract.
      const denied = runCli(["hook", "pre-tool-use", "--harness", item.harness], {
        cwd: item.harness === "windsurf" ? nonVaultCwd : fixture.dir,
        input: JSON.stringify(item.makePayload(fixture.dir, sessionId, "src/app.ts")),
        env: isolatedEnv(fixture),
      });
      item.assertDenyOut(denied);

      // 3. Cross-process wikiwiz_check unlocks the guarded edit.
      const check = runMcpTool(fixture, sessionId, "wikiwiz_check", {
        paths: ["src/app.ts"],
        plan_summary: `Pillar 2b unlock for ${item.harness}`,
      });
      assert.equal(check.status, 0, check.stderr);

      const unlocked = runCli(["hook", "pre-tool-use", "--harness", item.harness], {
        cwd: item.harness === "windsurf" ? nonVaultCwd : fixture.dir,
        input: JSON.stringify(item.makePayload(fixture.dir, sessionId, "src/app.ts")),
        env: isolatedEnv(fixture),
      });
      item.assertAllowOut(unlocked);
    }

    // 4. Cline fail-open on malformed stdin still emits `{"cancel":false}` (never silent stdout).
    const clineFixture = guardVault(t);
    const clineFailOpen = runCli(["hook", "pre-tool-use", "--harness", "cline"], {
      cwd: clineFixture.dir,
      input: "{ not valid json",
      env: isolatedEnv(clineFixture),
    });
    assert.equal(clineFailOpen.status, 0);
    assert.deepEqual(parseJson(clineFailOpen.stdout, "cline fail-open"), { cancel: false });
  });
});
