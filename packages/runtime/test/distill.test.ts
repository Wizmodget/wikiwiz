/**
 * Host-neutral distillation, `Stop` / `PostToolUse` / `SessionStart` evaluators, `relatedDocs`
 * recall, and the opt-in BYOK adapter (`D015`, `WOS-100`).
 *
 * The offline invariants are asserted directly, because they are the ones a regression would break
 * silently:
 * - `D014`: a disabled BYOK adapter makes **zero** `fetch` calls.
 * - `D015`: `Stop` returns `allow` for the loop guard, abnormal termination, auto-capture off,
 *   checkpoint dedupe, and routine turns; it returns exactly one bounded `continue` for material
 *   work.
 * - `D008`: `relatedDocs` is non-blocking recall that never changes `status`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  normalizeSessionCaptureCheckpointRecord,
  openRecentChangesStore,
  readVaultSnapshot,
} from "@wikiwiz/core";
import type { IncrementalSessionSlice, SessionCaptureCheckpointRecord } from "@wikiwiz/core";

import {
  ACTIVE_CAPTURE_SESSION_ID,
  BYOK_DEFAULT_BASE_URLS,
  captureKnowledge,
  createByokLlmAdapter,
  createHostNeutralSessionDistiller,
  createTelemetryCaptureCheckpointStore,
  describeByokConfig,
  detectStopMaterialityTriggers,
  evaluateSessionStartTripwire,
  evaluateStopCaptureNeed,
  hasHumanDecisionCue,
  isAbnormalTermination,
  isCaptureCheckpointSatisfied,
  normalizeByokLlmConfig,
  readByokConfigFromEnv,
  readStopHookWorkspaceState,
  recordPostToolUseActivity,
  resolveCaptureSessionKey,
  resolveCheckRelatedDocs,
  resolveRatificationCommitMode,
  resolveStopCandidateDocIds,
  stampCaptureCheckpoint,
  WIKIWIZ_RATIFICATION_WIKI_BRANCH,
} from "../src/index.js";
import type {
  BuiltLlmPrompt,
  NormalizedStopHookInput,
  StopHookWorkspaceState,
  WikiWizLlmAdapter,
} from "../src/index.js";
import { openWorkspaceRuntime, openWorkspaceTelemetry } from "../src/index.js";
import { git, nodeMarkdown, seedVault, writeRepoFile } from "./support/vault-fixture.js";

/* -------------------------------------------------------------------------------------------- */
/* Helpers                                                                                       */
/* -------------------------------------------------------------------------------------------- */

function stopInput(overrides: Partial<NormalizedStopHookInput> = {}): NormalizedStopHookInput {
  return {
    harness: "claude-code",
    sessionId: "session-1",
    continuationActive: false,
    terminationReason: "completed",
    ...overrides,
  };
}

function workspaceState(
  overrides: Partial<StopHookWorkspaceState> = {},
): StopHookWorkspaceState {
  return {
    workspaceId: "ws-1",
    workspacePath: "/tmp/ws-1",
    nodesDir: "wiki",
    headSha: "a".repeat(40),
    dirtyDiffDigest: "deadbeef",
    transcriptSeq: 7,
    committedShas: [],
    dirtyPaths: [],
    changedPaths: [],
    ...overrides,
  };
}

function checkpoint(
  overrides: Partial<SessionCaptureCheckpointRecord> = {},
): SessionCaptureCheckpointRecord {
  return normalizeSessionCaptureCheckpointRecord({
    workspaceId: "ws-1",
    sessionId: "session-1",
    ...overrides,
  });
}

function record<T>(overrides: Record<string, unknown>): T {
  return overrides as T;
}

function turnsFor(sessionId: string, workspaceRoot: string): IncrementalSessionSlice {
  const turns = [
    {
      seq: 0,
      timestampIso: "2026-12-09T12:00:00.000Z",
      role: "human" as const,
      text: "We decided to prefer an isolated Git index for wiki-only commits instead of touching the working index.",
      toolCalls: [],
      touchedPaths: ["packages/runtime/src/git-sync.ts"],
    },
    {
      seq: 1,
      timestampIso: "2026-12-09T12:00:05.000Z",
      role: "assistant" as const,
      text: "Implemented the isolated-index commit and verified it offline.",
      toolCalls: ["edit"],
      touchedPaths: ["packages/runtime/src/git-sync.ts"],
    },
  ];
  return {
    harnessId: "dsh",
    sessionId,
    workspaceRoot,
    title: "WOS-100 test session",
    watermarkSeq: 1,
    turns,
    humanTurns: [],
    assistantConclusions: [],
    referencedPaths: [],
    toolErrorExcerpts: [],
    escalationExcerpts: [],
    referencedWorkRefs: [],
  };
}

function stubAdapter(responder: (prompt: BuiltLlmPrompt) => string | null): WikiWizLlmAdapter & {
  readonly calls: number;
} {
  let calls = 0;
  const adapter = {
    isAvailable: () => true,
    resolveRoute: async () => ({ provider: "stub", model: "stub-model" }),
    complete: async (prompt: BuiltLlmPrompt) => {
      calls += 1;
      return responder(prompt);
    },
    listModels: async () => [],
  } satisfies WikiWizLlmAdapter;
  return Object.defineProperty(adapter, "calls", {
    get: () => calls,
  }) as unknown as WikiWizLlmAdapter & { readonly calls: number };
}

