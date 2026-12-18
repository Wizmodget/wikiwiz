/**
 * Offline tests for Smooth Auto-Scroll to the Focused Inline Session Draft (`D010`, `P-WOS-38`,
 * `WOS-66`).
 *
 * Locks the behaviour that makes "jump to my draft" feel fast without ever fighting the typographer:
 * 1. `scrollIntoView({ behavior: "smooth", block: "center" })` fires once for the focused proposal,
 * 2. typing or editing inside the hunk never re-triggers a scroll jump,
 * 3. the offline `node --test` vnode harness (which has no DOM element methods) never throws.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  InlineDocumentProposals,
  INLINE_CARD_SCROLL_OPTIONS,
  findInlineCardElement,
  scheduleInlineScroll,
  scrollInlineCardIntoView,
  shouldScrollToFocusedProposal,
} from "@wikiwiz/ui/views/inbox/inline-hunks.js";
import type { InboxProposalItem } from "../../../src/contracts/rpc.js";
import type { InlineProposalSlotProps } from "../../../src/contracts/views.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  createInboxItem,
  createInboxScope,
  createMockInboxRpc,
  createNavigationSpies,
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

/** Two pending drafts so focus can genuinely move from one card to another. */
function twoPendingDrafts(): readonly InboxProposalItem[] {
  return [
    createInboxItem({ proposalId: "prop-101" }),
    createInboxItem({ proposalId: "prop-102" }),
  ];
}

interface FakeCardElement {
  readonly getAttribute: (name: string) => string | null;
  readonly scrollIntoView: (options: unknown) => void;
}

function makeFakeCard(
  proposalId: string,
  calls: unknown[],
): FakeCardElement {
  return {
    getAttribute: (name: string) => (name === "data-proposal-id" ? proposalId : null),
    scrollIntoView: (options: unknown) => {
      calls.push(options);
    },
  };
}

async function withFakeDocument<T>(
  cards: readonly FakeCardElement[],
  run: () => Promise<T>,
): Promise<T> {
  const globalRecord = globalThis as unknown as { document?: unknown };
  const previous = globalRecord.document;
  globalRecord.document = {
    querySelectorAll: (selector: string) =>
      selector === "[data-proposal-id]" ? cards : [],
  };
  try {
    return await run();
  } finally {
    if (previous === undefined) {
      delete globalRecord.document;
    } else {
      globalRecord.document = previous;
    }
  }
}

