import assert from "node:assert/strict";
import { test } from "node:test";

import { parseYamlDocument } from "./yaml.js";

const PATH = "wiki/specs/spec-example.md";

test("parses mappings, block sequences, flow arrays, quoted scalars and comments", () => {
  const source = [
    "# Leading full-line comment",
    "schema_version: 0.1.0",
    "workspace:",
    "  id: wikiwiz",
    "  name: WikiWiz",
    "  role: product-workspace",
    '  owners: [john, "jane doe"]',
    '  quoted_hash: "keep # this" # drop this',
    "  plain_hash: value#kept",
    "empty_value:",
    "comment_value: # only a comment",
    "flags:",
    "  yes: true",
    "  no: false",
    "  nothing: null",
    "  tilde: ~",
    "numbers:",
    "  integer: 244",
    "  negative: -8",
    "  float: 8.5",
    "  exponent: 1e3",
    "  version: 0.1.0",
    "  prerelease: 0.2.2-rc.1",
    "  words: porter unicode61",
    "scopes:",
    "  - path:App/AdBanner.swift",
    '  - "domain:monetization"',
    "single: 'it''s fine'",
    'double: "line\\nbreak\\ttab\\u0041"',
    "array_empty: []",
    'array_flow: [1, two, "three, four"]',
  ].join("\n");

  const doc = parseYamlDocument(source, { relativePath: PATH });

  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.value, {
    schema_version: "0.1.0",
    workspace: {
      id: "wikiwiz",
      name: "WikiWiz",
      role: "product-workspace",
      owners: ["john", "jane doe"],
      quoted_hash: "keep # this",
      plain_hash: "value#kept",
    },
    empty_value: null,
    comment_value: null,
    flags: { yes: true, no: false, nothing: null, tilde: null },
    numbers: {
      integer: 244,
      negative: -8,
      float: 8.5,
      exponent: 1000,
      version: "0.1.0",
      prerelease: "0.2.2-rc.1",
      words: "porter unicode61",
    },
    scopes: ["path:App/AdBanner.swift", "domain:monetization"],
    single: "it's fine",
    double: "line\nbreak\ttab\u0041",
    array_empty: [],
    array_flow: [1, "two", "three, four"],
  });
});

test("records dotted key lines for nested mappings and sequence elements", () => {
  const source = [
    "id: D116-ad-block-sizing",
    "workspace:",
    "  id: wikiwiz",
    "links:",
    "  supersedes:",
    "    - D082-legacy-banners",
    "  tracked-by: [linear://WOS-2, linear://WOS-3]",
    "invariants:",
    "  ad_block_height_pt: 244",
  ].join("\n");

  const doc = parseYamlDocument(source);

  assert.deepEqual(doc.diagnostics, []);
  assert.equal(doc.keyLines.get("id"), 1);
  assert.equal(doc.keyLines.get("workspace"), 2);
  assert.equal(doc.keyLines.get("workspace.id"), 3);
  assert.equal(doc.keyLines.get("links"), 4);
  assert.equal(doc.keyLines.get("links.supersedes"), 5);
  assert.equal(doc.keyLines.get("links.supersedes[0]"), 6);
  assert.equal(doc.keyLines.get("links.tracked-by"), 7);
  assert.equal(doc.keyLines.get("links.tracked-by[0]"), 7);
  assert.equal(doc.keyLines.get("links.tracked-by[1]"), 7);
  assert.equal(doc.keyLines.get("invariants"), 8);
  assert.equal(doc.keyLines.get("invariants.ad_block_height_pt"), 9);
});

test("applies lineOffset to key lines and diagnostics", () => {
  const doc = parseYamlDocument(["id: a", "name: b"].join("\n"), { lineOffset: 1 });
  assert.deepEqual(doc.diagnostics, []);
  assert.equal(doc.keyLines.get("id"), 2);
  assert.equal(doc.keyLines.get("name"), 3);

  const broken = parseYamlDocument('title: "unterminated', { lineOffset: 1 });
  assert.equal(broken.diagnostics.length, 1);
  assert.equal(broken.diagnostics[0]?.line, 2);
});

