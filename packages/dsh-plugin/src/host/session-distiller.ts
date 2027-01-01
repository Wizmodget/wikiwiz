/**
 * DSH thin-wrapper session distiller (`D015` / `WOS-101`, `src/host/session-distiller.ts`).
 *
 * The distillation engine itself is host-neutral: `@wikiwiz/runtime`'s
 * {@link createHostNeutralSessionDistiller} owns watermarking, `4,000`/`1,600` char clipping,
 * `<= 12,000`-char batching, `ctx.llm` calls, `D003`-safe capture, and retry semantics (`D008`).
 * This module is the **Cordis adapter** around it, and owns only the DSH-specific edges:
 *
 * 1. **Trigger** — every `turn/end` event enqueues one incremental checkpoint per session.
 *    Checkpoints are chained (never concurrent) and coalesced, so a burst of turns costs one
 *    distil pass, not one per turn.
 * 2. **DSH event extraction** — `user/message` / `assistant/message` records become canonical
 *    {@link IncrementalSessionSlice} turns. `<system-reminder>` frames and DSH-injected instruction
 *    notices (`DshIgnoredUserMessageSourceKind`) are stripped; assistant conclusions keep only the
 *    final non-interrupted message per turn; `session.seq` exclusive-with-`log.length` semantics are
 *    probed through `eventAt` so no turn is skipped (`WOS-50`).
 * 3. **Session scope** — a session running inside `.worktrees/wos-*` resolves to the canonical
 *    primary vault (`D008`, `WOS-53`) so its watermark lands in the primary `telemetry.sqlite`
 *    instead of fragmenting per worktree. Subagent sessions never contribute human steering.
 *
 * Failure policy is the engine's: a missing LLM route or unparseable completion leaves the
 * watermark untouched so the next checkpoint retries, and the watermark only advances after every
 * batch in the checkpoint settles cleanly. Capture and persistence failures stay benign.
 */

import {
  isIgnoredDshUserMessageSourceKind,
  stripSystemReminderBlocks,
} from "@wikiwiz/core";
import type {
  CanonicalSessionTurn,
  CanonicalVaultRootResolver,
  DshHumanMessageExcerpt,
  IncrementalSessionSlice,
  ProposalProducerTier,
} from "@wikiwiz/core";

import {
  clipSessionDistillationText,
  SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS,
  SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS,
} from "../contracts/host-prompts.js";
import type {
  DshDisposer,
  DshHostContext,
  DshSessionEventRecord,
  DshSessionHandle,
} from "../contracts/dsh-sdk.js";
import type { WikiWizCaptureKind } from "../contracts/rpc.js";
import {
  createHostNeutralSessionDistiller,
  resolveCanonicalWorkspaceRoot,
} from "@wikiwiz/runtime";
import type {
  HostNeutralDistillerOptions,
  WikiWizLlmAdapter,
  WorkspaceRuntime,
} from "@wikiwiz/runtime";
import type { WikiWizAiSettingsStore } from "./ai-settings.js";

/** Maximum events scanned in one checkpoint pass (older events stay behind the watermark). */
const MAX_EVENTS_PER_SCAN = 2_000 as const;

/** A captured item receipt returned to callers and tests. */
export interface SessionDistilledCaptureReceipt {
  readonly title: string;
  readonly kind: WikiWizCaptureKind;
  readonly outcome: "saved-exploratory-note" | "staged-proposal";
  readonly nodeId: string;
  readonly relativePath: string;
  readonly proposalId?: string;
}

/** Outcome of one incremental distillation checkpoint. */
export interface SessionDistillationResult {
  readonly sessionId: string;
  readonly workspacePath: string;
  readonly distilled: boolean;
  readonly reason?:
    | "no-workspace"
    | "no-llm"
    | "no-new-events"
    | "routine"
    | "unparseable"
    | "captured"
    /** `D010` `Auto-capture from chats` is off: watermark advanced, zero `ctx.llm` calls. */
    | "disabled";
  /** Inclusive highest event `seq` now covered by the watermark. */
  readonly watermarkSeq: number;
  readonly captured: readonly SessionDistilledCaptureReceipt[];
}

