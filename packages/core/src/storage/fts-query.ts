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

/** Matches any single Han / Hiragana / Katakana / Hangul code point (non-global for `.test`). */
const CJK_CHAR_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** Matches contiguous runs of CJK or non-CJK alphanumeric characters. */
const CJK_SPLIT_PATTERN =
  /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+)|([^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+)/gu;
/** Matches any Unicode word token including combining marks (Devanagari matras, Arabic harakat, decomposed Latin accents). */
const WORD_SEGMENT_PATTERN = /[\p{L}\p{M}\p{N}]+/gu;
/** Matches any Arabic script character. */
const ARABIC_CHAR_PATTERN = /\p{Script=Arabic}/u;
/** Arabic tashkeel/harakat diacritics, Quranic annotation marks, and kashida/tatweel (`U+0640`). */
const ARABIC_DIACRITIC_AND_TATWEEL_PATTERN = /[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/gu;
/** Arabic Alef variants folded to bare Alef (`ا`) for standard search normalization. */
const ARABIC_ALEF_PATTERN = /[أإآٱ]/gu;
/**
 * Latin-extended characters that SQLite `porter unicode61` (`remove_diacritics 1`) does NOT
 * fold automatically: Vietnamese `đ/Đ` and stacked diacritics (`U+1E00–U+1EFF`), German `ß/ẞ`
 * and umlaut digraphs (`ä/ö/ü`), and French/Latin ligatures (`œ/æ`).
 */
const LATIN_EXTENDED_FOLD_PATTERN = /[đĐßẞäöüÄÖÜœŒæÆ\u1E00-\u1EFF]/u;
const VIETNAMESE_OR_STACKED_LATIN_PATTERN = /[đĐ\u1E00-\u1EFF]/u;
const GERMAN_SHARP_S_PATTERN = /[ßẞ]/u;
const GERMAN_UMLAUT_PATTERN = /[äöüÄÖÜ]/u;
const LATIN_LIGATURE_PATTERN = /[œŒæÆ]/u;

/**
 * Returns `true` when `text` contains at least one CJK (Han / Hiragana / Katakana / Hangul)
 * code point.
 */
export function containsCjk(text: string): boolean {
  return CJK_CHAR_PATTERN.test(text);
}

/**
 * Returns `true` when `text` contains at least one Arabic script code point.
 */
export function containsArabic(text: string): boolean {
  return ARABIC_CHAR_PATTERN.test(text);
}

/**
 * Normalizes an Arabic token for search by stripping harakat/tashkeel and kashida/tatweel,
 * folding Alef variants (`أ إ آ ٱ` -> `ا`), Alef Maksura (`ى` -> `ي`), and Teh Marbuta (`ة` -> `ه`).
 * Non-Arabic tokens are returned verbatim.
 */
export function normalizeArabicToken(token: string): string {
  if (!ARABIC_CHAR_PATTERN.test(token)) {
    return token;
  }
  return token
    .replace(ARABIC_DIACRITIC_AND_TATWEEL_PATTERN, "")
    .replace(ARABIC_ALEF_PATTERN, "ا")
    .replace(/ى/gu, "ي")
    .replace(/ة/gu, "ه");
}

/**
 * Folds stacked Latin diacritics (Vietnamese `tiếng`/`dữ`/`định`), German `ß`, and ligatures
 * (`œ`/`æ`) to plain ASCII for index-time unaccented search and snippet centering.
 */
export function foldLatinToAscii(token: string): string {
  return token
    .replace(/[ßẞ]/gu, "ss")
    .replace(/œ/gu, "oe")
    .replace(/Œ/gu, "OE")
    .replace(/æ/gu, "ae")
    .replace(/Æ/gu, "AE")
    .replace(/đ/gu, "d")
    .replace(/Đ/gu, "D")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "");
}

/**
 * Folds German umlauts (`ä/ö/ü` -> `ae/oe/ue`) and `ß` -> `ss` into conventional ASCII digraphs
 * so queries like `Uebersicht` or `Groesse` match `Übersicht` / `Größe`.
 */
function foldGermanDigraphs(token: string): string {
  return token
    .replace(/ä/gu, "ae")
    .replace(/Ä/gu, "Ae")
    .replace(/ö/gu, "oe")
    .replace(/Ö/gu, "Oe")
    .replace(/ü/gu, "ue")
    .replace(/Ü/gu, "Ue")
    .replace(/[ßẞ]/gu, "ss");
}

/**
 * Emits zero-DDL index-time folded variants for a single Latin-extended token when SQLite
 * `porter unicode61` would otherwise miss unaccented or digraph spellings.
 */
function buildLatinExtendedIndexTerms(token: string): readonly string[] {
  if (!LATIN_EXTENDED_FOLD_PATTERN.test(token)) {
    return [];
  }
  const variants: string[] = [];
  const seen = new Set<string>([token.toLowerCase()]);
  const pushVariant = (candidate: string): void => {
    const key = candidate.toLowerCase();
    if (candidate.length === 0 || seen.has(key)) {
      return;
    }
    seen.add(key);
    variants.push(candidate);
  };

  if (
    VIETNAMESE_OR_STACKED_LATIN_PATTERN.test(token) ||
    GERMAN_SHARP_S_PATTERN.test(token) ||
    LATIN_LIGATURE_PATTERN.test(token)
  ) {
    pushVariant(foldLatinToAscii(token));
  }
  if (GERMAN_UMLAUT_PATTERN.test(token)) {
    pushVariant(foldGermanDigraphs(token));
  }
  return variants;
}

/**
 * Returns `true` when `augmentMultilingualForFtsIndex(text)` would append synthetic index terms
 * (CJK unigrams/bigrams, normalized Arabic, or folded Vietnamese/German/French Latin terms),
 * signaling that search snippets should be extracted from canonical `nodes.body_markdown`.
 */
export function needsMultilingualFtsProjection(text: string): boolean {
  if (text.length === 0) {
    return false;
  }
  if (containsCjk(text)) {
    return true;
  }
  if (containsArabic(text)) {
    const normalized = text.normalize("NFKC");
    for (const match of normalized.matchAll(WORD_SEGMENT_PATTERN)) {
      const seg = match[0];
      if (containsArabic(seg) && normalizeArabicToken(seg) !== seg) {
        return true;
      }
    }
  }
  return LATIN_EXTENDED_FOLD_PATTERN.test(text.normalize("NFKC"));
}

/**
 * Projects a contiguous CJK run into FTS5-indexable space-separated tokens: overlapping
 * character bigrams plus unique unigrams (so both 1-character and multi-character queries match).
 */
function buildCjkIndexTerms(run: string): readonly string[] {
  const chars = Array.from(run);
  if (chars.length === 0) {
    return [];
  }
  const terms: string[] = [];
  const seen = new Set<string>();
  const push = (term: string): void => {
    if (!seen.has(term)) {
      seen.add(term);
      terms.push(term);
    }
  };
  for (const ch of chars) {
    push(ch);
  }
  for (let i = 0; i < chars.length - 1; i += 1) {
    push(`${chars[i]!}${chars[i + 1]!}`);
  }
  return terms;
}

/**
 * Tokenizes a CJK run for querying: unigrams for 1-character runs, overlapping bigrams for runs
 * of length >= 2. Keeps query precision high without requiring a native ICU/Jieba tokenizer.
 */
function tokenizeCjkQueryRun(run: string): readonly string[] {
  const chars = Array.from(run);
  if (chars.length <= 1) {
    return chars;
  }
  const bigrams: string[] = [];
  for (let i = 0; i < chars.length - 1; i += 1) {
    bigrams.push(`${chars[i]!}${chars[i + 1]!}`);
  }
  return bigrams;
}

/**
 * Appends zero-DDL multilingual search projection terms for FTS5 indexing under the locked
 * `porter unicode61` tokenizer without modifying canonical `nodes` table content:
 * - CJK (Chinese / Japanese / Korean): overlapping bigrams, unigrams, and embedded Latin/numeric sub-runs.
 * - Arabic: normalized tokens (harakat/tatweel stripped; Alef, Teh Marbuta, and Alef Maksura folded).
 * - Vietnamese / German / French: folded ASCII / digraph tokens (`tiếng`/`định` -> `tieng`/`dinh`,
 *   `Größe`/`Übersicht`/`Straße` -> `Grosse`/`Groesse`/`Uebersicht`/`Strasse`, `cœur` -> `coeur`).
 * Plain ASCII English and Devanagari/Hindi text are returned verbatim with zero overhead.
 */
export function augmentMultilingualForFtsIndex(text: string): string {
  if (text.length === 0) {
    return text;
  }
  const hasCjk = containsCjk(text);
  const hasArabic = containsArabic(text);
  const normalized = hasCjk || hasArabic || /[^\x00-\x7F]/u.test(text) ? text.normalize("NFKC") : text;
  const hasExtendedLatin = LATIN_EXTENDED_FOLD_PATTERN.test(normalized);
  if (!hasCjk && !hasArabic && !hasExtendedLatin) {
    return text;
  }

  const extraTerms: string[] = [];
  const seen = new Set<string>();
  const pushExtra = (term: string): void => {
    const key = term.toLowerCase();
    if (term.length === 0 || seen.has(key)) {
      return;
    }
    seen.add(key);
    extraTerms.push(term);
  };

  for (const segmentMatch of normalized.matchAll(WORD_SEGMENT_PATTERN)) {
    const segment = segmentMatch[0];
    if (!/[\p{L}\p{N}]/u.test(segment)) {
      continue;
    }
    if (hasCjk && containsCjk(segment)) {
      for (const part of segment.matchAll(CJK_SPLIT_PATTERN)) {
        if (part[1] !== undefined) {
          for (const term of buildCjkIndexTerms(part[1])) {
            pushExtra(term);
          }
        } else if (part[2] !== undefined) {
          // Mixed-script unspaced segment (e.g. `采用SQLite连接池管理`): emit adjacent Latin/numeric
          // sub-runs so `porter unicode61` indexes `SQLite` / `FTS5` separately from the Han run.
          pushExtra(part[2]);
        }
      }
      continue;
    }
    if (hasArabic && containsArabic(segment)) {
      const arabicNormalized = normalizeArabicToken(segment);
      if (arabicNormalized.length > 0 && arabicNormalized !== segment) {
        pushExtra(arabicNormalized);
      }
      continue;
    }
    if (hasExtendedLatin) {
      for (const variant of buildLatinExtendedIndexTerms(segment)) {
        pushExtra(variant);
      }
    }
  }
  if (extraTerms.length === 0) {
    return text;
  }
  return `${text}\n${extraTerms.join(" ")}`;
}

/** Backwards-compatible alias for `augmentMultilingualForFtsIndex` (`WOS-213`). */
export const augmentCjkForFtsIndex = augmentMultilingualForFtsIndex;

/**
 * Normalizes a glossary key by NFKC-normalizing, lowercasing, folding Arabic variants
 * (`أ إ آ ٱ` -> `ا`, `ى` -> `ي`, `ة` -> `ه`, stripping harakat), and collapsing whitespace,
 * hyphens, and underscores to single spaces so `"sign-in flow"` / `"sign in flow"` and
 * `"الإعدادات"` / `"الاعدادات"` match identically.
 */
function normalizeGlossaryKey(raw: string): string {
  const normalized = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-_]+/gu, " ")
    .trim();
  if (!containsArabic(normalized)) {
    return normalized;
  }
  return normalized
    .split(" ")
    .map((part) => normalizeArabicToken(part))
    .join(" ");
}

