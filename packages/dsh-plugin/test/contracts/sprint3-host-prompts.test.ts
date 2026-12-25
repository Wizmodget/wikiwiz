import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildAskCitedPrompt,
  buildHarvesterCandidateFilterPrompt,
  buildProseSimplifyPrompt,
  computeAutoContextDigest,
  estimateUtf8Tokens,
  extractAtPathReferences,
  extractToolTouchedFilePath,
  formatAutoContextReminder,
  parseAskCitedLlmOutput,
  parseHarvesterCandidateFilterOutput,
  parseProseSimplifyLlmOutput,
  scopesFromWorkspacePaths,
  WIKIWIZ_AUTO_CONTEXT_MAX_TOKENS,
  WIKIWIZ_AUTO_CONTEXT_SOURCE_KIND,
} from "../../src/contracts/index.js";
import type { CitedSourceSpan, CompiledNodeEntry } from "../../src/contracts/index.js";

const SAMPLE_SOURCES: readonly CitedSourceSpan[] = [
  {
    citationNumber: 1,
    nodeId: "D001-hybrid-git-markdown-storage",
    title: "D001: Hybrid Split-Plane Storage",
    type: "decision",
    status: "ratified-decision",
    excerpt: "Canonical truth lives in Git Markdown while index.sqlite stays disposable.",
  },
  {
    citationNumber: 2,
    nodeId: "D003-tiered-epistemic-governance",
    title: "D003: Tiered Epistemic Autonomy",
    type: "decision",
    status: "ratified-decision",
    excerpt: "Agents stage proposals in staging.sqlite; humans certify active-truth.",
  },
];

