/**
 * Pure 4-Column Flow Model, Transitive Causal Tracer & Human Display Helpers
 * (`views/lineage/model.ts` — rebuilt in `WOS-29` for `D005`).
 *
 * Kept 100% free of React and DOM APIs so 4-column bucketing, default focus selection,
 * transitive upstream/downstream trace highlighting, and human card/impact formatting can be
 * tested deterministically in Node.
 */

import { HOME_NODE_ID } from "../../contracts.js";
import type {
  GraphAnomaliesSummary,
  GraphEdgeRecord,
  LineageGraphNode,
  NodeType,
} from "../../contracts.js";
import {
  type NodeTitleIndex,
  WikiWizRpcClientError,
} from "../../contracts.js";
import {
  cleanDisplayTitle,
  describeDarkCockpitSpineStatus,
  extractHumanThesis,
  flowColumnForNodeType,
  formatNodeTypeLabel,
  groupScopesForHumans,
  resolveNodeTitle,
  resolveSpineNavTitle,
  WIKIWIZ_FLOW_COLUMNS,
  type WikiWizFlowColumnId,
} from "../../design-system/index.js";
import type { FlowConnectorKind, FlowConnectorSpec } from "./geometry.js";
import { normalizeLineageLocale } from "./locales.js";

export const LINEAGE_VIEW_STATES = [
  "loading",
  "error",
  "empty",
  "ready",
] as const;

export type LineageViewState = (typeof LINEAGE_VIEW_STATES)[number];

export const FLOW_COLUMN_ORDER: readonly WikiWizFlowColumnId[] = [
  "why-we-build",
  "decisions",
  "live-systems",
  "guardrails",
] as const;

const FLOW_NODE_TYPE_SET: ReadonlySet<NodeType> = new Set(
  WIKIWIZ_FLOW_COLUMNS.flatMap((column) => column.types),
);

const COLUMN_TYPE_ORDER: ReadonlyMap<
  WikiWizFlowColumnId,
  ReadonlyMap<NodeType, number>
> = new Map(
  WIKIWIZ_FLOW_COLUMNS.map((column) => [
    column.id,
    new Map(column.types.map((type, index) => [type, index] as const)),
  ]),
);

const ZH_NODE_TYPE_LABELS: Readonly<Record<NodeType, string>> = {
  vision: "愿景",
  principle: "核心原则",
  persona: "用户画像",
  problem: "核心问题",
  evidence: "实证依据",
  "strategic-bet": "战略押注",
  metric: "关键指标",
  decision: "决策",
  "non-goal": "阶段非目标",
  architecture: "系统架构",
  spec: "技术规范",
  playbook: "运行手册",
  glossary: "核心术语",
  landmine: "运行陷阱",
  "killed-approach": "已证伪方案",
  "env-fact": "环境事实",
  note: "工作笔记",
  "work-ref": "执行关联",
};

const ZH_SPINE_STATUS_LABELS: Readonly<Record<string, string>> = {
  "Needs review": "待复核",
  "In progress": "进行中",
  Planned: "规划中",
  Retired: "已退役",
  Draft: "草稿",
  Hypothesis: "待验证假设",
  Superseded: "已被取代",
  Archived: "已归档",
};

export interface FlowColumnBucket {
  readonly id: WikiWizFlowColumnId;
  readonly index: number;
  readonly title: string;
  readonly subtitle: string;
  readonly nodes: readonly LineageGraphNode[];
}

export interface GroupedFlowStage {
  readonly columns: readonly FlowColumnBucket[];
  readonly flowNodes: readonly LineageGraphNode[];
  readonly flowNodeMap: ReadonlyMap<string, LineageGraphNode>;
  readonly workingNotes: readonly LineageGraphNode[];
}

