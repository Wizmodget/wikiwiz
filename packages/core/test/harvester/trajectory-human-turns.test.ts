/**
 * Human-turn & turn-conclusion extraction for `DshSessionTrajectorySource` (`D007`, `WOS-45`).
 *
 * Covers every WOS-45 trajectory acceptance criterion:
 * 1. Decode real human `user/message` turns (`humanTurns`), stripping `<system-reminder>` blocks
 *    and every machine-injected `source.kind` frame (`agent-instructions`,
 *    `wikiwiz-auto-context`, `runtime-context`, `skill-catalog`, `time-context`,
 *    `working-directory`, `agent-message`, `subagent-settled`).
 * 2. Decode final text-bearing `assistant/message` conclusions per turn, excluding `reasoning`
 *    and `tool-call` parts.
 * 3. Support exclusive `afterSeq` and per-session `sessionWatermarks` incremental scanning.
 * 4. Include idle/archived (leased) sessions when `includeIdleAndArchived` is set.
 * 5. Honour the `sessionId` single-session filter and the retention caps.
 *
 * Every fixture is a synthetic `$DSH_HOME` under the OS temp directory built with the real
 * `zlib.zstdCompressSync` one-frame-per-flush, exactly like DSH writes
 * `session.v4.jsonl.zstd`. The suite is fully offline and clock-injected.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import * as zlib from "node:zlib";

import type { DshSessionTrajectorySummary } from "@wikiwiz/core";
import {
  DSH_SESSION_LEASE_FILENAME,
  DSH_SESSION_LOG_FILENAME,
  DshSessionTrajectorySource,
  encodeDshProjectKey,
} from "@wikiwiz/core";

type JsonRecord = Record<string, unknown>;

/** Absolute workspace root the synthetic sessions are encoded under. */
const WORKSPACE_ROOT = "/tmp/wikiwiz-wos45-human-turn-fixture";

/** Injected clock instant shared by every deterministic test. */
const NOW_MS = Date.parse("2026-12-03T12:00:00.000Z");

/** Creation instant of the fixture sessions (one hour before the injected "now"). */
const CREATED_MS = NOW_MS - 60 * 60 * 1000;

const SESSION_ID = "session-human-turn-fixture";

async function makeDshHome(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "wikiwiz-wos45-human-turn-"));
}

function envelope(type: string, seq: number, timeMs: number, data: unknown): JsonRecord {
  return { type, seq, time: timeMs, data };
}

function sessionHeader(sessionId: string, createdAtMs: number): JsonRecord {
  return {
    type: "session",
    version: 4,
    id: sessionId,
    createdAt: createdAtMs,
    cwd: WORKSPACE_ROOT,
    origin: "user",
    delegationDepth: 0,
  };
}

/** A real human `user/message` frame (`source.kind === "user"`). */
function humanMessage(seq: number, timeMs: number, text: string): JsonRecord {
  return envelope("user/message", seq, timeMs, {
    role: "user",
    id: `msg-${String(seq)}`,
    source: { kind: "user", rpcId: `rpc-${String(seq)}`, clientTimeZone: "America/Toronto" },
    content: [{ type: "text", text }],
  });
}

/** A machine-injected `user/message` frame carrying the given `source.kind`. */
function injectedMessage(
  seq: number,
  timeMs: number,
  kind: string,
  text: string,
): JsonRecord {
  return envelope("user/message", seq, timeMs, {
    role: "user",
    id: `inj-${String(seq)}`,
    source: { kind },
    content: [{ type: "text", text }],
  });
}

/** One `assistant/message` frame with the given content parts. */
function assistantMessage(
  seq: number,
  timeMs: number,
  turn: number,
  step: number,
  content: readonly JsonRecord[],
): JsonRecord {
  return envelope("assistant/message", seq, timeMs, {
    turn,
    step,
    message: {
      role: "assistant",
      content,
      source: { kind: "model", provider: "deepseek-official", model: "deepseek-flash" },
    },
  });
}

