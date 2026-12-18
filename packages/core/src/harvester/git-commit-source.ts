/**
 * Canonical Git commit & defensive-comment diff source (`WOS-18`, `WOS-16` contract).
 *
 * Speed 1 of three-speed knowledge metabolism (`spec-context-compiler-and-metabolism` §2)
 * harvests the commits that landed on the canonical ref (`refs/heads/main`) since the last
 * watermark. This module owns that read:
 *
 * - It resolves the canonical ref through `git rev-parse <ref>^{commit}` — never the
 *   (potentially drifted) worktree `HEAD` (`D001`).
 * - It selects a window from an exclusive `sinceCommitSha` (verified with
 *   `git merge-base --is-ancestor`) falling back to `--since=<sinceIso>` when the SHA is
 *   absent or no longer an ancestor (rebased / foreign SHA), with an optional `--until`
 *   upper bound and an always-bounded `--max-count`.
 * - A *single* `git log --unified=0 --format=… -p` subprocess yields both commit metadata
 *   and patch text for the whole window; changed paths, newly added defensive comments
 *   (matched against `DEFENSIVE_COMMENT_CUES`), and `linear://` work refs are parsed from
 *   that one stream.
 *
 * `WOS-15` hard rule: `execFileSync` inherits the parent's `stderr` by default, so a failing
 * `git` invocation would echo `fatal: …` onto the CLI's own stderr and corrupt `--json`
 * output contracts. Every child here pins `stdio` to `["ignore", "pipe", "pipe"]`, captures
 * the child's diagnostics, folds them into a typed `GitCommitScanError.message`, and never
 * prints them itself.
 *
 * Only Node.js built-ins are used; the source is zero-dependency and deterministic for a
 * fixed `(repository, canonicalRef, options)` tuple.
 */

import { execFileSync } from "node:child_process";
import * as path from "node:path";

import type {
  DefensiveCommentExcerpt,
  GitCommitHarvestSourceContract,
  GitCommitScanOptions,
  HarvestedGitCommit,
} from "../contracts/metabolism.js";
import { evaluateDefensiveCommentHygiene, stripCommentPrefixes } from "./hygiene.js";

/** Default canonical ref: the ref atomic landings advance (`D001` / `arch-…-execution-seam`). */
export const DEFAULT_GIT_COMMIT_CANONICAL_REF = "refs/heads/main" as const;

/** Default upper bound on scanned commits (never unbounded). */
export const DEFAULT_GIT_COMMIT_SCAN_LIMIT = 100 as const;

/** Upper bound for git stdout: large enough for a wide `git log -p` window. */
const MAX_BUFFER_BYTES = 512 * 1024 * 1024;

/** A 40-char lowercase SHA-1 Git object id (this repository's object format). */
const COMMIT_OID_PATTERN = /^[0-9a-f]{40}$/u;

/** Git's unit separator (`%x1f`), used between `--format` fields. */
const UNIT_SEPARATOR = "\x1f";

/** Git's NUL (`%x00`), used as the record separator beginning every `--format` record. */
const RECORD_SEPARATOR = "\x00";

/**
 * Metadata fields emitted per commit, in order: `sha`, `shortSha`, `subject`, `authorName`,
 * `committedAtIso`, `body`. The leading and trailing `%x1f` make `body` recoverable even when
 * it is empty (`%b` legitimately contains newlines) while the patch text follows the record.
 */
const LOG_FORMAT =
  `%x00%x1f%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%b%x1f` as const;

/**
 * Minimum number of `\x1f`-separated parts in a commit record: leading empty part + six
 * metadata fields + trailing part (empty when the commit's patch is empty).
 */
const MIN_RECORD_PARTS = 8;

/** Cap on reported defensive comments per commit (deterministic: first encounters win). */
const MAX_DEFENSIVE_COMMENTS = 200;

/** Cap on one excerpt's comment text (characters). */
const MAX_COMMENT_TEXT_CHARS = 600;

/** Hunk header: `@@ -oldStart[,oldCount] +newStart[,newCount] @@`. */
const HUNK_HEADER_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/** A deletion proven by the patch body rather than the header (binary deletes lack `+++`). */
const BINARY_DELETE_LINE_PATTERN = /^Binary files .+ and \/dev\/null differ$/u;

