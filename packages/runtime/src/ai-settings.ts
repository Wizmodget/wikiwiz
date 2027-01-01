/**
 * Host-neutral `ai.settings` store (`D010`, `D013`).
 *
 * One process-scoped store backs three consumers: the `ai.settings.get` / `ai.settings.update` RPC
 * handlers, the `search.askCited` / `prose.simplify` / `home.bootstrap` synthesis handlers (through
 * `withEffectiveRoute`), and the turn-end session distiller's `Auto-capture from chats` gate.
 *
 * Persistence has three tiers, resolved once per read so a toggle applies immediately:
 *
 * 1. **`dsh-config`** — the *host's own* config store, reached through the optional
 *    {@link WikiWizAiSettingsDependencies.persistConfig} / `readConfig` hooks. A DSH profile passes
 *    its atomic `configEditor`, a Code-OSS extension passes a `settings.json` writer, and the
 *    runtime never learns which.
 * 2. **`workspace-telemetry`** — this workspace's `.wikiwiz/telemetry.sqlite` `telemetry_meta` row.
 * 3. **`memory`** — a vault-less process still answers coherently, losing the value on restart.
 *
 * The effective background model is `backgroundModel ?? host default ?? first configured route`,
 * re-resolved on every completion. With no adapter route at all the store reports
 * `effectiveModel: null`, and every synthesis handler degrades to deterministic output instead of
 * guessing a model.
 */

import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_AUTO_CAPTURE_ENABLED,
  isAiApiKeyProvider,
  isBackgroundAiSource,
  isWikiWizAiSettingsPersistenceMode,
  isWikiWizByokProvider,
} from "./contracts.js";
import type {
  AiApiKeyProvider,
  AiGlobalSettings,
  AiSettingsUpdateParams,
  AiUpdateGlobalSettingsParams,
  BackgroundAiSource,
  WikiWizAiModelOption,
  WikiWizAiModelSelection,
  WikiWizAiSettings,
  WikiWizAiSettingsPersistenceMode,
  WikiWizByokProvider,
  WikiWizLlmAdapter,
} from "./contracts.js";
import type { CredentialVault } from "./credential-vault.js";
import { createCredentialVault } from "./credential-vault.js";
import { BYOK_DEFAULT_BASE_URLS } from "./distill/llm-adapter.js";
import type { BackgroundAiHostEnvironment } from "./llm.js";
import {
  resolveBackgroundAiCapabilities,
  resolvePreferredModelSelection,
} from "./llm.js";
import { hasWikiWizManifest, resolveVaultLocation } from "./vault.js";
import type { ResolveStorageHomeOptions } from "./vault.js";
import { resolveCanonicalWorkspaceRoot } from "./runtime.js";
import {
  readTelemetryMetaValue,
  withWorkspaceTelemetry,
  writeTelemetryMetaValue,
} from "./telemetry.js";
import { resolveWikiWizHomeDir } from "./workspace-registry.js";

function canonicalizeSettingsWorkspaceKey(
  workspacePath: string,
  storageOptions?: ResolveStorageHomeOptions,
): string {
  const raw = typeof workspacePath === "string" ? workspacePath.trim() : "";
  if (raw.length === 0) {
    return "";
  }
  if (hasWikiWizManifest(raw)) {
    const canonical = resolveCanonicalWorkspaceRoot(raw, storageOptions);
    if (canonical !== null) {
      return canonical;
    }
  } else {
    try {
      const location = resolveVaultLocation(raw, storageOptions);
      if (location.mode === "managed-separate" && hasWikiWizManifest(location.vaultRoot)) {
        return path.resolve(location.vaultRoot);
      }
    } catch {
      // Best-effort binding lookup; keep canonical realpath fallback.
    }
  }
  try {
    return fs.realpathSync(raw);
  } catch {
    return path.resolve(raw);
  }
}

/** `telemetry_meta` key owning the fallback settings document (`workspace-telemetry` mode). */
export const WIKIWIZ_AI_SETTINGS_META_KEY = "wikiwiz_ai_settings" as const;

/** TTL for the memoized "first configured route" fallback used on the completion hot path. */
const FIRST_SELECTION_TTL_MS = 30_000 as const;

/** Plugin-config key owning the settings block (`dsh-config` mode). */
export const WIKIWIZ_AI_SETTINGS_CONFIG_KEY = "aiSettings" as const;

/** Persisted shape (identical in both durable backends; `effectiveModel` is always derived). */
export interface WikiWizAiSettingsState {
  readonly autoCaptureEnabled: boolean;
  readonly backgroundModel: WikiWizAiModelSelection | null;
}

