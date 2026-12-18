/**
 * Unit tests for the DSH session trajectory source (`WOS-18`).
 *
 * Every fixture is a synthetic `$DSH_HOME` under the OS temp directory whose artifacts are built
 * with the real `zlib.zstdCompressSync` one-frame-per-flush, exactly like DSH writes
 * `session.v4.jsonl.zstd`. The suite is offline and deterministic: the clock is injected and all
 * artifact/lease mtimes are pinned with `fs.utimes`.
 *
 * The real-artifact smoke test probes the developer's `~/.dsh/sessions/--Users-...--` directory
 * only when present and `t.skip()`s otherwise, so CI stays hermetic.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import * as zlib from "node:zlib";

import { encodeDshProjectKey } from "../contracts/index.js";
import {
  DEFAULT_ACTIVE_SESSION_WINDOW_MS,
  DSH_SESSION_LEASE_FILENAME,
  DSH_SESSION_LOG_FILENAME,
  DshSessionTrajectorySource,
} from "./trajectory-source.js";

type JsonRecord = Record<string, unknown>;

/** Absolute workspace root the synthetic sessions are encoded under. */
const WORKSPACE_ROOT = "/tmp/wikiwiz-wos18-trajectory-fixture";

/** Optional developer workspace probed by the (skippable) smoke test. */
const REAL_WORKSPACE_ROOT = process.env.WIKIWIZ_REAL_WORKSPACE_ROOT ?? "";

/** Injected clock instant shared by every deterministic test. */
const FIXTURE_NOW_MS = Date.parse("2026-11-27T12:00:00.000Z");

/** Creation instant of the rich fixture session (two hours before the injected "now"). */
const SESSION_CREATED_MS = FIXTURE_NOW_MS - 2 * 60 * 60 * 1000;

const MAIN_SESSION_ID = "session-fixture-main";

const ESCALATION_TEXT =
  "Need [NEEDS FRONTIER] on WOS-18 / linear://WOS-18. Escalate linear://WIZ-12 and P-WOS-7; see packages/core/src/harvester/zstd-frames.ts.";

async function makeDshHome(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "wikiwiz-wos18-trajectory-"));
}

async function removeDshHome(dshHomeDir: string): Promise<void> {
  await fs.rm(dshHomeDir, { recursive: true, force: true });
}

/** Builds one DSH JSONL envelope line (`{"type","seq","time"(ms),"data"}`). */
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

