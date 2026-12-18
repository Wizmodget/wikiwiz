/**
 * Offline unit tests for the In-Place Proposal Diff Hunk Reviewer (`WOS-28`).
 *
 * Exercises `InlineDocumentProposals` / `InlineHunkCard` through the stateful vnode harness:
 * word-level `<del>` / `<ins>` rendering, human property delta pills, `⌘↵` certification with the
 * in-place confirmation morph, `Edit` -> `edit-and-ratify`, `Dismiss` -> `reject` with a
 * one-line reason, `Undo ⌘Z` re-staging the previous canonical Markdown, and net-new
 * `create-node` draft mode.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  INLINE_QUICK_DISMISS_REASON,
  InlineDocumentProposals,
  selectInlineProposals,
} from "@wikiwiz/ui/views/inbox/inline-hunks.js";
import type { InlineProposalSlotProps } from "../../../src/contracts/views.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  createInboxItem,
  createInboxScope,
  createMockInboxRpc,
  createNavigationSpies,
  PATCHED_MARKDOWN,
  PENDING_MARKDOWN,
} from "./mock-rpc.js";
import { settle } from "./test-utils.js";

const TARGET_NODE = "decision-ratification-inbox";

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

async function mountInline(
  options: Parameters<typeof createMockInboxRpc>[0] = {},
  overrides: Partial<InlineProposalSlotProps> = {},
) {
  // A shell that pre-fetches `initialProposals` reads them from the same staging store the
  // mock backs, so seed the mock store from the supplied list when no explicit items are given.
  const initialProposals = overrides.initialProposals;
  const effectiveOptions =
    options.items === undefined && initialProposals !== undefined
      ? { ...options, items: initialProposals }
      : options;
  const mock = createMockInboxRpc(effectiveOptions);
  const spies = createNavigationSpies();
  const mutations: Array<{ action: string; proposalId: string }> = [];

  const mounted = mountTestComponent(
    InlineDocumentProposals,
    createInlineProps(mock.client, {
      navigation: spies.navigation,
      onProposalMutated: (event) => {
        mutations.push({ action: event.action, proposalId: event.proposalId });
      },
      ...overrides,
    }),
  );
  await settle(mounted);
  return { mock, spies, mounted, mutations };
}

/** Dispatches a modified-key event on the inline root section. */
function pressInlineKey(
  mounted: Awaited<ReturnType<typeof mountInline>>["mounted"],
  key: string,
  options: { readonly metaKey?: boolean; readonly target?: { readonly tagName?: string } } = {},
): boolean {
  const root = mounted.findByAttr("data-inline-hunks", "true");
  assert.ok(root, "inline hunks root must render");
  let defaultPrevented = false;
  root.props.onKeyDown({
    key,
    metaKey: options.metaKey ?? false,
    ctrlKey: false,
    target: options.target ?? { tagName: "DIV" },
    defaultPrevented: false,
    preventDefault() {
      defaultPrevented = true;
    },
  });
  return defaultPrevented;
}

function findWords(mounted: Awaited<ReturnType<typeof mountInline>>["mounted"], kind: "del" | "ins") {
  return mounted.findAll((element) => element.type === kind);
}

describe("selectInlineProposals", () => {
  it("keeps only pending proposals targeting the requested document", () => {
    const items = [
      createInboxItem({ proposalId: "keep-a" }),
      createInboxItem({ proposalId: "keep-b" }),
      createInboxItem({ proposalId: "other-target", targetNodeId: "some-other-node" }),
      createInboxItem({ proposalId: "already-accepted", status: "accepted" }),
    ];

    const selected = selectInlineProposals(items, TARGET_NODE);
    assert.deepEqual(
      selected.map((item) => item.proposal.proposalId),
      ["keep-a", "keep-b"],
    );
  });
});

