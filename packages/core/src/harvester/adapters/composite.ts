/**
 * `CompositeSessionTrajectorySource` (`D015`, `WOS-99`).
 *
 * Fans one harvester scan out across every enabled `SessionTranscriptAdapter` (DSH, Antigravity,
 * Claude Code, Codex) and normalizes each `IncrementalSessionSlice` back into the locked
 * `DshSessionTrajectorySummary` the Sweeper and `DailyHarvester` already consume.
 *
 * DSH keeps a native-summary fast path: an adapter that can produce faithful summaries directly
 * (currently only `DshSessionTranscriptAdapter`, wrapping the pre-`D015` decoder) is asked for them
 * instead of round-tripping through a slice, so existing DSH harvester output is unchanged.
 *
 * Everything here is strictly offline and zero-dependency (`D013`, `D014`); a missing harness
 * directory, an unreadable transcript, or a malformed row never fails the aggregate scan.
 */

import type {
  DiscoveredSessionArtifact,
  DshSessionTrajectorySummary,
  IncrementalSessionSlice,
  SessionTrajectoryScanOptions,
  SessionTrajectorySourceContract,
  SessionTranscriptAdapter,
} from "../../contracts/index.js";
import type { SummarizingTranscriptAdapter } from "./dsh.js";
import { AntigravityTranscriptAdapter } from "./antigravity.js";
import { ClaudeCodeTranscriptAdapter } from "./claude-code.js";
import { CodexTranscriptAdapter } from "./codex.js";
import { CursorTranscriptAdapter } from "./cursor.js";
import { DshSessionTranscriptAdapter } from "./dsh.js";

/** Default per-scan session ceiling (matches `DshSessionTrajectorySource`). */
const DEFAULT_SESSION_LIMIT = 50;

/** Constructor knobs (tests inject a deterministic adapter list). */
export interface CompositeSessionTrajectorySourceOptions {
  /** Adapters to fan out over; defaults to all four supported harnesses. */
  readonly adapters?: readonly SessionTranscriptAdapter[];
  /**
   * Optional harness home directory (`~` override) forwarded to every adapter's discovery.
   * Production leaves this unset so each adapter resolves its own vendor root; tests and
   * non-standard installations pin it.
   */
  readonly homeDir?: string;
}

/** Returns `true` when an adapter exposes native, faithful harvester summaries. */
function isSummarizingAdapter(
  adapter: SessionTranscriptAdapter,
): adapter is SummarizingTranscriptAdapter {
  return typeof (adapter as Partial<SummarizingTranscriptAdapter>).scanTrajectories === "function";
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    const error = new Error("composite trajectory scan aborted");
    error.name = "AbortError";
    throw error;
  }
}

/**
 * Server-side default adapter order. DSH first so a same-named session never shadows the host
 * transcript, then the four external harnesses with stable local transcript adapters.
 */
export function defaultTranscriptAdapters(): readonly SessionTranscriptAdapter[] {
  return [
    new DshSessionTranscriptAdapter(),
    new AntigravityTranscriptAdapter(),
    new ClaudeCodeTranscriptAdapter(),
    new CodexTranscriptAdapter(),
    new CursorTranscriptAdapter(),
  ];
}

/** Converts one decoded slice into the locked harvester summary shape. */
export function summaryFromIncrementalSlice(
  artifact: DiscoveredSessionArtifact,
  slice: IncrementalSessionSlice,
): DshSessionTrajectorySummary {
  const humanTurns = slice.humanTurns.length;
  return {
    sessionId: slice.sessionId,
    cwd: slice.workspaceRoot,
    origin: "user",
    parentSessionId: null,
    title: slice.title,
    providerId: null,
    modelId: null,
    createdAtIso: artifact.createdAtIso,
    lastEventAtIso: artifact.lastEventAtIso,
    mtimeMs: artifact.mtimeMs,
    frameCount: 0,
    eventCount: slice.turns.length,
    completedTurnCount: humanTurns,
    interruptedTurnCount: 0,
    toolErrorExcerpts: slice.toolErrorExcerpts,
    escalationExcerpts: slice.escalationExcerpts,
    referencedPaths: slice.referencedPaths,
    referencedWorkRefs: slice.referencedWorkRefs,
    humanTurns: slice.humanTurns,
    assistantConclusions: slice.assistantConclusions,
    sessionWatermarkSeq: slice.watermarkSeq,
    ...(slice.toolTransitionReceipts !== undefined && slice.toolTransitionReceipts.length > 0
      ? { toolTransitionReceipts: slice.toolTransitionReceipts }
      : {}),
  };
}

