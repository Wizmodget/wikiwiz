/**
 * Offline unit tests for the word-level inline diff engine (`WOS-28`).
 *
 * Exercises `src/client/views/inbox/diff.ts` with zero DOM, network, or SQLite:
 * `tokenizeWords` losslessness, `diffWords` `<del>`/`<ins>` word runs, the two-level
 * `diffProse` paragraph walk, and the bounded-input truncation guards.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computePatchSectionAnchorId,
  DEFAULT_WORD_DIFF_MAX_TOKENS,
  diffProse,
  diffWords,
  partitionMarkdownByH2Sections,
  resolveProposalSectionAnchorId,
  splitProseParagraphs,
  tokenizeWords,
} from "@wikiwiz/ui/views/inbox/diff.js";
import { extractTocHeadings } from "@wikiwiz/ui/design-system";
import { createInboxItem } from "./mock-rpc.js";

function kindsOf(segments: readonly { readonly kind: string; readonly text: string }[]): string[] {
  return segments.map((segment) => segment.kind);
}

function textOfKinds(
  segments: readonly { readonly kind: string; readonly text: string }[],
  kind: string,
): string {
  return segments
    .filter((segment) => segment.kind === kind)
    .map((segment) => segment.text)
    .join("");
}

describe("tokenizeWords", () => {
  it("is lossless for prose, punctuation, and leading/trailing whitespace", () => {
    const samples = [
      "The Inbox is the calm curation surface.",
      "  leading and trailing  ",
      "line one\nline two\n\nline three",
      "",
      "lone",
      "[[wikilink]] and `code span`",
    ];

    for (const sample of samples) {
      assert.equal(tokenizeWords(sample).join(""), sample, `lossless for ${JSON.stringify(sample)}`);
    }
  });

  it("splits into whitespace runs and non-whitespace runs only", () => {
    const tokens = tokenizeWords("calm room");
    assert.deepEqual(tokens, ["calm", " ", "room"]);
    for (const token of tokens) {
      assert.ok(token.length > 0, "tokens are never empty");
    }
  });
});

describe("diffWords", () => {
  it("marks the exact removed and added words around shared context", () => {
    const result = diffWords("The Inbox is the calm curation surface.", "The Inbox is the quiet curation surface.");

    assert.equal(result.addedWords, 1);
    assert.equal(result.removedWords, 1);
    assert.equal(result.truncated, false);

    assert.equal(textOfKinds(result.segments, "removed"), "calm");
    assert.equal(textOfKinds(result.segments, "added"), "quiet");
    assert.match(textOfKinds(result.segments, "context"), /^The Inbox is the /);
    assert.match(textOfKinds(result.segments, "context"), / curation surface\.$/);
  });

  it("reports an unchanged block as a single context run", () => {
    const result = diffWords("Nothing moved here.", "Nothing moved here.");

    assert.deepEqual(kindsOf(result.segments), ["context"]);
    assert.equal(result.segments[0]?.text, "Nothing moved here.");
    assert.equal(result.addedWords, 0);
    assert.equal(result.removedWords, 0);
  });

  it("treats an empty before-side as a pure insertion", () => {
    const result = diffWords("", "Rejections feed the Weekly Gardener loop.");

    assert.equal(kindsOf(result.segments).includes("removed"), false);
    assert.equal(textOfKinds(result.segments, "added"), "Rejections feed the Weekly Gardener loop.");
    assert.ok(result.addedWords > 0);
    assert.equal(result.removedWords, 0);
  });

  it("treats an empty after-side as a pure deletion", () => {
    const result = diffWords("A sentence that goes away.", "");

    assert.equal(kindsOf(result.segments).includes("added"), false);
    assert.equal(textOfKinds(result.segments, "removed"), "A sentence that goes away.");
    assert.deepEqual([result.addedWords, result.removedWords], [0, 5]);
  });

  it("merges adjacent same-kind tokens so the renderer emits minimal del/ins nodes", () => {
    const result = diffWords("alpha beta gamma", "alpha delta epsilon");

    // No two adjacent segments may share a kind.
    for (let index = 1; index < result.segments.length; index += 1) {
      assert.notEqual(
        result.segments[index]?.kind,
        result.segments[index - 1]?.kind,
        "adjacent segments must differ in kind",
      );
    }
  });

  it("truncates pathological input instead of growing without bound", () => {
    const long = Array.from({ length: DEFAULT_WORD_DIFF_MAX_TOKENS + 200 }, (_, index) => `w${index}`).join(" ");
    const result = diffWords(long, long, { maxTokens: 50 });

    assert.equal(result.truncated, true);
    const emitted = result.segments.reduce((total, segment) => total + segment.text.length, 0);
    assert.ok(emitted < long.length, "truncated output is shorter than the input");
  });
});

describe("splitProseParagraphs", () => {
  it("splits on blank lines and trims surrounding whitespace", () => {
    assert.deepEqual(
      splitProseParagraphs("\n\nfirst line\n\n  second line  \n\nthird\n\n"),
      ["first line", "second line", "third"],
    );
  });

  it("returns no paragraphs for empty or whitespace-only prose", () => {
    assert.deepEqual(splitProseParagraphs(""), []);
    assert.deepEqual(splitProseParagraphs("   \n\n  \n"), []);
  });
});

describe("diffProse", () => {
  const before = ["# Heading", "", "Shared paragraph stays readable.", "", "The Inbox is the calm curation surface."].join("\n");

  it("keeps untouched paragraphs as context and word-diffs the changed one", () => {
    const after = ["# Heading", "", "Shared paragraph stays readable.", "", "The Inbox is the quiet curation surface."].join("\n");
    const result = diffProse(before, after);

    const contextBlocks = result.blocks.filter((block) => block.kind === "context");
    const changedBlocks = result.blocks.filter((block) => block.kind === "changed");

    assert.ok(contextBlocks.length >= 2, "shared paragraphs remain context");
    assert.equal(changedBlocks.length, 1, "only the edited paragraph changes");
    assert.equal(changedBlocks[0]?.beforeText, "The Inbox is the calm curation surface.");
    assert.equal(changedBlocks[0]?.afterText, "The Inbox is the quiet curation surface.");
    assert.equal(textOfKinds(changedBlocks[0]?.segments ?? [], "removed"), "calm");
    assert.equal(textOfKinds(changedBlocks[0]?.segments ?? [], "added"), "quiet");
    assert.deepEqual([result.addedWords, result.removedWords], [1, 1]);
  });

  it("renders a pure paragraph insertion as a changed block with no before side", () => {
    const after = `${before}\n\nRejections feed the Weekly Gardener loop.`;
    const result = diffProse(before, after);

    const inserted = result.blocks.find((block) => block.kind === "changed");
    assert.ok(inserted);
    assert.equal(inserted.beforeText, "");
    assert.equal(inserted.afterText, "Rejections feed the Weekly Gardener loop.");
    assert.equal(textOfKinds(inserted.segments, "removed"), "");
    assert.equal(result.removedWords, 0);
  });

  it("returns no blocks when both sides are empty", () => {
    assert.deepEqual(diffProse("", "").blocks, []);
  });

  it("reports a property-only update as no prose blocks", () => {
    const result = diffProse("same body", "same body");
    assert.equal(result.blocks.length, 1);
    assert.equal(result.blocks[0]?.kind, "context");
    assert.deepEqual(result.blocks[0]?.segments, []);
    assert.deepEqual([result.addedWords, result.removedWords], [0, 0]);
  });

  it("propagates word-level truncation to the prose result", () => {
    const longParagraph = Array.from({ length: DEFAULT_WORD_DIFF_MAX_TOKENS + 100 }, (_, index) => `t${index}`).join(" ");
    const result = diffProse(longParagraph, `${longParagraph} tail`);

    assert.equal(result.truncated, true);
  });
});

describe("Sprint 3 section-anchored patch placement (`WOS-39`)", () => {
  const canonicalDoc = [
    "---",
    "id: D005-calm",
    "type: decision",
    "status: ratified-decision",
    "delivery: in-progress",
    "---",
    "",
    "# D005: One Calm Place",
    "",
    "Opening lead thesis before any section heading.",
    "",
    "## Context",
    "",
    "Background context paragraph.",
    "",
    "### Friction 1",
    "",
    "First sub-problem.",
    "",
    "## Decision",
    "",
    "We unify reading and inline certification.",
    "",
    "## Tradeoffs",
    "",
    "Keep wrapper exports during parallel execution.",
  ].join("\n");

  it("matches RichMarkdownArticle / extractTocHeadings anchor ordinals even across ### subsections", () => {
    const h2Toc = extractTocHeadings(canonicalDoc, { maxLevel: 2 });
    const slices = partitionMarkdownByH2Sections(canonicalDoc).filter((s) => s.anchorId !== null);
    assert.deepEqual(
      slices.map((s) => s.anchorId),
      h2Toc.map((h) => h.anchorId),
    );
    // Notice `### Friction 1` consumes ordinal 1, so `## Decision` is `sec-2-decision`!
    assert.equal(slices[1]!.anchorId, "sec-2-decision");
  });

  it("anchors patch-node proposals to the modified ## section and falls back to null only for frontmatter or pre-heading edits", () => {
    // 1. Edit inside `## Decision` -> `"sec-2-decision"`
    const decisionPatch = canonicalDoc.replace(
      "We unify reading and inline certification.",
      "We unify reading, inline certification, and right-margin L1 peeks.",
    );
    assert.equal(computePatchSectionAnchorId(canonicalDoc, decisionPatch), "sec-2-decision");

    // 2. Edit inside `### Friction 1` under `## Context` -> `"sec-0-context"`
    const subheadingPatch = canonicalDoc.replace("First sub-problem.", "Updated sub-problem.");
    assert.equal(computePatchSectionAnchorId(canonicalDoc, subheadingPatch), "sec-0-context");

    // 3. Frontmatter-only update (`delivery: in-progress -> shipped`) -> `null` (top of article)
    const frontmatterOnly = canonicalDoc.replace("delivery: in-progress", "delivery: shipped");
    assert.equal(computePatchSectionAnchorId(canonicalDoc, frontmatterOnly), null);

    // 4. Pre-heading lead thesis edit -> `null` (top of article)
    const preamblePatch = canonicalDoc.replace(
      "Opening lead thesis before any section heading.",
      "Sharper opening lead thesis before any section heading.",
    );
    assert.equal(computePatchSectionAnchorId(canonicalDoc, preamblePatch), null);

    // 5. Non-patch operations (`create-node`, `flag-needs-review`) -> `null`
    const createItem = createInboxItem({
      operation: "create-node",
      proposedMarkdown: decisionPatch,
    });
    assert.equal(resolveProposalSectionAnchorId(createItem, canonicalDoc), null);
  });
});
