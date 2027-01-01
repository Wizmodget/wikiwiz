/**
 * `ai.settings.*` and Sprint 15 `ai.*` Background AI RPC handlers (`D010`, `D023`, `WOS-64`, `WOS-136`).
 *
 * Exports:
 * - Legacy per-session/DSH handlers (`aiSettingsGet`, `aiSettingsUpdate`)
 * - Sprint 15 global two-plane Background AI & OS-vault handlers matching `Sprint15RpcMethodMap`:
 *   - `aiSaveApiKey` (`ai.saveApiKey` — write-only, never echoes plaintext secret)
 *   - `aiDeleteApiKey` (`ai.deleteApiKey`)
 *   - `aiGetGlobalSettings` (`ai.getGlobalSettings`)
 *   - `aiUpdateGlobalSettings` (`ai.updateGlobalSettings`)
 *   - `aiTestConnection` (`ai.testConnection`)
 *   - `aiListHostModels` (`ai.listHostModels` — zero network unless `detectLocalOllama: true`)
 *   - `aiHandoffAction` (`ai.handoffAction`)
 * - `createAiSettingsServiceHandlers(...)` for `WOS-138` RPC router wiring.
 */

import {
  isAiApiKeyProvider,
  isAiHandoffActionKind,
  isBackgroundAiSource,
  isWikiWizByokProvider,
} from "../contracts.js";
import type {
  AiApiKeyProvider,
  AiDeleteApiKeyParams,
  AiDeleteApiKeyResult,
  AiGetGlobalSettingsParams,
  AiGetGlobalSettingsResult,
  AiGlobalSettings,
  AiHandoffActionParams,
  AiHandoffActionResult,
  AiListHostModelsParams,
  AiListHostModelsResult,
  AiSaveApiKeyParams,
  AiSaveApiKeyResult,
  AiSettingsGetParams,
  AiSettingsGetResult,
  AiSettingsUpdateParams,
  AiSettingsUpdateResult,
  AiTestConnectionParams,
  AiTestConnectionResult,
  AiUpdateGlobalSettingsParams,
  AiUpdateGlobalSettingsResult,
  WikiWizAiModelOption,
  WikiWizLlmAdapter,
  WikiWizSprint15HostService,
} from "../contracts.js";
import {
  createGlobalAiSettingsStore,
  type GlobalAiSettingsStore,
  type WikiWizAiSettingsStore,
} from "../ai-settings.js";
import {
  createCredentialVault,
  type CredentialVault,
  type HostSecretStorageAdapter,
} from "../credential-vault.js";
import {
  BYOK_DEFAULT_BASE_URLS,
  DEFAULT_API_KEY_MODELS,
  mapApiKeyProviderToByokProvider,
  normalizeByokLlmConfig,
  probeLocalOllamaModels,
  testByokProviderConnection,
} from "../distill/llm-adapter.js";
import { validationError } from "../errors.js";
import {
  createTwoPlaneLlmAdapters,
  resolveBackgroundAiCapabilities,
  type BackgroundAiHostEnvironment,
  type TwoPlaneLlmAdapters,
} from "../llm.js";

/** Resolves one optional `workspacePath` parameter without accepting a non-string value. */
function resolveOptionalWorkspacePath(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError("wikiwiz ai.settings `workspacePath` must be a non-empty string.", {
      workspacePath: value,
    });
  }
  return value.trim();
}

function assertBooleanOrUndefined(value: unknown, field: string): void {
  if (value === undefined) {
    return;
  }
  if (typeof value !== "boolean") {
    throw validationError(`ai.settings.update \`${field}\` must be a boolean.`, { [field]: value });
  }
}

/**
 * Validates a `backgroundModel` patch.
 *
 * `null` (follow DSH default) and omission are distinct: omission leaves the current override
 * untouched, while `null` clears it.
 */
