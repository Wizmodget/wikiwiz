/**
 * Privacy-respecting passive release update checker (`D014` §1a, `D016`, `WOS-112`).
 *
 * Invariants:
 * - Zero custom servers, zero custom headers, zero machine/user/workspace identifiers, and zero
 *   installed-version query parameters: issues a plain unauthenticated `GET` to
 *   `UPDATE_CHECK_DEFAULT_REGISTRY_URL` (`https://registry.npmjs.org/wikiwiz/latest`).
 * - Semver comparison happens strictly locally on disk.
 * - Cached locally in `$WIKIWIZ_HOME/update-check.json` (`~/.wikiwiz/update-check.json`) for 24h
 *   (`UPDATE_CHECK_TTL_MS`), with a short timeout (`<= 2500ms`) and strict fail-open behavior on
 *   offline/network/filesystem errors.
 * - Persists user opt-out (`updateCheckEnabled`, default `true`) in `$WIKIWIZ_HOME/preferences.json`
 *   and skips automatic checks whenever any `UPDATE_CHECK_OPT_OUT_ENV_VARS` variable is truthy.
 * - Supports explicit manual checks (`force: true`) that bypass the 24-hour cache.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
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
  UpdateCheckHostChannel,
} from "./contracts.js";
import { resolveWikiWizHomeDir } from "./workspace-registry.js";

/** Default short timeout (ms) so passive update checks never block startup or CLI commands. */
export const DEFAULT_UPDATE_CHECK_TIMEOUT_MS = 2500 as const;

/** Fallback version if `package.json` cannot be read at runtime. */
const FALLBACK_WIKIWIZ_VERSION = "1.0.0" as const;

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

export interface CheckForUpdatesOptions extends UpdateCheckCommonOptions {
  /** Bypass the 24-hour local cache and automatic opt-out when invoked manually. */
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

/**
 * Performs a privacy-respecting passive release update check (`D014` §1a, `D016`).
 *
 * Never throws: network, timeout, JSON, and filesystem failures always degrade cleanly to
 * `status: "offline"` or `status: "error"`.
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

  const prefs = readUpdateCheckPreferences(options);
  const optOutEnvVar = detectUpdateCheckOptOutEnvVar(options.env);

  if (!force && (optOutEnvVar !== null || !prefs.updateCheckEnabled)) {
    return {
      status: "disabled",
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      checkedAtIso: null,
      fromCache: false,
      updateCheckEnabled: prefs.updateCheckEnabled,
      optOutEnvVar,
      upgradeHint: guidance.upgradeHint,
      upgradeCommand: guidance.upgradeCommand,
      releaseUrl,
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
          status: updateAvailable ? "update-available" : "up-to-date",
          currentVersion,
          latestVersion: cached.latestVersion,
          updateAvailable,
          checkedAtIso: cached.checkedAtIso,
          fromCache: true,
          updateCheckEnabled: prefs.updateCheckEnabled,
          optOutEnvVar,
          upgradeHint: guidance.upgradeHint,
          upgradeCommand: guidance.upgradeCommand,
          releaseUrl,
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
      status: "offline",
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      checkedAtIso: null,
      fromCache: false,
      updateCheckEnabled: prefs.updateCheckEnabled,
      optOutEnvVar,
      upgradeHint: guidance.upgradeHint,
      upgradeCommand: guidance.upgradeCommand,
      releaseUrl,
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
        status: "error",
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        checkedAtIso: null,
        fromCache: false,
        updateCheckEnabled: prefs.updateCheckEnabled,
        optOutEnvVar,
        upgradeHint: guidance.upgradeHint,
        upgradeCommand: guidance.upgradeCommand,
        releaseUrl,
      };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return {
        status: "error",
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        checkedAtIso: null,
        fromCache: false,
        updateCheckEnabled: prefs.updateCheckEnabled,
        optOutEnvVar,
        upgradeHint: guidance.upgradeHint,
        upgradeCommand: guidance.upgradeCommand,
        releaseUrl,
      };
    }

    const latestVersion =
      isRecord(body) && typeof body["version"] === "string" ? body["version"].trim() : "";
    if (latestVersion.length === 0 || parseSemver(latestVersion) === null) {
      return {
        status: "error",
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        checkedAtIso: null,
        fromCache: false,
        updateCheckEnabled: prefs.updateCheckEnabled,
        optOutEnvVar,
        upgradeHint: guidance.upgradeHint,
        upgradeCommand: guidance.upgradeCommand,
        releaseUrl,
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
      status: updateAvailable ? "update-available" : "up-to-date",
      currentVersion,
      latestVersion,
      updateAvailable,
      checkedAtIso,
      fromCache: false,
      updateCheckEnabled: prefs.updateCheckEnabled,
      optOutEnvVar,
      upgradeHint: guidance.upgradeHint,
      upgradeCommand: guidance.upgradeCommand,
      releaseUrl,
    };
  } catch {
    return {
      status: "offline",
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      checkedAtIso: null,
      fromCache: false,
      updateCheckEnabled: prefs.updateCheckEnabled,
      optOutEnvVar,
      upgradeHint: guidance.upgradeHint,
      upgradeCommand: guidance.upgradeCommand,
      releaseUrl,
    };
  } finally {
    clearTimeout(timer);
    if (callerSignal !== undefined) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}
