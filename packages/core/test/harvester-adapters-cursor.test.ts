/**
 * Cursor transcript adapter & composite registration tests (`D015`, `D016`, `WOS-113`).
 */

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

import {
  CompositeSessionTrajectorySource,
  CursorTranscriptAdapter,
  defaultTranscriptAdapters,
  encodeCursorProjectKey,
} from "@wikiwiz/core";

const WORKSPACE_ROOT = "/tmp/wikiwiz-wos113-cursor-workspace";
const OTHER_WORKSPACE = "/tmp/wikiwiz-wos113-other-workspace";
const NOW_MS = Date.parse("2026-12-10T12:00:00.000Z");

function at(minutes: number): string {
  return new Date(NOW_MS - 30 * 60_000 + minutes * 60_000).toISOString();
}

async function writeJsonl(filePath: string, rows: readonly unknown[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
}

describe("CursorTranscriptAdapter (WOS-113)", () => {
  it("registers cursor in defaultTranscriptAdapters()", () => {
    const ids = defaultTranscriptAdapters().map((adapter) => adapter.harnessId);
    assert.ok(ids.includes("cursor"), `expected cursor in defaultTranscriptAdapters(), got ${ids.join(", ")}`);
    const composite = new CompositeSessionTrajectorySource();
    assert.ok(composite.harnessIds.includes("cursor"));
  });

  it("discovers workspace-scoped JSONL and nested session transcripts while skipping sibling projects and subagents", async (t) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "wikiwiz-wos113-cursor-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));

    const slug = encodeCursorProjectKey(WORKSPACE_ROOT);
    assert.equal(slug, "tmp-wikiwiz-wos113-cursor-workspace");

    // 1. Direct JSONL transcript with `<user_query>` envelope, tool_use, tool_result error, and sidechain.
    const transcriptsDir = path.join(home, ".cursor", "projects", slug, "agent-transcripts");
    await writeJsonl(path.join(transcriptsDir, "cursor-flat-1.jsonl"), [
      {
        role: "user",
        timestamp: at(0),
        message: {
          content: [
            {
              type: "text",
              text: `<user_query>\nMigrate deploy config from Vercel to Cloudflare Workers in ${WORKSPACE_ROOT} (WOS-113).\n</user_query>`,
            },
          ],
        },
      },
      {
        role: "assistant",
        timestamp: at(1),
        message: {
          content: [
            { type: "thinking", thinking: "internal reasoning" },
            { type: "text", text: "Updating wrangler.jsonc and removing vercel.json." },
            {
              type: "tool_use",
              name: "Write",
              input: { file_path: `${WORKSPACE_ROOT}/wrangler.jsonc` },
            },
          ],
        },
      },
      {
        role: "user",
        timestamp: at(2),
        message: {
          content: [
            {
              type: "tool_result",
              is_error: true,
              content: "wrangler: missing account_id in wrangler.jsonc",
            },
          ],
        },
      },
      {
        role: "user",
        isSidechain: true,
        timestamp: at(3),
        message: { content: "Subagent sidechain prompt must be ignored" },
      },
    ]);

    // 2. Nested `<sessionId>/<sessionId>.jsonl` format.
    await writeJsonl(path.join(transcriptsDir, "cursor-nested-2", "cursor-nested-2.jsonl"), [
      {
        type: "user",
        timestamp: at(5),
        cwd: WORKSPACE_ROOT,
        message: {
          role: "user",
          content: "Keep docs/deploy.md aligned with Cloudflare Workers.",
        },
      },
      {
        type: "assistant",
        timestamp: at(6),
        cwd: WORKSPACE_ROOT,
        message: {
          role: "assistant",
          content: "Updated docs/deploy.md.",
        },
      },
    ]);

    // 3. `subagents/` directory inside agent-transcripts must NEVER be scanned.
    await writeJsonl(path.join(transcriptsDir, "subagents", "subagent-ignored.jsonl"), [
      { role: "user", timestamp: at(7), message: { content: "Subagent noise" } },
    ]);

    // 4. Unrelated sibling project must NEVER be scanned.
    await writeJsonl(
      path.join(
        home,
        ".cursor",
        "projects",
        encodeCursorProjectKey(OTHER_WORKSPACE),
        "agent-transcripts",
        "other-project.jsonl",
      ),
      [{ role: "user", timestamp: at(8), cwd: OTHER_WORKSPACE, message: { content: "Other repo" } }],
    );

    // 5. Same project slug but explicit mismatched `cwd` must be excluded.
    await writeJsonl(path.join(transcriptsDir, "stale-cwd.jsonl"), [
      { role: "user", timestamp: at(9), cwd: OTHER_WORKSPACE, message: { content: "Stale symlink repo" } },
    ]);

    const adapter = new CursorTranscriptAdapter();
    const discovered = await adapter.discoverSessions({
      workspaceRoot: WORKSPACE_ROOT,
      homeDir: home,
      limit: 20,
    });

    const ids = discovered.map((item) => item.sessionId).sort();
    assert.deepEqual(ids, ["cursor-flat-1", "cursor-nested-2"]);

    const flatArtifact = discovered.find((item) => item.sessionId === "cursor-flat-1");
    assert.ok(flatArtifact);
    assert.equal(flatArtifact.harnessId, "cursor");
    assert.match(flatArtifact.title ?? "", /Migrate deploy config from Vercel to Cloudflare Workers/u);

    const slice = await adapter.readIncrementalSlice(flatArtifact, -1);
    assert.equal(slice.harnessId, "cursor");
    assert.equal(slice.sessionId, "cursor-flat-1");
    assert.equal(slice.watermarkSeq, 3);
    assert.equal(slice.humanTurns.length, 1);
    assert.doesNotMatch(slice.humanTurns[0]!.text, /<user_query>/u);
    assert.match(slice.humanTurns[0]!.text, /Migrate deploy config/u);
    assert.equal(slice.assistantConclusions.length, 1);
    assert.ok(slice.referencedPaths.includes("wrangler.jsonc"));
    assert.ok(slice.referencedWorkRefs.includes("linear://WOS-113"));
    assert.equal(slice.toolErrorExcerpts.length, 1);
    assert.match(slice.toolErrorExcerpts[0]!, /missing account_id/u);

    // Incremental watermarking: reading after the final seq yields zero new turns.
    const emptySlice = await adapter.readIncrementalSlice(flatArtifact, slice.watermarkSeq);
    assert.equal(emptySlice.turns.length, 0);
    assert.equal(emptySlice.watermarkSeq, slice.watermarkSeq);
  });

  it("reads JSON object transcripts and integrates with CompositeSessionTrajectorySource", async (t) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "wikiwiz-wos113-cursor-json-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));

    const slug = encodeCursorProjectKey(WORKSPACE_ROOT);
    const jsonPath = path.join(home, ".cursor", "projects", slug, "agent-transcripts", "cursor-json-1.json");
    await fs.mkdir(path.dirname(jsonPath), { recursive: true });
    await fs.writeFile(
      jsonPath,
      JSON.stringify({
        messages: [
          {
            role: "user",
            createdAt: at(10),
            content: `We decided to keep packages/cli/src/harness-targets.ts as the single source of truth.`,
          },
          {
            role: "assistant",
            createdAt: at(11),
            content: "Confirmed: updated packages/cli/src/harness-targets.ts.",
          },
        ],
      }),
      "utf8",
    );

    const composite = new CompositeSessionTrajectorySource({
      adapters: [new CursorTranscriptAdapter()],
      homeDir: home,
    });
    const summaries = await composite.scanTrajectories({
      workspaceRoot: WORKSPACE_ROOT,
      limit: 10,
    });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]!.sessionId, "cursor-json-1");
    assert.equal(summaries[0]!.humanTurns?.length, 1);
    assert.ok(summaries[0]!.referencedPaths.includes("packages/cli/src/harness-targets.ts"));
  });

  it("honors CURSOR_CONFIG_DIR when homeDir is omitted while preserving explicit homeDir precedence", async (t) => {
    const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "wikiwiz-wos120-cursor-env-"));
    const otherHome = await fs.mkdtemp(path.join(os.tmpdir(), "wikiwiz-wos120-cursor-home-"));
    const prev = process.env["CURSOR_CONFIG_DIR"];
    t.after(async () => {
      if (prev === undefined) {
        delete process.env["CURSOR_CONFIG_DIR"];
      } else {
        process.env["CURSOR_CONFIG_DIR"] = prev;
      }
      await fs.rm(configDir, { recursive: true, force: true });
      await fs.rm(otherHome, { recursive: true, force: true });
    });

    const slug = encodeCursorProjectKey(WORKSPACE_ROOT);
    await writeJsonl(
      path.join(configDir, "projects", slug, "agent-transcripts", "cursor-env-1.jsonl"),
      [
        { role: "user", timestamp: at(1), cwd: WORKSPACE_ROOT, message: { content: "Check env root." } },
        { role: "assistant", timestamp: at(2), cwd: WORKSPACE_ROOT, message: { content: "Checked." } },
      ],
    );

    process.env["CURSOR_CONFIG_DIR"] = configDir;
    const adapter = new CursorTranscriptAdapter();
    const fromEnv = await adapter.discoverSessions({ workspaceRoot: WORKSPACE_ROOT, limit: 10 });
    assert.deepEqual(fromEnv.map((item) => item.sessionId), ["cursor-env-1"]);

    const fromExplicitHome = await adapter.discoverSessions({
      workspaceRoot: WORKSPACE_ROOT,
      homeDir: otherHome,
      limit: 10,
    });
    assert.equal(fromExplicitHome.length, 0);
  });

  it("propagates AbortSignal immediately", async () => {
    const controller = new AbortController();
    controller.abort();
    const adapter = new CursorTranscriptAdapter();
    await assert.rejects(
      () => adapter.discoverSessions({ workspaceRoot: WORKSPACE_ROOT, signal: controller.signal }),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  });
});
