/**
 * Offline fixtures & mock RPC client for the Atlas view suites (`WOS-6`).
 *
 * Everything is a plain in-memory object: no `fetch`, no JSDOM, no SQLite sidecars.
 */

import type { MountedTestTree } from "../../helpers/vnode-harness.js";
import type {
  AtlasSaveNodeParams,
  AtlasSaveNodeResult,
  GraphEdgeRecord,
  NodeCatalogItem,
  NodeDigestRecord,
  NodeGetParams,
  NodeGetResult,
  NodesListParams,
  NodesListResult,
  ProseSimplifyParams,
  ProseSimplifyResult,
  WikiWizRpcMethod,
  WikiWizRpcMethodMap,
  WorkspaceStatusParams,
  WorkspaceStatusResult,
  WorkspaceSummary,
} from "../../../src/contracts/rpc.js";
import { measureToolPrunerBudget } from "../../../src/contracts/dsh-sdk.js";
import type {
  ScopeSelector,
  WikiNode,
} from "@wikiwiz/core/contracts/ontology.js";
import type {
  WikiWebAtlasViewProps,
  WikiWebNavigationActions,
  WikiWizRpcClient,
} from "../../../src/contracts/views.js";
import type { StagedProposalRecord } from "@wikiwiz/core/contracts/proposals.js";

export const WORKSPACE_SUMMARY: WorkspaceSummary = {
  workspaceId: "wikiwiz",
  name: "WikiWiz",
  role: "product-workspace",
  workspacePath: "/Users/test/WizOS/WikiWiz",
  canonicalRef: "refs/heads/main",
  commitSha: "6f110ea111111111111111111111111111111111",
  inheritsFrom: "../wiki",
  inheritedCommitSha: "2222222222222222222222222222222222222222",
  nodeCount: 18,
  inheritedNodeCount: 5,
  pendingProposalCount: 4,
  needsReviewCount: 2,
  unresolvedMissCount: 1,
};

export function makeWorkspaceStatus(): WorkspaceStatusResult {
  return {
    activeScopeMode: "unified-wizos",
    currentWorkspace: WORKSPACE_SUMMARY,
    availableWorkspaces: [WORKSPACE_SUMMARY],
  };
}

export function makeWikiNode(overrides: Partial<WikiNode> = {}): WikiNode {
  const base: WikiNode = {
    id: "note-atlas",
    title: "Atlas note",
    type: "note",
    status: "exploratory",
    owners: ["john"],
    scopes: ["domain:ui-architecture", "path:packages/dsh-plugin/**"],
    invariants: { ad_block_height_pt: 244, review_cycle_days: 7 },
    links: {},
    body: "# Atlas note\n\nAtlas reads [[D004-spine-first-left-sidebar-surface]] for context.\n\n- first claim\n- second claim\n",
    rawMarkdown:
      "---\nid: note-atlas\ntype: note\nstatus: exploratory\nowners: [john]\n---\n\n# Atlas note\n\nAtlas reads [[D004-spine-first-left-sidebar-surface]] for context.\n",
    wikilinks: ["D004-spine-first-left-sidebar-surface"],
    provenance: {
      workspaceId: "wikiwiz",
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: "6f110ea111111111111111111111111111111111",
      blobSha: null,
      contentSha256: "base-content-sha-1",
      relativePath: "wiki/notes/note-atlas.md",
    },
  };
  return { ...base, ...overrides };
}

