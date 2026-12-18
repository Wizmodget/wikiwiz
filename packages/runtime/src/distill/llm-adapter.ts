/**
 * Opt-in BYOK / local-Ollama `WikiWizLlmAdapter` (`D014`, `D015`, `WOS-100`).
 *
 * `D014` is the binding rule here: WikiWiz makes **zero** outbound network calls unless a human
 * explicitly enables a distillation endpoint in `ai.settings`. This adapter is therefore inert by
 * default — `isAvailable()` is `false`, `complete()` returns `null`, and `fetch` is never called —
 * until a config with `enabled: true`, a provider, and a model is supplied.
 *
 * Design constraints:
 * - **Zero dependencies.** Only the platform `fetch` (injectable for tests) and plain JSON.
 * - **Four provider families.** `openai-compatible` (OpenAI, OpenRouter, LM Studio, vLLM),
 *   `anthropic`, `gemini`, and local `ollama`.
 * - **Never throws.** Transport, HTTP, timeout, and parse failures all resolve to `null`, which the
 *   distiller already treats as "retry later without advancing the watermark".
 * - **Secrets stay out of RPC.** {@link describeByokConfig} returns the locked
 *   `WikiWizByokConfigSummary`, which names the environment variable holding a key but never the
 *   key itself.
 */

import type {
  AiApiKeyProvider,
  BuiltLlmPrompt,
  WikiWizAiModelOption,
  WikiWizByokConfigSummary,
  WikiWizByokProvider,
  WikiWizLlmAdapter,
} from "../contracts.js";
import { isWikiWizByokProvider } from "../contracts.js";
import { scrubSecretsFromText } from "../credential-vault.js";

/** Default endpoint per provider family (override with `baseUrl` for a proxy/self-host). */
export const BYOK_DEFAULT_BASE_URLS: Readonly<Record<WikiWizByokProvider, string>> = {
  "openai-compatible": "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  ollama: "http://127.0.0.1:11434",
};

/** Maps `AiApiKeyProvider` (including `"openai"`) onto the 4 BYOK wire families. */
export function mapApiKeyProviderToByokProvider(
  provider: AiApiKeyProvider | WikiWizByokProvider,
): WikiWizByokProvider {
  if (provider === "openai") {
    return "openai-compatible";
  }
  return provider;
}

/** Curated offline model choices per API-key provider (`networkProbed: false`). */
export const DEFAULT_API_KEY_MODELS: Readonly<Record<AiApiKeyProvider, readonly WikiWizAiModelOption[]>> = {
  gemini: [
    {
      provider: "gemini",
      providerName: "Google Gemini",
      model: "gemini-2.5-flash",
      modelName: "Gemini 2.5 Flash",
      description: "Fast balanced model for inline Ask, Simplify, and Sweeper",
    },
    {
      provider: "gemini",
      providerName: "Google Gemini",
      model: "gemini-2.5-pro",
      modelName: "Gemini 2.5 Pro",
      description: "Higher-reasoning synthesis for onboarding and audits",
    },
  ],
  anthropic: [
    {
      provider: "anthropic",
      providerName: "Anthropic",
      model: "claude-haiku-4-5",
      modelName: "Claude Haiku 4.5",
      description: "Low-latency model for inline Ask, Simplify, and distillation",
    },
    {
      provider: "anthropic",
      providerName: "Anthropic",
      model: "claude-sonnet-4-5",
      modelName: "Claude Sonnet 4.5",
      description: "Balanced reasoning model for Sweeper and onboarding",
    },
  ],
  openai: [
    {
      provider: "openai",
      providerName: "OpenAI",
      model: "gpt-4o-mini",
      modelName: "GPT-4o mini",
      description: "Fast model for inline Ask, Simplify, and Sweeper",
    },
    {
      provider: "openai",
      providerName: "OpenAI",
      model: "gpt-4.1",
      modelName: "GPT-4.1",
      description: "High-accuracy synthesis for onboarding and audits",
    },
  ],
  "openai-compatible": [
    {
      provider: "openai-compatible",
      providerName: "OpenAI-Compatible",
      model: "gpt-4o-mini",
      modelName: "gpt-4o-mini",
      description: "Default OpenAI-compatible model id (override with your endpoint's model)",
    },
  ],
};

