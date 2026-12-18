/**
 * Tactile Reader Left Chapter Tree (`catalog.tsx`) suites (`WOS-22`, updated in `WOS-27`):
 * - Sprint 2 sentence-case `WIKIWIZ_SPINE_CHAPTERS` (*Foundations*, *Live systems*, *Decisions*,
 *   *Guardrails*, *Future direction*, *Working notes*) & collapsible headers
 * - Dark-Cockpit signal discipline: settled `active-truth` / `ratified-decision` + `shipped` rows
 *   wear zero status/delivery badges, while non-baseline rows show subtle status labels
 * - `hideCatalogPane={true}` omits the left catalog pane cleanly when `WikiWizSpine` is mounted
 * - Auto-selection of workspace `vision` node, search, filters, and scope mode sync
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AtlasView } from "@wikiwiz/ui/views/atlas";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  makeAtlasProps,
  makeCatalogItem,
  makeMockRpc,
  makeNodeGetResult,
  makeNodesListResult,
  makeWikiNode,
  settle,
} from "./fixtures.js";

describe("Tactile Reader sentence-case chapter tree (`catalog.tsx`)", () => {
  it("groups documents into sentence-case WIKIWIZ_SPINE_CHAPTERS with Dark-Cockpit signal discipline and zero raw slugs", async () => {
    const items = [
      makeCatalogItem({
        id: "note-alpha",
        title: "Exploratory Note: Alpha field observation",
        type: "note",
        status: "exploratory",
        inherited: true,
        needsReview: true,
      }),
      makeCatalogItem({
        id: "D001-hybrid-git-markdown-storage",
        title: "D001: Hybrid Split-Plane Storage",
        type: "decision",
        layer: "choices",
        status: "ratified-decision",
        governanceZone: "human-ratified",
      }),
      makeCatalogItem({
        id: "spec-sqlite-ddl-v1",
        title: "Spec: Disposable SQLite Sidecar Schemas",
        type: "spec",
        layer: "what-and-how",
        status: "active-truth",
        delivery: "shipped",
        governanceZone: "human-ratified",
      }),
      makeCatalogItem({
        id: "spec-tactile-reader",
        title: "Spec: Tactile Reading Room",
        type: "spec",
        layer: "what-and-how",
        status: "active-truth",
        delivery: "in-progress",
        governanceZone: "human-ratified",
      }),
      makeCatalogItem({
        id: "landmine-lazy-cjs",
        title: "Landmine: Browser Lazy-CJS Bundle Rule",
        type: "landmine",
        layer: "what-and-how",
        status: "active-truth",
        governanceZone: "human-ratified",
      }),
      makeCatalogItem({
        id: "vision-wikiwiz",
        title: "Vision: Shared Epistemic Memory for WizOS",
        type: "vision",
        layer: "why",
        status: "active-truth",
        governanceZone: "human-ratified",
      }),
    ];

    const visionNode = makeWikiNode({
      id: "vision-wikiwiz",
      title: "Vision: Shared Epistemic Memory for WizOS",
      type: "vision",
      status: "active-truth",
      body: "# Shared Epistemic Memory for WizOS\n\nCalm organizational memory.\n",
    });

    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(items),
      getNode: ({ nodeId }) =>
        makeNodeGetResult({
          node: makeWikiNode({
            id: nodeId,
            title: visionNode.title,
            type: "vision",
            status: "active-truth",
          }),
        }),
    });
    const selected: Array<string | null> = [];

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        scope: {
          mode: "workspace",
          workspacePath: "/tmp/wizos/explore",
          workspaceSummary: null,
        },
        selectedNodeId: "D001-hybrid-git-markdown-storage",
        onSelectNode: (nodeId) => selected.push(nodeId),
      }),
    );

    await settle(mounted);

    assert.equal(mock.calls.listNodes.length, 1);
    assert.deepEqual(mock.calls.listNodes[0], {
      scopeMode: "workspace",
      workspacePath: "/tmp/wizos/explore",
      limit: 100,
    });

    // All populated sentence-case chapters render in reading priority order
    const groupButtons = mounted.findAll((el) => "data-atlas-causal-group" in el.props);
    assert.deepEqual(
      groupButtons.map((el) => el.props["data-atlas-causal-group"]),
      ["why-we-build", "live-systems", "decisions", "guardrails", "working-notes"],
    );
    assert.match(mounted.textContent(groupButtons[0]), /Foundations/);
    assert.match(mounted.textContent(groupButtons[1]), /Live systems/);
    assert.match(mounted.textContent(groupButtons[2]), /Decisions/);
    assert.match(mounted.textContent(groupButtons[3]), /Guardrails/);
    assert.match(mounted.textContent(groupButtons[4]), /Working notes/);

    // Clean human titles without redundant prefixes or raw kebab-case slugs
    const decisionItem = mounted.findByAttr(
      "data-atlas-catalog-item",
      "D001-hybrid-git-markdown-storage",
    );
    assert.ok(decisionItem);
    assert.equal(decisionItem.props["aria-pressed"], "true");
    const decisionText = mounted.textContent(decisionItem);
    assert.match(decisionText, /D001/);
    assert.match(decisionText, /Hybrid Split-Plane Storage/);
    assert.equal(
      decisionText.includes("D001-hybrid-git-markdown-storage"),
      false,
      "tree items must never print raw file slugs",
    );

    // Dark-Cockpit signal discipline: settled active-truth + shipped spec wears ZERO status/delivery noise
    const settledSpec = mounted.findByAttr("data-atlas-catalog-item", "spec-sqlite-ddl-v1");
    assert.ok(settledSpec);
    const settledText = mounted.textContent(settledSpec);
    assert.equal(settledText, "Disposable SQLite Sidecar Schemas");
    assert.equal(settledText.includes("Shipped"), false);
    assert.equal(settledText.includes("Active truth"), false);

    // Non-baseline in-progress spec displays subtle "In progress" label
    const inProgressSpec = mounted.findByAttr("data-atlas-catalog-item", "spec-tactile-reader");
    assert.ok(inProgressSpec);
    assert.match(mounted.textContent(inProgressSpec), /In progress/);

    const alpha = mounted.findByAttr("data-atlas-catalog-item", "note-alpha");
    assert.ok(alpha);
    assert.match(mounted.textContent(alpha), /Alpha field observation/);
    assert.match(mounted.textContent(alpha), /Shared/);
    assert.match(mounted.textContent(alpha), /Needs review/);

    const totalCount = mounted.findByAttr("data-atlas-total-count", "6");
    assert.ok(totalCount);
    assert.match(mounted.textContent(totalCount), /6 documents/);

    // Collapsing a chapter hides its items cleanly; clicking again re-expands
    const notesToggle = mounted.findByAttr("data-atlas-causal-group", "working-notes");
    assert.ok(notesToggle);
    assert.equal(notesToggle.props["aria-expanded"], true);
    notesToggle.props.onClick();
    assert.equal(mounted.findByAttr("data-atlas-catalog-item", "note-alpha"), null);
    mounted.findByAttr("data-atlas-causal-group", "working-notes")!.props.onClick();
    assert.ok(mounted.findByAttr("data-atlas-catalog-item", "note-alpha"));

    mounted.findByAttr("data-atlas-catalog-item", "note-alpha")!.props.onClick();
    assert.deepEqual(selected, ["note-alpha"]);

    mounted.unmount();
  });

  it("hides the legacy left catalog column cleanly when hideCatalogPane is true (`WOS-31` shell integration)", async () => {
    const items = [
      makeCatalogItem({
        id: "vision-wikiwiz",
        title: "Vision: Calm Organizational Memory",
        type: "vision",
        layer: "why",
        status: "active-truth",
      }),
    ];
    const visionNode = makeWikiNode({
      id: "vision-wikiwiz",
      title: "Vision: Calm Organizational Memory",
      type: "vision",
      status: "active-truth",
      body: "# Vision: Calm Organizational Memory\n\nNorth star thesis.\n",
    });

    const mock = makeMockRpc({
      getNode: () => makeNodeGetResult({ node: visionNode }),
    });

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        catalogItems: items,
        hideCatalogPane: true,
        selectedNodeId: "vision-wikiwiz",
      }),
    );

    await settle(mounted);

    assert.equal(mounted.findByAttr("data-atlas-pane", "catalog"), null);
    assert.equal(mock.calls.listNodes.length, 0, "reuses shell catalogItems without extra listNodes RPC");
    const layout = mounted.find((el) => el.props.className === "ww-atlas-layout");
    assert.equal(layout?.props["data-catalog"], "hidden");
    assert.ok(mounted.findByAttr("data-atlas-pane", "reader"));
    assert.ok(mounted.findByAttr("data-atlas-pane", "toc-spine"));

    mounted.unmount();
  });

  it("auto-selects the workspace vision node when selectedNodeId is null so reader never opens empty", async () => {
    const items = [
      makeCatalogItem({
        id: "note-draft",
        title: "Scratch note",
        type: "note",
        status: "exploratory",
      }),
      makeCatalogItem({
        id: "vision-wikiwiz",
        title: "Vision: Calm Organizational Memory",
        type: "vision",
        layer: "why",
        status: "active-truth",
      }),
    ];
    const visionNode = makeWikiNode({
      id: "vision-wikiwiz",
      title: "Vision: Calm Organizational Memory",
      type: "vision",
      status: "active-truth",
      body: "# Vision: Calm Organizational Memory\n\nNorth star thesis.\n",
    });

    const mock = makeMockRpc({
      listNodes: () => makeNodesListResult(items),
      getNode: ({ nodeId }) => {
        assert.equal(nodeId, "vision-wikiwiz");
        return makeNodeGetResult({ node: visionNode });
      },
    });
    const selected: Array<string | null> = [];

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        selectedNodeId: null,
        onSelectNode: (nodeId) => selected.push(nodeId),
      }),
    );

    await settle(mounted);

    assert.deepEqual(selected, ["vision-wikiwiz"]);
    const readerTitle = mounted.findByAttr("data-atlas-node-title", "true");
    assert.ok(readerTitle);
    assert.equal(mounted.textContent(readerTitle), "Calm Organizational Memory");
    assert.equal(mounted.findByAttr("data-atlas-reader-state", "idle"), null);

    mounted.unmount();
  });

  it("re-queries nodes.list for query, type, status, and delivery filters and supports Clear filters", async () => {
    const mock = makeMockRpc({ listNodes: () => makeNodesListResult() });
    const mounted = mountTestComponent(AtlasView, makeAtlasProps({ rpc: mock.rpc }));
    await settle(mounted);

    assert.deepEqual(mock.calls.listNodes[0], {
      scopeMode: "unified-wizos",
      limit: 100,
    });

    const queryInput = mounted.findByAttr("data-atlas-filter", "query");
    assert.ok(queryInput);
    queryInput.props.onChange({ currentTarget: { value: "  governance  " } });
    await settle(mounted);
    assert.equal(mock.calls.listNodes.at(-1)?.query, "governance");

    const typeWrap = mounted.findByAttr("data-atlas-filter", "type");
    assert.ok(typeWrap);
    const triggers = mounted.findAll((el) => el.props["data-ww-dropdown-trigger"] === "true");
    assert.equal(triggers.length, 3, "AtlasCatalogPane renders 3 CustomDropdown filter triggers");
    triggers[0]!.props.onClick();
    await settle(mounted);
    const typeMenu = mounted.findByAttr("data-ww-dropdown-menu", "true");
    assert.ok(typeMenu);
    assert.match(mounted.textContent(typeMenu), /Specification/);
    assert.equal(mounted.textContent(typeMenu).includes("killed-approach"), false);
    const specOption = mounted.findByAttr("data-ww-dropdown-option", "spec");
    assert.ok(specOption);
    specOption.props.onClick();
    await settle(mounted);
    assert.deepEqual(mock.calls.listNodes.at(-1)?.types, ["spec"]);

    const triggersAfterType = mounted.findAll((el) => el.props["data-ww-dropdown-trigger"] === "true");
    triggersAfterType[1]!.props.onClick();
    await settle(mounted);
    const activeTruthOption = mounted.findByAttr("data-ww-dropdown-option", "active-truth");
    assert.ok(activeTruthOption);
    activeTruthOption.props.onClick();
    await settle(mounted);
    assert.deepEqual(mock.calls.listNodes.at(-1)?.statuses, ["active-truth"]);

    const triggersAfterStatus = mounted.findAll((el) => el.props["data-ww-dropdown-trigger"] === "true");
    triggersAfterStatus[2]!.props.onClick();
    await settle(mounted);
    const shippedOption = mounted.findByAttr("data-ww-dropdown-option", "shipped");
    assert.ok(shippedOption);
    shippedOption.props.onClick();
    await settle(mounted);
    const latest = mock.calls.listNodes.at(-1);
    assert.equal(latest?.query, "governance");
    assert.deepEqual(latest?.types, ["spec"]);
    assert.deepEqual(latest?.statuses, ["active-truth"]);
    assert.deepEqual(latest?.deliveries, ["shipped"]);

    const clearBtn = mounted.findByAttr("data-atlas-action", "clear-filters");
    assert.ok(clearBtn);
    clearBtn.props.onClick();
    await settle(mounted);

    const afterClear = mock.calls.listNodes.at(-1);
    assert.deepEqual(afterClear, {
      scopeMode: "unified-wizos",
      limit: 100,
    });

    mounted.unmount();
  });

  it("tracks scope mode changes from unified-wizos to a workspace vault", async () => {
    const mock = makeMockRpc({ listNodes: () => makeNodesListResult() });
    const props = makeAtlasProps({ rpc: mock.rpc });
    const mounted = mountTestComponent(AtlasView, props);
    await settle(mounted);

    assert.equal(mock.calls.listNodes.at(-1)?.scopeMode, "unified-wizos");
    const scopePill = mounted.findByAttr("data-atlas-scope-mode", "unified-wizos");
    assert.ok(scopePill);
    assert.match(mounted.textContent(scopePill), /Shared \+ this project/i);

    mounted.rerender({
      ...props,
      scope: {
        mode: "workspace",
        workspacePath: "/tmp/wizos/explore",
        workspaceSummary: null,
      },
    });
    await settle(mounted);

    assert.equal(mock.calls.listNodes.at(-1)?.scopeMode, "workspace");
    assert.equal(mock.calls.listNodes.at(-1)?.workspacePath, "/tmp/wizos/explore");
    const workspacePill = mounted.findByAttr("data-atlas-scope-mode", "workspace");
    assert.ok(workspacePill);
    assert.match(mounted.textContent(workspacePill), /This project/i);

    mounted.unmount();
  });
});