export interface WikiWizSessionDistillerOptions {
  /** Opens a canonical `git-ref` (`refs/heads/main`) runtime for one workspace path. */
  readonly openRuntime: (workspacePath: string) => WorkspaceRuntime;
  /** `ctx.llm` adapter; `isAvailable() === false` disables distillation without failing. */
  readonly llm: WikiWizLlmAdapter;
  /** Producer identity recorded on staged proposals (defaults to `dsh-session-distiller`). */
  readonly producerId?: string;
  /** Producer cognitive posture recorded on staged proposals. */
  readonly modelTier?: ProposalProducerTier;
  /** Maximum items distilled per LLM batch (default 3, clamped to 1..5). */
  readonly maxItems?: number;
  /**
   * Optional canonical primary-vault resolver (`D008`). Defaults to the installed
   * `@wikiwiz/core` provider's `resolveCanonicalVaultRoot`, so a subagent working inside
   * `.worktrees/wos-*` still records its watermark in the primary vault's `telemetry.sqlite`.
   */
  readonly resolveCanonicalVaultRoot?: CanonicalVaultRootResolver;
  /**
   * Shared `ai.settings` store (`D010`, `WOS-64`). When `Auto-capture from chats` is `false` the
   * checkpoint advances the session watermark and returns `reason: "disabled"` **without** opening
   * a workspace runtime or making a single `ctx.llm` call, so re-enabling later never replays the
   * historical turns that accrued while it was off.
   */
  readonly aiSettings?: Pick<WikiWizAiSettingsStore, "isAutoCaptureEnabled"> &
    Partial<Pick<WikiWizAiSettingsStore, "resolveEffectiveSelection">>;
  /** Optional callback fired after a `turn/end` checkpoint settles (`D023` §6 idle auto-sweep). */
  readonly onTurnSettled?: (workspacePath: string) => void;
  /** Optional diagnostic sink; never throws. */
  readonly warn?: (message: string, error?: unknown) => void;
}

export interface WikiWizSessionDistillerRuntime {
  /** Feeds one Host `session/event` into the distiller. Only `turn/end` schedules work. */
  handleSessionEvent(session: DshSessionHandle, event: DshSessionEventRecord): void;
  /** Runs one checkpoint immediately (tests, archive hooks, disposal flushes). */
  distillSession(session: DshSessionHandle): Promise<SessionDistillationResult>;
  /** Awaits every queued checkpoint. */
  flush(): Promise<void>;
  reset(): void;
}

function safeWarn(
  options: WikiWizSessionDistillerOptions,
  message: string,
  error?: unknown,
): void {
  if (options.warn === undefined) {
    return;
  }
  try {
    options.warn(message, error);
  } catch {
    // Diagnostics must never break the host.
  }
}

function textBlocksToString(content: unknown): string {
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) {
      continue;
    }
    const record = block as { readonly type?: unknown; readonly text?: unknown };
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  return parts.join("\n").trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function readEventData(event: DshSessionEventRecord): Record<string, unknown> | null {
  return asRecord(event.data);
}

/** Reads `content` / `source` from either the event payload or its wrapped `message`. */
function readMessageEnvelope(data: Record<string, unknown>): {
  readonly content: unknown;
  readonly source: unknown;
  readonly interrupted: boolean;
  readonly turn: number | null;
} {
  const message = asRecord(data["message"]);
  return {
    content: data["content"] ?? message?.["content"],
    source: data["source"] ?? message?.["source"],
    interrupted: data["interrupted"] === true,
    turn:
      typeof data["turn"] === "number" && Number.isFinite(data["turn"])
        ? data["turn"]
        : null,
  };
}

function timestampIsoOf(event: DshSessionEventRecord): string {
  const time = event.time;
  if (typeof time === "number" && Number.isFinite(time)) {
    return new Date(time).toISOString();
  }
  return new Date(0).toISOString();
}

