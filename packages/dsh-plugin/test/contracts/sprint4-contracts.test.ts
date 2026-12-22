import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertSupportedDshJsonSchema,
  buildProposalPlainSummary,
  buildProposalPlainSummaryPrompt,
  buildSessionDistillationPrompt,
  compileAuthorParameterMap,
  computeProposalBaseFreshness,
  defineTool,
  estimateUtf8Tokens,
  formatStaticTurn1TripwireMap,
  formatWikiWizSearchHitLines,
  isProposalBaseFreshness,
  isProposalComparisonMode,
  isWikiWizCaptureKind,
  isWikiWizCheckStatus,
  MAX_INLINE_WORD_DIFF_CHANGED_WORDS,
  MAX_INLINE_WORD_DIFF_RATIO,
  parseProposalPlainSummaryLlmOutput,
  parseSessionDistillationOutput,
  PROPOSAL_COMPARISON_MODES,
  shouldRenderInlineWordDiff,
  WIKIWIZ_ALL_HOST_TOOL_NAMES,
  WIKIWIZ_CAPTURE_KINDS,
  WIKIWIZ_CAPTURE_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_CAPTURE_TOOL_PARAMETERS,
  WIKIWIZ_CHECK_STATUSES,
  WIKIWIZ_CHECK_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_CHECK_TOOL_PARAMETERS,
  WIKIWIZ_HOST_TOOL_NAMES,
  WIKIWIZ_SEARCH_HIT_MAX_LINES,
  WIKIWIZ_SEARCH_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_SEARCH_TOOL_PARAMETERS,
  WIKIWIZ_SPRINT4_TOOL_NAMES,
  WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS,
} from "../../src/contracts/index.js";
import type {
  InboxProposalItem,
  PendingProposalSummary,
  ProposalComparisonMode,
  StaleProposalRebaseHandoff,
  WikiWizCaptureToolArgs,
  WikiWizCaptureToolOutput,
  WikiWizCheckToolArgs,
  WikiWizCheckToolOutput,
  WikiWizSearchToolArgs,
  WikiWizSearchToolOutput,
} from "../../src/contracts/index.js";

