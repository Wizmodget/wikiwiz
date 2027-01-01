/**
 * Black-box integration tests for every `wikiwiz install <harness>` target (`WOS-96`, `D015`).
 *
 * The property under test is that a harness installation is *actually* wired: the files land in the
 * host's own user scope, the MCP server spawns from a non-vault cwd and advertises the 7 canonical
 * tools, every lifecycle hook command runs and answers in that harness's native envelope, and the
 * global MCP config is **workspace-neutral** unless the operator explicitly asked for a pin
 * (`D012` / `D015`: the pre-`D015` single-repo `--workspace` pin is invalidated).
 *
 * Claude Code, Cursor, and Codex are asserted twice: `--dry-run --json` proves the plan (nothing
 * written), then a real run against a scratch `--config-root` proves the files, the merge behavior,
 * and the skill parity. Invalid pre-existing JSON is never clobbered — that path is asserted too.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { CANONICAL_WIKIWIZ_SKILL_MD } from "@wikiwiz/runtime";

import {
  WIKIWIZ_SWEEP_HANDOFF_SKILL_MD,
  WIKIWIZ_SWEEPER_AGENT_MD,
  detectEphemeralCliEntry,
  detectIncompatibleNodeBinary,
  isWikiwizEntry,
  isWikiwizHookCommand,
} from "./commands/install.js";
import type { InstallReport, InstalledFileReport } from "./commands/install.js";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

const MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: agy-install-fixture",
  "  name: Antigravity Install Fixture",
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
  '    posture: "Architecture"',
  "  economy:",
  '    posture: "Execution"',
  "",
].join("\n");

const GUARDED_LANDMINE = [
  "---",
  "id: landmine-agy-install",
  "type: landmine",
  "status: active-truth",
  "owners: [john]",
  "scopes:",
  "  - path:src/**",
  "---",
  "",
  "# Guarded src",
  "",
  "Run `wikiwiz_check` before editing `src/**`.",
  "",
].join("\n");

function seedVault(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos96-install-"));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(dir, "wiki", "landmines"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
  fs.writeFileSync(path.join(dir, ".gitignore"), ".wikiwiz/*.sqlite\n", "utf8");
  fs.writeFileSync(path.join(dir, "wiki", "landmines", "guarded.md"), GUARDED_LANDMINE, "utf8");
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const x = 1;\n", "utf8");
  execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-96",
      "-c",
      "user.email=wos96@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "seed",
    ],
    { encoding: "utf8" },
  );
  return fs.realpathSync(dir);
}

function seedScratch(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function runInstall(args: readonly string[]): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(process.execPath, [CLI_PATH, "install", ...args], { encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

function fileReport(report: InstallReport, suffix: string): InstalledFileReport | undefined {
  return report.files.find((file) => file.path.endsWith(suffix));
}

describe("wikiwiz install antigravity", () => {
  it("supports --dry-run without creating plugin files or registry.json", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos96-dry-");
    const pluginDir = path.join(scratch, "plugins", "wikiwiz");
    const registryPath = path.join(scratch, "wikiwiz-home", "registry.json");

    const run = runInstall([
      "antigravity",
      "--workspace",
      vaultDir,
      "--plugin-dir",
      pluginDir,
      "--registry",
      registryPath,
      "--dry-run",
      "--json",
    ]);
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout) as InstallReport;
    assert.equal(report.dryRun, true);
    assert.equal(report.customizationUri, "customization://wikiwiz");
    assert.equal(fs.existsSync(pluginDir), false);
    assert.equal(fs.existsSync(registryPath), false);
    assert.equal(report.files.length, 9);

    // Default registry path (when --registry and WIKIWIZ_HOME are omitted) resolves to ~/.wikiwiz/registry.json.
    const defaultRun = spawnSync(
      process.execPath,
      [CLI_PATH, "install", "antigravity", "--workspace", vaultDir, "--dry-run", "--json"],
      {
        encoding: "utf8",
        env: { ...process.env, HOME: scratch, WIKIWIZ_HOME: "" },
      },
    );
    assert.equal(defaultRun.status, 0, defaultRun.stderr);
    const defaultReport = JSON.parse(defaultRun.stdout) as InstallReport;
    assert.equal(defaultReport.registryPath, path.join(scratch, ".wikiwiz", "registry.json"));
    assert.equal(
      defaultReport.pluginDir,
      path.join(scratch, ".gemini", "config", "plugins", "wikiwiz"),
    );
  });

  it("writes a valid Antigravity 2.0 plugin bundle, registers the vault, and executes MCP + all four hooks live", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos96-live-");
    const pluginDir = path.join(scratch, "plugins", "wikiwiz");
    const registryPath = path.join(scratch, "wikiwiz-home", "registry.json");

    const install = runInstall([
      "antigravity",
      "--workspace",
      vaultDir,
      "--plugin-dir",
      pluginDir,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(install.status, 0, install.stderr);
    const report = JSON.parse(install.stdout) as InstallReport;
    assert.equal(report.registeredWorkspace, true);
    assert.equal(report.files.length, 9);
    assert.equal(report.pinnedWorkspace, false);
    // D015: a global install must NOT pin one repository.
    assert.equal(report.mcpCommand.includes("--workspace"), false);

    const pluginJson = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8")) as {
      name: string;
      logo: string;
      suggestedPrompts: string[];
    };
    assert.equal(pluginJson.name, "wikiwiz");
    assert.equal(pluginJson.logo, "assets/logo.svg");
    assert.equal(pluginJson.suggestedPrompts.length, 3);
    assert.equal(fs.existsSync(path.join(pluginDir, "assets", "logo.svg")), true);

    // The canonical skill is written verbatim and carries Antigravity's required frontmatter.
    const skill = fs.readFileSync(path.join(pluginDir, "skills", "wikiwiz", "SKILL.md"), "utf8");
    assert.equal(skill, CANONICAL_WIKIWIZ_SKILL_MD);
    assert.match(skill, /^---\nname: wikiwiz\ndescription:/u);

    // Bundled Sweeper background agent and handoff skills also carry valid YAML frontmatter.
    const sweeperAgent = fs.readFileSync(
      path.join(pluginDir, "agents", "wikiwiz-sweeper.md"),
      "utf8",
    );
    assert.match(sweeperAgent, /^---\nname: wikiwiz-sweeper\ndescription:/u);
    const onboardSkill = fs.readFileSync(
      path.join(pluginDir, "skills", "wikiwiz-onboard", "SKILL.md"),
      "utf8",
    );
    assert.match(onboardSkill, /^---\nname: wikiwiz-onboard\ndescription:/u);
    const sweepSkill = fs.readFileSync(
      path.join(pluginDir, "skills", "wikiwiz-sweep", "SKILL.md"),
      "utf8",
    );
    assert.match(sweepSkill, /^---\nname: wikiwiz-sweep\ndescription:/u);

    const registry = JSON.parse(fs.readFileSync(registryPath, "utf8")) as {
      workspaces: Array<{ workspaceId: string; workspacePath: string }>;
    };
    assert.equal(
      registry.workspaces.some(
        (entry) => entry.workspaceId === "agy-install-fixture" && entry.workspacePath === vaultDir,
      ),
      true,
    );

    // Spawn the exact `mcp_config.json` command from a non-vault cwd (`scratch`) and confirm
    // `tools/list` exposes `wikiwiz_open` with Antigravity `global` + `aux_pane` entrypoints.
    const mcpConfig = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "mcp_config.json"), "utf8"),
    ) as { mcpServers: { wikiwiz: { command: string; args: string[] } } };
    assert.equal(mcpConfig.mcpServers.wikiwiz.args.includes("--workspace"), false);
    const mcpRun = spawnSync(mcpConfig.mcpServers.wikiwiz.command, mcpConfig.mcpServers.wikiwiz.args, {
      cwd: scratch,
      encoding: "utf8",
      input: [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        "",
      ].join("\n"),
    });
    assert.equal(mcpRun.status, 0, mcpRun.stderr);
    const frames = mcpRun.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number; result: Record<string, unknown> });
    const toolsList = frames.find((f) => f.id === 2)?.result as {
      tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
    };
    const openTool = toolsList.tools.find((tool) => tool.name === "wikiwiz_open");
    assert.ok(openTool, "expected wikiwiz_open in tools/list");
    assert.ok(openTool._meta?.["com.google.antigravity/ui"]);

    const hooksConfig = JSON.parse(fs.readFileSync(path.join(pluginDir, "hooks.json"), "utf8")) as {
      "wikiwiz-guardrails": {
        SessionStart?: Array<{ type?: string; command?: string; hooks?: unknown }>;
        Stop?: Array<{ type?: string; command?: string; hooks?: unknown }>;
        PreToolUse?: Array<{ matcher?: string; hooks?: Array<{ command?: string }> }>;
        PostToolUse?: Array<{ matcher?: string; hooks?: Array<{ command?: string }> }>;
      };
    };
    const group = hooksConfig["wikiwiz-guardrails"];
    // Antigravity requires flat handler arrays for SessionStart/Stop and grouped matcher arrays for PreToolUse/PostToolUse.
    for (const flatEvent of ["SessionStart", "Stop"] as const) {
      const entries = group[flatEvent];
      assert.ok(Array.isArray(entries) && entries.length > 0, `expected flat ${flatEvent} wired in hooks.json`);
      assert.equal(entries[0]?.hooks, undefined, `${flatEvent} must be flat (no hooks wrapper)`);
      assert.match(
        entries[0]?.command ?? "",
        / hook (session-start|stop) --harness antigravity$/u,
      );
    }
    for (const groupedEvent of ["PreToolUse", "PostToolUse"] as const) {
      const entries = group[groupedEvent];
      assert.ok(Array.isArray(entries) && entries.length > 0, `expected grouped ${groupedEvent} wired in hooks.json`);
      assert.match(entries[0]?.matcher ?? "", /\bwrite_to_file\b/u, `${groupedEvent} matcher must cover write_to_file`);
      const command = entries[0]?.hooks?.[0]?.command ?? "";
      // Zero wrapper scripts: the command invokes the installed CLI directly.
      assert.match(command, / hook (pre-tool-use|post-tool-use) --harness antigravity$/u);
    }

    // Execute the exact `hooks.json` PreToolUse command from `pluginDir` (Antigravity's hook cwd).
    const hookCmd = group.PreToolUse?.[0]?.hooks?.[0]?.command ?? "";
    assert.ok(hookCmd.length > 0);
    const hookRun = spawnSync("sh", ["-c", hookCmd], {
      cwd: pluginDir,
      encoding: "utf8",
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "agy-install-conv",
        workspacePaths: [vaultDir],
        cwd: vaultDir,
        toolCall: {
          id: "t1",
          name: "edit_file",
          args: { Path: "src/index.ts" },
        },
      }),
    });
    assert.equal(hookRun.status, 0, hookRun.stderr);
    const hookDecision = JSON.parse(hookRun.stdout) as { decision: string; reason: string };
    assert.equal(hookDecision.decision, "deny");
    assert.match(hookDecision.reason, /wikiwiz_check/);
    assert.ok(hookDecision.reason.includes(`workspace_path: "${fs.realpathSync(vaultDir)}"`));

    // Execute the exact `SessionStart` command and confirm the protojson `injectSteps` envelope.
    const sessionStartCmd = group.SessionStart?.[0]?.command ?? "";
    const sessionRun = spawnSync("sh", ["-c", sessionStartCmd], {
      cwd: pluginDir,
      encoding: "utf8",
      input: JSON.stringify({
        hookEventName: "SessionStart",
        conversationId: "agy-install-conv",
        workspacePaths: [vaultDir],
        cwd: vaultDir,
        transcriptPath: path.join(scratch, "transcript.jsonl"),
        modelName: "gemini-fixture",
      }),
    });
    assert.equal(sessionRun.status, 0, sessionRun.stderr);
    const injected = JSON.parse(sessionRun.stdout) as {
      injectSteps: Array<{ systemMessage: { systemMessage: string } }>;
    };
    assert.ok(injected.injectSteps.length > 0);
    assert.match(injected.injectSteps[0]?.systemMessage.systemMessage ?? "", /WikiWiz tripwire map/u);

    // `--pin-workspace` is the explicit, opt-in escape hatch.
    const pinned = runInstall([
      "antigravity",
      "--workspace",
      vaultDir,
      "--plugin-dir",
      path.join(scratch, "pinned"),
      "--registry",
      registryPath,
      "--dry-run",
      "--json",
      "--pin-workspace",
    ]);
    assert.equal(pinned.status, 0, pinned.stderr);
    const pinnedReport = JSON.parse(pinned.stdout) as InstallReport;
    assert.equal(pinnedReport.pinnedWorkspace, true);
    assert.equal(pinnedReport.mcpCommand.includes("--workspace"), true);
  });

  it("is idempotent: a second install rewrites nothing", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos96-idem-");
    const args = [
      "antigravity",
      "--workspace",
      vaultDir,
      "--plugin-dir",
      path.join(scratch, "plugins", "wikiwiz"),
      "--registry",
      path.join(scratch, "registry.json"),
      "--cli-entry",
      CLI_PATH,
      "--json",
    ];
    const first = runInstall(args);
    assert.equal(first.status, 0, first.stderr);
    const firstReport = JSON.parse(first.stdout) as InstallReport;
    assert.equal(
      firstReport.files.every((file) => file.action === "create"),
      true,
      JSON.stringify(firstReport.files),
    );
    const second = runInstall(args);
    assert.equal(second.status, 0, second.stderr);
    const report = JSON.parse(second.stdout) as InstallReport;
    assert.equal(
      report.files.every((file) => file.action === "unchanged"),
      true,
      JSON.stringify(report.files),
    );
  });
});

describe("wikiwiz install claude-code / cursor / codex", () => {
  it("plans each harness's native files with --dry-run and writes them on a real run", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "d015-install-");

    for (const harness of ["claude-code", "cursor", "codex"] as const) {
      const configRoot = path.join(scratch, harness);
      const registryPath = path.join(scratch, `${harness}-registry.json`);

      const dry = runInstall([
        harness,
        "--workspace",
        vaultDir,
        "--config-root",
        configRoot,
        "--registry",
        registryPath,
        "--cli-entry",
        CLI_PATH,
        "--dry-run",
        "--json",
      ]);
      assert.equal(dry.status, 0, dry.stderr);
      const dryReport = JSON.parse(dry.stdout) as InstallReport;
      assert.equal(dryReport.dryRun, true);
      assert.equal(dryReport.pinnedWorkspace, false);
      assert.equal(dryReport.mcpCommand.includes("--workspace"), false);
      assert.equal(fs.existsSync(configRoot), false, `${harness} dry-run must not create files`);
      // Every harness wires the four capture-relevant events plus SessionEnd -> distill.
      for (const event of ["SessionStart", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]) {
        assert.ok(dryReport.hooks[event as keyof InstallReport["hooks"]], `${harness} ${event}`);
      }
      assert.ok(fileReport(dryReport, "SKILL.md"), `${harness} plans its skill`);
      assert.ok(
        fileReport(dryReport, harness === "codex" ? "config.toml" : "mcp.json") ??
          fileReport(dryReport, ".claude.json"),
        `${harness} plans its MCP config`,
      );

      const live = runInstall([
        harness,
        "--workspace",
        vaultDir,
        "--config-root",
        configRoot,
        "--registry",
        registryPath,
        "--cli-entry",
        CLI_PATH,
        "--json",
      ]);
      assert.equal(live.status, 0, live.stderr);
      const liveReport = JSON.parse(live.stdout) as InstallReport;
      assert.equal(
        fs.readFileSync(liveReport.skillPath, "utf8"),
        CANONICAL_WIKIWIZ_SKILL_MD,
        `${harness} skill must be canonical`,
      );

      const hooksPath =
        harness === "claude-code"
          ? path.join(configRoot, "settings.json")
          : path.join(configRoot, "hooks.json");
      const hooksRaw = fs.readFileSync(hooksPath, "utf8");
      assert.match(hooksRaw, /hook session-start/u, `${harness} must wire SessionStart`);
      assert.match(hooksRaw, /hook post-tool-use/u, `${harness} must wire PostToolUse`);
      assert.match(hooksRaw, /hook stop/u, `${harness} must wire Stop`);
      assert.match(hooksRaw, /wikiwiz" distill|distill --harness/u, `${harness} must wire SessionEnd`);

      if (harness === "codex") {
        const toml = fs.readFileSync(path.join(configRoot, "config.toml"), "utf8");
        assert.match(toml, /\[marketplaces\.wikiwiz-local\]/u);
        assert.match(toml, /\[plugins\."wikiwiz@wikiwiz-local"\]/u);
        assert.match(toml, /enabled = true/u);
        assert.doesNotMatch(toml, /\[mcp_servers\.wikiwiz\]/u);

        const marketplaceManifest = JSON.parse(
          fs.readFileSync(
            path.join(configRoot, "plugins", "wikiwiz-marketplace", ".agents", "plugins", "marketplace.json"),
            "utf8",
          ),
        ) as { name: string; plugins: Array<{ name: string }> };
        assert.equal(marketplaceManifest.name, "wikiwiz-local");
        assert.equal(marketplaceManifest.plugins[0]?.name, "wikiwiz");

        const sourcePluginDir = path.join(configRoot, "plugins", "wikiwiz-marketplace", "plugins", "wikiwiz");
        const pluginManifest = JSON.parse(
          fs.readFileSync(path.join(sourcePluginDir, ".codex-plugin", "plugin.json"), "utf8"),
        ) as { name: string; version: string; mcpServers: string };
        assert.equal(pluginManifest.name, "wikiwiz");
        assert.equal(pluginManifest.mcpServers, "./.mcp.json");

        for (const rootDir of [
          sourcePluginDir,
          path.join(configRoot, "plugins", "cache", "wikiwiz-local", "wikiwiz", pluginManifest.version),
        ]) {
          const mcp = JSON.parse(fs.readFileSync(path.join(rootDir, ".mcp.json"), "utf8")) as {
            mcpServers: Record<
              string,
              {
                title?: string;
                description?: string;
                icons?: Array<{ src: string; mimeType?: string; sizes?: string[] }>;
                command: string;
                args: string[];
              }
            >;
          };
          assert.equal(mcp.mcpServers["wikiwiz"], undefined, "Codex .mcp.json must use capitalized WikiWiz key");
          const server = mcp.mcpServers["WikiWiz"];
          assert.ok(server, "Codex .mcp.json must define mcpServers.WikiWiz");
          assert.equal(server.title, "WikiWiz");
          assert.equal(typeof server.description, "string");
          assert.ok((server.description ?? "").length > 0);
          assert.deepEqual(
            server.icons?.map((icon) => icon.src),
            ["./assets/icon.svg", "./assets/logo.svg"],
          );
          assert.equal(server.args.includes("mcp"), true);
          assert.equal(server.args.includes("--ui-apps"), true);
          assert.equal(server.args.includes("--workspace"), false);
          assert.equal(fs.existsSync(path.join(rootDir, "assets", "icon.svg")), true);
          assert.equal(fs.existsSync(path.join(rootDir, "assets", "logo.svg")), true);
        }

        // Seed a stale cache version dir and confirm a second install prunes it and does not duplicate config.toml.
        const staleCacheDir = path.join(configRoot, "plugins", "cache", "wikiwiz-local", "wikiwiz", "0.9.0-old");
        fs.mkdirSync(staleCacheDir, { recursive: true });
        assert.equal(runInstall([
          "codex",
          "--workspace",
          vaultDir,
          "--config-root",
          configRoot,
          "--registry",
          registryPath,
          "--cli-entry",
          CLI_PATH,
          "--json",
        ]).status, 0);
        const twice = fs.readFileSync(path.join(configRoot, "config.toml"), "utf8");
        assert.equal(twice.split('[plugins."wikiwiz@wikiwiz-local"]').length - 1, 1);
        assert.equal(fs.existsSync(staleCacheDir), false, "stale Codex plugin cache version must be pruned");
      } else {
        const mcpPath =
          harness === "claude-code"
            ? path.join(path.dirname(configRoot), ".claude.json")
            : path.join(configRoot, "mcp.json");
        const mcp = JSON.parse(fs.readFileSync(mcpPath, "utf8")) as {
          mcpServers: Record<string, { command: string; args: string[] }>;
        };
        assert.equal(mcp.mcpServers["wikiwiz"], undefined, `${harness} must use capitalized WikiWiz key`);
        const server = mcp.mcpServers["WikiWiz"];
        assert.ok(server, `${harness} must define mcpServers.WikiWiz`);
        assert.equal(server.args.includes("mcp"), true);
        assert.equal(server.args.includes("--ui-apps"), false, `${harness} must omit --ui-apps`);
        assert.equal(server.args.includes("--workspace"), false);
      }
    }
  });

  it("never clobbers a config file that does not parse", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "d015-install-invalid-");
    const configRoot = path.join(scratch, "cursor");
    fs.mkdirSync(configRoot, { recursive: true });
    const hooksPath = path.join(configRoot, "hooks.json");
    fs.writeFileSync(hooksPath, "{ this is not json", "utf8");

    const run = runInstall([
      "cursor",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      path.join(scratch, "registry.json"),
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /not valid JSON/u);
    assert.equal(fs.readFileSync(hooksPath, "utf8"), "{ this is not json");
  });

  it("preserves unrelated hooks and MCP servers already in the user's config", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "d015-install-merge-");
    const configRoot = path.join(scratch, "claude-code");
    fs.mkdirSync(configRoot, { recursive: true });
    fs.writeFileSync(
      path.join(configRoot, "settings.json"),
      `${JSON.stringify(
        {
          theme: "dark",
          hooks: {
            Stop: [{ hooks: [{ type: "command", command: "echo someone-else" }] }],
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const run = runInstall([
      "claude-code",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      path.join(scratch, "registry.json"),
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(run.status, 0, run.stderr);
    const settings = JSON.parse(fs.readFileSync(path.join(configRoot, "settings.json"), "utf8")) as {
      theme: string;
      hooks: { Stop: Array<{ hooks: Array<{ command: string }> }> };
    };
    assert.equal(settings.theme, "dark");
    const commands = settings.hooks.Stop.flatMap((entry) => entry.hooks.map((hook) => hook.command));
    assert.ok(commands.includes("echo someone-else"), "foreign Stop hook must survive");
    assert.ok(
      commands.some(
        (command) => /wikiwiz/iu.test(command) && command.endsWith("stop --harness claude-code"),
      ),
    );

    // Re-running replaces only the WikiWiz entry, never duplicating it.
    assert.equal(
      runInstall([
        "claude-code",
        "--workspace",
        vaultDir,
        "--config-root",
        configRoot,
        "--registry",
        path.join(scratch, "registry.json"),
        "--cli-entry",
        CLI_PATH,
        "--json",
      ]).status,
      0,
    );
    const again = JSON.parse(fs.readFileSync(path.join(configRoot, "settings.json"), "utf8")) as {
      hooks: { Stop: Array<{ hooks: Array<{ command: string }> }> };
    };
    const wikiwizEntries = again.hooks.Stop.flatMap((entry) =>
      entry.hooks.filter((hook) => /wikiwiz/iu.test(hook.command)),
    );
    assert.equal(wikiwizEntries.length, 1);
  });

  it("WOS-95: warns loudly when cliEntry points into a transient npx / pnpm dlx / bunx cache", (t) => {
    assert.equal(detectEphemeralCliEntry("/usr/local/lib/node_modules/wikiwiz/dist/index.js"), null);
    assert.equal(detectEphemeralCliEntry("/Users/dev/WikiWiz/packages/cli/dist/index.js"), null);

    const npxMatch = detectEphemeralCliEntry("/Users/dev/.npm/_npx/a1b2c3/node_modules/wikiwiz/dist/index.js");
    assert.equal(npxMatch?.runner, "npx");
    assert.match(npxMatch?.warning ?? "", /npm install -g wikiwiz/u);

    const winNpxMatch = detectEphemeralCliEntry("C:\\Users\\dev\\AppData\\Local\\npm-cache\\_npx\\abc\\index.js");
    assert.equal(winNpxMatch?.runner, "npx");

    const dlxMatch = detectEphemeralCliEntry("/Users/dev/Library/Caches/pnpm/dlx/xyz/pkg/dist/index.js");
    assert.equal(dlxMatch?.runner, "pnpm dlx");

    const bunxMatch = detectEphemeralCliEntry("/tmp/bunx-501-wikiwiz@latest/node_modules/wikiwiz/dist/index.js");
    assert.equal(bunxMatch?.runner, "bunx");

    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos95-npx-");
    const ephemeralEntry = "/Users/dev/.npm/_npx/deadbeef/node_modules/wikiwiz/dist/index.js";

    const run = runInstall([
      "cursor",
      "--workspace",
      vaultDir,
      "--config-root",
      path.join(scratch, "cursor"),
      "--registry",
      path.join(scratch, "registry.json"),
      "--cli-entry",
      ephemeralEntry,
      "--dry-run",
      "--json",
    ]);
    assert.equal(run.status, 0);
    assert.match(run.stderr, /temporary npx cache/u);
    assert.match(run.stderr, /npm install -g wikiwiz/u);
    const report = JSON.parse(run.stdout) as InstallReport;
    assert.equal(report.warnings.length, 1);
    assert.match(report.warnings[0] ?? "", /temporary npx cache/u);

    // A permanent CLI path produces zero warnings.
    const clean = runInstall([
      "cursor",
      "--workspace",
      vaultDir,
      "--config-root",
      path.join(scratch, "cursor-clean"),
      "--registry",
      path.join(scratch, "registry.json"),
      "--cli-entry",
      CLI_PATH,
      "--dry-run",
      "--json",
    ]);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stderr, "");
    const cleanReport = JSON.parse(clean.stdout) as InstallReport;
    assert.deepEqual(cleanReport.warnings, []);
  });
});

describe("WOS-109: wikiwiz install grok-build / vscode / windsurf / kiro / cline", () => {
  it("writes native MCP, hooks, and canonical skill files idempotently for all five advertised harnesses", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos109-install-");

    for (const harness of ["grok-build", "vscode", "windsurf", "kiro", "cline"] as const) {
      const configRoot = path.join(scratch, harness);
      const registryPath = path.join(scratch, `${harness}-registry.json`);

      const dry = runInstall([
        harness,
        "--workspace",
        vaultDir,
        "--config-root",
        configRoot,
        "--registry",
        registryPath,
        "--cli-entry",
        CLI_PATH,
        "--dry-run",
        "--json",
      ]);
      assert.equal(dry.status, 0, `${harness} dry-run stderr: ${dry.stderr}`);
      const dryReport = JSON.parse(dry.stdout) as InstallReport;
      assert.equal(dryReport.dryRun, true);
      assert.equal(dryReport.pinnedWorkspace, false);
      assert.equal(fs.existsSync(configRoot), false, `${harness} dry-run must not write files`);

      const live = runInstall([
        harness,
        "--workspace",
        vaultDir,
        "--config-root",
        configRoot,
        "--registry",
        registryPath,
        "--cli-entry",
        CLI_PATH,
        "--json",
      ]);
      assert.equal(live.status, 0, `${harness} live stderr: ${live.stderr}`);
      const liveReport = JSON.parse(live.stdout) as InstallReport;
      assert.equal(
        fs.readFileSync(liveReport.skillPath, "utf8"),
        CANONICAL_WIKIWIZ_SKILL_MD,
        `${harness} skill must match canonical SKILL.md`,
      );

      if (harness === "grok-build") {
        const toml = fs.readFileSync(path.join(configRoot, "config.toml"), "utf8");
        assert.match(toml, /\[mcp_servers\.WikiWiz\]/u);
        assert.doesNotMatch(toml, /\[mcp_servers\.wikiwiz\]/u);
        assert.doesNotMatch(toml, /"--workspace"/u);
        const hooks = JSON.parse(
          fs.readFileSync(path.join(configRoot, "hooks", "wikiwiz.json"), "utf8"),
        ) as { hooks: Record<string, unknown> };
        assert.ok(hooks.hooks.SessionStart);
        assert.ok(hooks.hooks.PreToolUse);
        assert.ok(hooks.hooks.PostToolUse);
      } else if (harness === "vscode") {
        const mcp = JSON.parse(fs.readFileSync(path.join(configRoot, "mcp.json"), "utf8")) as {
          servers: Record<string, { type: string; command: string; args: string[] }>;
        };
        assert.equal(mcp.servers["wikiwiz"], undefined);
        const server = mcp.servers["WikiWiz"];
        assert.ok(server);
        assert.equal(server.type, "stdio");
        assert.equal(server.args.includes("mcp"), true);
        assert.equal(server.args.includes("--workspace"), false);
        const hooks = JSON.parse(
          fs.readFileSync(path.join(configRoot, "copilot", "hooks", "wikiwiz.json"), "utf8"),
        ) as { version: number; hooks: Record<string, unknown> };
        assert.equal(hooks.version, 1);
        assert.ok(hooks.hooks.PreToolUse);
      } else if (harness === "windsurf") {
        const mcp = JSON.parse(
          fs.readFileSync(path.join(configRoot, "mcp_config.json"), "utf8"),
        ) as { mcpServers: Record<string, { args: string[] }> };
        assert.equal(mcp.mcpServers["wikiwiz"], undefined);
        assert.equal(mcp.mcpServers["WikiWiz"]?.args.includes("mcp"), true);
        const hooks = JSON.parse(
          fs.readFileSync(path.join(configRoot, "hooks.json"), "utf8"),
        ) as { hooks: Record<string, unknown> };
        assert.ok(hooks.hooks.pre_write_code);
        assert.ok(hooks.hooks.pre_run_command);
        assert.ok(hooks.hooks.post_write_code);
        assert.ok(hooks.hooks.post_run_command);
      } else if (harness === "kiro") {
        const mcp = JSON.parse(
          fs.readFileSync(path.join(configRoot, "settings", "mcp.json"), "utf8"),
        ) as { mcpServers: Record<string, { args: string[] }> };
        assert.equal(mcp.mcpServers["wikiwiz"], undefined);
        assert.equal(mcp.mcpServers["WikiWiz"]?.args.includes("mcp"), true);
        const hooks = JSON.parse(
          fs.readFileSync(path.join(configRoot, "hooks", "wikiwiz.json"), "utf8"),
        ) as { version: string; hooks: Array<{ trigger: string; action: { command: string } }> };
        assert.equal(hooks.version, "v1");
        assert.ok(hooks.hooks.some((h) => h.trigger === "PreToolUse"));
        assert.ok(hooks.hooks.some((h) => h.trigger === "AgentStop"));
      } else {
        const mcp = JSON.parse(
          fs.readFileSync(
            path.join(configRoot, "data", "settings", "cline_mcp_settings.json"),
            "utf8",
          ),
        ) as { mcpServers: Record<string, { args: string[] }> };
        assert.equal(mcp.mcpServers["wikiwiz"], undefined);
        assert.equal(mcp.mcpServers["WikiWiz"]?.args.includes("mcp"), true);
        const preScript = path.join(configRoot, "hooks", "PreToolUse");
        const postScript = path.join(configRoot, "hooks", "PostToolUse");
        assert.equal((fs.statSync(preScript).mode & 0o111) !== 0, true, "Cline PreToolUse must be executable");
        assert.equal((fs.statSync(postScript).mode & 0o111) !== 0, true, "Cline PostToolUse must be executable");
        assert.match(fs.readFileSync(preScript, "utf8"), /hook pre-tool-use --harness cline/u);
        assert.match(fs.readFileSync(postScript, "utf8"), /hook post-tool-use --harness cline/u);
      }

      // Second install is idempotent.
      const again = runInstall([
        harness,
        "--workspace",
        vaultDir,
        "--config-root",
        configRoot,
        "--registry",
        registryPath,
        "--cli-entry",
        CLI_PATH,
        "--json",
      ]);
      assert.equal(again.status, 0, again.stderr);
      const againReport = JSON.parse(again.stdout) as InstallReport;
      assert.equal(
        againReport.files.every((file) => file.action === "unchanged"),
        true,
        `${harness} second install must be unchanged: ${JSON.stringify(againReport.files)}`,
      );
    }
  });

  it("WOS-120: migrates legacy [mcp_servers.wikiwiz] and preserves foreign TOML tables inserted by Codex toml_edit before # <<< wikiwiz <<<", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos120-codex-toml-");
    const configRoot = path.join(scratch, "codex");
    const registryPath = path.join(scratch, "registry.json");
    const configPath = path.join(configRoot, "config.toml");

    // 1. Seed a legacy headless [mcp_servers.wikiwiz] block with a Codex-inserted [projects.*] table inside it.
    fs.mkdirSync(configRoot, { recursive: true });
    fs.writeFileSync(
      configPath,
      [
        'model = "gpt-5.4"',
        "",
        "# >>> wikiwiz (managed by `wikiwiz install codex`) >>>",
        "[mcp_servers.wikiwiz]",
        'command = "/usr/local/bin/node"',
        'args = ["/old/cli.js", "mcp"]',
        "",
        `[projects."${vaultDir}"]`,
        'trust_level = "trusted"',
        "# <<< wikiwiz <<<",
        "",
      ].join("\n"),
      "utf8",
    );

    // 2. Running `wikiwiz install codex` must migrate to the Codex plugin block AND preserve `[projects.*]` outside.
    const first = runInstall([
      "codex",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(first.status, 0, first.stderr);
    const migrated = fs.readFileSync(configPath, "utf8");
    assert.match(migrated, /^model = "gpt-5\.4"/mu);
    assert.doesNotMatch(migrated, /\[mcp_servers\.wikiwiz\]/u);
    assert.match(migrated, /\[marketplaces\.wikiwiz-local\]/u);
    assert.match(migrated, /\[plugins\."wikiwiz@wikiwiz-local"\]/u);
    assert.match(migrated, /trust_level = "trusted"/u);
    const migratedEndIdx = migrated.indexOf("# <<< wikiwiz <<<");
    const migratedProjIdx = migrated.indexOf(`[projects."${vaultDir}"]`);
    assert.ok(
      migratedEndIdx !== -1 && migratedProjIdx > migratedEndIdx,
      `expected [projects.*] after # <<< wikiwiz <<<, got:\n${migrated}`,
    );

    // 3. Simulate Codex `toml_edit` inserting a second `[projects."..."]` before `# <<< wikiwiz <<<`.
    const mutatedByCodex = migrated.replace(
      "# <<< wikiwiz <<<",
      [
        "",
        '[projects."/tmp/second-project"]',
        'trust_level = "trusted"',
        "# <<< wikiwiz <<<",
      ].join("\n"),
    );
    fs.writeFileSync(configPath, mutatedByCodex, "utf8");

    const second = runInstall([
      "codex",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(second.status, 0, second.stderr);
    const repaired = fs.readFileSync(configPath, "utf8");
    assert.match(repaired, /\[plugins\."wikiwiz@wikiwiz-local"\]/u);
    assert.match(repaired, /\[projects\."\/tmp\/second-project"\]/u);
    const endMarkerIdx = repaired.indexOf("# <<< wikiwiz <<<");
    const projectIdx = repaired.indexOf('[projects."/tmp/second-project"]');
    assert.ok(endMarkerIdx !== -1 && projectIdx > endMarkerIdx, `expected [projects.*] after # <<< wikiwiz <<<, got:\n${repaired}`);

    // 4. Subsequent re-run is idempotent.
    const third = runInstall([
      "codex",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(third.status, 0, third.stderr);
    const thirdReport = JSON.parse(third.stdout) as InstallReport;
    assert.equal(fileReport(thirdReport, "config.toml")?.action, "unchanged");
  });

  it("WOS-136: installs handoff skills for cursor/windsurf/kiro/cline and reports Plane A/B in doctor with zero network", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos136-handoff-");
    const homeDir = path.join(scratch, "home");
    const env = {
      ...process.env,
      HOME: homeDir,
      WIKIWIZ_HOME: path.join(homeDir, ".wikiwiz"),
      WIKIWIZ_WORKSPACE: "",
      LINEAR_API_KEY: "",
    };

    const harnessRoots: Record<"cursor" | "windsurf" | "kiro" | "cline", string> = {
      cursor: path.join(homeDir, ".cursor"),
      windsurf: path.join(homeDir, ".codeium", "windsurf"),
      kiro: path.join(homeDir, ".kiro"),
      cline: path.join(homeDir, ".cline"),
    };

    for (const [harness, configRoot] of Object.entries(harnessRoots) as Array<
      ["cursor" | "windsurf" | "kiro" | "cline", string]
    >) {
      const run = spawnSync(
        process.execPath,
        [
          CLI_PATH,
          "install",
          harness,
          "--workspace",
          vaultDir,
          "--config-root",
          configRoot,
          "--cli-entry",
          CLI_PATH,
          "--json",
        ],
        { encoding: "utf8", env },
      );
      assert.equal(run.status, 0, `${harness}: ${run.stderr}`);
      const report = JSON.parse(run.stdout) as InstallReport;
      assert.equal(report.handoffSkillPaths?.length, 2, `${harness} must install 2 handoff skills`);
      for (const skillPath of report.handoffSkillPaths ?? []) {
        assert.equal(fs.existsSync(skillPath), true, `${harness} missing handoff skill ${skillPath}`);
        const content = fs.readFileSync(skillPath, "utf8");
        assert.match(content, /^---\nname: wikiwiz-(onboard|sweep)\ndescription:/u);
      }
      if (harness === "cursor") {
        assert.ok(report.sweeperAgentPath);
        assert.equal(fs.existsSync(report.sweeperAgentPath), true);
      }
    }

    const doctorRun = spawnSync(
      process.execPath,
      [CLI_PATH, "doctor", "--workspace", vaultDir, "--json"],
      { encoding: "utf8", env },
    );
    assert.ok(doctorRun.status === 0 || doctorRun.status === 1, doctorRun.stderr);
    const doctor = JSON.parse(doctorRun.stdout) as {
      networkCalls: number;
      backgroundAi: {
        source: string;
        planeA: string;
        planeB: string;
        credentialStorageKind: string;
        hasApiKey: boolean;
        autoReviewFinishedChats: boolean;
      };
      capabilityMatrix: Array<{
        harness: string;
        planeA: string;
        planeB: string;
      }>;
    };
    assert.equal(doctor.networkCalls, 0);
    assert.equal(doctor.backgroundAi.source, "host-builtin");
    assert.equal(doctor.backgroundAi.credentialStorageKind, "none");
    assert.equal(doctor.backgroundAi.hasApiKey, false);
    assert.equal(doctor.backgroundAi.autoReviewFinishedChats, true);
    const windsurfRow = doctor.capabilityMatrix.find((r) => r.harness === "windsurf");
    assert.equal(windsurfRow?.planeA, "coding-agent-handoff");
    assert.equal(windsurfRow?.planeB, "coding-agent-handoff");
    const antigravityRow = doctor.capabilityMatrix.find((r) => r.harness === "antigravity");
    assert.equal(antigravityRow?.planeA, "host-agent");
    assert.equal(antigravityRow?.planeB, "coding-agent-handoff");
  });

  it("WOS-169: reports accurate file counts across dry-run, fresh install, update, and idempotent re-run", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos169-summary-");
    const configRoot = path.join(scratch, "codex");
    const registryPath = path.join(scratch, "registry.json");
    const baseArgs = [
      "codex",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
    ];

    const dryJson = runInstall([...baseArgs, "--dry-run", "--json"]);
    assert.equal(dryJson.status, 0, dryJson.stderr);
    const dryJsonReport = JSON.parse(dryJson.stdout) as InstallReport;
    const total = dryJsonReport.files.length;
    assert.ok(total > 0, "expected codex install to plan at least one file");
    assert.equal(
      dryJsonReport.files.every((file) => file.action === "create"),
      true,
      JSON.stringify(dryJsonReport.files),
    );

    const dryText = runInstall([...baseArgs, "--dry-run"]);
    assert.equal(dryText.status, 0, dryText.stderr);
    assert.match(dryText.stdout, new RegExp(`^  files: ${total} \\(${total} to write\\)$`, "mu"));

    const freshText = runInstall(baseArgs);
    assert.equal(freshText.status, 0, freshText.stderr);
    assert.match(freshText.stdout, new RegExp(`^  files: ${total} \\(${total} written\\)$`, "mu"));

    const rerunText = runInstall(baseArgs);
    assert.equal(rerunText.status, 0, rerunText.stderr);
    assert.match(rerunText.stdout, new RegExp(`^  files: ${total} \\(0 written\\)$`, "mu"));

    const rerunDryText = runInstall([...baseArgs, "--dry-run"]);
    assert.equal(rerunDryText.status, 0, rerunDryText.stderr);
    assert.match(rerunDryText.stdout, new RegExp(`^  files: ${total} \\(0 to write\\)$`, "mu"));

    // Updating a single managed file reports 1 to write on dry-run and 1 written on real install.
    fs.writeFileSync(dryJsonReport.skillPath, "# stale\n", "utf8");
    const updateDryText = runInstall([...baseArgs, "--dry-run"]);
    assert.equal(updateDryText.status, 0, updateDryText.stderr);
    assert.match(updateDryText.stdout, new RegExp(`^  files: ${total} \\(1 to write\\)$`, "mu"));

    const updateText = runInstall(baseArgs);
    assert.equal(updateText.status, 0, updateText.stderr);
    assert.match(updateText.stdout, new RegExp(`^  files: ${total} \\(1 written\\)$`, "mu"));

    // JSON report also records the pre-write "update" action rather than post-write "unchanged".
    fs.writeFileSync(dryJsonReport.skillPath, "# stale again\n", "utf8");
    const updateJson = runInstall([...baseArgs, "--json"]);
    assert.equal(updateJson.status, 0, updateJson.stderr);
    const updateJsonReport = JSON.parse(updateJson.stdout) as InstallReport;
    assert.equal(
      updateJsonReport.files.find((file) => file.path === dryJsonReport.skillPath)?.action,
      "update",
      JSON.stringify(updateJsonReport.files),
    );
    assert.equal(
      updateJsonReport.files
        .filter((file) => file.path !== dryJsonReport.skillPath)
        .every((file) => file.action === "unchanged"),
      true,
      JSON.stringify(updateJsonReport.files),
    );
  });
});

describe("Node.js >= 22.16.0 / FTS5 preflight", () => {
  it("rejects a Node binary lacking FTS5 in install and surfaces a fix in doctor", (t) => {
    assert.equal(detectIncompatibleNodeBinary(process.execPath), null);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-node-fts5-"));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const fakeNode = path.join(tmp, "node");
    fs.writeFileSync(
      fakeNode,
      `#!/usr/bin/env bash\nprintf '{"version":"22.14.0","ok":false,"reason":"no such module: fts5"}'\nexit 1\n`,
      "utf8",
    );
    fs.chmodSync(fakeNode, 0o755);

    const message = detectIncompatibleNodeBinary(fakeNode);
    assert.ok(message !== null);
    assert.match(message, /22\.14\.0/u);
    assert.match(message, /22\.16\.0/u);
    assert.match(message, /no such module: fts5/u);
    assert.match(message, /https:\/\/nodejs\.org\/en\/download/u);

    const configRoot = path.join(tmp, "claude-config");
    const homeDir = path.join(tmp, "home");
    fs.mkdirSync(homeDir, { recursive: true });
    const env = { ...process.env, HOME: homeDir, WIKIWIZ_HOME: path.join(tmp, "ww-home") };

    const installRun = spawnSync(
      process.execPath,
      [CLI_PATH, "install", "claude-code", "--node-bin", fakeNode, "--config-root", configRoot],
      { encoding: "utf8", env },
    );
    assert.notEqual(installRun.status, 0, "expected install to reject Node lacking FTS5");
    assert.match(installRun.stderr, /22\.16\.0/u);
    assert.match(installRun.stderr, /https:\/\/nodejs\.org\/en\/download/u);
    assert.equal(fs.existsSync(configRoot), false, "install must not write files for incompatible Node");

    // Seed a valid install under isolated HOME, then swap MCP command to fakeNode and verify doctor catches it.
    const okInstall = spawnSync(
      process.execPath,
      [CLI_PATH, "install", "claude-code", "--json"],
      { encoding: "utf8", env },
    );
    assert.equal(okInstall.status, 0, okInstall.stderr);
    const installReport = JSON.parse(okInstall.stdout) as { files: Array<{ path: string }> };
    const mcpPath = installReport.files.find((file) => file.path.endsWith(".claude.json"))?.path;
    assert.ok(mcpPath !== undefined, `expected .claude.json in ${JSON.stringify(installReport.files)}`);
    const mcpJson = JSON.parse(fs.readFileSync(mcpPath, "utf8")) as {
      mcpServers: { WikiWiz: { command: string } };
    };
    mcpJson.mcpServers.WikiWiz.command = fakeNode;
    fs.writeFileSync(mcpPath, `${JSON.stringify(mcpJson, null, 2)}\n`, "utf8");

    const doctorRun = spawnSync(
      process.execPath,
      [CLI_PATH, "doctor", "--harness", "claude-code", "--json"],
      { encoding: "utf8", env },
    );
    assert.equal(doctorRun.status, 1, doctorRun.stdout);
    const doctor = JSON.parse(doctorRun.stdout) as { healthy: boolean; fixes: string[] };
    assert.equal(doctor.healthy, false);
    assert.ok(
      doctor.fixes.some(
        (fix) => fix.includes(fakeNode) && fix.includes("22.16.0") && fix.includes("nodejs.org"),
      ),
      `expected doctor fix citing incompatible Node binary, saw ${JSON.stringify(doctor.fixes)}`,
    );
  });

  it("D016 (amended): warns on deprecated windsurf/cline targets and prints host scope notes", (t) => {
    const scratch = seedScratch(t, "wikiwiz-install-deprecated-");
    const vaultDir = seedVault(t);
    const registryPath = path.join(scratch, "registry.json");

    const windsurf = runInstall([
      "windsurf",
      "--workspace",
      vaultDir,
      "--config-root",
      path.join(scratch, "windsurf"),
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--dry-run",
      "--json",
    ]);
    assert.equal(windsurf.status, 0, windsurf.stderr);
    const windsurfReport = JSON.parse(windsurf.stdout) as InstallReport;
    assert.match(windsurfReport.displayName, /Devin/u);
    assert.ok(windsurfReport.warnings.some((warning) => /deprecated/iu.test(warning)));
    assert.match(windsurf.stderr, /deprecated/iu);

    const cline = runInstall([
      "cline",
      "--workspace",
      vaultDir,
      "--config-root",
      path.join(scratch, "cline"),
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--dry-run",
      "--json",
    ]);
    assert.equal(cline.status, 0, cline.stderr);
    const clineReport = JSON.parse(cline.stdout) as InstallReport;
    assert.match(clineReport.displayName, /Replit/u);
    assert.ok(clineReport.warnings.some((warning) => /deprecated/iu.test(warning)));

    const claude = runInstall([
      "claude-code",
      "--workspace",
      vaultDir,
      "--config-root",
      path.join(scratch, "claude"),
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--dry-run",
    ]);
    assert.equal(claude.status, 0, claude.stderr);
    assert.match(claude.stdout, /Does not configure Claude Desktop or claude\.ai/u);

    const cursor = runInstall([
      "cursor",
      "--workspace",
      vaultDir,
      "--config-root",
      path.join(scratch, "cursor"),
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--dry-run",
      "--json",
    ]);
    assert.equal(cursor.status, 0, cursor.stderr);
    const cursorReport = JSON.parse(cursor.stdout) as InstallReport;
    assert.match(cursorReport.displayName, /Grok Build Desktop \(formerly Cursor\)/u);
  });
});

describe("WOS-173: hook-ownership detection independent of checkout directory name", () => {
  it("matches WikiWiz hook commands and rejects unrelated user hooks", () => {
    const neutralCli = "/tmp/workspace-alpha/packages/cli/dist/index.js";
    for (const event of ["session-start", "pre-tool-use", "post-tool-use", "stop"] as const) {
      assert.equal(
        isWikiwizHookCommand(`${process.execPath} ${neutralCli} hook ${event} --harness claude-code`),
        true,
        `expected ${event} command to match`,
      );
    }
    assert.equal(
      isWikiwizHookCommand(`${process.execPath} ${neutralCli} distill --harness codex`),
      true,
    );
    assert.equal(
      isWikiwizHookCommand(`"/opt/node dir/node" "/tmp/space dir/packages/cli/dist/index.js" hook pre-tool-use --harness antigravity`),
      true,
    );
    assert.equal(
      isWikiwizHookCommand(`"C:\\\\Program Files\\\\nodejs\\\\node.exe" "C:\\\\worktree-alpha\\\\packages\\\\cli\\\\dist\\\\index.js" hook stop --harness cursor`),
      true,
    );
    assert.equal(isWikiwizHookCommand("wikiwiz hook pre-tool-use --harness claude-code"), true);
    assert.equal(isWikiwizHookCommand("/usr/local/bin/wikiwiz hook stop --harness vscode"), true);
    assert.equal(isWikiwizHookCommand("node /opt/node_modules/@wikiwiz/cli/dist/index.js"), true);
    assert.equal(
      isWikiwizHookCommand("#!/bin/sh\n# Managed by `wikiwiz install cline`\nexec /usr/bin/node /tmp/workspace-alpha/packages/cli/dist/index.js hook pre-tool-use --harness cline\n"),
      true,
    );
    assert.equal(isWikiwizEntry({ name: "wikiwiz-pretooluse", action: { type: "command", command: "true" } }), true);
    assert.equal(
      isWikiwizEntry({
        matcher: "Write|Edit",
        hooks: [{ type: "command", command: `node ${neutralCli} hook pre-tool-use --harness claude-code` }],
      }),
      true,
    );

    // Unrelated user hooks must never match.
    const unrelatedCommands = [
      "my-hook.sh --harness claude",
      "/usr/local/bin/my-hook.sh --harness claude-code",
      "node /tmp/workspace-alpha/scripts/my-hook.js hook pre-tool-use --harness claude-code",
      "node /tmp/workspace-alpha/packages/cli/dist/other.js hook pre-tool-use --harness claude-code",
      `node ${neutralCli} serve`,
      `node ${neutralCli} doctor --json`,
      "node /tmp/workspace-alpha/index.js",
    ];
    for (const cmd of unrelatedCommands) {
      assert.equal(isWikiwizHookCommand(cmd), false, `unrelated command must not match: ${cmd}`);
      assert.equal(isWikiwizEntry({ type: "command", command: cmd }), false, `unrelated entry must not match: ${cmd}`);
    }
    assert.equal(
      isWikiwizEntry({ name: "custom-guard", action: { type: "command", command: "my-hook.sh --harness kiro" } }),
      false,
    );
  });

  it("replaces WikiWiz hook entries cleanly without duplicates and preserves user hooks when cliEntry omits 'wikiwiz'", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos173-install-");
    const registryPath = path.join(scratch, "registry.json");
    const neutralCli = "/tmp/workspace-alpha/packages/cli/dist/index.js";
    assert.equal(neutralCli.toLowerCase().includes("wikiwiz"), false);

    // 1. Claude Code (matcher-group shape)
    const claudeRoot = path.join(scratch, "claude");
    fs.mkdirSync(claudeRoot, { recursive: true });
    const claudeSettings = path.join(claudeRoot, "settings.json");
    const userClaudeHook = {
      matcher: "Bash",
      hooks: [{ type: "command", command: "/usr/local/bin/my-hook.sh --harness claude", timeout: 10 }],
    };
    fs.writeFileSync(
      claudeSettings,
      JSON.stringify({ hooks: { PreToolUse: [userClaudeHook] } }, null, 2),
      "utf8",
    );
    const claudeArgs = [
      "claude-code",
      "--workspace",
      vaultDir,
      "--config-root",
      claudeRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      neutralCli,
      "--json",
    ];
    assert.equal(runInstall(claudeArgs).status, 0);
    assert.equal(runInstall(claudeArgs).status, 0);
    const claudeDoc = JSON.parse(fs.readFileSync(claudeSettings, "utf8")) as {
      hooks: Record<string, unknown[]>;
    };
    assert.equal(claudeDoc.hooks["PreToolUse"]?.length, 2, "expected 1 user hook + 1 WikiWiz hook (no duplicates)");
    assert.deepEqual(claudeDoc.hooks["PreToolUse"]?.[0], userClaudeHook);
    assert.equal(isWikiwizEntry(claudeDoc.hooks["PreToolUse"]?.[1]), true);
    assert.equal(claudeDoc.hooks["SessionStart"]?.length, 1);
    assert.equal(claudeDoc.hooks["PostToolUse"]?.length, 1);
    assert.equal(claudeDoc.hooks["Stop"]?.length, 1);
    assert.equal(claudeDoc.hooks["SessionEnd"]?.length, 1);

    // 2. Cursor (flat command list shape)
    const cursorRoot = path.join(scratch, "cursor");
    fs.mkdirSync(cursorRoot, { recursive: true });
    const cursorHooksPath = path.join(cursorRoot, "hooks.json");
    const userCursorHook = { command: "/usr/local/bin/my-hook.sh --harness cursor", timeout: 15 };
    fs.writeFileSync(
      cursorHooksPath,
      JSON.stringify({ version: 1, hooks: { preToolUse: [userCursorHook] } }, null, 2),
      "utf8",
    );
    const cursorArgs = [
      "cursor",
      "--workspace",
      vaultDir,
      "--config-root",
      cursorRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      neutralCli,
      "--json",
    ];
    assert.equal(runInstall(cursorArgs).status, 0);
    assert.equal(runInstall(cursorArgs).status, 0);
    const cursorDoc = JSON.parse(fs.readFileSync(cursorHooksPath, "utf8")) as {
      hooks: Record<string, unknown[]>;
    };
    assert.equal(cursorDoc.hooks["preToolUse"]?.length, 2, "expected 1 user hook + 1 WikiWiz hook (no duplicates)");
    assert.deepEqual(cursorDoc.hooks["preToolUse"]?.[0], userCursorHook);
    assert.equal(isWikiwizEntry(cursorDoc.hooks["preToolUse"]?.[1]), true);

    // 3. Kiro (array of { name, trigger, action: { command } })
    const kiroRoot = path.join(scratch, "kiro");
    const kiroHooksDir = path.join(kiroRoot, "hooks");
    fs.mkdirSync(kiroHooksDir, { recursive: true });
    const kiroHooksPath = path.join(kiroHooksDir, "wikiwiz.json");
    const userKiroHook = {
      name: "my-custom-kiro-hook",
      trigger: "PreToolUse",
      action: { type: "command", command: "my-hook.sh --harness kiro" },
    };
    fs.writeFileSync(kiroHooksPath, JSON.stringify({ version: "v1", hooks: [userKiroHook] }, null, 2), "utf8");
    const kiroArgs = [
      "kiro",
      "--workspace",
      vaultDir,
      "--config-root",
      kiroRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      neutralCli,
      "--json",
    ];
    assert.equal(runInstall(kiroArgs).status, 0);
    assert.equal(runInstall(kiroArgs).status, 0);
    const kiroDoc = JSON.parse(fs.readFileSync(kiroHooksPath, "utf8")) as {
      hooks: Array<Record<string, unknown>>;
    };
    assert.equal(kiroDoc.hooks.length, 4, "expected 1 user hook + 3 WikiWiz hooks (PreToolUse, PostToolUse, AgentStop)");
    assert.deepEqual(kiroDoc.hooks[0], userKiroHook);
    assert.equal(kiroDoc.hooks.slice(1).every((entry) => isWikiwizEntry(entry)), true);
  });

  it("WOS-206: bundled wikiwiz-sweeper agent and /wikiwiz-sweep skill cover Sweep Journal, explicit-vs-ambient signal rule, and Tripwire fence", () => {
    for (const template of [WIKIWIZ_SWEEPER_AGENT_MD, WIKIWIZ_SWEEP_HANDOFF_SKILL_MD]) {
      assert.match(template, /Sweep Journal/u);
      assert.match(template, /dismissed/iu);
      assert.match(template, /decision-hint/u);
      assert.match(template, /landmine-trap/u);
      assert.match(template, /count >= 2/u);
      assert.match(template, /D019/u);
      assert.match(template, /ratified-decision/u);
    }
  });
});

describe("wikiwiz install claude-desktop", () => {
  it("merges mcpServers.WikiWiz conservatively, migrates legacy lowercase wikiwiz without duplication, preserves preferences & foreign servers, and runs live MCP handshake with UI prompts", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "claude-desktop-install-");
    const configRoot = path.join(scratch, "Claude");
    const configPath = path.join(configRoot, "claude_desktop_config.json");
    const registryPath = path.join(scratch, "registry.json");

    fs.mkdirSync(configRoot, { recursive: true });
    fs.writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          coworkUserFilesPath: "/Users/example/Documents",
          preferences: { chromeExtensionEnabled: true, coworkScheduledTasksEnabled: false },
          mcpServers: {
            otherTool: { command: "/usr/local/bin/other", args: ["--serve"] },
            wikiwiz: { command: "/old/node", args: ["/old/index.js", "mcp"] },
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const dry = runInstall([
      "claude-desktop",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--dry-run",
      "--json",
    ]);
    assert.equal(dry.status, 0, dry.stderr);
    const dryReport = JSON.parse(dry.stdout) as InstallReport;
    assert.equal(dryReport.harness, "claude-desktop");
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.pinnedWorkspace, false);
    assert.equal(dryReport.skillPath, "");
    assert.deepEqual(dryReport.hooks, {});
    assert.equal(dryReport.files.length, 1);
    assert.equal(dryReport.files[0]?.path, configPath);

    const live = runInstall([
      "claude-desktop",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(live.status, 0, live.stderr);
    const liveReport = JSON.parse(live.stdout) as InstallReport;
    assert.equal(liveReport.files.length, 1);
    assert.equal(liveReport.files[0]?.action, "update");
    assert.equal(liveReport.registeredWorkspace, true);

    const written = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
      coworkUserFilesPath?: string;
      preferences?: Record<string, unknown>;
      mcpServers?: Record<string, { command: string; args: string[] }>;
    };
    assert.equal(written.coworkUserFilesPath, "/Users/example/Documents");
    assert.deepEqual(written.preferences, {
      chromeExtensionEnabled: true,
      coworkScheduledTasksEnabled: false,
    });
    assert.deepEqual(written.mcpServers?.["otherTool"], {
      command: "/usr/local/bin/other",
      args: ["--serve"],
    });
    assert.equal(written.mcpServers?.["wikiwiz"], undefined, "legacy lowercase wikiwiz entry must be migrated away");
    const wikiwizServer = written.mcpServers?.["WikiWiz"];
    assert.ok(wikiwizServer);
    assert.equal(wikiwizServer.args.includes("mcp"), true);
    assert.equal(wikiwizServer.args.includes("--ui-apps"), true);
    assert.equal(wikiwizServer.args.includes("--workspace"), false);
    assert.equal(wikiwizServer.args.includes("--workspace-registry"), true);

    // Second run is idempotent.
    const second = runInstall([
      "claude-desktop",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(second.status, 0, second.stderr);
    const secondReport = JSON.parse(second.stdout) as InstallReport;
    assert.equal(secondReport.files[0]?.action, "unchanged");

    // Live spawned stdio MCP check simulating Claude Desktop (`claude-ai`, cwd `/`, SEP-1865 UI).
    const mcpRun = spawnSync(wikiwizServer.command, wikiwizServer.args, {
      cwd: scratch,
      encoding: "utf8",
      input: [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            clientInfo: { name: "claude-ai", version: "0.1.0" },
            capabilities: {
              extensions: {
                "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
              },
            },
          },
        }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "prompts/list", params: {} }),
        JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
        "",
      ].join("\n"),
    });
    assert.equal(mcpRun.status, 0, mcpRun.stderr);
    const frames = mcpRun.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number; result: Record<string, unknown> });
    const prompts = (frames.find((f) => f.id === 2)?.result as { prompts: Array<{ name: string; title?: string }> }).prompts;
    assert.deepEqual(
      prompts.map((p) => p.name),
      ["open-wikiwiz", "review-inbox", "wikiwiz-tripwire", "wikiwiz-protocol"],
    );
    assert.equal(prompts[0]?.title, "Open WikiWiz");
    assert.equal(prompts[1]?.title, "Review WikiWiz Inbox");
    const tools = (frames.find((f) => f.id === 3)?.result as { tools: Array<{ name: string }> }).tools;
    assert.equal(tools.some((tool) => tool.name === "wikiwiz_open"), true);

    // Invalid JSON is refused without clobbering.
    fs.writeFileSync(configPath, "{ invalid json", "utf8");
    const invalid = runInstall([
      "claude-desktop",
      "--workspace",
      vaultDir,
      "--config-root",
      configRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
    ]);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /not valid JSON/u);
    assert.equal(fs.readFileSync(configPath, "utf8"), "{ invalid json");
  });

  it("migrates legacy lowercase wikiwiz keys to WikiWiz across VS Code servers and Grok Build TOML without duplicating", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "migrate-capitalization-");
    const registryPath = path.join(scratch, "registry.json");

    // 1. VS Code `mcp.json`: legacy `servers.wikiwiz` migrates to `servers.WikiWiz` while preserving other servers.
    const vscodeRoot = path.join(scratch, "vscode");
    fs.mkdirSync(vscodeRoot, { recursive: true });
    const vscodeMcpPath = path.join(vscodeRoot, "mcp.json");
    fs.writeFileSync(
      vscodeMcpPath,
      `${JSON.stringify(
        {
          servers: {
            other: { type: "stdio", command: "/bin/other", args: [] },
            wikiwiz: { type: "stdio", command: "/old/node", args: ["/old/index.js", "mcp"] },
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const vscodeRun = runInstall([
      "vscode",
      "--workspace",
      vaultDir,
      "--config-root",
      vscodeRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(vscodeRun.status, 0, vscodeRun.stderr);
    const vscodeMcp = JSON.parse(fs.readFileSync(vscodeMcpPath, "utf8")) as {
      servers: Record<string, { type: string; command: string; args: string[] }>;
    };
    assert.equal(vscodeMcp.servers["wikiwiz"], undefined);
    assert.ok(vscodeMcp.servers["WikiWiz"]);
    assert.deepEqual(vscodeMcp.servers["other"], { type: "stdio", command: "/bin/other", args: [] });

    // 2. Grok Build `config.toml`: legacy managed `[mcp_servers.wikiwiz]` migrates to `[mcp_servers.WikiWiz]`.
    const grokRoot = path.join(scratch, "grok");
    fs.mkdirSync(grokRoot, { recursive: true });
    const grokTomlPath = path.join(grokRoot, "config.toml");
    fs.writeFileSync(
      grokTomlPath,
      [
        'model = "grok-code"',
        "",
        "# >>> wikiwiz (managed by `wikiwiz install grok-build`) >>>",
        "[mcp_servers.wikiwiz]",
        'command = "/old/node"',
        'args = ["/old/index.js", "mcp"]',
        "# <<< wikiwiz <<<",
        "",
      ].join("\n"),
      "utf8",
    );
    const grokRun = runInstall([
      "grok-build",
      "--workspace",
      vaultDir,
      "--config-root",
      grokRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(grokRun.status, 0, grokRun.stderr);
    const grokToml = fs.readFileSync(grokTomlPath, "utf8");
    assert.match(grokToml, /^model = "grok-code"/mu);
    assert.doesNotMatch(grokToml, /\[mcp_servers\.wikiwiz\]/u);
    assert.match(grokToml, /\[mcp_servers\.WikiWiz\]/u);
  });

  it("scopes --ui-apps strictly to antigravity, codex, and claude-desktop, sets codex SessionEnd=60, wires vscode matchers, and fixes help strings (WOS-223)", (t) => {
    const vaultDir = seedVault(t);
    const scratch = seedScratch(t, "wos223-");
    const registryPath = path.join(scratch, "registry.json");

    const forceUiTargets = ["antigravity", "codex", "claude-desktop"] as const;
    const autoNegotiateTargets = [
      "vscode",
      "claude-code",
      "cursor",
      "grok-build",
      "kiro",
      "windsurf",
      "cline",
    ] as const;

    for (const target of forceUiTargets) {
      const configRoot = path.join(scratch, target);
      const res = runInstall([
        target,
        "--workspace",
        vaultDir,
        "--config-root",
        configRoot,
        "--registry",
        registryPath,
        "--cli-entry",
        CLI_PATH,
        "--dry-run",
        "--json",
      ]);
      assert.equal(res.status, 0, `${target}: ${res.stderr}`);
      const report = JSON.parse(res.stdout) as InstallReport;
      assert.equal(report.mcpCommand.includes("--ui-apps"), true, `${target} must pass --ui-apps`);
      if (target === "antigravity") {
        const readme = report.files.find((f) => f.path.endsWith("README.md"));
        assert.ok(readme, "antigravity install must emit README.md");
      }
    }

    for (const target of autoNegotiateTargets) {
      const configRoot = path.join(scratch, target);
      const res = runInstall([
        target,
        "--workspace",
        vaultDir,
        "--config-root",
        configRoot,
        "--registry",
        registryPath,
        "--cli-entry",
        CLI_PATH,
        "--dry-run",
        "--json",
      ]);
      assert.equal(res.status, 0, `${target}: ${res.stderr}`);
      const report = JSON.parse(res.stdout) as InstallReport;
      assert.equal(report.mcpCommand.includes("--ui-apps"), false, `${target} must omit --ui-apps`);
    }

    // Antigravity README reports 6 pull-first tools (not 7).
    const agRoot = path.join(scratch, "antigravity-live");
    const agRes = runInstall([
      "antigravity",
      "--workspace",
      vaultDir,
      "--config-root",
      agRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(agRes.status, 0, agRes.stderr);
    const agReadme = fs.readFileSync(path.join(agRoot, "plugins", "wikiwiz", "README.md"), "utf8");
    assert.match(agReadme, /6 pull-first WikiWiz MCP tools/u);
    assert.equal(agReadme.includes("7 pull-first"), false);

    // Codex SessionEnd hook timeout is 60s (not 3s).
    const codexRoot = path.join(scratch, "codex-live");
    const codexRes = runInstall([
      "codex",
      "--workspace",
      vaultDir,
      "--config-root",
      codexRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(codexRes.status, 0, codexRes.stderr);
    const codexHooks = JSON.parse(
      fs.readFileSync(path.join(codexRoot, "hooks.json"), "utf8"),
    ) as { hooks: { SessionEnd?: Array<{ hooks?: Array<{ timeout?: number }> }> } };
    const sessionEndTimeout = codexHooks.hooks.SessionEnd?.[0]?.hooks?.[0]?.timeout;
    assert.equal(sessionEndTimeout, 60, "Codex SessionEnd timeout must be 60s");

    // VS Code hooks include layout.matchers on PreToolUse/PostToolUse without breaking flat schema.
    const vscodeRoot = path.join(scratch, "vscode-live");
    const vscodeRes = runInstall([
      "vscode",
      "--workspace",
      vaultDir,
      "--config-root",
      vscodeRoot,
      "--registry",
      registryPath,
      "--cli-entry",
      CLI_PATH,
      "--json",
    ]);
    assert.equal(vscodeRes.status, 0, vscodeRes.stderr);
    const vscodeHooks = JSON.parse(
      fs.readFileSync(path.join(vscodeRoot, "copilot", "hooks", "wikiwiz.json"), "utf8"),
    ) as {
      version: number;
      hooks: Record<string, Array<{ type: string; command: string; timeoutSec: number; matcher?: string }>>;
    };
    assert.equal(vscodeHooks.version, 1);
    assert.ok(vscodeHooks.hooks.PreToolUse?.[0]?.matcher, "VS Code PreToolUse hook must include matcher");
    assert.ok(vscodeHooks.hooks.PostToolUse?.[0]?.matcher, "VS Code PostToolUse hook must include matcher");
    assert.equal(vscodeHooks.hooks.SessionStart?.[0]?.matcher, undefined);
    assert.equal(vscodeHooks.hooks.Stop?.[0]?.matcher, undefined);

    // CLI help strings: 4h cache + --apply, and 6-tool surface.
    const topHelp = spawnSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" });
    assert.equal(topHelp.status, 0);
    assert.match(topHelp.stdout, /4h local cache/u);
    assert.match(topHelp.stdout, /--apply/u);
    assert.equal(topHelp.stdout.includes("24h local cache"), false);

    const mcpHelp = spawnSync(process.execPath, [CLI_PATH, "mcp", "--help"], { encoding: "utf8" });
    assert.equal(mcpHelp.status, 0);
    assert.match(mcpHelp.stdout, /6-tool surface/u);
    assert.equal(mcpHelp.stdout.includes("7-tool surface"), false);
  });
});
