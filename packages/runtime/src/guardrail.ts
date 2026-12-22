/**
 * Cross-harness PreToolUse guardrail engine (`D007`, `D008`, `D012`, `D013`).
 *
 * WikiWiz's pull-first protocol only works if `wikiwiz_check` actually runs. This module is the
 * host-neutral half of that enforcement: a harness adapter (DSH `tools/pre-execute`, a Claude Code
 * `PreToolUse` hook, a Code-OSS command interceptor, a Cursor rules hook) normalizes its own payload
 * into a `NormalizedPreToolCall`, then asks {@link evaluatePreToolGuardrail} for a decision.
 *
 * 1. **Session Guardrail Ledger** — per session key, remembers which guardrail node IDs and which
 *    `path:` scopes this session already inspected through `wikiwiz_check` / `node_read`. Coverage is
 *    persisted to `.wikiwiz/telemetry.sqlite` (`guardrail_coverage:<workspaceId>:<sessionId>`) and
 *    can be back-filled by replaying committed `tool/call` / `tool/result` events, so resuming an
 *    agent does not re-ask for checks it already completed.
 * 2. **Deny exactly once per uncovered scope** — the first mutation that touches a file governed by
 *    an active `landmine`, `killed-approach`, or invariant-bearing `spec`/`decision` is denied,
 *    naming the exact `wikiwiz_check` call to run. After that check, every later mutation in the
 *    same scope passes.
 * 3. **Pre-commit / pre-push gate** — `git commit` / `git merge` / `git push` / `gh pr create` are
 *    denied while the session holds governed edits that have not yet passed through
 *    `wikiwiz_check` (the post-edit verification step), then allowed on retry.
 * 4. **Two-Horizon & pre-triage tracker gate** (`D009`, `D011`, `WOS-189`) — the first tracker
 *    write/triage mutation (`CreateIssue`, `UpdateIssue`, `BulkUpdateIssue`, `PostComment`,
 *    `save_issue`, `issue_write`, plus configured `planning.mcp_create_tools` and GitHub/Jira
 *    issue updates/comments) is denied **at most once per session** until `wikiwiz_check` (or
 *    governing Two-Horizon context inspection) has run. Read-only tracker tools (`ListIssues`,
 *    `RetrieveEntities`, `get_issue`, `search_issues`, etc.) always pass with zero friction
 *    (`D008 pre_execute_unguarded_zero_friction: true`).
 * 5. **SQLite-backed coverage** (`D012`) — when a {@link SessionGuardrailCoverageStore} is attached,
 *    the ledger reads and writes the locked `guardrail_coverage:<workspaceId>:<sessionId>` row
 *    through `TelemetryStore.getSessionGuardrailCoverage` / `upsertSessionGuardrailCoverage`.
 *    A restart then recovers coverage immediately instead of replaying session JSONLs; event replay
 *    remains the fallback for sessions with no persisted row.
 *
 * ## Guardrail semantics & Pre-Proposal vs. `PreToolUse` boundary (`WOS-177`, `WOS-189`)
 *
 * The gate is deliberately narrower than `wikiwiz_check`'s report: only guardrails that can be
 * *violated by writing code* block a mutation. A ratified decision with no machine-checkable
 * invariant, or a plain active `spec`, is reported by `wikiwiz_check` but never gates a file edit
 * (`pre_execute_unguarded_zero_friction`, `D008`). Retired (`superseded` / `archived`) and
 * unratified (`exploratory` / `hypothesis`) nodes never bind (`D003`).
 *
 * `PreToolUse` deliberately remains scoped to `file-mutation`, guarded `shell-command` Git actions,
 * and once-per-session tracker write/triage mutations (`D009`, `WOS-189`):
 * - Pre-proposal/pre-plan/pre-ticketing audits (`require-pre-proposal-context-check-before-plans-fixe`)
 *   occur during text reasoning and discovery, so they are enforced via `AGENTS.md`,
 *   `CANONICAL_WIKIWIZ_SKILL_MD`, the `SessionStart` Turn-1 Tripwire Map (with resolved
 *   `workspace_path`), `wikiwiz_check`'s description + optional `scopes` parameter, and the
 *   once-per-session tracker write/triage gate.
 * - Gating read-only discovery tools (`ListIssues`, `RetrieveEntities`, `read_file`, etc.) or
 *   unrelated MCP servers would violate `pre_execute_unguarded_zero_friction: true` (`D008`) and
 *   `pre_tool_hook_fail_open: true` (`D013`), causing false positives while agents gather context.
 * - Pre-proposal `wikiwiz_check` calls carrying `scopes` (with or without `paths`) still record
 *   their resolved scopes and inspected node IDs on this ledger so later tracker mutations and
 *   governed edits pass without redundant prompts.
 *
 * ## Failure policy
 *
 * A guardrail gate must never brick a workspace (`pre_tool_hook_fail_open`). A missing manifest, an
 * unreadable vault, a malformed payload, or a hostile session identifier degrades to an `allow`
 * decision carrying a `failOpenReason`, while `./Scripts/verify.sh` still catches a broken vault.
 *
 * ## Harness boundary
 *
 * Nothing here knows a harness by name: no host context object is introspected, no host home
 * directory is read, and no host SDK is imported. `D013` places this module in `@wikiwiz/runtime` so
 * DSH, MCP, Code-OSS, and the CLI share one enforcement engine.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";

import { matchNodeScopes, parseScopeSelectors } from "@wikiwiz/core/compiler/scope-matching.js";
import type {
  NodeInvariants,
  NodeType,
  ScopeSelector,
  WikiNode,
  WorkspacePlanningConfig,
} from "@wikiwiz/core";

import type {
  NormalizedPreToolCall,
  PreExecuteGuardrailPreview,
  PreToolGuardrailDecision,
  PreToolGuardrailDenialCode,
  PreToolGuardrailTrigger,
  WikiWizToolCallContext,
} from "./contracts.js";
import { detectGuardedGitBashAction, isScopeSelector } from "./contracts.js";
import {
  TWO_HORIZON_GOVERNANCE_NODE_IDS,
  formatPreExecuteGuardrailDenial,
  formatPreExecuteTwoHorizonDenial,
  isTrackerIssueCreationCall,
  isTrackerMutationCall,
  scopesFromWorkspacePaths,
} from "./prompts.js";
import type { TrackerMutationKind } from "./prompts.js";
import { hasWikiWizManifest } from "./vault.js";
import {
  HOST_TOOL_READ_MODE,
  findNearestVaultRoot,
  openWorkspaceRuntime,
} from "./runtime.js";
import type { WorkspaceRuntime } from "./runtime.js";
import { summarizeNodeBody } from "./tools/search.js";
import type {
  SessionGuardrailCoveragePatch,
  SessionGuardrailCoverageStore,
} from "./telemetry.js";

/**
 * Canonical Host tool names whose *successful* execution counts as inspecting guardrails.
 *
 * Declared here (not in `tools/check.ts` / `tools/node-read.ts`) so session-log hydration and the
 * tools can never disagree; those modules import these constants and `tools/index.ts` re-checks
 * them against the registered tool list via {@link assertGuardrailInspectionToolNames}.
 */
export const WIKIWIZ_CHECK_TOOL_NAME = "wikiwiz_check" as const;
export const NODE_READ_TOOL_NAME = "node_read" as const;

/** Tool names that record guardrail coverage for the current session. */
export const WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES = [
  WIKIWIZ_CHECK_TOOL_NAME,
  NODE_READ_TOOL_NAME,
] as const;

/** Registered tool names that may have mutated a workspace file (used for resume hydration). */
export const WIKIWIZ_FILE_MUTATION_TOOL_NAMES = ["edit", "write"] as const;

const FILE_MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set(WIKIWIZ_FILE_MUTATION_TOOL_NAMES);

/** Upper bound on tracked sessions before the oldest session is evicted. */
const MAX_TRACKED_SESSIONS = 64 as const;

/** Upper bound on remembered guardrail node IDs per session. */
const MAX_INSPECTED_NODE_IDS_PER_SESSION = 512 as const;

/** Upper bound on remembered checked scope selectors per session. */
const MAX_CHECKED_SCOPES_PER_SESSION = 512 as const;

/** Upper bound on pending governed edits per session. */
const MAX_PENDING_EDITS_PER_SESSION = 128 as const;

/** Upper bound on in-flight `tool/call` records awaiting their `tool/result`. */
const MAX_PENDING_CALLS_PER_SESSION = 64 as const;

/** Maximum committed session events replayed when hydrating a resumed session. */
const MAX_HYDRATION_EVENTS = 4_000 as const;

/** Default freshness window for the per-workspace guardrail index. */
export const DEFAULT_GUARDRAIL_CACHE_TTL_MS = 30_000 as const;

/** Gate guardrail families that can be violated by a code mutation. */
export type GuardrailGateKind = "landmine" | "killed-approach" | "invariant";

/** A resolved, gate-binding guardrail. */
export interface GateGuardrail {
  readonly nodeId: string;
  readonly kind: GuardrailGateKind;
  readonly type: NodeType;
  readonly title: string;
  readonly summary: string;
  readonly invariants: NodeInvariants;
  readonly scopes: readonly ScopeSelector[];
}

/** One governed edit awaiting post-edit `wikiwiz_check` verification before a Git operation. */
export interface PendingGovernedEdit {
  /**
   * Workspace-relative POSIX path when unscoped (`primary` checkout) or worktree-scoped key
   * (`wt:<worktreeKey>::<relativePath>`) for linked Git worktrees (`WOS-174`).
   */
  readonly path: string;
  /** Guardrail previews captured at edit time (`[]` for hydrated entries until resolved). */
  readonly guardrails: readonly PreExecuteGuardrailPreview[];
}

// ============================================================================
// Locked `WOS-174` per-worktree / per-session commit-gate scoping seam (`D008`, `D012`)
// ============================================================================

/** Canonical worktree key for edits made in the primary vault checkout (unscoped wire form). */
export const PRIMARY_WORKTREE_KEY = "primary" as const;

/** Prefix marking a worktree-scoped `pendingEditPaths` entry (`wt:<worktreeKey>::<relativePath>`). */
export const WORKTREE_PENDING_EDIT_PREFIX = "wt:" as const;

/** Delimiter separating `<worktreeKey>` from `<relativePath>` inside scoped `pendingEditPaths`. */
export const WORKTREE_PENDING_EDIT_SEPARATOR = "::" as const;

/**
 * Locked worktree/checkout scope for isolating `pendingEditPaths` across sibling linked Git
 * worktrees sharing one canonical primary `.wikiwiz/telemetry.sqlite` (`D008`, `WOS-174`).
 */
export interface WorktreeCommitGateScope {
  /** Normalized absolute checkout root of the active worktree (or primary vault root). */
  readonly worktreeRoot: string;
  /**
   * Deterministic key: `"primary"` when `worktreeRoot` matches the canonical `workspacePath`, or
   * `<sanitized-basename>-<8-hex-sha256>` for a linked worktree / separate code checkout.
   */
  readonly worktreeKey: string;
  /** Optional harness session identity that originated the tool call. */
  readonly sessionId?: string;
}

/** Input to {@link resolveWorktreeCommitGateScope}. */
export interface ResolveWorktreeCommitGateScopeInput {
  /** Canonical primary vault root (`D008`). */
  readonly workspacePath: string;
  /** Active Git worktree / checkout root when known (defaults to `workspacePath`). */
  readonly worktreeRoot?: string | null;
  /** Optional harness session identity. */
  readonly sessionId?: string;
}

