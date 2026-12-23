/**
 * DSH session transcript adapter (`D015`, `WOS-99`).
 *
 * Wraps the existing frame-by-frame `DshSessionTrajectorySource` so DSH keeps its exact harvester
 * summaries (zero regression), and additionally exposes the locked incremental
 * `SessionTranscriptAdapter` surface so `CompositeSessionTrajectorySource` and future per-harness
 * distillation can read one DSH conversation without re-deriving summary semantics.
 */

import { readFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type {
  DiscoveredSessionArtifact,
  DshSessionTrajectorySummary,
  IncrementalSessionSlice,
  SessionDiscoveryOptions,
  SessionTrajectoryScanOptions,
  SessionTranscriptAdapter,
  TranscriptHarnessId,
} from "../../contracts/index.js";
import { isIgnoredDshUserMessageSourceKind, encodeDshProjectKey } from "../../contracts/index.js";
import { DSH_SESSION_LOG_FILENAME, DshSessionTrajectorySource } from "../trajectory-source.js";
import { decompressZstdFrames, scanZstdFrames } from "../zstd-frames.js";
import type { AdapterTurn, JsonRecord, ToolExecutionEvent } from "./common.js";
import {
  buildIncrementalSlice,
  extractCommandFromToolArgs,
  extractToolTransitionReceipts,
  trimExcerpt,
  extractTouchedPathsFromValues,
  isEditToolName,
  numericValue,
  parseJsonlText,
  resolveHomeDir,
  stringValue,
} from "./common.js";

/**
 * Additional non-human `user/message` `source.kind` values observed in real DSH logs that the
 * locked two-value list does not name (mirrors the harvester-local list so slice extraction never
 * promotes injected context to human steering).
 */
const DSH_INJECTED_USER_MESSAGE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  "runtime-context",
  "skill-catalog",
  "time-context",
  "working-directory",
  "agent-message",
  "subagent-settled",
  "tool-jobs",
  "compact-checkpoint",
  "model-selection",
  "ptc-mode",
  "tool-registry",
  "repeat-tool-reminder",
]);

/** Adapter with an exact-summary fast path used by `CompositeSessionTrajectorySource`. */
export interface SummarizingTranscriptAdapter extends SessionTranscriptAdapter {
  /**
   * Returns already-faithful harvester summaries. Adapters that own a native summary decoder expose
   * this so the composite never has to reconstruct counts/excerpts from a lossy slice.
   */
  scanTrajectories(options: SessionTrajectoryScanOptions): Promise<readonly DshSessionTrajectorySummary[]>;
}

/** Constructor knobs (tests inject a clock through the wrapped source). */
export interface DshSessionTranscriptAdapterOptions {
  /** Existing trajectory source to wrap; defaults to a fresh `DshSessionTrajectorySource`. */
  readonly source?: DshSessionTrajectorySource;
}

/** Maps discovery options onto the existing DSH scan options. */
export function toDshScanOptions(options: SessionDiscoveryOptions): SessionTrajectoryScanOptions {
  const dshHomeDir = options.homeDir;
  return {
    workspaceRoot: options.workspaceRoot,
    ...(dshHomeDir === undefined ? {} : { dshHomeDir }),
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    includeIdleAndArchived: true,
    ...(options.sinceMtimeMs === undefined ? {} : { sinceMtimeMs: options.sinceMtimeMs }),
    ...(options.sinceIso === undefined ? {} : { sinceIso: options.sinceIso }),
    ...(options.untilIso === undefined ? {} : { untilIso: options.untilIso }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  };
}

function dataOf(record: JsonRecord): JsonRecord {
  const data = record["data"];
  return typeof data === "object" && data !== null && !Array.isArray(data)
    ? (data as JsonRecord)
    : {};
}

function textFromContentParts(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
      continue;
    }
    if (typeof part !== "object" || part === null) {
      continue;
    }
    const record = part as JsonRecord;
    if (typeof record["text"] === "string") {
      parts.push(record["text"]);
    }
  }
  return parts.join("\n");
}

function toolCallsFromContent(content: unknown): {
  readonly names: string[];
  readonly pathValues: unknown[];
} {
  const names: string[] = [];
  const pathValues: unknown[] = [];
  if (!Array.isArray(content)) {
    return { names, pathValues };
  }
  for (const part of content) {
    if (typeof part !== "object" || part === null) {
      continue;
    }
    const record = part as JsonRecord;
    if (record["type"] !== "tool-call") {
      continue;
    }
    const name = stringValue(record["name"]);
    if (name !== null) {
      names.push(name);
    }
    pathValues.push(record["arguments"]);
  }
  return { names, pathValues };
}

