/**
 * Single static Turn-1 Tripwire Map injection (`D007` / `WOS-46`, superseding the `WOS-34`
 * compile-and-dump baseline in `src/host/auto-context.ts`).
 *
 * `D007` requires pull-first context: the Host must never preload `L2` document bodies, and it
 * must never append mid-turn `<system-reminder>` delta packs to `tools/result` calls. Instead,
 * exactly one static `<= 250`-token Domain Summary tripwire map
 * (`formatStaticTurn1TripwireMap`, locked by `WOS-51`) is spliced into the session's first step
 * per **canonical primary vault root**. That map:
 *
 * 1. Names the pull protocol (`wikiwiz_search` -> `node_read`).
 * 2. Names the active verification tool (`wikiwiz_check`).
 * 3. Names the live capture tool (`wikiwiz_capture`).
 * 4. Summarizes guarded areas by count plus bounded guardrail IDs, so its text is byte-identical
 *    on every step and the provider's KV-cache prefix hits 100% for the rest of the session.
 *
 * Registrations:
 *
 * 1. `agent/pre-step` — resolve the session's canonical vault root from
 *    `WorkingDirectoryService.ensure(agent, signal)` (or a plain string mock) through the locked
 *    `D008` `resolveCanonicalVaultRoot` seam, so a session inside `.worktrees/wos-*` injects one
 *    map for the primary vault rather than one per worktree.
 *
 * Deliberately **not** registered: `tools/result`. Reading or editing a file no longer turns into
 * an automatic context dump; the agent pulls what it needs through the tools above
 * (`D007.mid_turn_l2_system_reminder_dumps = false`).
 *
 * Replay safety (`DshPreStepDecision` stability rule): the listener always calls `next()` exactly
 * once and returns `{ ...decision, messages }`, so fields such as `startsRequestSeries` survive.
 * A workspace root that already carries a tripwire reminder on `agent.session` is never injected
 * again, even by a freshly constructed runtime.
 */

import path from "node:path";

import {
  WIKIWIZ_AUTO_CONTEXT_SOURCE_KIND,
  formatStaticTurn1TripwireMap,
} from "../contracts/host-prompts.js";
import type { StaticTurn1TripwireMapOutput } from "../contracts/host-prompts.js";
import { createDshUserMessage } from "../contracts/dsh-sdk.js";
import type {
  DshAgentHandle,
  DshAgentWorkingDirectory,
  DshDisposer,
  DshHostContext,
  DshPreStepDecision,
  DshPreStepListener,
  DshPreStepPayload,
  DshSessionEventRecord,
  DshSessionHandle,
  DshUserMessage,
} from "../contracts/dsh-sdk.js";
import type { CanonicalVaultRootResolver } from "@wikiwiz/core";
import {
  findNearestVaultRoot,
  resolveCanonicalWorkspaceRoot,
} from "@wikiwiz/runtime";
import type {
  ResolveCanonicalWorkspaceRootOptions,
  WikiWizTripwireCatalog,
} from "@wikiwiz/runtime";

/** Maximum session events scanned when checking for an earlier tripwire injection. */
const MAX_SCAN_EVENTS = 512 as const;

/** Upper bound on memoized canonical-root lookups per registered Host runtime. */
const MAX_CACHED_CANONICAL_ROOTS = 32 as const;

export interface WikiWizAutoContextOptions {
  /**
   * Reads the static guardrail catalog (landmine/decision IDs + governed `domain:` scopes) for one
   * absolute workspace root.
   *
   * Returns `null` (rather than throwing) when the workspace cannot be read, keeping the
   * `agent/pre-step` path a silent no-op instead of breaking the turn.
   */
  readonly readCatalog: (
    workspacePath: string,
    signal?: AbortSignal,
  ) => WikiWizTripwireCatalog | null;
  /**
   * Optional canonical primary-vault resolver (`D008`). Defaults to the installed
   * `@wikiwiz/core` provider's `resolveCanonicalVaultRoot`, so a session whose working directory
   * is inside `.worktrees/wos-*` injects exactly one map for the primary vault.
   */
  readonly resolveCanonicalVaultRoot?: CanonicalVaultRootResolver;
  /** Optional diagnostic sink; never throws. */
  readonly warn?: (message: string, error?: unknown) => void;
}

interface SessionTripwireState {
  /** Workspace roots that already received their single tripwire map. */
  readonly injectedWorkspaceRoots: Set<string>;
  /** Map digests already injected, so an identical catalog is never re-spliced. */
  readonly injectedDigests: Set<string>;
  hydratedFromSession: boolean;
}