/** One resolved settings snapshot without the async model catalog. */
export interface ResolvedWikiWizAiSettingsState extends WikiWizAiSettingsState {
  readonly persistenceMode: WikiWizAiSettingsPersistenceMode;
}

/** Defaults used when neither backend holds a settings document. */
export const DEFAULT_WIKIWIZ_AI_SETTINGS_STATE: WikiWizAiSettingsState = {
  autoCaptureEnabled: DEFAULT_AUTO_CAPTURE_ENABLED,
  backgroundModel: null,
};

/** Injectable host seams; every one is optional so offline tests stay deterministic. */
export interface WikiWizAiSettingsDependencies {
  /** Pluggable model adapter or lazy getter (`undefined` = offline, no routes advertised). */
  readonly llm?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined) | undefined;
  /** The host's current default `(provider, model)`, lazily read. */
  readonly defaultModelRoute?:
    | Readonly<WikiWizAiModelSelection>
    | (() => Readonly<WikiWizAiModelSelection> | undefined)
    | undefined;
  /**
   * Optional host config-persistence hook.
   *
   * Return `true` once the host durably stored `state` in its own config store; return `false` (or
   * throw) to fall back to this workspace's `.wikiwiz/telemetry.sqlite` row. The runtime never
   * imports a host config API, so the same store serves DSH, Code-OSS, and a headless CLI.
   */
  readonly persistConfig?:
    | ((state: WikiWizAiSettingsState) => Promise<boolean> | boolean)
    | undefined;
  /** Optional host-side read of a previously persisted `ai.settings` block. */
  readonly readConfig?: (() => WikiWizAiSettingsState | null | undefined) | undefined;
  /** Optional global settings home directory override (defaults to `resolveWikiWizHomeDir()`). */
  readonly homeDir?: string;
  /** Optional environment override when resolving `WIKIWIZ_HOME` for global defaults. */
  readonly env?: NodeJS.ProcessEnv;
  /** Consult `~/.wikiwiz/ai-settings.json` for `autoReviewFinishedChats` defaults when present. */
  readonly useGlobalDefaults?: boolean;
  /** Optional credential vault for non-secret `credential` metadata in `ai.settings.get`. */
  readonly credentialVault?: CredentialVault;
}

/** Narrow store seam consumed by the RPC handlers and the session distiller. */
export interface WikiWizAiSettingsStore {
  /** Full settings snapshot including the advertised model catalog. */
  read(workspacePath: string): Promise<WikiWizAiSettings>;
  /** Applies a partial update and returns the post-update snapshot. */
  update(workspacePath: string, params: AiSettingsUpdateParams): Promise<WikiWizAiSettings>;
  /** Bounded settings snapshot without the (potentially slow) model enumeration. */
  readState(workspacePath: string): ResolvedWikiWizAiSettingsState;
  /** Synchronous gate consulted by the turn-end distiller (`D010`). */
  isAutoCaptureEnabled(workspacePath: string): boolean;
  /** `backgroundModel ?? DSH default ?? first configured route` (`null` when fully offline). */
  resolveEffectiveSelection(workspacePath: string): Promise<WikiWizAiModelSelection | null>;
  /** Advertised `provider/model` pairs from the pluggable adapter (`[]` when offline). */
  listModels(): Promise<readonly WikiWizAiModelOption[]>;
  /** Clears cached auto-review state so global `ai.updateGlobalSettings` takes effect immediately. */
  invalidateAutoReviewCache?(): void;
  /** Drops the in-process cache (settings reload / tests). */
  reset(): void;
}

/**
 * Invalidates cached `Auto-review finished chats` state on a {@link WikiWizAiSettingsStore}.
 * Called by `ai.updateGlobalSettings` (`D023` §4) so global toggles take effect immediately.
 */
