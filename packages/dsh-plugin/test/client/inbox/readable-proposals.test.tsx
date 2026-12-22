/**
 * Offline tests for the Human-Readable Proposal Presentation (`WOS-47`, `D007`).
 *
 * Locks the Sprint 4 readability bar:
 * 1. plain-English change summary sentences,
 * 2. clean rendered proposed prose with zero raw Markdown or `<del>` / `<ins>` soup,
 * 3. the `Compare with current` (`Proposed` | `Before & after`) toggle,
 * 4. the `stale-base` safety banner that disables blind `Certify change`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InboxView } from "@wikiwiz/ui/views/inbox";
import {
  INLINE_STALE_DISMISS_REASON,
  InlineDocumentProposals,
} from "@wikiwiz/ui/views/inbox/inline-hunks.js";
import type {
  InlineProposalSlotProps,
  StaleProposalRebaseHandoff,
  WikiWebInboxViewProps,
} from "../../../src/contracts/views.js";
import type { InboxProposalItem } from "../../../src/contracts/rpc.js";
import { mountTestComponent, type MountedTestTree } from "../../helpers/vnode-harness.js";
import {
  createInboxItem,
  createInboxScope,
  createMockInboxRpc,
  createNavigationSpies,
} from "./mock-rpc.js";
import { createInboxProps, pressInboxKey, settle } from "./test-utils.js";

const TARGET_NODE = "decision-ratification-inbox";

const CANONICAL_BODY = [
  "---",
  "id: decision-ratification-inbox",
  "type: decision",
  "status: active-truth",
  "owners: [john]",
  "---",
  "",
  "# Ratification Inbox",
  "",
  "Humans triage staged Context Diff proposals before any of them can become canonical truth in the graph.",
  "",
  "The Inbox is the calm curation surface for the whole workspace.",
  "",
].join("\n");

/**
 * Rewritten paragraph (many words move), so no inline word highlights are allowed. The
 * frontmatter also gains an owner and a governance zone, producing two property delta pills.
 */
const REWRITTEN_BODY = CANONICAL_BODY.replace(
  "owners: [john]",
  "owners: [john, agent]\ngovernance-zone: human-ratified",
).replace(
  "The Inbox is the calm curation surface for the whole workspace.",
  "Reviewers now certify proposals inline, inside the target article, without leaving the reading flow.",
);

/** Tiny edit inside a long paragraph: 2 changed words out of 18 (`<= 18%`, `<= 4`). */
const TINY_EDIT_BODY = CANONICAL_BODY.replace("canonical truth", "governing truth");

function itemWithProposed(rawMarkdown: string, overrides: Partial<InboxProposalItem> = {}): InboxProposalItem {
  const base = createInboxItem();
  return {
    ...base,
    proposal: { ...base.proposal, proposedMarkdown: rawMarkdown },
    currentTargetNode: base.currentTargetNode
      ? { ...base.currentTargetNode, rawMarkdown: CANONICAL_BODY }
      : null,
    ...overrides,
  };
}

function createInlineProps(
  rpc: InlineProposalSlotProps["rpc"],
  overrides: Partial<InlineProposalSlotProps> = {},
): InlineProposalSlotProps {
  return {
    rpc,
    scope: createInboxScope(),
    targetNodeId: TARGET_NODE,
    currentNode: null,
    locale: "en",
    t: (key: string) => key,
    ...overrides,
  };
}

async function mountInlineCard(
  item: InboxProposalItem,
  overrides: Partial<InlineProposalSlotProps> = {},
) {
  const mock = createMockInboxRpc({ items: [item] });
  const { navigation } = createNavigationSpies();
  const mounted = mountTestComponent(
    InlineDocumentProposals,
    createInlineProps(mock.client, {
      navigation,
      initialProposals: [item],
      ...overrides,
    }),
  );
  await settle(mounted);
  return { mock, mounted };
}