const DSH_NON_HUMAN_USER_MESSAGE_SOURCE_KINDS: ReadonlySet<string> = new Set([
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

function isHumanUserMessageSource(source: Record<string, unknown> | null): boolean {
  if (source === null) {
    return true;
  }
  const form = source["form"];
  if (typeof form === "string" && form.trim().length > 0) {
    return false;
  }
  const kind = source["kind"];
  if (typeof kind !== "string" || kind.trim().length === 0) {
    return true;
  }
  if (isIgnoredDshUserMessageSourceKind(kind) || DSH_NON_HUMAN_USER_MESSAGE_SOURCE_KINDS.has(kind)) {
    return false;
  }
  return kind === "user";
}

/**
 * Extracts real human prose turns from session events, stripping `<system-reminder>` frames and
 * DSH/WikiWiz-injected instruction and notice messages (`DshIgnoredUserMessageSourceKind`).
 *
 * Human prose is preserved up to `SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS` (`4,000`, `D008`),
 * keeping multi-paragraph critiques intact instead of the retired `420`-char cutoff.
 */
export function extractHumanTurns(
  events: readonly DshSessionEventRecord[],
): readonly DshHumanMessageExcerpt[] {
  const turns: DshHumanMessageExcerpt[] = [];
  for (const event of events) {
    if (event.type !== "user/message") {
      continue;
    }
    const data = readEventData(event);
    if (data === null) {
      continue;
    }
    const envelope = readMessageEnvelope(data);
    const source = asRecord(envelope.source);
    if (!isHumanUserMessageSource(source)) {
      continue;
    }
    const cleaned = stripSystemReminderBlocks(textBlocksToString(envelope.content));
    if (cleaned.length === 0) {
      continue;
    }
    turns.push({
      seq: event.seq,
      timestampIso: timestampIsoOf(event),
      text: clipSessionDistillationText(cleaned, SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS),
    });
  }
  return turns;
}

/**
 * Extracts the last `assistant/message` text per turn as canonical assistant turns.
 *
 * Each conclusion keeps up to `SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS` (`1,600`,
 * `D008`); the retained event `seq` lets the host-neutral engine order turns chronologically.
 */
function extractAssistantTurns(
  events: readonly DshSessionEventRecord[],
): readonly CanonicalSessionTurn[] {
  const byTurn = new Map<number, { readonly seq: number; readonly timestampIso: string; readonly text: string }>();
  let anonymousIndex = 0;
  for (const event of events) {
    if (event.type !== "assistant/message") {
      continue;
    }
    const data = readEventData(event);
    if (data === null) {
      continue;
    }
    const envelope = readMessageEnvelope(data);
    if (envelope.interrupted) {
      continue;
    }
    const text = textBlocksToString(envelope.content);
    if (text.length === 0) {
      continue;
    }
    const key = envelope.turn ?? Number.MAX_SAFE_INTEGER - anonymousIndex;
    anonymousIndex += 1;
    byTurn.set(key, {
      seq: event.seq,
      timestampIso: timestampIsoOf(event),
      text: clipSessionDistillationText(text, SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS),
    });
  }
  return [...byTurn.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, turn]) => ({
      seq: turn.seq,
      timestampIso: turn.timestampIso,
      role: "assistant" as const,
      text: turn.text,
    }));
}

/**
 * Extracts the last `assistant/message` text per turn, ordered by turn.
 *
 * Every turn is retained because the host-neutral engine batches the full conclusion set.
 */
export function extractAssistantConclusions(
  events: readonly DshSessionEventRecord[],
): readonly string[] {
  return extractAssistantTurns(events).map((turn) => turn.text);
}

/** Collects events with `seq > afterSeq`, bounded to the newest `MAX_EVENTS_PER_SCAN`. */
function collectEventsAfter(
  session: DshSessionHandle,
  afterSeq: number,
): readonly DshSessionEventRecord[] {
  const seqs = session.surface?.nodes ?? [];
  const collected: DshSessionEventRecord[] = [];
  for (const seq of seqs) {
    if (seq <= afterSeq) {
      continue;
    }
    try {
      const event = session.eventAt(seq);
      if (event !== undefined) {
        collected.push(event);
      }
    } catch {
      // A hostile/partial session handle must never break the checkpoint.
    }
  }
  return collected.slice(-MAX_EVENTS_PER_SCAN);
}

/**
 * Resolves the highest *inclusive* committed event `seq` on `session`.
 *
 * Landmine note (`@deepseek-ai/dsh-session`): on a live DSH `Session`, `session.seq` is
 * `this.log.length` (the *next* event's exclusive offset, so `session.eventAt(session.seq)` is
 * `undefined` while `session.eventAt(session.seq - 1)` is the last committed event), whereas
 * standalone test mocks may expose `session.seq` as the last pushed event's `seq`. Probing
 * `eventAt` resolves both representations deterministically without off-by-one drift.
 */
function highestSeqOf(
  session: DshSessionHandle,
  events: readonly DshSessionEventRecord[],
  afterSeq: number,
  triggerSeq?: number,
): number {
  let highest = afterSeq;
  for (const event of events) {
    if (event.seq > highest) {
      highest = event.seq;
    }
  }
  if (typeof triggerSeq === "number" && Number.isFinite(triggerSeq) && triggerSeq > highest) {
    highest = triggerSeq;
  }
  const sessionSeq = session.seq;
  if (typeof sessionSeq === "number" && Number.isFinite(sessionSeq) && sessionSeq >= 0) {
    const truncated = Math.trunc(sessionSeq);
    try {
      const atExact = session.eventAt(truncated);
      if (atExact !== undefined && typeof atExact.seq === "number" && atExact.seq > highest) {
        highest = atExact.seq;
      } else if (truncated > 0) {
        const atPrev = session.eventAt(truncated - 1);
        if (atPrev !== undefined && typeof atPrev.seq === "number" && atPrev.seq > highest) {
          highest = atPrev.seq;
        }
      }
    } catch {
      // Defensive: keep `highest` from `events` / `triggerSeq` when `eventAt` throws.
    }
  }
  return highest;
}

