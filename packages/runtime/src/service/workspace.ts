/**
 * `workspace.status` & `workspace.configureBoundary` Host handlers (`WOS-5`, `WOS-83`).
 *
 * `workspace.status` reports the active scope mode, the current workspace summary, and every
 * readable federated workspace (local product workspace + inherited `org-root` parent when present),
 * plus the `D012` Life-Silo surface: `activeSiloId`, every known `silos` row, the `collections`
 * inside the active Silo, and each summary's `boundaryMode` / `peerPaths` / `peerNodeCount`.
 *
 * **Silo isolation (`D012`).** Sibling workspaces discovered through the optional harness
 * discovery seed are filtered strictly to `activeSiloId`, so unrelated life silos (*Work* vs.
 * *Personal* vs. *School*) never leak into the workspace switcher or into federated search. The
 * workspace currently being viewed is always present (it is the thing being reported), and its own
 * `siloId` is always its *real* Silo, never the selector value.
 *
 * `workspace.configureBoundary` (below) is the zero-YAML counterpart: it validates the requested
 * paths, optionally scaffolds a missing Organization / Profile parent vault, rewrites
 * `.wikiwiz/config.yaml` through `serializeWorkspaceManifest(...)` (`WOS-80`), updates
 * `$WIKIWIZ_HOME/registry.json` atomically, refreshes the cached `WorkspaceRuntime`, and returns the
 * recomputed status so the shell repaints without a second round trip.
 *
 * Counters are scoped to the workspace being summarized:
 * - `nodeCount` counts local nodes only (`provenance.inherited === false`), `inheritedNodeCount`
 *   reports the merged parent-vault nodes, and `peerNodeCount` reports opt-in 1-hop peer nodes.
 *   The three are additive and non-overlapping, mirroring the WikiWeb header pills.
 * - `pendingProposalCount` / `unresolvedMissCount` are operational counters read from this
 *   workspace's `.wikiwiz/staging.sqlite` / `.wikiwiz/telemetry.sqlite` sidecars.
 * - Parent (`inheritsFrom`) summaries are read graph-only via `readVaultSnapshot(...,
 *   includeInherited: false)`: opening another vault's SQLite sidecars would create files inside
 *   a workspace this request does not own, so its operational counters report `0` honestly.
 *
 * `D011` (`WOS-74`) adds the calm brownfield case: a directory with no `.wikiwiz/config.yaml` of its
 * own is reported as `initialized: false` with a synthetic `0`-node {@link WorkspaceSummary}. The
 * handler must never throw `VAULT_NOT_FOUND` there and must never open a sidecar, so a plain folder
 * can be inspected (and onboarded) without first writing anything into it.
 * `D008`: the runtime already canonicalizes a linked `.worktrees/*` checkout onto the primary vault,
 * and this check deliberately tests *exactly* the runtime's root — never an ancestor (`WOS-53`).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  WORKSPACE_BOUNDARY_MODES,
  parseWorkspaceManifest,
  readVaultSnapshot,
  serializeWorkspaceManifest,
} from "@wikiwiz/core";
import type {
  ApprovalSettingsConfig,
  NodeOriginKind,
  VaultSnapshot,
  WikiNode,
  WorkspaceBoundaryMode,
  WorkspaceConnectionEdge,
  WorkspaceManifest,
  WorkspaceStorageConfig,
} from "@wikiwiz/core";

import { createUninitializedWorkspaceSummary, WIKIWEB_SCOPE_MODES } from "../contracts.js";
import {
  commitWikiChanges,
  readUncommittedWikiFiles,
  WikiCommitError,
} from "../git-sync.js";
import type {
  DiscoveredOpenFolder,
  DiscoveredOpenFolderSource,
  WikiWebScopeMode,
  WikiWizCollectionSummary,
  WikiWizSiloSummary,
  WorkspaceCommitWikiParams,
  WorkspaceCommitWikiResult,
  WorkspaceConfigureBoundaryParams,
  WorkspaceConfigureBoundaryResult,
  WorkspaceDiscoverOpenFoldersParams,
  WorkspaceDiscoverOpenFoldersResult,
  WorkspacePickFolderParams,
  WorkspacePickFolderResult,
  WorkspaceSetConnectionEdgeParams,
  WorkspaceSetConnectionEdgeResult,
  WorkspaceStatusParams,
  WorkspaceStatusResult,
  WorkspaceSummary,
} from "../contracts.js";
import { conflict, internalError, notFound, validationError } from "../errors.js";
import {
  deriveOnboardingProjectName,
  hasExistingProjectFiles,
  hasOnboardingWorkspaceManifest,
  isExistingUninitializedWorkspaceDir,
  isOnboardingGitRepository,
} from "../onboarding.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import {
  hasWikiWizManifest,
  readStorageBindings,
  resolveCanonicalProjectRoot,
  resolveStorageHomeDir,
  resolveVaultLocation,
} from "../vault.js";
import type { StorageBindingRecord } from "../vault.js";
import {
  DEFAULT_SILO_ID,
  DEFAULT_SILO_NAME,
  WORKSPACE_MANIFEST_RELATIVE_PATH,
  findRegisteredWorkspace,
  findRegisteredWorkspaceById,
  isSameWorkspaceRoot,
  listCollectionSummaries,
  listSiloSummaries,
  normalizeWorkspaceKey,
  readWorkspaceManifestIdentity,
  readWorkspaceRegistry,
  resolveActiveSiloId,
  resolveManifestBoundaryMode,
  resolveWikiWizHomeDir,
  upsertRegistryCollection,
  upsertRegistrySilo,
  upsertRegistryWorkspace,
  writeWorkspaceRegistry,
} from "../workspace-registry.js";
import type {
  WorkspaceRegistry,
  WorkspaceRegistryReadResult,
  WorkspaceRegistryWorkspace,
} from "../workspace-registry.js";

/** Default WikiWeb scope switcher mode (`unified-wizos` = local nodes + inherited org-root). */
const DEFAULT_SCOPE_MODE: WikiWebScopeMode = "unified-wizos";

/** Locked manifest schema version used when scaffolding a brand-new parent vault. */
const NEW_VAULT_MANIFEST_SCHEMA_VERSION = "0.1.0" as const;

const SCOPE_MODE_SET: ReadonlySet<string> = new Set(WIKIWEB_SCOPE_MODES);

const BOUNDARY_MODE_SET: ReadonlySet<string> = new Set(WORKSPACE_BOUNDARY_MODES);

interface OperationalCounts {
  readonly pendingProposalCount: number;
  readonly unresolvedMissCount: number;
}

const NO_OPERATIONAL_COUNTS: OperationalCounts = {
  pendingProposalCount: 0,
  unresolvedMissCount: 0,
};

/**
 * Injectable `D012` surfaces for {@link workspaceStatus}.
 *
 * `registryPath` exists so offline tests (and a custom `$WIKIWIZ_HOME`) never touch the developer's
 * real `~/.wikiwiz/registry.json`. `dshSiloHint` is *data*, never an environment read: the harness
 * resolves its own home-directory convention and passes the result in, so this module behaves
 * identically with or without a host installation.
 */
export interface WorkspaceStatusOptions {
  readonly registryPath?: string;
  readonly dshSiloHint?: string | null;
}

/** Resolved `D012` membership context shared by every summary in one response. */
interface BoundaryContext {
  readonly registryPath: string;
  readonly registry: WorkspaceRegistry;
  readonly corruptRegistry: boolean;
  readonly dshSiloHint: string | null;
  readonly storageBindings: readonly StorageBindingRecord[];
}

/** Validates the optional scope-mode parameter against the locked `WIKIWEB_SCOPE_MODES`. */
function resolveScopeMode(value: WikiWebScopeMode | undefined): WikiWebScopeMode {
  if (value === undefined) {
    return DEFAULT_SCOPE_MODE;
  }
  if (!SCOPE_MODE_SET.has(value as string)) {
    throw validationError(
      `workspace.status \`scopeMode\` must be one of ${WIKIWEB_SCOPE_MODES.join(", ")}.`,
      { scopeMode: value },
    );
  }
  return value;
}