describe("InlineDocumentProposals — rendering", () => {
  it("renders one calm hunk per pending proposal with plain-English source attribution", async () => {
    const { mounted } = await mountInline({
      items: [createInboxItem()],
      // Pre-supplied list avoids a Host round-trip (shell-provided path).
    }, { initialProposals: [createInboxItem()] });

    const hunks = mounted.findAll((element) => element.props["data-inline-hunk"] === "true");
    assert.equal(hunks.length, 1);
    assert.equal(hunks[0]?.props["data-proposal-id"], "prop-101");

    const source = mounted.findByAttr("data-inline-source-attribution", "true");
    assert.ok(source);
    assert.match(mounted.textContent(source), /Sweeper/);
    assert.ok(mounted.findByAttr("data-proposal-reason-pill", "rule-update"));

    assert.ok(mounted.findByAttr("data-action", "inline-certify"), "approve action renders");
    assert.ok(mounted.findByAttr("data-action", "inline-edit"), "edit action renders");
    assert.ok(mounted.findByAttr("data-action", "inline-dismiss"), "dismiss action renders");
    assert.match(mounted.textContent(mounted.findByAttr("data-action", "inline-certify")), /^Approve/);
  });

  it("highlights exact removed and added words only for a tiny edit inside a long paragraph", async () => {
    const longParagraph =
      "Humans triage staged Context Diff proposals before any of them can become canonical truth in the graph.";
    const beforeMarkdown = PENDING_MARKDOWN.replace(
      "The Inbox is the calm curation surface.",
      longParagraph,
    );
    const afterMarkdown = beforeMarkdown.replace("canonical truth", "governing truth");
    const item = {
      ...createInboxItem(),
      proposal: { ...createInboxItem().proposal, proposedMarkdown: afterMarkdown },
      currentTargetNode: {
        ...createInboxItem().currentTargetNode!,
        rawMarkdown: beforeMarkdown,
      },
      briefV2: {
        reasonPill: "rule-update" as const,
        originLabel: "Sweeper",
        summary: "Clarifies governing truth wording.",
        impactLines: [],
        defaultComparisonMode: "proposed" as const,
        groupKey: TARGET_NODE,
      },
    };
    const { mounted } = await mountInline({}, { initialProposals: [item] });

    const removed = findWords(mounted, "del");
    const added = findWords(mounted, "ins");

    assert.equal(removed.length, 1, "one removed word run");
    assert.equal(added.length, 1, "one added word run");
    assert.equal(mounted.textContent(removed[0] ?? null), "canonical");
    assert.equal(mounted.textContent(added[0] ?? null), "governing");

    const proseDiff = mounted.findByAttr("data-inline-prose-diff", "true");
    assert.ok(proseDiff);
    assert.doesNotMatch(mounted.textContent(proseDiff), /---/, "no raw frontmatter fence leaked");
    assert.doesNotMatch(mounted.textContent(proseDiff), /owners:/, "no raw YAML property leaked");
  });

  it("renders a short rewritten sentence as clean prose instead of word-interleaved del/ins", async () => {
    const beforeMarkdown = [
      "---",
      "id: decision-ratification-inbox",
      "type: decision",
      "status: active-truth",
      "owners: [john]",
      "---",
      "",
      "# Ratification Inbox",
      "",
      "Reviewers keep the inbox calm.",
      "",
    ].join("\n");
    const afterMarkdown = beforeMarkdown.replace(
      "Reviewers keep the inbox calm.",
      "Reviewers keep the queue calm.",
    );
    const base = createInboxItem({ proposedMarkdown: afterMarkdown });
    const item = {
      ...base,
      currentTargetNode: base.currentTargetNode
        ? { ...base.currentTargetNode, rawMarkdown: beforeMarkdown }
        : null,
      briefV2: {
        reasonPill: "rule-update" as const,
        originLabel: "Sweeper",
        summary: "Clarifies queue wording.",
        impactLines: [],
        defaultComparisonMode: "proposed" as const,
        groupKey: TARGET_NODE,
      },
    };
    const { mounted } = await mountInline({}, { initialProposals: [item] });

    // 2 changed words in a 6-word sentence (33% > 18%) — too large for inline highlights.
    assert.equal(findWords(mounted, "del").length, 0);
    assert.equal(findWords(mounted, "ins").length, 0);

    const proposed = mounted.findByAttr("data-inline-proposed-prose", "true");
    assert.ok(proposed);
    assert.match(mounted.textContent(proposed), /keep the queue calm/);
  });

  it("collapses frontmatter changes into human property delta pills", async () => {
    const { mounted } = await mountInline({}, { initialProposals: [createInboxItem({ proposedMarkdown: PATCHED_MARKDOWN })] });

    const pills = mounted.findByAttr("data-inline-property-deltas", "true");
    assert.ok(pills, "property delta list renders");
    const text = mounted.textContent(pills);
    assert.match(text, /Owners: john → john, agent/);
    assert.match(text, /Governance: Human ratified/);
  });

  it("stays invisible when nothing is staged for the document", async () => {
    const { mounted } = await mountInline({}, { initialProposals: [] });
    assert.equal(mounted.findByAttr("data-inline-hunks", "true"), null);
  });
});

