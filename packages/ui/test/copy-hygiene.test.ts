/**
 * Automated Plain-English Copy Hygiene & Locale Parity Guard (`D016`, `WOS-118`).
 *
 * Ensures every user-facing English UI locale dictionary and `human-labels.ts` output stays free
 * of Git/internal developer jargon, verifies `"GitHub Issues"` is preserved as a product label,
 * checks the Git-free Save UI strings in both `en` and `zh`, and asserts 100% key parity across
 * every paired `en`/`zh` dictionary.
 */

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";

import {
  WikiWizRpcClientError,
  type DeliveryState,
  type EpistemicStatus,
  type WikiWizRpcMethod,
  type WikiWizRpcMethodMap,
  type WikiWizRpcRequest,
  type WikiWizRpcResponse,
  type WikiWizSettingsTabId,
  type WorkspaceSummary,
} from "../src/contracts.js";
import {
  describeCertification,
  describeDelivery,
  HUMAN_CAUSAL_GROUPS,
  NODE_TYPE_HUMAN_LABELS,
  spineChapterForNodeType,
  WIKIWIZ_FLOW_COLUMNS,
  WIKIWIZ_SPINE_CHAPTERS,
} from "../src/design-system/human-labels.js";
import {
  HelpMenuPopover,
  SettingsModal,
  WorkspaceSwitcherControls,
} from "../src/design-system/index.js";
import { createWikiWizRpcClient } from "../src/rpc-client.js";
import { enMessages, zhMessages } from "../src/shell/locales.js";
import { mountWikiWebStyles } from "../src/shell/styles.js";
import { WikiWebShell } from "../src/shell/WikiWebShell.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { WikiWizSpine } from "../src/views/catchup/spine.js";
import { mountAtlasStyles } from "../src/views/atlas/styles.js";
import { ATLAS_TEXT, describeAtlasRpcError } from "../src/views/atlas/text.js";
import { cmdkEnMessages, cmdkZhMessages } from "../src/views/cmdk/locales.js";
import { inboxEnMessages, inboxZhMessages } from "../src/views/inbox/messages.js";
import { mountInboxStyles } from "../src/views/inbox/styles.js";
import { enLineageMessages, zhLineageMessages } from "../src/views/lineage/locales.js";
import { primerEnMessages, primerZhMessages } from "../src/views/primer/locales.js";
import { mountWysiwygStyles } from "../src/views/wysiwyg/styles.js";
import { WYSIWYG_TEXT } from "../src/views/wysiwyg/text.js";
import { asDocument, asNode, FakeEvent, installFakeGlobals } from "./helpers/fake-dom.js";

const BANNED_GIT_AND_INTERNAL_RE =
  /\b(git|commit|committing|committed|uncommitted|worktree|walled garden|life silo|all wizos|wizos-core)\b/i;

const BANNED_JARGON_RE = /\b(canonical|vault|L0|L1|L2)\b|stage a proposal/i;

const BANNED_CHROME_SWEEP_EN_RE =
  /organizational context|governed draft note|upstream roots and downstream dependents|UNIMPLEMENTED|No model route is active|8,192-character pruner|Tracked in Linear|Conciseness draft|Host RPC|Governance violation|Stale base content|Host engine offline|Host engine failure|Unknown host RPC|Unexpected host error|Daily Harvester|Weekly Gardener|\b(certify|certified|certifying|certification|ratify|ratified|decline|declined)\b/i;

const BANNED_CHROME_SWEEP_ZH_RE = /受治理的|UNIMPLEMENTED|模型路由|8,192\s*字符裁剪|每日采集器|每周园丁|核准/;

function flattenStringValues(
  dict: Readonly<Record<string, unknown>>,
  prefix = "",
): ReadonlyArray<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (const [key, value] of Object.entries(dict)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      entries.push([fullKey, value]);
    } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      entries.push(...flattenStringValues(value as Readonly<Record<string, unknown>>, fullKey));
    }
  }
  return entries;
}

function collectDictionaryViolations(
  name: string,
  dict: Readonly<Record<string, unknown>>,
  pattern: RegExp,
): string[] {
  const violations: string[] = [];
  for (const [key, value] of flattenStringValues(dict)) {
    const match = pattern.exec(value);
    if (match) {
      violations.push(`${name}.${key} matched "${match[0]}" in ${JSON.stringify(value)}`);
    }
  }
  return violations;
}