/** Reads one exact `COUNT(*)` from a disposable sidecar (read-only inspection query). */
function readCount(database: DatabaseSync, sql: string): number {
  const row = database.prepare(sql).get() as { readonly count?: unknown } | undefined;
  const value = row?.count;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function trimmedInheritsFromManifest(manifest: WorkspaceManifest): string | undefined {
  const raw = manifest.workspace.inheritsFrom;
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function trimmedInheritsFrom(snapshot: VaultSnapshot): string | undefined {
  return trimmedInheritsFromManifest(snapshot.manifest);
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Expands one manifest path reference (`~`, `~/...`, absolute, or workspace-relative) to an absolute
 * path. Purely lexical: a non-existent path still resolves so `configureBoundary` can scaffold it.
 */
export function resolveVaultPathReference(workspacePath: string, reference: string): string {
  const raw = reference.trim();
  if (raw === "~") {
    return path.resolve(os.homedir());
  }
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.resolve(os.homedir(), raw.slice(2));
  }
  if (path.isAbsolute(raw)) {
    return path.resolve(raw);
  }
  return path.resolve(workspacePath, raw);
}

/** Resolves the `D012` membership context once per `workspace.status` / `configureBoundary` call. */
function resolveBoundaryContext(options: WorkspaceStatusOptions | undefined): BoundaryContext {
  const read: WorkspaceRegistryReadResult = readWorkspaceRegistry(options?.registryPath);
  let storageBindings: readonly StorageBindingRecord[] = [];
  try {
    storageBindings = readStorageBindings({ registryPath: read.registryPath }).document.bindings;
  } catch {
    storageBindings = [];
  }
  return {
    registryPath: read.registryPath,
    registry: read.registry,
    corruptRegistry: read.corrupt,
    dshSiloHint: options?.dshSiloHint?.trim() ?? null,
    storageBindings,
  };
}

/**
 * Reads a node's effective origin kind. Mirrors `@wikiwiz/core`'s `resolveNodeOriginKind` without
 * importing it twice: peers are the only non-`inherited` multi-workspace origin.
 */
function resolveNodeOriginKindForSummary(node: WikiNode): NodeOriginKind {
  const declared: unknown = node.provenance.originKind;
  if (declared === "peer-workspace" || declared === "inherited-parent" || declared === "local") {
    return declared;
  }
  return node.provenance.inherited ? "inherited-parent" : "local";
}

/** Every `D012` membership field for one summary, resolved against the registry. */
interface SummaryBoundary {
  readonly boundaryMode: WorkspaceBoundaryMode;
  readonly siloId: string;
  readonly collectionId?: string;
  readonly collectionName?: string;
  readonly peerPaths?: readonly string[];
  readonly peerNodeCount: number;
}

function resolveSummaryBoundaryFromManifest(
  manifest: WorkspaceManifest,
  workspacePath: string,
  context: BoundaryContext,
  peerNodeCount: number,
): SummaryBoundary {
  const boundaryMode = resolveManifestBoundaryMode(manifest);
  const registered = findRegisteredWorkspace(context.registry, workspacePath);
  const siloId = resolveActiveSiloId({
    ...(trimmedString(manifest.workspace.siloId) !== undefined
      ? { explicitSiloId: manifest.workspace.siloId }
      : {}),
    ...(registered !== null ? { registrySiloId: registered.siloId } : {}),
    dshSiloHint: context.dshSiloHint,
  });
  const collectionId =
    trimmedString(manifest.workspace.collectionId) ?? registered?.collectionId;
  const collectionName =
    collectionId === undefined
      ? undefined
      : context.registry.collections.find(
          (collection) => collection.collectionId === collectionId,
        )?.name;

  // Peer paths/pill only apply in `"peers"` mode (`D012`: peers are opt-in and non-transitive).
  const configuredPeers = (manifest.workspace.peers ?? []).filter(
    (peer) => peer.trim().length > 0,
  );
  const peerPaths =
    boundaryMode === "peers"
      ? configuredPeers.map((peer) => resolveVaultPathReference(workspacePath, peer))
      : [];

  return {
    boundaryMode,
    siloId,
    ...(collectionId !== undefined ? { collectionId } : {}),
    ...(collectionName !== undefined ? { collectionName } : {}),
    ...(peerPaths.length > 0 ? { peerPaths } : {}),
    peerNodeCount,
  };
}

function resolveSummaryBoundary(
  snapshot: VaultSnapshot,
  workspacePath: string,
  context: BoundaryContext,
  peerNodeCount: number,
): SummaryBoundary {
  return resolveSummaryBoundaryFromManifest(snapshot.manifest, workspacePath, context, peerNodeCount);
}

function extractSummaryStorageConfig(manifest: WorkspaceManifest): WorkspaceStorageConfig | undefined {
  const { mode, inRepoHistoryMode, managedVaultPath, backup, pendingGitInitChoice } = manifest.storage;
  if (
    mode === undefined &&
    inRepoHistoryMode === undefined &&
    managedVaultPath === undefined &&
    backup === undefined &&
    pendingGitInitChoice === undefined
  ) {
    return undefined;
  }
  return {
    ...(mode !== undefined ? { mode } : {}),
    ...(inRepoHistoryMode !== undefined ? { inRepoHistoryMode } : {}),
    ...(managedVaultPath !== undefined ? { managedVaultPath } : {}),
    ...(backup !== undefined ? { backup } : {}),
    ...(pendingGitInitChoice !== undefined ? { pendingGitInitChoice } : {}),
  };
}

function resolvePeerReadsActiveBestEffort(
  activePath: string,
  activeId: string,
  peerPath: string,
): boolean {
  const peerIdentity = readWorkspaceManifestIdentity(peerPath);
  if (peerIdentity === null) {
    return false;
  }
  const explicitEdge = peerIdentity.manifest.connections?.find(
    (edge) =>
      edge.targetWorkspaceId === activeId ||
      (edge.targetWorkspacePath !== undefined &&
        isSameWorkspaceRoot(resolveVaultPathReference(peerPath, edge.targetWorkspacePath), activePath)),
  );
  if (explicitEdge !== undefined) {
    return explicitEdge.activeReadsPeer;
  }
  const boundaryMode = peerIdentity.boundaryMode;
  if (boundaryMode === "walled-garden") {
    return false;
  }
  if (
    peerIdentity.inheritsFrom !== undefined &&
    isSameWorkspaceRoot(resolveVaultPathReference(peerPath, peerIdentity.inheritsFrom), activePath)
  ) {
    return true;
  }
  if (boundaryMode === "peers") {
    return (peerIdentity.peers ?? []).some((peerRef) =>
      isSameWorkspaceRoot(resolveVaultPathReference(peerPath, peerRef), activePath),
    );
  }
  return false;
}

function isExistingDirectory(candidatePath: string): boolean {
  try {
    return fs.statSync(candidatePath).isDirectory();
  } catch {
    return false;
  }
}

function resolveSummaryConnections(
  manifest: WorkspaceManifest,
  workspacePath: string,
  boundaryMode: WorkspaceBoundaryMode,
  context: BoundaryContext,
): readonly WorkspaceConnectionEdge[] {
  const byId = new Map<string, WorkspaceConnectionEdge>();
  const seenPaths = new Set<string>();

  for (const edge of manifest.connections ?? []) {
    const resolvedPath =
      edge.targetWorkspacePath !== undefined
        ? normalizeWorkspaceKey(resolveVaultPathReference(workspacePath, edge.targetWorkspacePath))
        : findRegisteredWorkspaceById(context.registry, edge.targetWorkspaceId)?.workspacePath;
    const identity = resolvedPath !== undefined ? readWorkspaceManifestIdentity(resolvedPath) : null;
    const registered =
      resolvedPath !== undefined ? findRegisteredWorkspace(context.registry, resolvedPath) : null;
    const targetWorkspaceName =
      edge.targetWorkspaceName ?? identity?.name ?? registered?.name;
    if (resolvedPath !== undefined) {
      seenPaths.add(resolvedPath);
    }
    byId.set(edge.targetWorkspaceId, {
      targetWorkspaceId: edge.targetWorkspaceId,
      ...(resolvedPath !== undefined ? { targetWorkspacePath: resolvedPath } : {}),
      ...(targetWorkspaceName !== undefined ? { targetWorkspaceName } : {}),
      activeReadsPeer: edge.activeReadsPeer,
      peerReadsActive: edge.peerReadsActive,
    });
  }

  // Synthesize `D012` legacy `inherits_from` / `peers` entries seamlessly as `Read them` edges
  // when not already represented in `manifest.connections` (`D021` §1).
  if (boundaryMode !== "walled-garden") {
    const legacyRefs: string[] = [];
    if (manifest.workspace.inheritsFrom !== undefined && manifest.workspace.inheritsFrom.trim().length > 0) {
      legacyRefs.push(manifest.workspace.inheritsFrom.trim());
    }
    if (boundaryMode === "peers") {
      for (const peer of manifest.workspace.peers ?? []) {
        if (peer.trim().length > 0) {
          legacyRefs.push(peer.trim());
        }
      }
    }
    for (const ref of legacyRefs) {
      const targetPath = normalizeWorkspaceKey(resolveVaultPathReference(workspacePath, ref));
      // Match `vault-reader` semantics: an absent legacy `inherits_from` / `peers` directory is
      // the unfederated case, so do not synthesize a phantom connection entry for it.
      if (
        seenPaths.has(targetPath) ||
        isSameWorkspaceRoot(targetPath, workspacePath) ||
        !isExistingDirectory(targetPath)
      ) {
        continue;
      }
      seenPaths.add(targetPath);
      const targetIdentity = readWorkspaceManifestIdentity(targetPath);
      const registered = findRegisteredWorkspace(context.registry, targetPath);
      const targetId =
        targetIdentity?.workspaceId ?? registered?.workspaceId ?? path.basename(targetPath);
      const targetName =
        targetIdentity?.name ?? registered?.name ?? path.basename(targetPath);
      const existing = byId.get(targetId);
      if (existing !== undefined) {
        byId.set(targetId, {
          ...existing,
          targetWorkspacePath: existing.targetWorkspacePath ?? targetPath,
          targetWorkspaceName: existing.targetWorkspaceName ?? targetName,
          activeReadsPeer: true,
        });
      } else {
        byId.set(targetId, {
          targetWorkspaceId: targetId,
          targetWorkspacePath: targetPath,
          targetWorkspaceName: targetName,
          activeReadsPeer: true,
          peerReadsActive: resolvePeerReadsActiveBestEffort(
            workspacePath,
            manifest.workspace.id,
            targetPath,
          ),
        });
      }
    }
  }

  return [...byId.values()].sort((left, right) =>
    left.targetWorkspaceId < right.targetWorkspaceId
      ? -1
      : left.targetWorkspaceId > right.targetWorkspaceId
        ? 1
        : 0,
  );
}

/** Builds one `WorkspaceSummary` from a snapshot and (for the current workspace) its counters. */
function buildWorkspaceSummary(
  snapshot: VaultSnapshot,
  workspacePath: string,
  counts: OperationalCounts,
  context: BoundaryContext,
): WorkspaceSummary {
  let nodeCount = 0;
  let inheritedNodeCount = 0;
  let peerNodeCount = 0;
  let needsReviewCount = 0;
  for (const node of snapshot.nodes) {
    if (node.provenance.inherited) {
      // The three header pills are additive and non-overlapping: `nodeCount` (local) +
      // `inheritedNodeCount` (parent) + `peerNodeCount` (peers) equals the snapshot node count.
      if (resolveNodeOriginKindForSummary(node) === "peer-workspace") {
        peerNodeCount += 1;
      } else {
        inheritedNodeCount += 1;
      }
      continue;
    }
    nodeCount += 1;
    if (node.needsReview === true) {
      needsReviewCount += 1;
    }
  }

  const boundary = resolveSummaryBoundary(snapshot, workspacePath, context, peerNodeCount);
  const inheritsFrom = trimmedInheritsFrom(snapshot);
  const storageConfig = extractSummaryStorageConfig(snapshot.manifest);
  const approvals: ApprovalSettingsConfig | undefined = snapshot.manifest.approvals;
  const planning = snapshot.manifest.planning;
  const connections = resolveSummaryConnections(
    snapshot.manifest,
    workspacePath,
    boundary.boundaryMode,
    context,
  );
  return {
    workspaceId: snapshot.manifest.workspace.id,
    name: snapshot.manifest.workspace.name,
    role: snapshot.manifest.workspace.role,
    workspacePath,
    canonicalRef: snapshot.manifest.storage.canonicalRef,
    commitSha: snapshot.commitSha,
    ...(inheritsFrom !== undefined ? { inheritsFrom } : {}),
    inheritedCommitSha: snapshot.inheritedCommitSha,
    nodeCount,
    inheritedNodeCount,
    pendingProposalCount: counts.pendingProposalCount,
    needsReviewCount,
    unresolvedMissCount: counts.unresolvedMissCount,
    ...boundary,
    ...(storageConfig !== undefined ? { storageConfig } : {}),
    ...(approvals !== undefined ? { approvals } : {}),
    ...(planning !== undefined ? { planning } : {}),
    ...(connections.length > 0 ? { connections } : {}),
  };
}

/**
 * Builds a lightweight `WorkspaceSummary` for inactive sibling vaults using only metadata files
 * (`.wikiwiz/config.yaml`, `registry.json`, `storage-bindings.json`).
 *
 * Avoids running `readVaultSnapshot()` or `git rev-parse` subprocesses on inactive vaults while
 * keeping `D021` §2 connection edges (`Read them` / `Both read` / `They read`) 100% accurate.
 */
function buildLightweightWorkspaceSummary(
  workspacePath: string,
  context: BoundaryContext,
  binding?: StorageBindingRecord,
): WorkspaceSummary | null {
  const identity = readWorkspaceManifestIdentity(workspacePath);
  if (identity === null) {
    return null;
  }
  const manifest = identity.manifest;
  const boundary = resolveSummaryBoundaryFromManifest(manifest, workspacePath, context, 0);
  const inheritsFrom = trimmedInheritsFromManifest(manifest);
  const manifestStorage = extractSummaryStorageConfig(manifest);
  const storageConfig: WorkspaceStorageConfig | undefined =
    manifestStorage !== undefined
      ? manifestStorage
      : binding !== undefined
        ? {
            mode: binding.mode,
            ...(binding.inRepoHistoryMode !== undefined
              ? { inRepoHistoryMode: binding.inRepoHistoryMode }
              : {}),
            ...(binding.managedVaultPath !== undefined
              ? { managedVaultPath: binding.managedVaultPath }
              : {}),
            ...(binding.backup !== undefined && binding.backup !== null
              ? { backup: binding.backup }
              : {}),
            ...(binding.pendingGitInitChoice !== undefined
              ? { pendingGitInitChoice: binding.pendingGitInitChoice }
              : {}),
          }
        : undefined;
  const approvals: ApprovalSettingsConfig | undefined = manifest.approvals;
  const planning = manifest.planning;
  const connections = resolveSummaryConnections(
    manifest,
    workspacePath,
    boundary.boundaryMode,
    context,
  );
  return {
    workspaceId: manifest.workspace.id,
    name: manifest.workspace.name,
    role: manifest.workspace.role,
    workspacePath,
    canonicalRef: manifest.storage.canonicalRef,
    commitSha: null,
    ...(inheritsFrom !== undefined ? { inheritsFrom } : {}),
    inheritedCommitSha: null,
    nodeCount: 0,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
    ...boundary,
    ...(storageConfig !== undefined ? { storageConfig } : {}),
    ...(approvals !== undefined ? { approvals } : {}),
    ...(planning !== undefined ? { planning } : {}),
    ...(connections.length > 0 ? { connections } : {}),
  };
}

/**
 * Best-effort parent (`workspace.inherits_from`) summary.
 *
 * A missing/unreadable parent is the normal unfederated case, not a caller error: it is
 * swallowed so `workspace.status` still reports the current workspace. Caller cancellation is
 * always rethrown.
 */
function readParentWorkspaceSummary(
  runtime: WorkspaceRuntime,
  snapshot: VaultSnapshot,
  signal: AbortSignal | undefined,
  context: BoundaryContext,
): WorkspaceSummary | null {
  const inheritsFrom = trimmedInheritsFrom(snapshot);
  if (inheritsFrom === undefined) {
    return null;
  }
  const parentPath = resolveVaultPathReference(runtime.workspacePath, inheritsFrom);
  if (isSameWorkspaceRoot(parentPath, runtime.workspacePath)) {
    return null;
  }

  assertNotAborted(signal);
  let parentSnapshot: VaultSnapshot;
  try {
    parentSnapshot = readVaultSnapshot({
      workspaceRoot: parentPath,
      mode: runtime.mode,
      includeInherited: false,
      // Never traverse a parent's own peers into this vault (`peers_transitive_traversal=false`).
      includePeers: false,
    });
  } catch {
    if (signal?.aborted === true) {
      assertNotAborted(signal);
    }
    return null;
  }
  assertNotAborted(signal);
  return buildWorkspaceSummary(parentSnapshot, parentPath, NO_OPERATIONAL_COUNTS, context);
}

/**
 * Builds the `silos` catalog for one response: every registered Silo **plus** every Silo observed on
 * a discovered workspace manifest.
 *
 * `workspaceCount` counts workspaces this response actually saw (registered and/or discovered), so a
 * Life Silo that only exists on disk still shows a truthful member count. A named Silo from
 * `$WIKIWIZ_HOME/registry.json` with no visible members reports `0`.
 */
function buildSiloSummaries(
  context: BoundaryContext,
  observed: readonly WorkspaceSummary[],
): readonly WikiWizSiloSummary[] {
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const silo of listSiloSummaries(context.registry)) {
    names.set(silo.siloId, silo.name);
    counts.set(silo.siloId, silo.workspaceCount);
  }
  names.set(DEFAULT_SILO_ID, names.get(DEFAULT_SILO_ID) ?? DEFAULT_SILO_NAME);
  counts.set(DEFAULT_SILO_ID, counts.get(DEFAULT_SILO_ID) ?? 0);

  const observedCounts = new Map<string, number>();
  for (const summary of observed) {
    const siloId = summary.siloId;
    if (siloId === undefined || siloId.length === 0) {
      continue;
    }
    observedCounts.set(siloId, (observedCounts.get(siloId) ?? 0) + 1);
    if (!names.has(siloId)) {
      names.set(siloId, siloId);
    }
  }
  for (const [siloId, count] of observedCounts) {
    // Prefer the observed count when it is larger: the response saw members the registry never
    // recorded (a workspace registered on another machine, or a manifest-only Silo).
    counts.set(siloId, Math.max(counts.get(siloId) ?? 0, count));
  }

  return [...names.entries()]
    .map(([siloId, name]) => ({ siloId, name, workspaceCount: counts.get(siloId) ?? 0 }))
    .sort((left, right) => (left.siloId < right.siloId ? -1 : left.siloId > right.siloId ? 1 : 0));
}

/**
 * Builds the `collections` catalog for the active Silo: registry Collections plus any
 * `workspace.collection_id` observed on a discovered manifest.
 *
 * Merging observed members keeps Collection grouping useful before `workspace.configureBoundary`
 * has ever run in this profile, and `workspaceIds` stays deterministic (code-unit sorted).
 */
function buildCollectionSummaries(
  context: BoundaryContext,
  observed: readonly WorkspaceSummary[],
  activeSiloId: string,
): readonly WikiWizCollectionSummary[] {
  const byId = new Map<string, WikiWizCollectionSummary>();
  for (const collection of listCollectionSummaries(context.registry, activeSiloId)) {
    byId.set(collection.collectionId, collection);
  }
  const memberIds = new Map<string, Set<string>>();
  for (const summary of observed) {
    const collectionId = summary.collectionId;
    if (collectionId === undefined || collectionId.length === 0) {
      continue;
    }
    if ((summary.siloId ?? DEFAULT_SILO_ID) !== activeSiloId) {
      continue;
    }
    const members = memberIds.get(collectionId) ?? new Set<string>();
    members.add(summary.workspaceId);
    memberIds.set(collectionId, members);
    if (!byId.has(collectionId)) {
      byId.set(collectionId, {
        collectionId,
        siloId: activeSiloId,
        name: summary.collectionName ?? displayNameForId(collectionId),
        workspaceIds: [],
      });
    }
  }
  return [...byId.values()]
    .map((collection) => {
      const extra = memberIds.get(collection.collectionId);
      if (extra === undefined) {
        return collection;
      }
      const merged = new Set<string>([...collection.workspaceIds, ...extra]);
      return {
        ...collection,
        workspaceIds: [...merged].sort((left, right) =>
          left < right ? -1 : left > right ? 1 : 0,
        ),
      };
    })
    .sort((left, right) =>
      left.collectionId < right.collectionId ? -1 : left.collectionId > right.collectionId ? 1 : 0,
    );
}

/** Canonical realpath-resolved identity key for `seenPaths` deduplication (`D012`). */
function canonicalSeenWorkspaceKey(workspacePath: string): string {
  const resolved = path.resolve(workspacePath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Appends registered (`$WIKIWIZ_HOME/registry.json`) and harness-discovered sibling workspaces,
 * filtered strictly to the active Silo (`D012`).
 *
 * Including `context.registry.workspaces` guarantees 100% host-neutral multi-workspace & Silo
 * discovery in every host (`.vsix` / MCP / CLI / DSH).
 *
 * A sibling that belongs to another Life Silo is kept out of the switcher entirely: that is the
 * whole point of naming Silos. An uninitialized (brownfield) sibling carries no manifest and
 * therefore no membership, so it lands in {@link DEFAULT_SILO_ID} only when that Silo is active.
 *
 * Every candidate is still recorded in `observed` so the Silo/Collection catalogs can report
 * truthful member counts for Silos this response filtered out.
 */
function appendAdditionalWorkspaceSummaries(
  availableWorkspaces: WorkspaceSummary[],
  seenPaths: Set<string>,
  additionalWorkspacePaths: readonly string[] | (() => readonly string[]) | undefined,
  _runtime: Pick<WorkspaceRuntime, "mode">,
  signal: AbortSignal | undefined,
  context: BoundaryContext,
  activeSiloId: string,
  observed: WorkspaceSummary[],
  includeAllSilos = false,
): void {
  const discovered =
    typeof additionalWorkspacePaths === "function"
      ? additionalWorkspacePaths()
      : (additionalWorkspacePaths ?? []);
  const registeredPaths = context.registry.workspaces.map((entry) => entry.workspacePath);
  if (registeredPaths.length === 0 && discovered.length === 0) {
    return;
  }
  const bindingByRoot = new Map<string, StorageBindingRecord>();
  for (const binding of context.storageBindings) {
    bindingByRoot.set(canonicalSeenWorkspaceKey(binding.projectRoot), binding);
    if (binding.managedVaultPath !== undefined && binding.managedVaultPath.trim().length > 0) {
      bindingByRoot.set(canonicalSeenWorkspaceKey(binding.managedVaultPath), binding);
    }
  }
  const candidates = [...registeredPaths, ...discovered];
  for (const candidateRaw of candidates) {
    const candidatePath = path.resolve(candidateRaw);
    const candidateSeenKey = canonicalSeenWorkspaceKey(candidatePath);
    const preBinding = bindingByRoot.get(candidateSeenKey);
    let effectivePath = candidatePath;
    let binding: StorageBindingRecord | undefined = preBinding;
    if (
      preBinding?.mode === "managed-separate" &&
      preBinding.managedVaultPath !== undefined &&
      hasWikiWizManifest(preBinding.managedVaultPath)
    ) {
      effectivePath = preBinding.managedVaultPath;
    } else if (!hasWikiWizManifest(candidatePath)) {
      const location = resolveVaultLocation(candidatePath, { registryPath: context.registryPath });
      binding = location.binding ?? preBinding;
      if (
        location.mode === "managed-separate" &&
        location.binding !== null &&
        hasWikiWizManifest(location.vaultRoot)
      ) {
        effectivePath = location.vaultRoot;
      }
    }
    const seenKey = canonicalSeenWorkspaceKey(effectivePath);
    const rawSeenKey = candidateSeenKey;
    if (seenPaths.has(seenKey) || seenPaths.has(rawSeenKey)) {
      continue;
    }
    assertNotAborted(signal);
    if (isExistingUninitializedWorkspaceDir(effectivePath)) {
      const uninitialized = createUninitializedWorkspaceSummary({
        workspacePath: candidatePath,
      });
      const registered = findRegisteredWorkspace(context.registry, candidatePath);
      const siloId = resolveActiveSiloId({
        ...(registered !== null ? { registrySiloId: registered.siloId } : {}),
        dshSiloHint: context.dshSiloHint,
      });
      const summary: WorkspaceSummary = {
        ...uninitialized,
        siloId,
        boundaryMode: "walled-garden",
      };
      observed.push(summary);
      if (!includeAllSilos && siloId !== activeSiloId) {
        continue;
      }
      seenPaths.add(seenKey);
      seenPaths.add(rawSeenKey);
      availableWorkspaces.push(summary);
      continue;
    }
    try {
      const summary = buildLightweightWorkspaceSummary(effectivePath, context, binding);
      assertNotAborted(signal);
      if (summary === null) {
        continue;
      }
      observed.push(summary);
      if (!includeAllSilos && summary.siloId !== activeSiloId) {
        continue;
      }
      seenPaths.add(seenKey);
      seenPaths.add(rawSeenKey);
      availableWorkspaces.push(summary);
    } catch {
      if (signal?.aborted === true) {
        assertNotAborted(signal);
      }
    }
  }
}

export function workspaceStatus(
  runtime: WorkspaceRuntime,
  params: WorkspaceStatusParams,
  signal?: AbortSignal,
  additionalWorkspacePaths?: readonly string[] | (() => readonly string[]),
  options?: WorkspaceStatusOptions,
): WorkspaceStatusResult {
  assertNotAborted(signal);
  const activeScopeMode = resolveScopeMode(params.scopeMode);
  const context = resolveBoundaryContext(options);
  const requestedSiloId = trimmedString(params.siloId);
  const includeAllSilos = params.includeAllSilos === true && requestedSiloId === undefined;

  // `D011` calm brownfield branch: no manifest of its own means "not onboarded yet", not an error.
  // Nothing is prepared here, so a plain folder never grows `.wikiwiz/*.sqlite` sidecars.
  if (!hasOnboardingWorkspaceManifest(runtime.workspacePath)) {
    const uninitialized = createUninitializedWorkspaceSummary({
      workspacePath: runtime.workspacePath,
    });
    const registered = findRegisteredWorkspace(context.registry, runtime.workspacePath);
    const siloId =
      requestedSiloId ??
      resolveActiveSiloId({
        ...(registered !== null ? { registrySiloId: registered.siloId } : {}),
        dshSiloHint: context.dshSiloHint,
      });
    const currentWorkspace: WorkspaceSummary = {
      ...uninitialized,
      siloId,
      boundaryMode: "walled-garden",
    };
    const availableWorkspaces: WorkspaceSummary[] = [currentWorkspace];
    const seenPaths = new Set<string>([canonicalSeenWorkspaceKey(currentWorkspace.workspacePath)]);
    const observed: WorkspaceSummary[] = [currentWorkspace];
    appendAdditionalWorkspaceSummaries(
      availableWorkspaces,
      seenPaths,
      additionalWorkspacePaths,
      runtime,
      signal,
      context,
      siloId,
      observed,
      includeAllSilos,
    );
    assertNotAborted(signal);
    return {
      activeScopeMode,
      currentWorkspace,
      availableWorkspaces,
      initialized: false,
      activeSiloId: siloId,
      silos: buildSiloSummaries(context, observed),
      collections: buildCollectionSummaries(context, observed, siloId),
    };
  }

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  const baseWorkspaceSummary = buildWorkspaceSummary(
    prepared.snapshot,
    runtime.workspacePath,
    {
      pendingProposalCount: readCount(
        prepared.stagingStore.database,
        "SELECT COUNT(*) AS count FROM proposals WHERE status = 'pending'",
      ),
      unresolvedMissCount: readCount(
        prepared.telemetryStore.database,
        "SELECT COUNT(*) AS count FROM context_misses WHERE resolved_by_node_id IS NULL",
      ),
    },
    context,
  );
  // `D015`: surface uncommitted canonical Markdown so a Certify/capture never silently diverges
  // from Git and from sibling worktrees. Best-effort: a non-Git vault reports nothing.
  const currentWorkspace: WorkspaceSummary = (() => {
    try {
      const uncommittedWikiFiles = readUncommittedWikiFiles(
        runtime.workspacePath,
        prepared.snapshot.manifest,
      );
      return uncommittedWikiFiles.length > 0
        ? { ...baseWorkspaceSummary, uncommittedWikiFiles }
        : baseWorkspaceSummary;
    } catch {
      return baseWorkspaceSummary;
    }
  })();

  // An explicit `siloId` selector wins for *filtering*, but the current workspace always reports its
  // own true Silo: the client must be able to see which Silo it is actually looking at.
  const activeSiloId = requestedSiloId ?? currentWorkspace.siloId ?? DEFAULT_SILO_ID;

  const availableWorkspaces: WorkspaceSummary[] = [currentWorkspace];
  const seenPaths = new Set<string>([canonicalSeenWorkspaceKey(currentWorkspace.workspacePath)]);
  const observed: WorkspaceSummary[] = [currentWorkspace];

  const parentWorkspace = readParentWorkspaceSummary(
    runtime,
    prepared.snapshot,
    signal,
    context,
  );
  if (parentWorkspace !== null) {
    const parentSeenKey = canonicalSeenWorkspaceKey(parentWorkspace.workspacePath);
    if (!seenPaths.has(parentSeenKey)) {
      seenPaths.add(parentSeenKey);
      availableWorkspaces.push(parentWorkspace);
      observed.push(parentWorkspace);
    }
  }

  appendAdditionalWorkspaceSummaries(
    availableWorkspaces,
    seenPaths,
    additionalWorkspacePaths,
    runtime,
    signal,
    context,
    activeSiloId,
    observed,
    includeAllSilos,
  );

  assertNotAborted(signal);
  return {
    activeScopeMode,
    currentWorkspace,
    availableWorkspaces,
    initialized: true,
    activeSiloId,
    silos: buildSiloSummaries(context, observed),
    collections: buildCollectionSummaries(context, observed, activeSiloId),
  };
}

// ============================================================================
// `workspace.configureBoundary` (`D012`, `WOS-83`)
// ============================================================================

/** Injected collaborators for {@link workspaceConfigureBoundary}. */
export interface WorkspaceConfigureBoundaryHooks extends WorkspaceStatusOptions {
  /**
   * Closes and reopens the cached runtime for one workspace root after `.wikiwiz/config.yaml`
   * changed, so the returned status is computed from the manifest that was just written.
   */
  readonly refreshRuntime?: (workspacePath: string) => WorkspaceRuntime;
  /** Discovery seed reused for the returned status (the Host's sibling workspaces). */
  readonly additionalWorkspacePaths?: readonly string[] | (() => readonly string[]);
  /** Optional home directory override used for boundary-target safety validation (tests). */
  readonly homeDir?: string;
}

/** Options controlling how {@link assertSafeBoundaryTarget} resolves home & WikiWiz vault roots. */
export interface AssertSafeBoundaryTargetOptions {
  /** Override for the user home directory (defaults to `os.homedir()`). */
  readonly homeDir?: string;
  /** Override for the WikiWiz home directory (defaults to `$WIKIWIZ_HOME` or `~/.wikiwiz`). */
  readonly wikiwizHomeDir?: string;
}

/** Home-relative locations that must never be linked as a boundary (`D012` secret-path guard). */
const FORBIDDEN_HOME_SUBTREES: readonly string[] = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".docker",
  ".password-store",
  ".wikiwiz",
  ".config",
  ".local/share/keyrings",
];

/** Absolute system locations that must never be linked as a boundary. */
const FORBIDDEN_SYSTEM_SUBTREES: readonly string[] = [
  "/etc",
  "/private/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/boot",
  "/dev",
  "/proc",
  "/sys",
  "/System",
  "/Library",
  "/Applications",
  "/root",
];

function isPathInside(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** `true` when `candidate` *is* `root` or lives inside it (realpath-aware on both sides). */
function isPathAtOrInside(candidate: string, root: string): boolean {
  return isSameWorkspaceRoot(candidate, root) || isPathInside(candidate, root);
}

function canonicalizeForComparison(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent === resolved) {
      return resolved;
    }
    return path.join(canonicalizeForComparison(parent), path.basename(resolved));
  }
}

function isSingleSegmentChild(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative.length > 0 &&
    relative !== "." &&
    relative !== ".." &&
    !relative.startsWith("..") &&
    !path.isAbsolute(relative) &&
    !relative.includes(path.sep) &&
    !relative.includes("/") &&
    !relative.includes("\\")
  );
}

