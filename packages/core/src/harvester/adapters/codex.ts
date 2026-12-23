/**
 * OpenAI Codex transcript adapter (`D015`, `WOS-99`).
 *
 * Codex writes one rollout per conversation under
 * `~/.codex/sessions/<YYYY>/<MM>/<DD>/rollout-*.jsonl`. The first row (`session_meta`) carries the
 * authoritative `cwd`, so discovery filters strictly on that workspace before any conversation
 * content is decoded.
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
  numericValue,
  readJsonlFile,
  resolveHomeDir,
  statOrNull,
  stringValue,
  stripHarnessFrames,
  titleFromHumanText,
} from "./common.js";
import { cwdMatchesWorkspace } from "./claude-code.js";

/** Non-zero `exit_code` embedded in a tool output payload. */
const NONZERO_EXIT_PATTERN = /"exit_code"\s*:\s*([1-9][0-9]*)/u;

function sessionsRoot(homeDir: string | undefined): string {
  if (homeDir !== undefined && homeDir.trim().length > 0) {
    return path.join(path.resolve(homeDir), ".codex", "sessions");
  }
  const codexHome = process.env["CODEX_HOME"];
  if (typeof codexHome === "string" && codexHome.trim().length > 0) {
    return path.join(path.resolve(codexHome.trim()), "sessions");
  }
  return path.join(resolveHomeDir(undefined), ".codex", "sessions");
}

function payloadOf(row: JsonRecord): JsonRecord {
  const payload = row["payload"];
  return typeof payload === "object" && payload !== null && !Array.isArray(payload)
    ? (payload as JsonRecord)
    : {};
}

/** Extracts `payload.cwd` from a Codex rollout (the authoritative workspace signal). */
export function codexSessionCwd(rows: readonly JsonRecord[]): string | null {
  for (const row of rows) {
    if (stringValue(row["type"]) !== "session_meta") {
      continue;
    }
    const cwd = stringValue(payloadOf(row)["cwd"]);
    if (cwd !== null) {
      return cwd;
    }
  }
  return null;
}

/** Extracts the Codex session identifier from `session_meta`. */
export function codexSessionId(rows: readonly JsonRecord[], fallback: string): string {
  for (const row of rows) {
    if (stringValue(row["type"]) !== "session_meta") {
      continue;
    }
    const payload = payloadOf(row);
    return stringValue(payload["session_id"]) ?? stringValue(payload["id"]) ?? fallback;
  }
  return fallback;
}

function messageText(payload: JsonRecord): string {
  const content = payload["content"];
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part !== "object" || part === null) {
      continue;
    }
    const record = part as JsonRecord;
    if (typeof record["text"] === "string") {
      parts.push(record["text"]);
    } else if (typeof record["output_text"] === "string") {
      parts.push(record["output_text"]);
    } else if (typeof record["input_text"] === "string") {
      parts.push(record["input_text"]);
    }
  }
  return parts.join("\n");
}

/** Codex injects AGENTS.md instructions as a `user`-role message; it is not human steering. */
function isInjectedCodexUserMessage(stripped: string): boolean {
  return /^#?\s*AGENTS\.md instructions?$/iu.test(stripped.trim());
}

interface DecodedCodex {
  readonly turns: AdapterTurn[];
  readonly title: string | null;
  readonly toolErrorTexts: string[];
  readonly toolExecutionEvents: ToolExecutionEvent[];
}