/** Test-visible runtime handle for the `agent/pre-step` listener. */
export interface WikiWizAutoContextRuntime {
  readonly onPreStep: DshPreStepListener;
  /** Clears per-session tripwire bookkeeping. */
  reset(): void;
}

function safeWarn(
  options: WikiWizAutoContextOptions,
  message: string,
  error?: unknown,
): void {
  if (options.warn === undefined) {
    return;
  }
  try {
    options.warn(message, error);
  } catch {
    // Diagnostics must never break the turn.
  }
}

/**
 * Climbs from `startPath` to the filesystem root looking for a WikiWiz vault manifest.
 *
 * Kept as the pre-`D008` (no canonicalization) ancestor walk; `agent/pre-step` uses
 * {@link resolveAutoContextWorkspaceRoot}, which canonicalizes to the primary vault root.
 */
export function findAutoContextVaultRoot(startPath: string): string | null {
  return findNearestVaultRoot(startPath);
}

function readAgentWorkingDirectory(agent: DshAgentHandle): DshAgentWorkingDirectory | undefined {
  try {
    const fromGetter = agent.ctx.get("workingDirectory");
    if (fromGetter !== undefined) {
      return fromGetter;
    }
  } catch {
    // Partial unit-test mocks expose only one of the two accessor forms.
  }
  try {
    return agent.ctx.workingDirectory;
  } catch {
    return undefined;
  }
}

/**
 * Reads the session's raw start directory from `WorkingDirectoryService.ensure(agent, signal)` or a
 * plain string `ctx.get("workingDirectory")` mock. Never throws; `null` means "no workspace".
 */
