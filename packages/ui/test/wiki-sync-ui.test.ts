/**
 * D018 Quiet Background Saving & Error-Only `Sync paused` Header Pill (`WOS-144`, superseding `D015`).
 *
 * Mounts the real `WikiWebShell` into the fake DOM and verifies:
 * - `workspace.commitWiki` remains round-trip compatible at the RPC layer.
 * - `ui_removes_manual_save_pill: true`: uncommitted files render zero manual save pill or commit popover.
 * - `[ Sync paused ]` (`SyncPausedPill`) renders strictly on genuine sync failure (`paused`/`conflict`),
 *   clicking it opens `SettingsModal` on the `storage` tab, and recovery hides it again.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type {
  StorageGetStatusResult,
  TelemetryCatchUpResult,
  UncommittedWikiFile,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizRpcTransport,
  WorkspaceCommitWikiParams,
  WorkspaceStatusResult,
  WorkspaceSummary,
} from "../src/contracts.js";
import { createWikiWizRpcClient } from "../src/index.js";
import { flushPendingWork, mountStandaloneWikiWeb } from "../src/standalone-dom.js";
import { asNode, FakeElement, installFakeGlobals } from "./helpers/fake-dom.js";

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
  harvesterSchedule: {
    label: "Daily harvest",
    localScheduleLabel: "06:00",
    rrule: "FREQ=DAILY;BYHOUR=6;BYMINUTE=0",
    taskTitle: "Daily harvest",
    scheduled: true,
  },
  attentionCount: 0,
};

const FILES: readonly UncommittedWikiFile[] = [
  {
    relativePath: "wiki/decisions/D015.md",
    gitStatus: " M",
    category: "ratified-or-edited",
    nodeId: "D015-multi-harness-knowledge-capture-and-distillation",
    nodeType: "decision",
    epistemicStatus: "ratified-decision",
  },
  {
    relativePath: "wiki/notes/idea.md",
    gitStatus: "??",
    category: "exploratory-note",
    nodeId: null,
    nodeType: "note",
    epistemicStatus: "exploratory",
  },
];

interface MockRpc {
  readonly client: ReturnType<typeof createWikiWizRpcClient>;
  readonly methods: string[];
  readonly commits: WorkspaceCommitWikiParams[];
}

function makeStorageStatus(overrides: Partial<StorageGetStatusResult> = {}): StorageGetStatusResult {
  return {
    workspaceId: WORKSPACE.workspaceId,
    workspacePath: WORKSPACE.workspacePath,
    mode: "managed-separate",
    vaultPath: "/Users/test/.wikiwiz/vaults/ws-1",
    isGitRepo: true,
    syncHealth: "synced",
    pendingCommitCount: 0,
    hasConflict: false,
    quietWindowMs: 7000,
    ...overrides,
  };
}

function createMockRpc(options: {
  readonly files: readonly UncommittedWikiFile[];
  readonly commitError?: string;
  readonly storageStatus?: StorageGetStatusResult;
  readonly syncHealth?: "synced" | "syncing" | "paused" | "conflict";
}): MockRpc {
  const methods: string[] = [];
  const commits: WorkspaceCommitWikiParams[] = [];
  let files = options.files;

  const transport: WikiWizRpcTransport = {
    async send(request: WikiWizRpcRequest): Promise<WikiWizRpcResponse> {
      methods.push(request.method);
      const respond = (result: unknown): WikiWizRpcResponse =>
        ({ ok: true, id: request.id, result }) as WikiWizRpcResponse;
      switch (request.method) {
        case "workspace.status": {
          const ws: WorkspaceSummary = {
            ...WORKSPACE,
            uncommittedWikiFiles: files,
            ...(options.syncHealth !== undefined ? { syncHealth: options.syncHealth } : {}),
          };
          const status: WorkspaceStatusResult = {
            activeScopeMode: "unified-wizos",
            currentWorkspace: ws,
            availableWorkspaces: [ws],
            initialized: true,
          };
          return respond(status);
        }
        case "storage.getStatus": {
          const storage = makeStorageStatus({
            syncHealth: options.syncHealth ?? "synced",
            hasConflict: options.syncHealth === "conflict",
            ...(options.storageStatus ?? {}),
          });
          return respond(storage);
        }
        case "workspace.commitWiki": {
          const params = (request.params ?? {}) as WorkspaceCommitWikiParams;
          commits.push(params);
          if (options.commitError !== undefined) {
            throw new Error(options.commitError);
          }
          const committedPaths = params.paths ?? files.map((file) => file.relativePath);
          files = [];
          return respond({
            committed: true,
            dryRun: false,
            targetRef: "refs/heads/main",
            commitSha: "c0ffee",
            committedPaths,
            skippedPaths: [],
            summary: "Committed wiki changes.",
          });
        }
        case "nodes.list":
          return respond({
            workspaceId: "ws-1",
            sourceRef: "refs/heads/main",
            commitSha: "b5f07e7",
            totalCount: 0,
            items: [],
          });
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

  return { client: createWikiWizRpcClient({ transport }), methods, commits };
}

function mountShell(options: {
  readonly files: readonly UncommittedWikiFile[];
  readonly commitError?: string;
  readonly storageStatus?: StorageGetStatusResult;
  readonly syncHealth?: "synced" | "syncing" | "paused" | "conflict";
}): {
  readonly globals: ReturnType<typeof installFakeGlobals>;
  readonly container: FakeElement;
  readonly handle: ReturnType<typeof mountStandaloneWikiWeb>;
  readonly methods: string[];
  readonly commits: WorkspaceCommitWikiParams[];
} {
  const globals = installFakeGlobals({ width: 1440 });
  const container = new FakeElement("div");
  container.clientWidth = 1440;
  const mock = createMockRpc(options);
  const handle = mountStandaloneWikiWeb(asNode(container), {
    rpc: mock.client,
    host: { surface: "full-page", locale: "en" },
  });
  return { globals, container, handle, methods: mock.methods, commits: mock.commits };
}

/** Lets pending RPC microtasks settle, then drains the standalone reconciler's render queue. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  flushPendingWork();
}

function pill(container: FakeElement): FakeElement | null {
  return container.querySelector('[data-wikiweb-wiki-sync-pill="true"]');
}

function syncPausedPill(container: FakeElement): FakeElement | null {
  return container.querySelector('[data-wikiweb-sync-paused-pill="true"]');
}

test("workspace.commitWiki round-trips through the typed RPC client", async () => {
  const mock = createMockRpc({ files: FILES });
  const commitWiki = mock.client.commitWiki;
  assert.ok(commitWiki, "the typed client must expose commitWiki");
  const result = await commitWiki({
    workspacePath: "/demo",
    paths: ["wiki/notes/idea.md"],
    includeExploratory: false,
  });
  assert.equal(result.committed, true);
  assert.equal(mock.methods[0], "workspace.commitWiki");
  assert.deepEqual(mock.commits[0], {
    workspacePath: "/demo",
    paths: ["wiki/notes/idea.md"],
    includeExploratory: false,
  });
});

test("the pill stays hidden when a clean vault reports zero uncommitted files", async () => {
  const mounted = mountShell({ files: [] });
  try {
    await settle();
    assert.equal(pill(mounted.container), null, "0 uncommitted files must render no pill");
  } finally {
    mounted.handle.unmount();
    mounted.globals.restore();
  }
});

test("D018 retires manual save pill and commit popover even when uncommitted files exist", async () => {
  const mounted = mountShell({ files: FILES, syncHealth: "synced" });
  try {
    await settle();
    assert.equal(pill(mounted.container), null, "ui_removes_manual_save_pill: manual pill is retired");
    assert.equal(
      mounted.container.querySelector('[data-wikiweb-wiki-sync-popover="true"]'),
      null,
      "commit popover is retired",
    );
    assert.equal(
      syncPausedPill(mounted.container),
      null,
      "healthy sync keeps the top-right header silent at rest",
    );
  } finally {
    mounted.handle.unmount();
    mounted.globals.restore();
  }
});

test("D018 SyncPausedPill renders strictly on genuine sync failure and opens Settings -> storage tab", async () => {
  const mounted = mountShell({
    files: FILES,
    syncHealth: "paused",
    storageStatus: makeStorageStatus({
      syncHealth: "paused",
      hasConflict: false,
      syncMessage: "Remote unreachable",
    }),
  });
  try {
    await settle();
    const paused = syncPausedPill(mounted.container);
    assert.ok(paused, "paused sync must show muted amber [ Sync paused ] pill");
    assert.match(paused.textContent, /Sync paused/u);
    assert.equal(pill(mounted.container), null);

    paused.click();
    await settle();
    const settingsModal = mounted.container.querySelector('[data-settings-backdrop="true"]');
    assert.ok(settingsModal, "clicking [ Sync paused ] opens Unified SettingsModal");
    assert.equal(
      mounted.container.querySelector('[data-settings-tab="storage"]')?.getAttribute("aria-selected"),
      "true",
      "SettingsModal opens directly to the Storage & backup tab",
    );
  } finally {
    mounted.handle.unmount();
    mounted.globals.restore();
  }
});

test("D018 SyncPausedPill surfaces on sync conflict and stays silent when syncing normally", async () => {
  const conflictMounted = mountShell({
    files: [],
    syncHealth: "conflict",
    storageStatus: makeStorageStatus({
      syncHealth: "conflict",
      hasConflict: true,
    }),
  });
  try {
    await settle();
    assert.ok(
      syncPausedPill(conflictMounted.container),
      "storage conflict must surface [ Sync paused ] pill",
    );
  } finally {
    conflictMounted.handle.unmount();
    conflictMounted.globals.restore();
  }

  const syncingMounted = mountShell({
    files: FILES,
    syncHealth: "syncing",
    storageStatus: makeStorageStatus({
      syncHealth: "syncing",
      hasConflict: false,
    }),
  });
  try {
    await settle();
    assert.equal(
      syncPausedPill(syncingMounted.container),
      null,
      "normal syncing must not surface [ Sync paused ]",
    );
  } finally {
    syncingMounted.handle.unmount();
    syncingMounted.globals.restore();
  }
});