function findWords(
  mounted: Awaited<ReturnType<typeof mountInlineCard>>["mounted"],
  kind: "del" | "ins",
) {
  return mounted.findAll((element) => element.type === kind);
}

describe("Proposal card — 1-pill + 2-part Brief (`D020`, `WOS-140`)", () => {
  it("renders the 1-pill + 2-part brief with zero 4-part boilerplate and zero ellipsis", async () => {
    const item = itemWithProposed(REWRITTEN_BODY, {
      plainSummary: "Reviewers certify proposals inline instead of in a separate queue.",
      briefV2: {
        reasonPill: "rule-update",
        originLabel: "Sweeper",
        summary: "Reviewers certify proposals inline instead of in a separate queue.",
        impactLines: ["Affects 1 linked doc: Atlas Reader"],
        defaultComparisonMode: "before-after",
        groupKey: TARGET_NODE,
      },
    });
    const { mounted } = await mountInlineCard(item);

    const summary = mounted.findByAttr("data-inline-change-summary", "true");
    assert.ok(summary, "brief section renders");
    assert.equal(summary.props["data-inbox-brief-v2"], "true");
    assert.equal(
      mounted.findByAttr("data-inline-summary-headline", "true"),
      null,
      'the mechanical `Adds a new <type> document` headline is retired',
    );
    for (const retired of ["context", "proposed-change", "why-it-matters", "why-human-needed"]) {
      assert.equal(mounted.findByAttr("data-brief-field", retired), null, `${retired} is retired`);
    }

    assert.equal(
      mounted.textContent(mounted.findByAttr("data-brief-summary", "true")),
      "Reviewers certify proposals inline instead of in a separate queue.",
    );
    assert.match(
      mounted.textContent(mounted.findByAttr("data-brief-impact", "true")),
      /Affects 1 linked doc: Atlas Reader/,
    );

    const card = mounted.findByAttr("data-inline-hunk", "true");
    assert.ok(card);
    const cardText = mounted.textContent(card);
    assert.equal(cardText.includes("…"), false, "no mid-sentence ellipsis truncation");
    assert.doesNotMatch(cardText, /Adds a new/u);
  });

  it("falls back to the producer rationale and still names property changes", async () => {
    const item = itemWithProposed(REWRITTEN_BODY);
    const { mounted } = await mountInlineCard(item);

    assert.equal(
      mounted.textContent(mounted.findByAttr("data-brief-summary", "true")),
      "Daily harvester consolidated the WOS-4 ratification receipts into one Context Diff.",
    );
    const deltas = mounted.findAll(
      (element) => typeof element.props["data-inline-property"] === "string",
    );
    assert.equal(deltas.length, 2, "property delta pills still render inside Part 2");
  });

  it("strips the deterministic `Updates \"...\"` lead from Host `plainSummary` (`WOS-50`)", async () => {
    const item = itemWithProposed(REWRITTEN_BODY, {
      plainSummary:
        'Updates "Ratification inbox" (section "Overview"). Daily harvester consolidated the WOS-4 ratification receipts into one Context Diff.',
    });
    const { mounted } = await mountInlineCard(item);
    const briefSummary = mounted.textContent(mounted.findByAttr("data-brief-summary", "true"));
    assert.doesNotMatch(briefSummary, /^Updates\b/u);
    assert.equal(
      briefSummary,
      "Daily harvester consolidated the WOS-4 ratification receipts into one Context Diff.",
    );
  });
});

