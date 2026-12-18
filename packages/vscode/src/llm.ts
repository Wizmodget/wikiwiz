/**
 * Code-OSS `vscode.lm` Language Model Adapter (`D013`, `WOS-91`).
 *
 * The WikiWiz runtime never owns a model transport (`WOS-87`): a harness supplies one
 * {@link WikiWizLlmAdapter}. This module supplies the Code-OSS one by wrapping
 * `vscode.lm.selectChatModels` + `LanguageModelChat.sendRequest`, so `search.askCited`,
 * `prose.simplify`, `onboarding.run`, `home.bootstrap`, and `metabolism.runNow` synthesize with
 * whatever chat model the editor exposes — GitHub Copilot Chat in VS Code, Cursor's models,
 * Windsurf, AWS Kiro, Google Antigravity, or none at all.
 *
 * Two honesty rules shape every method:
 *
 * 1. **Never fabricate an answer.** `complete()` returns `null` — never a made-up string — when no
 *    model is selectable, the stream is empty, the host throws, or the caller aborts. Every runtime
 *    synthesis helper already degrades to deterministic `passages-only` / rule-based output on
 *    `null`, so a machine without Copilot behaves like `createNoopLlmAdapter()` by construction.
 * 2. **`isAvailable()` is a synchronous cache, never a lie about the future.** The runtime asks
 *    `isAvailable()` inside `metabolism.runNow` without awaiting, so the adapter records what the
 *    last probe actually saw (`refresh()` on activation and on `lm.onDidChangeChatModels`). A cold
 *    adapter reports `false` until a probe completes rather than claiming a model it has not seen.
 *
 * The `vscode` namespace is a value import here on purpose: this module is Node/extension-host
 * code only. It is never reachable from the Webview browser bundle, which imports
 * `@wikiwiz/ui` exclusively.
 */

import * as vscode from "vscode";

import type {
  BuiltLlmPrompt,
  WikiWizAiModelOption,
  WikiWizAiModelSelection,
  WikiWizLlmAdapter,
  WikiWizLlmCompleteOptions,
  WikiWizLlmRoute,
} from "@wikiwiz/runtime";

/** Default `justification` shown in the editor's Language Model usage consent prompt. */
export const VSCODE_LM_DEFAULT_JUSTIFICATION =
  "WikiWiz summarizes your own workspace knowledge graph and drafts review proposals inside the editor.";

/** Default bounded timeout for `vscode.lm.selectChatModels()` so forks never hang (`D023`). */
export const DEFAULT_VSCODE_LM_SELECT_TIMEOUT_MS = 3_000 as const;

/** Injectable `vscode.lm.selectChatModels` seam (offline tests supply a deterministic table). */
export type VscodeSelectChatModels = (
  selector?: vscode.LanguageModelChatSelector,
) => PromiseLike<vscode.LanguageModelChat[]>;

/** Structural shape of `vscode.LanguageModelChatMessage` used by this adapter. */
export interface LanguageModelChatMessageLike {
  readonly role: number;
  readonly content: readonly unknown[];
}

/** Injectable `vscode.LanguageModelChatMessage` constructors (offline tests supply theirs). */
export interface LanguageModelChatMessageFactory {
  readonly user: (content: string) => LanguageModelChatMessageLike;
  /** `LanguageModelChatMessage.System` where the host exposes it (`^1.90.0` proposed API). */
  readonly system?: (content: string) => LanguageModelChatMessageLike;
}

export interface CreateVscodeLmAdapterOptions {
  /** Overrides `vscode.lm.selectChatModels` (tests pin a deterministic model table). */
  readonly selectChatModels?: VscodeSelectChatModels;
  /** Overrides `vscode.LanguageModelChatMessage` static constructors (tests pin message shapes). */
  readonly chatMessage?: LanguageModelChatMessageFactory;
  /** `justification` forwarded on every `sendRequest` (shown in the editor consent prompt). */
  readonly justification?: string;
  /** Bounded timeout in ms for `selectChatModels` (defaults to `3000`). */
  readonly selectTimeoutMs?: number;
}

