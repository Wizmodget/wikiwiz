/**
 * `wikiwiz hook pre-tool-use` — external harness `PreToolUse` guardrail gate (`WOS-92`, `D013`).
 *
 * Coding harnesses that do not run the DSH Cordis host (Claude Code, Cursor, Codex, Google
 * Antigravity) still need WikiWiz's pull-first gate. This command is their bridge: the harness pipes
 * its native `PreToolUse` payload into stdin, and the command answers in the harness's own output
 * convention (`hook-output.ts`).
 *
 * ## What it does
 *
 * 1. Reads a bounded stdin payload ({@link readStdinText}); anything unusable fails open (`D008`).
 * 2. Resolves the canonical vault root (`D008` / `D012` seam), the emitting harness, and the session
 *    identity.
 * 3. Normalizes the payload with `normalizeExternalPreToolPayload` (`@wikiwiz/runtime`), absolutizing
 *    target paths against the payload's working directory before the runtime relativizes them
 *    against the vault root.
 * 4. Evaluates it with the locked host-neutral engine: a SQLite-backed `SessionGuardrailLedger` over
 *    `.wikiwiz/telemetry.sqlite` (`guardrail_coverage:<workspaceId>:<sessionId>`) and a
 *    `WorkspaceGuardrailIndex`.
 * 5. Emits an allow (silence + exit `0`) or a deny naming the exact `wikiwiz_check(...)` that unlocks
 *    the call.
 *
 * ## Seam with `wikiwiz mcp`
 *
 * A hook subprocess cannot see the MCP server's in-memory ledger (`D012`). {@link createHookCoverageStore}
 * reads the workspace-level `session:active` slot the MCP server mirrors every coverage write onto,
 * so a `wikiwiz_check` executed through MCP unlocks a guarded edit here — even though the two are
 * different processes with different session identities.
 *
 * ## Fail-open policy
 *
 * Malformed/empty stdin, a TTY invocation, an unrecognized tool envelope, a missing Git binary, a
 * directory that is not an initialized vault, or any unexpected throw all end in "allow" with one
 * concise `stderr` warning. A guardrail hook must never brick a coding session
 * (`pre_tool_hook_fail_open`).
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";

import {
  SessionGuardrailLedger,
  WorkspaceGuardrailIndex,
  evaluatePreToolGuardrail,
  normalizeExternalPreToolPayload,
  resolveWorktreeCommitGateScope,
  sessionKeyForSessionId,
} from "@wikiwiz/runtime/guardrail.js";
import type { WorktreeCommitGateScope } from "@wikiwiz/runtime/guardrail.js";
import {
  findNearestVaultRoot,
  openWorkspaceRuntime,
  resolveCanonicalWorkspaceRoot,
} from "@wikiwiz/runtime/runtime.js";
import { hasWikiWizManifest, resolveVaultLocation } from "@wikiwiz/runtime/vault.js";
import { readHeadSha, readWorkspaceManifestAt } from "@wikiwiz/runtime/git-sync.js";
import type {
  NormalizedPreToolCall,
  NormalizedStopHookInput,
  PreToolGuardrailDecision,
  StopHookHarness,
} from "@wikiwiz/runtime/contracts.js";

import { CliUsageError, HOOK_EVENT_SUBCOMMANDS, parseHookEventArgs } from "../args.js";
import type { HookEventArgs, HookEventSubcommand } from "../args.js";
import {
  HOOK_ACTIVE_SESSION_ID,
  createHookCoverageStore,
} from "../hook-coverage.js";
import {
  formatHookAllow,
  formatHookDenial,
  formatHookPostToolUseAck,
  formatHookSessionStartContext,
  formatHookStopOutcome,
  resolveHookOutputHarness,
} from "../hook-output.js";
import { readStdinText } from "../stdin.js";
import type { CliStreams } from "../streams.js";
import type { SpawnDetachedBackgroundSweepInput } from "./sweep.js";

/** Zero-import check mirroring `@wikiwiz/runtime` `isWikiWizSweepSubprocess` to keep `pre-tool-use` cold startup under budget (`D023` §6). */
function isSweepSubprocessEnv(env: NodeJS.ProcessEnv): boolean {
  const raw = env["WIKIWIZ_SWEEP_SUBPROCESS"];
  if (typeof raw !== "string") {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

/** Environment variable a harness wrapper can pin the session identity with. */
export const WIKIWIZ_SESSION_ID_ENV_VAR = "WIKIWIZ_SESSION_ID" as const;

/** Environment variable a harness wrapper can pin the vault root with (`D012`). */
export const WIKIWIZ_WORKSPACE_ENV_VAR = "WIKIWIZ_WORKSPACE" as const;

/** Payload keys that carry a session identity across the supported harnesses. */
const PAYLOAD_SESSION_KEYS = [
  "session_id",
  "sessionId",
  "conversation_id",
  "conversationId",
  "trajectory_id",
  "taskId",
  "task_id",
] as const;

/** Payload keys that carry the harness's project root. */
const PAYLOAD_WORKSPACE_KEYS = [
  "workspace_path",
  "workspacePath",
  "workspacePaths",
  "workspace_roots",
  "workspaceRoots",
  "root",
] as const;

/** Payload keys that carry the harness's working directory. */
const PAYLOAD_CWD_KEYS = ["cwd", "working_directory", "workingDirectory"] as const;

/** Usage for `wikiwiz hook`. */
export const HOOK_USAGE = `Usage: wikiwiz hook <subcommand> [options]

Harness lifecycle bridges: pull-first context injection, the PreToolUse guardrail gate, and the
zero-API-key capture checkpoint / turn-end knowledge-sync nudge.

Subcommands:
  session-start   Inject the per-project Turn-1 Tripwire Map at session start
  pre-tool-use    Read a harness PreToolUse payload on stdin and allow/deny the call
  post-tool-use   Record the touched path in the session capture checkpoint
  stop            Ask once per turn whether canonical docs need a sync

Run "wikiwiz hook <subcommand> --help" for command-specific options.
`;

/** Usage for `wikiwiz hook session-start`. */
export const HOOK_SESSION_START_USAGE = `Usage: wikiwiz hook session-start [options]

Reads a SessionStart JSON payload on stdin and emits the harness's native context-injection
payload carrying the per-project Turn-1 Tripwire Map.

Options:
  --harness <name>    auto (default) | claude-code | cursor | codex | antigravity | grok-build | vscode | windsurf | kiro | cline
  --workspace <dir>   WikiWiz vault root (defaults to the payload workspace / cwd)
  --session-id <id>   Session identity (defaults to the payload id, then WIKIWIZ_SESSION_ID)
  -h, --help          Show this help

Outside a WikiWiz vault this emits {} and injects nothing (fail-open, zero network calls).
Exit codes: 0 always (a session start is never blocked).
`;

/** Usage for `wikiwiz hook post-tool-use`. */
export const HOOK_POST_TOOL_USE_USAGE = `Usage: wikiwiz hook post-tool-use [options]

Reads a PostToolUse JSON payload on stdin, folds the touched vault-relative path into the session
capture checkpoint in .wikiwiz/telemetry.sqlite, and emits {}.

Options:
  --harness <name>    auto (default) | claude-code | cursor | codex | antigravity | grok-build | vscode | windsurf | kiro | cline
  --workspace <dir>   WikiWiz vault root (defaults to the payload workspace / cwd)
  --session-id <id>   Session identity (defaults to the payload id, then WIKIWIZ_SESSION_ID)
  -h, --help          Show this help

Exit codes: 0 always (a post-tool observation never blocks the agent).
`;

/** Usage for `wikiwiz hook stop`. */
export const HOOK_STOP_USAGE = `Usage: wikiwiz hook stop [options]

Reads a Stop JSON payload on stdin and decides whether the finished turn invalidated canonical docs.
Emits the harness's native one-shot continuation (at most one per turn) or {}.

Options:
  --harness <name>    auto (default) | claude-code | cursor | codex | antigravity | grok-build | vscode | windsurf | kiro | cline
  --workspace <dir>   WikiWiz vault root (defaults to the payload workspace / cwd)
  --session-id <id>   Session identity (defaults to the payload id, then WIKIWIZ_SESSION_ID)
  -h, --help          Show this help

Strictly offline (zero network calls, no model): Git facts plus one checkpoint read.
Exit codes: 0 always (a Stop hook never traps an agent in a loop).
`;

/** Usage for `wikiwiz hook pre-tool-use`. */
export const HOOK_PRE_TOOL_USE_USAGE = `Usage: wikiwiz hook pre-tool-use [options]

Reads a PreToolUse JSON payload on stdin and gates the tool call with WikiWiz guardrails.

Options:
  --harness <name>       auto (default) | claude-code | cursor | codex | antigravity | grok-build | vscode | windsurf | kiro | cline
  --workspace <dir>      WikiWiz vault root (defaults to the payload cwd / nearest vault)
  --session-id <id>      Session identity (defaults to the payload id, then WIKIWIZ_SESSION_ID)
  --exit-code-on-deny    Exit 2 on deny instead of emitting the harness JSON block
  -h, --help             Show this help

Exit codes: 0 allow (or fail open) / 2 deny under --exit-code-on-deny (or a usage error).
`;

/** Injection seams for the offline child-process tests. */
export interface HookCommandDependencies {
  readonly stdin?: Readable;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdinTimeoutMs?: number;
  /** Optional seam for testing detached background Sweeper spawning from `Stop` hooks (`D023` §6). */
  readonly spawnBackgroundSweep?: (input: SpawnDetachedBackgroundSweepInput) => boolean;
}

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

function allStringArrayEntries(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): readonly string[] {
  const entries: string[] = [];
  for (const key of keys) {
    const value = record[key];
    if (!Array.isArray(value)) {
      continue;
    }
    for (const entry of value) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        entries.push(entry.trim());
      }
    }
  }
  return [...new Set(entries)];
}

