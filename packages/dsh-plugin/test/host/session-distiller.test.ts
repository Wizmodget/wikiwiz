/**
 * Incremental Host session distiller suite (`D007`, `test/host/session-distiller.test.ts`).
 *
 * Offline coverage for `src/host/session-distiller.ts`:
 *
 * 1. Human-turn extraction strips `<system-reminder>` frames and `agent-instructions` /
 *    `wikiwiz-auto-context` injections.
 * 2. Assistant conclusions keep only the final non-interrupted message per turn.
 * 3. `turn/end` checkpoints distil through `ctx.llm`, capture `D003`-safely, and persist the
 *    per-session watermark in `.wikiwiz/telemetry.sqlite`.
 * 4. Incremental semantics: no new events -> no LLM call; routine turns -> watermark only;
 *    unavailable/unparseable LLM -> watermark untouched so a later checkpoint retries.
 * 5. Watermarks survive a fresh distiller instance (real `telemetry_meta` persistence).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  formatSessionWatermarkMetaKey,
  openStagingStore,
  openTelemetryStore,
  parseSessionWatermarkCursor,
  serializeSessionWatermarkCursor,
} from "@wikiwiz/core";
import type { DshSessionEventRecord } from "../../src/contracts/dsh-sdk.js";
import type { DshSessionHandle } from "../../src/contracts/dsh-sdk.js";
import type { BuiltLlmPrompt } from "../../src/contracts/host-prompts.js";
import { createInMemoryAiSettingsStore } from "../../src/host/ai-settings.js";
import { captureKnowledge } from "@wikiwiz/runtime/capture.js";
import type { WikiWizLlmAdapter } from "../../src/host/llm.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import {
  createDshSessionSlice,
  createWikiWizSessionDistiller,
  extractAssistantConclusions,
  extractHumanTurns,
} from "../../src/host/session-distiller.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { VaultFixture } from "./helpers/vault-fixture.js";

// ============================================================================
// Fixtures
// ============================================================================

const SESSION_ID = "sess-distill";

interface MockSession extends DshSessionHandle {
  readonly events: DshSessionEventRecord[];
  push(event: DshSessionEventRecord): void;
}

function makeSession(
  cwd: string,
  initialEvents: readonly DshSessionEventRecord[] = [],
): MockSession {
  const events: DshSessionEventRecord[] = [...initialEvents];
  let sessionSeq = events.length === 0 ? 0 : events[events.length - 1]!.seq;
  const session: MockSession = {
    id: SESSION_ID,
    cwd,
    events,
    surface: {
      get nodes(): readonly number[] {
        return events.map((event) => event.seq);
      },
    },
    get seq(): number {
      return sessionSeq;
    },
    eventAt(seq: number): DshSessionEventRecord | undefined {
      return events.find((event) => event.seq === seq);
    },
    push(event: DshSessionEventRecord): void {
      events.push(event);
      sessionSeq = event.seq;
    },
  };
  return session;
}

function userEvent(
  seq: number,
  text: string,
  source?: Readonly<Record<string, unknown>>,
): DshSessionEventRecord {
  return {
    seq,
    type: "user/message",
    time: seq * 1_000,
    data: {
      turn: 1,
      step: 0,
      content: [{ type: "text", text }],
      ...(source !== undefined ? { source } : {}),
    },
  };
}

function assistantEvent(seq: number, text: string, turn = 1): DshSessionEventRecord {
  return {
    seq,
    type: "assistant/message",
    time: seq * 1_000,
    data: {
      turn,
      step: 0,
      message: { role: "assistant", content: [{ type: "text", text }] },
    },
  };
}

function turnEndEvent(seq: number, turn = 1): DshSessionEventRecord {
  return { seq, type: "turn/end", time: seq * 1_000, data: { turn, reason: { kind: "completed" } } };
}

/** One plausible distillation payload the fake LLM can return. */
function distillationPayload(items: readonly Record<string, unknown>[]): string {
  return `<session_distillation>${JSON.stringify({ items })}</session_distillation>`;
}

interface FakeLlmOptions {
  readonly available?: boolean;
  readonly responses?: readonly (string | null)[];
}

interface FakeLlm extends WikiWizLlmAdapter {
  readonly prompts: BuiltLlmPrompt[];
}

function makeFakeLlm(options: FakeLlmOptions = {}): FakeLlm {
  const prompts: BuiltLlmPrompt[] = [];
  const responses = [...(options.responses ?? [])];
  return {
    prompts,
    isAvailable: () => options.available ?? true,
    resolveRoute: async () => ({ provider: "mock", model: "mock-economy" }),
    complete: async (prompt: BuiltLlmPrompt) => {
      prompts.push(prompt);
      const next = responses.shift();
      return next ?? null;
    },
  };
}

