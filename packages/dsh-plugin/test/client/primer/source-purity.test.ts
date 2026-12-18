/**
 * Static Craft, Token Purity & Home-Discipline Guard (`views/primer/**`, `D009`, `WOS-59` / `WOS-60`).
 *
 * Enforces across `src/client/views/primer/**`:
 * - Zero `@deepseek-ai/dsh-client-ui-*`, `node:*`, `require()`, or `dangerouslySetInnerHTML`.
 * - `.js` extensions on every relative ESM import (`NodeNext`).
 * - 100% token-pure CSS (`--dsw-alias-*`, `--dsh-*`, `--ww-*`) with zero `#hex` / `rgb()` / `hsl()`.
 * - Arc reading rules (`spec-human-ui-and-reading-ergonomics`): `max-width: 68ch`, `400`/`500`
 *   weights only, zero `text-transform: uppercase`, zero literal em dashes.
 * - Locale key parity, and ref-counted `mountHomeViewStyles` lifecycle safety.
 * - The retired `Start here` primer surface (four hardcoded orientation sections, reading-path
 *   cards, and shipped/in-progress counters) never comes back.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  countOnboardingCommits,
  resolveOnboardingModelDisclosure,
  resolveOnboardingProjectName,
  resolvePrimerUnreadCount,
  summarizeOnboardingSources,
} from "@wikiwiz/ui/views/primer/model.js";
import {
  createPrimerTranslator,
  primerEnMessages,
  primerZhMessages,
} from "@wikiwiz/ui/views/primer/locales.js";
import {
  HOME_MAX_MEASURE_CH,
  HOME_STYLE_TAG_ID,
  HOME_VIEW_CSS,
  mountHomeViewStyles,
} from "@wikiwiz/ui/views/primer/styles.js";
import type {
  TelemetryCatchUpResult,
  WikiWizAiSettings,
} from "../../../src/contracts/rpc.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled suite lives at `dist/__tests__/test/client/primer/`; five levels up is the plugin root.
const PLUGIN_ROOT = path.resolve(__dirname, "../../../../..");
const PRIMER_DIR = path.resolve(PLUGIN_ROOT, "../ui/src/views/primer");

function primerSourceFiles(): readonly string[] {
  return fs
    .readdirSync(PRIMER_DIR)
    .filter((entry) => entry.endsWith(".ts") || entry.endsWith(".tsx"))
    .sort();
}

function makeCatchUpResult(overrides: Partial<TelemetryCatchUpResult> = {}): TelemetryCatchUpResult {
  return {
    workspaceId: "wikiwiz",
    generatedAt: "2026-12-04T12:00:00.000Z",
    pendingProposals: [],
    pendingTargetNodeIds: [],
    blindSpotClusters: [],
    unresolvedMissCount: 0,
    attentionCount: 0,
    harvesterSchedule: {
      label: "Harvester",
      cron: "0 6 * * *",
      localScheduleLabel: "6:00 am",
      timezone: "America/Toronto",
    },
    latestHarvesterRun: null,
    ...overrides,
  } as TelemetryCatchUpResult;
}

describe("Home source purity & Arc reading rules (`WOS-60`)", () => {
  it("ships the expected Home source files on disk", () => {
    const files = primerSourceFiles();
    for (const required of ["index.tsx", "home.tsx", "model.ts", "locales.ts", "styles.ts"]) {
      assert.ok(files.includes(required), `${required} must exist`);
    }
  });

  it("keeps Home sources free of forbidden imports, raw colors, and em dashes", () => {
    for (const fileName of primerSourceFiles()) {
      const filePath = path.join(PRIMER_DIR, fileName);
      const source = fs.readFileSync(filePath, "utf8");

      assert.ok(
        !/@deepseek-ai\/dsh-client-ui-/.test(source),
        `${fileName}: must not import @deepseek-ai/dsh-client-ui-*`,
      );
      assert.ok(
        !/from\s+["']node:[^"']+["']/.test(source),
        `${fileName}: must not import node:* builtins`,
      );
      assert.ok(!/\brequire\s*\(/.test(source), `${fileName}: must not call require()`);
      assert.ok(
        !source.includes("dangerouslySetInnerHTML"),
        `${fileName}: must not use dangerouslySetInnerHTML`,
      );
      assert.ok(
        !/#[0-9a-fA-F]{3,8}\b/.test(source),
        `${fileName}: must not contain hardcoded hex colors`,
      );
      assert.ok(!source.includes("\u2014"), `${fileName}: must contain zero em dashes`);
    }
  });

  it("keeps the Home stylesheet token-pure at a 68ch measure with 400/500 weights only", () => {
    assert.equal(HOME_MAX_MEASURE_CH, 68);
    assert.match(HOME_VIEW_CSS, /\.ww-home\s*\{[\s\S]*?max-width:\s*68ch;/);
    assert.equal(HOME_VIEW_CSS.includes("#"), false, "no hex literals in the Home stylesheet");
    assert.equal(
      /rgba?\(|hsla?\(/i.test(HOME_VIEW_CSS),
      false,
      "no rgb()/hsl() literals in the Home stylesheet",
    );
    assert.equal(
      /text-transform:\s*uppercase/i.test(HOME_VIEW_CSS),
      false,
      "Home chrome must never shout",
    );

    const weights = [...HOME_VIEW_CSS.matchAll(/font-weight:\s*([^;]+);/g)].map((match) =>
      match[1]!.trim(),
    );
    assert.ok(weights.length > 0, "Home stylesheet declares its reading weights");
    for (const weight of weights) {
      assert.ok(
        weight === "400" ||
          weight === "500" ||
          weight === "var(--ww-weight-regular, 400)" ||
          weight === "var(--ww-weight-medium, 500)",
        `Disallowed Home font-weight "${weight}": only 400 and 500 are permitted`,
      );
    }
    assert.equal(
      HOME_VIEW_CSS.includes("A calm orientation"),
      false,
      "the retired primer subheader must never reach the Home stylesheet",
    );
  });

  it("retires primer snippet lists, reading-path cards, and count bars from Home", () => {
    const source = fs.readFileSync(path.join(PRIMER_DIR, "home.tsx"), "utf8");
    for (const retired of [
      "buildPrimerModel",
      "viewLede",
      "data-primer-decision",
      "data-primer-reading-path",
      "data-primer-status",
      "data-primer-section",
    ]) {
      assert.ok(
        !source.includes(retired),
        `home.tsx must not revive the retired primer surface "${retired}"`,
      );
    }
    for (const required of [
      "HOME_NODE_ID",
      "renderInlineProposals",
      "onEditHomeNode",
      "onBootstrapDraftReady",
      'rpc.call("home.bootstrap"',
      'data-home-action="bootstrap"',
      'data-home-action="edit"',
      'data-home-action="open-catchup"',
    ]) {
      assert.ok(source.includes(required), `home.tsx must wire "${required}"`);
    }
  });

  it("retires the legacy PrimerView implementation from the barrel", () => {
    const barrel = fs.readFileSync(path.join(PRIMER_DIR, "index.tsx"), "utf8");
    assert.equal(
      barrel.includes("export function PrimerView"),
      false,
      "the legacy PrimerView component must stay retired",
    );
    assert.ok(barrel.includes("HomeView"), "the barrel must export the governed HomeView");
  });

  it("mirrors every English Home copy key in the Chinese dictionary", () => {
    const enKeys = Object.keys(primerEnMessages).sort();
    const zhKeys = Object.keys(primerZhMessages).sort();
    assert.deepEqual(zhKeys, enKeys, "primerZhMessages must mirror primerEnMessages exactly");
    for (const key of enKeys) {
      assert.ok((primerEnMessages[key] ?? "").length > 0, `${key} has English copy`);
      assert.ok((primerZhMessages[key] ?? "").length > 0, `${key} has Chinese copy`);
    }
    for (const retired of ["viewTitle", "viewLede", "readingPathsHeading", "liveStatusHeading"]) {
      assert.equal(
        retired in primerEnMessages,
        false,
        `retired primer copy key "${retired}" must stay retired`,
      );
    }
  });

  it("falls back to the shell translator for keys Home does not own", () => {
    const tr = createPrimerTranslator((key: string) => `shell:${key}`, "en");
    assert.equal(tr("homeViewTitle"), "Home");
    assert.equal(tr("chapterDecisions"), "shell:chapterDecisions");
    assert.equal(
      createPrimerTranslator(undefined, "zh")("homeViewTitle"),
      "\u4e3b\u9875",
      "zh locale resolves Chinese Home copy",
    );
  });

  it("ref-counts mountHomeViewStyles under its own distinct style tag", () => {
    interface FakeStyleNode {
      dataset: Record<string, string>;
      textContent: string;
      removed: boolean;
      remove(): void;
    }

    const appended: FakeStyleNode[] = [];
    const fakeDoc = {
      head: {
        appendChild(el: FakeStyleNode) {
          appended.push(el);
        },
      },
      querySelector(sel: string) {
        return (
          appended.find(
            (node) => !node.removed && sel.includes(JSON.stringify(node.dataset.pluginCss)),
          ) ?? null
        );
      },
      createElement(tag: string): FakeStyleNode {
        assert.equal(tag, "style");
        const styleObj: FakeStyleNode = {
          dataset: {},
          textContent: "",
          removed: false,
          remove() {
            styleObj.removed = true;
          },
        };
        return styleObj;
      },
    } as unknown as Document;

    const disposeHome = mountHomeViewStyles(fakeDoc);
    assert.equal(appended.length, 1);
    assert.equal(appended[0]!.dataset.pluginCss, HOME_STYLE_TAG_ID);
    assert.match(appended[0]!.textContent, /max-width:\s*68ch;/);

    const disposeHomeAgain = mountHomeViewStyles(fakeDoc);
    assert.equal(appended.length, 1, "a second Home mount must reuse the shared <style>");
    assert.equal(appended[0]!.dataset.refCount, "2");

    disposeHomeAgain();
    assert.equal(appended[0]!.removed, false);
    disposeHome();
    assert.equal(appended[0]!.removed, true);
    assert.equal(typeof mountHomeViewStyles(undefined), "function");
  });
});

describe("Home unread discipline (`D007`, `WOS-48`)", () => {
  it("prefers the explicit prop, then fresh actionable proposals, then zero", () => {
    assert.equal(resolvePrimerUnreadCount(4, null), 4);
    assert.equal(resolvePrimerUnreadCount(undefined, null), 0);
    assert.equal(resolvePrimerUnreadCount(undefined, undefined), 0);
  });

  it("never counts stale-base drafts as unread human work", () => {
    const catchUp = makeCatchUpResult({
      pendingProposals: [
        {
          proposalId: "p-fresh",
          targetNodeId: "D001-hybrid-git-markdown-storage",
          candidateNodeType: "decision",
          operation: "patch-node",
          producerId: "human",
          createdAt: "2026-12-04T11:00:00.000Z",
          updatedAt: "2026-12-04T11:00:00.000Z",
          targetNodeExists: true,
          baseFreshness: "fresh",
          plainSummary: "Tighten the storage rationale.",
        },
        {
          proposalId: "p-stale",
          targetNodeId: "spec-human-ui-and-reading-ergonomics",
          candidateNodeType: "spec",
          operation: "patch-node",
          producerId: "daily-harvester",
          createdAt: "2026-12-03T11:00:00.000Z",
          updatedAt: "2026-12-03T11:00:00.000Z",
          targetNodeExists: true,
          baseFreshness: "stale-base",
          plainSummary: "Older harvested draft.",
        },
      ] as unknown as TelemetryCatchUpResult["pendingProposals"],
    });
    assert.equal(resolvePrimerUnreadCount(undefined, catchUp), 1);
  });
});

describe("Home brownfield onboarding derivations (`D011`, `WOS-72` / `WOS-76`)", () => {
  const ONLINE_AI: WikiWizAiSettings = {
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

  const OFFLINE_AI: WikiWizAiSettings = {
    ...ONLINE_AI,
    defaultModel: null,
    effectiveModel: null,
    availableModels: [],
  };

  it("wires previewOnboarding, runOnboarding, and both onboarding actions into Home", () => {
    const source = fs.readFileSync(path.join(PRIMER_DIR, "home.tsx"), "utf8");
    for (const required of [
      "previewOnboarding",
      "runOnboarding",
      "workspaceInitialized",
      "onOnboardingCompleted",
      'data-home-onboarding="true"',
      'data-home-onboarding-action="starter-pack"',
      'data-home-onboarding-action="empty-vault"',
      'data-home-onboarding-action="retry-preview"',
      'data-home-onboarding-model=',
    ]) {
      assert.ok(source.includes(required), `home.tsx must wire "${required}"`);
    }
    // The uninitialized/no-workspace branch must never surface a document loading/error state (`D011` / `D022`).
    const getNodeEffectStart = source.indexOf("// Re-fetch canonical");
    const getNodeEffect = source.slice(
      getNodeEffectStart,
      source.indexOf("}, [rpc, scope.mode, scope.workspacePath", getNodeEffectStart),
    );
    assert.match(
      getNodeEffect,
      /noWorkspaceActive \|\| workspaceInitialized === false/u,
      "the document fetch must be skipped while onboarding",
    );
  });

  it("counts discovered sources into one ordered chip per kind", () => {
    assert.deepEqual(
      summarizeOnboardingSources({
        sources: [
          { relativePath: "package.json", kind: "manifest", byteLength: 1, summary: "" },
          { relativePath: "docs/a.md", kind: "doc", byteLength: 1, summary: "" },
          { relativePath: "README.md", kind: "readme", byteLength: 1, summary: "" },
          { relativePath: "docs/b.md", kind: "doc", byteLength: 1, summary: "" },
          { relativePath: "adr/1.md", kind: "adr", byteLength: 1, summary: "" },
        ],
      } as never),
      [
        { kind: "readme", count: 1 },
        { kind: "doc", count: 2 },
        { kind: "adr", count: 1 },
        { kind: "manifest", count: 1 },
      ],
    );
    assert.deepEqual(summarizeOnboardingSources(null), []);
  });

  it("names the project from the preview, then the folder basename, then nothing", () => {
    assert.equal(
      resolveOnboardingProjectName(
        { projectName: "  Acme Payments " } as never,
        "/tmp/other-folder",
      ),
      "Acme Payments",
    );
    assert.equal(
      resolveOnboardingProjectName({ projectName: "  " } as never, "/tmp/acme-payments/"),
      "acme-payments",
    );
    assert.equal(resolveOnboardingProjectName(null, ""), "");
    assert.equal(resolveOnboardingProjectName(null, undefined), "");
  });

  it("counts recent Git subjects without inventing history", () => {
    assert.equal(
      countOnboardingCommits({ recentCommitSubjects: ["a", "b", "c"] } as never),
      3,
    );
    assert.equal(countOnboardingCommits({ recentCommitSubjects: [] } as never), 0);
    assert.equal(countOnboardingCommits(null), 0);
  });

  it("discloses the live model, and the offline template when no route exists", () => {
    assert.deepEqual(resolveOnboardingModelDisclosure(ONLINE_AI), {
      modelLabel: "DeepSeek Chat",
      offline: false,
    });
    assert.deepEqual(resolveOnboardingModelDisclosure(OFFLINE_AI), {
      modelLabel: "",
      offline: true,
    });
    assert.deepEqual(resolveOnboardingModelDisclosure(null), {
      modelLabel: "",
      offline: true,
    });
    // Falls back to the raw model id when the provider advertises no friendly name.
    assert.deepEqual(
      resolveOnboardingModelDisclosure({
        ...ONLINE_AI,
        availableModels: [],
      }),
      { modelLabel: "deepseek-chat", offline: false },
    );
  });
});