export function invalidateAutoReviewCache(
  store?: Pick<WikiWizAiSettingsStore, "invalidateAutoReviewCache" | "reset">,
): void {
  if (store === undefined) {
    return;
  }
  if (typeof store.invalidateAutoReviewCache === "function") {
    store.invalidateAutoReviewCache();
    return;
  }
  store.reset();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Normalizes one `provider`/`model` pair, rejecting empty or malformed selections. */
export function normalizeAiModelSelection(
  value: unknown,
): WikiWizAiModelSelection | null {
  if (value === null || value === undefined) {
    return null;
  }
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const provider = trimmed(record["provider"]);
  const model = trimmed(record["model"]);
  if (provider.length === 0 || model.length === 0) {
    return null;
  }
  const reasoningEffort = trimmed(record["reasoningEffort"]);
  return {
    provider,
    model,
    ...(reasoningEffort.length > 0 ? { reasoningEffort } : {}),
  };
}

/** Parses one persisted JSON document into a settings state (`null` when absent/invalid). */
export function parseWikiWizAiSettingsState(
  raw: string | null | undefined,
): WikiWizAiSettingsState | null {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  if (record === null) {
    return null;
  }
  const autoCaptureEnabled =
    typeof record["autoCaptureEnabled"] === "boolean"
      ? record["autoCaptureEnabled"]
      : DEFAULT_AUTO_CAPTURE_ENABLED;
  const hasBackgroundKey = Object.prototype.hasOwnProperty.call(record, "backgroundModel");
  return {
    autoCaptureEnabled,
    backgroundModel: hasBackgroundKey ? normalizeAiModelSelection(record["backgroundModel"]) : null,
  };
}

/** Serializes one settings state for the telemetry fallback. */
export function serializeWikiWizAiSettingsState(state: WikiWizAiSettingsState): string {
  return JSON.stringify({
    autoCaptureEnabled: state.autoCaptureEnabled,
    backgroundModel: state.backgroundModel,
  } satisfies WikiWizAiSettingsState);
}

/**
 * Normalizes one host-persisted `ai.settings` block into a settings state.
 *
 * Every field is validated independently: a host that stored only `backgroundModel` still gets the
 * locked `autoCaptureEnabled` default instead of a half-applied record.
 */
export function normalizeAiSettingsConfigBlock(
  block: unknown,
): WikiWizAiSettingsState | null {
  const record = asRecord(block);
  if (record === null) {
    return null;
  }
  return {
    autoCaptureEnabled:
      typeof record["autoCaptureEnabled"] === "boolean"
        ? record["autoCaptureEnabled"]
        : DEFAULT_AUTO_CAPTURE_ENABLED,
    backgroundModel: Object.prototype.hasOwnProperty.call(record, "backgroundModel")
      ? normalizeAiModelSelection(record["backgroundModel"])
      : null,
  };
}

/** Builds the next plugin config carrying `state` without disturbing sibling keys. */
export function buildNextAiSettingsConfig(
  currentConfig: Readonly<Record<string, unknown>>,
  state: WikiWizAiSettingsState,
): Record<string, unknown> {
  return {
    ...currentConfig,
    [WIKIWIZ_AI_SETTINGS_CONFIG_KEY]: {
      autoCaptureEnabled: state.autoCaptureEnabled,
      backgroundModel: state.backgroundModel,
    },
  };
}

/**
 * Creates the process-scoped AI settings store (`D010`).
 *
 * One instance is shared by the RPC service and the session distiller so an `ai.settings.update`
 * toggle takes effect on the very next `turn/end` checkpoint without a Host restart.
 */
export function createWikiWizAiSettingsStore(
  deps: WikiWizAiSettingsDependencies = {},
): WikiWizAiSettingsStore {
  const stateCache = new Map<string, WikiWizAiSettingsState>();
  const modeCache = new Map<string, WikiWizAiSettingsPersistenceMode>();
  /** Memoized `first configured route` fallback (see {@link resolveFirstConfiguredSelection}). */
  let firstSelectionCache: { readonly at: number; readonly value: WikiWizAiModelSelection | null } | null =
    null;

  const resolveLlm = (): WikiWizLlmAdapter | undefined => {
    if (typeof deps.llm === "function") {
      try {
        return deps.llm();
      } catch {
        return undefined;
      }
    }
    return deps.llm;
  };

  const resolveDefaultSelection = (): WikiWizAiModelSelection | null =>
    resolvePreferredModelSelection(
      typeof deps.defaultModelRoute === "function"
        ? deps.defaultModelRoute()
        : deps.defaultModelRoute,
    ) ?? null;

  /** `true` when the host supplied a config-persistence hook. */
  const canPersistToConfig = (): boolean => deps.persistConfig !== undefined;

  const readTelemetryState = (
    workspacePath: string,
  ): WikiWizAiSettingsState | null =>
    withWorkspaceTelemetry(workspacePath, (handle) =>
      parseWikiWizAiSettingsState(
        readTelemetryMetaValue(handle, WIKIWIZ_AI_SETTINGS_META_KEY),
      ),
    );

  const persistToTelemetry = (
    workspacePath: string,
    state: WikiWizAiSettingsState,
  ): boolean => {
    const serialized = serializeWikiWizAiSettingsState(state);
    const written = withWorkspaceTelemetry(workspacePath, (handle) => {
      writeTelemetryMetaValue(handle, WIKIWIZ_AI_SETTINGS_META_KEY, serialized);
      return true;
    });
    return written === true;
  };

  const persistToConfig = async (state: WikiWizAiSettingsState): Promise<boolean> => {
    const persist = deps.persistConfig;
    if (persist === undefined) {
      return false;
    }
    try {
      return (await persist(state)) === true;
    } catch {
      return false;
    }
  };

  const readHostConfigState = (): WikiWizAiSettingsState | null => {
    const read = deps.readConfig;
    if (read === undefined) {
      return null;
    }
    try {
      return normalizeAiSettingsConfigBlock(read());
    } catch {
      return null;
    }
  };

  const credentialVault =
    deps.credentialVault ??
    createCredentialVault({
      ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
      ...(deps.env !== undefined ? { env: deps.env } : {}),
    });

  const readGlobalPersistedState = (): PersistedGlobalAiSettings | null => {
    if (deps.useGlobalDefaults === false) {
      return null;
    }
    const globalPath = resolveGlobalAiSettingsPath(deps.homeDir, deps.env);
    if (!fs.existsSync(globalPath)) {
      return null;
    }
    try {
      return parsePersistedGlobalAiSettings(fs.readFileSync(globalPath, "utf8"));
    } catch {
      return null;
    }
  };

  const readGlobalAutoReviewDefault = (): boolean | null => {
    const parsed = readGlobalPersistedState();
    return parsed !== null ? parsed.autoReviewFinishedChats : null;
  };

  const storageHomeOptions = (): ResolveStorageHomeOptions | undefined =>
    deps.homeDir !== undefined
      ? { homeDir: deps.homeDir }
      : deps.env !== undefined
        ? { homeDir: resolveWikiWizHomeDir(deps.env) }
        : undefined;

  const loadState = (workspacePath: string): WikiWizAiSettingsState => {
    const key = canonicalizeSettingsWorkspaceKey(workspacePath, storageHomeOptions());
    const globalAuto = readGlobalAutoReviewDefault();
    const applyGlobalAuto = (state: WikiWizAiSettingsState): WikiWizAiSettingsState =>
      globalAuto !== null && state.autoCaptureEnabled !== globalAuto
        ? { ...state, autoCaptureEnabled: globalAuto }
        : state;

    const cached = stateCache.get(key);
    if (cached !== undefined) {
      return applyGlobalAuto(cached);
    }
    const fromConfig = readHostConfigState();
    if (fromConfig !== null) {
      const resolved = applyGlobalAuto(fromConfig);
      stateCache.set(key, resolved);
      modeCache.set(key, "dsh-config");
      return resolved;
    }
    const fromTelemetry = readTelemetryState(key);
    if (fromTelemetry !== null) {
      const resolved = applyGlobalAuto(fromTelemetry);
      stateCache.set(key, resolved);
      modeCache.set(key, "workspace-telemetry");
      return resolved;
    }
    const fallbackState: WikiWizAiSettingsState =
      globalAuto !== null
        ? { ...DEFAULT_WIKIWIZ_AI_SETTINGS_STATE, autoCaptureEnabled: globalAuto }
        : DEFAULT_WIKIWIZ_AI_SETTINGS_STATE;
    stateCache.set(key, fallbackState);
    return fallbackState;
  };

  const resolvePersistenceMode = (
    workspacePath: string,
  ): WikiWizAiSettingsPersistenceMode => {
    const key = canonicalizeSettingsWorkspaceKey(workspacePath, storageHomeOptions());
    const cached = modeCache.get(key);
    if (cached !== undefined && isWikiWizAiSettingsPersistenceMode(cached)) {
      return cached;
    }
    if (canPersistToConfig()) {
      return "dsh-config";
    }
    // A live WikiWiz vault owns a declared `.wikiwiz/telemetry.sqlite`; a vault-less process
    // falls through to in-memory so the RPC still answers coherently.
    const telemetryUsable = withWorkspaceTelemetry(key, () => true) === true;
    return telemetryUsable ? "workspace-telemetry" : "memory";
  };

  const listModels = async (): Promise<readonly WikiWizAiModelOption[]> => {
    const llm = resolveLlm();
    if (llm === undefined || typeof llm.listModels !== "function") {
      return [];
    }
    try {
      const models = await llm.listModels();
      return Array.isArray(models) ? models : [];
    } catch {
      // A dormant/uncredentialed provider silently advertises no usable routes.
      return [];
    }
  };

  /**
   * First configured adapter route, used when neither the override nor the host default exists.
   *
   * `listModels` can round-trip to each provider, and this sits on the per-completion routing path,
   * so the answer is memoized for {@link FIRST_SELECTION_TTL_MS}. The sidebar's model catalog
   * (`ai.settings.get`) always re-enumerates, so a newly configured provider still appears promptly.
   */
  const resolveFirstConfiguredSelection =
    async (): Promise<WikiWizAiModelSelection | null> => {
      const now = Date.now();
      if (
        firstSelectionCache !== null &&
        now - firstSelectionCache.at < FIRST_SELECTION_TTL_MS
      ) {
        return firstSelectionCache.value;
      }
      const models = await listModels();
      const first = models[0];
      const value: WikiWizAiModelSelection | null =
        first === undefined ? null : { provider: first.provider, model: first.model };
      firstSelectionCache = { at: now, value };
      return value;
    };

  const readCredentialMetadata = async () => {
    const globalState = readGlobalPersistedState();
    const requestedProvider =
      globalState !== null &&
      globalState.source === "api-key" &&
      isAiApiKeyProvider(globalState.provider)
        ? globalState.provider
        : null;
    const status = await credentialVault.getCredentialStatus(requestedProvider);
    return {
      hasApiKey: status.hasApiKey,
      storageKind: status.storageKind,
      storageBackend: status.storageKind,
      keyHint: status.keyHint,
      ...(status.provider !== undefined ? { provider: status.provider } : {}),
      ...(status.envVarName !== undefined ? { envVarName: status.envVarName } : {}),
    };
  };

  const read = async (workspacePath: string): Promise<WikiWizAiSettings> => {
    const state = loadState(workspacePath);
    const persistenceMode = resolvePersistenceMode(workspacePath);
    const [availableModels, defaultModel, credential] = await Promise.all([
      listModels(),
      Promise.resolve(resolveDefaultSelection()),
      readCredentialMetadata(),
    ]);
    const effectiveModel =
      state.backgroundModel ??
      defaultModel ??
      (availableModels[0] !== undefined
        ? { provider: availableModels[0].provider, model: availableModels[0].model }
        : null);
    const result = {
      autoCaptureEnabled: state.autoCaptureEnabled,
      backgroundModel: state.backgroundModel,
      defaultModel,
      effectiveModel,
      availableModels,
      persistenceMode,
      credential,
    };
    return result;
  };

  const update = async (
    workspacePath: string,
    params: AiSettingsUpdateParams,
  ): Promise<WikiWizAiSettings> => {
    const key = canonicalizeSettingsWorkspaceKey(workspacePath, storageHomeOptions());
    const previous = loadState(key);
    const hasAuto = typeof params.autoCaptureEnabled === "boolean";
    const hasModel = Object.prototype.hasOwnProperty.call(params, "backgroundModel");
    const next: WikiWizAiSettingsState = {
      autoCaptureEnabled: hasAuto
        ? (params.autoCaptureEnabled as boolean)
        : previous.autoCaptureEnabled,
      backgroundModel: hasModel
        ? normalizeAiModelSelection(params.backgroundModel)
        : previous.backgroundModel,
    };

    let mode: WikiWizAiSettingsPersistenceMode;
    if (canPersistToConfig() && (await persistToConfig(next))) {
      mode = "dsh-config";
      // Profile config applies across every workspace alias in this process; drop stale aliases.
      stateCache.clear();
      modeCache.clear();
    } else if (persistToTelemetry(key, next)) {
      mode = "workspace-telemetry";
    } else {
      mode = "memory";
    }
    stateCache.set(key, next);
    modeCache.set(key, mode);

    const settings = await read(key);
    return { ...settings, persistenceMode: mode };
  };

  return {
    read,
    update,
    readState(workspacePath: string): ResolvedWikiWizAiSettingsState {
      const state = loadState(workspacePath);
      return { ...state, persistenceMode: resolvePersistenceMode(workspacePath) };
    },
    isAutoCaptureEnabled(workspacePath: string): boolean {
      return loadState(workspacePath).autoCaptureEnabled;
    },
    async resolveEffectiveSelection(
      workspacePath: string,
    ): Promise<WikiWizAiModelSelection | null> {
      const state = loadState(workspacePath);
      return (
        state.backgroundModel ??
        resolveDefaultSelection() ??
        (await resolveFirstConfiguredSelection())
      );
    },
    listModels,
    invalidateAutoReviewCache(): void {
      stateCache.clear();
    },
    reset(): void {
      stateCache.clear();
      modeCache.clear();
      firstSelectionCache = null;
    },
  };
}

/** Never-failing store for Hosts with no settings backend (offline CLIs, bare unit tests). */
export function createInMemoryAiSettingsStore(
  overrides: Partial<WikiWizAiSettingsState> = {},
): WikiWizAiSettingsStore {
  let state: WikiWizAiSettingsState = {
    autoCaptureEnabled: overrides.autoCaptureEnabled ?? DEFAULT_AUTO_CAPTURE_ENABLED,
    backgroundModel: normalizeAiModelSelection(overrides.backgroundModel ?? null),
  };
  const snapshot = (): WikiWizAiSettings => ({
    autoCaptureEnabled: state.autoCaptureEnabled,
    backgroundModel: state.backgroundModel,
    defaultModel: null,
    effectiveModel: state.backgroundModel,
    availableModels: [],
    persistenceMode: "memory",
  });

  return {
    async read(): Promise<WikiWizAiSettings> {
      return snapshot();
    },
    async update(_workspacePath: string, params: AiSettingsUpdateParams) {
      const hasAuto = typeof params.autoCaptureEnabled === "boolean";
      const hasModel = Object.prototype.hasOwnProperty.call(params, "backgroundModel");
      state = {
        autoCaptureEnabled: hasAuto ? (params.autoCaptureEnabled as boolean) : state.autoCaptureEnabled,
        backgroundModel: hasModel
          ? normalizeAiModelSelection(params.backgroundModel)
          : state.backgroundModel,
      };
      return snapshot();
    },
    readState(): ResolvedWikiWizAiSettingsState {
      return { ...state, persistenceMode: "memory" };
    },
    isAutoCaptureEnabled(): boolean {
      return state.autoCaptureEnabled;
    },
    async resolveEffectiveSelection(): Promise<WikiWizAiModelSelection | null> {
      return state.backgroundModel;
    },
    async listModels(): Promise<readonly WikiWizAiModelOption[]> {
      return [];
    },
    invalidateAutoReviewCache(): void {
      // Pure in-memory store: nothing to invalidate.
    },
    reset(): void {
      // Pure in-memory store: nothing to invalidate.
    },
  };
}

// ============================================================================
// Global Background AI & Auto-Review Store (`~/.wikiwiz/ai-settings.json`, `D023`)
// ============================================================================

/** Filename inside `$WIKIWIZ_HOME` (`~/.wikiwiz/ai-settings.json`). */
export const WIKIWIZ_GLOBAL_AI_SETTINGS_FILENAME = "ai-settings.json" as const;

export interface PersistedGlobalAiSettings {
  readonly version: 1;
  readonly source: BackgroundAiSource;
  readonly autoReviewFinishedChats: boolean;
  readonly modelId: string | null;
  readonly provider: AiApiKeyProvider | WikiWizByokProvider | null;
  readonly ollamaBaseUrl: string;
  readonly ollamaModel: string | null;
  readonly apiKeyBaseUrl: string | null;
  readonly apiKeyModel: string | null;
  readonly updatedAt: string | null;
}

export const DEFAULT_PERSISTED_GLOBAL_AI_SETTINGS: PersistedGlobalAiSettings = {
  version: 1,
  source: "host-builtin",
  autoReviewFinishedChats: DEFAULT_AUTO_CAPTURE_ENABLED,
  modelId: null,
  provider: null,
  ollamaBaseUrl: BYOK_DEFAULT_BASE_URLS.ollama,
  ollamaModel: null,
  apiKeyBaseUrl: null,
  apiKeyModel: null,
  updatedAt: null,
};

/**
 * Normalizes a `BackgroundAiSource`, accepting both locked `WOS-132` literals and legacy
 * `D023.md` prose tags (`host-native`, `local-ollama`, `offline`) backwards-compatibly.
 */
export function normalizeBackgroundAiSource(
  value: unknown,
  fallback: BackgroundAiSource = "host-builtin",
): BackgroundAiSource {
  if (isBackgroundAiSource(value)) {
    return value;
  }
  if (typeof value === "string") {
    switch (value.trim().toLowerCase()) {
      case "host-native":
        return "host-builtin";
      case "local-ollama":
        return "ollama";
      case "offline":
        return "off";
    }
  }
  return fallback;
}

/** Resolves `$WIKIWIZ_HOME/ai-settings.json` (respecting `WIKIWIZ_HOME`). */
export function resolveGlobalAiSettingsPath(
  homeDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const resolvedHome =
    typeof homeDir === "string" && homeDir.trim().length > 0
      ? path.resolve(homeDir.trim())
      : resolveWikiWizHomeDir(env);
  return path.join(resolvedHome, WIKIWIZ_GLOBAL_AI_SETTINGS_FILENAME);
}

function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const clean = value.trim();
  return clean.length > 0 ? clean : null;
}