export const EMPTY_GROUPED_FLOW_STAGE: GroupedFlowStage = {
  columns: WIKIWIZ_FLOW_COLUMNS.map((meta, index) => ({
    id: meta.id,
    index,
    title: meta.title,
    subtitle: meta.subtitle,
    nodes: [],
  })),
  flowNodes: [],
  flowNodeMap: new Map(),
  workingNotes: [],
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareColumnNodes(
  columnId: WikiWizFlowColumnId,
  left: LineageGraphNode,
  right: LineageGraphNode,
): number {
  const leftSuperseded = left.status === "superseded" ? 1 : 0;
  const rightSuperseded = right.status === "superseded" ? 1 : 0;
  if (leftSuperseded !== rightSuperseded) {
    return leftSuperseded - rightSuperseded;
  }
  const typeRank = COLUMN_TYPE_ORDER.get(columnId);
  const leftRank = typeRank?.get(left.type) ?? 99;
  const rightRank = typeRank?.get(right.type) ?? 99;
  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  return compareCodeUnits(left.id, right.id);
}

/**
 * Returns `true` when a `LineageGraphNode` belongs to a connected/external project rather than
 * the active local project (`D021` §3).
 */
export function isForeignLineageNode(node: LineageGraphNode): boolean {
  if (node.isLocal === false) {
    return true;
  }
  if (node.isLocal === true) {
    return false;
  }
  if (node.originKind !== undefined) {
    return node.originKind !== "local";
  }
  return node.inherited === true;
}

/**
 * Resolves the optional human owning-project label for a linked foreign node (`D021` §3).
 */
export function resolveLineageForeignOwnerLabel(
  node: LineageGraphNode,
): string | null {
  if (!isForeignLineageNode(node)) {
    return null;
  }
  const owner = node.owningWorkspaceName?.trim() || node.originWorkspaceName?.trim();
  return owner && owner.length > 0 ? owner : null;
}

/**
 * Enforces `system_flow_excludes_unlinked_foreign_docs: true` (`D021` §3):
 * keeps all local nodes plus only those foreign-project nodes that have at least one incident
 * non-external edge connecting them to a local node. Foreign-only islands and unlinked foreign
 * nodes are strictly excluded.
 */
export function filterLocalAndLinkedGraphNodes(
  nodes: readonly LineageGraphNode[],
  edges: readonly GraphEdgeRecord[] = [],
): readonly LineageGraphNode[] {
  const localNodeIds = new Set<string>();
  const foreignNodeIds = new Set<string>();

  for (const node of nodes) {
    if (node.id === HOME_NODE_ID || node.status === "archived") {
      continue;
    }
    if (isForeignLineageNode(node)) {
      foreignNodeIds.add(node.id);
    } else {
      localNodeIds.add(node.id);
    }
  }

  const linkedForeignIds = new Set<string>();
  for (const edge of edges) {
    if (edge.isExternalUri) {
      continue;
    }
    if (localNodeIds.has(edge.sourceId) && foreignNodeIds.has(edge.targetId)) {
      linkedForeignIds.add(edge.targetId);
    } else if (localNodeIds.has(edge.targetId) && foreignNodeIds.has(edge.sourceId)) {
      linkedForeignIds.add(edge.sourceId);
    }
  }

  return nodes.filter(
    (node) => !isForeignLineageNode(node) || linkedForeignIds.has(node.id),
  );
}

/**
 * Organizes active graph nodes into the 4 left-to-right `System flow` columns:
 * 1. `why-we-build` (*Foundations*)
 * 2. `decisions` (*Decisions*)
 * 3. `live-systems` (*Live systems*)
 * 4. `guardrails` (*Guardrails*)
 *
 * Non-flow working notes (`note`) are collected separately and standalone `work-ref` / `archived`
 * nodes are excluded from the 4 columns. `D009` / `WOS-60`: the canonical narrative `Home`
 * front-door doc (`id: home`) is excluded so it never clutters architecture lineage buckets.
 * `D021` §3: unlinked foreign-vault documents are strictly excluded.
 */
export function groupNodesIntoFlowColumns(
  nodes: readonly LineageGraphNode[],
  edges: readonly GraphEdgeRecord[] = [],
): GroupedFlowStage {
  const buckets = new Map<WikiWizFlowColumnId, LineageGraphNode[]>();
  for (const column of WIKIWIZ_FLOW_COLUMNS) {
    buckets.set(column.id, []);
  }
  const workingNotes: LineageGraphNode[] = [];
  const filteredNodes = filterLocalAndLinkedGraphNodes(nodes, edges);

  for (const node of filteredNodes) {
    if (node.id === HOME_NODE_ID) {
      continue;
    }
    if (node.status === "archived") {
      continue;
    }
    if (node.type === "note") {
      workingNotes.push(node);
      continue;
    }
    if (!FLOW_NODE_TYPE_SET.has(node.type)) {
      continue;
    }
    const columnId = flowColumnForNodeType(node.type);
    buckets.get(columnId)?.push(node);
  }

  const columns: FlowColumnBucket[] = WIKIWIZ_FLOW_COLUMNS.map((meta, index) => {
    const columnNodes = [...(buckets.get(meta.id) ?? [])].sort((a, b) =>
      compareColumnNodes(meta.id, a, b),
    );
    return {
      id: meta.id,
      index,
      title: meta.title,
      subtitle: meta.subtitle,
      nodes: columnNodes,
    };
  });

  const flowNodes = columns.flatMap((column) => column.nodes);
  const flowNodeMap = new Map<string, LineageGraphNode>();
  for (const node of flowNodes) {
    flowNodeMap.set(node.id, node);
  }

  workingNotes.sort((a, b) => compareCodeUnits(a.id, b.id));

  return {
    columns,
    flowNodes,
    flowNodeMap,
    workingNotes,
  };
}

export function isFlowStageEmpty(stage: GroupedFlowStage): boolean {
  return stage.flowNodes.length === 0;
}

const DECISION_D001_PATTERN = /^D001(?:-|$)/u;
const DECISION_CODE_ID_PATTERN = /^(D[0-9]{3,4})(?:-|$)/u;

/**
 * Resolves the default selected node on initial mount (`WOS-29` AC):
 * 1. Explicit `focalNodeId` prop when present in `flowNodeMap`
 * 2. Active (non-superseded) `D001*` decision
 * 3. Active (non-superseded) `vision` document
 * 4. Any `D001*` decision
 * 5. First active `decision`
 * 6. First node in `flowNodes`
 */
export function resolveDefaultFlowFocusId(
  flowNodes: readonly LineageGraphNode[],
  flowNodeMap: ReadonlyMap<string, LineageGraphNode>,
  focalNodeId: string | null | undefined,
): string | null {
  if (focalNodeId && flowNodeMap.has(focalNodeId)) {
    return focalNodeId;
  }

  const activeD001 = flowNodes.find(
    (node) =>
      node.type === "decision" &&
      node.status !== "superseded" &&
      DECISION_D001_PATTERN.test(node.id),
  );
  if (activeD001) {
    return activeD001.id;
  }

  const activeVision = flowNodes.find(
    (node) => node.type === "vision" && node.status !== "superseded",
  );
  if (activeVision) {
    return activeVision.id;
  }

  const anyD001 = flowNodes.find((node) => DECISION_D001_PATTERN.test(node.id));
  if (anyD001) {
    return anyD001.id;
  }

  const activeDecision = flowNodes.find(
    (node) => node.type === "decision" && node.status !== "superseded",
  );
  if (activeDecision) {
    return activeDecision.id;
  }

  return flowNodes[0]?.id ?? null;
}

// ============================================================================
// Causal Graph Index, Connector Deduplication & Transitive Trace Engine
// ============================================================================

export interface DirectedCausalPair {
  readonly upstreamId: string;
  readonly downstreamId: string;
}

export interface FlowConnectorRecord extends FlowConnectorSpec {
  readonly directedPairs: readonly DirectedCausalPair[];
}

export interface FlowCausalGraph {
  readonly connectors: readonly FlowConnectorRecord[];
  readonly upstreamByNode: ReadonlyMap<string, readonly string[]>;
  readonly downstreamByNode: ReadonlyMap<string, readonly string[]>;
  readonly conflictsByNode: ReadonlyMap<string, readonly string[]>;
  readonly supersedesByNode: ReadonlyMap<string, readonly string[]>;
}

export const EMPTY_FLOW_CAUSAL_GRAPH: FlowCausalGraph = {
  connectors: [],
  upstreamByNode: new Map(),
  downstreamByNode: new Map(),
  conflictsByNode: new Map(),
  supersedesByNode: new Map(),
};

/**
 * Builds the deduplicated connector list and directional causal adjacency maps over visible
 * 4-column flow nodes.
 */
export function buildFlowCausalGraph(
  stage: GroupedFlowStage,
  edges: readonly GraphEdgeRecord[],
): FlowCausalGraph {
  const { flowNodes, flowNodeMap, columns } = stage;
  const columnRank = new Map<string, { col: number; row: number }>();
  for (const col of columns) {
    col.nodes.forEach((node, row) => {
      columnRank.set(node.id, { col: col.index, row });
    });
  }

  const upstreamSets = new Map<string, Set<string>>();
  const downstreamSets = new Map<string, Set<string>>();
  const conflictSets = new Map<string, Set<string>>();
  const supersedesSets = new Map<string, Set<string>>();

  for (const node of flowNodes) {
    upstreamSets.set(node.id, new Set());
    downstreamSets.set(node.id, new Set());
    conflictSets.set(node.id, new Set());
    supersedesSets.set(node.id, new Set());
  }

  interface MutableConnectorAccum {
    kind: FlowConnectorKind;
    fromId: string;
    toId: string;
    directedPairs: DirectedCausalPair[];
    seenDirectedKeys: Set<string>;
  }

  const connectorMap = new Map<string, MutableConnectorAccum>();

  const orientVisualEndpoints = (
    idA: string,
    idB: string,
  ): readonly [string, string] => {
    const posA = columnRank.get(idA);
    const posB = columnRank.get(idB);
    if (posA && posB) {
      if (posA.col !== posB.col) {
        return posA.col < posB.col ? [idA, idB] : [idB, idA];
      }
      if (posA.row !== posB.row) {
        return posA.row < posB.row ? [idA, idB] : [idB, idA];
      }
    }
    return compareCodeUnits(idA, idB) <= 0 ? [idA, idB] : [idB, idA];
  };

  const recordConnector = (
    idA: string,
    idB: string,
    kind: FlowConnectorKind,
    directedPair?: DirectedCausalPair,
  ): void => {
    const [fromId, toId] = orientVisualEndpoints(idA, idB);
    const unorderedIds =
      compareCodeUnits(idA, idB) <= 0 ? `${idA}::${idB}` : `${idB}::${idA}`;
    const key = `${kind}:${unorderedIds}`;

    let accum = connectorMap.get(key);
    if (!accum) {
      accum = {
        kind,
        fromId,
        toId,
        directedPairs: [],
        seenDirectedKeys: new Set(),
      };
      connectorMap.set(key, accum);
    }

    if (directedPair) {
      const dirKey = `${directedPair.upstreamId}->${directedPair.downstreamId}`;
      if (!accum.seenDirectedKeys.has(dirKey)) {
        accum.seenDirectedKeys.add(dirKey);
        accum.directedPairs.push(directedPair);
      }
    }
  };

  const addCausalLink = (upstreamId: string, downstreamId: string): void => {
    if (upstreamId === downstreamId) {
      return;
    }
    upstreamSets.get(downstreamId)?.add(upstreamId);
    downstreamSets.get(upstreamId)?.add(downstreamId);
    recordConnector(upstreamId, downstreamId, "causal", {
      upstreamId,
      downstreamId,
    });
  };

  for (const edge of edges) {
    if (edge.isExternalUri) {
      continue;
    }
    const { sourceId, targetId, verb } = edge;
    if (
      sourceId === targetId ||
      !flowNodeMap.has(sourceId) ||
      !flowNodeMap.has(targetId)
    ) {
      continue;
    }

    switch (verb) {
      case "derives-from":
      case "addresses":
      case "tracked-by":
        addCausalLink(targetId, sourceId);
        break;
      case "constrains":
      case "supports":
        addCausalLink(sourceId, targetId);
        break;
      case "contradicts":
      case "challenges":
        conflictSets.get(sourceId)?.add(targetId);
        conflictSets.get(targetId)?.add(sourceId);
        recordConnector(sourceId, targetId, "conflict");
        break;
      case "supersedes":
        supersedesSets.get(sourceId)?.add(targetId);
        supersedesSets.get(targetId)?.add(sourceId);
        recordConnector(targetId, sourceId, "supersedes", {
          upstreamId: targetId,
          downstreamId: sourceId,
        });
        break;
    }
  }

  const toSortedArray = (set: Set<string> | undefined): readonly string[] =>
    set ? [...set].sort(compareCodeUnits) : [];

  const upstreamByNode = new Map<string, readonly string[]>();
  const downstreamByNode = new Map<string, readonly string[]>();
  const conflictsByNode = new Map<string, readonly string[]>();
  const supersedesByNode = new Map<string, readonly string[]>();

  for (const node of flowNodes) {
    upstreamByNode.set(node.id, toSortedArray(upstreamSets.get(node.id)));
    downstreamByNode.set(node.id, toSortedArray(downstreamSets.get(node.id)));
    conflictsByNode.set(node.id, toSortedArray(conflictSets.get(node.id)));
    supersedesByNode.set(node.id, toSortedArray(supersedesSets.get(node.id)));
  }

  const connectors: FlowConnectorRecord[] = [...connectorMap.entries()]
    .sort(([keyA], [keyB]) => compareCodeUnits(keyA, keyB))
    .map(([key, accum]) => ({
      key,
      fromId: accum.fromId,
      toId: accum.toId,
      kind: accum.kind,
      directedPairs: accum.directedPairs,
    }));

  return {
    connectors,
    upstreamByNode,
    downstreamByNode,
    conflictsByNode,
    supersedesByNode,
  };
}

export type FlowCardState =
  | "idle"
  | "active"
  | "upstream"
  | "downstream"
  | "conflict"
  | "related"
  | "dimmed";

export type FlowEdgeState = "idle" | "active" | "dimmed";

export type HoverRelationRole =
  | "self"
  | "upstream"
  | "downstream"
  | "conflict"
  | "related"
  | "dimmed";

export interface FlowTraceSnapshot {
  readonly activeNodeId: string | null;
  readonly upstreamIds: readonly string[];
  readonly downstreamIds: readonly string[];
  readonly conflictIds: readonly string[];
  readonly relatedIds: readonly string[];
  readonly upstreamSet: ReadonlySet<string>;
  readonly downstreamSet: ReadonlySet<string>;
  readonly conflictSet: ReadonlySet<string>;
  readonly relatedSet: ReadonlySet<string>;
  readonly activeConnectorKeys: ReadonlySet<string>;
}

export const IDLE_FLOW_TRACE: FlowTraceSnapshot = {
  activeNodeId: null,
  upstreamIds: [],
  downstreamIds: [],
  conflictIds: [],
  relatedIds: [],
  upstreamSet: new Set(),
  downstreamSet: new Set(),
  conflictSet: new Set(),
  relatedSet: new Set(),
  activeConnectorKeys: new Set(),
};

function walkDirectedChain(
  startId: string,
  adjacency: ReadonlyMap<string, readonly string[]>,
  exclude?: ReadonlySet<string>,
): Set<string> {
  const visited = new Set<string>();
  const queue: string[] = [...(adjacency.get(startId) ?? [])];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (
      current === startId ||
      visited.has(current) ||
      exclude?.has(current) === true
    ) {
      continue;
    }
    visited.add(current);
    const nextNeighbors = adjacency.get(current);
    if (nextNeighbors) {
      for (const neighbor of nextNeighbors) {
        if (neighbor !== startId && !visited.has(neighbor)) {
          queue.push(neighbor);
        }
      }
    }
  }

  return visited;
}

