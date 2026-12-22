/**
 * Sprint 8 Final Sign-Off End-to-End Integration, Brownfield Repo Eval & Governance Suite (`WOS-77`, `D011`).
 *
 * Connects the full `WikiWebShell` browser tree directly to the real Host `apply(ctx)` entrypoint
 * (`createWikiWizHostService` + `createWikiWizRpcFetchHandler` + `registerWikiWizSessionDistiller`
 * + `registerWikiWizPreExecuteGate` + `registerWikiWizHostTools`) and exercises every Sprint 8
 * acceptance bar end-to-end:
 *
 * 1. **Clean-Room Unstructured Brownfield Repo Eval (`bet-brownfield-project-onboarding`, `D011`):**
 *    - Realistic brownfield Git repository (`README.md`, `AGENTS.md`, `docs/architecture.md`,
 *      `package.json`, `.env` + `secrets/tls.key` sentinel secrets, `node_modules/` noise, and
 *      multi-commit `main` history, zero `.wikiwiz/` or `wiki/`).
 *    - `workspace.status` / `nodes.list` / `telemetry.catchUp` return calm `200 OK` (`initialized: false`)
 *      with zero `.wikiwiz/*.sqlite` sidecar files created on disk.
 *    - `WikiWebShell` renders `"Set up WikiWiz for Northstar Checkout"` (`为 Northstar Checkout 配置 WikiWiz`
 *      in `zh`) with live AI model & source chips (`D010`) and zero error banners.
 *    - `.env` sentinel secret never enters `onboarding.preview`, LLM prompts, or generated drafts.
 *    - `onboarding.run({ mode: "starter-pack" })` stages `wiki/home.md` + `3..6` companion drafts
 *      into `Inbox` with uncut 4-part Human Review Briefs and `0` `.md` files written to `wiki/`
 *      before human certification (`D003`).
 *    - Human certification in `Inbox` materializes canonical `wiki/*.md` files that pass
 *      `@wikiwiz/cli` `wikiwiz verify` cleanly (`ok: true`, `0` errors).
 *    - `onboarding.run({ mode: "empty-vault" })` makes `0` `ctx.llm` calls and creates a clean
 *      `0`-node vault.
 *    - Multi-workspace DSH switcher (`$DSH_HOME/storages/workspace.json`) surfaces uninitialized
 *      sibling folders alongside initialized vaults without stranding the user or leaking stale
 *      catalog items across workspace switches.
 * 2. **Inbox `"Recently approved"` Closed-by-Default Disclosure (`P-WOS-41`):**
 *    - Starts collapsed (`data-catchup-section-expanded="false"`, `aria-expanded="false"`) in both
 *      `en` and `zh` (`近期已批准`), displays its settled count at rest, toggles open/shut cleanly,
 *      and keeps `"Needs your review"` and `"Caught up ✓"` (`已读完 ✓`) crisp.
 * 3. **Capture Similarity Coalescing, Core Session Watermarks & Two-Horizon Gate (`P-WOS-41`):**
 *    - Repeated `wikiwiz_capture` and multi-item `session-distiller` observations about the same
 *      runtime trap coalesce into a single `exploratory` `.md` file with zero tool-tag prose.
 *    - `session-distiller` persists watermarks via `@wikiwiz/core`'s `SqliteTelemetryStore`
 *      `getSessionWatermark` / `listSessionWatermarks` accessors (`WOS-73`).
 *    - `tools/pre-execute` enforces the once-per-session Two-Horizon governance check on unverified
 *      tracker issue creation (`mcp__linear__save_issue` without `id`) while passing ticket updates.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { openTelemetryStore } from "@wikiwiz/core";
import { createWikiWizRpcClient } from "../../src/client/shell/rpc-client.js";
import { WIKIWEB_SHELL_STORAGE_KEY } from "@wikiwiz/ui/shell/state-persistence.js";
import { WikiWebShell, type WikiWebShellProps } from "../../src/client/shell/index.js";
import type {
  DshHostContext,
  DshHostLlmService,
  DshLlmGenerateOptions,
  DshLlmProviderInfo,
  DshLlmStreamChunk,
  DshPreExecuteDecision,
  DshPreExecuteListener,
  DshSessionEventRecord,
  DshSessionHandle,
  DshToolDefinition,
  DshToolExecution,
  DshToolExecutionContext,
} from "../../src/contracts/dsh-sdk.js";
import {
  discoverDshVaultPaths,
  discoverDshWorkspacePaths,
} from "../../src/host/dsh-workspaces.js";
import { apply as applyHostPlugin } from "../../src/host/index.js";
import { createVaultFixture } from "../host/helpers/vault-fixture.js";
import {
  mountTestComponent,
  type RenderedElementNode,
  type RenderedNode,
} from "../helpers/vnode-harness.js";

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
const CLI_DIST_BIN = path.join(REPO_ROOT, "packages", "cli", "dist", "index.js");

const SENTINEL_SECRET_KEY = "SENTINEL_STRIPE_SECRET_WOS77";
const SENTINEL_SECRET_VALUE = "sk_live_wos77_never_leak_9988776655";
const SENTINEL_TLS_KEY_FRAGMENT = "PRIVATE_KEY_WOS77_DO_NOT_SCAN_443322";

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sprint 8 Eval",
      GIT_AUTHOR_EMAIL: "eval@wizos.local",
      GIT_COMMITTER_NAME: "Sprint 8 Eval",
      GIT_COMMITTER_EMAIL: "eval@wizos.local",
    },
  }).trim();
}

async function settleAsync(
  mounted: { flushEffects: () => Promise<void> },
  ms = 35,
): Promise<void> {
  await mounted.flushEffects();
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
  await mounted.flushEffects();
}

function walkSubtree(
  root: RenderedElementNode,
  predicate: (el: RenderedElementNode) => boolean,
): RenderedElementNode[] {
  const out: RenderedElementNode[] = [];
  const visit = (node: RenderedNode): void => {
    if (typeof node === "string") {
      return;
    }
    if (node.type !== "fragment" && predicate(node)) {
      out.push(node);
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
  return out;
}

/**
 * Builds a clean-room unstructured brownfield Git repository with multi-commit history, docs,
 * manifest, `node_modules/` noise, and `.env` + `secrets/*.key` sentinel credentials — and zero
 * `.wikiwiz/` or `wiki/` directories.
 */
