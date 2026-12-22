/**
 * `wikiwiz hook session-start | post-tool-use | stop` — cross-harness wire contracts (`D015`).
 *
 * Every assertion here spawns the **built CLI** as a child process, because the property under test is
 * a process boundary: a harness pipes JSON on stdin and reads JSON on stdout, with a hard latency
 * budget and zero tolerance for a crash. The suite covers, in order:
 *
 * 1. `SessionStart` — the Tripwire Map in all four native envelopes, and silence outside a vault.
 * 2. `PostToolUse` — the capture checkpoint really records the touched vault-relative path.
 * 3. `Stop` — the `wizmodget-com` migration fixture: a clean-tree Cloudflare migration names the four
 *    stale docs exactly once, then goes quiet (checkpoint triple), and stays quiet for every loop-flag
 *    spelling (`continuationActive`, `stop_hook_active`, `loop_count`) and for `autoCaptureEnabled=false`.
 * 4. Every harness's stop envelope (`{"decision":"continue"}`, `{"followup_message"}`, `{"decision":"block"}`).
 *
 * Strictly offline: the fixture vault is a throwaway Git repo, `WIKIWIZ_HOME` is a temp dir, and no
 * harness binary is involved.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createWikiWizAiSettingsStore } from "@wikiwiz/runtime";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

const MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: d015-lifecycle-fixture",
  "  name: Lifecycle Fixture",
  "  role: product-workspace",
  "  nodes_dir: wiki",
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

function nodeMarkdown(input: {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly scopes: readonly string[];
  readonly body: string;
}): string {
  return [
    "---",
    `id: ${input.id}`,
    `type: ${input.type}`,
    "status: active-truth",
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

interface LifecycleFixture {
  readonly dir: string;
  readonly home: string;
  readonly baseSha: string;
}

/** Seeds the `wizmodget-com` style Vercel vault used by the Pillar 7 regression. */
function seedLifecycleVault(t: TestContext): LifecycleFixture {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "d015-lifecycle-")));
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "d015-lifecycle-home-")));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  for (const typeDir of ["home", "architecture", "playbook", "landmine"]) {
    fs.mkdirSync(path.join(dir, "wiki", typeDir), { recursive: true });
  }
  fs.writeFileSync(path.join(dir, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
  // Mirror the repository's own `D001` ignore rules: the sidecars (and their WAL/SHM siblings) are
  // disposable derived state, so a checkpoint write must never look like a turn that edited files.
  fs.writeFileSync(
    path.join(dir, ".gitignore"),
    [".wikiwiz/*.sqlite", ".wikiwiz/*.sqlite-shm", ".wikiwiz/*.sqlite-wal", ""].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "home", "home.md"),
    nodeMarkdown({
      id: "home",
      type: "home",
      title: "Home",
      scopes: ["domain:fixture"],
      body: "The marketing site is a static build deployed to Vercel.",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "architecture", "architecture-static-site-layout.md"),
    nodeMarkdown({
      id: "architecture-static-site-layout",
      type: "architecture",
      title: "Static site layout",
      scopes: ["path:public/**"],
      body: "`public/` holds prebuilt pages served by Vercel.",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "playbook", "playbook-local-preview-and-deploy.md"),
    nodeMarkdown({
      id: "playbook-local-preview-and-deploy",
      type: "playbook",
      title: "Local preview and deploy",
      scopes: ["path:package.json"],
      body: "Preview with `vercel dev`; deploy with `vercel --prod`.",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "landmine", "landmine-cloudflare-vercel-dns.md"),
    nodeMarkdown({
      id: "landmine-cloudflare-vercel-dns",
      type: "landmine",
      title: "Cloudflare and Vercel DNS",
      scopes: ["path:wrangler.jsonc"],
      body: "Vercel-managed DNS conflicts with Cloudflare zone records.",
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "vercel.json"), "{}\n", "utf8");
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=D015",
      "-c",
      "user.email=d015@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "seed",
    ],
    { encoding: "utf8" },
  );
  const baseSha = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  return { dir, home, baseSha };
}

/** Applies the Vercel -> Cloudflare migration and commits it (clean tree afterwards). */
function applyMigration(fixture: LifecycleFixture): void {
  fs.writeFileSync(path.join(fixture.dir, "wrangler.jsonc"), "{ \"name\": \"site\" }\n", "utf8");
  fs.mkdirSync(path.join(fixture.dir, "public"), { recursive: true });
  fs.writeFileSync(path.join(fixture.dir, "public", "_redirects"), "/* /index.html 200\n", "utf8");
  fs.rmSync(path.join(fixture.dir, "vercel.json"), { force: true });
  execFileSync("git", ["-C", fixture.dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      fixture.dir,
      "-c",
      "user.name=D015",
      "-c",
      "user.email=d015@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "migrate hosting from vercel to cloudflare workers",
    ],
    { encoding: "utf8" },
  );
}

interface HookRunResult {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunHookOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

function buildIsolatedHookEnv(
  fixture: LifecycleFixture,
  extraEnv: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: fixture.home,
    WIKIWIZ_HOME: path.join(fixture.home, ".wikiwiz"),
    WIKIWIZ_WORKSPACE: "",
    WIKIWIZ_SESSION_ID: "",
    WIKIWIZ_HOOK_TEE: "",
    ...extraEnv,
  };
  delete env["LINEAR_API_KEY"];
  delete env["GIT_DIR"];
  delete env["GIT_WORK_TREE"];
  delete env["GIT_INDEX_FILE"];
  return env;
}

function runHook(
  fixture: LifecycleFixture,
  event: string,
  harness: string,
  payload: unknown,
  options: RunHookOptions = {},
): HookRunResult {
  const rawInput = typeof payload === "string" ? payload : JSON.stringify(payload);
  // Pass an explicit `Buffer` (even for `""`) so Node's `spawnSync` (`if (options.input)`) always
  // routes through the deterministic pipe-write-and-EOF path rather than skipping `stdin.input`
  // when `""` is falsy. Also pin `cwd` to an isolated directory (`fixture.home` by default) so a
  // hook fallback never inherits the live WikiWiz checkout as `io.cwd`.
  const run = spawnSync(
    process.execPath,
    [CLI_PATH, "hook", event, "--harness", harness],
    {
      cwd: options.cwd ?? fixture.home,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      input: Buffer.from(rawInput, "utf8"),
      env: buildIsolatedHookEnv(fixture, options.env),
    },
  );
  assert.equal(
    run.error,
    undefined,
    `failed to spawn hook ${event} (${harness}): ${String(run.error)}`,
  );
  return { status: run.status, signal: run.signal, stdout: run.stdout, stderr: run.stderr };
}

/**
 * Drives `wikiwiz hook <event>` over an asynchronous stdio pipe where stdin is written and closed
 * explicitly after spawn, exercising delayed/chunked EOF timing under CPU load without fixed sleeps.
 */
async function runHookAsyncPipe(
  fixture: LifecycleFixture,
  event: string,
  harness: string,
  payloadText: string,
  options: RunHookOptions = {},
): Promise<HookRunResult> {
  return await new Promise<HookRunResult>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [CLI_PATH, "hook", event, "--harness", harness],
      {
        cwd: options.cwd ?? fixture.home,
        stdio: ["pipe", "pipe", "pipe"],
        env: buildIsolatedHookEnv(fixture, options.env),
      },
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      child.kill("SIGKILL");
      reject(
        new Error(
          `hook ${event} (${harness}) timed out after 15000ms (stdout=${JSON.stringify(stdout)}, stderr=${JSON.stringify(stderr)})`,
        ),
      );
    }, 15_000);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (status, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve({ status, signal, stdout, stderr });
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE if the child already exited before reading trailing bytes.
    });
    if (payloadText.length > 0) {
      child.stdin.end(payloadText, "utf8");
    } else {
      child.stdin.end();
    }
  });
}


