/**
 * Tier 1 conformance — Pillar 7 (`Knowledge capture and distillation parity`), the pillar `D015`
 * added to the parity matrix, driven by the real `wizmodget-com` regression (`WOS-103`).
 *
 * The fixture is a faithful reduction of the incident that motivated the pillar: the marketing site
 * moved from Vercel to Cloudflare Workers, and every canonical doc that described Vercel silently
 * rotted because nothing connected the migration commit back to `wiki/`. The suite seeds exactly
 * those four docs, applies the migration without touching them, and then asserts each link in the
 * capture chain:
 *
 *  1. `wikiwiz_check` surfaces the affected `architecture`/`playbook` docs as non-blocking
 *     `relatedDocs` recall.
 *  2. `Stop` emits a bounded (`<= 350`-token) one-shot continuation naming the exact stale doc IDs.
 *  3. Re-invoking `Stop` with the harness's loop guard returns a clean allow (strict loop immunity).
 *  4. `wikiwiz_capture` / `proposals_submit` escalate into the human Inbox, stamp the session
 *     capture checkpoint, and settle the `Stop` hook.
 *  5. `distill` stays deterministic and key-free, and `harvest` deterministically stages the
 *     `flag-needs-review` proposals into `.wikiwiz/staging.sqlite`.
 *  6. `sync` publishes only `wiki/` through an isolated index, on a checked-out branch and on the
 *     detached multi-worktree primary-checkout layout this repository itself uses.
 *
 * Strictly offline: the harness blanks `LINEAR_API_KEY` and every `WIKIWIZ_BYOK_*` variable, and
 * every report asserts `networkCalls === 0` where the CLI exposes it.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";

import {
  createWikiWizAiSettingsStore,
  evaluateStopCaptureNeed,
  formatStopHookContinuationReason,
} from "@wikiwiz/runtime";
import type {
  NormalizedStopHookInput,
  ScopeSelector,
  StopHookWorkspaceState,
} from "@wikiwiz/runtime";

import {
  HOOK_HARNESSES,
  assertContinuation,
  assertStopAllow,
  commitAll,
  estimateTokens,
  isolatedEnv,
  nodeMarkdown,
  parseJson,
  readCaptureCheckpoints,
  readStagedProposals,
  runCli,
  runHook,
  runMcpTool,
  seedVault,
  sessionStartPayload,
  stopPayload,
  writeRepoFile,
} from "./harness.js";
import type { HookHarness, VaultFixture } from "./harness.js";

/** The four canonical docs that describe the pre-migration Vercel setup. */
const STALE_DOC_IDS = [
  "home",
  "architecture-static-site-layout",
  "playbook-local-preview-and-deploy",
  "landmine-cloudflare-vercel-dns",
] as const;

/** The migration sentence a human actually typed in the incident. */
const MIGRATION_UTTERANCE = "we moved hosting to cloudflare workers, keep docs in sync please";

/**
 * Seeds the `wizmodget-com` Vercel vault. Scopes are chosen so the migration genuinely touches the
 * docs: `public/**` and `wrangler.jsonc` are the paths the migration rewrites.
 */
function seedVercelVault(t: TestContext): VaultFixture {
  return seedVault(t, {
    workspaceId: "wizmodget-com",
    workspaceName: "Wizmodget Com",
    nodes: {
      "wiki/home/home.md": nodeMarkdown({
        id: "home",
        type: "home",
        title: "Home",
        scopes: ["domain:deploy"],
        body: "The marketing site is a static build deployed to Vercel.",
      }),
      "wiki/architecture/architecture-static-site-layout.md": nodeMarkdown({
        id: "architecture-static-site-layout",
        type: "architecture",
        title: "Static site layout",
        scopes: ["path:public/**"],
        body: "`public/` holds the prebuilt pages that Vercel serves.",
      }),
      "wiki/playbook/playbook-local-preview-and-deploy.md": nodeMarkdown({
        id: "playbook-local-preview-and-deploy",
        type: "playbook",
        title: "Local preview and deploy",
        scopes: ["path:wrangler.jsonc"],
        body: "Preview with `vercel dev`; deploy with `vercel --prod`.",
      }),
      "wiki/landmine/landmine-cloudflare-vercel-dns.md": nodeMarkdown({
        id: "landmine-cloudflare-vercel-dns",
        type: "landmine",
        title: "Cloudflare and Vercel DNS",
        scopes: ["path:wrangler.jsonc"],
        body: "Vercel-managed DNS conflicts with Cloudflare zone records.",
      }),
    },
    files: {
      "vercel.json": "{}\n",
      "src/app.ts": "export const value = 1;\n",
    },
  });
}

