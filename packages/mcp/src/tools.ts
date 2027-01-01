/**
 * The 6 canonical pull-first tools, published over MCP (`D007`, `D013`, `WOS-203`).
 *
 * `@wikiwiz/mcp` publishes no tool logic of its own. It reuses the exact
 * `WikiWizToolDefinition` objects `@wikiwiz/runtime` builds once for every harness, so the compiled
 * `inputSchema`, the rendered Markdown, and the pruner budget a model sees over MCP are
 * byte-identical to a DSH session on the same vault. This module is the *transport adapter*: it
 * adds MCP tool annotations, maps the runtime's structured result onto `McpCallToolResult`, and
 * enforces the `< 8,000`-char pruner ceiling on every text block.
 *
 * Contract notes:
 *
 * - A **tool execution** failure is `isError: true` with a human-readable text block (MCP
 *   convention), never a JSON-RPC error frame; only malformed *request params* are `-32602`.
 * - `structuredContent` is deliberately not synthesized: the runtime's `value` is an internal
 *   result object, and duplicating it would double the payload of the biggest responses for no
 *   consumer.
 * - Records `wikiwiz_check` / `node_read` coverage on the shared `SessionGuardrailLedger`, which is
 *   what makes a guarded `edit` in a sibling process unblock (`D012`).
 */

import {
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  WikiWizHostError,
  compactJson,
  createWikiWizToolDefinitions,
  inlineText,
  truncateForPruner,
} from "@wikiwiz/runtime";
import type {
  HostToolDependencies,
  WikiWizCanonicalToolName,
  WikiWizToolCallContext,
  WikiWizToolDefinition,
} from "@wikiwiz/runtime";

import type { McpCallToolParams, McpCallToolResult, McpToolDescriptor } from "./contracts.js";
import { invalidParams } from "./jsonrpc.js";

/**
 * Per-tool MCP presentation metadata (`tools/list`).
 *
 * Titles and hints are transport-level and therefore MCP-owned: the runtime contract intentionally
 * carries no presentation strings, so every harness is free to describe the same tool in its own
 * vocabulary. Read-only hints cover the four readers plus the coverage-recording `wikiwiz_check`;
 * `proposals_submit` stages into `.wikiwiz/staging.sqlite` and `wikiwiz_capture` writes exploratory
 * notes under `wiki/notes/`, so both are non-read-only and non-idempotent.
 */
const TOOL_ANNOTATIONS: Readonly<
  Record<WikiWizCanonicalToolName, { readonly title: string; readonly writes: boolean }>
> = {
  wikiwiz_search: { title: "Search WikiWiz nodes (BM25 + scopes)", writes: false },
  node_read: { title: "Read a canonical WikiWiz node", writes: false },
  graph_impact: { title: "Inspect WikiWiz lineage and impact", writes: false },
  wikiwiz_check: { title: "Verify governing guardrails", writes: false },
  wikiwiz_capture: { title: "Capture steering, insight, or a runtime trap", writes: true },
  proposals_submit: { title: "Stage a Context Diff proposal", writes: true },
};

/** One server's published tool surface (`tools/list` order = the locked registry order). */
export interface McpToolCatalog {
  readonly descriptors: readonly McpToolDescriptor[];
  readonly definitions: readonly WikiWizToolDefinition<any, any>[];
}

/**
 * Builds the MCP tool catalog from the runtime's locked registry.
 *
 * Order is preserved from `createWikiWizToolDefinitions` (the same locked order every harness
 * publishes), so `tools/list` is stable and KV-cache friendly across harnesses.
 */
export function createMcpToolCatalog(
  dependencies: HostToolDependencies,
): McpToolCatalog {
  return describeMcpTools(createWikiWizToolDefinitions(dependencies));
}

/**
 * Annotates already-built tool definitions for MCP (`tools/list`).
 *
 * Kept separate from {@link createMcpToolCatalog} so an offline test (or a future host with its own
 * registry) can publish the same descriptors without constructing SQLite-backed dependencies.
 */