function makeHarness(
  options: { readonly llm?: FakeLlm; readonly autoCaptureEnabled?: boolean } = {},
) {
  const fixture = createVaultFixture({
    workspaceId: "distill-fixture",
    name: "Distill Fixture",
  });
  const llm = options.llm ?? makeFakeLlm();
  const distiller = createWikiWizSessionDistiller({
    openRuntime: (workspacePath) =>
      openWorkspaceRuntime({ workspacePath, mode: "git-ref" }),
    ...(options.autoCaptureEnabled !== undefined
      ? {
          aiSettings: createInMemoryAiSettingsStore({
            autoCaptureEnabled: options.autoCaptureEnabled,
          }),
        }
      : {}),
    llm,
    producerId: "test-distiller",
    modelTier: "economy",
    maxItems: 3,
  });
  return {
    fixture,
    llm,
    distiller,
    cleanup(): void {
      fixture.cleanup();
    },
  };
}

function readStagingProposals(fixture: VaultFixture) {
  const store = openStagingStore(path.join(fixture.root, ".wikiwiz", "staging.sqlite"));
  try {
    return store.listProposals();
  } finally {
    store.close();
  }
}

const DECISION_ITEM = {
  kind: "decision-hint",
  title: "Never highlight more than four changed words",
  summary:
    "Human ruling: rewrite the paragraph and offer a Before and after toggle instead of interleaving word-level diffs.",
  scopes: ["domain:design"],
  candidateNodeType: "note",
  rationale: "Explicit human ruling during the review conversation.",
};

const WORKING_NOTE_ITEM = {
  kind: "working-note",
  title: "Never highlight more than four changed words",
  summary:
    "Observation: rewrite the paragraph and offer a Before and after toggle instead of interleaving word-level diffs.",
  scopes: ["domain:design"],
  candidateNodeType: "note",
  rationale: "Routine implementation note from the review conversation.",
};

// ============================================================================
// Extraction
// ============================================================================

describe("session distiller — human/assistant extraction (`D007`)", () => {
  it("keeps genuine human prose and strips reminders plus injected instruction frames", () => {
    const events = [
      userEvent(1, "Let's start WOS-46"),
      userEvent(
        2,
        "<system-reminder>WikiWiz tripwire map</system-reminder>Real steering: never dump L2 bodies.",
      ),
      userEvent(3, "Injected agent instructions", { kind: "agent-instructions" }),
      userEvent(4, "Injected tripwire", { kind: "wikiwiz-auto-context" }),
      userEvent(5, "Time sampled while preparing turn 1, step 1", {
        kind: "time-context",
        form: "snapshot",
      }),
      userEvent(6, "The working directory changed", { kind: "working-directory" }),
      userEvent(7, "background job bash-123 finished", { kind: "tool-jobs", form: "notice" }),
      userEvent(8, "Automatic compaction summary", { kind: "compact-checkpoint" }),
      assistantEvent(9, "Acknowledged."),
    ];
    const turns = extractHumanTurns(events);
    assert.equal(turns.length, 2);
    assert.equal(turns[0]!.text, "Let's start WOS-46");
    assert.equal(turns[1]!.text, "Real steering: never dump L2 bodies.");
    assert.equal(turns[0]!.seq, 1);
    assert.equal(turns[0]!.timestampIso, new Date(1_000).toISOString());
  });

  it("keeps only the final non-interrupted assistant message per turn", () => {
    const events = [
      assistantEvent(1, "first draft", 1),
      assistantEvent(2, "final conclusion for turn one", 1),
      {
        seq: 3,
        type: "assistant/message",
        data: {
          turn: 2,
          step: 0,
          interrupted: true,
          message: { role: "assistant", content: [{ type: "text", text: "interrupted text" }] },
        },
      } satisfies DshSessionEventRecord,
      assistantEvent(4, "turn three conclusion", 3),
    ];
    const conclusions = extractAssistantConclusions(events);
    assert.deepEqual(conclusions, ["final conclusion for turn one", "turn three conclusion"]);
  });
});

// ============================================================================
// Checkpoints
// ============================================================================

