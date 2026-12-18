/**
 * Shared Typed Fixtures & Mock Builders for `WOS-26` Offline Client Tests
 * (`packages/dsh-plugin/test/client/catchup/fixtures.ts`).
 */

import { measureToolPrunerBudget } from "../../../src/contracts/dsh-sdk.js";
import type {
  AiSettingsUpdateParams,
  BlindSpotCluster,
  MetabolismRunNowResult,
  MetabolismRunRecord,
  NodeCatalogItem,
  PendingProposalSummary,
  ProposalReviewParams,
  ProposalReviewResult,
  ProposalReviewTelemetryEvent,
  TelemetryCatchUpResult,
  WikiWizAiSettings,
  WorkspaceSummary,
} from "../../../src/contracts/rpc.js";
import type {
  WikiWebActiveScope,
  WikiWebNavigationActions,
  WikiWizDraftSeed,
  WikiWizRpcClient,
} from "../../../src/contracts/views.js";

export const MOCK_WORKSPACE_SUMMARY: WorkspaceSummary = {
  workspaceId: "wikiwiz",
  name: "WikiWiz",
  role: "product-workspace",
  workspacePath: "/Users/test/WizOS/WikiWiz",
  canonicalRef: "refs/heads/main",
  commitSha: "f0dd1b0e5f9330d24afc384e6727ffb4553532ec",
  inheritedCommitSha: null,
  nodeCount: 22,
  inheritedNodeCount: 0,
  pendingProposalCount: 2,
  needsReviewCount: 1,
  unresolvedMissCount: 3,
};

export const MOCK_ACTIVE_SCOPE: WikiWebActiveScope = {
  mode: "unified-wizos",
  workspacePath: MOCK_WORKSPACE_SUMMARY.workspacePath,
  workspaceSummary: MOCK_WORKSPACE_SUMMARY,
};