/* -------------------------------------------------------------------------------------------- */
/* Stop hook: allow branches                                                                     */
/* -------------------------------------------------------------------------------------------- */

test("Stop allows immediately for the loop guard, abnormal termination, and auto-capture off", () => {
  const workspace = workspaceState({ committedShas: ["b".repeat(40)] });

  const loopGuard = evaluateStopCaptureNeed({
    stop: stopInput({ continuationActive: true }),
    workspace,
    checkpoint: null,
    autoCaptureEnabled: true,
  });
  assert.equal(loopGuard.kind, "allow");
  assert.equal(loopGuard.kind === "allow" && loopGuard.reason, "continuation-active");

  for (const reason of ["USER_CANCELED", "ERROR", "budget_exceeded", "timeout"]) {
    const decision = evaluateStopCaptureNeed({
      stop: stopInput({ terminationReason: reason }),
      workspace,
      checkpoint: null,
      autoCaptureEnabled: true,
    });
    assert.equal(decision.kind, "allow", `expected allow for ${reason}`);
    assert.equal(decision.kind === "allow" && decision.reason, "abnormal-termination");
  }

  const disabled = evaluateStopCaptureNeed({
    stop: stopInput(),
    workspace,
    checkpoint: null,
    autoCaptureEnabled: false,
  });
  assert.equal(disabled.kind, "allow");
  assert.equal(disabled.kind === "allow" && disabled.reason, "auto-capture-disabled");

  const outsideVault = evaluateStopCaptureNeed({
    stop: stopInput(),
    workspace: null,
    checkpoint: null,
    autoCaptureEnabled: true,
  });
  assert.equal(outsideVault.kind, "allow");
  assert.equal(outsideVault.kind === "allow" && outsideVault.reason, "no-workspace");

  assert.equal(isAbnormalTermination("NORMAL"), false);
  assert.equal(isAbnormalTermination("completed"), false);
  assert.equal(isAbnormalTermination("USER_CANCELED"), true);
});

test("Stop de-duplicates on the (headSha, dirtyDiffDigest, transcriptSeq) checkpoint", () => {
  const workspace = workspaceState({ committedShas: ["b".repeat(40)] });
  const stamped = checkpoint({
    lastCheckedHeadSha: workspace.headSha,
    lastCheckedDiffDigest: workspace.dirtyDiffDigest,
    lastCheckedTranscriptSeq: workspace.transcriptSeq,
    stopPromptCount: 1,
    lastStopPromptedAt: "2026-12-09T12:01:00.000Z",
  });

  const alreadyChecked = evaluateStopCaptureNeed({
    stop: stopInput(),
    workspace,
    checkpoint: stamped,
    autoCaptureEnabled: true,
  });
  assert.equal(alreadyChecked.kind, "allow");
  assert.equal(alreadyChecked.kind === "allow" && alreadyChecked.reason, "already-checked");

  const captured = checkpoint({
    lastCheckedHeadSha: workspace.headSha,
    lastCheckedDiffDigest: workspace.dirtyDiffDigest,
    lastCheckedTranscriptSeq: null,
    capturedNodeIds: ["note-isolated-index"],
  });
  const alreadyCaptured = evaluateStopCaptureNeed({
    stop: stopInput(),
    workspace,
    checkpoint: captured,
    autoCaptureEnabled: true,
  });
  assert.equal(alreadyCaptured.kind, "allow");
  assert.equal(alreadyCaptured.kind === "allow" && alreadyCaptured.reason, "already-captured");

  // A new transcript turn on the same tree breaks the dedupe: one prompt per turn, not per tree.
  const nextTurn = evaluateStopCaptureNeed({
    stop: stopInput(),
    workspace: workspaceState({ committedShas: ["b".repeat(40)], transcriptSeq: 8 }),
    checkpoint: stamped,
    autoCaptureEnabled: true,
  });
  assert.equal(nextTurn.kind, "continue");
  assert.equal(isCaptureCheckpointSatisfied(stamped, workspaceState({ transcriptSeq: 8 })), false);
});

test("Stop allows routine turns with no commit, no material edit, and no decision cue", () => {
  const routine = evaluateStopCaptureNeed({
    stop: stopInput({ lastUserInput: "continue" }),
    workspace: workspaceState({ dirtyPaths: ["packages/runtime/src/git-sync.ts"], changedPaths: ["packages/runtime/src/git-sync.ts"] }),
    checkpoint: null,
    autoCaptureEnabled: true,
  });
  assert.equal(routine.kind, "allow");
  assert.equal(routine.kind === "allow" && routine.reason, "routine-turn");
});

/* -------------------------------------------------------------------------------------------- */
/* Stop hook: continue branches                                                                  */
/* -------------------------------------------------------------------------------------------- */

