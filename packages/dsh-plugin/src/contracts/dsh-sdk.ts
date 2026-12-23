/**
 * Audited DeepSeek Harness (`0.2.2-rc.1`, build `c59d10af`) Host & Browser SDK Contracts.
 *
 * Locked upstream by `WOS-4` (`[Frontier]`) per `wiki/architecture/arch-dsh-plugin-contracts.md`
 * and verified directly against DSH `0.2.2-rc.1` runtime packages:
 * - `@deepseek-ai/dsh-tools`
 * - `@deepseek-ai/dsh-skill`
 * - `@deepseek-ai/dsh-client-connection`
 * - `@deepseek-ai/dsh-client-locale`
 * - `@deepseek-ai/dsh-client-modules`
 * - `@deepseek-ai/dsh-client-ui-layout`
 * - `@deepseek-ai/dsh-client-ui-sidebar`
 * - `@deepseek-ai/dsh-working-directory` (`WOS-20B`: live `WorkingDirectoryService` resolution)
 */

export const AUDITED_DSH_RUNTIME_VERSION = "0.2.2-rc.1" as const;
export const AUDITED_DSH_BUILD_COMMIT = "c59d10af" as const;
export const DSH_MANIFEST_VERSION = 1 as const;
export const DSH_ENGINES_RANGE = ">=0.2.2-rc.1 <1.0.0" as const;

export const WIKIWIZ_PACKAGE_ID = "wikiwiz-dsh-plugin" as const;
export const WIKIWIZ_PLUGIN_ID = "wikiwiz" as const;
export const WIKIWIZ_PANEL_ID = "wikiwiz" as const;
export const WIKIWIZ_SIDEBAR_ORDER = 20 as const;
export const WIKIWIZ_LOCALE_NS = "wikiwiz" as const;
export const WIKIWIZ_SKILL_NAME = "wikiwiz" as const;
export const WIKIWIZ_SKILL_PROVIDER_NAME = "wikiwiz-bundled" as const;

/**
 * Standard precedence rank for packaged skill providers (`@deepseek-ai/dsh-skill`).
 */
export const BUNDLED_SKILL_RANK = 600 as const;

/**
 * Baseline `PLATFORM_MODULES` externalized in `dist/client.js`
 * (`landmine-dsh-client-lazy-cjs-and-ui-primitives-ban`).
 */
export const PLATFORM_MODULES = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/cordis",
  "zod",
] as const;

export type PlatformModuleSpecifier = (typeof PLATFORM_MODULES)[number];

/**
 * `@deepseek-ai/dsh-compaction-tool-result-pruner` thresholds in DSH `standard` & `ptc` presets
 * (`landmine-dsh-web-presets-and-tool-result-pruner`).
 */
export const DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS = 8192 as const;
export const DSH_STANDARD_TOOL_PRUNER_HEAD_CHARS = 4096 as const;
export const DSH_STANDARD_TOOL_PRUNER_TAIL_CHARS = 1024 as const;
// Re-exported from the host-neutral contracts (`WOS-89`): these two ceilings are identical for
// DSH, MCP, Code-OSS and the CLI, so `@wikiwiz/runtime/contracts` owns the single declaration.
export { WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS, WIKIWIZ_SKILL_MAX_CHARS } from "./rpc.js";

/**
 * Host `ctx.connection.fetch.register` path (must start with `"/api/"` per `assertFetchRoute`).
 */
export const WIKIWIZ_RPC_ROUTE_PATH = "/api/wikiwiz/rpc" as const;

/**
 * Client fetch path (must be document-relative without a leading slash so `--public-url`
 * subpath reverse proxies and Electron Desktop `file://` IPC both resolve cleanly per
 * `landmine-dsh-electron-ipc-vs-webserver-routes`).
 */
export const WIKIWIZ_RPC_CLIENT_PATH = "api/wikiwiz/rpc" as const;

/**
 * Canonical Cut 2 baseline model-facing tool names registered on Host `ctx.tools`.
 */
export const WIKIWIZ_HOST_TOOL_NAMES = [
  "context_compile",
  "node_read",
  "graph_impact",
  "proposals_submit",
] as const;

export type WikiWizHostToolName = (typeof WIKIWIZ_HOST_TOOL_NAMES)[number];

/**
 * Sprint 4 (`D007`, `WOS-44` / `WOS-46`) pull-first discovery, active verification, and live
 * session-capture tools registered alongside `WIKIWIZ_HOST_TOOL_NAMES`.
 */
export const WIKIWIZ_SPRINT4_TOOL_NAMES = [
  "wikiwiz_search",
  "wikiwiz_check",
  "wikiwiz_capture",
] as const;

export type WikiWizSprint4ToolName = (typeof WIKIWIZ_SPRINT4_TOOL_NAMES)[number];

export const WIKIWIZ_ALL_HOST_TOOL_NAMES = [
  ...WIKIWIZ_HOST_TOOL_NAMES,
  ...WIKIWIZ_SPRINT4_TOOL_NAMES,
] as const;

export type WikiWizAnyHostToolName = (typeof WIKIWIZ_ALL_HOST_TOOL_NAMES)[number];

/**
 * Sprint 19 (`WOS-201`) 6-verb model-facing surface and new mutating RPC method names re-exported
 * from `@wikiwiz/runtime/contracts` (`./rpc.js`) so DSH Host & browser contracts stay aligned.
 * Wave 1 `WOS-203` transitions `packages/dsh-plugin/src/host/tools.ts` onto
 * `WIKIWIZ_MODEL_FACING_TOOL_NAMES` atomically alongside MCP and runtime.
 */
export {
  APP_COPY_TEXT_MAX_CHARS,
  APP_COPY_TEXT_METHOD,
  CHANGES_UNDO_SWEEP_METHOD,
  UPDATE_APPLY_METHOD,
  WIKIWIZ_MODEL_FACING_TOOL_NAMES,
  WIKIWIZ_RETIRED_MODEL_TOOL_NAMES,
  isWikiWizModelFacingToolName,
  isWikiWizRetiredModelToolName,
} from "./rpc.js";
export type {
  WikiWizModelFacingToolName,
  WikiWizRetiredModelToolName,
} from "./rpc.js";

