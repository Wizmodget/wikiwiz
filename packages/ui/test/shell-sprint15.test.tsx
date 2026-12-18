/**
 * WOS-144: Sprint 15 Shell Consolidation Integration Tests
 * (`D018`, `D019`, `D021`, `D022`, `D023`, `D024`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  type AiGlobalSettings,
  type AiHandoffActionParams,
  type AiHandoffActionResult,
  type DiscoveredOpenFolder,
  type InboxProposalItem,
  type NodeCatalogItem,
  type RecentChangeReceipt,
  type SearchAskCitedResult,
  type StorageGetStatusResult,
  TWO_TIER_UNDO_QUIET_WINDOW_MS,
  type WikiNode,
  type WikiWizRpcClient,
  type WikiWizRpcMethod,
  type WikiWizRpcMethodMap,
  type WikiWizRpcRequest,
  type WikiWizRpcResponse,
  type WorkspaceSummary,
} from "../src/contracts.js";
import { createWikiWizRpcClient } from "../src/rpc-client.js";
import { WikiWebShell } from "../src/shell/WikiWebShell.js";
import { enMessages, zhMessages } from "../src/shell/locales.js";
import {
  DEFAULT_SHELL_STATE,
  readPersistedShellState,
  resolveInitialShellState,
} from "../src/shell/state-persistence.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

const PRIMARY_WS_PATH = "/Users/test/Projects/alpha-app";
const PEER_WS_PATH = "/Users/test/Projects/org-docs";

function makeWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    workspaceId: "alpha-app",
    name: "Alpha App",
    role: "product-workspace",
    workspacePath: PRIMARY_WS_PATH,
    canonicalRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodeCount: 4,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
    ...overrides,
  };
}

function makePeerWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return makeWorkspace({
    workspaceId: "org-docs",
    name: "Org Docs",
    role: "org-root",
    workspacePath: PEER_WS_PATH,
    ...overrides,
  });
}

function makeCatalogItem(overrides: Partial<NodeCatalogItem> = {}): NodeCatalogItem {
  return {
    id: "spec-alpha",
    title: "Alpha Specification",
    navTitle: "Alpha Spec",
    topic: "Core",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
    owners: ["alice"],
    scopes: ["domain:core"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "alpha-app",
    relativePath: "wiki/specs/spec-alpha.md",
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: "[spec-alpha]",
    l0Tokens: 12,
    l1Tokens: 48,
    l2Tokens: 180,
    outboundEdgeCount: 0,
    inboundEdgeCount: 0,
    isLocal: true,
    originKind: "local",
    owningWorkspaceId: "alpha-app",
    owningWorkspaceName: "Alpha App",
    owningWorkspacePath: PRIMARY_WS_PATH,
    ...overrides,
  };
}

function makeNode(overrides: Partial<WikiNode> = {}): WikiNode {
  const id = overrides.id ?? "spec-alpha";
  const body = overrides.body ?? "Alpha App maintains durable local Markdown knowledge.";
  return {
    id,
    title: overrides.title ?? "Alpha Specification",
    type: overrides.type ?? "spec",
    status: overrides.status ?? "active-truth",
    delivery: "shipped",
    owners: ["alice"],
    scopes: ["domain:core"],
    invariants: {},
    links: {},
    body,
    rawMarkdown: `---\nid: ${id}\ntype: spec\nstatus: active-truth\n---\n\n# Alpha Specification\n\n${body}\n`,
    wikilinks: [],
    provenance: {
      workspaceId: "alpha-app",
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
      contentSha256: "a".repeat(64),
      relativePath: `wiki/specs/${id}.md`,
    },
    ...overrides,
  };
}

function makeInboxItem(overrides: Partial<InboxProposalItem> = {}): InboxProposalItem {
  return {
    proposal: {
      proposalId: "prop-inbox-1",
      fingerprintSha256: "f".repeat(64),
      status: "pending",
      operation: "patch-node",
      targetNodeId: "spec-alpha",
      supersedesNodeId: null,
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/specs/spec-alpha.md",
      baseContentSha256: "a".repeat(64),
      proposedMarkdown:
        "---\nid: spec-alpha\ntype: spec\nstatus: active-truth\n---\n\n# Alpha Specification\n\nUpdated paragraph.\n",
      structuredPatch: null,
      rationale: "Refresh doc from runtime observation.",
      producerId: "sweeper",
      modelTier: "economy",
      confidence: 0.9,
      scopes: ["domain:core"],
      provenanceRefs: [],
      createdAt: "2026-12-16T10:00:00.000Z",
      updatedAt: "2026-12-16T10:00:00.000Z",
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: null,
      appliedCommitSha: null,
    },
    currentTargetNode: {
      id: "spec-alpha",
      title: "Alpha Specification",
      type: "spec",
      status: "active-truth",
      owners: ["alice"],
      scopes: ["domain:core"],
      invariants: {},
      relativePath: "wiki/specs/spec-alpha.md",
      contentSha256: "a".repeat(64),
      rawMarkdown:
        "---\nid: spec-alpha\ntype: spec\nstatus: active-truth\n---\n\n# Alpha Specification\n\nOriginal paragraph.\n",
    },
    baseFreshness: "fresh",
    ...overrides,
  };
}

interface FakeWindowController {
  readonly restore: () => void;
  readonly dispatch: (type: string, detail?: Record<string, unknown>) => FakeEvent;
  readonly dispatchCustom: (type: string, customDetail: Record<string, unknown>) => void;
}

function installFakeWindow(innerWidth = 1280): FakeWindowController {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  (globalThis as { window?: unknown }).window = {
    innerWidth,
    addEventListener(type: string, listener: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: unknown) {
      const type = String((event as { readonly type?: unknown }).type ?? "");
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(event);
      }
      return true;
    },
  };
  return {
    restore() {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    },
    dispatch(type: string, detail: Record<string, unknown> = {}) {
      const event = new FakeEvent(type, detail);
      if ("target" in detail) {
        event.target = detail.target as FakeElement | null;
      }
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(event);
      }
      return event;
    },
    dispatchCustom(type: string, customDetail: Record<string, unknown>) {
      const event = Object.assign(new FakeEvent(type), { detail: customDetail });
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(event);
      }
    },
  };
}

async function flushAsync(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

function clickElement(el: FakeElement | null): void {
  assert.ok(el, "expected clickable element");
  el.dispatchEvent(new FakeEvent("click", { bubbles: true }));
}

function hasClass(el: FakeElement, className: string): boolean {
  const cls = el.getAttribute("class") ?? "";
  return cls.split(/\s+/u).includes(className);
}

function findOne(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement | null {
  const walk = (node: FakeElement): FakeElement | null => {
    if (predicate(node)) {
      return node;
    }
    for (const child of node.childNodes) {
      if (child instanceof FakeElement) {
        const hit = walk(child);
        if (hit) {
          return hit;
        }
      }
    }
    return null;
  };
  for (const child of root.childNodes) {
    if (child instanceof FakeElement) {
      const hit = walk(child);
      if (hit) {
        return hit;
      }
    }
  }
  return null;
}

interface MockShellOptions {
  readonly initialized?: boolean;
  readonly currentWorkspace?: WorkspaceSummary;
  readonly availableWorkspaces?: readonly WorkspaceSummary[];
  readonly storageStatus?: StorageGetStatusResult;
  readonly globalAiSettings?: AiGlobalSettings;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly nodesById?: Readonly<Record<string, WikiNode>>;
  readonly inboxItems?: readonly InboxProposalItem[];
  readonly recentChanges?: readonly RecentChangeReceipt[];
  readonly discoverOpenFoldersError?: Error;
  readonly discoveredFolders?: readonly DiscoveredOpenFolder[];
  readonly askCitedResult?: SearchAskCitedResult;
  readonly handoffResult?: AiHandoffActionResult;
  readonly reviewChangeId?: string;
  readonly saveDirectChangeId?: string;
  readonly stageSaveAsAutoSaved?: boolean;
}

function createMockShellRpc(options: MockShellOptions = {}): {
  readonly rpc: WikiWizRpcClient;
  readonly calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }>;
  workspaces: WorkspaceSummary[];
} {
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const defaultWs = options.currentWorkspace ?? makeWorkspace();
  let workspaces: WorkspaceSummary[] = [...(options.availableWorkspaces ?? [defaultWs])];
  let currentPath = defaultWs.workspacePath;

  const rpc = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(request: WikiWizRpcRequest<M>) {
        const method = request.method as string;
        const params = (request.params ?? {}) as Record<string, unknown>;
        calls.push({ method, params });

        let result: unknown = {};
        switch (method) {
          case "workspace.status": {
            if (options.initialized === false && workspaces.length === 0) {
              result = {
                initialized: false,
                currentWorkspace: makeWorkspace({
                  workspacePath: "/Users/test/welcome-root",
                  name: "welcome-root",
                  nodeCount: 0,
                }),
                availableWorkspaces: [],
                silos: [],
                collections: [],
                canSwitchScope: false,
                hasInheritedNodes: false,
              };
              break;
            }
            const requestedPath =
              typeof params.workspacePath === "string" ? params.workspacePath : currentPath;
            const active =
              workspaces.find((ws) => ws.workspacePath === requestedPath) ??
              workspaces[0] ??
              defaultWs;
            currentPath = active.workspacePath;
            result = {
              initialized: options.initialized ?? true,
              currentWorkspace: active,
              availableWorkspaces: workspaces,
              silos: [],
              collections: [],
              canSwitchScope: false,
              hasInheritedNodes: false,
              uncommittedWikiFiles: [],
            };
            break;
          }
          case "workspace.register": {
            const wsPath = String(params.workspacePath ?? PRIMARY_WS_PATH);
            const wsName = String(params.name ?? "Restored Project");
            const registered = makeWorkspace({
              workspacePath: wsPath,
              name: wsName,
              workspaceId: "restored-ws",
            });
            if (!workspaces.some((ws) => ws.workspacePath === wsPath)) {
              workspaces = [...workspaces, registered];
            }
            currentPath = wsPath;
            result = {
              workspace: registered,
              created: false,
              alreadyRegistered: false,
            };
            break;
          }
          case "workspace.rename": {
            const wsPath = String(params.workspacePath ?? PRIMARY_WS_PATH);
            const nextName = String(params.name ?? "Renamed Project");
            workspaces = workspaces.map((ws) =>
              ws.workspacePath === wsPath ? { ...ws, name: nextName } : ws,
            );
            const updated =
              workspaces.find((ws) => ws.workspacePath === wsPath) ??
              makeWorkspace({ workspacePath: wsPath, name: nextName });
            result = {
              workspaceId: updated.workspaceId,
              workspace: updated,
            };
            break;
          }
          case "workspace.unregister": {
            const wsPath = String(params.workspacePath ?? PRIMARY_WS_PATH);
            workspaces = workspaces.filter((ws) => ws.workspacePath !== wsPath);
            result = {
              removedWorkspaceId: "alpha-app",
              removedWorkspacePath: wsPath,
              nextWorkspace: workspaces[0] ?? null,
            };
            break;
          }
          case "workspace.discoverOpenFolders": {
            if (options.discoverOpenFoldersError) {
              throw options.discoverOpenFoldersError;
            }
            result = {
              folders: options.discoveredFolders ?? [],
              supportsNativePicker: false,
            };
            break;
          }
          case "nodes.list": {
            const items = options.catalogItems ?? [makeCatalogItem()];
            result = {
              items,
              totalCount: items.length,
              hasMore: false,
            };
            break;
          }
          case "nodes.get": {
            const id = String(params.nodeId ?? "spec-alpha");
            const node = options.nodesById?.[id] ?? makeNode({ id });
            result = {
              node,
              digest: null,
              outboundEdges: [],
              inboundEdges: [],
              inboundWikilinks: [],
              governanceZone: "autonomous-agent",
            };
            break;
          }
          case "atlas.saveNode": {
            if (params.mode === "stage-proposal" && options.stageSaveAsAutoSaved) {
              result = {
                outcome: "staged-proposal",
                governanceZone: "human-ratified",
                proposal: makeInboxItem().proposal,
                routingTier: "auto-saved",
                changeId: "chg-autosave-1",
              };
            } else {
              result = {
                outcome: "saved-direct",
                governanceZone: "autonomous-agent",
                node: makeNode({ id: String(params.nodeId ?? "spec-alpha") }),
                changeId: options.saveDirectChangeId ?? "chg-direct-1",
              };
            }
            break;
          }
          case "telemetry.catchUp": {
            const items = options.inboxItems ?? [];
            result = {
              pendingProposals: items.map((entry) => entry.proposal),
              pendingTargetNodeIds: items.map((entry) => entry.proposal.targetNodeId),
              attentionCount: items.length,
              recentChanges: options.recentChanges ?? [],
            };
            break;
          }
          case "proposals.list": {
            const items = options.inboxItems ?? [];
            result = {
              items,
              countsByStatus: {
                pending: items.length,
                accepted: 0,
                edited: 0,
                rejected: 0,
              },
            };
            break;
          }
          case "proposals.review":
            result = {
              proposal: (options.inboxItems?.[0] ?? makeInboxItem()).proposal,
              changeId: options.reviewChangeId ?? "chg-review-1",
            };
            break;
          case "proposals.submit":
            result = {
              proposal: (options.inboxItems?.[0] ?? makeInboxItem()).proposal,
              routingTier: "auto-saved",
              changeId: "chg-autosave-1",
            };
            break;
          case "changes.listRecent": {
            const items = options.recentChanges ?? [];
            result = {
              items,
              totalCount: items.length,
            };
            break;
          }
          case "changes.undo":
            result = {
              undone: true,
              changeId: String(params.changeId ?? ""),
              restoredNodeId: "spec-alpha",
            };
            break;
          case "changes.askNextTime":
            result = {
              updated: true,
              category: params.category,
              action: "inbox",
              settings: {
                preset: "balanced",
                categories: {
                  housekeeping: "auto",
                  "factual-operational": "auto",
                  "verified-runtime-traps": "auto",
                  "user-directed-chat": "auto",
                  "core-governance": "inbox",
                },
              },
            };
            break;
          case "storage.getStatus":
            result = options.storageStatus ?? {
              mode: "managed-separate",
              syncHealth: "synced",
              hasConflict: false,
            };
            break;
          case "ai.getGlobalSettings":
            result = options.globalAiSettings ?? {
              source: "host-builtin",
              autoReviewFinishedChats: true,
              modelId: null,
              credential: {
                hasApiKey: false,
                storageKind: "none",
                keyHint: null,
              },
              capabilities: {
                planeA: "coding-agent-handoff",
                planeB: "rules-only",
                hostBuiltinAvailable: false,
                supportsInlineAsk: false,
                supportsInlineSimplify: true,
              },
            };
            break;
          case "ai.handoffAction":
            result = options.handoffResult ?? {
              dispatched: true,
              plane: "coding-agent-handoff",
              mode: "chat-message",
              message: "Sent to coding assistant.",
            };
            break;
          case "search.askCited":
            result = options.askCitedResult ?? {
              workspaceId: "alpha-app",
              query: String(params.query ?? ""),
              sentences: [
                {
                  sentenceIndex: 0,
                  text: "Alpha App maintains local Markdown.",
                  citationNumbers: [1],
                  citations: [
                    {
                      citationNumber: 1,
                      nodeId: "spec-alpha",
                      title: "Alpha Specification",
                      type: "spec",
                      status: "active-truth",
                      excerpt: "Maintains local Markdown.",
                    },
                  ],
                },
              ],
              sources: [
                {
                  citationNumber: 1,
                  nodeId: "spec-alpha",
                  title: "Alpha Specification",
                  type: "spec",
                  status: "active-truth",
                  excerpt: "Maintains local Markdown.",
                },
              ],
              answerText: "Alpha App maintains local Markdown.",
              empty: false,
              synthesisMode: "passages-only",
              plane: "coding-agent-handoff",
              handoff: {
                action: "ask-in-chat",
                prompt: "Explain Alpha Specification",
                citedNodeIds: ["spec-alpha"],
              },
              prunerBudget: {
                renderedChars: 120,
                thresholdChars: 8192,
                headChars: 4096,
                tailChars: 1024,
                headroomChars: 8072,
                exceedsThreshold: false,
              },
            };
            break;
          case "graph.impact":
            result = {
              workspaceId: "alpha-app",
              sourceRef: "refs/heads/main",
              commitSha: null,
              focalNodeId: null,
              maxHops: 2,
              nodes: [
                {
                  id: "spec-alpha",
                  title: "Alpha Specification",
                  type: "spec",
                  layer: "what-and-how",
                  status: "active-truth",
                  scopes: ["domain:core"],
                  inherited: false,
                  isLocal: true,
                  owningWorkspaceId: "alpha-app",
                  owningWorkspaceName: "Alpha App",
                  owningWorkspacePath: PRIMARY_WS_PATH,
                  workspaceId: "alpha-app",
                  needsReview: false,
                  hopDistance: null,
                  workRefUris: [],
                },
              ],
              edges: [],
              anomalies: {
                stalenessCascades: [],
                unresolvedContradictions: [],
                supersededTombstones: [],
                unaddressedProblemIds: [],
              },
            };
            break;
          case "app.checkUpdate":
            result = {
              status: "up-to-date",
              currentVersion: "1.0.0",
              latestVersion: "1.0.0",
              updateAvailable: false,
              checkedAtIso: "2026-12-16T00:00:00.000Z",
              fromCache: true,
              updateCheckEnabled: true,
              optOutEnvVar: null,
            };
            break;
          default:
            result = {};
            break;
        }

        return {
          id: request.id,
          ok: true as const,
          result: result as WikiWizRpcMethodMap[M]["result"],
        } as WikiWizRpcResponse<M>;
      },
    },
  });

  return { rpc, calls, workspaces };
}

test("WOS-144 calm top-right header hides retired pills at rest, shows Sync paused & N connected strictly on conditions, and wires Settings/Help/VSCode sidebar button", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow(1280);
  try {
    // 1. Healthy + private -> silent top-right (only ⚙ and ?)
    const cleanMock = createMockShellRpc();
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    root.render(<WikiWebShell rpcClient={cleanMock.rpc} />);
    await flushAsync();

    assert.equal(container.querySelector('[data-wikiweb-wiki-sync-pill="true"]'), null);
    assert.equal(container.querySelector('[data-wikiweb-wiki-sync-popover="true"]'), null);
    assert.equal(container.querySelector('[data-wikiweb-boundary-pill="true"]'), null);
    assert.equal(findOne(container, (el) => hasClass(el, "ww-scope-switcher")), null);
    assert.equal(container.querySelector('[data-wikiweb-sync-paused-pill="true"]'), null);
    assert.equal(container.querySelector('[data-wikiweb-connected-chip="true"]'), null);
    assert.equal(container.querySelector('[data-action="expand-to-full-panel"]'), null);
    assert.ok(container.querySelector('[data-wikiwiz-settings-trigger="true"]'));
    assert.ok(container.querySelector('[data-wikiwiz-help-trigger="true"]'));

    // Clicking ? opens HelpMenuPopover
    clickElement(container.querySelector('[data-wikiwiz-help-trigger="true"]'));
    flushPendingWork();
    assert.ok(container.querySelector('[data-wikiwiz-help-popover="true"]'));

    // Clicking ⚙ opens SettingsModal on > 720px as centered modal
    clickElement(container.querySelector('[data-wikiwiz-settings-trigger="true"]'));
    await flushAsync();
    const modal = container.querySelector('[data-settings-backdrop="true"]');
    assert.ok(modal);
    assert.equal(modal.getAttribute("data-compact"), "false");

    root.unmount();
    flushPendingWork();
    container.remove();

    // 2. Sync paused + 2 connected + VS Code sidebar Open in editor
    const peer1 = makePeerWorkspace();
    const peer2 = makeWorkspace({
      workspaceId: "billing",
      name: "Billing",
      workspacePath: "/Users/test/Projects/billing",
    });
    const activeWithEdges = makeWorkspace({
      syncHealth: "paused",
      connections: [
        {
          targetWorkspaceId: peer1.workspaceId,
          targetWorkspacePath: peer1.workspacePath,
          targetWorkspaceName: peer1.name,
          activeReadsPeer: true,
          peerReadsActive: false,
        },
        {
          targetWorkspaceId: peer2.workspaceId,
          targetWorkspacePath: peer2.workspacePath,
          targetWorkspaceName: peer2.name,
          activeReadsPeer: true,
          peerReadsActive: true,
        },
      ],
    });
    const alertMock = createMockShellRpc({
      currentWorkspace: activeWithEdges,
      availableWorkspaces: [activeWithEdges, peer1, peer2],
      storageStatus: {
        mode: "managed-separate",
        syncHealth: "paused",
        hasConflict: false,
      } as StorageGetStatusResult,
    });

    let expanded = 0;
    const c2 = env.document.createElement("div");
    env.document.body.appendChild(c2);
    const root2 = createStandaloneRoot(asNode(c2), asDocument(env.document));
    root2.render(
      <WikiWebShell
        rpcClient={alertMock.rpc}
        host={{
          surface: "sidebar",
          getViewportWidthPx: () => 1280,
          onExpandToFullPanel: () => {
            expanded += 1;
          },
        }}
      />,
    );
    await flushAsync();

    const syncPausedPill = c2.querySelector('[data-wikiweb-sync-paused-pill="true"]');
    assert.ok(syncPausedPill, "paused sync must show muted amber Sync paused pill");
    assert.equal(syncPausedPill.textContent?.trim(), "Sync paused");

    const connectedChip = c2.querySelector('[data-wikiweb-connected-chip="true"]');
    assert.ok(connectedChip, "2 connected peer projects must show connected chip");
    assert.equal(connectedChip.textContent?.trim(), "2 connected");

    const openInEditor = c2.querySelector('[data-action="expand-to-full-panel"]');
    assert.ok(openInEditor, "VS Code sidebar surface renders Open in editor");
    clickElement(openInEditor);
    assert.equal(expanded, 1);

    // Clicking [ Sync paused ] opens Settings -> storage tab
    clickElement(syncPausedPill);
    await flushAsync();
    assert.equal(
      c2.querySelector('[data-settings-tab="storage"]')?.getAttribute("aria-selected"),
      "true",
    );

    // Close modal, click [ 2 connected ] -> opens Settings -> connections tab
    clickElement(c2.querySelector('[data-settings-action="close"]'));
    flushPendingWork();
    clickElement(c2.querySelector('[data-wikiweb-connected-chip="true"]'));
    await flushAsync();
    assert.equal(
      c2.querySelector('[data-settings-tab="connections"]')?.getAttribute("aria-selected"),
      "true",
    );

    root2.unmount();
    flushPendingWork();
    c2.remove();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WOS-144 compact <=720px header renders sidebar icon + switcher parity without drawer duplication, <460px Flow label, and Settings sheet", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow(420);
  try {
    const mock = createMockShellRpc();
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    root.render(
      <WikiWebShell
        rpcClient={mock.rpc}
        host={{ getViewportWidthPx: () => 420, locale: "en" }}
      />,
    );
    await flushAsync();

    // Toggle button uses ◧ icon and Toggle sidebar aria-label (never "Chapters" text)
    const toggleBtn = container.querySelector('[data-action="toggle-mobile-spine"]');
    assert.ok(toggleBtn);
    assert.equal(toggleBtn.textContent?.trim(), "◧");
    assert.equal(toggleBtn.getAttribute("aria-label"), enMessages.toggleMobileSpine);

    // < 460px shortens System flow -> Flow
    const flowBtn = container.querySelector('[data-canvas-mode="flow"]');
    assert.ok(flowBtn);
    assert.equal(flowBtn.textContent?.trim(), "Flow");

    // Compact header hosts Project Switcher with Rename/Remove parity; drawer does NOT duplicate it
    const compactSwitcherWrap = container.querySelector('[data-wikiweb-compact-switcher="true"]');
    assert.ok(compactSwitcherWrap);
    const compactSwitcher = compactSwitcherWrap.querySelector('[data-project-switcher="true"]');
    assert.ok(compactSwitcher);
    assert.equal(compactSwitcher.getAttribute("data-switcher-compact"), "true");

    // Open slide-over drawer -> no duplicate switcher inside #ww-spine-container
    clickElement(toggleBtn);
    flushPendingWork();
    const spineShell = container.querySelector('[data-wikiwiz-spine-shell="true"]');
    assert.ok(spineShell);
    assert.equal(spineShell.getAttribute("data-mobile-open"), "true");
    assert.equal(spineShell.querySelector('[data-project-switcher="true"]'), null);

    // Open compact switcher menu and verify Rename/Remove parity
    const switcherBtn = compactSwitcherWrap.querySelector('[data-wikiweb-workspace-select="true"]');
    clickElement(switcherBtn);
    flushPendingWork();
    const rowMenuBtn = container.querySelector(`[data-switcher-row-menu-btn="${PRIMARY_WS_PATH}"]`);
    assert.ok(rowMenuBtn, "compact switcher preserves flush-right row actions menu");
    clickElement(rowMenuBtn);
    flushPendingWork();
    assert.ok(
      container.querySelector('[data-switcher-row-action="rename"]'),
      "compact switcher exposes Rename parity",
    );
    assert.ok(
      container.querySelector('[data-switcher-row-action="remove"]'),
      "compact switcher exposes Remove parity",
    );

    // Open Settings -> full-pane compact sheet
    clickElement(container.querySelector('[data-wikiwiz-settings-trigger="true"]'));
    await flushAsync();
    const settingsModal = container.querySelector('[data-settings-backdrop="true"]');
    assert.ok(settingsModal);
    assert.equal(settingsModal.getAttribute("data-compact"), "true");
    assert.equal(
      container.querySelector('[data-settings-layout="sheet"]') !== null,
      true,
    );

    // Close modal & drawer, then verify zh localization on compact header
    clickElement(container.querySelector('[data-settings-action="close"]'));
    flushPendingWork();
    root.unmount();
    flushPendingWork();
    const zhRoot = createStandaloneRoot(asNode(container), asDocument(env.document));
    zhRoot.render(
      <WikiWebShell
        rpcClient={mock.rpc}
        host={{ getViewportWidthPx: () => 420, locale: "zh" }}
      />,
    );
    await flushAsync();
    assert.equal(
      container.querySelector('[data-action="toggle-mobile-spine"]')?.getAttribute("aria-label"),
      zhMessages.toggleMobileSpine,
    );
    assert.equal(
      container.querySelector('[data-canvas-mode="flow"]')?.textContent?.trim(),
      zhMessages.modeSystemFlowCompact,
    );

    zhRoot.unmount();
    flushPendingWork();
    container.remove();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WOS-144 Recent changes routing, ZeroProjectWelcomeView ww:workspace-folders-changed, Atlas planeBAvailable, and Lineage cross-vault jump", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow(1280);
  try {
    // 1. Zero-project onboarding + discoverOpenFolders rejection tolerance + live ww:workspace-folders-changed
    const zeroMock = createMockShellRpc({
      initialized: false,
      availableWorkspaces: [],
      discoverOpenFoldersError: new Error("-32601 Method not found"),
    });
    const c1 = env.document.createElement("div");
    env.document.body.appendChild(c1);
    const r1 = createStandaloneRoot(asNode(c1), asDocument(env.document));
    r1.render(<WikiWebShell rpcClient={zeroMock.rpc} />);
    await flushAsync();

    assert.ok(c1.querySelector('[data-zero-project-welcome="true"]'));
    win.dispatchCustom("ww:workspace-folders-changed", {
      folders: [
        {
          folderPath: "/Users/test/Projects/discovered-one",
          displayName: "discovered-one",
          isInitialized: false,
        },
      ],
    });
    await flushAsync();
    assert.match(c1.textContent ?? "", /discovered-one/i);

    r1.unmount();
    flushPendingWork();
    c1.remove();

    // 2. Recent changes navigation (zero badge), Atlas planeBAvailable=false, Lineage view
    const peerWs = makePeerWorkspace();
    const activeWs = makeWorkspace({
      connections: [
        {
          targetWorkspaceId: peerWs.workspaceId,
          targetWorkspacePath: peerWs.workspacePath,
          targetWorkspaceName: peerWs.name,
          activeReadsPeer: true,
          peerReadsActive: false,
        },
      ],
    });
    const recentReceipt: RecentChangeReceipt = {
      changeId: "chg-1",
      nodeId: "spec-alpha",
      relativePath: "wiki/specs/spec-alpha.md",
      tier: "auto-saved",
      category: "factual-operational",
      summary: "Updated retry copy",
      beforeMarkdown: "---\nid: spec-alpha\ntype: spec\nstatus: active-truth\n---\n\nBefore\n",
      afterMarkdown: "---\nid: spec-alpha\ntype: spec\nstatus: active-truth\n---\n\nAfter\n",
      gitCommitSha: null,
      undoneAt: null,
      createdAt: "2026-12-16T09:00:00.000Z",
      origin: "auto-saved",
      nodeTitle: "Alpha Specification",
    };
    const fullMock = createMockShellRpc({
      currentWorkspace: activeWs,
      availableWorkspaces: [activeWs, peerWs],
      recentChanges: [recentReceipt],
      inboxItems: [makeInboxItem()],
      globalAiSettings: {
        source: "off",
        autoReviewFinishedChats: false,
        modelId: null,
        credential: {
          hasApiKey: false,
          storageKind: "none",
          keyHint: null,
        },
        capabilities: {
          planeA: "rules-only",
          planeB: "rules-only",
          hostBuiltinAvailable: false,
          supportsInlineAsk: false,
          supportsInlineSimplify: false,
        },
      },
    });

    const c2 = env.document.createElement("div");
    env.document.body.appendChild(c2);
    const r2 = createStandaloneRoot(asNode(c2), asDocument(env.document));
    r2.render(
      <WikiWebShell
        rpcClient={fullMock.rpc}
        initialState={{
          canvasMode: "read",
          spineTarget: { kind: "doc", nodeId: "spec-alpha" },
        }}
      />,
    );
    await flushAsync();

    // Sidebar Recent changes exists with zero badge
    const recentBtn = c2.querySelector('[data-spine-target="recent-changes"]');
    assert.ok(recentBtn);
    assert.equal(recentBtn.querySelector('[data-spine-badge="true"]'), null);
    clickElement(recentBtn);
    await flushAsync();
    assert.ok(c2.querySelector('[data-wikiweb-view="recent-changes"]'));

    // Back to Inbox link from RecentChangesView mounts InboxView
    const openInboxBtn = c2.querySelector('[data-action="back-to-inbox"]');
    assert.ok(openInboxBtn);
    clickElement(openInboxBtn);
    await flushAsync();
    assert.ok(c2.querySelector('[data-wikiweb-view="inbox"]'));

    // Switch to System flow -> LineageView renders without legacy scope switcher
    clickElement(c2.querySelector('[data-canvas-mode="flow"]'));
    await flushAsync();
    assert.ok(c2.querySelector('[data-wikiweb-view="lineage"]'));
    assert.equal(findOne(c2, (el) => hasClass(el, "ww-scope-switcher")), null);

    r2.unmount();
    flushPendingWork();
    c2.remove();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WOS-144 7s Undo toast covers direct edits, auto-saves, Inbox approvals, and project removal with clean timer teardown", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow(1280);
  const scheduled: Array<{ id: number; ms: number; cleared: boolean; fn: () => void }> = [];
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  let nextTimerId = 1000;

  (globalThis as { setTimeout: typeof setTimeout }).setTimeout = ((fn: () => void, ms = 0) => {
    if (ms === TWO_TIER_UNDO_QUIET_WINDOW_MS || ms === 2500) {
      const id = nextTimerId++;
      scheduled.push({ id, ms, cleared: false, fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    }
    return origSetTimeout(fn, ms);
  }) as typeof setTimeout;

  (globalThis as { clearTimeout: typeof clearTimeout }).clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    const entry = scheduled.find((item) => item.id === (id as unknown as number));
    if (entry) {
      entry.cleared = true;
      return;
    }
    origClearTimeout(id);
  }) as typeof clearTimeout;

  try {
    // 1. Direct edit save (exploratory note -> saved-direct) + 7000ms auto-dismiss & Undo
    const editableNote = makeNode({
      id: "note-alpha",
      title: "Alpha Working Note",
      type: "note",
      status: "exploratory",
    });
    const editableCatalog = makeCatalogItem({
      id: "note-alpha",
      title: "Alpha Working Note",
      navTitle: "Alpha Working Note",
      type: "note",
      status: "exploratory",
      governanceZone: "autonomous-agent",
      relativePath: "wiki/notes/note-alpha.md",
    });
    const mock = createMockShellRpc({
      catalogItems: [editableCatalog],
      nodesById: { "note-alpha": editableNote },
      inboxItems: [makeInboxItem({ proposal: { ...makeInboxItem().proposal, targetNodeId: "note-alpha" } })],
      saveDirectChangeId: "chg-edit-9",
      reviewChangeId: "chg-approve-7",
      stageSaveAsAutoSaved: true,
    });
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    root.render(
      <WikiWebShell
        rpcClient={mock.rpc}
        initialState={{
          canvasMode: "read",
          spineTarget: { kind: "doc", nodeId: "note-alpha" },
        }}
      />,
    );
    await flushAsync();

    clickElement(container.querySelector('[data-atlas-action="edit-node"]'));
    await flushAsync();
    clickElement(container.querySelector('[data-atlas-save="default"]'));
    await flushAsync();

    assert.equal(
      mock.calls.some((call) => call.method === "atlas.saveNode"),
      true,
      `expected atlas.saveNode to be called; calls=${JSON.stringify(mock.calls.map((c) => c.method))}`,
    );
    const editToast = container.querySelector('[data-wikiwiz-undo-toast="true"]');
    assert.ok(editToast, "direct edit must display 7s Undo toast");
    const editTimer = scheduled.find((item) => item.ms === TWO_TIER_UNDO_QUIET_WINDOW_MS && !item.cleared);
    assert.ok(editTimer, "must schedule 7000ms TWO_TIER_UNDO_QUIET_WINDOW_MS timer");

    clickElement(container.querySelector('[data-undo-toast-action="undo"]'));
    await flushAsync();
    assert.equal(
      mock.calls.some((call) => call.method === "changes.undo" && call.params.changeId === "chg-edit-9"),
      true,
    );
    assert.equal(
      container.querySelector('[data-undo-toast-message="true"]')?.textContent?.trim(),
      enMessages.undoToastRestored,
    );

    // 2. Auto-saved update triggers 7s Undo toast & auto-dismisses when 7000ms timer fires
    clickElement(container.querySelector('[data-atlas-save="stage"]'));
    await flushAsync();
    const autoSaveToast = container.querySelector('[data-wikiwiz-undo-toast="true"]');
    assert.ok(autoSaveToast, "auto-saved update must display 7s Undo toast");
    assert.match(autoSaveToast.textContent ?? "", /Auto-saved update/i);
    const activeAutoTimer = [...scheduled].reverse().find((item) => item.ms === TWO_TIER_UNDO_QUIET_WINDOW_MS && !item.cleared);
    assert.ok(activeAutoTimer);
    activeAutoTimer.fn();
    flushPendingWork();
    assert.equal(container.querySelector('[data-wikiwiz-undo-toast="true"]'), null, "toast auto-dismisses after 7000ms");

    // 3. Inbox direct approve triggers 7s Undo toast -> Undo invokes changes.undo
    clickElement(container.querySelector('[data-spine-target="catchup"]'));
    await flushAsync();
    const directApprove = container.querySelector('[data-action="direct-approve-proposal"]');
    clickElement(directApprove);
    await flushAsync();

    const approveToast = container.querySelector('[data-wikiwiz-undo-toast="true"]');
    assert.ok(approveToast, "Inbox direct approve must show 7s Undo toast");
    assert.match(approveToast.textContent ?? "", /Approved update/i);
    clickElement(container.querySelector('[data-undo-toast-action="undo"]'));
    await flushAsync();
    assert.equal(
      mock.calls.some((call) => call.method === "changes.undo" && call.params.changeId === "chg-approve-7"),
      true,
    );

    // 4. Non-destructive project removal -> Undo toast -> Undo re-registers workspace
    clickElement(container.querySelector('[data-wikiweb-workspace-select="true"]'));
    flushPendingWork();
    clickElement(container.querySelector(`[data-switcher-row-menu-btn="${PRIMARY_WS_PATH}"]`));
    flushPendingWork();
    clickElement(container.querySelector('[data-switcher-row-action="remove"]'));
    flushPendingWork();
    clickElement(container.querySelector(`[data-switcher-remove-confirm-btn="${PRIMARY_WS_PATH}"]`));
    await flushAsync();

    const removeToast = container.querySelector('[data-wikiwiz-undo-toast="true"]');
    assert.ok(removeToast, "project removal must show Undo toast");
    assert.equal(removeToast.getAttribute("data-undo-toast-kind"), "workspace-remove");

    clickElement(container.querySelector('[data-undo-toast-action="undo"]'));
    await flushAsync();
    assert.equal(
      mock.calls.some(
        (call) =>
          call.method === "workspace.register" &&
          call.params.workspacePath === PRIMARY_WS_PATH &&
          call.params.name === "Alpha App",
      ),
      true,
    );

    // Unmount clears every active Undo timer (zero leaked timers)
    root.unmount();
    flushPendingWork();
    assert.equal(
      scheduled.every((item) => item.cleared),
      true,
      "unmount must clear all Undo toast timers",
    );
    container.remove();
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    win.restore();
    env.restore();
  }
});

test("WOS-144 CmdkPalette cross-vault jump, ai.handoffAction wiring, and / shortcut preventDefault discipline", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow(1280);
  try {
    const peerWs = makePeerWorkspace();
    const activeWs = makeWorkspace({
      connections: [
        {
          targetWorkspaceId: peerWs.workspaceId,
          targetWorkspacePath: peerWs.workspacePath,
          targetWorkspaceName: peerWs.name,
          activeReadsPeer: true,
          peerReadsActive: false,
        },
      ],
    });
    const connectedItem = makeCatalogItem({
      id: "D099-org-rule",
      title: "Org Token Rule",
      navTitle: "Org Token Rule",
      isLocal: false,
      inherited: true,
      originKind: "peer-workspace",
      workspaceId: "org-docs",
      owningWorkspaceId: "org-docs",
      owningWorkspaceName: "Org Docs",
      owningWorkspacePath: PEER_WS_PATH,
    });
    const mock = createMockShellRpc({
      currentWorkspace: activeWs,
      availableWorkspaces: [activeWs, peerWs],
      catalogItems: [makeCatalogItem(), connectedItem],
      askCitedResult: {
        workspaceId: "alpha-app",
        query: "rotate tokens",
        sentences: [
          {
            sentenceIndex: 0,
            text: "Rotate tokens weekly.",
            citationNumbers: [1],
            citations: [
              {
                citationNumber: 1,
                nodeId: "D099-org-rule",
                title: "Org Token Rule",
                type: "decision",
                status: "ratified-decision",
                excerpt: "Rotate tokens weekly.",
                owningWorkspaceName: "Org Docs",
                owningWorkspacePath: PEER_WS_PATH,
              },
            ],
          },
        ],
        sources: [
          {
            citationNumber: 1,
            nodeId: "D099-org-rule",
            title: "Org Token Rule",
            type: "decision",
            status: "ratified-decision",
            excerpt: "Rotate tokens weekly.",
            owningWorkspaceName: "Org Docs",
            owningWorkspacePath: PEER_WS_PATH,
          },
        ],
        answerText: "Rotate tokens weekly.",
        empty: false,
        synthesisMode: "passages-only",
        plane: "coding-agent-handoff",
        handoff: {
          action: "ask-in-chat",
          prompt: "Check Org Token Rule",
          citedNodeIds: ["D099-org-rule"],
        },
        prunerBudget: {
          renderedChars: 80,
          thresholdChars: 8192,
          headChars: 4096,
          tailChars: 1024,
          headroomChars: 8112,
          exceedsThreshold: false,
        },
      },
    });

    const container = env.document.createElement("div");
    const outerInput = env.document.createElement("input");
    const outerTextarea = env.document.createElement("textarea");
    const outerEditable = env.document.createElement("div");
    outerEditable.setAttribute("contenteditable", "true");
    env.document.body.appendChild(container);
    env.document.body.appendChild(outerInput);
    env.document.body.appendChild(outerTextarea);
    env.document.body.appendChild(outerEditable);

    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    root.render(<WikiWebShell rpcClient={mock.rpc} />);
    await flushAsync();

    // 1. Typing `/` inside <input>, <textarea>, or [contenteditable="true"] does NOT call preventDefault() or open CmdkPalette
    for (const editableTarget of [outerInput, outerTextarea, outerEditable]) {
      const evt = win.dispatch("keydown", { key: "/", target: editableTarget });
      flushPendingWork();
      assert.equal(evt.defaultPrevented, false);
      assert.equal(container.querySelector('[data-cmdk-dialog="true"]'), null);
    }

    // 2. Pressing `/` outside inputs calls preventDefault() and opens CmdkPalette
    const shellEl = container.querySelector('[data-wikiweb-shell="true"]')!;
    const outsideSlashEvent = win.dispatch("keydown", { key: "/", target: shellEl });
    flushPendingWork();
    assert.equal(outsideSlashEvent.defaultPrevented, true, "/ shortcut must call preventDefault()");
    assert.ok(container.querySelector('[data-cmdk-dialog="true"]'));

    // 3. Cross-vault jump from connected search result switches active workspace
    const cmdkInput = container.querySelector('[data-cmdk-input="true"]') as FakeElement;
    cmdkInput.value = "Org Token";
    cmdkInput.dispatchEvent(new FakeEvent("input", { bubbles: true }));
    await flushAsync();
    const connectedRow = container.querySelector(
      `[data-cmdk-row-id="connected:${PEER_WS_PATH}:D099-org-rule"]`,
    );
    assert.ok(connectedRow, "CmdkPalette must list connected result");
    clickElement(connectedRow);
    await flushAsync();
    assert.equal(
      mock.calls.some(
        (call) => call.method === "workspace.status" && call.params.workspacePath === PEER_WS_PATH,
      ),
      true,
      "jumping to connected hit must switch active workspace",
    );

    // 4. Re-open CmdkPalette, switch to Ask mode, and invoke Ask in chat -> calls ai.handoffAction
    win.dispatch("keydown", { key: "/", target: shellEl });
    flushPendingWork();
    const askInput = container.querySelector('[data-cmdk-input="true"]') as FakeElement;
    askInput.value = "rotate tokens";
    askInput.dispatchEvent(new FakeEvent("input", { bubbles: true }));
    flushPendingWork();
    askInput.dispatchEvent(new FakeEvent("keydown", { key: "Tab", bubbles: true }));
    await flushAsync();
    const handoffBtn = container.querySelector('[data-cmdk-ask-handoff="true"]');
    assert.ok(handoffBtn, "Ask view renders Ask in chat handoff button");
    clickElement(handoffBtn);
    await flushAsync();
    assert.equal(
      mock.calls.some(
        (call) =>
          call.method === "ai.handoffAction" &&
          (call.params as unknown as AiHandoffActionParams).action === "ask-in-chat",
      ),
      true,
    );

    root.unmount();
    flushPendingWork();
    outerInput.remove();
    outerTextarea.remove();
    outerEditable.remove();
    container.remove();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WOS-159: toothed gear SVG, Back-to-vault toast, host handoff gating, and scopeMode normalization", async () => {
  // 1. Legacy scopeMode: "workspace" normalizes to "unified-wizos"
  const fakeStorage = {
    getItem: () => JSON.stringify({ scopeMode: "workspace", activeView: "overview" }),
  };
  assert.equal(readPersistedShellState(fakeStorage).scopeMode, "unified-wizos");
  assert.equal(
    resolveInitialShellState(DEFAULT_SHELL_STATE, {
      scopeMode: "workspace" as unknown as typeof DEFAULT_SHELL_STATE.scopeMode,
    }).scopeMode,
    "unified-wizos",
  );

  // 2. Shell renders toothed gear SVG, Back toast on cross-vault jump, and respects host.supportsCodingAgentHandoff === false
  const env = installFakeGlobals();
  const win = installFakeWindow();
  const activeWs = makeWorkspace();
  const peerWs = makePeerWorkspace();
  const connectedItem = makeCatalogItem({
    id: "D099-org-rule",
    title: "Org Token Rule",
    navTitle: "Org Token Rule",
    isLocal: false,
    inherited: true,
    originKind: "peer-workspace",
    workspaceId: "org-docs",
    owningWorkspaceId: "org-docs",
    owningWorkspaceName: "Org Docs",
    owningWorkspacePath: PEER_WS_PATH,
  });
  const mock = createMockShellRpc({
    currentWorkspace: activeWs,
    availableWorkspaces: [activeWs, peerWs],
    catalogItems: [makeCatalogItem(), connectedItem],
    globalAiSettings: {
      source: "host-builtin",
      autoReviewFinishedChats: false,
      modelId: null,
      credential: {
        hasApiKey: false,
        storageKind: "none",
        keyHint: null,
      },
      capabilities: {
        planeA: "coding-agent-handoff",
        planeB: "host-agent",
        hostBuiltinAvailable: true,
        supportsInlineSimplify: true,
        supportsInlineAsk: true,
      },
    },
    askCitedResult: {
      workspaceId: "alpha-app",
      query: "rotate tokens",
      sentences: [
        {
          sentenceIndex: 0,
          text: "Rotate tokens weekly.",
          citationNumbers: [1],
          citations: [
            {
              citationNumber: 1,
              nodeId: "D099-org-rule",
              title: "Org Token Rule",
              type: "decision",
              status: "ratified-decision",
              excerpt: "Rotate tokens weekly.",
              owningWorkspaceName: "Org Docs",
              owningWorkspacePath: PEER_WS_PATH,
            },
          ],
        },
      ],
      sources: [
        {
          citationNumber: 1,
          nodeId: "D099-org-rule",
          title: "Org Token Rule",
          type: "decision",
          status: "ratified-decision",
          excerpt: "Rotate tokens weekly.",
          owningWorkspaceName: "Org Docs",
          owningWorkspacePath: PEER_WS_PATH,
        },
      ],
      answerText: "Rotate tokens weekly.",
      empty: false,
      synthesisMode: "passages-only",
      plane: "coding-agent-handoff",
      handoff: {
        action: "ask-in-chat",
        prompt: "Check Org Token Rule",
        citedNodeIds: ["D099-org-rule"],
      },
      prunerBudget: {
        renderedChars: 80,
        thresholdChars: 8192,
        headChars: 4096,
        tailChars: 1024,
        headroomChars: 8112,
        exceedsThreshold: false,
      },
    },
  });

  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    root.render(
      <WikiWebShell
        rpcClient={mock.rpc}
        host={{ supportsCodingAgentHandoff: false }}
      />,
    );
    await flushAsync();

    // Toothed gear SVG: 24x24 viewBox with <path> cogwheel, NOT 16x16 sun rays
    const gearBtn = container.querySelector('[data-wikiwiz-settings-trigger="true"]');
    assert.ok(gearBtn, "settings trigger button must render");
    const gearSvg = gearBtn.querySelector("svg");
    assert.ok(gearSvg, "settings trigger must contain an SVG");
    assert.equal(gearSvg.getAttribute("viewBox"), "0 0 24 24");
    assert.ok(gearSvg.querySelector("path"), "gear SVG must render cogwheel <path>");

    // host.supportsCodingAgentHandoff === false overrides globalAiSettings.capabilities.planeA on HomeView
    assert.equal(
      container.querySelector('[data-home-onboarding-handoff="true"]'),
      null,
      "host.supportsCodingAgentHandoff === false must hide coding-agent handoff button",
    );

    // Jump to connected peer workspace -> shows "← Back to Alpha App" toast
    const shellEl = container.querySelector('[data-wikiweb-shell="true"]')!;
    win.dispatch("keydown", { key: "/", target: shellEl });
    flushPendingWork();
    const askInput = container.querySelector('[data-cmdk-input="true"]') as FakeElement;
    askInput.value = "Org Token";
    askInput.dispatchEvent(new FakeEvent("input", { bubbles: true }));
    await flushAsync();
    const connectedRow = container.querySelector(
      `[data-cmdk-row-id="connected:${PEER_WS_PATH}:D099-org-rule"]`,
    );
    assert.ok(connectedRow, "CmdkPalette must list connected result");
    clickElement(connectedRow);
    await flushAsync();

    const backToast = container.querySelector('[data-wikiwiz-back-toast="true"]');
    assert.ok(backToast, "Cross-vault jump must display Back-to-previous-vault toast");
    assert.match(backToast.textContent ?? "", /← Back to Alpha App/u);

    // Clicking Back button jumps back to PRIMARY_WS_PATH and dismisses toast
    const backBtn = backToast.querySelector('[data-wikiwiz-back-action="true"]');
    assert.ok(backBtn, "Back toast must have action button");
    clickElement(backBtn);
    await flushAsync();
    assert.equal(container.querySelector('[data-wikiwiz-back-toast="true"]'), null);
    assert.equal(
      mock.calls.some(
        (call) => call.method === "workspace.status" && call.params.workspacePath === PRIMARY_WS_PATH,
      ),
      true,
    );

    // Jump again and dismiss with ×
    win.dispatch("keydown", { key: "/", target: shellEl });
    flushPendingWork();
    const searchAgain = container.querySelector('[data-cmdk-input="true"]') as FakeElement;
    searchAgain.value = "Org Token";
    searchAgain.dispatchEvent(new FakeEvent("input", { bubbles: true }));
    await flushAsync();
    const rowAgain = container.querySelector(
      `[data-cmdk-row-id="connected:${PEER_WS_PATH}:D099-org-rule"]`,
    );
    assert.ok(rowAgain);
    clickElement(rowAgain);
    await flushAsync();
    const dismissBtn = container.querySelector('[data-wikiwiz-back-dismiss="true"]');
    assert.ok(dismissBtn);
    clickElement(dismissBtn);
    flushPendingWork();
    assert.equal(container.querySelector('[data-wikiwiz-back-toast="true"]'), null);

    root.unmount();
    flushPendingWork();
    container.remove();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WOS-159: Inbox onDraftCombined wiring & pull-on-open/focus/before-approve with 15s debounce and backup guard", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  const baseInbox = makeInboxItem();
  const conflictProposal: InboxProposalItem = {
    ...baseInbox,
    proposal: {
      ...baseInbox.proposal,
      proposalId: "prop-conflict-1",
      targetNodeId: "spec-alpha",
      operation: "patch-node",
      status: "pending",
      rationale: "Conflicting team edit from backup pull",
      proposedMarkdown:
        "---\nid: spec-alpha\ntype: spec\nstatus: active-truth\n---\n\n# Alpha Specification\n\nTeammate paragraph.\n",
    },
    briefV2: {
      reasonPill: "team-conflict",
      originLabel: "Team backup conflict",
      summary: "Conflicting team edit from backup pull",
      impactLines: ["1 paragraph differs from local version."],
      defaultComparisonMode: "before-after",
      groupKey: "spec-alpha",
    },
  };

  // Case A: backup.enabled === false -> syncStorageNow is NEVER called
  const mockNoBackup = createMockShellRpc({
    inboxItems: [conflictProposal],
    storageStatus: {
      workspaceId: "alpha-app",
      workspacePath: PRIMARY_WS_PATH,
      mode: "in-repo",
      vaultPath: PRIMARY_WS_PATH,
      isGitRepo: true,
      backup: { enabled: false, scope: "unified" },
      syncHealth: "synced",
      pendingCommitCount: 0,
      hasConflict: false,
      quietWindowMs: 7000,
    },
  });

  try {
    const c1 = env.document.createElement("div");
    env.document.body.appendChild(c1);
    const r1 = createStandaloneRoot(asNode(c1), asDocument(env.document));
    r1.render(<WikiWebShell rpcClient={mockNoBackup.rpc} />);
    await flushAsync();
    win.dispatch("focus");
    await flushAsync();
    assert.equal(
      mockNoBackup.calls.filter((c) => c.method === "storage.syncNow").length,
      0,
      "syncStorageNow must NOT be called when backup is disabled",
    );
    r1.unmount();
    flushPendingWork();
    c1.remove();
  } finally {
    // keep env/win for Case B
  }

  // Case B: backup.enabled === true + remoteUrl -> pull on open, debounced on immediate focus, and onDraftCombined wired
  const syncNowCalls: Array<Record<string, unknown>> = [];
  const origDateNow = Date.now;
  let fakeNow = 1_000_000;
  Date.now = () => fakeNow;

  const mockWithBackup = createMockShellRpc({
    inboxItems: [conflictProposal],
    globalAiSettings: {
      source: "host-builtin",
      autoReviewFinishedChats: false,
      modelId: null,
      credential: {
        hasApiKey: false,
        storageKind: "none",
        keyHint: null,
      },
      capabilities: {
        planeA: "coding-agent-handoff",
        planeB: "host-agent",
        hostBuiltinAvailable: true,
        supportsInlineSimplify: true,
        supportsInlineAsk: true,
      },
    },
    storageStatus: {
      workspaceId: "alpha-app",
      workspacePath: PRIMARY_WS_PATH,
      mode: "in-repo",
      vaultPath: PRIMARY_WS_PATH,
      isGitRepo: true,
      backup: {
        enabled: true,
        scope: "unified",
        remoteUrl: "https://github.com/test/wiki-backup.git",
      },
      syncHealth: "synced",
      pendingCommitCount: 0,
      hasConflict: false,
      quietWindowMs: 7000,
    },
  });
  const baseRpc = mockWithBackup.rpc;
  const rpcWithSyncSpy = {
    ...baseRpc,
    syncStorageNow: async (params: { workspacePath?: string; pull?: boolean; push?: boolean }) => {
      syncNowCalls.push(params as Record<string, unknown>);
      return {
        synced: true,
        syncHealth: "synced" as const,
        status: {
          workspaceId: "alpha-app",
          workspacePath: PRIMARY_WS_PATH,
          mode: "in-repo" as const,
          vaultPath: PRIMARY_WS_PATH,
          isGitRepo: true,
          backup: {
            enabled: true,
            scope: "unified" as const,
            remoteUrl: "https://github.com/test/wiki-backup.git",
          },
          syncHealth: "synced" as const,
          pendingCommitCount: 0,
          hasConflict: false,
          quietWindowMs: 7000,
        },
      };
    },
  };

  try {
    const c2 = env.document.createElement("div");
    env.document.body.appendChild(c2);
    const r2 = createStandaloneRoot(asNode(c2), asDocument(env.document));
    r2.render(<WikiWebShell rpcClient={rpcWithSyncSpy} />);
    await flushAsync();

    // Open triggered 1 quiet pull
    assert.equal(syncNowCalls.length, 1);
    assert.deepEqual(syncNowCalls[0], {
      workspacePath: PRIMARY_WS_PATH,
      pull: true,
      push: false,
    });

    // Immediate focus within 15s is debounced
    win.dispatch("focus");
    await flushAsync();
    assert.equal(syncNowCalls.length, 1, "immediate focus within 15s must be debounced");

    // Focus after 16s triggers another pull
    fakeNow += 16_000;
    win.dispatch("focus");
    await flushAsync();
    assert.equal(syncNowCalls.length, 2, "focus after 15s debounce must trigger quiet pull");

    // Open Inbox and verify Draft combined button calls ai.handoffAction with combine-conflict
    const inboxNavBtn = c2.querySelector('[data-spine-target="catchup"]');
    assert.ok(inboxNavBtn, "Inbox nav button must render");
    clickElement(inboxNavBtn);
    await flushAsync();
    const draftCombinedBtn = c2.querySelector('[data-action="draft-combined-conflict"]');
    assert.ok(draftCombinedBtn, "team-conflict proposal must render Draft combined button");
    clickElement(draftCombinedBtn);
    await flushAsync();
    assert.equal(
      mockWithBackup.calls.some(
        (call) =>
          call.method === "ai.handoffAction" &&
          (call.params as unknown as AiHandoffActionParams).action === "combine-conflict",
      ),
      true,
      "Draft combined must invoke ai.handoffAction with action='combine-conflict'",
    );

    // Approving proposal after debounce triggers pull before review
    fakeNow += 16_000;
    const acceptBtn = c2.querySelector('[data-action="direct-approve-proposal"]');
    assert.ok(acceptBtn, "direct approve proposal button must render");
    clickElement(acceptBtn);
    await flushAsync();
    assert.equal(syncNowCalls.length, 3, "approving proposal after debounce must trigger pull");

    r2.unmount();
    flushPendingWork();
    c2.remove();
  } finally {
    Date.now = origDateNow;
    win.restore();
    env.restore();
  }
});