function safeRealpath(candidate: string): string {
  const resolved = path.resolve(candidate);
  try {
    return fs.realpathSync(resolved);
  } catch {
    // When a tool targets a file inside a not-yet-created subdirectory (e.g. `src/app.ts` under
    // macOS `/var/folders/...` -> `/private/var/folders/...`), canonicalize the nearest existing
    // ancestor and re-join the remaining tail so symlinked roots still match `vaultRoot`.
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
        // Keep climbing until an existing ancestor directory is reached.
      }
    }
  }
}

/**
 * Picks the deepest root from `candidates` that physically contains `targetPath` (resolving
 * symlinks like macOS `/var` -> `/private/var`), or `undefined` when none match.
 */
function findDeepestContainingRoot(
  candidates: readonly string[],
  targetPath: string,
): string | undefined {
  const normalizedTarget = safeRealpath(targetPath);
  let bestRoot: string | undefined;
  let bestDepth = -1;
  for (const candidate of candidates) {
    const normalizedRoot = safeRealpath(candidate);
    if (!escapesRoot(normalizedRoot, normalizedTarget)) {
      if (normalizedRoot.length > bestDepth) {
        bestDepth = normalizedRoot.length;
        bestRoot = candidate;
      }
    }
  }
  return bestRoot;
}

/** Parses the stdin payload as a JSON object; `null` for empty/malformed/non-object input. */
function parseHookPayload(text: string): Readonly<Record<string, unknown>> | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Readonly<Record<string, unknown>>;
  } catch {
    return null;
  }
}

function safeResolvePath(cwd: string, candidate: string): string {
  try {
    return path.resolve(cwd, candidate);
  } catch {
    return candidate;
  }
}

/** `true` when `candidate` is neither `root` itself nor one of its descendants. */
function escapesRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative.startsWith("..") || path.isAbsolute(relative);
}

/**
 * Finds the Git worktree root that owns `startDir` (walking up to a `.git` file or directory).
 *
 * A linked worktree (`.worktrees/wos-92`) or a temp path behind a symlink (`/tmp` -> `/private/tmp`)
 * is *not* physically beneath the canonical vault root, yet it has the same tree layout. Rebasing a
 * target path through this root is what maps the harness's own path onto the canonical vault's
 * workspace-relative path.
 */
function findProjectRoot(startDir: string, maxDepth = 64): string | null {
  let current: string;
  try {
    current = path.resolve(startDir);
  } catch {
    return null;
  }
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

/**
 * Resolves the canonical vault root for one harness-reported directory.
 *
 * `resolveCanonicalWorkspaceRoot` is the `D008` authority, but it always spawns
 * `git rev-parse --git-common-dir` (~13 ms) to detect a linked `.worktrees/*` checkout — a cost the
 * hook would pay before **every** tool call. A linked worktree is identifiable without Git (its
 * `.git` entry is a *file*), so the common case (a normal checkout or a subdirectory of one) can
 * short-circuit to `realpathSync`, preserving the resolver's canonicalization while delegating every
 * genuinely ambiguous case (`.git` file, missing `.git`, hostile path) to the locked resolver.
 */
function resolveHookVaultRoot(candidateDir: string): string | null {
  const nearest = findNearestVaultRoot(candidateDir);
  if (nearest !== null && !isLinkedWorktreeRoot(nearest)) {
    try {
      return fs.realpathSync(nearest);
    } catch {
      // Fall through to the canonical resolver, which handles unreadable paths best-effort.
    }
  }
  const canonical = resolveCanonicalWorkspaceRoot(candidateDir);
  if (canonical !== null) {
    return canonical;
  }
  try {
    const location = resolveVaultLocation(candidateDir);
    if (location.mode === "managed-separate" && hasWikiWizManifest(location.vaultRoot)) {
      return location.vaultRoot;
    }
  } catch {
    // Best-effort lookup; fail open on unreachable managed vaults.
  }
  return null;
}

/** `true` when this vault root is a linked Git worktree (`.git` is a file pointing at the primary). */
function isLinkedWorktreeRoot(vaultRoot: string): boolean {
  try {
    return fs.statSync(path.join(vaultRoot, ".git")).isFile();
  } catch {
    return false;
  }
}

/**
 * Reads the resolved Git common-dir for `projectRoot` using pure filesystem reads (zero subprocess
 * spawns). Returns `null` when `projectRoot` has no `.git` entry or it cannot be parsed.
 */
function readGitCommonDir(projectRoot: string): string | null {
  const gitEntry = path.join(projectRoot, ".git");
  try {
    const stat = fs.statSync(gitEntry);
    if (stat.isDirectory()) {
      return safeRealpath(gitEntry);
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
        return safeRealpath(path.resolve(resolvedGitDir, rawCommonDir));
      }
    }
    return safeRealpath(resolvedGitDir);
  } catch {
    return null;
  }
}