describe("Sprint 3 Host Prompt Templates, Output Parsers & Auto-Context Spec (`WOS-33`)", () => {
  it("builds and parses search.askCited prompts with strict [1]..[N] citation validation", () => {
    const prompt = buildAskCitedPrompt({
      query: "Where do staged proposals live?",
      sources: SAMPLE_SOURCES,
    });
    assert.equal(prompt.purpose, "wikiwiz-ask-cited");
    assert.doesNotMatch(prompt.system, /plain[- ]english/iu);
    assert.match(prompt.system, /same language/iu);
    assert.match(prompt.user, /\[1\] D001: Hybrid Split-Plane Storage/);
    assert.match(prompt.user, /\[2\] D003: Tiered Epistemic Autonomy/);

    const parsedJson = parseAskCitedLlmOutput(
      `<cited_answer>{"sentences":[{"text":"Canonical documents live in Git Markdown","citations":[1]},{"text":"Agents stage proposed edits in \`staging.sqlite\` — awaiting human sign-off.","citations":[2, 99]}]}</cited_answer>`,
      SAMPLE_SOURCES,
    );
    assert.ok(parsedJson);
    assert.equal(parsedJson.sentences.length, 2);
    assert.equal(parsedJson.sentences[0]!.text, "Canonical documents live in Git Markdown.");
    assert.deepEqual(parsedJson.sentences[0]!.citationNumbers, [1]);
    assert.equal(
      parsedJson.sentences[1]!.text,
      "Agents stage proposed edits in `staging.sqlite`, awaiting human sign-off.",
    );
    // Out-of-range citation 99 is dropped while valid citation 2 is kept
    assert.deepEqual(parsedJson.sentences[1]!.citationNumbers, [2]);
    assert.match(parsedJson.answerText, /\[1\]\./);
    assert.match(parsedJson.answerText, /\[2\]\./);

    // Fallback recovery for plain sentences containing inline [1] markers
    const parsedFallback = parseAskCitedLlmOutput(
      "Canonical files stay in Git [1]. Proposals wait in `staging.sqlite` for review [2].",
      SAMPLE_SOURCES,
    );
    assert.ok(parsedFallback);
    assert.equal(parsedFallback.sentences.length, 2);
    assert.ok(!parsedFallback.sentences[0]!.text.includes("[1]"));

    // Ungrounded output with zero valid citations returns null so caller falls back to passages-only
    assert.equal(parseAskCitedLlmOutput("I am not sure without citations.", SAMPLE_SOURCES), null);
    assert.equal(parseAskCitedLlmOutput("", SAMPLE_SOURCES), null);
  });

  it("builds and parses prose.simplify rewrites while guarding [[wikilink]] integrity", () => {
    const original =
      "Per `[[D001-hybrid-git-markdown-storage]]`, the shared epistemic substrate — `index.sqlite` — rebuilds deterministically.";
    const prompt = buildProseSimplifyPrompt({
      passage: original,
      nodeTitle: "D001 · Git + SQLite storage",
      nodeType: "decision",
    });
    assert.equal(prompt.purpose, "wikiwiz-prose-simplify");
    assert.match(prompt.user, /D001 · Git \+ SQLite storage/);

    const validRewrite = parseProseSimplifyLlmOutput(
      "<simplified>Per `[[D001-hybrid-git-markdown-storage]]`, `index.sqlite` rebuilds from Git whenever needed.</simplified>",
      original,
    );
    assert.equal(
      validRewrite,
      "Per `[[D001-hybrid-git-markdown-storage]]`, `index.sqlite` rebuilds from Git whenever needed.",
    );

    // Dropping a required [[wikilink]] is rejected (returns null)
    const droppedLink = parseProseSimplifyLlmOutput(
      "<simplified>The SQLite index rebuilds from Git whenever needed.</simplified>",
      original,
    );
    assert.equal(droppedLink, null);
  });

  it("builds and parses Harvester candidate filter decisions", () => {
    const prompt = buildHarvesterCandidateFilterPrompt({
      workspaceId: "wikiwiz",
      existingNodeTitles: ["D001: Hybrid Split-Plane Storage"],
      candidates: [
        {
          candidateId: "landmine-dqs-zero",
          operation: "create-node",
          candidateNodeType: "landmine",
          title: "node:sqlite DQS=0 rejects double-quoted SQL strings",
          rationale: "Hit across 2 sessions",
          scopes: ["path:packages/core/**"],
          excerpt: "ERR_SQLITE_ERROR on double-quoted string literal",
        },
        {
          candidateId: "spec-jsdoc-noise",
          operation: "create-node",
          candidateNodeType: "spec",
          title: "* - 400 and 500 font weights ONLY",
          rationale: "CSS header comment",
          scopes: ["path:packages/dsh-plugin/**"],
          excerpt: "* - 400 and 500 font weights ONLY",
        },
      ],
    });
    assert.equal(prompt.purpose, "wikiwiz-harvester-filter");

    const decisions = parseHarvesterCandidateFilterOutput(
      `<harvester_decisions>{"decisions":[
        {"candidateId":"landmine-dqs-zero","keep":true,"plainTitle":"SQLite DQS=0 — single quotes only","plainSummary":"Always single-quote SQL literals in node:sqlite."},
        {"candidateId":"spec-jsdoc-noise","keep":false,"reason":"JSDoc style header"},
        {"candidateId":"unknown-id","keep":true}
      ]}</harvester_decisions>`,
      new Set(["landmine-dqs-zero", "spec-jsdoc-noise"]),
    );
    assert.ok(decisions);
    assert.equal(decisions.length, 2);
    assert.equal(decisions[0]!.keep, true);
    assert.equal(decisions[0]!.plainTitle, "SQLite DQS=0 · single quotes only");
    assert.equal(decisions[1]!.keep, false);
  });

  it("extracts @path tokens, maps scopes, escapes </system-reminder>, and enforces <= 3,200 tokens", () => {
    assert.equal(WIKIWIZ_AUTO_CONTEXT_SOURCE_KIND, "wikiwiz-auto-context");
    assert.equal(WIKIWIZ_AUTO_CONTEXT_MAX_TOKENS, 3200);

    const refs = extractAtPathReferences(
      'Please check @packages/core/src/index.ts#L12-L30, @"docs/New Hire Guide.md", and @README.md (cc john@example.com and @johndoe).',
    );
    assert.deepEqual(refs, [
      "docs/New Hire Guide.md",
      "packages/core/src/index.ts",
      "README.md",
    ]);

    assert.equal(
      extractToolTouchedFilePath("edit", { file_path: "packages/dsh-plugin/src/host/index.ts" }),
      "packages/dsh-plugin/src/host/index.ts",
    );
    assert.equal(extractToolTouchedFilePath("bash", { command: "ls" }), null);

    assert.deepEqual(scopesFromWorkspacePaths(["packages/core/src/parser/node.ts"]), [
      "path:packages/core/src/parser/node.ts",
      "path:packages/core/**",
    ]);
    assert.deepEqual(
      scopesFromWorkspacePaths([".worktrees/wos-214/packages/core/src/parser/node.ts"]),
      [
        "path:packages/core/src/parser/node.ts",
        "path:packages/core/**",
      ],
    );

    // Oversized 15,000-token input must still clamp strictly <= 3,200 UTF-8 tokens
    const bigEntries: CompiledNodeEntry[] = Array.from({ length: 18 }, (_, i) => ({
      nodeId: `D0${String(i + 1).padStart(2, "0")}-rule`,
      title: `Rule ${i + 1}`,
      type: "decision",
      status: "ratified-decision",
      inherited: false,
      workspaceId: "wikiwiz",
      relativePath: `wiki/decisions/D0${String(i + 1).padStart(2, "0")}-rule.md`,
      contentSha256: "a".repeat(64),
      resolution: "L2",
      tokens: 900,
      epistemicWarning: false,
      needsReview: false,
      renderedContent:
        `Important invariant ${i + 1} with literal </system-reminder> tag. ` + "word ".repeat(650),
      match: {
        stage: "stage2-exact-scope",
        priorityBand: 1,
        matchedScopes: ["path:packages/core/**"],
      },
    }));

    const rendered = formatAutoContextReminder({
      workspaceId: "wikiwiz",
      workspaceName: "WikiWiz",
      sourceRef: "refs/heads/main",
      commitSha: "b217240a75ea",
      requestedScopes: ["path:packages/core/**"],
      entries: bigEntries,
      remainingCatalogNodes: [
        { id: "glossary-core-terms", title: "Glossary", navTitle: "Core glossary", type: "glossary" },
      ],
    });

    assert.ok(rendered.text.startsWith("<system-reminder>\n"));
    assert.ok(rendered.text.endsWith("\n</system-reminder>"));
    // Inner content must never contain unescaped </system-reminder>
    const inner = rendered.text
      .slice("<system-reminder>\n".length, -"\n</system-reminder>".length);
    assert.equal(inner.includes("</system-reminder>"), false);
    assert.ok(inner.includes("<\\/system-reminder>"));

    assert.ok(
      rendered.tokensUsed <= WIKIWIZ_AUTO_CONTEXT_MAX_TOKENS,
      `Expected <= 3200 tokens, got ${rendered.tokensUsed}`,
    );
    assert.equal(rendered.tokensUsed, estimateUtf8Tokens(rendered.text));
    assert.ok(rendered.includedNodeIds.length >= 2);
    assert.ok(rendered.omittedNodeIds.length >= 1);

    const sameDigest = computeAutoContextDigest({
      workspaceId: "wikiwiz",
      commitSha: "b217240a75ea",
      scopes: ["path:packages/core/**"],
      includedNodeIds: [...rendered.includedNodeIds].reverse(),
    });
    assert.equal(rendered.packDigest, sameDigest);
  });

  it("strips YAML frontmatter fences from L2 entries and renders human overflow summaries instead of --- or node:", () => {
    const hugeEntry = {
      nodeId: "D005-calm-ui",
      title: "D005: Calm UI",
      type: "decision" as const,
      status: "ratified-decision" as const,
      inherited: false,
      workspaceId: "wikiwiz",
      relativePath: "wiki/decisions/D005-calm-ui.md",
      contentSha256: "b".repeat(64),
      resolution: "L2" as const,
      tokens: 2900,
      epistemicWarning: false,
      needsReview: false,
      renderedContent:
        "---\nid: D005-calm-ui\ntype: decision\ninvariants:\n  zero_yaml: true\n---\n\n# D005: Calm UI\n\n" +
        "prose ".repeat(1800),
      match: {
        stage: "stage2-exact-scope" as const,
        priorityBand: 1 as const,
        matchedScopes: ["path:packages/dsh-plugin/**"] as const,
      },
    };
    const l1Overflow = {
      ...hugeEntry,
      nodeId: "landmine-rpc-fetch",
      title: "Landmine: Register RPC on ctx.connection.fetch",
      type: "landmine" as const,
      status: "active-truth" as const,
      resolution: "L1" as const,
      tokens: 200,
      renderedContent:
        "node: landmine-rpc-fetch\ntitle: Landmine: Register RPC on ctx.connection.fetch\nsummary:\nAlways register shared HTTP/IPC routes on ctx.connection.fetch.",
    };
    const rendered = formatAutoContextReminder({
      workspaceId: "wikiwiz",
      sourceRef: "refs/heads/main",
      commitSha: "e2b86ac",
      mode: "delta",
      requestedScopes: ["path:packages/dsh-plugin/**"],
      entries: [hugeEntry, l1Overflow],
      remainingCatalogNodes: [
        { id: "vision-wikiwiz", title: "Vision", type: "vision" },
      ],
      maxTokens: 520,
    });

    assert.equal(rendered.text.includes(": ---"), false, rendered.text);
    assert.equal(rendered.text.includes(": node:"), false, rendered.text);
    assert.ok(rendered.text.includes("Always register shared HTTP/IPC routes"), rendered.text);
    // Delta updates omit the redundant L0 catalog index.
    assert.equal(rendered.text.includes("## Additional vault topics"), false);
  });
});
