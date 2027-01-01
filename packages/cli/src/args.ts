/**
 * `util.parseArgs` flag specifications and validated command inputs for the `wikiwiz` CLI
 * (`WOS-12`, extended by `WOS-20` with the metabolism commands `harvest` / `garden`).
 *
 * Zero external CLI dependencies: parsing uses Node's built-in `util.parseArgs` (`D004`) and
 * every malformed invocation becomes a `CliUsageError`, which the dispatcher turns into exit
 * code `2` (the locked `wikiwiz verify` contract) without leaking a stack trace.
 */

import * as path from "node:path";
import { parseArgs } from "node:util";
import type { ParseArgsOptionsConfig } from "node:util";

import { AUDIENCE_POSTURES } from "@wikiwiz/core/contracts/compiler.js";
import { isScopeSelector } from "@wikiwiz/core/contracts/ontology.js";
import type { AudiencePosture, ScopeSelector, VaultReadMode } from "@wikiwiz/core";
import type { AutoSweepTriggerKind } from "@wikiwiz/runtime";

/** Mirror of `AUTO_SWEEP_TRIGGER_KINDS` kept local to `args.ts` so `cli.ts` never pulls `@wikiwiz/runtime` on hot-path startup. */
const SWEEP_TRIGGER_KINDS: readonly AutoSweepTriggerKind[] = [
  "idle",
  "on-open",
  "stop-hook",
  "session-end",
  "manual",
];

/** Exit code mandated for invalid CLI arguments (`wikiwiz verify` acceptance criteria). */
export const USAGE_EXIT_CODE = 2;

/** Thrown for any malformed invocation; the top-level dispatcher maps it to exit code `2`. */
export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

/**
 * Flags shared by every read-oriented command (`verify`, `index`, and the read side of
 * `compile`):
 * - `--ref <git-ref>`: canonical Git-ref snapshot to read.
 * - `--worktree`: read the current working tree instead (`D001` explicit local mode).
 * - `--workspace <dir>`: workspace root (defaults to the current working directory).
 * - `--json`: emit exactly one machine-readable JSON document on stdout.
 */
export interface CommonCommandArgs {
  readonly help: boolean;
  readonly workspaceRoot: string;
  readonly mode: VaultReadMode;
  readonly gitRef?: string;
  readonly json: boolean;
}

export type VerifyArgs = CommonCommandArgs;
export type IndexArgs = CommonCommandArgs;

/** Validated `wikiwiz compile` input. */
export interface CompileArgs extends CommonCommandArgs {
  readonly scopes: readonly ScopeSelector[];
  readonly posture: AudiencePosture;
  readonly tokenBudget?: number;
  readonly queryText?: string;
  readonly recordTelemetry: boolean;
}

/**
 * Flags shared by the three-speed metabolism commands (`harvest`, `garden`).
 *
 * These commands read canonical truth from the resolved Git ref only (never `--worktree`):
 * metabolism receipts and watermarks are keyed to the canonical commit lineage (`D001`), so a
 * drifted working tree must not silently feed the harvester/gardener.
 */
export interface MetabolismCommandArgs {
  readonly help: boolean;
  readonly workspaceRoot: string;
  readonly json: boolean;
  /** Inclusive lower bound of the harvest/garden scan window (ISO-8601 instant). */
  readonly sinceIso?: string;
  /** Exclusive-ish upper bound of the scan window (ISO-8601 instant; defaults to "now"). */
  readonly untilIso?: string;
  /** Tracker team key used when a live execution adapter is available (defaults to `"WOS"`). */
  readonly teamKey?: string;
  /** `true` unless `--no-linear` was passed: allow the live `linear://` execution adapter. */
  readonly linear: boolean;
  /** Compute the full report without staging proposals or advancing watermarks. */
  readonly dryRun: boolean;
}

/** Validated `wikiwiz harvest` input. */
export interface HarvestArgs extends MetabolismCommandArgs {
  /** Upper bound on staged proposals for this run (core defaults to the playbook band max). */
  readonly maxProposals?: number;
}

/** Validated `wikiwiz sweep` input (`D023` §6). */
export interface SweepArgs extends HarvestArgs {
  /** Sweep trigger kind driving cooldown rules (`manual` bypasses cooldown). */
  readonly trigger: AutoSweepTriggerKind;
  /** Enforce dirty + cooldown eligibility before executing (exit 0 when skipped). */
  readonly ifDirty: boolean;
  /** Background worker mode (implies `--if-dirty`, suppresses noisy non-JSON output). */
  readonly background: boolean;
  /** Sweep every registered vault in `~/.wikiwiz/registry.json`. */
  readonly allRegistered: boolean;
  /** Optional explicit registry file override for `--all-registered`. */
  readonly registryPath?: string;
}

/** Validated `wikiwiz garden` input. */
export interface GardenArgs extends MetabolismCommandArgs {
  /** Completed cut-line phases whose `non-goal` nodes the drift audit may archive. */
  readonly completedCutLinePhases: readonly string[];
}

