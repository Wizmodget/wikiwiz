/**
 * DSH `ctx.llm` transport adapter (`D013`, `WOS-89`).
 *
 * Bridges DeepSeek Harness's `@deepseek-ai/dsh-llm` `LlmRuntime` (`ctx.llm`) onto `@wikiwiz/runtime`'s
 * host-neutral {@link WikiWizLlmAdapter} interface (`isAvailable`, `resolveRoute`, `complete`,
 * `listModels`). All prompt-driven synthesis helpers (`synthesizeProjectOnboardingStarterPack`,
 * `synthesizeHomeBootstrapDraft`, `synthesizeHarvesterHomeStoryUpdate`,
 * `createLlmHarvesterSynthesizer`, `withEffectiveRoute`, `createOfflineLlmAdapter`) live once in
 * `@wikiwiz/runtime` and are re-exported here.
 */

export * from "@wikiwiz/runtime/llm.js";

import {
  createHostAgentCliAdapter,
  detectAvailableHostAgentCli,
  resolvePreferredModelSelection,
  type CreateHostAgentCliAdapterOptions,
  type DetectHostAgentCliOptions,
} from "@wikiwiz/runtime/llm.js";
import type {
  BuiltLlmPrompt,
  WikiWizAiModelOption,
  WikiWizLlmAdapter,
  WikiWizLlmCompleteOptions,
  WikiWizLlmRoute,
} from "@wikiwiz/runtime/contracts";
import { collectDshLlmStreamText } from "../contracts/dsh-sdk.js";
import type {
  DshAgentModelSelection,
  DshHostLlmService,
  DshLlmGenerateOptions,
  DshLlmRequestMessage,
} from "../contracts/dsh-sdk.js";

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function toUserRequestMessage(text: string): DshLlmRequestMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
  };
}

interface OptionalModelInfo {
  readonly reasoning?: {
    readonly efforts?: readonly { readonly id?: string }[];
  };
}

/**
 * Builds a host-neutral `WikiWizLlmAdapter` over an optional DSH `ctx.llm` service (or lazy Cordis lookup).
 *
 * `preferredRoute` is the calling agent's or profile's current model selection
 * (`agentDefaultModel.currentSelection()`); when `ctx.llm` cannot serve it the adapter falls back
 * across remaining advertised provider/model routes.
 */
