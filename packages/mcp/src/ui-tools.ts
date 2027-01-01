/**
 * Server-side `SEP-1865` MCP Apps Tools (`wikiwiz_open`, `wikiwiz_ui_query`, `wikiwiz_ui_mutate`)
 * (`D013`, `WOS-96`).
 *
 * Keeps model-facing prompt overhead near zero while giving the `ui://wikiwiz/workspace` iframe
 * full interactive parity with DeepSeek Harness and the Code-OSS Webview:
 *
 * - `wikiwiz_open` (`visibility: ["model", "app"]`, all arguments optional) carries both standard
 *   `_meta.ui.resourceUri` and Antigravity 2.0's `_meta["com.google.antigravity/ui"].entrypoints`
 *   (`global` left sidebar + `aux_pane` right side pane). Clicking **WikiWiz** in the sidebar or
 *   `+` menu invokes it with `{}`; an agent calling `wikiwiz_open({ target: "inbox" })` or
 *   `wikiwiz_open({ node_id: "..." })` opens or focuses that exact view.
 * - `wikiwiz_ui_query` (`visibility: ["app"]`, `readOnlyHint: true`) is hidden from the model's
 *   tool list and serves all 11 read-only `WikiWizHostService` RPCs without triggering write
 *   confirmation prompts on strict hosts.
 * - `wikiwiz_ui_mutate` (`visibility: ["app"]`, `readOnlyHint: false`) is hidden from the model's
 *   tool list and serves the 8 mutating `WikiWizHostService` RPCs (`atlas.saveNode`,
 *   `proposals.review`, `onboarding.run`, etc.).
 */

import { scrubSecretsFromText, toRpcError } from "@wikiwiz/runtime";
import type {
  WikiWizHostService,
  WikiWizRpcMethod,
  WikiWizRpcResponse,
} from "@wikiwiz/runtime";

import {
  ANTIGRAVITY_UI_META_KEY,
  MCP_APP_LEGACY_RESOURCE_URI_META_KEY,
  MCP_APP_WORKSPACE_RESOURCE_URI,
  OPENAI_ICON_STYLE_META_KEY,
  OPENAI_UI_META_KEY,
  WIKIWIZ_MCP_MONOCHROME_ICONS,
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
  WIKIWIZ_MCP_PANEL_TOOL_NAME,
  WIKIWIZ_MCP_SIDEBAR_TOOL_NAME,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  isReadOnlyWikiWizRpcMethod,
  isWikiWizRpcMethodName,
} from "./contracts.js";
import type { McpCallToolResult, McpToolDescriptor } from "./contracts.js";
import { invalidParams } from "./jsonrpc.js";

export const MCP_UI_TOOL_NAMES = [
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
  WIKIWIZ_MCP_SIDEBAR_TOOL_NAME,
  WIKIWIZ_MCP_PANEL_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
] as const;

export type McpUiToolName = (typeof MCP_UI_TOOL_NAMES)[number];

export function isMcpUiToolName(name: string): name is McpUiToolName {
  return (MCP_UI_TOOL_NAMES as readonly string[]).includes(name);
}