/**
 * Extended {@link WikiWizLlmAdapter} with the two host-only affordances this package needs:
 * an explicit `refresh()` probe and the last probe's diagnostic reason.
 */
export interface VscodeLmAdapter extends WikiWizLlmAdapter {
  /**
   * Re-reads `vscode.lm.selectChatModels()` and updates the synchronous `isAvailable()` cache.
   * Resolves to the number of selectable chat models; never rejects.
   */
  refresh(): Promise<number>;
  /** Human-readable reason the last `complete()` degraded to `null` (`null` when it succeeded). */
  lastFailureReason(): string | null;
}

function resolveSelectChatModels(options: CreateVscodeLmAdapterOptions): VscodeSelectChatModels {
  if (options.selectChatModels !== undefined) {
    return options.selectChatModels;
  }
  return (selector?: vscode.LanguageModelChatSelector) => {
    const lmApi = (vscode as unknown as {
      readonly lm?: { readonly selectChatModels?: VscodeSelectChatModels };
    }).lm;
    if (typeof lmApi?.selectChatModels !== "function") {
      return Promise.resolve([]);
    }
    return lmApi.selectChatModels(selector);
  };
}

/**
 * Resolves the `LanguageModelChatMessage` constructors from the live `vscode` namespace.
 *
 * Reads the statics off the namespace object on every call rather than at module load so a host
 * that exposes a reduced `LanguageModelChatMessage` (or a test double) is still usable, and so the
 * optional `System` constructor is probed — never assumed — for each completion.
 */
function resolveChatMessageFactory(
  override: LanguageModelChatMessageFactory | undefined,
): LanguageModelChatMessageFactory {
  if (override !== undefined) {
    return override;
  }
  const Message = vscode.LanguageModelChatMessage as unknown as {
    User(content: string): LanguageModelChatMessageLike;
    System?: (content: string) => LanguageModelChatMessageLike;
  };
  const factory: LanguageModelChatMessageFactory = {
    user: (content: string) => Message.User(content),
  };
  if (typeof Message.System === "function") {
    return {
      ...factory,
      system: (content: string) => {
        // The ambient declaration may omit `System`; the runtime probe above is authoritative.
        const withSystem = Message as unknown as {
          System: (value: string) => LanguageModelChatMessageLike;
        };
        return withSystem.System(content);
      },
    };
  }
  return factory;
}

/**
 * Builds the chat message list for one {@link BuiltLlmPrompt}.
 *
 * Prefers a real system-role message and falls back to a single user turn with a labelled system
 * preamble, because Gemini/Copilot-backed Code-OSS builds have shipped without `System` support.
 */
export function buildChatMessages(
  prompt: BuiltLlmPrompt,
  chatMessage: LanguageModelChatMessageFactory,
): vscode.LanguageModelChatMessage[] {
  const system = typeof prompt.system === "string" ? prompt.system.trim() : "";
  const user = typeof prompt.user === "string" ? prompt.user : "";
  const asChatMessage = (message: LanguageModelChatMessageLike): vscode.LanguageModelChatMessage =>
    message as unknown as vscode.LanguageModelChatMessage;
  if (system.length === 0) {
    return [asChatMessage(chatMessage.user(user))];
  }
  if (chatMessage.system !== undefined) {
    return [asChatMessage(chatMessage.system(system)), asChatMessage(chatMessage.user(user))];
  }
  return [asChatMessage(chatMessage.user(`System instructions:\n${system}\n\n---\n\n${user}`))];
}

/**
 * Reads one streamed chat part as text, tolerating every documented part shape
 * (`LanguageModelTextPart`, a bare `{ value }` object, or a plain string).
 */
export function readStreamedTextPart(part: unknown): string {
  if (typeof part === "string") {
    return part;
  }
  if (typeof part !== "object" || part === null) {
    return "";
  }
  const value = (part as { value?: unknown }).value;
  return typeof value === "string" ? value : "";
}