describe("session distiller — incremental checkpoints (`D007` / `WOS-46`)", () => {
  it("distils human decision steering into an Inbox proposal and persists the watermark (D015)", async () => {
    const harness = makeHarness({ llm: makeFakeLlm({ responses: [distillationPayload([DECISION_ITEM])] }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "Never interleave word diffs across rewritten paragraphs."),
        assistantEvent(2, "Locked ProposalComparisonMode and the 0.18 ratio."),
        turnEndEvent(3),
      ]);

      const result = await harness.distiller.distillSession(session);
      assert.equal(result.distilled, true);
      assert.equal(result.reason, "captured");
      assert.equal(result.watermarkSeq, 3);
      assert.equal(result.captured.length, 1);
      const receipt = result.captured[0]!;
      assert.equal(receipt.outcome, "staged-proposal");
      assert.equal(receipt.kind, "decision-hint");
      assert.ok(receipt.proposalId !== undefined);
      assert.ok(receipt.relativePath.startsWith("wiki/"));

      // Prompt carried the human turn and the assistant conclusion.
      const prompt = harness.llm.prompts[0]!;
      assert.equal(prompt.purpose, "wikiwiz-session-distillation");
      assert.match(prompt.user, /Never interleave word diffs/);
      assert.match(prompt.user, /Locked ProposalComparisonMode/);

      // The watermark advanced and is already persisted for the next checkpoint.
      const second = await harness.distiller.distillSession(session);
      assert.equal(second.distilled, false);
      assert.equal(second.reason, "no-new-events");
      assert.equal(second.watermarkSeq, 3);
      assert.equal(harness.llm.prompts.length, 1, "no new events must not call the LLM again");
    } finally {
      harness.cleanup();
    }
  });

  it("advances the watermark without capturing when the turn was routine", async () => {
    const harness = makeHarness({ llm: makeFakeLlm({ responses: [distillationPayload([])] }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "start WOS-46"),
        turnEndEvent(2),
      ]);
      const result = await harness.distiller.distillSession(session);
      assert.equal(result.distilled, false);
      assert.equal(result.reason, "routine");
      assert.equal(result.watermarkSeq, 2);
      assert.deepEqual(result.captured, []);
      assert.deepEqual(readStagingProposals(harness.fixture), []);
    } finally {
      harness.cleanup();
    }
  });

  it("never advances the watermark when no LLM route is active", async () => {
    const harness = makeHarness({ llm: makeFakeLlm({ available: false }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "Important product ruling."),
        turnEndEvent(2),
      ]);
      const result = await harness.distiller.distillSession(session);
      assert.equal(result.reason, "no-llm");
      assert.equal(result.watermarkSeq, -1);
      assert.equal(harness.llm.prompts.length, 0);
    } finally {
      harness.cleanup();
    }
  });

  it("never advances the watermark when the completion is unparseable", async () => {
    const harness = makeHarness({ llm: makeFakeLlm({ responses: ["not json at all"] }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "Important product ruling."),
        turnEndEvent(2),
      ]);
      const result = await harness.distiller.distillSession(session);
      assert.equal(result.reason, "unparseable");
      assert.equal(result.watermarkSeq, -1);
    } finally {
      harness.cleanup();
    }
  });

  it("resumes from the persisted watermark across a fresh distiller instance", async () => {
    const responses = [distillationPayload([DECISION_ITEM]), distillationPayload([DECISION_ITEM])];
    const harness = makeHarness({ llm: makeFakeLlm({ responses }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "First human ruling."),
        turnEndEvent(2),
      ]);
      const first = await harness.distiller.distillSession(session);
      assert.equal(first.watermarkSeq, 2);

      // A brand-new distiller + runtime must read the same `telemetry_meta` cursor.
      const freshLlm = makeFakeLlm({ responses: [distillationPayload([DECISION_ITEM])] });
      const fresh = createWikiWizSessionDistiller({
        openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "git-ref" }),
        llm: freshLlm,
        producerId: "test-distiller",
      });
      const noNew = await fresh.distillSession(session);
      assert.equal(noNew.reason, "no-new-events");
      assert.equal(noNew.watermarkSeq, 2);
      assert.equal(freshLlm.prompts.length, 0);

      session.push(userEvent(3, "Second human ruling."));
      session.push(turnEndEvent(4, 2));
      const next = await fresh.distillSession(session);
      assert.equal(next.watermarkSeq, 4);
      assert.match(freshLlm.prompts[0]!.user, /Second human ruling/);
      // Only the newly appended human turn is in the prompt.
      assert.equal(freshLlm.prompts[0]!.user.includes("First human ruling"), false);
    } finally {
      harness.cleanup();
    }
  });

  it("persists watermarks through the first-class TelemetryStore accessors (WOS-73 / WOS-75)", async () => {
    const harness = makeHarness({ llm: makeFakeLlm({ responses: [distillationPayload([DECISION_ITEM])] }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "Keep denial prose free of raw JSON objects."),
        turnEndEvent(2),
      ]);
      const result = await harness.distiller.distillSession(session);
      assert.equal(result.watermarkSeq, 2);

      const store = openTelemetryStore(
        path.join(harness.fixture.root, ".wikiwiz", "telemetry.sqlite"),
      );
      try {
        const cursor = store.getSessionWatermark("distill-fixture", SESSION_ID);
        assert.equal(cursor?.sessionWatermarkSeq, 2);
        assert.equal(cursor?.sessionId, SESSION_ID);

        // The store writes the canonical `session_watermark:<ws>:<sid>` meta key, so live Host
        // distillation and Sweeper runs keep sharing one watermark state.
        const key = formatSessionWatermarkMetaKey("distill-fixture", SESSION_ID);
        const row = store.database
          .prepare("SELECT value FROM telemetry_meta WHERE key = ?")
          .get(key) as { readonly value?: unknown } | undefined;
        assert.equal(typeof row?.value, "string");
        assert.deepEqual(parseSessionWatermarkCursor(String(row?.value)), cursor);
      } finally {
        store.close();
      }
    } finally {
      harness.cleanup();
    }
  });

  it("honours a legacy raw telemetry_meta watermark row written before WOS-73", async () => {
    const harness = makeHarness({ llm: makeFakeLlm({ responses: [distillationPayload([DECISION_ITEM])] }) });
    try {
      const store = openTelemetryStore(
        path.join(harness.fixture.root, ".wikiwiz", "telemetry.sqlite"),
      );
      try {
        store.database
          .prepare(
            "INSERT INTO telemetry_meta (key, value) VALUES (?, ?) " +
              "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          )
          .run(
            formatSessionWatermarkMetaKey("distill-fixture", SESSION_ID),
            serializeSessionWatermarkCursor({
              workspaceId: "distill-fixture",
              sessionId: SESSION_ID,
              sessionWatermarkSeq: 2,
            }),
          );
      } finally {
        store.close();
      }

      const session = makeSession(harness.fixture.root, [
        userEvent(1, "Already distilled first turn."),
        turnEndEvent(2),
        userEvent(3, "New turn after the legacy checkpoint."),
        turnEndEvent(4, 2),
      ]);
      const result = await harness.distiller.distillSession(session);

      assert.equal(result.watermarkSeq, 4);
      assert.equal(harness.llm.prompts.length, 1);
      assert.match(harness.llm.prompts[0]!.user, /New turn after the legacy checkpoint/);
      assert.equal(harness.llm.prompts[0]!.user.includes("Already distilled first turn"), false);
    } finally {
      harness.cleanup();
    }
  });

  it("coalesces near-duplicate captures across checkpoints instead of duplicating notes (D011)", async () => {
    const responses = [
      distillationPayload([WORKING_NOTE_ITEM]),
      distillationPayload([
        { ...WORKING_NOTE_ITEM, title: "Never highlight more than four changed words in review" },
      ]),
    ];
    const harness = makeHarness({ llm: makeFakeLlm({ responses }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "First steering about the review diff."),
        turnEndEvent(2),
      ]);
      const first = await harness.distiller.distillSession(session);
      assert.equal(first.distilled, true);
      assert.equal(first.captured.length, 1);

      session.push(userEvent(3, "More steering about the same review diff."));
      session.push(turnEndEvent(4, 2));
      const second = await harness.distiller.distillSession(session);
      assert.equal(second.captured.length, 1);
      assert.equal(second.captured[0]!.outcome, "saved-exploratory-note");
      assert.equal(
        second.captured[0]!.nodeId,
        first.captured[0]!.nodeId,
        "the retried observation reuses the existing exploratory note",
      );
      assert.equal(
        fs.readdirSync(path.join(harness.fixture.root, "wiki", "notes")).filter((name) =>
          name.endsWith(".md"),
        ).length,
        1,
        "two checkpoints must not spawn two near-identical notes",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("coalesces a burst of turn/end events into one distil pass", async () => {    const harness = makeHarness({ llm: makeFakeLlm({ responses: [distillationPayload([DECISION_ITEM])] }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "A durable human ruling."),
        turnEndEvent(2),
        turnEndEvent(3, 2),
        turnEndEvent(4, 3),
      ]);
      harness.distiller.handleSessionEvent(session, turnEndEvent(2));
      harness.distiller.handleSessionEvent(session, turnEndEvent(3, 2));
      harness.distiller.handleSessionEvent(session, turnEndEvent(4, 3));
      await harness.distiller.flush();
      assert.equal(harness.llm.prompts.length, 1, "a burst must cost exactly one LLM call");
    } finally {
      harness.cleanup();
    }
  });

  it("schedules one checkpoint per turn/end and ignores unrelated events", async () => {
    const harness = makeHarness({ llm: makeFakeLlm({ responses: [distillationPayload([DECISION_ITEM])] }) });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "A durable human ruling."),
        turnEndEvent(2),
      ]);

      harness.distiller.handleSessionEvent(session, assistantEvent(3, "not a trigger"));
      harness.distiller.handleSessionEvent(session, userEvent(4, "not a trigger either"));
      assert.equal(harness.llm.prompts.length, 0);

      harness.distiller.handleSessionEvent(session, turnEndEvent(5));
      await harness.distiller.flush();
      assert.equal(harness.llm.prompts.length, 1);
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// D003 governance on distilled items
// ============================================================================

describe("session distiller — D003 governance (`WOS-46`)", () => {
  it("stages a create-node proposal instead of writing a human-ratified type directly", async () => {
    const specItem = {
      kind: "design-research",
      title: "Readable block comparison over word diffing",
      summary:
        "Render clean proposed prose by default and reserve inline word highlights for one to four word tweaks.",
      scopes: ["domain:design", "path:packages/dsh-plugin/**"],
      candidateNodeType: "spec",
      rationale: "Explicit human ruling while dogfooding the diff view.",
    };
    const harness = makeHarness({
      llm: makeFakeLlm({ responses: [distillationPayload([specItem])] }),
    });
    try {
      const session = makeSession(harness.fixture.root, [
        userEvent(1, "I want clean prose, not word salad."),
        turnEndEvent(2),
      ]);
      const result = await harness.distiller.distillSession(session);
      assert.equal(result.captured.length, 1);
      const receipt = result.captured[0]!;
      assert.equal(receipt.outcome, "staged-proposal");
      assert.notEqual(receipt.proposalId, undefined);

      const staged = readStagingProposals(harness.fixture);
      assert.equal(staged.length, 1);
      assert.equal(staged[0]!.operation, "create-node");
      assert.equal(staged[0]!.candidateNodeType, "spec");
      assert.equal(staged[0]!.status, "pending");
    } finally {
      harness.cleanup();
    }
  });

  it("patches an existing node through a staged proposal when the LLM targets one", async () => {
    const harness = createHarnessWithTargetSpec();
    try {
      const target = "spec-host-tool-surface";
      const before = harness.fixture.read("wiki/spec-host-tool-surface.md");
      const runtime = openWorkspaceRuntime({ workspacePath: harness.fixture.root, mode: "git-ref" });
      try {
        const output = captureKnowledge(runtime, {
          title: "Add a fourth tool in sprint 5",
          summary: "Human ruling: the capture tool also needs a delete mode.",
          kind: "decision-hint",
          targetNodeId: target,
          producerId: "test-distiller",
          modelTier: "economy",
        });
        assert.equal(output.outcome, "staged-proposal");
        assert.equal(output.nodeId, target);
      } finally {
        runtime.close();
      }
      assert.equal(harness.fixture.read("wiki/spec-host-tool-surface.md"), before);
      const staged = readStagingProposals(harness.fixture);
      assert.equal(staged.length, 1);
      assert.equal(staged[0]!.operation, "patch-node");
      assert.equal(staged[0]!.targetNodeId, target);
    } finally {
      harness.cleanup();
    }
  });

  it("handles live DSH exclusive `session.seq === log.length` without skipping the next turn's first human message (`WOS-50`)", async () => {
    const responses = [distillationPayload([DECISION_ITEM]), distillationPayload([DECISION_ITEM])];
    const harness = makeHarness({ llm: makeFakeLlm({ responses }) });
    try {
      const log: DshSessionEventRecord[] = [
        userEvent(0, "Turn 1 human decision: keep the spine calm.", { kind: "user" }),
        assistantEvent(1, "Locked calm spine rules.", 1),
        turnEndEvent(2, 1),
      ];
      const liveSession: DshSessionHandle = {
        id: "session-live-exclusive-seq",
        header: {
          version: 4,
          id: "session-live-exclusive-seq",
          createdAt: 1_000,
          cwd: harness.fixture.root,
          isSeeded: false,
        },
        get seq(): number {
          return log.length; // Live DSH `Session.seq` is exclusive (`log.length`, i.e. 3 here)
        },
        get surface() {
          return {
            nodes: log
              .filter((ev) => ev.type === "user/message" || ev.type === "assistant/message")
              .map((ev) => ev.seq),
          };
        },
        eventAt(seq: number): DshSessionEventRecord | undefined {
          return log[seq];
        },
      };

      harness.distiller.handleSessionEvent(liveSession, log[2]!);
      await harness.distiller.flush();
      assert.equal(harness.llm.prompts.length, 1);

      // Turn 2 appends a new human message at `seq = 3` (which equals the previous `log.length`!).
      log.push(
        userEvent(3, "Turn 2 human steering: block blind certification on stale-base drafts.", {
          kind: "user",
        }),
        assistantEvent(4, "Added stale-base guard.", 2),
        turnEndEvent(5, 2),
      );
      const second = await harness.distiller.distillSession(liveSession);
      assert.equal(second.reason, "captured");
      assert.equal(second.watermarkSeq, 5);
      assert.equal(harness.llm.prompts.length, 2);
      assert.match(harness.llm.prompts[1]!.user, /Turn 2 human steering/);
    } finally {
      harness.cleanup();
    }
  });
});

function createHarnessWithTargetSpec() {
  const fixture = createVaultFixture({
    workspaceId: "distill-target-fixture",
    name: "Distill Target Fixture",
    nodes: [
      {
        id: "spec-host-tool-surface",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        scopes: ["path:packages/dsh-plugin/**"],
        body: "The Host exports exactly one search, one check, and one capture tool.",
      },
    ],
  });
  return {
    fixture,
    cleanup(): void {
      fixture.cleanup();
    },
  };
}

// ============================================================================
// Full-fidelity 4,000-char chunked distillation (`D008`, `WOS-53`)
// ============================================================================

/** Deterministic multi-paragraph human prose with unique head/tail markers. */
function longCritique(marker: string, targetChars: number): string {
  const paragraphs: string[] = [
    `HEAD-${marker} The review panel rejects the current diff presentation completely.`,
  ];
  let index = 0;
  while (paragraphs.join("\n\n").length < targetChars) {
    index += 1;
    paragraphs.push(
      `Paragraph ${index} for ${marker}: the ruling is that we rewrite the paragraph and offer a Before and after toggle instead of interleaving word-level highlights. This sentence repeats to reach a realistic multi-paragraph critique length without filler that changes the meaning.`,
    );
  }
  paragraphs.push(`TAIL-${marker} That is the whole ruling, and it is final.`);
  return paragraphs.join("\n\n");
}

/** Builds a real session whose checkpoint spans `turns` long human turns. */
function pushLongTurns(session: MockSession, turns: number, chars: number): number {
  let seq = 1;
  for (let turn = 0; turn < turns; turn += 1) {
    session.push(userEvent(seq, longCritique(`T${turn}`, chars)));
    seq += 1;
    session.push(turnEndEvent(seq, turn + 1));
    seq += 1;
  }
  return seq - 1;
}

function createDistiller(llm: WikiWizLlmAdapter) {
  return createWikiWizSessionDistiller({
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "git-ref" }),
    llm,
    producerId: "test-distiller",
    modelTier: "economy",
    maxItems: 3,
  });
}