describe("InlineDocumentProposals — loading", () => {
  it("fetches pending proposals for the target node when the shell supplies none", async () => {
    const { mock } = await mountInline({ items: [createInboxItem()] });

    assert.equal(mock.listCalls.length, 1);
    assert.equal(mock.listCalls[0]?.targetNodeId, TARGET_NODE);
    assert.deepEqual(mock.listCalls[0]?.statuses, ["pending"]);
  });

  it("renders a load error instead of throwing", async () => {
    const { mounted } = await mountInline({ listError: new Error("staging store offline") });

    const error = mounted.findByAttr("data-inline-load-error", "true");
    assert.ok(error);
    assert.match(mounted.textContent(error), /staging store offline/);
  });
});

describe("InlineDocumentProposals — ⌘↵ certification morph", () => {
  it("certifies on ⌘Enter, applies an accept review, and morphs in place", async () => {
    const { mock, mounted, mutations, spies } = await mountInline({}, { initialProposals: [createInboxItem()] });

    assert.equal(pressInlineKey(mounted, "Enter", { metaKey: true }), true, "⌘↵ is claimed");
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 1);
    assert.deepEqual(mock.reviewCalls[0]?.review, {
      proposalId: "prop-101",
      decision: "accept",
      reviewer: "wikiweb-human",
    });

    const certified = mounted.findByAttr("data-inline-certified-row", "true");
    assert.ok(certified, "card morphs into the confirmation row");
    assert.match(mounted.textContent(certified), /✓ Approved/);

    // Same card identity survives the morph — no second hunk appears.
    const hunks = mounted.findAll((element) => element.props["data-inline-hunk"] === "true");
    assert.equal(hunks.length, 1);
    assert.equal(hunks[0]?.props["data-inline-hunk-phase"], "certified");

    assert.deepEqual(mutations, [{ action: "accept", proposalId: "prop-101" }]);
    assert.equal(spies.refreshCount(), 1, "shell status counters refresh after certification");
  });

  it("ignores ⌘Enter while focus is inside a text field", async () => {
    const { mock, mounted } = await mountInline({}, { initialProposals: [createInboxItem()] });

    assert.equal(
      pressInlineKey(mounted, "Enter", { metaKey: true, target: { tagName: "TEXTAREA" } }),
      false,
    );
    await settle(mounted);
    assert.equal(mock.reviewCalls.length, 0);
  });

  it("ignores a bare Enter without the command modifier", async () => {
    const { mock, mounted } = await mountInline({}, { initialProposals: [createInboxItem()] });

    assert.equal(pressInlineKey(mounted, "Enter"), false);
    await settle(mounted);
    assert.equal(mock.reviewCalls.length, 0);
  });

  it("surfaces a certification failure on the hunk without losing the card", async () => {
    const { mounted } = await mountInline(
      { reviewError: new Error("vault is read-only") },
      { initialProposals: [createInboxItem()] },
    );

    mounted.findByAttr("data-action", "inline-certify")?.props.onClick();
    await settle(mounted);

    const error = mounted.findByAttr("data-inline-error", "true");
    assert.ok(error);
    assert.match(mounted.textContent(error), /vault is read-only/);
    assert.ok(mounted.findByAttr("data-action", "inline-certify"), "hunk stays actionable");
  });
});

