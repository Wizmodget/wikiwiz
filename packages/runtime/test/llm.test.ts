/**
 * Pluggable `WikiWizLlmAdapter` degradation tests (`D010`, `D013`).
 *
 * The runtime must never fabricate model output: with no route active every synthesis helper returns
 * `null` and the deterministic `passages-only` / rule-based path takes over. With a route active the
 * adapter is driven with the exact prompt and the parsed decision is applied.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { HarvesterInputBundle, HarvesterSynthesisContext } from "@wikiwiz/core";

import type { BuiltLlmPrompt, WikiWizLlmAdapter, WikiWizLlmRoute } from "../src/index.js";
import {
  createGlobalAiSettingsStore,
  createHostAgentCliAdapter,
  createLlmHarvesterSynthesizer,
  createNoopLlmAdapter,
  createOfflineLlmAdapter,
  createTwoPlaneLlmAdapters,
  detectAvailableHostAgentCli,
  harvesterCandidateId,
  resolvePreferredModelSelection,
  synthesizeHomeBootstrapDraft,
  synthesizeProjectOnboardingStarterPack,
  withEffectiveRoute,
} from "../src/index.js";
import { createCredentialVault } from "../src/credential-vault.js";

function emptyBundle(): HarvesterInputBundle {
  return {
    workspaceId: "llm-test",
    windowSince: null,
    windowUntil: new Date(0).toISOString(),
    headCommitSha: null,
    trajectories: [],
    commits: [],
    completedReceipts: [],
    escalationThreads: [],
  };
}

function emptyContext(): HarvesterSynthesisContext {
  return {
    existingNodes: [],
    pendingProposals: [],
    playbookNode: null,
    maxProposals: 5,
  };
}

/** Records every prompt it is asked to complete and replays a queued answer. */
function recordingAdapter(options: {
  readonly route?: WikiWizLlmRoute | null;
  readonly answer?: string | null;
}): {
  readonly adapter: WikiWizLlmAdapter;
  readonly prompts: BuiltLlmPrompt[];
  readonly routes: Array<Readonly<WikiWizLlmRoute> | undefined>;
} {
  const prompts: BuiltLlmPrompt[] = [];
  const routes: Array<Readonly<WikiWizLlmRoute> | undefined> = [];
  return {
    prompts,
    routes,
    adapter: {
      isAvailable: () => true,
      resolveRoute: async () => options.route ?? { provider: "test", model: "test-model" },
      async complete(prompt, completeOptions = {}) {
        prompts.push(prompt);
        routes.push(completeOptions.route);
        return options.answer === undefined ? null : options.answer;
      },
      listModels: async () => [
        {
          provider: "test",
          providerName: "Test",
          model: "test-model",
          modelName: "Test Model",
        },
      ],
    },
  };
}

test("the noop adapter reports unavailable and never fabricates output", async () => {
  const adapter = createNoopLlmAdapter();
  assert.equal(adapter.isAvailable(), false);
  assert.equal(await adapter.resolveRoute(), null);
  assert.deepEqual(await adapter.listModels?.(), []);
  assert.equal(
    await adapter.complete({ system: "s", user: "u", maxTokens: 8, temperature: 0, purpose: "t" }),
    null,
  );
});

test("the offline adapter alias behaves exactly like the noop adapter", async () => {
  const adapter = createOfflineLlmAdapter();
  assert.equal(adapter.isAvailable(), false);
  assert.equal(await adapter.resolveRoute({ provider: "a", model: "b" }), null);
  assert.equal(
    await adapter.complete({ system: "s", user: "u", maxTokens: 8, temperature: 0, purpose: "t" }),
    null,
  );
});

test("model selection normalization rejects half-specified routes", () => {
  assert.equal(resolvePreferredModelSelection(undefined), undefined);
  assert.equal(resolvePreferredModelSelection({ provider: "", model: "m" }), undefined);
  assert.equal(resolvePreferredModelSelection({ provider: "p", model: "  " }), undefined);
  assert.deepEqual(resolvePreferredModelSelection({ provider: " p ", model: " m " }), {
    provider: "p",
    model: "m",
  });
  assert.deepEqual(
    resolvePreferredModelSelection({ provider: "p", model: "m", reasoningEffort: " high " }),
    { provider: "p", model: "m", reasoningEffort: "high" },
  );
});

