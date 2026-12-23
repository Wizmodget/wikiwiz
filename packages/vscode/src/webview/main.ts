/**
 * Code-OSS Webview Browser Entry (`D013`, `WOS-91`).
 *
 * This is the only module compiled into `dist/webview.js`. It runs inside a sandboxed
 * `vscode-webview://` document under `default-src 'none'; script-src 'nonce-...'` and therefore:
 *
 * - imports **no** Node built-ins and declares **no** network surface (no `fetch`, no WebSocket),
 * - mounts the shared `@wikiwiz/ui` shell through the zero-dependency standalone reconciler
 *   (`mountStandaloneWikiWeb`), so there is exactly one UI implementation across DSH and Code-OSS,
 * - speaks the locked `ww:*` `postMessage` envelopes through `createPostMessageRpcClient`
 *   (`ww:rpc-request` out, `ww:rpc-response` in) instead of HTTP.
 *
 * `react`, `react/jsx-runtime`, and `react/jsx-dev-runtime` are aliased to
 * `@wikiwiz/ui/standalone/*` by `scripts/build-webview.mjs`, which is why every `@wikiwiz/ui` view
 * compiles here unchanged with zero npm React.
 *
 * The bundle is deterministic and side-effect-free until the DOM exists, so `node --test` can load
 * it against a fake document and drive a full round trip without an editor.
 */

import { createWikiWizRpcClient, WikiWizRpcClientError } from "@wikiwiz/ui";
import type {
  StandaloneMountHandle,
  WikiWebColorScheme,
  WikiWebShellHostAdapter,
  WikiWizPostMessageBridge,
  WikiWizRpcCallOptions,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizRpcTransport,
  WikiWizSpineTarget,
} from "@wikiwiz/ui";
import { mountStandaloneWikiWeb } from "@wikiwiz/ui/standalone-dom";
import { requestOpenSearch } from "@wikiwiz/ui/shell";

import {
  UPDATE_APPLY_METHOD,
  UPDATE_APPLY_RPC_TIMEOUT_MS,
} from "@wikiwiz/runtime/contracts";
import type { DiscoveredOpenFolder } from "@wikiwiz/runtime/contracts";

import {
  WIKIWIZ_VSCODE_EXTENSION_ID,
  WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE,
  WIKIWIZ_WEBVIEW_BOOT_ID,
  WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE,
  WIKIWIZ_WEBVIEW_ROOT_ID,
  WIKIWIZ_WEBVIEW_SURFACE_ATTRIBUTE,
  isWikiWizWebviewEnvelope,
} from "../contracts.js";
import type {
  WikiWizWebviewSurface,
  WikiWizWebviewToExtensionMessage,
} from "../contracts.js";

/** Default per-request ceiling before the shell surfaces a calm "host did not answer" state. */
export const WIKIWIZ_WEBVIEW_RPC_TIMEOUT_MS = 30_000;
/** Timeout waiting for `ww:copy-text-result` from the VS Code extension host (`WOS-212`). */
export const WIKIWIZ_WEBVIEW_COPY_TIMEOUT_MS = 5_000;
const WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE = "ww:inbox-changed" as const;

/** The slice of `acquireVsCodeApi()` this bundle uses (`WOS-86` ambient declaration). */
export interface VsCodeWebviewApi {
  postMessage(message: unknown): void;
  getState?(): unknown;
  setState?(state: unknown): void;
}

interface MessageListenerRegistry {
  addEventListener?(type: string, listener: (event: { readonly data?: unknown }) => void): void;
  removeEventListener?(type: string, listener: (event: { readonly data?: unknown }) => void): void;
}

/**
 * Wraps `acquireVsCodeApi()` as a {@link WikiWizPostMessageBridge}.
 *
 * Inbound `window` `message` events fan out to every subscriber, which is the exact interface
 * `createPostMessageRpcClient` expects. Listeners are kept in a local set so the bridge also works
 * against a bare event target in tests.
 */