describe("InlineDocumentProposals — Edit → edit-and-ratify", () => {
  it("expands an inline editor with a live preview and ratifies the edited Markdown", async () => {
    const { mock, mounted, mutations } = await mountInline({}, { initialProposals: [createInboxItem()] });

    mounted.findByAttr("data-action", "inline-edit")?.props.onClick();
    await settle(mounted);

    const textarea = mounted.findByAttr("data-inline-edit-draft", "true");
    assert.ok(textarea, "inline textarea renders");
    assert.equal(textarea.props.value, PATCHED_MARKDOWN, "seeded with the proposed Markdown");
    assert.ok(mounted.findByAttr("data-inline-edit-preview", "true"), "live preview renders");

    const edited = `${PATCHED_MARKDOWN}\nEdited by the reviewer.\n`;
    textarea.props.onChange({ currentTarget: { value: edited } });
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-inline-edit-draft", "true")?.props.value,
      edited,
      "live preview tracks the draft",
    );

    mounted.findByAttr("data-action", "inline-ratify-edited")?.props.onClick();
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 1);
    assert.equal(mock.reviewCalls[0]?.review.decision, "edit-and-ratify");
    assert.equal(mock.reviewCalls[0]?.review.editedMarkdown, edited);
    assert.deepEqual(mutations, [{ action: "edit-and-ratify", proposalId: "prop-101" }]);
    assert.ok(mounted.findByAttr("data-inline-certified-row", "true"));
  });

  it("returns to the review state when the editor is cancelled", async () => {
    const { mock, mounted } = await mountInline({}, { initialProposals: [createInboxItem()] });

    mounted.findByAttr("data-action", "inline-edit")?.props.onClick();
    await settle(mounted);
    mounted.findByAttr("data-action", "inline-cancel")?.props.onClick();
    await settle(mounted);

    assert.equal(mounted.findByAttr("data-inline-edit-draft", "true"), null);
    assert.ok(mounted.findByAttr("data-action", "inline-certify"));
    assert.equal(mock.reviewCalls.length, 0);
  });
});

describe("InlineDocumentProposals — 1-click Dismiss + optional note", () => {
  it("dismisses immediately in one click and supports an optional post-dismiss note", async () => {
    const { mock, mounted, mutations } = await mountInline({}, { initialProposals: [createInboxItem()] });

    mounted.findByAttr("data-action", "inline-dismiss")?.props.onClick();
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 1, "dismissal executes immediately on click 1");
    assert.deepEqual(mock.reviewCalls[0]?.review, {
      proposalId: "prop-101",
      decision: "reject",
      reviewer: "wikiweb-human",
      reason: INLINE_QUICK_DISMISS_REASON,
    });
    assert.deepEqual(mutations, [{ action: "reject", proposalId: "prop-101" }]);
    assert.ok(mounted.findByAttr("data-inline-dismissed", "true"));

    const addNoteBtn = mounted.findByAttr("data-action", "inline-add-dismiss-note");
    assert.ok(addNoteBtn, "optional Add note affordance renders after dismissal");

    // Opening and canceling the optional note keeps the card dismissed (never returns to review).
    addNoteBtn.props.onClick();
    await settle(mounted);
    assert.ok(mounted.findByAttr("data-inline-dismiss-reason", "true"));
    mounted.findByAttr("data-action", "inline-cancel")?.props.onClick();
    await settle(mounted);
    assert.ok(mounted.findByAttr("data-inline-dismissed", "true"));
    assert.equal(mock.reviewCalls.length, 1);

    // Re-open and save a note for Sweeper.
    mounted.findByAttr("data-action", "inline-add-dismiss-note")?.props.onClick();
    await settle(mounted);
    const input = mounted.findByAttr("data-inline-dismiss-reason", "true");
    assert.ok(input, "compact optional note input renders");

    input.props.onChange({ currentTarget: { value: "Contradicts the locked D005 cut-line." } });
    await settle(mounted);
    mounted.findByAttr("data-action", "inline-confirm-dismiss")?.props.onClick();
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 2);
    assert.deepEqual(mock.reviewCalls[1]?.review, {
      proposalId: "prop-101",
      decision: "reject",
      reviewer: "wikiweb-human",
      reason: "Contradicts the locked D005 cut-line.",
    });
    assert.deepEqual(
      mutations,
      [{ action: "reject", proposalId: "prop-101" }],
      "saving an optional post-dismiss note does not emit a duplicate mutation event",
    );
    assert.ok(mounted.findByAttr("data-inline-dismissed-noted", "true"));
  });
});

