/**
 * Deterministic Offline Fixtures & Mock RPC Client for View 2: Ratification Inbox tests.
 *
 * Implements the locked `WikiWizRpcClient` surface in memory so `node --test` can exercise
 * queue filtering, review promotion, and telemetry-bearing rejection without SQLite, network,
 * DOM, or the DSH Host.
 */

import type {
  AtlasSaveNodeParams,
  AtlasSaveNodeResult,
  InboxProposalItem,
  NodeType,
  ProposalOperation,
  ProposalProducerTier,
  ProposalReviewParams,
  ProposalReviewResult,
  ProposalReviewTelemetryEvent,
  ProposalStatus,
  ProposalsListParams,
  ProposalsListResult,
  StagedProposalRecord,
  WorkspaceSummary,
} from "../../../src/contracts/rpc.js";
import type { WikiWebActiveScope, WikiWebNavigationActions, WikiWizRpcClient } from "../../../src/contracts/views.js";

export const FIXTURE_COMMIT_SHA = "a748d71".padEnd(40, "0");

export function createWorkspaceSummary(
  overrides: Partial<WorkspaceSummary> = {},
): WorkspaceSummary {
  return {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace",
    workspacePath: "/Users/test/WizOS/WikiWiz",
    canonicalRef: "refs/heads/main",
    commitSha: FIXTURE_COMMIT_SHA,
    inheritsFrom: "../wiki",
    inheritedCommitSha: "2222222222222222222222222222222222222222",
    nodeCount: 18,
    inheritedNodeCount: 5,
    pendingProposalCount: 3,
    needsReviewCount: 2,
    unresolvedMissCount: 1,
    ...overrides,
  };
}

export function createInboxScope(overrides: Partial<WikiWebActiveScope> = {}): WikiWebActiveScope {
  return {
    mode: "workspace",
    workspacePath: "/Users/test/WizOS/WikiWiz",
    workspaceSummary: createWorkspaceSummary(),
    ...overrides,
  };
}

export const PENDING_MARKDOWN = [
  "---",
  "id: decision-ratification-inbox",
  "type: decision",
  "status: active-truth",
  "owners: [john]",
  "---",
  "",
  "# Ratification Inbox",
  "",
  "Humans triage staged Context Diff proposals.",
  "The Inbox is the calm curation surface.",
  "",
].join("\n");

export const PATCHED_MARKDOWN = [
  "---",
  "id: decision-ratification-inbox",
  "type: decision",
  "status: active-truth",
  "owners: [john, agent]",
  "governance-zone: human-ratified",
  "---",
  "",
  "# Ratification Inbox",
  "",
  "Humans triage staged Context Diff proposals.",
  "The Inbox is the calm curation surface.",
  "Rejections feed the Weekly Gardener loop.",
  "",
].join("\n");

export function createStagedProposal(
  overrides: Partial<StagedProposalRecord> = {},
): StagedProposalRecord {
  return {
    proposalId: "prop-101",
    fingerprintSha256: "1".repeat(64),
    status: "pending",
    operation: "patch-node",
    targetNodeId: "decision-ratification-inbox",
    supersedesNodeId: null,
    candidateNodeType: "decision",
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: "wiki/decisions/decision-ratification-inbox.md",
    baseContentSha256: "2".repeat(64),
    proposedMarkdown: PATCHED_MARKDOWN,
    structuredPatch: null,
    rationale: "Daily harvester consolidated the WOS-4 ratification receipts into one Context Diff.",
    producerId: "daily-harvester",
    modelTier: "economy",
    confidence: 0.82,
    scopes: ["domain:governance"],
    provenanceRefs: [
      { uri: "linear://WOS-4", kind: "work-ref", excerpt: "WOS-4 landing receipt" },
      { uri: "git://commit/a748d71", kind: "git-commit" },
      { uri: "dsh://session/abc123", kind: "dsh-session" },
    ],
    createdAt: "2026-11-27T05:00:00.000Z",
    updatedAt: "2026-11-27T05:00:00.000Z",
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null,
    appliedCommitSha: null,
    ...overrides,
  };
}

export function createInboxItem(overrides: Partial<StagedProposalRecord> = {}): InboxProposalItem {
  const proposal = createStagedProposal(overrides);
  const isCreate = proposal.operation === "create-node";
  return {
    proposal,
    currentTargetNode: isCreate
      ? null
      : {
          id: proposal.targetNodeId,
          title: "Ratification inbox",
          type: proposal.candidateNodeType,
          status: "active-truth",
          owners: ["john"],
          scopes: ["domain:governance"],
          invariants: {},
          relativePath: proposal.targetRelativePath,
          contentSha256: proposal.baseContentSha256 ?? "2".repeat(64),
          rawMarkdown: PENDING_MARKDOWN,
        },
  };
}