/**
 * Returns `true` when `candidate` is a concrete direct single-segment vault directory
 * strictly inside `vaultsRoot` (e.g. `~/.wikiwiz/vaults/<slug>-<hash>`).
 *
 * Rejects `vaultsRoot` itself, nested subpaths, traversal segments (`vaults/../registry.json`),
 * regular files, dangling symlinks, and symlinks resolving outside `vaultsRoot`.
 */
function isDirectManagedVaultDirectory(candidate: string, vaultsRoot: string): boolean {
  const resolvedCandidate = path.resolve(candidate);
  const resolvedVaultsRoot = path.resolve(vaultsRoot);
  try {
    const lstat = fs.lstatSync(resolvedCandidate);
    if (lstat.isSymbolicLink()) {
      try {
        const realCandidate = fs.realpathSync(resolvedCandidate);
        const realVaultsRoot = fs.realpathSync(resolvedVaultsRoot);
        if (!isSingleSegmentChild(realCandidate, realVaultsRoot)) {
          return false;
        }
        return fs.statSync(realCandidate).isDirectory();
      } catch {
        // Dangling or unreadable symlink inside `vaults/` must never be permitted.
        return false;
      }
    }
    if (!lstat.isDirectory()) {
      return false;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      return false;
    }
  }
  const canonicalCandidate = canonicalizeForComparison(resolvedCandidate);
  const canonicalVaultsRoot = canonicalizeForComparison(resolvedVaultsRoot);
  return isSingleSegmentChild(canonicalCandidate, canonicalVaultsRoot);
}

