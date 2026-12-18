/**
 * Git object storage primitives for canonical vault reads (`WOS-9`, `D001`).
 *
 * Every canonical read resolves through `git` plumbing (`rev-parse`, `ls-tree`,
 * `cat-file --batch`) against an explicit ref, never against the (potentially
 * drifted) working tree. Only Node.js built-ins and the in-repo manifest parser are
 * used: `execFileSync` keeps the reader dependency-free and deterministic, and a single
 * `cat-file --batch` call loads every blob of a snapshot in one subprocess round-trip.
 *
 * `git-objects.ts` also owns the two Sprint 5 (`D008`) primitives: the canonical
 * primary-vault resolver (`resolveCanonicalVaultRoot`, which unifies linked
 * `.worktrees/*` sessions onto the primary repository) and the `git status --porcelain -z`
 * reader (`readWorktreePorcelainStatus`) that backs the dirty-aware `wiki/` overlay.
 *
 * All failures surface as loud `VaultReadError`s carrying a machine-readable
 * `code` so callers (the vault reader / `wikiwiz verify`) can distinguish "this
 * directory is not a Git repository" from "the requested ref does not resolve"
 * from "the manifest is missing/invalid".
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import type {
  CanonicalVaultRootResolver,
  NodeDiagnostic,
  ResolveCanonicalVaultRootOptions,
} from "../contracts/index.js";
import { parseWorkspaceManifest } from "../parser/index.js";

/** Upper bound for git stdout: large enough for any realistic vault tree/blob batch. */
const MAX_BUFFER_BYTES = 512 * 1024 * 1024;

/** A 40-char SHA-1 Git object id (this repo's object format). */
const COMMIT_OID_PATTERN = /^[0-9a-f]{40}$/;

/** Pseudo-ref recorded for content read from a working tree instead of a Git commit (`D008`). */
export const WORKTREE_SOURCE_REF = "worktree";

/** Vault-root-relative path of the workspace manifest (`D001`). */
export const WORKSPACE_MANIFEST_RELATIVE_PATH = ".wikiwiz/config.yaml";

/** Default upward-climb budget for `resolveCanonicalVaultRoot` (`D008`). */
const DEFAULT_MAX_ANCESTOR_DEPTH = 64;

/** A single `blob` entry of a recursive Git tree listing (directories are elided). */
export interface GitTreeEntry {
  /** Vault-root-relative POSIX path, e.g. `"wiki/decisions/D001-x.md"`. */
  readonly path: string;
  /** Octal Git file mode, e.g. `"100644"` or `"100755"`. */
  readonly mode: string;
  readonly type: "blob";
  /** 40-char Git blob object id. */
  readonly oid: string;
}

/**
 * Read-only view over the Git object store of one workspace/repository at one ref.
 *
 * Instances are cheap, immutable, and cache the recursive tree listing on first use;
 * all reads are synchronous and deterministic for a fixed `(repoRoot, requestedRef)`.
 */
export interface GitObjectStore {
  /** Absolute path to the repository/worktree root the store was opened on. */
  readonly repoRoot: string;
  /** The ref exactly as requested by the caller (e.g. `"refs/heads/main"`). */
  readonly requestedRef: string;
  /** 40-char OID of the commit `requestedRef` resolved to (`<ref>^{commit}`). */
  readonly commitSha: string;
  /** Blobs only (no trees), sorted by `path` using code-unit comparison. */
  listTree(): readonly GitTreeEntry[];
  /**
   * Reads many blobs in one `git cat-file --batch` round-trip, UTF-8 decoded.
   * Preserves first-request order in the returned `Map` (keyed by requested OID).
   */
  readBlobs(oids: readonly string[]): ReadonlyMap<string, string>;
  /** Reads one vault-root-relative file; throws `GIT_OBJECT_READ_FAILED` when absent. */
  readFile(relativePath: string): string;
  /** Whether a blob exists at `relativePath` in the resolved commit's tree. */
  hasPath(relativePath: string): boolean;
}

export type VaultReadErrorCode =
  | "NOT_A_GIT_REPO"
  | "UNRESOLVABLE_REF"
  | "GIT_OBJECT_READ_FAILED"
  | "MISSING_MANIFEST"
  | "INVALID_MANIFEST"
  | "MISSING_WIKI_DIR";