/** Decoded turn material plus the raw evidence blobs needed for slice assembly. */
interface DecodedDshTranscript {
  readonly turns: AdapterTurn[];
  readonly title: string | null;
  readonly toolErrorTexts: string[];
  readonly toolExecutionEvents: ToolExecutionEvent[];
  readonly createdAtIso: string | null;
  readonly lastEventAtIso: string | null;
  readonly watermarkSeq: number;
}

function decodeDshEvents(rows: readonly JsonRecord[], workspaceRoot: string): DecodedDshTranscript {
  const turns: AdapterTurn[] = [];
  const toolErrorTexts: string[] = [];
  const toolExecutionEvents: ToolExecutionEvent[] = [];
  const callsById = new Map<
    string,
    { readonly toolName: string; readonly command?: string; readonly targetPath?: string }
  >();
  let title: string | null = null;
  let createdAtIso: string | null = null;
  let lastEventAtIso: string | null = null;
  let watermarkSeq = -1;

  for (const row of rows) {
    const type = stringValue(row["type"]);
    const seq = numericValue(row["seq"]);
    const time = numericValue(row["time"]);
    const timestampIso = time === null ? new Date(0).toISOString() : new Date(time).toISOString();
    if (createdAtIso === null) {
      createdAtIso = timestampIso;
    }
    lastEventAtIso = timestampIso;
    if (type === null || seq === null) {
      continue;
    }
    if (seq > watermarkSeq) {
      watermarkSeq = seq;
    }
    const data = dataOf(row);
    if (type === "session/title") {
      title = title ?? stringValue(data["title"]);
      continue;
    }
    if (type === "user/message") {
      const source = data["source"];
      const sourceKind =
        typeof source === "object" && source !== null
          ? stringValue((source as JsonRecord)["kind"])
          : null;
      if (
        sourceKind !== null &&
        (isIgnoredDshUserMessageSourceKind(sourceKind) ||
          DSH_INJECTED_USER_MESSAGE_SOURCE_KINDS.has(sourceKind))
      ) {
        continue;
      }
      const text = textFromContentParts(data["content"]);
      if (text.trim().length === 0) {
        continue;
      }
      turns.push({
        seq,
        timestampIso,
        role: "human",
        text,
        touchedPaths: extractTouchedPathsFromValues([data["content"]], workspaceRoot),
      });
      continue;
    }
    if (type === "assistant/message") {
      const message = data["message"];
      const content =
        typeof message === "object" && message !== null
          ? (message as JsonRecord)["content"]
          : data["content"];
      const text = textFromContentParts(content);
      const { names, pathValues } = toolCallsFromContent(content);
      if (text.trim().length === 0 && names.length === 0) {
        continue;
      }
      turns.push({
        seq,
        timestampIso,
        role: "assistant",
        text,
        ...(names.length > 0 ? { toolCalls: names } : {}),
        touchedPaths: extractTouchedPathsFromValues(pathValues, workspaceRoot),
      });
      continue;
    }
    if (type === "tool/call") {
      const callId = stringValue(data["callId"]);
      const toolName = stringValue(data["name"]);
      if (callId !== null && toolName !== null) {
        const rawArgs = data["arguments"];
        const command = extractCommandFromToolArgs(rawArgs);
        const touched = extractTouchedPathsFromValues([rawArgs], workspaceRoot, 1);
        callsById.set(callId, {
          toolName,
          ...(command !== undefined ? { command } : {}),
          ...(touched[0] !== undefined ? { targetPath: touched[0] } : {}),
        });
      }
      continue;
    }
    if (type === "tool/result") {
      const message =
        typeof data["message"] === "object" && data["message"] !== null
          ? (data["message"] as JsonRecord)
          : null;
      const source =
        message !== null && typeof message["source"] === "object" && message["source"] !== null
          ? (message["source"] as JsonRecord)
          : null;
      const callId = stringValue(source?.["callId"]) ?? stringValue(data["toolCallId"]);
      const callMeta = callId !== null ? callsById.get(callId) : undefined;
      const toolName = callMeta?.toolName ?? "tool";
      const ok = data["ok"];
      const error = data["error"];
      const failed =
        ok === false ||
        (error !== undefined && error !== null) ||
        message?.["isError"] === true;
      const bodyText =
        textFromContentParts(message?.["content"]) || textFromContentParts(data["content"]);
      if (failed) {
        toolErrorTexts.push(
          trimExcerpt(bodyText.length > 0 ? bodyText : JSON.stringify(error ?? "tool failed")),
        );
      }
      toolExecutionEvents.push({
        seq,
        toolName,
        ...(callMeta?.command !== undefined ? { command: callMeta.command } : {}),
        ...(callMeta?.targetPath !== undefined ? { targetPath: callMeta.targetPath } : {}),
        status: failed ? "fail" : "pass",
        outputText:
          bodyText.length > 0 ? bodyText : failed ? JSON.stringify(error ?? "tool failed") : "",
        ...(isEditToolName(toolName) ? { isEdit: true } : {}),
      });
    }
  }
  return { turns, title, toolErrorTexts, toolExecutionEvents, createdAtIso, lastEventAtIso, watermarkSeq };
}