/** Parsed representation of one `pendingEditPaths` entry (legacy/primary unscoped or scoped). */
export interface ParsedScopedPendingEditKey {
  /** Scoped `<worktreeKey>` for linked worktrees, or `null` for primary/legacy bare paths. */
  readonly worktreeKey: string | null;
  /** Normalized workspace-relative POSIX path (e.g. `"packages/runtime/src/guardrail.ts"`). */
  readonly relativePath: string;
}

function normalizeRootForComparison(rawRoot: string): string {
  const resolved = path.resolve(rawRoot).replace(/\\/gu, "/");
  const stripped = resolved.replace(/\/+$/u, "");
  return stripped.length > 0 ? stripped : resolved;
}

/**
 * Resolves a deterministic {@link WorktreeCommitGateScope} for one tool invocation (`WOS-174`).
 *
 * When `worktreeRoot` is absent or matches `workspacePath`, returns `worktreeKey: "primary"` so
 * primary-checkout entries stay bare `<relativePath>` strings (100% backward compatible with
 * existing SQLite rows and tests). Distinct linked worktrees receive a stable `<slug>-<hash8>` key.
 */
export function resolveWorktreeCommitGateScope(
  input: ResolveWorktreeCommitGateScopeInput,
): WorktreeCommitGateScope {
  const canonicalRoot = normalizeRootForComparison(input.workspacePath);
  const rawWorktree =
    typeof input.worktreeRoot === "string" && input.worktreeRoot.trim().length > 0
      ? normalizeRootForComparison(input.worktreeRoot.trim())
      : canonicalRoot;
  const sessionId =
    typeof input.sessionId === "string" && input.sessionId.trim().length > 0
      ? input.sessionId.trim()
      : undefined;

  if (rawWorktree === canonicalRoot) {
    return {
      worktreeRoot: canonicalRoot,
      worktreeKey: PRIMARY_WORKTREE_KEY,
      ...(sessionId !== undefined ? { sessionId } : {}),
    };
  }

  const baseName = path.posix.basename(rawWorktree);
  const slug = baseName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 24);
  const hash = createHash("sha256").update(rawWorktree).digest("hex").slice(0, 8);
  const worktreeKey = slug.length > 0 ? `${slug}-${hash}` : `wt-${hash}`;

  return {
    worktreeRoot: rawWorktree,
    worktreeKey,
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
}

/** Parses one `pendingEditPaths` entry into its optional `worktreeKey` and relative POSIX path. */
export function parseScopedPendingEditKey(entry: string): ParsedScopedPendingEditKey {
  const trimmed = typeof entry === "string" ? entry.trim() : "";
  if (trimmed.startsWith(WORKTREE_PENDING_EDIT_PREFIX)) {
    const sepIndex = trimmed.indexOf(
      WORKTREE_PENDING_EDIT_SEPARATOR,
      WORKTREE_PENDING_EDIT_PREFIX.length,
    );
    if (sepIndex > WORKTREE_PENDING_EDIT_PREFIX.length) {
      const worktreeKey = trimmed
        .slice(WORKTREE_PENDING_EDIT_PREFIX.length, sepIndex)
        .trim();
      const relativePath = normalizeWorkspacePath(
        trimmed.slice(sepIndex + WORKTREE_PENDING_EDIT_SEPARATOR.length),
      );
      if (worktreeKey.length > 0 && relativePath.length > 0) {
        return { worktreeKey, relativePath };
      }
    }
  }
  return {
    worktreeKey: null,
    relativePath: normalizeWorkspacePath(trimmed),
  };
}

/**
 * Formats one workspace-relative path for `pendingEditPaths` storage (`WOS-174`):
 * - Primary checkout (`worktreeKey === "primary"`) or omitted scope -> bare `<relativePath>`.
 * - Linked worktree -> `wt:<worktreeKey>::<relativePath>` (idempotent if already prefixed).
 */
export function formatScopedPendingEditKey(
  relativePath: string,
  scope?: WorktreeCommitGateScope | null,
): string {
  const normalized = parseScopedPendingEditKey(relativePath).relativePath;
  if (normalized.length === 0) {
    return "";
  }
  if (
    scope === undefined ||
    scope === null ||
    scope.worktreeKey.trim().length === 0 ||
    scope.worktreeKey === PRIMARY_WORKTREE_KEY
  ) {
    return normalized;
  }
  return `${WORKTREE_PENDING_EDIT_PREFIX}${scope.worktreeKey}${WORKTREE_PENDING_EDIT_SEPARATOR}${normalized}`;
}

/**
 * Whether one persisted `pendingEditPaths` entry belongs to the active `scope` (`WOS-174`).
 *
 * - Omitted scope matches all entries (legacy behavior).
 * - Primary checkout matches unscoped/legacy entries (`worktreeKey === null`) and `"primary"`.
 * - A linked worktree matches strictly its own `worktreeKey`, ignoring sibling worktrees' edits.
 */
export function pendingEditMatchesWorktreeScope(
  entry: string,
  scope?: WorktreeCommitGateScope | null,
): boolean {
  if (scope === undefined || scope === null) {
    return true;
  }
  const parsed = parseScopedPendingEditKey(entry);
  if (scope.worktreeKey === PRIMARY_WORKTREE_KEY) {
    return parsed.worktreeKey === null || parsed.worktreeKey === PRIMARY_WORKTREE_KEY;
  }
  return parsed.worktreeKey === scope.worktreeKey;
}

/** Result of replaying a session's committed events into the ledger. */
export interface SessionHydrationSummary {
  readonly sessionKey: string;
  readonly scannedEvents: number;
  readonly replayedInspections: number;
  readonly replayedEdits: number;
  /** `true` when a previous hydration already ran for this session key. */
  readonly alreadyHydrated: boolean;
}

/** Returns the first key of a map without relying on iterator-result typing. */
function firstKey<K>(map: ReadonlyMap<K, unknown>): K | undefined {
  for (const key of map.keys()) {
    return key;
  }
  return undefined;
}

/** Returns the first value of a set without relying on iterator-result typing. */
function firstSetValue<T>(values: ReadonlySet<T>): T | undefined {
  for (const value of values) {
    return value;
  }
  return undefined;
}

// ============================================================================
// Pure path & guardrail helpers
// ============================================================================

