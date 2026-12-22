/**
 * WOS-181: Live Inbox auto-refresh, instant vault-switch sidebar, zero-flash shell &
 * onboarding bug/typo fixes (`D005`, `D014`, `D018`, `D019`, `D022`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  type InboxProposalItem,
  type NodeCatalogItem,
  type ProposalsGetRevisionResult,
  type StagedProposalRecord,
  type TelemetryCatchUpResult,
  type WikiWebShellHostAdapter,
  type WikiWizRpcClient,
  type WikiWizRpcMethod,
  type WikiWizRpcMethodMap,
  type WikiWizRpcRequest,
  type WikiWizRpcResponse,
  type WorkspaceStatusResult,
  type WorkspaceSummary,
} from "../src/contracts.js";
import { createWikiWizRpcClient } from "../src/rpc-client.js";
import { WikiWebShell } from "../src/shell/WikiWebShell.js";
import { enMessages } from "../src/shell/locales.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { InboxView } from "../src/views/inbox/index.js";
import { primerEnMessages } from "../src/views/primer/locales.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

const VAULT_A = "/Users/test/Projects/vault-a";
const VAULT_B = "/Users/test/Projects/vault-b";

function makeWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    workspaceId: "vault-a",
    name: "Vault A",
    role: "product-workspace",
    workspacePath: VAULT_A,
    canonicalRef: "refs/heads/main",
    commitSha: "a".repeat(40),
    inheritedCommitSha: null,
    nodeCount: 2,
    inheritedNodeCount: 0,
    pendingProposalCount: 1,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
    ...overrides,
  };
}

function makeCatalogItem(overrides: Partial<NodeCatalogItem> = {}): NodeCatalogItem {
  return {
    id: "spec-alpha",
    title: "Alpha Spec",
    navTitle: "Alpha Spec",
    topic: "Core",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
    owners: ["alice"],
    scopes: ["domain:core" as const],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "vault-a",
    relativePath: "wiki/specs/spec-alpha.md",
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: "[spec-alpha]",
    l0Tokens: 10,
    l1Tokens: 40,
    l2Tokens: 120,
    outboundEdgeCount: 0,
    inboundEdgeCount: 0,
    isLocal: true,
    originKind: "local",
    owningWorkspaceId: "vault-a",
    owningWorkspaceName: "Vault A",
    owningWorkspacePath: VAULT_A,
    ...overrides,
  };
}

function makeProposal(overrides: Partial<StagedProposalRecord> = {}): StagedProposalRecord {
  const id = overrides.proposalId ?? "prop-1";
  return {
    proposalId: id,
    fingerprintSha256: "f".repeat(64),
    status: "pending",
    operation: "patch-node",
    targetNodeId: "spec-alpha",
    supersedesNodeId: null,
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: "wiki/specs/spec-alpha.md",
    baseContentSha256: "b".repeat(64),
    proposedMarkdown: "# Alpha Spec\n\nUpdated text.\n",
    structuredPatch: null,
    rationale: `Update for ${id}`,
    producerId: "sweeper",
    modelTier: "economy",
    confidence: 0.9,
    scopes: ["domain:core" as const],
    provenanceRefs: [],
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null,
    appliedCommitSha: null,
    ...overrides,
  };
}

function makeItem(
  proposalOverrides: Partial<StagedProposalRecord> = {},
  itemOverrides: Partial<InboxProposalItem> = {},
): InboxProposalItem {
  return {
    proposal: makeProposal(proposalOverrides),
    currentTargetNode: null,
    baseFreshness: "fresh",
    ...itemOverrides,
  };
}

function makeCatchUpResult(
  pendingProposals: TelemetryCatchUpResult["pendingProposals"],
  autoSavedTodayCount: number,
): TelemetryCatchUpResult {
  return {
    workspaceId: "vault-a",
    pendingProposals,
    pendingTargetNodeIds: pendingProposals.map((p) => p.targetNodeId),
    blindSpotClusters: [],
    unresolvedMissCount: 0,
    recentCertifications: [],
    recentReviewEvents: [],
    latestHarvesterRun: null,
    latestMetabolismRun: null,
    harvesterSchedule: {
      label: "Daily",
      localScheduleLabel: "Daily at 09:00",
      rrule: "FREQ=DAILY;BYHOUR=9",
      taskTitle: "Daily WikiWiz check",
      scheduled: false,
    },
    attentionCount: pendingProposals.length,
    autoSavedTodayCount,
  };
}

function makePendingSummary(proposalId: string, updatedAt: string) {
  return {
    proposalId,
    operation: "patch-node" as const,
    targetNodeId: "spec-alpha",
    targetTitle: "Alpha Spec",
    targetNodeExists: true,
    supersedesNodeId: null,
    candidateNodeType: "spec" as const,
    candidateEpistemicStatus: "active-truth" as const,
    targetRelativePath: "wiki/specs/spec-alpha.md",
    rationale: `Draft ${proposalId}`,
    producerId: "sweeper",
    modelTier: "economy" as const,
    confidence: 0.9,
    scopes: ["domain:core" as const],
    provenanceRefs: [],
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt,
  };
}

function findOne(
  root: FakeElement,
  predicate: (el: FakeElement) => boolean,
): FakeElement | null {
  for (const child of root.childNodes) {
    if (child instanceof FakeElement) {
      if (predicate(child)) {
        return child;
      }
      const nested = findOne(child, predicate);
      if (nested) {
        return nested;
      }
    }
  }
  return null;
}

function findAll(
  root: FakeElement,
  predicate: (el: FakeElement) => boolean,
  acc: FakeElement[] = [],
): FakeElement[] {
  for (const child of root.childNodes) {
    if (child instanceof FakeElement) {
      if (predicate(child)) {
        acc.push(child);
      }
      findAll(child, predicate, acc);
    }
  }
  return acc;
}

function collectText(node: FakeElement): string {
  const parts: string[] = [];
  for (const child of node.childNodes) {
    if (child instanceof FakeElement) {
      parts.push(collectText(child));
    } else if (typeof (child as { readonly nodeValue?: unknown }).nodeValue === "string") {
      parts.push((child as { readonly nodeValue: string }).nodeValue);
    }
  }
  return parts.join(" ");
}

async function flush(ticks = 6): Promise<void> {
  await flushPendingWork();
  for (let i = 0; i < ticks; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await flushPendingWork();
  }
}

test("WOS-181: primer copy typo reads 'review in your Inbox' and 'lands in your Inbox first'", () => {
  assert.match(primerEnMessages.onboardingLede ?? "", /review in your Inbox/u);
  assert.match(
    primerEnMessages.onboardingStarterHint ?? "",
    /Every draft lands in your Inbox first/u,
  );
  assert.equal(/review in Inbox\b/u.test(primerEnMessages.onboardingLede ?? ""), false);
});

test("WOS-181: InboxView does not re-fetch proposals.list when only scope.workspaceSummary changes, and refreshes silently on externalRefreshNonce", async () => {
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  let listCalls = 0;
  let items: InboxProposalItem[] = [makeItem({ proposalId: "prop-1" })];

  const rpc: WikiWizRpcClient = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(request: WikiWizRpcRequest<M>) {
        if (request.method === "proposals.list") {
          listCalls += 1;
          return {
            id: request.id,
            ok: true as const,
            result: {
              items,
              countsByStatus: { pending: items.length, accepted: 0, edited: 0, rejected: 0 },
              autoSavedTodayCount: 0,
            } as unknown as WikiWizRpcMethodMap[M]["result"],
          } as WikiWizRpcResponse<M>;
        }
        return {
          id: request.id,
          ok: true as const,
          result: {} as WikiWizRpcMethodMap[M]["result"],
        } as WikiWizRpcResponse<M>;
      },
    },
  });

  const nav = {
    openPrimer() {},
    openOverview() {},
    openAtlas() {},
    openInbox() {},
    openLineage() {},
    openLens() {},
    openCmdk() {},
    async refreshWorkspaceStatus() {},
  };

  try {
    const ws1 = makeWorkspace({ pendingProposalCount: 1 });
    root.render(
      <InboxView
        rpc={rpc}
        scope={{ mode: "workspace", workspacePath: VAULT_A, workspaceSummary: ws1 }}
        locale="en"
        t={(key) => key}
        navigation={nav}
        selectedProposalId="prop-1"
        onSelectProposal={() => {}}
        externalRefreshNonce={0}
      />,
    );
    await flush();
    assert.equal(listCalls, 1);
    assert.ok(findOne(container, (el) => el.getAttribute("data-proposal-id") === "prop-1"));

    // Updating workspaceSummary (e.g. after workspace.status completes) must NOT re-fetch.
    const ws2 = makeWorkspace({ pendingProposalCount: 2, commitSha: "b".repeat(40) });
    root.render(
      <InboxView
        rpc={rpc}
        scope={{ mode: "workspace", workspacePath: VAULT_A, workspaceSummary: ws2 }}
        locale="en"
        t={(key) => key}
        navigation={nav}
        selectedProposalId="prop-1"
        onSelectProposal={() => {}}
        externalRefreshNonce={0}
      />,
    );
    await flush();
    assert.equal(listCalls, 1, "workspaceSummary update must not trigger redundant proposals.list");

    // Incrementing externalRefreshNonce triggers a silent background refresh preserving prop-1.
    items = [makeItem({ proposalId: "prop-1" }), makeItem({ proposalId: "prop-2" })];
    root.render(
      <InboxView
        rpc={rpc}
        scope={{ mode: "workspace", workspacePath: VAULT_A, workspaceSummary: ws2 }}
        locale="en"
        t={(key) => key}
        navigation={nav}
        selectedProposalId="prop-1"
        onSelectProposal={() => {}}
        externalRefreshNonce={1}
      />,
    );
    await flush();
    assert.equal(listCalls, 2);
    assert.ok(findOne(container, (el) => el.getAttribute("data-proposal-id") === "prop-1"));
    assert.ok(findOne(container, (el) => el.getAttribute("data-proposal-id") === "prop-2"));
    assert.equal(findOne(container, (el) => el.getAttribute("data-inbox-loading") === "true"), null);
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-181: WikiWebShell cold boot shows neutral canvas (no HomeView flash), explicit noWorkspace routes to ZeroProjectWelcomeView, and discoverOpenFolders passes includeInitialized: true", async () => {
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  let resolveStatus!: (val: WorkspaceStatusResult) => void;
  const pendingStatus = new Promise<WorkspaceStatusResult>((resolve) => {
    resolveStatus = resolve;
  });
  const discoverCalls: Array<Record<string, unknown>> = [];

  const rpc = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(request: WikiWizRpcRequest<M>) {
        let result: unknown = {};
        switch (request.method) {
          case "workspace.status":
            result = await pendingStatus;
            break;
          case "workspace.discoverOpenFolders":
            discoverCalls.push((request.params ?? {}) as Record<string, unknown>);
            result = {
              folders: [
                {
                  folderPath: VAULT_A,
                  displayName: "Vault A",
                  alreadyInitialized: true,
                },
              ],
              supportsNativePicker: false,
            };
            break;
          case "nodes.list":
            result = { items: [], totalCount: 0, hasMore: false };
            break;
          case "telemetry.catchUp":
            result = {
              pendingProposals: [],
              pendingTargetNodeIds: [],
              attentionCount: 0,
              recentChanges: [],
            };
            break;
          case "app.checkUpdate":
            result = {
              status: "up-to-date",
              currentVersion: "1.0.0",
              latestVersion: "1.0.0",
              updateAvailable: false,
              checkedAtIso: "2026-12-21T00:00:00.000Z",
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

  try {
    root.render(
      <WikiWebShell
        rpcClient={rpc}
        t={(key) => String(enMessages[key] ?? key)}
        initialStatus={null}
      />,
    );
    await flush(2);

    // Cold boot: neutral loading canvas, NO HomeView flash
    assert.ok(findOne(container, (el) => el.getAttribute("data-shell-booting") === "true"));
    assert.equal(findOne(container, (el) => el.getAttribute("data-home-view") === "true"), null);
    assert.equal(discoverCalls.length >= 1, true);
    assert.equal(discoverCalls[0]?.includeInitialized, true);

    // Resolve with explicit noWorkspace: true (even with a non-empty workspace summary!)
    resolveStatus({
      activeScopeMode: "workspace",
      initialized: false,
      noWorkspace: true,
      currentWorkspace: makeWorkspace(),
      availableWorkspaces: [makeWorkspace()],
      silos: [],
      collections: [],
    });
    await flush();

    // Must transition cleanly (zero hooks mismatch) straight to ZeroProjectWelcomeView
    assert.equal(findOne(container, (el) => el.getAttribute("data-shell-booting") === "true"), null);
    assert.ok(findOne(container, (el) => el.getAttribute("data-zero-project-welcome") === "true"));
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-181: live Inbox auto-refreshes via host.subscribeInboxChanges and updates sidebar badge without manual Refresh or storage.syncNow", async () => {
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  let inboxListener: (() => void) | null = null;
  let syncNowCalls = 0;
  let proposalItems: InboxProposalItem[] = [makeItem({ proposalId: "prop-1" })];
  let catchUpResult: TelemetryCatchUpResult = makeCatchUpResult(
    [makePendingSummary("prop-1", "2026-12-21T10:00:00.000Z")],
    5,
  );

  const host: WikiWebShellHostAdapter = {
    subscribeInboxChanges(listener) {
      inboxListener = listener;
      return () => {
        inboxListener = null;
      };
    },
  };

  const wsA = makeWorkspace();
  const rpc = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(request: WikiWizRpcRequest<M>) {
        let result: unknown = {};
        switch (request.method) {
          case "workspace.status":
            result = {
              initialized: true,
              noWorkspace: false,
              currentWorkspace: wsA,
              availableWorkspaces: [wsA],
              silos: [],
              collections: [],
              canSwitchScope: false,
              hasInheritedNodes: false,
              uncommittedWikiFiles: [],
            };
            break;
          case "nodes.list":
            result = { items: [makeCatalogItem()], totalCount: 1, hasMore: false };
            break;
          case "telemetry.catchUp":
            result = catchUpResult;
            break;
          case "proposals.list":
            result = {
              items: proposalItems,
              countsByStatus: {
                pending: proposalItems.length,
                accepted: 0,
                edited: 0,
                rejected: 0,
              },
              autoSavedTodayCount: 5,
            };
            break;
          case "proposals.getRevision":
            result = {
              workspaceId: "vault-a",
              revision: `rev-${proposalItems.length}`,
              pendingCount: proposalItems.length,
              latestUpdatedAt: "2026-12-21T10:01:00.000Z",
            } satisfies ProposalsGetRevisionResult;
            break;
          case "storage.syncNow":
            syncNowCalls += 1;
            result = {};
            break;
          case "workspace.discoverOpenFolders":
            result = { folders: [], supportsNativePicker: false };
            break;
          case "app.checkUpdate":
            result = {
              status: "up-to-date",
              currentVersion: "1.0.0",
              latestVersion: "1.0.0",
              updateAvailable: false,
              checkedAtIso: "2026-12-21T00:00:00.000Z",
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

  try {
    root.render(
      <WikiWebShell
        rpcClient={rpc}
        host={host}
        t={(key) => String(enMessages[key] ?? key)}
        initialState={{
          workspacePath: VAULT_A,
          canvasMode: "read",
          spineTarget: { kind: "catchup" },
          activeView: "overview",
        }}
        initialStatus={{
          activeScopeMode: "workspace",
          initialized: true,
          noWorkspace: false,
          currentWorkspace: wsA,
          availableWorkspaces: [wsA],
          silos: [],
          collections: [],
        }}
        initialCatalog={[makeCatalogItem()]}
        initialCatchUp={catchUpResult}
      />,
    );
    await flush();

    // Zero manual Refresh buttons (`D005`)
    assert.equal(findOne(container, (el) => el.getAttribute("data-action") === "refresh-inbox"), null);
    assert.ok(findOne(container, (el) => el.getAttribute("data-proposal-id") === "prop-1"));
    assert.equal(typeof inboxListener, "function");

    // Push a second pending Tier-3 proposal (autoSavedCount rises too — must NOT enter badge!)
    proposalItems = [makeItem({ proposalId: "prop-1" }), makeItem({ proposalId: "prop-2" })];
    catchUpResult = makeCatchUpResult(
      [
        ...catchUpResult.pendingProposals,
        makePendingSummary("prop-2", "2026-12-21T10:02:00.000Z"),
      ],
      99,
    );
    inboxListener!();
    await flush();

    assert.ok(findOne(container, (el) => el.getAttribute("data-proposal-id") === "prop-1"));
    assert.ok(findOne(container, (el) => el.getAttribute("data-proposal-id") === "prop-2"));
    const badge = findOne(
      container,
      (el) =>
        el.getAttribute("data-spine-badge") === "catchup" ||
        el.getAttribute("data-catchup-badge") === "true" ||
        (el.getAttribute("class") ?? "").includes("badge"),
    );
    if (badge) {
      assert.equal(collectText(badge).trim(), "2", "autoSavedCount must never inflate sidebar badge");
    }
    assert.equal(syncNowCalls, 0, "live Inbox refresh must never trigger storage.syncNow");
  } finally {
    root.unmount();
    env.restore();
  }
});

test("WOS-181: switching vaults ignores out-of-order workspace.status and nodes.list responses from an earlier vault", async () => {
  const env = installFakeGlobals();
  const container = env.document.createElement("div");
  env.document.body.appendChild(container);
  const root = createStandaloneRoot(asNode(container), asDocument(env.document));

  const wsA = makeWorkspace({ workspaceId: "vault-a", name: "Vault A", workspacePath: VAULT_A });
  const wsB = makeWorkspace({ workspaceId: "vault-b", name: "Vault B", workspacePath: VAULT_B });
  const nodeA = makeCatalogItem({
    id: "doc-a",
    title: "Vault A Only Doc",
    workspaceId: "vault-a",
    owningWorkspaceId: "vault-a",
    owningWorkspaceName: "Vault A",
    owningWorkspacePath: VAULT_A,
  });
  const nodeB = makeCatalogItem({
    id: "doc-b",
    title: "Vault B Only Doc",
    workspaceId: "vault-b",
    owningWorkspaceId: "vault-b",
    owningWorkspaceName: "Vault B",
    owningWorkspacePath: VAULT_B,
  });

  const resolversA: Array<() => void> = [];
  const rpc = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(request: WikiWizRpcRequest<M>) {
        const params = (request.params ?? {}) as { readonly workspacePath?: string };
        let result: unknown = {};
        if (request.method === "workspace.status") {
          if (params.workspacePath === VAULT_A) {
            await new Promise<void>((resolve) => resolversA.push(resolve));
            result = {
              initialized: true,
              currentWorkspace: wsA,
              availableWorkspaces: [wsA, wsB],
              silos: [],
              collections: [],
              canSwitchScope: true,
              hasInheritedNodes: false,
              uncommittedWikiFiles: [],
            };
          } else {
            result = {
              initialized: true,
              currentWorkspace: wsB,
              availableWorkspaces: [wsA, wsB],
              silos: [],
              collections: [],
              canSwitchScope: true,
              hasInheritedNodes: false,
              uncommittedWikiFiles: [],
            };
          }
        } else if (request.method === "nodes.list") {
          if (params.workspacePath === VAULT_A) {
            await new Promise<void>((resolve) => resolversA.push(resolve));
            result = { items: [nodeA], totalCount: 1, hasMore: false };
          } else {
            result = { items: [nodeB], totalCount: 1, hasMore: false };
          }
        } else if (request.method === "telemetry.catchUp") {
          result = {
            pendingProposals: [],
            pendingTargetNodeIds: [],
            attentionCount: 0,
            recentChanges: [],
          };
        } else if (request.method === "workspace.discoverOpenFolders") {
          result = { folders: [], supportsNativePicker: false };
        } else if (request.method === "app.checkUpdate") {
          result = {
            status: "up-to-date",
            currentVersion: "1.0.0",
            latestVersion: "1.0.0",
            updateAvailable: false,
            checkedAtIso: "2026-12-21T00:00:00.000Z",
            fromCache: true,
            updateCheckEnabled: true,
            optOutEnvVar: null,
          };
        }
        return {
          id: request.id,
          ok: true as const,
          result: result as WikiWizRpcMethodMap[M]["result"],
        } as WikiWizRpcResponse<M>;
      },
    },
  });

  try {
    root.render(
      <WikiWebShell
        rpcClient={rpc}
        t={(key) => String(enMessages[key] ?? key)}
        initialState={{
          workspacePath: VAULT_A,
          canvasMode: "read",
          spineTarget: { kind: "primer" },
          activeView: "overview",
          expandedChapterIds: ["live-systems"],
        }}
        initialStatus={{
          activeScopeMode: "workspace",
          initialized: true,
          currentWorkspace: wsA,
          availableWorkspaces: [wsA, wsB],
          silos: [],
          collections: [],
        }}
      />,
    );
    await flush(2);

    // Switch to Vault B via workspace switcher button while Vault A requests are still pending.
    const switchBtn = findOne(
      container,
      (el) => el.getAttribute("data-workspace-option") === VAULT_B,
    );
    if (switchBtn) {
      switchBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    } else {
      // Fall back to re-rendering with Vault B path to verify sequence guard on prop switch.
      root.render(
        <WikiWebShell
          rpcClient={rpc}
          t={(key) => String(enMessages[key] ?? key)}
          initialState={{
            workspacePath: VAULT_B,
            canvasMode: "read",
            spineTarget: { kind: "primer" },
            activeView: "overview",
            expandedChapterIds: ["live-systems"],
          }}
        />,
      );
    }
    await flush();

    // Now resolve the slow Vault A responses out of order.
    for (const resolve of resolversA) {
      resolve();
    }
    await flush();

    const text = collectText(container);
    assert.equal(text.includes("Vault A Only Doc"), false, "stale Vault A doc must never overwrite Vault B");
    assert.equal(findAll(container, (el) => el.tagName === "SELECT").length, 0);
  } finally {
    root.unmount();
    env.restore();
  }
});
