/**
 * WikiWiz MCP server: lifecycle + dispatch over a newline-delimited JSON-RPC 2.0 session
 * (`D013`, `WOS-90`).
 *
 * The server is **transport-agnostic**: `dispatch()` takes one parsed message and returns the frame
 * owed (or `null`), while `connect()` binds that dispatcher to any `Readable`/`Writable` pair. The
 * stdio entry point (`stdio.ts`) is therefore a three-line wrapper, and the offline test suite
 * drives the identical code path over an in-memory stream pair and over a spawned `node` process.
 *
 * Behaviour worth stating explicitly:
 *
 * - **stdout is a frame channel.** The server never writes diagnostics itself; `onLog` is the only
 *   log sink and the stdio wrapper pins it to `stderr`. That is what makes the "0 non-JSON-RPC
 *   bytes on stdout" acceptance criterion structural instead of a convention.
 * - **Concurrent requests are legal.** Each line is dispatched without awaiting the previous one, so
 *   a long `wikiwiz_check` never blocks a `ping`. Responses are correlated by `id`, as JSON-RPC
 *   requires.
 * - **Cancellation is cooperative.** `notifications/cancelled` aborts that request's
 *   `AbortController`; the runtime's tools check the signal at every await boundary, and a cancelled
 *   request produces **no** response frame (MCP spec: "SHOULD NOT send a response for the cancelled
 *   request").
 * - **A vault-less server still handshakes.** `tools/list` works, `initialize` omits `instructions`,
 *   and `wikiwiz-tripwire` explains that no vault is reachable.
 */

import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

import {
  WikiWizHostError,
  createAutoSweepCoordinator,
  createByokLlmAdapter,
  createDefaultHostToolDependencies,
  createGlobalAiSettingsStore,
  createHostAgentCliAdapter,
  createNoopLlmAdapter,
  createWikiWizHostService,
  createWikiWizToolDefinitions,
  detectAvailableHostAgentCli,
  getDefaultSessionGuardrailLedger,
  hasWikiWizManifest,
  isLocalDesktopPickerSupported,
  pickLocalDesktopFolder,
  readByokConfigFromEnv,
  readWorkspaceRegistry,
} from "@wikiwiz/runtime";
import type {
  AutoSweepCoordinator,
  HostToolDependencies,
  SessionGuardrailLedger,
  WikiWizHostServiceHandle,
  WikiWizLlmAdapter,
  WikiWizToolCallContext,
  WikiWizToolDefinition,
} from "@wikiwiz/runtime";
import type { PreToolUseHarness } from "@wikiwiz/runtime/contracts";

import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_RESOURCE_MIME_TYPE,
  MCP_JSONRPC_ERROR_CODES,
  MCP_ROOTS_LIST_CHANGED_NOTIFICATION,
  MCP_ROOTS_LIST_METHOD,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  WIKIWIZ_MCP_MONOCHROME_ICONS,
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
  WIKIWIZ_MCP_SERVER_DESCRIPTION,
  WIKIWIZ_MCP_SERVER_NAME,
  WIKIWIZ_MCP_SERVER_TITLE,
  WIKIWIZ_MCP_SERVER_VERSION,
  WIKIWIZ_MCP_UI_APPS_ENV_VAR,
  clientSupportsMcpRoots,
  createJsonRpcError,
  createJsonRpcSuccess,
  negotiateMcpProtocolVersion,
  parseMcpUiAppsModeEnv,
  resolveMcpUiAppsEnabled,
} from "./contracts.js";
import type {
  JsonRpcId,
  JsonRpcMessage,
  JsonRpcResponse,
  McpImplementationInfo,
  McpInitializeParams,
  McpInitializeResult,
  McpRootDescriptor,
  McpServerCapabilities,
  McpUiAppsMode,
  WikiWizMcpServerOptions,
} from "./contracts.js";
import {
  McpJsonRpcError,
  classifyJsonRpcEnvelope,
  encodeJsonRpcFrame,
  encodeJsonRpcMessage,
  internalError,
  invalidParams,
  methodNotFound,
  parseJsonRpcLine,
} from "./jsonrpc.js";
import { getMcpPrompt, listMcpPrompts } from "./prompts.js";
import { listMcpResourceTemplates, listMcpResources, readMcpResource } from "./resources.js";
import {
  createMcpServerSessionId,
  createMultiWorkspaceMcpSessionLedgerRegistry,
  readMetaSessionId,
  resolveMcpSessionId,
} from "./session.js";
import type { McpSessionLedgerRegistry } from "./session.js";
import { createAgentWorkspaceGuard } from "./boundary.js";
import { callMcpTool, createMcpToolCatalog, describeMcpTools } from "./tools.js";
import type { McpToolCatalog } from "./tools.js";
import { callMcpUiTool, describeMcpUiTools, isMcpUiToolName } from "./ui-tools.js";
import { readMcpTripwireMap } from "./tripwire.js";
import type { McpTripwireMap } from "./tripwire.js";
import {
  isNonProjectDirectory,
  mcpRootsToFolderCandidates,
  mergeOpenFolderCandidates,
  resolveMcpWorkspace,
} from "./workspace.js";
import type { McpWorkspaceResolution } from "./workspace.js";

/** Error code MCP assigns to a request the client cancelled (`-32800`). */
export const MCP_REQUEST_CANCELLED_CODE = -32800 as const;

/**
 * Neutral `initialize.instructions` for a **workspace-neutral global** server (`D015`).
 *
 * A `wikiwiz install <harness>` bundle spawns one user-global MCP server with no `--workspace` pin, so
 * the server cannot know which project the conversation is in. Injecting one repository's Turn-1 map
 * there would leak that repo's guardrails into every other project (`D012`), so the handshake instead
 * explains the global contract and names the two write tools a session needs.
 */