describe("Proposal card — readable proposed prose (`WOS-47`)", () => {
  it("never interleaves del/ins across a rewritten paragraph", async () => {
    const { mounted } = await mountInlineCard(
      itemWithProposed(REWRITTEN_BODY, {
        briefV2: {
          reasonPill: "rule-update",
          originLabel: "Sweeper",
          summary: "Updates the inline review workflow.",
          impactLines: [],
          defaultComparisonMode: "proposed",
          groupKey: TARGET_NODE,
        },
      }),
    );

    assert.equal(findWords(mounted, "del").length, 0, "no removed-word ransom note");
    assert.equal(findWords(mounted, "ins").length, 0, "no added-word ransom note");

    const proposed = mounted.findByAttr("data-inline-proposed-prose", "true");
    assert.ok(proposed);
    assert.match(
      mounted.textContent(proposed),
      /Reviewers now certify proposals inline, inside the target article/,
    );
  });

  it("still highlights a genuinely tiny edit inside an otherwise identical paragraph", async () => {
    const { mounted } = await mountInlineCard(
      itemWithProposed(TINY_EDIT_BODY, {
        briefV2: {
          reasonPill: "rule-update",
          originLabel: "Sweeper",
          summary: "Clarifies governing truth wording.",
          impactLines: [],
          defaultComparisonMode: "proposed",
          groupKey: TARGET_NODE,
        },
      }),
    );

    const removed = findWords(mounted, "del");
    const added = findWords(mounted, "ins");
    assert.equal(removed.length, 1);
    assert.equal(added.length, 1);
    assert.equal(mounted.textContent(removed[0] ?? null), "canonical");
    assert.equal(mounted.textContent(added[0] ?? null), "governing");
  });

  it("leaks zero raw Markdown, frontmatter fences, or HTML diff tags into the card", async () => {
    const { mounted } = await mountInlineCard(itemWithProposed(REWRITTEN_BODY));

    const card = mounted.findByAttr("data-inline-hunk", "true");
    assert.ok(card);
    const text = mounted.textContent(card);
    assert.doesNotMatch(text, /##/u, "no literal heading hashes");
    assert.doesNotMatch(text, /---/u, "no literal frontmatter fence");
    assert.doesNotMatch(text, /<del>|<ins>/u, "no literal diff tags");
    assert.doesNotMatch(text, /\[\[/u, "no literal wikilink brackets");
  });
});

describe("Proposal card — Compare toggle (`WOS-47` + `D020`)", () => {
  it("defaults >30% rewrites to Before & after and swaps cleanly with Proposed", async () => {
    const { mounted } = await mountInlineCard(itemWithProposed(REWRITTEN_BODY));

    const comparison = mounted.findByAttr("data-inline-comparison", "true");
    assert.ok(comparison);
    assert.equal(comparison.props["data-inline-compare-mode"], "before-after");
    assert.equal(mounted.findByAttr("data-inline-proposed-prose", "true"), null);

    const before = mounted.findByAttr("data-compare-before", "true");
    const after = mounted.findByAttr("data-compare-after", "true");
    assert.ok(before, "current text block renders");
    assert.ok(after, "proposed text block renders");
    assert.match(mounted.textContent(before), /calm curation surface/);
    assert.match(mounted.textContent(after), /certify proposals inline/);

    const proposedBtn = mounted.findByAttr("data-compare-mode-button", "rendered");
    assert.ok(proposedBtn);
    assert.equal(mounted.textContent(proposedBtn), "Proposed");
    assert.equal(proposedBtn.props["aria-pressed"], false);
    proposedBtn.props.onClick();
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-inline-comparison", "true")?.props["data-inline-compare-mode"],
      "rendered",
    );
    assert.ok(mounted.findByAttr("data-inline-proposed-prose", "true"));

    const back = mounted.findByAttr("data-compare-mode-button", "before-after");
    assert.ok(back);
    assert.equal(mounted.textContent(back), "Before & after");
    back.props.onClick();
    await settle(mounted);
    assert.equal(
      mounted.findByAttr("data-inline-comparison", "true")?.props["data-inline-compare-mode"],
      "before-after",
    );
  });

  it("renders Chinese Proposed toggle copy when locale is zh", async () => {
    const { mounted } = await mountInlineCard(itemWithProposed(REWRITTEN_BODY), {
      locale: "zh-CN",
    });

    const proposedBtn = mounted.findByAttr("data-compare-mode-button", "rendered");
    assert.ok(proposedBtn);
    assert.equal(mounted.textContent(proposedBtn), "建议版本");
    const beforeAfterBtn = mounted.findByAttr("data-compare-mode-button", "before-after");
    assert.ok(beforeAfterBtn);
    assert.equal(mounted.textContent(beforeAfterBtn), "前后对比");
  });
});

describe("Proposal card — stale-base guard (`WOS-47`)", () => {
  function staleItem(overrides: Partial<InboxProposalItem> = {}): InboxProposalItem {
    return itemWithProposed(REWRITTEN_BODY, {
      baseFreshness: "stale-base",
      currentHeadSha256: "9".repeat(64),
      ...overrides,
    });
  }

  it("shows the amber notice and disables blind certification", async () => {
    const { mock, mounted } = await mountInlineCard(staleItem());

    const banner = mounted.findByAttr("data-inline-stale-banner", "true");
    assert.ok(banner, "stale banner renders");
    assert.match(
      mounted.textContent(banner),
      /This document changed since this draft was created/,
    );
    assert.match(mounted.textContent(banner), /Dismiss/);
    assert.match(mounted.textContent(banner), /Edit & combine/);

    const certify = mounted.findByAttr("data-action", "inline-certify");
    assert.ok(certify);
    assert.equal(certify.props.disabled, true, "certify button is disabled");
    assert.equal(certify.props["data-inline-certify-disabled"], "true");
    assert.equal(
      mounted.findByAttr("data-action", "inline-edit"),
      null,
      "duplicate header Edit button is hidden when the stale banner shows Edit against current doc",
    );
    assert.equal(
      mounted.findByAttr("data-action", "inline-dismiss"),
      null,
      "duplicate header Dismiss button is hidden when the stale banner shows Dismiss outdated draft",
    );

    // Clicking the disabled action must never reach `proposals.review`.
    certify.props.onClick?.();
    await settle(mounted);
    assert.equal(mock.reviewCalls.length, 0);
  });

  it("refuses the ⌘↵ shortcut while the draft base is stale", async () => {
    const { mock, mounted } = await mountInlineCard(staleItem());

    const section = mounted.findByAttr("data-inline-hunks", "true");
    assert.ok(section);
    section.props.onKeyDown({
      key: "Enter",
      metaKey: true,
      target: { tagName: "DIV" },
      defaultPrevented: false,
      preventDefault() {},
    });
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 0, "no accept review from a stale draft");
    const error = mounted.findByAttr("data-inline-error", "true");
    assert.ok(error, "a blocking notice explains why certification is refused");
    assert.match(mounted.textContent(error), /This document changed since this draft was created/);
  });

  it("dismisses an outdated draft immediately in one click without prompting for a reason", async () => {
    const { mock, mounted } = await mountInlineCard(staleItem());

    mounted.findByAttr("data-action", "inline-dismiss-outdated")?.props.onClick();
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-inline-dismiss-reason", "true"),
      null,
      "must never ask why an outdated draft is being dismissed",
    );
    assert.equal(
      mounted.findByAttr("data-inline-hunk", "true")?.props["data-inline-hunk-phase"],
      "dismissed",
    );
    assert.ok(mounted.findByAttr("data-inline-dismissed-stale", "true"));

    assert.equal(mock.reviewCalls.length, 1);
    assert.equal(mock.reviewCalls[0]?.review.decision, "reject");
    assert.equal(mock.reviewCalls[0]?.review.reason, INLINE_STALE_DISMISS_REASON);
  });

  it("hands `Edit against current doc` the rebase payload when the shell wires it", async () => {
    const handoffs: StaleProposalRebaseHandoff[] = [];
    const { mounted } = await mountInlineCard(staleItem(), {
      onEditAgainstCurrentDoc: (handoff) => handoffs.push(handoff),
    });

    mounted.findByAttr("data-action", "inline-edit-against-current")?.props.onClick();
    await settle(mounted);

    assert.equal(handoffs.length, 1);
    assert.equal(handoffs[0]?.proposalId, "prop-101");
    assert.equal(handoffs[0]?.targetNodeId, TARGET_NODE);
    assert.equal(handoffs[0]?.proposedMarkdown, REWRITTEN_BODY);
    assert.equal(
      mounted.findByAttr("data-inline-hunk", "true")?.props["data-inline-hunk-phase"],
      "review",
      "the card stays in review while the shell owns the rebase editor",
    );
  });

  it("falls back to the local draft editor when no rebase handler is wired", async () => {
    const { mounted } = await mountInlineCard(staleItem());

    mounted.findByAttr("data-action", "inline-edit-against-current")?.props.onClick();
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-inline-hunk", "true")?.props["data-inline-hunk-phase"],
      "edit",
    );
  });

  it("leaves fresh proposals fully certifiable", async () => {
    const { mock, mounted } = await mountInlineCard(
      itemWithProposed(REWRITTEN_BODY, { baseFreshness: "fresh" }),
    );

    assert.equal(mounted.findByAttr("data-inline-stale-banner", "true"), null);
    const certify = mounted.findByAttr("data-action", "inline-certify");
    assert.ok(certify);
    assert.equal(certify.props.disabled, false);
    certify.props.onClick();
    await settle(mounted);
    assert.equal(mock.reviewCalls[0]?.review.decision, "accept");
  });
});