function assertBackgroundModelPatch(value: unknown): void {
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw validationError(
      "ai.settings.update `backgroundModel` must be null or a { provider, model, reasoningEffort? } object.",
      { backgroundModel: value },
    );
  }
  const record = value as Record<string, unknown>;
  const provider = typeof record["provider"] === "string" ? record["provider"].trim() : "";
  const model = typeof record["model"] === "string" ? record["model"].trim() : "";
  if (provider.length === 0 || model.length === 0) {
    throw validationError(
      "ai.settings.update `backgroundModel` requires non-empty `provider` and `model` strings.",
      { backgroundModel: value },
    );
  }
  const reasoningEffort = record["reasoningEffort"];
  if (reasoningEffort !== undefined && typeof reasoningEffort !== "string") {
    throw validationError(
      "ai.settings.update `backgroundModel.reasoningEffort` must be a string when provided.",
      { backgroundModel: value },
    );
  }
}

/** Reads the current AI model & auto-capture settings for one workspace. */
export async function aiSettingsGet(
  workspacePath: string,
  params: AiSettingsGetParams,
  store: WikiWizAiSettingsStore,
): Promise<AiSettingsGetResult> {
  resolveOptionalWorkspacePath(params?.workspacePath);
  return store.read(workspacePath);
}

/** Applies a partial AI settings update and returns the fresh snapshot. */
export async function aiSettingsUpdate(
  workspacePath: string,
  params: AiSettingsUpdateParams,
  store: WikiWizAiSettingsStore,
): Promise<AiSettingsUpdateResult> {
  resolveOptionalWorkspacePath(params?.workspacePath);
  const update = params ?? ({} as AiSettingsUpdateParams);
  assertBooleanOrUndefined(update.autoCaptureEnabled, "autoCaptureEnabled");
  assertBackgroundModelPatch(update.backgroundModel);
  return store.update(workspacePath, update);
}

// ============================================================================
// Sprint 15 Global Background AI & OS-Vault Handlers (`D023`, `WOS-136`)
// ============================================================================

export type AiHandoffDispatcher = (
  input: AiHandoffActionParams & { readonly copyablePrompt: string },
) => Promise<AiHandoffActionResult | null>;

export interface AiSettingsServiceDependencies {
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Optional injected credential vault (defaults to OS-native `createCredentialVault`). */
  readonly credentialVault?: CredentialVault;
  /** Optional host secret storage (e.g. IDE `SecretStorage`) used when `credentialVault` is omitted. */
  readonly secretStorage?: HostSecretStorageAdapter;
  /** Optional injected global settings store. */
  readonly globalStore?: GlobalAiSettingsStore;
  /** Optional direct host LLM adapter (e.g. DSH `ctx.llm` or `vscode.lm`). */
  readonly hostLlm?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
  /** Optional Plane A host background agent adapter. */
  readonly hostAgentAdapter?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
  /** Host capability descriptor (`hostLabel`, `hostBuiltinAvailable`, `hostAgentAvailable`, `supportsCodingAgentHandoff`). */
  readonly host?:
    | BackgroundAiHostEnvironment
    | (() => BackgroundAiHostEnvironment | Promise<BackgroundAiHostEnvironment>);
  /** Optional handoff dispatcher (`app.sendMessage`, VS Code chat, or Plane A host agent). */
  readonly dispatchHandoff?: AiHandoffDispatcher;
  /** Injectable `fetch` for offline tests of `ai.testConnection` and `ai.listHostModels`. */
  readonly fetchImpl?: typeof fetch;
}

function assertSafeHttpUrlOrNull(value: unknown, field: string): void {
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value !== "string") {
    throw validationError(`\`${field}\` must be a string or null.`, { [field]: value });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw validationError(`\`${field}\` must be a valid http(s) URL.`, { [field]: value });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw validationError(`\`${field}\` must use http:// or https://.`, { [field]: value });
  }
}

function assertNullableStringOrUndefined(value: unknown, field: string): void {
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value !== "string") {
    throw validationError(`\`${field}\` must be a string or null.`, { [field]: value });
  }
}