const READ_OPTIONS = {
  ref: { type: "string" },
  worktree: { type: "boolean" },
  workspace: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const COMPILE_OPTIONS = {
  ref: READ_OPTIONS.ref,
  workspace: READ_OPTIONS.workspace,
  json: READ_OPTIONS.json,
  help: READ_OPTIONS.help,
  // `--worktree` is intentionally absent: `context.compile` always resolves canonical Git-ref
  // snapshots, so `--worktree` on `compile` is an invalid argument (exit `2`).
  scope: { type: "string", multiple: true },
  posture: { type: "string" },
  budget: { type: "string" },
  query: { type: "string" },
  "no-telemetry": { type: "boolean" },
} as const satisfies ParseArgsOptionsConfig;

/**
 * Flags shared by `harvest` and `garden`. `--ref` / `--worktree` are deliberately absent:
 * metabolism windows are always resolved against the canonical Git ref (`D001`).
 */
const METABOLISM_OPTIONS = {
  workspace: READ_OPTIONS.workspace,
  json: READ_OPTIONS.json,
  help: READ_OPTIONS.help,
  since: { type: "string" },
  until: { type: "string" },
  team: { type: "string" },
  "no-linear": { type: "boolean" },
  "dry-run": { type: "boolean" },
} as const satisfies ParseArgsOptionsConfig;

const HARVEST_OPTIONS = {
  ...METABOLISM_OPTIONS,
  "max-proposals": { type: "string" },
} as const satisfies ParseArgsOptionsConfig;

const GARDEN_OPTIONS = {
  ...METABOLISM_OPTIONS,
  "completed-phase": { type: "string", multiple: true },
} as const satisfies ParseArgsOptionsConfig;

/** Loose structural view of the parsed flags accepted by each command. */
interface ParsedFlags {
  readonly ref?: string;
  readonly worktree?: boolean;
  readonly workspace?: string;
  readonly json?: boolean;
  readonly help?: boolean;
  readonly scope?: readonly string[];
  readonly posture?: string;
  readonly budget?: string;
  readonly query?: string;
  readonly "no-telemetry"?: boolean;
  readonly since?: string;
  readonly until?: string;
  readonly team?: string;
  readonly "no-linear"?: boolean;
  readonly "dry-run"?: boolean;
  readonly "max-proposals"?: string;
  readonly "completed-phase"?: readonly string[];
}

function formatParseFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `invalid arguments: ${message}`;
}

function parseFlags(args: readonly string[], options: ParseArgsOptionsConfig): ParsedFlags {
  try {
    const { values } = parseArgs({
      args: [...args],
      options,
      allowPositionals: false,
      strict: true,
    });
    return values as ParsedFlags;
  } catch (error) {
    throw new CliUsageError(formatParseFailure(error));
  }
}

/**
 * Resolves the shared flags into validated command arguments.
 *
 * `--ref` and `--worktree` are mutually exclusive because they select contradictory snapshot
 * sources (`D001`): silently preferring one would make verification lie about what it read.
 */
function resolveCommon(flags: ParsedFlags, cwd: string): CommonCommandArgs {
  if (flags.worktree === true && flags.ref !== undefined) {
    throw new CliUsageError("--ref and --worktree are mutually exclusive");
  }
  if (flags.workspace !== undefined && flags.workspace.trim().length === 0) {
    throw new CliUsageError("--workspace requires a non-empty directory path");
  }
  let gitRef: string | undefined;
  if (flags.ref !== undefined) {
    const trimmed = flags.ref.trim();
    if (trimmed.length === 0) {
      throw new CliUsageError("--ref requires a non-empty Git ref");
    }
    gitRef = trimmed;
  }
  return {
    help: flags.help === true,
    workspaceRoot: path.resolve(cwd, flags.workspace ?? "."),
    mode: flags.worktree === true ? "worktree" : "git-ref",
    ...(gitRef !== undefined ? { gitRef } : {}),
    json: flags.json === true,
  };
}

/** Parses `wikiwiz verify` flags. */
export function parseVerifyArgs(args: readonly string[], cwd: string): VerifyArgs {
  return resolveCommon(parseFlags(args, READ_OPTIONS), cwd);
}

/** Parses `wikiwiz index` flags. */
export function parseIndexArgs(args: readonly string[], cwd: string): IndexArgs {
  return resolveCommon(parseFlags(args, READ_OPTIONS), cwd);
}

function parsePosture(raw: string | undefined): AudiencePosture {
  if (raw === undefined) {
    return "builder";
  }
  const postures: readonly string[] = AUDIENCE_POSTURES;
  if (!postures.includes(raw)) {
    throw new CliUsageError(
      `invalid --posture "${raw}"; expected one of ${AUDIENCE_POSTURES.join(", ")}`,
    );
  }
  return raw as AudiencePosture;
}

function parseBudget(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^[0-9]+$/.test(raw)) {
    throw new CliUsageError(
      `invalid --budget "${raw}"; expected a non-negative integer token count`,
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value)) {
    throw new CliUsageError(`invalid --budget "${raw}"; token count is too large`);
  }
  return value;
}

function parseScopes(rawScopes: readonly string[]): readonly ScopeSelector[] {
  if (rawScopes.length === 0) {
    throw new CliUsageError("compile requires at least one --scope <namespace:pattern>");
  }
  const scopes: ScopeSelector[] = [];
  for (const raw of rawScopes) {
    if (!isScopeSelector(raw)) {
      throw new CliUsageError(
        `invalid --scope "${raw}"; expected <path|gate|domain|surface|channel|persona>:<pattern>`,
      );
    }
    scopes.push(raw);
  }
  return scopes;
}

