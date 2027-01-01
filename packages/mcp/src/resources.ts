/**
 * MCP vault resources (`D008`, `D013`).
 *
 * Two read surfaces:
 *
 * - `wiki://home` — this workspace's governed home story (`wiki/home.md`, `id: home`).
 * - `wiki://node/<id>` — one node's full canonical Markdown (also advertised as the
 *   `wiki://node/{id}` URI **template**, so clients can expand it instead of guessing URIs).
 *
 * Both are served through the `node_read` tool definition at `L2`, which is what guarantees the
 * acceptance criterion's "canonical `refs/heads/main` + primary-vault dirty overlay": the overlay,
 * the `L0`/`L1` digests, and the tree read all come from the one runtime path the model-facing
 * tools already use, instead of a parallel resource reader that could drift.
 */

import { HOME_NODE_ID } from "@wikiwiz/runtime";
import type { WikiWizToolCallContext, WikiWizToolDefinition } from "@wikiwiz/runtime";

import { renderMcpAppHtml } from "./app-html.js";
import {
  MCP_APP_RESOURCE_MIME_TYPE,
  MCP_APP_WORKSPACE_RESOURCE_URI,
  MCP_HOME_RESOURCE_URI,
  MCP_NODE_RESOURCE_URI_PREFIX,
  MCP_NODE_RESOURCE_URI_TEMPLATE,
  OPENAI_UI_META_KEY,
} from "./contracts.js";
import type {
  McpReadResourceResult,
  McpResourceDescriptor,
  McpResourceTemplateDescriptor,
} from "./contracts.js";
import { invalidParams } from "./jsonrpc.js";

const MCP_UI_WORKSPACE_RESOURCE_META = {
  ui: {
    prefersBorder: false,
  },
  [OPENAI_UI_META_KEY]: {
    availableDisplayModes: ["inline", "fullscreen"],
    preferredDisplayMode: "fullscreen",
  },
} as const;

export interface ListMcpResourcesOptions {
  /** Include the SEP-1865 `ui://wikiwiz/workspace` resource in `resources/list` (defaults to `false`). */
  readonly includeUiApps?: boolean;
}

/** The `resources/list` payload (`wiki://node/<id>` is a template, not a concrete resource). */
export function listMcpResources(
  options: ListMcpResourcesOptions = {},
): readonly McpResourceDescriptor[] {
  const base: McpResourceDescriptor[] = [
    {
      uri: MCP_HOME_RESOURCE_URI,
      name: "WikiWiz Home",
      description:
        "This workspace's governed home story (wiki/home.md): five-minute onboarding, architecture at a glance, and the two-horizon seam.",
      mimeType: "text/markdown",
    },
  ];
  if (options.includeUiApps === true) {
    base.push({
      uri: MCP_APP_WORKSPACE_RESOURCE_URI,
      name: "WikiWiz Workspace App",
      description:
        "Interactive WikiWiz knowledge workspace (Home, Inbox proposal review, Read, and System flow) rendered as a SEP-1865 MCP App.",
      mimeType: MCP_APP_RESOURCE_MIME_TYPE,
      _meta: MCP_UI_WORKSPACE_RESOURCE_META,
    });
  }
  return base;
}

/** The `resources/templates/list` payload (RFC 6570 URI template for per-node reads). */
export function listMcpResourceTemplates(): readonly McpResourceTemplateDescriptor[] {
  return [
    {
      uriTemplate: MCP_NODE_RESOURCE_URI_TEMPLATE,
      name: "WikiWiz node",
      description:
        "Full canonical `L2` Markdown for one WikiWiz node (tools/list and wikiwiz_search return valid ids).",
      mimeType: "text/markdown",
    },
  ];
}

/** Narrowed shape of the `node_read` tool's value this module consumes. */
interface NodeReadValue {
  readonly found?: boolean;
  readonly content?: string;
}

