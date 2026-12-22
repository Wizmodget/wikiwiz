/**
 * Offline Unit Suite for guided existing-project onboarding on `Home`
 * (`D011`, `WOS-72` / `WOS-76`).
 *
 * Verifies the locked `HomeViewProps` contract in `src/contracts/views.ts`:
 * - `workspaceInitialized === false` skips the `nodes.get` document fetch so `Home` never renders a
 *   missing/error document state on a brownfield folder.
 * - `rpc.previewOnboarding` supplies the project name, the discovered-sources chips (zero raw
 *   globs, paths, or byte counts), and the live AI model disclosure (`D010`), or the honest
 *   deterministic offline-template notice when no LLM route is active.
 * - `rpc.runOnboarding({ mode: "starter-pack" })` and `{ mode: "empty-vault" }` report through
 *   `onOnboardingCompleted` so the shell can land the owner in `Inbox` or `Home`.
 * - Preview failure retries, run failure stays on the card, and the
 *   `initialized: false -> initialized: true` transition keeps hook order stable
 *   (`hooks-after-early-returns-bypass-naive-vnode-harness`).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HomeView } from "@wikiwiz/ui/views/primer";
import { HOME_NODE_ID } from "../../../src/contracts/rpc.js";
import type {
  NodeGetParams,
  NodeGetResult,
  OnboardingPreviewParams,
  OnboardingPreviewResult,
  OnboardingRunParams,
  OnboardingRunResult,
  PendingProposalSummary,
  WikiNode,
  WikiWizAiSettings,
} from "../../../src/contracts/rpc.js";
import type {
  WikiWebActiveScope,
  WikiWebNavigationActions,
  WikiWizRpcClient,
} from "../../../src/contracts/views.js";
import { mountTestComponent, type MountedTestTree } from "../../helpers/vnode-harness.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SCOPE: WikiWebActiveScope = {
  mode: "workspace",
  workspacePath: "/Users/test/acme-payments",
  workspaceSummary: null,
};

const NAVIGATION: WikiWebNavigationActions = {
  openAtlas: () => {},
  openInbox: () => {},
  openLineage: () => {},
  openLens: () => {},
  refreshWorkspaceStatus: async () => {},
};

const OFFLINE_AI_SETTINGS: WikiWizAiSettings = {
  autoCaptureEnabled: true,
  backgroundModel: null,
  defaultModel: null,
  effectiveModel: null,
  availableModels: [],
  persistenceMode: "memory",
};

const LIVE_AI_SETTINGS: WikiWizAiSettings = {
  autoCaptureEnabled: true,
  backgroundModel: null,
  defaultModel: { provider: "deepseek", model: "deepseek-chat" },
  effectiveModel: { provider: "deepseek", model: "deepseek-chat" },
  availableModels: [
    {
      provider: "deepseek",
      providerName: "DeepSeek",
      model: "deepseek-chat",
      modelName: "DeepSeek Chat",
    },
  ],
  persistenceMode: "memory",
};

function makePreview(
  overrides: Partial<OnboardingPreviewResult> = {},
): OnboardingPreviewResult {
  return {
    workspacePath: "/Users/test/acme-payments",
    projectName: "Acme Payments",
    alreadyInitialized: false,
    sources: [
      {
        relativePath: "README.md",
        kind: "readme",
        byteLength: 1024,
        summary: "Payment settlement service.",
      },
      {
        relativePath: "docs/architecture.md",
        kind: "doc",
        byteLength: 4096,
        summary: "Settlement topology.",
      },
      {
        relativePath: "docs/runbooks/payouts.md",
        kind: "doc",
        byteLength: 2048,
        summary: "Payout runbook.",
      },
      {
        relativePath: "package.json",
        kind: "manifest",
        byteLength: 512,
        summary: "Node package manifest.",
      },
    ],
    recentCommitSubjects: ["Add idempotency key validation", "Split settlement workers"],
    totalScannedBytes: 7680,
    aiSettings: LIVE_AI_SETTINGS,
    ...overrides,
  };
}

const STAGED_PROPOSAL: PendingProposalSummary = {
  proposalId: "prop-onboarding-home",
  operation: "create-node",
  targetNodeId: "home",
  targetTitle: "Acme Payments settles card payments",
  targetNodeExists: false,
  supersedesNodeId: null,
  candidateNodeType: "playbook",
  candidateEpistemicStatus: "active-truth",
  targetRelativePath: "wiki/home.md",
  rationale: "Starter pack staged from the brownfield project scan.",
  producerId: "project-onboarding",
  modelTier: "economy",
  confidence: 0.7,
  scopes: ["domain:context-management"],
  provenanceRefs: [],
  createdAt: "2026-12-08T00:00:00.000Z",
  updatedAt: "2026-12-08T00:00:00.000Z",
};

function makeRunResult(overrides: Partial<OnboardingRunResult> = {}): OnboardingRunResult {
  return {
    initialized: true,
    mode: "starter-pack",
    createdConfigPath: ".wikiwiz/config.yaml",
    stagedProposals: [STAGED_PROPOSAL],
    starterDrafts: [
      {
        nodeId: "home",
        title: "Acme Payments settles card payments",
        type: "playbook",
        relativePath: "wiki/home.md",
        proposalId: "prop-onboarding-home",
      },
    ],
    usedLlm: true,
    ...overrides,
  };
}

const HOME_NODE: WikiNode = {
  id: HOME_NODE_ID,
  type: "playbook",
  status: "active-truth",
  owners: ["john"],
  scopes: [],
  invariants: {},
  links: {},
  title: "Home",
  body: "# Home\n\nAcme Payments settles card payments.\n",
  rawMarkdown: "# Home\n\nAcme Payments settles card payments.\n",
  wikilinks: [],
  provenance: {
    workspaceId: "acme-payments",
    vaultRole: "product-workspace",
    inherited: false,
    sourceRef: "refs/heads/main",
    commitSha: null,
    blobSha: null,
    contentSha256: "",
    relativePath: "wiki/home.md",
  },
};

// ---------------------------------------------------------------------------
// Mock RPC
// ---------------------------------------------------------------------------

interface MockRpcOptions {
  readonly preview?: OnboardingPreviewResult;
  readonly previewFailures?: number;
  readonly run?: () => Promise<OnboardingRunResult>;
}

interface MockRpc extends WikiWizRpcClient {
  readonly getNodeCalls: NodeGetParams[];
  readonly previewCalls: OnboardingPreviewParams[];
  readonly runCalls: OnboardingRunParams[];
}

function makeRpc(options: MockRpcOptions = {}): MockRpc {
  const getNodeCalls: NodeGetParams[] = [];
  const previewCalls: OnboardingPreviewParams[] = [];
  const runCalls: OnboardingRunParams[] = [];
  let previewFailuresLeft = options.previewFailures ?? 0;
  const rpc = {
    getNodeCalls,
    previewCalls,
    runCalls,
    async getNode(params: NodeGetParams): Promise<NodeGetResult> {
      getNodeCalls.push(params);
      return {
        node: HOME_NODE,
        digest: null,
        outboundEdges: [],
        inboundEdges: [],
        inboundWikilinks: [],
        governanceZone: null,
      };
    },
    async previewOnboarding(params: OnboardingPreviewParams): Promise<OnboardingPreviewResult> {
      previewCalls.push(params);
      if (previewFailuresLeft > 0) {
        previewFailuresLeft -= 1;
        throw new Error("preview exploded");
      }
      return options.preview ?? makePreview();
    },
    async runOnboarding(params: OnboardingRunParams): Promise<OnboardingRunResult> {
      runCalls.push(params);
      if (options.run) {
        return options.run();
      }
      const mode = params.mode ?? "starter-pack";
      return makeRunResult({
        mode,
        usedLlm: mode === "starter-pack",
        stagedProposals: mode === "starter-pack" ? [STAGED_PROPOSAL] : [],
      });
    },
    async call(): Promise<unknown> {
      throw new Error("unexpected rpc.call");
    },
  };
  return rpc as unknown as MockRpc;
}

function baseProps(overrides: Record<string, unknown> = {}): Record<string, any> {
  return {
    rpc: makeRpc(),
    scope: SCOPE,
    locale: "en",
    t: (key: string) => key,
    navigation: NAVIGATION,
    catalogIndex: new Map(),
    onSelectDocument: () => {},
    onOpenCatchUp: () => {},
    workspaceInitialized: false,
    ...overrides,
  };
}

async function mountHome(
  overrides: Record<string, unknown> = {},
): Promise<MountedTestTree<Record<string, any>>> {
  const mounted = mountTestComponent(HomeView as any, baseProps(overrides));
  await mounted.flushEffects();
  await mounted.flushEffects();
  return mounted;
}

/** Settles promise handlers and effects that click-driven RPC promises schedule. */
async function settle(mounted: MountedTestTree<Record<string, any>>): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await mounted.flushEffects();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await mounted.flushEffects();
}