/** Sprint 19 mutating RPC endpoints bridged over DSH `/api/wikiwiz/rpc` (`WOS-201`, `WOS-212`). */
export const DSH_SPRINT19_RPC_METHODS = [
  "changes.undoSweep",
  "update.apply",
  "app.copyText",
] as const;
export type DshSprint19RpcMethod = (typeof DSH_SPRINT19_RPC_METHODS)[number];

export type DshDisposer = () => void;

export interface DshLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  debug?(message: string, ...args: unknown[]): void;
}

// ============================================================================
// Host Plane: `@deepseek-ai/dsh-tools` Contracts & Zero-Dep `defineTool`
// ============================================================================

export type DshJsonSchemaTypeName =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "null"
  | "array"
  | "object";

export interface DshJsonSchemaNode {
  readonly type?: DshJsonSchemaTypeName;
  readonly description?: string;
  readonly title?: string;
  readonly default?: unknown;
  readonly examples?: readonly unknown[];
  readonly enum?: readonly (string | number | boolean | null)[];
  readonly const?: string | number | boolean | null;
  readonly oneOf?: readonly DshJsonSchemaNode[];
  readonly items?: DshJsonSchemaNode;
  readonly properties?: Readonly<Record<string, DshJsonSchemaNode>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

/**
 * Author-level parameter property descriptor matching `@deepseek-ai/dsh-tools`.
 *
 * Landmine note (`dsh-tools/lib/index.js`): `required` may ONLY be `true` when present;
 * optional properties MUST omit `required` (never set `required: false`).
 */
export interface DshAuthorParameterProperty
  extends Omit<DshJsonSchemaNode, "required" | "properties"> {
  readonly required?: true;
  readonly properties?: Readonly<Record<string, DshAuthorParameterProperty>>;
}

export type DshAuthorParameterMap = Readonly<Record<string, DshAuthorParameterProperty>>;

/**
 * Audited DSH `0.2.2-rc.1` `WorkingDirectoryService` surface
 * (`@deepseek-ai/dsh-working-directory`, verified against the shipped runtime package).
 *
 * In a live Host the Cordis service is registered under the name `"workingDirectory"`, so
 * `ctx.get("workingDirectory")` (and the `ctx.workingDirectory` accessor) return this **service
 * instance**, not a plain string. Callers MUST `await ensure(agent, signal)` to obtain the
 * effective absolute Session directory: the service validates the recorded directory through its
 * own `fs` service, restores the Session's original project when the directory disappeared, and
 * rejects when no directory is available. `ensure` expects the live DSH `Agent` owning the
 * Session (`agent.session`), i.e. the exact `exec.agent` handle — not a bare id.
 *
 * Structural only: `contracts/**` is imported by browser bundles, so this interface must never
 * pull in Node or runtime imports.
 */
export interface DshWorkingDirectoryService {
  /** Validates the Session directory and resolves it to an existing absolute path. */
  ensure(agent: DshAgentHandle, signal: AbortSignal): Promise<string>;
}

/**
 * Effective working-directory value exposed by an agent's DSH context: a plain string in
 * unit-test/older-Host mocks, or the live {@link DshWorkingDirectoryService} in DSH
 * `0.2.2-rc.1`.
 */
export type DshAgentWorkingDirectory = string | DshWorkingDirectoryService;

export interface DshAgentContext {
  get(key: "workingDirectory"): DshAgentWorkingDirectory | undefined;
  get<T = unknown>(key: string): T | undefined;
  /**
   * Cordis service accessor equivalent of `get("workingDirectory")`. Live contexts expose both
   * forms; partial unit-test mocks may provide only one.
   */
  readonly workingDirectory?: DshAgentWorkingDirectory;
  effect?(setup: () => DshDisposer, label?: string): DshDisposer;
  on?(
    event: "tools/pre-execute",
    listener: DshPreExecuteListener,
    options?: { readonly prepend?: boolean },
  ): DshDisposer;
  on?(
    event: string,
    listener: (...args: any[]) => unknown,
    options?: { readonly prepend?: boolean },
  ): DshDisposer;
}

// ============================================================================
// Host Plane: `@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-agent` & Session Seams (`WOS-33`)
// ============================================================================

export interface DshLlmProviderInfo {
  readonly id: string;
  readonly name: string;
}

export interface DshLlmModelBadge {
  readonly text: string | Readonly<Record<string, string>>;
  readonly tone?: string;
}

export interface DshLlmModelInfo {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly inputModalities?: readonly ("text" | "image" | string)[];
  readonly badge?: DshLlmModelBadge;
}

export interface DshLlmTextBlock {
  readonly type: "text";
  readonly text: string;
}

export interface DshLlmReasoningBlock {
  readonly type: "reasoning";
  readonly text: string;
}

export interface DshLlmToolCallBlock {
  readonly type: "tool-call";
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

export type DshLlmContentBlock =
  | DshLlmTextBlock
  | DshLlmReasoningBlock
  | DshLlmToolCallBlock
  | { readonly type: string; readonly [key: string]: unknown };

export interface DshLlmFailure {
  readonly message: string;
  readonly code: string;
  readonly status?: number;
  readonly providerRetryAfterMs?: number;
  readonly requestId?: string;
}

export type DshLlmFinishReason =
  | { readonly kind: "stop" }
  | { readonly kind: "tool-calls" }
  | { readonly kind: "max-tokens" }
  | { readonly kind: "aborted"; readonly failure: DshLlmFailure }
  | { readonly kind: "error"; readonly failure: DshLlmFailure }
  | { readonly kind: string; readonly failure?: DshLlmFailure };

export interface DshLlmTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
}

export type DshLlmStreamChunk =
  | { readonly type: "block-start"; readonly index: number; readonly blockType: string }
  | { readonly type: "text-delta"; readonly index: number; readonly text: string }
  | { readonly type: "reasoning-delta"; readonly index: number; readonly text: string }
  | {
      readonly type: "tool-call-delta";
      readonly index: number;
      readonly id: string;
      readonly name?: string;
      readonly argumentsDelta: string;
    }
  | { readonly type: "block-end"; readonly index: number; readonly block: DshLlmContentBlock }
  | { readonly type: "usage"; readonly usage: DshLlmTokenUsage }
  | { readonly type: "finish"; readonly reason: DshLlmFinishReason; readonly replayState?: unknown };

export interface DshLlmRequestUserInput {
  readonly role: "user";
  readonly content: readonly DshLlmTextBlock[];
  readonly id?: never;
  readonly source?: never;
}

export interface DshUserMessageSource {
  readonly kind: string;
  readonly form?: "instructions" | "catalog" | "snapshot" | "notice" | "relay" | "recall";
  readonly [key: string]: unknown;
}

export interface DshUserMessage {
  readonly id: string;
  readonly role: "user";
  readonly content: readonly DshLlmContentBlock[];
  readonly source: DshUserMessageSource;
}

export type DshLlmRequestMessage =
  | DshLlmRequestUserInput
  | DshUserMessage
  | {
      readonly role: "system" | "developer" | "assistant" | "tool";
      readonly content: readonly DshLlmContentBlock[];
      readonly id?: string;
      readonly source?: Readonly<Record<string, unknown>>;
    };

export interface DshLlmGenerateOptions {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
  readonly messages: readonly DshLlmRequestMessage[];
  readonly system?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly stop?: readonly string[];
  readonly signal?: AbortSignal;
  readonly purpose?: string;
}

/**
 * Audited `@deepseek-ai/dsh-llm` `LlmRuntime` (`ctx.llm`) contract.
 */
export interface DshHostLlmService {
  listProviders(): readonly DshLlmProviderInfo[];
  listModels(provider: string): Promise<readonly DshLlmModelInfo[]>;
  stream(options: DshLlmGenerateOptions): AsyncIterable<DshLlmStreamChunk>;
}

export interface DshAgentModelSelection {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}

export interface DshSessionEventRecord<TData = unknown> {
  readonly seq: number;
  readonly type: string;
  readonly data: TData;
  readonly time?: number;
}

/** Audited `@deepseek-ai/dsh-session` `SessionEventMap['turn/end']` payload (`D007`, `WOS-46`). */
export interface DshTurnEndEventData {
  readonly turn: number;
  readonly reason: {
    readonly kind: "completed" | string;
    readonly [key: string]: unknown;
  };
}

/** Audited `@deepseek-ai/dsh-session` `SessionEventMap['assistant/message']` payload (`D007`, `WOS-46`). */
export interface DshAssistantMessageEventData {
  readonly turn: number;
  readonly step: number;
  readonly message: {
    readonly role: "assistant";
    readonly content: readonly DshLlmContentBlock[];
    readonly source?: Readonly<Record<string, unknown>>;
  };
  readonly interrupted?: true;
}

export interface DshSessionHeader {
  readonly version: number;
  readonly id: string;
  readonly createdAt: number;
  readonly cwd?: string;
  readonly parentSession?: string;
  readonly isSeeded?: boolean;
  readonly origin?: "subagent" | string;
}

export interface DshSessionSurface {
  readonly nodes: readonly number[];
}

export interface DshSessionHandle {
  readonly id?: string;
  readonly cwd?: string;
  readonly header?: DshSessionHeader;
  readonly seq?: number;
  readonly surface: DshSessionSurface;
  eventAt(seq: number): DshSessionEventRecord | undefined;
  snapshotEvents?(fromSeq?: number, toSeqExclusive?: number): readonly DshSessionEventRecord[];
  deriveMessages?(): readonly DshLlmRequestMessage[];
}

export interface DshSessionStoreService {
  get(sessionId: string): DshSessionHandle | undefined;
  list(): readonly DshSessionHandle[];
  flush?(session: DshSessionHandle): Promise<void>;
}

export type DshInboxTarget = "next-turn" | "next-step";

export interface DshAgentInbox {
  readonly nextTurn: readonly DshUserMessage[];
  readonly nextStep: readonly DshUserMessage[];
  append(target: DshInboxTarget, message: DshUserMessage): void;
  prepend(target: DshInboxTarget, message: DshUserMessage): void;
  replace(messageId: string, newMessage: DshUserMessage): boolean;
  remove(messageId: string): boolean;
}

export interface DshAgentHandle {
  readonly id?: string;
  readonly sessionId?: string;
  readonly ctx: DshAgentContext;
  readonly session?: DshSessionHandle;
  readonly inbox?: DshAgentInbox;
  readonly model?: {
    current(): Readonly<DshAgentModelSelection> | undefined;
  };
  readonly options?: {
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
  };
  inject?(message: DshUserMessage): void;
}

/**
 * Audited `@deepseek-ai/dsh-agent` `PreStepDecision` union.
 *
 * Stability rule (`practices.md`): when rewriting an `enter` decision in `agent/pre-step`,
 * ALWAYS spread `{ ...decision, messages }` so fields like `startsRequestSeries` survive.
 */
export type DshPreStepDecision =
  | { readonly kind: "reject" }
  | {
      readonly kind: "enter";
      readonly messages: DshUserMessage[];
      readonly startsRequestSeries?: true;
      readonly [extraKey: string]: unknown;
    };

export interface DshPreStepPayload {
  readonly agent: DshAgentHandle;
  readonly messages: DshUserMessage[];
  readonly turn: number;
  readonly step: number;
  readonly signal: AbortSignal;
  readonly modelSelection: Readonly<DshAgentModelSelection>;
}

export type DshPreStepNext = () => Promise<DshPreStepDecision>;

export type DshPreStepListener = (
  payload: DshPreStepPayload,
  next: DshPreStepNext,
) => Promise<DshPreStepDecision>;

/**
 * Audited `@deepseek-ai/dsh-tools` `ToolExecution` & `ToolExecutionResult` shapes
 * delivered to `ctx.on("tools/result", (exec, result) => ...)`.
 */
export interface DshToolExecution {
  readonly callId: string;
  readonly rootCallId: string;
  readonly token: symbol;
  readonly parent?: symbol;
  readonly name: string;
  readonly arguments: unknown;
  readonly agent?: DshAgentHandle;
  readonly signal: AbortSignal;
}

export type DshToolExecutionResult =
  | {
      readonly isError: false;
      readonly value: unknown;
      readonly content: readonly DshLlmContentBlock[];
      readonly meta?: unknown;
      readonly additionalContexts?: readonly DshUserMessage[];
      readonly concludesTurn?: true;
    }
  | {
      readonly isError: true;
      readonly error: { readonly message: string; readonly info?: { readonly name: string; readonly code: string } };
      readonly content: readonly DshLlmContentBlock[];
      readonly meta?: unknown;
      readonly additionalContexts?: readonly DshUserMessage[];
    };

export type DshToolsResultListener = (
  exec: Readonly<DshToolExecution>,
  result: Readonly<DshToolExecutionResult>,
) => void;

// ============================================================================
// Sprint 5 (`D008`, `WOS-51`): Audited `@deepseek-ai/dsh-tools/lib/pipeline.js`
// `tools/pre-execute` Waterfall & Session `tool/call` / `tool/ptc-dispatch` Contracts
// ============================================================================

export const WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME = "WikiWizGuardrailGateError" as const;
export const WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE = "WIKIWIZ_CHECK_REQUIRED" as const;

export interface DshPreExecuteErrorInfo {
  readonly name?: string;
  readonly code?: string;
  readonly reason?: string;
}

/**
 * Audited `@deepseek-ai/dsh-tools` `PreToolDecision` union (`lib/pipeline.js` `prepare` & `src/contracts.ts`):
 * - `allow`: permits dispatch (listeners that do not block MUST delegate via `return next()` so
 *   downstream waterfall listeners run; never return `{ kind: "allow" }` directly unless owning the root default).
 * - `deny`: blocks dispatch before the tool body runs and materializes `Error: ${reason}` (`isError: true`)
 *   with optional structured `info` (`{ name, code, reason? }`).
 * - `ask`: delegates to `ApprovalService` (`allowed-once` -> allow; absent/rejected/cancelled -> `ApprovalError` denial).
 * - `cancel`: aborts pre-dispatch with `TOOL_ABORTED_BEFORE_DISPATCH`.
 */
export type DshPreExecuteDecision =
  | { readonly kind: "allow" }
  | {
      readonly kind: "deny";
      readonly reason: string;
      readonly info?: DshPreExecuteErrorInfo;
    }
  | {
      readonly kind: "ask";
      readonly reason?: string;
      readonly displayReason?: { readonly en: string; readonly [locale: string]: string };
    }
  | { readonly kind: "cancel" };

export type DshPreExecuteNext = () => Promise<DshPreExecuteDecision>;

export type DshPreExecuteListener = (
  exec: DshToolExecution,
  next: DshPreExecuteNext,
) => Promise<DshPreExecuteDecision>;

/**
 * Audited `@deepseek-ai/dsh-tools/lib/pipeline.js` (`BatchSettlement.start`) durable `tool/call`
 * session event payload. Note that `arguments` is serialized JSON text in live native sessions
 * (or a pre-parsed object in synthetic unit-test mocks).
 */
export interface DshToolCallEventData {
  readonly turn?: number;
  readonly step?: number;
  readonly callId: string;
  readonly name: string;
  readonly arguments: string | Readonly<Record<string, unknown>>;
}

/**
 * Audited `@deepseek-ai/dsh-tool-executor-ptc/src/types.ts` durable `tool/ptc-dispatch` session
 * event payload (where `arguments` is already JSON-normalized `unknown`).
 */
export interface DshPtcDispatchEventData {
  readonly rootCallId: string;
  readonly parentCallId: string;
  readonly subCallId: string;
  readonly name: string;
  readonly arguments: unknown;
  readonly isError?: boolean;
}

/**
 * Safely parses `arguments` from a live `DshToolExecution`, native `tool/call` event (JSON string),
 * or PTC `tool/ptc-dispatch` event (normalized object) into a plain key-value record.
 * Never throws on malformed JSON or scalar arguments.
 */
export function parseDshToolCallArguments(
  rawArguments: unknown,
): Readonly<Record<string, unknown>> | null {
  if (typeof rawArguments === "string") {
    const trimmed = rawArguments.trim();
    if (trimmed.length === 0) {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Readonly<Record<string, unknown>>;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (typeof rawArguments === "object" && rawArguments !== null && !Array.isArray(rawArguments)) {
    return rawArguments as Readonly<Record<string, unknown>>;
  }
  return null;
}

let fallbackMessageCounter = 0;

function generateMessageUuid(): string {
  const cryptoObj = (globalThis as { readonly crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  fallbackMessageCounter += 1;
  return `ww-msg-${Date.now().toString(36)}-${fallbackMessageCounter.toString(36)}`;
}

/**
 * Zero-dependency immutable `UserMessage` constructor matching `@deepseek-ai/dsh-llm`'s
 * `createUserMessage` and `@deepseek-ai/dsh-session`'s `assertMessageEventShape` invariants:
 * - Non-empty `id` string
 * - `role: "user"`
 * - Non-empty `source.kind` string (lossless JSON, zero custom session event types)
 */
export function createDshUserMessage(input: {
  readonly text: string;
  readonly source: DshUserMessageSource;
  readonly id?: string;
}): DshUserMessage {
  const id = input.id && input.id.trim().length > 0 ? input.id.trim() : generateMessageUuid();
  if (!input.source.kind || input.source.kind.trim().length === 0) {
    throw new Error("createDshUserMessage requires a non-empty `source.kind` string.");
  }
  const block: DshLlmTextBlock = Object.freeze({
    type: "text",
    text: input.text,
  });
  const content = Object.freeze([block]);
  const source = Object.freeze({ ...input.source });
  return Object.freeze({
    id,
    role: "user",
    content,
    source,
  });
}

/**
 * Collects streamed `text-delta` (or `block-end` text fallback) chunks from `ctx.llm.stream(...)`
 * into a single assembled string plus terminal `DshLlmFinishReason`.
 */
export async function collectDshLlmStreamText(
  stream: AsyncIterable<DshLlmStreamChunk>,
): Promise<{ readonly text: string; readonly finish: DshLlmFinishReason }> {
  const deltasByIndex = new Map<number, string[]>();
  const completedBlocks = new Map<number, string>();
  const order: number[] = [];
  let finish: DshLlmFinishReason = { kind: "stop" };

  const recordOrder = (index: number): void => {
    if (!order.includes(index)) {
      order.push(index);
    }
  };

  for await (const chunk of stream) {
    switch (chunk.type) {
      case "block-start":
        if (chunk.blockType === "text") {
          recordOrder(chunk.index);
        }
        break;
      case "text-delta": {
        recordOrder(chunk.index);
        if (!completedBlocks.has(chunk.index)) {
          const list = deltasByIndex.get(chunk.index) ?? [];
          list.push(chunk.text);
          deltasByIndex.set(chunk.index, list);
        }
        break;
      }
      case "block-end":
        if (chunk.block.type === "text" && typeof (chunk.block as DshLlmTextBlock).text === "string") {
          recordOrder(chunk.index);
          completedBlocks.set(chunk.index, (chunk.block as DshLlmTextBlock).text);
        }
        break;
      case "finish":
        finish = chunk.reason;
        break;
      default:
        break;
    }
  }

  const parts: string[] = [];
  for (const index of order) {
    const completed = completedBlocks.get(index);
    if (completed !== undefined) {
      parts.push(completed);
      continue;
    }
    const deltas = deltasByIndex.get(index);
    if (deltas && deltas.length > 0) {
      parts.push(deltas.join(""));
    }
  }

  return {
    text: parts.join(""),
    finish,
  };
}

export interface DshToolExecutionContext {
  readonly signal: AbortSignal;
  readonly agent?: DshAgentHandle;
  readonly log?: unknown;
}

export interface DshToolTextBlock {
  readonly type: "text";
  readonly text: string;
}

export type DshToolContentBlock = DshToolTextBlock;

export interface DshToolOutputSpec<TArgs, TResult> {
  readonly schema: DshJsonSchemaNode;
  render(args: TArgs, value: TResult): readonly DshToolContentBlock[];
  presentationMeta?(args: TArgs, value: TResult): unknown;
}

export interface DshToolDefinition<
  TArgs = Record<string, unknown>,
  TResult = unknown,
> {
  readonly name: string;
  readonly description: string;
  readonly parameters: DshJsonSchemaNode;
  readonly output: DshToolOutputSpec<TArgs, TResult>;
  readonly deferLoading?: true;
  readonly timeoutMs?: number;
  isConcurrencySafe?(args: TArgs): boolean;
  execute(args: TArgs, exec: DshToolExecutionContext): Promise<TResult> | TResult;
}

export interface DefineToolOptions<
  TArgs = Record<string, unknown>,
  TResult = unknown,
> {
  readonly name: string;
  readonly description: string;
  readonly parameters: DshAuthorParameterMap | DshJsonSchemaNode;
  readonly output: DshToolOutputSpec<TArgs, TResult>;
  readonly deferLoading?: true;
  readonly timeoutMs?: number;
  isConcurrencySafe?(args: TArgs): boolean;
  execute(args: TArgs, exec: DshToolExecutionContext): Promise<TResult> | TResult;
}

function isRawObjectJsonSchema(
  input: DshAuthorParameterMap | DshJsonSchemaNode,
): input is DshJsonSchemaNode {
  return (
    "type" in input &&
    input.type === "object" &&
    ("properties" in input || "additionalProperties" in input)
  );
}

function compileAuthorProperty(
  prop: DshAuthorParameterProperty,
  pathLabel: string,
): DshJsonSchemaNode {
  if ("required" in prop && prop.required !== undefined && prop.required !== true) {
    throw new Error(`${pathLabel}.required must be true when present (omit for optional fields)`);
  }
  const { required: _omitRequired, properties: nestedProps, ...rest } = prop;
  if (rest.type === "object" && nestedProps !== undefined) {
    const compiledNested = compileAuthorParameterMap(nestedProps, pathLabel);
    return {
      ...rest,
      properties: compiledNested.properties,
      ...(compiledNested.required !== undefined ? { required: compiledNested.required } : {}),
      additionalProperties: rest.additionalProperties ?? false,
    };
  }
  return rest;
}

export function compileAuthorParameterMap(
  paramMap: DshAuthorParameterMap,
  rootPath = "parameters",
): DshJsonSchemaNode {
  const properties: Record<string, DshJsonSchemaNode> = {};
  const requiredKeys: string[] = [];

  for (const [key, spec] of Object.entries(paramMap)) {
    const pathLabel = `${rootPath}.${key}`;
    if ("required" in spec && spec.required !== undefined && spec.required !== true) {
      throw new Error(`${pathLabel}.required must be true when present (omit for optional fields)`);
    }
    if (spec.required === true) {
      requiredKeys.push(key);
    }
    properties[key] = compileAuthorProperty(spec, pathLabel);
  }

  return {
    type: "object",
    properties,
    ...(requiredKeys.length > 0 ? { required: requiredKeys } : {}),
    additionalProperties: false,
  };
}

const DSH_SCHEMA_CONSTRAINT_KEYWORDS: ReadonlySet<string> = new Set([
  "type",
  "oneOf",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
]);

const DSH_SCHEMA_ANNOTATION_KEYWORDS: ReadonlySet<string> = new Set([
  "description",
  "title",
  "default",
  "examples",
]);

const DSH_SCHEMA_TYPES: ReadonlySet<string> = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);

const DSH_ONE_OF_SIBLING_KEYWORDS = [
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
] as const;

/**
 * Enforces `@deepseek-ai/dsh-tools`'s `assertSupportedJsonSchema` subset offline so unsupported
 * keywords (`minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, or
 * non-boolean `additionalProperties`) fail immediately at `defineTool` time instead of breaking
 * `ctx.tools.register` or degrading PTC SDK generation at runtime.
 */
export function assertSupportedDshJsonSchema(
  schema: unknown,
  rootPath = "schema",
): asserts schema is DshJsonSchemaNode {
  const violations: string[] = [];
  const seen = new Set<object>();

  const walk = (node: unknown, pathLabel: string): void => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) {
      violations.push(`${pathLabel} must be a schema object`);
      return;
    }
    if (seen.has(node)) {
      violations.push(`${pathLabel} is circular`);
      return;
    }
    seen.add(node);
    try {
      const record = node as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (!DSH_SCHEMA_CONSTRAINT_KEYWORDS.has(key) && !DSH_SCHEMA_ANNOTATION_KEYWORDS.has(key)) {
          violations.push(
            `${pathLabel}.${key} is not a supported keyword (subset: type/oneOf/properties/required/additionalProperties/items/enum/const + annotations)`,
          );
        }
      }
      if ("description" in record && typeof record.description !== "string") {
        violations.push(`${pathLabel}.description must be a string`);
      }
      if ("title" in record && typeof record.title !== "string") {
        violations.push(`${pathLabel}.title must be a string`);
      }

      const hasType = "type" in record && record.type !== undefined;
      const hasOneOf = "oneOf" in record && record.oneOf !== undefined;
      if (hasType && hasOneOf) {
        violations.push(`${pathLabel} cannot declare both type and oneOf`);
        return;
      }
      if (!hasType && !hasOneOf) {
        for (const key of DSH_ONE_OF_SIBLING_KEYWORDS) {
          if (key in record && record[key] !== undefined) {
            violations.push(`${pathLabel}.${key} requires type or oneOf`);
          }
        }
        return;
      }
      if (hasOneOf) {
        for (const key of DSH_ONE_OF_SIBLING_KEYWORDS) {
          if (key in record && record[key] !== undefined) {
            violations.push(`${pathLabel}.${key} is not supported beside oneOf`);
          }
        }
        if (!Array.isArray(record.oneOf) || record.oneOf.length < 2) {
          violations.push(`${pathLabel}.oneOf must be an array of at least two schemas`);
          return;
        }
        record.oneOf.forEach((branch, index) => walk(branch, `${pathLabel}.oneOf[${index}]`));
        return;
      }

      const schemaType = record.type;
      if (typeof schemaType !== "string" || !DSH_SCHEMA_TYPES.has(schemaType)) {
        violations.push(`${pathLabel}.type must be a supported scalar/array/object type string`);
        return;
      }
      if (schemaType === "object") {
        if (
          "additionalProperties" in record &&
          record.additionalProperties !== undefined &&
          typeof record.additionalProperties !== "boolean"
        ) {
          violations.push(`${pathLabel}.additionalProperties must be a boolean`);
        }
        const props = record.properties;
        if ("properties" in record && props !== undefined) {
          if (typeof props !== "object" || props === null || Array.isArray(props)) {
            violations.push(`${pathLabel}.properties must be an object of schemas`);
          } else {
            for (const [key, child] of Object.entries(props as Record<string, unknown>)) {
              walk(child, `${pathLabel}.properties.${key}`);
            }
          }
        }
        if ("required" in record && record.required !== undefined) {
          if (
            !Array.isArray(record.required) ||
            record.required.some((entry) => typeof entry !== "string")
          ) {
            violations.push(`${pathLabel}.required must be an array of strings`);
          } else {
            const declared =
              typeof props === "object" && props !== null && !Array.isArray(props)
                ? (props as Record<string, unknown>)
                : {};
            for (const reqKey of record.required as string[]) {
              if (!Object.prototype.hasOwnProperty.call(declared, reqKey)) {
                violations.push(
                  `${pathLabel}.required names "${reqKey}" which is not in properties`,
                );
              }
            }
          }
        }
      } else if (schemaType === "array") {
        if ("items" in record && record.items !== undefined) {
          walk(record.items, `${pathLabel}.items`);
        }
      }
    } finally {
      seen.delete(node);
    }
  };

  walk(schema, rootPath);
  if (violations.length > 0) {
    throw new Error(`unsupported JSON schema: ${violations.join("; ")}`);
  }
}

/**
 * Zero-dependency structural equivalent of `@deepseek-ai/dsh-tools`'s `defineTool`.
 *
 * Produces the exact compiled JSON Schema `DshToolDefinition` shape expected by
 * `ctx.tools.register(...)` while allowing `packages/dsh-plugin` Host modules to run
 * in standalone offline `node --test` suites without external DSH runtime packages installed.
 */
export function defineTool<TArgs = Record<string, unknown>, TResult = unknown>(
  options: DefineToolOptions<TArgs, TResult>,
): DshToolDefinition<TArgs, TResult> {
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    throw new Error(`defineTool(${options.name}): timeoutMs must be a positive finite number`);
  }

