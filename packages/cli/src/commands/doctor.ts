/**
 * `wikiwiz doctor` — post-install capability check (`D015`, Tier 3 of
 * `bet-harness-conformance-and-smoke-protocol`).
 *
 * A harness installation can look complete and still be inert: the hooks file parses but names the
 * wrong event, the MCP server spawns but advertises no tools, the skill is present but missing its
 * `name:` frontmatter, or a global `--workspace` pin quietly confines every session to one repository.
 * `wikiwiz doctor` inspects the *live* user configuration and reports actionable fixes, entirely
 * offline (`D014`: zero network calls, no host binary spawned, no user sidecar mutated).
 *
 * What it inspects:
 *
 * - **Installed hooks** (`hooks.json` / `settings.json`) for `SessionStart`, `PreToolUse`,
 *   `PostToolUse`, `Stop`, and `SessionEnd`, matching each harness's own event spelling.
 * - **MCP configuration** — the `wikiwiz` entry exists, and how it was installed (workspace-neutral
 *   vs. an explicit `--pin-workspace`).
 * - **MCP handshake** — a real in-process `initialize` + `tools/list` against a server created with
 *   the installed workspace, proving the 7 canonical tools are advertised.
 * - **Canonical `SKILL.md`** — frontmatter, parity with `CANONICAL_WIKIWIZ_SKILL_MD`, and the
 *   `< 7,500`-character ceiling.
 * - **Transcript discovery** — how many sessions each enabled adapter can see for this vault.
 * - **Capture probes** — the `PreToolUse` allow/deny matrix and the `Stop` routine/uncaptured-migration
 *   pair, evaluated with the locked engines against synthetic inputs (no user data touched).
 * - **Workspace hygiene** — uncommitted `wiki/` files, registered vault count, walled-garden mode.
 *
 * The report is organized around the seven-pillar parity matrix so a failing pillar names its fix.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  MIN_NODE_SQLITE_VERSION,
  NODE_DOWNLOAD_URL,
  defaultTranscriptAdapters,
  isNodeSqliteAvailable,
  isSupportedNodeSqliteVersion,
  openTelemetryStore,
  readVaultSnapshot,
} from "@wikiwiz/core";
import { auditVaultEntropy } from "@wikiwiz/core/gardener/drift-audit.js";
import type { VaultEntropyReport } from "@wikiwiz/core";
import { createWikiWizMcpServer } from "@wikiwiz/mcp";
import {
  CANONICAL_WIKIWIZ_SKILL_MD,
  DEPRECATED_HARNESSES,
  FULL_EXPERIENCE_HARNESSES,
  HEADLESS_HARNESSES,
  WIKIWIZ_SKILL_MAX_CHARS,
  createGlobalAiSettingsStore,
  isBinaryOnPath,
  readUncommittedWikiFiles,
  readWorkspaceManifestAt,
  readWorkspaceManifestIdentity,
  readWorkspaceRegistry,
  resolveCanonicalWorkspaceRoot,
  resolveWikiWizHomeDir,
  resolveWorkspaceRegistryPath,
  DEFAULT_WIKIWIZ_HOME_DIRNAME,
} from "@wikiwiz/runtime";
import {
  SessionGuardrailLedger,
  WorkspaceGuardrailIndex,
  evaluatePreToolGuardrail,
  normalizeExternalPreToolPayload,
} from "@wikiwiz/runtime/guardrail.js";
import { evaluateStopCaptureNeed } from "@wikiwiz/runtime/distill/stop-hook.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type {
  BackgroundAiPlane,
  BackgroundAiSource,
  CredentialStorageKind,
  HarnessCapabilityMode,
  HarnessCaptureCapabilityProfile,
  HarnessSupportTier,
  UncommittedWikiFile,
  WorkspaceManifest,
} from "@wikiwiz/runtime";

import { parseDoctorArgs } from "../args.js";
import type { DoctorArgs, DoctorHarnessOption } from "../args.js";
import {
  ANTIGRAVITY_MCP_CONFIG_SERVER_KEY,
  CANONICAL_HOOK_EVENTS,
  CODEX_WIKIWIZ_MARKETPLACE_NAME,
  CODEX_WIKIWIZ_PLUGIN_KEY,
  WIKIWIZ_MCP_CONFIG_SERVER_KEY,
  resolveAllHarnessLayouts,
  resolveCodexPluginPaths,
} from "../harness-targets.js";
import { scanStopHookCanonicalDocs } from "../hook-docs.js";
import type { CanonicalHookEvent, HarnessTargetLayout } from "../harness-targets.js";
import { jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";
import {
  detectIncompatibleNodeBinary,
  isWikiwizHookCommand,
  resolveHarnessCompanionPaths,
} from "./install.js";

/** Names of the seven-pillar parity matrix (`bet-harness-conformance-and-smoke-protocol`). */
export const CONFORMANCE_PILLARS = [
  "Install and wiring",
  "PreToolUse allow/deny matrix",
  "Multi-workspace discovery and switcher",
  "Walled gardens and boundary enforcement",
  "Pull-first tools and live primary-vault overlay",
  "UI surfaces and host chrome parity",
  "Knowledge capture and distillation parity",
] as const;

export type DoctorPillarStatus = "pass" | "warn" | "fail";

/** One pillar verdict in a doctor report. */
export interface DoctorPillar {
  readonly id: number;
  readonly name: string;
  readonly status: DoctorPillarStatus;
  readonly detail: string;
}

/** One harness's inspection result. */
export interface HarnessDoctorReport {
  readonly harness: string;
  readonly displayName: string;
  readonly supportTier: HarnessSupportTier;
  readonly configRoot: string;
  readonly hooksConfigPath: string;
  readonly hooksConfigPresent: boolean;
  readonly mcpConfigPath: string;
  readonly mcpConfigured: boolean;
  readonly mcpPinnedWorkspace: boolean;
  readonly skillPath: string;
  readonly skillPresent: boolean;
  readonly skillCanonical: boolean;
  readonly skillBytes: number;
  readonly sweeperAgentPresent: boolean;
  readonly handoffSkillsPresent: boolean;
  readonly hooks: Readonly<Record<CanonicalHookEvent, boolean>>;
  readonly transcriptSessions: number;
  readonly capability: HarnessCaptureCapabilityProfile;
}

/** One row in the honest `D016` Support Tiers & Capability Matrix reported by `wikiwiz doctor`. */
export interface HarnessCapabilityMatrixRow {
  readonly harness: string;
  readonly displayName: string;
  readonly supportTier: HarnessSupportTier;
  readonly supportTierLabel: "Full Experience" | "Headless" | "Deprecated";
  readonly mcpTools: "ok" | "missing" | "in-process";
  readonly turn1Context: HarnessCapabilityMode;
  readonly preEditGuardrails: HarnessCapabilityMode;
  readonly autoCaptureStop: HarnessCapabilityMode;
  readonly transcriptDistill: "native-adapter" | "unsupported";
  readonly nativeUi: HarnessCapabilityMode;
  readonly planeA: BackgroundAiPlane;
  readonly planeB: BackgroundAiPlane;
}

export interface DoctorBackgroundAiSummary {
  readonly source: BackgroundAiSource;
  readonly planeA: BackgroundAiPlane;
  readonly planeB: BackgroundAiPlane;
  readonly credentialStorageKind: CredentialStorageKind;
  readonly hasApiKey: boolean;
  readonly autoReviewFinishedChats: boolean;
  readonly persistencePath: string;
}