/** `true` when two Git checkout roots share the same repository (`commondir`). */
function isSameGitRepository(rootA: string, rootB: string): boolean {
  const commonA = readGitCommonDir(rootA);
  const commonB = readGitCommonDir(rootB);
  return commonA !== null && commonB !== null && commonA === commonB;
}

/**
 * Splits a shell command into top-level chained segments (`&&`, `||`, `;`, `|`, `\n`) without
 * splitting inside single or double quotes.
 */
function splitShellSegments(command: string): readonly string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote !== null) {
      current += ch;
      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        current += command[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "\r") {
      if (current.trim().length > 0) {
        segments.push(current.trim());
      }
      current = "";
      continue;
    }
    if ((ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|")) {
      if (current.trim().length > 0) {
        segments.push(current.trim());
      }
      current = "";
      i += 1;
      continue;
    }
    if (ch === "|") {
      if (current.trim().length > 0) {
        segments.push(current.trim());
      }
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) {
    segments.push(current.trim());
  }
  return segments;
}

/** Tokenizes one shell segment preserving basic single/double-quoted tokens and backslash escapes. */
function tokenizeShellSegment(segment: string): readonly string[] {
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (quote !== null) {
      if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
        current += segment[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) {
      current += segment[i + 1]!;
      hasToken = true;
      i += 1;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

function stripLeadingShellWrappers(tokens: readonly string[]): readonly string[] {
  let index = 0;
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index]!)) {
    index += 1;
  }
  while (
    index < tokens.length &&
    (tokens[index] === "env" || tokens[index] === "command" || tokens[index] === "sudo")
  ) {
    index += 1;
  }
  return tokens.slice(index);
}

/**
 * Resolves the effective working directory targeted by a guarded Git shell command
 * (`git -C <dir> commit`, `git --work-tree=<dir> push`, `cd <dir> && git commit`, `gh pr create`),
 * relative to `baseCwd`. Pure string parsing with zero subprocess spawns (`WOS-174`).
 */
function extractGitCommandTargetDir(command: string, baseCwd: string): string | null {
  let currentDir = baseCwd;
  for (const segment of splitShellSegments(command)) {
    const tokens = stripLeadingShellWrappers(tokenizeShellSegment(segment));
    if (tokens.length === 0) {
      continue;
    }
    const cmd = tokens[0]!;
    if (cmd.startsWith("#")) {
      continue;
    }
    if (cmd === "cd" && tokens.length >= 2) {
      const target = tokens[1]!;
      if (target !== "-" && target !== "--") {
        currentDir = safeResolvePath(currentDir, target);
      } else if (target === "--" && tokens.length >= 3 && tokens[2] !== "-") {
        currentDir = safeResolvePath(currentDir, tokens[2]!);
      }
      continue;
    }
    if (cmd === "gh" && tokens[1] === "pr" && tokens[2] === "create") {
      return currentDir;
    }
    if (cmd === "git") {
      let gitTargetDir = currentDir;
      let i = 1;
      while (i < tokens.length) {
        const tok = tokens[i]!;
        if (tok === "-C" && i + 1 < tokens.length) {
          gitTargetDir = safeResolvePath(gitTargetDir, tokens[i + 1]!);
          i += 2;
          continue;
        }
        if (tok.startsWith("-C") && tok.length > 2) {
          gitTargetDir = safeResolvePath(gitTargetDir, tok.slice(2));
          i += 1;
          continue;
        }
        if (tok === "--work-tree" && i + 1 < tokens.length) {
          gitTargetDir = safeResolvePath(gitTargetDir, tokens[i + 1]!);
          i += 2;
          continue;
        }
        if (tok.startsWith("--work-tree=")) {
          const val = tok.slice("--work-tree=".length);
          if (val.length > 0) {
            gitTargetDir = safeResolvePath(gitTargetDir, val);
          }
          i += 1;
          continue;
        }
        if (tok === "-c" && i + 1 < tokens.length) {
          i += 2;
          continue;
        }
        if (tok.startsWith("-")) {
          i += 1;
          continue;
        }
        if (tok === "commit" || tok === "merge" || tok === "push") {
          return gitTargetDir;
        }
        break;
      }
    }
  }
  return null;
}

/**
 * Maps one harness-reported target path onto the canonical vault's filesystem view.
 *
 * The runtime relativizes `targetPaths` against the vault root, so a path the harness reported
 * relative to its own working directory (or through a symlinked temp root) must be rebased first;
 * otherwise a governed `src/app.ts` would look like an out-of-vault path and fail open.
 */
function toVaultTargetPath(
  vaultRoot: string,
  cwd: string,
  rawTarget: string,
  requestedWorkspace?: string,
): string {
  const absolute = safeResolvePath(cwd, rawTarget);
  if (!path.isAbsolute(absolute)) {
    return absolute;
  }
  const realCandidate = path.join(safeRealpath(path.dirname(absolute)), path.basename(absolute));
  const realVaultRoot = safeRealpath(vaultRoot);
  // Check the edited file's own owning linked Git worktree root first so an absolute edit inside
  // `<vault>/.worktrees/wt-a/src/app.ts` from primary `cwd` rebases to `src/app.ts` rather than
  // `.worktrees/wt-a/src/app.ts` (`D008`, `WOS-174`).
  const targetProjectRoot = findProjectRoot(path.dirname(realCandidate));
  if (targetProjectRoot !== null) {
    const realTargetProjectRoot = safeRealpath(targetProjectRoot);
    if (
      realTargetProjectRoot !== realVaultRoot &&
      !escapesRoot(realTargetProjectRoot, realCandidate) &&
      isSameGitRepository(realTargetProjectRoot, realVaultRoot)
    ) {
      return safeResolvePath(vaultRoot, path.relative(realTargetProjectRoot, realCandidate));
    }
  }
  // Check linked worktree / managed-separate project roots BEFORE `!escapesRoot(vaultRoot, ...)`
  // because in-repo linked worktrees (e.g. `<vault>/.worktrees/wos-*`) are physically nested
  // inside `vaultRoot` yet carry their own `.git` checkout root (`D008`, `WOS-174`).
  for (const rootHint of [requestedWorkspace, cwd]) {
    if (rootHint === undefined) {
      continue;
    }
    const projectRoot = findProjectRoot(rootHint);
    if (projectRoot === null) {
      continue;
    }
    const realProjectRoot = safeRealpath(projectRoot);
    if (realProjectRoot !== realVaultRoot && !escapesRoot(realProjectRoot, realCandidate)) {
      return safeResolvePath(vaultRoot, path.relative(realProjectRoot, realCandidate));
    }
  }
  if (!escapesRoot(vaultRoot, absolute)) {
    return absolute;
  }
  if (!escapesRoot(realVaultRoot, realCandidate)) {
    return realCandidate;
  }
  return absolute;
}

/** Resolves the session identity the ledger records coverage under (precedence documented above). */
function resolveHookSessionId(
  payload: Readonly<Record<string, unknown>>,
  args: HookEventArgs,
  env: NodeJS.ProcessEnv,
): string {
  return (
    firstString(payload, PAYLOAD_SESSION_KEYS) ??
    args.sessionId ??
    firstString(env as Readonly<Record<string, unknown>>, [WIKIWIZ_SESSION_ID_ENV_VAR]) ??
    HOOK_ACTIVE_SESSION_ID
  );
}

/**
 * Resolves the directory the hook should canonicalize into a vault root (`WOS-107`).
 *
 * In multi-root windows (Antigravity `workspacePaths: [repoA, repoB]`, Cursor
 * `workspace_roots: [repoA, repoB]`), preferring the root that actually owns the edited target
 * path (or the payload's `cwd`, or the first initialized WikiWiz vault) avoids applying `repoA`'s
 * guardrails and capture checkpoints to edits inside `repoB`.
 */
function resolveRequestedWorkspace(
  payload: Readonly<Record<string, unknown>>,
  args: HookEventArgs,
  env: NodeJS.ProcessEnv,
  fallbackCwd: string,
  targetPaths: readonly string[] = [],
): string {
  if (args.workspaceRoot !== undefined) {
    return args.workspaceRoot;
  }
  const explicitScalar = firstString(payload, PAYLOAD_WORKSPACE_KEYS);
  if (explicitScalar !== undefined) {
    return explicitScalar;
  }

  const workspaceRoots = allStringArrayEntries(payload, PAYLOAD_WORKSPACE_KEYS);
  const payloadCwd = firstString(payload, PAYLOAD_CWD_KEYS);
  if (workspaceRoots.length > 0) {
    const baseForRelative = payloadCwd ?? workspaceRoots[0]!;
    for (const rawTarget of targetPaths) {
      const absTarget = safeResolvePath(baseForRelative, rawTarget);
      const matchingRoot = findDeepestContainingRoot(workspaceRoots, absTarget);
      if (matchingRoot !== undefined) {
        return matchingRoot;
      }
    }
    if (payloadCwd !== undefined) {
      const cwdMatch = findDeepestContainingRoot(workspaceRoots, payloadCwd);
      if (cwdMatch !== undefined) {
        return cwdMatch;
      }
    }
    for (const root of workspaceRoots) {
      if (resolveHookVaultRoot(root) !== null) {
        return root;
      }
    }
    return workspaceRoots[0]!;
  }

  const envWorkspace = firstString(env as Readonly<Record<string, unknown>>, [
    WIKIWIZ_WORKSPACE_ENV_VAR,
  ]);
  if (envWorkspace !== undefined) {
    return envWorkspace;
  }
  if (payloadCwd !== undefined) {
    return payloadCwd;
  }
  // Harnesses like Windsurf Cascade omit `cwd`/`workspace_roots` on `pre_write_code` and pass only
  // an absolute `tool_info.file_path`; derive the owning vault from the absolute target path itself.
  for (const rawTarget of targetPaths) {
    if (path.isAbsolute(rawTarget)) {
      const targetDir = path.dirname(rawTarget);
      if (resolveHookVaultRoot(targetDir) !== null) {
        return targetDir;
      }
    }
  }
  return fallbackCwd;
}

/** Everything one hook invocation needs after stdin parsing. */
interface PreparedHookCall {
  readonly call: NormalizedPreToolCall;
  readonly vaultRoot: string;
  readonly worktreeScope: WorktreeCommitGateScope;
  readonly payload: Readonly<Record<string, unknown>>;
}

/**
 * Builds the normalized call the guardrail engine evaluates, or explains why it cannot.
 *
 * Returned reasons are fail-open: the caller logs one line and exits `0`.
 */
function prepareHookCall(
  payload: Readonly<Record<string, unknown>>,
  args: HookEventArgs,
  env: NodeJS.ProcessEnv,
  cwd: string,
): PreparedHookCall | { readonly failOpenReason: string } {
  const explicitHarness = args.harness === "auto" ? undefined : args.harness;
  const sessionId = resolveHookSessionId(payload, args, env);
  const preNormalized = normalizeExternalPreToolPayload(payload, {
    ...(explicitHarness !== undefined ? { harness: explicitHarness } : {}),
    sessionId,
  });
  if (preNormalized === null) {
    return { failOpenReason: "the stdin payload is not a recognizable tool call" };
  }
  const requestedWorkspace = resolveRequestedWorkspace(
    payload,
    args,
    env,
    cwd,
    preNormalized.targetPaths,
  );
  const vaultRoot = resolveHookVaultRoot(requestedWorkspace);
  if (vaultRoot === null) {
    return {
      failOpenReason: `"${requestedWorkspace}" is not an initialized WikiWiz workspace`,
    };
  }
  const payloadCwd = firstString(payload, PAYLOAD_CWD_KEYS);
  const effectiveCwd =
    payloadCwd !== undefined ? safeResolvePath(requestedWorkspace, payloadCwd) : requestedWorkspace;
  const canonicalVaultRoot = safeRealpath(vaultRoot);
  const defaultProjectRoot = findProjectRoot(effectiveCwd) ?? findProjectRoot(requestedWorkspace);
  const realDefaultProjectRoot =
    defaultProjectRoot !== null ? safeRealpath(defaultProjectRoot) : null;
  let activeProjectRoot = realDefaultProjectRoot;
  if (
    preNormalized.category === "shell-command" &&
    preNormalized.gitAction !== null &&
    preNormalized.command !== undefined
  ) {
    const gitTargetDir = extractGitCommandTargetDir(preNormalized.command, effectiveCwd);
    if (gitTargetDir !== null) {
      const gitTargetRoot = findProjectRoot(gitTargetDir);
      if (gitTargetRoot !== null) {
        activeProjectRoot = safeRealpath(gitTargetRoot);
      }
    }
  } else if (preNormalized.category === "file-mutation") {
    for (const rawTarget of preNormalized.targetPaths) {
      if (!path.isAbsolute(rawTarget)) {
        continue;
      }
      const targetProjectRoot = findProjectRoot(path.dirname(safeRealpath(rawTarget)));
      if (targetProjectRoot === null) {
        continue;
      }
      const realTargetRoot = safeRealpath(targetProjectRoot);
      if (
        (realDefaultProjectRoot !== null && realTargetRoot === realDefaultProjectRoot) ||
        isSameGitRepository(realTargetRoot, canonicalVaultRoot)
      ) {
        activeProjectRoot = realTargetRoot;
        break;
      }
    }
  }
  const worktreeScope = resolveWorktreeCommitGateScope({
    workspacePath: canonicalVaultRoot,
    worktreeRoot: activeProjectRoot ?? canonicalVaultRoot,
    sessionId,
  });
  return {
    vaultRoot,
    worktreeScope,
    payload,
    call: {
      ...preNormalized,
      sessionId,
      workspacePath: vaultRoot,
      cwd: effectiveCwd,
      // The runtime relativizes target paths against the vault root, so resolve the harness's own
      // relative paths against its working directory first (a session started in `packages/cli/`
      // must not look like `<vault>/src/...`).
      targetPaths: preNormalized.targetPaths.map((target) =>
        toVaultTargetPath(vaultRoot, effectiveCwd, target, requestedWorkspace),
      ),
    },
  };
}

/** Runs one `PreToolUse` evaluation and emits the harness-convention answer. */
async function runPreToolUse(
  args: HookEventArgs,
  io: CliStreams,
  dependencies: HookCommandDependencies,
): Promise<number> {
  const env = dependencies.env ?? process.env;
  if (isSweepSubprocessEnv(env)) {
    const allowStdout = args.harness !== "auto" ? formatHookAllow(args.harness) : "";
    if (allowStdout.length > 0) {
      io.stdout.write(allowStdout);
    }
    return 0;
  }
  const warn = (message: string): void => {
    try {
      io.stderr.write(`wikiwiz hook pre-tool-use: ${message}\n`);
    } catch {
      // Diagnostics must never turn a fail-open allow into a throw.
    }
  };

  let failOpenAllowStdout =
    args.harness !== "auto" ? formatHookAllow(args.harness) : "";

  try {
    const text = await readStdinText(dependencies.stdin ?? process.stdin, {
      ...(dependencies.stdinTimeoutMs !== undefined
        ? { timeoutMs: dependencies.stdinTimeoutMs }
        : {}),
      // A harness may leave `stdin` open after writing its payload; a complete JSON object is the
      // real end-of-input signal, so the hook never waits out the timeout for a well-formed call.
      isComplete: (candidate) => parseHookPayload(candidate) !== null,
    });
    if (text === null) {
      warn("no readable stdin payload; allowing the tool call (fail-open)");
      if (failOpenAllowStdout.length > 0) {
        io.stdout.write(failOpenAllowStdout);
      }
      return 0;
    }
    const payload = parseHookPayload(text);
    if (payload === null) {
      warn("malformed or empty stdin payload; allowing the tool call (fail-open)");
      if (failOpenAllowStdout.length > 0) {
        io.stdout.write(failOpenAllowStdout);
      }
      return 0;
    }
    const outputHarness = resolveHookOutputHarness({ explicit: args.harness, payload });
    const allowStdout = formatHookAllow(outputHarness);
    failOpenAllowStdout = allowStdout;
    const emitAllowAndReturn = (): number => {
      if (allowStdout.length > 0) {
        io.stdout.write(allowStdout);
      }
      return 0;
    };
    const prepared = prepareHookCall(payload, args, env, io.cwd);
    if ("failOpenReason" in prepared) {
      warn(`${prepared.failOpenReason}; allowing the tool call (fail-open)`);
      return emitAllowAndReturn();
    }

    const sessionKey = sessionKeyForSessionId(prepared.call.sessionId);
    const coverageStore = createHookCoverageStore(prepared.vaultRoot, sessionKey);
    let decision: PreToolGuardrailDecision;
    try {
      const ledger = new SessionGuardrailLedger({ coverageStore });
      // The hook runs before **every** mutation a coding harness makes, so its cold-subprocess
      // budget rules out the canonical `git-ref` read (~95-130 ms of Git spawns on this repo, versus
      // ~18-35 ms reading the checked-out tree). Reading the worktree is also the truthful answer for
      // a pre-write gate: it enforces exactly the guardrails present in the checkout the agent is
      // about to mutate. Only actively-governed nodes bind (`isGateGuardrailNode`), so an exploratory
      // note can never slip in through the working tree.
      const index = new WorkspaceGuardrailIndex({
        openRuntime: (workspacePath) =>
          openWorkspaceRuntime({
            workspacePath,
            mode: "worktree",
            // The hook resolved the canonical root a few lines above; pinning it here keeps the
            // runtime from re-running the `D008` canonicalization (a ~13 ms manifest/Git-resolution
            // walk) on every evaluation inside its cold-subprocess budget.
            resolveCanonicalVaultRoot: () => prepared.vaultRoot,
          }),
        warn: (message, error) => {
          warn(error === undefined ? message : `${message} (${String(error)})`);
        },
      });
      decision = evaluatePreToolGuardrail(prepared.call, {
        ledger,
        index,
        worktreeScope: prepared.worktreeScope,
        warn: (message, error) => {
          warn(error === undefined ? message : `${message} (${String(error)})`);
        },
      });
    } finally {
      coverageStore.close();
    }

    if (decision.kind === "allow") {
      // Emit silence (`""`) for Claude Code / Cursor / Codex, or `{"decision":"allow"}` for
      // Antigravity (`formatHookAllow`), delegating to the user's default permission policy.
      return emitAllowAndReturn();
    }
    const output = formatHookDenial({
      harness: outputHarness,
      decision,
      exitCodeOnDeny: args.exitCodeOnDeny,
    });
    if (output.stdout.length > 0) {
      io.stdout.write(output.stdout);
    }
    io.stderr.write(output.stderr);
    return output.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warn(`guardrail evaluation failed (${message}); allowing the tool call (fail-open)`);
    if (failOpenAllowStdout.length > 0) {
      try {
        io.stdout.write(failOpenAllowStdout);
      } catch {
        // Best-effort fail-open output.
      }
    }
    return 0;
  }
}

/* -------------------------------------------------------------------------------------------- */
/* `SessionStart` / `PostToolUse` / `Stop` capture bridges (`D015`)                              */
/* -------------------------------------------------------------------------------------------- */

/** Marker line a portable `PostToolUse`/`Stop` snippet can tee instead of parsing hook JSON. */
export const HOOK_TEE_ENV_VAR = "WIKIWIZ_HOOK_TEE" as const;

function warnOn(io: CliStreams, subcommand: string, message: string): void {
  try {
    io.stderr.write(`wikiwiz hook ${subcommand}: ${message}\n`);
  } catch {
    // Diagnostics must never turn a fail-open allow into a throw.
  }
}

function readBoolean(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): boolean | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "boolean") {
      return value;
    }
  }
  return undefined;
}

