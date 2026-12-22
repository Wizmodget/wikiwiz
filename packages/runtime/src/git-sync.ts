/**
 * Isolated-index `wiki/` Git synchronization (`D015`, `WOS-100`).
 *
 * Ratifying in the Inbox or capturing a note writes canonical Markdown straight into the primary
 * checkout's `wiki/` tree (`D001`/`D003`), which leaves those files dirty next to ordinary code
 * edits. This module adds the two halves of the `D015` "safe Git sync" rule:
 *
 * 1. **Visibility** — {@link readUncommittedWikiFiles} reports every uncommitted `<nodesDir>/`
 *    path as a classified {@link UncommittedWikiFile} (`ratified-or-edited` vs.
 *    `exploratory-note`), so `workspace.status` can surface a calm indicator instead of leaving
 *    ratified knowledge invisible to Git and to sibling worktrees.
 * 2. **Isolation** — {@link commitWikiChanges} builds the commit from a throwaway
 *    `GIT_INDEX_FILE`, so it commits **only** `<nodesDir>/` paths and never stages, unstages, or
 *    otherwise touches the caller's uncommitted code edits. It works on a checked-out branch
 *    (`refs/heads/<branch>` compare-and-swap) and on a detached multi-worktree primary checkout
 *    (`refs/heads/main` compare-and-swap via `git update-ref`), and it can target a dedicated
 *    `wikiwiz/knowledge` branch (`storage.ratification_commit_mode: "wiki-branch"`).
 *
 * Landmine `git-status-porcelain-z-paths-are-repo-root-relative`: the porcelain reader in
 * `@wikiwiz/core` already strips `git rev-parse --show-prefix` from emitted paths, so every path
 * here is **vault-relative**. Index/plumbing calls need **repo-relative** paths, so the reverse
 * mapping happens exactly once, in {@link toRepositoryPath}.
 *
 * Everything is deterministic and offline: no network, no shell interpolation (arguments are
 * passed as an argv array), and a missing Git repository degrades to an empty scan / clear error.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  isRatificationCommitMode,
  parseWikiNode,
  parseWorkspaceManifest,
  parseYamlDocument,
  readWorktreePorcelainStatus,
} from "@wikiwiz/core";
import type {
  EpistemicStatus,
  NodeType,
  PorcelainEntry,
  RatificationCommitMode,
  VaultRole,
  WorkspaceManifest,
} from "@wikiwiz/core";

import type { UncommittedWikiFile, UncommittedWikiFileCategory, WorkspaceCommitWikiResult } from "./contracts.js";
import { TWO_TIER_UNDO_QUIET_WINDOW_MS, WIKIWIZ_RATIFICATION_WIKI_BRANCH_REF } from "./contracts.js";
import { openRecentChangesStore } from "@wikiwiz/core";

/** Hard ceiling on reported uncommitted wiki files (a calm indicator, not a file dump). */
export const MAX_UNCOMMITTED_WIKI_FILES = 100 as const;

/** Statuses whose Markdown lives in the Autonomous Agent Zone (`D003`), never reviewed truth. */
const EXPLORATORY_STATUSES: ReadonlySet<EpistemicStatus> = new Set<EpistemicStatus>([
  "exploratory",
  "hypothesis",
]);

/** Default commit subject used when a caller supplies no message. */
const DEFAULT_COMMIT_SUBJECT = "wiki: sync knowledge files" as const;

/** Timeout for one Git plumbing invocation (`< 5s`), so a wedged repository cannot hang an RPC. */
const GIT_TIMEOUT_MS = 5_000 as const;

/** Default CAS race retries for `commitWikiChanges` (`D018` §4.4). */
export const MAX_REF_MOVED_RETRIES = 3 as const;

/** All-zero OID used as the compare-and-swap "expect absent" value when creating a branch ref. */
const EMPTY_OID = "0000000000000000000000000000000000000000" as const;

// ---------------------------------------------------------------------------
// Minimal Git plumbing
// ---------------------------------------------------------------------------

function gitCwd(workspacePath: string): string {
  return path.resolve(workspacePath);
}

function runGitRaw(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    ...(env !== undefined ? { env: { ...process.env, ...env } } : {}),
  });
}

function runGitText(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): string {
  return runGitRaw(cwd, args, env).trim();
}

function tryGitRaw(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): string | null {
  try {
    return runGitRaw(cwd, args, env);
  } catch {
    return null;
  }
}

function tryGitText(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): string | null {
  try {
    return runGitText(cwd, args, env);
  } catch {
    return null;
  }
}

