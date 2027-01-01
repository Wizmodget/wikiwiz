/**
 * Host-plane Workspace Runtime (`WOS-5`).
 *
 * One `WorkspaceRuntime` owns the readable state of exactly one WikiWiz workspace root:
 *
 * 1. **Canonical snapshot**: a `VaultSnapshot` resolved either from Git (`mode: "git-ref"`,
 *    default `refs/heads/main` per `D001`) or from the live working tree (`mode: "worktree"`).
 * 2. **Derived index**: `.wikiwiz/index.sqlite`, rebuilt deterministically from that exact
 *    snapshot on every `prepare()` so `L0`/`L1` digests, typed edges, wikilinks, scopes, and the
 *    FTS5 mirror can never disagree with the snapshot a request is serving.
 * 3. **Operational stores**: `.wikiwiz/staging.sqlite` (proposal bus) and
 *    `.wikiwiz/telemetry.sqlite` (compile + review receipts).
 * 4. **Context compiler** bound to the prepared snapshot instead of re-deriving it, so a
 *    `context.compile` result and its pruner budget are computed from byte-identical state, and
 *    memoized across consecutive reads while `snapshotDigest` is unchanged (`D012`, `WOS-81` /
 *    `WOS-83`).
 *
 * **Read-mode split (`WOS-5` design decision, documented for review):**
 * - Model-facing tools (`context_compile`, `node_read`, `graph_impact`) resolve canonical
 *   `refs/heads/main` (`mode: "git-ref"`) exactly as `arch-dsh-plugin-contracts` §2.1 and
 *   `D001` require — agents must never read a drifted checkout.
 * - `/api/wikiwiz/rpc` resolves the live working tree (`mode: "worktree"`). WikiWeb is the
 *   human editing surface: `atlas.saveNode` / `proposals.review` write Markdown into the
 *   working tree without auto-committing, so the UI must immediately re-read that same tree.
 *   Committing remains the human's/agent's explicit Git action (`D003` "or Git Commit").
 *
 * **Unified primary vault (`D008`, `WOS-53`):** a runtime whose requested directory is itself a
 * vault root canonicalizes it through {@link resolveCanonicalWorkspaceRoot} before opening
 * sidecars, so an agent or subagent running inside `.worktrees/wos-*` shares the primary vault's
 * `.wikiwiz/{index,staging,telemetry}.sqlite` and writes captured notes into the primary vault.
 * `HOST_TOOL_READ_MODE` runtimes additionally set `overlayDirtyPrimaryWorktree: true` so WYSIWYG
 * saves and captures are readable before `git commit`.
 */

import fs from "node:fs";
import path from "node:path";

import { createContextCompiler } from "@wikiwiz/core/compiler/compiler.js";
import { createVaultReadProvider } from "@wikiwiz/core/git/vault-reader.js";
import { openIndexStore } from "@wikiwiz/core/storage/index-store.js";
import { openStagingStore } from "@wikiwiz/core/storage/staging-store.js";
import { openTelemetryStore } from "@wikiwiz/core/storage/telemetry-store.js";
import type {
  CanonicalVaultRootResolver,
  ContextCompileRequest,
  ContextCompiler,
  ContextPack,
  ContextVaultSource,
  GitTreeReadOptions,
  IndexRebuildSummary,
  IndexStore,
  StagingStore,
  TelemetryStore,
  VaultReadMode,
  VaultReadProvider,
  VaultSnapshot,
  WorkspaceManifest,
} from "@wikiwiz/core";

import type { WikiWizToolCallContext } from "./contracts.js";
import { badRequest, validationError } from "./errors.js";
import { resolveVaultLocation } from "./vault.js";
import type { ResolveStorageHomeOptions } from "./vault.js";

/** Default read mode for the owner-facing RPC surface (live working tree). */
export const HOST_RPC_READ_MODE: VaultReadMode = "worktree";

/** Default read mode for model-facing tools (`D001` canonical Git ref). */
export const HOST_TOOL_READ_MODE: VaultReadMode = "git-ref";