function readNumber(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
}

function readNestedRecord(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): Readonly<Record<string, unknown>> | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Readonly<Record<string, unknown>>;
    }
  }
  return null;
}

/**
 * Resolves the session identity capture checkpoints are keyed under (`D015`).
 *
 * Deliberately *not* {@link resolveHookSessionId}: guardrail coverage stores `session:<id>` rows,
 * while capture checkpoints use the bare `<id>` (or the shared `session:active` row). A blank id is
 * returned as `""` so both `recordPostToolUseActivity` and `evaluateStopCaptureNeed` normalize it to
 * the same `session:active` key even though they run in different processes.
 */
function resolveCaptureSessionId(
  payload: Readonly<Record<string, unknown>>,
  args: HookEventArgs,
  env: NodeJS.ProcessEnv,
): string {
  return (
    firstString(payload, PAYLOAD_SESSION_KEYS) ??
    args.sessionId ??
    firstString(env as Readonly<Record<string, unknown>>, [WIKIWIZ_SESSION_ID_ENV_VAR]) ??
    ""
  );
}

/** Reads one bounded stdin payload, or `null` when nothing usable arrived (fail-open). */
async function readPayload(
  io: CliStreams,
  dependencies: HookCommandDependencies,
  subcommand: string,
): Promise<Readonly<Record<string, unknown>> | null> {
  let text: string | null;
  try {
    text = await readStdinText(dependencies.stdin ?? process.stdin, {
      ...(dependencies.stdinTimeoutMs !== undefined
        ? { timeoutMs: dependencies.stdinTimeoutMs }
        : {}),
      isComplete: (candidate) => parseHookPayload(candidate) !== null,
    });
  } catch {
    warnOn(io, subcommand, "stdin could not be read; failing open");
    return null;
  }
  if (text === null || text.trim().length === 0) {
    return null;
  }
  return parseHookPayload(text);
}