function resolveAllowedManagedVaultsRoots(
  homeDir: string,
  options: AssertSafeBoundaryTargetOptions,
): readonly string[] {
  const wikiwizHomeDir =
    options.wikiwizHomeDir !== undefined
      ? path.resolve(options.wikiwizHomeDir)
      : path.resolve(resolveWikiWizHomeDir());
  const roots = [
    path.join(homeDir, ".wikiwiz", "vaults"),
    path.join(wikiwizHomeDir, "vaults"),
  ];
  return [...new Set(roots)];
}

/**
 * Rejects secret/system locations for `inherits_from` / `peers` (`D012`).
 *
 * A boundary link makes another directory's Markdown readable from this workspace, so pointing it at
 * `~/.ssh`, `/etc`, or the user's home directory itself would turn a context graph into a
 * credential-disclosure surface. `/var` and `$TMPDIR` are deliberately *not* forbidden: they are
 * scratch trees, not credential stores, and forbidding them would make every throwaway fixture,
 * CI checkout, and containerized workspace unlinkable.
 *
 * Concrete direct `managed-separate` vault directories under `~/.wikiwiz/vaults/<vault-dir>` or
 * `$WIKIWIZ_HOME/vaults/<vault-dir>` are explicitly permitted while keeping `~/.wikiwiz` itself,
 * `~/.wikiwiz/vaults`, config/registry files, traversal escapes, and symlink escapes rejected.
 */
