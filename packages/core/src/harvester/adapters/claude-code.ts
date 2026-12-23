/**
 * Claude Code transcript adapter (`D015`, `WOS-99`).
 *
 * Claude Code writes one JSONL transcript per conversation under
 * `~/.claude/projects/<project-key>/<sessionId>.jsonl`. Rows are typed envelopes whose
 * `message.content` is either a plain string or an array of `text` / `tool_use` / `tool_result`
 * blocks. Subagent sidechains (`isSidechain: true`) are excluded so only the human-facing
 * conversation is distilled.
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
  trimExcerpt,
  extractTouchedPathsFromValues,
  isEditToolName,
  isoOr,
  listDirectoryEntries,
  readJsonlFile,
  resolveHomeDir,
  statOrNull,
  stringValue,
  titleFromHumanText,
} from "./common.js";

function projectsRoot(homeDir: string | undefined): string {
  return path.join(resolveHomeDir(homeDir), ".claude", "projects");
}

/**
 * Exact replica of Claude Code's `~/.claude/projects/<key>` directory encoding: every character
 * outside `[A-Za-z0-9]` becomes `-` (verified against 88 real project directories).
 *
 * Restricting discovery to the one directory for this workspace keeps an on-demand Sweep O(1)
 * instead of parsing every historic project transcript; the per-file `cwd` check still guards
 * against a stale/renamed directory.
 */
export function encodeClaudeProjectKey(workspacePath: string): string {
  return path.resolve(workspacePath).replace(/[^A-Za-z0-9]/gu, "-");
}

/** Returns `true` when `cwd` is the workspace root or a directory inside it. */
export function cwdMatchesWorkspace(cwd: string, workspaceRoot: string): boolean {
  const relative = path.relative(path.resolve(workspaceRoot), path.resolve(cwd));
  return relative.length === 0 || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function messageOf(row: JsonRecord): JsonRecord | null {
  const message = row["message"];
  return typeof message === "object" && message !== null && !Array.isArray(message)
    ? (message as JsonRecord)
    : null;
}

function contentBlocks(message: JsonRecord): readonly JsonRecord[] {
  const content = message["content"];
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  if (!Array.isArray(content)) {
    return [];
  }
  return content.filter(
    (block): block is JsonRecord =>
      typeof block === "object" && block !== null && !Array.isArray(block),
  );
}

/** Locates the working directory recorded on a transcript row (`cwd`). */
export function transcriptCwd(rows: readonly JsonRecord[]): string | null {
  for (const row of rows) {
    const cwd = stringValue(row["cwd"]);
    if (cwd !== null) {
      return cwd;
    }
  }
  return null;
}

interface DecodedClaudeCode {
  readonly turns: AdapterTurn[];
  readonly title: string | null;
  readonly toolErrorTexts: string[];
  readonly toolExecutionEvents: ToolExecutionEvent[];
}

/** Decodes Claude Code rows into canonical turns (`seq` = JSONL line index). */
export function decodeClaudeCodeRows(
  rows: readonly JsonRecord[],
  workspaceRoot: string,
): DecodedClaudeCode {
  const turns: AdapterTurn[] = [];
  const toolErrorTexts: string[] = [];
  const toolExecutionEvents: ToolExecutionEvent[] = [];
  const toolUseById = new Map<
    string,
    { readonly toolName: string; readonly command?: string; readonly targetPath?: string }
  >();
  let title: string | null = null;
  const fallbackIso = new Date(0).toISOString();

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined || row["isSidechain"] === true) {
      continue;
    }
    const rowType = stringValue(row["type"]);
    if (rowType !== "user" && rowType !== "assistant") {
      continue;
    }
    const message = messageOf(row);
    if (message === null) {
      continue;
    }
    const role = stringValue(message["role"]);
    const timestampIso = isoOr(row["timestamp"], fallbackIso);
    const blocks = contentBlocks(message);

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
      const useId = stringValue(block["tool_use_id"]);
      const useMeta = useId !== null ? toolUseById.get(useId) : undefined;
      const toolName = useMeta?.toolName ?? "tool";
      const resultText =
        typeof block["content"] === "string"
          ? block["content"]
          : Array.isArray(block["content"])
            ? (block["content"] as readonly unknown[])
                .map((part) =>
                  typeof part === "object" && part !== null && typeof (part as JsonRecord)["text"] === "string"
                    ? ((part as JsonRecord)["text"] as string)
                    : "",
                )
                .filter((line) => line.length > 0)
                .join("\n")
            : "";
      const isError = block["is_error"] === true;
      if (isError && resultText.length > 0) {
        toolErrorTexts.push(trimExcerpt(resultText));
      }
      toolExecutionEvents.push({
        seq: index,
        toolName,
        ...(useMeta?.command !== undefined ? { command: useMeta.command } : {}),
        ...(useMeta?.targetPath !== undefined ? { targetPath: useMeta.targetPath } : {}),
        status: isError ? "fail" : "pass",
        outputText: resultText,
        ...(isEditToolName(toolName) ? { isEdit: true } : {}),
      });
    }

    if (role === "user" && toolResultBlocks.length === 0) {
      const text = blocks
        .filter((block) => block["type"] === "text" && typeof block["text"] === "string")
        .map((block) => block["text"] as string)
        .join("\n");
      if (text.trim().length === 0) {
        continue;
      }
      title = title ?? titleFromHumanText(text);
      turns.push({
        seq: index,
        timestampIso,
        role: "human",
        text,
        touchedPaths: extractTouchedPathsFromValues([blocks], workspaceRoot),
      });
      continue;
    }

    if (role === "assistant") {
      const text = blocks
        .filter((block) => block["type"] === "text" && typeof block["text"] === "string")
        .map((block) => block["text"] as string)
        .join("\n");
      const names = toolUseBlocks
        .map((block) => stringValue(block["name"]))
        .filter((name): name is string => name !== null);
      if (text.trim().length === 0 && names.length === 0) {
        continue;
      }
      turns.push({
        seq: index,
        timestampIso,
        role: "assistant",
        text,
        ...(names.length > 0 ? { toolCalls: names } : {}),
        touchedPaths: extractTouchedPathsFromValues(
          toolUseBlocks.map((block) => block["input"]),
          workspaceRoot,
        ),
      });
    }
  }
  return { turns, title, toolErrorTexts, toolExecutionEvents };
}

