/**
 * Transparent background AI model & auto-capture settings (`D010`, `WOS-64`).
 *
 * Offline coverage for `src/host/ai-settings.ts` + `src/host/service/ai-settings.ts`:
 *
 * 1. `ai.settings.get` defaults (`autoCaptureEnabled: true`, `backgroundModel: null`), enumerates
 *    every configured `ctx.llm` route, and resolves `effectiveModel` as
 *    `backgroundModel ?? DSH default ?? first configured route`.
 * 2. `ai.settings.update` persists through DSH's `configEditor` in a live profile and falls back to
 *    `.wikiwiz/telemetry.sqlite` (then memory) so standalone/CLI/test Hosts stay deterministic.
 * 3. The pinned `backgroundModel` actually reaches `ctx.llm` for an interactive completion, and
 *    clearing it returns to the DSH default route.
 * 4. Malformed update payloads are rejected with `VALIDATION_ERROR`, never silently coerced.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type {
  DshAgentModelSelection,
  DshConfigEditorService,
  DshHostLlmService,
  DshLlmGenerateOptions,
  DshLlmStreamChunk,
} from "../../src/contracts/dsh-sdk.js";
import type { AiSettingsUpdateResult, ProseSimplifyResult } from "../../src/contracts/rpc.js";
import { createWikiWizAiSettingsStore } from "../../src/host/ai-settings.js";
import { createWikiWizRpcFetchHandler } from "../../src/host/rpc.js";
import { withEffectiveRoute } from "../../src/host/llm.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import { createWikiWizLlmAdapter } from "../../src/host/llm.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";

const OWNER_PEER = { principal: { kind: "owner" as const } };

// ============================================================================
// Fake DSH services
// ============================================================================

interface RecordingLlm extends DshHostLlmService {
  readonly calls: DshLlmGenerateOptions[];
}

/** Records every `stream()` route so model-routing assertions are exact, not inferred. */
function makeRecordingLlm(reply = "Short and plain."): RecordingLlm {
  const calls: DshLlmGenerateOptions[] = [];
  return {
    calls,
    listProviders() {
      return [
        { id: "deepseek", name: "DeepSeek" },
        { id: "local", name: "Local" },
      ];
    },
    async listModels(provider: string) {
      if (provider === "deepseek") {
        return [
          {
            provider,
            id: "deepseek-pro-flash",
            name: "Pro Flash",
            description: "Fast Frontier-class route",
          },
          { provider, id: "deepseek-lite", name: "Lite" },
        ];
      }
      if (provider === "local") {
        return [{ provider, id: "qwen-local", name: "Qwen Local" }];
      }
      return [];
    },
    stream(options: DshLlmGenerateOptions): AsyncIterable<DshLlmStreamChunk> {
      calls.push(options);
      return (async function* () {
        yield { type: "text-delta", index: 0, text: reply } satisfies DshLlmStreamChunk;
        yield { type: "finish", reason: { kind: "stop" } } satisfies DshLlmStreamChunk;
      })();
    },
  };
}

interface FakeConfigEditor extends DshConfigEditorService {
  readonly edits: Readonly<Record<string, unknown>>[];
}

/** Minimal live-profile `configEditor`: mutates the Loader entry's live config in place. */
function makeConfigEditor(entry: { options: { config: Record<string, unknown> } }): FakeConfigEditor {
  const edits: Record<string, unknown>[] = [];
  const editor = {
    edits,
    async edit(target: unknown, updater: (current: Record<string, unknown>) => Record<string, unknown>) {
      const live = target as typeof entry;
      const next = updater(live.options.config);
      edits.push(next);
      live.options.config = next;
      return next;
    },
  };
  return editor as unknown as FakeConfigEditor;
}

interface Harness {
  readonly fixtureRoot: string;
  readonly defaultWorkspacePath: string;
  callRpc<TResult = unknown>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<{ readonly status: number; readonly body: { ok: boolean; result: TResult; error?: any } }>;
  cleanup(): void;
}