function resolveOptionalAdapter(
  input: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined) | undefined,
): WikiWizLlmAdapter | undefined {
  if (typeof input === "function") {
    try {
      return input();
    } catch {
      return undefined;
    }
  }
  return input;
}

async function resolveHostEnv(
  host: AiSettingsServiceDependencies["host"],
  hostLlm: WikiWizLlmAdapter | undefined,
  hostAgentAdapter: WikiWizLlmAdapter | undefined,
): Promise<BackgroundAiHostEnvironment> {
  let base: BackgroundAiHostEnvironment = {};
  if (typeof host === "function") {
    try {
      base = await host();
    } catch {
      base = {};
    }
  } else if (host !== undefined) {
    base = host;
  }
  return {
    ...base,
    hostBuiltinAvailable:
      base.hostBuiltinAvailable === true || (hostLlm !== undefined && hostLlm.isAvailable()),
    hostAgentAvailable:
      base.hostAgentAvailable === true ||
      (hostAgentAdapter !== undefined && hostAgentAdapter.isAvailable()),
  };
}

function buildHandoffCopyablePrompt(params: AiHandoffActionParams): string {
  const parts: string[] = [];
  const skill = typeof params.skillName === "string" ? params.skillName.trim() : "";
  const promptText = params.prompt.trim();
  if (skill.length > 0) {
    const slash = skill.startsWith("/") ? skill : `/${skill}`;
    const alreadyPrefixed =
      promptText === slash ||
      promptText.startsWith(`${slash} `) ||
      promptText.startsWith(`${slash}\n`) ||
      promptText.startsWith(`${slash}\t`);
    if (!alreadyPrefixed) {
      parts.push(slash);
    }
  }
  parts.push(promptText);
  if (Array.isArray(params.citedNodeIds) && params.citedNodeIds.length > 0) {
    parts.push(`Cited WikiWiz nodes: ${params.citedNodeIds.join(", ")}`);
  }
  if (typeof params.contextMarkdown === "string" && params.contextMarkdown.trim().length > 0) {
    parts.push(params.contextMarkdown.trim());
  }
  return parts.join("\n\n");
}

/** Write-only API key save handler (`ai.saveApiKey`). Never echoes the plaintext key. */
export async function aiSaveApiKey(
  params: AiSaveApiKeyParams,
  vault: CredentialVault,
): Promise<AiSaveApiKeyResult> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw validationError("ai.saveApiKey requires an object payload.");
  }
  return vault.saveApiKey(params);
}

/** Deletes a saved API key from OS vault / session memory (`ai.deleteApiKey`). */
export async function aiDeleteApiKey(
  params: AiDeleteApiKeyParams,
  vault: CredentialVault,
): Promise<AiDeleteApiKeyResult> {
  return vault.deleteApiKey(params ?? {});
}

/** Reads global Background AI settings from `~/.wikiwiz/ai-settings.json` (`ai.getGlobalSettings`). */
export async function aiGetGlobalSettings(
  params: AiGetGlobalSettingsParams,
  store: GlobalAiSettingsStore,
): Promise<AiGetGlobalSettingsResult> {
  resolveOptionalWorkspacePath(params?.workspacePath);
  return store.read();
}

