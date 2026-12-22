/**
 * Atlas `WysiwygEditor` integration suites (`D006`, `WOS-38`).
 *
 * Covers the human authoring path end to end inside `AtlasEditorPane`:
 * - structured properties header is mounted by default with **zero** raw `---` YAML visible
 * - `Markdown source` toggle reveals the raw document only on demand
 * - visual block editing, inline formatting (`⌘B`), `/` block menu, `[[` wikilink picker,
 *   and GFM table row/column editing all serialize back to clean canonical Markdown
 * - `D003` governance still routes `exploratory` direct writes vs. staged proposals
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MountedTestTree } from "../../helpers/vnode-harness.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import { AtlasView } from "@wikiwiz/ui/views/atlas";
import type {
  WikiWebAtlasViewProps,
  WikiWizRpcClient,
} from "../../../src/contracts/views.js";
import type { NodeCatalogItem } from "../../../src/contracts/rpc.js";
import type { WikiNode } from "@wikiwiz/core/contracts/ontology.js";
import {
  makeAtlasProps,
  makeCatalogItem,
  makeMockRpc,
  makeNavigation,
  makeNodeGetResult,
  makeNodesListResult,
  makeSavedDirectResult,
  makeStagedResult,
  makeWikiNode,
  settle,
} from "./fixtures.js";

const DECISION_RAW_MARKDOWN = [
  "---",
  "id: D004-spine-first-left-sidebar-surface",
  "type: decision",
  "status: ratified-decision",
  "owners: [john]",
  "scopes:",
  "  - domain:ui-architecture",
  "  - path:packages/dsh-plugin/**",
  "invariants:",
  "  spine_width_px: 234",
  "  canvas_modes: [read, flow]",
  "links:",
  "  derives-from:",
  "    - principles-core-philosophy",
  "  tracked-by:",
  "    - linear://WOS-38",
  "---",
  "",
  "# D004: Spine-First Left Sidebar Surface",
  "",
  "WikiWiz mounts inside the top-level DSH left sidebar and links [[D001-hybrid-git-markdown-storage]].",
  "",
  "## Context",
  "",
  "- first claim",
  "- second claim",
  "",
  "| Key | Value |",
  "| :--- | :--- |",
  "| Mode | **Read** |",
  "",
].join("\n");

function makeDecisionNode(overrides: Partial<WikiNode> = {}): WikiNode {
  return makeWikiNode({
    id: "D004-spine-first-left-sidebar-surface",
    title: "D004: Spine-First Left Sidebar Surface",
    type: "decision",
    status: "ratified-decision",
    owners: ["john"],
    scopes: ["domain:ui-architecture", "path:packages/dsh-plugin/**"],
    invariants: { spine_width_px: 234, canvas_modes: ["read", "flow"] },
    links: { "derives-from": ["principles-core-philosophy"] },
    rawMarkdown: DECISION_RAW_MARKDOWN,
    provenance: {
      workspaceId: "wikiwiz",
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: "6f110ea111111111111111111111111111111111",
      blobSha: null,
      contentSha256: "base-content-sha-d004",
      relativePath: "wiki/decisions/D004-spine-first-left-sidebar-surface.md",
    },
    ...overrides,
  });
}

const CATALOG_ITEMS: readonly NodeCatalogItem[] = [
  makeCatalogItem({
    id: "D001-hybrid-git-markdown-storage",
    title: "D001: Hybrid Split-Plane Storage",
    navTitle: "D001 · Git storage",
    type: "decision",
    status: "ratified-decision",
  }),
  makeCatalogItem({
    id: "spec-human-ui-and-reading-ergonomics",
    title: "Human UI and reading ergonomics",
    navTitle: "Reading ergonomics",
    type: "spec",
    status: "active-truth",
    topic: "DSH plugin & UI",
  }),
];

interface EditorHarness {
  readonly mock: ReturnType<typeof makeMockRpc>;
  readonly mounted: MountedTestTree<WikiWebAtlasViewProps>;
}

async function mountEditorFor(
  node: WikiNode,
  saveResult: ReturnType<typeof makeStagedResult> | ReturnType<typeof makeSavedDirectResult>,
): Promise<EditorHarness> {
  const mock = makeMockRpc({
    listNodes: () => makeNodesListResult([...CATALOG_ITEMS]),
    getNode: () => makeNodeGetResult({ node, digest: null }),
    saveAtlasNode: () => saveResult,
  });
  const recorder = makeNavigation();
  const mounted = mountTestComponent(
    AtlasView,
    makeAtlasProps({
      rpc: mock.rpc as unknown as WikiWizRpcClient,
      navigation: recorder.navigation,
      selectedNodeId: node.id,
    }),
  );
  await settle(mounted);
  const editButton = mounted.findByAttr("data-atlas-action", "edit-node");
  assert.ok(editButton, "expected the Edit action on the reader");
  editButton.props.onClick();
  await settle(mounted);
  return { mock, mounted };
}

function findByPrefix(
  mounted: MountedTestTree<WikiWebAtlasViewProps>,
  attr: string,
  prefix: string,
) {
  return mounted.find((element) =>
    String(element.props[attr] ?? "").startsWith(prefix),
  );
}

function typeIntoUnit(
  mounted: MountedTestTree<WikiWebAtlasViewProps>,
  prefix: string,
  value: string,
  selection?: { readonly start: number; readonly end: number },
): void {
  const input = findByPrefix(mounted, "data-wysiwyg-input", prefix);
  assert.ok(input, `expected an inline editor for ${prefix}`);
  input.props.onChange({
    currentTarget: {
      value,
      selectionStart: selection?.start ?? value.length,
      selectionEnd: selection?.end ?? value.length,
    },
  });
}

async function save(mounted: MountedTestTree<WikiWebAtlasViewProps>): Promise<void> {
  const button = mounted.findByAttr("data-atlas-save", "default");
  assert.ok(button);
  button.props.onClick();
  await settle(mounted);
}

describe("AtlasEditorPane mounts the Markdown-Backed WYSIWYG editor (`D006`)", () => {
  it("shows structured properties and visual blocks with zero raw YAML by default", async () => {
    const { mounted } = await mountEditorFor(makeDecisionNode(), makeStagedResult());

    assert.ok(mounted.findByAttr("data-wysiwyg-properties", "true"));
    assert.equal(
      mounted.findByAttr("data-wysiwyg-field", "title")?.props.value,
      "D004: Spine-First Left Sidebar Surface",
    );
    assert.ok(mounted.findByAttr("data-wysiwyg-field", "navTitle"));
    assert.ok(mounted.findByAttr("data-wysiwyg-field", "topic"));
    const typeTrigger = mounted.find(
      (element) =>
        element.props["data-ww-dropdown-trigger"] === "true" &&
        element.props["aria-label"] === "Document type",
    );
    assert.ok(typeTrigger);
    assert.match(mounted.textContent(typeTrigger), /Decision/);
    const statusTrigger = mounted.find(
      (element) =>
        element.props["data-ww-dropdown-trigger"] === "true" &&
        element.props["aria-label"] === "Trust status",
    );
    assert.ok(statusTrigger);
    assert.match(mounted.textContent(statusTrigger), /Ratified/);
    // Scopes render as removable chips, not raw YAML lines.
    assert.ok(mounted.findByAttr("data-wysiwyg-scope-chip", "domain:ui-architecture"));
    assert.ok(mounted.findByAttr("data-wysiwyg-scope-chip", "path:packages/dsh-plugin/**"));

    // Visual blocks render as formatted prose with a human-titled wikilink pill.
    const blocks = mounted.findByAttr("data-wysiwyg-blocks", "true");
    assert.ok(blocks);
    assert.ok(mounted.findByAttr("data-wysiwyg-wikilink", "D001-hybrid-git-markdown-storage"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "heading"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "bullet-list"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "table"));

    // The raw Markdown pane stays closed (and hidden) until the author asks for it.
    assert.equal(
      mounted.findByAttr("data-atlas-editor", "true")?.props["data-atlas-editor-source"],
      "closed",
    );
    assert.equal(
      mounted.findByAttr("data-atlas-editor-source-pane", "closed")?.props.hidden,
      true,
    );

    // No raw frontmatter fence or YAML key leaks into the visible editor chrome.
    const visibleText = mounted.textContent(mounted.findByAttr("data-wysiwyg-properties", "true"));
    assert.equal(visibleText.includes("---"), false);
    assert.equal(visibleText.includes("invariants:"), false);
    assert.equal(visibleText.includes("links:"), false);

    mounted.unmount();
  });

  it("collapses properties by default behind a 1-line summary strip and expands all fields in one unified drawer (WOS-198)", async () => {
    const { mounted } = await mountEditorFor(
      makeDecisionNode({
        type: "spec",
        status: "active-truth",
        topic: "API Core",
        scopes: ["domain:orbit", "path:src/**"],
        rawMarkdown: DECISION_RAW_MARKDOWN.replace(
          "status: ratified-decision",
          "status: active-truth\ntopic: API Core",
        ),
      }),
      makeStagedResult(),
    );

    const toggle = mounted.findByAttr("data-wysiwyg-properties-toggle", "true");
    assert.ok(toggle, "expected Edit properties toggle");
    assert.equal(toggle.props["aria-expanded"], "false");
    assert.match(mounted.textContent(toggle), /Edit properties/);

    const summary = mounted.findByAttr("data-wysiwyg-properties-summary", "true");
    assert.ok(summary, "expected 1-line metadata summary strip");
    assert.match(mounted.textContent(summary), /Specification · Active truth · API Core · 2 scopes/);

    const drawerClosed = mounted.findByAttr("data-wysiwyg-properties-drawer", "closed");
    assert.ok(drawerClosed, "expected properties drawer to start collapsed");
    assert.equal(drawerClosed.props.hidden, true);

    // No duplicate status pill in editor header and no mismatched "Working notes save directly..." copy.
    const header = mounted.find((el) => el.props.className === "ww-atlas-editor-head");
    assert.ok(header);
    assert.equal(mounted.textContent(header).includes("Active truth"), false);
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-editor", "true")).includes("Working notes save directly"),
      false,
    );

    // Rationale input lives inside the save footer alongside the primary save CTA.
    const footer = mounted.find((el) => el.props.className === "ww-atlas-editor-footer");
    assert.ok(footer);
    assert.ok(
      mounted.findByAttr("data-atlas-editor-field", "rationale"),
      "expected rationale input inside the save footer",
    );
    const footerChildren = JSON.stringify(footer);
    assert.match(footerChildren, /"data-atlas-editor-field":"rationale"/);
    assert.match(footerChildren, /"data-atlas-save":"default"/);

    // Expand the unified drawer: all metadata + identity fields are inside one drawer.
    toggle.props.onClick();
    await settle(mounted);
    assert.equal(
      mounted.findByAttr("data-wysiwyg-properties-toggle", "true")?.props["aria-expanded"],
      "true",
    );
    const drawerOpen = mounted.findByAttr("data-wysiwyg-properties-drawer", "open");
    assert.ok(drawerOpen, "expected properties drawer to open after click");
    assert.equal(drawerOpen.props.hidden, false);
    const drawerJson = JSON.stringify(drawerOpen);
    for (const marker of [
      "candidateNodeType",
      "candidateEpistemicStatus",
      "delivery",
      "topic",
      "navTitle",
      "scopes",
      "nodeId",
      "targetRelativePath",
    ]) {
      assert.match(drawerJson, new RegExp(marker), `expected ${marker} inside unified drawer`);
    }

    // Zero native <select> elements anywhere in the editor.
    assert.equal(mounted.find((el) => el.type === "select"), null);

    // Clicking again collapses it back down.
    mounted.findByAttr("data-wysiwyg-properties-toggle", "true")?.props.onClick();
    await settle(mounted);
    assert.equal(
      mounted.findByAttr("data-wysiwyg-properties-drawer", "closed")?.props.hidden,
      true,
    );

    mounted.unmount();
  });

  it("auto-expands the properties drawer when validation fails on missing Document ID (WOS-198)", async () => {
    const node = makeWikiNode({ id: "note-atlas", type: "note", status: "exploratory" });
    const { mock, mounted } = await mountEditorFor(node, makeSavedDirectResult(node));

    assert.equal(
      mounted.findByAttr("data-wysiwyg-properties-drawer", "closed")?.props.hidden,
      true,
    );

    mounted
      .findByAttr("data-atlas-editor-field", "nodeId")
      ?.props.onChange({ currentTarget: { value: "   " } });
    await save(mounted);

    assert.equal(mock.calls.saveAtlasNode.length, 0);
    assert.ok(mounted.findByAttr("data-atlas-alert", "save"));
    assert.equal(
      mounted.findByAttr("data-wysiwyg-properties-drawer", "open")?.props.hidden,
      false,
    );

    mounted.unmount();
  });

  it("reveals the raw Markdown source only through the secondary toggle", async () => {
    const { mounted } = await mountEditorFor(makeDecisionNode(), makeStagedResult());

    const toggle = mounted.findByAttr("data-atlas-editor-source-toggle", "true");
    assert.ok(toggle);
    toggle.props.onClick();
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-atlas-editor", "true")?.props["data-atlas-editor-source"],
      "open",
    );
    assert.equal(
      mounted.findByAttr("data-atlas-editor-source-pane", "open")?.props.hidden,
      false,
    );
    const raw = mounted.findByAttr("data-atlas-editor-field", "rawMarkdown");
    assert.ok(raw);
    assert.match(String(raw.props.value), /^---\nid: D004-/u);

    toggle.props.onClick();
    await settle(mounted);
    assert.equal(
      mounted.findByAttr("data-atlas-editor", "true")?.props["data-atlas-editor-source"],
      "closed",
    );

    mounted.unmount();
  });

  it("edits prose in the visual surface and saves clean canonical Markdown", async () => {
    const node = makeDecisionNode();
    const { mock, mounted } = await mountEditorFor(node, makeSavedDirectResult(node));

    const richParagraph = findByPrefix(mounted, "data-wysiwyg-rich", "paragraph-");
    assert.ok(richParagraph, "expected a rendered paragraph block");
    richParagraph.props.onClick();

    typeIntoUnit(
      mounted,
      "paragraph::",
      "WikiWiz mounts inside the DSH sidebar and cites [[D001-hybrid-git-markdown-storage]] directly.",
    );

    await save(mounted);

    const params = mock.calls.saveAtlasNode.at(-1);
    assert.ok(params);
    assert.match(params.rawMarkdown, /^---\nid: D004-/u);
    assert.match(params.rawMarkdown, /^# D004: Spine-First Left Sidebar Surface$/mu);
    assert.match(
      params.rawMarkdown,
      /cites \[\[D001-hybrid-git-markdown-storage\]\] directly\./u,
    );
    // Untouched frontmatter survives byte-for-byte.
    assert.match(params.rawMarkdown, /^ {2}spine_width_px: 234$/mu);
    assert.match(params.rawMarkdown, /^ {2}canvas_modes: \[read, flow\]$/mu);
    assert.match(params.rawMarkdown, /^ {4}- linear:\/\/WOS-38$/mu);
    assert.equal(mock.calls.saveAtlasNode.at(-1)?.mode, "auto-governed");

    mounted.unmount();
  });

  it("applies Bold from the sticky formatting bar and the ⌘B shortcut", async () => {
    const node = makeDecisionNode();
    const { mock, mounted } = await mountEditorFor(node, makeSavedDirectResult(node));

    findByPrefix(mounted, "data-wysiwyg-rich", "paragraph-")?.props.onClick();
    const plain = "WikiWiz mounts inside the sidebar.";
    const wordStart = plain.indexOf("inside");
    typeIntoUnit(mounted, "paragraph::", plain, {
      start: wordStart,
      end: wordStart + "inside".length,
    });

    const boldButton = mounted.findByAttr("data-wysiwyg-action", "bold");
    assert.ok(boldButton);
    boldButton.props.onClick();

    const formatted = findByPrefix(mounted, "data-wysiwyg-input", "paragraph::");
    const formattedValue = String(formatted?.props.value);
    assert.match(formattedValue, /\*\*inside\*\*/u);

    // `⌘B` on the wrapped word toggles the marker back off, then on again.
    const wrappedStart = formattedValue.indexOf("inside");
    const pressBold = (selectionStart: number, selectionEnd: number): void => {
      const current = findByPrefix(mounted, "data-wysiwyg-input", "paragraph::");
      current?.props.onKeyDown({
        key: "b",
        metaKey: true,
        ctrlKey: false,
        preventDefault: () => {},
        currentTarget: { selectionStart, selectionEnd },
      });
    };
    pressBold(wrappedStart, wrappedStart + "inside".length);
    const unwrapped = String(
      findByPrefix(mounted, "data-wysiwyg-input", "paragraph::")?.props.value,
    );
    assert.equal(unwrapped.includes("**inside**"), false);

    pressBold(wrappedStart - 2, wrappedStart - 2 + "inside".length);
    const rewrapped = String(
      findByPrefix(mounted, "data-wysiwyg-input", "paragraph::")?.props.value,
    );
    assert.equal(rewrapped, "WikiWiz mounts **inside** the sidebar.");

    await save(mounted);
    assert.match(mock.calls.saveAtlasNode.at(-1)?.rawMarkdown ?? "", /\*\*inside\*\*/u);

    mounted.unmount();
  });

  it("inserts a bullet list from the / block menu on an empty paragraph", async () => {
    const node = makeDecisionNode();
    const { mock, mounted } = await mountEditorFor(node, makeSavedDirectResult(node));

    findByPrefix(mounted, "data-wysiwyg-rich", "paragraph-")?.props.onClick();
    typeIntoUnit(mounted, "paragraph::", "/");

    const menu = mounted.findByAttr("data-wysiwyg-menu", "slash");
    assert.ok(menu, "typing / must open the block menu");
    assert.ok(mounted.findByAttr("data-wysiwyg-field", "block-query"));

    const bulletInsert = mounted.findByAttr("data-wysiwyg-insert", "bullet-list");
    assert.ok(bulletInsert);
    bulletInsert.props.onClick();
    await settle(mounted);

    assert.equal(mounted.findByAttr("data-wysiwyg-menu", "slash"), null);
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "bullet-list"));

    await save(mounted);
    assert.match(mock.calls.saveAtlasNode.at(-1)?.rawMarkdown ?? "", /^- /mu);

    mounted.unmount();
  });

  it("inserts a human-titled [[wikilink]] from the filterable picker", async () => {
    const node = makeDecisionNode();
    const { mock, mounted } = await mountEditorFor(node, makeSavedDirectResult(node));

    findByPrefix(mounted, "data-wysiwyg-rich", "paragraph-")?.props.onClick();
    typeIntoUnit(mounted, "paragraph::", "See [[D001");

    const picker = mounted.findByAttr("data-wysiwyg-menu", "wikilink");
    assert.ok(picker, "typing [[ must open the wikilink picker");
    assert.match(mounted.textContent(picker), /D001 · Git storage/);

    // Filtering narrows the candidate list to human-titled rows.
    mounted.findByAttr("data-wysiwyg-field", "wikilink-query")?.props.onChange({
      currentTarget: { value: "ergonomics" },
    });
    await settle(mounted);
    const option = mounted.findByAttr(
      "data-wysiwyg-wikilink-option",
      "spec-human-ui-and-reading-ergonomics",
    );
    assert.ok(option, "expected the filtered spec candidate");
    assert.match(mounted.textContent(option), /Reading ergonomics/);
    option.props.onClick();
    await settle(mounted);

    const unit = findByPrefix(mounted, "data-wysiwyg-input", "paragraph::");
    assert.match(
      String(unit?.props.value),
      /See \[\[spec-human-ui-and-reading-ergonomics\]\]/u,
    );

    await save(mounted);
    assert.match(
      mock.calls.saveAtlasNode.at(-1)?.rawMarkdown ?? "",
      /\[\[spec-human-ui-and-reading-ergonomics\]\]/u,
    );

    mounted.unmount();
  });

  it("edits GFM table cells and adds rows and columns in place", async () => {
    const node = makeDecisionNode();
    const { mock, mounted } = await mountEditorFor(node, makeSavedDirectResult(node));

    const firstCell = mounted.findByAttr("data-wysiwyg-cell", "0-0");
    assert.ok(firstCell);
    firstCell.props.onChange({ currentTarget: { value: "Sidebar width" } });

    mounted.findByAttr("data-wysiwyg-action", "table-add-row")?.props.onClick();
    mounted.findByAttr("data-wysiwyg-action", "table-add-column")?.props.onClick();
    await settle(mounted);

    await save(mounted);
    const raw = mock.calls.saveAtlasNode.at(-1)?.rawMarkdown ?? "";
    assert.match(raw, /^\| Key \| Value \| \|$/mu);
    assert.match(raw, /^\| Sidebar width \| \*\*Read\*\* \| \|$/mu);
    assert.match(raw, /^\| :--- \| :--- \| :--- \|$/mu);
    // Header + one original row + one added row.
    const tableLines = raw.split("\n").filter((line) => line.startsWith("|"));
    assert.equal(tableLines.length, 4);

    mounted.unmount();
  });

  it("edits structured properties and keeps untouched YAML keys byte-safe", async () => {
    const node = makeDecisionNode();
    const { mock, mounted } = await mountEditorFor(node, makeStagedResult());

    mounted.findByAttr("data-wysiwyg-field", "navTitle")?.props.onChange({
      currentTarget: { value: "D004 · Sidebar" },
    });
    mounted.findByAttr("data-wysiwyg-field", "topic")?.props.onChange({
      currentTarget: { value: "DSH plugin & UI" },
    });
    const deliveryTrigger = mounted.find(
      (element) =>
        element.props["data-ww-dropdown-trigger"] === "true" &&
        element.props["aria-label"] === "Delivery",
    );
    assert.ok(deliveryTrigger);
    deliveryTrigger.props.onClick();
    mounted.findByAttr("data-ww-dropdown-option", "shipped")?.props.onClick();
    await settle(mounted);

    await save(mounted);
    const raw = mock.calls.saveAtlasNode.at(-1)?.rawMarkdown ?? "";
    assert.match(raw, /^nav_title: "D004 · Sidebar"$/mu);
    assert.match(raw, /^topic: "DSH plugin & UI"$/mu);
    assert.match(raw, /^delivery: shipped$/mu);
    assert.match(raw, /^ {2}spine_width_px: 234$/mu);
    assert.match(raw, /^ {4}- principles-core-philosophy$/mu);

    mounted.unmount();
  });

  it("adds and removes scopes through chips without exposing YAML", async () => {
    const node = makeDecisionNode();
    const { mock, mounted } = await mountEditorFor(node, makeStagedResult());

    mounted.findByAttr("data-wysiwyg-scope-chip", "domain:ui-architecture")?.props.onClick();
    mounted.findByAttr("data-wysiwyg-field", "scopeDraft")?.props.onChange({
      currentTarget: { value: "surface:dsh-web-gui" },
    });
    mounted.findByAttr("data-wysiwyg-action", "add-scope")?.props.onClick();
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-wysiwyg-scope-chip", "domain:ui-architecture"),
      null,
    );
    assert.ok(mounted.findByAttr("data-wysiwyg-scope-chip", "surface:dsh-web-gui"));

    await save(mounted);
    assert.deepEqual(mock.calls.saveAtlasNode.at(-1)?.scopes, [
      "path:packages/dsh-plugin/**",
      "surface:dsh-web-gui",
    ]);

    mounted.unmount();
  });

  it("updates trust status via CustomDropdown in the properties header and direct-saves locally (D019 §1)", async () => {
    const node = makeWikiNode({ id: "note-atlas", type: "note", status: "exploratory" });
    const { mock, mounted } = await mountEditorFor(node, makeSavedDirectResult(node));

    assert.equal(
      mounted.findByAttr("data-atlas-editor", "true")?.props["data-atlas-editor-requires-staging"],
      "false",
    );
    const statusTrigger = mounted.find(
      (element) =>
        element.props["data-ww-dropdown-trigger"] === "true" &&
        element.props["aria-label"] === "Trust status",
    );
    assert.ok(statusTrigger);
    statusTrigger.props.onClick();
    mounted.findByAttr("data-ww-dropdown-option", "ratified-decision")?.props.onClick();
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-atlas-editor", "true")?.props["data-atlas-editor-requires-staging"],
      "false",
    );
    await save(mounted);
    assert.equal(mock.calls.saveAtlasNode.at(-1)?.mode, "auto-governed");
    assert.equal(
      mock.calls.saveAtlasNode.at(-1)?.candidateEpistemicStatus,
      "ratified-decision",
    );
    mounted.unmount();
  });
});
