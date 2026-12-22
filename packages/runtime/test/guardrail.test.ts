/**
 * Cross-harness guardrail engine tests (`D008`, `D009`, `D012`, `D013`).
 *
 * Covers the SQLite-backed `SessionGuardrailLedger`, the host-neutral
 * `evaluatePreToolGuardrail` decision, and payload normalization for every supported harness
 * envelope (DSH, Claude Code, Cursor, Codex, Antigravity, MCP hosts).
 */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import type { NormalizedPreToolCall } from "../src/index.js";
import {
  SessionGuardrailLedger,
  WorkspaceGuardrailIndex,
  createWorkspaceSessionCoverageStore,
  evaluatePreToolGuardrail,
  normalizeExternalPreToolPayload,
  sessionKeyForContext,
  sessionKeyForSessionId,
} from "../src/index.js";
import { makeTempRoot, seedVault } from "./support/vault-fixture.js";

const SESSION = "session-under-test";
/** Ledger methods take an opaque session *key*, which a harness derives from its session id. */
const KEY = `session:${SESSION}`;

function fileMutation(
  workspacePath: string,
  filePath: string,
  overrides: Partial<NormalizedPreToolCall> = {},
): NormalizedPreToolCall {
  return {
    harness: "dsh",
    sessionId: SESSION,
    toolName: "edit",
    category: "file-mutation",
    workspacePath,
    targetPaths: [filePath],
    gitAction: null,
    arguments: { file_path: filePath },
    ...overrides,
  };
}

test("session keys are stable and collapse a missing identity", () => {
  assert.equal(sessionKeyForSessionId("abc"), "session:abc");
  assert.equal(sessionKeyForSessionId("  abc  "), "session:abc");
  assert.equal(sessionKeyForSessionId(undefined), "session:anonymous");
  assert.equal(sessionKeyForSessionId(""), "session:anonymous");
  assert.equal(sessionKeyForContext({ sessionId: "abc" }), "session:abc");
  assert.equal(sessionKeyForContext({}), "session:anonymous");
});