/** Default abort budget for one completion (local models can be slow, so this is generous). */
export const BYOK_DEFAULT_TIMEOUT_MS = 60_000 as const;

/** Fully-resolved endpoint configuration (never surfaced verbatim over RPC). */
export interface WikiWizByokLlmConfig {
  readonly enabled: boolean;
  readonly provider: WikiWizByokProvider;
  readonly baseUrl: string;
  readonly model: string;
  /** Resolved secret, if any. Ollama and local OpenAI-compatible servers need none. */
  readonly apiKey?: string;
  /** Name of the environment variable a host may read the secret from (never the secret). */
  readonly apiKeyEnvVar?: string;
  readonly timeoutMs: number;
}

/** The locked "disabled" default: no provider, no model, no network. */
export const DISABLED_BYOK_CONFIG: WikiWizByokLlmConfig = {
  enabled: false,
  provider: "ollama",
  baseUrl: BYOK_DEFAULT_BASE_URLS.ollama,
  model: "",
  timeoutMs: BYOK_DEFAULT_TIMEOUT_MS,
};

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Normalizes a persisted/summary BYOK block into a usable config.
 *
 * Every field is validated independently and any unrecognized/incomplete value degrades to
 * {@link DISABLED_BYOK_CONFIG}, so a half-written settings row can never enable outbound traffic.
 */
export function normalizeByokLlmConfig(
  raw: unknown,
  options: { readonly apiKey?: string | null } = {},
): WikiWizByokLlmConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return DISABLED_BYOK_CONFIG;
  }
  const record = raw as Record<string, unknown>;
  if (record["enabled"] !== true) {
    return DISABLED_BYOK_CONFIG;
  }
  const providerValue = trimmedString(record["provider"]);
  const provider: WikiWizByokProvider = isWikiWizByokProvider(providerValue)
    ? providerValue
    : "ollama";
  const model = trimmedString(record["model"]);
  if (model.length === 0) {
    return DISABLED_BYOK_CONFIG;
  }
  const baseUrl =
    trimmedString(record["baseUrl"]).replace(/\/+$/u, "") || BYOK_DEFAULT_BASE_URLS[provider];
  const timeoutCandidate = record["timeoutMs"];
  const timeoutMs =
    typeof timeoutCandidate === "number" && Number.isFinite(timeoutCandidate) && timeoutCandidate > 0
      ? Math.trunc(timeoutCandidate)
      : BYOK_DEFAULT_TIMEOUT_MS;
  const apiKey =
    trimmedString(options.apiKey).length > 0
      ? trimmedString(options.apiKey)
      : trimmedString(record["apiKey"]).length > 0
        ? trimmedString(record["apiKey"])
        : undefined;
  const apiKeyEnvVar = trimmedString(record["apiKeyEnvVar"]);
  return {
    enabled: true,
    provider,
    baseUrl,
    model,
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(apiKeyEnvVar.length > 0 ? { apiKeyEnvVar } : {}),
    timeoutMs,
  };
}

/**
 * Reads an opt-in BYOK block out of an environment record, for headless harnesses that configure
 * distillation with `WIKIWIZ_BYOK_*` variables instead of a settings UI.
 *
 * `WIKIWIZ_BYOK_ENABLED` must be exactly `"1"`/`"true"`: anything else leaves the adapter inert.
 */
