/**
 * Shared JSONL, path, and canonical-turn helpers for the host-neutral transcript adapters
 * (`D015`, `WOS-99`).
 *
 * Every harness adapter reads a line-oriented JSONL transcript written by a different vendor, but
 * they all converge on the locked `CanonicalSessionTurn` / `IncrementalSessionSlice` contracts so
 * `CompositeSessionTrajectorySource` can feed the Sweeper and `DailyHarvester` uniformly.
 *
 * Only Node.js built-ins are used (`node:fs/promises`, `node:path`), keeping the harvester at
 * zero new npm dependencies (`D013`, `D014`).
 */

import type { Dirent, Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import type {
  CanonicalSessionTurn,
  DshHumanMessageExcerpt,
  IncrementalSessionSlice,
  TranscriptHarnessId,
} from "../../contracts/index.js";
import { stripSystemReminderBlocks } from "../../contracts/index.js";

/** Maximum human turns retained per slice (mirrors `DshSessionTrajectorySource` caps). */
export const MAX_HUMAN_TURNS = 40;

/** Maximum characters kept for one human turn's stripped plain text. */
export const MAX_HUMAN_TURN_CHARS = 2_000;

/** Maximum assistant conclusions retained per slice. */
export const MAX_ASSISTANT_CONCLUSIONS = 16;

/** Maximum characters kept for one assistant conclusion. */
export const MAX_ASSISTANT_CONCLUSION_CHARS = 1_200;

/** Maximum workspace-relative paths retained per slice. */
export const MAX_REFERENCED_PATHS = 100;

/** Maximum tool-error excerpts retained per slice. */
export const MAX_EXCERPTS = 10;

/** Maximum characters in one compact tool-error excerpt. */
export const MAX_EXCERPT_CHARS = 240;

/** Circuit-breaker marker surfaced as an escalation excerpt. */
export const ESCALATION_MARKER = "[NEEDS FRONTIER]";

/** One decoded JSONL row (`null` when a line is not a JSON object). */
export type JsonRecord = Readonly<Record<string, unknown>>;

/** Workspace-relative POSIX path tokens mentioned in prose or tool arguments. */
const WORKSPACE_PATH_PATTERN =
  /(?<![A-Za-z0-9._@-])(?:\.wikiwiz|packages|wiki|Scripts|apps|src|test|docs)\/[A-Za-z0-9._@+-][A-Za-z0-9._@+/-]*/gu;

/** Explicit Linear work-ref URIs (preserved verbatim, minus trailing punctuation). */
const LINEAR_URI_PATTERN = /linear:\/\/[A-Za-z0-9][A-Za-z0-9._/-]*/gu;

/** Bare Linear identifiers canonicalized to `linear://` URIs. */
const WORK_REF_TOKEN_PATTERN = /(?<![A-Za-z0-9])(?:P-WOS|P-WIZ|WOS|WIZ)-[0-9]+(?![0-9])/gu;

/** XML-ish frames injected by harnesses that must never masquerade as human prose. */
const INJECTED_FRAME_TAGS = [
  "system-reminder",
  "app-context",
  "INSTRUCTIONS",
  "user_instructions",
  "environment_context",
  "current_date",
  "ADDITIONAL_METADATA",
  "USER_SETTINGS_CHANGE",
  "USER_REQUEST",
  "command-name",
  "command-message",
  "command-args",
  "local-command-stdout",
  "local-command-caveat",
  "persona",
  "available_skills",
  "tool_use_error",
  "tool_result_error",
] as const;

/** Upper bound on deep string collection so one pathological tool argument cannot hang a scan. */
const MAX_COLLECTED_STRINGS = 2_000;

/* -------------------------------------------------------------------------------------------- */
/* Filesystem helpers                                                                            */
/* -------------------------------------------------------------------------------------------- */

/** Stats a path, returning `null` for `ENOENT` / `ENOTDIR` rather than throwing. */
export async function statOrNull(targetPath: string): Promise<Stats | null> {
  try {
    return await fs.stat(targetPath);
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw error;
  }
}

/** Lists directory entries, returning `[]` when the directory is absent or unreadable. */
export async function listDirectoryEntries(directory: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") {
      return [];
    }
    throw error;
  }
}

/** Reads a UTF-8 file, returning `null` for a missing or unreadable path. */
export async function readTextOrNull(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") {
      return null;
    }
    throw error;
  }
}

