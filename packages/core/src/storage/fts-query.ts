/**
 * Safe FTS5 Query Token Escaping, Glossary Synonym Expansion & MATCH Construction.
 *
 * `nodes_fts` (see `packages/core/src/contracts/ddl.ts`) uses the `porter unicode61` tokenizer.
 * Caller query text is untrusted natural language / scope selectors: colons, slashes, dots,
 * `*`, quotes, parentheses, and SQL fragments must never reach FTS5 as operators or SQL.
 *
 * Strategy: NFKC-normalize, split on non-alphanumeric code points, deduplicate
 * case-insensitively, cap the number of terms, then emit each term as a double-quoted FTS5
 * phrase (embedded `"` doubled, though tokenization already excludes it) joined by `AND`/`OR`.
 * When a `GlossarySynonymMap` is supplied, matching tokens expand deterministically into bounded
 * `("term" OR "alias1" OR "alias2")` groups with every alias escaped via `quoteFts5Token`.
 */

import type { WikiNode } from "../contracts/ontology.js";
import {
  MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
  type GlossaryAliasEntry,
  type GlossarySynonymMap,
} from "../contracts/storage.js";

/** Maximum distinct terms fed into one FTS5 MATCH query (bounds pathological input). */
export const FTS5_QUERY_TOKEN_LIMIT = 32;

/** Minimum length for a normalized glossary term/alias key or expansion. */
const MIN_GLOSSARY_TERM_LENGTH = 2;
/** Maximum words in a parenthetical alias so prose descriptions are never mistaken for aliases. */
const MAX_GLOSSARY_ALIAS_WORDS = 4;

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