export function assertSafeBoundaryTarget(
  candidate: string,
  label: string,
  options: AssertSafeBoundaryTargetOptions = {},
): void {
  const resolved = path.resolve(candidate);
  const canonicalResolved = canonicalizeForComparison(resolved);
  const filesystemRoot = path.parse(resolved).root;
  if (resolved === filesystemRoot || canonicalResolved === filesystemRoot) {
    throw validationError(`${label} must not point at the filesystem root (${filesystemRoot}).`, {
      [label]: candidate,
    });
  }
  const homeDir =
    options.homeDir !== undefined ? path.resolve(options.homeDir) : path.resolve(os.homedir());
  const canonicalHomeDir = canonicalizeForComparison(homeDir);
  if (resolved === homeDir || canonicalResolved === canonicalHomeDir) {
    throw validationError(
      `${label} must not point at the user home directory itself; choose a profile or organization folder inside it.`,
      { [label]: candidate },
    );
  }
  const allowedVaultsRoots = resolveAllowedManagedVaultsRoots(homeDir, options);
  for (const relative of FORBIDDEN_HOME_SUBTREES) {
    const forbiddenPath = path.join(homeDir, relative);
    const canonicalForbiddenPath = canonicalizeForComparison(forbiddenPath);
    if (
      isPathAtOrInside(resolved, forbiddenPath) ||
      isPathAtOrInside(canonicalResolved, canonicalForbiddenPath)
    ) {
      if (
        relative === ".wikiwiz" &&
        allowedVaultsRoots.some((vaultsRoot) =>
          isDirectManagedVaultDirectory(resolved, vaultsRoot),
        )
      ) {
        continue;
      }
      throw validationError(`${label} must not point inside a secret/configuration directory.`, {
        [label]: candidate,
        forbidden: `~/${relative}`,
      });
    }
  }
  for (const subtree of FORBIDDEN_SYSTEM_SUBTREES) {
    if (isPathAtOrInside(resolved, subtree) || isPathAtOrInside(canonicalResolved, subtree)) {
      throw validationError(`${label} must not point inside a system directory.`, {
        [label]: candidate,
        forbidden: subtree,
      });
    }
  }
}

/** Normalizes a Silo/Collection identifier (`Work` -> `work`, blanks collapse). */
function toRegistryId(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (value === undefined || value.length === 0) {
    return undefined;
  }
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return slug.length > 0 ? slug : undefined;
}

/** Human-readable fallback name for an identifier (`org-root` -> `Org Root`). */
function displayNameForId(id: string): string {
  const words = id.split(/[-_.]+/u).filter((word) => word.length > 0);
  if (words.length === 0) {
    return id;
  }
  return words.map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`).join(" ");
}

/**
 * Scaffolds a missing Organization / Profile parent vault (`D012`).
 *
 * Writes only inside the requested directory: `.wikiwiz/config.yaml` with `role: "org-root"` plus a
 * minimal `wiki/home.md`, so the freshly linked parent is immediately readable (and inheritable)
 * instead of dangling. Never climbs to an ancestor vault
 * (`host-runtime-must-not-climb-to-an-ancestor-vault-for`).
 */
function initializeParentVault(
  parentPath: string,
  options: { readonly siloId?: string; readonly workspaceIdHint?: string },
): string {
  fs.mkdirSync(path.join(parentPath, "wiki"), { recursive: true });
  const workspaceId =
    toRegistryId(options.workspaceIdHint ?? "") ?? toRegistryId(path.basename(parentPath)) ?? "org-root";
  const manifest: WorkspaceManifest = {
    schemaVersion: NEW_VAULT_MANIFEST_SCHEMA_VERSION,
    workspace: {
      id: workspaceId,
      name: displayNameForId(workspaceId),
      role: "org-root",
      boundaryMode: "walled-garden",
      ...(options.siloId !== undefined ? { siloId: options.siloId } : {}),
      nodesDir: "wiki",
    },
    storage: {
      canonicalRef: "refs/heads/main",
      derivedIndex: ".wikiwiz/index.sqlite",
      stagingStore: ".wikiwiz/staging.sqlite",
      telemetryStore: ".wikiwiz/telemetry.sqlite",
    },
    ontology: { packs: ["wizos-core-v1"] },
    modelTiers: {
      frontier: { posture: "Ambiguity resolution and architecture" },
      economy: { posture: "Spec-locked execution and deterministic hygiene" },
    },
  };
  const manifestPath = path.join(parentPath, WORKSPACE_MANIFEST_RELATIVE_PATH);
  writeFileAtomic(manifestPath, serializeWorkspaceManifest(manifest));
  const homePath = path.join(parentPath, "wiki", "home.md");
  if (!fs.existsSync(homePath)) {
    // `D009` invariants: `canonical_home_relative_path=wiki/home.md` and
    // `canonical_home_node_id=home`, so the scaffolded Home page carries the canonical id (a
    // filename/id mismatch would fail the vault graph gate) and stays inside the 350-word budget.
    writeFileAtomic(
      homePath,
      [
        "---",
        "id: home",
        "type: note",
        "status: exploratory",
        "owners: [john]",
        "---",
        "",
        `# ${displayNameForId(workspaceId)}`,
        "",
        "Organization root vault created by WikiWiz when a product workspace inherited from it.",
        "",
      ].join("\n"),
    );
  }
  return manifestPath;
}

/** Temp-file + `rename` write so a crash can never leave a half-written manifest. */
function writeFileAtomic(targetPath: string, contents: string): void {
  const directory = path.dirname(targetPath);
  fs.mkdirSync(directory, { recursive: true });
  const tempPath = path.join(
    directory,
    `.${path.basename(targetPath)}.${process.pid}.${Date.now().toString(36)}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, contents, "utf8");
    fs.renameSync(tempPath, targetPath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Cleanup must never mask the original write failure.
    }
    throw error;
  }
}

/** Validates the requested boundary mode. */
function resolveRequestedBoundaryMode(value: WorkspaceBoundaryMode): WorkspaceBoundaryMode {
  if (!BOUNDARY_MODE_SET.has(value as string)) {
    throw validationError(
      `workspace.configureBoundary \`boundaryMode\` must be one of ${WORKSPACE_BOUNDARY_MODES.join(", ")}.`,
      { boundaryMode: value },
    );
  }
  return value;
}

/** Resolves + validates the `inherits_from` target for one request. */
function resolveInheritsFromTarget(
  workspacePath: string,
  value: string | undefined,
  boundaryOptions?: AssertSafeBoundaryTargetOptions,
): string | undefined {
  const raw = trimmedString(value);
  if (raw === undefined) {
    return undefined;
  }
  const resolved = resolveVaultPathReference(workspacePath, raw);
  if (isSameWorkspaceRoot(resolved, workspacePath)) {
    throw validationError(
      "workspace.configureBoundary cannot inherit from the workspace itself.",
      { workspacePath, inheritsFrom: raw },
    );
  }
  assertSafeBoundaryTarget(resolved, "inheritsFrom", boundaryOptions);
  if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
    throw validationError("workspace.configureBoundary `inheritsFrom` must be a directory.", {
      inheritsFrom: resolved,
    });
  }
  return resolved;
}

/** Resolves + de-duplicates + validates every `peers` target for one request. */
function resolvePeerTargets(
  workspacePath: string,
  values: readonly string[] | undefined,
  boundaryOptions?: AssertSafeBoundaryTargetOptions,
): readonly string[] {
  if (values === undefined) {
    return [];
  }
  if (!Array.isArray(values)) {
    throw validationError("workspace.configureBoundary `peerPaths` must be an array.", {
      peerPaths: values,
    });
  }
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const raw = trimmedString(value);
    if (raw === undefined) {
      continue;
    }
    const target = resolveVaultPathReference(workspacePath, raw);
    if (isSameWorkspaceRoot(target, workspacePath)) {
      throw validationError(
        "workspace.configureBoundary cannot link the workspace to itself as a peer.",
        { workspacePath, peerPath: raw },
      );
    }
    assertSafeBoundaryTarget(target, "peerPaths", boundaryOptions);
    if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
      throw validationError("workspace.configureBoundary `peerPaths` entries must be directories.", {
        peerPath: target,
      });
    }
    if (seen.has(target)) {
      continue;
    }
    seen.add(target);
    resolved.push(target);
  }
  return resolved;
}

/**
 * Renders one validated absolute boundary target as a manifest path reference.
 *
 * Precedence, most portable first:
 * 1. A target under `$HOME` becomes `~/...`, so a vault survives moving between machines/users.
 * 2. A descendant of the workspace root, or a **sibling** directory (at most one `..`), becomes a
 *    POSIX relative path — the canonical `inherits_from: ../org-root` spelling this repo uses. The
 *    reader resolves relative references against the **workspace root** (never its parent), which is
 *    what {@link resolveVaultPathReference} implements.
 * 3. Everything else stays absolute: a deeper `../../..` chain would silently resolve to a different
 *    directory after any layout change.
 */
function serializeBoundaryReference(workspacePath: string, absoluteTarget: string): string {
  const homeDir = path.resolve(os.homedir());
  if (isPathInside(absoluteTarget, homeDir)) {
    return `~/${path.relative(homeDir, absoluteTarget).split(path.sep).join("/")}`;
  }
  const relative = path.relative(workspacePath, absoluteTarget);
  if (relative.length > 0 && !path.isAbsolute(relative)) {
    const parentHops = relative.split(path.sep).filter((segment) => segment === "..").length;
    if (parentHops <= 1) {
      return relative.split(path.sep).join("/");
    }
  }
  return absoluteTarget;
}