/** One frame per flush: the flat v4 header first, then real turn/tool/escalation frames. */
function mainSessionFrames(createdAtMs: number): readonly (readonly JsonRecord[])[] {
  const at = (offsetMs: number): number => createdAtMs + offsetMs;
  const header: JsonRecord = {
    type: "session",
    version: 4,
    id: MAIN_SESSION_ID,
    createdAt: createdAtMs,
    cwd: WORKSPACE_ROOT,
    parentSession: "session-parent-0001",
    origin: "subagent",
    delegationDepth: 1,
  };

  return [
    // Frame 0: only the one-line session header, exactly like DSH's first durable flush.
    [header],
    // Frame 1: titles, provider selection, first turn start.
    [
      envelope("session/title", 1, at(1_000), { title: "First title" }),
      envelope("session/title", 2, at(2_000), { title: "Final title" }),
      envelope("model/selection", 3, at(3_000), {
        provider: "openrouter",
        model: "~google/gemini-pro-latest",
      }),
      envelope("request/header", 4, at(4_000), {
        header: { config: { provider: "deepseek-official", model: "deepseek-flash" } },
      }),
      envelope("turn/start", 5, at(5_000), { turn: 1 }),
    ],
    // Frame 2: tool calls/results (one failed each), an escalation, and a completed turn.
    [
      envelope("tool/call", 6, at(6_000), {
        turn: 1,
        step: 1,
        callId: "call-1",
        name: "bash",
        arguments: JSON.stringify({
          command:
            "sed -n '1,40p' packages/core/src/harvester/zstd-frames.ts && cat Scripts/verify.sh",
        }),
      }),
      envelope("tool/result", 7, at(7_000), {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          source: { kind: "tool", callId: "call-1" },
          isError: true,
          content: [{ type: "text", text: "Error: first failure\n  at frame 0" }],
        },
      }),
      envelope("tool/call", 8, at(8_000), {
        turn: 1,
        step: 2,
        callId: "call-2",
        name: "read",
        arguments: JSON.stringify({
          file_path: "packages/core/src/harvester/trajectory-source.ts",
          paths: [
            "wiki/landmines/landmine-dsh-session-jsonl-concatenated-zstd-frames.md",
            ".wikiwiz/config.yaml",
          ],
        }),
      }),
      envelope("tool/result", 9, at(9_000), {
        turn: 1,
        step: 2,
        message: {
          role: "tool",
          source: { kind: "tool", callId: "call-2" },
          isError: true,
          content: [{ type: "text", text: "Error: second failure" }],
        },
      }),
      envelope("assistant/message", 10, at(10_000), {
        turn: 1,
        step: 3,
        message: {
          role: "assistant",
          content: [
            { type: "reasoning", text: "thinking about multi-frame decode" },
            { type: "text", text: ESCALATION_TEXT },
            {
              type: "tool-call",
              id: "call-3",
              name: "read",
              arguments: JSON.stringify({ file_path: "apps/../secret/escape.txt" }),
            },
          ],
          source: { kind: "model", provider: "deepseek-official", model: "deepseek-flash" },
        },
      }),
      envelope("turn/end", 11, at(11_000), { turn: 1, reason: { kind: "completed" } }),
    ],
    // Frame 3: unmatched starts, a non-completed end, a duplicate escalation, and a duplicate
    // failed tool result (dedupe coverage).
    [
      envelope("turn/start", 12, at(12_000), { turn: 2 }),
      envelope("turn/start", 13, at(13_000), { turn: 3 }),
      envelope("turn/end", 14, at(14_000), { turn: 4, reason: { kind: "interrupted" } }),
      envelope("user/message", 15, at(15_000), {
        content: [{ type: "text", text: ESCALATION_TEXT }],
      }),
      envelope("user/message", 16, at(16_000), {
        content: [
          {
            type: "text",
            text: "Also blocked: [NEEDS FRONTIER] decide whether to keep the legacy path.",
          },
        ],
      }),
      envelope("tool/result", 17, at(17_000), {
        turn: 2,
        step: 0,
        message: {
          role: "tool",
          source: { kind: "tool", callId: "call-1" },
          isError: true,
          content: [{ type: "text", text: "Error: first failure\n  at frame 0" }],
        },
      }),
    ],
  ];
}

/** Minimal single-frame session used by ordering/filter/lease tests. */
function simpleSessionFrames(
  sessionId: string,
  createdAtMs: number,
): readonly (readonly JsonRecord[])[] {
  return [
    [
      sessionHeader(sessionId, createdAtMs),
      envelope("turn/start", 1, createdAtMs + 500, { turn: 1 }),
      envelope("turn/end", 2, createdAtMs + 1_000, { turn: 1, reason: { kind: "completed" } }),
    ],
  ];
}

interface SyntheticSessionOptions {
  readonly dshHomeDir: string;
  readonly sessionId: string;
  /** One array of events per durable flush; each array becomes its own zstd frame. */
  readonly frames?: readonly (readonly JsonRecord[])[];
  /** Raw artifact bytes, bypassing `frames` (used for corrupt/empty artifact tests). */
  readonly rawArtifactBytes?: Uint8Array;
  /** Extra torn bytes appended after the last complete frame. */
  readonly tornTailBytes?: Uint8Array;
  readonly artifactMtimeMs: number;
  /** `undefined`/`null` writes no lease file; a number writes `session.lock` with that mtime. */
  readonly leaseMtimeMs?: number | null;
}

