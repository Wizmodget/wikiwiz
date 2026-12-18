/**
 * Canonical Git-Tree Vault Reader (`WOS-9`, `D001`, `arch-federated-context-and-execution-seam` §1).
 *
 * `GitRefVaultReadProvider` is the single read seam consumed by the Context Compiler
 * and `wikiwiz verify`. Its default `"git-ref"` mode resolves the workspace manifest
 * and every Markdown node under the workspace `nodes_dir` from the Git object store,
 * so canonical reads are immune to a drifted primary/worktree checkout. `"worktree"`
 * mode is the explicit opt-in for pre-commit local verification and reads the
 * filesystem directly.
 *
 * Branch-agnostic refs (`D008`, `WOS-52`): an explicit `gitRef` is authoritative and
 * never falls back; otherwise `refs/heads/main` is probed first and, when absent, the
 * `DEFAULT_GIT_REF_FALLBACKS` chain (`refs/heads/master` -> `HEAD` -> `"worktree"`) is
 * followed, so `master`-only and freshly `git init`ed `0`-commit repositories read
 * cleanly while a broken explicit ref stays a loud `UNRESOLVABLE_REF`.
 *
 * Dirty-aware primary-vault overlay (`D008`, `WOS-52`): with
 * `overlayDirtyPrimaryWorktree: true` the reader layers the canonical primary vault's
 * uncommitted `M`/`A`/`??` `.md` edits onto the Git snapshot and drops `D` deletions.
 * Clean files in a drifted detached checkout are never consulted, so they can never
 * shadow the newer blob from `refs/heads/main` (`D001`).
 *
 * Layered federation: when `workspace.inherits_from` exists and the parent path
 * exists, the parent vault's nodes are read (Git for `"git-ref"`, disk for
 * `"worktree"`) with `vaultRole: "org-root"` and `inherited: true`. Local node IDs
 * always shadow inherited ones (`SHADOWED_INHERITED_NODE` warning). A missing parent
 * path is the normal unfederated case (0 inherited nodes, no diagnostic). Loud parent
 * failures (`D001`): an existing non-Git parent in `"git-ref"` mode (`NOT_A_GIT_REPO`),
 * a present-but-malformed parent manifest (`INVALID_MANIFEST`), and a parent whose
 * pinned `storage.canonical_ref` does not resolve (`UNRESOLVABLE_REF`). A manifest-less
 * parent Git repo is read from the child's target ref when it resolves there, else from
 * the parent's `refs/heads/main` — never from an arbitrary `HEAD`.
 *
 * Explicit workspace boundaries (`D012`, `WOS-80`): the effective
 * `resolveEffectiveBoundaryMode(manifest.workspace)` decides what a read may see.
 * - `"walled-garden"` (default for pre-`D012` manifests) reads strictly local `nodes_dir`
 *   nodes and never touches a nearby parent/peer directory, even when sibling vaults exist.
 * - `"inherits"` merges read-only `inherits_from` parent nodes (`originKind:
 *   "inherited-parent"`, stamped with `originWorkspaceId` / `originWorkspaceName`).
 * - `"peers"` additionally merges explicit opt-in `peers` vault nodes (`originKind:
 *   "peer-workspace"`). Every `inherits_from` / `peers` entry may be `~` / `~/...`, absolute,
 *   or workspace-relative, so no ancestor `../wiki` layout is ever required.
 *   Peer reads are strictly one hop (`includeInherited: false` + `includePeers: false`) and
 *   canonical-path deduplicated, so `A <-> B` never loops and `A -> B -> C` never leaks `C`.
 * Local node IDs always shadow inherited/peer IDs (`SHADOWED_INHERITED_NODE`).
 *
 * The class is stateless (all per-call state is local), so one provider instance is
 * safe to reuse across concurrent reads. Graph validation is delegated to the pure,
 * Lead-owned `verifyGraph(snapshot)` in `./verify-graph.js`.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";

import type {
  CanonicalVaultRootResolver,
  GitTreeReadOptions,
  GraphVerificationReport,
  NodeDiagnostic,
  NodeDiagnosticCode,
  NodeOriginKind,
  PeerVaultSummary,
  ResolveCanonicalVaultRootOptions,
  VaultReadMode,
  VaultReadProvider,
  VaultRole,
  VaultSnapshot,
  WikiNode,
  WorkspaceBoundaryMode,
  WorkspaceManifest,
} from "../contracts/index.js";
import {
  classifyPorcelainOverlayStatus,
  DEFAULT_GIT_REF_FALLBACKS,
  resolveEffectiveBoundaryMode,
} from "../contracts/index.js";
import type { ParseWikiNodeInput } from "../parser/index.js";
import { parseWikiNode, parseWorkspaceManifest } from "../parser/index.js";
import type { GitObjectStore, PorcelainEntry, VaultReadErrorCode } from "./git-objects.js";
import {
  openGitObjectStore,
  readWorktreePorcelainStatus,
  resolveCanonicalVaultRoot,
  VaultReadError,
  WORKSPACE_MANIFEST_RELATIVE_PATH,
  WORKTREE_SOURCE_REF,
} from "./git-objects.js";
import { verifyGraph as verifySnapshotGraph } from "./verify-graph.js";

const DEFAULT_CANONICAL_REF = DEFAULT_GIT_REF_FALLBACKS[0];
const MANIFEST_RELATIVE_PATH = WORKSPACE_MANIFEST_RELATIVE_PATH;
const FALLBACK_PARENT_NODES_DIR = "wiki";

/** UTF-16 code-unit comparison; deterministic across locales (never `localeCompare`). */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Normalizes a configured `nodes_dir`: strips `./` prefixes, trailing `/`, and `"."`. */
function normalizeNodesDir(rawNodesDir: string): string {
  let nodesDir = rawNodesDir.trim();
  while (nodesDir.startsWith("./")) {
    nodesDir = nodesDir.slice(2);
  }
  while (nodesDir.endsWith("/")) {
    nodesDir = nodesDir.slice(0, -1);
  }
  return nodesDir === "." ? "" : nodesDir;
}

/** Human-readable form of a normalized nodes dir for diagnostics. */
function displayNodesDir(nodesDir: string): string {
  return nodesDir === "" ? "." : nodesDir;
}

/**
 * Resolves one configured `inherits_from` / `peers` vault path (`D012`, `WOS-80`).
 *
 * Supports `~` / `~/...` home-directory prefixes, absolute paths, and paths relative to the
 * child workspace root. A blank entry (or a bare `~user/...` form we cannot expand) returns
 * `null`; the caller treats that as "not configured" rather than guessing a directory.
 */
function resolveVaultEntryPath(workspaceRoot: string, entry: string): string | null {
  const trimmed = entry.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed === "~") {
    return path.resolve(os.homedir());
  }
  if (trimmed.startsWith("~/")) {
    return path.resolve(path.join(os.homedir(), trimmed.slice(2)));
  }
  if (trimmed.startsWith("~")) {
    // `~other-user/...` is intentionally unsupported rather than silently mis-resolved.
    return null;
  }
  return path.resolve(workspaceRoot, trimmed);
}

/**
 * Canonical identity for a vault root used only for cycle/self-link/dedup guards.
 * `realpath` collapses symlinks when the path exists; missing paths fall back to the
 * absolute lexical path so comparisons stay deterministic.
 */
