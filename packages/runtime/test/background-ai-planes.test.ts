/**
 * Two-plane Background AI, global `ai-settings.json`, Simplify Plane B gating, and Sweeper
 * corpus-audit receipt tests (`D023`, `WOS-136`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";

import { createNoopLlmAdapter } from "../src/contracts.js";
import type { BuiltLlmPrompt, WikiWizLlmAdapter } from "../src/contracts.js";
import {
  createGlobalAiSettingsStore,
  createWikiWizAiSettingsStore,
  invalidateAutoReviewCache,
  normalizeBackgroundAiSource,
  parsePersistedGlobalAiSettings,
} from "../src/ai-settings.js";
import { createCredentialVault } from "../src/credential-vault.js";
import { probeLocalOllamaModels } from "../src/distill/llm-adapter.js";
import {
  createHostAgentCliAdapter,
  createTwoPlaneLlmAdapters,
  detectAvailableHostAgentCli,
  isHostAgentLlmAdapter,
  resolveBackgroundAiCapabilities,
} from "../src/llm.js";
import { openWorkspaceRuntime } from "../src/runtime.js";
import {
  aiListHostModels,
  createAiSettingsServiceHandlers,
  listAvailableStarterModels,
} from "../src/service/ai-settings.js";
import { metabolismRunNow } from "../src/service/metabolism.js";
import { getSimplifyPlaneAvailability, proseSimplify } from "../src/service/simplify.js";

function makeTempDir(t: TestContext, prefix = "wos136-planes-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function seedSimpleVault(t: TestContext): string {
  const dir = makeTempDir(t, "wos136-vault-repo-");
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(dir, "wiki", "notes"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: wos136-test",
      "  name: WOS-136 Test",
      "  role: product-workspace",
      "  nodes_dir: wiki",
      "storage:",
      "  canonical_ref: refs/heads/main",
      "  derived_index: .wikiwiz/index.sqlite",
      "  staging_store: .wikiwiz/staging.sqlite",
      "  telemetry_store: .wikiwiz/telemetry.sqlite",
      "ontology:",
      "  packs:",
      "    - wizos-core-v1",
      "planning:",
      "  mode: knowledge-only",
      "model_tiers:",
      "  frontier:",
      "    posture: Frontier",
      "  economy:",
      "    posture: Economy",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "notes", "note-a.md"),
    [
      "---",
      "id: note-a",
      "type: note",
      "status: exploratory",
      "owners: [team]",
      "scopes:",
      "  - domain:runtime",
      "---",
      "",
      "# Cache TTL strategy",
      "",
      "The cache TTL is 60 seconds for hot lookups.",
      "",
    ].join("\n"),
    "utf8",
  );
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "WOS-136"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "wos136@example.invalid"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "seed"], { cwd: dir });
  return dir;
}

describe("Two-plane Background AI & Global Settings (`D023`, `WOS-136`)", () => {
  it("persists global ai-settings.json respecting WIKIWIZ_HOME, parses legacy tags, and strips/rejects secrets", async (t) => {
    const wikiwizHome = makeTempDir(t, "wos136-home-");
    const env: NodeJS.ProcessEnv = { WIKIWIZ_HOME: wikiwizHome };

    // Legacy prose tags normalize to the locked `WOS-132` union.
    assert.equal(normalizeBackgroundAiSource("host-native"), "host-builtin");
    assert.equal(normalizeBackgroundAiSource("local-ollama"), "ollama");
    assert.equal(normalizeBackgroundAiSource("offline"), "off");

    const parsedLegacy = parsePersistedGlobalAiSettings(
      JSON.stringify({
        source: "local-ollama",
        autoReviewFinishedChats: false,
        ollamaModel: "qwen2.5-coder",
        apiKey: "should-be-stripped",
      }),
    );
    assert.equal(parsedLegacy.source, "ollama");
    assert.equal(parsedLegacy.autoReviewFinishedChats, false);
    assert.equal("apiKey" in parsedLegacy, false);

    const handle = createAiSettingsServiceHandlers({ env });
    const initial = await handle.handlers["ai.getGlobalSettings"]!({}, {});
    assert.equal(initial.source, "host-builtin");
    assert.equal(initial.autoReviewFinishedChats, true);
    assert.equal(initial.persistencePath, path.join(wikiwizHome, "ai-settings.json"));

    // Rejects plaintext API keys in `ai.updateGlobalSettings`.
    await assert.rejects(
      async () =>
        handle.handlers["ai.updateGlobalSettings"]!(
          { source: "api-key", apiKey: "sk-forbidden" } as never,
          {},
        ),
      /plaintext secrets are forbidden/u,
    );

    const updated = await handle.handlers["ai.updateGlobalSettings"]!(
      {
        source: "ollama",
        autoReviewFinishedChats: false,
        ollamaModel: "llama3.2",
        ollamaBaseUrl: "http://127.0.0.1:11434/",
      },
      {},
    );
    assert.equal(updated.source, "ollama");
    assert.equal(updated.autoReviewFinishedChats, false);
    assert.equal(updated.ollamaModel, "llama3.2");
    assert.equal(updated.ollamaBaseUrl, "http://127.0.0.1:11434");
    assert.equal(updated.capabilities.planeA, "direct");
    assert.equal(updated.capabilities.planeB, "direct");

    // Global `autoReviewFinishedChats` default flows into `createWikiWizAiSettingsStore`.
    const vaultDir = seedSimpleVault(t);
    const legacyStore = createWikiWizAiSettingsStore({ env });
    assert.equal(legacyStore.isAutoCaptureEnabled(vaultDir), false);
  });

  it("makes zero outbound network calls on startup, settings read, or listHostModels unless detectLocalOllama is true", async (t) => {
    const homeDir = makeTempDir(t, "wos136-zero-net-");
    let fetchCalls = 0;
    const fetchImpl = (async (url: string) => {
      fetchCalls += 1;
      if (url.endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: [{ name: "qwen2.5:7b" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ message: { content: "OK" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const handle = createAiSettingsServiceHandlers({ homeDir, fetchImpl });
    await handle.handlers["ai.updateGlobalSettings"]!(
      { source: "ollama", ollamaModel: "qwen2.5:7b" },
      {},
    );
    await handle.handlers["ai.getGlobalSettings"]!({}, {});

    const offlineOllamaList = await handle.handlers["ai.listHostModels"]!(
      { source: "ollama" },
      {},
    );
    assert.equal(offlineOllamaList.networkProbed, false);
    assert.equal(fetchCalls, 0);

    const apiKeyList = await handle.handlers["ai.listHostModels"]!(
      { source: "api-key" },
      {},
    );
    assert.equal(apiKeyList.networkProbed, false);
    assert.ok(apiKeyList.models.length > 0);
    assert.equal(fetchCalls, 0);

    // Explicit "Detect models" probes local Ollama.
    const detected = await handle.handlers["ai.listHostModels"]!(
      { source: "ollama", detectLocalOllama: true },
      {},
    );
    assert.equal(detected.networkProbed, true);
    assert.equal(detected.models[0]?.model, "qwen2.5:7b");
    assert.equal(fetchCalls, 1);

    // Explicit "Test connection" probes endpoint.
    const tested = await handle.handlers["ai.testConnection"]!(
      { source: "ollama", modelId: "qwen2.5:7b" },
      {},
    );
    assert.equal(tested.ok, true);
    assert.equal(tested.planeA, "direct");
    assert.equal(tested.planeB, "direct");
    assert.ok(fetchCalls >= 2);
  });

  it("splits Plane A host-agent CLI execution from Plane B sub-second inline Ask & Simplify", async (t) => {
    const homeDir = makeTempDir(t, "wos136-split-");
    const vaultDir = seedSimpleVault(t);
    const cli = detectAvailableHostAgentCli({
      preferredKind: "claude-code",
      commandExists: (bin) => bin === "claude",
    });
    assert.equal(cli?.kind, "claude-code");

    const cliInvocations: string[] = [];
    const hostAgent = createHostAgentCliAdapter({
      spec: cli!,
      runCommand: async (input) => {
        cliInvocations.push(input.command);
        assert.ok(input.stdin.includes("Summarize"));
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: "Concise CLI result" }),
          stderr: "",
        };
      },
    });
    assert.equal(isHostAgentLlmAdapter(hostAgent), true);

    const store = createGlobalAiSettingsStore({
      homeDir,
      host: {
        hostLabel: "Claude Code",
        hostBuiltinAvailable: false,
        hostAgentAvailable: true,
        hostAgentLabel: "Claude Code (claude -p)",
        supportsCodingAgentHandoff: false,
      },
    });
    const vault = createCredentialVault({ homeDir });
    const settings = await store.read();
    assert.equal(settings.capabilities.planeA, "host-agent");
    assert.equal(settings.capabilities.planeB, "rules-only");
    assert.equal(settings.capabilities.supportsInlineAsk, false);
    assert.equal(settings.capabilities.supportsInlineSimplify, false);

    const adapters = createTwoPlaneLlmAdapters({
      globalSettings: settings,
      credentialVault: vault,
      hostAgentAdapter: hostAgent,
      host: {
        hostLabel: "Claude Code",
        hostAgentAvailable: true,
        supportsCodingAgentHandoff: false,
      },
    });
    assert.equal(adapters.planeA.isAvailable(), true);
    assert.equal(adapters.planeB.isAvailable(), false);

    // Plane A runs the host agent via stdin.
    const prompt: BuiltLlmPrompt = {
      system: "Summarize",
      user: "Notes",
      maxTokens: 64,
      temperature: 0,
      purpose: "sweep",
    };
    assert.equal(await adapters.planeA.complete(prompt), "Concise CLI result");
    assert.equal(cliInvocations.length, 1);

    // Plane B (`proseSimplify`) refuses to run a slow `host-agent` adapter even if passed directly.
    const runtime = openWorkspaceRuntime({ workspacePath: vaultDir, mode: "worktree" });
    try {
      const simplifyWithHostAgent = await proseSimplify(
        runtime,
        { passage: "The cache TTL is 60 seconds for hot lookups." },
        undefined,
        hostAgent,
      );
      assert.equal(simplifyWithHostAgent.synthesisMode, "unavailable");
      assert.equal(simplifyWithHostAgent.available, false);
      assert.equal(simplifyWithHostAgent.plane, "rules-only");
      assert.equal(cliInvocations.length, 1, "Plane B must never invoke host-agent CLI");

      // Closed-API editor (`coding-agent-handoff`) exposes honest Plane B status.
      const cursorCaps = resolveBackgroundAiCapabilities({
        settings: {
          source: "host-builtin",
          provider: null,
          ollamaModel: null,
          apiKeyModel: null,
          modelId: null,
        },
        credential: await vault.getCredentialStatus(null),
        host: {
          hostLabel: "Windsurf",
          hostBuiltinAvailable: false,
          hostAgentAvailable: false,
          supportsCodingAgentHandoff: true,
        },
      });
      assert.equal(cursorCaps.planeA, "coding-agent-handoff");
      assert.equal(cursorCaps.planeB, "coding-agent-handoff");
      assert.deepEqual(getSimplifyPlaneAvailability(createNoopLlmAdapter(), { capabilities: cursorCaps }), {
        plane: "coding-agent-handoff",
        available: false,
      });
      const simplifyHandoff = await proseSimplify(
        runtime,
        { passage: "The cache TTL is 60 seconds for hot lookups." },
        undefined,
        createNoopLlmAdapter(),
        { capabilities: cursorCaps },
      );
      assert.equal(simplifyHandoff.synthesisMode, "unavailable");
      assert.equal(simplifyHandoff.available, false);
      assert.equal(simplifyHandoff.plane, "coding-agent-handoff");

      // Direct fast Plane B model succeeds with `available: true` and `plane: "direct"`.
      const directLlm: WikiWizLlmAdapter = {
        isAvailable: () => true,
        resolveRoute: async () => ({ provider: "ollama", model: "llama3.2" }),
        complete: async () => "Cache stays valid for 60 seconds.",
      };
      const simplifyDirect = await proseSimplify(
        runtime,
        { passage: "The cache TTL is 60 seconds for hot lookups." },
        undefined,
        directLlm,
      );
      assert.equal(simplifyDirect.synthesisMode, "llm");
      assert.equal(simplifyDirect.available, true);
      assert.equal(simplifyDirect.plane, "direct");
    } finally {
      runtime.close();
    }
  });

  it("tests api.testConnection secret scrubbing, ai.handoffAction clipboard fallback, and Sweeper receipt scope", async (t) => {
    const homeDir = makeTempDir(t, "wos136-handoff-");
    const secret = "sk-secret-scrub-1234";
    const vault = createCredentialVault({
      homeDir,
      platform: "darwin",
      runCommand: async (input) => {
        if ((input.stdin ?? "").startsWith("find-generic-password")) {
          return { exitCode: 0, stdout: `${secret}\n`, stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    const service = createAiSettingsServiceHandlers({
      homeDir,
      credentialVault: vault,
      fetchImpl: (async () => {
        throw new Error(`network failure carrying ${secret}`);
      }) as unknown as typeof fetch,
    });

    await service.handlers["ai.saveApiKey"]!({ provider: "openai", apiKey: secret }, {});
    await service.handlers["ai.updateGlobalSettings"]!(
      { source: "api-key", provider: "openai", apiKeyModel: "gpt-4o-mini" },
      {},
    );

    const testRes = await service.handlers["ai.testConnection"]!({}, {});
    assert.equal(testRes.ok, false);
    assert.equal(testRes.message.includes(secret), false);
    assert.match(testRes.message, /\[REDACTED\]/u);

    const handoff = await service.handlers["ai.handoffAction"]!(
      {
        action: "run-sweeper",
        prompt: "Review recent sessions and contradictions.",
        skillName: "wikiwiz-sweep",
        citedNodeIds: ["D023"],
      },
      {},
    );
    assert.equal(handoff.dispatched, false);
    assert.equal(handoff.mode, "clipboard-fallback");
    assert.match(handoff.copyablePrompt ?? "", /^\/wikiwiz-sweep/u);

    // Sweeper receipt reflects full corpus-audit scope in `run.summaryJson`.
    const vaultDir = seedSimpleVault(t);
    const runtime = openWorkspaceRuntime({ workspacePath: vaultDir, mode: "worktree" });
    try {
      const sweep = await metabolismRunNow(runtime, { dryRun: true }, undefined, {
        llm: createNoopLlmAdapter(),
        plane: "rules-only",
      });
      const summary = sweep.run.summaryJson as Record<string, unknown>;
      assert.deepEqual(summary["sweeperScope"], [
        "finished-sessions",
        "contradictions",
        "duplicate-notes",
        "stale-specs",
        "promoted-notes",
        "home-story",
      ]);
      assert.equal(summary["planeA"], "rules-only");
    } finally {
      runtime.close();
    }
  });

  it("enforces global autoReviewFinishedChats precedence over stale cache, dsh-config, and workspace-telemetry and returns non-secret credential metadata (WOS-150)", async (t) => {
    const homeDir = makeTempDir(t, "wos150-global-prec-");
    const vaultDir = seedSimpleVault(t);
    const vault = createCredentialVault({ homeDir });
    await vault.saveApiKey({
      provider: "openai",
      apiKey: "sk-proj-test-9999",
      preferredStorageKind: "session-memory",
    });

    // 1. Seed a legacy store with stale dsh-config (`autoCaptureEnabled: true`) and workspace-telemetry.
    const dshStore = createWikiWizAiSettingsStore({
      homeDir,
      credentialVault: vault,
      readConfig: () => ({ autoCaptureEnabled: true, backgroundModel: null }),
    });
    assert.equal(dshStore.isAutoCaptureEnabled(vaultDir), true);

    const telemetryStore = createWikiWizAiSettingsStore({
      homeDir,
      credentialVault: vault,
    });
    await telemetryStore.update(vaultDir, { autoCaptureEnabled: true });
    assert.equal(telemetryStore.isAutoCaptureEnabled(vaultDir), true);

    // 2. Global `ai-settings.json` sets `autoReviewFinishedChats: false` — overrides dsh-config,
    //    workspace-telemetry, and stale stateCache immediately.
    const globalStore = createGlobalAiSettingsStore({ homeDir, credentialVault: vault });
    await globalStore.update({
      source: "api-key",
      provider: "openai",
      apiKeyModel: "gpt-4o-mini",
      autoReviewFinishedChats: false,
    });

    invalidateAutoReviewCache(dshStore);
    invalidateAutoReviewCache(telemetryStore);

    assert.equal(dshStore.isAutoCaptureEnabled(vaultDir), false);
    assert.equal(telemetryStore.isAutoCaptureEnabled(vaultDir), false);

    // Toggling back to `true` via globalStore + invalidateAutoReviewCache takes effect immediately.
    await globalStore.update({ autoReviewFinishedChats: true });
    telemetryStore.invalidateAutoReviewCache?.();
    assert.equal(telemetryStore.isAutoCaptureEnabled(vaultDir), true);

    // 3. `ai.settings.get` (`store.read`) exposes non-secret credential metadata (`storageBackend`).
    const snapshot = (await telemetryStore.read(vaultDir)) as unknown as Record<string, unknown>;
    const cred = snapshot["credential"] as Record<string, unknown>;
    assert.equal(cred["hasApiKey"], true);
    assert.equal(cred["storageBackend"], cred["storageKind"]);
    assert.equal(cred["keyHint"], "••••9999");
    assert.equal(JSON.stringify(snapshot).includes("sk-proj-test-9999"), false);
  });

  it("strips trailing /v1 before probing /v1/models in probeLocalOllamaModels, deduplicates handoff skill prefix, and lists starter models across sources (WOS-150)", async (t) => {
    const homeDir = makeTempDir(t, "wos150-ollama-handoff-");
    const requestedUrls: string[] = [];
    const fetchImpl = (async (url: string) => {
      requestedUrls.push(url);
      if (url.endsWith("/api/tags")) {
        return new Response("not found", { status: 404 });
      }
      if (url.endsWith("/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "lmstudio-llama" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const probe = await probeLocalOllamaModels({
      baseUrl: "http://127.0.0.1:1234/v1/",
      fetchImpl,
    });
    assert.equal(probe.ok, true);
    assert.deepEqual(probe.modelNames, ["lmstudio-llama"]);
    assert.deepEqual(requestedUrls, [
      "http://127.0.0.1:1234/v1/api/tags",
      "http://127.0.0.1:1234/v1/models",
    ]);

    const cliSpec = detectAvailableHostAgentCli({
      preferredKind: "claude-code",
      commandExists: (bin) => bin === "claude",
    });
    const hostAgent = createHostAgentCliAdapter({
      spec: cliSpec!,
      runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    const service = createAiSettingsServiceHandlers({
      homeDir,
      hostAgentAdapter: hostAgent,
      fetchImpl,
    });

    // Handoff dedup: does not duplicate `/wikiwiz-onboard` when prompt already starts with it.
    const dedupHandoff = await service.handlers["ai.handoffAction"]!(
      {
        action: "onboard-starter-pack",
        skillName: "wikiwiz-onboard",
        prompt: "/wikiwiz-onboard Scan this repository.",
      },
      {},
    );
    assert.equal(dedupHandoff.copyablePrompt, "/wikiwiz-onboard Scan this repository.");

    // `aiListHostModels` includes `hostAgentAdapter` models for `host-builtin`.
    const hostModels = await aiListHostModels(
      { source: "host-builtin" },
      { globalStore: service.globalStore, hostAgentAdapter: hostAgent },
    );
    assert.equal(hostModels.models.some((m) => m.model === "host-agent:claude-code"), true);

    // `listAvailableStarterModels` combines host, configured Ollama, and API-key models without network calls.
    await service.handlers["ai.saveApiKey"]!(
      {
        provider: "openai-compatible",
        apiKey: "sk-compat-1234",
        preferredStorageKind: "session-memory",
      },
      {},
    );
    await service.handlers["ai.updateGlobalSettings"]!(
      {
        source: "api-key",
        provider: "openai-compatible",
        apiKeyBaseUrl: "https://proxy.example.invalid/v1",
        apiKeyModel: "qwen2.5-coder:32b",
        ollamaModel: "llama3.2",
      },
      {},
    );

    const starterModels = await listAvailableStarterModels({
      globalStore: service.globalStore,
      hostAgentAdapter: hostAgent,
    });
    assert.equal(starterModels.some((m) => m.model === "host-agent:claude-code"), true);
    assert.equal(starterModels.some((m) => m.provider === "ollama" && m.model === "llama3.2"), true);
    assert.equal(
      starterModels.some((m) => m.provider === "openai-compatible" && m.model === "qwen2.5-coder:32b"),
      true,
    );
    assert.equal(requestedUrls.length, 2, "starter model listing must make zero network calls");
  });
});