export function workspaceConfigureBoundary(
  runtime: WorkspaceRuntime,
  params: WorkspaceConfigureBoundaryParams,
  signal?: AbortSignal,
  hooks: WorkspaceConfigureBoundaryHooks = {},
): WorkspaceConfigureBoundaryResult {
  assertNotAborted(signal);
  const workspacePath = runtime.workspacePath;
  if (!hasOnboardingWorkspaceManifest(workspacePath)) {
    throw validationError(
      "workspace.configureBoundary requires an initialized WikiWiz workspace; run onboarding first.",
      { workspacePath },
    );
  }
  const boundaryMode = resolveRequestedBoundaryMode(params.boundaryMode);
  const siloId = toRegistryId(params.siloId);
  const collectionName = trimmedString(params.collectionName);
  const collectionId = toRegistryId(params.collectionId) ?? toRegistryId(collectionName);

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  const currentManifest = prepared.snapshot.manifest;

  // ---- path validation -------------------------------------------------------------------
  const boundaryOptions: AssertSafeBoundaryTargetOptions = {
    ...(hooks.homeDir !== undefined ? { homeDir: hooks.homeDir } : {}),
    ...(hooks.registryPath !== undefined
      ? { wikiwizHomeDir: resolveStorageHomeDir({ registryPath: hooks.registryPath }) }
      : {}),
  };
  const inheritsTarget = resolveInheritsFromTarget(
    workspacePath,
    params.inheritsFrom,
    boundaryOptions,
  );
  const peerTargets = resolvePeerTargets(workspacePath, params.peerPaths, boundaryOptions);
  if (boundaryMode === "inherits" && inheritsTarget === undefined) {
    throw validationError(
      'workspace.configureBoundary requires `inheritsFrom` when `boundaryMode` is "inherits".',
      { boundaryMode },
    );
  }
  if (boundaryMode === "peers" && inheritsTarget === undefined && peerTargets.length === 0) {
    throw validationError(
      'workspace.configureBoundary requires `inheritsFrom` and/or `peerPaths` when `boundaryMode` is "peers".',
      { boundaryMode },
    );
  }
  if (boundaryMode === "walled-garden" && (inheritsTarget !== undefined || peerTargets.length > 0)) {
    throw validationError(
      'workspace.configureBoundary ignores `inheritsFrom` / `peerPaths` in "walled-garden" mode; clear them or pick another mode.',
      { boundaryMode },
    );
  }

  // ---- parent-vault scaffolding ----------------------------------------------------------
  let createdParentManifestPath: string | null = null;
  if (inheritsTarget !== undefined && params.createParentVaultIfMissing === true) {
    if (!fs.existsSync(path.join(inheritsTarget, WORKSPACE_MANIFEST_RELATIVE_PATH))) {
      createdParentManifestPath = initializeParentVault(inheritsTarget, {
        ...(siloId !== undefined ? { siloId } : {}),
        workspaceIdHint: path.basename(inheritsTarget),
      });
    }
  }
  assertNotAborted(signal);

  // ---- manifest rewrite ------------------------------------------------------------------
  const effectiveInheritsFrom =
    boundaryMode === "walled-garden" ? undefined : inheritsTarget;
  const effectivePeers = boundaryMode === "peers" ? peerTargets : [];
  const nextWorkspaceSection: WorkspaceManifest["workspace"] = {
    id: currentManifest.workspace.id,
    name: currentManifest.workspace.name,
    role: currentManifest.workspace.role,
    boundaryMode,
    nodesDir: currentManifest.workspace.nodesDir,
    ...(siloId !== undefined ? { siloId } : {}),
    ...(collectionId !== undefined ? { collectionId } : {}),
    ...(effectiveInheritsFrom !== undefined
      ? { inheritsFrom: serializeBoundaryReference(workspacePath, effectiveInheritsFrom) }
      : {}),
    ...(effectivePeers.length > 0
      ? {
          peers: effectivePeers.map((peer) =>
            serializeBoundaryReference(workspacePath, peer),
          ),
        }
      : {}),
  };
  const nextManifest: WorkspaceManifest = {
    ...currentManifest,
    workspace: nextWorkspaceSection,
  };
  const updatedManifestPath = path.join(workspacePath, WORKSPACE_MANIFEST_RELATIVE_PATH);
  try {
    writeFileAtomic(updatedManifestPath, serializeWorkspaceManifest(nextManifest));
  } catch (error) {
    throw internalError(
      `workspace.configureBoundary could not write ${WORKSPACE_MANIFEST_RELATIVE_PATH}.`,
      {
        updatedManifestPath,
        reason: error instanceof Error ? error.message : String(error),
      },
    );
  }

  // ---- registry update -------------------------------------------------------------------
  const context = resolveBoundaryContext(hooks);
  let registry = context.registry;
  const now = new Date().toISOString();
  const effectiveSiloId = siloId ?? DEFAULT_SILO_ID;
  // Name a Silo only when it is first created: a user's renamed Silo must survive a later
  // `configureBoundary` that merely re-assigns membership.
  const siloAlreadyDeclared = registry.silos.some((silo) => silo.siloId === effectiveSiloId);
  registry = upsertRegistrySilo(registry, {
    siloId: effectiveSiloId,
    ...(siloAlreadyDeclared
      ? {}
      : {
          name:
            effectiveSiloId === DEFAULT_SILO_ID
              ? DEFAULT_SILO_NAME
              : displayNameForId(effectiveSiloId),
        }),
    updatedAt: now,
  });
  if (collectionId !== undefined) {
    registry = upsertRegistryCollection(registry, {
      collectionId,
      siloId: effectiveSiloId,
      ...(collectionName !== undefined ? { name: collectionName } : {}),
      ...(effectiveInheritsFrom !== undefined
        ? { parentVaultPath: effectiveInheritsFrom }
        : {}),
      updatedAt: now,
    });
  }
  registry = upsertRegistryWorkspace(registry, {
    workspaceId: currentManifest.workspace.id,
    workspacePath,
    siloId: effectiveSiloId,
    ...(collectionId !== undefined ? { collectionId } : {}),
    name: currentManifest.workspace.name,
    updatedAt: now,
  });
  let registryPath = context.registryPath;
  try {
    registryPath = writeWorkspaceRegistry(registry, context.registryPath);
  } catch (error) {
    throw internalError("workspace.configureBoundary could not update the workspace registry.", {
      registryPath: context.registryPath,
      reason: error instanceof Error ? error.message : String(error),
    });
  }

  // ---- refreshed status ------------------------------------------------------------------
  let refreshed = runtime;
  if (hooks.refreshRuntime !== undefined) {
    try {
      refreshed = hooks.refreshRuntime(workspacePath);
    } catch (error) {
      throw internalError(
        "workspace.configureBoundary wrote the manifest but could not reopen the workspace runtime.",
        {
          workspacePath,
          updatedManifestPath,
          ...(createdParentManifestPath !== null ? { createdParentManifestPath } : {}),
          reason: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }
  const status = workspaceStatus(
    refreshed,
    { workspacePath },
    signal,
    hooks.additionalWorkspacePaths,
    { registryPath, ...(hooks.dshSiloHint !== undefined ? { dshSiloHint: hooks.dshSiloHint } : {}) },
  );

  return { updatedManifestPath, registryPath, status };
}

// ============================================================================
// `workspace.commitWiki` (`D015`, `WOS-100`)
// ============================================================================

/**
 * Commits **only** uncommitted `<nodesDir>/` Markdown via an isolated `GIT_INDEX_FILE`, using the
 * `D015` "safe Git sync" contract: uncommitted code edits are never staged, unstaged, or committed,
 * and a detached multi-worktree primary checkout publishes onto `refs/heads/main` by
 * compare-and-swap instead of moving `HEAD`.
 *
 * `storage.ratification_commit_mode: "wiki-branch"` retargets the commit at
 * `refs/heads/wikiwiz/knowledge` for protected-`main` repositories; `"manual"` (the default) never
 * auto-commits, it only serves this explicit one-click sync.
 */
export function workspaceCommitWiki(
  runtime: WorkspaceRuntime,
  params: WorkspaceCommitWikiParams,
  signal?: AbortSignal,
): WorkspaceCommitWikiResult {
  assertNotAborted(signal);
  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  try {
    return commitWikiChanges({
      workspacePath: runtime.workspacePath,
      manifest: prepared.snapshot.manifest,
      ...(params.message !== undefined ? { message: params.message } : {}),
      ...(params.paths !== undefined ? { paths: params.paths } : {}),
      ...(params.includeExploratory !== undefined
        ? { includeExploratory: params.includeExploratory }
        : {}),
      ...(params.dryRun !== undefined ? { dryRun: params.dryRun } : {}),
    });
  } catch (error) {
    if (error instanceof WikiCommitError) {
      switch (error.code) {
        case "REF_MOVED":
          throw conflict(error.message, error.details);
        case "NOT_A_GIT_REPO":
        case "NO_HEAD":
          throw validationError(error.message, error.details);
        default:
          throw internalError(error.message, error.details);
      }
    }
    throw internalError("Failed to commit wiki changes.", {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

// ============================================================================
// `workspace.setConnectionEdge` (`D021` + `D024` §2, `WOS-135`)
// ============================================================================

function readManifestForEdit(workspacePath: string, label: string): WorkspaceManifest {
  const configPath = path.join(workspacePath, WORKSPACE_MANIFEST_RELATIVE_PATH);
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch {
    throw validationError(`${label} is not initialized (missing ${WORKSPACE_MANIFEST_RELATIVE_PATH}).`, {
      workspacePath,
    });
  }
  const parsed = parseWorkspaceManifest(raw, { relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH });
  if (parsed.manifest === null) {
    throw validationError(`${label} manifest could not be parsed.`, {
      workspacePath,
      diagnostics: parsed.diagnostics,
    });
  }
  return parsed.manifest;
}

function applyReciprocalEdgeToManifest(
  manifest: WorkspaceManifest,
  ownerPath: string,
  other: {
    readonly workspaceId: string;
    readonly workspacePath?: string;
    readonly workspaceName: string;
  },
  directions: {
    readonly ownerReadsOther: boolean;
    readonly otherReadsOwner: boolean;
  },
): WorkspaceManifest {
  const normalizedOtherPath =
    other.workspacePath !== undefined ? normalizeWorkspaceKey(other.workspacePath) : undefined;
  const inheritsFromPath =
    manifest.workspace.inheritsFrom !== undefined
      ? normalizeWorkspaceKey(resolveVaultPathReference(ownerPath, manifest.workspace.inheritsFrom))
      : undefined;
  const isInheritsTarget =
    inheritsFromPath !== undefined &&
    normalizedOtherPath !== undefined &&
    isSameWorkspaceRoot(inheritsFromPath, normalizedOtherPath);

  const existingPeers = (manifest.workspace.peers ?? []).filter((peerRef) => {
    const trimmed = peerRef.trim();
    if (trimmed.length === 0) {
      return false;
    }
    if (normalizedOtherPath === undefined) {
      return true;
    }
    const resolved = normalizeWorkspaceKey(resolveVaultPathReference(ownerPath, trimmed));
    return !isSameWorkspaceRoot(resolved, normalizedOtherPath);
  });
  const nextPeers =
    directions.ownerReadsOther && !isInheritsTarget && normalizedOtherPath !== undefined
      ? [...existingPeers, serializeBoundaryReference(ownerPath, normalizedOtherPath)]
      : existingPeers;

  const nextInheritsFrom =
    isInheritsTarget && !directions.ownerReadsOther ? undefined : manifest.workspace.inheritsFrom;

  const nextBoundaryMode: WorkspaceBoundaryMode =
    nextPeers.length > 0
      ? "peers"
      : nextInheritsFrom !== undefined && nextInheritsFrom.trim().length > 0
        ? "inherits"
        : "walled-garden";

  const remainingConnections = (manifest.connections ?? []).filter((edge) => {
    if (edge.targetWorkspaceId === other.workspaceId) {
      return false;
    }
    if (normalizedOtherPath !== undefined && edge.targetWorkspacePath !== undefined) {
      const resolved = normalizeWorkspaceKey(
        resolveVaultPathReference(ownerPath, edge.targetWorkspacePath),
      );
      if (isSameWorkspaceRoot(resolved, normalizedOtherPath)) {
        return false;
      }
    }
    return true;
  });

  const nextConnections: WorkspaceConnectionEdge[] =
    directions.ownerReadsOther || directions.otherReadsOwner
      ? [
          ...remainingConnections,
          {
            targetWorkspaceId: other.workspaceId,
            ...(normalizedOtherPath !== undefined
              ? { targetWorkspacePath: normalizedOtherPath }
              : {}),
            targetWorkspaceName: other.workspaceName,
            activeReadsPeer: directions.ownerReadsOther,
            peerReadsActive: directions.otherReadsOwner,
          },
        ].sort((left, right) =>
          left.targetWorkspaceId < right.targetWorkspaceId
            ? -1
            : left.targetWorkspaceId > right.targetWorkspaceId
              ? 1
              : 0,
        )
      : remainingConnections;

  const nextWorkspace: WorkspaceManifest["workspace"] = {
    id: manifest.workspace.id,
    name: manifest.workspace.name,
    role: manifest.workspace.role,
    boundaryMode: nextBoundaryMode,
    ...(manifest.workspace.siloId !== undefined ? { siloId: manifest.workspace.siloId } : {}),
    ...(manifest.workspace.collectionId !== undefined
      ? { collectionId: manifest.workspace.collectionId }
      : {}),
    ...(nextInheritsFrom !== undefined ? { inheritsFrom: nextInheritsFrom } : {}),
    ...(nextPeers.length > 0 ? { peers: nextPeers } : {}),
    nodesDir: manifest.workspace.nodesDir,
  };

  const { connections: _prevConnections, ...rest } = manifest;
  return {
    ...rest,
    workspace: nextWorkspace,
    ...(nextConnections.length > 0 ? { connections: nextConnections } : {}),
  };
}

function findExistingManifestPeerEdge(
  manifest: WorkspaceManifest,
  activePath: string,
  targetWorkspaceId: string,
  peerPath: string | undefined,
): {
  readonly found: boolean;
  readonly activeReadsPeer: boolean;
  readonly peerReadsActive: boolean;
  readonly resolvedPath?: string;
  readonly targetWorkspaceName?: string;
} {
  const explicit = (manifest.connections ?? []).find((edge) => {
    if (edge.targetWorkspaceId === targetWorkspaceId) {
      return true;
    }
    if (peerPath !== undefined && edge.targetWorkspacePath !== undefined) {
      const resolved = normalizeWorkspaceKey(
        resolveVaultPathReference(activePath, edge.targetWorkspacePath),
      );
      return isSameWorkspaceRoot(resolved, peerPath);
    }
    return false;
  });

  const legacyRefs: string[] = [];
  if (
    manifest.workspace.inheritsFrom !== undefined &&
    manifest.workspace.inheritsFrom.trim().length > 0
  ) {
    legacyRefs.push(manifest.workspace.inheritsFrom.trim());
  }
  for (const peer of manifest.workspace.peers ?? []) {
    if (peer.trim().length > 0) {
      legacyRefs.push(peer.trim());
    }
  }
  let matchedLegacyPath: string | undefined;
  for (const ref of legacyRefs) {
    const resolved = normalizeWorkspaceKey(resolveVaultPathReference(activePath, ref));
    if (
      (peerPath !== undefined && isSameWorkspaceRoot(resolved, peerPath)) ||
      (peerPath === undefined && path.basename(resolved) === targetWorkspaceId)
    ) {
      matchedLegacyPath = resolved;
      break;
    }
  }

  const resolvedExplicitPath =
    explicit?.targetWorkspacePath !== undefined
      ? normalizeWorkspaceKey(resolveVaultPathReference(activePath, explicit.targetWorkspacePath))
      : undefined;
  const resolvedPath = peerPath ?? resolvedExplicitPath ?? matchedLegacyPath;
  return {
    found: explicit !== undefined || matchedLegacyPath !== undefined,
    activeReadsPeer: (explicit?.activeReadsPeer ?? false) || matchedLegacyPath !== undefined,
    peerReadsActive: explicit?.peerReadsActive ?? false,
    ...(resolvedPath !== undefined ? { resolvedPath } : {}),
    ...(explicit?.targetWorkspaceName !== undefined
      ? { targetWorkspaceName: explicit.targetWorkspaceName }
      : {}),
  };
}

/**
 * Toggles directional 1-hop read-only edges (`activeReadsPeer` and `peerReadsActive`) and
 * mirrors the reciprocal configuration into both vaults' `.wikiwiz/config.yaml` (`D021` + `D024`).
 */
export function workspaceSetConnectionEdge(
  runtime: WorkspaceRuntime,
  params: WorkspaceSetConnectionEdgeParams,
  signal?: AbortSignal,
  hooks: WorkspaceConfigureBoundaryHooks = {},
): WorkspaceSetConnectionEdgeResult {
  assertNotAborted(signal);
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw validationError("workspace.setConnectionEdge requires a params object.");
  }
  const targetWorkspaceId = trimmedString(params.targetWorkspaceId);
  if (targetWorkspaceId === undefined) {
    throw validationError("workspace.setConnectionEdge requires a non-empty `targetWorkspaceId`.", {
      targetWorkspaceId: params.targetWorkspaceId,
    });
  }
  if (typeof params.activeReadsPeer !== "boolean") {
    throw validationError("workspace.setConnectionEdge requires boolean `activeReadsPeer`.", {
      activeReadsPeer: params.activeReadsPeer,
    });
  }
  if (typeof params.peerReadsActive !== "boolean") {
    throw validationError("workspace.setConnectionEdge requires boolean `peerReadsActive`.", {
      peerReadsActive: params.peerReadsActive,
    });
  }

  const activeProjectPath = normalizeWorkspaceKey(runtime.workspacePath);
  const storageOptions = hooks.registryPath !== undefined ? { registryPath: hooks.registryPath } : {};
  const activePath = normalizeWorkspaceKey(
    resolveVaultLocation(activeProjectPath, storageOptions).vaultRoot,
  );
  if (!hasOnboardingWorkspaceManifest(activePath)) {
    throw validationError(
      "workspace.setConnectionEdge requires an initialized active workspace.",
      { workspacePath: activeProjectPath },
    );
  }
  const activeManifest = readManifestForEdit(activePath, "active workspace");

  const context = resolveBoundaryContext(hooks);
  let rawPeerPath: string | undefined;
  const explicitTargetPath = trimmedString(params.targetWorkspacePath);
  if (explicitTargetPath !== undefined) {
    rawPeerPath = resolveVaultPathReference(activeProjectPath, explicitTargetPath);
  } else {
    rawPeerPath = findRegisteredWorkspaceById(context.registry, targetWorkspaceId)?.workspacePath;
    if (rawPeerPath === undefined) {
      const additional =
        typeof hooks.additionalWorkspacePaths === "function"
          ? hooks.additionalWorkspacePaths()
          : (hooks.additionalWorkspacePaths ?? []);
      for (const candidate of additional) {
        const candidateVaultRoot = normalizeWorkspaceKey(
          resolveVaultLocation(candidate, storageOptions).vaultRoot,
        );
        const identity = readWorkspaceManifestIdentity(candidateVaultRoot);
        if (identity?.workspaceId === targetWorkspaceId) {
          rawPeerPath = candidateVaultRoot;
          break;
        }
      }
    }
  }

  const resolvedPeerLocation =
    rawPeerPath !== undefined
      ? resolveVaultLocation(normalizeWorkspaceKey(rawPeerPath), storageOptions)
      : undefined;
  const preliminaryPeerVaultRoot =
    resolvedPeerLocation !== undefined
      ? normalizeWorkspaceKey(resolvedPeerLocation.vaultRoot)
      : undefined;

  const existingRef = findExistingManifestPeerEdge(
    activeManifest,
    activePath,
    targetWorkspaceId,
    preliminaryPeerVaultRoot,
  );
  if (rawPeerPath === undefined && existingRef.found && existingRef.resolvedPath !== undefined) {
    rawPeerPath = existingRef.resolvedPath;
  }

  const peerProjectPath =
    rawPeerPath !== undefined ? normalizeWorkspaceKey(rawPeerPath) : undefined;
  const peerPath =
    peerProjectPath !== undefined
      ? normalizeWorkspaceKey(resolveVaultLocation(peerProjectPath, storageOptions).vaultRoot)
      : undefined;
  const peerDirExists = peerPath !== undefined && isExistingDirectory(peerPath);
  const peerHasManifest =
    peerPath !== undefined && peerDirExists && hasOnboardingWorkspaceManifest(peerPath);
  // Allow turning off or clearing an already-declared edge when its target directory or manifest
  // has gone missing, while still rejecting attempts to enable a new direction to a missing peer.
  const isReducingExistingEdge =
    existingRef.found &&
    (!params.activeReadsPeer || existingRef.activeReadsPeer) &&
    (!params.peerReadsActive || existingRef.peerReadsActive) &&
    (params.activeReadsPeer !== existingRef.activeReadsPeer ||
      params.peerReadsActive !== existingRef.peerReadsActive ||
      (!params.activeReadsPeer && !params.peerReadsActive));

  const boundaryOptions: AssertSafeBoundaryTargetOptions = {
    ...(hooks.homeDir !== undefined ? { homeDir: hooks.homeDir } : {}),
    ...(hooks.registryPath !== undefined
      ? { wikiwizHomeDir: resolveStorageHomeDir({ registryPath: hooks.registryPath }) }
      : {}),
  };

  if (!peerHasManifest && !isReducingExistingEdge) {
    if (peerPath === undefined) {
      throw notFound(`Target workspace "${targetWorkspaceId}" could not be located.`, {
        targetWorkspaceId,
      });
    }
    if (!peerDirExists) {
      throw notFound(`Target workspace directory does not exist: "${peerPath}".`, {
        targetWorkspaceId,
        targetWorkspacePath: peerPath,
      });
    }
    assertSafeBoundaryTarget(peerPath, "targetWorkspacePath", boundaryOptions);
    if (
      isSameWorkspaceRoot(activePath, peerPath) ||
      targetWorkspaceId === activeManifest.workspace.id
    ) {
      throw validationError("workspace.setConnectionEdge cannot connect a workspace to itself.", {
        workspaceId: activeManifest.workspace.id,
        targetWorkspaceId,
      });
    }
    readManifestForEdit(peerPath, `target workspace "${targetWorkspaceId}"`);
  }

  let peerEntry: { readonly path: string; readonly manifest: WorkspaceManifest } | null = null;
  if (peerHasManifest && peerPath !== undefined) {
    assertSafeBoundaryTarget(peerPath, "targetWorkspacePath", boundaryOptions);
    if (
      isSameWorkspaceRoot(activePath, peerPath) ||
      targetWorkspaceId === activeManifest.workspace.id
    ) {
      throw validationError("workspace.setConnectionEdge cannot connect a workspace to itself.", {
        workspaceId: activeManifest.workspace.id,
        targetWorkspaceId,
      });
    }
    peerEntry = {
      path: peerPath,
      manifest: readManifestForEdit(peerPath, `target workspace "${targetWorkspaceId}"`),
    };
  }

  const targetId = peerEntry?.manifest.workspace.id ?? targetWorkspaceId;
  const targetName =
    peerEntry?.manifest.workspace.name ??
    existingRef.targetWorkspaceName ??
    (peerPath !== undefined ? path.basename(peerPath) : targetWorkspaceId);

  const nextActiveManifest = applyReciprocalEdgeToManifest(
    activeManifest,
    activePath,
    {
      workspaceId: targetId,
      ...(peerPath !== undefined ? { workspacePath: peerPath } : {}),
      workspaceName: targetName,
    },
    {
      ownerReadsOther: params.activeReadsPeer,
      otherReadsOwner: params.peerReadsActive,
    },
  );
  const nextPeerManifest =
    peerEntry !== null
      ? applyReciprocalEdgeToManifest(
          peerEntry.manifest,
          peerEntry.path,
          {
            workspaceId: activeManifest.workspace.id,
            workspacePath: activePath,
            workspaceName: activeManifest.workspace.name,
          },
          {
            ownerReadsOther: params.peerReadsActive,
            otherReadsOwner: params.activeReadsPeer,
          },
        )
      : null;

  const updatedActiveConfigPath = path.join(activePath, WORKSPACE_MANIFEST_RELATIVE_PATH);
  const updatedPeerConfigPath =
    peerEntry !== null ? path.join(peerEntry.path, WORKSPACE_MANIFEST_RELATIVE_PATH) : undefined;
  try {
    writeFileAtomic(updatedActiveConfigPath, serializeWorkspaceManifest(nextActiveManifest));
    if (updatedPeerConfigPath !== undefined && nextPeerManifest !== null) {
      writeFileAtomic(updatedPeerConfigPath, serializeWorkspaceManifest(nextPeerManifest));
    }
  } catch (error) {
    throw internalError("workspace.setConnectionEdge could not update vault manifests.", {
      reason: error instanceof Error ? error.message : String(error),
    });
  }

  let refreshed = runtime;
  if (hooks.refreshRuntime !== undefined) {
    try {
      refreshed = hooks.refreshRuntime(activePath);
      if (peerEntry !== null) {
        hooks.refreshRuntime(peerEntry.path);
      }
    } catch (error) {
      throw internalError(
        "workspace.setConnectionEdge updated manifests but could not reopen workspace runtime.",
        { reason: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  const status = workspaceStatus(
    refreshed,
    { workspacePath: activePath, includeAllSilos: true },
    signal,
    hooks.additionalWorkspacePaths,
    {
      registryPath: context.registryPath,
      ...(hooks.dshSiloHint !== undefined ? { dshSiloHint: hooks.dshSiloHint } : {}),
    },
  );

  const edge: WorkspaceConnectionEdge = {
    targetWorkspaceId: targetId,
    ...(peerPath !== undefined ? { targetWorkspacePath: peerPath } : {}),
    targetWorkspaceName: targetName,
    activeReadsPeer: params.activeReadsPeer,
    peerReadsActive: params.peerReadsActive,
  };

  return {
    edge,
    connections: status.currentWorkspace.connections ?? [],
    updatedActiveConfigPath,
    ...(updatedPeerConfigPath !== undefined ? { updatedPeerConfigPath } : {}),
    status,
  };
}

// ============================================================================
// `workspace.discoverOpenFolders` & `workspace.pickFolder` (`D022` §3, `WOS-135`)
// ============================================================================

export interface DiscoveredOpenFolderCandidate {
  readonly folderPath: string;
  readonly source?: DiscoveredOpenFolderSource;
}

export interface WorkspaceDiscoverOpenFoldersHooks {
  readonly registryPath?: string;
  readonly openFolders?:
    | readonly (string | DiscoveredOpenFolderCandidate)[]
    | (() =>
        | readonly (string | DiscoveredOpenFolderCandidate)[]
        | Promise<readonly (string | DiscoveredOpenFolderCandidate)[]>);
  readonly supportsNativePicker?: boolean | (() => boolean);
  readonly matchedBackupSlugResolver?: (folderPath: string) => string | null;
}

export interface WorkspacePickFolderHooks {
  readonly pickFolder?: (
    params: WorkspacePickFolderParams,
    signal?: AbortSignal,
  ) => Promise<string | null> | string | null;
}

/**
 * Finds the best matching registry entry for a canonical project root, preferring:
 * 1. Exact canonical `workspacePath` match
 * 2. Matching `managedVaultPath` (either `entry.workspacePath` or `entry.managedVaultPath`)
 * 3. Legacy/duplicate linked worktree entry whose canonical root matches `canonicalProjectRoot`
 */
export function findCanonicalRegisteredWorkspace(
  registry: WorkspaceRegistry,
  canonicalProjectRoot: string,
  managedVaultPath?: string,
): WorkspaceRegistryWorkspace | null {
  const canonicalKey = normalizeWorkspaceKey(canonicalProjectRoot);
  if (canonicalKey.length === 0) {
    return null;
  }

  const exactMatch = findRegisteredWorkspace(registry, canonicalKey);
  if (exactMatch !== null) {
    return exactMatch;
  }

  const managedKey =
    managedVaultPath !== undefined && managedVaultPath.trim().length > 0
      ? normalizeWorkspaceKey(managedVaultPath)
      : undefined;
  if (managedKey !== undefined && managedKey.length > 0) {
    for (const entry of registry.workspaces) {
      if (entry.workspacePath === managedKey) {
        return entry;
      }
      if (
        entry.managedVaultPath !== undefined &&
        normalizeWorkspaceKey(entry.managedVaultPath) === managedKey
      ) {
        return entry;
      }
    }
  }

  for (const entry of registry.workspaces) {
    const entryCanonical = normalizeWorkspaceKey(
      resolveCanonicalProjectRoot(entry.workspacePath).projectRoot,
    );
    if (entryCanonical === canonicalKey) {
      return entry;
    }
  }

  return null;
}

/**
 * Discovers open host folders (DSH, VS Code, MCP `roots/list`, recent) for zero-path onboarding (`D022` §3).
 */
export async function workspaceDiscoverOpenFolders(
  params: WorkspaceDiscoverOpenFoldersParams = {},
  signal?: AbortSignal,
  hooks: WorkspaceDiscoverOpenFoldersHooks = {},
): Promise<WorkspaceDiscoverOpenFoldersResult> {
  assertNotAborted(signal);
  const includeInitialized = params?.includeInitialized === true;
  const registryRead = readWorkspaceRegistry(hooks.registryPath);
  const rawCandidates =
    typeof hooks.openFolders === "function"
      ? await hooks.openFolders()
      : (hooks.openFolders ?? []);
  assertNotAborted(signal);

  const storageOptions = hooks.registryPath !== undefined ? { registryPath: hooks.registryPath } : {};
  const seen = new Set<string>();
  const folders: DiscoveredOpenFolder[] = [];

  for (const item of rawCandidates) {
    assertNotAborted(signal);
    const candidatePath = typeof item === "string" ? item : item?.folderPath;
    const source: DiscoveredOpenFolderSource =
      typeof item === "string" ? "other" : (item?.source ?? "other");
    const trimmed = trimmedString(candidatePath);
    if (trimmed === undefined) {
      continue;
    }
    const normalizedInput = normalizeWorkspaceKey(trimmed);
    if (normalizedInput.length === 0) {
      continue;
    }
    let stats: fs.Stats;
    try {
      stats = fs.statSync(normalizedInput);
    } catch {
      continue;
    }
    if (!stats.isDirectory()) {
      continue;
    }

    const resolvedLocation = resolveVaultLocation(normalizedInput, storageOptions);
    const canonicalProjectRoot = normalizeWorkspaceKey(
      resolvedLocation.projectRoot || resolveCanonicalProjectRoot(normalizedInput).projectRoot,
    );
    const dedupKey =
      resolvedLocation.canonicalProjectKey.length > 0
        ? resolvedLocation.canonicalProjectKey
        : canonicalProjectRoot;
    if (seen.has(dedupKey) || seen.has(canonicalProjectRoot)) {
      continue;
    }
    seen.add(dedupKey);
    seen.add(canonicalProjectRoot);
    seen.add(normalizedInput);

    const resolvedManagedVaultPath =
      resolvedLocation.mode === "managed-separate"
        ? normalizeWorkspaceKey(resolvedLocation.vaultRoot)
        : undefined;
    const registered = findCanonicalRegisteredWorkspace(
      registryRead.registry,
      canonicalProjectRoot,
      resolvedManagedVaultPath,
    );
    const hasManagedVault =
      (registered?.storageMode === "managed-separate" &&
        registered.managedVaultPath !== undefined &&
        hasOnboardingWorkspaceManifest(registered.managedVaultPath)) ||
      (resolvedLocation.mode === "managed-separate" &&
        hasOnboardingWorkspaceManifest(resolvedLocation.vaultRoot));
    const alreadyInitialized =
      hasOnboardingWorkspaceManifest(canonicalProjectRoot) || hasManagedVault;
    if (!includeInitialized && alreadyInitialized) {
      continue;
    }

    const matchedBackupVaultSlug = alreadyInitialized
      ? null
      : (hooks.matchedBackupSlugResolver?.(canonicalProjectRoot) ?? null);
    folders.push({
      folderPath: canonicalProjectRoot,
      displayName: deriveOnboardingProjectName(canonicalProjectRoot),
      source,
      alreadyInitialized,
      alreadyRegistered: registered !== null,
      isGitRepo: isOnboardingGitRepository(canonicalProjectRoot),
      hasExistingProjectSignals: hasExistingProjectFiles(canonicalProjectRoot, signal),
      ...(matchedBackupVaultSlug !== null ? { matchedBackupVaultSlug } : {}),
    });
  }

  const supportsNativePicker =
    typeof hooks.supportsNativePicker === "function"
      ? hooks.supportsNativePicker()
      : hooks.supportsNativePicker === true;

  return {
    folders,
    supportsNativePicker,
  };
}

/**
 * Invokes an injectable native OS folder picker callback or returns an honest unsupported signal (`D022` §3).
 */
export async function workspacePickFolder(
  params: WorkspacePickFolderParams = {},
  signal?: AbortSignal,
  hooks: WorkspacePickFolderHooks = {},
): Promise<WorkspacePickFolderResult> {
  assertNotAborted(signal);
  if (typeof hooks.pickFolder !== "function") {
    return {
      cancelled: false,
      folderPath: null,
      displayName: null,
      supportsNativePicker: false,
    };
  }
  const picked = await hooks.pickFolder(params, signal);
  assertNotAborted(signal);
  const trimmed = trimmedString(picked);
  if (trimmed === undefined) {
    return {
      cancelled: true,
      folderPath: null,
      displayName: null,
      supportsNativePicker: true,
    };
  }
  const normalized = normalizeWorkspaceKey(trimmed);
  return {
    cancelled: false,
    folderPath: normalized,
    displayName: deriveOnboardingProjectName(normalized),
    supportsNativePicker: true,
  };
}