/** Updates global Background AI settings (`ai.updateGlobalSettings`). Refuses plaintext API keys. */
export async function aiUpdateGlobalSettings(
  params: AiUpdateGlobalSettingsParams,
  store: GlobalAiSettingsStore,
): Promise<AiUpdateGlobalSettingsResult> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw validationError("ai.updateGlobalSettings requires an object payload.");
  }
  const raw = params as unknown as Record<string, unknown>;
  for (const forbiddenSecretKey of ["apiKey", "secret", "token", "password"]) {
    if (Object.prototype.hasOwnProperty.call(raw, forbiddenSecretKey)) {
      throw validationError(
        "Use `ai.saveApiKey` to store credentials securely; plaintext secrets are forbidden in `ai-settings.json`.",
      );
    }
  }
  if (params.source !== undefined && !isBackgroundAiSource(params.source)) {
    throw validationError("ai.updateGlobalSettings `source` is invalid.", {
      source: params.source,
    });
  }
  if (
    params.autoReviewFinishedChats !== undefined &&
    typeof params.autoReviewFinishedChats !== "boolean"
  ) {
    throw validationError(
      "ai.updateGlobalSettings `autoReviewFinishedChats` must be a boolean.",
      { autoReviewFinishedChats: params.autoReviewFinishedChats },
    );
  }
  if (
    params.provider !== undefined &&
    params.provider !== null &&
    !isAiApiKeyProvider(params.provider) &&
    !isWikiWizByokProvider(params.provider)
  ) {
    throw validationError("ai.updateGlobalSettings `provider` is invalid.", {
      provider: params.provider,
    });
  }
  assertNullableStringOrUndefined(params.modelId, "modelId");
  assertNullableStringOrUndefined(params.ollamaModel, "ollamaModel");
  assertNullableStringOrUndefined(params.apiKeyModel, "apiKeyModel");
  assertSafeHttpUrlOrNull(params.ollamaBaseUrl, "ollamaBaseUrl");
  assertSafeHttpUrlOrNull(params.apiKeyBaseUrl, "apiKeyBaseUrl");
  return store.update(params);
}

