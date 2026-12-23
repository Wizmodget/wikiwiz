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
  ToolTransitionOutcome,
  ToolTransitionReceipt,
  TranscriptHarnessId,
} from "../../contracts/index.js";
import {
  isToolTransitionOutcome,
  MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE,
  stripSystemReminderBlocks,
  TOOL_TRANSITION_EXCERPT_MAX_CHARS,
} from "../../contracts/index.js";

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
/* Deterministic `(fail -> fix -> pass)` Tool Transition Receipt Extractor (`WOS-205`)          */
/* -------------------------------------------------------------------------------------------- */

/** Normalized tool execution event consumed by {@link extractToolTransitionReceipts}. */
export interface ToolExecutionEvent {
  readonly seq: number;
  readonly toolName: string;
  /** Optional shell command string (e.g. `bash`, `run_command`, `local_shell_call`). */
  readonly command?: string;
  /** Optional workspace-relative target file path. */
  readonly targetPath?: string;
  readonly status: "fail" | "pass";
  readonly outputText: string;
  /** `true` when this event is a code edit/write tool call acting as the fix step. */
  readonly isEdit?: boolean;
  /** `true` for non-human / injected system frames (always ignored). */
  readonly isInjectedSystem?: boolean;
}

/** Options controlling {@link extractToolTransitionReceipts}. */
export interface ExtractToolTransitionReceiptsOptions {
  readonly harnessId: TranscriptHarnessId;
  readonly sessionId: string;
  /** Exclusive lower bound on recovery `seq` (`-1` keeps every completed transition). */
  readonly afterSeq?: number;
  /** Maximum receipts retained (defaults to `MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE = 24`). */
  readonly maxReceipts?: number;
}

const EDIT_TOOL_NAME_SET: ReadonlySet<string> = new Set([
  "edit",
  "edit_file",
  "write",
  "write_file",
  "str_replace_editor",
  "replace_file_content",
  "multi_replace_file_content",
  "apply_patch",
  "notebook_edit",
  "multiedit",
  "create_file",
  "delete_file",
]);

const BARE_SHELL_TYPO_PATTERN =
  /(?:\bcommand not found\b|\bis not recognized as an internal or external command\b|:\s*not found\s*$|\bsyntax error near unexpected token\b)/iu;

