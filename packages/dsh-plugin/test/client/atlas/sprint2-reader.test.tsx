/**
 * Sprint 3 Reading Room, Right-Margin `L1` Peek & Section-Anchored Hunk Suites
 * (`WOS-39` — `sprint2-reader.test.tsx`).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { buildNodeTitleIndex } from "@wikiwiz/ui/design-system";
import { AtlasReaderPane, AtlasView } from "@wikiwiz/ui/views/atlas";
import { ATLAS_VIEW_CSS } from "@wikiwiz/ui/views/atlas/styles.js";
import { InlineDocumentProposals } from "@wikiwiz/ui/views/inbox";
import type { RenderedElementNode } from "../../helpers/vnode-harness.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import { createInboxItem, createInboxScope, createMockInboxRpc } from "../inbox/mock-rpc.js";
import {
  makeAtlasProps,
  makeCatalogItem,
  makeDigest,
  makeMockRpc,
  makeNodeGetResult,
  makeNodesListResult,
  makeProseSimplifyResult,
  makeWikiNode,
  settle,
} from "./fixtures.js";

function containsDescendant(
  root: RenderedElementNode | null,
  predicate: (node: RenderedElementNode) => boolean,
): boolean {
  if (!root) {
    return false;
  }
  if (predicate(root)) {
    return true;
  }
  for (const child of root.children) {
    if (typeof child !== "string" && containsDescendant(child, predicate)) {
      return true;
    }
  }
  return false;
}

describe("Sprint 3 Reading Room visual, RPC & section-anchor fixes (`WOS-39`)", () => {
  it("styles .ww-wikilink-chip as unboxed inline prose text with concise resolveSpineNavTitle and zero paren spaces", async () => {
    assert.match(ATLAS_VIEW_CSS, /\.ww-wikilink-chip\s*\{[\s\S]*?color:\s*var\(--ww-accent\)/);
    assert.match(ATLAS_VIEW_CSS, /\.ww-wikilink-chip\s*\{[\s\S]*?border:\s*none/);
    assert.match(ATLAS_VIEW_CSS, /\.ww-wikilink-chip\s*\{[\s\S]*?padding:\s*0/);
    assert.match(ATLAS_VIEW_CSS, /\.ww-wikilink-chip:hover\s*\{[\s\S]*?text-decoration:\s*underline/);

    const catalogItems = [
      makeCatalogItem({
        id: "D004-spine-first-left-sidebar-surface",
        title: "D004: Spine-First Engine + Top-Level WikiWiz Sidebar",
        navTitle: "D004 · Left-sidebar spine",
        type: "decision",
        status: "ratified-decision",
        l1Summary: "Mounts WikiWiz in the top-level DSH left sidebar over a headless core engine.",
      }),
    ];
    const docNode = makeWikiNode({
      id: "vision-wikiwiz",
      title: "Vision: WikiWiz",
      type: "vision",
      status: "active-truth",
      body: "# Vision: WikiWiz\n\n## Architecture\n\nShips in the sidebar ( [[D004-spine-first-left-sidebar-surface]] ) cleanly.\n",
    });

    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(catalogItems),
      getNode: () => makeNodeGetResult({ node: docNode }),
    });

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        catalogItems,
        catalogIndex: buildNodeTitleIndex(catalogItems),
        hideCatalogPane: true,
        selectedNodeId: "vision-wikiwiz",
      }),
    );
    await settle(mounted);

    const proseHost = mounted.findByAttr("data-atlas-prose-host", "true")!;
    assert.match(
      mounted.textContent(proseHost),
      /Ships in the sidebar \(D004 · Left-sidebar spine\) cleanly\./,
    );
    const chip = mounted.findByAttr("data-atlas-wikilink", "D004-spine-first-left-sidebar-surface")!;
    assert.match(String(chip.props.className), /\bww-wikilink-chip\b/);

    mounted.unmount();
  });

  it("renders Margin Peek inside .ww-atlas-rail (never covering center prose) using l1Summary and async L1 fallback", async () => {
    const catalogWithL1 = makeCatalogItem({
      id: "D004-spine-first-left-sidebar-surface",
      title: "D004: Spine-First Engine + Top-Level WikiWiz Sidebar",
      navTitle: "D004 · Left-sidebar spine",
      type: "decision",
      status: "ratified-decision",
      l0Signature:
        "[D004-spine-first-left-sidebar-surface | decision | ratified-decision] — D004: Spine-First Engine + Top-Level WikiWiz Sidebar",
      l1Summary: "Pairs a headless @wikiwiz/core engine with the DSH left-sidebar destination.",
    });
    const catalogWithoutL1 = makeCatalogItem({
      id: "spec-sqlite-ddl-v1",
      title: "Spec: SQLite Sidecar DDL v1",
      navTitle: "SQLite sidecar DDL",
      type: "spec",
      status: "active-truth",
      // Intentionally repeats title so l0Signature has no distinct thesis -> triggers async L1 read!
      l0Signature: "[spec-sqlite-ddl-v1 | spec | active-truth] — Spec: SQLite Sidecar DDL v1",
    });

    const mainNode = makeWikiNode({
      id: "D001-hybrid-git-markdown-storage",
      title: "D001: Hybrid Git-Markdown Storage",
      type: "decision",
      status: "ratified-decision",
      body: [
        "# D001: Hybrid Git-Markdown Storage",
        "",
        "## Storage",
        "",
        "Links [[D004-spine-first-left-sidebar-surface]] and [[spec-sqlite-ddl-v1]].",
      ].join("\n"),
    });

    const sqliteNode = makeWikiNode({
      id: "spec-sqlite-ddl-v1",
      title: "Spec: SQLite Sidecar DDL v1",
      type: "spec",
      status: "active-truth",
      body: "# Spec: SQLite Sidecar DDL v1\n\nDefines index.sqlite, staging.sqlite, and telemetry.sqlite tables.\n",
    });
    const sqliteDigest = makeDigest(sqliteNode, {
      l1Digest:
        "# Spec: SQLite Sidecar DDL v1\n\nDefines index.sqlite, staging.sqlite, and telemetry.sqlite tables.",
    });

    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult([catalogWithL1, catalogWithoutL1]),
      getNode: (params) => {
        if (params.nodeId === "spec-sqlite-ddl-v1") {
          return makeNodeGetResult({ node: sqliteNode, digest: sqliteDigest });
        }
        return makeNodeGetResult({ node: mainNode });
      },
    });

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        catalogItems: [catalogWithL1, catalogWithoutL1],
        catalogIndex: buildNodeTitleIndex([catalogWithL1, catalogWithoutL1]),
        hideCatalogPane: true,
        selectedNodeId: "D001-hybrid-git-markdown-storage",
      }),
    );
    await settle(mounted);

    // 1. Click D004 wikilink -> Peek opens inside `.ww-atlas-rail`, NOT inside `.ww-atlas-prose-host`
    mounted
      .findByAttr("data-atlas-wikilink", "D004-spine-first-left-sidebar-surface")!
      .props.onClick();

    const rail = mounted.findByAttr("data-atlas-rail", "true");
    const proseHost = mounted.findByAttr("data-atlas-prose-host", "true");
    assert.ok(rail, ".ww-atlas-rail right margin column must mount");
    assert.equal(
      containsDescendant(
        rail,
        (el) => el.props["data-atlas-margin-peek"] === "D004-spine-first-left-sidebar-surface",
      ),
      true,
      "Peek card must render inside .ww-atlas-rail",
    );
    assert.equal(
      containsDescendant(
        proseHost,
        (el) => el.props["data-atlas-margin-peek"] !== undefined,
      ),
      false,
      "Peek card must never mount over center prose",
    );
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-peek-thesis", "true")),
      "Pairs a headless @wikiwiz/core engine with the DSH left-sidebar destination.",
    );

    // 2. Click `spec-sqlite-ddl-v1` (no l1Summary on catalog item) -> falls back to async getNode({ resolution: "L1" })
    mounted.findByAttr("data-atlas-wikilink", "spec-sqlite-ddl-v1")!.props.onClick();
    await settle(mounted);

    const l1Call = mock.calls.getNode.find(
      (c) => c.nodeId === "spec-sqlite-ddl-v1" && c.resolution === "L1",
    );
    assert.ok(l1Call, "must invoke async L1 node read when l1Summary is absent");
    const fallbackThesis = mounted.textContent(mounted.findByAttr("data-atlas-peek-thesis", "true"));
    assert.equal(
      fallbackThesis,
      "Defines index.sqlite, staging.sqlite, and telemetry.sqlite tables.",
    );
    assert.equal(
      fallbackThesis.includes("Referenced document in this vault."),
      false,
      "existing nodes must never show generic fallback placeholder",
    );

    mounted.unmount();
  });

  it("shows loading state and honest unavailable notice when prose.simplify returns synthesisMode === 'unavailable'", async () => {
    let resolveRpc!: (value: ReturnType<typeof makeProseSimplifyResult>) => void;
    const node = makeWikiNode({
      id: "D001-hybrid-git-markdown-storage",
      title: "D001: Hybrid Git-Markdown Storage",
      type: "decision",
      status: "ratified-decision",
      body: "# D001: Hybrid Git-Markdown Storage\n\n## Context\n\nComplex wording that needs simplification.\n",
    });

    const mock = makeMockRpc({
      getNode: () => makeNodeGetResult({ node }),
      simplifyProse: () =>
        new Promise((resolve) => {
          resolveRpc = resolve;
        }),
    });

    const origSelection = globalThis.getSelection;
    (globalThis as { getSelection?: unknown }).getSelection = () => ({
      isCollapsed: false,
      rangeCount: 0,
      toString: () => "Complex wording that needs simplification.",
    });

    try {
      const mounted = mountTestComponent(AtlasReaderPane, {
        rpc: mock.rpc,
        scope: { mode: "unified-wizos", workspaceSummary: null },
        selectedNodeId: "D001-hybrid-git-markdown-storage",
        onSelectNode: () => {},
      });
      await settle(mounted);

      mounted.findByAttr("data-atlas-prose-host", "true")!.props.onMouseUp();
      mounted.findByAttr("data-atlas-selection-action", "rewrite-simpler")!.props.onClick();

      // Immediately shows loading state while `prose.simplify` is in flight
      assert.ok(
        mounted.findByAttr("data-atlas-rewrite-loading", "true"),
        "must render loading status while awaiting prose.simplify RPC",
      );
      assert.equal(
        mounted.findByAttr("data-atlas-rewrite-action", "submit")?.props.disabled,
        true,
      );

      // Resolve with `synthesisMode: "unavailable"`
      resolveRpc(
        makeProseSimplifyResult({
          originalPassage: "Complex wording that needs simplification.",
          simplifiedPassage: "Complex wording that needs simplification.",
          synthesisMode: "unavailable",
          reason: "No active model route configured in this profile.",
        }),
      );
      await settle(mounted);

      assert.equal(mounted.findByAttr("data-atlas-rewrite-loading", "true"), null);
      const unavailableEl = mounted.findByAttr("data-atlas-rewrite-unavailable", "true");
      assert.ok(unavailableEl, "must render honest unavailable notice when offline");
      assert.match(
        mounted.textContent(unavailableEl),
        /No active model route configured in this profile\./,
      );

      mounted.unmount();
    } finally {
      (globalThis as { getSelection?: unknown }).getSelection = origSelection;
    }
  });

  it("renders section-anchored patch-node hunks directly beneath the modified ## section and frontmatter patches at top", async () => {
    const rawMd = [
      "---",
      "id: D001-hybrid-git-markdown-storage",
      "type: decision",
      "status: ratified-decision",
      "delivery: in-progress",
      "---",
      "",
      "# D001: Hybrid Git-Markdown Storage",
      "",
      "## Context",
      "",
      "Stable context paragraph.",
      "",
      "## Decision",
      "",
      "Original storage rule.",
    ].join("\n");

    const bodyMd = rawMd.replace(/^---[\s\S]*?---\n\n/u, "");
    const node = makeWikiNode({
      id: "D001-hybrid-git-markdown-storage",
      title: "D001: Hybrid Git-Markdown Storage",
      type: "decision",
      status: "ratified-decision",
      body: bodyMd,
      rawMarkdown: rawMd,
    });

    const sectionPatch = createInboxItem({
      proposalId: "prop-sec-decision",
      targetNodeId: "D001-hybrid-git-markdown-storage",
      operation: "patch-node",
      proposedMarkdown: rawMd.replace("Original storage rule.", "Updated storage rule."),
    });
    const frontmatterPatch = createInboxItem({
      proposalId: "prop-top-frontmatter",
      targetNodeId: "D001-hybrid-git-markdown-storage",
      operation: "patch-node",
      proposedMarkdown: rawMd.replace("delivery: in-progress", "delivery: shipped"),
    });

    const proposals = [
      {
        ...sectionPatch,
        currentTargetNode: { ...sectionPatch.currentTargetNode!, rawMarkdown: rawMd },
      },
      {
        ...frontmatterPatch,
        currentTargetNode: { ...frontmatterPatch.currentTargetNode!, rawMarkdown: rawMd },
      },
    ];

    const inboxMock = createMockInboxRpc({ items: proposals });
    const readerMock = makeMockRpc({
      getNode: () => makeNodeGetResult({ node }),
    });

    const mounted = mountTestComponent(AtlasReaderPane, {
      rpc: readerMock.rpc,
      scope: createInboxScope(),
      selectedNodeId: "D001-hybrid-git-markdown-storage",
      onSelectNode: () => {},
      renderInlineProposals: (activeNode, sectionAnchorId) =>
        React.createElement(InlineDocumentProposals, {
          rpc: inboxMock.client,
          scope: createInboxScope(),
          targetNodeId: activeNode.id,
          currentNode: activeNode,
          initialProposals: proposals,
          sectionAnchorId,
        }),
    });
    await settle(mounted);

    // Frontmatter-only proposal mounts at top of article (`sectionAnchorId = null` -> `"top"`)
    const topHunk = mounted.findByAttr("data-proposal-id", "prop-top-frontmatter");
    assert.ok(topHunk);
    assert.equal(topHunk.props["data-inline-target-anchor"], "top");

    // `## Decision` prose patch mounts inline inside `data-atlas-section-proposals="sec-1-decision"`!
    const decisionSectionSlot = mounted.findByAttr(
      "data-atlas-section-proposals",
      "sec-1-decision",
    );
    assert.ok(decisionSectionSlot, "modified ## Decision section must mount its inline proposal slot");
    assert.equal(
      containsDescendant(
        decisionSectionSlot,
        (el) => el.props["data-proposal-id"] === "prop-sec-decision",
      ),
      true,
      "prop-sec-decision must render directly beneath ## Decision",
    );

    // Untouched `## Context` has zero proposal hunks
    const contextSectionSlot = mounted.findByAttr(
      "data-atlas-section-proposals",
      "sec-0-context",
    );
    if (contextSectionSlot) {
      assert.equal(
        containsDescendant(
          contextSectionSlot,
          (el) => el.props["data-inline-hunk"] === "true",
        ),
        false,
      );
    }

    mounted.unmount();
  });
});
