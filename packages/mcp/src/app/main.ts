/**
 * SEP-1865 MCP Apps Browser Guest Entry (`D013`, `WOS-96`).
 *
 * Compiled into a single self-contained IIFE (`dist/mcp-app.js`) by `scripts/build-mcp-app.mjs`
 * and inlined into `ui://wikiwiz/workspace` (`text/html;profile=mcp-app`). Runs inside a sandboxed
 * cross-origin iframe under `default-src 'none'; script-src 'self' 'unsafe-inline'; connect-src 'none'`:
 *
 * - zero `node:*` built-ins and zero network primitives (`fetch`, `XMLHttpRequest`, `WebSocket`),
 * - mounts the shared `@wikiwiz/ui` `WikiWebShell` via `mountStandaloneWikiWeb` (`@wikiwiz/ui/standalone/*`),
 * - speaks `SEP-1865` JSON-RPC 2.0 over `window.parent.postMessage` (`ui/initialize` ->
 *   `ui/notifications/initialized`, `ui/notifications/host-context-changed`, `ui/open-link`,
 *   `ui/notifications/size-changed`, and `tools/call` to `wikiwiz_ui_query` / `wikiwiz_ui_mutate`).
 *
 * Every host/DOM seam is injectable so `node --test` drives the full handshake, theme updates,
 * navigation notifications, and live RPC round trips offline without a browser.
 */

import {
  UPDATE_APPLY_METHOD,
  UPDATE_APPLY_RPC_TIMEOUT_MS,
} from "@wikiwiz/runtime/contracts";
import { createWikiWizRpcClient } from "@wikiwiz/ui";
import type {
  AiHandoffActionParams,
  AiHandoffActionResult,
  StandaloneMountHandle,
  WikiWebColorScheme,
  WikiWebShellHostAdapter,
  WikiWizCanvasMode,
  WikiWizRpcCallOptions,
  WikiWizRpcClient,
  WikiWizRpcErrorPayload,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizRpcTransport,
  WikiWizSpineTarget,
} from "@wikiwiz/ui";
import { mountStandaloneWikiWeb } from "@wikiwiz/ui/standalone-dom";
import { requestOpenSearch } from "@wikiwiz/ui/shell";

import {
  ANTIGRAVITY_MESSAGE_META_KEY,
  JSONRPC_VERSION,
  MCP_APP_PROTOCOL_VERSION,
  WIKIWIZ_MCP_APP_BOOT_ID,
  WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE,
  WIKIWIZ_MCP_APP_MAX_IN_FLIGHT_CALLS,
  WIKIWIZ_MCP_APP_ROOT_ID,
  WIKIWIZ_MCP_SERVER_VERSION,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  isReadOnlyWikiWizRpcMethod,
} from "../contracts.js";

export const DEFAULT_MCP_APP_HANDSHAKE_TIMEOUT_MS = 15_000 as const;
export const DEFAULT_MCP_APP_RPC_TIMEOUT_MS = 30_000 as const;
export const DEFAULT_MCP_APP_BOOT_REVEAL_TIMEOUT_MS = 180 as const;

export interface McpAppPostMessageTarget {
  postMessage(message: unknown, targetOrigin?: string): void;
}

export interface McpAppMessageEventLike {
  readonly data?: unknown;
  readonly source?: unknown;
}

export interface McpAppEventWindowLike {
  readonly innerWidth?: number;
  addEventListener?(type: string, listener: (event: McpAppMessageEventLike) => void): void;
  removeEventListener?(type: string, listener: (event: McpAppMessageEventLike) => void): void;
  requestAnimationFrame?(callback: () => void): number;
}

export interface McpUiHostContextLike {
  readonly theme?: "light" | "dark" | string;
  readonly displayMode?: "inline" | "fullscreen" | "pip" | string;
  readonly locale?: string;
  readonly styles?: {
    readonly variables?: Readonly<Record<string, string | undefined>>;
    readonly css?: {
      readonly fonts?: string;
    };
  };
  readonly containerDimensions?: {
    readonly width?: number;
    readonly maxWidth?: number;
    readonly height?: number;
    readonly maxHeight?: number;
  };
  readonly [key: string]: unknown;
}