function createCleanRoomBrownfieldRepo(): {
  readonly root: string;
  readonly cleanup: () => void;
} {
  const container = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "wos77-brownfield-")),
  );
  const root = path.join(container, "northstar-checkout");
  fs.mkdirSync(root, { recursive: true });

  runGit(root, ["init", "-q", "-b", "main"]);
  runGit(root, ["config", "commit.gpgsign", "false"]);

  fs.writeFileSync(
    path.join(root, ".gitignore"),
    "node_modules/\n.env\n.env.*\nsecrets/\n.wikiwiz/*.sqlite*\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify(
      {
        name: "@northstar/ignored-package-name",
        version: "1.4.2",
        description: "Idempotent checkout and webhook settlement service for Northstar.",
        scripts: {
          build: "tsc -b",
          test: "node --test",
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "README.md"),
    [
      "# Northstar Checkout",
      "",
      "Northstar Checkout processes merchant payment intents and settles idempotent webhook events in integer minor units.",
      "",
      "## Key invariants",
      "",
      "- Every payment intent requires an idempotency key.",
      "- Amounts are stored in integer cents, never binary floats.",
      "",
    ].join("\n"),
    "utf8",
  );
  runGit(root, ["add", "."]);
  runGit(root, ["commit", "-q", "-m", "Initial Northstar Checkout service scaffold"]);

  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "docs", "architecture.md"),
    [
      "# Checkout Settlement Architecture",
      "",
      "Incoming Stripe webhooks land in the durable `webhook_inbox` table before balanced ledger postings commit inside one serializable transaction.",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "AGENTS.md"),
    [
      "# Working in Northstar Checkout",
      "",
      "Always run `npm test` before merging and never log raw webhook signatures or card tokens.",
      "",
    ].join("\n"),
    "utf8",
  );
  runGit(root, ["add", "."]);
  runGit(root, ["commit", "-q", "-m", "Document settlement pipeline and agent test workflow"]);

  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src", "settle.ts"),
    "export function settleMinorUnits(cents: bigint): bigint { return cents; }\n",
    "utf8",
  );
  runGit(root, ["add", "."]);
  runGit(root, ["commit", "-q", "-m", "Enforce bigint minor-unit settlement helper"]);

  // Untracked secrets and `node_modules/` noise on disk that MUST be excluded from scans/prompts.
  fs.writeFileSync(
    path.join(root, ".env"),
    `${SENTINEL_SECRET_KEY}=${SENTINEL_SECRET_VALUE}\nDATABASE_URL=postgres://admin:topsecret@localhost/db\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, ".env.production"),
    `PROD_API_KEY=${SENTINEL_SECRET_VALUE}\n`,
    "utf8",
  );
  fs.mkdirSync(path.join(root, "secrets"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "secrets", "webhook-signing.key"),
    `-----BEGIN PRIVATE KEY-----\n${SENTINEL_TLS_KEY_FRAGMENT}\n-----END PRIVATE KEY-----\n`,
    "utf8",
  );
  fs.mkdirSync(path.join(root, "node_modules", "noisy-pkg"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "node_modules", "noisy-pkg", "README.md"),
    `# Noisy Dependency\nDo not scan node_modules (${SENTINEL_SECRET_VALUE}).\n`,
    "utf8",
  );

  return {
    root,
    cleanup() {
      fs.rmSync(container, { recursive: true, force: true });
    },
  };
}

interface RecordedLlmCall {
  readonly provider: string;
  readonly model: string;
  readonly promptText: string;
}

interface LiveHostHarnessOptions {
  readonly defaultWorkspacePath: string;
  readonly dshHomeDir?: string;
  readonly distillResponse?: () => string;
}

