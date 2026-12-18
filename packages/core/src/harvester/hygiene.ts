/**
 * Harvester signal-hygiene & human-readable provenance primitives (`WOS-35`, `P-WOS-30`).
 *
 * Eliminates test-comment, JSDoc-header, CSS-rule, and self-referential cue noise before
 * defensive comments enter the Speed 1 candidate pipeline:
 * 1. Deterministically excludes test/fixture/mock paths (`**\/test\/**`, `**\/tests\/**`,
 *    `**\/__tests__\/**`, `**\/*.test.*`, `**\/*.spec.*`, `**\/fixtures\/**`, mocks, and test
 *    helpers) unless the comment explicitly implicates a production code path, and excludes
 *    Markdown/vault prose files (`wiki\/**`, `**\/*.md`).
 * 2. Rejects JSDoc docblock headers (`\/** ... *\/`, `@param`/`@returns` tags, file-top module
 *    banners, and orphan `* ...` JSDoc continuation lines in unified-0 hunks).
 * 3. Strips comment delimiters and JSDoc/Markdown list prefixes (`* -`, `// 1.`, leading `*`),
 *    neutralizes quoted/bracketed/slug literals so self-referential cues (`['landmine', ...]`,
 *    `'landmine-ui'`, `whenever`, `Trace`) cannot match, rejects CSS typography/token lint
 *    reminders, and requires at least 24 meaningful words of operational explanation.
 * 4. Formats provenance references as clean human-readable bullets instead of raw
 *    `git://commit/... (git-commit) —` machine tuples.
 */

import { DEFENSIVE_COMMENT_CUES } from "../contracts/metabolism.js";
import type { ProvenanceRefKind } from "../contracts/proposals.js";

/** Minimum meaningful operational words required for a defensive comment candidate (`WOS-35`). */
export const MIN_MEANINGFUL_DEFENSIVE_COMMENT_WORDS = 24 as const;

const TEST_OR_FIXTURE_SEGMENTS: ReadonlySet<string> = new Set([
  "test",
  "tests",
  "__tests__",
  "__mocks__",
  "fixture",
  "fixtures",
  "mock",
  "mocks",
]);

const TEST_OR_FIXTURE_BASENAME_PATTERN =
  /(?:\.(?:test|spec)\.[A-Za-z0-9]+$|(?:^|[-_])(?:test-support|test-helpers|test-utils|test-runtime|fixtures?)\.[A-Za-z0-9]+$)/iu;

const PROSE_OR_VAULT_PATH_PATTERN = /(?:^wiki\/|^docs\/|\.mdx?$)/iu;

const EXPLICIT_WORKSPACE_PATH_PATTERN =
  /(?<![A-Za-z0-9._@/-])((?:packages|apps|Scripts|src)(?:\/[A-Za-z0-9._@+-]+)+\.[A-Za-z0-9]{1,8})(?![A-Za-z0-9._/-])/gu;

const JSDOC_TAG_PATTERN =
  /(?:^|\s)@(?:param|returns?|throws?|example|see|template|typedef|property|callback|remarks|internal|deprecated|default|public|private|protected|readonly|override|module|fileoverview)\b/iu;