test("normalizeExternalPreToolPayload understands every supported harness envelope", () => {
  // DSH: `{ name, arguments }` with object arguments.
  const dsh = normalizeExternalPreToolPayload(
    { name: "write", arguments: { file_path: "packages/runtime/src/index.ts" } },
    { sessionId: "dsh-1", workspacePath: "/ws" },
  );
  assert.ok(dsh !== null);
  assert.equal(dsh.toolName, "write");
  assert.equal(dsh.category, "file-mutation");
  assert.deepEqual(dsh.targetPaths, ["packages/runtime/src/index.ts"]);
  assert.equal(dsh.sessionId, "dsh-1");
  assert.equal(dsh.workspacePath, "/ws");

  // DSH: arguments delivered as a JSON string.
  const dshJson = normalizeExternalPreToolPayload(
    { name: "bash", arguments: JSON.stringify({ command: "git commit -m wip" }) },
    { sessionId: "dsh-2" },
  );
  assert.ok(dshJson !== null);
  assert.equal(dshJson.category, "shell-command");
  assert.equal(dshJson.gitAction, "git commit");

  // Claude Code: snake_case hook envelope.
  const claude = normalizeExternalPreToolPayload({
    hook_event_name: "PreToolUse",
    session_id: "cc-1",
    tool_name: "Edit",
    tool_input: { file_path: "src/app.ts" },
    cwd: "/repo",
  });
  assert.ok(claude !== null);
  assert.equal(claude.harness, "claude-code");
  assert.equal(claude.category, "file-mutation");
  assert.equal(claude.sessionId, "cc-1");
  assert.equal(claude.cwd, "/repo");
  assert.equal(claude.workspacePath, undefined);

  // Cursor/Codex `MultiEdit`: every edited file must be a target path.
  const multi = normalizeExternalPreToolPayload({
    tool_name: "MultiEdit",
    tool_input: {
      edits: [
        { file_path: "a/one.ts", old_string: "x", new_string: "y" },
        { file_path: "b/two.ts", old_string: "x", new_string: "y" },
      ],
    },
    session_id: "cc-2",
  });
  assert.ok(multi !== null);
  assert.deepEqual(multi.targetPaths, ["a/one.ts", "b/two.ts"]);

  // Antigravity: camelCase envelope.
  const antigravity = normalizeExternalPreToolPayload({
    toolName: "RunCommand",
    arguments: { command: "npm test" },
  });
  assert.ok(antigravity !== null);
  assert.equal(antigravity.category, "shell-command");
  assert.equal(antigravity.toolName, "RunCommand");

  // Antigravity 2.0: protojson `toolCall` envelope (`write_file` / `edit_file` / `run_command` / `call_mcp_tool`).
  const agyWrite = normalizeExternalPreToolPayload({
    hookEventName: "PreToolUse",
    conversationId: "agy-conv-1",
    workspacePaths: ["/repo-agy"],
    cwd: "/repo-agy/packages/mcp",
    stepIdx: 4,
    toolCall: {
      id: "toolu_01",
      name: "write_file",
      args: { Path: "src/server.ts" },
    },
  });
  assert.ok(agyWrite !== null);
  assert.equal(agyWrite.harness, "antigravity");
  assert.equal(agyWrite.sessionId, "agy-conv-1");
  assert.equal(agyWrite.workspacePath, "/repo-agy");
  assert.equal(agyWrite.cwd, "/repo-agy/packages/mcp");
  assert.equal(agyWrite.toolName, "write_file");
  assert.equal(agyWrite.category, "file-mutation");
  assert.deepEqual(agyWrite.targetPaths, ["src/server.ts"]);

  const agyCmd = normalizeExternalPreToolPayload({
    hookEventName: "PreToolUse",
    conversationId: "agy-conv-1",
    toolCall: {
      id: "toolu_02",
      name: "run_command",
      args: { CommandLine: "git commit -m 'ship mcp app'" },
    },
  });
  assert.ok(agyCmd !== null);
  assert.equal(agyCmd.harness, "antigravity");
  assert.equal(agyCmd.category, "shell-command");
  assert.equal(agyCmd.gitAction, "git commit");

  const agyMcpIssue = normalizeExternalPreToolPayload({
    hookEventName: "PreToolUse",
    conversationId: "agy-conv-1",
    toolCall: {
      id: "toolu_03",
      name: "call_mcp_tool",
      args: {
        ServerName: "linear",
        ToolName: "save_issue",
        ToolArgs: { team: "WizOS", title: "[Triage] Found defect" },
      },
    },
  });
  assert.ok(agyMcpIssue !== null);
  assert.equal(agyMcpIssue.toolName, "mcp__linear__save_issue");
  assert.equal(agyMcpIssue.category, "tracker-issue-create");

  // Antigravity 2.0 `call_mcp_tool` passes `Arguments` (capital A); updating an existing issue is not a create.
  const agyMcpUpdate = normalizeExternalPreToolPayload({
    hookEventName: "PreToolUse",
    conversationId: "agy-conv-1",
    toolCall: {
      id: "toolu_04",
      name: "call_mcp_tool",
      args: {
        ServerName: "linear",
        ToolName: "save_issue",
        Arguments: { id: "WOS-96", state: "Done" },
      },
    },
  });
  assert.ok(agyMcpUpdate !== null);
  assert.equal(agyMcpUpdate.toolName, "mcp__linear__save_issue");
  assert.equal(agyMcpUpdate.category, "other");

  // MCP host: nested `{ tool: { name, arguments } }`, tracker issue creation.
  const mcp = normalizeExternalPreToolPayload({
    tool: { name: "mcp__linear__save_issue", arguments: { title: "New issue" } },
    session_id: "mcp-1",
  });
  assert.ok(mcp !== null);
  assert.equal(mcp.category, "tracker-issue-create");

  // Tracking an existing issue is not a creation call.
  const mcpUpdate = normalizeExternalPreToolPayload({
    tool: { name: "mcp__linear__save_issue", arguments: { id: "WOS-1" } },
  });
  assert.ok(mcpUpdate !== null);
  assert.equal(mcpUpdate.category, "other");

  // Unrecognizable payloads are reported honestly instead of guessed.
  assert.equal(normalizeExternalPreToolPayload(null), null);
  assert.equal(normalizeExternalPreToolPayload("nope"), null);
  assert.equal(normalizeExternalPreToolPayload({}), null);
  assert.equal(normalizeExternalPreToolPayload({ arguments: {} }), null);
});

test("normalization prefers an explicit harness and session override", () => {
  const call = normalizeExternalPreToolPayload(
    { name: "edit", arguments: { file_path: "a.ts" } },
    { harness: "cursor", sessionId: "forced", workspacePath: "/forced" },
  );
  assert.ok(call !== null);
  assert.equal(call.harness, "cursor");
  assert.equal(call.sessionId, "forced");
  assert.equal(call.workspacePath, "/forced");
});