function nodeReadDefinition(
  definitions: readonly WikiWizToolDefinition<any, any>[],
): WikiWizToolDefinition<any, any> {
  const definition = definitions.find((candidate) => candidate.name === "node_read");
  if (definition === undefined) {
    // Registration drift is a bug, not a client error: the runtime asserts the locked 7 at build
    // time, so reaching here means the tool registry was tampered with.
    throw new Error("@wikiwiz/mcp: the node_read tool definition is missing from the registry");
  }
  return definition;
}

/** Decodes the node id out of a `wiki://node/<id>` URI (percent-encoded ids round-trip). */
function decodeNodeId(rawSegment: string): string {
  try {
    return decodeURIComponent(rawSegment);
  } catch {
    return rawSegment;
  }
}

/**
 * Resolves one `resources/read`.
 *
 * Malformed or unknown URIs are `-32602`; a syntactically valid `wiki://node/<id>` whose id is not
 * in the vault is also `-32602` (JSON-RPC has no "not found" code, and MCP clients surface the
 * message verbatim).
 */
export interface ReadMcpResourceOptions {
  /** Optional compiled `mcp-app.js` bundle override for `ui://wikiwiz/workspace`. */
  readonly appBundleJs?: string | (() => string);
}

export async function readMcpResource(
  uri: unknown,
  definitions: readonly WikiWizToolDefinition<any, any>[],
  context: WikiWizToolCallContext,
  options: ReadMcpResourceOptions = {},
): Promise<McpReadResourceResult> {
  const rawUri = typeof uri === "string" ? uri.trim() : "";
  if (rawUri.length === 0) {
    throw invalidParams(`"resources/read" requires a non-empty "uri"`);
  }

  if (rawUri === MCP_APP_WORKSPACE_RESOURCE_URI) {
    const bundleJs =
      typeof options.appBundleJs === "function" ? options.appBundleJs() : options.appBundleJs;
    return {
      contents: [
        {
          uri: MCP_APP_WORKSPACE_RESOURCE_URI,
          mimeType: MCP_APP_RESOURCE_MIME_TYPE,
          text: renderMcpAppHtml({
            ...(bundleJs !== undefined ? { bundleJs } : {}),
          }),
          _meta: MCP_UI_WORKSPACE_RESOURCE_META,
        },
      ],
    };
  }

  const isHome = rawUri === MCP_HOME_RESOURCE_URI;
  const isNode = rawUri.startsWith(MCP_NODE_RESOURCE_URI_PREFIX);
  if (!isHome && !isNode) {
    throw invalidParams(
      `unknown resource uri "${rawUri}"; available: "${MCP_HOME_RESOURCE_URI}", "${MCP_NODE_RESOURCE_URI_TEMPLATE}", and "${MCP_APP_WORKSPACE_RESOURCE_URI}"`,
      { uri: rawUri },
    );
  }

  const nodeId = isHome ? HOME_NODE_ID : decodeNodeId(rawUri.slice(MCP_NODE_RESOURCE_URI_PREFIX.length));
  if (nodeId.trim().length === 0) {
    throw invalidParams(`"${rawUri}" is missing a node id`, { uri: rawUri });
  }

  const definition = nodeReadDefinition(definitions);
  const result = await definition.execute({ node_id: nodeId, resolution: "L2" }, context);
  const value = (result.value ?? {}) as NodeReadValue;
  if (value.found !== true) {
    throw invalidParams(
      isHome
        ? `this workspace has no "${HOME_NODE_ID}" node (expected wiki/home.md); run onboarding or "wikiwiz_search" to explore`
        : `node "${nodeId}" is not in the canonical refs/heads/main snapshot`,
      { uri: rawUri, nodeId },
    );
  }

  return {
    contents: [
      {
        uri: rawUri,
        mimeType: "text/markdown",
        text: typeof value.content === "string" ? value.content : "",
      },
    ],
  };
}
