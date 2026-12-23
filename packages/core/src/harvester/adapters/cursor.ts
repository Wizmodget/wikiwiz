/**
 * Cursor transcript adapter (`D015`, `D016`, `WOS-113`).
 *
 * Cursor writes agent transcripts per workspace under
 * `~/.cursor/projects/<project-slug>/agent-transcripts/` as either `<sessionId>.jsonl` (or
 * `<sessionId>.json`) or one-level `<sessionId>/<sessionId>.jsonl` files. Discovery is strictly
 * bounded to the exact project-slug directory for `options.workspaceRoot` (at most two slug
 * spellings, never walking sibling projects or `subagents/`), keeping on-demand Sweeps O(1)
 * (`on-demand-sweep-latency-is-gated-by-per-harness-disc`) and strictly offline (`D014`).
 */

import * as path from "node:path";

import type {
  DiscoveredSessionArtifact,
  IncrementalSessionSlice,
  SessionDiscoveryOptions,
  SessionTranscriptAdapter,
  TranscriptHarnessId,
} from "../../contracts/index.js";
import type { AdapterTurn, JsonRecord, ToolExecutionEvent } from "./common.js";
import {
  buildIncrementalSlice,
  extractCommandFromToolArgs,
  extractToolTransitionReceipts,
  extractTouchedPathsFromValues,
  isEditToolName,
  isoOr,
  listDirectoryEntries,
  readJsonlFile,
  readTextOrNull,
  resolveHomeDir,
  statOrNull,
  stringValue,
  titleFromHumanText,
  trimExcerpt,
} from "./common.js";
import { cwdMatchesWorkspace, encodeClaudeProjectKey } from "./claude-code.js";

function projectsRoot(homeDir: string | undefined): string {
  if (homeDir !== undefined && homeDir.trim().length > 0) {
    return path.join(path.resolve(homeDir), ".cursor", "projects");
  }
  const cursorConfigDir = process.env["CURSOR_CONFIG_DIR"];
  if (typeof cursorConfigDir === "string" && cursorConfigDir.trim().length > 0) {
    return path.join(path.resolve(cursorConfigDir.trim()), "projects");
  }
  return path.join(resolveHomeDir(undefined), ".cursor", "projects");
}

/**
 * Cursor's `~/.cursor/projects/<slug>` directory encoding: leading path separators are stripped
 * and every character outside `[A-Za-z0-9]` becomes `-` (e.g. `/Users/alice/repo` -> `Users-alice-repo`).
 *
 * Bounding discovery to this exact slug (plus the leading-hyphen fallback) guarantees O(1)
 * workspace-scoped discovery with zero cross-project traversal.
 */
export function encodeCursorProjectKey(workspacePath: string): string {
  return path
    .resolve(workspacePath)
    .replace(/^[\\/]+/u, "")
    .replace(/[^A-Za-z0-9]/gu, "-");
}

function candidateProjectKeys(workspaceRoot: string): readonly string[] {
  const primary = encodeCursorProjectKey(workspaceRoot);
  const leadingHyphen = encodeClaudeProjectKey(workspaceRoot);
  return primary === leadingHyphen ? [primary] : [primary, leadingHyphen];
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    const error = new Error("cursor transcript scan aborted");
    error.name = "AbortError";
    throw error;
  }
}

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

/** Unwraps Cursor's `<user_query>...</user_query>` envelope while preserving human prose. */
function unwrapCursorUserQuery(text: string): string {
  return text.replace(/<\/?user_query(?:\s[^>]*)?>/giu, " ");
}

function extractBlocksFromContent(content: unknown): readonly JsonRecord[] {
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  if (!Array.isArray(content)) {
    return [];
  }
  const blocks: JsonRecord[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      blocks.push({ type: "text", text: item });
      continue;
    }
    const record = asRecord(item);
    if (record !== null) {
      blocks.push(record);
    }
  }
  return blocks;
}

function extractRowText(blocks: readonly JsonRecord[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    const blockType = stringValue(block["type"]);
    if (blockType === "thinking" || blockType === "tool_use" || blockType === "tool_result") {
      continue;
    }
    if (typeof block["text"] === "string") {
      parts.push(block["text"]);
    } else if (typeof block["output_text"] === "string") {
      parts.push(block["output_text"]);
    } else if (typeof block["input_text"] === "string") {
      parts.push(block["input_text"]);
    }
  }
  return parts.join("\n");
}