/** Normalizes a path to workspace-relative POSIX form (`\` -> `/`, no `./`, no trailing `/`). */
export function normalizeWorkspacePath(rawPath: string): string {
  return rawPath
    .replace(/\\/gu, "/")
    .replace(/^\.\//u, "")
    .replace(/\/+$/u, "")
    .trim();
}

/**
 * The `0`-friction predicate: does this node bind a *mutation*?
 *
 * Only actively-governed `landmine`, `killed-approach`, and invariant-bearing `spec` / `decision`
 * nodes gate. `exploratory` / `hypothesis` / `superseded` / `archived` never bind (`D003`).
 */
export function isGateGuardrailNode(node: WikiNode): boolean {
  if (node.status !== "active-truth" && node.status !== "ratified-decision") {
    return false;
  }
  if (node.type === "landmine" || node.type === "killed-approach") {
    return true;
  }
  if (node.type === "spec" || node.type === "decision") {
    return Object.keys(node.invariants).length > 0;
  }
  return false;
}

/** Classifies a gate guardrail into the constraint family shown in the denial message. */
export function classifyGateGuardrailKind(node: WikiNode): GuardrailGateKind {
  if (node.type === "landmine") {
    return "landmine";
  }
  if (node.type === "killed-approach") {
    return "killed-approach";
  }
  return "invariant";
}

function toGateGuardrail(node: WikiNode): GateGuardrail {
  return {
    nodeId: node.id,
    kind: classifyGateGuardrailKind(node),
    type: node.type,
    title: node.title,
    summary: summarizeNodeBody(node.body, 180),
    invariants: node.invariants,
    scopes: node.scopes,
  };
}

/**
 * Resolves every gate-binding guardrail that governs one or more workspace-relative paths.
 *
 * Pure and deterministic: the result is de-duplicated by node ID and sorted by node ID so denial
 * text never depends on snapshot ordering.
 */
export function resolveGateGuardrailsForPaths(
  nodes: readonly WikiNode[],
  relativePaths: readonly string[],
): readonly GateGuardrail[] {
  const normalized = relativePaths
    .map((candidate) => normalizeWorkspacePath(candidate))
    .filter((candidate) => candidate.length > 0 && !candidate.startsWith(".."));
  if (normalized.length === 0) {
    return [];
  }
  const callerScopes = parseScopeSelectors(scopesFromWorkspacePaths(normalized));
  if (callerScopes.length === 0) {
    return [];
  }
  const resolved: GateGuardrail[] = [];
  for (const node of nodes) {
    if (!isGateGuardrailNode(node)) {
      continue;
    }
    if (matchNodeScopes(callerScopes, node.scopes).length === 0) {
      continue;
    }
    resolved.push(toGateGuardrail(node));
  }
  resolved.sort((left, right) => (left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0));
  return resolved;
}

/** Converts a gate guardrail into the denial formatter's preview shape. */
export function toGuardrailPreview(guardrail: GateGuardrail): PreExecuteGuardrailPreview {
  return {
    nodeId: guardrail.nodeId,
    kind: guardrail.kind,
    title: guardrail.title,
    ...(guardrail.summary.length > 0 ? { summary: guardrail.summary } : {}),
    invariants: guardrail.invariants,
  };
}

/**
 * Does one `wikiwiz_check({ paths })` entry cover a pending edit? Handles exact files, directory
 * prefixes, `dir/**`, `dir/*`, repo-wide `"."` / `"**"`, and worktree-scoped pending keys
 * (`wt:<worktreeKey>::<relativePath>`, `WOS-174`).
 *
 * When both `pendingPath` and `checkEntry` carry a `worktreeKey`, they match only when the keys
 * are equal; an unscoped `checkEntry` (from canonical primary `workspace_path`) matches the
 * unwrapped `relativePath`.
 */
export function pathIsCoveredByCheckEntry(pendingPath: string, checkEntry: string): boolean {
  const parsedPending = parseScopedPendingEditKey(pendingPath);
  const parsedCheck = parseScopedPendingEditKey(checkEntry);
  if (
    parsedCheck.worktreeKey !== null &&
    parsedPending.worktreeKey !== parsedCheck.worktreeKey
  ) {
    return false;
  }
  const target = parsedPending.relativePath;
  const check = parsedCheck.relativePath;
  if (check.length === 0 || check === "." || check === ".." || check === "**") {
    return true;
  }
  if (target === check) {
    return true;
  }
  if (check.endsWith("/**")) {
    const base = check.slice(0, -3);
    return target === base || target.startsWith(`${base}/`);
  }
  if (check.endsWith("/*")) {
    const base = check.slice(0, -2);
    const rest = target.startsWith(`${base}/`) ? target.slice(base.length + 1) : "";
    return rest.length > 0 && !rest.includes("/");
  }
  return target.startsWith(`${check}/`);
}

/**
 * Reads the workspace-relative file path named by an `edit` / `write` tool call. Returns `null`
 * for anything that is not a plain non-empty `file_path` string (never throws).
 */
export function readExecFilePath(
  argumentsRecord: Readonly<Record<string, unknown>> | null,
): string | null {
  if (argumentsRecord === null) {
    return null;
  }
  const raw = argumentsRecord["file_path"];
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Converts an absolute or relative tool `file_path` into a workspace-relative POSIX path.
 * Returns `null` when the path escapes the workspace (guardrails are workspace-scoped).
 */
export function toWorkspaceRelativePath(workspacePath: string, filePath: string): string | null {
  const raw = filePath.trim();
  if (raw.length === 0) {
    return null;
  }
  const absolute = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(workspacePath, raw);
  const relative = path.relative(workspacePath, absolute);
  if (relative.length === 0) {
    return null;
  }
  const normalized = normalizeWorkspacePath(relative);
  if (normalized.startsWith("..") || path.isAbsolute(normalized)) {
    return null;
  }
  return normalized;
}

// ============================================================================
// Session identity
// ============================================================================

/**
 * Stable ledger key for one harness session identifier.
 *
 * Harnesses own session identity; the runtime only requires a stable string (a DSH
 * `agent.sessionId`, an MCP client id, a Code-OSS chat session id). A missing identity collapses to
 * one coarse key so the gate still denies-then-allows consistently instead of silently failing open.
 */
export function sessionKeyForSessionId(sessionId: unknown): string {
  if (typeof sessionId === "string") {
    const trimmed = sessionId.trim();
    if (trimmed.length > 0) {
      return `session:${trimmed}`;
    }
  }
  return "session:anonymous";
}

/** Stable ledger key for one tool call (`WikiWizToolCallContext#sessionId`). */
export function sessionKeyForContext(context: WikiWizToolCallContext): string {
  return sessionKeyForSessionId(context.sessionId);
}

/** Parses tool-call arguments that may arrive as an object or a JSON string (never throws). */
export function parseToolCallArguments(
  rawArguments: unknown,
): Readonly<Record<string, unknown>> | null {
  if (typeof rawArguments === "string") {
    const trimmed = rawArguments.trim();
    if (trimmed.length === 0) {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Readonly<Record<string, unknown>>;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (typeof rawArguments === "object" && rawArguments !== null && !Array.isArray(rawArguments)) {
    return rawArguments as Readonly<Record<string, unknown>>;
  }
  return null;
}

// ============================================================================
// Session Guardrail Ledger
// ============================================================================

interface PendingCall {
  readonly name: string;
  readonly arguments: unknown;
}

interface SessionLedgerState {
  readonly inspectedNodeIds: Set<string>;
  readonly checkedScopes: ScopeSelector[];
  readonly checkedScopeKeys: Set<string>;
  readonly pendingEdits: Map<string, PendingGovernedEdit>;
  readonly pendingCalls: Map<string, PendingCall>;
  /** `D009` Two-Horizon tracker prompt already delivered (or superseded) this session. */
  twoHorizonPrompted: boolean;
  hydrated: boolean;
}

function createSessionState(): SessionLedgerState {
  return {
    inspectedNodeIds: new Set<string>(),
    checkedScopes: [],
    checkedScopeKeys: new Set<string>(),
    pendingEdits: new Map<string, PendingGovernedEdit>(),
    pendingCalls: new Map<string, PendingCall>(),
    twoHorizonPrompted: false,
    hydrated: false,
  };
}

/** Options for {@link SessionGuardrailLedger}. */
export interface SessionGuardrailLedgerOptions {
  /** Maximum tracked sessions (defaults to `64`); the oldest session is evicted first. */
  readonly maxSessions?: number;
  /**
   * Optional durable coverage backing (`D012`, `WOS-83`). When supplied, a session whose row already
   * exists in `.wikiwiz/telemetry.sqlite` is hydrated from SQLite instead of replaying JSONL.
   */
  readonly coverageStore?: SessionGuardrailCoverageStore | null;
}

/**
 * Per-session record of what an agent has already inspected.
 *
 * One instance is shared by the `tools/pre-execute` gate and the `wikiwiz_check` / `node_read`
 * tools so a check executed in turn *N* unlocks mutations in turn *N+1* with zero extra calls.
 *
 * **Durability (`D012`, `WOS-83`).** With a {@link SessionGuardrailCoverageStore} attached, coverage
 * is persisted to `.wikiwiz/telemetry.sqlite` on every mutation and re-read on the first access of a
 * session in a new Host process, so a restart no longer pays for replaying zstd session JSONLs. A
 * session with no SQLite row (a legacy pre-`WOS-81` session) still falls back to
 * {@link SessionGuardrailLedger.hydrateFromSession}, which replays only **successful**
 * `tool/result` pairs (`landmine-hydrate-pre-execute-guardrail-coverage-from`).
 */
export class SessionGuardrailLedger {
  readonly #maxSessions: number;
  readonly #sessions = new Map<string, SessionLedgerState>();
  #coverageStore: SessionGuardrailCoverageStore | null;
  /**
   * `true` while {@link SessionGuardrailLedger.hydrateFromSession} replays historic events, so the
   * replay cannot echo every replayed inspection back into SQLite (the row already records them).
   */
  #replaying = false;

  constructor(options: SessionGuardrailLedgerOptions = {}) {
    const raw = options.maxSessions;
    this.#maxSessions =
      typeof raw === "number" && Number.isFinite(raw) && raw > 0
        ? Math.max(1, Math.trunc(raw))
        : MAX_TRACKED_SESSIONS;
    this.#coverageStore = options.coverageStore ?? null;
  }

  /** Attaches or detaches the durable coverage backing (returns the previous store). */
  setCoverageStore(
    store: SessionGuardrailCoverageStore | null,
  ): SessionGuardrailCoverageStore | null {
    const previous = this.#coverageStore;
    this.#coverageStore = store;
    return previous;
  }

  /** Number of tracked sessions (diagnostics). */
  get size(): number {
    return this.#sessions.size;
  }

  /** Drops in-memory session state (or all of it). Persisted coverage is never revoked. */
  reset(sessionKey?: string): void {
    if (sessionKey === undefined) {
      this.#sessions.clear();
      return;
    }
    this.#sessions.delete(sessionKey);
  }

  /** `true` when this session key has state (created, SQLite-hydrated, or JSONL-hydrated). */
  hasSession(sessionKey: string): boolean {
    return this.#state(sessionKey, false) !== undefined;
  }

  #state(sessionKey: string, create: boolean): SessionLedgerState | undefined {
    const existing = this.#sessions.get(sessionKey);
    if (existing !== undefined) {
      // Refresh LRU order.
      this.#sessions.delete(sessionKey);
      this.#sessions.set(sessionKey, existing);
      return existing;
    }
    // Durable fast path (`D012`, `WOS-83`): a session that already has a `telemetry_meta` row is
    // restored without touching the session log at all.
    const restored = this.#hydrateFromCoverageStore(sessionKey);
    if (restored !== null) {
      this.#remember(sessionKey, restored);
      return restored;
    }
    if (!create) {
      return undefined;
    }
    const created = createSessionState();
    this.#remember(sessionKey, created);
    return created;
  }

  #remember(sessionKey: string, state: SessionLedgerState): void {
    this.#sessions.set(sessionKey, state);
    while (this.#sessions.size > this.#maxSessions) {
      const oldest = firstKey(this.#sessions);
      if (oldest === undefined) {
        break;
      }
      this.#sessions.delete(oldest);
    }
  }

  /**
   * Restores one session from its persisted `guardrail_coverage` row.
   *
   * Returns `null` when no store is attached, the store has no row, or the row is unreadable — the
   * caller then falls through to normal (JSONL) hydration. The restored state is marked `hydrated`
   * so a later `hydrateFromSession` never re-scans the session log for it.
   */
  #hydrateFromCoverageStore(sessionKey: string): SessionLedgerState | null {
    const store = this.#coverageStore;
    if (store === null) {
      return null;
    }
    let record;
    try {
      record = store.readCoverage(sessionKey);
    } catch {
      return null;
    }
    if (record === null || record === undefined) {
      return null;
    }
    const state = createSessionState();
    for (const nodeId of record.inspectedNodeIds ?? []) {
      if (state.inspectedNodeIds.size >= MAX_INSPECTED_NODE_IDS_PER_SESSION) {
        break;
      }
      if (typeof nodeId === "string" && nodeId.trim().length > 0) {
        state.inspectedNodeIds.add(nodeId.trim());
      }
    }
    const scopeCandidates = [
      ...record.coveredScopes,
      // A row written by another subprocess hook may only carry raw or worktree-scoped paths.
      ...scopesFromWorkspacePaths(
        record.coveredPaths.map((entry) => parseScopedPendingEditKey(entry).relativePath),
      ),
    ];
    for (const scope of scopeCandidates) {
      if (state.checkedScopeKeys.size >= MAX_CHECKED_SCOPES_PER_SESSION) {
        break;
      }
      if (typeof scope !== "string" || state.checkedScopeKeys.has(scope)) {
        continue;
      }
      state.checkedScopeKeys.add(scope);
      state.checkedScopes.push(scope);
    }
    for (const pendingPath of record.pendingEditPaths ?? []) {
      if (state.pendingEdits.size >= MAX_PENDING_EDITS_PER_SESSION) {
        break;
      }
      const normalized = normalizeWorkspacePath(pendingPath);
      if (normalized.length === 0) {
        continue;
      }
      state.pendingEdits.set(normalized, { path: normalized, guardrails: [] });
    }
    // `horizonRuleRead` is the persisted form of "this session already had its one D009 prompt".
    state.twoHorizonPrompted = record.horizonRuleRead === true;
    state.hydrated = true;
    return state;
  }

  /**
   * Persists one field-specific coverage patch through the store's own merge contract.
   *
   * Deliberately unmerged (`WOS-81`): additive fields carry only what this call contributed, and
   * `pendingEditPaths` carries the full post-operation set because the store *replaces* it.
   */
  #persistCoverage(sessionKey: string, patch: SessionGuardrailCoveragePatch): void {
    if (this.#replaying) {
      return;
    }
    const store = this.#coverageStore;
    if (store === null) {
      return;
    }
    try {
      store.writeCoverage(sessionKey, patch);
    } catch {
      // Durable coverage is an optimization; a sidecar failure must never break the gate.
    }
  }

  /** Full post-operation pending-edit list, which the store replaces wholesale. */
  #pendingEditPaths(state: SessionLedgerState): readonly string[] {
    return [...state.pendingEdits.keys()];
  }

  /** Records that one guardrail node was inspected through `node_read`. */
  recordInspectedNode(sessionKey: string, nodeId: string): boolean {
    if (typeof nodeId !== "string") {
      return false;
    }
    const trimmed = nodeId.trim();
    if (trimmed.length === 0) {
      return false;
    }
    const state = this.#state(sessionKey, true);
    if (state === undefined) {
      return false;
    }
    if (
      !state.inspectedNodeIds.has(trimmed) &&
      state.inspectedNodeIds.size >= MAX_INSPECTED_NODE_IDS_PER_SESSION
    ) {
      const oldest = firstSetValue(state.inspectedNodeIds);
      if (oldest !== undefined) {
        state.inspectedNodeIds.delete(oldest);
      }
    }
    state.inspectedNodeIds.add(trimmed);
    this.#persistCoverage(sessionKey, { inspectedNodeIds: [trimmed] });
    return true;
  }

  /**
   * Records one successful `wikiwiz_check`. Adds the checked scopes (so any guardrail those paths
   * resolve to counts as inspected) and clears pending governed edits now covered by the check —
   * this is the post-edit verification step the Git gate waits for.
   */
  recordCheck(
    sessionKey: string,
    input: {
      readonly paths: readonly string[];
      readonly scopes?: readonly ScopeSelector[];
      readonly nodeIds?: readonly string[];
      /** Workspace root used to relativize hydrated absolute pending edits. */
      readonly workspacePath?: string;
      /** Optional worktree scope limiting which worktree's pending edits are cleared (`WOS-174`). */
      readonly worktreeScope?: WorktreeCommitGateScope;
    },
  ): { readonly addedScopes: number; readonly clearedEdits: number } {
    const usablePaths = input.paths
      .map((candidate) => normalizeWorkspacePath(candidate))
      .filter((candidate) => candidate.length > 0);
    const resolvedEntries = usablePaths.map((candidate) =>
      resolveCheckEntry(candidate, input.workspacePath, input.worktreeScope),
    );
    for (const nodeId of input.nodeIds ?? []) {
      this.recordInspectedNode(sessionKey, nodeId);
    }
    const state = this.#state(sessionKey, true);
    if (state === undefined) {
      return { addedScopes: 0, clearedEdits: 0 };
    }
    const addedScopeValues: ScopeSelector[] = [];
    const candidateScopes: readonly ScopeSelector[] = [
      ...scopesFromWorkspacePaths(resolvedEntries.map((entry) => entry.relativePath)),
      ...(input.scopes ?? []).filter((scope): scope is ScopeSelector => isScopeSelector(scope)),
    ];
    for (const scope of candidateScopes) {
      if (state.checkedScopeKeys.has(scope)) {
        continue;
      }
      if (state.checkedScopeKeys.size >= MAX_CHECKED_SCOPES_PER_SESSION) {
        break;
      }
      state.checkedScopeKeys.add(scope);
      state.checkedScopes.push(scope);
      addedScopeValues.push(scope);
    }
    let clearedEdits = 0;
    for (const [key, edit] of [...state.pendingEdits.entries()]) {
      if (
        input.worktreeScope !== undefined &&
        !pendingEditMatchesWorktreeScope(key, input.worktreeScope)
      ) {
        continue;
      }
      const parsedPending = parseScopedPendingEditKey(edit.path);
      const pendingRelative = relativizePendingPath(parsedPending.relativePath, input.workspacePath);
      const pendingKeyForMatch =
        parsedPending.worktreeKey !== null
          ? `${WORKTREE_PENDING_EDIT_PREFIX}${parsedPending.worktreeKey}${WORKTREE_PENDING_EDIT_SEPARATOR}${pendingRelative}`
          : pendingRelative;
      if (resolvedEntries.some((entry) => pathIsCoveredByCheckEntry(pendingKeyForMatch, entry.checkKey))) {
        state.pendingEdits.delete(key);
        clearedEdits += 1;
      }
    }
    // Additive coverage carries only what this check added; `pendingEditPaths` must carry the full
    // post-check set because the store replaces that one collection (`WOS-81` merge contract).
    // When a check is worktree-scoped, `coveredPaths` carries the scoped key so
    // `createActiveSessionCoverageStore` preserves sibling worktree and primary pending edits.
    const coveredPaths = resolvedEntries
      .map((entry) => entry.checkKey)
      .filter((candidate) => candidate.length > 0);
    this.#persistCoverage(sessionKey, {
      ...(coveredPaths.length > 0 ? { coveredPaths } : {}),
      ...(addedScopeValues.length > 0 ? { coveredScopes: addedScopeValues } : {}),
      pendingEditPaths: this.#pendingEditPaths(state),
    });
    return { addedScopes: addedScopeValues.length, clearedEdits };
  }

  /** `true` when this session has already inspected `node`, directly or through a scope check. */
  isNodeCovered(
    sessionKey: string,
    node: { readonly id: string; readonly scopes: readonly ScopeSelector[] },
  ): boolean {
    const state = this.#state(sessionKey, false);
    if (state === undefined) {
      return false;
    }
    if (state.inspectedNodeIds.has(node.id)) {
      return true;
    }
    if (state.checkedScopes.length === 0 || node.scopes.length === 0) {
      return false;
    }
    const parsed = parseScopeSelectors(state.checkedScopes);
    return parsed.length > 0 && matchNodeScopes(parsed, node.scopes).length > 0;
  }

  /** `true` when this session has already run at least one `wikiwiz_check` (`WOS-189`). */
  hasRunContextCheck(sessionKey: string): boolean {
    return (this.#state(sessionKey, false)?.checkedScopes.length ?? 0) > 0;
  }

  /** `true` when the session already received its one `D009` Two-Horizon tracker prompt. */
  hasPromptedTwoHorizon(sessionKey: string): boolean {
    return this.#state(sessionKey, false)?.twoHorizonPrompted ?? false;
  }

  /** Marks the once-per-session `D009` Two-Horizon tracker prompt as delivered. */
  markTwoHorizonPrompted(sessionKey: string): void {
    const state = this.#state(sessionKey, true);
    if (state !== undefined) {
      state.twoHorizonPrompted = true;
      // Sticky in the store too: a bare upsert can never revoke a recorded horizon rule read.
      this.#persistCoverage(sessionKey, { horizonRuleRead: true });
    }
  }

  /** Records a governed edit that must pass through `wikiwiz_check` before a Git operation. */
  recordGovernedEdit(
    sessionKey: string,
    edit: {
      readonly path: string;
      readonly guardrails: readonly PreExecuteGuardrailPreview[];
      /** Optional worktree scope isolating pending edits across sibling linked worktrees (`WOS-174`). */
      readonly worktreeScope?: WorktreeCommitGateScope;
    },
  ): void {
    const scopedKey = formatScopedPendingEditKey(edit.path, edit.worktreeScope);
    if (scopedKey.length === 0) {
      return;
    }
    const state = this.#state(sessionKey, true);
    if (state === undefined) {
      return;
    }
    this.#rememberPendingEdit(state, scopedKey, edit.guardrails);
    this.#persistCoverage(sessionKey, {
      pendingEditPaths: this.#pendingEditPaths(state),
    });
  }

  #rememberPendingEdit(
    state: SessionLedgerState,
    normalizedPath: string,
    guardrails: readonly PreExecuteGuardrailPreview[],
  ): void {
    if (
      !state.pendingEdits.has(normalizedPath) &&
      state.pendingEdits.size >= MAX_PENDING_EDITS_PER_SESSION
    ) {
      const oldest = firstKey(state.pendingEdits);
      if (oldest !== undefined) {
        state.pendingEdits.delete(oldest);
      }
    }
    state.pendingEdits.set(normalizedPath, { path: normalizedPath, guardrails });
  }

  /** Pending governed edits, oldest first. */
  pendingGovernedEdits(sessionKey: string): readonly PendingGovernedEdit[] {
    const state = this.#state(sessionKey, false);
    return state === undefined ? [] : [...state.pendingEdits.values()];
  }

  /** Records guardrail previews resolved lazily for a hydrated pending edit. */
  setPendingEditGuardrails(
    sessionKey: string,
    editPath: string,
    guardrails: readonly PreExecuteGuardrailPreview[],
  ): void {
    const state = this.#state(sessionKey, false);
    const key = normalizeWorkspacePath(editPath);
    const existing = state?.pendingEdits.get(key);
    if (state === undefined || existing === undefined) {
      return;
    }
    state.pendingEdits.set(key, { path: existing.path, guardrails });
  }

  /** Forgets a pending edit (e.g. after learning a hydrated entry is unguarded). */
  forgetPendingEdit(sessionKey: string, editPath: string): void {
    const state = this.#state(sessionKey, false);
    if (state === undefined) {
      return;
    }
    const key = normalizeWorkspacePath(editPath);
    if (!state.pendingEdits.has(key)) {
      return;
    }
    state.pendingEdits.delete(key);
    this.#persistCoverage(sessionKey, {
      pendingEditPaths: this.#pendingEditPaths(state),
    });
  }

  /**
   * Replays a resumed session's committed `tool/call` / `tool/result` events into this ledger.
   *
   * Only successful tool results count (a failed `wikiwiz_check` must never unlock mutations), and
   * `tool/result`'s `meta.path` recovers governed edits made before the resume. One attempt per
   * session key; malformed events are skipped rather than thrown.
   *
   * Harnesses collect their own committed events (DSH session log, MCP client transcript) and pass
   * them in — the runtime never introspects a host session handle.
   */
  hydrateFromEvents(
    sessionKey: string,
    events: readonly WikiWizSessionEventLike[],
  ): SessionHydrationSummary {
    const ordered = orderSessionEventsForHydration(events);
    const empty: SessionHydrationSummary = {
      sessionKey,
      scannedEvents: 0,
      replayedInspections: 0,
      replayedEdits: 0,
      alreadyHydrated: false,
    };
    const state = this.#state(sessionKey, true);
    if (state === undefined || state.hydrated) {
      return { ...empty, alreadyHydrated: true };
    }
    // Mark first: hydration is best-effort and must never repeat or block on a hostile handle.
    state.hydrated = true;

    const calls = new Map<string, PendingCall>();
    let replayedInspections = 0;
    let replayedEdits = 0;

    // Replaying history must not echo every replayed inspection back into SQLite: the row
    // already records it. The backfill below persists the replayed result once, after the loop.
    this.#replaying = true;
    try {
      for (const event of ordered) {
        const record = asEventRecord(event.data);
        if (record === null) {
          continue;
        }
        if (event.type === "tool/call") {
          rememberPendingCall(calls, record);
          // `D009`: a tracker issue-creation attempt means this session already had its one prompt,
          // so a resumed session never re-asks. Coverage itself still comes from successful
          // `node_read` / `wikiwiz_check` results below.
          if (
            isTrackerIssueCreationCall(
              typeof record["name"] === "string" ? record["name"] : "",
              record["arguments"],
            )
          ) {
            state.twoHorizonPrompted = true;
          }
          continue;
        }
        if (event.type === "tool/ptc-dispatch") {
          const ptcOutcome = readPtcDispatchOutcome(record);
          if (ptcOutcome === null || ptcOutcome.isError) {
            continue;
          }
          if (this.#applyInspectionCall(sessionKey, ptcOutcome.name, ptcOutcome.arguments)) {
            replayedInspections += 1;
          }
          if (
            FILE_MUTATION_TOOL_NAMES.has(ptcOutcome.name) &&
            ptcOutcome.metaPath !== null &&
            this.#applyMutatedPath(sessionKey, state, ptcOutcome.metaPath)
          ) {
            replayedEdits += 1;
          }
          continue;
        }
        if (event.type !== "tool/result") {
          continue;
        }
        const outcome = readToolResultOutcome(record);
        if (outcome === null) {
          continue;
        }
        const call = calls.get(outcome.callId);
        if (call === undefined) {
          continue;
        }
        calls.delete(outcome.callId);
        if (outcome.isError) {
          continue;
        }
        if (this.#applyInspectionCall(sessionKey, call.name, call.arguments)) {
          replayedInspections += 1;
        }
        if (
          FILE_MUTATION_TOOL_NAMES.has(call.name) &&
          outcome.metaPath !== null &&
          this.#applyMutatedPath(sessionKey, state, outcome.metaPath)
        ) {
          replayedEdits += 1;
        }
      }
    } finally {
      this.#replaying = false;
    }

    // Backfill the SQLite row from the replayed result, so this legacy session migrates to the
    // durable fast path and never pays for replay again.
    this.#persistCoverage(sessionKey, {
      ...(state.checkedScopes.length > 0 ? { coveredScopes: [...state.checkedScopes] } : {}),
      ...(state.inspectedNodeIds.size > 0
        ? { inspectedNodeIds: [...state.inspectedNodeIds] }
        : {}),
      pendingEditPaths: this.#pendingEditPaths(state),
      ...(state.twoHorizonPrompted ? { horizonRuleRead: true } : {}),
    });

    return {
      sessionKey,
      scannedEvents: ordered.length,
      replayedInspections,
      replayedEdits,
      alreadyHydrated: false,
    };
  }

  #applyInspectionCall(sessionKey: string, toolName: string, rawArguments: unknown): boolean {
    if (!(WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES as readonly string[]).includes(toolName)) {
      return false;
    }
    const args = parseToolCallArguments(rawArguments);
    if (args === null) {
      return false;
    }
    if (toolName === WIKIWIZ_CHECK_TOOL_NAME) {
      const paths = readStringArray(args["paths"]);
      const scopes = readStringArray(args["scopes"]).filter((entry): entry is ScopeSelector =>
        isScopeSelector(entry),
      );
      if (paths.length === 0 && scopes.length === 0) {
        return false;
      }
      const explicitWorkspace =
        typeof args["workspace_path"] === "string" && args["workspace_path"].trim().length > 0
          ? path.resolve(args["workspace_path"].trim())
          : undefined;
      this.recordCheck(sessionKey, {
        paths,
        ...(scopes.length > 0 ? { scopes } : {}),
        ...(explicitWorkspace !== undefined ? { workspacePath: explicitWorkspace } : {}),
      });
      return true;
    }
    const nodeId = typeof args["node_id"] === "string" ? args["node_id"] : null;
    return nodeId !== null && nodeId.trim().length > 0
      ? this.recordInspectedNode(sessionKey, nodeId)
      : false;
  }

  #applyMutatedPath(
    sessionKey: string,
    state: SessionLedgerState,
    absolutePath: string,
  ): boolean {
    const normalized = normalizeWorkspacePath(absolutePath.trim());
    if (normalized.length === 0) {
      return false;
    }
    // Guardedness is resolved lazily by the Git gate (the vault may not be readable here).
    this.#rememberPendingEdit(state, normalized, []);
    this.#persistCoverage(sessionKey, {
      pendingEditPaths: this.#pendingEditPaths(state),
    });
    return true;
  }

  /** Applies one live session event to the ledger (in-flight calls + successful results). */
  observeSessionEvent(sessionKey: string, event: WikiWizSessionEventLike): void {
    const state = this.#state(sessionKey, true);
    if (state === undefined) {
      return;
    }
    const record = asEventRecord(event.data);
    if (record === null) {
      return;
    }
    if (event.type === "tool/call") {
      rememberPendingCall(state.pendingCalls, record);
      if (
        isTrackerIssueCreationCall(
          typeof record["name"] === "string" ? record["name"] : "",
          record["arguments"],
        )
      ) {
        // Persist the sticky horizon rule read (`D012`) so a restart never re-asks.
        this.markTwoHorizonPrompted(sessionKey);
      }
      return;
    }
    if (event.type === "tool/ptc-dispatch") {
      const ptcOutcome = readPtcDispatchOutcome(record);
      if (ptcOutcome === null || ptcOutcome.isError) {
        return;
      }
      this.#applyInspectionCall(sessionKey, ptcOutcome.name, ptcOutcome.arguments);
      if (FILE_MUTATION_TOOL_NAMES.has(ptcOutcome.name) && ptcOutcome.metaPath !== null) {
        this.#applyMutatedPath(sessionKey, state, ptcOutcome.metaPath);
      }
      return;
    }
    if (event.type !== "tool/result") {
      return;
    }
    const outcome = readToolResultOutcome(record);
    if (outcome === null) {
      return;
    }
    const call = state.pendingCalls.get(outcome.callId);
    if (call === undefined) {
      return;
    }
    state.pendingCalls.delete(outcome.callId);
    if (outcome.isError) {
      return;
    }
    this.#applyInspectionCall(sessionKey, call.name, call.arguments);
    if (FILE_MUTATION_TOOL_NAMES.has(call.name) && outcome.metaPath !== null) {
      this.#applyMutatedPath(sessionKey, state, outcome.metaPath);
    }
  }
}