export function readByokConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): WikiWizByokLlmConfig {
  const enabledRaw = trimmedString(env["WIKIWIZ_BYOK_ENABLED"]).toLowerCase();
  if (enabledRaw !== "1" && enabledRaw !== "true") {
    return DISABLED_BYOK_CONFIG;
  }
  const apiKeyEnvVar = trimmedString(env["WIKIWIZ_BYOK_API_KEY_ENV"]);
  const apiKey = trimmedString(env["WIKIWIZ_BYOK_API_KEY"]);
  return normalizeByokLlmConfig(
    {
      enabled: true,
      provider: trimmedString(env["WIKIWIZ_BYOK_PROVIDER"]) || "ollama",
      baseUrl: trimmedString(env["WIKIWIZ_BYOK_BASE_URL"]),
      model: trimmedString(env["WIKIWIZ_BYOK_MODEL"]),
      ...(apiKeyEnvVar.length > 0 ? { apiKeyEnvVar } : {}),
    },
    { apiKey: apiKey.length > 0 ? apiKey : null },
  );
}

/** Secret-free summary suitable for `ai.settings.get` (`D014`: never leak a key). */
export function describeByokConfig(config: WikiWizByokLlmConfig): WikiWizByokConfigSummary {
  return {
    enabled: config.enabled,
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    ...(config.apiKeyEnvVar !== undefined ? { apiKeyEnvVar: config.apiKeyEnvVar } : {}),
  };
}

/** The request one provider family needs (URL, headers, JSON body). */
interface ProviderRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  /** Extracts the assistant text from a decoded JSON response. */
  readonly extract: (payload: unknown) => string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstMessageText(payload: unknown, pathSegments: readonly string[]): string | null {
  let cursor: unknown = payload;
  for (const segment of pathSegments) {
    if (segment === "[]") {
      if (!Array.isArray(cursor)) {
        return null;
      }
      cursor = cursor[0];
      continue;
    }
    const record = asRecord(cursor);
    if (record === null) {
      return null;
    }
    cursor = record[segment];
  }
  return typeof cursor === "string" && cursor.trim().length > 0 ? cursor.trim() : null;
}

/** Builds the provider-specific HTTP request for one `BuiltLlmPrompt`. */
export function buildByokProviderRequest(
  config: WikiWizByokLlmConfig,
  prompt: BuiltLlmPrompt,
): ProviderRequest {
  const maxTokens = Math.max(1, Math.trunc(prompt.maxTokens));
  switch (config.provider) {
    case "anthropic": {
      return {
        url: `${config.baseUrl}/messages`,
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          ...(config.apiKey !== undefined ? { "x-api-key": config.apiKey } : {}),
        },
        body: {
          model: config.model,
          max_tokens: maxTokens,
          temperature: prompt.temperature,
          system: prompt.system,
          messages: [{ role: "user", content: prompt.user }],
        },
        extract: (payload) =>
          firstMessageText(payload, ["content", "[]", "text"]) ??
          firstMessageText(payload, ["completion"]),
      };
    }
    case "gemini": {
      const keyQuery = config.apiKey !== undefined ? `?key=${encodeURIComponent(config.apiKey)}` : "";
      return {
        url: `${config.baseUrl}/models/${encodeURIComponent(config.model)}:generateContent${keyQuery}`,
        headers: { "content-type": "application/json" },
        body: {
          systemInstruction: { parts: [{ text: prompt.system }] },
          contents: [{ role: "user", parts: [{ text: prompt.user }] }],
          generationConfig: {
            maxOutputTokens: maxTokens,
            temperature: prompt.temperature,
          },
        },
        extract: (payload) =>
          firstMessageText(payload, ["candidates", "[]", "content", "parts", "[]", "text"]),
      };
    }
    case "ollama": {
      return {
        url: `${config.baseUrl}/api/chat`,
        headers: {
          "content-type": "application/json",
          ...(config.apiKey !== undefined ? { authorization: `Bearer ${config.apiKey}` } : {}),
        },
        body: {
          model: config.model,
          stream: false,
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
          options: { temperature: prompt.temperature, num_predict: maxTokens },
        },
        extract: (payload) => firstMessageText(payload, ["message", "content"]),
      };
    }
    case "openai-compatible":
    default: {
      return {
        url: `${config.baseUrl}/chat/completions`,
        headers: {
          "content-type": "application/json",
          ...(config.apiKey !== undefined ? { authorization: `Bearer ${config.apiKey}` } : {}),
        },
        body: {
          model: config.model,
          max_tokens: maxTokens,
          temperature: prompt.temperature,
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
        },
        extract: (payload) => firstMessageText(payload, ["choices", "[]", "message", "content"]),
      };
    }
  }
}