function extractCursorCwd(rows: readonly JsonRecord[]): string | null {
  for (const row of rows) {
    const direct =
      stringValue(row["cwd"]) ??
      stringValue(row["workspaceRoot"]) ??
      stringValue(row["workspace_root"]);
    if (direct !== null) {
      return direct;
    }
    const roots = row["workspace_roots"] ?? row["workspaceRoots"];
    if (Array.isArray(roots)) {
      for (const entry of roots) {
        const root = stringValue(entry);
        if (root !== null) {
          return root;
        }
      }
    }
  }
  return null;
}

function extractCursorSessionId(rows: readonly JsonRecord[], fallback: string): string {
  for (const row of rows) {
    const id =
      stringValue(row["sessionId"]) ??
      stringValue(row["session_id"]) ??
      stringValue(row["conversationId"]) ??
      stringValue(row["conversation_id"]);
    if (id !== null) {
      return id;
    }
  }
  return fallback;
}

/** Reads either a JSONL or JSON Cursor transcript into object rows (malformed inputs return `[]`). */
async function readCursorTranscriptRows(filePath: string): Promise<readonly JsonRecord[]> {
  if (filePath.endsWith(".jsonl")) {
    return readJsonlFile(filePath);
  }
  const text = await readTextOrNull(filePath);
  if (text === null || text.trim().length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is JsonRecord => asRecord(item) !== null);
    }
    const root = asRecord(parsed);
    if (root === null) {
      return [];
    }
    for (const key of ["messages", "turns", "events", "conversation"] as const) {
      const candidate = root[key];
      if (Array.isArray(candidate)) {
        return candidate.filter((item): item is JsonRecord => asRecord(item) !== null);
      }
    }
    return [root];
  } catch {
    return [];
  }
}

export interface DecodedCursorTranscript {
  readonly turns: AdapterTurn[];
  readonly title: string | null;
  readonly toolErrorTexts: string[];
  readonly toolExecutionEvents: ToolExecutionEvent[];
}

/** Decodes Cursor transcript rows into canonical turns (`seq` = row index). */
export function decodeCursorRows(
  rows: readonly JsonRecord[],
  workspaceRoot: string,
  fallbackIso = new Date(0).toISOString(),
): DecodedCursorTranscript {
  const turns: AdapterTurn[] = [];
  const toolErrorTexts: string[] = [];
  const toolExecutionEvents: ToolExecutionEvent[] = [];
  const toolUseById = new Map<
    string,
    { readonly toolName: string; readonly command?: string; readonly targetPath?: string }
  >();
  let title: string | null = null;

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined || row["isSidechain"] === true || row["isSubagent"] === true) {
      continue;
    }

    const message = asRecord(row["message"]);
    const rawRole =
      stringValue(row["role"]) ??
      stringValue(message?.["role"]) ??
      stringValue(row["type"]);
    if (rawRole !== "user" && rawRole !== "assistant" && rawRole !== "human") {
      continue;
    }

    const timestampIso = isoOr(
      row["timestamp"] ?? row["createdAt"] ?? row["created_at"] ?? message?.["timestamp"],
      fallbackIso,
    );
    const contentSource = message !== null && "content" in message ? message["content"] : row["content"];
    const blocks = extractBlocksFromContent(contentSource);

    const toolUseBlocks = blocks.filter((block) => block["type"] === "tool_use");
    const toolResultBlocks = blocks.filter((block) => block["type"] === "tool_result");
    for (const block of toolUseBlocks) {
      const id = stringValue(block["id"]);
      const toolName = stringValue(block["name"]);
      if (id !== null && toolName !== null) {
        const input = block["input"];
        const command = extractCommandFromToolArgs(input);
        const touched = extractTouchedPathsFromValues([input], workspaceRoot, 1);
        toolUseById.set(id, {
          toolName,
          ...(command !== undefined ? { command } : {}),
          ...(touched[0] !== undefined ? { targetPath: touched[0] } : {}),
        });
      }
    }
    for (const block of toolResultBlocks) {
      const isError = block["is_error"] === true || block["status"] === "error";
      const errorText =
        typeof block["content"] === "string"
          ? block["content"]
          : typeof block["error"] === "string"
            ? block["error"]
            : "";
      if (isError && errorText.trim().length > 0) {
        toolErrorTexts.push(trimExcerpt(errorText));
      }
      const useId = stringValue(block["tool_use_id"]);
      const useMeta = useId !== null ? toolUseById.get(useId) : undefined;
      const toolName = useMeta?.toolName ?? "tool";
      toolExecutionEvents.push({
        seq: index,
        toolName,
        ...(useMeta?.command !== undefined ? { command: useMeta.command } : {}),
        ...(useMeta?.targetPath !== undefined ? { targetPath: useMeta.targetPath } : {}),
        status: isError ? "fail" : "pass",
        outputText: errorText,
        ...(isEditToolName(toolName) ? { isEdit: true } : {}),
      });
    }

    const rowToolCallsRaw = Array.isArray(row["tool_calls"])
      ? row["tool_calls"]
      : Array.isArray(message?.["tool_calls"])
        ? (message["tool_calls"] as unknown[])
        : [];
    const rowToolCallRecords = rowToolCallsRaw
      .map((entry) => asRecord(entry))
      .filter((entry): entry is JsonRecord => entry !== null);

    if ((rawRole === "user" || rawRole === "human") && toolResultBlocks.length === 0) {
      const rawText = unwrapCursorUserQuery(extractRowText(blocks));
      if (rawText.trim().length === 0) {
        continue;
      }
      title = title ?? titleFromHumanText(rawText);
      turns.push({
        seq: index,
        timestampIso,
        role: "human",
        text: rawText,
        touchedPaths: extractTouchedPathsFromValues([blocks, rawText], workspaceRoot),
      });
      continue;
    }

    if (rawRole === "assistant") {
      const rawText = extractRowText(blocks);
      const blockToolNames = toolUseBlocks
        .map((block) => stringValue(block["name"]))
        .filter((name): name is string => name !== null);
      const rowToolNames = rowToolCallRecords
        .map((entry) => {
          const fn = asRecord(entry["function"]);
          return stringValue(entry["name"]) ?? stringValue(fn?.["name"]);
        })
        .filter((name): name is string => name !== null);
      const names = [...new Set([...blockToolNames, ...rowToolNames])];
      if (rawText.trim().length === 0 && names.length === 0) {
        continue;
      }
      turns.push({
        seq: index,
        timestampIso,
        role: "assistant",
        text: rawText,
        ...(names.length > 0 ? { toolCalls: names } : {}),
        touchedPaths: extractTouchedPathsFromValues(
          [
            rawText,
            ...toolUseBlocks.map((block) => block["input"]),
            ...rowToolCallRecords.map((entry) => entry["args"] ?? entry["arguments"] ?? entry["function"]),
          ],
          workspaceRoot,
        ),
      });
    }
  }

  return { turns, title, toolErrorTexts, toolExecutionEvents };
}