function safeRealpathSync(candidate: string): string {
  const resolved = path.resolve(candidate);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const tail: string[] = [];
    let current = resolved;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      tail.unshift(path.basename(current));
      current = parent;
      try {
        return path.join(fs.realpathSync(current), ...tail);
      } catch {
        // Keep climbing until an existing ancestor directory exists.
      }
    }
  }
}

function readGitCommonDirFs(projectRoot: string): string | null {
  const gitEntry = path.join(projectRoot, ".git");
  try {
    const stat = fs.statSync(gitEntry);
    if (stat.isDirectory()) {
      return normalizeRootForComparison(safeRealpathSync(gitEntry));
    }
    if (!stat.isFile()) {
      return null;
    }
    const content = fs.readFileSync(gitEntry, "utf8");
    const match = /^gitdir:\s*(.+)$/mu.exec(content);
    const rawGitDir = match?.[1]?.trim();
    if (rawGitDir === undefined || rawGitDir.length === 0) {
      return null;
    }
    const resolvedGitDir = path.resolve(projectRoot, rawGitDir);
    const commonDirFile = path.join(resolvedGitDir, "commondir");
    if (fs.existsSync(commonDirFile)) {
      const rawCommonDir = fs.readFileSync(commonDirFile, "utf8").trim();
      if (rawCommonDir.length > 0) {
        return normalizeRootForComparison(safeRealpathSync(path.resolve(resolvedGitDir, rawCommonDir)));
      }
    }
    return normalizeRootForComparison(safeRealpathSync(resolvedGitDir));
  } catch {
    return null;
  }
}

