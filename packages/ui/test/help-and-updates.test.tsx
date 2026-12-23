/**
 * WOS-117: Plain-English `?` Help Menu, Feedback Link, Dismissible Update Banner & Shell Wiring.
 *
 * Covers:
 * - `enMessages` / `zhMessages` key parity and zero banned jargon in Help & Update copy.
 * - `HelpMenuButton` + `HelpMenuPopover`: plain-English Why + How sections, `zh` localization,
 *   version fallback (`WIKIWIZ_UI_VERSION` vs `updateResult.currentVersion`), manual
 *   "Check for updates", quiet "Submit feedback" link (`https://github.com/wizmodget/wikiwiz/issues`),
 *   and Escape + click-outside dismissal.
 * - `UpdateBanner` & `shouldShowUpdateBanner`: strictly zero-noise for `up-to-date`, `disabled`,
 *   `offline`, `error`, or missing `latestVersion`; calm dismissible notice with host-aware
 *   `upgradeHint`, copyable `upgradeCommand`, and `releaseUrl` when `status === "update-available"`.
 * - Full `WikiWebShell` mount: non-blocking cached `checkUpdate({ force: false })`, dismissible
 *   update banner, `?` Help menu toggle + manual `checkUpdate({ force: true })`, and empty `Home`
 *   optional links opening Project Settings (`planner` tab) and Help menu.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type {
  AppCheckUpdateParams,
  AppCheckUpdateResult,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizTranslateParams,
  WorkspaceStatusResult,
} from "../src/contracts.js";
import { createWikiWizRpcClient } from "../src/rpc-client.js";
import {
  HelpMenuButton,
  HelpMenuPopover,
  WIKIWIZ_FEEDBACK_URL,
  WIKIWIZ_UI_VERSION,
} from "../src/design-system/help-menu.js";
import { shouldShowUpdateBanner, UpdateBanner } from "../src/design-system/update-banner.js";
import { enMessages, zhMessages } from "../src/shell/locales.js";
import { WikiWebShell } from "../src/shell/WikiWebShell.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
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

function makeUpdateResult(
  overrides: Partial<AppCheckUpdateResult> = {},
): AppCheckUpdateResult {
  return {
    status: "update-available",
    currentVersion: "0.1.0",
    latestVersion: "1.0.0",
    updateAvailable: true,
    checkedAtIso: "2026-12-10T12:00:00.000Z",
    fromCache: true,
    updateCheckEnabled: true,
    optOutEnvVar: null,
    upgradeHint: "Run npm install -g wikiwiz to update.",
    upgradeCommand: "npm install -g wikiwiz",
    releaseUrl: "https://github.com/wizmodget/wikiwiz/releases/tag/v1.0.0",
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

async function flushAsync(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

function installFakeWindow(): () => void {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const windowListeners = new Map<string, Set<(event: unknown) => void>>();
  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      windowListeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: { type: string }) {
      for (const listener of windowListeners.get(event.type) ?? []) {
        listener(event);
      }
    },
  };
  return () => {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  };
}

test("HelpMenuPopover renders plain-English Why & How copy, version, manual check, and feedback link", () => {
  const env = installFakeGlobals();
  const restoreWindow = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    let checkCount = 0;
    let closedCount = 0;
    const openedUrls: string[] = [];

    root.render(
      <HelpMenuPopover
        open={true}
        t={makeTranslator(enMessages)}
        updateResult={null}
        onCheckUpdate={() => {
          checkCount += 1;
        }}
        openExternalUrl={(url) => {
          openedUrls.push(url);
        }}
        onClose={() => {
          closedCount += 1;
        }}
      />,
    );
    flushPendingWork();

    const text = container.textContent;
    assert.match(text, /One living wiki, plus the tools your AI needs to search, verify, and keep it current\./u);
    assert.match(text, /Built for both you and your AI/u);
    assert.match(text, /Agents verify against your rules before editing/u);
    assert.match(text, /Inbox/u);
    assert.match(text, /Sweeper/u);
    assert.match(text, /Private on your computer, across every AI tool/u);

    // Zero banned jargon.
    for (const banned of ["canonical", "worktree", "walled garden", "life silo", "tokens"]) {
      assert.ok(
        !text.toLowerCase().includes(banned),
        `Help menu must not contain "${banned}"`,
      );
    }

    // Fallback version matches WIKIWIZ_UI_VERSION.
    const versionEl = container.querySelector(`[data-wikiwiz-help-version="${WIKIWIZ_UI_VERSION}"]`);
    assert.ok(versionEl, "Help menu must show WIKIWIZ_UI_VERSION when updateResult is null");

    // Feedback link carries exact GitHub Issues URL and security attributes.
    const feedbackEl = container.querySelector(
      '[data-wikiwiz-help-action="submit-feedback"]',
    ) as FakeElement | null;
    assert.ok(feedbackEl);
    assert.equal(feedbackEl.getAttribute("href"), WIKIWIZ_FEEDBACK_URL);
    assert.equal(feedbackEl.getAttribute("target"), "_blank");
    assert.equal(feedbackEl.getAttribute("rel"), "noopener noreferrer");
    feedbackEl.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    assert.deepEqual(openedUrls, [WIKIWIZ_FEEDBACK_URL]);

    // D024 §4 omits duplicate Check for updates button in Help menu, and collapses shortcuts by default.
    assert.equal(
      container.querySelector('[data-wikiwiz-help-action="check-updates"]'),
      null,
      "Help menu must omit duplicate Check for updates button (D024 §4)",
    );
    assert.equal(
      container.querySelector('[data-wikiwiz-help-shortcuts-list="true"]'),
      null,
      "Keyboard shortcuts start collapsed by default (D024 §4)",
    );
    const shortcutsToggle = container.querySelector(
      '[data-wikiwiz-help-action="toggle-shortcuts"]',
    ) as FakeElement | null;
    assert.ok(shortcutsToggle);
    shortcutsToggle.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    const shortcutsText =
      container.querySelector('[data-wikiwiz-help-shortcuts-list="true"]')?.textContent ?? "";
    assert.match(shortcutsText, /⌘⇧K/u);
    assert.match(shortcutsText, /⌘↵/u);
    assert.match(shortcutsText, /Esc/u);
    assert.equal(shortcutsText.includes("⌘K"), false);
    assert.equal(checkCount, 0);

    // Escape key dismisses the Help menu.
    (globalThis.window as unknown as { dispatchEvent: (event: unknown) => void }).dispatchEvent(
      new FakeEvent("keydown", { key: "Escape" }),
    );
    assert.equal(closedCount, 1);

    // Chinese locale mirror renders cleanly.
    root.render(
      <HelpMenuPopover
        open={true}
        t={makeTranslator(zhMessages)}
        updateResult={makeUpdateResult({ currentVersion: "1.0.0", status: "up-to-date", latestVersion: "1.0.0" })}
        onClose={() => {}}
      />,
    );
    flushPendingWork();
    assert.match(container.textContent, /一个活的知识库/u);
    assert.match(container.textContent, /既适合你，也适合你的 AI/u);
    assert.match(container.textContent, /提交反馈/u);
    assert.ok(
      container.querySelector('[data-wikiwiz-help-version="1.0.0"]'),
      "updateResult.currentVersion must take precedence over WIKIWIZ_UI_VERSION",
    );

    root.unmount();
  } finally {
    restoreWindow();
    env.restore();
  }
});

test("UpdateBanner stays strictly zero-noise unless status is update-available, and supports copy + dismiss", async () => {
  for (const status of ["up-to-date", "disabled", "offline", "error"] as const) {
    assert.equal(
      shouldShowUpdateBanner(makeUpdateResult({ status }), false),
      false,
      `status "${status}" must never show the update banner`,
    );
  }
  assert.equal(
    shouldShowUpdateBanner(makeUpdateResult({ latestVersion: null }), false),
    false,
    "missing latestVersion must hide the update banner",
  );
  assert.equal(
    shouldShowUpdateBanner(makeUpdateResult(), true),
    false,
    "dismissed banner must stay hidden",
  );
  assert.equal(shouldShowUpdateBanner(makeUpdateResult(), false), true);

  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    let dismissed = 0;
    const copiedTexts: string[] = [];
    root.render(
      <UpdateBanner
        result={makeUpdateResult()}
        dismissed={false}
        t={makeTranslator(enMessages)}
        copyText={async (text) => {
          copiedTexts.push(text);
          return true;
        }}
        onDismiss={() => {
          dismissed += 1;
        }}
      />,
    );
    flushPendingWork();

    const banner = container.querySelector('[data-wikiwiz-update-banner="true"]');
    assert.ok(banner);
    assert.match(container.textContent, /v1\.0\.0 available/u);
    assert.equal(
      (container.textContent.match(/npm install -g wikiwiz/gu) ?? []).length,
      1,
      "UpdateBanner must never duplicate upgradeCommand alongside upgradeHint",
    );

    const cmd = container.querySelector('[data-wikiwiz-update-command="true"]');
    assert.ok(cmd);
    assert.equal(cmd.textContent, "npm install -g wikiwiz");

    const copyBtn = container.querySelector(
      '[data-wikiwiz-update-action="copy-command"]',
    ) as FakeElement | null;
    assert.ok(copyBtn);
    copyBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
    assert.deepEqual(copiedTexts, ["npm install -g wikiwiz"]);
    assert.equal(copyBtn.textContent, "Copied");

    const releaseLink = container.querySelector(
      '[data-wikiwiz-update-action="release-notes"]',
    ) as FakeElement | null;
    assert.ok(releaseLink);
    assert.equal(
      releaseLink.getAttribute("href"),
      "https://github.com/wizmodget/wikiwiz/releases/tag/v1.0.0",
    );

    const dismissBtn = container.querySelector(
      '[data-wikiwiz-update-action="dismiss"]',
    ) as FakeElement | null;
    assert.ok(dismissBtn);
    dismissBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(dismissed, 1);

    root.unmount();
  } finally {
    env.restore();
  }
});

test("WikiWebShell runs cached checkUpdate on mount, toggles Help menu, and wires empty Home links to Planner settings & Help", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const checkUpdateCalls: AppCheckUpdateParams[] = [];
    const mockRpc = createWikiWizRpcClient({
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
            case "nodes.get":
              return {
                id: request.id,
                ok: true,
                result: {
                  node: null,
                  digest: null,
                  outboundEdges: [],
                  inboundEdges: [],
                  inboundWikilinks: [],
                  governanceZone: null,
                },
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
                  generatedAt: "2026-12-10T12:00:00.000Z",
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
              const params = (request.params ?? {}) as AppCheckUpdateParams;
              checkUpdateCalls.push(params);
              return {
                id: request.id,
                ok: true,
                result: makeUpdateResult({ fromCache: params.force !== true }),
              } as unknown as WikiWizRpcResponse<M>;
            }
            default:
              return {
                id: request.id,
                ok: false,
                error: { code: "NOT_FOUND", message: `Unhandled ${request.method}` },
              } as WikiWizRpcResponse<M>;
          }
        },
      },
    });

    root.render(
      <WikiWebShell
        rpcClient={mockRpc}
        initialStatus={makeStatusResult()}
        initialCatalog={[]}
      />,
    );
    await flushAsync();

    // 1. Passive cached checkUpdate ran on mount and surfaced the dismissible update banner.
    assert.deepEqual(checkUpdateCalls, [{ force: false }]);
    assert.ok(
      container.querySelector('[data-wikiwiz-update-banner="true"]'),
      "update banner must appear when passive check returns update-available",
    );

    // Dismiss the banner.
    const dismissBtn = container.querySelector(
      '[data-wikiwiz-update-action="dismiss"]',
    ) as FakeElement | null;
    assert.ok(dismissBtn);
    dismissBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.equal(container.querySelector('[data-wikiwiz-update-banner="true"]'), null);

    // 2. Empty Home link "How WikiWiz works" opens the `?` Help menu.
    const howLink = container.querySelector('[data-home-action="open-help"]') as FakeElement | null;
    assert.ok(howLink, "empty Home must render How WikiWiz works link");
    howLink.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.ok(
      container.querySelector('[data-wikiwiz-help-popover="true"]'),
      "clicking How WikiWiz works must open the Help popover",
    );

    // D024 §4: Help menu shows quiet Update available link instead of duplicate Check for updates button.
    assert.equal(container.querySelector('[data-wikiwiz-help-action="check-updates"]'), null);
    assert.ok(container.querySelector('[data-wikiwiz-help-action="open-updates"]'));

    // 3. Empty Home link "Connect a short-term planner" opens ProjectSettingsPopover (SettingsModal) to planner tab,
    //    and Settings -> Updates triggers manual checkUpdate({ force: true }) and re-shows banner.
    const plannerLink = container.querySelector(
      '[data-home-action="open-planner"]',
    ) as FakeElement | null;
    assert.ok(plannerLink, "empty Home must render Connect a short-term planner link");
    plannerLink.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.equal(
      container.querySelector('[data-wikiwiz-help-popover="true"]'),
      null,
      "opening planner settings closes Help popover",
    );
    const plannerTab = container.querySelector(
      '[data-settings-tab="planner"]',
    ) as FakeElement | null;
    assert.ok(plannerTab, "ProjectSettingsPopover must open with planner tab");
    assert.equal(plannerTab.getAttribute("aria-selected"), "true");

    const updatesTab = container.querySelector(
      '[data-settings-tab="updates"]',
    ) as FakeElement | null;
    assert.ok(updatesTab);
    updatesTab.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    const settingsCheckBtn = container.querySelector(
      '[data-settings-action="check-update"]',
    ) as FakeElement | null;
    assert.ok(settingsCheckBtn);
    settingsCheckBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync();
    assert.deepEqual(checkUpdateCalls, [{ force: false }, { force: true }]);
    assert.ok(
      container.querySelector('[data-wikiwiz-update-banner="true"]'),
      "manual check in Settings -> Updates finding an update must surface the update banner again",
    );

    // 4. HelpMenuButton trigger toggles Help popover cleanly.
    const helpBtn = container.querySelector(
      '[data-wikiwiz-help-trigger="true"]',
    ) as FakeElement | null;
    assert.ok(helpBtn);
    helpBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.ok(container.querySelector('[data-wikiwiz-help-popover="true"]'));

    root.unmount();
  } finally {
    env.restore();
  }
});

test("HelpMenuButton stamps accessible trigger attributes", () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    let toggled = 0;

    root.render(
      <HelpMenuButton
        open={false}
        t={makeTranslator(enMessages)}
        onToggle={() => {
          toggled += 1;
        }}
      />,
    );
    flushPendingWork();

    const btn = container.querySelector('[data-wikiwiz-help-trigger="true"]') as FakeElement | null;
    assert.ok(btn);
    assert.equal(btn.getAttribute("aria-haspopup"), "dialog");
    assert.equal(btn.getAttribute("data-help-open"), "false");
    btn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(toggled, 1);

    root.render(
      <HelpMenuButton
        open={true}
        t={makeTranslator(enMessages)}
        onToggle={() => {
          toggled += 1;
        }}
      />,
    );
    flushPendingWork();
    assert.equal(btn.getAttribute("data-help-open"), "true");

    root.unmount();
  } finally {
    env.restore();
  }
});

test("UpdateBanner strips raw backticks from upgradeHint and WikiWebShell forwards host.updateChannel + interpolates host templates", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    // 1. Raw backticks in runtime upgradeHint never leak onto screen (when no command chip overrides it).
    root.render(
      <UpdateBanner
        result={makeUpdateResult({
          upgradeHint: "Update via `Plugin Manager` to get the latest release.",
          upgradeCommand: null,
        })}
        dismissed={false}
        t={makeTranslator(enMessages)}
        onDismiss={() => {}}
      />,
    );
    flushPendingWork();
    const hint = container.querySelector('[data-wikiwiz-update-hint="true"]');
    assert.ok(hint);
    assert.equal(hint.textContent.includes("`"), false, "UpdateBanner must strip raw markdown backticks");
    assert.match(hint.textContent, /Update via Plugin Manager to get the latest release\./u);

    // 2. WikiWebShell forwards host.updateChannel to app.checkUpdate and interpolates unexpanded host strings.
    const checkCalls: AppCheckUpdateParams[] = [];
    const rpc = createWikiWizRpcClient({
      transport: {
        async send(request: WikiWizRpcRequest): Promise<WikiWizRpcResponse> {
          if (request.method === "app.checkUpdate") {
            checkCalls.push((request.params ?? {}) as AppCheckUpdateParams);
            return {
              id: request.id,
              ok: true,
              result: makeUpdateResult({
                latestVersion: "1.2.0",
                upgradeHint: "Update WikiWiz from the Extensions panel.",
                upgradeCommand: null,
              }),
            } as WikiWizRpcResponse;
          }
          if (request.method === "workspace.status") {
            return { id: request.id, ok: true, result: makeStatusResult() } as WikiWizRpcResponse;
          }
          if (request.method === "nodes.list") {
            return {
              id: request.id,
              ok: true,
              result: { items: [], totalCount: 0 },
            } as unknown as WikiWizRpcResponse;
          }
          if (request.method === "telemetry.catchUp") {
            return {
              id: request.id,
              ok: true,
              result: {
                workspaceId: "demo",
                pendingProposals: [],
                pendingTargetNodeIds: [],
                blindSpotClusters: [],
                unresolvedMissCount: 0,
                recentCertifications: [],
                recentReviewEvents: [],
                latestHarvesterRun: null,
                latestMetabolismRun: null,
                harvesterSchedule: null,
                attentionCount: 0,
              },
            } as unknown as WikiWizRpcResponse;
          }
          return { id: request.id, ok: true, result: {} } as unknown as WikiWizRpcResponse;
        },
      },
    });

    // Deliberately pass a host translator that returns raw uninterpolated templates (`Update available (v{version})`).
    const rawHostTranslator = (key: string): string =>
      typeof enMessages[key] === "string" ? String(enMessages[key]) : key;

    root.render(
      <WikiWebShell
        rpcClient={rpc}
        t={rawHostTranslator}
        host={{ surface: "sidebar", locale: "en", updateChannel: "vscode" }}
      />,
    );
    await flushAsync(6);

    assert.equal(checkCalls.length >= 1, true);
    assert.equal(checkCalls[0]?.hostChannel, "vscode", "shell must pass host.updateChannel to app.checkUpdate");
    const banner = container.querySelector('[data-wikiwiz-update-banner="true"]');
    assert.ok(banner, "update banner must appear");
    assert.equal(
      banner.textContent.includes("{version}"),
      false,
      "shell must interpolate {version} even when hostTranslator drops params",
    );
    assert.match(banner.textContent, /v1\.2\.0 available/u);

    root.unmount();
  } finally {
    env.restore();
  }
});