test("an ungoverned file mutation passes with zero friction", (t) => {
  const vault = seedVault(t, { nodes: [{ id: "D001-guard", title: "Guard" }] });
  const ledger = new SessionGuardrailLedger();
  const decision = evaluatePreToolGuardrail(fileMutation(vault.dir, "docs/readme.md"), { ledger });
  assert.equal(decision.kind, "allow");
  if (decision.kind === "allow") {
    assert.equal(decision.workspaceId, "fixture-ws");
    assert.equal(decision.failOpenReason, undefined);
  }
});

test("a landmine-governed path denies exactly once, then passes after wikiwiz_check", (t) => {
  const vault = seedVault(t, {
    workspaceId: "guarded",
    nodes: [
      {
        id: "landmine-sqlite-null-prototype",
        title: "SQLite rows are null-prototype",
        type: "landmine",
        body: "Spread rows into a plain object before deep-equality assertions.",
        scopes: ["path:packages/runtime/**"],
      },
    ],
  });
  const ledger = new SessionGuardrailLedger();
  const target = "packages/runtime/src/storage.ts";

  const denied = evaluatePreToolGuardrail(fileMutation(vault.dir, target), { ledger });
  assert.equal(denied.kind, "deny");
  if (denied.kind !== "deny") {
    return;
  }
  assert.equal(denied.code, "WIKIWIZ_CHECK_REQUIRED");
  assert.equal(denied.trigger, "file-mutation");
  assert.deepEqual(denied.uncheckedPaths, [target]);
  assert.deepEqual(denied.guardrails.map((guardrail) => guardrail.nodeId), [
    "landmine-sqlite-null-prototype",
  ]);
  assert.match(denied.reason, /wikiwiz_check/u);
  assert.equal(denied.workspaceId, "guarded");

  // The exact same call still denies until the check actually runs.
  assert.equal(evaluatePreToolGuardrail(fileMutation(vault.dir, target), { ledger }).kind, "deny");

  ledger.recordCheck(KEY, { paths: [target], workspacePath: vault.dir });
  const allowed = evaluatePreToolGuardrail(fileMutation(vault.dir, target), { ledger });
  assert.equal(allowed.kind, "allow");
  // The allowed mutation is now recorded as a pending post-edit verification.
  assert.deepEqual(
    ledger.pendingGovernedEdits(KEY).map((edit) => edit.path),
    [target],
  );
});

test("a wikiwiz_check of a guarded directory covers its descendants", (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "landmine-runtime-barrel",
        title: "Barrel rule",
        type: "landmine",
        scopes: ["path:packages/runtime/**"],
      },
    ],
  });
  const ledger = new SessionGuardrailLedger();
  ledger.recordCheck(KEY, { paths: ["packages/runtime"], workspacePath: vault.dir });
  const decision = evaluatePreToolGuardrail(
    fileMutation(vault.dir, "packages/runtime/src/tools/index.ts"),
    { ledger },
  );
  assert.equal(decision.kind, "allow");
});

test("a governed git commit is denied while a post-edit check is outstanding", (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "landmine-git-gate",
        title: "Git gate",
        type: "landmine",
        scopes: ["path:packages/runtime/**"],
      },
    ],
  });
  const ledger = new SessionGuardrailLedger();
  const target = "packages/runtime/src/index.ts";

  // Nothing pending yet: a commit passes.
  const cleanCommit: NormalizedPreToolCall = {
    harness: "dsh",
    sessionId: SESSION,
    toolName: "bash",
    category: "shell-command",
    workspacePath: vault.dir,
    targetPaths: [],
    command: "git commit -m wip",
    gitAction: "git commit",
    arguments: { command: "git commit -m wip" },
  };
  assert.equal(evaluatePreToolGuardrail(cleanCommit, { ledger }).kind, "allow");

  // Cover the guardrail, mutate, then the commit is blocked until a post-edit check runs.
  ledger.recordCheck(KEY, { paths: [target], workspacePath: vault.dir });
  assert.equal(evaluatePreToolGuardrail(fileMutation(vault.dir, target), { ledger }).kind, "allow");

  const blocked = evaluatePreToolGuardrail(cleanCommit, { ledger });
  assert.equal(blocked.kind, "deny");
  if (blocked.kind !== "deny") {
    return;
  }
  assert.equal(blocked.code, "WIKIWIZ_POST_EDIT_CHECK_REQUIRED");
  assert.equal(blocked.trigger, "git-operation");
  assert.deepEqual(blocked.uncheckedPaths, [target]);

  // The post-edit check unlocks it.
  ledger.recordCheck(KEY, { paths: [target], workspacePath: vault.dir });
  assert.equal(evaluatePreToolGuardrail(cleanCommit, { ledger }).kind, "allow");

  // A push/PR also counts as a guarded git action; a plain status read does not.
  assert.equal(
    evaluatePreToolGuardrail(
      { ...cleanCommit, command: "git status", gitAction: null },
      { ledger },
    ).kind,
    "allow",
  );
  assert.equal(
    evaluatePreToolGuardrail(
      { ...cleanCommit, command: "gh pr create -f", gitAction: "gh pr create" },
      { ledger },
    ).kind,
    "allow",
  );
});

