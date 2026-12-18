/**
 * Offline unit tests for FTS5 query escaping.
 *
 * Caller query text (natural language + `<namespace>:<pattern>` scope selectors) must never
 * reach FTS5 as an operator, and must never reach SQL as a string literal.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  FTS5_QUERY_TOKEN_LIMIT,
  buildFts5MatchQuery,
  escapeFts5Query,
  quoteFts5Token,
  tokenizeFts5Query,
} from "./fts-query.js";

const QUOTED_TERM = /^"[^"]*"$/u;

function assertSafeMatchExpression(expression: string): void {
  for (const term of expression.split(/ AND | OR /u)) {
    assert.match(term, QUOTED_TERM, `unescaped FTS5 fragment: ${term}`);
  }
  for (const forbidden of [";", "*", "(", ")", ":", "/", "\\"]) {
    assert.equal(
      expression.includes(forbidden),
      false,
      `FTS5 MATCH expression must not contain ${forbidden}: ${expression}`,
    );
  }
}

test("tokenizeFts5Query splits punctuation, colons, and slashes into alphanumeric terms", () => {
  assert.deepEqual(tokenizeFts5Query("path:App/AdBanner.swift"), [
    "path",
    "App",
    "AdBanner",
    "swift",
  ]);
  assert.deepEqual(tokenizeFts5Query("snapshot layout verification"), [
    "snapshot",
    "layout",
    "verification",
  ]);
  assert.deepEqual(tokenizeFts5Query("  ---  "), []);
  assert.deepEqual(tokenizeFts5Query(""), []);
});

test("tokenizeFts5Query deduplicates case-insensitively and caps the term count", () => {
  assert.deepEqual(tokenizeFts5Query("Storage storage STORAGE"), ["Storage"]);
  const manyTerms = Array.from({ length: 100 }, (_value, index) => `term${index}`).join(" ");
  assert.equal(tokenizeFts5Query(manyTerms).length, FTS5_QUERY_TOKEN_LIMIT);
});

test("quoteFts5Token wraps terms as FTS5 string literals and doubles embedded quotes", () => {
  assert.equal(quoteFts5Token("snapshot"), '"snapshot"');
  assert.equal(quoteFts5Token('quo"te'), '"quo""te"');
});

test("buildFts5MatchQuery yields null for unsearchable input and joins terms safely", () => {
  assert.equal(escapeFts5Query(""), null);
  assert.equal(escapeFts5Query("   ... --- /// :::   "), null);
  assert.equal(escapeFts5Query("snapshot layout"), '"snapshot" AND "layout"');
  assert.equal(buildFts5MatchQuery("snapshot layout", "OR"), '"snapshot" OR "layout"');
});

test("escaping neutralizes FTS5 operators, SQL fragments, and scope-selector syntax", () => {
  const hostileQueries = [
    "'); DROP TABLE nodes; --",
    "foo* AND (bar OR baz)",
    "NEAR(a b)",
    '"quoted" phrase',
    "path:App/AdBanner.swift",
    "app/**/*.swift",
    "^foo -bar",
    "foo=bar&baz",
  ];

  for (const query of hostileQueries) {
    const expression = escapeFts5Query(query);
    if (expression === null) {
      continue;
    }
    assertSafeMatchExpression(expression);
  }
});

test("escaped expressions execute against a live porter unicode61 FTS5 index", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(
      "CREATE VIRTUAL TABLE nodes_fts USING fts5(node_id UNINDEXED, title, scopes_text, invariants_text, l1_digest, body_markdown, tokenize = 'porter unicode61')",
    );
    database
      .prepare(
        "INSERT INTO nodes_fts (node_id, title, scopes_text, invariants_text, l1_digest, body_markdown) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        "D116-ad-block-sizing",
        "D116: Compact 244pt Ad Block Sizing",
        "path:App/AdBanner.swift domain:monetization surface:feed-ads",
        "ad_block_height_pt=244",
        "Standardizes feed ad containers at exactly 244pt.",
        "We standardize feed ad containers at exactly 244pt height to preserve reading rhythm.",
      );

    const match = escapeFts5Query("path:App/AdBanner.swift");
    assert.ok(match !== null);
    const hits = database
      .prepare("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH ?")
      .all(match) as unknown as ReadonlyArray<{ node_id: string }>;
    assert.equal(hits.length, 1);
    assert.equal(hits[0].node_id, "D116-ad-block-sizing");

    // Punctuation-only queries return null and therefore issue no MATCH.
    assert.equal(escapeFts5Query("*** ::: ///"), null);

    // Hostile SQL/FTS text binds safely and matches nothing rather than throwing.
    const hostile = escapeFts5Query("'); DROP TABLE nodes; --");
    assert.ok(hostile !== null);
    const hostileHits = database
      .prepare("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH ?")
      .all(hostile) as unknown as ReadonlyArray<{ node_id: string }>;
    assert.equal(hostileHits.length, 0);
  } finally {
    database.close();
  }
});
