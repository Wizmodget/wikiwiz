/**
 * Per-harness user-scope layout for `wikiwiz install <target>` and `wikiwiz doctor` (`D015`).
 *
 * One table, two consumers, so the installer can never wire an event the doctor does not look for (or
 * vice versa). Everything here is a *path + format* fact about a harness's own configuration; the
 * wire payloads themselves live in `hook-output.ts`.
 *
 * The layouts follow each host's documented user scope:
 *
 * | Harness        | MCP config                   | Hooks config              | Skill                              |
 * | -------------- | ---------------------------- | ------------------------- | ---------------------------------- |
 * | `antigravity`  | `plugins/wikiwiz/mcp_config.json` | `plugins/wikiwiz/hooks.json` | `plugins/wikiwiz/skills/wikiwiz/SKILL.md` |
 * | `claude-code`  | `~/.claude.json`             | `~/.claude/settings.json` | `~/.claude/skills/wikiwiz/SKILL.md` |
 * | `cursor`       | `~/.cursor/mcp.json`         | `~/.cursor/hooks.json`    | `~/.cursor/skills/wikiwiz/SKILL.md` |
 * | `codex`        | `~/.codex/config.toml`       | `~/.codex/hooks.json`     | `~/.codex/skills/wikiwiz/SKILL.md` |
 *
 * Codex is the only TOML target, and it is the only file this module ever *appends* to instead of
 * rewriting: `~/.codex/config.toml` carries the user's own model, sandbox, and approval settings.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { InstallTarget } from "./args.js";

/** Canonical hook events WikiWiz wires, independent of a harness's native spelling (`D015`). */
export const CANONICAL_HOOK_EVENTS = [
  "SessionStart",
  "PreToolUse",
  "PostToolUse",
  "Stop",
  "SessionEnd",
] as const;

export type CanonicalHookEvent = (typeof CANONICAL_HOOK_EVENTS)[number];

/** Which `wikiwiz hook` subcommand (or out-of-band command) a canonical event runs. */
export function hookCommandEvent(event: CanonicalHookEvent): string | null {
  switch (event) {
    case "SessionStart":
      return "session-start";
    case "PreToolUse":
      return "pre-tool-use";
    case "PostToolUse":
      return "post-tool-use";
    case "Stop":
      return "stop";
    case "SessionEnd":
      return null;
  }
}

/** Tool names each harness uses for a mutation, as a `matcher` regex (`null` = every tool). */
const EDIT_TOOL_MATCHER_ANTIGRAVITY =
  "write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|run_command|call_mcp_tool|mcp_.*";
const EDIT_TOOL_MATCHER_CLAUDE = "Write|Edit|MultiEdit|NotebookEdit|Bash|bash|mcp__.*";
const EDIT_TOOL_MATCHER_CURSOR =
  "Write|Edit|StrReplace|MultiEdit|NotebookEdit|Delete|Shell|Bash|MCP|mcp__.*";
const EDIT_TOOL_MATCHER_CODEX = "apply_patch|Edit|Write|Bash|shell|shell_command|exec_command|mcp__.*";
const EDIT_TOOL_MATCHER_GROK_BUILD =
  "Write|Edit|MultiEdit|NotebookEdit|apply_patch|str_replace_editor|Bash|bash|shell|mcp__.*";
const EDIT_TOOL_MATCHER_VSCODE =
  "replace_string_in_file|multi_replace_string_in_file|create_file|edit_notebook_file|run_in_terminal|Write|Edit|Bash|mcp__.*";
const EDIT_TOOL_MATCHER_KIRO =
  "fs_write|str_replace|write_file|edit_file|execute_bash|shell|bash|mcp__.*";

/** Wire format used for each harness's MCP configuration file. */
export type HarnessMcpConfigFormat = "json" | "toml" | "vscode-servers";

/** Wire format used for each harness's lifecycle hooks configuration. */
export type HarnessHooksConfigFormat =
  | "antigravity"
  | "claude-groups"
  | "cursor"
  | "vscode-hooks"
  | "windsurf"
  | "kiro"
  | "cline-scripts"
  | "none";

