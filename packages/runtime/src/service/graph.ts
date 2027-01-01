/**
 * `graph.impact` Host handler (`WOS-5`, `src/host/service/graph.ts`).
 *
 * Serves the Lineage & Impact Radar (and the model-facing `graph_impact` tool): stratified nodes
 * with hop distance from an optional focal root, typed edges, staleness cascades, unresolved
 * contradictions, supersession tombstones, and unaddressed `problem` nodes.
 *
 * Reads the runtime's prepared snapshot/index only — the runtime decides the read mode, so the
 * RPC surface serves the live working tree while the tool surface serves canonical
 * `refs/heads/main` (`D001`). Pure/deterministic: every array is id-sorted, never map-iteration
 * ordered, so repeated calls over identical snapshots render byte-identical output.
 */

import {
  formatSupersessionTombstone,
  openIndexStoreInMemory,
  resolveNodeOriginKind,
} from "@wikiwiz/core";
import { resolveDirectionalVaultSnapshot } from "@wikiwiz/core/compiler/compiler.js";
import type { LinkVerb, WikiNode } from "@wikiwiz/core";

import {
  createUninitializedWorkspaceSummary,
  NODE_TYPE_LAYER,
  WIKIWEB_SCOPE_MODES,
} from "../contracts.js";
import type {
  ContradictionAlert,
  GraphAnomaliesSummary,
  GraphEdgeRecord,
  GraphImpactParams,
  GraphImpactResult,
  LineageGraphNode,
  StalenessCascadeAlert,
  SupersededTombstoneAlert,
} from "../contracts.js";
import { notFound, validationError } from "../errors.js";
import { isExistingUninitializedWorkspaceDir } from "../onboarding.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { readWorkspaceManifestIdentity } from "../workspace-registry.js";
import { resolveVaultPathReference } from "./workspace.js";

/** Default BFS radius when `focalNodeId` is supplied (`GraphImpactParams.maxHops`). */
export const DEFAULT_GRAPH_MAX_HOPS = 2 as const;

/** Upstream link verbs whose inbound dependents go stale when the upstream node is dirty. */
const STALENESS_DEPENDENT_VERBS = [
  "derives-from",
  "constrains",
  "addresses",
] as const satisfies readonly LinkVerb[];

/** Contradiction verbs surfaced by the unresolved-contradiction radar. */
const CONTRADICTION_VERBS = ["contradicts", "challenges"] as const satisfies readonly LinkVerb[];

/** Supersession verb whose inbound edges name the successor of a superseded node. */
const SUPERSEDES_VERBS = ["supersedes"] as const satisfies readonly LinkVerb[];

/** `tracked-by` is the Execution Seam verb carrying external work-ref URIs. */
const TRACKED_BY_VERBS = ["tracked-by"] as const satisfies readonly LinkVerb[];

type GraphMaxHops = GraphImpactResult["maxHops"];

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeMaxHops(value: GraphImpactParams["maxHops"]): GraphMaxHops {
  if (value === undefined) {
    return DEFAULT_GRAPH_MAX_HOPS;
  }
  if (value !== 1 && value !== 2 && value !== 3) {
    throw validationError(
      `graph.impact maxHops must be 1, 2, or 3 (received ${JSON.stringify(value)})`,
    );
  }
  return value;
}

function normalizeScopeMode(value: GraphImpactParams["scopeMode"]): (typeof WIKIWEB_SCOPE_MODES)[number] {
  if (value === undefined) {
    return "unified-wizos";
  }
  if (!(WIKIWEB_SCOPE_MODES as readonly string[]).includes(value)) {
    throw validationError(
      `graph.impact scopeMode must be one of ${WIKIWEB_SCOPE_MODES.join(", ")} (received ${JSON.stringify(value)})`,
    );
  }
  return value;
}

function byNodeId(left: WikiNode, right: WikiNode): number {
  return compareCodeUnits(left.id, right.id);
}