export const GLOBAL_MCP_INSTRUCTIONS = `WikiWiz is installed globally and is not bound to one vault.
Pass \`workspace_path\` on a tool call (or start the session inside a vault / set \`WIKIWIZ_WORKSPACE\`) to bind the active project.

Pull knowledge on demand instead of preloading it:
1. \`wikiwiz_search\` for dense scope-aware hits, then \`node_read\` at \`L0\`/\`L1\` for the nodes you cite.
2. \`wikiwiz_check\` before proposing fixes/plans/tickets or mutating governed paths, and again after the final edit before committing.
3. \`wikiwiz_capture\` records live human rulings, design insights, and runtime traps immediately.
4. \`proposals_submit\` stages authored canonical-doc diffs for human ratification in the Inbox — never edit \`wiki/\` directly.

Each vault keeps its own boundary: a walled-garden workspace returns only its own knowledge, while \`inherits\`/\`peers\` links allow read-only upstream and sibling traversal.`;

/** One live stdio session bound to a server. */
export interface McpConnection {
  /** Resolves when the input stream ends or the connection is closed. */
  readonly done: Promise<void>;
  /** Stops reading, aborts in-flight requests, and detaches every listener (idempotent). */
  close(): Promise<void>;
}

/** A running WikiWiz MCP server (one workspace, one session identity per call). */
export interface WikiWizMcpServer {
  readonly serverInfo: McpImplementationInfo;
  readonly capabilities: McpServerCapabilities;
  /** Canonical vault root this server serves, or `null` in vault-less mode. */
  readonly workspacePath: string | null;
  /** Workspace resolution detail (`option` / `env` / `cwd` / `registry`). */
  readonly workspace: McpWorkspaceResolution;
  /** Fallback session identity used when a call supplies neither `_meta` nor `WIKIWIZ_SESSION_ID`. */
  readonly sessionId: string;
  /** Host-neutral LLM adapter (reserved for Phase 2 synthesis surfaces; the 7 tools are deterministic). */
  readonly llm: WikiWizLlmAdapter;
  /** Handles one already-parsed JSON-RPC message; returns the frame owed, or `null`. */
  dispatch(raw: unknown): Promise<JsonRpcResponse | null>;
  /** Parses and dispatches one newline-delimited frame. */
  handleLine(line: string): Promise<JsonRpcResponse | null>;
  /** Binds this server to a `Readable`/`Writable` pair (MCP stdio framing). */
  connect(input: Readable, output: Writable): McpConnection;
  /** Aborts in-flight requests and releases every sidecar handle (idempotent). */
  close(): Promise<void>;
}

/**
 * Dependency-injection seam for {@link createWikiWizMcpServer} (offline tests and alternative
 * hosts). Mirrors the runtime's own `HostToolDependencies` pattern: production callers pass only
 * `WikiWizMcpServerOptions`.
 */
export interface WikiWizMcpServerDependencies {
  /** Override the published tool definitions (defaults to the runtime's locked 7). */
  readonly toolDefinitions?: readonly WikiWizToolDefinition<any, any>[];
  /** Override the guardrail ledger (defaults to a workspace-bound SQLite-backed ledger). */
  readonly ledger?: SessionGuardrailLedger;
  /** Environment override (`WIKIWIZ_WORKSPACE`, `WIKIWIZ_SESSION_ID`). */
  readonly env?: NodeJS.ProcessEnv;
  /** `cwd` override for workspace discovery. */
  readonly cwd?: string;
  /** Fixed server session id (defaults to a generated one). */
  readonly serverSessionId?: string;
  /** Clock/nonce injection for the generated session id (deterministic tests). */
  readonly now?: () => number;
  readonly nonce?: () => number;
  /** Optional `roots/list` override for `dispatch()`-only offline tests without a stream connection. */
  readonly requestRoots?: () => Promise<readonly McpRootDescriptor[]>;
  /** Bounded timeout in ms for server-to-client `roots/list` requests (defaults to `2500`). */
  readonly rootsTimeoutMs?: number;
}