/** Injectable transports so offline tests never open a socket. */
export interface CreateByokLlmAdapterOptions {
  readonly config: WikiWizByokLlmConfig;
  /** Platform `fetch` by default; inject a stub in tests. */
  readonly fetchImpl?: typeof fetch;
  /** Optional lazy secret resolver (OS vault / env) consulted on every completion. */
  readonly resolveApiKey?: () => string | null | undefined | Promise<string | null | undefined>;
  /** Optional synchronous hint indicating whether a credential is currently configured. */
  readonly hasCredential?: () => boolean;
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * Creates the opt-in BYOK adapter.
 *
 * `D014` invariant: with `config.enabled === false` **no** code path reaches `fetch`. Every
 * completion is wrapped in a timeout and any failure resolves to `null` so the distiller retries
 * later instead of losing a checkpoint.
 */
export function createByokLlmAdapter(options: CreateByokLlmAdapterOptions): WikiWizLlmAdapter {
  const { config } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const enabled = config.enabled && config.model.length > 0;

  const currentConfigAsync = async (): Promise<WikiWizByokLlmConfig> => {
    if (options.resolveApiKey === undefined || config.apiKey !== undefined) {
      return config;
    }
    let resolved: string | null | undefined;
    try {
      resolved = await options.resolveApiKey();
    } catch {
      resolved = undefined;
    }
    return normalizeByokLlmConfig(
      { ...config, enabled: true },
      { apiKey: resolved ?? null },
    );
  };

  const usable = (candidate: WikiWizByokLlmConfig): boolean =>
    candidate.enabled &&
    candidate.model.length > 0 &&
    // Local providers authenticate with nothing; hosted providers need a bearer/API key.
    (candidate.provider === "ollama" || candidate.apiKey !== undefined);

  return {
    isAvailable(): boolean {
      if (!enabled) {
        return false;
      }
      if (config.provider === "ollama" || config.apiKey !== undefined) {
        return true;
      }
      if (options.hasCredential !== undefined) {
        try {
          return options.hasCredential();
        } catch {
          return false;
        }
      }
      if (options.resolveApiKey !== undefined) {
        try {
          const maybe = options.resolveApiKey();
          if (isPromiseLike(maybe)) {
            void maybe.catch(() => undefined);
            return true;
          }
          return typeof maybe === "string" && maybe.trim().length > 0;
        } catch {
          return false;
        }
      }
      return false;
    },

    async resolveRoute(): Promise<{ provider: string; model: string } | null> {
      const candidate = await currentConfigAsync();
      if (!usable(candidate)) {
        return null;
      }
      return { provider: candidate.provider, model: candidate.model };
    },

    async complete(prompt: BuiltLlmPrompt, completeOptions = {}): Promise<string | null> {
      const candidate = await currentConfigAsync();
      // `D014`: disabled means zero outbound network calls, not "call and discard the result".
      if (!usable(candidate) || typeof fetchImpl !== "function") {
        return null;
      }
      const request = buildByokProviderRequest(candidate, prompt);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), candidate.timeoutMs);
      const onExternalAbort = (): void => controller.abort();
      completeOptions.signal?.addEventListener("abort", onExternalAbort, { once: true });
      try {
        const response = await fetchImpl(request.url, {
          method: "POST",
          headers: request.headers,
          body: JSON.stringify(request.body),
          signal: controller.signal,
        });
        if (!response.ok) {
          return null;
        }
        const payload: unknown = await response.json();
        const text = request.extract(payload);
        return text !== null && text.length > 0 ? text : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
        completeOptions.signal?.removeEventListener("abort", onExternalAbort);
      }
    },

