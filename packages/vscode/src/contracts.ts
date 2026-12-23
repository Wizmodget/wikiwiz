/**
 * Code-OSS Extension View/Command IDs & Typed Webview <-> Extension Message Envelopes (`D013`, `WOS-86`).
 *
 * Locked upstream by `WOS-86` (`[Frontier]`) for `WOS-91` (`@wikiwiz/vscode`) across
 * Cursor, Google Antigravity, VS Code, Windsurf, AWS Kiro, and Cline / Roo Code / Kilo Code.
 *
 * Browser-safe: zero `node:*` or runtime `vscode` value imports so both `extension.cjs`
 * and `webview.js` share the exact wire envelopes.
 */

import type {
  AiApiKeyProvider,
  DiscoveredOpenFolder,
  Sprint15RpcMethod,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
} from "@wikiwiz/runtime/contracts";
import type {
  WikiWebColorScheme,
  WikiWizCanvasMode,
  WikiWizSpineTarget,
} from "@wikiwiz/ui/contracts";

// ============================================================================
// Code-OSS Extension Manifest View & Command Identifiers (`WOS-86` & `WOS-91`)
// ============================================================================

export const WIKIWIZ_VSCODE_EXTENSION_ID = "wizmodget.wikiwiz-vscode" as const;
export const WIKIWIZ_VSCODE_ACTIVITYBAR_CONTAINER_ID = "wikiwiz-explorer" as const;
export const WIKIWIZ_VSCODE_SIDEBAR_VIEW_ID = "wikiwiz.sidebarView" as const;
export const WIKIWIZ_VSCODE_PANEL_VIEW_TYPE = "wikiwiz.workspacePanel" as const;

export const WIKIWIZ_VSCODE_VIEW_IDS = {
  sidebarView: WIKIWIZ_VSCODE_SIDEBAR_VIEW_ID,
  workspacePanel: WIKIWIZ_VSCODE_PANEL_VIEW_TYPE,
} as const;

export const WIKIWIZ_VSCODE_COMMAND_IDS = {
  openWorkspace: "wikiwiz.openWorkspace",
  openInbox: "wikiwiz.openInbox",
  search: "wikiwiz.search",
  runSweeper: "wikiwiz.runSweeper",
} as const;

export const WIKIWIZ_VSCODE_ALL_COMMAND_IDS = [
  WIKIWIZ_VSCODE_COMMAND_IDS.openWorkspace,
  WIKIWIZ_VSCODE_COMMAND_IDS.openInbox,
  WIKIWIZ_VSCODE_COMMAND_IDS.search,
  WIKIWIZ_VSCODE_COMMAND_IDS.runSweeper,
] as const;

export type WikiWizVscodeCommandId = (typeof WIKIWIZ_VSCODE_ALL_COMMAND_IDS)[number];

// ============================================================================
// Typed Webview <-> Extension `postMessage` Envelopes (`D013`)
// ============================================================================

export const WIKIWIZ_WEBVIEW_MESSAGE_TYPES = [
  "ww:rpc-request",
  "ww:rpc-response",
  "ww:ready",
  "ww:theme-sync",
  "ww:open-external",
  "ww:focus-target",
  "ww:copy-text",
  "ww:copy-text-result",
  "ww:visibility-changed",
  "ww:reload-window",
  "ww:open-extensions",
] as const;

export type WikiWizWebviewMessageType = (typeof WIKIWIZ_WEBVIEW_MESSAGE_TYPES)[number];

export function isWikiWizWebviewMessageType(
  value: unknown,
): value is WikiWizWebviewMessageType {
  return (
    typeof value === "string" &&
    (WIKIWIZ_WEBVIEW_MESSAGE_TYPES as readonly string[]).includes(value)
  );
}

export interface WikiWizWebviewRpcRequestMessage<
  M extends WikiWizRpcMethod = WikiWizRpcMethod,
> {
  readonly type: "ww:rpc-request";
  readonly request: WikiWizRpcRequest<M>;
}

export interface WikiWizWebviewRpcResponseMessage<
  M extends WikiWizRpcMethod = WikiWizRpcMethod,