/** Ancestor-walk ceiling when searching upward for `.wikiwiz/config.yaml` (`D008`). */
const MAX_VAULT_ANCESTOR_DEPTH = 64 as const;

/**
 * Whether a read mode should overlay the canonical primary vault's dirty `wiki/` files (`D008`).
 *
 * `true` for the model-facing `HOST_TOOL_READ_MODE` (`"git-ref"`) so a WYSIWYG save, a `Certify
 * change`, or a captured `exploratory` note is visible to `node_read` / `wikiwiz_search` /
 * `wikiwiz_check` / `context_compile` before the human (or agent) commits. The owner-facing RPC
 * surface reads the working tree directly, so it needs no overlay.
 */
export function defaultOverlayDirtyPrimaryWorktree(mode: VaultReadMode): boolean {
  return mode === HOST_TOOL_READ_MODE;
}

/**
 * Reads the locked `D008` `resolveCanonicalVaultRoot` seam off any vault-reader-shaped object
 * (`VaultReadProvider.resolveCanonicalVaultRoot`, `WOS-51` / `WOS-52`).
 *
 * Returns `null` when the installed `@wikiwiz/core` predates the resolver, so every caller keeps
 * working (with the pre-`D008` per-worktree sidecar layout) instead of throwing.
 */
export function readCanonicalVaultRootResolver(
  source: unknown,
): CanonicalVaultRootResolver | null {
  if (typeof source !== "object" || source === null) {
    return null;
  }
  const candidate = (source as { readonly resolveCanonicalVaultRoot?: unknown })
    .resolveCanonicalVaultRoot;
  if (typeof candidate !== "function") {
    return null;
  }
  return (candidate as CanonicalVaultRootResolver).bind(source);
}

/** Lazily-built process-wide canonical reader used only for its `D008` root resolver. */
let canonicalFallbackProvider: VaultReadProvider | null | undefined;

function defaultCanonicalVaultRootResolver(): CanonicalVaultRootResolver | null {
  if (canonicalFallbackProvider === undefined) {
    try {
      canonicalFallbackProvider = createVaultReadProvider();
    } catch {
      canonicalFallbackProvider = null;
    }
  }
  return canonicalFallbackProvider === null
    ? null
    : readCanonicalVaultRootResolver(canonicalFallbackProvider);
}

/** Whether two paths point at the same directory on disk (`realpath`, string fallback). */
function samePhysicalDirectory(left: string, right: string): boolean {
  if (left === right) {
    return true;
  }
  try {
    return fs.realpathSync(left) === fs.realpathSync(right);
  } catch {
    return path.resolve(left) === path.resolve(right);
  }
}

/** Whether `directory` is an initialized WikiWiz vault root (cheap `existsSync`, never throws). */
function hasVaultManifest(directory: string): boolean {
  try {
    return fs.existsSync(path.join(directory, ".wikiwiz", "config.yaml"));
  } catch {
    return false;
  }
}

/**
 * Climbs from `startPath` to the nearest ancestor carrying `.wikiwiz/config.yaml` (`D008` step 1).
 * Returns the resolved directory (never `realpath`-normalized) or `null` when none is found.
 */
