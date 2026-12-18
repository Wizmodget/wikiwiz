/**
 * Shared fixtures and process drivers for the Tier 1 seven-pillar cross-harness conformance suite
 * (`WOS-103`, `D015`, `bet-harness-conformance-and-smoke-protocol`).
 *
 * Every helper here is deliberately black-box: it spawns the **built** CLI
 * (`packages/cli/dist/index.js`) as a child process, pipes the harness's native envelope on stdin,
 * and asserts on the bytes that come back. `./Scripts/verify.sh` builds the workspace before it
 * compiles and runs this suite, so `dist/` is always present.
 *
 * Isolation contract (`landmine-offline-verify-isolate-wikiwiz-home-and-linear-env`):
 * - `HOME` is a disposable temp directory, so `~/.claude`, `~/.codex`, `~/.cursor`, and
 *   `~/.wikiwiz/registry.json` can never be the developer's real ones.
 * - `WIKIWIZ_HOME` points inside that temp `HOME`.
 * - `LINEAR_API_KEY` and every `WIKIWIZ_BYOK_*` variable are deleted, so `harvest`/`distill`
 *   cannot reach the network even on a machine where the operator exported a key.
 * - `WIKIWIZ_WORKSPACE` is blanked so a stray shell export cannot retarget a fixture at the real
 *   repository.
 *
 * The suite makes `0` network calls and needs `0` external API keys.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

/** The compiled CLI entrypoint, resolved from `packages/cli/test/conformance/dist/`. */
export const CLI_PATH = fileURLToPath(new URL("../../../dist/index.js", import.meta.url));

/** Harnesses the `wikiwiz hook` CLI can address (`--harness` accepts exactly these plus `auto`). */
export const HOOK_HARNESSES = ["antigravity", "claude-code", "cursor", "codex"] as const;

export type HookHarness = (typeof HOOK_HARNESSES)[number];

/**
 * Every harness the parity matrix must cover. `dsh` is intentionally **not** a `wikiwiz hook
 * --harness` value: the DSH host runs the guardrail engine in-process through
 * `wikiwiz-dsh-plugin`, so its contract is asserted through the CLI's rejection of the value plus
 * the on-disk plugin bundle (see `pillar-1` and `pillar-5`).
 */
export const SUPPORTED_HARNESSES = ["dsh", ...HOOK_HARNESSES] as const;

/** The four pillars' canonical names, mirrored from `packages/cli/src/commands/doctor.ts`. */
export const CONFORMANCE_PILLAR_NAMES = [
  "Install and wiring",
  "PreToolUse allow/deny matrix",
  "Multi-workspace discovery and switcher",
  "Walled gardens and boundary enforcement",
  "Pull-first tools and live primary-vault overlay",
  "UI surfaces and host chrome parity",
  "Knowledge capture and distillation parity",
] as const;

/** `estimateUtf8Tokens` from `@wikiwiz/runtime` (`ceil(bytes / 4)`), restated to keep the assertion local. */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

/* -------------------------------------------------------------------------------------------- */
/* Vault fixtures                                                                               */
/* -------------------------------------------------------------------------------------------- */

export interface VaultFixture {
  /** Vault root (a disposable Git repository). */
  readonly dir: string;
  /** Disposable `HOME`; `WIKIWIZ_HOME` lives at `<home>/.wikiwiz`. */
  readonly home: string;
  /** `HEAD` of the seed commit, captured before any migration commit. */
  readonly baseSha: string;
}

export interface SeedOptions {
  /** Vault-relative Markdown path -> file contents. */
  readonly nodes?: Readonly<Record<string, string>>;
  /** Vault-relative path -> file contents, for non-`wiki/` scaffolding. */
  readonly files?: Readonly<Record<string, string>>;
  readonly workspaceId?: string;
  readonly workspaceName?: string;
  readonly boundaryMode?: "walled-garden" | "inherits" | "peers";
}