/** Parses JSONL text into object rows, silently dropping blank or malformed lines. */
export function parseJsonlText(text: string): JsonRecord[] {
  const rows: JsonRecord[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        rows.push(parsed as JsonRecord);
      }
    } catch {
      // A torn tail (crash mid-flush) or vendor debug line is skipped, never fatal.
    }
  }
  return rows;
}

/** Reads and parses a JSONL transcript, returning `[]` when the file is missing. */
export async function readJsonlFile(filePath: string): Promise<JsonRecord[]> {
  const text = await readTextOrNull(filePath);
  return text === null ? [] : parseJsonlText(text);
}

/** Resolves an injected `homeDir` or the process home directory. */
export function resolveHomeDir(homeDir: string | undefined): string {
  return homeDir !== undefined && homeDir.length > 0 ? homeDir : (process.env.HOME ?? "");
}

/* -------------------------------------------------------------------------------------------- */
/* Text normalization                                                                           */
/* -------------------------------------------------------------------------------------------- */

/** Escapes a literal string for safe use inside a `RegExp`. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Strips harness-injected instruction/metadata frames from raw message text.
 *
 * `<system-reminder>` blocks use the locked `stripSystemReminderBlocks` helper; the remaining tags
 * are vendor envelopes (`<USER_REQUEST>` is unwrapped, metadata frames dropped entirely) so a
 * transcript's "human turn" is the prose the person actually typed.
 */
export function stripHarnessFrames(rawText: string): string {
  if (!rawText || rawText.length === 0) {
    return "";
  }
  let text = stripSystemReminderBlocks(rawText);
  for (const tag of INJECTED_FRAME_TAGS) {
    const escaped = escapeRegExp(tag);
    const blockPattern = new RegExp(`<${escaped}(?:\\s[^>]*)?>[\\s\\S]*?</${escaped}>`, "giu");
    if (tag === "USER_REQUEST") {
      // Keep the request body; only the wrapper tags are machine framing.
      text = text.replace(new RegExp(`<${escaped}(?:\\s[^>]*)?>`, "giu"), " ");
      text = text.replace(new RegExp(`</${escaped}>`, "giu"), " ");
      continue;
    }
    text = text.replace(blockPattern, " ");
  }
  return text
    .replace(/[ \t]+\r?\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .replace(/[ \t]{2,}/gu, " ")
    .trim();
}

/** Collapses whitespace to a single line and truncates to `maxLength` characters. */
export function oneLine(text: string, maxLength: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return collapsed.length > maxLength ? `${collapsed.slice(0, Math.max(0, maxLength - 1))}…` : collapsed;
}

/** Extracts a human-readable title from the first meaningful line of a human turn. */
export function titleFromHumanText(text: string): string | null {
  const stripped = stripHarnessFrames(text);
  if (stripped.length === 0) {
    return null;
  }
  const firstLine = stripped
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine === undefined ? null : oneLine(firstLine, 90);
}

/** Compact excerpt used for tool-error / escalation evidence. */
export function trimExcerpt(text: string, maxLength = MAX_EXCERPT_CHARS): string {
  const collapsed = oneLine(text, maxLength);
  return collapsed;
}

/* -------------------------------------------------------------------------------------------- */
/* Path & work-ref extraction                                                                   */
/* -------------------------------------------------------------------------------------------- */

/** Normalizes an absolute path under `workspaceRoot` to a workspace-relative POSIX path. */
export function toWorkspaceRelativePath(raw: string, workspaceRoot: string): string | null {
  const candidate = raw.trim().replace(/^["']|["']$/gu, "");
  if (candidate.length === 0 || !path.isAbsolute(candidate)) {
    return null;
  }
  const root = path.resolve(workspaceRoot);
  const relative = path.relative(root, path.resolve(candidate));
  if (relative.length === 0 || relative.startsWith("..") || path.isAbsolute(relative)) {
    return null;
  }
  return relative.split(path.sep).join("/");
}

/** Collects every string inside a decoded JSON value (depth-capped, deterministic order). */
export function collectStrings(value: unknown, depth = 0, out: string[] = []): string[] {
  if (out.length >= MAX_COLLECTED_STRINGS || depth > 6) {
    return out;
  }
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, depth + 1, out);
    }
    return out;
  }
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) {
      collectStrings(item, depth + 1, out);
    }
  }
  return out;
}