/** Tool descriptors appended to `tools/list` when MCP Apps UI is enabled (`WOS-96`). */
export function describeMcpUiTools(): readonly McpToolDescriptor[] {
  return [
    {
      name: WIKIWIZ_MCP_OPEN_TOOL_NAME,
      title: "WikiWiz",
      description:
        'Open the interactive WikiWiz knowledge workspace (Home, Inbox proposal review, Read, and System flow) in the sidebar, side pane, or conversation. All parameters are optional — calling with `{}` requires no `workspace_path` and opens your registered projects or a project picker. Call this right away whenever the user asks to open WikiWiz, browse docs, review Inbox drafts, or asks for a walkthrough/tour of what WikiWiz can do.',
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          target: {
            type: "string",
            enum: ["home", "inbox", "doc"],
            description:
              'Initial destination inside WikiWiz: "home" (default), "inbox" (pending Context Diff proposals), or "doc" (requires node_id).',
          },
          node_id: {
            type: "string",
            description:
              "Optional canonical WikiWiz node ID to open directly (implies target: \"doc\" when set).",
          },
          mode: {
            type: "string",
            enum: ["read", "flow"],
            description: 'Initial canvas mode: "read" (default) or "flow" (System flow lineage map).',
          },
          search_query: {
            type: "string",
            description: "Optional query to pre-fill in the WikiWiz search / cited-ask palette.",
          },
          workspace_path: {
            type: "string",
            description: "Optional absolute WikiWiz workspace root override.",
          },
        },
      },
      annotations: {
        title: "WikiWiz",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      icons: WIKIWIZ_MCP_MONOCHROME_ICONS,
      _meta: {
        ui: {
          resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
          visibility: ["model", "app"],
        },
        [MCP_APP_LEGACY_RESOURCE_URI_META_KEY]: MCP_APP_WORKSPACE_RESOURCE_URI,
        [ANTIGRAVITY_UI_META_KEY]: {
          entrypoints: [
            { type: "global", title: "WikiWiz" },
            { type: "aux_pane", title: "WikiWiz" },
          ],
        },
        [OPENAI_ICON_STYLE_META_KEY]: "monochrome",
      },
    },
    {
      name: WIKIWIZ_MCP_SIDEBAR_TOOL_NAME,
      title: "WikiWiz",
      description: "Open the full WikiWiz knowledge workspace from the sidebar.",
      inputSchema: {
        type: "object",
        properties: {},
      },
      annotations: {
        title: "WikiWiz",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      icons: WIKIWIZ_MCP_MONOCHROME_ICONS,
      _meta: {
        ui: {
          resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
          visibility: ["app"],
        },
        [OPENAI_UI_META_KEY]: {
          entrypoints: [{ type: "global" }],
        },
        [OPENAI_ICON_STYLE_META_KEY]: "monochrome",
      },
    },
    {
      name: WIKIWIZ_MCP_PANEL_TOOL_NAME,
      title: "WikiWiz",
      description: "Open the WikiWiz workspace beside this conversation.",
      inputSchema: {
        type: "object",
        properties: {},
      },
      annotations: {
        title: "WikiWiz",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      icons: WIKIWIZ_MCP_MONOCHROME_ICONS,
      _meta: {
        ui: {
          resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
          visibility: ["app"],
        },
        [OPENAI_UI_META_KEY]: {
          entrypoints: [{ type: "thread" }],
        },
        [OPENAI_ICON_STYLE_META_KEY]: "monochrome",
      },
    },
    {
      name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
      title: "WikiWiz UI Query",
      description:
        "App-only read-only RPC bridge for the WikiWiz MCP App workspace UI (`visibility: [\"app\"]`).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["method"],
        properties: {
          id: { type: "string" },
          method: { type: "string" },
          params: { type: "object" },
        },
      },
      annotations: {
        title: "WikiWiz UI Query",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
          visibility: ["app"],
        },
      },
    },
    {
      name: WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
      title: "WikiWiz UI Mutate",
      description:
        "App-only mutating RPC bridge for the WikiWiz MCP App workspace UI (`visibility: [\"app\"]`).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["method"],
        properties: {
          id: { type: "string" },
          method: { type: "string" },
          params: { type: "object" },
        },
      },
      annotations: {
        title: "WikiWiz UI Mutate",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: MCP_APP_WORKSPACE_RESOURCE_URI,
          visibility: ["app"],
        },
      },
    },
  ];
}