/**
 * Computes the transitive upstream root chain, downstream impact chain, and exact highlighted
 * Bezier connectors for `activeNodeId` (`null` returns an idle un-dimmed snapshot).
 */
export function computeFlowTrace(
  activeNodeId: string | null,
  graph: FlowCausalGraph,
): FlowTraceSnapshot {
  if (!activeNodeId) {
    return IDLE_FLOW_TRACE;
  }

  const upstreamSet = walkDirectedChain(activeNodeId, graph.upstreamByNode);
  const downstreamSet = walkDirectedChain(
    activeNodeId,
    graph.downstreamByNode,
    upstreamSet,
  );

  const conflictIds = [...(graph.conflictsByNode.get(activeNodeId) ?? [])].filter(
    (id) => id !== activeNodeId && !upstreamSet.has(id) && !downstreamSet.has(id),
  );
  const conflictSet = new Set(conflictIds);

  const relatedIds = [...(graph.supersedesByNode.get(activeNodeId) ?? [])].filter(
    (id) =>
      id !== activeNodeId &&
      !upstreamSet.has(id) &&
      !downstreamSet.has(id) &&
      !conflictSet.has(id),
  );
  const relatedSet = new Set(relatedIds);

  const upstreamChain = new Set<string>([activeNodeId, ...upstreamSet]);
  const downstreamChain = new Set<string>([activeNodeId, ...downstreamSet]);
  const activeConnectorKeys = new Set<string>();

  for (const connector of graph.connectors) {
    if (connector.kind === "causal") {
      const onTrace = connector.directedPairs.some(
        (pair) =>
          (upstreamChain.has(pair.upstreamId) &&
            upstreamChain.has(pair.downstreamId)) ||
          (downstreamChain.has(pair.upstreamId) &&
            downstreamChain.has(pair.downstreamId)),
      );
      if (onTrace) {
        activeConnectorKeys.add(connector.key);
      }
    } else if (
      connector.fromId === activeNodeId ||
      connector.toId === activeNodeId
    ) {
      activeConnectorKeys.add(connector.key);
    }
  }

  return {
    activeNodeId,
    upstreamIds: [...upstreamSet].sort(compareCodeUnits),
    downstreamIds: [...downstreamSet].sort(compareCodeUnits),
    conflictIds: [...conflictSet].sort(compareCodeUnits),
    relatedIds: [...relatedSet].sort(compareCodeUnits),
    upstreamSet,
    downstreamSet,
    conflictSet,
    relatedSet,
    activeConnectorKeys,
  };
}

