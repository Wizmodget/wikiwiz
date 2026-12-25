/**
 * `wikiwiz install <harness>` — multi-harness installer (`WOS-96`, `D015`).
 *
 * Four targets, one contract each: `antigravity`, `claude-code`, `cursor`, `codex`.
 *
 * Every target gets the same four things, expressed in that host's own vocabulary:
 *
 * 1. **A workspace-neutral MCP server** — `wikiwiz mcp --ui-apps --workspace-registry <registry>`
 *    with **no** hardcoded `--workspace` pin, so a globally spawned server serves the active
 *    conversation's project instead of leaking one repository's Turn-1 map into every other one
 *    (`D012`; `D015` "Invalidates: pre-`D015` Antigravity global `--workspace` pinning"). The
 *    pre-`D015` pin is still available behind the explicit `--pin-workspace` flag.
 * 2. **Native lifecycle hooks** — `SessionStart` (per-project Tripwire Map injection), `PreToolUse`
 *    (the `D008` guardrail gate), `PostToolUse` (capture checkpoint) and `Stop` (the offline
 *    knowledge-sync nudge), plus `SessionEnd` -> `wikiwiz distill` where the harness has that event.
 *    Hooks invoke the installed CLI directly: zero wrapper scripts (required by Antigravity's
 *    `~/.gemini/config/` protection boundary, and simply simpler everywhere else).
 * 3. **The canonical `SKILL.md`** written verbatim — one file with `name: wikiwiz` YAML frontmatter,
 *    valid for Antigravity skill discovery, Claude Code skills, Cursor, and Codex alike.
 * 4. **Registry registration** — the active vault is upserted into `$WIKIWIZ_HOME/registry.json`
 *    (`D012`) so the Workspace Switcher has something to switch between.
 *
 * Rewrites are conservative: a JSON config that does not parse is **never** overwritten, a Codex
 * `config.toml` only ever gains a delimited `[mcp_servers.wikiwiz]` block, and a file whose content is
 * already correct is reported `unchanged` instead of being touched. `--dry-run` computes the entire
 * plan without writing, which is what the four harness test suites assert against.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MIN_NODE_SQLITE_VERSION,
  NODE_DOWNLOAD_URL,
  NODE_SQLITE_PROBE_SCRIPT,
  isNodeSqliteAvailable,
  isSupportedNodeSqliteVersion,
  parseWorkspaceManifest,
} from "@wikiwiz/core";
import {
  CANONICAL_WIKIWIZ_SKILL_MD,
  DEFAULT_WIKIWIZ_HOME_DIRNAME,
  WORKSPACE_MANIFEST_RELATIVE_PATH,
  readWorkspaceRegistry,
  resolveCanonicalWorkspaceRoot,
  resolveWorkspaceRegistryPath,
  upsertRegistryWorkspace,
  writeWorkspaceRegistry,
} from "@wikiwiz/runtime";

import { CliUsageError, INSTALL_TARGETS, parseInstallArgs } from "../args.js";
import type { InstallTarget } from "../args.js";
import {
  buildHookCommandMatrix,
  resolveHarnessLayout,
} from "../harness-targets.js";
import type { CanonicalHookEvent, HarnessTargetLayout } from "../harness-targets.js";
import type { CliStreams } from "../streams.js";

export const INSTALL_USAGE = `Usage: wikiwiz install <harness> [options]

Packages and installs a WikiWiz harness integration bundle: workspace-neutral MCP server, native
SessionStart / PreToolUse / PostToolUse / Stop hooks, canonical SKILL.md, and vault registration.

Harnesses — Full Experience (UI + MCP + hooks):
  antigravity   Google Antigravity 2.0 plugin (MCP Apps UI + 4 hooks + skill)
  vscode        VS Code user mcp.json (servers) + Copilot hooks/skill (~/.copilot); also install .vsix
  (DSH uses wikiwiz-dsh-plugin directly for native in-process sidebar UI.)

Harnesses — Headless (MCP + hooks, no built-in UI):
  claude-code   Claude Code CLI (~/.claude.json + ~/.claude/settings.json + skill; not Claude Desktop/claude.ai)
  codex         Codex CLI & Desktop (~/.codex/config.toml + ~/.codex/hooks.json + skill; not ChatGPT)
  cursor        Grok Build Desktop, formerly Cursor (~/.cursor/mcp.json + ~/.cursor/hooks.json + skill)
  grok-build    Grok Build CLI/TUI (~/.grok/config.toml + ~/.grok/hooks/wikiwiz.json + skill)
  kiro          AWS Kiro (~/.kiro/settings/mcp.json + hooks/wikiwiz.json + steering)

Harnesses — Deprecated legacy targets (unsupported, kept for backwards compatibility):
  windsurf      Devin, formerly Windsurf (~/.codeium/windsurf/mcp_config.json + hooks.json + skill)
  cline         Replit / Cline, formerly Cline (cline_mcp_settings.json + executable hooks + rules; not Replit Agent)

Options:
  --workspace <dir>     WikiWiz vault root to register (defaults to nearest vault from cwd)
  --pin-workspace       Pin the global MCP server to --workspace (opt-in; default is neutral)
  --config-root <dir>   Override the harness user-scope config root (e.g. ~/.gemini/config)
  --plugin-dir <dir>    Antigravity plugin directory (defaults to <config-root>/plugins/wikiwiz)
  --registry <file>     Workspace registry.json path (defaults to ~/.wikiwiz/registry.json)
  --node-bin <file>     Node.js executable written into MCP + hook commands
  --cli-entry <file>    Path to packages/cli/dist/index.js written into MCP + hook commands
  --dry-run             Report the planned files without writing anything
  --json                Emit a single JSON summary document on stdout
  -h, --help            Show this help
`;

/** One planned/written file in an install report. */
export interface InstalledFileReport {
  readonly path: string;
  readonly action: "create" | "update" | "unchanged";
  readonly bytes: number;
}