/**
 * Expands an alphanumeric segment (including combining marks for Devanagari/Arabic) into
 * FTS5 query tokens:
 * - CJK runs split into overlapping bigrams (or unigram for 1-char runs) and separate Latin/numeric sub-runs.
 * - Arabic tokens normalize harakat/tatweel/Alef/Teh Marbuta/Alef Maksura symmetrically with index projection.
 * - Other scripts (Latin, Devanagari/Hindi, etc.) pass through intact.
 */
function expandSegmentTokens(segment: string): readonly string[] {
  if (containsCjk(segment)) {
    const out: string[] = [];
    for (const part of segment.matchAll(CJK_SPLIT_PATTERN)) {
      if (part[1] !== undefined) {
        out.push(...tokenizeCjkQueryRun(part[1]));
      } else if (part[2] !== undefined) {
        out.push(part[2]);
      }
    }
    return out;
  }
  if (containsArabic(segment)) {
    const normalized = normalizeArabicToken(segment);
    return normalized.length > 0 ? [normalized] : [];
  }
  return [segment];
}

/**
 * Tokenizes raw query text into FTS5-safe terms in first-occurrence order.
 * Identical case-insensitive terms (e.g. `Storage`/`storage`) collapse to one.
 * Contiguous CJK runs are segmented into overlapping bigrams (or a unigram for 1-char runs) so
 * unspaced CJK queries match under `porter unicode61`, combining marks stay attached for
 * Devanagari/Hindi, and Arabic tokens normalize symmetrically with index projection.
 */
