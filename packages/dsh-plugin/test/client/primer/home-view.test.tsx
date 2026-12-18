/**
 * Offline Unit Suite for the governed Narrative `Home` view (`D009`, `WOS-59`).
 *
 * Verifies the locked `HomeViewProps` contract in `src/contracts/views.ts`:
 * - `Home` header with zero `"A calm orientation..."` subheader, zero primer snippet lists,
 *   zero reading-path link-farm cards, and zero vanity document-count bars.
 * - Canonical `wiki/home.md` fetched by `nodeId: "home"` and rendered as Markdown with interactive
 *   `[[wikilink]]` navigation across `History`, `Principles and values`, `Current state`,
 *   and `Future direction`.
 * - `renderInlineProposals(homeNode, sectionAnchorId)` mounted at the top and under each `##`
 *   section for inline Before/After review (`D007`).
 * - Quiet `Edit` WYSIWYG handoff, single-line `Review pending changes (N) ->` prompt, and the
 *   1-click `home.bootstrap` empty state with loading/error resilience.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { slugifySectionAnchor } from "@wikiwiz/ui/design-system/human-labels.js";
import { HomeView } from "@wikiwiz/ui/views/primer";
import { HOME_NODE_ID } from "../../../src/contracts/rpc.js";
import type {
  HomeBootstrapResult,
  NodeCatalogItem,
  NodeGetParams,
  NodeGetResult,
  TelemetryCatchUpResult,
  WikiNode,
} from "../../../src/contracts/rpc.js";
import type {
  WikiWebActiveScope,
  WikiWebNavigationActions,
  WikiWizRpcClient,
} from "../../../src/contracts/views.js";
import { mountTestComponent, type MountedTestTree } from "../../helpers/vnode-harness.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SCOPE: WikiWebActiveScope = {
  mode: "workspace",
  workspacePath: "/Users/test/WizOS/WikiWiz",
  workspaceSummary: null,
};

const HOME_BODY = [
  "# Home",
  "",
  "WikiWiz is the shared knowledge base for WizOS ([[vision-wikiwiz]]).",
  "",
  "## History",
  "",
  "It started as a typed Markdown vault on main.",
  "",
  "## Principles and values",
  "",
  "We write for a Day-1 teammate in plain English.",
  "",
  "## Current state",
  "",
  "Today it ships a calm reader and a WYSIWYG editor.",
  "",
  "## Future direction",
  "",
  "It will federate shared context across vaults.",
].join("\n");

const HOME_NODE: WikiNode = {
  id: HOME_NODE_ID,
  type: "playbook",
  status: "active-truth",
  delivery: "shipped",
  navTitle: "Home",
  topic: "Strategy & mission",
  owners: ["john"],
  scopes: ["domain:wizos", "surface:dsh-web-gui"],
  invariants: {},
  links: { "derives-from": ["vision-wikiwiz"] },
  title: "Home",
  body: HOME_BODY,
  rawMarkdown: `---\nid: home\ntype: playbook\n---\n${HOME_BODY}`,
  wikilinks: ["vision-wikiwiz"],
  provenance: {
    workspaceId: "wikiwiz",
    vaultRole: "product-workspace",
    inherited: false,
    sourceRef: "refs/heads/main",
    commitSha: "b".repeat(40),
    blobSha: "c".repeat(40),
    contentSha256: "d".repeat(64),
    relativePath: "wiki/home.md",
  },
};

const VISION_ITEM: NodeCatalogItem = {
  id: "vision-wikiwiz",
  title: "Vision: Shared Epistemic Memory",
  navTitle: "Vision & goals",
  type: "vision",
  layer: "why",
  status: "active-truth",
  delivery: "shipped",
  owners: ["john"],
  scopes: ["domain:wizos"],
  invariants: {},
  needsReview: false,
  inherited: false,
  workspaceId: "wikiwiz",
  relativePath: "wiki/vision/vision-wikiwiz.md",
  contentSha256: "a".repeat(64),
  governanceZone: "human-ratified",
  l0Signature: "[vision-wikiwiz] signature",
  l1Summary: "Every WizOS agent shares one canonical, human-ratified memory.",
  l0Tokens: 20,
  l1Tokens: 80,
  l2Tokens: 340,
  outboundEdgeCount: 1,
  inboundEdgeCount: 1,
};

const CATALOG_INDEX = new Map<string, NodeCatalogItem>([[VISION_ITEM.id, VISION_ITEM]]);

const BOOTSTRAP_RESULT: HomeBootstrapResult = {
  workspaceId: "wikiwiz",
  targetNodeId: HOME_NODE_ID,
  targetRelativePath: "wiki/home.md",
  draftMarkdown: `---\nid: home\ntype: playbook\nstatus: active-truth\n---\n\n# Home\n\n## History\n\nA first draft.\n`,
  synthesisMode: "deterministic-template",
  sourceNodeCount: 3,
  sourceNodeIds: ["vision-wikiwiz"],
  wordCount: 120,
};

const NAVIGATION: WikiWebNavigationActions = {
  openAtlas: () => {},
  openInbox: () => {},
  openLineage: () => {},
  openLens: () => {},
  refreshWorkspaceStatus: async () => {},
};

function nodeResult(node: WikiNode | null): NodeGetResult {
  return {
    node,
    digest: null,
    outboundEdges: [],
    inboundEdges: [],
    inboundWikilinks: [],
    governanceZone: null,
  };
}

interface MockRpcOptions {
  readonly node?: WikiNode | null;
  readonly getNodeError?: Error;
  readonly bootstrap?: () => Promise<HomeBootstrapResult>;
}

interface MockRpc extends WikiWizRpcClient {
  readonly getNodeCalls: NodeGetParams[];
  readonly bootstrapCalls: Record<string, unknown>[];
}

function makeRpc(options: MockRpcOptions = {}): MockRpc {
  const getNodeCalls: NodeGetParams[] = [];
  const bootstrapCalls: Record<string, unknown>[] = [];
  const rpc = {
    getNodeCalls,
    bootstrapCalls,
    async getNode(params: NodeGetParams): Promise<NodeGetResult> {
      getNodeCalls.push(params);
      if (options.getNodeError) {
        throw options.getNodeError;
      }
      return nodeResult(options.node === undefined ? HOME_NODE : options.node);
    },
    async call(method: string, params: Record<string, unknown>): Promise<unknown> {
      if (method !== "home.bootstrap") {
        throw new Error(`unexpected rpc method ${method}`);
      }
      bootstrapCalls.push(params);
      if (options.bootstrap) {
        return options.bootstrap();
      }
      return BOOTSTRAP_RESULT;
    },
  };
  return rpc as unknown as MockRpc;
}

function baseProps(overrides: Record<string, unknown> = {}): Record<string, any> {
  return {
    rpc: makeRpc(),
    scope: SCOPE,
    locale: "en",
    t: (key: string) => key,
    navigation: NAVIGATION,
    catalogIndex: CATALOG_INDEX,
    onSelectDocument: () => {},
    onOpenCatchUp: () => {},
    ...overrides,
  };
}

async function mountHome(
  overrides: Record<string, unknown> = {},
): Promise<MountedTestTree<Record<string, any>>> {
  const mounted = mountTestComponent(HomeView as any, baseProps(overrides));
  await mounted.flushEffects();
  await mounted.flushEffects();
  return mounted;
}

/** Settles promise handlers and effects that the click-driven RPC promises schedule. */
async function settle(
  mounted: MountedTestTree<Record<string, any>>,
): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await mounted.flushEffects();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await mounted.flushEffects();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("HomeView — governed Narrative Home (`D009`, `WOS-59`)", () => {
  it("fetches canonical `wiki/home.md` and renders a clean Home header with no primer clutter", async () => {
    const rpc = makeRpc();
    const mounted = await mountHome({ rpc });

    assert.equal(rpc.getNodeCalls.length, 1);
    assert.equal(rpc.getNodeCalls[0]?.nodeId, HOME_NODE_ID);
    assert.equal(rpc.getNodeCalls[0]?.scopeMode, "workspace");
    assert.equal(rpc.getNodeCalls[0]?.workspacePath, SCOPE.workspacePath);

    assert.ok(mounted.findByAttr("data-home-view", "true"));
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-home-heading", "title")),
      "Home",
    );

    const text = mounted.textContent();
    assert.ok(
      !text.includes("A calm orientation"),
      "the retired `viewLede` subheader must never render",
    );
    assert.equal(mounted.findByAttr("data-primer-view", "true"), null);
    assert.equal(mounted.findAll((el) => "data-primer-section" in el.props).length, 0);
    assert.equal(mounted.findAll((el) => "data-primer-decision" in el.props).length, 0);
    assert.equal(mounted.findAll((el) => "data-primer-reading-path" in el.props).length, 0);
    assert.equal(
      mounted.findAll((el) => "data-primer-status-shipped" in el.props).length,
      0,
    );
    assert.equal(
      mounted.findAll((el) => "data-primer-status-total" in el.props).length,
      0,
    );

    for (const heading of [
      "History",
      "Principles and values",
      "Current state",
      "Future direction",
    ]) {
      assert.match(text, new RegExp(heading), `${heading} must render from canonical body`);
    }
    assert.ok(!text.includes("# Home"), "the duplicate leading H1 must be stripped");
    assert.equal(mounted.findByAttr("data-home-state", "loading"), null);

    mounted.unmount();
  });

  it("renders interactive wikilinks resolved through the shared catalog index and opens margin peeks on hover", async () => {
    const selected: string[] = [];
    const mounted = await mountHome({
      onSelectDocument: (nodeId: string) => selected.push(nodeId),
    });

    const chip = mounted.findByAttr("data-atlas-wikilink", "vision-wikiwiz");
    assert.ok(chip, "[[vision-wikiwiz]] must render as an interactive chip");
    assert.match(mounted.textContent(chip), /Vision & goals/);
    assert.equal(mounted.findByAttr("data-home-margin-peek", "vision-wikiwiz"), null);

    // Hovering opens the right-margin peek card with human title, L1 summary, Close, and Open full ->
    chip.props.onMouseEnter();
    await mounted.flushEffects();
    const peek = mounted.findByAttr("data-home-margin-peek", "vision-wikiwiz");
    assert.ok(peek, "hovering a [[wikilink]] on Home must open the margin peek card");
    assert.ok(mounted.findByAttr("data-atlas-margin-peek", "vision-wikiwiz"));
    assert.match(
      mounted.textContent(mounted.findByAttr("data-atlas-peek-title", "true")),
      /Shared Epistemic Memory/,
    );
    assert.match(
      mounted.textContent(mounted.findByAttr("data-atlas-peek-thesis", "true")),
      /Every WizOS agent shares one canonical/,
    );

    // Open full -> navigates to the target document and closes the peek card
    mounted.findByAttr("data-atlas-peek-open", "vision-wikiwiz")!.props.onClick();
    await mounted.flushEffects();
    assert.deepEqual(selected, ["vision-wikiwiz"]);
    assert.equal(mounted.findByAttr("data-home-margin-peek", "vision-wikiwiz"), null);

    // Direct chip click also navigates immediately, and Close dismisses a hovered peek
    chip.props.onFocus();
    await mounted.flushEffects();
    assert.ok(mounted.findByAttr("data-home-margin-peek", "vision-wikiwiz"));
    mounted.findByAttr("data-home-peek-close", "true")!.props.onClick();
    await mounted.flushEffects();
    assert.equal(mounted.findByAttr("data-home-margin-peek", "vision-wikiwiz"), null);

    chip.props.onClick();
    assert.deepEqual(selected, ["vision-wikiwiz", "vision-wikiwiz"]);

    mounted.unmount();
  });

  it("hydrates wikilink titles from catalogItems when the shell passes no catalogIndex", async () => {
    const mounted = await mountHome({
      catalogIndex: undefined,
      catalogItems: [VISION_ITEM],
    });

    const chip = mounted.findByAttr("data-atlas-wikilink", "vision-wikiwiz");
    assert.ok(chip);
    assert.match(mounted.textContent(chip), /Vision & goals/);
    mounted.unmount();
  });

  it("hands the canonical node to the WYSIWYG editor through the quiet Edit action", async () => {
    const edits: WikiNode[] = [];
    const mounted = await mountHome({
      onEditHomeNode: (node: WikiNode) => edits.push(node),
    });

    const edit = mounted.findByAttr("data-home-action", "edit");
    assert.ok(edit, "Edit must render whenever wiki/home.md exists");
    assert.match(mounted.textContent(edit), /^Edit$/);

    edit.props.onClick();
    assert.deepEqual(edits, [HOME_NODE]);

    mounted.unmount();
  });

  it("mounts inline proposal slots at the top and beneath every ## section", async () => {
    const calls: (string | null)[] = [];
    const currentStateAnchor = slugifySectionAnchor("Current state", 2);
    const renderInlineProposals = (
      node: WikiNode,
      sectionAnchorId?: string | null,
    ) => {
      assert.equal(node.id, HOME_NODE_ID);
      calls.push(sectionAnchorId ?? null);
      if (sectionAnchorId == null) {
        return <div data-home-test-hunk="top" />;
      }
      if (sectionAnchorId === currentStateAnchor) {
        return <div data-home-test-hunk="current-state" />;
      }
      return null;
    };

    const mounted = await mountHome({ renderInlineProposals });

    assert.ok(calls.includes(null), "top-of-article slot must mount with `null`");
    assert.ok(
      calls.includes(currentStateAnchor),
      "the Current state section anchor must request its own proposals",
    );
    assert.deepEqual(
      [...new Set(calls)].sort(),
      [
        null,
        slugifySectionAnchor("History", 0),
        slugifySectionAnchor("Principles and values", 1),
        currentStateAnchor,
        slugifySectionAnchor("Future direction", 3),
      ].sort((left, right) => String(left).localeCompare(String(right))),
    );

    assert.ok(mounted.findByAttr("data-home-inline-proposals", "top"));
    assert.ok(
      mounted.findByAttr("data-home-section-proposals", currentStateAnchor),
      "the Current state slot must render where the heading anchor lives",
    );
    assert.ok(
      mounted.findByAttr("data-home-test-hunk", "current-state"),
      "the section slot returned by renderInlineProposals must render in place",
    );

    mounted.unmount();
  });

  it("shows a single calm Review pending changes in Inbox line only when fresh proposals await a human", async () => {
    let opens = 0;
    const mounted = await mountHome({
      unreadCatchUpCount: 0,
      onOpenCatchUp: () => {
        opens += 1;
      },
    });

    assert.equal(mounted.findByAttr("data-home-action", "open-catchup"), null);

    mounted.rerender(
      baseProps({
        unreadCatchUpCount: 4,
        onOpenCatchUp: () => {
          opens += 1;
        },
      }),
    );
    const link = mounted.findByAttr("data-home-action", "open-catchup");
    assert.ok(link);
    assert.equal(link.props["data-home-unread-count"], 4);
    const label = mounted.textContent(link);
    // `D010` (`WOS-65`): the Home pending-review link names the renamed `Inbox` stage.
    assert.match(label, /Review 4 pending changes in Inbox/);
    assert.match(label, /\u2192/);

    link.props.onClick();
    assert.equal(opens, 1);

    mounted.unmount();
  });

  it("derives the unread count from fresh proposals and ignores stale drafts", async () => {
    const catchUpData = {
      pendingProposals: [
        { baseFreshness: "fresh" },
        { baseFreshness: "fresh" },
        { baseFreshness: "stale-base" },
      ],
    } as unknown as TelemetryCatchUpResult;

    const mounted = await mountHome({ catchUpData });
    const link = mounted.findByAttr("data-home-action", "open-catchup");
    assert.ok(link);
    assert.equal(link.props["data-home-unread-count"], 2);
    mounted.unmount();
  });

  it("offers a calm 1-click bootstrap empty state when wiki/home.md is missing", async () => {
    const rpc = makeRpc({ node: null });
    const drafts: HomeBootstrapResult[] = [];
    const mounted = await mountHome({
      rpc,
      onBootstrapDraftReady: (result: HomeBootstrapResult) => drafts.push(result),
    });

    assert.ok(mounted.findByAttr("data-home-state", "empty"));
    assert.equal(mounted.findByAttr("data-home-action", "edit"), null);
    assert.match(mounted.textContent(), /no Home story yet/);

    const bootstrap = mounted.findByAttr("data-home-action", "bootstrap");
    assert.ok(bootstrap);
    assert.match(mounted.textContent(bootstrap), /Draft Home from knowledge base/);
    assert.match(mounted.textContent(bootstrap), /\u2726/);

    bootstrap.props.onClick();
    await settle(mounted);

    assert.deepEqual(rpc.bootstrapCalls, [
      { scopeMode: "workspace", workspacePath: SCOPE.workspacePath },
    ]);
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0], BOOTSTRAP_RESULT);

    mounted.unmount();
  });

  it("shows bootstrap loading state and recovers cleanly from an RPC error", async () => {
    let resolveFirst: (value: HomeBootstrapResult) => void = () => {};
    const firstAttempt = new Promise<HomeBootstrapResult>((resolve) => {
      resolveFirst = resolve;
    });
    let attempt = 0;
    const rpc = makeRpc({
      node: null,
      bootstrap: () => {
        attempt += 1;
        if (attempt === 1) {
          return firstAttempt;
        }
        if (attempt === 2) {
          return Promise.reject(new Error("synthesis offline"));
        }
        return Promise.resolve(BOOTSTRAP_RESULT);
      },
    });
    const drafts: HomeBootstrapResult[] = [];
    const mounted = await mountHome({
      rpc,
      onBootstrapDraftReady: (result: HomeBootstrapResult) => drafts.push(result),
    });

    const button = mounted.findByAttr("data-home-action", "bootstrap");
    assert.ok(button);
    button.props.onClick();
    await settle(mounted);

    const loading = mounted.findByAttr("data-home-action", "bootstrap");
    assert.equal(loading?.props.disabled, true);
    assert.match(mounted.textContent(loading), /Drafting Home/);

    resolveFirst(BOOTSTRAP_RESULT);
    await settle(mounted);
    assert.equal(drafts.length, 1);

    // Second attempt fails: the calm inline error appears and the action stays retryable.
    const retry = mounted.findByAttr("data-home-action", "bootstrap");
    assert.ok(retry);
    retry.props.onClick();
    await settle(mounted);
    assert.ok(mounted.findByAttr("data-home-bootstrap-error", "true"));
    assert.equal(drafts.length, 1);
    assert.equal(
      mounted.findByAttr("data-home-action", "bootstrap")?.props.disabled,
      false,
    );

    // Third attempt succeeds and hands the draft to the shell.
    const finalRetry = mounted.findByAttr("data-home-action", "bootstrap");
    assert.ok(finalRetry);
    finalRetry.props.onClick();
    await settle(mounted);
    assert.equal(drafts.length, 2);
    assert.equal(mounted.findByAttr("data-home-bootstrap-error", "true"), null);

    mounted.unmount();
  });

  it("stays calm when the canonical Home node cannot be loaded", async () => {
    const mounted = await mountHome({
      rpc: makeRpc({ getNodeError: new Error("network down") }),
    });

    assert.ok(mounted.findByAttr("data-home-state", "error"));
    assert.equal(mounted.findByAttr("data-home-action", "bootstrap"), null);
    assert.match(mounted.textContent(), /Home could not be loaded/);
    assert.ok(!mounted.textContent().includes("network down"));

    mounted.unmount();
  });

  it("refetches canonical Home after external refresh nonces", async () => {
    const rpc = makeRpc();
    const mounted = await mountHome({ rpc });
    assert.equal(rpc.getNodeCalls.length, 1);

    mounted.rerender(baseProps({ rpc, externalRefreshNonce: 1 }));
    await settle(mounted);
    assert.equal(rpc.getNodeCalls.length, 2);

    mounted.unmount();
  });

  it("localizes the Home header, Edit action, and bootstrap empty state in zh-CN", async () => {
    const mounted = await mountHome({
      locale: "zh-CN",
      rpc: makeRpc({ node: null }),
    });

    assert.equal(
      mounted.textContent(mounted.findByAttr("data-home-heading", "title")),
      "主页",
    );
    const bootstrap = mounted.findByAttr("data-home-action", "bootstrap");
    assert.ok(bootstrap);
    assert.match(mounted.textContent(bootstrap), /从知识库起草主页/);

    const ready = await mountHome({ locale: "zh-CN" });
    assert.equal(
      mounted.textContent(ready.findByAttr("data-home-action", "edit")),
      "编辑",
    );

    mounted.unmount();
    ready.unmount();
  });
});
