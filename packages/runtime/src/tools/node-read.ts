/**
 * `node_read` model-facing Host tool (`WOS-5`, `WOS-203`, `arch-dsh-plugin-contracts` §2.1).
 *
 * Progressive-disclosure reader for one canonical node: `L0` signature, `L1` digest (with optional
 * `sectionHeadings`), or `L2` body Markdown (without duplicated YAML frontmatter), plus
 * epistemic/delivery/governance metadata and a compact `edgeSummary` (keeping only critical
 * `supersedes`, `contradicts`, and `superseded-by` edges inline). Supports character `offset`
 * pagination so long `L2` docs remain 100% readable within the 8,000-char pruner ceiling.
 *
 * Reads `refs/heads/main` only (`D001`, `HOST_TOOL_READ_MODE`); a missing node is a structured
 * `{ found: false }` result, never an exception (agents probe IDs while exploring lineage).
 */

import { openIndexStoreInMemory } from "@wikiwiz/core";
import { resolveDirectionalVaultSnapshot } from "@wikiwiz/core/compiler/compiler.js";

import { defineWikiWizTool } from "./define-tool.js";
import type { WikiWizToolCallContext } from "../contracts.js";
import {
  NODE_READ_L2_MAX_CHARS,
  NODE_READ_TOOL_OUTPUT_SCHEMA,
  NODE_READ_TOOL_PARAMETERS,
  RESOLUTION_TIERS,
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  estimateUtf8Tokens,
  getGovernanceZone,
} from "../contracts.js";
import type {
  GraphEdgeRecord,
  NodeDigestRecord,
  NodeReadCriticalEdgeSummary,
  NodeReadEdgeSummary,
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
  readOptionalInteger,
  readOptionalString,
  readRequiredString,
} from "./args.js";
import {
  assertWithinPrunerBudget,
  joinSections,
  renderTextBlocks,
  truncateForPruner,
} from "./format.js";
import type { HostToolDependencies } from "./index.js";

/** Tool name registered on the Host `ctx.tools` plane (canonical constant lives in the gate). */
export { NODE_READ_TOOL_NAME };

/** Edge verbs kept inline inside `edgeSummary.criticalEdges` and Markdown render output. */
const CRITICAL_EDGE_VERBS: ReadonlySet<string> = new Set([
  "supersedes",
  "contradicts",
  "superseded-by",
]);

/** Builds a compact edge summary preserving only critical direct edges inline. */
export function summarizeNodeEdges(
  outboundEdges: readonly GraphEdgeRecord[],
  inboundEdges: readonly GraphEdgeRecord[],
): NodeReadEdgeSummary {
  const criticalEdges: NodeReadCriticalEdgeSummary[] = [];
  for (const edge of outboundEdges) {
    if (CRITICAL_EDGE_VERBS.has(edge.verb)) {
      criticalEdges.push({ kind: edge.verb, targetId: edge.targetId, direction: "outbound" });
    }
  }
  for (const edge of inboundEdges) {
    if (CRITICAL_EDGE_VERBS.has(edge.verb)) {
      criticalEdges.push({ kind: edge.verb, targetId: edge.sourceId, direction: "inbound" });
    }
  }
  return {
    outboundCount: outboundEdges.length,
    inboundCount: inboundEdges.length,
    ...(criticalEdges.length > 0 ? { criticalEdges } : {}),
  };
}

function buildEdgeSummaryLines(
  edgeSummary: NodeReadEdgeSummary | undefined,
  outboundEdges: readonly GraphEdgeRecord[] | undefined,
  inboundEdges: readonly GraphEdgeRecord[] | undefined,
): string {
  const summary =
    edgeSummary ?? summarizeNodeEdges(outboundEdges ?? [], inboundEdges ?? []);
  const lines = [
    `links: ${summary.outboundCount} outbound, ${summary.inboundCount} inbound — call graph_impact for lineage`,
  ];
  const critical = summary.criticalEdges ?? [];
  if (critical.length > 0) {
    const formatted = critical.map((edge) =>
      edge.direction === "outbound"
        ? `  - ${edge.kind} -> ${edge.targetId}`
        : `  - ${edge.kind} <- ${edge.targetId}`,
    );
    lines.push("critical edges:", ...formatted);
  }
  return lines.join("\n");
}