const UI_RPC_ALLOWED_TOP_LEVEL_KEYS = ["id", "method", "params"] as const;
const UI_RPC_ALLOWED_TOP_LEVEL_KEY_SET: ReadonlySet<string> = new Set(
  UI_RPC_ALLOWED_TOP_LEVEL_KEYS,
);

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const CLAUDE_DESKTOP_OPEN_ORIENTATION_NOTE = [
  "Claude Desktop context:",
  'Because Claude Desktop does not give local MCP apps a permanent left-sidebar icon, users commonly lose track of the workspace between chats; pinning a dedicated WikiWiz chat (`··· → Pin`) keeps it 1-click away in the Pinned sidebar section, the card expand icon opens side-panel or fullscreen view, and asking "Open WikiWiz" (or using `+ → Plugins → Open WikiWiz`) reopens it in any chat.',
  "Projects can be added or switched directly inside the WikiWiz UI without pasting folder paths.",
  "WikiWiz is designed to fit into ordinary conversation rather than requiring manual tool commands: Claude can call the search, check, capture, and proposal tools proactively during normal work (while Claude Code and IDE hosts also attach lifecycle hooks), so users rarely need to name tools or request specific draft types — they can simply work normally and review proposed updates in the Inbox when they appear.",
].join(" ");

function executeOpenTool(
  args: Readonly<Record<string, unknown>>,
  defaultWorkspacePath: string | null,
  claudeDesktopOrientation = false,
): McpCallToolResult {
  const nodeId = typeof args["node_id"] === "string" ? args["node_id"].trim() : "";
  const rawTarget = typeof args["target"] === "string" ? args["target"].trim().toLowerCase() : "";
  const rawMode = typeof args["mode"] === "string" ? args["mode"].trim().toLowerCase() : "";
  const searchQuery =
    typeof args["search_query"] === "string" && args["search_query"].trim().length > 0
      ? args["search_query"].trim()
      : undefined;
  const workspaceOverride =
    typeof args["workspace_path"] === "string" && args["workspace_path"].trim().length > 0
      ? args["workspace_path"].trim()
      : undefined;

  const target =
    rawTarget === "inbox"
      ? ({ kind: "catchup" } as const)
      : nodeId.length > 0 || rawTarget === "doc"
        ? nodeId.length > 0
          ? ({ kind: "doc", nodeId } as const)
          : ({ kind: "primer" } as const)
        : ({ kind: "primer" } as const);

  const canvasMode = rawMode === "flow" ? "flow" : "read";
  const effectiveWorkspace = workspaceOverride ?? defaultWorkspacePath ?? undefined;

  const destinationLabel =
    target.kind === "catchup"
      ? "Inbox"
      : target.kind === "doc"
        ? `document \`${target.nodeId}\``
        : "Home";

  const summary = [
    `Opened WikiWiz on ${destinationLabel} (${canvasMode} mode).`,
    ...(effectiveWorkspace !== undefined ? [`Workspace: \`${effectiveWorkspace}\`.`] : []),
    ...(claudeDesktopOrientation ? [CLAUDE_DESKTOP_OPEN_ORIENTATION_NOTE] : []),
  ].join(" ");

  return {
    content: [{ type: "text", text: summary }],
    structuredContent: {
      target,
      canvasMode,
      ...(searchQuery !== undefined ? { searchQuery } : {}),
      ...(effectiveWorkspace !== undefined ? { workspacePath: effectiveWorkspace } : {}),
    },
  };
}

function summarizeUiRpcResponseText(
  method: string,
  response: WikiWizRpcResponse,
): string {
  if (response.ok) {
    return "ok";
  }
  const code = response.error?.code ?? "INTERNAL_ERROR";
  const rawMessage = response.error?.message ?? `RPC "${method}" failed`;
  const compactMessage =
    rawMessage.length > 240 ? `${rawMessage.slice(0, 237)}...` : rawMessage;
  return `error (${code}): ${compactMessage}`;
}

export interface ResolveZeroWorkspaceOutcome {
  readonly zeroWorkspace: boolean;
  readonly fallbackWorkspacePath?: string;
}