const DIFF_HEADER_PREFIX = "diff --git " as const;

/**
 * Explicit `linear://<id>` URI mentioned in commit text. The id is captured as
 * hyphen/dot/underscore-separated alphanumeric segments so trailing punctuation
 * (e.g. the period in "see linear://WOS-42.") is not swallowed into the id.
 */
const EXPLICIT_WORK_REF_PATTERN = /linear:\/\/([A-Za-z0-9]+(?:[-._][A-Za-z0-9]+)*)/gu;

/** Default issue key prefixes when `issueKeyPrefixes` is omitted. */
const DEFAULT_ISSUE_KEY_PREFIXES: readonly string[] = ["P-WOS", "WOS", "WIZ"];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Builds a bare work-ref regex (`<PREFIX>-<n>`) from configured `issue_key_prefixes`, escaping
 * prefixes safely for regex compilation. Returns `null` when an explicit empty list is passed.
 */
export function buildBareWorkRefPattern(
  issueKeyPrefixes?: readonly string[],
): RegExp | null {
  const rawPrefixes = issueKeyPrefixes ?? DEFAULT_ISSUE_KEY_PREFIXES;
  const normalized = [...new Set(rawPrefixes.map((p) => p.trim()).filter((p) => p.length > 0))]
    .sort((a, b) => b.length - a.length);
  if (normalized.length === 0) {
    return null;
  }
  const alternation = normalized.map(escapeRegExp).join("|");
  return new RegExp(`(?<![A-Za-z0-9._-])(?:P-(?:${alternation})|${alternation})-\\d+(?![0-9])`, "giu");
}

/** Machine-readable failure kinds for `GitCommitScanError`. */
export type GitCommitScanErrorCode =
  | "NOT_A_GIT_REPO"
  | "UNRESOLVABLE_REF"
  | "GIT_LOG_FAILED"
  | "GIT_COMMAND_FAILED";

export interface GitCommitScanErrorOptions {
  readonly code: GitCommitScanErrorCode;
  /** Full diagnostic message (captured child Git stderr is folded in where available). */
  readonly message: string;
  /** Absolute workspace root the failed scan targeted. */
  readonly workspaceRoot: string;
  /** Canonical ref requested by the caller (`refs/heads/main` by default). */
  readonly ref: string;
  /** Original thrown error, retained as `Error.cause`. */
  readonly cause?: unknown;
}

/**
 * Loud, typed failure for canonical commit scans.
 *
 * Mirrors `VaultReadError`: a failed child `git` process never writes to the parent's stderr;
 * its captured diagnostic text is folded into `message` and the raw error is kept as `cause`.
 */
export class GitCommitScanError extends Error {
  readonly code: GitCommitScanErrorCode;
  readonly workspaceRoot: string;
  readonly ref: string;

  constructor(options: GitCommitScanErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "GitCommitScanError";
    this.code = options.code;
    this.workspaceRoot = options.workspaceRoot;
    this.ref = options.ref;
  }
}

export interface GitCommitHarvestSourceOptions {
  /** Git executable name or absolute path (test injection point). Defaults to `"git"`. */
  readonly gitBinary?: string;
  /** Optional configured issue key prefixes (`planning.issue_key_prefixes`). */
  readonly issueKeyPrefixes?: readonly string[];
}

/** UTF-16 code-unit comparison; deterministic across locales (never `localeCompare`). */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Best-effort human-readable text for a failed child process (prefer git stderr). */
function gitErrorText(error: unknown): string {
  if (error instanceof Error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const stderrText = Buffer.isBuffer(stderr)
      ? stderr.toString("utf8")
      : typeof stderr === "string"
        ? stderr
        : "";
    const trimmedStderr = stderrText.trim();
    return trimmedStderr.length > 0 ? trimmedStderr : error.message;
  }
  return String(error);
}

