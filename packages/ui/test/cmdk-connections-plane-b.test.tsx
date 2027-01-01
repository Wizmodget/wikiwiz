/**
 * WOS-141: Cross-Vault Search Provenance, Plane B `Ask in chat →` Handoff,
 * Honest `Simplify` Visibility & Clean Local `System flow` (`D021` + `D023`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import { measureToolPrunerBudget } from "@wikiwiz/runtime/contracts";
import type {
  AiChatHandoffPayload,
  CitedSourceSpan,
  GraphEdgeRecord,
  GraphImpactResult,
  LineageGraphNode,
  NodeCatalogItem,
  NodeGetResult,
  ProseSimplifyResult,
  SearchAskCitedResult,
  WikiNode,
  WikiWizRpcMethod,
  WikiWizRpcMethodMap,
} from "../src/contracts.js";
import type { WikiWebActiveScope, WikiWebNavigationActions, WikiWizRpcClient } from "../src/contracts.js";
import { createWikiWizRpcClient } from "../src/rpc-client.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { AtlasReaderPane, AtlasView } from "../src/views/atlas/index.js";
import { CmdkPalette } from "../src/views/cmdk/index.js";
import { WysiwygBodyEditor, WysiwygPropertiesBar } from "../src/views/wysiwyg/index.js";
import {
  isConnectedHit,
  mergeConnectedSearchHits,
  resolveAskChatHandoff,
  resolveSynthesisMode,
} from "../src/views/cmdk/model.js";
import { LineageView } from "../src/views/lineage/index.js";
import {
  filterLocalAndLinkedGraphNodes,
  groupNodesIntoFlowColumns,
  isForeignLineageNode,
} from "../src/views/lineage/model.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

// ---------------------------------------------------------------------------
// Fixtures & Helpers
// ---------------------------------------------------------------------------

const ACTIVE_WORKSPACE_PATH = "/Users/test/Projects/MobileApp";
const ORG_WORKSPACE_PATH = "/Users/test/Projects/AcmeOrg";

function makeScope(overrides: Partial<WikiWebActiveScope> = {}): WikiWebActiveScope {
  return {
    mode: "workspace",
    workspacePath: ACTIVE_WORKSPACE_PATH,
    workspaceSummary: {
      workspaceId: "mobile-app",
      name: "Mobile App",
      role: "product-workspace",
      workspacePath: ACTIVE_WORKSPACE_PATH,
      canonicalRef: "refs/heads/main",
      commitSha: null,
      inheritedCommitSha: null,
      nodeCount: 4,
      inheritedNodeCount: 0,
      pendingProposalCount: 0,
      needsReviewCount: 0,
      unresolvedMissCount: 0,
    },
    ...overrides,
  };
}

function makeCatalogItem(
  nodeId: string,
  title: string,
  type: NodeCatalogItem["type"],
  overrides: Partial<NodeCatalogItem> = {},
): NodeCatalogItem {
  return {
    id: nodeId,
    title,
    type,
    layer: "choices",
    status: type === "decision" ? "ratified-decision" : "active-truth",
    delivery: "shipped",
    owners: ["john"],
    scopes: ["domain:ui-architecture"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "mobile-app",
    relativePath: `wiki/${nodeId}.md`,
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: `${title} summary`,
    l0Tokens: 20,
    l1Tokens: 80,
    l2Tokens: 240,
    outboundEdgeCount: 1,
    inboundEdgeCount: 1,
    isLocal: true,
    owningWorkspaceId: "mobile-app",
    owningWorkspaceName: "Mobile App",
    owningWorkspacePath: ACTIVE_WORKSPACE_PATH,
    ...overrides,
  };
}

function makeWikiNode(overrides: Partial<WikiNode> = {}): WikiNode {
  const id = overrides.id ?? "spec-mobile-auth";
  const body =
    overrides.body ??
    "## Auth flow\n\nMobile App stores refresh tokens in the encrypted OS keychain.\n";
  return {
    id,
    title: overrides.title ?? "Mobile Auth Spec",
    type: overrides.type ?? "spec",
    status: overrides.status ?? "active-truth",
    owners: ["john"],
    scopes: ["domain:ui-architecture"],
    invariants: {},
    links: {},
    body,
    rawMarkdown: `---\nid: ${id}\ntype: spec\nstatus: active-truth\n---\n\n${body}`,
    wikilinks: [],
    provenance: {
      workspaceId: "mobile-app",
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
      contentSha256: "b".repeat(64),
      relativePath: `wiki/${id}.md`,
    },
    ...overrides,
  };
}

interface MockRpcConfig {
  readonly nodesList?: readonly NodeCatalogItem[];
  readonly askCited?: SearchAskCitedResult;
  readonly handoffResult?: {
    readonly dispatched: boolean;
    readonly plane: "coding-agent-handoff" | "rules-only";
    readonly mode: "host-agent" | "chat-message" | "clipboard-fallback" | "unsupported";
    readonly message: string;
    readonly copyablePrompt?: string;
  };
  readonly nodeGet?: NodeGetResult;
  readonly proseSimplify?: ProseSimplifyResult;
  readonly graphImpact?: GraphImpactResult;
}

function createMockRpc(config: MockRpcConfig = {}): {
  readonly client: WikiWizRpcClient;
  readonly calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }>;
} {
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const client = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(request: {
        readonly id: string;
        readonly method: M;
        readonly params: WikiWizRpcMethodMap[M]["params"];
      }) {
        calls.push({
          method: request.method,
          params: (request.params ?? {}) as Record<string, unknown>,
        });
        const method = request.method as string;
        if (method === "nodes.list") {
          const items = config.nodesList ?? [];
          return {
            ok: true as const,
            id: request.id,
            result: {
              workspaceId: "mobile-app",
              sourceRef: "refs/heads/main",
              commitSha: null,
              totalCount: items.length,
              items,
            },
          } as unknown as import("../src/contracts.js").WikiWizRpcResponse<M>;
        }
        if (method === "search.askCited") {
          return {
            ok: true as const,
            id: request.id,
            result:
              config.askCited ??
              ({
                workspaceId: "mobile-app",
                query: "token",
                sentences: [],
                sources: [],
                answerText: "",
                empty: true,
                prunerBudget: measureToolPrunerBudget("{}"),
              } satisfies SearchAskCitedResult),
          } as unknown as import("../src/contracts.js").WikiWizRpcResponse<M>;
        }
        if (method === "ai.handoffAction") {
          return {
            ok: true as const,
            id: request.id,
            result: config.handoffResult ?? {
              dispatched: true,
              plane: "coding-agent-handoff",
              mode: "chat-message",
              message: "Sent to chat",
            },
          } as unknown as import("../src/contracts.js").WikiWizRpcResponse<M>;
        }
        if (method === "nodes.get") {
          return {
            ok: true as const,
            id: request.id,
            result:
              config.nodeGet ??
              ({
                node: makeWikiNode(),
                digest: null,
                outboundEdges: [],
                inboundEdges: [],
                inboundWikilinks: [],
                governanceZone: "human-ratified",
              } satisfies NodeGetResult),
          } as unknown as import("../src/contracts.js").WikiWizRpcResponse<M>;
        }
        if (method === "prose.simplify") {
          return {
            ok: true as const,
            id: request.id,
            result:
              config.proseSimplify ??
              ({
                workspaceId: "mobile-app",
                originalPassage: "Original text",
                simplifiedPassage: "Original text",
                synthesisMode: "unavailable",
                plane: "rules-only",
                available: false,
                reason: "No direct Plane B model active",
                prunerBudget: measureToolPrunerBudget("{}"),
              } satisfies ProseSimplifyResult),
          } as unknown as import("../src/contracts.js").WikiWizRpcResponse<M>;
        }
        if (method === "graph.impact") {
          return {
            ok: true as const,
            id: request.id,
            result:
              config.graphImpact ??
              ({
                workspaceId: "mobile-app",
                sourceRef: "refs/heads/main",
                commitSha: null,
                focalNodeId: null,
                maxHops: 2,
                nodes: [],
                edges: [],
                anomalies: {
                  stalenessCascades: [],
                  unresolvedContradictions: [],
                  supersededTombstones: [],
                  unaddressedProblemIds: [],
                },
              } satisfies GraphImpactResult),
          } as unknown as import("../src/contracts.js").WikiWizRpcResponse<M>;
        }
        return {
          ok: false as const,
          id: request.id,
          error: { code: "UNKNOWN_METHOD" as const, message: method },
        } as unknown as import("../src/contracts.js").WikiWizRpcResponse<M>;
      },
    },
  });
  return { client, calls };
}

async function flushUi(cycles = 4): Promise<void> {
  for (let i = 0; i < cycles; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

function setInputText(input: FakeElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new FakeEvent("input"));
}

function dispatchKey(target: FakeElement, key: string, shiftKey = false): void {
  target.dispatchEvent(new FakeEvent("keydown", { key, shiftKey }, true));
}

// ---------------------------------------------------------------------------
// 1. Pure Model Helpers (`cmdk` & `lineage`)
// ---------------------------------------------------------------------------

test("cmdk model helpers distinguish connected hits and resolve Plane B handoff payloads", () => {
  const localItem = makeCatalogItem("local-auth", "Mobile Auth Spec", "spec");
  const connectedItem = makeCatalogItem("D003-api-tokens", "D003: API token handling", "decision", {
    isLocal: false,
    inherited: true,
    owningWorkspaceId: "acme-org",
    owningWorkspaceName: "Acme Org",
    owningWorkspacePath: ORG_WORKSPACE_PATH,
  });

  assert.equal(isConnectedHit(localItem), false);
  assert.equal(isConnectedHit(connectedItem), true);

  const merged = mergeConnectedSearchHits(
    [{ item: connectedItem, score: 70 }],
    [
      {
        ...connectedItem,
        snippet: "Tokens expire after 15 minutes",
        lexicalScore: 8.5,
      },
    ],
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.snippet, "Tokens expire after 15 minutes");

  const handoffResult: SearchAskCitedResult = {
    workspaceId: "mobile-app",
    query: "token TTL",
    sentences: [],
    sources: [
      {
        citationNumber: 1,
        nodeId: "D003-api-tokens",
        title: "D003: API token handling",
        type: "decision",
        status: "ratified-decision",
        excerpt: "Tokens expire after 15 minutes.",
        isLocal: false,
        owningWorkspaceName: "Acme Org",
        owningWorkspacePath: ORG_WORKSPACE_PATH,
      },
    ],
    answerText: "",
    empty: false,
    synthesisMode: "passages-only",
    plane: "coding-agent-handoff",
    prunerBudget: measureToolPrunerBudget("{}"),
  };
  assert.equal(resolveSynthesisMode(handoffResult), "passages-only");
  const fallbackHandoff = resolveAskChatHandoff("token TTL", handoffResult, ACTIVE_WORKSPACE_PATH);
  assert.ok(fallbackHandoff);
  assert.equal(fallbackHandoff.action, "ask-in-chat");
  assert.equal(fallbackHandoff.label, "Ask in chat →");
  assert.match(fallbackHandoff.prompt, /token TTL/);

  const rulesOnlyResult: SearchAskCitedResult = {
    ...handoffResult,
    plane: "rules-only",
  };
  assert.equal(resolveSynthesisMode(rulesOnlyResult), "passages-only");
  assert.equal(resolveAskChatHandoff("token TTL", rulesOnlyResult, ACTIVE_WORKSPACE_PATH), null);
});

test("lineage model strictly excludes unlinked foreign docs while retaining linked foreign docs", () => {
  const localVision: LineageGraphNode = {
    id: "vision-mobile",
    title: "Mobile App Vision",
    type: "vision",
    layer: "why",
    status: "active-truth",
    scopes: [],
    inherited: false,
    isLocal: true,
    workspaceId: "mobile-app",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  };
  const localSpec: LineageGraphNode = {
    id: "spec-mobile-tokens",
    title: "Mobile Token Cache",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    scopes: [],
    inherited: false,
    isLocal: true,
    workspaceId: "mobile-app",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  };
  const linkedForeignDecision: LineageGraphNode = {
    id: "D003-api-tokens",
    title: "D003: API token handling",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    scopes: [],
    inherited: true,
    isLocal: false,
    originKind: "peer-workspace",
    owningWorkspaceId: "acme-org",
    owningWorkspaceName: "Acme Org",
    owningWorkspacePath: ORG_WORKSPACE_PATH,
    workspaceId: "acme-org",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  };
  const unlinkedForeignDoc: LineageGraphNode = {
    id: "D099-org-payroll",
    title: "D099: Org payroll schedule",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    scopes: [],
    inherited: true,
    isLocal: false,
    owningWorkspaceName: "Acme Org",
    owningWorkspacePath: ORG_WORKSPACE_PATH,
    workspaceId: "acme-org",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  };
  const legacyUnlinkedForeignDoc: LineageGraphNode = {
    id: "spec-legacy-foreign",
    title: "Spec: Legacy Foreign Policy",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    scopes: [],
    inherited: true,
    originKind: "inherited-parent",
    workspaceId: "acme-org",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  };
  const foreignIslandA: LineageGraphNode = {
    id: "D101-foreign-island-a",
    title: "D101: Foreign Island A",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    scopes: [],
    inherited: true,
    isLocal: false,
    workspaceId: "acme-org",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  };
  const foreignIslandB: LineageGraphNode = {
    id: "spec-foreign-island-b",
    title: "Spec: Foreign Island B",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    scopes: [],
    inherited: true,
    isLocal: false,
    workspaceId: "acme-org",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  };

  assert.equal(isForeignLineageNode(localSpec), false);
  assert.equal(isForeignLineageNode(linkedForeignDecision), true);
  assert.equal(isForeignLineageNode(legacyUnlinkedForeignDoc), true);

  const edges: readonly GraphEdgeRecord[] = [
    {
      sourceId: "spec-mobile-tokens",
      verb: "derives-from",
      targetId: "D003-api-tokens",
      isExternalUri: false,
      ordinal: 0,
    },
    {
      sourceId: "spec-foreign-island-b",
      verb: "derives-from",
      targetId: "D101-foreign-island-a",
      isExternalUri: false,
      ordinal: 1,
    },
  ];

  const allNodes = [
    localVision,
    localSpec,
    linkedForeignDecision,
    unlinkedForeignDoc,
    legacyUnlinkedForeignDoc,
    foreignIslandA,
    foreignIslandB,
  ];
  const filtered = filterLocalAndLinkedGraphNodes(allNodes, edges);
  assert.deepEqual(
    filtered.map((n) => n.id),
    ["vision-mobile", "spec-mobile-tokens", "D003-api-tokens"],
  );

  const stage = groupNodesIntoFlowColumns(allNodes, edges);
  assert.deepEqual(
    stage.flowNodes.map((n) => n.id),
    ["vision-mobile", "D003-api-tokens", "spec-mobile-tokens"],
  );
});

// ---------------------------------------------------------------------------
// 2. CmdkPalette Cross-Vault Separation & 1-Click Jump
// ---------------------------------------------------------------------------

test("CmdkPalette separates local hits (`In <Project>`) from connected hits (`From connected projects`) with 1-click Jump and seamless keyboard navigation", async () => {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));

  try {
    const localTokenSpec = makeCatalogItem(
      "spec-mobile-tokens",
      "Spec: Token storage in Mobile App",
      "spec",
    );
    const connectedTokenDecision = makeCatalogItem(
      "D003-api-tokens",
      "D003: Token handling standard",
      "decision",
      {
        isLocal: false,
        inherited: true,
        owningWorkspaceId: "acme-org",
        owningWorkspaceName: "Acme Org",
        owningWorkspacePath: ORG_WORKSPACE_PATH,
      },
    );

    const { client } = createMockRpc({ nodesList: [localTokenSpec, connectedTokenDecision] });
    const jumped: Array<{ readonly workspacePath: string; readonly nodeId?: string }> = [];
    const selectedDocs: string[] = [];

    root.render(
      <CmdkPalette
        open={true}
        onClose={() => {}}
        rpc={client}
        scope={makeScope()}
        catalogItems={[localTokenSpec, connectedTokenDecision]}
        locale="en"
        onSelectDocument={(nodeId) => selectedDocs.push(nodeId)}
        onJumpToWorkspace={(workspacePath, nodeId) =>
          jumped.push(nodeId !== undefined ? { workspacePath, nodeId } : { workspacePath })
        }
      />,
    );
    await flushUi();

    const input = container.querySelector('[data-cmdk-input="true"]')!;
    setInputText(input, "token");
    await flushUi();

    const localGroup = container.querySelector('[data-cmdk-group="local"]');
    const connectedGroup = container.querySelector('[data-cmdk-group="connected"]');
    assert.ok(localGroup, "local hits group must render when connected hits appear");
    assert.ok(connectedGroup, "connected hits group must render");
    assert.equal(localGroup.textContent, "In Mobile App");
    assert.equal(connectedGroup.textContent, "From connected projects");

    const localRow = container.querySelector('[data-cmdk-row-id="doc:spec-mobile-tokens"]')!;
    const connectedRow = container.querySelector(
      `[data-cmdk-row-id="connected:${ORG_WORKSPACE_PATH}:D003-api-tokens"]`,
    )!;
    assert.ok(localRow);
    assert.ok(connectedRow);
    assert.equal(localRow.querySelector('[data-cmdk-origin-badge="true"]'), null);
    const originBadge = connectedRow.querySelector('[data-cmdk-origin-badge="true"]');
    assert.ok(originBadge);
    assert.equal(originBadge.textContent, "Acme Org ↗");

    // Keyboard navigation walks seamlessly from local row to connected row and executes Jump on Enter.
    const dialog = container.querySelector('[data-cmdk-dialog="true"]')!;
    assert.equal(localRow.getAttribute("data-active"), "true");
    dispatchKey(dialog, "ArrowDown");
    await flushUi(1);
    assert.equal(connectedRow.getAttribute("data-active"), "true");
    dispatchKey(dialog, "Enter");
    await flushUi(1);

    assert.deepEqual(jumped, [{ workspacePath: ORG_WORKSPACE_PATH, nodeId: "D003-api-tokens" }]);
    assert.equal(selectedDocs.length, 0);

    // Fallback: when `onJumpToWorkspace` is omitted, falls back cleanly to `onSelectDocument`.
    root.render(
      <CmdkPalette
        open={true}
        onClose={() => {}}
        rpc={client}
        scope={makeScope()}
        catalogItems={[localTokenSpec, connectedTokenDecision]}
        locale="zh-CN"
        onSelectDocument={(nodeId) => selectedDocs.push(nodeId)}
      />,
    );
    await flushUi();
    setInputText(container.querySelector('[data-cmdk-input="true"]')!, "token");
    await flushUi();

    const zhConnectedGroup = container.querySelector('[data-cmdk-group="connected"]')!;
    assert.equal(zhConnectedGroup.textContent, "来自已连接项目");
    const zhConnectedRow = container.querySelector(
      `[data-cmdk-row-id="connected:${ORG_WORKSPACE_PATH}:D003-api-tokens"]`,
    )!;
    zhConnectedRow.click();
    await flushUi(1);
    assert.deepEqual(selectedDocs, ["D003-api-tokens"]);
  } finally {
    root.unmount();
    globals.restore();
  }
});

// ---------------------------------------------------------------------------
// 3. CmdkPalette Plane B Instant Cited Passages + `Ask in chat →` Handoff
// ---------------------------------------------------------------------------

test("CmdkPalette renders 0ms cited passages with `Ask in chat →` handoff and confirmation state, plus quiet `rules-only` mode", async () => {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));

  try {
    const connectedSource: CitedSourceSpan = {
      citationNumber: 1,
      nodeId: "D003-api-tokens",
      title: "D003: Token handling standard",
      type: "decision",
      status: "ratified-decision",
      excerpt: "All API tokens rotate every 15 minutes.",
      isLocal: false,
      owningWorkspaceId: "acme-org",
      owningWorkspaceName: "Acme Org",
      owningWorkspacePath: ORG_WORKSPACE_PATH,
    };
    const handoffPayload: AiChatHandoffPayload = {
      action: "ask-in-chat",
      label: "Ask in chat →",
      prompt: "Answer using D003: All API tokens rotate every 15 minutes.",
      workspacePath: ACTIVE_WORKSPACE_PATH,
      citedNodeIds: ["D003-api-tokens"],
    };
    const handoffAskResult: SearchAskCitedResult = {
      workspaceId: "mobile-app",
      query: "token rotation",
      sentences: [],
      sources: [connectedSource],
      answerText: "",
      empty: false,
      synthesisMode: "passages-only",
      plane: "coding-agent-handoff",
      handoff: handoffPayload,
      prunerBudget: measureToolPrunerBudget("short"),
    };

    const { client, calls } = createMockRpc({ askCited: handoffAskResult });
    const receivedHandoffs: AiChatHandoffPayload[] = [];
    const jumpedSources: Array<{ readonly workspacePath: string; readonly nodeId?: string }> = [];

    // 1. Preserve clickable Search / Tab to ask chips (`WOS-129`) and trigger handoff via `onHandoffAction`.
    root.render(
      <CmdkPalette
        open={true}
        onClose={() => {}}
        rpc={client}
        scope={makeScope()}
        catalogItems={[makeCatalogItem("spec-mobile-auth", "Mobile Auth Spec", "spec")]}
        locale="en"
        onSelectDocument={() => {}}
        onJumpToWorkspace={(workspacePath, nodeId) =>
          jumpedSources.push(nodeId !== undefined ? { workspacePath, nodeId } : { workspacePath })
        }
        onHandoffAction={(handoff) => {
          receivedHandoffs.push(handoff);
        }}
      />,
    );
    await flushUi();

    setInputText(container.querySelector('[data-cmdk-input="true"]')!, "token rotation");
    await flushUi(1);
    const tabChip = container.querySelector('[data-cmdk-tab-hint="true"]')!;
    assert.ok(tabChip, "WOS-129 clickable Tab to ask chip must remain present");
    tabChip.click();
    await flushUi();

    assert.equal(container.querySelector('[data-cmdk-ask-error="true"]'), null);
    const handoffBtn = container.querySelector('[data-cmdk-ask-handoff="true"]')!;
    assert.ok(handoffBtn);
    assert.equal(handoffBtn.textContent, "Ask in chat →");

    // Source card shows connected provenance badge (`Acme Org ↗`) and jumps on click.
    const sourceCard = container.querySelector('[data-cmdk-source="D003-api-tokens"]')!;
    assert.ok(sourceCard);
    assert.equal(
      sourceCard.querySelector('[data-cmdk-origin-badge="true"]')?.textContent,
      "Acme Org ↗",
    );

    handoffBtn.click();
    await flushUi();
    assert.deepEqual(receivedHandoffs, [handoffPayload]);
    assert.equal(
      container.querySelector('[data-cmdk-ask-handoff="true"]')?.textContent,
      "Started in chat",
    );

    // Clicking the connected cited source jumps straight to Acme Org.
    sourceCard.click();
    await flushUi(1);
    assert.deepEqual(jumpedSources, [
      { workspacePath: ORG_WORKSPACE_PATH, nodeId: "D003-api-tokens" },
    ]);

    // 2. Without `onHandoffAction`, falls back to `rpc.handoffAiAction` & shows `Copied for chat` on clipboard fallback.
    const clipboardMock = createMockRpc({
      askCited: handoffAskResult,
      handoffResult: {
        dispatched: false,
        plane: "coding-agent-handoff",
        mode: "clipboard-fallback",
        message: "Copied prompt",
        copyablePrompt: handoffPayload.prompt,
      },
    });
    const copiedPrompts: string[] = [];
    root.render(
      <CmdkPalette
        open={true}
        onClose={() => {}}
        rpc={clipboardMock.client}
        scope={makeScope()}
        initialMode="ask"
        initialQuery="token rotation"
        onSelectDocument={() => {}}
        copyText={async (text) => {
          copiedPrompts.push(text);
          return true;
        }}
      />,
    );
    await flushUi();
    container.querySelector('[data-cmdk-ask-handoff="true"]')!.click();
    await flushUi();
    assert.equal(
      clipboardMock.calls.filter((c) => c.method === "ai.handoffAction").length,
      1,
    );
    // Fallback must NEVER stealth-overwrite the user's clipboard before explicit Copy click.
    assert.deepEqual(copiedPrompts, []);
    const explicitCopyBtn = container.querySelector('[data-cmdk-copy-prompt="true"]');
    assert.ok(explicitCopyBtn, "manual fallback must reveal explicit Copy prompt button");
    assert.equal(explicitCopyBtn.textContent, "Copy prompt");
    const viewPromptBtn = container.querySelector('[data-cmdk-view-prompt="true"]');
    assert.ok(viewPromptBtn, "manual fallback must reveal View prompt button");
    viewPromptBtn.click();
    await flushUi();
    assert.ok(container.querySelector('[data-cmdk-handoff-prompt="true"]'));

    explicitCopyBtn.click();
    await flushUi();
    assert.deepEqual(copiedPrompts, [handoffPayload.prompt]);
    assert.equal(explicitCopyBtn.textContent, "Copied");

    // 3. `plane === "rules-only"` with no `handoff` renders calm passages with zero error banner & no handoff button.
    const rulesOnlyRpc = createMockRpc({
      askCited: {
        ...handoffAskResult,
        plane: "rules-only",
        handoff: undefined,
      },
    });
    root.render(
      <CmdkPalette
        open={true}
        onClose={() => {}}
        rpc={rulesOnlyRpc.client}
        scope={makeScope()}
        initialMode="ask"
        initialQuery="token rotation"
        onSelectDocument={() => {}}
      />,
    );
    await flushUi();
    assert.equal(container.querySelector('[data-cmdk-ask-error="true"]'), null);
    assert.equal(container.querySelector('[data-cmdk-ask-handoff="true"]'), null);
    assert.ok(container.querySelector('[data-cmdk-passages-heading="true"]'));
    assert.ok(container.querySelector('[data-cmdk-source="D003-api-tokens"]'));
    assert.ok(calls.length >= 1);
  } finally {
    root.unmount();
    globals.restore();
  }
});

// ---------------------------------------------------------------------------
// 4. Honest `Simplify` Visibility on AtlasView & AtlasReaderPane
// ---------------------------------------------------------------------------

test("AtlasView and AtlasReaderPane quietly hide `✦ Rewrite simpler` when Plane B is unavailable or prose.simplify returns `{ available: false }`", async () => {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));

  const originalGetSelection = (globalThis as { getSelection?: unknown }).getSelection;
  (globalThis as { getSelection?: unknown }).getSelection = () => ({
    isCollapsed: false,
    rangeCount: 1,
    toString: () => "Mobile App stores refresh tokens in the encrypted OS keychain.",
    getRangeAt: () => ({
      getBoundingClientRect: () => ({
        top: 240,
        bottom: 262,
        left: 120,
        right: 460,
        width: 340,
        height: 22,
      }),
    }),
  });

  const nav: WikiWebNavigationActions = {
    openAtlas: () => {},
    openInbox: () => {},
    openLineage: () => {},
    openLens: () => {},
    refreshWorkspaceStatus: async () => {},
  };

  try {
    const { client } = createMockRpc({
      nodesList: [makeCatalogItem("spec-mobile-auth", "Mobile Auth Spec", "spec")],
      nodeGet: {
        node: makeWikiNode(),
        digest: null,
        outboundEdges: [],
        inboundEdges: [],
        inboundWikilinks: [],
        governanceZone: "human-ratified",
      },
      proseSimplify: {
        workspaceId: "mobile-app",
        originalPassage: "Mobile App stores refresh tokens in the encrypted OS keychain.",
        simplifiedPassage: "Mobile App stores refresh tokens in the encrypted OS keychain.",
        synthesisMode: "unavailable",
        plane: "rules-only",
        available: false,
        reason: "No direct fast Plane B model is active",
        prunerBudget: measureToolPrunerBudget("{}"),
      },
    });

    // 1. `planeBAvailable={false}` on AtlasView hides `✦ Rewrite simpler` quietly while preserving Edit & Copy.
    root.render(
      <AtlasView
        rpc={client}
        scope={makeScope()}
        locale="en"
        t={(k) => k}
        navigation={nav}
        selectedNodeId="spec-mobile-auth"
        onSelectNode={() => {}}
        hideCatalogPane={true}
        planeBAvailable={false}
      />,
    );
    await flushUi();

    const proseHost = container.querySelector('[data-atlas-prose-host="true"]')!;
    assert.ok(proseHost);
    proseHost.dispatchEvent(new FakeEvent("mouseup"));
    await flushUi(1);

    assert.ok(container.querySelector('[data-atlas-selection-pill="true"]'));
    assert.equal(container.querySelector('[data-atlas-selection-action="rewrite-simpler"]'), null);
    assert.ok(container.querySelector('[data-atlas-selection-action="edit-in-place"]'));
    assert.ok(container.querySelector('[data-atlas-selection-action="copy-quote"]'));

    // 2. `simplifyAvailable={false}` on AtlasReaderPane also hides it quietly.
    root.render(
      <AtlasReaderPane
        rpc={client}
        scope={makeScope()}
        selectedNodeId="spec-mobile-auth"
        onSelectNode={() => {}}
        simplifyAvailable={false}
      />,
    );
    await flushUi();
    container.querySelector('[data-atlas-prose-host="true"]')!.dispatchEvent(new FakeEvent("mouseup"));
    await flushUi(1);
    assert.equal(container.querySelector('[data-atlas-selection-action="rewrite-simpler"]'), null);

    // 3. When omitted (default `true`), clicking `✦ Rewrite simpler` and getting `{ available: false }`
    // hides it quietly with zero error toast / unavailable banner.
    root.render(
      <AtlasReaderPane
        rpc={client}
        scope={makeScope()}
        selectedNodeId="spec-mobile-auth"
        onSelectNode={() => {}}
      />,
    );
    await flushUi();
    container.querySelector('[data-atlas-prose-host="true"]')!.dispatchEvent(new FakeEvent("mouseup"));
    await flushUi(1);

    const rewriteBtn = container.querySelector('[data-atlas-selection-action="rewrite-simpler"]');
    assert.ok(rewriteBtn, "defaults to visible when planeBAvailable/simplifyAvailable omitted");
    rewriteBtn.click();
    await flushUi();

    assert.equal(container.querySelector('[data-atlas-rewrite-draft="true"]'), null);
    assert.equal(container.querySelector('[data-atlas-alert="rewrite"]'), null);
    assert.equal(container.querySelector('[data-atlas-rewrite-unavailable="true"]'), null);

    // Subsequent selection keeps `✦ Rewrite simpler` hidden quietly.
    container.querySelector('[data-atlas-prose-host="true"]')!.dispatchEvent(new FakeEvent("mouseup"));
    await flushUi(1);
    assert.equal(container.querySelector('[data-atlas-selection-action="rewrite-simpler"]'), null);
  } finally {
    (globalThis as { getSelection?: unknown }).getSelection = originalGetSelection;
    root.unmount();
    globals.restore();
  }
});

// ---------------------------------------------------------------------------
// 5. Clean Local `System flow` (`LineageView`)
// ---------------------------------------------------------------------------

test("LineageView excludes unlinked foreign docs, removes All WizOS controls, and keeps linked foreign nodes with owning-project jump", async () => {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));

  try {
    const localSpec: LineageGraphNode = {
      id: "spec-mobile-tokens",
      title: "Mobile Token Cache",
      type: "spec",
      layer: "what-and-how",
      status: "active-truth",
      scopes: [],
      inherited: false,
      isLocal: true,
      workspaceId: "mobile-app",
      needsReview: false,
      hopDistance: null,
      workRefUris: [],
    };
    const linkedForeign: LineageGraphNode = {
      id: "D003-api-tokens",
      title: "D003: API token handling",
      type: "decision",
      layer: "choices",
      status: "ratified-decision",
      scopes: [],
      inherited: true,
      isLocal: false,
      owningWorkspaceId: "acme-org",
      owningWorkspaceName: "Acme Org",
      owningWorkspacePath: ORG_WORKSPACE_PATH,
      workspaceId: "acme-org",
      needsReview: false,
      hopDistance: null,
      workRefUris: [],
    };
    const unlinkedForeign: LineageGraphNode = {
      id: "D099-org-payroll",
      title: "D099: Org payroll schedule",
      type: "decision",
      layer: "choices",
      status: "ratified-decision",
      scopes: [],
      inherited: true,
      isLocal: false,
      owningWorkspaceId: "acme-org",
      owningWorkspaceName: "Acme Org",
      owningWorkspacePath: ORG_WORKSPACE_PATH,
      workspaceId: "acme-org",
      needsReview: false,
      hopDistance: null,
      workRefUris: [],
    };

    const { client } = createMockRpc({
      graphImpact: {
        workspaceId: "mobile-app",
        sourceRef: "refs/heads/main",
        commitSha: null,
        focalNodeId: null,
        maxHops: 2,
        nodes: [localSpec, linkedForeign, unlinkedForeign],
        edges: [
          {
            sourceId: "spec-mobile-tokens",
            verb: "derives-from",
            targetId: "D003-api-tokens",
            isExternalUri: false,
            ordinal: 0,
          },
        ],
        anomalies: {
          stalenessCascades: [],
          unresolvedContradictions: [],
          supersededTombstones: [],
          unaddressedProblemIds: [],
        },
      },
    });

    const jumped: Array<{ readonly workspacePath: string; readonly nodeId?: string }> = [];
    const nav: WikiWebNavigationActions = {
      openAtlas: () => {},
      openInbox: () => {},
      openLineage: () => {},
      openLens: () => {},
      refreshWorkspaceStatus: async () => {},
    };

    root.render(
      <LineageView
        rpc={client}
        scope={makeScope({ mode: "unified-wizos" })}
        scopeMode="unified-wizos"
        locale="en"
        t={(k) => k}
        navigation={nav}
        focalNodeId={null}
        onSelectFocalNode={() => {}}
        onJumpToWorkspace={(workspacePath, nodeId) =>
          jumped.push(nodeId !== undefined ? { workspacePath, nodeId } : { workspacePath })
        }
      />,
    );
    await flushUi();

    assert.ok(container.querySelector('[data-flow-card="spec-mobile-tokens"]'));
    assert.equal(
      container.querySelector('[data-flow-card="D003-api-tokens"]'),
      null,
      "explicitly linked foreign node must render as a chip rather than a full column card",
    );
    const localForeignChip = container
      .querySelector('[data-flow-foreign-chips="spec-mobile-tokens"]')
      ?.querySelector('[data-flow-foreign-chip="D003-api-tokens"]') as FakeElement | null;
    assert.ok(localForeignChip, "explicitly linked foreign node must appear as a chip on the linking local card");
    assert.match(localForeignChip.textContent, /\(Acme Org ↗\)/);
    assert.equal(
      container.querySelector('[data-flow-card="D099-org-payroll"]'),
      null,
      "unlinked foreign doc must be strictly excluded from System flow",
    );
    assert.equal(container.textContent.includes("All WizOS"), false);

    // Impact Bar also displays the quiet external-reference chip for the focused local card,
    // and clicking the chip jumps to Acme Org.
    const impactChip = container
      .querySelector('[data-flow-impact-foreign-chips="true"]')
      ?.querySelector('[data-flow-foreign-chip="D003-api-tokens"]') as FakeElement | null;
    assert.ok(impactChip, "Impact Bar must surface the linked foreign reference chip");
    assert.match(impactChip.textContent, /\(Acme Org ↗\)/);
    impactChip.click();
    await flushUi(1);
    assert.deepEqual(jumped, [{ workspacePath: ORG_WORKSPACE_PATH, nodeId: "D003-api-tokens" }]);
  } finally {
    root.unmount();
    globals.restore();
  }
});

// ---------------------------------------------------------------------------
// 6. WOS-153: WYSIWYG zero <select>, Atlas cross-vault peek/jump & Cmdk fallback
// ---------------------------------------------------------------------------

test("WYSIWYG properties bar and callout tone render zero native <select>, sentence-case tones, and humanized path scopes", async () => {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));
  try {
    root.render(
      <div>
        <WysiwygPropertiesBar
          properties={{
            id: "D010-core-architecture",
            title: "Core Architecture",
            type: "decision",
            status: "ratified-decision",
            delivery: "shipped",
            scopes: ["path:packages/core/**"],
            owners: [],
          }}
          onChange={() => {}}
        />
        <WysiwygBodyEditor
          blocks={[
            {
              id: "callout-1",
              kind: "callout",
              tone: "warning",
              title: [],
              lines: [[{ kind: "text", text: "Check before shipping." }]],
            },
          ]}
          onChangeBlocks={() => {}}
        />
      </div>,
    );
    await flushUi(1);

    assert.equal(container.querySelectorAll("select").length, 0, "WYSIWYG must render zero native <select>");
    const calloutTrigger = container
      .querySelector('[data-testid="wysiwyg-callout-tone"]')
      ?.querySelector('[data-ww-dropdown-trigger="true"]') as FakeElement | null;
    assert.ok(calloutTrigger, "callout tone CustomDropdown trigger must exist");
    assert.match(calloutTrigger.textContent, /Warning/, "callout tone label must be sentence case");

    const scopeChip = container.querySelector('[data-wysiwyg-scope-chip="path:packages/core/**"]');
    assert.ok(scopeChip);
    assert.match(scopeChip.textContent, /^packages\/core/);
    assert.equal(scopeChip.textContent.includes("path:"), false);
  } finally {
    root.unmount();
    globals.restore();
  }
});

test("AtlasReaderPane surfaces Lives in <Vault> + Open in <Vault> jump in read-only notice and Margin Peek", async () => {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));
  const jumped: Array<{ workspacePath: string; nodeId?: string }> = [];

  const foreignNode = makeWikiNode({
    id: "D003-api-tokens",
    title: "D003: API token handling",
    body: "## Summary\n\nSee [[spec-mobile-tokens]] and [[D004-keychain]] for details.\n",
    provenance: {
      workspaceId: "acme-org",
      vaultRole: "org-root",
      inherited: true,
      originKind: "peer-workspace",
      originWorkspaceId: "acme-org",
      originWorkspaceName: "Acme Org",
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
      contentSha256: "c".repeat(64),
      relativePath: "wiki/decisions/D003.md",
    },
  });

  const catalogIndex = new Map<string, NodeCatalogItem>([
    [
      "D004-keychain",
      makeCatalogItem("D004-keychain", "D004: OS keychain storage", "decision", {
        status: "ratified-decision",
        inherited: true,
        workspaceId: "acme-org",
        l0Signature: "Store refresh tokens in the OS keychain.",
        l1Summary: "Store refresh tokens in the OS keychain.",
        originKind: "peer-workspace",
        originWorkspaceId: "acme-org",
        originWorkspaceName: "Acme Org",
        owningWorkspaceId: "acme-org",
        owningWorkspaceName: "Acme Org",
        owningWorkspacePath: ORG_WORKSPACE_PATH,
        isLocal: false,
      }),
    ],
  ]);

  const { client } = createMockRpc({
    nodeGet: {
      node: foreignNode,
      digest: null,
      outboundEdges: [],
      inboundEdges: [],
      inboundWikilinks: [],
      governanceZone: "human-ratified",
      originKind: "peer-workspace",
      originWorkspaceId: "acme-org",
      originWorkspaceName: "Acme Org",
      originWorkspacePath: ORG_WORKSPACE_PATH,
      owningWorkspaceId: "acme-org",
      owningWorkspaceName: "Acme Org",
      owningWorkspacePath: ORG_WORKSPACE_PATH,
      isLocal: false,
    },
  });

  try {
    root.render(
      <AtlasReaderPane
        rpc={client}
        scope={makeScope({ mode: "workspace" })}
        selectedNodeId="D003-api-tokens"
        catalogIndex={catalogIndex}
        onSelectNode={() => {}}
        onJumpToWorkspace={(workspacePath, nodeId) =>
          jumped.push(nodeId !== undefined ? { workspacePath, nodeId } : { workspacePath })
        }
      />,
    );
    await flushUi(2);

    const readonlyJumpBtn = container.querySelector(
      `[data-atlas-readonly-jump="${ORG_WORKSPACE_PATH}"]`,
    ) as FakeElement | null;
    assert.ok(readonlyJumpBtn, "read-only notice must render 1-click jump button");
    assert.equal(readonlyJumpBtn.textContent, "Open in Acme Org \u2192");
    readonlyJumpBtn.click();
    assert.deepEqual(jumped, [{ workspacePath: ORG_WORKSPACE_PATH, nodeId: "D003-api-tokens" }]);

    // Click wikilink to open Margin Peek for D004-keychain and jump to Acme Org.
    const wikilinkBtn = container.querySelector('[data-atlas-wikilink="D004-keychain"]') as FakeElement | null;
    assert.ok(wikilinkBtn, "wikilink button for D004-keychain must render");
    wikilinkBtn.click();
    await flushUi(1);

    assert.equal(container.querySelector('[data-atlas-peek-origin="true"]')?.textContent, "Lives in Acme Org");
    const peekJumpBtn = container.querySelector(
      `[data-atlas-peek-jump="${ORG_WORKSPACE_PATH}"]`,
    ) as FakeElement | null;
    assert.ok(peekJumpBtn, "Margin Peek must render Open in Acme Org jump button");
    assert.equal(peekJumpBtn.textContent, "Open in Acme Org \u2192");
    peekJumpBtn.click();
    assert.deepEqual(jumped, [
      { workspacePath: ORG_WORKSPACE_PATH, nodeId: "D003-api-tokens" },
      { workspacePath: ORG_WORKSPACE_PATH, nodeId: "D004-keychain" },
    ]);
  } finally {
    root.unmount();
    globals.restore();
  }
});

test("AtlasReaderPane async Margin Peek fallback resolves instead of self-cancelling on loading state (WOS-162)", async () => {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));

  const localNode = makeWikiNode({
    id: "spec-gateway",
    title: "API gateway spec",
    body: "## Summary\n\nFollows [[D004-keychain]] from Acme Org.\n",
  });
  const foreignTarget = makeWikiNode({
    id: "D004-keychain",
    title: "D004: OS keychain storage",
    body: "Store refresh tokens in the OS keychain.",
    provenance: {
      workspaceId: "acme-org",
      vaultRole: "org-root",
      inherited: true,
      originKind: "peer-workspace",
      originWorkspaceId: "acme-org",
      originWorkspaceName: "Acme Org",
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
      contentSha256: "d".repeat(64),
      relativePath: "wiki/decisions/D004.md",
    },
  });

  type GetNodeReturn = Awaited<ReturnType<typeof client.getNode>>;
  const { client } = createMockRpc({});
  const deferred: { resolve: ((value: GetNodeReturn) => void) | null } = { resolve: null };
  const wrappedRpc: typeof client = {
    ...client,
    getNode: async (params): Promise<GetNodeReturn> => {
      if (params.nodeId === "D004-keychain") {
        return new Promise<GetNodeReturn>((resolve) => {
          deferred.resolve = resolve;
        });
      }
      return {
        node: localNode,
        digest: null,
        outboundEdges: [],
        inboundEdges: [],
        inboundWikilinks: [],
        governanceZone: "human-ratified",
        originKind: "local",
        isLocal: true,
      };
    },
  };

  try {
    // Omit D004-keychain from catalogIndex so Margin Peek must fetch L1 asynchronously.
    root.render(
      <AtlasReaderPane
        rpc={wrappedRpc}
        scope={makeScope({ mode: "unified-wizos" })}
        selectedNodeId="spec-gateway"
        catalogIndex={new Map()}
        onSelectNode={() => {}}
        onJumpToWorkspace={() => {}}
      />,
    );
    await flushUi(2);

    const wikilinkBtn = container.querySelector('[data-atlas-wikilink="D004-keychain"]') as FakeElement | null;
    assert.ok(wikilinkBtn, "wikilink button must render");
    wikilinkBtn.click();
    await flushUi(2);
    assert.ok(deferred.resolve !== null, "Margin Peek must invoke async rpc.getNode for missing catalog target");

    deferred.resolve({
      node: foreignTarget,
      digest: null,
      outboundEdges: [],
      inboundEdges: [],
      inboundWikilinks: [],
      governanceZone: "human-ratified",
      originKind: "peer-workspace",
      originWorkspaceId: "acme-org",
      originWorkspaceName: "Acme Org",
      originWorkspacePath: ORG_WORKSPACE_PATH,
      owningWorkspaceId: "acme-org",
      owningWorkspaceName: "Acme Org",
      owningWorkspacePath: ORG_WORKSPACE_PATH,
      isLocal: false,
    });
    await flushUi(3);

    assert.equal(container.querySelector('[data-atlas-peek-origin="true"]')?.textContent, "Lives in Acme Org");
    assert.equal(
      container.querySelector(`[data-atlas-peek-jump="${ORG_WORKSPACE_PATH}"]`)?.textContent,
      "Open in Acme Org \u2192",
    );
    assert.match(
      container.querySelector('[data-atlas-peek-thesis="true"]')?.textContent ?? "",
      /Store refresh tokens/,
    );
  } finally {
    root.unmount();
    globals.restore();
  }
});

test("CmdkPalette shows honest 'Copied prompt' status when onHandoffAction returns clipboard-fallback", async () => {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));

  const { client } = createMockRpc({
    askCited: {
      workspaceId: "mobile-app",
      query: "How do tokens work?",
      synthesisMode: "passages-only",
      plane: "coding-agent-handoff",
      handoff: {
        action: "ask-in-chat",
        prompt: "How do tokens work?",
        citedNodeIds: ["spec-mobile-tokens"],
      },
      answerText: "Tokens are cached locally.",
      empty: false,
      prunerBudget: measureToolPrunerBudget("Tokens are cached locally."),
      sentences: [],
      sources: [
        {
          citationNumber: 1,
          nodeId: "spec-mobile-tokens",
          title: "Mobile Token Cache",
          type: "spec",
          status: "ratified-decision",
          excerpt: "Tokens are cached locally.",
        },
      ],
    },
  });

  try {
    const copiedPrompts: string[] = [];
    root.render(
      <CmdkPalette
        open={true}
        onClose={() => {}}
        rpc={client}
        scope={makeScope({ mode: "workspace" })}
        locale="en"
        onSelectDocument={() => {}}
        copyText={async (text) => {
          copiedPrompts.push(text);
          return true;
        }}
        onHandoffAction={async () => ({
          dispatched: false,
          plane: "coding-agent-handoff",
          mode: "clipboard-fallback",
          copyablePrompt: "How do tokens work?",
          message: "Copied prompt",
        })}
      />,
    );
    await flushUi(1);

    setInputText(container.querySelector('[data-cmdk-input="true"]')!, "How do tokens work?");
    await flushUi(1);
    const tabChip = container.querySelector('[data-cmdk-tab-hint="true"]')!;
    assert.ok(tabChip);
    tabChip.click();
    await flushUi();

    const handoffBtn = container.querySelector('[data-cmdk-ask-handoff="true"]') as FakeElement | null;
    assert.ok(handoffBtn, "Ask in chat handoff button must render");
    handoffBtn.click();
    await flushUi();

    // Never stealth-copy on fallback; only explicit click on Copy prompt writes clipboard.
    assert.deepEqual(copiedPrompts, []);
    const copyPromptBtn = container.querySelector('[data-cmdk-copy-prompt="true"]') as FakeElement | null;
    assert.ok(copyPromptBtn, "clipboard-fallback must reveal explicit Copy prompt button");
    assert.equal(copyPromptBtn.textContent, "Copy prompt");
    copyPromptBtn.click();
    await flushUi();

    assert.deepEqual(copiedPrompts, ["How do tokens work?"]);
    assert.equal(copyPromptBtn.textContent, "Copied");
  } finally {
    root.unmount();
    globals.restore();
  }
});