/** One harness's native wiring: path, format, native event names, and hook timeouts. */
export interface HarnessTargetLayout {
  readonly harness: InstallTarget;
  readonly displayName: string;
  /** Transcript-adapter id that reads this harness's sessions (`@wikiwiz/core`), if available. */
  readonly transcriptHarnessId?: "antigravity" | "claude-code" | "cursor" | "codex";
  /** Root of the harness's user-scope configuration. */
  readonly configRoot: string;
  /** Absolute MCP configuration file. */
  readonly mcpConfigPath: string;
  readonly mcpConfigFormat: HarnessMcpConfigFormat;
  /** Absolute hooks configuration file (or primary hook script path for `cline-scripts`). */
  readonly hooksConfigPath: string;
  readonly hooksConfigFormat: HarnessHooksConfigFormat;
  /** Absolute canonical-skill / rules / steering destination. */
  readonly skillPath: string;
  /** Canonical event -> native hook event names (`[]` when the harness has no such event). */
  readonly nativeEvents: Readonly<Record<CanonicalHookEvent, readonly string[]>>;
  /** Matcher regex per canonical event (`undefined` = no matcher). */
  readonly matchers: Readonly<Partial<Record<CanonicalHookEvent, string>>>;
  /** Per-event timeout in seconds. */
  readonly timeouts: Readonly<Partial<Record<CanonicalHookEvent, number>>>;
  /** Whether `install` passes explicit `--ui-apps` (hosts whose startup discovery omits SEP-1865 capabilities). */
  readonly forceUiApps: boolean;
  /** Whether `install` writes the Antigravity plugin bundle (manifest/logo/readme). */
  readonly pluginBundle: boolean;
  /** Whether `install` writes the ChatGPT / Codex Desktop local marketplace + plugin bundle. */
  readonly codexPluginBundle?: boolean;
  /** Non-empty deprecation message when a legacy CLI target is retained for backwards compatibility only. */
  readonly deprecationNotice?: string;
  /** Optional post-install scope/UI note printed in human-readable `wikiwiz install` output. */
  readonly installNote?: string;
}

/** User-visible MCP server key written into harness MCP configs (Claude, Codex, VS Code, Cursor, Grok Build, Kiro, etc.). */
export const WIKIWIZ_MCP_CONFIG_SERVER_KEY = "WikiWiz" as const;
/** Internal MCP server slug for Antigravity's plugin `mcp_config.json` (UI displays `plugin.json` `displayName: "WikiWiz"`). */
export const ANTIGRAVITY_MCP_CONFIG_SERVER_KEY = "wikiwiz" as const;

export const CODEX_WIKIWIZ_MARKETPLACE_NAME = "wikiwiz-local" as const;
export const CODEX_WIKIWIZ_PLUGIN_NAME = "wikiwiz" as const;
export const CODEX_WIKIWIZ_PLUGIN_KEY = "wikiwiz@wikiwiz-local" as const;

export interface CodexPluginPaths {
  readonly marketplaceRoot: string;
  readonly marketplaceManifestPath: string;
  readonly pluginSourceDir: string;
  readonly pluginCacheRoot: string;
}

export function resolveCodexPluginPaths(configRoot: string): CodexPluginPaths {
  const marketplaceRoot = path.join(configRoot, "plugins", "wikiwiz-marketplace");
  return {
    marketplaceRoot,
    marketplaceManifestPath: path.join(marketplaceRoot, ".agents", "plugins", "marketplace.json"),
    pluginSourceDir: path.join(marketplaceRoot, "plugins", CODEX_WIKIWIZ_PLUGIN_NAME),
    pluginCacheRoot: path.join(
      configRoot,
      "plugins",
      "cache",
      CODEX_WIKIWIZ_MARKETPLACE_NAME,
      CODEX_WIKIWIZ_PLUGIN_NAME,
    ),
  };
}

/** Options resolved before a layout is materialized (tests pin `homeDir`). */
export interface HarnessLayoutOptions {
  readonly homeDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  /** `--config-root` override; replaces the harness's own user-scope root. */
  readonly configRoot?: string;
  /** `--plugin-dir` override (Antigravity plugin directory). */
  readonly pluginDir?: string;
}