test("unterminated double quote reports the exact line and keeps siblings", () => {
  const doc = parseYamlDocument(["id: ok", 'title: "unterminated'].join("\n"), {
    relativePath: PATH,
  });
  assert.deepEqual(doc.value, { id: "ok" });
  assert.equal(doc.diagnostics.length, 1);
  const diagnostic = doc.diagnostics[0];
  assert.equal(diagnostic?.code, "YAML_SYNTAX_ERROR");
  assert.equal(diagnostic?.severity, "error");
  assert.equal(diagnostic?.line, 2);
  assert.equal(diagnostic?.relativePath, PATH);
});

test("unterminated single quote reports the exact line", () => {
  const doc = parseYamlDocument(["id: ok", "title: 'unterminated"].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 2);
  assert.deepEqual(doc.value, { id: "ok" });
});

test("tab indentation reports the exact line", () => {
  const doc = parseYamlDocument(["id: ok", "\tname: bad"].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 2);
  assert.deepEqual(doc.value, { id: "ok" });
});

test("block scalars are unsupported: one error, null value, block content skipped", () => {
  const source = ["summary: |", "  line one", "  line two", "id: after"].join("\n");
  const doc = parseYamlDocument(source);
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 1);
  assert.deepEqual(doc.value, { summary: null, id: "after" });
});

test("flow mappings are unsupported: one error at the exact line", () => {
  const doc = parseYamlDocument(["nested: {a: 1}", "id: ok"].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 1);
  assert.deepEqual(doc.value, { nested: null, id: "ok" });
});

test("document markers are unsupported: reported then skipped", () => {
  const dash = parseYamlDocument(["---", "id: ok"].join("\n"));
  assert.equal(dash.diagnostics.length, 1);
  assert.equal(dash.diagnostics[0]?.line, 1);
  assert.deepEqual(dash.value, { id: "ok" });

  const dots = parseYamlDocument(["id: ok", "..."].join("\n"));
  assert.equal(dots.diagnostics.length, 1);
  assert.equal(dots.diagnostics[0]?.line, 2);
  assert.deepEqual(dots.value, { id: "ok" });
});

test("malformed inline arrays report the exact line", () => {
  const unterminated = parseYamlDocument(["owners: [john, jane", "id: ok"].join("\n"));
  assert.equal(unterminated.diagnostics.length, 1);
  assert.equal(unterminated.diagnostics[0]?.line, 1);
  assert.deepEqual(unterminated.value, { id: "ok" });

  const trailing = parseYamlDocument(["owners: [a] garbage"].join("\n"));
  assert.equal(trailing.diagnostics.length, 1);
  assert.equal(trailing.diagnostics[0]?.line, 1);
  assert.deepEqual(trailing.value, {});
});

test("invalid mapping keys report the exact line", () => {
  const doc = parseYamlDocument(["bad key: value", "id: ok"].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 1);
  assert.deepEqual(doc.value, { id: "ok" });
});

test("inconsistent deeper indentation reports the exact line", () => {
  const doc = parseYamlDocument(["a:", "  b: 1", "   c: 2"].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 3);
  assert.deepEqual(doc.value, { a: { b: 1 } });
});

test("inconsistent dedent reports the exact line", () => {
  const doc = parseYamlDocument(["a:", "    b: 1", "  c: 2"].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 3);
  assert.deepEqual(doc.value, { a: { b: 1 } });
});

test("mixed map/sequence under one key reports an error", () => {
  const source = ["scopes:", "  - domain:monetization", "  owner: john"].join("\n");
  const doc = parseYamlDocument(source);
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 3);
  assert.deepEqual(doc.value, { scopes: ["domain:monetization"] });
});

test("nested mapping entries inside block sequences are unsupported", () => {
  const doc = parseYamlDocument(["items:", "  - key: value"].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 2);
  assert.deepEqual(doc.value, { items: [] });
});

test("unknown double-quote escapes report the exact line", () => {
  const doc = parseYamlDocument(['esc: "a\\qb"'].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 1);
  assert.deepEqual(doc.value, {});
});

test("trailing characters after a quoted scalar report an error", () => {
  const doc = parseYamlDocument(['q: "a" garbage'].join("\n"));
  assert.equal(doc.diagnostics.length, 1);
  assert.equal(doc.diagnostics[0]?.line, 1);
  assert.deepEqual(doc.value, {});
});