test("withEffectiveRoute re-reads the live background model on every completion", async () => {
  const inner = recordingAdapter({ answer: "ok" });
  let route: WikiWizLlmRoute | null = { provider: "live", model: "one" };
  const decorated = withEffectiveRoute(inner.adapter, async () => route);

  const prompt: BuiltLlmPrompt = {
    system: "s",
    user: "u",
    maxTokens: 8,
    temperature: 0,
    purpose: "test",
  };
  assert.equal(await decorated.complete(prompt), "ok");
  assert.deepEqual(inner.routes[0], { provider: "live", model: "one" });

  route = { provider: "live", model: "two" };
  await decorated.complete(prompt);
  assert.deepEqual(inner.routes[1], { provider: "live", model: "two" });

  // A resolver failure must not throw; the call proceeds with no route override.
  const failing = withEffectiveRoute(inner.adapter, async () => {
    throw new Error("settings unavailable");
  });
  assert.equal(await failing.complete(prompt), "ok");
  assert.equal(inner.routes[2], undefined);

  // An explicit per-call route always wins over the live one.
  await decorated.complete(prompt, { route: { provider: "explicit", model: "x" } });
  assert.deepEqual(inner.routes[3], { provider: "explicit", model: "x" });
});

test("synthesis helpers return null with no adapter route (deterministic fallback)", async () => {
  const noop = createNoopLlmAdapter();
  assert.equal(
    await synthesizeProjectOnboardingStarterPack(noop, {
      projectName: "demo",
      sources: [],
      recentCommitSubjects: [],
    } as never),
    null,
  );
  assert.equal(
    await synthesizeHomeBootstrapDraft(noop, {
      workspaceName: "demo",
      sourceNodes: [],
    } as never),
    null,
  );
});

test("the harvester synthesizer keeps deterministic candidates when no model route exists", async () => {
  const synthesizer = createLlmHarvesterSynthesizer({ adapter: createNoopLlmAdapter() });
  assert.equal(typeof synthesizer.synthesizerId, "string");
  // The deterministic fallback still runs; an empty bundle simply yields no proposals.
  const proposals = await synthesizer.synthesizeProposals(emptyBundle(), emptyContext());
  assert.deepEqual(proposals, []);
});

test("the harvester synthesizer applies a model keep/reject decision", async () => {
  const { adapter, prompts } = recordingAdapter({
    answer: JSON.stringify({
      decisions: [
        { candidateId: "create-node:alpha", keep: false, reason: "changelog noise" },
        { candidateId: "create-node:beta", keep: true, plainSummary: "A calmer explanation." },
      ],
    }),
  });
  const proposals = [
    {
      operation: "create-node",
      targetNodeId: "alpha",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/notes/alpha.md",
      proposedMarkdown: "---\nid: alpha\n---\n\n# Alpha\n\nAlpha body.",
      rationale: "alpha rationale",
      producerId: "harvester",
      modelTier: "economy",
      provenanceRefs: [],
    },
    {
      operation: "create-node",
      targetNodeId: "beta",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/notes/beta.md",
      proposedMarkdown: "---\nid: beta\n---\n\n# Beta\n\nBeta body.",
      rationale: "beta rationale",
      producerId: "harvester",
      modelTier: "economy",
      provenanceRefs: [],
    },
    {
      operation: "create-node",
      targetNodeId: "gamma",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/notes/gamma.md",
      proposedMarkdown: "---\nid: gamma\n---\n\n# Gamma\n\nGamma body.",
      rationale: "gamma rationale",
      producerId: "harvester",
      modelTier: "economy",
      provenanceRefs: [],
    },
  ] as const;

  assert.equal(harvesterCandidateId(proposals[0] as never), "create-node:alpha");

  const synthesizer = createLlmHarvesterSynthesizer({
    adapter,
    fallback: {
      synthesizerId: "test-fallback",
      synthesizeProposals: async () => proposals as never,
    },
  });
  const curated = await synthesizer.synthesizeProposals(emptyBundle(), emptyContext());
  assert.equal(prompts.length, 1);
  const ids = curated.map((proposal) => proposal.targetNodeId).sort();
  // `alpha` was explicitly rejected; `gamma` was never mentioned and is therefore kept.
  assert.deepEqual(ids, ["beta", "gamma"]);
  const beta = curated.find((proposal) => proposal.targetNodeId === "beta");
  assert.equal(beta?.rationale, "A calmer explanation.");
});