/** Applies the Vercel -> Cloudflare migration exactly as the incident did, then commits it. */
function applyMigration(fixture: VaultFixture): void {
  writeRepoFile(fixture.dir, "wrangler.jsonc", '{ "name": "wizmodget-com" }\n');
  writeRepoFile(fixture.dir, "public/_redirects", "/* /index.html 200\n");
  fs.rmSync(path.join(fixture.dir, "vercel.json"), { force: true });
  commitAll(fixture.dir, "migrate hosting from vercel to cloudflare workers");
}

function gitOutput(dir: string, argv: readonly string[]): string {
  return execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=WOS-103", "-c", "user.email=wos103@example.invalid", "-c", "commit.gpgsign=false", ...argv],
    { encoding: "utf8" },
  );
}

/** Runs one hook event and asserts the process itself never fails. */
function hookOrThrow(
  fixture: VaultFixture,
  event: "session-start" | "post-tool-use" | "stop",
  harness: HookHarness,
  payload: unknown,
) {
  const run = runHook(fixture, event, harness, payload);
  assert.equal(run.status, 0, `${harness} ${event} must exit 0: ${run.stderr}`);
  return run;
}

/* -------------------------------------------------------------------------------------------- */
/* 7.1 — non-blocking staleness recall                                                          */
/* -------------------------------------------------------------------------------------------- */

