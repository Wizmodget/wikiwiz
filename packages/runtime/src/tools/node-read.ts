/**
 * `node_read` model-facing Host tool (`WOS-5`, `arch-dsh-plugin-contracts` §2.1).
 *
 * Progressive-disclosure reader for one canonical node: `L0` signature, `L1` digest, or `L2` full
 * Markdown, plus epistemic/delivery/governance metadata and typed inbound/outbound edges. Reads
 * `refs/heads/main` only (`D001`, `HOST_TOOL_READ_MODE`); a missing node is a structured
 * `{ found: false }` result, never an exception (agents probe IDs while exploring lineage).
 */

import { defineWikiWizTool } from "./define-tool.js";
import type {
  WikiWizAuthorParameterMap,
  WikiWizJsonSchemaNode,
  WikiWizToolCallContext,
} from "../contracts.js";
import { WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS } from "../contracts.js";
import { RESOLUTION_TIERS, estimateUtf8Tokens, getGovernanceZone } from "../contracts.js";
import type {
  NodeDigestRecord,
  NodeReadToolArgs,
  NodeReadToolOutput,
  ResolutionTier,
} from "../contracts.js";
import { internalError } from "../errors.js";
import {
  NODE_READ_TOOL_NAME,
  getDefaultSessionGuardrailLedger,
  sessionKeyForContext,
} from "../guardrail.js";
import { assertNotAborted, resolveToolWorkspacePath } from "../runtime.js";
import {
  asArgsRecord,
  readOptionalEnum,
  readOptionalString,
  readRequiredString,
} from "./args.js";
import {
  assertWithinPrunerBudget,
  formatGraphEdge,
  joinSections,
  renderTextBlocks,
  truncateForPruner,
} from "./format.js";
import type { HostToolDependencies } from "./index.js";

/** Tool name registered on the Host `ctx.tools` plane (canonical constant lives in the gate). */
export { NODE_READ_TOOL_NAME };

const parameters: WikiWizAuthorParameterMap = {
  node_id: {
    type: "string",
    description: 'Canonical WikiWiz node ID, e.g. "D003-tiered-epistemic-governance".',
    required: true,
  },
  resolution: {
    type: "string",
    enum: RESOLUTION_TIERS,
    description:
      'Disclosure tier: "L0" (~30-token signature), "L1" (~200-token digest), or "L2" (full Markdown). Defaults to "L2".',
  },
  workspace_path: {
    type: "string",
    description:
      "Absolute WikiWiz workspace root override. Defaults to the calling agent's working directory.",
  },
};

const edgeSchema: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    sourceId: { type: "string" },
    verb: { type: "string" },
    targetId: { type: "string" },
    isExternalUri: { type: "boolean" },
    ordinal: { type: "integer" },
  },
  required: ["sourceId", "verb", "targetId", "isExternalUri", "ordinal"],
  additionalProperties: false,
};

const outputSchema: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    found: { type: "boolean" },
    nodeId: { type: "string" },
    resolution: { type: "string", enum: RESOLUTION_TIERS },
    title: { type: "string" },
    type: { type: "string" },
    status: { type: "string" },
    delivery: { type: "string" },
    governanceZone: { type: "string", enum: ["autonomous-agent", "human-ratified"] },
    scopes: { type: "array", items: { type: "string" } },
    invariants: { type: "object" },
    outboundEdges: { type: "array", items: edgeSchema },
    inboundEdges: { type: "array", items: edgeSchema },
    content: { type: "string" },
    tokens: { type: "integer" },
  },
  required: ["found", "nodeId", "resolution"],
  additionalProperties: false,
};