  const parameters = isRawObjectJsonSchema(options.parameters)
    ? options.parameters
    : compileAuthorParameterMap(options.parameters);

  assertSupportedDshJsonSchema(parameters, `${options.name}.parameters`);
  assertSupportedDshJsonSchema(options.output.schema, `${options.name}.output.schema`);

  return {
    name: options.name,
    description: options.description,
    parameters,
    output: options.output,
    ...(options.deferLoading === true ? { deferLoading: true } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.isConcurrencySafe !== undefined
      ? { isConcurrencySafe: options.isConcurrencySafe }
      : {}),
    async execute(args: TArgs, exec: DshToolExecutionContext): Promise<TResult> {
      return options.execute(args, exec);
    },
  };
}

export interface DshToolsRegisterOptions {
  readonly when?: (scope: unknown) => boolean;
}

export interface DshToolsService {
  register<TArgs = any, TResult = any>(
    definition: DshToolDefinition<TArgs, TResult>,
    options?: DshToolsRegisterOptions,
  ): DshDisposer;
}

// ============================================================================
// Host Plane: `@deepseek-ai/dsh-skill` Contracts
// ============================================================================

export interface DshSkillInvocationPolicy {
  readonly modelInvocable: boolean;
  readonly userInvocable: boolean;
}

export type DshSkillResourceBase =
  | { readonly kind: "directory"; readonly path: string }
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "opaque"; readonly description: string };