/** Fixed review telemetry receipt (`proposal_review_events` shape) for offline assertions. */
export function createReviewTelemetryEvent(
  review: ProposalReviewParams["review"],
  producer: Pick<StagedProposalRecord, "producerId" | "modelTier" | "operation" | "candidateNodeType" | "targetNodeId">,
  editDistanceChars = 0,
): ProposalReviewTelemetryEvent {
  return {
    reviewId: `review-${review.proposalId}`,
    proposalId: review.proposalId,
    producerId: producer.producerId,
    producerModelTier: producer.modelTier,
    operation: producer.operation,
    candidateNodeType: producer.candidateNodeType,
    targetNodeId: producer.targetNodeId,
    decision: review.decision,
    reason: review.reason ?? null,
    editDistanceChars,
    reviewer: review.reviewer,
    createdAt: "2026-11-27T06:00:00.000Z",
  };
}

export interface MockInboxRpc {
  readonly client: WikiWizRpcClient;
  readonly listCalls: ProposalsListParams[];
  readonly reviewCalls: ProposalReviewParams[];
  /** Captured `atlas.saveNode` calls backing the in-place `Undo ⌘Z` path (`WOS-28`). */
  readonly saveAtlasCalls: AtlasSaveNodeParams[];
  /** Live proposal store (mutated by `reviewProposal` so refreshes reflect new status). */
  getItems(): readonly InboxProposalItem[];
  setItems(items: readonly InboxProposalItem[]): void;
}

export interface CreateMockInboxRpcOptions {
  readonly items?: readonly InboxProposalItem[];
  /** When set, `reviewProposal` rejects with this error instead of mutating the store. */
  readonly reviewError?: unknown;
  /** When set, `listProposals` rejects with this error instead of returning items. */
  readonly listError?: unknown;
  /** When set, `atlas.saveNode` rejects with this error instead of staging an undo. */
  readonly saveAtlasError?: unknown;
}

const REVIEW_STATUS: Readonly<Record<ProposalReviewParams["review"]["decision"], ProposalStatus>> = {
  accept: "accepted",
  "edit-and-ratify": "edited-and-accepted",
  reject: "rejected",
};

function countStatuses(
  items: readonly InboxProposalItem[],
): Readonly<Record<ProposalStatus, number>> {
  const counts: Record<ProposalStatus, number> = {
    pending: 0,
    accepted: 0,
    "edited-and-accepted": 0,
    rejected: 0,
    superseded: 0,
  };
  for (const item of items) {
    counts[item.proposal.status] += 1;
  }
  return counts;
}

function matchesListFilters(item: InboxProposalItem, params: ProposalsListParams): boolean {
  const { proposal } = item;
  if (params.statuses !== undefined && !params.statuses.includes(proposal.status)) {
    return false;
  }
  if (params.producerId !== undefined && proposal.producerId !== params.producerId) {
    return false;
  }
  if (params.modelTier !== undefined && proposal.modelTier !== params.modelTier) {
    return false;
  }
  if (params.candidateNodeType !== undefined && proposal.candidateNodeType !== params.candidateNodeType) {
    return false;
  }
  if (
    params.candidateEpistemicStatus !== undefined &&
    proposal.candidateEpistemicStatus !== params.candidateEpistemicStatus
  ) {
    return false;
  }
  if (params.targetNodeId !== undefined && proposal.targetNodeId !== params.targetNodeId) {
    return false;
  }
  return true;
}

function unexpected(method: string): never {
  throw new Error(`mock inbox rpc: unexpected ${method} call`);
}