function resolveVsCodeUserDir(
  home: string,
  env: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform,
): string {
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Code", "User");
  }
  if (platform === "win32") {
    const appData =
      typeof env?.["APPDATA"] === "string" && env["APPDATA"].trim().length > 0
        ? env["APPDATA"].trim()
        : path.join(home, "AppData", "Roaming");
    return path.join(appData, "Code", "User");
  }
  return path.join(home, ".config", "Code", "User");
}

function resolveClaudeDesktopConfigDir(
  home: string,
  env: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform,
): string {
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Claude");
  }
  if (platform === "win32") {
    const appData =
      typeof env?.["APPDATA"] === "string" && env["APPDATA"].trim().length > 0
        ? env["APPDATA"].trim()
        : path.join(home, "AppData", "Roaming");
    return path.join(appData, "Claude");
  }
  return path.join(home, ".config", "Claude");
}

export const ANTIGRAVITY_CONFIG_DIR_ENV_VAR = "ANTIGRAVITY_CONFIG_DIR" as const;
export const CLAUDE_DESKTOP_CONFIG_DIR_ENV_VAR = "CLAUDE_DESKTOP_CONFIG_DIR" as const;

function readEnvPath(
  env: Readonly<Record<string, string | undefined>> | undefined,
  key: string,
  cwdCandidates?: string,
): string | undefined {
  const raw = env?.[key];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return undefined;
  }
  return path.resolve(cwdCandidates ?? process.cwd(), raw.trim());
}