    async listModels(): Promise<readonly WikiWizAiModelOption[]> {
      const candidate = await currentConfigAsync();
      if (!usable(candidate)) {
        return [];
      }
      return [
        {
          provider: candidate.provider,
          providerName: candidate.provider,
          model: candidate.model,
          modelName: candidate.model,
        },
      ];
    },
  };
}

export interface ProbeLocalOllamaOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ProbeLocalOllamaResult {
  readonly ok: boolean;
  readonly models: readonly WikiWizAiModelOption[];
  readonly modelNames: readonly string[];
  readonly latencyMs: number;
  readonly message: string;
}

/**
 * Probes local Ollama (`GET /api/tags`, with OpenAI-compatible `/v1/models` fallback for LM Studio).
 *
 * `D014` / `D023`: MUST only be invoked on explicit user action ("Detect models" or "Test connection").
 */
export async function probeLocalOllamaModels(
  options: ProbeLocalOllamaOptions = {},
): Promise<ProbeLocalOllamaResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const baseUrl =
    trimmedString(options.baseUrl).replace(/\/+$/u, "") || BYOK_DEFAULT_BASE_URLS.ollama;
  const startedAt = Date.now();
  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      models: [],
      modelNames: [],
      latencyMs: 0,
      message: "HTTP fetch is unavailable in this runtime.",
    };
  }

  const timeoutMs = options.timeoutMs ?? 4_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  const parseNames = (payload: unknown): string[] => {
    const rec = asRecord(payload);
    if (rec === null) {
      return [];
    }
    const rawModels = Array.isArray(rec["models"])
      ? rec["models"]
      : Array.isArray(rec["data"])
        ? rec["data"]
        : [];
    const names = new Set<string>();
    for (const item of rawModels) {
      const entry = asRecord(item);
      if (entry === null) {
        continue;
      }
      const name =
        trimmedString(entry["name"]) ||
        trimmedString(entry["model"]) ||
        trimmedString(entry["id"]);
      if (name.length > 0) {
        names.add(name);
      }
    }
    return [...names];
  };

  try {
    let response = await fetchImpl(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: controller.signal,
    });
    if (response.status === 404) {
      const rootBaseUrl = baseUrl.replace(/\/v1\/?$/iu, "").replace(/\/+$/u, "");
      response = await fetchImpl(`${rootBaseUrl}/v1/models`, {
        method: "GET",
        signal: controller.signal,
      });
    }
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (!response.ok) {
      return {
        ok: false,
        models: [],
        modelNames: [],
        latencyMs,
        message: `Local server at ${baseUrl} responded with HTTP ${response.status}.`,
      };
    }
    const payload: unknown = await response.json();
    const modelNames = parseNames(payload);
    const models: WikiWizAiModelOption[] = modelNames.map((name) => ({
      provider: "ollama",
      providerName: "Local model (Ollama / LM Studio)",
      model: name,
      modelName: name,
    }));
    return {
      ok: true,
      models,
      modelNames,
      latencyMs,
      message:
        models.length > 0
          ? `Detected ${models.length} local model${models.length === 1 ? "" : "s"} at ${baseUrl}.`
          : `Connected to ${baseUrl}, but no local models are installed yet.`,
    };
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      models: [],
      modelNames: [],
      latencyMs,
      message: `Could not reach local model server at ${baseUrl}: ${detail}`,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}

export interface TestByokConnectionOptions {
  readonly config: WikiWizByokLlmConfig;
  readonly resolveApiKey?: () => string | null | undefined | Promise<string | null | undefined>;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
}

export interface TestByokConnectionResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly modelId: string | null;
  readonly message: string;
  readonly detectedModels?: readonly string[];
}

/**
 * Tests an explicitly configured Ollama or API-key endpoint (`ai.testConnection`, `D023`).
 * Never leaks secrets in messages.
 */