export function createMockInboxRpc(options: CreateMockInboxRpcOptions = {}): MockInboxRpc {
  let items: readonly InboxProposalItem[] = options.items ?? [];
  const listCalls: ProposalsListParams[] = [];
  const reviewCalls: ProposalReviewParams[] = [];
  const saveAtlasCalls: AtlasSaveNodeParams[] = [];

  const client: WikiWizRpcClient = {
    async call() {
      unexpected("call");
    },
    async workspaceStatus() {
      unexpected("workspace.status");
    },
    async listNodes() {
      unexpected("nodes.list");
    },
    async getNode() {
      unexpected("nodes.get");
    },
    async saveAtlasNode(params: AtlasSaveNodeParams): Promise<AtlasSaveNodeResult> {
      saveAtlasCalls.push(params);
      if (options.saveAtlasError !== undefined) {
        throw options.saveAtlasError;
      }
      return {
        outcome: "staged-proposal",
        governanceZone: "human-ratified",
        proposal: createStagedProposal({
          proposalId: `undo-${saveAtlasCalls.length}`,
          status: "pending",
          operation: "patch-node",
          targetNodeId: params.nodeId,
          proposedMarkdown: params.rawMarkdown,
          rationale: params.rationale ?? "",
          producerId: params.author ?? "wikiweb-inline-undo",
          targetRelativePath: params.targetRelativePath,
        }),
      };
    },
    async listProposals(params = {}): Promise<ProposalsListResult> {
      listCalls.push(params);
      if (options.listError !== undefined) {
        throw options.listError;
      }
      return {
        workspaceId: "wikiwiz",
        countsByStatus: countStatuses(items),
        items: items.filter((item) => matchesListFilters(item, params)),
      };
    },
    async submitProposal() {
      unexpected("proposals.submit");
    },
    async reviewProposal(params: ProposalReviewParams): Promise<ProposalReviewResult> {
      reviewCalls.push(params);
      if (options.reviewError !== undefined) {
        throw options.reviewError;
      }
      const { review } = params;
      const target = items.find((item) => item.proposal.proposalId === review.proposalId);
      if (!target) {
        throw new Error(`mock inbox rpc: unknown proposal ${review.proposalId}`);
      }
      const refiningRejectedNote =
        target.proposal.status === "rejected" && review.decision === "reject";
      if (target.proposal.status !== "pending" && !refiningRejectedNote) {
        throw new Error(`mock inbox rpc: proposal ${review.proposalId} is not pending`);
      }
      const nextStatus = REVIEW_STATUS[review.decision];
      const editedMarkdown = review.editedMarkdown ?? target.proposal.proposedMarkdown;
      const updated: StagedProposalRecord = {
        ...target.proposal,
        status: nextStatus,
        proposedMarkdown: editedMarkdown,
        reviewedAt: "2026-11-27T06:00:00.000Z",
        reviewedBy: review.reviewer,
        reviewNote: review.reason ?? null,
      };
      items = items.map((item) =>
        item.proposal.proposalId === review.proposalId ? { ...item, proposal: updated } : item,
      );
      return {
        proposal: updated,
        telemetryEvent: createReviewTelemetryEvent(
          review,
          target.proposal,
          Math.abs(editedMarkdown.length - target.proposal.proposedMarkdown.length),
        ),
        appliedRelativePath: target.proposal.targetRelativePath,
      };
    },
    async getGraphImpact() {
      unexpected("graph.impact");
    },
    async compileContext() {
      unexpected("context.compile");
    },
  };

  return {
    client,
    listCalls,
    reviewCalls,
    saveAtlasCalls,
    getItems: () => items,
    setItems(next) {
      items = next;
    },
  };
}

export interface NavigationSpies {
  readonly navigation: WikiWebNavigationActions;
  readonly openedAtlas: Array<string | null | undefined>;
  readonly openedInbox: Array<string | null | undefined>;
  readonly refreshCount: () => number;
}

export function createNavigationSpies(refreshError?: unknown): NavigationSpies {
  const openedAtlas: Array<string | null | undefined> = [];
  const openedInbox: Array<string | null | undefined> = [];
  let refreshCount = 0;
  return {
    navigation: {
      openAtlas(nodeId) {
        openedAtlas.push(nodeId);
      },
      openInbox(proposalId) {
        openedInbox.push(proposalId);
      },
      openLineage() {},
      openLens() {},
      async refreshWorkspaceStatus() {
        refreshCount += 1;
        if (refreshError !== undefined) {
          throw refreshError;
        }
      },
    },
    openedAtlas,
    openedInbox,
    refreshCount: () => refreshCount,
  };
}

/** Builds a deterministic multi-status queue (pending, accepted, rejected, frontier, human). */
export function createMixedQueue(): readonly InboxProposalItem[] {
  return [
    createInboxItem({ proposalId: "prop-pending", status: "pending", producerId: "daily-harvester", modelTier: "economy" }),
    createInboxItem({
      proposalId: "prop-frontier",
      status: "pending",
      producerId: "weekly-gardener",
      modelTier: "frontier",
      candidateNodeType: "landmine" as NodeType,
      candidateEpistemicStatus: "active-truth",
    }),
    createInboxItem({ proposalId: "prop-accepted", status: "accepted", producerId: "cli", modelTier: "human" }),
    createInboxItem({ proposalId: "prop-rejected", status: "rejected", producerId: "daily-harvester", modelTier: "economy" }),
  ];
}

/** Narrow helper for asserting `reviewProposal` decision payloads in tests. */
export function reviewDecisionsOf(calls: readonly ProposalReviewParams[]): string[] {
  return calls.map((call) => call.review.decision);
}

/** Narrow helper for asserting `listProposals` filter payloads in tests. */
export function listStatusesOf(calls: readonly ProposalsListParams[]): Array<readonly string[] | undefined> {
  return calls.map((call) => call.statuses);
}

export type { ProposalOperation, ProposalProducerTier, NodeType, ProposalStatus };
