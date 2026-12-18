/**
 * Inherited & Peer Provenance Clarity in the Reader (`D012`, `WOS-82`).
 *
 * Locks the Sprint 9 reading-room behavior on `AtlasReaderPane`:
 * - non-local documents (`originKind === "inherited-parent"` / `"peer-workspace"`) show a subtle
 *   `Inherited · <Org>` / `Peer · <Workspace>` provenance pill in the header;
 * - direct local WYSIWYG overwrite is disabled with one calm sentence naming the upstream vault
 *   (`D003`) instead of failing silently on save;
 * - local documents keep their unchanged `Edit` affordance, selection action pill, and zero
 *   provenance chrome.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AtlasReaderPane } from "@wikiwiz/ui/views/atlas";
import type { WikiNode } from "../../../src/contracts/rpc.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  makeMockRpc,
  makeNodeGetResult,
  makeWikiNode,
  settle,
} from "../atlas/fixtures.js";

const LOCAL_NODE: WikiNode = makeWikiNode({
  id: "spec-local-truth",
  title: "Spec: Local Truth",
  type: "spec",
  status: "active-truth",
  body: "# Spec: Local Truth\n\n## Overview\n\nLocal canonical paragraph for selection.\n",
});

function makeScopedNode(originKind: "inherited-parent" | "peer-workspace"): WikiNode {
  return makeWikiNode({
    id: originKind === "inherited-parent" ? "vision-org" : "spec-peer-billing",
    title: originKind === "inherited-parent" ? "Vision: Acme" : "Spec: Billing Ledger",
    type: "spec",
    status: "active-truth",
    body: "# Spec: Billing Ledger\n\n## Overview\n\nPeer paragraph for selection.\n",
    provenance: {
      ...LOCAL_NODE.provenance,
      workspaceId: originKind === "inherited-parent" ? "org-root" : "billing",
      inherited: true,
      originKind,
      originWorkspaceId: originKind === "inherited-parent" ? "org-root" : "billing",
      originWorkspaceName: originKind === "inherited-parent" ? "Acme" : "Billing",
    },
  });
}

function withSelection<T>(run: () => Promise<T>): Promise<T> {
  const origSelection = globalThis.getSelection;
  (globalThis as { getSelection?: unknown }).getSelection = () => ({
    isCollapsed: false,
    rangeCount: 0,
    toString: () => "Peer paragraph for selection.",
  });
  return run().finally(() => {
    (globalThis as { getSelection?: unknown }).getSelection = origSelection;
  });
}

describe("D012 reader provenance & read-only gating (WOS-82)", () => {
  it("shows an Inherited · <Org> pill and disables local overwrite with a calm explanation", async () => {
    const node = makeScopedNode("inherited-parent");
    const mock = makeMockRpc({
      getNode: () =>
        makeNodeGetResult({
          node,
          originKind: "inherited-parent",
          originWorkspaceId: "org-root",
          originWorkspaceName: "Acme",
        }),
    });
    const edits: string[] = [];
    const mounted = mountTestComponent(AtlasReaderPane, {
      rpc: mock.rpc,
      scope: { mode: "unified-wizos", workspaceSummary: null },
      selectedNodeId: node.id,
      onSelectNode: () => {},
      onEditNode: (target: WikiNode) => {
        edits.push(target.id);
      },
    });
    await settle(mounted);

    const pill = mounted.findByAttr("data-doc-origin-pill", "true");
    assert.ok(pill, "non-local reader header must render a provenance pill");
    assert.equal(pill.props["data-origin-kind"], "inherited-parent");
    assert.equal(mounted.textContent(pill), "Shared · Acme");

    const editButton = mounted.findByAttr("data-atlas-action", "edit-node");
    assert.ok(editButton);
    assert.equal(editButton.props.disabled, true);
    assert.equal(editButton.props["data-read-only"], "true");
    editButton.props.onClick();
    assert.deepEqual(edits, [], "read-only documents never open the WYSIWYG editor");

    const notice = mounted.findByAttr("data-atlas-readonly-notice", "true");
    assert.ok(notice, "a calm explanation must replace a silent save failure");
    assert.match(
      mounted.textContent(notice),
      /Read-only here\. This document lives in Acme\. Open it there to edit, or suggest an update instead\./,
    );
    assert.equal(notice.props.id, "ww-atlas-origin-readonly");
    assert.equal(editButton.props["aria-describedby"], "ww-atlas-origin-readonly");

    // No editing selection pill on a non-local document, even with an active selection
    await withSelection(async () => {
      mounted.findByAttr("data-atlas-prose-host", "true")!.props.onMouseUp();
      await settle(mounted);
      assert.equal(
        mounted.findByAttr("data-atlas-selection-pill", "true"),
        null,
        "inherited documents never offer in-place rewrite or edit",
      );
    });

    mounted.unmount();
  });

  it("shows a Peer · <Workspace> pill for peer vault documents", async () => {
    const node = makeScopedNode("peer-workspace");
    const mock = makeMockRpc({
      getNode: () =>
        makeNodeGetResult({
          node,
          originKind: "peer-workspace",
          originWorkspaceId: "billing",
          originWorkspaceName: "Billing",
        }),
    });
    const mounted = mountTestComponent(AtlasReaderPane, {
      rpc: mock.rpc,
      scope: { mode: "unified-wizos", workspaceSummary: null },
      selectedNodeId: node.id,
      onSelectNode: () => {},
      onEditNode: () => {},
    });
    await settle(mounted);

    const pill = mounted.findByAttr("data-doc-origin-pill", "true");
    assert.ok(pill);
    assert.equal(pill.props["data-origin-kind"], "peer-workspace");
    assert.equal(mounted.textContent(pill), "Linked · Billing");
    assert.equal(mounted.findByAttr("data-atlas-action", "edit-node")?.props.disabled, true);
    assert.match(
      mounted.textContent(mounted.findByAttr("data-atlas-readonly-notice", "true")),
      /lives in Billing/u,
    );
    mounted.unmount();
  });

  it("keeps local documents editable with zero provenance chrome", async () => {
    const mock = makeMockRpc({
      getNode: () => makeNodeGetResult({ node: LOCAL_NODE, originKind: "local" }),
    });
    const edits: string[] = [];
    const mounted = mountTestComponent(AtlasReaderPane, {
      rpc: mock.rpc,
      scope: { mode: "unified-wizos", workspaceSummary: null },
      selectedNodeId: LOCAL_NODE.id,
      onSelectNode: () => {},
      onEditNode: (target: WikiNode) => {
        edits.push(target.id);
      },
    });
    await settle(mounted);

    assert.equal(mounted.findByAttr("data-doc-origin-pill", "true"), null);
    assert.equal(mounted.findByAttr("data-atlas-readonly-notice", "true"), null);
    const editButton = mounted.findByAttr("data-atlas-action", "edit-node");
    assert.ok(editButton);
    assert.notEqual(editButton.props.disabled, true);
    assert.equal(editButton.props["data-read-only"], "false");
    editButton.props.onClick();
    assert.deepEqual(edits, [LOCAL_NODE.id]);

    await withSelection(async () => {
      mounted.findByAttr("data-atlas-prose-host", "true")!.props.onMouseUp();
      await settle(mounted);
      assert.ok(
        mounted.findByAttr("data-atlas-selection-pill", "true"),
        "local documents keep the in-place editing pill",
      );
    });

    mounted.unmount();
  });
});