/**
 * `wikiwiz hook session-start --harness <h>` — per-project Turn-1 Tripwire Map injection (`D015`).
 *
 * Resolves the canonical vault from the payload's `cwd`/`workspacePaths` and answers with the
 * harness's native context-injection envelope. Outside a WikiWiz vault the tripwire evaluator is
 * `noop`, so the command emits `{}` instead of inventing context for an unrelated project
 * (`D011` calm brownfield, `D012` walled-garden isolation).
 */
async function runSessionStart(
  args: HookEventArgs,
  io: CliStreams,
  dependencies: HookCommandDependencies,
): Promise<number> {
  const env = dependencies.env ?? process.env;
  if (isSweepSubprocessEnv(env)) {
    io.stdout.write("{}\n");
    return 0;
  }
  const payload = (await readPayload(io, dependencies, "session-start")) ?? {};
  const harness = resolveHookOutputHarness({ explicit: args.harness, payload });

  const requestedWorkspace = resolveRequestedWorkspace(payload, args, env, io.cwd);
  const resolvedVaultRoot = resolveHookVaultRoot(requestedWorkspace);
  const { evaluateSessionStartTripwire } = await import(
    "@wikiwiz/runtime/distill/session-start.js"
  );
  let decision: ReturnType<typeof evaluateSessionStartTripwire>;
  try {
    decision = evaluateSessionStartTripwire({
      cwd: io.cwd,
      workspacePath: resolvedVaultRoot ?? requestedWorkspace,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnOn(io, "session-start", `tripwire evaluation failed (${message}); injecting nothing`);
    io.stdout.write("{}\n");
    return 0;
  }

  if (decision.kind !== "inject") {
    io.stdout.write("{}\n");
    return 0;
  }

  // Record this session's starting `HEAD` as the `Stop` baseline (`D015`): "commits that landed
  // since the last capture" is otherwise unknowable on the first turn, and guessing from recent
  // history would nag every routine session in a busy repository exactly once. In a linked Git
  // worktree, read `HEAD` from the active worktree checkout rather than the detached primary root.
  try {
    const manifest = readWorkspaceManifestAt(decision.workspacePath);
    const checkoutRoot = findProjectRoot(requestedWorkspace) ?? decision.workspacePath;
    const headSha = readHeadSha(checkoutRoot);
    if (manifest !== null && headSha !== null) {
      const { createWorkspaceCaptureCheckpointStore, resolveCaptureSessionKey } = await import(
        "@wikiwiz/runtime/distill/checkpoint.js"
      );
      const store = createWorkspaceCaptureCheckpointStore(decision.workspacePath);
      try {
        store.write({
          workspaceId: manifest.workspace.id,
          sessionId: resolveCaptureSessionKey(resolveCaptureSessionId(payload, args, env)),
          lastCheckedHeadSha: headSha,
        });
      } finally {
        store.close();
      }
    }
  } catch {
    // A baseline is an optimization for the *next* hook, never a reason to fail a session start.
  }

  io.stdout.write(formatHookSessionStartContext(harness, decision.tripwireMarkdown));
  return 0;
}

/** Converts one harness-reported tool path into a vault-relative POSIX path (or `undefined`). */
function toVaultRelativePath(
  vaultRoot: string,
  cwd: string,
  rawPath: string,
  requestedWorkspace?: string,
): string | undefined {
  const absolute = toVaultTargetPath(vaultRoot, cwd, rawPath, requestedWorkspace);
  const relative = path.relative(vaultRoot, absolute);
  if (relative.length === 0 || relative.startsWith("..") || path.isAbsolute(relative)) {
    return undefined;
  }
  return relative.split(path.sep).join("/");
}

/**
 * `wikiwiz hook post-tool-use --harness <h>` — checkpoint an observed edit (`D015`).
 *
 * The harness has already run the tool, so this hook never blocks: it folds the touched path into
 * the session's capture checkpoint (`< 15ms`, one SQLite write, `0` network calls), which is what
 * lets a later `Stop` hook tell "routine turn" from "the agent edited six files and committed".
 */
async function runPostToolUse(
  args: HookEventArgs,
  io: CliStreams,
  dependencies: HookCommandDependencies,
): Promise<number> {
  const env = dependencies.env ?? process.env;
  if (isSweepSubprocessEnv(env)) {
    const harness = resolveHookOutputHarness({ explicit: args.harness, payload: {} });
    io.stdout.write(formatHookPostToolUseAck(harness));
    return 0;
  }
  const payload = await readPayload(io, dependencies, "post-tool-use");
  if (payload !== null) {
    try {
      const explicitHarness = args.harness === "auto" ? undefined : args.harness;
      const sessionId = resolveCaptureSessionId(payload, args, env);
      const normalized = normalizeExternalPreToolPayload(payload, {
        ...(explicitHarness !== undefined ? { harness: explicitHarness } : {}),
        sessionId,
      });
      const requestedWorkspace = resolveRequestedWorkspace(
        payload,
        args,
        env,
        io.cwd,
        normalized?.targetPaths ?? [],
      );
      const vaultRoot = resolveHookVaultRoot(requestedWorkspace);
      if (vaultRoot !== null) {
        const payloadCwd = firstString(payload, PAYLOAD_CWD_KEYS);
        const cwd =
          payloadCwd !== undefined
            ? safeResolvePath(requestedWorkspace, payloadCwd)
            : requestedWorkspace;
        const relativePath = (normalized?.targetPaths ?? [])
          .map((target) => toVaultRelativePath(vaultRoot, cwd, target, requestedWorkspace))
          .find((value): value is string => value !== undefined);
        const { recordPostToolUseActivity } = await import(
          "@wikiwiz/runtime/distill/post-tool-use.js"
        );
        recordPostToolUseActivity({
          workspacePath: vaultRoot,
          ...(sessionId.length > 0 ? { sessionId } : {}),
          ...(relativePath !== undefined ? { path: relativePath } : {}),
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnOn(io, "post-tool-use", `checkpoint update failed (${message}); continuing`);
    }
  }
  const harness = resolveHookOutputHarness({ explicit: args.harness, payload: payload ?? {} });
  io.stdout.write(formatHookPostToolUseAck(harness));
  return 0;
}

/**
 * Normalizes one harness's `Stop` payload into the locked {@link NormalizedStopHookInput} (`D015`).
 *
 * Loop detection is per-harness and load-bearing:
 * - Antigravity reports `continuationActive` (true when `executionNum > 0`).
 * - Claude Code and Codex report `stop_hook_active`.
 * - Cursor reports `loop_count`, the number of `followup_message` continuations it already sent.
 */
function normalizeStopPayload(input: {
  readonly harness: StopHookHarness;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly sessionId: string;
  readonly workspacePath: string | undefined;
  readonly cwd: string | undefined;
}): NormalizedStopHookInput {
  const { payload } = input;
  const toolCall = readNestedRecord(payload, ["toolCall"]);
  const argsRecord =
    readNestedRecord(payload, ["arguments", "args", "toolArguments"]) ??
    (toolCall !== null ? readNestedRecord(toolCall, ["args", "arguments"]) : null);

  const loopCount = readNumber(payload, ["loop_count", "loopCount"]);
  const continuationActive =
    readBoolean(payload, [
      "continuationActive",
      "continuation_active",
      "stop_hook_active",
      "stopHookActive",
    ]) ?? (loopCount !== undefined ? loopCount > 0 : false);

  const terminationReason =
    firstString(payload, [
      "terminationReason",
      "termination_reason",
      "status",
      "reason",
      "stopReason",
    ]) ??
    firstString(toolCall ?? {}, ["status"]);

  const transcriptPath = firstString(payload, ["transcriptPath", "transcript_path"]);
  const lastUserInput =
    firstString(payload, ["lastUserInput", "last_user_input", "lastUserMessage"]) ??
    (argsRecord !== null ? firstString(argsRecord, ["lastUserInput"]) : undefined);
  const lastAssistantMessage = firstString(payload, [
    "last_assistant_message",
    "lastAssistantMessage",
    "last_assistant_text",
  ]);

  return {
    harness: input.harness,
    sessionId: input.sessionId,
    ...(input.workspacePath !== undefined ? { workspacePath: input.workspacePath } : {}),
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
    continuationActive,
    ...(terminationReason !== undefined ? { terminationReason } : {}),
    ...(transcriptPath !== undefined ? { transcriptPath } : {}),
    ...(lastUserInput !== undefined ? { lastUserInput } : {}),
    ...(lastAssistantMessage !== undefined ? { lastAssistantMessage } : {}),
  };
}

/** One `git log` read of the turn's own commit subjects and touched paths. */
export interface RecentTurnChanges {
  readonly subjects: readonly string[];
  readonly paths: readonly string[];
}

/** Commits inspected when no checkpoint baseline exists (a bounded "recent work" window). */
const RECENT_TURN_COMMIT_LIMIT = 5 as const;

/**
 * Reads the newest commit subjects and the paths they touched in **one** `git log` spawn.
 *
 * With a checkpoint baseline the range is `sinceSha..HEAD` (exactly the commits this turn landed);
 * without one it falls back to the newest {@link RECENT_TURN_COMMIT_LIMIT} commits. Any failure —
 * not a Git repo, missing binary, timeout — degrades to empty lists: recall simply gets less to work
 * with, and the hook still answers inside its budget.
 */
export function readRecentTurnChanges(
  workspacePath: string,
  sinceSha: string | null,
): RecentTurnChanges {
  const range = sinceSha !== null && sinceSha.length > 0 ? `${sinceSha}..HEAD` : null;
  const args = [
    "-C",
    workspacePath,
    "log",
    "--name-only",
    "--no-renames",
    `--max-count=${RECENT_TURN_COMMIT_LIMIT}`,
    "--format=@@%s",
    ...(range !== null ? [range] : []),
  ];
  let output: string;
  try {
    output = execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
      maxBuffer: 1024 * 1024,
    });
  } catch {
    return { subjects: [], paths: [] };
  }
  const subjects: string[] = [];
  const paths: string[] = [];
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.startsWith("@@")) {
      subjects.push(trimmed.slice(2));
    } else {
      paths.push(trimmed);
    }
  }
  return { subjects, paths };
}

/**
 * `wikiwiz hook stop --harness <h>` — the zero-API-key turn-end knowledge-sync nudge (`D015`).
 *
 * Strictly offline (`D014`): Git facts + one checkpoint read, never a model or a socket. Emits the
 * harness's native continuation envelope at most once per turn; every abnormal, looped, disabled, or
 * already-captured turn ends in an allow (`{}`).
 */
async function runStop(
  args: HookEventArgs,
  io: CliStreams,
  dependencies: HookCommandDependencies,
): Promise<number> {
  const env = dependencies.env ?? process.env;
  if (isSweepSubprocessEnv(env)) {
    io.stdout.write("{}\n");
    return 0;
  }
  const payload = await readPayload(io, dependencies, "stop");
  if (payload === null) {
    // Empty or malformed stdin must fail open immediately without inspecting `io.cwd`.
    io.stdout.write("{}\n");
    return 0;
  }
  if (readBoolean(payload, ["fullyIdle", "fully_idle"]) === false) {
    // Antigravity emits `fullyIdle: false` when background tasks or subagents are still active
    // (`WOS-108`). Defer the knowledge-sync nudge without consuming the checkpoint until idle.
    io.stdout.write("{}\n");
    return 0;
  }
  const harness = resolveHookOutputHarness({ explicit: args.harness, payload });
  const captureHarness = harness as StopHookHarness;
  const sessionId = resolveCaptureSessionId(payload, args, env);

  let continueReason: string | null = null;
  try {
    const requestedWorkspace = resolveRequestedWorkspace(payload, args, env, io.cwd);
    const vaultRoot = resolveHookVaultRoot(requestedWorkspace);
    if (vaultRoot !== null) {
      const payloadCwd = firstString(payload, PAYLOAD_CWD_KEYS);
      const cwd = payloadCwd !== undefined ? safeResolvePath(vaultRoot, payloadCwd) : vaultRoot;
      const manifest = readWorkspaceManifestAt(vaultRoot);
      if (manifest !== null) {
        const [
          { createWikiWizAiSettingsStore },
          {
            buildStopPromptPatch,
            createWorkspaceCaptureCheckpointStore,
            resolveCaptureSessionKey,
          },
          {
            evaluateStopCaptureNeed,
            isAbnormalTermination,
            readStopHookWorkspaceState,
          },
          { formatStopHookContinuationReason },
          {
            recallStopHookDocIds,
            scanStopHookCanonicalDocs,
            stopHookRecallTokens,
            toStopHookCanonicalDoc,
          },
        ] = await Promise.all([
          import("@wikiwiz/runtime/ai-settings.js"),
          import("@wikiwiz/runtime/distill/checkpoint.js"),
          import("@wikiwiz/runtime/distill/stop-hook.js"),
          import("@wikiwiz/runtime/prompts.js"),
          import("../hook-docs.js"),
        ]);
        const store = createWorkspaceCaptureCheckpointStore(vaultRoot);
        try {
          const sessionKey = resolveCaptureSessionKey(sessionId);
          // The checkpoint is read *first*: its `lastCheckedHeadSha` scopes the commit range, so a
          // turn that already synced (or was already nudged) sees zero new commits and stays quiet.
          const checkpoint = store.read(manifest.workspace.id, sessionKey);
          const scannedDocs = scanStopHookCanonicalDocs({ workspacePath: vaultRoot, manifest });
          const checkoutRoot = findProjectRoot(requestedWorkspace) ?? vaultRoot;
          const workspace = readStopHookWorkspaceState({
            workspacePath: vaultRoot,
            worktreePath: checkoutRoot,
            transcriptSeq: null,
            // Without any baseline (no `SessionStart` ran), only the working tree and human cues can
            // be attributed to this turn; recent history is not the session's own work.
            lastCheckedHeadSha: checkpoint?.lastCheckedHeadSha ?? readHeadSha(checkoutRoot),
            canonicalDocs: scannedDocs.map(toStopHookCanonicalDoc),
          });
          if (workspace !== null) {
            let autoCaptureEnabled = true;
            try {
              autoCaptureEnabled =
                createWikiWizAiSettingsStore({ env }).isAutoCaptureEnabled(vaultRoot);
            } catch {
              // An unreadable settings sidecar must never invent an opt-out.
            }
            const normalizedStop = normalizeStopPayload({
              harness: captureHarness,
              payload,
              sessionId,
              workspacePath: vaultRoot,
              cwd,
            });
            const decision = evaluateStopCaptureNeed({
              stop: normalizedStop,
              workspace,
              checkpoint,
              autoCaptureEnabled,
            });
            if (decision.kind === "continue") {
              store.write(
                buildStopPromptPatch({
                  workspaceId: workspace.workspaceId,
                  sessionId: sessionKey,
                  headSha: workspace.headSha,
                  dirtyDiffDigest: workspace.dirtyDiffDigest,
                  transcriptSeq: workspace.transcriptSeq,
                  current: checkpoint,
                }),
              );
              // The evaluator can only name docs by *scope*; a migration commit often leaves the tree
              // clean, so the scope list is empty even though four docs still say "Vercel". Widen the
              // candidate list with whole-word keyword recall over the turn's observable traces, then
              // let the locked formatter render it (the evaluator still owns allow/continue).
              const turnChanges = readRecentTurnChanges(
                checkoutRoot,
                checkpoint?.lastCheckedHeadSha ?? null,
              );
              const recallTokens = stopHookRecallTokens({
                changedPaths: [...decision.changedPaths, ...turnChanges.paths],
                commitSubjects: turnChanges.subjects,
              });
              const candidateDocIds = [
                ...new Set([
                  ...decision.candidateDocIds,
                  ...recallStopHookDocIds(scannedDocs, recallTokens),
                ]),
              ].slice(0, 8);
              continueReason = formatStopHookContinuationReason({
                workspaceId: workspace.workspaceId,
                ...(workspace.workspaceName !== undefined
                  ? { workspaceName: workspace.workspaceName }
                  : {}),
                triggers: decision.triggers,
                changedPaths: decision.changedPaths,
                candidateDocIds,
              });
            } else if (
              autoCaptureEnabled &&
              !isAbnormalTermination(normalizedStop.terminationReason)
            ) {
              // Layer B (`D023` §6): once the turn is genuinely finished (not continuing and not
              // abnormally cancelled), run a dirty+cooldown check (including bounded transcript
              // mtime check for the calling harness when no faster Git/SQLite signal fired) and
              // spawn a detached `wikiwiz sweep --trigger stop-hook --background --if-dirty` worker.
              try {
                const transcriptHarness =
                  captureHarness === "antigravity" ||
                  captureHarness === "claude-code" ||
                  captureHarness === "codex" ||
                  captureHarness === "cursor"
                    ? captureHarness
                    : undefined;
                const [{ evaluateAutoSweepEligibility }, { spawnDetachedBackgroundSweep }] =
                  await Promise.all([
                    import("@wikiwiz/runtime/service/auto-sweep.js"),
                    import("./sweep.js"),
                  ]);
                const eligibility = await evaluateAutoSweepEligibility({
                  workspacePath: vaultRoot,
                  trigger: "stop-hook",
                  autoReviewEnabled: autoCaptureEnabled,
                  ...(transcriptHarness !== undefined
                    ? { harnessId: transcriptHarness }
                    : { skipTranscriptCheck: true }),
                  env,
                });
                if (eligibility.eligible) {
                  const spawner = dependencies.spawnBackgroundSweep ?? spawnDetachedBackgroundSweep;
                  spawner({
                    workspacePath: eligibility.vaultRoot ?? vaultRoot,
                    trigger: "stop-hook",
                    env,
                  });
                }
              } catch {
                // Best-effort background sweep trigger must never affect Stop hook reliability.
              }
            }
          }
        } finally {
          store.close();
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnOn(io, "stop", `capture evaluation failed (${message}); allowing the stop`);
    continueReason = null;
  }

  io.stdout.write(
    formatHookStopOutcome(
      harness,
      continueReason !== null ? { kind: "continue", reason: continueReason } : { kind: "allow" },
    ),
  );
  return 0;
}

/**
 * Dispatches `wikiwiz hook <event>`.
 *
 * A missing/unknown event is a usage error (`2`): it means a hook was wired with a wrong command
 * line, which should fail loudly once rather than silently enforcing nothing.
 */
export async function runHookCommand(
  argv: readonly string[],
  io: CliStreams,
  dependencies: HookCommandDependencies = {},
): Promise<number> {
  const [subcommand, ...rest] = argv;
  if (
    subcommand === "help" ||
    subcommand === "--help" ||
    subcommand === "-h"
  ) {
    io.stdout.write(HOOK_USAGE);
    return 0;
  }
  if (subcommand === undefined) {
    throw new CliUsageError(
      `missing hook subcommand; expected one of: ${HOOK_EVENT_SUBCOMMANDS.join(", ")}`,
    );
  }
  if (!(HOOK_EVENT_SUBCOMMANDS as readonly string[]).includes(subcommand)) {
    throw new CliUsageError(
      `unknown hook subcommand "${subcommand}"; expected one of: ${HOOK_EVENT_SUBCOMMANDS.join(", ")}`,
    );
  }
  const event = subcommand as HookEventSubcommand;
  const args = parseHookEventArgs(event, rest, io.cwd);
  if (args.help) {
    io.stdout.write(
      event === "pre-tool-use"
        ? HOOK_PRE_TOOL_USE_USAGE
        : event === "session-start"
          ? HOOK_SESSION_START_USAGE
          : event === "post-tool-use"
            ? HOOK_POST_TOOL_USE_USAGE
            : HOOK_STOP_USAGE,
    );
    return 0;
  }
  switch (event) {
    case "pre-tool-use":
      return runPreToolUse(args, io, dependencies);
    case "session-start":
      return runSessionStart(args, io, dependencies);
    case "post-tool-use":
      return runPostToolUse(args, io, dependencies);
    case "stop":
      return runStop(args, io, dependencies);
  }
}