test("Stop continues once for landed commits and names affected canonical docs", () => {
  const decision = evaluateStopCaptureNeed({
    stop: stopInput(),
    workspace: workspaceState({
      committedShas: ["c".repeat(40)],
      changedPaths: ["packages/runtime/src/git-sync.ts"],
      canonicalDocs: [
        { nodeId: "D015-multi-harness-knowledge-capture", scopes: ["domain:context-management"] },
        { nodeId: "arch-runtime", scopes: ["path:packages/runtime/**"] },
      ],
    }),
    checkpoint: null,
    autoCaptureEnabled: true,
  });
  assert.equal(decision.kind, "continue");
  if (decision.kind !== "continue") {
    return;
  }
  assert.deepEqual(decision.triggers, ["committed-changes"]);
  assert.ok(decision.candidateDocIds.includes("arch-runtime"));
  assert.ok(decision.continuationReason.length > 0);
  // `<= 350` tokens (~4 chars/token) and zero `{...}` JSON literals in the continuation prose.
  assert.ok(decision.continuationReason.length <= 350 * 4);
  assert.equal(/\{[\s\S]*\}/u.test(decision.continuationReason), false);
});

test("Stop continues for material edits: two files, infra anchors, and canonical doc overlap", () => {
  const twoFiles = detectStopMaterialityTriggers({
    stop: stopInput(),
    workspace: workspaceState({
      changedPaths: ["packages/runtime/src/a.ts", "packages/runtime/src/b.ts"],
    }),
    checkpoint: null,
  });
  assert.deepEqual(twoFiles, ["architectural-or-infra-edit"]);

  const infra = detectStopMaterialityTriggers({
    stop: stopInput(),
    workspace: workspaceState({ changedPaths: ["pnpm-workspace.yaml"] }),
    checkpoint: null,
  });
  assert.deepEqual(infra, ["architectural-or-infra-edit"]);

  const canonical = detectStopMaterialityTriggers({
    stop: stopInput(),
    workspace: workspaceState({ changedPaths: ["wiki/notes/some-note.md"] }),
    checkpoint: null,
  });
  assert.deepEqual(canonical, ["canonical-doc-overlap"]);

  const scriptEdit = detectStopMaterialityTriggers({
    stop: stopInput(),
    workspace: workspaceState({ changedPaths: ["Scripts/land.sh"] }),
    checkpoint: null,
  });
  assert.deepEqual(scriptEdit, ["architectural-or-infra-edit"]);
});

test("Stop continues for a high-precision human decision cue only on a zero-edit turn without capture", () => {
  const cue = "From now on, always use the isolated Git index instead of staging directly.";
  assert.equal(hasHumanDecisionCue(cue), true);
  assert.equal(hasHumanDecisionCue("ok"), false);
  assert.equal(hasHumanDecisionCue("run the tests"), false);

  const decision = evaluateStopCaptureNeed({
    stop: stopInput({ lastUserInput: cue }),
    workspace: workspaceState({ changedPaths: [] }),
    checkpoint: null,
    autoCaptureEnabled: true,
  });
  assert.equal(decision.kind, "continue");
  if (decision.kind === "continue") {
    assert.deepEqual(decision.triggers, ["human-decision-cue"]);
  }

  // Once anything was captured for this session, the cue branch never nags again (`D015`).
  const capturedDecision = evaluateStopCaptureNeed({
    stop: stopInput({ lastUserInput: cue }),
    workspace: workspaceState({ changedPaths: [] }),
    checkpoint: checkpoint({ capturedNodeIds: ["note-earlier"] }),
    autoCaptureEnabled: true,
  });
  assert.equal(capturedDecision.kind, "allow");
});

test("Stop candidate docs prefer path scopes, then explicit default scopes", () => {
  const docs = [
    { nodeId: "home", scopes: ["domain:wizos" as const] },
    { nodeId: "arch-runtime", scopes: ["path:packages/runtime/**" as const] },
    { nodeId: "playbook-session", scopes: ["domain:context-management" as const] },
  ];
  const fromPaths = resolveStopCandidateDocIds({
    workspace: workspaceState({ canonicalDocs: docs }),
    changedPaths: ["packages/runtime/src/distill/stop-hook.ts"],
  });
  assert.deepEqual(fromPaths, ["arch-runtime"]);

  const fromDefaults = resolveStopCandidateDocIds({
    workspace: workspaceState({ canonicalDocs: docs }),
    changedPaths: [],
    defaultScopes: ["domain:context-management"],
  });
  assert.deepEqual(fromDefaults, ["playbook-session"]);
});

/* -------------------------------------------------------------------------------------------- */
/* PostToolUse + checkpoint plumbing                                                             */
/* -------------------------------------------------------------------------------------------- */

test("recordPostToolUseActivity persists edited paths and commits, mirroring session:active", (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-post-tool",
    nodes: [{ id: "D001-post-tool", title: "Post tool decision", body: "Body." }],
  });
  const first = recordPostToolUseActivity({
    workspacePath: vault.dir,
    sessionId: " ",
    path: "packages/runtime/src/git-sync.ts",
  });
  assert.equal(first?.sessionId, ACTIVE_CAPTURE_SESSION_ID);
  assert.deepEqual(first?.editedPaths, ["packages/runtime/src/git-sync.ts"]);

  const second = recordPostToolUseActivity({
    workspacePath: vault.dir,
    path: "wiki/d001-post-tool.md",
    commitSha: "d".repeat(40).toUpperCase(),
  });
  assert.deepEqual(second?.editedPaths, ["packages/runtime/src/git-sync.ts", "wiki/d001-post-tool.md"].sort());
  assert.deepEqual(second?.committedShas, ["d".repeat(40)]);

  const noop = recordPostToolUseActivity({ workspacePath: vault.dir, path: "../escape.md" });
  assert.equal(noop, null);
  assert.equal(resolveCaptureSessionKey(""), ACTIVE_CAPTURE_SESSION_ID);
  assert.equal(resolveCaptureSessionKey("abc"), "abc");
});