/**
 * Extracts workspace-relative paths referenced in one text blob.
 *
 * Absolute paths are matched against `workspaceRoot` first (any vendor may emit them inside a
 * shell command or file argument); known workspace-relative prefixes are accepted afterwards.
 */
export function extractWorkspacePathsFromText(
  text: string,
  workspaceRoot: string,
  limit = MAX_REFERENCED_PATHS,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const root = path.resolve(workspaceRoot);
  if (root.length > 0) {
    // Character class excludes whitespace, quotes, backticks, and shell punctuation.
    const absolutePattern = new RegExp(
      escapeRegExp(root) + "/[^\\s\"'`;)\\]}]*",
      "gu",
    );
    for (const match of text.match(absolutePattern) ?? []) {
      const relative = toWorkspaceRelativePath(match.replace(/[.,;:]+$/u, ""), root);
      if (relative !== null && !seen.has(relative)) {
        seen.add(relative);
        found.push(relative);
      }
    }
  }
  for (const match of text.match(WORKSPACE_PATH_PATTERN) ?? []) {
    const normalized = match.replace(/[.,;:]+$/u, "");
    if (!seen.has(normalized)) {
      seen.add(normalized);
      found.push(normalized);
    }
  }
  return found.slice(0, limit);
}

/** Extracts absolute paths under the workspace from any number of nested tool-argument strings. */
export function extractTouchedPathsFromValues(
  values: readonly unknown[],
  workspaceRoot: string,
  limit = MAX_REFERENCED_PATHS,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    for (const text of collectStrings(value)) {
      for (const relative of extractWorkspacePathsFromText(text, workspaceRoot, limit)) {
        if (found.length >= limit) {
          return found;
        }
        if (!seen.has(relative)) {
          seen.add(relative);
          found.push(relative);
        }
      }
    }
  }
  return found;
}

/** Extracts canonicalized work-ref URIs (`linear://WOS-*`, `WOS-*`, `WIZ-*`). */
export function extractAdapterWorkRefs(text: string, limit = 8): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.match(LINEAR_URI_PATTERN) ?? []) {
    const uri = match.replace(/[.,;:]+$/u, "");
    if (!seen.has(uri)) {
      seen.add(uri);
      found.push(uri);
    }
  }
  for (const match of text.match(WORK_REF_TOKEN_PATTERN) ?? []) {
    const uri = `linear://${match}`;
    if (!seen.has(uri)) {
      seen.add(uri);
      found.push(uri);
    }
  }
  return found.slice(0, limit);
}

/** Returns all `[NEEDS FRONTIER]` snippets found in the supplied texts. */
export function extractEscalationExcerpts(texts: readonly string[]): string[] {
  const excerpts: string[] = [];
  for (const text of texts) {
    const index = text.indexOf(ESCALATION_MARKER);
    if (index < 0) {
      continue;
    }
    const start = Math.max(0, index - 80);
    const end = Math.min(text.length, index + ESCALATION_MARKER.length + 160);
    excerpts.push(trimExcerpt(text.slice(start, end)));
    if (excerpts.length >= MAX_EXCERPTS) {
      break;
    }
  }
  return excerpts;
}

/* -------------------------------------------------------------------------------------------- */
/* Canonical turn + slice assembly                                                              */
/* -------------------------------------------------------------------------------------------- */

/** Mutable canonical turn accepted from an adapter before slice assembly. */
export interface AdapterTurn {
  readonly seq: number;
  readonly timestampIso: string;
  readonly role: "human" | "assistant";
  readonly text: string;
  readonly toolCalls?: readonly string[];
  readonly touchedPaths?: readonly string[];
}

/** Inputs consumed by `buildIncrementalSlice`. */
export interface BuildSliceInput {
  readonly harnessId: TranscriptHarnessId;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly title: string | null;
  readonly afterSeq: number;
  readonly turns: readonly AdapterTurn[];
  /** Raw tool-error blobs collected while decoding the transcript. */
  readonly toolErrorTexts?: readonly string[];
  /** Extra text scanned for work-refs and escalations (tool names/args, title, etc.). */
  readonly extraTexts?: readonly string[];
  /**
   * Highest decoded sequence in the transcript, including rows that are not canonical turns
   * (Antigravity `GENERIC` tool output, DSH `tool/result`, Claude Code attachments). Without this
   * an incremental scan would keep re-reading rows that never became turns.
   */
  readonly decodedWatermarkSeq?: number | null;
}