test("a malformed model answer leaves the deterministic candidates untouched", async () => {
  const { adapter } = recordingAdapter({ answer: "not json at all" });
  const fallbackProposals = [
    {
      operation: "create-node",
      targetNodeId: "kept",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/notes/kept.md",
      proposedMarkdown: "---\nid: kept\n---\n\n# Kept\n\nBody.",
      rationale: "kept rationale",
      producerId: "harvester",
      modelTier: "economy",
      provenanceRefs: [],
    },
  ] as const;
  const synthesizer = createLlmHarvesterSynthesizer({
    adapter,
    fallback: {
      synthesizerId: "test-fallback",
      synthesizeProposals: async () => fallbackProposals as never,
    },
  });
  const curated = await synthesizer.synthesizeProposals(emptyBundle(), emptyContext());
  assert.deepEqual(
    curated.map((proposal) => proposal.targetNodeId),
    ["kept"],
  );
});

test("host-agent CLI detection never passes secrets in argv and openai-compatible api-key activates both planes (WOS-150)", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos150-llm-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const spec = detectAvailableHostAgentCli({
    preferredKind: "codex",
    commandExists: (bin) => bin === "codex",
  });
  assert.equal(spec?.kind, "codex");

  let capturedArgs: readonly string[] = [];
  const hostAgent = createHostAgentCliAdapter({
    spec: spec!,
    runCommand: async (input) => {
      capturedArgs = input.args;
      return {
        exitCode: 0,
        stdout: JSON.stringify({ item: { text: "Codex synthesis ok" } }),
        stderr: "",
      };
    },
  });
  const reply = await hostAgent.complete({
    system: "System",
    user: "User prompt",
    maxTokens: 32,
    temperature: 0,
    purpose: "sweep",
  });
  assert.equal(reply, "Codex synthesis ok");
  assert.equal(capturedArgs.includes("User prompt"), false);

  const vault = createCredentialVault({ homeDir });
  await vault.saveApiKey({
    provider: "openai-compatible",
    apiKey: "sk-custom-4321",
    preferredStorageKind: "session-memory",
  });
  const globalStore = createGlobalAiSettingsStore({ homeDir, credentialVault: vault });
  const globalSettings = await globalStore.update({
    source: "api-key",
    provider: "openai-compatible",
    apiKeyBaseUrl: "https://custom-llm.example.invalid/v1",
    apiKeyModel: "deepseek-chat",
  });

  const requestedUrls: string[] = [];
  const adapters = createTwoPlaneLlmAdapters({
    globalSettings,
    credentialVault: vault,
    fetchImpl: (async (url: string) => {
      requestedUrls.push(url);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "Compat reply" } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch,
  });

  assert.equal(adapters.capabilities.planeA, "direct");
  assert.equal(adapters.capabilities.planeB, "direct");
  assert.equal(adapters.planeA.isAvailable(), true);
  assert.equal(adapters.planeB.isAvailable(), true);
  assert.equal(requestedUrls.length, 0);

  const directReply = await adapters.planeB.complete({
    system: "Sys",
    user: "Hi",
    maxTokens: 16,
    temperature: 0,
    purpose: "ask",
  });
  assert.equal(directReply, "Compat reply");
  assert.equal(requestedUrls[0], "https://custom-llm.example.invalid/v1/chat/completions");
});
