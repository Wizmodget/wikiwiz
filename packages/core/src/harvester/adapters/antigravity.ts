/**
 * Google Antigravity transcript adapter (`D015`, `WOS-99`).
 *
 * Antigravity stores one brain per conversation under
 * `~/.gemini/antigravity/brain/<sessionId>/.system_generated/logs/transcript.jsonl`, a compact
 * mirror that elides large tool outputs (`truncated_fields: ["content"]`). The sibling
 * `transcript_full.jsonl` carries the same `step_index` rows with full `content`, so truncated
 * rows are rehydrated from it before decoding.
 *
 * Only sessions that demonstrably reference `options.workspaceRoot` are returned: Antigravity
 * has no per-brain workspace manifest, so the absolute workspace path appearing in a prompt or
 * tool-call argument is the only trustworthy ownership signal.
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
  collectStrings,
  extractCommandFromToolArgs,
  extractToolTransitionReceipts,
  trimExcerpt,
  extractTouchedPathsFromValues,
  isEditToolName,
  isoOr,
  listDirectoryEntries,
  numericValue,
  parseJsonlText,
  readJsonlFile,
  readTextOrNull,
  resolveHomeDir,
  statOrNull,
  stringValue,
  titleFromHumanText,
} from "./common.js";

/** Relative path (from a brain root) of the compact transcript mirror. */
export const ANTIGRAVITY_TRANSCRIPT_RELPATH = ".system_generated/logs/transcript.jsonl";

/** Relative path (from a brain root) of the full-value transcript. */
export const ANTIGRAVITY_TRANSCRIPT_FULL_RELPATH = ".system_generated/logs/transcript_full.jsonl";

/** Sources Antigravity uses for a row; only `SOURCE_USER_EXPLICIT` is human prose. */
const ANTIGRAVITY_HUMAN_SOURCES: ReadonlySet<string> = new Set(["USER_EXPLICIT"]);

/** Non-zero shell exit markers inside a `GENERIC` tool-output row. */
const NONZERO_EXIT_PATTERN = /Command exited with code ([1-9][0-9]*)/u;

function brainRoot(homeDir: string | undefined): string {
  return path.join(resolveHomeDir(homeDir), ".gemini", "antigravity", "brain");
}

function textFromAntigravityRow(row: JsonRecord): string {
  const content = row["content"];
  return typeof content === "string" ? content : "";
}

function toolCallValues(row: JsonRecord): {
  readonly names: string[];
  readonly values: unknown[];
} {
  const raw = row["tool_calls"];
  if (!Array.isArray(raw)) {
    return { names: [], values: [] };
  }
  const names: string[] = [];
  const values: unknown[] = [];
  for (const call of raw) {
    if (typeof call !== "object" || call === null) {
      continue;
    }
    const record = call as JsonRecord;
    const name = stringValue(record["name"]);
    if (name !== null) {
      names.push(name);
    }
    values.push(record["args"]);
  }
  return { names, values };
}

/** Returns `true` when any row names the absolute workspace root. */
function sessionReferencesWorkspace(rows: readonly JsonRecord[], workspaceRoot: string): boolean {
  const normalizedRoot = path.resolve(workspaceRoot);
  const haystack = rows
    .flatMap((row) => collectStrings(row))
    .join("\n");
  return haystack.includes(normalizedRoot);
}

/** Merges `truncated_fields` on compact rows with the matching full-transcript row. */
export function rehydrateAntigravityRows(
  rows: readonly JsonRecord[],
  fullRows: readonly JsonRecord[],
): JsonRecord[] {
  if (rows.length === 0) {
    return [];
  }
  const fullByStep = new Map<number, JsonRecord>();
  for (const row of fullRows) {
    const step = numericValue(row["step_index"]);
    if (step !== null) {
      fullByStep.set(step, row);
    }
  }
  return rows.map((row) => {
    const truncated = row["truncated_fields"];
    if (!Array.isArray(truncated) || truncated.length === 0) {
      return row;
    }
    const step = numericValue(row["step_index"]);
    const full = step === null ? undefined : fullByStep.get(step);
    if (full === undefined) {
      return row;
    }
    const merged: Record<string, unknown> = { ...row };
    for (const field of truncated) {
      if (typeof field === "string" && field.length > 0) {
        merged[field] = full[field];
      }
    }
    return merged;
  });
}