/**
 * Resolves the session's **canonical primary vault root** (`D008`, `WOS-53`).
 *
 * The live working directory (or the last `working-directory/change` event) is canonicalized
 * through the locked `resolveCanonicalVaultRoot` seam, so a session running inside
 * `.worktrees/wos-*` persists its watermark in the primary vault's `telemetry.sqlite` instead of
 * fragmenting one watermark per worktree.
 */
function resolveSessionWorkspacePath(
  session: DshSessionHandle,
  resolveCanonicalVaultRoot?: CanonicalVaultRootResolver,
): string | null {
  const candidates: Array<string | undefined> = [];
  const sessionSeq = session.seq;
  if (typeof sessionSeq === "number" && Number.isFinite(sessionSeq) && sessionSeq > 0) {
    const upper = Math.min(Math.trunc(sessionSeq), MAX_EVENTS_PER_SCAN);
    for (let seq = upper; seq >= 0; seq -= 1) {
      try {
        const ev = session.eventAt(seq);
        if (ev?.type === "working-directory/change") {
          const cwd = asRecord(ev.data)?.["cwd"];
          if (typeof cwd === "string" && cwd.trim().length > 0) {
            candidates.push(cwd);
            break;
          }
        }
      } catch {
        break;
      }
    }
  }
  candidates.push(session.cwd, session.header?.cwd);
  const resolveOptions =
    resolveCanonicalVaultRoot === undefined ? {} : { resolveCanonicalVaultRoot };
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      const resolved = resolveCanonicalWorkspaceRoot(candidate.trim(), resolveOptions);
      if (resolved !== null) {
        return resolved;
      }
    }
  }
  return null;
}

/** One canonical slice plus the host-neutral call inputs the adapter derived from it. */
export interface DshSessionSlice {
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly slice: IncrementalSessionSlice;
  /** `false` for subagent sessions, whose turns are never human steering (`D007`). */
  readonly includeHumanTurns: boolean;
}

/**
 * Converts one live DSH session into the canonical slice the host-neutral engine consumes.
 *
 * Exported so parity tests can assert the adapter's translation without re-implementing it.
 */
export function createDshSessionSlice(
  session: DshSessionHandle,
  options: {
    readonly triggerSeq?: number | undefined;
    readonly resolveCanonicalVaultRoot?: CanonicalVaultRootResolver | undefined;
  } = {},
): DshSessionSlice {
  const sessionId = session.id?.trim() || "unknown-session";
  const events = collectEventsAfter(session, -1);
  const watermarkSeq = highestSeqOf(session, events, -1, options.triggerSeq);
  const humanTurns = extractHumanTurns(events);
  const assistantTurns = extractAssistantTurns(events);
  const turns: CanonicalSessionTurn[] = [
    ...humanTurns.map((turn) => ({
      seq: turn.seq,
      timestampIso: turn.timestampIso,
      role: "human" as const,
      text: turn.text,
    })),
    ...assistantTurns,
  ].sort((left, right) => left.seq - right.seq);
  const workspaceRoot =
    resolveSessionWorkspacePath(session, options.resolveCanonicalVaultRoot) ??
    session.cwd?.trim() ??
    "";

  return {
    sessionId,
    workspaceRoot,
    includeHumanTurns: session.header?.origin !== "subagent",
    slice: {
      harnessId: "dsh",
      sessionId,
      workspaceRoot,
      title: null,
      watermarkSeq,
      turns,
      humanTurns,
      assistantConclusions: assistantTurns.map((turn) => turn.text),
      referencedPaths: [],
      toolErrorExcerpts: [],
      escalationExcerpts: [],
      referencedWorkRefs: [],
    },
  };
}

/**
 * Creates the incremental DSH session distiller (see the module docstring for the full contract).
 */