describe("InlineDocumentProposals — Undo ⌘Z", () => {
  it("re-stages the previous canonical Markdown through atlas.saveNode", async () => {
    const { mock, mounted, mutations } = await mountInline({}, { initialProposals: [createInboxItem()] });

    pressInlineKey(mounted, "Enter", { metaKey: true });
    await settle(mounted);
    assert.equal(mock.reviewCalls.length, 1);

    assert.equal(pressInlineKey(mounted, "z", { metaKey: true }), true, "⌘Z is claimed");
    await settle(mounted);

    assert.equal(mock.saveAtlasCalls.length, 1);
    const saved = mock.saveAtlasCalls[0];
    assert.ok(saved);
    assert.equal(saved.mode, "stage-proposal", "undo never writes ratified truth directly");
    assert.equal(saved.operation, "patch-node");
    assert.equal(saved.nodeId, TARGET_NODE);
    assert.equal(saved.candidateNodeType, "decision");
    assert.equal(saved.candidateEpistemicStatus, "active-truth");
    assert.equal(saved.targetRelativePath, "wiki/decisions/decision-ratification-inbox.md");
    assert.equal(saved.rawMarkdown, PENDING_MARKDOWN, "restores the pre-certification content");
    assert.equal(saved.author, "wikiweb-inline-undo");

    assert.ok(mounted.findByAttr("data-inline-undone", "true"), "card morphs to the undone state");
    assert.deepEqual(mutations, [
      { action: "accept", proposalId: "prop-101" },
      { action: "undo", proposalId: "prop-101" },
    ]);
  });

  it("supports clicking the Undo affordance in the confirmation row", async () => {
    const { mock, mounted } = await mountInline({}, { initialProposals: [createInboxItem()] });

    mounted.findByAttr("data-action", "inline-certify")?.props.onClick();
    await settle(mounted);

    const undo = mounted.findByAttr("data-action", "inline-undo");
    assert.ok(undo, "confirmation row exposes Undo");
    undo.props.onClick();
    await settle(mounted);

    assert.equal(mock.saveAtlasCalls.length, 1);
    assert.equal(mock.saveAtlasCalls[0]?.rawMarkdown, PENDING_MARKDOWN);
  });

  it("does nothing when no certification happened in this session", async () => {
    const { mock, mounted } = await mountInline({}, { initialProposals: [createInboxItem()] });

    assert.equal(pressInlineKey(mounted, "z", { metaKey: true }), false);
    await settle(mounted);
    assert.equal(mock.saveAtlasCalls.length, 0);
  });

  it("surfaces an undo failure on the hunk", async () => {
    const { mounted } = await mountInline(
      { saveAtlasError: new Error("staging store locked") },
      { initialProposals: [createInboxItem()] },
    );

    pressInlineKey(mounted, "Enter", { metaKey: true });
    await settle(mounted);
    pressInlineKey(mounted, "z", { metaKey: true });
    await settle(mounted);

    const error = mounted.findByAttr("data-inline-error", "true");
    assert.ok(error);
    assert.match(mounted.textContent(error), /staging store locked/);
  });
});

describe("InlineDocumentProposals — net-new create-node draft mode", () => {
  it("renders the full proposed article behind a new-document certification bar", async () => {
    const item = createInboxItem({ proposalId: "prop-new", operation: "create-node" });
    const { mounted } = await mountInline({}, { initialProposals: [item] });

    assert.ok(mounted.findByAttr("data-inline-new-draft", "true"), "draft mode renders the article");
    assert.ok(mounted.findByAttr("data-atlas-prose", "true"), "RichMarkdownArticle renders the prose");

    const certify = mounted.findByAttr("data-action", "inline-certify");
    assert.match(mounted.textContent(certify), /Approve doc/);
    assert.match(mounted.textContent(mounted.findByAttr("data-action", "inline-edit")), /Edit draft/);

    // No word-level diffing of raw YAML for a brand-new document.
    assert.equal(findWords(mounted, "del").length, 0);
    assert.equal(findWords(mounted, "ins").length, 0);
  });

  it("omits the undo affordance for a certified net-new document (no prior content)", async () => {
    const item = createInboxItem({ proposalId: "prop-new", operation: "create-node" });
    const { mock, mounted } = await mountInline({}, { initialProposals: [item] });

    pressInlineKey(mounted, "Enter", { metaKey: true });
    await settle(mounted);

    assert.equal(mock.reviewCalls[0]?.review.decision, "accept");
    assert.ok(mounted.findByAttr("data-inline-certified-row", "true"));
    assert.equal(
      mounted.findByAttr("data-action", "inline-undo"),
      null,
      "nothing existed before, so there is nothing to restore",
    );

    assert.equal(pressInlineKey(mounted, "z", { metaKey: true }), false);
    await settle(mounted);
    assert.equal(mock.saveAtlasCalls.length, 0);
  });
});

