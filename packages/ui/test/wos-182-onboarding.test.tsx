/**
 * WOS-182: Sprint 17 Onboarding UX & Live Handoff Loop Tests (`D016`, `D018`, `D022`, `D023`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createWikiWizRpcClient } from "../src/index.js";
import type {
  AiGlobalSettings,
  AiHandoffActionParams,
  DiscoveredOpenFolder,
  OnboardingInitializeParams,
  OnboardingPreviewResult,
  WikiWizRpcClient,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
} from "../src/contracts.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import {
  HomeView,
  ZeroProjectWelcomeView,
} from "../src/views/primer/index.js";
import {
  primerEnMessages,
  primerZhMessages,
} from "../src/views/primer/locales.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

async function flushAsync(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

function clickElement(el: FakeElement | null | undefined): void {
  assert.ok(el, "expected clickable element");
  el.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  flushPendingWork();
}

function installFakeWindow() {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const fakeWindow = {
    innerWidth: 960,
    innerHeight: 720,
    addEventListener(type: string, cb: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (event: unknown) => void) {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent() {
      return true;
    },
  };
  (globalThis as { window?: unknown }).window = fakeWindow;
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

function makeMockRpc(
  handler: (method: WikiWizRpcMethod, params: unknown) => Promise<unknown>,
): { client: WikiWizRpcClient } {
  const client = createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(
        request: WikiWizRpcRequest<M>,
      ): Promise<WikiWizRpcResponse<M>> {
        const result = await handler(request.method, request.params);
        return {
          id: request.id,
          ok: true,
          result: result as WikiWizRpcResponse<M> extends { ok: true; result: infer R }
            ? R
            : never,
        } as WikiWizRpcResponse<M>;
      },
    },
  });
  return { client };
}

const OFFLINE_EXISTING_PREVIEW: OnboardingPreviewResult = {
  workspacePath: "/Users/test/Projects/customer-portal",
  projectName: "customer-portal",
  humanizedFolderName: "Customer Portal",
  alreadyInitialized: false,
  sources: [
    { relativePath: "README.md", kind: "readme", byteLength: 500, summary: "Overview" },
    { relativePath: "docs/api.md", kind: "doc", byteLength: 400, summary: "API" },
  ],
  recentCommitSubjects: ["Initial commit"],
  totalScannedBytes: 900,
  hasExistingProjectSignals: true,
  recommendedMode: "starter-pack",
  isGitRepo: true,
  defaultStorageMode: "managed-separate",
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

const HANDOFF_GLOBAL_AI: AiGlobalSettings = {
  source: "host-builtin",
  autoReviewFinishedChats: true,
  modelId: null,
  credential: { hasApiKey: false, storageKind: "none", keyHint: null },
  capabilities: {
    planeA: "coding-agent-handoff",
    planeB: "coding-agent-handoff",
    hostLabel: "Antigravity",
    hostBuiltinAvailable: false,
    supportsInlineAsk: false,
    supportsInlineSimplify: false,
  },
};

test("WOS-182: primer en/zh locale key parity and zero forbidden jargon, em dashes, or side-pane tip copy", () => {
  const enKeys = Object.keys(primerEnMessages).sort();
  const zhKeys = Object.keys(primerZhMessages).sort();
  assert.deepEqual(zhKeys, enKeys, "primerZhMessages must mirror primerEnMessages keys exactly");

  const forbiddenEn = [
    /\u2014/u, // em dash
    /\bcommit\b/iu,
    /\bbranch\b/iu,
    /\brepo\b/iu,
    /\blocal-first\b/iu,
    /side\s*pane/iu,
    /\bgit\b/iu,
  ];
  for (const key of enKeys) {
    const val = primerEnMessages[key] ?? "";
    for (const pattern of forbiddenEn) {
      assert.equal(
        pattern.test(val),
        false,
        `primerEnMessages.${key} matched forbidden pattern ${pattern}: ${val}`,
      );
    }
  }
});

test("WOS-182: Antigravity global clipboard-prompt runs vault-first init, shows listening loop with zero Refresh/side-pane tip, and transitions on draft arrival", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const callOrder: string[] = [];
    const initPayloads: OnboardingInitializeParams[] = [];
    const handoffPayloads: AiHandoffActionParams[] = [];
    let openedCatchUp = false;

    const { client } = makeMockRpc(async (method, params) => {
      if (method === "onboarding.preview") {
        return OFFLINE_EXISTING_PREVIEW;
      }
      if (method === "onboarding.initialize") {
        callOrder.push("initialize");
        initPayloads.push(params as OnboardingInitializeParams);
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
        handoffPayloads.push(params as AiHandoffActionParams);
        return {
          dispatched: false,
          plane: "coding-agent-handoff",
          mode: "clipboard-fallback",
          message: "Prompt copied.",
          copyablePrompt: "/wikiwiz-onboard\nDraft starter docs for Customer Portal.",
        };
      }
      if (method === "nodes.get") {
        return { node: null };
      }
      return {};
    });

    const scope = {
      mode: "workspace" as const,
      workspacePath: "/Users/test/Projects/customer-portal",
      workspaceSummary: null,
    };

    const renderHome = (workspaceInitialized: boolean, unreadCatchUpCount: number) => {
      root.render(
        <HomeView
          rpc={client}
          scope={scope}
          locale="en"
          t={(k) => k}
          navigation={{
            openAtlas: () => {},
            openInbox: () => {},
            openLineage: () => {},
            openLens: () => {},
            refreshWorkspaceStatus: async () => {},
          }}
          unreadCatchUpCount={unreadCatchUpCount}
          workspaceInitialized={workspaceInitialized}
          globalAiSettings={HANDOFF_GLOBAL_AI}
          supportsCodingAgentHandoff={true}
          codingAgentHandoffMode="clipboard-prompt"
          onOpenCatchUp={() => {
            openedCatchUp = true;
          }}
          onSelectDocument={() => {}}
        />,
      );
    };

    renderHome(false, 0);
    await flushAsync();

    // Step 1: Name & storage
    assert.ok(container.querySelector('[data-onboarding-step-bar="true"]'));
    clickElement(container.querySelector('[data-onboarding-storage-mode="in-repo"]'));
    clickElement(container.querySelector('[data-home-onboarding-action="continue-step-2"]'));
    flushPendingWork();

    // Step 2: clipboard-prompt primary CTA without superfluous pills/subheader/tip
    const btn = container.querySelector('[data-home-onboarding-action="handoff-coding-agent"]');
    assert.ok(btn);
    assert.match(btn.textContent ?? "", /Set up & copy prompt/u);
    const step2Text = container.textContent ?? "";
    assert.equal(
      /side\s*pane/iu.test(step2Text),
      false,
      "must not render superfluous side-pane tip copy",
    );
    assert.equal(
      /No API key needed/iu.test(step2Text),
      false,
      "must not render superfluous No API key needed badge",
    );
    assert.equal(
      /Every draft lands in your Inbox first/iu.test(step2Text),
      false,
      "must not render superfluous Step 2 Inbox lede subheader",
    );
    assert.equal(
      container.querySelector('[data-home-onboarding-storage-summary="true"]'),
      null,
      "must not render superfluous storage summary pill in Step 2",
    );

    // Click handoff: vault-first init BEFORE ai.handoffAction
    clickElement(btn);
    await flushAsync();
    assert.deepEqual(callOrder, ["initialize", "handoff"]);
    assert.equal(initPayloads[0]?.mode, "empty-vault");
    assert.equal(initPayloads[0]?.storageMode, "in-repo");
    assert.equal(handoffPayloads[0]?.skillName, "wikiwiz-onboard");

    // Flip workspaceInitialized=true (post-onboarding refresh) with 0 drafts -> waiting state
    renderHome(true, 0);
    await flushAsync();
    assert.ok(container.querySelector('[data-handoff-state="listening"]'));
    const waitingText = container.textContent ?? "";
    assert.match(waitingText, /Waiting for drafts/u);
    assert.equal(/Listening for drafts/iu.test(waitingText), false);
    assert.equal(/Inside project/iu.test(waitingText), false);
    assert.equal(/Copied just now/iu.test(waitingText), false);
    assert.equal(/Hide prompt/iu.test(waitingText), false);
    assert.equal(/Open any chat/iu.test(waitingText), false);
    assert.equal(/zero manual refresh/iu.test(waitingText), false);
    assert.equal(/\bRefresh\b/u.test(waitingText), false);
    assert.ok(container.querySelector('[data-home-handoff-prompt="true"]'));

    // Live Inbox auto-refresh observes 5 drafts arriving -> arrived state
    renderHome(true, 5);
    await flushAsync();
    assert.ok(container.querySelector('[data-handoff-state="arrived"]'));
    const arrivedText = container.textContent ?? "";
    assert.match(arrivedText, /5 starter drafts are ready in Inbox/u);
    assert.equal(/Updated automatically/iu.test(arrivedText), false);
    clickElement(container.querySelector('[data-home-action="review-handoff-drafts"]'));
    assert.equal(openedCatchUp, true);

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});

test("WOS-182: ZeroProjectWelcomeView renders Ready, Backup found, and Set up rows with remote fallback note", async () => {
  const env = installFakeGlobals();
  const win = installFakeWindow();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    const { client } = makeMockRpc(async () => ({}));

    const folders: readonly DiscoveredOpenFolder[] = [
      {
        folderPath: "/Users/test/wikiwiz",
        displayName: "WikiWiz",
        source: "vscode",
        alreadyRegistered: true,
        alreadyInitialized: true,
        matchedBackupVaultSlug: null,
      },
      {
        folderPath: "/Users/test/design-system",
        displayName: "Design System",
        source: "vscode",
        alreadyRegistered: false,
        alreadyInitialized: false,
        matchedBackupVaultSlug: "design-system",
      },
      {
        folderPath: "/Users/test/customer-portal",
        displayName: "Customer Portal",
        source: "vscode",
        alreadyRegistered: false,
        alreadyInitialized: false,
        matchedBackupVaultSlug: null,
      },
    ];

    root.render(
      <ZeroProjectWelcomeView
        rpc={client}
        discoveredFolders={folders}
        supportsNativePicker={false}
      />,
    );
    await flushAsync();

    assert.ok(container.querySelector('[data-welcome-status="ready"]'));
    assert.ok(container.querySelector('[data-welcome-status="backup"]'));
    assert.equal(
      container.querySelector('[data-welcome-open-folder="/Users/test/wikiwiz"]')?.textContent,
      "Open",
    );
    assert.equal(
      container.querySelector('[data-welcome-open-folder="/Users/test/design-system"]')?.textContent,
      "Reconnect",
    );
    assert.equal(
      container.querySelector('[data-welcome-open-folder="/Users/test/customer-portal"]')?.textContent,
      "Set up",
    );
    assert.ok(container.querySelector('[data-welcome-manual-form="true"]'));
    assert.match(container.textContent ?? "", /3 folders detected/u);
    assert.equal(
      /How WikiWiz works/iu.test(container.textContent ?? ""),
      false,
      "ZeroProjectWelcomeView must not render redundant How WikiWiz works footer link (? is already in header)",
    );

    root.unmount();
  } finally {
    win.restore();
    env.restore();
  }
});