export interface VaultReadErrorOptions {
  readonly code: VaultReadErrorCode;
  /** Full diagnostic message (git stderr is folded in where available). */
  readonly message: string;
  /** Absolute workspace root the failed read targeted. */
  readonly workspaceRoot: string;
  /** Requested ref, or `null` when no ref was involved (e.g. manifest parsing). */
  readonly ref: string | null;
  /** Workspace id when known (so `verifyGraph` can report it on failure). */
  readonly workspaceId?: string;
  /** Load-time diagnostics explaining a missing/invalid manifest or nodes dir. */
  readonly diagnostics?: readonly NodeDiagnostic[];
  /** Original thrown error, retained as `Error.cause`. */
  readonly cause?: unknown;
}

/**
 * Loud, typed failure for canonical vault reads.
 *
 * `NODE_DIAGNOSTIC_CODES` has no dedicated Git/IO codes, so repository/ref/object
 * failures carry `diagnostics: []` and rely on the explicit `code` + `message`;
 * only manifest/nodes-dir failures synthesize graph diagnostics (the vault reader
 * does, since it owns the manifest contract).
 */
export class VaultReadError extends Error {
  readonly code: VaultReadErrorCode;
  readonly workspaceRoot: string;
  readonly ref: string | null;
  readonly workspaceId?: string;
  readonly diagnostics: readonly NodeDiagnostic[];

  constructor(options: VaultReadErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "VaultReadError";
    this.code = options.code;
    this.workspaceRoot = options.workspaceRoot;
    this.ref = options.ref;
    this.workspaceId = options.workspaceId;
    this.diagnostics = options.diagnostics ?? [];
  }
}

/** UTF-16 code-unit comparison; deterministic across locales (never `localeCompare`). */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Best-effort human-readable text for a failed child process (prefer git stderr). */
function gitErrorText(error: unknown): string {
  if (error instanceof Error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const stderrText = Buffer.isBuffer(stderr)
      ? stderr.toString("utf8")
      : typeof stderr === "string"
        ? stderr
        : "";
    const trimmedStderr = stderrText.trim();
    return trimmedStderr.length > 0 ? trimmedStderr : error.message;
  }
  return String(error);
}

/**
 * Child stdio configuration shared by every Git plumbing call (`WOS-15`).
 *
 * `execFileSync` inherits the parent's `stderr` by default, so a failed `git` invocation
 * (e.g. `fatal: not a git repository ...`) would be echoed verbatim onto the CLI's own
 * stderr and corrupt `--json` output contracts. Pinning all three descriptors keeps the
 * child's diagnostics *captured* (`error.stderr`, folded into `VaultReadError.message`)
 * instead of leaked. `stdin` is `"pipe"` only when the caller feeds input — `git
 * cat-file --batch` reads blob OIDs from stdin.
 */
function gitStdio(pipeStdin: boolean): ["pipe" | "ignore", "pipe", "pipe"] {
  return [pipeStdin ? "pipe" : "ignore", "pipe", "pipe"];
}

function runGitText(repoRoot: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    maxBuffer: MAX_BUFFER_BYTES,
    // No stdin is ever written for text plumbing (`rev-parse`, `ls-tree` args, …).
    stdio: gitStdio(false),
  });
}

function runGitBuffer(repoRoot: string, args: readonly string[], input?: string): Buffer {
  // `encoding: null` (not `"buffer"`, which Node rejects at runtime) yields raw bytes.
  return execFileSync("git", ["-C", repoRoot, ...args], {
    encoding: null,
    maxBuffer: MAX_BUFFER_BYTES,
    // Keep stdin piped whenever `input` is supplied (`cat-file --batch` reads OIDs there).
    stdio: gitStdio(input !== undefined),
    ...(input !== undefined ? { input } : {}),
  });
}

