/**
 * Full Shell Workflow Tests over the Standalone Mount (`D013`, `WOS-88`).
 *
 * Mounts the real `WikiWebShell` — all 40k+ lines of shell, design system, and views — through
 * `mountStandaloneWikiWeb` into the fake DOM. This is the strongest offline proof we have that:
 *
 * 1. The shared UI renders with **zero** npm React (the `react` specifier is aliased to this
 *    package's own reconciler by `scripts/test-runtime.mjs`).
 * 2. The whole component tree satisfies hook-order discipline across repeated re-renders — the
 *    reconciler's hook-count guard throws otherwise
 *    (`hooks-after-early-returns-bypass-naive-vnode-harness` class of bug).
 * 3. Container-driven compact mode flips at `<= 720px` for a 320–380px Activity Bar sidebar, which
 *    `@media` alone cannot detect.
 * 4. `StandaloneMountHandle` (`update` / `focusTarget` / `setColorScheme` / `unmount`) behaves.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type {
  HarvesterScheduleHint,
  NodeCatalogItem,
  TelemetryCatchUpResult,
  WikiNode,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizRpcTransport,
  WorkspaceStatusResult,
  WorkspaceSummary,
} from "../src/contracts.js";
import { createWikiWizRpcClient } from "../src/index.js";
import { WIKIWEB_STYLE_TAG_ID } from "../src/shell/styles.js";
import {
  flushPendingWork,
  mountStandaloneWikiWeb,
} from "../src/standalone-dom.js";
import {
  asDocument,
  asNode,
  FakeElement,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

const SCHEDULE: HarvesterScheduleHint = {
  label: "Daily harvest",
  localScheduleLabel: "06:00",
  rrule: "FREQ=DAILY;BYHOUR=6;BYMINUTE=0",
  taskTitle: "Daily harvest",
  scheduled: true,
};

const WORKSPACE: WorkspaceSummary = {
  workspaceId: "ws-1",
  name: "Demo",
  role: "product-workspace",
  workspacePath: "/demo",
  canonicalRef: "refs/heads/main",
  commitSha: "b5f07e7",
  inheritedCommitSha: null,
  nodeCount: 0,
  inheritedNodeCount: 0,
  pendingProposalCount: 0,
  needsReviewCount: 0,
  unresolvedMissCount: 0,
};

const STATUS: WorkspaceStatusResult = {
  activeScopeMode: "unified-wizos",
  currentWorkspace: WORKSPACE,
  availableWorkspaces: [WORKSPACE],
  initialized: true,
};

const CATCH_UP: TelemetryCatchUpResult = {
  workspaceId: "ws-1",
  pendingProposals: [],
  pendingTargetNodeIds: [],
  blindSpotClusters: [],
  unresolvedMissCount: 0,
  recentCertifications: [],
  recentReviewEvents: [],
  latestHarvesterRun: null,
  latestMetabolismRun: null,
  harvesterSchedule: SCHEDULE,
  attentionCount: 0,
};

/**
 * A typed RPC client backed by an in-memory transport, so the shell exercises the real
 * `WikiWizRpcClient` surface rather than a hand-rolled object with missing methods.
 */