/**
 * Simulates the harness opening a session: `SessionStart` stamps the capture checkpoint's `HEAD`
 * baseline, which is what makes "commits landed this turn" answerable on the first `Stop` (`D015`).
 */
function startSession(fixture: LifecycleFixture, harness: string, sessionId: string): void {
  const payload =
    harness === "antigravity"
      ? {
          hookEventName: "SessionStart",
          conversationId: sessionId,
          cwd: fixture.dir,
          workspacePaths: [fixture.dir],
          transcriptPath: path.join(fixture.home, `${sessionId}.jsonl`),
          modelName: "fixture",
        }
      : harness === "cursor"
        ? {
            hook_event_name: "sessionStart",
            conversation_id: sessionId,
            workspace_roots: [fixture.dir],
          }
        : {
            hook_event_name: "SessionStart",
            session_id: sessionId,
            cwd: fixture.dir,
            source: "startup",
          };
  const run = runHook(fixture, "session-start", harness, payload);
  assert.equal(run.status, 0, run.stderr);
}

function parseJsonRun(run: HookRunResult): Record<string, unknown> {
  assert.equal(
    run.status,
    0,
    `expected exit 0 (status=${String(run.status)}, signal=${String(run.signal)}, stderr=${JSON.stringify(run.stderr)}, stdout=${JSON.stringify(run.stdout)})`,
  );
  return JSON.parse(run.stdout.trim()) as Record<string, unknown>;
}

describe("wikiwiz hook session-start (D015)", () => {
  it("emits each harness's native context-injection envelope", (t) => {
    const fixture = seedLifecycleVault(t);

    const antigravity = parseJsonRun(
      runHook(fixture, "session-start", "antigravity", {
        hookEventName: "SessionStart",
        conversationId: "conv-agy",
        cwd: fixture.dir,
        workspacePaths: [fixture.dir],
        transcriptPath: path.join(fixture.home, "t.jsonl"),
        modelName: "gemini-fixture",
      }),
    );
    const injected = antigravity["injectSteps"] as Array<{ systemMessage: { systemMessage: string } }>;
    assert.equal(Array.isArray(injected), true);
    assert.match(injected[0].systemMessage.systemMessage, /WikiWiz tripwire map \(Lifecycle Fixture\)/u);
    // `D008`: the map is a bounded index, never document bodies.
    assert.doesNotMatch(injected[0].systemMessage.systemMessage, /marketing site is a static build/u);

    const claude = parseJsonRun(
      runHook(fixture, "session-start", "claude-code", {
        hook_event_name: "SessionStart",
        session_id: "claude-1",
        cwd: fixture.dir,
        source: "startup",
      }),
    );
    const claudeOutput = claude["hookSpecificOutput"] as {
      hookEventName: string;
      additionalContext: string;
    };
    assert.equal(claudeOutput.hookEventName, "SessionStart");
    assert.match(claudeOutput.additionalContext, /WikiWiz tripwire map/u);

    const codex = parseJsonRun(
      runHook(fixture, "session-start", "codex", {
        hook_event_name: "SessionStart",
        session_id: "codex-1",
        cwd: fixture.dir,
        source: "startup",
      }),
    );
    assert.equal(
      (codex["hookSpecificOutput"] as { hookEventName: string }).hookEventName,
      "SessionStart",
    );

    const cursor = parseJsonRun(
      runHook(fixture, "session-start", "cursor", {
        hook_event_name: "sessionStart",
        conversation_id: "cursor-1",
        workspace_roots: [fixture.dir],
      }),
    );
    assert.match(String(cursor["additional_context"]), /WikiWiz tripwire map/u);
    // Cursor's contract is the flat snake_case field — no `hookSpecificOutput` wrapper.
    assert.equal("hookSpecificOutput" in cursor, false);
  });

  it("injects nothing outside a WikiWiz vault", (t) => {
    const fixture = seedLifecycleVault(t);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "d015-outside-"));
    t.after(() => {
      fs.rmSync(outside, { recursive: true, force: true });
    });
    for (const harness of ["antigravity", "claude-code", "cursor", "codex"]) {
      const run = runHook(fixture, "session-start", harness, { cwd: outside, workspacePaths: [outside] });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.trim(), "{}", `${harness} must stay silent outside a vault`);
    }
  });
});