/** Normalizes a caller-supplied vault-relative path to Git's POSIX form. */
function normalizeTreePath(relativePath: string): string {
  let normalized = relativePath.replace(/\\/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

/** Parses `<mode> SP <type> SP <oid> TAB <path>` records from `ls-tree -r -z`. */
function parseLsTreeOutput(output: Buffer, repoRoot: string, ref: string): GitTreeEntry[] {
  const entries: GitTreeEntry[] = [];
  let cursor = 0;
  while (cursor < output.length) {
    const nulIndex = output.indexOf(0x00, cursor);
    const recordEnd = nulIndex === -1 ? output.length : nulIndex;
    const record = output.subarray(cursor, recordEnd).toString("utf8");
    cursor = recordEnd + 1;
    if (record.length === 0) {
      continue;
    }
    const tabIndex = record.indexOf("\t");
    if (tabIndex === -1) {
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `malformed \`git ls-tree -z\` record (missing path separator) in "${repoRoot}" at ref "${ref}": ${record}`,
        workspaceRoot: repoRoot,
        ref,
        diagnostics: [],
      });
    }
    const metadata = record.slice(0, tabIndex).split(" ");
    if (metadata.length !== 3) {
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `malformed \`git ls-tree -z\` record (bad metadata) in "${repoRoot}" at ref "${ref}": ${record}`,
        workspaceRoot: repoRoot,
        ref,
        diagnostics: [],
      });
    }
    const mode = metadata[0] ?? "";
    const type = metadata[1] ?? "";
    const oid = metadata[2] ?? "";
    // Recursive listings also include tree entries; the vault reader only consumes blobs.
    if (type !== "blob") {
      continue;
    }
    entries.push({ path: record.slice(tabIndex + 1), mode, type: "blob", oid });
  }
  entries.sort((left, right) => compareCodeUnits(left.path, right.path));
  return entries;
}

/**
 * Opens a read-only object store on `workspaceRoot` resolved at `ref`.
 *
 * @throws {VaultReadError} `NOT_A_GIT_REPO` when the root is not a Git repository,
 * `UNRESOLVABLE_REF` when `<ref>^{commit}` cannot be resolved.
 */
