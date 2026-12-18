/**
 * Thin DSH `tools/pre-execute` Cordis waterfall wrapper over `@wikiwiz/runtime` (`D008`, `D013`, `WOS-89`).
 *
 * Delegates `SessionGuardrailLedger`, `WorkspaceGuardrailIndex`, `evaluatePreToolGuardrail`, and all
 * guardrail classification / path-scope helpers to `@wikiwiz/runtime`, while keeping DSH's Cordis
 * waterfall (`return await next()` on allow; `{ kind: "deny", reason, info }` on deny) and DSH's
 * `DshSessionHandle` committed-event collector (`collectCommittedSessionEvents`).
 */

import path from "node:path";

import {
  DEFAULT_GUARDRAIL_CACHE_TTL_MS,
  HOST_TOOL_READ_MODE,
  NODE_READ_TOOL_NAME,
  SessionGuardrailLedger as RuntimeSessionGuardrailLedger,
  WIKIWIZ_CHECK_TOOL_NAME,
  WIKIWIZ_FILE_MUTATION_TOOL_NAMES,
  WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES,
  WorkspaceGuardrailIndex,
  assertGuardrailInspectionToolNames,
  classifyGateGuardrailKind,
  detectGuardedGitBashAction,
  evaluatePreToolGuardrail,
  formatPreExecuteGuardrailDenial,
  isGateGuardrailNode,
  isTrackerIssueCreationCall,
  normalizeWorkspacePath,
  openWorkspaceRuntime,
  pathIsCoveredByCheckEntry,
  readExecFilePath,
  resolveGateGuardrailsForPaths,
  sessionKeyForSessionId,
  setDefaultSessionGuardrailLedger as setRuntimeDefaultLedger,
  toGuardrailPreview,
  toWorkspaceRelativePath,
} from "@wikiwiz/runtime";
import type {
  GateGuardrail,
  GuardrailGateKind,
  NormalizedPreToolCall,
  PendingGovernedEdit,
  PreExecuteGuardrailPreview,
  SessionGuardrailLedgerOptions,
  SessionHydrationSummary,
  WikiWizSessionEventLike,
  WorkspaceRuntime,
} from "@wikiwiz/runtime";
import {
  WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE,
  WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME,
  parseDshToolCallArguments,
} from "../contracts/dsh-sdk.js";
import type {
  DshAgentHandle,
  DshDisposer,
  DshHostContext,
  DshPreExecuteDecision,
  DshPreExecuteListener,
  DshSessionEventRecord,
  DshSessionHandle,
  DshToolExecution,
} from "../contracts/dsh-sdk.js";
import { resolveToolWorkspacePath } from "./agent-workspace.js";
import { hasWikiWizManifest } from "./dsh-workspaces.js";

export {
  DEFAULT_GUARDRAIL_CACHE_TTL_MS,
  NODE_READ_TOOL_NAME,
  WIKIWIZ_CHECK_TOOL_NAME,
  WIKIWIZ_FILE_MUTATION_TOOL_NAMES,
  WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES,
  assertGuardrailInspectionToolNames,
  classifyGateGuardrailKind,
  isGateGuardrailNode,
  normalizeWorkspacePath,
  pathIsCoveredByCheckEntry,
  readExecFilePath,
  resolveGateGuardrailsForPaths,
  toGuardrailPreview,
  toWorkspaceRelativePath,
};
export type {
  GateGuardrail,
  GuardrailGateKind,
  PendingGovernedEdit,
  SessionGuardrailLedgerOptions,
  SessionHydrationSummary,
};

const MAX_HYDRATION_EVENTS = 256 as const;
const FILE_MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set(WIKIWIZ_FILE_MUTATION_TOOL_NAMES);