export async function testByokProviderConnection(
  options: TestByokConnectionOptions,
): Promise<TestByokConnectionResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const startedAt = Date.now();
  const baseConfig = options.config;

  if (baseConfig.provider === "ollama") {
    const probe = await probeLocalOllamaModels({
      baseUrl: baseConfig.baseUrl,
      ...(fetchImpl !== undefined ? { fetchImpl } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    if (!probe.ok) {
      return {
        ok: false,
        latencyMs: probe.latencyMs,
        modelId: baseConfig.model || null,
        message: probe.message,
        detectedModels: probe.modelNames,
      };
    }
    if (baseConfig.model.length === 0) {
      return {
        ok: probe.modelNames.length > 0,
        latencyMs: probe.latencyMs,
        modelId: probe.modelNames[0] ?? null,
        message: probe.message,
        detectedModels: probe.modelNames,
      };
    }
    const adapter = createByokLlmAdapter({
      config: { ...baseConfig, enabled: true },
      ...(fetchImpl !== undefined ? { fetchImpl } : {}),
    });
    const reply = await adapter.complete(
      {
        system: "Reply with OK.",
        user: "Ping",
        maxTokens: 8,
        temperature: 0,
        purpose: "connection-test",
      },
      ...(options.signal !== undefined ? [{ signal: options.signal }] : []),
    );
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (reply === null) {
      return {
        ok: false,
        latencyMs,
        modelId: baseConfig.model,
        message: `Local server responded, but model "${baseConfig.model}" did not return a completion.`,
        detectedModels: probe.modelNames,
      };
    }
    return {
      ok: true,
      latencyMs,
      modelId: baseConfig.model,
      message: `Connected to ${baseConfig.model} at ${baseConfig.baseUrl}.`,
      detectedModels: probe.modelNames,
    };
  }

  let resolvedKey = baseConfig.apiKey;
  if (resolvedKey === undefined && options.resolveApiKey !== undefined) {
    try {
      resolvedKey = (await options.resolveApiKey()) ?? undefined;
    } catch {
      resolvedKey = undefined;
    }
  }
  if (typeof resolvedKey !== "string" || resolvedKey.trim().length === 0) {
    return {
      ok: false,
      latencyMs: 0,
      modelId: baseConfig.model || null,
      message: `No API key is saved for ${baseConfig.provider}. Save a key or reference an environment variable first.`,
    };
  }
  if (baseConfig.model.length === 0) {
    return {
      ok: false,
      latencyMs: 0,
      modelId: null,
      message: "Choose a model id before testing the connection.",
    };
  }
  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      latencyMs: 0,
      modelId: baseConfig.model,
      message: "HTTP fetch is unavailable in this runtime.",
    };
  }

  const effectiveConfig: WikiWizByokLlmConfig = {
    ...baseConfig,
    enabled: true,
    apiKey: resolvedKey.trim(),
  };
  const request = buildByokProviderRequest(effectiveConfig, {
    system: "Reply with OK.",
    user: "Ping",
    maxTokens: 8,
    temperature: 0,
    purpose: "connection-test",
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(effectiveConfig.timeoutMs, 15_000));
  const onExternalAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    const response = await fetchImpl(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (!response.ok) {
      return {
        ok: false,
        latencyMs,
        modelId: effectiveConfig.model,
        message: scrubSecretsFromText(
          `${effectiveConfig.provider} returned HTTP ${response.status}. Check your API key, model, and base URL.`,
          [effectiveConfig.apiKey],
        ),
      };
    }
    const payload: unknown = await response.json();
    const extracted = request.extract(payload);
    if (extracted === null) {
      return {
        ok: false,
        latencyMs,
        modelId: effectiveConfig.model,
        message: `${effectiveConfig.provider} responded without usable completion text for ${effectiveConfig.model}.`,
      };
    }
    return {
      ok: true,
      latencyMs,
      modelId: effectiveConfig.model,
      message: `Connected to ${effectiveConfig.model} (${effectiveConfig.provider}).`,
    };
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      latencyMs,
      modelId: effectiveConfig.model,
      message: scrubSecretsFromText(
        `Connection test failed for ${effectiveConfig.provider}: ${detail}`,
        [effectiveConfig.apiKey],
      ),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