/** Tests the configured or requested Background AI source (`ai.testConnection`). */
export async function aiTestConnection(
  params: AiTestConnectionParams,
  deps: {
    readonly globalStore: GlobalAiSettingsStore;
    readonly credentialVault: CredentialVault;
    readonly hostLlm?: WikiWizLlmAdapter;
    readonly hostAgentAdapter?: WikiWizLlmAdapter;
    readonly host?: BackgroundAiHostEnvironment;
    readonly fetchImpl?: typeof fetch;
    readonly signal?: AbortSignal;
  },
): Promise<AiTestConnectionResult> {
  if (params?.source !== undefined && !isBackgroundAiSource(params.source)) {
    throw validationError("ai.testConnection `source` is invalid.", { source: params.source });
  }
  assertSafeHttpUrlOrNull(params?.baseUrl, "baseUrl");

  const current = await deps.globalStore.read();
  const source = params?.source ?? current.source;
  const host = await resolveHostEnv(deps.host, deps.hostLlm, deps.hostAgentAdapter);

  if (source === "off") {
    return {
      ok: false,
      source: "off",
      planeA: "rules-only",
      planeB: "rules-only",
      modelId: null,
      message: "Background AI is turned off (rules-only mode).",
    };
  }

  if (source === "host-builtin") {
    const caps = resolveBackgroundAiCapabilities({
      settings: { ...current, source: "host-builtin" },
      credential: current.credential,
      host,
    });
    if (deps.hostLlm !== undefined && deps.hostLlm.isAvailable()) {
      const route = await deps.hostLlm.resolveRoute();
      return {
        ok: route !== null,
        source: "host-builtin",
        planeA: caps.planeA,
        planeB: caps.planeB,
        modelId: route ? `${route.provider}/${route.model}` : null,
        message: route
          ? `Using ${host.hostLabel ?? "host"} built-in model (${route.provider}/${route.model}).`
          : `${host.hostLabel ?? "Host"} built-in LLM reported no active route.`,
      };
    }
    if (caps.planeA === "host-agent") {
      return {
        ok: true,
        source: "host-builtin",
        planeA: "host-agent",
        planeB: caps.planeB,
        modelId: null,
        message: `Using ${host.hostAgentLabel ?? "host background agent"} for Plane A tasks.`,
      };
    }
    return {
      ok: false,
      source: "host-builtin",
      planeA: caps.planeA,
      planeB: caps.planeB,
      modelId: null,
      message:
        caps.reason ??
        `${host.hostLabel ?? "This host"} does not expose a direct background model API.`,
    };
  }

  if (source === "ollama") {
    const baseUrl =
      typeof params?.baseUrl === "string" && params.baseUrl.trim().length > 0
        ? params.baseUrl.trim().replace(/\/+$/u, "")
        : current.ollamaBaseUrl ?? BYOK_DEFAULT_BASE_URLS.ollama;
    const model =
      typeof params?.modelId === "string" && params.modelId.trim().length > 0
        ? params.modelId.trim()
        : current.ollamaModel ?? current.modelId ?? "";
    const result = await testByokProviderConnection({
      config: {
        ...normalizeByokLlmConfig({
          enabled: true,
          provider: "ollama",
          baseUrl,
          model: model || "__probe__",
        }),
        model,
      },
      ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
    });
    return {
      ok: result.ok,
      source: "ollama",
      planeA: result.ok ? "direct" : current.capabilities.planeA,
      planeB: result.ok ? "direct" : current.capabilities.planeB,
      latencyMs: result.latencyMs,
      modelId: result.modelId,
      message: result.message,
      ...(result.detectedModels !== undefined ? { detectedModels: result.detectedModels } : {}),
    };
  }

  // `source === "api-key"`
  const requestedProvider =
    params?.provider ??
    current.credential.provider ??
    (current.provider !== null && current.provider !== undefined && current.provider !== "ollama"
      ? current.provider
      : "gemini");
  const byokProvider = mapApiKeyProviderToByokProvider(requestedProvider);
  const apiKeyProvider: AiApiKeyProvider | null = isAiApiKeyProvider(requestedProvider)
    ? requestedProvider
    : null;
  const baseUrl =
    typeof params?.baseUrl === "string" && params.baseUrl.trim().length > 0
      ? params.baseUrl.trim().replace(/\/+$/u, "")
      : current.apiKeyBaseUrl ?? BYOK_DEFAULT_BASE_URLS[byokProvider];
  const model =
    typeof params?.modelId === "string" && params.modelId.trim().length > 0
      ? params.modelId.trim()
      : current.apiKeyModel ?? current.modelId ?? "";

  const result = await testByokProviderConnection({
    config: {
      ...normalizeByokLlmConfig({
        enabled: true,
        provider: byokProvider,
        baseUrl,
        model: model || "__probe__",
      }),
      model,
    },
    resolveApiKey: () => deps.credentialVault.resolveApiKey(apiKeyProvider),
    ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
  });
  return {
    ok: result.ok,
    source: "api-key",
    planeA: result.ok ? "direct" : current.capabilities.planeA,
    planeB: result.ok ? "direct" : current.capabilities.planeB,
    latencyMs: result.latencyMs,
    modelId: result.modelId,
    message: result.message,
  };
}

/**
 * Enumerates models for a Background AI source (`ai.listHostModels`, `D014`/`D023`).
 *
 * Strictly zero network calls unless `detectLocalOllama === true`.
 */