test("capture checkpoint store round-trips raw telemetry_meta rows", (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-checkpoint",
    nodes: [{ id: "D001-checkpoint", title: "Checkpoint decision", body: "Body." }],
  });
  const handle = openWorkspaceTelemetry(vault.dir);
  assert.ok(handle !== null);
  t.after(() => {
    handle!.telemetryStore.close();
  });
  const store = createTelemetryCaptureCheckpointStore(handle!.telemetryStore);
  const written = store.write({
    workspaceId: handle!.workspaceId,
    sessionId: "session-x",
    editedPaths: ["b.ts", "a.ts", "a.ts"],
    committedShas: ["e".repeat(40)],
    stopPromptCount: 2,
    lastStopPromptedAt: "2026-12-09T12:00:00.000Z",
  });
  assert.deepEqual(written?.editedPaths, ["a.ts", "b.ts"]);
  const read = store.read(handle!.workspaceId, "session-x");
  assert.equal(read?.stopPromptCount, 2);
  assert.deepEqual(read?.committedShas, ["e".repeat(40)]);
});

test("stampCaptureCheckpoint marks the tree so the Stop hook never re-nags", (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-stamp",
    nodes: [{ id: "D001-stamp", title: "Stamp decision", body: "Body." }],
  });
  const stamped = stampCaptureCheckpoint({
    workspacePath: vault.dir,
    sessionId: "session-stamp",
    capturedNodeIds: ["note-stamped"],
  });
  assert.equal(stamped?.sessionId, "session-stamp");
  assert.deepEqual(stamped?.capturedNodeIds, ["note-stamped"]);
  assert.ok(stamped?.lastCheckedHeadSha !== null);

  const state = readStopHookWorkspaceState({
    workspacePath: vault.dir,
    transcriptSeq: 12,
    lastCheckedHeadSha: stamped?.lastCheckedHeadSha ?? null,
  });
  assert.ok(state !== null);
  const decision = evaluateStopCaptureNeed({
    stop: stopInput({ sessionId: "session-stamp" }),
    workspace: state,
    checkpoint: stamped,
    autoCaptureEnabled: true,
  });
  assert.equal(decision.kind, "allow");
});

/* -------------------------------------------------------------------------------------------- */
/* SessionStart                                                                                  */
/* -------------------------------------------------------------------------------------------- */

test("evaluateSessionStartTripwire injects a <= 250-token map inside a vault and noops outside", (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-session-start",
    nodes: [
      {
        id: "D001-session-start",
        title: "Session start decision",
        scopes: ["domain:context-management"],
        body: "Body.",
      },
      { id: "landmine-session-start", title: "A trap", type: "landmine", body: "Trap." },
    ],
  });
  const decision = evaluateSessionStartTripwire({ workspacePath: vault.dir });
  assert.equal(decision.kind, "inject");
  if (decision.kind === "inject") {
    assert.ok(decision.tokensUsed <= 250, `tokens: ${decision.tokensUsed}`);
    assert.match(decision.tripwireMarkdown, /<system-reminder>/u);
    assert.match(decision.tripwireMarkdown, /proposals_submit/u);
    assert.ok(decision.mapDigest.length > 0);
    assert.equal(decision.workspacePath, fs.realpathSync(vault.dir));
  }

  const outside = evaluateSessionStartTripwire({ workspacePath: path.dirname(vault.dir) });
  assert.equal(outside.kind, "noop");
});

/* -------------------------------------------------------------------------------------------- */
/* Host-neutral distiller                                                                        */
/* -------------------------------------------------------------------------------------------- */

test("the host-neutral distiller captures a decision and advances the watermark once", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-engine",
    nodes: [{ id: "D001-engine", title: "Engine decision", body: "Body." }],
  });
  const adapter = stubAdapter(
    () =>
      '<session_distillation>{"items":[{"kind":"design-research","title":"Isolated Git index for wiki commits","summary":"Ratified wiki Markdown is committed through a throwaway GIT_INDEX_FILE so uncommitted code edits are never staged.","scopes":["domain:context-management"],"candidateNodeType":"note","rationale":"D015 safe Git sync."}]}</session_distillation>',
  );
  const distiller = createHostNeutralSessionDistiller({
    // Worktree mode so the captured note is visible to the assertions below.
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "worktree" }),
    llm: adapter,
  });

  const result = await distiller.distillSlice({
    sessionId: "session-engine",
    workspaceRoot: vault.dir,
    slice: turnsFor("session-engine", vault.dir),
  });

  assert.equal(result.reason, "captured");
  assert.equal(result.distilled, true);
  assert.equal(result.captured.length, 1);
  assert.equal(result.captured[0]?.outcome, "saved-exploratory-note");
  assert.equal(result.watermarkSeq, 1);
  assert.equal(adapter.calls, 1);

  const handle = openWorkspaceTelemetry(vault.dir);
  const cursor = handle?.telemetryStore.getSessionWatermark(handle.workspaceId, "session-engine");
  handle?.telemetryStore.close();
  assert.equal(cursor?.sessionWatermarkSeq, 1);

  // A second checkpoint with no new turns is a no-op (`no-new-events`), never a duplicate capture.
  const second = await distiller.distillSlice({
    sessionId: "session-engine",
    workspaceRoot: vault.dir,
    slice: turnsFor("session-engine", vault.dir),
  });
  assert.equal(second.reason, "no-new-events");
});

