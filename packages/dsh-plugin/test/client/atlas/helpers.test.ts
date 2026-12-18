/**
 * Offline unit tests for Sprint 3 Reading Room pure helpers (`WOS-39`):
 * - `.ww-atlas-article-header` collision guard in `computeSelectionPillPosition`
 * - Real `prose.simplify` RPC dispatch in `rewritePassageSimpler` (`rpc.call("prose.simplify", ...)`)
 * - Right-margin `L1` Peek summary resolution (`l1Summary` -> `L1` digest -> never placeholder)
 * - Complete `Key points` sentence snapping (`<= 220` chars, zero `...` / `…` truncations)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildNodeTitleIndex,
  extractAnchoredKeyPoints,
  extractTocHeadings,
  KEY_POINT_MAX_CHARS,
  parseRichMarkdownBlocks,
  snapExcerptToCompleteSentences,
} from "@wikiwiz/ui/design-system";
import {
  computeSelectionPillPosition,
  findPassageRangeInMarkdown,
  resolveCatalogItemPeekSummary,
  resolvePeekSummaryFromNodeResult,
  rewritePassageSimpler,
} from "@wikiwiz/ui/views/atlas/helpers.js";
import {
  makeCatalogItem,
  makeDigest,
  makeMockRpc,
  makeNodeGetResult,
  makeProseSimplifyResult,
  makeWikiNode,
} from "./fixtures.js";

describe("Atlas Reading Room helpers (`WOS-39`)", () => {
  it("guards .ww-atlas-article-header rect in computeSelectionPillPosition so floating bar never overlaps header badges", () => {
    const stageRect = { top: 100, bottom: 900, left: 240, right: 880 };
    // Header occupies top 132px of the article (controls + h1 + badge bar)
    const headerRect = { top: 100, bottom: 232, left: 240, right: 880 };
    // User selects the very first line of prose right beneath `.ww-atlas-article-header`
    const selectionRect = { top: 246, bottom: 270, left: 256, right: 620 };

    const pos = computeSelectionPillPosition({
      stageRect,
      headerRect,
      headingRects: [{ top: 142, bottom: 184, left: 240, right: 880 }],
      selectionRect,
      pillWidth: 336,
      pillHeight: 36,
      gap: 10,
    });

    const relHeaderBottom = headerRect.bottom - stageRect.top; // 132
    assert.equal(pos.adjustedForHeading, true);
    assert.ok(
      pos.top >= relHeaderBottom + 6,
      `pill top (${pos.top}) must sit cleanly below header bottom (${relHeaderBottom}) with zero overlap on badges`,
    );
  });

  it("dispatches rewritePassageSimpler to rpc.call('prose.simplify', { passage, nodeTitle })", async () => {
    const capturedCalls: Array<{ method: string; params: unknown }> = [];
    const base = makeMockRpc({
      simplifyProse: ({ passage }) =>
        makeProseSimplifyResult({
          originalPassage: passage,
          simplifiedPassage: "WikiWiz reads committed Git Markdown directly.",
          synthesisMode: "llm",
        }),
    });

    const wrappedRpc = {
      ...base.rpc,
      call: async <M extends Parameters<typeof base.rpc.call>[0]>(
        method: M,
        params: Parameters<typeof base.rpc.call<M>>[1],
      ) => {
        capturedCalls.push({ method, params });
        return base.rpc.call(method, params);
      },
    };

    const res = await rewritePassageSimpler(wrappedRpc, {
      passage: "  WikiWiz reads canonical committed Git Markdown directly.  ",
      nodeTitle: "D001: Hybrid Git-Markdown Storage",
    });

    assert.equal(capturedCalls.length, 1);
    assert.equal(capturedCalls[0]!.method, "prose.simplify");
    assert.deepEqual(capturedCalls[0]!.params, {
      passage: "WikiWiz reads canonical committed Git Markdown directly.",
      nodeTitle: "D001: Hybrid Git-Markdown Storage",
    });
    assert.equal(res.synthesisMode, "llm");
    assert.equal(res.simplifiedPassage, "WikiWiz reads committed Git Markdown directly.");
  });

  it("prefers l1Summary on catalog items and extracts clean L1 summaries from nodes.get(L1) without placeholder text", () => {
    const withL1 = makeCatalogItem({
      id: "D001-hybrid-git-markdown-storage",
      title: "D001: Hybrid Git-Markdown Storage",
      l0Signature:
        "[D001-hybrid-git-markdown-storage | decision | ratified-decision] — D001: Hybrid Git-Markdown Storage",
      l1Summary:
        "Canonical Markdown in Git paired with fast disposable SQLite sidecars.",
    });
    assert.equal(
      resolveCatalogItemPeekSummary(withL1),
      "Canonical Markdown in Git paired with fast disposable SQLite sidecars.",
    );

    // When l1Summary is missing and l0Signature merely repeats title, returns null to trigger async L1 read
    const withoutL1 = makeCatalogItem({
      id: "D001-hybrid-git-markdown-storage",
      title: "D001: Hybrid Git-Markdown Storage",
      l0Signature:
        "[D001-hybrid-git-markdown-storage | decision | ratified-decision] — D001: Hybrid Git-Markdown Storage",
    });
    assert.equal(resolveCatalogItemPeekSummary(withoutL1), null);

    // Async L1 node result produces real prose summary and never "Referenced document in this vault."
    const node = makeWikiNode({
      id: "D001-hybrid-git-markdown-storage",
      title: "D001: Hybrid Git-Markdown Storage",
      body: "# D001: Hybrid Git-Markdown Storage\n\nStore human-authored rules in Git Markdown and machine caches in SQLite sidecars.\n",
    });
    const digest = makeDigest(node, {
      l1Digest: [
        "node: D001-hybrid-git-markdown-storage",
        "title: D001: Hybrid Git-Markdown Storage",
        "summary:",
        "# D001: Hybrid Git-Markdown Storage",
        "",
        "Store human-authored rules in Git Markdown and machine caches in SQLite sidecars.",
      ].join("\n"),
    });
    const resolved = resolvePeekSummaryFromNodeResult(makeNodeGetResult({ node, digest }));
    assert.equal(
      resolved,
      "Store human-authored rules in Git Markdown and machine caches in SQLite sidecars.",
    );
    assert.notEqual(resolved, "Referenced document in this vault.");
  });

  it("snaps extractAnchoredKeyPoints to complete sentences <= 220 chars with zero ... or … truncations", () => {
    const catalogIndex = buildNodeTitleIndex([
      makeCatalogItem({
        id: "D003-tiered-epistemic-governance",
        title: "D003: Tiered Epistemic Governance",
        navTitle: "D003 · Human vs. AI write rules",
      }),
    ]);

    const body = [
      "# Sample Spec",
      "",
      "## Overview",
      "",
      "WikiWiz delivers scoped context at session start (for example, [[D003-tiered-epistemic-governance]] and v0.2.2 runtime checks) so coding sessions stay focused. Follow-up details live in the appendix.",
      "",
      "## Long Clause",
      "",
      "Every canonical document in the repository keeps human-authored metadata concise in Git Markdown while derived search indices, link edges, digest signatures, and proposal staging records live inside disposable local SQLite sidecars (spec-sqlite-ddl-v1, D001-hybrid-git-markdown-storage).",
    ].join("\n");

    const points = extractAnchoredKeyPoints({
      bodyMarkdown: body,
      catalogIndex,
      maxPoints: 5,
    });

    assert.equal(points.length, 2);
    for (const point of points) {
      assert.ok(
        point.text.length <= KEY_POINT_MAX_CHARS,
        `Key point "${point.text}" (${point.text.length} chars) must be <= ${KEY_POINT_MAX_CHARS}`,
      );
      assert.ok(/[.!?]$/u.test(point.text), `Key point "${point.text}" must end at a full sentence`);
      assert.equal(point.text.includes("..."), false, "must never contain ASCII ellipsis ...");
      assert.equal(point.text.includes("…"), false, "must never contain Unicode ellipsis …");
    }

    // Paren-depth guard kept `(for example, D003 · Human vs. AI write rules and v0.2.2 runtime checks)` intact!
    assert.match(points[0]!.text, /D003 · Human vs\. AI write rules/);
    assert.match(points[0]!.text, /so coding sessions stay focused\.$/);

    // Direct helper test on an unpunctuated > 220 char run-on sentence
    const longRunOn = snapExcerptToCompleteSentences(
      "This single sentence intentionally runs past two hundred and twenty characters without any period so we verify that clause snapping produces a clean terminal sentence rather than trailing off mid-word with three dots at the cutoff boundary",
      220,
    );
    assert.ok(longRunOn.length <= 220);
    assert.ok(longRunOn.endsWith("."));
    assert.equal(longRunOn.includes("..."), false);
    assert.equal(longRunOn.includes("…"), false);

    // Passage matcher locates prose even when rendered DOM text substituted concise `nav_title`
    const rawMd =
      "---\nid: test\n---\n\n# Test\n\nGrounded in [[D003-tiered-epistemic-governance]] for safety.\n";
    const match = findPassageRangeInMarkdown(
      rawMd,
      "Grounded in D003 · Human vs. AI write rules for safety.",
      catalogIndex,
    );
    assert.ok(match);
    assert.equal(match.startLine, 7);
  });

  it("parses fenced ``` and ~~~ code blocks in extractTocHeadings and parseMarkdownDocument without invalid /u escape crashes", () => {
    const docWithFences = [
      "# Spec Title",
      "",
      "## SQL Schema",
      "",
      "```sql",
      "CREATE TABLE nodes (id TEXT PRIMARY KEY);",
      "```",
      "",
      "~~~sh",
      "./Scripts/verify.sh",
      "~~~",
      "",
      "## Verification",
      "",
      "Passes offline.",
      "",
    ].join("\n");

    const headings = extractTocHeadings(docWithFences);
    assert.deepEqual(
      headings.map((h) => h.title),
      ["SQL Schema", "Verification"],
    );
    const parsed = parseRichMarkdownBlocks(docWithFences);
    assert.equal(parsed.filter((b) => b.kind === "code").length, 2);
  });
});