interface DecodedAntigravity {
  readonly turns: AdapterTurn[];
  readonly title: string | null;
  readonly toolErrorTexts: string[];
  readonly toolExecutionEvents: ToolExecutionEvent[];
  readonly watermarkSeq: number;
}

/** Decodes rehydrated Antigravity rows into canonical turns. */
export function decodeAntigravityRows(
  rows: readonly JsonRecord[],
  workspaceRoot: string,
): DecodedAntigravity {
  const ordered = [...rows].sort((left, right) => {
    const leftStep = numericValue(left["step_index"]) ?? 0;
    const rightStep = numericValue(right["step_index"]) ?? 0;
    return leftStep - rightStep;
  });
  const turns: AdapterTurn[] = [];
  const toolErrorTexts: string[] = [];
  const toolExecutionEvents: ToolExecutionEvent[] = [];
  let lastToolCall: { readonly toolName: string; readonly command?: string; readonly targetPath?: string } | null = null;
  let title: string | null = null;
  const fallbackIso = new Date(0).toISOString();

  for (const row of ordered) {
    const step = numericValue(row["step_index"]);
    if (step === null) {
      continue;
    }
    const source = stringValue(row["source"]);
    const timestampIso = isoOr(row["created_at"], fallbackIso);
    const { names, values } = toolCallValues(row);
    const content = textFromAntigravityRow(row);

    if (source !== null && ANTIGRAVITY_HUMAN_SOURCES.has(source)) {
      const humanText = content;
      if (humanText.trim().length > 0) {
        title = title ?? titleFromHumanText(humanText);
        turns.push({
          seq: step,
          timestampIso,
          role: "human",
          text: humanText,
          touchedPaths: extractTouchedPathsFromValues([values, content], workspaceRoot),
        });
      }
      continue;
    }

    if (source !== "MODEL") {
      continue;
    }

    const toolError = row["error"];
    const hasNonZeroExit = content.length > 0 && NONZERO_EXIT_PATTERN.test(content);
    if (toolError !== undefined && toolError !== null) {
      toolErrorTexts.push(trimExcerpt(typeof toolError === "string" ? toolError : JSON.stringify(toolError)));
    } else if (hasNonZeroExit) {
      toolErrorTexts.push(trimExcerpt(content));
    }

    const rowType = stringValue(row["type"]);
    if (rowType === "PLANNER_RESPONSE" && names.length > 0) {
      const lastIndex = names.length - 1;
      const toolName = names[lastIndex] ?? "tool";
      const lastArgs = values[lastIndex];
      const command = extractCommandFromToolArgs(lastArgs);
      const touched = extractTouchedPathsFromValues([lastArgs], workspaceRoot, 1);
      lastToolCall = {
        toolName,
        ...(command !== undefined ? { command } : {}),
        ...(touched[0] !== undefined ? { targetPath: touched[0] } : {}),
      };
      // If this step itself contains an edit tool call without a separate result error, record it as a pass fix step.
      for (let i = 0; i < names.length; i += 1) {
        const callName = names[i]!;
        if (isEditToolName(callName)) {
          const callTouched = extractTouchedPathsFromValues([values[i]], workspaceRoot, 1);
          toolExecutionEvents.push({
            seq: step,
            toolName: callName,
            ...(callTouched[0] !== undefined ? { targetPath: callTouched[0] } : {}),
            status: toolError !== undefined && toolError !== null ? "fail" : "pass",
            outputText: toolError ? String(toolError) : content,
            isEdit: true,
          });
        }
      }
    } else if (rowType !== "PLANNER_RESPONSE") {
      const isFailure = (toolError !== undefined && toolError !== null) || hasNonZeroExit;
      const isSuccess = !isFailure && (/Command exited with code 0\b/u.test(content) || content.trim().length > 0);
      if (isFailure || isSuccess) {
        const toolName = lastToolCall?.toolName ?? (stringValue(row["tool_name"]) ?? "tool");
        const outputText =
          toolError !== undefined && toolError !== null
            ? typeof toolError === "string"
              ? toolError
              : JSON.stringify(toolError)
            : content;
        toolExecutionEvents.push({
          seq: step,
          toolName,
          ...(lastToolCall?.command !== undefined ? { command: lastToolCall.command } : {}),
          ...(lastToolCall?.targetPath !== undefined ? { targetPath: lastToolCall.targetPath } : {}),
          status: isFailure ? "fail" : "pass",
          outputText,
          ...(isEditToolName(toolName) ? { isEdit: true } : {}),
        });
      }
    }

    if (rowType !== "PLANNER_RESPONSE") {
      continue;
    }
    const text = content;
    if (text.trim().length === 0 && names.length === 0) {
      continue;
    }
    turns.push({
      seq: step,
      timestampIso,
      role: "assistant",
      text,
      ...(names.length > 0 ? { toolCalls: names } : {}),
      touchedPaths: extractTouchedPathsFromValues([values, content], workspaceRoot),
    });
  }
  const watermarkSeq = ordered.reduce((highest, row) => {
    const step = numericValue(row["step_index"]);
    return step !== null && step > highest ? step : highest;
  }, -1);
  return { turns, title, toolErrorTexts, toolExecutionEvents, watermarkSeq };
}

