/**
 * Library (`atlas`) Governed Split/Tabbed Editor suites (`WOS-22`, `D003`).
 *
 * Covers:
 * - Split / Write / Live Rich Preview modes using `RichMarkdownArticle` (with YAML frontmatter stripped)
 * - Bidirectional `D003` staging triggers:
 *   (a) existing `active-truth` node + `exploratory` candidate -> `stage-proposal`
 *   (b) existing `exploratory` node + candidate `ratified-decision` / `spec` -> `stage-proposal`
 *   (c) both sides autonomous -> `auto-governed` direct write
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MountedTestTree } from "../../helpers/vnode-harness.js";
import { AtlasView } from "@wikiwiz/ui/views/atlas";
import { AtlasEditorPane } from "@wikiwiz/ui/views/atlas/editor.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import type { WikiWebAtlasViewProps } from "../../../src/contracts/views.js";
import type { WikiNode } from "@wikiwiz/core/contracts/ontology.js";
import {
  makeAtlasProps,
  makeCatalogItem,
  makeMockRpc,
  makeNavigation,
  makeNodeGetResult,
  makeNodesListResult,
  makeSavedDirectResult,
  makeStagedProposal,
  makeStagedResult,
  makeWikiNode,
  settle,
} from "./fixtures.js";

function mountEditor(
  node: WikiNode,
  saveResult: ReturnType<typeof makeStagedResult> | ReturnType<typeof makeSavedDirectResult>,
) {
  const mock = makeMockRpc({
    listNodes: () =>
      makeNodesListResult([
        makeCatalogItem({
          id: "D004-spine-first-left-sidebar-surface",
          title: "D004: Spine-First Left Sidebar Surface",
          type: "decision",
          status: "ratified-decision",
        }),
      ]),
    getNode: () => makeNodeGetResult({ node, digest: null }),
    saveAtlasNode: () => saveResult,
  });
  const recorder = makeNavigation();
  const mounted = mountTestComponent(
    AtlasView,
    makeAtlasProps({
      rpc: mock.rpc,
      navigation: recorder.navigation,
      selectedNodeId: node.id,
    }),
  );
  return { mock, recorder, mounted };
}

async function openEditorForNode(
  mounted: MountedTestTree<WikiWebAtlasViewProps>,
): Promise<void> {
  await settle(mounted);
  const editButton = mounted.findByAttr("data-atlas-action", "edit-node");
  assert.ok(editButton);
  editButton.props.onClick();
}

describe("Library governed editor (`editor.tsx`)", () => {
  it("supports Split, Write, and Live Rich Preview modes while stripping YAML frontmatter from preview", async () => {
    const node = makeWikiNode({
      id: "note-atlas",
      type: "note",
      status: "exploratory",
    });
    const { mounted } = mountEditor(node, makeSavedDirectResult(node));
    await openEditorForNode(mounted);

    // Default mode is Split: both rawMarkdown textarea and live rich preview are rendered
    assert.equal(
      mounted.findByAttr("data-atlas-editor-mode", "split")?.props["aria-pressed"],
      "true",
    );
    assert.ok(mounted.findByAttr("data-atlas-editor-field", "rawMarkdown"));
    const preview = mounted.findByAttr("data-atlas-editor-preview", "true");
    assert.ok(preview);

    // Update Markdown with YAML frontmatter + GFM table + wikilink
    mounted
      .findByAttr("data-atlas-editor-field", "rawMarkdown")!
      .props.onChange({
        currentTarget: {
          value: [
            "---",
            "id: note-atlas",
            "type: note",
            "status: exploratory",
            "---",
            "",
            "# Live Preview Headline",
            "",
            "References [[D004-spine-first-left-sidebar-surface]].",
            "",
            "| Key | Value |",
            "| :--- | :--- |",
            "| Mode | **Live** |",
          ].join("\n"),
        },
      });

    const updatedPreview = mounted.findByAttr("data-atlas-editor-preview", "true");
    assert.ok(updatedPreview);
    const previewText = mounted.textContent(updatedPreview);
    assert.equal(
      previewText.includes("id: note-atlas"),
      false,
      "YAML frontmatter must never leak into Live Rich Preview",
    );
    assert.match(previewText, /Live Preview Headline/);
    assert.match(previewText, /D004 · Spine-First Left Sidebar/);
    assert.ok(mounted.find((el) => el.type === "table"));

    // Switch to Write-only mode, then Preview-only mode
    mounted.findByAttr("data-atlas-editor-mode", "write")!.props.onClick();
    assert.ok(mounted.findByAttr("data-atlas-editor-field", "rawMarkdown"));
    assert.equal(mounted.findByAttr("data-atlas-editor-preview", "true"), null);

    mounted.findByAttr("data-atlas-editor-mode", "preview")!.props.onClick();
    assert.equal(mounted.findByAttr("data-atlas-editor-field", "rawMarkdown"), null);
    assert.ok(mounted.findByAttr("data-atlas-editor-preview", "true"));

    mounted.unmount();
  });

  it("direct-writes an existing exploratory note with mode auto-governed", async () => {
    const node = makeWikiNode({
      id: "note-atlas",
      type: "note",
      status: "exploratory",
      scopes: ["domain:ui-architecture", "path:packages/dsh-plugin/**"],
    });
    const { mock, recorder, mounted } = mountEditor(node, makeSavedDirectResult(node));
    await openEditorForNode(mounted);

    const editor = mounted.findByAttr("data-atlas-editor", "true");
    assert.ok(editor);
    assert.equal(editor.props["data-atlas-editor-requires-staging"], "false");
    assert.equal(mounted.findByAttr("data-atlas-editor-warning", "staging"), null);

    const rawField = mounted.findByAttr("data-atlas-editor-field", "rawMarkdown");
    assert.ok(rawField);
    rawField.props.onChange({
      currentTarget: {
        value: "---\nid: note-atlas\ntype: note\nstatus: exploratory\n---\n\nEdited body\n",
      },
    });

    const rationaleField = mounted.findByAttr("data-atlas-editor-field", "rationale");
    assert.ok(rationaleField);
    rationaleField.props.onChange({ currentTarget: { value: "Tighten wording" } });

    const saveButton = mounted.findByAttr("data-atlas-save", "default");
    assert.ok(saveButton);
    saveButton.props.onClick();
    await settle(mounted);

    assert.equal(mock.calls.saveAtlasNode.length, 1);
    const params = mock.calls.saveAtlasNode[0];
    assert.ok(params);
    assert.equal(params.mode, "auto-governed");
    assert.equal(params.operation, "patch-node");
    assert.equal(params.nodeId, "note-atlas");
    assert.equal(params.candidateNodeType, "note");
    assert.equal(params.candidateEpistemicStatus, "exploratory");
    assert.equal(params.targetRelativePath, "wiki/notes/note-atlas.md");
    assert.equal(params.baseContentSha256, "base-content-sha-1");
    assert.equal(params.rationale, "Tighten wording");
    assert.deepEqual(params.scopes, [
      "domain:ui-architecture",
      "path:packages/dsh-plugin/**",
    ]);
    assert.equal(Object.prototype.hasOwnProperty.call(params, "scopeMode"), false);
    assert.match(params.rawMarkdown, /Edited body/);

    const outcome = mounted.findByAttr("data-atlas-outcome", "saved-direct");
    assert.ok(outcome);
    assert.match(mounted.textContent(outcome), /note-atlas/);

    assert.equal(recorder.refreshCount(), 1);
    assert.ok(mock.calls.listNodes.length >= 2);
    assert.ok(mock.calls.getNode.length >= 2);

    mounted.unmount();
  });

  it("direct-saves local human-ratified edits via auto-governed even when status changes to exploratory (D019 §1)", async () => {
    const node = makeWikiNode({
      id: "note-active-truth",
      title: "Active truth note",
      type: "note",
      status: "active-truth",
    });
    const { mock, mounted } = mountEditor(node, makeSavedDirectResult(node));
    await openEditorForNode(mounted);

    const statusDropdown = mounted.findByAttr("data-testid", "wysiwyg-status");
    assert.ok(statusDropdown);
    const trigger = mounted.find(
      (element) =>
        element.props["data-ww-dropdown-trigger"] === "true" &&
        element.props["aria-label"] === "Trust status",
    );
    assert.ok(trigger);
    trigger.props.onClick();
    mounted.findByAttr("data-ww-dropdown-option", "exploratory")?.props.onClick();
    await settle(mounted);

    const editor = mounted.findByAttr("data-atlas-editor", "true");
    assert.equal(editor?.props["data-atlas-editor-requires-staging"], "false");
    assert.equal(mounted.findByAttr("data-atlas-editor-warning", "staging"), null);

    const saveButton = mounted.findByAttr("data-atlas-save", "default");
    assert.ok(saveButton);
    saveButton.props.onClick();
    await settle(mounted);

    assert.equal(mock.calls.saveAtlasNode.at(-1)?.mode, "auto-governed");
    assert.equal(mock.calls.saveAtlasNode.at(-1)?.operation, "patch-node");

    mounted.unmount();
  });

  it("direct-saves local edits when candidate status is promoted to ratified-decision (D019 §1)", async () => {
    const node = makeWikiNode({
      id: "note-atlas",
      type: "note",
      status: "exploratory",
    });
    const { mock, mounted } = mountEditor(node, makeSavedDirectResult(node));
    await openEditorForNode(mounted);

    const trigger = mounted.find(
      (element) =>
        element.props["data-ww-dropdown-trigger"] === "true" &&
        element.props["aria-label"] === "Trust status",
    );
    assert.ok(trigger);
    trigger.props.onClick();
    mounted.findByAttr("data-ww-dropdown-option", "ratified-decision")?.props.onClick();
    await settle(mounted);

    const editor = mounted.findByAttr("data-atlas-editor", "true");
    assert.equal(editor?.props["data-atlas-editor-requires-staging"], "false");
    assert.equal(mounted.findByAttr("data-atlas-editor-warning", "staging"), null);

    const saveButton = mounted.findByAttr("data-atlas-save", "default");
    assert.ok(saveButton);
    saveButton.props.onClick();
    await settle(mounted);

    assert.equal(mock.calls.saveAtlasNode.at(-1)?.mode, "auto-governed");
    assert.equal(
      mock.calls.saveAtlasNode.at(-1)?.candidateEpistemicStatus,
      "ratified-decision",
    );

    mounted.unmount();
  });

  it("direct-saves local HUMAN_GOVERNED_NODE_TYPE (spec) candidate (D019 §1)", async () => {
    const node = makeWikiNode({
      id: "note-atlas",
      type: "note",
      status: "exploratory",
    });
    const { mock, mounted } = mountEditor(node, makeSavedDirectResult(node));
    await openEditorForNode(mounted);

    const trigger = mounted.find(
      (element) =>
        element.props["data-ww-dropdown-trigger"] === "true" &&
        element.props["aria-label"] === "Document type",
    );
    assert.ok(trigger);
    trigger.props.onClick();
    mounted.findByAttr("data-ww-dropdown-option", "spec")?.props.onClick();
    await settle(mounted);

    assert.equal(mounted.findByAttr("data-atlas-editor-warning", "staging"), null);
    mounted.findByAttr("data-atlas-save", "default")!.props.onClick();
    await settle(mounted);

    assert.equal(mock.calls.saveAtlasNode.at(-1)?.mode, "auto-governed");
    assert.equal(mock.calls.saveAtlasNode.at(-1)?.candidateNodeType, "spec");

    mounted.unmount();
  });

  it("keeps inherited/peer read-only docs gated to proposal staging (D012/D019 §1)", async () => {
    const base = makeWikiNode({
      id: "D003-org-tokens",
      type: "decision",
      status: "ratified-decision",
    });
    const inheritedNode: WikiNode = {
      ...base,
      provenance: {
        ...base.provenance,
        inherited: true,
        originKind: "peer-workspace",
        originWorkspaceId: "acme-org",
        originWorkspaceName: "Acme Org",
      },
    };
    const mock = makeMockRpc({
      saveAtlasNode: () => makeStagedResult(),
    });
    const baseProps = makeAtlasProps();
    const mounted = mountTestComponent(AtlasEditorPane, {
      t: baseProps.t,
      rpc: mock.rpc,
      scope: baseProps.scope,
      existing: inheritedNode,
      onSelectNode: () => {},
      onCancel: () => {},
      onSavedDirect: () => {},
      onOpenInbox: () => {},
    });
    await settle(mounted);

    const editor = mounted.findByAttr("data-atlas-editor", "true");
    assert.equal(editor?.props["data-atlas-editor-requires-staging"], "true");
    assert.ok(mounted.findByAttr("data-atlas-editor-warning", "staging"));

    mounted.findByAttr("data-atlas-save", "default")!.props.onClick();
    await settle(mounted);

    assert.equal(mock.calls.saveAtlasNode.at(-1)?.mode, "stage-proposal");
    mounted.unmount();
  });

  it("always stages through the explicit Stage proposal button and opens the Review queue", async () => {
    const node = makeWikiNode({
      id: "note-atlas",
      type: "note",
      status: "exploratory",
    });
    const proposal = makeStagedProposal({
      proposalId: "prop-atlas-42",
      candidateEpistemicStatus: "exploratory",
    });
    const { mock, recorder, mounted } = mountEditor(node, makeStagedResult(proposal));
    await openEditorForNode(mounted);

    const stageButton = mounted.findByAttr("data-atlas-save", "stage");
    assert.ok(stageButton);
    stageButton.props.onClick();
    await settle(mounted);

    assert.equal(mock.calls.saveAtlasNode.at(-1)?.mode, "stage-proposal");

    const outcome = mounted.findByAttr("data-atlas-outcome", "staged-proposal");
    assert.ok(outcome);
    assert.equal(outcome.props["data-atlas-proposal-id"], "prop-atlas-42");
    assert.match(mounted.textContent(outcome), /prop-atlas-42/);

    const openInbox = mounted.findByAttr("data-atlas-action", "open-inbox");
    assert.ok(openInbox);
    openInbox.props.onClick();
    assert.deepEqual(recorder.inboxOpened, ["prop-atlas-42"]);
    assert.equal(recorder.refreshCount(), 0, "staged proposals must not refresh canonical shell");

    mounted.unmount();
  });

  it("creates a net-new exploratory note with operation create-node and auto-governed mode", async () => {
    const created = makeWikiNode({
      id: "note-new",
      title: "New note",
      type: "note",
      status: "exploratory",
      provenance: {
        workspaceId: "wikiwiz",
        vaultRole: "product-workspace",
        inherited: false,
        sourceRef: "refs/heads/main",
        commitSha: "6f110ea111111111111111111111111111111111",
        blobSha: null,
        contentSha256: "created-sha",
        relativePath: "wiki/notes/note-new.md",
      },
    });
    const mock = makeMockRpc({
      getNode: () => makeNodeGetResult({ node: created, digest: null }),
      saveAtlasNode: () => makeSavedDirectResult(created),
    });
    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({ rpc: mock.rpc, selectedNodeId: null }),
    );
    await settle(mounted);

    const newNoteButton = mounted.findByAttr("data-atlas-action", "new-note");
    assert.ok(newNoteButton);
    newNoteButton.props.onClick();

    mounted
      .findByAttr("data-atlas-editor-field", "nodeId")!
      .props.onChange({ currentTarget: { value: "note-new" } });
    mounted
      .findByAttr("data-atlas-editor-field", "targetRelativePath")!
      .props.onChange({ currentTarget: { value: "wiki/notes/note-new.md" } });
    await settle(mounted);

    mounted.findByAttr("data-atlas-save", "default")!.props.onClick();
    await settle(mounted);

    const params = mock.calls.saveAtlasNode.at(-1);
    assert.ok(params);
    assert.equal(params.operation, "create-node");
    assert.equal(params.mode, "auto-governed");
    assert.equal(params.nodeId, "note-new");
    assert.equal(
      Object.prototype.hasOwnProperty.call(params, "baseContentSha256"),
      false,
      "create-node must not send a base content sha",
    );

    mounted.unmount();
  });

  it("opens pre-seeded Draft spec editor when draftSeed is supplied (`Catch up` Blind spots -> Draft spec)", async () => {
    const mock = makeMockRpc({
      saveAtlasNode: () =>
        makeSavedDirectResult(
          makeWikiNode({ id: "spec-billing", type: "spec", status: "exploratory" }),
        ),
    });
    let consumed = 0;
    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({
        rpc: mock.rpc,
        selectedNodeId: null,
        draftSeed: {
          scopes: ["domain:billing", "path:packages/billing/**"],
          suggestedType: "spec",
          suggestedTitle: "Billing reconciliation contract",
        },
        onDraftSeedConsumed: () => {
          consumed += 1;
        },
      }),
    );
    await settle(mounted);

    assert.equal(consumed, 1);
    const editor = mounted.findByAttr("data-atlas-editor", "true");
    assert.ok(editor);
    assert.equal(editor.props["data-atlas-editor-operation"], "create-node");
    assert.equal(editor.props["data-atlas-editor-requires-staging"], "false");
    assert.equal(
      mounted.findByAttr("data-atlas-editor-field", "scopes")?.props.value,
      "domain:billing\npath:packages/billing/**",
    );

    mounted.findByAttr("data-atlas-save", "default")!.props.onClick();
    await settle(mounted);

    const saved = mock.calls.saveAtlasNode.at(-1);
    assert.ok(saved);
    assert.equal(saved.mode, "auto-governed");
    assert.equal(saved.operation, "create-node");
    assert.equal(saved.candidateNodeType, "spec");
    assert.deepEqual(saved.scopes, ["domain:billing", "path:packages/billing/**"]);

    mounted.unmount();
  });
});