export function createCodeOssWebviewBridge(
  api: VsCodeWebviewApi,
  target?: MessageListenerRegistry | null,
): WikiWizPostMessageBridge<WikiWizWebviewToExtensionMessage, unknown> {
  const listeners = new Set<(message: unknown) => void>();
  const eventTarget = target ?? null;

  if (eventTarget?.addEventListener !== undefined) {
    eventTarget.addEventListener("message", (event) => {
      for (const listener of [...listeners]) {
        listener(event.data);
      }
    });
  }

  return {
    postMessage(message: WikiWizWebviewToExtensionMessage): void {
      api.postMessage(message);
    },
    subscribe(listener: (message: unknown) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function readColorScheme(documentRef: Document): WikiWebColorScheme {
  const raw =
    documentRef.body?.getAttribute(WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE) ??
    documentRef.documentElement.getAttribute(WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE);
  return raw === "light" || raw === "high-contrast" ? raw : "dark";
}

function readSurface(documentRef: Document): WikiWizWebviewSurface {
  const raw = documentRef.body?.getAttribute(WIKIWIZ_WEBVIEW_SURFACE_ATTRIBUTE);
  return raw === "editor-panel" ? "editor-panel" : "sidebar";
}

/** Options for {@link mountWikiWizWebview} (every seam is injectable for offline tests). */
export interface MountWikiWizWebviewOptions {
  /** Document to mount into; defaults to the global `document`. */
  readonly document?: Document;
  /** Webview host API; defaults to `acquireVsCodeApi()`. */
  readonly api?: VsCodeWebviewApi;
  /** Event target carrying inbound `message` events; defaults to the global `window`. */
  readonly eventTarget?: MessageListenerRegistry | null;
  readonly timeoutMs?: number;
  readonly initialTarget?: WikiWizSpineTarget;
  readonly onWorkspaceFoldersChanged?: (folders: readonly DiscoveredOpenFolder[]) => void;
}

export interface MountedWikiWizWebview {
  readonly handle: StandaloneMountHandle;
  readonly bridge: WikiWizPostMessageBridge<WikiWizWebviewToExtensionMessage, unknown>;
  readonly surface: WikiWizWebviewSurface;
  post(message: WikiWizWebviewToExtensionMessage): void;
  dispose(): void;
}

/**
 * Mounts `WikiWebShell` into the Webview document and resolves the `ww:ready` handshake.
 *
 * Returns `null` when the document/root is missing so a partially loaded document never throws
 * inside the sandbox (where an uncaught error cannot be reported anywhere useful).
 */
export function mountWikiWizWebview(
  options: MountWikiWizWebviewOptions = {},
): MountedWikiWizWebview | null {
  const documentRef = options.document ?? resolveGlobalDocument();
  const root = documentRef?.getElementById(WIKIWIZ_WEBVIEW_ROOT_ID) ?? null;
  if (documentRef === null || root === null) {
    return null;
  }

  const api = options.api ?? resolveVsCodeApi();
  if (api === null) {
    return null;
  }

  const eventTarget =
    options.eventTarget !== undefined ? options.eventTarget : resolveGlobalEventTarget();
  const bridge = createCodeOssWebviewBridge(api, eventTarget);
  const surface = readSurface(documentRef);
  let colorScheme = readColorScheme(documentRef);
  const inboxListeners = new Set<() => void>();
  const visibilityListeners = new Set<(visible: boolean) => void>();
  const pendingRpcRequests = new Map<
    string,
    {
      resolve(response: WikiWizRpcResponse): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
      detachAbort?: () => void;
    }
  >();
  let nextCopyRequestSeq = 1;
  const pendingCopyRequests = new Map<
    string,
    {
      readonly resolve: (copied: boolean) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();

  const host: WikiWebShellHostAdapter = {
    surface,
    colorScheme,
    updateChannel: "vscode",
    supportsCodingAgentHandoff: true,
    codingAgentHandoffMode: "direct-chat",
    preferHostCopyFirst: true,
    ...(typeof navigator !== "undefined" && typeof navigator.language === "string"
      ? { locale: navigator.language }
      : {}),
    copyText(text: string): Promise<boolean> {
      if (typeof text !== "string" || text.length === 0) {
        return Promise.resolve(false);
      }
      const requestId = `ww-copy-${nextCopyRequestSeq++}`;
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          pendingCopyRequests.delete(requestId);
          resolve(false);
        }, WIKIWIZ_WEBVIEW_COPY_TIMEOUT_MS);
        if (typeof timer === "object" && timer !== null && "unref" in timer) {
          (timer as { unref(): void }).unref();
        }
        pendingCopyRequests.set(requestId, { resolve, timer });
        try {
          api.postMessage({
            type: "ww:copy-text",
            requestId,
            text,
          } satisfies WikiWizWebviewToExtensionMessage);
        } catch {
          clearTimeout(timer);
          pendingCopyRequests.delete(requestId);
          resolve(false);
        }
      });
    },
    openExternalUrl(url: string): void {
      api.postMessage({ type: "ww:open-external", url } satisfies WikiWizWebviewToExtensionMessage);
    },
    onExpandToFullPanel(target?: WikiWizSpineTarget): void {
      api.postMessage({
        type: "ww:open-external",
        url: "",
        expandToPanel: true,
        ...(target !== undefined ? { focusTarget: target } : {}),
      } satisfies WikiWizWebviewToExtensionMessage);
    },
    subscribeInboxChanges(listener: () => void): () => void {
      inboxListeners.add(listener);
      return () => {
        inboxListeners.delete(listener);
      };
    },
    reloadHostWindow(): void {
      api.postMessage({ type: "ww:reload-window" } satisfies WikiWizWebviewToExtensionMessage);
    },
    openExtensionsView(): void {
      api.postMessage({
        type: "ww:open-extensions",
        query: `@id:${WIKIWIZ_VSCODE_EXTENSION_ID}`,
      } satisfies WikiWizWebviewToExtensionMessage);
    },
    subscribeVisibilityChanged(listener: (visible: boolean) => void): () => void {
      visibilityListeners.add(listener);
      return () => {
        visibilityListeners.delete(listener);
      };
    },
  };

  const defaultRpcTimeoutMs = options.timeoutMs ?? WIKIWIZ_WEBVIEW_RPC_TIMEOUT_MS;
  const transport: WikiWizRpcTransport = {
    send<M extends WikiWizRpcMethod>(
      request: WikiWizRpcRequest<M>,
      callOptions?: WikiWizRpcCallOptions,
    ): Promise<WikiWizRpcResponse<M>> {
      const signal = callOptions?.signal;
      if (signal?.aborted === true) {
        return Promise.reject(
          new WikiWizRpcClientError(
            {
              code: "INTERNAL_ERROR",
              message: `WikiWiz RPC "${request.method}" was aborted before delivery`,
              details: { aborted: true },
            },
            0,
          ),
        );
      }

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
            : defaultRpcTimeoutMs;

      return new Promise<WikiWizRpcResponse<M>>((resolve, reject) => {
        const timer = setTimeout(() => {
          const entry = pendingRpcRequests.get(request.id);
          pendingRpcRequests.delete(request.id);
          entry?.detachAbort?.();
          reject(
            new WikiWizRpcClientError(
              {
                code: "INTERNAL_ERROR",
                message: `WikiWiz RPC "${request.method}" timed out after ${effectiveTimeoutMs}ms`,
                details: { requestId: request.id, timeoutMs: effectiveTimeoutMs },
              },
              0,
            ),
          );
        }, effectiveTimeoutMs);
        if (typeof timer === "object" && timer !== null && "unref" in timer) {
          (timer as { unref(): void }).unref();
        }

        const entry: {
          resolve(response: WikiWizRpcResponse): void;
          reject(error: Error): void;
          timer: ReturnType<typeof setTimeout>;
          detachAbort?: () => void;
        } = {
          resolve: (response) => resolve(response as WikiWizRpcResponse<M>),
          reject,
          timer,
        };

        if (signal !== undefined) {
          const onAbort = (): void => {
            pendingRpcRequests.delete(request.id);
            clearTimeout(timer);
            entry.detachAbort?.();
            reject(
              new WikiWizRpcClientError(
                {
                  code: "INTERNAL_ERROR",
                  message: `WikiWiz RPC "${request.method}" was aborted`,
                  details: { aborted: true },
                },
                0,
              ),
            );
          };
          signal.addEventListener("abort", onAbort, { once: true });
          entry.detachAbort = () => signal.removeEventListener("abort", onAbort);
        }

        pendingRpcRequests.set(request.id, entry);
        try {
          bridge.postMessage({
            type: "ww:rpc-request",
            request,
          } satisfies WikiWizWebviewToExtensionMessage);
        } catch (cause) {
          pendingRpcRequests.delete(request.id);
          clearTimeout(timer);
          entry.detachAbort?.();
          reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      });
    },
  };

  const handle = mountStandaloneWikiWeb(root, {
    rpc: createWikiWizRpcClient({ transport }),
    host,
    ...(options.initialTarget !== undefined ? { initialTarget: options.initialTarget } : {}),
  });

  removeBootPlaceholder(documentRef);

  bridge.subscribe((message: unknown) => {
    if (
      typeof message === "object" &&
      message !== null &&
      (message as { readonly type?: unknown }).type === WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE
    ) {
      for (const listener of [...inboxListeners]) {
        listener();
      }
      return;
    }
    if (
      typeof message === "object" &&
      message !== null &&
      (message as { readonly type?: unknown }).type ===
        WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE
    ) {
      const rawFolders = (message as { readonly folders?: unknown }).folders;
      const folders: readonly DiscoveredOpenFolder[] = Array.isArray(rawFolders)
        ? (rawFolders as readonly DiscoveredOpenFolder[])
        : [];
      const firstPath = folders[0]?.folderPath;
      if (typeof firstPath === "string" && firstPath.trim().length > 0) {
        handle.update({ initialWorkspacePath: firstPath.trim() });
      }
      options.onWorkspaceFoldersChanged?.(folders);
      if (
        typeof CustomEvent === "function" &&
        eventTarget !== null &&
        typeof (eventTarget as { dispatchEvent?: unknown }).dispatchEvent === "function"
      ) {
        try {
          (eventTarget as { dispatchEvent(event: unknown): boolean }).dispatchEvent(
            new CustomEvent(WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE, {
              detail: { folders },
            }),
          );
        } catch {
          // Ignore environments without a full EventTarget implementation.
        }
      }
      return;
    }
    if (!isWikiWizWebviewEnvelope(message)) {
      return;
    }
    if (message.type === "ww:rpc-response") {
      const responseId = message.response?.id;
      if (typeof responseId === "string" && responseId.length > 0) {
        const pending = pendingRpcRequests.get(responseId);
        if (pending !== undefined) {
          pendingRpcRequests.delete(responseId);
          clearTimeout(pending.timer);
          pending.detachAbort?.();
          pending.resolve(message.response);
        }
      }
      return;
    }
    if (message.type === "ww:visibility-changed") {
      const isVisible = message.visible === true;
      for (const listener of [...visibilityListeners]) {
        listener(isVisible);
      }
      return;
    }
    if (message.type === "ww:theme-sync") {
      colorScheme = message.colorScheme;
      documentRef.documentElement.setAttribute(
        WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE,
        colorScheme,
      );
      if (documentRef.documentElement.style !== undefined) {
        documentRef.documentElement.style.colorScheme = colorScheme === "light" ? "light" : "dark";
      }
      documentRef.body?.setAttribute(WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE, colorScheme);
      handle.setColorScheme(colorScheme);
      return;
    }
    if (message.type === "ww:copy-text-result") {
      const pending = pendingCopyRequests.get(message.requestId);
      if (pending !== undefined) {
        pendingCopyRequests.delete(message.requestId);
        clearTimeout(pending.timer);
        pending.resolve(message.copied === true);
      }
      return;
    }
    if (message.type === "ww:focus-target") {
      // A search command carries the palette request, not a navigation: the palette is modal, so the
      // reading position stays exactly where the reader left it.
      if (message.openSearch === true) {
        requestOpenSearch(message.initialSearchQuery);
        return;
      }
      handle.focusTarget(message.target, message.canvasMode);
    }
  });

  api.postMessage({ type: "ww:ready", surface });

  return {
    handle,
    bridge,
    surface,
    post(message: WikiWizWebviewToExtensionMessage): void {
      api.postMessage(message);
    },
    dispose(): void {
      inboxListeners.clear();
      visibilityListeners.clear();
      for (const [requestId, pending] of pendingRpcRequests) {
        pendingRpcRequests.delete(requestId);
        clearTimeout(pending.timer);
        pending.detachAbort?.();
        pending.reject(new Error(`WikiWiz RPC "${requestId}" cancelled during teardown`));
      }
      for (const [requestId, pending] of pendingCopyRequests) {
        pendingCopyRequests.delete(requestId);
        clearTimeout(pending.timer);
        pending.resolve(false);
      }
      handle.unmount();
    },
  };
}

function removeBootPlaceholder(documentRef: Document): void {
  const boot = documentRef.getElementById(WIKIWIZ_WEBVIEW_BOOT_ID);
  if (boot !== null && boot.parentNode !== null && typeof boot.parentNode.removeChild === "function") {
    try {
      boot.parentNode.removeChild(boot);
    } catch {
      // The placeholder is cosmetic; failing to remove it must never break the mount.
    }
  }
}

function resolveGlobalDocument(): Document | null {
  const candidate = (globalThis as { document?: Document }).document;
  return candidate === undefined ? null : candidate;
}

function resolveGlobalEventTarget(): MessageListenerRegistry | null {
  const candidate = (globalThis as { window?: MessageListenerRegistry }).window;
  if (candidate !== undefined && typeof candidate.addEventListener === "function") {
    return candidate;
  }
  return null;
}

function resolveVsCodeApi(): VsCodeWebviewApi | null {
  if (typeof acquireVsCodeApi !== "function") {
    return null;
  }
  return acquireVsCodeApi();
}

/**
 * Boots the Webview as soon as the document body exists.
 *
 * The extension emits the `script` tag at the end of `<body>`, so this normally runs immediately;
 * the `DOMContentLoaded` branch exists for a host that moves the tag into `<head>`.
 */
export function bootWikiWizWebview(): MountedWikiWizWebview | null {
  return mountWikiWizWebview();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => bootWikiWizWebview(), { once: true });
  } else {
    bootWikiWizWebview();
  }
}