interface WrittenSession {
  readonly sessionDir: string;
  readonly artifactPath: string;
}

async function writeSyntheticSession(options: SyntheticSessionOptions): Promise<WrittenSession> {
  const sessionDir = path.join(
    options.dshHomeDir,
    "sessions",
    encodeDshProjectKey(WORKSPACE_ROOT),
    options.sessionId,
  );
  await fs.mkdir(sessionDir, { recursive: true });

  let artifactBytes: Uint8Array;
  if (options.rawArtifactBytes !== undefined) {
    artifactBytes = options.rawArtifactBytes;
  } else {
    const parts: Buffer[] = [];
    for (const events of options.frames ?? []) {
      const chunk = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
      parts.push(zlib.zstdCompressSync(Buffer.from(chunk, "utf8")));
    }
    if (options.tornTailBytes !== undefined) {
      parts.push(Buffer.from(options.tornTailBytes));
    }
    artifactBytes = Buffer.concat(parts);
  }

  const artifactPath = path.join(sessionDir, DSH_SESSION_LOG_FILENAME);
  await fs.writeFile(artifactPath, artifactBytes);
  await fs.utimes(artifactPath, new Date(options.artifactMtimeMs), new Date(options.artifactMtimeMs));

  if (options.leaseMtimeMs !== undefined && options.leaseMtimeMs !== null) {
    const leasePath = path.join(sessionDir, DSH_SESSION_LEASE_FILENAME);
    await fs.writeFile(leasePath, "");
    await fs.utimes(leasePath, new Date(options.leaseMtimeMs), new Date(options.leaseMtimeMs));
  }

  return { sessionDir, artifactPath };
}

/** Session ids in scan order, for compact ordering assertions. */
function sessionIds(sessions: readonly { readonly sessionId: string }[]): string[] {
  return sessions.map((session) => session.sessionId);
}