export interface DshSkillDiscoveryOptions {
  readonly cwd?: string;
  readonly scope?: unknown;
  readonly signal?: AbortSignal;
}

export interface DshSkillCandidate<TLocator = unknown> {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly invocation: DshSkillInvocationPolicy;
  readonly source: string;
  readonly provider: string;
  readonly rank: number;
  readonly locator: TLocator;
  readonly resourceBase?: DshSkillResourceBase;
  readonly path?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DshSkillDefinition {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly invocation: DshSkillInvocationPolicy;
  readonly source: string;
  readonly provider: string;
  readonly content: string;
  readonly resourceBase?: DshSkillResourceBase;
  readonly path?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DshSkillProviderObservation<TLocator = unknown> {
  readonly candidates: readonly DshSkillCandidate<TLocator>[];
  readonly complete: boolean;
}

export interface DshSkillProviderControl {
  readonly signal: AbortSignal;
  invalidate(): void;
}

export interface DshSkillProvider<TLocator = unknown> {
  readonly name: string;
  list(
    options: DshSkillDiscoveryOptions,
  ): Promise<readonly DshSkillCandidate<TLocator>[] | DshSkillProviderObservation<TLocator>>;
  get(
    candidate: DshSkillCandidate<TLocator>,
    options: DshSkillDiscoveryOptions,
  ): Promise<DshSkillDefinition | undefined>;
}

export interface DshRuntimeSkillRegistration {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly invocation?: DshSkillInvocationPolicy;
  readonly source: string;
  readonly provider?: string;
  readonly content: string;
  readonly resourceBase?: DshSkillResourceBase;
  readonly path?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DshSkillRegistry {
  registerProvider<TLocator = unknown>(
    create: (control: DshSkillProviderControl) => DshSkillProvider<TLocator>,
  ): DshDisposer;
  register(skill: DshRuntimeSkillRegistration): DshDisposer;
}

// ============================================================================
// Host Plane: `@deepseek-ai/dsh-client-connection` Shared `/api` Fetch Contracts
// ============================================================================

export type DshHttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS";

export interface DshConnectionPeer {
  readonly principal?: {
    readonly kind?: "owner" | string;
  };
}

export interface DshFetchRouteDefinition {
  /** Must start with `"/api/"` (`assertFetchRoute` invariant). */
  readonly path: `/api/${string}`;
  readonly methods: readonly DshHttpMethod[];
  readonly requestBody?: "buffered" | "stream" | "none";
  fetch(request: Request, peer?: DshConnectionPeer): Promise<Response> | Response;
}

export interface DshHostConnectionService {
  readonly fetch: {
    register(route: DshFetchRouteDefinition): DshDisposer;
  };
}

/**
 * Audited `@deepseek-ai/dsh-config-editor` Host service contract (`references/configuration.md` &
 * `@deepseek-ai/dsh-agent-default-model`). Used by `ai.settings.update` (`D010`, `WOS-64`) to
 * persist plugin-level AI model & auto-capture preferences cleanly via `ctx.fiber.entry` without
 * reading or rewriting `cordis.patch.yml` directly.
 */
export interface DshConfigEditorService {
  edit<TConfig extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>>(
    entry: unknown,
    updater: (current: TConfig) => TConfig,
  ): Promise<TConfig>;
}

export interface DshHostContext {
  readonly tools?: DshToolsService;
  readonly skills?: DshSkillRegistry;
  readonly connection?: DshHostConnectionService;
  readonly llm?: DshHostLlmService;
  readonly sessions?: DshSessionStoreService;
  readonly workingDirectory?: DshWorkingDirectoryService;
  readonly fiber?: {
    readonly entry?: unknown;
  };
  readonly agents?: {
    turnBoundaryOf?(session: DshSessionHandle): {
      readonly openTurnStartSeq: number | null;
      readonly lastStepBoundary: { readonly kind: "start" | "end"; readonly seq: number } | null;
    };
  };
  readonly logger?: DshLogger;
  inject?(
    deps: readonly string[],
    callback: (ctx: DshHostContext) => void | DshDisposer,
  ): DshDisposer;
  effect?(setup: () => DshDisposer, label?: string): DshDisposer;
  on?(
    event: "agent/pre-step",
    listener: DshPreStepListener,
    options?: { readonly prepend?: boolean },
  ): DshDisposer;
  on?(
    event: "tools/pre-execute",
    listener: DshPreExecuteListener,
    options?: { readonly prepend?: boolean },
  ): DshDisposer;
  on?(event: "tools/result", listener: DshToolsResultListener): DshDisposer;
  on?(
    event: "session/event",
    listener: (session: DshSessionHandle, event: DshSessionEventRecord) => void,
  ): DshDisposer;
  on?(
    event: "session/created" | "session/disposed",
    listener: (session: DshSessionHandle) => void,
  ): DshDisposer;
  on?(
    event: string,
    listener: (...args: any[]) => unknown,
    options?: { readonly prepend?: boolean },
  ): DshDisposer;
  get?(name: "configEditor"): DshConfigEditorService | undefined;
  get?<T = unknown>(name: string): T | undefined;
}

// ============================================================================
// Browser Plane: Client Services (`locale`, `layout`, `slots`)
// ============================================================================

export type DshLocaleDictionary = Readonly<Record<string, unknown>>;
export type DshTranslateParams = Readonly<Record<string, string | number>>;
export type DshTranslateFn = (key: string, params?: DshTranslateParams) => string;

export interface DshLocaleInfo {
  readonly id: string;
  readonly label: string;
}

export interface DshLocaleSnapshot {
  readonly active: string;
  readonly locales: readonly DshLocaleInfo[];
  readonly revision: number;
}

export interface DshClientLocaleService {
  /**
   * Registers locale dictionaries for namespace `ns` and returns a disposer.
   * Must be wrapped in `ctx.effect(...)` so HMR remounts clean up cleanly.
   */
  register(
    ns: string,
    dictionaries: Readonly<Record<string, DshLocaleDictionary>>,
  ): DshDisposer;
  bind(ns: string): DshTranslateFn;
  translate(ns: string, key: string, params?: DshTranslateParams): string;
  resolveText(text: string | Readonly<Record<string, string>>): string;
  getSnapshot(): DshLocaleSnapshot;
  subscribe(listener: () => void): DshDisposer;
}

export interface DshObservableStore<TSnapshot> {
  getSnapshot(): TSnapshot;
  subscribe(listener: () => void): DshDisposer;
}

export interface DshPanelInfoSnapshot {
  readonly activePanelId: string | null;
}

export interface DshLayoutInfoSnapshot {
  readonly sidebar: number;
  readonly viewportWidth: number;
  readonly narrowExpanded: boolean;
  readonly rightbar: string | null;
  readonly rightbarShown: boolean;
}

export interface DshClientLayoutService {
  selectPanel(panelId: string | null): void;
  readonly panelInfo?: DshObservableStore<DshPanelInfoSnapshot>;
  readonly layoutInfo?: DshObservableStore<DshLayoutInfoSnapshot>;
}

export interface DshMainSlotSpec {
  readonly name: "main";
  readonly key: string;
  readonly locale?: string;
  readonly inject?: () => Record<string, unknown>;
}

export interface DshSidebarPanelListSlotSpec {
  readonly name: "sidebar.panellist";
  readonly id: string;
  readonly order: number;
  readonly locale?: string;
  readonly label: () => string;
}

export type DshSlotRegistrationSpec =
  | DshMainSlotSpec
  | DshSidebarPanelListSlotSpec
  | Readonly<Record<string, unknown>>;

export interface DshSidebarIconProps {
  readonly size?: number;
  readonly active?: boolean;
}

export interface DshMainPanelSlotProps {
  readonly t?: DshTranslateFn;
  readonly useLocale?: <T>(selector: (snapshot: DshLocaleSnapshot) => T) => T;
  readonly [injectedKey: string]: unknown;
}

export interface DshClientSlotsService {
  inject(
    slotName: string,
    setup: () => DshDisposer | Generator<DshDisposer, void, unknown>,
  ): DshDisposer;
  register<TProps = any>(
    spec: DshSlotRegistrationSpec,
    component: (props: TProps) => unknown,
  ): DshDisposer;
}

// ============================================================================
// Browser Plane: `@deepseek-ai/dsh-client-shortcuts` (`ctx.shortcuts` — `WOS-33`)
// ============================================================================

export type DshShortcutPlatform = "macos" | "windows" | "linux";
export type DshShortcutRuntime = "desktop" | "web";
export type DshShortcutProfile = `${DshShortcutRuntime}:${DshShortcutPlatform}`;
export type DshShortcutModifier = "primary" | "control" | "alt" | "shift" | "meta";
export type DshShortcutRegion = "page" | "editable" | "terminal";

export interface DshShortcutBinding {
  readonly code: string;
  readonly secondCode?: string;
  readonly modifiers: readonly DshShortcutModifier[];
}

export interface DshShortcutContext {
  readonly source?: "keyboard" | "menu" | "iframe" | "webview";
  readonly region: DshShortcutRegion;
  readonly modal: string | null;
  readonly target: Element | null;
}

export type DshShortcutResolution =
  | { readonly status: "handled"; run(): void }
  | { readonly status: "blocked"; readonly reason: string }
  | { readonly status: "pass" };

export interface DshShortcutCommand {
  /** Must match `/^[a-z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/u` (`dsh-client-shortcuts`). */
  readonly id: string;
  readonly label: () => string;
  readonly aliases: readonly string[];
  readonly defaults: Readonly<Partial<Record<DshShortcutProfile, DshShortcutBinding>>>;
  readonly regions: readonly DshShortcutRegion[];
  readonly modals: readonly string[];
  resolve(context: DshShortcutContext): DshShortcutResolution;
}

export interface DshClientShortcutsService {
  readonly runtime: DshShortcutRuntime;
  readonly platform: DshShortcutPlatform;
  register(command: DshShortcutCommand): DshDisposer;
}

/**
 * Audited conflict-free command ID & per-profile defaults for `ctx.shortcuts.register(...)`.
 *
 * Landmine note (`@deepseek-ai/dsh-client-shortcuts/src/binding.ts` `isWebBindingAllowed`):
 * `web:linux` only admits `Mod+Slash`, `Mod+Shift+Comma`, and `Mod+Shift+Period` and throws
 * `'Conflicting or reserved shortcut default'` if `Mod+Shift+K` is declared on `web:linux`,
 * so `web:linux` MUST stay omitted (unbound by default; `/` handles Linux Web cleanly).
 */
export const WIKIWIZ_SEARCH_SHORTCUT_COMMAND_ID = "wikiwiz.openSearch" as const;

export const WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS: Readonly<
  Partial<Record<DshShortcutProfile, DshShortcutBinding>>
> = {
  "desktop:macos": { code: "KeyK", modifiers: ["primary", "shift"] },
  "desktop:windows": { code: "KeyK", modifiers: ["primary", "shift"] },
  "desktop:linux": { code: "KeyK", modifiers: ["primary", "shift"] },
  "web:macos": { code: "KeyK", modifiers: ["primary", "shift"] },
  "web:windows": { code: "KeyK", modifiers: ["primary", "shift"] },
} as const;

export interface DshClientContext {
  readonly locale: DshClientLocaleService;
  readonly layout: DshClientLayoutService;
  readonly slots: DshClientSlotsService;
  readonly shortcuts?: DshClientShortcutsService;
  readonly connection?: unknown;
  effect(setup: () => DshDisposer, label?: string): DshDisposer;
  inject?(
    deps: readonly string[],
    callback: (ctx: DshClientContext) => void | DshDisposer,
  ): DshDisposer;
}

// ============================================================================
// Pruner Headroom Utility (Browser + Host Safe)
// ============================================================================

// The headroom report and its calculator are host-neutral (`WOS-89`): `@wikiwiz/runtime/contracts`
// owns the implementation, and this path keeps re-exporting it for existing DSH callers.
export type { ToolPrunerBudgetReport } from "./rpc.js";
export { measureToolPrunerBudget } from "./rpc.js";