/** Materializes the layout of one harness for the current user (or a test `homeDir`). */
export function resolveHarnessLayout(
  harness: InstallTarget,
  options: HarnessLayoutOptions,
): HarnessTargetLayout {
  const home = options.homeDir;
  const platform = options.platform ?? process.platform;
  if (harness === "antigravity") {
    const configRoot =
      options.configRoot ??
      readEnvPath(options.env, ANTIGRAVITY_CONFIG_DIR_ENV_VAR) ??
      path.join(home, ".gemini", "config");
    const pluginDir =
      options.pluginDir ?? path.join(configRoot, "plugins", "wikiwiz");
    return {
      harness,
      displayName: "Google Antigravity 2.0",
      transcriptHarnessId: "antigravity",
      configRoot,
      mcpConfigPath: path.join(pluginDir, "mcp_config.json"),
      mcpConfigFormat: "json",
      hooksConfigPath: path.join(pluginDir, "hooks.json"),
      hooksConfigFormat: "antigravity",
      skillPath: path.join(pluginDir, "skills", "wikiwiz", "SKILL.md"),
      nativeEvents: {
        SessionStart: ["SessionStart"],
        PreToolUse: ["PreToolUse"],
        PostToolUse: ["PostToolUse"],
        Stop: ["Stop"],
        // Antigravity 2.0 documents no `SessionEnd` event; `Stop` is its terminal observation.
        SessionEnd: [],
      },
      matchers: {
        PreToolUse: EDIT_TOOL_MATCHER_ANTIGRAVITY,
        PostToolUse: EDIT_TOOL_MATCHER_ANTIGRAVITY,
      },
      timeouts: { SessionStart: 20, PreToolUse: 15, PostToolUse: 10, Stop: 20 },
      forceUiApps: true,
      pluginBundle: true,
    };
  }

  if (harness === "claude-code") {
    const configRoot = options.configRoot ?? path.join(home, ".claude");
    return {
      harness,
      displayName: "Claude Code (CLI)",
      transcriptHarnessId: "claude-code",
      configRoot,
      // Claude Code keeps user-scope MCP servers in `~/.claude.json`, a sibling of the config dir.
      mcpConfigPath: path.join(path.dirname(configRoot), ".claude.json"),
      mcpConfigFormat: "json",
      hooksConfigPath: path.join(configRoot, "settings.json"),
      hooksConfigFormat: "claude-groups",
      skillPath: path.join(configRoot, "skills", "wikiwiz", "SKILL.md"),
      nativeEvents: {
        SessionStart: ["SessionStart"],
        PreToolUse: ["PreToolUse"],
        PostToolUse: ["PostToolUse"],
        Stop: ["Stop"],
        SessionEnd: ["SessionEnd"],
      },
      matchers: {
        SessionStart: "startup|resume|clear|compact",
        PreToolUse: EDIT_TOOL_MATCHER_CLAUDE,
        PostToolUse: EDIT_TOOL_MATCHER_CLAUDE,
      },
      timeouts: { SessionStart: 20, PreToolUse: 15, PostToolUse: 10, Stop: 20, SessionEnd: 60 },
      forceUiApps: false,
      pluginBundle: false,
      installNote:
        "Headless CLI target (MCP + hooks + skill; no built-in UI). Restart `claude` to load. Does not configure Claude Desktop or claude.ai (use `wikiwiz install claude-desktop` for Claude Desktop Chat & Code).",
    };
  }

  if (harness === "claude-desktop") {
    const configRoot =
      options.configRoot ??
      readEnvPath(options.env, CLAUDE_DESKTOP_CONFIG_DIR_ENV_VAR) ??
      resolveClaudeDesktopConfigDir(home, options.env, platform);
    return {
      harness,
      displayName: "Claude Desktop (Chat & Code)",
      configRoot,
      mcpConfigPath: path.join(configRoot, "claude_desktop_config.json"),
      mcpConfigFormat: "json",
      hooksConfigPath: "",
      hooksConfigFormat: "none",
      skillPath: "",
      nativeEvents: {
        SessionStart: [],
        PreToolUse: [],
        PostToolUse: [],
        Stop: [],
        SessionEnd: [],
      },
      matchers: {},
      timeouts: {},
      forceUiApps: true,
      pluginBundle: false,
      installNote:
        'Quit and reopen Claude Desktop (Cmd+Q on macOS) to load WikiWiz. Best shortcut: ask Claude to "Open WikiWiz", then pin that chat (··· → Pin) so WikiWiz stays 1-click away at the top of Claude\'s left sidebar (expand the card for side-panel or fullscreen view; you can also reopen it in any chat by asking "Open WikiWiz" or via + → Plugins → Open WikiWiz). WikiWiz runs automatically in the background as you work — no manual commands or draft types needed. For lifecycle hooks and transcript distillation in Claude Code, also run `wikiwiz install claude-code`. Does not configure claude.ai web.',
    };
  }

  if (harness === "cursor") {
    const configRoot =
      options.configRoot ??
      readEnvPath(options.env, "CURSOR_CONFIG_DIR") ??
      path.join(home, ".cursor");
    return {
      harness,
      displayName: "Grok Build Desktop (formerly Cursor)",
      transcriptHarnessId: "cursor",
      configRoot,
      mcpConfigPath: path.join(configRoot, "mcp.json"),
      mcpConfigFormat: "json",
      hooksConfigPath: path.join(configRoot, "hooks.json"),
      hooksConfigFormat: "cursor",
      skillPath: path.join(configRoot, "skills", "wikiwiz", "SKILL.md"),
      nativeEvents: {
        SessionStart: ["sessionStart"],
        // Cursor exposes both generic `preToolUse` (file edits, shell, MCP) and `beforeShellExecution`.
        PreToolUse: ["preToolUse", "beforeShellExecution"],
        PostToolUse: ["afterFileEdit", "afterShellExecution"],
        Stop: ["stop"],
        SessionEnd: ["sessionEnd"],
      },
      matchers: {
        PreToolUse: EDIT_TOOL_MATCHER_CURSOR,
      },
      timeouts: { SessionStart: 20, PreToolUse: 15, PostToolUse: 10, Stop: 20, SessionEnd: 60 },
      forceUiApps: false,
      pluginBundle: false,
      installNote:
        "Headless target for Grok Build Desktop / legacy Cursor (`~/.cursor`). For the `grok` terminal UI (`~/.grok`), use `wikiwiz install grok-build`. Restart Grok Build to load.",
    };
  }

  if (harness === "codex") {
    const configRoot =
      options.configRoot ??
      readEnvPath(options.env, "CODEX_HOME") ??
      path.join(home, ".codex");
    return {
      harness: "codex",
      displayName: "ChatGPT / Codex (Desktop & CLI)",
      transcriptHarnessId: "codex",
      configRoot,
      mcpConfigPath: path.join(configRoot, "config.toml"),
      mcpConfigFormat: "toml",
      hooksConfigPath: path.join(configRoot, "hooks.json"),
      hooksConfigFormat: "claude-groups",
      skillPath: path.join(configRoot, "skills", "wikiwiz", "SKILL.md"),
      nativeEvents: {
        SessionStart: ["SessionStart"],
        PreToolUse: ["PreToolUse"],
        PostToolUse: ["PostToolUse"],
        Stop: ["Stop"],
        SessionEnd: ["SessionEnd"],
      },
      matchers: {
        SessionStart: "startup|resume|clear|compact|fork",
        PreToolUse: EDIT_TOOL_MATCHER_CODEX,
        PostToolUse: EDIT_TOOL_MATCHER_CODEX,
      },
      timeouts: { SessionStart: 20, PreToolUse: 15, PostToolUse: 10, Stop: 20, SessionEnd: 60 },
      forceUiApps: true,
      pluginBundle: false,
      codexPluginBundle: true,
      installNote:
        "Full Experience for ChatGPT / Codex Desktop (plus headless MCP + hooks in Codex CLI). Quit and reopen the desktop app (Cmd+Q on macOS) to load. Find WikiWiz under More → WikiWiz, then click More → Customize sidebar to pin it to your left sidebar (or open it from any thread's Open tab). ChatGPT web (chatgpt.com) is not supported.",
    };
  }

  if (harness === "grok-build") {
    const configRoot = options.configRoot ?? path.join(home, ".grok");
    return {
      harness: "grok-build",
      displayName: "Grok Build CLI",
      configRoot,
      mcpConfigPath: path.join(configRoot, "config.toml"),
      mcpConfigFormat: "toml",
      hooksConfigPath: path.join(configRoot, "hooks", "wikiwiz.json"),
      hooksConfigFormat: "claude-groups",
      skillPath: path.join(configRoot, "skills", "wikiwiz", "SKILL.md"),
      nativeEvents: {
        SessionStart: ["SessionStart"],
        PreToolUse: ["PreToolUse"],
        PostToolUse: ["PostToolUse"],
        Stop: [],
        SessionEnd: [],
      },
      matchers: {
        PreToolUse: EDIT_TOOL_MATCHER_GROK_BUILD,
        PostToolUse: EDIT_TOOL_MATCHER_GROK_BUILD,
      },
      timeouts: { SessionStart: 20, PreToolUse: 15, PostToolUse: 10 },
      forceUiApps: false,
      pluginBundle: false,
      installNote:
        "Headless target for the Grok Build terminal UI (`~/.grok`). For Grok Build Desktop (`~/.cursor`), use `wikiwiz install cursor`.",
    };
  }

  if (harness === "vscode") {
    const defaultUserDir = resolveVsCodeUserDir(home, options.env, platform);
    const configRoot = options.configRoot ?? defaultUserDir;
    const isCustomScratchRoot =
      options.configRoot !== undefined &&
      path.resolve(options.configRoot) !== path.resolve(defaultUserDir);
    const copilotRoot = isCustomScratchRoot
      ? path.join(options.configRoot, "copilot")
      : readEnvPath(options.env, "COPILOT_HOME") ?? path.join(home, ".copilot");
    return {
      harness: "vscode",
      displayName: "VS Code (Copilot Agent Mode)",
      configRoot,
      mcpConfigPath: path.join(configRoot, "mcp.json"),
      mcpConfigFormat: "vscode-servers",
      hooksConfigPath: path.join(copilotRoot, "hooks", "wikiwiz.json"),
      hooksConfigFormat: "vscode-hooks",
      skillPath: path.join(copilotRoot, "skills", "wikiwiz", "SKILL.md"),
      nativeEvents: {
        SessionStart: ["SessionStart"],
        PreToolUse: ["PreToolUse"],
        PostToolUse: ["PostToolUse"],
        Stop: ["Stop"],
        SessionEnd: [],
      },
      matchers: {
        PreToolUse: EDIT_TOOL_MATCHER_VSCODE,
        PostToolUse: EDIT_TOOL_MATCHER_VSCODE,
      },
      timeouts: { SessionStart: 20, PreToolUse: 15, PostToolUse: 10, Stop: 20 },
      forceUiApps: false,
      pluginBundle: false,
      installNote:
        'Also install the `wizmodget.wikiwiz-vscode` extension (`.vsix`) for the VS Code sidebar and full-tab workspace, then reload VS Code. (If the first session says MCP server "WikiWiz" is blocked by a managed policy, reload the window and start a new session.)',
    };
  }

  if (harness === "windsurf") {
    const configRoot = options.configRoot ?? path.join(home, ".codeium", "windsurf");
    return {
      harness: "windsurf",
      displayName: "Devin (formerly Windsurf — deprecated)",
      configRoot,
      mcpConfigPath: path.join(configRoot, "mcp_config.json"),
      mcpConfigFormat: "json",
      hooksConfigPath: path.join(configRoot, "hooks.json"),
      hooksConfigFormat: "windsurf",
      skillPath: path.join(configRoot, "skills", "wikiwiz", "SKILL.md"),
      nativeEvents: {
        SessionStart: [],
        PreToolUse: ["pre_write_code", "pre_run_command"],
        PostToolUse: ["post_write_code", "post_run_command"],
        Stop: [],
        SessionEnd: [],
      },
      matchers: {},
      timeouts: { PreToolUse: 15, PostToolUse: 10 },
      forceUiApps: false,
      pluginBundle: false,
      deprecationNotice:
        "Target `windsurf` is deprecated and unsupported: Windsurf was rebranded to Devin Desktop. This legacy target still writes `~/.codeium/windsurf/` for backwards compatibility only and is not verified against Devin Desktop's native local agent.",
    };
  }

  if (harness === "kiro") {
    const configRoot = options.configRoot ?? path.join(home, ".kiro");
    return {
      harness: "kiro",
      displayName: "AWS Kiro",
      configRoot,
      mcpConfigPath: path.join(configRoot, "settings", "mcp.json"),
      mcpConfigFormat: "json",
      hooksConfigPath: path.join(configRoot, "hooks", "wikiwiz.json"),
      hooksConfigFormat: "kiro",
      skillPath: path.join(configRoot, "steering", "wikiwiz.md"),
      nativeEvents: {
        SessionStart: [],
        PreToolUse: ["PreToolUse"],
        PostToolUse: ["PostToolUse"],
        Stop: ["AgentStop"],
        SessionEnd: [],
      },
      matchers: {
        PreToolUse: EDIT_TOOL_MATCHER_KIRO,
        PostToolUse: EDIT_TOOL_MATCHER_KIRO,
      },
      timeouts: { PreToolUse: 15, PostToolUse: 10, Stop: 20 },
      forceUiApps: false,
      pluginBundle: false,
      installNote: "Headless target (MCP + hooks, no verified built-in UI in v1.0.x). Restart Kiro to load.",
    };
  }

  // `cline` (legacy Cline target; acquired by Replit on Dec 16, 2026)
  const configRoot = options.configRoot ?? path.join(home, ".cline");
  const vsCodeClineSettingsDir = path.join(
    resolveVsCodeUserDir(home, options.env, platform),
    "globalStorage",
    "saoudrizwan.claude-dev",
    "settings",
  );
  const envClineMcp = readEnvPath(options.env, "CLINE_MCP_SETTINGS_PATH");
  const mcpConfigPath =
    options.configRoot !== undefined
      ? path.join(configRoot, "data", "settings", "cline_mcp_settings.json")
      : envClineMcp ??
        (fs.existsSync(vsCodeClineSettingsDir)
          ? path.join(vsCodeClineSettingsDir, "cline_mcp_settings.json")
          : path.join(configRoot, "data", "settings", "cline_mcp_settings.json"));
  return {
    harness: "cline",
    displayName: "Replit / Cline (formerly Cline — deprecated)",
    configRoot,
    mcpConfigPath,
    mcpConfigFormat: "json",
    hooksConfigPath: path.join(configRoot, "hooks", "PreToolUse"),
    hooksConfigFormat: "cline-scripts",
    skillPath: path.join(configRoot, "rules", "wikiwiz.md"),
    nativeEvents: {
      SessionStart: [],
      PreToolUse: ["PreToolUse"],
      PostToolUse: ["PostToolUse"],
      Stop: [],
      SessionEnd: [],
    },
    matchers: {},
    timeouts: { PreToolUse: 15, PostToolUse: 10 },
    forceUiApps: false,
    pluginBundle: false,
    deprecationNotice:
      "Target `cline` is deprecated and unsupported: Replit acquired Cline in Dec 2026 and closed hosted sign-ups/credits. This legacy target still writes Cline's BYOK config for backwards compatibility only and does not configure Replit's hosted Agent.",
  };
}