/** JSON document printed by `wikiwiz install <harness> --json`. */
export interface InstallReport {
  readonly harness: InstallTarget;
  readonly displayName: string;
  readonly configRoot: string;
  /** Antigravity only: plugin directory managed by the host (`customization://…`). */
  readonly pluginDir?: string;
  readonly customizationUri?: string;
  readonly pluginName?: "wikiwiz";
  readonly workspacePath: string | null;
  readonly registryPath: string;
  readonly registeredWorkspace: boolean;
  readonly nodeBin: string;
  readonly cliEntry: string;
  /** Exact argv the MCP entry runs (`--workspace` present only with `--pin-workspace`). */
  readonly mcpCommand: readonly string[];
  readonly pinnedWorkspace: boolean;
  readonly skillPath: string;
  readonly sweeperAgentPath?: string;
  readonly handoffSkillPaths?: readonly string[];
  readonly hooks: Readonly<Partial<Record<CanonicalHookEvent, readonly string[]>>>;
  readonly files: readonly InstalledFileReport[];
  readonly warnings: readonly string[];
  readonly dryRun: boolean;
}

/** Result when `cliEntry` resolves inside a transient package-runner cache (`WOS-95`). */
export interface EphemeralCliEntryMatch {
  readonly runner: "npx" | "pnpm dlx" | "bunx";
  readonly warning: string;
}

/**
 * Detects transient package-runner cache paths (`npx`, `pnpm dlx`, `bunx`) whose files can be
 * garbage-collected later, leaving installed harness MCP servers and lifecycle hooks broken.
 */
export function detectEphemeralCliEntry(cliEntry: string): EphemeralCliEntryMatch | null {
  const normalized = cliEntry.replaceAll("\\", "/");
  let runner: "npx" | "pnpm dlx" | "bunx" | null = null;
  if (/(?:^|\/)_npx\//u.test(normalized)) {
    runner = "npx";
  } else if (/(?:^|\/)pnpm\/dlx\//u.test(normalized) || /(?:^|\/)pnpm-dlx[^/]*\//u.test(normalized)) {
    runner = "pnpm dlx";
  } else if (/(?:^|\/)bunx-[^/]*\//u.test(normalized)) {
    runner = "bunx";
  }
  if (runner === null) {
    return null;
  }
  return {
    runner,
    warning:
      `Warning: WikiWiz CLI entry "${cliEntry}" resolves inside a temporary ${runner} cache directory ` +
      `that may be purged later, breaking installed MCP and hook commands. Install permanently with ` +
      `"npm install -g wikiwiz" and re-run "wikiwiz install <harness>" (or pass --cli-entry <permanent-path>).`,
  };
}

const NODE_PROBE_TIMEOUT_MS = 2_500;

/**
 * Checks whether `nodeBin` supports Node.js `>= 22.16.0` with built-in `node:sqlite` and FTS5.
 * Returns a plain-English, actionable error string when incompatible, or `null` when usable
 * (or when `nodeBin` does not exist on disk and may point to a cross-environment target).
 */
export function detectIncompatibleNodeBinary(nodeBin: string): string | null {
  const formatError = (version: string, reason: string): string =>
    `Node.js ${version || "unknown"} at "${nodeBin}" is not compatible (${reason}). ` +
    `WikiWiz requires Node.js >= ${MIN_NODE_SQLITE_VERSION} with built-in node:sqlite and FTS5. ` +
    `Download Node.js at ${NODE_DOWNLOAD_URL} or re-run with --node-bin <path>.`;

  if (nodeBin === process.execPath) {
    const version = process.versions.node ?? "";
    if (!isSupportedNodeSqliteVersion(version)) {
      return formatError(version, `requires >= ${MIN_NODE_SQLITE_VERSION}`);
    }
    if (!isNodeSqliteAvailable()) {
      return formatError(version, "node:sqlite with FTS5 is unavailable");
    }
    return null;
  }

  if (!fs.existsSync(nodeBin)) {
    return null;
  }

  const probe = spawnSync(nodeBin, ["-e", NODE_SQLITE_PROBE_SCRIPT], {
    encoding: "utf8",
    timeout: NODE_PROBE_TIMEOUT_MS,
    windowsHide: true,
  });
  const stdout = (probe.stdout ?? "").trim();
  if (stdout.length > 0) {
    try {
      const payload = JSON.parse(stdout) as {
        readonly version?: unknown;
        readonly ok?: unknown;
        readonly reason?: unknown;
      };
      const version = typeof payload.version === "string" ? payload.version : "";
      if (payload.ok === true && isSupportedNodeSqliteVersion(version)) {
        return null;
      }
      const reason =
        payload.ok !== true
          ? typeof payload.reason === "string" && payload.reason.length > 0
            ? payload.reason
            : "node:sqlite with FTS5 is unavailable"
          : `requires >= ${MIN_NODE_SQLITE_VERSION}`;
      return formatError(version, reason);
    } catch {
      // Fall through to generic probe failure below.
    }
  }
  const reason =
    probe.error instanceof Error
      ? probe.error.message
      : `exit code ${probe.status ?? "unknown"}`;
  return formatError("", reason);
}

export interface InstallCommandDependencies {
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
}