describe("Review queue — stale-base guard (`WOS-47`)", () => {
  it("blocks the queue's Certify action and explains why", async () => {
    const stale: InboxProposalItem = {
      ...createInboxItem(),
      baseFreshness: "stale-base",
      currentHeadSha256: "9".repeat(64),
    };
    const mock = createMockInboxRpc({ items: [stale] });
    const { navigation } = createNavigationSpies();
    const props: WikiWebInboxViewProps = createInboxProps({
      rpc: mock.client,
      scope: createInboxScope(),
      navigation,
      selectedProposalId: "prop-101",
      onSelectProposal: () => {},
    });
    const mounted = mountTestComponent(InboxView, props);
    await settle(mounted);

    const notice = mounted.findByAttr("data-inbox-stale-notice", "true");
    assert.ok(notice, "queue surfaces the stale banner notice");
    assert.match(
      mounted.textContent(notice),
      /This document changed since this draft was created/,
    );

    // WOS-192 / WOS-196: direct Approve is replaced by explicit overlap resolution actions
    // (`Edit & combine` / `Open` + `Dismiss`) — never a blind direct accept.
    const accept = mounted.findByAttr("data-action", "direct-approve-proposal");
    assert.equal(accept, null, "stale-base overlap card replaces blind Approve with overlap actions");
    assert.ok(
      mounted.findByAttr("data-action", "edit-combine-proposal") ??
        mounted.findByAttr("data-action", "open-in-doc"),
      "overlap card offers Edit & combine or Open in doc",
    );
    assert.ok(
      mounted.findByAttr("data-action", "quick-dismiss-proposal"),
      "overlap card offers neutral Dismiss",
    );

    // The `a` shortcut is still refused while the base is diverged.
    pressInboxKey(mounted, "a");
    await settle(mounted);
    assert.equal(mock.reviewCalls.length, 0);
    assert.ok(mounted.findByAttr("data-inbox-action-error", "true"));
  });

  it("summarises the change in plain English inside the inspection pane", async () => {
    const item = createInboxItem();
    const mock = createMockInboxRpc({ items: [item] });
    const { navigation } = createNavigationSpies();
    const mounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: mock.client,
        scope: createInboxScope(),
        navigation,
        selectedProposalId: "prop-101",
        onSelectProposal: () => {},
      }),
    );
    await settle(mounted);

    const summary = mounted.findByAttr("data-inline-change-summary", "true");
    assert.ok(summary);
    assert.equal(summary.props["data-inbox-brief-v2"], "true");
    assert.ok(mounted.findByAttr("data-brief-summary", "true"));
  });
});