export function resolveCardFlowState(
  nodeId: string,
  trace: FlowTraceSnapshot,
): FlowCardState {
  if (!trace.activeNodeId) {
    return "idle";
  }
  if (nodeId === trace.activeNodeId) {
    return "active";
  }
  if (trace.upstreamSet.has(nodeId)) {
    return "upstream";
  }
  if (trace.downstreamSet.has(nodeId)) {
    return "downstream";
  }
  if (trace.conflictSet.has(nodeId)) {
    return "conflict";
  }
  if (trace.relatedSet.has(nodeId)) {
    return "related";
  }
  return "dimmed";
}

export function resolveRelationRoleFromState(
  state: FlowCardState,
): HoverRelationRole | null {
  switch (state) {
    case "idle":
      return null;
    case "active":
      return "self";
    case "upstream":
      return "upstream";
    case "downstream":
      return "downstream";
    case "conflict":
      return "conflict";
    case "related":
      return "related";
    case "dimmed":
      return "dimmed";
  }
}

export function resolveConnectorFlowState(
  connectorKey: string,
  trace: FlowTraceSnapshot,
): FlowEdgeState {
  if (!trace.activeNodeId) {
    return "idle";
  }
  return trace.activeConnectorKeys.has(connectorKey) ? "active" : "dimmed";
}

