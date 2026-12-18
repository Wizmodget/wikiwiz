import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InboxView, WIKIWEB_INBOX_REVIEWER } from "@wikiwiz/ui/views/inbox";
import { WikiWizRpcClientError } from "../../../src/contracts/views.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  createInboxItem,
  createInboxScope,
  createMockInboxRpc,
  createNavigationSpies,
  PATCHED_MARKDOWN,
} from "./mock-rpc.js";
import { createInboxProps, pressInboxKey, settle } from "./test-utils.js";

async function mountInbox(
  options: Parameters<typeof createMockInboxRpc>[0] = {},
  overrides: Partial<Parameters<typeof createInboxProps>[0]> = {},
) {
  const mock = createMockInboxRpc(options);
  const spies = createNavigationSpies();
  const pendingCountCalls: number[] = [];
  const mounted = mountTestComponent(
    InboxView,
    createInboxProps({
      rpc: mock.client,
      scope: createInboxScope(),
      navigation: spies.navigation,
      selectedProposalId: "prop-101",
      onSelectProposal: () => {},
      onPendingCountChange: (count) => pendingCountCalls.push(count),
      ...overrides,
    }),
  );
  await settle(mounted);
  return { mock, spies, mounted, pendingCountCalls };
}

describe("Review Queue Action Bar (Approve / Edit / Dismiss)", () => {
  it("approves only after explicit confirmation via keyboard and refreshes shell status counters", async () => {
    const item = createInboxItem();
    const { mock, spies, mounted, pendingCountCalls } = await mountInbox({ items: [item] });

    const directApprove = mounted.findByAttr("data-action", "direct-approve-proposal");
    assert.ok(directApprove);
    assert.match(mounted.textContent(directApprove), /Approve/);
    assert.match(
      mounted.textContent(mounted.findByAttr("data-action", "quick-dismiss-proposal")),
      /Dismiss/,
    );

    assert.equal(pressInboxKey(mounted, "a"), true);
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 0, "pressing a must wait for explicit confirmation");
    const confirmPanel = mounted.findByAttr("data-inbox-confirm", "accept");
    assert.ok(confirmPanel);
    assert.match(mounted.textContent(confirmPanel), /Approve this update/);

    mounted.findByAttr("data-action", "confirm-accept")!.props.onClick();
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 1);
    const { review } = mock.reviewCalls[0]!;
    assert.deepEqual(review, {
      proposalId: "prop-101",
      decision: "accept",
      reviewer: WIKIWEB_INBOX_REVIEWER,
    });
    assert.equal(mock.reviewCalls[0]!.workspacePath, "/Users/test/WizOS/WikiWiz");
    assert.equal(spies.refreshCount(), 1, "shell status counters refresh after certification");
    assert.equal(pendingCountCalls.at(-1), 0, "pending badge count refreshes from proposals.list");

    const notice = mounted.findByAttr("data-inbox-notice", "true");
    assert.ok(notice);
    assert.match(mounted.textContent(notice), /Update approved/);

    // The pending queue is now empty and displays Caught up ✓.
    assert.equal(mounted.findByAttr("data-inbox-empty", "true") !== null, true);
    assert.equal(mounted.findByAttr("data-inbox-caught-up", "true") !== null, true);
    assert.equal(mounted.findByAttr("data-action", "direct-approve-proposal"), null);

    mounted.unmount();
  });

  it("edits Markdown inline and certifies the edited version", async () => {
    const { mock, mounted } = await mountInbox({ items: [createInboxItem()] });

    assert.equal(pressInboxKey(mounted, "e"), true);
    const draft = mounted.findByAttr("data-inbox-edit-draft", "true");
    assert.ok(draft);
    assert.equal(draft.props.value, PATCHED_MARKDOWN);

    const editedMarkdown = `${PATCHED_MARKDOWN}\nHuman refinement.\n`;
    draft.props.onChange({ currentTarget: { value: editedMarkdown } });
    mounted.findByAttr("data-action", "confirm-edit-ratify")!.props.onClick();
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 1);
    assert.deepEqual(mock.reviewCalls[0]!.review, {
      proposalId: "prop-101",
      decision: "edit-and-ratify",
      reviewer: WIKIWEB_INBOX_REVIEWER,
      editedMarkdown,
    });
    const notice = mounted.findByAttr("data-inbox-notice", "true");
    assert.ok(notice);
    assert.match(mounted.textContent(notice), /Edited update approved/);

    mounted.unmount();
  });

  it("requires a brief decline note before sending telemetry-bearing reject", async () => {
    const { mock, mounted } = await mountInbox({ items: [createInboxItem()] });

    assert.equal(pressInboxKey(mounted, "d"), true);
    const confirmReject = () => mounted.findByAttr("data-action", "confirm-reject")!;
    assert.equal(confirmReject().props.disabled, true, "empty note disables confirmation");

    // Whitespace-only notes remain invalid: the handler refuses without a network call.
    mounted
      .findByAttr("data-inbox-reject-reason", "true")!
      .props.onChange({ currentTarget: { value: "   " } });
    assert.equal(confirmReject().props.disabled, true);
    confirmReject().props.onClick();
    await settle(mounted);
    assert.equal(mock.reviewCalls.length, 0);
    const validationError = mounted.findByAttr("data-inbox-action-error", "true");
    assert.ok(validationError);
    assert.match(mounted.textContent(validationError), /dismiss note is required/);

    mounted
      .findByAttr("data-inbox-reject-reason", "true")!
      .props.onChange({ currentTarget: { value: "  Duplicates WOS-2 landmine coverage.  " } });
    assert.equal(confirmReject().props.disabled, false);
    confirmReject().props.onClick();
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 1);
    assert.deepEqual(mock.reviewCalls[0]!.review, {
      proposalId: "prop-101",
      decision: "reject",
      reviewer: WIKIWEB_INBOX_REVIEWER,
      reason: "Duplicates WOS-2 landmine coverage.",
    });
    const notice = mounted.findByAttr("data-inbox-notice", "true");
    assert.ok(notice);
    assert.match(mounted.textContent(notice), /Update dismissed/);

    mounted.unmount();
  });

  it("rejects empty edit drafts and surfaces RPC review failures without losing the form", async () => {
    const { mock, mounted } = await mountInbox({ items: [createInboxItem()] });
    assert.equal(pressInboxKey(mounted, "e"), true);
    mounted
      .findByAttr("data-inbox-edit-draft", "true")!
      .props.onChange({ currentTarget: { value: "   " } });
    mounted.findByAttr("data-action", "confirm-edit-ratify")!.props.onClick();
    await settle(mounted);
    assert.equal(mock.reviewCalls.length, 0);
    assert.match(
      mounted.textContent(mounted.findByAttr("data-inbox-action-error", "true")),
      /Edited Markdown cannot be empty/,
    );
    mounted.unmount();

    const failing = createMockInboxRpc({
      items: [createInboxItem()],
      reviewError: new WikiWizRpcClientError(
        { code: "CONFLICT", message: "base_content_sha256 changed on canonical main" },
        409,
      ),
    });
    const spies = createNavigationSpies();
    const failingMounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: failing.client,
        scope: createInboxScope(),
        navigation: spies.navigation,
        selectedProposalId: "prop-101",
        onSelectProposal: () => {},
      }),
    );
    await settle(failingMounted);
    assert.equal(pressInboxKey(failingMounted, "a"), true);
    failingMounted.findByAttr("data-action", "confirm-accept")!.props.onClick();
    await settle(failingMounted);

    const errorBanner = failingMounted.findByAttr("data-inbox-action-error", "true");
    assert.ok(errorBanner);
    assert.match(
      failingMounted.textContent(errorBanner),
      /base_content_sha256 changed on canonical main/,
    );
    assert.equal(failing.reviewCalls.length, 1);
    assert.ok(failingMounted.findByAttr("data-inbox-confirm", "accept"));
    assert.equal(spies.refreshCount(), 0);

    failingMounted.unmount();
  });

  it("keeps certification success visible when the shell status refresh fails", async () => {
    const mock = createMockInboxRpc({ items: [createInboxItem()] });
    const spies = createNavigationSpies(new Error("workspace.status RPC offline"));
    const mounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: mock.client,
        scope: createInboxScope(),
        navigation: spies.navigation,
        selectedProposalId: "prop-101",
        onSelectProposal: () => {},
      }),
    );
    await settle(mounted);

    assert.equal(pressInboxKey(mounted, "a"), true);
    mounted.findByAttr("data-action", "confirm-accept")!.props.onClick();
    await settle(mounted);

    assert.equal(mock.reviewCalls.length, 1);
    assert.equal(spies.refreshCount(), 1, "refresh is still attempted");
    const notice = mounted.findByAttr("data-inbox-notice", "true");
    assert.ok(notice);
    assert.match(mounted.textContent(notice), /Update approved/);
    assert.equal(
      mounted.findByAttr("data-inbox-action-error", "true"),
      null,
      "a failed counter refresh must not mask a successful certification",
    );

    mounted.unmount();
  });

  it("hides certification actions for already-resolved proposals", async () => {
    const { mounted } = await mountInbox({
      items: [createInboxItem({ status: "accepted", reviewedBy: "john" })],
    });
    assert.equal(mounted.findByAttr("data-action", "direct-approve-proposal"), null);
    assert.equal(mounted.findByAttr("data-action", "quick-dismiss-proposal"), null);
    mounted.unmount();
  });
});