function edgeOrderKey(edge: GraphEdgeRecord): readonly [string, string, string, number] {
  return [edge.sourceId, edge.verb, edge.targetId, edge.ordinal];
}

function compareEdges(left: GraphEdgeRecord, right: GraphEdgeRecord): number {
  const leftKey = edgeOrderKey(left);
  const rightKey = edgeOrderKey(right);
  for (let index = 0; index < leftKey.length; index += 1) {
    const leftPart = leftKey[index];
    const rightPart = rightKey[index];
    if (typeof leftPart === "number" && typeof rightPart === "number") {
      if (leftPart !== rightPart) {
        return leftPart - rightPart;
      }
      continue;
    }
    const comparison = compareCodeUnits(String(leftPart), String(rightPart));
    if (comparison !== 0) {
      return comparison;
    }
  }
  return 0;
}

interface EdgeLookups {
  readonly outbound: (nodeId: string, verbs?: readonly LinkVerb[]) => readonly GraphEdgeRecord[];
  readonly inbound: (nodeId: string, verbs?: readonly LinkVerb[]) => readonly GraphEdgeRecord[];
}

/**
 * Computes BFS hop distances from `focalNodeId` across typed edges in both directions (upstream
 * and downstream), never leaving the scope/archive-filtered node set.
 */
function computeHopDistances(
  focalNodeId: string,
  maxHops: GraphMaxHops,
  filteredIds: ReadonlySet<string>,
  lookups: EdgeLookups,
  signal?: AbortSignal,
): ReadonlyMap<string, number> {
  const distances = new Map<string, number>([[focalNodeId, 0]]);
  let frontier: string[] = [focalNodeId];
  for (let hop = 1; hop <= maxHops; hop += 1) {
    assertNotAborted(signal);
    const next: string[] = [];
    for (const nodeId of frontier) {
      const neighbors: string[] = [];
      for (const edge of lookups.outbound(nodeId)) {
        if (!edge.isExternalUri) {
          neighbors.push(edge.targetId);
        }
      }
      for (const edge of lookups.inbound(nodeId)) {
        if (!edge.isExternalUri) {
          neighbors.push(edge.sourceId);
        }
      }
      neighbors.sort(compareCodeUnits);
      for (const neighborId of neighbors) {
        if (neighborId === nodeId || distances.has(neighborId)) {
          continue;
        }
        if (!filteredIds.has(neighborId)) {
          continue;
        }
        distances.set(neighborId, hop);
        next.push(neighborId);
      }
    }
    if (next.length === 0) {
      break;
    }
    frontier = next.sort(compareCodeUnits);
  }
  return distances;
}

function buildStalenessCascades(
  scopedNodes: readonly WikiNode[],
  scopedIds: ReadonlySet<string>,
  lookups: EdgeLookups,
): readonly StalenessCascadeAlert[] {
  const cascades: StalenessCascadeAlert[] = [];
  for (const node of scopedNodes) {
    const superseded = node.status === "superseded";
    const needsReview = node.needsReview === true;
    if (!superseded && !needsReview) {
      continue;
    }
    const impactedNodeIds = lookups
      .inbound(node.id, STALENESS_DEPENDENT_VERBS)
      .map((edge) => edge.sourceId)
      .filter((sourceId) => scopedIds.has(sourceId))
      .sort(compareCodeUnits);
    if (impactedNodeIds.length === 0) {
      continue;
    }
    cascades.push({
      upstreamNodeId: node.id,
      upstreamReason: superseded ? "superseded" : "needs-review",
      impactedNodeIds,
    });
  }
  return cascades.sort((left, right) => compareCodeUnits(left.upstreamNodeId, right.upstreamNodeId));
}