// ============================================================================
// Human Card & Bottom Impact Detail Bar Display Formatting
// ============================================================================

function cleanInlineChromeText(text: string): string {
  return text
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\s*—\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim();
}

function summarizeNodeScopesSentence(node: LineageGraphNode): string {
  if (node.scopes.length === 0) {
    return "";
  }
  const grouped = groupScopesForHumans(node.scopes);
  const parts: string[] = [];
  if (grouped.domains.length > 0) {
    parts.push(
      `Covers ${grouped.domains.map((d) => d.replace(/-/gu, " ")).join(", ")}`,
    );
  }
  if (grouped.surfaces.length > 0) {
    parts.push(
      `Surface: ${grouped.surfaces.map((s) => s.replace(/-/gu, " ")).join(", ")}`,
    );
  }
  if (grouped.paths.length > 0) {
    const cleanPaths = grouped.paths
      .slice(0, 2)
      .map((p) => p.replace(/\/\*\*.*$/u, "/"));
    parts.push(`Paths: ${cleanPaths.join(", ")}`);
  }
  if (grouped.gates.length > 0) {
    parts.push(`Gates: ${grouped.gates.join(", ")}`);
  }
  return parts.join(" · ");
}

export interface FlowCardDisplay {
  /** Clean human headline (`cleanDisplayTitle`), stripped of redundant prefixes and raw slugs. */
  readonly headline: string;
  /** Decision code (`"D001"`) when present, else `null`. */
  readonly codeTag: string | null;
  /** Quiet 1-line sentence-case subtitle (`"Decision D001"`, `"Specification · In progress"`, etc.). */
  readonly subtitle: string;
  /** Full human title for the Bottom Impact Detail Bar (`"D001: Hybrid Split-Plane Storage"`). */
  readonly fullTitle: string;
  /** Clean 1-sentence human thesis (`extractHumanThesis`) with zero machine prefixes or em dashes. */
  readonly thesis: string;
}

