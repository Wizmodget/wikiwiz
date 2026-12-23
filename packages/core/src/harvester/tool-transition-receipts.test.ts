/**
 * Tests for compact `(fail -> fix -> pass)` `ToolTransitionReceipt` extraction across
 * the shared extractor, `DshSessionTrajectorySource`, and all 5 transcript adapters (`WOS-205`).
 */

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import * as zlib from "node:zlib";

import {
  encodeDshProjectKey,
  MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE,
  TOOL_TRANSITION_EXCERPT_MAX_CHARS,
} from "../contracts/index.js";
import type { DiscoveredSessionArtifact } from "../contracts/index.js";
import {
  AntigravityTranscriptAdapter,
  ClaudeCodeTranscriptAdapter,
  CodexTranscriptAdapter,
  CursorTranscriptAdapter,
  DshSessionTrajectorySource,
  DshSessionTranscriptAdapter,
  extractToolTransitionReceipts,
  summaryFromIncrementalSlice,
} from "./index.js";
import type { ToolExecutionEvent } from "./index.js";

const WORKSPACE = "/tmp/wikiwiz-wos205-fixture";

function artifactFor(
  harnessId: DiscoveredSessionArtifact["harnessId"],
  sessionId: string,
  artifactPath: string,
): DiscoveredSessionArtifact {
  return {
    harnessId,
    sessionId,
    artifactPath,
    workspaceRoot: WORKSPACE,
    title: "Transition fixture",
    mtimeMs: 1_700_000_000_000,
    createdAtIso: "2026-12-23T00:00:00.000Z",
    lastEventAtIso: "2026-12-23T00:05:00.000Z",
  };
}

describe("extractToolTransitionReceipts (WOS-205)", () => {
  it("extracts resolved and mitigated transitions and filters noise/typos/injected frames", () => {
    const hugeNoisePrefix = Array.from({ length: 60 }, (_, idx) => `ok line ${idx} passing stdout`).join("\n");
    const events: ToolExecutionEvent[] = [
      // Noisy bare shell typo -> MUST be dropped
      {
        seq: 1,
        toolName: "bash",
        command: "pnm test",
        status: "fail",
        outputText: "zsh:1: command not found: pnm",
      },
      {
        seq: 2,
        toolName: "bash",
        command: "pnpm test",
        status: "pass",
        outputText: "ok",
      },
      // Bare lint retry with zero error context -> MUST be dropped
      {
        seq: 3,
        toolName: "bash",
        command: "pnpm lint",
        status: "fail",
        outputText: "lint failed",
      },
      {
        seq: 4,
        toolName: "bash",
        command: "pnpm lint",
        status: "pass",
        outputText: "0 errors",
      },
      // Injected system frame -> MUST be dropped
      {
        seq: 5,
        toolName: "bash",
        command: "pnpm test",
        status: "fail",
        outputText: "TypeError: injected noise",
        isInjectedSystem: true,
      },
      // Real runtime failure buried in huge stdout -> edit -> passing same test suite => resolved
      {
        seq: 10,
        toolName: "bash",
        command: "pnpm test",
        status: "fail",
        outputText: `${hugeNoisePrefix}\nTypeError: Cannot read properties of undefined (reading 'seq')\nCommand exited with code 1`,
      },
      {
        seq: 11,
        toolName: "edit_file",
        targetPath: "packages/core/src/harvester/adapters/common.ts",
        status: "pass",
        outputText: "Applied 1 edit",
        isEdit: true,
      },
      {
        seq: 12,
        toolName: "pnpm test",
        command: "pnpm test",
        status: "pass",
        outputText: "pass 42, fail 0",
      },
      // Real failure -> edit -> different command passes => mitigated
      {
        seq: 20,
        toolName: "bash",
        command: "tsc -b",
        status: "fail",
        outputText: "error TS2304: Cannot find name 'missingVar'.",
      },
      {
        seq: 21,
        toolName: "write_file",
        targetPath: "packages/core/src/harvester/adapters/helper.ts",
        status: "pass",
        outputText: "Saved helper.ts",
        isEdit: true,
      },
      {
        seq: 22,
        toolName: "bash",
        command: "node --test packages/core/dist/index.test.js",
        status: "pass",
        outputText: "ok 1",
      },
    ];

    const receipts = extractToolTransitionReceipts(events, {
      harnessId: "dsh",
      sessionId: "sess-1",
    });

    assert.equal(receipts.length, 2);

    const resolved = receipts[0]!;
    assert.equal(resolved.outcome, "resolved");
    assert.equal(resolved.seq, 12);
    assert.equal(resolved.targetPath, "packages/core/src/harvester/adapters/common.ts");
    assert.equal(resolved.provenanceUri, "dsh://session/sess-1#seq=12");
    assert.match(resolved.errorExcerpt, /TypeError: Cannot read properties of undefined/u);
    assert.doesNotMatch(resolved.errorExcerpt, /ok line 0 passing stdout/u);
    assert.ok(resolved.errorExcerpt.length <= TOOL_TRANSITION_EXCERPT_MAX_CHARS);
    assert.ok(resolved.recoveryExcerpt.length <= TOOL_TRANSITION_EXCERPT_MAX_CHARS);

    const mitigated = receipts[1]!;
    assert.equal(mitigated.outcome, "mitigated");
    assert.equal(mitigated.seq, 22);
    assert.equal(mitigated.provenanceUri, "dsh://session/sess-1#seq=22");
    assert.match(mitigated.errorExcerpt, /TS2304/u);
  });

  it("caps emitted receipts at MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE (24)", () => {
    const events: ToolExecutionEvent[] = [];
    for (let i = 0; i < 30; i += 1) {
      const base = i * 3;
      events.push(
        {
          seq: base,
          toolName: "bash",
          command: `pnpm test suite-${i}`,
          status: "fail",
          outputText: `AssertionError: suite-${i} expected true to be false`,
        },
        {
          seq: base + 1,
          toolName: "bash",
          command: `pnpm test suite-${i}`,
          status: "pass",
          outputText: "ok",
        },
      );
    }

    const receipts = extractToolTransitionReceipts(events, {
      harnessId: "dsh",
      sessionId: "sess-cap",
    });
    assert.equal(receipts.length, MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE);
  });
});