/** All ten CLI layouts, in the stable `INSTALL_TARGETS` order. */
export function resolveAllHarnessLayouts(
  options: HarnessLayoutOptions,
): readonly HarnessTargetLayout[] {
  return [
    resolveHarnessLayout("antigravity", options),
    resolveHarnessLayout("claude-code", options),
    resolveHarnessLayout("claude-desktop", options),
    resolveHarnessLayout("cursor", options),
    resolveHarnessLayout("codex", options),
    resolveHarnessLayout("grok-build", options),
    resolveHarnessLayout("vscode", options),
    resolveHarnessLayout("windsurf", options),
    resolveHarnessLayout("kiro", options),
    resolveHarnessLayout("cline", options),
  ];
}

/** Quoted shell command that runs one `wikiwiz hook <event>` for a harness. */
export function buildHookCommand(input: {
  readonly nodeBin: string;
  readonly cliEntry: string;
  readonly harness: InstallTarget;
  readonly event: CanonicalHookEvent;
}): string {
  const event = hookCommandEvent(input.event);
  return [
    shellQuote(input.nodeBin),
    shellQuote(input.cliEntry),
    "hook",
    event ?? "stop",
    "--harness",
    input.harness,
  ].join(" ");
}

/**
 * Quoted command for `SessionEnd`.
 *
 * A session end is the natural moment for out-of-band distillation (`D015`): the transcript is
 * complete, nothing can block, and `wikiwiz distill` is deterministic and offline unless a human
 * opted into BYOK.
 */