export function createWikiWizLlmAdapter(
  llmSource: DshHostLlmService | (() => DshHostLlmService | undefined) | undefined,
  preferredRoute?:
    | Readonly<DshAgentModelSelection>
    | (() => Readonly<DshAgentModelSelection> | undefined)
    | undefined,
): WikiWizLlmAdapter {
  const resolveLlm = (): DshHostLlmService | undefined => {
    if (typeof llmSource === "function") {
      try {
        return llmSource();
      } catch {
        return undefined;
      }
    }
    return llmSource;
  };

  const readDefaultPreferred = (): Readonly<DshAgentModelSelection> | undefined => {
    if (typeof preferredRoute === "function") {
      try {
        return resolvePreferredModelSelection(preferredRoute());
      } catch {
        return undefined;
      }
    }
    return resolvePreferredModelSelection(preferredRoute);
  };

  const isAvailable = (): boolean => {
    const llm = resolveLlm();
    if (llm === undefined) {
      return false;
    }
    try {
      return llm.listProviders().length > 0;
    } catch {
      return false;
    }
  };

  const listModels = async (): Promise<readonly WikiWizAiModelOption[]> => {
    const llm = resolveLlm();
    if (llm === undefined) {
      return [];
    }
    let providers: readonly { readonly id: string; readonly name: string }[];
    try {
      providers = llm.listProviders();
    } catch {
      return [];
    }
    const options: WikiWizAiModelOption[] = [];
    for (const provider of providers) {
      let models: Awaited<ReturnType<DshHostLlmService["listModels"]>>;
      try {
        models = await llm.listModels(provider.id);
      } catch {
        // Dormant or uncredentialed providers advertise no usable routes; skip quietly.
        continue;
      }
      for (const model of models) {
        const modelId = trimmed(model.id);
        if (modelId.length === 0) {
          continue;
        }
        const description = trimmed(model.description);
        options.push({
          provider: provider.id,
          providerName: trimmed(provider.name) || provider.id,
          model: modelId,
          modelName: trimmed(model.name) || modelId,
          ...(description.length > 0 ? { description } : {}),
        });
      }
    }
    return options;
  };

  const resolveCandidateRoutes = async (
    llm: DshHostLlmService,
    preferred?: Readonly<DshAgentModelSelection> | undefined,
  ): Promise<readonly WikiWizLlmRoute[]> => {
    let providers: readonly { readonly id: string }[];
    try {
      providers = llm.listProviders();
    } catch {
      return [];
    }
    if (providers.length === 0) {
      return [];
    }

    const providerIds = new Set(providers.map((p) => p.id));
    const routes: WikiWizLlmRoute[] = [];
    const seen = new Set<string>();

    const pushRoute = (route: WikiWizLlmRoute): void => {
      const key = `${route.provider}\u0000${route.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        routes.push(route);
      }
    };

    const explicit = resolvePreferredModelSelection(preferred);
    const defaultPref = readDefaultPreferred();
    for (const candidate of [explicit, defaultPref]) {
      if (candidate !== undefined && providerIds.has(candidate.provider)) {
        pushRoute({
          provider: candidate.provider,
          model: candidate.model,
          ...(candidate.reasoningEffort !== undefined
            ? { reasoningEffort: candidate.reasoningEffort }
            : {}),
        });
      }
    }

    for (const provider of providers) {
      if (routes.length >= 4) {
        break;
      }
      if (routes.some((r) => r.provider === provider.id)) {
        continue;
      }
      let models: readonly { readonly id: string }[];
      try {
        models = await llm.listModels(provider.id);
      } catch {
        continue;
      }
      const modelId = models[0]?.id;
      if (modelId !== undefined && modelId.length > 0) {
        pushRoute({
          provider: provider.id,
          model: modelId,
        });
      }
    }

    return routes;
  };

  const resolveRoute = async (
    preferred?: Readonly<DshAgentModelSelection> | undefined,
  ): Promise<WikiWizLlmRoute | null> => {
    const llm = resolveLlm();
    if (llm === undefined) {
      return null;
    }
    const candidates = await resolveCandidateRoutes(llm, preferred);
    return candidates[0] ?? null;
  };

  const resolveLeastReasoningEffort = async (
    llm: DshHostLlmService,
    route: WikiWizLlmRoute,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> => {
    if (route.reasoningEffort !== undefined) {
      return route.reasoningEffort;
    }
    const resolver = (
      llm as {
        resolveModelInfo?: (
          provider: string,
          model: string,
          sig?: AbortSignal,
        ) => Promise<OptionalModelInfo>;
      }
    ).resolveModelInfo;
    if (typeof resolver !== "function") {
      return undefined;
    }
    try {
      const info = await resolver.call(llm, route.provider, route.model, signal);
      const least = info?.reasoning?.efforts?.[0]?.id;
      return typeof least === "string" && least.trim().length > 0 ? least.trim() : undefined;
    } catch {
      return undefined;
    }
  };

  const streamOnce = async (
    llm: DshHostLlmService,
    route: WikiWizLlmRoute,
    prompt: BuiltLlmPrompt,
    maxTokens: number,
    reasoningEffort: string | undefined,
    signal: AbortSignal | undefined,
  ) => {
    const generateOptions: DshLlmGenerateOptions = {
      provider: route.provider,
      model: route.model,
      messages: [toUserRequestMessage(prompt.user)],
      system: prompt.system,
      temperature: prompt.temperature,
      maxTokens,
      purpose: prompt.purpose,
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(signal !== undefined ? { signal } : {}),
    };
    return collectDshLlmStreamText(llm.stream(generateOptions));
  };

  const complete = async (
    prompt: BuiltLlmPrompt,
    options: WikiWizLlmCompleteOptions = {},
  ): Promise<string | null> => {
    const llm = resolveLlm();
    if (llm === undefined) {
      return null;
    }
    const candidates = await resolveCandidateRoutes(llm, options.route);
    if (candidates.length === 0) {
      return null;
    }

    for (const route of candidates) {
      if (options.signal?.aborted) {
        return null;
      }
      try {
        const effort = await resolveLeastReasoningEffort(llm, route, options.signal);
        let assembled = await streamOnce(
          llm,
          route,
          prompt,
          prompt.maxTokens,
          effort,
          options.signal,
        );
        if (assembled.finish.kind === "max-tokens" && assembled.text.trim().length === 0) {
          assembled = await streamOnce(
            llm,
            route,
            prompt,
            Math.max(prompt.maxTokens * 4, 2048),
            effort,
            options.signal,
          );
        }
        if (assembled.finish.kind === "aborted") {
          return null;
        }
        if (assembled.finish.kind === "error") {
          continue;
        }
        const text = assembled.text.trim();
        if (text.length > 0) {
          return text;
        }
      } catch {
        continue;
      }
    }

    return null;
  };

  return { isAvailable, resolveRoute, complete, listModels };
}

/** Options for {@link createDshHostAgentCliFallbackAdapter}. */
export interface CreateDshHostAgentCliFallbackOptions extends DetectHostAgentCliOptions {
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly runCommand?: CreateHostAgentCliAdapterOptions["runCommand"];
}

/**
 * Detects an available headless host-agent CLI (`claude -p`, `codex exec`, `cursor-agent -p`,
 * `agy -p`) as a Plane A fallback when `ctx.llm` is unavailable (zero network calls, zero `argv`
 * secrets).
 */
export function createDshHostAgentCliFallbackAdapter(
  options: CreateDshHostAgentCliFallbackOptions = {},
): WikiWizLlmAdapter | undefined {
  const spec = detectAvailableHostAgentCli(options);
  if (spec === null) {
    return undefined;
  }
  return createHostAgentCliAdapter({
    spec,
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.runCommand !== undefined ? { runCommand: options.runCommand } : {}),
  });
}