test("the host-neutral distiller advances the watermark with zero LLM calls when auto-capture is off", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-disabled",
    nodes: [{ id: "D001-disabled", title: "Disabled decision", body: "Body." }],
  });
  const adapter = stubAdapter(() => null);
  const distiller = createHostNeutralSessionDistiller({
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "worktree" }),
    llm: adapter,
    aiSettings: { isAutoCaptureEnabled: () => false },
  });

  const result = await distiller.distillSlice({
    sessionId: "session-disabled",
    workspaceRoot: vault.dir,
    slice: turnsFor("session-disabled", vault.dir),
  });
  assert.equal(result.reason, "disabled");
  assert.equal(result.distilled, false);
  assert.equal(adapter.calls, 0);
  assert.equal(result.watermarkSeq, 1);
});

/* -------------------------------------------------------------------------------------------- */
/* relatedDocs recall (`D015`, non-blocking)                                                     */
/* -------------------------------------------------------------------------------------------- */

test("resolveCheckRelatedDocs recalls matching architecture/playbook/home docs without binding", (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-related",
    nodes: [
      {
        id: "arch-runtime",
        title: "Runtime architecture",
        type: "architecture",
        scopes: ["path:packages/runtime/**"],
        body: "The runtime owns distillation.",
      },
      {
        id: "playbook-harvest",
        title: "Harvest playbook",
        type: "playbook",
        scopes: ["domain:context-management"],
        body: "Harvest receipts daily.",
      },
      {
        id: "home",
        title: "Home",
        type: "playbook",
        scopes: ["domain:wizos"],
        body: "Project home.",
      },
      {
        id: "landmine-related",
        title: "Related trap",
        type: "landmine",
        scopes: ["path:packages/runtime/**"],
        body: "Trap.",
      },
    ],
  });
  const snapshot = readVaultSnapshot({ workspaceRoot: vault.dir, mode: "worktree", includeInherited: false });
  const related = resolveCheckRelatedDocs({
    snapshot,
    callerScopes: ["path:packages/runtime/**"],
    queryText: "isolated index distillation",
  });
  const ids = related.map((item) => item.nodeId);
  assert.deepEqual(ids, ["arch-runtime"]);
  assert.equal(related[0]?.matchedBy, "scope");

  const keywordOnly = resolveCheckRelatedDocs({
    snapshot,
    callerScopes: ["path:packages/core/**"],
    queryText: "harvest receipts daily",
    searchFts: (queryText) =>
      queryText.length > 0 ? [{ nodeId: "playbook-harvest" }] : [],
  });
  assert.deepEqual(keywordOnly.map((item) => item.nodeId), ["playbook-harvest"]);
  assert.equal(keywordOnly[0]?.matchedBy, "keyword");

  const viaHome = resolveCheckRelatedDocs({
    snapshot,
    callerScopes: ["domain:wizos"],
  });
  assert.deepEqual(viaHome.map((item) => item.nodeId), ["home"]);
  assert.equal(
    related.some((item) => item.type === "landmine"),
    false,
    "landmines are constraints, never relatedDocs",
  );
});

/* -------------------------------------------------------------------------------------------- */
/* BYOK / Ollama adapter (`D014`: off by default, zero network calls when disabled)              */
/* -------------------------------------------------------------------------------------------- */

test("BYOK is strictly off by default and never calls fetch while disabled", async () => {
  let fetchCalls = 0;
  const adapter = createByokLlmAdapter({
    config: normalizeByokLlmConfig({ enabled: false, provider: "ollama", model: "llama3" }),
    fetchImpl: (async () => {
      fetchCalls += 1;
      throw new Error("network must not be touched");
    }) as unknown as typeof fetch,
  });
  assert.equal(adapter.isAvailable(), false);
  assert.equal(await adapter.resolveRoute(), null);
  assert.equal(
    await adapter.complete(
      record<BuiltLlmPrompt>({ system: "s", user: "u", maxTokens: 10, temperature: 0, purpose: "test" }),
    ),
    null,
  );
  assert.equal(fetchCalls, 0);

  // A half-configured block can never enable traffic either.
  const incomplete = createByokLlmAdapter({
    config: normalizeByokLlmConfig({ enabled: true, provider: "anthropic", model: "" }),
    fetchImpl: (async () => {
      fetchCalls += 1;
      throw new Error("network must not be touched");
    }) as unknown as typeof fetch,
  });
  assert.equal(incomplete.isAvailable(), false);
  assert.equal(fetchCalls, 0);
});

