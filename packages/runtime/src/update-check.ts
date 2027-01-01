/**
 * Privacy-respecting passive release update checker & provenance-aware self-updater
 * (`D014` §1a, `D016`, `WOS-112`, `WOS-200`, `WOS-209`).
 *
 * Invariants:
 * - Zero custom servers, zero custom headers, zero machine/user/workspace identifiers, and zero
 *   installed-version query parameters: issues a plain unauthenticated `GET` to
 *   `UPDATE_CHECK_DEFAULT_REGISTRY_URL` (`https://registry.npmjs.org/wikiwiz/latest`).
 * - Semver comparison happens strictly locally on disk.
 * - Cached locally in `$WIKIWIZ_HOME/update-check.json` (`~/.wikiwiz/update-check.json`) for 4h
 *   (`UPDATE_CHECK_TTL_MS`), with a short timeout (`<= 2500ms`) and strict fail-open behavior on
 *   offline/network/filesystem errors (failed or timed-out checks are NEVER cached).
 * - Persists user opt-out (`updateCheckEnabled`, default `true`) in `$WIKIWIZ_HOME/preferences.json`
 *   and skips automatic checks whenever any `UPDATE_CHECK_OPT_OUT_ENV_VARS` variable is truthy.
 * - Supports explicit manual checks (`force: true`) that bypass the 4-hour cache.
 * - Self-update (`applySelfUpdate`) is strictly user-initiated, provenance-aware, never uses
 *   shell interpolation or `sudo`, and fails cleanly with manual upgrade commands when unsupported.
 */

import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  UPDATE_APPLY_RPC_TIMEOUT_MS,
  UPDATE_CHECK_CACHE_FILENAME,
  UPDATE_CHECK_DEFAULT_REGISTRY_URL,
  UPDATE_CHECK_DEFAULT_RELEASE_URL,
  UPDATE_CHECK_OPT_OUT_ENV_VARS,
  UPDATE_CHECK_PREFERENCES_FILENAME,
  UPDATE_CHECK_TTL_MS,
} from "./contracts.js";
import type {
  AppCheckUpdateResult,
  AppUpdateSettingsResult,
  UpdateApplyParams,
  UpdateApplyResult,
  UpdateCheckHostChannel,
  UpdateInstallProvenance,
} from "./contracts.js";
import { resolveWikiWizHomeDir } from "./workspace-registry.js";

/** Default short timeout (ms) so passive update checks never block startup or CLI commands. */
export const DEFAULT_UPDATE_CHECK_TIMEOUT_MS = 2500 as const;

/** Fallback version if `package.json` cannot be read at runtime. */
const FALLBACK_WIKIWIZ_VERSION = "1.2.0" as const;

/** Schema version stored inside `$WIKIWIZ_HOME/update-check.json`. */
const UPDATE_CHECK_CACHE_VERSION = 1 as const;

/** Values explicitly treated as falsy for opt-out environment variables. */
const FALSY_ENV_VALUES: ReadonlySet<string> = new Set(["", "0", "false", "no", "off"]);

export type UpdateCheckFetch = (
  input: string,
  init?: { readonly method?: string; readonly signal?: AbortSignal },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}>;

export interface UpdateCheckPreferences {
  readonly updateCheckEnabled: boolean;
}

export interface UpdateCheckCacheRecord {
  readonly version: number;
  readonly latestVersion: string;
  readonly checkedAtIso: string;
}

export interface UpdateCheckCommonOptions {
  /** Override `$WIKIWIZ_HOME` directory (primarily for isolated offline tests). */
  readonly homeDir?: string;
  /** Environment dictionary override (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
}

export interface InstallProvenanceInfo {
  readonly installProvenance: UpdateInstallProvenance;
  readonly canSelfUpdate: boolean;
  readonly selfUpdateUnsupportedReason: string | null;
  readonly manualUpgradeCommand: string | null;
}

export interface DetectInstallProvenanceOptions {
  /** Host channel (`cli`, `antigravity`, `vscode`, `dsh`). */
  readonly hostChannel?: UpdateCheckHostChannel;
  /** Executing entrypoint path override (defaults to `process.argv[1]` / module path). */
  readonly entryPath?: string;
  /** Node.js binary path override (defaults to `process.execPath`). */
  readonly execPath?: string;
  /** VS Code `ExtensionContext.extensionMode` (`2` = Development). */
  readonly extensionMode?: number;
  /** Whether the VS Code host exposes `workbench.extensions.installExtension`. */
  readonly vscodeCanInstallExtension?: boolean;
  /** Environment dictionary override (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Injectable `fs.accessSync` for deterministic offline tests. */
  readonly accessSync?: (targetPath: string, mode?: number) => void;
  /** Injectable `fs.existsSync` for deterministic offline tests. */
  readonly existsSync?: (targetPath: string) => boolean;
  /** Injectable `fs.realpathSync` for deterministic offline tests. */
  readonly realpathSync?: (targetPath: string) => string;
  /** Injectable resolver returning absolute path to `npm` or `null` if unavailable. */
  readonly whichNpm?: () => string | null;
}

