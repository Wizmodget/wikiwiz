/**
 * Sprint 2 Tactile Reader & Read-Along TOC Spine suites (`reader.tsx` — `WOS-27`):
 * - Quiet 2-stop `Full article | Key points` switch above the headline (`Source` & `Edit` secondary)
 * - Paragraph-anchored `Key points` with `Jump ↵` switching to `Full article` and pulsing 1.5s highlight
 * - Slim sticky Read-Along TOC spine (`On this page`, tabular-numeral `X min left`, progress track +
 *   active-heading dot, and compact expandable `Connections (N)` card replacing the 4-button Inspector)
 * - Hover (short intent delay) & click `[[wikilink]]` Margin Peek card (`Open full →`, scroll-preserving `Close`)
 * - Floating dark Text-Selection Action Pill (`✦ Rewrite simpler` · `Edit in place` · `Copy quote`)
 *   with heading-overlap avoidance, pre-scrolled `Edit in place`, and `D003`-governed Conciseness Draft
 * - Inline Proposal Mount Slot (`renderInlineProposals` on `AtlasView` and `AtlasReaderPane`, including
 *   net-new `create-node` draft targets)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { AtlasReaderPane, AtlasView } from "@wikiwiz/ui/views/atlas";
import {
  computeSelectionPillPosition,
  rewritePassageSimpler,
} from "@wikiwiz/ui/views/atlas/helpers.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  makeAtlasProps,
  makeCatalogItem,
  makeDigest,
  makeEdge,
  makeMockRpc,
  makeNavigation,
  makeNodeGetResult,
  makeNodesListResult,
  makeProseSimplifyResult,
  makeSavedDirectResult,
  makeStagedProposal,
  makeStagedResult,
  makeWikiNode,
  settle,
} from "./fixtures.js";

const CATALOG_ITEMS = [
  makeCatalogItem({
    id: "D004-spine-first-left-sidebar-surface",
    title: "D004: Spine-First Engine + Top-Level WikiWiz Sidebar",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    l0Signature:
      "[D004-spine-first-left-sidebar-surface | decision | ratified-decision] — Headless core spine paired with a full-viewport DSH left-sidebar surface. (scopes: domain:ui-architecture)",
  }),
  makeCatalogItem({
    id: "arch-dsh-plugin-contracts",
    title: "Architecture: DSH Plugin Contracts & Slot Boundaries",
    type: "architecture",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
    l0Signature:
      "[arch-dsh-plugin-contracts | architecture | active-truth | shipped] — Dual-face Host ESM and Client Lazy-CJS contracts.",
  }),
];

function buildDecisionReaderFixture() {
  const node = makeWikiNode({
    id: "D001-hybrid-git-markdown-storage",
    title: "D001: Hybrid Git-Markdown Storage",
    type: "decision",
    status: "ratified-decision",
    delivery: "shipped",
    needsReview: true,
    scopes: [
      "domain:storage-architecture",
      "surface:dsh-web-gui",
      "path:packages/dsh-plugin/**",
      "gate:verify",
    ],
    invariants: { prose_max_measure_ch: 68, require_live_check: true },
    body: [
      "# D001: Hybrid Git-Markdown Storage",
      "",
      "## Context ($\\rightarrow$ Dual Plane)",
      "",
      "In order to keep canonical truth auditable, WikiWiz builds on **human-readable** Markdown and [[D004-spine-first-left-sidebar-surface]].",
      "",
      "## Decision",
      "",
      "1. Canonical Markdown files in Git remain the single source of truth for humans and agents.",
      "2. Disposable SQLite sidecars accelerate search, staging, and telemetry without polluting Git.",
      "",
      "| Plane | Artifact |",
      "| :--- | :--- |",
      "| Canonical | `wiki/**/*.md` |",
    ].join("\n"),
    rawMarkdown: [
      "---",
      "id: D001-hybrid-git-markdown-storage",
      "type: decision",
      "status: ratified-decision",
      "---",
      "",
      "# D001: Hybrid Git-Markdown Storage",
      "",
      "## Context ($\\rightarrow$ Dual Plane)",
      "",
      "In order to keep canonical truth auditable, WikiWiz builds on **human-readable** Markdown and [[D004-spine-first-left-sidebar-surface]].",
      "",
      "## Decision",
      "",
      "1. Canonical Markdown files in Git remain the single source of truth for humans and agents.",
      "2. Disposable SQLite sidecars accelerate search, staging, and telemetry without polluting Git.",
    ].join("\n"),
  });

  const digest = makeDigest(node, {
    l0Signature:
      "[D001-hybrid-git-markdown-storage | decision | ratified-decision | shipped] — Canonical Git Markdown paired with disposable SQLite sidecars. — scopes: domain:storage-architecture",
    l1Digest: [
      "node: D001-hybrid-git-markdown-storage",
      "title: D001: Hybrid Git-Markdown Storage",
      "type: decision | status: ratified-decision | delivery: shipped",
      "owners: john",
      "scopes: domain:storage-architecture",
      "summary:",
      "# D001: Hybrid Git-Markdown Storage",
      "",
      "Concise executive summary referencing [[D004-spine-first-left-sidebar-surface]].",
    ].join("\n"),
    l0Tokens: 34,
    l1Tokens: 185,
    l2Tokens: 640,
  });

  const outboundEdges = [
    makeEdge({
      sourceId: "D001-hybrid-git-markdown-storage",
      verb: "derives-from",
      targetId: "D004-spine-first-left-sidebar-surface",
      ordinal: 0,
    }),
    makeEdge({
      sourceId: "D001-hybrid-git-markdown-storage",
      verb: "tracked-by",
      targetId: "linear://WOS-27",
      isExternalUri: true,
      ordinal: 1,
    }),
  ];

  const inboundEdges = [
    makeEdge({
      sourceId: "arch-dsh-plugin-contracts",
      verb: "constrains",
      targetId: "D001-hybrid-git-markdown-storage",
      ordinal: 0,
    }),
  ];

  return makeNodeGetResult({
    node,
    digest,
    outboundEdges,
    inboundEdges,
    governanceZone: "human-ratified",
  });
}

describe("Sprint 2 Tactile Reader & Read-Along TOC Spine (`reader.tsx`)", () => {
  it("renders a 68ch reading room with a 2-stop Full article | Key points switch above the title, Source as secondary action, and zero uppercase eyebrows", async () => {
    const fixture = buildDecisionReaderFixture();
    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(CATALOG_ITEMS),
      getNode: () => fixture,
    });

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        selectedNodeId: "D001-hybrid-git-markdown-storage",
      }),
    );
    await settle(mounted);

    // Zero uppercase eyebrow kickers above headings; 2-stop switch sits cleanly above h1
    assert.equal(mounted.findByAttr("data-atlas-eyebrow", "true"), null);
    const segmented = mounted.findByAttr("data-atlas-reader-mode-switch", "true");
    assert.ok(segmented);
    const segmentBtns = segmented.children.filter(
      (child) => typeof child !== "string" && child.type === "button",
    );
    assert.equal(segmentBtns.length, 2, "primary switch must have strictly 2 stops");
    assert.equal(mounted.textContent(segmentBtns[0]!), "Full article");
    assert.equal(mounted.textContent(segmentBtns[1]!), "Key points");

    // Source is tucked into a subtle secondary action outside the 2-stop switch
    const sourceBtn = mounted.findByAttr("data-atlas-action", "toggle-source");
    assert.ok(sourceBtn);
    assert.equal(mounted.textContent(sourceBtn), "Source");

    // Clean h1 headline + calm metadata row below
    const headline = mounted.findByAttr("data-atlas-node-title", "true");
    assert.ok(headline);
    assert.equal(headline.type, "h1");
    assert.equal(mounted.textContent(headline), "Hybrid Git-Markdown Storage");
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-code-tag", "D001")),
      "D001",
    );
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-badge", "status")),
      "Ratified",
    );
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-badge", "delivery")),
      "Shipped",
    );

    // Zero raw <pre> dump in Full article mode; GFM table and InvariantsSpecTable render cleanly
    assert.equal(mounted.findByAttr("data-atlas-raw-markdown", "true"), null);
    assert.equal(mounted.findAll((el) => el.type === "pre").length, 0);
    assert.ok(mounted.findByAttr("data-invariants-table", "true"));
    assert.ok(mounted.find((el) => el.type === "table"));

    // Secondary Source button toggles canonical Markdown source view on and back off
    sourceBtn.props.onClick();
    const rawPre = mounted.findByAttr("data-atlas-raw-markdown", "true");
    assert.ok(rawPre);
    assert.match(mounted.textContent(rawPre), /id: D001-hybrid-git-markdown-storage/);

    mounted.findByAttr("data-atlas-action", "toggle-source")!.props.onClick();
    assert.equal(mounted.findByAttr("data-atlas-raw-markdown", "true"), null);
    assert.ok(mounted.findByAttr("data-atlas-mode-content", "article"));

    mounted.unmount();
  });

  it("extracts numbered Key points and jumps back to the anchored Full article section with a 1.5s highlight pulse on Jump ↵", async () => {
    const fixture = buildDecisionReaderFixture();
    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(CATALOG_ITEMS),
      getNode: () => fixture,
    });

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        selectedNodeId: "D001-hybrid-git-markdown-storage",
      }),
    );
    await settle(mounted);

    // Switch to Key points mode
    mounted.findByAttr("data-atlas-reader-mode", "keypoints")!.props.onClick();
    assert.equal(
      mounted.findByAttr("data-atlas-reader-mode", "keypoints")?.props["aria-pressed"],
      "true",
    );

    const keyPointsView = mounted.findByAttr("data-atlas-mode-content", "keypoints");
    assert.ok(keyPointsView);
    assert.match(
      mounted.textContent(mounted.findByAttr("data-atlas-keypoints-thesis", "true")),
      /Canonical Git Markdown paired with disposable SQLite sidecars/,
    );

    const rows = mounted.findAll((el) => "data-atlas-keypoint" in el.props);
    assert.ok(rows.length >= 2, "must extract numbered takeaways from document sections");
    const secondRow = rows[1]!;
    const targetAnchor = String(secondRow.props["data-atlas-keypoint-anchor"]);
    assert.ok(targetAnchor.startsWith("sec-") || targetAnchor.startsWith("blk-"));

    const jumpBtn = mounted.findByAttr("data-atlas-keypoint-jump", targetAnchor);
    assert.ok(jumpBtn);
    assert.equal(mounted.textContent(jumpBtn), "Jump ↵");

    // Click Jump ↵ -> switches back to Full article and highlights the exact backing section
    jumpBtn.props.onClick();
    await mounted.flushEffects();

    assert.equal(
      mounted.findByAttr("data-atlas-reader-mode", "article")?.props["aria-pressed"],
      "true",
    );
    const anchoredEl = mounted.findByAttr("data-section-anchor", targetAnchor);
    assert.ok(anchoredEl, `target anchor ${targetAnchor} must exist in Full article DOM`);
    assert.match(String(anchoredEl.props.className), /ww-prose-section-highlight/);

    mounted.unmount();
  });

  it("replaces Sprint 1's 4-button Inspector with the slim Read-Along TOC spine, tabular X min left, scroll-synced active dot, and expandable Connections (N)", async () => {
    const fixture = buildDecisionReaderFixture();
    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(CATALOG_ITEMS),
      getNode: () => fixture,
    });
    const recorder = makeNavigation();
    const selected: Array<string | null> = [];

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        navigation: recorder.navigation,
        selectedNodeId: "D001-hybrid-git-markdown-storage",
        onSelectNode: (id) => selected.push(id),
      }),
    );
    await settle(mounted);

    // Sprint 1 bulky 4-button Inspector is completely retired
    assert.equal(mounted.findByAttr("data-atlas-pane", "inspector"), null);
    assert.equal(mounted.findByAttr("data-atlas-inspector-section", "actions"), null);

    // Slim Read-Along TOC spine renders On this page + tabular X min left + section dots
    const spine = mounted.findByAttr("data-atlas-pane", "toc-spine");
    assert.ok(spine);
    assert.match(mounted.textContent(spine), /On this page/);

    const minLeft = mounted.findByAttr("data-atlas-reading-time", "true");
    assert.ok(minLeft);
    assert.match(String(minLeft.props.className), /ww-tabular-nums/);
    assert.equal(mounted.textContent(minLeft), "3 min left");

    const tocItems = mounted.findAll((el) => "data-atlas-toc-item" in el.props);
    assert.equal(tocItems.length, 2);
    assert.match(mounted.textContent(tocItems[0]!), /Context \(→ Dual Plane\)/);
    assert.match(mounted.textContent(tocItems[1]!), /Decision/);
    assert.equal(tocItems[0]!.props["data-active"], "true");
    assert.equal(tocItems[1]!.props["data-active"], "false");

    const decisionAnchor = String(tocItems[1]!.props["data-atlas-toc-item"]);

    // Simulate scrolling halfway down the article: progress bar, X min left, and active heading dot sync!
    const readerPane = mounted.findByAttr("data-atlas-pane", "reader");
    assert.ok(readerPane);
    readerPane.props.onScroll({
      currentTarget: {
        scrollTop: 300,
        scrollHeight: 900,
        clientHeight: 300,
        headingOffsets: [
          { anchorId: String(tocItems[0]!.props["data-atlas-toc-item"]), top: -140 },
          { anchorId: decisionAnchor, top: 48 },
        ],
      },
    });

    assert.equal(
      mounted.findByAttr("data-atlas-toc-progress", 50)?.props["data-atlas-toc-progress"],
      50,
    );
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-reading-time", "true")),
      "2 min left",
    );
    assert.equal(
      mounted.findByAttr("data-atlas-toc-item", decisionAnchor)?.props["data-active"],
      "true",
    );

    // Scroll to bottom -> 0 min left
    mounted.findByAttr("data-atlas-pane", "reader")!.props.onScroll({
      currentTarget: {
        scrollTop: 600,
        scrollHeight: 900,
        clientHeight: 300,
      },
    });
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-reading-time", "true")),
      "0 min left",
    );

    // Compact expandable Connections (3) card starts collapsed and expands on click
    const connToggle = mounted.findByAttr("data-atlas-action", "toggle-connections");
    assert.ok(connToggle);
    assert.match(mounted.textContent(connToggle), /Connections \(3\)/);
    assert.equal(connToggle.props["aria-expanded"], false);
    assert.equal(mounted.findByAttr("data-atlas-connections-body", "true"), null);

    connToggle.props.onClick();
    const connBody = mounted.findByAttr("data-atlas-connections-body", "true");
    assert.ok(connBody);
    assert.match(mounted.textContent(connBody), /Builds on/);
    assert.match(mounted.textContent(connBody), /Tracked issue/);
    assert.match(mounted.textContent(connBody), /Linear WOS-27/);
    assert.match(mounted.textContent(connBody), /Governed by/);

    mounted.findByAttr("data-atlas-edge", "inbound")!.props.onClick();
    assert.deepEqual(selected, ["arch-dsh-plugin-contracts"]);

    // `D009` / `WOS-60`: the `Agent view` reader control is retired.
    assert.equal(
      mounted.findByAttr("data-atlas-action", "open-lens"),
      null,
      "AtlasReaderPane must not offer the retired Agent view action",
    );

    mounted.unmount();
  });

  it("opens [[wikilink]] Margin Peek card on hover intent delay and on click, preserves scroll position on Close, and navigates on Open full →", async () => {
    const fixture = buildDecisionReaderFixture();
    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(CATALOG_ITEMS),
      getNode: () => fixture,
    });
    const selected: Array<string | null> = [];

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        selectedNodeId: "D001-hybrid-git-markdown-storage",
        onSelectNode: (id) => selected.push(id),
      }),
    );
    await settle(mounted);

    // Scroll to 40% before interacting with wikilinks
    mounted.findByAttr("data-atlas-pane", "reader")!.props.onScroll({
      currentTarget: { scrollTop: 240, scrollHeight: 900, clientHeight: 300 },
    });
    assert.equal(
      mounted.findByAttr("data-atlas-pane", "reader")?.props["data-atlas-scroll-progress"],
      40,
    );

    const wikilink = mounted.findByAttr(
      "data-atlas-wikilink",
      "D004-spine-first-left-sidebar-surface",
    );
    assert.ok(wikilink);

    // 1. Short hover cancelled before intent threshold does NOT open Margin Peek
    wikilink.props.onMouseEnter();
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    wikilink.props.onMouseLeave();
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
    assert.equal(
      mounted.findByAttr("data-atlas-margin-peek", "D004-spine-first-left-sidebar-surface"),
      null,
    );

    // 2. Sustained hover past intent threshold (~180ms) opens Margin Peek
    mounted
      .findByAttr("data-atlas-wikilink", "D004-spine-first-left-sidebar-surface")!
      .props.onMouseEnter();
    await new Promise<void>((resolve) => setTimeout(resolve, 210));

    const hoverPeek = mounted.findByAttr(
      "data-atlas-margin-peek",
      "D004-spine-first-left-sidebar-surface",
    );
    assert.ok(hoverPeek);
    assert.equal(hoverPeek.props["data-pinned"], "false");
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-peek-title", "true")),
      "D004: Spine-First Engine + Top-Level WikiWiz Sidebar",
    );
    assert.match(
      mounted.textContent(mounted.findByAttr("data-atlas-peek-thesis", "true")),
      /Headless core spine paired with a full-viewport DSH left-sidebar surface/,
    );
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-badge", "peek-status")),
      "Ratified",
    );

    // 3. Clicking the wikilink pins the Margin Peek card without navigating away immediately
    mounted
      .findByAttr("data-atlas-wikilink", "D004-spine-first-left-sidebar-surface")!
      .props.onClick();
    assert.equal(selected.length, 0, "clicking wikilink opens peek rather than losing place");
    assert.equal(
      mounted.findByAttr(
        "data-atlas-margin-peek",
        "D004-spine-first-left-sidebar-surface",
      )?.props["data-pinned"],
      "true",
    );

    // 4. Closing Margin Peek preserves scroll position (40%)
    mounted.findByAttr("data-atlas-peek-close", "true")!.props.onClick();
    assert.equal(
      mounted.findByAttr("data-atlas-margin-peek", "D004-spine-first-left-sidebar-surface"),
      null,
    );
    assert.equal(
      mounted.findByAttr("data-atlas-pane", "reader")?.props["data-atlas-scroll-progress"],
      40,
      "closing Margin Peek must preserve scroll position",
    );

    // 5. Re-open and click Open full → to navigate to the target document
    mounted
      .findByAttr("data-atlas-wikilink", "D004-spine-first-left-sidebar-surface")!
      .props.onClick();
    mounted
      .findByAttr("data-atlas-peek-open", "D004-spine-first-left-sidebar-surface")!
      .props.onClick();
    assert.deepEqual(selected, ["D004-spine-first-left-sidebar-surface"]);

    mounted.unmount();
  });

  it("surfaces the floating dark Text-Selection Pill without overlapping headings, opens pre-scrolled Edit in place, and stages Rewrite simpler proposals (`D003`)", async () => {
    // 1. Verify heading-overlap geometry math directly
    const overlapPos = computeSelectionPillPosition({
      stageRect: { top: 100, bottom: 900, left: 200, right: 840 },
      headingRects: [
        { top: 220, bottom: 252, left: 200, right: 840 }, // ## Context heading
      ],
      selectionRect: { top: 260, bottom: 284, left: 220, right: 560 }, // first line beneath ## Context
      pillWidth: 336,
      pillHeight: 36,
      gap: 10,
    });
    assert.equal(overlapPos.adjustedForHeading, true);
    assert.ok(
      overlapPos.top + 36 <= 120 - 4,
      `pill bottom (${overlapPos.top + 36}) must clear heading top (120) without overlapping`,
    );

    // 2. Verify prose.simplify RPC wrapper (`WOS-39`)
    const simplifyMock = makeMockRpc({
      simplifyProse: ({ passage }) =>
        makeProseSimplifyResult({
          originalPassage: passage,
          simplifiedPassage:
            "To keep canonical truth auditable, we use Markdown because humans read it.",
          synthesisMode: "llm",
        }),
    });
    const simplifiedRes = await rewritePassageSimpler(simplifyMock.rpc, {
      passage:
        "In order to keep canonical truth auditable, we basically make use of Markdown due to the fact that humans read it.",
      nodeTitle: "D001: Hybrid Git-Markdown Storage",
    });
    assert.equal(
      simplifiedRes.simplifiedPassage,
      "To keep canonical truth auditable, we use Markdown because humans read it.",
    );
    assert.equal(simplifyMock.calls.simplifyProse.length, 1);
    assert.equal(
      simplifyMock.calls.simplifyProse[0]!.nodeTitle,
      "D001: Hybrid Git-Markdown Storage",
    );

    // 3. Drive floating selection pill inside AtlasView
    const fixture = buildDecisionReaderFixture();
    const stagedProposal = makeStagedProposal({ proposalId: "prop-simpler-9" });
    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(CATALOG_ITEMS),
      getNode: () => fixture,
      saveAtlasNode: () => makeStagedResult(stagedProposal),
    });

    const originalGetSelection = globalThis.getSelection;
    let mockSelectedText =
      "In order to keep canonical truth auditable, WikiWiz builds on human-readable Markdown";
    (globalThis as { getSelection?: unknown }).getSelection = () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => mockSelectedText,
      getRangeAt: () => ({
        getBoundingClientRect: () => ({
          top: 260,
          bottom: 282,
          left: 120,
          right: 460,
          width: 340,
          height: 22,
        }),
      }),
    });

    try {
      const mounted = mountTestComponent(
        AtlasView,
        makeAtlasProps({
          rpc: mock.rpc,
          selectedNodeId: "D001-hybrid-git-markdown-storage",
        }),
      );
      await settle(mounted);

      // Trigger selection sync on prose host
      const proseHost = mounted.findByAttr("data-atlas-prose-host", "true");
      assert.ok(proseHost);
      proseHost.props.onMouseUp();

      const pill = mounted.findByAttr("data-atlas-selection-pill", "true");
      assert.ok(pill, "floating dark selection pill must appear for non-empty prose selection");
      assert.match(mounted.textContent(pill), /✦ Rewrite simpler/);
      assert.match(mounted.textContent(pill), /Edit in place/);
      assert.match(mounted.textContent(pill), /Copy quote/);

      // Copy quote updates confirmation label ONLY when clipboard write actually succeeds
      const copiedQuotes: string[] = [];
      const origNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      Object.defineProperty(globalThis, "navigator", {
        value: {
          clipboard: {
            writeText: async (text: string) => {
              copiedQuotes.push(text);
            },
          },
        },
        configurable: true,
        writable: true,
      });
      try {
        mounted.findByAttr("data-atlas-selection-action", "copy-quote")!.props.onClick();
        await settle(mounted);
      } finally {
        if (origNavDescriptor) {
          Object.defineProperty(globalThis, "navigator", origNavDescriptor);
        } else {
          delete (globalThis as Record<string, unknown>).navigator;
        }
      }
      assert.equal(copiedQuotes.length, 1);
      assert.match(copiedQuotes[0] ?? "", /human-readable Markdown/);
      assert.equal(
        mounted.findByAttr("data-atlas-selection-action", "copy-quote")?.props[
          "data-atlas-selection-copied"
        ],
        "true",
      );
      assert.match(
        mounted.textContent(mounted.findByAttr("data-atlas-selection-pill", "true")),
        /Copied quote/,
      );

      // Click ✦ Rewrite simpler -> calls `prose.simplify` RPC and opens Conciseness Draft card
      mounted.findByAttr("data-atlas-selection-action", "rewrite-simpler")!.props.onClick();
      assert.equal(mounted.findByAttr("data-atlas-selection-pill", "true"), null);
      await settle(mounted);

      const rewriteCard = mounted.findByAttr("data-atlas-rewrite-draft", "true");
      assert.ok(rewriteCard);
      assert.equal(rewriteCard.props["data-atlas-rewrite-requires-staging"], "true");
      const candidateTextarea = mounted.findByAttr("data-atlas-rewrite-field", "candidate");
      assert.ok(candidateTextarea);
      assert.match(
        String(candidateTextarea.props.value),
        /^To keep canonical truth auditable, WikiWiz builds on human-readable Markdown/,
      );

      // Submit conciseness proposal -> stages via D003 (`mode: "stage-proposal"`)
      mounted.findByAttr("data-atlas-rewrite-action", "submit")!.props.onClick();
      await settle(mounted);

      assert.equal(mock.calls.saveAtlasNode.length, 1);
      assert.equal(mock.calls.saveAtlasNode[0]!.mode, "stage-proposal");
      assert.match(
        mock.calls.saveAtlasNode[0]!.rawMarkdown,
        /To keep canonical truth auditable, WikiWiz builds on human-readable Markdown/,
      );
      const receipt = mounted.findByAttr("data-atlas-rewrite-outcome", "staged-proposal");
      assert.ok(receipt);
      assert.match(mounted.textContent(receipt), /prop-simpler-9/);

      mounted.findByAttr("data-atlas-rewrite-action", "dismiss")!.props.onClick();
      assert.equal(mounted.findByAttr("data-atlas-rewrite-draft", "true"), null);

      // Re-select passage and click Edit in place -> opens governed editor pre-scrolled to passage line!
      mockSelectedText = "Disposable SQLite sidecars accelerate search";
      mounted.findByAttr("data-atlas-prose-host", "true")!.props.onMouseUp();
      mounted.findByAttr("data-atlas-selection-action", "edit-in-place")!.props.onClick();

      const editor = mounted.findByAttr("data-atlas-editor", "true");
      assert.ok(editor);
      assert.equal(editor.props["data-atlas-editor-requires-staging"], "false");
      assert.equal(
        editor.props["data-atlas-editor-focus-passage"],
        "Disposable SQLite sidecars accelerate search",
      );
      assert.equal(
        Number(editor.props["data-atlas-editor-focus-line"]) >= 14,
        true,
        "editor must locate and focus the exact Markdown line of the selected passage",
      );

      mounted.unmount();
    } finally {
      (globalThis as { getSelection?: unknown }).getSelection = originalGetSelection;
    }
  });

  it("mounts renderInlineProposals inside both AtlasView and AtlasReaderPane (including net-new create-node targets)", async () => {
    const fixture = buildDecisionReaderFixture();
    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(CATALOG_ITEMS),
      getNode: ({ nodeId }) =>
        nodeId === "spec-net-new-draft"
          ? makeNodeGetResult({ node: null })
          : fixture,
    });

    // 1. Existing document mounts inline proposal hunk right below article header
    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        selectedNodeId: "D001-hybrid-git-markdown-storage",
        renderInlineProposals: (node) =>
          React.createElement(
            "div",
            { "data-test-inline-hunk": node.id },
            `Pending diff for ${node.id}`,
          ),
      }),
    );
    await settle(mounted);

    const hunk = mounted.findByAttr(
      "data-test-inline-hunk",
      "D001-hybrid-git-markdown-storage",
    );
    assert.ok(hunk);
    assert.equal(
      mounted.textContent(hunk),
      "Pending diff for D001-hybrid-git-markdown-storage",
    );
    mounted.unmount();

    // 2. Standalone AtlasReaderPane renders net-new create-node proposal draft when node is not yet on main
    const mountedDraft = mountTestComponent(AtlasReaderPane, {
      rpc: mock.rpc,
      scope: { mode: "unified-wizos", workspaceSummary: null },
      selectedNodeId: "spec-net-new-draft",
      onSelectNode: () => {},
      renderInlineProposals: (node) =>
        React.createElement(
          "div",
          { "data-test-inline-hunk": node.id },
          `Approve doc: ${node.title}`,
        ),
    });
    await settle(mountedDraft);

    const newDraftHunk = mountedDraft.findByAttr(
      "data-test-inline-hunk",
      "spec-net-new-draft",
    );
    assert.ok(newDraftHunk);
    assert.match(mountedDraft.textContent(newDraftHunk), /Approve doc/);
    mountedDraft.unmount();
  });

  it("omits DeliveryBadge when unset and renders SupersessionBanner and GuardrailBanner cleanly", async () => {
    const oldDecision = makeWikiNode({
      id: "D000-legacy-storage",
      title: "D000: Legacy JSON Blob Storage",
      type: "decision",
      status: "superseded",
      invariants: {},
      body: "# D000: Legacy JSON Blob Storage\n\nHistorical context.\n",
    });
    const inboundEdges = [
      makeEdge({
        sourceId: "D004-spine-first-left-sidebar-surface",
        verb: "supersedes",
        targetId: "D000-legacy-storage",
      }),
    ];
    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(CATALOG_ITEMS),
      getNode: () => makeNodeGetResult({ node: oldDecision, inboundEdges }),
    });
    const selected: Array<string | null> = [];

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        selectedNodeId: "D000-legacy-storage",
        onSelectNode: (id) => selected.push(id),
      }),
    );
    await settle(mounted);

    assert.equal(mounted.findByAttr("data-atlas-badge", "delivery"), null);
    const banner = mounted.findByAttr("data-callout", "superseded");
    assert.ok(banner);
    assert.match(
      mounted.textContent(banner),
      /D004: Spine-First Engine \+ Top-Level WikiWiz Sidebar/,
    );

    // Direct Rewrite simpler on autonomous exploratory note saves with auto-governed mode
    const noteNode = makeWikiNode({
      id: "note-scratch",
      title: "Scratch note",
      type: "note",
      status: "exploratory",
      rawMarkdown: "---\nid: note-scratch\ntype: note\nstatus: exploratory\n---\n\n# Scratch note\n\nIn order to move fast, we utilize clean tests.\n",
      body: "# Scratch note\n\nIn order to move fast, we utilize clean tests.\n",
    });
    const noteMock = makeMockRpc({
      getNode: () => makeNodeGetResult({ node: noteNode }),
      saveAtlasNode: () => makeSavedDirectResult(noteNode),
    });
    const origSel = globalThis.getSelection;
    (globalThis as { getSelection?: unknown }).getSelection = () => ({
      isCollapsed: false,
      rangeCount: 0,
      toString: () => "In order to move fast, we utilize clean tests.",
    });
    try {
      const noteMounted = mountTestComponent(
        AtlasView,
        makeAtlasProps({ rpc: noteMock.rpc, selectedNodeId: "note-scratch" }),
      );
      await settle(noteMounted);
      noteMounted.findByAttr("data-atlas-prose-host", "true")!.props.onMouseUp();
      noteMounted.findByAttr("data-atlas-selection-action", "rewrite-simpler")!.props.onClick();
      await settle(noteMounted);
      assert.equal(
        noteMounted.findByAttr("data-atlas-rewrite-draft", "true")?.props[
          "data-atlas-rewrite-requires-staging"
        ],
        "false",
      );
      noteMounted.findByAttr("data-atlas-rewrite-action", "submit")!.props.onClick();
      await settle(noteMounted);
      assert.equal(noteMock.calls.saveAtlasNode[0]!.mode, "auto-governed");
      assert.match(
        noteMock.calls.saveAtlasNode[0]!.rawMarkdown,
        /To move fast, we use clean tests\./,
      );
      noteMounted.unmount();
    } finally {
      (globalThis as { getSelection?: unknown }).getSelection = origSel;
    }

    mounted.unmount();
  });
});
