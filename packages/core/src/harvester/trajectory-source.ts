/**
 * DSH session trajectory harvesting for the automation metabolism (`WOS-18`).
 *
 * DeepSeek Harness writes one workspace's sessions under
 * `$DSH_HOME/sessions/<encodeDshProjectKey(workspaceRoot)>/<sessionId>/` as
 * `session.v4.jsonl.zstd` plus a sibling `session.lock`. Each durable flush appends an
 * independent Zstandard frame, so reading the artifact requires the per-frame decoder in
 * `./zstd-frames.js` (`landmine-dsh-session-jsonl-concatenated-zstd-frames`); a single
 * `zstdDecompressSync` call would only ever see the `{"type":"session",...}` header row.
 *
 * The source is deliberately best-effort: a missing project directory, a missing artifact, an
 * unparseable/torn artifact, or a corrupt frame is skipped rather than failing a whole harvest
 * batch. Only genuine filesystem errors other than `ENOENT`/`ENOTDIR` propagate, and an aborted
 * `signal` surfaces as an `AbortError` between sessions.
 *
 * ## Live-session lease rule
 *
 * `session.lock` is a POSIX `flock(2)` target. The lock file itself *survives* the release of the
 * advisory lock, and pure Node.js has no `flock` probe (`fs` exposes no `LOCK_NB`/`flock` API),
 * so a lease file's mere existence proves nothing. Instead a session is treated as *potentially
 * live* when its lease file exists and `max(artifactMtimeMs, leaseMtimeMs)` is newer than
 * `now - activeSessionWindowMs`. Potentially-live sessions are skipped only while harvesting a
 * "live window" — i.e. when `untilIso` is absent or its end is at/after that same recent cutoff.
 * A clearly historical `untilIso` (cold prefix harvest) includes every session, because a cold
 * window's sessions no longer need live-freshness protection.
 *
 * Only Node.js built-ins are used (`node:fs/promises`, `node:os`, `node:path`), keeping the
 * harvester zero-dependency.
 */

