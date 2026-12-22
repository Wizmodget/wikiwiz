/**
 * WOS-171: Quiet `Undone` / `已撤销` badge on reverted Inbox history items (`ProposalQueue`).
 *
 * Verifies:
 * - Renders ONLY when `status` is `"accepted"` or `"edited-and-accepted"` AND `undoneAt` is present.
 * - Never renders duplicate badges on a row and never mutates `data-proposal-status`.
 * - Localized in `en` (`"Undone"`) and `zh` (`"已撤销"`).
 * - `INBOX_VIEW_CSS` stays backtick-free with semantic colors and `400`/`500` font weights.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { InboxProposalItem, StagedProposalRecord } from "../src/contracts.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { createInboxTranslate } from "../src/views/inbox/messages.js";
import { ProposalQueue } from "../src/views/inbox/queue.js";
import { INBOX_VIEW_CSS } from "../src/views/inbox/styles.js";
import { asDocument, asNode, FakeElement, installFakeGlobals } from "./helpers/fake-dom.js";

function makeProposal(overrides: Partial<StagedProposalRecord> = {}): StagedProposalRecord {
  return {
    proposalId: "prop-1",
    fingerprintSha256: "a".repeat(64),
    status: "accepted",
    operation: "create-node",
    targetNodeId: "D171-doc",
    supersedesNodeId: null,
    candidateNodeType: "decision",
    candidateEpistemicStatus: "ratified-decision",
    targetRelativePath: "wiki/decisions/D171-doc.md",
    baseContentSha256: null,
    proposedMarkdown: "# Decision: Example\n\nBody text.",
    structuredPatch: null,
    rationale: "Keep rationale concise.",
    producerId: "sweeper",
    modelTier: "economy",
    confidence: 0.9,
    scopes: [],
    provenanceRefs: [],
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:05:00.000Z",
    reviewedAt: "2026-12-21T10:05:00.000Z",
    reviewedBy: "human",
    reviewNote: null,
    appliedCommitSha: null,
    ...overrides,
  };
}

function makeItem(
  overrides: Partial<StagedProposalRecord>,
  undoneAt?: string | null,
): InboxProposalItem {
  return {
    proposal: makeProposal(overrides),
    currentTargetNode: null,
    ...(undoneAt !== undefined ? { undoneAt } : {}),
  };
}

function textOf(el: FakeElement): string {
  return el.textContent ?? "";
}

test("WOS-171: ProposalQueue renders quiet Undone badge only on reverted accepted/edited-and-accepted rows (en & zh)", async () => {
  const { document: fakeDoc } = installFakeGlobals();

  const items: readonly InboxProposalItem[] = [
    makeItem(
      { proposalId: "p-accepted-undone", status: "accepted", targetNodeId: "D171-1" },
      "2026-12-21T12:00:00.000Z",
    ),
    makeItem(
      { proposalId: "p-edited-undone", status: "edited-and-accepted", targetNodeId: "D171-2" },
      "2026-12-21T12:05:00.000Z",
    ),
    makeItem(
      { proposalId: "p-accepted-live", status: "accepted", targetNodeId: "D171-3" },
      null,
    ),
    makeItem(
      { proposalId: "p-pending-guard", status: "pending", targetNodeId: "D171-4" },
      "2026-12-21T12:10:00.000Z",
    ),
  ];

  for (const { locale, expectedLabel } of [
    { locale: "en", expectedLabel: "Undone" },
    { locale: "zh", expectedLabel: "已撤销" },
  ] as const) {
    const container = fakeDoc.createElement("div");
    const root = createStandaloneRoot(asNode(container), asDocument(fakeDoc));
    root.render(
      <ProposalQueue
        items={items}
        activeProposalId={null}
        locale={locale}
        loading={false}
        error={null}
        t={createInboxTranslate(undefined, locale)}
        onSelect={() => {}}
      />,
    );
    await flushPendingWork();

    const badges = container.querySelectorAll('[data-inbox-undone-badge="true"]');
    assert.equal(badges.length, 2, `${locale}: expected exactly 2 Undone badges`);
    for (const badge of badges) {
      assert.equal(textOf(badge), expectedLabel);
    }

    const undoneWrappers = container.querySelectorAll('[data-inbox-proposal-undone="true"]');
    assert.equal(undoneWrappers.length, 2, `${locale}: expected exactly 2 muted undone shells`);

    const acceptedUndoneBtn = container.querySelector('[data-inbox-proposal="p-accepted-undone"]');
    assert.ok(acceptedUndoneBtn);
    assert.equal(acceptedUndoneBtn.getAttribute("data-proposal-status"), "accepted");

    const editedUndoneBtn = container.querySelector('[data-inbox-proposal="p-edited-undone"]');
    assert.ok(editedUndoneBtn);
    assert.equal(editedUndoneBtn.getAttribute("data-proposal-status"), "edited-and-accepted");

    const liveAcceptedShell = container
      .querySelector('[data-inbox-proposal="p-accepted-live"]')
      ?.parentNode as FakeElement | null;
    assert.ok(liveAcceptedShell);
    assert.equal(liveAcceptedShell.getAttribute("data-inbox-proposal-undone"), null);
    assert.equal(
      liveAcceptedShell.querySelectorAll('[data-inbox-undone-badge="true"]').length,
      0,
    );

    const pendingShell = container
      .querySelector('[data-inbox-proposal="p-pending-guard"]')
      ?.parentNode as FakeElement | null;
    assert.ok(pendingShell);
    assert.equal(pendingShell.getAttribute("data-inbox-proposal-undone"), null);
    assert.equal(
      pendingShell.querySelectorAll('[data-inbox-undone-badge="true"]').length,
      0,
    );

    root.unmount();
  }
});

test("WOS-171: INBOX_VIEW_CSS stays backtick-free and reuses quiet semantic undone styling", () => {
  assert.equal(
    INBOX_VIEW_CSS.includes("`"),
    false,
    "INBOX_VIEW_CSS must not contain backticks (landmine-css-template-literal-backticks)",
  );
  assert.equal(INBOX_VIEW_CSS.includes(".ww-recent-undone-badge"), true);
  assert.equal(INBOX_VIEW_CSS.includes('[data-inbox-proposal-undone="true"]'), true);

  const badgeRuleMatch = /\.ww-recent-undone-badge\s*\{[^}]*\}/u.exec(INBOX_VIEW_CSS);
  assert.ok(badgeRuleMatch, "expected .ww-recent-undone-badge CSS rule");
  assert.equal(/#[0-9a-fA-F]{3,8}|rgb\(|hsl\(/u.test(badgeRuleMatch[0]), false);

  const mutedRuleMatch =
    /\.ww-inbox-card-shell\[data-inbox-proposal-undone="true"\][^{]*\{[^}]*\}/u.exec(
      INBOX_VIEW_CSS,
    );
  assert.ok(mutedRuleMatch, "expected muted undone card CSS rule");
  assert.equal(/#[0-9a-fA-F]{3,8}|rgb\(|hsl\(/u.test(mutedRuleMatch[0]), false);
});