function findGitWorktreeRootFs(startDir: string, maxDepth = 64): string | null {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (fs.existsSync(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
  return null;
}

interface ResolvedCheckEntry {
  readonly relativePath: string;
  readonly checkKey: string;
}

function resolveCheckEntry(
  candidate: string,
  workspacePath: string | undefined,
  explicitScope: WorktreeCommitGateScope | undefined,
): ResolvedCheckEntry {
  if (explicitScope !== undefined) {
    const parsed = parseScopedPendingEditKey(candidate);
    const relativePath = path.isAbsolute(parsed.relativePath)
      ? relativizePendingPath(parsed.relativePath, explicitScope.worktreeRoot)
      : parsed.relativePath;
    const checkKey =
      parsed.worktreeKey !== null
        ? `${WORKTREE_PENDING_EDIT_PREFIX}${parsed.worktreeKey}${WORKTREE_PENDING_EDIT_SEPARATOR}${relativePath}`
        : formatScopedPendingEditKey(relativePath, explicitScope);
    return { relativePath, checkKey };
  }

  const parsed = parseScopedPendingEditKey(candidate);
  if (parsed.worktreeKey !== null) {
    const relativePath = relativizePendingPath(parsed.relativePath, workspacePath);
    return {
      relativePath,
      checkKey: `${WORKTREE_PENDING_EDIT_PREFIX}${parsed.worktreeKey}${WORKTREE_PENDING_EDIT_SEPARATOR}${relativePath}`,
    };
  }

  if (path.isAbsolute(candidate) && workspacePath !== undefined && workspacePath.trim().length > 0) {
    const realCandidate = safeRealpathSync(candidate);
    const realWorkspace = safeRealpathSync(workspacePath);
    const candidateWorktree = findGitWorktreeRootFs(path.dirname(realCandidate));
    if (candidateWorktree !== null) {
      const realWorktree = safeRealpathSync(candidateWorktree);
      if (normalizeRootForComparison(realWorktree) !== normalizeRootForComparison(realWorkspace)) {
        const candidateCommon = readGitCommonDirFs(realWorktree);
        const workspaceCommon = readGitCommonDirFs(realWorkspace);
        if (candidateCommon !== null && workspaceCommon !== null && candidateCommon === workspaceCommon) {
          const inferredScope = resolveWorktreeCommitGateScope({
            workspacePath: realWorkspace,
            worktreeRoot: realWorktree,
          });
          const relativePath = relativizePendingPath(realCandidate, realWorktree);
          return {
            relativePath,
            checkKey: formatScopedPendingEditKey(relativePath, inferredScope),
          };
        }
      }
    }
  }

  const relativePath = relativizePendingPath(candidate, workspacePath);
  return { relativePath, checkKey: relativePath };
}

function relativizePendingPath(candidate: string, workspacePath: string | undefined): string {
  if (!path.isAbsolute(candidate)) {
    return normalizeWorkspacePath(candidate);
  }
  const effectiveRoot = workspacePath ?? findNearestVaultRoot(path.dirname(candidate)) ?? undefined;
  if (effectiveRoot === undefined) {
    return normalizeWorkspacePath(candidate);
  }
  const realCandidate = safeRealpathSync(candidate);
  const realRoot = safeRealpathSync(effectiveRoot);
  const relative = path.relative(realRoot, realCandidate);
  return relative.length === 0 ? "" : normalizeWorkspacePath(relative);
}

// ============================================================================
// Session log parsing (defensive: never throws on partial/hostile handles)
// ============================================================================

function asEventRecord(data: unknown): Record<string, unknown> | null {
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
}

function readStringArray(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim().length > 0) {
      out.push(entry.trim());
    }
  }
  return out;
}

function rememberPendingCall(calls: Map<string, PendingCall>, record: Record<string, unknown>): void {
  const callId = typeof record["callId"] === "string" ? record["callId"] : null;
  const name = typeof record["name"] === "string" ? record["name"] : null;
  if (callId === null || name === null) {
    return;
  }
  if (!calls.has(callId) && calls.size >= MAX_PENDING_CALLS_PER_SESSION) {
    const oldest = firstKey(calls);
    if (oldest !== undefined) {
      calls.delete(oldest);
    }
  }
  calls.set(callId, { name, arguments: record["arguments"] });
}

interface ToolResultOutcome {
  readonly callId: string;
  readonly isError: boolean;
  readonly metaPath: string | null;
}

interface PtcDispatchOutcome {
  readonly name: string;
  readonly arguments: unknown;
  readonly isError: boolean;
  readonly metaPath: string | null;
}

/** Reads the audited `tool/ptc-dispatch` payload (`name`, `arguments`, `isError`, `meta.path`). */
function readPtcDispatchOutcome(data: Record<string, unknown>): PtcDispatchOutcome | null {
  const name = typeof data["name"] === "string" ? data["name"].trim() : "";
  if (name.length === 0) {
    return null;
  }
  const isError = data["isError"] === true;
  const meta = asEventRecord(data["meta"]);
  const metaPath = typeof meta?.["path"] === "string" ? (meta["path"] as string) : null;
  return {
    name,
    arguments: data["arguments"],
    isError,
    metaPath,
  };
}

/** Reads the audited `tool/result` payload (`message.toolCallId`, `message.isError`, `meta.path`). */
function readToolResultOutcome(data: Record<string, unknown>): ToolResultOutcome | null {
  const message = asEventRecord(data["message"]);
  if (message === null) {
    return null;
  }
  const callId =
    typeof message["toolCallId"] === "string"
      ? message["toolCallId"]
      : typeof data["callId"] === "string"
        ? (data["callId"] as string)
        : null;
  if (callId === null) {
    return null;
  }
  const isError = message["isError"] === true || data["isError"] === true;
  const meta = asEventRecord(data["meta"]);
  const metaPath = typeof meta?.["path"] === "string" ? (meta["path"] as string) : null;
  return { callId, isError, metaPath };
}

/** Minimal structural view of one committed harness session event (`D008` resume hydration). */
export interface WikiWizSessionEventLike {
  /** Event type: `"tool/call"`, `"tool/result"`, or `"tool/ptc-dispatch"` are understood. */
  readonly type?: string;
  /** Monotonic sequence number; events replay in ascending order when present. */
  readonly seq?: number;
  /** Harness-specific payload (call arguments, result message, PTC dispatch outcome). */
  readonly data?: unknown;
}