function createMockRpc(options: {
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly nodesById?: Readonly<Record<string, WikiNode>>;
} = {}): { client: ReturnType<typeof createWikiWizRpcClient>; methods: string[] } {
  const methods: string[] = [];
  const catalogItems = options.catalogItems ?? [];
  const nodesById = options.nodesById ?? {};
  const transport: WikiWizRpcTransport = {
    async send(request: WikiWizRpcRequest): Promise<WikiWizRpcResponse> {
      methods.push(request.method);
      const id = request.id;
      const respond = (result: unknown): WikiWizRpcResponse =>
        ({ ok: true, id, result }) as WikiWizRpcResponse;
      switch (request.method) {
        case "workspace.status":
          return respond({
            ...STATUS,
            currentWorkspace: { ...WORKSPACE, nodeCount: catalogItems.length },
            availableWorkspaces: [{ ...WORKSPACE, nodeCount: catalogItems.length }],
          });
        case "nodes.list":
          return respond({
            workspaceId: "ws-1",
            sourceRef: "refs/heads/main",
            commitSha: "b5f07e7",
            totalCount: catalogItems.length,
            items: catalogItems,
          });
        case "nodes.get": {
          const nodeId = String((request.params as { nodeId?: string } | undefined)?.nodeId ?? "");
          const node = nodesById[nodeId];
          return respond({
            workspaceId: "ws-1",
            sourceRef: "refs/heads/main",
            commitSha: "b5f07e7",
            node: node ?? null,
            outboundLinks: [],
            inboundLinks: [],
            pendingProposals: [],
          });
        }
        case "telemetry.catchUp":
          return respond(CATCH_UP);
        case "proposals.list":
          return respond({ proposals: [], totalCount: 0, pendingCount: 0 });
        case "graph.impact":
          return respond({
            nodes: [],
            edges: [],
            anomalies: {
              stalenessCascades: [],
              unresolvedContradictions: [],
              supersededTombstones: [],
              unaddressedProblemIds: [],
            },
          });
        case "ai.settings.get":
          return respond({ settings: null, models: [], selection: null });
        default:
          return respond({});
      }
    },
  };
  return { client: createWikiWizRpcClient({ transport }), methods };
}

function mountShell(options: {
  width: number;
  catalogItems?: readonly NodeCatalogItem[];
  nodesById?: Readonly<Record<string, WikiNode>>;
}) {
  const globals = installFakeGlobals({ width: options.width });
  const container = new FakeElement("div");
  container.clientWidth = options.width;
  const { client, methods } = createMockRpc({
    ...(options.catalogItems !== undefined ? { catalogItems: options.catalogItems } : {}),
    ...(options.nodesById !== undefined ? { nodesById: options.nodesById } : {}),
  });
  const handle = mountStandaloneWikiWeb(asNode(container), {
    rpc: client,
    host: { surface: "full-page", locale: "en" },
  });
  return { globals, container, handle, client, methods };
}

function shellRoot(container: FakeElement): FakeElement {
  const root = container.children[0];
  assert.ok(root, "the mount must create a root element");
  return root;
}

test("mountStandaloneWikiWeb renders the shared shell and injects its stylesheet", () => {
  const { globals, container, handle } = mountShell({ width: 1440 });
  try {
    flushPendingWork();
    const root = shellRoot(container);
    assert.equal(root.getAttribute("data-wikiwiz-shell"), "true");
    assert.equal(root.getAttribute("data-wikiweb-shell"), "true");
    assert.equal(root.getAttribute("data-ww-surface"), "full-page");
    assert.equal(root.getAttribute("data-ww-compact"), "false");

    const styleTags = globals.document.head.querySelectorAll(
      `style[data-plugin-css="${WIKIWEB_STYLE_TAG_ID}"]`,
    );
    assert.equal(styleTags.length, 1, "shell stylesheet must be injected exactly once");
    assert.ok((styleTags[0]?.textContent ?? "").length > 1000, "stylesheet must carry real CSS");
  } finally {
    handle.unmount();
    globals.restore();
  }
});

test("compact mode is container-driven: 340px Activity Bar sidebar vs 1440px desktop", () => {
  const narrow = mountShell({ width: 340 });
  try {
    flushPendingWork();
    assert.equal(
      shellRoot(narrow.container).getAttribute("data-ww-compact"),
      "true",
      "a 340px container must enter compact mode even though the window is 1440px",
    );
  } finally {
    narrow.handle.unmount();
    narrow.globals.restore();
  }

  const wide = mountShell({ width: 1440 });
  try {
    flushPendingWork();
    assert.equal(
      shellRoot(wide.container).getAttribute("data-ww-compact"),
      "false",
      "a 1440px container keeps the full three-tier desktop layout",
    );
  } finally {
    wide.handle.unmount();
    wide.globals.restore();
  }
});