const CSS_VISUAL_RULE_PATTERN =
  /(?:\bfont[- ]weights?\s+only\b|\b(?:400|500|600|700)\b[^.\n]{0,48}\bfont[- ]weights?\b|\bfont[- ]weights?\b[^.\n]{0,48}\b(?:400|500|600|700)\b|\bzero\s+(?:#?hex|rgb|hsl|uppercase|all-caps)\b|\btext-transform\s*:\s*uppercase\b)/iu;

const MEANINGFUL_WORD_PATTERN = /[A-Za-z][A-Za-z0-9_./'-]*[A-Za-z]/gu;

/** Normalizes a repository-relative path to clean POSIX form without leading `./` or `/`. */
export function normalizeHarvestPath(relativePath: string): string {
  return relativePath
    .replace(/\\/gu, "/")
    .replace(/^(?:\.\/+|\/+)/u, "")
    .replace(/\/+/gu, "/")
    .trim();
}

/**
 * Returns `true` when `relativePath` is a Markdown/documentation prose file or canonical `wiki/`
 * node whose headings/lists must never be scanned as source-code comments.
 */
export function isProseOrVaultPath(relativePath: string): boolean {
  const normalized = normalizeHarvestPath(relativePath);
  if (normalized.length === 0) {
    return true;
  }
  if (normalized.startsWith(".wikiwiz/")) {
    return true;
  }
  return PROSE_OR_VAULT_PATH_PATTERN.test(normalized);
}

/**
 * Deterministically identifies test, fixture, mock, and test-helper paths (`**\/test\/**`,
 * `**\/tests\/**`, `**\/__tests__\/**`, `**\/*.test.*`, `**\/*.spec.*`, `**\/fixtures\/**`).
 */
export function isTestOrFixturePath(relativePath: string): boolean {
  const normalized = normalizeHarvestPath(relativePath);
  if (normalized.length === 0) {
    return false;
  }
  const segments = normalized.split("/");
  const basename = segments[segments.length - 1] ?? "";
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = (segments[i] ?? "").toLowerCase();
    if (TEST_OR_FIXTURE_SEGMENTS.has(seg)) {
      return true;
    }
  }
  return TEST_OR_FIXTURE_BASENAME_PATTERN.test(basename);
}

/**
 * Extracts explicit workspace production code paths mentioned in a comment, excluding test,
 * fixture, mock, and prose/vault paths.
 */
export function extractImplicatedProductionPaths(text: string): readonly string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(EXPLICIT_WORKSPACE_PATH_PATTERN)) {
    const raw = (match[1] ?? "").replace(/[.,;:)\]]+$/u, "");
    const normalized = normalizeHarvestPath(raw);
    if (
      normalized.length === 0 ||
      normalized.includes("..") ||
      normalized.includes("*") ||
      isProseOrVaultPath(normalized) ||
      isTestOrFixturePath(normalized)
    ) {
      continue;
    }
    found.add(normalized);
  }
  return [...found].sort();
}

/**
 * Whether defensive comments in `relativePath` are eligible for harvesting (`WOS-35`).
 *
 * Excludes prose/vault paths unconditionally and excludes test/fixture/mock paths unless the
 * comment explicitly implicates a concrete production code path.
 */
export function isCommentPathEligible(relativePath: string, commentText: string): boolean {
  if (isProseOrVaultPath(relativePath)) {
    return false;
  }
  if (!isTestOrFixturePath(relativePath)) {
    return true;
  }
  return extractImplicatedProductionPaths(commentText).length > 0;
}

/**
 * Detects JSDoc docblock headers (`\/** ... *\/`, `@param`/`@returns` blocks, orphan `* ...`
 * JSDoc continuation lines in unified-0 diffs, and line-1 file-top module banners).
 */
export function isJsDocCommentHeader(
  rawLines: readonly string[],
  startLineNumber?: number,
): boolean {
  if (rawLines.length === 0) {
    return false;
  }
  const firstTrimmed = (rawLines[0] ?? "").trim();
  // Explicit JSDoc `/**` opener (except `/**/` empty).
  if (firstTrimmed.startsWith("/**") && firstTrimmed !== "/**/") {
    return true;
  }
  // Orphan `* ...` or `*/` lines without a preceding non-JSDoc `/*` opener come from edits inside
  // an existing `/** ... */` JSDoc block in `--unified=0` diffs.
  if (firstTrimmed.startsWith("*") && !firstTrimmed.startsWith("/*")) {
    return true;
  }
  const joined = rawLines.join("\n");
  if (JSDOC_TAG_PATTERN.test(joined)) {
    return true;
  }
  // File-top CLI/script usage banners starting at line 1 or line 2 (right after a `#!` shebang).
  if (
    startLineNumber !== undefined &&
    startLineNumber <= 2 &&
    rawLines.length >= 4 &&
    firstTrimmed.startsWith("#")
  ) {
    return true;
  }
  return false;
}