/**
 * Bounds and orders events for replay: ascending `seq` when supplied, otherwise arrival order.
 *
 * Only the newest {@link MAX_HYDRATION_EVENTS} are replayed, so a long-running session cannot turn a
 * resume into a full-transcript scan. Never throws.
 */
export function orderSessionEventsForHydration(
  events: readonly WikiWizSessionEventLike[],
): readonly WikiWizSessionEventLike[] {
  const collected: Array<{ readonly event: WikiWizSessionEventLike; readonly index: number }> = [];
  let index = 0;
  for (const event of events) {
    if (typeof event === "object" && event !== null) {
      collected.push({ event, index });
      index += 1;
    }
  }
  collected.sort((left, right) => {
    const leftSeq = typeof left.event.seq === "number" ? left.event.seq : left.index;
    const rightSeq = typeof right.event.seq === "number" ? right.event.seq : right.index;
    return leftSeq - rightSeq;
  });
  return collected
    .slice(-MAX_HYDRATION_EVENTS)
    .map((entry) => entry.event);
}

// ============================================================================
// Guardrail index (per-workspace, TTL-cached)
// ============================================================================

/** One canonical Two-Horizon governance node resolved for the tracker gate (`D009`, `D011`). */
interface TwoHorizonGovernanceNode {
  readonly nodeId: string;
  readonly scopes: readonly ScopeSelector[];
}

/** One cached workspace read: gate guardrails, planning config, plus Two-Horizon governance nodes present. */
interface GuardrailIndexEntry {
  readonly workspaceId: string;
  readonly guardrails: readonly GateGuardrail[];
  readonly twoHorizonNodes: readonly TwoHorizonGovernanceNode[];
  readonly planning?: WorkspacePlanningConfig;
  readonly expiresAt: number;
}

/** Options for {@link WorkspaceGuardrailIndex}. */
export interface GuardrailIndexOptions {
  /** Opens a canonical `git-ref` runtime for one workspace root (tests inject offline fixtures). */
  readonly openRuntime?: (workspacePath: string) => WorkspaceRuntime;
  /** Guardrail index freshness window in ms (`0` disables caching; defaults to `30_000`). */
  readonly guardrailCacheTtlMs?: number;
  /** Monotonic clock override for cache tests. */
  readonly now?: () => number;
  /** Diagnostics sink; never throws. */
  readonly warn?: (message: string, error?: unknown) => void;
}

const EMPTY_INDEX_ENTRY: GuardrailIndexEntry = {
  workspaceId: "",
  guardrails: [],
  twoHorizonNodes: [],
  expiresAt: 0,
};

/**
 * Per-workspace, TTL-cached view of every gate-binding guardrail and Two-Horizon governance node.
 *
 * One vault read serves every `file-mutation` / `shell-command` / `tracker-issue-create` decision in
 * the TTL window, so a burst of tool calls does not re-read Git for each one. Failures are cached
 * briefly too, so a broken vault cannot cause a rebuild storm, and always degrade to "nothing
 * governs this call" (fail-open, `pre_tool_hook_fail_open`).
 */
export class WorkspaceGuardrailIndex {
  readonly #openRuntime: (workspacePath: string) => WorkspaceRuntime;
  readonly #cacheTtlMs: number;
  readonly #now: () => number;
  readonly #warn: ((message: string, error?: unknown) => void) | undefined;
  readonly #cache = new Map<string, GuardrailIndexEntry>();

  constructor(options: GuardrailIndexOptions = {}) {
    this.#openRuntime =
      options.openRuntime ??
      ((workspacePath: string): WorkspaceRuntime =>
        openWorkspaceRuntime({ workspacePath, mode: HOST_TOOL_READ_MODE }));
    this.#cacheTtlMs =
      typeof options.guardrailCacheTtlMs === "number" &&
      Number.isFinite(options.guardrailCacheTtlMs)
        ? Math.max(0, Math.trunc(options.guardrailCacheTtlMs))
        : DEFAULT_GUARDRAIL_CACHE_TTL_MS;
    this.#now = options.now ?? (() => Date.now());
    this.#warn = options.warn;
  }

  /** Drops every cached workspace read (call after a workspace's `wiki/` changed). */
  clear(): void {
    this.#cache.clear();
  }

  /** The workspace ID read during the last index pass (empty string when unreadable). */
  workspaceIdFor(workspacePath: string): string {
    return this.#entry(workspacePath).workspaceId;
  }

  /** Every gate-binding guardrail that governs one workspace-relative path. */
  guardrailsForPath(workspacePath: string, relativePath: string): readonly GateGuardrail[] {
    const callerScopes = parseScopeSelectors(scopesFromWorkspacePaths([relativePath]));
    if (callerScopes.length === 0) {
      return [];
    }
    return this.#entry(workspacePath).guardrails.filter(
      (guardrail) => matchNodeScopes(callerScopes, guardrail.scopes).length > 0,
    );
  }

  /** Whether this vault has at least one gate-binding guardrail (`WOS-189`). */
  hasActiveGuardrails(workspacePath: string): boolean {
    return this.#entry(workspacePath).guardrails.length > 0;
  }

  /** Two-Horizon governance nodes present in this vault (`[]` when the vault predates the seam). */
  twoHorizonNodes(workspacePath: string): readonly TwoHorizonGovernanceNode[] {
    return this.#entry(workspacePath).twoHorizonNodes;
  }

  /** Optional companion short-term planner config from `.wikiwiz/config.yaml` (`D016`). */
  planningFor(workspacePath: string): WorkspacePlanningConfig | undefined {
    return this.#entry(workspacePath).planning;
  }

  #entry(workspacePath: string): GuardrailIndexEntry {
    const timestamp = this.#now();
    const cached = this.#cache.get(workspacePath);
    if (cached !== undefined && cached.expiresAt > timestamp) {
      return cached;
    }
    let entry: GuardrailIndexEntry = { ...EMPTY_INDEX_ENTRY, expiresAt: timestamp + this.#cacheTtlMs };
    let runtime: WorkspaceRuntime | undefined;
    try {
      runtime = this.#openRuntime(workspacePath);
      const snapshot = runtime.readSnapshot();
      const nodes = snapshot.nodes;
      entry = {
        workspaceId: snapshot.manifest.workspace.id,
        guardrails: nodes.filter(isGateGuardrailNode).map(toGateGuardrail),
        twoHorizonNodes: nodes
          .filter((node) =>
            (TWO_HORIZON_GOVERNANCE_NODE_IDS as readonly string[]).includes(node.id),
          )
          .map((node) => ({ nodeId: node.id, scopes: node.scopes })),
        ...(snapshot.manifest.planning !== undefined ? { planning: snapshot.manifest.planning } : {}),
        expiresAt: timestamp + this.#cacheTtlMs,
      };
    } catch (error) {
      safeWarn(
        this.#warn,
        "WikiWiz guardrail index could not read the vault; treating the call as ungoverned.",
        error,
      );
    } finally {
      try {
        runtime?.close();
      } catch {
        // Closing must never mask the read failure or the fail-open decision.
      }
    }
    if (this.#cacheTtlMs > 0) {
      this.#cache.set(workspacePath, entry);
    }
    return entry;
  }
}

let defaultLedger: SessionGuardrailLedger | undefined;

/** Process-wide ledger shared by the gate and the `wikiwiz_check` / `node_read` tools. */
export function getDefaultSessionGuardrailLedger(): SessionGuardrailLedger {
  defaultLedger ??= new SessionGuardrailLedger();
  return defaultLedger;
}

/** Replaces the process-wide ledger (tests only; returns the previous instance). */
export function setDefaultSessionGuardrailLedger(
  ledger: SessionGuardrailLedger | undefined,
): SessionGuardrailLedger | undefined {
  const previous = defaultLedger;
  defaultLedger = ledger;
  return previous;
}

let defaultIndex: WorkspaceGuardrailIndex | undefined;

/** Process-wide guardrail index shared by every {@link evaluatePreToolGuardrail} call. */
export function getDefaultWorkspaceGuardrailIndex(): WorkspaceGuardrailIndex {
  defaultIndex ??= new WorkspaceGuardrailIndex();
  return defaultIndex;
}

/** Replaces the process-wide index (tests only; returns the previous instance). */
export function setDefaultWorkspaceGuardrailIndex(
  index: WorkspaceGuardrailIndex | undefined,
): WorkspaceGuardrailIndex | undefined {
  const previous = defaultIndex;
  defaultIndex = index;
  return previous;
}

function safeWarn(
  warn: ((message: string, error?: unknown) => void) | undefined,
  message: string,
  error?: unknown,
): void {
  if (warn === undefined) {
    return;
  }
  try {
    warn(message, error);
  } catch {
    // Diagnostics must never break the gate.
  }
}

// ============================================================================
// Host-neutral decision engine
// ============================================================================

/** Options for {@link evaluatePreToolGuardrail}. */
export interface EvaluatePreToolGuardrailOptions {
  /** Shared ledger (defaults to the process-wide singleton). */
  readonly ledger?: SessionGuardrailLedger;
  /** Shared guardrail index (defaults to the process-wide singleton). */
  readonly index?: WorkspaceGuardrailIndex;
  /**
   * Optional worktree/checkout scope isolating `pendingEditPaths` across sibling linked Git
   * worktrees sharing one canonical primary vault (`D008`, `WOS-174`).
   */
  readonly worktreeScope?: WorktreeCommitGateScope;
  /** Diagnostics sink; never throws. */
  readonly warn?: (message: string, error?: unknown) => void;
}

function allowDecision(
  sessionKey: string,
  workspaceId: string | undefined,
  failOpenReason?: string,
): PreToolGuardrailDecision {
  return {
    kind: "allow",
    sessionKey,
    ...(workspaceId !== undefined && workspaceId.length > 0 ? { workspaceId } : {}),
    ...(failOpenReason !== undefined ? { failOpenReason } : {}),
  };
}

function denyDecision(input: {
  readonly code: PreToolGuardrailDenialCode;
  readonly trigger: PreToolGuardrailTrigger;
  readonly reason: string;
  readonly sessionKey: string;
  readonly workspaceId: string;
  readonly uncheckedPaths: readonly string[];
  readonly guardrails: readonly PreExecuteGuardrailPreview[];
}): PreToolGuardrailDecision {
  return {
    kind: "deny",
    code: input.code,
    trigger: input.trigger,
    reason: input.reason,
    sessionKey: input.sessionKey,
    workspaceId: input.workspaceId,
    uncheckedPaths: input.uncheckedPaths,
    guardrails: input.guardrails,
  };
}

function trimmedWorkspacePath(call: NormalizedPreToolCall): string | null {
  for (const candidate of [call.workspacePath, call.cwd]) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) {
        try {
          return path.resolve(trimmed);
        } catch {
          continue;
        }
      }
    }
  }
  return null;
}

/**
 * The compare-and-decide core every harness adapter calls (`D008`, `D013`).
 *
 * Pure with respect to the call shape: it reads the vault through the injected (or process-wide)
 * {@link WorkspaceGuardrailIndex}, records coverage in the ledger, and returns either an `allow`
 * decision (optionally with a `failOpenReason`) or a `deny` decision naming the exact
 * `wikiwiz_check` that unlocks the call.
 *
 * Synchronous and total: it never throws, and every internal failure degrades to `allow` with a
 * `failOpenReason`, honoring the `pre_tool_hook_fail_open` invariant.
 */