export function resolveFlowCardDisplay(
  node: LineageGraphNode,
  catalogIndex?: NodeTitleIndex,
  locale = "en",
): FlowCardDisplay {
  const isZh = normalizeLineageLocale(locale) === "zh";
  const catalogEntry = catalogIndex?.get(node.id);
  const rawTitle = catalogEntry?.title ?? node.title;
  const split = cleanDisplayTitle(cleanInlineChromeText(rawTitle));
  const idCodeMatch = DECISION_CODE_ID_PATTERN.exec(node.id);
  const codeTag = split.codeTag ?? (idCodeMatch?.[1] ?? null);

  const baseTypeLabel =
    node.type === "decision" && codeTag
      ? isZh
        ? `决策 ${codeTag}`
        : `Decision ${codeTag}`
      : isZh
        ? (ZH_NODE_TYPE_LABELS[node.type] ?? formatNodeTypeLabel(node.type))
        : formatNodeTypeLabel(node.type);

  const spineStatus = describeDarkCockpitSpineStatus({
    status: node.status,
    ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
    needsReview: node.needsReview,
  });
  const localizedStatus =
    spineStatus !== null
      ? isZh
        ? (ZH_SPINE_STATUS_LABELS[spineStatus] ?? spineStatus)
        : spineStatus
      : null;

  const subtitle =
    localizedStatus !== null
      ? `${baseTypeLabel} · ${localizedStatus}`
      : baseTypeLabel;

  const fullTitle = codeTag ? `${codeTag}: ${split.headline}` : split.headline;
  const navHeadline = resolveSpineNavTitle({
    id: node.id,
    title: rawTitle,
    ...(catalogEntry?.navTitle ? { navTitle: catalogEntry.navTitle } : {}),
    type: node.type,
  });

  const l1Candidate =
    catalogEntry?.l1Summary && catalogEntry.l1Summary.trim().length > 0
      ? cleanInlineChromeText(catalogEntry.l1Summary)
      : "";
  const rawExtracted =
    l1Candidate.length > 0
      ? l1Candidate
      : cleanInlineChromeText(extractHumanThesis(catalogEntry?.l0Signature, rawTitle));
  const cleanedExtractedHeadline = cleanDisplayTitle(rawExtracted).headline;
  const isDuplicateOfTitle =
    rawExtracted.length === 0 ||
    rawExtracted.toLowerCase() === cleanInlineChromeText(rawTitle).toLowerCase() ||
    cleanedExtractedHeadline.toLowerCase() === split.headline.toLowerCase();

  const thesis = isDuplicateOfTitle
    ? summarizeNodeScopesSentence(node)
    : rawExtracted;

  return {
    headline: navHeadline,
    codeTag,
    subtitle,
    fullTitle,
    thesis,
  };
}