/** Locked-contract adapter over `~/.claude/projects/**` transcripts. */
export class ClaudeCodeTranscriptAdapter implements SessionTranscriptAdapter {
  readonly harnessId: TranscriptHarnessId = "claude-code";

  async discoverSessions(
    options: SessionDiscoveryOptions,
  ): Promise<readonly DiscoveredSessionArtifact[]> {
    const root = projectsRoot(options.homeDir);
    // Claude Code keys one project directory per session `cwd`; only this workspace can match.
    const projectKey = encodeClaudeProjectKey(options.workspaceRoot);
    const projectDirs = (await listDirectoryEntries(root)).filter(
      (entry) => entry.isDirectory() && entry.name === projectKey,
    );
    const sinceMtimeMs = options.sinceMtimeMs ?? null;
    const sinceMs =
      options.sinceIso === undefined || options.sinceIso === null ? null : Date.parse(options.sinceIso);
    const untilMs = options.untilIso === undefined ? null : Date.parse(options.untilIso);
    const limit = options.limit ?? 50;
    const discovered: DiscoveredSessionArtifact[] = [];

    for (const projectEntry of projectDirs) {
      if (!projectEntry.isDirectory()) {
        continue;
      }
      const projectDir = path.join(root, projectEntry.name);
      const files = await listDirectoryEntries(projectDir);
      for (const fileEntry of files) {
        if (!fileEntry.isFile() || !fileEntry.name.endsWith(".jsonl")) {
          continue;
        }
        const artifactPath = path.join(projectDir, fileEntry.name);
        const artifactStat = await statOrNull(artifactPath);
        if (artifactStat === null) {
          continue;
        }
        if (sinceMtimeMs !== null && artifactStat.mtimeMs <= sinceMtimeMs) {
          continue;
        }
        const rows = await readJsonlFile(artifactPath);
        if (rows.length === 0) {
          continue;
        }
        const cwd = transcriptCwd(rows);
        if (cwd === null || !cwdMatchesWorkspace(cwd, options.workspaceRoot)) {
          continue;
        }
        const sessionId = stringValue(rows[0]?.["sessionId"]) ?? fileEntry.name.replace(/\.jsonl$/u, "");
        if (options.sessionId !== undefined && options.sessionId !== sessionId) {
          continue;
        }
        const decoded = decodeClaudeCodeRows(rows, options.workspaceRoot);
        const timestamps = rows
          .map((row) => (typeof row["timestamp"] === "string" ? Date.parse(row["timestamp"]) : Number.NaN))
          .filter((value) => Number.isFinite(value));
        const createdAtMs = timestamps.length > 0 ? Math.min(...timestamps) : artifactStat.birthtimeMs;
        const lastEventMs = timestamps.length > 0 ? Math.max(...timestamps) : artifactStat.mtimeMs;
        if (sinceMs !== null && Number.isFinite(sinceMs) && lastEventMs < sinceMs) {
          continue;
        }
        if (untilMs !== null && Number.isFinite(untilMs) && createdAtMs > untilMs) {
          continue;
        }
        discovered.push({
          harnessId: this.harnessId,
          sessionId,
          artifactPath,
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
    if (signal?.aborted === true) {
      const error = new Error("claude-code transcript read aborted");
      error.name = "AbortError";
      throw error;
    }
    const rows = await readJsonlFile(artifact.artifactPath);
    const decoded = decodeClaudeCodeRows(rows, artifact.workspaceRoot);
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
