/**
 * Self-Hosted Node.js `>= 22.5.0` Stdio RPC Worker (`WOS-95`, `D013`).
 *
 * Bundled alongside `src/main.ts` inside the single `dist/extension.cjs` artifact so Code-OSS
 * editors whose embedded Electron runtime ships Node `< 22.5` (and therefore lacks `node:sqlite`)
 * can spawn `<node22.5+> <dist/extension.cjs> --wikiwiz-rpc-worker ...` and serve all 20 locked
 * `WikiWizRpcMethod` handlers with zero extra installation and zero `vscode` module dependency.
 *
 * Wire protocol (newline-delimited JSON on stdin/stdout; diagnostics strictly on stderr):
 * - Request:  `{"id":"1","method":"workspace.status","params":{}}`
 * - Cancel:   `{"cancelId":"1"}`
 * - Shutdown: `{"shutdown":true}`
 * - Response: `{"id":"1","ok":true,"result":{...}}` or `{"id":"1","ok":false,"error":{...}}`
 *
 * Purity invariant: this module MUST NEVER import `"vscode"`, so invoking `dist/extension.cjs`
 * with `--wikiwiz-rpc-worker` runs cleanly under plain Node.js `>= 22.5.0`.
 */

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

import {
  createByokLlmAdapter,
  createHostAgentCliAdapter,
  createNoopLlmAdapter,
  createWikiWizHostService,
  detectAvailableHostAgentCli,
  isAbortError,
  isWikiWizRpcMethod,
  readByokConfigFromEnv,
  scrubSecretsFromText,
  toRpcError,
} from "@wikiwiz/runtime";
import type {
  AiHandoffActionParams,
  AiHandoffActionResult,
  AiHandoffDispatcher,
  BuiltLlmPrompt,
  DiscoveredOpenFolderCandidate,
  HostSecretStorageAdapter,
  WikiWizAiModelOption,
  WikiWizAiModelSelection,
  WikiWizHostServiceHandle,
  WikiWizLlmAdapter,
  WikiWizLlmCompleteOptions,
  WikiWizLlmRoute,
  WikiWizRpcErrorCode,
  WikiWizRpcMethod,
  WikiWizRpcMethodMap,
  WorkspacePickFolderParams,
} from "@wikiwiz/runtime";

/** CLI sentinel flag that switches `dist/extension.cjs` into stdio RPC worker mode. */
export const VSCODE_RPC_WORKER_FLAG = "--wikiwiz-rpc-worker";
export const VSCODE_RPC_WORKER_HOST_BRIDGE_FLAG = "--host-bridge";
export const VSCODE_RPC_WORKER_SECRETS_FLAG = "--has-secret-storage";
export const VSCODE_RPC_WORKER_NATIVE_PICKER_FLAG = "--supports-native-picker";
export const VSCODE_RPC_WORKER_HOST_LABEL_FLAG = "--host-label";
export const VSCODE_RPC_WORKER_HOST_LLM_FLAG = "--has-host-llm";
export const VSCODE_RPC_WORKER_HOST_LLM_AVAILABLE_FLAG = "--host-llm-available";
export const VSCODE_RPC_WORKER_HANDOFF_FLAG = "--has-handoff";
export const VSCODE_RPC_WORKER_EXTENSION_MODE_FLAG = "--extension-mode";
export const VSCODE_RPC_WORKER_CAN_INSTALL_EXT_FLAG = "--vscode-can-install-extension";

/** Parsed arguments for `--wikiwiz-rpc-worker`. */
export interface ParsedRpcWorkerArgs {
  readonly defaultWorkspacePath: string;
  readonly additionalWorkspacePaths: readonly string[];
  readonly workspaceRegistryPath?: string;
  readonly enableHostBridge?: boolean;
  readonly hasSecretStorage?: boolean;
  readonly supportsNativePicker?: boolean;
  readonly hostLabel?: string;
  readonly hasHostLlm?: boolean;
  readonly hostLlmAvailable?: boolean;
  readonly hasHandoff?: boolean;
  readonly extensionMode?: number;
  readonly vscodeCanInstallExtension?: boolean;
}

/** One response frame written by the stdio RPC worker. */
export type RpcWorkerResponseFrame =
  | {
      readonly id: string;
      readonly ok: true;
      readonly result: unknown;
    }
  | {
      readonly id: string;
      readonly ok: false;
      readonly error: {
        readonly code: WikiWizRpcErrorCode;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
        readonly aborted?: boolean;
      };
    };