describe("DshSessionTrajectorySource", () => {
  it("exposes the documented DSH filenames and active-session window", () => {
    assert.equal(DSH_SESSION_LOG_FILENAME, "session.v4.jsonl.zstd");
    assert.equal(DSH_SESSION_LEASE_FILENAME, "session.lock");
    assert.equal(DEFAULT_ACTIVE_SESSION_WINDOW_MS, 300_000);
  });

  it("summarizes a multi-frame session trajectory across every locked field", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    const { artifactPath } = await writeSyntheticSession({
      dshHomeDir,
      sessionId: MAIN_SESSION_ID,
      frames: mainSessionFrames(SESSION_CREATED_MS),
      artifactMtimeMs: SESSION_CREATED_MS + 17_000,
    });
    const artifactStat = await fs.stat(artifactPath);
    const source = new DshSessionTrajectorySource({ now: () => FIXTURE_NOW_MS });

    const sessions = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
    });

    assert.equal(sessions.length, 1);
    assert.deepEqual(sessions[0], {
      sessionId: MAIN_SESSION_ID,
      cwd: WORKSPACE_ROOT,
      origin: "subagent",
      parentSessionId: "session-parent-0001",
      title: "Final title",
      providerId: "deepseek-official",
      modelId: "deepseek-flash",
      createdAtIso: new Date(SESSION_CREATED_MS).toISOString(),
      lastEventAtIso: new Date(SESSION_CREATED_MS + 17_000).toISOString(),
      mtimeMs: artifactStat.mtimeMs,
      // Frame 0 holds only the header; frames 1..3 hold all turn/tool/escalation events.
      frameCount: 4,
      eventCount: 18,
      completedTurnCount: 1,
      // Turn 2 and turn 3 start without an end; turn 4 ends "interrupted".
      interruptedTurnCount: 3,
      toolErrorExcerpts: ["bash: Error: first failure at frame 0", "read: Error: second failure"],
      escalationExcerpts: [
        ESCALATION_TEXT,
        "Also blocked: [NEEDS FRONTIER] decide whether to keep the legacy path.",
      ],
      referencedPaths: [
        ".wikiwiz/config.yaml",
        "Scripts/verify.sh",
        "packages/core/src/harvester/trajectory-source.ts",
        "packages/core/src/harvester/zstd-frames.ts",
        "wiki/landmines/landmine-dsh-session-jsonl-concatenated-zstd-frames.md",
      ],
      referencedWorkRefs: ["linear://P-WOS-7", "linear://WIZ-12", "linear://WOS-18"],
      // `user/message` events 15/16 carry no `source` metadata; source-less frames are treated as
      // human prose rather than dropped (`D007`, `WOS-45`).
      humanTurns: [
        {
          seq: 15,
          timestampIso: new Date(SESSION_CREATED_MS + 15_000).toISOString(),
          text: ESCALATION_TEXT,
        },
        {
          seq: 16,
          timestampIso: new Date(SESSION_CREATED_MS + 16_000).toISOString(),
          text: "Also blocked: [NEEDS FRONTIER] decide whether to keep the legacy path.",
        },
      ],
      // Turn 1's last text-bearing `assistant/message` (seq 10); the `reasoning` and `tool-call`
      // parts are excluded.
      assistantConclusions: [ESCALATION_TEXT],
      sessionWatermarkSeq: 17,
    });
  });

  it("supports configurable issueKeyPrefixes with safe regex escaping", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    const sessionDir = path.join(dshHomeDir, "sessions", encodeDshProjectKey(WORKSPACE_ROOT), "s-custom");
    await fs.mkdir(sessionDir, { recursive: true });
    const events = [
      { type: "session", seq: 0, time: SESSION_CREATED_MS, data: { id: "s-custom", cwd: WORKSPACE_ROOT } },
      {
        type: "user/message",
        seq: 1,
        time: SESSION_CREATED_MS + 1_000,
        data: { content: "Check ENG-99 and OPS.CORE-3, not WOS-18." },
      },
    ];
    await fs.writeFile(
      path.join(sessionDir, "session.v4.jsonl.zstd"),
      zlib.zstdCompressSync(Buffer.from(events.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8")),
    );

    const customSource = new DshSessionTrajectorySource({
      now: () => FIXTURE_NOW_MS,
      issueKeyPrefixes: ["ENG", "OPS.CORE"],
    });
    const [summary] = await customSource.scanTrajectories({
      workspaceRoot: WORKSPACE_ROOT,
      dshHomeDir,
      includeIdleAndArchived: true,
    });
    assert.deepEqual(summary?.referencedWorkRefs, ["linear://ENG-99", "linear://OPS.CORE-3"]);
  });

  it("sorts newest artifact mtime first and applies limit after sorting", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    const fixtures = [
      { sessionId: "session-order-a", createdAtMs: FIXTURE_NOW_MS - 3_000 },
      { sessionId: "session-order-b", createdAtMs: FIXTURE_NOW_MS - 2_000 },
      { sessionId: "session-order-c", createdAtMs: FIXTURE_NOW_MS - 1_000 },
    ];
    for (const fixture of fixtures) {
      await writeSyntheticSession({
        dshHomeDir,
        sessionId: fixture.sessionId,
        frames: simpleSessionFrames(fixture.sessionId, fixture.createdAtMs),
        artifactMtimeMs: fixture.createdAtMs,
      });
    }
    const source = new DshSessionTrajectorySource({ now: () => FIXTURE_NOW_MS });

    const all = await source.scanTrajectories({ dshHomeDir, workspaceRoot: WORKSPACE_ROOT });
    assert.deepEqual(sessionIds(all), [
      "session-order-c",
      "session-order-b",
      "session-order-a",
    ]);

    const limited = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      limit: 2,
    });
    assert.deepEqual(sessionIds(limited), ["session-order-c", "session-order-b"]);
  });

  it("applies sinceMtimeMs, sinceIso, and untilIso window filters", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    const oldCreatedAtMs = FIXTURE_NOW_MS - 60 * 60 * 1000;
    const newCreatedAtMs = FIXTURE_NOW_MS - 2_000;
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-filter-old",
      frames: simpleSessionFrames("session-filter-old", oldCreatedAtMs),
      artifactMtimeMs: oldCreatedAtMs,
    });
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-filter-new",
      frames: simpleSessionFrames("session-filter-new", newCreatedAtMs),
      artifactMtimeMs: newCreatedAtMs,
    });
    const source = new DshSessionTrajectorySource({ now: () => FIXTURE_NOW_MS });
    const cutoffIso = new Date(FIXTURE_NOW_MS - 60_000).toISOString();

    const byMtime = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      sinceMtimeMs: FIXTURE_NOW_MS - 60_000,
    });
    assert.deepEqual(sessionIds(byMtime), ["session-filter-new"]);

    const bySinceIso = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      sinceIso: cutoffIso,
    });
    assert.deepEqual(sessionIds(bySinceIso), ["session-filter-new"]);

    // A historical window end is a cold prefix harvest: the older session is in-window and the
    // newer one was born after the window end.
    const byUntilIso = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      untilIso: new Date(FIXTURE_NOW_MS - 30 * 60 * 1000).toISOString(),
    });
    assert.deepEqual(sessionIds(byUntilIso), ["session-filter-old"]);

    const withOpenWindow = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      untilIso: new Date(FIXTURE_NOW_MS).toISOString(),
    });
    assert.deepEqual(sessionIds(withOpenWindow), ["session-filter-new", "session-filter-old"]);
  });

  it("skips actively leased sessions in a live window but includes them in a cold prefix harvest", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    const longAgoMs = FIXTURE_NOW_MS - 2 * 60 * 60 * 1000;

    // Potentially live: lease exists and both mtimes are inside the 5-minute window.
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-lease-live",
      frames: simpleSessionFrames("session-lease-live", longAgoMs),
      artifactMtimeMs: FIXTURE_NOW_MS - 1_000,
      leaseMtimeMs: FIXTURE_NOW_MS - 1_000,
    });
    // No lease file at all: never treated as live.
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-no-lease",
      frames: simpleSessionFrames("session-no-lease", longAgoMs),
      artifactMtimeMs: FIXTURE_NOW_MS - 120_000,
    });
    // Lease survives release but the mtimes are stale: presence alone means nothing.
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-lease-stale",
      frames: simpleSessionFrames("session-lease-stale", longAgoMs),
      artifactMtimeMs: FIXTURE_NOW_MS - 60 * 60 * 1000,
      leaseMtimeMs: FIXTURE_NOW_MS - 60 * 60 * 1000,
    });

    const source = new DshSessionTrajectorySource({ now: () => FIXTURE_NOW_MS });

    // Fresh window end: the actively leased session is omitted from the live harvest.
    const liveWindow = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      untilIso: new Date(FIXTURE_NOW_MS).toISOString(),
    });
    assert.deepEqual(sessionIds(liveWindow).sort(), ["session-lease-stale", "session-no-lease"]);

    // Historical window end (cold prefix): even the live-leased session is eligible again.
    const coldPrefix = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: WORKSPACE_ROOT,
      untilIso: new Date(FIXTURE_NOW_MS - 60 * 60 * 1000).toISOString(),
    });
    assert.deepEqual(sessionIds(coldPrefix).sort(), [
      "session-lease-live",
      "session-lease-stale",
      "session-no-lease",
    ]);
  });

  it("tolerates a torn trailing frame and harvests the complete frames' events", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    const createdAtMs = SESSION_CREATED_MS;
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-torn",
      frames: simpleSessionFrames("session-torn", createdAtMs),
      // ZSTD magic + single-segment descriptor with the rest of the fourth frame torn away.
      tornTailBytes: Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x00]),
      artifactMtimeMs: createdAtMs + 1_000,
    });
    const source = new DshSessionTrajectorySource({ now: () => FIXTURE_NOW_MS });

    const sessions = await source.scanTrajectories({ dshHomeDir, workspaceRoot: WORKSPACE_ROOT });

    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.frameCount, 1);
    assert.equal(sessions[0]?.eventCount, 3);
    assert.equal(sessions[0]?.completedTurnCount, 1);
  });

  it("skips unparseable artifacts while harvesting healthy siblings", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-corrupt",
      rawArtifactBytes: Buffer.from("this artifact is not zstandard at all"),
      artifactMtimeMs: FIXTURE_NOW_MS - 30_000,
    });
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-healthy",
      frames: simpleSessionFrames("session-healthy", FIXTURE_NOW_MS - 40_000),
      artifactMtimeMs: FIXTURE_NOW_MS - 40_000,
    });
    const source = new DshSessionTrajectorySource({ now: () => FIXTURE_NOW_MS });

    const sessions = await source.scanTrajectories({ dshHomeDir, workspaceRoot: WORKSPACE_ROOT });

    assert.deepEqual(sessionIds(sessions), ["session-healthy"]);
  });

  it("returns no sessions when the project directory is missing", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    const source = new DshSessionTrajectorySource({ now: () => FIXTURE_NOW_MS });

    const sessions = await source.scanTrajectories({
      dshHomeDir,
      workspaceRoot: "/tmp/wikiwiz-wos18-project-without-sessions",
    });

    assert.deepEqual(sessions, []);
  });

  it("throws an AbortError when the signal is aborted before the first session", async (t) => {
    const dshHomeDir = await makeDshHome();
    t.after(() => removeDshHome(dshHomeDir));
    await writeSyntheticSession({
      dshHomeDir,
      sessionId: "session-abortable",
      frames: simpleSessionFrames("session-abortable", FIXTURE_NOW_MS - 60_000),
      artifactMtimeMs: FIXTURE_NOW_MS - 60_000,
    });
    const source = new DshSessionTrajectorySource({ now: () => FIXTURE_NOW_MS });
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      source.scanTrajectories({
        dshHomeDir,
        workspaceRoot: WORKSPACE_ROOT,
        signal: controller.signal,
      }),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  });

  it("harvests a real DSH artifact with multiple frames and events when present", async (t) => {
    if (REAL_WORKSPACE_ROOT.length === 0) {
      t.skip("WIKIWIZ_REAL_WORKSPACE_ROOT is unset");
      return;
    }
    const realProjectDir = path.join(
      os.homedir(),
      ".dsh",
      "sessions",
      encodeDshProjectKey(REAL_WORKSPACE_ROOT),
    );
    let projectDirExists = true;
    try {
      await fs.access(realProjectDir);
    } catch {
      projectDirExists = false;
    }
    if (!projectDirExists) {
      t.skip("real DSH session directory is absent");
      return;
    }

    const source = new DshSessionTrajectorySource();
    // A window end older than the live-freshness window forces a cold-prefix harvest, so even
    // sessions with a surviving lease are decoded. Ten minutes stays after older sessions'
    // birth instants while excluding sessions created by the current run.
    const untilIso = new Date(Date.now() - 10 * 60_000).toISOString();

    const sessions = await source.scanTrajectories({
      workspaceRoot: REAL_WORKSPACE_ROOT,
      untilIso,
      limit: 100,
    });

    assert.ok(sessions.length >= 1, "expected at least one real DSH session in the window");
    assert.ok(
      sessions.some((session) => session.frameCount > 1 && session.eventCount > 1),
      "expected a real multi-frame session whose events beyond frame 0 decode",
    );
  });
});