export type LoadedNodeMap = ReadonlyMap<string, LineageGraphNode>;

export function buildLoadedNodeMap(
  nodes: readonly LineageGraphNode[],
): LoadedNodeMap {
  const map = new Map<string, LineageGraphNode>();
  for (const node of nodes) {
    map.set(node.id, node);
  }
  return map;
}

export interface FocalBarDisplay {
  readonly title: string;
  /** Non-null only when `focalNodeId` is unresolved in both `catalogIndex` and `loadedNodes`. */
  readonly unresolvedIdFallback: string | null;
}

export function resolveFocalBarDisplay(
  focalNodeId: string,
  catalogIndex?: NodeTitleIndex,
  loadedNodes?: LoadedNodeMap,
): FocalBarDisplay {
  const isResolved =
    Boolean(catalogIndex?.has(focalNodeId)) ||
    Boolean(loadedNodes?.has(focalNodeId));

  let title: string;
  if (catalogIndex?.has(focalNodeId)) {
    title = cleanInlineChromeText(resolveNodeTitle(focalNodeId, catalogIndex));
  } else {
    const graphNode = loadedNodes?.get(focalNodeId);
    if (graphNode) {
      const split = cleanDisplayTitle(cleanInlineChromeText(graphNode.title));
      const idCodeMatch = DECISION_CODE_ID_PATTERN.exec(graphNode.id);
      const codeTag = split.codeTag ?? (idCodeMatch?.[1] ?? null);
      title = codeTag ? `${codeTag}: ${split.headline}` : split.headline;
    } else {
      title = cleanInlineChromeText(resolveNodeTitle(focalNodeId, catalogIndex));
    }
  }

  return {
    title,
    unresolvedIdFallback: isResolved ? null : focalNodeId,
  };
}