test("the full shell tree survives repeated re-renders (hook-order discipline)", () => {
  const { globals, container, handle, methods } = mountShell({ width: 1440 });
  try {
    flushPendingWork();
    const root = shellRoot(container);

    // If any component in the 40k-line tree changed its hook count on a later pass, the reconciler's
    // guard would throw here instead of silently corrupting hook slots.
    handle.setColorScheme("light");
    flushPendingWork();
    handle.update({ initialWorkspacePath: "/demo" });
    flushPendingWork();
    handle.focusTarget({ kind: "catchup" });
    flushPendingWork();
    handle.focusTarget({ kind: "primer" });
    flushPendingWork();

    assert.equal(shellRoot(container), root, "imperative updates patch in place, never remount");
    assert.ok(methods.includes("workspace.status"), "the shell loads workspace status through the RPC client");
  } finally {
    handle.unmount();
    globals.restore();
  }
});

test("setColorScheme stamps the container for harness theme mapping", () => {
  const { globals, container, handle } = mountShell({ width: 1440 });
  try {
    flushPendingWork();
    handle.setColorScheme("high-contrast");
    flushPendingWork();
    assert.equal(container.getAttribute("data-ww-color-scheme"), "high-contrast");
  } finally {
    handle.unmount();
    globals.restore();
  }
});

test("unmount removes the shell DOM and every injected style tag", () => {
  const { globals, container, handle } = mountShell({ width: 1440 });
  try {
    flushPendingWork();
    assert.ok(container.childNodes.length > 0);
    assert.ok(
      globals.document.head.querySelectorAll(
        `style[data-plugin-css="${WIKIWEB_STYLE_TAG_ID}"]`,
      ).length > 0,
    );

    handle.unmount();

    assert.equal(container.childNodes.length, 0, "container must be emptied on unmount");
    assert.equal(
      globals.document.head.querySelectorAll(
        `style[data-plugin-css="${WIKIWEB_STYLE_TAG_ID}"]`,
      ).length,
      0,
      "the shell stylesheet must be disposed with the mount",
    );
  } finally {
    globals.restore();
  }
});

test("mount requires a container node and an rpc client", () => {
  const globals = installFakeGlobals();
  try {
    const container = new FakeElement("div");
    assert.throws(
      () => mountStandaloneWikiWeb(asNode(container), {} as never),
      /options\.rpc is required/u,
    );
    assert.throws(
      () => mountStandaloneWikiWeb(null as unknown as Node, { rpc: createMockRpc().client }),
      /a container node is required/u,
    );
    assert.ok(asDocument(globals.document));
  } finally {
    globals.restore();
  }
});