interface CandidateTranscriptFile {
  readonly filePath: string;
  readonly fallbackSessionId: string;
}

/**
 * Lists candidate transcript files inside one workspace's `agent-transcripts/` directory.
 *
 * Bounded to direct `.jsonl`/`.json` files and one-level `<sessionId>/*.jsonl` files; never
 * descends into `subagents/` or arbitrary nested directories.
 */
async function listBoundedCursorTranscriptFiles(
  transcriptsDir: string,
): Promise<readonly CandidateTranscriptFile[]> {
  const entries = await listDirectoryEntries(transcriptsDir);
  const candidates: CandidateTranscriptFile[] = [];

  for (const entry of entries) {
    if (entry.isFile() && (entry.name.endsWith(".jsonl") || entry.name.endsWith(".json"))) {
      candidates.push({
        filePath: path.join(transcriptsDir, entry.name),
        fallbackSessionId: entry.name.replace(/\.jsonl?$/u, ""),
      });
      continue;
    }
    if (entry.isDirectory() && entry.name !== "subagents") {
      const sessionDir = path.join(transcriptsDir, entry.name);
      const nestedEntries = await listDirectoryEntries(sessionDir);
      for (const nested of nestedEntries) {
        if (nested.isFile() && (nested.name.endsWith(".jsonl") || nested.name.endsWith(".json"))) {
          candidates.push({
            filePath: path.join(sessionDir, nested.name),
            fallbackSessionId: entry.name,
          });
        }
      }
    }
  }
  return candidates;
}

/** Locked-contract adapter over `~/.cursor/projects/<slug>/agent-transcripts/` sessions. */
export class CursorTranscriptAdapter implements SessionTranscriptAdapter {
  readonly harnessId: TranscriptHarnessId = "cursor";

