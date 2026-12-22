/**
 * Sprint 18 `WOS-196` tests:
 * - Cleanly auto-rebased sibling proposals approve silently with zero amber warning or boast copy.
 * - Grouped same-doc drafts render `Approve all (N)` when all are cleanly approvable.
 * - Diverged (`stale-base` / `conflict`) drafts render neutral overlap callout (no thick left
 *   border, no "outdated"), `Keep both` preview + apply (`resolution: "keep-both"`),
 *   `Edit & combine`, `✦ Draft combined`, and neutral `Dismiss`.
 * - Inline drafts put content FIRST, actions at the BOTTOM, and omit duplicate summary text.
 * - Recent Changes shows single quiet `Undone` state and gates `Ask next time` strictly to
 *   auto-saved receipts (never manually approved Inbox receipts).
 * - Compact `380px` shell header stays on one single `44px` row with `flex-wrap: nowrap`.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  InboxProposalItem,
  NodeCatalogItem,
  ProposalReviewParams,
  ProposalsListResult,
  RecentChangeReceipt,
  WikiWebActiveScope,
  WikiWebNavigationActions,
  WikiWizRpcClient,
} from "../src/contracts.js";
import { WIKIWEB_SHELL_CSS } from "../src/shell/styles.js";
import { createStandaloneRoot } from "../src/standalone/runtime.js";
import { CATCHUP_VIEW_CSS } from "../src/views/catchup/styles.js";
import { InboxView, InlineDocumentProposals, RecentChangesView } from "../src/views/inbox/index.js";
import { inboxEnMessages } from "../src/views/inbox/messages.js";
import { INBOX_VIEW_CSS } from "../src/views/inbox/styles.js";
import { WYSIWYG_VIEW_CSS } from "../src/views/wysiwyg/styles.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

function findAll(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const results: FakeElement[] = [];
  const visit = (node: unknown): void => {
    if (node instanceof FakeElement) {
      if (predicate(node)) {
        results.push(node);
      }
      for (const child of node.childNodes) {
        visit(child);
      }
    }
  };
  visit(root);
  return results;
}

function findOne(
  root: FakeElement,
  predicate: (el: FakeElement) => boolean,
): FakeElement | null {
  return findAll(root, predicate)[0] ?? null;
}

function collectText(node: unknown): string {
  if (typeof node === "string") {
    return node;
  }
  if (node instanceof FakeElement) {
    return node.childNodes.map(collectText).join("");
  }
  if (node && typeof node === "object") {
    const rec = node as { readonly nodeValue?: unknown; readonly textContent?: unknown; readonly data?: unknown };
    if (typeof rec.nodeValue === "string") return rec.nodeValue;
    if (typeof rec.textContent === "string") return rec.textContent;
    if (typeof rec.data === "string") return rec.data;
  }
  return "";
}

const SCOPE: WikiWebActiveScope = {
  mode: "workspace",
  workspacePath: "/Users/test/WizOS/WikiWiz",
  workspaceSummary: {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace",
    workspacePath: "/Users/test/WizOS/WikiWiz",
    canonicalRef: "refs/heads/main",
    commitSha: "a".repeat(40),
    inheritedCommitSha: null,
    nodeCount: 1,
    inheritedNodeCount: 0,
    pendingProposalCount: 1,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
  },
};

const CATALOG_ITEM = {
  id: "spec-webhooks",
  title: "Webhook Delivery Spec",
  type: "spec",
  status: "active-truth",
  owners: ["team"],
  scopes: ["domain:webhooks"],
  invariants: {},
  l0Signature: "Webhook signing and retry policy.",
  l1Summary: "Webhook signing and retry policy.",
  hasInboundDeps: false,
  needsReview: false,
  relativePath: "wiki/specs/spec-webhooks.md",
  contentSha256: "b".repeat(64),
  workspaceId: "wikiwiz",
  vaultRole: "product-workspace",
  inherited: false,
} as unknown as NodeCatalogItem;

function makeProposal(overrides: Partial<InboxProposalItem["proposal"]> = {}): InboxProposalItem["proposal"] {
  return {
    proposalId: "prop-1",
    fingerprintSha256: "f".repeat(64),
    operation: "patch-node",
    targetNodeId: "spec-webhooks",
    supersedesNodeId: null,
    targetRelativePath: "wiki/specs/spec-webhooks.md",
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    proposedMarkdown: "---\ntitle: Webhook Delivery Spec\ntype: spec\nstatus: active-truth\n---\n\n# Webhook Delivery Spec\n\nCap exponential webhook retry backoff at 30 minutes to prevent queue starvation.\n",
    structuredPatch: null,
    rationale: "Cap exponential webhook retry backoff at 30 minutes to prevent queue starvation.",
    producerId: "session:chat",
    modelTier: "economy",
    scopes: ["domain:webhooks"],
    provenanceRefs: [{ kind: "work-ref", uri: "linear://WOS-196" }],
    confidence: 0.9,
    status: "pending",
    baseContentSha256: "a".repeat(64),
    createdAt: "2026-12-21T20:00:00.000Z",
    updatedAt: "2026-12-21T20:00:00.000Z",
    reviewedBy: null,
    reviewedAt: null,
    reviewNote: null,
    appliedCommitSha: null,
    ...overrides,
  };
}

function makeItem(
  proposalOverrides: Partial<InboxProposalItem["proposal"]> = {},
  itemOverrides: Partial<InboxProposalItem> = {},
): InboxProposalItem {
  return {
    proposal: makeProposal(proposalOverrides),
    currentTargetNode: {
      id: "spec-webhooks",
      title: "Webhook Delivery Spec",
      type: "spec",
      status: "active-truth",
      owners: ["team"],
      scopes: ["domain:webhooks"],
      invariants: {},
      relativePath: "wiki/specs/spec-webhooks.md",
      contentSha256: "b".repeat(64),
      rawMarkdown: "---\ntitle: Webhook Delivery Spec\ntype: spec\nstatus: active-truth\n---\n\n# Webhook Delivery Spec\n\nRetry failed webhooks with exponential backoff.\n",
    },
    baseFreshness: "fresh",
    currentHeadSha256: "b".repeat(64),
    ...itemOverrides,
  };
}

function makeMockRpc(items: readonly InboxProposalItem[]) {
  const reviewCalls: ProposalReviewParams[] = [];
  const rpc = {
    async listProposals(): Promise<ProposalsListResult> {
      return {
        workspaceId: "wikiwiz",
        items,
        countsByStatus: {
          pending: items.filter((i) => i.proposal.status === "pending").length,
          accepted: 0,
          "edited-and-accepted": 0,
          rejected: 0,
          superseded: 0,
        },
        autoSavedTodayCount: 0,
      };
    },
    async reviewProposal(params: ProposalReviewParams) {
      reviewCalls.push(params);
      const found = items.find((i) => i.proposal.proposalId === params.review.proposalId)!;
      return {
        proposal: {
          ...found.proposal,
          status:
            params.review.decision === "reject"
              ? ("rejected" as const)
              : params.review.decision === "edit-and-ratify"
                ? ("edited-and-accepted" as const)
                : ("accepted" as const),
        },
        changeId: "chg-new",
      };
    },
  } as unknown as WikiWizRpcClient;

  const navigation: WikiWebNavigationActions = {
    openOverview: () => {},
    openAtlas: () => {},
    openInbox: () => {},
    openLineage: () => {},
    openLens: () => {},
    refreshWorkspaceStatus: async () => {},
  };

  return { rpc, navigation, reviewCalls };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

test("WOS-196: auto-rebased proposal approves silently with resolution=rebased and zero boast copy", async () => {
  const rebasedItem = makeItem(
    { proposalId: "prop-rebased" },
    {
      baseFreshness: "rebased",
      currentHeadSha256: "c".repeat(64),
      ...({
        rebaseStatus: "auto-rebased",
        headContentSha256: "c".repeat(64),
      } as Partial<InboxProposalItem>),
    },
  );
  const { rpc, navigation, reviewCalls } = makeMockRpc([rebasedItem]);
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    root.render(
      <InboxView
        rpc={rpc}
        scope={SCOPE}
        locale="en"
        t={(key) => key}
        navigation={navigation}
        catalogIndex={new Map([[CATALOG_ITEM.id, CATALOG_ITEM]])}
        selectedProposalId="prop-rebased"
        onSelectProposal={() => {}}
      />,
    );
    await flush();

    assert.equal(findOne(container, (el) => el.getAttribute("data-inbox-stale-notice") === "true"), null);
    assert.equal(/Updated automatically/i.test(collectText(container)), false);

    const approveBtn = findOne(container, (el) => el.getAttribute("data-action") === "direct-approve-proposal");
    assert.ok(approveBtn);
    approveBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();

    assert.equal(reviewCalls.length, 1);
    assert.equal(reviewCalls[0]!.review.decision, "accept");
    assert.equal(reviewCalls[0]!.review.resolution, "rebased");
    assert.equal(reviewCalls[0]!.review.expectedHeadSha256, "c".repeat(64));
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-196: grouped clean drafts expose Approve all (N) and approve sequentially", async () => {
  const items = [
    makeItem({ proposalId: "prop-g1" }),
    makeItem({ proposalId: "prop-g2", rationale: "Add +/- 15% randomized jitter to retry delays." }),
  ];
  const { rpc, navigation, reviewCalls } = makeMockRpc(items);
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    root.render(
      <InboxView
        rpc={rpc}
        scope={SCOPE}
        locale="en"
        t={(key) => key}
        navigation={navigation}
        catalogIndex={new Map([[CATALOG_ITEM.id, CATALOG_ITEM]])}
        selectedProposalId="prop-g1"
        onSelectProposal={() => {}}
      />,
    );
    await flush();

    const approveAllBtn = findOne(container, (el) => el.getAttribute("data-action") === "approve-group-all");
    assert.ok(approveAllBtn);
    assert.match(collectText(approveAllBtn), /Approve all \(2\)/);
    approveAllBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();

    assert.deepEqual(
      reviewCalls.map((c) => c.review.proposalId),
      ["prop-g1", "prop-g2"],
    );
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-196: diverged overlap card renders calm neutral callout, Keep both preview+apply, Edit & combine, and Draft combined", async () => {
  let draftedId: string | null = null;
  let editedId: string | null = null;
  const overlapItem = makeItem(
    { proposalId: "prop-overlap" },
    {
      baseFreshness: "stale-base",
      currentHeadSha256: "d".repeat(64),
      rebaseStatus: "conflict",
      headContentSha256: "d".repeat(64),
      keepBothMarkdown: "# Webhook Delivery Spec\n\nCurrent line.\n\nAlternative proposed note: Proposed line.\n",
      autoMergedSectionCount: 2,
      conflictSections: [
        {
          key: "retry-policy",
          heading: "Retry policy",
          baseText: "Base line.",
          oursText: "Current line.",
          theirsText: "Proposed line.",
        },
      ],
    },
  );
  const { rpc, navigation, reviewCalls } = makeMockRpc([overlapItem]);
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    root.render(
      <InboxView
        rpc={rpc}
        scope={SCOPE}
        locale="en"
        t={(key) => key}
        navigation={navigation}
        catalogIndex={new Map([[CATALOG_ITEM.id, CATALOG_ITEM]])}
        selectedProposalId="prop-overlap"
        onSelectProposal={() => {}}
        onEditCombine={(item) => {
          editedId = item.proposal.proposalId;
        }}
        onDraftCombined={(item) => {
          draftedId = item.proposal.proposalId;
        }}
      />,
    );
    await flush();

    const text = collectText(container);
    assert.match(text, /This document changed since this draft was created/);
    assert.equal(/outdated/i.test(text), false);
    assert.equal(INBOX_VIEW_CSS.includes("border-left: 3px"), false);
    assert.equal(INBOX_VIEW_CSS.includes("border-left: 4px"), false);

    // Collapsible ready sections
    const readyToggle = findOne(container, (el) => el.getAttribute("data-action") === "toggle-ready-sections");
    assert.ok(readyToggle);
    assert.match(collectText(readyToggle), /Show ready/);
    readyToggle.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();
    assert.ok(findOne(container, (el) => el.getAttribute("data-overlap-ready-sections") === "true"));

    // Edit & combine and Draft combined
    const editBtn = findOne(container, (el) => el.getAttribute("data-action") === "edit-combine-proposal");
    assert.ok(editBtn);
    editBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(editedId, "prop-overlap");

    const draftBtn = findOne(container, (el) => el.getAttribute("data-action") === "draft-combined-conflict");
    assert.ok(draftBtn);
    draftBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(draftedId, "prop-overlap");

    // Keep both preview -> apply
    const keepBothBtn = findOne(container, (el) => el.getAttribute("data-action") === "toggle-keep-both-preview");
    assert.ok(keepBothBtn);
    keepBothBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();
    assert.ok(findOne(container, (el) => el.getAttribute("data-overlap-keepboth-preview") === "prop-overlap"));

    const applyBtn = findOne(container, (el) => el.getAttribute("data-action") === "apply-keep-both");
    assert.ok(applyBtn);
    applyBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flush();

    assert.equal(reviewCalls.length, 1);
    assert.equal(reviewCalls[0]!.review.resolution, "keep-both");
    assert.equal(reviewCalls[0]!.review.expectedHeadSha256, "d".repeat(64));
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-196: inline draft puts content before footer actions and deduplicates identical summary prose", async () => {
  const item = makeItem({
    proposalId: "prop-inline",
    rationale: "Cap exponential webhook retry backoff at 30 minutes to prevent queue starvation.",
    proposedMarkdown:
      "---\ntitle: Webhook Delivery Spec\ntype: spec\nstatus: active-truth\n---\n\nCap exponential webhook retry backoff at 30 minutes to prevent queue starvation.\n",
  });
  const { rpc, navigation } = makeMockRpc([item]);
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    root.render(
      <InlineDocumentProposals
        rpc={rpc}
        scope={SCOPE}
        targetNodeId="spec-webhooks"
        currentNode={null}
        initialProposals={[item]}
        sectionAnchorId={null}
        locale="en"
        navigation={navigation}
      />,
    );
    await flush();

    const article = findOne(container, (el) => el.getAttribute("data-inline-hunk") === "true");
    assert.ok(article);
    const childTags = article.childNodes.map((c) => {
      if (!(c instanceof FakeElement)) return "text";
      if (c.getAttribute("data-inline-hunk-footer") === "true") return "footer";
      if (c.getAttribute("data-inline-comparison") === "true") return "comparison";
      return c.tagName.toLowerCase();
    });
    const comparisonIdx = childTags.indexOf("comparison");
    const footerIdx = childTags.indexOf("footer");
    assert.ok(comparisonIdx !== -1 && footerIdx !== -1 && comparisonIdx < footerIdx);

    const summaryEl = findOne(container, (el) => el.getAttribute("data-inbox-brief-v2") === "true");
    assert.equal(summaryEl, null, "duplicate summary block must be omitted when identical to proposed prose");
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-196: Recent Changes renders single Undone state and gates Ask next time strictly to auto-saved receipts", async () => {
  const changes: readonly RecentChangeReceipt[] = [
    {
      changeId: "chg-approved-undone",
      nodeId: "spec-webhooks",
      nodeTitle: "Webhook Delivery Spec",
      relativePath: "wiki/specs/spec-webhooks.md",
      origin: "inbox-approved",
      tier: "inbox",
      category: "factual-operational",
      summary: "Limit payload bodies to 256 KB.",
      beforeMarkdown: "old",
      afterMarkdown: "new",
      createdAt: "2026-12-21T12:00:00.000Z",
      undoneAt: "2026-12-21T12:05:00.000Z",
      gitCommitSha: null,
      userDirectedQuote: null,
      transcriptVerified: false,
    },
    {
      changeId: "chg-auto-undone",
      nodeId: "landmine-clock-skew",
      nodeTitle: "Clock Skew Guardrail",
      relativePath: "wiki/landmines/landmine-clock-skew.md",
      origin: "auto-saved",
      tier: "auto-saved",
      category: "verified-runtime-traps",
      summary: "Increased timestamp tolerance from 180s to 300s.",
      beforeMarkdown: "180s",
      afterMarkdown: "300s",
      createdAt: "2026-12-21T13:00:00.000Z",
      undoneAt: "2026-12-21T13:05:00.000Z",
      gitCommitSha: null,
      userDirectedQuote: null,
      transcriptVerified: false,
    },
  ];
  const { rpc, navigation } = makeMockRpc([]);
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    root.render(
      <RecentChangesView
        rpc={rpc}
        scope={SCOPE}
        locale="en"
        navigation={navigation}
        initialChanges={changes}
      />,
    );
    await flush();

    const approvedRow = findOne(container, (el) => el.getAttribute("data-recent-change") === "chg-approved-undone");
    assert.ok(approvedRow);
    const undoneBadges = findAll(approvedRow, (el) => el.getAttribute("data-recent-undone-badge") === "true");
    assert.equal(undoneBadges.length, 1);
    assert.equal(collectText(undoneBadges[0]!), "Undone");
    assert.equal(findOne(approvedRow, (el) => el.getAttribute("data-recent-origin-pill") === "true"), null);
    assert.equal(findOne(approvedRow, (el) => el.getAttribute("data-action") === "ask-next-time"), null);

    const autoRow = findOne(container, (el) => el.getAttribute("data-recent-change") === "chg-auto-undone");
    assert.ok(autoRow);
    assert.ok(findOne(autoRow, (el) => el.getAttribute("data-action") === "ask-next-time"));
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-196: compact 380px shell header enforces single-row 44px nowrap layout", () => {
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-shell\[data-ww-compact="true"\]\s+\.ww-header-bar\s*\{[^}]*flex-wrap:\s*nowrap/u);
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-shell\[data-ww-compact="true"\]\s+\.ww-header\s*\{[^}]*min-height:\s*44px/u);
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-shell\[data-ww-compact="true"\]\s+\.ww-breadcrumb\s*\{[^}]*display:\s*none/u);
  assert.match(WIKIWEB_SHELL_CSS, /@media\s*\(max-width:\s*520px\)\s*\{\s*\.ww-breadcrumb\s*\{\s*display:\s*none/u);
});

test("WOS-196 Rev 3 polish: active Recent Changes copy, balanced narrow overlap bar, cohesive Add Project & single-row WYSIWYG toolbar", () => {
  // 1. Active, concise Recent Changes copy (no passive "stays reversible").
  assert.equal(inboxEnMessages.recentSubtitle, "Review and undo recent wiki changes.");
  assert.doesNotMatch(inboxEnMessages.recentSubtitle, /stays reversible/iu);

  // 2. Overlap action row keeps all 3 resolve buttons together on row 1 and right-aligns Dismiss on row 2 at compact widths.
  assert.match(INBOX_VIEW_CSS, /\.ww-overlap-actions-primary,\s*\.ww-overlap-actions-secondary\s*\{\s*display:\s*contents;/u);
  assert.match(INBOX_VIEW_CSS, /\.ww-overlap-dismiss-btn\s*\{\s*margin-inline-start:\s*auto;/u);
  assert.match(INBOX_VIEW_CSS, /\.ww-overlap-actions\[data-overlap-has-ai="true"\]\s+\.ww-overlap-actions-secondary\s*\{[^}]*justify-content:\s*flex-end/u);
  assert.equal(
    (INBOX_VIEW_CSS.match(/\.ww-inbox-stale-notice\s*\{/gu) ?? []).length,
    1,
    "duplicate legacy .ww-inbox-stale-notice override must stay deleted",
  );

  // 3. Add Project rows are hairline-divided without nested card borders, and CatchUp CSS does not clobber them.
  assert.doesNotMatch(CATCHUP_VIEW_CSS, /\.ww-project-switcher-open-folder-row\b/u);
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-project-switcher-open-folder-row\s*\{[^}]*border:\s*0;/u);
  assert.match(
    WIKIWEB_SHELL_CSS,
    /\.ww-boundary-secondary-btn\.ww-project-switcher-choose-btn\s*\{[^}]*border:\s*1px solid var\(--dsw-alias-border-l2\)/u,
  );

  // 4. WYSIWYG formatting toolbar stays on one non-wrapping row at narrow sidebar widths.
  assert.match(WYSIWYG_VIEW_CSS, /\.ww-wy-toolbar\s*\{[^}]*flex-wrap:\s*nowrap/u);
  assert.match(WYSIWYG_VIEW_CSS, /\.ww-wy-toolbar\s*\{[^}]*overflow-x:\s*auto/u);
});