export function buildSessionEndCommand(input: {
  readonly nodeBin: string;
  readonly cliEntry: string;
  readonly harness: InstallTarget;
}): string {
  return [
    shellQuote(input.nodeBin),
    shellQuote(input.cliEntry),
    "distill",
    "--harness",
    input.harness,
  ].join(" ");
}

/** POSIX-safe shell quoting for one argument (Windows users are covered by the quoted form too). */
export function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/u.test(arg)) {
    return arg;
  }
  return `"${arg.replace(/(["\\$`])/gu, "\\$1")}"`;
}

/** The command each canonical event runs for this layout (hooks + out-of-band distill). */
export function buildHookCommandMatrix(input: {
  readonly layout: HarnessTargetLayout;
  readonly nodeBin: string;
  readonly cliEntry: string;
}): Readonly<Partial<Record<CanonicalHookEvent, string>>> {
  const matrix: Partial<Record<CanonicalHookEvent, string>> = {};
  for (const event of CANONICAL_HOOK_EVENTS) {
    if ((input.layout.nativeEvents[event] ?? []).length === 0) {
      continue;
    }
    matrix[event] =
      event === "SessionEnd"
        ? buildSessionEndCommand({
            nodeBin: input.nodeBin,
            cliEntry: input.cliEntry,
            harness: input.layout.harness,
          })
        : buildHookCommand({
            nodeBin: input.nodeBin,
            cliEntry: input.cliEntry,
            harness: input.layout.harness,
            event,
          });
  }
  return matrix;
}