/** Builds a `wizos-core-v1` manifest, optionally pinned to a `D012` boundary mode. */
export function manifestYaml(input: {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly boundaryMode?: "walled-garden" | "inherits" | "peers";
}): string {
  return [
    "schema_version: 0.1.0",
    "workspace:",
    `  id: ${input.workspaceId}`,
    `  name: ${input.workspaceName}`,
    "  role: product-workspace",
    "  nodes_dir: wiki",
    ...(input.boundaryMode === undefined ? [] : [`  boundary_mode: ${input.boundaryMode}`]),
    "storage:",
    "  canonical_ref: refs/heads/main",
    "  derived_index: .wikiwiz/index.sqlite",
    "  staging_store: .wikiwiz/staging.sqlite",
    "  telemetry_store: .wikiwiz/telemetry.sqlite",
    "ontology:",
    "  packs:",
    "    - wizos-core-v1",
    "model_tiers:",
    "  frontier:",
    '    posture: "Architecture"',
    "  economy:",
    '    posture: "Execution"',
    "",
  ].join("\n");
}

/** Renders one canonical Markdown node with the required frontmatter. */
export function nodeMarkdown(input: {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly scopes: readonly string[];
  readonly body: string;
  readonly status?: string;
}): string {
  return [
    "---",
    `id: ${input.id}`,
    `type: ${input.type}`,
    `status: ${input.status ?? "active-truth"}`,
    "owners: [john]",
    "scopes:",
    ...input.scopes.map((scope) => `  - ${scope}`),
    "---",
    "",
    `# ${input.title}`,
    "",
    input.body,
    "",
  ].join("\n");
}

function git(dir: string, argv: readonly string[]): string {
  return execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-103 Conformance",
      "-c",
      "user.email=wos103@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...argv,
    ],
    { encoding: "utf8" },
  );
}

/**
 * Seeds a disposable Git vault plus an isolated `HOME`, then commits the seed so every later
 * `wikiwiz hook stop` can answer "what changed since the session baseline?".
 */
export function seedVault(t: TestContext, options: SeedOptions = {}): VaultFixture {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos103-conformance-")));
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos103-home-")));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".gitignore"),
    [".wikiwiz/*.sqlite", ".wikiwiz/*.sqlite-shm", ".wikiwiz/*.sqlite-wal", ""].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    manifestYaml({
      workspaceId: options.workspaceId ?? "wos103-conformance",
      workspaceName: options.workspaceName ?? "WOS-103 Conformance",
      ...(options.boundaryMode === undefined ? {} : { boundaryMode: options.boundaryMode }),
    }),
    "utf8",
  );

  for (const [relativePath, contents] of Object.entries(options.nodes ?? {})) {
    writeRepoFile(dir, relativePath, contents);
  }
  for (const [relativePath, contents] of Object.entries(options.files ?? {})) {
    writeRepoFile(dir, relativePath, contents);
  }

  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "seed"]);
  const baseSha = git(dir, ["rev-parse", "HEAD"]).trim();
  return { dir, home, baseSha };
}

/** Writes a file inside a fixture tree, creating parent directories. */
export function writeRepoFile(root: string, relativePath: string, contents: string): void {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents, "utf8");
}

/** Commits every pending change in a fixture tree (so `Stop` sees a clean tree with new commits). */
export function commitAll(dir: string, message: string): void {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
}

/** The environment every spawned CLI process runs under: fully hermetic. */
export function isolatedEnv(fixture: VaultFixture, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: fixture.home,
    WIKIWIZ_HOME: path.join(fixture.home, ".wikiwiz"),
    WIKIWIZ_WORKSPACE: "",
    NO_COLOR: "1",
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith("WIKIWIZ_BYOK_")) {
      delete env[key];
    }
  }
  delete env["LINEAR_API_KEY"];
  delete env["ANTIGRAVITY_CONFIG_DIR"];
  delete env["CODEX_HOME"];
  delete env["CURSOR_CONFIG_DIR"];
  delete env["COPILOT_HOME"];
  delete env["CLINE_MCP_SETTINGS_PATH"];
  Object.assign(env, extra);
  return env;
}

/* -------------------------------------------------------------------------------------------- */
/* Process drivers                                                                              */
/* -------------------------------------------------------------------------------------------- */

export interface CliRunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

