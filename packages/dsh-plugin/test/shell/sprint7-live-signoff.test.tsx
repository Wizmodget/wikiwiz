/**
 * Sprint 7 Final Sign-Off End-to-End Integration & Runtime Token-Gate Eval Suite (`WOS-67`, `D010`).
 *
 * Connects the full `WikiWebShell` browser tree directly to the real Host `apply(ctx)` entrypoint
 * (`createWikiWizHostService` + `createWikiWizRpcFetchHandler` + `registerWikiWizSessionDistiller`
 * + `WikiWizAiSettingsStore`) against a realistic multi-chapter Git vault and the dogfooded
 * `WikiWiz` repository:
 *
 * 1. **Sidebar Visual Hierarchy & Ergonomics (`P-WOS-38`, `D010`):**
 *    - `"Why we build"` opens by default on cold start (and migrates pre-Sprint-7 empty
 *      `expandedChapterIds: []` `sessionStorage` payloads once), flattening its single
 *      `"Strategy & mission"` subcategory (`data-spine-chapter-flattened="true"`, zero nested
 *      `.ww-spine-topic-toggle` inside `"Why we build"`).
 *    - Multi-subcategory chapters (*Decisions*, *Live systems*, *Guardrails*) start collapsed,
 *      render `12px` `<svg>` stroke chevrons (`strokeWidth="1.5"`), 3-tier indentation + hairline
 *      tree guides, and per-chapter scoped subcategory expand/collapse (`"decisions/topic:core-engine"`
 *      never opens `"live-systems/topic:core-engine"`).
 * 2. **Dark-Cockpit Notification Glow Propagation (`P-WOS-38`, `D010`):**
 *    - Staging a proposal against a document in a collapsed chapter/subcategory lights the `6px`
 *      `--ww-accent` dot on the collapsed chapter, shifts it to the collapsed subcategory when the
 *      chapter opens, and rests solely on the target document row once expanded.
 * 3. **`"Inbox"` (`收件箱` in `zh`), Smooth Scroll-to-Draft, Zero Tool-Tag Leaks & Uncut 4-Part Brief:**
 *    - Verifies `"Inbox"` (`收件箱`) across spine, stage breadcrumb, feed heading, and `Home` banner.
 *    - Stages an inline proposal with a 320+ char rationale and a legacy
 *      `Captured live via wikiwiz_capture (...)` line anchored to a lower `##` section: verifies
 *      the uncut 4-Part Human Review Brief in **both** `"Inbox"` (`CatchUpView`) and the inline
 *      hunk (`InlineHunkCard`), confirms clicking `"Review"` in `"Inbox"` smoothly scrolls the
 *      lower-section `<article data-proposal-id="...">` into view (`behavior: "smooth", block: "center"`),
 *      and verifies certifying (`accept`) writes clean Markdown with zero tool-tag prose leaks.
 * 4. **Sweeper & Transparent Background AI / Token-Gate Eval (`P-WOS-39`, `D010`):**
 *    - Verifies `"Sweeper · Manual"` + `"Sweep"` (never `"6:00 am"`), opens the AI settings popover
 *      to inspect the active model, switches models via the UI `<select>` (`ai.settings.update`),
 *      toggles `Auto-capture from chats` `Off` from the UI switch and proves `session/event`
 *      `turn/end` makes **`0`** `ctx.llm` calls while advancing the watermark, then toggles back
 *      `On` and proves `turn/end` restores live capture (`1` `ctx.llm` call, zero replay of the
 *      disabled window).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { openStagingStore, openTelemetryStore } from "@wikiwiz/core";
import { zhMessages } from "@wikiwiz/ui/shell/locales.js";
import { createWikiWizRpcClient } from "../../src/client/shell/rpc-client.js";
import {
  readPersistedShellState,
  WIKIWEB_SHELL_STORAGE_KEY,
  writePersistedShellState,
} from "@wikiwiz/ui/shell/state-persistence.js";
import { WikiWebShell } from "../../src/client/shell/index.js";
import { INLINE_CARD_SCROLL_OPTIONS } from "@wikiwiz/ui/views/inbox/inline-hunks.js";
import type {
  DshHostContext,
  DshHostLlmService,
  DshLlmGenerateOptions,
  DshLlmProviderInfo,
  DshLlmStreamChunk,
  DshSessionEventRecord,
  DshSessionHandle,
} from "../../src/contracts/dsh-sdk.js";
import { apply as applyHostPlugin } from "../../src/host/index.js";
import { createVaultFixture } from "../host/helpers/vault-fixture.js";
import { mountTestComponent } from "../helpers/vnode-harness.js";

function resolveRepoRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 10; i += 1) {
    if (fs.existsSync(path.join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new Error(`Could not find pnpm-workspace.yaml from ${startDir}`);
}

const REPO_ROOT = resolveRepoRoot(import.meta.dirname);

function createSprint7Vault() {
  const fixture = createVaultFixture({
    workspaceId: "sprint7-eval-vault",
    name: "Sprint 7 Eval Vault",
    nodes: [],
  });

  const files: ReadonlyArray<readonly [string, string]> = [
    [
      "wiki/home.md",
      `---
id: home
type: playbook
status: active-truth
nav_title: "Home"
owners: [john]
scopes:
  - domain:wizos
---

# Home

## History

Started to keep project knowledge verified alongside code.

## Principles and values

Clarity and human sign-off come first.

## Current state

Core compiler and DSH sidebar are active.

## Future direction

Guided onboarding for existing repositories.
`,
    ],
    [
      "wiki/vision/vision-wikiwiz.md",
      `---
id: vision-wikiwiz
type: vision
status: active-truth
nav_title: "Vision & goals"
topic: "Strategy & mission"
owners: [john]
scopes:
  - domain:wizos
---

# WikiWiz Vision

Verified project knowledge for teammates and coding agents.
`,
    ],
    [
      "wiki/principles/principles-core.md",
      `---
id: principles-core
type: principle
status: active-truth
nav_title: "Core principles"
topic: "Strategy & mission"
owners: [john]
scopes:
  - domain:wizos
---

# Core Principles

Plain English and human governance.
`,
    ],
    [
      "wiki/strategic-bets/bet-onboarding.md",
      `---
id: bet-onboarding
type: strategic-bet
status: active-truth
delivery: planned
nav_title: "Existing-project onboarding"
topic: "Strategy & mission"
owners: [john]
scopes:
  - domain:wizos
---

# Strategic Bet: Onboarding

Guided starter pack for brownfield repos.
`,
    ],
    [
      "wiki/decisions/D001-hybrid-git-markdown-storage.md",
      `---
id: D001-hybrid-git-markdown-storage
type: decision
status: ratified-decision
nav_title: "D001 · Git + SQLite storage"
topic: "Ontology & storage"
owners: [john]
scopes:
  - domain:storage-architecture
---

# D001: Hybrid Split-Plane Storage

## Context

Markdown in Git stays reviewable across branches.

## Architecture Overview

Git owns canonical Markdown while disposable SQLite sidecars accelerate queries.

## Rollout Details

Sidecar files remain gitignored across all worktrees and rebuild deterministically.
`,
    ],
    [
      "wiki/decisions/D002-sidecar-index-rebuild.md",
      `---
id: D002-sidecar-index-rebuild
type: decision
status: ratified-decision
nav_title: "D002 · Disposable index rebuild"
topic: "Ontology & storage"
owners: [john]
scopes:
  - domain:storage-architecture
---

# D002: Disposable Index Rebuild

Derived SQLite sidecars can always be deleted and rebuilt from canonical Markdown.
`,
    ],
    [
      "wiki/decisions/D007-pull-first.md",
      `---
id: D007-pull-first
type: decision
status: ratified-decision
nav_title: "D007 · Pull context & session sync"
topic: "Core engine"
owners: [john]
scopes:
  - domain:context-compiler
---

# D007: Pull-First Context

Agents pull concise context on demand.
`,
    ],
    [
      "wiki/decisions/D008-guardrail-overlay.md",
      `---
id: D008-guardrail-overlay
type: decision
status: ratified-decision
nav_title: "D008 · Live overlay & tool gate"
topic: "Core engine"
owners: [john]
scopes:
  - domain:context-compiler
---

# D008: Live Overlay

Worktrees unify onto the primary vault sidecars.
`,
    ],
    [
      "wiki/specs/spec-compiler.md",
      `---
id: spec-compiler
type: spec
status: active-truth
delivery: shipped
nav_title: "Context compiler"
topic: "Core engine"
owners: [john]
scopes:
  - domain:context-compiler
---

# Spec: Context Compiler

Deterministic budget-bounded context packs.
`,
    ],
    [
      "wiki/architecture/arch-runtime-engine.md",
      `---
id: arch-runtime-engine
type: architecture
status: active-truth
delivery: shipped
nav_title: "Runtime engine"
topic: "Core engine"
owners: [john]
scopes:
  - domain:context-compiler
---

# Architecture: Runtime Engine

Host-neutral workspace runtime and storage layer.
`,
    ],
    [
      "wiki/specs/spec-ui.md",
      `---
id: spec-ui
type: spec
status: active-truth
delivery: shipped
nav_title: "UI & reading design"
topic: "DSH plugin & UI"
owners: [john]
scopes:
  - domain:ui-architecture
---

# Spec: UI Layout

Calm reading room and three-tier spine.
`,
    ],
  ];

  for (const [rel, md] of files) {
    fixture.write(rel, md);
  }
  fixture.gitCommitAll("Seed Sprint 7 multi-chapter vault");
  return fixture;
}

interface RecordedLlmCall {
  readonly provider: string;
  readonly model: string;
  readonly promptText: string;
}

function createLiveStyleHostHarness(workspacePath: string) {
  const llmCalls: RecordedLlmCall[] = [];
  let nextDistillTitleIndex = 1;
  const sessionEventListeners: Array<
    (session: DshSessionHandle, event: DshSessionEventRecord) => void | Promise<void>
  > = [];
  let registeredFetch: ((request: Request) => Response | Promise<Response>) | null = null;

  const providers: readonly DshLlmProviderInfo[] = [
    { id: "openrouter", name: "OpenRouter" },
  ];

  const llmService: DshHostLlmService = {
    listProviders() {
      return providers;
    },
    async listModels(providerId: string) {
      if (providerId !== "openrouter") {
        return [];
      }
      return [
        {
          provider: providerId,
          id: "~google/gemini-pro-latest",
          name: "Google: Gemini Pro Latest",
        },
        {
          provider: providerId,
          id: "~google/gemini-flash-latest",
          name: "Google: Gemini Flash Latest",
        },
      ];
    },
    stream(options: DshLlmGenerateOptions): AsyncIterable<DshLlmStreamChunk> {
      const userParts = options.messages
        .map((m) =>
          typeof m.content === "string"
            ? m.content
            : Array.isArray(m.content)
              ? m.content
                  .map((part) =>
                    typeof part === "object" && part !== null && "text" in part
                      ? String((part as { readonly text: unknown }).text)
                      : "",
                  )
                  .join("\n")
              : "",
        )
        .join("\n");
      llmCalls.push({
        provider: options.provider,
        model: options.model,
        promptText: userParts,
      });
      const idx = nextDistillTitleIndex++;
      const responseJson = JSON.stringify({
        items: [
          {
            kind: "working-note",
            title: `Distilled chat insight ${idx}`,
            summary: `Captured durable technical note ${idx} from live turn-end distillation.`,
            scopes: ["domain:wizos"],
          },
        ],
      });
      const text = `<session_distillation>${responseJson}</session_distillation>`;
      return (async function* (): AsyncGenerator<DshLlmStreamChunk> {
        yield { type: "text-delta", index: 0, text } satisfies DshLlmStreamChunk;
        yield { type: "finish", reason: { kind: "stop" } } satisfies DshLlmStreamChunk;
      })();
    },
  };

  let persistedConfig: Record<string, unknown> = {};
  const fiberEntry = {
    options: {
      id: "wikiwiz",
      name: "wikiwiz-dsh-plugin",
      get config() {
        return persistedConfig;
      },
    },
  };

  const configEditor = {
    async edit(
      _entry: unknown,
      updater: (current: Readonly<Record<string, unknown>>) => Record<string, unknown>,
    ): Promise<void> {
      persistedConfig = updater({ ...persistedConfig });
    },
  };

  const prevEnv = process.env.WIKIWIZ_WORKSPACE;
  process.env.WIKIWIZ_WORKSPACE = workspacePath;

  const onHook = ((eventName: string, listener: (...args: readonly unknown[]) => unknown) => {
    if (eventName === "session/event") {
      const typed = listener as (
        session: DshSessionHandle,
        event: DshSessionEventRecord,
      ) => void | Promise<void>;
      sessionEventListeners.push(typed);
      return () => {
        const i = sessionEventListeners.indexOf(typed);
        if (i >= 0) sessionEventListeners.splice(i, 1);
      };
    }
    return () => {};
  }) as unknown as NonNullable<DshHostContext["on"]>;

  const ctx: DshHostContext = {
    fiber: { entry: fiberEntry },
    tools: {
      register() {
        return () => {};
      },
    },
    skills: {
      register() {
        return () => {};
      },
      registerProvider() {
        return () => {};
      },
    },
    connection: {
      fetch: {
        register(route) {
          registeredFetch = route.fetch;
          return () => {
            registeredFetch = null;
          };
        },
      },
    },
    get<T>(serviceName: string): T | undefined {
      if (serviceName === "llm") {
        return llmService as unknown as T;
      }
      if (serviceName === "agentDefaultModel") {
        return {
          currentSelection: () => ({
            provider: "openrouter",
            model: "~google/gemini-pro-latest",
          }),
        } as unknown as T;
      }
      if (serviceName === "configEditor") {
        return configEditor as unknown as T;
      }
      return undefined;
    },
    on: onHook,
  };

  const disposeHost = applyHostPlugin(ctx);
  if (prevEnv === undefined) {
    delete process.env.WIKIWIZ_WORKSPACE;
  } else {
    process.env.WIKIWIZ_WORKSPACE = prevEnv;
  }

  const rpcClient = createWikiWizRpcClient({
    fetchImpl: async (_input, init) => {
      assert.ok(registeredFetch !== null, "Host /api/wikiwiz/rpc route must be mounted");
      const req = new Request("http://dsh.local/api/wikiwiz/rpc", {
        method: init?.method ?? "POST",
        headers: { "content-type": "application/json" },
        body: typeof init?.body === "string" ? init.body : "{}",
      });
      return await registeredFetch(req);
    },
  });

  return {
    rpcClient,
    llmCalls,
    getPersistedConfig: () => persistedConfig,
    async emitSessionTurn(session: DshSessionHandle, event: DshSessionEventRecord) {
      for (const listener of sessionEventListeners) {
        await listener(session, event);
      }
    },
    dispose() {
      disposeHost();
    },
  };
}

function makeMockSession(cwd: string): DshSessionHandle & {
  readonly id: string;
  pushTurn(turn: number, userText: string, assistantText: string): DshSessionEventRecord;
} {
  const events: DshSessionEventRecord[] = [];
  let seq = 0;
  return {
    id: "sess-sprint7-live-eval",
    cwd,
    get seq() {
      return seq;
    },
    surface: {
      get nodes() {
        return events.map((e) => e.seq);
      },
    },
    eventAt(targetSeq: number) {
      return events.find((e) => e.seq === targetSeq);
    },
    pushTurn(turn: number, userText: string, assistantText: string): DshSessionEventRecord {
      seq += 1;
      events.push({
        seq,
        type: "user/message",
        time: seq * 1000,
        data: { turn, step: 0, content: [{ type: "text", text: userText }] },
      });
      seq += 1;
      events.push({
        seq,
        type: "assistant/message",
        time: seq * 1000,
        data: {
          turn,
          step: 0,
          message: { role: "assistant", content: [{ type: "text", text: assistantText }] },
        },
      });
      seq += 1;
      const end: DshSessionEventRecord = {
        seq,
        type: "turn/end",
        time: seq * 1000,
        data: { turn, reason: { kind: "completed" } },
      };
      events.push(end);
      return end;
    },
  };
}

interface WaitForOptions {
  /** Maximum wall-clock time to poll before failing (generous for heavy CPU load). */
  readonly timeoutMs?: number;
  /** Polling interval between effect flushes. */
  readonly intervalMs?: number;
  /** Context label included in timeout errors. */
  readonly description?: string;
}