function buildUnresolvedContradictions(
  scopedNodes: readonly WikiNode[],
  nodeById: ReadonlyMap<string, WikiNode>,
  lookups: EdgeLookups,
): readonly ContradictionAlert[] {
  const contradictions: ContradictionAlert[] = [];
  for (const node of scopedNodes) {
    for (const edge of lookups.outbound(node.id, CONTRADICTION_VERBS)) {
      if (edge.isExternalUri) {
        continue;
      }
      const target = nodeById.get(edge.targetId);
      if (target === undefined) {
        continue;
      }
      if (target.status === "superseded" || target.status === "archived") {
        continue;
      }
      contradictions.push({
        sourceNodeId: node.id,
        targetNodeId: target.id,
        verb: edge.verb === "challenges" ? "challenges" : "contradicts",
      });
    }
  }
  return contradictions.sort(
    (left, right) =>
      compareCodeUnits(left.sourceNodeId, right.sourceNodeId) ||
      compareCodeUnits(left.targetNodeId, right.targetNodeId) ||
      compareCodeUnits(left.verb, right.verb),
  );
}

function buildSupersededTombstones(
  scopedNodes: readonly WikiNode[],
  lookups: EdgeLookups,
): readonly SupersededTombstoneAlert[] {
  const tombstones: SupersededTombstoneAlert[] = [];
  for (const node of scopedNodes) {
    if (node.status !== "superseded") {
      continue;
    }
    for (const edge of lookups.inbound(node.id, SUPERSEDES_VERBS)) {
      tombstones.push({
        supersededNodeId: node.id,
        supersedingNodeId: edge.sourceId,
        tombstoneLine: formatSupersessionTombstone(node.id, edge.sourceId),
      });
    }
  }
  return tombstones.sort(
    (left, right) =>
      compareCodeUnits(left.supersededNodeId, right.supersededNodeId) ||
      compareCodeUnits(left.supersedingNodeId, right.supersedingNodeId),
  );
}

function buildUnaddressedProblemIds(
  scopedNodes: readonly WikiNode[],
  lookups: EdgeLookups,
): readonly string[] {
  return scopedNodes
    .filter(
      (node) => node.type === "problem" && lookups.inbound(node.id, ["addresses"]).length === 0,
    )
    .map((node) => node.id);
}

/**
 * Computes the `graph.impact` anomalies summary over the scope/archive-filtered workspace graph.
 *
 * Anomalies stay workspace-wide (they are *not* focal-restricted) so a focused radar view never
 * hides a staleness cascade or contradiction elsewhere in the same scope. Every list is
 * id-sorted for deterministic rendering.
 */
function buildAnomalies(
  scopedNodes: readonly WikiNode[],
  scopedIds: ReadonlySet<string>,
  nodeById: ReadonlyMap<string, WikiNode>,
  lookups: EdgeLookups,
): GraphAnomaliesSummary {
  return {
    stalenessCascades: buildStalenessCascades(scopedNodes, scopedIds, lookups),
    unresolvedContradictions: buildUnresolvedContradictions(scopedNodes, nodeById, lookups),
    supersededTombstones: buildSupersededTombstones(scopedNodes, lookups),
    unaddressedProblemIds: buildUnaddressedProblemIds(scopedNodes, lookups),
  };
}

function resolveGraphNodeOwningPath(
  node: WikiNode,
  runtimeWorkspacePath: string,
  manifest: {
    readonly workspace: {
      readonly inheritsFrom?: string;
      readonly peers?: readonly string[];
    };
    readonly connections?: readonly {
      readonly targetWorkspaceId: string;
      readonly targetWorkspacePath?: string;
    }[];
  },
): string | undefined {
  if (!node.provenance.inherited) {
    return runtimeWorkspacePath;
  }
  const owningId = node.provenance.originWorkspaceId ?? node.provenance.workspaceId;
  const edgeMatch = manifest.connections?.find(
    (edge) => edge.targetWorkspaceId === owningId && edge.targetWorkspacePath !== undefined,
  );
  if (edgeMatch?.targetWorkspacePath !== undefined) {
    return resolveVaultPathReference(runtimeWorkspacePath, edgeMatch.targetWorkspacePath);
  }
  const refs: string[] = [];
  if (manifest.workspace.inheritsFrom !== undefined) {
    refs.push(manifest.workspace.inheritsFrom);
  }
  for (const peer of manifest.workspace.peers ?? []) {
    refs.push(peer);
  }
  for (const ref of refs) {
    const resolved = resolveVaultPathReference(runtimeWorkspacePath, ref);
    const identity = readWorkspaceManifestIdentity(resolved);
    if (identity?.workspaceId === owningId) {
      return resolved;
    }
  }
  return undefined;
}