/**
 * Locked-contract adapter for DSH's `session.v4.jsonl.zstd` transcripts.
 *
 * `scanTrajectories` delegates verbatim to the wrapped `DshSessionTrajectorySource`, which is what
 * keeps DSH harvester output byte-identical to pre-`D015` runs.
 */
export class DshSessionTranscriptAdapter implements SummarizingTranscriptAdapter {
  readonly harnessId: TranscriptHarnessId = "dsh";

  private readonly source: DshSessionTrajectorySource;

  constructor(options: DshSessionTranscriptAdapterOptions = {}) {
    this.source = options.source ?? new DshSessionTrajectorySource();
  }

  async scanTrajectories(
    options: SessionTrajectoryScanOptions,
  ): Promise<readonly DshSessionTrajectorySummary[]> {
    return this.source.scanTrajectories(options);
  }

  async discoverSessions(
    options: SessionDiscoveryOptions,
  ): Promise<readonly DiscoveredSessionArtifact[]> {
    const summaries = await this.scanTrajectories(toDshScanOptions(options));
    const dshHome = path.join(
      resolveHomeDir(options.homeDir) || process.env["DSH_HOME"] || path.join(os.homedir(), ".dsh"),
    );
    const sessionRoot = path.join(dshHome, "sessions", encodeDshProjectKey(options.workspaceRoot));
    return summaries.map((summary) => ({
      harnessId: this.harnessId,
      sessionId: summary.sessionId,
      artifactPath: path.join(sessionRoot, summary.sessionId, DSH_SESSION_LOG_FILENAME),
      workspaceRoot: summary.cwd,
      title: summary.title,
      mtimeMs: summary.mtimeMs,
      createdAtIso: summary.createdAtIso,
      lastEventAtIso: summary.lastEventAtIso,
    }));
  }

  async readIncrementalSlice(
    artifact: DiscoveredSessionArtifact,
    afterSeq: number,
    signal?: AbortSignal,
  ): Promise<IncrementalSessionSlice> {
    if (signal?.aborted === true) {
      const error = new Error("dsh transcript read aborted");
      error.name = "AbortError";
      throw error;
    }
    const bytes = await readFileOrNull(artifact.artifactPath);
    const decoded =
      bytes === null
        ? {
            turns: [],
            title: artifact.title,
            toolErrorTexts: [],
            toolExecutionEvents: [],
            createdAtIso: null,
            lastEventAtIso: null,
            watermarkSeq: -1,
          }
        : decodeDshText(bytes, artifact.workspaceRoot);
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
      extraTexts: decoded.title === null ? [] : [decoded.title],
      decodedWatermarkSeq: decoded.watermarkSeq,
      toolTransitionReceipts,
    });
  }
}

async function readFileOrNull(filePath: string): Promise<Uint8Array | null> {
  try {
    return await readFile(filePath);
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") {
      return null;
    }
    throw error;
  }
}

function decodeDshText(bytes: Uint8Array, workspaceRoot: string): DecodedDshTranscript {
  const frameScan = scanZstdFrames(bytes);
  if (frameScan.frames.length === 0) {
    return {
      turns: [],
      title: null,
      toolErrorTexts: [],
      toolExecutionEvents: [],
      createdAtIso: null,
      lastEventAtIso: null,
      watermarkSeq: -1,
    };
  }
  const text = decompressZstdFrames(bytes, frameScan);
  return decodeDshEvents(parseJsonlText(text), workspaceRoot);
}