test("all user-facing English UI dictionaries contain zero banned Git/internal terms", () => {
  const dictionaries: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]> = [
    ["enMessages", enMessages],
    ["primerEnMessages", primerEnMessages],
    ["cmdkEnMessages", cmdkEnMessages],
    ["enLineageMessages", enLineageMessages],
    ["inboxEnMessages", inboxEnMessages],
    ["ATLAS_TEXT", ATLAS_TEXT],
    ["WYSIWYG_TEXT", WYSIWYG_TEXT],
  ];

  const violations: string[] = [];
  for (const [name, dict] of dictionaries) {
    violations.push(...collectDictionaryViolations(name, dict, BANNED_GIT_AND_INTERNAL_RE));
    violations.push(...collectDictionaryViolations(name, dict, BANNED_JARGON_RE));
  }

  assert.deepEqual(
    violations,
    [],
    `Found banned jargon in English UI dictionaries:\n${violations.join("\n")}`,
  );
});

test("human-labels.ts outputs contain zero banned Git/internal or jargon terms", () => {
  const statuses: readonly EpistemicStatus[] = [
    "ratified-decision",
    "active-truth",
    "hypothesis",
    "exploratory",
    "superseded",
    "archived",
  ];
  const deliveries: readonly DeliveryState[] = ["shipped", "in-progress", "planned", "retired"];

  const outputs: Array<readonly [string, string]> = [];
  for (const [type, label] of Object.entries(NODE_TYPE_HUMAN_LABELS)) {
    outputs.push([`NODE_TYPE_HUMAN_LABELS.${type}`, label]);
  }
  for (const status of statuses) {
    const desc = describeCertification(status);
    outputs.push([`describeCertification(${status}).label`, desc.label]);
    outputs.push([`describeCertification(${status}).description`, desc.description]);
  }
  for (const delivery of deliveries) {
    const desc = describeDelivery(delivery);
    if (desc) {
      outputs.push([`describeDelivery(${delivery}).label`, desc.label]);
      outputs.push([`describeDelivery(${delivery}).description`, desc.description]);
    }
  }
  for (const col of WIKIWIZ_FLOW_COLUMNS) {
    outputs.push([`WIKIWIZ_FLOW_COLUMNS.${col.id}.title`, col.title]);
    outputs.push([`WIKIWIZ_FLOW_COLUMNS.${col.id}.subtitle`, col.subtitle]);
  }
  for (const chapter of WIKIWIZ_SPINE_CHAPTERS) {
    outputs.push([`WIKIWIZ_SPINE_CHAPTERS.${chapter.id}.title`, chapter.title]);
    outputs.push([`WIKIWIZ_SPINE_CHAPTERS.${chapter.id}.subtitle`, chapter.subtitle]);
  }
  for (const group of HUMAN_CAUSAL_GROUPS) {
    outputs.push([`HUMAN_CAUSAL_GROUPS.${group.id}.title`, group.title]);
    outputs.push([`HUMAN_CAUSAL_GROUPS.${group.id}.subtitle`, group.subtitle]);
  }

  const violations: string[] = [];
  for (const [label, value] of outputs) {
    const gitMatch = BANNED_GIT_AND_INTERNAL_RE.exec(value);
    if (gitMatch) {
      violations.push(`${label} matched "${gitMatch[0]}" in ${JSON.stringify(value)}`);
    }
    const jargonMatch = BANNED_JARGON_RE.exec(value);
    if (jargonMatch) {
      violations.push(`${label} matched "${jargonMatch[0]}" in ${JSON.stringify(value)}`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found banned jargon in human-labels.ts:\n${violations.join("\n")}`,
  );
});

test("GitHub Issues preset label is preserved intact", () => {
  assert.equal(enMessages.plannerPresetGithub, "GitHub Issues");
  assert.equal(zhMessages.plannerPresetGithub, "GitHub Issues");
  assert.equal(primerEnMessages.onboardingPlannerPresetGithub, "GitHub Issues");
  assert.equal(primerZhMessages.onboardingPlannerPresetGithub, "GitHub Issues");
  assert.equal(BANNED_GIT_AND_INTERNAL_RE.test("GitHub Issues"), false);
});

test("all paired en and zh UI locale dictionaries maintain 100% key parity", () => {
  const pairs: ReadonlyArray<
    readonly [string, Readonly<Record<string, unknown>>, Readonly<Record<string, unknown>>]
  > = [
    ["shell/locales", enMessages, zhMessages],
    ["views/primer/locales", primerEnMessages, primerZhMessages],
    ["views/cmdk/locales", cmdkEnMessages, cmdkZhMessages],
    ["views/lineage/locales", enLineageMessages, zhLineageMessages],
    ["views/inbox/messages", inboxEnMessages, inboxZhMessages],
  ];

  for (const [name, enDict, zhDict] of pairs) {
    const enKeys = flattenStringValues(enDict)
      .map(([key]) => key)
      .sort();
    const zhKeys = flattenStringValues(zhDict)
      .map(([key]) => key)
      .sort();
    assert.deepEqual(zhKeys, enKeys, `${name}: zh keys must match en keys exactly`);
  }
});

test("WIKIWIZ_SPINE_CHAPTERS enforces reading priority order and Future direction routing (WOS-125)", () => {
  assert.deepEqual(
    WIKIWIZ_SPINE_CHAPTERS.map((chapter) => chapter.id),
    [
      "why-we-build",
      "live-systems",
      "decisions",
      "guardrails",
      "future-direction",
      "working-notes",
    ],
  );
  assert.deepEqual(
    WIKIWIZ_SPINE_CHAPTERS.map((chapter) => chapter.title),
    [
      "Foundations",
      "Live systems",
      "Decisions",
      "Guardrails",
      "Future direction",
      "Working notes",
    ],
  );
  assert.equal(spineChapterForNodeType("strategic-bet"), "future-direction");
  const futureDirection = WIKIWIZ_SPINE_CHAPTERS.find((c) => c.id === "future-direction");
  assert.equal(futureDirection?.hideWhenEmpty, true);
  assert.equal(enMessages.chapterWhyWeBuild, "Foundations");
  assert.equal(zhMessages.chapterWhyWeBuild, "核心基础");
  assert.equal(zhMessages.chapterLiveSystems, "运行系统");
  assert.equal(enMessages.chapterFutureDirection, "Future direction");
  assert.equal(zhMessages.chapterFutureDirection, "未来方向");
});

test("WOS-131 plain-English chrome sweep bans retired jargon across cmdk, atlas, inbox, typed-cards, and MCP boot splash", () => {
  const sweptEnDictionaries: ReadonlyArray<
    readonly [string, Readonly<Record<string, unknown>>]
  > = [
    ["cmdkEnMessages", cmdkEnMessages],
    ["inboxEnMessages", inboxEnMessages],
    ["ATLAS_TEXT", ATLAS_TEXT],
  ];
  const violations: string[] = [];
  for (const [name, dict] of sweptEnDictionaries) {
    violations.push(...collectDictionaryViolations(name, dict, BANNED_CHROME_SWEEP_EN_RE));
  }

  const sweptZhDictionaries: ReadonlyArray<
    readonly [string, Readonly<Record<string, unknown>>]
  > = [
    ["cmdkZhMessages", cmdkZhMessages],
    ["inboxZhMessages", inboxZhMessages],
  ];
  for (const [name, dict] of sweptZhDictionaries) {
    violations.push(...collectDictionaryViolations(name, dict, BANNED_CHROME_SWEEP_ZH_RE));
  }

  const rpcCodes = [
    "UNIMPLEMENTED",
    "NOT_FOUND",
    "GOVERNANCE_VIOLATION",
    "CONFLICT",
    "VALIDATION_ERROR",
    "BAD_REQUEST",
    "UNKNOWN_METHOD",
    "INTERNAL_ERROR",
  ] as const;
  const rpcMessages: Array<[string, string]> = rpcCodes.map((code) => [
    `describeAtlasRpcError(${code})`,
    describeAtlasRpcError(new WikiWizRpcClientError({ code, message: "detail" }, 500)),
  ]);
  rpcMessages.push(
    ["describeAtlasRpcError(Error)", describeAtlasRpcError(new Error("detail"))],
    ["describeAtlasRpcError(string)", describeAtlasRpcError("detail")],
  );
  for (const [label, msg] of rpcMessages) {
    const match = BANNED_CHROME_SWEEP_EN_RE.exec(msg);
    if (match) {
      violations.push(`${label} matched "${match[0]}" in ${JSON.stringify(msg)}`);
    }
  }

  // Verify GuardrailBanner source & MCP boot splash HTML stay free of retired jargon.
  // Compiled test runs from `packages/ui/dist/__tests__/test/copy-hygiene.test.js`.
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const pkgUiRoot = path.resolve(currentDir, "../../..");
  const typedCardsSource = fs.readFileSync(
    path.join(pkgUiRoot, "src/design-system/typed-cards.tsx"),
    "utf8",
  );
  assert.equal(
    /Operational landmine|Falsified approach|Phase-scoped non-goal/i.test(typedCardsSource),
    false,
    "typed-cards.tsx GuardrailBanner must retire legacy jargon labels",
  );
  assert.equal(typedCardsSource.includes("Known pitfall"), true);
  assert.equal(typedCardsSource.includes("Ruled-out approach"), true);
  assert.equal(typedCardsSource.includes("Out of scope for now"), true);

  const mcpHtmlSource = fs.readFileSync(
    path.resolve(pkgUiRoot, "../mcp/src/app-html.ts"),
    "utf8",
  );
  assert.equal(
    /organizational context/i.test(mcpHtmlSource),
    false,
    "packages/mcp/src/app-html.ts must not mention organizational context",
  );

  assert.deepEqual(
    violations,
    [],
    `Found retired WOS-131 UI chrome jargon:\n${violations.join("\n")}`,
  );
});

const BANNED_SHELL_COPY_EN_RE =
  /\b(git|commit|committing|committed|uncommitted|push|pushed|pushing|pull|pulled|pulling|branch|branches|branching|staging|worktree|worktrees|landmine|landmines|silo|silos|frontmatter)\b/i;

const BANNED_SHELL_COPY_ZH_RE = /\bgit\b|分支|推送|拉取|暂存|地雷|worktree|frontmatter/i;

function makeHygieneWorkspace(): WorkspaceSummary {
  return {
    workspaceId: "hygiene-app",
    name: "Hygiene App",
    role: "product-workspace",
    workspacePath: "/Users/test/Projects/hygiene-app",
    canonicalRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodeCount: 3,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
  };
}

function makeHygieneRpc() {
  const workspace = makeHygieneWorkspace();
  return createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(request: WikiWizRpcRequest<M>) {
        let result: unknown = {};
        switch (request.method) {
          case "workspace.status":
            result = {
              initialized: true,
              currentWorkspace: workspace,
              availableWorkspaces: [workspace],
              silos: [],
              collections: [],
              canSwitchScope: false,
              hasInheritedNodes: false,
              uncommittedWikiFiles: [],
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
          case "proposals.list":
            result = {
              items: [],
              countsByStatus: { pending: 0, accepted: 0, edited: 0, rejected: 0 },
            };
            break;
          case "storage.getStatus":
            result = {
              mode: "managed-separate",
              syncHealth: "synced",
              hasConflict: false,
            };
            break;
          case "approvals.getSettings":
            result = {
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
          case "ai.getGlobalSettings":
            result = {
              mode: "harness-native",
              sweepSchedule: "daily",
              credential: {
                storageKind: "none",
                hasApiKey: false,
              },
              capabilities: {
                planeA: "none",
                planeB: "none",
                hostBuiltinAvailable: false,
                supportsInlineAsk: false,
                supportsInlineSimplify: true,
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
          case "workspace.discoverOpenFolders":
            result = { folders: [], supportsNativePicker: false };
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
}

test("WOS-144 shell copy bans Git/internal jargon across enMessages and zhMessages", () => {
  const enViolations = collectDictionaryViolations(
    "enMessages",
    enMessages,
    BANNED_SHELL_COPY_EN_RE,
  );
  const zhViolations = collectDictionaryViolations(
    "zhMessages",
    zhMessages,
    BANNED_SHELL_COPY_ZH_RE,
  );

  assert.deepEqual(enViolations, [], `enMessages leaked jargon:\n${enViolations.join("\n")}`);
  assert.deepEqual(zhViolations, [], `zhMessages leaked jargon:\n${zhViolations.join("\n")}`);
  assert.equal(enMessages.plannerPresetGithub, "GitHub Issues");
  assert.equal(zhMessages.plannerPresetGithub, "GitHub Issues");
});

test("WOS-144 rendered Settings, sidebar, and shell surfaces contain zero native <select> elements and zero redundant middot summary footers", async () => {
  const env = installFakeGlobals();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    innerWidth: 1280,
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const rpc = makeHygieneRpc();
    const workspace = makeHygieneWorkspace();
    const t = (key: string): string => String(enMessages[key] ?? key);

    const tabs: readonly WikiWizSettingsTabId[] = [
      "connections",
      "storage",
      "approvals",
      "planner",
      "background-ai",
      "updates",
    ];

    for (const compact of [false, true]) {
      for (const tab of tabs) {
        const container = env.document.createElement("div");
        env.document.body.appendChild(container);
        const root = createStandaloneRoot(asNode(container), asDocument(env.document));
        root.render(
          createElement(SettingsModal, {
            open: true,
            t,
            locale: "en",
            rpc,
            workspace,
            workspaces: [workspace],
            initialTab: tab,
            compact,
            viewportWidthPx: compact ? 420 : 1280,
            onClose: () => {},
          }),
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        flushPendingWork();

        assert.equal(
          container.querySelectorAll("select").length,
          0,
          `SettingsModal tab="${tab}" compact=${compact} must not render native <select>`,
        );
        assert.equal(container.querySelector(".ww-home-onboarding-hint"), null);
        assert.equal(
          /Separate private space\s*·\s*Auto-saves quietly/u.test(container.textContent ?? ""),
          false,
          `SettingsModal tab="${tab}" must not render a redundant middot summary footer`,
        );

        root.unmount();
        flushPendingWork();
        container.remove();
      }
    }

    // Sidebar + WorkspaceSwitcherControls (open menu) + WikiWebShell
    const sidebarContainer = env.document.createElement("div");
    env.document.body.appendChild(sidebarContainer);
    const sidebarRoot = createStandaloneRoot(asNode(sidebarContainer), asDocument(env.document));
    sidebarRoot.render(
      createElement(WikiWizSpine, {
        rpc,
        scope: {
          mode: "unified-wizos",
          workspacePath: workspace.workspacePath,
          workspaceSummary: workspace,
          silos: [],
          collections: [],
        },
        activeTarget: { kind: "primer" },
        onSelectTarget: () => {},
        onOpenCmdk: () => {},
        projectSwitcher: createElement(WorkspaceSwitcherControls, {
          t,
          rpc,
          workspaces: [workspace],
          activeWorkspacePath: workspace.workspacePath,
          compact: false,
          onSelectWorkspace: () => {},
        }),
        onSelectRecentChanges: () => {},
        recentChangesActive: false,
        onOpenAiSettings: () => {},
        catalogItems: [],
        catchUpData: null,
        spineWidthPx: 260,
        onSpineWidthChange: () => {},
        expandedChapterIds: [],
        onToggleChapterId: () => {},
        onExpandedChapterIdsChange: () => {},
        expandedTopicIds: [],
        onToggleTopicId: () => {},
        onExpandedTopicIdsChange: () => {},
        locale: "en",
        t,
      }),
    );
    flushPendingWork();
    const trigger = sidebarContainer.querySelector('[data-wikiweb-workspace-select="true"]');
    assert.ok(trigger, "workspace switcher trigger must render");
    trigger.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    flushPendingWork();
    assert.equal(
      sidebarContainer.querySelectorAll("select").length,
      0,
      "WikiWizSpine + open WorkspaceSwitcherControls must not render native <select>",
    );
    sidebarRoot.unmount();
    flushPendingWork();
    sidebarContainer.remove();

    // HelpMenuPopover + WikiWebShell
    const shellContainer = env.document.createElement("div");
    env.document.body.appendChild(shellContainer);
    const shellRoot = createStandaloneRoot(asNode(shellContainer), asDocument(env.document));
    shellRoot.render(
      createElement(
        "div",
        null,
        createElement(WikiWebShell, { rpcClient: rpc }),
        createElement(HelpMenuPopover, { open: true, t, locale: "en", onClose: () => {} }),
      ),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
    assert.equal(shellContainer.querySelectorAll("select").length, 0);
    assert.equal(shellContainer.querySelector(".ww-home-onboarding-hint"), null);
    assert.equal(
      /Separate private space\s*·\s*Auto-saves quietly/u.test(shellContainer.textContent ?? ""),
      false,
    );
    shellRoot.unmount();
    flushPendingWork();
    shellContainer.remove();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
    env.restore();
  }
});

function walkTsxFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsxFiles(full));
    } else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))) {
      results.push(full);
    }
  }
  return results;
}

function findUiPackageRoot(startDir: string): string {
  let current = startDir;
  for (let i = 0; i < 6; i += 1) {
    if (
      fs.existsSync(path.join(current, "package.json")) &&
      fs.existsSync(path.join(current, "src", "shell", "locales.ts"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new Error(`Could not locate packages/ui root from ${startDir}`);
}

test("WOS-159 Sprint 16 hygiene guards: zero <select>, zero Refresh buttons, zero en diff/em-dash, zero thick left-border stripes", async () => {
  const uiRoot = findUiPackageRoot(path.dirname(fileURLToPath(import.meta.url)));
  const srcRoot = path.join(uiRoot, "src");

  // 1. Zero native <select> elements in Settings, sidebar, Inbox, and WYSIWYG sources
  const noSelectDirs = [
    path.join(srcRoot, "design-system"),
    path.join(srcRoot, "shell"),
    path.join(srcRoot, "views", "atlas"),
    path.join(srcRoot, "views", "inbox"),
    path.join(srcRoot, "views", "wysiwyg"),
    path.join(srcRoot, "views", "catchup"),
  ];
  const selectViolations: string[] = [];
  for (const dir of noSelectDirs) {
    for (const filePath of walkTsxFiles(dir)) {
      const content = fs.readFileSync(filePath, "utf8");
      const lines = content.split("\n");
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (
          trimmed.startsWith("//") ||
          trimmed.startsWith("*") ||
          trimmed.startsWith("/*")
        ) {
          return;
        }
        if (/<select(?:\s|>|$)/u.test(line)) {
          selectViolations.push(`${path.relative(uiRoot, filePath)}:${idx + 1}: ${trimmed}`);
        }
      });
    }
  }
  assert.deepEqual(
    selectViolations,
    [],
    `Found native <select> elements:\n${selectViolations.join("\n")}`,
  );

  // 2. Zero user-facing "diff" or em-dash ("—") in en UI dictionaries
  const enDiffViolations: string[] = [];
  const enEmDashViolations: string[] = [];
  const enDicts: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]> = [
    ["enMessages", enMessages],
    ["inboxEnMessages", inboxEnMessages],
  ];
  for (const [name, dict] of enDicts) {
    enDiffViolations.push(...collectDictionaryViolations(name, dict, /\bdiff\b/i));
    enEmDashViolations.push(...collectDictionaryViolations(name, dict, /—/u));
  }
  // Check help-menu.tsx and settings-modal.tsx English fallback/UI strings for em dashes or "diff"
  for (const rel of ["design-system/help-menu.tsx", "design-system/settings-modal.tsx"]) {
    const filePath = path.join(srcRoot, rel);
    const content = fs.readFileSync(filePath, "utf8");
    const lines = content.split("\n");
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
        return;
      }
      // Match double-quoted English string literals (containing ASCII letters and no CJK)
      const stringLiterals = line.match(/"[^"\n]*"/gu) ?? [];
      for (const lit of stringLiterals) {
        if (/[\u4e00-\u9fff]/u.test(lit)) {
          continue;
        }
        if (/—/u.test(lit)) {
          enEmDashViolations.push(`${rel}:${idx + 1}: ${lit}`);
        }
        if (/\bdiff\b/i.test(lit)) {
          enDiffViolations.push(`${rel}:${idx + 1}: ${lit}`);
        }
      }
    });
  }
  assert.deepEqual(
    enDiffViolations,
    [],
    `Found user-facing "diff" in en UI copy:\n${enDiffViolations.join("\n")}`,
  );
  assert.deepEqual(
    enEmDashViolations,
    [],
    `Found em dash ("—") in en UI copy:\n${enEmDashViolations.join("\n")}`,
  );

  // 3. Zero thick (2px/3px) colored left-border stripes on callouts/notices/removed rows
  const stripeClasses = [
    ".ww-ds-callout-caution",
    ".ww-ds-callout-danger",
    ".ww-ds-callout-muted",
    ".ww-lineage-notice",
    ".ww-lineage-error",
    ".ww-inbox-why-callout",
    ".ww-read-removed-row",
  ];
  const cssFiles = [
    path.join(srcRoot, "design-system", "styles.ts"),
    path.join(srcRoot, "views", "lineage", "styles.ts"),
    path.join(srcRoot, "views", "inbox", "styles.ts"),
    path.join(srcRoot, "shell", "styles.ts"),
  ];
  const stripeViolations: string[] = [];
  for (const cssPath of cssFiles) {
    const css = fs.readFileSync(cssPath, "utf8");
    for (const cls of stripeClasses) {
      const escaped = cls.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const blockRe = new RegExp(`${escaped}[^{]*\\{([^}]*)\\}`, "gu");
      let match: RegExpExecArray | null;
      while ((match = blockRe.exec(css)) !== null) {
        const body = match[1] ?? "";
        if (/border-left\s*:\s*[23]px\s+solid/iu.test(body)) {
          stripeViolations.push(`${path.relative(uiRoot, cssPath)} ${cls}: ${body.trim()}`);
        }
      }
    }
  }
  assert.deepEqual(
    stripeViolations,
    [],
    `Found thick left-border stripes:\n${stripeViolations.join("\n")}`,
  );

  // 4. Zero manual "Refresh" buttons anywhere in the rendered shell
  const env = installFakeGlobals();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    innerWidth: 1280,
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const rpc = makeHygieneRpc();
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));
    root.render(createElement(WikiWebShell, { rpcClient: rpc }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    flushPendingWork();

    const buttons = container.querySelectorAll("button");
    const refreshButtons = buttons.filter((btn) => {
      const text = (btn.textContent ?? "").trim();
      const aria = btn.getAttribute("aria-label") ?? "";
      const title = btn.getAttribute("title") ?? "";
      return /\brefresh\b/iu.test(text) || /\brefresh\b/iu.test(aria) || /\brefresh\b/iu.test(title);
    });
    assert.equal(
      refreshButtons.length,
      0,
      `Rendered WikiWebShell must contain zero manual Refresh buttons (found ${refreshButtons.length})`,
    );

    root.unmount();
    flushPendingWork();
    container.remove();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
    env.restore();
  }
});

test("WOS-162: mount*Styles helpers are ref-counted so child unmounts never strip parent stylesheets", () => {
  const env = installFakeGlobals();
  try {
    const doc = asDocument(env.document);
    for (const [label, mountFn] of [
      ["inbox", mountInboxStyles],
      ["atlas", mountAtlasStyles],
      ["wysiwyg", mountWysiwygStyles],
      ["wikiweb", mountWikiWebStyles],
    ] as const) {
      const disposeParent = mountFn(doc);
      const disposeChild = mountFn(doc);
      assert.equal(
        env.document.head.querySelectorAll("style").length,
        1,
        `${label} must deduplicate to one <style> tag`,
      );
      disposeChild();
      assert.equal(
        env.document.head.querySelectorAll("style").length,
        1,
        `${label} must retain <style> after child unmount while parent is active`,
      );
      disposeChild(); // idempotent double-dispose
      assert.equal(
        env.document.head.querySelectorAll("style").length,
        1,
        `${label} double-dispose must not decrement refCount below 1`,
      );
      disposeParent();
      assert.equal(
        env.document.head.querySelectorAll("style").length,
        0,
        `${label} must remove <style> once final ref disposes`,
      );
    }
  } finally {
    env.restore();
  }
});