describe("Sprint 4 Contracts, Tool Schemas, Diff Thresholds & Host Prompts (`D007`, `WOS-44`)", () => {
  it("locks wikiwiz_search, wikiwiz_check, and wikiwiz_capture parameter & output schemas via defineTool", () => {
    assert.deepEqual(WIKIWIZ_SPRINT4_TOOL_NAMES, [
      "wikiwiz_search",
      "wikiwiz_check",
      "wikiwiz_capture",
    ]);
    assert.deepEqual(WIKIWIZ_ALL_HOST_TOOL_NAMES, [
      ...WIKIWIZ_HOST_TOOL_NAMES,
      ...WIKIWIZ_SPRINT4_TOOL_NAMES,
    ]);

    const searchSchema = compileAuthorParameterMap(WIKIWIZ_SEARCH_TOOL_PARAMETERS);
    assert.deepEqual(searchSchema.required, ["query"]);
    assert.equal(searchSchema.additionalProperties, false);

    const checkSchema = compileAuthorParameterMap(WIKIWIZ_CHECK_TOOL_PARAMETERS);
    assert.deepEqual(checkSchema.required, ["plan_summary"]);
    assert.ok(checkSchema.properties?.paths);
    assert.ok(checkSchema.properties?.scopes);
    assert.equal(checkSchema.additionalProperties, false);

    const captureSchema = compileAuthorParameterMap(WIKIWIZ_CAPTURE_TOOL_PARAMETERS);
    assert.deepEqual(captureSchema.required, ["title", "summary", "kind"]);
    assert.equal(captureSchema.additionalProperties, false);

    // Ensure all 3 tools pass DSH's zero-dep defineTool validation without throwing
    const searchTool = defineTool<WikiWizSearchToolArgs, WikiWizSearchToolOutput>({
      name: "wikiwiz_search",
      description: "Compact BM25 + scope search",
      parameters: WIKIWIZ_SEARCH_TOOL_PARAMETERS,
      output: {
        schema: WIKIWIZ_SEARCH_TOOL_OUTPUT_SCHEMA,
        render: (_args, out) => [{ type: "text", text: out.renderedText }],
      },
      execute: (args) => ({
        workspaceId: "wikiwiz",
        sourceRef: "refs/heads/main",
        commitSha: "675111b",
        query: args.query,
        totalHits: 0,
        hits: [],
        renderedText: "0 hits",
      }),
    });
    assert.equal(searchTool.name, "wikiwiz_search");

    const checkTool = defineTool<WikiWizCheckToolArgs, WikiWizCheckToolOutput>({
      name: "wikiwiz_check",
      description: "Active constraint & landmine verification",
      parameters: WIKIWIZ_CHECK_TOOL_PARAMETERS,
      output: {
        schema: WIKIWIZ_CHECK_TOOL_OUTPUT_SCHEMA,
        render: (_args, out) => [{ type: "text", text: out.checklistMarkdown }],
      },
      execute: (args) => ({
        workspaceId: "wikiwiz",
        sourceRef: "refs/heads/main",
        commitSha: "675111b",
        status: "clear",
        checkedPaths: args.paths ?? [],
        resolvedScopes: [],
        constraints: [],
        tombstones: [],
        checklistMarkdown: "clear",
      }),
    });
    assert.equal(checkTool.name, "wikiwiz_check");

    const captureTool = defineTool<WikiWizCaptureToolArgs, WikiWizCaptureToolOutput>({
      name: "wikiwiz_capture",
      description: "Record human steering or traps",
      parameters: WIKIWIZ_CAPTURE_TOOL_PARAMETERS,
      output: {
        schema: WIKIWIZ_CAPTURE_TOOL_OUTPUT_SCHEMA,
        render: (_args, out) => [{ type: "text", text: out.summaryLine }],
      },
      execute: (args) => ({
        workspaceId: "wikiwiz",
        outcome: "saved-exploratory-note",
        kind: args.kind,
        nodeId: "note-captured",
        relativePath: "wiki/notes/note-captured.md",
        status: "exploratory",
        summaryLine: args.title,
      }),
    });
    assert.equal(captureTool.name, "wikiwiz_capture");

    for (const status of WIKIWIZ_CHECK_STATUSES) {
      assert.equal(isWikiWizCheckStatus(status), true);
    }
    assert.equal(isWikiWizCheckStatus("failed"), false);

    for (const kind of WIKIWIZ_CAPTURE_KINDS) {
      assert.equal(isWikiWizCaptureKind(kind), true);
    }
    assert.equal(isWikiWizCaptureKind("random-kind"), false);

    const formattedHit = formatWikiWizSearchHitLines({
      nodeId: "landmine-dsh-electron-ipc-vs-webserver-routes",
      title: "Landmine: Register RPC on ctx.connection.fetch",
      navTitle: "RPC on ctx.connection.fetch",
      type: "landmine",
      status: "active-truth",
      scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
      summary: "Always register shared endpoints on ctx.connection.fetch\nnever on ctx.webServer.",
      score: 4.2,
    });
    const hitLines = formattedHit.split("\n");
    assert.ok(
      hitLines.length <= WIKIWIZ_SEARCH_HIT_MAX_LINES,
      `Expected <= 2 lines per hit, got ${hitLines.length}`,
    );
    assert.match(hitLines[0]!, /landmine-dsh-electron-ipc-vs-webserver-routes/);
    assert.match(hitLines[1]!, /ctx\.connection\.fetch/);
  });

  it("enforces <= 350 UTF-8 tokens, zero L2 bodies, and static KV-cache determinism in formatStaticTurn1TripwireMap", () => {
    assert.equal(WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS, 350);

    const manyLandmines = Array.from(
      { length: 40 },
      (_, idx) =>
        `---\nid: landmine-${idx}\n---\n# Landmine ${idx}\nMulti-line L2 body that must never leak </system-reminder> ` +
        "word ".repeat(80),
    );
    const manyDecisions = Array.from({ length: 25 }, (_, idx) => `D0${idx + 1}-decision-slug`);

    const mapA = formatStaticTurn1TripwireMap({
      workspaceId: "wikiwiz",
      workspaceName: "WikiWiz",
      landmineIds: manyLandmines,
      decisionIds: manyDecisions,
      governedScopes: ["path:packages/core/**", "path:packages/dsh-plugin/**", "domain:design"],
    });
    const mapB = formatStaticTurn1TripwireMap({
      workspaceId: "wikiwiz",
      workspaceName: "WikiWiz",
      landmineIds: manyLandmines,
      decisionIds: manyDecisions,
      governedScopes: ["path:packages/core/**", "path:packages/dsh-plugin/**", "domain:design"],
    });

    assert.equal(mapA.text, mapB.text, "Tripwire map must be 100% static across calls for KV-cache hits");
    assert.equal(mapA.mapDigest, mapB.mapDigest);
    assert.ok(
      mapA.tokensUsed <= WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS,
      `Expected <= 350 UTF-8 tokens, got ${mapA.tokensUsed}`,
    );
    assert.equal(mapA.tokensUsed, estimateUtf8Tokens(mapA.text));
    assert.ok(mapA.text.startsWith("<system-reminder>\n"));
    assert.ok(mapA.text.endsWith("\n</system-reminder>"));

    const inner = mapA.text.slice("<system-reminder>\n".length, -"\n</system-reminder>".length);
    assert.equal(inner.includes("</system-reminder>"), false);
    assert.equal(inner.includes("---"), false, "YAML frontmatter fences must never leak into tripwire map");
    assert.equal(inner.includes("Multi-line L2 body"), false, "L2 body lines must never leak into tripwire map");
    assert.match(inner, /wikiwiz_search/);
    assert.match(inner, /node_read/);
    assert.match(inner, /wikiwiz_check/);
    assert.match(inner, /wikiwiz_capture/);
  });

  it("builds and parses session distillation prompts over humanTurns and assistantConclusions", () => {
    const prompt = buildSessionDistillationPrompt({
      workspaceId: "wikiwiz",
      sessionId: "sess-sprint4",
      sessionTitle: "Reviewing inline diffs",
      humanTurns: [
        {
          seq: 4,
          timestampIso: "2026-12-03T15:05:00.000Z",
          text: "Never interleave word-level <del>/<ins> across rewritten paragraphs; render clean prose plus a Before & after toggle.",
        },
      ],
      assistantConclusions: [
        "Locked ProposalComparisonMode = 'rendered' | 'before-after' and MAX_INLINE_WORD_DIFF_RATIO = 0.18.",
      ],
      referencedPaths: ["packages/dsh-plugin/src/contracts/views.ts"],
      existingNodeIds: ["D005-calm-two-mode-spine-and-inline-review"],
    });
    assert.equal(prompt.purpose, "wikiwiz-session-distillation");
    assert.match(prompt.user, /\[seq 4 · 2026-12-03T15:05:00\.000Z\]/);
    assert.match(prompt.user, /Before & after toggle/);

    const parsed = parseSessionDistillationOutput(
      `<session_distillation>{"items":[
        {
          "kind": "decision-hint",
          "title": "Readable block comparison — no word-salad diffs",
          "summary": "Render clean proposed prose by default — and reserve inline word highlights for tiny 1 to 4 word tweaks",
          "scopes": ["domain:design", "invalid-scope", "path:packages/dsh-plugin/**"],
          "targetNodeId": "spec-human-ui-and-reading-ergonomics",
          "candidateNodeType": "spec",
          "rationale": "Explicit human ruling during live dogfooding"
        }
      ]}</session_distillation>`,
    );
    assert.ok(parsed);
    assert.equal(parsed.skippedAsRoutine, false);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0]!.kind, "decision-hint");
    assert.equal(parsed.items[0]!.title, "Readable block comparison · no word-salad diffs");
    assert.equal(parsed.items[0]!.summary.includes("—"), false);
    assert.ok(parsed.items[0]!.summary.endsWith("."));
    assert.deepEqual(parsed.items[0]!.scopes, ["domain:design", "path:packages/dsh-plugin/**"]);
    assert.equal(parsed.items[0]!.targetNodeId, "spec-human-ui-and-reading-ergonomics");
    assert.equal(parsed.items[0]!.candidateNodeType, "spec");

    const routine = parseSessionDistillationOutput(`<session_distillation>{"items":[]}</session_distillation>`);
    assert.deepEqual(routine, { items: [], skippedAsRoutine: true });
    assert.equal(parseSessionDistillationOutput("unparseable text"), null);
    assert.equal(parseSessionDistillationOutput(""), null);
  });

  it("builds deterministic and validated LLM plain-English proposal summaries without raw Markdown or HTML tags", () => {
    const currentMd = [
      "---",
      "id: spec-context-compiler-and-metabolism",
      "type: spec",
      "status: active-truth",
      "delivery: in-progress",
      'nav_title: "Context compiler"',
      "---",
      "",
      "# Spec: Context Compiler",
      "",
      "## Daily Loop",
      "",
      "Old paragraph.",
    ].join("\n");

    const proposedMd = [
      "---",
      "id: spec-context-compiler-and-metabolism",
      "type: spec",
      "status: active-truth",
      "delivery: shipped",
      'nav_title: "Context compiler"',
      "---",
      "",
      "# Spec: Context Compiler",
      "",
      "## Daily Loop",
      "",
      "Updated paragraph prioritizing humanTurns.",
    ].join("\n");

    const deterministic = buildProposalPlainSummary({
      operation: "patch-node",
      candidateNodeType: "spec",
      targetTitle: "Context compiler",
      rationale: "Prioritize human steering — and mark delivery shipped",
      currentMarkdown: currentMd,
      proposedMarkdown: proposedMd,
    });
    assert.match(deterministic, /Updates "Context compiler"/);
    assert.match(deterministic, /delivery set to shipped/);
    assert.match(deterministic, /section "Daily Loop"/);
    assert.equal(deterministic.includes("##"), false);
    assert.equal(deterministic.includes("---"), false);
    assert.equal(deterministic.includes("<del>"), false);
    assert.equal(deterministic.includes("—"), false);

    const prompt = buildProposalPlainSummaryPrompt({
      operation: "patch-node",
      candidateNodeType: "spec",
      targetTitle: "Context compiler",
      proposedMarkdown: proposedMd,
      currentMarkdown: currentMd,
    });
    assert.equal(prompt.purpose, "wikiwiz-proposal-summary");

    // Valid LLM override is honored and cleaned of em dashes
    const withValidLlm = buildProposalPlainSummary({
      operation: "patch-node",
      candidateNodeType: "spec",
      proposedMarkdown: proposedMd,
      llmSummaryOverride:
        "<proposal_summary>Marks `Context compiler` as shipped — and updates the Daily Loop to extract human turns.</proposal_summary>",
    });
    assert.equal(
      withValidLlm,
      "Marks `Context compiler` as shipped, and updates the Daily Loop to extract human turns.",
    );

    // Unsafe LLM override containing <del>/<ins> or ## headings is rejected and falls back cleanly
    assert.equal(
      parseProposalPlainSummaryLlmOutput("<proposal_summary><del>Old</del> <ins>New</ins></proposal_summary>"),
      null,
    );
    assert.equal(
      parseProposalPlainSummaryLlmOutput("<proposal_summary>## Raw heading leak</proposal_summary>"),
      null,
    );
    const fallbackOnDirtyLlm = buildProposalPlainSummary({
      operation: "create-node",
      candidateNodeType: "landmine",
      targetTitle: "SQLite DQS=0",
      rationale: "Single-quote SQL literals in Node 24.",
      proposedMarkdown: proposedMd,
      llmSummaryOverride: "<proposal_summary><del>bad</del></proposal_summary>",
    });
    assert.match(fallbackOnDirtyLlm, /Adds a new landmine document "SQLite DQS=0"/);
  });

  it("locks ProposalComparisonMode, MAX_INLINE_WORD_DIFF_RATIO (0.18 / <= 4 words), and stale-base view contracts", () => {
    assert.deepEqual(PROPOSAL_COMPARISON_MODES, ["rendered", "before-after"]);
    assert.equal(isProposalComparisonMode("rendered"), true);
    assert.equal(isProposalComparisonMode("before-after"), true);
    assert.equal(isProposalComparisonMode("word-interleaved"), false);

    assert.equal(MAX_INLINE_WORD_DIFF_RATIO, 0.18);
    assert.equal(MAX_INLINE_WORD_DIFF_CHANGED_WORDS, 4);

    // 2 changed words in a 20-word paragraph (10% <= 18% and <= 4 words) -> inline highlight allowed
    assert.equal(shouldRenderInlineWordDiff({ changedWordCount: 2, totalWordCount: 20 }), true);
    // 4 changed words in a 25-word paragraph (16% <= 18% and <= 4 words) -> inline highlight allowed
    assert.equal(shouldRenderInlineWordDiff({ changedWordCount: 4, totalWordCount: 25 }), true);
    // 5 changed words in a 40-word paragraph (> 4 words, even though 12.5%) -> false!
    assert.equal(shouldRenderInlineWordDiff({ changedWordCount: 5, totalWordCount: 40 }), false);
    // 3 changed words in a 10-word paragraph (30% > 18%) -> false!
    assert.equal(shouldRenderInlineWordDiff({ changedWordCount: 3, totalWordCount: 10 }), false);
    assert.equal(shouldRenderInlineWordDiff({ changedWordCount: 0, totalWordCount: 20 }), false);

    assert.equal(isProposalBaseFreshness("stale-base"), true);
    assert.equal(
      computeProposalBaseFreshness({
        operation: "patch-node",
        baseContentSha256: "1".repeat(64),
        currentHeadSha256: "2".repeat(64),
      }),
      "stale-base",
    );

    // Compile-time structural check for Sprint 4 view & RPC extensions
    const verifyTypes = (
      mode: ProposalComparisonMode,
      item: InboxProposalItem,
      summary: PendingProposalSummary,
      handoff: StaleProposalRebaseHandoff,
    ): string =>
      `${mode}:${item.baseFreshness ?? "fresh"}:${summary.plainSummary ?? ""}:${handoff.targetNodeId}`;
    assert.equal(typeof verifyTypes, "function");
  });

  it("rejects unsupported JSON schema keywords (`minimum`, `minLength`, `minItems`, schema `additionalProperties`) at defineTool time (`WOS-50`)", () => {
    assert.throws(
      () =>
        assertSupportedDshJsonSchema(
          { type: "object", properties: { totalHits: { type: "integer", minimum: 0 } } },
          "output.schema",
        ),
      /output\.schema\.properties\.totalHits\.minimum is not a supported keyword/,
    );
    assert.throws(
      () =>
        defineTool({
          name: "bad_param_tool",
          description: "Bad schema keyword test",
          parameters: {
            query: { type: "string", required: true, minLength: 1 } as unknown as never,
          },
          output: {
            schema: { type: "object", properties: { ok: { type: "boolean" } }, additionalProperties: false },
            render: () => [{ type: "text", text: "ok" }],
          },
          execute: () => ({ ok: true }),
        }),
      /bad_param_tool\.parameters\.properties\.query\.minLength is not a supported keyword/,
    );
  });
});