test("the Two-Horizon tracker gate denies at most once per session (D009)", (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "arch-federated-context-and-execution-seam",
        title: "Two-Horizon seam",
        type: "architecture",
        scopes: ["domain:wizos"],
      },
      {
        id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
        title: "D009",
        type: "decision",
        scopes: ["domain:wizos"],
      },
    ],
  });
  const ledger = new SessionGuardrailLedger();
  const createIssue: NormalizedPreToolCall = {
    harness: "claude-code",
    sessionId: SESSION,
    toolName: "mcp__linear__save_issue",
    category: "tracker-issue-create",
    workspacePath: vault.dir,
    targetPaths: [],
    gitAction: null,
    arguments: { title: "Brand new ticket" },
  };

  const denied = evaluatePreToolGuardrail(createIssue, { ledger });
  assert.equal(denied.kind, "deny");
  if (denied.kind !== "deny") {
    return;
  }
  assert.equal(denied.code, "WIKIWIZ_TWO_HORIZON_READ_REQUIRED");
  assert.equal(denied.trigger, "two-horizon-tracker");
  assert.match(denied.reason, /Two-Horizon/u);

  // Once per session only: the retry passes even before the read lands.
  assert.equal(evaluatePreToolGuardrail(createIssue, { ledger }).kind, "allow");
  // A different session gets its own single prompt.
  assert.equal(
    evaluatePreToolGuardrail({ ...createIssue, sessionId: "other" }, { ledger }).kind,
    "deny",
  );
});

test("a vault without the Two-Horizon seam never gates tracker creation", (t) => {
  const vault = seedVault(t, { nodes: [{ id: "D001-plain", title: "Plain" }] });
  const ledger = new SessionGuardrailLedger();
  const decision = evaluatePreToolGuardrail(
    {
      harness: "dsh",
      sessionId: SESSION,
      toolName: "mcp__linear__save_issue",
      category: "tracker-issue-create",
      workspacePath: vault.dir,
      targetPaths: [],
      gitAction: null,
      arguments: { title: "Ticket" },
    },
    { ledger },
  );
  assert.equal(decision.kind, "allow");
});

test("infrastructure problems fail open with an explicit reason (pre_tool_hook_fail_open)", (t) => {
  const vault = seedVault(t, { nodes: [{ id: "D001-open", title: "Open" }] });
  const ledger = new SessionGuardrailLedger();

  const noWorkspace = evaluatePreToolGuardrail(
    { ...fileMutation(vault.dir, "packages/runtime/src/a.ts"), workspacePath: undefined },
    { ledger },
  );
  assert.equal(noWorkspace.kind, "allow");
  if (noWorkspace.kind === "allow") {
    assert.match(noWorkspace.failOpenReason ?? "", /no workspace/u);
  }

  const bare = makeTempRoot(t, "wos87-non-vault-");
  const nonVault = evaluatePreToolGuardrail(
    { ...fileMutation(bare, "packages/runtime/src/a.ts"), workspacePath: bare },
    { ledger },
  );
  assert.equal(nonVault.kind, "allow");
  if (nonVault.kind === "allow") {
    assert.match(nonVault.failOpenReason ?? "", /not an initialized WikiWiz vault/u);
  }

  // A non-mutation, non-git, non-tracker call short-circuits to allow.
  assert.equal(
    evaluatePreToolGuardrail(
      {
        harness: "dsh",
        sessionId: SESSION,
        toolName: "read",
        category: "other",
        workspacePath: vault.dir,
        targetPaths: [],
        gitAction: null,
        arguments: {},
      },
      { ledger },
    ).kind,
    "allow",
  );
});

