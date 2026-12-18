/**
 * Offline `Stop` hook evaluator (`D015`, `WOS-100`).
 *
 * A `Stop` hook is the cheapest possible nudge: when a turn ends without any WikiWiz sync, ask the
 * agent **once** whether the canonical docs it just invalidated still tell the truth. That costs
 * nothing (no model call, `< 50ms`, strictly **zero** network calls per `D014`) when the turn was
 * routine, and costs exactly one bounded continuation (`<= 350` tokens) when it was material.
 *
 * Allow (never nag) on:
 * - `continuationActive` — this turn *is* the hook's own continuation (loop guard).
 * - abnormal termination (`USER_CANCELED`, `ERROR`, budget/timeouts) — work is unfinished on purpose.
 * - `Auto-capture from chats` off (`D010`).
 * - the `(headSha, dirtyDiffDigest, transcriptSeq)` checkpoint already checked/captured this state.
 * - routine turns: no commits, no material edits, no human decision cue.
 *
 * Continue (at most once per turn) when:
 * - commits landed since the last capture,
 * - material edits landed (`>= 2` files, an infra/config anchor, or a canonical `wiki/` doc),
 * - or a high-precision human decision cue appeared on a zero-edit turn without a capture.
 *
 * The evaluator itself is pure: {@link readStopHookWorkspaceState} collects the cheap Git facts a
 * hook subprocess needs, then {@link evaluateStopCaptureNeed} decides.
 */

import path from "node:path";

import {
  matchNodeScopes,
  parseScopeSelectors,
} from "@wikiwiz/core/compiler/scope-matching.js";
import type { CanonicalVaultRootResolver, ParsedScopeSelector, ScopeSelector } from "@wikiwiz/core";

import { formatStopHookContinuationReason } from "../prompts.js";
import { scopesFromWorkspacePaths } from "../prompts.js";
import type {
  NormalizedStopHookInput,
  SessionCaptureCheckpointRecord,
  StopHookEvaluationDecision,
  StopHookMaterialityTrigger,
} from "../contracts.js";
import { STOP_HOOK_MATERIALITY_TRIGGERS } from "../contracts.js";
import { resolveCaptureSessionKey } from "./checkpoint.js";
import {
  isGitWorkingTree,
  readChangedPathsSince,
  readCommitsSince,
  readDirtyPaths,
  readHeadSha,
  readWorkspaceManifestAt,
  readWorktreeDiffDigest,
} from "../git-sync.js";
import { resolveCanonicalWorkspaceRoot } from "../runtime.js";

/** Upper bound on changed paths forwarded to the continuation prose. */
const MAX_REPORTED_PATHS = 12 as const;

/** Upper bound on canonical doc IDs named by the continuation prose. */
const MAX_CANDIDATE_DOCS = 8 as const;

/** Normalized termination reasons that mean "the turn did not finish on its own". */
const ABNORMAL_TERMINATION_REASONS: ReadonlySet<string> = new Set([
  "USER_CANCELED",
  "USER_CANCELLED",
  "CANCELED",
  "CANCELLED",
  "ABORTED",
  "INTERRUPTED",
  "ERROR",
  "FAILED",
  "TOOL_ERROR",
  "TIMEOUT",
  "BUDGET_EXCEEDED",
  "BUDGET_LIMIT",
  "MAX_TURNS",
  "MAX_INVOCATIONS",
  "MAX_FORCED_INVOCATIONS",
  "MAX_TOKEN_BUDGET_EXCEEDED",
  "TERMINAL_STEP_TYPE",
  "TERMINAL_CUSTOM_HOOK",
  "INJECTED_RESPONSE",
  "RATE_LIMITED",
]);

/** Path segments that mark an edit as architectural/infra rather than incidental. */
const INFRA_PATH_PATTERNS: readonly RegExp[] = [
  /(^|\/)(package\.json|pnpm-workspace\.ya?ml|pnpm-lock\.ya?ml|package-lock\.json|yarn\.lock)$/u,
  /(^|\/)tsconfig[^/]*\.json$/u,
  /(^|\/)(Dockerfile|docker-compose[^/]*\.ya?ml|\.dockerignore)$/u,
  /(^|\/)(\.github|\.gitlab|\.circleci)\//u,
  /(^|\/)(Scripts|scripts)\//u,
  /(^|\/)\.wikiwiz\/(config\.yaml|[^/]*\.ya?ml)$/u,
  /(^|\/)(AGENTS\.md|CLAUDE\.md|README\.md)$/u,
  /(^|\/)[^/]*\.config\.(js|cjs|mjs|ts|cts|mts)$/u,
  /(^|\/)(turbo\.json|nx\.json|vite\.config\.[cm]?[jt]s|eslint\.config\.[cm]?[jt]s)$/u,
  /(^|\/)(wrangler\.(?:toml|jsonc?)|vercel\.json|netlify\.toml|fly\.toml|_redirects|_headers|\.assetsignore)$/u,
];