export function evaluatePreToolGuardrail(
  call: NormalizedPreToolCall,
  options: EvaluatePreToolGuardrailOptions = {},
): PreToolGuardrailDecision {
  const sessionKey = sessionKeyForSessionId(call.sessionId);
  try {
    const ledger = options.ledger ?? getDefaultSessionGuardrailLedger();
    const isFileMutation = call.category === "file-mutation";
    const isGitCapable = call.category === "shell-command";
    const isTrackerCreation = call.category === "tracker-issue-create";
    const isOther = call.category === "other";
    if (!isFileMutation && !isGitCapable && !isTrackerCreation && !isOther) {
      return allowDecision(sessionKey, undefined);
    }
    const workspacePath = trimmedWorkspacePath(call);
    if (workspacePath === null) {
      return isOther
        ? allowDecision(sessionKey, undefined)
        : allowDecision(sessionKey, undefined, "the normalized call carries no workspace directory");
    }
    if (!hasWikiWizManifest(workspacePath)) {
      return isOther
        ? allowDecision(sessionKey, undefined)
        : allowDecision(
            sessionKey,
            undefined,
            "the workspace is not an initialized WikiWiz vault",
          );
    }
    const index = options.index ?? getDefaultWorkspaceGuardrailIndex();
    const workspaceId = index.workspaceIdFor(workspacePath);
    const worktreeScope =
      options.worktreeScope ??
      resolveWorktreeCommitGateScope({
        workspacePath,
        sessionId: call.sessionId,
      });

    if (isFileMutation) {
      const decision = evaluateFileMutation({
        call,
        sessionKey,
        ledger,
        index,
        workspacePath,
        workspaceId,
        worktreeScope,
      });
      return decision ?? allowDecision(sessionKey, workspaceId);
    }
    if (isTrackerCreation || isOther) {
      const decision = evaluateTrackerMutation({
        call,
        sessionKey,
        ledger,
        index,
        workspacePath,
        workspaceId,
        worktreeScope,
      });
      return decision ?? allowDecision(sessionKey, workspaceId);
    }
    const decision = evaluateGitOperation({
      call,
      sessionKey,
      ledger,
      index,
      workspacePath,
      workspaceId,
      worktreeScope,
    });
    return decision ?? allowDecision(sessionKey, workspaceId);
  } catch (error) {
    safeWarn(options.warn, "WikiWiz guardrail evaluation failed; allowing the tool call.", error);
    return allowDecision(sessionKey, undefined, "guardrail evaluation failed");
  }
}

interface EvaluateContext {
  readonly call: NormalizedPreToolCall;
  readonly sessionKey: string;
  readonly ledger: SessionGuardrailLedger;
  readonly index: WorkspaceGuardrailIndex;
  readonly workspacePath: string;
  readonly workspaceId: string;
  readonly worktreeScope: WorktreeCommitGateScope;
}

/**
 * Denies the first mutation of a governed path until `wikiwiz_check` covers its guardrails, and
 * records every covered mutation as a pending post-edit verification for the Git gate.
 */
function evaluateFileMutation(context: EvaluateContext): PreToolGuardrailDecision | null {
  const { call, sessionKey, ledger, index, workspacePath, workspaceId, worktreeScope } = context;
  const uncheckedPaths: string[] = [];
  const uncheckedGuardrails: PreExecuteGuardrailPreview[] = [];
  const seen = new Set<string>();

  for (const targetPath of call.targetPaths) {
    if (typeof targetPath !== "string" || targetPath.trim().length === 0) {
      continue;
    }
    const relativePath = toWorkspaceRelativePath(workspacePath, targetPath);
    if (relativePath === null) {
      continue;
    }
    const guardrails = index.guardrailsForPath(workspacePath, relativePath);
    if (guardrails.length === 0) {
      continue;
    }
    const uncovered = guardrails.filter(
      (guardrail) =>
        !ledger.isNodeCovered(sessionKey, { id: guardrail.nodeId, scopes: guardrail.scopes }),
    );
    if (uncovered.length === 0) {
      ledger.recordGovernedEdit(sessionKey, {
        path: relativePath,
        guardrails: guardrails.map((guardrail) => toGuardrailPreview(guardrail)),
        worktreeScope,
      });
      continue;
    }
    uncheckedPaths.push(relativePath);
    for (const guardrail of uncovered) {
      if (seen.has(guardrail.nodeId)) {
        continue;
      }
      seen.add(guardrail.nodeId);
      uncheckedGuardrails.push(toGuardrailPreview(guardrail));
    }
  }

  if (uncheckedPaths.length === 0) {
    return null;
  }
  return denyDecision({
    code: "WIKIWIZ_CHECK_REQUIRED",
    trigger: "file-mutation",
    reason: formatPreExecuteGuardrailDenial({
      toolName: call.toolName,
      paths: uncheckedPaths,
      guardrails: uncheckedGuardrails,
      trigger: "file-mutation",
      ...(call.harness !== "dsh" ? { workspacePath } : {}),
    }),
    sessionKey,
    workspaceId,
    uncheckedPaths,
    guardrails: uncheckedGuardrails,
  });
}

/**
 * `D009` / `WOS-189` Two-Horizon & pre-triage tracker gate: deny the first tracker write/triage
 * mutation (`CreateIssue`, `UpdateIssue`, `BulkUpdateIssue`, `PostComment`, `save_issue`,
 * `issue_write`, etc.) at most once per session until `wikiwiz_check` (or governing Two-Horizon
 * context inspection) has run. Read-only tracker calls (`ListIssues`, `RetrieveEntities`, etc.)
 * never match and always pass with zero friction (`D008`).
 */
function evaluateTrackerMutation(
  context: EvaluateContext,
): PreToolGuardrailDecision | null {
  const { call, sessionKey, ledger, index, workspacePath, workspaceId } = context;
  const planning = index.planningFor(workspacePath);
  if (planning?.mode === "knowledge-only") {
    return null;
  }
  if (!isTrackerMutationCall(call.toolName, call.arguments, planning)) {
    return null;
  }
  const mutationKind: TrackerMutationKind = isTrackerIssueCreationCall(
    call.toolName,
    call.arguments,
    planning,
  )
    ? "create"
    : "triage-mutation";
  const governanceNodes = index.twoHorizonNodes(workspacePath);
  const hasExplicitPlanningTools =
    planning?.mode === "external-tracker" &&
    (planning.mcpCreateTools?.some((entry) => entry.trim().length > 0) ?? false);
  const hasExternalTrackerConfig = planning?.mode === "external-tracker";
  const hasActiveGuardrails = index.hasActiveGuardrails(workspacePath);
  if (
    governanceNodes.length === 0 &&
    !hasExplicitPlanningTools &&
    !hasExternalTrackerConfig &&
    !hasActiveGuardrails
  ) {
    return null;
  }
  const inspectedTwoHorizon = governanceNodes.some((node) =>
    ledger.isNodeCovered(sessionKey, { id: node.nodeId, scopes: node.scopes }),
  );
  const ranContextCheck = ledger.hasRunContextCheck(sessionKey);
  const unlocked =
    ledger.hasPromptedTwoHorizon(sessionKey) ||
    inspectedTwoHorizon ||
    ((mutationKind === "triage-mutation" || governanceNodes.length === 0) && ranContextCheck);
  if (unlocked) {
    return null;
  }
  ledger.markTwoHorizonPrompted(sessionKey);
  // Lead the denial with the canonical seam node (`arch-...`) when present.
  const orderedNodeIds = TWO_HORIZON_GOVERNANCE_NODE_IDS.filter((nodeId) =>
    governanceNodes.some((node) => node.nodeId === nodeId),
  );
  return denyDecision({
    code: "WIKIWIZ_TWO_HORIZON_READ_REQUIRED",
    trigger: "two-horizon-tracker",
    reason: formatPreExecuteTwoHorizonDenial({
      toolName: call.toolName,
      governanceNodeIds: orderedNodeIds,
      mutationKind,
      ...(planning?.trackerLabel !== undefined ? { trackerLabel: planning.trackerLabel } : {}),
      ...(call.harness !== "dsh" ? { workspacePath } : {}),
    }),
    sessionKey,
    workspaceId,
    uncheckedPaths: [],
    guardrails: [],
  });
}

/**
 * Denies `git commit` / `git merge` / `git push` / `gh pr create` while this worktree/session
 * still holds governed edits that never passed a post-edit `wikiwiz_check` (`WOS-174`).
 */
function evaluateGitOperation(context: EvaluateContext): PreToolGuardrailDecision | null {
  const { call, sessionKey, ledger, index, workspacePath, workspaceId, worktreeScope } = context;
  const command = typeof call.command === "string" ? call.command : null;
  const gitAction = call.gitAction ?? (command !== null ? detectGuardedGitBashAction(command) : null);
  if (gitAction === null) {
    return null;
  }
  let pending = ledger
    .pendingGovernedEdits(sessionKey)
    .filter((edit) => pendingEditMatchesWorktreeScope(edit.path, worktreeScope));
  if (pending.length === 0) {
    return null;
  }

  // Hydrated edits carry no guardrail previews: resolve them now so the denial is actionable.
  for (const edit of pending) {
    if (edit.guardrails.length > 0) {
      continue;
    }
    const parsedPending = parseScopedPendingEditKey(edit.path);
    const relative = path.isAbsolute(parsedPending.relativePath)
      ? toWorkspaceRelativePath(workspacePath, parsedPending.relativePath)
      : normalizeWorkspacePath(parsedPending.relativePath);
    if (relative === null || relative.length === 0) {
      // Cannot prove the hydrated edit is governed: never block an unreadable path.
      ledger.forgetPendingEdit(sessionKey, edit.path);
      continue;
    }
    const guardrails = index.guardrailsForPath(workspacePath, relative);
    if (guardrails.length === 0) {
      ledger.forgetPendingEdit(sessionKey, edit.path);
      continue;
    }
    ledger.setPendingEditGuardrails(
      sessionKey,
      edit.path,
      guardrails.map((guardrail) => toGuardrailPreview(guardrail)),
    );
  }

  pending = ledger
    .pendingGovernedEdits(sessionKey)
    .filter((edit) => pendingEditMatchesWorktreeScope(edit.path, worktreeScope));
  if (pending.length === 0) {
    return null;
  }
  const previews: PreExecuteGuardrailPreview[] = [];
  const seen = new Set<string>();
  for (const edit of pending) {
    for (const preview of edit.guardrails) {
      if (seen.has(preview.nodeId)) {
        continue;
      }
      seen.add(preview.nodeId);
      previews.push(preview);
    }
  }
  const displayPaths = pending
    .map((edit) => relativizeForDisplay(edit.path, workspacePath))
    .filter((candidate) => candidate.length > 0);
  return denyDecision({
    code: "WIKIWIZ_POST_EDIT_CHECK_REQUIRED",
    trigger: "git-operation",
    reason: formatPreExecuteGuardrailDenial({
      toolName: call.toolName,
      paths: displayPaths.slice(0, 8),
      guardrails: previews,
      trigger: "git-operation",
      gitAction,
      ...(call.harness !== "dsh" ? { workspacePath } : {}),
    }),
    sessionKey,
    workspaceId,
    uncheckedPaths: displayPaths.slice(0, 8),
    guardrails: previews,
  });
}

function relativizeForDisplay(candidate: string, workspacePath: string | null): string {
  const unwrapped = parseScopedPendingEditKey(candidate).relativePath;
  if (!path.isAbsolute(unwrapped) || workspacePath === null || workspacePath.length === 0) {
    return normalizeWorkspacePath(unwrapped);
  }
  return relativizePendingPath(unwrapped, workspacePath);
}