/** Writes one synthetic session artifact (one zstd frame per array of events). */
async function writeSession(options: {
  readonly dshHomeDir: string;
  readonly sessionId: string;
  readonly frames: readonly (readonly JsonRecord[])[];
  readonly artifactMtimeMs: number;
  readonly leaseMtimeMs?: number | null;
}): Promise<string> {
  const sessionDir = path.join(
    options.dshHomeDir,
    "sessions",
    encodeDshProjectKey(WORKSPACE_ROOT),
    options.sessionId,
  );
  await fs.mkdir(sessionDir, { recursive: true });
  const parts = options.frames.map((events) =>
    zlib.zstdCompressSync(
      Buffer.from(`${events.map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8"),
    ),
  );
  const artifactPath = path.join(sessionDir, DSH_SESSION_LOG_FILENAME);
  await fs.writeFile(artifactPath, Buffer.concat(parts));
  const mtime = new Date(options.artifactMtimeMs);
  await fs.utimes(artifactPath, mtime, mtime);
  if (options.leaseMtimeMs !== undefined && options.leaseMtimeMs !== null) {
    const leasePath = path.join(sessionDir, DSH_SESSION_LEASE_FILENAME);
    await fs.writeFile(leasePath, "");
    const leaseMtime = new Date(options.leaseMtimeMs);
    await fs.utimes(leasePath, leaseMtime, leaseMtime);
  }
  return sessionDir;
}

/**
 * The canonical mixed-traffic fixture: human turns interleaved with every injected frame kind,
 * reminder-only human frames, source-less legacy frames, and multi-step assistant turns.
 */
function mixedTrafficFrames(createdAtMs: number): readonly (readonly JsonRecord[])[] {
  const at = (offsetSeconds: number): number => createdAtMs + offsetSeconds * 1_000;
  return [
    [sessionHeader(SESSION_ID, createdAtMs)],
    [
      // Real human turn wrapped in two system reminders → reminders stripped, prose kept.
      humanMessage(
        3,
        at(3),
        "<system-reminder>\nWikiWiz compiled context dump\n</system-reminder>\nLet's use a two-column layout instead of tabs for the review card.\n<system-reminder>Time sampled</system-reminder>",
      ),
      injectedMessage(4, at(4), "agent-instructions", "<system-reminder>AGENTS.md</system-reminder>"),
      injectedMessage(5, at(5), "wikiwiz-auto-context", "<system-reminder>wiki pack</system-reminder>"),
      injectedMessage(6, at(6), "runtime-context", "<system-reminder>runtime</system-reminder>"),
      injectedMessage(7, at(7), "skill-catalog", "<system-reminder>skills</system-reminder>"),
      // These four injected kinds are NOT reminder-wrapped, so only the source-kind gate drops them.
      injectedMessage(8, at(8), "time-context", "Time sampled while preparing turn 1, step 1."),
      injectedMessage(9, at(9), "working-directory", "The working directory changed from A to B."),
      injectedMessage(10, at(10), "agent-message", "Team message from atlas-engineer: status done."),
      injectedMessage(11, at(11), "subagent-settled", "Background subagent finished."),
      // Legacy artifact with no `source` metadata: treated as human rather than dropped.
      envelope("user/message", 12, at(12), {
        role: "user",
        content: [{ type: "text", text: "Legacy session without source metadata." }],
      }),
      // Reminder-only human frame: strips to empty and is excluded.
      humanMessage(13, at(13), "<system-reminder>only reminder content</system-reminder>"),
    ],
    [
      assistantMessage(14, at(14), 1, 1, [
        { type: "reasoning", text: "internal chain of thought" },
        { type: "text", text: "Turn one conclusion." },
        { type: "tool-call", id: "call-1", name: "bash", arguments: "{}" },
      ]),
      // Turn 2: a reasoning-only step must NOT displace the earlier text conclusion.
      assistantMessage(15, at(15), 2, 1, [{ type: "text", text: "Turn two conclusion." }]),
      assistantMessage(16, at(16), 2, 2, [{ type: "reasoning", text: "still thinking" }]),
      // Turn 3: the later text-bearing step wins.
      assistantMessage(17, at(17), 3, 1, [{ type: "text", text: "Turn three draft conclusion." }]),
      assistantMessage(18, at(18), 3, 2, [{ type: "text", text: "Turn three final conclusion." }]),
    ],
  ];
}

async function scanMixed(dshHomeDir: string): Promise<DshSessionTrajectorySummary> {
  const source = new DshSessionTrajectorySource({ now: () => NOW_MS });
  const sessions = await source.scanTrajectories({ dshHomeDir, workspaceRoot: WORKSPACE_ROOT });
  assert.equal(sessions.length, 1, "expected exactly one fixture session");
  return sessions[0] as DshSessionTrajectorySummary;
}

describe("DshSessionTrajectorySource human turns & conclusions", () => {
  it("keeps only genuine human prose, stripping reminders and injected frames", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => fs.rm(dshHomeDir, { recursive: true, force: true }));
    await writeSession({
      dshHomeDir,
      sessionId: SESSION_ID,
      frames: mixedTrafficFrames(CREATED_MS),
      artifactMtimeMs: CREATED_MS + 18_000,
    });

    const summary = await scanMixed(dshHomeDir);

    assert.deepEqual(
      summary.humanTurns?.map((turn) => turn.seq),
      [3, 12],
      "only the two genuine human frames survive the source-kind and reminder gates",
    );
    assert.deepEqual(summary.humanTurns?.[0], {
      seq: 3,
      timestampIso: new Date(CREATED_MS + 3_000).toISOString(),
      text: "Let's use a two-column layout instead of tabs for the review card.",
    });
    assert.equal(
      summary.humanTurns?.[1]?.text,
      "Legacy session without source metadata.",
      "a source-less legacy frame is preserved rather than dropped",
    );
    assert.equal(summary.sessionWatermarkSeq, 18);
  });

  it("derives one final text-bearing conclusion per turn", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => fs.rm(dshHomeDir, { recursive: true, force: true }));
    await writeSession({
      dshHomeDir,
      sessionId: SESSION_ID,
      frames: mixedTrafficFrames(CREATED_MS),
      artifactMtimeMs: CREATED_MS + 18_000,
    });

    const summary = await scanMixed(dshHomeDir);

    assert.deepEqual(summary.assistantConclusions, [
      "Turn one conclusion.",
      "Turn two conclusion.",
      "Turn three final conclusion.",
    ]);
  });

  it("treats afterSeq as an exclusive lower bound", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => fs.rm(dshHomeDir, { recursive: true, force: true }));
    await writeSession({
      dshHomeDir,
      sessionId: SESSION_ID,
      frames: mixedTrafficFrames(CREATED_MS),
      artifactMtimeMs: CREATED_MS + 18_000,
    });

    const source = new DshSessionTrajectorySource({ now: () => NOW_MS });
    const afterFirst = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      afterSeq: 3,
    });
    assert.equal(afterFirst.length, 1);
    assert.deepEqual(afterFirst[0]?.humanTurns?.map((turn) => turn.seq), [12]);
    // Conclusions are also bounded, but every assistant message here is above seq 3.
    assert.equal(afterFirst[0]?.assistantConclusions?.length, 3);
    // The watermark always reports the artifact maximum, never the incremental slice.
    assert.equal(afterFirst[0]?.sessionWatermarkSeq, 18);

    const afterLast = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      afterSeq: 18,
    });
    assert.deepEqual(afterLast[0]?.humanTurns, []);
    assert.deepEqual(afterLast[0]?.assistantConclusions, []);
  });

  it("honours per-session sessionWatermarks cursors", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => fs.rm(dshHomeDir, { recursive: true, force: true }));
    await writeSession({
      dshHomeDir,
      sessionId: SESSION_ID,
      frames: mixedTrafficFrames(CREATED_MS),
      artifactMtimeMs: CREATED_MS + 18_000,
    });

    const source = new DshSessionTrajectorySource({ now: () => NOW_MS });
    const resumed = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      sessionWatermarks: { [SESSION_ID]: 11 },
    });
    assert.deepEqual(resumed[0]?.humanTurns?.map((turn) => turn.seq), [12]);

    // `afterSeq` and the cursor combine by taking the higher bound.
    const combined = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      afterSeq: 12,
      sessionWatermarks: { [SESSION_ID]: 11 },
    });
    assert.deepEqual(combined[0]?.humanTurns, []);
  });

  it("includes a leased idle session only when includeIdleAndArchived is set", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => fs.rm(dshHomeDir, { recursive: true, force: true }));
    await writeSession({
      dshHomeDir,
      sessionId: SESSION_ID,
      frames: mixedTrafficFrames(CREATED_MS),
      // Recently flushed: inside the 5-minute active-lease window.
      artifactMtimeMs: NOW_MS - 1_000,
      leaseMtimeMs: NOW_MS - 1_000,
    });

    const source = new DshSessionTrajectorySource({ now: () => NOW_MS });
    const liveWindow = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
    });
    assert.deepEqual(liveWindow, [], "a potentially-live leased session is skipped by default");

    const includingIdle = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      includeIdleAndArchived: true,
    });
    assert.equal(includingIdle.length, 1);
    assert.deepEqual(includingIdle[0]?.humanTurns?.map((turn) => turn.seq), [3, 12]);
  });

  it("narrows the scan to one sessionId and ignores unknown ids", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => fs.rm(dshHomeDir, { recursive: true, force: true }));
    const otherId = "session-other-fixture";
    await writeSession({
      dshHomeDir,
      sessionId: SESSION_ID,
      frames: mixedTrafficFrames(CREATED_MS),
      artifactMtimeMs: CREATED_MS + 18_000,
    });
    await writeSession({
      dshHomeDir,
      sessionId: otherId,
      frames: [
        [sessionHeader(otherId, CREATED_MS + 1_000)],
        [humanMessage(2, CREATED_MS + 2_000, "A different conversation entirely.")],
      ],
      artifactMtimeMs: CREATED_MS + 19_000,
    });

    const source = new DshSessionTrajectorySource({ now: () => NOW_MS });
    const filtered = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      sessionId: otherId,
    });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]?.sessionId, otherId);

    const missing = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      sessionId: "session-does-not-exist",
    });
    assert.deepEqual(missing, []);
  });

  it("caps retained human turns and conclusions at their documented bounds", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => fs.rm(dshHomeDir, { recursive: true, force: true }));
    const total = 45;
    const frames: JsonRecord[][] = [[sessionHeader(SESSION_ID, CREATED_MS)]];
    let seq = 1;
    for (let index = 0; index < total; index += 1) {
      const timeMs = CREATED_MS + (index + 1) * 1_000;
      frames.push([
        humanMessage(seq, timeMs, `Human message number ${String(index)}.`),
        assistantMessage(seq + 1, timeMs + 1, index + 1, 1, [
          { type: "text", text: `Conclusion number ${String(index)}.` },
        ]),
      ]);
      seq += 2;
    }
    await writeSession({
      dshHomeDir,
      sessionId: SESSION_ID,
      frames,
      artifactMtimeMs: CREATED_MS + total * 2_000,
    });

    const summary = await scanMixed(dshHomeDir);
    // 40 most recent human turns survive: indices 5..44.
    assert.equal(summary.humanTurns?.length, 40);
    assert.equal(summary.humanTurns?.[0]?.text, "Human message number 5.");
    assert.equal(summary.humanTurns?.[39]?.text, `Human message number ${String(total - 1)}.`);
    // 16 most recent conclusions survive.
    assert.equal(summary.assistantConclusions?.length, 16);
    assert.equal(summary.assistantConclusions?.[15], `Conclusion number ${String(total - 1)}.`);
  });

  it("drops background job notices, compaction checkpoints, and model-selection notices (`WOS-50`)", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => fs.rm(dshHomeDir, { recursive: true, force: true }));
    await writeSession({
      dshHomeDir,
      sessionId: SESSION_ID,
      frames: [
        [sessionHeader(SESSION_ID, CREATED_MS)],
        [
          humanMessage(1, CREATED_MS + 1_000, "Let's keep the spine free of telemetry counters."),
          envelope("user/message", 2, CREATED_MS + 2_000, {
            role: "user",
            source: { kind: "tool-jobs", form: "notice", summary: "bash job finished" },
            content: [{ type: "text", text: "background job bash-1234 finished." }],
          }),
          injectedMessage(3, CREATED_MS + 3_000, "compact-checkpoint", "Automatic compaction summary."),
          envelope("user/message", 4, CREATED_MS + 4_000, {
            role: "user",
            source: { kind: "model-selection", form: "notice", summary: "model changed" },
            content: [{ type: "text", text: "[model changed]" }],
          }),
        ],
      ],
      artifactMtimeMs: CREATED_MS + 5_000,
    });

    const summary = await scanMixed(dshHomeDir);
    assert.deepEqual(
      summary.humanTurns?.map((turn) => turn.text),
      ["Let's keep the spine free of telemetry counters."],
    );
  });
});