export interface RpcWorkerSessionOptions {
  readonly defaultWorkspacePath: string;
  readonly additionalWorkspacePaths?: readonly string[];
  readonly workspaceRegistryPath?: string;
  readonly input: Readable;
  readonly output: Writable;
  readonly env?: NodeJS.ProcessEnv;
  readonly llm?: WikiWizLlmAdapter;
  readonly hostAgentAdapter?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
  readonly secretStorage?: HostSecretStorageAdapter;
  readonly enableHostBridge?: boolean;
  readonly hasSecretStorage?: boolean;
  readonly supportsNativePicker?: boolean;
  readonly hostLabel?: string;
  readonly hasHostLlm?: boolean;
  readonly hostLlmAvailable?: boolean;
  readonly hasHandoff?: boolean;
  readonly extensionMode?: number;
  readonly vscodeCanInstallExtension?: boolean;
  readonly dispatchHandoff?: AiHandoffDispatcher;
  readonly matchedBackupSlugResolver?: (folderPath: string) => string | null;
  readonly pickFolder?: (
    params: WorkspacePickFolderParams,
    signal?: AbortSignal,
  ) => Promise<string | null> | string | null;
  readonly openFolders?: () =>
    | readonly DiscoveredOpenFolderCandidate[]
    | Promise<readonly DiscoveredOpenFolderCandidate[]>;
}

export interface RpcWorkerSessionHandle {
  readonly done: Promise<void>;
  close(): void;
}