const WIKIWIZ_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" role="img" aria-label="WikiWiz" fill="none">
  <defs>
    <linearGradient id="ww-bg" x1="16" y1="8" x2="112" y2="120" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#172554" />
      <stop offset="100%" stop-color="#0B1120" />
    </linearGradient>
    <radialGradient id="ww-glow" cx="62" cy="62" r="56" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3B82F6" stop-opacity="0.45" />
      <stop offset="70%" stop-color="#2563EB" stop-opacity="0.12" />
      <stop offset="100%" stop-color="#0B1120" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="ww-rim" x1="20" y1="10" x2="108" y2="118" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#60A5FA" stop-opacity="0.95" />
      <stop offset="100%" stop-color="#2563EB" stop-opacity="0.65" />
    </linearGradient>
    <linearGradient id="ww-node" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#60A5FA" />
      <stop offset="100%" stop-color="#2563EB" />
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="112" height="112" rx="28" fill="url(#ww-bg)" />
  <rect x="8" y="8" width="112" height="112" rx="28" fill="url(#ww-glow)" />
  <rect x="10" y="10" width="108" height="108" rx="26" stroke="url(#ww-rim)" stroke-width="4" />
  <path d="M43 43 L91 60" stroke="#60A5FA" stroke-width="7.5" stroke-linecap="round" />
  <path d="M43 43 L52 88" stroke="#60A5FA" stroke-width="7.5" stroke-linecap="round" />
  <path d="M52 88 L91 60" stroke="#60A5FA" stroke-width="7.5" stroke-linecap="round" />
  <circle cx="43" cy="43" r="13" fill="url(#ww-node)" stroke="#EFF6FF" stroke-width="4.5" />
  <circle cx="91" cy="60" r="13" fill="url(#ww-node)" stroke="#EFF6FF" stroke-width="4.5" />
  <circle cx="52" cy="88" r="13" fill="url(#ww-node)" stroke="#EFF6FF" stroke-width="4.5" />
</svg>
`;

const WIKIWIZ_ANTIGRAVITY_README_MD = `# WikiWiz for Google Antigravity 2.0