function makeCatalogItem(
  overrides: Partial<NodeCatalogItem> & Pick<NodeCatalogItem, "id" | "title" | "type">,
): NodeCatalogItem {
  return {
    layer: "what-and-how",
    status: "active-truth",
    owners: ["john"],
    scopes: ["domain:dsh-plugin"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: `wiki/${overrides.id}.md`,
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: `[${overrides.id}] — Calm test summary for ${overrides.title}.`,
    l0Tokens: 24,
    l1Tokens: 120,
    l2Tokens: 420,
    outboundEdgeCount: 2,
    inboundEdgeCount: 2,
    ...overrides,
  };
}

export const CATCHUP_BASE_CATALOG: readonly NodeCatalogItem[] = [
  makeCatalogItem({
    id: "vision-wikiwiz",
    topic: "Strategy & mission",
    title: "Vision: Shared Epistemic Memory for WizOS",
    type: "vision",
    layer: "why",
    status: "active-truth",
  }),
  makeCatalogItem({
    id: "D001-hybrid-git-markdown-storage",
    topic: "Core engine",
    title: "D001: Hybrid Split-Plane Storage",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
  }),
  makeCatalogItem({
    id: "D004-spine-first-left-sidebar-surface",
    topic: "Interface",
    title: "D004: Spine-First Left-Sidebar Surface",
    type: "decision",
    layer: "choices",
    status: "superseded",
  }),
  makeCatalogItem({
    id: "spec-sqlite-ddl-v1",
    topic: "Core engine",
    title: "Spec: Disposable SQLite Sidecar Schemas",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
  }),
  makeCatalogItem({
    id: "spec-human-ui-and-reading-ergonomics",
    topic: "Interface",
    title: "Spec: Human-First UI and Reading Ergonomics",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "in-progress",
  }),
  makeCatalogItem({
    id: "arch-flagged-drift",
    topic: "Interface",
    title: "Architecture: Federated Context Seam",
    type: "architecture",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
    needsReview: true,
  }),
  makeCatalogItem({
    id: "landmine-dsh-client-lazy-cjs",
    topic: "Empirical guardrails",
    title: "Landmine: Browser Client Bundles Must Emit Lazy-CJS",
    type: "landmine",
    layer: "empirical-guardrails",
    status: "active-truth",
  }),
];

export const SAMPLE_WORKING_NOTE: NodeCatalogItem = makeCatalogItem({
  id: "note-sprint2-observations",
  title: "Exploratory Note: Sprint 2 Spine Observations",
  type: "note",
  layer: "what-and-how",
  status: "exploratory",
  governanceZone: "autonomous-agent",
});

export const SAMPLE_PENDING_PROPOSALS: readonly PendingProposalSummary[] = [
  {
    proposalId: "prop-patch-sql",
    operation: "patch-node",
    targetNodeId: "spec-sqlite-ddl-v1",
    targetTitle: "Disposable SQLite Sidecar Schemas",
    targetNodeExists: true,
    supersedesNodeId: null,
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: "wiki/specs/spec-sqlite-ddl-v1.md",
    rationale: "Add telemetry_watermarks index — observed during WOS-25 benchmark.",
    producerId: "daily-harvester",
    modelTier: "economy",
    confidence: 0.91,
    scopes: ["domain:storage-architecture", "path:packages/core/**"],
    provenanceRefs: [{ uri: "linear://WOS-25", kind: "work-ref" }],
    createdAt: "2026-11-30T14:00:00.000Z",
    updatedAt: "2026-11-30T15:30:00.000Z",
    baseContentSha256: "b".repeat(64),
    baseFreshness: "fresh",
  },
  {
    proposalId: "prop-new-landmine",
    operation: "create-node",
    targetNodeId: "landmine-vnode-style-text",
    targetTitle: "VNode Text Helper Walks Inline Style Tags",
    targetNodeExists: false,
    supersedesNodeId: null,
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: "wiki/landmines/landmine-vnode-style-text.md",
    rationale: "Mount view CSS in document.head so text assertions stay clean.",
    producerId: "dsh-session:wos-26",
    modelTier: "frontier",
    confidence: 0.95,
    scopes: ["path:packages/dsh-plugin/src/client/**"],
    provenanceRefs: [{ uri: "linear://WOS-26", kind: "work-ref" }],
    createdAt: "2026-11-30T16:10:00.000Z",
    updatedAt: "2026-11-30T16:20:00.000Z",
    baseFreshness: "fresh",
  },
];

/**
 * Harvester draft whose staged base no longer matches `refs/heads/main` (`D007`, `WOS-48`).
 * It must never raise the `Catch up` badge, light a spine dot, or appear as a human decision.
 */
export const SAMPLE_STALE_PROPOSAL: PendingProposalSummary = {
  ...SAMPLE_PENDING_PROPOSALS[0]!,
  proposalId: "prop-stale-nav-title",
  targetNodeId: "spec-human-ui-and-reading-ergonomics",
  targetTitle: "Human-First UI and Reading Ergonomics",
  rationale: "An older draft would strip nav_title and topic from the spec.",
  producerId: "daily-harvester",
  baseContentSha256: "c".repeat(64),
  baseFreshness: "stale-base",
  createdAt: "2026-11-30T17:00:00.000Z",
  updatedAt: "2026-11-30T17:10:00.000Z",
};

export const SAMPLE_BLIND_SPOT_CLUSTERS: readonly BlindSpotCluster[] = [
  {
    clusterKey: "domain:billing-webhooks",
    label: "Billing webhooks domain",
    scopes: ["domain:billing-webhooks", "path:packages/billing/**"],
    missIds: ["miss-1", "miss-2"],
    missCount: 2,
    reasons: ["zero-governing-nodes", "needs-frontier-escalation"],
    sampleQueries: ["Idempotency retry window — Stripe webhook signature verification"],
    workRefs: ["linear://WOS-41"],
    latestMissAt: "2026-11-30T16:05:00.000Z",
    misses: [
      {
        missId: "miss-1",
        workspaceId: "wikiwiz",
        reason: "zero-governing-nodes",
        requestedScopes: ["domain:billing-webhooks", "path:packages/billing/**"],
        queryText: "Idempotency retry window — Stripe webhook signature verification",
        workRef: "linear://WOS-41",
        resolvedByNodeId: null,
        createdAt: "2026-11-30T15:50:00.000Z",
      },
      {
        missId: "miss-2",
        workspaceId: "wikiwiz",
        reason: "needs-frontier-escalation",
        requestedScopes: ["domain:billing-webhooks"],
        escalationSummary: "Missing webhook retry contract",
        workRef: "linear://WOS-41",
        resolvedByNodeId: null,
        createdAt: "2026-11-30T16:05:00.000Z",
      },
    ],
  },
];

export const SAMPLE_CERTIFICATIONS: readonly ProposalReviewTelemetryEvent[] = [
  {
    reviewId: "rev-001",
    proposalId: "prop-d005",
    producerId: "human",
    producerModelTier: "frontier",
    operation: "create-node",
    candidateNodeType: "decision",
    targetNodeId: "D001-hybrid-git-markdown-storage",
    decision: "accept",
    reason: "Ratified One Calm Place architecture.",
    editDistanceChars: 0,
    reviewer: "john",
    createdAt: "2026-11-30T12:00:00.000Z",
  },
];

export const SAMPLE_HARVESTER_RUN: MetabolismRunRecord = {
  runId: "run-harvester-01",
  workspaceId: "wikiwiz",
  cadence: "daily-harvester",
  modelTier: "economy",
  status: "succeeded",
  windowSince: "2026-11-29T11:00:00.000Z",
  windowUntil: "2026-11-30T11:00:00.000Z",
  sourceCommitSha: "f0dd1b0",
  sessionsScanned: 4,
  commitsScanned: 3,
  receiptsScanned: 2,
  proposalsSubmitted: 2,
  proposalsCoalesced: 0,
  findingsQuarantined: 0,
  summaryJson: {},
  errorMessage: null,
  startedAt: "2026-11-30T11:00:00.000Z",
  completedAt: "2026-11-30T11:00:02.000Z",
};

export function makeCatchUpResult(
  overrides: Partial<TelemetryCatchUpResult> = {},
): TelemetryCatchUpResult {
  const pendingProposals = overrides.pendingProposals ?? SAMPLE_PENDING_PROPOSALS;
  const blindSpotClusters = overrides.blindSpotClusters ?? SAMPLE_BLIND_SPOT_CLUSTERS;
  const pendingTargetNodeIds =
    overrides.pendingTargetNodeIds ??
    [...new Set(pendingProposals.map((item) => item.targetNodeId))];
  return {
    workspaceId: "wikiwiz",
    pendingProposals,
    pendingTargetNodeIds,
    blindSpotClusters,
    unresolvedMissCount: blindSpotClusters.reduce((acc, c) => acc + c.missCount, 0),
    recentCertifications: SAMPLE_CERTIFICATIONS,
    recentReviewEvents: SAMPLE_CERTIFICATIONS,
    latestHarvesterRun: SAMPLE_HARVESTER_RUN,
    latestMetabolismRun: SAMPLE_HARVESTER_RUN,
    harvesterSchedule: {
      label: "Harvester",
      localScheduleLabel: "6:00 am",
      rrule: "FREQ=DAILY;BYHOUR=6;BYMINUTE=0",
      taskTitle: "Harvest WikiWiz session receipts",
    },
    // `D010` / `WOS-65`: no DSH scheduled task is active, so the footer must say `Sweeper - Manual`.
    sweeperSchedule: {
      label: "Sweeper",
      localScheduleLabel: "Manual",
      rrule: "",
      taskTitle: "Sweep WikiWiz epistemic graph",
      scheduled: false,
    },
    attentionCount: pendingProposals.length + blindSpotClusters.length,
    ...overrides,
  };
}

/** `D010` / `WOS-65` transparent background AI settings for the spine footer popover. */
export function makeAiSettings(
  overrides: Partial<WikiWizAiSettings> = {},
): WikiWizAiSettings {
  return {
    autoCaptureEnabled: true,
    backgroundModel: null,
    defaultModel: { provider: "deepseek", model: "deepseek-chat" },
    effectiveModel: { provider: "deepseek", model: "deepseek-chat" },
    availableModels: [
      {
        provider: "deepseek",
        providerName: "DeepSeek",
        model: "deepseek-chat",
        modelName: "DeepSeek Chat",
      },
      {
        provider: "anthropic",
        providerName: "Anthropic",
        model: "claude-sonnet-4-5",
        modelName: "Claude Sonnet 4.5",
      },
    ],
    persistenceMode: "dsh-config",
    ...overrides,
  };
}

export function makeRunNowResult(
  overrides: Partial<MetabolismRunNowResult> = {},
): MetabolismRunNowResult {
  return {
    dryRun: false,
    run: {
      ...SAMPLE_HARVESTER_RUN,
      runId: "run-harvester-now",
      sessionsScanned: 5,
      proposalsSubmitted: 2,
    },
    watermark: null,
    candidateProposals: [],
    stagedProposals: [],
    coalescedCount: 0,
    noLinear: true,
    statusLine: "Scanned 5 sessions · 2 drafts",
    prunerBudget: measureToolPrunerBudget("Scanned 5 sessions · 2 drafts"),
    truncatedForPruner: false,
    ...overrides,
  };
}

export interface RecordedNavigationCalls {
  readonly atlasCalls: Array<string | null | undefined>;
  readonly inboxCalls: Array<string | null | undefined>;
  readonly inlineReviewCalls: Array<{ targetNodeId: string; proposalId?: string | null }>;
  readonly draftSeeds: WikiWizDraftSeed[];
  readonly lineageCalls: Array<string | null | undefined>;
  readonly lensCalls: Array<readonly string[] | undefined>;
  refreshCount: number;
}

export function createMockNavigation(
  options: {
    readonly includeSprint2Callbacks?: boolean;
  } = {},
): {
  readonly navigation: WikiWebNavigationActions;
  readonly recorded: RecordedNavigationCalls;
} {
  const recorded: RecordedNavigationCalls = {
    atlasCalls: [],
    inboxCalls: [],
    inlineReviewCalls: [],
    draftSeeds: [],
    lineageCalls: [],
    lensCalls: [],
    refreshCount: 0,
  };

  const includeSprint2 = options.includeSprint2Callbacks ?? true;

  const navigation: WikiWebNavigationActions = {
    openAtlas(nodeId) {
      recorded.atlasCalls.push(nodeId);
    },
    openInbox(proposalId) {
      recorded.inboxCalls.push(proposalId);
    },
    ...(includeSprint2
      ? {
          openInlineReview(targetNodeId: string, proposalId?: string | null) {
            recorded.inlineReviewCalls.push({
              targetNodeId,
              ...(proposalId !== undefined ? { proposalId } : {}),
            });
          },
          openDraftFromScopes(seed: WikiWizDraftSeed) {
            recorded.draftSeeds.push(seed);
          },
        }
      : {}),
    openLineage(focalNodeId) {
      recorded.lineageCalls.push(focalNodeId);
    },
    openLens(scopes) {
      recorded.lensCalls.push(scopes);
    },
    async refreshWorkspaceStatus() {
      recorded.refreshCount += 1;
    },
  };

  return { navigation, recorded };
}

export function createMockRpcClient(
  handlers: {
    readonly onCatchUp?: (params: unknown) => Promise<TelemetryCatchUpResult>;
    readonly onRunNow?: (params: unknown) => Promise<MetabolismRunNowResult>;
    readonly onListNodes?: (params: unknown) => Promise<{ items: readonly NodeCatalogItem[] }>;
    readonly onGetAiSettings?: (params: unknown) => Promise<WikiWizAiSettings>;
    readonly onUpdateAiSettings?: (params: unknown) => Promise<WikiWizAiSettings>;
    readonly onReviewProposal?: (params: ProposalReviewParams) => Promise<ProposalReviewResult>;
  } = {},
): WikiWizRpcClient {
  const defaultCatchUp = async () => makeCatchUpResult();
  const defaultRunNow = async () => makeRunNowResult();

  // `D010` / `WOS-65`: keep one mutable settings row so toggle and model-pick round trips behave
  // like the real `ai.settings.get` / `ai.settings.update` host pair.
  let aiSettings = makeAiSettings();
  const defaultGetAiSettings = async () => aiSettings;
  const defaultUpdateAiSettings = async (params: unknown): Promise<WikiWizAiSettings> => {
    const patch = (params ?? {}) as AiSettingsUpdateParams;
    aiSettings = {
      ...aiSettings,
      ...(patch.autoCaptureEnabled !== undefined
        ? { autoCaptureEnabled: patch.autoCaptureEnabled }
        : {}),
      ...(patch.backgroundModel !== undefined
        ? { backgroundModel: patch.backgroundModel }
        : {}),
      effectiveModel:
        patch.backgroundModel !== undefined
          ? (patch.backgroundModel ?? aiSettings.defaultModel)
          : aiSettings.effectiveModel,
    };
    return aiSettings;
  };

  const callImpl = async (method: string, params: unknown): Promise<any> => {
    if (method === "telemetry.catchUp") {
      return (handlers.onCatchUp ?? defaultCatchUp)(params);
    }
    if (method === "metabolism.runNow") {
      return (handlers.onRunNow ?? defaultRunNow)(params);
    }
    if (method === "ai.settings.get") {
      return (handlers.onGetAiSettings ?? defaultGetAiSettings)(params);
    }
    if (method === "ai.settings.update") {
      return (handlers.onUpdateAiSettings ?? defaultUpdateAiSettings)(params);
    }
    if (method === "nodes.list") {
      const listRes = await (handlers.onListNodes ??
        (async () => ({ items: CATCHUP_BASE_CATALOG })))(params);
      return {
        workspaceId: "wikiwiz",
        sourceRef: "refs/heads/main",
        commitSha: "f0dd1b0",
        totalCount: listRes.items.length,
        items: listRes.items,
      };
    }
    if (method === "proposals.review" && handlers.onReviewProposal) {
      return handlers.onReviewProposal(params as ProposalReviewParams);
    }
    throw new Error(`Unexpected RPC call in catchup test: ${method}`);
  };

  return {
    call: callImpl as WikiWizRpcClient["call"],
    workspaceStatus: () => Promise.reject(new Error("unused")),
    listNodes: (params) => callImpl("nodes.list", params),
    getNode: () => Promise.reject(new Error("unused")),
    saveAtlasNode: () => Promise.reject(new Error("unused")),
    listProposals: () => Promise.reject(new Error("unused")),
    submitProposal: () => Promise.reject(new Error("unused")),
    reviewProposal: (params) =>
      handlers.onReviewProposal
        ? handlers.onReviewProposal(params)
        : Promise.reject(new Error("unused")),
    getGraphImpact: () => Promise.reject(new Error("unused")),
    compileContext: () => Promise.reject(new Error("unused")),
    getAiSettings: (params) => callImpl("ai.settings.get", params),
    updateAiSettings: (params) => callImpl("ai.settings.update", params),
  };
}