export function openGitObjectStore(workspaceRoot: string, ref: string): GitObjectStore {
  const repoRoot = path.resolve(workspaceRoot);

  try {
    runGitText(repoRoot, ["rev-parse", "--git-dir"]);
  } catch (error) {
    throw new VaultReadError({
      code: "NOT_A_GIT_REPO",
      message: `cannot open Git object store: "${repoRoot}" is not a Git repository (ref "${ref}"): ${gitErrorText(error)}`,
      workspaceRoot: repoRoot,
      ref,
      diagnostics: [],
      cause: error,
    });
  }

  let commitSha: string;
  try {
    commitSha = runGitText(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).trim();
  } catch (error) {
    throw new VaultReadError({
      code: "UNRESOLVABLE_REF",
      message: `cannot resolve Git ref "${ref}" to a commit in "${repoRoot}": ${gitErrorText(error)}`,
      workspaceRoot: repoRoot,
      ref,
      diagnostics: [],
      cause: error,
    });
  }
  if (!COMMIT_OID_PATTERN.test(commitSha)) {
    throw new VaultReadError({
      code: "UNRESOLVABLE_REF",
      message: `Git ref "${ref}" in "${repoRoot}" did not resolve to a 40-char commit OID (got "${commitSha}")`,
      workspaceRoot: repoRoot,
      ref,
      diagnostics: [],
    });
  }

  let treeCache: readonly GitTreeEntry[] | null = null;

  const listTree = (): readonly GitTreeEntry[] => {
    if (treeCache !== null) {
      return treeCache;
    }
    let output: Buffer;
    try {
      output = runGitBuffer(repoRoot, ["ls-tree", "-r", "-z", commitSha]);
    } catch (error) {
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `failed to list the Git tree of commit ${commitSha} (ref "${ref}") in "${repoRoot}": ${gitErrorText(error)}`,
        workspaceRoot: repoRoot,
        ref,
        diagnostics: [],
        cause: error,
      });
    }
    treeCache = parseLsTreeOutput(output, repoRoot, ref);
    return treeCache;
  };

  const findEntry = (relativePath: string): GitTreeEntry | undefined => {
    const normalized = normalizeTreePath(relativePath);
    return listTree().find((entry) => entry.path === normalized);
  };

  const readBlobs = (oids: readonly string[]): ReadonlyMap<string, string> => {
    const uniqueOids: string[] = [];
    const seenOids = new Set<string>();
    for (const oid of oids) {
      if (!seenOids.has(oid)) {
        seenOids.add(oid);
        uniqueOids.push(oid);
      }
    }
    const contents = new Map<string, string>();
    if (uniqueOids.length === 0) {
      return contents;
    }

    let output: Buffer;
    try {
      output = runGitBuffer(repoRoot, ["cat-file", "--batch"], `${uniqueOids.join("\n")}\n`);
    } catch (error) {
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `failed to batch-read ${uniqueOids.length} Git blobs in "${repoRoot}" (ref "${ref}"): ${gitErrorText(error)}`,
        workspaceRoot: repoRoot,
        ref,
        diagnostics: [],
        cause: error,
      });
    }

    let cursor = 0;
    for (const requestedOid of uniqueOids) {
      const headerStart = cursor;
      const headerEnd = output.indexOf(0x0a, headerStart);
      if (headerEnd === -1) {
        throw new VaultReadError({
          code: "GIT_OBJECT_READ_FAILED",
          message: `truncated \`git cat-file --batch\` response in "${repoRoot}" (ref "${ref}"); expected header for blob "${requestedOid}"`,
          workspaceRoot: repoRoot,
          ref,
          diagnostics: [],
        });
      }
      const header = output.subarray(headerStart, headerEnd).toString("utf8");
      cursor = headerEnd + 1;
      const headerParts = header.split(" ");
      if (headerParts.length !== 3) {
        throw new VaultReadError({
          code: "GIT_OBJECT_READ_FAILED",
          message: `Git blob "${requestedOid}" is not readable in "${repoRoot}" (ref "${ref}"): ${header}`,
          workspaceRoot: repoRoot,
          ref,
          diagnostics: [],
        });
      }
      const [reportedOid, reportedType, reportedSize] = headerParts as [string, string, string];
      if (!reportedOid.startsWith(requestedOid) && !requestedOid.startsWith(reportedOid)) {
        throw new VaultReadError({
          code: "GIT_OBJECT_READ_FAILED",
          message: `\`git cat-file --batch\` returned object "${reportedOid}" while "${requestedOid}" was requested in "${repoRoot}" (ref "${ref}")`,
          workspaceRoot: repoRoot,
          ref,
          diagnostics: [],
        });
      }
      if (reportedType !== "blob") {
        throw new VaultReadError({
          code: "GIT_OBJECT_READ_FAILED",
          message: `Git object "${reportedOid}" in "${repoRoot}" (ref "${ref}") is a "${reportedType}", not a blob; vault files must be blobs`,
          workspaceRoot: repoRoot,
          ref,
          diagnostics: [],
        });
      }
      const size = Number(reportedSize);
      if (!Number.isInteger(size) || size < 0) {
        throw new VaultReadError({
          code: "GIT_OBJECT_READ_FAILED",
          message: `\`git cat-file --batch\` returned invalid size "${reportedSize}" for blob "${reportedOid}" in "${repoRoot}" (ref "${ref}")`,
          workspaceRoot: repoRoot,
          ref,
          diagnostics: [],
        });
      }
      const contentEnd = cursor + size;
      if (contentEnd > output.length) {
        throw new VaultReadError({
          code: "GIT_OBJECT_READ_FAILED",
          message: `truncated \`git cat-file --batch\` content for blob "${reportedOid}" in "${repoRoot}" (ref "${ref}"); expected ${size} bytes`,
          workspaceRoot: repoRoot,
          ref,
          diagnostics: [],
        });
      }
      contents.set(requestedOid, output.subarray(cursor, contentEnd).toString("utf8"));
      // Each batch record is terminated by exactly one LF after the payload.
      cursor = contentEnd + 1;
    }

    return contents;
  };

  const readFile = (relativePath: string): string => {
    const entry = findEntry(relativePath);
    if (entry === undefined) {
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `path "${relativePath}" does not exist in commit ${commitSha} (ref "${ref}") of "${repoRoot}"`,
        workspaceRoot: repoRoot,
        ref,
        diagnostics: [],
      });
    }
    const contents = readBlobs([entry.oid]).get(entry.oid);
    if (contents === undefined) {
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `blob ${entry.oid} for path "${relativePath}" (ref "${ref}") in "${repoRoot}" could not be read`,
        workspaceRoot: repoRoot,
        ref,
        diagnostics: [],
      });
    }
    return contents;
  };

  return {
    repoRoot,
    requestedRef: ref,
    commitSha,
    listTree,
    readBlobs,
    readFile,
    hasPath: (relativePath: string): boolean => findEntry(relativePath) !== undefined,
  };
}

// ---------------------------------------------------------------------------
// Canonical primary-vault resolution (`D008`, `WOS-52`)
// ---------------------------------------------------------------------------

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/** `fs.realpathSync` with a deterministic fallback when the path cannot be normalized. */
function safeRealpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/** Reads `workspace.id` from a vault's manifest; `null` when absent or malformed. */
function readWorkspaceId(vaultRoot: string): string | null {
  const manifestPath = path.join(vaultRoot, ...WORKSPACE_MANIFEST_RELATIVE_PATH.split("/"));
  let rawManifest: string;
  try {
    rawManifest = fs.readFileSync(manifestPath, "utf8");
  } catch {
    return null;
  }
  const parsed = parseWorkspaceManifest(rawManifest, {
    relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH,
  });
  return parsed.manifest?.workspace.id ?? null;
}