/** Parses `wikiwiz compile` flags. */
export function parseCompileArgs(args: readonly string[], cwd: string): CompileArgs {
  const flags = parseFlags(args, COMPILE_OPTIONS);
  const common = resolveCommon(flags, cwd);
  if (common.help) {
    // `--help` must succeed without demanding otherwise-required arguments.
    return {
      ...common,
      scopes: [],
      posture: "builder",
      recordTelemetry: true,
    };
  }
  const scopes = parseScopes(flags.scope ?? []);
  const posture = parsePosture(flags.posture);
  const tokenBudget = parseBudget(flags.budget);
  return {
    ...common,
    scopes,
    posture,
    ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    ...(flags.query !== undefined ? { queryText: flags.query } : {}),
    recordTelemetry: flags["no-telemetry"] !== true,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Metabolism commands (`harvest` / `garden`)                                                    */
/* -------------------------------------------------------------------------------------------- */

/** Validates one ISO-8601 instant flag, returning `undefined` when the flag was not supplied. */
function parseIsoInstantFlag(raw: string | undefined, flag: "--since" | "--until"): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliUsageError(`${flag} requires a non-empty ISO-8601 instant`);
  }
  if (!Number.isFinite(Date.parse(trimmed))) {
    throw new CliUsageError(
      `invalid ${flag} "${raw}"; expected an ISO-8601 instant such as 2026-11-27T13:00:00Z`,
    );
  }
  return trimmed;
}

/** Validates the optional tracker team key (`--team`). */
function parseTeamKey(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliUsageError("--team requires a non-empty tracker team key");
  }
  return trimmed;
}

/**
 * Resolves the flags shared by `harvest` and `garden`.
 *
 * `--help` short-circuits the value validations (exactly like `compile`), so help always exits
 * `0` while a malformed instant on a real invocation is a usage error (`2`) before any I/O.
 */
function resolveMetabolismCommon(flags: ParsedFlags, cwd: string): MetabolismCommandArgs {
  if (flags.workspace !== undefined && flags.workspace.trim().length === 0) {
    throw new CliUsageError("--workspace requires a non-empty directory path");
  }
  const base: MetabolismCommandArgs = {
    help: flags.help === true,
    workspaceRoot: path.resolve(cwd, flags.workspace ?? "."),
    json: flags.json === true,
    linear: flags["no-linear"] !== true,
    dryRun: flags["dry-run"] === true,
  };
  if (base.help) {
    return base;
  }

  const sinceIso = parseIsoInstantFlag(flags.since, "--since");
  const untilIso = parseIsoInstantFlag(flags.until, "--until");
  if (sinceIso !== undefined && untilIso !== undefined && Date.parse(sinceIso) > Date.parse(untilIso)) {
    throw new CliUsageError(`--since (${sinceIso}) must not be after --until (${untilIso})`);
  }
  const teamKey = parseTeamKey(flags.team);
  return {
    ...base,
    ...(sinceIso !== undefined ? { sinceIso } : {}),
    ...(untilIso !== undefined ? { untilIso } : {}),
    ...(teamKey !== undefined ? { teamKey } : {}),
  };
}

/** Validates `--max-proposals` as a non-negative integer. */
function parseMaxProposals(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^[0-9]+$/.test(trimmed)) {
    throw new CliUsageError(
      `invalid --max-proposals "${raw}"; expected a non-negative integer`,
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value)) {
    throw new CliUsageError(`invalid --max-proposals "${raw}"; value is too large`);
  }
  return value;
}

/** Validates and dedupes the repeatable `--completed-phase` identifiers, preserving order. */
function parseCompletedCutLinePhases(raw: readonly string[] | undefined): readonly string[] {
  const phases: string[] = [];
  for (const entry of raw ?? []) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      throw new CliUsageError("--completed-phase requires a non-empty cut-line phase identifier");
    }
    if (!phases.includes(trimmed)) {
      phases.push(trimmed);
    }
  }
  return phases;
}

/** Parses `wikiwiz harvest` flags. */
export function parseHarvestArgs(args: readonly string[], cwd: string): HarvestArgs {
  const flags = parseFlags(args, HARVEST_OPTIONS);
  const common = resolveMetabolismCommon(flags, cwd);
  const maxProposals = common.help ? undefined : parseMaxProposals(flags["max-proposals"]);
  return {
    ...common,
    ...(maxProposals !== undefined ? { maxProposals } : {}),
  };
}