describe("multi-harness adapter ToolTransitionReceipt extraction (WOS-205)", () => {
  it("extracts receipts from DSH native source and DSH transcript adapter", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "wikiwiz-wos205-dsh-"));
    try {
      const sessionId = "dsh-sess-1";
      const sessionDir = path.join(tmp, "sessions", encodeDshProjectKey(WORKSPACE), sessionId);
      await fs.mkdir(sessionDir, { recursive: true });
      const lines = [
        { type: "session", version: 4, id: sessionId, createdAt: 1_700_000_000_000, cwd: WORKSPACE, origin: "user" },
        { type: "tool/call", seq: 1, time: 1_700_000_001_000, data: { callId: "c1", name: "bash", arguments: JSON.stringify({ command: "pnpm test" }) } },
        { type: "tool/result", seq: 2, time: 1_700_000_002_000, data: { message: { role: "tool", source: { kind: "tool", callId: "c1" }, isError: true, content: [{ type: "text", text: "SQLITE_BUSY: database is locked" }] } } },
        { type: "tool/call", seq: 3, time: 1_700_000_003_000, data: { callId: "c2", name: "edit_file", arguments: JSON.stringify({ file_path: `${WORKSPACE}/packages/core/src/db.ts` }) } },
        { type: "tool/result", seq: 4, time: 1_700_000_004_000, data: { message: { role: "tool", source: { kind: "tool", callId: "c2" }, isError: false, content: [{ type: "text", text: "edited" }] } } },
        { type: "tool/call", seq: 5, time: 1_700_000_005_000, data: { callId: "c3", name: "bash", arguments: JSON.stringify({ command: "pnpm test" }) } },
        { type: "tool/result", seq: 6, time: 1_700_000_006_000, data: { message: { role: "tool", source: { kind: "tool", callId: "c3" }, isError: false, content: [{ type: "text", text: "all tests passed" }] } } },
      ];
      const zstdBuf = zlib.zstdCompressSync(Buffer.from(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8"));
      const artifactPath = path.join(sessionDir, "session.v4.jsonl.zstd");
      await fs.writeFile(artifactPath, zstdBuf);

      const source = new DshSessionTrajectorySource();
      const summaries = await source.scanTrajectories({
        workspaceRoot: WORKSPACE,
        dshHomeDir: tmp,
        includeIdleAndArchived: true,
      });
      assert.equal(summaries.length, 1);
      assert.equal(summaries[0]!.toolTransitionReceipts?.length, 1);
      assert.equal(summaries[0]!.toolTransitionReceipts![0]!.outcome, "resolved");
      assert.equal(summaries[0]!.toolTransitionReceipts![0]!.provenanceUri, `dsh://session/${sessionId}#seq=6`);

      const adapter = new DshSessionTranscriptAdapter({ source });
      const slice = await adapter.readIncrementalSlice(artifactFor("dsh", sessionId, artifactPath), -1);
      assert.equal(slice.toolTransitionReceipts?.length, 1);
      assert.match(slice.toolTransitionReceipts![0]!.errorExcerpt, /SQLITE_BUSY/u);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("extracts receipts from Antigravity, Claude Code, Codex, and Cursor adapters and forwards through summaryFromIncrementalSlice", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "wikiwiz-wos205-adapters-"));
    try {
      // 1. Antigravity
      const agyPath = path.join(tmp, "agy.jsonl");
      await fs.writeFile(
        agyPath,
        [
          { step_index: 0, source: "USER_EXPLICIT", type: "USER_MESSAGE", content: `Fix ${WORKSPACE}/packages/core/src/a.ts` },
          { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", content: "", tool_calls: [{ name: "run_command", args: { CommandLine: "pnpm test" } }] },
          { step_index: 2, source: "MODEL", type: "GENERIC", content: "Command exited with code 1\nAssertionError: mismatch in a.ts" },
          { step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", content: "", tool_calls: [{ name: "edit_file", args: { Path: `${WORKSPACE}/packages/core/src/a.ts` } }] },
          { step_index: 4, source: "MODEL", type: "PLANNER_RESPONSE", content: "", tool_calls: [{ name: "run_command", args: { CommandLine: "pnpm test" } }] },
          { step_index: 5, source: "MODEL", type: "GENERIC", content: "Command exited with code 0\npass 10" },
        ]
          .map((r) => JSON.stringify(r))
          .join("\n"),
      );
      const agySlice = await new AntigravityTranscriptAdapter().readIncrementalSlice(
        artifactFor("antigravity", "agy-1", agyPath),
        -1,
      );
      assert.equal(agySlice.toolTransitionReceipts?.length, 1);
      assert.equal(agySlice.toolTransitionReceipts![0]!.provenanceUri, "antigravity://session/agy-1#seq=5");

      // 2. Claude Code
      const ccPath = path.join(tmp, "cc.jsonl");
      await fs.writeFile(
        ccPath,
        [
          { type: "user", cwd: WORKSPACE, sessionId: "cc-1", message: { role: "user", content: "Run tests" } },
          { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "pnpm test" } }] } },
          { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "u1", is_error: true, content: "Cannot find module './missing.js'" }] } },
          { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "u2", name: "Edit", input: { file_path: `${WORKSPACE}/packages/core/src/missing.ts` } }] } },
          { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "u2", is_error: false, content: "Updated" }] } },
          { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "u3", name: "Bash", input: { command: "pnpm test" } }] } },
          { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "u3", is_error: false, content: "PASS" }] } },
        ]
          .map((r) => JSON.stringify(r))
          .join("\n"),
      );
      const ccSlice = await new ClaudeCodeTranscriptAdapter().readIncrementalSlice(
        artifactFor("claude-code", "cc-1", ccPath),
        -1,
      );
      assert.equal(ccSlice.toolTransitionReceipts?.length, 1);
      assert.equal(ccSlice.toolTransitionReceipts![0]!.provenanceUri, "claude-code://session/cc-1#seq=6");

      // 3. Codex
      const codexPath = path.join(tmp, "codex.jsonl");
      await fs.writeFile(
        codexPath,
        [
          { type: "session_meta", payload: { cwd: WORKSPACE, session_id: "cx-1" } },
          { type: "response_item", ordinal: 1, payload: { type: "function_call", call_id: "fc1", name: "local_shell_call", action: { command: ["pnpm", "test"] } } },
          { type: "response_item", ordinal: 2, payload: { type: "function_call_output", call_id: "fc1", output: JSON.stringify({ exit_code: 1, output: "ReferenceError: foo is not defined" }) } },
          { type: "response_item", ordinal: 3, payload: { type: "function_call", call_id: "fc2", name: "local_shell_call", action: { command: ["pnpm", "test"] } } },
          { type: "response_item", ordinal: 4, payload: { type: "function_call_output", call_id: "fc2", output: JSON.stringify({ exit_code: 0, output: "ok" }) } },
        ]
          .map((r) => JSON.stringify(r))
          .join("\n"),
      );
      const codexSlice = await new CodexTranscriptAdapter().readIncrementalSlice(
        artifactFor("codex", "cx-1", codexPath),
        -1,
      );
      assert.equal(codexSlice.toolTransitionReceipts?.length, 1);
      assert.equal(codexSlice.toolTransitionReceipts![0]!.provenanceUri, "codex://session/cx-1#seq=4");

      // 4. Cursor
      const cursorPath = path.join(tmp, "cursor.jsonl");
      await fs.writeFile(
        cursorPath,
        [
          { role: "user", cwd: WORKSPACE, sessionId: "cur-1", content: "Fix failing build" },
          { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Shell", input: { command: "tsc -b" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "error TS2322: Type 'string' is not assignable to type 'number'." }] },
          { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "Shell", input: { command: "tsc -b" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", is_error: false, content: "build succeeded" }] },
        ]
          .map((r) => JSON.stringify(r))
          .join("\n"),
      );
      const cursorArtifact = artifactFor("cursor", "cur-1", cursorPath);
      const cursorSlice = await new CursorTranscriptAdapter().readIncrementalSlice(cursorArtifact, -1);
      assert.equal(cursorSlice.toolTransitionReceipts?.length, 1);
      assert.equal(cursorSlice.toolTransitionReceipts![0]!.provenanceUri, "cursor://session/cur-1#seq=4");

      // Composite summary forwarding
      const summary = summaryFromIncrementalSlice(cursorArtifact, cursorSlice);
      assert.equal(summary.toolTransitionReceipts?.length, 1);
      assert.equal(summary.toolTransitionReceipts![0]!.provenanceUri, "cursor://session/cur-1#seq=4");
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