describe("full-fidelity 4,000-char chunked distillation (`D008` / `WOS-53`)", () => {
  it("preserves a 2,500+ char multi-paragraph human turn without the retired 420-char cutoff", () => {
    const critique = longCritique("EXTRACT", 2_600);
    assert.ok(critique.length > 2_500, `fixture must exceed 2,500 chars, got ${critique.length}`);

    const turns = extractHumanTurns([userEvent(1, critique)]);
    assert.equal(turns.length, 1);
    const preserved = turns[0]!.text;
    assert.ok(preserved.length > 2_500, `human prose must survive in full, got ${preserved.length}`);
    assert.match(preserved, /^HEAD-EXTRACT/);
    assert.match(preserved, /TAIL-EXTRACT That is the whole ruling, and it is final\.$/);
    assert.match(preserved, /Paragraph 1 for EXTRACT/);
    assert.match(preserved, /Paragraph 5 for EXTRACT/);
  });

  it("feeds the complete critique into one <= 12,000-char distillation prompt", async () => {
    const llm = makeFakeLlm({
      responses: [
        distillationPayload([{ ...DECISION_ITEM, title: "Rewrite the paragraph, never word-diff" }]),
      ],
    });
    const harness = makeHarness({ llm });
    try {
      const session = makeSession(harness.fixture.root);
      session.push(userEvent(1, longCritique("PROMPT", 2_600)));
      session.push(turnEndEvent(2));

      const result = await harness.distiller.distillSession(session);

      assert.equal(llm.prompts.length, 1, "a 2,600-char turn is one batch");
      const promptUser = llm.prompts[0]!.user;
      assert.ok(
        promptUser.length <= 12_000,
        `prompt must stay <= 12,000 chars, got ${promptUser.length}`,
      );
      assert.match(promptUser, /HEAD-PROMPT/);
      assert.match(promptUser, /Paragraph 4 for PROMPT/);
      assert.match(promptUser, /TAIL-PROMPT That is the whole ruling, and it is final\./);
      assert.equal(result.reason, "captured");
      assert.equal(result.captured.length, 1);
      assert.equal(result.captured[0]!.outcome, "staged-proposal");
    } finally {
      harness.cleanup();
    }
  });

  it("splits a long checkpoint into multiple <= 12,000-char batches and advances once", async () => {
    const payloads = Array.from({ length: 6 }, (_, index) =>
      distillationPayload([{ ...DECISION_ITEM, title: `Batch ruling ${index + 1}` }]),
    );
    const llm = makeFakeLlm({ responses: payloads });
    const harness = makeHarness({ llm });
    try {
      const session = makeSession(harness.fixture.root);
      const finalSeq = pushLongTurns(session, 4, 3_800);

      const result = await harness.distiller.distillSession(session);

      assert.ok(llm.prompts.length >= 2, "a 4 x 3,800-char checkpoint must split into batches");
      for (const prompt of llm.prompts) {
        assert.ok(
          prompt.user.length <= 12_000,
          `every batch must stay <= 12,000 chars, got ${prompt.user.length}`,
        );
      }
      assert.match(llm.prompts[0]!.user, /batch 1 of \d+/u);
      // Later batches carry the tail of the critique instead of dropping it.
      assert.match(llm.prompts[llm.prompts.length - 1]!.user, /TAIL-T3/);
      assert.equal(result.reason, "captured");
      assert.equal(
        result.captured.length,
        llm.prompts.length,
        "each batch contributes its distilled item",
      );
      assert.equal(result.watermarkSeq, finalSeq, "the watermark advances once, after every batch");

      const followUp = await harness.distiller.distillSession(session);
      assert.equal(followUp.reason, "no-new-events");
    } finally {
      harness.cleanup();
    }
  });

  it("advances the watermark on a routine multi-batch checkpoint without capturing", async () => {
    const llm = makeFakeLlm({
      responses: Array.from({ length: 6 }, () => distillationPayload([])),
    });
    const harness = makeHarness({ llm });
    try {
      const session = makeSession(harness.fixture.root);
      const finalSeq = pushLongTurns(session, 4, 3_800);

      const result = await harness.distiller.distillSession(session);

      assert.equal(result.reason, "routine");
      assert.deepEqual(result.captured, []);
      assert.equal(result.watermarkSeq, finalSeq);
    } finally {
      harness.cleanup();
    }
  });

  it("advances the watermark chunk-atomically when a later batch fails, resuming from the unsettled chunk (`WOS-205`)", async () => {
    const failing = makeFakeLlm({
      responses: [
        distillationPayload([{ ...DECISION_ITEM, title: "Batch one ruling" }]),
        null,
      ],
    });
    const harness = makeHarness({ llm: failing });
    try {
      const session = makeSession(harness.fixture.root);
      pushLongTurns(session, 4, 3_800);

      const failed = await harness.distiller.distillSession(session);
      assert.equal(failed.reason, "no-llm");
      assert.ok(
        failed.watermarkSeq > 0,
        "chunk 1 must settle its watermark atomically before chunk 2 fails",
      );
      assert.equal(failed.captured.length, 1, "chunk 1 capture must persist");

      // A fresh distiller resumes strictly from the unsettled chunk without replaying chunk 1.
      const retryLlm = makeFakeLlm({
        responses: Array.from({ length: 6 }, (_, index) =>
          distillationPayload([{ ...DECISION_ITEM, title: `Retry ruling ${index + 1}` }]),
        ),
      });
      const retried = await createDistiller(retryLlm).distillSession(session);

      assert.equal(
        retryLlm.prompts.length,
        1,
        "retry must resume only the unsettled chunk without re-reading chunk 1",
      );
      assert.equal(retried.reason, "captured");
      assert.ok(retried.watermarkSeq > failed.watermarkSeq);
    } finally {
      harness.cleanup();
    }
  });
});