/**
 * Child stdio shared by every Git call (`WOS-15`).
 *
 * `stdin` is always `"ignore"` (no git plumbing here reads stdin) and both output descriptors
 * are `"pipe"` so diagnostics are *captured*, never inherited/echoed by the parent.
 */
function gitStdio(): ["ignore", "pipe", "pipe"] {
  return ["ignore", "pipe", "pipe"];
}

interface GitRunResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly error: unknown;
}

/** Runs git synchronously and returns its exit outcome instead of throwing (probe calls). */
function runGitTextAllowingFailure(
  gitBinary: string,
  workspaceRoot: string,
  args: readonly string[],
): GitRunResult {
  try {
    return {
      ok: true,
      stdout: execFileSync(gitBinary, ["-C", workspaceRoot, ...args], {
        encoding: "utf8",
        maxBuffer: MAX_BUFFER_BYTES,
        stdio: gitStdio(),
      }),
      error: null,
    };
  } catch (error) {
    return { ok: false, stdout: "", error };
  }
}

/** Runs git synchronously, folding any failure into a caller-supplied typed error. */
function runGitText(
  gitBinary: string,
  workspaceRoot: string,
  args: readonly string[],
): string {
  return execFileSync(gitBinary, ["-C", workspaceRoot, ...args], {
    encoding: "utf8",
    maxBuffer: MAX_BUFFER_BYTES,
    stdio: gitStdio(),
  });
}

/** Throws a `DOMException`-style `AbortError` when the caller's signal is aborted. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    const error = new Error("Git commit scan aborted");
    error.name = "AbortError";
    throw error;
  }
}

/** Clamps the requested limit into a strictly positive integer (defaults to 100). */
function normalizeLimit(limit: number | undefined): number {
  return limit !== undefined && Number.isInteger(limit) && limit > 0
    ? limit
    : DEFAULT_GIT_COMMIT_SCAN_LIMIT;
}

/**
 * Resolves `<canonicalRef>^{commit}` to a validated 40-char commit OID.
 *
 * The head is resolved *first*; only when that fails do we probe `rev-parse --git-dir` so a
 * non-repository can be reported as `NOT_A_GIT_REPO` rather than a mere bad ref.
 */