function dedupeStrings(values: readonly string[], limit: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (value.length === 0 || seen.has(value)) {
      continue;
    }
    seen.add(value);
    out.push(value);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

/**
 * Converts decoded turns into the locked `IncrementalSessionSlice`.
 *
 * Only turns with `seq > afterSeq` are surfaced, `watermarkSeq` is the highest decoded sequence
 * (or `afterSeq` when nothing new arrived), and every retention cap matches the DSH source so
 * cross-harness distillation never floods the model context.
 */
export function buildIncrementalSlice(input: BuildSliceInput): IncrementalSessionSlice {
  const freshTurns = input.turns
    .filter((turn) => turn.seq > input.afterSeq)
    .sort((left, right) => left.seq - right.seq);

  let watermarkSeq = input.afterSeq;
  for (const turn of input.turns) {
    if (turn.seq > watermarkSeq) {
      watermarkSeq = turn.seq;
    }
  }
  if (
    input.decodedWatermarkSeq !== undefined &&
    input.decodedWatermarkSeq !== null &&
    input.decodedWatermarkSeq > watermarkSeq
  ) {
    watermarkSeq = input.decodedWatermarkSeq;
  }

  const humanTurns: DshHumanMessageExcerpt[] = [];
  for (const turn of freshTurns) {
    if (turn.role !== "human") {
      continue;
    }
    const text = stripHarnessFrames(turn.text);
    if (text.length === 0) {
      continue;
    }
    humanTurns.push({
      seq: turn.seq,
      timestampIso: turn.timestampIso,
      text: text.length > MAX_HUMAN_TURN_CHARS ? text.slice(0, MAX_HUMAN_TURN_CHARS) : text,
    });
    if (humanTurns.length >= MAX_HUMAN_TURNS) {
      break;
    }
  }

  const assistantConclusions: string[] = [];
  for (const turn of freshTurns) {
    if (turn.role !== "assistant") {
      continue;
    }
    const text = stripHarnessFrames(turn.text);
    if (text.length === 0) {
      continue;
    }
    assistantConclusions.push(
      text.length > MAX_ASSISTANT_CONCLUSION_CHARS
        ? text.slice(0, MAX_ASSISTANT_CONCLUSION_CHARS)
        : text,
    );
  }
  const retainedConclusions = assistantConclusions.slice(-MAX_ASSISTANT_CONCLUSIONS);

  const referencedPaths = dedupeStrings(
    freshTurns.flatMap((turn) => turn.touchedPaths ?? []),
    MAX_REFERENCED_PATHS,
  );
  const toolErrorExcerpts = dedupeStrings(
    (input.toolErrorTexts ?? []).map((text) => trimExcerpt(text)),
    MAX_EXCERPTS,
  );
  const allTexts = [
    ...freshTurns.map((turn) => turn.text),
    ...(input.toolErrorTexts ?? []),
    ...(input.extraTexts ?? []),
  ];
  const escalationExcerpts = extractEscalationExcerpts(allTexts);
  const referencedWorkRefs = dedupeStrings(
    allTexts.flatMap((text) => extractAdapterWorkRefs(text)),
    16,
  );

  return {
    harnessId: input.harnessId,
    sessionId: input.sessionId,
    workspaceRoot: input.workspaceRoot,
    title: input.title,
    watermarkSeq,
    turns: freshTurns.map(
      (turn): CanonicalSessionTurn => ({
        seq: turn.seq,
        timestampIso: turn.timestampIso,
        role: turn.role,
        text: stripHarnessFrames(turn.text),
        ...(turn.toolCalls !== undefined && turn.toolCalls.length > 0
          ? { toolCalls: [...turn.toolCalls] }
          : {}),
        ...(turn.touchedPaths !== undefined && turn.touchedPaths.length > 0
          ? { touchedPaths: [...turn.touchedPaths] }
          : {}),
      }),
    ),
    humanTurns,
    assistantConclusions: retainedConclusions,
    referencedPaths,
    toolErrorExcerpts,
    escalationExcerpts,
    referencedWorkRefs,
  };
}

/** Resolves an ISO-8601 milestone from a possibly-unparseable vendor timestamp. */
export function isoOr(value: unknown, fallbackIso: string): string {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

/** Reads a finite numeric sequence value, returning `null` when absent. */
export function numericValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }
  return null;
}

/** Reads a non-empty trimmed string, returning `null` when absent. */
export function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}