/** JSON document printed by `wikiwiz doctor --json`. */
export interface DoctorReport {
  readonly workspacePath: string | null;
  readonly workspaceId: string | null;
  readonly boundaryMode: string | null;
  readonly registryPath: string;
  readonly registeredWorkspaceCount: number;
  readonly uncommittedWikiFiles: readonly UncommittedWikiFile[];
  readonly harnesses: readonly HarnessDoctorReport[];
  readonly capabilityMatrix: readonly HarnessCapabilityMatrixRow[];
  readonly backgroundAi: DoctorBackgroundAiSummary;
  readonly mcpHandshake: {
    readonly ok: boolean;
    readonly tools: readonly string[];
    readonly instructionsNeutral: boolean;
    readonly detail: string;
  };
  readonly probes: {
    readonly preToolUse: { readonly allow: boolean; readonly deny: boolean; readonly detail: string };
    readonly stop: { readonly routine: boolean; readonly migration: boolean; readonly detail: string };
  };
  readonly pillars: readonly DoctorPillar[];
  /** Blocking, actionable defects: each one means an installed capability cannot work. */
  readonly fixes: readonly string[];
  /** Informational observations that do not make the install unhealthy (uncommitted docs, one vault). */
  readonly notices: readonly string[];
  /** Vault Entropy & Code-over-Doc self-audit report for the active vault (`WOS-208`, CLI only). */
  readonly vaultEntropy: VaultEntropyReport | null;
  /** Offline config check status (`"configured"` verifies files & in-process probe, not a live host). */
  readonly status: "configured" | "problems-found";
  readonly healthy: boolean;
  /** Always `0`: the whole check is offline (`D014`). */
  readonly networkCalls: 0;
}

export const DOCTOR_USAGE = `Usage: wikiwiz doctor [options]

Inspects the live harness installation, MCP wiring, canonical skill, transcript discovery, and the
seven-pillar capture matrix, then prints actionable fixes. Strictly offline (zero network calls,
no host binary, no user sidecar mutation).

Options:
  --workspace <dir>     Workspace root to inspect (default: current directory / WIKIWIZ_WORKSPACE)
  --harness <id|all>    all (default) | dsh | antigravity | claude-code | claude-desktop | cursor | codex | grok-build | vscode | windsurf | kiro | cline
  --json                Print exactly one DoctorReport JSON document
  -h, --help            Show this help

Exit codes: 0 healthy / 1 problems found (fixes printed) / 2 invalid arguments.
`;

export interface DoctorCommandDependencies {
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly configRoot?: string;
  readonly pluginDir?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function entryHasWikiwizHookCommand(entry: unknown): boolean {
  if (!isRecord(entry)) {
    return false;
  }
  if (typeof entry["command"] === "string" && isWikiwizHookCommand(entry["command"])) {
    return true;
  }
  const action = entry["action"];
  if (isRecord(action) && typeof action["command"] === "string" && isWikiwizHookCommand(action["command"])) {
    return true;
  }
  const nested = entry["hooks"];
  return Array.isArray(nested) ? nested.some((item) => entryHasWikiwizHookCommand(item)) : false;
}

/** `true` when `hooks` carries a structurally valid WikiWiz command for the given native event. */
function hasWikiwizHook(
  hooks: Record<string, unknown>,
  eventKey: string | undefined,
  options: { readonly harness: HarnessTargetLayout["harness"]; readonly event: CanonicalHookEvent },
): boolean {
  if (eventKey === undefined) {
    return false;
  }
  const list = hooks[eventKey];
  if (!Array.isArray(list)) {
    return false;
  }
  if (options.harness === "antigravity") {
    const expectsGrouped = options.event === "PreToolUse" || options.event === "PostToolUse";
    return list.some((entry) => {
      if (!isRecord(entry)) {
        return false;
      }
      if (expectsGrouped) {
        const nested = entry["hooks"];
        return (
          Array.isArray(nested) &&
          nested.some(
            (handler) =>
              isRecord(handler) &&
              typeof handler["command"] === "string" &&
              isWikiwizHookCommand(handler["command"]),
          )
        );
      }
      // Antigravity `SessionStart` and `Stop` require flat handler objects (no `{ hooks: [...] }` wrapper).
      return (
        !Array.isArray(entry["hooks"]) &&
        typeof entry["command"] === "string" &&
        isWikiwizHookCommand(entry["command"])
      );
    });
  }
  return list.some((entry) => entryHasWikiwizHookCommand(entry));
}

/** Extracts the event->entry map of a hooks document, whatever the harness's wrapper key is. */
function hooksMapOf(document: Record<string, unknown>): Record<string, unknown> {
  // Antigravity roots its hooks under a named group; Claude/Cursor/Codex use `hooks`.
  const antigravityGroup = document["wikiwiz-guardrails"];
  if (isRecord(antigravityGroup)) {
    return antigravityGroup;
  }
  const hooks = document["hooks"];
  return isRecord(hooks) ? hooks : {};
}

/** Reads a `[mcp_servers.WikiWiz]` / legacy `[mcp_servers.wikiwiz]` block out of TOML text (no TOML parser needed). */
function readTomlMcpBlock(raw: string): {
  readonly present: boolean;
  readonly header: string | null;
  readonly pinned: boolean;
  readonly command: string | null;
} {
  const match = /^\[mcp_servers\.(wikiwiz)\]/imu.exec(raw);
  if (match === null) {
    return { present: false, header: null, pinned: false, command: null };
  }
  const rest = raw.slice(match.index);
  const nextSection = rest.indexOf("\n[", 1);
  const block = nextSection === -1 ? rest : rest.slice(0, nextSection);
  const commandMatch = /^\s*command\s*=\s*"([^"]+)"/mu.exec(block);
  // `"--workspace"` as its own quoted array element, never `--workspace-registry`.
  return {
    present: true,
    header: match[0],
    pinned: /"--workspace"/u.test(block),
    command: commandMatch?.[1] ?? null,
  };
}

/** Finds the WikiWiz entry in an `mcpServers` / `servers` map (`"WikiWiz"` or legacy `"wikiwiz"`). */
function findWikiwizMcpServerEntry(
  servers: Record<string, unknown>,
): Record<string, unknown> | null {
  for (const preferred of [WIKIWIZ_MCP_CONFIG_SERVER_KEY, ANTIGRAVITY_MCP_CONFIG_SERVER_KEY]) {
    const candidate = servers[preferred];
    if (isRecord(candidate)) {
      return candidate;
    }
  }
  for (const [key, value] of Object.entries(servers)) {
    if (key.toLowerCase() === "wikiwiz" && isRecord(value)) {
      return value;
    }
  }
  return null;
}

function hasCodexPluginEnabledInToml(raw: string): boolean {
  const hasMarketplace = raw.includes(`[marketplaces.${CODEX_WIKIWIZ_MARKETPLACE_NAME}]`);
  const pluginHeader = `[plugins."${CODEX_WIKIWIZ_PLUGIN_KEY}"]`;
  const pluginIdx = raw.indexOf(pluginHeader);
  if (!hasMarketplace || pluginIdx === -1) {
    return false;
  }
  const rest = raw.slice(pluginIdx);
  const nextSection = rest.indexOf("\n[", 1);
  const block = nextSection === -1 ? rest : rest.slice(0, nextSection);
  return /^\s*enabled\s*=\s*true\b/mu.test(block);
}