export function makeCatalogItem(
  overrides: Partial<NodeCatalogItem> = {},
): NodeCatalogItem {
  return {
    id: "note-atlas",
    title: "Atlas note",
    type: "note",
    layer: "raw-entry",
    status: "exploratory",
    owners: ["john"],
    scopes: ["domain:ui-architecture"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: "wiki/notes/note-atlas.md",
    contentSha256: "base-content-sha-1",
    governanceZone: "autonomous-agent",
    l0Signature: "[note-atlas | note | exploratory]",
    l0Tokens: 12,
    l1Tokens: 98,
    l2Tokens: 240,
    outboundEdgeCount: 0,
    inboundEdgeCount: 0,
    ...overrides,
  };
}

export function makeNodesListResult(
  items: readonly NodeCatalogItem[] = [],
): NodesListResult {
  return {
    workspaceId: "wikiwiz",
    sourceRef: "refs/heads/main",
    commitSha: "6f110ea111111111111111111111111111111111",
    totalCount: items.length,
    items,
  };
}

export function makeDigest(
  node: WikiNode,
  overrides: Partial<NodeDigestRecord> = {},
): NodeDigestRecord {
  return {
    nodeId: node.id,
    contentSha256: node.provenance.contentSha256,
    l0Signature: `[${node.id} | ${node.type} | ${node.status}]`,
    l1Digest: `# ${node.title}\n\nDigest summary for ${node.id}.`,
    l0Tokens: 34,
    l1Tokens: 210,
    l2Tokens: 640,
    generator: "deterministic-v1",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeEdge(overrides: Partial<GraphEdgeRecord> = {}): GraphEdgeRecord {
  return {
    sourceId: "note-atlas",
    verb: "derives-from",
    targetId: "D004-spine-first-left-sidebar-surface",
    isExternalUri: false,
    ordinal: 0,
    ...overrides,
  };
}

export function makeNodeGetResult(
  overrides: Partial<NodeGetResult> = {},
): NodeGetResult {
  return {
    node: makeWikiNode(),
    digest: null,
    outboundEdges: [],
    inboundEdges: [],
    inboundWikilinks: [],
    governanceZone: null,
    ...overrides,
  };
}

export function makeStagedProposal(
  overrides: Partial<StagedProposalRecord> = {},
): StagedProposalRecord {
  return {
    proposalId: "prop-atlas-1",
    fingerprintSha256: "fingerprint-sha-1",
    status: "pending",
    operation: "patch-node",
    targetNodeId: "note-atlas",
    supersedesNodeId: null,
    candidateNodeType: "note",
    candidateEpistemicStatus: "exploratory",
    targetRelativePath: "wiki/notes/note-atlas.md",
    baseContentSha256: "base-content-sha-1",
    proposedMarkdown: "# Staged\n",
    structuredPatch: null,
    rationale: "Staged from Atlas.",
    producerId: "atlas",
    modelTier: "economy",
    confidence: null,
    scopes: [],
    provenanceRefs: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null,
    appliedCommitSha: null,
    ...overrides,
  };
}

export function makeSavedDirectResult(node: WikiNode): AtlasSaveNodeResult {
  return {
    outcome: "saved-direct",
    governanceZone: "autonomous-agent",
    node,
  };
}

export function makeStagedResult(
  proposal: StagedProposalRecord = makeStagedProposal(),
): AtlasSaveNodeResult {
  return {
    outcome: "staged-proposal",
    governanceZone: "human-ratified",
    proposal,
  };
}

export function makeProseSimplifyResult(
  overrides: Partial<ProseSimplifyResult> = {},
): ProseSimplifyResult {
  const originalPassage = overrides.originalPassage ?? "Original selected passage.";
  const simplifiedPassage = overrides.simplifiedPassage ?? "Simpler selected passage.";
  return {
    workspaceId: "wikiwiz",
    originalPassage,
    simplifiedPassage,
    synthesisMode: "llm",
    prunerBudget: measureToolPrunerBudget(simplifiedPassage),
    ...overrides,
  };
}

export interface MockRpcOptions {
  readonly listNodes?: (
    params: NodesListParams,
  ) => NodesListResult | Promise<NodesListResult>;
  readonly getNode?: (params: NodeGetParams) => NodeGetResult | Promise<NodeGetResult>;
  readonly saveAtlasNode?: (
    params: AtlasSaveNodeParams,
  ) => AtlasSaveNodeResult | Promise<AtlasSaveNodeResult>;
  readonly simplifyProse?: (
    params: ProseSimplifyParams,
  ) => ProseSimplifyResult | Promise<ProseSimplifyResult>;
}

export interface MockRpcCalls {
  readonly listNodes: NodesListParams[];
  readonly getNode: NodeGetParams[];
  readonly saveAtlasNode: AtlasSaveNodeParams[];
  readonly simplifyProse: ProseSimplifyParams[];
}

export interface MockRpcHandle {
  readonly rpc: WikiWizRpcClient;
  readonly calls: MockRpcCalls;
}

function unexpectedCall(method: string): Promise<never> {
  return Promise.reject(new Error(`Unexpected RPC call: ${method}`));
}

export function makeMockRpc(options: MockRpcOptions = {}): MockRpcHandle {
  const calls: MockRpcCalls = {
    listNodes: [],
    getNode: [],
    saveAtlasNode: [],
    simplifyProse: [],
  };

  const handleSimplify = async (
    params: ProseSimplifyParams,
  ): Promise<ProseSimplifyResult> => {
    calls.simplifyProse.push(params);
    if (options.simplifyProse) {
      return options.simplifyProse(params);
    }
    return makeProseSimplifyResult({
      originalPassage: params.passage,
      simplifiedPassage: params.passage
        .replace(/\bin\s+order\s+to\b/giu, (m) => (m[0] === "I" ? "To" : "to"))
        .replace(/\butilize\b/giu, "use"),
    });
  };

  const rpc: WikiWizRpcClient = {
    call: async <M extends WikiWizRpcMethod>(
      method: M,
      params: WikiWizRpcMethodMap[M]["params"],
    ): Promise<WikiWizRpcMethodMap[M]["result"]> => {
      if (method === "prose.simplify") {
        return (await handleSimplify(
          params as ProseSimplifyParams,
        )) as WikiWizRpcMethodMap[M]["result"];
      }
      if (method === "nodes.get") {
        return (await rpc.getNode(
          params as NodeGetParams,
        )) as WikiWizRpcMethodMap[M]["result"];
      }
      if (method === "nodes.list") {
        return (await rpc.listNodes(
          params as NodesListParams,
        )) as WikiWizRpcMethodMap[M]["result"];
      }
      if (method === "atlas.saveNode") {
        return (await rpc.saveAtlasNode(
          params as AtlasSaveNodeParams,
        )) as WikiWizRpcMethodMap[M]["result"];
      }
      return unexpectedCall(method);
    },
    workspaceStatus: async (_params?: WorkspaceStatusParams) => makeWorkspaceStatus(),
    listNodes: async (params = {}) => {
      calls.listNodes.push(params);
      if (!options.listNodes) {
        return makeNodesListResult();
      }
      return options.listNodes(params);
    },
    getNode: async (params) => {
      calls.getNode.push(params);
      if (!options.getNode) {
        throw new Error("Mock RPC: getNode handler not configured");
      }
      return options.getNode(params);
    },
    saveAtlasNode: async (params) => {
      calls.saveAtlasNode.push(params);
      if (!options.saveAtlasNode) {
        throw new Error("Mock RPC: saveAtlasNode handler not configured");
      }
      return options.saveAtlasNode(params);
    },
    simplifyProse: handleSimplify,
    listProposals: () => unexpectedCall("proposals.list"),
    submitProposal: () => unexpectedCall("proposals.submit"),
    reviewProposal: () => unexpectedCall("proposals.review"),
    getGraphImpact: () => unexpectedCall("graph.impact"),
    compileContext: () => unexpectedCall("context.compile"),
  };

  return { rpc, calls };
}

export interface NavigationRecorder {
  readonly navigation: WikiWebNavigationActions;
  readonly atlasOpened: Array<string | null | undefined>;
  readonly inboxOpened: Array<string | null | undefined>;
  readonly lineageOpened: Array<string | null | undefined>;
  readonly lensScopes: Array<readonly ScopeSelector[] | undefined>;
  refreshCount(): number;
}

export function makeNavigation(): NavigationRecorder {
  const atlasOpened: Array<string | null | undefined> = [];
  const inboxOpened: Array<string | null | undefined> = [];
  const lineageOpened: Array<string | null | undefined> = [];
  const lensScopes: Array<readonly ScopeSelector[] | undefined> = [];
  let refreshCalls = 0;

  const navigation: WikiWebNavigationActions = {
    openAtlas(nodeId) {
      atlasOpened.push(nodeId);
    },
    openInbox(proposalId) {
      inboxOpened.push(proposalId);
    },
    openLineage(focalNodeId) {
      lineageOpened.push(focalNodeId);
    },
    openLens(scopes) {
      lensScopes.push(scopes);
    },
    async refreshWorkspaceStatus() {
      refreshCalls += 1;
    },
  };

  return {
    navigation,
    atlasOpened,
    inboxOpened,
    lineageOpened,
    lensScopes,
    refreshCount: () => refreshCalls,
  };
}

export function makeAtlasProps(
  overrides: Partial<WikiWebAtlasViewProps> = {},
): WikiWebAtlasViewProps {
  return {
    rpc: makeMockRpc().rpc,
    scope: { mode: "unified-wizos", workspaceSummary: null },
    locale: "en",
    t: (key: string) => key,
    navigation: makeNavigation().navigation,
    selectedNodeId: null,
    onSelectNode: () => {},
    ...overrides,
  };
}

/**
 * Settles pending async RPC promises (the harness only awaits microtask/timer turns inside
 * `flushEffects`, which is a no-op when no effects are queued).
 */
export async function settle<T>(mounted: MountedTestTree<T>): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await mounted.flushEffects();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await mounted.flushEffects();
}