> {
  readonly type: "ww:rpc-response";
  readonly response: WikiWizRpcResponse<M>;
}

export interface WikiWizWebviewReadyMessage {
  readonly type: "ww:ready";
  readonly surface: "sidebar" | "editor-panel";
}

export interface WikiWizWebviewThemeSyncMessage {
  readonly type: "ww:theme-sync";
  readonly colorScheme: WikiWebColorScheme;
  readonly vscodeThemeKind?: number;
}

export interface WikiWizWebviewOpenExternalMessage {
  readonly type: "ww:open-external";
  /** External `http(s)://` URL to open via `vscode.env.openExternal`, or `""` when expanding sidebar to panel. */
  readonly url: string;
  /** When `true`, requests opening the full-viewport Editor `WebviewPanel` (`wikiwiz.openWorkspace`). */
  readonly expandToPanel?: boolean;
  readonly focusTarget?: WikiWizSpineTarget;
}

export interface WikiWizWebviewFocusTargetMessage {
  readonly type: "ww:focus-target";
  readonly target: WikiWizSpineTarget;
  readonly canvasMode?: WikiWizCanvasMode;
  readonly openSearch?: boolean;
  readonly initialSearchQuery?: string;
}

export interface WikiWizWebviewCopyTextMessage {
  readonly type: "ww:copy-text";
  readonly requestId: string;
  readonly text: string;
}

export interface WikiWizWebviewCopyTextResultMessage {
  readonly type: "ww:copy-text-result";
  readonly requestId: string;
  readonly copied: boolean;
}

export interface WikiWizWebviewVisibilityChangedMessage {
  readonly type: "ww:visibility-changed";
  readonly visible: boolean;
}

export interface WikiWizWebviewReloadWindowMessage {
  readonly type: "ww:reload-window";
}

export interface WikiWizWebviewOpenExtensionsMessage {
  readonly type: "ww:open-extensions";
  readonly query?: string;
}

export type WikiWizWebviewToExtensionMessage =
  | WikiWizWebviewRpcRequestMessage
  | WikiWizWebviewReadyMessage
  | WikiWizWebviewOpenExternalMessage
  | WikiWizWebviewCopyTextMessage
  | WikiWizWebviewReloadWindowMessage
  | WikiWizWebviewOpenExtensionsMessage;

export type WikiWizExtensionToWebviewMessage =
  | WikiWizWebviewRpcResponseMessage
  | WikiWizWebviewThemeSyncMessage
  | WikiWizWebviewFocusTargetMessage
  | WikiWizWebviewCopyTextResultMessage
  | WikiWizWebviewVisibilityChangedMessage;

export type WikiWizWebviewEnvelope =
  | WikiWizWebviewToExtensionMessage
  | WikiWizExtensionToWebviewMessage;

export function isWikiWizWebviewEnvelope(value: unknown): value is WikiWizWebviewEnvelope {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as { readonly type?: unknown };
  return isWikiWizWebviewMessageType(candidate.type);
}

// ============================================================================
// Strict Nonce CSP & Code-OSS ColorTheme Helpers (`WOS-91`)
// ============================================================================

/**
 * Maps `vscode.ColorThemeKind` (`1 = Light`, `2 = Dark`, `3 = HighContrast`, `4 = HighContrastLight`)
 * onto WikiWiz's normalized `WikiWebColorScheme`.
 */
export function resolveColorSchemeFromVscodeThemeKind(
  themeKind: number | undefined,
): WikiWebColorScheme {
  if (themeKind === 1) {
    return "light";
  }
  if (themeKind === 3 || themeKind === 4) {
    return "high-contrast";
  }
  return "dark";
}

/**
 * Builds the locked strict per-render nonce Content-Security-Policy directive for Code-OSS Webviews (`D013`):
 * `default-src 'none'; img-src ${cspSource} data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';`
 */
export function buildWebviewCspDirective(input: {
  readonly cspSource: string;
  readonly nonce: string;
}): string {
  const cspSource = input.cspSource.trim();
  const nonce = input.nonce.trim();
  if (cspSource.length === 0 || !/^[A-Za-z0-9_-]{16,128}$/u.test(nonce)) {
    throw new Error("buildWebviewCspDirective requires a non-empty cspSource and valid cryptographic nonce");
  }
  return `default-src 'none'; img-src ${cspSource} data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';`;
}

