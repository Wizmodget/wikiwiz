/**
 * Regression tests for `context_compile` Markdown rendering (`WOS-167`).
 *
 * Covers:
 * - Deduplicating the `## Supersession tombstones` wrapper when `renderedMarkdown` already carries
 *   a `## Supersession Tombstones` heading (case-insensitive, multiline), while keeping it when
 *   absent.
 * - Omitting `undefined` optional sections via `joinSections` so no extra blank lines leak.
 * - Clarifying the header metric label as `direct governing hits: N` (Stage 2 direct scope-matched
 *   human-ratified hits, excluding Stage 3 causal lineage / Stage 4 fill / L0 workspace map).
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { ContextCompileToolArgs, ContextCompileToolOutput } from "../src/contracts.js";
import { createDefaultHostToolDependencies } from "../src/tools/index.js";
import { createContextCompileTool } from "../src/tools/context-compile.js";
import { seedVault } from "./support/vault-fixture.js";

const SAMPLE_ARGS: ContextCompileToolArgs = {
  scopes: ["domain:billing"],
};

const SAMPLE_TOMBSTONE =
  "TOMBSTONE: decision-old is superseded by decision-new. Ignore legacy references to decision-old.";

function makeOutput(overrides: Partial<ContextCompileToolOutput> = {}): ContextCompileToolOutput {
  return {
    workspaceId: "demo-ws",
    sourceRef: "refs/heads/main",
    commitSha: "abcdef1234567890",
    audiencePosture: "builder",
    tokensUsed: 120,
    tokenBudget: 6000,
    governingHitCount: 1,
    contextMiss: false,
    includedNodeIds: ["decision-new", "decision-upstream"],
    tombstoneLines: [],
    renderedMarkdown: "## Human-Ratified Guardrails & Truth\n\nBody text.",
    truncatedForPruner: false,
    ...overrides,
  };
}

function render(value: ContextCompileToolOutput): string {
  const tool = createContextCompileTool(createDefaultHostToolDependencies());
  const blocks = tool.renderResult(SAMPLE_ARGS, value);
  assert.equal(blocks.length, 1);
  return blocks[0]!.text;
}

function countTombstoneHeadings(markdown: string): number {
  return markdown.match(/^##\s+Supersession tombstones\b/gim)?.length ?? 0;
}

test("omits wrapper tombstone heading when renderedMarkdown already includes it", () => {
  const markdown = render(
    makeOutput({
      tombstoneLines: [SAMPLE_TOMBSTONE],
      renderedMarkdown: [
        "## Supersession Tombstones",
        SAMPLE_TOMBSTONE,
        "",
        "## Human-Ratified Guardrails & Truth",
        "",
        "Body text.",
      ].join("\n"),
    }),
  );

  assert.equal(countTombstoneHeadings(markdown), 1);
  assert.ok(markdown.includes("## Supersession Tombstones"));
  assert.equal(markdown.includes("## Supersession tombstones"), false);
  assert.equal(/\n{3,}/.test(markdown), false, `unexpected extra blank lines:\n${markdown}`);
});

test("deduplicates tombstone heading case-insensitively across multiple lines and extra whitespace", () => {
  const markdown = render(
    makeOutput({
      tombstoneLines: [SAMPLE_TOMBSTONE],
      renderedMarkdown: [
        "## Intro",
        "",
        "##   supersession tombstones",
        SAMPLE_TOMBSTONE,
      ].join("\n"),
    }),
  );

  assert.equal(countTombstoneHeadings(markdown), 1);
  assert.equal(/\n{3,}/.test(markdown), false);
});

test("emits wrapper tombstone heading when tombstoneLines exist and heading is absent", () => {
  const markdown = render(
    makeOutput({
      tombstoneLines: [SAMPLE_TOMBSTONE],
      renderedMarkdown: "## Human-Ratified Guardrails & Truth\n\nBody text.",
    }),
  );

  assert.equal(countTombstoneHeadings(markdown), 1);
  assert.ok(markdown.includes(`## Supersession tombstones\n- ${SAMPLE_TOMBSTONE}`));
  assert.equal(/\n{3,}/.test(markdown), false);
});

test("emits wrapper tombstone heading when renderedMarkdown is empty or only mentions it in prose/h3", () => {
  const emptyMarkdown = render(
    makeOutput({
      tombstoneLines: [SAMPLE_TOMBSTONE],
      renderedMarkdown: "",
    }),
  );
  assert.equal(countTombstoneHeadings(emptyMarkdown), 1);
  assert.ok(emptyMarkdown.includes(`## Supersession tombstones\n- ${SAMPLE_TOMBSTONE}`));
  assert.ok(emptyMarkdown.includes("_The compiler produced no rendered Markdown for these scopes._"));
  assert.equal(/\n{3,}/.test(emptyMarkdown), false);

  const nonH2Markdown = render(
    makeOutput({
      tombstoneLines: [SAMPLE_TOMBSTONE],
      renderedMarkdown: "See Supersession Tombstones below.\n\n### Supersession Tombstones\n\nDetails.",
    }),
  );
  assert.equal(countTombstoneHeadings(nonH2Markdown), 1);
  assert.ok(nonH2Markdown.includes(`## Supersession tombstones\n- ${SAMPLE_TOMBSTONE}`));
});

test("omits blank-line gaps when optional truncation and tombstone sections are absent", () => {
  const markdown = render(makeOutput({ truncatedForPruner: false, tombstoneLines: [] }));

  assert.equal(/\n{3,}/.test(markdown), false, `unexpected extra blank lines:\n${markdown}`);
  assert.equal(
    markdown,
    [
      "# WikiWiz context pack — demo-ws",
      "source: refs/heads/main@abcdef123456 · posture: builder · tokens: 120/6000 · nodes: 2 · direct governing hits: 1 · context miss: no",
      "## Human-Ratified Guardrails & Truth\n\nBody text.",
    ].join("\n\n"),
  );
});

test("renders clarified direct governing hits label and optional truncation note", () => {
  const markdown = render(
    makeOutput({
      governingHitCount: 3,
      includedNodeIds: ["a", "b", "c", "d", "e"],
      truncatedForPruner: true,
    }),
  );

  assert.ok(markdown.includes("nodes: 5 · direct governing hits: 3 · context miss: no"));
  assert.ok(markdown.includes("governing hits: 3"));
  assert.ok(
    markdown.includes(
      "note: rendered markdown was truncated to stay below the DSH tool-result pruner ceiling.",
    ),
  );
  assert.equal(/\n{3,}/.test(markdown), false);
});

test("execute against a real vault emits one tombstone section and direct governing hits count", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "compile-render-ws",
    nodes: [
      {
        id: "decision-upstream",
        title: "Upstream causal decision",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:foundation"],
        body: "Upstream rationale not directly matching domain:billing.",
      },
      {
        id: "decision-old",
        title: "Superseded billing decision",
        type: "decision",
        status: "superseded",
        scopes: ["domain:billing"],
        body: "Legacy rule replaced by decision-new.",
      },
      {
        id: "decision-new",
        title: "Current billing decision",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:billing"],
        links: {
          supersedes: ["decision-old"],
          derived_from: ["decision-upstream"],
        },
        body: "Active billing rule.",
      },
    ],
  });

  const tool = createContextCompileTool(createDefaultHostToolDependencies());
  const result = await tool.execute(
    { scopes: ["domain:billing"], workspace_path: vault.dir, token_budget: 3000 },
    { workspacePath: vault.dir, sessionId: "wos-167-test" },
  );

  assert.equal(result.value.tombstoneLines.length, 1);
  assert.equal(result.value.governingHitCount, 1);
  assert.ok(result.value.includedNodeIds.length >= 2);
  assert.equal(countTombstoneHeadings(result.renderedMarkdown), 1);
  assert.ok(result.renderedMarkdown.includes("## Supersession Tombstones"));
  assert.equal(result.renderedMarkdown.includes("## Supersession tombstones"), false);
  assert.ok(result.renderedMarkdown.includes("direct governing hits: 1"));
  const bodyOffset = result.renderedMarkdown.indexOf(result.value.renderedMarkdown);
  assert.ok(bodyOffset > 0);
  const wrapperPrefix = result.renderedMarkdown.slice(0, bodyOffset);
  assert.equal(
    /\n{3,}/.test(wrapperPrefix),
    false,
    `unexpected extra blank lines in wrapper prefix: ${JSON.stringify(wrapperPrefix)}`,
  );
});
