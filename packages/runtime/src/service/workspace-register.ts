/**
 * `workspace.register` Host RPC handler (`D012`, `D016`, `WOS-115`).
 *
 * Host-neutral non-DSH project registration: registers an existing WikiWiz vault OR adds an
 * uninitialized project directory for guided onboarding into `$WIKIWIZ_HOME/registry.json` with
 * zero host-specific home-directory coupling and zero SQLite sidecar creation.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  parseWorkspaceManifest,
  readVaultSnapshot,
  serializeWorkspaceManifest,
} from "@wikiwiz/core";
import type { VaultSnapshot, WorkspaceBoundaryMode, WorkspaceManifest } from "@wikiwiz/core";

import { createUninitializedWorkspaceSummary } from "../contracts.js";
import type {
  WorkspaceRegisterParams,
  WorkspaceRegisterResult,
  WorkspaceRenameParams,
  WorkspaceRenameResult,
  WorkspaceSummary,
  WorkspaceUnregisterParams,
  WorkspaceUnregisterResult,
} from "../contracts.js";
import { internalError, notFound, validationError } from "../errors.js";
import { deriveOnboardingProjectName, hasOnboardingWorkspaceManifest } from "../onboarding.js";
import { assertNotAborted } from "../runtime.js";
import { resolveCanonicalProjectRoot, resolveVaultLocation } from "../vault.js";
import {
  DEFAULT_SILO_ID,
  WORKSPACE_MANIFEST_RELATIVE_PATH,
  findRegisteredWorkspace,
  findRegisteredWorkspaceById,
  isSameWorkspaceRoot,
  normalizeWorkspaceKey,
  readWorkspaceManifestIdentity,
  readWorkspaceRegistry,
  removeRegistryWorkspace,
  renameRegistryWorkspace,
  resolveActiveSiloId,
  resolveManifestBoundaryMode,
  upsertRegistryWorkspace,
  writeWorkspaceRegistry,
} from "../workspace-registry.js";
import type { WorkspaceRegistry, WorkspaceRegistryWorkspace } from "../workspace-registry.js";
import { slugifyOnboardingWorkspaceId } from "./onboarding.js";
import { findCanonicalRegisteredWorkspace, resolveVaultPathReference } from "./workspace.js";

/** Injectable `D012` registry options for {@link workspaceRegister} (zero host-env reads). */
export interface WorkspaceRegisterOptions {
  readonly registryPath?: string;
  readonly dshSiloHint?: string | null;
}

function expandTildePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") {
    return path.resolve(os.homedir());
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.resolve(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

function requireWorkspacePath(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError("workspace.register requires a non-empty `workspacePath` directory.", {
      workspacePath: value,
    });
  }
  const resolved = expandTildePath(value);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolved);
  } catch {
    throw notFound(
      `workspace.register cannot register "${resolved}": the directory does not exist.`,
      { workspacePath: resolved },
    );
  }
  if (!stats.isDirectory()) {
    throw validationError(`workspace.register path "${resolved}" is not a directory.`, {
      workspacePath: resolved,
    });
  }
  return normalizeWorkspaceKey(resolved);
}

function optionalNonEmptyText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError(`workspace.register \`${field}\` must be a non-empty string.`, {
      [field]: value,
    });
  }
  return value.trim();
}

/**
 * Registers an existing WikiWiz vault or uninitialized project folder in
 * `$WIKIWIZ_HOME/registry.json` (`D012`, `D016`) without opening SQLite sidecars or requiring DSH.
 */
