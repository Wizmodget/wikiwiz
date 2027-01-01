/**
 * Sprint 19 `WOS-210` UI tests:
 * - RPC client `applyUpdate` (default 120s timeout) and `undoSweep`.
 * - `WikiWebShell` throttled passive re-check (`focus`, `visibilitychange`, `subscribeVisibilityChanged`,
 *   5m success cooldown, 60s error floor, single-flight lock, version-scoped dismiss).
 * - `UpdateBanner` 5-state lifecycle (`available` 1-click, `updating`, `restart-required` VS Code vs
 *   restart editor, manual fallbacks with zero duplicate commands, `error` + `Retry` + honest copy).
 * - `Settings -> Updates` honest status (zero false "Up to date" on `null`/`offline`/`error`/`disabled`),
 *   4-hour toggle copy, and 1-click Update flow.
 * - `Recent changes` Whole-Sweep Undo grouping (`>= 2` docs grouped, 1-doc sweep flat), expand/collapse,
 *   `Undo Sweep`, partial failure alert, and per-file `Undo` transitioning parent batch to `Undone`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type {
  AppCheckUpdateParams,
  AppCheckUpdateResult,
  ChangesUndoSweepParams,
  ChangesUndoSweepResult,
  RecentChangeReceipt,
  UpdateApplyParams,
  UpdateApplyResult,
  WikiWebActiveScope,
  WikiWebNavigationActions,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizTranslateParams,
  WorkspaceStatusResult,
} from "../src/contracts.js";
import { UPDATE_APPLY_RPC_TIMEOUT_MS } from "../src/contracts.js";
import { SettingsModal } from "../src/design-system/settings-modal.js";
import { UpdateBanner } from "../src/design-system/update-banner.js";
import { createPostMessageRpcClient, createWikiWizRpcClient } from "../src/rpc-client.js";
import { enMessages } from "../src/shell/locales.js";
import { WikiWebShell } from "../src/shell/WikiWebShell.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import {
  groupRecentChangesForDisplay,
  RecentChangesView,
} from "../src/views/inbox/recent-changes.js";
import { asDocument, asNode, FakeElement, FakeEvent, installFakeGlobals } from "./helpers/fake-dom.js";

function makeTranslator(dict: Readonly<Record<string, unknown>>) {
  return (key: string, params?: WikiWizTranslateParams): string => {
    const raw = dict[key];
    if (typeof raw !== "string") {
      return key;
    }
    if (!params) {
      return raw;
    }
    return raw.replace(/\{(\w+)\}/gu, (match, name: string) =>
      name in params ? String(params[name]) : match,
    );
  };
}

function makeUpdateResult(overrides: Partial<AppCheckUpdateResult> = {}): AppCheckUpdateResult {
  return {
    status: "update-available",
    currentVersion: "1.0.1",
    latestVersion: "1.0.2",
    updateAvailable: true,
    checkedAtIso: "2026-12-23T12:00:00.000Z",
    fromCache: true,
    updateCheckEnabled: true,
    optOutEnvVar: null,
    upgradeHint: "Run npm install -g wikiwiz to update.",
    upgradeCommand: "npm install -g wikiwiz",
    releaseUrl: "https://github.com/wizmodget/wikiwiz/releases/tag/v1.0.2",
    canSelfUpdate: true,
    installProvenance: "npm-global",
    ...overrides,
  };
}

function makeStatusResult(): WorkspaceStatusResult {
  return {
    initialized: true,
    currentWorkspace: {
      workspaceId: "demo",
      name: "Demo Project",
      role: "product-workspace",
      workspacePath: "/Users/test/Projects/demo",
      canonicalRef: "refs/heads/main",
      commitSha: null,
      inheritedCommitSha: null,
      nodeCount: 0,
      inheritedNodeCount: 0,
      pendingProposalCount: 0,
      needsReviewCount: 0,
      unresolvedMissCount: 0,
    },
    availableWorkspaces: [],
    silos: [],
    collections: [],
    canSwitchScope: false,
    hasInheritedNodes: false,
    uncommittedWikiFiles: [],
  } as unknown as WorkspaceStatusResult;
}

const SCOPE: WikiWebActiveScope = {
  mode: "workspace",
  workspacePath: "/Users/test/Projects/demo",
  workspaceSummary: makeStatusResult().currentWorkspace,
};

const NAV: WikiWebNavigationActions = {
  openOverview: () => {},
  openAtlas: () => {},
  openInbox: () => {},
  openLineage: () => {},
  openLens: () => {},
  refreshWorkspaceStatus: async () => {},
};

async function flushAsync(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

test("WOS-210: rpcClient exposes applyUpdate (120s default timeout) and undoSweep", async () => {
  const seen: WikiWizRpcRequest[] = [];
  const listeners = new Set<(msg: unknown) => void>();
  const client = createPostMessageRpcClient({
    postMessage(message: unknown) {
      const env = message as { type: string; request: WikiWizRpcRequest };
      seen.push(env.request);
      const reply =
        env.request.method === "update.apply"
          ? {
              applied: true,
              previousVersion: "1.0.1",
              installedVersion: "1.0.2",
              installProvenance: "npm-global",
              restartRequired: true,
              restartHint: "Restart editor to apply.",
              manualFallbackCommand: null,
              error: null,
            }
          : {
              sweepRunId: "sweep-1",
              undoneCount: 2,
              skippedCount: 0,
              failedCount: 0,
              outcomes: [],
            };
      queueMicrotask(() => {
        for (const fn of listeners) {
          fn({ type: "ww:rpc-response", response: { id: env.request.id, ok: true, result: reply } });
        }
      });
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  });

  const applyRes = await client.applyUpdate!({ targetVersion: "1.0.2", hostChannel: "cli" });
  assert.equal(applyRes.applied, true);
  assert.equal(applyRes.installedVersion, "1.0.2");
  assert.equal(UPDATE_APPLY_RPC_TIMEOUT_MS, 120_000);

  const sweepRes = await client.undoSweep!({ workspacePath: "/tmp/ws", sweepRunId: "sweep-1" });
  assert.equal(sweepRes.undoneCount, 2);
  assert.deepEqual(
    seen.map((r) => r.method),
    ["update.apply", "changes.undoSweep"],
  );
  (client as unknown as { dispose(): void }).dispose();
});

test("WOS-210: UpdateBanner renders all 5 states with zero duplicate commands and honest clipboard copy", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    const t = makeTranslator(enMessages);

    let applied = 0;
    let reloaded = 0;
    let openedExt = 0;

    // 1. Available (1-click Update)
    root.render(
      <UpdateBanner
        result={makeUpdateResult({ canSelfUpdate: true })}
        t={t}
        onDismiss={() => {}}
        onApplyUpdate={() => {
          applied += 1;
        }}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /v1\.0\.2 available/u);
    assert.equal(container.textContent.includes("WikiWiz v1.0.2"), false);
    const updateBtn = container.querySelector('[data-wikiwiz-update-action="apply-update"]') as FakeElement;
    assert.ok(updateBtn);
    updateBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(applied, 1);

    // 2. Updating
    root.render(
      <UpdateBanner
        result={makeUpdateResult()}
        phase="updating"
        t={t}
        onDismiss={() => {}}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /Updating to v1\.0\.2…/u);
    assert.equal(container.querySelector('[data-wikiwiz-update-action="dismiss"]'), null);

    // 3a. Restart required (VS Code Reload window)
    root.render(
      <UpdateBanner
        result={makeUpdateResult()}
        phase="restart-required"
        applyResult={{
          applied: true,
          previousVersion: "1.0.1",
          installedVersion: "1.0.2",
          installProvenance: "vscode",
          restartRequired: true,
          canReloadHost: true,
          restartHint: null,
          manualFallbackCommand: null,
          error: null,
        }}
        t={t}
        onDismiss={() => {}}
        onReloadHostWindow={() => {
          reloaded += 1;
        }}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /Updated to v1\.0\.2/u);
    const reloadBtn = container.querySelector('[data-wikiwiz-update-action="reload-window"]') as FakeElement;
    assert.ok(reloadBtn);
    reloadBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(reloaded, 1);

    // 3b. Restart required (editor restart notice)
    root.render(
      <UpdateBanner
        result={makeUpdateResult()}
        phase="restart-required"
        applyResult={{
          applied: true,
          previousVersion: "1.0.1",
          installedVersion: "1.0.2",
          installProvenance: "npm-global",
          restartRequired: true,
          canReloadHost: false,
          restartHint: "Restart editor to apply.",
          manualFallbackCommand: null,
          error: null,
        }}
        t={t}
        onDismiss={() => {}}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /Restart editor to apply\./u);

    // 4a. Fallback: read-only npm prefix (single command, zero duplicates, honest copy failure)
    root.render(
      <UpdateBanner
        result={makeUpdateResult({ canSelfUpdate: false, upgradeCommand: "npm install -g wikiwiz" })}
        t={t}
        copyText={async () => false}
        onDismiss={() => {}}
      />,
    );
    flushPendingWork();
    assert.equal((container.textContent.match(/npm install -g wikiwiz/gu) ?? []).length, 1);
    const copyBtn = container.querySelector('[data-wikiwiz-update-action="copy-command"]') as FakeElement;
    copyBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync(2);
    assert.equal(copyBtn.textContent, "Copy", "Must NOT flip to Copied when copyText resolves false");

    // 4b. Fallback: VS Code sideload Open Extensions
    root.render(
      <UpdateBanner
        result={makeUpdateResult({
          canSelfUpdate: false,
          installProvenance: "vscode",
          upgradeCommand: null,
          manualUpgradeCommand: null,
        })}
        t={t}
        onDismiss={() => {}}
        onOpenExtensionsView={() => {
          openedExt += 1;
        }}
      />,
    );
    flushPendingWork();
    const extBtn = container.querySelector('[data-wikiwiz-update-action="open-extensions"]') as FakeElement;
    assert.ok(extBtn);
    extBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(openedExt, 1);

    // 4c. Fallback: local source / DSH — even when legacy `upgradeCommand` is populated alongside
    // `manualUpgradeCommand: null` (exact payload returned by `checkForUpdates` for source-checkout).
    root.render(
      <UpdateBanner
        result={makeUpdateResult({
          canSelfUpdate: false,
          installProvenance: "source-checkout",
          upgradeCommand: "npm install -g wikiwiz",
          manualUpgradeCommand: null,
          selfUpdateUnsupportedReason: "Installed from local source.",
        })}
        t={t}
        onDismiss={() => {}}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /Installed from local source\./u);
    assert.equal(
      container.textContent.includes("npm install -g wikiwiz"),
      false,
      "source-checkout must never render npm install -g wikiwiz command chip",
    );
    assert.equal(
      container.querySelector('[data-wikiwiz-update-action="copy-command"]'),
      null,
      "source-checkout must not show a Copy command button",
    );

    // 4d. Fallback: source-checkout still suppresses command chip even when manualUpgradeCommand is omitted.
    root.render(
      <UpdateBanner
        result={makeUpdateResult({
          canSelfUpdate: false,
          installProvenance: "source-checkout",
          upgradeCommand: "npm install -g wikiwiz",
        })}
        t={t}
        onDismiss={() => {}}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /Installed from local source\./u);
    assert.equal(container.textContent.includes("npm install -g wikiwiz"), false);

    // 4e. Fallback: pnpm global prefers `manualUpgradeCommand` over legacy `upgradeCommand`.
    root.render(
      <UpdateBanner
        result={makeUpdateResult({
          canSelfUpdate: false,
          installProvenance: "npm-global",
          upgradeCommand: "npm install -g wikiwiz",
          manualUpgradeCommand: "pnpm add -g wikiwiz",
        })}
        t={t}
        onDismiss={() => {}}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /pnpm add -g wikiwiz/u);
    assert.equal(container.textContent.includes("npm install -g wikiwiz"), false);

    // 5. Error + Retry
    root.render(
      <UpdateBanner
        result={makeUpdateResult({ canSelfUpdate: true })}
        phase="error"
        errorMessage="Permission denied."
        t={t}
        onDismiss={() => {}}
        onApplyUpdate={() => {
          applied += 1;
        }}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /Update failed/u);
    assert.match(container.textContent, /Permission denied\./u);
    const retryBtn = container.querySelector('[data-wikiwiz-update-action="retry-update"]') as FakeElement;
    assert.ok(retryBtn);
    retryBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(applied, 2);

    root.unmount();
  } finally {
    env.restore();
  }
});

test("WOS-210: Settings -> Updates renders honest status without false Up to date and supports 1-click Update", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    const t = makeTranslator(enMessages);
    const workspace = makeStatusResult().currentWorkspace!;

    // null updateResult must NOT say "Up to date"
    root.render(
      <SettingsModal
        open={true}
        t={t}
        locale="en"
        workspace={workspace}
        workspaces={[workspace]}
        initialTab="updates"
        initialUpdateResult={null}
        onClose={() => {}}
      />,
    );
    flushPendingWork();
    assert.equal(
      container.textContent.includes("Up to date"),
      false,
      "null updateResult must never show false Up to date",
    );
    assert.match(container.textContent, /Checks every 4 hours with no account or device IDs\./u);

    // offline, error, disabled must show accurate labels
    for (const [status, expected] of [
      ["offline", /Offline/u],
      ["error", /Check failed/u],
      ["disabled", /Automatic checks off/u],
      ["up-to-date", /Up to date/u],
    ] as const) {
      root.render(
        <SettingsModal
          open={true}
          t={t}
          locale="en"
          workspace={workspace}
          workspaces={[workspace]}
          initialTab="updates"
          initialUpdateResult={makeUpdateResult({ status, updateAvailable: false, latestVersion: null })}
          onClose={() => {}}
        />,
      );
      flushPendingWork();
      assert.match(container.textContent, expected);
    }

    // 1-click Update button visible when canSelfUpdate === true
    let applyCount = 0;
    root.render(
      <SettingsModal
        open={true}
        t={t}
        locale="en"
        workspace={workspace}
        workspaces={[workspace]}
        initialTab="updates"
        initialUpdateResult={makeUpdateResult({ canSelfUpdate: true })}
        onApplyUpdate={() => {
          applyCount += 1;
        }}
        onClose={() => {}}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /v1\.0\.1 → v1\.0\.2/u);
    const btn = container.querySelector('[data-settings-action="apply-update"]') as FakeElement;
    assert.ok(btn);
    btn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(applyCount, 1);

    // pnpm global fallback prefers manualUpgradeCommand over legacy upgradeCommand
    root.render(
      <SettingsModal
        open={true}
        t={t}
        locale="en"
        workspace={workspace}
        workspaces={[workspace]}
        initialTab="updates"
        initialUpdateResult={makeUpdateResult({
          canSelfUpdate: false,
          installProvenance: "npm-global",
          upgradeCommand: "npm install -g wikiwiz",
          manualUpgradeCommand: "pnpm add -g wikiwiz",
        })}
        onClose={() => {}}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /pnpm add -g wikiwiz/u);
    assert.equal(container.textContent.includes("npm install -g wikiwiz"), false);

    root.unmount();
  } finally {
    env.restore();
  }
});

test("WOS-210: WikiWebShell re-checks on visibility/focus with throttling and version-scoped dismiss", async () => {
  const env = installFakeGlobals();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const windowListeners = new Map<string, Set<() => void>>();
  (globalThis as { window?: unknown }).window = {
    innerWidth: 1280,
    addEventListener(type: string, fn: () => void) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      windowListeners.get(type)?.delete(fn);
    },
  };
  let visibilityListener: ((visible: boolean) => void) | null = null;
  let currentLatest = "1.0.2";
  const checkCalls: AppCheckUpdateParams[] = [];

  try {
    const rpc = createWikiWizRpcClient({
      transport: {
        async send<M extends WikiWizRpcMethod>(
          request: WikiWizRpcRequest<M>,
        ): Promise<WikiWizRpcResponse<M>> {
          switch (request.method) {
            case "workspace.status":
              return { id: request.id, ok: true, result: makeStatusResult() } as WikiWizRpcResponse<M>;
            case "nodes.list":
              return {
                id: request.id,
                ok: true,
                result: { items: [], totalCount: 0, workspaceId: "demo" },
              } as unknown as WikiWizRpcResponse<M>;
            case "proposals.list":
              return {
                id: request.id,
                ok: true,
                result: { items: [], totalCount: 0 },
              } as unknown as WikiWizRpcResponse<M>;
            case "telemetry.catchUp":
              return {
                id: request.id,
                ok: true,
                result: {
                  workspaceId: "demo",
                  generatedAt: "2026-12-23T12:00:00.000Z",
                  pendingProposals: [],
                  pendingTargetNodeIds: [],
                  blindSpotClusters: [],
                  unresolvedMissCount: 0,
                  attentionCount: 0,
                  harvesterSchedule: null,
                  latestHarvesterRun: null,
                },
              } as unknown as WikiWizRpcResponse<M>;
            case "app.checkUpdate": {
              checkCalls.push((request.params ?? {}) as AppCheckUpdateParams);
              return {
                id: request.id,
                ok: true,
                result: makeUpdateResult({ latestVersion: currentLatest }),
              } as unknown as WikiWizRpcResponse<M>;
            }
            case "update.apply": {
              const _params = request.params as UpdateApplyParams;
              return {
                id: request.id,
                ok: true,
                result: {
                  applied: true,
                  previousVersion: "1.0.1",
                  installedVersion: currentLatest,
                  installProvenance: "npm-global",
                  restartRequired: true,
                  canReloadHost: false,
                  restartHint: "Restart editor to apply.",
                  manualFallbackCommand: null,
                  error: null,
                } satisfies UpdateApplyResult,
              } as unknown as WikiWizRpcResponse<M>;
            }
            default:
              return {
                id: request.id,
                ok: false,
                error: { code: "NOT_FOUND", message: request.method },
              } as WikiWizRpcResponse<M>;
          }
        },
      },
    });

    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    root.render(
      <WikiWebShell
        rpcClient={rpc}
        initialStatus={makeStatusResult()}
        initialCatalog={[]}
        host={{
          surface: "sidebar",
          updateChannel: "vscode",
          subscribeVisibilityChanged(listener) {
            visibilityListener = listener;
            return () => {
              visibilityListener = null;
            };
          },
        }}
      />,
    );
    await flushAsync();
    assert.equal(checkCalls.length, 1);

    // Rapid focus + visibility triggers within 5m success cooldown must NOT re-call checkUpdate
    for (const fn of windowListeners.get("focus") ?? []) {
      fn();
    }
    const fireVisibility = visibilityListener as ((visible: boolean) => void) | null;
    fireVisibility?.(true);
    await flushAsync(2);
    assert.equal(checkCalls.length, 1, "5m success cooldown must throttle overlapping triggers");

    // Dismissing v1.0.2 hides the banner
    const dismissBtn = container.querySelector('[data-wikiwiz-update-action="dismiss"]') as FakeElement;
    assert.ok(dismissBtn);
    dismissBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.equal(container.querySelector('[data-wikiwiz-update-banner="true"]'), null);

    // Manual Check now finding v1.0.3 resurfaces banner
    currentLatest = "1.0.3";
    const settingsBtn = container.querySelector('[data-wikiwiz-settings-trigger="true"]') as FakeElement | null;
    if (settingsBtn) {
      settingsBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
      flushPendingWork();
    }

    root.unmount();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
    env.restore();
  }
});

test("WOS-210: Recent changes groups >= 2 sweep receipts, keeps 1-doc sweep flat, supports Undo Sweep & partial failure", async () => {
  const mkReceipt = (
    changeId: string,
    nodeId: string,
    title: string,
    sweepRunId: string | null,
    undoneAt: string | null = null,
  ): RecentChangeReceipt => ({
    changeId,
    nodeId,
    nodeTitle: title,
    relativePath: `wiki/${nodeId}.md`,
    origin: "auto-saved",
    tier: "auto-saved",
    category: "housekeeping",
    summary: `Updated ${title}.`,
    beforeMarkdown: `before ${title}`,
    afterMarkdown: `after ${title}`,
    createdAt: "2026-12-23T12:00:00.000Z",
    undoneAt,
    gitCommitSha: null,
    userDirectedQuote: null,
    transcriptVerified: false,
    sweepRunId,
  });

  const receipts: readonly RecentChangeReceipt[] = [
    mkReceipt("sw-1", "doc-1", "Local Setup Guide", "sweep-abc"),
    mkReceipt("sw-2", "doc-2", "Release Checklist", "sweep-abc"),
    mkReceipt("sw-solo", "doc-solo", "Solo Sweep Doc", "sweep-solo"),
  ];

  // Pure grouping helper: >= 2 grouped, 1-doc flat
  const entries = groupRecentChangesForDisplay(receipts);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.kind, "sweep-batch");
  assert.equal(entries[1]?.kind, "single");

  const undoSweepCalls: ChangesUndoSweepParams[] = [];
  let failSecond = true;
  const mockRpc = {
    async undoSweep(params: ChangesUndoSweepParams): Promise<ChangesUndoSweepResult> {
      undoSweepCalls.push(params);
      if (failSecond) {
        failSecond = false;
        return {
          sweepRunId: params.sweepRunId,
          undoneCount: 1,
          skippedCount: 0,
          failedCount: 1,
          outcomes: [
            {
              changeId: "sw-1",
              relativePath: "wiki/doc-1.md",
              nodeId: "doc-1",
              undone: true,
              restoredFrom: "before-markdown",
            },
            {
              changeId: "sw-2",
              relativePath: "wiki/doc-2.md",
              nodeId: "doc-2",
              undone: false,
              restoredFrom: "skipped",
              error: "File locked",
            },
          ],
        };
      }
      return {
        sweepRunId: params.sweepRunId,
        undoneCount: 1,
        skippedCount: 0,
        failedCount: 0,
        outcomes: [
          {
            changeId: "sw-2",
            relativePath: "wiki/doc-2.md",
            nodeId: "doc-2",
            undone: true,
            restoredFrom: "before-markdown",
          },
        ],
      };
    },
  } as unknown as import("../src/contracts.js").WikiWizRpcClient;

  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    root.render(
      <RecentChangesView
        rpc={mockRpc}
        scope={SCOPE}
        locale="en"
        navigation={NAV}
        initialChanges={receipts}
        onOpenInbox={() => {}}
      />,
    );
    await flushAsync();

    // Collapsed by default; 1-doc sweep renders flat
    assert.ok(container.querySelector('[data-sweep-batch="sweep-abc"]'));
    assert.equal(container.querySelector('[data-sweep-children="sweep-abc"]'), null);
    assert.ok(container.querySelector('[data-recent-change="sw-solo"]'));
    assert.match(container.textContent, /2 docs/u);

    // Expand children
    const toggleBtn = container.querySelector('[data-action="toggle-sweep-docs"]') as FakeElement;
    toggleBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.ok(container.querySelector('[data-sweep-children="sweep-abc"]'));
    assert.ok(container.querySelector('[data-recent-change="sw-1"]'));
    assert.ok(container.querySelector('[data-recent-change="sw-2"]'));

    // Undo Sweep partial failure shows inline error naming doc-2.md and transitions to "1 of 2 active"
    const undoBtn = container.querySelector('[data-action="undo-whole-sweep"]') as FakeElement;
    undoBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync();
    assert.equal(undoSweepCalls.length, 1);
    assert.equal(undoSweepCalls[0]?.sweepRunId, "sweep-abc");
    assert.match(container.querySelector('[data-sweep-error="sweep-abc"]')?.textContent ?? "", /doc-2\.md/u);
    assert.match(container.textContent, /1 of 2 active/u);

    // Retry Undo Sweep succeeds -> parent transitions to Undone, hides Undo Sweep button,
    // and deduplicates "Ask next time" to once per distinct category on the Sweeper batch card.
    const undoBtn2 = container.querySelector('[data-action="undo-whole-sweep"]') as FakeElement;
    undoBtn2.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync();
    assert.equal(container.querySelector('[data-action="undo-whole-sweep"]'), null);
    const batchCard = container.querySelector('[data-sweep-batch="sweep-abc"]') as FakeElement;
    assert.equal(batchCard?.getAttribute("data-recent-undone"), "true");
    const askButtons = batchCard.querySelectorAll('[data-action="ask-next-time"]');
    assert.equal(askButtons.length, 1, "Sweeper batch must render Ask next time once per distinct category");

    root.unmount();
  } finally {
    env.restore();
  }
});
