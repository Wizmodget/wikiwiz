import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type JSX, useState } from "react";
import { InboxView } from "@wikiwiz/ui/views/inbox";
import type { InboxProposalItem } from "../../../src/contracts/rpc.js";
import type { WikiWebInboxViewProps } from "../../../src/contracts/views.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  createInboxItem,
  createInboxScope,
  createMixedQueue,
  createMockInboxRpc,
  createNavigationSpies,
} from "./mock-rpc.js";
import { createInboxProps, pressInboxKey, settle } from "./test-utils.js";

interface InboxHarnessProps extends WikiWebInboxViewProps {
  readonly initialSelected: string | null;
}

/** Mirrors the shell's controlled selection: `onSelectProposal` echoes back into props. */
function InboxSelectionHarness(props: InboxHarnessProps): JSX.Element {
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(
    props.initialSelected,
  );
  return (
    <InboxView
      {...props}
      selectedProposalId={selectedProposalId}
      onSelectProposal={(proposalId) => {
        props.onSelectProposal(proposalId);
        setSelectedProposalId(proposalId);
      }}
    />
  );
}

async function mountWithSelection(
  items: readonly InboxProposalItem[],
  selectedProposalId: string | null,
) {
  const mock = createMockInboxRpc({ items });
  const spies = createNavigationSpies();
  const selections: (string | null)[] = [];
  const mounted = mountTestComponent(InboxSelectionHarness, {
    ...createInboxProps({
      rpc: mock.client,
      scope: createInboxScope(),
      navigation: spies.navigation,
      selectedProposalId,
      onSelectProposal: (proposalId) => selections.push(proposalId),
    }),
    initialSelected: selectedProposalId,
  });
  await settle(mounted);
  return { mock, spies, mounted, selections };
}

describe("Ratification Inbox keyboard triage shortcuts", () => {
  it("navigates j/k across the queue with wrap-around", async () => {
    const { mounted, selections } = await mountWithSelection(createMixedQueue(), "prop-pending");

    assert.equal(pressInboxKey(mounted, "j"), true);
    assert.equal(selections.at(-1), "prop-frontier");
    assert.equal(pressInboxKey(mounted, "j"), true);
    assert.equal(selections.at(-1), "prop-pending", "j wraps to the top of the queue");
    assert.equal(pressInboxKey(mounted, "k"), true);
    assert.equal(selections.at(-1), "prop-frontier", "k wraps backwards");

    mounted.unmount();
  });

  it("yields cleanly whenever focus is inside a text input, textarea, or select", async () => {
    const { mounted, selections } = await mountWithSelection([createInboxItem()], "prop-101");
    const before = selections.length;

    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "div", isContentEditable: true },
    ]) {
      assert.equal(pressInboxKey(mounted, "j", { target }), false);
      assert.equal(pressInboxKey(mounted, "a", { target }), false);
      assert.equal(pressInboxKey(mounted, "d", { target }), false);
      assert.equal(pressInboxKey(mounted, "r", { target }), false);
    }
    assert.equal(selections.length, before);
    assert.equal(mounted.findByAttr("data-inbox-confirm", "accept"), null);
    assert.equal(mounted.findByAttr("data-inbox-form", "reject"), null);

    mounted.unmount();
  });

  it("opens an explicit acceptance confirmation via `a` without ratifying, and Escape cancels", async () => {
    const { mounted, mock } = await mountWithSelection([createInboxItem()], "prop-101");

    assert.equal(pressInboxKey(mounted, "a"), true);
    assert.ok(mounted.findByAttr("data-inbox-confirm", "accept"));
    assert.equal(mock.reviewCalls.length, 0, "keyboard accept requires explicit confirmation");

    assert.equal(pressInboxKey(mounted, "a"), false, "shortcuts are inert while the dialog is open");
    assert.equal(pressInboxKey(mounted, "Escape"), true);
    assert.equal(mounted.findByAttr("data-inbox-confirm", "accept"), null);
    assert.equal(mock.reviewCalls.length, 0);

    mounted.unmount();
  });

  it("opens the reject form via `d` (with `r` alias) and the inline editor via `e`, with Escape cancelling both", async () => {
    const { mounted, mock } = await mountWithSelection([createInboxItem()], "prop-101");

    assert.equal(pressInboxKey(mounted, "d"), true);
    assert.ok(mounted.findByAttr("data-inbox-form", "reject"));
    assert.ok(mounted.findByAttr("data-inbox-reject-reason", "true"));
    assert.equal(mock.reviewCalls.length, 0);
    assert.equal(pressInboxKey(mounted, "Escape"), true);
    assert.equal(mounted.findByAttr("data-inbox-form", "reject"), null);

    assert.equal(pressInboxKey(mounted, "r"), true, "quiet `r` alias remains supported");
    assert.ok(mounted.findByAttr("data-inbox-form", "reject"));
    assert.equal(pressInboxKey(mounted, "Escape"), true);
    assert.equal(mounted.findByAttr("data-inbox-form", "reject"), null);

    assert.equal(pressInboxKey(mounted, "e"), true);
    const draft = mounted.findByAttr("data-inbox-edit-draft", "true");
    assert.ok(draft);
    assert.match(String(draft.props.value), /# Ratification Inbox/);
    assert.equal(mock.reviewCalls.length, 0);
    assert.equal(pressInboxKey(mounted, "Escape"), true);
    assert.equal(mounted.findByAttr("data-inbox-edit-draft", "true"), null);

    mounted.unmount();
  });

  it("registers and cleans up the document-level keyboard listener", async () => {
    type Listener = (event: unknown) => void;
    const added: Listener[] = [];
    const removed: Listener[] = [];
    const fakeDocument = {
      addEventListener(type: string, listener: Listener) {
        if (type === "keydown") {
          added.push(listener);
        }
      },
      removeEventListener(type: string, listener: Listener) {
        if (type === "keydown") {
          removed.push(listener);
        }
      },
    };
    const globals = globalThis as { document?: unknown };
    const previousDocument = globals.document;
    globals.document = fakeDocument;
    try {
      const { mounted, selections } = await mountWithSelection(createMixedQueue(), "prop-pending");
      assert.equal(
        added.length - removed.length,
        1,
        "exactly one active document keydown listener while mounted",
      );
      added[added.length - 1]!({
        key: "j",
        target: { tagName: "BODY" },
        defaultPrevented: false,
        preventDefault() {},
      });
      assert.equal(selections.at(-1), "prop-frontier", "document listener drives navigation outside the view");
      mounted.unmount();
      assert.equal(added.length - removed.length, 0, "listener is removed on unmount");
    } finally {
      globals.document = previousDocument;
    }
  });

  it("ignores triage shortcuts for empty queues", async () => {
    const { mounted: emptyMounted, selections } = await mountWithSelection([], null);
    assert.equal(pressInboxKey(emptyMounted, "j"), false);
    assert.equal(pressInboxKey(emptyMounted, "a"), false);
    assert.equal(pressInboxKey(emptyMounted, "r"), false);
    assert.equal(pressInboxKey(emptyMounted, "e"), false);
    assert.equal(emptyMounted.findByAttr("data-inbox-form", "reject"), null);
    assert.deepEqual(selections, [null], "auto-selection clears to null for an empty queue");
    emptyMounted.unmount();
  });
});