export interface McpUiHostCapabilitiesLike {
  readonly serverTools?: Readonly<Record<string, unknown>>;
  readonly openLinks?: Readonly<Record<string, unknown>>;
  readonly message?: Readonly<Record<string, unknown>>;
  readonly updateModelContext?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

export interface MountWikiWizMcpAppOptions {
  readonly document?: Document;
  readonly eventWindow?: McpAppEventWindowLike | null;
  readonly parentWindow?: McpAppPostMessageTarget | null;
  /** Expected `event.source` on inbound messages (`undefined` accepts synthetic test events). */
  readonly expectedSource?: unknown;
  readonly handshakeTimeoutMs?: number;
  readonly rpcTimeoutMs?: number;
  readonly maxConcurrentCalls?: number;
  readonly autoResize?: boolean;
}

export interface MountedWikiWizMcpApp {
  readonly handle: StandaloneMountHandle;
  readonly rpc: WikiWizRpcClient;
  readonly ready: Promise<void>;
  getHostCapabilities(): McpUiHostCapabilitiesLike | undefined;
  getHostContext(): McpUiHostContextLike | undefined;
  dispose(): void;
}

interface PendingHostRequest {
  resolve(result: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout> | undefined;
  detachAbort: (() => void) | undefined;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readColorScheme(documentRef: Document): WikiWebColorScheme {
  const raw =
    documentRef.documentElement.getAttribute(WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE) ??
    documentRef.body?.getAttribute(WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE);
  return raw === "light" || raw === "high-contrast" ? raw : "dark";
}

function applyThemeAndStyles(
  documentRef: Document,
  context: McpUiHostContextLike,
  onColorScheme: (scheme: WikiWebColorScheme) => void,
): void {
  if (context.theme === "light" || context.theme === "dark") {
    const scheme: WikiWebColorScheme = context.theme === "light" ? "light" : "dark";
    documentRef.documentElement.setAttribute("data-theme", scheme);
    documentRef.documentElement.setAttribute(WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE, scheme);
    if (documentRef.documentElement.style !== undefined) {
      documentRef.documentElement.style.colorScheme = scheme;
    }
    documentRef.body?.setAttribute(WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE, scheme);
    onColorScheme(scheme);
  }

  const variables = context.styles?.variables;
  if (isPlainRecord(variables) && documentRef.documentElement.style !== undefined) {
    for (const [key, value] of Object.entries(variables)) {
      if (key.startsWith("--") && typeof value === "string" && value.trim().length > 0) {
        documentRef.documentElement.style.setProperty(key, value);
      }
    }
  }

  const fontCss = context.styles?.css?.fonts;
  if (typeof fontCss === "string" && fontCss.trim().length > 0 && documentRef.head !== null) {
    const fontStyleId = "wikiwiz-mcp-host-fonts";
    let styleEl = documentRef.getElementById(fontStyleId) as HTMLStyleElement | null;
    if (styleEl === null) {
      styleEl = documentRef.createElement("style");
      styleEl.id = fontStyleId;
      documentRef.head.appendChild(styleEl);
    }
    styleEl.textContent = fontCss;
  }
}

interface ParsedOpenNavigation {
  readonly target?: WikiWizSpineTarget;
  readonly canvasMode?: WikiWizCanvasMode;
  readonly workspacePath?: string;
  readonly searchQuery?: string;
}

function parseNavigationRecord(raw: unknown): ParsedOpenNavigation | null {
  if (!isPlainRecord(raw)) {
    return null;
  }

  const rawWorkspace =
    typeof raw["workspacePath"] === "string"
      ? raw["workspacePath"].trim()
      : typeof raw["workspace_path"] === "string"
        ? raw["workspace_path"].trim()
        : "";
  const workspacePath = rawWorkspace.length > 0 ? rawWorkspace : undefined;

  const rawSearch =
    typeof raw["searchQuery"] === "string"
      ? raw["searchQuery"]
      : typeof raw["search_query"] === "string"
        ? raw["search_query"]
        : undefined;

  const rawMode =
    typeof raw["canvasMode"] === "string"
      ? raw["canvasMode"].trim()
      : typeof raw["mode"] === "string"
        ? raw["mode"].trim()
        : "";
  const canvasMode: WikiWizCanvasMode | undefined =
    rawMode === "read" || rawMode === "flow" ? rawMode : undefined;

  const rawNodeId =
    typeof raw["nodeId"] === "string"
      ? raw["nodeId"].trim()
      : typeof raw["node_id"] === "string"
        ? raw["node_id"].trim()
        : "";

  let target: WikiWizSpineTarget | undefined;
  const rawTarget = raw["target"];
  if (isPlainRecord(rawTarget)) {
    const kind = rawTarget["kind"];
    if (kind === "primer" || kind === "catchup") {
      target = { kind };
    } else if (kind === "doc" && typeof rawTarget["nodeId"] === "string" && rawTarget["nodeId"].trim().length > 0) {
      target = { kind: "doc", nodeId: rawTarget["nodeId"].trim() };
    }
  } else if (typeof rawTarget === "string") {
    const normalized = rawTarget.trim().toLowerCase();
    if (normalized === "home" || normalized === "primer") {
      target = { kind: "primer" };
    } else if (normalized === "inbox" || normalized === "catchup") {
      target = { kind: "catchup" };
    } else if (normalized === "doc" && rawNodeId.length > 0) {
      target = { kind: "doc", nodeId: rawNodeId };
    }
  } else if (rawNodeId.length > 0) {
    target = { kind: "doc", nodeId: rawNodeId };
  }

  if (
    target === undefined &&
    canvasMode === undefined &&
    workspacePath === undefined &&
    rawSearch === undefined
  ) {
    return null;
  }

  return {
    ...(target !== undefined ? { target } : {}),
    ...(canvasMode !== undefined ? { canvasMode } : {}),
    ...(workspacePath !== undefined ? { workspacePath } : {}),
    ...(rawSearch !== undefined ? { searchQuery: rawSearch } : {}),
  };
}

function unwrapRpcResponseFromToolResult(
  request: WikiWizRpcRequest,
  toolResult: unknown,
): WikiWizRpcResponse {
  if (isPlainRecord(toolResult)) {
    const structured = toolResult["structuredContent"];
    if (isPlainRecord(structured) && isPlainRecord(structured["response"])) {
      const response = structured["response"];
      if (typeof response["ok"] === "boolean") {
        return response as unknown as WikiWizRpcResponse;
      }
    }
    const content = toolResult["content"];
    if (Array.isArray(content)) {
      for (const block of content) {
        if (isPlainRecord(block) && block["type"] === "text" && typeof block["text"] === "string") {
          try {
            const parsed: unknown = JSON.parse(block["text"]);
            if (isPlainRecord(parsed) && typeof parsed["ok"] === "boolean") {
              return parsed as unknown as WikiWizRpcResponse;
            }
          } catch {
            // If `isError: true`, fall through to synthesize a readable error payload.
          }
        }
      }
      if (toolResult["isError"] === true) {
        const text = content
          .map((block) => (isPlainRecord(block) && typeof block["text"] === "string" ? block["text"] : ""))
          .filter((entry) => entry.length > 0)
          .join("\n");
        const error: WikiWizRpcErrorPayload = {
          code: "INTERNAL_ERROR",
          message: text.length > 0 ? text : `MCP App RPC "${request.method}" failed`,
        };
        return { id: request.id, ok: false, error };
      }
    }
  }

  return {
    id: request.id,
    ok: false,
    error: {
      code: "INTERNAL_ERROR",
      message: `MCP App RPC "${request.method}" returned an unrecognizable tool result`,
    },
  };
}

function removeBootPlaceholder(documentRef: Document): void {
  const boot = documentRef.getElementById(WIKIWIZ_MCP_APP_BOOT_ID);
  if (boot !== null && boot.parentNode !== null && typeof boot.parentNode.removeChild === "function") {
    try {
      boot.parentNode.removeChild(boot);
    } catch {
      // Cosmetic boot placeholder removal must never block mounting.
    }
  }
}

/**
 * Mounts `WikiWebShell` inside the MCP App document and runs the `SEP-1865` handshake.
 *
 * Returns `null` when the target root element or parent bridge is missing so sandboxed preload
 * edge cases fail quietly without uncaught exceptions.
 */
export function mountWikiWizMcpApp(
  options: MountWikiWizMcpAppOptions = {},
): MountedWikiWizMcpApp | null {
  const documentRef = options.document ?? resolveGlobalDocument();
  const root = documentRef?.getElementById(WIKIWIZ_MCP_APP_ROOT_ID) ?? null;
  if (documentRef === null || root === null) {
    return null;
  }

  const eventWindow =
    options.eventWindow !== undefined ? options.eventWindow : resolveGlobalWindow();
  const parentWindow =
    options.parentWindow !== undefined ? options.parentWindow : resolveParentWindow();
  if (parentWindow === null) {
    return null;
  }
  const expectedSource =
    options.expectedSource !== undefined ? options.expectedSource : parentWindow;

  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_MCP_APP_HANDSHAKE_TIMEOUT_MS;
  const rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_MCP_APP_RPC_TIMEOUT_MS;
  const maxConcurrent = Math.max(
    1,
    options.maxConcurrentCalls ?? WIKIWIZ_MCP_APP_MAX_IN_FLIGHT_CALLS,
  );

  let nextJsonRpcId = 1;
  let disposed = false;
  let initialized = false;
  let hostCapabilities: McpUiHostCapabilitiesLike | undefined;
  let hostContext: McpUiHostContextLike | undefined;
  let colorScheme: WikiWebColorScheme = readColorScheme(documentRef);
  let activeWorkspacePath: string | undefined;
  let cleanupAutoResize: (() => void) | undefined;

  const pendingRequests = new Map<string, PendingHostRequest>();
  let inFlightToolCalls = 0;
  const waitQueue: Array<() => void> = [];

  const acquireSlot = (): Promise<void> => {
    if (inFlightToolCalls < maxConcurrent) {
      inFlightToolCalls += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      waitQueue.push(() => {
        inFlightToolCalls += 1;
        resolve();
      });
    });
  };

  const releaseSlot = (): void => {
    inFlightToolCalls = Math.max(0, inFlightToolCalls - 1);
    const next = waitQueue.shift();
    if (next !== undefined) {
      next();
    }
  };

  const postFrame = (frame: Readonly<Record<string, unknown>>): void => {
    if (disposed) {
      return;
    }
    parentWindow.postMessage(frame, "*");
  };

  const sendNotification = (method: string, params?: Readonly<Record<string, unknown>>): void => {
    postFrame({
      jsonrpc: JSONRPC_VERSION,
      method,
      ...(params !== undefined ? { params } : {}),
    });
  };

  const sendHostRequest = (
    method: string,
    params: Readonly<Record<string, unknown>> | undefined,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    if (disposed) {
      return Promise.reject(new Error(`MCP App bridge disposed before "${method}"`));
    }
    if (signal?.aborted === true) {
      const abortErr = new Error(`MCP App request "${method}" was aborted`);
      abortErr.name = "AbortError";
      return Promise.reject(abortErr);
    }

    const requestId = `ww-mcp-${nextJsonRpcId++}`;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        entry.detachAbort?.();
        reject(new Error(`MCP App request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const onAbort = () => {
        const active = pendingRequests.get(requestId);
        if (!active) {
          return;
        }
        pendingRequests.delete(requestId);
        if (active.timer !== undefined) {
          clearTimeout(active.timer);
        }
        active.detachAbort?.();
        sendNotification("notifications/cancelled", {
          requestId,
          reason: "Cancelled by WikiWiz UI",
        });
        const abortErr = new Error(`MCP App request "${method}" was aborted`);
        abortErr.name = "AbortError";
        reject(abortErr);
      };

      const entry: PendingHostRequest = {
        resolve,
        reject,
        timer,
        detachAbort: undefined,
      };

      if (signal !== undefined) {
        signal.addEventListener("abort", onAbort, { once: true });
        entry.detachAbort = () => {
          signal.removeEventListener("abort", onAbort);
        };
      }

      pendingRequests.set(requestId, entry);
      try {
        postFrame({
          jsonrpc: JSONRPC_VERSION,
          id: requestId,
          method,
          ...(params !== undefined ? { params } : {}),
        });
      } catch (cause) {
        pendingRequests.delete(requestId);
        clearTimeout(timer);
        entry.detachAbort?.();
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    });
  };

  let handleRef: StandaloneMountHandle | null = null;
  const currentHandle = (): StandaloneMountHandle | null => handleRef;
  let queuedNavigation: ParsedOpenNavigation | null = null;

  const applyNavigation = (nav: ParsedOpenNavigation | null): void => {
    if (nav === null) {
      return;
    }
    if (handleRef === null) {
      queuedNavigation = nav;
      return;
    }
    if (nav.workspacePath !== undefined && nav.workspacePath !== activeWorkspacePath) {
      activeWorkspacePath = nav.workspacePath;
      handleRef.update({ initialWorkspacePath: nav.workspacePath });
    }
    if (nav.searchQuery !== undefined) {
      requestOpenSearch(nav.searchQuery);
    }
    if (nav.target !== undefined) {
      handleRef.focusTarget(nav.target, nav.canvasMode);
    }
  };

  let bootPlaceholderRemoved = false;
  let bootRevealTimer: ReturnType<typeof setTimeout> | undefined;
  const dismissBootPlaceholder = (): void => {
    if (bootPlaceholderRemoved) {
      return;
    }
    bootPlaceholderRemoved = true;
    if (bootRevealTimer !== undefined) {
      clearTimeout(bootRevealTimer);
      bootRevealTimer = undefined;
    }
    removeBootPlaceholder(documentRef);
  };
  bootRevealTimer = setTimeout(() => {
    dismissBootPlaceholder();
  }, DEFAULT_MCP_APP_BOOT_REVEAL_TIMEOUT_MS);
  if (typeof bootRevealTimer === "object" && bootRevealTimer !== null && "unref" in bootRevealTimer) {
    (bootRevealTimer as { unref(): void }).unref();
  }

  // Register the window message listener BEFORE `ui/initialize` so one-shot `tool-input` /
  // `tool-result` notifications sent immediately after `ui/notifications/initialized` cannot race.
  const onWindowMessage = (event: McpAppMessageEventLike): void => {
    if (disposed) {
      return;
    }
    if (
      expectedSource !== null &&
      expectedSource !== undefined &&
      event.source !== undefined &&
      event.source !== null &&
      event.source !== expectedSource
    ) {
      return;
    }
    const data = event.data;
    if (!isPlainRecord(data) || data["jsonrpc"] !== JSONRPC_VERSION) {
      return;
    }

    // 1. Response to an outbound request from this view (`ui/initialize`, `tools/call`, `ui/open-link`).
    if ("id" in data && ("result" in data || "error" in data) && typeof data["method"] !== "string") {
      const idKey = String(data["id"]);
      const pending = pendingRequests.get(idKey);
      if (!pending) {
        return;
      }
      pendingRequests.delete(idKey);
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
      }
      pending.detachAbort?.();
      if (isPlainRecord(data["error"])) {
        const errMessage =
          typeof data["error"]["message"] === "string"
            ? data["error"]["message"]
            : "Could not reach the editor window";
        pending.reject(new Error(errMessage));
      } else {
        pending.resolve(data["result"]);
      }
      return;
    }

    const method = typeof data["method"] === "string" ? data["method"] : "";
    const params = isPlainRecord(data["params"]) ? data["params"] : {};

    // 2. Inbound host requests (`ping`, `ui/resource-teardown`).
    if ("id" in data && data["id"] !== undefined && data["id"] !== null) {
      if (method === "ping") {
        postFrame({ jsonrpc: JSONRPC_VERSION, id: data["id"], result: {} });
        return;
      }
      if (method === "ui/resource-teardown") {
        postFrame({ jsonrpc: JSONRPC_VERSION, id: data["id"], result: {} });
        dispose();
        return;
      }
      postFrame({
        jsonrpc: JSONRPC_VERSION,
        id: data["id"],
        error: { code: -32601, message: `Method not found: ${method}` },
      });
      return;
    }

    // 3. Inbound host notifications (`ui/notifications/*`).
    if (method === "ui/notifications/host-context-changed") {
      const update = params as McpUiHostContextLike;
      hostContext = { ...(hostContext ?? {}), ...update };
      applyThemeAndStyles(documentRef, hostContext, (scheme) => {
        colorScheme = scheme;
        handleRef?.setColorScheme(scheme);
      });
      if (typeof update.locale === "string" && update.locale.trim().length > 0) {
        handleRef?.update({ host: { locale: update.locale.trim() } });
      }
      return;
    }

    if (method === "ui/notifications/tool-input") {
      applyNavigation(parseNavigationRecord(params["arguments"]));
      return;
    }

    if (method === "ui/notifications/tool-result") {
      applyNavigation(parseNavigationRecord(params["structuredContent"]));
    }
  };

  eventWindow?.addEventListener?.("message", onWindowMessage);

  // Start the `SEP-1865` handshake immediately. Outbound `tools/call` and `ui/open-link` wait for
  // `ready` so strict hosts never see a request before `ui/notifications/initialized`.
  const ready: Promise<void> = (async () => {
    const initRaw = await sendHostRequest(
      "ui/initialize",
      {
        appInfo: {
          name: "WikiWiz",
          version: WIKIWIZ_MCP_SERVER_VERSION,
        },
        appCapabilities: {
          availableDisplayModes: ["inline", "fullscreen"],
        },
        protocolVersion: MCP_APP_PROTOCOL_VERSION,
      },
      handshakeTimeoutMs,
    );

    if (isPlainRecord(initRaw)) {
      if (isPlainRecord(initRaw["hostCapabilities"])) {
        hostCapabilities = initRaw["hostCapabilities"] as McpUiHostCapabilitiesLike;
      }
      if (isPlainRecord(initRaw["hostContext"])) {
        hostContext = initRaw["hostContext"] as McpUiHostContextLike;
        applyThemeAndStyles(documentRef, hostContext, (scheme) => {
          colorScheme = scheme;
          currentHandle()?.setColorScheme(scheme);
        });
        if (typeof hostContext.locale === "string" && hostContext.locale.trim().length > 0) {
          currentHandle()?.update({ host: { locale: hostContext.locale.trim() } });
        }
      }
    }

    currentHandle()?.update({
      host: {
        supportsCodingAgentHandoff: true,
        codingAgentHandoffMode:
          hostCapabilities?.message !== undefined ? "direct-chat" : "clipboard-prompt",
      },
    });

    sendNotification("ui/notifications/initialized", {});
    initialized = true;
    dismissBootPlaceholder();

    if (options.autoResize !== false && hostContext?.displayMode === "inline") {
      cleanupAutoResize = setupInlineAutoResize(documentRef, eventWindow, (width, height) => {
        if (initialized && !disposed) {
          sendNotification("ui/notifications/size-changed", { width, height });
        }
      });
    }
  })();
  // Prevent unhandled rejection noise if the frame is torn down mid-handshake; individual RPC
  // callers still observe and surface the rejection cleanly.
  ready.catch(() => {});

  const dispatchMcpHandoff = async (
    params: AiHandoffActionParams,
    result: AiHandoffActionResult,
    signal?: AbortSignal,
  ): Promise<AiHandoffActionResult> => {
    if (
      result.dispatched === true ||
      typeof result.copyablePrompt !== "string" ||
      result.copyablePrompt.trim().length === 0
    ) {
      return result;
    }

    const canUpdateContext = hostCapabilities?.updateModelContext !== undefined;
    const canSendMessage = hostCapabilities?.message !== undefined;
    if (!canUpdateContext && !canSendMessage) {
      return result;
    }

    if (canUpdateContext) {
      const contextParts: string[] = [];
      if (typeof params.workspacePath === "string" && params.workspacePath.trim().length > 0) {
        contextParts.push(`Workspace: ${params.workspacePath.trim()}`);
      }
      if (Array.isArray(params.citedNodeIds) && params.citedNodeIds.length > 0) {
        contextParts.push(`Cited nodes: ${params.citedNodeIds.join(", ")}`);
      }
      if (typeof params.contextMarkdown === "string" && params.contextMarkdown.trim().length > 0) {
        contextParts.push(params.contextMarkdown.trim());
      }
      if (contextParts.length > 0) {
        try {
          await sendHostRequest(
            "ui/update-model-context",
            {
              content: [{ type: "text", text: contextParts.join("\n\n") }],
              structuredContent: {
                action: params.action,
                ...(params.workspacePath !== undefined ? { workspacePath: params.workspacePath } : {}),
                ...(params.citedNodeIds !== undefined ? { citedNodeIds: params.citedNodeIds } : {}),
              },
            },
            5_000,
            signal,
          );
        } catch {
          // Host context update refusal must never block `ui/message`.
        }
      }
    }

    if (canSendMessage) {
      try {
        await sendHostRequest(
          "ui/message",
          {
            role: "user",
            content: [{ type: "text", text: result.copyablePrompt }],
            _meta: {
              [ANTIGRAVITY_MESSAGE_META_KEY]: {
                target: params.target ?? "new",
              },
            },
          },
          10_000,
          signal,
        );
        return {
          ...result,
          dispatched: true,
          mode: "chat-message",
          message: "Sent handoff prompt to host chat.",
        };
      } catch {
        // Fall back to the server's clipboard-fallback payload cleanly.
      }
    }

    return result;
  };

  const transport: WikiWizRpcTransport = {
    async send<M extends WikiWizRpcMethod>(
      request: WikiWizRpcRequest<M>,
      callOptions?: WikiWizRpcCallOptions,
    ): Promise<WikiWizRpcResponse<M>> {
      try {
        await ready;
      } catch (cause) {
        return {
          id: request.id,
          ok: false,
          error: {
            code: "INTERNAL_ERROR",
            message: `MCP App handshake failed before "${request.method}": ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
          },
        };
      }

      const toolName = isReadOnlyWikiWizRpcMethod(request.method)
        ? WIKIWIZ_MCP_UI_QUERY_TOOL_NAME
        : WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME;

      const requestedTimeoutMs = (
        callOptions as (WikiWizRpcCallOptions & { readonly timeoutMs?: number }) | undefined
      )?.timeoutMs;
      const effectiveTimeoutMs =
        typeof requestedTimeoutMs === "number" &&
        Number.isFinite(requestedTimeoutMs) &&
        requestedTimeoutMs > 0
          ? requestedTimeoutMs
          : request.method === UPDATE_APPLY_METHOD
            ? UPDATE_APPLY_RPC_TIMEOUT_MS
            : rpcTimeoutMs;

      await acquireSlot();
      try {
        const rawToolResult = await sendHostRequest(
          "tools/call",
          {
            name: toolName,
            arguments: {
              id: request.id,
              method: request.method,
              params: request.params ?? {},
            },
          },
          effectiveTimeoutMs,
          callOptions?.signal,
        );
        const response = unwrapRpcResponseFromToolResult(request, rawToolResult);
        if (response.ok && request.method === "ai.handoffAction") {
          const upgraded = await dispatchMcpHandoff(
            (request.params ?? {}) as AiHandoffActionParams,
            response.result as AiHandoffActionResult,
            callOptions?.signal,
          );
          return {
            ...response,
            result: upgraded as never,
          } as WikiWizRpcResponse<M>;
        }
        return response as WikiWizRpcResponse<M>;
      } catch (cause) {
        const aborted =
          typeof cause === "object" &&
          cause !== null &&
          (cause as { name?: unknown }).name === "AbortError";
        return {
          id: request.id,
          ok: false,
          error: {
            code: "INTERNAL_ERROR",
            message: aborted
              ? `WikiWiz RPC "${request.method}" was aborted`
              : `WikiWiz RPC "${request.method}" failed over MCP App bridge: ${
                  cause instanceof Error ? cause.message : String(cause)
                }`,
            ...(aborted ? { details: { aborted: true } } : {}),
          },
        };
      } finally {
        releaseSlot();
      }
    },
  };

  const rpc = createWikiWizRpcClient({ transport });

  const hostAdapter: WikiWebShellHostAdapter = {
    surface: "standalone",
    colorScheme,
    updateChannel: "antigravity",
    supportsCodingAgentHandoff: true,
    codingAgentHandoffMode: "clipboard-prompt",
    ...(typeof navigator !== "undefined" && typeof navigator.language === "string"
      ? { locale: navigator.language }
      : {}),
    async copyText(text: string): Promise<boolean> {
      if (typeof text !== "string" || text.length === 0) {
        return false;
      }
      try {
        const res = await rpc.call("app.copyText", { text });
        return Boolean(res?.copied);
      } catch {
        return false;
      }
    },
    async openExternalUrl(url: string): Promise<void> {
      if (!/^https?:\/\//iu.test(url)) {
        return;
      }
      try {
        await ready;
        await sendHostRequest("ui/open-link", { url }, 10_000);
      } catch {
        // Host link refusal or missing `openLinks` capability degrades silently.
      }
    },
  };

  const handle = mountStandaloneWikiWeb(root, {
    rpc,
    host: hostAdapter,
  });
  handleRef = handle;

  if (queuedNavigation !== null) {
    const pendingNav = queuedNavigation;
    queuedNavigation = null;
    applyNavigation(pendingNav);
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    if (bootRevealTimer !== undefined) {
      clearTimeout(bootRevealTimer);
      bootRevealTimer = undefined;
    }
    cleanupAutoResize?.();
    cleanupAutoResize = undefined;
    eventWindow?.removeEventListener?.("message", onWindowMessage);
    for (const [idKey, pending] of pendingRequests) {
      pendingRequests.delete(idKey);
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
      }
      pending.detachAbort?.();
      pending.reject(new Error(`MCP App request "${idKey}" cancelled during teardown`));
    }
    handle.unmount();
  }

  return {
    handle,
    rpc,
    ready,
    getHostCapabilities: () => hostCapabilities,
    getHostContext: () => hostContext,
    dispose,
  };
}

function setupInlineAutoResize(
  documentRef: Document,
  eventWindow: McpAppEventWindowLike | null,
  onResize: (width: number, height: number) => void,
): () => void {
  const ResizeObserverCtor = (
    globalThis as { ResizeObserver?: typeof ResizeObserver }
  ).ResizeObserver;
  let lastWidth = 0;
  let lastHeight = 0;
  let scheduled = false;

  const measure = (): void => {
    scheduled = false;
    const width = Math.max(320, Math.ceil(eventWindow?.innerWidth ?? 720));
    const rectHeight =
      typeof documentRef.documentElement.getBoundingClientRect === "function"
        ? Math.ceil(documentRef.documentElement.getBoundingClientRect().height)
        : 640;
    const height = Math.max(560, rectHeight);
    if (width !== lastWidth || height !== lastHeight) {
      lastWidth = width;
      lastHeight = height;
      onResize(width, height);
    }
  };

  const schedule = (): void => {
    if (scheduled) {
      return;
    }
    scheduled = true;
    if (typeof eventWindow?.requestAnimationFrame === "function") {
      eventWindow.requestAnimationFrame(measure);
    } else {
      setTimeout(measure, 0);
    }
  };

  schedule();
  if (typeof ResizeObserverCtor !== "function") {
    return () => {};
  }
  const observer = new ResizeObserverCtor(schedule);
  observer.observe(documentRef.documentElement);
  if (documentRef.body !== null) {
    observer.observe(documentRef.body);
  }
  return () => {
    observer.disconnect();
  };
}

function resolveGlobalDocument(): Document | null {
  const candidate = (globalThis as { document?: Document }).document;
  return candidate === undefined ? null : candidate;
}

function resolveGlobalWindow(): McpAppEventWindowLike | null {
  const candidate = (globalThis as { window?: McpAppEventWindowLike }).window;
  return candidate !== undefined && typeof candidate.addEventListener === "function"
    ? candidate
    : null;
}

function resolveParentWindow(): McpAppPostMessageTarget | null {
  const win = (globalThis as { window?: { parent?: McpAppPostMessageTarget } }).window;
  const parent = win?.parent;
  return parent !== undefined && typeof parent.postMessage === "function" ? parent : null;
}

export function bootWikiWizMcpApp(): MountedWikiWizMcpApp | null {
  return mountWikiWizMcpApp();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => bootWikiWizMcpApp(), { once: true });
  } else {
    bootWikiWizMcpApp();
  }
}