/** Parses `wikiwiz garden` flags. */
export function parseGardenArgs(args: readonly string[], cwd: string): GardenArgs {
  const flags = parseFlags(args, GARDEN_OPTIONS);
  const common = resolveMetabolismCommon(flags, cwd);
  return {
    ...common,
    completedCutLinePhases: common.help
      ? []
      : parseCompletedCutLinePhases(flags["completed-phase"]),
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Harness entrypoints (`mcp` / `hook pre-tool-use`)                                             */
/* -------------------------------------------------------------------------------------------- */

/**
 * Harness selectors accepted by `wikiwiz hook pre-tool-use --harness` (`WOS-92`).
 *
 * `auto` infers the harness from the stdin payload's shape; every other value pins the output
 * contract (see `hook-output.ts`). `dsh` / `generic` are intentionally absent: the DSH host runs the
 * gate in-process (`tools/pre-execute`), so only external coding harnesses need a subprocess bridge.
 */
export const HOOK_HARNESS_OPTIONS = [
  "auto",
  "claude-code",
  "cursor",
  "codex",
  "antigravity",
  "grok-build",
  "vscode",
  "windsurf",
  "kiro",
  "cline",
] as const;

export type HookHarnessOption = (typeof HOOK_HARNESS_OPTIONS)[number];

/**
 * Harness selectors accepted by the out-of-band transcript distiller (`D015`).
 *
 * Unlike {@link HOOK_HARNESS_OPTIONS} these include `dsh` — the transcript adapters cover DSH,
 * Antigravity, Claude Code, Cursor, and Codex — plus `all`.
 */
export const TRANSCRIPT_HARNESS_OPTIONS = [
  "all",
  "dsh",
  "antigravity",
  "claude-code",
  "cursor",
  "codex",
] as const;

export type TranscriptHarnessOption = (typeof TRANSCRIPT_HARNESS_OPTIONS)[number];

/** Install targets `wikiwiz install <target>` supports (`D015`, `WOS-109`). */
export const INSTALL_TARGETS = [
  "antigravity",
  "claude-code",
  "claude-desktop",
  "cursor",
  "codex",
  "grok-build",
  "vscode",
  "windsurf",
  "kiro",
  "cline",
] as const;

export type InstallTarget = (typeof INSTALL_TARGETS)[number];

/** Harness selectors accepted by `wikiwiz doctor --harness` (`WOS-109`). */
export const DOCTOR_HARNESS_OPTIONS = ["all", "dsh", ...INSTALL_TARGETS] as const;

export type DoctorHarnessOption = (typeof DOCTOR_HARNESS_OPTIONS)[number];

/** Hook events `wikiwiz hook <event>` implements (`D015`). */
export const HOOK_EVENT_SUBCOMMANDS = [
  "session-start",
  "pre-tool-use",
  "post-tool-use",
  "stop",
] as const;

export type HookEventSubcommand = (typeof HOOK_EVENT_SUBCOMMANDS)[number];

/** Validated `wikiwiz mcp` input (`WOS-92`, extended by `WOS-96`). */
export interface McpCommandArgs {
  readonly help: boolean;
  /** Absolute workspace root override; omitted lets the MCP server resolve `cwd` / `WIKIWIZ_WORKSPACE`. */
  readonly workspaceRoot?: string;
  /** Optional `$WIKIWIZ_HOME/registry.json` path for multi-workspace resolution & Workspace Switcher. */
  readonly workspaceRegistryPath?: string;
  /**
   * Session identity shared with `wikiwiz hook pre-tool-use` through
   * `.wikiwiz/telemetry.sqlite`; omitted lets the server read `WIKIWIZ_SESSION_ID`.
   */
  readonly sessionId?: string;
  /** SEP-1865 MCP Apps UI mode (`"auto"` negotiates via `io.modelcontextprotocol/ui`). */
  readonly uiApps?: "auto" | "always" | "never";
}

/**
 * Validated `wikiwiz install <target>` input (`WOS-96`, extended by `D015`).
 *
 * `pinWorkspace` is the opt-in escape hatch that restores the pre-`D015` single-repo
 * `--workspace` pin in a **global** MCP config. It stays `false` by default so a globally spawned
 * MCP server remains workspace-neutral (`D012`: walled-garden isolation is resolved per call).
 */
export interface InstallArgs {
  readonly help: boolean;
  readonly target: InstallTarget;
  readonly workspaceRoot?: string;
  readonly pluginDir?: string;
  readonly registryPath?: string;
  readonly nodeBin?: string;
  readonly cliEntry?: string;
  /** User-scope config root override (defaults to each harness's native home, e.g. `~/.claude`). */
  readonly configRoot?: string;
  readonly pinWorkspace: boolean;
  readonly dryRun: boolean;
  readonly json: boolean;
}

/** Backwards-compatible alias for the pre-`D015` `wikiwiz install antigravity` shape. */
export type InstallAntigravityArgs = InstallArgs;

/** Validated `wikiwiz hook <event>` input (`WOS-92`, extended by `D015`). */
export interface HookEventArgs {
  readonly help: boolean;
  readonly event: HookEventSubcommand;
  /** Harness whose output contract should be emitted (`auto` infers from the payload). */
  readonly harness: HookHarnessOption;
  /** Absolute workspace root override; omitted resolves the payload `cwd` / `WIKIWIZ_WORKSPACE`. */
  readonly workspaceRoot?: string;
  /** Session identity override; omitted prefers the payload's own id, then `WIKIWIZ_SESSION_ID`. */
  readonly sessionId?: string;
  /** Emit the harness exit-code convention (`2`) instead of a JSON block payload (`pre-tool-use`). */
  readonly exitCodeOnDeny: boolean;
}

/** Validated `wikiwiz hook pre-tool-use` input (`WOS-92`). */
export type HookPreToolUseArgs = HookEventArgs;

/** Validated `wikiwiz distill` input (`D015`). */
export interface DistillArgs {
  readonly help: boolean;
  readonly workspaceRoot: string;
  /** `all` scans every enabled transcript adapter; otherwise exactly one harness. */
  readonly harness: TranscriptHarnessOption;
  /** Only distil one harness session id (`--session`). */
  readonly sessionId?: string;
  readonly sinceIso?: string;
  readonly dryRun: boolean;
  readonly json: boolean;
  /** Maximum sessions to distil in one run. */
  readonly maxSessions?: number;
}

/** Validated `wikiwiz sync` input (`D015`). */
export interface SyncArgs {
  readonly help: boolean;
  readonly workspaceRoot: string;
  readonly message?: string;
  /** Include autonomous `exploratory` notes alongside ratified/edited docs (default `true`). */
  readonly includeExploratory: boolean;
  readonly dryRun: boolean;
  readonly json: boolean;
}

/** Validated `wikiwiz doctor` input (`D015`). */
export interface DoctorArgs {
  readonly help: boolean;
  /** Workspace to inspect; `null` means "not inside a WikiWiz vault" (still reports hooks/MCP). */
  readonly workspaceRoot?: string;
  readonly harness: DoctorHarnessOption;
  readonly json: boolean;
}

/** Validated `wikiwiz update` input (`D014` §1a, `D016`, `WOS-112`). */
export interface UpdateArgs {
  readonly help: boolean;
  /** Bypass the 24-hour local cache and automatic opt-out to check immediately. */
  readonly check: boolean;
  readonly json: boolean;
}

/** Validated `wikiwiz workspace add <path>` input (`D012`, `D016`, `WOS-115`). */
export interface WorkspaceAddArgs {
  readonly help: boolean;
  readonly workspacePath?: string;
  readonly name?: string;
  readonly siloId?: string;
  readonly collectionId?: string;
  readonly registryPath?: string;
  readonly json: boolean;
}

/** Validated `wikiwiz workspace list` input (`D012`, `D016`, `WOS-115`). */
export interface WorkspaceListArgs {
  readonly help: boolean;
  readonly siloId?: string;
  readonly registryPath?: string;
  readonly json: boolean;
}


const MCP_OPTIONS = {
  workspace: { type: "string" },
  "workspace-registry": { type: "string" },
  "session-id": { type: "string" },
  "ui-apps": { type: "boolean" },
  "no-ui-apps": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const INSTALL_OPTIONS = {
  workspace: { type: "string" },
  "plugin-dir": { type: "string" },
  registry: { type: "string" },
  "node-bin": { type: "string" },
  "cli-entry": { type: "string" },
  "config-root": { type: "string" },
  "pin-workspace": { type: "boolean" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const HOOK_EVENT_OPTIONS = {
  harness: { type: "string" },
  workspace: { type: "string" },
  "session-id": { type: "string" },
  "exit-code-on-deny": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const DISTILL_OPTIONS = {
  workspace: { type: "string" },
  harness: { type: "string" },
  session: { type: "string" },
  since: { type: "string" },
  "max-sessions": { type: "string" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const SYNC_OPTIONS = {
  workspace: { type: "string" },
  message: { type: "string" },
  "no-exploratory": { type: "boolean" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const DOCTOR_OPTIONS = {
  workspace: { type: "string" },
  harness: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const UPDATE_OPTIONS = {
  check: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

/** Loose structural view of the harness-entrypoint flags. */
interface ParsedHarnessFlags {
  readonly harness?: string;
  readonly workspace?: string;
  readonly "workspace-registry"?: string;
  readonly "session-id"?: string;
  readonly session?: string;
  readonly since?: string;
  readonly "max-sessions"?: string;
  readonly message?: string;
  readonly "no-exploratory"?: boolean;
  readonly "ui-apps"?: boolean;
  readonly "no-ui-apps"?: boolean;
  readonly "plugin-dir"?: string;
  readonly registry?: string;
  readonly "node-bin"?: string;
  readonly "cli-entry"?: string;
  readonly "config-root"?: string;
  readonly "pin-workspace"?: boolean;
  readonly "dry-run"?: boolean;
  readonly json?: boolean;
  readonly check?: boolean;
  readonly "exit-code-on-deny"?: boolean;
  readonly help?: boolean;
}

/**
 * Parses the harness-entrypoint flags.
 *
 * Unknown flags and stray positionals stay usage errors (`2`): a misconfigured hook command line is
 * an operator mistake worth failing loudly, unlike a malformed *runtime* payload, which must always
 * fail open (`D008`).
 */
function parseHarnessFlags(
  args: readonly string[],
  options: ParseArgsOptionsConfig,
): ParsedHarnessFlags {
  try {
    const { values } = parseArgs({
      args: [...args],
      options,
      allowPositionals: false,
      strict: true,
    });
    return values as ParsedHarnessFlags;
  } catch (error) {
    throw new CliUsageError(formatParseFailure(error));
  }
}

function parseOptionalNonEmptyPath(raw: string | undefined, flag: string, cwd: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliUsageError(`${flag} requires a non-empty directory path`);
  }
  return path.resolve(cwd, trimmed);
}

function parseOptionalSessionId(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliUsageError("--session-id requires a non-empty session identifier");
  }
  return trimmed;
}

/** Parses `wikiwiz mcp` flags (`WOS-92`, extended by `WOS-96`). */
export function parseMcpCommandArgs(args: readonly string[], cwd: string): McpCommandArgs {
  const flags = parseHarnessFlags(args, MCP_OPTIONS);
  if (flags["ui-apps"] === true && flags["no-ui-apps"] === true) {
    throw new CliUsageError("--ui-apps and --no-ui-apps are mutually exclusive");
  }
  const workspaceRoot = parseOptionalNonEmptyPath(flags.workspace, "--workspace", cwd);
  const workspaceRegistryPath = parseOptionalNonEmptyPath(
    flags["workspace-registry"],
    "--workspace-registry",
    cwd,
  );
  const sessionId = parseOptionalSessionId(flags["session-id"]);
  const uiApps =
    flags["ui-apps"] === true
      ? ("always" as const)
      : flags["no-ui-apps"] === true
        ? ("never" as const)
        : undefined;
  return {
    help: flags.help === true,
    ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    ...(workspaceRegistryPath !== undefined ? { workspaceRegistryPath } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(uiApps !== undefined ? { uiApps } : {}),
  };
}

/** Parses `wikiwiz install <target>` flags (`WOS-96`, extended by `D015`). */
export function parseInstallArgs(
  target: InstallTarget,
  args: readonly string[],
  cwd: string,
): InstallArgs {
  const flags = parseHarnessFlags(args, INSTALL_OPTIONS);
  const workspaceRoot = parseOptionalNonEmptyPath(flags.workspace, "--workspace", cwd);
  const pluginDir = parseOptionalNonEmptyPath(flags["plugin-dir"], "--plugin-dir", cwd);
  const registryPath = parseOptionalNonEmptyPath(flags.registry, "--registry", cwd);
  const nodeBin = parseOptionalNonEmptyPath(flags["node-bin"], "--node-bin", cwd);
  const cliEntry = parseOptionalNonEmptyPath(flags["cli-entry"], "--cli-entry", cwd);
  const configRoot = parseOptionalNonEmptyPath(flags["config-root"], "--config-root", cwd);
  return {
    help: flags.help === true,
    target,
    ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    ...(pluginDir !== undefined ? { pluginDir } : {}),
    ...(registryPath !== undefined ? { registryPath } : {}),
    ...(nodeBin !== undefined ? { nodeBin } : {}),
    ...(cliEntry !== undefined ? { cliEntry } : {}),
    ...(configRoot !== undefined ? { configRoot } : {}),
    pinWorkspace: flags["pin-workspace"] === true,
    dryRun: flags["dry-run"] === true,
    json: flags.json === true,
  };
}

/** Backwards-compatible entry point for the pre-`D015` `wikiwiz install antigravity` shape. */
export function parseInstallAntigravityArgs(
  args: readonly string[],
  cwd: string,
): InstallArgs {
  return parseInstallArgs("antigravity", args, cwd);
}

function parseHarnessOption(
  raw: string | undefined,
  fallback: HookHarnessOption,
): HookHarnessOption {
  const candidate = raw ?? fallback;
  const harnesses: readonly string[] = HOOK_HARNESS_OPTIONS;
  if (!harnesses.includes(candidate)) {
    throw new CliUsageError(
      `invalid --harness "${candidate}"; expected one of ${HOOK_HARNESS_OPTIONS.join(", ")}`,
    );
  }
  return candidate as HookHarnessOption;
}

function parseTranscriptHarnessOption(
  raw: string | undefined,
  fallback: TranscriptHarnessOption,
): TranscriptHarnessOption {
  const candidate = raw ?? fallback;
  const harnesses: readonly string[] = TRANSCRIPT_HARNESS_OPTIONS;
  if (!harnesses.includes(candidate)) {
    throw new CliUsageError(
      `invalid --harness "${candidate}"; expected one of ${TRANSCRIPT_HARNESS_OPTIONS.join(", ")}`,
    );
  }
  return candidate as TranscriptHarnessOption;
}

function parseIsoFlag(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliUsageError("--since requires a non-empty ISO-8601 timestamp");
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new CliUsageError(`--since is not a valid ISO-8601 timestamp: "${trimmed}"`);
  }
  return new Date(parsed).toISOString();
}

function parsePositiveIntegerFlag(
  raw: string | undefined,
  flag: string,
): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  const parsed = Number.parseInt(trimmed, 10);
  if (!/^\d+$/u.test(trimmed) || !Number.isFinite(parsed) || parsed < 1) {
    throw new CliUsageError(`${flag} requires a positive integer, got "${trimmed}"`);
  }
  return parsed;
}

/** Parses `wikiwiz hook <event>` flags (`WOS-92`, extended by `D015`). */
export function parseHookEventArgs(
  event: HookEventSubcommand,
  args: readonly string[],
  cwd: string,
): HookEventArgs {
  const flags = parseHarnessFlags(args, HOOK_EVENT_OPTIONS);
  if (event !== "pre-tool-use" && flags["exit-code-on-deny"] === true) {
    throw new CliUsageError(
      `--exit-code-on-deny only applies to "wikiwiz hook pre-tool-use" (got "${event}")`,
    );
  }
  const workspaceRoot = parseOptionalNonEmptyPath(flags.workspace, "--workspace", cwd);
  const sessionId = parseOptionalSessionId(flags["session-id"]);
  return {
    help: flags.help === true,
    event,
    harness: parseHarnessOption(flags.harness, "auto"),
    ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    exitCodeOnDeny: flags["exit-code-on-deny"] === true,
  };
}

/** Parses `wikiwiz hook pre-tool-use` flags (`WOS-92`). */
export function parseHookPreToolUseArgs(
  args: readonly string[],
  cwd: string,
): HookEventArgs {
  return parseHookEventArgs("pre-tool-use", args, cwd);
}

/** Parses `wikiwiz distill` flags (`D015`). */
export function parseDistillArgs(args: readonly string[], cwd: string): DistillArgs {
  const flags = parseHarnessFlags(args, DISTILL_OPTIONS);
  const workspaceRoot = parseOptionalNonEmptyPath(flags.workspace, "--workspace", cwd) ?? cwd;
  const sessionId = parseOptionalSessionId(flags.session);
  const sinceIso = parseIsoFlag(flags.since);
  const maxSessions = parsePositiveIntegerFlag(flags["max-sessions"], "--max-sessions");
  return {
    help: flags.help === true,
    workspaceRoot,
    harness: parseTranscriptHarnessOption(flags.harness, "all"),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(sinceIso !== undefined ? { sinceIso } : {}),
    ...(maxSessions !== undefined ? { maxSessions } : {}),
    dryRun: flags["dry-run"] === true,
    json: flags.json === true,
  };
}

/** Parses `wikiwiz sync` flags (`D015`). */
export function parseSyncArgs(args: readonly string[], cwd: string): SyncArgs {
  const flags = parseHarnessFlags(args, SYNC_OPTIONS);
  const workspaceRoot = parseOptionalNonEmptyPath(flags.workspace, "--workspace", cwd) ?? cwd;
  const message = flags.message?.trim();
  return {
    help: flags.help === true,
    workspaceRoot,
    ...(message !== undefined && message.length > 0 ? { message } : {}),
    includeExploratory: flags["no-exploratory"] !== true,
    dryRun: flags["dry-run"] === true,
    json: flags.json === true,
  };
}

function parseDoctorHarnessOption(
  raw: string | undefined,
  fallback: DoctorHarnessOption,
): DoctorHarnessOption {
  const candidate = raw ?? fallback;
  const harnesses: readonly string[] = DOCTOR_HARNESS_OPTIONS;
  if (!harnesses.includes(candidate)) {
    throw new CliUsageError(
      `invalid --harness "${candidate}"; expected one of ${DOCTOR_HARNESS_OPTIONS.join(", ")}`,
    );
  }
  return candidate as DoctorHarnessOption;
}

/** Parses `wikiwiz doctor` flags (`D015`, `WOS-109`). */
export function parseDoctorArgs(args: readonly string[], cwd: string): DoctorArgs {
  const flags = parseHarnessFlags(args, DOCTOR_OPTIONS);
  const workspaceRoot = parseOptionalNonEmptyPath(flags.workspace, "--workspace", cwd);
  return {
    help: flags.help === true,
    ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    harness: parseDoctorHarnessOption(flags.harness, "all"),
    json: flags.json === true,
  };
}

/** Parses `wikiwiz update` flags (`D014` §1a, `D016`, `WOS-112`). */
export function parseUpdateArgs(args: readonly string[]): UpdateArgs {
  const flags = parseHarnessFlags(args, UPDATE_OPTIONS);
  return {
    help: flags.help === true,
    check: flags.check === true,
    json: flags.json === true,
  };
}

const WORKSPACE_ADD_OPTIONS = {
  silo: { type: "string" },
  name: { type: "string" },
  collection: { type: "string" },
  registry: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const WORKSPACE_LIST_OPTIONS = {
  silo: { type: "string" },
  registry: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

function parseOptionalNonEmptyTextFlag(raw: string | undefined, flag: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliUsageError(`${flag} requires a non-empty value`);
  }
  return trimmed;
}

/** Parses `wikiwiz workspace add <path>` flags (`D012`, `D016`, `WOS-115`). */
export function parseWorkspaceAddArgs(args: readonly string[], cwd: string): WorkspaceAddArgs {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args: [...args],
      options: WORKSPACE_ADD_OPTIONS,
      allowPositionals: true,
      strict: true,
    });
    values = parsed.values as Record<string, string | boolean | undefined>;
    positionals = parsed.positionals;
  } catch (error) {
    throw new CliUsageError(formatParseFailure(error));
  }

  const help = values["help"] === true;
  if (help) {
    return { help: true, json: values["json"] === true };
  }
  if (positionals.length === 0) {
    throw new CliUsageError('workspace add requires a directory path: wikiwiz workspace add <path>');
  }
  if (positionals.length > 1) {
    throw new CliUsageError(
      `workspace add accepts exactly one directory path, got ${positionals.length}`,
    );
  }
  const rawPath = positionals[0]?.trim() ?? "";
  if (rawPath.length === 0) {
    throw new CliUsageError("workspace add requires a non-empty directory path");
  }
  const workspacePath =
    rawPath === "~" || rawPath.startsWith("~/") || rawPath.startsWith("~\\")
      ? rawPath
      : path.resolve(cwd, rawPath);
  const siloId = parseOptionalNonEmptyTextFlag(
    typeof values["silo"] === "string" ? values["silo"] : undefined,
    "--silo",
  );
  const name = parseOptionalNonEmptyTextFlag(
    typeof values["name"] === "string" ? values["name"] : undefined,
    "--name",
  );
  const collectionId = parseOptionalNonEmptyTextFlag(
    typeof values["collection"] === "string" ? values["collection"] : undefined,
    "--collection",
  );
  const registryPath = parseOptionalNonEmptyPath(
    typeof values["registry"] === "string" ? values["registry"] : undefined,
    "--registry",
    cwd,
  );
  return {
    help: false,
    workspacePath,
    ...(siloId !== undefined ? { siloId } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(collectionId !== undefined ? { collectionId } : {}),
    ...(registryPath !== undefined ? { registryPath } : {}),
    json: values["json"] === true,
  };
}

/** Parses `wikiwiz workspace list` flags (`D012`, `D016`, `WOS-115`). */
export function parseWorkspaceListArgs(args: readonly string[], cwd: string): WorkspaceListArgs {
  let values: Record<string, string | boolean | undefined>;
  try {
    const parsed = parseArgs({
      args: [...args],
      options: WORKSPACE_LIST_OPTIONS,
      allowPositionals: false,
      strict: true,
    });
    values = parsed.values as Record<string, string | boolean | undefined>;
  } catch (error) {
    throw new CliUsageError(formatParseFailure(error));
  }

  const siloId = parseOptionalNonEmptyTextFlag(
    typeof values["silo"] === "string" ? values["silo"] : undefined,
    "--silo",
  );
  const registryPath = parseOptionalNonEmptyPath(
    typeof values["registry"] === "string" ? values["registry"] : undefined,
    "--registry",
    cwd,
  );
  return {
    help: values["help"] === true,
    ...(siloId !== undefined ? { siloId } : {}),
    ...(registryPath !== undefined ? { registryPath } : {}),
    json: values["json"] === true,
  };
}

const SWEEP_OPTIONS = {
  ...HARVEST_OPTIONS,
  trigger: { type: "string" },
  "if-dirty": { type: "boolean" },
  background: { type: "boolean" },
  "all-registered": { type: "boolean" },
  registry: { type: "string" },
} as const satisfies ParseArgsOptionsConfig;

function parseSweepTrigger(raw: string | undefined, background: boolean): AutoSweepTriggerKind {
  if (raw === undefined) {
    return background ? "idle" : "manual";
  }
  const trimmed = raw.trim();
  const valid: readonly string[] = SWEEP_TRIGGER_KINDS;
  if (!valid.includes(trimmed)) {
    throw new CliUsageError(
      `invalid --trigger "${raw}"; expected one of ${SWEEP_TRIGGER_KINDS.join(", ")}`,
    );
  }
  return trimmed as AutoSweepTriggerKind;
}

/** Parses `wikiwiz sweep` flags (`D023` §6). */
export function parseSweepArgs(args: readonly string[], cwd: string): SweepArgs {
  let values: Record<string, string | boolean | undefined>;
  try {
    const parsed = parseArgs({
      args: [...args],
      options: SWEEP_OPTIONS,
      allowPositionals: false,
      strict: true,
    });
    values = parsed.values as Record<string, string | boolean | undefined>;
  } catch (error) {
    throw new CliUsageError(formatParseFailure(error));
  }

  const help = values["help"] === true;
  const json = values["json"] === true;
  const background = values["background"] === true;
  const ifDirty = values["if-dirty"] === true || background;
  const allRegistered = values["all-registered"] === true;
  const workspaceRoot =
    parseOptionalNonEmptyPath(
      typeof values["workspace"] === "string" ? values["workspace"] : undefined,
      "--workspace",
      cwd,
    ) ?? cwd;
  const registryPath = parseOptionalNonEmptyPath(
    typeof values["registry"] === "string" ? values["registry"] : undefined,
    "--registry",
    cwd,
  );
  if (help) {
    return {
      help: true,
      workspaceRoot,
      json,
      linear: values["no-linear"] !== true,
      dryRun: values["dry-run"] === true,
      trigger: background ? "idle" : "manual",
      ifDirty,
      background,
      allRegistered,
      ...(registryPath !== undefined ? { registryPath } : {}),
    };
  }
  const trigger = parseSweepTrigger(
    typeof values["trigger"] === "string" ? values["trigger"] : undefined,
    background,
  );
  const sinceIso = parseIsoInstantFlag(
    typeof values["since"] === "string" ? values["since"] : undefined,
    "--since",
  );
  const untilIso = parseIsoInstantFlag(
    typeof values["until"] === "string" ? values["until"] : undefined,
    "--until",
  );
  const teamKey = parseTeamKey(typeof values["team"] === "string" ? values["team"] : undefined);
  const maxProposals = parseMaxProposals(
    typeof values["max-proposals"] === "string" ? values["max-proposals"] : undefined,
  );
  if (sinceIso !== undefined && untilIso !== undefined && Date.parse(sinceIso) > Date.parse(untilIso)) {
    throw new CliUsageError(`--since "${sinceIso}" must not be later than --until "${untilIso}"`);
  }
  return {
    help: false,
    workspaceRoot,
    json,
    linear: values["no-linear"] !== true,
    dryRun: values["dry-run"] === true,
    trigger,
    ifDirty,
    background,
    allRegistered,
    ...(registryPath !== undefined ? { registryPath } : {}),
    ...(sinceIso !== undefined ? { sinceIso } : {}),
    ...(untilIso !== undefined ? { untilIso } : {}),
    ...(teamKey !== undefined ? { teamKey } : {}),
    ...(maxProposals !== undefined ? { maxProposals } : {}),
  };
}