describe("wikiwiz hook post-tool-use (D015)", () => {
  it("records the touched vault-relative path in the capture checkpoint", (t) => {
    const fixture = seedLifecycleVault(t);
    const run = runHook(fixture, "post-tool-use", "antigravity", {
      hookEventName: "PostToolUse",
      conversationId: "conv-post",
      cwd: fixture.dir,
      workspacePaths: [fixture.dir],
      toolCall: {
        id: "toolu_01",
        name: "write_file",
        args: { TargetFile: path.join(fixture.dir, "src", "app.ts") },
      },
      stepIdx: 4,
      error: "",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), "{}");

    const db = new DatabaseSync(path.join(fixture.dir, ".wikiwiz", "telemetry.sqlite"), {
      readOnly: true,
    });
    try {
      const rows = db
        .prepare("SELECT key, value FROM telemetry_meta WHERE key LIKE 'capture_checkpoint:%'")
        .all() as Array<{ key: string; value: string }>;
      const record = rows.find((row) => row.key.endsWith(":conv-post"));
      assert.ok(record, `no checkpoint row: ${JSON.stringify(rows)}`);
      const parsed = JSON.parse(record.value) as { editedPaths: string[] };
      assert.deepEqual(parsed.editedPaths, ["src/app.ts"]);
    } finally {
      db.close();
    }

    // A harness with no usable session id shares the `session:active` row.
    const noSession = runHook(fixture, "post-tool-use", "claude-code", {
      hook_event_name: "PostToolUse",
      cwd: fixture.dir,
      tool_name: "Edit",
      tool_input: { file_path: path.join(fixture.dir, "wiki", "home", "home.md") },
    });
    assert.equal(noSession.status, 0, noSession.stderr);
    const db2 = new DatabaseSync(path.join(fixture.dir, ".wikiwiz", "telemetry.sqlite"), {
      readOnly: true,
    });
    try {
      const rows = db2
        .prepare("SELECT key, value FROM telemetry_meta WHERE key LIKE 'capture_checkpoint:%'")
        .all() as Array<{ key: string; value: string }>;
      const record = rows.find((row) => row.key.endsWith(":session:active"));
      assert.ok(record);
      const parsed = JSON.parse(record.value) as { editedPaths: string[] };
      assert.deepEqual(parsed.editedPaths, ["wiki/home/home.md"]);
    } finally {
      db2.close();
    }
  });
});

