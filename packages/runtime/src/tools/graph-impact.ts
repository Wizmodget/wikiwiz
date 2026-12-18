/**
 * `graph_impact` model-facing Host tool (`WOS-5`, `arch-dsh-plugin-contracts` §2.1).
 *
 * Exposes the Lineage & Impact Radar to agents: stratified nodes with hop distance from an
 * optional focal root, typed edges, staleness cascades, unresolved contradictions, supersession
 * tombstones, and unaddressed `problem` nodes. Delegates the graph work to the shared
 * `graph.impact` Host service (`src/host/service/graph.ts`) so the tool and `/api/wikiwiz/rpc`
 * return byte-identical results. Read-only against `refs/heads/main` (`D001`).
 */

import { defineWikiWizTool } from "./define-tool.js";
import type {
  WikiWizAuthorParameterMap,
  WikiWizJsonSchemaNode,
  WikiWizToolCallContext,
} from "../contracts.js";
import { WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS } from "../contracts.js";
import type { GraphImpactParams, GraphImpactToolArgs, GraphImpactToolOutput } from "../contracts.js";
import { graphImpact } from "../service/graph.js";
import { assertNotAborted, resolveToolWorkspacePath } from "../runtime.js";
import {
  asArgsRecord,
  readOptionalInteger,
  readOptionalString,
} from "./args.js";
import {
  assertWithinPrunerBudget,
  bulletList,
  formatGraphEdge,
  joinSections,
  renderTextBlocks,
  truncateForPruner,
} from "./format.js";
import type { HostToolDependencies } from "./index.js";

/** Tool name registered on the Host `ctx.tools` plane. */
export const GRAPH_IMPACT_TOOL_NAME = "graph_impact" as const;

const parameters: WikiWizAuthorParameterMap = {
  focal_node_id: {
    type: "string",
    description:
      'Optional focal root node ID. When set, the graph is restricted to nodes within `max_hops` typed edges of that node.',
  },
  max_hops: {
    type: "integer",
    enum: [1, 2, 3],
    description: "Neighborhood radius when `focal_node_id` is set (1, 2, or 3; defaults to 2).",
  },
  workspace_path: {
    type: "string",
    description:
      "Absolute WikiWiz workspace root override. Defaults to the calling agent's working directory.",
  },
};

const nodeSchema: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    type: { type: "string" },
    layer: { type: "string" },
    status: { type: "string" },
    delivery: { type: "string" },
    scopes: { type: "array", items: { type: "string" } },
    inherited: { type: "boolean" },
    workspaceId: { type: "string" },
    needsReview: { type: "boolean" },
    hopDistance: { oneOf: [{ type: "integer" }, { type: "null" }] },
    workRefUris: { type: "array", items: { type: "string" } },
    originKind: { type: "string" },
    originWorkspaceId: { type: "string" },
    originWorkspaceName: { type: "string" },
    owningWorkspaceId: { type: "string" },
    owningWorkspaceName: { type: "string" },
    owningWorkspacePath: { type: "string" },
    isLocal: { type: "boolean" },
  },
  required: [
    "id",
    "title",
    "type",
    "layer",
    "status",
    "scopes",
    "inherited",
    "workspaceId",
    "needsReview",
    "hopDistance",
    "workRefUris",
  ],
  additionalProperties: false,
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

const anomaliesSchema: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    stalenessCascades: {
      type: "array",
      items: {
        type: "object",
        properties: {
          upstreamNodeId: { type: "string" },
          upstreamReason: { type: "string", enum: ["needs-review", "superseded"] },
          impactedNodeIds: { type: "array", items: { type: "string" } },
        },
        required: ["upstreamNodeId", "upstreamReason", "impactedNodeIds"],
        additionalProperties: false,
      },
    },
    unresolvedContradictions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          sourceNodeId: { type: "string" },
          targetNodeId: { type: "string" },
          verb: { type: "string", enum: ["contradicts", "challenges"] },
        },
        required: ["sourceNodeId", "targetNodeId", "verb"],
        additionalProperties: false,
      },
    },
    supersededTombstones: {
      type: "array",
      items: {
        type: "object",
        properties: {
          supersededNodeId: { type: "string" },
          supersedingNodeId: { type: "string" },
          tombstoneLine: { type: "string" },
        },
        required: ["supersededNodeId", "supersedingNodeId", "tombstoneLine"],
        additionalProperties: false,
      },
    },
    unaddressedProblemIds: { type: "array", items: { type: "string" } },
  },
  required: [
    "stalenessCascades",
    "unresolvedContradictions",
    "supersededTombstones",
    "unaddressedProblemIds",
  ],
  additionalProperties: false,
};