/** Locked-contract adapter over Antigravity brain transcripts. */
export class AntigravityTranscriptAdapter implements SessionTranscriptAdapter {
  readonly harnessId: TranscriptHarnessId = "antigravity";

  async discoverSessions(
    options: SessionDiscoveryOptions,
  ): Promise<readonly DiscoveredSessionArtifact[]> {
    const root = brainRoot(options.homeDir);
    const entries = await listDirectoryEntries(root);
    const discovered: DiscoveredSessionArtifact[] = [];
    const sinceMtimeMs = options.sinceMtimeMs ?? null;
    const sinceMs = options.sinceIso === undefined || options.sinceIso === null ? null : Date.parse(options.sinceIso);
    const untilMs = options.untilIso === undefined ? null : Date.parse(options.untilIso);
    const limit = options.limit ?? 50;

    const normalizedRoot = path.resolve(options.workspaceRoot);
    const escapedRoot = normalizedRoot.replaceAll("/", "\\/");

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (options.sessionId !== undefined && options.sessionId !== entry.name) {
        continue;
      }
      const artifactPath = path.join(root, entry.name, ANTIGRAVITY_TRANSCRIPT_RELPATH);
      const artifactStat = await statOrNull(artifactPath);
      if (artifactStat === null || !artifactStat.isFile()) {
        continue;
      }
      if (sinceMtimeMs !== null && artifactStat.mtimeMs <= sinceMtimeMs) {
        continue;
      }
      if (sinceMs !== null && Number.isFinite(sinceMs) && artifactStat.mtimeMs < sinceMs) {
        continue;
      }
      const raw = await readTextOrNull(artifactPath);
      if (
        raw === null ||
        raw.length === 0 ||
        (!raw.includes(normalizedRoot) && !raw.includes(escapedRoot))
      ) {
        continue;
      }
      const rows = parseJsonlText(raw);
      if (rows.length === 0 || !sessionReferencesWorkspace(rows, options.workspaceRoot)) {
        continue;
      }
      const decoded = decodeAntigravityRows(rows, options.workspaceRoot);
      const timestamps = rows
        .map((row) => (typeof row["created_at"] === "string" ? Date.parse(row["created_at"]) : Number.NaN))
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
        sessionId: entry.name,
        artifactPath,
        workspaceRoot: options.workspaceRoot,
        title: decoded.title,
        mtimeMs: artifactStat.mtimeMs,
        createdAtIso: new Date(createdAtMs).toISOString(),
        lastEventAtIso: new Date(lastEventMs).toISOString(),
      });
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
      const error = new Error("antigravity transcript read aborted");
      error.name = "AbortError";
      throw error;
    }
    const rows = await readJsonlFile(artifact.artifactPath);
    const needsFull = rows.some((row) => Array.isArray(row["truncated_fields"]));
    const fullRows = needsFull
      ? await readJsonlFile(path.join(path.dirname(artifact.artifactPath), "transcript_full.jsonl"))
      : [];
    const merged = rehydrateAntigravityRows(rows, fullRows);
    const decoded = decodeAntigravityRows(merged, artifact.workspaceRoot);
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
      decodedWatermarkSeq: decoded.watermarkSeq,
      toolTransitionReceipts,
    });
  }
}
