/**
 * WOS-142: Always-visible Project Switcher lifecycle, clean local sidebar &
 * storage-first onboarding UI tests (`D018`, `D021`, `D022`, `D023`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import type {
  AiGlobalSettings,
  AiHandoffActionParams,
  DiscoveredOpenFolder,
  NodeCatalogItem,
  OnboardingInitializeParams,
  OnboardingPreviewResult,
  TelemetryCatchUpResult,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WorkspaceSummary,
} from "../src/contracts.js";
import { WorkspaceSwitcherControls } from "../src/design-system/index.js";
import { createWikiWizRpcClient } from "../src/rpc-client.js";
import { dedupeAvailableWorkspaces } from "../src/shell/WikiWebShell.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { WikiWizSpine } from "../src/views/catchup/spine.js";
import {
  HomeView,
  humanizeFolderBasename,
  PrimerOnboardingView,
  ZeroProjectWelcomeView,
} from "../src/views/primer/index.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

function installFakeWindow(): {
  restore: () => void;
} {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  (globalThis as { window?: unknown }).window = {
    innerWidth: 1280,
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
  };
  return {
    restore() {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    },
  };
}

function makeWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    workspaceId: "customer-portal",
    name: "Customer Portal",
    role: "product-workspace",
    workspacePath: "/Users/test/Projects/customer-portal",
    canonicalRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodeCount: 8,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
    ...overrides,
  };
}

function makeCatalogItem(overrides: Partial<NodeCatalogItem> = {}): NodeCatalogItem {
  return {
    id: "spec-auth",
    title: "Auth flow",
    navTitle: "Auth flow",
    topic: "Core",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
    owners: ["alice"],
    scopes: ["domain:auth"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "customer-portal",
    relativePath: "wiki/specs/spec-auth.md",
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: "[spec-auth]",
    l0Tokens: 10,
    l1Tokens: 40,
    l2Tokens: 120,
    outboundEdgeCount: 0,
    inboundEdgeCount: 0,
    isLocal: true,
    originKind: "local",
    ...overrides,
  };
}

function makeCatchUp(overrides: Partial<TelemetryCatchUpResult> = {}): TelemetryCatchUpResult {
  return {
    workspaceId: "customer-portal",
    pendingProposals: [],
    pendingTargetNodeIds: [],
    blindSpotClusters: [],
    unresolvedMissCount: 0,
    recentCertifications: [],
    recentReviewEvents: [],
    attentionCount: 0,
    harvesterSchedule: {
      label: "Sweeper",
      rrule: "FREQ=DAILY;BYHOUR=6;BYMINUTE=0",
      localScheduleLabel: "6:00 am",
      taskTitle: "Sweep WikiWiz",
      scheduled: false,
    },
    sweeperSchedule: {
      label: "Sweeper",
      rrule: "FREQ=DAILY;BYHOUR=6;BYMINUTE=0",
      localScheduleLabel: "Manual",
      taskTitle: "Sweep WikiWiz",
      scheduled: false,
    },
    latestHarvesterRun: null,
    latestMetabolismRun: null,
    ...overrides,
  };
}

function setInputValue(input: FakeElement, nextValue: string): void {
  input.value = nextValue;
  input.dispatchEvent(new FakeEvent("input", { bubbles: true }));
  flushPendingWork();
}

function clickElement(el: FakeElement | null): void {
  assert.ok(el, "expected clickable element to exist");
  el.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  flushPendingWork();
}

async function flushAsync(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

function makeMockRpc(
  handler: (method: string, params: unknown) => unknown | Promise<unknown>,
) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const client = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(
        request: WikiWizRpcRequest<M>,
      ): Promise<WikiWizRpcResponse<M>> {
        calls.push({ method: request.method, params: request.params });
        const result = await handler(request.method, request.params);
        return {
          ok: true,
          id: request.id,
          result: result as WikiWizRpcResponse<M> extends { ok: true; result: infer R } ? R : never,
        } as WikiWizRpcResponse<M>;
      },
    },
  });
  return { client, calls };
}

test("WorkspaceSwitcherControls stays visible for 1 project, shows chain-link icon when connected, excludes Spaces/Groups and Manage connections", () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const soloConnected = makeWorkspace({
      connections: [
        {
          targetWorkspaceId: "acme-org",
          targetWorkspaceName: "Acme Org",
          activeReadsPeer: true,
          peerReadsActive: false,
        },
      ],
    });

    root.render(
      <WorkspaceSwitcherControls
        workspaces={[soloConnected]}
        silos={[
          { siloId: "work", name: "Work", workspaceCount: 1 },
          { siloId: "personal", name: "Personal", workspaceCount: 0 },
        ]}
        collections={[
          {
            collectionId: "suite",
            siloId: "work",
            name: "Suite",
            workspaceIds: ["customer-portal"],
          },
        ]}
        activeWorkspacePath={soloConnected.workspacePath}
        onSelectWorkspace={() => {}}
      />,
    );
    flushPendingWork();

    const trigger = container.querySelector('[data-wikiweb-workspace-select="true"]');
    assert.ok(trigger, "switcher trigger must remain visible for a single project");
    assert.match(trigger.textContent, /Customer Portal/u);
    assert.ok(
      trigger.querySelector('[data-switcher-link-icon="true"]'),
      "connected active project shows quiet chain-link icon",
    );

    clickElement(trigger);

    assert.equal(
      container.querySelector('[data-wikiweb-silo-select="true"]'),
      null,
      "Spaces tabs must stay hidden post-v1.0.0 deferral",
    );
    assert.equal(
      container.querySelector('[data-switcher-group-label]'),
      null,
      "Collection group headers must stay hidden",
    );
    assert.equal(
      container.textContent.includes("Manage connections"),
      false,
      "Manage connections link must never appear inside the switcher",
    );
    assert.equal(container.querySelectorAll("select").length, 0);

    // Unconnected workspace renders zero chain-link icons.
    const soloPrivate = makeWorkspace({ connections: [] });
    root.render(
      <WorkspaceSwitcherControls
        workspaces={[soloPrivate]}
        activeWorkspacePath={soloPrivate.workspacePath}
        onSelectWorkspace={() => {}}
      />,
    );
    flushPendingWork();
    assert.equal(container.querySelector('[data-switcher-link-icon="true"]'), null);

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WorkspaceSwitcherControls uses flush-right 24px row actions with Rename & non-destructive Remove on desktop and compact", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const ws1 = makeWorkspace({
      workspaceId: "portal",
      name: "Customer Portal",
      workspacePath: "/Users/test/Projects/customer-portal",
    });
    const ws2 = makeWorkspace({
      workspaceId: "billing",
      name: "Billing API",
      workspacePath: "/Users/test/Projects/billing-api",
      connections: [
        {
          targetWorkspaceId: "portal",
          targetWorkspaceName: "Customer Portal",
          activeReadsPeer: false,
          peerReadsActive: true,
        },
      ],
    });

    const renamedEvents: string[] = [];
    const removedEvents: Array<{ deletedFiles: false; workspaceId: string }> = [];
    const { client, calls } = makeMockRpc(async (method, params) => {
      if (method === "workspace.rename") {
        const p = params as { name: string };
        return {
          workspaceId: "billing",
          previousName: "Billing API",
          name: p.name,
          workspace: { ...ws2, name: p.name },
          registryPath: "/Users/test/.wikiwiz/registry.json",
        };
      }
      if (method === "workspace.unregister") {
        return {
          unregistered: true,
          workspaceId: "billing",
          workspacePath: ws2.workspacePath,
          deletedFiles: false as const,
          nextWorkspace: ws1,
          registryPath: "/Users/test/.wikiwiz/registry.json",
        };
      }
      return {};
    });

    for (const compact of [false, true]) {
      root.render(
        <WorkspaceSwitcherControls
          rpc={client}
          compact={compact}
          workspaces={[ws1, ws2]}
          activeWorkspacePath={ws1.workspacePath}
          onSelectWorkspace={() => {}}
          onWorkspaceRenamed={(res) => renamedEvents.push(res.name)}
          onWorkspaceRemoved={(res) =>
            removedEvents.push({
              deletedFiles: res.deletedFiles,
              workspaceId: res.workspaceId,
            })
          }
        />,
      );
      flushPendingWork();

      const rootEl = container.querySelector('[data-project-switcher="true"]');
      assert.equal(rootEl?.getAttribute("data-switcher-compact"), compact ? "true" : "false");

      clickElement(container.querySelector('[data-wikiweb-workspace-select="true"]'));

      // Active row has check mark at rest; inactive row has zero check mark gutter.
      const row1 = container.querySelector(`[data-workspace-row="${ws1.workspacePath}"]`) as FakeElement;
      const row2 = container.querySelector(`[data-workspace-row="${ws2.workspacePath}"]`) as FakeElement;
      assert.ok(row1.querySelector('[data-switcher-row-check="true"]'));
      assert.equal(row2.querySelector('[data-switcher-row-check="true"]'), null);
      assert.ok(row1.querySelector('[data-switcher-row-trailing="true"]'));
      assert.ok(row2.querySelector('[data-switcher-row-trailing="true"]'));

      // Hovering active row swaps check mark to `···` in-place.
      row1.dispatchEvent(new FakeEvent("mouseover", { bubbles: true }));
      flushPendingWork();
      assert.equal(row1.querySelector('[data-switcher-row-check="true"]'), null);
      assert.ok(row1.querySelector(`[data-switcher-row-menu-btn="${ws1.workspacePath}"]`));

      // Open `···` menu on inactive row -> Rename
      clickElement(
        container.querySelector(`[data-switcher-row-menu-btn="${ws2.workspacePath}"]`),
      );
      clickElement(container.querySelector('[data-switcher-row-action="rename"]'));

      const renameInput = container.querySelector(
        `[data-switcher-rename-input="${ws2.workspacePath}"]`,
      ) as FakeElement;
      assert.ok(renameInput);
      setInputValue(renameInput, "Billing Service");
      clickElement(container.querySelector(`[data-switcher-rename-save="${ws2.workspacePath}"]`));
      await flushAsync();

      // Open `···` menu on ws2 -> Remove from WikiWiz (non-destructive confirmation)
      clickElement(
        container.querySelector(`[data-switcher-row-menu-btn="${ws2.workspacePath}"]`),
      );
      clickElement(container.querySelector('[data-switcher-row-action="remove"]'));
      const confirmBox = container.querySelector(
        `[data-switcher-remove-confirm="${ws2.workspacePath}"]`,
      );
      assert.ok(confirmBox);
      assert.match(confirmBox.textContent, /untouched on disk/iu);
      clickElement(
        container.querySelector(`[data-switcher-remove-confirm-btn="${ws2.workspacePath}"]`),
      );
      await flushAsync();
    }

    assert.deepEqual(renamedEvents, ["Billing Service", "Billing Service"]);
    assert.deepEqual(removedEvents, [
      { deletedFiles: false, workspaceId: "billing" },
      { deletedFiles: false, workspaceId: "billing" },
    ]);
    assert.equal(calls.filter((c) => c.method === "workspace.rename").length, 2);
    assert.equal(calls.filter((c) => c.method === "workspace.unregister").length, 2);

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WorkspaceSwitcherControls uses Option A switcher (registered projects + '+ Add project'), reveals Found in your editor on click, and opens native picker via Choose another folder (WOS-197)", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const ws1 = makeWorkspace();
    const registered: string[] = [];
    const openFolders: DiscoveredOpenFolder[] = [
      {
        folderPath: "/Users/test/Projects/docs-hub",
        displayName: "Docs Hub",
        source: "vscode",
        alreadyInitialized: false,
        alreadyRegistered: false,
        matchedBackupVaultSlug: "docs-hub-backup",
      },
    ];

    const { client, calls } = makeMockRpc(async (method, params) => {
      if (method === "workspace.discoverOpenFolders") {
        return { folders: openFolders, supportsNativePicker: true };
      }
      if (method === "workspace.pickFolder") {
        return {
          cancelled: false,
          folderPath: "/Users/test/Projects/picked-repo",
          displayName: "Picked Repo",
          supportsNativePicker: true,
        };
      }
      if (method === "workspace.register") {
        const p = params as { workspacePath: string; name?: string };
        return {
          registered: true,
          alreadyInitialized: false,
          workspace: makeWorkspace({
            workspaceId: "new",
            name: p.name ?? "New",
            workspacePath: p.workspacePath,
          }),
          registryPath: "/Users/test/.wikiwiz/registry.json",
        };
      }
      return {};
    });

    root.render(
      <WorkspaceSwitcherControls
        rpc={client}
        workspaces={[ws1]}
        activeWorkspacePath={ws1.workspacePath}
        onSelectWorkspace={() => {}}
        onWorkspaceRegistered={(res) => registered.push(res.workspace.workspacePath)}
      />,
    );
    flushPendingWork();

    clickElement(container.querySelector('[data-wikiweb-workspace-select="true"]'));
    await flushAsync();

    // Main switcher popover shows ONLY registered projects + "+ Add project" (zero open-folder rows).
    assert.equal(container.querySelector('[data-open-in-window="true"]'), null);
    assert.equal(container.querySelector('[data-open-folder-row="/Users/test/Projects/docs-hub"]'), null);
    const addProjectBtn = container.querySelector('[data-switcher-action="add-project"]');
    assert.ok(addProjectBtn);
    assert.equal(addProjectBtn.textContent, "+ Add project");
    assert.equal(container.querySelector('[data-add-project-form="true"]'), null);

    // Clicking "+ Add project" transitions to the Add a project view with "Found in your editor".
    clickElement(addProjectBtn);
    await flushAsync();
    const openWindowSection = container.querySelector('[data-open-in-window="true"]');
    assert.ok(openWindowSection);
    assert.match(openWindowSection.textContent, /Found in your editor/u);
    assert.match(openWindowSection.textContent, /Docs Hub/u);
    assert.match(openWindowSection.textContent, /Backup found in your sync repo/u);

    const chooseAnotherBtn = container.querySelector('[data-switcher-action="choose-another-folder"]');
    assert.ok(chooseAnotherBtn);
    assert.equal(chooseAnotherBtn.textContent, "Choose another folder…");
    assert.equal(
      container.querySelector('[data-add-project-form="true"]'),
      null,
      "manual path input must not render when native folder picker is supported",
    );

    // Back returns cleanly to the main switcher list.
    clickElement(container.querySelector('[data-switcher-action="add-project-back"]'));
    assert.equal(container.querySelector('[data-open-in-window="true"]'), null);
    assert.ok(container.querySelector('[data-switcher-action="add-project"]'));

    // Re-enter "+ Add project" and 1-click Reconnect.
    clickElement(container.querySelector('[data-switcher-action="add-project"]'));
    const docsHubRow = container.querySelector('[data-open-folder-row="/Users/test/Projects/docs-hub"]');
    assert.ok(docsHubRow?.querySelector('[data-open-folder-backup-chip="true"]'));
    assert.equal(
      container.querySelector('[data-open-folder-action="/Users/test/Projects/docs-hub"]')?.textContent,
      "Reconnect",
    );
    clickElement(container.querySelector('[data-open-folder-action="/Users/test/Projects/docs-hub"]'));
    await flushAsync();
    assert.deepEqual(registered, ["/Users/test/Projects/docs-hub"]);

    // Reopen, click "+ Add project", then "Choose another folder…" -> opens native folder picker.
    clickElement(container.querySelector('[data-wikiweb-workspace-select="true"]'));
    await flushAsync();
    clickElement(container.querySelector('[data-switcher-action="add-project"]'));
    clickElement(container.querySelector('[data-switcher-action="choose-another-folder"]'));
    await flushAsync();
    assert.deepEqual(registered, [
      "/Users/test/Projects/docs-hub",
      "/Users/test/Projects/picked-repo",
    ]);

    // Remote/headless fallback (supportsNativePicker: false) still shows manual path form on Add project
    root.render(
      <WorkspaceSwitcherControls
        rpc={client}
        workspaces={[ws1]}
        activeWorkspacePath={ws1.workspacePath}
        supportsNativePicker={false}
        onSelectWorkspace={() => {}}
        onWorkspaceRegistered={(res) => registered.push(res.workspace.workspacePath)}
      />,
    );
    flushPendingWork();
    clickElement(container.querySelector('[data-wikiweb-workspace-select="true"]'));
    clickElement(container.querySelector('[data-switcher-action="add-project"]'));
    await flushAsync();
    const pathField = container.querySelector('[data-add-project-field="path"]') as FakeElement;
    assert.ok(pathField);
    setInputValue(pathField, "/Users/test/Projects/manual-repo");
    clickElement(container.querySelector('[data-add-project-action="submit"]'));
    await flushAsync();
    assert.deepEqual(registered, [
      "/Users/test/Projects/docs-hub",
      "/Users/test/Projects/picked-repo",
      "/Users/test/Projects/manual-repo",
    ]);
    assert.ok(calls.some((c) => c.method === "workspace.discoverOpenFolders"));
    assert.ok(calls.some((c) => c.method === "workspace.pickFolder"));

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WorkspaceSwitcherControls deduplicates managed-separate folders, hides Backup found on initialized folders, and aligns Open/Reconnect/Set up actions (WOS-184)", () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const managedWorkspace = makeWorkspace({
      workspaceId: "managed-app",
      name: "Managed App",
      workspacePath: "/Users/test/Projects/managed-app",
      storageConfig: {
        mode: "managed-separate",
        managedVaultPath: "/Users/test/.wikiwiz/vaults/managed-app",
        projectRoot: "/Users/test/Projects/managed-app-root",
      } as WorkspaceSummary["storageConfig"],
    });

    const discoveredFolders: DiscoveredOpenFolder[] = [
      {
        folderPath: "/Users/test/Projects/flag-registered",
        displayName: "Flag Registered",
        source: "vscode",
        alreadyInitialized: true,
        alreadyRegistered: true,
      },
      {
        folderPath: "/Users/test/Projects/managed-app-root/",
        displayName: "Managed Root Alias",
        source: "vscode",
        alreadyInitialized: true,
        alreadyRegistered: false,
      },
      {
        folderPath: "/Users/test/.wikiwiz/vaults/managed-app",
        displayName: "Managed Vault Dir",
        source: "vscode",
        alreadyInitialized: true,
        alreadyRegistered: false,
      },
      {
        folderPath: "/Users/test/Projects/ready-with-backup",
        displayName: "Ready With Backup",
        source: "vscode",
        alreadyInitialized: true,
        alreadyRegistered: false,
        matchedBackupVaultSlug: "ready-with-backup",
      },
      {
        folderPath: "/Users/test/Projects/fresh-with-backup",
        displayName: "Fresh With Backup",
        source: "vscode",
        alreadyInitialized: false,
        alreadyRegistered: false,
        matchedBackupVaultSlug: "fresh-with-backup",
      },
      {
        folderPath: "/Users/test/Projects/fresh-no-backup",
        displayName: "Fresh No Backup",
        source: "vscode",
        alreadyInitialized: false,
        alreadyRegistered: false,
      },
    ];

    root.render(
      <WorkspaceSwitcherControls
        workspaces={[managedWorkspace]}
        activeWorkspacePath={managedWorkspace.workspacePath}
        discoveredFolders={discoveredFolders}
        onSelectWorkspace={() => {}}
      />,
    );
    flushPendingWork();

    clickElement(container.querySelector('[data-wikiweb-workspace-select="true"]'));

    // Main switcher popover has zero open-folder rows (Option A).
    assert.equal(container.querySelector('[data-open-in-window="true"]'), null);

    // Clicking "+ Add project" reveals the deduplicated "Found in your editor" rows.
    clickElement(container.querySelector('[data-switcher-action="add-project"]'));

    // Registered folders hidden via alreadyRegistered flag, storageConfig.projectRoot, and managedVaultPath.
    assert.equal(container.querySelector('[data-open-folder-row="/Users/test/Projects/flag-registered"]'), null);
    assert.equal(container.querySelector('[data-open-folder-row="/Users/test/Projects/managed-app-root/"]'), null);
    assert.equal(container.querySelector('[data-open-folder-row="/Users/test/.wikiwiz/vaults/managed-app"]'), null);

    // Unregistered already-initialized folder with backup match hides backup subtitle and shows "Open".
    const readyRow = container.querySelector('[data-open-folder-row="/Users/test/Projects/ready-with-backup"]');
    assert.ok(readyRow);
    assert.equal(readyRow.querySelector('[data-open-folder-backup-chip="true"]'), null);
    assert.equal(readyRow.textContent.includes("Backup found"), false);
    assert.match(readyRow.textContent, /Existing WikiWiz docs found/u);
    assert.equal(
      container.querySelector('[data-open-folder-action="/Users/test/Projects/ready-with-backup"]')?.textContent,
      "Open",
    );

    // Uninitialized folder with backup match shows "Backup found in your sync repo" and "Reconnect".
    const backupRow = container.querySelector('[data-open-folder-row="/Users/test/Projects/fresh-with-backup"]');
    assert.ok(backupRow);
    assert.ok(backupRow.querySelector('[data-open-folder-backup-chip="true"]'));
    assert.match(backupRow.textContent, /Backup found in your sync repo/u);
    assert.equal(
      container.querySelector('[data-open-folder-action="/Users/test/Projects/fresh-with-backup"]')?.textContent,
      "Reconnect",
    );

    // Uninitialized folder without backup shows "Not set up yet" and "Set up".
    const freshRow = container.querySelector('[data-open-folder-row="/Users/test/Projects/fresh-no-backup"]');
    assert.ok(freshRow);
    assert.equal(freshRow.querySelector('[data-open-folder-backup-chip="true"]'), null);
    assert.match(freshRow.textContent, /Not set up yet/u);
    assert.equal(
      container.querySelector('[data-open-folder-action="/Users/test/Projects/fresh-no-backup"]')?.textContent,
      "Set up",
    );

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("CatchUpSpine filters out foreign docs, adds zero-badge Recent changes, retires SpineSettingsGear, and opens AI settings on footer click", () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const { client } = makeMockRpc(() => ({}));
    const localDoc = makeCatalogItem({
      id: "spec-local",
      title: "Local spec",
      navTitle: "Local spec",
      isLocal: true,
      originKind: "local",
    });
    const foreignOriginDoc = makeCatalogItem({
      id: "spec-foreign-origin",
      title: "Foreign origin spec",
      navTitle: "Foreign origin spec",
      isLocal: false,
      originKind: "peer-workspace",
      originWorkspaceName: "Billing",
    });
    const foreignInheritedDoc = makeCatalogItem({
      id: "spec-inherited",
      title: "Inherited spec",
      navTitle: "Inherited spec",
      inherited: true,
      originKind: "inherited-parent",
      originWorkspaceName: "Acme Org",
    });

    let recentClicks = 0;
    let aiSettingsClicks = 0;

    root.render(
      <WikiWizSpine
        rpc={client}
        scope={{
          mode: "workspace",
          workspacePath: "/Users/test/Projects/customer-portal",
          workspaceSummary: makeWorkspace(),
        }}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={[localDoc, foreignOriginDoc, foreignInheritedDoc]}
        catchUpData={makeCatchUp()}
        expandedChapterIds={["live-systems"]}
        onSelectRecentChanges={() => {
          recentClicks += 1;
        }}
        onOpenAiSettings={() => {
          aiSettingsClicks += 1;
        }}
        aiSettings={{
          autoCaptureEnabled: true,
          backgroundModel: null,
          defaultModel: { provider: "deepseek", model: "deepseek-chat" },
          effectiveModel: { provider: "deepseek", model: "deepseek-chat" },
          availableModels: [],
          persistenceMode: "memory",
        }}
      />,
    );
    flushPendingWork();

    // 1. Local-only sidebar filtering
    assert.ok(container.querySelector('[data-spine-doc="spec-local"]'));
    assert.equal(container.querySelector('[data-spine-doc="spec-foreign-origin"]'), null);
    assert.equal(container.querySelector('[data-spine-doc="spec-inherited"]'), null);

    // 2. Calm Recent changes nav entry near Inbox with zero badge
    const recentBtn = container.querySelector('[data-spine-target="recent-changes"]') as FakeElement;
    assert.ok(recentBtn);
    assert.equal(recentBtn.textContent, "Recent changes");
    assert.equal(recentBtn.querySelector(".ww-spine-count-pill"), null);
    clickElement(recentBtn);
    assert.equal(recentClicks, 1);

    // 3. Retired SpineSettingsGear & zero native <select>
    assert.equal(container.querySelector('[data-spine-ai-gear="true"]'), null);
    assert.equal(container.querySelector('[data-spine-action="toggle-ai-settings"]'), null);
    assert.equal(container.querySelector('[data-spine-ai-popover="true"]'), null);
    assert.equal(container.querySelectorAll("select").length, 0);

    // 4. Footer status invokes onOpenAiSettings
    const footerStatus = container.querySelector('[data-spine-action="open-ai-settings"]') as FakeElement;
    assert.ok(footerStatus);
    assert.match(footerStatus.textContent, /●\s*Sweeper · Manual/u);
    clickElement(footerStatus);
    assert.equal(aiSettingsClicks, 1);

    // 5. Rules-only mode + zh localization
    const globalOff: AiGlobalSettings = {
      source: "off",
      autoReviewFinishedChats: false,
      modelId: null,
      credential: { hasApiKey: false, storageKind: "none", keyHint: null },
      capabilities: {
        planeA: "rules-only",
        planeB: "rules-only",
        hostBuiltinAvailable: false,
        supportsInlineAsk: false,
        supportsInlineSimplify: false,
      },
    };
    root.render(
      <WikiWizSpine
        rpc={client}
        locale="zh-CN"
        scope={{
          mode: "workspace",
          workspacePath: "/Users/test/Projects/customer-portal",
          workspaceSummary: makeWorkspace(),
        }}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={[localDoc]}
        catchUpData={makeCatchUp()}
        globalAiSettings={globalOff}
      />,
    );
    flushPendingWork();
    assert.equal(
      container.querySelector('[data-spine-target="recent-changes"]')?.textContent,
      "最近变更",
    );
    assert.match(
      container.querySelector('[data-spine-action="open-ai-settings"]')?.textContent ?? "",
      /○\s*清扫器 · 仅规则模式/u,
    );

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("ZeroProjectWelcomeView surfaces Open in this window and direct Add project picker without manual path entry on desktop", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const registeredPaths: string[] = [];
    const { client } = makeMockRpc(async (method, params) => {
      if (method === "workspace.discoverOpenFolders") {
        return {
          folders: [
            {
              folderPath: "/Users/test/Projects/customer-portal",
              displayName: "Customer Portal",
              source: "vscode",
              alreadyInitialized: false,
              alreadyRegistered: false,
            },
          ],
          supportsNativePicker: true,
        };
      }
      if (method === "workspace.pickFolder") {
        return {
          cancelled: false,
          folderPath: "/Users/test/Projects/chosen-app",
          displayName: "Chosen App",
          supportsNativePicker: true,
        };
      }
      if (method === "workspace.register") {
        const p = params as { workspacePath: string; name?: string };
        return {
          registered: true,
          alreadyInitialized: false,
          workspace: makeWorkspace({ workspacePath: p.workspacePath, name: p.name ?? "App" }),
          registryPath: "/Users/test/.wikiwiz/registry.json",
        };
      }
      return {};
    });

    root.render(
      <HomeView
        rpc={client}
        noWorkspaceActive={true}
        scope={{ mode: "workspace", workspaceSummary: null }}
        locale="en"
        t={(k) => k}
        navigation={{
          openAtlas: () => {},
          openInbox: () => {},
          openLineage: () => {},
          openLens: () => {},
          refreshWorkspaceStatus: async () => {},
        }}
        onSelectDocument={() => {}}
        onOpenCatchUp={() => {}}
        onWorkspaceRegistered={(res) => {
          registeredPaths.push(res.workspace.workspacePath);
        }}
      />,
    );
    await flushAsync();

    assert.ok(container.querySelector('[data-zero-project-welcome="true"]'));
    assert.ok(container.querySelector('[data-welcome-open-folders="true"]'));
    const welcomeAddBtn = container.querySelector('[data-welcome-action="add-project"]');
    assert.ok(welcomeAddBtn);
    assert.equal(welcomeAddBtn.textContent, "Add project");
    assert.equal(container.querySelector('[data-welcome-action="toggle-manual-path"]'), null);
    assert.equal(container.querySelector('[data-welcome-manual-form="true"]'), null);

    clickElement(container.querySelector('[data-welcome-open-folder="/Users/test/Projects/customer-portal"]'));
    await flushAsync();
    clickElement(container.querySelector('[data-welcome-action="add-project"]'));
    await flushAsync();

    // Remote/headless fallback (supportsNativePicker: false) renders manual path form directly
    root.render(
      <ZeroProjectWelcomeView
        rpc={client}
        supportsNativePicker={false}
        onWorkspaceRegistered={(res) => {
          registeredPaths.push(res.workspace.workspacePath);
        }}
      />,
    );
    await flushAsync();
    const pathInput = container.querySelector('[data-welcome-field="path"]') as FakeElement;
    assert.ok(pathInput);
    setInputValue(pathInput, "/Users/test/Projects/typed-app");
    clickElement(container.querySelector('[data-welcome-action="submit-manual-path"]'));
    await flushAsync();

    assert.deepEqual(registeredPaths, [
      "/Users/test/Projects/customer-portal",
      "/Users/test/Projects/chosen-app",
      "/Users/test/Projects/typed-app",
    ]);

    // Direct standalone mount also works cleanly.
    root.render(<ZeroProjectWelcomeView rpc={client} />);
    await flushAsync();
    assert.ok(container.querySelector('[data-zero-project-welcome="true"]'));

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("PrimerOnboardingView enforces explicit D018 storage cards on empty & existing folders, humanized folder names, CustomDropdown model selector, collapsed tracker, closed-API handoff, and zero middot summary footer", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    assert.equal(humanizeFolderBasename("/tmp/customer-portal"), "Customer Portal");
    assert.equal(humanizeFolderBasename("/tmp/WikiWiz"), "WikiWiz");
    assert.equal(humanizeFolderBasename("/tmp/weekend_notes"), "Weekend Notes");

    // 1. Empty folder MUST NOT auto-initialize silently and MUST show explicit 2-mode storage cards.
    const emptyInitCalls: OnboardingInitializeParams[] = [];
    const emptyPreview: OnboardingPreviewResult = {
      workspacePath: "/Users/test/Projects/weekend-notes",
      projectName: "@org/ignored-package-name",
      humanizedFolderName: "Weekend Notes",
      alreadyInitialized: false,
      sources: [],
      recentCommitSubjects: [],
      totalScannedBytes: 0,
      hasExistingProjectSignals: false,
      recommendedMode: "empty-vault",
      isGitRepo: true,
      defaultStorageMode: "managed-separate",
      aiSettings: {
        autoCaptureEnabled: true,
        backgroundModel: null,
        defaultModel: null,
        effectiveModel: null,
        availableModels: [],
        persistenceMode: "memory",
      },
    };
    const emptyRpc = makeMockRpc(async (method, params) => {
      if (method === "onboarding.preview") {
        return emptyPreview;
      }
      if (method === "onboarding.initialize") {
        emptyInitCalls.push(params as OnboardingInitializeParams);
        return {
          initialized: true,
          mode: "empty-vault",
          storageMode: (params as OnboardingInitializeParams).storageMode,
          createdConfigPath: ".wikiwiz/config.yaml",
          stagedProposals: [],
          usedLlm: false,
        };
      }
      return {};
    });

    root.render(
      <PrimerOnboardingView
        rpc={emptyRpc.client}
        scope={{
          mode: "workspace",
          workspacePath: "/Users/test/Projects/weekend-notes",
          workspaceSummary: null,
        }}
      />,
    );
    await flushAsync();

    assert.equal(emptyInitCalls.length, 0, "empty folder must never auto-initialize without explicit storage choice");
    assert.ok(container.querySelector('[data-onboarding-storage-group="true"]'));
    assert.ok(container.querySelector('[data-onboarding-storage-mode="managed-separate"]'));
    assert.ok(container.querySelector('[data-onboarding-storage-mode="in-repo"]'));
    assert.equal(
      (container.querySelector('[data-home-onboarding-name-input="true"]') as FakeElement).value,
      "Weekend Notes",
    );
    assert.equal(container.querySelector('[data-home-onboarding-sources="true"]'), null);
    assert.equal(container.querySelector('[data-home-onboarding-planner="true"]'), null);
    assert.equal(container.querySelectorAll("select").length, 0);

    // Choose in-repo + auto-background on Git repo, then Create knowledge base.
    clickElement(container.querySelector('[data-onboarding-storage-mode="in-repo"]'));
    assert.ok(container.querySelector('[data-onboarding-history-group="true"]'));
    clickElement(container.querySelector('[data-onboarding-history-mode="auto-background"]'));
    clickElement(container.querySelector('[data-home-onboarding-action="empty-vault"]'));
    await flushAsync();

    assert.equal(emptyInitCalls.length, 1);
    assert.deepEqual(emptyInitCalls[0], {
      mode: "empty-vault",
      storageMode: "in-repo",
      workspacePath: "/Users/test/Projects/weekend-notes",
      projectName: "Weekend Notes",
      inRepoHistoryMode: "auto-background",
    });

    // 2. Existing folder with models: CustomDropdown defaults to best model, planner collapsed, zero <select>, zero middot footer.
    const existingInitCalls: OnboardingInitializeParams[] = [];
    const existingPreview: OnboardingPreviewResult = {
      workspacePath: "/Users/test/Projects/customer-portal",
      projectName: "monorepo-root",
      humanizedFolderName: "Customer Portal",
      alreadyInitialized: false,
      sources: [
        { relativePath: "README.md", kind: "readme", byteLength: 500, summary: "Overview" },
      ],
      recentCommitSubjects: ["Initial commit"],
      totalScannedBytes: 500,
      hasExistingProjectSignals: true,
      recommendedMode: "starter-pack",
      isGitRepo: false,
      defaultStorageMode: "managed-separate",
      availableStarterModels: [
        {
          provider: "openai",
          providerName: "OpenAI",
          model: "gpt-4o-mini",
          modelName: "GPT-4o mini",
        },
        {
          provider: "anthropic",
          providerName: "Anthropic",
          model: "claude-opus-4",
          modelName: "Claude Opus 4",
        },
      ],
      recommendedStarterModelId: "claude-opus-4",
      aiSettings: {
        autoCaptureEnabled: true,
        backgroundModel: null,
        defaultModel: { provider: "openai", model: "gpt-4o-mini" },
        effectiveModel: { provider: "openai", model: "gpt-4o-mini" },
        availableModels: [],
        persistenceMode: "memory",
      },
    };
    const existingRpc = makeMockRpc(async (method, params) => {
      if (method === "onboarding.preview") {
        return existingPreview;
      }
      if (method === "onboarding.initialize") {
        existingInitCalls.push(params as OnboardingInitializeParams);
        return {
          initialized: true,
          mode: "starter-pack",
          storageMode: (params as OnboardingInitializeParams).storageMode,
          createdConfigPath: ".wikiwiz/config.yaml",
          stagedProposals: [],
          usedLlm: true,
        };
      }
      return {};
    });

    root.render(
      <PrimerOnboardingView
        rpc={existingRpc.client}
        scope={{
          mode: "workspace",
          workspacePath: "/Users/test/Projects/customer-portal",
          workspaceSummary: null,
        }}
      />,
    );
    await flushAsync();

    assert.equal(container.querySelectorAll("select").length, 0);
    assert.ok(container.querySelector('[data-onboarding-step-bar="true"]'));
    assert.ok(container.querySelector('[data-onboarding-storage-group="true"]'));

    // Step 1 -> Step 2 via Continue button.
    const continueBtn = container.querySelector('[data-home-onboarding-action="continue-step-2"]') as FakeElement;
    assert.ok(continueBtn);
    clickElement(continueBtn);
    flushPendingWork();

    const modelDropdown = container.querySelector('[data-testid="onboarding-model-dropdown"]') as FakeElement;
    assert.ok(modelDropdown);
    assert.match(
      modelDropdown.querySelector('[data-ww-dropdown-trigger="true"]')?.textContent ?? "",
      /Claude Opus 4/u,
      "model selector defaults to best available model",
    );

    // Task tracker is collapsed by default; expanding reveals CustomDropdown (zero <select>).
    const plannerToggle = container.querySelector('[data-home-onboarding-planner-toggle="true"]') as FakeElement;
    assert.ok(plannerToggle);
    assert.equal(plannerToggle.getAttribute("aria-expanded"), "false");
    assert.equal(container.querySelector('[data-home-onboarding-planner-body="true"]'), null);
    clickElement(plannerToggle);
    assert.equal(plannerToggle.getAttribute("aria-expanded"), "true");
    assert.ok(container.querySelector('[data-home-onboarding-planner-body="true"]'));
    assert.equal(container.querySelectorAll("select").length, 0);

    // Zero redundant middot summary footers.
    assert.equal(container.querySelector(".ww-home-onboarding-hint"), null);

    // Generate starter knowledge base passes storageMode + starterModelId + projectName.
    clickElement(container.querySelector('[data-home-onboarding-action="starter-pack"]'));
    await flushAsync();
    assert.equal(existingInitCalls.length, 1);
    assert.equal(existingInitCalls[0]?.storageMode, "managed-separate");
    assert.equal(existingInitCalls[0]?.starterModelId, "claude-opus-4");
    assert.equal(existingInitCalls[0]?.projectName, "Customer Portal");

    // 3. Closed-API editor handoff (vault-first init + direct-chat CTA on Step 2)
    const callOrder: string[] = [];
    const handoffCalls: AiHandoffActionParams[] = [];
    const offlinePreview: OnboardingPreviewResult = {
      ...existingPreview,
      availableStarterModels: [],
      recommendedStarterModelId: null,
      aiSettings: {
        autoCaptureEnabled: true,
        backgroundModel: null,
        defaultModel: null,
        effectiveModel: null,
        availableModels: [],
        persistenceMode: "memory",
      },
    };
    const closedApiGlobalAi: AiGlobalSettings = {
      source: "host-builtin",
      autoReviewFinishedChats: true,
      modelId: null,
      credential: { hasApiKey: false, storageKind: "none", keyHint: null },
      capabilities: {
        planeA: "coding-agent-handoff",
        planeB: "coding-agent-handoff",
        hostLabel: "Cursor",
        hostBuiltinAvailable: false,
        supportsInlineAsk: false,
        supportsInlineSimplify: false,
      },
    };
    const offlineRpc = makeMockRpc(async (method, params) => {
      if (method === "onboarding.preview") {
        return offlinePreview;
      }
      if (method === "onboarding.initialize") {
        callOrder.push("initialize");
        return {
          initialized: true,
          mode: "empty-vault",
          storageMode: (params as OnboardingInitializeParams).storageMode,
          createdConfigPath: ".wikiwiz/config.yaml",
          stagedProposals: [],
          usedLlm: false,
        };
      }
      if (method === "ai.handoffAction") {
        callOrder.push("handoff");
        handoffCalls.push(params as AiHandoffActionParams);
        return {
          dispatched: true,
          plane: "coding-agent-handoff",
          mode: "chat-message",
          message: "Opened in Cursor chat",
        };
      }
      return {};
    });

    root.render(
      <PrimerOnboardingView
        rpc={offlineRpc.client}
        scope={{
          mode: "workspace",
          workspacePath: "/Users/test/Projects/customer-portal",
          workspaceSummary: null,
        }}
        globalAiSettings={closedApiGlobalAi}
        codingAgentHandoffMode="direct-chat"
      />,
    );
    await flushAsync();

    // Already on Step 2 from earlier in this test instance; click handoff.
    const handoffBtn = container.querySelector('[data-home-onboarding-action="handoff-coding-agent"]') as FakeElement;
    assert.ok(handoffBtn);
    assert.match(handoffBtn.textContent ?? "", /Set up & draft in chat/u);
    clickElement(handoffBtn);
    await flushAsync();
    assert.deepEqual(callOrder, ["initialize", "handoff"], "vault-first init must run BEFORE handoff");
    assert.equal(handoffCalls.length, 1);
    assert.equal(handoffCalls[0]?.action, "onboard-starter-pack");
    assert.equal(
      container.querySelector('[data-home-onboarding-handoff-status="done"]')?.textContent,
      "Opened in Cursor chat",
    );

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WorkspaceSwitcherControls native folder picker omits auto-derived name so initialized vault names are preserved", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const registerCalls: Array<{ readonly workspacePath: string; readonly name?: string }> = [];
    const { client } = makeMockRpc(async (method, params) => {
      if (method === "workspace.discoverOpenFolders") {
        return {
          folders: [
            {
              folderPath: "/Users/test/Wizmodget/wizmoco-corpus-view",
              displayName: "Wizmoco Corpus View",
              source: "vscode",
              alreadyInitialized: true,
              alreadyRegistered: false,
            },
          ],
          supportsNativePicker: true,
        };
      }
      if (method === "workspace.pickFolder") {
        return {
          cancelled: false,
          folderPath: "/Users/test/Wizmodget/wizmoco-corpus-view",
          displayName: "Wizmoco Corpus View",
          supportsNativePicker: true,
        };
      }
      if (method === "workspace.register") {
        const p = params as { workspacePath: string; name?: string };
        registerCalls.push(p);
        return {
          registered: true,
          alreadyInitialized: true,
          workspace: makeWorkspace({
            workspaceId: "wizmoco-corpus",
            workspacePath: p.workspacePath,
            name: p.name ?? "WizmoCo-corpus-view",
          }),
          registryPath: "/Users/test/.wikiwiz/registry.json",
        };
      }
      return {};
    });

    const active = makeWorkspace({
      workspaceId: "wizmodget-studio",
      workspacePath: "/Users/test/Wizmodget/wizmodget-studio",
      name: "Wizmodget Studio",
    });

    root.render(
      <WorkspaceSwitcherControls
        rpc={client}
        workspaces={[active]}
        activeWorkspacePath={active.workspacePath}
        supportsNativePicker={true}
        onSelectWorkspace={() => {}}
      />,
    );
    flushPendingWork();

    // 1. Open switcher -> "+ Add project" -> "Choose another folder…" must omit `name`.
    clickElement(container.querySelector('[data-wikiweb-workspace-select="true"]'));
    await flushAsync();
    clickElement(container.querySelector('[data-switcher-action="add-project"]'));
    await flushAsync();
    clickElement(container.querySelector('[data-switcher-action="choose-another-folder"]'));
    await flushAsync();

    assert.equal(registerCalls.length, 1);
    assert.deepEqual(registerCalls[0], {
      workspacePath: "/Users/test/Wizmodget/wizmoco-corpus-view",
    });

    // 2. Clicking an already-initialized discovered folder must also omit `name`.
    clickElement(container.querySelector('[data-wikiweb-workspace-select="true"]'));
    await flushAsync();
    clickElement(container.querySelector('[data-switcher-action="add-project"]'));
    await flushAsync();
    clickElement(
      container.querySelector(
        '[data-open-folder-action="/Users/test/Wizmodget/wizmoco-corpus-view"]',
      ),
    );
    await flushAsync();

    assert.equal(registerCalls.length, 2);
    assert.deepEqual(registerCalls[1], {
      workspacePath: "/Users/test/Wizmodget/wizmoco-corpus-view",
    });

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("dedupeAvailableWorkspaces keeps distinct non-worktree vaults with duplicate name or workspaceId while collapsing .worktrees", () => {
  const wizmoco = makeWorkspace({
    workspaceId: "wizmoco",
    name: "WizmoCo",
    workspacePath: "/Users/test/Wizmodget/WizmoCo",
    commitSha: "aaa111",
    nodeCount: 14,
  });
  const wizmocoCopySameId = makeWorkspace({
    workspaceId: "wizmoco",
    name: "WizmoCo",
    workspacePath: "/Users/test/Wizmodget/wizmoco-corpus-view",
    commitSha: "bbb222",
    nodeCount: 9,
  });
  const wizmocoWorktree = makeWorkspace({
    workspaceId: "wizmoco",
    name: "WizmoCo",
    workspacePath: "/Users/test/Wizmodget/WizmoCo/.worktrees/wos-99",
    commitSha: "ccc333",
    nodeCount: 14,
  });

  const deduped = dedupeAvailableWorkspaces(
    [wizmocoWorktree, wizmoco, wizmocoCopySameId],
    wizmoco,
  );
  assert.deepEqual(
    deduped.map((ws) => ws.workspacePath),
    [wizmoco.workspacePath, wizmocoCopySameId.workspacePath],
  );
});