function resolveHeadCommitSha(
  gitBinary: string,
  workspaceRoot: string,
  canonicalRef: string,
): string {
  const headAttempt = runGitTextAllowingFailure(gitBinary, workspaceRoot, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${canonicalRef}^{commit}`,
  ]);
  if (!headAttempt.ok) {
    const repoAttempt = runGitTextAllowingFailure(gitBinary, workspaceRoot, [
      "rev-parse",
      "--git-dir",
    ]);
    if (!repoAttempt.ok) {
      throw new GitCommitScanError({
        code: "NOT_A_GIT_REPO",
        message: `cannot scan Git commits: "${workspaceRoot}" is not a Git repository (canonical ref "${canonicalRef}"): ${gitErrorText(repoAttempt.error)}`,
        workspaceRoot,
        ref: canonicalRef,
        // Prefer the diagnostic from the repository probe: it is the one that names the
        // "not a git repository" fatal, while the head probe under `--quiet` may be silent.
        cause: repoAttempt.error ?? headAttempt.error,
      });
    }
    throw new GitCommitScanError({
      code: "UNRESOLVABLE_REF",
      message: `cannot resolve canonical Git ref "${canonicalRef}" to a commit in "${workspaceRoot}": ${gitErrorText(headAttempt.error)}`,
      workspaceRoot,
      ref: canonicalRef,
      cause: headAttempt.error,
    });
  }

  const headCommitSha = headAttempt.stdout.trim();
  if (!COMMIT_OID_PATTERN.test(headCommitSha)) {
    throw new GitCommitScanError({
      code: "UNRESOLVABLE_REF",
      message: `canonical Git ref "${canonicalRef}" in "${workspaceRoot}" did not resolve to a 40-char commit OID (got "${headCommitSha}")`,
      workspaceRoot,
      ref: canonicalRef,
    });
  }
  return headCommitSha;
}

/**
 * Whether `sinceCommitSha` is an ancestor of the resolved head (i.e. a usable watermark).
 *
 * Any non-zero exit means "not usable": exit 1 = not an ancestor, exit 128 = the object does
 * not exist locally (rebased / foreign repository SHA). Both fall back to `--since=<sinceIso>`
 * rather than failing the harvest.
 */
function isAncestorOfHead(
  gitBinary: string,
  workspaceRoot: string,
  sinceCommitSha: string,
  headCommitSha: string,
): boolean {
  const attempt = runGitTextAllowingFailure(gitBinary, workspaceRoot, [
    "merge-base",
    "--is-ancestor",
    sinceCommitSha,
    headCommitSha,
  ]);
  return attempt.ok;
}

interface GitLogRangeSelection {
  /** Exclusive lower bound positional range (`<since>..<head>`), when the watermark is valid. */
  readonly revisionRange: string | null;
  /** `--since=<iso>` fallback lower bound, when supplied. */
  readonly sinceIso: string | null;
}

/** Chooses the log window: ancestry-checked SHA range, else `--since`, else bounded head scan. */
function selectLogRange(
  gitBinary: string,
  workspaceRoot: string,
  headCommitSha: string,
  options: GitCommitScanOptions,
): GitLogRangeSelection {
  const sinceCommitSha =
    typeof options.sinceCommitSha === "string" && options.sinceCommitSha.trim().length > 0
      ? options.sinceCommitSha.trim()
      : null;
  const sinceIso =
    typeof options.sinceIso === "string" && options.sinceIso.trim().length > 0
      ? options.sinceIso
      : null;

  if (
    sinceCommitSha !== null &&
    isAncestorOfHead(gitBinary, workspaceRoot, sinceCommitSha, headCommitSha)
  ) {
    return { revisionRange: `${sinceCommitSha}..${headCommitSha}`, sinceIso: null };
  }
  return { revisionRange: null, sinceIso };
}

/** Decodes git's C-style quoted path form (`"a/\303\274.txt"`) into a UTF-8 path. */
function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) {
    return raw;
  }
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const appendCharacter = (character: string): void => {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0xff) {
      bytes.push(codePoint);
    } else {
      for (const byte of Buffer.from(character, "utf8")) {
        bytes.push(byte);
      }
    }
  };

  for (let i = 0; i < body.length; i += 1) {
    const character = body.charAt(i);
    if (character !== "\\") {
      appendCharacter(character);
      continue;
    }
    i += 1;
    if (i >= body.length) {
      bytes.push(0x5c);
      break;
    }
    const escape = body.charAt(i);
    switch (escape) {
      case "a":
        bytes.push(0x07);
        break;
      case "b":
        bytes.push(0x08);
        break;
      case "t":
        bytes.push(0x09);
        break;
      case "n":
        bytes.push(0x0a);
        break;
      case "v":
        bytes.push(0x0b);
        break;
      case "f":
        bytes.push(0x0c);
        break;
      case "r":
        bytes.push(0x0d);
        break;
      case '"':
        bytes.push(0x22);
        break;
      case "\\":
        bytes.push(0x5c);
        break;
      default: {
        const octal = body.slice(i, i + 3);
        if (/^[0-7]{3}$/u.test(octal)) {
          bytes.push(Number.parseInt(octal, 8));
          i += 2;
        } else {
          appendCharacter(escape);
        }
      }
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * Extracts both sides of a `diff --git a/<path> b/<path>` header.
 *
 * `--no-renames` guarantees the two sides name the same path, so with identical quoting the
 * single separating space sits exactly in the middle of the remainder — which lets us split
 * paths that themselves contain spaces without guessing. C-quoted (non-ASCII / weird) halves
 * are unquoted afterwards.
 */
function parseDiffHeaderPaths(line: string): { aPath: string; bPath: string } | null {
  const rest = line.slice(DIFF_HEADER_PREFIX.length);
  if (rest.length % 2 === 0) {
    return null;
  }
  const separatorIndex = (rest.length - 1) / 2;
  if (rest.charAt(separatorIndex) !== " ") {
    return null;
  }
  const aRaw = unquoteGitPath(rest.slice(0, separatorIndex));
  const bRaw = unquoteGitPath(rest.slice(separatorIndex + 1));
  if (!aRaw.startsWith("a/") || !bRaw.startsWith("b/")) {
    return null;
  }
  return { aPath: aRaw.slice(2), bPath: bRaw.slice(2) };
}

type CommentMarkerFamily = "slash" | "hash" | "sql-dash" | "block" | "html";

interface ClassifiedCommentLine {
  readonly family: CommentMarkerFamily;
  readonly isParagraphBreak: boolean;
  readonly closesBlock: boolean;
}

/**
 * Classifies an added trimmed line into a comment marker family (`WOS-35`):
 * - Never treats single-quoted string literals (`'landmine'`) or CSS custom properties
 *   (`--ww-accent-subtle`) or YAML `---` fences or `#!` shebangs as comments.
 */
function classifyCommentLine(
  trimmed: string,
  inOpenBlock: boolean,
): ClassifiedCommentLine | null {
  if (inOpenBlock) {
    if (trimmed.startsWith("/*")) {
      return null;
    }
    return {
      family: "block",
      isParagraphBreak: trimmed === "*" || trimmed === "*/",
      closesBlock: trimmed.endsWith("*/"),
    };
  }
  if (trimmed.startsWith("//")) {
    const body = stripCommentPrefixes(trimmed);
    return { family: "slash", isParagraphBreak: body.length === 0, closesBlock: false };
  }
  if (trimmed.startsWith("/*")) {
    const body = stripCommentPrefixes(trimmed);
    return {
      family: "block",
      isParagraphBreak: body.length === 0,
      closesBlock: trimmed.endsWith("*/") && trimmed.length > 2,
    };
  }
  if (trimmed.startsWith("*")) {
    return {
      family: "block",
      isParagraphBreak: trimmed === "*" || trimmed === "*/",
      closesBlock: trimmed.endsWith("*/"),
    };
  }
  if (trimmed.startsWith("#") && !trimmed.startsWith("#!")) {
    const body = stripCommentPrefixes(trimmed);
    return { family: "hash", isParagraphBreak: body.length === 0, closesBlock: false };
  }
  if (/^--(?:\s|$)/u.test(trimmed)) {
    const body = stripCommentPrefixes(trimmed);
    return { family: "sql-dash", isParagraphBreak: body.length === 0, closesBlock: false };
  }
  if (trimmed.startsWith("<!--")) {
    return {
      family: "html",
      isParagraphBreak: false,
      closesBlock: trimmed.endsWith("-->"),
    };
  }
  return null;
}

interface ParsedPatch {
  readonly changedPaths: readonly string[];
  readonly defensiveComments: readonly DefensiveCommentExcerpt[];
}

/**
 * Parses one commit's unified-0 patch: changed paths from file headers plus defensive
 * comment excerpts from *added* lines only, with the NEW file line number tracked per hunk.
 *
 * Contiguous added comment lines of the same marker family are coalesced into one logical
 * comment block and gated through `evaluateDefensiveCommentHygiene` (`WOS-35`). Deleted
 * comment lines (`-…`) never advance the new-file counter and are never reported.
 */
function parsePatch(patchText: string): ParsedPatch {
  const changedPaths = new Set<string>();
  const defensiveComments: DefensiveCommentExcerpt[] = [];
  const seenCommentKeys = new Set<string>();

  let hasFile = false;
  let aPath = "";
  let bPath = "";
  let isDeletion = false;
  let newLineNumber: number | null = null;

  let blockFamily: CommentMarkerFamily | null = null;
  let blockOriginLine: number | null = null;
  let blockInOpenMultiline = false;
  let blockHeaderLines: string[] = [];
  let paragraphStartLine: number | null = null;
  let paragraphRawLines: string[] = [];

  const currentPath = (): string => (isDeletion ? aPath : bPath);

  const emitEvaluatedParagraph = (): void => {
    if (paragraphRawLines.length === 0 || paragraphStartLine === null) {
      paragraphRawLines = [];
      paragraphStartLine = null;
      return;
    }
    const rawLines = paragraphRawLines;
    const startLine = paragraphStartLine;
    paragraphRawLines = [];
    paragraphStartLine = null;

    if (defensiveComments.length >= MAX_DEFENSIVE_COMMENTS) {
      return;
    }
    const relativePath = currentPath();
    const headerContext =
      blockHeaderLines.length > 0 && blockHeaderLines[0] !== rawLines[0]
        ? [...blockHeaderLines, ...rawLines]
        : rawLines;
    const evaluated = evaluateDefensiveCommentHygiene({
      relativePath,
      rawComment: rawLines.join("\n"),
      rawLines: headerContext,
      startLineNumber: blockOriginLine ?? startLine,
    });
    if (evaluated === null) {
      return;
    }
    const excerptText =
      evaluated.cleanedText.length > MAX_COMMENT_TEXT_CHARS
        ? evaluated.cleanedText.slice(0, MAX_COMMENT_TEXT_CHARS).trim()
        : evaluated.cleanedText;
    const dedupeKey = `${relativePath}${RECORD_SEPARATOR}${startLine}${RECORD_SEPARATOR}${excerptText}`;
    if (seenCommentKeys.has(dedupeKey)) {
      return;
    }
    seenCommentKeys.add(dedupeKey);
    defensiveComments.push({
      relativePath,
      lineNumber: startLine,
      commentText: excerptText,
      matchedCue: evaluated.matchedCue,
    });
  };

  const resetCommentBlock = (): void => {
    emitEvaluatedParagraph();
    blockFamily = null;
    blockOriginLine = null;
    blockInOpenMultiline = false;
    blockHeaderLines = [];
  };

  const flushFile = (): void => {
    resetCommentBlock();
    if (hasFile) {
      const relativePath = currentPath();
      if (relativePath.length > 0 && relativePath !== "/dev/null") {
        changedPaths.add(relativePath);
      }
    }
    hasFile = false;
    aPath = "";
    bPath = "";
    isDeletion = false;
    newLineNumber = null;
  };

  for (const line of patchText.split("\n")) {
    if (line.startsWith(DIFF_HEADER_PREFIX)) {
      flushFile();
      const headerPaths = parseDiffHeaderPaths(line);
      if (headerPaths !== null) {
        hasFile = true;
        aPath = headerPaths.aPath;
        bPath = headerPaths.bPath;
      }
      continue;
    }
    if (!hasFile) {
      continue;
    }

    if (line === "+++ /dev/null" || BINARY_DELETE_LINE_PATTERN.test(line)) {
      resetCommentBlock();
      isDeletion = true;
      newLineNumber = null;
      continue;
    }

    const hunkHeader = HUNK_HEADER_PATTERN.exec(line);
    if (hunkHeader !== null) {
      resetCommentBlock();
      // `+<newStart>` is group 3; unified-0 always names it even when the count is omitted.
      newLineNumber = Number(hunkHeader[3]);
      continue;
    }
    if (newLineNumber === null) {
      continue;
    }

    // File headers can only appear before the first hunk; guard anyway so they never count.
    if (line.startsWith("+++") || line.startsWith("---")) {
      continue;
    }
    if (line.startsWith("\\")) {
      // "\ No newline at end of file" — neither an added nor a removed line.
      continue;
    }
    if (line.startsWith("-")) {
      // Deleted/context lines do not exist in the new file; the counter stays put.
      continue;
    }
    if (!line.startsWith("+")) {
      resetCommentBlock();
      // A leading space is a context line (only possible with non-zero context, i.e. never
      // for `--unified=0`); any other line ends the hunk body.
      if (line.startsWith(" ")) {
        newLineNumber += 1;
      }
      continue;
    }

    const addedLineNumber: number = newLineNumber;
    newLineNumber = addedLineNumber + 1;
    const trimmed = line.slice(1).trim();
    if (trimmed.length === 0) {
      resetCommentBlock();
      continue;
    }

    const classified = classifyCommentLine(trimmed, blockInOpenMultiline);
    if (classified === null) {
      resetCommentBlock();
      continue;
    }

    if (blockFamily !== null && blockFamily !== classified.family) {
      resetCommentBlock();
    }

    if (blockFamily === null) {
      blockFamily = classified.family;
      blockOriginLine = addedLineNumber;
      if (
        classified.family === "block" &&
        (trimmed.startsWith("/*") || trimmed.startsWith("*"))
      ) {
        blockHeaderLines = [trimmed];
      }
      if (classified.family === "block" && trimmed.startsWith("/*") && !classified.closesBlock) {
        blockInOpenMultiline = true;
      }
    }

    if (classified.isParagraphBreak) {
      emitEvaluatedParagraph();
      if (classified.closesBlock) {
        resetCommentBlock();
      }
      continue;
    }

    if (paragraphStartLine === null) {
      paragraphStartLine = addedLineNumber;
    }
    paragraphRawLines.push(trimmed);

    if (classified.closesBlock) {
      resetCommentBlock();
    }
  }
  flushFile();

  return {
    changedPaths: [...changedPaths].sort(compareCodeUnits),
    defensiveComments,
  };
}

/**
 * Canonicalizes work references mentioned in commit subject + body.
 *
 * Explicit `linear://<id>` URIs are preserved and bare `WOS-<n>` / `WIZ-<n>` / `P-WOS-<n>`
 * identifiers are rewritten to the canonical `linear://<ID>` form; the result is deduped and
 * sorted by code unit.
 */
function extractReferencedWorkRefs(
  commitText: string,
  bareWorkRefPattern: RegExp | null,
): readonly string[] {
  const refs = new Set<string>();
  for (const match of commitText.matchAll(EXPLICIT_WORK_REF_PATTERN)) {
    const identifier = match[1];
    if (identifier !== undefined) {
      refs.add(`linear://${identifier.toUpperCase()}`);
    }
  }
  if (bareWorkRefPattern !== null) {
    bareWorkRefPattern.lastIndex = 0;
    for (const match of commitText.matchAll(bareWorkRefPattern)) {
      refs.add(`linear://${match[0].toUpperCase()}`);
    }
  }
  return [...refs].sort(compareCodeUnits);
}

/**
 * Splits `git log --format=… -p` stdout into per-commit records.
 *
 * Every record begins with `%x00` and carries exactly the six metadata fields before the
 * patch text, so a single NUL split yields one chunk per commit. A chunk with fewer than six
 * `\x1f` fields cannot be a commit record and indicates format drift — reported loudly rather
 * than silently dropping commits from the harvest window.
 */
function parseGitLogOutput(
  stdout: string,
  workspaceRoot: string,
  canonicalRef: string,
  bareWorkRefPattern: RegExp | null,
): HarvestedGitCommit[] {
  const commits: HarvestedGitCommit[] = [];
  for (const chunk of stdout.split(RECORD_SEPARATOR)) {
    if (chunk.length === 0) {
      continue;
    }
    const parts = chunk.split(UNIT_SEPARATOR);
    if (parts.length < MIN_RECORD_PARTS) {
      throw new GitCommitScanError({
        code: "GIT_LOG_FAILED",
        message: `malformed \`git log\` record in "${workspaceRoot}" (canonical ref "${canonicalRef}"): expected at least ${String(MIN_RECORD_PARTS - 1)} unit-separated fields, got ${String(parts.length - 1)}`,
        workspaceRoot,
        ref: canonicalRef,
      });
    }

    const commitSha = parts[1] ?? "";
    const shortSha = parts[2] ?? "";
    const subject = parts[3] ?? "";
    const authorName = parts[4] ?? "";
    const committedAtIso = parts[5] ?? "";
    // `%b` may legitimately contain newlines; only its trailing whitespace is stripped.
    const body = (parts[6] ?? "").replace(/\s+$/u, "");
    const patchText = parts
      .slice(7)
      .join(UNIT_SEPARATOR)
      .replace(/^\n+/u, "");

    if (!COMMIT_OID_PATTERN.test(commitSha)) {
      throw new GitCommitScanError({
        code: "GIT_LOG_FAILED",
        message: `malformed \`git log\` record in "${workspaceRoot}" (canonical ref "${canonicalRef}"): commit field "${commitSha}" is not a 40-char commit OID`,
        workspaceRoot,
        ref: canonicalRef,
      });
    }
    if (Number.isNaN(Date.parse(committedAtIso))) {
      throw new GitCommitScanError({
        code: "GIT_LOG_FAILED",
        message: `malformed \`git log\` record for commit ${commitSha} in "${workspaceRoot}" (canonical ref "${canonicalRef}"): committed-at "${committedAtIso}" is not an ISO-8601 timestamp`,
        workspaceRoot,
        ref: canonicalRef,
      });
    }

    const parsedPatch = parsePatch(patchText);
    commits.push({
      commitSha,
      shortSha,
      subject,
      body,
      authorName,
      committedAtIso,
      changedPaths: parsedPatch.changedPaths,
      defensiveComments: parsedPatch.defensiveComments,
      referencedWorkRefs: extractReferencedWorkRefs(`${subject}\n${body}`, bareWorkRefPattern),
    });
  }
  return commits;
}

/**
 * Reads canonical Git commits (metadata + patch-derived hygiene signals) from one workspace.
 *
 * Instances are stateless and cheap; `gitBinary` is injectable for tests.
 */
export class GitCommitHarvestSource implements GitCommitHarvestSourceContract {
  private readonly gitBinary: string;
  private readonly bareWorkRefPattern: RegExp | null;

  constructor(options: GitCommitHarvestSourceOptions = {}) {
    this.gitBinary = options.gitBinary ?? "git";
    this.bareWorkRefPattern = buildBareWorkRefPattern(options.issueKeyPrefixes);
  }

  /**
   * Scans commits reachable from the canonical ref.
   *
   * The window is `(sinceCommitSha..head]` when the SHA is a verified ancestor; otherwise it
   * falls back to `--since=<sinceIso>` (or just the bounded `--max-count` scan when no lower
   * bound is supplied). At most three git subprocesses run regardless of commit count.
   *
   * @throws {GitCommitScanError} `NOT_A_GIT_REPO`, `UNRESOLVABLE_REF`, or `GIT_LOG_FAILED`.
   * @throws {Error} `name === "AbortError"` when `options.signal` is (or becomes) aborted.
   */
  async scanCommits(
    options: GitCommitScanOptions,
  ): Promise<{
    readonly headCommitSha: string | null;
    readonly commits: readonly HarvestedGitCommit[];
  }> {
    const workspaceRoot = path.resolve(options.workspaceRoot);
    const canonicalRef = options.canonicalRef ?? DEFAULT_GIT_COMMIT_CANONICAL_REF;

    throwIfAborted(options.signal);
    const headCommitSha = resolveHeadCommitSha(this.gitBinary, workspaceRoot, canonicalRef);
    throwIfAborted(options.signal);

    const selection = selectLogRange(this.gitBinary, workspaceRoot, headCommitSha, options);
    throwIfAborted(options.signal);

    const logArguments: string[] = [
      "log",
      "--no-color",
      "--no-ext-diff",
      "--unified=0",
      "--no-renames",
      `--format=${LOG_FORMAT}`,
      `--max-count=${String(normalizeLimit(options.limit))}`,
    ];
    if (options.untilIso !== undefined && options.untilIso.length > 0) {
      logArguments.push(`--until=${options.untilIso}`);
    }
    if (selection.sinceIso !== null) {
      logArguments.push(`--since=${selection.sinceIso}`);
    }
    logArguments.push(selection.revisionRange ?? headCommitSha);

    let stdout: string;
    try {
      stdout = runGitText(this.gitBinary, workspaceRoot, logArguments);
    } catch (error) {
      throw new GitCommitScanError({
        code: "GIT_LOG_FAILED",
        message: `\`git log\` failed in "${workspaceRoot}" (canonical ref "${canonicalRef}" resolved to ${headCommitSha}): ${gitErrorText(error)}`,
        workspaceRoot,
        ref: canonicalRef,
        cause: error,
      });
    }
    throwIfAborted(options.signal);

    return {
      headCommitSha,
      commits: parseGitLogOutput(stdout, workspaceRoot, canonicalRef, this.bareWorkRefPattern),
    };
  }
}