function continuationFooter(nodeId: string, nextOffset: number, totalChars: number): string {
  return `…[truncated at char ${nextOffset} of ${totalChars} — call node_read with node_id "${nodeId}", resolution "L2", offset ${nextOffset} to continue]`;
}

function buildMetadataHeader(value: NodeReadToolOutput): string {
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
  const sections =
    value.resolution === "L1" && value.sectionHeadings && value.sectionHeadings.length > 0
      ? `sections: ${value.sectionHeadings.join(" | ")}`
      : undefined;

  return joinSections([
    `# node_read: ${value.title ?? value.nodeId}`,
    metadata.join("\n"),
    scopes.length > 0 ? `scopes: ${scopes.join(", ")}` : undefined,
    invariantEntries.length > 0 ? `invariants: ${formattedInvariants}` : undefined,
    sections,
    buildEdgeSummaryLines(value.edgeSummary, value.outboundEdges, value.inboundEdges),
  ]);
}

function surrogateSafeSlice(text: string, start: number, maxLength: number): string {
  if (start >= text.length || maxLength <= 0) {
    return "";
  }
  let end = Math.min(text.length, start + maxLength);
  if (end < text.length) {
    const lastCodeUnit = text.charCodeAt(end - 1);
    if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
      end -= 1;
    }
  }
  if (end <= start) {
    return text.slice(start, Math.min(text.length, start + 1));
  }
  return text.slice(start, end);
}