describe("InlineProseDiff & InlineDocumentProposals Sprint 3 formatting & section filtering (`WOS-39`)", () => {
  it("renders ### headings, **bold**, and `inline code` inside InlineProseDiff with zero literal ### hashes or raw delimiters", async () => {
    const baseMd = [
      "---",
      "id: decision-ratification-inbox",
      "type: decision",
      "status: ratified-decision",
      "---",
      "",
      "# Ratification Inbox",
      "",
      "## Context",
      "",
      "Unchanged context.",
      "",
      "## Decision",
      "",
      "### 1. Legacy Queue",
      "",
      "Reviewers use **three separate** panes and `inbox.review()`.",
    ].join("\n");

    const nextMd = [
      "---",
      "id: decision-ratification-inbox",
      "type: decision",
      "status: ratified-decision",
      "---",
      "",
      "# Ratification Inbox",
      "",
      "## Context",
      "",
      "Unchanged context.",
      "",
      "## Decision",
      "",
      "### 1. Calm In-Place Review",
      "",
      "Reviewers use **one calm** surface and `proposals.review()`.",
    ].join("\n");

    const baseItem = createInboxItem();
    const item = {
      ...baseItem,
      proposal: {
        ...baseItem.proposal,
        proposedMarkdown: nextMd,
      },
      currentTargetNode: baseItem.currentTargetNode
        ? { ...baseItem.currentTargetNode, rawMarkdown: baseMd }
        : null,
      briefV2: {
        reasonPill: "rule-update" as const,
        originLabel: "Sweeper",
        summary: "Updates Decision section.",
        impactLines: [],
        defaultComparisonMode: "proposed" as const,
        groupKey: TARGET_NODE,
      },
    };

    // Filtered to `sec-1-decision`: renders cleanly
    const { mounted } = await mountInline(
      {},
      {
        initialProposals: [item],
        sectionAnchorId: "sec-1-decision",
      },
    );

    const proseDiff = mounted.findByAttr("data-inline-proposed-prose", "true");
    assert.ok(proseDiff);
    const diffText = mounted.textContent(proseDiff);
    assert.doesNotMatch(diffText, /###/, "zero literal ### hashes may leak into the proposal card");
    assert.doesNotMatch(diffText, /\*\*/, "zero literal ** markers may leak");
    assert.doesNotMatch(diffText, /`/, "zero literal backticks may leak");

    const headingEl = mounted.findByAttr("data-atlas-markdown-heading", 3);
    assert.ok(headingEl, "### line must render as a semantic heading element");
    assert.equal(headingEl.type, "h3", "### renders through RichMarkdownArticle typography");

    const strongNodes = mounted.findAll(
      (el) => el.type === "strong" && String(el.props.className).includes("ww-prose-strong"),
    );
    assert.ok(strongNodes.length >= 1, "bold spans must render as <strong class='ww-prose-strong'>");

    const codeNodes = mounted.findAll(
      (el) => el.type === "code" && String(el.props.className).includes("ww-prose-inline-code"),
    );
    assert.ok(codeNodes.length >= 1, "inline code must render as <code class='ww-prose-inline-code'>");

    // Non-matching section (`null` top of article or `sec-0-context`) renders nothing
    const { mounted: topMounted } = await mountInline(
      {},
      {
        initialProposals: [item],
        sectionAnchorId: null,
      },
    );
    assert.equal(topMounted.findByAttr("data-inline-hunks", "true"), null);

    // Custom `renderDraftEditor` slot mounts when clicking Edit (`WOS-39` / `WOS-40`)
    let slotRenderedMarkdown = "";
    const { mounted: editSlotMounted } = await mountInline(
      {},
      {
        initialProposals: [item],
        renderDraftEditor: ({ markdown }) => {
          slotRenderedMarkdown = markdown;
          return <div data-test-wysiwyg-slot="true">WYSIWYG slot active</div>;
        },
      },
    );
    editSlotMounted.findByAttr("data-action", "inline-edit")!.props.onClick();
    assert.ok(editSlotMounted.findByAttr("data-test-wysiwyg-slot", "true"));
    assert.equal(slotRenderedMarkdown, nextMd);
  });
});