export type UpdateExecFile = (
  file: string,
  args: readonly string[],
  options: {
    readonly timeout: number;
    readonly env?: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
  },
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

export interface ApplySelfUpdateOptions extends UpdateCheckCommonOptions {
  /** Host channel (`cli`, `antigravity`, `vscode`, `dsh`). */
  readonly hostChannel?: UpdateCheckHostChannel;
  /** Optional target version reported by the registry check. */
  readonly targetVersion?: string;
  /** Installed version override (defaults to local `package.json` version). */
  readonly currentVersion?: string;
  /** Pre-resolved provenance info override for deterministic tests. */
  readonly provenance?: InstallProvenanceInfo;
  readonly entryPath?: string;
  readonly execPath?: string;
  readonly extensionMode?: number;
  readonly vscodeCanInstallExtension?: boolean;
  readonly accessSync?: (targetPath: string, mode?: number) => void;
  readonly existsSync?: (targetPath: string) => boolean;
  readonly readFileSync?: (targetPath: string, encoding: BufferEncoding) => string;
  readonly realpathSync?: (targetPath: string) => string;
  readonly whichNpm?: () => string | null;
  /** Injectable subprocess runner (`node:child_process.execFile` without shell by default). */
  readonly execFileImpl?: UpdateExecFile;
  /** Optional caller abort signal. */
  readonly signal?: AbortSignal;
  /** Clock override returning epoch milliseconds (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Optional host-specific self-update override (e.g. VS Code `installExtension`). */
  readonly applyUpdate?: (
    params: UpdateApplyParams,
    signal?: AbortSignal,
  ) => Promise<UpdateApplyResult>;
  /** Optional best-effort callback to idempotently refresh already-installed harness configs. */
  readonly refreshInstalledHarnesses?: (
    installedVersion: string,
  ) => Promise<readonly string[]> | readonly string[];
}

export interface CheckForUpdatesOptions extends UpdateCheckCommonOptions {
  /** Bypass the 4-hour local cache and automatic opt-out when invoked manually. */
  readonly force?: boolean;
  /** Host channel used to tailor upgrade instructions (`cli`, `antigravity`, `vscode`, `dsh`). */
  readonly hostChannel?: UpdateCheckHostChannel;
  /** Installed version override (defaults to local `package.json` version). */
  readonly currentVersion?: string;
  /** Registry endpoint override (defaults to `UPDATE_CHECK_DEFAULT_REGISTRY_URL`). */
  readonly registryUrl?: string;
  /** Release notes URL override (defaults to `UPDATE_CHECK_DEFAULT_RELEASE_URL`). */
  readonly releaseUrl?: string;
  /** Cache TTL override in milliseconds (defaults to `UPDATE_CHECK_TTL_MS`). */
  readonly ttlMs?: number;
  /** Fetch timeout override in milliseconds (defaults to `DEFAULT_UPDATE_CHECK_TIMEOUT_MS`). */
  readonly timeoutMs?: number;
  /** Clock override returning epoch milliseconds (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Injectable `fetch` implementation for 100% offline deterministic tests. */
  readonly fetchImpl?: UpdateCheckFetch;
  /** Optional caller abort signal. */
  readonly signal?: AbortSignal;
  /** Pre-resolved provenance info override for deterministic tests. */
  readonly provenance?: InstallProvenanceInfo;
  readonly entryPath?: string;
  readonly execPath?: string;
  readonly extensionMode?: number;
  readonly vscodeCanInstallExtension?: boolean;
  readonly accessSync?: (targetPath: string, mode?: number) => void;
  readonly existsSync?: (targetPath: string) => boolean;
  readonly realpathSync?: (targetPath: string) => string;
  readonly whichNpm?: () => string | null;
}

export interface UpdateCheckUpgradeGuidance {
  readonly upgradeHint: string;
  readonly upgradeCommand: string | null;
}

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
}

const SEMVER_REGEX =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

let cachedPackageVersion: string | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolves the installed WikiWiz package version from adjacent `package.json` (cached). */
export function resolveCurrentWikiWizVersion(): string {
  if (cachedPackageVersion !== undefined) {
    return cachedPackageVersion;
  }
  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(currentDir, "..", "package.json"),
      path.resolve(currentDir, "..", "..", "package.json"),
    ];
    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) {
        continue;
      }
      const parsed: unknown = JSON.parse(fs.readFileSync(candidate, "utf8"));
      if (isRecord(parsed) && typeof parsed["version"] === "string") {
        const version = parsed["version"].trim();
        if (version.length > 0) {
          cachedPackageVersion = version;
          return version;
        }
      }
    }
  } catch {
    // Fall back to the static package version if package.json is unavailable.
  }
  cachedPackageVersion = FALLBACK_WIKIWIZ_VERSION;
  return cachedPackageVersion;
}

/** Parses a strict SemVer 2.0.0 string (with optional leading `v`), or returns `null`. */
export function parseSemver(raw: string): ParsedSemver | null {
  const trimmed = raw.trim();
  const match = SEMVER_REGEX.exec(trimmed);
  if (match === null) {
    return null;
  }
  const major = Number.parseInt(match[1] ?? "", 10);
  const minor = Number.parseInt(match[2] ?? "", 10);
  const patch = Number.parseInt(match[3] ?? "", 10);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  const prereleaseRaw = match[4];
  const prerelease: (string | number)[] = [];
  if (prereleaseRaw !== undefined && prereleaseRaw.length > 0) {
    for (const part of prereleaseRaw.split(".")) {
      if (/^\d+$/u.test(part)) {
        if (part.length > 1 && part.startsWith("0")) {
          return null;
        }
        prerelease.push(Number.parseInt(part, 10));
      } else {
        prerelease.push(part);
      }
    }
  }
  return { major, minor, patch, prerelease };
}

/**
 * Compares two SemVer 2.0.0 strings locally (`-1` if `left < right`, `0` if equal, `1` if `left > right`).
 * Returns `null` when either input is not a valid semver string.
 */
export function compareSemver(left: string, right: string): -1 | 0 | 1 | null {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (a === null || b === null) {
    return null;
  }
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = typeof ai === "number";
    const bNum = typeof bi === "number";
    if (aNum && bNum) return ai < bi ? -1 : 1;
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

/** Returns `true` strictly when both versions are valid SemVer and `latest > current`. */
export function isNewerVersion(currentVersion: string, latestVersion: string): boolean {
  const cmp = compareSemver(currentVersion, latestVersion);
  return cmp === -1;
}

/**
 * Inspects `UPDATE_CHECK_OPT_OUT_ENV_VARS` in priority order and returns the first opt-out env
 * variable name that is set to a truthy value, or `null` when automatic checks are allowed.
 */
export function detectUpdateCheckOptOutEnvVar(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  for (const name of UPDATE_CHECK_OPT_OUT_ENV_VARS) {
    const raw = env[name];
    if (typeof raw !== "string") {
      continue;
    }
    const normalized = raw.trim().toLowerCase();
    if (!FALSY_ENV_VALUES.has(normalized)) {
      return name;
    }
  }
  return null;
}

/** Resolves `$WIKIWIZ_HOME/preferences.json`. */
export function resolveUpdatePreferencesPath(options: UpdateCheckCommonOptions = {}): string {
  const homeDir =
    typeof options.homeDir === "string" && options.homeDir.trim().length > 0
      ? path.resolve(options.homeDir.trim())
      : resolveWikiWizHomeDir(options.env);
  return path.join(homeDir, UPDATE_CHECK_PREFERENCES_FILENAME);
}

/** Resolves `$WIKIWIZ_HOME/update-check.json`. */
export function resolveUpdateCachePath(options: UpdateCheckCommonOptions = {}): string {
  const homeDir =
    typeof options.homeDir === "string" && options.homeDir.trim().length > 0
      ? path.resolve(options.homeDir.trim())
      : resolveWikiWizHomeDir(options.env);
  return path.join(homeDir, UPDATE_CHECK_CACHE_FILENAME);
}

/** Returns host-aware upgrade instructions (`D016` §2). */
export function resolveUpgradeGuidance(
  hostChannel: UpdateCheckHostChannel = "cli",
): UpdateCheckUpgradeGuidance {
  switch (hostChannel) {
    case "vscode":
      return {
        upgradeHint:
          "Update WikiWiz from the Extensions panel (or install the latest .vsix from GitHub Releases).",
        upgradeCommand: null,
      };
    case "dsh":
      return {
        upgradeHint: "Update WikiWiz from the Plugin Manager.",
        upgradeCommand: null,
      };
    case "antigravity":
    case "cli":
    default:
      return {
        upgradeHint: "Run `npm install -g wikiwiz` to update.",
        upgradeCommand: "npm install -g wikiwiz",
      };
  }
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
  );
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  try {
    fs.writeFileSync(tempPath, serialized, "utf8");
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
    throw error;
  }
}

function readRawJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Reads persisted user update preferences from `$WIKIWIZ_HOME/preferences.json` (fail-open default `true`). */
export function readUpdateCheckPreferences(
  options: UpdateCheckCommonOptions = {},
): UpdateCheckPreferences {
  const preferencesPath = resolveUpdatePreferencesPath(options);
  const raw = readRawJsonObject(preferencesPath);
  if (raw !== null && typeof raw["updateCheckEnabled"] === "boolean") {
    return { updateCheckEnabled: raw["updateCheckEnabled"] };
  }
  return { updateCheckEnabled: true };
}

/** Reads the current update-check settings snapshot (`app.updateSettings` read path). */
export function getUpdateCheckSettings(
  options: UpdateCheckCommonOptions = {},
): AppUpdateSettingsResult {
  const persistencePath = resolveUpdatePreferencesPath(options);
  const prefs = readUpdateCheckPreferences(options);
  const optOutEnvVar = detectUpdateCheckOptOutEnvVar(options.env);
  return {
    updateCheckEnabled: prefs.updateCheckEnabled,
    optOutEnvVar,
    persistencePath,
  };
}

/** Persists `updateCheckEnabled` into `$WIKIWIZ_HOME/preferences.json`, preserving unknown keys. */
export function writeUpdateCheckPreferences(
  updateCheckEnabled: boolean,
  options: UpdateCheckCommonOptions = {},
): AppUpdateSettingsResult {
  const persistencePath = resolveUpdatePreferencesPath(options);
  const existing = readRawJsonObject(persistencePath) ?? {};
  const nextDocument: Record<string, unknown> = {
    ...existing,
    updateCheckEnabled,
  };
  writeJsonAtomic(persistencePath, nextDocument);
  const optOutEnvVar = detectUpdateCheckOptOutEnvVar(options.env);
  return {
    updateCheckEnabled,
    optOutEnvVar,
    persistencePath,
  };
}

/** Reads `$WIKIWIZ_HOME/update-check.json`, returning `null` if missing, unreadable, or invalid. */
export function readUpdateCheckCache(
  options: UpdateCheckCommonOptions = {},
): UpdateCheckCacheRecord | null {
  const cachePath = resolveUpdateCachePath(options);
  const raw = readRawJsonObject(cachePath);
  if (raw === null) {
    return null;
  }
  const latestVersion =
    typeof raw["latestVersion"] === "string" ? raw["latestVersion"].trim() : "";
  const checkedAtIso =
    typeof raw["checkedAtIso"] === "string" ? raw["checkedAtIso"].trim() : "";
  if (latestVersion.length === 0 || parseSemver(latestVersion) === null) {
    return null;
  }
  if (checkedAtIso.length === 0 || !Number.isFinite(Date.parse(checkedAtIso))) {
    return null;
  }
  return {
    version:
      typeof raw["version"] === "number" && Number.isFinite(raw["version"])
        ? Math.trunc(raw["version"])
        : UPDATE_CHECK_CACHE_VERSION,
    latestVersion,
    checkedAtIso,
  };
}

function writeUpdateCheckCacheSafe(
  record: UpdateCheckCacheRecord,
  options: UpdateCheckCommonOptions,
): void {
  try {
    writeJsonAtomic(resolveUpdateCachePath(options), record);
  } catch {
    // Strict fail-open: read-only or unavailable $WIKIWIZ_HOME never fails an update check.
  }
}

function normalizePosixSlashes(rawPath: string): string {
  return rawPath.replace(/\\/gu, "/");
}

const HARNESS_REFRESH_TIMEOUT_MS = 30_000 as const;

function resolvePrefixBinDir(pkgDir: string | null): string | null {
  if (pkgDir === null) {
    return null;
  }
  const nodeModulesDir = path.dirname(pkgDir);
  const parent = path.dirname(nodeModulesDir);
  if (path.basename(parent).toLowerCase() === "lib") {
    return path.join(path.dirname(parent), "bin");
  }
  return parent;
}

function defaultWhichNpm(
  env: NodeJS.ProcessEnv = process.env,
  accessSyncFn: (targetPath: string, mode?: number) => void = fs.accessSync,
  existsSyncFn: (targetPath: string) => boolean = fs.existsSync,
  options: { readonly execPath?: string; readonly pkgDir?: string | null } = {},
): string | null {
  const candidates = process.platform === "win32" ? ["npm.cmd", "npm.exe", "npm"] : ["npm"];
  const accessMode = process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK;
  const searchDirs: string[] = [];
  const seenDirs = new Set<string>();
  const addSearchDir = (dir: string | null | undefined): void => {
    if (typeof dir !== "string") {
      return;
    }
    const trimmed = dir.trim();
    if (trimmed.length === 0 || seenDirs.has(trimmed)) {
      return;
    }
    seenDirs.add(trimmed);
    searchDirs.push(trimmed);
  };

  // Prefer the npm sibling to the global install prefix and the active Node binary so GUI hosts
  // (e.g. Antigravity on macOS with minimal `/usr/bin:/bin` PATH) and nvm/fnm/volta users find the
  // matching `npm` rather than failing or upgrading a different Node installation.
  addSearchDir(resolvePrefixBinDir(options.pkgDir ?? null));
  const execPath =
    typeof options.execPath === "string" && options.execPath.trim().length > 0
      ? options.execPath.trim()
      : process.execPath;
  if (execPath.length > 0) {
    addSearchDir(path.dirname(execPath));
  }

  const pathEnv = env["PATH"] ?? env["Path"] ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    addSearchDir(dir);
  }

  for (const dir of searchDirs) {
    for (const candidate of candidates) {
      const fullPath = path.join(dir, candidate);
      try {
        if (!existsSyncFn(fullPath)) {
          continue;
        }
        accessSyncFn(fullPath, accessMode);
        return fullPath;
      } catch {
        // Keep scanning candidate directories.
      }
    }
  }
  return null;
}