/** Strips comment delimiters and JSDoc/Markdown list prefixes from a single comment line. */
function cleanSingleCommentLine(rawLine: string): string {
  let text = rawLine.trim();
  if (text.length === 0) {
    return "";
  }
  // Strip outer block comment delimiters first.
  text = text
    .replace(/^<!--\s*/u, "")
    .replace(/\s*-->$/u, "")
    .replace(/^"""\s*/u, "")
    .replace(/\s*"""$/u, "")
    .replace(/^\/\*+\s*/u, "")
    .replace(/\s*\*+\/$/u, "");

  // Strip line-comment prefixes (`//`, `#`, `-- `) or leading block `*` markers.
  text = text
    .replace(/^(?:\/\/+|#+(?!!)|--\s+|\*+)\s*/u, "")
    .replace(/\s*\*+\/$/u, "")
    .trim();

  // Strip stacked JSDoc / Markdown bullet & numbered list prefixes (`* -`, `// 1.`, `- 2)`, etc.).
  for (let pass = 0; pass < 3; pass += 1) {
    const next = text.replace(/^(?:[-*+•]\s+|\d+[.)]\s+|\([a-z0-9]\)\s+)/iu, "").trim();
    if (next === text) {
      break;
    }
    text = next;
  }

  return text;
}

/**
 * Strips comment markers (`//`, `/*`, `*`, `#`, `--`) and JSDoc/Markdown list prefixes
 * (`* -`, `// 1.`, leading `*`) across one or more comment lines (`WOS-35`).
 */
export function stripCommentPrefixes(rawComment: string): string {
  const cleanedLines = rawComment
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map(cleanSingleCommentLine)
    .filter((line) => line.length > 0);
  return cleanedLines.join(" ").replace(/\s+/gu, " ").trim();
}

/**
 * Neutralizes quoted literals, inline code spans, bracketed array literals, and hyphenated node
 * slugs so cue words inside data literals (`['landmine', 'killed-approach']`, `'landmine-ui'`,
 * `` `invariants` ``) never trigger self-referential cue matches.
 */
function maskSelfReferentialLiterals(cleanedText: string): string {
  return (
    cleanedText
      // Inline backtick code spans (`` `landmine-dsh-...` ``, `` `'600'` ``)
      .replace(/`[^`\n]*`/gu, " ")
      // Bracketed array literals (`['landmine', 'killed-approach']`)
      .replace(/\[[^\]\n]*\]/gu, " ")
      // Double-quoted string literals
      .replace(/"[^"\n]{0,120}"/gu, " ")
      // Single-quoted string literals (preserving English contractions/possessives like `don't`)
      .replace(/(?<![A-Za-z])'[^'\n]{0,120}'(?![A-Za-z])/gu, " ")
      // Hyphenated or underscored multi-segment identifiers/slugs (`landmine-ui`, `killed-approach-old`, `--ww-accent-subtle`)
      .replace(/\b[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+){2,}\b/gu, " ")
      .replace(/--[A-Za-z0-9_-]+/gu, " ")
      .replace(/\b(?:landmine|invariant|workaround|caveat|quirk|footgun|subtle|race)-[A-Za-z0-9_-]+\b/giu, " ")
      .replace(/\b[A-Za-z0-9_-]+-(?:landmine|invariant|workaround|caveat|quirk|footgun|subtle|race)\b/giu, " ")
  );
}

/**
 * Matches the first `DEFENSIVE_COMMENT_CUES` entry appearing as a genuine standalone word/phrase
 * in operational prose (never inside string/array literals, slugs, `whenever`, or `Trace`).
 */
export function findOperationalDefensiveCue(cleanedText: string): string | null {
  const masked = maskSelfReferentialLiterals(cleanedText);
  for (const cue of DEFENSIVE_COMMENT_CUES) {
    const stem = cue.trim();
    const escaped = stem.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replace(/\s+/gu, "\\s+");
    // Allow optional plural `s` on noun cues (`invariants`, `landmines`, `caveats`, `quirks`, `footguns`).
    const pluralSuffix = /^(?:landmine|workaround|invariant|caveat|quirk|footgun)$/u.test(stem)
      ? "s?"
      : "";
    const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escaped}${pluralSuffix}(?![A-Za-z0-9_-])`, "iu");
    if (pattern.test(masked)) {
      return cue;
    }
  }
  return null;
}

/** Returns `true` when the comment is a CSS / typography / visual-token lint reminder. */
export function isCssOrVisualStyleComment(cleanedText: string): boolean {
  return CSS_VISUAL_RULE_PATTERN.test(cleanedText);
}

/**
 * Counts meaningful operational words in cleaned comment prose (excluding URLs, numeric literals,
 * punctuation, and single-character tokens).
 */
export function countMeaningfulWords(cleanedText: string): number {
  const withoutUris = cleanedText.replace(/\b[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/gu, " ");
  const matches = withoutUris.match(MEANINGFUL_WORD_PATTERN);
  return matches === null ? 0 : matches.length;
}

export interface EvaluatedDefensiveComment {
  readonly cleanedText: string;
  readonly matchedCue: string;
  readonly meaningfulWordCount: number;
  readonly implicatedProductionPaths: readonly string[];
}

/**
 * Full deterministic hygiene gate for a candidate defensive comment (`WOS-35`).
 *
 * Returns the cleaned operational comment and matched cue when every hygiene bar passes, or
 * `null` when excluded by path, JSDoc header, CSS rule, self-referential cue, or word count.
 */
export function evaluateDefensiveCommentHygiene(options: {
  readonly relativePath: string;
  readonly rawComment: string;
  readonly rawLines?: readonly string[];
  readonly startLineNumber?: number;
}): EvaluatedDefensiveComment | null {
  const rawLines = options.rawLines ?? options.rawComment.replace(/\r\n/gu, "\n").split("\n");
  if (isJsDocCommentHeader(rawLines, options.startLineNumber)) {
    return null;
  }
  const cleanedText = stripCommentPrefixes(options.rawComment);
  if (cleanedText.length === 0) {
    return null;
  }
  if (!isCommentPathEligible(options.relativePath, cleanedText)) {
    return null;
  }
  if (isCssOrVisualStyleComment(cleanedText)) {
    return null;
  }
  const matchedCue = findOperationalDefensiveCue(cleanedText);
  if (matchedCue === null) {
    return null;
  }
  const meaningfulWordCount = countMeaningfulWords(cleanedText);
  if (meaningfulWordCount < MIN_MEANINGFUL_DEFENSIVE_COMMENT_WORDS) {
    return null;
  }
  return {
    cleanedText,
    matchedCue,
    meaningfulWordCount,
    implicatedProductionPaths: extractImplicatedProductionPaths(cleanedText),
  };
}

export interface ProvenanceBulletInput {
  readonly uri: string;
  readonly kind: ProvenanceRefKind;
  readonly excerpt?: string;
}

function cleanExcerptText(excerpt: string | undefined): string {
  if (excerpt === undefined) {
    return "";
  }
  return excerpt.replace(/\s*\u2014\s*/gu, ", ").replace(/\s+/gu, " ").trim();
}

/**
 * Formats one provenance reference into a clean, human-readable Markdown bullet (`WOS-35`),
 * replacing raw `git://commit/... (git-commit) —` machine tuples with plain English.
 */
export function formatHumanProvenanceBullet(item: ProvenanceBulletInput): string {
  const excerpt = cleanExcerptText(item.excerpt);

  switch (item.kind) {
    case "git-commit": {
      const sha = item.uri.replace(/^git:\/\/commit\//iu, "").trim();
      const shortSha = /^[0-9a-f]{7,40}$/iu.test(sha) ? sha.slice(0, 7) : sha;
      return excerpt.length > 0
        ? `- Commit \`${shortSha}\` (${excerpt})`
        : `- Commit \`${shortSha}\``;
    }
    case "file-path": {
      const filePath = item.uri.replace(/^file:\/\//iu, "").trim();
      if (excerpt.length > 0) {
        // Avoid repeating the file path if the excerpt already starts with `<path>:<line>`.
        if (excerpt.startsWith(`${filePath}:`)) {
          const rest = excerpt.slice(filePath.length + 1);
          const lineMatch = /^(\d+)\s*(.*)$/u.exec(rest);
          if (lineMatch !== null) {
            const lineNum = lineMatch[1] ?? "";
            const detail = (lineMatch[2] ?? "").replace(/^\(|\)$/gu, "").trim();
            return detail.length > 0
              ? `- Source at \`${filePath}:${lineNum}\` (${detail})`
              : `- Source at \`${filePath}:${lineNum}\``;
          }
        }
        return `- Source file \`${filePath}\` (${excerpt})`;
      }
      return `- Source file \`${filePath}\``;
    }
    case "work-ref": {
      const refId = item.uri.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//u, "").trim();
      const noun = /^P-/iu.test(refId) ? "Project" : "Issue";
      return excerpt.length > 0
        ? `- ${noun} \`${refId}\` (${excerpt})`
        : `- ${noun} \`${refId}\``;
    }
    case "dsh-session": {
      const sessionId = item.uri.replace(/^dsh:\/\/session\//iu, "").trim();
      return excerpt.length > 0
        ? `- Session \`${sessionId}\`: ${excerpt}`
        : `- Session \`${sessionId}\``;
    }
    case "wiki-node": {
      const nodeId = item.uri.replace(/^wiki:\/\//iu, "").trim();
      return excerpt.length > 0
        ? `- Document \`${nodeId}\` (${excerpt})`
        : `- Document \`${nodeId}\``;
    }
    case "escalation-comment": {
      if (/^https?:\/\//iu.test(item.uri)) {
        return excerpt.length > 0
          ? `- Escalation comment ([thread link](<${item.uri}>)): ${excerpt}`
          : `- Escalation comment ([thread link](<${item.uri}>))`;
      }
      const cleanedTarget = item.uri
        .replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//u, "")
        .replace(/#comment\//iu, " comment ");
      return excerpt.length > 0
        ? `- Escalation comment on \`${cleanedTarget}\`: ${excerpt}`
        : `- Escalation comment on \`${cleanedTarget}\``;
    }
  }
}
