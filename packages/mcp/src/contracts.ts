/**
 * Zero-Dependency Model Context Protocol (MCP) JSON-RPC 2.0 Stdio Contracts (`D013`, `WOS-86`, `WOS-170`).
 *
 * Locked upstream by `WOS-86` (`[Frontier]`) for `WOS-90` (`@wikiwiz/mcp`) and
 * `WOS-92` (`@wikiwiz/cli` `wikiwiz mcp` command), and audited by `WOS-170` (`[Frontier]`)
 * for full wire-contract compliance across `2025-11-25`, `2025-06-18`, `2025-03-26`, and `2024-11-05`.
 */

import type { AutoSweepServiceOptions, WorkspacePickFolderHooks } from "@wikiwiz/runtime";
import type {
  Sprint15RpcMethod,
  WikiWizCanonicalToolName,
  WikiWizJsonSchemaNode,
  WikiWizLlmAdapter,
  WikiWizRpcMethod,
} from "@wikiwiz/runtime/contracts";

export const JSONRPC_VERSION = "2.0" as const;

/**
 * Supported MCP protocol revisions in descending preference order (latest first, matching
 * `@modelcontextprotocol/sdk` v1 `SUPPORTED_PROTOCOL_VERSIONS`, audited in `WOS-170`).
 */
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
export type McpProtocolVersion = (typeof MCP_SUPPORTED_PROTOCOL_VERSIONS)[number];
export const DEFAULT_MCP_PROTOCOL_VERSION: McpProtocolVersion = MCP_SUPPORTED_PROTOCOL_VERSIONS[0];

