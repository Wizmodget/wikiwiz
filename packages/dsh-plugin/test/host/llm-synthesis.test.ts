/**
 * Host `ctx.llm` synthesis tests (`WOS-34`, `test/host/llm-synthesis.test.ts`).
 *
 * Offline mock-`ctx.llm` coverage for every WOS-33 prompt contract:
 * 1. `search.askCited` -> `synthesisMode: "llm"` with parsed `[1]`..`[N]` citations, plus the
 *    honest `"passages-only"` fallback when `ctx.llm` is absent or the output is unparseable.
 * 2. `prose.simplify` -> `synthesisMode: "llm"` with the validated rewrite, plus
 *    `"unavailable"` when offline or the rewrite drops a `[[wikilink]]`.
 * 3. `nodes.list` -> non-empty `navTitle`, `topic`, and `l1Summary` on every catalog item, with
 *    explicit `nav_title` / `topic` frontmatter winning over derivation.
 * 4. `metabolism.runNow` -> a `ctx.llm`-backed `HarvesterSynthesizerContract` is passed through,
 *    and its candidate filter honors keep/reject/plainSummary/plainTitle decisions.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ASK_CITED_SYSTEM_PROMPT } from "../../src/contracts/host-prompts.js";
import type {
  DshHostLlmService,
  DshLlmFinishReason,
  DshLlmGenerateOptions,
  DshLlmStreamChunk,
} from "../../src/contracts/dsh-sdk.js";
import type { DailyHarvestReport, DailyHarvesterContract, HarvesterSynthesizerContract, HarvesterInputBundle, HarvesterSynthesisContext, ProposalSubmission } from "@wikiwiz/core";
import {
  createLlmHarvesterSynthesizer,
  createWikiWizLlmAdapter,
} from "../../src/host/llm.js";
import { extractL1Summary } from "@wikiwiz/runtime/service/ask-cited.js";
import {
  PROSE_SIMPLIFY_EMPTY_REASON,
  PROSE_SIMPLIFY_OFFLINE_REASON,
} from "@wikiwiz/runtime/service/simplify.js";
import type { NodeCatalogItem, ProseSimplifyResult, SearchAskCitedResult } from "../../src/contracts/rpc.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";

interface MockLlm {
  readonly llm: DshHostLlmService;
  readonly calls: DshLlmGenerateOptions[];
}

/** Deterministic `ctx.llm` double that streams `reply` in two text deltas. */
function makeMockLlm(reply: string | Error): MockLlm {
  const calls: DshLlmGenerateOptions[] = [];
  const llm: DshHostLlmService = {
    listProviders: () => [{ id: "mock-provider", name: "Mock Provider" }],
    listModels: async (provider: string) => [{ provider, id: "mock-model", name: "Mock Model" }],
    stream(options: DshLlmGenerateOptions): AsyncIterable<DshLlmStreamChunk> {
      calls.push(options);
      return (async function* (): AsyncGenerator<DshLlmStreamChunk> {
        if (reply instanceof Error) {
          throw reply;
        }
        const midpoint = Math.ceil(reply.length / 2);
        const finish: DshLlmFinishReason = { kind: "stop" };
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: reply.slice(0, midpoint) };
        yield { type: "text-delta", index: 0, text: reply.slice(midpoint) };
        yield { type: "block-end", index: 0, block: { type: "text", text: reply } };
        yield { type: "finish", reason: finish };
      })();
    },
  };
  return { llm, calls };
}

const CUSTOM_NAV_NODE_MARKDOWN = [
  "---",
  "id: spec-custom-nav",
  "type: spec",
  "status: active-truth",
  "delivery: shipped",
  'nav_title: "Short nav"',
  'topic: "Custom topic"',
  "owners: [john]",
  "scopes:",
  '  - "surface:dsh-web-gui"',
  "---",
  "",
  "# A deliberately very long document title that exceeds the forty-two character budget",
  "",
  "Lead prose paragraph that should become the L1 summary for this node.",
  "",
].join("\n");

function makeHarness(options: { llm?: DshHostLlmService } = {}) {
  const fixture = createVaultFixture({
    workspaceId: "llm-fixture",
    name: "LLM Fixture",
  });
  fixture.write("wiki/spec-custom-nav.md", CUSTOM_NAV_NODE_MARKDOWN);
  const handle = createWikiWizHostService({
    defaultWorkspacePath: fixture.root,
    ...(options.llm !== undefined ? { llm: options.llm } : {}),
  });
  return {
    fixture,
    handle,
    cleanup(): void {
      try {
        handle.close();
      } finally {
        fixture.cleanup();
      }
    },
  };
}

