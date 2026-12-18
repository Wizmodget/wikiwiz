/**
 * `vscode.lm` Language Model Adapter Tests (`D013`, `WOS-91`).
 *
 * The adapter is the only place WikiWiz can invent content, so these tests pin both directions of its
 * honesty contract: it streams real chat parts when a model exists, and it returns `null` — never a
 * fabricated string — when the editor exposes no model, the model rejects, the stream is empty, or the
 * caller aborts. Every case runs offline against scripted chat models.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { BuiltLlmPrompt } from "@wikiwiz/runtime";

import {
  VSCODE_LM_DEFAULT_JUSTIFICATION,
  buildChatMessages,
  createVscodeLmAdapter,
  humanizeVendor,
  readStreamedTextPart,
} from "../src/llm.js";
import type { LanguageModelChatMessageFactory, VscodeSelectChatModels } from "../src/llm.js";
import { createMockVscode, installMockVscode } from "./helpers/mock-vscode.js";

const vscodeRuntime = (await import("vscode")) as unknown as {
  __install(api: Record<string, unknown>): void;
};
{
  const mock = createMockVscode();
  installMockVscode(mock);
  vscodeRuntime.__install(mock.api);
}

const PROMPT: BuiltLlmPrompt = {
  system: "You are a calm context summarizer.",
  user: "Summarize the ratified decisions.",
  maxTokens: 512,
  temperature: 0.2,
  purpose: "search.askCited",
};

const USER_ONLY_FACTORY: LanguageModelChatMessageFactory = {
  user: (content: string) => ({ role: 1, content: [{ value: content }] }),
};

const SYSTEM_FACTORY: LanguageModelChatMessageFactory = {
  user: (content: string) => ({ role: 1, content: [{ value: content }] }),
  system: (content: string) => ({ role: 3, content: [{ value: content }] }),
};

test("buildChatMessages prefers a system role and degrades to one labelled user turn", () => {
  const withSystem = buildChatMessages(PROMPT, SYSTEM_FACTORY);
  assert.equal(withSystem.length, 2);
  assert.equal(withSystem[0]?.role, 3);
  assert.equal(withSystem[1]?.role, 1);

  const withoutSystem = buildChatMessages(PROMPT, USER_ONLY_FACTORY);
  assert.equal(withoutSystem.length, 1);
  assert.equal(withoutSystem[0]?.role, 1);
  const content = withoutSystem[0]?.content[0] as { value?: string } | undefined;
  assert.ok(content?.value?.includes("You are a calm context summarizer."));
  assert.ok(content?.value?.includes("Summarize the ratified decisions."));

  const blankSystem = buildChatMessages({ ...PROMPT, system: "   " }, SYSTEM_FACTORY);
  assert.equal(blankSystem.length, 1);
});

test("humanizeVendor and readStreamedTextPart tolerate every documented shape", () => {
  assert.equal(humanizeVendor("copilot"), "Copilot");
  assert.equal(humanizeVendor("github-copilot"), "GitHub Copilot");
  assert.equal(humanizeVendor(""), "Editor");
  assert.equal(humanizeVendor("aws_kiro"), "AWS Kiro");

  assert.equal(readStreamedTextPart("plain"), "plain");
  assert.equal(readStreamedTextPart({ value: "part" }), "part");
  assert.equal(readStreamedTextPart({ value: 42 }), "");
  assert.equal(readStreamedTextPart(null), "");
  assert.equal(readStreamedTextPart(undefined), "");
  assert.equal(readStreamedTextPart({}), "");
});

test("streams a chat completion and accumulates every text part", async () => {
  let calls = 0;
  const selectChatModels: VscodeSelectChatModels = async () => {
    calls += 1;
    return [
      {
        name: "GPT-4o",
        id: "gpt-4o",
        vendor: "copilot",
        family: "gpt-4o",
        version: "1.2.3",
        maxInputTokens: 128_000,
        countTokens: async () => 1,
        sendRequest: async () => ({
          stream: (async function* streamParts() {
            yield { value: "  Ratified " };
            yield { value: "decisions " };
            yield { value: "only.  " };
          })(),
        }),
      },
    ] as never;
  };

  const adapter = createVscodeLmAdapter({ selectChatModels, chatMessage: SYSTEM_FACTORY });
  assert.equal(adapter.isAvailable(), false);
  assert.equal(await adapter.refresh(), 1);
  assert.equal(adapter.isAvailable(), true);
  assert.ok(calls > 0);

  const text = await adapter.complete(PROMPT);
  assert.equal(text, "Ratified decisions only.");
  assert.equal(adapter.lastFailureReason(), null);

  const models = (await adapter.listModels?.()) ?? [];
  assert.deepEqual(models, [
    {
      provider: "copilot",
      providerName: "Copilot",
      model: "gpt-4o",
      modelName: "GPT-4o",
      description: "v1.2.3",
    },
  ]);
});

test("resolveRoute maps the requested (provider, model) onto a chat model selector", async () => {
  const selectors: Array<Record<string, unknown> | undefined> = [];
  const selectChatModels: VscodeSelectChatModels = async (selector) => {
    selectors.push(selector as Record<string, unknown> | undefined);
    const table = [
      { vendor: "copilot", family: "gpt-4o" },
      { vendor: "copilot", family: "claude-sonnet" },
      { vendor: "cursor", family: "cursor-large" },
    ];
    const matches = table.filter((entry) =>
      selector === undefined
        ? true
        : Object.entries(selector).every(([key, value]) => entry[key as "vendor" | "family"] === value),
    );
    return matches.map((entry) => ({
      name: entry.family,
      id: entry.family,
      vendor: entry.vendor,
      family: entry.family,
      version: "1.0.0",
      maxInputTokens: 8_000,
      countTokens: async () => 1,
      sendRequest: async () => ({ stream: (async function* empty() {})() }),
    })) as never;
  };

  const adapter = createVscodeLmAdapter({ selectChatModels, chatMessage: SYSTEM_FACTORY });
  assert.deepEqual(await adapter.resolveRoute({ provider: "copilot", model: "claude-sonnet" }), {
    provider: "copilot",
    model: "claude-sonnet",
  });
  assert.deepEqual(selectors[0], { vendor: "copilot", family: "claude-sonnet" });

  // Unknown family falls back to the same vendor, then to the host default.
  assert.deepEqual(await adapter.resolveRoute({ provider: "copilot", model: "no-such-model" }), {
    provider: "copilot",
    model: "gpt-4o",
  });
  assert.deepEqual(await adapter.resolveRoute({ provider: "unknown-vendor", model: "x" }), {
    provider: "copilot",
    model: "gpt-4o",
  });
  assert.deepEqual(await adapter.resolveRoute(undefined), { provider: "copilot", model: "gpt-4o" });
});

test("returns null — never a fabricated answer — when no model is selectable", async () => {
  const adapter = createVscodeLmAdapter({
    selectChatModels: async () => [],
    chatMessage: SYSTEM_FACTORY,
  });
  assert.equal(adapter.isAvailable(), false);
  assert.equal(await adapter.refresh(), 0);
  assert.equal(adapter.isAvailable(), false);
  assert.equal(await adapter.complete(PROMPT), null);
  assert.equal(adapter.lastFailureReason(), "no selectable chat model");
  assert.equal(await adapter.resolveRoute({ provider: "copilot", model: "gpt-4o" }), null);
});

test("degrades honestly on an empty stream, a host failure, and a mid-stream failure", async () => {
  const emptyAdapter = createVscodeLmAdapter({
    selectChatModels: async () =>
      [
        {
          name: "Empty",
          id: "empty",
          vendor: "copilot",
          family: "empty",
          version: "1",
          maxInputTokens: 1,
          countTokens: async () => 1,
          sendRequest: async () => ({ stream: (async function* empty() {})() }),
        },
      ] as never,
    chatMessage: SYSTEM_FACTORY,
  });
  assert.equal(await emptyAdapter.complete(PROMPT), null);
  assert.equal(emptyAdapter.lastFailureReason(), "empty completion");

  const failingAdapter = createVscodeLmAdapter({
    selectChatModels: async () =>
      [
        {
          name: "Broken",
          id: "broken",
          vendor: "copilot",
          family: "broken",
          version: "1",
          maxInputTokens: 1,
          countTokens: async () => 1,
          sendRequest: async () => {
            throw new Error("model unavailable");
          },
        },
      ] as never,
    chatMessage: SYSTEM_FACTORY,
  });
  assert.equal(await failingAdapter.complete(PROMPT), null);
  assert.equal(failingAdapter.lastFailureReason(), "model unavailable");

  const midStream = createVscodeLmAdapter({
    selectChatModels: async () =>
      [
        {
          name: "Flaky",
          id: "flaky",
          vendor: "copilot",
          family: "flaky",
          version: "1",
          maxInputTokens: 1,
          countTokens: async () => 1,
          sendRequest: async () => ({
            stream: (async function* streamParts() {
              yield { value: "partial " };
              throw new Error("stream died");
            })(),
          }),
        },
      ] as never,
    chatMessage: SYSTEM_FACTORY,
  });
  assert.equal(await midStream.complete(PROMPT), null);
  assert.equal(midStream.lastFailureReason(), "stream died");
});

test("honors caller aborts before delivery and mid-stream", async () => {
  let sendRequestCalls = 0;
  const selectChatModels: VscodeSelectChatModels = async () =>
    [
      {
        name: "Slow",
        id: "slow",
        vendor: "copilot",
        family: "slow",
        version: "1",
        maxInputTokens: 1,
        countTokens: async () => 1,
        sendRequest: async () => {
          sendRequestCalls += 1;
          return {
            stream: (async function* streamParts() {
              yield { value: "never " };
              yield { value: "delivered" };
            })(),
          };
        },
      },
    ] as never;

  const adapter = createVscodeLmAdapter({ selectChatModels, chatMessage: SYSTEM_FACTORY });

  const preAborted = new AbortController();
  preAborted.abort();
  assert.equal(await adapter.complete(PROMPT, { signal: preAborted.signal }), null);
  assert.equal(adapter.lastFailureReason(), "aborted before delivery");
  assert.equal(sendRequestCalls, 0);

  const midFlight = new AbortController();
  const pending = adapter.complete(PROMPT, { signal: midFlight.signal });
  midFlight.abort();
  assert.equal(await pending, null);
  assert.equal(adapter.lastFailureReason(), "aborted");
  assert.equal(sendRequestCalls, 1);
});

test("refresh survives a host that throws and reports no availability", async () => {
  const adapter = createVscodeLmAdapter({
    selectChatModels: async () => {
      throw new Error("lm service offline");
    },
    chatMessage: SYSTEM_FACTORY,
  });
  assert.equal(await adapter.refresh(), 0);
  assert.equal(adapter.isAvailable(), false);
  assert.equal(adapter.lastFailureReason(), "lm service offline");
  assert.deepEqual((await adapter.listModels?.()) ?? [], []);
  assert.equal(await adapter.complete(PROMPT), null);
});

test("default justification explains the workspace-only use to the consent prompt", () => {
  assert.match(VSCODE_LM_DEFAULT_JUSTIFICATION, /workspace/u);
  const adapter = createVscodeLmAdapter({ chatMessage: SYSTEM_FACTORY });
  assert.equal(typeof adapter.refresh, "function");
  assert.equal(typeof adapter.lastFailureReason, "function");
});