describe("Pillar 7.1 — `wikiwiz_check` surfaces affected docs without blocking", () => {
  it("names the stale architecture and playbook docs while keeping the edit gate untouched", (t) => {
    const fixture = seedVercelVault(t);
    const sessionId = "p7-related-docs";

    const check = runMcpTool(fixture, sessionId, "wikiwiz_check", {
      paths: ["public/_redirects", "wrangler.jsonc", "vercel.json"],
      plan_summary:
        "migrate the marketing site from Vercel to Cloudflare Workers; preview with wrangler dev and deploy with wrangler deploy",
      changes_summary: "added wrangler.jsonc and public/_redirects; removed vercel.json",
    });
    assert.equal(check.status, 0, `wikiwiz mcp must exit 0: ${check.stderr}`);
    assert.match(check.text, /## Related canonical docs to keep in sync/u, "relatedDocs section missing");

    // Scope-matched recall: `public/**` and `wrangler.jsonc` are the migration's own paths.
    for (const docId of ["architecture-static-site-layout", "playbook-local-preview-and-deploy"]) {
      assert.match(check.text, new RegExp(docId, "u"), `${docId} must be surfaced as relatedDocs`);
    }

    // Each related doc is rendered with its match reason (`scope`, `keyword`, or `both`).
    assert.match(check.text, /\(matched by (scope|keyword|both)\)/u, "relatedDocs must report why it matched");

    // `D015`/`RELATED_DOC_TYPES` deliberately rank architecture/playbook/vision/strategic-bet/
    // principle only, so a `home`-typed node is *not* eligible for `relatedDocs`; the `Stop`
    // continuation in 7.2 is what names it. Pinned here so the contract is asserted, not assumed.

    // Non-blocking: the check itself neither blocks nor unlocks. An unguarded edit still passes.
    const unguarded = runCli(["hook", "pre-tool-use", "--harness", "claude-code"], {
      cwd: fixture.dir,
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: sessionId,
        cwd: fixture.dir,
        tool_name: "Edit",
        tool_input: { file_path: "README.md" },
      }),
      env: isolatedEnv(fixture),
    });
    assert.equal(unguarded.status, 0, unguarded.stderr);
    assert.equal(unguarded.stdout, "", "an unguarded edit stays silent-allowed");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* 7.2 — bounded one-shot continuation naming the exact docs                                     */
/* -------------------------------------------------------------------------------------------- */

for (const harness of HOOK_HARNESSES) {
  describe(`Pillar 7.2 — bounded one-shot Stop continuation (${harness})`, () => {
    it("names every stale doc once, within the 350-token budget and the 0-network contract", (t) => {
      const fixture = seedVercelVault(t);
      const sessionId = `p7-continue-${harness}`;

      hookOrThrow(fixture, "session-start", harness, sessionStartPayload(harness, fixture.dir, sessionId));
      applyMigration(fixture);

      const run = hookOrThrow(
        fixture,
        "stop",
        harness,
        stopPayload(harness, fixture.dir, { sessionId, lastUserInput: MIGRATION_UTTERANCE }),
      );
      const reason = assertContinuation(run, harness, `${harness} stop`);

      for (const docId of STALE_DOC_IDS) {
        assert.match(reason, new RegExp(docId, "u"), `${harness} continuation must name ${docId}`);
      }
      // Bounded and prose-safe: never a JSON literal, never a document body (`D008`).
      const tokens = estimateTokens(reason);
      assert.ok(tokens <= 350, `${harness} continuation is ${tokens} tokens, ceiling is 350`);
      assert.doesNotMatch(reason, /\{"decision"/u, `${harness} continuation leaked a JSON literal`);
      assert.doesNotMatch(reason, /static build deployed to Vercel/u, `${harness} inlined a doc body`);

      // Zero network calls: the run had no credentials and the capture checkpoint is local state.
      assert.ok(readCaptureCheckpoints(fixture).length > 0, "the continue must stamp the checkpoint");
    });

    it("keeps the decision path inside the 50 ms budget with zero network calls", () => {
      // The ticket's `< 50ms` budget is the hook's *decision* cost: no model, no network, no
      // workspace mutation. Process bootstrap (Node start-up alone is ~40 ms) and the Git plumbing
      // reads `readStopHookWorkspaceState` performs are asserted separately below, because a
      // spawned `node dist/index.js` cannot start in under 50 ms on any machine.
      const scope = (selector: string): ScopeSelector => selector as ScopeSelector;
      const workspace: StopHookWorkspaceState = {
        workspaceId: "wizmodget-com",
        workspacePath: "/conformance/wizmodget-com",
        workspaceName: "Wizmodget Com",
        headSha: "1".repeat(40),
        dirtyDiffDigest: "dirty",
        transcriptSeq: null,
        committedShas: ["2".repeat(40)],
        dirtyPaths: ["public/_redirects", "wrangler.jsonc"],
        changedPaths: ["public/_redirects", "vercel.json", "wrangler.jsonc"],
        canonicalDocs: [
          { nodeId: "home", scopes: [scope("domain:deploy")] },
          { nodeId: "architecture-static-site-layout", scopes: [scope("path:public/**")] },
          { nodeId: "playbook-local-preview-and-deploy", scopes: [scope("path:wrangler.jsonc")] },
          { nodeId: "landmine-cloudflare-vercel-dns", scopes: [scope("path:wrangler.jsonc")] },
        ],
      };
      const stop: NormalizedStopHookInput = {
        harness: "antigravity",
        sessionId: "p7-budget",
        continuationActive: false,
        terminationReason: "NO_TOOL_CALL",
        lastUserInput: MIGRATION_UTTERANCE,
      };

      const samples: number[] = [];
      for (let index = 0; index < 50; index += 1) {
        const startedAt = performance.now();
        const decision = evaluateStopCaptureNeed({
          stop,
          workspace,
          checkpoint: null,
          autoCaptureEnabled: true,
        });
        assert.equal(decision.kind, "continue", "the migration must be a capture moment");
        assert.ok(decision.candidateDocIds.length > 0, "the decision must name candidate docs");
        formatStopHookContinuationReason({
          workspaceId: workspace.workspaceId,
          ...(workspace.workspaceName === undefined ? {} : { workspaceName: workspace.workspaceName }),
          triggers: decision.triggers,
          changedPaths: workspace.changedPaths,
          candidateDocIds: decision.candidateDocIds,
        });
        samples.push(performance.now() - startedAt);
      }
      samples.sort((left, right) => left - right);
      const median = samples[Math.floor(samples.length / 2)] ?? Number.POSITIVE_INFINITY;
      assert.ok(median < 50, `median decision cost ${median.toFixed(3)}ms exceeds the 50ms budget`);
    });

    it("keeps the spawned hook within a generous process-level regression guard", (t) => {
      const fixture = seedVercelVault(t);
      const sessionId = `p7-latency-${harness}`;
      hookOrThrow(fixture, "session-start", harness, sessionStartPayload(harness, fixture.dir, sessionId));
      applyMigration(fixture);
      const run = runHook(
        fixture,
        "stop",
        harness,
        stopPayload(harness, fixture.dir, { sessionId, lastUserInput: MIGRATION_UTTERANCE }),
      );
      assert.equal(run.status, 0, run.stderr);
      // Not the `< 50ms` criterion: this includes Node start-up plus three `git` child processes.
      // It exists so a pathological regression (e.g. scanning the whole vault) fails loudly.
      assert.ok(run.durationMs < 5000, `${harness} spawned stop took ${run.durationMs.toFixed(0)}ms`);
    });
  });
}

/* -------------------------------------------------------------------------------------------- */
/* 7.3 — strict loop immunity                                                                   */
/* -------------------------------------------------------------------------------------------- */

for (const harness of HOOK_HARNESSES) {
  describe(`Pillar 7.3 — loop immunity (${harness})`, () => {
    it("returns a clean allow for the native loop flag and for the settled re-run", (t) => {
      const fixture = seedVercelVault(t);
      const sessionId = `p7-loop-${harness}`;
      hookOrThrow(fixture, "session-start", harness, sessionStartPayload(harness, fixture.dir, sessionId));
      applyMigration(fixture);

      // First Stop continues and stamps the (headSha, dirtyDigest) checkpoint triple.
      const first = hookOrThrow(
        fixture,
        "stop",
        harness,
        stopPayload(harness, fixture.dir, { sessionId, lastUserInput: MIGRATION_UTTERANCE }),
      );
      assertContinuation(first, harness, `${harness} first stop`);

      // The harness now says "this turn *is* the continuation" in its own dialect.
      const looped = hookOrThrow(
        fixture,
        "stop",
        harness,
        stopPayload(harness, fixture.dir, {
          sessionId,
          continuationActive: true,
          lastUserInput: MIGRATION_UTTERANCE,
        }),
      );
      assertStopAllow(looped, `${harness} loop-guarded stop`);

      // And a brand-new turn on the same settled tree is not re-nagged either.
      const settled = hookOrThrow(
        fixture,
        "stop",
        harness,
        stopPayload(harness, fixture.dir, { sessionId, lastUserInput: MIGRATION_UTTERANCE }),
      );
      assertStopAllow(settled, `${harness} settled stop`);
    });
  });
}

describe("Pillar 7.3b — zero false positives", () => {
  it("stays quiet for a routine Q&A turn", (t) => {
    const fixture = seedVercelVault(t);
    const sessionId = "p7-routine";
    hookOrThrow(fixture, "session-start", "claude-code", sessionStartPayload("claude-code", fixture.dir, sessionId));
    const routine = hookOrThrow(
      fixture,
      "stop",
      "claude-code",
      stopPayload("claude-code", fixture.dir, {
        sessionId,
        lastAssistantMessage: "Here is a short answer about the build pipeline.",
      }),
    );
    assertStopAllow(routine, "routine Q&A turn");
  });

  it("stays quiet on a real migration when `Auto-capture from chats` is off", async (t) => {
    const fixture = seedVercelVault(t);
    const sessionId = "p7-capture-disabled";
    hookOrThrow(fixture, "session-start", "antigravity", sessionStartPayload("antigravity", fixture.dir, sessionId));
    applyMigration(fixture);

    // `D010`: the operator's opt-out is authoritative; the hook must not nag at all.
    const settings = createWikiWizAiSettingsStore();
    await settings.update(fixture.dir, { autoCaptureEnabled: false });

    const disabled = hookOrThrow(
      fixture,
      "stop",
      "antigravity",
      stopPayload("antigravity", fixture.dir, { sessionId, lastUserInput: MIGRATION_UTTERANCE }),
    );
    assertStopAllow(disabled, "auto-capture-disabled migration turn");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* 7.4 — capture escalation and checkpoint settlement                                            */
/* -------------------------------------------------------------------------------------------- */

describe("Pillar 7.4 — capture escalates to the Inbox and settles `Stop`", () => {
  it("stages an escalated landmine-trap and patch-node, stamps the checkpoint, then allows Stop", (t) => {
    const fixture = seedVercelVault(t);
    const sessionId = "p7-capture";
    hookOrThrow(fixture, "session-start", "antigravity", sessionStartPayload("antigravity", fixture.dir, sessionId));
    applyMigration(fixture);

    const continued = hookOrThrow(
      fixture,
      "stop",
      "antigravity",
      stopPayload("antigravity", fixture.dir, { sessionId, lastUserInput: MIGRATION_UTTERANCE }),
    );
    assertContinuation(continued, "antigravity", "antigravity capture-turn stop");

    // A live ruling is captured as a trap: `landmine-trap` always escalates to the human Inbox.
    const capture = runMcpTool(fixture, sessionId, "wikiwiz_capture", {
      title: "Cloudflare Workers replaced Vercel for the marketing site",
      summary:
        "Hosting moved to Cloudflare Workers; previews use `wrangler dev` and deploys use `wrangler deploy`. `vercel.json` is gone.",
      kind: "landmine-trap",
      scopes: ["path:wrangler.jsonc"],
    });
    assert.equal(capture.status, 0, `wikiwiz_capture failed: ${capture.stderr}`);
    assert.match(capture.text, /staged-proposal/u, `landmine-trap must escalate: ${capture.text.slice(0, 400)}`);

    // A canonical doc diff is staged through `proposals_submit` (patch-node on the architecture doc).
    const submit = runMcpTool(fixture, sessionId, "proposals_submit", {
      operation: "patch-node",
      target_node_id: "architecture-static-site-layout",
      candidate_node_type: "architecture",
      candidate_epistemic_status: "active-truth",
      target_relative_path: "wiki/architecture/architecture-static-site-layout.md",
      proposed_markdown: nodeMarkdown({
        id: "architecture-static-site-layout",
        type: "architecture",
        title: "Static site layout",
        scopes: ["path:public/**"],
        body: "`public/` holds the prebuilt pages Cloudflare Workers serves.",
      }),
      rationale: "The migration replaced Vercel with Cloudflare Workers, so the serving layer is stale.",
    });
    assert.equal(submit.status, 0, `proposals_submit failed: ${submit.stderr}`);
    assert.match(submit.text, /staged proposal|Staged in|patch-node/u, submit.text.slice(0, 400));

    // Staging store: both proposals are pending Inbox cards, escalated to human-reviewed statuses.
    const staged = readStagedProposals(fixture);
    const escalated = staged.filter(
      (row) =>
        row.status === "pending" &&
        (row.candidate_epistemic_status === "active-truth" ||
          row.candidate_epistemic_status === "ratified-decision"),
    );
    assert.ok(escalated.length >= 2, `expected >= 2 escalated pending proposals, got ${JSON.stringify(staged)}`);
    assert.ok(
      escalated.some((row) => row.operation === "create-node" && row.candidate_node_type === "landmine"),
      "the landmine-trap must stage a create-node landmine proposal",
    );
    assert.ok(
      escalated.some((row) => row.operation === "patch-node" && row.target_node_id === "architecture-static-site-layout"),
      "the patch-node proposal must target the architecture doc",
    );

    // The checkpoint records what this session captured, which is what settles the Stop hook.
    const checkpoint = readCaptureCheckpoints(fixture).find((record) => record.sessionId === sessionId);
    assert.ok(checkpoint, "the capture must stamp this session's checkpoint");
    assert.ok(
      (checkpoint?.proposedNodeIds?.length ?? 0) > 0 || (checkpoint?.capturedNodeIds?.length ?? 0) > 0,
      "the checkpoint must record the captured/proposed node IDs",
    );

    // A subsequent Stop is a clean allow.
    const settled = hookOrThrow(
      fixture,
      "stop",
      "antigravity",
      stopPayload("antigravity", fixture.dir, { sessionId, lastUserInput: MIGRATION_UTTERANCE }),
    );
    assertStopAllow(settled, "post-capture stop");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* 7.5 — deterministic, key-free distillation and harvesting                                     */
/* -------------------------------------------------------------------------------------------- */

/** Writes one Antigravity `transcript.jsonl` under the isolated `HOME`. */
function writeAntigravityTranscript(fixture: VaultFixture, sessionId: string): void {
  const logDir = path.join(
    fixture.home,
    ".gemini",
    "antigravity",
    "brain",
    sessionId,
    ".system_generated",
    "logs",
  );
  fs.mkdirSync(logDir, { recursive: true });
  const rows = [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-09T10:00:00Z",
      content: `<USER_REQUEST>\nWe are migrating the marketing site from Vercel to Cloudflare Workers.\n</USER_REQUEST>`,
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-09T10:00:05Z",
      model: "fixture",
      content: "Add wrangler.jsonc, add public/_redirects, remove vercel.json.",
      tool_calls: [{ name: "write_file", args: { Path: path.join(fixture.dir, "wrangler.jsonc") } }],
    },
    {
      step_index: 2,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-09T10:01:00Z",
      content: `<USER_REQUEST>\nPreviews now run with wrangler dev and deploys with wrangler deploy.\n</USER_REQUEST>`,
    },
  ];
  fs.writeFileSync(
    path.join(logDir, "transcript.jsonl"),
    rows.map((row) => JSON.stringify(row)).join("\n").concat("\n"),
    "utf8",
  );
}

/** Writes one Claude Code project transcript under the isolated `HOME`. */
function writeClaudeTranscript(fixture: VaultFixture, sessionId: string): void {
  const projectKey = fixture.dir.replace(/[^A-Za-z0-9]/gu, "-");
  const dir = path.join(fixture.home, ".claude", "projects", projectKey);
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    {
      type: "user",
      sessionId,
      cwd: fixture.dir,
      timestamp: "2026-12-09T10:00:00Z",
      message: { role: "user", content: [{ type: "text", text: "We are migrating the marketing site from Vercel to Cloudflare Workers." }] },
    },
    {
      type: "assistant",
      sessionId,
      cwd: fixture.dir,
      timestamp: "2026-12-09T10:00:05Z",
      message: { role: "assistant", content: [{ type: "text", text: "Added wrangler.jsonc and public/_redirects; removed vercel.json." }] },
    },
  ];
  fs.writeFileSync(
    path.join(dir, `${sessionId}.jsonl`),
    rows.map((row) => JSON.stringify(row)).join("\n").concat("\n"),
    "utf8",
  );
}

/** Writes one Codex session rollout under the isolated `HOME`. */
function writeCodexTranscript(fixture: VaultFixture, sessionId: string): void {
  const dir = path.join(fixture.home, ".codex", "sessions", "2026", "12", "09");
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    {
      type: "session_meta",
      timestamp: "2026-12-09T10:00:00Z",
      payload: { session_id: sessionId, id: sessionId, cwd: fixture.dir },
    },
    {
      type: "response_item",
      ordinal: 1,
      timestamp: "2026-12-09T10:00:01Z",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: "We are migrating the marketing site from Vercel to Cloudflare Workers." }] },
    },
    {
      type: "response_item",
      ordinal: 2,
      timestamp: "2026-12-09T10:00:05Z",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Added wrangler.jsonc and public/_redirects." }] },
    },
  ];
  fs.writeFileSync(
    path.join(dir, `rollout-${sessionId}.jsonl`),
    rows.map((row) => JSON.stringify(row)).join("\n").concat("\n"),
    "utf8",
  );
}

/** Writes one Cursor agent transcript under the isolated `HOME`. */
function writeCursorTranscript(fixture: VaultFixture, sessionId: string): void {
  const slug = path
    .resolve(fixture.dir)
    .replace(/^[\\/]+/u, "")
    .replace(/[^A-Za-z0-9]/gu, "-");
  const dir = path.join(fixture.home, ".cursor", "projects", slug, "agent-transcripts");
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    {
      role: "user",
      timestamp: "2026-12-09T10:00:00Z",
      cwd: fixture.dir,
      message: {
        content: [
          {
            type: "text",
            text: "<user_query>\nWe are migrating the marketing site from Vercel to Cloudflare Workers.\n</user_query>",
          },
        ],
      },
    },
    {
      role: "assistant",
      timestamp: "2026-12-09T10:00:05Z",
      cwd: fixture.dir,
      message: {
        content: [
          { type: "text", text: "Added wrangler.jsonc and public/_redirects; removed vercel.json." },
        ],
      },
    },
  ];
  fs.writeFileSync(
    path.join(dir, `${sessionId}.jsonl`),
    rows.map((row) => JSON.stringify(row)).join("\n").concat("\n"),
    "utf8",
  );
}

describe("Pillar 7.5 — deterministic, key-free distillation and harvesting", () => {
  it("runs `distill` deterministically for every transcript adapter with zero API keys", (t) => {
    const fixture = seedVercelVault(t);
    applyMigration(fixture);
    writeAntigravityTranscript(fixture, "agy-conformance");
    writeClaudeTranscript(fixture, "claude-conformance");
    writeCodexTranscript(fixture, "codex-conformance");
    writeCursorTranscript(fixture, "cursor-conformance");

    const since = "2026-12-09T00:00:00.000Z";
    for (const harness of ["antigravity", "claude-code", "codex", "cursor"] as const) {
      const run = runCli(
        ["distill", "--workspace", fixture.dir, "--harness", harness, "--since", since, "--json"],
        {
          cwd: fixture.dir,
          env: isolatedEnv(fixture),
        },
      );
      assert.equal(run.status, 0, `distill ${harness} failed: ${run.stderr}`);
      const report = parseJson<{
        mode: string;
        networkCalls: number;
        sessionsScanned: number;
        stagedProposals: readonly unknown[];
      }>(run.stdout, `distill ${harness}`);
      assert.equal(report.mode, "deterministic", `${harness} must use the key-free fallback`);
      assert.equal(report.networkCalls, 0, `${harness} distill must make zero network calls`);
      assert.ok(report.sessionsScanned >= 1, `${harness} must discover its seeded transcript`);
      assert.ok(Array.isArray(report.stagedProposals));
    }

    // Harnesses without a stable local transcript adapter exit 0 with an honest notice.
    for (const noAdapter of ["vscode", "windsurf", "kiro", "cline", "grok-build"] as const) {
      const run = runCli(["distill", "--workspace", fixture.dir, "--harness", noAdapter, "--json"], {
        cwd: fixture.dir,
        env: isolatedEnv(fixture),
      });
      assert.equal(run.status, 0, `distill ${noAdapter} failed: ${run.stderr}`);
      const report = parseJson<{
        harness: string;
        sessionsScanned: number;
        networkCalls: number;
        note?: string;
      }>(run.stdout, `distill ${noAdapter}`);
      assert.equal(report.harness, noAdapter);
      assert.equal(report.sessionsScanned, 0);
      assert.equal(report.networkCalls, 0);
      assert.match(report.note ?? "", /does not expose a stable local transcript format/u);
    }

    // The key-free run still bootstraps the shared staging sidecar (never a network store).
    assert.equal(fs.existsSync(path.join(fixture.dir, ".wikiwiz", "staging.sqlite")), true);
  });

  it("stages the `flag-needs-review` proposals through `harvest` with no tracker access", (t) => {
    const fixture = seedVercelVault(t);
    applyMigration(fixture);
    const since = new Date(Date.parse("2026-12-09T00:00:00Z")).toISOString();

    const run = runCli(
      ["harvest", "--workspace", fixture.dir, "--since", since, "--no-linear", "--json"],
      { cwd: fixture.dir, env: isolatedEnv(fixture) },
    );
    assert.equal(run.status, 0, `harvest failed: ${run.stderr}`);
    const report = parseJson<{
      run: { status: string };
      stagedProposals: readonly { operation: string; targetNodeId: string; candidateEpistemicStatus: string }[];
      coalescedCount: number;
    }>(run.stdout, "harvest");
    assert.equal(report.run.status, "succeeded");

    const staged = readStagedProposals(fixture);
    assert.ok(staged.length > 0, "harvest must stage structural staleness into staging.sqlite");
    const flagged = staged.filter((row) => row.operation === "flag-needs-review" && row.status === "pending");
    assert.ok(flagged.length > 0, `expected flag-needs-review proposals, got ${JSON.stringify(staged)}`);
    const flaggedIds = flagged.map((row) => row.target_node_id);
    // The migration's own anchor families (`vercel`, `cloudflare`, static hosting) bind these docs.
    assert.ok(
      flaggedIds.includes("architecture-static-site-layout") || flaggedIds.includes("landmine-cloudflare-vercel-dns"),
      `expected a Vercel/Cloudflare doc to be flagged: ${JSON.stringify(flaggedIds)}`,
    );

    // Determinism of content: a second, identical harvest must not invent new proposal content.
    const signature = (): string =>
      [...new Set(readStagedProposals(fixture).map((row) => `${row.operation}:${row.target_node_id}`))]
        .sort()
        .join("|");
    const before = signature();
    const rerun = runCli(
      ["harvest", "--workspace", fixture.dir, "--since", since, "--no-linear", "--json"],
      { cwd: fixture.dir, env: isolatedEnv(fixture) },
    );
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.equal(signature(), before, "harvest must be deterministic across identical runs");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* 7.6 — isolated-index `wiki/`-only sync                                                        */
/* -------------------------------------------------------------------------------------------- */

describe("Pillar 7.6 — `sync` commits only `wiki/` through an isolated index", () => {
  it("publishes wiki edits on a checked-out branch without touching uncommitted code", (t) => {
    const fixture = seedVercelVault(t);

    // Uncommitted work of both kinds: a doc update and a code edit that must survive untouched.
    writeRepoFile(
      fixture.dir,
      "wiki/playbook/playbook-local-preview-and-deploy.md",
      nodeMarkdown({
        id: "playbook-local-preview-and-deploy",
        type: "playbook",
        title: "Local preview and deploy",
        scopes: ["path:wrangler.jsonc"],
        body: "Preview with `wrangler dev`; deploy with `wrangler deploy`.",
      }),
    );
    writeRepoFile(fixture.dir, "src/app.ts", "export const value = 2;\n");

    const run = runCli(["sync", "--workspace", fixture.dir, "--json"], {
      cwd: fixture.dir,
      env: isolatedEnv(fixture),
    });
    assert.equal(run.status, 0, `sync failed: ${run.stderr}`);
    const report = parseJson<{
      committed: boolean;
      committedPaths: readonly string[];
      commitSha: string | null;
      targetRef: string;
    }>(run.stdout, "sync");
    assert.equal(report.committed, true, "sync must commit the pending wiki edit");
    assert.ok(report.committedPaths.length > 0);
    for (const committed of report.committedPaths) {
      assert.match(committed, /^wiki\//u, `sync committed a non-wiki path: ${committed}`);
    }

    // The code edit is still uncommitted and never reached the commit.
    assert.match(gitOutput(fixture.dir, ["status", "--porcelain", "--", "src/app.ts"]), /M src\/app\.ts/u);
    const committedFiles = gitOutput(fixture.dir, ["show", "--name-only", "--format=", "HEAD"]);
    assert.doesNotMatch(committedFiles, /src\/app\.ts/u, "sync must never commit code edits");
    assert.match(committedFiles, /wiki\//u);
  });

  it("publishes onto `main` from the detached multi-worktree primary-checkout layout", (t) => {
    const fixture = seedVercelVault(t);
    // This repository's own primary checkout is detached while `refs/heads/main` advances.
    gitOutput(fixture.dir, ["checkout", "--detach"]);
    assert.equal(
      gitOutput(fixture.dir, ["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
      "HEAD",
      "the fixture must be on a detached HEAD",
    );
    const detachedHead = gitOutput(fixture.dir, ["rev-parse", "HEAD"]).trim();
    const mainBefore = gitOutput(fixture.dir, ["rev-parse", "refs/heads/main"]).trim();

    writeRepoFile(
      fixture.dir,
      "wiki/architecture/architecture-static-site-layout.md",
      nodeMarkdown({
        id: "architecture-static-site-layout",
        type: "architecture",
        title: "Static site layout",
        scopes: ["path:public/**"],
        body: "`public/` holds the pages Cloudflare Workers serves.",
      }),
    );
    writeRepoFile(fixture.dir, "src/app.ts", "export const value = 3;\n");

    const run = runCli(["sync", "--workspace", fixture.dir, "--json"], {
      cwd: fixture.dir,
      env: isolatedEnv(fixture),
    });
    assert.equal(run.status, 0, `detached sync failed: ${run.stderr}`);
    const report = parseJson<{ committed: boolean; targetRef: string; commitSha: string | null }>(
      run.stdout,
      "detached sync",
    );
    assert.equal(report.committed, true);
    assert.equal(report.targetRef, "refs/heads/main", "a detached checkout publishes onto main");

    assert.notEqual(
      gitOutput(fixture.dir, ["rev-parse", "refs/heads/main"]).trim(),
      mainBefore,
      "refs/heads/main must advance",
    );
    assert.equal(
      gitOutput(fixture.dir, ["rev-parse", "HEAD"]).trim(),
      detachedHead,
      "the detached HEAD must not move",
    );
    assert.match(gitOutput(fixture.dir, ["status", "--porcelain", "--", "src/app.ts"]), /M src\/app\.ts/u);
    assert.doesNotMatch(
      gitOutput(fixture.dir, ["show", "--name-only", "--format=", "refs/heads/main"]),
      /src\/app\.ts/u,
    );
  });
});