/**
 * Runs `graph.impact` against a prepared workspace runtime.
 *
 * @param runtime Opened workspace runtime (read mode owned by the caller: `git-ref` for tools,
 *   `worktree` for `/api/wikiwiz/rpc`).
 * @param params Locked `GraphImpactParams` wire parameters.
 * @param signal Cooperative cancellation (checked around expensive graph walks).
 */
export function graphImpact(
  runtime: WorkspaceRuntime,
  params: GraphImpactParams,
  signal?: AbortSignal,
): GraphImpactResult {
  assertNotAborted(signal);
  const scopeMode = normalizeScopeMode(params.scopeMode);
  const maxHops = normalizeMaxHops(params.maxHops);
  const includeArchived = params.includeArchived === true;
  const focalNodeId =
    typeof params.focalNodeId === "string" && params.focalNodeId.trim().length > 0
      ? params.focalNodeId.trim()
      : null;

  if (isExistingUninitializedWorkspaceDir(runtime.workspacePath)) {
    if (focalNodeId !== null) {
      throw notFound(`graph.impact focal node not found: "${focalNodeId}"`, { focalNodeId });
    }
    const uninitialized = createUninitializedWorkspaceSummary({
      workspacePath: runtime.workspacePath,
    });
    return {
      workspaceId: uninitialized.workspaceId,
      sourceRef: uninitialized.canonicalRef,
      commitSha: null,
      focalNodeId: null,
      maxHops,
      nodes: [],
      edges: [],
      anomalies: {
        stalenessCascades: [],
        unresolvedContradictions: [],
        supersededTombstones: [],
        unaddressedProblemIds: [],
      },
    };
  }

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  const directional = resolveDirectionalVaultSnapshot({
    snapshot: prepared.snapshot,
    includeInherited: scopeMode === "unified-wizos",
    mode: runtime.mode,
    overlayDirtyPrimaryWorktree: runtime.overlayDirtyPrimaryWorktree,
  });
  const snapshot = directional.snapshot;
  const needsEphemeralIndex = directional.changed;
  const indexStore = needsEphemeralIndex ? openIndexStoreInMemory() : prepared.indexStore;

  try {
    if (needsEphemeralIndex) {
      indexStore.rebuildFromSnapshot(snapshot);
    }

    const lookups: EdgeLookups = {
      outbound: (nodeId, verbs) => indexStore.getOutboundEdges(nodeId, verbs),
      inbound: (nodeId, verbs) => indexStore.getInboundEdges(nodeId, verbs),
    };

    assertNotAborted(signal);
    const nodeById = new Map<string, WikiNode>();
    for (const node of snapshot.nodes) {
      nodeById.set(node.id, node);
    }

    // `D021` (`system_flow_excludes_unlinked_foreign_docs: true`): foreign-vault docs appear in
    // `System flow` only when a local document explicitly links to them via typed links or wikilinks.
    const linkedForeignIds = new Set<string>();
    for (const node of snapshot.nodes) {
      if (node.provenance.inherited) {
        continue;
      }
      for (const edge of lookups.outbound(node.id)) {
        if (!edge.isExternalUri) {
          linkedForeignIds.add(edge.targetId);
        }
      }
      for (const targetId of node.wikilinks) {
        linkedForeignIds.add(targetId);
      }
    }

    const scopedNodes = snapshot.nodes.filter((node) => {
      if (node.provenance.inherited) {
        if (scopeMode === "workspace" || !linkedForeignIds.has(node.id)) {
          return false;
        }
      }
      if (!includeArchived && node.status === "archived") {
        return false;
      }
      return true;
    });
    const scopedIds = new Set(scopedNodes.map((node) => node.id));

    let includedNodes: readonly WikiNode[] = scopedNodes;
    let hopDistances: ReadonlyMap<string, number> | null = null;
    if (focalNodeId !== null) {
      if (!scopedIds.has(focalNodeId)) {
        if (nodeById.has(focalNodeId)) {
          throw notFound(
            `graph.impact focal node "${focalNodeId}" is excluded by the current scopeMode/includeArchived filters.`,
            { focalNodeId, scopeMode, includeArchived },
          );
        }
        throw notFound(`graph.impact focal node not found: "${focalNodeId}"`, { focalNodeId });
      }
      hopDistances = computeHopDistances(focalNodeId, maxHops, scopedIds, lookups, signal);
      includedNodes = scopedNodes.filter((node) => hopDistances?.has(node.id) === true);
    }

    assertNotAborted(signal);
    const includedIds = new Set(includedNodes.map((node) => node.id));
    const localWorkspaceName = snapshot.manifest.workspace.name;
    const nodes: LineageGraphNode[] = [...includedNodes]
      .sort(byNodeId)
      .map((node) => {
        const isLocal = !node.provenance.inherited;
        const owningWorkspaceId = node.provenance.originWorkspaceId ?? node.provenance.workspaceId;
        const owningWorkspaceName =
          node.provenance.originWorkspaceName ?? (isLocal ? localWorkspaceName : undefined);
        const owningWorkspacePath = resolveGraphNodeOwningPath(
          node,
          runtime.workspacePath,
          snapshot.manifest,
        );
        return {
          id: node.id,
          title: node.title,
          type: node.type,
          layer: NODE_TYPE_LAYER[node.type],
          status: node.status,
          ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
          scopes: node.scopes,
          inherited: node.provenance.inherited,
          workspaceId: node.provenance.workspaceId,
          needsReview: node.needsReview === true,
          hopDistance: hopDistances === null ? null : (hopDistances.get(node.id) ?? null),
          workRefUris: lookups
            .outbound(node.id, TRACKED_BY_VERBS)
            .filter((edge) => edge.isExternalUri)
            .map((edge) => edge.targetId),
          originKind: resolveNodeOriginKind(node.provenance),
          originWorkspaceId: owningWorkspaceId,
          ...(owningWorkspaceName !== undefined ? { originWorkspaceName: owningWorkspaceName } : {}),
          owningWorkspaceId,
          ...(owningWorkspaceName !== undefined ? { owningWorkspaceName } : {}),
          ...(owningWorkspacePath !== undefined ? { owningWorkspacePath } : {}),
          isLocal,
        };
      });

    const edges: GraphEdgeRecord[] = [];
    for (const node of includedNodes) {
      for (const edge of lookups.outbound(node.id)) {
        if (!includedIds.has(edge.sourceId)) {
          continue;
        }
        if (!edge.isExternalUri && !includedIds.has(edge.targetId)) {
          continue;
        }
        edges.push(edge);
      }
    }
    edges.sort(compareEdges);

    assertNotAborted(signal);
    return {
      workspaceId: snapshot.manifest.workspace.id,
      sourceRef: snapshot.sourceRef,
      commitSha: snapshot.commitSha,
      focalNodeId,
      maxHops,
      nodes,
      edges,
      anomalies: buildAnomalies(scopedNodes, scopedIds, nodeById, lookups),
    };
  } finally {
    if (needsEphemeralIndex) {
      indexStore.close();
    }
  }
}