function renderNodeResult(value: NodeReadToolOutput): string {
  if (!value.found) {
    return joinSections([
      `# node_read: ${value.nodeId}`,
      `not found in the canonical refs/heads/main snapshot (requested tier: ${value.resolution}).`,
      "Use graph_impact or context_compile to discover valid node IDs.",
    ]);
  }

  const metadata = [
    `- id: ${value.nodeId}`,
    `- title: ${value.title ?? value.nodeId}`,
    `- type/status: ${value.type ?? "unknown"} / ${value.status ?? "unknown"}${value.delivery === undefined ? "" : ` (delivery: ${value.delivery})`}`,
    `- governance zone: ${value.governanceZone ?? "unknown"}`,
    `- resolution: ${value.resolution} (~${value.tokens ?? 0} tokens)`,
  ];
  const scopes = (value.scopes ?? []).map((scope) => String(scope));
  const invariantEntries = Object.entries(value.invariants ?? {});
  const formattedInvariants = invariantEntries
    .map(([key, item]) => `${key}=${Array.isArray(item) ? item.join("|") : String(item)}`)
    .join(", ");
  const outbound = (value.outboundEdges ?? []).map((edge) => formatGraphEdge(edge));
  const inbound = (value.inboundEdges ?? []).map((edge) => formatGraphEdge(edge));

  const text = joinSections([
    `# node_read: ${value.title ?? value.nodeId}`,
    metadata.join("\n"),
    scopes.length > 0 ? `scopes: ${scopes.join(", ")}` : undefined,
    invariantEntries.length > 0 ? `invariants: ${formattedInvariants}` : undefined,
    `outbound edges (${outbound.length}):\n${outbound.length > 0 ? outbound.map((line) => `- ${line}`).join("\n") : "- (none)"}`,
    `inbound edges (${inbound.length}):\n${inbound.length > 0 ? inbound.map((line) => `- ${line}`).join("\n") : "- (none)"}`,
    `## ${value.resolution} content\n${value.content ?? ""}`,
  ]);

  const truncated = truncateForPruner(text, WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
  assertWithinPrunerBudget(truncated.text, `${NODE_READ_TOOL_NAME} render`);
  return truncated.text;
}

function resolveContent(
  resolution: ResolutionTier,
  nodeId: string,
  rawMarkdown: string,
  digest: NodeDigestRecord | null,
): { readonly content: string; readonly tokens: number } {
  if (resolution === "L2") {
    return { content: rawMarkdown, tokens: estimateUtf8Tokens(rawMarkdown) };
  }
  if (digest === null) {
    throw internalError(
      `node_read: the derived index has no ${resolution} digest for "${nodeId}"; refusing to return empty content.`,
      { nodeId, resolution },
    );
  }
  return resolution === "L1"
    ? { content: digest.l1Digest, tokens: digest.l1Tokens }
    : { content: digest.l0Signature, tokens: digest.l0Tokens };
}

/**
 * Creates the `node_read` tool definition bound to the shared Host tool dependencies.
 */
export function createNodeReadTool(deps: HostToolDependencies) {
  return defineWikiWizTool<NodeReadToolArgs, NodeReadToolOutput>({
    name: NODE_READ_TOOL_NAME,
    description:
      "Read one WikiWiz node from canonical refs/heads/main truth at L0 (signature), L1 (digest), or L2 (full Markdown). " +
      "Returns governance zone, scopes, invariants, typed edges, and token counts. " +
      "Missing node IDs return { found: false } instead of throwing.",
    parameters,
    output: {
      schema: outputSchema,
      render(_args: NodeReadToolArgs, value: NodeReadToolOutput) {
        return renderTextBlocks(renderNodeResult(value));
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args: NodeReadToolArgs, context: WikiWizToolCallContext) => {
      assertNotAborted(context.signal);
      const record = asArgsRecord(args, NODE_READ_TOOL_NAME);
      const nodeId = readRequiredString(record, "node_id", `${NODE_READ_TOOL_NAME}.node_id`);
      const resolution = readOptionalEnum(
        record,
        "resolution",
        `${NODE_READ_TOOL_NAME}.resolution`,
        RESOLUTION_TIERS,
      ) ?? "L2";
      const workspacePath = await resolveToolWorkspacePath(
        context,
        readOptionalString(record, "workspace_path", `${NODE_READ_TOOL_NAME}.workspace_path`),
      );
      assertNotAborted(context.signal);

      const runtime = deps.openRuntime(workspacePath);
      try {
        const prepared = runtime.prepare(context.signal);
        const node = prepared.snapshot.nodes.find((candidate) => candidate.id === nodeId);
        if (node === undefined) {
          return { found: false, nodeId, resolution };
        }
        assertNotAborted(context.signal);

        const digest = prepared.indexStore.getDigest(nodeId, node.provenance.contentSha256);
        const outboundEdges = prepared.indexStore.getOutboundEdges(nodeId);
        const inboundEdges = prepared.indexStore.getInboundEdges(nodeId);
        const { content, tokens } = resolveContent(
          resolution,
          nodeId,
          node.rawMarkdown,
          digest,
        );
        const renderedContent = truncateForPruner(content, WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);

        // `D008` / `WOS-54`: reading a guardrail node covers it for this session, so an agent that
        // pulls one `landmine` body directly never gets blocked again for that same guardrail.
        const ledger =
          deps.resolveLedger?.(workspacePath) ??
          deps.ledger ??
          getDefaultSessionGuardrailLedger();
        ledger.recordInspectedNode(sessionKeyForContext(context), node.id);

        return {
          found: true,
          nodeId,
          resolution,
          title: node.title,
          type: node.type,
          status: node.status,
          ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
          governanceZone: getGovernanceZone(node.type, node.status),
          scopes: node.scopes,
          invariants: node.invariants,
          outboundEdges,
          inboundEdges,
          content: renderedContent.text,
          tokens,
        };
      } finally {
        runtime.close();
      }
    },
  });
}
