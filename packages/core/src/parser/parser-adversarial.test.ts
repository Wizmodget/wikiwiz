/**
 * Independent adversarial suite for `@wikiwiz/core/parser` (`WOS-9`).
 *
 * Authored by the reviewer from the locked contracts, not from the implementation:
 * - `packages/core/src/contracts/{ontology,validation,fixtures}.ts`
 * - `wiki/specs/spec-node-anatomy-and-ontology.md` (`wizos-core-v1` node anatomy)
 * - `wiki/decisions/D001-hybrid-git-markdown-storage.md`, `D002-kernel-plus-domain-ontology.md`
 * - the WOS-9 acceptance criteria (zero-dependency YAML subset, node parser, manifest parser)
 *
 * Deliberately does NOT import or mirror the implementers' own test helpers, so a shared
 * wrong assumption cannot hide behind duplicated scaffolding. Every expectation below is
 * derived from a contract value or from documented YAML/Markdown semantics.
 *
 * Everything here is pure, offline, and deterministic: no Git, no network, no clock.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import {
  CUT1_FIXTURE_MANIFEST,
  CUT1_FIXTURE_NODES,
  DELIVERY_STATES,
  EPISTEMIC_STATUSES,
  LINK_VERBS,
  NODE_TYPES,
  SCOPE_NAMESPACES,
} from "../contracts/index.js";
import type { NodeDiagnostic, WikiNode } from "../contracts/index.js";
import { parseWorkspaceManifest } from "./manifest.js";
import {
  computeContentSha256,
  extractNodeTitle,
  extractWikilinks,
  parseWikiNode,
} from "./node.js";
import type {
  ParseWikiNodeInput,
  ParseWikiNodeResult,
  ParseYamlOptions,
  YamlDocument,
} from "./types.js";
import { parseYamlDocument } from "./yaml.js";

const YAML_PATH = "wiki/specs/spec-example.md";

function yaml(source: string, options?: ParseYamlOptions): YamlDocument {
  return parseYamlDocument(source, options);
}

function lines(...entries: readonly string[]): string {
  return entries.join("\n");
}

function codes(diagnostics: readonly NodeDiagnostic[]): readonly string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

function diagnosticLines(diagnostics: readonly NodeDiagnostic[]): readonly (number | undefined)[] {
  return diagnostics.map((diagnostic) => diagnostic.line);
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// YAML subset parser
// ---------------------------------------------------------------------------

describe("YAML subset parser — adversarial", () => {
  it("distinguishes '#' comments from '#' inside quoted and unquoted scalars", () => {
    const doc = yaml(
      lines(
        "# a full-line comment",
        "id: D1 # trailing comment after whitespace",
        'keep_double: "value # kept"',
        "keep_single: 'another # kept'",
        "literal_hash: value#kept", // '#' is only a comment token at line start or after whitespace
        "tab_comment: value\t# dropped",
        "only_comment: # nothing after this",
      ),
      { relativePath: YAML_PATH },
    );

    assert.deepEqual(doc.diagnostics, []);
    assert.deepEqual(doc.value, {
      id: "D1",
      keep_double: "value # kept",
      keep_single: "another # kept",
      literal_hash: "value#kept",
      tab_comment: "value",
      only_comment: null,
    });
  });

  it("parses single-quoted (literal '' escapes) and double-quoted (JSON-ish escapes) scalars", () => {
    const doc = yaml(
      lines(
        "single: 'it''s literal'",
        'double: "line\\nbreak\\ttab\\rreturn"',
        'escaped: "quote \\" and backslash \\\\"',
        'unicode: "\\u0041\\u00e9"',
        'trailing_comment: "value" # comment after a quoted scalar',
      ),
      { relativePath: YAML_PATH },
    );

    assert.deepEqual(doc.diagnostics, []);
    assert.deepEqual(doc.value, {
      single: "it's literal",
      double: "line\nbreak\ttab\rreturn",
      escaped: 'quote " and backslash \\',
      unicode: "A\u00e9",
      trailing_comment: "value",
    });
  });

  it("reports invalid escape sequences at the exact source line and drops the entry", () => {
    const unknown = yaml(lines("good: keep", 'bad: "a\\qb"', "after: kept"));
    assert.deepEqual(unknown.value, { good: "keep", after: "kept" });
    assert.equal(unknown.diagnostics.length, 1);
    assert.equal(unknown.diagnostics[0]?.code, "YAML_SYNTAX_ERROR");
    assert.equal(unknown.diagnostics[0]?.line, 2);

    const badUnicode = yaml('esc: "\\u00zz"');
    assert.deepEqual(badUnicode.value, {});
    assert.equal(badUnicode.diagnostics.length, 1);
    assert.equal(badUnicode.diagnostics[0]?.line, 1);
  });

  it("accepts CRLF documents and keeps line numbers accurate", () => {
    const doc = yaml(
      [
        "id: D-crlf",
        "owners:",
        "  - john",
        "  - jane",
        "nested:",
        "  flag: true",
        "",
      ].join("\r\n"),
      { relativePath: YAML_PATH },
    );

    assert.deepEqual(doc.diagnostics, []);
    assert.deepEqual(doc.value, {
      id: "D-crlf",
      owners: ["john", "jane"],
      nested: { flag: true },
    });
    assert.equal(doc.keyLines.get("id"), 1);
    assert.equal(doc.keyLines.get("owners"), 2);
    assert.equal(doc.keyLines.get("owners[0]"), 3);
    assert.equal(doc.keyLines.get("owners[1]"), 4);
    assert.equal(doc.keyLines.get("nested"), 5);
    assert.equal(doc.keyLines.get("nested.flag"), 6);
  });

  it("strips a leading UTF-8 BOM before the first key", () => {
    const doc = yaml("\uFEFFid: x\nlist:\n  - a\n");
    assert.deepEqual(doc.diagnostics, []);
    assert.deepEqual(doc.value, { id: "x", list: ["a"] });
    assert.equal(doc.keyLines.get("id"), 1);
    assert.equal(doc.keyLines.get("list"), 2);
    assert.equal(doc.keyLines.get("list[0]"), 3);
  });

  it("parses deeply nested mappings without recursing on the call stack", () => {
    const depth = 120;
    const source = Array.from(
      { length: depth },
      (_, level) => `${"  ".repeat(level)}k${level}:`,
    ).join("\n");

    const doc = yaml(source);
    assert.deepEqual(doc.diagnostics, []);

    let cursor: unknown = doc.value;
    for (let level = 0; level < depth - 1; level += 1) {
      assert.ok(typeof cursor === "object" && cursor !== null && !Array.isArray(cursor));
      const mapping = cursor as Record<string, unknown>;
      assert.equal(Object.keys(mapping).length, 1);
      cursor = mapping[`k${level}`];
    }
    assert.deepEqual(cursor, { k119: null });
    assert.equal(doc.keyLines.get("k0"), 1);
    assert.equal(doc.keyLines.get("k0.k1"), 2);
    assert.equal(doc.keyLines.get("k0.k1.k2"), 3);
  });

  it("records owning-key and per-element key lines for block sequences and inline arrays", () => {
    const doc = yaml(
      lines(
        "id: D116",
        "scopes:",
        "  - path:App/AdBanner.swift",
        "  - domain:monetization",
        "links:",
        "  supersedes:",
        "    - D082-legacy-banners",
        "  tracked-by: [linear://WOS-2, linear://WOS-3]",
        "matrix:",
        "  - [a, b]",
        "  -",
      ),
    );

    assert.deepEqual(doc.diagnostics, []);
    assert.deepEqual(doc.value, {
      id: "D116",
      scopes: ["path:App/AdBanner.swift", "domain:monetization"],
      links: {
        supersedes: ["D082-legacy-banners"],
        "tracked-by": ["linear://WOS-2", "linear://WOS-3"],
      },
      matrix: [["a", "b"], null],
    });
    assert.equal(doc.keyLines.get("scopes"), 2);
    assert.equal(doc.keyLines.get("scopes[0]"), 3);
    assert.equal(doc.keyLines.get("scopes[1]"), 4);
    assert.equal(doc.keyLines.get("links.supersedes"), 6);
    assert.equal(doc.keyLines.get("links.supersedes[0]"), 7);
    assert.equal(doc.keyLines.get("links.tracked-by"), 8);
    // Flow-array elements share the owning key's line.
    assert.equal(doc.keyLines.get("links.tracked-by[0]"), 8);
    assert.equal(doc.keyLines.get("links.tracked-by[1]"), 8);
    assert.equal(doc.keyLines.get("matrix[0]"), 10);
    assert.equal(doc.keyLines.get("matrix[0][0]"), 10);
    assert.equal(doc.keyLines.get("matrix[1]"), 11);
  });

  it("treats a comment-only block sequence item as an empty (null) item", () => {
    // YAML: the '-' starts an item; the rest of the line is a comment, so the item is null.
    // This guards the documented rule that '#' starts a comment "at start-of-line or after
    // whitespace, outside quotes" (see yaml.ts module docblock). Regression: WOS-9 review
    // found `- # placeholder` was parsed as the literal string "# placeholder".
    const doc = yaml(lines("items:", "  - # placeholder comment", "  - real"));
    assert.deepEqual(doc.diagnostics, []);
    assert.deepEqual(doc.value, { items: [null, "real"] });
    // keyLines still records the element line for the null item.
    assert.equal(doc.keyLines.get("items[0]"), 2);
    assert.equal(doc.keyLines.get("items[1]"), 3);

    const nested = yaml(lines("a:", "  b:", "    - # nested comment", "    - value"));
    assert.deepEqual(nested.diagnostics, []);
    assert.deepEqual(nested.value, { a: { b: [null, "value"] } });
    assert.equal(nested.keyLines.get("a.b[0]"), 3);
  });

  it("distinguishes YAML numbers/booleans/null from version-like strings", () => {
    const doc = yaml(
      lines(
        "version: 0.1.0",
        "prerelease: 0.2.2-rc.1",
        'quoted_version: "0.1.0"',
        "integer: 244",
        "negative: -8",
        "positive: +8",
        "float: 8.5",
        "leading_dot: .5",
        "exponent: 1e3",
        "upper_exponent: 2.5E+2",
        "trailing_dot: 1.",
        "underscored: 1_000",
        "hex: 0x10",
        "not_a_number: NaN",
        "infinity: .inf",
        "truthy: true",
        "falsy: false",
        "null_word: null",
        "tilde: ~",
        'quoted_null: "null"',
      ),
    );

    assert.deepEqual(doc.diagnostics, []);
    assert.deepEqual(doc.value, {
      version: "0.1.0",
      prerelease: "0.2.2-rc.1",
      quoted_version: "0.1.0",
      integer: 244,
      negative: -8,
      positive: 8,
      float: 8.5,
      leading_dot: 0.5,
      exponent: 1000,
      upper_exponent: 250,
      trailing_dot: 1,
      underscored: "1_000",
      hex: "0x10",
      not_a_number: "NaN",
      infinity: ".inf",
      truthy: true,
      falsy: false,
      null_word: null,
      tilde: null,
      quoted_null: "null",
    });
  });

  it("recovers from inconsistent indentation with exact line numbers", () => {
    const deeper = yaml(lines("a:", "  b: 1", "   c: 2"));
    assert.equal(deeper.diagnostics.length, 1);
    assert.equal(deeper.diagnostics[0]?.code, "YAML_SYNTAX_ERROR");
    assert.equal(deeper.diagnostics[0]?.line, 3);
    assert.deepEqual(deeper.value, { a: { b: 1 } });

    const dedent = yaml(lines("a:", "    b: 1", "  c: 2"));
    assert.equal(dedent.diagnostics.length, 1);
    assert.equal(dedent.diagnostics[0]?.line, 3);
    assert.deepEqual(dedent.value, { a: { b: 1 } });

    const sequenceOverIndent = yaml(lines("scopes:", "  - path:x", "    - path:y"));
    assert.equal(sequenceOverIndent.diagnostics.length, 1);
    assert.equal(sequenceOverIndent.diagnostics[0]?.line, 3);
    assert.deepEqual(sequenceOverIndent.value, { scopes: ["path:x"] });

    const mixedMapInSequence = yaml(lines("scopes:", "  - path:x", "  owner: john"));
    assert.equal(mixedMapInSequence.diagnostics.length, 1);
    assert.equal(mixedMapInSequence.diagnostics[0]?.line, 3);
    assert.deepEqual(mixedMapInSequence.value, { scopes: ["path:x"] });

    // A block sequence must be indented under its key; at the same indent it is an error.
    const unindentedSequence = yaml(lines("scopes:", "- path:x"));
    assert.equal(unindentedSequence.diagnostics.length, 1);
    assert.equal(unindentedSequence.diagnostics[0]?.line, 2);
    assert.deepEqual(unindentedSequence.value, { scopes: null });
  });

  it("rejects tab characters used for indentation but allows tabs inside values", () => {
    const leadingTab = yaml(lines("id: ok", "\tname: bad"));
    assert.deepEqual(leadingTab.value, { id: "ok" });
    assert.equal(leadingTab.diagnostics.length, 1);
    assert.equal(leadingTab.diagnostics[0]?.line, 2);

    const mixedTab = yaml(lines("id: ok", " \tname: bad"));
    assert.equal(mixedTab.diagnostics.length, 1);
    assert.equal(mixedTab.diagnostics[0]?.line, 2);

    const valueTab = yaml("key:\tvalue");
    assert.deepEqual(valueTab.diagnostics, []);
    assert.deepEqual(valueTab.value, { key: "value" });
  });

  it("reports unterminated quoted scalars at the exact line and keeps parsed siblings", () => {
    const double = yaml(lines("id: ok", 'title: "unterminated'), { relativePath: YAML_PATH });
    assert.deepEqual(double.value, { id: "ok" });
    assert.equal(double.diagnostics.length, 1);
    assert.equal(double.diagnostics[0]?.code, "YAML_SYNTAX_ERROR");
    assert.equal(double.diagnostics[0]?.severity, "error");
    assert.equal(double.diagnostics[0]?.relativePath, YAML_PATH);
    assert.equal(double.diagnostics[0]?.line, 2);

    const single = yaml(lines("id: ok", "title: 'unterminated"));
    assert.deepEqual(single.value, { id: "ok" });
    assert.equal(single.diagnostics.length, 1);
    assert.equal(single.diagnostics[0]?.line, 2);
  });

  it("reports malformed inline arrays at the exact line", () => {
    const missingClose = yaml(lines("owners: [john, jane", "id: ok"));
    assert.deepEqual(missingClose.value, { id: "ok" });
    assert.equal(missingClose.diagnostics.length, 1);
    assert.equal(missingClose.diagnostics[0]?.line, 1);

    const trailingGarbage = yaml(lines("owners: [a] garbage"));
    assert.deepEqual(trailingGarbage.value, {});
    assert.equal(trailingGarbage.diagnostics.length, 1);
    assert.equal(trailingGarbage.diagnostics[0]?.line, 1);

    const emptyElement = yaml("owners: [a,,b]");
    assert.deepEqual(emptyElement.value, {});
    assert.equal(emptyElement.diagnostics.length, 1);
    assert.equal(emptyElement.diagnostics[0]?.line, 1);

    const nestedFlow = yaml("owners: [[a]]");
    assert.deepEqual(nestedFlow.value, {});
    assert.equal(nestedFlow.diagnostics.length, 1);
    assert.equal(nestedFlow.diagnostics[0]?.line, 1);
    assert.match(nestedFlow.diagnostics[0]?.message ?? "", /nested flow collections/);
  });

  it("rejects block scalars, flow mappings, and document markers without throwing", () => {
    for (const indicator of ["|", "|-", ">", ">+", "|+2"]) {
      const blockScalar = yaml(lines(`summary: ${indicator}`, "  hidden line", "id: after"));
      assert.deepEqual(blockScalar.value, { summary: null, id: "after" }, indicator);
      assert.equal(blockScalar.diagnostics.length, 1, indicator);
      assert.equal(blockScalar.diagnostics[0]?.line, 1, indicator);
      assert.match(blockScalar.diagnostics[0]?.message ?? "", /block scalars/);
    }

    const flowMapping = yaml(lines("nested: {a: 1}", "id: ok"));
    assert.deepEqual(flowMapping.value, { nested: null, id: "ok" });
    assert.equal(flowMapping.diagnostics.length, 1);
    assert.equal(flowMapping.diagnostics[0]?.line, 1);
    assert.match(flowMapping.diagnostics[0]?.message ?? "", /flow mappings/);

    const documentMarkers = yaml(lines("---", "id: ok", "..."));
    assert.deepEqual(documentMarkers.value, { id: "ok" });
    assert.deepEqual(diagnosticLines(documentMarkers.diagnostics), [1, 3]);
    assert.ok(
      documentMarkers.diagnostics.every((diagnostic) =>
        /document markers/.test(diagnostic.message),
      ),
    );
  });

  it("produces an empty mapping for empty and comment-only documents", () => {
    for (const source of ["", "\n\n", "# one\n  # two\n", "\uFEFF", "   \n\t\n"]) {
      const doc = yaml(source);
      assert.deepEqual(doc.value, {}, JSON.stringify(source));
      assert.deepEqual(doc.diagnostics, [], JSON.stringify(source));
    }
  });

  it("rejects duplicate mapping keys per mapping with line-accurate diagnostics", () => {
    // YAML forbids duplicate keys. The subset parser reports each duplicate at its own
    // line (deterministic recovery keeps last value/key line) and keeps parsing so an
    // indented child block below the duplicate still opens its own frame.
    const doc = yaml(lines("id: first", "id: second", "nested:", "  k: 1", "  k: 2"));
    assert.deepEqual(codes(doc.diagnostics), ["YAML_SYNTAX_ERROR", "YAML_SYNTAX_ERROR"]);
    assert.deepEqual(diagnosticLines(doc.diagnostics), [2, 5]);
    assert.match(doc.diagnostics[0]?.message ?? "", /duplicate mapping key "id"/);
    assert.match(doc.diagnostics[1]?.message ?? "", /duplicate mapping key "nested\.k"/);
    assert.ok(doc.diagnostics.every((diagnostic) => diagnostic.severity === "error"));
    assert.deepEqual(doc.value, { id: "second", nested: { k: 2 } });
    assert.equal(doc.keyLines.get("id"), 2);
    assert.equal(doc.keyLines.get("nested.k"), 5);

    // A pending key (empty value awaiting a child block) is a declaration too.
    const pending = yaml(lines("a:", "a: 1"));
    assert.deepEqual(codes(pending.diagnostics), ["YAML_SYNTAX_ERROR"]);
    assert.deepEqual(diagnosticLines(pending.diagnostics), [2]);
    assert.match(pending.diagnostics[0]?.message ?? "", /duplicate mapping key "a"/);
    assert.deepEqual(pending.value, { a: 1 });

    // Duplicate keys that each own an indented child mapping keep outer alignment.
    const childBlocks = yaml(lines("server:", "  host: a", "server:", "  host: b", "tail: ok"));
    assert.deepEqual(codes(childBlocks.diagnostics), ["YAML_SYNTAX_ERROR"]);
    assert.deepEqual(diagnosticLines(childBlocks.diagnostics), [3]);
    assert.match(childBlocks.diagnostics[0]?.message ?? "", /duplicate mapping key "server"/);
    assert.deepEqual(childBlocks.value, { server: { host: "b" }, tail: "ok" });

    // Identical keys in *different* mappings are legal (duplicate tracking is per frame).
    const siblings = yaml(
      lines("frontier:", "  posture: a", "economy:", "  posture: b"),
    );
    assert.deepEqual(siblings.diagnostics, []);
    assert.deepEqual(siblings.value, {
      frontier: { posture: "a" },
      economy: { posture: "b" },
    });
  });

  it("applies lineOffset to diagnostics and key lines", () => {
    const doc = yaml(lines("id: ok", 'title: "unterminated'), { lineOffset: 10 });
    assert.equal(doc.keyLines.get("id"), 11);
    assert.equal(doc.diagnostics.length, 1);
    assert.equal(doc.diagnostics[0]?.code, "YAML_SYNTAX_ERROR");
    assert.equal(doc.diagnostics[0]?.line, 12);
  });

  it("never throws on a large malformed document and reports one error per bad line", () => {
    const repetitions = 250;
    const blocks: string[] = [];
    const expectedLines: number[] = [];
    for (let iteration = 0; iteration < repetitions; iteration += 1) {
      blocks.push(`good_${iteration}: ${iteration}`);
      blocks.push(`bad key ${iteration}: value`); // invalid mapping key
      expectedLines.push(blocks.length);
      blocks.push(`\tbad_tab_${iteration}: value`); // tab indentation
      expectedLines.push(blocks.length);
      blocks.push(`bad_quote_${iteration}: "unterminated`); // unterminated quote
      expectedLines.push(blocks.length);
      blocks.push(`bad_flow_${iteration}: [a, b`); // unterminated inline array
      expectedLines.push(blocks.length);
    }

    const doc = yaml(blocks.join("\n"));

    assert.equal(doc.diagnostics.length, expectedLines.length);
    assert.ok(doc.diagnostics.every((diagnostic) => diagnostic.code === "YAML_SYNTAX_ERROR"));
    // Exactly one error per offending line, in source order, at the exact line.
    assert.deepEqual(diagnosticLines(doc.diagnostics), expectedLines);
    for (let iteration = 0; iteration < repetitions; iteration += 1) {
      assert.equal((doc.value as Record<string, unknown>)[`good_${iteration}`], iteration);
    }
    assert.equal(Object.keys(doc.value).length, repetitions);
  });
});

// ---------------------------------------------------------------------------
// Canonical node parser
// ---------------------------------------------------------------------------

const NODE_BASE: Omit<ParseWikiNodeInput, "rawMarkdown" | "relativePath"> = {
  workspaceId: "wikiwiz",
  vaultRole: "product-workspace",
  inherited: false,
  sourceRef: "worktree",
  commitSha: null,
  blobSha: null,
};

function parseNode(
  rawMarkdown: string,
  // Default is deliberately extension-less so generic schema tests skip the filename-parity check.
  relativePath = "wiki/notes/node",
  overrides?: Partial<ParseWikiNodeInput>,
): ParseWikiNodeResult {
  return parseWikiNode({ ...NODE_BASE, rawMarkdown, relativePath, ...overrides });
}

function nodeDocument(
  frontmatterLines: readonly string[],
  bodyLines: readonly string[] = [],
): string {
  return ["---", ...frontmatterLines, "---", "", ...bodyLines].join("\n");
}

function expectNode(result: ParseWikiNodeResult): WikiNode {
  assert.ok(result.node !== null, `expected a parsed node, diagnostics: ${codes(result.diagnostics).join(", ")}`);
  return result.node;
}

describe("canonical node parser — adversarial", () => {
  it("round-trips every CUT1_FIXTURE_NODES node byte-for-byte (contract oracle)", () => {
    for (const fixture of CUT1_FIXTURE_NODES) {
      const result = parseWikiNode({
        rawMarkdown: fixture.rawMarkdown,
        relativePath: fixture.provenance.relativePath,
        workspaceId: fixture.provenance.workspaceId,
        vaultRole: fixture.provenance.vaultRole,
        inherited: fixture.provenance.inherited,
        sourceRef: fixture.provenance.sourceRef,
        commitSha: fixture.provenance.commitSha,
        blobSha: fixture.provenance.blobSha,
      });

      assert.deepEqual(result.diagnostics, [], `diagnostics for fixture "${fixture.id}"`);
      assert.deepEqual(result.node, fixture, `parsed fixture "${fixture.id}"`);
    }
  });

  it("reports missing frontmatter and missing/non-string ids", () => {
    const noFrontmatter = parseNode("# Just a body\n");
    assert.equal(noFrontmatter.node, null);
    assert.deepEqual(codes(noFrontmatter.diagnostics), ["MISSING_FRONTMATTER"]);
    assert.equal(noFrontmatter.diagnostics[0]?.line, 1);

    const noClosingFence = parseNode("---\nid: n\nowners: [a]\n# body only\n");
    assert.equal(noClosingFence.node, null);
    assert.deepEqual(codes(noClosingFence.diagnostics), ["MISSING_FRONTMATTER"]);

    const missingId = parseNode(nodeDocument(["type: note", "owners: [a]"]));
    assert.equal(missingId.node, null);
    assert.deepEqual(codes(missingId.diagnostics), ["MISSING_NODE_ID"]);

    const numericId = parseNode(nodeDocument(["id: 42", "owners: [a]"]));
    assert.equal(numericId.node, null);
    assert.deepEqual(codes(numericId.diagnostics), ["MISSING_NODE_ID"]);
    assert.equal(numericId.diagnostics[0]?.line, 2);
  });

  it("reports FILENAME_ID_MISMATCH but keeps the parsed node, and skips non-.md paths", () => {
    const mismatch = parseNode(
      nodeDocument(["id: actual-id", "owners: [a]"]),
      "wiki/notes/different-id.md",
    );
    const node = expectNode(mismatch);
    assert.equal(node.id, "actual-id");
    assert.deepEqual(codes(mismatch.diagnostics), ["FILENAME_ID_MISMATCH"]);
    assert.equal(mismatch.diagnostics[0]?.line, 2);

    const nonMarkdownPath = parseNode(
      nodeDocument(["id: any-id", "owners: [a]"]),
      "wiki/notes/no-extension",
    );
    expectNode(nonMarkdownPath);
    assert.deepEqual(nonMarkdownPath.diagnostics, []);
  });

  it("extracts only a genuinely leading H1 title (prose-first bodies fall back to id)", () => {
    // spec-node-anatomy-and-ontology §1: title is the "leading `# Heading`".
    assert.equal(extractNodeTitle("\n  \n# Leading Heading\n\nprose"), "Leading Heading");
    assert.equal(extractNodeTitle("# Trimmed Title   \n"), "Trimmed Title");
    assert.equal(extractNodeTitle("Intro prose.\n\n# Later Heading"), null);
    assert.equal(extractNodeTitle("#NoSpaceHeading"), null);
    assert.equal(extractNodeTitle("## Second-level heading"), null);
    assert.equal(extractNodeTitle("\r\n# CRLF Heading\r\n"), "CRLF Heading");
    assert.equal(extractNodeTitle(""), null);

    const proseFirst = parseNode(
      nodeDocument(
        ["id: prose-first", "owners: [a]"],
        ["Intro prose before any heading.", "", "# Later Heading"],
      ),
    );
    assert.deepEqual(proseFirst.diagnostics, []);
    assert.equal(expectNode(proseFirst).title, "prose-first");

    const leading = parseNode(
      nodeDocument(["id: leading-title", "owners: [a]"], ["# Real Title", "", "Body."]),
    );
    assert.equal(expectNode(leading).title, "Real Title");

    const emptyBody = parseNode(nodeDocument(["id: empty-body", "owners: [a]"]));
    assert.equal(expectNode(emptyBody).title, "empty-body");
  });

  it("excludes wikilinks inside fenced and inline code (multiple, unclosed, indented fences)", () => {
    const body = [
      "# Link Test",
      "",
      "Visible [[alpha-link]] and `[[inline-link]]`.",
      "",
      "```",
      "[[fenced-one]]",
      "```",
      "",
      "  ```js",
      "  [[fenced-indented]]",
      "  ```",
      "",
      "Again [[alpha-link]] and [[beta-link]].",
      "",
      "```text",
      "[[inside-unclosed-fence]]",
    ];
    const result = parseNode(nodeDocument(["id: link-node", "owners: [a]"], body));
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(expectNode(result).wikilinks, ["alpha-link", "beta-link"]);
    assert.deepEqual(extractWikilinks("[[a]] [[b]] [[a]] [[c]]"), ["a", "b", "c"]);
  });

  it("excludes wikilinks inside tilde fenced code blocks (any run length >= 3)", () => {
    // CommonMark: a tilde fence (~~~ or longer) is a fenced code block exactly like ```.
    // Regression: WOS-9 review found ~~~ blocks leaked [[wikilinks]] as prose.
    const body = [
      "# Tilde Fences",
      "",
      "Prose [[visible-one]].",
      "",
      "~~~",
      "[[tilde-three]]",
      "~~~",
      "",
      "~~~~js",
      "[[tilde-four]]",
      "~~~~",
      "",
      "~~~~~",
      "[[tilde-five-unclosed]]",
    ];
    const result = parseNode(nodeDocument(["id: tilde-node", "owners: [a]"], body));
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(expectNode(result).wikilinks, ["visible-one"]);
  });

  it("excludes wikilinks inside multi-backtick inline code spans (matching run length)", () => {
    // CommonMark inline code: a span opens with N backticks and closes with exactly N.
    // Regression: WOS-9 review found ``[[target]]`` leaked its content.
    assert.deepEqual(
      extractWikilinks("[[one]] `[[single]]` ``[[double]]`` ```[[triple]]``` [[two]]"),
      ["one", "two"],
    );
    // A double-backtick span may contain a single backtick without terminating early.
    assert.deepEqual(extractWikilinks("``code with ` tick and [[hidden]]`` [[kept]]"), [
      "kept",
    ]);
    // CommonMark: an unmatched backtick run is literal text, so the wikilink stays prose.
    assert.deepEqual(extractWikilinks("[[kept]] ``unterminated [[hidden]]"), ["kept", "hidden"]);
  });


  it("accepts canonical wikilink target characters and ignores malformed spans", () => {
    assert.deepEqual(extractWikilinks("[[a.b/c:d-e]]"), ["a.b/c:d-e"]);
    assert.deepEqual(extractWikilinks("[[x y]]"), []);
    assert.deepEqual(extractWikilinks("[[]]"), []);
    // Inline code spans are excluded; prose spans around them are kept in order.
    assert.deepEqual(extractWikilinks("[[one]] `[[two]]` [[three]]"), ["one", "three"]);
  });

  it("handles missing trailing newlines and a closing fence at end-of-file", () => {
    const noTrailingNewline = parseNode(
      "---\nid: no-trailing\nowners: [a]\n---\n# Title Without Newline",
    );
    const parsed = expectNode(noTrailingNewline);
    assert.deepEqual(noTrailingNewline.diagnostics, []);
    assert.equal(parsed.title, "Title Without Newline");
    assert.equal(parsed.body, "# Title Without Newline");
    assert.equal(parsed.rawMarkdown, "---\nid: no-trailing\nowners: [a]\n---\n# Title Without Newline");

    const fenceAtEof = parseNode("---\nid: fence-at-eof\nowners: [a]\n---");
    const fenceNode = expectNode(fenceAtEof);
    assert.equal(fenceNode.body, "");
    assert.equal(fenceNode.title, "fence-at-eof");
  });

  it("parses CRLF documents and preserves the raw bytes", () => {
    const raw = [
      "---",
      "id: crlf-node",
      "owners: [a]",
      "scopes:",
      "  - domain:test",
      "---",
      "",
      "# CRLF Node",
      "",
      "Body line.",
    ].join("\r\n");
    const result = parseNode(raw);
    assert.deepEqual(result.diagnostics, []);
    const node = expectNode(result);
    assert.equal(node.title, "CRLF Node");
    assert.equal(node.body, "# CRLF Node\r\n\r\nBody line.");
    assert.equal(node.rawMarkdown, raw);
    assert.deepEqual(node.scopes, ["domain:test"]);
  });

  it("parses a BOM-prefixed document and hashes the raw bytes exactly", () => {
    const raw = "\uFEFF---\nid: bom-node\nowners: [a]\n---\n\n# BOM Title\n";
    const result = parseNode(raw);
    assert.deepEqual(result.diagnostics, []);
    const node = expectNode(result);
    assert.equal(node.id, "bom-node");
    assert.equal(node.title, "BOM Title");
    assert.equal(node.provenance.contentSha256, sha256Hex(raw));
  });

  it("computes lowercase 64-char SHA-256 exactly (known vectors)", () => {
    assert.equal(
      computeContentSha256("abc"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    assert.equal(
      computeContentSha256(""),
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    const unicode = "caf\u00e9 \u2014 unicode \u{1f680}\n";
    assert.equal(computeContentSha256(unicode), sha256Hex(unicode));
    assert.match(computeContentSha256("anything"), /^[0-9a-f]{64}$/);
  });

  it("accepts every contract enum value and falls back from invalid ones with exact lines", () => {
    for (const type of NODE_TYPES) {
      const accepted = parseNode(nodeDocument(["id: n", "owners: [a]", `type: ${type}`]));
      assert.deepEqual(accepted.diagnostics, [], `type ${type}`);
      assert.equal(expectNode(accepted).type, type);
    }
    for (const status of EPISTEMIC_STATUSES) {
      const accepted = parseNode(nodeDocument(["id: n", "owners: [a]", `status: ${status}`]));
      assert.deepEqual(accepted.diagnostics, [], `status ${status}`);
      assert.equal(expectNode(accepted).status, status);
    }
    for (const delivery of DELIVERY_STATES) {
      const accepted = parseNode(nodeDocument(["id: n", "owners: [a]", `delivery: ${delivery}`]));
      assert.deepEqual(accepted.diagnostics, [], `delivery ${delivery}`);
      assert.equal(expectNode(accepted).delivery, delivery);
    }

    const invalid = parseNode(
      nodeDocument([
        "id: n",
        "type: bogus-type",
        "status: bogus-status",
        "delivery: bogus-delivery",
        "owners: [a]",
      ]),
    );
    assert.deepEqual(codes(invalid.diagnostics), [
      "INVALID_NODE_TYPE",
      "INVALID_EPISTEMIC_STATUS",
      "INVALID_DELIVERY_STATE",
    ]);
    assert.deepEqual(diagnosticLines(invalid.diagnostics), [3, 4, 5]);
    const fallback = expectNode(invalid);
    assert.equal(fallback.type, "note");
    assert.equal(fallback.status, "exploratory");
    assert.equal("delivery" in fallback, false);
  });

  it("validates owners: required, array of non-empty strings", () => {
    const missing = parseNode(nodeDocument(["id: n", "type: note"]));
    assert.deepEqual(codes(missing.diagnostics), ["INVALID_OWNERS"]);
    assert.deepEqual(expectNode(missing).owners, []);

    const scalar = parseNode(nodeDocument(["id: n", "owners: john"]));
    assert.deepEqual(codes(scalar.diagnostics), ["INVALID_OWNERS"]);
    assert.equal(scalar.diagnostics[0]?.line, 3);

    const invalidEntries = parseNode(nodeDocument(["id: n", "owners: [valid, 42, \"\"]"]));
    assert.deepEqual(codes(invalidEntries.diagnostics), ["INVALID_OWNERS"]);
    assert.deepEqual(expectNode(invalidEntries).owners, ["valid"]);
    assert.equal(invalidEntries.diagnostics[0]?.line, 3);

    // A comment-only block-sequence placeholder is YAML `null`, never an owner string.
    // The parser's documented recovery rule drops the invalid (non-string) entry and
    // reports exactly one INVALID_OWNERS diagnostic.
    const commentedPlaceholder = parseNode(
      nodeDocument([
        "id: n",
        "owners:",
        "  - # TODO add a real owner",
        "  - john",
      ]),
    );
    assert.deepEqual(codes(commentedPlaceholder.diagnostics), ["INVALID_OWNERS"]);
    assert.equal(commentedPlaceholder.diagnostics[0]?.line, 4);
    assert.deepEqual(expectNode(commentedPlaceholder).owners, ["john"]);

    // `verifyGraph`'s `isValidOwners` requires a non-empty list; the parser reports the
    // same invariant at parse time with a file-accurate line. `verifyGraph` suppresses
    // its graph-level duplicate through its load-diagnostic (code, relativePath) dedupe.
    const emptyList = parseNode(nodeDocument(["id: n", "owners: []"]));
    assert.deepEqual(codes(emptyList.diagnostics), ["INVALID_OWNERS"]);
    assert.equal(emptyList.diagnostics[0]?.line, 3);
    assert.deepEqual(expectNode(emptyList).owners, []);
  });

  it("validates every scope namespace and drops invalid selectors per entry at element lines", () => {
    for (const namespace of SCOPE_NAMESPACES) {
      const accepted = parseNode(
        nodeDocument(["id: n", "owners: [a]", "scopes:", `  - ${namespace}:some/pattern`]),
      );
      assert.deepEqual(accepted.diagnostics, [], namespace);
      assert.deepEqual(expectNode(accepted).scopes, [`${namespace}:some/pattern`]);
    }

    const invalidBlock = parseNode(
      nodeDocument([
        "id: n",
        "owners: [a]",
        "scopes:",
        "  - not-a-selector",
        "  - :pattern",
        "  - unknown:thing",
        "  - domain:monetization",
        "  - 42",
      ]),
    );
    assert.deepEqual(codes(invalidBlock.diagnostics), [
      "INVALID_SCOPE_SELECTOR",
      "INVALID_SCOPE_SELECTOR",
      "INVALID_SCOPE_SELECTOR",
      "INVALID_SCOPE_SELECTOR",
    ]);
    assert.deepEqual(diagnosticLines(invalidBlock.diagnostics), [5, 6, 7, 9]);
    assert.deepEqual(expectNode(invalidBlock).scopes, ["domain:monetization"]);

    // Flow-array entries share the owning key's line.
    const invalidFlow = parseNode(
      nodeDocument(["id: n", "owners: [a]", "scopes: [path:ok, bad, 42]"]),
    );
    assert.deepEqual(diagnosticLines(invalidFlow.diagnostics), [4, 4]);
    assert.deepEqual(expectNode(invalidFlow).scopes, ["path:ok"]);

    const nonArray = parseNode(nodeDocument(["id: n", "owners: [a]", "scopes: 42"]));
    assert.deepEqual(codes(nonArray.diagnostics), ["INVALID_SCOPE_SELECTOR"]);
    assert.equal(nonArray.diagnostics[0]?.line, 4);
  });

  it("validates invariants: scalars/arrays accepted, nested structures dropped at their line", () => {
    const accepted = parseNode(
      nodeDocument([
        "id: n",
        "owners: [a]",
        "invariants:",
        "  height: 244",
        "  phase: ads-v1",
        "  enabled: true",
        "  empty: null",
        "  list: [1, two, false]",
      ]),
    );
    assert.deepEqual(accepted.diagnostics, []);
    assert.deepEqual(expectNode(accepted).invariants, {
      height: 244,
      phase: "ads-v1",
      enabled: true,
      empty: null,
      list: [1, "two", false],
    });

    const invalid = parseNode(
      nodeDocument([
        "id: n",
        "owners: [a]",
        "invariants:",
        "  good: 1",
        "  nested:",
        "    deep: 2",
        "  non_finite: 1e999",
      ]),
    );
    assert.deepEqual(codes(invalid.diagnostics), ["INVALID_INVARIANTS", "INVALID_INVARIANTS"]);
    assert.deepEqual(diagnosticLines(invalid.diagnostics), [6, 8]);
    assert.deepEqual(expectNode(invalid).invariants, { good: 1 });

    const nonMapping = parseNode(nodeDocument(["id: n", "owners: [a]", "invariants: [1, 2]"]));
    assert.deepEqual(codes(nonMapping.diagnostics), ["INVALID_INVARIANTS"]);
    assert.equal(nonMapping.diagnostics[0]?.line, 4);
  });

  it("validates links: all verbs accepted, external URIs preserved, bad shapes dropped", () => {
    const linkBlock: string[] = ["id: n", "owners: [a]", "links:"];
    for (const verb of LINK_VERBS) {
      // `tracked-by` is declared once below with explicit external URIs; declaring it
      // here too would (correctly) trip the duplicate-key diagnostic.
      if (verb === "tracked-by") continue;
      linkBlock.push(`  ${verb}:`, `    - target-${verb}`);
    }
    linkBlock.push("  tracked-by:", "    - linear://WOS-9", "    - wizwork://wave/1");
    const accepted = parseNode(nodeDocument(linkBlock));
    assert.deepEqual(accepted.diagnostics, []);
    const links = expectNode(accepted).links;
    for (const verb of LINK_VERBS) {
      assert.ok(Array.isArray(links[verb]), `missing verb ${verb}`);
    }
    assert.deepEqual(links["tracked-by"], ["linear://WOS-9", "wizwork://wave/1"]);

    const invalid = parseNode(
      nodeDocument([
        "id: n",
        "owners: [a]",
        "links:",
        "  bogus-verb:",
        "    - somewhere",
        "  derives-from: not-an-array",
        "  constrains:",
        "    - good-target",
        "    - 42",
      ]),
    );
    assert.deepEqual(codes(invalid.diagnostics), [
      "UNKNOWN_LINK_VERB",
      "INVALID_LINK_TARGET",
      "INVALID_LINK_TARGET",
    ]);
    assert.deepEqual(diagnosticLines(invalid.diagnostics), [5, 7, 10]);
    assert.deepEqual(expectNode(invalid).links, { constrains: ["good-target"] });

    const nonMapping = parseNode(nodeDocument(["id: n", "owners: [a]", "links: 5"]));
    assert.deepEqual(codes(nonMapping.diagnostics), ["INVALID_LINK_TARGET"]);
    assert.equal(nonMapping.diagnostics[0]?.line, 4);
  });

  it("validates needs_review as a strict YAML boolean", () => {
    const enabled = parseNode(nodeDocument(["id: n", "owners: [a]", "needs_review: true"]));
    assert.deepEqual(enabled.diagnostics, []);
    assert.equal(expectNode(enabled).needsReview, true);

    const disabled = parseNode(nodeDocument(["id: n", "owners: [a]", "needs_review: false"]));
    assert.deepEqual(disabled.diagnostics, []);
    assert.equal("needsReview" in expectNode(disabled), false);

    const omitted = parseNode(nodeDocument(["id: n", "owners: [a]"]));
    assert.deepEqual(omitted.diagnostics, []);
    assert.equal("needsReview" in expectNode(omitted), false);

    // Every non-boolean representation is a YAML syntax error at the field's line, and
    // the field is dropped rather than silently coerced/ignored.
    const invalidNeedsReview: readonly (readonly string[])[] = [
      ['needs_review: "true"'],
      ['needs_review: "false"'],
      ["needs_review: 1"],
      ["needs_review: 0"],
      ["needs_review: null"],
      ["needs_review: [true]"],
      ["needs_review:", "  nested: true"],
    ];
    for (const invalid of invalidNeedsReview) {
      const result = parseNode(nodeDocument(["id: n", "owners: [a]", ...invalid]));
      assert.deepEqual(codes(result.diagnostics), ["YAML_SYNTAX_ERROR"], JSON.stringify(invalid));
      assert.equal(result.diagnostics[0]?.line, 4, JSON.stringify(invalid));
      assert.match(result.diagnostics[0]?.message ?? "", /"needs_review"/);
      assert.equal("needsReview" in expectNode(result), false, JSON.stringify(invalid));
    }
  });

  it("propagates YAML syntax errors from frontmatter with file-accurate line numbers", () => {
    const raw = lines(
      "---",
      "id: bad-yaml",
      "owners: [a]",
      'status: "unterminated',
      "---",
      "",
      "# Body",
    );
    const result = parseNode(raw);
    assert.deepEqual(codes(result.diagnostics), ["YAML_SYNTAX_ERROR"]);
    assert.equal(result.diagnostics[0]?.line, 4);
    assert.equal(result.diagnostics[0]?.relativePath, "wiki/notes/node");
    const node = expectNode(result);
    // Best-effort recovery: the malformed field is dropped, the node still parses.
    assert.equal(node.id, "bad-yaml");
    assert.equal(node.status, "exploratory");
  });

  it("ignores unknown frontmatter keys for forward compatibility", () => {
    const result = parseNode(
      nodeDocument([
        "id: future-node",
        "owners: [a]",
        "future_field: true",
        "another_future:",
        "  nested: 1",
      ]),
    );
    assert.deepEqual(result.diagnostics, []);
    assert.equal(expectNode(result).id, "future-node");
  });

  it("computes provenance exactly from the raw document and explicit input fields", () => {
    const raw = nodeDocument(["id: provenance-node", "owners: [a]"], ["# Provenance"]);
    const relativePath = "wiki/notes/provenance-node.md";
    const commitSha = "1111111111111111111111111111111111111111";
    const blobSha = "2222222222222222222222222222222222222222";
    const result = parseNode(raw, relativePath, {
      workspaceId: "wizos",
      vaultRole: "org-root",
      inherited: true,
      sourceRef: "refs/heads/main",
      commitSha,
      blobSha,
    });
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(expectNode(result).provenance, {
      workspaceId: "wizos",
      vaultRole: "org-root",
      inherited: true,
      sourceRef: "refs/heads/main",
      commitSha,
      blobSha,
      contentSha256: sha256Hex(raw),
      relativePath,
    });
  });

  it("keeps body and rawMarkdown exact, trimming only leading body whitespace", () => {
    const raw = ["---", "id: body-node", "owners: [a]", "---", "", "", "  # Title", "", "Text"].join(
      "\n",
    );
    const result = parseNode(raw);
    assert.deepEqual(result.diagnostics, []);
    const node = expectNode(result);
    assert.equal(node.body, "# Title\n\nText");
    assert.equal(node.rawMarkdown, raw);
    assert.equal(node.title, "Title");
  });
});

// ---------------------------------------------------------------------------
// Workspace manifest parser
// ---------------------------------------------------------------------------

function fixtureManifestYaml(): string {
  const manifest = CUT1_FIXTURE_MANIFEST;
  return lines(
    `schema_version: ${JSON.stringify(manifest.schemaVersion)}`,
    "workspace:",
    `  id: ${manifest.workspace.id}`,
    `  name: ${manifest.workspace.name}`,
    `  role: ${manifest.workspace.role}`,
    `  inherits_from: ${manifest.workspace.inheritsFrom ?? ""}`.trimEnd(),
    `  nodes_dir: ${manifest.workspace.nodesDir}`,
    "storage:",
    `  canonical_ref: ${manifest.storage.canonicalRef}`,
    `  derived_index: ${manifest.storage.derivedIndex}`,
    `  staging_store: ${manifest.storage.stagingStore}`,
    `  telemetry_store: ${manifest.storage.telemetryStore}`,
    "ontology:",
    "  packs:",
    ...manifest.ontology.packs.map((pack) => `    - ${pack}`),
    "model_tiers:",
    "  frontier:",
    `    posture: ${JSON.stringify(manifest.modelTiers.frontier.posture)}`,
    "  economy:",
    `    posture: ${JSON.stringify(manifest.modelTiers.economy.posture)}`,
  );
}

function requiredManifestLines(): string[] {
  return [
    "schema_version: 0.1.0",
    "workspace:",
    "  id: test-vault",
    "  name: Test Vault",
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
    "    posture: Frontier posture",
    "  economy:",
    "    posture: Economy posture",
  ];
}

describe("workspace manifest parser — adversarial", () => {
  it("round-trips a YAML rendering of CUT1_FIXTURE_MANIFEST into the exact locked fixture", () => {
    const result = parseWorkspaceManifest(fixtureManifestYaml());
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.manifest, CUT1_FIXTURE_MANIFEST);
  });

  it("reports exactly the nine required fields for an empty document", () => {
    const result = parseWorkspaceManifest("");
    assert.equal(result.manifest, null);
    assert.equal(result.diagnostics.length, 9);
    assert.ok(result.diagnostics.every((diagnostic) => diagnostic.code === "INVALID_MANIFEST"));
    const messages = result.diagnostics.map((diagnostic) => diagnostic.message).join("\n");
    for (const field of [
      "schema_version",
      "workspace.id",
      "workspace.name",
      "storage.derived_index",
      "storage.staging_store",
      "storage.telemetry_store",
      "ontology.packs",
      "model_tiers.frontier.posture",
      "model_tiers.economy.posture",
    ]) {
      assert.ok(messages.includes(field), `missing required-field error for ${field}`);
    }
  });

  it("defaults role/nodes_dir/canonical_ref only when absent, never when present-but-invalid", () => {
    const withoutDefaults = requiredManifestLines().filter(
      (line) =>
        line !== "  role: product-workspace" &&
        line !== "  nodes_dir: wiki" &&
        line !== "  canonical_ref: refs/heads/main",
    );
    const defaulted = parseWorkspaceManifest(withoutDefaults.join("\n"));
    assert.deepEqual(defaulted.diagnostics, []);
    assert.ok(defaulted.manifest !== null);
    assert.equal(defaulted.manifest.workspace.role, "product-workspace");
    assert.equal(defaulted.manifest.workspace.nodesDir, "wiki");
    assert.equal(defaulted.manifest.storage.canonicalRef, "refs/heads/main");
    assert.equal("inheritsFrom" in defaulted.manifest.workspace, false);

    const invalidRole = parseWorkspaceManifest(
      requiredManifestLines()
        .map((line) => (line === "  role: product-workspace" ? "  role: owner" : line))
        .join("\n"),
    );
    assert.equal(invalidRole.manifest, null);
    assert.deepEqual(codes(invalidRole.diagnostics), ["INVALID_MANIFEST"]);
    assert.equal(invalidRole.diagnostics[0]?.line, 5);
    assert.match(invalidRole.diagnostics[0]?.message ?? "", /workspace\.role/);

    const invalidNodesDir = parseWorkspaceManifest(
      requiredManifestLines()
        .map((line) => (line === "  nodes_dir: wiki" ? "  nodes_dir: 42" : line))
        .join("\n"),
    );
    assert.equal(invalidNodesDir.manifest, null);
    assert.equal(invalidNodesDir.diagnostics[0]?.line, 6);
    assert.match(invalidNodesDir.diagnostics[0]?.message ?? "", /workspace\.nodes_dir/);

    const emptyCanonicalRef = parseWorkspaceManifest(
      requiredManifestLines()
        .map((line) => (line === "  canonical_ref: refs/heads/main" ? "  canonical_ref:" : line))
        .join("\n"),
    );
    assert.equal(emptyCanonicalRef.manifest, null);
    assert.equal(emptyCanonicalRef.diagnostics[0]?.line, 8);
    assert.match(emptyCanonicalRef.diagnostics[0]?.message ?? "", /storage\.canonical_ref/);

    const invalidInheritsFrom = parseWorkspaceManifest(
      requiredManifestLines()
        .map((line) => (line === "  nodes_dir: wiki" ? "  nodes_dir: wiki\n  inherits_from: 42" : line))
        .join("\n"),
    );
    assert.equal(invalidInheritsFrom.manifest, null);
    assert.match(invalidInheritsFrom.diagnostics[0]?.message ?? "", /inherits_from/);
  });

  it("requires a non-empty ontology.packs array of known pack ids", () => {
    const empty = parseWorkspaceManifest(
      requiredManifestLines()
        .map((line, index) => {
          if (index === 12) return "  packs: []";
          if (index === 13) return "";
          return line;
        })
        .filter((line) => line !== "")
        .join("\n"),
    );
    assert.equal(empty.manifest, null);
    assert.deepEqual(codes(empty.diagnostics), ["INVALID_MANIFEST"]);
    assert.match(empty.diagnostics[0]?.message ?? "", /ontology\.packs/);

    const unknownPack = parseWorkspaceManifest(
      requiredManifestLines()
        .map((line) => (line === "    - wizos-core-v1" ? "    - not-a-pack" : line))
        .join("\n"),
    );
    assert.equal(unknownPack.manifest, null);
    assert.equal(unknownPack.diagnostics[0]?.line, 14);
    assert.match(unknownPack.diagnostics[0]?.message ?? "", /ontology\.packs/);
  });

  it("rejects a numeric schema_version (version-like values must be strings)", () => {
    const numeric = parseWorkspaceManifest(
      requiredManifestLines()
        .map((line) => (line === "schema_version: 0.1.0" ? "schema_version: 1" : line))
        .join("\n"),
    );
    assert.equal(numeric.manifest, null);
    assert.deepEqual(codes(numeric.diagnostics), ["INVALID_MANIFEST"]);
    assert.match(numeric.diagnostics[0]?.message ?? "", /schema_version/);
    assert.equal(numeric.diagnostics[0]?.line, 1);
  });

  it("propagates YAML syntax errors, returns no manifest, and honors a custom relativePath", () => {
    const result = parseWorkspaceManifest(
      lines("workspace:", '  id: "unterminated'),
      { relativePath: "inherited/.wikiwiz/config.yaml" },
    );
    assert.equal(result.manifest, null);
    assert.deepEqual(codes(result.diagnostics), ["YAML_SYNTAX_ERROR"]);
    assert.equal(result.diagnostics[0]?.line, 2);
    assert.equal(result.diagnostics[0]?.relativePath, "inherited/.wikiwiz/config.yaml");

    const defaultPath = parseWorkspaceManifest(lines("workspace:", '  id: "unterminated'));
    assert.equal(defaultPath.diagnostics[0]?.relativePath, ".wikiwiz/config.yaml");
  });

  it("ignores unknown keys for forward compatibility", () => {
    const extra = requiredManifestLines().map((line) =>
      line === "  id: test-vault" ? "  id: test-vault\n  future_nested: true" : line,
    );
    const result = parseWorkspaceManifest(["future_top_level: 1", ...extra].join("\n"));
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.manifest !== null);
    assert.equal(result.manifest.workspace.id, "test-vault");
  });

  it("never throws on garbage input", () => {
    const garbage = ["{:}", "- - -", "\t\tx", '"', "[]", "a: [b, {c: d}]", "|", "---"].join(
      "\n",
    );
    const result = parseWorkspaceManifest(garbage);
    assert.equal(result.manifest, null);
    assert.ok(result.diagnostics.length > 0);
  });
});