  async discoverSessions(
    options: SessionDiscoveryOptions,
  ): Promise<readonly DiscoveredSessionArtifact[]> {
    throwIfAborted(options.signal);
    const root = projectsRoot(options.homeDir);
    const keys = new Set(candidateProjectKeys(options.workspaceRoot));
    const projectDirs = (await listDirectoryEntries(root)).filter(
      (entry) => entry.isDirectory() && keys.has(entry.name),
    );
    const sinceMtimeMs = options.sinceMtimeMs ?? null;
    const sinceMs =
      options.sinceIso === undefined || options.sinceIso === null ? null : Date.parse(options.sinceIso);
    const untilMs = options.untilIso === undefined ? null : Date.parse(options.untilIso);
    const limit = options.limit ?? 50;
    const discovered: DiscoveredSessionArtifact[] = [];
    const seenSessionIds = new Set<string>();

    for (const projectEntry of projectDirs) {
      throwIfAborted(options.signal);
      const transcriptsDir = path.join(root, projectEntry.name, "agent-transcripts");
      const candidates = await listBoundedCursorTranscriptFiles(transcriptsDir);
      for (const candidate of candidates) {
        throwIfAborted(options.signal);
        const artifactStat = await statOrNull(candidate.filePath);
        if (artifactStat === null) {
          continue;
        }
        if (sinceMtimeMs !== null && artifactStat.mtimeMs <= sinceMtimeMs) {
          continue;
        }
        const rows = await readCursorTranscriptRows(candidate.filePath);
        if (rows.length === 0) {
          continue;
        }
        const cwd = extractCursorCwd(rows);
        if (cwd !== null && !cwdMatchesWorkspace(cwd, options.workspaceRoot)) {
          continue;
        }
        const sessionId = extractCursorSessionId(rows, candidate.fallbackSessionId);
        if (options.sessionId !== undefined && options.sessionId !== sessionId) {
          continue;
        }
        if (seenSessionIds.has(sessionId)) {
          continue;
        }

        const timestamps = rows
          .map((row) => {
            const raw = row["timestamp"] ?? row["createdAt"] ?? row["created_at"];
            return typeof raw === "string" ? Date.parse(raw) : Number.NaN;
          })
          .filter((value) => Number.isFinite(value));
        const createdAtMs = timestamps.length > 0 ? Math.min(...timestamps) : artifactStat.birthtimeMs;
        const lastEventMs = timestamps.length > 0 ? Math.max(...timestamps) : artifactStat.mtimeMs;
        if (sinceMs !== null && Number.isFinite(sinceMs) && lastEventMs < sinceMs) {
          continue;
        }
        if (untilMs !== null && Number.isFinite(untilMs) && createdAtMs > untilMs) {
          continue;
        }

        const decoded = decodeCursorRows(
          rows,
          options.workspaceRoot,
          new Date(artifactStat.mtimeMs).toISOString(),
        );
        seenSessionIds.add(sessionId);
        discovered.push({
          harnessId: this.harnessId,
          sessionId,
          artifactPath: candidate.filePath,
          workspaceRoot: options.workspaceRoot,
          title: decoded.title,
          mtimeMs: artifactStat.mtimeMs,
          createdAtIso: new Date(createdAtMs).toISOString(),
          lastEventAtIso: new Date(lastEventMs).toISOString(),
        });
      }
    }

    return discovered
      .sort((left, right) =>
        left.mtimeMs === right.mtimeMs
          ? left.sessionId.localeCompare(right.sessionId)
          : right.mtimeMs - left.mtimeMs,
      )
      .slice(0, Math.max(0, limit));
  }

  async readIncrementalSlice(
    artifact: DiscoveredSessionArtifact,
    afterSeq: number,
    signal?: AbortSignal,
  ): Promise<IncrementalSessionSlice> {
    throwIfAborted(signal);
    const rows = await readCursorTranscriptRows(artifact.artifactPath);
    const decoded = decodeCursorRows(rows, artifact.workspaceRoot, artifact.lastEventAtIso);
    const toolTransitionReceipts = extractToolTransitionReceipts(decoded.toolExecutionEvents, {
      harnessId: this.harnessId,
      sessionId: artifact.sessionId,
      afterSeq,
    });
    return buildIncrementalSlice({
      harnessId: this.harnessId,
      sessionId: artifact.sessionId,
      workspaceRoot: artifact.workspaceRoot,
      title: artifact.title ?? decoded.title,
      afterSeq,
      turns: decoded.turns,
      toolErrorTexts: decoded.toolErrorTexts,
      decodedWatermarkSeq: rows.length - 1,
      toolTransitionReceipts,
    });
  }
}