export function describeMcpTools(
  definitions: readonly WikiWizToolDefinition<any, any>[],
): McpToolCatalog {
  const descriptors = definitions.map((definition): McpToolDescriptor => {
    const presentation = TOOL_ANNOTATIONS[definition.name];
    return {
      name: definition.name,
      description: definition.description,
      inputSchema: definition.inputSchema,
      annotations: {
        title: presentation.title,
        readOnlyHint: !presentation.writes,
        destructiveHint: false,
        idempotentHint: !presentation.writes,
        // Every tool reads or writes this repository only: no network, no third-party service.
        openWorldHint: false,
      },
    };
  });
  return { descriptors, definitions };
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Clips one text block to the pruner ceiling and returns the MCP content block. */
function toTextBlock(text: string): { readonly type: "text"; readonly text: string } {
  return { type: "text", text: truncateForPruner(text, WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS).text };
}

function serializeFallbackDiagnostic(value: object): string | null {
  try {
    const raw: unknown = compactJson(value);
    const text = typeof raw === "string" ? inlineText(raw) : "";
    return text.length > 0 && text !== "{}" ? text : null;
  } catch {
    return "[unserializable diagnostic]";
  }
}

/** Formats one entry from `WikiWizHostError.details.diagnostics` as a compact single line. */
function formatDiagnosticEntry(entry: unknown): string | null {
  if (entry === null || entry === undefined) {
    return null;
  }
  if (typeof entry === "string") {
    const text = inlineText(entry);
    return text.length > 0 ? text : null;
  }
  if (isPlainObject(entry)) {
    const line =
      typeof entry["line"] === "number" && Number.isFinite(entry["line"])
        ? Math.trunc(entry["line"])
        : null;
    const code = typeof entry["code"] === "string" ? inlineText(entry["code"]) : "";
    const message = typeof entry["message"] === "string" ? inlineText(entry["message"]) : "";
    const relativePath =
      typeof entry["relativePath"] === "string" ? inlineText(entry["relativePath"]) : "";
    const prefixParts: string[] = [];
    if (line !== null) {
      prefixParts.push(`line ${line}`);
    }
    if (code.length > 0) {
      prefixParts.push(`[${code}]`);
    }
    const prefix = prefixParts.join(" ");
    const body =
      prefix.length > 0 && message.length > 0
        ? `${prefix}: ${message}`
        : message.length > 0
          ? message
          : prefix;
    if (body.length > 0) {
      return relativePath.length > 0 ? `${body} (${relativePath})` : body;
    }
    if (relativePath.length > 0) {
      return relativePath;
    }
    return Object.keys(entry).length === 0 ? null : serializeFallbackDiagnostic(entry);
  }
  if (typeof entry === "object") {
    return serializeFallbackDiagnostic(entry);
  }
  const text = inlineText(String(entry));
  return text.length > 0 ? text : null;
}

/** Extracts formatted `- diagnostics:` bullet lines when a host error carries a diagnostics array. */
function formatDiagnosticLines(error: unknown): readonly string[] {
  if (
    !(error instanceof WikiWizHostError) ||
    !isPlainObject(error.details) ||
    !Array.isArray(error.details["diagnostics"])
  ) {
    return [];
  }
  const formatted: string[] = [];
  for (const entry of error.details["diagnostics"]) {
    const line = formatDiagnosticEntry(entry);
    if (line !== null) {
      formatted.push(`  - ${line}`);
    }
  }
  return formatted.length === 0 ? [] : ["- diagnostics:", ...formatted];
}

/** Renders a failed tool call as an MCP `isError: true` result (never as an exception). */
function renderToolFailure(
  toolName: string,
  error: unknown,
  options?: Pick<McpToolCallOptions, "uiAppsActive">,
): McpCallToolResult {
  const code = error instanceof WikiWizHostError ? error.code : null;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "The tool failed with a non-Error value.";
  const isMissingWorkspaceError = code === "BAD_REQUEST" && /requires a workspace/iu.test(message);
  const retryHint =
    options?.uiAppsActive === true && isMissingWorkspaceError
      ? 'No project is bound to this chat yet. Call `wikiwiz_open` with `{}` to open the interactive WikiWiz workspace (where the user can pick or add a project without pasting a path), or pass an explicit `workspace_path` if the user already gave one.'
      : toolName === "wikiwiz_search"
        ? "Fix the call arguments and retry."
        : "Fix the call arguments and retry, or fall back to `wikiwiz_search` to discover valid IDs.";
  const lines = [
    `# ${toolName}: failed`,
    "",
    ...(code === null ? [] : [`- code: ${code}`]),
    `- message: ${message}`,
    ...formatDiagnosticLines(error),
    "",
    retryHint,
  ];
  return { content: [toTextBlock(lines.join("\n"))], isError: true };
}

/** Optional per-call policy hooks the server layers over the runtime tools (`D012`). */
export interface McpToolCallOptions {
  /**
   * Authorizes one `workspace_path` override. Throwing rejects the call with an `isError` result the
   * model can read and correct — a boundary violation is a tool-argument problem, not a transport
   * failure. Omitted by hosts that have no override surface (the DSH host).
   */
  readonly authorizeWorkspacePath?: (requested: string) => void;
  /**
   * When true (hosts without a permanent sidebar pin such as Claude Desktop with SEP-1865 UI),
   * appends one concise next-step line after staging a pending Inbox draft so the model surfaces
   * `wikiwiz_open({ target: "inbox" })` proactively at the end of the turn.
   */
  readonly proactiveInboxHint?: boolean;
  /**
   * When true (`SEP-1865` MCP Apps UI negotiated), steers missing-workspace `BAD_REQUEST` errors
   * toward `wikiwiz_open({})` instead of telling the user to paste a raw folder path (`D022`).
   */
  readonly uiAppsActive?: boolean;
}

const PROACTIVE_INBOX_SURFACING_HINT =
  'Next: Call `wikiwiz_open` with `{ "target": "inbox" }` once at the end of this turn so the user can review and approve pending Inbox drafts in the WikiWiz UI.';

function stagedPendingInboxProposal(toolName: string, value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  if (value["routingTier"] === "auto-saved") {
    return false;
  }
  if (toolName === "proposals_submit") {
    return value["status"] === "pending" && typeof value["proposalId"] === "string";
  }
  if (toolName === "wikiwiz_capture") {
    return value["outcome"] === "staged-proposal" && typeof value["proposalId"] === "string";
  }
  return false;
}

/**
 * Executes one `tools/call`.
 *
 * Throws {@link McpJsonRpcError} (`-32602`) only for malformed *params* (unknown tool name,
 * non-object `arguments`); every runtime failure becomes `isError: true`, matching the MCP
 * convention that a tool error is data the model should see, not a broken transport.
 */
export async function callMcpTool(
  catalog: McpToolCatalog,
  params: unknown,
  context: WikiWizToolCallContext,
  options: McpToolCallOptions = {},
): Promise<McpCallToolResult> {
  if (!isPlainObject(params)) {
    throw invalidParams(`"tools/call" requires an object params payload`);
  }
  const call = params as unknown as McpCallToolParams;
  const name = typeof call.name === "string" ? call.name.trim() : "";
  if (name.length === 0) {
    throw invalidParams(`"tools/call" requires a non-empty "name"`);
  }
  const definition = catalog.definitions.find((candidate) => candidate.name === name);
  if (definition === undefined) {
    throw invalidParams(
      `unknown tool "${name}"; call "tools/list" for the 6 canonical WikiWiz tools`,
      { name, available: catalog.definitions.map((candidate) => candidate.name) },
    );
  }

  const rawArguments = call.arguments;
  if (rawArguments !== undefined && !isPlainObject(rawArguments)) {
    throw invalidParams(`"arguments" must be an object when present`, { name });
  }
  const args = (rawArguments ?? {}) as Readonly<Record<string, unknown>>;

  // `D012`: a `workspace_path` override is a cross-workspace read request, so it is authorized
  // before the tool runs. A walled-garden vault denies every override; `inherits`/`peers` allow only
  // their declared links.
  if (options.authorizeWorkspacePath !== undefined) {
    const requested = args["workspace_path"];
    if (typeof requested === "string" && requested.trim().length > 0) {
      try {
        options.authorizeWorkspacePath(requested.trim());
      } catch (error) {
        return renderToolFailure(name, error);
      }
    }
  }

  try {
    const result = await definition.execute(args, context);
    const shouldAppendInboxHint =
      options.proactiveInboxHint === true &&
      result.isError !== true &&
      stagedPendingInboxProposal(name, result.value);
    const content = result.content.map((block, index) => {
      const isLast = index === result.content.length - 1;
      const text =
        shouldAppendInboxHint && isLast
          ? `${block.text}\n\n${PROACTIVE_INBOX_SURFACING_HINT}`
          : block.text;
      return toTextBlock(text);
    });
    return content.length === 0
      ? {
          content: [
            toTextBlock(
              shouldAppendInboxHint
                ? `# ${name}: staged\n\n${PROACTIVE_INBOX_SURFACING_HINT}`
                : `# ${name}: no content`,
            ),
          ],
        }
      : { content, ...(result.isError === true ? { isError: true } : {}) };
  } catch (error) {
    return renderToolFailure(name, error, options);
  }
}