function makeHarness(options: {
  readonly workspacePath?: string;
  readonly llm?: DshHostLlmService;
  readonly llmRoute?: Readonly<DshAgentModelSelection>;
  readonly configEditor?: DshConfigEditorService;
  readonly fiberEntry?: unknown;
} = {}): Harness {
  const fixture =
    options.workspacePath === undefined ? createVaultFixture({ workspaceId: "ai-fixture" }) : null;
  const root = options.workspacePath ?? fixture!.root;
  const aiSettings = createWikiWizAiSettingsStore({
    ...(options.llm !== undefined ? { llm: options.llm } : {}),
    ...(options.llmRoute !== undefined ? { defaultModelRoute: options.llmRoute } : {}),
    ...(options.configEditor !== undefined ? { configEditor: options.configEditor } : {}),
    ...(options.fiberEntry !== undefined ? { fiberEntry: options.fiberEntry } : {}),
  });
  const handle = createWikiWizHostService({
    defaultWorkspacePath: root,
    ...(options.llm !== undefined ? { llm: options.llm } : {}),
    ...(options.llmRoute !== undefined ? { llmRoute: options.llmRoute } : {}),
    aiSettings,
  });
  const fetchRpc = createWikiWizRpcFetchHandler(handle.service);
  return {
    fixtureRoot: root,
    defaultWorkspacePath: root,
    async callRpc<TResult>(method: string, params: Record<string, unknown> = {}) {
      const res = await fetchRpc(
        new Request("http://127.0.0.1/api/wikiwiz/rpc", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "req-ai", method, params }),
        }),
        OWNER_PEER,
      );
      return { status: res.status, body: (await res.json()) as any };
    },
    cleanup(): void {
      handle.close();
      fixture?.cleanup();
    },
  };
}