test("live WikiWebShell graduates shipped strategic bets into Foundations, updates breadcrumbs, hides empty Future direction, and folds singleton topics (WOS-193)", async () => {
  const makeItem = (
    overrides: Partial<NodeCatalogItem> & Pick<NodeCatalogItem, "id" | "title" | "type">,
  ): NodeCatalogItem => ({
    layer: "what-and-how",
    status: "active-truth",
    owners: ["john"],
    scopes: ["domain:ui-architecture"],
    invariants: {},
    needsReview: false,
    inherited: false,
    isLocal: true,
    originKind: "local",
    workspaceId: "ws-1",
    relativePath: `wiki/${overrides.id}.md`,
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: `[${overrides.id}] Summary.`,
    l0Tokens: 16,
    l1Tokens: 60,
    l2Tokens: 200,
    outboundEdgeCount: 0,
    inboundEdgeCount: 0,
    ...overrides,
  });

  const shippedBetItem = makeItem({
    id: "bet-shipped-onboarding",
    title: "Strategic Bet: Existing-project onboarding",
    navTitle: "Existing-project onboarding",
    type: "strategic-bet",
    layer: "choices",
    delivery: "shipped",
    topic: "Strategy & mission",
    relativePath: "wiki/strategic-bets/bet-shipped-onboarding.md",
  });
  const shippedBetNode: WikiNode = {
    id: shippedBetItem.id,
    title: shippedBetItem.title,
    type: "strategic-bet",
    status: "active-truth",
    delivery: "shipped",
    navTitle: shippedBetItem.navTitle,
    topic: shippedBetItem.topic,
    owners: ["john"],
    scopes: ["domain:ui-architecture"],
    invariants: {},
    links: {},
    body: "# Existing-project onboarding\n\nShipped strategic bet.\n",
    rawMarkdown: "---\nid: bet-shipped-onboarding\ntype: strategic-bet\nstatus: active-truth\ndelivery: shipped\n---\n\n# Existing-project onboarding\n\nShipped strategic bet.\n",
    wikilinks: [],
    provenance: {
      workspaceId: "ws-1",
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: "b5f07e7",
      blobSha: null,
      contentSha256: shippedBetItem.contentSha256,
      relativePath: shippedBetItem.relativePath,
    },
  };

  const catalogItems: readonly NodeCatalogItem[] = [
    makeItem({
      id: "vision-demo",
      title: "Vision: Demo Mission",
      navTitle: "Vision & goals",
      type: "vision",
      layer: "why",
      topic: "Strategy & mission",
    }),
    shippedBetItem,
    makeItem({
      id: "D001-storage",
      title: "D001: Storage",
      navTitle: "D001 · Storage",
      type: "decision",
      layer: "choices",
      status: "ratified-decision",
      topic: "Core engine",
    }),
    makeItem({
      id: "D002-ontology",
      title: "D002: Ontology",
      navTitle: "D002 · Ontology",
      type: "decision",
      layer: "choices",
      status: "ratified-decision",
      topic: "Core engine",
    }),
    makeItem({
      id: "D099-singleton",
      title: "D099: Singleton governance ruling",
      navTitle: "D099 · Singleton ruling",
      type: "decision",
      layer: "choices",
      status: "ratified-decision",
      scopes: ["domain:governance"],
    }),
  ];

  const { globals, container, handle } = mountShell({
    width: 1440,
    catalogItems,
    nodesById: { [shippedBetNode.id]: shippedBetNode },
  });
  try {
    for (let i = 0; i < 6; i += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      flushPendingWork();
    }

    // 1. Future direction hides when only shipped strategic bets exist; shipped bet is in Foundations
    assert.equal(container.querySelector('[data-spine-chapter="future-direction"]'), null);
    const shippedRow = container.querySelector('[data-spine-doc="bet-shipped-onboarding"]');
    assert.ok(shippedRow, "shipped strategic bet must render inside default-open Foundations");
    assert.equal(shippedRow.getAttribute("data-settled-baseline"), "true");

    // 2. Clicking the shipped strategic bet sets top stage breadcrumb chapter to "Foundations"
    shippedRow.click();
    for (let i = 0; i < 4; i += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      flushPendingWork();
    }
    const breadcrumbChapter = container
      .querySelectorAll("span")
      .find((el) => (el.getAttribute("class") ?? "").includes("ww-breadcrumb-chapter"));
    assert.ok(breadcrumbChapter, "expected breadcrumb chapter element for opened document");
    assert.equal(
      breadcrumbChapter.textContent,
      "Foundations",
      "top breadcrumb chapter must match Foundations for a shipped strategic bet",
    );

    // 3. Expanding Decisions keeps Core engine (2) collapsed and folds D099 directly with zero 1-item folder
    const decisionsToggle = container.querySelector('[data-spine-chapter-toggle="decisions"]');
    assert.ok(decisionsToggle);
    decisionsToggle.click();
    flushPendingWork();
    assert.ok(
      container.querySelector('[data-spine-topic-toggle-key="decisions/topic:core-engine"]'),
    );
    assert.equal(
      container.querySelector('[data-spine-topic-toggle-key="decisions/topic:governance"]'),
      null,
    );
    assert.ok(container.querySelector('[data-spine-doc="D099-singleton"]'));
  } finally {
    handle.unmount();
    globals.restore();
  }
});