test("the ledger round-trips coverage through .wikiwiz/telemetry.sqlite (D012)", (t) => {
  const vault = seedVault(t, {
    workspaceId: "durable",
    nodes: [
      {
        id: "landmine-durable",
        title: "Durable landmine",
        type: "landmine",
        scopes: ["path:packages/runtime/**"],
      },
    ],
  });
  const target = "packages/runtime/src/durable.ts";

  const firstStore = createWorkspaceSessionCoverageStore(vault.dir);
  try {
    const firstLedger = new SessionGuardrailLedger({ coverageStore: firstStore });
    // `wikiwiz_check` covered the path, then a governed edit is left pending.
    firstLedger.recordCheck(KEY, { paths: [target], workspacePath: vault.dir });
    firstLedger.markTwoHorizonPrompted(KEY);
    assert.equal(
      firstLedger.isNodeCovered(KEY, {
        id: "landmine-durable",
        scopes: ["path:packages/runtime/**"],
      }),
      true,
    );
    assert.equal(
      evaluatePreToolGuardrail(fileMutation(vault.dir, target), { ledger: firstLedger }).kind,
      "allow",
    );
  } finally {
    firstStore.close();
  }

  // A brand-new ledger (a restarted host) recovers the coverage from SQLite, with no event replay.
  const secondStore = createWorkspaceSessionCoverageStore(vault.dir);
  try {
    const secondLedger = new SessionGuardrailLedger({ coverageStore: secondStore });
    assert.equal(secondLedger.hasSession(KEY), true);
    assert.equal(
      secondLedger.isNodeCovered(KEY, {
        id: "landmine-durable",
        scopes: ["path:packages/runtime/**"],
      }),
      true,
    );
    assert.equal(secondLedger.hasPromptedTwoHorizon(KEY), true);
    assert.deepEqual(
      secondLedger.pendingGovernedEdits(KEY).map((edit) => edit.path),
      [target],
    );
    assert.equal(
      evaluatePreToolGuardrail(fileMutation(vault.dir, target), { ledger: secondLedger }).kind,
      "allow",
    );
  } finally {
    secondStore.close();
  }
});

test("event replay back-fills coverage for a session with no persisted row", (t) => {
  const vault = seedVault(t, {
    workspaceId: "replay",
    nodes: [
      {
        id: "landmine-replay",
        title: "Replay landmine",
        type: "landmine",
        scopes: ["path:packages/runtime/**"],
      },
    ],
  });
  const ledger = new SessionGuardrailLedger();
  const summary = ledger.hydrateFromEvents(KEY, [
    {
      type: "tool/call",
      seq: 1,
      data: {
        callId: "call-1",
        name: "wikiwiz_check",
        arguments: JSON.stringify({ paths: ["packages/runtime/src/replay.ts"] }),
      },
    },
    { type: "tool/result", seq: 2, data: { message: { toolCallId: "call-1", isError: false } } },
  ]);
  assert.equal(summary.alreadyHydrated, false);
  assert.equal(summary.scannedEvents, 2);
  assert.equal(summary.replayedInspections, 1);
  assert.equal(
    ledger.isNodeCovered(KEY, {
      id: "landmine-replay",
      scopes: ["path:packages/runtime/**"],
    }),
    true,
  );

  // A failed tool result must never unlock coverage.
  const otherLedger = new SessionGuardrailLedger();
  const failed = otherLedger.hydrateFromEvents("second", [
    { type: "tool/call", seq: 1, data: { callId: "c2", name: "wikiwiz_check", arguments: { paths: [path.join(vault.dir, "packages/runtime/x.ts")] } } },
    { type: "tool/result", seq: 2, data: { message: { toolCallId: "c2", isError: true } } },
  ]);
  assert.equal(failed.replayedInspections, 0);

  // Hydration runs at most once per session key.
  assert.equal(ledger.hydrateFromEvents(KEY, []).alreadyHydrated, true);
});

test("live session events feed the ledger without a persisted row", (t) => {
  const vault = seedVault(t, {
    workspaceId: "live",
    nodes: [
      {
        id: "landmine-live",
        title: "Live landmine",
        type: "landmine",
        scopes: ["path:packages/runtime/**"],
      },
    ],
  });
  const ledger = new SessionGuardrailLedger();
  ledger.observeSessionEvent(KEY, {
    type: "tool/call",
    seq: 1,
    data: { callId: "live-1", name: "node_read", arguments: { node_id: "landmine-live" } },
  });
  ledger.observeSessionEvent(KEY, {
    type: "tool/result",
    seq: 2,
    data: { message: { toolCallId: "live-1", isError: false } },
  });
  assert.equal(ledger.isNodeCovered(KEY, { id: "landmine-live", scopes: [] }), true);
  assert.equal(
    evaluatePreToolGuardrail(fileMutation(vault.dir, "packages/runtime/src/live.ts"), { ledger })
      .kind,
    "allow",
  );
});