export function isSupportedMcpProtocolVersion(value: unknown): value is McpProtocolVersion {
  return (
    typeof value === "string" &&
    (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(value)
  );
}

/**
 * Negotiates the MCP `protocolVersion` returned by `initialize`: honors the client's requested
 * version when in `MCP_SUPPORTED_PROTOCOL_VERSIONS`, otherwise returns `DEFAULT_MCP_PROTOCOL_VERSION`.
 */
export function negotiateMcpProtocolVersion(requestedVersion: unknown): McpProtocolVersion {
  return isSupportedMcpProtocolVersion(requestedVersion)
    ? requestedVersion
    : DEFAULT_MCP_PROTOCOL_VERSION;
}

export const MCP_JSONRPC_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export type JsonRpcId = string | number;

export interface JsonRpcRequest<TParams = Readonly<Record<string, unknown>>> {
  readonly jsonrpc: typeof JSONRPC_VERSION;
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params?: TParams;
}

export interface JsonRpcNotification<TParams = Readonly<Record<string, unknown>>> {
  readonly jsonrpc: typeof JSONRPC_VERSION;
  readonly method: string;
  readonly params?: TParams;
}

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcSuccessResponse<TResult = unknown> {
  readonly jsonrpc: typeof JSONRPC_VERSION;
  readonly id: JsonRpcId;
  readonly result: TResult;
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: typeof JSONRPC_VERSION;
  readonly id: JsonRpcId | null;
  readonly error: JsonRpcErrorObject;
}

export type JsonRpcResponse<TResult = unknown> =
  | JsonRpcSuccessResponse<TResult>
  | JsonRpcErrorResponse;

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

export function createJsonRpcSuccess<TResult>(
  id: JsonRpcId,
  result: TResult,
): JsonRpcSuccessResponse<TResult> {
  return {
    jsonrpc: JSONRPC_VERSION,
    id,
    result,
  };
}

export function createJsonRpcError(
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  return {
    jsonrpc: JSONRPC_VERSION,
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

// ============================================================================
// MCP Lifecycle, Tool, Prompt & Resource Descriptors (`WOS-90`)
// ============================================================================

export const WIKIWIZ_MCP_SERVER_NAME = "wikiwiz-mcp" as const;
export const WIKIWIZ_MCP_SERVER_TITLE = "WikiWiz by Wizmodget" as const;
export const WIKIWIZ_MCP_SERVER_DESCRIPTION =
  "Local-first Git-backed organizational memory, Inbox proposal review, and pull-first AI guardrails." as const;
export const WIKIWIZ_MCP_SERVER_VERSION = "1.2.0" as const;

export const MCP_CANONICAL_PROMPT_NAMES = [
  "wikiwiz-tripwire",
  "wikiwiz-protocol",
] as const;

export type McpCanonicalPromptName = (typeof MCP_CANONICAL_PROMPT_NAMES)[number];

/** SEP-1865 UI-launcher MCP prompts advertised to MCP Apps hosts (e.g. Claude Desktop `+` menu). */
export const MCP_UI_PROMPT_NAMES = [
  "open-wikiwiz",
  "review-inbox",
] as const;

export type McpUiPromptName = (typeof MCP_UI_PROMPT_NAMES)[number];

export const MCP_ALL_PROMPT_NAMES = [
  ...MCP_UI_PROMPT_NAMES,
  ...MCP_CANONICAL_PROMPT_NAMES,
] as const;

export type McpPromptName = (typeof MCP_ALL_PROMPT_NAMES)[number];

export const MCP_HOME_RESOURCE_URI = "wiki://home" as const;
export const MCP_NODE_RESOURCE_URI_PREFIX = "wiki://node/" as const;
export const MCP_NODE_RESOURCE_URI_TEMPLATE = "wiki://node/{id}" as const;

// ============================================================================
// SEP-1865 MCP Apps UI Surface & Antigravity Entrypoints (`D013`, `WOS-96`)
// ============================================================================

/** SEP-1865 MCP extension identifier (`io.modelcontextprotocol/ui`). */
export const MCP_APP_EXTENSION_ID = "io.modelcontextprotocol/ui" as const;

/** SEP-1865 HTML resource MIME type (`text/html;profile=mcp-app`). */
export const MCP_APP_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app" as const;

/** SEP-1865 `ui/initialize` protocol version negotiated between guest iframe and host. */
export const MCP_APP_PROTOCOL_VERSION = "2026-01-26" as const;

/** Canonical `ui://` resource URI serving the standalone `WikiWebShell` bundle. */
export const MCP_APP_WORKSPACE_RESOURCE_URI = "ui://wikiwiz/workspace" as const;

/** Legacy flat tool `_meta` key preserved alongside `_meta.ui.resourceUri` for host compatibility. */
export const MCP_APP_LEGACY_RESOURCE_URI_META_KEY = "ui/resourceUri" as const;

/** Google Antigravity 2.0 UI entrypoint metadata key (`global` sidebar + `aux_pane` side pane). */
export const ANTIGRAVITY_UI_META_KEY = "com.google.antigravity/ui" as const;

/** Google Antigravity 2.0 `ui/message` metadata key carrying `{ target: "new" | "current" }`. */
export const ANTIGRAVITY_MESSAGE_META_KEY = "com.google.antigravity/message" as const;

/** OpenAI MCP Extensions UI metadata key (`entrypoints`, `availableDisplayModes`, `preferredDisplayMode`). */
export const OPENAI_UI_META_KEY = "openai/ui" as const;

/** OpenAI MCP Extensions icon rendering hint (`"monochrome"` for sidebar/thread entrypoints). */
export const OPENAI_ICON_STYLE_META_KEY = "openai/iconStyle" as const;

/** OpenAI MCP Extensions `ui/message` metadata key carrying `{ target: "active" | "new", send?: boolean }`. */
export const OPENAI_MESSAGE_META_KEY = "openai/message" as const;

/** Compact 3-node WikiWiz mark rendered as SVG data URIs for MCP hosts (default + light + dark). */
function buildMonochromeWikiWizSvg(stroke: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none"><path d="M5.6 5.6L14.6 9.2M5.6 5.6L7.5 14.6M7.5 14.6L14.6 9.2" stroke="${stroke}" stroke-width="1.75" stroke-linecap="round"/><circle cx="5.6" cy="5.6" r="2.4" fill="${stroke}"/><circle cx="14.6" cy="9.2" r="2.4" fill="${stroke}"/><circle cx="7.5" cy="14.6" r="2.4" fill="${stroke}"/></svg>`;
}

export interface McpIconDescriptor {
  readonly src: string;
  readonly mimeType?: string;
  readonly sizes?: readonly string[];
  readonly theme?: "light" | "dark";
}

export const WIKIWIZ_MCP_MONOCHROME_ICONS: readonly McpIconDescriptor[] = [
  {
    src: `data:image/svg+xml,${encodeURIComponent(buildMonochromeWikiWizSvg("#3B82F6"))}`,
    mimeType: "image/svg+xml",
    sizes: ["any"],
  },
  {
    src: `data:image/svg+xml,${encodeURIComponent(buildMonochromeWikiWizSvg("#27272a"))}`,
    mimeType: "image/svg+xml",
    sizes: ["any"],
    theme: "light",
  },
  {
    src: `data:image/svg+xml,${encodeURIComponent(buildMonochromeWikiWizSvg("#f4f4f5"))}`,
    mimeType: "image/svg+xml",
    sizes: ["any"],
    theme: "dark",
  },
] as const;

/** Model- and user-facing MCP App launcher/navigation tool (all arguments optional). */
export const WIKIWIZ_MCP_OPEN_TOOL_NAME = "wikiwiz_open" as const;

/** Dedicated OpenAI global sidebar entrypoint (`visibility: ["app"]`, zero model token overhead). */
export const WIKIWIZ_MCP_SIDEBAR_TOOL_NAME = "wikiwiz_sidebar" as const;

/** Dedicated OpenAI thread side-panel entrypoint (`visibility: ["app"]`, zero model token overhead). */
export const WIKIWIZ_MCP_PANEL_TOOL_NAME = "wikiwiz_panel" as const;

/** App-only read-only RPC transport tool (`visibility: ["app"]`, `readOnlyHint: true`). */
export const WIKIWIZ_MCP_UI_QUERY_TOOL_NAME = "wikiwiz_ui_query" as const;

/** App-only mutating RPC transport tool (`visibility: ["app"]`, `readOnlyHint: false`). */
export const WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME = "wikiwiz_ui_mutate" as const;

/** Environment override controlling MCP Apps UI tool/resource advertisement. */
export const WIKIWIZ_MCP_UI_APPS_ENV_VAR = "WIKIWIZ_MCP_UI_APPS" as const;

/** DOM container IDs in the `ui://wikiwiz/workspace` HTML document. */
export const WIKIWIZ_MCP_APP_ROOT_ID = "wikiwiz-mcp-app-root" as const;
export const WIKIWIZ_MCP_APP_BOOT_ID = "wikiwiz-mcp-app-boot" as const;
export const WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE = "data-ww-color-scheme" as const;

/** Maximum concurrent `tools/call` RPCs issued by one MCP App view (Antigravity host cap is 24). */
export const WIKIWIZ_MCP_APP_MAX_IN_FLIGHT_CALLS = 16 as const;

export const MCP_UI_APPS_MODES = ["auto", "always", "never"] as const;
export type McpUiAppsMode = (typeof MCP_UI_APPS_MODES)[number];

/** Exhaustive read-only vs mutating classification of all 52 `WikiWizRpcMethod` endpoints. */
export const WIKIWIZ_UI_RPC_ACCESS_BY_METHOD = {
  "workspace.status": "query",
  "nodes.list": "query",
  "nodes.get": "query",
  "atlas.saveNode": "mutate",
  "proposals.list": "query",
  "proposals.getRevision": "query",
  "proposals.submit": "mutate",
  "proposals.review": "mutate",
  "proposals.draftCombined": "mutate",
  "proposals.restoreSuperseded": "mutate",
  "graph.impact": "query",
  "context.compile": "query",
  "telemetry.catchUp": "query",
  "metabolism.runNow": "mutate",
  "search.askCited": "query",
  "prose.simplify": "query",
  "home.bootstrap": "mutate",
  "ai.settings.get": "query",
  "ai.settings.update": "mutate",
  "onboarding.preview": "query",
  "onboarding.run": "mutate",
  "workspace.configureBoundary": "mutate",
  "workspace.configurePlanning": "mutate",
  "workspace.register": "mutate",
  "workspace.commitWiki": "mutate",
  "app.checkUpdate": "query",
  "app.updateSettings": "mutate",
  "storage.getStatus": "query",
  "storage.configure": "mutate",
  "storage.moveLocation": "mutate",
  "storage.syncNow": "mutate",
  "changes.listRecent": "query",
  "changes.undo": "mutate",
  "changes.undoSweep": "mutate",
  "changes.askNextTime": "mutate",
  "approvals.getSettings": "query",
  "approvals.updateSettings": "mutate",
  "workspace.setConnectionEdge": "mutate",
  "workspace.rename": "mutate",
  "workspace.unregister": "mutate",
  "workspace.discoverOpenFolders": "query",
  "workspace.pickFolder": "query",
  "onboarding.initialize": "mutate",
  "ai.saveApiKey": "mutate",
  "ai.deleteApiKey": "mutate",
  "ai.getGlobalSettings": "query",
  "ai.updateGlobalSettings": "mutate",
  "ai.testConnection": "query",
  "ai.listHostModels": "query",
  "ai.handoffAction": "mutate",
  "update.apply": "mutate",
  "app.copyText": "mutate",
} as const satisfies Readonly<Record<WikiWizRpcMethod, "query" | "mutate">>;

/**
 * Planned Sprint 13 Wave 1 MCP Apps UI bridge classifications (`D016`, `WOS-110`).
 * Wave 1 tickets promote each entry into `WIKIWIZ_UI_RPC_ACCESS_BY_METHOD` atomically as its
 * runtime handler is added to `WIKIWIZ_RPC_METHODS`.
 */
export const PLANNED_V1_UI_RPC_ACCESS_BY_METHOD = {
  "workspace.configurePlanning": "mutate",
  "workspace.register": "mutate",
  "app.checkUpdate": "query",
  "app.updateSettings": "mutate",
} as const;

/**
 * Planned Sprint 15 MCP Apps UI bridge classifications (`D018`–`D024`, `WOS-132`).
 * `WOS-138` promotes these entries into `WIKIWIZ_UI_RPC_ACCESS_BY_METHOD` atomically as each
 * runtime handler joins `WIKIWIZ_RPC_METHODS`.
 */
export const PLANNED_SPRINT15_UI_RPC_ACCESS_BY_METHOD = {
  "storage.getStatus": "query",
  "storage.configure": "mutate",
  "storage.moveLocation": "mutate",
  "storage.syncNow": "mutate",
  "changes.listRecent": "query",
  "changes.undo": "mutate",
  "changes.askNextTime": "mutate",
  "approvals.getSettings": "query",
  "approvals.updateSettings": "mutate",
  "workspace.setConnectionEdge": "mutate",
  "workspace.rename": "mutate",
  "workspace.unregister": "mutate",
  "workspace.discoverOpenFolders": "query",
  "workspace.pickFolder": "query",
  "onboarding.initialize": "mutate",
  "ai.saveApiKey": "mutate",
  "ai.deleteApiKey": "mutate",
  "ai.getGlobalSettings": "query",
  "ai.updateGlobalSettings": "mutate",
  "ai.testConnection": "query",
  "ai.listHostModels": "query",
  "ai.handoffAction": "mutate",
} as const satisfies Readonly<Record<Sprint15RpcMethod, "query" | "mutate">>;

export function isSprint15RpcMethodName(value: unknown): value is Sprint15RpcMethod {
  return typeof value === "string" && Object.hasOwn(PLANNED_SPRINT15_UI_RPC_ACCESS_BY_METHOD, value);
}

export function isReadOnlySprint15RpcMethod(method: Sprint15RpcMethod): boolean {
  return PLANNED_SPRINT15_UI_RPC_ACCESS_BY_METHOD[method] === "query";
}

/** Standard MCP roots discovery method & change notification (`D022` §3, `WOS-138`). */
export const MCP_ROOTS_LIST_METHOD = "roots/list" as const;
export const MCP_ROOTS_LIST_CHANGED_NOTIFICATION = "notifications/roots/list_changed" as const;

export interface McpRootDescriptor {
  readonly uri: string;
  readonly name?: string;
}

export interface McpListRootsResult {
  readonly roots: readonly McpRootDescriptor[];
}

/** Returns `true` when MCP client `initialize` `capabilities` advertises `roots`. */
export function clientSupportsMcpRoots(capabilities: unknown): boolean {
  if (typeof capabilities !== "object" || capabilities === null || Array.isArray(capabilities)) {
    return false;
  }
  const roots = (capabilities as { readonly roots?: unknown }).roots;
  return typeof roots === "object" && roots !== null && !Array.isArray(roots);
}

export function isWikiWizRpcMethodName(value: unknown): value is WikiWizRpcMethod {
  return typeof value === "string" && Object.hasOwn(WIKIWIZ_UI_RPC_ACCESS_BY_METHOD, value);
}

export function isReadOnlyWikiWizRpcMethod(method: WikiWizRpcMethod): boolean {
  return WIKIWIZ_UI_RPC_ACCESS_BY_METHOD[method] === "query";
}

/**
 * Inspects MCP `initialize` client `capabilities` for `SEP-1865` (`io.modelcontextprotocol/ui`)
 * support. Accepts either `{ mimeTypes: ["text/html;profile=mcp-app", ...] }` or `{}` when a host
 * advertises the extension key without enumerating MIME types.
 */
export function clientSupportsMcpApps(capabilities: unknown): boolean {
  if (typeof capabilities !== "object" || capabilities === null || Array.isArray(capabilities)) {
    return false;
  }
  const extensions = (capabilities as { readonly extensions?: unknown }).extensions;
  if (typeof extensions !== "object" || extensions === null || Array.isArray(extensions)) {
    return false;
  }
  const uiExt = (extensions as Readonly<Record<string, unknown>>)[MCP_APP_EXTENSION_ID];
  if (typeof uiExt !== "object" || uiExt === null || Array.isArray(uiExt)) {
    return false;
  }
  const mimeTypes = (uiExt as { readonly mimeTypes?: unknown }).mimeTypes;
  if (mimeTypes === undefined) {
    return true;
  }
  return Array.isArray(mimeTypes) && mimeTypes.includes(MCP_APP_RESOURCE_MIME_TYPE);
}

/** Parses `WIKIWIZ_MCP_UI_APPS` environment override (`undefined` when unset/unrecognized). */
export function parseMcpUiAppsModeEnv(raw: unknown): McpUiAppsMode | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "auto") {
    return "auto";
  }
  if (normalized === "1" || normalized === "true" || normalized === "always" || normalized === "on") {
    return "always";
  }
  if (normalized === "0" || normalized === "false" || normalized === "never" || normalized === "off") {
    return "never";
  }
  return undefined;
}

export function resolveMcpUiAppsEnabled(
  mode: McpUiAppsMode,
  clientCapabilities: unknown,
): boolean {
  if (mode === "always") {
    return true;
  }
  if (mode === "never") {
    return false;
  }
  return clientSupportsMcpApps(clientCapabilities);
}

export interface McpImplementationInfo {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly version: string;
  readonly icons?: readonly McpIconDescriptor[];
}

export interface McpServerCapabilities {
  readonly tools?: {
    readonly listChanged?: boolean;
  };
  readonly prompts?: {
    readonly listChanged?: boolean;
  };
  readonly resources?: {
    readonly subscribe?: boolean;
    readonly listChanged?: boolean;
  };
  readonly extensions?: Readonly<Record<string, unknown>>;
}

export interface McpInitializeParams {
  readonly protocolVersion?: string;
  readonly capabilities?: Readonly<Record<string, unknown>>;
  readonly clientInfo?: McpImplementationInfo;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface McpInitializeResult {
  readonly protocolVersion: McpProtocolVersion;
  readonly capabilities: McpServerCapabilities;
  readonly serverInfo: McpImplementationInfo;
  readonly instructions?: string;
}

export interface McpToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface McpToolDescriptor {
  readonly name: WikiWizCanonicalToolName | string;
  readonly title?: string;
  readonly description: string;
  readonly inputSchema: WikiWizJsonSchemaNode;
  readonly outputSchema?: WikiWizJsonSchemaNode;
  readonly annotations?: McpToolAnnotations;
  readonly icons?: readonly McpIconDescriptor[];
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface McpTextContent {
  readonly type: "text";
  readonly text: string;
}

export interface McpCallToolParams {
  readonly name: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
  readonly _meta?: {
    readonly progressToken?: string | number;
    readonly sessionId?: string;
    readonly [key: string]: unknown;
  };
}

export interface McpCallToolResult {
  readonly content: readonly McpTextContent[];
  readonly isError?: boolean;
  readonly structuredContent?: Readonly<Record<string, unknown>>;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface McpPromptArgument {
  readonly name: string;
  readonly description?: string;
  readonly required?: boolean;
}

export interface McpPromptDescriptor {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments?: readonly McpPromptArgument[];
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface McpPromptMessage {
  readonly role: "user" | "assistant";
  readonly content: McpTextContent;
}

export interface McpGetPromptParams {
  readonly name: string;
  readonly arguments?: Readonly<Record<string, string>>;
}

export interface McpGetPromptResult {
  readonly description?: string;
  readonly messages: readonly McpPromptMessage[];
}

export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface McpResourceTemplateDescriptor {
  readonly uriTemplate: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface McpResourceContents {
  readonly uri: string;
  readonly mimeType?: string;
  readonly text: string;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

export interface McpReadResourceParams {
  readonly uri: string;
}

export interface McpReadResourceResult {
  readonly contents: readonly McpResourceContents[];
}

export interface WikiWizMcpServerOptions {
  /** Default workspace path (falls back to `process.cwd()` / nearest vault root). */
  readonly workspacePath?: string;
  /** Session ID used to share `.wikiwiz/telemetry.sqlite` `SessionGuardrailLedger` coverage with `wikiwiz hook pre-tool-use`. */
  readonly sessionId?: string;
  readonly serverName?: string;
  readonly serverTitle?: string;
  readonly serverDescription?: string;
  readonly serverVersion?: string;
  /** Optional custom `$WIKIWIZ_HOME/registry.json` override for isolated multi-workspace tests and global IDE servers. */
  readonly workspaceRegistryPath?: string;
  /** Optional host-neutral LLM adapter (defaults to `createNoopLlmAdapter()`). */
  readonly llm?: WikiWizLlmAdapter;
  /** Optional Plane A background host-agent adapter (`D023`). */
  readonly hostAgentAdapter?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
  /** Optional native OS folder picker callback override (`D022` §3). */
  readonly pickFolder?: WorkspacePickFolderHooks["pickFolder"];
  /** Optional override for whether the host supports a native OS folder picker dialog (`D022` §3). */
  readonly supportsNativePicker?: boolean | (() => boolean);
  /** Optional unified-backup vault matcher for `workspace.discoverOpenFolders` & `onboarding.preview`. */
  readonly matchedBackupSlugResolver?: (folderPath: string) => string | null;
  /**
   * Controls SEP-1865 MCP Apps UI tool/resource advertisement (`"auto"` negotiates via
   * `capabilities.extensions["io.modelcontextprotocol/ui"]`; `"always"` advertises unconditionally;
   * `"never"` disables UI tools). Defaults to `WIKIWIZ_MCP_UI_APPS` env or `"auto"`.
   */
  readonly uiApps?: McpUiAppsMode;
  /** Optional compiled `mcp-app.js` bundle override for offline tests or fast UI iteration. */
  readonly appBundleJs?: string | (() => string);
  /** Optional Layer A host idle & on-open automatic Sweeper configuration (`D023` §6). */
  readonly autoSweep?: AutoSweepServiceOptions;
  /** Diagnostic sink (MUST write strictly to `stderr` in stdio mode so `stdout` carries only JSON-RPC 2.0 frames). */
  readonly onLog?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
}