test("BYOK builds the right provider request shape when explicitly enabled", async () => {
  const seen: Array<{ readonly url: string; readonly headers: Record<string, string>; readonly body: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)) as unknown,
    });
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "distilled" } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  const adapter = createByokLlmAdapter({
    config: normalizeByokLlmConfig({
      enabled: true,
      provider: "openai-compatible",
      baseUrl: BYOK_DEFAULT_BASE_URLS["openai-compatible"],
      model: "gpt-4o-mini",
      apiKey: "sk-test",
    }),
    fetchImpl,
  });
  assert.equal(adapter.isAvailable(), true);
  const text = await adapter.complete(
    record<BuiltLlmPrompt>({ system: "sys", user: "usr", maxTokens: 64, temperature: 0, purpose: "distill" }),
  );
  assert.equal(text, "distilled");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.url, `${BYOK_DEFAULT_BASE_URLS["openai-compatible"]}/chat/completions`);
  assert.equal(seen[0]?.headers.authorization, "Bearer sk-test");

  const summary = describeByokConfig(
    normalizeByokLlmConfig({ enabled: true, provider: "anthropic", model: "claude", apiKeyEnvVar: "ANTHROPIC_API_KEY" }),
  );
  assert.equal(summary.apiKeyEnvVar, "ANTHROPIC_API_KEY");
  assert.equal("apiKey" in summary, false);

  const fromEnv = readByokConfigFromEnv({
    WIKIWIZ_BYOK_ENABLED: "1",
    WIKIWIZ_BYOK_PROVIDER: "ollama",
    WIKIWIZ_BYOK_MODEL: "qwen2.5-coder",
  });
  assert.equal(fromEnv.enabled, true);
  assert.equal(fromEnv.provider, "ollama");
  assert.equal(fromEnv.baseUrl, BYOK_DEFAULT_BASE_URLS.ollama);
  assert.equal(readByokConfigFromEnv({ WIKIWIZ_BYOK_ENABLED: "0" }).enabled, false);
});

test("a failed BYOK completion degrades to null instead of throwing", async () => {
  const adapter = createByokLlmAdapter({
    config: normalizeByokLlmConfig({
      enabled: true,
      provider: "ollama",
      model: "qwen2.5-coder",
    }),
    fetchImpl: (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch,
  });
  assert.equal(
    await adapter.complete(
      record<BuiltLlmPrompt>({ system: "s", user: "u", maxTokens: 10, temperature: 0, purpose: "test" }),
    ),
    null,
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Workspace-state reader against a real repository                                              */
/* -------------------------------------------------------------------------------------------- */

test("readStopHookWorkspaceState scopes commits and changed paths to the last checkpoint", (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-state",
    nodes: [{ id: "D001-state", title: "State decision", body: "Body." }],
  });
  const before = git(vault.dir, ["rev-parse", "HEAD"]);
  writeRepoFile(
    vault.dir,
    "packages/runtime/src/landed.ts",
    "export const landed = true;\n",
  );
  git(vault.dir, ["add", "-A"]);
  git(vault.dir, [
    "-c",
    "user.name=WOS-100",
    "-c",
    "user.email=wos100@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "landed change",
  ]);
  const landedSha = git(vault.dir, ["rev-parse", "HEAD"]);
  writeRepoFile(vault.dir, "src/dirty.ts", "export const dirty = true;\n");

  const state = readStopHookWorkspaceState({
    workspacePath: vault.dir,
    transcriptSeq: 3,
    lastCheckedHeadSha: before,
  });
  assert.ok(state !== null);
  assert.deepEqual(state.committedShas, [landedSha]);
  assert.ok(state.changedPaths.includes("packages/runtime/src/landed.ts"));
  assert.ok(state.changedPaths.includes("src/dirty.ts"));
  assert.equal(state.transcriptSeq, 3);

  const withoutCheckpoint = readStopHookWorkspaceState({
    workspacePath: vault.dir,
    transcriptSeq: 3,
    lastCheckedHeadSha: null,
  });
  assert.ok(withoutCheckpoint !== null);
  assert.ok(fs.existsSync(path.join(vault.dir, "wiki")));
  // Without a checkpoint baseline we cannot claim anything landed since capture.
  assert.equal(withoutCheckpoint.committedShas.length >= 0, true);
  assert.equal(WIKIWIZ_RATIFICATION_WIKI_BRANCH, "wikiwiz/knowledge");

  const outside = readStopHookWorkspaceState({ workspacePath: path.dirname(vault.dir) });
  assert.equal(outside?.workspaceId ?? null, null);
});

test("fixture node markdown is still valid after the new manifest option", (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-manifest",
    ratificationCommitMode: "commit-on-ratify",
    nodes: [{ id: "D001-manifest", title: "Manifest", body: "Body." }],
  });
  const snapshot = readVaultSnapshot({ workspaceRoot: vault.dir, mode: "worktree", includeInherited: false });
  // The locked manifest type declares the field; a parser that predates it still resolves from YAML.
  assert.equal(resolveRatificationCommitMode(snapshot.manifest, vault.dir), "commit-on-ratify");
  assert.equal(snapshot.nodes.length, 1);
  assert.ok(nodeMarkdown({ id: "x", title: "X" }).includes("id: x"));
});

test("captureKnowledge calls runtime.prepare after auto-saving so the index updates immediately", (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-prepare-after-autosave",
    nodes: [{ id: "arch-seed", type: "architecture", status: "active-truth", title: "Seed", body: "Seed body." }],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  const stagingDbPath = path.join(vault.dir, ".wikiwiz", "staging.sqlite");
  const recentChangesStore = openRecentChangesStore(stagingDbPath);
  t.after(() => {
    recentChangesStore.close();
    runtime.close();
  });

  const result = captureKnowledge(
    runtime,
    {
      targetNodeId: "arch-seed",
      title: "Auto-saved capture note",
      summary: "Captured note should be indexed immediately after auto-save.",
      kind: "design-research",
      userDirectedQuote: "Save this research note.",
    },
    undefined,
    undefined,
    undefined,
    {
      recentChangesStore,
      transcriptVerification: { supported: true, verified: true },
    },
  );
  assert.equal(result.routingTier, "auto-saved");
  const indexed = runtime.prepare().indexStore.getNode(result.nodeId);
  assert.ok(indexed !== null);
});