function rawSessionIdForAgent(agent: DshAgentHandle | undefined): string | undefined {
  const candidates: Array<string | undefined> = [agent?.session?.id, agent?.sessionId, agent?.id];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

/** Stable ledger key for one DSH agent session (`session:<id>` or `session:anonymous`). */
export function sessionKeyForAgent(agent: DshAgentHandle | undefined): string {
  return sessionKeyForSessionId(rawSessionIdForAgent(agent));
}

/** Stable ledger key for one DSH tool execution. */
export function sessionKeyForExecution(exec: { readonly agent?: DshAgentHandle }): string {
  return sessionKeyForAgent(exec.agent);
}

/** Stable ledger key for one DSH session handle (`session/event` replays). */
export function sessionKeyForSessionHandle(session: DshSessionHandle | undefined): string {
  return sessionKeyForSessionId(session?.id);
}

/** Ascending committed event sequence numbers, bounded to the newest {@link MAX_HYDRATION_EVENTS}. */
export function readSessionEventSeqs(session: DshSessionHandle): readonly number[] {
  const surfaceNodes = session.surface?.nodes;
  if (Array.isArray(surfaceNodes) && surfaceNodes.length > 0) {
    const seqs: number[] = [];
    for (const seq of surfaceNodes) {
      if (typeof seq === "number" && Number.isFinite(seq) && seq >= 0) {
        seqs.push(Math.trunc(seq));
      }
    }
    if (seqs.length > 0) {
      return seqs.length > MAX_HYDRATION_EVENTS ? seqs.slice(-MAX_HYDRATION_EVENTS) : seqs;
    }
  }
  const sessionSeq = session.seq;
  if (typeof sessionSeq !== "number" || !Number.isFinite(sessionSeq) || sessionSeq < 0) {
    return [];
  }
  const upper = Math.min(Math.trunc(sessionSeq), MAX_HYDRATION_EVENTS);
  const seqs: number[] = [];
  for (let probe = Math.max(0, upper - MAX_HYDRATION_EVENTS + 1); probe <= upper; probe += 1) {
    seqs.push(probe);
  }
  return seqs;
}

/** Collects committed events from a DSH session handle in ascending `seq` order (never throws). */
export function collectCommittedSessionEvents(
  session: DshSessionHandle,
): readonly DshSessionEventRecord[] {
  const events: DshSessionEventRecord[] = [];
  for (const seq of readSessionEventSeqs(session)) {
    let event: DshSessionEventRecord | undefined;
    try {
      event = session.eventAt(seq);
    } catch {
      event = undefined;
    }
    if (event !== undefined && typeof event === "object" && event !== null) {
      events.push(event);
    }
  }
  return events
    .filter((event) => typeof event.seq === "number" && Number.isFinite(event.seq))
    .sort((left, right) => left.seq - right.seq)
    .slice(-MAX_HYDRATION_EVENTS);
}

/**
 * DSH session guardrail ledger extending `@wikiwiz/runtime`'s SQLite-backed ledger with DSH
 * `DshSessionHandle` convenience adapters (`hydrateFromSession`, `observeSessionEvent`).
 */
export class SessionGuardrailLedger extends RuntimeSessionGuardrailLedger {
  readonly #hydratedKeys = new Set<string>();

  override reset(sessionKey?: string): void {
    if (sessionKey === undefined) {
      this.#hydratedKeys.clear();
    } else {
      this.#hydratedKeys.delete(sessionKey);
    }
    super.reset(sessionKey);
  }

  /** Replays committed DSH `tool/call` / `tool/result` events into the runtime ledger once. */
  hydrateFromSession(
    session: DshSessionHandle | undefined,
    sessionKeyOverride?: string,
  ): SessionHydrationSummary {
    const sessionKey = sessionKeyOverride ?? sessionKeyForSessionHandle(session);
    const empty: SessionHydrationSummary = {
      sessionKey,
      scannedEvents: 0,
      replayedInspections: 0,
      replayedEdits: 0,
      alreadyHydrated: false,
    };
    if (session === undefined) {
      return empty;
    }
    if (this.#hydratedKeys.has(sessionKey) && this.hasSession(sessionKey)) {
      return { ...empty, alreadyHydrated: true };
    }
    this.#hydratedKeys.add(sessionKey);
    let events: readonly DshSessionEventRecord[] = [];
    try {
      events = collectCommittedSessionEvents(session);
    } catch {
      events = [];
    }
    return this.hydrateFromEvents(sessionKey, events);
  }

  override observeSessionEvent(
    sessionOrKey: DshSessionHandle | string | undefined,
    event: WikiWizSessionEventLike,
  ): void {
    const sessionKey =
      typeof sessionOrKey === "string"
        ? sessionOrKey
        : sessionKeyForSessionHandle(sessionOrKey);
    super.observeSessionEvent(sessionKey, event);
  }
}

let defaultDshLedger = new SessionGuardrailLedger();
setRuntimeDefaultLedger(defaultDshLedger);

export function getDefaultSessionGuardrailLedger(): SessionGuardrailLedger {
  return defaultDshLedger;
}

export function setDefaultSessionGuardrailLedger(
  ledger: SessionGuardrailLedger | undefined,
): SessionGuardrailLedger {
  const previous = defaultDshLedger;
  defaultDshLedger = ledger ?? new SessionGuardrailLedger();
  setRuntimeDefaultLedger(defaultDshLedger);
  return previous;
}

export interface WikiWizPreExecuteGateOptions {
  /** Shared ledger (defaults to the module-wide singleton). */
  readonly ledger?: SessionGuardrailLedger;
  /** Opens a canonical `git-ref` runtime for one workspace root (tests inject fixtures). */
  readonly openRuntime?: (workspacePath: string) => WorkspaceRuntime;
  /** Guardrail index freshness window in ms (`0` disables caching; defaults to `30_000`). */
  readonly guardrailCacheTtlMs?: number;
  /** Monotonic clock override for cache tests. */
  readonly now?: () => number;
  /** Diagnostics sink; never throws. */
  readonly warn?: (message: string, error?: unknown) => void;
}

function safeWarn(
  warn: ((message: string, error?: unknown) => void) | undefined,
  message: string,
  error: unknown,
): void {
  if (warn === undefined) {
    return;
  }
  try {
    warn(message, error);
  } catch {
    // Logging must never break a tool call.
  }
}

function toDshDenyDecision(
  reason: string,
  trigger: "file-mutation" | "git-operation" | "two-horizon-tracker",
  gitAction?: string | null,
): DshPreExecuteDecision {
  return {
    kind: "deny",
    reason,
    info: {
      name: WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME,
      code: WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE,
      reason:
        trigger === "git-operation"
          ? `wikiwiz_check required before ${gitAction ?? "git operation"}`
          : trigger === "two-horizon-tracker"
            ? "wikiwiz Two-Horizon routing check required before creating a tracker issue"
            : "wikiwiz_check required before editing a governed file",
    },
  };
}

/**
 * Builds the `tools/pre-execute` Cordis waterfall listener delegating guardrail indexing and
 * evaluation to `@wikiwiz/runtime`.
 */
export function createWikiWizPreExecuteGate(
  options: WikiWizPreExecuteGateOptions = {},
): DshPreExecuteListener {
  const ledger = options.ledger ?? getDefaultSessionGuardrailLedger();
  const openRuntime =
    options.openRuntime ??
    ((workspacePath: string): WorkspaceRuntime =>
      openWorkspaceRuntime({ workspacePath, mode: HOST_TOOL_READ_MODE }));
  const cacheTtlMs =
    typeof options.guardrailCacheTtlMs === "number" && Number.isFinite(options.guardrailCacheTtlMs)
      ? Math.max(0, Math.trunc(options.guardrailCacheTtlMs))
      : DEFAULT_GUARDRAIL_CACHE_TTL_MS;
  const warn = options.warn;

  const sharedIndex =
    cacheTtlMs > 0
      ? new WorkspaceGuardrailIndex({
          openRuntime,
          guardrailCacheTtlMs: cacheTtlMs,
          ...(options.now !== undefined ? { now: options.now } : {}),
          ...(warn !== undefined ? { warn } : {}),
        })
      : null;

  const indexForCall = (): WorkspaceGuardrailIndex =>
    sharedIndex ??
    new WorkspaceGuardrailIndex({
      openRuntime,
      guardrailCacheTtlMs: 60_000,
      now: () => 0,
      ...(warn !== undefined ? { warn } : {}),
    });

  const hydrate = (exec: DshToolExecution, sessionKey: string): void => {
    try {
      ledger.hydrateFromSession(exec.agent?.session, sessionKey);
    } catch (error) {
      safeWarn(warn, "WikiWiz pre-execute gate could not hydrate the session log.", error);
    }
  };

  return async (exec: DshToolExecution, next): Promise<DshPreExecuteDecision> => {
    try {
      const toolName = typeof exec.name === "string" ? exec.name : "";
      const isGitCapable = toolName === "bash";
      const isFileMutation = FILE_MUTATION_TOOL_NAMES.has(toolName);
      const isTrackerCreation = isTrackerIssueCreationCall(toolName, exec.arguments);
      if (!isFileMutation && !isGitCapable && !isTrackerCreation) {
        return await next();
      }

      const index = indexForCall();
      const sessionKey = sessionKeyForExecution(exec);
      const sessionId = rawSessionIdForAgent(exec.agent) ?? "";

      if (isFileMutation) {
        const parsedArgs = parseDshToolCallArguments(exec.arguments);
        const filePath = readExecFilePath(parsedArgs);
        if (filePath === null) {
          return await next();
        }
        const workspacePath = await resolveToolWorkspacePath(exec, undefined);
        if (!hasWikiWizManifest(workspacePath)) {
          return await next();
        }
        const relativePath = toWorkspaceRelativePath(workspacePath, filePath);
        if (relativePath === null) {
          return await next();
        }
        if (index.guardrailsForPath(workspacePath, relativePath).length === 0) {
          return await next();
        }
        hydrate(exec, sessionKey);
        const call: NormalizedPreToolCall = {
          harness: "dsh",
          sessionId,
          toolName,
          category: "file-mutation",
          arguments: parsedArgs ?? {},
          targetPaths: [filePath],
          workspacePath,
        };
        const decision = evaluatePreToolGuardrail(call, { ledger, index, warn });
        if (decision.kind === "deny") {
          return toDshDenyDecision(decision.reason, decision.trigger);
        }
        return await next();
      }

      if (isTrackerCreation) {
        let workspacePath: string;
        try {
          workspacePath = await resolveToolWorkspacePath(exec, undefined);
        } catch {
          return await next();
        }
        if (!hasWikiWizManifest(workspacePath)) {
          return await next();
        }
        if (index.twoHorizonNodes(workspacePath).length === 0) {
          return await next();
        }
        hydrate(exec, sessionKey);
        const call: NormalizedPreToolCall = {
          harness: "dsh",
          sessionId,
          toolName,
          category: "tracker-issue-create",
          arguments: parseDshToolCallArguments(exec.arguments) ?? {},
          targetPaths: [],
          workspacePath,
        };
        const decision = evaluatePreToolGuardrail(call, { ledger, index, warn });
        if (decision.kind === "deny") {
          return toDshDenyDecision(decision.reason, decision.trigger);
        }
        return await next();
      }

      // `bash` git-operation gate (`git commit` / `git merge` / `git push` / `gh pr create`).
      const parsedArgs = parseDshToolCallArguments(exec.arguments);
      const command = parsedArgs?.["command"];
      if (typeof command !== "string") {
        return await next();
      }
      const gitAction = detectGuardedGitBashAction(command);
      if (gitAction === null) {
        return await next();
      }
      hydrate(exec, sessionKey);
      if (ledger.pendingGovernedEdits(sessionKey).length === 0) {
        return await next();
      }

      let workspacePath: string | null = null;
      try {
        workspacePath = await resolveToolWorkspacePath(exec, undefined);
      } catch {
        workspacePath = null;
      }

      if (workspacePath !== null && hasWikiWizManifest(workspacePath)) {
        const call: NormalizedPreToolCall = {
          harness: "dsh",
          sessionId,
          toolName,
          category: "shell-command",
          arguments: parsedArgs ?? {},
          targetPaths: [],
          command,
          gitAction,
          workspacePath,
        };
        const decision = evaluatePreToolGuardrail(call, { ledger, index, warn });
        if (decision.kind === "deny") {
          return toDshDenyDecision(decision.reason, decision.trigger, gitAction);
        }
        return await next();
      }

      // Unreadable or missing workspace on `bash`: drop hydrated unresolved paths, but still
      // enforce any in-memory governed edits whose guardrail previews were already resolved.
      for (const edit of ledger.pendingGovernedEdits(sessionKey)) {
        if (edit.guardrails.length === 0) {
          ledger.forgetPendingEdit(sessionKey, edit.path);
        }
      }
      const remaining = ledger.pendingGovernedEdits(sessionKey);
      if (remaining.length === 0) {
        return await next();
      }
      const previews: PreExecuteGuardrailPreview[] = [];
      const seen = new Set<string>();
      for (const edit of remaining) {
        for (const preview of edit.guardrails) {
          if (!seen.has(preview.nodeId)) {
            seen.add(preview.nodeId);
            previews.push(preview);
          }
        }
      }
      const displayPaths = remaining.map((edit) =>
        path.isAbsolute(edit.path) ? path.basename(edit.path) : normalizeWorkspacePath(edit.path),
      );
      return toDshDenyDecision(
        formatPreExecuteGuardrailDenial({
          toolName,
          paths: displayPaths.slice(0, 8),
          guardrails: previews,
          trigger: "git-operation",
          gitAction,
        }),
        "git-operation",
        gitAction,
      );
    } catch (error) {
      safeWarn(warn, "WikiWiz pre-execute gate failed; allowing the tool call.", error);
      return await next();
    }
  };
}

export interface RegisterWikiWizPreExecuteGateOptions extends WikiWizPreExecuteGateOptions {
  /** Prepend the listener so a later `allow` waterfall listener cannot bypass the gate (default `true`). */
  readonly prepend?: boolean;
  /** Also observe live `session/event` tool calls (defaults to `true`). */
  readonly observeSessionEvents?: boolean;
}

/**
 * Mounts the `tools/pre-execute` guardrail gate on a DSH Host context and returns a disposer.
 */
export function registerWikiWizPreExecuteGate(
  ctx: DshHostContext,
  options: RegisterWikiWizPreExecuteGateOptions = {},
): DshDisposer {
  const disposers: DshDisposer[] = [];
  const ledger = options.ledger ?? getDefaultSessionGuardrailLedger();
  const warn = options.warn;

  if (typeof ctx.on === "function") {
    try {
      const listener = createWikiWizPreExecuteGate({ ...options, ledger });
      disposers.push(ctx.on("tools/pre-execute", listener, { prepend: options.prepend ?? true }));
    } catch (error) {
      safeWarn(warn, "WikiWiz pre-execute gate could not register tools/pre-execute.", error);
    }

    if (options.observeSessionEvents !== false) {
      try {
        disposers.push(
          ctx.on("session/event", (session: DshSessionHandle, event: DshSessionEventRecord) => {
            try {
              ledger.observeSessionEvent(session, event);
            } catch (error) {
              safeWarn(warn, "WikiWiz pre-execute gate could not observe a session event.", error);
            }
          }),
        );
      } catch (error) {
        safeWarn(warn, "WikiWiz pre-execute gate could not register session/event.", error);
      }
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
  };
}