/** Climbs from `candidateDir` to the nearest ancestor carrying `.wikiwiz/config.yaml`. */
function findNearestVaultRoot(candidateDir: string, maxAncestorDepth: number): string | null {
  if (typeof candidateDir !== "string" || candidateDir.trim() === "") {
    return null;
  }
  let current = path.resolve(candidateDir);
  for (let depth = 0; depth <= maxAncestorDepth; depth += 1) {
    if (isFile(path.join(current, ...WORKSPACE_MANIFEST_RELATIVE_PATH.split("/")))) {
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
 * Absolute Git directory shared by every worktree of a repository.
 *
 * Prefers `git rev-parse --path-format=absolute --git-common-dir` (Git >= 2.31); when that
 * plumbing is unavailable it falls back to parsing the `.git` worktree pointer file, which is
 * enough to locate the primary repository from a linked worktree.
 */
function gitCommonDir(vaultRoot: string): string | null {
  try {
    const reported = runGitText(vaultRoot, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]).trim();
    if (reported !== "") {
      return path.resolve(vaultRoot, reported);
    }
  } catch {
    // Git missing/too old or not a repository: try the `.git` pointer below.
  }
  return readLinkedGitDirPointer(vaultRoot);
}

/** Parses a `.git` *file* (`gitdir: <path>`) as written by `git worktree add`. */
function readLinkedGitDirPointer(vaultRoot: string): string | null {
  const dotGit = path.join(vaultRoot, ".git");
  let raw: string;
  try {
    if (!fs.statSync(dotGit).isFile()) {
      return null;
    }
    raw = fs.readFileSync(dotGit, "utf8");
  } catch {
    return null;
  }
  const match = /^gitdir:\s*(.+?)\s*$/m.exec(raw);
  const target = match?.[1];
  if (target === undefined || target === "") {
    return null;
  }
  // A linked worktree's gitdir may be relative to the worktree root.
  return path.resolve(vaultRoot, target);
}

/** `<primary>/.git` (or `<primary>/.git/worktrees/<name>`) -> `<primary>`; else `null`. */
function primaryRepoRootFromCommonDir(commonDir: string): string | null {
  if (path.basename(commonDir) === ".git") {
    return path.dirname(commonDir);
  }
  const worktreesDir = path.dirname(commonDir);
  if (
    path.basename(worktreesDir) === "worktrees" &&
    path.basename(path.dirname(worktreesDir)) === ".git"
  ) {
    return path.dirname(path.dirname(worktreesDir));
  }
  return null;
}

/**
 * Resolves the canonical primary vault root for `candidateDir` (`D008`).
 *
 * 1. Climbs upward to the nearest ancestor containing `.wikiwiz/config.yaml` (returns `null`
 *    when the directory is blank, unreadable, or not inside any WikiWiz vault).
 * 2. When that directory is a linked `git worktree` whose primary repository also carries a
 *    `.wikiwiz/config.yaml` with the **same** `workspace.id`, returns `realpathSync(<primaryRepo>)`
 *    so `.wikiwiz/*.sqlite` sidecars and captured notes never fragment across `.worktrees/*`.
 * 3. Otherwise returns `realpathSync(<nearestVaultRoot>)`.
 *
 * Best-effort by design: a missing/older `git`, a bare repository, or a primary manifest with a
 * different workspace id all leave the discovered vault root untouched rather than throwing.
 */
export function resolveCanonicalVaultRoot(
  candidateDir: string,
  options: ResolveCanonicalVaultRootOptions = {},
): string | null {
  const maxAncestorDepth = options.maxAncestorDepth ?? DEFAULT_MAX_ANCESTOR_DEPTH;
  const vaultRoot = findNearestVaultRoot(candidateDir, maxAncestorDepth);
  if (vaultRoot === null) {
    return null;
  }

  const commonDir = gitCommonDir(vaultRoot);
  if (commonDir === null) {
    return safeRealpath(vaultRoot);
  }
  const primaryRepoRoot = primaryRepoRootFromCommonDir(commonDir);
  if (primaryRepoRoot === null) {
    return safeRealpath(vaultRoot);
  }
  const resolvedPrimary = safeRealpath(primaryRepoRoot);
  const resolvedVault = safeRealpath(vaultRoot);
  if (resolvedPrimary === resolvedVault) {
    // The primary checkout itself is already canonical.
    return resolvedPrimary;
  }

  // Linked worktree: unify onto the primary repository only for the *same* workspace id.
  const childWorkspaceId = readWorkspaceId(resolvedVault);
  const primaryWorkspaceId = readWorkspaceId(resolvedPrimary);
  if (
    childWorkspaceId !== null &&
    primaryWorkspaceId !== null &&
    childWorkspaceId === primaryWorkspaceId
  ) {
    return resolvedPrimary;
  }
  return resolvedVault;
}

// ---------------------------------------------------------------------------
// Working-tree porcelain status for the dirty-aware overlay (`D008`, `WOS-52`)
// ---------------------------------------------------------------------------

/** One decoded `git status --porcelain -z` record, with vault-relative paths. */
export interface PorcelainEntry {
  /** The raw 2-character `XY` status code (e.g. `" M"`, `"??"`, `"R "`). */
  readonly status: string;
  /** Vault-root-relative POSIX path of the entry (the destination path for renames/copies). */
  readonly path: string;
  /** Vault-root-relative original path for a rename/copy entry (`R`/`C`). */
  readonly originalPath?: string;
}

function parsePorcelainZ(output: Buffer, vaultPrefix: string): PorcelainEntry[] {
  const records: string[] = [];
  let cursor = 0;
  while (cursor < output.length) {
    const nulIndex = output.indexOf(0x00, cursor);
    const recordEnd = nulIndex === -1 ? output.length : nulIndex;
    records.push(output.subarray(cursor, recordEnd).toString("utf8"));
    cursor = recordEnd + 1;
  }

  /** Converts a repository-root-relative Git path into a vault-relative path. */
  const toVaultPath = (repositoryPath: string): string | null => {
    if (vaultPrefix === "") {
      return repositoryPath;
    }
    if (repositoryPath === vaultPrefix.slice(0, -1)) {
      return "";
    }
    return repositoryPath.startsWith(vaultPrefix) ? repositoryPath.slice(vaultPrefix.length) : null;
  };

  const entries: PorcelainEntry[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? "";
    // `<XY> <path>`: two status bytes, one space, then the path (never quoted in `-z` mode).
    if (record.length < 4) {
      continue;
    }
    const status = record.slice(0, 2);
    const vaultPath = toVaultPath(record.slice(3));
    if (vaultPath === null || vaultPath === "") {
      continue;
    }
    let originalPath: string | undefined;
    if (status.includes("R") || status.includes("C")) {
      // `-z` emits the rename/copy source as a separate NUL-terminated field immediately after.
      const nextRecord = records[index + 1];
      index += 1;
      if (nextRecord !== undefined) {
        const originalVaultPath = toVaultPath(nextRecord);
        if (originalVaultPath !== null && originalVaultPath !== "") {
          originalPath = originalVaultPath;
        }
      }
    }
    entries.push({
      status,
      path: vaultPath,
      ...(originalPath !== undefined ? { originalPath } : {}),
    });
  }
  return entries;
}

/**
 * Reads `git status --porcelain -z --untracked-files=all -- <pathspec>` inside `vaultRoot`
 * and returns paths **relative to that vault root** (`D008`).
 *
 * Git reports porcelain paths relative to the repository root, while a WikiWiz vault may live in
 * a subdirectory of a larger repository, so the repository prefix is stripped here. Entries
 * outside the vault root are dropped. Throws `VaultReadError("NOT_A_GIT_REPO")` when the
 * directory is not a Git working tree.
 */
export function readWorktreePorcelainStatus(
  vaultRoot: string,
  pathspec: string,
): readonly PorcelainEntry[] {
  const absoluteRoot = path.resolve(vaultRoot);
  let vaultPrefix = "";
  try {
    vaultPrefix = runGitText(absoluteRoot, ["rev-parse", "--show-prefix"]).trim();
  } catch {
    vaultPrefix = "";
  }

  let output: Buffer;
  try {
    output = runGitBuffer(absoluteRoot, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=all",
      "--",
      pathspec,
    ]);
  } catch (error) {
    throw new VaultReadError({
      code: "NOT_A_GIT_REPO",
      message: `failed to inspect \`git status --porcelain\` in "${absoluteRoot}": ${gitErrorText(error)}`,
      workspaceRoot: absoluteRoot,
      ref: WORKTREE_SOURCE_REF,
      diagnostics: [],
      cause: error,
    });
  }
  return parsePorcelainZ(output, vaultPrefix);
}