export function workspaceRegister(
  params: WorkspaceRegisterParams,
  signal?: AbortSignal,
  options?: WorkspaceRegisterOptions,
): WorkspaceRegisterResult {
  assertNotAborted(signal);
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw validationError("workspace.register requires a params object.");
  }

  const requestedPath = requireWorkspacePath(params.workspacePath);
  const nameOverride = optionalNonEmptyText(params.name, "name");
  const siloIdOverride = optionalNonEmptyText(params.siloId, "siloId");
  const collectionIdOverride = optionalNonEmptyText(params.collectionId, "collectionId");
  assertNotAborted(signal);

  const storageOptions = options?.registryPath !== undefined ? { registryPath: options.registryPath } : {};
  const location = resolveVaultLocation(requestedPath, storageOptions);
  const canonicalPath = normalizeWorkspaceKey(
    location.projectRoot || resolveCanonicalProjectRoot(requestedPath).projectRoot,
  );
  const resolvedManagedVaultPath =
    location.mode === "managed-separate"
      ? normalizeWorkspaceKey(location.vaultRoot)
      : undefined;
  const hasInRepoManifest = hasOnboardingWorkspaceManifest(canonicalPath);
  const hasManagedManifest =
    location.mode === "managed-separate" && hasOnboardingWorkspaceManifest(location.vaultRoot);
  const alreadyInitialized = hasInRepoManifest || hasManagedManifest;
  const vaultRoot = hasInRepoManifest
    ? canonicalPath
    : hasManagedManifest
      ? location.vaultRoot
      : canonicalPath;
  const read = readWorkspaceRegistry(options?.registryPath);
  const existing = findCanonicalRegisteredWorkspace(
    read.registry,
    canonicalPath,
    resolvedManagedVaultPath,
  );

  let workspaceId: string;
  let displayName: string;
  let siloId: string;
  let collectionId: string | undefined;
  let summary: WorkspaceSummary;

  if (alreadyInitialized) {
    const identity = readWorkspaceManifestIdentity(vaultRoot);
    let snapshot: VaultSnapshot | null = null;
    try {
      snapshot = readVaultSnapshot({
        workspaceRoot: vaultRoot,
        mode: "worktree",
        includeInherited: false,
        includePeers: false,
      });
    } catch {
      snapshot = null;
    }
    assertNotAborted(signal);

    displayName =
      nameOverride ??
      identity?.name ??
      existing?.name ??
      deriveOnboardingProjectName(canonicalPath);
    workspaceId =
      identity?.workspaceId ?? existing?.workspaceId ?? slugifyOnboardingWorkspaceId(displayName);
    siloId = resolveActiveSiloId({
      ...(siloIdOverride !== undefined
        ? { explicitSiloId: siloIdOverride }
        : identity?.siloId !== undefined
          ? { explicitSiloId: identity.siloId }
          : {}),
      ...(existing !== null ? { registrySiloId: existing.siloId } : {}),
      dshSiloHint: options?.dshSiloHint ?? null,
    });
    collectionId = collectionIdOverride ?? identity?.collectionId ?? existing?.collectionId;

    const collectionName =
      collectionId === undefined
        ? undefined
        : read.registry.collections.find((entry) => entry.collectionId === collectionId)?.name;

    if (snapshot !== null) {
      let nodeCount = 0;
      let needsReviewCount = 0;
      for (const node of snapshot.nodes) {
        if (!node.provenance.inherited) {
          nodeCount += 1;
          if (node.needsReview === true) {
            needsReviewCount += 1;
          }
        }
      }
      const boundaryMode = resolveManifestBoundaryMode(snapshot.manifest);
      const inheritsFrom = snapshot.manifest.workspace.inheritsFrom?.trim();
      summary = {
        workspaceId: snapshot.manifest.workspace.id,
        name: displayName,
        role: snapshot.manifest.workspace.role,
        workspacePath: canonicalPath,
        canonicalRef: snapshot.manifest.storage.canonicalRef,
        commitSha: snapshot.commitSha,
        ...(inheritsFrom !== undefined && inheritsFrom.length > 0 ? { inheritsFrom } : {}),
        inheritedCommitSha: snapshot.inheritedCommitSha,
        nodeCount,
        inheritedNodeCount: 0,
        pendingProposalCount: 0,
        needsReviewCount,
        unresolvedMissCount: 0,
        boundaryMode,
        siloId,
        ...(collectionId !== undefined ? { collectionId } : {}),
        ...(collectionName !== undefined ? { collectionName } : {}),
        peerNodeCount: 0,
      };
    } else {
      summary = {
        ...createUninitializedWorkspaceSummary({
          workspacePath: canonicalPath,
          workspaceId,
          name: displayName,
        }),
        role: identity?.role ?? "product-workspace",
        boundaryMode: identity?.boundaryMode ?? "walled-garden",
        siloId,
        ...(collectionId !== undefined ? { collectionId } : {}),
        ...(collectionName !== undefined ? { collectionName } : {}),
      };
    }
  } else {
    displayName = nameOverride ?? existing?.name ?? deriveOnboardingProjectName(canonicalPath);
    workspaceId = existing?.workspaceId ?? slugifyOnboardingWorkspaceId(displayName);
    siloId = resolveActiveSiloId({
      ...(siloIdOverride !== undefined ? { explicitSiloId: siloIdOverride } : {}),
      ...(existing !== null ? { registrySiloId: existing.siloId } : {}),
      dshSiloHint: options?.dshSiloHint ?? null,
    });
    collectionId = collectionIdOverride ?? existing?.collectionId;
    const collectionName =
      collectionId === undefined
        ? undefined
        : read.registry.collections.find((entry) => entry.collectionId === collectionId)?.name;

    summary = {
      ...createUninitializedWorkspaceSummary({
        workspacePath: canonicalPath,
        workspaceId,
        name: displayName,
      }),
      boundaryMode: "walled-garden",
      siloId: siloId || DEFAULT_SILO_ID,
      ...(collectionId !== undefined ? { collectionId } : {}),
      ...(collectionName !== undefined ? { collectionName } : {}),
    };
  }

  const storageMode =
    existing?.storageMode ?? (hasManagedManifest ? "managed-separate" : undefined);
  const managedVaultPath =
    existing?.managedVaultPath ?? (hasManagedManifest ? location.vaultRoot : undefined);
  const normalizedManagedKey =
    managedVaultPath !== undefined ? normalizeWorkspaceKey(managedVaultPath) : undefined;
  const dedupedWorkspaces = read.registry.workspaces.filter((entry) => {
    if (entry.workspacePath === canonicalPath) {
      return true;
    }
    const entryCanonical = normalizeWorkspaceKey(
      resolveCanonicalProjectRoot(entry.workspacePath).projectRoot,
    );
    if (entryCanonical === canonicalPath) {
      return false;
    }
    if (
      normalizedManagedKey !== undefined &&
      entry.managedVaultPath !== undefined &&
      normalizeWorkspaceKey(entry.managedVaultPath) === normalizedManagedKey
    ) {
      return false;
    }
    return true;
  });
  const baseRegistry: WorkspaceRegistry = {
    ...read.registry,
    workspaces: dedupedWorkspaces,
  };
  const updated = upsertRegistryWorkspace(baseRegistry, {
    workspaceId,
    workspacePath: canonicalPath,
    siloId,
    ...(collectionId !== undefined ? { collectionId } : {}),
    name: displayName,
    ...(storageMode !== undefined ? { storageMode } : {}),
    ...(managedVaultPath !== undefined ? { managedVaultPath } : {}),
  });
  const writtenPath = writeWorkspaceRegistry(updated, read.registryPath);

  return {
    registered: true,
    alreadyInitialized,
    workspace: summary,
    registryPath: writtenPath,
  };
}