/** Advances existing-project onboarding from Step 1 (Name & storage) to Step 2 (Starter docs). */
async function advanceToStep2(mounted: MountedTestTree<Record<string, any>>): Promise<void> {
  const next = mounted.findByAttr("data-home-onboarding-action", "continue-step-2");
  if (next) {
    next.props.onClick();
    await settle(mounted);
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("HomeView brownfield onboarding (`D011`, `WOS-76`)", () => {
  it("renders a calm setup card without fetching or erroring on an uninitialized folder", async () => {
    const rpc = makeRpc();
    const mounted = await mountHome({ rpc });

    assert.equal(
      rpc.getNodeCalls.length,
      0,
      "an uninitialized folder must never issue a nodes.get document read",
    );
    assert.equal(
      mounted.findByAttr("data-home-state", "error"),
      null,
      "Home must not render a document error state while onboarding",
    );
    assert.equal(
      mounted.findByAttr("data-home-state", "loading"),
      null,
      "Home must not render a document loading state while onboarding",
    );

    const card = mounted.findByAttr("data-home-onboarding", "true");
    assert.ok(card, "the onboarding card must render");
    assert.ok(mounted.findByAttr("data-home-view", "true"), "the Home stage stays mounted");

    const title = mounted.findByAttr("data-home-onboarding-title", "true");
    assert.ok(title);
    assert.match(mounted.textContent(title), /Set up Acme Payments/u);

    assert.deepEqual(rpc.previewCalls, [{ workspacePath: SCOPE.workspacePath }]);
    mounted.unmount();
  });

  it("summarizes discovered sources as human chips with zero raw globs, paths, or byte counts", async () => {
    const mounted = await mountHome();
    await advanceToStep2(mounted);

    // One chip per discovered kind plus the recent-commit chip (`D011`).
    for (const [kind, count] of [
      ["readme", "1"],
      ["doc", "2"],
      ["manifest", "1"],
      ["commits", "2"],
    ] as const) {
      const chip = mounted.findByAttr("data-home-onboarding-source", kind);
      assert.ok(chip, `expected a discovered-source chip for ${kind}`);
      assert.equal(
        chip.props["data-home-onboarding-source-count"],
        count,
        `chip ${kind} must show its human count`,
      );
    }

    const body = mounted.textContent();
    assert.ok(!body.includes("docs/architecture.md"), "no raw source paths on the card");
    assert.ok(!body.includes("README.md"), "no raw source paths on the card");
    assert.ok(!body.includes("**/*.md"), "no raw glob clutter on the card");
    assert.ok(!body.includes("7680"), "no raw byte counts on the card");
    assert.ok(!body.includes("4096"), "no raw byte counts on the card");
    mounted.unmount();
  });

  it("discloses the exact active AI model before any token is spent", async () => {
    const mounted = await mountHome();
    await advanceToStep2(mounted);
    const disclosure = mounted.findByAttr("data-home-onboarding-model", "model");
    assert.ok(disclosure, "a live model route must render the model disclosure");
    assert.match(mounted.textContent(disclosure), /DeepSeek Chat/u);
    mounted.unmount();
  });

  it("honours the plain-English offline template notice when no LLM route is active", async () => {
    const mounted = await mountHome({
      rpc: makeRpc({ preview: makePreview({ aiSettings: OFFLINE_AI_SETTINGS }) }),
    });
    await advanceToStep2(mounted);
    const disclosure = mounted.findByAttr("data-home-onboarding-model", "offline");
    assert.ok(disclosure, "an inactive route must render the offline template notice");
    assert.match(
      mounted.textContent(disclosure),
      /built-in starter template offline/u,
    );
    assert.ok(
      !/deterministic offline template|tokens/iu.test(mounted.textContent(disclosure)),
      "offline notice must stay free of technical jargon",
    );
    mounted.unmount();
  });

  it("localizes the onboarding card in Chinese", async () => {
    const mounted = await mountHome({ locale: "zh" });
    const title = mounted.findByAttr("data-home-onboarding-title", "true");
    assert.ok(title);
    assert.match(mounted.textContent(title), /设置 Acme Payments/u);

    await advanceToStep2(mounted);
    const starter = mounted.findByAttr("data-home-onboarding-action", "starter-pack");
    assert.ok(starter);
    assert.match(mounted.textContent(starter), /设置并起草初始文档/u);

    const emptyVault = mounted.findByAttr("data-home-onboarding-action", "empty-vault");
    assert.ok(emptyVault);
    assert.match(mounted.textContent(emptyVault), /改为从空白开始/u);
    mounted.unmount();
  });

  it("runs the starter pack with the selected planner choice and hands staged proposals back to the shell", async () => {
    const rpc = makeRpc();
    const completions: OnboardingRunResult[] = [];
    const mounted = await mountHome({
      rpc,
      onOnboardingCompleted: (result: OnboardingRunResult) => {
        completions.push(result);
      },
    });
    await advanceToStep2(mounted);

    const starter = mounted.findByAttr("data-home-onboarding-action", "starter-pack");
    assert.ok(starter);
    starter.props.onClick();
    await settle(mounted);

    assert.deepEqual(rpc.runCalls, [
      {
        mode: "starter-pack",
        storageMode: "managed-separate",
        workspacePath: SCOPE.workspacePath,
        projectName: "Acme Payments",
        starterModelId: "deepseek-chat",
        planning: { mode: "knowledge-only", adapter: "none" },
      },
    ]);
    assert.equal(completions.length, 1);
    assert.equal(completions[0]?.mode, "starter-pack");
    assert.equal(completions[0]?.stagedProposals.length, 1);
    assert.equal(completions[0]?.usedLlm, true);
    mounted.unmount();
  });

  it("runs the empty knowledge base option and hands an empty staging result to the shell", async () => {
    const rpc = makeRpc();
    const completions: OnboardingRunResult[] = [];
    const mounted = await mountHome({
      rpc,
      onOnboardingCompleted: async (result: OnboardingRunResult) => {
        completions.push(result);
      },
    });
    await advanceToStep2(mounted);

    const emptyVault = mounted.findByAttr("data-home-onboarding-action", "empty-vault");
    assert.ok(emptyVault);
    emptyVault.props.onClick();
    await settle(mounted);

    assert.deepEqual(rpc.runCalls, [
      {
        mode: "empty-vault",
        storageMode: "managed-separate",
        workspacePath: SCOPE.workspacePath,
        projectName: "Acme Payments",
        planning: { mode: "knowledge-only", adapter: "none" },
      },
    ]);
    assert.equal(completions.length, 1);
    assert.equal(completions[0]?.mode, "empty-vault");
    assert.deepEqual(completions[0]?.stagedProposals, []);
    assert.equal(completions[0]?.usedLlm, false);
    mounted.unmount();
  });

  it("retries a failed preview scan instead of dead-ending the setup card", async () => {
    const rpc = makeRpc({ previewFailures: 1 });
    const mounted = await mountHome({ rpc });

    assert.ok(mounted.findByAttr("data-home-onboarding-state", "error"));
    assert.equal(mounted.findByAttr("data-home-onboarding-sources", "true"), null);

    const retry = mounted.findByAttr("data-home-onboarding-action", "retry-preview");
    assert.ok(retry, "a failed preview must offer a retry");
    retry.props.onClick();
    await settle(mounted);

    assert.equal(rpc.previewCalls.length, 2, "retry must re-run onboarding.preview");
    await advanceToStep2(mounted);
    assert.ok(
      mounted.findByAttr("data-home-onboarding-sources", "true"),
      "the retry must restore the discovered-sources summary",
    );
    assert.equal(mounted.findByAttr("data-home-onboarding-state", "error"), null);
    mounted.unmount();
  });

  it("keeps the setup card and reports when a run fails", async () => {
    const completions: OnboardingRunResult[] = [];
    const mounted = await mountHome({
      rpc: makeRpc({
        run: async () => {
          throw new Error("host exploded");
        },
      }),
      onOnboardingCompleted: (result: OnboardingRunResult) => {
        completions.push(result);
      },
    });
    await advanceToStep2(mounted);

    const starter = mounted.findByAttr("data-home-onboarding-action", "starter-pack");
    assert.ok(starter);
    starter.props.onClick();
    await settle(mounted);

    assert.ok(mounted.findByAttr("data-home-onboarding-error", "true"));
    assert.equal(completions.length, 0, "a failed run must never report completion");
    assert.ok(
      mounted.findByAttr("data-home-onboarding", "true"),
      "the owner stays on the setup card after a failure",
    );
    mounted.unmount();
  });

  it("switches from the setup card to the document stage when the folder becomes initialized", async () => {
    const rpc = makeRpc();
    const mounted = await mountHome({ rpc });
    assert.ok(mounted.findByAttr("data-home-onboarding", "true"));
    assert.equal(rpc.getNodeCalls.length, 0);

    mounted.rerender(baseProps({ rpc, workspaceInitialized: true }));
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-home-onboarding", "true"),
      null,
      "an initialized folder retires the setup card",
    );
    assert.ok(mounted.findByAttr("data-home-prose", "true"));
    assert.equal(rpc.getNodeCalls.length, 1, "the initialized folder fetches wiki/home.md");
    mounted.unmount();
  });

  it("presents explicit two-mode storage choice on brand-new folders without silent auto-init (`D018`, `D022`)", async () => {
    const rpc = makeRpc({
      preview: makePreview({
        sources: [],
        recentCommitSubjects: [],
        totalScannedBytes: 0,
        hasExistingProjectSignals: false,
        recommendedMode: "empty-vault",
      }),
    });
    const completions: OnboardingRunResult[] = [];
    const mounted = await mountHome({
      rpc,
      onOnboardingCompleted: (result: OnboardingRunResult) => {
        completions.push(result);
      },
    });
    await settle(mounted);

    assert.equal(
      rpc.runCalls.length,
      0,
      "D022 forbids silent empty-folder auto-initialization before explicit storage choice",
    );
    assert.ok(mounted.findByAttr("data-onboarding-storage-group", "true"));
    assert.equal(
      mounted.findByAttr("data-home-onboarding-action", "starter-pack"),
      null,
      "brand-new folders must never make Generate starter knowledge base the primary CTA",
    );
    assert.ok(
      !mounted.textContent().includes("This folder already holds real work"),
      "brand-new folders must never show existing-project copy",
    );

    const createBtn = mounted.findByAttr("data-home-onboarding-action", "empty-vault");
    assert.ok(createBtn);
    createBtn.props.onClick();
    await settle(mounted);

    assert.deepEqual(rpc.runCalls, [
      {
        mode: "empty-vault",
        storageMode: "managed-separate",
        workspacePath: SCOPE.workspacePath,
        projectName: "Acme Payments",
      },
    ]);
    assert.equal(completions.length, 1);
    assert.equal(completions[0]?.mode, "empty-vault");
    mounted.unmount();
  });

  it("shows plain-English copy, collapsed task tracker by default, and passes planner choice into onboarding (`D016`, `D022`)", async () => {
    const rpc = makeRpc({
      preview: makePreview({
        hasExistingProjectSignals: true,
        recommendedMode: "starter-pack",
      }),
    });
    const mounted = await mountHome({ rpc });
    await advanceToStep2(mounted);

    const fullText = mounted.textContent();
    for (const banned of [
      "Recent commits",
      "Manifests",
      "canonical",
      "deterministic offline template",
      "tokens",
      "This folder already holds real work",
    ]) {
      assert.ok(
        !fullText.toLowerCase().includes(banned.toLowerCase()),
        `existing-project onboarding card must not contain banned jargon "${banned}"`,
      );
    }

    assert.ok(mounted.findByAttr("data-home-onboarding-planner", "true"));
    const plannerToggle = mounted.findByAttr("data-home-onboarding-planner-toggle", "true");
    assert.ok(plannerToggle);
    assert.equal(plannerToggle.props["aria-expanded"], "false");
    plannerToggle.props.onClick();
    await settle(mounted);

    // Switch planner choice to Connected task tracker -> GitHub Issues via CustomDropdown.
    const connectBtn = mounted.findByAttr("data-home-onboarding-planner-mode", "external-tracker");
    assert.ok(connectBtn);
    connectBtn.props.onClick();
    await settle(mounted);

    const presetDropdown = mounted.findByAttr(
      "data-testid",
      "onboarding-planner-preset-dropdown",
    );
    assert.ok(presetDropdown);
    const trigger = mounted
      .findAll((el) => el.props["data-ww-dropdown-trigger"] === "true")
      .at(-1);
    assert.ok(trigger);
    trigger.props.onClick();
    await settle(mounted);
    const githubOption = mounted.findByAttr("data-ww-dropdown-option", "github-issues");
    assert.ok(githubOption);
    githubOption.props.onClick();
    await settle(mounted);

    const starter = mounted.findByAttr("data-home-onboarding-action", "starter-pack");
    assert.ok(starter);
    starter.props.onClick();
    await settle(mounted);

    assert.equal(rpc.runCalls.length, 1);
    assert.equal(rpc.runCalls[0]?.mode, "starter-pack");
    assert.equal(rpc.runCalls[0]?.storageMode, "managed-separate");
    assert.equal(rpc.runCalls[0]?.planning?.mode, "external-tracker");
    assert.equal(rpc.runCalls[0]?.planning?.preset, "github-issues");
    assert.equal(rpc.runCalls[0]?.planning?.trackerLabel, "GitHub Issues");
    mounted.unmount();
  });

  it("renders calm empty Home with optional Connect a short-term planner and How WikiWiz works links (`D016`, `WOS-117`)", async () => {
    const rpc = {
      ...makeRpc(),
      async getNode() {
        return {
          node: null,
          digest: null,
          outboundEdges: [],
          inboundEdges: [],
          inboundWikilinks: [],
          governanceZone: null,
        };
      },
    };
    let openedPlanner = 0;
    let openedHelp = 0;
    const mounted = await mountHome({
      rpc,
      workspaceInitialized: true,
      catalogItems: [],
      catalogIndex: new Map(),
      onOpenPlannerSettings: () => {
        openedPlanner += 1;
      },
      onOpenHelp: () => {
        openedHelp += 1;
      },
    });

    assert.ok(mounted.findByAttr("data-home-state", "empty"));
    assert.equal(
      mounted.findByAttr("data-home-onboarding", "true"),
      null,
      "initialized empty Home must never prompt for an existing-project import",
    );
    assert.match(mounted.textContent(), /Your knowledge base is ready/u);

    const plannerLink = mounted.findByAttr("data-home-action", "open-planner");
    assert.ok(plannerLink);
    assert.match(mounted.textContent(plannerLink), /Connect a short-term planner/u);
    plannerLink.props.onClick();
    assert.equal(openedPlanner, 1);

    const helpLink = mounted.findByAttr("data-home-action", "open-help");
    assert.ok(helpLink);
    assert.match(mounted.textContent(helpLink), /How WikiWiz works/u);
    helpLink.props.onClick();
    assert.equal(openedHelp, 1);

    mounted.unmount();
  });
});