function canonicalVaultIdentity(vaultRoot: string): string {
  const absolute = path.resolve(vaultRoot);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

/** `true` when `relativePath` is a `.md` blob inside the normalized nodes dir. */
function isNodeMarkdownPath(relativePath: string, nodesDir: string): boolean {
  if (!relativePath.endsWith(".md")) {
    return false;
  }
  return nodesDir === "" || relativePath.startsWith(`${nodesDir}/`);
}

/** `true` when any tree blob lives under the normalized nodes dir. */
function hasNodesDirEntries(tree: readonly { readonly path: string }[], nodesDir: string): boolean {
  if (nodesDir === "") {
    // The vault root always exists (the manifest itself lives inside it).
    return true;
  }
  return tree.some((entry) => entry.path.startsWith(`${nodesDir}/`));
}

/** `true` when a tree contains at least one blob under `directory`. */
function treeHasDirectory(tree: readonly { readonly path: string }[], directory: string): boolean {
  if (directory === "") {
    return true;
  }
  return tree.some((entry) => entry.path.startsWith(`${directory}/`));
}

function sortNodesById(nodes: readonly WikiNode[]): WikiNode[] {
  return [...nodes].sort((left, right) => compareCodeUnits(left.id, right.id));
}

function nodeLoadDiagnostic(
  code: NodeDiagnosticCode,
  message: string,
  relativePath?: string,
): NodeDiagnostic {
  return {
    code,
    severity: "error",
    message,
    ...(relativePath !== undefined ? { relativePath } : {}),
  };
}

/**
 * Keeps the first node per ID (files are processed in sorted-path order) and reports
 * every later duplicate as `DUPLICATE_NODE_ID`.
 */
function dedupeNodesInFileOrder(nodes: readonly WikiNode[]): {
  readonly nodes: WikiNode[];
  readonly diagnostics: readonly NodeDiagnostic[];
} {
  const firstPathById = new Map<string, string>();
  const uniqueNodes: WikiNode[] = [];
  const diagnostics: NodeDiagnostic[] = [];
  for (const node of nodes) {
    const firstPath = firstPathById.get(node.id);
    if (firstPath !== undefined) {
      diagnostics.push({
        code: "DUPLICATE_NODE_ID",
        severity: "error",
        nodeId: node.id,
        relativePath: node.provenance.relativePath,
        message: `duplicate node id "${node.id}" (already declared by ${firstPath})`,
      });
      continue;
    }
    firstPathById.set(node.id, node.provenance.relativePath);
    uniqueNodes.push(node);
  }
  return { nodes: uniqueNodes, diagnostics };
}

function parseNode(input: ParseWikiNodeInput): {
  readonly node: WikiNode | null;
  readonly diagnostics: readonly NodeDiagnostic[];
} {
  return parseWikiNode(input);
}

// ---------------------------------------------------------------------------
// Manifest loading
// ---------------------------------------------------------------------------

/** Loads + validates `.wikiwiz/config.yaml` from a Git commit. */
function readManifestFromStore(store: GitObjectStore): WorkspaceManifest {
  let rawManifest: string;
  try {
    rawManifest = store.readFile(MANIFEST_RELATIVE_PATH);
  } catch (error) {
    if (error instanceof VaultReadError && error.code === "GIT_OBJECT_READ_FAILED") {
      throw new VaultReadError({
        code: "MISSING_MANIFEST",
        message: `missing workspace manifest "${MANIFEST_RELATIVE_PATH}" in commit ${store.commitSha} (ref "${store.requestedRef}") of "${store.repoRoot}"`,
        workspaceRoot: store.repoRoot,
        ref: store.requestedRef,
        diagnostics: [
          nodeLoadDiagnostic(
            "MISSING_MANIFEST",
            `missing workspace manifest "${MANIFEST_RELATIVE_PATH}" at ref "${store.requestedRef}" (commit ${store.commitSha})`,
            MANIFEST_RELATIVE_PATH,
          ),
        ],
        cause: error,
      });
    }
    throw error;
  }

  const parsed = parseWorkspaceManifest(rawManifest, { relativePath: MANIFEST_RELATIVE_PATH });
  if (parsed.manifest === null) {
    const diagnostics =
      parsed.diagnostics.length > 0
        ? parsed.diagnostics
        : [
            nodeLoadDiagnostic(
              "INVALID_MANIFEST",
              `invalid workspace manifest "${MANIFEST_RELATIVE_PATH}" at ref "${store.requestedRef}" (commit ${store.commitSha})`,
              MANIFEST_RELATIVE_PATH,
            ),
          ];
    throw new VaultReadError({
      code: "INVALID_MANIFEST",
      message: `invalid workspace manifest "${MANIFEST_RELATIVE_PATH}" at ref "${store.requestedRef}" (commit ${store.commitSha}) of "${store.repoRoot}"`,
      workspaceRoot: store.repoRoot,
      ref: store.requestedRef,
      diagnostics,
    });
  }
  return parsed.manifest;
}

/**
 * Reads a foreign parent vault's manifest, tolerating only a legitimately absent
 * manifest (`MISSING_MANIFEST`, e.g. a manifest-less org repo). A present-but-malformed
 * manifest (`INVALID_MANIFEST`) or any other failure is rethrown so the parent read
 * fails loudly instead of degrading to heuristic `wiki/` + basename discovery.
 */
function tryReadManifestFromStore(store: GitObjectStore): WorkspaceManifest | null {
  try {
    return readManifestFromStore(store);
  } catch (error) {
    if (error instanceof VaultReadError && error.code === "MISSING_MANIFEST") {
      return null;
    }
    throw error;
  }
}

function manifestPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".wikiwiz", "config.yaml");
}

/** Loads + validates `.wikiwiz/config.yaml` from the working tree (`worktree` mode). */
function readManifestFromWorktree(workspaceRoot: string): WorkspaceManifest {
  const absolutePath = manifestPath(workspaceRoot);
  let rawManifest: string;
  try {
    rawManifest = fs.readFileSync(absolutePath, "utf8");
  } catch (error) {
    throw new VaultReadError({
      code: "MISSING_MANIFEST",
      message: `missing workspace manifest at "${absolutePath}": ${
        error instanceof Error ? error.message : String(error)
      }`,
      workspaceRoot,
      ref: WORKTREE_SOURCE_REF,
      diagnostics: [
        nodeLoadDiagnostic(
          "MISSING_MANIFEST",
          `missing workspace manifest "${MANIFEST_RELATIVE_PATH}" in worktree "${workspaceRoot}"`,
          MANIFEST_RELATIVE_PATH,
        ),
      ],
      cause: error,
    });
  }

  const parsed = parseWorkspaceManifest(rawManifest, { relativePath: MANIFEST_RELATIVE_PATH });
  if (parsed.manifest === null) {
    const diagnostics =
      parsed.diagnostics.length > 0
        ? parsed.diagnostics
        : [
            nodeLoadDiagnostic(
              "INVALID_MANIFEST",
              `invalid workspace manifest "${MANIFEST_RELATIVE_PATH}" in worktree "${workspaceRoot}"`,
              MANIFEST_RELATIVE_PATH,
            ),
          ];
    throw new VaultReadError({
      code: "INVALID_MANIFEST",
      message: `invalid workspace manifest at "${absolutePath}"`,
      workspaceRoot,
      ref: WORKTREE_SOURCE_REF,
      diagnostics,
    });
  }
  return parsed.manifest;
}

/**
 * Worktree-mode twin of `tryReadManifestFromStore`: only an absent manifest degrades to
 * heuristic discovery; a malformed `.wikiwiz/config.yaml` is a loud parent-read failure.
 */