export function createWikiWizSessionDistiller(
  options: WikiWizSessionDistillerOptions,
): WikiWizSessionDistillerRuntime {
  const chains = new Map<string, Promise<void>>();
  /** Sessions with a checkpoint queued but not yet started (burst coalescing). */
  const queued = new Set<string>();
  const triggerSeqBySession = new Map<string, number>();

  const engineOptions: HostNeutralDistillerOptions = {
    openRuntime: options.openRuntime,
    llm: options.llm,
    producerId: options.producerId?.trim() || "dsh-session-distiller",
    ...(options.modelTier !== undefined ? { modelTier: options.modelTier } : {}),
    ...(options.maxItems !== undefined ? { maxItems: options.maxItems } : {}),
    ...(options.resolveCanonicalVaultRoot !== undefined
      ? { resolveCanonicalVaultRoot: options.resolveCanonicalVaultRoot }
      : {}),
    ...(options.aiSettings !== undefined ? { aiSettings: options.aiSettings } : {}),
    ...(options.warn !== undefined ? { warn: options.warn } : {}),
  };
  const engine = createHostNeutralSessionDistiller(engineOptions);

  const distill = async (session: DshSessionHandle): Promise<SessionDistillationResult> => {
    const sessionId = session.id?.trim() || "unknown-session";
    const triggerSeq = triggerSeqBySession.get(sessionId);
    triggerSeqBySession.delete(sessionId);

    const adapted = createDshSessionSlice(session, {
      triggerSeq,
      ...(options.resolveCanonicalVaultRoot !== undefined
        ? { resolveCanonicalVaultRoot: options.resolveCanonicalVaultRoot }
        : {}),
    });
    return engine.distillSlice({
      sessionId: adapted.sessionId,
      workspaceRoot: adapted.workspaceRoot,
      slice: adapted.slice,
      sessionTitle: null,
      includeHumanTurns: adapted.includeHumanTurns,
    });
  };

  const enqueue = (session: DshSessionHandle): void => {
    const key = session.id?.trim() || "unknown-session";
    if (queued.has(key)) {
      // A pass is already queued and has not started; it will read every event that arrived
      // meanwhile, so a burst of turns costs exactly one distil pass.
      return;
    }
    queued.add(key);
    const previous = chains.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => {
        // A failed checkpoint must never poison the queue for later turns.
      })
      .then(async () => {
        queued.delete(key);
        try {
          const result = await distill(session);
          if (result.workspacePath.length > 0) {
            options.onTurnSettled?.(result.workspacePath);
          }
        } catch (error) {
          safeWarn(options, "WikiWiz session distillation failed.", error);
        }
      });
    chains.set(key, next);
  };

  return {
    handleSessionEvent(session: DshSessionHandle, event: DshSessionEventRecord): void {
      if (event.type !== "turn/end") {
        return;
      }
      const key = session.id?.trim() || "unknown-session";
      const prevSeq = triggerSeqBySession.get(key) ?? -1;
      if (typeof event.seq === "number" && Number.isFinite(event.seq) && event.seq > prevSeq) {
        triggerSeqBySession.set(key, event.seq);
      }
      enqueue(session);
    },
    async distillSession(session: DshSessionHandle): Promise<SessionDistillationResult> {
      try {
        return await distill(session);
      } catch (error) {
        safeWarn(options, "WikiWiz session distillation failed.", error);
        return {
          sessionId: session.id?.trim() || "unknown-session",
          workspacePath: "",
          distilled: false,
          reason: "unparseable",
          watermarkSeq: -1,
          captured: [],
        };
      }
    },
    async flush(): Promise<void> {
      await Promise.all([...chains.values()]);
    },
    reset(): void {
      chains.clear();
      queued.clear();
      triggerSeqBySession.clear();
    },
  };
}

/**
 * Registers the `session/event` listener on a Host context and returns a combined disposer.
 *
 * Missing `ctx.on` (unit-test mocks / older Host) is a benign no-op. Disposal unsubscribes first,
 * then flushes any checkpoint already in flight so a clean shutdown still records its watermark.
 */
export function registerWikiWizSessionDistiller(
  ctx: DshHostContext,
  options: WikiWizSessionDistillerOptions,
): DshDisposer {
  const runtime = createWikiWizSessionDistiller(options);
  const disposers: DshDisposer[] = [];

  if (typeof ctx.on === "function") {
    try {
      disposers.push(
        ctx.on("session/event", (session: DshSessionHandle, event: DshSessionEventRecord) => {
          runtime.handleSessionEvent(session, event);
        }),
      );
    } catch (error) {
      safeWarn(options, "WikiWiz session distiller could not register session/event.", error);
    }
  }

  return () => {
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      try {
        disposers[index]?.();
      } catch {
        // Disposal must never mask the originating failure.
      }
    }
    void runtime.flush();
  };
}