/** Decodes Codex rollout rows into canonical turns (`seq` = monotonic `ordinal`). */
export function decodeCodexRows(
  rows: readonly JsonRecord[],
  workspaceRoot: string,
): DecodedCodex {
  const turns: AdapterTurn[] = [];
  const toolErrorTexts: string[] = [];
  const toolExecutionEvents: ToolExecutionEvent[] = [];
  const callMetaById = new Map<
    string,
    { readonly toolName: string; readonly command?: string; readonly targetPath?: string }
  >();
  let title: string | null = null;
  const fallbackIso = new Date(0).toISOString();

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined) {
      continue;
    }
    const seq = numericValue(row["ordinal"]) ?? index;
    const timestampIso = isoOr(row["timestamp"], fallbackIso);
    const rowType = stringValue(row["type"]);
    const payload = payloadOf(row);
    if (rowType === "session_meta") {
      continue;
    }
    if (rowType === "response_item") {
      const payloadType = stringValue(payload["type"]);
      if (payloadType === "message") {
        const role = stringValue(payload["role"]);
        const text = messageText(payload);
        if (role === "user") {
          const stripped = stripHarnessFrames(text);
          if (stripped.length === 0 || isInjectedCodexUserMessage(stripped)) {
            continue;
          }
          title = title ?? titleFromHumanText(stripped);
          turns.push({
            seq,
            timestampIso,
            role: "human",
            text,
            touchedPaths: extractTouchedPathsFromValues([payload["content"]], workspaceRoot),
          });
        } else if (role === "assistant") {
          if (text.trim().length === 0) {
            continue;
          }
          turns.push({
            seq,
            timestampIso,
            role: "assistant",
            text,
            touchedPaths: extractTouchedPathsFromValues([payload["content"]], workspaceRoot),
          });
        }
        continue;
      }
      if (
        payloadType === "custom_tool_call" ||
        payloadType === "function_call" ||
        payloadType === "local_shell_call"
      ) {
        const name = stringValue(payload["name"]) ?? payloadType;
        const callId = stringValue(payload["call_id"]);
        const command = extractCommandFromToolArgs(payload["action"] ?? payload["arguments"] ?? payload["input"]);
        const touched = extractTouchedPathsFromValues([payload["input"], payload["action"], payload["arguments"]], workspaceRoot);
        if (callId !== null) {
          callMetaById.set(callId, {
            toolName: name,
            ...(command !== undefined ? { command } : {}),
            ...(touched[0] !== undefined ? { targetPath: touched[0] } : {}),
          });
        }
        turns.push({
          seq,
          timestampIso,
          role: "assistant",
          text: "",
          toolCalls: [name],
          touchedPaths: touched,
        });
        continue;
      }
      if (payloadType === "function_call_output" || payloadType === "custom_tool_call_output") {
        const output = payload["output"];
        const outputText =
          typeof output === "string" ? output : typeof output === "object" && output !== null
            ? JSON.stringify(output)
            : "";
        const failed = NONZERO_EXIT_PATTERN.test(outputText);
        if (failed) {
          toolErrorTexts.push(trimExcerpt(outputText));
        }
        const callId = stringValue(payload["call_id"]);
        const callMeta = callId !== null ? callMetaById.get(callId) : undefined;
        const toolName = callMeta?.toolName ?? payloadType;
        toolExecutionEvents.push({
          seq,
          toolName,
          ...(callMeta?.command !== undefined ? { command: callMeta.command } : {}),
          ...(callMeta?.targetPath !== undefined ? { targetPath: callMeta.targetPath } : {}),
          status: failed ? "fail" : "pass",
          outputText,
          ...(isEditToolName(toolName) ? { isEdit: true } : {}),
        });
      }
    }
  }
  return { turns, title, toolErrorTexts, toolExecutionEvents };
}

/** Locked-contract adapter over `~/.codex/sessions/**` rollouts. */
export class CodexTranscriptAdapter implements SessionTranscriptAdapter {
  readonly harnessId: TranscriptHarnessId = "codex";

  async discoverSessions(
    options: SessionDiscoveryOptions,
  ): Promise<readonly DiscoveredSessionArtifact[]> {
    const root = sessionsRoot(options.homeDir);
    const sinceMtimeMs = options.sinceMtimeMs ?? null;
    const sinceMs =
      options.sinceIso === undefined || options.sinceIso === null ? null : Date.parse(options.sinceIso);
    const untilMs = options.untilIso === undefined ? null : Date.parse(options.untilIso);
    const limit = options.limit ?? 50;
    const discovered: DiscoveredSessionArtifact[] = [];

    for (const year of (await listDirectoryEntries(root)).filter((entry) => entry.isDirectory())) {
      for (const month of (await listDirectoryEntries(path.join(root, year.name))).filter(
        (entry) => entry.isDirectory(),
      )) {
        for (const day of (await listDirectoryEntries(path.join(root, year.name, month.name))).filter(
          (entry) => entry.isDirectory(),
        )) {
          const dayDir = path.join(root, year.name, month.name, day.name);
          const files = await listDirectoryEntries(dayDir);
          for (const file of files) {
            if (!file.isFile() || !file.name.endsWith(".jsonl")) {
              continue;
            }
            const artifactPath = path.join(dayDir, file.name);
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
            const cwd = codexSessionCwd(rows);
            if (cwd === null || !cwdMatchesWorkspace(cwd, options.workspaceRoot)) {
              continue;
            }
            const sessionId = codexSessionId(rows, file.name.replace(/\.jsonl$/u, ""));
            if (options.sessionId !== undefined && options.sessionId !== sessionId) {
              continue;
            }
            const decoded = decodeCodexRows(rows, options.workspaceRoot);
            const timestamps = rows
              .map((row) => (typeof row["timestamp"] === "string" ? Date.parse(row["timestamp"]) : Number.NaN))
              .filter((value) => Number.isFinite(value));
            const meta = rows[0] === undefined ? {} : payloadOf(rows[0]);
            const metaTimestamp =
              typeof meta["timestamp"] === "string" ? Date.parse(meta["timestamp"]) : Number.NaN;
            const createdAtMs = Number.isFinite(metaTimestamp)
              ? metaTimestamp
              : timestamps.length > 0
                ? Math.min(...timestamps)
                : artifactStat.birthtimeMs;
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
      const error = new Error("codex transcript read aborted");
      error.name = "AbortError";
      throw error;
    }
    const rows = await readJsonlFile(artifact.artifactPath);
    const decoded = decodeCodexRows(rows, artifact.workspaceRoot);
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
      decodedWatermarkSeq: rows.reduce((highest, row, index) => {
        const seq = numericValue(row["ordinal"]) ?? index;
        return seq > highest ? seq : highest;
      }, -1),
      toolTransitionReceipts,
    });
  }
}