function normalizeProviderOrNull(
  value: unknown,
): AiApiKeyProvider | WikiWizByokProvider | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const clean = value.trim();
  if (isAiApiKeyProvider(clean) || isWikiWizByokProvider(clean)) {
    return clean;
  }
  return null;
}

/**
 * Parses persisted `ai-settings.json` defensively while stripping any plaintext secret fields
 * (`api_keys_forbid_silent_plaintext_fallback: true`).
 */
export function parsePersistedGlobalAiSettings(
  raw: string | null | undefined,
): PersistedGlobalAiSettings {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return DEFAULT_PERSISTED_GLOBAL_AI_SETTINGS;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_PERSISTED_GLOBAL_AI_SETTINGS;
  }
  const record = asRecord(parsed);
  if (record === null) {
    return DEFAULT_PERSISTED_GLOBAL_AI_SETTINGS;
  }
  const ollamaBaseUrl =
    normalizeOptionalString(record["ollamaBaseUrl"])?.replace(/\/+$/u, "") ??
    BYOK_DEFAULT_BASE_URLS.ollama;
  return {
    version: 1,
    source: normalizeBackgroundAiSource(record["source"], "host-builtin"),
    autoReviewFinishedChats:
      typeof record["autoReviewFinishedChats"] === "boolean"
        ? record["autoReviewFinishedChats"]
        : DEFAULT_AUTO_CAPTURE_ENABLED,
    modelId: normalizeOptionalString(record["modelId"]),
    provider: normalizeProviderOrNull(record["provider"]),
    ollamaBaseUrl,
    ollamaModel: normalizeOptionalString(record["ollamaModel"]),
    apiKeyBaseUrl: normalizeOptionalString(record["apiKeyBaseUrl"])?.replace(/\/+$/u, "") ?? null,
    apiKeyModel: normalizeOptionalString(record["apiKeyModel"]),
    updatedAt: normalizeOptionalString(record["updatedAt"]),
  };
}