/** Reports one adapter's outcome without letting a single failure poison the aggregate scan. */
async function collectAdapterSummaries(
  adapter: SessionTranscriptAdapter,
  options: SessionTrajectoryScanOptions,
  homeDir: string | undefined,
): Promise<readonly DshSessionTrajectorySummary[]> {
  throwIfAborted(options.signal);
  if (isSummarizingAdapter(adapter)) {
    // DSH's native source takes `dshHomeDir`; a composite-level `homeDir` override applies to it.
    if (adapter.harnessId === "dsh" && options.dshHomeDir === undefined && homeDir !== undefined) {
      return adapter.scanTrajectories({ ...options, dshHomeDir: homeDir });
    }
    return adapter.scanTrajectories(options);
  }

  const limit = options.limit ?? DEFAULT_SESSION_LIMIT;
  const discovered = await adapter.discoverSessions({
    workspaceRoot: options.workspaceRoot,
    ...(options.sinceMtimeMs === undefined ? {} : { sinceMtimeMs: options.sinceMtimeMs }),
    ...(options.sinceIso === undefined ? {} : { sinceIso: options.sinceIso }),
    ...(options.untilIso === undefined ? {} : { untilIso: options.untilIso }),
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    limit,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(homeDir === undefined ? {} : { homeDir }),
  });

  const summaries: DshSessionTrajectorySummary[] = [];
  for (const artifact of discovered) {
    throwIfAborted(options.signal);
    const afterSeq =
      options.sessionWatermarks?.[artifact.sessionId] ?? options.afterSeq ?? -1;
    const slice = await adapter.readIncrementalSlice(artifact, afterSeq, options.signal);
    if (slice.turns.length === 0 && slice.watermarkSeq <= afterSeq) {
      // No new events since the caller's watermark: nothing to distill for this session.
      continue;
    }
    summaries.push(summaryFromIncrementalSlice(artifact, slice));
  }
  return summaries;
}

/**
 * Aggregate `SessionTrajectorySourceContract` over every supported harness.
 *
 * @example
 * ```ts
 * const source = new CompositeSessionTrajectorySource();
 * const sessions = await source.scanTrajectories({ workspaceRoot, limit: 25 });
 * ```
 */
export class CompositeSessionTrajectorySource implements SessionTrajectorySourceContract {
  private readonly adapters: readonly SessionTranscriptAdapter[];

  private readonly homeDir: string | undefined;

  constructor(options: CompositeSessionTrajectorySourceOptions = {}) {
    this.adapters = options.adapters ?? defaultTranscriptAdapters();
    this.homeDir = options.homeDir;
  }

  /** Enabled adapter ids, in scan order (useful for diagnostics/tests). */
  get harnessIds(): readonly string[] {
    return this.adapters.map((adapter) => adapter.harnessId);
  }

  async scanTrajectories(
    options: SessionTrajectoryScanOptions,
  ): Promise<readonly DshSessionTrajectorySummary[]> {
    const merged = new Map<string, DshSessionTrajectorySummary>();
    for (const adapter of this.adapters) {
      let adapterSummaries: readonly DshSessionTrajectorySummary[];
      try {
        adapterSummaries = await collectAdapterSummaries(adapter, options, this.homeDir);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw error;
        }
        // A broken harness installation must not fail the whole harvest.
        continue;
      }
      for (const summary of adapterSummaries) {
        merged.set(`${adapter.harnessId}:${summary.sessionId}`, summary);
      }
    }

    const sinceMs =
      options.sinceIso === undefined || options.sinceIso === null ? null : Date.parse(options.sinceIso);
    const untilMs = options.untilIso === undefined ? null : Date.parse(options.untilIso);
    const filtered = [...merged.values()].filter((summary) => {
      if (sinceMs !== null && Number.isFinite(sinceMs) && Date.parse(summary.lastEventAtIso) < sinceMs) {
        return false;
      }
      if (untilMs !== null && Number.isFinite(untilMs) && Date.parse(summary.createdAtIso) > untilMs) {
        return false;
      }
      return true;
    });

    const limit = Math.max(0, options.limit ?? DEFAULT_SESSION_LIMIT);
    return filtered
      .sort((left, right) =>
        left.mtimeMs === right.mtimeMs
          ? left.sessionId < right.sessionId
            ? -1
            : left.sessionId > right.sessionId
              ? 1
              : 0
          : right.mtimeMs - left.mtimeMs,
      )
      .slice(0, limit);
  }
}

/** Convenience factory mirroring the other harvester constructors. */
export function createCompositeSessionTrajectorySource(
  options: CompositeSessionTrajectorySourceOptions = {},
): CompositeSessionTrajectorySource {
  return new CompositeSessionTrajectorySource(options);
}
