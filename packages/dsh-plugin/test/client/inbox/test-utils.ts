/**
 * Shared mounting / keyboard / settling helpers for the offline Ratification Inbox vnode tests.
 */

import assert from "node:assert/strict";
import type { MountedTestTree } from "../../helpers/vnode-harness.js";
import type { WikiWebInboxViewProps } from "../../../src/contracts/views.js";

/** Drains async load/review promises and re-flushes queued effects until the tree settles. */
export async function settle(mounted: MountedTestTree<any>): Promise<void> {
  for (let pass = 0; pass < 8; pass += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    await mounted.flushEffects();
  }
}

export interface InboxKeyOptions {
  readonly target?: { readonly tagName?: string; readonly isContentEditable?: boolean } | null;
}

/**
 * Dispatches a keydown on the Inbox root section (the same handler the document-level
 * listener invokes) and reports whether the handler claimed the event.
 */
export function pressInboxKey(
  mounted: MountedTestTree<any>,
  key: string,
  options: InboxKeyOptions = {},
): boolean {
  const section = mounted.findByAttr("data-wikiweb-view", "inbox");
  assert.ok(section, "Inbox root section must be rendered");
  let defaultPrevented = false;
  section.props.onKeyDown({
    key,
    target: options.target === undefined ? { tagName: "DIV" } : options.target,
    defaultPrevented: false,
    preventDefault() {
      defaultPrevented = true;
    },
  });
  return defaultPrevented;
}

/** Fully-formed `WikiWebInboxViewProps` with English fallback copy. */
export function createInboxProps(
  props: Pick<
    WikiWebInboxViewProps,
    "rpc" | "scope" | "navigation" | "selectedProposalId" | "onSelectProposal"
  > &
    Partial<WikiWebInboxViewProps>,
): WikiWebInboxViewProps {
  return {
    locale: "en",
    t: (key: string) => key,
    ...props,
  };
}