/** Brands whose published casing is not mere capitalization (`github` is never `Github`). */
const VENDOR_BRAND_CASING = new Map<string, string>([
  ["github", "GitHub"],
  ["gitlab", "GitLab"],
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
  ["aws", "AWS"],
  ["gcp", "GCP"],
  ["ibm", "IBM"],
  ["ai", "AI"],
]);

/** Humanizes a vendor id (`copilot` -> `Copilot`, `github-copilot` -> `GitHub Copilot`). */
export function humanizeVendor(vendor: string): string {
  const words = vendor
    .trim()
    .split(/[-_\s]+/u)
    .filter((word) => word.length > 0);
  if (words.length === 0) {
    return "Editor";
  }
  return words
    .map((word) => {
      const brand = VENDOR_BRAND_CASING.get(word.toLowerCase());
      if (brand !== undefined) {
        return brand;
      }
      if (word.length <= 3) {
        return word.toUpperCase();
      }
      return `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`;
    })
    .join(" ");
}

/**
 * Maps one `vscode.LanguageModelChat` onto the runtime's route identity.
 *
 * `vendor` is the provider half and `family` the model half: a family (`gpt-4o`) stays stable across
 * point versions while `id`/`version` churn on every Copilot release, so a persisted
 * `ai.settings.backgroundModel` selection keeps resolving after an editor upgrade.
 */
export function toRoute(model: vscode.LanguageModelChat): WikiWizLlmRoute {
  return { provider: model.vendor, model: model.family };
}

function toModelOption(model: vscode.LanguageModelChat): WikiWizAiModelOption {
  return {
    provider: model.vendor,
    providerName: humanizeVendor(model.vendor),
    model: model.family,
    modelName: model.name,
    ...(model.version.length > 0 ? { description: `v${model.version}` } : {}),
  };
}

/**
 * Reads `AbortSignal.aborted` through a call boundary.
 *
 * TypeScript narrows a `readonly` DOM property across `await` (it assumes the flag cannot change), so
 * a direct second comparison inside `complete()` is flagged as "no overlap". The signal genuinely can
 * flip during the awaits in this function, so the read must stay opaque to control-flow analysis.
 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Creates the `vscode.lm`-backed {@link VscodeLmAdapter} (`D013`, `WOS-91`).
 *
 * @example
 * const llm = createVscodeLmAdapter();
 * await llm.refresh();
 * const handle = createWikiWizHostService({ defaultWorkspacePath: root, llm });
 */