/** Strips inline Markdown decoration and trims whitespace around a glossary term or alias. */
function cleanGlossaryTerm(raw: string): string | null {
  const cleaned = raw
    .replace(/[`*_~]+/gu, "")
    .replace(/[\s]+/gu, " ")
    .replace(/^[\s"'.,;:!?()[\]{}]+|[\s"'.,;:!?()[\]{}]+$/gu, "")
    .trim();
  if (cleaned.length < MIN_GLOSSARY_TERM_LENGTH) {
    return null;
  }
  // Ignore pipe-delimited enum descriptions such as `planned | in-progress | shipped`.
  if (cleaned.includes("|")) {
    return null;
  }
  // Ignore long parenthetical explanations / prose sentences.
  if (cleaned.split(/\s+/u).length > MAX_GLOSSARY_ALIAS_WORDS) {
    return null;
  }
  // Must contain at least one alphanumeric character.
  if (!/[\p{L}\p{N}]/u.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/** Splits a comma / semicolon / slash list of aliases into cleaned unique strings. */
function parseAliasList(rawList: string): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of rawList.split(/[,;]/u)) {
    const cleaned = cleanGlossaryTerm(part);
    if (cleaned === null) {
      continue;
    }
    const key = cleaned.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

/** Extracts optional YAML frontmatter `aliases:` entries from `rawMarkdown`. */
function parseFrontmatterAliases(rawMarkdown: string): readonly string[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(rawMarkdown);
  if (match === null) {
    return [];
  }
  const frontmatter = match[1]!;
  const lines = frontmatter.split(/\r?\n/u);
  const aliases: string[] = [];
  let inAliasesList = false;

  for (const line of lines) {
    const keyMatch = /^aliases\s*:\s*(.*)$/iu.exec(line);
    if (keyMatch !== null) {
      const rest = keyMatch[1]!.trim();
      if (rest.length === 0) {
        inAliasesList = true;
        continue;
      }
      if (rest.startsWith("[") && rest.endsWith("]")) {
        aliases.push(...parseAliasList(rest.slice(1, -1)));
      } else {
        aliases.push(...parseAliasList(rest));
      }
      inAliasesList = false;
      continue;
    }
    if (inAliasesList) {
      const itemMatch = /^\s*-\s+(.+)$/u.exec(line);
      if (itemMatch !== null) {
        const cleaned = cleanGlossaryTerm(itemMatch[1]!);
        if (cleaned !== null) {
          aliases.push(cleaned);
        }
        continue;
      }
      if (line.trim().length > 0 && !/^\s+#/u.test(line)) {
        inAliasesList = false;
      }
    }
  }
  return aliases;
}

/**
 * Parses canonical term and alias entries from live `type: glossary` nodes.
 * Supports:
 * - optional frontmatter `aliases:` paired with the node title;
 * - bullet definitions: `- **Term** (alias1, alias2): ...`, `- **Term (alias1, alias2):** ...`,
 *   or `- Term (alias1, alias2): ...`;
 * - `### Term` headings followed by `Aliases:` / `Alias:` / `AKA:` / `Also known as:` lines.
 */
export function extractGlossaryEntries(
  nodes: ReadonlyArray<Pick<WikiNode, "id" | "type" | "status" | "title" | "body" | "rawMarkdown">>,
): readonly GlossaryAliasEntry[] {
  const entries: GlossaryAliasEntry[] = [];
  const pushEntry = (sourceNodeId: string, rawCanonical: string, rawAliases: readonly string[]): void => {
    const canonicalTerm = cleanGlossaryTerm(rawCanonical);
    if (canonicalTerm === null) {
      return;
    }
    const seen = new Set<string>([canonicalTerm.toLowerCase()]);
    const aliases: string[] = [];
    for (const rawAlias of rawAliases) {
      const alias = cleanGlossaryTerm(rawAlias);
      if (alias === null) {
        continue;
      }
      const key = alias.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      aliases.push(alias);
    }
    if (aliases.length === 0) {
      return;
    }
    entries.push({ canonicalTerm, aliases, sourceNodeId });
  };

  for (const node of nodes) {
    if (node.type !== "glossary" || node.status === "archived" || node.status === "superseded") {
      continue;
    }

    const frontmatterAliases = parseFrontmatterAliases(node.rawMarkdown);
    if (frontmatterAliases.length > 0) {
      const strippedTitle = node.title.replace(/^glossary\s*:\s*/iu, "").trim();
      pushEntry(node.id, strippedTitle, frontmatterAliases);
    }

    const lines = node.body.split(/\r?\n/u);
    let currentHeading: string | null = null;
    for (const line of lines) {
      const trimmed = line.trim();

      const headingMatch = /^###[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u.exec(trimmed);
      if (headingMatch !== null) {
        currentHeading = headingMatch[1]!.trim();
        continue;
      }
      if (/^#{1,2}[ \t]+/u.test(trimmed)) {
        currentHeading = null;
        continue;
      }

      if (currentHeading !== null) {
        const akaMatch = /^(?:[-*+]\s+)?(?:\*\*)?(?:aliases?|aka|also\s+known\s+as)(?:\*\*)?\s*:\s*(.+)$/iu.exec(trimmed);
        if (akaMatch !== null) {
          pushEntry(node.id, currentHeading, parseAliasList(akaMatch[1]!));
          continue;
        }
      }

      // Bullet definitions:
      // 1) `- **Term** (alias1, alias2): definition` or `- **Term** (alias1, alias2)`
      const boldOutsideMatch = /^[-*+]\s+\*\*([^*]+?)\*\*\s*\(([^)]+)\)(?:\s*[:—–-]|$)/u.exec(trimmed);
      if (boldOutsideMatch !== null) {
        pushEntry(node.id, boldOutsideMatch[1]!, parseAliasList(boldOutsideMatch[2]!));
        continue;
      }
      // 2) `- **Term (alias1, alias2):** definition` or `- **Term (alias1, alias2)**: definition`
      const boldInsideMatch = /^[-*+]\s+\*\*([^(]+?)\(([^)]+)\):?\*\*(?:\s*:|\s|$)/u.exec(trimmed);
      if (boldInsideMatch !== null) {
        pushEntry(node.id, boldInsideMatch[1]!, parseAliasList(boldInsideMatch[2]!));
        continue;
      }
      // 3) `- Term (alias1, alias2): definition`
      const plainBulletMatch = /^[-*+]\s+([^(:\n]+?)\s*\(([^)]+)\)\s*:/u.exec(trimmed);
      if (plainBulletMatch !== null) {
        pushEntry(node.id, plainBulletMatch[1]!, parseAliasList(plainBulletMatch[2]!));
      }
    }
  }

  return entries;
}

/**
 * Builds a deterministic, bidirectional `GlossarySynonymMap` from live `glossary` nodes.
 * Every normalized token maps to at most `maxPerToken` distinct synonym strings.
 */
export function buildGlossarySynonymMap(
  nodes: ReadonlyArray<Pick<WikiNode, "id" | "type" | "status" | "title" | "body" | "rawMarkdown">>,
  maxPerToken: number = MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
): GlossarySynonymMap {
  const entries = extractGlossaryEntries(nodes);
  const buckets = new Map<string, string[]>();
  const bucketSeen = new Map<string, Set<string>>();

  const addEdge = (keyRaw: string, synonym: string): void => {
    const key = keyRaw.toLowerCase();
    if (key.length < MIN_GLOSSARY_TERM_LENGTH || key === synonym.toLowerCase()) {
      return;
    }
    let seen = bucketSeen.get(key);
    let list = buckets.get(key);
    if (seen === undefined || list === undefined) {
      seen = new Set<string>();
      list = [];
      bucketSeen.set(key, seen);
      buckets.set(key, list);
    }
    if (list.length >= maxPerToken) {
      return;
    }
    const synKey = synonym.toLowerCase();
    if (seen.has(synKey)) {
      return;
    }
    seen.add(synKey);
    list.push(synonym);
  };

  for (const entry of entries) {
    const group = [entry.canonicalTerm, ...entry.aliases];
    for (const source of group) {
      for (const target of group) {
        if (source.toLowerCase() === target.toLowerCase()) {
          continue;
        }
        addEdge(source, target);
      }
    }
  }

  const sortedKeys = Array.from(buckets.keys()).sort();
  const map: Record<string, readonly string[]> = {};
  for (const key of sortedKeys) {
    map[key] = buckets.get(key)!;
  }
  return map;
}

/**
 * Formats one token clause for FTS5 MATCH, expanding up to `maxPerToken` glossary aliases
 * into a safely quoted parenthesized `OR` group when `synonymMap` has matches.
 */
export function formatFts5TokenClause(
  token: string,
  synonymMap?: GlossarySynonymMap,
  maxPerToken: number = MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
): string {
  const quoted = quoteFts5Token(token);
  if (synonymMap === undefined || maxPerToken <= 0) {
    return quoted;
  }
  const rawAliases = synonymMap[token.toLowerCase()];
  if (rawAliases === undefined || rawAliases.length === 0) {
    return quoted;
  }
  const seen = new Set<string>([token.toLowerCase()]);
  const expansions: string[] = [];
  for (const alias of rawAliases) {
    const cleaned = alias.trim();
    if (cleaned.length === 0) {
      continue;
    }
    const key = cleaned.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    expansions.push(quoteFts5Token(cleaned));
    if (expansions.length >= maxPerToken) {
      break;
    }
  }
  if (expansions.length === 0) {
    return quoted;
  }
  return `(${quoted} OR ${expansions.join(" OR ")})`;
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
 * Builds an FTS5 MATCH expression from pre-tokenized terms with bounded glossary synonym
 * expansion. Every term and alias is double-quoted so FTS5 syntax errors are impossible.
 */
export function buildExpandedFts5MatchQuery(
  tokens: readonly string[],
  operator: "AND" | "OR" = "AND",
  synonymMap?: GlossarySynonymMap,
  maxPerToken: number = MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
): string | null {
  if (tokens.length === 0) {
    return null;
  }
  return tokens
    .map((token) => formatFts5TokenClause(token, synonymMap, maxPerToken))
    .join(` ${operator} `);
}

/**
 * Escapes caller query text into a precise (all-terms `AND`) FTS5 MATCH expression.
 * Returns `null` for queries that contain no searchable tokens.
 */
export function escapeFts5Query(queryText: string): string | null {
  return buildFts5MatchQuery(queryText, "AND");
}