export async function aiListHostModels(
  params: AiListHostModelsParams,
  deps: {
    readonly globalStore: GlobalAiSettingsStore;
    readonly hostLlm?: WikiWizLlmAdapter;
    readonly hostAgentAdapter?: WikiWizLlmAdapter;
    readonly fetchImpl?: typeof fetch;
    readonly signal?: AbortSignal;
  },
): Promise<AiListHostModelsResult> {
  if (params?.source !== undefined && !isBackgroundAiSource(params.source)) {
    throw validationError("ai.listHostModels `source` is invalid.", { source: params.source });
  }
  assertSafeHttpUrlOrNull(params?.ollamaBaseUrl, "ollamaBaseUrl");

  const current = await deps.globalStore.read();
  const source = params?.source ?? current.source;

  if (source === "off") {
    return {
      source: "off",
      models: [],
      recommendedModelId: null,
      networkProbed: false,
      message: "Background AI is turned off (rules-only mode).",
    };
  }

  if (source === "ollama") {
    if (params?.detectLocalOllama !== true) {
      const configuredModel = (current.ollamaModel ?? "").trim();
      const models: WikiWizAiModelOption[] =
        configuredModel.length > 0
          ? [
              {
                provider: "ollama",
                providerName: "Local model (Ollama / LM Studio)",
                model: configuredModel,
                modelName: configuredModel,
              },
            ]
          : [];
      return {
        source: "ollama",
        models,
        recommendedModelId: configuredModel.length > 0 ? configuredModel : null,
        networkProbed: false,
        message: "Click Detect models to scan local Ollama or LM Studio models.",
      };
    }

    const baseUrl =
      typeof params?.ollamaBaseUrl === "string" && params.ollamaBaseUrl.trim().length > 0
        ? params.ollamaBaseUrl.trim()
        : current.ollamaBaseUrl ?? BYOK_DEFAULT_BASE_URLS.ollama;
    const probe = await probeLocalOllamaModels({
      baseUrl,
      ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
    });
    return {
      source: "ollama",
      models: probe.models,
      recommendedModelId: probe.models[0]?.model ?? null,
      networkProbed: true,
      message: probe.message,
    };
  }

  if (source === "api-key") {
    const rawProvider = current.credential.provider ?? current.provider ?? "gemini";
    const apiKeyProvider: AiApiKeyProvider = isAiApiKeyProvider(rawProvider)
      ? rawProvider
      : "gemini";
    const catalog = [...DEFAULT_API_KEY_MODELS[apiKeyProvider]];
    const configuredModel = (current.apiKeyModel ?? "").trim();
    if (
      configuredModel.length > 0 &&
      !catalog.some((entry) => entry.model === configuredModel)
    ) {
      catalog.unshift({
        provider: apiKeyProvider,
        providerName: apiKeyProvider,
        model: configuredModel,
        modelName: configuredModel,
      });
    }
    return {
      source: "api-key",
      models: catalog,
      recommendedModelId: catalog[0]?.model ?? null,
      networkProbed: false,
    };
  }

  // `source === "host-builtin"`
  const hostModels: WikiWizAiModelOption[] = [];
  const seen = new Set<string>();
  const appendModels = (items: readonly WikiWizAiModelOption[]): void => {
    for (const item of items) {
      const key = `${item.provider}:${item.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        hostModels.push(item);
      }
    }
  };
  if (deps.hostLlm !== undefined && typeof deps.hostLlm.listModels === "function") {
    try {
      appendModels(await deps.hostLlm.listModels());
    } catch {
      // Keep scanning hostAgentAdapter.
    }
  }
  if (
    deps.hostAgentAdapter !== undefined &&
    typeof deps.hostAgentAdapter.listModels === "function"
  ) {
    try {
      appendModels(await deps.hostAgentAdapter.listModels());
    } catch {
      // Ignore unavailable host agent adapter.
    }
  }
  return {
    source: "host-builtin",
    models: hostModels,
    recommendedModelId: hostModels[0]?.model ?? null,
    networkProbed: false,
  };
}

export interface ListAvailableStarterModelsDeps {
  readonly globalStore: GlobalAiSettingsStore;
  readonly hostLlm?: WikiWizLlmAdapter;
  readonly hostAgentAdapter?: WikiWizLlmAdapter;
}

/**
 * Collects all zero-network starter model options across host built-in, host agent CLI,
 * configured local Ollama, and configured/default API-key models (`D022` §4, `D023`).
 */
export async function listAvailableStarterModels(
  deps: ListAvailableStarterModelsDeps,
): Promise<readonly WikiWizAiModelOption[]> {
  const current = await deps.globalStore.read();
  const combined: WikiWizAiModelOption[] = [];
  const seen = new Set<string>();
  const pushUnique = (items: readonly WikiWizAiModelOption[]): void => {
    for (const item of items) {
      const key = `${item.provider}:${item.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(item);
      }
    }
  };

  const hostResult = await aiListHostModels(
    { source: "host-builtin" },
    {
      globalStore: deps.globalStore,
      ...(deps.hostLlm !== undefined ? { hostLlm: deps.hostLlm } : {}),
      ...(deps.hostAgentAdapter !== undefined ? { hostAgentAdapter: deps.hostAgentAdapter } : {}),
    },
  );
  pushUnique(hostResult.models);

  if ((current.ollamaModel ?? "").trim().length > 0) {
    const ollamaResult = await aiListHostModels(
      { source: "ollama", detectLocalOllama: false },
      { globalStore: deps.globalStore },
    );
    pushUnique(ollamaResult.models);
  }

  if (
    current.credential.hasApiKey ||
    current.source === "api-key" ||
    (current.apiKeyModel ?? "").trim().length > 0
  ) {
    const apiKeyResult = await aiListHostModels(
      { source: "api-key" },
      { globalStore: deps.globalStore },
    );
    pushUnique(apiKeyResult.models);
  }

  return combined;
}

