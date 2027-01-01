/**
 * Sprint 21 `WOS-226` UI parity tests:
 * 1. `InlineDocumentProposals` forwards `onDraftCombined` (`✦ Draft combined`) and omits it when unavailable.
 * 2. `HelpMenuPopover` renders distinct honest footer statuses for `update-available`, `offline`,
 *    `disabled`, `error`, and `up-to-date` in both `en` and `zh` (zero em dashes).
 * 3. Contract C Sweeper `run-sweeper` 1-click chat handoff across all 4 Plane A modes:
 *    - `direct-chat` (`dispatched: true`): calls `ai.handoffAction`, NOT `metabolism.runNow`, no clipboard write,
 *      footer shows `Sent to chat` (`data-sweeper-handoff-status="sent"`), zero top `statusNotice`.
 *    - `clipboard-prompt` and `direct-chat` fallback (`dispatched: false` / `clipboard-fallback`):
 *      copies `copyablePrompt` once, footer shows `Prompt copied` (`data-sweeper-handoff-status="copied"`),
 *      zero duplicate top `statusNotice` banner; copy failure sets `data-harvester-state="error"`.
 *    - `direct`, `host-agent`, `rules-only`: call `metabolism.runNow` directly, never `ai.handoffAction`.
 *    - `WikiWebShell` Sweeper clipboard-fallback shows zero duplicate top `statusNotice` banner.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type {
  AiGlobalSettings,
  AiHandoffActionParams,
  AiHandoffActionResult,
  AppCheckUpdateResult,
  InboxProposalItem,
  MetabolismRunNowResult,
  TelemetryCatchUpResult,
  WikiWebActiveScope,
  WikiWizRpcClient,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizTranslateParams,
  WorkspaceStatusResult,
  WorkspaceSummary,
} from "../src/contracts.js";
import { HelpMenuPopover, WIKIWIZ_UI_VERSION } from "../src/design-system/help-menu.js";
import { createWikiWizRpcClient } from "../src/rpc-client.js";
import { enMessages, zhMessages } from "../src/shell/locales.js";
import { WikiWebShell } from "../src/shell/WikiWebShell.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { WikiWizSpine } from "../src/views/catchup/spine.js";
import { InlineDocumentProposals } from "../src/views/inbox/inline-hunks.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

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

function makeUpdateResult(status: AppCheckUpdateResult["status"]): AppCheckUpdateResult {
  return {
    status,
    currentVersion: WIKIWIZ_UI_VERSION,
    latestVersion: status === "update-available" ? "1.2.0" : WIKIWIZ_UI_VERSION,
    updateAvailable: status === "update-available",
    checkedAtIso: "2026-12-29T12:00:00.000Z",
    fromCache: true,
    updateCheckEnabled: status !== "disabled",
    optOutEnvVar: null,
    upgradeHint: status === "update-available" ? "Update available" : "",
    upgradeCommand: null,
    releaseUrl: "https://github.com/wizmodget/wikiwiz/releases",
  };
}

function makeGlobalAi(planeA: AiGlobalSettings["capabilities"]["planeA"]): AiGlobalSettings {
  return {
    source: planeA === "rules-only" ? "off" : "host-builtin",
    autoReviewFinishedChats: false,
    modelId: null,
    provider: "anthropic",
    credential: {
      hasApiKey: false,
      storageKind: "none",
      keyHint: null,
    },
    capabilities: {
      planeA,
      planeB: "rules-only",
      hostBuiltinAvailable: false,
      supportsInlineAsk: false,
      supportsInlineSimplify: false,
      reason: "Test fixture",
    },
  };
}

function makeWorkspaceSummary(
  workspacePath = "/Users/test/Projects/demo",
  name = "Demo Project",
): WorkspaceSummary {
  return {
    workspaceId: "demo",
    name,
    role: "product-workspace",
    workspacePath,
    canonicalRef: "refs/heads/main",
    commitSha: "abc1234",
    inheritedCommitSha: null,
    nodeCount: 3,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
  };
}

function makeScope(
  workspacePath = "/Users/test/Projects/demo",
  name = "Demo Project",
): WikiWebActiveScope {
  return {
    mode: "workspace",
    workspacePath,
    workspaceSummary: makeWorkspaceSummary(workspacePath, name),
  };
}

function makeCatchUpData(): TelemetryCatchUpResult {
  return {
    workspaceId: "demo",
    pendingProposals: [],
    pendingTargetNodeIds: [],
    blindSpotClusters: [],
    unresolvedMissCount: 0,
    recentCertifications: [],
    recentReviewEvents: [],
    latestHarvesterRun: null,
    latestMetabolismRun: null,
    harvesterSchedule: {
      cronExpression: null,
      localScheduleLabel: "Manual",
      enabled: false,
      nextRunIso: null,
    },
  } as unknown as TelemetryCatchUpResult;
}

function makeStaleProposalItem(): InboxProposalItem {
  return {
    proposal: {
      proposalId: "prop-stale-1",
      fingerprintSha256: "fp-stale-1",
      targetNodeId: "spec-auth",
      targetRelativePath: "wiki/specs/spec-auth.md",
      operation: "patch-node",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      status: "pending",
      baseContentSha256: "sha-old",
      proposedMarkdown: [
        "---",
        "id: spec-auth",
        "title: Auth flow",
        "type: spec",
        "status: active-truth",
        "---",
        "",
        "Proposed auth rule update.",
      ].join("\n"),
      structuredPatch: null,
      rationale: "Refresh auth rule",
      scopes: ["domain:auth"],
      provenanceRefs: [],
      supersedesNodeId: null,
    } as unknown as InboxProposalItem["proposal"],
    currentTargetNode: {
      id: "spec-auth",
      title: "Auth flow",
      type: "spec",
      status: "active-truth",
      owners: [],
      scopes: ["domain:auth"],
      invariants: {},
      relativePath: "wiki/specs/spec-auth.md",
      contentSha256: "sha-new",
      rawMarkdown: [
        "---",
        "id: spec-auth",
        "title: Auth flow",
        "type: spec",
        "status: active-truth",
        "---",
        "",
        "Current auth rule on main.",
      ].join("\n"),
    },
    baseFreshness: "stale-base",
    currentHeadSha256: "sha-new",
  } as unknown as InboxProposalItem;
}

function makeSweepResult(): MetabolismRunNowResult {
  return {
    dryRun: false,
    run: {
      runId: "run-1",
      workspaceId: "demo",
      cadence: "manual",
      modelTier: "economy",
      status: "succeeded",
      windowSince: null,
      windowUntil: "2026-12-29T12:00:01.000Z",
      sourceCommitSha: "abc1234",
      sessionsScanned: 2,
      commitsScanned: 0,
      receiptsScanned: 0,
      proposalsSubmitted: 0,
      proposalsCoalesced: 0,
      findingsQuarantined: 0,
      summaryJson: {},
      errorMessage: null,
      startedAt: "2026-12-29T12:00:00.000Z",
      finishedAt: "2026-12-29T12:00:01.000Z",
    },
    stagedProposals: [],
    statusLine: "Up to date",
    llmAvailable: true,
  } as unknown as MetabolismRunNowResult;
}

function makeRpc(
  handler: <M extends WikiWizRpcMethod>(
    req: WikiWizRpcRequest<M>,
  ) => Promise<unknown>,
) {
  return createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(
        req: WikiWizRpcRequest<M>,
      ): Promise<WikiWizRpcResponse<M>> {
        const result = await handler(req);
        return {
          id: req.id,
          ok: true,
          result,
        } as unknown as WikiWizRpcResponse<M>;
      },
    },
  });
}

async function flushAsyncTicks(count = 5): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

test("WOS-226: InlineDocumentProposals forwards onDraftCombined when provided and omits when unavailable", () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    const rpc = makeRpc(async () => {
      throw new Error("unexpected rpc call");
    });
    const staleItem = makeStaleProposalItem();
    const received: InboxProposalItem[] = [];

    root.render(
      <InlineDocumentProposals
        rpc={rpc}
        scope={makeScope()}
        targetNodeId="spec-auth"
        initialProposals={[staleItem]}
        locale="en"
        t={makeTranslator(enMessages)}
        onDraftCombined={(item) => {
          received.push(item);
        }}
      />,
    );
    flushPendingWork();

    const btn = container.querySelector('[data-action="inline-draft-combined"]') as FakeElement | null;
    assert.ok(btn, "expected Combine in chat button inside InlineDocumentProposals");
    assert.match(btn.textContent, /Combine in chat/u);
    btn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.equal(received.length, 1);
    assert.equal(received[0]?.proposal.proposalId, "prop-stale-1");

    // Without onDraftCombined, the button is omitted
    root.render(
      <InlineDocumentProposals
        rpc={rpc}
        scope={makeScope()}
        targetNodeId="spec-auth"
        initialProposals={[staleItem]}
        locale="en"
        t={makeTranslator(enMessages)}
      />,
    );
    flushPendingWork();

    assert.equal(
      container.querySelector('[data-action="inline-draft-combined"]'),
      null,
      "Draft combined button must be omitted when onDraftCombined is undefined",
    );
    root.unmount();
  } finally {
    env.restore();
  }
});

test("WOS-226: HelpMenuPopover renders honest distinct footer status for all states in en and zh", () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const cases: Array<{
      status: AppCheckUpdateResult["status"];
      en: string;
      zh: string;
    }> = [
      { status: "update-available", en: "Update available: v1.2.0 →", zh: "发现新版本：v1.2.0 →" },
      { status: "offline", en: `v${WIKIWIZ_UI_VERSION} · Offline`, zh: `v${WIKIWIZ_UI_VERSION} · 离线` },
      {
        status: "disabled",
        en: `v${WIKIWIZ_UI_VERSION} · Automatic checks off`,
        zh: `v${WIKIWIZ_UI_VERSION} · 自动检查已关闭`,
      },
      {
        status: "error",
        en: `v${WIKIWIZ_UI_VERSION} · Check failed`,
        zh: `v${WIKIWIZ_UI_VERSION} · 检查失败`,
      },
      {
        status: "up-to-date",
        en: `v${WIKIWIZ_UI_VERSION} · Up to date`,
        zh: `v${WIKIWIZ_UI_VERSION} · 已是最新`,
      },
    ];

    for (const c of cases) {
      root.render(
        <HelpMenuPopover
          open={true}
          locale="en"
          t={makeTranslator(enMessages)}
          updateResult={makeUpdateResult(c.status)}
          onClose={() => {}}
        />,
      );
      flushPendingWork();
      const footerEn = container.querySelector('[data-wikiwiz-help-footer="true"]')?.textContent ?? "";
      assert.equal(footerEn.includes(c.en), true, `en ${c.status}: expected "${c.en}" in "${footerEn}"`);
      assert.equal(footerEn.includes("—"), false, `en ${c.status}: must contain zero em dashes`);
      if (c.status !== "up-to-date") {
        assert.equal(footerEn.includes("Up to date"), false, `en ${c.status}: must not falsely claim Up to date`);
      }

      root.render(
        <HelpMenuPopover
          open={true}
          locale="zh"
          t={makeTranslator(zhMessages)}
          updateResult={makeUpdateResult(c.status)}
          onClose={() => {}}
        />,
      );
      flushPendingWork();
      const footerZh = container.querySelector('[data-wikiwiz-help-footer="true"]')?.textContent ?? "";
      assert.equal(footerZh.includes(c.zh), true, `zh ${c.status}: expected "${c.zh}" in "${footerZh}"`);
      assert.equal(footerZh.includes("—"), false, `zh ${c.status}: must contain zero em dashes`);
      if (c.status !== "up-to-date") {
        assert.equal(footerZh.includes("已是最新"), false, `zh ${c.status}: must not falsely claim 已是最新`);
      }
    }

    root.unmount();
  } finally {
    env.restore();
  }
});

test("WOS-226 Contract C: Sweeper Run dispatches direct-chat handoff without metabolism.runNow or clipboard write", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const handoffCalls: AiHandoffActionParams[] = [];
    let runNowCalls = 0;
    const copied: string[] = [];

    const rpc = makeRpc(async (req) => {
      if (req.method === "metabolism.runNow") {
        runNowCalls += 1;
        return makeSweepResult() as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      if (req.method === "ai.handoffAction") {
        handoffCalls.push(req.params as unknown as AiHandoffActionParams);
        return {
          dispatched: true,
          plane: "coding-agent-handoff",
          mode: "chat-message",
          message: "Sent",
        } satisfies AiHandoffActionResult as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      throw new Error(`unexpected ${req.method}`);
    });

    root.render(
      <WikiWizSpine
        rpc={rpc}
        scope={makeScope("/Users/test/Projects/demo", "Demo Project")}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={[]}
        catchUpData={makeCatchUpData()}
        globalAiSettings={makeGlobalAi("coding-agent-handoff")}
        codingAgentHandoffMode="direct-chat"
        copyText={(text) => {
          copied.push(text);
          return true;
        }}
        locale="en"
        t={makeTranslator(enMessages)}
      />,
    );
    flushPendingWork();

    const runBtn = container.querySelector('[data-spine-action="run-harvester"]') as FakeElement;
    assert.ok(runBtn);
    runBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsyncTicks();

    assert.equal(handoffCalls.length, 1);
    assert.equal(handoffCalls[0]?.action, "run-sweeper");
    assert.equal(handoffCalls[0]?.skillName, "wikiwiz-sweep");
    assert.equal(handoffCalls[0]?.target, "new");
    assert.equal(handoffCalls[0]?.workspacePath, "/Users/test/Projects/demo");
    assert.match(handoffCalls[0]?.prompt ?? "", /^\/wikiwiz-sweep\n/u);
    assert.equal(runNowCalls, 0, "direct-chat handoff must NOT call metabolism.runNow");
    assert.equal(copied.length, 0, "direct-chat handoff must NOT touch clipboard");

    const footer = container.querySelector('[data-spine-sweeper="true"]') as FakeElement;
    assert.equal(footer.getAttribute("data-sweeper-handoff-status"), "sent");
    assert.match(footer.textContent, /Sent to chat/u);
    assert.equal(runBtn.getAttribute("disabled"), null, "Run button stays enabled after handoff");

    // Switching workspace resets handoff status
    root.render(
      <WikiWizSpine
        rpc={rpc}
        scope={makeScope("/Users/test/Projects/other", "Other Project")}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={[]}
        catchUpData={makeCatchUpData()}
        globalAiSettings={makeGlobalAi("coding-agent-handoff")}
        codingAgentHandoffMode="direct-chat"
        copyText={(text) => {
          copied.push(text);
          return true;
        }}
        locale="en"
        t={makeTranslator(enMessages)}
      />,
    );
    flushPendingWork();
    assert.equal(footer.getAttribute("data-sweeper-handoff-status"), null);

    root.unmount();
  } finally {
    env.restore();
  }
});

test("WOS-226 Contract C: clipboard-prompt & direct-chat fallback copy once and show Prompt copied", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    for (const mode of ["clipboard-prompt", "direct-chat"] as const) {
      const copied: string[] = [];
      let handoffCalls = 0;
      const expectedPrompt = `/wikiwiz-sweep\nCustom prompt for ${mode}`;
      const rpc = makeRpc(async (req) => {
        if (req.method === "ai.handoffAction") {
          handoffCalls += 1;
          return {
            dispatched: false,
            plane: "coding-agent-handoff",
            mode: "clipboard-fallback",
            message: "Copied",
            copyablePrompt: expectedPrompt,
          } satisfies AiHandoffActionResult as unknown as WikiWizRpcResponse<typeof req.method>;
        }
        throw new Error(`unexpected ${req.method}`);
      });

      root.render(
        <WikiWizSpine
          rpc={rpc}
          scope={makeScope()}
          activeTarget={{ kind: "primer" }}
          onSelectTarget={() => {}}
          onOpenCmdk={() => {}}
          catalogItems={[]}
          catchUpData={makeCatchUpData()}
          globalAiSettings={makeGlobalAi("coding-agent-handoff")}
          codingAgentHandoffMode={mode}
          copyText={(text) => {
            copied.push(text);
            return true;
          }}
          locale={mode === "clipboard-prompt" ? "en" : "zh"}
          t={makeTranslator(mode === "clipboard-prompt" ? enMessages : zhMessages)}
        />,
      );
      flushPendingWork();

      const runBtn = container.querySelector('[data-spine-action="run-harvester"]') as FakeElement;
      runBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
      await flushAsyncTicks();

      assert.equal(handoffCalls, 1);
      assert.deepEqual(copied, [expectedPrompt]);
      const footer = container.querySelector('[data-spine-sweeper="true"]') as FakeElement;
      assert.equal(footer.getAttribute("data-sweeper-handoff-status"), "copied");
      assert.match(footer.textContent, mode === "clipboard-prompt" ? /Prompt copied/u : /已复制提示词/u);
    }

    // Copy failure sets harvesterState = "error"
    const failingRpc = makeRpc(async (req) => {
      if (req.method === "ai.handoffAction") {
        return {
          dispatched: false,
          plane: "coding-agent-handoff",
          mode: "clipboard-fallback",
          message: "Fallback",
          copyablePrompt: "/wikiwiz-sweep\nfail",
        } satisfies AiHandoffActionResult as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      throw new Error(`unexpected ${req.method}`);
    });
    root.render(
      <WikiWizSpine
        rpc={failingRpc}
        scope={makeScope()}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={[]}
        catchUpData={makeCatchUpData()}
        globalAiSettings={makeGlobalAi("coding-agent-handoff")}
        codingAgentHandoffMode="clipboard-prompt"
        copyText={() => false}
        locale="en"
        t={makeTranslator(enMessages)}
      />,
    );
    flushPendingWork();
    (container.querySelector('[data-spine-action="run-harvester"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsyncTicks();
    const failFooter = container.querySelector('[data-spine-sweeper="true"]') as FakeElement;
    assert.equal(failFooter.getAttribute("data-harvester-state"), "error");

    root.unmount();
  } finally {
    env.restore();
  }
});

test("WOS-226 Contract C: direct, host-agent, and rules-only call metabolism.runNow directly", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    for (const planeA of ["direct", "host-agent", "rules-only"] as const) {
      let runNowCalls = 0;
      let handoffCalls = 0;
      const rpc = makeRpc(async (req) => {
        if (req.method === "metabolism.runNow") {
          runNowCalls += 1;
          return makeSweepResult() as unknown as WikiWizRpcResponse<typeof req.method>;
        }
        if (req.method === "ai.handoffAction") {
          handoffCalls += 1;
          throw new Error("ai.handoffAction must not be called");
        }
        throw new Error(`unexpected ${req.method}`);
      });

      root.render(
        <WikiWizSpine
          rpc={rpc}
          scope={makeScope()}
          activeTarget={{ kind: "primer" }}
          onSelectTarget={() => {}}
          onOpenCmdk={() => {}}
          catalogItems={[]}
          catchUpData={makeCatchUpData()}
          globalAiSettings={makeGlobalAi(planeA)}
          locale="en"
          t={makeTranslator(enMessages)}
        />,
      );
      flushPendingWork();

      (container.querySelector('[data-spine-action="run-harvester"]') as FakeElement).dispatchEvent(
        new FakeEvent("click", { bubbles: true }),
      );
      await flushAsyncTicks();

      assert.equal(runNowCalls, 1, `planeA=${planeA} must call metabolism.runNow`);
      assert.equal(handoffCalls, 0, `planeA=${planeA} must never call ai.handoffAction`);
    }

    root.unmount();
  } finally {
    env.restore();
  }
});

test("WOS-226 Contract C: WikiWebShell Sweeper clipboard-fallback shows zero duplicate statusNotice banner", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    const copied: string[] = [];
    const handoffCalls: AiHandoffActionParams[] = [];

    const rpc = makeRpc(async (req) => {
      if (req.method === "workspace.status") {
        return {
          activeScopeMode: "workspace",
          initialized: true,
          currentWorkspace: makeWorkspaceSummary(),
          availableWorkspaces: [],
          silos: [],
          collections: [],
        } satisfies WorkspaceStatusResult as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      if (req.method === "ai.getGlobalSettings") {
        return makeGlobalAi("coding-agent-handoff") as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      if (req.method === "nodes.list") {
        return { items: [], total: 0 } as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      if (req.method === "telemetry.catchUp") {
        return makeCatchUpData() as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      if (req.method === "proposals.getRevision") {
        return { revision: 1, pendingCount: 0 } as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      if (req.method === "ai.handoffAction") {
        handoffCalls.push(req.params as unknown as AiHandoffActionParams);
        return {
          dispatched: false,
          plane: "coding-agent-handoff",
          mode: "clipboard-fallback",
          message: "Copied prompt",
          copyablePrompt: "/wikiwiz-sweep\nShell test",
        } satisfies AiHandoffActionResult as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      return {} as unknown as WikiWizRpcResponse<typeof req.method>;
    });

    root.render(
      <WikiWebShell
        rpcClient={rpc}
        host={{
          locale: "en",
          supportsCodingAgentHandoff: true,
          codingAgentHandoffMode: "clipboard-prompt",
          preferHostCopyFirst: true,
          copyText: (text) => {
            copied.push(text);
            return true;
          },
        }}
      />,
    );
    try {
      await flushAsyncTicks(8);

      const runBtn = container.querySelector('[data-spine-action="run-harvester"]') as FakeElement | null;
      assert.ok(runBtn, "expected Sweeper Run button in WikiWebShell");
      runBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
      await flushAsyncTicks(8);

      assert.equal(handoffCalls.length, 1);
      assert.equal(handoffCalls[0]?.action, "run-sweeper");
      assert.deepEqual(copied, ["/wikiwiz-sweep\nShell test"]);
      assert.equal(
        container.querySelector('[data-wikiweb-status-banner="true"]'),
        null,
        "WikiWebShell must NOT render a duplicate top statusNotice banner on Sweeper clipboard-fallback",
      );
      const footer = container.querySelector('[data-spine-sweeper="true"]') as FakeElement;
      assert.equal(footer.getAttribute("data-sweeper-handoff-status"), "copied");
    } finally {
      root.unmount();
    }
  } finally {
    env.restore();
  }
});

test("WOS-227 Contract C DSH host parity: undefined codingAgentHandoffMode respects dispatched:true and falls back to rpc.copyText", async () => {
  const env = installFakeGlobals();
  try {
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    // Case 1: DSH host (`codingAgentHandoffMode` omitted) dispatches directly to chat -> "sent"
    const directRpc = makeRpc(async (req) => {
      if (req.method === "ai.handoffAction") {
        return {
          dispatched: true,
          plane: "coding-agent-handoff",
          mode: "chat-message",
          message: "Sent to chat",
          copyablePrompt: "/wikiwiz-sweep\nDSH direct",
        } satisfies AiHandoffActionResult as unknown as WikiWizRpcResponse<typeof req.method>;
      }
      throw new Error(`unexpected ${req.method}`);
    });
    root.render(
      <WikiWizSpine
        rpc={directRpc}
        scope={makeScope()}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={[]}
        catchUpData={makeCatchUpData()}
        globalAiSettings={makeGlobalAi("coding-agent-handoff")}
        locale="en"
        t={makeTranslator(enMessages)}
      />,
    );
    flushPendingWork();
    (container.querySelector('[data-spine-action="run-harvester"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsyncTicks();
    const directFooter = container.querySelector('[data-spine-sweeper="true"]') as FakeElement;
    assert.equal(directFooter.getAttribute("data-sweeper-handoff-status"), "sent");

    // Case 2: DSH host clipboard fallback without host.copyText delegates to rpc.copyText -> "copied"
    const rpcCopied: string[] = [];
    const fallbackRpc: WikiWizRpcClient = {
      ...makeRpc(async (req) => {
        if (req.method === "ai.handoffAction") {
          return {
            dispatched: false,
            plane: "coding-agent-handoff",
            mode: "clipboard-fallback",
            message: "Prompt copied",
            copyablePrompt: "/wikiwiz-sweep\nDSH fallback",
          } satisfies AiHandoffActionResult as unknown as WikiWizRpcResponse<typeof req.method>;
        }
        throw new Error(`unexpected ${req.method}`);
      }),
      async copyText(params) {
        rpcCopied.push(params.text);
        return { copied: true, method: "pbcopy" };
      },
    };
    root.render(
      <WikiWizSpine
        rpc={fallbackRpc}
        scope={makeScope("/Users/test/Projects/dsh-fallback", "DSH Fallback")}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={[]}
        catchUpData={makeCatchUpData()}
        globalAiSettings={makeGlobalAi("coding-agent-handoff")}
        locale="en"
        t={makeTranslator(enMessages)}
      />,
    );
    flushPendingWork();
    (container.querySelector('[data-spine-action="run-harvester"]') as FakeElement).dispatchEvent(
      new FakeEvent("click", { bubbles: true }),
    );
    await flushAsyncTicks();
    assert.deepEqual(rpcCopied, ["/wikiwiz-sweep\nDSH fallback"]);
    const fallbackFooter = container.querySelector('[data-spine-sweeper="true"]') as FakeElement;
    assert.equal(fallbackFooter.getAttribute("data-sweeper-handoff-status"), "copied");

    root.unmount();
  } finally {
    env.restore();
  }
});