/** Maps a runtime RPC error code onto the closest JSON-RPC 2.0 code. */
function mapHostErrorCode(code: WikiWizHostError["code"]): number {
  switch (code) {
    case "BAD_REQUEST":
    case "VALIDATION_ERROR":
    case "NOT_FOUND":
      return MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS;
    case "UNKNOWN_METHOD":
      return MCP_JSONRPC_ERROR_CODES.METHOD_NOT_FOUND;
    default:
      return MCP_JSONRPC_ERROR_CODES.INTERNAL_ERROR;
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : "unknown failure";
}

function resolveClientIdentity(
  clientInfo: McpImplementationInfo | undefined,
  uiAppsActive: boolean,
): {
  readonly harness: PreToolUseHarness;
  readonly hostLabel: string;
  readonly isClaudeDesktop: boolean;
} {
  const rawName = typeof clientInfo?.name === "string" ? clientInfo.name.trim() : "";
  const lower = rawName.toLowerCase();

  const isClaudeDesktop =
    lower === "claude-ai" ||
    lower.startsWith("local-agent-mode") ||
    lower.includes("claude-desktop") ||
    lower.includes("claude desktop");

  let harness: PreToolUseHarness;
  if (lower.includes("antigravity")) {
    harness = "antigravity";
  } else if (isClaudeDesktop || lower.includes("claude")) {
    harness = "claude-code";
  } else if (lower.includes("cursor")) {
    harness = "cursor";
  } else if (lower.includes("codex")) {
    harness = "codex";
  } else if (lower.includes("windsurf")) {
    harness = "windsurf";
  } else if (
    lower.includes("vscode") ||
    lower.includes("vs code") ||
    lower.includes("visual studio code")
  ) {
    harness = "vscode";
  } else if (lower.includes("kiro")) {
    harness = "kiro";
  } else if (lower.includes("cline")) {
    harness = "cline";
  } else if (lower.includes("grok")) {
    harness = "grok-build";
  } else if (uiAppsActive && rawName.length === 0) {
    harness = "antigravity";
  } else {
    harness = "generic";
  }

  const hostLabel =
    harness === "antigravity"
      ? "Antigravity"
      : harness === "codex"
        ? "Codex"
        : isClaudeDesktop
          ? "Claude Desktop"
          : rawName.length > 0
            ? rawName
            : "MCP App Host";

  return { harness, hostLabel, isClaudeDesktop };
}

/**
 * Creates one WikiWiz MCP server.
 *
 * Construction is cheap and performs no I/O: the workspace is resolved (a few `stat` calls), the
 * tool catalog is built from the locked runtime registry, and the SQLite coverage handle opens
 * lazily on the first `wikiwiz_check` / `node_read`.
 */
export function createWikiWizMcpServer(
  options: WikiWizMcpServerOptions = {},
  dependencies: WikiWizMcpServerDependencies = {},
): WikiWizMcpServer {
  const env = dependencies.env ?? process.env;
  const workspace = resolveMcpWorkspace({
    ...(options.workspacePath !== undefined ? { workspacePath: options.workspacePath } : {}),
    ...(options.workspaceRegistryPath !== undefined
      ? { workspaceRegistryPath: options.workspaceRegistryPath }
      : {}),
    env,
    ...(dependencies.cwd !== undefined ? { cwd: dependencies.cwd } : {}),
  });

  const serverSessionId =
    dependencies.serverSessionId ??
    createMcpServerSessionId({
      ...(dependencies.now !== undefined ? { now: dependencies.now() } : {}),
      ...(dependencies.nonce !== undefined ? { nonce: dependencies.nonce() } : {}),
    });

  const log = options.onLog ?? (() => {});

  // Distinguish a *vault-bound* server (`--workspace`, `WIKIWIZ_WORKSPACE`, or spawned inside a
  // repo `cwd`) from a *workspace-neutral global* server (`--workspace-registry` fallback when
  // spawned from `~/.gemini/config/plugins/wikiwiz/` or `$HOME`, `D015`).
  //
  // - Agent tools stay workspace-neutral when `workspace.source === "registry"` (`agentWorkspacePath = null`),
  //   so `initialize.instructions` emits `GLOBAL_MCP_INSTRUCTIONS`, `D012` boundary guards do not lock
  //   the global server to whichever repo was updated most recently, and each tool call resolves its
  //   own vault via `workspace_path`.
  // - The human MCP Apps UI Switcher (`wikiwiz_open`, `wikiwiz_ui_*`) keeps `workspace.workspacePath`
  //   as its default landing vault so opening WikiWiz in the sidebar immediately loads a registered repo.
  const agentWorkspacePath: string | null =
    workspace.source === "registry" ? null : workspace.workspacePath;

  const toolStorageOptions =
    options.workspaceRegistryPath !== undefined
      ? { registryPath: options.workspaceRegistryPath }
      : undefined;
  const defaultToolDeps = createDefaultHostToolDependencies(toolStorageOptions);

  // Canonicalize `managed-separate` project/worktree paths to their bound vault root before
  // opening the guardrail coverage ledger (`D008`, `D012`, `D018`), matching `resolveHookVaultRoot`
  // without climbing to unrelated ancestor vaults.
  const resolveLedgerWorkspaceRoot = (targetWorkspacePath: string): string => {
    try {
      const location = defaultToolDeps.resolveVaultLocation?.(targetWorkspacePath);
      if (
        location !== undefined &&
        location.mode === "managed-separate" &&
        hasWikiWizManifest(location.vaultRoot)
      ) {
        return location.vaultRoot;
      }
    } catch {
      // Fall through so unreadable/non-vault paths degrade cleanly without breaking tool calls.
    }
    return targetWorkspacePath;
  };

  // Durable per-workspace ledgers: every `wikiwiz_check` / `node_read` writes coverage into *that
  // target vault's* `.wikiwiz/telemetry.sqlite` (`session:active` + session key) so sibling
  // `wikiwiz hook pre-tool-use` subprocesses unlock in every repository served by a global server (`D012`, `D015`).
  let ledgerRegistry: McpSessionLedgerRegistry | null = null;
  let defaultLedger: SessionGuardrailLedger;
  if (dependencies.ledger !== undefined) {
    defaultLedger = dependencies.ledger;
  } else {
    ledgerRegistry = createMultiWorkspaceMcpSessionLedgerRegistry();
    defaultLedger =
      agentWorkspacePath !== null
        ? ledgerRegistry.getLedger(resolveLedgerWorkspaceRoot(agentWorkspacePath))
        : getDefaultSessionGuardrailLedger();
  }

  const openedRecentChangesStores = new Set<{ close?(): void }>();
  const resolveRecentChangesStore = (targetWorkspacePath: string) => {
    const store = defaultToolDeps.resolveRecentChangesStore?.(targetWorkspacePath);
    if (store !== undefined) {
      openedRecentChangesStores.add(store);
    }
    return store;
  };

  const toolDependencies: HostToolDependencies = {
    openRuntime: defaultToolDeps.openRuntime,
    ledger: defaultLedger,
    ...(ledgerRegistry !== null
      ? {
          resolveLedger: (targetWorkspacePath: string) =>
            ledgerRegistry.getLedger(resolveLedgerWorkspaceRoot(targetWorkspacePath)),
        }
      : {}),
    resolveRecentChangesStore,
    ...(defaultToolDeps.resolveVaultLocation !== undefined
      ? { resolveVaultLocation: defaultToolDeps.resolveVaultLocation }
      : {}),
  };

  const definitions = dependencies.toolDefinitions ?? createWikiWizToolDefinitions(toolDependencies);
  const catalog: McpToolCatalog = describeMcpTools(definitions);
  const uiToolDescriptors = describeMcpUiTools();
  // Opt-in BYOK / local Ollama (`D014`, `WOS-107`): strictly inert (`createNoopLlmAdapter()`) with
  // zero network calls unless `WIKIWIZ_BYOK_ENABLED=1|true` is explicitly configured in the host env.
  const llm: WikiWizLlmAdapter = (() => {
    if (options.llm !== undefined) {
      return options.llm;
    }
    const byokConfig = readByokConfigFromEnv(
      env as Readonly<Record<string, string | undefined>>,
    );
    if (!byokConfig.enabled) {
      return createNoopLlmAdapter();
    }
    const adapter = createByokLlmAdapter({ config: byokConfig });
    return adapter.isAvailable() ? adapter : createNoopLlmAdapter();
  })();

  const hostAgentAdapter: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined) =
    options.hostAgentAdapter ??
    (() => {
      const spec = detectAvailableHostAgentCli({ env, includeStandardGuiBins: true });
      if (spec === null) {
        return undefined;
      }
      return createHostAgentCliAdapter({
        spec,
        env,
        ...(workspace.workspacePath !== null ? { cwd: workspace.workspacePath } : {}),
      });
    });

  const uiAppsMode: McpUiAppsMode =
    options.uiApps ?? parseMcpUiAppsModeEnv(env[WIKIWIZ_MCP_UI_APPS_ENV_VAR]) ?? "auto";
  let uiAppsActive = uiAppsMode === "always";
  const initialIdentity = resolveClientIdentity(undefined, uiAppsActive);
  let resolvedHarness: PreToolUseHarness = initialIdentity.harness;
  let resolvedHostLabel = initialIdentity.hostLabel;
  let isClaudeDesktopClient = initialIdentity.isClaudeDesktop;
  let clientSupportsRoots = false;
  let cachedMcpRoots: readonly McpRootDescriptor[] | null = null;
  const recentWorkspacePaths: string[] = [];
  let nextServerRequestSeq = 1;

  function recordRecentWorkspacePath(candidate: unknown): void {
    if (typeof candidate !== "string") {
      return;
    }
    const trimmed = candidate.trim();
    if (trimmed.length === 0) {
      return;
    }
    const resolved = path.resolve(trimmed);
    const existingIdx = recentWorkspacePaths.indexOf(resolved);
    if (existingIdx >= 0) {
      recentWorkspacePaths.splice(existingIdx, 1);
    }
    recentWorkspacePaths.unshift(resolved);
    if (recentWorkspacePaths.length > 16) {
      recentWorkspacePaths.length = 16;
    }
  }

  interface PendingClientRequest {
    resolve(result: unknown): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout> | undefined;
  }
  const pendingClientRequests = new Map<string, PendingClientRequest>();
  const clientWriters: Array<(message: JsonRpcMessage) => boolean> = [];

  async function requestClient(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    timeoutMs = dependencies.rootsTimeoutMs ?? 2_500,
  ): Promise<unknown> {
    const writer = clientWriters[clientWriters.length - 1];
    if (writer === undefined) {
      throw new Error(`No active MCP client stream for "${method}"`);
    }
    const id = `wikiwiz-srv-${nextServerRequestSeq++}`;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingClientRequests.delete(id);
        reject(new Error(`MCP client request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof timer === "object" && timer !== null && "unref" in timer) {
        (timer as { unref(): void }).unref();
      }
      pendingClientRequests.set(id, { resolve, reject, timer });
      const sent = writer({
        jsonrpc: "2.0",
        id,
        method,
        params,
      });
      if (!sent) {
        pendingClientRequests.delete(id);
        clearTimeout(timer);
        reject(new Error(`Failed to send MCP client request "${method}"`));
      }
    });
  }

  async function resolveMcpRootFolders(): Promise<readonly string[]> {
    if (cachedMcpRoots === null) {
      if (dependencies.requestRoots !== undefined) {
        try {
          const roots = await dependencies.requestRoots();
          cachedMcpRoots = Array.isArray(roots) ? roots : [];
        } catch {
          return [];
        }
      } else if (clientSupportsRoots && clientWriters.length > 0) {
        try {
          const result = (await requestClient(MCP_ROOTS_LIST_METHOD, {})) as {
            readonly roots?: unknown;
          } | null;
          cachedMcpRoots = Array.isArray(result?.roots)
            ? (result.roots as readonly McpRootDescriptor[])
            : [];
        } catch {
          return [];
        }
      } else {
        return [];
      }
    }
    return mcpRootsToFolderCandidates(cachedMcpRoots);
  }

  /** Lazily-opened 46-method host RPC service backing `wikiwiz_ui_query` / `wikiwiz_ui_mutate`. */
  let uiHostService: WikiWizHostServiceHandle | null = null;
  function getUiHostService(): WikiWizHostServiceHandle {
    if (uiHostService !== null) {
      return uiHostService;
    }
    const defaultWorkspacePath = workspace.workspacePath ?? workspace.requestedPath;
    const registryPath = options.workspaceRegistryPath;
    uiHostService = createWikiWizHostService({
      defaultWorkspacePath,
      env,
      ...(registryPath !== undefined
        ? {
            workspaceRegistryPath: registryPath,
            additionalWorkspacePaths: () =>
              readWorkspaceRegistry(registryPath).registry.workspaces.map(
                (entry) => entry.workspacePath,
              ),
          }
        : {}),
      llm,
      hostAgentAdapter,
      harness: resolvedHarness,
      host: () => ({
        hostId: resolvedHarness,
        hostLabel: resolvedHostLabel,
        hostBuiltinAvailable: llm.isAvailable(),
        supportsCodingAgentHandoff: uiAppsActive,
      }),
      openFolders: async () => {
        const roots = await resolveMcpRootFolders();
        return mergeOpenFolderCandidates(roots, recentWorkspacePaths);
      },
      supportsNativePicker:
        options.supportsNativePicker ??
        (options.pickFolder !== undefined ? true : () => isLocalDesktopPickerSupported(env)),
      pickFolder:
        options.pickFolder ??
        ((pickParams, signal) =>
          pickLocalDesktopFolder({
            ...(pickParams?.title !== undefined ? { title: pickParams.title } : {}),
            ...(pickParams?.defaultPath !== undefined
              ? { defaultPath: pickParams.defaultPath }
              : {}),
            env,
            ...(signal !== undefined ? { signal } : {}),
          })),
      ...(options.matchedBackupSlugResolver !== undefined
        ? { matchedBackupSlugResolver: options.matchedBackupSlugResolver }
        : {}),
      updateCheck: {
        defaultHostChannel: uiAppsActive && resolvedHarness === "antigravity" ? "antigravity" : "cli",
      },
      ...(options.autoSweep !== undefined ? { autoSweep: options.autoSweep } : {}),
    });
    if (agentAutoSweep !== null && !insideAgentAutoSweepRun) {
      agentAutoSweep.close();
      agentAutoSweep = null;
    }
    return uiHostService;
  }

  // Layer A MCP-session auto-sweep (`D023` §6): ensures hookless MCP clients (e.g., Claude
  // Desktop, Grok Build CLI) and sessions that never open the MCP App UI still trigger debounced
  // idle & on-open automatic sweeps when `autoReviewFinishedChats === true`.
  let agentAutoSweep: AutoSweepCoordinator | null = null;
  let insideAgentAutoSweepRun = false;
  if (options.autoSweep?.enabled === true) {
    const mcpHomeDir =
      options.workspaceRegistryPath !== undefined
        ? path.dirname(path.resolve(options.workspaceRegistryPath))
        : undefined;
    const globalAiStore = createGlobalAiSettingsStore({
      ...(mcpHomeDir !== undefined ? { homeDir: mcpHomeDir } : {}),
      env,
    });
    agentAutoSweep = createAutoSweepCoordinator({
      options: options.autoSweep,
      env,
      ...(mcpHomeDir !== undefined ? { homeDir: mcpHomeDir } : {}),
      ...(options.workspaceRegistryPath !== undefined
        ? { registryPath: options.workspaceRegistryPath }
        : {}),
      isAutoReviewEnabled: () => globalAiStore.isAutoReviewEnabled(),
      runSweep: async (targetWorkspacePath, sweepSignal) => {
        insideAgentAutoSweepRun = true;
        try {
          await getUiHostService().service["metabolism.runNow"](
            { workspacePath: targetWorkspacePath },
            { signal: sweepSignal },
          );
        } finally {
          insideAgentAutoSweepRun = false;
          if (uiHostService !== null && agentAutoSweep !== null) {
            agentAutoSweep.close();
            agentAutoSweep = null;
          }
        }
      },
    });
    if (workspace.workspacePath !== null) {
      agentAutoSweep.scheduleOnOpen(workspace.workspacePath);
    }
  }

  function notifyMcpSweepActivity(candidateWorkspace: unknown): void {
    const target =
      typeof candidateWorkspace === "string" && candidateWorkspace.trim().length > 0
        ? candidateWorkspace.trim()
        : (agentWorkspacePath ?? workspace.workspacePath);
    if (target === null || target.length === 0) {
      return;
    }
    if (uiHostService !== null) {
      uiHostService.notifySweepActivity?.(target);
      return;
    }
    agentAutoSweep?.notifyActivity(target);
  }

  const serverInfo: McpImplementationInfo = {
    name: options.serverName ?? WIKIWIZ_MCP_SERVER_NAME,
    title: options.serverTitle ?? WIKIWIZ_MCP_SERVER_TITLE,
    description: options.serverDescription ?? WIKIWIZ_MCP_SERVER_DESCRIPTION,
    version: options.serverVersion ?? WIKIWIZ_MCP_SERVER_VERSION,
    icons: WIKIWIZ_MCP_MONOCHROME_ICONS,
  };
  const capabilities: McpServerCapabilities = { tools: {}, prompts: {}, resources: {} };

  /** Session identity declared during `initialize` (`params._meta.sessionId`), if any. */
  let initializeSessionId: string | undefined;
  const inFlight = new Map<string, AbortController>();
  const connections = new Set<McpConnection>();
  let closed = false;

  function resolveSessionId(metaSessionId: unknown): string {
    return resolveMcpSessionId({
      metaSessionId,
      initializeSessionId,
      env,
      optionSessionId: options.sessionId,
      serverSessionId,
    });
  }

  /**
   * Reads the Turn-1 map for this server's workspace, iff it is a vault.
   *
   * Deliberately **not** memoized: `prompts/get` promises the *live* map, so a capture staged
   * mid-session must appear the next time a client pulls it (`D007` pull-first freshness).
   */
  function provideTripwire(): McpTripwireMap | null {
    return agentWorkspacePath === null
      ? null
      : readMcpTripwireMap(agentWorkspacePath);
  }

  /**
   * The `initialize` instructions for this server.
   *
   * A vault-bound server injects the live Turn-1 map; a workspace-neutral global server explains the
   * global contract instead (`D015`), so no other project's guardrails leak into the conversation.
   */
  function provideInstructions(): string {
    const map = provideTripwire();
    if (map !== null) {
      return map.text;
    }
    if (isClaudeDesktopClient && uiAppsActive) {
      return `${GLOBAL_MCP_INSTRUCTIONS}\n\nClaude Desktop UI: \`wikiwiz_open\` (\`{}\`, \`{ "target": "home" }\`, or \`{ "target": "inbox" }\`, no \`workspace_path\` required) opens the interactive WikiWiz UI right in the conversation, which is the clearest way to help a user browse docs, review Inbox drafts, or explore what WikiWiz can do during a walkthrough/tour (and right after staging pending Inbox drafts via \`proposals_submit\` / \`wikiwiz_capture\`). Because Claude Desktop does not give local MCP apps a permanent left-sidebar icon, pinning a dedicated WikiWiz chat (\`··· → Pin\`) is the most practical way for users to keep WikiWiz 1-click away in their sidebar (alongside expanding the card for side-panel/fullscreen view and reopening it anytime via "Open WikiWiz" or \`+ → Plugins → Open WikiWiz\`). WikiWiz is designed to fit into ordinary conversation rather than manual tool commands: Claude can call search, check, capture, and proposal tools proactively during normal work (while Claude Code and IDE hosts also attach lifecycle hooks), so users rarely need to name specific tools or draft types.`;
    }
    return GLOBAL_MCP_INSTRUCTIONS;
  }

  /** `D012` gate applied to every agent-tool `workspace_path` override. */
  const authorizeWorkspacePath = createAgentWorkspaceGuard({
    activeWorkspacePath: agentWorkspacePath,
    cwd: dependencies.cwd,
    ...(options.workspaceRegistryPath !== undefined
      ? { registryPath: options.workspaceRegistryPath }
      : {}),
  });

  function requireLive(): void {
    if (closed) {
      throw internalError("this WikiWiz MCP server has been closed");
    }
  }

  function buildContext(meta: unknown, signal: AbortSignal): WikiWizToolCallContext {
    const sessionId = resolveSessionId(readMetaSessionId(meta));
    return {
      signal,
      sessionId,
      ...(agentWorkspacePath !== null ? { workspacePath: agentWorkspacePath } : {}),
      harness: resolvedHarness,
      producerId: `mcp:${serverSessionId}`,
    };
  }

  function handleInitialize(params: Readonly<Record<string, unknown>>): McpInitializeResult {
    const init = params as unknown as McpInitializeParams;
    const declared = readMetaSessionId(init._meta);
    if (declared !== undefined) {
      initializeSessionId = declared;
    }
    const requestedVersion = init.protocolVersion;
    if (requestedVersion !== undefined && typeof requestedVersion !== "string") {
      throw invalidParams(`"protocolVersion" must be a string when present`);
    }
    if (typeof requestedVersion === "string" && requestedVersion.trim().length > 0) {
      log(
        "debug",
        `initialize: client requested protocol ${requestedVersion}; supported [${MCP_SUPPORTED_PROTOCOL_VERSIONS.join(", ")}]`,
      );
    }
    uiAppsActive = resolveMcpUiAppsEnabled(uiAppsMode, init.capabilities);
    const identity = resolveClientIdentity(init.clientInfo, uiAppsActive);
    resolvedHarness = identity.harness;
    resolvedHostLabel = identity.hostLabel;
    isClaudeDesktopClient = identity.isClaudeDesktop;
    if (uiHostService !== null) {
      try {
        uiHostService.close();
      } catch {
        // Ignore close error on re-initialize.
      }
      uiHostService = null;
    }
    clientSupportsRoots = clientSupportsMcpRoots(init.capabilities);
    cachedMcpRoots = null;
    const negotiatedCapabilities: McpServerCapabilities = uiAppsActive
      ? {
          ...capabilities,
          extensions: {
            [MCP_APP_EXTENSION_ID]: {
              mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE],
            },
          },
        }
      : capabilities;
    return {
      protocolVersion: negotiateMcpProtocolVersion(requestedVersion),
      capabilities: negotiatedCapabilities,
      serverInfo,
      instructions: provideInstructions(),
    };
  }

  async function route(
    method: string,
    params: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<unknown> {
    switch (method) {
      case "initialize":
        return handleInitialize(params);
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: uiAppsActive
            ? [...catalog.descriptors, ...uiToolDescriptors]
            : [...catalog.descriptors],
        };
      case "tools/call": {
        const meta = params["_meta"];
        const requestedName = typeof params["name"] === "string" ? params["name"].trim() : "";
        const rawArgs = params["arguments"];
        const argsRecord =
          typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
            ? (rawArgs as Readonly<Record<string, unknown>>)
            : null;
        if (uiAppsActive && isMcpUiToolName(requestedName)) {
          const result = await callMcpUiTool({
            name: requestedName,
            rawArguments: params["arguments"],
            defaultWorkspacePath: workspace.workspacePath,
            getService: () => getUiHostService().service,
            resolveZeroWorkspace:
              workspace.workspacePath === null &&
              isNonProjectDirectory(workspace.requestedPath, env)
                ? async () => {
                    const roots = await resolveMcpRootFolders();
                    const validRoot = roots.find(
                      (candidate) => !isNonProjectDirectory(candidate, env),
                    );
                    if (validRoot !== undefined) {
                      return { zeroWorkspace: false, fallbackWorkspacePath: validRoot };
                    }
                    return { zeroWorkspace: true };
                  }
                : undefined,
            signal,
            claudeDesktopOrientation: isClaudeDesktopClient && uiAppsActive,
          });
          if (argsRecord !== null) {
            if (requestedName === WIKIWIZ_MCP_OPEN_TOOL_NAME) {
              recordRecentWorkspacePath(argsRecord["workspace_path"]);
            } else if (
              typeof argsRecord["params"] === "object" &&
              argsRecord["params"] !== null &&
              !Array.isArray(argsRecord["params"])
            ) {
              const rpcResponse = (
                result.structuredContent as
                  | { readonly response?: { readonly ok?: unknown } }
                  | undefined
              )?.response;
              if (rpcResponse?.ok === true) {
                recordRecentWorkspacePath(
                  (argsRecord["params"] as Readonly<Record<string, unknown>>)["workspacePath"],
                );
              }
            }
          }
          return result;
        }
        const result = await callMcpTool(catalog, params, buildContext(meta, signal), {
          authorizeWorkspacePath,
          proactiveInboxHint: isClaudeDesktopClient && uiAppsActive,
          uiAppsActive,
        });
        if (argsRecord !== null) {
          recordRecentWorkspacePath(argsRecord["workspace_path"]);
        }
        notifyMcpSweepActivity(argsRecord?.["workspace_path"]);
        return result;
      }
      case "prompts/list":
        return { prompts: [...listMcpPrompts({ includeUiApps: uiAppsActive })] };
      case "prompts/get":
        return getMcpPrompt(params["name"], provideTripwire);
      case "resources/list":
        return { resources: [...listMcpResources({ includeUiApps: uiAppsActive })] };
      case "resources/templates/list":
        return { resourceTemplates: [...listMcpResourceTemplates()] };
      case "resources/read": {
        const meta = params["_meta"];
        return readMcpResource(params["uri"], definitions, buildContext(meta, signal), {
          ...(options.appBundleJs !== undefined ? { appBundleJs: options.appBundleJs } : {}),
        });
      }
      default:
        throw methodNotFound(method);
    }
  }

  async function handleRequest(
    id: JsonRpcId,
    method: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<JsonRpcResponse | null> {
    const controller = new AbortController();
    const key = String(id);
    inFlight.set(key, controller);
    try {
      const result = await route(method, params, controller.signal);
      if (controller.signal.aborted) {
        log("debug", `request ${key} finished after cancellation; suppressing its response`);
        return null;
      }
      return createJsonRpcSuccess(id, result);
    } catch (error) {
      if (controller.signal.aborted) {
        log("debug", `request ${key} aborted: ${describeError(error)}`);
        return null;
      }
      if (error instanceof McpJsonRpcError) {
        return createJsonRpcError(id, error.code, error.message, error.data);
      }
      if (error instanceof WikiWizHostError) {
        return createJsonRpcError(id, mapHostErrorCode(error.code), error.message, {
          code: error.code,
          ...(error.details !== undefined ? { details: error.details } : {}),
        });
      }
      log("error", `${method} failed: ${describeError(error)}`);
      return createJsonRpcError(
        id,
        MCP_JSONRPC_ERROR_CODES.INTERNAL_ERROR,
        `Internal error: ${describeError(error)}`,
      );
    } finally {
      inFlight.delete(key);
    }
  }

  function handleNotification(
    method: string,
    params: Readonly<Record<string, unknown>>,
  ): void {
    switch (method) {
      case "notifications/initialized":
        log("debug", "client reported initialized");
        return;
      case MCP_ROOTS_LIST_CHANGED_NOTIFICATION:
        cachedMcpRoots = null;
        log("debug", "client reported roots/list_changed; cleared cached roots");
        return;
      case "notifications/cancelled": {
        const requestId = params["requestId"];
        if (requestId === undefined) {
          return;
        }
        const controller = inFlight.get(String(requestId));
        if (controller === undefined) {
          log("debug", `cancel for unknown/complete request ${String(requestId)}`);
          return;
        }
        log("debug", `cancelling request ${String(requestId)}`);
        controller.abort(
          new McpJsonRpcError(MCP_REQUEST_CANCELLED_CODE, "Request cancelled by the client"),
        );
        return;
      }
      default:
        // MCP forbids responding to a notification; an unknown one is silently ignored.
        log("debug", `ignoring unknown notification ${method}`);
    }
  }

  async function dispatch(raw: unknown): Promise<JsonRpcResponse | null> {
    requireLive();
    const envelope = classifyJsonRpcEnvelope(raw);
    switch (envelope.kind) {
      case "invalid":
        return createJsonRpcError(
          envelope.id,
          MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST,
          `Invalid Request: ${envelope.detail}`,
        );
      case "response": {
        const record = raw as {
          readonly id?: unknown;
          readonly result?: unknown;
          readonly error?: { readonly message?: unknown };
        };
        const idKey = record.id !== undefined && record.id !== null ? String(record.id) : "";
        const pending = pendingClientRequests.get(idKey);
        if (pending === undefined) {
          log("debug", "ignoring an unsolicited JSON-RPC response from the client");
          return null;
        }
        pendingClientRequests.delete(idKey);
        if (pending.timer !== undefined) {
          clearTimeout(pending.timer);
        }
        if ("error" in record && record.error !== undefined) {
          const message =
            typeof record.error?.message === "string"
              ? record.error.message
              : "MCP client returned an error";
          pending.reject(new Error(message));
        } else {
          pending.resolve(record.result);
        }
        return null;
      }
      case "notification":
        handleNotification(envelope.method, envelope.params as Readonly<Record<string, unknown>>);
        return null;
      case "request":
        return handleRequest(
          envelope.request.id,
          envelope.request.method,
          (envelope.request.params ?? {}) as Readonly<Record<string, unknown>>,
        );
      default:
        return createJsonRpcError(
          null,
          MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST,
          "Invalid Request: unrecognized envelope",
        );
    }
  }

  async function handleLine(line: string): Promise<JsonRpcResponse | null> {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = parseJsonRpcLine(trimmed);
    } catch (error) {
      if (error instanceof McpJsonRpcError) {
        return createJsonRpcError(null, error.code, error.message);
      }
      throw error;
    }
    return dispatch(parsed);
  }

  function connect(input: Readable, output: Writable): McpConnection {
    let settled = false;
    let resolveDone: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    /** Dispatches started by this connection; `done` waits for them so no reply is truncated. */
    const pending = new Set<Promise<void>>();

    const reader = createInterface({ input, crlfDelay: Infinity, terminal: false });

    const writeFrame = (frame: JsonRpcResponse | null): void => {
      if (frame === null || settled) {
        return;
      }
      const encoded = encodeJsonRpcFrame(frame);
      if (encoded === null) {
        // A frame that cannot be serialized is a bug in *our* payload; answer with primitives only.
        const fallback = encodeJsonRpcFrame(
          createJsonRpcError(
            typeof frame === "object" && "id" in frame ? (frame.id as JsonRpcId) : null,
            MCP_JSONRPC_ERROR_CODES.INTERNAL_ERROR,
            "Internal error: response could not be serialized",
          ),
        );
        if (fallback !== null) {
          output.write(fallback);
        }
        return;
      }
      output.write(encoded);
    };

    const writeClientMessage = (message: JsonRpcMessage): boolean => {
      if (settled) {
        return false;
      }
      const encoded = encodeJsonRpcMessage(message);
      if (encoded === null) {
        return false;
      }
      output.write(encoded);
      return true;
    };
    clientWriters.push(writeClientMessage);

    const removeWriter = (): void => {
      const idx = clientWriters.indexOf(writeClientMessage);
      if (idx >= 0) {
        clientWriters.splice(idx, 1);
      }
    };

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      removeWriter();
      resolveDone();
    };

    reader.on("line", (line: string) => {
      const task: Promise<void> = handleLine(line)
        .then(writeFrame)
        .catch((error: unknown) => {
          log("error", `dispatch failure: ${describeError(error)}`);
          writeFrame(
            createJsonRpcError(
              null,
              MCP_JSONRPC_ERROR_CODES.INTERNAL_ERROR,
              `Internal error: ${describeError(error)}`,
            ),
          );
        })
        .finally(() => {
          pending.delete(task);
        });
      pending.add(task);
    });

    // EOF is a *graceful* shutdown: every request already read from the stream is still owed its
    // response frame, so `done` resolves only after the in-flight set drains.
    reader.on("close", () => {
      void Promise.allSettled([...pending]).then(finish);
    });

    // A broken pipe / revoked stdin must end the connection, never throw out of the event loop.
    input.on("error", (error: Error) => {
      log("error", `input stream error: ${error.message}`);
      void connection.close();
    });

    const connection: McpConnection = {
      done,
      async close(): Promise<void> {
        if (settled) {
          return;
        }
        settled = true;
        removeWriter();
        try {
          reader.close();
        } catch {
          // Already closed.
        }
        input.removeAllListeners("error");
        connections.delete(connection);
        resolveDone();
      },
    };
    connections.add(connection);
    return connection;
  }

  async function close(): Promise<void> {
    if (closed) {
      return;
    }
    closed = true;
    for (const controller of inFlight.values()) {
      controller.abort(new McpJsonRpcError(MCP_REQUEST_CANCELLED_CODE, "Server closing"));
    }
    inFlight.clear();
    for (const [idKey, pending] of [...pendingClientRequests.entries()]) {
      pendingClientRequests.delete(idKey);
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
      }
      pending.reject(new Error("MCP server closed before client response"));
    }
    for (const connection of [...connections]) {
      await connection.close();
    }
    try {
      agentAutoSweep?.close();
    } catch (error) {
      log("warn", `failed to close MCP auto-sweep coordinator: ${describeError(error)}`);
    }
    try {
      uiHostService?.close();
    } catch (error) {
      log("warn", `failed to close the MCP App UI host service: ${describeError(error)}`);
    }
    for (const store of openedRecentChangesStores) {
      try {
        store.close?.();
      } catch (error) {
        log("warn", `failed to close recent_changes store: ${describeError(error)}`);
      }
    }
    openedRecentChangesStores.clear();
    try {
      ledgerRegistry?.closeAll();
    } catch (error) {
      log("warn", `failed to close the guardrail ledger: ${describeError(error)}`);
    }
  }

  return {
    serverInfo,
    capabilities,
    workspacePath: agentWorkspacePath,
    workspace,
    sessionId: resolveSessionId(undefined),
    llm,
    dispatch,
    handleLine,
    connect,
    close,
  };
}