/** Dispatches or prepares a coding-agent / host-agent handoff (`ai.handoffAction`). */
export async function aiHandoffAction(
  params: AiHandoffActionParams,
  deps: {
    readonly globalStore: GlobalAiSettingsStore;
    readonly dispatchHandoff?: AiHandoffDispatcher;
  },
): Promise<AiHandoffActionResult> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw validationError("ai.handoffAction requires an object payload.");
  }
  if (!isAiHandoffActionKind(params.action)) {
    throw validationError("ai.handoffAction `action` is invalid.", { action: params.action });
  }
  if (typeof params.prompt !== "string" || params.prompt.trim().length === 0) {
    throw validationError("ai.handoffAction requires a non-empty `prompt` string.");
  }
  resolveOptionalWorkspacePath(params.workspacePath);
  if (
    params.target !== undefined &&
    params.target !== "new" &&
    params.target !== "current"
  ) {
    throw validationError("ai.handoffAction `target` must be 'new' or 'current'.", {
      target: params.target,
    });
  }

  const copyablePrompt = buildHandoffCopyablePrompt(params);
  if (deps.dispatchHandoff !== undefined) {
    try {
      const dispatched = await deps.dispatchHandoff({ ...params, copyablePrompt });
      if (dispatched !== null) {
        return dispatched;
      }
    } catch {
      // Fall through cleanly to clipboard handoff.
    }
  }

  const fallbackMessage =
    params.action === "combine-conflict"
      ? "Copy this merge prompt into a chat for this project. The combined draft will appear in Inbox."
      : params.action === "onboard-starter-pack"
        ? "Copy this starter prompt into a chat for this project. Drafts will appear in Inbox."
        : "Copy this prompt into a chat for this project.";

  const current = await deps.globalStore.read();
  return {
    dispatched: false,
    plane:
      current.capabilities.planeA === "host-agent" && params.action !== "ask-in-chat"
        ? "host-agent"
        : "coding-agent-handoff",
    mode: "clipboard-fallback",
    message: fallbackMessage,
    copyablePrompt,
  };
}

export interface AiSettingsServiceHandle {
  readonly credentialVault: CredentialVault;
  readonly globalStore: GlobalAiSettingsStore;
  readonly handlers: Pick<
    WikiWizSprint15HostService,
    | "ai.saveApiKey"
    | "ai.deleteApiKey"
    | "ai.getGlobalSettings"
    | "ai.updateGlobalSettings"
    | "ai.testConnection"
    | "ai.listHostModels"
    | "ai.handoffAction"
  >;
  resolveTwoPlaneAdapters(): Promise<TwoPlaneLlmAdapters>;
  listStarterModels(): Promise<readonly WikiWizAiModelOption[]>;
  getGlobalSettings(): Promise<AiGlobalSettings>;
}

/**
 * Composes all Sprint 15 Background AI & OS-vault handlers for `WOS-138` router wiring,
 * plus the shared two-plane adapter resolver (`planeA` / `planeB`).
 */