/**
 * Ensures the child environment prepends the active `npm` and `node` bin directories onto `PATH`
 * so `#!/usr/bin/env node` inside `npm` resolves the matching Node binary even under minimal GUI
 * app environments (e.g. macOS Antigravity spawning MCP servers with `/usr/bin:/bin:/usr/sbin:/sbin`).
 */
export function buildExecEnvWithNodePath(
  baseEnv: NodeJS.ProcessEnv | undefined,
  npmBin: string,
  execPath: string = process.execPath,
): NodeJS.ProcessEnv {
  const sourceEnv: NodeJS.ProcessEnv = baseEnv ?? process.env;
  const pathKey =
    "PATH" in sourceEnv
      ? "PATH"
      : "Path" in sourceEnv
        ? "Path"
        : "PATH";
  const existing = (sourceEnv[pathKey] ?? "")
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const prioritized = [
    path.dirname(npmBin),
    ...(execPath.trim().length > 0 ? [path.dirname(execPath.trim())] : []),
  ].filter((entry) => entry.length > 0);
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const dir of [...prioritized, ...existing]) {
    if (!seen.has(dir)) {
      seen.add(dir);
      merged.push(dir);
    }
  }
  return {
    ...sourceEnv,
    [pathKey]: merged.join(path.delimiter),
  };
}

function readEnvDirPath(env: NodeJS.ProcessEnv, key: string): string | null {
  const raw = env[key];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }
  return path.resolve(raw.trim());
}

function resolveVsCodeUserConfigDir(
  userHomeDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  if (platform === "darwin") {
    return path.join(userHomeDir, "Library", "Application Support", "Code", "User");
  }
  if (platform === "win32") {
    const appData = readEnvDirPath(env, "APPDATA") ?? path.join(userHomeDir, "AppData", "Roaming");
    return path.join(appData, "Code", "User");
  }
  return path.join(userHomeDir, ".config", "Code", "User");
}