function renderNodeResult(value: NodeReadToolOutput): string {
  if (!value.found) {
    return joinSections([
      `# node_read: ${value.nodeId}`,
      `not found in the canonical refs/heads/main snapshot (requested tier: ${value.resolution}).`,
      "Use wikiwiz_search or graph_impact to discover valid node IDs.",
    ]);
  }

  const header = buildMetadataHeader(value);
  const contentHeading = `## ${value.resolution} content\n`;
  const footer =
    value.resolution === "L2" &&
    typeof value.nextOffset === "number" &&
    typeof value.totalChars === "number"
      ? `\n\n${continuationFooter(value.nodeId, value.nextOffset, value.totalChars)}`
      : "";

  const text = `${header}\n\n${contentHeading}${value.content ?? ""}${footer}`;
  const truncated = truncateForPruner(text, WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
  assertWithinPrunerBudget(truncated.text, `${NODE_READ_TOOL_NAME} render`);
  return truncated.text;
}

function resolveContent(
  resolution: ResolutionTier,
  nodeId: string,
  bodyMarkdown: string,
  digest: NodeDigestRecord | null,
): { readonly content: string; readonly tokens: number } {
  if (resolution === "L2") {
    return { content: bodyMarkdown, tokens: estimateUtf8Tokens(bodyMarkdown) };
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
      "Read one WikiWiz node from canonical refs/heads/main truth at L0 (signature), L1 (digest), or L2 (body Markdown without duplicated YAML). " +
      "Returns governance zone, scopes, invariants, compact edgeSummary, token counts, and offset pagination for long L2 docs. " +
      "Missing node IDs return { found: false } instead of throwing.",
    parameters: NODE_READ_TOOL_PARAMETERS,
    output: {
      schema: NODE_READ_TOOL_OUTPUT_SCHEMA,
      render(_args: NodeReadToolArgs, value: NodeReadToolOutput) {
        return renderTextBlocks(renderNodeResult(value));
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args: NodeReadToolArgs, context: WikiWizToolCallContext) => {
      assertNotAborted(context.signal);
      const record = asArgsRecord(args, NODE_READ_TOOL_NAME);
      const nodeId = readRequiredString(record, "node_id", `${NODE_READ_TOOL_NAME}.node_id`);
      const resolution =
        readOptionalEnum(
          record,
          "resolution",
          `${NODE_READ_TOOL_NAME}.resolution`,
          RESOLUTION_TIERS,
        ) ?? "L2";
      const requestedOffset =
        readOptionalInteger(
          record,
          "offset",
          `${NODE_READ_TOOL_NAME}.offset`,
          0,
          Number.MAX_SAFE_INTEGER,
        ) ?? 0;
      const workspacePath = await resolveToolWorkspacePath(
        context,
        readOptionalString(record, "workspace_path", `${NODE_READ_TOOL_NAME}.workspace_path`),
      );
      assertNotAborted(context.signal);

      const runtime = deps.openRuntime(workspacePath);
      try {
        const prepared = runtime.prepare(context.signal);
        assertNotAborted(context.signal);
        const directional = resolveDirectionalVaultSnapshot({
          snapshot: prepared.snapshot,
          includeInherited: true,
          mode: runtime.mode,
          overlayDirtyPrimaryWorktree: runtime.overlayDirtyPrimaryWorktree,
        });
        const node = directional.snapshot.nodes.find((candidate) => candidate.id === nodeId);
        if (node === undefined) {
          return { found: false, nodeId, resolution };
        }
        assertNotAborted(context.signal);

        const needsEphemeralIndex = directional.changed;
        const activeIndexStore = needsEphemeralIndex
          ? openIndexStoreInMemory()
          : prepared.indexStore;
        try {
          if (needsEphemeralIndex) {
            activeIndexStore.rebuildFromSnapshot(directional.snapshot);
          }

          const digest = activeIndexStore.getDigest(nodeId, node.provenance.contentSha256);
          const outboundEdges = activeIndexStore.getOutboundEdges(nodeId);
          const inboundEdges = activeIndexStore.getInboundEdges(nodeId);
          const edgeSummary = summarizeNodeEdges(outboundEdges, inboundEdges);
          const sectionHeadings =
            resolution === "L1" && digest?.sectionHeadings && digest.sectionHeadings.length > 0
              ? digest.sectionHeadings
              : undefined;
          const { content: fullContent, tokens } = resolveContent(
            resolution,
            nodeId,
            node.body,
            digest,
          );

          const baseOutput: NodeReadToolOutput = {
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
            edgeSummary,
            ...(sectionHeadings !== undefined ? { sectionHeadings } : {}),
            tokens,
          };

          let pageContent: string;
          let nextOffset: number | null = null;
          const totalChars = fullContent.length;

          if (resolution === "L2") {
            const footerReserve = `\n\n${continuationFooter(nodeId, totalChars, totalChars)}`.length;
            const headerOverhead =
              buildMetadataHeader(baseOutput).length +
              `\n\n## L2 content\n`.length +
              footerReserve;
            const pageBudget = Math.min(
              NODE_READ_L2_MAX_CHARS,
              Math.max(200, WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS - headerOverhead),
            );
            const start = Math.min(requestedOffset, totalChars);
            pageContent = surrogateSafeSlice(fullContent, start, pageBudget);
            const end = start + pageContent.length;
            nextOffset = end < totalChars ? end : null;
          } else {
            pageContent = truncateForPruner(
              fullContent,
              WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
            ).text;
          }

          // `D008` / `WOS-54`: reading a guardrail node covers it for this session, so an agent that
          // pulls one `landmine` body directly never gets blocked again for that same guardrail.
          const ledger =
            deps.resolveLedger?.(workspacePath) ??
            deps.ledger ??
            getDefaultSessionGuardrailLedger();
          ledger.recordInspectedNode(sessionKeyForContext(context), node.id);

          return {
            ...baseOutput,
            content: pageContent,
            ...(resolution === "L2" ? { nextOffset, totalChars } : {}),
          };
        } finally {
          if (needsEphemeralIndex) {
            activeIndexStore.close();
          }
        }
      } finally {
        runtime.close();
      }
    },
  });
}