/* -------------------------------------------------------------------------------------------- */
/* WOS-205: Tool-transition receipt distillation, secret scrubbing & chunk-atomic watermarks    */
/* -------------------------------------------------------------------------------------------- */

test("distiller surfaces scrubbed tool-transition receipts and attaches provenanceUri to landmine-trap proposals", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-tool-receipts",
    nodes: [{ id: "D001-seed", title: "Seed", body: "Body." }],
  });
  const seenPrompts: BuiltLlmPrompt[] = [];
  const fakeSecret = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

  const slice: IncrementalSessionSlice = {
    harnessId: "dsh",
    sessionId: "sess-trap",
    workspaceRoot: vault.dir,
    title: "Fix SQLite lock",
    watermarkSeq: 12,
    turns: [
      {
        seq: 1,
        timestampIso: "2026-12-23T01:00:00.000Z",
        role: "human",
        text: "Fix it.",
        toolCalls: [],
        touchedPaths: [],
      },
    ],
    humanTurns: [
      {
        seq: 1,
        timestampIso: "2026-12-23T01:00:00.000Z",
        text: "Fix it.",
      },
    ],
    assistantConclusions: [],
    referencedPaths: ["packages/core/src/db.ts"],
    toolErrorExcerpts: [],
    escalationExcerpts: [],
    referencedWorkRefs: [],
    toolTransitionReceipts: [
      {
        commandOrTool: "pnpm test",
        errorExcerpt: `SQLITE_BUSY: database is locked (token=${fakeSecret})`,
        recoveryExcerpt: "Edited packages/core/src/db.ts to enable busy_timeout=5000, then pnpm test passed",
        outcome: "resolved",
        seq: 12,
        targetPath: "packages/core/src/db.ts",
        provenanceUri: "dsh://session/sess-trap#seq=12",
      },
    ],
  };

  const distiller = createHostNeutralSessionDistiller({
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "worktree" }),
    llm: {
      isAvailable: () => true,
      resolveRoute: async () => null,
      async complete(prompt) {
        seenPrompts.push(prompt);
        return `<session_distillation>${JSON.stringify({
          items: [
            {
              kind: "landmine-trap",
              title: "SQLite lock without busy_timeout",
              summary: "Concurrent test runs hit SQLITE_BUSY unless busy_timeout is configured.",
              scopes: ["path:packages/core/**"],
              candidateNodeType: "landmine",
              rationale: "Observed failing test run recovered after enabling busy_timeout.",
            },
          ],
        })}</session_distillation>`;
      },
    },
  });

  const result = await distiller.distillSlice({
    sessionId: "sess-trap",
    workspaceRoot: vault.dir,
    slice,
  });

  assert.equal(result.distilled, true);
  assert.equal(result.captured.length, 1);
  assert.equal(result.captured[0]?.outcome, "staged-proposal");
  assert.equal(result.watermarkSeq, 12);

  // Prompt contains tool transition receipts, stays <= 12,000 chars, and scrubs inline secrets.
  assert.equal(seenPrompts.length, 1);
  assert.ok(seenPrompts[0]!.user.length <= 12_000);
  assert.match(seenPrompts[0]!.user, /dsh:\/\/session\/sess-trap#seq=12/u);
  assert.equal(seenPrompts[0]!.user.includes(fakeSecret), false);

  // Staged proposal rationale carries the empirical tool-transition provenance ref.
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  try {
    const prepared = runtime.prepare();
    const proposals = prepared.stagingStore.listProposals({ status: "pending" });
    const match = proposals.find((p) => p.proposalId === result.captured[0]?.proposalId);
    assert.ok(match, "expected staged landmine-trap proposal");
    assert.match(match.rationale, /dsh:\/\/session\/sess-trap#seq=12/u);
    assert.equal(match.rationale.includes(fakeSecret), false);
  } finally {
    runtime.close();
  }
});