/** Parses argv passed after `dist/extension.cjs --wikiwiz-rpc-worker`. */
export function parseRpcWorkerArgs(argv: readonly string[]): ParsedRpcWorkerArgs {
  let defaultWorkspacePath: string | null = null;
  const additionalWorkspacePaths: string[] = [];
  let workspaceRegistryPath: string | undefined;
  let enableHostBridge = false;
  let hasSecretStorage = false;
  let supportsNativePicker = false;
  let hostLabel: string | undefined;
  let hasHostLlm = false;
  let hostLlmAvailable = false;
  let hasHandoff = false;
  let extensionMode: number | undefined;
  let vscodeCanInstallExtension = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === VSCODE_RPC_WORKER_FLAG) {
      continue;
    }
    if (token === VSCODE_RPC_WORKER_HOST_BRIDGE_FLAG) {
      enableHostBridge = true;
      continue;
    }
    if (token === VSCODE_RPC_WORKER_SECRETS_FLAG) {
      hasSecretStorage = true;
      continue;
    }
    if (token === VSCODE_RPC_WORKER_NATIVE_PICKER_FLAG) {
      supportsNativePicker = true;
      continue;
    }
    if (token === VSCODE_RPC_WORKER_HOST_LLM_FLAG) {
      hasHostLlm = true;
      continue;
    }
    if (token === VSCODE_RPC_WORKER_HOST_LLM_AVAILABLE_FLAG) {
      hostLlmAvailable = true;
      continue;
    }
    if (token === VSCODE_RPC_WORKER_HANDOFF_FLAG) {
      hasHandoff = true;
      continue;
    }
    if (token === VSCODE_RPC_WORKER_CAN_INSTALL_EXT_FLAG) {
      vscodeCanInstallExtension = true;
      continue;
    }
    if (token === VSCODE_RPC_WORKER_EXTENSION_MODE_FLAG) {
      const value = argv[index + 1];
      const parsedMode = Number(value);
      if (typeof value !== "string" || value.length === 0 || !Number.isInteger(parsedMode)) {
        throw new Error("--extension-mode requires an integer value.");
      }
      extensionMode = parsedMode;
      index += 1;
      continue;
    }
    if (token === VSCODE_RPC_WORKER_HOST_LABEL_FLAG) {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.length === 0) {
        throw new Error("--host-label requires a non-empty string.");
      }
      hostLabel = value;
      index += 1;
      continue;
    }
    if (token === "--workspace") {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.length === 0) {
        throw new Error("--workspace requires a non-empty directory path.");
      }
      defaultWorkspacePath = value;
      index += 1;
      continue;
    }
    if (token === "--additional") {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.length === 0) {
        throw new Error("--additional requires a non-empty directory path.");
      }
      if (!additionalWorkspacePaths.includes(value)) {
        additionalWorkspacePaths.push(value);
      }
      index += 1;
      continue;
    }
    if (token === "--workspace-registry") {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.length === 0) {
        throw new Error("--workspace-registry requires a non-empty file path.");
      }
      workspaceRegistryPath = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown worker argument: ${token ?? ""}`);
  }

  if (defaultWorkspacePath === null) {
    throw new Error(`Missing required --workspace <dir> argument for ${VSCODE_RPC_WORKER_FLAG}.`);
  }

  return {
    defaultWorkspacePath,
    additionalWorkspacePaths,
    ...(workspaceRegistryPath !== undefined ? { workspaceRegistryPath } : {}),
    ...(enableHostBridge ? { enableHostBridge: true } : {}),
    ...(hasSecretStorage ? { hasSecretStorage: true } : {}),
    ...(supportsNativePicker ? { supportsNativePicker: true } : {}),
    ...(hostLabel !== undefined ? { hostLabel } : {}),
    ...(hasHostLlm ? { hasHostLlm: true } : {}),
    ...(hostLlmAvailable ? { hostLlmAvailable: true } : {}),
    ...(hasHandoff ? { hasHandoff: true } : {}),
    ...(extensionMode !== undefined ? { extensionMode } : {}),
    ...(vscodeCanInstallExtension ? { vscodeCanInstallExtension: true } : {}),
  };
}

function resolveWorkerLlmAdapter(env: NodeJS.ProcessEnv): WikiWizLlmAdapter | null {
  const byok = readByokConfigFromEnv(env);
  if (byok.enabled) {
    return createByokLlmAdapter({ config: byok });
  }
  return null;
}

function writeFrame(output: Writable, frame: RpcWorkerResponseFrame | Readonly<Record<string, unknown>>): void {
  if (output.destroyed || output.writableEnded) {
    return;
  }
  try {
    output.write(`${JSON.stringify(frame)}\n`);
  } catch {
    // Parent stream already closed; nothing left to deliver.
  }
}

/**
 * Binds one real `createWikiWizHostService` instance to a newline-delimited JSON-RPC stream pair.
 */
export function startRpcWorkerSession(options: RpcWorkerSessionOptions): RpcWorkerSessionHandle {
  let nextHostReqSeq = 1;
  const pendingHostCallbacks = new Map<
    string,
    {
      resolve(value: unknown): void;
      reject(err: Error): void;
      timer?: ReturnType<typeof setTimeout>;
      cleanupAbort?: () => void;
    }
  >();

  const sendHostCallback = (
    op: string,
    args: Readonly<Record<string, unknown>>,
    timeoutMs = 15_000,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    if (closed) {
      return Promise.reject(new Error("RPC worker session closed"));
    }
    if (signal?.aborted === true) {
      return Promise.reject(
        Object.assign(new Error("The operation was aborted."), { name: "AbortError" }),
      );
    }
    const hostReqId = `host-${nextHostReqSeq++}`;
    return new Promise<unknown>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cleanupAbort: (() => void) | undefined;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          pendingHostCallbacks.delete(hostReqId);
          cleanupAbort?.();
          reject(new Error(`Host callback "${op}" timed out`));
        }, timeoutMs);
        if (typeof timer === "object" && timer !== null && "unref" in timer) {
          (timer as { unref(): void }).unref();
        }
      }
      if (signal !== undefined) {
        const onAbort = (): void => {
          const entry = pendingHostCallbacks.get(hostReqId);
          if (entry === undefined) {
            return;
          }
          pendingHostCallbacks.delete(hostReqId);
          if (entry.timer !== undefined) {
            clearTimeout(entry.timer);
          }
          cleanupAbort?.();
          reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }
      pendingHostCallbacks.set(hostReqId, {
        resolve,
        reject,
        ...(timer !== undefined ? { timer } : {}),
        ...(cleanupAbort !== undefined ? { cleanupAbort } : {}),
      });
      writeFrame(options.output, { hostReqId, op, args });
    });
  };

  const bridgedSecretStorage: HostSecretStorageAdapter | undefined =
    options.secretStorage ??
    (options.enableHostBridge === true && options.hasSecretStorage === true
      ? {
          async get(key: string): Promise<string | undefined> {
            const val = await sendHostCallback("secrets.get", { key });
            return typeof val === "string" ? val : undefined;
          },
          async store(key: string, value: string): Promise<void> {
            await sendHostCallback("secrets.store", { key, value });
          },
          async delete(key: string): Promise<void> {
            await sendHostCallback("secrets.delete", { key });
          },
        }
      : undefined);

  const bridgedOpenFolders =
    options.openFolders ??
    (options.enableHostBridge === true
      ? async (): Promise<readonly DiscoveredOpenFolderCandidate[]> => {
          const raw = await sendHostCallback("workspace.openFolders", {});
          return Array.isArray(raw) ? (raw as readonly DiscoveredOpenFolderCandidate[]) : [];
        }
      : undefined);

  const bridgedPickFolder =
    options.pickFolder ??
    (options.enableHostBridge === true && options.supportsNativePicker === true
      ? async (params: WorkspacePickFolderParams, signal?: AbortSignal): Promise<string | null> => {
          const raw = await sendHostCallback("workspace.pickFolder", { params }, 0, signal);
          return typeof raw === "string" && raw.length > 0 ? raw : null;
        }
      : undefined);

  let cachedHostLlmAvailable = options.hostLlmAvailable === true;
  const bridgedHostLlm:
    | (WikiWizLlmAdapter & { refreshAvailable(): Promise<boolean> })
    | undefined =
    options.enableHostBridge === true && options.hasHostLlm === true
      ? {
          isAvailable(): boolean {
            return cachedHostLlmAvailable;
          },
          async refreshAvailable(): Promise<boolean> {
            try {
              const raw = await sendHostCallback("llm.isAvailable", {});
              cachedHostLlmAvailable = raw === true;
            } catch {
              // Keep last known availability on transient callback error.
            }
            return cachedHostLlmAvailable;
          },
          async resolveRoute(
            preferred?: Readonly<WikiWizAiModelSelection> | undefined,
          ): Promise<WikiWizLlmRoute | null> {
            const raw = await sendHostCallback("llm.resolveRoute", {
              ...(preferred !== undefined ? { preferred } : {}),
            });
            if (
              typeof raw === "object" &&
              raw !== null &&
              typeof (raw as { provider?: unknown }).provider === "string" &&
              typeof (raw as { model?: unknown }).model === "string"
            ) {
              cachedHostLlmAvailable = true;
              return raw as WikiWizLlmRoute;
            }
            return null;
          },
          async complete(
            prompt: BuiltLlmPrompt,
            completeOptions: WikiWizLlmCompleteOptions = {},
          ): Promise<string | null> {
            const raw = await sendHostCallback(
              "llm.complete",
              {
                prompt,
                ...(completeOptions.route !== undefined ? { route: completeOptions.route } : {}),
              },
              60_000,
              completeOptions.signal,
            );
            return typeof raw === "string" ? raw : null;
          },
          async listModels(): Promise<readonly WikiWizAiModelOption[]> {
            const raw = await sendHostCallback("llm.listModels", {});
            if (!Array.isArray(raw)) {
              return [];
            }
            const models = raw as readonly WikiWizAiModelOption[];
            cachedHostLlmAvailable = models.length > 0;
            return models;
          },
        }
      : undefined;

  const workerEnv = options.env ?? process.env;
  const llm =
    options.llm ??
    resolveWorkerLlmAdapter(workerEnv) ??
    bridgedHostLlm ??
    createNoopLlmAdapter();
  const hostLlm = options.llm ?? bridgedHostLlm ?? llm;
  const hostAgentAdapter: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined) =
    options.hostAgentAdapter ??
    (() => {
      const spec = detectAvailableHostAgentCli({ env: workerEnv, includeStandardGuiBins: true });
      if (spec === null) {
        return undefined;
      }
      return createHostAgentCliAdapter({
        spec,
        env: workerEnv,
        cwd: options.defaultWorkspacePath,
      });
    });
  const hostLabel = options.hostLabel ?? "VS Code";

  const bridgedDispatchHandoff: AiHandoffDispatcher | undefined =
    options.dispatchHandoff ??
    (options.enableHostBridge === true && options.hasHandoff === true
      ? async (
          input: AiHandoffActionParams & { readonly copyablePrompt: string },
        ): Promise<AiHandoffActionResult | null> => {
          const raw = await sendHostCallback("ai.dispatchHandoff", { input }, 15_000);
          if (typeof raw === "object" && raw !== null && typeof (raw as { dispatched?: unknown }).dispatched === "boolean") {
            return raw as AiHandoffActionResult;
          }
          return null;
        }
      : undefined);

  const hostService: WikiWizHostServiceHandle = createWikiWizHostService({
    defaultWorkspacePath: options.defaultWorkspacePath,
    additionalWorkspacePaths: options.additionalWorkspacePaths ?? [],
    ...(options.workspaceRegistryPath !== undefined
      ? { workspaceRegistryPath: options.workspaceRegistryPath }
      : {}),
    llm,
    hostLlm,
    hostAgentAdapter,
    harness: "vscode",
    host: async () => ({
      hostId: "vscode",
      hostLabel,
      hostBuiltinAvailable:
        options.llm !== undefined
          ? options.llm.isAvailable()
          : bridgedHostLlm !== undefined
            ? await bridgedHostLlm.refreshAvailable()
            : llm.isAvailable(),
      supportsCodingAgentHandoff: true,
    }),
    ...(bridgedDispatchHandoff !== undefined ? { dispatchHandoff: bridgedDispatchHandoff } : {}),
    ...(bridgedSecretStorage !== undefined ? { secretStorage: bridgedSecretStorage } : {}),
    ...(bridgedOpenFolders !== undefined ? { openFolders: bridgedOpenFolders } : {}),
    ...(bridgedPickFolder !== undefined ? { pickFolder: bridgedPickFolder } : {}),
    ...(options.supportsNativePicker !== undefined
      ? { supportsNativePicker: options.supportsNativePicker }
      : {}),
    ...(options.matchedBackupSlugResolver !== undefined
      ? { matchedBackupSlugResolver: options.matchedBackupSlugResolver }
      : {}),
    updateCheck: {
      defaultHostChannel: "vscode",
      ...(options.extensionMode !== undefined ? { extensionMode: options.extensionMode } : {}),
      ...(options.vscodeCanInstallExtension !== undefined
        ? { vscodeCanInstallExtension: options.vscodeCanInstallExtension }
        : {}),
    },
    autoSweep: { enabled: true },
  });

  const inFlight = new Map<string, AbortController>();
  let closed = false;
  let resolveDone: (() => void) | null = null;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const rl = createInterface({
    input: options.input,
    crlfDelay: Infinity,
  });

  const close = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    for (const controller of inFlight.values()) {
      controller.abort();
    }
    inFlight.clear();
    for (const [reqId, pending] of [...pendingHostCallbacks.entries()]) {
      pendingHostCallbacks.delete(reqId);
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
      }
      pending.cleanupAbort?.();
      pending.reject(new Error("RPC worker session closed"));
    }
    try {
      hostService.close();
    } catch {
      // Host service teardown is best-effort.
    }
    writeFrame(options.output, { shutdownAck: true });
    try {
      rl.close();
    } catch {
      // Ignore duplicate readline close.
    }
    resolveDone?.();
  };

  const handleRequest = async (id: string, method: string, params: unknown): Promise<void> => {
    if (!isWikiWizRpcMethod(method)) {
      writeFrame(options.output, {
        id,
        ok: false,
        error: {
          code: "UNKNOWN_METHOD",
          message: `Unknown WikiWiz RPC method: ${method}`,
        },
      });
      return;
    }
    const normalizedParams = params === undefined ? {} : params;
    if (
      typeof normalizedParams !== "object" ||
      normalizedParams === null ||
      Array.isArray(normalizedParams)
    ) {
      writeFrame(options.output, {
        id,
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "WikiWiz RPC request `params` must be a JSON object.",
        },
      });
      return;
    }

    const controller = new AbortController();
    inFlight.set(id, controller);

    const handler = hostService.service[method as WikiWizRpcMethod] as (
      params: WikiWizRpcMethodMap[WikiWizRpcMethod]["params"],
      context: { readonly signal?: AbortSignal },
    ) =>
      | WikiWizRpcMethodMap[WikiWizRpcMethod]["result"]
      | Promise<WikiWizRpcMethodMap[WikiWizRpcMethod]["result"]>;

    try {
      const result = await handler(
        normalizedParams as WikiWizRpcMethodMap[WikiWizRpcMethod]["params"],
        { signal: controller.signal },
      );
      if (!closed) {
        writeFrame(options.output, { id, ok: true, result });
      }
    } catch (error) {
      if (!closed) {
        const normalized = toRpcError(error);
        const aborted = isAbortError(error) || normalized.aborted;
        const maybeSecret =
          method === "ai.saveApiKey" &&
          typeof (normalizedParams as { readonly apiKey?: unknown }).apiKey === "string"
            ? (normalizedParams as { readonly apiKey: string }).apiKey
            : null;
        const message =
          maybeSecret !== null
            ? scrubSecretsFromText(normalized.payload.message, [maybeSecret])
            : normalized.payload.message;
        writeFrame(options.output, {
          id,
          ok: false,
          error: {
            code: normalized.payload.code,
            message,
            ...(normalized.payload.details !== undefined
              ? { details: normalized.payload.details }
              : {}),
            ...(aborted ? { aborted: true } : {}),
          },
        });
      }
    } finally {
      inFlight.delete(id);
    }
  };

  rl.on("line", (rawLine) => {
    if (closed) {
      return;
    }
    const line = rawLine.trim();
    if (line.length === 0) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return;
    }
    const frame = parsed as Record<string, unknown>;
    if (typeof frame.hostResId === "string" && frame.hostResId.length > 0) {
      const pending = pendingHostCallbacks.get(frame.hostResId);
      if (pending !== undefined) {
        pendingHostCallbacks.delete(frame.hostResId);
        if (pending.timer !== undefined) {
          clearTimeout(pending.timer);
        }
        pending.cleanupAbort?.();
        if (frame.ok === true) {
          pending.resolve(frame.result);
        } else {
          pending.reject(
            new Error(typeof frame.error === "string" ? frame.error : "Host callback failed"),
          );
        }
      }
      return;
    }
    if (frame.shutdown === true) {
      close();
      return;
    }
    if (typeof frame.cancelId === "string" && frame.cancelId.length > 0) {
      inFlight.get(frame.cancelId)?.abort();
      return;
    }
    const id = typeof frame.id === "string" && frame.id.length > 0 ? frame.id : null;
    const method = typeof frame.method === "string" ? frame.method : "";
    if (id === null) {
      return;
    }
    if (method.length === 0) {
      writeFrame(options.output, {
        id,
        ok: false,
        error: {
          code: "BAD_REQUEST",
          message: "WikiWiz RPC request must include a string method.",
        },
      });
      return;
    }
    void handleRequest(id, method, frame.params);
  });

  rl.on("close", () => {
    close();
  });

  options.input.on("error", () => {
    close();
  });

  return { done, close };
}

/**
 * Entrypoint invoked when `dist/extension.cjs` is executed directly with `--wikiwiz-rpc-worker`.
 */
export async function runRpcWorkerCli(argv: readonly string[]): Promise<void> {
  // Keep stdout exclusively reserved for JSON-RPC frames.
  const writeStderr = (...args: unknown[]): void => {
    process.stderr.write(`${args.map((arg) => String(arg)).join(" ")}\n`);
  };
  console.log = writeStderr;
  console.info = writeStderr;

  let parsed: ParsedRpcWorkerArgs;
  try {
    parsed = parseRpcWorkerArgs(argv);
  } catch (error) {
    process.stderr.write(
      `[wikiwiz-rpc-worker] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
    return;
  }

  const session = startRpcWorkerSession({
    defaultWorkspacePath: parsed.defaultWorkspacePath,
    additionalWorkspacePaths: parsed.additionalWorkspacePaths,
    ...(parsed.workspaceRegistryPath !== undefined
      ? { workspaceRegistryPath: parsed.workspaceRegistryPath }
      : {}),
    ...(parsed.enableHostBridge ? { enableHostBridge: true } : {}),
    ...(parsed.hasSecretStorage ? { hasSecretStorage: true } : {}),
    ...(parsed.supportsNativePicker ? { supportsNativePicker: true } : {}),
    ...(parsed.hostLabel !== undefined ? { hostLabel: parsed.hostLabel } : {}),
    ...(parsed.hasHostLlm ? { hasHostLlm: true } : {}),
    ...(parsed.hostLlmAvailable ? { hostLlmAvailable: true } : {}),
    ...(parsed.hasHandoff ? { hasHandoff: true } : {}),
    ...(parsed.extensionMode !== undefined ? { extensionMode: parsed.extensionMode } : {}),
    ...(parsed.vscodeCanInstallExtension !== undefined
      ? { vscodeCanInstallExtension: parsed.vscodeCanInstallExtension }
      : {}),
    input: process.stdin,
    output: process.stdout,
    env: process.env,
  });

  const onSignal = (): void => {
    session.close();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    await session.done;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}
