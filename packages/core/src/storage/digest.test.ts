/**
 * Offline unit tests for deterministic `L0`/`L1` digest generation.
 *
 * Exercises `CUT1_FIXTURE_NODES` against `spec-node-anatomy-and-ontology` §6 token tiers and
 * `utf8-byte-ceil4-v1` token accounting.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { estimateTokens } from "../contracts/compiler.js";
import { CUT1_FIXTURE_NODES } from "../contracts/fixtures.js";
import type { WikiNode } from "../contracts/ontology.js";
import {
  DETERMINISTIC_DIGEST_GENERATOR,
  L1_MIN_SUMMARY_TOKENS,
  L1_TOKEN_LIMIT,
  createNodeDigestRecord,
  extractSectionHeadings,
  generateL0Signature,
  generateL1Digest,
  generateNodeDigest,
} from "./digest.js";

function fixtureNode(nodeId: string): WikiNode {
  const node = CUT1_FIXTURE_NODES.find((candidate) => candidate.id === nodeId);
  assert.ok(node, `missing fixture node: ${nodeId}`);
  return node;
}

test("L0 signatures match the [id | type | status | delivery] — thesis + scopes contract", () => {
  for (const node of CUT1_FIXTURE_NODES) {
    const signature = generateL0Signature(node);
    assert.equal(signature.includes("\n"), false, "L0 must be a single line");
    assert.equal(
      signature,
      generateNodeDigest(node).l0Signature,
      "L0 signature must be deterministic",
    );
    assert.ok(signature.startsWith(`[${node.id} | ${node.type} | ${node.status} | `));
    assert.ok(signature.includes(`${node.delivery ?? "-"}]`));
    assert.ok(signature.includes(node.title));
    for (const scope of node.scopes) {
      assert.ok(signature.includes(scope), `L0 must expose governed scope ${scope}`);
    }
    // The one-line thesis (title) must survive; no raw Markdown body leaks into L0.
    assert.equal(signature.includes(node.body.trim()), false);
  }
});

test("L0 signatures stay in the ~25–40 token disclosure tier", () => {
  const counts = CUT1_FIXTURE_NODES.map((node) => generateNodeDigest(node).l0Tokens);
  for (const [index, count] of counts.entries()) {
    assert.ok(
      count >= 25 && count <= 45,
      `L0 for ${CUT1_FIXTURE_NODES[index].id} is ${count} tokens (expected ~25–40 tier)`,
    );
  }
  const average = counts.reduce((total, count) => total + count, 0) / counts.length;
  assert.ok(average >= 25 && average <= 40, `average L0 tokens ${average} must be ~25–40`);
});

test("L1 digests are non-empty, within the 300-token ceiling, and token-accounted", () => {
  for (const node of CUT1_FIXTURE_NODES) {
    const digest = generateNodeDigest(node);
    assert.equal(digest.l1Tokens, estimateTokens(digest.l1Digest));
    assert.ok(digest.l1Tokens > 0);
    assert.ok(
      digest.l1Tokens <= L1_TOKEN_LIMIT,
      `L1 for ${node.id} is ${digest.l1Tokens} tokens (> ${L1_TOKEN_LIMIT})`,
    );
    assert.equal(digest.l0Tokens, estimateTokens(digest.l0Signature));
    assert.equal(digest.l2Tokens, estimateTokens(node.rawMarkdown));
    assert.ok(digest.l1Digest.startsWith(`node: ${node.id}`));
    assert.ok(digest.l1Digest.includes(`title: ${node.title}`));
  }
});

test("L1 includes deterministic key-sorted invariants", () => {
  assert.ok(
    generateL1Digest(fixtureNode("D116-ad-block-sizing")).includes(
      "invariants: ad_block_height_pt=244",
    ),
  );
  assert.ok(
    generateL1Digest(fixtureNode("spec-ad-rendering")).includes(
      "invariants: skeleton_fade_ms=120",
    ),
  );
  assert.ok(
    generateL1Digest(fixtureNode("ng-cut1-no-video-ads")).includes(
      "invariants: cut_line_phase=ads-v1",
    ),
  );

  const base = fixtureNode("note-exploratory-banner-animation");
  const sortedNode: WikiNode = {
    ...base,
    invariants: {
      zeta: "last",
      alpha: 1,
      array: ["b", "a"],
      nul: null,
      enabled: true,
    },
  };
  assert.ok(
    generateL1Digest(sortedNode).includes(
      "invariants: alpha=1; array=[b, a]; enabled=true; nul=null; zeta=last",
    ),
  );
  // A node without invariants must not emit an empty section.
  assert.equal(generateL1Digest(fixtureNode("principle-calm-surfaces")).includes("invariants:"), false);
});

test("L1 renders active outbound causal edges only (no tracked-by / external URIs)", () => {
  const digest = generateL1Digest(fixtureNode("D116-ad-block-sizing"));
  const constrainIndex = digest.indexOf("- constrains -> spec-ad-rendering");
  const supersedesIndex = digest.indexOf("- supersedes -> D082-legacy-banners");
  assert.ok(constrainIndex >= 0);
  assert.ok(supersedesIndex >= 0);
  assert.ok(constrainIndex < supersedesIndex, "L1 verbs render in canonical order");
  assert.equal(digest.includes("tracked-by"), false);
  assert.equal(digest.includes("linear://"), false);

  const specDigest = generateL1Digest(fixtureNode("spec-ad-rendering"));
  assert.ok(specDigest.includes("- derives-from -> D116-ad-block-sizing"));
  assert.ok(specDigest.includes("- derives-from -> principle-calm-surfaces"));

  // A node with no L1-relevant links must not emit an empty links section.
  assert.equal(generateL1Digest(fixtureNode("D082-legacy-banners")).includes("links:"), false);
});

test("L1 packs lead summary paragraphs and truncates deterministically at the ceiling", () => {
  const digest = generateL1Digest(fixtureNode("D116-ad-block-sizing"));
  assert.ok(digest.includes("summary:"));
  assert.ok(digest.includes("244pt"), "lead body paragraph must be summarized");

  const base = fixtureNode("note-exploratory-banner-animation");
  const longBody = Array.from({ length: 60 }, (_value, index) => `Paragraph ${index + 1}: deterministic summary sentence.`).join("\n\n");
  const longNode: WikiNode = { ...base, body: longBody };
  const first = generateL1Digest(longNode);
  const second = generateL1Digest(longNode);
  assert.equal(first, second);
  assert.ok(estimateTokens(first) <= L1_TOKEN_LIMIT);
  assert.ok(first.includes("Paragraph 1"));
  assert.equal(first.includes("Paragraph 60"), false, "far paragraphs must be dropped for budget");

  const singleHugeParagraph: WikiNode = { ...base, body: "word ".repeat(2000).trim() };
  const truncated = generateL1Digest(singleHugeParagraph);
  assert.ok(estimateTokens(truncated) <= L1_TOKEN_LIMIT);
  assert.ok(truncated.length > 0);

  const headlessBody: WikiNode = { ...base, body: "" };
  assert.equal(generateL1Digest(headlessBody).includes("summary:"), false);
});

test("WOS-204: extractSectionHeadings extracts ## outlines and L1 embeds compact sections line", () => {
  const body = [
    "# Top title",
    "",
    "Lead paragraph.",
    "",
    "## First Section",
    "Some body text.",
    "",
    "### Ignored Subheading",
    "```md",
    "## Ignored In Fence",
    "```",
    "",
    "## Second Section ##",
    "More text.",
    "",
    "## First Section",
    "Duplicate heading ignored.",
  ].join("\n");

  assert.deepEqual(extractSectionHeadings(body), ["First Section", "Second Section"]);

  const base = fixtureNode("spec-ad-rendering");
  const nodeWithSections: WikiNode = {
    ...base,
    body,
    rawMarkdown: `---\nid: ${base.id}\n---\n\n${body}`,
  };
  const record = createNodeDigestRecord(nodeWithSections, "2026-12-23T00:00:00.000Z");
  assert.deepEqual(record.sectionHeadings, ["First Section", "Second Section"]);
  assert.ok(record.l1Digest.includes("sections: ## First Section | ## Second Section"));
  assert.ok(record.l1Tokens <= L1_TOKEN_LIMIT);
});

test("createNodeDigestRecord produces content-addressed deterministic-v1 rows", () => {
  const node = fixtureNode("D116-ad-block-sizing");
  const record = createNodeDigestRecord(node, "2026-11-27T05:00:00.000Z");
  const generated = generateNodeDigest(node);

  assert.equal(record.nodeId, node.id);
  assert.equal(record.contentSha256, node.provenance.contentSha256);
  assert.equal(record.contentSha256.length, 64);
  assert.equal(record.l0Signature, generated.l0Signature);
  assert.equal(record.l1Digest, generated.l1Digest);
  assert.equal(record.l0Tokens, generated.l0Tokens);
  assert.equal(record.l1Tokens, generated.l1Tokens);
  assert.equal(record.l2Tokens, generated.l2Tokens);
  assert.equal(record.generator, DETERMINISTIC_DIGEST_GENERATOR);
  assert.equal(record.generator, "deterministic-v1");
  assert.equal(record.createdAt, "2026-11-27T05:00:00.000Z");
});

test("L1 reserves a deterministic summary floor on invariant-rich and link-heavy nodes", () => {
  const base = fixtureNode("spec-ad-rendering");
  const manyInvariants: Record<string, string | number | boolean> = {};
  for (let index = 0; index < 20; index += 1) {
    manyInvariants[`invariant_setting_${String(index).padStart(2, "0")}_threshold_px`] = index * 12;
  }
  const manyLinks = Array.from(
    { length: 16 },
    (_value, index) => `D${String(index + 1).padStart(3, "0")}-foundational-architecture-decision`,
  );
  const openingSentence =
    "WikiWiz's browser UI is designed as one quiet reading, editing, and review workspace shared across DSH, Code-OSS editors, and Antigravity MCP Apps.";
  const heavyNode: WikiNode = {
    ...base,
    id: "spec-human-ui-heavy",
    title: "Spec: WikiWiz UI Layout, Typography & Reading Experience",
    scopes: [
      "domain:ui-architecture",
      "domain:design",
      "surface:dsh-web-gui",
      "path:packages/dsh-plugin/src/client/**",
      "path:packages/ui/src/**",
    ],
    invariants: manyInvariants,
    links: { "derives-from": manyLinks },
    body: [
      "# Spec: WikiWiz UI Layout, Typography & Reading Experience",
      `${openingSentence} ${"Additional architectural guidance keeps navigation calm and deterministic. ".repeat(12)}`,
    ].join("\n\n"),
  };

  const first = generateL1Digest(heavyNode);
  const second = generateL1Digest(heavyNode);
  assert.equal(first, second, "heavy-node L1 digest must be byte-identical across calls");
  assert.ok(
    estimateTokens(first) <= L1_TOKEN_LIMIT,
    `L1 tokens ${estimateTokens(first)} exceeded ${L1_TOKEN_LIMIT}`,
  );

  const markerIndex = first.indexOf("\nsummary:\n");
  assert.ok(markerIndex > 0, `expected summary: marker in:\n${first}`);
  const head = first.slice(0, markerIndex + "\nsummary:\n".length);
  const summaryBody = first.slice(markerIndex + "\nsummary:\n".length);
  assert.ok(
    L1_TOKEN_LIMIT - estimateTokens(head) >= L1_MIN_SUMMARY_TOKENS,
    `expected at least ${L1_MIN_SUMMARY_TOKENS} summary tokens reserved, got ${L1_TOKEN_LIMIT - estimateTokens(head)}`,
  );
  assert.ok(
    summaryBody.includes(openingSentence),
    `expected opening sentence inside summary:, got:\n${summaryBody}`,
  );
  assert.ok(head.includes("invariant_setting_00_threshold_px=0"), "earliest sorted invariant kept");
  assert.equal(/(?:^|\n)links:\s*$/u.test(head.trimEnd()), false, "never emit dangling links: label");
});

test("L1 trims links, then invariants, then scopes, and still keeps summary on pathological headers", () => {
  const base = fixtureNode("spec-ad-rendering");
  const body = `Lead thesis explaining why deterministic trimming preserves readable copy. ${"Extra detail for filling the ceiling cleanly. ".repeat(20)}`;

  // 1. Links overflow while invariants fit: keep all invariants and leading links that fit.
  const linkHeavy: WikiNode = {
    ...base,
    invariants: { alpha_ms: 100, beta_px: 24 },
    links: {
      "derives-from": Array.from(
        { length: 24 },
        (_value, index) => `D${String(index + 1).padStart(3, "0")}-long-upstream-decision-record`,
      ),
    },
    body,
  };
  const linkHeavyDigest = generateL1Digest(linkHeavy);
  assert.ok(estimateTokens(linkHeavyDigest) <= L1_TOKEN_LIMIT);
  assert.ok(linkHeavyDigest.includes("invariants: alpha_ms=100; beta_px=24"));
  assert.ok(linkHeavyDigest.includes("\nlinks:\n- derives-from -> D001-long-upstream-decision-record"));
  assert.equal(linkHeavyDigest.includes("D024-long-upstream-decision-record"), false);
  assert.ok(linkHeavyDigest.includes("\nsummary:\nLead thesis explaining"));

  // 2. Scopes alone exceed header budget: trim scopes (and omit invariants/links) before summary.
  const scopeHeavy: WikiNode = {
    ...base,
    scopes: Array.from(
      { length: 40 },
      (_value, index) => `path:packages/module-${String(index).padStart(2, "0")}/src/**` as const,
    ),
    invariants: { alpha_ms: 100 },
    links: { "derives-from": ["D001-upstream"] },
    body,
  };
  const scopeHeavyDigest = generateL1Digest(scopeHeavy);
  assert.ok(estimateTokens(scopeHeavyDigest) <= L1_TOKEN_LIMIT);
  assert.ok(scopeHeavyDigest.includes("scopes: path:packages/module-00/src/**"));
  assert.equal(scopeHeavyDigest.includes("path:packages/module-39/src/**"), false);
  assert.equal(scopeHeavyDigest.includes("\ninvariants:"), false);
  assert.equal(scopeHeavyDigest.includes("\nlinks:"), false);
  assert.ok(scopeHeavyDigest.includes("\nsummary:\nLead thesis explaining"));

  // 3. Pathological title/owners exceeding header budget still preserves summary within ceiling.
  const pathological: WikiNode = {
    ...base,
    title: "Oversized canonical specification title ".repeat(40).trim(),
    owners: Array.from({ length: 40 }, (_value, index) => `owner-team-member-${index}`),
    body,
  };
  const pathologicalDigest = generateL1Digest(pathological);
  assert.ok(estimateTokens(pathologicalDigest) <= L1_TOKEN_LIMIT);
  assert.ok(pathologicalDigest.includes("\nsummary:\nLead thesis explaining"));

  // 4. Short body whose full header + body fits L1_TOKEN_LIMIT keeps all header metadata intact.
  const shortBodyHeavyHeader: WikiNode = {
    ...base,
    invariants: {
      first_invariant: "one",
      second_invariant: "two",
      third_invariant: "three",
      fourth_invariant: "four",
    },
    links: {
      "derives-from": [
        "D001-upstream-decision-alpha",
        "D002-upstream-decision-beta",
        "D003-upstream-decision-gamma",
        "D004-upstream-decision-delta",
      ],
    },
    body: "Short thesis.",
  };
  const shortBodyDigest = generateL1Digest(shortBodyHeavyHeader);
  assert.ok(estimateTokens(shortBodyDigest) <= L1_TOKEN_LIMIT);
  assert.ok(shortBodyDigest.includes("fourth_invariant=four"));
  assert.ok(shortBodyDigest.includes("- derives-from -> D004-upstream-decision-delta"));
  assert.ok(shortBodyDigest.endsWith("\nsummary:\nShort thesis."));
});