const outputSchema: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    workspaceId: { type: "string" },
    sourceRef: { type: "string" },
    commitSha: { oneOf: [{ type: "string" }, { type: "null" }] },
    focalNodeId: { oneOf: [{ type: "string" }, { type: "null" }] },
    maxHops: { type: "integer", enum: [1, 2, 3] },
    nodes: { type: "array", items: nodeSchema },
    edges: { type: "array", items: edgeSchema },
    anomalies: anomaliesSchema,
  },
  required: [
    "workspaceId",
    "sourceRef",
    "commitSha",
    "focalNodeId",
    "maxHops",
    "nodes",
    "edges",
    "anomalies",
  ],
  additionalProperties: false,
};

function renderGraphImpact(value: GraphImpactToolOutput): string {
  const commit = value.commitSha === null ? "" : `@${value.commitSha.slice(0, 12)}`;
  const focal = value.focalNodeId === null ? "full graph" : `${value.focalNodeId} (max ${value.maxHops} hops)`;

  const nodeLines = value.nodes.map((node) => {
    const hop = node.hopDistance === null ? "h=?" : `h=${node.hopDistance}`;
    const inherited = node.inherited ? ", inherited" : "";
    const review = node.needsReview ? ", needs-review" : "";
    const workRefs = node.workRefUris.length > 0 ? ` [${node.workRefUris.join(", ")}]` : "";
    return `${node.id} — ${node.type}/${node.status} · ${hop}${inherited}${review}${workRefs}`;
  });

  const anomalies = value.anomalies;
  const anomalyLines: string[] = [];
  for (const cascade of anomalies.stalenessCascades) {
    anomalyLines.push(
      `staleness: ${cascade.upstreamNodeId} (${cascade.upstreamReason}) → ${cascade.impactedNodeIds.join(", ")}`,
    );
  }
  for (const contradiction of anomalies.unresolvedContradictions) {
    anomalyLines.push(
      `unresolved ${contradiction.verb}: ${contradiction.sourceNodeId} → ${contradiction.targetNodeId}`,
    );
  }
  for (const tombstone of anomalies.supersededTombstones) {
    anomalyLines.push(`tombstone: ${tombstone.tombstoneLine}`);
  }
  if (anomalies.unaddressedProblemIds.length > 0) {
    anomalyLines.push(`unaddressed problems: ${anomalies.unaddressedProblemIds.join(", ")}`);
  }

  const text = joinSections([
    `# graph_impact — ${value.workspaceId}`,
    `source: ${value.sourceRef}${commit} · focal: ${focal} · nodes: ${value.nodes.length} · edges: ${value.edges.length}`,
    `## Anomalies (${anomalyLines.length})\n${bulletList(anomalyLines)}`,
    `## Nodes (${value.nodes.length})\n${bulletList(nodeLines)}`,
    `## Edges (${value.edges.length})\n${bulletList(value.edges.map((edge) => formatGraphEdge(edge)))}`,
  ]);

  const truncated = truncateForPruner(text, WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
  assertWithinPrunerBudget(truncated.text, `${GRAPH_IMPACT_TOOL_NAME} render`);
  return truncated.text;
}

/**
 * Creates the `graph_impact` tool definition bound to the shared Host tool dependencies.
 */
export function createGraphImpactTool(deps: HostToolDependencies) {
  return defineWikiWizTool<GraphImpactToolArgs, GraphImpactToolOutput>({
    name: GRAPH_IMPACT_TOOL_NAME,
    description:
      "Inspect the WikiWiz lineage/impact graph from canonical refs/heads/main truth: stratified nodes with hop distance " +
      "from an optional focal node, typed edges, staleness cascades, unresolved contradictions, supersession tombstones, " +
      "and unaddressed problem nodes.",
    parameters,
    output: {
      schema: outputSchema,
      render(_args: GraphImpactToolArgs, value: GraphImpactToolOutput) {
        return renderTextBlocks(renderGraphImpact(value));
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args: GraphImpactToolArgs, context: WikiWizToolCallContext) => {
      assertNotAborted(context.signal);
      const record = asArgsRecord(args, GRAPH_IMPACT_TOOL_NAME);
      const focalNodeId = readOptionalString(
        record,
        "focal_node_id",
        `${GRAPH_IMPACT_TOOL_NAME}.focal_node_id`,
      );
      const maxHops = readOptionalInteger(
        record,
        "max_hops",
        `${GRAPH_IMPACT_TOOL_NAME}.max_hops`,
        1,
        3,
      ) as 1 | 2 | 3 | undefined;
      const workspacePath = await resolveToolWorkspacePath(
        context,
        readOptionalString(record, "workspace_path", `${GRAPH_IMPACT_TOOL_NAME}.workspace_path`),
      );
      assertNotAborted(context.signal);

      const params: GraphImpactParams = {
        ...(focalNodeId !== undefined ? { focalNodeId } : {}),
        ...(maxHops !== undefined ? { maxHops } : {}),
      };

      const runtime = deps.openRuntime(workspacePath);
      try {
        return graphImpact(runtime, params, context.signal);
      } finally {
        runtime.close();
      }
    },
  });
}