function mcpConfigHasWikiwizServer(
  mcpConfigPath: string,
  readFileSyncFn: (targetPath: string, encoding: BufferEncoding) => string,
): boolean {
  try {
    const raw = readFileSyncFn(mcpConfigPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return false;
    }
    const servers = (parsed as Readonly<Record<string, unknown>>)["mcpServers"];
    if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
      return false;
    }
    const serversRecord = servers as Readonly<Record<string, unknown>>;
    for (const [key, entry] of Object.entries(serversRecord)) {
      if (
        key.toLowerCase() === "wikiwiz" &&
        typeof entry === "object" &&
        entry !== null &&
        !Array.isArray(entry)
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function resolveClaudeDesktopConfigDir(
  userHomeDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  const override = readEnvDirPath(env, "CLAUDE_DESKTOP_CONFIG_DIR");
  if (override !== null) {
    return override;
  }
  if (platform === "darwin") {
    return path.join(userHomeDir, "Library", "Application Support", "Claude");
  }
  if (platform === "win32") {
    const appData =
      readEnvDirPath(env, "APPDATA") ?? path.join(userHomeDir, "AppData", "Roaming");
    return path.join(appData, "Claude");
  }
  return path.join(userHomeDir, ".config", "Claude");
}

function mcpConfigPointsToLocalSourceCheckout(
  mcpConfigPath: string,
  readFileSyncFn: (targetPath: string, encoding: BufferEncoding) => string,
): boolean {
  try {
    const raw = readFileSyncFn(mcpConfigPath, "utf8");
    const normalized = normalizePosixSlashes(raw);
    return (
      normalized.includes("/packages/cli/dist/") &&
      !normalized.includes("/node_modules/wikiwiz/")
    );
  } catch {
    return false;
  }
}

/**
 * Detects which external harnesses currently have a WikiWiz integration installed (read-only,
 * offline) so `applySelfUpdate` can refresh their `plugin.json`, skills, hooks, and Sweeper agent
 * using the newly-installed CLI binary (`D016` §2).
 *
 * Skips any harness whose MCP config explicitly points to a local source checkout so global npm
 * updates never overwrite a developer's local checkout wiring.
 */
export function detectInstalledHarnessTargets(options: {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly existsSync?: (targetPath: string) => boolean;
  readonly readFileSync?: (targetPath: string, encoding: BufferEncoding) => string;
} = {}): readonly string[] {
  const existsSyncFn = options.existsSync ?? fs.existsSync;
  const readFileSyncFn = options.readFileSync ?? fs.readFileSync;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  const homeFromEnv =
    (typeof env["HOME"] === "string" && env["HOME"].trim().length > 0 ? env["HOME"].trim() : null) ??
    (typeof env["USERPROFILE"] === "string" && env["USERPROFILE"].trim().length > 0
      ? env["USERPROFILE"].trim()
      : null);
  // If a caller supplied an explicit isolated `env` (e.g. `{}` in offline tests) with no HOME,
  // never probe the host user's real home directory.
  const userHomeDir = homeFromEnv ?? (options.env === undefined ? os.homedir() : null);
  if (userHomeDir === null || userHomeDir.trim().length === 0) {
    return [];
  }

  const antigravityConfigRoot =
    readEnvDirPath(env, "ANTIGRAVITY_CONFIG_DIR") ?? path.join(userHomeDir, ".gemini", "config");
  const antigravityPluginDir = path.join(antigravityConfigRoot, "plugins", "wikiwiz");
  const cursorConfigRoot =
    readEnvDirPath(env, "CURSOR_CONFIG_DIR") ?? path.join(userHomeDir, ".cursor");
  const codexConfigRoot = readEnvDirPath(env, "CODEX_HOME") ?? path.join(userHomeDir, ".codex");
  const copilotConfigRoot =
    readEnvDirPath(env, "COPILOT_HOME") ?? path.join(userHomeDir, ".copilot");
  const vscodeUserDir = resolveVsCodeUserConfigDir(userHomeDir, env, platform);
  const claudeDesktopConfigPath = path.join(
    resolveClaudeDesktopConfigDir(userHomeDir, env, platform),
    "claude_desktop_config.json",
  );
  const clineMcpPath =
    readEnvDirPath(env, "CLINE_MCP_SETTINGS_PATH") ??
    path.join(userHomeDir, ".cline", "data", "settings", "cline_mcp_settings.json");

  const checks: ReadonlyArray<{
    readonly harness: string;
    readonly sentinels: readonly string[];
    readonly mcpConfigPath: string;
    readonly requireMcpWikiwizEntry?: boolean;
  }> = [
    {
      harness: "antigravity",
      sentinels: [
        path.join(antigravityPluginDir, "mcp_config.json"),
        path.join(antigravityPluginDir, "plugin.json"),
      ],
      mcpConfigPath: path.join(antigravityPluginDir, "mcp_config.json"),
    },
    {
      harness: "claude-code",
      sentinels: [path.join(userHomeDir, ".claude", "skills", "wikiwiz", "SKILL.md")],
      mcpConfigPath: path.join(userHomeDir, ".claude.json"),
    },
    {
      harness: "claude-desktop",
      sentinels: [claudeDesktopConfigPath],
      mcpConfigPath: claudeDesktopConfigPath,
      requireMcpWikiwizEntry: true,
    },
    {
      harness: "cursor",
      sentinels: [path.join(cursorConfigRoot, "skills", "wikiwiz", "SKILL.md")],
      mcpConfigPath: path.join(cursorConfigRoot, "mcp.json"),
    },
    {
      harness: "codex",
      sentinels: [path.join(codexConfigRoot, "skills", "wikiwiz", "SKILL.md")],
      mcpConfigPath: path.join(codexConfigRoot, "config.toml"),
    },
    {
      harness: "grok-build",
      sentinels: [path.join(userHomeDir, ".grok", "skills", "wikiwiz", "SKILL.md")],
      mcpConfigPath: path.join(userHomeDir, ".grok", "config.toml"),
    },
    {
      harness: "vscode",
      sentinels: [
        path.join(copilotConfigRoot, "skills", "wikiwiz", "SKILL.md"),
        path.join(copilotConfigRoot, "hooks", "wikiwiz.json"),
      ],
      mcpConfigPath: path.join(vscodeUserDir, "mcp.json"),
    },
    {
      harness: "kiro",
      sentinels: [
        path.join(userHomeDir, ".kiro", "steering", "wikiwiz.md"),
        path.join(userHomeDir, ".kiro", "hooks", "wikiwiz.json"),
      ],
      mcpConfigPath: path.join(userHomeDir, ".kiro", "settings", "mcp.json"),
    },
    {
      harness: "windsurf",
      sentinels: [path.join(userHomeDir, ".codeium", "windsurf", "skills", "wikiwiz", "SKILL.md")],
      mcpConfigPath: path.join(userHomeDir, ".codeium", "windsurf", "mcp_config.json"),
    },
    {
      harness: "cline",
      sentinels: [path.join(userHomeDir, ".cline", "rules", "wikiwiz.md")],
      mcpConfigPath: clineMcpPath,
    },
  ];

  const installed: string[] = [];
  for (const check of checks) {
    const present = check.sentinels.some((sentinel) => {
      try {
        return existsSyncFn(sentinel);
      } catch {
        return false;
      }
    });
    if (!present) {
      continue;
    }
    if (
      check.requireMcpWikiwizEntry === true &&
      !mcpConfigHasWikiwizServer(check.mcpConfigPath, readFileSyncFn)
    ) {
      continue;
    }
    if (mcpConfigPointsToLocalSourceCheckout(check.mcpConfigPath, readFileSyncFn)) {
      continue;
    }
    installed.push(check.harness);
  }
  return installed;
}

function findNodeModulesWikiWizDir(normalizedPath: string): string | null {
  const match = /(.*\/node_modules\/wikiwiz)(?:\/|$)/iu.exec(normalizedPath);
  if (match === null || match[1] === undefined) {
    return null;
  }
  return match[1];
}

function hasSourceCheckoutAncestor(
  startPath: string,
  existsSyncFn: (targetPath: string) => boolean,
): boolean {
  let current = path.dirname(path.resolve(startPath));
  while (true) {
    try {
      if (existsSyncFn(path.join(current, ".git"))) {
        return true;
      }
      if (
        existsSyncFn(path.join(current, "pnpm-workspace.yaml")) &&
        existsSyncFn(path.join(current, "packages", "cli", "package.json"))
      ) {
        return true;
      }
    } catch {
      // Ignore unreadable parent directories.
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return false;
}

/**
 * Deterministically classifies how WikiWiz is installed and whether in-app one-click
 * `update.apply` is safe without shell interpolation or privilege escalation (`WOS-200`, `WOS-209`).
 */
export function detectInstallProvenance(
  options: DetectInstallProvenanceOptions = {},
): InstallProvenanceInfo {
  const hostChannel: UpdateCheckHostChannel = options.hostChannel ?? "cli";
  if (hostChannel === "dsh") {
    return {
      installProvenance: "dsh",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: "Update in Plugin Manager.",
      manualUpgradeCommand: null,
    };
  }
  if (hostChannel === "vscode") {
    if (options.extensionMode === 2) {
      return {
        installProvenance: "source-checkout",
        canSelfUpdate: false,
        selfUpdateUnsupportedReason: "Installed from local source.",
        manualUpgradeCommand: null,
      };
    }
    const canInstall = options.vscodeCanInstallExtension === true;
    return {
      installProvenance: "vscode",
      canSelfUpdate: canInstall,
      selfUpdateUnsupportedReason: canInstall ? null : "Open Extensions to update.",
      manualUpgradeCommand: null,
    };
  }

  const accessSyncFn = options.accessSync ?? fs.accessSync;
  const existsSyncFn = options.existsSync ?? fs.existsSync;
  const realpathSyncFn = options.realpathSync ?? fs.realpathSync;
  const rawEntry =
    typeof options.entryPath === "string" && options.entryPath.trim().length > 0
      ? options.entryPath.trim()
      : typeof process.argv[1] === "string" && process.argv[1].trim().length > 0
        ? process.argv[1].trim()
        : (() => {
            try {
              return fileURLToPath(import.meta.url);
            } catch {
              return "";
            }
          })();

  if (rawEntry.length === 0) {
    return {
      installProvenance: "unknown",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: "npm install -g wikiwiz",
    };
  }

  let resolvedRealPath = rawEntry;
  try {
    resolvedRealPath = realpathSyncFn(rawEntry);
  } catch {
    resolvedRealPath = rawEntry;
  }

  const rawPosix = normalizePosixSlashes(rawEntry);
  const realPosix = normalizePosixSlashes(resolvedRealPath);

  const isEphemeral = (p: string): boolean =>
    p.includes("/_npx/") ||
    p.includes("/pnpm/dlx/") ||
    p.includes("/pnpm-dlx") ||
    p.includes("/bunx-");
  if (isEphemeral(rawPosix) || isEphemeral(realPosix)) {
    return {
      installProvenance: "ephemeral-npx",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: "npm install -g wikiwiz",
    };
  }

  const isPnpmGlobal =
    realPosix.includes("/pnpm/global/") ||
    realPosix.includes("/.pnpm-store/") ||
    (realPosix.includes("/pnpm/") && realPosix.includes("/global/")) ||
    rawPosix.includes("/pnpm/global/");
  const isReadOnlyPackageManager =
    realPosix.startsWith("/nix/store/") ||
    realPosix.includes("/nix/store/") ||
    realPosix.includes("/Cellar/") ||
    isPnpmGlobal;
  if (isReadOnlyPackageManager) {
    return {
      installProvenance: "npm-global",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: isPnpmGlobal ? "pnpm add -g wikiwiz" : "npm install -g wikiwiz",
    };
  }

  // Classify resolved `node_modules/wikiwiz` packages BEFORE walking ancestors for `.git`.
  // Version managers like `nvm` (`~/.nvm/.git`) and `asdf` (`~/.asdf/.git`) are Git clones
  // themselves; walking above `node_modules` would falsely mark every global install under `nvm`
  // as a local source checkout. Symlinked dev checkouts (`npm link`) resolve OUTSIDE
  // `node_modules/wikiwiz`, so `realPkgDir` is `null` and they still hit `hasSourceCheckoutAncestor`.
  const realPkgDir = findNodeModulesWikiWizDir(realPosix);
  const isSourceCheckout =
    realPkgDir !== null
      ? (() => {
          try {
            return (
              existsSyncFn(path.join(realPkgDir, ".git")) ||
              (existsSyncFn(path.join(realPkgDir, "pnpm-workspace.yaml")) &&
                existsSyncFn(path.join(realPkgDir, "packages", "cli", "package.json")))
            );
          } catch {
            return false;
          }
        })()
      : hasSourceCheckoutAncestor(resolvedRealPath, existsSyncFn);
  if (isSourceCheckout) {
    return {
      installProvenance: "source-checkout",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: "Installed from local source.",
      manualUpgradeCommand: null,
    };
  }

  const pkgDir = realPkgDir ?? findNodeModulesWikiWizDir(rawPosix);
  if (pkgDir !== null) {
    let writable = false;
    try {
      accessSyncFn(pkgDir, fs.constants.W_OK);
      accessSyncFn(path.dirname(pkgDir), fs.constants.W_OK);
      writable = true;
    } catch {
      writable = false;
    }
    const npmBin =
      options.whichNpm !== undefined
        ? options.whichNpm()
        : defaultWhichNpm(options.env, accessSyncFn, existsSyncFn, {
            ...(options.execPath !== undefined ? { execPath: options.execPath } : {}),
            pkgDir,
          });
    if (writable && npmBin !== null && npmBin.trim().length > 0) {
      return {
        installProvenance: "npm-global",
        canSelfUpdate: true,
        selfUpdateUnsupportedReason: null,
        manualUpgradeCommand: "npm install -g wikiwiz",
      };
    }
    return {
      installProvenance: "npm-global",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: writable
        ? "npm is not available on PATH."
        : "Permission denied for global install.",
      manualUpgradeCommand: "npm install -g wikiwiz",
    };
  }

  return {
    installProvenance: "unknown",
    canSelfUpdate: false,
    selfUpdateUnsupportedReason: null,
    manualUpgradeCommand: "npm install -g wikiwiz",
  };
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: {
    readonly timeout: number;
    readonly env?: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
  },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      [...args],
      {
        timeout: options.timeout,
        ...(options.env !== undefined ? { env: options.env } : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(error);
          return;
        }
        resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

function readInstalledVersionFromDisk(
  entryPath: string | undefined,
  fallbackVersion: string,
  existsSyncFn: (targetPath: string) => boolean = fs.existsSync,
  realpathSyncFn: (targetPath: string) => string = fs.realpathSync,
): string {
  const rawEntry =
    typeof entryPath === "string" && entryPath.trim().length > 0
      ? entryPath.trim()
      : typeof process.argv[1] === "string" && process.argv[1].trim().length > 0
        ? process.argv[1].trim()
        : "";
  if (rawEntry.length > 0) {
    let resolved = rawEntry;
    try {
      resolved = realpathSyncFn(rawEntry);
    } catch {
      resolved = rawEntry;
    }
    const pkgDir =
      findNodeModulesWikiWizDir(normalizePosixSlashes(resolved)) ??
      findNodeModulesWikiWizDir(normalizePosixSlashes(rawEntry));
    if (pkgDir !== null) {
      const pkgJsonPath = path.join(pkgDir, "package.json");
      try {
        if (existsSyncFn(pkgJsonPath)) {
          const parsed: unknown = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
          if (isRecord(parsed) && typeof parsed["version"] === "string") {
            const ver = parsed["version"].trim();
            if (ver.length > 0) {
              return ver;
            }
          }
        }
      } catch {
        // Fall through to fallbackVersion.
      }
    }
  }
  return fallbackVersion;
}

function formatSelfUpdateFailure(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const err = error as {
      readonly code?: unknown;
      readonly killed?: unknown;
      readonly signal?: unknown;
      readonly message?: unknown;
    };
    const code = typeof err.code === "string" ? err.code : null;
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
      return "Permission denied for global install.";
    }
    if (code === "ETIMEDOUT" || err.killed === true) {
      return "Update timed out before finishing.";
    }
    if (err.signal === "SIGTERM" || err.signal === "SIGINT") {
      return "Update was cancelled before finishing.";
    }
    if (typeof err.message === "string" && err.message.trim().length > 0) {
      const firstLine = err.message.trim().split(/\r?\n/u)[0] ?? "";
      if (firstLine.length > 0) {
        return firstLine.length > 160 ? `${firstLine.slice(0, 157)}...` : firstLine;
      }
    }
  }
  return "Global update failed.";
}

/**
 * Executes a strictly user-initiated, provenance-aware self-update (`D016`, `WOS-200`, `WOS-209`).
 *
 * - Never spawns a subprocess for unsupported provenances (`dsh`, `source-checkout`,
 *   `ephemeral-npx`, read-only `npm-global`, or `unknown`).
 * - Never uses shell interpolation or `sudo`.
 * - Updates `$WIKIWIZ_HOME/update-check.json` on success so stale banners do not reappear.
 */
export async function applySelfUpdate(
  options: ApplySelfUpdateOptions = {},
): Promise<UpdateApplyResult> {
  const hostChannel: UpdateCheckHostChannel = options.hostChannel ?? "cli";
  const previousVersion =
    typeof options.currentVersion === "string" && options.currentVersion.trim().length > 0
      ? options.currentVersion.trim()
      : resolveCurrentWikiWizVersion();
  const targetVersion =
    typeof options.targetVersion === "string" && options.targetVersion.trim().length > 0
      ? options.targetVersion.trim()
      : undefined;

  if (options.applyUpdate !== undefined) {
    return options.applyUpdate(
      {
        hostChannel,
        ...(targetVersion !== undefined ? { targetVersion } : {}),
      },
      options.signal,
    );
  }

  const provenance =
    options.provenance ??
    detectInstallProvenance({
      hostChannel,
      ...(options.entryPath !== undefined ? { entryPath: options.entryPath } : {}),
      ...(options.execPath !== undefined ? { execPath: options.execPath } : {}),
      ...(options.extensionMode !== undefined ? { extensionMode: options.extensionMode } : {}),
      ...(options.vscodeCanInstallExtension !== undefined
        ? { vscodeCanInstallExtension: options.vscodeCanInstallExtension }
        : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.accessSync !== undefined ? { accessSync: options.accessSync } : {}),
      ...(options.existsSync !== undefined ? { existsSync: options.existsSync } : {}),
      ...(options.realpathSync !== undefined ? { realpathSync: options.realpathSync } : {}),
      ...(options.whichNpm !== undefined ? { whichNpm: options.whichNpm } : {}),
    });

  if (!provenance.canSelfUpdate || provenance.installProvenance !== "npm-global") {
    return {
      applied: false,
      previousVersion,
      installedVersion: null,
      installProvenance: provenance.installProvenance,
      restartRequired: false,
      canReloadHost: false,
      restartHint: null,
      manualFallbackCommand: provenance.manualUpgradeCommand,
      error:
        provenance.selfUpdateUnsupportedReason ??
        "Automatic update is not supported for this installation.",
    };
  }

  const accessSyncFn = options.accessSync ?? fs.accessSync;
  const existsSyncFn = options.existsSync ?? fs.existsSync;
  const realpathSyncFn = options.realpathSync ?? fs.realpathSync;
  const rawEntry =
    typeof options.entryPath === "string" && options.entryPath.trim().length > 0
      ? options.entryPath.trim()
      : typeof process.argv[1] === "string" && process.argv[1].trim().length > 0
        ? process.argv[1].trim()
        : "";
  let resolvedEntry = rawEntry;
  if (rawEntry.length > 0) {
    try {
      resolvedEntry = realpathSyncFn(rawEntry);
    } catch {
      resolvedEntry = rawEntry;
    }
  }
  const pkgDir =
    findNodeModulesWikiWizDir(normalizePosixSlashes(resolvedEntry)) ??
    findNodeModulesWikiWizDir(normalizePosixSlashes(rawEntry));
  const execPath =
    typeof options.execPath === "string" && options.execPath.trim().length > 0
      ? options.execPath.trim()
      : process.execPath;
  const npmBin =
    options.whichNpm !== undefined
      ? options.whichNpm()
      : defaultWhichNpm(options.env, accessSyncFn, existsSyncFn, {
          execPath,
          pkgDir,
        });
  if (npmBin === null || npmBin.trim().length === 0) {
    return {
      applied: false,
      previousVersion,
      installedVersion: null,
      installProvenance: "npm-global",
      restartRequired: false,
      canReloadHost: false,
      restartHint: null,
      manualFallbackCommand: "npm install -g wikiwiz",
      error: "npm is not available on PATH.",
    };
  }

  const execEnv = buildExecEnvWithNodePath(options.env, npmBin, execPath);
  const execFileImpl = options.execFileImpl ?? defaultExecFile;
  try {
    await execFileImpl(
      npmBin,
      ["install", "-g", "wikiwiz@latest", "--no-audit", "--no-fund"],
      {
        timeout: UPDATE_APPLY_RPC_TIMEOUT_MS,
        env: execEnv,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      },
    );
  } catch (error) {
    return {
      applied: false,
      previousVersion,
      installedVersion: null,
      installProvenance: "npm-global",
      restartRequired: false,
      canReloadHost: false,
      restartHint: null,
      manualFallbackCommand: "npm install -g wikiwiz",
      error: formatSelfUpdateFailure(error),
    };
  }

  const installedVersion = readInstalledVersionFromDisk(
    options.entryPath,
    targetVersion ?? previousVersion,
    existsSyncFn,
    options.realpathSync,
  );
  const nowMs = (options.now ?? Date.now)();
  writeUpdateCheckCacheSafe(
    {
      version: UPDATE_CHECK_CACHE_VERSION,
      latestVersion: installedVersion,
      checkedAtIso: new Date(nowMs).toISOString(),
    },
    options,
  );

  let refreshedHarnesses: readonly string[] = [];
  if (options.refreshInstalledHarnesses !== undefined) {
    try {
      refreshedHarnesses = await options.refreshInstalledHarnesses(installedVersion);
    } catch {
      refreshedHarnesses = [];
    }
  } else {
    const installedTargets = detectInstalledHarnessTargets({
      ...(options.env !== undefined ? { env: options.env } : {}),
      existsSync: existsSyncFn,
      ...(options.readFileSync !== undefined ? { readFileSync: options.readFileSync } : {}),
    });
    if (installedTargets.length > 0) {
      const cliCandidates = [
        ...(pkgDir !== null ? [path.join(pkgDir, "dist", "index.js")] : []),
        ...(resolvedEntry.length > 0 ? [resolvedEntry] : []),
      ];
      const updatedCliEntry =
        cliCandidates.find((candidate) => {
          try {
            return existsSyncFn(candidate);
          } catch {
            return false;
          }
        }) ?? null;
      if (updatedCliEntry !== null && execPath.length > 0) {
        const refreshEnv: NodeJS.ProcessEnv =
          typeof options.homeDir === "string" &&
          options.homeDir.trim().length > 0 &&
          !(typeof execEnv["WIKIWIZ_HOME"] === "string" && execEnv["WIKIWIZ_HOME"].trim().length > 0)
            ? { ...execEnv, WIKIWIZ_HOME: path.resolve(options.homeDir.trim()) }
            : execEnv;
        const refreshed: string[] = [];
        for (const harness of installedTargets) {
          try {
            await execFileImpl(execPath, [updatedCliEntry, "install", harness, "--json"], {
              timeout: HARNESS_REFRESH_TIMEOUT_MS,
              env: refreshEnv,
              ...(options.signal !== undefined ? { signal: options.signal } : {}),
            });
            refreshed.push(harness);
          } catch {
            // Best-effort per harness: never fail an already-applied package upgrade.
          }
        }
        refreshedHarnesses = refreshed;
      }
    }
  }

  return {
    applied: true,
    previousVersion,
    installedVersion,
    installProvenance: "npm-global",
    restartRequired: true,
    canReloadHost: false,
    restartHint: "Restart editor to apply.",
    manualFallbackCommand: null,
    refreshedHarnesses,
    error: null,
  };
}

/**
 * Performs a privacy-respecting passive release update check (`D014` §1a, `D016`, `WOS-200`, `WOS-209`).
 *
 * Never throws: network, timeout, JSON, and filesystem failures always degrade cleanly to
 * `status: "offline"` or `status: "error"` and are NEVER written to `update-check.json`.
 */
export async function checkForUpdates(
  options: CheckForUpdatesOptions = {},
): Promise<AppCheckUpdateResult> {
  const force = options.force === true;
  const hostChannel: UpdateCheckHostChannel = options.hostChannel ?? "cli";
  const currentVersion =
    typeof options.currentVersion === "string" && options.currentVersion.trim().length > 0
      ? options.currentVersion.trim()
      : resolveCurrentWikiWizVersion();
  const registryUrl = options.registryUrl ?? UPDATE_CHECK_DEFAULT_REGISTRY_URL;
  const releaseUrl = options.releaseUrl ?? UPDATE_CHECK_DEFAULT_RELEASE_URL;
  const ttlMs =
    typeof options.ttlMs === "number" && Number.isFinite(options.ttlMs) && options.ttlMs >= 0
      ? options.ttlMs
      : UPDATE_CHECK_TTL_MS;
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_UPDATE_CHECK_TIMEOUT_MS;
  const nowMs = (options.now ?? Date.now)();
  const guidance = resolveUpgradeGuidance(hostChannel);
  const provenance =
    options.provenance ??
    detectInstallProvenance({
      hostChannel,
      ...(options.entryPath !== undefined ? { entryPath: options.entryPath } : {}),
      ...(options.execPath !== undefined ? { execPath: options.execPath } : {}),
      ...(options.extensionMode !== undefined ? { extensionMode: options.extensionMode } : {}),
      ...(options.vscodeCanInstallExtension !== undefined
        ? { vscodeCanInstallExtension: options.vscodeCanInstallExtension }
        : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.accessSync !== undefined ? { accessSync: options.accessSync } : {}),
      ...(options.existsSync !== undefined ? { existsSync: options.existsSync } : {}),
      ...(options.realpathSync !== undefined ? { realpathSync: options.realpathSync } : {}),
      ...(options.whichNpm !== undefined ? { whichNpm: options.whichNpm } : {}),
    });

  const baseFields = {
    currentVersion,
    updateCheckEnabled: true,
    optOutEnvVar: null as string | null,
    upgradeHint: guidance.upgradeHint,
    upgradeCommand: provenance.manualUpgradeCommand ?? guidance.upgradeCommand,
    releaseUrl,
    releaseNotesUrl: releaseUrl,
    installProvenance: provenance.installProvenance,
    canSelfUpdate: provenance.canSelfUpdate,
    selfUpdateUnsupportedReason: provenance.selfUpdateUnsupportedReason,
    manualUpgradeCommand: provenance.manualUpgradeCommand,
  };

  const prefs = readUpdateCheckPreferences(options);
  const optOutEnvVar = detectUpdateCheckOptOutEnvVar(options.env);
  baseFields.updateCheckEnabled = prefs.updateCheckEnabled;
  baseFields.optOutEnvVar = optOutEnvVar;

  if (!force && (optOutEnvVar !== null || !prefs.updateCheckEnabled)) {
    return {
      ...baseFields,
      status: "disabled",
      latestVersion: null,
      updateAvailable: false,
      checkedAtIso: null,
      fromCache: false,
    };
  }

  if (!force) {
    const cached = readUpdateCheckCache(options);
    if (cached !== null) {
      const cachedAtMs = Date.parse(cached.checkedAtIso);
      const ageMs = nowMs - cachedAtMs;
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ttlMs) {
        const updateAvailable = isNewerVersion(currentVersion, cached.latestVersion);
        return {
          ...baseFields,
          status: updateAvailable ? "update-available" : "up-to-date",
          latestVersion: cached.latestVersion,
          updateAvailable,
          checkedAtIso: cached.checkedAtIso,
          fromCache: true,
        };
      }
    }
  }

  const fetchImpl: UpdateCheckFetch | undefined =
    options.fetchImpl ??
    (typeof globalThis.fetch === "function"
      ? (input, init) => globalThis.fetch(input, init)
      : undefined);

  if (fetchImpl === undefined) {
    return {
      ...baseFields,
      status: "offline",
      latestVersion: null,
      updateAvailable: false,
      checkedAtIso: null,
      fromCache: false,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  // Prevent the timeout handle from keeping a short-lived CLI process alive.
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }

  const callerSignal = options.signal;
  const onCallerAbort = (): void => {
    controller.abort();
  };
  if (callerSignal !== undefined) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  try {
    // D014 §1a: plain unauthenticated GET with zero custom headers and zero identifiers.
    const response = await fetchImpl(registryUrl, {
      method: "GET",
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        ...baseFields,
        status: "error",
        latestVersion: null,
        updateAvailable: false,
        checkedAtIso: null,
        fromCache: false,
      };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return {
        ...baseFields,
        status: "error",
        latestVersion: null,
        updateAvailable: false,
        checkedAtIso: null,
        fromCache: false,
      };
    }

    const latestVersion =
      isRecord(body) && typeof body["version"] === "string" ? body["version"].trim() : "";
    if (latestVersion.length === 0 || parseSemver(latestVersion) === null) {
      return {
        ...baseFields,
        status: "error",
        latestVersion: null,
        updateAvailable: false,
        checkedAtIso: null,
        fromCache: false,
      };
    }

    const checkedAtIso = new Date(nowMs).toISOString();
    writeUpdateCheckCacheSafe(
      {
        version: UPDATE_CHECK_CACHE_VERSION,
        latestVersion,
        checkedAtIso,
      },
      options,
    );

    const updateAvailable = isNewerVersion(currentVersion, latestVersion);
    return {
      ...baseFields,
      status: updateAvailable ? "update-available" : "up-to-date",
      latestVersion,
      updateAvailable,
      checkedAtIso,
      fromCache: false,
    };
  } catch {
    return {
      ...baseFields,
      status: "offline",
      latestVersion: null,
      updateAvailable: false,
      checkedAtIso: null,
      fromCache: false,
    };
  } finally {
    clearTimeout(timer);
    if (callerSignal !== undefined) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}