/** Injectable options for {@link workspaceRename} and {@link workspaceUnregister}. */
export interface WorkspaceLifecycleOptions extends WorkspaceRegisterOptions {
  readonly refreshRuntime?: (workspacePath: string) => unknown;
}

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

function resolveVaultConfigRoot(
  workspacePath: string,
  registered: WorkspaceRegistryWorkspace | null,
  registryPath?: string,
): string | null {
  if (hasOnboardingWorkspaceManifest(workspacePath)) {
    return workspacePath;
  }
  if (
    registered?.managedVaultPath !== undefined &&
    hasOnboardingWorkspaceManifest(registered.managedVaultPath)
  ) {
    return registered.managedVaultPath;
  }
  const location = resolveVaultLocation(
    workspacePath,
    registryPath !== undefined ? { registryPath } : {},
  );
  if (
    location.mode === "managed-separate" &&
    hasOnboardingWorkspaceManifest(location.vaultRoot)
  ) {
    return location.vaultRoot;
  }
  return null;
}

function buildRegistryEntrySummary(
  entry: WorkspaceRegistryWorkspace,
  registry: WorkspaceRegistry,
  dshSiloHint?: string | null,
): WorkspaceSummary {
  const vaultRoot = resolveVaultConfigRoot(entry.workspacePath, entry);
  if (vaultRoot !== null) {
    const identity = readWorkspaceManifestIdentity(vaultRoot);
    let snapshot: VaultSnapshot | null = null;
    try {
      snapshot = readVaultSnapshot({
        workspaceRoot: vaultRoot,
        mode: "worktree",
        includeInherited: false,
        includePeers: false,
      });
    } catch {
      snapshot = null;
    }
    const displayName = entry.name ?? identity?.name ?? deriveOnboardingProjectName(entry.workspacePath);
    const siloId = resolveActiveSiloId({
      ...(identity?.siloId !== undefined ? { explicitSiloId: identity.siloId } : {}),
      registrySiloId: entry.siloId,
      dshSiloHint: dshSiloHint ?? null,
    });
    const collectionId = identity?.collectionId ?? entry.collectionId;
    const collectionName =
      collectionId === undefined
        ? undefined
        : registry.collections.find((c) => c.collectionId === collectionId)?.name;

    if (snapshot !== null) {
      let nodeCount = 0;
      let needsReviewCount = 0;
      for (const node of snapshot.nodes) {
        if (!node.provenance.inherited) {
          nodeCount += 1;
          if (node.needsReview === true) {
            needsReviewCount += 1;
          }
        }
      }
      const inheritsFrom = snapshot.manifest.workspace.inheritsFrom?.trim();
      return {
        workspaceId: snapshot.manifest.workspace.id,
        name: displayName,
        role: snapshot.manifest.workspace.role,
        workspacePath: entry.workspacePath,
        canonicalRef: snapshot.manifest.storage.canonicalRef,
        commitSha: snapshot.commitSha,
        ...(inheritsFrom !== undefined && inheritsFrom.length > 0 ? { inheritsFrom } : {}),
        inheritedCommitSha: snapshot.inheritedCommitSha,
        nodeCount,
        inheritedNodeCount: 0,
        pendingProposalCount: 0,
        needsReviewCount,
        unresolvedMissCount: 0,
        boundaryMode: resolveManifestBoundaryMode(snapshot.manifest),
        siloId,
        ...(collectionId !== undefined ? { collectionId } : {}),
        ...(collectionName !== undefined ? { collectionName } : {}),
        ...(snapshot.manifest.connections !== undefined && snapshot.manifest.connections.length > 0
          ? { connections: snapshot.manifest.connections }
          : {}),
      };
    }
  }

  return {
    ...createUninitializedWorkspaceSummary({
      workspacePath: entry.workspacePath,
      workspaceId: entry.workspaceId,
      name: entry.name ?? deriveOnboardingProjectName(entry.workspacePath),
    }),
    boundaryMode: "walled-garden",
    siloId: entry.siloId || DEFAULT_SILO_ID,
    ...(entry.collectionId !== undefined ? { collectionId: entry.collectionId } : {}),
  };
}