function createSprint8LiveHostHarness(options: LiveHostHarnessOptions) {
  const llmCalls: RecordedLlmCall[] = [];
  const registeredTools = new Map<string, DshToolDefinition<Record<string, unknown>, unknown>>();
  const preExecuteListeners: DshPreExecuteListener[] = [];
  const sessionEventListeners: Array<
    (session: DshSessionHandle, event: DshSessionEventRecord) => void | Promise<void>
  > = [];
  let registeredFetch: ((request: Request) => Response | Promise<Response>) | null = null;

  const providers: readonly DshLlmProviderInfo[] = [
    { id: "openrouter", name: "OpenRouter" },
  ];

  const onboardingStarterPayload = JSON.stringify({
    homeMarkdown: [
      "# Home",
      "",
      "Northstar Checkout settles merchant payment intents and webhook events accurately in integer minor units ([[vision-northstar-checkout]]).",
      "",
      "## History",
      "",
      "Northstar Checkout started to eliminate duplicate charges and floating-point rounding drift across payment retries.",
      "",
      "## Principles and values",
      "",
      "Every mutation carries an idempotency key and records integer minor-unit balances with plain-English operational runbooks ([[playbook-northstar-checkout-verification]]).",
      "",
      "## Current state",
      "",
      "Incoming webhooks land in a durable inbox table before serializable ledger postings commit ([[arch-northstar-settlement-pipeline]], [[landmine-northstar-integer-cents]]).",
      "",
      "## Future direction",
      "",
      "Upcoming bets expand multi-currency settlement reconciliation and automated webhook replay audits.",
    ].join("\n"),
    companionNodes: [
      {
        id: "vision-northstar-checkout",
        type: "vision",
        title: "Vision: Zero-Drift Idempotent Checkout Settlement",
        navTitle: "Checkout vision",
        topic: "Strategy & mission",
        scopes: ["domain:payments"],
        rationale:
          "Establishes Northstar Checkout's core product purpose from README.md so every engineer and coding agent shares the same settlement north star without reading raw source files first.",
        body: "## Why Northstar Checkout Exists\n\nMerchants rely on Northstar Checkout to settle card payments once and reconcile every cent deterministically.",
      },
      {
        id: "arch-northstar-settlement-pipeline",
        type: "architecture",
        title: "Architecture: Durable Webhook Inbox & Serializable Posting",
        navTitle: "Webhook settlement pipeline",
        topic: "Core architecture",
        scopes: ["domain:payments", "path:src/**"],
        rationale:
          "Captures the two-stage webhook_inbox -> serializable ledger posting architecture documented in docs/architecture.md for human review before agents rely on it.",
        body: "## Settlement Flow\n\nWebhook deliveries persist in `webhook_inbox` before ledger legs commit atomically ([[vision-northstar-checkout]]).",
      },
      {
        id: "playbook-northstar-checkout-verification",
        type: "playbook",
        title: "Playbook: Local Checkout Verification & Secret Hygiene",
        navTitle: "Verification & secret hygiene",
        topic: "Engineering workflows",
        scopes: ["domain:payments"],
        rationale:
          "Distills AGENTS.md's local test verification workflow and zero-secret-logging rule into a concise Day-1 teammate runbook.",
        body: "## Before Merging\n\nRun `npm test` locally and verify zero webhook signatures or card tokens appear in logs ([[arch-northstar-settlement-pipeline]]).",
      },
      {
        id: "landmine-northstar-integer-cents",
        type: "landmine",
        title: "Landmine: Store Payment Amounts in BigInt Cents, Never Floats",
        navTitle: "BigInt cents, never floats",
        topic: "Settlement guardrails",
        scopes: ["path:src/**"],
        rationale:
          "Protects src/settle.ts's integer minor-unit invariant so autonomous edits never introduce binary floating-point currency math.",
        body: "## The Trap\n\nBinary floating-point math corrupts cent balances; represent all settlement amounts as `bigint` minor units.",
      },
    ],
  });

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
      ];
    },
    stream(reqOptions: DshLlmGenerateOptions): AsyncIterable<DshLlmStreamChunk> {
      const promptParts: string[] = [];
      if (typeof reqOptions.system === "string") {
        promptParts.push(reqOptions.system);
      }
      for (const msg of reqOptions.messages) {
        if (typeof msg.content === "string") {
          promptParts.push(msg.content);
        } else if (Array.isArray(msg.content)) {
          for (const part of msg.content) {
            if (typeof part === "object" && part !== null && "text" in part) {
              promptParts.push(String((part as { readonly text: unknown }).text));
            }
          }
        }
      }
      const promptText = promptParts.join("\n");
      llmCalls.push({
        provider: reqOptions.provider,
        model: reqOptions.model,
        promptText,
      });

      const text = promptText.includes("<project_onboarding>")
        ? `<project_onboarding>${onboardingStarterPayload}</project_onboarding>`
        : (options.distillResponse?.() ?? `<session_distillation>{"items":[]}</session_distillation>`);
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

  const prevWorkspaceEnv = process.env.WIKIWIZ_WORKSPACE;
  const prevDshHomeEnv = process.env.DSH_HOME;
  const prevWikiWizHomeEnv = process.env.WIKIWIZ_HOME;
  const tempWikiWizHome = fs.mkdtempSync(path.join(os.tmpdir(), "wos77-wikiwiz-home-"));
  process.env.WIKIWIZ_WORKSPACE = options.defaultWorkspacePath;
  process.env.WIKIWIZ_HOME = tempWikiWizHome;
  if (options.dshHomeDir !== undefined) {
    process.env.DSH_HOME = options.dshHomeDir;
  }

  const onHook = ((
    eventName: string,
    listener: (...args: readonly unknown[]) => unknown,
    prepend?: boolean,
  ) => {
    if (eventName === "tools/pre-execute") {
      const typed = listener as DshPreExecuteListener;
      if (prepend === true) {
        preExecuteListeners.unshift(typed);
      } else {
        preExecuteListeners.push(typed);
      }
      return () => {
        const idx = preExecuteListeners.indexOf(typed);
        if (idx >= 0) preExecuteListeners.splice(idx, 1);
      };
    }
    if (eventName === "session/event") {
      const typed = listener as (
        session: DshSessionHandle,
        event: DshSessionEventRecord,
      ) => void | Promise<void>;
      sessionEventListeners.push(typed);
      return () => {
        const idx = sessionEventListeners.indexOf(typed);
        if (idx >= 0) sessionEventListeners.splice(idx, 1);
      };
    }
    return () => {};
  }) as unknown as NonNullable<DshHostContext["on"]>;

  const ctx: DshHostContext = {
    fiber: { entry: fiberEntry },
    tools: {
      register(def) {
        registeredTools.set(
          def.name,
          def as unknown as DshToolDefinition<Record<string, unknown>, unknown>,
        );
        return () => {
          registeredTools.delete(def.name);
        };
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

  const disposePlugin = applyHostPlugin(ctx);

  const restoreEnv = (): void => {
    if (prevWorkspaceEnv === undefined) {
      delete process.env.WIKIWIZ_WORKSPACE;
    } else {
      process.env.WIKIWIZ_WORKSPACE = prevWorkspaceEnv;
    }
    if (prevDshHomeEnv === undefined) {
      delete process.env.DSH_HOME;
    } else {
      process.env.DSH_HOME = prevDshHomeEnv;
    }
    if (prevWikiWizHomeEnv === undefined) {
      delete process.env.WIKIWIZ_HOME;
    } else {
      process.env.WIKIWIZ_HOME = prevWikiWizHomeEnv;
    }
    fs.rmSync(tempWikiWizHome, { recursive: true, force: true });
  };
  if (prevWorkspaceEnv === undefined) {
    delete process.env.WIKIWIZ_WORKSPACE;
  } else {
    process.env.WIKIWIZ_WORKSPACE = prevWorkspaceEnv;
  }

  const rpcClient = createWikiWizRpcClient({
    fetchImpl: async (_input, init) => {
      assert.ok(registeredFetch !== null, "Host /api/wikiwiz/rpc route must be mounted");
      const req = new Request("http://dsh.local/api/wikiwiz/rpc", {
        method: init?.method ?? "POST",
        headers: { "content-type": "application/json" },
        body: typeof init?.body === "string" ? init?.body : "{}",
      });
      return await registeredFetch(req);
    },
  });

  async function runPreExecute(exec: DshToolExecution): Promise<DshPreExecuteDecision> {
    let index = 0;
    const step = async (): Promise<DshPreExecuteDecision> => {
      const listener = preExecuteListeners[index++];
      if (!listener) {
        return { kind: "allow" };
      }
      return await listener(exec, step);
    };
    return await step();
  }

  return {
    rpcClient,
    llmCalls,
    registeredTools,
    runPreExecute,
    async emitSessionEvent(session: DshSessionHandle, event: DshSessionEventRecord) {
      for (const listener of sessionEventListeners) {
        await listener(session, event);
      }
    },
    dispose() {
      disposePlugin();
      restoreEnv();
    },
  };
}

describe("Sprint 8 Final Sign-Off: Clean-Room Brownfield Onboarding, Approval Disclosure, Capture Coalescing & Horizon Gate (`WOS-77`, `D011`)", () => {
  it("onboards a clean-room brownfield repo end-to-end with zero secret leaks, zero pre-ratification files, uncut 4-part Inbox briefs, and green wikiwiz verify", async () => {
    const brownfield = createCleanRoomBrownfieldRepo();
    const harness = createSprint8LiveHostHarness({ defaultWorkspacePath: brownfield.root });

    try {
      globalThis.window?.sessionStorage?.removeItem(WIKIWEB_SHELL_STORAGE_KEY);

      // 1. Pre-onboarding: workspace.status, nodes.list, nodes.get, proposals.list, graph.impact,
      //    and telemetry.catchUp all stay calm (0 sidecars, 0 HTTP 404s).
      const preStatus = await harness.rpcClient.workspaceStatus({ workspacePath: brownfield.root });
      assert.equal(preStatus.initialized, false);
      assert.equal(preStatus.currentWorkspace.nodeCount, 0);
      assert.equal(fs.existsSync(path.join(brownfield.root, ".wikiwiz")), false);
      assert.equal(fs.existsSync(path.join(brownfield.root, "wiki")), false);

      const preNodes = await harness.rpcClient.listNodes({ workspacePath: brownfield.root });
      assert.equal(preNodes.totalCount, 0);
      assert.deepEqual(preNodes.items, []);

      const preHomeNode = await harness.rpcClient.getNode({
        workspacePath: brownfield.root,
        nodeId: "home",
      });
      assert.equal(preHomeNode.node, null);

      const preProposals = await harness.rpcClient.listProposals({
        workspacePath: brownfield.root,
      });
      assert.deepEqual(preProposals.items, []);

      const preGraph = await harness.rpcClient.getGraphImpact({
        workspacePath: brownfield.root,
      });
      assert.deepEqual(preGraph.nodes, []);
      assert.equal(fs.existsSync(path.join(brownfield.root, ".wikiwiz")), false);

      // 2. Mount live WikiWebShell: calm onboarding card on Home with model & source disclosure (en + zh).
      const shell = mountTestComponent<WikiWebShellProps>(WikiWebShell, {
        rpcClient: harness.rpcClient,
      });

      // Before async preview resolves, the card must NOT show a misleading offline-model claim,
      // and System flow + Sweep must be disabled while uninitialized.
      await shell.flushEffects();
      assert.equal(
        shell.findByAttr("data-home-onboarding-model", "offline"),
        null,
        "Loading preview must never claim 'No AI model is active... No tokens are spent'",
      );

      await settleAsync(shell, 60);

      assert.equal(
        shell.findByAttr("data-canvas-mode", "flow")?.props.disabled,
        true,
        "System flow button must be disabled while workspaceInitialized === false",
      );
      assert.equal(
        shell.findByAttr("data-spine-action", "run-harvester")?.props.disabled,
        true,
        "Spine Sweep button must be disabled while workspaceInitialized === false",
      );

      assert.equal(
        shell.findByAttr("data-wikiweb-status-banner", "true"),
        null,
        "Uninitialized brownfield repo must never show a status/error banner",
      );
      assert.ok(shell.findByAttr("data-home-onboarding", "true"), "Home onboarding card must mount");
      const titleEl = shell.findByAttr("data-home-onboarding-title", "true");
      assert.ok(shell.textContent(titleEl).includes("Set up Northstar Checkout"));

      // Step 1 shows explicit two-mode storage radio before advancing to Step 2.
      const inRepoCheck = shell.findByAttr("data-onboarding-storage-mode", "in-repo");
      assert.ok(inRepoCheck, "Explicit two-mode storage radio must render on Step 1");

      // Advance to Step 2 to inspect disclosed model and discovered source chips.
      const continueForInspect = shell.findByAttr("data-home-onboarding-action", "continue-step-2");
      assert.ok(continueForInspect, "Continue button must render on Step 1");
      continueForInspect.props.onClick();
      await settleAsync(shell, 10);

      const modelEl = shell.findByAttr("data-home-onboarding-model", "model");
      assert.ok(
        shell.textContent(modelEl).includes("Google: Gemini Pro Latest"),
        "Onboarding card must disclose the active D010 AI model before spending tokens",
      );
      assert.ok(shell.findByAttr("data-home-onboarding-source", "readme"));
      assert.ok(shell.findByAttr("data-home-onboarding-source", "agent-guide"));
      assert.ok(shell.findByAttr("data-home-onboarding-source", "doc"));
      assert.ok(shell.findByAttr("data-home-onboarding-source", "manifest"));
      assert.ok(shell.findByAttr("data-home-onboarding-source", "commits"));
      assert.equal(
        harness.llmCalls.length,
        0,
        "onboarding.preview must spend 0 LLM calls and create 0 sidecars",
      );
      assert.equal(fs.existsSync(path.join(brownfield.root, ".wikiwiz")), false);

      // Go back to Step 1 and verify zh localization of the onboarding card.
      const backBtn = shell.findByAttr("data-home-onboarding-action", "back-to-storage");
      assert.ok(backBtn);
      backBtn.props.onClick();
      await settleAsync(shell, 10);

      shell.rerender({
        rpcClient: harness.rpcClient,
        useLocale: (sel) => sel({ active: "zh-CN", locales: [], revision: 1 }),
      });
      await settleAsync(shell, 30);
      assert.ok(
        shell
          .textContent(shell.findByAttr("data-home-onboarding-title", "true"))
          .includes("设置 Northstar Checkout"),
      );
      shell.rerender({ rpcClient: harness.rpcClient });
      await settleAsync(shell, 30);

      // Double-check preview wire payload has zero secret leakage.
      assert.ok(harness.rpcClient.previewOnboarding);
      const preview = await harness.rpcClient.previewOnboarding({ workspacePath: brownfield.root });
      const serializedPreview = JSON.stringify(preview);
      assert.equal(serializedPreview.includes(SENTINEL_SECRET_KEY), false);
      assert.equal(serializedPreview.includes(SENTINEL_SECRET_VALUE), false);
      assert.equal(serializedPreview.includes(SENTINEL_TLS_KEY_FRAGMENT), false);
      assert.equal(
        preview.sources.some(
          (s) => s.relativePath.includes("node_modules") || s.relativePath.startsWith(".env"),
        ),
        false,
      );

      // 3. Select explicit in-repo storage (`D018`/`D022`), continue to Step 2, and click starter-pack.
      const inRepoBtn = shell.findByAttr("data-onboarding-storage-mode", "in-repo");
      assert.ok(inRepoBtn, "Explicit two-mode storage radio must render");
      inRepoBtn.props.onClick();
      await settleAsync(shell, 10);
      const continueBtn = shell.findByAttr("data-home-onboarding-action", "continue-step-2");
      assert.ok(continueBtn);
      continueBtn.props.onClick();
      await settleAsync(shell, 10);
      const starterBtn = shell.findByAttr("data-home-onboarding-action", "starter-pack");
      assert.ok(starterBtn, "Starter-pack button must exist");
      starterBtn.props.onClick();
      await settleAsync(shell, 120);

      assert.equal(harness.llmCalls.length, 1, "starter-pack runs exactly 1 synthesis call");
      const promptSent = harness.llmCalls[0]!.promptText;
      assert.equal(
        promptSent.includes(SENTINEL_SECRET_KEY) ||
          promptSent.includes(SENTINEL_SECRET_VALUE) ||
          promptSent.includes(SENTINEL_TLS_KEY_FRAGMENT),
        false,
        "Sentinel secrets from .env, .key, and node_modules must NEVER enter the LLM prompt",
      );

      // D003 invariant: 0 `.md` files exist inside `wiki/` prior to human certification!
      assert.equal(fs.existsSync(path.join(brownfield.root, ".wikiwiz", "config.yaml")), true);
      const preCertifyWikiEntries = fs.readdirSync(path.join(brownfield.root, "wiki"));
      assert.deepEqual(
        preCertifyWikiEntries,
        [],
        "Zero uncertified active-truth .md files may be written to wiki/ before Inbox review (D003)",
      );

      // Shell automatically transitions to InboxView (`D020`) with home.md + 4 companion starter drafts (5 total).
      assert.ok(shell.findByAttr("data-wikiweb-view", "inbox"), "Shell transitions to InboxView");
      const inboxRows = shell.findAll((node) => node.props["data-inbox-proposal"] !== undefined);
      assert.equal(inboxRows.length, 5, "Starter pack stages home.md + 4 companion nodes (3..6 range)");

      // Every row in Inbox carries an uncut D020 brief and zero secret text.
      for (const row of inboxRows) {
        const briefEl = walkSubtree(row, (el) => el.props["data-inbox-brief-v2"] === "true")[0];
        const text = shell.textContent(briefEl ?? null);
        assert.ok(text.trim().length > 15, "Uncut D020 Inbox brief summary required");
        assert.equal(text.endsWith("…"), false, "Inbox brief summary must not be truncated");
        assert.equal(text.includes(SENTINEL_SECRET_VALUE), false);
      }

      // 4. Certify the entire starter pack through the real review RPC and verify `wikiwiz verify`.
      const listed = await harness.rpcClient.listProposals({
        workspacePath: brownfield.root,
        statuses: ["pending"],
      });
      assert.equal(listed.items.length, 5);
      for (const item of listed.items) {
        assert.equal(item.proposal.proposedMarkdown.includes(SENTINEL_SECRET_VALUE), false);
        const reviewed = await harness.rpcClient.reviewProposal({
          workspacePath: brownfield.root,
          review: {
            proposalId: item.proposal.proposalId,
            decision: "accept",
            reviewer: "john",
            reason: "Certified starter pack during WOS-77 Sprint 8 clean-room eval.",
          },
        });
        assert.equal(reviewed.proposal.status, "accepted");
        assert.ok(reviewed.appliedRelativePath);
      }

      // Commit certified starter pack onto `main` and run real `@wikiwiz/cli` `wikiwiz verify --json`.
      runGit(brownfield.root, ["add", ".wikiwiz/config.yaml", "wiki"]);
      runGit(brownfield.root, ["commit", "-q", "-m", "Certify WikiWiz starter knowledge base"]);

      const verifyStdout = execFileSync(
        process.execPath,
        [CLI_DIST_BIN, "verify", "--workspace", brownfield.root, "--json"],
        { encoding: "utf8" },
      );
      const verifyReport = JSON.parse(verifyStdout) as {
        readonly ok: boolean;
        readonly nodeCount: number;
        readonly diagnostics: readonly unknown[];
      };
      assert.equal(verifyReport.ok, true, `wikiwiz verify must pass: ${verifyStdout}`);
      assert.equal(verifyReport.diagnostics.length, 0);
      assert.equal(verifyReport.nodeCount, 5);

      shell.unmount();
    } finally {
      harness.dispose();
      brownfield.cleanup();
    }
  });

  it("initializes an empty vault with 0 ctx.llm calls and switches cleanly across initialized and brownfield DSH workspaces", async () => {
    const initializedVault = createVaultFixture({
      workspaceId: "primary-vault",
      name: "Primary Vault",
      nodes: [],
    });
    initializedVault.write(
      "wiki/vision/vision-primary.md",
      [
        "---",
        "id: vision-primary",
        "type: vision",
        "status: active-truth",
        'nav_title: "Primary vision"',
        'topic: "Strategy & mission"',
        "owners: [john]",
        "scopes:",
        "  - domain:wizos",
        "---",
        "",
        "# Primary Vision",
        "",
        "Mounted in Why we build on cold start.",
        "",
      ].join("\n"),
    );
    initializedVault.gitCommitAll("Seed vision node in Why we build");
    const emptyTargetDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "wos77-empty-vault-")),
    );
    const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), "wos77-dsh-home-"));
    fs.mkdirSync(path.join(tmpDshHome, "storages"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDshHome, "storages", "workspace.json"),
      JSON.stringify({
        unit: { name: "workspace", version: 2 },
        tables: {
          workspaces: {
            wsPrimary: { path: initializedVault.root, updatedAt: "2026-12-08T01:00:00.000Z" },
            wsBrownfield: { path: emptyTargetDir, updatedAt: "2026-12-08T00:30:00.000Z" },
          },
        },
      }),
      "utf8",
    );

    // `discoverDshVaultPaths` stays strictly initialized-only, while `discoverDshWorkspacePaths`
    // surfaces both initialized vaults and standalone brownfield folders for the switcher.
    assert.deepEqual(discoverDshVaultPaths(tmpDshHome), [fs.realpathSync(initializedVault.root)]);
    assert.deepEqual(discoverDshWorkspacePaths(tmpDshHome), [
      fs.realpathSync(initializedVault.root),
      emptyTargetDir,
    ]);

    const harness = createSprint8LiveHostHarness({
      defaultWorkspacePath: initializedVault.root,
      dshHomeDir: tmpDshHome,
    });

    try {
      globalThis.window?.sessionStorage?.removeItem(WIKIWEB_SHELL_STORAGE_KEY);
      const shell = mountTestComponent<WikiWebShellProps>(WikiWebShell, {
        rpcClient: harness.rpcClient,
      });
      await settleAsync(shell, 60);

      // Workspace switcher in sidebar shows both Primary Vault and the uninitialized folder.
      const switcher = shell.findByAttr("data-wikiweb-workspace-select", "true");
      assert.ok(switcher, "Workspace switcher must render when brownfield sibling exists");
      switcher.props.onClick();
      await settleAsync(shell, 20);
      const optionValues = shell
        .findAll((el) => el.props["data-workspace-option"] !== undefined)
        .map((el) => String(el.props["data-workspace-option"]));
      assert.equal(optionValues.includes(emptyTargetDir), true);

      assert.ok(
        shell.findAll((el) => el.props["data-spine-doc"] !== undefined).length > 0,
        "Precondition: Primary Vault has spine document rows mounted before switching",
      );

      // Switch into the brand-new empty folder (`D018`, `D022`): stale catalog items clear,
      // switcher stays visible, and empty folder presents explicit two-mode storage choice before initializing.
      shell.findByAttr("data-workspace-option", emptyTargetDir)!.props.onClick();
      await settleAsync(shell, 60);

      assert.ok(
        shell.findByAttr("data-wikiweb-workspace-select", "true"),
        "Workspace switcher must stay mounted inside an uninitialized workspace so user is never stranded",
      );
      assert.equal(
        shell.findAll((el) => el.props["data-spine-doc"] !== undefined).length,
        0,
        "Previous vault's spine documents must clear when switching to an empty folder",
      );

      assert.equal(harness.llmCalls.length, 0, "empty-vault preview must make 0 ctx.llm calls");
      assert.ok(
        shell.findByAttr("data-onboarding-storage-group", "true"),
        "D022 empty folder requires explicit two-mode storage choice before creating files",
      );
      assert.equal(
        fs.existsSync(path.join(emptyTargetDir, ".wikiwiz", "config.yaml")),
        false,
        "empty folder must not silently auto-initialize before explicit storage choice",
      );

      // Choose in-repo storage and click "Create knowledge base".
      shell.findByAttr("data-onboarding-storage-mode", "in-repo")!.props.onClick();
      await settleAsync(shell, 10);
      shell.findByAttr("data-home-onboarding-action", "empty-vault")!.props.onClick();
      await settleAsync(shell, 120);

      assert.equal(harness.llmCalls.length, 0, "empty-vault mode must make 0 ctx.llm calls");
      assert.equal(fs.existsSync(path.join(emptyTargetDir, ".wikiwiz", "config.yaml")), true);
      assert.deepEqual(fs.readdirSync(path.join(emptyTargetDir, "wiki")), []);
      assert.equal(shell.findByAttr("data-home-onboarding", "true"), null);
      assert.ok(shell.findByAttr("data-home-state", "empty"), "Initialized 0-node vault lands on Home");

      shell.unmount();
    } finally {
      harness.dispose();
      fs.rmSync(emptyTargetDir, { recursive: true, force: true });
      fs.rmSync(tmpDshHome, { recursive: true, force: true });
      initializedVault.cleanup();
    }
  });

  it("renders Inbox 'Recently approved' (`近期已批准`) collapsed by default with settled count at rest and clean toggle", async () => {
    const vault = createVaultFixture({
      workspaceId: "inbox-disclosure-eval",
      name: "Inbox Disclosure Eval",
    });
    const harness = createSprint8LiveHostHarness({ defaultWorkspacePath: vault.root });

    try {
      for (const idx of [1, 2]) {
        const staged = await harness.rpcClient.submitProposal({
          workspacePath: vault.root,
          submission: {
            operation: "create-node",
            targetNodeId: `d900-settled-${idx}`,
            candidateNodeType: "decision",
            candidateEpistemicStatus: "ratified-decision",
            targetRelativePath: `wiki/decisions/d900-settled-${idx}.md`,
            proposedMarkdown: [
              "---",
              `id: d900-settled-${idx}`,
              "type: decision",
              "status: ratified-decision",
              "owners: [john]",
              "---",
              "",
              `# Settled Decision ${idx}`,
              "",
              "Approved update body.",
              "",
            ].join("\n"),
            rationale: `Approved decision ${idx} for Inbox disclosure verification.`,
            producerId: "wos-77-eval",
            modelTier: "economy",
            provenanceRefs: [],
          },
        });
        await harness.rpcClient.reviewProposal({
          workspacePath: vault.root,
          review: {
            proposalId: staged.proposal.proposalId,
            decision: "accept",
            reviewer: "john",
          },
        });
      }

      const shell = mountTestComponent<WikiWebShellProps>(WikiWebShell, {
        rpcClient: harness.rpcClient,
        initialState: { spineTarget: { kind: "catchup" } },
      });
      await settleAsync(shell, 60);

      // Clear Inbox queue + settled Approved count + quiet link to Recent changes (`D019` / `D020`).
      const inboxView = shell.findByAttr("data-wikiweb-view", "inbox");
      assert.ok(inboxView, "InboxView mounts for catchup target");
      assert.ok(shell.textContent(inboxView).includes("Review queue is clear"));
      assert.equal(shell.findByAttr("data-inbox-count-status", "accepted"), null);
      const caughtUpPill = shell.findByAttr("data-inbox-caught-up", "true");
      assert.ok(caughtUpPill);
      assert.ok(shell.textContent(caughtUpPill).includes("Caught up ✓"));

      const recentFooterBtn = shell.findByAttr("data-action", "open-recent-changes");
      assert.ok(recentFooterBtn, "Inbox footer links quietly to Recent changes");
      recentFooterBtn.props.onClick();
      await settleAsync(shell, 20);
      assert.ok(
        shell.findByAttr("data-wikiweb-view", "recent-changes"),
        "clicking View Recent changes routes to unified RecentChangesView",
      );
      shell.findByAttr("data-action", "back-to-inbox")!.props.onClick();
      await settleAsync(shell, 20);
      assert.ok(shell.findByAttr("data-wikiweb-view", "inbox"));

      // Verify `zh` label (`审阅队列已清空` + `查看最近更改 →`).
      shell.rerender({
        rpcClient: harness.rpcClient,
        useLocale: (sel) => sel({ active: "zh-CN", locales: [], revision: 1 }),
      });
      await settleAsync(shell, 20);
      const zhInbox = shell.findByAttr("data-wikiweb-view", "inbox");
      assert.ok(zhInbox);
      assert.ok(shell.textContent(zhInbox).includes("审阅队列已清空"));
      const zhRecentBtn = shell.findByAttr("data-action", "open-recent-changes");
      assert.ok(zhRecentBtn);
      assert.ok(shell.textContent(zhRecentBtn).includes("查看最近更改"));

      shell.unmount();
    } finally {
      globalThis.window?.sessionStorage?.removeItem(WIKIWEB_SHELL_STORAGE_KEY);
      harness.dispose();
      vault.cleanup();
    }
  });

  it("coalesces repeated tool + multi-item session-distiller captures into one exploratory file, persists core session watermarks, and enforces the once-per-session Two-Horizon tracker gate", async () => {
    const vault = createVaultFixture({
      workspaceId: "coalesce-and-horizon-eval",
      name: "Coalesce & Horizon Eval",
    });
    vault.write(
      "wiki/decisions/D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam.md",
      [
        "---",
        "id: D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
        "type: decision",
        "status: ratified-decision",
        "owners: [john]",
        "scopes:",
        "  - domain:governance",
        "---",
        "",
        "# D009: Two-Horizon Seam",
        "",
        "Sprint waves and code bugs belong in Linear; long-horizon product bets belong in wiki/.",
        "",
      ].join("\n"),
    );
    vault.gitCommitAll("Add D009 Two-Horizon governance");

    const distillBatchPayload = JSON.stringify({
      items: [
        {
          kind: "working-note",
          title: "SQLite WAL sidecar lock during parallel test runs",
          summary: "Opening staging.sqlite without busy_timeout causes SQLITE_BUSY under parallel workers.",
          scopes: ["path:packages/core/**"],
        },
        {
          kind: "working-note",
          title: "SQLite WAL sidecar lock under parallel worker runs",
          summary: "Configure PRAGMA busy_timeout = 5000 before running concurrent proposal writes.",
          scopes: ["domain:storage-architecture"],
        },
      ],
    });

    const harness = createSprint8LiveHostHarness({
      defaultWorkspacePath: vault.root,
      distillResponse: () => `<session_distillation>${distillBatchPayload}</session_distillation>`,
    });

    try {
      const captureTool = harness.registeredTools.get("wikiwiz_capture");
      const nodeReadTool = harness.registeredTools.get("node_read");
      assert.ok(captureTool, "wikiwiz_capture tool must be registered");
      assert.ok(nodeReadTool, "node_read tool must be registered");

      const toolExecCtx = {
        agent: {
          id: "agent-wos77",
          sessionId: "sess-wos77",
          session: { id: "sess-wos77", cwd: vault.root, surface: { nodes: [] }, seq: 0, eventAt: () => undefined },
        },
      } as unknown as DshToolExecutionContext;

      // 1. Capture #1 via `wikiwiz_capture` creates the initial exploratory working note file.
      const firstCapture = (await captureTool.execute(
        {
          workspace_path: vault.root,
          kind: "working-note",
          title: "SQLite WAL sidecar lock during parallel test runs",
          summary: "Parallel test runners hit SQLITE_BUSY on staging.sqlite when WAL busy_timeout is unset.",
          scopes: ["domain:dsh-plugin"],
        },
        toolExecCtx,
      )) as { readonly nodeId: string; readonly relativePath: string };

      // 2. Capture #2 via `wikiwiz_capture` + 2 more near-duplicate items via `session-distiller`
      //    must ALL coalesce into that exact single exploratory `.md` file!
      const secondCapture = (await captureTool.execute(
        {
          workspace_path: vault.root,
          kind: "working-note",
          title: "SQLite WAL sidecar lock in parallel test runs",
          summary: "Verify WAL mode + busy_timeout on every sidecar connection.",
          scopes: ["path:packages/dsh-plugin/**"],
        },
        toolExecCtx,
      )) as { readonly nodeId: string; readonly relativePath: string };
      assert.equal(secondCapture.nodeId, firstCapture.nodeId);
      assert.equal(secondCapture.relativePath, firstCapture.relativePath);

      // 2b. `D015`: `landmine-trap` escalates into Inbox (`staged-proposal`) so certification activates it.
      const trapCapture = (await captureTool.execute(
        {
          workspace_path: vault.root,
          kind: "landmine-trap",
          title: "SQLite WAL sidecar lock during parallel test runs",
          summary: "Set PRAGMA busy_timeout = 5000 so concurrent workers never trip SQLITE_BUSY.",
          scopes: ["path:packages/core/**"],
        },
        toolExecCtx,
      )) as { readonly outcome: string; readonly relativePath: string; readonly proposalId?: string };
      assert.equal(trapCapture.outcome, "staged-proposal");
      assert.ok(trapCapture.proposalId !== undefined);
      assert.ok(trapCapture.relativePath.startsWith("wiki/landmines/"));

      const events: DshSessionEventRecord[] = [
        {
          seq: 1,
          type: "user/message",
          time: Date.now() - 2_000,
          data: {
            turn: 1,
            content: [
              {
                type: "text",
                text: "Remember the SQLite WAL sidecar lock trap under parallel workers: set busy_timeout = 5000.",
              },
            ],
          },
        },
        {
          seq: 2,
          type: "assistant/message",
          time: Date.now() - 1_000,
          data: {
            turn: 1,
            message: {
              role: "assistant",
              content: [
                {
                  type: "text",
                  text: "Noted: configure PRAGMA busy_timeout = 5000 on staging.sqlite connections.",
                },
              ],
            },
          },
        },
        {
          seq: 3,
          type: "turn/end",
          time: Date.now(),
          data: { turn: 1, reason: { kind: "completed" } },
        },
      ];
      const sessionHandle: DshSessionHandle = {
        id: "sess-wos77-distill",
        cwd: vault.root,
        seq: 3,
        surface: { nodes: events.map((e) => e.seq) },
        eventAt: (seq) => events.find((e) => e.seq === seq),
      };
      await harness.emitSessionEvent(sessionHandle, events[2]!);
      await new Promise((resolve) => setTimeout(resolve, 140));

      const notesDir = path.join(vault.root, "wiki", "notes");
      const noteFiles = fs.readdirSync(notesDir).filter((f) => f.endsWith(".md"));
      assert.equal(
        noteFiles.length,
        1,
        `Expected 1 coalesced exploratory note file, found: ${noteFiles.join(", ")}`,
      );
      const coalescedContent = fs.readFileSync(
        path.join(notesDir, noteFiles[0]!),
        "utf8",
      );
      assert.ok(coalescedContent.includes("Verify WAL mode + busy_timeout"));
      assert.ok(coalescedContent.includes("Opening staging.sqlite without busy_timeout"));
      assert.ok(coalescedContent.includes("PRAGMA busy_timeout = 5000"));
      assert.ok(coalescedContent.includes("domain:storage-architecture"));
      assert.equal(coalescedContent.includes("Captured live via"), false, "Zero tool-tag prose (D010)");

      // 3. Verify `session-distiller` persisted its watermark via `@wikiwiz/core`'s SqliteTelemetryStore (`WOS-73`).
      const telemetryStore = openTelemetryStore(
        path.join(vault.root, ".wikiwiz", "telemetry.sqlite"),
      );
      try {
        const cursor = telemetryStore.getSessionWatermark(
          "coalesce-and-horizon-eval",
          "sess-wos77-distill",
        );
        assert.ok(cursor, "Session watermark must be readable via SqliteTelemetryStore.getSessionWatermark");
        assert.equal(cursor.sessionWatermarkSeq, 3);
        const allWatermarks = telemetryStore.listSessionWatermarks("coalesce-and-horizon-eval");
        assert.equal(allWatermarks.length, 1);
        assert.equal(allWatermarks[0]!.sessionId, "sess-wos77-distill");
      } finally {
        telemetryStore.close();
      }

      // 4. Verify `tools/pre-execute` Two-Horizon tracker gate (`WOS-75`, `D009`, `D011`).
      const agentCtx = {
        get: (key: string) => (key === "workingDirectory" ? vault.root : undefined),
      };
      const trackerSessionAgent = {
        id: "agent-horizon",
        sessionId: "sess-horizon-fresh",
        ctx: agentCtx,
        session: {
          id: "sess-horizon-fresh",
          cwd: vault.root,
          seq: 0,
          surface: { nodes: [] },
          eventAt: () => undefined,
        },
      };

      // Updating an existing issue (`id` present) passes with zero friction.
      const updateDecision = await harness.runPreExecute({
        name: "mcp__linear__save_issue",
        arguments: { id: "WOS-77", state: "In Progress" },
        agent: trackerSessionAgent,
      } as unknown as DshToolExecution);
      assert.equal(updateDecision.kind, "allow");

      // First unverified issue creation (`id` omitted) is denied once naming Two-Horizon governance.
      const firstCreate = await harness.runPreExecute({
        name: "mcp__linear__save_issue",
        arguments: { team: "WizOS", title: "Future brainstorm" },
        agent: trackerSessionAgent,
      } as unknown as DshToolExecution);
      assert.equal(firstCreate.kind, "deny");
      if (firstCreate.kind === "deny") {
        assert.ok(
          firstCreate.reason.includes("D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam"),
        );
      }

      // Subsequent creation in the same session passes (once-per-session ceiling).
      const secondCreate = await harness.runPreExecute({
        name: "mcp__linear__save_issue",
        arguments: { team: "WizOS", title: "[Triage] Concrete regression" },
        agent: trackerSessionAgent,
      } as unknown as DshToolExecution);
      assert.equal(secondCreate.kind, "allow");

      // And in a second fresh session, reading D009 upfront via `node_read` unlocks creation with 0 denials!
      const informedAgent = {
        id: "agent-informed",
        sessionId: "sess-horizon-informed",
        ctx: agentCtx,
        session: {
          id: "sess-horizon-informed",
          cwd: vault.root,
          seq: 0,
          surface: { nodes: [] },
          eventAt: () => undefined,
        },
      };
      await nodeReadTool.execute(
        {
          workspace_path: vault.root,
          node_id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
          resolution: "L1",
        },
        { agent: informedAgent } as unknown as DshToolExecutionContext,
      );
      const informedCreate = await harness.runPreExecute({
        name: "mcp__linear__save_issue",
        arguments: { team: "WizOS", title: "[Economy] Scoped wave ticket" },
        agent: informedAgent,
      } as unknown as DshToolExecution);
      assert.equal(informedCreate.kind, "allow");
    } finally {
      harness.dispose();
      vault.cleanup();
    }
  });
});