// ============================================================================
// Cross-harness payload normalization
// ============================================================================

/** Tool names every supported harness uses for a file mutation. */
export const FILE_MUTATION_TOOL_NAME_SET: ReadonlySet<string> = new Set([
  "edit",
  "write",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "apply_patch",
  "str_replace_editor",
  "str_replace",
  "fs_write",
  "replace_file_content",
  "multi_replace_file_content",
  "replace_in_file",
  "replace_string_in_file",
  "multi_replace_string_in_file",
  "edit_notebook_file",
  "write_to_file",
  "write_file",
  "edit_file",
  "create_file",
  "pre_write_code",
  "post_write_code",
]);

/** Tool names every supported harness uses to run a shell command. */
export const SHELL_COMMAND_TOOL_NAME_SET: ReadonlySet<string> = new Set([
  "bash",
  "Bash",
  "shell",
  "shell_command",
  "RunCommand",
  "run_command",
  "run_commands",
  "execute_command",
  "execute_bash",
  "exec_command",
  "run_terminal_cmd",
  "run_in_terminal",
  "terminal",
  "pre_run_command",
  "post_run_command",
]);

/** Tool names whose successful execution counts as inspecting guardrails. */
export const GUARDRAIL_INSPECTION_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES,
);

/** Options for {@link normalizeExternalPreToolPayload}. */
export interface NormalizeExternalPreToolPayloadOptions {
  /** Harness that produced the payload (inferred from its shape when omitted). */
  readonly harness?: NormalizedPreToolCall["harness"];
  /** Session identifier the harness owns (`hook.session_id`, MCP client id, ...). */
  readonly sessionId?: string;
  /** Workspace root the harness resolved for this call. */
  readonly workspacePath?: string;
  /** Working directory reported by the harness. */
  readonly cwd?: string;
}

const TOOL_NAME_KEYS = [
  "name",
  "toolName",
  "tool_name",
  "tool",
  "command_name",
  "agent_action_name",
] as const;
const TOOL_ARGUMENT_KEYS = [
  "arguments",
  "args",
  "input",
  "tool_input",
  "toolInput",
  "tool_info",
  "parameters",
] as const;
const FILE_PATH_ARGUMENT_KEYS = [
  "file_path",
  "filePath",
  "path",
  "Path",
  "absolute_path",
  "notebook_path",
  "target_file",
  "TargetFile",
] as const;
const SHELL_COMMAND_ARGUMENT_KEYS = ["command", "cmd", "command_line", "CommandLine"] as const;

function firstString(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function firstStringArrayEntry(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (!Array.isArray(value)) {
      continue;
    }
    for (const entry of value) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        return entry.trim();
      }
    }
  }
  return undefined;
}

function readNestedRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  const parsed = parseToolCallArguments(value);
  return parsed;
}

/**
 * Extracts every file path one mutation call targets.
 *
 * Handles the single-file shapes (`file_path`, `path`, `TargetFile`, `notebook_path`) and the batch
 * shapes (`edits[].file_path` for `MultiEdit`, `file_paths[]`/`paths[]` for scripted edits), so a
 * multi-file mutation can never sneak a governed path past the gate.
 */
export function extractTargetPaths(
  argumentsRecord: Readonly<Record<string, unknown>> | null,
): readonly string[] {
  if (argumentsRecord === null) {
    return [];
  }
  const paths: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value === "string" && value.trim().length > 0) {
      paths.push(value.trim());
    }
  };
  for (const key of FILE_PATH_ARGUMENT_KEYS) {
    push(argumentsRecord[key]);
  }
  for (const key of ["file_paths", "paths", "files"]) {
    const value = argumentsRecord[key];
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === "string") {
          push(entry);
        } else {
          const nested = readNestedRecord(entry);
          if (nested !== null) {
            push(firstString(nested, FILE_PATH_ARGUMENT_KEYS));
          }
        }
      }
    }
  }
  const edits = argumentsRecord["edits"];
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      const nested = readNestedRecord(edit);
      if (nested !== null) {
        push(firstString(nested, FILE_PATH_ARGUMENT_KEYS));
      }
    }
  }
  return [...new Set(paths)];
}

function classifyToolName(toolName: string, argumentsRecord: Readonly<Record<string, unknown>> | null): NormalizedPreToolCall["category"] {
  if (FILE_MUTATION_TOOL_NAME_SET.has(toolName)) {
    return "file-mutation";
  }
  if (SHELL_COMMAND_TOOL_NAME_SET.has(toolName)) {
    return "shell-command";
  }
  if (GUARDRAIL_INSPECTION_TOOL_NAME_SET.has(toolName)) {
    return "guardrail-inspection";
  }
  if (isTrackerIssueCreationCall(toolName, argumentsRecord)) {
    return "tracker-issue-create";
  }
  return "other";
}

function inferHarness(payload: Readonly<Record<string, unknown>>): NormalizedPreToolCall["harness"] {
  if (
    typeof payload["agent_action_name"] === "string" ||
    readNestedRecord(payload["tool_info"]) !== null
  ) {
    return "windsurf";
  }
  if (
    typeof payload["clineVersion"] === "string" ||
    readNestedRecord(payload["tool_call"]) !== null ||
    readNestedRecord(payload["preToolUse"]) !== null ||
    readNestedRecord(payload["postToolUse"]) !== null ||
    Array.isArray(payload["workspaceRoots"])
  ) {
    return "cline";
  }
  if (
    readNestedRecord(payload["toolCall"]) !== null ||
    typeof payload["hookEventName"] === "string" ||
    Array.isArray(payload["workspacePaths"])
  ) {
    return "antigravity";
  }
  if (typeof payload["hook_event_name"] === "string" || typeof payload["tool_name"] === "string") {
    // Claude Code / Cursor / Codex / Grok Build / VS Code / Kiro share the snake_case `tool_name` + `tool_input` hook envelope.
    return "claude-code";
  }
  if (typeof payload["toolName"] === "string") {
    return "generic";
  }
  return "generic";
}

function unwrapMcpWrapperToolCall(
  rawToolName: string,
  rawArgumentRecord: Readonly<Record<string, unknown>>,
): { readonly toolName: string; readonly argumentRecord: Readonly<Record<string, unknown>> } {
  if (rawToolName !== "call_mcp_tool") {
    return { toolName: rawToolName, argumentRecord: rawArgumentRecord };
  }
  const innerName = firstString(rawArgumentRecord, ["ToolName", "tool_name", "toolName", "name"]);
  if (innerName === undefined) {
    return { toolName: rawToolName, argumentRecord: rawArgumentRecord };
  }
  const serverName = firstString(rawArgumentRecord, ["ServerName", "server_name", "serverName"]);
  const qualifiedName =
    serverName !== undefined && !innerName.startsWith("mcp__")
      ? `mcp__${serverName}__${innerName}`
      : innerName;
  const innerArgs =
    readNestedRecord(
      rawArgumentRecord["Arguments"] ??
        rawArgumentRecord["ToolArgs"] ??
        rawArgumentRecord["tool_args"] ??
        rawArgumentRecord["toolArgs"] ??
        rawArgumentRecord["arguments"] ??
        rawArgumentRecord["args"],
    ) ?? rawArgumentRecord;
  return { toolName: qualifiedName, argumentRecord: innerArgs };
}

/**
 * Normalizes one harness `PreToolUse` payload into the locked {@link NormalizedPreToolCall} shape.
 *
 * Accepts the envelope every supported harness emits, without any harness-specific import:
 * - DSH: `{ name, arguments }` (arguments may be a JSON string).
 * - Claude Code / Cursor / Codex: `{ tool_name, tool_input, session_id, cwd }`.
 * - Antigravity 2.0 / CLI / IDE: `{ toolCall: { id, name, args }, conversationId, workspacePaths, cwd, hookEventName }`
 *   or `{ toolName, arguments }`.
 * - MCP hosts: `{ tool: { name, arguments } }` or `{ name, input }`.
 *
 * Returning `null` means "not a recognizable tool call", which every adapter treats as a fail-open
 * allow. Malformed arguments degrade to `{}` rather than throwing.
 */
export function normalizeExternalPreToolPayload(
  raw: unknown,
  options: NormalizeExternalPreToolPayloadOptions = {},
): NormalizedPreToolCall | null {
  const payload = readNestedRecord(raw);
  if (payload === null) {
    return null;
  }
  // `{ toolCall: { name, args } }` / `{ tool_call: { name, input } }` / `{ preToolUse: { toolName, parameters } }` / `{ tool: { name, arguments } }` / `{ call: { name, args } }` envelopes unwrap one level.
  const nestedEnvelope =
    readNestedRecord(payload["toolCall"]) ??
    readNestedRecord(payload["tool_call"]) ??
    readNestedRecord(payload["preToolUse"]) ??
    readNestedRecord(payload["postToolUse"]) ??
    readNestedRecord(payload["tool"]) ??
    readNestedRecord(payload["call"]) ??
    null;
  const nameSource = nestedEnvelope ?? payload;

  const rawToolName = firstString(nameSource, TOOL_NAME_KEYS) ?? firstString(payload, TOOL_NAME_KEYS);
  if (rawToolName === undefined) {
    return null;
  }
  const rawArguments =
    TOOL_ARGUMENT_KEYS.map((key) => nameSource[key]).find((value) => value !== undefined) ??
    TOOL_ARGUMENT_KEYS.map((key) => payload[key]).find((value) => value !== undefined);
  const rawArgumentRecord = readNestedRecord(rawArguments) ?? {};
  const { toolName, argumentRecord } = unwrapMcpWrapperToolCall(rawToolName, rawArgumentRecord);
  const command = firstString(argumentRecord, SHELL_COMMAND_ARGUMENT_KEYS);
  const sessionId =
    options.sessionId ??
    firstString(payload, [
      "session_id",
      "sessionId",
      "conversation_id",
      "conversationId",
      "trajectory_id",
      "taskId",
      "task_id",
    ]) ??
    "";
  const workspacePath =
    options.workspacePath ??
    firstString(payload, ["workspace_path", "workspacePath", "root"]) ??
    firstStringArrayEntry(payload, ["workspacePaths", "workspace_roots", "workspaceRoots"]);
  const cwd = options.cwd ?? firstString(payload, ["cwd", "working_directory", "workingDirectory"]);

  return {
    harness: options.harness ?? inferHarness(payload),
    sessionId,
    toolName,
    category: classifyToolName(toolName, argumentRecord),
    ...(workspacePath !== undefined ? { workspacePath } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    targetPaths: extractTargetPaths(argumentRecord),
    ...(command !== undefined ? { command } : {}),
    gitAction: command !== undefined ? detectGuardedGitBashAction(command) : null,
    arguments: argumentRecord,
  };
}

// ============================================================================
// Registration contract checks
// ============================================================================

/**
 * Asserts that the inspection tool names the ledger hydrates from are actually registered.
 *
 * Throws on drift so `verify.sh` catches a rename that would silently disable resume hydration.
 */
export function assertGuardrailInspectionToolNames(
  registeredNames: readonly string[],
): void {
  const expected = [...WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES].sort();
  const actual = registeredNames
    .filter((name) => (WIKIWIZ_GUARDRAIL_INSPECTION_TOOL_NAMES as readonly string[]).includes(name))
    .sort();
  if (expected.length !== actual.length || expected.some((name, index) => name !== actual[index])) {
    throw new Error(
      `WikiWiz guardrail inspection tool drift: expected [${expected.join(", ")}] but registered [${actual.join(", ")}].`,
    );
  }
}