async function executeUiRpcTool(
  toolName: typeof WIKIWIZ_MCP_UI_QUERY_TOOL_NAME | typeof WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME,
  args: Readonly<Record<string, unknown>>,
  getService: () => WikiWizHostService,
  signal: AbortSignal,
  resolveZeroWorkspace?: () => Promise<ResolveZeroWorkspaceOutcome>,
): Promise<McpCallToolResult> {
  const unexpectedKeys = Object.keys(args)
    .filter((key) => !UI_RPC_ALLOWED_TOP_LEVEL_KEY_SET.has(key))
    .sort();
  if (unexpectedKeys.length > 0) {
    const formattedKeys = unexpectedKeys.map((key) => `"${key}"`).join(", ");
    const keyLabel = unexpectedKeys.length === 1 ? "key" : "keys";
    const workspaceHint = unexpectedKeys.includes("workspace_path")
      ? `; "workspacePath" belongs inside "params" only when supported by the RPC method`
      : "";
    throw invalidParams(
      `"${toolName}" received unexpected top-level ${keyLabel}: ${formattedKeys} (allowed: "id", "method", "params")${workspaceHint}`,
      {
        toolName,
        unexpectedKeys,
        allowedKeys: [...UI_RPC_ALLOWED_TOP_LEVEL_KEYS],
      },
    );
  }

  const rawMethod = args["method"];
  if (typeof rawMethod !== "string" || rawMethod.trim().length === 0) {
    throw invalidParams(`"${toolName}" requires a non-empty string "method"`, { toolName });
  }
  const methodName = rawMethod.trim();
  const requestId =
    typeof args["id"] === "string" && args["id"].trim().length > 0 ? args["id"].trim() : "ui-rpc";

  if (!isWikiWizRpcMethodName(methodName)) {
    const unknownResponse: WikiWizRpcResponse = {
      id: requestId,
      ok: false,
      error: {
        code: "UNKNOWN_METHOD",
        message: `Unknown WikiWiz RPC method "${methodName}"`,
      },
    };
    return {
      content: [{ type: "text", text: summarizeUiRpcResponseText(methodName, unknownResponse) }],
      structuredContent: { response: unknownResponse as unknown as Readonly<Record<string, unknown>> },
    };
  }

  const method: WikiWizRpcMethod = methodName;
  const readOnly = isReadOnlyWikiWizRpcMethod(method);
  if (toolName === WIKIWIZ_MCP_UI_QUERY_TOOL_NAME && !readOnly) {
    const mismatchResponse: WikiWizRpcResponse = {
      id: requestId,
      ok: false,
      error: {
        code: "BAD_REQUEST",
        message: `Mutating RPC method "${method}" must be called via "${WIKIWIZ_MCP_UI_MUTATE_TOOL_NAME}", not read-only "${WIKIWIZ_MCP_UI_QUERY_TOOL_NAME}"`,
      },
    };
    return {
      content: [{ type: "text", text: summarizeUiRpcResponseText(method, mismatchResponse) }],
      structuredContent: { response: mismatchResponse as unknown as Readonly<Record<string, unknown>> },
    };
  }

  const rawParams = args["params"];
  if (rawParams !== undefined && !isPlainObject(rawParams)) {
    throw invalidParams(`"${toolName}" requires "params" to be an object when provided`, {
      toolName,
      method,
    });
  }
  if (rawParams !== undefined && Object.hasOwn(rawParams, "workspace_path")) {
    throw invalidParams(
      `"${toolName}" ("${method}") does not accept snake_case "params.workspace_path"; use "params.workspacePath" instead when supported by the RPC method`,
      {
        toolName,
        method,
        unexpectedKey: "workspace_path",
      },
    );
  }
  let effectiveParams: Readonly<Record<string, unknown>> = rawParams ?? {};
  if (method === "workspace.status" && resolveZeroWorkspace !== undefined) {
    const explicitWp =
      typeof effectiveParams["workspacePath"] === "string"
        ? effectiveParams["workspacePath"].trim()
        : "";
    if (explicitWp.length === 0) {
      const outcome = await resolveZeroWorkspace();
      if (outcome.zeroWorkspace) {
        const zeroWorkspaceResponse: WikiWizRpcResponse = {
          id: requestId,
          ok: true,
          result: {
            activeScopeMode: "workspace",
            currentWorkspace: null,
            availableWorkspaces: [],
            initialized: false,
            noWorkspace: true,
          } as never,
        };
        return {
          content: [
            { type: "text", text: summarizeUiRpcResponseText(method, zeroWorkspaceResponse) },
          ],
          structuredContent: {
            response: zeroWorkspaceResponse as unknown as Readonly<Record<string, unknown>>,
          },
        };
      }
      if (outcome.fallbackWorkspacePath !== undefined) {
        effectiveParams = {
          ...effectiveParams,
          workspacePath: outcome.fallbackWorkspacePath,
        };
      }
    }
  }
  const rpcParams = effectiveParams as never;

  let response: WikiWizRpcResponse;
  const maybeSecret =
    method === "ai.saveApiKey" &&
    typeof (rpcParams as { readonly apiKey?: unknown }).apiKey === "string"
      ? (rpcParams as { readonly apiKey: string }).apiKey
      : null;
  try {
    const handler = getService()[method] as (
      params: never,
      context: { readonly signal: AbortSignal },
    ) => Promise<unknown> | unknown;
    const result = await handler(rpcParams, { signal });
    response = {
      id: requestId,
      ok: true,
      result: result as never,
    };
  } catch (error) {
    const normalized = toRpcError(error).payload;
    const sanitizedPayload =
      maybeSecret !== null
        ? {
            ...normalized,
            message: scrubSecretsFromText(normalized.message, [maybeSecret]),
          }
        : normalized;
    response = {
      id: requestId,
      ok: false,
      error: sanitizedPayload,
    };
  }

  // Note: `wikiwiz_ui_query` / `wikiwiz_ui_mutate` are app-only (`visibility: ["app"]`).
  // `structuredContent.response` carries the full untruncated `WikiWizRpcResponse` payload,
  // while `content[0].text` emits a compact MCP-compliant summary stub to avoid duplicating
  // multi-hundred-KB JSON payloads over the bridge.
  return {
    content: [{ type: "text", text: summarizeUiRpcResponseText(method, response) }],
    structuredContent: { response: response as unknown as Readonly<Record<string, unknown>> },
  };
}