/**
 * Renames a workspace display label in `$WIKIWIZ_HOME/registry.json` and `.wikiwiz/config.yaml`
 * while keeping canonical `workspace.id` intact (`D022` §2).
 */
export function workspaceRename(
  params: WorkspaceRenameParams,
  signal?: AbortSignal,
  options?: WorkspaceLifecycleOptions,
): WorkspaceRenameResult {
  assertNotAborted(signal);
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw validationError("workspace.rename requires a params object.");
  }
  const newName = optionalNonEmptyText(params.name, "name");
  if (newName === undefined) {
    throw validationError("workspace.rename requires a non-empty `name`.", { name: params.name });
  }

  const read = readWorkspaceRegistry(options?.registryPath);
  const rawPath = optionalNonEmptyText(params.workspacePath, "workspacePath");
  const rawId = optionalNonEmptyText(params.workspaceId, "workspaceId");

  let registered: WorkspaceRegistryWorkspace | null = null;
  let canonicalPath: string | undefined;
  if (rawPath !== undefined) {
    canonicalPath = normalizeWorkspaceKey(expandTildePath(rawPath));
    registered = findRegisteredWorkspace(read.registry, canonicalPath);
  }
  if (registered === null && rawId !== undefined) {
    registered = findRegisteredWorkspaceById(read.registry, rawId);
    if (registered !== null && canonicalPath === undefined) {
      canonicalPath = registered.workspacePath;
    }
  }

  if (canonicalPath === undefined) {
    throw notFound(
      rawId !== undefined
        ? `workspace.rename could not find registered workspace "${rawId}".`
        : "workspace.rename requires `workspacePath` or a registered `workspaceId`.",
      { workspaceId: rawId, workspacePath: rawPath },
    );
  }

  const vaultRoot = resolveVaultConfigRoot(canonicalPath, registered, options?.registryPath);
  if (vaultRoot === null && registered === null && !fs.existsSync(canonicalPath)) {
    throw notFound(`workspace.rename target "${canonicalPath}" does not exist.`, {
      workspacePath: canonicalPath,
    });
  }

  let workspaceId = registered?.workspaceId;
  let previousName = registered?.name ?? deriveOnboardingProjectName(canonicalPath);
  let updatedConfigPath: string | undefined;

  if (vaultRoot !== null) {
    const configPath = path.join(vaultRoot, WORKSPACE_MANIFEST_RELATIVE_PATH);
    const rawManifest = fs.readFileSync(configPath, "utf8");
    const parsed = parseWorkspaceManifest(rawManifest, {
      relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH,
    });
    if (parsed.manifest === null) {
      throw validationError("workspace.rename could not parse workspace manifest.", {
        configPath,
        diagnostics: parsed.diagnostics,
      });
    }
    workspaceId = parsed.manifest.workspace.id;
    previousName = parsed.manifest.workspace.name;
    const nextManifest: WorkspaceManifest = {
      ...parsed.manifest,
      workspace: {
        ...parsed.manifest.workspace,
        name: newName,
      },
    };
    try {
      writeFileAtomic(configPath, serializeWorkspaceManifest(nextManifest));
      updatedConfigPath = configPath;
    } catch (error) {
      throw internalError("workspace.rename could not update workspace manifest.", {
        configPath,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const finalWorkspaceId = workspaceId ?? slugifyOnboardingWorkspaceId(previousName);

  // Best-effort refresh of `targetWorkspaceName` in peer manifests referencing this workspace ID.
  for (const peerEntry of read.registry.workspaces) {
    if (isSameWorkspaceRoot(peerEntry.workspacePath, canonicalPath)) {
      continue;
    }
    const peerVaultRoot = resolveVaultConfigRoot(
      peerEntry.workspacePath,
      peerEntry,
      options?.registryPath,
    );
    if (peerVaultRoot === null) {
      continue;
    }
    try {
      const peerConfigPath = path.join(peerVaultRoot, WORKSPACE_MANIFEST_RELATIVE_PATH);
      const parsedPeer = parseWorkspaceManifest(fs.readFileSync(peerConfigPath, "utf8"), {
        relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH,
      });
      if (parsedPeer.manifest?.connections?.some((edge) => edge.targetWorkspaceId === finalWorkspaceId)) {
        const updatedPeer: WorkspaceManifest = {
          ...parsedPeer.manifest,
          connections: parsedPeer.manifest.connections.map((edge) =>
            edge.targetWorkspaceId === finalWorkspaceId
              ? { ...edge, targetWorkspaceName: newName }
              : edge,
          ),
        };
        writeFileAtomic(peerConfigPath, serializeWorkspaceManifest(updatedPeer));
      }
    } catch {
      // Best-effort metadata sync; never block rename.
    }
  }

  let nextRegistry =
    registered !== null
      ? renameRegistryWorkspace(read.registry, {
          workspacePath: canonicalPath,
          name: newName,
        })
      : upsertRegistryWorkspace(read.registry, {
          workspaceId: finalWorkspaceId,
          workspacePath: canonicalPath,
          siloId: resolveActiveSiloId({ dshSiloHint: options?.dshSiloHint ?? null }),
          name: newName,
        });
  const registryPath = writeWorkspaceRegistry(nextRegistry, read.registryPath);

  if (options?.refreshRuntime !== undefined) {
    try {
      options.refreshRuntime(canonicalPath);
    } catch {
      // Refresh is best-effort after durable rename.
    }
  }

  const updatedEntry = findRegisteredWorkspace(nextRegistry, canonicalPath)!;
  const summary = buildRegistryEntrySummary(updatedEntry, nextRegistry, options?.dshSiloHint);

  return {
    workspaceId: finalWorkspaceId,
    previousName,
    name: newName,
    workspace: summary,
    ...(updatedConfigPath !== undefined ? { updatedConfigPath } : {}),
    registryPath,
  };
}

/**
 * Unlists a workspace from `$WIKIWIZ_HOME/registry.json` and cleans up connection edges
 * referencing it. Strictly non-destructive: NEVER deletes project or wiki files (`D022` §2).
 */
export function workspaceUnregister(
  params: WorkspaceUnregisterParams,
  signal?: AbortSignal,
  options?: WorkspaceLifecycleOptions,
): WorkspaceUnregisterResult {
  assertNotAborted(signal);
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw validationError("workspace.unregister requires a params object.");
  }
  const rawPath = optionalNonEmptyText(params.workspacePath, "workspacePath");
  const rawId = optionalNonEmptyText(params.workspaceId, "workspaceId");
  if (rawPath === undefined && rawId === undefined) {
    throw validationError("workspace.unregister requires `workspacePath` or `workspaceId`.");
  }

  const read = readWorkspaceRegistry(options?.registryPath);
  let targetEntry: WorkspaceRegistryWorkspace | null = null;
  let canonicalPath: string | undefined;

  if (rawPath !== undefined) {
    canonicalPath = normalizeWorkspaceKey(expandTildePath(rawPath));
    targetEntry = findRegisteredWorkspace(read.registry, canonicalPath);
  }
  if (targetEntry === null && rawId !== undefined) {
    targetEntry = findRegisteredWorkspaceById(read.registry, rawId);
    if (targetEntry !== null && canonicalPath === undefined) {
      canonicalPath = targetEntry.workspacePath;
    }
  }

  if (canonicalPath === undefined) {
    throw notFound(`workspace.unregister could not find workspace "${rawId}".`, {
      workspaceId: rawId,
    });
  }

  const workspaceId =
    targetEntry?.workspaceId ??
    readWorkspaceManifestIdentity(canonicalPath)?.workspaceId ??
    rawId ??
    slugifyOnboardingWorkspaceId(path.basename(canonicalPath));

  const wasRegistered = targetEntry !== null;
  const nextRegistry = wasRegistered
    ? removeRegistryWorkspace(read.registry, canonicalPath)
    : read.registry;
  const registryPath = wasRegistered
    ? writeWorkspaceRegistry(nextRegistry, read.registryPath)
    : read.registryPath;

  const unregisteredVaultRoot = resolveVaultConfigRoot(
    canonicalPath,
    targetEntry,
    options?.registryPath,
  );
  const matchesUnregisteredTarget = (candidatePath: string): boolean =>
    isSameWorkspaceRoot(candidatePath, canonicalPath) ||
    (unregisteredVaultRoot !== null && isSameWorkspaceRoot(candidatePath, unregisteredVaultRoot));

  // Clean up active connection edges on remaining registered vaults referencing the removed workspace
  // (strictly metadata-only; never deletes any wiki or project directory).
  let removedConnectionCount = 0;
  for (const remaining of nextRegistry.workspaces) {
    const remainingVaultRoot = resolveVaultConfigRoot(
      remaining.workspacePath,
      remaining,
      options?.registryPath,
    );
    if (remainingVaultRoot === null) {
      continue;
    }
    try {
      const configPath = path.join(remainingVaultRoot, WORKSPACE_MANIFEST_RELATIVE_PATH);
      const parsed = parseWorkspaceManifest(fs.readFileSync(configPath, "utf8"), {
        relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH,
      });
      const manifest = parsed.manifest;
      if (manifest === null) {
        continue;
      }

      const prevConnections = manifest.connections ?? [];
      const filteredConnections = prevConnections.filter((edge) => {
        const matchesId = edge.targetWorkspaceId === workspaceId;
        const matchesPath =
          edge.targetWorkspacePath !== undefined &&
          matchesUnregisteredTarget(
            resolveVaultPathReference(remainingVaultRoot, edge.targetWorkspacePath),
          );
        return !matchesId && !matchesPath;
      });
      const removedFromConnections = prevConnections.length - filteredConnections.length;

      const prevPeers = manifest.workspace.peers ?? [];
      const filteredPeers = prevPeers.filter((peerRef) => {
        const resolved = resolveVaultPathReference(remainingVaultRoot, peerRef);
        return !matchesUnregisteredTarget(resolved);
      });
      const removedFromPeers = prevPeers.length - filteredPeers.length;

      const prevInheritsFrom = manifest.workspace.inheritsFrom?.trim();
      const shouldClearInheritsFrom =
        prevInheritsFrom !== undefined &&
        prevInheritsFrom.length > 0 &&
        matchesUnregisteredTarget(resolveVaultPathReference(remainingVaultRoot, prevInheritsFrom));
      const removedFromInherits = shouldClearInheritsFrom ? 1 : 0;

      if (removedFromConnections > 0 || removedFromPeers > 0 || removedFromInherits > 0) {
        removedConnectionCount += Math.max(
          removedFromConnections,
          removedFromPeers,
          removedFromInherits,
        );
        const nextInheritsFrom = shouldClearInheritsFrom ? undefined : prevInheritsFrom;
        const nextBoundaryMode: WorkspaceBoundaryMode =
          filteredPeers.length > 0
            ? "peers"
            : nextInheritsFrom !== undefined && nextInheritsFrom.length > 0
              ? "inherits"
              : "walled-garden";
        const { connections: _c, ...rest } = manifest;
        const { peers: _p, inheritsFrom: _i, ...restWorkspace } = manifest.workspace;
        const nextManifest: WorkspaceManifest = {
          ...rest,
          workspace: {
            ...restWorkspace,
            boundaryMode: nextBoundaryMode,
            ...(nextInheritsFrom !== undefined && nextInheritsFrom.length > 0
              ? { inheritsFrom: nextInheritsFrom }
              : {}),
            ...(filteredPeers.length > 0 ? { peers: filteredPeers } : {}),
          },
          ...(filteredConnections.length > 0 ? { connections: filteredConnections } : {}),
        };
        writeFileAtomic(configPath, serializeWorkspaceManifest(nextManifest));
        options?.refreshRuntime?.(remaining.workspacePath);
      }
    } catch {
      // Best-effort connection cleanup across sibling vaults.
    }
  }

  const nextEntry = nextRegistry.workspaces[0];
  const nextWorkspace =
    nextEntry !== undefined
      ? buildRegistryEntrySummary(nextEntry, nextRegistry, options?.dshSiloHint)
      : null;

  return {
    unregistered: wasRegistered,
    workspaceId,
    workspacePath: canonicalPath,
    deletedFiles: false,
    removedConnectionCount,
    nextWorkspace,
    registryPath,
  };
}
