/**
 * Safe FTS5 Query Token Escaping & MATCH Construction.
 *
 * `nodes_fts` (see `packages/core/src/contracts/ddl.ts`) uses the `porter unicode61` tokenizer.
 * Caller query text is untrusted natural language / scope selectors: colons, slashes, dots,
 * `*`, quotes, parentheses, and SQL fragments must never reach FTS5 as operators or SQL.
 *
 * Strategy: NFKC-normalize, split on non-alphanumeric code points, deduplicate
 * case-insensitively, cap the number of terms, then emit each term as a double-quoted FTS5
 * phrase (embedded `"` doubled, though tokenization already excludes it) joined by `AND`/`OR`.
 */

/** Maximum distinct terms fed into one FTS5 MATCH query (bounds pathological input). */
export const FTS5_QUERY_TOKEN_LIMIT = 32;

/**
 * Tokenizes raw query text into FTS5-safe alphanumeric terms in first-occurrence order.
 * Identical case-insensitive terms (e.g. `Storage`/`storage`) collapse to one.
 */
export function tokenizeFts5Query(queryText: string): readonly string[] {
  if (queryText.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const match of queryText.normalize("NFKC").matchAll(/[\p{L}\p{N}]+/gu)) {
    const token = match[0];
    const key = token.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tokens.push(token);
    if (tokens.length >= FTS5_QUERY_TOKEN_LIMIT) {
      break;
    }
  }
  return tokens;
}

/** Quotes a single term as an FTS5 string literal (`"term"`, embedded quotes doubled). */
export function quoteFts5Token(token: string): string {
  return `"${token.replace(/"/gu, '""')}"`;
}

/**
 * Builds an FTS5 MATCH expression for `queryText`, or `null` when no searchable term remains
 * (empty / punctuation-only input), in which case callers should return zero hits without
 * issuing a MATCH query.
 */
export function buildFts5MatchQuery(
  queryText: string,
  operator: "AND" | "OR" = "AND",
): string | null {
  const tokens = tokenizeFts5Query(queryText);
  if (tokens.length === 0) {
    return null;
  }
  return tokens.map((token) => quoteFts5Token(token)).join(` ${operator} `);
}

/**
 * Escapes caller query text into a precise (all-terms `AND`) FTS5 MATCH expression.
 * Returns `null` for queries that contain no searchable tokens.
 */
export function escapeFts5Query(queryText: string): string | null {
  return buildFts5MatchQuery(queryText, "AND");
}