describe("wikiwiz hook stop (D015)", () => {
  it("continues exactly once on an uncaptured migration, naming the four stale docs", (t) => {
    const fixture = seedLifecycleVault(t);
    startSession(fixture, "antigravity", "conv-migration");
    applyMigration(fixture);

    // `WOS-108`: while background tasks/subagents are still running (`fullyIdle: false`), `Stop`
    // must stay quiet without consuming the checkpoint so the nudge fires once the turn is idle.
    const busy = parseJsonRun(
      runHook(fixture, "stop", "antigravity", {
        hookEventName: "Stop",
        executionNum: 0,
        conversationId: "conv-migration",
        cwd: fixture.dir,
        workspacePaths: [fixture.dir],
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: false,
        continuationActive: false,
        lastUserInput: "we moved hosting to cloudflare workers, keep docs in sync please",
      }),
    );
    assert.deepEqual(busy, {});

    const first = parseJsonRun(
      runHook(fixture, "stop", "antigravity", {
        hookEventName: "Stop",
        executionNum: 0,
        conversationId: "conv-migration",
        cwd: fixture.dir,
        workspacePaths: [fixture.dir],
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        continuationActive: false,
        lastUserInput: "we moved hosting to cloudflare workers, keep docs in sync please",
      }),
    );
    assert.equal(first["decision"], "continue");
    const reason = String(first["reason"]);
    for (const docId of [
      "home",
      "architecture-static-site-layout",
      "playbook-local-preview-and-deploy",
      "landmine-cloudflare-vercel-dns",
    ]) {
      assert.match(reason, new RegExp(docId, "u"), `${docId} must be named: ${reason}`);
    }
    // `D008`-style bound: the continuation is short prose, never a document body.
    assert.ok(reason.length < 1400, `continuation is too long (${reason.length} chars)`);
    assert.doesNotMatch(reason, /\{"decision"/u);

    // Loop immunity: the harness says this turn *is* the continuation.
    const looped = parseJsonRun(
      runHook(fixture, "stop", "antigravity", {
        hookEventName: "Stop",
        executionNum: 1,
        conversationId: "conv-migration",
        cwd: fixture.dir,
        workspacePaths: [fixture.dir],
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        continuationActive: true,
        lastUserInput: "we moved hosting to cloudflare workers, keep docs in sync please",
      }),
    );
    assert.deepEqual(looped, {});

    // A brand-new session on the *same* settled tree is not re-nagged either: the checkpoint triple
    // records that this exact (headSha, dirtyDigest) state was already checked.
    const settled = parseJsonRun(
      runHook(fixture, "stop", "antigravity", {
        hookEventName: "Stop",
        executionNum: 0,
        conversationId: "conv-migration",
        cwd: fixture.dir,
        workspacePaths: [fixture.dir],
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        continuationActive: false,
        lastUserInput: "we moved hosting to cloudflare workers, keep docs in sync please",
      }),
    );
    assert.deepEqual(settled, {});
  });

  it("stays quiet for routine turns, abnormal termination, and auto-capture off", async (t) => {
    const fixture = seedLifecycleVault(t);

    // Routine: no commits, no material edits, no decision cue.
    const routine = parseJsonRun(
      runHook(fixture, "stop", "claude-code", {
        hook_event_name: "Stop",
        session_id: "claude-routine",
        cwd: fixture.dir,
        stop_hook_active: false,
        last_assistant_message: "Here is a short answer about the build pipeline.",
      }),
    );
    assert.deepEqual(routine, {});

    // Abnormal termination is not a knowledge-sync moment.
    startSession(fixture, "antigravity", "conv-cancel");
    applyMigration(fixture);
    const canceled = parseJsonRun(
      runHook(fixture, "stop", "antigravity", {
        hookEventName: "Stop",
        executionNum: 0,
        conversationId: "conv-cancel",
        cwd: fixture.dir,
        workspacePaths: [fixture.dir],
        terminationReason: "USER_CANCELED",
        fullyIdle: true,
        continuationActive: false,
        lastUserInput: "never mind, stop",
      }),
    );
    assert.deepEqual(canceled, {});

    // `D010`: with `Auto-capture from chats` off, the hook must not nag at all.
    startSession(fixture, "codex", "codex-disabled");
    const settings = createWikiWizAiSettingsStore();
    await settings.update(fixture.dir, { autoCaptureEnabled: false });
    const disabled = parseJsonRun(
      runHook(fixture, "stop", "codex", {
        hook_event_name: "Stop",
        session_id: "codex-disabled",
        cwd: fixture.dir,
        stop_hook_active: false,
        last_assistant_message: "done",
        last_user_input: "we moved hosting to cloudflare workers",
      }),
    );
    assert.deepEqual(disabled, {});
  });

  it("emits each harness's native continuation envelope", (t) => {
    const fixture = seedLifecycleVault(t);
    startSession(fixture, "claude-code", "claude-envelope");
    startSession(fixture, "codex", "codex-envelope");
    startSession(fixture, "cursor", "cursor-envelope");
    applyMigration(fixture);

    const claude = parseJsonRun(
      runHook(fixture, "stop", "claude-code", {
        hook_event_name: "Stop",
        session_id: "claude-envelope",
        cwd: fixture.dir,
        stop_hook_active: false,
        last_assistant_message: "migrated the site",
      }),
    );
    assert.equal(claude["decision"], "block");
    assert.match(String(claude["reason"]), /WikiWiz knowledge sync/u);

    const codex = parseJsonRun(
      runHook(fixture, "stop", "codex", {
        hook_event_name: "Stop",
        session_id: "codex-envelope",
        cwd: fixture.dir,
        stop_hook_active: false,
        last_assistant_message: "migrated the site",
      }),
    );
    assert.equal(codex["decision"], "block");
    assert.match(String(codex["reason"]), /WikiWiz knowledge sync/u);

    const cursor = parseJsonRun(
      runHook(fixture, "stop", "cursor", {
        hook_event_name: "stop",
        conversation_id: "cursor-envelope",
        workspace_roots: [fixture.dir],
        status: "completed",
        loop_count: 0,
      }),
    );
    assert.equal(typeof cursor["followup_message"], "string");
    assert.match(String(cursor["followup_message"]), /WikiWiz knowledge sync/u);
    assert.equal("decision" in cursor, false);

    // Cursor's `loop_count > 0` is its loop guard.
    const cursorLoop = parseJsonRun(
      runHook(fixture, "stop", "cursor", {
        hook_event_name: "stop",
        conversation_id: "cursor-envelope",
        workspace_roots: [fixture.dir],
        status: "completed",
        loop_count: 1,
      }),
    );
    assert.deepEqual(cursorLoop, {});
  });

  it("never blocks when stdin is empty or malformed", async (t) => {
    const fixture = seedLifecycleVault(t);
    startSession(fixture, "antigravity", "conv-empty-malformed");
    applyMigration(fixture);

    // Both outside any vault (`fixture.home`) and inside a migrated vault (`fixture.dir`),
    // empty, whitespace-only, or malformed stdin must fail open with `{}` and never block.
    for (const cwd of [fixture.home, fixture.dir]) {
      for (const payloadText of ["", "   \n", "{not json"]) {
        const syncRun = runHook(fixture, "stop", "antigravity", payloadText, { cwd });
        assert.deepEqual(parseJsonRun(syncRun), {});
      }
    }

    // Exercise explicit async pipe close for empty and malformed stdin (no fixed sleeps).
    for (const payloadText of ["", "{not json"]) {
      const asyncRun = await runHookAsyncPipe(fixture, "stop", "antigravity", payloadText, {
        cwd: fixture.dir,
      });
      assert.deepEqual(parseJsonRun(asyncRun), {});
    }

    // Use a dedicated isolated throwaway directory rather than shared `os.tmpdir()`.
    const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "d015-stop-outside-")));
    t.after(() => {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    });
    const outside = runHook(fixture, "stop", "antigravity", {
      hookEventName: "Stop",
      cwd: outsideDir,
      workspacePaths: [outsideDir],
      continuationActive: false,
    });
    assert.deepEqual(parseJsonRun(outside), {});
  });

  it("attributes linked-worktree commits to the active worktree and skips Antigravity budget terminations", (t) => {
    const fixture = seedLifecycleVault(t);
    const worktreeDir = path.join(fixture.dir, ".worktrees", "agent-branch");
    execFileSync("git", ["-C", fixture.dir, "worktree", "add", "-q", worktreeDir, "-b", "agent-branch"], {
      encoding: "utf8",
    });

    // Stamp SessionStart from inside the linked worktree (its own branch HEAD).
    const startRun = runHook(fixture, "session-start", "antigravity", {
      hookEventName: "SessionStart",
      conversationId: "conv-worktree",
      cwd: worktreeDir,
      workspacePaths: [worktreeDir],
    });
    assert.equal(startRun.status, 0, startRun.stderr);

    // Commit the Vercel -> Cloudflare migration ONLY inside the linked worktree (primary stays clean/unmoved).
    fs.mkdirSync(path.join(worktreeDir, "public"), { recursive: true });
    fs.writeFileSync(path.join(worktreeDir, "wrangler.jsonc"), '{ "name": "wizmodget-com" }\n', "utf8");
    fs.writeFileSync(path.join(worktreeDir, "public", "_redirects"), "/* /index.html 200\n", "utf8");
    fs.rmSync(path.join(worktreeDir, "vercel.json"), { force: true });
    execFileSync("git", ["-C", worktreeDir, "add", "-A"], { encoding: "utf8" });
    execFileSync(
      "git",
      [
        "-C",
        worktreeDir,
        "-c",
        "user.name=WOS-104",
        "-c",
        "user.email=wos104@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "migrate hosting from vercel to cloudflare workers",
      ],
      { encoding: "utf8" },
    );

    // Antigravity budget/limit terminations must always allow without nagging.
    for (const abnormal of ["MAX_INVOCATIONS", "MAX_FORCED_INVOCATIONS", "MAX_TOKEN_BUDGET_EXCEEDED"]) {
      const budgetStop = parseJsonRun(
        runHook(fixture, "stop", "antigravity", {
          hookEventName: "Stop",
          executionNum: 0,
          conversationId: "conv-worktree",
          cwd: worktreeDir,
          workspacePaths: [worktreeDir],
          terminationReason: abnormal,
          fullyIdle: true,
          continuationActive: false,
        }),
      );
      assert.deepEqual(budgetStop, {}, `${abnormal} must allow stop`);
    }

    // Normal completion in the linked worktree sees the worktree's commit and emits one continuation.
    const worktreeStop = parseJsonRun(
      runHook(fixture, "stop", "antigravity", {
        hookEventName: "Stop",
        executionNum: 0,
        conversationId: "conv-worktree",
        cwd: worktreeDir,
        workspacePaths: [worktreeDir],
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
        continuationActive: false,
      }),
    );
    assert.equal(worktreeStop["decision"], "continue");
    assert.match(String(worktreeStop["reason"]), /playbook-local-preview-and-deploy/u);
  });

  it("resolves managed-separate vaults in session-start from primary root and linked worktrees (WOS-187)", (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos187-cli-managed-")));
    const home = path.join(root, "home");
    const wikiwizHome = path.join(home, ".wikiwiz");
    const codeRepo = path.join(root, "code-repo");
    const worktreeDir = path.join(root, "external-worktrees", "agent-wt");
    const outsideDir = path.join(root, "outside");
    const managedVault = path.join(wikiwizHome, "vaults", "managed-cli-fixture-1234abcd");
    t.after(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    fs.mkdirSync(wikiwizHome, { recursive: true });
    fs.mkdirSync(codeRepo, { recursive: true });
    fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    // Code repository with zero `.wikiwiz/` or `wiki/` pointer files (`D018`).
    fs.writeFileSync(path.join(codeRepo, "index.ts"), "export const ok = true;\n", "utf8");
    execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
    execFileSync("git", ["-C", codeRepo, "add", "-A"], { encoding: "utf8" });
    execFileSync(
      "git",
      [
        "-C",
        codeRepo,
        "-c",
        "user.name=WOS-187",
        "-c",
        "user.email=wos187@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "seed code repo",
      ],
      { encoding: "utf8" },
    );
    const primarySha = execFileSync("git", ["-C", codeRepo, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();

    execFileSync("git", ["-C", codeRepo, "worktree", "add", "-q", worktreeDir, "-b", "agent-wt"], {
      encoding: "utf8",
    });
    fs.writeFileSync(path.join(worktreeDir, "feature.ts"), "export const wt = true;\n", "utf8");
    execFileSync("git", ["-C", worktreeDir, "add", "-A"], { encoding: "utf8" });
    execFileSync(
      "git",
      [
        "-C",
        worktreeDir,
        "-c",
        "user.name=WOS-187",
        "-c",
        "user.email=wos187@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "worktree commit",
      ],
      { encoding: "utf8" },
    );
    const worktreeSha = execFileSync("git", ["-C", worktreeDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    assert.notEqual(worktreeSha, primarySha);

    // Managed vault under isolated `$WIKIWIZ_HOME/vaults/...`.
    fs.mkdirSync(path.join(managedVault, ".wikiwiz"), { recursive: true });
    fs.mkdirSync(path.join(managedVault, "wiki", "home"), { recursive: true });
    fs.writeFileSync(
      path.join(managedVault, ".wikiwiz", "config.yaml"),
      [
        "schema_version: 0.1.0",
        "workspace:",
        "  id: managed-cli-fixture",
        "  name: Managed CLI Fixture",
        "  role: product-workspace",
        "  nodes_dir: wiki",
        "storage:",
        "  mode: managed-separate",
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
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(managedVault, ".gitignore"),
      [".wikiwiz/*.sqlite", ".wikiwiz/*.sqlite-shm", ".wikiwiz/*.sqlite-wal", ""].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(managedVault, "wiki", "home", "home.md"),
      nodeMarkdown({
        id: "home",
        type: "home",
        title: "Home",
        scopes: ["domain:managed"],
        body: "Managed vault body prose that must not leak into Tripwire Map.",
      }),
      "utf8",
    );
    execFileSync("git", ["init", "-q", "-b", "main", managedVault], { encoding: "utf8" });
    execFileSync("git", ["-C", managedVault, "add", "-A"], { encoding: "utf8" });
    execFileSync(
      "git",
      [
        "-C",
        managedVault,
        "-c",
        "user.name=WOS-187",
        "-c",
        "user.email=wos187@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "seed managed vault",
      ],
      { encoding: "utf8" },
    );

    const commonDir = fs.realpathSync(
      execFileSync("git", ["-C", codeRepo, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
        encoding: "utf8",
      }).trim(),
    );
    fs.writeFileSync(
      path.join(wikiwizHome, "storage-bindings.json"),
      JSON.stringify(
        {
          version: 1,
          bindings: [
            {
              canonicalProjectKey: commonDir,
              projectRoot: codeRepo,
              workspaceId: "managed-cli-fixture",
              workspaceName: "Managed CLI Fixture",
              isGitRepo: true,
              mode: "managed-separate",
              managedVaultPath: managedVault,
              updatedAt: "2026-12-21T00:00:00.000Z",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const fixture: LifecycleFixture = { dir: codeRepo, home, baseSha: primarySha };

    // 1. Primary code repo root injects Tripwire Map and stamps primary HEAD.
    const primaryOut = parseJsonRun(
      runHook(fixture, "session-start", "antigravity", {
        hookEventName: "SessionStart",
        conversationId: "conv-managed-primary",
        cwd: codeRepo,
        workspacePaths: [codeRepo],
      }),
    );
    const primaryInjected = primaryOut["injectSteps"] as Array<{
      systemMessage: { systemMessage: string };
    }>;
    assert.equal(Array.isArray(primaryInjected), true);
    assert.match(
      primaryInjected[0].systemMessage.systemMessage,
      /WikiWiz tripwire map \(Managed CLI Fixture\)/u,
    );
    assert.doesNotMatch(
      primaryInjected[0].systemMessage.systemMessage,
      /Managed vault body prose/u,
    );

    // 2. Linked Git worktree resolves to the canonical managed vault and stamps worktree HEAD.
    const wtOut = parseJsonRun(
      runHook(fixture, "session-start", "antigravity", {
        hookEventName: "SessionStart",
        conversationId: "conv-managed-wt",
        cwd: worktreeDir,
        workspacePaths: [worktreeDir],
      }),
    );
    const wtInjected = wtOut["injectSteps"] as Array<{
      systemMessage: { systemMessage: string };
    }>;
    assert.equal(Array.isArray(wtInjected), true);
    assert.match(
      wtInjected[0].systemMessage.systemMessage,
      /WikiWiz tripwire map \(Managed CLI Fixture\)/u,
    );

    // 3. Uninitialized directory stays silent (`{}`).
    const outsideRun = runHook(fixture, "session-start", "antigravity", {
      hookEventName: "SessionStart",
      conversationId: "conv-outside",
      cwd: outsideDir,
      workspacePaths: [outsideDir],
    });
    assert.equal(outsideRun.status, 0, outsideRun.stderr);
    assert.equal(outsideRun.stdout.trim(), "{}");

    // Verify Stop baseline `lastCheckedHeadSha` rows live in the managed vault's telemetry sidecar.
    const db = new DatabaseSync(path.join(managedVault, ".wikiwiz", "telemetry.sqlite"), {
      readOnly: true,
    });
    try {
      const rows = db
        .prepare("SELECT key, value FROM telemetry_meta WHERE key LIKE 'capture_checkpoint:%'")
        .all() as Array<{ key: string; value: string }>;
      const primaryRow = rows.find((row) => row.key.endsWith(":conv-managed-primary"));
      const wtRow = rows.find((row) => row.key.endsWith(":conv-managed-wt"));
      assert.ok(primaryRow, `missing primary checkpoint row: ${JSON.stringify(rows)}`);
      assert.ok(wtRow, `missing worktree checkpoint row: ${JSON.stringify(rows)}`);
      assert.equal(
        (JSON.parse(primaryRow.value) as { lastCheckedHeadSha?: string }).lastCheckedHeadSha,
        primarySha,
      );
      assert.equal(
        (JSON.parse(wtRow.value) as { lastCheckedHeadSha?: string }).lastCheckedHeadSha,
        worktreeSha,
      );
    } finally {
      db.close();
    }

    // Zero code-repo pointer files invariant (`D018`).
    assert.equal(fs.existsSync(path.join(codeRepo, ".wikiwiz")), false);
    assert.equal(fs.existsSync(path.join(worktreeDir, ".wikiwiz")), false);

    // WOS-189: SessionStart Tripwire Map includes exact resolved `workspace_path` and stays <= 250 tokens.
    assert.ok(
      primaryInjected[0].systemMessage.systemMessage.includes(`workspace_path: "${managedVault}"`),
      `managed-separate primary SessionStart must surface workspace_path: ${primaryInjected[0].systemMessage.systemMessage}`,
    );
    assert.ok(
      wtInjected[0].systemMessage.systemMessage.includes(`workspace_path: "${managedVault}"`),
      `managed-separate worktree SessionStart must surface workspace_path: ${wtInjected[0].systemMessage.systemMessage}`,
    );
    assert.ok(
      Math.ceil(Buffer.byteLength(primaryInjected[0].systemMessage.systemMessage, "utf8") / 4) <= 250,
    );
    assert.ok(
      Math.ceil(Buffer.byteLength(wtInjected[0].systemMessage.systemMessage, "utf8") / 4) <= 250,
    );
  });
});

describe("WOS-189 — CLI subprocess triage & pre-proposal guardrail conformance", () => {
  function runMcpWikiWizCheck(
    fixture: LifecycleFixture,
    workspacePathArg: string,
    checkArgs: Record<string, unknown>,
  ): Record<string, unknown> {
    const input = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          clientInfo: { name: "wos189-triage-cli", version: "1.0.0" },
          _meta: { sessionId: "mcp-triage-session" },
        },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "wikiwiz_check",
          arguments: { ...checkArgs, workspace_path: workspacePathArg },
          _meta: { sessionId: "mcp-triage-session" },
        },
      }),
    ]
      .join("\n")
      .concat("\n");

    const run = spawnSync(process.execPath, [CLI_PATH, "mcp"], {
      cwd: fixture.home,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      input: Buffer.from(input, "utf8"),
      env: buildIsolatedHookEnv(fixture),
    });
    assert.equal(run.status, 0, `wikiwiz mcp exited ${String(run.status)}: ${run.stderr}`);
    const frames = run.stdout
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { id?: number; result?: Record<string, unknown> });
    const response = frames.find((frame) => frame.id === 2)?.result;
    assert.ok(response !== undefined, `missing tools/call response: ${run.stdout}`);
    assert.notEqual(response["isError"], true, `wikiwiz_check returned error: ${JSON.stringify(response)}`);
    return response;
  }

  it("enforces once-per-session wikiwiz_check on tracker triage mutations (direct + Antigravity wrapped), unlocks via MCP wikiwiz_check, and keeps read-only tools zero-friction", (t) => {
    const fixture = seedLifecycleVault(t);

    // 1. SessionStart Tripwire Map includes exact resolved `workspace_path` and stays <= 250 tokens.
    const startOut = parseJsonRun(
      runHook(fixture, "session-start", "antigravity", {
        hookEventName: "SessionStart",
        conversationId: "conv-wos189-triage",
        cwd: fixture.dir,
        workspacePaths: [fixture.dir],
      }),
    );
    const injected = startOut["injectSteps"] as Array<{ systemMessage: { systemMessage: string } }>;
    const tripwireText = injected[0].systemMessage.systemMessage;
    assert.ok(
      tripwireText.includes(`workspace_path: "${fixture.dir}"`),
      `in-repo SessionStart must include resolved workspace_path: ${tripwireText}`,
    );
    assert.ok(
      Math.ceil(Buffer.byteLength(tripwireText, "utf8") / 4) <= 250,
      `SessionStart map exceeded 250 tokens: ${tripwireText}`,
    );

    // 2. Read-only tracker tools NEVER block (`D008 pre_execute_unguarded_zero_friction: true`).
    for (const readTool of ["ListIssues", "RetrieveEntities", "ListProjects", "ListTeams"]) {
      const agyRead = parseJsonRun(
        runHook(fixture, "pre-tool-use", "antigravity", {
          hookEventName: "PreToolUse",
          conversationId: "conv-wos189-triage",
          cwd: fixture.dir,
          workspacePaths: [fixture.dir],
          toolCall: {
            id: `tc-read-${readTool}`,
            name: "call_mcp_tool",
            args: {
              ServerName: "linear_linear",
              ToolName: readTool,
              Arguments: { team: "WizOS" },
            },
          },
        }),
      );
      assert.deepEqual(agyRead, { decision: "allow" }, `Antigravity ${readTool} must allow`);

      const claudeRead = runHook(fixture, "pre-tool-use", "claude-code", {
        hook_event_name: "PreToolUse",
        session_id: "claude-wos189-read",
        cwd: fixture.dir,
        tool_name: `mcp__linear_linear__${readTool}`,
        tool_input: { team: "WizOS" },
      });
      assert.equal(claudeRead.status, 0, claudeRead.stderr);
      assert.equal(claudeRead.stdout, "", `Claude ${readTool} must silently allow`);
    }

    // 3. First triage mutations across separate vaults/sessions deny once naming `wikiwiz_check` + `workspace_path`.
    const mutationMatrix = [
      {
        label: "Antigravity UpdateIssue",
        harness: "antigravity",
        makePayload: (dir: string, sid: string) => ({
          hookEventName: "PreToolUse",
          conversationId: sid,
          cwd: dir,
          workspacePaths: [dir],
          toolCall: {
            id: "tc-update",
            name: "call_mcp_tool",
            args: {
              ServerName: "linear_linear",
              ToolName: "UpdateIssue",
              Arguments: { id: "WOS-189", state: "In Progress" },
            },
          },
        }),
      },
      {
        label: "Antigravity PostComment",
        harness: "antigravity",
        makePayload: (dir: string, sid: string) => ({
          hookEventName: "PreToolUse",
          conversationId: sid,
          cwd: dir,
          workspacePaths: [dir],
          toolCall: {
            id: "tc-comment",
            name: "call_mcp_tool",
            args: {
              ServerName: "linear_linear",
              ToolName: "PostComment",
              Arguments: { issueId: "WOS-189", body: "Proposed architecture change" },
            },
          },
        }),
      },
      {
        label: "Antigravity BulkUpdateIssue",
        harness: "antigravity",
        makePayload: (dir: string, sid: string) => ({
          hookEventName: "PreToolUse",
          conversationId: sid,
          cwd: dir,
          workspacePaths: [dir],
          toolCall: {
            id: "tc-bulk",
            name: "call_mcp_tool",
            args: {
              ServerName: "linear_linear",
              ToolName: "BulkUpdateIssue",
              Arguments: { ids: ["WOS-189", "WOS-174"] },
            },
          },
        }),
      },
      {
        label: "Claude direct CreateIssue",
        harness: "claude-code",
        makePayload: (dir: string, sid: string) => ({
          hook_event_name: "PreToolUse",
          session_id: sid,
          cwd: dir,
          tool_name: "mcp__linear_linear__CreateIssue",
          tool_input: { team: "WizOS", title: "[Triage] Defect" },
        }),
      },
    ] as const;

    for (const item of mutationMatrix) {
      const vault = seedLifecycleVault(t);
      const sid = `wos189-${item.label.replace(/\s+/gu, "-").toLowerCase()}`;
      const payload = item.makePayload(vault.dir, sid);

      const deniedRun = runHook(vault, "pre-tool-use", item.harness, payload);
      const deniedJson = parseJsonRun(deniedRun);
      const reason =
        item.harness === "antigravity"
          ? (() => {
              assert.equal(deniedJson["decision"], "deny", `${item.label} must deny`);
              return String(deniedJson["reason"] ?? "");
            })()
          : (() => {
              const out = deniedJson["hookSpecificOutput"] as {
                permissionDecision: string;
                permissionDecisionReason: string;
              };
              assert.equal(out.permissionDecision, "deny", `${item.label} must deny`);
              return out.permissionDecisionReason;
            })();
      assert.match(reason, /wikiwiz_check/u, `${item.label} denial must name wikiwiz_check`);
      assert.ok(
        reason.includes(`workspace_path: "${vault.dir}"`),
        `${item.label} denial must include workspace_path: ${reason}`,
      );
      assert.equal(reason.includes("{"), false, "WOS-56: denial must avoid JSON braces");
    }

    // 4. Running `wikiwiz_check` via global `wikiwiz mcp` (using the exact `workspace_path` from SessionStart)
    //    unlocks subsequent triage mutations across processes with 0 denials!
    const preCheckedVault = seedLifecycleVault(t);
    runMcpWikiWizCheck(preCheckedVault, preCheckedVault.dir, {
      scopes: ["domain:fixture"],
      plan_summary: "Pre-triage context audit before updating issue",
    });

    const allowedAfterCheck = parseJsonRun(
      runHook(preCheckedVault, "pre-tool-use", "antigravity", {
        hookEventName: "PreToolUse",
        conversationId: "conv-after-mcp-check",
        cwd: preCheckedVault.dir,
        workspacePaths: [preCheckedVault.dir],
        toolCall: {
          id: "tc-update-after-check",
          name: "call_mcp_tool",
          args: {
            ServerName: "linear_linear",
            ToolName: "UpdateIssue",
            Arguments: { id: "WOS-189", state: "In Progress" },
          },
        },
      }),
    );
    assert.deepEqual(allowedAfterCheck, { decision: "allow" });
  });

  it("scopes post-edit commit gate per linked worktree via the WOS-174 seam", (t) => {
    const fixture = seedLifecycleVault(t);
    const wtA = path.join(fixture.dir, ".worktrees", "wos-a");
    const wtB = path.join(fixture.dir, ".worktrees", "wos-b");
    execFileSync("git", ["-C", fixture.dir, "worktree", "add", "-q", wtA, "-b", "wos-a"], {
      encoding: "utf8",
    });
    execFileSync("git", ["-C", fixture.dir, "worktree", "add", "-q", wtB, "-b", "wos-b"], {
      encoding: "utf8",
    });

    // Cover `wrangler.jsonc` guardrail via MCP `wikiwiz_check` so the edit in Worktree A passes.
    runMcpWikiWizCheck(fixture, fixture.dir, {
      paths: ["wrangler.jsonc"],
      plan_summary: "Edit wrangler.jsonc in Worktree A",
    });

    const editA = parseJsonRun(
      runHook(fixture, "pre-tool-use", "antigravity", {
        hookEventName: "PreToolUse",
        conversationId: "conv-wt-a",
        cwd: wtA,
        workspacePaths: [wtA],
        toolCall: {
          id: "tc-edit-a",
          name: "write_file",
          args: { Path: path.join(wtA, "wrangler.jsonc") },
        },
      }),
    );
    assert.deepEqual(editA, { decision: "allow" });

    // Sibling Worktree B committing its own work is NOT blocked by Worktree A's unchecked edit.
    const commitB = parseJsonRun(
      runHook(fixture, "pre-tool-use", "antigravity", {
        hookEventName: "PreToolUse",
        conversationId: "conv-wt-b",
        cwd: wtB,
        workspacePaths: [wtB],
        toolCall: {
          id: "tc-commit-b",
          name: "run_command",
          args: { CommandLine: "git commit -m 'worktree B commit'" },
        },
      }),
    );
    assert.deepEqual(commitB, { decision: "allow" });

    // Worktree A itself IS blocked until its post-edit `wikiwiz_check` runs.
    const commitADenied = parseJsonRun(
      runHook(fixture, "pre-tool-use", "antigravity", {
        hookEventName: "PreToolUse",
        conversationId: "conv-wt-a",
        cwd: wtA,
        workspacePaths: [wtA],
        toolCall: {
          id: "tc-commit-a",
          name: "run_command",
          args: { CommandLine: "git commit -m 'worktree A commit'" },
        },
      }),
    );
    assert.equal(commitADenied["decision"], "deny");
    assert.match(String(commitADenied["reason"] ?? ""), /wrangler\.jsonc/u);
    assert.equal(String(commitADenied["reason"] ?? "").includes("wt:"), false);

    // Post-edit `wikiwiz_check` clears Worktree A's pending commit gate cleanly.
    runMcpWikiWizCheck(fixture, fixture.dir, {
      paths: ["wrangler.jsonc"],
      plan_summary: "Edit wrangler.jsonc in Worktree A",
      changes_summary: "Updated wrangler config",
    });

    const commitAAllowed = parseJsonRun(
      runHook(fixture, "pre-tool-use", "antigravity", {
        hookEventName: "PreToolUse",
        conversationId: "conv-wt-a",
        cwd: wtA,
        workspacePaths: [wtA],
        toolCall: {
          id: "tc-commit-a-2",
          name: "run_command",
          args: { CommandLine: "git commit -m 'worktree A commit'" },
        },
      }),
    );
    assert.deepEqual(commitAAllowed, { decision: "allow" });
  });
});