// ============================================================================
// `D010` auto-capture gate (`WOS-64`)
// ============================================================================

describe("session distiller — auto-capture gate (`D010`, `WOS-64`)", () => {
  it("makes zero ctx.llm calls, stores nothing, and still advances the watermark when disabled", async () => {
    const llm = makeFakeLlm({
      responses: [distillationPayload([DECISION_ITEM])],
    });
    const harness = makeHarness({ llm, autoCaptureEnabled: false });
    try {
      const session = makeSession(harness.fixture.root);
      session.push(userEvent(1, "Please remember this durable ruling."));
      session.push(turnEndEvent(2, 1));

      const result = await harness.distiller.distillSession(session);

      assert.equal(result.distilled, false);
      assert.equal(result.reason, "disabled");
      assert.equal(result.watermarkSeq, 2, "the watermark must advance, not freeze");
      assert.deepEqual(result.captured, []);
      assert.deepEqual(llm.prompts, [], "auto-capture off must cost zero ctx.llm calls");
      assert.deepEqual(readStagingProposals(harness.fixture), []);
      const notesDir = path.join(harness.fixture.root, "wiki", "notes");
      assert.equal(
        fs.existsSync(notesDir) && fs.readdirSync(notesDir).length > 0,
        false,
        "no exploratory note may be written while auto-capture is off",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("never replays turns that accrued while auto-capture was off", async () => {
    const fixture = createVaultFixture({
      workspaceId: "distill-fixture",
      name: "Distill Fixture",
    });
    const session = makeSession(fixture.root);
    session.push(userEvent(1, "Historical turn accrued while auto-capture was off."));
    session.push(turnEndEvent(2, 1));
    try {
      const disabledLlm = makeFakeLlm({ responses: [distillationPayload([DECISION_ITEM])] });
      const disabled = createWikiWizSessionDistiller({
        openRuntime: (workspacePath) =>
          openWorkspaceRuntime({ workspacePath, mode: "git-ref" }),
        llm: disabledLlm,
        aiSettings: createInMemoryAiSettingsStore({ autoCaptureEnabled: false }),
        producerId: "test-distiller",
        modelTier: "economy",
      });
      const off = await disabled.distillSession(session);
      assert.equal(off.reason, "disabled");
      assert.equal(off.watermarkSeq, 2);
      assert.equal(disabledLlm.prompts.length, 0);

      // Re-enable against the SAME vault: the advanced watermark means zero replay.
      const enabledLlm = makeFakeLlm({ responses: [distillationPayload([DECISION_ITEM])] });
      const enabled = createWikiWizSessionDistiller({
        openRuntime: (workspacePath) =>
          openWorkspaceRuntime({ workspacePath, mode: "git-ref" }),
        llm: enabledLlm,
        aiSettings: createInMemoryAiSettingsStore({ autoCaptureEnabled: true }),
        producerId: "test-distiller",
        modelTier: "economy",
      });
      const on = await enabled.distillSession(session);
      assert.equal(on.reason, "no-new-events");
      assert.deepEqual(on.captured, []);
      assert.equal(enabledLlm.prompts.length, 0, "the disabled window must never be replayed");
    } finally {
      fixture.cleanup();
    }
  });
});

// ============================================================================
// Thin-wrapper adapter parity (`D015`, `WOS-101`)
// ============================================================================

describe("DSH thin-wrapper adapter parity (`D015` / `WOS-101`)", () => {
  it("translates DSH events into one canonical `dsh` slice and delegates the engine work", () => {
    const session = makeSession("/tmp/dsh-parity-vault", [
      userEvent(1, "  <system-reminder>tripwire</system-reminder>Real steering for parity.  "),
      userEvent(2, "Injected auto context", { kind: "wikiwiz-auto-context" }),
      assistantEvent(3, "first draft", 1),
      assistantEvent(4, "final conclusion for turn one", 1),
      turnEndEvent(5, 1),
    ]);

    const adapted = createDshSessionSlice(session, { triggerSeq: 5 });

    assert.equal(adapted.sessionId, SESSION_ID);
    assert.equal(adapted.slice.harnessId, "dsh");
    assert.equal(adapted.slice.sessionId, SESSION_ID);
    assert.equal(adapted.slice.watermarkSeq, 5, "the trigger seq is folded into the slice watermark");
    assert.deepEqual(
      adapted.slice.humanTurns.map((turn) => turn.text),
      ["Real steering for parity."],
      "injected notices never reach the canonical slice",
    );
    assert.deepEqual(
      adapted.slice.assistantConclusions,
      ["final conclusion for turn one"],
      "only the final non-interrupted assistant message per turn is forwarded",
    );
    assert.deepEqual(
      adapted.slice.turns.map((turn) => turn.role),
      ["human", "assistant"],
      "the engine derives both extractions from the same canonical turn list",
    );
    assert.equal(adapted.includeHumanTurns, true);
    assert.deepEqual(adapted.slice.referencedPaths, []);
  });

  it("never attributes human steering to a subagent session", () => {
    const base = makeSession("/tmp/dsh-parity-vault");
    const subagent: DshSessionHandle = {
      ...base,
      header: {
        version: 4,
        id: SESSION_ID,
        createdAt: 0,
        cwd: "/tmp/dsh-parity-vault",
        isSeeded: false,
        origin: "subagent",
      },
    };
    const adapted = createDshSessionSlice(subagent);
    assert.equal(adapted.includeHumanTurns, false);
  });
});
