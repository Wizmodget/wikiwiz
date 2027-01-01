/**
 * WOS-140: Readable Inbox, Same-Doc Grouping, Open-Canvas Inline Drafts, `d` Dismiss &
 * Unified `Recent changes` Undo (`D018`, `D019`, `D020`, `D024`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import type {
  ApprovalCategory,
  ChangesAskNextTimeParams,
  ChangesAskNextTimeResult,
  ChangesListRecentParams,
  ChangesListRecentResult,
  ChangesUndoParams,
  ChangesUndoResult,
  InboxProposalItem,
  ProposalReviewParams,
  ProposalReviewResult,
  ProposalsListParams,
  ProposalsListResult,
  RecentChangeReceipt,
  StagedProposalRecord,
  WikiWebNavigationActions,
  WikiWizRpcClient,
  WikiWizRpcMethod,
  WikiWizRpcMethodMap,
  WikiWizRpcRequest,
} from "../src/contracts.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import {
  InboxView,
  InlineDocumentProposals,
  RecentChangesView,
} from "../src/views/inbox/index.js";
import { inboxEnMessages, inboxZhMessages } from "../src/views/inbox/messages.js";
import { INBOX_VIEW_CSS } from "../src/views/inbox/styles.js";
import { asDocument, asNode, FakeElement, FakeEvent, installFakeGlobals } from "./helpers/fake-dom.js";

const SCOPE = {
  mode: "workspace" as const,
  workspacePath: "/Users/test/WizOS/WikiWiz",
  workspaceSummary: {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace" as const,
    workspacePath: "/Users/test/WizOS/WikiWiz",
    canonicalRef: "refs/heads/main",
    commitSha: "a".repeat(40),
    inheritedCommitSha: null,
    nodeCount: 12,
    inheritedNodeCount: 0,
    pendingProposalCount: 2,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
  },
};

const CANONICAL_DOC = [
  "---",
  "id: spec-readable-inbox",
  "type: spec",
  "status: active-truth",
  "delivery: in-progress",
  "owners: [john]",
  "---",
  "",
  "# Spec: Readable Inbox",
  "",
  "First paragraph keeps the reading flow calm and predictable across devices.",
  "",
  "Second paragraph describes the inline header and property pill layout.",
  "",
  "Third paragraph explains the quiet recent changes link at the bottom of the queue.",
  "",
  "Fourth paragraph ensures multi-paragraph deletion checks stay grounded.",
  "",
].join("\n");

function makeProposal(overrides: Partial<StagedProposalRecord> = {}): StagedProposalRecord {
  return {
    proposalId: "prop-1",
    fingerprintSha256: "f".repeat(64),
    status: "pending",
    operation: "patch-node",
    targetNodeId: "spec-readable-inbox",
    supersedesNodeId: null,
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: "wiki/specs/spec-readable-inbox.md",
    baseContentSha256: "b".repeat(64),
    proposedMarkdown: CANONICAL_DOC.replace(
      "quiet recent changes link",
      "subtle recent changes link",
    ),
    structuredPatch: null,
    rationale: "Tightens the Inbox footer wording for consistency with D019.",
    producerId: "sweeper",
    modelTier: "economy",
    confidence: 0.9,
    scopes: ["domain:design"],
    provenanceRefs: [],
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null,
    appliedCommitSha: null,
    ...overrides,
  };
}

function makeItem(
  proposalOverrides: Partial<StagedProposalRecord> = {},
  itemOverrides: Partial<InboxProposalItem> = {},
): InboxProposalItem {
  const proposal = makeProposal(proposalOverrides);
  const isCreate = proposal.operation === "create-node";
  return {
    proposal,
    currentTargetNode: isCreate
      ? null
      : {
          id: proposal.targetNodeId,
          title: "Spec: Readable Inbox",
          type: proposal.candidateNodeType,
          status: "active-truth",
          owners: ["john"],
          scopes: ["domain:design"],
          invariants: {},
          relativePath: proposal.targetRelativePath,
          contentSha256: "b".repeat(64),
          rawMarkdown: CANONICAL_DOC,
        },
    ...itemOverrides,
  };
}

function makeReceipt(overrides: Partial<RecentChangeReceipt> = {}): RecentChangeReceipt {
  return {
    changeId: "chg-1",
    tier: "auto-saved",
    origin: "auto-saved",
    category: "factual-operational",
    nodeId: "spec-readable-inbox",
    nodeTitle: "Spec: Readable Inbox",
    relativePath: "wiki/specs/spec-readable-inbox.md",
    summary: "Updated default link wording in the quiet footer.",
    beforeMarkdown: CANONICAL_DOC,
    afterMarkdown: CANONICAL_DOC.replace("quiet recent changes link", "subtle recent changes link"),
    gitCommitSha: "abc1234567890",
    userDirectedQuote: null,
    transcriptVerified: null,
    undoneAt: null,
    createdAt: "2026-12-16T11:00:00.000Z",
    ...overrides,
  };
}

interface MockInboxHarness {
  readonly rpc: WikiWizRpcClient;
  readonly navigation: WikiWebNavigationActions;
  readonly reviewCalls: ProposalReviewParams[];
  readonly undoCalls: ChangesUndoParams[];
  readonly askCalls: ChangesAskNextTimeParams[];
  readonly inlineReviews: Array<{ nodeId: string; proposalId: string | null | undefined }>;
}

function createHarness(options: {
  readonly items?: readonly InboxProposalItem[];
  readonly autoSavedTodayCount?: number;
  readonly recentChanges?: readonly RecentChangeReceipt[];
}): MockInboxHarness {
  let items = [...(options.items ?? [])];
  const recentChanges = [...(options.recentChanges ?? [])];
  const reviewCalls: ProposalReviewParams[] = [];
  const undoCalls: ChangesUndoParams[] = [];
  const askCalls: ChangesAskNextTimeParams[] = [];
  const inlineReviews: Array<{ nodeId: string; proposalId: string | null | undefined }> = [];

  const rpc: WikiWizRpcClient = {
    async call<M extends WikiWizRpcMethod>(
      method: M,
      params: WikiWizRpcRequest<M>["params"],
    ): Promise<WikiWizRpcMethodMap[M]["result"]> {
      throw new Error(`unexpected rpc.call ${method} (${JSON.stringify(params)})`);
    },
    async workspaceStatus() {
      throw new Error("unexpected workspaceStatus");
    },
    async listNodes() {
      throw new Error("unexpected listNodes");
    },
    async getNode() {
      throw new Error("unexpected getNode");
    },
    async saveAtlasNode() {
      throw new Error("unexpected saveAtlasNode");
    },
    async submitProposal() {
      throw new Error("unexpected submitProposal");
    },
    async getGraphImpact() {
      throw new Error("unexpected getGraphImpact");
    },
    async compileContext() {
      throw new Error("unexpected compileContext");
    },
    async listProposals(_params?: ProposalsListParams): Promise<ProposalsListResult> {
      return {
        workspaceId: "wikiwiz",
        countsByStatus: {
          pending: items.filter((item) => item.proposal.status === "pending").length,
          accepted: items.filter((item) => item.proposal.status === "accepted").length,
          "edited-and-accepted": 0,
          rejected: items.filter((item) => item.proposal.status === "rejected").length,
          superseded: 0,
        },
        items,
        ...(options.autoSavedTodayCount !== undefined
          ? { autoSavedTodayCount: options.autoSavedTodayCount }
          : {}),
      };
    },
    async reviewProposal(params: ProposalReviewParams): Promise<ProposalReviewResult> {
      reviewCalls.push(params);
      const target = items.find((i) => i.proposal.proposalId === params.review.proposalId)!;
      const updated: StagedProposalRecord = {
        ...target.proposal,
        status: params.review.decision === "reject" ? "rejected" : "accepted",
      };
      items = items.map((item) =>
        item.proposal.proposalId === params.review.proposalId
          ? { ...item, proposal: updated }
          : item,
      );
      return {
        proposal: updated,
        telemetryEvent: {
          reviewId: `rev-${params.review.proposalId}`,
          proposalId: updated.proposalId,
          producerId: updated.producerId,
          producerModelTier: updated.modelTier,
          operation: updated.operation,
          candidateNodeType: updated.candidateNodeType,
          targetNodeId: updated.targetNodeId,
          decision: params.review.decision,
          reason: params.review.reason ?? null,
          editDistanceChars: 0,
          reviewer: params.review.reviewer,
          createdAt: "2026-12-16T12:00:00.000Z",
        },
        ...(params.review.decision !== "reject" ? { changeId: `chg-for-${updated.proposalId}` } : {}),
      };
    },
    async listRecentChanges(_params?: ChangesListRecentParams): Promise<ChangesListRecentResult> {
      return {
        workspaceId: "wikiwiz",
        items: recentChanges,
        totalCount: recentChanges.length,
      };
    },
    async undoChange(params: ChangesUndoParams): Promise<ChangesUndoResult> {
      undoCalls.push(params);
      const found = recentChanges.find((r) => r.changeId === params.changeId) ?? makeReceipt();
      const undoneReceipt: RecentChangeReceipt = {
        ...found,
        undoneAt: "2026-12-16T12:05:00.000Z",
      };
      return {
        undone: true,
        receipt: {
          changeId: undoneReceipt.changeId,
          proposalId: null,
          targetNodeId: undoneReceipt.nodeId,
          targetRelativePath: undoneReceipt.relativePath,
          mode: "instant",
          restoredPriorContent: true,
          restoreCommitSha: null,
          undoneAt: "2026-12-16T12:05:00.000Z",
        },
        change: undoneReceipt,
      };
    },
    async askNextTime(params: ChangesAskNextTimeParams): Promise<ChangesAskNextTimeResult> {
      askCalls.push(params);
      return {
        updated: true,
        category: params.category as ApprovalCategory,
        action: params.action ?? "inbox",
        settings: {
          preset: "balanced",
          categoryOverrides: {
            [params.category]: params.action ?? "inbox",
          },
        },
      };
    },
  };

  const navigation: WikiWebNavigationActions = {
    openAtlas() {},
    openInbox() {},
    openInlineReview(nodeId, proposalId) {
      inlineReviews.push({ nodeId, proposalId });
    },
    openLineage() {},
    openLens() {},
    async refreshWorkspaceStatus() {},
  };

  return { rpc, navigation, reviewCalls, undoCalls, askCalls, inlineReviews };
}

async function flush(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

function collectText(node: FakeElement | null | undefined): string {
  return node?.textContent ?? "";
}

function findOne(
  root: FakeElement,
  predicate: (el: FakeElement) => boolean,
): FakeElement | null {
  if (predicate(root)) return root;
  for (const child of root.childNodes) {
    if (child instanceof FakeElement) {
      const hit = findOne(child, predicate);
      if (hit) return hit;
    }
  }
  return null;
}

function findAll(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const results: FakeElement[] = [];
  if (predicate(root)) results.push(root);
  for (const child of root.childNodes) {
    if (child instanceof FakeElement) {
      results.push(...findAll(child, predicate));
    }
  }
  return results;
}

test("InboxView renders compact 1-pill + 2-part cards, groups same-doc drafts, supports direct Approve + Undo + Preview diff, and links Recent changes", async () => {
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    const itemA = makeItem(
      {
        proposalId: "prop-group-1",
        targetNodeId: "spec-readable-inbox",
        producerId: "sweeper",
      },
      {
        briefV2: {
          reasonPill: "needs-quick-ok",
          originLabel: "From chat · 8m ago",
          summary: "Updates footer copy to link directly to Recent changes.",
          userDirectedQuote: "Link straight to Recent changes without a sidebar badge",
          impactLines: [],
          defaultComparisonMode: "proposed",
          groupKey: "spec-readable-inbox",
        },
      },
    );
    const itemB = makeItem(
      {
        proposalId: "prop-group-2",
        targetNodeId: "spec-readable-inbox",
        producerId: "dsh-session:xyz",
      },
      {
        briefV2: {
          reasonPill: "spec-update",
          originLabel: "From chat · 2m ago",
          summary: "Refines inline draft single-line header breakpoints.",
          impactLines: ["Affects 1 linked doc: Atlas Reader"],
          defaultComparisonMode: "proposed",
          groupKey: "spec-readable-inbox",
        },
      },
    );

    let openedRecentChanges = 0;
    const harness = createHarness({
      items: [itemA, itemB],
      autoSavedTodayCount: 3,
    });

    root.render(
      <InboxView
        rpc={harness.rpc}
        scope={SCOPE}
        locale="en"
        t={(key) => key}
        navigation={harness.navigation}
        selectedProposalId="prop-group-1"
        onSelectProposal={() => {}}
        onOpenRecentChanges={() => {
          openedRecentChanges += 1;
        }}
      />,
    );
    await flush();

    const fullText = collectText(container);
    // Zero retired 4-part boilerplate or jargon
    for (const retired of ["Context", "Why it matters", "Why this needs your call", "Certify", "Ratify"]) {
      assert.equal(fullText.includes(retired), false, `must not contain retired label "${retired}"`);
    }

    // Same-doc grouping
    const groupEl = findOne(container, (el) => el.getAttribute("data-inbox-group") === "spec-readable-inbox");
    assert.ok(groupEl, "same-doc drafts are grouped");
    assert.match(collectText(groupEl), /2 drafts on this doc/);
    const openBothBtn = findOne(groupEl, (el) => el.getAttribute("data-action") === "open-group-in-doc");
    assert.ok(openBothBtn);
    assert.equal(collectText(openBothBtn), "Open both in doc");
    openBothBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(harness.inlineReviews.length, 1);

    // Part 2 omitted on itemA (empty impactLines), present on itemB
    const briefCards = findAll(container, (el) => el.getAttribute("data-inbox-brief-v2") === "true");
    assert.ok(briefCards.length >= 2);
    assert.equal(
      findOne(briefCards[0]!, (el) => el.getAttribute("data-brief-part") === "impact"),
      null,
      "empty impactLines must omit Part 2 entirely",
    );
    assert.match(fullText, /You said:/);
    assert.match(fullText, /Link straight to Recent changes/);

    // Inline Preview diff toggle directly from Inbox card
    const previewToggle = findOne(
      container,
      (el) =>
        el.getAttribute("data-action") === "toggle-preview-diff" &&
        el.getAttribute("data-proposal-id") === "prop-group-1",
    );
    assert.ok(previewToggle);
    previewToggle.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();
    assert.ok(
      findOne(container, (el) => el.getAttribute("data-inbox-card-diff-preview") === "prop-group-1"),
    );

    // Direct Approve -> sends approveDirectly: true and shows Undo toast
    const directApprove = findOne(
      container,
      (el) =>
        el.getAttribute("data-action") === "direct-approve-proposal" &&
        el.getAttribute("data-proposal-id") === "prop-group-1",
    );
    assert.ok(directApprove);
    assert.equal(collectText(directApprove), "Approve");
    directApprove.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();
    assert.equal(harness.reviewCalls.length, 1);
    assert.equal(harness.reviewCalls[0]?.review.approveDirectly, true);

    const undoToastBtn = findOne(container, (el) => el.getAttribute("data-action") === "undo-direct-approve");
    assert.ok(undoToastBtn, "direct approve exposes Undo toast button");
    undoToastBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();
    assert.deepEqual(harness.undoCalls, [
      { workspacePath: "/Users/test/WizOS/WikiWiz", changeId: "chg-for-prop-group-1" },
    ]);

    // Quiet Recent changes footer link
    const footerLink = findOne(container, (el) => el.getAttribute("data-action") === "open-recent-changes");
    assert.ok(footerLink);
    assert.match(collectText(footerLink), /3 routine updates auto-saved today/);
    footerLink.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(openedRecentChanges, 1);
  } finally {
    root.unmount();
    env.restore();
  }
});

test("InboxView binds `d` to Dismiss while preserving `r` as a quiet alias", async () => {
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    const item = makeItem({ proposalId: "prop-kbd" });
    const harness = createHarness({ items: [item] });

    root.render(
      <InboxView
        rpc={harness.rpc}
        scope={SCOPE}
        locale="en"
        t={(key) => key}
        navigation={harness.navigation}
        selectedProposalId="prop-kbd"
        onSelectProposal={() => {}}
      />,
    );
    await flush();

    const section = findOne(container, (el) => el.getAttribute("data-wikiweb-view") === "inbox");
    assert.ok(section);

    // `d` opens dismiss form
    section.dispatchEvent(new FakeEvent("keydown", { key: "d", bubbles: true }));
    await flush();
    assert.ok(findOne(container, (el) => el.getAttribute("data-inbox-form") === "reject"));

    // Escape closes it
    section.dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    assert.equal(findOne(container, (el) => el.getAttribute("data-inbox-form") === "reject"), null);

    // `r` alias still opens it
    section.dispatchEvent(new FakeEvent("keydown", { key: "r", bubbles: true }));
    await flush();
    assert.ok(findOne(container, (el) => el.getAttribute("data-inbox-form") === "reject"));
  } finally {
    root.unmount();
    env.restore();
  }
});

test("InlineDocumentProposals renders open-canvas net-new docs, surfaces pure paragraph deletions in Proposed, and defaults >30% rewrites to Before & after", async () => {
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    // 1. Open-canvas net-new create-node doc
    const newDocItem = makeItem({
      proposalId: "prop-new-open",
      operation: "create-node",
      targetNodeId: "decision-open-canvas",
      candidateNodeType: "decision",
      proposedMarkdown: [
        "---",
        "id: decision-open-canvas",
        "type: decision",
        "status: ratified-decision",
        "---",
        "",
        "# Decision: Open Canvas Net-New Docs",
        "",
        "Net-new drafts render directly on the 68ch reading canvas.",
      ].join("\n"),
    });
    const harness = createHarness({ items: [newDocItem] });

    root.render(
      <InlineDocumentProposals
        rpc={harness.rpc}
        scope={SCOPE}
        targetNodeId="decision-open-canvas"
        initialProposals={[newDocItem]}
        locale="en"
        navigation={harness.navigation}
      />,
    );
    await flush();

    const openCanvasHunk = findOne(
      container,
      (el) => el.getAttribute("data-inline-open-canvas") === "true",
    );
    assert.ok(openCanvasHunk, "net-new draft renders open canvas");
    assert.ok(findOne(container, (el) => el.getAttribute("data-inline-open-canvas-bar") === "true"));
    assert.match(INBOX_VIEW_CSS, /\.ww-inline-hunk-head\s*\{[\s\S]*?flex-wrap:\s*nowrap/);
    assert.match(INBOX_VIEW_CSS, /\.ww-inline-hunk-open-canvas\s*\{[\s\S]*?max-width:\s*68ch/);

    // 2. Pure paragraph deletion surfaced in Proposed mode
    const beforeFour = [
      "---",
      "id: spec-readable-inbox",
      "type: spec",
      "status: active-truth",
      "---",
      "",
      "# Spec: Readable Inbox",
      "",
      "Alpha paragraph remains untouched.",
      "",
      "Beta paragraph should be removed cleanly.",
      "",
      "Gamma paragraph remains untouched.",
      "",
      "Delta paragraph remains untouched.",
    ].join("\n");
    const afterThree = beforeFour.replace("\nBeta paragraph should be removed cleanly.\n", "\n");
    const pureDeletionItem = makeItem(
      {
        proposalId: "prop-del-para",
        proposedMarkdown: afterThree,
      },
      {
        currentTargetNode: {
          id: "spec-readable-inbox",
          title: "Spec: Readable Inbox",
          type: "spec",
          status: "active-truth",
          owners: ["john"],
          scopes: [],
          invariants: {},
          relativePath: "wiki/specs/spec-readable-inbox.md",
          contentSha256: "b".repeat(64),
          rawMarkdown: beforeFour,
        },
        briefV2: {
          reasonPill: "spec-update",
          originLabel: "Sweeper",
          summary: "Removes redundant Beta paragraph.",
          impactLines: [],
          defaultComparisonMode: "before-after",
          groupKey: "spec-readable-inbox",
        },
      },
    );

    root.render(
      <InlineDocumentProposals
        rpc={harness.rpc}
        scope={SCOPE}
        targetNodeId="spec-readable-inbox"
        initialProposals={[pureDeletionItem]}
        locale="en"
        navigation={harness.navigation}
      />,
    );
    await flush();

    // >30% or pure deletion defaults to Before & after
    const cmp = findOne(container, (el) => el.getAttribute("data-inline-comparison") === "true");
    assert.ok(cmp);
    assert.equal(cmp.getAttribute("data-inline-compare-mode"), "before-after");

    // Switching to Proposed explicitly surfaces the removed paragraph
    const proposedBtn = findOne(
      container,
      (el) => el.getAttribute("data-compare-mode-button") === "rendered",
    );
    assert.ok(proposedBtn);
    proposedBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();

    const removedRow = findOne(
      container,
      (el) => el.getAttribute("data-inline-removed-paragraph") === "true",
    );
    assert.ok(removedRow, "pure paragraph deletion renders in Proposed mode");
    assert.match(collectText(removedRow), /Removed 1 paragraph/);
    assert.ok(findOne(removedRow, (el) => el.getAttribute("data-action") === "inline-view-before-after"));
  } finally {
    root.unmount();
    env.restore();
  }
});

test("RecentChangesView filters by origin, restores via real undoChange, and toggles Ask next time", async () => {
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    const autoSaved = makeReceipt({
      changeId: "chg-auto",
      origin: "auto-saved",
      tier: "auto-saved",
      category: "factual-operational",
      nodeTitle: "Auto Saved Spec",
    });
    const fromChat = makeReceipt({
      changeId: "chg-chat",
      origin: "from-chat",
      tier: "auto-saved",
      category: "user-directed-chat",
      nodeTitle: "Chat Directed Rule",
      userDirectedQuote: "Always verify before deleting",
      transcriptVerified: true,
    });
    const yourEdit = makeReceipt({
      changeId: "chg-human",
      origin: "your-edit",
      tier: "inbox",
      category: null,
      nodeTitle: "Manual Edit Note",
    });

    const harness = createHarness({
      recentChanges: [autoSaved, fromChat, yourEdit],
    });

    root.render(
      <RecentChangesView
        rpc={harness.rpc}
        scope={SCOPE}
        locale="en"
        navigation={harness.navigation}
      />,
    );
    await flush();

    assert.equal(findAll(container, (el) => el.getAttribute("data-recent-change") !== null).length, 3);
    assert.equal(
      findOne(container, (el) => el.getAttribute("data-action") === "ask-next-time"),
      null,
      "Ask next time prompt must stay hidden until Undo is clicked",
    );

    // Filter to From chat
    const chatFilter = findOne(container, (el) => el.getAttribute("data-recent-filter") === "from-chat");
    assert.ok(chatFilter);
    chatFilter.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();

    const chatRows = findAll(container, (el) => el.getAttribute("data-recent-change") !== null);
    assert.equal(chatRows.length, 1);
    assert.equal(chatRows[0]?.getAttribute("data-recent-change"), "chg-chat");
    assert.match(collectText(chatRows[0]!), /Always verify before deleting/);
    assert.match(collectText(chatRows[0]!), /Verified in chat/);

    // Switch back to All, click Restore on chg-auto, then click Ask next time
    findOne(container, (el) => el.getAttribute("data-recent-filter") === "all")!
      .dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();

    const restoreBtn = findOne(
      container,
      (el) =>
        el.getAttribute("data-action") === "undo-recent-change" &&
        el.getAttribute("data-change-id") === "chg-auto",
    );
    assert.ok(restoreBtn);
    restoreBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();
    assert.deepEqual(harness.undoCalls, [
      { workspacePath: "/Users/test/WizOS/WikiWiz", changeId: "chg-auto" },
    ]);
    assert.ok(
      findOne(
        container,
        (el) =>
          el.getAttribute("data-recent-change") === "chg-auto" &&
          el.getAttribute("data-recent-undone") === "true",
      ),
    );

    const askBtn = findOne(
      container,
      (el) =>
        el.getAttribute("data-action") === "ask-next-time" &&
        el.getAttribute("data-change-id") === "chg-auto",
    );
    assert.ok(askBtn);
    askBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();
    assert.deepEqual(harness.askCalls, [
      {
        workspacePath: "/Users/test/WizOS/WikiWiz",
        category: "factual-operational",
        changeId: "chg-auto",
        action: "inbox",
      },
    ]);
    assert.ok(findOne(container, (el) => el.getAttribute("data-ask-next-time-saved") === "true"));
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-151: single-column 660px Inbox feed, zero <select>, zero Refresh, zero diff jargon, stale-base notice, Caught up, and inline Sources disclosure", async () => {
  assert.match(INBOX_VIEW_CSS, /max-width:\s*660px/);
  assert.equal(INBOX_VIEW_CSS.includes("minmax(290px, 360px)"), false);
  assert.equal(INBOX_VIEW_CSS.includes("inset 2px 0 0"), false);
  assert.match(INBOX_VIEW_CSS, /\.ww-inbox-why-callout\s*\{[^}]*border:\s*1px solid/u);
  assert.match(INBOX_VIEW_CSS, /\.ww-read-removed-row\s*\{[^}]*border:\s*1px solid/u);

  for (const [key, value] of Object.entries(inboxEnMessages)) {
    assert.equal(/diff/i.test(value), false, `inboxEnMessages.${key} must not contain "diff": ${value}`);
  }
  for (const [key, value] of Object.entries(inboxZhMessages)) {
    assert.equal(/diff/i.test(value), false, `inboxZhMessages.${key} must not contain "diff": ${value}`);
  }

  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    // 1. Empty pending queue shows Caught up ✓
    const emptyHarness = createHarness({ items: [], autoSavedTodayCount: 2 });
    root.render(
      <InboxView
        rpc={emptyHarness.rpc}
        scope={SCOPE}
        locale="en"
        t={(key) => key}
        navigation={emptyHarness.navigation}
        selectedProposalId={null}
        onSelectProposal={() => {}}
        onOpenRecentChanges={() => {}}
      />,
    );
    await flush();
    assert.ok(findOne(container, (el) => el.getAttribute("data-inbox-caught-up") === "true"));
    assert.equal(findAll(container, (el) => el.tagName === "SELECT").length, 0);
    assert.equal(findOne(container, (el) => el.getAttribute("data-action") === "refresh-inbox"), null);

    // 2. Stale-base draft shows calm neutral overlap notice + Dismiss + Edit & combine, no Caught up
    const staleItem = makeItem(
      {
        proposalId: "prop-stale",
        provenanceRefs: [
          { kind: "work-ref", uri: "linear://WOS-151" },
          { kind: "work-ref", uri: "github://Wizmodget/wikiwiz/issues/42" },
        ],
      },
      { baseFreshness: "stale-base" },
    );
    const staleHarness = createHarness({ items: [staleItem] });
    root.render(
      <InboxView
        rpc={staleHarness.rpc}
        scope={SCOPE}
        locale="en"
        t={(key) => key}
        navigation={staleHarness.navigation}
        selectedProposalId="prop-stale"
        onSelectProposal={() => {}}
      />,
    );
    await flush();
    assert.equal(findOne(container, (el) => el.getAttribute("data-inbox-caught-up") === "true"), null);
    assert.ok(findOne(container, (el) => el.getAttribute("data-inbox-stale-notice") === "true"));
    const dismissBtn = findOne(
      container,
      (el) => el.getAttribute("data-action") === "quick-dismiss-proposal",
    );
    assert.ok(dismissBtn);
    assert.equal(collectText(dismissBtn).trim(), "Dismiss");
    assert.ok(findOne(container, (el) => el.getAttribute("data-action") === "edit-combine-proposal"));

    // 3. InlineDocumentProposals renders collapsed-by-default Sources (2) disclosure
    root.render(
      <InlineDocumentProposals
        rpc={staleHarness.rpc}
        scope={SCOPE}
        targetNodeId="spec-readable-inbox"
        initialProposals={[staleItem]}
        locale="en"
        navigation={staleHarness.navigation}
      />,
    );
    await flush();
    const sourcesToggle = findOne(
      container,
      (el) => el.getAttribute("data-action") === "toggle-inline-sources",
    );
    assert.ok(sourcesToggle, "Sources disclosure toggle rendered");
    assert.equal(sourcesToggle.getAttribute("aria-expanded"), "false");
    assert.match(collectText(sourcesToggle), /Sources \(2\)/);
    assert.equal(findOne(container, (el) => el.getAttribute("data-inbox-provenance") === "true"), null);

    sourcesToggle.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();
    assert.equal(sourcesToggle.getAttribute("aria-expanded"), "true");
    assert.ok(findOne(container, (el) => el.getAttribute("data-inbox-provenance") === "true"));
  } finally {
    root.unmount();
    env.restore();
  }
});

test("Inbox queue cards avoid doubled bottom divider lines while preserving inline hunk dividers", () => {
  // Queue cards strip the flat brief bottom border and omit a redundant action-bar top border.
  assert.match(
    INBOX_VIEW_CSS,
    /\.ww-inbox-card\s+\.ww-read-brief-v2-flat\s*\{[^}]*border-bottom:\s*none/u,
  );
  const actionsRule = /\.ww-inbox-card-actions\s*\{([^}]*)\}/u.exec(INBOX_VIEW_CSS);
  assert.ok(actionsRule, ".ww-inbox-card-actions rule exists");
  assert.doesNotMatch(
    actionsRule[1] ?? "",
    /border-top\s*:/u,
    ".ww-inbox-card-actions must not paint a redundant top border inside Inbox queue cards",
  );

  // Feed item hairlines only separate adjacent ungrouped cards so grouped rounded cards never
  // collide with a flat hairline at their top or bottom edge.
  assert.match(
    INBOX_VIEW_CSS,
    /\.ww-inbox-cards\s*>\s*li:not\(\.ww-inbox-group\)\s*\+\s*li:not\(\.ww-inbox-group\)\s*\{[^}]*border-top:\s*1px solid/u,
  );
  assert.doesNotMatch(
    INBOX_VIEW_CSS,
    /\.ww-inbox-cards\s*>\s*li\s*\+\s*li\s*\{/u,
  );
  const activeGroupRowRule =
    /\.ww-inbox-group-row\[data-inbox-card-active="true"\]\s*\{([^}]*)\}/u.exec(INBOX_VIEW_CSS);
  assert.ok(activeGroupRowRule, "active grouped row rule exists");
  assert.doesNotMatch(
    activeGroupRowRule[1] ?? "",
    /box-shadow\s*:/u,
    "active grouped row must not add an inset 1px box-shadow border inside the group frame",
  );

  // Inline document hunks (outside .ww-inbox-card) keep the flat brief bottom separator.
  assert.match(
    INBOX_VIEW_CSS,
    /(?:^|\n)\.ww-read-brief-v2-flat\s*\{[^}]*border-bottom:\s*1px solid/u,
  );
});