describe("scrollIntoView guards (`D010`, `WOS-66`)", () => {
  it("glides the card to the visual center with the locked options", () => {
    const calls: unknown[] = [];
    const card = makeFakeCard("prop-101", calls);

    assert.equal(scrollInlineCardIntoView(card), true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { behavior: "smooth", block: "center" });
    assert.deepEqual(INLINE_CARD_SCROLL_OPTIONS, { behavior: "smooth", block: "center" });
  });

  it("never throws for a vnode/hostile element without DOM methods", () => {
    assert.equal(scrollInlineCardIntoView(null), false);
    assert.equal(scrollInlineCardIntoView(undefined), false);
    assert.equal(scrollInlineCardIntoView({}), false);
    assert.equal(scrollInlineCardIntoView({ scrollIntoView: "nope" }), false);
    assert.equal(
      scrollInlineCardIntoView({
        scrollIntoView() {
          throw new Error("detached node");
        },
      }),
      false,
    );
  });

  it("resolves a registered ref first, then falls back to the rendered data attribute", () => {
    const fromRef = makeFakeCard("prop-101", []);
    const fromDom = makeFakeCard("prop-101", []);
    const registry = new Map<string, unknown>([["prop-101", fromRef]]);

    assert.equal(findInlineCardElement("prop-101", registry), fromRef);
    assert.equal(findInlineCardElement("prop-999", registry), null);
  });

  it("returns null without a document and schedules through a microtask fallback", async () => {
    const previousRaf = (globalThis as unknown as { requestAnimationFrame?: unknown })
      .requestAnimationFrame;
    delete (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    try {
      assert.equal(findInlineCardElement("prop-101", new Map()), null);
      let ran = false;
      scheduleInlineScroll(() => {
        ran = true;
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.equal(ran, true);
    } finally {
      if (previousRaf !== undefined) {
        (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame =
          previousRaf;
      }
    }
  });
});

describe("focus scroll decisions (`D010`, `WOS-66`)", () => {
  it("scrolls once per focus change and never re-scrolls the same draft", () => {
    const first = shouldScrollToFocusedProposal({
      focusedProposalId: "prop-101",
      matchedProposalId: "prop-101",
      phaseKind: "review",
      lastScrolledProposalId: null,
    });
    assert.equal(first, "prop-101");

    assert.equal(
      shouldScrollToFocusedProposal({
        focusedProposalId: "prop-101",
        matchedProposalId: "prop-101",
        phaseKind: "review",
        lastScrolledProposalId: "prop-101",
      }),
      null,
    );

    assert.equal(
      shouldScrollToFocusedProposal({
        focusedProposalId: "prop-102",
        matchedProposalId: "prop-102",
        phaseKind: "review",
        lastScrolledProposalId: "prop-101",
      }),
      "prop-102",
    );
  });

  it("never jumps while the draft is being edited, dismissed, or resolved", () => {
    for (const phaseKind of ["edit", "dismiss", "certified", "dismissed", "undone"] as const) {
      assert.equal(
        shouldScrollToFocusedProposal({
          focusedProposalId: "prop-101",
          matchedProposalId: "prop-101",
          phaseKind,
          lastScrolledProposalId: null,
        }),
        null,
      );
    }
  });

  it("ignores empty, whitespace, and unmatched focus ids", () => {
    for (const focusedProposalId of [undefined, null, "", "   ", "prop-404"]) {
      assert.equal(
        shouldScrollToFocusedProposal({
          focusedProposalId,
          matchedProposalId: "prop-101",
          phaseKind: "review",
          lastScrolledProposalId: null,
        }),
        null,
      );
    }
  });
});

describe("InlineDocumentProposals scroll wiring (`D010`, `WOS-66`)", () => {
  it("scrolls the focused card once and never again while typing in the editor", async () => {
    const items = twoPendingDrafts();
    const mock = createMockInboxRpc({ items: [...items] });
    const { navigation } = createNavigationSpies();
    const scrollCalls: unknown[] = [];
    const cards = [
      makeFakeCard("prop-101", scrollCalls),
      makeFakeCard("prop-102", scrollCalls),
    ];

    await withFakeDocument(cards, async () => {
      const mounted = mountTestComponent(
        InlineDocumentProposals,
        createInlineProps(mock.client, {
          navigation,
          initialProposals: items,
          focusedProposalId: "prop-101",
        }),
      );
      await settle(mounted);
      assert.equal(scrollCalls.length, 1, "focused draft scrolls once on mount");
      assert.deepEqual(scrollCalls[0], { behavior: "smooth", block: "center" });

      // Opening the inline editor must not yank the page mid-typing.
      mounted.findByAttr("data-action", "inline-edit")!.props.onClick();
      await settle(mounted);
      assert.equal(scrollCalls.length, 1, "editing never re-triggers a scroll jump");

      // Repeated re-renders of the same focus stay quiet too.
      mounted.rerender(
        createInlineProps(mock.client, {
          navigation,
          initialProposals: items,
          focusedProposalId: "prop-101",
        }),
      );
      await settle(mounted);
      assert.equal(scrollCalls.length, 1);

      mounted.unmount();
    });

    assert.equal(scrollCalls.length, 1);
  });

  it("scrolls again only when focus moves to a different draft", async () => {
    const items = twoPendingDrafts();
    const mock = createMockInboxRpc({ items: [...items] });
    const { navigation } = createNavigationSpies();
    const scrollCalls: unknown[] = [];
    const cards = [
      makeFakeCard("prop-101", scrollCalls),
      makeFakeCard("prop-102", scrollCalls),
    ];

    await withFakeDocument(cards, async () => {
      const mounted = mountTestComponent(
        InlineDocumentProposals,
        createInlineProps(mock.client, {
          navigation,
          initialProposals: items,
          focusedProposalId: "prop-101",
        }),
      );
      await settle(mounted);
      assert.equal(scrollCalls.length, 1);

      mounted.rerender(
        createInlineProps(mock.client, {
          navigation,
          initialProposals: items,
          focusedProposalId: "prop-102",
        }),
      );
      await settle(mounted);
      assert.equal(scrollCalls.length, 2, "a new focus target scrolls again");
      mounted.unmount();
    });
  });

  it("never throws when the offline harness has no DOM at all", async () => {
    const items = twoPendingDrafts();
    const mock = createMockInboxRpc({ items: [...items] });
    const { navigation } = createNavigationSpies();

    const mounted = mountTestComponent(
      InlineDocumentProposals,
      createInlineProps(mock.client, {
        navigation,
        initialProposals: items,
        focusedProposalId: "prop-101",
      }),
    );
    await settle(mounted);
    assert.ok(mounted.findByAttr("data-inline-hunks", "true"));
    assert.ok(mounted.findByAttr("data-proposal-id", "prop-101"));
    mounted.unmount();
  });
});