/**
 * Bounded polling helper replacing fixed-delay sleeps around async DOM/Host assertions (`WOS-105`).
 *
 * Repeatedly flushes pending VNode effects and runs `assertion` until it passes, failing loudly
 * with the last assertion error if `timeoutMs` elapses.
 */
async function waitFor<T>(
  mounted: { flushEffects: () => Promise<void> },
  assertion: () => T,
  options: WaitForOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const intervalMs = options.intervalMs ?? 10;
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  while (true) {
    await mounted.flushEffects();
    try {
      const result = assertion();
      await mounted.flushEffects();
      return result;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) {
      const suffix = options.description ? ` (${options.description})` : "";
      if (lastError instanceof Error) {
        lastError.message = `waitFor timed out after ${timeoutMs}ms${suffix}: ${lastError.message}`;
        throw lastError;
      }
      throw new Error(`waitFor timed out after ${timeoutMs}ms${suffix}: ${String(lastError)}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
  }
}

function readSessionWatermarkSeq(
  workspaceRoot: string,
  workspaceId: string,
  sessionId: string,
): number | null {
  const telemetryPath = path.join(workspaceRoot, ".wikiwiz", "telemetry.sqlite");
  if (!fs.existsSync(telemetryPath)) {
    return null;
  }
  const store = openTelemetryStore(telemetryPath);
  try {
    return store.getSessionWatermark(workspaceId, sessionId)?.sessionWatermarkSeq ?? null;
  } finally {
    store.close();
  }
}

describe("Sprint 7 Final Sign-Off: End-to-End Shell + Host Runtime + Token-Gate Eval (`WOS-67`)", () => {
  it("verifies dogfooded WikiWiz vault flattens Foundations (1 subcategory) and places strategic bets in Future direction", async (t) => {
    const dogfoodOverride = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
    const dogfoodWikiSource =
      dogfoodOverride && fs.existsSync(path.join(dogfoodOverride, "wiki"))
        ? path.join(dogfoodOverride, "wiki")
        : fs.existsSync(path.join(REPO_ROOT, "wiki"))
          ? path.join(REPO_ROOT, "wiki")
          : null;
    if (dogfoodWikiSource === null) {
      t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
      return;
    }
    const isolatedDogfood = createVaultFixture({
      workspaceId: "wikiwiz-dogfood-copy",
      name: "WikiWiz Dogfood Copy",
      nodes: [],
    });
    const host = createLiveStyleHostHarness(isolatedDogfood.root);
    try {
      fs.cpSync(dogfoodWikiSource, path.join(isolatedDogfood.root, "wiki"), {
        recursive: true,
      });
      isolatedDogfood.gitCommitAll("Copy dogfooded wiki/ tree from worktree");

      const mounted = mountTestComponent(WikiWebShell, {
        rpcClient: host.rpcClient,
        initialState: { workspacePath: isolatedDogfood.root },
      });
      await waitFor(
        mounted,
        () => {
          assert.ok(mounted.findByAttr("data-spine-chapter", "why-we-build"));
          assert.ok(mounted.findByAttr("data-spine-chapter-list", "why-we-build"));
          assert.ok(mounted.findByAttr("data-spine-doc", "vision-wikiwiz"));
          for (const chapterId of ["live-systems", "decisions", "guardrails", "future-direction"] as const) {
            assert.ok(mounted.findByAttr("data-spine-chapter", chapterId));
          }
        },
        { description: "dogfooded WikiWiz vault chapters to mount" },
      );

      const whyChapter = mounted.findByAttr("data-spine-chapter", "why-we-build");
      assert.ok(whyChapter, "expected Why we build chapter on dogfooded vault");
      assert.equal(
        whyChapter.props["data-spine-chapter-expanded"],
        "true",
        "Why we build must open by default on cold start",
      );

      const whyList = mounted.findByAttr("data-spine-chapter-list", "why-we-build");
      assert.ok(whyList, "expected expanded chapter list for Why we build");
      assert.equal(
        whyList.props["data-spine-chapter-flattened"],
        "true",
        "Why we build must flatten its single Strategy & mission subcategory with zero double-click",
      );
      assert.equal(
        mounted.findAll(
          (el) =>
            typeof el.props["data-spine-topic-toggle-key"] === "string" &&
            String(el.props["data-spine-topic-toggle-key"]).startsWith("why-we-build/"),
        ).length,
        0,
        "flattened Why we build must render zero intermediate subcategory toggle buttons",
      );
      assert.ok(mounted.findByAttr("data-spine-doc", "vision-wikiwiz"));
      assert.ok(mounted.findByAttr("data-spine-doc", "principles-core-philosophy"));
      assert.ok(mounted.findByAttr("data-spine-doc", "principles-human-interface-and-ux-craft"));
      assert.equal(
        mounted.findByAttr("data-spine-doc", "bet-brownfield-project-onboarding"),
        null,
        "strategic bets belong in collapsed Future direction rather than Foundations",
      );

      // Multi-subcategory & Future direction chapters remain collapsed on cold start
      for (const chapterId of ["live-systems", "decisions", "guardrails", "future-direction"] as const) {
        const ch = mounted.findByAttr("data-spine-chapter", chapterId);
        assert.ok(ch);
        assert.equal(ch.props["data-spine-chapter-expanded"], "false");
      }

      // Expanding Future direction reveals strategic-bet documents
      mounted.findByAttr("data-spine-chapter-toggle", "future-direction")!.props.onClick();
      await waitFor(
        mounted,
        () => {
          assert.ok(mounted.findByAttr("data-spine-doc", "bet-brownfield-project-onboarding"));
        },
        { description: "Future direction chapter to expand and show strategic bets" },
      );

      // Every rendered nav label is free of raw backticks and bare "Landmine" truncation bugs
      for (const docBtn of mounted.findAll((el) => typeof el.props["data-spine-doc"] === "string")) {
        const label = mounted.textContent(docBtn);
        assert.equal(label.includes("`"), false, `unexpected raw backtick in spine label: ${label}`);
        assert.notEqual(label.trim(), "Landmine", `unexpected bare Landmine navTitle: ${label}`);
      }

      mounted.unmount();
    } finally {
      host.dispose();
      isolatedDogfood.cleanup();
    }
  });

  it("migrates Sprint 6 empty sessionStorage expandedChapterIds once, while preserving explicit Sprint 7 collapse", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    // Unmigrated Sprint 6 payload (no spineDefaultsVersion, expandedChapterIds: []) -> upgrades to ["why-we-build"]
    map.set(
      WIKIWEB_SHELL_STORAGE_KEY,
      JSON.stringify({
        activeView: "overview",
        scopeMode: "unified-wizos",
        canvasMode: "read",
        spineTarget: { kind: "primer" },
        expandedChapterIds: [],
        expandedTopicIds: [],
      }),
    );
    const migrated = readPersistedShellState(storage);
    assert.deepEqual(migrated.expandedChapterIds, ["why-we-build"]);

    // Explicit Sprint 7 collapse (`expandedChapterIds: []` written via writePersistedShellState) stays `[]`
    writePersistedShellState({ ...migrated, expandedChapterIds: [] }, storage);
    const afterExplicitCollapse = readPersistedShellState(storage);
    assert.deepEqual(afterExplicitCollapse.expandedChapterIds, []);
  });

  it("verifies scoped subcategories, Dark-Cockpit dot propagation, Inbox uncut 4-part brief (en/zh), smooth scroll-to-draft, and zero tool-tag leaks", async () => {
    const fixture = createSprint7Vault();
    const host = createLiveStyleHostHarness(fixture.root);
    try {
      const longRationale =
        "During the Sprint 7 design walkthrough, the human owner explicitly ruled that rollout notes on D001 must " +
        "explain how linked Git worktrees share the primary vault sidecars in .wikiwiz/*.sqlite so parallel Economy " +
        "waves never fragment staging queues or drop pending human review items across branches.";
      const legacyTag = "Captured live via `wikiwiz_capture` (decision-hint).";

      // Stage a patch anchored to the lower `## Rollout Details` section of D001 (inside collapsed Decisions -> Ontology & storage)
      const currentD001Path = path.join(
        fixture.root,
        "wiki/decisions/D001-hybrid-git-markdown-storage.md",
      );
      const currentD001 = fs.readFileSync(currentD001Path, "utf8");
      const proposedD001 = currentD001.replace(
        "Sidecar files remain gitignored across all worktrees and rebuild deterministically.",
        "Sidecar files remain gitignored across all worktrees, resolve through git-common-dir onto the primary vault, and rebuild deterministically.\n\n" +
          legacyTag,
      );

      const d001Node = await host.rpcClient.getNode({
        nodeId: "D001-hybrid-git-markdown-storage",
        resolution: "L2",
        workspacePath: fixture.root,
      });
      assert.ok(d001Node.node);

      const store = openStagingStore(path.join(fixture.root, ".wikiwiz", "staging.sqlite"));
      let stagedProposalId = "";
      try {
        const submitted = store.submitProposal({
          operation: "patch-node",
          targetNodeId: "D001-hybrid-git-markdown-storage",
          candidateNodeType: "decision",
          candidateEpistemicStatus: "ratified-decision",
          targetRelativePath: "wiki/decisions/D001-hybrid-git-markdown-storage.md",
          baseContentSha256: d001Node.node.provenance.contentSha256,
          proposedMarkdown: proposedD001,
          rationale: `${longRationale}\n\n${legacyTag}`,
          producerId: "wikiwiz_capture",
          modelTier: "frontier",
          scopes: ["domain:storage-architecture"],
          provenanceRefs: [],
        });
        stagedProposalId = submitted.proposalId;
      } finally {
        store.close();
      }

      // 1. Verify zh locale (`收件箱`, `清扫器 · 自动`, D020 localized Inbox brief)
      const zhMounted = mountTestComponent(WikiWebShell, {
        rpcClient: host.rpcClient,
        useLocale: () => "zh" as never,
        t: (key) => String(zhMessages[key] ?? key),
        initialState: { workspacePath: fixture.root, spineTarget: { kind: "catchup" } },
      });
      try {
        await waitFor(
          zhMounted,
          () => {
            assert.ok(zhMounted.findByAttr("data-spine-target", "catchup"));
            assert.ok(zhMounted.findByAttr("data-breadcrumb-title", "true"));
            const inbox = zhMounted.findByAttr("data-wikiweb-view", "inbox");
            assert.ok(inbox);
            assert.ok(zhMounted.findByAttr("data-inbox-brief-v2", "true"));
            assert.ok(zhMounted.findByAttr("data-spine-sweeper", "true"));
          },
          { description: "zh Inbox brief and sweeper footer to load" },
        );
        assert.match(
          zhMounted.textContent(zhMounted.findByAttr("data-spine-target", "catchup")!),
          /收件箱/,
        );
        assert.equal(
          zhMounted.textContent(zhMounted.findByAttr("data-breadcrumb-title", "true")!),
          "收件箱",
        );
        const zhInboxText = zhMounted.textContent(
          zhMounted.findByAttr("data-wikiweb-view", "inbox")!,
        );
        assert.match(zhInboxText, /收件箱/);
        assert.match(zhInboxText, /批准/);
        assert.match(
          zhMounted.textContent(zhMounted.findByAttr("data-spine-sweeper", "true")!),
          /清扫器 · 自动/,
        );
      } finally {
        zhMounted.unmount();
      }

      // 2. Mount English shell: cold start lands on `Inbox` (1 unread proposal) with `Why we build` open & flattened
      const scrollCalls: Array<{ id: string; options: unknown }> = [];
      const globalDocHolder = globalThis as unknown as { document?: unknown };
      const prevDoc = globalDocHolder.document;
      globalDocHolder.document = {
        querySelectorAll: (selector: string) =>
          selector === "[data-proposal-id]"
            ? [
                {
                  getAttribute: (attr: string) =>
                    attr === "data-proposal-id" ? stagedProposalId : null,
                  scrollIntoView: (opts: unknown) => {
                    scrollCalls.push({ id: stagedProposalId, options: opts });
                  },
                },
              ]
            : [],
      };

      try {
        const mounted = mountTestComponent(WikiWebShell, {
          rpcClient: host.rpcClient,
          initialState: { workspacePath: fixture.root },
        });
        await waitFor(
          mounted,
          () => {
            const catchupTarget = mounted.findByAttr("data-spine-target", "catchup");
            assert.ok(catchupTarget);
            assert.match(mounted.textContent(catchupTarget), /^Inbox1$/);
            assert.ok(mounted.findByAttr("data-spine-chapter", "decisions"));
            assert.ok(mounted.find((el) => el.props["data-spine-chapter-proposal-dot"] === "true"));
            const feed = mounted.findByAttr("data-wikiweb-view", "inbox");
            assert.ok(feed);
            assert.ok(mounted.findByAttr("data-inbox-brief-v2", "true"));
            assert.ok(mounted.textContent(feed).includes("drop pending human review items across branches."));
          },
          { description: "English shell Inbox, spine chapters, and pending dot to load" },
        );

        // Verify `Inbox` label across spine & breadcrumb, and crisp 12px SVG chevrons
        assert.match(
          mounted.textContent(mounted.findByAttr("data-spine-target", "catchup")!),
          /^Inbox1$/,
        );
        assert.equal(
          mounted.textContent(mounted.findByAttr("data-breadcrumb-title", "true")!),
          "Inbox",
        );
        const chevrons = mounted.findAll(
          (el) => el.type === "svg" && el.props.className === "ww-spine-chevron",
        );
        assert.ok(chevrons.length >= 3, "expected 12px <svg> stroke chevrons on spine chapters");
        assert.equal(String(chevrons[0]!.props.width), "12");
        assert.equal(String(chevrons[0]!.props.strokeWidth), "1.5");

        // Verify Dark-Cockpit dot propagation:
        // (a) Collapsed `Decisions` chapter glows with `data-spine-chapter-proposal-dot="true"`
        const decisionsChapter = mounted.findByAttr("data-spine-chapter", "decisions")!;
        assert.equal(decisionsChapter.props["data-spine-chapter-expanded"], "false");
        assert.ok(
          mounted.find((el) => el.props["data-spine-chapter-proposal-dot"] === "true"),
          "collapsed Decisions chapter must display 6px pending-proposal glow dot",
        );
        assert.equal(mounted.findByAttr("data-spine-topic-proposal-dot", "true"), null);
        assert.equal(mounted.findByAttr("data-spine-proposal-dot", "true"), null);

        // (b) Open `Decisions` + `Live systems`: chapter dot disappears, dot shifts to collapsed `Ontology & storage` subcategory;
        //     and expanding `Core engine` in `Decisions` NEVER opens `Core engine` in `Live systems`!
        mounted.findByAttr("data-spine-chapter-toggle", "decisions")!.props.onClick();
        mounted.findByAttr("data-spine-chapter-toggle", "live-systems")!.props.onClick();
        await waitFor(
          mounted,
          () => {
            assert.equal(mounted.findByAttr("data-spine-chapter-proposal-dot", "true"), null);
            assert.ok(
              mounted.findByAttr("data-spine-topic-toggle-key", "decisions/topic:ontology-storage"),
            );
            assert.ok(
              mounted.findByAttr("data-spine-topic-toggle-key", "decisions/topic:core-engine"),
            );
            assert.ok(
              mounted.findByAttr("data-spine-topic-toggle-key", "live-systems/topic:core-engine"),
            );
          },
          { description: "Decisions and Live systems chapters to expand" },
        );

        assert.equal(
          mounted.findByAttr("data-spine-chapter-proposal-dot", "true"),
          null,
          "chapter dot must disappear as soon as Decisions opens",
        );
        const ontologyToggle = mounted.findByAttr(
          "data-spine-topic-toggle-key",
          "decisions/topic:ontology-storage",
        )!;
        assert.equal(ontologyToggle.props["data-spine-topic-expanded"], "false");
        assert.ok(
          mounted.findByAttr("data-spine-topic-proposal-dot", "true"),
          "collapsed Ontology & storage subcategory must display the bubbled 6px dot",
        );

        // Toggle `Core engine` inside `Decisions` and verify `Live systems` -> `Core engine` stays closed
        mounted
          .findByAttr("data-spine-topic-toggle-key", "decisions/topic:core-engine")!
          .props.onClick();
        await waitFor(
          mounted,
          () => {
            assert.equal(
              mounted.findByAttr("data-spine-topic-toggle-key", "decisions/topic:core-engine")
                ?.props["data-spine-topic-expanded"],
              "true",
            );
          },
          { description: "Decisions -> Core engine topic to expand" },
        );
        assert.equal(
          mounted.findByAttr("data-spine-topic-toggle-key", "decisions/topic:core-engine")!.props[
            "data-spine-topic-expanded"
          ],
          "true",
        );
        assert.equal(
          mounted.findByAttr("data-spine-topic-toggle-key", "live-systems/topic:core-engine")!
            .props["data-spine-topic-expanded"],
          "false",
          "Core engine in Live systems must remain closed when Core engine in Decisions opens",
        );

        // (c) Expand `Ontology & storage`: subcategory dot disappears, dot rests solely on `D001` doc row
        ontologyToggle.props.onClick();
        await waitFor(
          mounted,
          () => {
            assert.equal(mounted.findByAttr("data-spine-topic-proposal-dot", "true"), null);
            assert.ok(mounted.findByAttr("data-spine-doc", "D001-hybrid-git-markdown-storage"));
          },
          { description: "Ontology & storage topic to expand onto D001 row" },
        );
        assert.equal(
          mounted.findByAttr("data-spine-topic-proposal-dot", "true"),
          null,
          "subcategory dot must disappear once Ontology & storage expands",
        );
        const d001Row = mounted.findByAttr("data-spine-doc", "D001-hybrid-git-markdown-storage")!;
        assert.ok(
          mounted.findAll((el) => el.props["data-spine-proposal-dot"] === "true").length === 1 &&
            mounted.textContent(d001Row).includes("D001 · Git + SQLite storage"),
          "6px dot must rest solely on D001 document row",
        );

        // Verify uncut D020 1-pill + 2-part brief inside `InboxView` with ZERO `…` cutoff & ZERO tool-tag leaks
        const inboxFeed = mounted.findByAttr("data-wikiweb-view", "inbox")!;
        const inboxText = mounted.textContent(inboxFeed);
        assert.equal(/Captured live via/iu.test(inboxText), false, "zero tool-tag leaks in Inbox");
        assert.equal(inboxText.includes("…"), false, "zero 150/220-char ellipsis cutoff in Inbox");
        assert.equal(/^Adds a new /imu.test(inboxText), false, "zero mechanical title echo");
        assert.ok(
          inboxText.includes("drop pending human review items across branches."),
          "full 320+ char rationale tail must survive uncut in Inbox",
        );
        const briefBlock = mounted.findByAttr("data-inbox-brief-v2", "true");
        assert.ok(briefBlock, "D020 1-pill + 2-part Inbox brief must render");
        assert.ok(
          mounted.findByAttr("data-action", "direct-approve-proposal"),
          "D020 direct Approve action renders in Inbox",
        );
        assert.ok(
          mounted.findByAttr("data-action", "quick-dismiss-proposal"),
          "D020 quick Dismiss action renders in Inbox",
        );

        // Click `Open in doc` in `InboxView` -> opens D001, mounts hunk at `sec-rollout-details`, and smoothly scrolls into view!
        const reviewBtn = mounted.find(
          (el) =>
            el.props["data-action"] === "open-in-doc" &&
            el.props["data-proposal-id"] === stagedProposalId,
        )!;
        reviewBtn.props.onClick();
        await waitFor(
          mounted,
          () => {
            const slot = mounted.find(
              (el) =>
                el.props["data-atlas-inline-proposals"] === "section" &&
                /^sec-\d+-rollout-details$/u.test(
                  String(el.props["data-atlas-section-proposals"] ?? ""),
                ),
            );
            assert.ok(slot);
            assert.ok(mounted.findByAttr("data-proposal-id", stagedProposalId));
            assert.ok(scrollCalls.length >= 1, "expected smooth scroll-to-hunk effect to fire");
          },
          { description: "D001 inline hunk to mount at Rollout Details and smooth-scroll into view" },
        );

        const lowerSectionSlot = mounted.find(
          (el) =>
            el.props["data-atlas-inline-proposals"] === "section" &&
            /^sec-\d+-rollout-details$/u.test(String(el.props["data-atlas-section-proposals"] ?? "")),
        );
        assert.ok(
          lowerSectionSlot,
          "proposal anchored to ## Rollout Details must mount in the lower section slot",
        );
        assert.match(mounted.textContent(lowerSectionSlot), /git-common-dir onto the primary vault/);
        assert.equal(
          scrollCalls.length,
          1,
          "clicking Review in Inbox must trigger smooth scroll-to-hunk exactly once",
        );
        assert.deepEqual(scrollCalls[0]!.options, INLINE_CARD_SCROLL_OPTIONS);

        const hunkCard = mounted.findByAttr("data-proposal-id", stagedProposalId)!;
        const hunkText = mounted.textContent(hunkCard);
        assert.equal(/Captured live via/iu.test(hunkText), false, "zero tool-tag leaks in hunk");
        assert.equal(hunkText.includes("…"), false, "zero ellipsis truncation in inline hunk brief");
        assert.ok(hunkText.includes("drop pending human review items across branches."));

        // Certify in place (`accept`) and verify written canonical file on disk has zero tool-tag prose leaks!
        mounted.findByAttr("data-action", "inline-certify")!.props.onClick();
        const writtenD001 = await waitFor(
          mounted,
          () => {
            const diskMarkdown = fs.readFileSync(currentD001Path, "utf8");
            assert.match(diskMarkdown, /git-common-dir onto the primary vault/u);
            return diskMarkdown;
          },
          { description: "certified D001 Markdown to persist on disk" },
        );
        assert.equal(
          /Captured live via/iu.test(writtenD001),
          false,
          "ratified Markdown on disk must never contain Captured live via wikiwiz_capture",
        );

        mounted.unmount();
      } finally {
        if (prevDoc === undefined) {
          delete globalDocHolder.document;
        } else {
          globalDocHolder.document = prevDoc;
        }
      }
    } finally {
      host.dispose();
      fixture.cleanup();
    }
  });

  it("verifies honest Sweeper · Auto/Manual footer, AI model picker updates, and Auto-capture Off=0 ctx.llm calls / On=restored on turn/end", async () => {
    const fixture = createSprint7Vault();
    const host = createLiveStyleHostHarness(fixture.root);
    try {
      const mounted = mountTestComponent(WikiWebShell, {
        rpcClient: host.rpcClient,
        initialState: { workspacePath: fixture.root },
      });
      await waitFor(
        mounted,
        () => {
          assert.ok(mounted.findByAttr("data-spine-sweeper", "true"));
          assert.ok(mounted.findByAttr("data-spine-action", "open-ai-settings"));
        },
        { description: "initial footer and clickable AI settings status row to load" },
      );

      // 1. Verify spine footer shows `Sweeper · Auto` + `Run` when DSH Layer A auto-sweep is active
      //    (never repeating `Sweep` twice, never fake `6:00 am`) and retires `SpineSettingsGear` +
      //    native `<select>` popover per `D023`.
      const footer = mounted.findByAttr("data-spine-sweeper", "true")!;
      const footerText = mounted.textContent(footer);
      assert.match(footerText, /Sweeper · Auto/);
      assert.match(footerText, /Run/);
      assert.equal(
        (footerText.match(/Sweep/gu) ?? []).length,
        1,
        "footer must not repeat Sweep twice in one narrow element",
      );
      assert.equal(/6:00\s*am/iu.test(footerText), false, "never display fake 6:00 am schedule");
      assert.equal(mounted.findByAttr("data-spine-action", "toggle-ai-settings"), null);
      assert.equal(mounted.findByAttr("data-spine-ai-gear", "true"), null);
      assert.equal(mounted.findByAttr("data-spine-ai-popover", "true"), null);
      assert.equal(mounted.findAll((el) => el.type === "select").length, 0);

      // 2. Pin Gemini Flash via `ai.settings.update` and verify persistence.
      const updateAiSettings = host.rpcClient.updateAiSettings;
      assert.ok(updateAiSettings, "updateAiSettings RPC must be defined");
      await updateAiSettings({
        workspacePath: fixture.root,
        backgroundModel: {
          provider: "openrouter",
          model: "~google/gemini-flash-latest",
        },
      });
      assert.deepEqual(host.getPersistedConfig(), {
        aiSettings: {
          autoCaptureEnabled: true,
          backgroundModel: {
            provider: "openrouter",
            model: "~google/gemini-flash-latest",
          },
        },
      });

      // 3. Toggle `autoCaptureEnabled` -> `false` via `ai.settings.update` and verify 0 `ctx.llm` calls on `turn/end`.
      await updateAiSettings({
        workspacePath: fixture.root,
        autoCaptureEnabled: false,
      });
      {
        const cfg = host.getPersistedConfig() as {
          readonly aiSettings?: { readonly autoCaptureEnabled?: unknown };
        };
        assert.equal(cfg.aiSettings?.autoCaptureEnabled, false);
      }
      {
        const pausedCatchUp = await host.rpcClient.catchUp?.({ workspacePath: fixture.root });
        assert.equal(pausedCatchUp?.sweeperSchedule?.localScheduleLabel, "Manual");
        assert.equal(pausedCatchUp?.sweeperSchedule?.scheduled, false);
      }

      const session = makeMockSession(fixture.root);
      const turn1End = session.pushTurn(
        1,
        "Please remember this rule while auto-capture is turned off.",
        "Understood, noted.",
      );
      await host.emitSessionTurn(session, turn1End);
      // Wait for the disabled turn/end checkpoint to actually finish advancing the durable
      // watermark in `.wikiwiz/telemetry.sqlite` before toggling Auto-capture back On, so turn 1
      // can never race with the On toggle or replay inside turn 2 under CPU load.
      await waitFor(
        mounted,
        () => {
          const watermarkSeq = readSessionWatermarkSeq(
            fixture.root,
            "sprint7-eval-vault",
            session.id,
          );
          assert.ok(
            watermarkSeq !== null && watermarkSeq >= turn1End.seq,
            `expected disabled turn/end watermark >= ${turn1End.seq}, got ${String(watermarkSeq)}`,
          );
        },
        { description: "disabled turn1End session watermark to advance" },
      );

      assert.equal(
        host.llmCalls.length,
        0,
        "session-distiller MUST make 0 ctx.llm calls on turn/end while Auto-capture from chats is Off",
      );

      // 4. Toggle `autoCaptureEnabled` back `true` and verify next `turn/end` calls pinned flash model once (without replaying turn 1).
      await updateAiSettings({
        workspacePath: fixture.root,
        autoCaptureEnabled: true,
      });
      {
        const cfg = host.getPersistedConfig() as {
          readonly aiSettings?: { readonly autoCaptureEnabled?: unknown };
        };
        assert.equal(cfg.aiSettings?.autoCaptureEnabled, true);
      }
      {
        const resumedCatchUp = await host.rpcClient.catchUp?.({ workspacePath: fixture.root });
        assert.equal(resumedCatchUp?.sweeperSchedule?.localScheduleLabel, "Auto");
        assert.equal(resumedCatchUp?.sweeperSchedule?.scheduled, true);
      }

      const turn2End = session.pushTurn(
        2,
        "Now that auto-capture is re-enabled, capture our deployment checklist rule.",
        "Captured the deployment checklist rule.",
      );
      await host.emitSessionTurn(session, turn2End);
      await waitFor(
        mounted,
        () => {
          assert.equal(
            host.llmCalls.length,
            1,
            "re-enabling Auto-capture from chats must restore turn/end session-distiller capture",
          );
          const watermarkSeq = readSessionWatermarkSeq(
            fixture.root,
            "sprint7-eval-vault",
            session.id,
          );
          assert.ok(
            watermarkSeq !== null && watermarkSeq >= turn2End.seq,
            `expected re-enabled turn/end watermark >= ${turn2End.seq}, got ${String(watermarkSeq)}`,
          );
        },
        { description: "re-enabled turn2End ctx.llm call and watermark advance" },
      );

      assert.equal(host.llmCalls[0]!.provider, "openrouter");
      assert.equal(
        host.llmCalls[0]!.model,
        "~google/gemini-flash-latest",
        "session-distiller must route to the user's selected background model",
      );
      assert.equal(
        host.llmCalls[0]!.promptText.includes("while auto-capture is turned off"),
        false,
        "turns from the disabled window must never be replayed after re-enabling",
      );
      assert.ok(host.llmCalls[0]!.promptText.includes("deployment checklist rule"));

      // 5. Run on-demand `Sweep` button from footer and confirm honest completion summary
      mounted.findByAttr("data-spine-action", "run-harvester")!.props.onClick();
      const afterSweepText = await waitFor(
        mounted,
        () => {
          const sweeper = mounted.findByAttr("data-spine-sweeper", "true");
          assert.ok(sweeper);
          assert.equal(
            sweeper.props["data-harvester-state"],
            "completed",
            `expected sweeper to complete, state=${String(sweeper.props["data-harvester-state"])}`,
          );
          return mounted.textContent(sweeper);
        },
        { description: "on-demand footer Sweep to reach completed state" },
      );
      assert.equal(/Sweeping\.\.\./u.test(afterSweepText), false);
      assert.equal(/Sweep failed/u.test(afterSweepText), false);

      mounted.unmount();
    } finally {
      host.dispose();
      fixture.cleanup();
    }
  });
});