/** Creates a bare temp directory that is *not* a WikiWiz vault. */
function makeNonVaultDir(): { readonly root: string; cleanup(): void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-ai-nonvault-"));
  return {
    root,
    cleanup(): void {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

// ============================================================================
// `ai.settings.get`
// ============================================================================

describe("ai.settings.get — transparent model & auto-capture defaults (`D010`)", () => {
  it("defaults auto-capture on, follows the DSH default model, and enumerates every ctx.llm route", async () => {
    const llm = makeRecordingLlm();
    const h = makeHarness({
      llm,
      llmRoute: { provider: "deepseek", model: "deepseek-pro-flash" },
    });
    try {
      const { status, body } = await h.callRpc<any>("ai.settings.get", {});
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      const settings = body.result;
      assert.equal(settings.autoCaptureEnabled, true);
      assert.equal(settings.backgroundModel, null);
      assert.deepEqual(settings.defaultModel, {
        provider: "deepseek",
        model: "deepseek-pro-flash",
      });
      assert.deepEqual(settings.effectiveModel, settings.defaultModel);
      assert.equal(settings.persistenceMode, "workspace-telemetry");
      assert.equal(settings.availableModels.length, 3);
      assert.deepEqual(
        settings.availableModels.map((m: any) => `${m.provider}/${m.model}`),
        ["deepseek/deepseek-pro-flash", "deepseek/deepseek-lite", "local/qwen-local"],
      );
      assert.equal(settings.availableModels[0].providerName, "DeepSeek");
      assert.equal(settings.availableModels[0].modelName, "Pro Flash");
      assert.equal(settings.availableModels[0].description, "Fast Frontier-class route");
    } finally {
      h.cleanup();
    }
  });

  it("falls back to the first configured route when no DSH default selection exists", async () => {
    const llm = makeRecordingLlm();
    const h = makeHarness({ llm });
    try {
      const settings = (await h.callRpc<any>("ai.settings.get", {})).body.result;
      assert.equal(settings.defaultModel, null);
      assert.deepEqual(settings.effectiveModel, {
        provider: "deepseek",
        model: "deepseek-pro-flash",
      });
    } finally {
      h.cleanup();
    }
  });

  it("degrades to an empty catalog in memory mode when ctx.llm and the vault are absent", async () => {
    const nonVault = makeNonVaultDir();
    const h = makeHarness({ workspacePath: nonVault.root });
    try {
      const { status, body } = await h.callRpc<any>("ai.settings.get", {});
      assert.equal(status, 200);
      assert.equal(body.result.autoCaptureEnabled, true);
      assert.deepEqual(body.result.availableModels, []);
      assert.equal(body.result.defaultModel, null);
      assert.equal(body.result.effectiveModel, null);
      assert.equal(body.result.persistenceMode, "memory");
    } finally {
      h.cleanup();
      nonVault.cleanup();
    }
  });
});

// ============================================================================
// `ai.settings.update`
// ============================================================================

describe("ai.settings.update — persistence and effective routing (`D010`)", () => {
  it("persists auto-capture off plus a pinned model across fresh store instances", async () => {
    const fixture = createVaultFixture({ workspaceId: "ai-persist-fixture" });
    const llm = makeRecordingLlm();
    const pinned = { provider: "local", model: "qwen-local" };
    try {
      const first = makeHarness({
        workspacePath: fixture.root,
        llm,
        llmRoute: { provider: "deepseek", model: "deepseek-pro-flash" },
      });
      const updated = await first.callRpc<AiSettingsUpdateResult>("ai.settings.update", {
        autoCaptureEnabled: false,
        backgroundModel: pinned,
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.result.autoCaptureEnabled, false);
      assert.deepEqual(updated.body.result.backgroundModel, pinned);
      assert.deepEqual(updated.body.result.effectiveModel, pinned);
      assert.equal(updated.body.result.persistenceMode, "workspace-telemetry");
      first.cleanup();

      // A brand-new Host (new process in production) reads the same telemetry document.
      const second = makeHarness({
        workspacePath: fixture.root,
        llm,
        llmRoute: { provider: "deepseek", model: "deepseek-pro-flash" },
      });
      try {
        const settings = (await second.callRpc<any>("ai.settings.get", {})).body.result;
        assert.equal(settings.autoCaptureEnabled, false);
        assert.deepEqual(settings.backgroundModel, pinned);
        assert.deepEqual(settings.defaultModel, { provider: "deepseek", model: "deepseek-pro-flash" });
        assert.deepEqual(settings.effectiveModel, pinned);
      } finally {
        second.cleanup();
      }
    } finally {
      fixture.cleanup();
    }
  });

  it("routes an actual interactive completion to the pinned model, then back to the DSH default", async () => {
    const llm = makeRecordingLlm("The compiler runs offline.");
    const fixture = createVaultFixture({ workspaceId: "ai-routing-fixture" });
    const handle = createWikiWizHostService({
      defaultWorkspacePath: fixture.root,
      llm,
      llmRoute: { provider: "deepseek", model: "deepseek-pro-flash" },
    });
    const fetchRpc = createWikiWizRpcFetchHandler(handle.service);
    const call = async <TResult>(method: string, params: Record<string, unknown> = {}) => {
      const res = await fetchRpc(
        new Request("http://127.0.0.1/api/wikiwiz/rpc", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "req-ai", method, params }),
        }),
        OWNER_PEER,
      );
      return (await res.json()) as { ok: boolean; result: TResult; error?: any };
    };
    try {
      const pinned = await call<AiSettingsUpdateResult>("ai.settings.update", {
        backgroundModel: { provider: "local", model: "qwen-local", reasoningEffort: "low" },
      });
      assert.equal(pinned.ok, true);

      const simplified = await call<ProseSimplifyResult>("prose.simplify", {
        passage: "The compiler is deterministic and offline.",
      });
      assert.equal(simplified.ok, true);
      assert.equal(simplified.result.synthesisMode, "llm");
      assert.equal(llm.calls.at(-1)?.provider, "local");
      assert.equal(llm.calls.at(-1)?.model, "qwen-local");

      // Clearing the override returns every call to the DSH default route.
      const cleared = await call<AiSettingsUpdateResult>("ai.settings.update", {
        backgroundModel: null,
      });
      assert.equal(cleared.ok, true);
      assert.equal(cleared.result.backgroundModel, null);
      const again = await call<ProseSimplifyResult>("prose.simplify", {
        passage: "The compiler is deterministic and offline.",
      });
      assert.equal(again.ok, true);
      assert.equal(llm.calls.at(-1)?.provider, "deepseek");
      assert.equal(llm.calls.at(-1)?.model, "deepseek-pro-flash");
    } finally {
      handle.close();
      fixture.cleanup();
    }
  });

  it("persists through the DSH config editor in a live profile without disturbing sibling config", async () => {
    const entry = { options: { config: { keepMe: "yes" } as Record<string, unknown> } };
    const editor = makeConfigEditor(entry);
    const h = makeHarness({ configEditor: editor, fiberEntry: entry });
    try {
      const before = (await h.callRpc<any>("ai.settings.get", {})).body.result;
      assert.equal(before.persistenceMode, "dsh-config");
      assert.equal(before.autoCaptureEnabled, true);

      const updated = await h.callRpc<AiSettingsUpdateResult>("ai.settings.update", {
        autoCaptureEnabled: false,
        backgroundModel: { provider: "deepseek", model: "deepseek-lite" },
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.result.persistenceMode, "dsh-config");
      assert.equal(editor.edits.length, 1);
      assert.equal(editor.edits[0]?.["keepMe"], "yes");
      assert.deepEqual(editor.edits[0]?.["aiSettings"], {
        autoCaptureEnabled: false,
        backgroundModel: { provider: "deepseek", model: "deepseek-lite" },
      });

      const after = (await h.callRpc<any>("ai.settings.get", {})).body.result;
      assert.equal(after.autoCaptureEnabled, false);
      assert.deepEqual(after.backgroundModel, { provider: "deepseek", model: "deepseek-lite" });
      assert.equal(after.persistenceMode, "dsh-config");
    } finally {
      h.cleanup();
    }
  });

  it("rejects malformed payloads with VALIDATION_ERROR instead of coercing them", async () => {
    const h = makeHarness();
    try {
      const badBoolean = await h.callRpc<any>("ai.settings.update", {
        autoCaptureEnabled: "false",
      });
      assert.equal(badBoolean.status, 422);
      assert.equal(badBoolean.body.error.code, "VALIDATION_ERROR");

      const badModel = await h.callRpc<any>("ai.settings.update", {
        backgroundModel: { provider: "deepseek" },
      });
      assert.equal(badModel.status, 422);
      assert.equal(badModel.body.error.code, "VALIDATION_ERROR");

      const badEffort = await h.callRpc<any>("ai.settings.update", {
        backgroundModel: { provider: "deepseek", model: "x", reasoningEffort: 3 },
      });
      assert.equal(badEffort.status, 422);
      assert.equal(badEffort.body.error.code, "VALIDATION_ERROR");
    } finally {
      h.cleanup();
    }
  });
});

// ============================================================================
// `withEffectiveRoute` seam
// ============================================================================

describe("withEffectiveRoute — D010 background-model decorator", () => {
  it("uses the resolved route by default but lets an explicit per-call route win", async () => {
    const llm = makeRecordingLlm("ok");
    const adapter = createWikiWizLlmAdapter(llm);
    const routed = withEffectiveRoute(adapter, async () => ({ provider: "local", model: "qwen-local" }));
    const basePrompt = {
      system: "s",
      user: "u",
      maxTokens: 32,
      temperature: 0,
      purpose: "test",
    };

    await routed.complete(basePrompt);
    assert.equal(llm.calls.at(-1)?.model, "qwen-local");

    await routed.complete(basePrompt, { route: { provider: "deepseek", model: "deepseek-lite" } });
    assert.equal(llm.calls.at(-1)?.model, "deepseek-lite");

    // An offline/absent override must not break the call: the adapter falls back to its own list.
    const noOverride = withEffectiveRoute(adapter, async () => null);
    await noOverride.complete(basePrompt);
    assert.equal(llm.calls.at(-1)?.model, "deepseek-pro-flash");
  });
});