test("the guardrail index caches per workspace and can be cleared", (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "landmine-cached",
        title: "Cached landmine",
        type: "landmine",
        scopes: ["path:packages/runtime/**"],
      },
    ],
  });
  const index = new WorkspaceGuardrailIndex({ guardrailCacheTtlMs: 60_000 });
  assert.equal(
    index.guardrailsForPath(vault.dir, "packages/runtime/src/a.ts").length,
    1,
  );
  // A second read inside the TTL window is served from cache and stays identical.
  assert.equal(
    index.guardrailsForPath(vault.dir, "packages/runtime/src/b.ts").length,
    1,
  );
  index.clear();
  assert.equal(index.guardrailsForPath(vault.dir, "docs/a.md").length, 0);
  // A non-vault root degrades to "nothing governs this path".
  const bare = makeTempRoot(t, "wos87-index-bare-");
  assert.deepEqual(index.guardrailsForPath(bare, "packages/runtime/src/a.ts"), []);
});

test("WOS-107: Two-Horizon tracker gate matches Linear/GitHub MCP server aliases and eager Antigravity names", (t) => {
  const vault = seedVault(t, {
    workspaceId: "wos107-tracker-aliases",
    nodes: [
      {
        id: "arch-federated-context-and-execution-seam",
        title: "Federated context seam",
        type: "architecture",
        scopes: ["domain:context-management"],
      },
    ],
  });

  // 1. Live Antigravity wraps Linear under `ServerName: "linear_linear"` -> `mcp__linear_linear__save_issue`.
  const agyWrapped = normalizeExternalPreToolPayload({
    hookEventName: "PreToolUse",
    conversationId: "conv-wos107-1",
    workspacePaths: [vault.dir],
    cwd: vault.dir,
    toolCall: {
      id: "tc-1",
      name: "call_mcp_tool",
      args: {
        ServerName: "linear_linear",
        ToolName: "save_issue",
        Arguments: { team: "WizOS", title: "New ticket" },
      },
    },
  });
  assert.ok(agyWrapped !== null);
  assert.equal(agyWrapped.toolName, "mcp__linear_linear__save_issue");
  assert.equal(agyWrapped.category, "tracker-issue-create");

  // Updates (carrying `id`) must still pass without triggering the gate.
  const agyUpdate = normalizeExternalPreToolPayload({
    hookEventName: "PreToolUse",
    conversationId: "conv-wos107-1",
    workspacePaths: [vault.dir],
    cwd: vault.dir,
    toolCall: {
      id: "tc-2",
      name: "call_mcp_tool",
      args: {
        ServerName: "linear_linear",
        ToolName: "save_issue",
        Arguments: { id: "WOS-107", state: "Done" },
      },
    },
  });
  assert.equal(agyUpdate?.category, "other");

  // 2. Eager single-underscore Antigravity naming and custom MCP server aliases match too.
  for (const [toolName, args] of [
    ["mcp_linear_linear_save_issue", { team: "WizOS", title: "Eager Linear create" }],
    ["mcp__linear-server__save_issue", { team: "WizOS", title: "Aliased Linear create" }],
    ["mcp__github-enterprise__issue_write", { method: "create", title: "Enterprise GH issue" }],
    ["mcp_github_github_issue_write", { method: "create", title: "Eager GH issue" }],
  ] as const) {
    const normalized = normalizeExternalPreToolPayload({
      tool_name: toolName,
      tool_input: args,
      session_id: "sess-alias",
      cwd: vault.dir,
    });
    assert.equal(
      normalized?.category,
      "tracker-issue-create",
      `expected ${toolName} to classify as tracker-issue-create`,
    );
  }

  // Unrelated servers and non-create GitHub writes must never false-positive.
  for (const [toolName, args] of [
    ["mcp__notion__save_issue", { title: "Not Linear" }],
    ["save_issue", { title: "Bare non-MCP tool" }],
    ["mcp__github-enterprise__issue_write", { method: "update", issue_number: 5 }],
  ] as const) {
    const normalized = normalizeExternalPreToolPayload({
      tool_name: toolName,
      tool_input: args,
      session_id: "sess-alias",
      cwd: vault.dir,
    });
    assert.equal(normalized?.category, "other", `expected ${toolName} to stay "other"`);
  }

  // 3. Evaluating the Antigravity `linear_linear` call denies once and includes `workspace_path`.
  const ledger = new SessionGuardrailLedger();
  const decision = evaluatePreToolGuardrail(agyWrapped, { ledger });
  assert.equal(decision.kind, "deny");
  assert.equal(decision.code, "WIKIWIZ_TWO_HORIZON_READ_REQUIRED");
  assert.ok(decision.reason?.includes(`workspace_path: "${vault.dir}"`));
  assert.equal(decision.reason?.includes("{"), false, "WOS-56: denial prose must not embed JSON");
});