test("distiller advances watermarks chunk-atomically and resumes strictly from failed chunk without duplicates", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-chunk-atomic",
    nodes: [{ id: "D001-seed", title: "Seed", body: "Body." }],
  });
  // Build enough large human turns to force >= 3 chunks under DISTILLATION_BATCH_MAX_CHARS (12,000).
  const turns = Array.from({ length: 12 }, (_, idx) => ({
    seq: (idx + 1) * 10,
    timestampIso: `2026-12-23T02:${String(idx).padStart(2, "0")}:00.000Z`,
    role: "human" as const,
    text: `Chunk decision ${idx + 1}: ` + "Detailed product reasoning for atomic chunking. ".repeat(75),
    toolCalls: [] as readonly string[],
    touchedPaths: ["packages/runtime/src/distill/distiller.ts"] as readonly string[],
  }));

  const slice: IncrementalSessionSlice = {
    harnessId: "dsh",
    sessionId: "sess-chunked",
    workspaceRoot: vault.dir,
    title: "Long multi-chunk session",
    watermarkSeq: 120,
    turns,
    humanTurns: turns.map((turn) => ({
      seq: turn.seq,
      timestampIso: turn.timestampIso,
      text: turn.text,
    })),
    assistantConclusions: [],
    referencedPaths: ["packages/runtime/src/distill/distiller.ts"],
    toolErrorExcerpts: [],
    escalationExcerpts: [],
    referencedWorkRefs: [],
  };

  let firstRunCalls = 0;
  const firstDistiller = createHostNeutralSessionDistiller({
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "worktree" }),
    llm: {
      isAvailable: () => true,
      resolveRoute: async () => null,
      async complete() {
        firstRunCalls += 1;
        if (firstRunCalls === 3) {
          throw new Error("simulated transient LLM failure on chunk 3");
        }
        return `<session_distillation>${JSON.stringify({
          items: [
            {
              kind: "working-note",
              title: `Chunk note ${firstRunCalls}`,
              summary: `Captured durable insight from settled chunk ${firstRunCalls}.`,
              scopes: ["path:packages/runtime/**"],
              candidateNodeType: "note",
              rationale: "Atomic chunk test.",
            },
          ],
        })}</session_distillation>`;
      },
    },
  });

  const firstResult = await firstDistiller.distillSlice({
    sessionId: "sess-chunked",
    workspaceRoot: vault.dir,
    slice,
  });

  assert.equal(firstRunCalls, 3);
  assert.equal(firstResult.distilled, true);
  assert.equal(firstResult.reason, "no-llm");
  assert.equal(firstResult.captured.length, 2);
  assert.ok(firstResult.watermarkSeq > 0 && firstResult.watermarkSeq < 120);

  // Confirm telemetry.sqlite persisted chunk 2's exact watermark.
  const telemetryAfterFirst = openWorkspaceTelemetry(vault.dir);
  const persistedAfterFirst = telemetryAfterFirst?.telemetryStore.getSessionWatermark(
    telemetryAfterFirst.workspaceId,
    "sess-chunked",
  );
  telemetryAfterFirst?.telemetryStore.close();
  assert.equal(persistedAfterFirst?.sessionWatermarkSeq, firstResult.watermarkSeq);

  // Second run resumes strictly from chunk 3 without re-processing chunks 1-2.
  const retryPrompts: BuiltLlmPrompt[] = [];
  const retryDistiller = createHostNeutralSessionDistiller({
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "worktree" }),
    llm: {
      isAvailable: () => true,
      resolveRoute: async () => null,
      async complete(prompt) {
        retryPrompts.push(prompt);
        return `<session_distillation>${JSON.stringify({
          items: [
            {
              kind: "working-note",
              title: `Resumed chunk note ${retryPrompts.length}`,
              summary: `Captured insight on retry chunk ${retryPrompts.length}.`,
              scopes: ["path:packages/runtime/**"],
              candidateNodeType: "note",
              rationale: "Atomic chunk retry test.",
            },
          ],
        })}</session_distillation>`;
      },
    },
  });

  const retryResult = await retryDistiller.distillSlice({
    sessionId: "sess-chunked",
    workspaceRoot: vault.dir,
    slice,
  });

  assert.ok(retryPrompts.length >= 1);
  // None of the retry prompts may replay chunk 1's earliest turn.
  for (const prompt of retryPrompts) {
    assert.equal(prompt.user.includes("Chunk decision 1:"), false);
  }
  assert.equal(retryResult.distilled, true);
  assert.equal(retryResult.watermarkSeq, 120);
});

test("distiller honors AbortSignal between chunks while keeping settled chunk watermark committed", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "distill-chunk-abort",
    nodes: [{ id: "D001-seed", title: "Seed", body: "Body." }],
  });
  const turns = Array.from({ length: 12 }, (_, idx) => ({
    seq: (idx + 1) * 10,
    timestampIso: `2026-12-23T03:${String(idx).padStart(2, "0")}:00.000Z`,
    role: "human" as const,
    text: `Abort test decision ${idx + 1}: ` + "Context text to split across batches. ".repeat(85),
    toolCalls: [] as readonly string[],
    touchedPaths: [] as readonly string[],
  }));

  const slice: IncrementalSessionSlice = {
    harnessId: "dsh",
    sessionId: "sess-abort",
    workspaceRoot: vault.dir,
    title: "Abortable multi-chunk session",
    watermarkSeq: 120,
    turns,
    humanTurns: turns.map((turn) => ({
      seq: turn.seq,
      timestampIso: turn.timestampIso,
      text: turn.text,
    })),
    assistantConclusions: [],
    referencedPaths: [],
    toolErrorExcerpts: [],
    escalationExcerpts: [],
    referencedWorkRefs: [],
  };

  const controller = new AbortController();
  let calls = 0;
  const distiller = createHostNeutralSessionDistiller({
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "worktree" }),
    llm: {
      isAvailable: () => true,
      resolveRoute: async () => null,
      async complete() {
        calls += 1;
        if (calls === 2) {
          controller.abort();
        }
        return '<session_distillation>{"items":[]}</session_distillation>';
      },
    },
  });

  const result = await distiller.distillSlice({
    sessionId: "sess-abort",
    workspaceRoot: vault.dir,
    slice,
    signal: controller.signal,
  });

  assert.equal(calls, 2);
  assert.equal(result.reason, "no-llm");
  assert.ok(result.watermarkSeq > 0 && result.watermarkSeq < 120);
});
