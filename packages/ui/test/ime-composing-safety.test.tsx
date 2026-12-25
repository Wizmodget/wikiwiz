/**
 * WOS-215: CJK / Pinyin IME Composition Safety Tests.
 *
 * Proves that `isImeComposingEvent` handles React SyntheticEvents (DSH) and thin delegated native
 * events (MCP Apps & VS Code `.vsix` standalone reconciler), and that interactive `onKeyDown`
 * handlers across WYSIWYG, properties bar, CmdkPalette, Primer Home, Inline Hunks, and
 * WorkspaceSwitcherControls ignore IME composition confirmation strokes (`isComposing`,
 * `nativeEvent.isComposing`, `key: "Process"`, `keyCode: 229`) while preserving normal behavior.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type {
  InboxProposalItem,
  NodeCatalogItem,
  WikiWebActiveScope,
  WikiWizRpcClient,
  WorkspaceSummary,
  WysiwygDocumentProperties,
} from "../src/contracts.js";
import { WorkspaceSwitcherControls } from "../src/design-system/boundary-controls.js";
import { isImeComposingEvent } from "../src/design-system/index.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { CmdkPalette } from "../src/views/cmdk/index.js";
import { InlineDocumentProposals, InlineHunkDismissForm } from "../src/views/inbox/inline-hunks.js";
import { createInboxTranslate } from "../src/views/inbox/messages.js";
import { ZeroProjectWelcomeView } from "../src/views/primer/home.js";
import { WysiwygBodyEditor, WysiwygPropertiesBar } from "../src/views/wysiwyg/index.js";
import {
  asDocument,
  asNode,
  type FakeDocument,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

function makeKeyEvent(
  detail: {
    key: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number } | null;
  },
): FakeEvent {
  const event = new FakeEvent("keydown", detail, true);
  if (detail.isComposing !== undefined) {
    Object.defineProperty(event, "isComposing", {
      value: detail.isComposing,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  if (detail.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", {
      value: detail.keyCode,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  if (detail.nativeEvent !== undefined) {
    Object.defineProperty(event, "nativeEvent", {
      value: detail.nativeEvent,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return event;
}

function makeScope(): WikiWebActiveScope {
  return {
    mode: "workspace",
    workspacePath: "/Users/test/Projects/DemoApp",
    workspaceSummary: {
      workspaceId: "demo-app",
      name: "Demo App",
      role: "product-workspace",
      workspacePath: "/Users/test/Projects/DemoApp",
      canonicalRef: "refs/heads/main",
      commitSha: null,
      inheritedCommitSha: null,
      nodeCount: 1,
      inheritedNodeCount: 0,
      pendingProposalCount: 1,
      needsReviewCount: 0,
      unresolvedMissCount: 0,
    },
  };
}

function makeCatalogItem(id: string, title: string): NodeCatalogItem {
  return {
    id,
    title,
    type: "spec",
    layer: "choices",
    status: "active-truth",
    delivery: "shipped",
    owners: ["john"],
    scopes: ["domain:ui-architecture"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "demo-app",
    relativePath: `wiki/${id}.md`,
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: `${title} summary`,
    l0Tokens: 10,
    l1Tokens: 40,
    l2Tokens: 120,
    outboundEdgeCount: 0,
    inboundEdgeCount: 0,
    isLocal: true,
    owningWorkspaceId: "demo-app",
    owningWorkspaceName: "Demo App",
    owningWorkspacePath: "/Users/test/Projects/DemoApp",
  };
}

function makeStubRpc(overrides: Partial<WikiWizRpcClient> = {}): WikiWizRpcClient {
  return {
    listNodes: async () => ({ items: [], total: 0 }),
    getNode: async () => {
      throw new Error("unused");
    },
    listProposals: async () => ({ items: [] }),
    reviewProposal: async () => {
      throw new Error("unused");
    },
    saveAtlasNode: async () => {
      throw new Error("unused");
    },
    call: async () => {
      throw new Error("unused");
    },
    ...overrides,
  } as unknown as WikiWizRpcClient;
}

function setInputValue(el: FakeElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new FakeEvent("input", {}, true));
}

function dispatchImeAndNormal(
  target: FakeElement,
  key: string,
  extra: { metaKey?: boolean; ctrlKey?: boolean } = {},
  assertNoEffect: (label: string) => void,
): void {
  // Note: the standalone reconciler wraps dispatched native events in a Proxy whose
  // `event.nativeEvent` always resolves to the raw native event, so `nativeEvent.isComposing`
  // (React SyntheticEvent shape) is covered by the direct `isImeComposingEvent` unit test above.
  const imeCases = [
    { label: "isComposing:true", isComposing: true },
    { label: 'key:"Process"', key: "Process" },
    { label: "keyCode:229", keyCode: 229 },
  ];
  for (const imeCase of imeCases) {
    target.dispatchEvent(
      makeKeyEvent({
        key: imeCase.key ?? key,
        ...extra,
        ...(imeCase.isComposing !== undefined ? { isComposing: imeCase.isComposing } : {}),
        ...(imeCase.keyCode !== undefined ? { keyCode: imeCase.keyCode } : {}),
      }),
    );
    flushPendingWork();
    assertNoEffect(imeCase.label);
  }
}

function withFakeDom(fn: (doc: FakeDocument) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const env = installFakeGlobals();
    try {
      await fn(env.document);
    } finally {
      env.restore();
    }
  };
}

// ---------------------------------------------------------------------------
// 1. Unit tests for isImeComposingEvent
// ---------------------------------------------------------------------------

test("isImeComposingEvent detects all IME composition shapes and ignores normal events", () => {
  assert.equal(isImeComposingEvent(null), false);
  assert.equal(isImeComposingEvent(undefined), false);
  assert.equal(isImeComposingEvent({}), false);
  assert.equal(isImeComposingEvent({ key: "Enter", isComposing: false, keyCode: 13 }), false);
  assert.equal(
    isImeComposingEvent({ key: "Enter", isComposing: false, nativeEvent: { isComposing: false, keyCode: 13 } }),
    false,
  );
  // Thin native event shape without `nativeEvent`
  assert.equal(isImeComposingEvent({ key: "Enter", isComposing: true }), true);
  // React SyntheticEvent shape with `nativeEvent.isComposing`
  assert.equal(isImeComposingEvent({ key: "Enter", nativeEvent: { isComposing: true } }), true);
  // W3C IME `Process` key
  assert.equal(isImeComposingEvent({ key: "Process" }), true);
  // Safari/WebKit composition-confirm `keyCode: 229`
  assert.equal(isImeComposingEvent({ key: "Enter", keyCode: 229 }), true);
  assert.equal(isImeComposingEvent({ key: "Enter", nativeEvent: { keyCode: 229 } }), true);
});

// ---------------------------------------------------------------------------
// 2. WYSIWYG editor-surface
// ---------------------------------------------------------------------------

test(
  "WysiwygBodyEditor ignores IME composition on rich block Enter and Cmd+B shortcut",
  withFakeDom((doc) => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const changes: string[] = [];

    const root = createStandaloneRoot(asNode(container), asDocument(doc));
    root.render(
      <WysiwygBodyEditor
        markdown="你好世界"
        onChangeMarkdown={(next) => {
          changes.push(next);
        }}
      />,
    );
    flushPendingWork();

    const findByAttr = (rootEl: FakeElement, attr: string): FakeElement | null => {
      if (rootEl.getAttribute(attr) !== null) {
        return rootEl;
      }
      for (const child of rootEl.childNodes) {
        if (child instanceof FakeElement) {
          const hit = findByAttr(child, attr);
          if (hit) {
            return hit;
          }
        }
      }
      return null;
    };

    const richBlock = findByAttr(container, "data-wysiwyg-rich");
    assert.ok(richBlock, "expected rich paragraph block");

    dispatchImeAndNormal(richBlock, "Enter", {}, (label) => {
      assert.equal(
        findByAttr(container, "data-wysiwyg-input"),
        null,
        `IME ${label} must not enter edit mode on rich paragraph block`,
      );
    });

    // Normal Enter DOES enter edit mode.
    richBlock.dispatchEvent(makeKeyEvent({ key: "Enter", isComposing: false, keyCode: 13 }));
    flushPendingWork();

    const textarea = findByAttr(container, "data-wysiwyg-input");
    assert.ok(textarea, "normal Enter must enter edit mode on rich paragraph block");
    (textarea as unknown as { selectionStart: number; selectionEnd: number }).selectionStart = 0;
    (textarea as unknown as { selectionStart: number; selectionEnd: number }).selectionEnd = 4;

    dispatchImeAndNormal(textarea, "b", { metaKey: true }, (label) => {
      assert.equal(changes.length, 0, `IME ${label} Cmd+B must not apply bold formatting`);
    });

    // Normal Cmd+B DOES apply bold formatting.
    textarea.dispatchEvent(makeKeyEvent({ key: "b", metaKey: true, isComposing: false }));
    flushPendingWork();
    assert.ok(changes.length > 0, "normal Cmd+B must apply bold formatting");
    assert.ok(changes.at(-1)?.includes("**你好世界**"), `expected bold markdown, got ${changes.at(-1)}`);

    root.unmount();
  }),
);

// ---------------------------------------------------------------------------
// 3. WYSIWYG properties-bar
// ---------------------------------------------------------------------------

test(
  "WysiwygPropertiesBar ignores IME composition on scope draft Enter",
  withFakeDom((doc) => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const updates: WysiwygDocumentProperties[] = [];
    const props: WysiwygDocumentProperties = {
      id: "demo",
      title: "Demo",
      type: "spec",
      status: "active-truth",
      owners: [],
      scopes: [],
    };

    const root = createStandaloneRoot(asNode(container), asDocument(doc));
    root.render(
      <WysiwygPropertiesBar
        properties={props}
        defaultExpanded={true}
        onChange={(next) => {
          updates.push(next);
        }}
      />,
    );
    flushPendingWork();

    const scopeInput = container.querySelector('[data-wysiwyg-field="scopeDraft"]');
    assert.ok(scopeInput, "expected scope draft input");
    setInputValue(scopeInput, "domain:chinese");
    flushPendingWork();

    dispatchImeAndNormal(scopeInput, "Enter", {}, (label) => {
      assert.equal(updates.length, 0, `IME ${label} must not submit scope chip`);
    });

    scopeInput.dispatchEvent(makeKeyEvent({ key: "Enter", isComposing: false, keyCode: 13 }));
    flushPendingWork();
    assert.equal(updates.length, 1, "normal Enter must submit scope chip");
    assert.deepEqual(updates[0]?.scopes, ["domain:chinese"]);

    root.unmount();
  }),
);

// ---------------------------------------------------------------------------
// 4. CmdkPalette
// ---------------------------------------------------------------------------

test(
  "CmdkPalette ignores IME composition Enter and does not open doc or close dialog",
  withFakeDom((doc) => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const selected: string[] = [];
    let closed = 0;

    const root = createStandaloneRoot(asNode(container), asDocument(doc));
    root.render(
      <CmdkPalette
        open={true}
        onClose={() => {
          closed += 1;
        }}
        rpc={makeStubRpc()}
        scope={makeScope()}
        catalogItems={[makeCatalogItem("doc-zh", "中文搜索文档")]}
        initialQuery="中文"
        onSelectDocument={(nodeId) => {
          selected.push(nodeId);
        }}
      />,
    );
    flushPendingWork();

    const input = container.querySelector('[data-cmdk-input="true"]');
    assert.ok(input, "expected cmdk input");

    dispatchImeAndNormal(input, "Enter", {}, (label) => {
      assert.equal(selected.length, 0, `IME ${label} must not select document in CmdkPalette`);
      assert.equal(closed, 0, `IME ${label} must not close CmdkPalette`);
    });

    // Normal Enter DOES execute the active row and close the palette.
    input.dispatchEvent(makeKeyEvent({ key: "Enter", isComposing: false, keyCode: 13 }));
    flushPendingWork();
    assert.deepEqual(selected, ["doc-zh"]);
    assert.equal(closed, 1);

    root.unmount();
  }),
);

// ---------------------------------------------------------------------------
// 5. Primer Home (ZeroProjectWelcomeView)
// ---------------------------------------------------------------------------

test(
  "ZeroProjectWelcomeView ignores IME composition Enter on manual path input",
  withFakeDom((doc) => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const opened: string[] = [];

    const root = createStandaloneRoot(asNode(container), asDocument(doc));
    root.render(
      <ZeroProjectWelcomeView
        rpc={makeStubRpc()}
        supportsNativePicker={false}
        onFolderSelected={(folderPath) => {
          opened.push(folderPath);
        }}
      />,
    );
    flushPendingWork();

    const pathInput = container.querySelector('[data-welcome-field="path"]');
    assert.ok(pathInput, "expected manual path input");
    setInputValue(pathInput, "/tmp/demo-项目");
    flushPendingWork();

    dispatchImeAndNormal(pathInput, "Enter", {}, (label) => {
      assert.equal(opened.length, 0, `IME ${label} must not submit manual path`);
    });

    pathInput.dispatchEvent(makeKeyEvent({ key: "Enter", isComposing: false, keyCode: 13 }));
    flushPendingWork();
    assert.deepEqual(opened, ["/tmp/demo-项目"]);

    root.unmount();
  }),
);

// ---------------------------------------------------------------------------
// 6. Inbox InlineHunkDismissForm & InlineDocumentProposals
// ---------------------------------------------------------------------------

test(
  "InlineHunkDismissForm ignores IME composition Enter on dismiss reason input",
  withFakeDom((doc) => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    let confirmed = 0;

    const root = createStandaloneRoot(asNode(container), asDocument(doc));
    root.render(
      <InlineHunkDismissForm
        reason="不需要"
        submitting={false}
        t={createInboxTranslate(undefined, "en")}
        onReasonChange={() => undefined}
        onCancel={() => undefined}
        onConfirm={() => {
          confirmed += 1;
        }}
      />,
    );
    flushPendingWork();

    const reasonInput = container.querySelector('[data-inline-dismiss-reason="true"]');
    assert.ok(reasonInput, "expected dismiss reason input");

    dispatchImeAndNormal(reasonInput, "Enter", {}, (label) => {
      assert.equal(confirmed, 0, `IME ${label} must not confirm dismiss`);
    });

    reasonInput.dispatchEvent(makeKeyEvent({ key: "Enter", isComposing: false, keyCode: 13 }));
    flushPendingWork();
    assert.equal(confirmed, 1);

    root.unmount();
  }),
);

test(
  "InlineDocumentProposals ignores IME composition Cmd+Enter shortcut",
  withFakeDom((doc) => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    let reviewed = 0;

    const item: InboxProposalItem = {
      proposal: {
        proposalId: "prop-ime-1",
        targetNodeId: "doc-1",
        targetRelativePath: "wiki/doc-1.md",
        operation: "patch-node",
        candidateNodeType: "spec",
        candidateEpistemicStatus: "active-truth",
        proposedMarkdown: "---\nid: doc-1\ntitle: Demo\ntype: spec\nstatus: active-truth\n---\n\nUpdated.\n",
        rationale: "IME test",
        author: "agent",
        createdAt: "2026-12-25T00:00:00Z",
        status: "pending",
        scopes: ["domain:ui-architecture"],
        provenanceRefs: [],
        baseContentSha256: "a".repeat(64),
      },
      currentTargetNode: {
        id: "doc-1",
        title: "Demo",
        type: "spec",
        status: "active-truth",
        owners: [],
        scopes: ["domain:ui-architecture"],
        invariants: {},
        relativePath: "wiki/doc-1.md",
        contentSha256: "a".repeat(64),
        rawMarkdown: "---\nid: doc-1\ntitle: Demo\ntype: spec\nstatus: active-truth\n---\n\nOriginal.\n",
      },
      baseFreshness: "fresh",
    } as unknown as InboxProposalItem;

    const rpc = makeStubRpc({
      reviewProposal: async () => {
        reviewed += 1;
        return {} as never;
      },
    });

    const root = createStandaloneRoot(asNode(container), asDocument(doc));
    root.render(
      <InlineDocumentProposals
        rpc={rpc}
        scope={makeScope()}
        targetNodeId="doc-1"
        initialProposals={[item]}
      />,
    );
    flushPendingWork();

    const section = container.querySelector('[data-inline-hunks="true"]');
    assert.ok(section, "expected inline hunks section");

    dispatchImeAndNormal(section, "Enter", { metaKey: true }, (label) => {
      assert.equal(reviewed, 0, `IME ${label} Cmd+Enter must not certify proposal`);
    });

    section.dispatchEvent(makeKeyEvent({ key: "Enter", metaKey: true, isComposing: false, keyCode: 13 }));
    flushPendingWork();
    assert.equal(reviewed, 1, "normal Cmd+Enter must certify proposal");

    root.unmount();
  }),
);

// ---------------------------------------------------------------------------
// 7. WorkspaceSwitcherControls (boundary-controls.tsx)
// ---------------------------------------------------------------------------

test(
  "WorkspaceSwitcherControls ignores IME composition Enter on add-project and rename inputs",
  withFakeDom((doc) => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const registered: string[] = [];
    const renamed: string[] = [];

    const workspace: WorkspaceSummary = {
      workspaceId: "demo-app",
      name: "Demo App",
      role: "product-workspace",
      workspacePath: "/Users/test/Projects/DemoApp",
      canonicalRef: "refs/heads/main",
      commitSha: null,
      inheritedCommitSha: null,
      nodeCount: 1,
      inheritedNodeCount: 0,
      pendingProposalCount: 0,
      needsReviewCount: 0,
      unresolvedMissCount: 0,
    };

    const rpc = makeStubRpc({
      registerWorkspace: async (params) => {
        registered.push(params.workspacePath);
        return { workspace } as never;
      },
    });

    const root = createStandaloneRoot(asNode(container), asDocument(doc));
    root.render(
      <WorkspaceSwitcherControls
        rpc={rpc}
        workspaces={[workspace]}
        activeWorkspacePath={workspace.workspacePath}
        supportsNativePicker={false}
        onSelectWorkspace={() => undefined}
        onRenameWorkspace={(_ws, nextName) => {
          renamed.push(nextName);
        }}
      />,
    );
    flushPendingWork();

    const trigger = container.querySelector('[data-wikiweb-workspace-select="true"]');
    assert.ok(trigger, "expected switcher trigger");

    // IME Enter on trigger must not open the menu.
    dispatchImeAndNormal(trigger, "Enter", {}, (label) => {
      assert.equal(
        container.querySelector('[data-wikiweb-workspace-menu="true"]'),
        null,
        `IME ${label} must not open switcher menu`,
      );
    });

    // Normal Enter opens menu.
    trigger.dispatchEvent(makeKeyEvent({ key: "Enter", isComposing: false, keyCode: 13 }));
    flushPendingWork();

    // Open Rename inline input via row menu.
    const rowMenuBtn = container.querySelector(`[data-switcher-row-menu-btn="${workspace.workspacePath}"]`);
    assert.ok(rowMenuBtn, "expected row menu button");
    rowMenuBtn.dispatchEvent(new FakeEvent("click", {}, true));
    flushPendingWork();

    const renameBtn = container.querySelector('[data-switcher-row-action="rename"]');
    assert.ok(renameBtn, "expected rename menu item");
    renameBtn.dispatchEvent(new FakeEvent("click", {}, true));
    flushPendingWork();

    const renameInput = container.querySelector(`[data-switcher-rename-input="${workspace.workspacePath}"]`);
    assert.ok(renameInput, "expected rename input");
    setInputValue(renameInput, "新项目名称");
    flushPendingWork();

    dispatchImeAndNormal(renameInput, "Enter", {}, (label) => {
      assert.equal(renamed.length, 0, `IME ${label} must not submit rename`);
    });

    renameInput.dispatchEvent(makeKeyEvent({ key: "Enter", isComposing: false, keyCode: 13 }));
    flushPendingWork();
    assert.deepEqual(renamed, ["新项目名称"]);

    // Open Add Project form and test addPath input.
    const addTrigger = container.querySelector('[data-workspace-add-trigger="true"]');
    assert.ok(addTrigger, "expected add project trigger");
    addTrigger.dispatchEvent(new FakeEvent("click", {}, true));
    flushPendingWork();

    const addPathInput = container.querySelector('[data-add-project-field="path"]');
    assert.ok(addPathInput, "expected add project path input");
    setInputValue(addPathInput, "/Users/test/Projects/新仓库");
    flushPendingWork();

    dispatchImeAndNormal(addPathInput, "Enter", {}, (label) => {
      assert.equal(registered.length, 0, `IME ${label} must not submit add-project path`);
    });

    addPathInput.dispatchEvent(makeKeyEvent({ key: "Enter", isComposing: false, keyCode: 13 }));
    flushPendingWork();
    assert.deepEqual(registered, ["/Users/test/Projects/新仓库"]);

    root.unmount();
  }),
);