import type { Dirent, Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type {
  DshHumanMessageExcerpt,
  DshSessionOrigin,
  DshSessionTrajectorySummary,
  SessionTrajectoryScanOptions,
  SessionTrajectorySourceContract,
} from "../contracts/index.js";
import {
  DSH_SESSION_ORIGINS,
  encodeDshProjectKey,
  isIgnoredDshUserMessageSourceKind,
  stripSystemReminderBlocks,
} from "../contracts/index.js";
import { decompressZstdFrames, scanZstdFrames } from "./zstd-frames.js";
import type { ToolExecutionEvent } from "./adapters/common.js";
import {
  extractCommandFromToolArgs,
  extractToolTransitionReceipts,
  extractTouchedPathsFromValues,
  isEditToolName,
} from "./adapters/common.js";

/** Per-session concatenated JSONL container written by DSH session persistence. */
export const DSH_SESSION_LOG_FILENAME = "session.v4.jsonl.zstd";

/** Flock target sibling to the session log; its existence alone does not imply an active lease. */
export const DSH_SESSION_LEASE_FILENAME = "session.lock";

/** Freshness window (5 minutes) used to guess whether a leased session may still be writing. */
export const DEFAULT_ACTIVE_SESSION_WINDOW_MS = 300_000;

/** Default number of sessions decoded per scan (newest artifact `mtimeMs` first). */
const DEFAULT_SESSION_LIMIT = 50;

/** Maximum characters in one compact tool-error / escalation excerpt. */
const MAX_EXCERPT_CHARS = 240;

/** Maximum excerpts retained per trajectory for tool errors and escalations. */
const MAX_EXCERPTS = 10;

/** Maximum workspace-relative paths retained per trajectory. */
const MAX_REFERENCED_PATHS = 100;

/** Maximum human `user/message` turns retained per trajectory (`D007`, `WOS-45`). */
const MAX_HUMAN_TURNS = 40;

/** Maximum characters kept for one human turn's stripped plain text. */
const MAX_HUMAN_TURN_CHARS = 2_000;

/** Maximum final `assistant/message` turn conclusions retained per trajectory (`D007`, `WOS-45`). */
const MAX_ASSISTANT_CONCLUSIONS = 16;

/** Maximum characters kept for one assistant turn conclusion. */
const MAX_ASSISTANT_CONCLUSION_CHARS = 1_200;

/**
 * Additional non-human `user/message` `source.kind` frames observed in real DSH session logs that
 * are **not** wrapped in `<system-reminder>` blocks, so `stripSystemReminderBlocks` cannot drop
 * them and they would otherwise masquerade as human steering.
 *
 * The locked Sprint 4 contract names only `agent-instructions` and `wikiwiz-auto-context`
 * (`DSH_IGNORED_USER_MESSAGE_SOURCE_KINDS`, handled via `isIgnoredDshUserMessageSourceKind`).
 * This harvester-local list completes the picture from observed `~/.dsh/sessions/**` traffic
 * (`time-context`, `working-directory`, `agent-message`, `subagent-settled`, …) so `humanTurns`
 * contains only genuine human prose. `runtime-context` and `skill-catalog` are included for
 * defence in depth even though the reminder stripper also removes them.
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

/** Characters trimmed from the tail of a text token when it is merely sentence punctuation. */
const TRAILING_PUNCTUATION = /[.,;:'")\]}!?]+$/u;

/** Circuit-breaker marker whose emitting snippets are surfaced as escalation excerpts. */
const ESCALATION_MARKER = "[NEEDS FRONTIER]";

/** Characters of context kept before an escalation marker inside a 240-char excerpt. */
const ESCALATION_CONTEXT_BEFORE = 80;

/**
 * Workspace-relative POSIX path tokens mentioned in tool arguments or message text
 * (`packages/...`, `wiki/...`, `Scripts/...`, `apps/...`, `.wikiwiz/...`).
 */
const WORKSPACE_PATH_PATTERN =
  /(?<![A-Za-z0-9._@-])(?:\.wikiwiz|packages|wiki|Scripts|apps)\/[A-Za-z0-9._@+-][A-Za-z0-9._@+/-]*/gu;

/** Explicit Linear work-ref URIs (preserved verbatim, minus trailing punctuation). */
const LINEAR_URI_PATTERN = /linear:\/\/[A-Za-z0-9][A-Za-z0-9._/-]*/gu;

/** Default issue key prefixes when `issueKeyPrefixes` is omitted. */
const DEFAULT_TRAJECTORY_ISSUE_KEY_PREFIXES: readonly string[] = ["P-WOS", "P-WIZ", "WOS", "WIZ"];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Builds a bare work-ref regex (`<PREFIX>-<n>`) from configured `issue_key_prefixes`, escaping
 * prefixes safely for regex compilation. Returns `null` when an explicit empty list is passed.
 */
export function buildWorkRefTokenPattern(
  issueKeyPrefixes?: readonly string[],
): RegExp | null {
  const rawPrefixes = issueKeyPrefixes ?? DEFAULT_TRAJECTORY_ISSUE_KEY_PREFIXES;
  const normalized = [...new Set(rawPrefixes.map((p) => p.trim()).filter((p) => p.length > 0))]
    .sort((a, b) => b.length - a.length);
  if (normalized.length === 0) {
    return null;
  }
  const alternation = normalized.map(escapeRegExp).join("|");
  return new RegExp(`(?<![A-Za-z0-9])(?:P-(?:${alternation})|${alternation})-[0-9]+(?![0-9])`, "gu");
}

/** Constructor knobs, kept injectable so tests are deterministic (no wall clock). */
export interface DshSessionTrajectorySourceOptions {
  /** Clock returning epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Freshness window for the active-lease heuristic. Defaults to 5 minutes. */
  readonly activeSessionWindowMs?: number;
  /** Optional configured issue key prefixes (`planning.issue_key_prefixes`). */
  readonly issueKeyPrefixes?: readonly string[];
}

/** Minimal JSON object view used for defensive envelope traversal. */
type JsonRecord = Readonly<Record<string, unknown>>;

/** One DSH JSONL line: `{"type","seq","time"(ms),"data"}` — except the flat `session` row. */
type SessionEventEnvelope = JsonRecord & { readonly type: string };

/** Everything the summary builder needs from one decoded artifact. */
interface TrajectoryArtifact {
  readonly events: readonly SessionEventEnvelope[];
  readonly frameCount: number;
  readonly mtimeMs: number;
  readonly sessionDirName: string;
  readonly workspaceRoot: string;
}

/**
 * Reads DSH session trajectories for one workspace into harvester summaries.
 *
 * Sessions are discovered under
 * `path.join(dshHomeDir ?? $DSH_HOME ?? ~/.dsh, "sessions", encodeDshProjectKey(workspaceRoot))`.
 * Every child directory is a `<sessionId>` whose `session.v4.jsonl.zstd` is decoded frame by
 * frame. Results are sorted by artifact `mtimeMs` descending, then `sessionId` ascending, and
 * `limit` (default `50`) is applied after sorting.
 */
export class DshSessionTrajectorySource implements SessionTrajectorySourceContract {
  private readonly now: () => number;

  private readonly activeSessionWindowMs: number;

  private readonly workRefTokenPattern: RegExp | null;

  constructor(options: DshSessionTrajectorySourceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.activeSessionWindowMs = options.activeSessionWindowMs ?? DEFAULT_ACTIVE_SESSION_WINDOW_MS;
    this.workRefTokenPattern = buildWorkRefTokenPattern(options.issueKeyPrefixes);
    if (!Number.isFinite(this.activeSessionWindowMs) || this.activeSessionWindowMs < 0) {
      throw new RangeError(
        `activeSessionWindowMs must be a finite non-negative number (received ${String(this.activeSessionWindowMs)}).`,
      );
    }
  }

  async scanTrajectories(
    options: SessionTrajectoryScanOptions,
  ): Promise<readonly DshSessionTrajectorySummary[]> {
    const nowMs = this.now();
    const sessionRootDir = path.join(
      resolveDshHome(options.dshHomeDir),
      "sessions",
      encodeDshProjectKey(options.workspaceRoot),
    );
    const sessionDirNames = await listSessionDirectoryNames(sessionRootDir);

    const liveWindowCutoffMs = nowMs - this.activeSessionWindowMs;
    const untilMs = parseIsoMs(options.untilIso);
    // A "live window" protects sessions that may still be flushing; a clearly historical window
    // end (or an unparseable one, treated as absent) does not.
    const harvestingLiveWindow = untilMs === null || untilMs >= liveWindowCutoffMs;
    // `includeIdleAndArchived` opts out of the live-lease heuristic entirely so completed
    // conversations are always harvestable (`D007`, `WOS-45`).
    const includeIdleAndArchived = options.includeIdleAndArchived === true;
    const sinceMtimeMs = options.sinceMtimeMs ?? null;
    const sinceMs = parseIsoMs(options.sinceIso ?? undefined);
    const afterSeqOption = options.afterSeq ?? -1;
    const sessionWatermarks = options.sessionWatermarks ?? {};

    const limit = normalizeLimit(options.limit);
    if (limit === 0) {
      return [];
    }

    const summaries: DshSessionTrajectorySummary[] = [];

    for (const sessionDirName of sessionDirNames) {
      if (options.signal?.aborted === true) {
        throw abortError();
      }

      const sessionDir = path.join(sessionRootDir, sessionDirName);
      const artifactPath = path.join(sessionDir, DSH_SESSION_LOG_FILENAME);

      const artifactStat = await statOrNull(artifactPath);
      if (artifactStat === null || !artifactStat.isFile()) {
        continue;
      }
      if (sinceMtimeMs !== null && artifactStat.mtimeMs <= sinceMtimeMs) {
        continue;
      }

      if (harvestingLiveWindow && !includeIdleAndArchived) {
        const leaseStat = await statOrNull(path.join(sessionDir, DSH_SESSION_LEASE_FILENAME));
        if (leaseStat !== null) {
          const newestMtimeMs = Math.max(artifactStat.mtimeMs, leaseStat.mtimeMs);
          if (newestMtimeMs > liveWindowCutoffMs) {
            // Potentially-live session: omitted while harvesting the live window.
            continue;
          }
        }
      }

      const artifactBytes = await readFileOrNull(artifactPath);
      if (artifactBytes === null) {
        continue;
      }

      let frameCount: number;
      let decodedText: string;
      try {
        const frameScan = scanZstdFrames(artifactBytes);
        if (frameScan.frames.length === 0) {
          // Empty or wholly torn artifact: nothing complete to harvest.
          continue;
        }
        frameCount = frameScan.frames.length;
        decodedText = decompressZstdFrames(artifactBytes, frameScan);
      } catch {
        // Unreadable/unparseable artifact (including real frame corruption) is skipped so one
        // bad session cannot fail the whole best-effort harvest.
        continue;
      }

      const events = parseSessionEvents(decodedText);
      if (events.length === 0) {
        continue;
      }

      // Resolve the session identity up front so a per-session `seq` watermark can be looked up
      // before summarization (`D007`, `WOS-45`).
      const headerEvent = events.find((event) => event.type === "session") ?? null;
      const resolvedSessionId = stringValue(envelopeField(headerEvent, "id")) ?? sessionDirName;
      // `sessionId` narrows the scan to one conversation for incremental distillation. DSH has
      // written both `<uuid>` and `session-<uuid>` directory names, so accept either match.
      if (
        options.sessionId !== undefined &&
        options.sessionId !== resolvedSessionId &&
        options.sessionId !== sessionDirName
      ) {
        continue;
      }
      const perSessionWatermark =
        sessionWatermarks[resolvedSessionId] ?? sessionWatermarks[sessionDirName] ?? -1;
      // Only content strictly above *both* bounds is new; `-1` keeps every event.
      const effectiveAfterSeq = Math.max(afterSeqOption, perSessionWatermark);

      const summary = summarizeTrajectory(
        {
          events,
          frameCount,
          mtimeMs: artifactStat.mtimeMs,
          sessionDirName,
          workspaceRoot: options.workspaceRoot,
        },
        effectiveAfterSeq,
        this.workRefTokenPattern,
      );

      // `sinceIso`: the session must have an event at/after the lower bound.
      if (sinceMs !== null && Date.parse(summary.lastEventAtIso) < sinceMs) {
        continue;
      }
      // `untilIso`: a session born after the window end is outside the window.
      if (untilMs !== null && Date.parse(summary.createdAtIso) > untilMs) {
        continue;
      }

      summaries.push(summary);
    }

    summaries.sort((left, right) => {
      if (right.mtimeMs !== left.mtimeMs) {
        return right.mtimeMs - left.mtimeMs;
      }
      return compareCodeUnits(left.sessionId, right.sessionId);
    });

    return summaries.slice(0, limit);
  }
}

/* -------------------------------------------------------------------------------------------- */
/* DSH home + filesystem helpers                                                                 */
/* -------------------------------------------------------------------------------------------- */

/** Resolves the DSH home root: explicit override, then `$DSH_HOME`, then `~/.dsh`. */
function resolveDshHome(dshHomeDir: string | undefined): string {
  if (dshHomeDir !== undefined && dshHomeDir.length > 0) {
    return dshHomeDir;
  }
  const envHome = process.env["DSH_HOME"];
  if (envHome !== undefined && envHome.length > 0) {
    return envHome;
  }
  return path.join(os.homedir(), ".dsh");
}

/** Lists session directories, treating a missing project directory as "no sessions". */
async function listSessionDirectoryNames(sessionRootDir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(sessionRootDir, { withFileTypes: true });
  } catch (error) {
    if (isMissingPathError(error)) {
      return [];
    }
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => compareCodeUnits(left, right));
}

/** `stat` that yields `null` for an absent path but rethrows every other filesystem error. */
async function statOrNull(candidatePath: string): Promise<Stats | null> {
  try {
    return await fs.stat(candidatePath);
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }
}

/** `readFile` that yields `null` for an absent path but rethrows every other filesystem error. */
async function readFileOrNull(candidatePath: string): Promise<Uint8Array | null> {
  try {
    return await fs.readFile(candidatePath);
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }
}

function isMissingPathError(error: unknown): boolean {
  const code = asRecord(error)?.["code"];
  return code === "ENOENT" || code === "ENOTDIR";
}

/** ISO timestamp → epoch ms, or `null` when absent (unparseable values are treated as absent). */
function parseIsoMs(value: string | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_SESSION_LIMIT;
  }
  return Math.max(0, Math.floor(limit));
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** An `AbortError` (as Node's own APIs raise) for cancellation between sessions. */
function abortError(): Error {
  const error = new Error("DSH session trajectory scan aborted.");
  error.name = "AbortError";
  return error;
}

/* -------------------------------------------------------------------------------------------- */
/* Defensive JSON envelope helpers                                                               */
/* -------------------------------------------------------------------------------------------- */

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Reads a field DSH writes either flat on the `session` row (`id`, `createdAt`, ...) or nested in
 * `data` on every later event. Top-level flat fields win so the v4 header row needs no special
 * case.
 */
function envelopeField(event: SessionEventEnvelope | null, key: string): unknown {
  if (event === null) {
    return undefined;
  }
  const data = asRecord(event.data);
  if (data !== null && key in data) {
    return data[key];
  }
  return event[key];
}

/** Parses one JSON object per line, silently skipping blank/malformed lines. */
function parseSessionEvents(decodedText: string): SessionEventEnvelope[] {
  const events: SessionEventEnvelope[] = [];
  for (const line of decodedText.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const record = asRecord(parsed);
    if (record === null) {
      continue;
    }
    const type = record["type"];
    if (typeof type !== "string" || type.length === 0) {
      continue;
    }
    events.push(record as SessionEventEnvelope);
  }
  return events;
}

/* -------------------------------------------------------------------------------------------- */
/* Summary extraction                                                                           */
/* -------------------------------------------------------------------------------------------- */

function summarizeTrajectory(
  artifact: TrajectoryArtifact,
  afterSeq = -1,
  workRefTokenPattern: RegExp | null = buildWorkRefTokenPattern(),
): DshSessionTrajectorySummary {
  const { events, frameCount, mtimeMs, sessionDirName, workspaceRoot } = artifact;

  const sessionEvent = events.find((event) => event.type === "session") ?? null;

  const sessionId = stringValue(envelopeField(sessionEvent, "id")) ?? sessionDirName;
  const cwd = stringValue(envelopeField(sessionEvent, "cwd")) ?? workspaceRoot;
  const rawOrigin = stringValue(envelopeField(sessionEvent, "origin"));
  const origin: DshSessionOrigin =
    rawOrigin !== null && (DSH_SESSION_ORIGINS as readonly string[]).includes(rawOrigin)
      ? (rawOrigin as DshSessionOrigin)
      : "unknown";
  const parentSessionId = stringValue(envelopeField(sessionEvent, "parentSession"));

  let firstEventTimeMs: number | null = null;
  let lastEventTimeMs: number | null = null;
  for (const event of events) {
    const timeMs = finiteNumber(event["time"]);
    if (timeMs === null) {
      continue;
    }
    if (firstEventTimeMs === null) {
      firstEventTimeMs = timeMs;
    }
    if (lastEventTimeMs === null || timeMs > lastEventTimeMs) {
      lastEventTimeMs = timeMs;
    }
  }

  const createdAtMs =
    finiteNumber(envelopeField(sessionEvent, "createdAt")) ?? firstEventTimeMs ?? mtimeMs;
  const lastEventAtMs = lastEventTimeMs ?? mtimeMs;

  const title = extractTitle(events);
  const { providerId, modelId } = extractProviderAndModel(events);
  const { completedTurnCount, interruptedTurnCount } = countTurns(events);
  const toolErrorExcerpts = extractToolErrorExcerpts(events);
  const toolExecutionEvents = collectDshToolExecutionEvents(events, workspaceRoot);
  const toolTransitionReceipts = extractToolTransitionReceipts(toolExecutionEvents, {
    harnessId: "dsh",
    sessionId,
    afterSeq,
  });

  const referencedPaths = new Set<string>();
  const referencedWorkRefs = new Set<string>();
  const escalationExcerpts: string[] = [];
  const seenEscalations = new Set<string>();

  for (const event of events) {
    const stringValues: string[] = [];
    collectStringValues(event, stringValues);

    for (const value of stringValues) {
      if (escalationExcerpts.length < MAX_EXCERPTS && value.includes(ESCALATION_MARKER)) {
        const snippet = escalationSnippet(value);
        if (snippet !== null && !seenEscalations.has(snippet)) {
          seenEscalations.add(snippet);
          escalationExcerpts.push(snippet);
        }
      }
      collectReferencedPaths(value, referencedPaths);
      collectReferencedWorkRefs(value, referencedWorkRefs, workRefTokenPattern);
    }
  }

  return {
    sessionId,
    cwd,
    origin,
    parentSessionId,
    title,
    providerId,
    modelId,
    createdAtIso: new Date(createdAtMs).toISOString(),
    lastEventAtIso: new Date(lastEventAtMs).toISOString(),
    mtimeMs,
    frameCount,
    eventCount: events.length,
    completedTurnCount,
    interruptedTurnCount,
    toolErrorExcerpts,
    escalationExcerpts,
    referencedPaths: [...referencedPaths].sort(compareCodeUnits).slice(0, MAX_REFERENCED_PATHS),
    referencedWorkRefs: [...referencedWorkRefs].sort(compareCodeUnits),
    humanTurns: extractHumanTurns(events, afterSeq, lastEventAtMs),
    assistantConclusions: extractAssistantConclusions(events, afterSeq),
    sessionWatermarkSeq: maxEventSeq(events),
    ...(toolTransitionReceipts.length > 0 ? { toolTransitionReceipts } : {}),
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Human turns & assistant turn conclusions (`D007`, `WOS-45`)                                   */
/* -------------------------------------------------------------------------------------------- */

/** Highest DSH event `seq` in the artifact (`-1` when no event carries a numeric `seq`). */
function maxEventSeq(events: readonly SessionEventEnvelope[]): number {
  let highest = -1;
  for (const event of events) {
    const seq = finiteNumber(event["seq"]);
    if (seq !== null && Math.trunc(seq) > highest) {
      highest = Math.trunc(seq);
    }
  }
  return highest;
}

/**
 * Whether one `user/message` `source` frame represents genuine human steering.
 *
 * Frames without any `source` metadata predate Sprint 4 instrumentation, so they are treated as
 * human rather than silently dropping the only conversational signal the session carries.
 */
function isHumanUserMessageSource(source: JsonRecord | null): boolean {
  if (source === null) {
    return true;
  }
  const form = stringValue(source["form"]);
  if (form !== null && form.length > 0) {
    return false;
  }
  const kind = stringValue(source["kind"]);
  if (kind === null || kind.length === 0) {
    return true;
  }
  if (isIgnoredDshUserMessageSourceKind(kind) || DSH_INJECTED_USER_MESSAGE_SOURCE_KINDS.has(kind)) {
    return false;
  }
  return kind === "user";
}

/**
 * Joins only the `type: "text"` parts of a message content array.
 *
 * Assistant messages interleave `reasoning` and `tool-call` blocks; only visible `text` blocks are
 * conversation content. User messages are entirely `text` parts, so the same helper serves both.
 */
function visibleMessageText(content: unknown): string {
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    const record = asRecord(part);
    if (record === null || record["type"] !== "text") {
      continue;
    }
    const text = stringValue(record["text"]);
    if (text !== null && text.trim().length > 0) {
      parts.push(text);
    }
  }
  return parts.join("\n").trim();
}

/**
 * Real human `user/message` turns, excluding `<system-reminder>` blocks and machine-injected
 * `source.kind` frames (`D007`). `afterSeq` is an exclusive lower bound for incremental
 * distillation; the highest `MAX_HUMAN_TURNS` turns are retained.
 */
function extractHumanTurns(
  events: readonly SessionEventEnvelope[],
  afterSeq: number,
  fallbackTimeMs: number,
): DshHumanMessageExcerpt[] {
  const turns: DshHumanMessageExcerpt[] = [];
  for (const event of events) {
    if (event.type !== "user/message") {
      continue;
    }
    const seq = finiteNumber(event["seq"]);
    if (seq === null || Math.trunc(seq) <= afterSeq) {
      continue;
    }
    const data = asRecord(event["data"]);
    if (data === null) {
      continue;
    }
    if (!isHumanUserMessageSource(asRecord(data["source"]))) {
      continue;
    }
    const text = stripSystemReminderBlocks(visibleMessageText(data["content"]));
    if (text.length === 0) {
      continue;
    }
    turns.push({
      seq: Math.trunc(seq),
      timestampIso: new Date(finiteNumber(event["time"]) ?? fallbackTimeMs).toISOString(),
      text: truncateText(text, MAX_HUMAN_TURN_CHARS),
    });
  }
  return turns.slice(-MAX_HUMAN_TURNS);
}

/**
 * Final visible `assistant/message` conclusion per completed turn (`D007`).
 *
 * DSH writes exactly one `assistant/message` per `turn:step`; the last text-bearing message of a
 * turn is that turn's conclusion. Messages whose `turn` is absent are keyed by their own `seq` so
 * they never collapse into a single bucket.
 */
function extractAssistantConclusions(
  events: readonly SessionEventEnvelope[],
  afterSeq: number,
): string[] {
  const byTurn = new Map<string, { readonly seq: number; readonly text: string }>();
  for (const event of events) {
    if (event.type !== "assistant/message") {
      continue;
    }
    const seq = finiteNumber(event["seq"]);
    if (seq === null || Math.trunc(seq) <= afterSeq) {
      continue;
    }
    const data = asRecord(event["data"]);
    if (data === null) {
      continue;
    }
    const message = asRecord(data["message"]);
    if (message === null) {
      continue;
    }
    const text = visibleMessageText(message["content"]);
    if (text.length === 0) {
      continue;
    }
    const turn = finiteNumber(data["turn"]);
    const key = turn === null ? `seq:${String(Math.trunc(seq))}` : `turn:${String(Math.trunc(turn))}`;
    const existing = byTurn.get(key);
    if (existing !== undefined && existing.seq > Math.trunc(seq)) {
      continue;
    }
    byTurn.set(key, {
      seq: Math.trunc(seq),
      text: truncateText(text, MAX_ASSISTANT_CONCLUSION_CHARS),
    });
  }

  const conclusions: string[] = [];
  for (const entry of byTurn.values()) {
    if (conclusions.length > 0 && conclusions[conclusions.length - 1] === entry.text) {
      continue;
    }
    conclusions.push(entry.text);
  }
  return conclusions.slice(-MAX_ASSISTANT_CONCLUSIONS);
}

/** Last `session/title` title wins (DSH re-titles sessions as context accumulates). */
function extractTitle(events: readonly SessionEventEnvelope[]): string | null {
  let title: string | null = null;
  for (const event of events) {
    if (event.type !== "session/title") {
      continue;
    }
    const data = asRecord(event.data);
    title = stringValue(data?.["title"]) ?? stringValue(event["title"]) ?? title;
  }
  return title;
}

interface ProviderModelFields {
  readonly providerId: string | null;
  readonly modelId: string | null;
}

/**
 * Provider/model last-observed scan over `model/selection`, `request/header`, and assistant
 * message `source` records. The real artifact nests them at `data.header.config` for
 * `request/header` and `data.message.source` for assistant messages, so both are handled.
 */
function extractProviderAndModel(events: readonly SessionEventEnvelope[]): ProviderModelFields {
  let providerId: string | null = null;
  let modelId: string | null = null;

  for (const event of events) {
    const fields = providerModelFromEvent(event);
    if (fields === null) {
      continue;
    }
    if (fields.providerId !== null) {
      providerId = fields.providerId;
    }
    if (fields.modelId !== null) {
      modelId = fields.modelId;
    }
  }

  return { providerId, modelId };
}

function providerModelFromEvent(event: SessionEventEnvelope): ProviderModelFields | null {
  const data = asRecord(event.data);
  if (data === null) {
    return null;
  }
  switch (event.type) {
    case "model/selection":
      return pairFromRecord(data);
    case "request/header": {
      const header = asRecord(data["header"]);
      return (
        pairFromRecord(asRecord(header?.["config"])) ??
        pairFromRecord(asRecord(data["config"])) ??
        pairFromRecord(header) ??
        pairFromRecord(data)
      );
    }
    case "assistant/message": {
      const message = asRecord(data["message"]);
      return pairFromRecord(asRecord(message?.["source"]) ?? asRecord(data["source"]));
    }
    default:
      return null;
  }
}

function pairFromRecord(record: JsonRecord | null): ProviderModelFields | null {
  if (record === null) {
    return null;
  }
  const providerId = stringValue(record["provider"]);
  const modelId = stringValue(record["model"]);
  return providerId === null && modelId === null ? null : { providerId, modelId };
}

interface TurnCounts {
  readonly completedTurnCount: number;
  readonly interruptedTurnCount: number;
}

/**
 * Counts completed vs interrupted turns by turn id.
 *
 * `turn/end.reason.kind === "completed"` is the only completed outcome; every other reason is
 * interrupted, and a `turn/start` that never receives a `turn/end` (killed session) is
 * interrupted too.
 */
function countTurns(events: readonly SessionEventEnvelope[]): TurnCounts {
  const startedTurns = new Set<string>();
  const endedTurns = new Map<string, string>();

  for (const [index, event] of events.entries()) {
    if (event.type !== "turn/start" && event.type !== "turn/end") {
      continue;
    }
    const data = asRecord(event.data);
    const turn = data?.["turn"];
    const turnKey =
      typeof turn === "number" || typeof turn === "string" ? String(turn) : `#${String(index)}`;

    if (event.type === "turn/start") {
      startedTurns.add(turnKey);
    } else {
      const reason = asRecord(data?.["reason"]);
      endedTurns.set(turnKey, stringValue(reason?.["kind"]) ?? "unknown");
    }
  }

  let completedTurnCount = 0;
  let interruptedTurnCount = 0;
  for (const kind of endedTurns.values()) {
    if (kind === "completed") {
      completedTurnCount += 1;
    } else {
      interruptedTurnCount += 1;
    }
  }
  for (const turnKey of startedTurns) {
    if (!endedTurns.has(turnKey)) {
      interruptedTurnCount += 1;
    }
  }

  return { completedTurnCount, interruptedTurnCount };
}

/**
 * Compact failed `tool/result` excerpts, prefixed with the originating tool name when the
 * matching `tool/call` was seen. Deduplicated, capped at 10, in event order.
 */
function extractToolErrorExcerpts(events: readonly SessionEventEnvelope[]): string[] {
  const toolNameByCallId = new Map<string, string>();
  const excerpts: string[] = [];
  const seen = new Set<string>();

  for (const event of events) {
    const data = asRecord(event.data);
    if (data === null) {
      continue;
    }

    if (event.type === "tool/call") {
      const callId = stringValue(data["callId"]);
      const name = stringValue(data["name"]);
      if (callId !== null && name !== null) {
        toolNameByCallId.set(callId, name);
      }
      continue;
    }

    if (event.type !== "tool/result") {
      continue;
    }

    const message = asRecord(data["message"]);
    if (message === null || message["isError"] !== true) {
      continue;
    }

    const source = asRecord(message["source"]);
    const callId = stringValue(source?.["callId"]) ?? stringValue(data["toolCallId"]);
    const toolName = callId !== null ? toolNameByCallId.get(callId) ?? null : null;

    const body =
      compactText(messageContentText(message["content"])) ||
      compactText(errorMessageText(data)) ||
      "tool call failed";

    const excerpt = buildExcerpt(toolName, body);
    if (seen.has(excerpt)) {
      continue;
    }
    seen.add(excerpt);
    excerpts.push(excerpt);
    if (excerpts.length >= MAX_EXCERPTS) {
      break;
    }
  }

  return excerpts;
}

/**
 * Normalizes DSH `tool/call` + `tool/result` pairs into {@link ToolExecutionEvent} records so the
 * shared transition extractor can emit compact `(fail -> fix -> pass)` receipts (`WOS-205`).
 */
function collectDshToolExecutionEvents(
  events: readonly SessionEventEnvelope[],
  workspaceRoot: string,
): ToolExecutionEvent[] {
  const calls = new Map<
    string,
    { readonly toolName: string; readonly command?: string; readonly targetPath?: string }
  >();
  const out: ToolExecutionEvent[] = [];

  for (const event of events) {
    const data = asRecord(event.data);
    if (data === null) {
      continue;
    }

    if (event.type === "tool/call") {
      const callId = stringValue(data["callId"]);
      const toolName = stringValue(data["name"]);
      if (callId !== null && toolName !== null) {
        const rawArgs = data["arguments"];
        const command = extractCommandFromToolArgs(rawArgs);
        const touched = extractTouchedPathsFromValues([rawArgs], workspaceRoot, 1);
        calls.set(callId, {
          toolName,
          ...(command !== undefined ? { command } : {}),
          ...(touched[0] !== undefined ? { targetPath: touched[0] } : {}),
        });
      }
      continue;
    }

    if (event.type !== "tool/result") {
      continue;
    }

    const seq = finiteNumber(event["seq"]);
    if (seq === null) {
      continue;
    }
    const message = asRecord(data["message"]);
    const source = asRecord(message?.["source"]);
    const callId = stringValue(source?.["callId"]) ?? stringValue(data["toolCallId"]);
    const callMeta = callId !== null ? calls.get(callId) : undefined;
    const toolName = callMeta?.toolName ?? "tool";
    const isError =
      message?.["isError"] === true ||
      data["ok"] === false ||
      (data["error"] !== undefined && data["error"] !== null);
    const body =
      messageContentText(message?.["content"]) ||
      messageContentText(data["content"]) ||
      errorMessageText(data);

    out.push({
      seq: Math.trunc(seq),
      toolName,
      ...(callMeta?.command !== undefined ? { command: callMeta.command } : {}),
      ...(callMeta?.targetPath !== undefined ? { targetPath: callMeta.targetPath } : {}),
      status: isError ? "fail" : "pass",
      outputText: body,
      ...(isEditToolName(toolName) ? { isEdit: true } : {}),
    });
  }

  return out;
}

/** Joins the `text` parts of a message content array (tool results and assistant messages). */
function messageContentText(content: unknown): string {
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    const record = asRecord(part);
    if (record === null) {
      continue;
    }
    const text = stringValue(record["text"]);
    if (text !== null) {
      parts.push(text);
    }
  }
  return parts.join("\n");
}

/** Fallback for a tool result's `data.error` (`string` or `{message}`). */
function errorMessageText(data: JsonRecord): string {
  const error = data["error"];
  const direct = stringValue(error);
  if (direct !== null) {
    return direct;
  }
  const record = asRecord(error);
  return record === null ? "" : stringValue(record["message"]) ?? "";
}

/** `name: body`, compacted and hard-capped at 240 characters. */
function buildExcerpt(name: string | null, body: string): string {
  const prefix = name === null ? "" : `${name}: `;
  return `${prefix}${truncateText(body, Math.max(1, MAX_EXCERPT_CHARS - prefix.length))}`;
}

/** Collapses whitespace runs and trims, leaving a single-line excerpt. */
function compactText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/** Truncates with a trailing ellipsis so the result never exceeds `maxChars`. */
function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

/**
 * Extracts a `[NEEDS FRONTIER]` snippet (≤240 chars) from one string value, keeping the marker
 * inside the window.
 */
function escalationSnippet(value: string): string | null {
  const normalized = compactText(value);
  const markerIndex = normalized.indexOf(ESCALATION_MARKER);
  if (markerIndex < 0) {
    return null;
  }
  let start = Math.max(0, markerIndex - ESCALATION_CONTEXT_BEFORE);
  if (start + MAX_EXCERPT_CHARS > normalized.length) {
    start = Math.max(0, normalized.length - MAX_EXCERPT_CHARS);
  }
  return normalized.slice(start, start + MAX_EXCERPT_CHARS);
}

/** Recursively collects every string value of an event (message text, tool arguments, ...). */
function collectStringValues(value: unknown, into: string[], depth = 0): void {
  if (depth > 16) {
    return;
  }
  if (typeof value === "string") {
    into.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStringValues(item, into, depth + 1);
    }
    return;
  }
  const record = asRecord(value);
  if (record === null) {
    return;
  }
  for (const item of Object.values(record)) {
    collectStringValues(item, into, depth + 1);
  }
}

/** Adds normalized workspace-relative POSIX path tokens, rejecting `..` escapes and punctuation. */
function collectReferencedPaths(value: string, into: Set<string>): void {
  for (const match of value.matchAll(WORKSPACE_PATH_PATTERN)) {
    const candidate = match[0].replace(TRAILING_PUNCTUATION, "").replace(/\/+$/u, "");
    if (candidate.length === 0 || candidate.split("/").includes("..")) {
      continue;
    }
    into.add(candidate);
  }
}

/**
 * Adds canonical work refs: explicit `linear://...` URIs are preserved, bare
 * `WOS-<n>` / `WIZ-<n>` / `P-WOS-<n>` identifiers become `linear://...` URIs.
 */
function collectReferencedWorkRefs(
  value: string,
  into: Set<string>,
  workRefTokenPattern: RegExp | null,
): void {
  for (const match of value.matchAll(LINEAR_URI_PATTERN)) {
    const uri = match[0].replace(TRAILING_PUNCTUATION, "");
    if (uri.length > "linear://".length) {
      into.add(uri);
    }
  }
  if (workRefTokenPattern !== null) {
    workRefTokenPattern.lastIndex = 0;
    for (const match of value.matchAll(workRefTokenPattern)) {
      into.add(`linear://${match[0]}`);
    }
  }
}