export interface RunCliOptions {
  readonly cwd?: string;
  readonly input?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/** Spawns the built CLI and captures its exit code, stdout, stderr, and wall-clock duration. */
export function runCli(args: readonly string[], options: RunCliOptions = {}): CliRunResult {
  const startedAt = performance.now();
  const run = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: options.cwd ?? process.cwd(),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: options.env ?? isolatedEnv({ dir: process.cwd(), home: os.tmpdir(), baseSha: "" }),
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  return {
    status: run.status,
    stdout: run.stdout,
    stderr: run.stderr,
    durationMs: performance.now() - startedAt,
  };
}

/** Parses a CLI stdout document, failing with the raw bytes when it is not JSON. */
export function parseJson<T = Record<string, unknown>>(stdout: string, label: string): T {
  try {
    return JSON.parse(stdout.trim()) as T;
  } catch (error) {
    throw new Error(
      `${label} was not JSON: ${JSON.stringify(stdout)} (stderr: ${JSON.stringify(error instanceof Error ? error.message : String(error))})`,
    );
  }
}

/** Runs one `wikiwiz hook <event> --harness <harness>` invocation against a fixture. */
export function runHook(
  fixture: VaultFixture,
  event: "session-start" | "pre-tool-use" | "post-tool-use" | "stop",
  harness: HookHarness | string,
  payload: unknown,
  extraEnv: NodeJS.ProcessEnv = {},
): CliRunResult {
  return runCli(["hook", event, "--harness", harness], {
    cwd: fixture.dir,
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    env: isolatedEnv(fixture, extraEnv),
  });
}

/* -------------------------------------------------------------------------------------------- */
/* MCP driver (used by the Pillar 2 cross-process unlock and Pillar 7 capture assertions)        */
/* -------------------------------------------------------------------------------------------- */

interface JsonRpcFrame {
  readonly jsonrpc?: string;
  readonly id?: number | string | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string };
}

export interface McpToolRun {
  readonly status: number | null;
  readonly stderr: string;
  /** The `result` of the `tools/call` frame. */
  readonly result: Record<string, unknown> | null;
  /** The first text block the tool rendered. */
  readonly text: string;
  /** Every frame the server emitted, in order. */
  readonly frames: readonly JsonRpcFrame[];
}

/**
 * Drives `wikiwiz mcp` over stdio for a single `tools/call`, exactly as a harness would:
 * `initialize` -> `notifications/initialized` -> `tools/call`.
 */
export function runMcpTool(
  fixture: VaultFixture,
  sessionId: string,
  toolName: string,
  args: Record<string, unknown>,
): McpToolRun {
  const input = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        clientInfo: { name: "wos103-conformance", version: "1.0.0" },
        _meta: { sessionId },
      },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: toolName, arguments: args, _meta: { sessionId } },
    }),
  ]
    .join("\n")
    .concat("\n");

  const run = runCli(["mcp", "--workspace", fixture.dir], {
    cwd: fixture.dir,
    input,
    env: isolatedEnv(fixture),
  });
  const frames = run.stdout
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as JsonRpcFrame);
  for (const frame of frames) {
    assert.equal(frame.jsonrpc, "2.0", "every stdout frame must be JSON-RPC 2.0");
  }
  const response = frames.find((frame) => frame.id === 2) ?? null;
  const result = response?.result ?? null;
  const content = result?.["content"];
  const text =
    Array.isArray(content) && content.length > 0 && typeof content[0] === "object" && content[0] !== null
      ? String((content[0] as { text?: unknown }).text ?? "")
      : "";
  return { status: run.status, stderr: run.stderr, result, text, frames };
}

/** Asks `wikiwiz mcp` for `tools/list`; returns the advertised tool names. */
export function runMcpToolsList(cwd: string, env?: NodeJS.ProcessEnv): readonly string[] {
  const input = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", clientInfo: { name: "wos103-conformance", version: "1.0.0" } },
    }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  ]
    .join("\n")
    .concat("\n");
  const run = runCli(["mcp"], {
    cwd,
    input,
    env: env ?? isolatedEnv({ dir: cwd, home: os.tmpdir(), baseSha: "" }),
  });
  assert.equal(run.status, 0, `wikiwiz mcp must exit 0: ${run.stderr}`);
  const response = run.stdout
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as JsonRpcFrame)
    .find((frame) => frame.id === 2);
  const tools = (response?.result as { tools?: readonly { name?: string }[] } | undefined)?.tools ?? [];
  return tools.map((tool) => String(tool.name ?? ""));
}