test("WOS-107: external-harness PreToolUse denials include workspace_path while DSH denials omit it", (t) => {
  const vault = seedVault(t, {
    workspaceId: "wos107-denial-workspace-path",
    nodes: [
      {
        id: "landmine-wos107-src",
        title: "Guard src",
        type: "landmine",
        scopes: ["path:src/**"],
      },
    ],
  });

  const dshDecision = evaluatePreToolGuardrail(fileMutation(vault.dir, "src/a.ts"), {
    ledger: new SessionGuardrailLedger(),
  });
  assert.equal(dshDecision.kind, "deny");
  assert.equal(dshDecision.reason?.includes("workspace_path:"), false);

  const agyLedger = new SessionGuardrailLedger();
  const agyDecision = evaluatePreToolGuardrail(
    {
      ...fileMutation(vault.dir, "src/a.ts"),
      harness: "antigravity",
      toolName: "edit_file",
    },
    { ledger: agyLedger },
  );
  assert.equal(agyDecision.kind, "deny");
  assert.ok(agyDecision.reason?.includes(`workspace_path: "${vault.dir}"`));
  assert.equal(agyDecision.reason?.includes("{"), false, "WOS-56: no JSON braces in denial prose");

  // Git-operation denial for an external harness also includes `workspace_path`.
  agyLedger.recordCheck(KEY, {
    paths: ["src/a.ts"],
    workspacePath: vault.dir,
  });
  assert.equal(
    evaluatePreToolGuardrail(
      {
        ...fileMutation(vault.dir, "src/a.ts"),
        harness: "antigravity",
        toolName: "edit_file",
      },
      { ledger: agyLedger },
    ).kind,
    "allow",
  );
  const gitDeny = evaluatePreToolGuardrail(
    {
      harness: "antigravity",
      sessionId: SESSION,
      toolName: "run_command",
      category: "shell-command",
      workspacePath: vault.dir,
      targetPaths: [],
      command: "git commit -m 'test'",
      gitAction: "git commit",
      arguments: { CommandLine: "git commit -m 'test'" },
    },
    { ledger: agyLedger },
  );
  assert.equal(gitDeny.kind, "deny");
  assert.ok(gitDeny.reason?.includes(`workspace_path: "${vault.dir}"`));
});

test("WOS-109: normalizeExternalPreToolPayload covers Windsurf, Cline, VS Code Copilot, and AWS Kiro envelopes", () => {
  // Windsurf Cascade `pre_write_code` and `pre_run_command` use `agent_action_name` + `tool_info` + `trajectory_id`.
  const wsWrite = normalizeExternalPreToolPayload({
    agent_action_name: "pre_write_code",
    trajectory_id: "traj_windsurf_1",
    tool_info: { file_path: "/repo/src/app.ts", edits: [{ old_string: "a", new_string: "b" }] },
  });
  assert.equal(wsWrite?.harness, "windsurf");
  assert.equal(wsWrite?.sessionId, "traj_windsurf_1");
  assert.equal(wsWrite?.category, "file-mutation");
  assert.deepEqual(wsWrite?.targetPaths, ["/repo/src/app.ts"]);

  const wsShell = normalizeExternalPreToolPayload({
    agent_action_name: "pre_run_command",
    trajectory_id: "traj_windsurf_1",
    tool_info: { command_line: 'git commit -m "ship"' },
  });
  assert.equal(wsShell?.harness, "windsurf");
  assert.equal(wsShell?.category, "shell-command");
  assert.equal(wsShell?.gitAction, "git commit");

  // Cline supports both `{ tool_call: { name, input } }` and `{ preToolUse: { toolName, parameters } }`.
  const clineEdit = normalizeExternalPreToolPayload({
    clineVersion: "3.36.0",
    taskId: "task-cline-1",
    workspaceRoots: ["/repo"],
    tool_call: { name: "replace_in_file", input: { path: "src/index.ts" } },
  });
  assert.equal(clineEdit?.harness, "cline");
  assert.equal(clineEdit?.sessionId, "task-cline-1");
  assert.equal(clineEdit?.workspacePath, "/repo");
  assert.equal(clineEdit?.category, "file-mutation");
  assert.deepEqual(clineEdit?.targetPaths, ["src/index.ts"]);

  const clineShell = normalizeExternalPreToolPayload({
    taskId: "task-cline-2",
    workspaceRoots: ["/repo"],
    preToolUse: { toolName: "run_commands", parameters: { command: "git push origin main" } },
  });
  assert.equal(clineShell?.harness, "cline");
  assert.equal(clineShell?.category, "shell-command");
  assert.equal(clineShell?.gitAction, "git push");

  // VS Code Copilot & AWS Kiro mutation/shell tools.
  const vscEdit = normalizeExternalPreToolPayload({
    tool_name: "replace_string_in_file",
    tool_input: { filePath: "/repo/src/page.tsx" },
    session_id: "vsc-1",
  });
  assert.equal(vscEdit?.category, "file-mutation");
  assert.deepEqual(vscEdit?.targetPaths, ["/repo/src/page.tsx"]);

  const vscShell = normalizeExternalPreToolPayload({
    tool_name: "run_in_terminal",
    tool_input: { command: "git merge feature" },
  });
  assert.equal(vscShell?.category, "shell-command");
  assert.equal(vscShell?.gitAction, "git merge");

  const kiroEdit = normalizeExternalPreToolPayload({
    tool_name: "fs_write",
    tool_input: { path: "src/handler.ts" },
    cwd: "/repo",
  });
  assert.equal(kiroEdit?.category, "file-mutation");
  assert.deepEqual(kiroEdit?.targetPaths, ["src/handler.ts"]);

  const kiroShell = normalizeExternalPreToolPayload({
    tool_name: "execute_bash",
    tool_input: { command: 'git commit -m "kiro"' },
    cwd: "/repo",
  });
  assert.equal(kiroShell?.category, "shell-command");
  assert.equal(kiroShell?.gitAction, "git commit");
});