const REAL_ERROR_SIGNAL_PATTERN =
  /(?:Cannot find module|ERR_[A-Z_]+|SQLITE_[A-Z_]+|\bTS\d{4}\b|\b(?:Type|Reference|Syntax|Range|Assertion|SQLite)Error\b|\bENOENT\b|\bEACCES\b|\bEADDRINUSE\b|\bECONNREFUSED\b|\bFAIL\b|\bnot ok\b|\bexception\b|\bfailed\b|\berror\b|Command exited with code [1-9]|exit_code"?\s*:\s*[1-9])/iu;

const HIGH_SIGNAL_ERROR_LINE_PATTERN =
  /(?:Cannot find module|ERR_[A-Z_]+|SQLITE_[A-Z_]+|\bTS\d{4}\b|\b(?:Type|Reference|Syntax|Range|Assertion|SQLite)Error\b|\bENOENT\b|\bEACCES\b|\bFAIL\b|not ok\b|AssertionError|Command exited with code [1-9]|exit_code"?\s*:\s*[1-9]|\berror\b[:\s])/iu;

const BARE_GENERIC_FAILURE_SET: ReadonlySet<string> = new Set([
  "",
  "error",
  "failed",
  "tool failed",
  "tool call failed",
  "command failed",
  "lint failed",
  "eslint failed",
]);

const MAX_PENDING_FAILURES = 16;
const MAX_TRANSITION_SEQ_WINDOW = 40;

/** Returns `true` when `toolName` denotes a file-edit/write tool. */
export function isEditToolName(toolName: string): boolean {
  return EDIT_TOOL_NAME_SET.has(toolName.trim().toLowerCase());
}

/** Extracts a concise command string from a decoded tool-argument object or JSON string. */
export function extractCommandFromToolArgs(args: unknown): string | undefined {
  if (typeof args === "string") {
    const trimmed = args.trim();
    if (trimmed.startsWith("{")) {
      try {
        return extractCommandFromToolArgs(JSON.parse(trimmed));
      } catch {
        return undefined;
      }
    }
    return trimmed.length > 0 ? oneLine(trimmed, 160) : undefined;
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return undefined;
  }
  const rec = args as JsonRecord;
  const candidate =
    stringValue(rec["command"]) ??
    stringValue(rec["CommandLine"]) ??
    stringValue(rec["cmd"]);
  if (candidate !== null) {
    return oneLine(candidate, 160);
  }
  const cmdArray = rec["cmd"];
  if (Array.isArray(cmdArray)) {
    const parts = cmdArray.filter((item): item is string => typeof item === "string");
    if (parts.length > 0) {
      return oneLine(parts.join(" "), 160);
    }
  }
  return undefined;
}

/**
 * Normalizes a command/tool invocation to a deterministic family key so `(fail -> fix -> pass)`
 * pairs retries of the same command or test suite cleanly.
 */
function deriveCommandFamily(toolName: string, command: string | undefined): string {
  const normalizedTool = toolName.trim().toLowerCase();
  if (command !== undefined && command.trim().length > 0) {
    const tokens = command
      .trim()
      .split(/\s+/u)
      .filter((tok) => tok.length > 0 && !/^[A-Z_][A-Z0-9_]*=/u.test(tok));
    if (tokens.length > 0) {
      const first = (tokens[0] ?? "").split("/").pop()?.toLowerCase() ?? "";
      const second = (tokens[1] ?? "").toLowerCase();
      if (first === "pnpm" || first === "npm" || first === "yarn" || first === "bun") {
        if (tokens.some((tok) => tok === "test" || tok === "vitest" || tok === "jest")) {
          return `${first}:test`;
        }
        if (tokens.some((tok) => tok === "build" || tok === "compile" || tok === "typecheck")) {
          return `${first}:build`;
        }
        if (tokens.some((tok) => tok === "lint" || tok === "eslint")) {
          return `${first}:lint`;
        }
        return second.length > 0 ? `${first}:${second}` : first;
      }
      if (first === "node" && tokens.some((tok) => tok === "--test")) {
        return "node:test";
      }
      if (first === "npx" && second.length > 0) {
        return `npx:${second}`;
      }
      if (first === "tsc" || first === "pytest" || first === "cargo" || first === "go" || first === "git") {
        return second.length > 0 && !second.startsWith("-") ? `${first}:${second}` : first;
      }
      return first;
    }
  }
  return normalizedTool;
}

/** Selects the highest-signal error lines from potentially huge raw stdout/stderr dumps. */
function compactToolErrorExcerpt(rawText: string): string {
  const stripped = stripHarnessFrames(rawText);
  const lines = stripped
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return "";
  }
  const signalLines = lines.filter((line) => HIGH_SIGNAL_ERROR_LINE_PATTERN.test(line));
  const selected = signalLines.length > 0 ? signalLines.slice(0, 4).join(" | ") : lines.slice(0, 3).join(" | ");
  return oneLine(selected, TOOL_TRANSITION_EXCERPT_MAX_CHARS);
}

/** Returns `true` when a failed tool output is low-signal typo/retry noise that should be dropped. */
function isNoisyToolFailure(event: ToolExecutionEvent, errorExcerpt: string): boolean {
  if (event.isInjectedSystem === true) {
    return true;
  }
  const normalized = errorExcerpt.trim().toLowerCase();
  if (BARE_GENERIC_FAILURE_SET.has(normalized)) {
    return true;
  }
  // Drop bare shell command-not-found / quoting typos unless backed by a real runtime/module error.
  if (
    BARE_SHELL_TYPO_PATTERN.test(errorExcerpt) &&
    !/Cannot find module|ERR_MODULE_NOT_FOUND|\bTS\d{4}\b|\b(?:Type|Reference|Syntax|Assertion)Error\b/iu.test(
      errorExcerpt,
    )
  ) {
    return true;
  }
  // Drop bare lint retries without any rule, file, or error detail.
  if (/^(?:lint|eslint|prettier|stylelint)\s+failed\.?$/iu.test(normalized)) {
    return true;
  }
  // Require either a concrete error signal or a targetPath with meaningful text.
  if (!REAL_ERROR_SIGNAL_PATTERN.test(errorExcerpt) && !(event.targetPath && errorExcerpt.length >= 24)) {
    return true;
  }
  return false;
}

interface PendingToolFailure {
  readonly seq: number;
  readonly commandOrTool: string;
  readonly family: string;
  readonly targetPath?: string;
  readonly errorExcerpt: string;
  readonly isEditFailure: boolean;
  sawEdit: boolean;
  editPath?: string;
}

/**
 * Extracts bounded, high-signal `(fail -> fix -> pass)` {@link ToolTransitionReceipt} records
 * from a harness-normalized sequence of {@link ToolExecutionEvent}s (`WOS-205`).
 *
 * Strictly ignores noisy one-off shell typos, bare lint retries without error context, injected
 * system frames, and huge raw stdout dumps.
 */
export function extractToolTransitionReceipts(
  events: readonly ToolExecutionEvent[],
  options: ExtractToolTransitionReceiptsOptions,
): ToolTransitionReceipt[] {
  const afterSeq = options.afterSeq ?? -1;
  const maxReceipts = Math.max(
    0,
    Math.min(
      MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE,
      Math.trunc(options.maxReceipts ?? MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE),
    ),
  );
  if (maxReceipts === 0 || events.length === 0) {
    return [];
  }

  const ordered = [...events]
    .filter((event) => !event.isInjectedSystem && Number.isFinite(event.seq))
    .sort((left, right) => left.seq - right.seq);

  const pending: PendingToolFailure[] = [];
  const receipts: ToolTransitionReceipt[] = [];
  const seenKeys = new Set<string>();

  for (const event of ordered) {
    const isEdit = event.isEdit === true || isEditToolName(event.toolName);
    const family = deriveCommandFamily(event.toolName, event.command);
    const commandOrTool = oneLine(
      event.command !== undefined && event.command.trim().length > 0
        ? event.command
        : event.toolName,
      120,
    );

    if (event.status === "fail") {
      const errorExcerpt = compactToolErrorExcerpt(event.outputText);
      if (isNoisyToolFailure(event, errorExcerpt)) {
        continue;
      }
      pending.push({
        seq: Math.trunc(event.seq),
        commandOrTool,
        family,
        ...(event.targetPath !== undefined && event.targetPath.length > 0
          ? { targetPath: event.targetPath }
          : {}),
        errorExcerpt,
        isEditFailure: isEdit,
        sawEdit: false,
      });
      if (pending.length > MAX_PENDING_FAILURES) {
        pending.shift();
      }
      continue;
    }

    // `pass` event: check whether an edit directly resolves a prior failed edit on the same target.
    if (isEdit) {
      let matchedEditIndex = -1;
      for (let i = pending.length - 1; i >= 0; i -= 1) {
        const candidate = pending[i]!;
        if (Math.trunc(event.seq) - candidate.seq > MAX_TRANSITION_SEQ_WINDOW) {
          continue;
        }
        if (
          candidate.isEditFailure &&
          candidate.targetPath !== undefined &&
          event.targetPath !== undefined &&
          candidate.targetPath === event.targetPath
        ) {
          matchedEditIndex = i;
          break;
        }
      }
      if (matchedEditIndex >= 0) {
        const matched = pending.splice(matchedEditIndex, 1)[0]!;
        const recoverySeq = Math.trunc(event.seq);
        if (recoverySeq > afterSeq) {
          const targetPath = matched.targetPath ?? event.targetPath;
          const recoveryExcerpt = oneLine(
            `Resolved via ${commandOrTool}${targetPath ? ` on ${targetPath}` : ""}`,
            TOOL_TRANSITION_EXCERPT_MAX_CHARS,
          );
          const dedupeKey = `${matched.commandOrTool}|${matched.errorExcerpt.slice(0, 80)}|${targetPath ?? ""}`;
          if (!seenKeys.has(dedupeKey)) {
            seenKeys.add(dedupeKey);
            const outcome: ToolTransitionOutcome = "resolved";
            receipts.push({
              commandOrTool: matched.commandOrTool,
              errorExcerpt: matched.errorExcerpt,
              recoveryExcerpt,
              outcome,
              seq: recoverySeq,
              ...(targetPath !== undefined ? { targetPath } : {}),
              provenanceUri: `${options.harnessId}://session/${options.sessionId}#seq=${recoverySeq}`,
            });
          }
        }
      } else {
        // Otherwise mark open failures as having seen an edit fix attempt.
        for (const candidate of pending) {
          if (Math.trunc(event.seq) - candidate.seq <= MAX_TRANSITION_SEQ_WINDOW) {
            candidate.sawEdit = true;
            if (event.targetPath !== undefined && event.targetPath.length > 0) {
              candidate.editPath = event.targetPath;
            }
          }
        }
      }
      continue;
    }

    // Non-edit `pass` event: match the most recent compatible open failure.
    let matchedIndex = -1;
    let outcome: ToolTransitionOutcome = "resolved";
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      const candidate = pending[i]!;
      const distance = Math.trunc(event.seq) - candidate.seq;
      if (distance < 0 || distance > MAX_TRANSITION_SEQ_WINDOW) {
        continue;
      }
      const sameTarget =
        candidate.targetPath !== undefined &&
        event.targetPath !== undefined &&
        candidate.targetPath === event.targetPath;
      const sameFamily = candidate.family.length > 0 && candidate.family === family;
      if (sameTarget || sameFamily) {
        matchedIndex = i;
        outcome = "resolved";
        break;
      }
      if (candidate.sawEdit && !candidate.isEditFailure) {
        matchedIndex = i;
        outcome = "mitigated";
        break;
      }
    }

    if (matchedIndex < 0) {
      continue;
    }

    const matched = pending.splice(matchedIndex, 1)[0]!;
    const recoverySeq = Math.trunc(event.seq);
    if (recoverySeq <= afterSeq || !isToolTransitionOutcome(outcome)) {
      continue;
    }
    const targetPath = matched.editPath ?? matched.targetPath ?? event.targetPath;
    const rawRecovery = matched.editPath
      ? `Edited ${matched.editPath}, then ${commandOrTool} passed`
      : matched.sawEdit
        ? `Applied fix edit, then ${commandOrTool} passed`
        : `${commandOrTool} passed`;
    const recoveryExcerpt = oneLine(rawRecovery, TOOL_TRANSITION_EXCERPT_MAX_CHARS);
    const dedupeKey = `${matched.commandOrTool}|${matched.errorExcerpt.slice(0, 80)}|${targetPath ?? ""}`;
    if (seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);
    receipts.push({
      commandOrTool: matched.commandOrTool,
      errorExcerpt: matched.errorExcerpt,
      recoveryExcerpt,
      outcome,
      seq: recoverySeq,
      ...(targetPath !== undefined ? { targetPath } : {}),
      provenanceUri: `${options.harnessId}://session/${options.sessionId}#seq=${recoverySeq}`,
    });
  }

  return receipts.slice(-maxReceipts);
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
  /** Compact `(fail -> fix -> pass)` transition receipts extracted from tool execution events (`WOS-205`). */
  readonly toolTransitionReceipts?: readonly ToolTransitionReceipt[];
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

  const toolTransitionReceipts = (input.toolTransitionReceipts ?? []).slice(
    -MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE,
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
    ...(toolTransitionReceipts.length > 0 ? { toolTransitionReceipts } : {}),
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