export function createAiSettingsServiceHandlers(
  deps: AiSettingsServiceDependencies = {},
): AiSettingsServiceHandle {
  const credentialVault =
    deps.credentialVault ??
    createCredentialVault({
      ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
      ...(deps.env !== undefined ? { env: deps.env } : {}),
      ...(deps.secretStorage !== undefined ? { secretStorage: deps.secretStorage } : {}),
    });

  const getHost = async (): Promise<BackgroundAiHostEnvironment> =>
    resolveHostEnv(
      deps.host,
      resolveOptionalAdapter(deps.hostLlm),
      resolveOptionalAdapter(deps.hostAgentAdapter),
    );

  const globalStore =
    deps.globalStore ??
    createGlobalAiSettingsStore({
      ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
      ...(deps.env !== undefined ? { env: deps.env } : {}),
      credentialVault,
      host: getHost,
    });

  return {
    credentialVault,
    globalStore,
    async resolveTwoPlaneAdapters(): Promise<TwoPlaneLlmAdapters> {
      const [globalSettings, host] = await Promise.all([globalStore.read(), getHost()]);
      const hostLlm = resolveOptionalAdapter(deps.hostLlm);
      const hostAgentAdapter = resolveOptionalAdapter(deps.hostAgentAdapter);
      return createTwoPlaneLlmAdapters({
        globalSettings,
        credentialVault,
        ...(hostLlm !== undefined ? { hostLlm } : {}),
        ...(hostAgentAdapter !== undefined ? { hostAgentAdapter } : {}),
        host,
        ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
      });
    },
    listStarterModels(): Promise<readonly WikiWizAiModelOption[]> {
      const hostLlm = resolveOptionalAdapter(deps.hostLlm);
      const hostAgentAdapter = resolveOptionalAdapter(deps.hostAgentAdapter);
      return listAvailableStarterModels({
        globalStore,
        ...(hostLlm !== undefined ? { hostLlm } : {}),
        ...(hostAgentAdapter !== undefined ? { hostAgentAdapter } : {}),
      });
    },
    getGlobalSettings: () => globalStore.read(),
    handlers: {
      "ai.saveApiKey": (params) => aiSaveApiKey(params, credentialVault),
      "ai.deleteApiKey": (params) => aiDeleteApiKey(params, credentialVault),
      "ai.getGlobalSettings": (params) => aiGetGlobalSettings(params, globalStore),
      "ai.updateGlobalSettings": (params) => aiUpdateGlobalSettings(params, globalStore),
      "ai.testConnection": async (params, context) => {
        const hostLlm = resolveOptionalAdapter(deps.hostLlm);
        const hostAgentAdapter = resolveOptionalAdapter(deps.hostAgentAdapter);
        return aiTestConnection(params, {
          globalStore,
          credentialVault,
          ...(hostLlm !== undefined ? { hostLlm } : {}),
          ...(hostAgentAdapter !== undefined ? { hostAgentAdapter } : {}),
          host: await getHost(),
          ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
          ...(context.signal !== undefined ? { signal: context.signal } : {}),
        });
      },
      "ai.listHostModels": (params, context) => {
        const hostLlm = resolveOptionalAdapter(deps.hostLlm);
        const hostAgentAdapter = resolveOptionalAdapter(deps.hostAgentAdapter);
        return aiListHostModels(params, {
          globalStore,
          ...(hostLlm !== undefined ? { hostLlm } : {}),
          ...(hostAgentAdapter !== undefined ? { hostAgentAdapter } : {}),
          ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
          ...(context.signal !== undefined ? { signal: context.signal } : {}),
        });
      },
      "ai.handoffAction": (params) =>
        aiHandoffAction(params, {
          globalStore,
          ...(deps.dispatchHandoff !== undefined ? { dispatchHandoff: deps.dispatchHandoff } : {}),
        }),
    },
  };
}
