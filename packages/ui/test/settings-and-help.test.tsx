/**
 * WOS-139: CustomDropdown, Unified SettingsModal & Reworked `?` Help Menu Tests (`D024`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  type AiGlobalSettings,
  type AppCheckUpdateResult,
  type ApprovalsGetSettingsResult,
  type StorageGetStatusResult,
  type WikiWizRpcMethod,
  type WikiWizRpcRequest,
  type WikiWizRpcResponse,
  type WikiWizTranslateParams,
  type WorkspaceSetConnectionEdgeParams,
  type WorkspaceSummary,
} from "../src/contracts.js";
import { createWikiWizRpcClient } from "../src/rpc-client.js";
import {
  CustomDropdown,
  HelpMenuPopover,
  SettingsModal,
  WIKIWIZ_DESIGN_SYSTEM_CSS,
  WIKIWIZ_FEEDBACK_URL,
  WIKIWIZ_HOMEPAGE_URL,
  WIKIWIZ_UI_VERSION,
} from "../src/design-system/index.js";
import { enMessages, zhMessages } from "../src/shell/locales.js";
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

function installFakeWindow(): {
  restore: () => void;
  dispatch: (type: string, detail?: Record<string, unknown>) => void;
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
    dispatch(type: string, detail: Record<string, unknown> = {}) {
      const event = new FakeEvent(type, detail);
      if ("target" in detail) {
        event.target = detail.target as FakeElement | null;
      }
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

function makeWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace",
    workspacePath: "/Users/test/Projects/WikiWiz",
    canonicalRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodeCount: 14,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
    ...overrides,
  };
}

test("CustomDropdown supports grouped options, keyboard navigation, click-outside, and zero <select>", () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    const outside = env.document.createElement("button");
    env.document.body.appendChild(container);
    env.document.body.appendChild(outside);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const selectedValues: string[] = [];
    root.render(
      <CustomDropdown
        value="a"
        aria-label="Choose model"
        data-testid="model-picker"
        groups={[
          {
            label: "Built-in",
            options: [
              { value: "a", label: "Model A", badge: "Fast", description: "Default option" },
              { value: "b", label: "Model B", disabled: true },
            ],
          },
          {
            label: "Local",
            options: [{ value: "c", label: "Model C" }],
          },
        ]}
        onChange={(val) => {
          selectedValues.push(val);
        }}
      />,
    );
    flushPendingWork();

    assert.equal(container.querySelectorAll("select").length, 0);
    const trigger = container.querySelector('[role="combobox"]') as FakeElement | null;
    assert.ok(trigger);
    assert.equal(trigger.getAttribute("aria-haspopup"), "listbox");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");

    // Open via ArrowDown, skip disabled Model B, land on Model C via End, select with Enter.
    const wrapper = container.querySelector('[data-ww-dropdown="true"]') as FakeElement;
    wrapper.dispatchEvent(new FakeEvent("keydown", { key: "ArrowDown" }));
    flushPendingWork();
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.ok(container.querySelector('[role="listbox"]'));
    assert.equal(container.querySelectorAll('[role="group"]').length, 2);

    wrapper.dispatchEvent(new FakeEvent("keydown", { key: "End" }));
    flushPendingWork();
    wrapper.dispatchEvent(new FakeEvent("keydown", { key: "Enter" }));
    flushPendingWork();
    assert.deepEqual(selectedValues, ["c"]);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");

    // Re-open with Space, verify Escape closes, then re-open and verify click-outside closes.
    wrapper.dispatchEvent(new FakeEvent("keydown", { key: " " }));
    flushPendingWork();
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    wrapper.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));
    flushPendingWork();
    assert.equal(trigger.getAttribute("aria-expanded"), "false");

    trigger.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    win.dispatch("mousedown", { target: outside });
    flushPendingWork();
    assert.equal(trigger.getAttribute("aria-expanded"), "false");

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("SettingsModal renders desktop scope-grouped rail and compact <= 720px sheet with zero <select>", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const active = makeWorkspace({ workspaceId: "app", name: "My App" });
    const peer = makeWorkspace({
      workspaceId: "org",
      name: "Acme Org",
      workspacePath: "/Users/test/Projects/AcmeOrg",
    });

    let closeCount = 0;
    root.render(
      <SettingsModal
        open={true}
        compact={false}
        workspace={active}
        workspaces={[active, peer]}
        onClose={() => {
          closeCount += 1;
        }}
      />,
    );
    flushPendingWork();

    assert.equal(container.querySelectorAll("select").length, 0);
    assert.ok(container.querySelector('[data-settings-layout="modal"]'));
    assert.ok(container.querySelector('[data-settings-rail="true"]'));
    const projectGroup = container.querySelector('[data-settings-scope-group="project"]');
    const globalGroup = container.querySelector('[data-settings-scope-group="global"]');
    assert.ok(projectGroup && globalGroup);
    assert.match(projectGroup.textContent, /^This projectConnections/u);
    assert.equal(projectGroup.textContent.includes("This project (My App)"), false);
    assert.match(globalGroup.textContent, /All projects/u);

    // Compact <= 720px switches to full-pane sheet with grouped custom section dropdown + Done.
    root.render(
      <SettingsModal
        open={true}
        viewportWidthPx={360}
        workspace={active}
        workspaces={[active, peer]}
        onClose={() => {
          closeCount += 1;
        }}
      />,
    );
    flushPendingWork();

    assert.ok(container.querySelector('[data-settings-layout="sheet"]'));
    assert.equal(container.querySelector('[data-settings-rail="true"]'), null);
    assert.ok(container.querySelector('[data-testid="settings-section-picker"]'));
    assert.equal(container.querySelectorAll("select").length, 0);

    // Switch tab via grouped section dropdown to Updates.
    const picker = container.querySelector('[data-testid="settings-section-picker"]') as FakeElement;
    const pickerTrigger = picker.querySelector('[role="combobox"]') as FakeElement;
    pickerTrigger.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    const updatesOption = container.querySelector(
      '[data-ww-dropdown-option="updates"]',
    ) as FakeElement;
    assert.ok(updatesOption);
    updatesOption.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.ok(container.querySelector('[data-settings-panel="updates"]'));
    assert.equal(container.querySelector('[data-settings-add-project="true"]'), null);

    // Done button closes sheet.
    const doneBtn = container.querySelector('[data-settings-action="close"]') as FakeElement;
    doneBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(closeCount, 1);

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("SettingsModal covers Connections SVG + reciprocal toggles, Storage & backup, Approvals, Planner, and Background AI", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const calls: Array<{ method: string; params: unknown }> = [];
    const storageStatus: StorageGetStatusResult = {
      workspaceId: "app",
      workspacePath: "/Users/test/Projects/App",
      mode: "managed-separate",
      vaultPath: "/Users/test/.wikiwiz/vaults/app",
      isGitRepo: true,
      inRepoHistoryMode: "with-project",
      backup: { enabled: false, scope: "unified" },
      syncHealth: "idle",
      syncMessage: null,
      lastSyncedAt: null,
      pendingCommitCount: 0,
      hasConflict: false,
      quietWindowMs: 7000,
    };
    let approvalsResult: ApprovalsGetSettingsResult = {
      workspaceId: "app",
      settings: { preset: "balanced" },
      effectiveByCategory: {
        housekeeping: "auto-save",
        "factual-operational": "auto-save",
        "verified-runtime-traps": "auto-save",
        "user-directed-chat": "auto-save",
        "core-governance": "inbox",
      },
      hardFloorReasons: [
        "ratified-deletion-or-archive",
        "contradiction",
        "multi-author-sync-conflict",
      ],
      transcriptVerificationSupported: true,
    };
    let globalAi: AiGlobalSettings = {
      source: "api-key",
      autoReviewFinishedChats: true,
      modelId: null,
      provider: "gemini",
      ollamaBaseUrl: "http://127.0.0.1:11434",
      ollamaModel: null,
      credential: {
        hasApiKey: true,
        storageKind: "macos-keychain",
        keyHint: "••••4f9a",
        provider: "gemini",
      },
      capabilities: {
        planeA: "direct",
        planeB: "direct",
        hostLabel: "Antigravity",
        hostBuiltinAvailable: true,
        supportsInlineAsk: true,
        supportsInlineSimplify: true,
      },
    };

    const mockRpc = createWikiWizRpcClient({
      transport: {
        async send<M extends WikiWizRpcMethod>(
          request: WikiWizRpcRequest<M>,
        ): Promise<WikiWizRpcResponse<M>> {
          const method = request.method as string;
          calls.push({ method, params: request.params });
          switch (method) {
            case "workspace.setConnectionEdge": {
              const p = request.params as unknown as WorkspaceSetConnectionEdgeParams;
              return {
                id: request.id,
                ok: true,
                result: {
                  edge: {
                    targetWorkspaceId: p.targetWorkspaceId,
                    targetWorkspacePath: p.targetWorkspacePath,
                    activeReadsPeer: p.activeReadsPeer,
                    peerReadsActive: p.peerReadsActive,
                  },
                  connections: [],
                },
              } as unknown as WikiWizRpcResponse<M>;
            }
            case "storage.getStatus":
              return { id: request.id, ok: true, result: storageStatus } as unknown as WikiWizRpcResponse<M>;
            case "storage.moveLocation":
              return {
                id: request.id,
                ok: true,
                result: {
                  moved: true,
                  previousMode: "managed-separate",
                  previousVaultPath: storageStatus.vaultPath,
                  newMode: "in-repo",
                  newVaultPath: "/Users/test/Projects/App/wiki",
                  filesMovedCount: 4,
                  status: { ...storageStatus, mode: "in-repo" },
                },
              } as unknown as WikiWizRpcResponse<M>;
            case "storage.syncNow":
              return {
                id: request.id,
                ok: true,
                result: {
                  synced: true,
                  syncHealth: "synced",
                  status: { ...storageStatus, syncHealth: "synced" },
                },
              } as unknown as WikiWizRpcResponse<M>;
            case "approvals.getSettings":
              return { id: request.id, ok: true, result: approvalsResult } as unknown as WikiWizRpcResponse<M>;
            case "approvals.updateSettings": {
              const p = request.params as {
                preset?: "strict" | "balanced" | "hands-off";
                categoryOverrides?: Record<string, "auto-save" | "inbox">;
              };
              const nextPreset = p.preset ?? approvalsResult.settings.preset;
              approvalsResult = {
                ...approvalsResult,
                settings: { preset: nextPreset },
                effectiveByCategory: {
                  ...approvalsResult.effectiveByCategory,
                  ...(p.categoryOverrides ?? {}),
                },
              };
              return { id: request.id, ok: true, result: approvalsResult } as unknown as WikiWizRpcResponse<M>;
            }
            case "approvals.getSettings":
              return {
                id: request.id,
                ok: true,
                result: {
                  workspaceId: "app",
                  settings: { preset: "balanced" },
                  effectiveByCategory: {
                    housekeeping: "auto-save",
                    "factual-operational": "auto-save",
                    "verified-runtime-traps": "auto-save",
                    "user-directed-chat": "auto-save",
                    "core-governance": "inbox",
                  },
                  hardFloorReasons: [
                    "ratified-deletion-or-archive",
                    "contradiction",
                    "multi-author-sync-conflict",
                  ],
                  transcriptVerificationSupported: true,
                },
              } as unknown as WikiWizRpcResponse<M>;
            case "ai.getGlobalSettings":
              return { id: request.id, ok: true, result: globalAi } as unknown as WikiWizRpcResponse<M>;
            case "ai.updateGlobalSettings": {
              globalAi = { ...globalAi, ...(request.params as Partial<AiGlobalSettings>) };
              return { id: request.id, ok: true, result: globalAi } as unknown as WikiWizRpcResponse<M>;
            }
            case "ai.saveApiKey":
              globalAi = {
                ...globalAi,
                credential: {
                  hasApiKey: true,
                  storageKind: "macos-keychain",
                  keyHint: "••••9z1q",
                  provider: "gemini",
                },
              };
              return {
                id: request.id,
                ok: true,
                result: { saved: true, credential: globalAi.credential },
              } as unknown as WikiWizRpcResponse<M>;
            case "workspace.configurePlanning":
              return {
                id: request.id,
                ok: true,
                result: {
                  updatedManifestPath: "/Users/test/Projects/App/.wikiwiz/config.yaml",
                  status: {} as never,
                },
              } as unknown as WikiWizRpcResponse<M>;
            default:
              return { id: request.id, ok: true, result: {} } as unknown as WikiWizRpcResponse<M>;
          }
        },
      },
    });

    const active = makeWorkspace({ workspaceId: "app", name: "Mobile App" });
    const org = makeWorkspace({
      workspaceId: "org",
      name: "Acme Org",
      workspacePath: "/Users/test/Projects/AcmeOrg",
    });

    root.render(
      <SettingsModal
        open={true}
        compact={false}
        rpc={mockRpc}
        workspace={active}
        workspaces={[active, org]}
        onClose={() => {}}
      />,
    );
    await flushAsync();

    // 1. Connections: SVG Read access map + reciprocal switches
    const mapBox = container.querySelector('[data-connections-map="true"]') as FakeElement;
    const svg = mapBox.querySelector("svg");
    assert.ok(svg, "Connections tab must render Read access map SVG");
    assert.equal(container.querySelector('[data-boundary-field="silo"]'), null);
    assert.equal(container.querySelectorAll("select").length, 0);

    const activeReadsSwitch = container
      .querySelectorAll('[data-connection-toggle="active-reads"]')
      .find((el) => el.getAttribute("data-connection-peer") === "org") as FakeElement;
    assert.ok(activeReadsSwitch);
    assert.equal(activeReadsSwitch.getAttribute("aria-checked"), "false");
    activeReadsSwitch.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync();
    assert.equal(activeReadsSwitch.getAttribute("aria-checked"), "true");
    const edgeCall = calls.find((c) => c.method === "workspace.setConnectionEdge");
    assert.deepEqual(edgeCall?.params, {
      workspacePath: active.workspacePath,
      targetWorkspaceId: "org",
      targetWorkspacePath: org.workspacePath,
      activeReadsPeer: true,
      peerReadsActive: false,
    });

    // 1b. Compact <= 720px Connections stacks 2-toggle cards per peer
    root.render(
      <SettingsModal
        open={true}
        compact={true}
        rpc={mockRpc}
        workspace={active}
        workspaces={[active, org]}
        onClose={() => {}}
      />,
    );
    await flushAsync();
    assert.ok(container.querySelector('[data-connection-card="org"]'));

    // Back to desktop for remaining tab flows
    root.render(
      <SettingsModal
        open={true}
        compact={false}
        rpc={mockRpc}
        workspace={active}
        workspaces={[active, org]}
        onClose={() => {}}
      />,
    );
    await flushAsync();

    // 2. Storage & backup: 2-mode radio cards + Back up now + Move storage location (hides backup in in-repo)
    (container.querySelector('[data-settings-tab="storage"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.ok(container.querySelector('[data-storage-mode="managed-separate"]'));
    assert.ok(container.querySelector('[data-storage-mode="in-repo"]'));
    (container.querySelector('[data-storage-action="sync-now"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.ok(calls.some((c) => c.method === "storage.syncNow"));
    (container.querySelector('[data-storage-mode="in-repo"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    flushPendingWork();
    assert.equal(container.querySelector('[data-storage-backup-section="true"]'), null);
    (container.querySelector('[data-storage-action="move-location"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.ok(calls.some((c) => c.method === "storage.moveLocation"));

    // 3. Approvals: 3 presets + collapsed-at-rest 5-row customize disclosure
    (container.querySelector('[data-settings-tab="approvals"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.ok(container.querySelector('[data-approval-preset="strict"]'));
    assert.ok(container.querySelector('[data-approval-preset="balanced"]'));
    assert.ok(container.querySelector('[data-approval-preset="hands-off"]'));
    assert.ok(container.querySelector('[data-approvals-hard-floor="true"]'));
    assert.equal(container.querySelector('[data-approvals-category-list="true"]'), null);

    (
      container.querySelector('[data-approvals-action="toggle-customize"]') as FakeElement
    ).dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    const catList = container.querySelector('[data-approvals-category-list="true"]') as FakeElement;
    assert.ok(catList);
    assert.equal(catList.children.length, 5, "Customize by category must expose 5 category rows");

    const coreToggle = container.querySelector(
      '[data-approval-category-toggle="core-governance"]',
    ) as FakeElement;
    assert.equal(coreToggle.getAttribute("data-approval-pill"), "inbox");
    coreToggle.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync();
    assert.equal(coreToggle.getAttribute("data-approval-pill"), "auto-save");

    // 3b. Planner: CustomDropdown preset picker + save
    (container.querySelector('[data-settings-tab="planner"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    (container.querySelector('[data-planning-mode="external-tracker"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    flushPendingWork();
    const plannerDropdown = container.querySelector('[data-testid="planner-preset-dropdown"]') as FakeElement;
    (plannerDropdown.querySelector('[role="combobox"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    flushPendingWork();
    (plannerDropdown.querySelector('[data-ww-dropdown-option="github-issues"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    flushPendingWork();
    (container.querySelector('[data-planning-action="save"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.ok(calls.some((c) => c.method === "workspace.configurePlanning"));

    // 4. Background AI: redundant global scope banner removed, write-only API key, OS vault readout, Sweeper tooltip
    (container.querySelector('[data-settings-tab="background-ai"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.equal(container.querySelector('[data-ai-global-scope="true"]'), null);
    const keyInput = container.querySelector('[data-ai-field="api-key-input"]') as FakeElement;
    assert.ok(keyInput);
    assert.equal(keyInput.value, "", "API key input must never pre-fill any stored secret");
    assert.match(
      container.querySelector('[data-ai-credential-status="true"]')?.textContent ?? "",
      /Saved in macOS Keychain · ••••4f9a/u,
    );
    assert.ok(container.querySelector('[data-ai-auto-review-tip-trigger="true"]'));
    assert.match(
      container.querySelector('[data-ai-auto-review-tip="true"]')?.textContent ?? "",
      /contradictions, duplicate notes, stale specs/u,
    );

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WOS-197: SettingsModal Background AI uses 'Use built-in app model' fallback and unifies unavailable-model card actions", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const genericAi: AiGlobalSettings = {
      source: "host-builtin",
      autoReviewFinishedChats: true,
      modelId: null,
      credential: { hasApiKey: false, storageKind: "none", keyHint: null },
      capabilities: {
        planeA: "rules-only",
        planeB: "rules-only",
        hostLabel: "This app",
        hostBuiltinAvailable: false,
        hostAgentAvailable: false,
        supportsInlineAsk: false,
        supportsInlineSimplify: false,
        reason: "Offline rules are running.",
      },
    };

    root.render(
      <SettingsModal
        open={true}
        compact={false}
        initialTab="background-ai"
        initialGlobalAiSettings={genericAi}
        workspace={makeWorkspace({ name: "Orbit Platform" })}
        onClose={() => {}}
      />,
    );
    flushPendingWork();

    // Desktop rail heading must stay clean "This project" without duplicating active project name.
    const projectGroup = container.querySelector('[data-settings-scope-group="project"]');
    assert.ok(projectGroup);
    assert.match(projectGroup.textContent, /^This projectConnections/u);
    assert.equal(projectGroup.textContent.includes("Orbit Platform"), false);

    // Generic hostLabel "This app" must render "Use built-in app model", never "Use This app".
    const sourceDropdown = container.querySelector(
      '[data-testid="background-ai-source-dropdown"]',
    ) as FakeElement;
    assert.ok(sourceDropdown);
    assert.equal(sourceDropdown.textContent.includes("Use This app"), false);
    assert.match(sourceDropdown.textContent, /Use built-in app model/u);

    // Unavailable built-in model card must contain Local model, API key, and Test connection in one row.
    const hostPanel = container.querySelector('[data-ai-source-panel="host-builtin"]');
    assert.ok(hostPanel);
    assert.ok(hostPanel.querySelector('[data-ai-action="switch-to-ollama"]'));
    assert.ok(hostPanel.querySelector('[data-ai-action="switch-to-api-key"]'));
    assert.ok(hostPanel.querySelector('[data-ai-action="test-connection"]'));
    assert.equal(container.querySelectorAll('[data-ai-action="test-connection"]').length, 1);

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("Reworked HelpMenuPopover renders D024 dual-surface copy, collapsed shortcuts without Cmd+K, and clean footer in en + zh", () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    let openedUpdates = 0;
    let closed = 0;

    root.render(
      <HelpMenuPopover
        open={true}
        t={makeTranslator(enMessages)}
        updateResult={null}
        onOpenUpdates={() => {
          openedUpdates += 1;
        }}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
    flushPendingWork();

    const text = container.textContent;
    assert.match(text, /One living wiki, plus the tools your AI needs to search, verify, and keep it current\./u);
    assert.equal(text.includes("—"), false, "HelpMenuPopover must contain zero em dashes");
    assert.equal(text.includes("harness"), false, "HelpMenuPopover must use 'AI tool' instead of 'harness'");
    const helpRowsBox = container.querySelector('[data-wikiwiz-help-rows="true"]') as FakeElement;
    assert.ok(helpRowsBox);
    assert.equal(helpRowsBox.children.length, 4);
    assert.equal(container.querySelector('[data-wikiwiz-help-action="check-updates"]'), null);
    assert.equal(container.querySelector('[data-wikiwiz-help-shortcuts-list="true"]'), null);

    // Expand Keyboard shortcuts
    const toggleBtn = container.querySelector(
      '[data-wikiwiz-help-action="toggle-shortcuts"]',
    ) as FakeElement;
    assert.equal(toggleBtn.getAttribute("aria-expanded"), "false");
    toggleBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.equal(toggleBtn.getAttribute("aria-expanded"), "true");

    const shortcutsText =
      container.querySelector('[data-wikiwiz-help-shortcuts-list="true"]')?.textContent ?? "";
    assert.match(shortcutsText, /⌘⇧K/u);
    assert.match(shortcutsText, /⌘↵/u);
    assert.match(shortcutsText, /⌘Z/u);
    assert.match(shortcutsText, /⌘B/u);
    assert.match(shortcutsText, /Esc/u);
    assert.match(shortcutsText, /d/u);
    // Retired ⌘K must stay omitted (note ⌘⇧K contains ⌘ and K, not adjacent "⌘K")
    assert.equal(shortcutsText.includes("⌘K"), false);

    // Footer shows feedback link and version status
    const feedback = container.querySelector('[data-wikiwiz-help-action="submit-feedback"]') as FakeElement;
    assert.equal(feedback.getAttribute("href"), WIKIWIZ_FEEDBACK_URL);
    assert.equal(
      text.includes(`v${WIKIWIZ_UI_VERSION} · Up to date`),
      true,
      `expected footer to contain v${WIKIWIZ_UI_VERSION} · Up to date`,
    );

    // Update available switches footer status to clickable jump to Settings -> Updates
    const updateAvailableResult: AppCheckUpdateResult = {
      status: "update-available",
      currentVersion: "1.0.0",
      latestVersion: "1.0.1",
      updateAvailable: true,
      checkedAtIso: "2026-12-16T00:00:00.000Z",
      fromCache: true,
      updateCheckEnabled: true,
      optOutEnvVar: null,
      upgradeHint: "Update available",
      upgradeCommand: null,
      releaseUrl: "https://github.com/wizmodget/wikiwiz/releases/tag/v1.0.1",
    };
    root.render(
      <HelpMenuPopover
        open={true}
        t={makeTranslator(zhMessages)}
        updateResult={updateAvailableResult}
        onOpenUpdates={() => {
          openedUpdates += 1;
        }}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
    flushPendingWork();

    assert.match(container.textContent, /一个活的知识库/u);
    const updateJump = container.querySelector(
      '[data-wikiwiz-help-action="open-updates"]',
    ) as FakeElement;
    assert.ok(updateJump);
    assert.match(updateJump.textContent, /发现新版本：v1\.0\.1 →/u);
    updateJump.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(openedUpdates, 1);
    assert.equal(closed, 1);

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WOS-152: slide-over sheet CSS, softened callouts, Help spacing, Background AI controls, Storage & hydration", async () => {
  // 1. CSS checks: right slide-over sheet, zero 3px callout stripes, zero double Help margin-top.
  assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /justify-content:\s*flex-end;/u);
  assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /width:\s*min\(680px,\s*100vw\);/u);
  assert.equal(
    WIKIWIZ_DESIGN_SYSTEM_CSS.includes("border-inline-start-width: 3px"),
    false,
    "Callouts must not use 3px left-border stripes",
  );
  assert.equal(
    /\.ww-help-rows\s*\{[^}]*margin-top:\s*12px/u.test(WIKIWIZ_DESIGN_SYSTEM_CSS),
    false,
    ".ww-help-rows must not have redundant margin-top: 12px",
  );
  assert.equal(
    /\.ww-help-shortcuts\s*\{[^}]*margin-top:\s*12px/u.test(WIKIWIZ_DESIGN_SYSTEM_CSS),
    false,
    ".ww-help-shortcuts must not have redundant margin-top: 12px",
  );

  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const calls: Array<{ method: string; params: unknown }> = [];
    let storageConfigureCount = 0;
    const initialStorage: StorageGetStatusResult = {
      workspaceId: "app",
      workspacePath: "/Users/test/Projects/App",
      mode: "managed-separate",
      vaultPath: "/Users/test/.wikiwiz/vaults/app",
      isGitRepo: true,
      inRepoHistoryMode: "with-project",
      pendingGitInitChoice: true,
      backup: { enabled: false, scope: "unified" },
      syncHealth: "synced",
      syncMessage: null,
      lastSyncedAt: "2020-01-01T12:00:00.000Z",
      pendingCommitCount: 0,
      hasConflict: false,
      quietWindowMs: 7000,
    };
    const refreshedAi: AiGlobalSettings = {
      source: "api-key",
      autoReviewFinishedChats: true,
      modelId: null,
      provider: "openai-compatible",
      ollamaBaseUrl: "http://127.0.0.1:11434",
      ollamaModel: null,
      apiKeyBaseUrl: "https://api.example.com/v1",
      apiKeyModel: "gpt-4.1-mini",
      credential: {
        hasApiKey: false,
        storageKind: "none",
        keyHint: null,
        envVarName: null,
        provider: null,
        updatedAt: null,
      },
      capabilities: {
        planeA: "coding-agent-handoff",
        planeB: "coding-agent-handoff",
        hostLabel: "Antigravity",
        hostBuiltinAvailable: false,
        hostAgentAvailable: true,
        supportsInlineAsk: false,
        supportsInlineSimplify: false,
        reason: "Antigravity does not expose a direct in-UI model API.",
      },
    };

    const mockRpc = createWikiWizRpcClient({
      transport: {
        async send<M extends WikiWizRpcMethod>(
          request: WikiWizRpcRequest<M>,
        ): Promise<WikiWizRpcResponse<M>> {
          const method = request.method as string;
          calls.push({ method, params: request.params });
          switch (method) {
            case "storage.getStatus":
              return { id: request.id, ok: true, result: initialStorage } as unknown as WikiWizRpcResponse<M>;
            case "storage.configure":
              storageConfigureCount += 1;
              return {
                id: request.id,
                ok: true,
                result: {
                  configPath: "/Users/test/Projects/App/.wikiwiz/config.yaml",
                  status: { ...initialStorage, pendingGitInitChoice: false },
                },
              } as unknown as WikiWizRpcResponse<M>;
            case "approvals.getSettings":
              return {
                id: request.id,
                ok: true,
                result: {
                  workspaceId: "app",
                  settings: { preset: "balanced" },
                  effectiveByCategory: {
                    housekeeping: "auto-save",
                    "factual-operational": "auto-save",
                    "verified-runtime-traps": "auto-save",
                    "user-directed-chat": "auto-save",
                    "core-governance": "inbox",
                  },
                  hardFloorReasons: [
                    "ratified-deletion-or-archive",
                    "contradiction",
                    "multi-author-sync-conflict",
                  ],
                  transcriptVerificationSupported: true,
                },
              } as unknown as WikiWizRpcResponse<M>;
            case "ai.getGlobalSettings":
              return { id: request.id, ok: true, result: refreshedAi } as unknown as WikiWizRpcResponse<M>;
            case "ai.updateGlobalSettings":
              return {
                id: request.id,
                ok: true,
                result: { ...refreshedAi, ...(request.params as Partial<AiGlobalSettings>) },
              } as unknown as WikiWizRpcResponse<M>;
            case "ai.listHostModels":
              return {
                id: request.id,
                ok: true,
                result: {
                  source: "ollama",
                  models: [{ source: "ollama", model: "qwen3:8b", label: "qwen3:8b" }],
                  recommendedModelId: "qwen3:8b",
                  networkProbed: true,
                },
              } as unknown as WikiWizRpcResponse<M>;
            case "ai.saveApiKey":
              return {
                id: request.id,
                ok: true,
                result: {
                  saved: true,
                  credential: {
                    hasApiKey: true,
                    storageKind: "env-var-ref",
                    keyHint: null,
                    envVarName: "CUSTOM_LLM_KEY",
                    provider: "openai-compatible",
                    updatedAt: "2026-12-17T00:00:00.000Z",
                  },
                },
              } as unknown as WikiWizRpcResponse<M>;
            default:
              return { id: request.id, ok: true, result: {} } as unknown as WikiWizRpcResponse<M>;
          }
        },
      },
    });

    const peer = makeWorkspace({
      workspaceId: "org",
      name: "Acme Org",
      workspacePath: "/Users/test/Projects/AcmeOrg",
      connections: [],
    });
    const active = makeWorkspace({
      workspaceId: "app",
      name: "Mobile App",
      connections: [
        {
          targetWorkspaceId: "org",
          targetWorkspacePath: peer.workspacePath,
          activeReadsPeer: true,
          peerReadsActive: true,
        },
      ],
    });

    let addProjectClicks = 0;
    root.render(
      <SettingsModal
        open={true}
        compact={false}
        rpc={mockRpc}
        workspace={active}
        workspaces={[active, peer]}
        initialStorageStatus={initialStorage}
        initialGlobalAiSettings={refreshedAi}
        initialUpdateResult={{
          status: "up-to-date",
          currentVersion: "1.0.0",
          latestVersion: "1.0.0",
          updateAvailable: false,
          checkedAtIso: "2026-12-17T00:00:00.000Z",
          fromCache: true,
          updateCheckEnabled: true,
          optOutEnvVar: null,
          upgradeHint: "",
          upgradeCommand: null,
          releaseUrl: "",
        }}
        onAddProject={() => {
          addProjectClicks += 1;
        }}
        onClose={() => {}}
      />,
    );
    await flushAsync();

    // Connections: + Connect project button & SVG Read-only here / Can read this project labels
    const connectBtn = container.querySelector('[data-settings-action="connect-project"]') as FakeElement;
    assert.ok(connectBtn);
    connectBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    assert.equal(addProjectClicks, 1);
    assert.ok(container.querySelector('[data-connections-svg-role="read-only-here"]'));
    assert.ok(container.querySelector('[data-connections-svg-role="can-read-this"]'));

    // Storage & backup: refreshes even with initialStorageStatus, human timestamp, no premature save on toggle ON, pendingGitInitChoice prompt
    (container.querySelector('[data-settings-tab="storage"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.ok(calls.some((c) => c.method === "storage.getStatus"));
    const syncStatusText = container.querySelector('[data-storage-sync-status="true"]')?.textContent ?? "";
    assert.equal(syncStatusText.includes("2020-01-01T12:00:00.000Z"), false, "Must not render raw ISO timestamp");
    assert.ok(container.querySelector('[data-storage-git-init-prompt="true"]'));

    const backupToggle = container.querySelector('[data-storage-backup-toggle="true"]') as FakeElement;
    backupToggle.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync();
    assert.equal(storageConfigureCount, 0, "Toggling backup ON without URL must not call storage.configure");

    (container.querySelector('[data-storage-git-init-choice="auto-background"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.equal(storageConfigureCount, 1);

    // Approvals: "Wait in Inbox"
    (container.querySelector('[data-settings-tab="approvals"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    (container.querySelector('[data-approvals-action="toggle-customize"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    flushPendingWork();
    assert.match(container.textContent, /Wait in Inbox/u);
    assert.equal(container.textContent.includes("Ask in Inbox"), false);

    // Background AI: refreshes even with initialGlobalAiSettings, renders apiKeyModel/apiKeyBaseUrl/key storage selector
    (container.querySelector('[data-settings-tab="background-ai"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.ok(calls.some((c) => c.method === "ai.getGlobalSettings"));
    assert.ok(container.querySelector('[data-ai-field="api-key-model"]'));
    assert.ok(container.querySelector('[data-ai-field="api-key-base-url"]'));

    // Select Env variable storage & save
    (container.querySelector('[data-ai-storage-choice="env-var-ref"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    flushPendingWork();
    const envInput = container.querySelector('[data-ai-field="api-key-env-var"]') as FakeElement;
    envInput.value = "CUSTOM_LLM_KEY";
    envInput.dispatchEvent(new FakeEvent("input", { bubbles: true }));
    flushPendingWork();
    (container.querySelector('[data-ai-action="save-api-key"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    const saveCall = calls.find((c) => c.method === "ai.saveApiKey");
    assert.deepEqual(saveCall?.params, {
      provider: "openai-compatible",
      preferredStorageKind: "env-var-ref",
      envVarName: "CUSTOM_LLM_KEY",
    });

    // Ollama detect models persists ollamaModel via ai.updateGlobalSettings
    const sourceDropdown = container.querySelector('[data-testid="background-ai-source-dropdown"]') as FakeElement;
    (sourceDropdown.querySelector('[role="combobox"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    flushPendingWork();
    (sourceDropdown.querySelector('[data-ww-dropdown-option="ollama"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    (container.querySelector('[data-ai-action="detect-ollama"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.ok(
      calls.some(
        (c) =>
          c.method === "ai.updateGlobalSettings" &&
          (c.params as { ollamaModel?: string }).ollamaModel === "qwen3:8b",
      ),
    );

    // Updates: zero duplicate update-result paragraph
    (container.querySelector('[data-settings-tab="updates"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsync();
    assert.equal(container.querySelector('[data-settings-update-result="true"]'), null);
    assert.equal(container.textContent.includes("—"), false);

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("SettingsModal renders one quiet WikiWiz by Wizmodget link in desktop rail footer and compact sheet footer without duplicating inside Updates", () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    const openedUrls: string[] = [];
    const active = makeWorkspace({ workspaceId: "wikiwiz", name: "WikiWiz" });

    // Desktop (> 720px): attribution pinned once inside the left rail, absent from Updates panel.
    root.render(
      <SettingsModal
        open={true}
        compact={false}
        initialTab="updates"
        workspace={active}
        workspaces={[active]}
        openExternalUrl={(url) => {
          openedUrls.push(url);
        }}
        onClose={() => {}}
      />,
    );
    flushPendingWork();

    const desktopFooters = container.querySelectorAll('[data-settings-attribution="true"]');
    assert.equal(desktopFooters.length, 1);
    assert.equal(desktopFooters[0]?.getAttribute("class"), "ww-settings-rail-footer");
    const rail = container.querySelector('[data-settings-rail="true"]') as FakeElement | null;
    assert.ok(rail?.querySelector('[data-settings-attribution="true"]'));
    const updatesPanel = container.querySelector('[data-settings-panel="updates"]') as FakeElement | null;
    assert.ok(updatesPanel);
    assert.equal(updatesPanel.querySelector('[data-settings-attribution="true"]'), null);
    assert.equal(updatesPanel.textContent.includes("Wizmodget"), false);

    const desktopLink = container.querySelector('[data-settings-action="open-attribution"]') as FakeElement | null;
    assert.ok(desktopLink);
    assert.equal(desktopLink.getAttribute("href"), WIKIWIZ_HOMEPAGE_URL);
    assert.equal(desktopLink.textContent.trim(), "WikiWiz by Wizmodget ↗");
    desktopLink.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    assert.deepEqual(openedUrls, [String(WIKIWIZ_HOMEPAGE_URL)]);

    // Compact (<= 720px, no rail): same single link pinned once in the compact sheet footer.
    root.render(
      <SettingsModal
        open={true}
        viewportWidthPx={360}
        initialTab="updates"
        workspace={active}
        workspaces={[active]}
        openExternalUrl={(url) => {
          openedUrls.push(url);
        }}
        onClose={() => {}}
      />,
    );
    flushPendingWork();

    assert.equal(container.querySelector('[data-settings-rail="true"]'), null);
    const compactFooters = container.querySelectorAll('[data-settings-attribution="true"]');
    assert.equal(compactFooters.length, 1);
    assert.equal(compactFooters[0]?.getAttribute("class"), "ww-settings-sheet-footer");
    const compactLink = container.querySelector('[data-settings-action="open-attribution"]') as FakeElement | null;
    assert.ok(compactLink);
    assert.equal(compactLink.getAttribute("href"), WIKIWIZ_HOMEPAGE_URL);
    assert.equal(compactLink.textContent.trim(), "WikiWiz by Wizmodget ↗");
    compactLink.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    assert.deepEqual(openedUrls, [String(WIKIWIZ_HOMEPAGE_URL), String(WIKIWIZ_HOMEPAGE_URL)]);

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});