/* -------------------------------------------------------------------------------------------- */
/* Native harness envelopes                                                                     */
/* -------------------------------------------------------------------------------------------- */

/** A `SessionStart` payload in the harness's own wire shape. */
export function sessionStartPayload(harness: HookHarness, dir: string, sessionId: string): unknown {
  switch (harness) {
    case "antigravity":
      return {
        hookEventName: "SessionStart",
        conversationId: sessionId,
        cwd: dir,
        workspacePaths: [dir],
        transcriptPath: path.join(dir, ".wikiwiz", `${sessionId}.jsonl`),
        modelName: "conformance-fixture",
      };
    case "cursor":
      return { hook_event_name: "sessionStart", conversation_id: sessionId, workspace_roots: [dir] };
    case "claude-code":
      return { hook_event_name: "SessionStart", session_id: sessionId, cwd: dir, source: "startup" };
    case "codex":
      return { hook_event_name: "SessionStart", session_id: sessionId, cwd: dir, source: "startup" };
  }
}

/** A `PreToolUse` payload for one mutation, in the harness's own wire shape. */
export function preToolUsePayload(
  harness: HookHarness,
  dir: string,
  input: { readonly sessionId: string; readonly toolName: string; readonly relativePath: string },
): unknown {
  switch (harness) {
    case "antigravity":
      return {
        hookEventName: "PreToolUse",
        conversationId: input.sessionId,
        cwd: dir,
        workspacePaths: [dir],
        stepIdx: 2,
        toolCall: {
          id: "toolu_conformance",
          name: input.toolName,
          args: { Path: input.relativePath, TargetFile: input.relativePath },
        },
      };
    case "cursor":
      return {
        conversation_id: input.sessionId,
        generation_id: `${input.sessionId}-gen`,
        workspace_roots: [dir],
        tool_name: input.toolName,
        tool_input: { file_path: input.relativePath },
      };
    case "claude-code":
      return {
        hook_event_name: "PreToolUse",
        session_id: input.sessionId,
        cwd: dir,
        tool_name: input.toolName,
        tool_input: { file_path: input.relativePath },
      };
    case "codex":
      return {
        hook_event_name: "PreToolUse",
        session_id: input.sessionId,
        cwd: dir,
        thread_id: "thread-conformance",
        turn_id: "turn-conformance",
        tool_name: input.toolName,
        tool_input: { file_path: input.relativePath },
      };
  }
}

export interface StopPayloadOptions {
  readonly sessionId: string;
  readonly continuationActive?: boolean;
  readonly loopCount?: number;
  readonly terminationReason?: string;
  readonly lastUserInput?: string;
  readonly lastAssistantMessage?: string;
}

