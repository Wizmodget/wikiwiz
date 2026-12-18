/**
 * Multi-harness transcript adapters & composite source (`D015`, `WOS-99`).
 *
 * Covers every WOS-99 adapter acceptance criterion against synthetic on-disk fixtures:
 * 1. Antigravity: `transcript.jsonl` + `transcript_full.jsonl` rehydration for `truncated_fields`,
 *    `step_index` -> monotonic `seq`, `USER_EXPLICIT` -> human, `MODEL` -> assistant, tool calls,
 *    workspace path extraction, and strict workspace filtering.
 * 2. Claude Code: `~/.claude/projects/<key>/*.jsonl` decoding, sidechain exclusion, `cwd` filter.
 * 3. Codex: `~/.codex/sessions/YYYY/MM/DD/*.jsonl` decoding with strict `session_meta.cwd` filter
 *    and injected-instruction filtering.
 * 4. `CompositeSessionTrajectorySource`: fan-out, DSH native-summary fast path, incremental
 *    `afterSeq`/`sessionWatermarks`, deterministic ordering, and abort propagation.
 *
 * Every fixture lives under the OS temp directory; the suite is fully offline and clock-free.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import * as zlib from "node:zlib";

import {
  AntigravityTranscriptAdapter,
  ClaudeCodeTranscriptAdapter,
  CodexTranscriptAdapter,
  CompositeSessionTrajectorySource,
  DshSessionTranscriptAdapter,
  encodeClaudeProjectKey,
  encodeDshProjectKey,
  rehydrateAntigravityRows,
} from "@wikiwiz/core";

const WORKSPACE_ROOT = "/tmp/wikiwiz-wos99-fixture-workspace";
const OTHER_WORKSPACE = "/tmp/wikiwiz-wos99-other-workspace";
const NOW_MS = Date.parse("2026-12-09T18:00:00.000Z");

function at(minutes: number): string {
  return new Date(NOW_MS - 60 * 60_000 + minutes * 60_000).toISOString();
}

async function makeHome(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), `wikiwiz-wos99-${prefix}-`));
}

async function writeJsonl(filePath: string, rows: readonly unknown[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
}

function antigravityRows(workspaceRoot: string, sessionTag: string): unknown[] {
  return [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: at(0),
      content:
        `<USER_REQUEST>\nMigrate the deploy config for ${workspaceRoot} (WOS-99).\n</USER_REQUEST>\n` +
        "<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-09T13:00:00-05:00.\n</ADDITIONAL_METADATA>",
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: at(1),
      model: "fixture-model",
      content: `I will inspect ${sessionTag} deployment files.`,
      tool_calls: [{ name: "read_file", args: { Path: `${workspaceRoot}/vercel.json` } }],
    },
    {
      step_index: 2,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: at(2),
      content: "Command exited with code 2\nCommand output:\nbash: vercel: command not found",
    },
    {
      step_index: 3,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: at(3),
      content: "truncated preview",
      truncated_fields: ["content"],
    },
  ];
}

function antigravityFullRows(): unknown[] {
  return [
    { step_index: 3, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at(3), content: "FULL tool output mentioning /tmp/wikiwiz-wos99-fixture-workspace/wrangler.jsonc" },
  ];
}

async function seedAntigravity(home: string): Promise<void> {
  const logs = path.join(
    home,
    ".gemini",
    "antigravity",
    "brain",
    "antigravity-session-1",
    ".system_generated",
    "logs",
  );
  await writeJsonl(path.join(logs, "transcript.jsonl"), antigravityRows(WORKSPACE_ROOT, "antigravity"));
  await writeJsonl(path.join(logs, "transcript_full.jsonl"), antigravityFullRows());

  const otherLogs = path.join(
    home,
    ".gemini",
    "antigravity",
    "brain",
    "antigravity-other-workspace",
    ".system_generated",
    "logs",
  );
  await writeJsonl(path.join(otherLogs, "transcript.jsonl"), [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: at(0),
      content: `Unrelated session for ${OTHER_WORKSPACE}`,
    },
  ]);
}

function claudeCodeRows(workspaceRoot: string): unknown[] {
  return [
    {
      type: "user",
      message: {
        role: "user",
        content: `Please migrate the deployment config in ${workspaceRoot}. Follow WOS-99.`,
      },
      uuid: "u1",
      timestamp: at(0),
      cwd: workspaceRoot,
      sessionId: "claude-session-1",
      isSidechain: false,
    },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "internal" },
          { type: "text", text: "Reading the Vercel config now." },
          {
            type: "tool_use",
            id: "toolu_1",
            name: "Read",
            input: { file_path: `${workspaceRoot}/vercel.json` },
          },
        ],
      },
      uuid: "a1",
      timestamp: at(1),
      cwd: workspaceRoot,
      sessionId: "claude-session-1",
      isSidechain: false,
    },
    {
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", is_error: true, content: "ENOENT: vercel.json" },
        ],
      },
      uuid: "u2",
      timestamp: at(2),
      cwd: workspaceRoot,
      sessionId: "claude-session-1",
      isSidechain: false,
    },
    {
      type: "user",
      message: { role: "user", content: "SIDE CHAIN subagent prompt" },
      uuid: "u3",
      timestamp: at(3),
      cwd: workspaceRoot,
      sessionId: "claude-session-1",
      isSidechain: true,
    },
  ];
}

async function seedClaudeCode(home: string): Promise<void> {
  await writeJsonl(
    path.join(home, ".claude", "projects", encodeClaudeProjectKey(WORKSPACE_ROOT), "claude-session-1.jsonl"),
    claudeCodeRows(WORKSPACE_ROOT),
  );
  await writeJsonl(
    path.join(home, ".claude", "projects", "-tmp-wikiwiz-other", "other-session.jsonl"),
    [
      {
        type: "user",
        message: { role: "user", content: `Other workspace ${OTHER_WORKSPACE}` },
        timestamp: at(0),
        cwd: OTHER_WORKSPACE,
        sessionId: "other-session",
        isSidechain: false,
      },
    ],
  );
}

function codexRows(workspaceRoot: string): unknown[] {
  return [
    {
      timestamp: at(0),
      ordinal: 0,
      type: "session_meta",
      payload: {
        session_id: "codex-session-1",
        id: "codex-session-1",
        cwd: workspaceRoot,
        runtime_workspace_roots: [workspaceRoot],
        timestamp: at(0),
      },
    },
    {
      timestamp: at(1),
      ordinal: 1,
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "# AGENTS.md instructions\n\n<INSTRUCTIONS>\nBe terse.\n</INSTRUCTIONS>" },
        ],
      },
    },
    {
      timestamp: at(2),
      ordinal: 2,
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: `Migrate vercel.json to wrangler.jsonc in ${workspaceRoot} (WOS-99).` },
        ],
      },
    },
    {
      timestamp: at(3),
      ordinal: 3,
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Done: wrangler.jsonc written." }],
      },
    },
    {
      timestamp: at(4),
      ordinal: 4,
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "exec",
        input: `text(await tools.exec_command({cmd:"cat ${workspaceRoot}/wrangler.jsonc"}));`,
      },
    },
    {
      timestamp: at(5),
      ordinal: 5,
      type: "event_msg",
      payload: { type: "user_message", message: "duplicate transport copy" },
    },
  ];
}

async function seedCodex(home: string): Promise<void> {
  await writeJsonl(
    path.join(home, ".codex", "sessions", "2026", "12", "09", "rollout-claude-codex-1.jsonl"),
    codexRows(WORKSPACE_ROOT),
  );
  await writeJsonl(
    path.join(home, ".codex", "sessions", "2026", "12", "09", "rollout-other.jsonl"),
    [
      {
        timestamp: at(0),
        ordinal: 0,
        type: "session_meta",
        payload: { session_id: "codex-other", cwd: OTHER_WORKSPACE },
      },
    ],
  );
}

/** Writes one DSH user+assistant turn as two compressed frames. */
async function seedDsh(home: string): Promise<void> {
  const sessionDir = path.join(home, "sessions", encodeDshProjectKey(WORKSPACE_ROOT), "dsh-session-1");
  await fs.mkdir(sessionDir, { recursive: true });
  const rows = [
    { type: "session", version: 4, id: "dsh-session-1" },
    {
      type: "user/message",
      seq: 1,
      time: Date.parse(at(0)),
      data: { content: [{ type: "text", text: "Migrate deploy config for WOS-99." }] },
    },
    {
      type: "assistant/message",
      seq: 2,
      time: Date.parse(at(1)),
      data: { message: { role: "assistant", content: [{ type: "text", text: "Migrated." }] } },
    },
    {
      type: "session/title",
      seq: 3,
      time: Date.parse(at(2)),
      data: { title: "Migrate deploy config" },
    },
  ];
  const frameOne = zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(rows[0])}\n${JSON.stringify(rows[1])}\n`));
  const frameTwo = zlib.zstdCompressSync(
    Buffer.from(`${JSON.stringify(rows[2])}\n${JSON.stringify(rows[3])}\n`),
  );
  await fs.writeFile(path.join(sessionDir, "session.v4.jsonl.zstd"), Buffer.concat([frameOne, frameTwo]));
}

describe("AntigravityTranscriptAdapter", () => {
  it("discovers only sessions referencing the workspace root", async () => {
    const home = await makeHome("antigravity-discovery");
    await seedAntigravity(home);
    const adapter = new AntigravityTranscriptAdapter();
    const artifacts = await adapter.discoverSessions({ workspaceRoot: WORKSPACE_ROOT, homeDir: home });
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0]?.sessionId, "antigravity-session-1");
    assert.equal(artifacts[0]?.harnessId, "antigravity");
    assert.equal(artifacts[0]?.title, "Migrate the deploy config for /tmp/wikiwiz-wos99-fixture-workspace (WOS-99).");
  });

  it("rehydrates truncated_fields from transcript_full.jsonl", () => {
    const merged = rehydrateAntigravityRows(
      [
        { step_index: 3, content: "truncated", truncated_fields: ["content"] },
        { step_index: 4, content: "untouched" },
      ],
      [{ step_index: 3, content: "full content" }],
    );
    assert.equal(merged[0]?.content, "full content");
    assert.equal(merged[1]?.content, "untouched");
  });

  it("maps USER_EXPLICIT/MODEL rows to canonical turns and honours afterSeq", async () => {
    const home = await makeHome("antigravity-slice");
    await seedAntigravity(home);
    const adapter = new AntigravityTranscriptAdapter();
    const artifacts = await adapter.discoverSessions({ workspaceRoot: WORKSPACE_ROOT, homeDir: home });
    const artifact = artifacts[0];
    assert.ok(artifact !== undefined);

    const slice = await adapter.readIncrementalSlice(artifact, -1);
    assert.equal(slice.harnessId, "antigravity");
    assert.equal(slice.watermarkSeq, 3);
    assert.equal(slice.turns.length, 2);
    assert.equal(slice.turns[0]?.role, "human");
    assert.equal(slice.turns[1]?.role, "assistant");
    // The metadata frame is stripped; the user's sentence survives.
    assert.equal(slice.humanTurns.length, 1);
    assert.match(slice.humanTurns[0]?.text ?? "", /Migrate the deploy config/u);
    assert.doesNotMatch(slice.humanTurns[0]?.text ?? "", /ADDITIONAL_METADATA/u);
    assert.deepEqual(slice.assistantConclusions, ["I will inspect antigravity deployment files."]);
    assert.ok(slice.referencedPaths.includes("vercel.json"));
    assert.equal(slice.toolErrorExcerpts.length, 1);
    assert.ok(slice.referencedWorkRefs.includes("linear://WOS-99"));

    const incremental = await adapter.readIncrementalSlice(artifact, 1);
    assert.equal(incremental.humanTurns.length, 0);
    assert.equal(incremental.turns.every((turn) => turn.seq > 1), true);
  });
});

describe("ClaudeCodeTranscriptAdapter", () => {
  it("derives the project directory key exactly like Claude Code", () => {
    assert.equal(
      encodeClaudeProjectKey("/Users/dev/Developer/acme-org/web-app"),
      "-Users-dev-Developer-acme-org-web-app",
    );
    assert.equal(
      encodeClaudeProjectKey("/Users/dev/.claude/worktrees/x_2026"),
      "-Users-dev--claude-worktrees-x-2026",
    );
  });

  it("decodes user/assistant turns, tool calls, and sidechain exclusion", async () => {
    const home = await makeHome("claude-code");
    await seedClaudeCode(home);
    const adapter = new ClaudeCodeTranscriptAdapter();
    const artifacts = await adapter.discoverSessions({ workspaceRoot: WORKSPACE_ROOT, homeDir: home });
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0]?.sessionId, "claude-session-1");

    const artifact = artifacts[0];
    assert.ok(artifact !== undefined);
    const slice = await adapter.readIncrementalSlice(artifact, -1);
    assert.equal(slice.humanTurns.length, 1);
    assert.doesNotMatch(slice.humanTurns[0]?.text ?? "", /SIDE CHAIN/u);
    assert.deepEqual(slice.assistantConclusions, ["Reading the Vercel config now."]);
    assert.equal(slice.turns[1]?.toolCalls?.[0], "Read");
    assert.ok(slice.referencedPaths.includes("vercel.json"));
    assert.equal(slice.toolErrorExcerpts.length, 1);
    assert.ok(slice.referencedWorkRefs.includes("linear://WOS-99"));
  });
});

describe("CodexTranscriptAdapter", () => {
  it("decodes rollouts with a strict session_meta.cwd filter", async () => {
    const home = await makeHome("codex");
    await seedCodex(home);
    const adapter = new CodexTranscriptAdapter();
    const artifacts = await adapter.discoverSessions({ workspaceRoot: WORKSPACE_ROOT, homeDir: home });
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0]?.sessionId, "codex-session-1");

    const artifact = artifacts[0];
    assert.ok(artifact !== undefined);
    const slice = await adapter.readIncrementalSlice(artifact, -1);
    assert.equal(slice.humanTurns.length, 1);
    assert.doesNotMatch(slice.humanTurns[0]?.text ?? "", /AGENTS\.md instructions/u);
    assert.deepEqual(slice.assistantConclusions, ["Done: wrangler.jsonc written."]);
    const toolTurn = slice.turns.find((turn) => (turn.toolCalls ?? []).includes("exec"));
    assert.ok(toolTurn !== undefined);
    assert.ok(slice.referencedPaths.includes("wrangler.jsonc"));
    assert.ok(slice.referencedWorkRefs.includes("linear://WOS-99"));
  });

  it("honors CODEX_HOME when homeDir is omitted while preserving explicit homeDir precedence", async () => {
    const codexHome = await makeHome("codex-env");
    const emptyHome = await makeHome("codex-explicit-empty");
    const prev = process.env["CODEX_HOME"];
    try {
      await writeJsonl(
        path.join(codexHome, "sessions", "2026", "12", "10", "rollout-env-1.jsonl"),
        [
          {
            type: "session_meta",
            timestamp: at(0),
            payload: { session_id: "codex-env-1", cwd: WORKSPACE_ROOT, timestamp: at(0) },
          },
          {
            type: "response_item",
            ordinal: 1,
            timestamp: at(1),
            payload: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: "Keep CODEX_HOME sessions discoverable." }],
            },
          },
        ],
      );
      process.env["CODEX_HOME"] = codexHome;
      const adapter = new CodexTranscriptAdapter();
      const fromEnv = await adapter.discoverSessions({ workspaceRoot: WORKSPACE_ROOT, limit: 10 });
      assert.deepEqual(fromEnv.map((item) => item.sessionId), ["codex-env-1"]);

      const fromExplicitHome = await adapter.discoverSessions({
        workspaceRoot: WORKSPACE_ROOT,
        homeDir: emptyHome,
        limit: 10,
      });
      assert.equal(fromExplicitHome.length, 0);
    } finally {
      if (prev === undefined) {
        delete process.env["CODEX_HOME"];
      } else {
        process.env["CODEX_HOME"] = prev;
      }
    }
  });

  it("discovers older day-bucket rollouts whose mtimeMs is newer than sinceMtimeMs and skips stale files", async () => {
    const home = await makeHome("codex-day-bucket-mtime");
    const dayBucket = path.join(home, ".codex", "sessions", "2026", "12", "09");
    const resumedPath = path.join(dayBucket, "rollout-resumed.jsonl");
    const stalePath = path.join(dayBucket, "rollout-stale.jsonl");

    await writeJsonl(resumedPath, [
      {
        timestamp: at(0),
        ordinal: 0,
        type: "session_meta",
        payload: { session_id: "codex-resumed-1", cwd: WORKSPACE_ROOT, timestamp: at(0) },
      },
      {
        timestamp: at(1),
        ordinal: 1,
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Resumed multi-day Codex session." }],
        },
      },
    ]);
    await writeJsonl(stalePath, [
      {
        timestamp: at(0),
        ordinal: 0,
        type: "session_meta",
        payload: { session_id: "codex-stale-1", cwd: WORKSPACE_ROOT, timestamp: at(0) },
      },
      {
        timestamp: at(1),
        ordinal: 1,
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Already distilled Codex session." }],
        },
      },
    ]);

    const sinceMtimeMs = Date.parse("2026-12-15T00:00:00.000Z");
    const resumedTime = new Date("2026-12-15T12:00:00.000Z");
    const staleTime = new Date(sinceMtimeMs);
    await fs.utimes(resumedPath, resumedTime, resumedTime);
    await fs.utimes(stalePath, staleTime, staleTime);

    const adapter = new CodexTranscriptAdapter();
    const discovered = await adapter.discoverSessions({
      workspaceRoot: WORKSPACE_ROOT,
      homeDir: home,
      sinceMtimeMs,
      sinceIso: "2026-12-09T00:00:00.000Z",
    });
    assert.deepEqual(
      discovered.map((artifact) => artifact.sessionId),
      ["codex-resumed-1"],
    );
  });
});

describe("DshSessionTranscriptAdapter", () => {
  it("keeps native summaries and decodes incremental slices", async () => {
    const home = await makeHome("dsh");
    await seedDsh(home);
    const adapter = new DshSessionTranscriptAdapter();

    const summaries = await adapter.scanTrajectories({
      workspaceRoot: WORKSPACE_ROOT,
      dshHomeDir: home,
    });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]?.frameCount, 2);
    assert.equal(summaries[0]?.title, "Migrate deploy config");

    const artifacts = await adapter.discoverSessions({ workspaceRoot: WORKSPACE_ROOT, homeDir: home });
    const artifact = artifacts[0];
    assert.ok(artifact !== undefined);
    const slice = await adapter.readIncrementalSlice(artifact, -1);
    assert.equal(slice.humanTurns.length, 1);
    assert.deepEqual(slice.assistantConclusions, ["Migrated."]);
  });
});

describe("CompositeSessionTrajectorySource", () => {
  it("fans out across every harness with the DSH fast path intact", async () => {
    const home = await makeHome("composite");
    await seedAntigravity(home);
    await seedClaudeCode(home);
    await seedCodex(home);
    await seedDsh(home);

    const source = new CompositeSessionTrajectorySource({ homeDir: home });
    assert.deepEqual(source.harnessIds, ["dsh", "antigravity", "claude-code", "codex", "cursor"]);
    const summaries = await source.scanTrajectories({ workspaceRoot: WORKSPACE_ROOT, limit: 10 });
    assert.equal(summaries.length, 4);
    assert.deepEqual(
      summaries.map((summary) => summary.sessionId).sort(),
      ["antigravity-session-1", "claude-session-1", "codex-session-1", "dsh-session-1"],
    );
    const dshSummary = summaries.find((summary) => summary.sessionId === "dsh-session-1");
    // Native DSH summaries survive (frameCount/eventCount are not reconstructible from a slice).
    assert.equal(dshSummary?.frameCount, 2);
    assert.ok((dshSummary?.eventCount ?? 0) > 0);
  });

  it("applies per-session watermarks and the global limit deterministically", async () => {
    const home = await makeHome("composite-incremental");
    await seedAntigravity(home);
    await seedClaudeCode(home);
    const source = new CompositeSessionTrajectorySource({
      homeDir: home,
      adapters: [new AntigravityTranscriptAdapter(), new ClaudeCodeTranscriptAdapter()],
    });
    const incremental = await source.scanTrajectories({
      workspaceRoot: WORKSPACE_ROOT,
      sessionWatermarks: { "antigravity-session-1": 2 },
    });
    const antigravity = incremental.find((summary) => summary.sessionId === "antigravity-session-1");
    assert.equal(antigravity?.humanTurns?.length ?? 0, 0);

    const limited = await source.scanTrajectories({ workspaceRoot: WORKSPACE_ROOT, limit: 1 });
    assert.equal(limited.length, 1);
  });

  it("propagates abort signals as AbortError", async () => {
    const source = new CompositeSessionTrajectorySource({ adapters: [new AntigravityTranscriptAdapter()] });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () =>
        source.scanTrajectories({
          workspaceRoot: WORKSPACE_ROOT,
          signal: controller.signal,
        }),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  });
});