test("recovers per malformed line and preserves parsed siblings", () => {
  const source = [
    "good_one: 1",
    'bad_quote: "nope',
    "good_two: two",
    "\tbad_tab: 3",
    "good_three: true",
  ].join("\n");
  const doc = parseYamlDocument(source);
  assert.deepEqual(doc.value, { good_one: 1, good_two: "two", good_three: true });
  assert.equal(doc.diagnostics.length, 2);
  assert.deepEqual(
    doc.diagnostics.map((diagnostic) => diagnostic.line),
    [2, 4],
  );
});

test("accepts CRLF line endings", () => {
  const doc = parseYamlDocument("id: D1\r\nname: CRLF\r\nowners:\r\n  - john\r\n", {
    relativePath: PATH,
  });
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.value, { id: "D1", name: "CRLF", owners: ["john"] });
  assert.equal(doc.keyLines.get("id"), 1);
  assert.equal(doc.keyLines.get("owners"), 3);
  assert.equal(doc.keyLines.get("owners[0]"), 4);
});

test("strips a leading UTF-8 BOM", () => {
  const doc = parseYamlDocument("\uFEFFid: D1\n", { relativePath: PATH });
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.value, { id: "D1" });
  assert.equal(doc.keyLines.get("id"), 1);
});

test("empty and comment-only documents produce an empty mapping", () => {
  const empty = parseYamlDocument("");
  assert.deepEqual(empty.value, {});
  assert.equal(empty.keyLines.size, 0);
  assert.deepEqual(empty.diagnostics, []);

  const comments = parseYamlDocument("# one\n\n  # two\n");
  assert.deepEqual(comments.value, {});
  assert.equal(comments.keyLines.size, 0);
  assert.deepEqual(comments.diagnostics, []);
});

test("distinguishes YAML numbers from strings", () => {
  const doc = parseYamlDocument(
    [
      'version: "0.1.0"',
      "version_plain: 0.1.0",
      "prerelease: 0.2.2-rc.1",
      "ad_block: 244",
      "wip_cap: 8",
      "leading_dot: .5",
      "exponent: 2.5e2",
      "tokenizer: porter unicode61",
    ].join("\n"),
  );
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.value, {
    version: "0.1.0",
    version_plain: "0.1.0",
    prerelease: "0.2.2-rc.1",
    ad_block: 244,
    wip_cap: 8,
    leading_dot: 0.5,
    exponent: 250,
    tokenizer: "porter unicode61",
  });
});

test("comments are stripped outside quotes but preserved inside them", () => {
  const doc = parseYamlDocument(
    [
      "# full-line comment",
      "id: D1 # trailing comment",
      'keep: "value # kept"',
      "keep_single: 'another # kept'",
      "literal: value#kept",
      "bare_hash: #comment-only value",
    ].join("\n"),
  );
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.value, {
    id: "D1",
    keep: "value # kept",
    keep_single: "another # kept",
    literal: "value#kept",
    bare_hash: null,
  });
});

test("comment-only block sequence items are YAML nulls, not literal comment text", () => {
  const document = parseYamlDocument("items:\n  - # placeholder\n  - real\n");
  assert.deepEqual(document.diagnostics, []);
  assert.deepEqual(document.value, { items: [null, "real"] });
  assert.equal(document.keyLines.get("items[0]"), 2);
  assert.equal(document.keyLines.get("items[1]"), 3);

  const owners = parseYamlDocument("owners:\n  - # TODO pick an owner\n  - john\n");
  assert.deepEqual(owners.diagnostics, []);
  assert.deepEqual(owners.value, { owners: [null, "john"] });
});

test("block sequence items may be inline arrays and quoted scalars", () => {
  const doc = parseYamlDocument(
    [
      "matrix:",
      "  - [a, b]",
      '  - "quoted # value" # comment',
      "  -",
    ].join("\n"),
  );
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.value, { matrix: [["a", "b"], "quoted # value", null] });
  assert.equal(doc.keyLines.get("matrix[0]"), 2);
  assert.equal(doc.keyLines.get("matrix[0][0]"), 2);
  assert.equal(doc.keyLines.get("matrix[1]"), 3);
  assert.equal(doc.keyLines.get("matrix[2]"), 4);
});

test("accepts any consistent deeper indentation", () => {
  const doc = parseYamlDocument(["root:", "    child:", "        leaf: 1"].join("\n"));
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.value, { root: { child: { leaf: 1 } } });
});