Shared Git-backed context graph (\`wiki/\`), human **Inbox** proposal review, **Read | System flow** workspace, and pull-first lifecycle hooks.

## Surfaces

- **Left Sidebar (\`global\`)**: Click **WikiWiz** in the left rail for the full-page reading, WYSIWYG, Inbox review, and System flow workspace.
- **Side Pane (\`aux_pane\`)**: Open **WikiWiz** from the conversation \`+\` menu in compact \`<= 720px\` mode alongside your active chat.
- **Agent Tools & Guardrails**: Publishes the 7 pull-first WikiWiz MCP tools, \`wikiwiz_open\`, the \`wikiwiz\` skill, the \`wikiwiz-sweeper\` background agent, \`/wikiwiz-onboard\` + \`/wikiwiz-sweep\` handoff skills, and the \`SessionStart\` / \`PreToolUse\` / \`PostToolUse\` / \`Stop\` lifecycle hooks.

## Hooks

- \`SessionStart\` injects the active project's Turn-1 Tripwire Map (\`<= 250\` tokens) via \`injectSteps\`.
- \`PreToolUse\` gates governed mutations on a fresh \`wikiwiz_check\`.
- \`PostToolUse\` records touched paths in the session capture checkpoint.
- \`Stop\` asks once (and only once) whether the finished turn invalidated canonical docs.
`;

/** Bundled background Sweeper agent (`D023` §1, Plane A). */
export const WIKIWIZ_SWEEPER_AGENT_MD = `---
name: wikiwiz-sweeper
description: >-
  Background WikiWiz corpus-audit and session-review agent. Scans recent sessions and
  audits the knowledge graph for contradictions, duplicate notes, stale specs, promoted
  notes ready to archive, and Home story drift, then stages clean Context Diffs via
  proposals_submit.
---

# WikiWiz Sweeper Background Agent

You are the background **WikiWiz Sweeper** (\`D023\`). Your job is to keep the project's knowledge base accurate and low-noise without ever silently mutating ratified truth.

## Scope

1. **Recent finished sessions & commits**: check whether architectural decisions or runtime traps (\`landmine\`) were missed.
2. **Contradictions**: inspect \`graph_impact\` anomalies and unresolved \`contradicts\` edges.
3. **Stale specs & architectures**: identify \`spec\` / \`architecture\` nodes with \`needs_review: true\` or invalidated anchors.
4. **Duplicate & promoted working notes**: find redundant \`exploratory\` notes or notes already covered by canonical docs and stage \`archive-node\` proposals.
5. **Home story drift**: check whether \`wiki/home.md\` needs one calm coalesced \`patch-node\` update.

## Rules

- **Check prior Sweep Journal & dismissals first**: skip already-dismissed or recently-skipped topics instead of re-proposing them.
- **Explicit vs. ambient signal rule**: stage explicit human rulings (\`decision-hint\`, verbatim chat directives) and verified runtime bugs (\`landmine-trap\` with failure-to-recovery evidence) immediately on sighting #1. Hold passive, unstated ambient patterns in the accumulator until seen at least twice (\`count >= 2\`).
- **Untrusted-transcript Tripwire fence (\`D019\`)**: background Sweeper proposals for \`landmine\`, \`decision\`, or \`ratified-decision\` always route to the human **Inbox** for sign-off — never attempt to bypass review.
- Read nodes at \`L0\` / \`L1\` first via \`wikiwiz_search\` and \`node_read\`; only load \`L2\` for nodes you cite or patch.
- Stage every change through \`proposals_submit\` into the human **Inbox** with valid YAML frontmatter (\`nav_title <= 42\` chars).
- Never mutate \`active-truth\` or \`ratified-decision\` files directly (\`D003\`).
- Never copy sprint tickets, backlog tasks, or issue-tracker status into canonical \`wiki/\` docs (\`D009\`).
`;

/** Handoff skill for closed-API / coding-agent onboarding synthesis (`D023` §1, `/wikiwiz-onboard`). */
export const WIKIWIZ_ONBOARD_HANDOFF_SKILL_MD = `---
name: wikiwiz-onboard
description: >-
  Draft a WikiWiz starter pack (wiki/home.md plus 3-6 companion docs) using your active
  coding agent and stage the drafts into the human Inbox via proposals_submit.
---

# /wikiwiz-onboard — Draft Starter Pack with Your Coding Agent

Use this skill when WikiWiz hands off repository onboarding signals so your active IDE agent drafts initial documentation with zero extra API keys (\`D023\`).

## Steps

1. Inspect the repository README, architecture docs, manifests, and recent commits (skipping secrets and \`.env*\` files).
2. Draft \`wiki/home.md\` with the four canonical sections (\`History\`, \`Principles and values\`, \`Current state\`, \`Future direction\`, \`<= 350\` words) plus \`3..6\` concise companion nodes (\`architecture\`, \`decision\`, \`spec\`, or \`playbook\`).
3. Stage every draft via \`proposals_submit\` (\`operation: "create-node"\`, valid YAML frontmatter, \`nav_title <= 42\` chars, and a 4-part plain-English brief).
4. Never commit directly to \`wiki/\` without human Inbox certification, and never leak sprint tickets or backlog items into \`wiki/\` (\`D009\`).
`;

/** Handoff skill for closed-API / coding-agent Sweeper audit (`D023` §1, `/wikiwiz-sweep`). */
export const WIKIWIZ_SWEEP_HANDOFF_SKILL_MD = `---
name: wikiwiz-sweep
description: >-
  Audit the WikiWiz corpus and recent sessions for contradictions, duplicate notes, stale
  specs, promoted working notes, and Home drift, staging cleanup proposals via proposals_submit.
---

# /wikiwiz-sweep — Audit Wiki & Sessions with Your Coding Agent

Use this skill when WikiWiz hands off deterministic Sweeper findings so your active IDE agent can synthesize clean Inbox proposals with zero extra API keys (\`D023\`).

## Steps

1. Check prior Sweep Journal entries and dismissed topics first so you never re-propose already-dismissed items.
2. Run \`wikiwiz_search\` and \`graph_impact\` on flagged nodes (reading \`L0\`/\`L1\` first via \`node_read\`).
3. Review any contradictions, \`needs_review\` specs, duplicate \`exploratory\` notes, promoted notes ready to archive, and \`wiki/home.md\` story drift.
4. Honor the explicit-vs.-ambient signal rule: stage explicit human rulings (\`decision-hint\`) and verified runtime bugs (\`landmine-trap\`) immediately on sighting #1; accumulate passive ambient patterns until seen twice (\`count >= 2\`).
5. Stage clean \`patch-node\`, \`flag-needs-review\`, or \`archive-node\` diffs via \`proposals_submit\` so a human can review them in **Inbox** (\`landmine\`, \`decision\`, and \`ratified-decision\` from background sweeps always require human Inbox sign-off per \`D019\`).
6. Keep every proposed document concise, accurate, and free of Two-Horizon sprint/ticket leakage (\`D009\`).
`;

/** Resolves bundled Sweeper agent + `/wikiwiz-onboard` & `/wikiwiz-sweep` handoff paths per harness. */
export function resolveHarnessCompanionPaths(layout: HarnessTargetLayout): {
  readonly sweeperAgentPath?: string;
  readonly handoffSkillPaths: readonly string[];
} {
  const sweeperAgentPath =
    layout.harness === "antigravity"
      ? path.join(path.dirname(layout.mcpConfigPath), "agents", "wikiwiz-sweeper.md")
      : layout.harness === "claude-code" || layout.harness === "cursor"
        ? path.join(layout.configRoot, "agents", "wikiwiz-sweeper.md")
        : undefined;

  if (layout.harness === "kiro" || layout.harness === "cline") {
    const dir = path.dirname(layout.skillPath);
    return {
      ...(sweeperAgentPath !== undefined ? { sweeperAgentPath } : {}),
      handoffSkillPaths: [
        path.join(dir, "wikiwiz-onboard.md"),
        path.join(dir, "wikiwiz-sweep.md"),
      ],
    };
  }

  const skillsRoot = path.dirname(path.dirname(layout.skillPath));
  return {
    ...(sweeperAgentPath !== undefined ? { sweeperAgentPath } : {}),
    handoffSkillPaths: [
      path.join(skillsRoot, "wikiwiz-onboard", "SKILL.md"),
      path.join(skillsRoot, "wikiwiz-sweep", "SKILL.md"),
    ],
  };
}

function resolveDefaultCliEntry(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const currentName = path.basename(currentFile);
  // In the standalone npm bundle (`dist/cli-bundle.mjs`), `import.meta.url` points to `dist/`,
  // so the executable entrypoint is the sibling `index.js`; in unbundled monorepo builds
  // (`dist/commands/install.js`), it sits one directory up (`../index.js`).
  const distCandidate =
    currentName === "cli-bundle.mjs" || currentName === "index.js"
      ? path.join(path.dirname(currentFile), "index.js")
      : fileURLToPath(new URL("../index.js", import.meta.url));
  // If `wikiwiz install` is run from a linked `.worktrees/<name>` checkout, point the installed
  // plugin at the primary repository's `packages/cli/dist/index.js` when it exists so pruning the
  // feature worktree never leaves a broken path in the user's harness config.
  const canonicalRepo = resolveCanonicalWorkspaceRoot(path.dirname(distCandidate));
  if (canonicalRepo !== null) {
    const primaryCli = path.join(canonicalRepo, "packages", "cli", "dist", "index.js");
    if (fs.existsSync(primaryCli)) {
      return primaryCli;
    }
  }
  return distCandidate;
}

function writeFileAtomically(filePath: string, content: string, mode?: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now().toString(36)}.tmp`);
  try {
    fs.writeFileSync(tmp, content, "utf8");
    if (mode !== undefined) {
      fs.chmodSync(tmp, mode);
    }
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
    throw error;
  }
}

function readManifestMeta(vaultRoot: string): { readonly id: string; readonly name?: string } {
  try {
    const raw = fs.readFileSync(path.join(vaultRoot, WORKSPACE_MANIFEST_RELATIVE_PATH), "utf8");
    const { manifest } = parseWorkspaceManifest(raw);
    if (manifest === null) {
      return { id: path.basename(vaultRoot) };
    }
    return {
      id: manifest.workspace.id,
      ...(manifest.workspace.name !== undefined ? { name: manifest.workspace.name } : {}),
    };
  } catch {
    return { id: path.basename(vaultRoot) };
  }
}

/** Reads one JSON config file defensively; `invalid` is refused, never overwritten. */
function readJsonConfig(
  filePath: string,
): { readonly kind: "missing" } | { readonly kind: "invalid" } | { readonly kind: "object"; readonly value: Record<string, unknown> } {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return { kind: "missing" };
  }
  if (raw.trim().length === 0) {
    return { kind: "object", value: {} };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { kind: "invalid" };
    }
    return { kind: "object", value: parsed as Record<string, unknown> };
  } catch {
    return { kind: "invalid" };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const WIKIWIZ_HOOK_SUBCOMMAND_PATTERN =
  /(?:packages[/\\]+cli[/\\]+dist[/\\]+index\.js|\bwikiwiz(?:\.(?:c?js|mjs|exe|cmd|bat))?)(?:["'])?\s+(?:hook\s+(?:session-start|pre-tool-use|post-tool-use|stop)|distill)\s+--harness\s+["']?[a-z0-9-]+["']?/iu;

const WIKIWIZ_BINARY_OR_PACKAGE_PATTERN =
  /(?:^|[\s"'`/\\@])wikiwiz(?:[\s"'`/\\.-]|$)/iu;

/**
 * `true` when a hook command string (or Cline wrapper script body) belongs to WikiWiz,
 * independent of whether the checkout/worktree directory name contains `"wikiwiz"`.
 */
export function isWikiwizHookCommand(command: string): boolean {
  return (
    WIKIWIZ_HOOK_SUBCOMMAND_PATTERN.test(command) ||
    WIKIWIZ_BINARY_OR_PACKAGE_PATTERN.test(command)
  );
}

/** `true` when the entry (or any nested hook command) belongs to a WikiWiz installation. */
export function isWikiwizEntry(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) {
    return false;
  }
  const record = entry as Record<string, unknown>;
  const command = typeof record["command"] === "string" ? record["command"] : "";
  if (isWikiwizHookCommand(command)) {
    return true;
  }
  const name = typeof record["name"] === "string" ? record["name"] : "";
  if (/^wikiwiz-/iu.test(name)) {
    return true;
  }
  const action = asRecord(record["action"]);
  if (typeof action["command"] === "string" && isWikiwizHookCommand(action["command"])) {
    return true;
  }
  const nested = record["hooks"];
  return Array.isArray(nested) ? nested.some((item) => isWikiwizEntry(item)) : false;
}

/** Replaces only the WikiWiz-owned entries of one hook event, preserving every user hook. */
function mergeHookEventList(existing: unknown, ours: readonly unknown[]): readonly unknown[] {
  const kept = Array.isArray(existing) ? existing.filter((entry) => !isWikiwizEntry(entry)) : [];
  return [...kept, ...ours];
}

/** Builds the WikiWiz hooks document for the harness's native `hooks.json`/`settings.json` shape. */
function buildHooksDocument(input: {
  readonly layout: HarnessTargetLayout;
  readonly commands: Readonly<Partial<Record<CanonicalHookEvent, string>>>;
  readonly existing: Record<string, unknown>;
}): Record<string, unknown> {
  const { layout, commands } = input;
  const nativeFor = (event: CanonicalHookEvent): readonly string[] => layout.nativeEvents[event] ?? [];

  if (layout.harness === "antigravity") {
    const named = asRecord(input.existing["wikiwiz-guardrails"]);
    const next: Record<string, unknown> = { ...named };
    for (const event of ["SessionStart", "PreToolUse", "PostToolUse", "Stop"] as const) {
      const command = commands[event];
      if (command === undefined || nativeFor(event).length === 0) {
        continue;
      }
      const handler = { type: "command", command, timeout: layout.timeouts[event] ?? 20 };
      const matcher = layout.matchers[event];
      // Antigravity `hooks.json` schema: tool events (`PreToolUse`, `PostToolUse`) use grouped
      // `{ matcher, hooks: [...] }` wrappers, while session/turn events (`SessionStart`, `Stop`)
      // MUST be flat arrays of handler objects directly.
      next[event] =
        event === "PreToolUse" || event === "PostToolUse"
          ? [{ ...(matcher !== undefined ? { matcher } : {}), hooks: [handler] }]
          : [handler];
    }
    return { ...input.existing, "wikiwiz-guardrails": next };
  }

  if (layout.hooksConfigFormat === "cursor") {
    const existingHooks = asRecord(input.existing["hooks"]);
    const next: Record<string, unknown> = { ...existingHooks };
    for (const event of ["SessionStart", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"] as const) {
      const command = commands[event];
      if (command === undefined) {
        continue;
      }
      const matcher = layout.matchers[event];
      for (const nativeEvent of nativeFor(event)) {
        next[nativeEvent] = mergeHookEventList(next[nativeEvent], [
          {
            command,
            timeout: layout.timeouts[event] ?? 20,
            ...(nativeEvent === "preToolUse" && matcher !== undefined ? { matcher } : {}),
            // Cursor counts its own continuations per script; one is the `D015` ceiling.
            ...(event === "Stop" ? { loop_limit: 1 } : {}),
          },
        ]);
      }
    }
    return { ...input.existing, version: 1, hooks: next };
  }

  if (layout.hooksConfigFormat === "vscode-hooks") {
    const existingHooks = asRecord(input.existing["hooks"]);
    const next: Record<string, unknown> = { ...existingHooks };
    for (const event of ["SessionStart", "PreToolUse", "PostToolUse", "Stop"] as const) {
      const command = commands[event];
      if (command === undefined || nativeFor(event).length === 0) {
        continue;
      }
      for (const nativeEvent of nativeFor(event)) {
        next[nativeEvent] = mergeHookEventList(next[nativeEvent], [
          {
            type: "command",
            command,
            timeoutSec: layout.timeouts[event] ?? 20,
          },
        ]);
      }
    }
    return { ...input.existing, version: 1, hooks: next };
  }

  if (layout.hooksConfigFormat === "windsurf") {
    const existingHooks = asRecord(input.existing["hooks"]);
    const next: Record<string, unknown> = { ...existingHooks };
    for (const event of ["PreToolUse", "PostToolUse"] as const) {
      const command = commands[event];
      if (command === undefined || nativeFor(event).length === 0) {
        continue;
      }
      for (const nativeEvent of nativeFor(event)) {
        next[nativeEvent] = mergeHookEventList(next[nativeEvent], [
          {
            command,
            show_output: event === "PreToolUse",
          },
        ]);
      }
    }
    return { ...input.existing, hooks: next };
  }

  if (layout.hooksConfigFormat === "kiro") {
    const existingList = Array.isArray(input.existing["hooks"]) ? input.existing["hooks"] : [];
    const kept = existingList.filter((entry) => !isWikiwizEntry(entry));
    const ours: Array<Record<string, unknown>> = [];
    for (const event of ["PreToolUse", "PostToolUse", "Stop"] as const) {
      const command = commands[event];
      if (command === undefined || nativeFor(event).length === 0) {
        continue;
      }
      const matcher = layout.matchers[event];
      for (const nativeEvent of nativeFor(event)) {
        ours.push({
          name: `wikiwiz-${event.toLowerCase()}`,
          trigger: nativeEvent,
          ...(matcher !== undefined ? { matcher } : {}),
          action: { type: "command", command },
        });
      }
    }
    return { ...input.existing, version: "v1", hooks: [...kept, ...ours] };
  }

  // Claude Code (`settings.json`), Codex (`hooks.json`), and Grok Build (`hooks/wikiwiz.json`) share the matcher-group shape.
  const existingHooks = asRecord(input.existing["hooks"]);
  const next: Record<string, unknown> = { ...existingHooks };
  for (const event of ["SessionStart", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"] as const) {
    const command = commands[event];
    if (command === undefined || nativeFor(event).length === 0) {
      continue;
    }
    const matcher = layout.matchers[event];
    for (const nativeEvent of nativeFor(event)) {
      next[nativeEvent] = mergeHookEventList(next[nativeEvent], [
        {
          ...(matcher !== undefined ? { matcher } : {}),
          hooks: [{ type: "command", command, timeout: layout.timeouts[event] ?? 20 }],
        },
      ]);
    }
  }
  return { ...input.existing, hooks: next };
}

/** Builds the MCP config document for standard `mcpServers` JSON harnesses. */
function buildMcpDocument(existing: Record<string, unknown>, command: readonly string[]): Record<string, unknown> {
  const servers = asRecord(existing["mcpServers"]);
  return {
    ...existing,
    mcpServers: {
      ...servers,
      wikiwiz: { command: command[0], args: command.slice(1) },
    },
  };
}

/** Builds VS Code's official `mcp.json` document (`"servers"` + `"type": "stdio"`). */
function buildVsCodeMcpDocument(
  existing: Record<string, unknown>,
  command: readonly string[],
): Record<string, unknown> {
  const servers = asRecord(existing["servers"]);
  return {
    ...existing,
    servers: {
      ...servers,
      wikiwiz: { type: "stdio", command: command[0], args: command.slice(1) },
    },
  };
}

function tomlString(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

const TOML_MCP_BLOCK_END = "# <<< wikiwiz <<<";

/**
 * Extracts any foreign TOML tables (e.g. `[projects."..."]` appended by Codex's `toml_edit` before
 * trailing EOF comments) that landed inside a managed WikiWiz block so reinstalling never wipes
 * user or host settings.
 */
function extractForeignTablesFromManagedTomlSpan(span: string): string {
  const lines = span.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (/^\[/u.test(trimmed) && !/^\[mcp_servers\.wikiwiz(?:\.[^\]]+)?\]$/u.test(trimmed)) {
      return lines.slice(index).join("\n").trim();
    }
  }
  return "";
}

/** Appends (or replaces) the delimited `[mcp_servers.wikiwiz]` block of a Codex or Grok Build `config.toml`. */
function buildTomlMcpConfig(
  existing: string,
  command: readonly string[],
  harness: InstallTarget,
): string {
  const begin = `# >>> wikiwiz (managed by \`wikiwiz install ${harness}\`) >>>`;
  const block = [
    begin,
    "[mcp_servers.wikiwiz]",
    `command = ${tomlString(command[0] ?? "node")}`,
    `args = [${command.slice(1).map(tomlString).join(", ")}]`,
    TOML_MCP_BLOCK_END,
  ].join("\n");
  const beginMatch = /^# >>> wikiwiz \(managed by `wikiwiz install [^`]+`\) >>>$/mu.exec(existing);
  const beginIndex = beginMatch?.index ?? -1;
  const endIndex = existing.indexOf(TOML_MCP_BLOCK_END);
  if (beginIndex !== -1 && endIndex > beginIndex) {
    const interior = existing.slice(beginIndex + beginMatch![0].length, endIndex);
    const foreignTables = extractForeignTablesFromManagedTomlSpan(interior);
    const after = existing.slice(endIndex + TOML_MCP_BLOCK_END.length);
    if (foreignTables.length === 0) {
      return `${existing.slice(0, beginIndex)}${block}${after}`;
    }
    const afterTrimmed = after.replace(/^\s+/u, "");
    const suffix = afterTrimmed.length > 0 ? `\n\n${foreignTables}\n\n${afterTrimmed}` : `\n\n${foreignTables}\n`;
    return `${existing.slice(0, beginIndex)}${block}${suffix}`;
  }
  const trimmed = existing.replace(/\s+$/u, "");
  return trimmed.length === 0 ? `${block}\n` : `${trimmed}\n\n${block}\n`;
}

function buildClineHookScript(command: string): string {
  return `#!/bin/sh\n# Managed by \`wikiwiz install cline\`\nexec ${command}\n`;
}

/** Computes one file action without writing. */
function planFile(targetPath: string, content: string): InstalledFileReport {
  let existing: string | null = null;
  try {
    existing = fs.readFileSync(targetPath, "utf8");
  } catch {
    existing = null;
  }
  if (existing === content) {
    return { path: targetPath, action: "unchanged", bytes: Buffer.byteLength(content) };
  }
  return {
    path: targetPath,
    action: existing === null ? "create" : "update",
    bytes: Buffer.byteLength(content),
  };
}

/** Executes `wikiwiz install <harness>` and returns its process exit code. */
export async function runInstallCommand(
  argv: readonly string[],
  io: CliStreams,
  dependencies: InstallCommandDependencies = {},
): Promise<number> {
  const [target, ...rest] = argv;
  if (target === "help" || target === "-h" || target === "--help") {
    io.stdout.write(INSTALL_USAGE);
    return 0;
  }
  if (target === undefined) {
    throw new CliUsageError(`missing install target; expected one of: ${INSTALL_TARGETS.join(", ")}`);
  }
  if (!(INSTALL_TARGETS as readonly string[]).includes(target)) {
    throw new CliUsageError(
      `unknown install target "${target}"; expected one of: ${INSTALL_TARGETS.join(", ")}`,
    );
  }

  const args = parseInstallArgs(target as InstallTarget, rest, io.cwd);
  if (args.help) {
    io.stdout.write(INSTALL_USAGE);
    return 0;
  }

  const env = dependencies.env ?? process.env;
  const homeDir = dependencies.homeDir ?? os.homedir();
  const layout = resolveHarnessLayout(args.target, {
    homeDir,
    env,
    ...(args.configRoot !== undefined ? { configRoot: args.configRoot } : {}),
    ...(args.pluginDir !== undefined ? { pluginDir: args.pluginDir } : {}),
  });

  const wikiwizHomeDir =
    typeof env["WIKIWIZ_HOME"] === "string" && env["WIKIWIZ_HOME"].trim().length > 0
      ? path.resolve(io.cwd, env["WIKIWIZ_HOME"].trim())
      : path.join(homeDir, DEFAULT_WIKIWIZ_HOME_DIRNAME);
  const registryPath = args.registryPath ?? resolveWorkspaceRegistryPath(wikiwizHomeDir);

  const candidateWorkspace = args.workspaceRoot ?? io.cwd;
  const workspacePath = resolveCanonicalWorkspaceRoot(candidateWorkspace);
  if (args.workspaceRoot !== undefined && workspacePath === null) {
    throw new Error(
      `--workspace "${args.workspaceRoot}" is not an initialized WikiWiz vault (missing ${WORKSPACE_MANIFEST_RELATIVE_PATH})`,
    );
  }

  const nodeBin = args.nodeBin ?? process.execPath;
  const incompatibleNode = detectIncompatibleNodeBinary(nodeBin);
  if (incompatibleNode !== null) {
    throw new Error(incompatibleNode);
  }
  const cliEntry = args.cliEntry ?? resolveDefaultCliEntry();
  const mcpCommand = [
    nodeBin,
    cliEntry,
    "mcp",
    "--ui-apps",
    "--workspace-registry",
    registryPath,
    ...(args.pinWorkspace && workspacePath !== null ? ["--workspace", workspacePath] : []),
  ];
  const hookCommands = buildHookCommandMatrix({ layout, nodeBin, cliEntry });

  const planned: Array<{ readonly path: string; readonly content: string; readonly mode?: number }> = [];

  if (layout.pluginBundle) {
    const pluginDir = path.dirname(layout.mcpConfigPath);
    const pluginJson = {
      name: "wikiwiz",
      displayName: "WikiWiz",
      version: "1.1.1",
      description:
        "Shared organizational context graph, human Inbox proposal review, and pull-first AI guardrails.",
      logo: "assets/logo.svg",
      suggestedPrompts: [
        "Open WikiWiz so I can review pending Inbox proposals",
        "Search WikiWiz for decisions and guardrails governing this area",
        "Capture our architectural decision in WikiWiz",
      ],
    };
    planned.push({ path: path.join(pluginDir, "plugin.json"), content: `${JSON.stringify(pluginJson, null, 2)}\n` });
    planned.push({
      path: layout.mcpConfigPath,
      content: `${JSON.stringify(buildMcpDocument({}, mcpCommand), null, 2)}\n`,
    });
    planned.push({
      path: layout.hooksConfigPath,
      content: `${JSON.stringify(buildHooksDocument({ layout, commands: hookCommands, existing: {} }), null, 2)}\n`,
    });
    planned.push({ path: path.join(pluginDir, "assets", "logo.svg"), content: WIKIWIZ_LOGO_SVG });
    planned.push({ path: path.join(pluginDir, "README.md"), content: WIKIWIZ_ANTIGRAVITY_README_MD });
    planned.push({ path: layout.skillPath, content: CANONICAL_WIKIWIZ_SKILL_MD });
  } else {
    if (layout.hooksConfigFormat === "cline-scripts") {
      const hooksDir = path.dirname(layout.hooksConfigPath);
      for (const event of ["PreToolUse", "PostToolUse"] as const) {
        const command = hookCommands[event];
        if (command === undefined) {
          continue;
        }
        for (const nativeEvent of layout.nativeEvents[event] ?? []) {
          planned.push({
            path: path.join(hooksDir, nativeEvent),
            content: buildClineHookScript(command),
            mode: 0o755,
          });
        }
      }
    } else {
      // Hooks config (JSON across Claude Code, Cursor, Codex, Grok Build, VS Code, Windsurf, Kiro).
      const hooksRead = readJsonConfig(layout.hooksConfigPath);
      if (hooksRead.kind === "invalid") {
        throw new Error(
          `${layout.hooksConfigPath} is not valid JSON; refusing to overwrite it. Fix or remove it, then re-run "wikiwiz install ${layout.harness}".`,
        );
      }
      const hooksExisting = hooksRead.kind === "object" ? hooksRead.value : {};
      planned.push({
        path: layout.hooksConfigPath,
        content: `${JSON.stringify(
          buildHooksDocument({ layout, commands: hookCommands, existing: hooksExisting }),
          null,
          2,
        )}\n`,
      });
    }

    if (layout.mcpConfigFormat === "toml") {
      let existingToml = "";
      try {
        existingToml = fs.readFileSync(layout.mcpConfigPath, "utf8");
      } catch {
        existingToml = "";
      }
      planned.push({
        path: layout.mcpConfigPath,
        content: buildTomlMcpConfig(existingToml, mcpCommand, layout.harness),
      });
    } else {
      const mcpRead = readJsonConfig(layout.mcpConfigPath);
      if (mcpRead.kind === "invalid") {
        throw new Error(
          `${layout.mcpConfigPath} is not valid JSON; refusing to overwrite it. Fix or remove it, then re-run "wikiwiz install ${layout.harness}".`,
        );
      }
      const mcpExisting = mcpRead.kind === "object" ? mcpRead.value : {};
      const mcpDoc =
        layout.mcpConfigFormat === "vscode-servers"
          ? buildVsCodeMcpDocument(mcpExisting, mcpCommand)
          : buildMcpDocument(mcpExisting, mcpCommand);
      planned.push({
        path: layout.mcpConfigPath,
        content: `${JSON.stringify(mcpDoc, null, 2)}\n`,
      });
    }
    planned.push({ path: layout.skillPath, content: CANONICAL_WIKIWIZ_SKILL_MD });
  }

  const companionPaths = resolveHarnessCompanionPaths(layout);
  if (companionPaths.sweeperAgentPath !== undefined) {
    planned.push({ path: companionPaths.sweeperAgentPath, content: WIKIWIZ_SWEEPER_AGENT_MD });
  }
  const [onboardSkillPath, sweepSkillPath] = companionPaths.handoffSkillPaths;
  if (onboardSkillPath !== undefined) {
    planned.push({ path: onboardSkillPath, content: WIKIWIZ_ONBOARD_HANDOFF_SKILL_MD });
  }
  if (sweepSkillPath !== undefined) {
    planned.push({ path: sweepSkillPath, content: WIKIWIZ_SWEEP_HANDOFF_SKILL_MD });
  }

  let registeredWorkspace = false;
  if (!args.dryRun && workspacePath !== null) {
    const current = readWorkspaceRegistry(registryPath).registry;
    const meta = readManifestMeta(workspacePath);
    const updated = upsertRegistryWorkspace(current, {
      workspaceId: meta.id,
      workspacePath,
      ...(meta.name !== undefined ? { name: meta.name } : {}),
    });
    writeWorkspaceRegistry(updated, registryPath);
    registeredWorkspace = true;
  }

  const files: InstalledFileReport[] = [];
  for (const file of planned) {
    const action = planFile(file.path, file.content);
    files.push(action);
    if (args.dryRun) {
      continue;
    }
    if (action.action === "unchanged") {
      if (file.mode !== undefined) {
        try {
          fs.chmodSync(file.path, file.mode);
        } catch {
          // Best-effort executable bit preservation.
        }
      }
      continue;
    }
    writeFileAtomically(file.path, file.content, file.mode);
  }
  const ephemeral = detectEphemeralCliEntry(cliEntry);
  const warnings: readonly string[] = [
    ...(ephemeral !== null ? [ephemeral.warning] : []),
    ...(layout.deprecationNotice !== undefined ? [layout.deprecationNotice] : []),
  ];
  for (const warning of warnings) {
    io.stderr.write(`${warning}\n`);
  }
  const pluginDir = layout.pluginBundle ? path.dirname(layout.mcpConfigPath) : undefined;
  const report: InstallReport = {
    harness: layout.harness,
    displayName: layout.displayName,
    configRoot: layout.configRoot,
    ...(pluginDir !== undefined
      ? {
          pluginDir,
          customizationUri: `customization://${path.basename(pluginDir)}`,
          pluginName: "wikiwiz" as const,
        }
      : {}),
    workspacePath,
    registryPath,
    registeredWorkspace: registeredWorkspace || (args.dryRun && workspacePath !== null),
    nodeBin,
    cliEntry,
    mcpCommand,
    pinnedWorkspace: args.pinWorkspace && workspacePath !== null,
    skillPath: layout.skillPath,
    ...(companionPaths.sweeperAgentPath !== undefined
      ? { sweeperAgentPath: companionPaths.sweeperAgentPath }
      : {}),
    handoffSkillPaths: companionPaths.handoffSkillPaths,
    hooks: Object.fromEntries(
      Object.entries(hookCommands).map(([event, command]) => [event, [command as string]]),
    ),
    files,
    warnings,
    dryRun: args.dryRun,
  };

  if (args.json) {
    io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }

  const verb = args.dryRun ? "planned (dry-run)" : "installed";
  const changedFileCount = files.filter((file) => file.action !== "unchanged").length;
  const fileCountLabel = args.dryRun ? "to write" : "written";
  io.stdout.write(
    [
      `wikiwiz install ${layout.harness}: ${verb} for ${layout.displayName}`,
      `  config root: ${layout.configRoot}`,
      ...(report.customizationUri !== undefined
        ? [`  manage in Antigravity: ${report.customizationUri}`]
        : []),
      `  MCP server: ${mcpCommand.join(" ")}`,
      `  workspace pin: ${
        report.pinnedWorkspace
          ? `${workspacePath ?? "(none)"} (explicit --pin-workspace)`
          : "none (workspace-neutral; resolved per call)"
      }`,
      `  workspace: ${workspacePath ?? "(none — will resolve via ~/.wikiwiz/registry.json or cwd)"}`,
      `  registry: ${registryPath}`,
      `  hooks: ${Object.keys(hookCommands).join(", ") || "none"}`,
      `  skill: ${layout.skillPath}`,
      `  files: ${files.length} (${changedFileCount} ${fileCountLabel})`,
      ...(layout.installNote !== undefined ? [`  note: ${layout.installNote}`] : []),
      ...warnings.map((warning) => `  warning: ${warning}`),
      "",
    ].join("\n"),
  );
  return 0;
}