// ============================================================================
// Shared Webview Document Constants & Theme Kinds (`WOS-91`)
// ============================================================================

/**
 * The two Webview surfaces this extension hosts.
 *
 * `"sidebar"` is the narrow Activity Bar `WebviewView` (the compact `WikiWebShell` plus its
 * 1-click "Expand in Editor Tab" action); `"editor-panel"` is the full-viewport `WebviewPanel`.
 */
export const WIKIWIZ_WEBVIEW_SURFACES = ["sidebar", "editor-panel"] as const;

export type WikiWizWebviewSurface = (typeof WIKIWIZ_WEBVIEW_SURFACES)[number];

/** `data-vscode-theme-kind` values a Webview document can be rendered for. */
export const WIKIWIZ_WEBVIEW_THEME_KINDS = [
  "vscode-dark",
  "vscode-light",
  "vscode-high-contrast",
] as const;

export type WikiWizWebviewThemeKind = (typeof WIKIWIZ_WEBVIEW_THEME_KINDS)[number];

/** DOM id of the element the Webview entry script mounts `WikiWebShell` into. */
export const WIKIWIZ_WEBVIEW_ROOT_ID = "ww-webview-root" as const;

/** DOM id of the calm boot placeholder, removed once the shell mounts. */
export const WIKIWIZ_WEBVIEW_BOOT_ID = "ww-boot" as const;

/** Attribute carrying the active surface kind on `<body>` and the mount root. */
export const WIKIWIZ_WEBVIEW_SURFACE_ATTRIBUTE = "data-ww-surface" as const;

/** Attribute carrying the normalized color scheme on `<html>`, `<body>`, and the mount root. */
export const WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE = "data-ww-color-scheme" as const;

/**
 * Maps a normalized `WikiWebColorScheme` onto the document's `data-vscode-theme-kind` marker,
 * matching Code-OSS's own `vscode-dark` / `vscode-light` / `vscode-high-contrast` body classes.
 */
export function resolveWebviewThemeKind(
  colorScheme: WikiWebColorScheme,
): WikiWizWebviewThemeKind {
  if (colorScheme === "light") {
    return "vscode-light";
  }
  if (colorScheme === "high-contrast") {
    return "vscode-high-contrast";
  }
  return "vscode-dark";
}

/** `true` for a well-formed surface marker arriving from a Webview (`ww:ready`). */
export function isWikiWizWebviewSurface(value: unknown): value is WikiWizWebviewSurface {
  return (
    typeof value === "string" &&
    (WIKIWIZ_WEBVIEW_SURFACES as readonly string[]).includes(value)
  );
}

// ============================================================================
// Sprint 15 Host Bridge & SecretStorage Contracts (`D022` / `D023`, `WOS-132` / `WOS-138`)
// ============================================================================

/** `vscode.ExtensionContext.secrets` key prefix for OS-vaulted BYOK API keys (`D023` §3). */
export const WIKIWIZ_VSCODE_SECRET_STORAGE_KEY_PREFIX = "wikiwiz.apiKey." as const;

export function formatVscodeApiKeySecretKey(provider: AiApiKeyProvider): string {
  return `${WIKIWIZ_VSCODE_SECRET_STORAGE_KEY_PREFIX}${provider}`;
}

/**
 * Planned extension -> webview notification emitted when `vscode.workspace.workspaceFolders`
 * changes (`D022` §3). Kept separate from the locked 6-entry `WIKIWIZ_WEBVIEW_MESSAGE_TYPES` tuple
 * until `WOS-138` wires the webview handler.
 */
export const WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE =
  "ww:workspace-folders-changed" as const;

export interface WikiWizVscodeWorkspaceFoldersChangedMessage {
  readonly type: typeof WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE;
  readonly folders: readonly DiscoveredOpenFolder[];
}

/** Minimal structural subset of `vscode.SecretStorage` safe for offline tests and browser imports. */
export interface WikiWizVscodeSecretStorageBridge {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export type WikiWizVscodeSprint15RpcMethod = Sprint15RpcMethod;