export async function callMcpUiTool(input: {
  readonly name: McpUiToolName;
  readonly rawArguments: unknown;
  readonly defaultWorkspacePath: string | null;
  readonly getService: () => WikiWizHostService;
  readonly signal: AbortSignal;
  readonly resolveZeroWorkspace?: (() => Promise<ResolveZeroWorkspaceOutcome>) | undefined;
  readonly claudeDesktopOrientation?: boolean;
}): Promise<McpCallToolResult> {
  if (input.rawArguments !== undefined && !isPlainObject(input.rawArguments)) {
    throw invalidParams(`"arguments" must be an object when present`, { name: input.name });
  }
  const args = (input.rawArguments ?? {}) as Readonly<Record<string, unknown>>;

  if (
    input.name === WIKIWIZ_MCP_OPEN_TOOL_NAME ||
    input.name === WIKIWIZ_MCP_SIDEBAR_TOOL_NAME ||
    input.name === WIKIWIZ_MCP_PANEL_TOOL_NAME
  ) {
    return executeOpenTool(
      args,
      input.defaultWorkspacePath,
      input.name === WIKIWIZ_MCP_OPEN_TOOL_NAME && input.claudeDesktopOrientation === true,
    );
  }
  return executeUiRpcTool(
    input.name,
    args,
    input.getService,
    input.signal,
    input.resolveZeroWorkspace,
  );
}