export function tokenizeFts5Query(queryText: string): readonly string[] {
  if (queryText.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const tokens: string[] = [];
  const push = (token: string): boolean => {
    const key = token.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    tokens.push(token);
    return tokens.length >= FTS5_QUERY_TOKEN_LIMIT;
  };
  for (const match of queryText.normalize("NFKC").matchAll(WORD_SEGMENT_PATTERN)) {
    if (!/[\p{L}\p{N}]/u.test(match[0])) {
      continue;
    }
    for (const token of expandSegmentTokens(match[0])) {
      if (push(token)) {
        return tokens;
      }
    }
  }
  return tokens;
}

/**
 * A query term emitted by phrase-aware glossary tokenization. `synonymKey` carries the
 * normalized lookup key for multi-word/hyphenated glossary aliases.
 */
export interface Fts5QueryTerm {
  readonly term: string;
  readonly synonymKey: string;
  readonly isPhrase: boolean;
}

/**
 * Tokenizes raw query text while greedily matching normalized multi-word and hyphenated
 * glossary keys (longest match first) before falling back to single/CJK tokens.
 */
export function resolveFts5QueryTerms(
  queryText: string,
  synonymMap?: GlossarySynonymMap,
): readonly Fts5QueryTerm[] {
  if (queryText.length === 0) {
    return [];
  }
  const normalized = queryText.normalize("NFKC");
  const rawWords: Array<{ readonly text: string; readonly lower: string; readonly norm: string }> = [];
  for (const match of normalized.matchAll(WORD_SEGMENT_PATTERN)) {
    if (!/[\p{L}\p{N}]/u.test(match[0])) {
      continue;
    }
    const lower = match[0].toLowerCase();
    rawWords.push({
      text: match[0],
      lower,
      norm: containsArabic(lower) ? normalizeArabicToken(lower) : lower,
    });
  }
  if (rawWords.length === 0) {
    return [];
  }

  // Index multi-word normalized glossary keys (sorted longest word count, then longest string).
  const multiWordKeys: Array<{ readonly key: string; readonly words: readonly string[] }> = [];
  if (synonymMap !== undefined) {
    const seenKeys = new Set<string>();
    for (const rawKey of Object.keys(synonymMap)) {
      const entries = synonymMap[rawKey];
      if (entries === undefined || entries.length === 0) {
        continue;
      }
      const normKey = normalizeGlossaryKey(rawKey);
      if (seenKeys.has(normKey)) {
        continue;
      }
      const keyWords = normKey.split(" ").filter((word) => word.length > 0);
      if (keyWords.length >= 2) {
        seenKeys.add(normKey);
        multiWordKeys.push({ key: normKey, words: keyWords });
      }
    }
    multiWordKeys.sort((left, right) => {
      if (right.words.length !== left.words.length) {
        return right.words.length - left.words.length;
      }
      if (right.key.length !== left.key.length) {
        return right.key.length - left.key.length;
      }
      return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
    });
  }

  const terms: Fts5QueryTerm[] = [];
  const seen = new Set<string>();
  const pushTerm = (entry: Fts5QueryTerm): boolean => {
    const dedupeKey = entry.synonymKey;
    if (seen.has(dedupeKey)) {
      return false;
    }
    seen.add(dedupeKey);
    terms.push(entry);
    return terms.length >= FTS5_QUERY_TOKEN_LIMIT;
  };

  let index = 0;
  while (index < rawWords.length) {
    let matchedPhrase: { readonly key: string; readonly words: readonly string[] } | null = null;
    for (const candidate of multiWordKeys) {
      if (index + candidate.words.length > rawWords.length) {
        continue;
      }
      let allMatch = true;
      for (let offset = 0; offset < candidate.words.length; offset += 1) {
        if (rawWords[index + offset]!.norm !== candidate.words[offset]) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        matchedPhrase = candidate;
        break;
      }
    }

    if (matchedPhrase !== null) {
      const phraseText = rawWords
        .slice(index, index + matchedPhrase.words.length)
        .map((word) => word.text)
        .join(" ");
      if (pushTerm({ term: phraseText, synonymKey: matchedPhrase.key, isPhrase: true })) {
        break;
      }
      index += matchedPhrase.words.length;
      continue;
    }

    const currentWord = rawWords[index]!;
    // If a raw unspaced CJK word is itself a glossary key (e.g. `连接池` -> `DB pool`),
    // preserve it as a single term so `formatFts5TokenClause` can emit both its bigram AND
    // clause and its glossary aliases.
    if (
      synonymMap !== undefined &&
      containsCjk(currentWord.text) &&
      (synonymMap[currentWord.lower] !== undefined ||
        synonymMap[normalizeGlossaryKey(currentWord.text)] !== undefined)
    ) {
      if (
        pushTerm({
          term: currentWord.text,
          synonymKey: normalizeGlossaryKey(currentWord.text),
          isPhrase: false,
        })
      ) {
        return terms;
      }
      index += 1;
      continue;
    }
    for (const token of expandSegmentTokens(currentWord.text)) {
      if (pushTerm({ term: token, synonymKey: token.toLowerCase(), isPhrase: false })) {
        return terms;
      }
    }
    index += 1;
  }

  return terms;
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
  for (const part of rawList.split(/[,;،、]/u)) {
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
    const normKey = normalizeGlossaryKey(keyRaw);
    const normSyn = normalizeGlossaryKey(synonym);
    if (key.length < MIN_GLOSSARY_TERM_LENGTH || normKey === normSyn) {
      return;
    }
    const pushToBucket = (bucketKey: string): void => {
      if (bucketKey.length < MIN_GLOSSARY_TERM_LENGTH) {
        return;
      }
      let seen = bucketSeen.get(bucketKey);
      let list = buckets.get(bucketKey);
      if (seen === undefined || list === undefined) {
        seen = new Set<string>();
        list = [];
        bucketSeen.set(bucketKey, seen);
        buckets.set(bucketKey, list);
      }
      if (list.length >= maxPerToken) {
        return;
      }
      if (seen.has(normSyn)) {
        return;
      }
      seen.add(normSyn);
      list.push(synonym);
    };
    pushToBucket(key);
    if (normKey !== key) {
      pushToBucket(normKey);
    }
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
 * Formats one literal term or phrase for FTS5 MATCH:
 * - CJK runs segment into a parenthesized `AND` bigram group `("连接" AND "接池")`.
 * - Arabic terms normalize symmetrically (`الإعدادات` -> `"الاعدادات"`).
 * - German `ß`/`ẞ` and Latin ligatures (`œ`/`æ`) expand cleanly (`("Straße" OR "Strasse")`,
 *   `("cœur" OR "coeur")`) so accented queries match both canonical and ASCII-spelled docs.
 */
function formatFts5LiteralOrCjkGroup(text: string): string {
  if (containsCjk(text)) {
    const cjkTokens = tokenizeFts5Query(text);
    if (cjkTokens.length > 1) {
      return `(${cjkTokens.map((part) => quoteFts5Token(part)).join(" AND ")})`;
    }
    if (cjkTokens.length === 1) {
      return quoteFts5Token(cjkTokens[0]!);
    }
  }
  if (containsArabic(text)) {
    const normalized = text
      .split(/\s+/u)
      .map((part) => normalizeArabicToken(part))
      .filter((part) => part.length > 0)
      .join(" ");
    if (normalized.length > 0) {
      return quoteFts5Token(normalized);
    }
  }
  if (GERMAN_SHARP_S_PATTERN.test(text) || LATIN_LIGATURE_PATTERN.test(text)) {
    const folded = foldLatinToAscii(text);
    if (folded.length > 0 && folded.toLowerCase() !== text.toLowerCase()) {
      return `(${quoteFts5Token(text)} OR ${quoteFts5Token(folded)})`;
    }
  }
  return quoteFts5Token(text);
}

/**
 * Formats one token or phrase clause for FTS5 MATCH, expanding up to `maxPerToken` glossary
 * aliases into a safely quoted parenthesized `OR` group when `synonymMap` has matches.
 */
export function formatFts5TokenClause(
  token: string,
  synonymMap?: GlossarySynonymMap,
  maxPerToken: number = MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
  lookupKey?: string,
): string {
  const baseClause = formatFts5LiteralOrCjkGroup(token);
  if (synonymMap === undefined || maxPerToken <= 0) {
    return baseClause;
  }
  const exactKey = (lookupKey ?? token).toLowerCase();
  const normKey = normalizeGlossaryKey(lookupKey ?? token);
  const rawAliases = synonymMap[exactKey] ?? (normKey !== exactKey ? synonymMap[normKey] : undefined);
  if (rawAliases === undefined || rawAliases.length === 0) {
    return baseClause;
  }
  const seen = new Set<string>([normalizeGlossaryKey(token)]);
  const expansions: string[] = [];
  for (const alias of rawAliases) {
    const cleaned = alias.trim();
    if (cleaned.length === 0) {
      continue;
    }
    const key = normalizeGlossaryKey(cleaned);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    expansions.push(formatFts5LiteralOrCjkGroup(cleaned));
    if (expansions.length >= maxPerToken) {
      break;
    }
  }
  if (expansions.length === 0) {
    return baseClause;
  }
  return `(${baseClause} OR ${expansions.join(" OR ")})`;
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