function tryReadManifestFromWorktree(parentRoot: string): WorkspaceManifest | null {
  try {
    return readManifestFromWorktree(parentRoot);
  } catch (error) {
    if (error instanceof VaultReadError && error.code === "MISSING_MANIFEST") {
      return null;
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Worktree filesystem helpers
// ---------------------------------------------------------------------------

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function absoluteNodePath(workspaceRoot: string, relativePath: string): string {
  return path.join(workspaceRoot, ...relativePath.split("/"));
}

/**
 * Recursively lists `.md` files under `<workspaceRoot>/<nodesDir>` (or the whole root
 * when `nodesDir === ""`), as sorted vault-root-relative POSIX paths.
 */
function listWorktreeNodeFiles(workspaceRoot: string, nodesDir: string): readonly string[] {
  const absoluteDir = nodesDir === "" ? workspaceRoot : absoluteNodePath(workspaceRoot, nodesDir);
  if (!isDirectory(absoluteDir)) {
    return [];
  }
  const files: string[] = [];
  const walk = (dir: string, relativeDir: string): void => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((left, right) => compareCodeUnits(left.name, right.name));
    for (const entry of entries) {
      const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      const absoluteEntryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(absoluteEntryPath, relativePath);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        files.push(relativePath);
      }
    }
  };
  walk(absoluteDir, nodesDir);
  files.sort(compareCodeUnits);
  return files;
}

// ---------------------------------------------------------------------------
// Dirty-aware primary-vault overlay (`D008`, `WOS-52`)
// ---------------------------------------------------------------------------

/** One working-tree change to apply on top of a Git snapshot. */
interface DirtyOverlayFile {
  /** Vault-root-relative POSIX path of the `.md` node. */
  readonly relativePath: string;
  readonly action: "overlay" | "delete";
}

interface DirtyOverlayPlan {
  /** Canonical primary vault root the overlay files must be read from. */
  readonly root: string;
  readonly files: readonly DirtyOverlayFile[];
  /** Sorted vault-relative paths overlaid or deleted, surfaced as `VaultSnapshot.overlaidPaths`. */
  readonly overlaidPaths: readonly string[];
}

interface CommittedBranchOverlayEntry {
  readonly action: "overlay" | "delete";
  readonly sourceRef: string;
  readonly commitSha: string;
  readonly blobSha?: string;
  readonly rawMarkdown?: string;
}

const WIKI_BRANCH_REF = "refs/heads/wikiwiz/knowledge";

function tryGitText(repoRoot: string, args: readonly string[]): string | null {
  try {
    const out = execFileSync("git", ["-C", repoRoot, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/**
 * Overlays committed `wiki/` changes from the canonical primary vault's active attached feature
 * branch (and `refs/heads/wikiwiz/knowledge` in `wiki-branch` mode) when `overlayDirtyPrimaryWorktree`
 * is enabled (`D018` §4.4).
 *
 * Detached primary checkouts never trigger this overlay (`symbolic-ref --quiet HEAD` is `null`),
 * preserving `D001` immunity against drifted detached checkouts, and branches whose tip is an
 * ancestor of `baseCommitSha` are skipped so stale branches never overwrite newer `main` commits.
 */
function buildCommittedBranchOverlay(
  workspaceRoot: string,
  baseSourceRef: string,
  baseCommitSha: string,
  manifest: WorkspaceManifest,
): ReadonlyMap<string, CommittedBranchOverlayEntry> {
  const primaryRoot = resolveCanonicalVaultRoot(workspaceRoot) ?? workspaceRoot;
  const nodesDir = normalizeNodesDir(manifest.workspace.nodesDir);
  const candidateRefs: string[] = [];

  const attachedRef = tryGitText(primaryRoot, ["symbolic-ref", "--quiet", "HEAD"]);
  if (attachedRef !== null && attachedRef.startsWith("refs/heads/") && attachedRef !== baseSourceRef) {
    candidateRefs.push(attachedRef);
  }
  if (
    manifest.storage.ratificationCommitMode === "wiki-branch" &&
    baseSourceRef !== WIKI_BRANCH_REF &&
    !candidateRefs.includes(WIKI_BRANCH_REF)
  ) {
    candidateRefs.push(WIKI_BRANCH_REF);
  }

  const overlayEntries = new Map<string, CommittedBranchOverlayEntry>();
  if (candidateRefs.length === 0) {
    return overlayEntries;
  }

  for (const candidateRef of candidateRefs) {
    let branchStore: GitObjectStore;
    try {
      branchStore = openGitObjectStore(primaryRoot, candidateRef);
    } catch (error) {
      if (error instanceof VaultReadError && error.code === "UNRESOLVABLE_REF") {
        continue;
      }
      throw error;
    }

    if (branchStore.commitSha === baseCommitSha) {
      continue;
    }

    const mergeBaseSha = tryGitText(primaryRoot, [
      "merge-base",
      baseCommitSha,
      branchStore.commitSha,
    ]);
    if (mergeBaseSha === branchStore.commitSha) {
      // Branch is already merged into / strictly behind baseCommitSha.
      continue;
    }

    const baseByPath = new Map<string, string>();
    if (mergeBaseSha !== null) {
      const baseStore = openGitObjectStore(primaryRoot, mergeBaseSha);
      for (const entry of baseStore.listTree()) {
        if (isNodeMarkdownPath(entry.path, nodesDir)) {
          baseByPath.set(entry.path, entry.oid);
        }
      }
    }

    const branchByPath = new Map<string, string>();
    const changedEntries: Array<{ readonly path: string; readonly oid: string }> = [];
    for (const entry of branchStore.listTree()) {
      if (!isNodeMarkdownPath(entry.path, nodesDir)) {
        continue;
      }
      branchByPath.set(entry.path, entry.oid);
      const baseOid = baseByPath.get(entry.path);
      if (baseOid !== entry.oid) {
        changedEntries.push({ path: entry.path, oid: entry.oid });
      }
    }

    for (const basePath of baseByPath.keys()) {
      if (!branchByPath.has(basePath)) {
        overlayEntries.set(basePath, {
          action: "delete",
          sourceRef: candidateRef,
          commitSha: branchStore.commitSha,
        });
      }
    }

    if (changedEntries.length > 0) {
      const blobs = branchStore.readBlobs(changedEntries.map((entry) => entry.oid));
      for (const entry of changedEntries) {
        const rawMarkdown = blobs.get(entry.oid);
        if (rawMarkdown === undefined) {
          continue;
        }
        overlayEntries.set(entry.path, {
          action: "overlay",
          sourceRef: candidateRef,
          commitSha: branchStore.commitSha,
          blobSha: entry.oid,
          rawMarkdown,
        });
      }
    }
  }

  return overlayEntries;
}

/**
 * Plans the dirty-aware primary-vault `wiki/` overlay (`D008`).
 *
 * Runs `git status --porcelain -z --untracked-files=all -- <nodesDir>/` against the
 * **canonical primary vault root** (never the caller's possibly-linked worktree) and keeps only
 * `.md` node files:
 * - modified/added/untracked/renamed-to (`M`, `A`, `??`, `R`, `C`, …) files are overlaid from disk;
 * - deleted files (`D`) are dropped from the snapshot;
 * - a rename's source path is dropped (a copy keeps it);
 * - clean unmodified files never appear here, so a drifted detached primary checkout can never
 *   shadow the newer blob read from `refs/heads/main` (`D001` invariant).
 */
function buildDirtyPrimaryOverlay(
  workspaceRoot: string,
  manifest: WorkspaceManifest,
): DirtyOverlayPlan {
  const nodesDir = normalizeNodesDir(manifest.workspace.nodesDir);
  const primaryRoot = resolveCanonicalVaultRoot(workspaceRoot) ?? workspaceRoot;
  const pathspec = nodesDir === "" ? "." : `${nodesDir}/`;
  const entries: readonly PorcelainEntry[] = readWorktreePorcelainStatus(primaryRoot, pathspec);

  const actionByPath = new Map<string, DirtyOverlayFile["action"]>();
  for (const entry of entries) {
    if (!isNodeMarkdownPath(entry.path, nodesDir)) {
      continue;
    }
    const action = classifyPorcelainOverlayStatus(entry.status);
    if (action === "ignore") {
      continue;
    }
    actionByPath.set(entry.path, action);
    if (entry.originalPath !== undefined && isNodeMarkdownPath(entry.originalPath, nodesDir)) {
      // A rename removes its source; a copy leaves the source untouched.
      if (entry.status.includes("R")) {
        actionByPath.set(entry.originalPath, "delete");
      }
    }
  }

  const files: DirtyOverlayFile[] = [...actionByPath.entries()]
    .map(([relativePath, action]) => ({ relativePath, action }))
    .sort((left, right) => compareCodeUnits(left.relativePath, right.relativePath));
  return {
    root: primaryRoot,
    files,
    overlaidPaths: files.map((file) => file.relativePath),
  };
}

type LoadedLocalNodes = {
  readonly nodes: readonly WikiNode[];
  readonly diagnostics: readonly NodeDiagnostic[];
};

/**
 * Provenance fields stamped onto every parsed node of one vault layer (`D012`).
 * The local layer is `"local"`; foreign layers are read-only (`inherited: true`).
 */
interface NodeOriginStamp {
  readonly workspaceId: string;
  readonly vaultRole: VaultRole;
  readonly inherited: boolean;
  readonly originKind: NodeOriginKind;
  readonly originWorkspaceId: string;
  readonly originWorkspaceName: string;
}

function localOriginStamp(manifest: WorkspaceManifest): NodeOriginStamp {
  return {
    workspaceId: manifest.workspace.id,
    vaultRole: manifest.workspace.role,
    inherited: false,
    originKind: "local",
    originWorkspaceId: manifest.workspace.id,
    originWorkspaceName: manifest.workspace.name,
  };
}

/**
 * Reads + parses the workspace's own nodes from the Git tree (one batch blob read), optionally
 * replacing/deleting individual paths from the dirty primary-vault overlay (`D008`).
 */
function readGitLocalNodes(
  store: GitObjectStore,
  manifest: WorkspaceManifest,
  sourceRef: string,
  commitSha: string,
  stamp: NodeOriginStamp,
  overlay?: DirtyOverlayPlan,
  branchOverlay?: ReadonlyMap<string, CommittedBranchOverlayEntry>,
): LoadedLocalNodes {
  const nodesDir = normalizeNodesDir(manifest.workspace.nodesDir);
  const tree = store.listTree();
  const diagnostics: NodeDiagnostic[] = [];

  const gitEntriesByPath = new Map<string, (typeof tree)[number]>();
  for (const entry of tree) {
    if (isNodeMarkdownPath(entry.path, nodesDir)) {
      gitEntriesByPath.set(entry.path, entry);
    }
  }

  // Committed feature-branch / wiki-branch overlay (`D018`) applies above the base snapshot,
  // while uncommitted dirty working-tree edits (`overlay`) still take final precedence.
  const branchOverlayedByPath = new Map<string, CommittedBranchOverlayEntry>();
  if (branchOverlay !== undefined) {
    for (const [relativePath, entry] of branchOverlay.entries()) {
      if (entry.action === "delete") {
        gitEntriesByPath.delete(relativePath);
        branchOverlayedByPath.delete(relativePath);
      } else {
        branchOverlayedByPath.set(relativePath, entry);
      }
    }
  }

  // Overlay files win over the base snapshot at the same path; deletes remove the path entirely.
  const overlayedMarkdownByPath = new Map<string, string>();
  if (overlay !== undefined) {
    for (const file of overlay.files) {
      if (file.action === "delete") {
        gitEntriesByPath.delete(file.relativePath);
        branchOverlayedByPath.delete(file.relativePath);
        continue;
      }
      const absolutePath = absoluteNodePath(overlay.root, file.relativePath);
      try {
        overlayedMarkdownByPath.set(file.relativePath, fs.readFileSync(absolutePath, "utf8"));
      } catch (error) {
        throw new VaultReadError({
          code: "GIT_OBJECT_READ_FAILED",
          message: `failed to read dirty primary-vault overlay node "${file.relativePath}" in "${overlay.root}": ${
            error instanceof Error ? error.message : String(error)
          }`,
          workspaceRoot: store.repoRoot,
          ref: sourceRef,
          workspaceId: manifest.workspace.id,
          diagnostics: [],
          cause: error,
        });
      }
    }
  }

  if (
    !hasNodesDirEntries(tree, nodesDir) &&
    overlayedMarkdownByPath.size === 0 &&
    branchOverlayedByPath.size === 0
  ) {
    diagnostics.push(
      nodeLoadDiagnostic(
        "MISSING_WIKI_DIR",
        `nodes directory "${displayNodesDir(nodesDir)}" does not exist in commit ${commitSha} (ref "${sourceRef}")`,
        displayNodesDir(nodesDir),
      ),
    );
    return { nodes: [], diagnostics };
  }

  const allPaths = [
    ...new Set([
      ...gitEntriesByPath.keys(),
      ...branchOverlayedByPath.keys(),
      ...overlayedMarkdownByPath.keys(),
    ]),
  ].sort(compareCodeUnits);
  if (allPaths.length === 0) {
    return { nodes: [], diagnostics };
  }

  const gitEntries = [...gitEntriesByPath.values()].filter(
    (entry) => !branchOverlayedByPath.has(entry.path) && !overlayedMarkdownByPath.has(entry.path),
  );
  const blobs: ReadonlyMap<string, string> =
    gitEntries.length > 0
      ? store.readBlobs(gitEntries.map((entry) => entry.oid))
      : new Map<string, string>();
  const parsedNodes: WikiNode[] = [];
  for (const relativePath of allPaths) {
    const overlayedMarkdown = overlayedMarkdownByPath.get(relativePath);
    const branchEntry = branchOverlayedByPath.get(relativePath);
    const gitEntry = gitEntriesByPath.get(relativePath);
    const rawMarkdown =
      overlayedMarkdown ??
      branchEntry?.rawMarkdown ??
      (gitEntry !== undefined ? blobs.get(gitEntry.oid) : undefined);
    if (rawMarkdown === undefined) {
      // `readBlobs` already throws when a requested blob is unreadable; reaching here
      // would mean an internal inconsistency, so fail loudly rather than silently drop.
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `batch blob read for "${relativePath}"${
          gitEntry !== undefined ? ` (oid ${gitEntry.oid})` : ""
        } at ref "${sourceRef}" returned no content`,
        workspaceRoot: store.repoRoot,
        ref: sourceRef,
        workspaceId: manifest.workspace.id,
        diagnostics: [],
      });
    }
    const fromOverlay = overlayedMarkdown !== undefined;
    const result = parseNode({
      rawMarkdown,
      relativePath,
      ...stamp,
      // Uncommitted disk content is attributed to the worktree, never to the Git commit.
      sourceRef: fromOverlay
        ? WORKTREE_SOURCE_REF
        : branchEntry !== undefined
          ? branchEntry.sourceRef
          : sourceRef,
      commitSha: fromOverlay
        ? null
        : branchEntry !== undefined
          ? branchEntry.commitSha
          : commitSha,
      blobSha: fromOverlay
        ? null
        : branchEntry !== undefined
          ? (branchEntry.blobSha ?? null)
          : (gitEntry?.oid ?? null),
    });
    diagnostics.push(...result.diagnostics);
    if (result.node !== null) {
      parsedNodes.push(result.node);
    }
  }

  const deduped = dedupeNodesInFileOrder(parsedNodes);
  diagnostics.push(...deduped.diagnostics);
  return { nodes: deduped.nodes, diagnostics };
}

/** Reads + parses the workspace's own nodes from the working tree (`worktree` mode). */
function readWorktreeLocalNodes(
  workspaceRoot: string,
  manifest: WorkspaceManifest,
  stamp: NodeOriginStamp,
): LoadedLocalNodes {
  const nodesDir = normalizeNodesDir(manifest.workspace.nodesDir);
  const absoluteDir = nodesDir === "" ? workspaceRoot : absoluteNodePath(workspaceRoot, nodesDir);
  const diagnostics: NodeDiagnostic[] = [];

  if (!isDirectory(absoluteDir)) {
    diagnostics.push(
      nodeLoadDiagnostic(
        "MISSING_WIKI_DIR",
        `nodes directory "${displayNodesDir(nodesDir)}" does not exist in worktree "${workspaceRoot}"`,
        displayNodesDir(nodesDir),
      ),
    );
    return { nodes: [], diagnostics };
  }

  const parsedNodes: WikiNode[] = [];
  for (const relativePath of listWorktreeNodeFiles(workspaceRoot, nodesDir)) {
    let rawMarkdown: string;
    try {
      rawMarkdown = fs.readFileSync(absoluteNodePath(workspaceRoot, relativePath), "utf8");
    } catch (error) {
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `failed to read worktree node "${relativePath}" in "${workspaceRoot}": ${
          error instanceof Error ? error.message : String(error)
        }`,
        workspaceRoot,
        ref: WORKTREE_SOURCE_REF,
        workspaceId: manifest.workspace.id,
        diagnostics: [],
        cause: error,
      });
    }
    const result = parseNode({
      rawMarkdown,
      relativePath,
      ...stamp,
      sourceRef: WORKTREE_SOURCE_REF,
      commitSha: null,
      blobSha: null,
    });
    diagnostics.push(...result.diagnostics);
    if (result.node !== null) {
      parsedNodes.push(result.node);
    }
  }

  const deduped = dedupeNodesInFileOrder(parsedNodes);
  diagnostics.push(...deduped.diagnostics);
  return { nodes: deduped.nodes, diagnostics };
}

// ---------------------------------------------------------------------------
// Layered federation: parent inheritance + opt-in non-transitive peers (`D012`)
// ---------------------------------------------------------------------------

interface LoadedInheritedNodes {
  readonly nodes: readonly WikiNode[];
  readonly diagnostics: readonly NodeDiagnostic[];
  readonly inheritedCommitSha: string | null;
}

const EMPTY_INHERITED: LoadedInheritedNodes = { nodes: [], diagnostics: [], inheritedCommitSha: null };

interface LoadedPeerNodes {
  readonly nodes: readonly WikiNode[];
  readonly diagnostics: readonly NodeDiagnostic[];
  readonly summaries: readonly PeerVaultSummary[];
}

const EMPTY_PEERS: LoadedPeerNodes = { nodes: [], diagnostics: [], summaries: [] };

/** One foreign vault layer (read-only parent or peer) with its owning identity (`D012`). */
interface LoadedForeignVault {
  readonly nodes: readonly WikiNode[];
  readonly diagnostics: readonly NodeDiagnostic[];
  readonly inheritedCommitSha: string | null;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceRoot: string;
  readonly sourceRef: string;
}

/** Opens one parent ref; `NOT_A_GIT_REPO` is loud, unresolvable refs return `null`. */
function tryOpenParentStore(parentRoot: string, ref: string): GitObjectStore | null {
  try {
    return openGitObjectStore(parentRoot, ref);
  } catch (error) {
    if (!(error instanceof VaultReadError)) throw error;
    if (error.code === "NOT_A_GIT_REPO") {
      // D001 loud-failure rule: an existing parent path that is not a Git repository
      // is a configuration error, never a silent disk fallback.
      throw error;
    }
    if (error.code === "UNRESOLVABLE_REF") return null;
    throw error;
  }
}

interface ParentManifestDiscovery {
  readonly store: GitObjectStore;
  readonly manifest: WorkspaceManifest;
}

/**
 * Discovers a foreign vault's manifest without touching its working tree.
 *
 * Probes the child's target ref, then the foreign vault's `refs/heads/main`, then `"HEAD"` —
 * but solely to read `.wikiwiz/config.yaml`; the bootstrap store never supplies
 * inherited nodes. Returns `null` when every resolvable candidate ref legitimately
 * lacks a manifest (a manifest-less org repo), in which case the caller uses the
 * explicit manifest-less resolution below. A malformed manifest is rethrown loudly.
 */
function discoverParentManifest(
  parentRoot: string,
  childTargetRef: string,
): ParentManifestDiscovery | null {
  for (const candidateRef of new Set([childTargetRef, DEFAULT_CANONICAL_REF, "HEAD"])) {
    const store = tryOpenParentStore(parentRoot, candidateRef);
    if (store === null) continue;
    const manifest = tryReadManifestFromStore(store);
    if (manifest !== null) return { store, manifest };
  }
  return null;
}

/**
 * Resolves the read ref for a manifest-less foreign Git repo: the child's target ref
 * when it resolves there, else the vault's `refs/heads/main`. Never reads an arbitrary
 * `HEAD`; if neither resolves, the vault is not usable for this read.
 */
function openManifestLessParentStore(
  parentRoot: string,
  childTargetRef: string,
): GitObjectStore {
  for (const candidateRef of new Set([childTargetRef, DEFAULT_CANONICAL_REF])) {
    const store = tryOpenParentStore(parentRoot, candidateRef);
    if (store !== null) return store;
  }
  throw new VaultReadError({
    code: "UNRESOLVABLE_REF",
    message: `manifest-less parent vault "${parentRoot}" has no resolvable "${childTargetRef}" or "${DEFAULT_CANONICAL_REF}" ref (refusing to read an arbitrary HEAD)`,
    workspaceRoot: parentRoot,
    ref: childTargetRef,
    diagnostics: [],
  });
}

/**
 * Reads a foreign vault's local nodes from Git (`git-ref` mode) and stamps them with
 * `D012` provenance (`inherited: true`, `originKind`, `originWorkspaceId`/`Name`).
 * Works identically for `inherits_from` parents (`"inherited-parent"`) and peers
 * (`"peer-workspace"`); neither recurses into that vault's own parents/peers.
 */
function readGitForeignVault(
  vaultRoot: string,
  childTargetRef: string,
  originKind: NodeOriginKind,
): LoadedForeignVault {
  const discovered = discoverParentManifest(vaultRoot, childTargetRef);
  let store: GitObjectStore;
  let foreignManifest: WorkspaceManifest | null;

  if (discovered === null) {
    store = openManifestLessParentStore(vaultRoot, childTargetRef);
    foreignManifest = null;
  } else {
    foreignManifest = discovered.manifest;
    const canonicalRef = foreignManifest.storage.canonicalRef;
    if (canonicalRef === discovered.store.requestedRef) {
      store = discovered.store;
    } else {
      // The foreign manifest pins its canonical ref; resolve it exactly. An
      // unresolvable pin is a loud configuration failure — never a silent fallback to
      // whichever bootstrap/HEAD commit the child happened to resolve.
      store = openGitObjectStore(vaultRoot, canonicalRef);
      foreignManifest = readManifestFromStore(store);
    }
  }

  const tree = store.listTree();
  const nodesDir =
    foreignManifest !== null
      ? normalizeNodesDir(foreignManifest.workspace.nodesDir)
      : treeHasDirectory(tree, FALLBACK_PARENT_NODES_DIR)
        ? FALLBACK_PARENT_NODES_DIR
        : "";
  const workspaceId =
    foreignManifest?.workspace.id ??
    (path.basename(vaultRoot).length > 0 ? path.basename(vaultRoot) : vaultRoot);
  const workspaceName = foreignManifest?.workspace.name ?? workspaceId;
  const vaultRole: VaultRole =
    originKind === "inherited-parent"
      ? "org-root"
      : (foreignManifest?.workspace.role ?? "product-workspace");
  const stamp: NodeOriginStamp = {
    workspaceId,
    vaultRole,
    inherited: true,
    originKind,
    originWorkspaceId: workspaceId,
    originWorkspaceName: workspaceName,
  };

  const diagnostics: NodeDiagnostic[] = [];
  const parsedNodes: WikiNode[] = [];
  const nodeEntries = tree.filter((entry) => isNodeMarkdownPath(entry.path, nodesDir));
  if (nodeEntries.length > 0) {
    const blobs = store.readBlobs(nodeEntries.map((entry) => entry.oid));
    for (const entry of nodeEntries) {
      const rawMarkdown = blobs.get(entry.oid);
      if (rawMarkdown === undefined) {
        throw new VaultReadError({
          code: "GIT_OBJECT_READ_FAILED",
          message: `batch blob read for inherited "${entry.path}" (oid ${entry.oid}) at ref "${store.requestedRef}" returned no content`,
          workspaceRoot: store.repoRoot,
          ref: store.requestedRef,
          workspaceId,
          diagnostics: [],
        });
      }
      const result = parseNode({
        rawMarkdown,
        relativePath: entry.path,
        ...stamp,
        sourceRef: store.requestedRef,
        commitSha: store.commitSha,
        blobSha: entry.oid,
      });
      diagnostics.push(...result.diagnostics);
      if (result.node !== null) {
        parsedNodes.push(result.node);
      }
    }
  }

  const deduped = dedupeNodesInFileOrder(parsedNodes);
  diagnostics.push(...deduped.diagnostics);
  return {
    nodes: deduped.nodes,
    diagnostics,
    inheritedCommitSha: store.commitSha,
    workspaceId,
    workspaceName,
    workspaceRoot: vaultRoot,
    sourceRef: store.requestedRef,
  };
}

/** Worktree-mode twin of `readGitForeignVault` (`D012` provenance stamping included). */
function readWorktreeForeignVault(
  vaultRoot: string,
  originKind: NodeOriginKind,
): LoadedForeignVault {
  const foreignManifest = tryReadManifestFromWorktree(vaultRoot);
  const nodesDir =
    foreignManifest !== null
      ? normalizeNodesDir(foreignManifest.workspace.nodesDir)
      : isDirectory(path.join(vaultRoot, FALLBACK_PARENT_NODES_DIR))
        ? FALLBACK_PARENT_NODES_DIR
        : "";
  const workspaceId =
    foreignManifest?.workspace.id ??
    (path.basename(vaultRoot).length > 0 ? path.basename(vaultRoot) : vaultRoot);
  const workspaceName = foreignManifest?.workspace.name ?? workspaceId;
  const vaultRole: VaultRole =
    originKind === "inherited-parent"
      ? "org-root"
      : (foreignManifest?.workspace.role ?? "product-workspace");
  const stamp: NodeOriginStamp = {
    workspaceId,
    vaultRole,
    inherited: true,
    originKind,
    originWorkspaceId: workspaceId,
    originWorkspaceName: workspaceName,
  };

  const diagnostics: NodeDiagnostic[] = [];
  const parsedNodes: WikiNode[] = [];
  for (const relativePath of listWorktreeNodeFiles(vaultRoot, nodesDir)) {
    let rawMarkdown: string;
    try {
      rawMarkdown = fs.readFileSync(absoluteNodePath(vaultRoot, relativePath), "utf8");
    } catch (error) {
      throw new VaultReadError({
        code: "GIT_OBJECT_READ_FAILED",
        message: `failed to read inherited node "${relativePath}" in "${vaultRoot}": ${
          error instanceof Error ? error.message : String(error)
        }`,
        workspaceRoot: vaultRoot,
        ref: WORKTREE_SOURCE_REF,
        workspaceId,
        diagnostics: [],
        cause: error,
      });
    }
    const result = parseNode({
      rawMarkdown,
      relativePath,
      ...stamp,
      sourceRef: WORKTREE_SOURCE_REF,
      commitSha: null,
      blobSha: null,
    });
    diagnostics.push(...result.diagnostics);
    if (result.node !== null) {
      parsedNodes.push(result.node);
    }
  }

  const deduped = dedupeNodesInFileOrder(parsedNodes);
  diagnostics.push(...deduped.diagnostics);
  return {
    nodes: deduped.nodes,
    diagnostics,
    inheritedCommitSha: null,
    workspaceId,
    workspaceName,
    workspaceRoot: vaultRoot,
    sourceRef: WORKTREE_SOURCE_REF,
  };
}

/** Deterministic peer-summary order: workspace ID, then canonical vault root. */
function comparePeerSummaries(left: PeerVaultSummary, right: PeerVaultSummary): number {
  return (
    compareCodeUnits(left.workspaceId, right.workspaceId) ||
    compareCodeUnits(left.workspaceRoot, right.workspaceRoot)
  );
}

/** `true` when `includePeers`/`includeInherited` allow the boundary mode's layers. */
interface BoundaryPlan {
  readonly mode: WorkspaceBoundaryMode;
  readonly includeParent: boolean;
  readonly includePeers: boolean;
}

/**
 * Resolves what one read may see (`D012`, `WOS-80`). `walled-garden` is absolute: no
 * parent/peer layer is ever consulted, regardless of configured paths. An explicit
 * `includeInherited: false` suppresses only the parent layer; an explicit
 * `includePeers: false` suppresses only peers (both are set false while reading peers).
 */
function resolveBoundaryPlan(
  manifest: WorkspaceManifest,
  options: GitTreeReadOptions,
): BoundaryPlan {
  const mode = resolveEffectiveBoundaryMode(manifest.workspace);
  if (mode === "walled-garden") {
    return { mode, includeParent: false, includePeers: false };
  }
  const hasParent =
    typeof manifest.workspace.inheritsFrom === "string" &&
    manifest.workspace.inheritsFrom.trim().length > 0;
  const hasPeers = (manifest.workspace.peers ?? []).some((entry) => entry.trim().length > 0);
  return {
    mode,
    includeParent: hasParent && options.includeInherited !== false,
    includePeers:
      mode === "peers" && hasPeers && options.includePeers !== false,
  };
}

/**
 * Loads every configured peer vault exactly once (`D012`).
 *
 * - Paths expand `~` / `~/...`, absolute, and workspace-relative forms.
 * - Canonical-path (realpath) guards drop self-links, duplicates, and `A <-> B` cycles.
 * - Each peer is read at its own local layer only, so `A -> B -> C` never leaks `C`.
 * - A configured-but-absent peer path is the normal unfederated case (skipped silently);
 *   a present-but-broken peer vault stays loud, matching `inherits_from` semantics.
 */
function loadPeerVaults(
  workspaceRoot: string,
  manifest: WorkspaceManifest,
  mode: VaultReadMode,
  childTargetRef: string,
): LoadedPeerNodes {
  const configured = manifest.workspace.peers ?? [];
  if (configured.length === 0) {
    return EMPTY_PEERS;
  }

  const seenRoots = new Set<string>([canonicalVaultIdentity(workspaceRoot)]);
  const diagnostics: NodeDiagnostic[] = [];
  const nodes: WikiNode[] = [];
  const summaries: PeerVaultSummary[] = [];

  for (const entry of configured) {
    const peerRoot = resolveVaultEntryPath(workspaceRoot, entry);
    if (peerRoot === null) continue;
    const canonicalRoot = canonicalVaultIdentity(peerRoot);
    if (seenRoots.has(canonicalRoot)) continue;
    if (!isDirectory(peerRoot)) continue;
    seenRoots.add(canonicalRoot);

    const loaded =
      mode === "git-ref"
        ? readGitForeignVault(peerRoot, childTargetRef, "peer-workspace")
        : readWorktreeForeignVault(peerRoot, "peer-workspace");
    diagnostics.push(...loaded.diagnostics);
    nodes.push(...loaded.nodes);
    summaries.push({
      workspaceId: loaded.workspaceId,
      workspaceName: loaded.workspaceName,
      workspaceRoot: loaded.workspaceRoot,
      sourceRef: loaded.sourceRef,
      commitSha: loaded.inheritedCommitSha,
      nodeCount: loaded.nodes.length,
    });
  }

  return {
    nodes,
    diagnostics,
    summaries: summaries.sort(comparePeerSummaries),
  };
}

/**
 * Resolves `workspace.inherits_from` and loads parent nodes.
 *
 * A missing/blank `inherits_from`, a missing parent path, a self-referential parent, or
 * `includeInherited: false` yields zero inherited nodes (the unfederated case).
 */
function loadInheritedNodes(
  workspaceRoot: string,
  manifest: WorkspaceManifest,
  mode: VaultReadMode,
  childTargetRef: string,
): LoadedInheritedNodes {
  const inheritsFrom = manifest.workspace.inheritsFrom;
  if (inheritsFrom === undefined || inheritsFrom.trim() === "") {
    return EMPTY_INHERITED;
  }
  const parentRoot = resolveVaultEntryPath(workspaceRoot, inheritsFrom);
  if (parentRoot === null || !isDirectory(parentRoot)) {
    return EMPTY_INHERITED;
  }
  if (canonicalVaultIdentity(parentRoot) === canonicalVaultIdentity(workspaceRoot)) {
    return EMPTY_INHERITED;
  }
  const loaded =
    mode === "git-ref"
      ? readGitForeignVault(parentRoot, childTargetRef, "inherited-parent")
      : readWorktreeForeignVault(parentRoot, "inherited-parent");
  return {
    nodes: loaded.nodes,
    diagnostics: loaded.diagnostics,
    inheritedCommitSha: loaded.inheritedCommitSha,
  };
}

/**
 * Merges layers in precedence order — local, inherited parent, peers — dropping any
 * foreign node whose ID a higher-precedence layer already claimed (`SHADOWED_INHERITED_NODE`).
 * Returns the full ID-sorted node list.
 */
function mergeVaultLayers(
  localNodes: readonly WikiNode[],
  inheritedNodes: readonly WikiNode[],
  peerNodes: readonly WikiNode[],
): { readonly nodes: WikiNode[]; readonly diagnostics: readonly NodeDiagnostic[] } {
  const layerById = new Map<string, "local" | "inherited-parent" | "peer-workspace">();
  for (const node of localNodes) {
    layerById.set(node.id, "local");
  }
  const diagnostics: NodeDiagnostic[] = [];
  const merged: WikiNode[] = [...localNodes];

  const claim = (nodes: readonly WikiNode[], layer: "inherited-parent" | "peer-workspace"): void => {
    for (const node of nodes) {
      const claimedBy = layerById.get(node.id);
      if (claimedBy !== undefined) {
        diagnostics.push({
          code: "SHADOWED_INHERITED_NODE",
          severity: "warning",
          nodeId: node.id,
          relativePath: node.provenance.relativePath,
          message:
            layer === "inherited-parent"
              ? `inherited node "${node.id}" is shadowed by local node`
              : `peer node "${node.id}" from "${node.provenance.originWorkspaceName ?? node.provenance.originWorkspaceId ?? "peer vault"}" is shadowed by the ${claimedBy} layer`,
        });
        continue;
      }
      layerById.set(node.id, layer);
      merged.push(node);
    }
  };

  claim(inheritedNodes, "inherited-parent");
  claim(peerNodes, "peer-workspace");
  return { nodes: sortNodesById(merged), diagnostics };
}

// ---------------------------------------------------------------------------
// Branch-agnostic Git ref resolution (`D008`, `WOS-52`)
// ---------------------------------------------------------------------------

type ResolvedGitRefSource =
  | {
      readonly mode: "git-ref";
      readonly store: GitObjectStore;
      readonly manifest: WorkspaceManifest;
      /** The ref the returned `store` was actually opened at. */
      readonly sourceRef: string;
    }
  | { readonly mode: "worktree" };

/**
 * Resolves which Git source a `"git-ref"` read should use (`D008`, `DEFAULT_GIT_REF_FALLBACKS`).
 *
 * - An **explicit** `gitRef` is authoritative and never falls back: a bogus ref stays a loud
 *   `VaultReadError("UNRESOLVABLE_REF")`, exactly as before.
 * - Otherwise `refs/heads/main` is probed first. When it exists, the manifest's pinned
 *   `storage.canonicalRef` remains authoritative (a broken pin is still loud), preserving `D001`.
 * - When `refs/heads/main` is absent, the fallback chain (`refs/heads/master` -> `HEAD` ->
 *   `"worktree"`) is tried in order. On such a fallback an unresolvable *default* pin is ignored
 *   (a `master`-only vault still pins `refs/heads/main` in its manifest) while a resolvable pin is
 *   still honored.
 * - A directory that is not a Git repository stays a loud `NOT_A_GIT_REPO`; only real repositories
 *   with no resolvable commit reach the `"worktree"` fallback.
 */
function resolveGitRefSource(
  workspaceRoot: string,
  options: GitTreeReadOptions,
): ResolvedGitRefSource {
  if (options.gitRef !== undefined) {
    const store = openGitObjectStore(workspaceRoot, options.gitRef);
    const manifest = readManifestFromStore(store);
    return { mode: "git-ref", store, manifest, sourceRef: options.gitRef };
  }

  const fallbackRefs = options.fallbackRefs ?? DEFAULT_GIT_REF_FALLBACKS;
  const attemptedRefs: string[] = [];
  let bootstrap: { readonly store: GitObjectStore; readonly manifest: WorkspaceManifest } | null =
    null;
  let resolvedViaFallback = false;

  try {
    attemptedRefs.push(DEFAULT_CANONICAL_REF);
    const store = openGitObjectStore(workspaceRoot, DEFAULT_CANONICAL_REF);
    bootstrap = { store, manifest: readManifestFromStore(store) };
  } catch (error) {
    if (!(error instanceof VaultReadError)) throw error;
    // A directory that is not a Git repository is a configuration error, never a silent
    // working-tree fallback (the repo itself may have 0 commits — that is the `"worktree"` case).
    if (error.code !== "UNRESOLVABLE_REF") throw error;
    resolvedViaFallback = true;
  }

  if (resolvedViaFallback) {
    for (const candidateRef of fallbackRefs) {
      if (candidateRef === DEFAULT_CANONICAL_REF) continue;
      attemptedRefs.push(candidateRef);
      if (candidateRef === WORKTREE_SOURCE_REF) {
        return { mode: "worktree" };
      }
      try {
        const store = openGitObjectStore(workspaceRoot, candidateRef);
        bootstrap = { store, manifest: readManifestFromStore(store) };
        break;
      } catch (error) {
        if (!(error instanceof VaultReadError)) throw error;
        if (error.code === "UNRESOLVABLE_REF") continue;
        throw error; // MISSING/INVALID manifest stays loud
      }
    }
  }

  if (bootstrap === null) {
    const absoluteRoot = path.resolve(workspaceRoot);
    throw new VaultReadError({
      code: "UNRESOLVABLE_REF",
      message: `none of the fallback refs [${attemptedRefs.join(", ")}] resolve to a commit in "${absoluteRoot}"`,
      workspaceRoot: absoluteRoot,
      ref: null,
      diagnostics: [],
    });
  }

  const pinnedRef = bootstrap.manifest.storage.canonicalRef;
  if (pinnedRef !== bootstrap.store.requestedRef) {
    try {
      const pinnedStore = openGitObjectStore(workspaceRoot, pinnedRef);
      const pinnedManifest = readManifestFromStore(pinnedStore);
      return { mode: "git-ref", store: pinnedStore, manifest: pinnedManifest, sourceRef: pinnedRef };
    } catch (error) {
      if (!(error instanceof VaultReadError)) throw error;
      // On a fallback ref (e.g. `master`) the manifest's default `refs/heads/main` pin is expected
      // to be unresolvable; keep the fallback snapshot. Any other failure — and a broken pin while
      // `refs/heads/main` exists — stays loud.
      const isExpectedDefaultPin =
        resolvedViaFallback &&
        error.code === "UNRESOLVABLE_REF" &&
        pinnedRef === DEFAULT_CANONICAL_REF;
      if (!isExpectedDefaultPin) {
        throw error;
      }
    }
  }

  return {
    mode: "git-ref",
    store: bootstrap.store,
    manifest: bootstrap.manifest,
    sourceRef: bootstrap.store.requestedRef,
  };
}

// ---------------------------------------------------------------------------
// Provider + module-level wrappers
// ---------------------------------------------------------------------------

/**
 * Canonical `VaultReadProvider` implementation (`D001`).
 *
 * Stateless: every call derives its manifest, nodes, and diagnostics locally, so a
 * single shared instance is safe for concurrent reads from any caller.
 */
export class GitRefVaultReadProvider implements VaultReadProvider {
  readSnapshot(options: GitTreeReadOptions): VaultSnapshot {
    const workspaceRoot = path.resolve(options.workspaceRoot);
    const mode = options.mode ?? "git-ref";
    return mode === "worktree"
      ? this.readWorktreeSnapshot(workspaceRoot, options)
      : this.readGitRefSnapshot(workspaceRoot, options);
  }

  verifyGraph(options: GitTreeReadOptions): GraphVerificationReport {
    const startedAt = performance.now();
    try {
      return verifySnapshotGraph(this.readSnapshot(options));
    } catch (error) {
      if (!(error instanceof VaultReadError)) {
        // Programming errors and unexpected I/O failures must never masquerade as a
        // clean `ok:false` verification report.
        throw error;
      }
      return buildFailedReport(error, options, startedAt);
    }
  }

  private readGitRefSnapshot(workspaceRoot: string, options: GitTreeReadOptions): VaultSnapshot {
    const resolved = resolveGitRefSource(workspaceRoot, options);
    if (resolved.mode === "worktree") {
      // No commit is resolvable (e.g. a freshly `git init`ed 0-commit vault): the working tree is
      // the only canonical source, so read it directly instead of failing the read.
      return this.readWorktreeSnapshot(workspaceRoot, options);
    }

    const { store, manifest, sourceRef } = resolved;
    const commitSha = store.commitSha;
    const overlay =
      options.overlayDirtyPrimaryWorktree === true
        ? buildDirtyPrimaryOverlay(workspaceRoot, manifest)
        : undefined;
    const branchOverlay =
      options.overlayDirtyPrimaryWorktree === true && options.gitRef === undefined
        ? buildCommittedBranchOverlay(workspaceRoot, sourceRef, commitSha, manifest)
        : undefined;
    const boundary = resolveBoundaryPlan(manifest, options);
    const local = readGitLocalNodes(
      store,
      manifest,
      sourceRef,
      commitSha,
      localOriginStamp(manifest),
      overlay,
      branchOverlay,
    );
    const inherited = boundary.includeParent
      ? loadInheritedNodes(workspaceRoot, manifest, "git-ref", sourceRef)
      : EMPTY_INHERITED;
    const peers = boundary.includePeers
      ? loadPeerVaults(workspaceRoot, manifest, "git-ref", sourceRef)
      : EMPTY_PEERS;
    const merged = mergeVaultLayers(local.nodes, inherited.nodes, peers.nodes);

    return {
      manifest,
      workspaceRoot,
      sourceRef,
      commitSha,
      inheritedCommitSha: inherited.inheritedCommitSha,
      nodes: merged.nodes,
      diagnostics: [
        ...local.diagnostics,
        ...inherited.diagnostics,
        ...peers.diagnostics,
        ...merged.diagnostics,
      ],
      ...(overlay !== undefined ? { overlaidPaths: overlay.overlaidPaths } : {}),
      ...(peers.summaries.length > 0 ? { peerSnapshots: peers.summaries } : {}),
    };
  }

  /**
   * Canonical primary-vault resolver exposed on the provider (`D008`, `WOS-52`).
   *
   * Host runtimes (sidecar paths, capture targets, workspace discovery) resolve through this
   * hook so a linked `.worktrees/*` session never fragments `.wikiwiz/*.sqlite` or `wiki/` notes.
   */
  readonly resolveCanonicalVaultRoot: CanonicalVaultRootResolver = (
    candidateDir: string,
    options?: ResolveCanonicalVaultRootOptions,
  ): string | null => resolveCanonicalVaultRoot(candidateDir, options);

  private readWorktreeSnapshot(workspaceRoot: string, options: GitTreeReadOptions): VaultSnapshot {
    const manifest = readManifestFromWorktree(workspaceRoot);
    const boundary = resolveBoundaryPlan(manifest, options);
    const local = readWorktreeLocalNodes(workspaceRoot, manifest, localOriginStamp(manifest));
    const inherited = boundary.includeParent
      ? loadInheritedNodes(workspaceRoot, manifest, "worktree", WORKTREE_SOURCE_REF)
      : EMPTY_INHERITED;
    const peers = boundary.includePeers
      ? loadPeerVaults(workspaceRoot, manifest, "worktree", WORKTREE_SOURCE_REF)
      : EMPTY_PEERS;
    const merged = mergeVaultLayers(local.nodes, inherited.nodes, peers.nodes);

    return {
      manifest,
      workspaceRoot,
      sourceRef: WORKTREE_SOURCE_REF,
      commitSha: null,
      inheritedCommitSha: inherited.inheritedCommitSha,
      nodes: merged.nodes,
      diagnostics: [
        ...local.diagnostics,
        ...inherited.diagnostics,
        ...peers.diagnostics,
        ...merged.diagnostics,
      ],
      ...(peers.summaries.length > 0 ? { peerSnapshots: peers.summaries } : {}),
    };
  }
}

function failureDiagnosticCode(code: VaultReadErrorCode): NodeDiagnosticCode {
  switch (code) {
    case "INVALID_MANIFEST":
      return "INVALID_MANIFEST";
    case "MISSING_WIKI_DIR":
      return "MISSING_WIKI_DIR";
    case "MISSING_MANIFEST":
    default:
      // `NODE_DIAGNOSTIC_CODES` has no Git plumbing codes; manifest/graph load failure
      // is the closest honest structural category and the message names the real code.
      return "MISSING_MANIFEST";
  }
}

function buildFailedReport(
  error: VaultReadError,
  options: GitTreeReadOptions,
  startedAt: number,
): GraphVerificationReport {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const mode = options.mode ?? "git-ref";
  const diagnostics: readonly NodeDiagnostic[] =
    error.diagnostics.length > 0
      ? error.diagnostics
      : [
          {
            code: failureDiagnosticCode(error.code),
            severity: "error",
            message: `[${error.code}] ${error.message}`,
            ...(error.code === "INVALID_MANIFEST" || error.code === "MISSING_MANIFEST"
              ? { relativePath: MANIFEST_RELATIVE_PATH }
              : {}),
          },
        ];
  return {
    ok: false,
    workspaceId: error.workspaceId ?? path.basename(workspaceRoot),
    sourceRef: mode === "worktree" ? WORKTREE_SOURCE_REF : (options.gitRef ?? DEFAULT_CANONICAL_REF),
    commitSha: null,
    nodeCount: 0,
    inheritedNodeCount: 0,
    typedEdgeCount: 0,
    wikilinkCount: 0,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    diagnostics,
  };
}

const defaultVaultReadProvider: VaultReadProvider = new GitRefVaultReadProvider();

/** Creates a fresh stateless `VaultReadProvider` (default mode `"git-ref"`). */
export function createVaultReadProvider(): VaultReadProvider {
  return new GitRefVaultReadProvider();
}

/** Thin wrapper over the shared provider for `wikiwiz verify` / the Context Compiler. */
export function readVaultSnapshot(options: GitTreeReadOptions): VaultSnapshot {
  return defaultVaultReadProvider.readSnapshot(options);
}

/** Verifies the canonical graph at the requested ref via the shared provider. */
export function verifyVaultGraph(options: GitTreeReadOptions): GraphVerificationReport {
  return defaultVaultReadProvider.verifyGraph(options);
}
