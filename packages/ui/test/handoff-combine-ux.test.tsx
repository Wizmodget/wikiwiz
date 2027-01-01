/**
 * End-to-end UI tests for human-approved handoff, prompt fallback, mode-aware combine labels
 * (`✦ Combine with AI` vs `✦ Combine in chat`), Territory A inline merge-prompt tray, zero stealth
 * clipboard writes, zero cross-view statusNotice leaks, and `Restore earlier drafts` after dismiss.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { createWikiWizRpcClient } from "../src/index.js";
import type {
  AiGlobalSettings,
  InboxProposalItem,
  NodeCatalogItem,
  ProposalsListResult,
  WikiWebActiveScope,
  WikiWebNavigationActions,
  WikiWizRpcClient,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
} from "../src/contracts.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { InboxView, type InboxCombineOutcome } from "../src/views/inbox/index.js";
import { inboxEnMessages, inboxZhMessages } from "../src/views/inbox/messages.js";
import { cmdkEnMessages, cmdkZhMessages } from "../src/views/cmdk/locales.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

async function flush(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

function collectText(node: unknown): string {
  if (typeof node === "string") {
    return node;
  }
  if (node instanceof FakeElement) {
    return node.childNodes.map(collectText).join("");
  }
  if (node && typeof node === "object") {
    const rec = node as { readonly nodeValue?: unknown; readonly textContent?: unknown };
    if (typeof rec.nodeValue === "string") return rec.nodeValue;
    if (typeof rec.textContent === "string") return rec.textContent;
  }
  return "";
}

function clickEl(el: FakeElement | null): void {
  assert.ok(el, "expected clickable element");
  el.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  flushPendingWork();
}

const SCOPE: WikiWebActiveScope = {
  mode: "workspace",
  workspacePath: "/tmp/wikiwiz-project",
  workspaceSummary: {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    workspacePath: "/tmp/wikiwiz-project",
    initialized: true,
    nodeCount: 1,
    pendingProposalCount: 2,
    siloKind: "local",
    storageMode: "managed-separate",
  } as unknown as WikiWebActiveScope["workspaceSummary"],
};

const CATALOG_ITEM = {
  id: "claude-desktop-local-stdio-blocks-sidebar-pin",
  title: "Claude Desktop Local Stdio MCP Servers Cannot Pin to the Sidebar",
  type: "landmine",
  status: "active-truth",
  owners: ["team"],
  scopes: ["domain:mcp"],
  invariants: {},
  l0Signature: "Claude Desktop local stdio sidebar pin limitation.",
  l1Summary: "Claude Desktop local stdio sidebar pin limitation.",
  hasInboundDeps: false,
  needsReview: false,
  relativePath: "wiki/landmines/claude-desktop-local-stdio-blocks-sidebar-pin.md",
  contentSha256: "b".repeat(64),
  workspaceId: "wikiwiz",
  vaultRole: "product-workspace",
  inherited: false,
} as unknown as NodeCatalogItem;

function makeStaleItem(proposalId: string, summary: string): InboxProposalItem {
  return {
    proposal: {
      proposalId,
      fingerprintSha256: `${proposalId}-fp`.padEnd(64, "0"),
      status: "pending",
      operation: "patch-node",
      targetNodeId: CATALOG_ITEM.id,
      supersedesNodeId: null,
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: CATALOG_ITEM.relativePath,
      baseContentSha256: "a".repeat(64),
      proposedMarkdown: `---\nid: ${CATALOG_ITEM.id}\n---\n\n${summary}\n`,
      structuredPatch: null,
      rationale: summary,
      summary,
      producerId: "session-chat",
      modelTier: "economy",
      confidence: 0.9,
      scopes: ["domain:mcp"],
      provenanceRefs: [{ uri: `dsh-session:${proposalId}`, kind: "dsh-session" }],
      createdAt: "2026-12-28T15:00:00Z",
      updatedAt: "2026-12-28T15:00:00Z",
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: null,
      appliedCommitSha: null,
      groupKey: CATALOG_ITEM.id,
    },
    currentTargetNode: {
      id: CATALOG_ITEM.id,
      title: CATALOG_ITEM.title,
      type: "landmine",
      status: "active-truth",
      relativePath: CATALOG_ITEM.relativePath,
      rawMarkdown: `---\nid: ${CATALOG_ITEM.id}\n---\n\nCurrent canonical text.\n`,
      contentSha256: "b".repeat(64),
    },
    baseFreshness: "stale-base",
    currentHeadSha256: "b".repeat(64),
    headContentSha256: "b".repeat(64),
    rebaseStatus: "conflict",
    conflictSections: [
      {
        key: "trap",
        heading: "The Trap",
        baseText: "Old text",
        oursText: "Current text",
        theirsText: summary,
      },
    ],
    autoMergedSectionCount: 0,
    frontmatterConflict: false,
    plainSummary: summary,
  } as unknown as InboxProposalItem;
}

function makeRpc(items: readonly InboxProposalItem[]): {
  readonly client: WikiWizRpcClient;
  readonly restoredIds: string[];
  readonly navigation: WikiWebNavigationActions;
} {
  const restoredIds: string[] = [];
  const client = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(
        request: WikiWizRpcRequest<M>,
      ): Promise<WikiWizRpcResponse<M>> {
        if (request.method === "proposals.list") {
          const result: ProposalsListResult = {
            workspaceId: "wikiwiz",
            items: [...items],
            countsByStatus: {
              pending: items.length,
              accepted: 0,
              "edited-and-accepted": 0,
              rejected: 0,
              superseded: 0,
            },
            autoSavedTodayCount: 0,
          };
          return { id: request.id, ok: true, result: result as never } as WikiWizRpcResponse<M>;
        }
        if (request.method === "proposals.review") {
          return {
            id: request.id,
            ok: true,
            result: { proposal: items[0]!.proposal } as never,
          } as WikiWizRpcResponse<M>;
        }
        if (request.method === "proposals.restoreSuperseded") {
          restoredIds.push(
            (request.params as { readonly combinedProposalId: string }).combinedProposalId,
          );
          return {
            id: request.id,
            ok: true,
            result: { restoredProposals: [], restoredCount: 2 } as never,
          } as WikiWizRpcResponse<M>;
        }
        return { id: request.id, ok: true, result: {} as never } as WikiWizRpcResponse<M>;
      },
    },
  });
  const navigation: WikiWebNavigationActions = {
    openAtlas: () => {},
    openInbox: () => {},
    openLineage: () => {},
    openLens: () => {},
    refreshWorkspaceStatus: async () => {},
  };
  return { client, restoredIds, navigation };
}

test("Inbox and Cmd+K en/zh locale dictionaries maintain strict key parity", () => {
  assert.deepEqual(Object.keys(inboxZhMessages).sort(), Object.keys(inboxEnMessages).sort());
  assert.deepEqual(Object.keys(cmdkZhMessages).sort(), Object.keys(cmdkEnMessages).sort());
});

test("InboxView manual-prompt fallback renders Territory A inline tray, bundles sibling conflicting drafts, and NEVER writes clipboard until Copy merge prompt is clicked", async () => {
  const item1 = makeStaleItem("prop-stale-1", "Documents Claude Desktop 19.x UI traps.");
  const item2 = makeStaleItem("prop-stale-2", "Records fullscreen gesture gate in Claude Desktop.");
  const { client, navigation } = makeRpc([item1, item2]);

  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  const copiedTexts: string[] = [];
  const receivedSiblingIds: string[][] = [];

  try {
    root.render(
      <InboxView
        rpc={client}
        scope={SCOPE}
        locale="en"
        t={(k) => k}
        navigation={navigation}
        catalogIndex={new Map([[CATALOG_ITEM.id, CATALOG_ITEM]])}
        selectedProposalId={item1.proposal.proposalId}
        onSelectProposal={() => {}}
        combineMode="manual-prompt"
        copyText={async (text) => {
          copiedTexts.push(text);
          return true;
        }}
        onDraftCombined={(_clicked, siblings): InboxCombineOutcome => {
          receivedSiblingIds.push((siblings ?? []).map((s) => s.proposal.proposalId));
          return {
            kind: "manual-prompt",
            copyablePrompt: 'Combine prop-stale-1 and prop-stale-2 with replaces_proposal_ids: ["prop-stale-1","prop-stale-2"]',
            draftCount: (siblings ?? []).length || 1,
            projectName: "WikiWiz",
          };
        }}
      />,
    );
    await flush();

    // Button reads `✦ Combine in chat` (never dangling `✦ Draft combined`).
    const combineBtn = container.querySelector('[data-action="draft-combined-conflict"]');
    assert.ok(combineBtn);
    assert.equal(collectText(combineBtn), "✦ Combine in chat");

    clickEl(combineBtn);
    await flush();

    // Both sibling conflicting drafts in the doc group were bundled.
    assert.deepEqual(receivedSiblingIds, [["prop-stale-1", "prop-stale-2"]]);
    // ZERO stealth clipboard overwrite when clicking Combine in chat!
    assert.deepEqual(copiedTexts, []);

    const tray = container.querySelector('[data-inbox-combine-tray="prop-stale-1"]');
    assert.ok(tray, "Territory A inline merge-prompt tray must appear inside the clicked card");
    const trayText = collectText(tray);
    assert.match(trayText, /Combine 2 drafts in chat/u);
    assert.match(trayText, /Copy this merge prompt into a WikiWiz chat/u);
    assert.equal(/without extra API keys/iu.test(trayText), false);

    // View prompt toggles the <pre> disclosure.
    const viewBtn = tray.querySelector('[data-action="toggle-combine-prompt"]');
    clickEl(viewBtn);
    await flush();
    const pre = tray.querySelector('[data-inbox-combine-prompt="prop-stale-1"]');
    assert.ok(pre);
    assert.match(collectText(pre), /replaces_proposal_ids/u);

    // Explicit Copy merge prompt is the ONLY action that writes to the clipboard.
    const copyBtn = tray.querySelector('[data-action="copy-combine-prompt"]');
    assert.equal(collectText(copyBtn), "Copy merge prompt");
    clickEl(copyBtn);
    await flush();
    assert.equal(copiedTexts.length, 1);
    assert.equal(collectText(copyBtn), "Copied");

    // Dismiss closes the inline tray cleanly.
    clickEl(tray.querySelector('[data-action="dismiss-combine-tray"]'));
    await flush();
    assert.equal(container.querySelector('[data-inbox-combine-tray="prop-stale-1"]'), null);
  } finally {
    root.unmount();
    env.restore();
  }
});

test("InboxView shows ✦ Combine with AI in AI mode, inline chat confirmation in direct-chat mode, and Restore earlier drafts when dismissing a combined card", async () => {
  const stale = makeStaleItem("prop-stale-only", "Stale draft.");
  const combinedCard: InboxProposalItem = {
    ...makeStaleItem("prop-combined-1", "Combined draft replacing 2 earlier drafts."),
    baseFreshness: "fresh",
    rebaseStatus: "up-to-date",
    conflictSections: [],
    proposal: {
      ...makeStaleItem("prop-combined-1", "Combined draft replacing 2 earlier drafts.").proposal,
      baseContentSha256: "b".repeat(64),
      replacesProposalIds: ["prop-old-a", "prop-old-b"],
    },
  } as unknown as InboxProposalItem;

  const { client, restoredIds, navigation } = makeRpc([combinedCard, stale]);
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  try {
    // 1. AI mode label
    root.render(
      <InboxView
        rpc={client}
        scope={SCOPE}
        locale="en"
        t={(k) => k}
        navigation={navigation}
        catalogIndex={new Map([[CATALOG_ITEM.id, CATALOG_ITEM]])}
        selectedProposalId={combinedCard.proposal.proposalId}
        onSelectProposal={() => {}}
        combineMode="ai"
        onDraftCombined={(): InboxCombineOutcome => ({ kind: "ai-combined", supersededCount: 1 })}
      />,
    );
    await flush();

    assert.equal(
      collectText(container.querySelector('[data-inbox-replaces-count="2"]')),
      "Replaces 2 earlier drafts",
    );
    assert.equal(
      collectText(container.querySelector('[data-action="draft-combined-conflict"]')),
      "✦ Combine with AI",
    );

    // 2. Direct-chat mode shows 1-click inline confirmation without clipboard writes.
    root.render(
      <InboxView
        rpc={client}
        scope={SCOPE}
        locale="en"
        t={(k) => k}
        navigation={navigation}
        catalogIndex={new Map([[CATALOG_ITEM.id, CATALOG_ITEM]])}
        selectedProposalId={combinedCard.proposal.proposalId}
        onSelectProposal={() => {}}
        combineMode="direct-chat"
        onDraftCombined={(): InboxCombineOutcome => ({
          kind: "chat-started",
          draftCount: 2,
          projectName: "WikiWiz",
        })}
      />,
    );
    await flush();
    clickEl(container.querySelector('[data-action="draft-combined-conflict"]'));
    await flush();
    const chatStatus = container.querySelector('[data-inbox-combine-status="chat-started"]');
    assert.ok(chatStatus);
    assert.match(collectText(chatStatus), /Started a WikiWiz chat to combine 2 drafts/u);

    // 3. Dismissing the combined draft exposes `Restore 2 earlier drafts` and calls `proposals.restoreSuperseded`.
    const dismissButtons = container.querySelectorAll('[data-action="quick-dismiss-proposal"]');
    const dismissCombinedBtn =
      dismissButtons.find((el) => el.getAttribute("data-proposal-id") === "prop-combined-1") ??
      null;
    clickEl(dismissCombinedBtn);
    await flush();
    const restoreBtn = container.querySelector('[data-action="restore-superseded-proposals"]');
    assert.ok(restoreBtn, "dismissing a combined draft must offer Restore earlier drafts");
    assert.equal(collectText(restoreBtn), "Restore 2 earlier drafts");
    clickEl(restoreBtn);
    await flush();
    assert.deepEqual(restoredIds, ["prop-combined-1"]);
  } finally {
    root.unmount();
    env.restore();
  }
});

// Keep AiGlobalSettings type referenced cleanly for strict build parity.
export type _EnsureAiSettingsImport = AiGlobalSettings;