/** Serializes global settings while guaranteeing zero plaintext secret keys are written to disk. */
export function serializePersistedGlobalAiSettings(
  state: PersistedGlobalAiSettings,
): string {
  const safeDoc: PersistedGlobalAiSettings = {
    version: 1,
    source: normalizeBackgroundAiSource(state.source),
    autoReviewFinishedChats: state.autoReviewFinishedChats,
    modelId: state.modelId,
    provider: state.provider,
    ollamaBaseUrl: state.ollamaBaseUrl,
    ollamaModel: state.ollamaModel,
    apiKeyBaseUrl: state.apiKeyBaseUrl,
    apiKeyModel: state.apiKeyModel,
    updatedAt: state.updatedAt,
  };
  return `${JSON.stringify(safeDoc, null, 2)}\n`;
}

function writeGlobalSettingsAtomically(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now().toString(36)}.tmp`,
  );
  try {
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    throw error;
  }
}

export interface CreateGlobalAiSettingsStoreOptions {
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly credentialVault?: CredentialVault;
  readonly host?:
    | BackgroundAiHostEnvironment
    | (() => BackgroundAiHostEnvironment | Promise<BackgroundAiHostEnvironment>);
  readonly now?: () => string;
}

export interface GlobalAiSettingsStore {
  read(): Promise<AiGlobalSettings>;
  readState(): PersistedGlobalAiSettings;
  update(params: AiUpdateGlobalSettingsParams): Promise<AiGlobalSettings>;
  isAutoReviewEnabled(): boolean;
  getPersistencePath(): string;
}

/**
 * Global Background AI & `Auto-review finished chats` store backed by `~/.wikiwiz/ai-settings.json`
 * (`D023` §2, `background_ai_settings_global_scope: true`, `auto_review_chats_global_scope: true`).
 */
export function createGlobalAiSettingsStore(
  options: CreateGlobalAiSettingsStoreOptions = {},
): GlobalAiSettingsStore {
  const env = options.env ?? process.env;
  const resolvedHome =
    typeof options.homeDir === "string" && options.homeDir.trim().length > 0
      ? path.resolve(options.homeDir.trim())
      : resolveWikiWizHomeDir(env);
  const persistencePath = resolveGlobalAiSettingsPath(resolvedHome, env);
  const credentialVault =
    options.credentialVault ??
    createCredentialVault({ homeDir: resolvedHome, env });
  const now = options.now ?? (() => new Date().toISOString());

  const resolveHost = async (): Promise<BackgroundAiHostEnvironment> => {
    if (typeof options.host === "function") {
      try {
        return await options.host();
      } catch {
        return {};
      }
    }
    return options.host ?? {};
  };

  const readState = (): PersistedGlobalAiSettings => {
    try {
      if (!fs.existsSync(persistencePath)) {
        return DEFAULT_PERSISTED_GLOBAL_AI_SETTINGS;
      }
      return parsePersistedGlobalAiSettings(fs.readFileSync(persistencePath, "utf8"));
    } catch {
      return DEFAULT_PERSISTED_GLOBAL_AI_SETTINGS;
    }
  };

  const toSnapshot = async (
    state: PersistedGlobalAiSettings,
  ): Promise<AiGlobalSettings> => {
    const requestedProvider = isAiApiKeyProvider(state.provider) ? state.provider : null;
    const [credential, host] = await Promise.all([
      credentialVault.getCredentialStatus(
        state.source === "api-key" ? requestedProvider : null,
      ),
      resolveHost(),
    ]);
    const capabilities = resolveBackgroundAiCapabilities({
      settings: state,
      credential,
      host,
    });
    return {
      source: state.source,
      autoReviewFinishedChats: state.autoReviewFinishedChats,
      modelId: state.modelId,
      provider: state.provider,
      ollamaBaseUrl: state.ollamaBaseUrl,
      ollamaModel: state.ollamaModel,
      apiKeyBaseUrl: state.apiKeyBaseUrl,
      apiKeyModel: state.apiKeyModel,
      credential,
      capabilities,
      persistencePath,
      updatedAt: state.updatedAt,
    };
  };

  return {
    async read(): Promise<AiGlobalSettings> {
      return toSnapshot(readState());
    },
    readState,
    async update(params: AiUpdateGlobalSettingsParams): Promise<AiGlobalSettings> {
      const prev = readState();
      const nextSource =
        params.source !== undefined
          ? normalizeBackgroundAiSource(params.source, prev.source)
          : prev.source;
      const next: PersistedGlobalAiSettings = {
        version: 1,
        source: nextSource,
        autoReviewFinishedChats:
          typeof params.autoReviewFinishedChats === "boolean"
            ? params.autoReviewFinishedChats
            : prev.autoReviewFinishedChats,
        modelId: Object.prototype.hasOwnProperty.call(params, "modelId")
          ? normalizeOptionalString(params.modelId)
          : prev.modelId,
        provider: Object.prototype.hasOwnProperty.call(params, "provider")
          ? normalizeProviderOrNull(params.provider)
          : prev.provider,
        ollamaBaseUrl:
          params.ollamaBaseUrl !== undefined
            ? normalizeOptionalString(params.ollamaBaseUrl)?.replace(/\/+$/u, "") ??
              BYOK_DEFAULT_BASE_URLS.ollama
            : prev.ollamaBaseUrl,
        ollamaModel: Object.prototype.hasOwnProperty.call(params, "ollamaModel")
          ? normalizeOptionalString(params.ollamaModel)
          : prev.ollamaModel,
        apiKeyBaseUrl: Object.prototype.hasOwnProperty.call(params, "apiKeyBaseUrl")
          ? normalizeOptionalString(params.apiKeyBaseUrl)?.replace(/\/+$/u, "") ?? null
          : prev.apiKeyBaseUrl,
        apiKeyModel: Object.prototype.hasOwnProperty.call(params, "apiKeyModel")
          ? normalizeOptionalString(params.apiKeyModel)
          : prev.apiKeyModel,
        updatedAt: now(),
      };
      writeGlobalSettingsAtomically(
        persistencePath,
        serializePersistedGlobalAiSettings(next),
      );
      return toSnapshot(next);
    },
    isAutoReviewEnabled(): boolean {
      return readState().autoReviewFinishedChats;
    },
    getPersistencePath(): string {
      return persistencePath;
    },
  };
}