test("WOS-177: PreToolUse stays zero-friction on read/discovery/unrelated MCP calls and accepts scope-only wikiwiz_check coverage", (t) => {
  const vault = seedVault(t, {
    workspaceId: "wos177-pretooluse-scope",
    nodes: [
      {
        id: "landmine-wos177-runtime",
        title: "Runtime guardrail",
        type: "landmine",
        scopes: ["path:packages/runtime/**"],
      },
      {
        id: "arch-federated-context-and-execution-seam",
        title: "Two-Horizon seam",
        type: "architecture",
        scopes: ["domain:wizos"],
      },
    ],
  });

  const ledger = new SessionGuardrailLedger();
  // Read-only discovery tools and unrelated MCP servers pass with zero friction (`D008`/`D013`).
  for (const rawPayload of [
    { tool_name: "read_file", tool_input: { Path: "packages/runtime/src/prompts.ts" }, cwd: vault.dir },
    { tool_name: "grep_search", tool_input: { Query: "wikiwiz_check" }, cwd: vault.dir },
    { tool_name: "mcp__cloudflare__docs", tool_input: { query: "workers" }, cwd: vault.dir },
    { tool_name: "mcp__linear__list_issues", tool_input: { team: "WizOS" }, cwd: vault.dir },
  ]) {
    const normalized = normalizeExternalPreToolPayload(rawPayload, {
      sessionId: "wos177-readonly-sess",
      workspacePath: vault.dir,
    });
    assert.ok(normalized !== null);
    assert.equal(normalized.category, "other");
    const decision = evaluatePreToolGuardrail(normalized, { ledger });
    assert.equal(decision.kind, "allow");
  }

  // A pre-proposal scope-only `wikiwiz_check` (no `paths`, only `scopes`) records coverage on the
  // ledger and replays cleanly from session events so subsequent edits in that scope pass once.
  const scopeLedger = new SessionGuardrailLedger();
  const replayed = scopeLedger.hydrateFromEvents("session:scope-only-replay", [
    {
      type: "tool/call",
      seq: 1,
      data: {
        callId: "scope-check-1",
        name: "wikiwiz_check",
        arguments: {
          scopes: ["path:packages/runtime/**"],
          plan_summary: "Pre-proposal audit of runtime contracts",
        },
      },
    },
    {
      type: "tool/result",
      seq: 2,
      data: { message: { toolCallId: "scope-check-1", isError: false } },
    },
  ]);
  assert.equal(replayed.replayedInspections, 1);
  assert.equal(
    evaluatePreToolGuardrail(
      fileMutation(vault.dir, "packages/runtime/src/contracts.ts", {
        sessionId: "scope-only-replay",
      }),
      { ledger: scopeLedger },
    ).kind,
    "allow",
  );
});