/** A `Stop` payload in the harness's own wire shape, with its native loop-guard spelling. */
export function stopPayload(
  harness: HookHarness,
  dir: string,
  options: StopPayloadOptions,
): unknown {
  const continuation = options.continuationActive === true;
  switch (harness) {
    case "antigravity":
      return {
        hookEventName: "Stop",
        executionNum: options.loopCount ?? (continuation ? 1 : 0),
        conversationId: options.sessionId,
        cwd: dir,
        workspacePaths: [dir],
        terminationReason: options.terminationReason ?? "NO_TOOL_CALL",
        fullyIdle: true,
        continuationActive: continuation,
        ...(options.lastUserInput === undefined ? {} : { lastUserInput: options.lastUserInput }),
      };
    case "cursor":
      return {
        hook_event_name: "stop",
        conversation_id: options.sessionId,
        workspace_roots: [dir],
        status: options.terminationReason ?? "completed",
        loop_count: options.loopCount ?? (continuation ? 1 : 0),
      };
    case "claude-code":
      return {
        hook_event_name: "Stop",
        session_id: options.sessionId,
        cwd: dir,
        stop_hook_active: continuation,
        ...(options.lastAssistantMessage === undefined
          ? {}
          : { last_assistant_message: options.lastAssistantMessage }),
        ...(options.lastUserInput === undefined ? {} : { last_user_input: options.lastUserInput }),
      };
    case "codex":
      return {
        hook_event_name: "Stop",
        session_id: options.sessionId,
        cwd: dir,
        stop_hook_active: continuation,
        ...(options.lastUserInput === undefined ? {} : { last_user_input: options.lastUserInput }),
      };
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Envelope + budget assertions                                                                 */
/* -------------------------------------------------------------------------------------------- */

/** Extracts the injected Tripwire Map Markdown from a `session-start` envelope. */
export function extractTripwireMarkdown(harness: HookHarness, envelope: unknown): string {
  const record = envelope as Record<string, unknown>;
  switch (harness) {
    case "antigravity": {
      const steps = record["injectSteps"];
      assert.ok(Array.isArray(steps) && steps.length > 0, "antigravity must inject at least one step");
      const message = (steps[0] as { systemMessage?: { systemMessage?: unknown } }).systemMessage;
      return String(message?.systemMessage ?? "");
    }
    case "cursor":
      assert.equal("hookSpecificOutput" in record, false, "cursor has no hookSpecificOutput wrapper");
      return String(record["additional_context"] ?? "");
    case "claude-code":
    case "codex": {
      const output = record["hookSpecificOutput"] as
        | { hookEventName?: unknown; additionalContext?: unknown }
        | undefined;
      assert.equal(output?.hookEventName, "SessionStart");
      return String(output?.additionalContext ?? "");
    }
  }
}

/** Asserts the `D008` Tripwire Map contract: bounded, index-only, and naming `proposals_submit`. */
export function assertTripwireMap(markdown: string, label: string): void {
  assert.match(markdown, /WikiWiz tripwire map \(/u, `${label}: missing tripwire header`);
  assert.match(markdown, /proposals_submit/u, `${label}: must mention proposals_submit`);
  assert.match(markdown, /wikiwiz_search/u, `${label}: must mention wikiwiz_search`);
  assert.match(markdown, /node_read/u, `${label}: must mention node_read`);
  assert.match(markdown, /wikiwiz_check/u, `${label}: must mention wikiwiz_check`);
  const tokens = estimateTokens(markdown);
  assert.ok(tokens <= 250, `${label}: tripwire map is ${tokens} tokens, ceiling is 250`);
}

/** Asserts a harness-native "allowed" response. */
export function assertAllow(run: CliRunResult, harness: HookHarness, label: string): void {
  assert.equal(run.status, 0, `${label}: allow must exit 0 (stderr: ${run.stderr})`);
  if (harness === "antigravity") {
    assert.deepEqual(parseJson(run.stdout, `${label} allow envelope`), { decision: "allow" });
  } else {
    assert.equal(run.stdout, "", `${label}: allow must print nothing on stdout`);
  }
}

/** Asserts a harness-native "denied" response and returns the human-readable reason. */
export function assertDeny(run: CliRunResult, harness: HookHarness, label: string): string {
  const envelope = run.stdout.trim().length > 0 ? parseJson(run.stdout, `${label} deny envelope`) : {};
  switch (harness) {
    case "antigravity": {
      assert.equal(run.status, 0, `${label}: antigravity deny must exit 0 (stderr: ${run.stderr})`);
      assert.equal((envelope as { decision?: unknown }).decision, "deny");
      return String((envelope as { reason?: unknown }).reason ?? "");
    }
    case "claude-code": {
      assert.equal(run.status, 0, `${label}: claude-code deny must exit 0 (stderr: ${run.stderr})`);
      const output = (envelope as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput;
      assert.equal(output?.["hookEventName"], "PreToolUse");
      assert.equal(output?.["permissionDecision"], "deny");
      return String(output?.["permissionDecisionReason"] ?? "");
    }
    case "cursor": {
      assert.equal(run.status, 0, `${label}: cursor deny must exit 0 (stderr: ${run.stderr})`);
      assert.equal((envelope as { permission?: unknown }).permission, "deny");
      const userMessage = String((envelope as { user_message?: unknown }).user_message ?? "");
      assert.ok(userMessage.length > 0, `${label}: cursor deny needs a user_message`);
      assert.ok(userMessage.length <= 280, `${label}: cursor user_message exceeds 280 chars`);
      return String((envelope as { agent_message?: unknown }).agent_message ?? "");
    }
    case "codex":
      assert.equal(run.status, 2, `${label}: codex denies by exit code 2`);
      assert.equal(run.stdout, "", `${label}: codex deny prints nothing on stdout`);
      return run.stderr;
  }
}

/** Asserts a harness-native "continue the turn" response and returns the continuation prose. */
export function assertContinuation(run: CliRunResult, harness: HookHarness, label: string): string {
  assert.equal(run.status, 0, `${label}: stop must always exit 0 (stderr: ${run.stderr})`);
  const envelope = parseJson(run.stdout, `${label} stop envelope`);
  switch (harness) {
    case "antigravity":
      assert.equal(envelope["decision"], "continue");
      return String(envelope["reason"] ?? "");
    case "cursor":
      assert.equal("decision" in envelope, false, "cursor uses followup_message, not decision");
      return String(envelope["followup_message"] ?? "");
    case "claude-code":
    case "codex":
      assert.equal(envelope["decision"], "block");
      return String(envelope["reason"] ?? "");
  }
}

/** Asserts a clean `Stop` allow (`{}`) in every harness envelope. */
export function assertStopAllow(run: CliRunResult, label: string): void {
  assert.equal(run.status, 0, `${label}: stop must always exit 0 (stderr: ${run.stderr})`);
  assert.deepEqual(parseJson(run.stdout, `${label} stop envelope`), {});
}

/* -------------------------------------------------------------------------------------------- */
/* Sidecar readers                                                                              */
/* -------------------------------------------------------------------------------------------- */

export interface CaptureCheckpointRecord {
  readonly workspaceId?: string;
  readonly sessionId?: string;
  readonly editedPaths?: readonly string[];
  readonly capturedNodeIds?: readonly string[];
  readonly proposedNodeIds?: readonly string[];
  readonly lastCheckedHeadSha?: string | null;
  readonly lastCheckedDiffDigest?: string | null;
  readonly stopPromptCount?: number;
}

/** Reads `capture_checkpoint:*` rows from `.wikiwiz/telemetry.sqlite`. */
export function readCaptureCheckpoints(fixture: VaultFixture): CaptureCheckpointRecord[] {
  const file = path.join(fixture.dir, ".wikiwiz", "telemetry.sqlite");
  if (!fs.existsSync(file)) {
    return [];
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT value FROM telemetry_meta WHERE key LIKE 'capture_checkpoint:%'")
      .all() as Array<{ value: string }>;
    return rows.map((row) => JSON.parse(row.value) as CaptureCheckpointRecord);
  } finally {
    db.close();
  }
}

export interface StagedProposalRow {
  readonly proposal_id: string;
  readonly fingerprint_sha256: string;
  readonly operation: string;
  readonly status: string;
  readonly target_node_id: string;
  readonly candidate_node_type: string;
  readonly candidate_epistemic_status: string;
  readonly target_relative_path: string;
  readonly producer_id: string;
}

/** Reads staged proposals straight out of `.wikiwiz/staging.sqlite`. */
export function readStagedProposals(fixture: VaultFixture): StagedProposalRow[] {
  const file = path.join(fixture.dir, ".wikiwiz", "staging.sqlite");
  if (!fs.existsSync(file)) {
    return [];
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT proposal_id, fingerprint_sha256, operation, status, target_node_id, candidate_node_type, candidate_epistemic_status, target_relative_path, producer_id FROM proposals ORDER BY created_at DESC, proposal_id DESC",
      )
      .all() as unknown as StagedProposalRow[];
  } finally {
    db.close();
  }
}

/** True when `git status --porcelain` reports the path as still uncommitted. */
export function gitStatusPorcelain(dir: string): string {
  return git(dir, ["status", "--porcelain"]);
}