describe("Host `ctx.llm` adapter (`WOS-34`)", () => {
  it("reports unavailable without a service or without provider routes", async () => {
    const offline = createWikiWizLlmAdapter(undefined);
    assert.equal(offline.isAvailable(), false);
    assert.equal(await offline.resolveRoute(), null);
    assert.equal(await offline.complete({ system: "s", user: "u", maxTokens: 8, temperature: 0, purpose: "p" }), null);

    const noProviders = createWikiWizLlmAdapter({
      listProviders: () => [],
      listModels: async () => [],
      stream: () => (async function* () {})(),
    });
    assert.equal(noProviders.isAvailable(), false);
  });

  it("resolves the explicit preferred route and degrades when the stream throws", async () => {
    const mock = makeMockLlm(new Error("provider exploded"));
    const adapter = createWikiWizLlmAdapter(mock.llm, {
      provider: "mock-provider",
      model: "preferred-model",
    });
    assert.equal(adapter.isAvailable(), true);

    const route = await adapter.resolveRoute();
    assert.deepEqual(route, { provider: "mock-provider", model: "preferred-model" });

    assert.equal(
      await adapter.complete({ system: "s", user: "u", maxTokens: 8, temperature: 0, purpose: "p" }),
      null,
    );
  });

  it("mounts apply(ctx) safely on a live-style Cordis proxy that throws on uninjected ctx.llm property access", async () => {
    const { apply } = await import("../../src/index.js");
    const fixture = createVaultFixture({ workspaceId: "cordis-proxy-fixture" });
    const mock = makeMockLlm(
      "<simplified>Plain rewrite keeps [[vision-test]].</simplified>",
    );
    let llmMounted = false;
    const captured: {
      route?: { fetch: (req: Request, peer?: unknown) => Promise<Response> };
    } = {};

    const baseCtx = {
      tools: { register: () => () => {} },
      skills: { registerProvider: () => () => {}, register: () => () => {} },
      inject(_deps: readonly string[], cb: (c: unknown) => () => void) {
        return cb({
          connection: {
            fetch: {
              register(def: unknown) {
                captured.route = def as { fetch: (req: Request, peer?: unknown) => Promise<Response> };
                return () => {};
              },
            },
          },
        });
      },
      get(key: string) {
        if (key === "llm") {
          return llmMounted ? mock.llm : undefined;
        }
        if (key === "agentDefaultModel") {
          return {
            currentSelection: () => ({ provider: "mock-provider", model: "preferred-default" }),
          };
        }
        return undefined;
      },
    };

    const cordisProxyCtx = new Proxy(baseCtx, {
      get(target, prop, receiver) {
        if (prop === "llm" || prop === "agentDefaultModel" || prop === "workingDirectory") {
          throw new Error(`cannot get property "${String(prop)}" without inject`);
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const dispose = apply(cordisProxyCtx as never);
    try {
      // Simulate `llm` mounting asynchronously after `apply(ctx)` completes.
      llmMounted = true;
      assert.ok(captured.route !== undefined, "RPC route should be registered");
      const res = await captured.route.fetch(
        new Request("http://127.0.0.1/api/wikiwiz/rpc", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: "1",
            method: "prose.simplify",
            params: { workspacePath: fixture.root, passage: "Complex text with [[vision-test]]." },
          }),
        }),
        { principal: { kind: "owner" } },
      );
      const payload = (await res.json()) as { ok: boolean; result: ProseSimplifyResult };
      assert.equal(payload.ok, true);
      assert.equal(payload.result.synthesisMode, "llm");
      assert.equal(payload.result.simplifiedPassage, "Plain rewrite keeps [[vision-test]].");
      assert.equal(mock.calls[0]?.model, "preferred-default");
    } finally {
      dispose();
      fixture.cleanup();
    }
  });

  it("falls back past a failing dormant provider and selects lowest reasoning effort / retries max-tokens starvation", async () => {
    const calls: DshLlmGenerateOptions[] = [];
    const llmWithDormantFirst: DshHostLlmService & {
      resolveModelInfo: (provider: string, model: string) => Promise<unknown>;
    } = {
      listProviders: () => [
        { id: "dormant-deepseek", name: "DeepSeek" },
        { id: "active-openrouter", name: "OpenRouter" },
      ],
      listModels: async (provider: string) =>
        provider === "dormant-deepseek"
          ? [{ provider, id: "deepseek-chat", name: "DeepSeek Chat" }]
          : [{ provider, id: "~google/gemini-pro-latest", name: "Gemini Pro" }],
      resolveModelInfo: async (_provider: string, _model: string) => ({
        reasoning: {
          efforts: [
            { id: "low", name: "Low" },
            { id: "high", name: "High" },
          ],
        },
      }),
      stream(options: DshLlmGenerateOptions): AsyncIterable<DshLlmStreamChunk> {
        calls.push(options);
        return (async function* (): AsyncGenerator<DshLlmStreamChunk> {
          if (options.provider === "dormant-deepseek") {
            yield {
              type: "finish",
              reason: { kind: "error", failure: { code: "INVALID_CREDENTIAL", message: "blank key" } },
            };
            return;
          }
          if ((options.maxTokens ?? 0) < 1000) {
            // Simulate reasoning tokens consuming the entire initial cap with zero visible text.
            yield { type: "reasoning-delta", index: 0, text: "thinking..." };
            yield { type: "finish", reason: { kind: "max-tokens" } };
            return;
          }
          yield { type: "text-delta", index: 0, text: "Grounded answer." };
          yield { type: "finish", reason: { kind: "stop" } };
        })();
      },
    };

    const adapter = createWikiWizLlmAdapter(llmWithDormantFirst);
    const out = await adapter.complete({
      system: "sys",
      user: "usr",
      maxTokens: 320,
      temperature: 0.1,
      purpose: "wikiwiz-test",
    });
    assert.equal(out, "Grounded answer.");
    assert.equal(calls.length, 3);
    assert.equal(calls[0]?.provider, "dormant-deepseek");
    assert.equal(calls[1]?.provider, "active-openrouter");
    assert.equal(calls[1]?.reasoningEffort, "low");
    assert.equal(calls[1]?.maxTokens, 320);
    assert.equal(calls[2]?.provider, "active-openrouter");
    assert.equal(calls[2]?.maxTokens, 2048);
  });
});

describe("`search.askCited` Host `ctx.llm` synthesis (`WOS-34`)", () => {
  it('returns synthesisMode "llm" with parsed citations', async () => {
    const mock = makeMockLlm(
      '<cited_answer>{"sentences":[{"text":"The compiler is deterministic, offline, and budget-bounded.","citations":[1]}]}</cited_answer>',
    );
    const harness = makeHarness({ llm: mock.llm });
    try {
      const result = (await harness.handle.service["search.askCited"](
        { query: "What does the compiler do?" },
        {},
      )) as SearchAskCitedResult;

      assert.equal(result.synthesisMode, "llm");
      assert.equal(result.empty, false);
      assert.equal(result.sentences.length, 1);
      const sentence = result.sentences[0]!;
      assert.equal(sentence.citationNumbers.length, 1);
      assert.equal(sentence.citations.length, 1);
      assert.equal(sentence.citations[0]!.citationNumber, result.sources[0]!.citationNumber);
      assert.equal(sentence.citations[0]!.nodeId, result.sources[0]!.nodeId);
      assert.ok(result.answerText.includes("[1]"), result.answerText);
      assert.ok(result.prunerBudget.renderedChars < 8192);

      // The locked WOS-33 prompt builder and system prompt were used verbatim.
      const call = mock.calls[0]!;
      assert.equal(call.system, ASK_CITED_SYSTEM_PROMPT);
      assert.equal(call.purpose, "wikiwiz-ask-cited");
      const userText = (call.messages[0] as { content: readonly { text: string }[] }).content[0]!
        .text;
      assert.ok(userText.startsWith("Question: What does the compiler do?"));
      assert.ok(userText.includes("Sources:"));
    } finally {
      harness.cleanup();
    }
  });

  it('falls back to "passages-only" when no ctx.llm route is active', async () => {
    const harness = makeHarness();
    try {
      const result = (await harness.handle.service["search.askCited"](
        { query: "What does the compiler do?" },
        {},
      )) as SearchAskCitedResult;

      assert.equal(result.synthesisMode, "passages-only");
      assert.equal(result.empty, false);
      assert.ok(result.sentences.length > 0);
      assert.ok(result.answerText.includes("[1]"));
    } finally {
      harness.cleanup();
    }
  });

  it('falls back to "passages-only" when the model output has no verifiable citations', async () => {
    const mock = makeMockLlm("I am not sure about that.");
    const harness = makeHarness({ llm: mock.llm });
    try {
      const result = (await harness.handle.service["search.askCited"](
        { query: "What does the compiler do?" },
        {},
      )) as SearchAskCitedResult;

      assert.equal(result.synthesisMode, "passages-only");
      assert.ok(result.sentences.length > 0);
      assert.equal(mock.calls.length, 1);
    } finally {
      harness.cleanup();
    }
  });
});

describe("`prose.simplify` Host `ctx.llm` synthesis (`WOS-34`)", () => {
  const passage =
    "The epistemic substrate is a dual-ergonomics progressive ontological formalization of the compiled pack [[decision-ratified-compiler]].";

  it('returns synthesisMode "llm" with the validated rewrite', async () => {
    const mock = makeMockLlm(
      "<simplified>The compiled pack is a simple, shared structure [[decision-ratified-compiler]].</simplified>",
    );
    const harness = makeHarness({ llm: mock.llm });
    try {
      const result = (await harness.handle.service["prose.simplify"](
        { passage, nodeTitle: "Compiler decision" },
        {},
      )) as ProseSimplifyResult;

      assert.equal(result.synthesisMode, "llm");
      assert.equal(result.originalPassage, passage);
      assert.equal(
        result.simplifiedPassage,
        "The compiled pack is a simple, shared structure [[decision-ratified-compiler]].",
      );
      assert.equal(result.reason, undefined);
      assert.equal(mock.calls[0]!.purpose, "wikiwiz-prose-simplify");
    } finally {
      harness.cleanup();
    }
  });

  it('returns synthesisMode "unavailable" when no ctx.llm route is active', async () => {
    const harness = makeHarness();
    try {
      const result = (await harness.handle.service["prose.simplify"](
        { passage },
        {},
      )) as ProseSimplifyResult;

      assert.equal(result.synthesisMode, "unavailable");
      assert.equal(result.originalPassage, passage);
      assert.equal(result.simplifiedPassage, passage);
      assert.equal(result.reason, PROSE_SIMPLIFY_OFFLINE_REASON);
    } finally {
      harness.cleanup();
    }
  });

  it("rejects a rewrite that drops a required wikilink", async () => {
    const mock = makeMockLlm("<simplified>The compiled pack is a simple, shared structure.</simplified>");
    const harness = makeHarness({ llm: mock.llm });
    try {
      const result = (await harness.handle.service["prose.simplify"](
        { passage },
        {},
      )) as ProseSimplifyResult;

      assert.equal(result.synthesisMode, "unavailable");
      assert.equal(result.simplifiedPassage, passage);
      assert.equal(result.reason, PROSE_SIMPLIFY_EMPTY_REASON);
    } finally {
      harness.cleanup();
    }
  });

  it("validates a non-empty passage before calling the model", async () => {
    const mock = makeMockLlm("<simplified>Anything.</simplified>");
    const harness = makeHarness({ llm: mock.llm });
    try {
      await assert.rejects(
        async () => {
          await harness.handle.service["prose.simplify"]({ passage: "   " }, {});
        },
        /non-empty `passage`/u,
      );
      assert.equal(mock.calls.length, 0);
    } finally {
      harness.cleanup();
    }
  });
});

describe("`nodes.list` navigation metadata (`WOS-34`)", () => {
  it("populates navTitle, topic, and l1Summary on every catalog item", async () => {
    const harness = makeHarness();
    try {
      const result = await harness.handle.service["nodes.list"]({ limit: 500 }, {});
      const items = result.items as readonly NodeCatalogItem[];
      assert.ok(items.length >= 8);

      for (const item of items) {
        assert.equal(typeof item.navTitle, "string", `navTitle missing on ${item.id}`);
        assert.ok((item.navTitle ?? "").length > 0, `navTitle empty on ${item.id}`);
        assert.ok(
          (item.navTitle ?? "").length <= 42,
          `navTitle too long on ${item.id}: ${item.navTitle}`,
        );
        assert.equal(typeof item.topic, "string", `topic missing on ${item.id}`);
        assert.ok((item.topic ?? "").length > 0, `topic empty on ${item.id}`);
        assert.ok((item.topic ?? "").length <= 64);
        assert.equal(typeof item.l1Summary, "string", `l1Summary missing on ${item.id}`);
        assert.ok((item.l1Summary ?? "").length > 0, `l1Summary empty on ${item.id}`);
      }
    } finally {
      harness.cleanup();
    }
  });

  it("honors explicit nav_title and topic frontmatter", async () => {
    const harness = makeHarness();
    try {
      const result = await harness.handle.service["nodes.list"]({ limit: 500 }, {});
      const custom = (result.items as readonly NodeCatalogItem[]).find(
        (item) => item.id === "spec-custom-nav",
      );
      assert.ok(custom !== undefined);
      assert.equal(custom.navTitle, "Short nav");
      assert.equal(custom.topic, "Custom topic");
      assert.ok((custom.l1Summary ?? "").includes("Lead prose paragraph"));
    } finally {
      harness.cleanup();
    }
  });

  it("extractL1Summary strips # headings, preserves .wikiwiz/ and Node.js dots, and never cuts mid-word", () => {
    const l1 = [
      "node: D001",
      "summary:",
      "# D001: Hybrid Storage",
      "All indexing runs in a headless Node.js engine while sidecars live in .wikiwiz/*.sqlite files. Keeping canonical files in wiki/ avoids lock-in.",
    ].join("\n");
    const out = extractL1Summary(l1);
    assert.equal(out.includes("# D001"), false, out);
    assert.ok(out.includes("Node.js engine"), out);
    assert.ok(out.includes(".wikiwiz/*.sqlite files."), out);
  });
});

describe("`metabolism.runNow` ctx.llm synthesizer wiring (`WOS-34`)", () => {
  function makeStubReport(): DailyHarvestReport {
    const instant = "2026-12-01T00:00:00.000Z";
    return {
      run: {
        runId: "run-stub",
        cadence: "daily",
        status: "succeeded",
        startedAt: instant,
        finishedAt: instant,
        sessionsScanned: 0,
        commitsScanned: 0,
        receiptsScanned: 0,
        proposalsSubmitted: 0,
        dryRun: true,
        errorCount: 0,
        summaryJson: {},
        errorMessage: null,
      },
      dryRun: true,
      candidateProposals: [],
      stagedProposals: [],
      watermarkBefore: null,
      watermarkAfter: null,
    } as unknown as DailyHarvestReport;
  }

  function makeCapturingHarvester(capture: { synthesizer?: HarvesterSynthesizerContract }) {
    return {
      async runDailyHarvest(options: { synthesizer?: HarvesterSynthesizerContract }) {
        capture.synthesizer = options.synthesizer;
        return makeStubReport();
      },
    } as unknown as DailyHarvesterContract;
  }

  it("passes a ctx.llm-backed synthesizer when a provider route is active", async () => {
    const mock = makeMockLlm("<harvester_decisions>{\"decisions\":[]}</harvester_decisions>");
    const capture: { synthesizer?: HarvesterSynthesizerContract } = {};
    const fixture = createVaultFixture({ workspaceId: "metab-llm-fixture" });
    const handle = createWikiWizHostService({
      defaultWorkspacePath: fixture.root,
      llm: mock.llm,
      metabolism: { dailyHarvester: makeCapturingHarvester(capture) },
    });
    try {
      await handle.service["metabolism.runNow"]({ dryRun: true, noLinear: true }, {});
      assert.equal(capture.synthesizer?.synthesizerId, "wikiwiz-llm-candidate-filter-v1");
    } finally {
      handle.close();
      fixture.cleanup();
    }
  });

  it("leaves the harvester on its deterministic synthesizer when offline", async () => {
    const capture: { synthesizer?: HarvesterSynthesizerContract } = {};
    const fixture = createVaultFixture({ workspaceId: "metab-offline-fixture" });
    const handle = createWikiWizHostService({
      defaultWorkspacePath: fixture.root,
      metabolism: { dailyHarvester: makeCapturingHarvester(capture) },
    });
    try {
      await handle.service["metabolism.runNow"]({ dryRun: true, noLinear: true }, {});
      assert.equal(capture.synthesizer, undefined);
    } finally {
      handle.close();
      fixture.cleanup();
    }
  });
});

describe("LLM-backed Harvester candidate filter (`WOS-34`)", () => {
  function makeProposal(
    targetNodeId: string,
    operation: ProposalSubmission["operation"] = "create-node",
  ): ProposalSubmission {
    return {
      operation,
      targetNodeId,
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: `wiki/${targetNodeId}.md`,
      proposedMarkdown: [
        "---",
        `id: ${targetNodeId}`,
        "type: landmine",
        "status: exploratory",
        "---",
        "",
        `# ${targetNodeId} heading`,
        "",
        "The retry wrapper double-sleeps under load.",
        "",
      ].join("\n"),
      rationale: "Observed double sleep in session logs.",
      producerId: "daily-harvester",
      modelTier: "economy",
      provenanceRefs: [{ uri: "dsh-session:abc", kind: "dsh-session" }],
    };
  }

  const bundle = {
    workspaceId: "ws-1",
    windowSince: null,
    windowUntil: "2026-12-01T00:00:00.000Z",
    headCommitSha: null,
    trajectories: [],
    commits: [],
    completedReceipts: [],
    escalationThreads: [],
  } as unknown as HarvesterInputBundle;

  function makeContext(maxProposals = 7): HarvesterSynthesisContext {
    return {
      existingNodes: [],
      pendingProposals: [],
      playbookNode: null,
      maxProposals,
    } as unknown as HarvesterSynthesisContext;
  }

  it("drops rejected candidates and applies plainSummary plus plainTitle", async () => {
    const kept = makeProposal("landmine-retry-trap");
    const rejected = makeProposal("landmine-routine-changelog");
    const fallback: HarvesterSynthesizerContract = {
      synthesizerId: "test-deterministic",
      synthesizeProposals: async () => [kept, rejected],
    };
    const mock = makeMockLlm(
      '<harvester_decisions>{"decisions":[{"candidateId":"create-node:landmine-retry-trap","keep":true,"plainTitle":"Retry loop traps","plainSummary":"The retry wrapper double-sleeps under load."},{"candidateId":"create-node:landmine-routine-changelog","keep":false}]}</harvester_decisions>',
    );
    const synthesizer = createLlmHarvesterSynthesizer({
      adapter: createWikiWizLlmAdapter(mock.llm),
      fallback,
    });

    const proposals = await synthesizer.synthesizeProposals(bundle, makeContext());

    assert.equal(synthesizer.synthesizerId, "wikiwiz-llm-candidate-filter-v1");
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.targetNodeId, "landmine-retry-trap");
    assert.equal(proposals[0]!.rationale, "The retry wrapper double-sleeps under load.");
    assert.equal(proposals[0]!.structuredPatch?.harvesterPlainTitle, "Retry loop traps");
    // The proposed Markdown body is never rewritten by the filter.
    assert.equal(proposals[0]!.proposedMarkdown, kept.proposedMarkdown);
    assert.equal(mock.calls.length, 1);
  });

  it("keeps candidates the model never mentions (no opinion is not a rejection)", async () => {
    const kept = makeProposal("landmine-retry-trap");
    const fallback: HarvesterSynthesizerContract = {
      synthesizerId: "test-deterministic",
      synthesizeProposals: async () => [kept],
    };
    const mock = makeMockLlm('<harvester_decisions>{"decisions":[]}</harvester_decisions>');
    const synthesizer = createLlmHarvesterSynthesizer({
      adapter: createWikiWizLlmAdapter(mock.llm),
      fallback,
    });

    const proposals = await synthesizer.synthesizeProposals(bundle, makeContext());
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.rationale, kept.rationale);
    assert.equal(proposals[0]!.structuredPatch, undefined);
  });

  it("returns the deterministic candidates untouched when the model output is unusable", async () => {
    const kept = makeProposal("landmine-retry-trap");
    const fallback: HarvesterSynthesizerContract = {
      synthesizerId: "test-deterministic",
      synthesizeProposals: async () => [kept],
    };
    const mock = makeMockLlm("not json at all");
    const synthesizer = createLlmHarvesterSynthesizer({
      adapter: createWikiWizLlmAdapter(mock.llm),
      fallback,
    });

    const proposals = await synthesizer.synthesizeProposals(bundle, makeContext());
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.rationale, kept.rationale);
  });

  it("runs the deterministic extractor untouched when ctx.llm is offline", async () => {
    const kept = makeProposal("landmine-retry-trap");
    const fallback: HarvesterSynthesizerContract = {
      synthesizerId: "test-deterministic",
      synthesizeProposals: async () => [kept],
    };
    const synthesizer = createLlmHarvesterSynthesizer({
      adapter: createWikiWizLlmAdapter(undefined),
      fallback,
    });

    const proposals = await synthesizer.synthesizeProposals(bundle, makeContext());
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.rationale, kept.rationale);
  });
});