async function readStartDirectory(
  agent: DshAgentHandle,
  signal: AbortSignal,
): Promise<string | null> {
  const raw = readAgentWorkingDirectory(agent);

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (raw !== undefined && typeof raw.ensure === "function") {
    try {
      const ensured = await raw.ensure(agent, signal);
      return typeof ensured === "string" && ensured.trim().length > 0 ? ensured.trim() : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Resolves the session's **canonical primary vault root**: `WorkingDirectoryService.ensure(agent,
 * signal)` (or a plain string mock), then the locked `D008` `resolveCanonicalVaultRoot` climb.
 *
 * Canonicalizing here (rather than after the catalog read) is what makes one session — even one
 * whose `workingDirectory` is inside `.worktrees/wos-*` — receive exactly one tripwire map keyed
 * to the primary vault.
 */
export async function resolveAutoContextWorkspaceRoot(
  agent: DshAgentHandle,
  signal: AbortSignal,
  options: ResolveCanonicalWorkspaceRootOptions = {},
): Promise<string | null> {
  const start = await readStartDirectory(agent, signal);
  return start === null ? null : resolveCanonicalWorkspaceRoot(start, options);
}

function sessionKeyOf(agent: DshAgentHandle | undefined): string | null {
  if (agent === undefined) {
    return null;
  }
  const sessionId = agent.session?.id;
  if (typeof sessionId === "string" && sessionId.trim().length > 0) {
    return sessionId.trim();
  }
  const agentId = agent.id;
  if (typeof agentId === "string" && agentId.trim().length > 0) {
    return agentId.trim();
  }
  return null;
}

/** Converts an absolute tool path under `workspaceRoot` into a vault-relative POSIX path. */
export function toWorkspaceRelativePath(
  workspaceRoot: string,
  candidate: string,
): string | null {
  const trimmed = candidate.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (!path.isAbsolute(trimmed)) {
    const normalized = trimmed.replace(/\\/gu, "/").replace(/^\.\//u, "");
    return normalized.length > 0 && !normalized.startsWith("..") ? normalized : null;
  }
  const relative = path.relative(workspaceRoot, path.resolve(trimmed));
  if (relative.length === 0) {
    return null;
  }
  const normalized = relative.split(path.sep).join("/");
  return normalized.startsWith("..") || path.isAbsolute(normalized) ? null : normalized;
}

/** Yields every `source` record in one session event that carries our auto-context kind. */
function forEachInjectedSource(
  session: DshSessionHandle | undefined,
  visit: (source: {
    readonly packDigest?: unknown;
    readonly workspacePath?: unknown;
    readonly mode?: unknown;
  }) => void,
): void {
  if (session === undefined) {
    return;
  }
  const seqs = session.surface?.nodes ?? [];
  const start = Math.max(0, seqs.length - MAX_SCAN_EVENTS);
  for (let index = start; index < seqs.length; index += 1) {
    const seq = seqs[index];
    if (seq === undefined) {
      continue;
    }
    let event: DshSessionEventRecord | undefined;
    try {
      event = session.eventAt(seq);
    } catch {
      continue;
    }
    const data = event?.data;
    if (typeof data !== "object" || data === null) {
      continue;
    }
    const record = data as { readonly message?: unknown; readonly source?: unknown };
    for (const holder of [record, record.message]) {
      if (typeof holder !== "object" || holder === null) {
        continue;
      }
      const source = (holder as { readonly source?: unknown }).source;
      if (typeof source !== "object" || source === null) {
        continue;
      }
      const sourceRecord = source as {
        readonly kind?: unknown;
        readonly packDigest?: unknown;
        readonly workspacePath?: unknown;
        readonly mode?: unknown;
      };
      if (sourceRecord.kind === WIKIWIZ_AUTO_CONTEXT_SOURCE_KIND) {
        visit(sourceRecord);
      }
    }
  }
}

/**
 * Hydrates already-injected workspace roots and digests from `agent.session`, so a reloaded or
 * re-created runtime never re-injects a map the session already carries.
 */
function hydrateStateFromSession(
  session: DshSessionHandle | undefined,
  state: SessionTripwireState,
): void {
  if (state.hydratedFromSession) {
    return;
  }
  state.hydratedFromSession = true;
  forEachInjectedSource(session, (source) => {
    if (typeof source.workspacePath === "string" && source.workspacePath.length > 0) {
      state.injectedWorkspaceRoots.add(source.workspacePath);
    }
    if (typeof source.packDigest === "string" && source.packDigest.length > 0) {
      state.injectedDigests.add(source.packDigest);
    }
  });
}

/** Whether `agent.session` already carries a tripwire map for exactly this workspace root. */
function sessionHasTripwireForRoot(
  session: DshSessionHandle | undefined,
  workspaceRoot: string,
): boolean {
  let found = false;
  forEachInjectedSource(session, (source) => {
    if (source.workspacePath === workspaceRoot) {
      found = true;
    }
  });
  return found;
}

function buildTripwireMessage(
  workspaceRoot: string,
  catalog: WikiWizTripwireCatalog,
  map: StaticTurn1TripwireMapOutput,
): DshUserMessage {
  const rawSummary = `WikiWiz tripwire map (${catalog.workspaceName})`;
  const summary = rawSummary.length <= 120 ? rawSummary : `${rawSummary.slice(0, 119)}…`;
  return createDshUserMessage({
    text: map.text,
    source: {
      kind: WIKIWIZ_AUTO_CONTEXT_SOURCE_KIND,
      form: "catalog",
      summary,
      packDigest: map.mapDigest,
      mode: "baseline",
      workspacePath: workspaceRoot,
      scopes: [...catalog.governedScopes],
      tokensUsed: map.tokensUsed,
      tokenBudget: map.tokenBudget,
      includedNodeIds: [...map.includedItems],
    },
  });
}

/**
 * Creates the `agent/pre-step` listener that injects the single static Turn-1 Tripwire Map.
 *
 * Exposed separately from {@link registerWikiWizAutoContext} so offline tests can drive the
 * listener directly without a live Cordis context.
 */
export function createWikiWizAutoContext(
  options: WikiWizAutoContextOptions,
): WikiWizAutoContextRuntime {
  const states = new Map<string, SessionTripwireState>();

  /**
   * Memoized canonical-root lookups keyed by the session's start directory (`D008`).
   *
   * The canonical resolver shells out to `git rev-parse --git-common-dir` for linked worktrees,
   * and `agent/pre-step` runs on every step, so resolving the same directory once per runtime
   * keeps turn-1 injection off the hot path. A vault never moves mid-session; a directory that
   * gains a manifest later still resolves through the next fresh runtime.
   */
  const canonicalRoots = new Map<string, string | null>();
  const canonicalResolveOptions: ResolveCanonicalWorkspaceRootOptions =
    options.resolveCanonicalVaultRoot !== undefined
      ? { resolveCanonicalVaultRoot: options.resolveCanonicalVaultRoot }
      : {};
  const canonicalRootFor = (startDirectory: string): string | null => {
    if (canonicalRoots.has(startDirectory)) {
      return canonicalRoots.get(startDirectory) ?? null;
    }
    const resolved = resolveCanonicalWorkspaceRoot(startDirectory, canonicalResolveOptions);
    if (canonicalRoots.size >= MAX_CACHED_CANONICAL_ROOTS) {
      const oldest = canonicalRoots.keys().next();
      if (!oldest.done) {
        canonicalRoots.delete(oldest.value);
      }
    }
    canonicalRoots.set(startDirectory, resolved);
    return resolved;
  };

  const stateFor = (key: string): SessionTripwireState => {
    const existing = states.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created: SessionTripwireState = {
      injectedWorkspaceRoots: new Set<string>(),
      injectedDigests: new Set<string>(),
      hydratedFromSession: false,
    };
    states.set(key, created);
    return created;
  };

  const buildInjection = async (payload: DshPreStepPayload): Promise<DshUserMessage | null> => {
    const startDirectory = await readStartDirectory(payload.agent, payload.signal);
    if (startDirectory === null) {
      return null;
    }
    const workspaceRoot = canonicalRootFor(startDirectory);
    if (workspaceRoot === null) {
      return null;
    }

    const state = stateFor(sessionKeyOf(payload.agent) ?? "anonymous");
    hydrateStateFromSession(payload.agent.session, state);
    if (state.injectedWorkspaceRoots.has(workspaceRoot)) {
      return null;
    }
    if (sessionHasTripwireForRoot(payload.agent.session, workspaceRoot)) {
      state.injectedWorkspaceRoots.add(workspaceRoot);
      return null;
    }

    let catalog: WikiWizTripwireCatalog | null;
    try {
      catalog = options.readCatalog(workspaceRoot, payload.signal);
    } catch (error) {
      safeWarn(options, "WikiWiz tripwire catalog read failed; skipping injection.", error);
      return null;
    }
    if (catalog === null) {
      return null;
    }

    const map = formatStaticTurn1TripwireMap({
      workspaceId: catalog.workspaceId,
      workspaceName: catalog.workspaceName,
      // Grouped per-area guardrail counts keep every governed area visible inside `<= 250` tokens
      // (`D008`), even on 200-node vaults; raw IDs stay a bounded high-signal sample.
      scopeCounts: [...catalog.scopeCounts],
      totalGuardrailCount: catalog.totalGuardrailCount,
      totalLandmineCount: catalog.totalLandmineCount,
      totalDecisionCount: catalog.totalDecisionCount,
      landmineIds: [...catalog.landmineIds],
      decisionIds: [...catalog.decisionIds],
      governedScopes: [...catalog.governedScopes],
    });
    if (state.injectedDigests.has(map.mapDigest)) {
      state.injectedWorkspaceRoots.add(workspaceRoot);
      return null;
    }

    state.injectedWorkspaceRoots.add(workspaceRoot);
    state.injectedDigests.add(map.mapDigest);
    return buildTripwireMessage(workspaceRoot, catalog, map);
  };

  const onPreStep: DshPreStepListener = async (payload, next) => {
    let injected: DshUserMessage | null = null;
    try {
      injected = await buildInjection(payload);
    } catch (error) {
      safeWarn(options, "WikiWiz tripwire injection failed; skipping.", error);
      injected = null;
    }

    const decision: DshPreStepDecision = await next();
    if (injected === null || decision.kind !== "enter") {
      return decision;
    }
    // Stability rule: spread the decision so `startsRequestSeries` and other fields survive.
    return { ...decision, messages: [injected, ...decision.messages] };
  };

  return {
    onPreStep,
    reset(): void {
      states.clear();
    },
  };
}

/**
 * Registers the tripwire listener on a Host context and returns a disposer.
 *
 * Missing `ctx.on` (unit-test mocks / older Host) is a benign no-op.
 */
export function registerWikiWizAutoContext(
  ctx: DshHostContext,
  options: WikiWizAutoContextOptions,
): DshDisposer {
  const runtime = createWikiWizAutoContext(options);
  const disposers: DshDisposer[] = [];

  const register = (event: string, listener: unknown): void => {
    if (typeof ctx.on !== "function") {
      return;
    }
    try {
      disposers.push(ctx.on(event, listener as (...args: unknown[]) => unknown));
    } catch (error) {
      safeWarn(options, `WikiWiz auto-context could not register ${event}.`, error);
    }
  };

  register("agent/pre-step", runtime.onPreStep);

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