/** Git for-each-ref safe `rev-parse --verify`, returning `null` for a missing object. */
function resolveObject(cwd: string, revision: string): string | null {
  const objectId = tryGitText(cwd, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`]);
  return objectId !== null && objectId.length > 0 ? objectId : null;
}

/** `git rev-parse --show-prefix` (e.g. `"sub/"`), or `""` when the vault is the repo root. */
export function readRepositoryPrefix(workspacePath: string): string {
  const prefix = tryGitText(gitCwd(workspacePath), ["rev-parse", "--show-prefix"]);
  return prefix ?? "";
}

/** Maps one vault-relative path onto the repository-relative path Git plumbing expects. */
export function toRepositoryPath(vaultPrefix: string, vaultRelativePath: string): string {
  if (vaultPrefix.length === 0) {
    return vaultRelativePath;
  }
  return `${vaultPrefix}${vaultRelativePath}`;
}

/** `true` when `workspacePath` is inside a Git working tree. */
export function isGitWorkingTree(workspacePath: string): boolean {
  const cwd = gitCwd(workspacePath);
  if (
    process.env["GIT_DIR"] === undefined &&
    process.env["GIT_WORK_TREE"] === undefined
  ) {
    const dotGit = path.join(cwd, ".git");
    try {
      const stat = fs.lstatSync(dotGit);
      if (stat.isDirectory() && fs.existsSync(path.join(dotGit, "HEAD"))) {
        return true;
      }
      if (stat.isFile()) {
        const raw = fs.readFileSync(dotGit, "utf8");
        if (/^gitdir:\s*.+/mu.test(raw)) {
          return true;
        }
      }
    } catch {
      // Fall through to `git rev-parse` for nested subdirectories inside a Git repo.
    }
  }
  return tryGitText(cwd, ["rev-parse", "--is-inside-work-tree"]) === "true";
}

/** Current `HEAD` commit OID, or `null` on an unborn/failed repository. */
export function readHeadSha(workspacePath: string): string | null {
  return resolveObject(gitCwd(workspacePath), "HEAD");
}

/**
 * Stable digest of the current uncommitted working-tree state (`HEAD` + porcelain bytes).
 *
 * Used by the `Stop` hook checkpoint so "the tree has not changed since the last capture" is a
 * single cheap string comparison instead of a per-file diff.
 */
export function readWorktreeDiffDigest(workspacePath: string): string | null {
  const cwd = gitCwd(workspacePath);
  if (!isGitWorkingTree(cwd)) {
    return null;
  }
  const head = readHeadSha(cwd) ?? "unborn";
  let porcelain: string;
  try {
    // The disposable `.wikiwiz/*.sqlite` sidecars (`D001`) are excluded: writing a telemetry row
    // must never look like a knowledge-tree change, or checkpoint dedupe would never match.
    porcelain = runGitText(cwd, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=all",
      "--",
      ".",
      ":(exclude).wikiwiz",
    ]);
  } catch {
    return null;
  }
  // FNV-1a over the porcelain bytes: stable, dependency-free, and collision-safe enough for a
  // per-tree checkpoint key (`D010`: zero network, zero crypto dependency required).
  let hash = 0x811c9dc5;
  const material = `${head}\u0000${porcelain}`;
  for (let index = 0; index < material.length; index += 1) {
    hash ^= material.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Records one `git status` entry as a classified wiki file (`null` when unreadable/deleted). */
function classifyWikiEntry(
  workspacePath: string,
  manifest: WorkspaceManifest,
  entry: PorcelainEntry,
): UncommittedWikiFile {
  const absolutePath = path.join(workspacePath, ...entry.path.split("/"));
  let nodeId: string | null = null;
  let nodeType: NodeType | null = null;
  let epistemicStatus: EpistemicStatus | null = null;
  let rawMarkdown: string | null = null;
  try {
    rawMarkdown = fs.readFileSync(absolutePath, "utf8");
  } catch {
    rawMarkdown = null;
  }
  if (rawMarkdown !== null) {
    const parsed = parseWikiNode({
      rawMarkdown,
      relativePath: entry.path,
      workspaceId: manifest.workspace.id,
      vaultRole: manifest.workspace.role as VaultRole,
      inherited: false,
      sourceRef: "worktree",
      commitSha: null,
      blobSha: null,
    });
    if (parsed.node !== null) {
      nodeId = parsed.node.id;
      nodeType = parsed.node.type;
      epistemicStatus = parsed.node.status;
    }
  }
  const category: UncommittedWikiFileCategory =
    epistemicStatus !== null && EXPLORATORY_STATUSES.has(epistemicStatus)
      ? "exploratory-note"
      : "ratified-or-edited";
  return {
    relativePath: entry.path,
    gitStatus: entry.status,
    category,
    nodeId,
    nodeType,
    epistemicStatus,
  };
}

/**
 * Reads every uncommitted Markdown change under `<nodesDir>/` on the canonical primary vault.
 *
 * Best-effort by design (`D011` calm surface): a non-Git workspace, a missing nodes directory, or
 * an unreadable file yields `[]`/a file without frontmatter instead of failing `workspace.status`.
 * Paths are sorted for determinism so the status payload never churns.
 */
export function readUncommittedWikiFiles(
  workspacePath: string,
  manifest: WorkspaceManifest,
  options: { readonly limit?: number } = {},
): readonly UncommittedWikiFile[] {
  const root = gitCwd(workspacePath);
  if (!isGitWorkingTree(root)) {
    return [];
  }
  const nodesDir = manifest.workspace.nodesDir;
  let entries: readonly PorcelainEntry[];
  try {
    entries = readWorktreePorcelainStatus(root, nodesDir);
  } catch {
    return [];
  }
  if (entries.length === 0) {
    return [];
  }
  const limit =
    typeof options.limit === "number" && Number.isFinite(options.limit) && options.limit > 0
      ? Math.min(Math.trunc(options.limit), MAX_UNCOMMITTED_WIKI_FILES)
      : MAX_UNCOMMITTED_WIKI_FILES;
  // On a detached primary checkout (`D001`), `commitWikiChanges` advances `refs/heads/main` via
  // CAS without moving `HEAD`, and in `wiki-branch` mode it advances `refs/heads/wikiwiz/knowledge`.
  // Compare dirty porcelain entries against that target ref so files already committed clear
  // immediately instead of re-committing or showing stale dirty state.
  const attachedBranch = tryGitText(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const ratificationMode = resolveRatificationCommitMode(manifest, root);
  const canonicalRef = manifest.storage.canonicalRef || "refs/heads/main";
  const headSha = resolveObject(root, "HEAD");
  let compareRef: string | null = null;
  if (ratificationMode === "wiki-branch") {
    const wikiBranchSha = resolveObject(root, WIKIWIZ_RATIFICATION_WIKI_BRANCH_REF);
    if (wikiBranchSha !== null && wikiBranchSha !== headSha) {
      compareRef = wikiBranchSha;
    }
  } else if (attachedBranch === null) {
    const canonicalSha = resolveObject(root, canonicalRef);
    if (canonicalSha !== null && canonicalSha !== headSha) {
      compareRef = canonicalSha;
    }
  }
  const vaultPrefix = compareRef !== null ? readRepositoryPrefix(root) : "";
  const files: UncommittedWikiFile[] = [];
  for (const entry of entries) {
    if (!entry.path.endsWith(".md")) {
      continue;
    }
    if (compareRef !== null) {
      const repoPath = toRepositoryPath(vaultPrefix, entry.path);
      const absolutePath = path.join(root, ...entry.path.split("/"));
      const committedBlob = tryGitText(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${compareRef}:${repoPath}`,
      ]);
      if (fs.existsSync(absolutePath)) {
        const workingBlob = tryGitText(root, ["hash-object", "--", absolutePath]);
        if (committedBlob !== null && workingBlob === committedBlob) {
          continue;
        }
      } else if (committedBlob === null) {
        continue;
      }
    }
    files.push(classifyWikiEntry(root, manifest, entry));
    if (files.length >= limit) {
      break;
    }
  }
  files.sort((left, right) =>
    left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0,
  );
  return files;
}

// ---------------------------------------------------------------------------
// Isolated-index commit
// ---------------------------------------------------------------------------

/** Options for {@link commitWikiChanges}. */
export interface CommitWikiChangesInput {
  /** Absolute canonical primary-vault root. */
  readonly workspacePath: string;
  /** Parsed `.wikiwiz/config.yaml` for that root (supplies `nodes_dir` and the commit policy). */
  readonly manifest: WorkspaceManifest;
  /** Optional commit subject; defaults to a deterministic plain-English summary. */
  readonly message?: string;
  /** Optional subset of vault-relative paths under `<nodesDir>/` (defaults to all dirty files). */
  readonly paths?: readonly string[];
  /** Include autonomous `exploratory` notes alongside ratified/edited docs (defaults to `true`). */
  readonly includeExploratory?: boolean;
  /** Preview files and target ref without writing a commit object or advancing any ref. */
  readonly dryRun?: boolean;
  /** Overrides `storage.ratification_commit_mode` for this call. */
  readonly mode?: RatificationCommitMode;
  /** Optional deterministic author/committer identity (tests, CI, headless agents). */
  readonly author?: { readonly name: string; readonly email: string };
  /** CAS `REF_MOVED` retry budget (defaults to `MAX_REF_MOVED_RETRIES = 3`, `D018` §4.4). */
  readonly maxRetries?: number;
}

/** Error thrown when the isolated-index commit cannot be built safely. */
export class WikiCommitError extends Error {
  readonly code: "NOT_A_GIT_REPO" | "NO_HEAD" | "REF_MOVED" | "GIT_FAILED";
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: WikiCommitError["code"],
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "WikiCommitError";
    this.code = code;
    this.details = details;
  }
}

function formatPathList(paths: readonly string[], max = 6): string {
  const shown = paths.slice(0, max);
  const extra = paths.length > shown.length ? ` (+${paths.length - shown.length} more)` : "";
  return `${shown.join(", ")}${extra}`;
}

function buildDefaultMessage(committedPaths: readonly string[]): string {
  const count = committedPaths.length;
  return count === 1
    ? `${DEFAULT_COMMIT_SUBJECT}: ${committedPaths[0]}`
    : `${DEFAULT_COMMIT_SUBJECT} (${count})`;
}

/**
 * Reconciles matching working-tree `wiki/` entries in the real Git index without altering `HEAD`
 * or unrelated code paths, so `git switch --detach main` (`Scripts/start-session.sh`) never fails
 * with overwrite collisions after `refs/heads/main` advances from a detached primary checkout (`D018` §4.4).
 */
function reconcileCommittedPathsInRealIndex(
  root: string,
  vaultPrefix: string,
  committedPaths: readonly string[],
  commitSha: string,
): void {
  for (const relativePath of committedPaths) {
    const repositoryPath = toRepositoryPath(vaultPrefix, relativePath);
    const absolutePath = path.join(root, ...relativePath.split("/"));
    const committedBlob = tryGitText(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${commitSha}:${repositoryPath}`,
    ]);
    if (fs.existsSync(absolutePath)) {
      const workingBlob = tryGitText(root, ["hash-object", "--", absolutePath]);
      if (committedBlob === null || workingBlob !== committedBlob) {
        continue;
      }
      try {
        runGitText(root, ["update-index", "--add", "--remove", "--", repositoryPath]);
      } catch {
        // Best-effort index refresh: the commit itself already succeeded.
      }
    } else if (committedBlob === null) {
      try {
        runGitText(root, ["update-index", "--force-remove", "--", repositoryPath]);
      } catch {
        // Best-effort index refresh: the commit itself already succeeded.
      }
    }
  }
}

function isCasRefMovedError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.message} ${String((error as { stderr?: unknown }).stderr ?? "")}` : String(error);
  return /cannot lock ref|but expected|reference already exists/iu.test(text);
}

function commitWikiChangesAttempt(input: CommitWikiChangesInput): WorkspaceCommitWikiResult {
  const root = gitCwd(input.workspacePath);
  const nodesDir = input.manifest.workspace.nodesDir;
  const dryRun = input.dryRun === true;
  const includeExploratory = input.includeExploratory !== false;
  const mode = input.mode ?? resolveRatificationCommitMode(input.manifest, root);
  const canonicalRef = input.manifest.storage.canonicalRef || "refs/heads/main";

  const target = resolveCommitTarget(root, mode);
  const allFiles = readUncommittedWikiFiles(root, input.manifest);
  const requested = normalizeRequestedPaths(input.paths, nodesDir);
  const selected: UncommittedWikiFile[] = [];
  const skipped: string[] = [];
  for (const file of allFiles) {
    if (requested !== null && !requested.has(file.relativePath)) {
      skipped.push(file.relativePath);
      continue;
    }
    if (!includeExploratory && file.category === "exploratory-note") {
      skipped.push(file.relativePath);
      continue;
    }
    selected.push(file);
  }

  const baseResult = {
    dryRun,
    targetRef: target.ref,
    skippedPaths: skipped,
  } as const;

  if (selected.length === 0) {
    return {
      ...baseResult,
      committed: false,
      commitSha: null,
      committedPaths: [],
      summary: "No uncommitted wiki changes to commit.",
    };
  }

  const vaultPrefix = readRepositoryPrefix(root);
  const committedPaths = selected.map((file) => file.relativePath);
  const message = input.message?.trim() || buildDefaultMessage(committedPaths);
  const parentSha = target.parentSha;

  // One throwaway index directory, removed in `finally`, so `GIT_INDEX_FILE` never leaks into the
  // caller's index and two concurrent syncs cannot clobber each other.
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-commit-"));
  const indexPath = path.join(tempRoot, "index");
  try {
    const env: Record<string, string | undefined> = {
      GIT_INDEX_FILE: indexPath,
      ...(input.author !== undefined
        ? {
            GIT_AUTHOR_NAME: input.author.name,
            GIT_AUTHOR_EMAIL: input.author.email,
            GIT_COMMITTER_NAME: input.author.name,
            GIT_COMMITTER_EMAIL: input.author.email,
          }
        : {}),
    };
    runGitText(root, ["read-tree", `${parentSha}^{tree}`], env);

    for (const file of selected) {
      const repositoryPath = toRepositoryPath(vaultPrefix, file.relativePath);
      const absolutePath = path.join(root, ...file.relativePath.split("/"));
      if (!fs.existsSync(absolutePath)) {
        runGitText(root, ["update-index", "--force-remove", "--", repositoryPath], env);
        continue;
      }
      const blobSha = runGitText(root, ["hash-object", "-w", "--", absolutePath]);
      runGitText(
        root,
        ["update-index", "--add", "--replace", "--cacheinfo", `100644,${blobSha},${repositoryPath}`],
        env,
      );
    }

    const treeSha = runGitText(root, ["write-tree"], env);
    const parentTreeSha = runGitText(root, ["rev-parse", `${parentSha}^{tree}`]);
    if (treeSha === parentTreeSha) {
      return {
        ...baseResult,
        committed: false,
        commitSha: null,
        committedPaths: [],
        summary: "Wiki changes already match the target ref; nothing to commit.",
      };
    }
    if (dryRun) {
      return {
        ...baseResult,
        committed: false,
        commitSha: null,
        committedPaths,
        summary: `Dry run: would commit ${committedPaths.length} wiki file(s) to ${target.ref} (${formatPathList(committedPaths)}).`,
      };
    }

    const commitSha = runGitText(root, ["commit-tree", treeSha, "-p", parentSha, "-m", message], env);
    const existingTarget = resolveObject(root, target.ref);
    const expectedOldOid = target.refExists ? parentSha : null;
    if (existingTarget !== expectedOldOid) {
      throw new WikiCommitError(
        "REF_MOVED",
        `Target ref ${target.ref} moved while the wiki commit was prepared.`,
        { targetRef: target.ref, expected: expectedOldOid, actual: existingTarget },
      );
    }
    try {
      runGitText(root, ["update-ref", target.ref, commitSha, expectedOldOid ?? EMPTY_OID]);
    } catch (updateError) {
      if (isCasRefMovedError(updateError)) {
        throw new WikiCommitError(
          "REF_MOVED",
          `Target ref ${target.ref} moved during compare-and-swap update.`,
          { targetRef: target.ref, expected: expectedOldOid },
        );
      }
      throw updateError;
    }

    if (target.attached || target.ref === canonicalRef) {
      reconcileCommittedPathsInRealIndex(root, vaultPrefix, committedPaths, commitSha);
    }

    return {
      ...baseResult,
      committed: true,
      commitSha,
      committedPaths,
      summary: `Committed ${committedPaths.length} wiki file(s) to ${target.ref} (${commitSha.slice(0, 7)}): ${formatPathList(committedPaths)}.`,
    };
  } catch (error) {
    if (error instanceof WikiCommitError) {
      throw error;
    }
    throw new WikiCommitError(
      "GIT_FAILED",
      `Failed to commit wiki changes in "${root}": ${error instanceof Error ? error.message : String(error)}`,
      { targetRef: target.ref, paths: committedPaths },
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

/**
 * Commits **only** the selected `<nodesDir>/` paths using a throwaway `GIT_INDEX_FILE`.
 *
 * The caller's real Git index is never written (no `git add`, no `git reset`), so uncommitted code
 * edits are untouched. The commit is created with `git commit-tree` and published with a
 * compare-and-swap `git update-ref` against the parent that was read, auto-retrying `REF_MOVED`
 * races up to `maxRetries` (default `3`, `D018` §4.4).
 */
export function commitWikiChanges(input: CommitWikiChangesInput): WorkspaceCommitWikiResult {
  const maxRetries =
    typeof input.maxRetries === "number" && Number.isFinite(input.maxRetries) && input.maxRetries >= 0
      ? Math.trunc(input.maxRetries)
      : MAX_REF_MOVED_RETRIES;
  let attempt = 0;
  for (;;) {
    try {
      return commitWikiChangesAttempt(input);
    } catch (error) {
      if (error instanceof WikiCommitError && error.code === "REF_MOVED" && attempt < maxRetries) {
        attempt += 1;
        continue;
      }
      throw error;
    }
  }
}

interface CommitTarget {
  /** Fully-qualified ref that the new commit is published to. */
  readonly ref: string;
  /** Commit the new wiki commit is parented on (tree source). */
  readonly parentSha: string;
  /** `true` when `ref` already existed at resolution time (CAS old-oid expectation). */
  readonly refExists: boolean;
  /** `true` when `ref` is the currently checked-out branch (safe to refresh the real index). */
  readonly attached: boolean;
}

function resolveCommitTarget(root: string, mode: RatificationCommitMode): CommitTarget {
  if (!isGitWorkingTree(root)) {
    throw new WikiCommitError("NOT_A_GIT_REPO", `"${root}" is not a Git working tree.`);
  }
  const headSha = resolveObject(root, "HEAD");
  if (headSha === null) {
    throw new WikiCommitError(
      "NO_HEAD",
      `"${root}" has no commit on HEAD; initialize the repository before syncing wiki changes.`,
    );
  }

  if (mode === "wiki-branch") {
    const existing = resolveObject(root, WIKIWIZ_RATIFICATION_WIKI_BRANCH_REF);
    return {
      ref: WIKIWIZ_RATIFICATION_WIKI_BRANCH_REF,
      parentSha: existing ?? headSha,
      refExists: existing !== null,
      attached: false,
    };
  }

  const branch = tryGitText(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (branch !== null && branch.length > 0) {
    const ref = `refs/heads/${branch}`;
    const existing = resolveObject(root, ref);
    return { ref, parentSha: existing ?? headSha, refExists: existing !== null, attached: true };
  }
  // Detached primary checkout (`D001` main-advancing landings): publish onto the canonical branch
  // without moving `HEAD`, exactly like `land.sh`, so multiple worktrees never fight over a branch
  // check-out.
  const ref = "refs/heads/main";
  const existing = resolveObject(root, ref);
  return { ref, parentSha: existing ?? headSha, refExists: existing !== null, attached: false };
}

function normalizeRequestedPaths(
  paths: readonly string[] | undefined,
  nodesDir: string,
): ReadonlySet<string> | null {
  if (paths === undefined || paths.length === 0) {
    return null;
  }
  const normalized = new Set<string>();
  const prefix = `${nodesDir.replace(/\/+$/u, "")}/`;
  for (const raw of paths) {
    if (typeof raw !== "string") {
      continue;
    }
    const clean = raw.trim().replace(/\\/gu, "/").replace(/^\.\//u, "");
    if (clean.length === 0 || clean.startsWith("/") || clean.includes("..")) {
      continue;
    }
    normalized.add(clean.startsWith(prefix) ? clean : `${prefix}${clean}`);
  }
  return normalized.size > 0 ? normalized : null;
}

// ---------------------------------------------------------------------------
// Cheap read helpers shared by the `Stop` hook evaluator
// ---------------------------------------------------------------------------

/** Commits on `HEAD` after `sinceSha` (newest first), bounded to `limit` (`null` when unreadable). */
export function readCommitsSince(
  workspacePath: string,
  sinceSha: string | null,
  limit: number = 20,
): readonly string[] {
  const cwd = gitCwd(workspacePath);
  if (!isGitWorkingTree(cwd)) {
    return [];
  }
  const requested = Number.isFinite(limit) && limit > 0 ? Math.min(Math.trunc(limit), 200) : 20;
  const range = sinceSha !== null && sinceSha.length > 0 ? `${sinceSha}..HEAD` : "HEAD";
  const output = tryGitText(cwd, ["log", `--max-count=${requested}`, "--format=%H", range]);
  if (output === null || output.length === 0) {
    return [];
  }
  return output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{7,64}$/u.test(line));
}

/** Vault-relative paths changed between `sinceSha` and `HEAD` (bounded, sorted). */
export function readChangedPathsSince(
  workspacePath: string,
  sinceSha: string | null,
): readonly string[] {
  const cwd = gitCwd(workspacePath);
  if (sinceSha === null || sinceSha.length === 0 || !isGitWorkingTree(cwd)) {
    return [];
  }
  const output = tryGitText(cwd, [
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    `${sinceSha}..HEAD`,
  ]);
  if (output === null || output.length === 0) {
    return [];
  }
  return [
    ...new Set(
      output
        .split("\u0000")
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** Every uncommitted vault-relative path (staged + unstaged + untracked), sorted. */
export function readDirtyPaths(workspacePath: string): readonly string[] {
  const cwd = gitCwd(workspacePath);
  if (!isGitWorkingTree(cwd)) {
    return [];
  }
  // Use raw (untrimmed) porcelain output: `trim()` strips the leading space of an unstaged
  // `" M <path>"` first record and causes `record.slice(3)` to drop the path's first character.
  const output = tryGitRaw(cwd, [
    "status",
    "--porcelain",
    "-z",
    "--untracked-files=all",
    "--",
    ".",
  ]);
  if (output === null || output.length === 0) {
    return [];
  }
  const vaultPrefix = readRepositoryPrefix(cwd);
  const paths: string[] = [];
  const records = output.split("\u0000");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? "";
    if (record.length < 4) {
      continue;
    }
    const xy = record.slice(0, 2);
    const repositoryPath = record.slice(3);
    const vaultPath =
      vaultPrefix.length === 0
        ? repositoryPath
        : repositoryPath.startsWith(vaultPrefix)
          ? repositoryPath.slice(vaultPrefix.length)
          : null;
    if (vaultPath !== null && vaultPath.length > 0) {
      paths.push(vaultPath);
    }
    // `-z` appends the rename/copy source path as the next NUL-delimited record.
    if (xy.includes("R") || xy.includes("C")) {
      index += 1;
    }
  }
  return [...new Set(paths)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * Reads `storage.ratification_commit_mode` straight from `.wikiwiz/config.yaml` (`D015`).
 *
 * The locked `WorkspaceManifest` type declares the field, but a parser that predates it simply omits
 * the value. Reading the same YAML key here keeps the behavior correct on both versions; when the
 * manifest already carries the parsed value it wins (see {@link resolveRatificationCommitMode}).
 */
export function readRatificationCommitMode(
  workspacePath: string,
): RatificationCommitMode | null {
  try {
    const raw = fs.readFileSync(
      path.join(gitCwd(workspacePath), ".wikiwiz", "config.yaml"),
      "utf8",
    );
    const document = parseYamlDocument(raw, { relativePath: ".wikiwiz/config.yaml" });
    const storage = document.value["storage"];
    if (typeof storage !== "object" || storage === null || Array.isArray(storage)) {
      return null;
    }
    const mode = (storage as Record<string, unknown>)["ratification_commit_mode"];
    return isRatificationCommitMode(mode) ? mode : null;
  } catch {
    return null;
  }
}

/**
 * Effective ratification commit policy: the parsed manifest wins, then the raw YAML key, then the
 * locked `manual` default (`D015` invariant `default_ratification_commit_mode: manual`).
 */
export function resolveRatificationCommitMode(
  manifest: WorkspaceManifest,
  workspacePath: string,
): RatificationCommitMode {
  return (
    manifest.storage.ratificationCommitMode ??
    readRatificationCommitMode(workspacePath) ??
    "manual"
  );
}

/** Reads `.wikiwiz/config.yaml` for one workspace root (`null` when absent/unreadable). */
export function readWorkspaceManifestAt(workspacePath: string): WorkspaceManifest | null {
  const root = gitCwd(workspacePath);
  try {
    const raw = fs.readFileSync(path.join(root, ".wikiwiz", "config.yaml"), "utf8");
    const parsed = parseWorkspaceManifest(raw, { relativePath: ".wikiwiz/config.yaml" });
    return parsed.manifest;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// D018 Background safety checks, managed vault Git init & quiet-window queue
// ---------------------------------------------------------------------------

export type GitCommitSafetyStatus =
  | { readonly safe: true }
  | {
      readonly safe: false;
      readonly reason:
        | "not-git"
        | "unborn"
        | "index-lock"
        | "merge"
        | "rebase"
        | "cherry-pick"
        | "bisect";
      readonly message: string;
    };

/**
 * Checks whether background isolated-index commits may proceed safely without colliding with
 * unborn repositories, `.git/index.lock`, or an active merge/rebase/cherry-pick (`D018` §4.4).
 */
export function inspectGitCommitSafety(workspacePath: string): GitCommitSafetyStatus {
  const root = gitCwd(workspacePath);
  if (!isGitWorkingTree(root)) {
    return {
      safe: false,
      reason: "not-git",
      message: "Project folder is not a Git repository.",
    };
  }
  const gitDirRaw = tryGitText(root, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const gitDir = gitDirRaw !== null ? path.resolve(root, gitDirRaw) : path.join(root, ".git");
  if (fs.existsSync(path.join(gitDir, "index.lock"))) {
    return {
      safe: false,
      reason: "index-lock",
      message: "Git index is currently locked (.git/index.lock); pausing background save.",
    };
  }
  if (fs.existsSync(path.join(gitDir, "MERGE_HEAD"))) {
    return {
      safe: false,
      reason: "merge",
      message: "A Git merge is in progress; pausing background save until it finishes.",
    };
  }
  if (
    fs.existsSync(path.join(gitDir, "REBASE_HEAD")) ||
    fs.existsSync(path.join(gitDir, "rebase-merge")) ||
    fs.existsSync(path.join(gitDir, "rebase-apply"))
  ) {
    return {
      safe: false,
      reason: "rebase",
      message: "A Git rebase is in progress; pausing background save until it finishes.",
    };
  }
  if (fs.existsSync(path.join(gitDir, "CHERRY_PICK_HEAD"))) {
    return {
      safe: false,
      reason: "cherry-pick",
      message: "A Git cherry-pick is in progress; pausing background save until it finishes.",
    };
  }
  if (fs.existsSync(path.join(gitDir, "BISECT_LOG"))) {
    return {
      safe: false,
      reason: "bisect",
      message: "A Git bisect is in progress; pausing background save until it finishes.",
    };
  }
  if (readHeadSha(root) === null) {
    return {
      safe: false,
      reason: "unborn",
      message: "Repository has no initial commit yet; waiting for the first commit before background saves.",
    };
  }
  return { safe: true };
}

export const WIKIWIZ_FALLBACK_AUTHOR_EMAIL = "wikiwiz@local.invalid" as const;

/**
 * Ensures a `managed-separate` vault directory is initialized as a private Git repo with
 * `.wikiwiz/.gitignore` excluding disposable SQLite sidecars, a fallback local Git identity when
 * global `user.name`/`user.email` is unset (`D018` §4.4), and an initial commit so `HEAD` is valid.
 */
export function ensureManagedVaultGitRepo(
  vaultPath: string,
  options: { readonly author?: { readonly name: string; readonly email: string } } = {},
): string {
  const root = gitCwd(vaultPath);
  fs.mkdirSync(root, { recursive: true });
  if (!isGitWorkingTree(root)) {
    try {
      runGitText(root, ["init", "-q", "-b", "main"]);
    } catch {
      runGitText(root, ["init", "-q"]);
      tryGitText(root, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    }
  }

  // Ensure disposable SQLite sidecars and cache files are never committed into managed history.
  const wikiwizDir = path.join(root, ".wikiwiz");
  fs.mkdirSync(wikiwizDir, { recursive: true });
  const gitignorePath = path.join(wikiwizDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(
      gitignorePath,
      "*.sqlite\n*.sqlite-wal\n*.sqlite-shm\ncache/\n",
      "utf8",
    );
  }

  const explicitName = options.author?.name.trim() || "";
  const explicitEmail = options.author?.email.trim() || "";
  const fallbackName = explicitName || "WikiWiz";
  const fallbackEmail = explicitEmail || WIKIWIZ_FALLBACK_AUTHOR_EMAIL;
  const configuredName = tryGitText(root, ["config", "user.name"]);
  const configuredEmail = tryGitText(root, ["config", "user.email"]);
  if (configuredName === null || (configuredName === "WikiWiz" && explicitName.length > 0)) {
    runGitText(root, ["config", "user.name", fallbackName]);
  }
  if (
    configuredEmail === null ||
    (configuredEmail.toLowerCase() === WIKIWIZ_FALLBACK_AUTHOR_EMAIL &&
      explicitEmail.length > 0 &&
      explicitEmail.toLowerCase() !== WIKIWIZ_FALLBACK_AUTHOR_EMAIL)
  ) {
    runGitText(root, ["config", "user.email", fallbackEmail]);
  }

  if (readHeadSha(root) === null) {
    runGitText(root, ["add", "-A"]);
    runGitText(root, [
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-q",
      "-m",
      "wiki: initialize managed vault",
    ]);
  }
  return readHeadSha(root)!;
}

export interface EnqueueBackgroundCommitInput {
  readonly vaultPath: string;
  readonly manifest: WorkspaceManifest;
  readonly relativePath: string;
  readonly changeId?: string;
  readonly stagingDbPath?: string;
  readonly author?: { readonly name: string; readonly email: string };
}

export interface BackgroundFlushResult {
  readonly status: "committed" | "clean" | "deferred" | "failed";
  readonly committed: boolean;
  readonly commitSha: string | null;
  readonly committedPaths: readonly string[];
  readonly changeIds: readonly string[];
  readonly message: string;
}

interface PendingVaultBatch {
  manifest: WorkspaceManifest;
  readonly paths: Set<string>;
  readonly changeIdsByPath: Map<string, Set<string>>;
  stagingDbPath?: string;
  author?: { readonly name: string; readonly email: string };
  timer: NodeJS.Timeout | null;
}

function queueVaultKey(vaultPath: string): string {
  const resolved = gitCwd(vaultPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Coalesces WikiWiz-initiated writes across the `7000ms` quiet Undo window (`D018` §4) and
 * flushes only WikiWiz-written paths using isolated-index commits.
 *
 * Every timer is `.unref()`'d so CLI processes and test suites exit cleanly without hanging.
 */
export class QuietBackgroundCommitQueue {
  readonly quietWindowMs: number;
  readonly #batches = new Map<string, PendingVaultBatch>();
  readonly #onFlush?: (vaultPath: string, result: BackgroundFlushResult) => void;
  readonly #registerExitHooks: boolean;
  #exitHooksRegistered = false;

  readonly #onBeforeExit = (): void => {
    this.#unregisterExitHooks();
    this.flushAll();
  };

  readonly #onSigInt = (): void => {
    this.#handleProcessSignal("SIGINT");
  };

  readonly #onSigTerm = (): void => {
    this.#handleProcessSignal("SIGTERM");
  };

  constructor(options: {
    readonly quietWindowMs?: number;
    readonly onFlush?: (vaultPath: string, result: BackgroundFlushResult) => void;
    readonly registerExitHooks?: boolean;
  } = {}) {
    this.quietWindowMs =
      typeof options.quietWindowMs === "number" &&
      Number.isFinite(options.quietWindowMs) &&
      options.quietWindowMs >= 0
        ? Math.trunc(options.quietWindowMs)
        : TWO_TIER_UNDO_QUIET_WINDOW_MS;
    this.#onFlush = options.onFlush;
    this.#registerExitHooks = options.registerExitHooks ?? true;
  }

  #ensureExitHooks(): void {
    if (!this.#registerExitHooks || this.#exitHooksRegistered || this.#batches.size === 0) {
      return;
    }
    process.on("beforeExit", this.#onBeforeExit);
    process.on("SIGINT", this.#onSigInt);
    process.on("SIGTERM", this.#onSigTerm);
    this.#exitHooksRegistered = true;
  }

  #unregisterExitHooks(): void {
    if (!this.#exitHooksRegistered) {
      return;
    }
    process.off("beforeExit", this.#onBeforeExit);
    process.off("SIGINT", this.#onSigInt);
    process.off("SIGTERM", this.#onSigTerm);
    this.#exitHooksRegistered = false;
  }

  #handleProcessSignal(signal: "SIGINT" | "SIGTERM"): void {
    this.#unregisterExitHooks();
    try {
      this.flushAll();
    } catch {
      // Best-effort flush on signal termination.
    }
    if (process.listenerCount(signal) === 0) {
      process.kill(process.pid, signal);
    }
  }

  enqueue(input: EnqueueBackgroundCommitInput): void {
    const key = queueVaultKey(input.vaultPath);
    let batch = this.#batches.get(key);
    if (batch === undefined) {
      batch = {
        manifest: input.manifest,
        paths: new Set(),
        changeIdsByPath: new Map(),
        timer: null,
      };
      this.#batches.set(key, batch);
    }
    batch.manifest = input.manifest;
    if (input.stagingDbPath !== undefined) {
      batch.stagingDbPath = input.stagingDbPath;
    }
    if (input.author !== undefined) {
      batch.author = input.author;
    }
    batch.paths.add(input.relativePath);
    if (input.changeId !== undefined && input.changeId.trim().length > 0) {
      let ids = batch.changeIdsByPath.get(input.relativePath);
      if (ids === undefined) {
        ids = new Set();
        batch.changeIdsByPath.set(input.relativePath, ids);
      }
      ids.add(input.changeId.trim());
    }

    if (batch.timer !== null) {
      clearTimeout(batch.timer);
    }
    const timer = setTimeout(() => {
      batch.timer = null;
      this.flush(key);
    }, this.quietWindowMs);
    timer.unref?.();
    batch.timer = timer;
    this.#ensureExitHooks();
  }

  /**
   * Cancels a queued change during the quiet Undo window before a snapshot commit is created.
   * Returns `true` if `changeId` was intercepted while still pending in the quiet window.
   */
  cancelChange(vaultPath: string, relativePath: string, changeId: string): boolean {
    const key = queueVaultKey(vaultPath);
    const batch = this.#batches.get(key);
    if (batch === undefined) {
      return false;
    }
    const ids = batch.changeIdsByPath.get(relativePath);
    if (ids === undefined || !ids.has(changeId)) {
      return false;
    }
    ids.delete(changeId);
    if (ids.size === 0) {
      batch.changeIdsByPath.delete(relativePath);
      batch.paths.delete(relativePath);
    }
    if (batch.paths.size === 0) {
      if (batch.timer !== null) {
        clearTimeout(batch.timer);
      }
      this.#batches.delete(key);
      if (this.#batches.size === 0) {
        this.#unregisterExitHooks();
      }
    }
    return true;
  }

  isChangePending(vaultPath: string, changeId: string): boolean {
    const batch = this.#batches.get(queueVaultKey(vaultPath));
    if (batch === undefined) {
      return false;
    }
    for (const ids of batch.changeIdsByPath.values()) {
      if (ids.has(changeId)) {
        return true;
      }
    }
    return false;
  }

  getPendingCount(vaultPath: string): number {
    const batch = this.#batches.get(queueVaultKey(vaultPath));
    return batch === undefined ? 0 : batch.paths.size;
  }

  getPendingPaths(vaultPath: string): readonly string[] {
    const batch = this.#batches.get(queueVaultKey(vaultPath));
    return batch === undefined ? [] : [...batch.paths].sort();
  }

  flush(vaultPath: string, options: { readonly message?: string } = {}): BackgroundFlushResult {
    const key = queueVaultKey(vaultPath);
    const batch = this.#batches.get(key);
    if (batch === undefined || batch.paths.size === 0) {
      return {
        status: "clean",
        committed: false,
        commitSha: null,
        committedPaths: [],
        changeIds: [],
        message: "No pending WikiWiz background edits to commit.",
      };
    }

    if (batch.timer !== null) {
      clearTimeout(batch.timer);
      batch.timer = null;
    }

    const safety = inspectGitCommitSafety(key);
    if (!safety.safe) {
      const deferredResult: BackgroundFlushResult = {
        status: "deferred",
        committed: false,
        commitSha: null,
        committedPaths: [],
        changeIds: [],
        message: safety.message,
      };
      this.#notifyFlush(key, deferredResult);
      return deferredResult;
    }

    const paths = [...batch.paths];
    const changeIds: string[] = [];
    for (const ids of batch.changeIdsByPath.values()) {
      for (const id of ids) {
        changeIds.push(id);
      }
    }

    try {
      const result = commitWikiChanges({
        workspacePath: key,
        manifest: batch.manifest,
        paths,
        includeExploratory: true,
        ...(options.message !== undefined ? { message: options.message } : {}),
        ...(batch.author !== undefined ? { author: batch.author } : {}),
      });

      this.#batches.delete(key);
      if (this.#batches.size === 0) {
        this.#unregisterExitHooks();
      }

      if (result.committed && result.commitSha !== null && batch.stagingDbPath && changeIds.length > 0) {
        const store = openRecentChangesStore(batch.stagingDbPath);
        try {
          store.attachCommitSha(changeIds, result.commitSha);
        } finally {
          store.close();
        }
      }

      const flushResult: BackgroundFlushResult = {
        status: result.committed ? "committed" : "clean",
        committed: result.committed,
        commitSha: result.commitSha,
        committedPaths: result.committedPaths,
        changeIds,
        message: result.summary,
      };
      this.#notifyFlush(key, flushResult);
      return flushResult;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failedResult: BackgroundFlushResult = {
        status: "failed",
        committed: false,
        commitSha: null,
        committedPaths: [],
        changeIds,
        message,
      };
      this.#notifyFlush(key, failedResult);
      return failedResult;
    }
  }

  /**
   * Flushes all queued vault batches synchronously (used on shutdown/exit and in tests).
   */
  flushAll(
    options: { readonly message?: string } = {},
  ): ReadonlyMap<string, BackgroundFlushResult> {
    const results = new Map<string, BackgroundFlushResult>();
    for (const key of [...this.#batches.keys()]) {
      results.set(key, this.flush(key, options));
    }
    if (this.#batches.size === 0) {
      this.#unregisterExitHooks();
    }
    return results;
  }

  #notifyFlush(vaultPath: string, result: BackgroundFlushResult): void {
    if (this.#onFlush === undefined) {
      return;
    }
    try {
      this.#onFlush(vaultPath, result);
    } catch {
      // `onFlush` is a best-effort post-commit hook (e.g. background push trigger).
    }
  }

  dispose(): void {
    for (const batch of this.#batches.values()) {
      if (batch.timer !== null) {
        clearTimeout(batch.timer);
        batch.timer = null;
      }
    }
    this.#batches.clear();
    this.#unregisterExitHooks();
  }
}