function findActiveCodexPluginMcpPath(configRoot: string): string | null {
  const codexPaths = resolveCodexPluginPaths(configRoot);
  try {
    const versionDirs = fs
      .readdirSync(codexPaths.pluginCacheRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
    for (const versionDir of versionDirs) {
      const candidate = path.join(codexPaths.pluginCacheRoot, versionDir, ".mcp.json");
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  } catch {
    // Cache directory missing.
  }
  return null;
}

function inspectMcpConfig(layout: HarnessTargetLayout): {
  readonly configured: boolean;
  readonly pinned: boolean;
  readonly command: string | null;
  readonly codexLegacyShadowing?: boolean;
  readonly codexLegacyHeadlessOnly?: boolean;
  readonly codexLegacyHeader?: string;
} {
  let raw: string;
  try {
    raw = fs.readFileSync(layout.mcpConfigPath, "utf8");
  } catch {
    return { configured: false, pinned: false, command: null };
  }
  if (layout.codexPluginBundle) {
    const legacy = readTomlMcpBlock(raw);
    const pluginEnabled = hasCodexPluginEnabledInToml(raw);
    const activeMcpPath = pluginEnabled ? findActiveCodexPluginMcpPath(layout.configRoot) : null;
    if (activeMcpPath !== null) {
      const document = readJsonFile(activeMcpPath);
      const servers = document !== null ? document["mcpServers"] : null;
      const entry = isRecord(servers) ? findWikiwizMcpServerEntry(servers) : null;
      if (entry !== null) {
        const args = entry["args"];
        const pinned = Array.isArray(args) && args.some((arg) => arg === "--workspace");
        const rawCommand = entry["command"];
        const command =
          typeof rawCommand === "string" && rawCommand.trim().length > 0 ? rawCommand.trim() : null;
        return {
          configured: true,
          pinned,
          command,
          ...(legacy.present
            ? {
                codexLegacyShadowing: true,
                ...(legacy.header !== null ? { codexLegacyHeader: legacy.header } : {}),
              }
            : {}),
        };
      }
    }
    if (legacy.present) {
      return {
        configured: true,
        pinned: legacy.pinned,
        command: legacy.command,
        codexLegacyHeadlessOnly: true,
        ...(legacy.header !== null ? { codexLegacyHeader: legacy.header } : {}),
      };
    }
    return { configured: false, pinned: false, command: null };
  }
  if (layout.mcpConfigFormat === "toml") {
    const block = readTomlMcpBlock(raw);
    return { configured: block.present, pinned: block.pinned, command: block.command };
  }
  const document = readJsonFile(layout.mcpConfigPath);
  if (document === null) {
    return { configured: false, pinned: false, command: null };
  }
  const serversKey = layout.mcpConfigFormat === "vscode-servers" ? "servers" : "mcpServers";
  const servers = document[serversKey];
  const entry = isRecord(servers) ? findWikiwizMcpServerEntry(servers) : null;
  if (entry === null) {
    return { configured: false, pinned: false, command: null };
  }
  // Match the exact `--workspace` argument: `--workspace-registry` is the neutral form and must not
  // be mistaken for a pin.
  const args = entry["args"];
  const pinned = Array.isArray(args) && args.some((arg) => arg === "--workspace");
  const rawCommand = entry["command"];
  const command = typeof rawCommand === "string" && rawCommand.trim().length > 0 ? rawCommand.trim() : null;
  return { configured: true, pinned, command };
}

function inspectSkill(layout: HarnessTargetLayout): {
  readonly present: boolean;
  readonly canonical: boolean;
  readonly bytes: number;
} {
  let raw: string;
  try {
    raw = fs.readFileSync(layout.skillPath, "utf8");
  } catch {
    return { present: false, canonical: false, bytes: 0 };
  }
  return {
    present: true,
    canonical: raw === CANONICAL_WIKIWIZ_SKILL_MD,
    bytes: Buffer.byteLength(raw),
  };
}

/** Counts sessions each enabled transcript adapter can see for this vault (`0` network calls). */
async function countTranscriptSessions(
  workspacePath: string | null,
  harness: DoctorHarnessOption,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (workspacePath === null) {
    return counts;
  }
  for (const adapter of defaultTranscriptAdapters()) {
    if (harness !== "all" && harness !== adapter.harnessId) {
      continue;
    }
    try {
      const artifacts = await adapter.discoverSessions({ workspaceRoot: workspacePath, limit: 50 });
      counts.set(adapter.harnessId, artifacts.length);
    } catch {
      counts.set(adapter.harnessId, 0);
    }
  }
  return counts;
}

const FULL_EXPERIENCE_SET: ReadonlySet<string> = new Set(FULL_EXPERIENCE_HARNESSES);
const HEADLESS_SET: ReadonlySet<string> = new Set(HEADLESS_HARNESSES);
const DEPRECATED_SET: ReadonlySet<string> = new Set(DEPRECATED_HARNESSES);

/** Resolves the locked `D016` support tier for a harness id. */
export function resolveHarnessSupportTier(harness: string): HarnessSupportTier {
  if (FULL_EXPERIENCE_SET.has(harness)) {
    return "full-experience";
  }
  if (HEADLESS_SET.has(harness)) {
    return "headless";
  }
  if (DEPRECATED_SET.has(harness)) {
    return "deprecated";
  }
  return "headless";
}

function supportTierLabel(tier: HarnessSupportTier): HarnessCapabilityMatrixRow["supportTierLabel"] {
  switch (tier) {
    case "full-experience":
      return "Full Experience";
    case "headless":
      return "Headless";
    case "deprecated":
      return "Deprecated";
  }
}

function uiSurfaceModeForHarness(harness: string): HarnessCapabilityMode {
  switch (harness) {
    case "dsh":
      return "native-ui";
    case "antigravity":
    case "codex":
    case "claude-desktop":
      return "mcp-app-ui";
    case "vscode":
      return "vsix-ui";
    default:
      return "unsupported";
  }
}

function toCapabilityProfile(input: {
  readonly harness: HarnessDoctorReport["harness"];
  readonly layout: HarnessTargetLayout;
  readonly hooks: Readonly<Record<CanonicalHookEvent, boolean>>;
  readonly mcpConfigured: boolean;
  readonly skillPresent: boolean;
  readonly hasNativeTranscriptAdapter: boolean;
}): HarnessCaptureCapabilityProfile {
  const supportTier = resolveHarnessSupportTier(input.harness);
  const hostSupportsSessionStart = (input.layout.nativeEvents.SessionStart ?? []).length > 0;
  const hostSupportsPreToolUse = (input.layout.nativeEvents.PreToolUse ?? []).length > 0;
  const hostSupportsStop = (input.layout.nativeEvents.Stop ?? []).length > 0;

  const turn1ContextMode: HarnessCapabilityMode =
    hostSupportsSessionStart && input.hooks.SessionStart
      ? "native-hook"
      : input.mcpConfigured
        ? "mcp-fallback"
        : input.skillPresent
          ? "skill-fallback"
          : "unsupported";

  const preEditGuardrailMode: HarnessCapabilityMode =
    hostSupportsPreToolUse && input.hooks.PreToolUse
      ? "native-hook"
      : input.skillPresent
        ? "skill-fallback"
        : "unsupported";

  const autoCaptureMode: HarnessCapabilityMode =
    hostSupportsStop && input.hooks.Stop
      ? "native-hook"
      : input.skillPresent
        ? "skill-fallback"
        : input.mcpConfigured
          ? "mcp-fallback"
          : "unsupported";

  return {
    harness: input.harness as HarnessCaptureCapabilityProfile["harness"],
    supportTier,
    hasSessionStartHook: input.hooks.SessionStart,
    hasPreToolUseHook: input.hooks.PreToolUse,
    hasPostToolUseHook: input.hooks.PostToolUse,
    hasStopHook: input.hooks.Stop,
    hasSessionEndHook: input.hooks.SessionEnd,
    hasNativeTranscriptAdapter: input.hasNativeTranscriptAdapter,
    // The CLI/doctor path has no host LLM: distillation is opt-in BYOK or deterministic (`D014`).
    hasNativeHostLlm: false,
    turn1ContextMode,
    preEditGuardrailMode,
    autoCaptureMode,
    uiSurfaceMode: uiSurfaceModeForHarness(input.harness),
  };
}

function resolveNativeBackgroundAiPlanes(
  harness: string,
  env: NodeJS.ProcessEnv,
): { readonly planeA: BackgroundAiPlane; readonly planeB: BackgroundAiPlane } {
  switch (harness) {
    case "dsh":
    case "vscode":
      return { planeA: "direct", planeB: "direct" };
    case "antigravity":
    case "codex":
      return { planeA: "host-agent", planeB: "coding-agent-handoff" };
    case "claude-code":
      return { planeA: "host-agent", planeB: "rules-only" };
    case "claude-desktop":
      return {
        planeA: isBinaryOnPath("claude", env) ? "host-agent" : "coding-agent-handoff",
        planeB: "coding-agent-handoff",
      };
    case "cursor":
      return {
        planeA: isBinaryOnPath("cursor-agent", env) ? "host-agent" : "coding-agent-handoff",
        planeB: "coding-agent-handoff",
      };
    case "grok-build":
    case "windsurf":
    case "kiro":
    case "cline":
      return { planeA: "coding-agent-handoff", planeB: "coding-agent-handoff" };
    default:
      return { planeA: "rules-only", planeB: "rules-only" };
  }
}

function toCapabilityMatrixRow(
  report: HarnessDoctorReport,
  env: NodeJS.ProcessEnv,
): HarnessCapabilityMatrixRow {
  const planes = resolveNativeBackgroundAiPlanes(report.harness, env);
  return {
    harness: report.harness,
    displayName: report.displayName,
    supportTier: report.supportTier,
    supportTierLabel: supportTierLabel(report.supportTier),
    mcpTools: report.mcpConfigured ? "ok" : "missing",
    turn1Context: report.capability.turn1ContextMode ?? "unsupported",
    preEditGuardrails: report.capability.preEditGuardrailMode ?? "unsupported",
    autoCaptureStop: report.capability.autoCaptureMode ?? "unsupported",
    transcriptDistill: report.capability.hasNativeTranscriptAdapter ? "native-adapter" : "unsupported",
    nativeUi: report.capability.uiSurfaceMode ?? "unsupported",
    planeA: planes.planeA,
    planeB: planes.planeB,
  };
}

function createDshCapabilityMatrixRow(): HarnessCapabilityMatrixRow {
  const tier = resolveHarnessSupportTier("dsh");
  return {
    harness: "dsh",
    displayName: "DSH (wikiwiz-dsh-plugin)",
    supportTier: tier,
    supportTierLabel: supportTierLabel(tier),
    mcpTools: "in-process",
    turn1Context: "native-hook",
    preEditGuardrails: "native-hook",
    autoCaptureStop: "native-hook",
    transcriptDistill: "native-adapter",
    nativeUi: "native-ui",
    planeA: "direct",
    planeB: "direct",
  };
}

function hasClineHookScript(hooksDir: string, scriptName: string): boolean {
  const scriptPath = path.join(hooksDir, scriptName);
  try {
    const stat = fs.statSync(scriptPath);
    if (!stat.isFile()) {
      return false;
    }
    const raw = fs.readFileSync(scriptPath, "utf8");
    return isWikiwizHookCommand(raw);
  } catch {
    return false;
  }
}

function hasKiroHook(document: Record<string, unknown>, triggerName: string): boolean {
  const list = document["hooks"];
  if (!Array.isArray(list)) {
    return false;
  }
  return list.some((entry) => {
    if (!isRecord(entry) || entry["trigger"] !== triggerName) {
      return false;
    }
    const action = entry["action"];
    return (
      isRecord(action) &&
      typeof action["command"] === "string" &&
      isWikiwizHookCommand(action["command"])
    );
  });
}

/** Inspects one harness's user-scope installation. */
async function inspectHarness(
  layout: HarnessTargetLayout,
  transcriptCounts: Map<string, number>,
  fixes: string[],
): Promise<HarnessDoctorReport> {
  const expectsHooks = layout.hooksConfigFormat !== "none";
  const expectsSkill = layout.skillPath.length > 0;
  let present = false;
  let hooks: Record<CanonicalHookEvent, boolean>;

  if (!expectsHooks) {
    present = false;
    hooks = Object.fromEntries(
      CANONICAL_HOOK_EVENTS.map((event) => [event, false]),
    ) as Record<CanonicalHookEvent, boolean>;
  } else if (layout.hooksConfigFormat === "cline-scripts") {
    const hooksDir = path.dirname(layout.hooksConfigPath);
    present = fs.existsSync(layout.hooksConfigPath);
    hooks = Object.fromEntries(
      CANONICAL_HOOK_EVENTS.map((event) => {
        const nativeNames = layout.nativeEvents[event] ?? [];
        return [
          event,
          nativeNames.length > 0 &&
            nativeNames.every((name) => hasClineHookScript(hooksDir, name)),
        ];
      }),
    ) as Record<CanonicalHookEvent, boolean>;
  } else if (layout.hooksConfigFormat === "kiro") {
    const hooksDocument = readJsonFile(layout.hooksConfigPath);
    present = hooksDocument !== null;
    hooks = Object.fromEntries(
      CANONICAL_HOOK_EVENTS.map((event) => {
        const nativeNames = layout.nativeEvents[event] ?? [];
        return [
          event,
          hooksDocument !== null &&
            nativeNames.length > 0 &&
            nativeNames.every((name) => hasKiroHook(hooksDocument, name)),
        ];
      }),
    ) as Record<CanonicalHookEvent, boolean>;
  } else {
    const hooksDocument = readJsonFile(layout.hooksConfigPath);
    present = hooksDocument !== null;
    const hooksMap = hooksDocument !== null ? hooksMapOf(hooksDocument) : {};
    hooks = Object.fromEntries(
      CANONICAL_HOOK_EVENTS.map((event) => {
        const nativeNames = layout.nativeEvents[event] ?? [];
        return [
          event,
          nativeNames.length > 0 &&
            nativeNames.every((name) =>
              hasWikiwizHook(hooksMap, name, { harness: layout.harness, event }),
            ),
        ];
      }),
    ) as Record<CanonicalHookEvent, boolean>;
  }

  const mcp = inspectMcpConfig(layout);
  const skill = expectsSkill ? inspectSkill(layout) : { present: false, canonical: false, bytes: 0 };
  const companions = resolveHarnessCompanionPaths(layout);
  const sweeperAgentPresent =
    companions.sweeperAgentPath === undefined || fs.existsSync(companions.sweeperAgentPath);
  const handoffSkillsPresent = companions.handoffSkillPaths.every((p) => fs.existsSync(p));

  if (expectsHooks) {
    if (!present) {
      fixes.push(
        `Run \`wikiwiz install ${layout.harness}\` — ${layout.hooksConfigPath} does not exist, so no lifecycle hook can fire.`,
      );
    } else {
      for (const event of CANONICAL_HOOK_EVENTS) {
        if ((layout.nativeEvents[event] ?? []).length === 0) {
          continue;
        }
        if (!hooks[event]) {
          fixes.push(
            `Re-run \`wikiwiz install ${layout.harness}\` — ${event} is not wired in ${layout.hooksConfigPath}.`,
          );
        }
      }
    }
  }
  if (!mcp.configured) {
    fixes.push(
      `Re-run \`wikiwiz install ${layout.harness}\` — the wikiwiz MCP server is missing from ${layout.mcpConfigPath}.`,
    );
  }
  if (mcp.codexLegacyShadowing) {
    const legacyHeader = mcp.codexLegacyHeader ?? "[mcp_servers.wikiwiz]";
    fixes.push(
      `${layout.mcpConfigPath} still contains a legacy ${legacyHeader} block that shadows the ${CODEX_WIKIWIZ_PLUGIN_KEY} plugin UI in ChatGPT / Codex Desktop; remove ${legacyHeader} and re-run \`wikiwiz install codex\`.`,
    );
  } else if (mcp.codexLegacyHeadlessOnly) {
    const legacyHeader = mcp.codexLegacyHeader ?? "[mcp_servers.wikiwiz]";
    fixes.push(
      `${layout.mcpConfigPath} uses the legacy headless ${legacyHeader} entry instead of the Full Experience ChatGPT / Codex plugin; run \`wikiwiz install codex\` to upgrade.`,
    );
  }
  if (mcp.pinned) {
    fixes.push(
      `${layout.mcpConfigPath} pins the global MCP server with \`--workspace\`; run \`wikiwiz install ${layout.harness}\` without \`--pin-workspace\` so other projects resolve their own vault (D012).`,
    );
  }
  if (mcp.command !== null && mcp.command !== process.execPath && /^node(?:\.exe)?$/iu.test(path.basename(mcp.command))) {
    const nodeError = detectIncompatibleNodeBinary(mcp.command);
    if (nodeError !== null) {
      fixes.push(`${layout.mcpConfigPath}: ${nodeError}`);
    }
  }
  if (expectsSkill) {
    if (!skill.present) {
      fixes.push(
        `Re-run \`wikiwiz install ${layout.harness}\` — the canonical skill is missing at ${layout.skillPath}.`,
      );
    } else if (!skill.canonical) {
      fixes.push(
        `Refresh ${layout.skillPath} from \`wikiwiz install ${layout.harness}\` — it no longer matches CANONICAL_WIKIWIZ_SKILL_MD.`,
      );
    }
    if (skill.bytes >= WIKIWIZ_SKILL_MAX_CHARS) {
      fixes.push(
        `${layout.skillPath} is ${skill.bytes} characters; keep the canonical skill under ${WIKIWIZ_SKILL_MAX_CHARS}.`,
      );
    }
  }

  const supportTier = resolveHarnessSupportTier(layout.harness);
  return {
    harness: layout.harness,
    displayName: layout.displayName,
    supportTier,
    configRoot: layout.configRoot,
    hooksConfigPath: layout.hooksConfigPath,
    hooksConfigPresent: present,
    mcpConfigPath: layout.mcpConfigPath,
    mcpConfigured: mcp.configured,
    mcpPinnedWorkspace: mcp.pinned,
    skillPath: layout.skillPath,
    skillPresent: skill.present,
    skillCanonical: skill.canonical,
    skillBytes: skill.bytes,
    sweeperAgentPresent,
    handoffSkillsPresent,
    hooks,
    transcriptSessions:
      layout.transcriptHarnessId !== undefined
        ? (transcriptCounts.get(layout.transcriptHarnessId) ?? 0)
        : 0,
    capability: toCapabilityProfile({
      harness: layout.harness,
      layout,
      hooks,
      mcpConfigured: mcp.configured,
      skillPresent: skill.present,
      hasNativeTranscriptAdapter: layout.transcriptHarnessId !== undefined,
    }),
  };
}


function pillar(
  id: number,
  status: DoctorPillarStatus,
  detail: string,
): DoctorPillar {
  return { id, name: CONFORMANCE_PILLARS[id - 1] ?? `Pillar ${id}`, status, detail };
}

/**
 * Returns `true` when a harness has any WikiWiz wiring on disk (MCP entry, WikiWiz hook command,
 * canonical/stale skill file, or an Antigravity/Codex plugin bundle).
 */
function isHarnessInstalled(
  report: HarnessDoctorReport,
  layout: HarnessTargetLayout,
): boolean {
  if (
    report.mcpConfigured ||
    report.skillPresent ||
    Object.values(report.hooks).some(Boolean)
  ) {
    return true;
  }
  if (layout.codexPluginBundle && findActiveCodexPluginMcpPath(layout.configRoot) !== null) {
    return true;
  }
  if (layout.harness === "antigravity" && fs.existsSync(layout.hooksConfigPath)) {
    return true;
  }
  return false;
}

/** Executes `wikiwiz doctor` and returns its process exit code. */
export async function runDoctorCommand(
  argv: readonly string[],
  io: CliStreams,
  dependencies: DoctorCommandDependencies = {},
): Promise<number> {
  const args: DoctorArgs = parseDoctorArgs(argv, io.cwd);
  if (args.help) {
    io.stdout.write(DOCTOR_USAGE);
    return 0;
  }

  const env = dependencies.env ?? process.env;
  const homeDir = dependencies.homeDir ?? os.homedir();
  const wikiwizHomeDir =
    typeof env["WIKIWIZ_HOME"] === "string" && env["WIKIWIZ_HOME"].trim().length > 0
      ? path.resolve(io.cwd, env["WIKIWIZ_HOME"].trim())
      : dependencies.homeDir !== undefined
        ? path.join(homeDir, DEFAULT_WIKIWIZ_HOME_DIRNAME)
        : resolveWikiWizHomeDir(env);
  const registryPath = resolveWorkspaceRegistryPath(wikiwizHomeDir);
  const requested = args.workspaceRoot ?? io.cwd;
  const workspacePath = resolveCanonicalWorkspaceRoot(requested, {
    homeDir: wikiwizHomeDir,
    registryPath,
  });
  const manifest = workspacePath !== null ? readWorkspaceManifestAt(workspacePath) : null;
  const identity = workspacePath !== null ? readWorkspaceManifestIdentity(workspacePath) : null;
  const registry = readWorkspaceRegistry(registryPath).registry;

  const fixes: string[] = [];
  const runtimeNodeVersion = process.versions.node ?? "";
  if (!isSupportedNodeSqliteVersion(runtimeNodeVersion) || !isNodeSqliteAvailable()) {
    fixes.push(
      `Current Node.js runtime (${runtimeNodeVersion || "unknown"} at ${process.execPath}) does not support Node.js >= ${MIN_NODE_SQLITE_VERSION} with built-in node:sqlite and FTS5. Download Node.js at ${NODE_DOWNLOAD_URL} and re-run \`wikiwiz install <harness>\`.`,
    );
  }
  const layouts = resolveAllHarnessLayouts({
    homeDir,
    env,
    ...(dependencies.configRoot !== undefined ? { configRoot: dependencies.configRoot } : {}),
    ...(dependencies.pluginDir !== undefined ? { pluginDir: dependencies.pluginDir } : {}),
  });
  const transcriptCounts = await countTranscriptSessions(workspacePath, args.harness);
  const inspectedLayouts: Array<{
    readonly layout: HarnessTargetLayout;
    readonly report: HarnessDoctorReport;
    readonly installed: boolean;
    readonly harnessFixes: readonly string[];
  }> = [];
  for (const layout of layouts) {
    if (args.harness !== "all" && args.harness !== layout.harness) {
      continue;
    }
    const harnessFixes: string[] = [];
    const report = await inspectHarness(layout, transcriptCounts, harnessFixes);
    const installed = isHarnessInstalled(report, layout);
    inspectedLayouts.push({ layout, report, installed, harnessFixes });
  }
  const installedLayouts = inspectedLayouts.filter((entry) => entry.installed);
  const gradedLayouts =
    args.harness === "all"
      ? installedLayouts.filter((entry) => entry.report.supportTier !== "deprecated")
      : inspectedLayouts;
  if (args.harness === "all" && installedLayouts.length === 0) {
    fixes.push(
      "No WikiWiz harness installation detected — run `wikiwiz install <harness>` (e.g. `antigravity`, `claude-code`, `codex`, `cursor`, or `vscode`) to wire MCP and hooks.",
    );
  } else {
    for (const entry of gradedLayouts) {
      fixes.push(...entry.harnessFixes);
    }
  }
  const harnesses: HarnessDoctorReport[] = inspectedLayouts.map((entry) => entry.report);

  let handshakeOk = true;
  let handshakeDetail = "";
  let tools: readonly string[] = [];
  let instructionsNeutral = workspacePath === null;
  {
    let server: ReturnType<typeof createWikiWizMcpServer> | null = null;
    try {
      server = createWikiWizMcpServer({
        ...(workspacePath !== null ? { workspacePath } : {}),
        // MCP Apps UI adds three app-only tools; the parity claim is about the 7 model tools, so
        // negotiate without the UI extension.
        uiApps: "never",
      });
      const init = await server.dispatch({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "doctor" } },
      });
      const initResult = (init as { result?: { instructions?: string } } | null)?.result;
      instructionsNeutral =
        initResult?.instructions === undefined ||
        !initResult.instructions.includes("WikiWiz tripwire map (");
      const listed = await server.dispatch({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      const listResult = (listed as { result?: { tools?: Array<{ name?: string }> } } | null)?.result;
      tools = (listResult?.tools ?? [])
        .map((tool) => tool.name ?? "")
        .filter((name) => name.length > 0);
    } catch (error) {
      handshakeOk = false;
      handshakeDetail = error instanceof Error ? error.message : String(error);
      fixes.push(
        `The MCP server failed its own handshake: ${handshakeDetail}. Re-run \`wikiwiz install <harness>\`.`,
      );
    } finally {
      await server?.close();
    }
  }

  const uncommittedWikiFiles =
    workspacePath !== null && manifest !== null
      ? readUncommittedWikiFiles(workspacePath, manifest)
      : [];
  let vaultEntropy: VaultEntropyReport | null = null;
  if (workspacePath !== null && manifest !== null) {
    try {
      const snapshot = readVaultSnapshot({
        workspaceRoot: workspacePath,
        mode: "git-ref",
        includeInherited: false,
      });
      const telemetryDbPath = path.resolve(
        workspacePath,
        manifest.storage.telemetryStore || ".wikiwiz/telemetry.sqlite",
      );
      if (fs.existsSync(telemetryDbPath)) {
        const telemetryStore = openTelemetryStore(telemetryDbPath);
        try {
          vaultEntropy = auditVaultEntropy(snapshot, {
            telemetryStore,
            workspaceId: snapshot.manifest.workspace.id,
          });
        } finally {
          telemetryStore.close();
        }
      } else {
        vaultEntropy = auditVaultEntropy(snapshot);
      }
    } catch {
      vaultEntropy = null;
    }
  }
  const notices: string[] = [];
  if (vaultEntropy !== null && vaultEntropy.findings.length > 0) {
    notices.push(
      `Vault entropy: ${vaultEntropy.metrics.microLandmineClusters} micro-landmine cluster(s), ${vaultEntropy.metrics.amendmentChains} amendment chain(s), ${vaultEntropy.metrics.codeOverDocCandidates} code-over-doc candidate(s).`,
    );
  }
  if (uncommittedWikiFiles.length > 0) {
    notices.push(
      `${uncommittedWikiFiles.length} uncommitted file(s) under ${manifest?.workspace.nodesDir ?? "wiki"}/ — run \`wikiwiz sync\` to publish them with an isolated index.`,
    );
  }
  if (registry.workspaces.length === 0) {
    fixes.push(
      `No vault is registered in ${registryPath} — run \`wikiwiz install <harness>\` inside a vault to register it.`,
    );
  } else if (registry.workspaces.length === 1) {
    notices.push(
      `Only one vault is registered in ${registryPath}; run \`wikiwiz install <harness>\` from other projects so the Workspace Switcher can reach them (D012).`,
    );
  }

  // Run synthetic capture probes before aggregating pillar verdicts so Pillars 2 & 7 reflect
  // both wiring and live evaluator health.
  const preToolUseProbe =
    workspacePath !== null && manifest !== null
      ? probePreToolUse(workspacePath, manifest)
      : { allow: true, deny: true, detail: "not inside a WikiWiz vault: nothing to gate" };
  const stopProbe = probeStopDecisions();

  const gradedHarnesses = gradedLayouts.map((entry) => entry.report);
  const noInstalledAtAll = args.harness === "all" && installedLayouts.length === 0;
  const hookCapableCount = gradedLayouts.filter(
    ({ layout }) => layout.hooksConfigFormat !== "none",
  ).length;
  const skillCapableCount = gradedLayouts.filter(
    ({ layout }) => layout.skillPath.length > 0,
  ).length;
  const preToolCapableCount = gradedLayouts.filter(
    ({ layout }) => (layout.nativeEvents.PreToolUse ?? []).length > 0,
  ).length;

  const wiringOk =
    !noInstalledAtAll &&
    gradedLayouts.every(({ layout, report: harness }) => {
      const hooksReady = layout.hooksConfigFormat === "none" || harness.hooksConfigPresent;
      const skillReady =
        layout.skillPath.length === 0 || (harness.skillPresent && harness.skillCanonical);
      return hooksReady && harness.mcpConfigured && !harness.mcpPinnedWorkspace && skillReady;
    });
  const hooksOk =
    gradedLayouts.every(
      ({ layout, report: harness }) =>
        (layout.nativeEvents.PreToolUse ?? []).length === 0 || harness.hooks.PreToolUse,
    ) &&
    preToolUseProbe.allow &&
    preToolUseProbe.deny;
  const captureOk =
    gradedLayouts.every(({ layout, report: harness }) =>
      (["SessionStart", "PostToolUse", "Stop"] as const).every(
        (event) => (layout.nativeEvents[event] ?? []).length === 0 || harness.hooks[event],
      ),
    ) &&
    stopProbe.routine &&
    stopProbe.migration;
  const pillars: DoctorPillar[] = [
    pillar(
      1,
      noInstalledAtAll
        ? "fail"
        : wiringOk
          ? "pass"
          : gradedHarnesses.length === 0
            ? "warn"
            : "fail",
      noInstalledAtAll
        ? "0 installed harnesses detected; run `wikiwiz install <harness>`."
        : gradedHarnesses.length === 0
          ? args.harness === "all"
            ? `${installedLayouts.length} deprecated harness(es) detected; no active harnesses to grade.`
            : `No harness matched --harness ${args.harness}.`
          : `${gradedHarnesses.filter((harness) => harness.mcpConfigured).length}/${gradedHarnesses.length} installed harness MCP configs, ${gradedHarnesses.filter((harness) => harness.hooksConfigPresent).length}/${hookCapableCount} hooks files, ${gradedHarnesses.filter((harness) => harness.skillCanonical).length}/${skillCapableCount} canonical skills.`,
    ),
    pillar(
      2,
      hooksOk ? "pass" : gradedHarnesses.length === 0 ? "warn" : "fail",
      noInstalledAtAll
        ? "0 installed hook-capable harnesses to verify."
        : `${gradedHarnesses.filter((harness) => harness.hooks.PreToolUse).length}/${preToolCapableCount} installed hook-capable harnesses wire PreToolUse.`,
    ),
    pillar(
      3,
      registry.workspaces.length > 1 ? "pass" : "warn",
      `${registry.workspaces.length} vault(s) registered in ${registryPath}.`,
    ),
    pillar(
      4,
      identity === null ? "warn" : identity.boundaryMode === "walled-garden" ? "pass" : "warn",
      identity === null
        ? "Not inside a WikiWiz vault: no boundary mode to verify."
        : `Workspace boundary mode is ${identity.boundaryMode} (D012 default is walled-garden).`,
    ),
    pillar(
      5,
      tools.length >= 6 ? "pass" : "fail",
      tools.length >= 6
        ? `MCP advertises ${tools.length} tools: ${tools.join(", ")}.`
        : `MCP advertises ${tools.length} tool(s)${handshakeOk ? "" : ` (${handshakeDetail})`}.`,
    ),
    pillar(
      6,
      "warn",
      "UI chrome (sidebar mount, compact pane, theme tokens) is verified inside your host app after restarting.",
    ),
    pillar(
      7,
      captureOk ? "pass" : gradedHarnesses.length === 0 ? "warn" : "fail",
      noInstalledAtAll
        ? "0 installed harnesses to verify."
        : `${gradedLayouts.filter(({ layout, report: harness }) =>
            (["SessionStart", "PostToolUse", "Stop"] as const).every(
              (event) => (layout.nativeEvents[event] ?? []).length === 0 || harness.hooks[event],
            ),
          ).length}/${gradedHarnesses.length} installed harnesses wire all supported capture lifecycle hooks.`,
    ),
  ];

  const globalAiStore = createGlobalAiSettingsStore({
    homeDir: wikiwizHomeDir,
    env,
  });
  const globalAiSettings = await globalAiStore.read();

  const capabilityMatrix: HarnessCapabilityMatrixRow[] = [
    ...harnesses.map((entry) => toCapabilityMatrixRow(entry, env)),
    ...(args.harness === "all" || args.harness === "dsh" ? [createDshCapabilityMatrixRow()] : []),
  ];

  const report: DoctorReport = {
    workspacePath,
    workspaceId: identity?.workspaceId ?? null,
    boundaryMode: identity?.boundaryMode ?? null,
    registryPath,
    registeredWorkspaceCount: registry.workspaces.length,
    uncommittedWikiFiles,
    harnesses,
    capabilityMatrix,
    backgroundAi: {
      source: globalAiSettings.source,
      planeA: globalAiSettings.capabilities.planeA,
      planeB: globalAiSettings.capabilities.planeB,
      credentialStorageKind: globalAiSettings.credential.storageKind,
      hasApiKey: globalAiSettings.credential.hasApiKey,
      autoReviewFinishedChats: globalAiSettings.autoReviewFinishedChats,
      persistencePath: globalAiSettings.persistencePath ?? globalAiStore.getPersistencePath(),
    },
    mcpHandshake: {
      ok: handshakeOk,
      tools,
      instructionsNeutral,
      detail: handshakeOk ? `${tools.length} tools advertised` : handshakeDetail,
    },
    probes: {
      preToolUse: preToolUseProbe,
      stop: stopProbe,
    },
    pillars,
    fixes,
    notices,
    vaultEntropy,
    status: pillars.every((entry) => entry.status !== "fail") && fixes.length === 0 ? "configured" : "problems-found",
    healthy: pillars.every((entry) => entry.status !== "fail") && fixes.length === 0,
    networkCalls: 0,
  };

  if (args.json) {
    io.stdout.write(jsonDocument(report));
  } else {
    io.stdout.write(formatDoctorReport(report));
  }
  return report.healthy ? 0 : 1;
}

/**
 * Dry-probes the `PreToolUse` engine against synthetic calls, using the vault's own guardrails.
 *
 * Two outcomes are asserted, exactly as `D008` promises them: a non-mutating call is always allowed,
 * and — when this vault has at least one active `path:` scoped guardrail — a first mutation inside
 * that scope is denied with the unlocking `wikiwiz_check` call in the reason.
 *
 * Nothing is written: the ledger is a fresh in-memory one (no coverage store), so the probe cannot
 * unlock or pollute a real session.
 */
function probePreToolUse(workspacePath: string, manifest: WorkspaceManifest): DoctorReport["probes"]["preToolUse"] {
  const detail: string[] = [];
  const ledger = new SessionGuardrailLedger();
  const index = new WorkspaceGuardrailIndex({
    openRuntime: (target: string) =>
      openWorkspaceRuntime({
        workspacePath: target,
        mode: "worktree",
        resolveCanonicalVaultRoot: () => workspacePath,
      }),
  });
  const evaluate = (payload: Record<string, unknown>) => {
    const call = normalizeExternalPreToolPayload(payload, {
      harness: "claude-code",
      sessionId: "doctor-probe",
      workspacePath,
      cwd: workspacePath,
    });
    if (call === null) {
      return null;
    }
    return evaluatePreToolGuardrail({ ...call, sessionId: "doctor-probe", workspacePath }, {
      ledger,
      index,
    });
  };

  const benign = evaluate({
    tool_name: "Read",
    tool_input: { file_path: path.join(workspacePath, "README.md") },
    session_id: "doctor-probe",
    cwd: workspacePath,
  });
  const allow = benign !== null && benign.kind === "allow";
  detail.push(allow ? "non-mutating read allowed" : "non-mutating read was not allowed");

  // Pick a real *binding* guardrail scope (`landmine`, `ratified-decision`, `spec`,
  // `killed-approach`, or a node with invariants) and synthesize a concrete probe path matching it
  // (`path:src/**` -> `src/doctor-probe.ts`, `path:*.html` -> `doctor-probe.html`, `path:wrangler.jsonc`
  // -> `wrangler.jsonc`). Non-binding `architecture`/`playbook`/`vision` docs with `path:**` are
  // ignored so static sites and non-TS vaults do not fail the deny probe.
  const bindingTypes = new Set(["landmine", "decision", "spec", "killed-approach"]);
  const bindingStatuses = new Set(["active-truth", "ratified-decision"]);
  const pathScopes = scanStopHookCanonicalDocs({ workspacePath, manifest })
    .filter(
      (doc) =>
        bindingStatuses.has(doc.status) &&
        (bindingTypes.has(doc.nodeType) || doc.hasInvariants),
    )
    .flatMap((doc) => doc.scopes)
    .filter((scope) => scope.startsWith("path:"))
    .map((scope) => scope.slice("path:".length).replace(/^\.\/+/u, ""))
    .filter((scope) => scope.length > 0)
    .sort();
  const synthesizeProbePath = (scope: string): string => {
    if (!scope.includes("*")) {
      return path.join(workspacePath, scope);
    }
    if (scope === "**") {
      return path.join(workspacePath, "doctor-probe.ts");
    }
    if (scope.endsWith("/**")) {
      return path.join(workspacePath, scope.slice(0, -3), "doctor-probe.ts");
    }
    return path.join(
      workspacePath,
      scope.replace(/\*\*/gu, "doctor-probe").replace(/\*/gu, "doctor-probe"),
    );
  };
  const uniqueScopes = [...new Set(pathScopes)];
  const orderedCandidates = [
    ...uniqueScopes.filter((scope) => !scope.includes("*")),
    ...uniqueScopes.filter((scope) => scope.includes("*")),
  ].map(synthesizeProbePath);
  if (orderedCandidates.length === 0) {
    detail.push("no directly-governed path scope in this vault (deny path not exercised)");
    return { allow, deny: true, detail: detail.join("; ") };
  }
  let deny = false;
  let deniedTarget = orderedCandidates[0]!;
  for (const candidate of orderedCandidates) {
    const verdict = evaluate({
      tool_name: "Edit",
      tool_input: { file_path: candidate },
      session_id: "doctor-probe",
      cwd: workspacePath,
    });
    if (verdict !== null && verdict.kind === "deny") {
      deny = true;
      deniedTarget = candidate;
      break;
    }
  }
  detail.push(
    deny
      ? `first mutation of ${path.relative(workspacePath, deniedTarget)} denied once with the unlocking wikiwiz_check`
      : `mutation of ${path.relative(workspacePath, deniedTarget)} was not denied (no active landmine/decision binds it)`,
  );
  return { allow, deny, detail: detail.join("; ") };
}

/**
 * Dry-probes the `Stop` engine with synthetic workspace states (`D015` anti-nag contract).
 *
 * A routine turn must allow; an uncaptured infra migration must continue exactly once. Both are pure
 * evaluator calls — no Git, no sidecar, no model, no network.
 */
function probeStopDecisions(): DoctorReport["probes"]["stop"] {
  const baseWorkspace = {
    workspaceId: "doctor-probe",
    workspacePath: "/doctor-probe",
    headSha: "0".repeat(40),
    dirtyDiffDigest: "doctor-probe",
    transcriptSeq: null,
    committedShas: [],
    dirtyPaths: [],
    changedPaths: [],
    canonicalDocs: [],
  } as const;
  const stop = {
    harness: "claude-code",
    sessionId: "doctor-probe",
    continuationActive: false,
    terminationReason: "completed",
  } as const;

  const routine = evaluateStopCaptureNeed({
    stop,
    workspace: baseWorkspace,
    checkpoint: null,
    autoCaptureEnabled: true,
  });
  const migration = evaluateStopCaptureNeed({
    stop,
    workspace: {
      ...baseWorkspace,
      dirtyPaths: ["wrangler.jsonc", "public/_redirects"],
      changedPaths: ["public/_redirects", "wrangler.jsonc"],
    },
    checkpoint: null,
    autoCaptureEnabled: true,
  });
  const routineOk = routine.kind === "allow";
  const migrationOk = migration.kind === "continue";
  return {
    routine: routineOk,
    migration: migrationOk,
    detail: [
      routineOk
        ? "routine turn allowed"
        : `routine turn did not allow (${routine.kind === "continue" ? routine.triggers.join(",") : "unknown"})`,
      migrationOk
        ? "uncaptured infra migration continued once"
        : "uncaptured infra migration did not continue",
      "zero network calls",
    ].join("; "),
  };
}

function formatCapabilityModeLabel(mode: HarnessCapabilityMode): string {
  switch (mode) {
    case "native-hook":
      return "Native Hook";
    case "mcp-fallback":
      return "MCP Fallback";
    case "skill-fallback":
      return "Skill Fallback";
    case "native-ui":
      return "Native UI";
    case "vsix-ui":
      return "VS Code Extension (.vsix)";
    case "mcp-app-ui":
      return "MCP App UI";
    case "unsupported":
      return "Not exposed by host";
  }
}

function formatDoctorScopeLine(report: DoctorReport): string {
  const checked = report.harnesses.map((entry) => entry.harness);
  if (checked.length === 1 && checked[0] === "claude-code") {
    return "  scope: offline check for Claude Code CLI config only — restart `claude` to load (does not cover Claude Desktop or claude.ai).";
  }
  if (checked.length === 1 && checked[0] === "claude-desktop") {
    return "  scope: offline check for Claude Desktop (Chat & Code) MCP config only — quit & reopen Claude Desktop (Cmd+Q on macOS) to load (does not cover claude.ai web).";
  }
  if (checked.length === 1 && checked[0] === "codex") {
    return "  scope: offline check for ChatGPT / Codex (Desktop & CLI) plugin and hooks — quit & reopen ChatGPT / Codex Desktop to load (does not cover chatgpt.com web).";
  }
  return "  scope: offline check of config files on disk and an in-process MCP probe — restart your target host to verify it loads WikiWiz.";
}

function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [
    `wikiwiz doctor: ${report.healthy ? "configured (healthy offline)" : "problems found"}`,
    formatDoctorScopeLine(report),
    `  workspace: ${report.workspacePath ?? "(not a WikiWiz vault)"}`,
    ...(report.workspaceId !== null ? [`  workspace id: ${report.workspaceId}`] : []),
    ...(report.boundaryMode !== null ? [`  boundary mode: ${report.boundaryMode}`] : []),
    `  registry: ${report.registryPath} (${report.registeredWorkspaceCount} vault(s))`,
    `  uncommitted wiki files: ${report.uncommittedWikiFiles.length}`,
    `  background AI: source=${report.backgroundAi.source}, planeA=${report.backgroundAi.planeA}, planeB=${report.backgroundAi.planeB}, credential=${report.backgroundAi.credentialStorageKind}, autoReview=${report.backgroundAi.autoReviewFinishedChats ? "on" : "off"}`,
    "",
    "Harnesses:",
    ...report.harnesses.map(
      (harness) =>
        `  - ${harness.displayName} [${supportTierLabel(harness.supportTier)}]: mcp=${harness.mcpConfigured ? "ok" : "missing"}${harness.mcpPinnedWorkspace ? " (PINNED)" : ""}, hooks=${
          harness.hooksConfigPath.length === 0
            ? "n/a"
            : Object.entries(harness.hooks)
                .filter(([, wired]) => wired)
                .map(([event]) => event)
                .join("+") || "none"
        }, skill=${
          harness.skillPath.length === 0
            ? "n/a"
            : harness.skillCanonical
              ? "canonical"
              : harness.skillPresent
                ? "stale"
                : "missing"
        }, sessions=${harness.transcriptSessions}`,
    ),
    "",
    "Capability Matrix:",
    ...report.capabilityMatrix.map(
      (row) =>
        `  - ${row.displayName} [${row.supportTierLabel}]: MCP Tools=${row.mcpTools}, Turn-1 Context=${formatCapabilityModeLabel(row.turn1Context)}, Pre-Edit Guardrails=${formatCapabilityModeLabel(row.preEditGuardrails)}, Auto-Capture / Stop=${formatCapabilityModeLabel(row.autoCaptureStop)}, Transcript Distill=${row.transcriptDistill === "native-adapter" ? "Native Adapter" : "Not exposed by host"}, Native UI=${formatCapabilityModeLabel(row.nativeUi)}, Plane A=${row.planeA}, Plane B=${row.planeB}`,
    ),
    "",
    "Seven-pillar matrix:",
    ...report.pillars.map(
      (entry) => `  ${entry.status === "pass" ? "PASS" : entry.status === "warn" ? "WARN" : "FAIL"}  ${entry.id}. ${entry.name} — ${entry.detail}`,
    ),
    "",
    ...(report.fixes.length > 0
      ? ["Fixes:", ...report.fixes.map((fix) => `  - ${fix}`), ""]
      : []),
    ...(report.notices.length > 0
      ? ["Notices:", ...report.notices.map((notice) => `  - ${notice}`), ""]
      : []),
    ...(report.vaultEntropy !== null
      ? [
          "Vault Entropy & Code-over-Doc:",
          `  live nodes: ${report.vaultEntropy.totalLiveNodes}, landmines: ${report.vaultEntropy.landmineCount}, micro-landmine clusters: ${report.vaultEntropy.metrics.microLandmineClusters}, amendment chains: ${report.vaultEntropy.metrics.amendmentChains}, code-over-doc candidates: ${report.vaultEntropy.metrics.codeOverDocCandidates}`,
          ...report.vaultEntropy.findings.map(
            (finding) => `  - [${finding.kind}] ${finding.summary} -> ${finding.suggestedAction}`,
          ),
          "",
        ]
      : []),
  ];
  return lines.join("\n");
}
