/**
 * DSH `ctx.configEditor` + `ctx.llm` adapter for `ai.settings` (`D010`, `D013`, `WOS-89`).
 *
 * Keeps only DeepSeek Harness's Cordis profile-persistence seam (`ctx.get("configEditor")` +
 * `ctx.fiber.entry`, honoring `dsh-configeditor-edit-returns-void-not-the-next-conf` where
 * `editor.edit` resolves `Promise<void>`) and delegates caching, `.wikiwiz/telemetry.sqlite`
 * fallback, and model selection resolution to `@wikiwiz/runtime`.
 */

export {
  DEFAULT_WIKIWIZ_AI_SETTINGS_STATE,
  WIKIWIZ_AI_SETTINGS_CONFIG_KEY,
  WIKIWIZ_AI_SETTINGS_META_KEY,
  buildNextAiSettingsConfig,
  createGlobalAiSettingsStore,
  createInMemoryAiSettingsStore,
  normalizeAiModelSelection,
  normalizeAiSettingsConfigBlock,
  parsePersistedGlobalAiSettings,
  parseWikiWizAiSettingsState,
  resolveGlobalAiSettingsPath,
  serializePersistedGlobalAiSettings,
  serializeWikiWizAiSettingsState,
} from "@wikiwiz/runtime/ai-settings.js";
export type {
  CreateGlobalAiSettingsStoreOptions,
  GlobalAiSettingsStore,
  PersistedGlobalAiSettings,
  ResolvedWikiWizAiSettingsState,
  WikiWizAiSettingsState,
  WikiWizAiSettingsStore,
} from "@wikiwiz/runtime/ai-settings.js";

import {
  WIKIWIZ_AI_SETTINGS_CONFIG_KEY,
  buildNextAiSettingsConfig,
  createWikiWizAiSettingsStore as createRuntimeAiSettingsStore,
  normalizeAiSettingsConfigBlock,
  type WikiWizAiSettingsState,
  type WikiWizAiSettingsStore,
} from "@wikiwiz/runtime/ai-settings.js";
import type {
  DshAgentModelSelection,
  DshConfigEditorService,
  DshHostLlmService,
} from "../contracts/dsh-sdk.js";
import { createWikiWizLlmAdapter } from "./llm.js";

/** Injectable DSH Host seams; every one is optional so offline tests stay deterministic. */
export interface WikiWizAiSettingsDependencies {
  /** Audited `ctx.llm` service or lazy Cordis lookup (`undefined` = offline). */
  readonly llm?: DshHostLlmService | (() => DshHostLlmService | undefined) | undefined;
  /** Current DSH default model (`agentDefaultModel.currentSelection()`), lazily read. */
  readonly defaultModelRoute?:
    | Readonly<DshAgentModelSelection>
    | (() => Readonly<DshAgentModelSelection> | undefined)
    | undefined;
  /** DSH profile config editor (`ctx.get("configEditor")`). */
  readonly configEditor?:
    | DshConfigEditorService
    | (() => DshConfigEditorService | undefined)
    | undefined;
  /** The plugin's own Loader entry (`ctx.fiber.entry`). */
  readonly fiberEntry?: unknown | (() => unknown);
  /** Optional home directory override for global AI settings (`D023`, tests). */
  readonly homeDir?: string;
  /** Optional environment override for global AI settings (`D023`, tests). */
  readonly env?: NodeJS.ProcessEnv;
  /** Set `false` to disable `~/.wikiwiz/ai-settings.json` fallback defaults. */
  readonly useGlobalDefaults?: boolean;
}

interface FiberEntryLike {
  readonly options?: {
    readonly config?: Readonly<Record<string, unknown>>;
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Creates the process-scoped AI settings store (`D010`) wired to DSH's `configEditor` and `ctx.llm`.
 */
export function createWikiWizAiSettingsStore(
  deps: WikiWizAiSettingsDependencies = {},
): WikiWizAiSettingsStore {
  const llmAdapter = createWikiWizLlmAdapter(deps.llm, deps.defaultModelRoute);

  const resolveConfigEditor = (): DshConfigEditorService | undefined => {
    if (typeof deps.configEditor === "function") {
      try {
        return deps.configEditor();
      } catch {
        return undefined;
      }
    }
    return deps.configEditor;
  };

  const resolveFiberEntry = (): unknown => {
    if (typeof deps.fiberEntry === "function") {
      try {
        return deps.fiberEntry();
      } catch {
        return undefined;
      }
    }
    return deps.fiberEntry;
  };

  const readConfigEntryState = (): WikiWizAiSettingsState | null => {
    const options = asRecord((resolveFiberEntry() as FiberEntryLike | null)?.options);
    const config = asRecord(options?.["config"]);
    if (config === null) {
      return null;
    }
    return normalizeAiSettingsConfigBlock(config[WIKIWIZ_AI_SETTINGS_CONFIG_KEY]);
  };

  const persistToConfig = async (state: WikiWizAiSettingsState): Promise<boolean> => {
    const editor = resolveConfigEditor();
    const entry = resolveFiberEntry();
    if (editor === undefined || entry == null) {
      return false;
    }
    try {
      await editor.edit(entry, (current) =>
        buildNextAiSettingsConfig(asRecord(current) ?? {}, state),
      );
      return true;
    } catch {
      return false;
    }
  };

  const baseDeps = {
    llm: llmAdapter,
    ...(deps.defaultModelRoute !== undefined ? { defaultModelRoute: deps.defaultModelRoute } : {}),
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
    ...(deps.env !== undefined ? { env: deps.env } : {}),
    ...(deps.useGlobalDefaults !== undefined ? { useGlobalDefaults: deps.useGlobalDefaults } : {}),
  };

  const telemetryStore = createRuntimeAiSettingsStore(baseDeps);
  const configStore = createRuntimeAiSettingsStore({
    ...baseDeps,
    persistConfig: persistToConfig,
    readConfig: readConfigEntryState,
  });

  const activeStore = (): WikiWizAiSettingsStore => {
    const canPersist = resolveConfigEditor() !== undefined && resolveFiberEntry() != null;
    return canPersist || readConfigEntryState() !== null ? configStore : telemetryStore;
  };

  return {
    read: (workspacePath) => activeStore().read(workspacePath),
    async update(workspacePath, params) {
      const result = await activeStore().update(workspacePath, params);
      telemetryStore.reset();
      return result;
    },
    readState: (workspacePath) => activeStore().readState(workspacePath),
    isAutoCaptureEnabled: (workspacePath) => activeStore().isAutoCaptureEnabled(workspacePath),
    resolveEffectiveSelection: (workspacePath) =>
      activeStore().resolveEffectiveSelection(workspacePath),
    listModels: () => activeStore().listModels(),
    invalidateAutoReviewCache(): void {
      telemetryStore.invalidateAutoReviewCache?.();
      configStore.invalidateAutoReviewCache?.();
    },
    reset(): void {
      telemetryStore.reset();
      configStore.reset();
    },
  };
}