export function findNearestVaultRoot(
  startPath: string,
  maxAncestorDepth?: number,
): string | null {
  if (typeof startPath !== "string" || startPath.trim().length === 0) {
    return null;
  }
  let current: string;
  try {
    current = path.resolve(startPath.trim());
  } catch {
    return null;
  }
  const depthLimit =
    typeof maxAncestorDepth === "number" && Number.isFinite(maxAncestorDepth)
      ? Math.max(1, Math.trunc(maxAncestorDepth))
      : MAX_VAULT_ANCESTOR_DEPTH;
  for (let depth = 0; depth < depthLimit; depth += 1) {
    if (hasVaultManifest(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

export interface ResolveCanonicalWorkspaceRootOptions {
  /**
   * Locked `D008` resolver override (tests, or a caller holding a specific vault provider).
   * Defaults to the installed `@wikiwiz/core` provider's `resolveCanonicalVaultRoot` when present.
   */
  readonly resolveCanonicalVaultRoot?: CanonicalVaultRootResolver;
  /** Ancestor-walk ceiling forwarded to the resolver / local climb (defaults to `64`). */
  readonly maxAncestorDepth?: number;
  /** Optional `$WIKIWIZ_HOME` override for resolving `managed-separate` bindings (`D018`). */
  readonly homeDir?: string;
  /** Optional `registry.json` path override for resolving `managed-separate` bindings (`D018`). */
  readonly registryPath?: string;
}

/**
 * Resolves an explicit `managed-separate` vault binding for `candidateDir` (`D018`).
 *
 * Only matches when `$WIKIWIZ_HOME/storage-bindings.json` explicitly binds `candidateDir`'s
 * canonical project root (`--git-common-dir` for Git repos & linked worktrees, exact folder for
 * non-Git folders) to a `managed-separate` vault whose `.wikiwiz/config.yaml` exists. Never climbs
 * to an unrelated ancestor in-repo vault (`host-runtime-must-not-climb-to-an-ancestor-vault-for`).
 */
function resolveManagedSeparateVaultRoot(
  candidateDir: string,
  options: ResolveCanonicalWorkspaceRootOptions = {},
): string | null {
  try {
    const storageHomeOptions: ResolveStorageHomeOptions = {
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      ...(options.registryPath !== undefined ? { registryPath: options.registryPath } : {}),
    };
    const location = resolveVaultLocation(candidateDir, storageHomeOptions);
    if (location.mode === "managed-separate" && hasVaultManifest(location.vaultRoot)) {
      return path.resolve(location.vaultRoot);
    }
  } catch {
    // A corrupt bindings file or git error must never break turn-1 context or distillation.
  }
  return null;
}

/**
 * Resolves the **canonical primary vault root** for a candidate directory (`D008`, `D018`,
 * `WOS-52` / `WOS-53` / `WOS-222`).
 *
 * 1. When a `resolveCanonicalVaultRoot` resolver is available, it owns in-repo vault resolution:
 *    an agent or subagent whose `workingDirectory` sits inside `.worktrees/wos-*` resolves to the
 *    primary checkout, so `.wikiwiz/{index,staging,telemetry}.sqlite` and captured `exploratory`
 *    notes never fragment across worktrees.
 * 2. When no in-repo vault matches, checks explicit `managed-separate` bindings in
 *    `$WIKIWIZ_HOME/storage-bindings.json` (`D018`) for the candidate's canonical project root
 *    (`--git-common-dir` for Git repos & linked worktrees, or exact bound folder for non-Git
 *    folders), verifying `.wikiwiz/config.yaml` exists at the paired `managedVaultPath`.
 * 3. Without a resolver (older `@wikiwiz/core`), falls back to the local ancestor climb, then
 *    explicit `managed-separate` bindings.
 * 4. Blank / unreadable input returns `null`.
 */
export function resolveCanonicalWorkspaceRoot(
  candidateDir: string | undefined,
  options: ResolveCanonicalWorkspaceRootOptions = {},
): string | null {
  const raw = typeof candidateDir === "string" ? candidateDir.trim() : "";
  if (raw.length === 0) {
    return null;
  }
  let absolute: string;
  try {
    absolute = path.resolve(raw);
  } catch {
    return null;
  }

  const resolver = options.resolveCanonicalVaultRoot ?? defaultCanonicalVaultRootResolver();
  if (resolver !== null) {
    try {
      const resolved = resolver(
        absolute,
        options.maxAncestorDepth !== undefined
          ? { maxAncestorDepth: options.maxAncestorDepth }
          : undefined,
      );
      if (typeof resolved === "string" && resolved.trim().length > 0) {
        return path.resolve(resolved.trim());
      }
      return resolveManagedSeparateVaultRoot(absolute, options);
    } catch {
      // A hostile resolver must degrade to the local climb, never break the turn.
    }
  }

  return (
    findNearestVaultRoot(absolute, options.maxAncestorDepth) ??
    resolveManagedSeparateVaultRoot(absolute, options)
  );
}

/**
 * The vault-reader surface the runtime needs: a snapshot reader plus the optional locked `D008`
 * `resolveCanonicalVaultRoot` seam that the canonical `GitRefVaultReadProvider` exposes.
 */
export type HostVaultSource = ContextVaultSource &
  Partial<Pick<VaultReadProvider, "resolveCanonicalVaultRoot">>;

export interface WorkspaceRuntimeOptions {
  /**
   * Absolute vault root (`.wikiwiz/config.yaml`). When it is a linked `.worktrees/*` checkout it
   * is canonicalized to the primary vault root via `D008`; a non-vault directory is used verbatim.
   */
  readonly workspacePath: string;
  /** Snapshot source. Defaults to `"worktree"`; tools pass `"git-ref"`. */
  readonly mode?: VaultReadMode;
  /** Merge inherited federated `org-root` vaults (defaults to the vault reader's `true`). */
  readonly includeInherited?: boolean;
  /** Injectable vault reader (tests and offline fixtures). Defaults to the canonical reader. */
  readonly vaultSource?: HostVaultSource;
  /**
   * Optional canonical primary-vault resolver (`D008`). Defaults to the vault source's
   * `resolveCanonicalVaultRoot` when it exposes one (`WOS-52`).
   */
  readonly resolveCanonicalVaultRoot?: CanonicalVaultRootResolver;
  /**
   * Dirty-aware primary-vault `wiki/` overlay (`D008`). Defaults to
   * `defaultOverlayDirtyPrimaryWorktree(mode)` (i.e. `true` for `HOST_TOOL_READ_MODE`).
   */
  readonly overlayDirtyPrimaryWorktree?: boolean;
  /** Optional deterministic query-embedding hook enabling Stage 4 cosine fusion. */
  readonly embedQuery?: (queryText: string) => Float32Array | readonly number[] | null;
  /** Optional `$WIKIWIZ_HOME` override for resolving `managed-separate` bindings. */
  readonly homeDir?: string;
  /** Optional `registry.json` path override for resolving `managed-separate` bindings. */
  readonly registryPath?: string;
}

/** Snapshot + stores prepared for one request, guaranteed mutually consistent. */
export interface PreparedWorkspace {
  readonly snapshot: VaultSnapshot;
  readonly indexSummary: IndexRebuildSummary;
  readonly indexStore: IndexStore;
  readonly stagingStore: StagingStore;
  readonly telemetryStore: TelemetryStore;
}

export interface PreparedCompile {
  readonly pack: ContextPack;
  readonly indexSummary: IndexRebuildSummary;
}

export interface WorkspaceRuntime {
  /** Absolute canonical primary vault root (`.wikiwiz/*.sqlite` sidecars live here). */
  readonly workspacePath: string;
  /** The directory the caller asked for, before `D008` canonical resolution. */
  readonly requestedWorkspacePath: string;
  /** Snapshot mode this runtime serves. */
  readonly mode: VaultReadMode;
  /** Whether canonical reads overlay the primary checkout's dirty `wiki/` files (`D008`). */
  readonly overlayDirtyPrimaryWorktree: boolean;
  /** Reads a fresh snapshot from Git or the working tree. */
  readSnapshot(): VaultSnapshot;
  /** Reads a snapshot and rebuilds the derived index from that exact snapshot. */
  prepare(signal?: AbortSignal): PreparedWorkspace;
  /** Runs the deterministic `context.compile` against the freshly prepared snapshot. */
  compile(request: ContextCompileRequest, signal?: AbortSignal): PreparedCompile;
  /** Idempotently closes every open sidecar connection. */
  close(): void;
}

interface StoreBundle {
  readonly indexStore: IndexStore;
  readonly stagingStore: StagingStore;
  readonly telemetryStore: TelemetryStore;
}

interface SidecarPaths {
  readonly index: string;
  readonly staging: string;
  readonly telemetry: string;
}

/** Throws the caller's abort reason (or a canonical `AbortError`) when cancelled. */
export function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted !== true) {
    return;
  }
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    throw reason;
  }
  throw new DOMException("The WikiWiz request was aborted by the caller.", "AbortError");
}

function trimmed(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Resolves the workspace a model-facing tool operates on.
 *
 * Precedence: explicit `workspace_path` override, then the harness-supplied
 * `context.workspacePath`. A harness owns its own session-directory semantics and resolves the
 * calling agent's working directory *before* dispatching the call, so this runtime never reaches
 * into a host context object and never guesses at undocumented host internals.
 */
export function resolveToolWorkspacePath(
  context: WikiWizToolCallContext,
  override: string | undefined,
): string {
  assertNotAborted(context.signal);
  const overridePath = trimmed(override);
  if (overridePath.length > 0) {
    return path.resolve(overridePath);
  }
  const contextPath = trimmed(context.workspacePath);
  if (contextPath.length > 0) {
    return path.resolve(contextPath);
  }
  throw badRequest(
    "WikiWiz tool requires a workspace: set an explicit `workspace_path` or run inside a session that supplies a workspace directory.",
  );
}

/** Resolves the workspace for one `/api/wikiwiz/rpc` call (`params.workspacePath` or fallback). */
export function resolveRpcWorkspacePath(
  override: string | undefined,
  fallbackWorkspacePath: string,
): string {
  const overridePath = trimmed(override);
  if (overridePath.length > 0) {
    return path.resolve(overridePath);
  }
  const fallback = trimmed(fallbackWorkspacePath);
  if (fallback.length === 0) {
    throw badRequest("WikiWiz RPC requires a workspace path; no Host default workspace is configured.");
  }
  return path.resolve(fallback);
}

/** Resolves the locked manifest sidecar paths and refuses paths escaping the workspace root. */
function resolveSidecarPaths(workspacePath: string, manifest: WorkspaceManifest): SidecarPaths {
  const resolveInside = (relative: string, label: string): string => {
    if (typeof relative !== "string" || relative.trim().length === 0) {
      throw validationError(`Workspace manifest \`${label}\` is empty.`);
    }
    const absolute = path.resolve(workspacePath, relative);
    const relativeToRoot = path.relative(workspacePath, absolute);
    if (
      relativeToRoot.length === 0 ||
      relativeToRoot.startsWith("..") ||
      path.isAbsolute(relativeToRoot)
    ) {
      throw validationError(
        `Workspace manifest \`${label}\` (${relative}) resolves outside the workspace root.`,
        { workspacePath, resolved: absolute },
      );
    }
    return absolute;
  };

  return {
    index: resolveInside(manifest.storage.derivedIndex, "storage.derived_index"),
    staging: resolveInside(manifest.storage.stagingStore, "storage.staging_store"),
    telemetry: resolveInside(manifest.storage.telemetryStore, "storage.telemetry_store"),
  };
}

function openStoreBundle(paths: SidecarPaths): StoreBundle {
  const indexStore = openIndexStore(paths.index);
  let stagingStore: StagingStore | undefined;
  let telemetryStore: TelemetryStore | undefined;
  try {
    stagingStore = openStagingStore(paths.staging);
    telemetryStore = openTelemetryStore(paths.telemetry);
  } catch (error) {
    stagingStore?.close();
    indexStore.close();
    throw error;
  }
  return { indexStore, stagingStore, telemetryStore };
}

class HostWorkspaceRuntime implements WorkspaceRuntime {
  readonly workspacePath: string;
  readonly requestedWorkspacePath: string;
  readonly mode: VaultReadMode;
  readonly overlayDirtyPrimaryWorktree: boolean;
  readonly #includeInherited: boolean;
  readonly #vaultSource: HostVaultSource;
  readonly #embedQuery: WorkspaceRuntimeOptions["embedQuery"];
  #stores: StoreBundle | null = null;
  #closed = false;
  /**
   * Memoized {@link ContextCompiler} bound to the last prepared snapshot digest (`D012`, `WOS-83`).
   *
   * `computeVaultSnapshotDigest` hashes the manifest plus every node's `contentSha256`, origin kind,
   * relative path and owning workspace, and `SqlIndexStore.rebuildFromSnapshot` already skips its
   * `DELETE`/`INSERT` + FTS5 rebuild when that digest is unchanged (`WOS-81`). The same guarantee
   * makes the *compiled* compiler reusable: an unchanged digest means identical `L2` bodies,
   * scopes, links, and type/scope graphs, so re-deriving the compiler's internal caches on every
   * `context.compile` in a burst of reads is pure waste.
   */
  #compiler: { readonly snapshotDigest: string; readonly compiler: ContextCompiler } | null = null;

  constructor(options: WorkspaceRuntimeOptions) {
    this.requestedWorkspacePath = path.resolve(options.workspacePath);
    this.mode = options.mode ?? HOST_RPC_READ_MODE;
    this.#vaultSource = options.vaultSource ?? createVaultReadProvider();
    this.#includeInherited = options.includeInherited ?? true;
    this.#embedQuery = options.embedQuery;
    // `D008`: one primary vault across `.worktrees/*`. Every Host seam (tools, RPC, distiller,
    // tripwire catalog) reaches `.wikiwiz/*.sqlite` and captured notes through this one root.
    //
    // Only a directory that IS a vault root is canonicalized: the runtime owns one workspace it
    // was handed, it does not *discover* a vault above an arbitrary directory. Discovery stays in
    // `resolveAutoContextWorkspaceRoot` / the distiller, so a caller that points the RPC fallback
    // at a non-vault directory still gets the honest `MISSING_MANIFEST` diagnostic instead of a
    // silently upgraded ancestor vault.
    this.workspacePath = this.#canonicalVaultRoot(options);
    this.overlayDirtyPrimaryWorktree =
      options.overlayDirtyPrimaryWorktree ?? defaultOverlayDirtyPrimaryWorktree(this.mode);
  }

  /**
   * Resolves the vault root this runtime serves: the requested path when it is already the
   * canonical vault, or the primary checkout when the requested path is a linked
   * `.worktrees/*` checkout of the same workspace (`D008`).
   *
   * Keeping the caller's exact path when nothing has to move preserves the pre-`D008` spelling of
   * `workspacePath` (no gratuitous `realpath` normalization of `/var` -> `/private/var`) while
   * still unifying real worktrees.
   */
  #canonicalVaultRoot(options: WorkspaceRuntimeOptions): string {
    const requested = this.requestedWorkspacePath;
    if (!hasVaultManifest(requested)) {
      const storageHomeOptions: ResolveStorageHomeOptions = {
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
        ...(options.registryPath !== undefined ? { registryPath: options.registryPath } : {}),
      };
      const location = resolveVaultLocation(requested, storageHomeOptions);
      if (location.mode === "managed-separate" && hasVaultManifest(location.vaultRoot)) {
        return samePhysicalDirectory(location.vaultRoot, requested)
          ? requested
          : location.vaultRoot;
      }
      return requested;
    }
    const resolved = resolveCanonicalWorkspaceRoot(requested, {
      resolveCanonicalVaultRoot:
        options.resolveCanonicalVaultRoot ??
        readCanonicalVaultRootResolver(this.#vaultSource) ??
        undefined,
    });
    if (resolved === null || samePhysicalDirectory(resolved, requested)) {
      return requested;
    }
    return resolved;
  }

  readSnapshot(): VaultSnapshot {
    if (this.#closed) {
      throw new Error("WikiWiz runtime is closed");
    }
    const readOptions: GitTreeReadOptions = {
      workspaceRoot: this.workspacePath,
      mode: this.mode,
      includeInherited: this.#includeInherited,
      overlayDirtyPrimaryWorktree: this.overlayDirtyPrimaryWorktree,
    };
    return this.#vaultSource.readSnapshot(readOptions);
  }

  prepare(signal?: AbortSignal): PreparedWorkspace {
    assertNotAborted(signal);
    const snapshot = this.readSnapshot();
    assertNotAborted(signal);
    const stores = this.#ensureStores(snapshot.manifest);
    // `SqlIndexStore` compares `index_meta.snapshot_digest` (+ node count) and returns
    // `skippedUnchanged: true` without any `DELETE`/`INSERT` or FTS5 rebuild when nothing changed
    // (`WOS-81`); the digest it returns is what {@link compile} memoizes on.
    const indexSummary = stores.indexStore.rebuildFromSnapshot(snapshot);
    assertNotAborted(signal);
    return {
      snapshot,
      indexSummary,
      indexStore: stores.indexStore,
      stagingStore: stores.stagingStore,
      telemetryStore: stores.telemetryStore,
    };
  }

  compile(request: ContextCompileRequest, signal?: AbortSignal): PreparedCompile {
    const prepared = this.prepare(signal);
    const snapshotDigest = prepared.indexSummary.snapshotDigest;
    const memoized = this.#compiler;
    let compiler: ContextCompiler;
    if (
      memoized !== null &&
      snapshotDigest !== undefined &&
      memoized.snapshotDigest === snapshotDigest
    ) {
      // Digest is a content hash of the whole snapshot, so the pinned `vaultSource` of the memoized
      // compiler is byte-equivalent to the one just prepared.
      compiler = memoized.compiler;
    } else {
      compiler = createContextCompiler({
        workspaceRoot: this.workspacePath,
        // Pin the compiler to the prepared snapshot: digest/FTS state and rendered `L2` bodies
        // must come from the exact same read as the index rebuild above.
        vaultSource: { readSnapshot: () => prepared.snapshot },
        includeInherited: this.#includeInherited,
        telemetryStore: prepared.telemetryStore,
        indexStore: prepared.indexStore,
        ...(this.#embedQuery !== undefined ? { embedQuery: this.#embedQuery } : {}),
      });
      this.#compiler =
        snapshotDigest !== undefined ? { snapshotDigest, compiler } : null;
    }
    return { pack: compiler.compile(request), indexSummary: prepared.indexSummary };
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#compiler = null;
    const stores = this.#stores;
    this.#stores = null;
    if (stores === null) {
      return;
    }
    // Reverse acquisition order; every store's `close()` is idempotent.
    try {
      stores.telemetryStore.close();
    } finally {
      try {
        stores.stagingStore.close();
      } finally {
        stores.indexStore.close();
      }
    }
  }

  #ensureStores(manifest: WorkspaceManifest): StoreBundle {
    if (this.#stores !== null) {
      return this.#stores;
    }
    const paths = resolveSidecarPaths(this.workspacePath, manifest);
    this.#stores = openStoreBundle(paths);
    return this.#stores;
  }
}

/** Opens a workspace runtime (see {@link WorkspaceRuntimeOptions} for mode semantics). */
export function openWorkspaceRuntime(options: WorkspaceRuntimeOptions): WorkspaceRuntime {
  return new HostWorkspaceRuntime(options);
}

/**
 * Best-effort caller identity for telemetry rows (`callerId`) and staged-proposal provenance.
 *
 * Precedence: an explicit `producerId`, then the harness session identifier, then the harness name
 * (`D013` host-neutral: no host object is introspected). Deterministic and never throws.
 */
export function describeCaller(context: WikiWizToolCallContext): string | null {
  const producerId = trimmed(context.producerId);
  if (producerId.length > 0) {
    return producerId;
  }
  const sessionId = trimmed(context.sessionId);
  if (sessionId.length > 0) {
    return `session:${sessionId}`;
  }
  const harness = trimmed(context.harness);
  if (harness.length > 0) {
    return `harness:${harness}`;
  }
  return null;
}