/**
 * High-precision human decision cues (`D015`).
 *
 * Deliberately conservative: a false negative only costs a missing nudge, while a false positive
 * interrupts a focused turn. Bare acknowledgements ("ok", "yes", "continue") are never cues.
 */
const HUMAN_DECISION_CUE_PATTERNS: readonly RegExp[] = [
  /\b(?:let'?s|we should|we'?ll|i want to|i'?d like to)\s+(?:use|switch|go with|adopt|move|change|drop|remove|add|rename)\b/iu,
  /\b(?:switch|move|migrate|change)\s+(?:from|to|over to)\b/iu,
  /\bfrom now on\b/iu,
  /\b(?:don'?t|do not|never)\s+(?:use|add|commit|store|write|call)\b/iu,
  /\balways\s+(?:use|prefer|keep|run|write|store)\b/iu,
  /\b(?:prefer|favou?r)\b.+\bover\b/iu,
  /\binstead of\b/iu,
  /\b(?:we|i|you)\s+(?:decided|agreed|approved|ruled)\b/iu,
  /\b(?:decision|rule|policy|principle)\s*:/iu,
  /\b(?:remember|note|keep in mind)\s+(?:that|this)\b/iu,
  /\b(?:reject|rejected|drop|droped|abandon|abandoned)\s+(?:the|this|that)\b/iu,
  /\bthis is (?:the )?(?:new )?(?:standard|convention|rule)\b/iu,
];

/** One canonical document available for candidate-doc matching. */
export interface StopHookCanonicalDoc {
  readonly nodeId: string;
  readonly title?: string;
  readonly scopes: readonly ScopeSelector[];
}

/** Everything the evaluator needs to know about the workspace, collected cheaply. */
export interface StopHookWorkspaceState {
  readonly workspaceId: string;
  readonly workspacePath: string;
  readonly workspaceName?: string;
  /** Manifest `workspace.nodes_dir` (defaults to `"wiki"`). */
  readonly nodesDir?: string;
  readonly headSha: string | null;
  /** Digest of the uncommitted working tree (`readWorktreeDiffDigest`). */
  readonly dirtyDiffDigest: string | null;
  /** Highest transcript turn sequence the harness knows about (`null` when unknown). */
  readonly transcriptSeq: number | null;
  /** Commits landed **since the last checkpoint** (the reader already scopes this range). */
  readonly committedShas: readonly string[];
  /** Uncommitted vault-relative paths. */
  readonly dirtyPaths: readonly string[];
  /** Union of committed-since-checkpoint and dirty paths. */
  readonly changedPaths: readonly string[];
  /** Optional canonical docs the hook could resolve, for candidate-doc naming. */
  readonly canonicalDocs?: readonly StopHookCanonicalDoc[];
}

/** Input to the pure evaluator. */
export interface StopHookEvaluationInput {
  readonly stop: NormalizedStopHookInput;
  readonly workspace: StopHookWorkspaceState | null;
  readonly checkpoint: SessionCaptureCheckpointRecord | null;
  /** `ai.settings` `Auto-capture from chats` (`D010`). */
  readonly autoCaptureEnabled: boolean;
  /** Optional scopes to match candidate docs when the turn changed no files. */
  readonly defaultScopes?: readonly ScopeSelector[];
}

/** `true` when the host terminated the turn abnormally (cancel/error/budget). */
export function isAbnormalTermination(reason: string | undefined): boolean {
  const normalized = typeof reason === "string" ? reason.trim().toUpperCase().replace(/[\s-]+/gu, "_") : "";
  if (normalized.length === 0) {
    return false;
  }
  return ABNORMAL_TERMINATION_REASONS.has(normalized);
}

/** `true` when the text carries a high-precision durable human decision cue. */
export function hasHumanDecisionCue(text: string | undefined): boolean {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed.length < 12) {
    return false;
  }
  return HUMAN_DECISION_CUE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/** `true` when the path is an architectural/infra anchor rather than incidental code. */
export function isStopHookInfraPath(vaultRelativePath: string): boolean {
  const normalized = vaultRelativePath.replace(/\\/gu, "/").replace(/^\.\//u, "");
  return INFRA_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

function allow(
  sessionKey: string,
  workspaceId: string | undefined,
  reason: string,
): StopHookEvaluationDecision {
  return {
    kind: "allow",
    sessionKey,
    ...(workspaceId !== undefined ? { workspaceId } : {}),
    reason,
  };
}

function hasCaptureOnRecord(checkpoint: SessionCaptureCheckpointRecord | null): boolean {
  if (checkpoint === null) {
    return false;
  }
  return checkpoint.capturedNodeIds.length > 0 || checkpoint.proposedNodeIds.length > 0;
}

/**
 * `true` when the stored checkpoint already covers this exact tree/transcript state.
 *
 * A tree-only stamp (from `wikiwiz_capture` / `proposals_submit`, which cannot know the transcript
 * sequence) satisfies any sequence for the same tree; a `Stop` stamp additionally requires the same
 * transcript sequence, so one human turn is never nagged twice.
 */
export function isCaptureCheckpointSatisfied(
  checkpoint: SessionCaptureCheckpointRecord | null,
  workspace: StopHookWorkspaceState,
): boolean {
  if (checkpoint === null) {
    return false;
  }
  if (
    checkpoint.lastCheckedHeadSha !== workspace.headSha ||
    checkpoint.lastCheckedDiffDigest !== workspace.dirtyDiffDigest
  ) {
    return false;
  }
  if (checkpoint.lastCheckedTranscriptSeq === null || workspace.transcriptSeq === null) {
    return true;
  }
  return checkpoint.lastCheckedTranscriptSeq === workspace.transcriptSeq;
}

/** Resolves canonical doc IDs affected by the turn's paths (scopes first, then defaults). */
export function resolveStopCandidateDocIds(input: {
  readonly workspace: StopHookWorkspaceState;
  readonly changedPaths: readonly string[];
  readonly defaultScopes?: readonly ScopeSelector[];
}): readonly string[] {
  const docs = input.workspace.canonicalDocs ?? [];
  if (docs.length === 0) {
    return [];
  }
  const pathScopes = parseScopeSelectors(scopesFromWorkspacePaths([...input.changedPaths]));
  const fallbackScopes = parseScopeSelectors([...(input.defaultScopes ?? [])]);
  const ordered: string[] = [];
  const pushMatches = (scopes: readonly ParsedScopeSelector[]): void => {
    if (scopes.length === 0) {
      return;
    }
    for (const doc of docs) {
      if (doc.scopes.length === 0 || ordered.includes(doc.nodeId)) {
        continue;
      }
      if (matchNodeScopes(scopes, doc.scopes).length > 0) {
        ordered.push(doc.nodeId);
        if (ordered.length >= MAX_CANDIDATE_DOCS) {
          return;
        }
      }
    }
  };
  pushMatches(pathScopes);
  pushMatches(fallbackScopes);
  return ordered.slice(0, MAX_CANDIDATE_DOCS);
}

/** Computes which materiality triggers fired for this turn. */
export function detectStopMaterialityTriggers(input: {
  readonly workspace: StopHookWorkspaceState;
  readonly stop: NormalizedStopHookInput;
  readonly checkpoint: SessionCaptureCheckpointRecord | null;
}): readonly StopHookMaterialityTrigger[] {
  const settled = new Set<string>(input.checkpoint?.committedShas ?? []);
  const committed = input.workspace.committedShas.filter((sha) => !settled.has(sha));
  const changedPaths = input.workspace.changedPaths;
  const nodesDir = (input.workspace.nodesDir ?? "wiki").replace(/\/+$/u, "");
  const captured = hasCaptureOnRecord(input.checkpoint);

  const triggers: StopHookMaterialityTrigger[] = [];
  if (committed.length > 0) {
    triggers.push("committed-changes");
  }
  const infraEdit = changedPaths.some((path) => isStopHookInfraPath(path));
  if (changedPaths.length >= 2 || infraEdit) {
    triggers.push("architectural-or-infra-edit");
  }
  if (changedPaths.some((path) => path === nodesDir || path.startsWith(`${nodesDir}/`))) {
    triggers.push("canonical-doc-overlap");
  }
  if (changedPaths.length === 0 && !captured && hasHumanDecisionCue(input.stop.lastUserInput)) {
    triggers.push("human-decision-cue");
  }
  // Deterministic order, never the incidental discovery order.
  return STOP_HOOK_MATERIALITY_TRIGGERS.filter((trigger) => triggers.includes(trigger));
}

/**
 * Evaluates one `Stop` hook payload: `allow` (say nothing) or `continue` (one bounded sync pass).
 *
 * Pure and offline (`D014`): no filesystem access, no Git, no model, no network.
 */
export function evaluateStopCaptureNeed(
  input: StopHookEvaluationInput,
): StopHookEvaluationDecision {
  const sessionKey = resolveCaptureSessionKey(input.stop.sessionId);
  const workspace = input.workspace;
  if (workspace === null) {
    return allow(sessionKey, undefined, "no-workspace");
  }
  const workspaceId = workspace.workspaceId;

  if (input.stop.continuationActive === true) {
    return allow(sessionKey, workspaceId, "continuation-active");
  }
  if (isAbnormalTermination(input.stop.terminationReason)) {
    return allow(sessionKey, workspaceId, "abnormal-termination");
  }
  if (!input.autoCaptureEnabled) {
    return allow(sessionKey, workspaceId, "auto-capture-disabled");
  }
  if (isCaptureCheckpointSatisfied(input.checkpoint, workspace)) {
    return allow(
      sessionKey,
      workspaceId,
      hasCaptureOnRecord(input.checkpoint) ? "already-captured" : "already-checked",
    );
  }

  const triggers = detectStopMaterialityTriggers({
    workspace,
    stop: input.stop,
    checkpoint: input.checkpoint,
  });
  if (triggers.length === 0) {
    return allow(sessionKey, workspaceId, "routine-turn");
  }

  const changedPaths = [...new Set(workspace.changedPaths)].slice(0, MAX_REPORTED_PATHS);
  const candidateDocIds = resolveStopCandidateDocIds({
    workspace,
    changedPaths,
    ...(input.defaultScopes !== undefined ? { defaultScopes: input.defaultScopes } : {}),
  });
  const continuationReason = formatStopHookContinuationReason({
    workspaceId,
    ...(workspace.workspaceName !== undefined ? { workspaceName: workspace.workspaceName } : {}),
    triggers,
    changedPaths,
    candidateDocIds,
  });
  return {
    kind: "continue",
    sessionKey,
    workspaceId,
    triggers,
    candidateDocIds,
    changedPaths,
    continuationReason,
  };
}

/**
 * Collects the cheap Git facts one `Stop` hook subprocess needs.
 *
 * `lastCheckedHeadSha` scopes the commit/change ranges so a capture performed after a commit is not
 * re-nagged on the next `Stop`. Returns `null` outside a WikiWiz vault (the hook then allows).
 */
export function readStopHookWorkspaceState(
  input: {
    readonly cwd?: string;
    readonly workspacePath?: string;
    /** Active Git worktree root to inspect for commits/dirty edits when running in a linked worktree. */
    readonly worktreePath?: string;
    readonly transcriptSeq?: number | null;
    readonly lastCheckedHeadSha?: string | null;
    readonly canonicalDocs?: readonly StopHookCanonicalDoc[];
    readonly resolveCanonicalVaultRoot?: CanonicalVaultRootResolver;
  } = {},
): StopHookWorkspaceState | null {
  const candidate = input.workspacePath ?? input.cwd;
  const workspacePath = resolveCanonicalWorkspaceRoot(candidate, {
    ...(input.resolveCanonicalVaultRoot !== undefined
      ? { resolveCanonicalVaultRoot: input.resolveCanonicalVaultRoot }
      : {}),
  });
  if (workspacePath === null) {
    return null;
  }
  const manifest = readWorkspaceManifestAt(workspacePath);
  if (manifest === null) {
    return null;
  }
  // Canonical docs and sidecars live at the primary checkout (`workspacePath`, D008), while the
  // agent's commits and dirty edits live in its active linked worktree (`gitRoot`) when present.
  const worktreeCandidate = input.worktreePath ?? candidate;
  const gitRoot =
    worktreeCandidate !== undefined &&
    path.resolve(worktreeCandidate) !== workspacePath &&
    isGitWorkingTree(worktreeCandidate)
      ? path.resolve(worktreeCandidate)
      : workspacePath;
  const sinceSha = input.lastCheckedHeadSha ?? null;
  const committedShas = readCommitsSince(gitRoot, sinceSha);
  const dirtyPaths = readDirtyPaths(gitRoot);
  const committedPaths = readChangedPathsSince(gitRoot, sinceSha);
  const changedPaths = [...new Set([...committedPaths, ...dirtyPaths])].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return {
    workspaceId: manifest.workspace.id,
    workspacePath,
    workspaceName: manifest.workspace.name,
    nodesDir: manifest.workspace.nodesDir,
    headSha: readHeadSha(gitRoot),
    dirtyDiffDigest: readWorktreeDiffDigest(gitRoot),
    transcriptSeq:
      typeof input.transcriptSeq === "number" && Number.isFinite(input.transcriptSeq)
        ? Math.trunc(input.transcriptSeq)
        : null,
    committedShas,
    dirtyPaths,
    changedPaths,
    ...(input.canonicalDocs !== undefined ? { canonicalDocs: input.canonicalDocs } : {}),
  };
}