// ============================================================================
// Health Attention Count & Error Classification
// ============================================================================

export function countGraphAttentionItems(
  nodes: readonly LineageGraphNode[],
  anomalies: GraphAnomaliesSummary,
): number {
  const cascadeUpstreams = new Set(
    anomalies.stalenessCascades.map((c) => c.upstreamNodeId),
  );
  let standaloneNeedsReview = 0;
  for (const node of nodes) {
    if (node.needsReview && !cascadeUpstreams.has(node.id)) {
      standaloneNeedsReview += 1;
    }
  }
  return (
    anomalies.stalenessCascades.length +
    anomalies.unresolvedContradictions.length +
    anomalies.unaddressedProblemIds.length +
    standaloneNeedsReview
  );
}

export interface LineageErrorInfo {
  readonly code: string;
  readonly message: string;
  readonly unimplemented: boolean;
}

export function describeLineageError(error: unknown): LineageErrorInfo {
  if (error instanceof WikiWizRpcClientError) {
    return {
      code: error.code,
      message: error.message,
      unimplemented: error.code === "UNIMPLEMENTED",
    };
  }
  if (error instanceof Error) {
    return {
      code: "UNKNOWN_ERROR",
      message: error.message,
      unimplemented: false,
    };
  }
  return {
    code: "UNKNOWN_ERROR",
    message: String(error),
    unimplemented: false,
  };
}