export function createVscodeLmAdapter(
  options: CreateVscodeLmAdapterOptions = {},
): VscodeLmAdapter {
  const selectChatModels = resolveSelectChatModels(options);
  const justification = options.justification ?? VSCODE_LM_DEFAULT_JUSTIFICATION;
  const selectTimeoutMs = Math.max(10, options.selectTimeoutMs ?? DEFAULT_VSCODE_LM_SELECT_TIMEOUT_MS);

  let cachedModelCount = 0;
  let lastFailure: string | null = null;
  let lastModels: readonly WikiWizAiModelOption[] = [];

  const select = async (
    selector?: vscode.LanguageModelChatSelector,
  ): Promise<vscode.LanguageModelChat[]> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), selectTimeoutMs);
      if (typeof timer === "object" && timer !== null && "unref" in timer) {
        (timer as { unref(): void }).unref();
      }
    });
    try {
      const models = await Promise.race([Promise.resolve(selectChatModels(selector)), timeoutPromise]);
      if (models === null) {
        lastFailure = `vscode.lm.selectChatModels timed out after ${selectTimeoutMs}ms`;
        if (selector === undefined) {
          cachedModelCount = 0;
          lastModels = [];
        }
        return [];
      }
      return Array.isArray(models)
        ? models.filter((model) => model !== null && typeof model === "object")
        : [];
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  };

  const adapter: VscodeLmAdapter = {
    isAvailable(): boolean {
      return cachedModelCount > 0;
    },
    async resolveRoute(
      preferred?: Readonly<WikiWizAiModelSelection> | undefined,
    ): Promise<WikiWizLlmRoute | null> {
      const model = await selectForRoute(preferred);
      return model === null ? null : toRoute(model);
    },
    async complete(
      prompt: BuiltLlmPrompt,
      completeOptions: WikiWizLlmCompleteOptions = {},
    ): Promise<string | null> {
      lastFailure = null;
      if (typeof prompt?.user !== "string" || prompt.user.trim().length === 0) {
        lastFailure = "empty prompt";
        return null;
      }
      if (isAborted(completeOptions.signal)) {
        lastFailure = "aborted before delivery";
        return null;
      }
      const model = await selectForRoute(completeOptions.route);
      if (model === null) {
        lastFailure = "no selectable chat model";
        return null;
      }

      const source = new vscode.CancellationTokenSource();
      const onAbort = (): void => {
        try {
          source.cancel();
        } catch {
          // A host that already disposed the source must not surface as a completion failure.
        }
      };
      completeOptions.signal?.addEventListener("abort", onAbort);
      if (isAborted(completeOptions.signal)) {
        // The caller aborted between the pre-flight check and listener attachment.
        onAbort();
      }
      try {
        const response = await model.sendRequest(
          buildChatMessages(prompt, resolveChatMessageFactory(options.chatMessage)),
          { justification },
          source.token,
        );
        let text = "";
        for await (const part of response.stream) {
          if (source.token.isCancellationRequested) {
            break;
          }
          text += readStreamedTextPart(part);
        }
        if (source.token.isCancellationRequested) {
          lastFailure = "aborted";
          return null;
        }
        const trimmed = text.trim();
        if (trimmed.length === 0) {
          lastFailure = "empty completion";
          return null;
        }
        return trimmed;
      } catch (error) {
        if (isAborted(completeOptions.signal) || source.token.isCancellationRequested) {
          lastFailure = "aborted";
          return null;
        }
        lastFailure = error instanceof Error ? error.message : String(error);
        return null;
      } finally {
        completeOptions.signal?.removeEventListener("abort", onAbort);
        try {
          source.dispose();
        } catch {
          // Disposal must never mask the completion outcome.
        }
      }
    },
    async listModels(): Promise<readonly WikiWizAiModelOption[]> {
      try {
        const models = await select();
        lastModels = models.map(toModelOption);
        cachedModelCount = models.length;
        return lastModels;
      } catch (error) {
        cachedModelCount = 0;
        lastModels = [];
        lastFailure = error instanceof Error ? error.message : String(error);
        return [];
      }
    },
    async refresh(): Promise<number> {
      try {
        const models = await select();
        cachedModelCount = models.length;
        lastModels = models.map(toModelOption);
        return cachedModelCount;
      } catch (error) {
        cachedModelCount = 0;
        lastModels = [];
        lastFailure = error instanceof Error ? error.message : String(error);
        return 0;
      }
    },
    lastFailureReason(): string | null {
      return lastFailure;
    },
  };

  /**
   * Selects the concrete chat model for one call: the requested `(provider, model)` family first,
   * then the same vendor with any family, then the host's default model. Resolves `null` when the
   * host exposes no chat model at all.
   */
  async function selectForRoute(
    preferred: Readonly<WikiWizAiModelSelection> | undefined,
  ): Promise<vscode.LanguageModelChat | null> {
    try {
      if (preferred !== undefined) {
        const provider = preferred.provider.trim();
        const family = preferred.model.trim();
        if (provider.length > 0 && family.length > 0) {
          const exact = await select({ vendor: provider, family });
          if (exact.length > 0) {
            return exact[0] ?? null;
          }
        }
        if (provider.length > 0) {
          const vendorOnly = await select({ vendor: provider });
          if (vendorOnly.length > 0) {
            return vendorOnly[0] ?? null;
          }
        }
      }
      const any = await select();
      if (any.length > 0) {
        cachedModelCount = Math.max(cachedModelCount, any.length);
        return any[0] ?? null;
      }
      cachedModelCount = 0;
      return null;
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
      cachedModelCount = 0;
      return null;
    }
  }

  return adapter;
}
