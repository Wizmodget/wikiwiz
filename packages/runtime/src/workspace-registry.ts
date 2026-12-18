/**
 * Host-Neutral Workspace Silo & Collection Registry (`D012`, `WOS-78` / `WOS-83`).
 *
 * One JSON document at `$WIKIWIZ_HOME/registry.json` (defaulting to `~/.wikiwiz/registry.json`,
 * the locked `silo_registry_default_relpath=.wikiwiz/registry.json` invariant) records the user's
 * Life Silos (`work` / `personal` / `school`), the Organizations / Collections inside each Silo, and
 * every registered workspace root with its Silo/Collection membership.
 *
 * **Why this module reads no environment variable.** `D012` protects the multi-harness extraction
 * seam (`@wikiwiz/runtime` / `@wikiwiz/mcp` / `.vsix`): `service/workspace.ts` and `runtime.ts` must
 * work byte-for-byte identically in every host. A harness that knows its own home directory
 * convention passes an optional `siloId` *hint* in as plain data (see
 * {@link resolveActiveSiloId}); nothing here inspects the environment.
 *
 * **Durability.** Every write is a temp-file + `rename` swap in the registry's own directory, so a
 * crash mid-write can never leave a half-written registry. Reads never throw: a missing file, an
 * unreadable file, and a corrupt/invalid JSON document all degrade to an empty registry (the
 * caller keeps working in a single default Silo), and the writer quarantines the corrupt bytes as
 * `registry.json.corrupt` before replacing them so a user's hand-edited file is recoverable.
 *
 * Reads are always merged field-by-field through {@link parseWorkspaceRegistry}, so a future
 * registry version that adds fields cannot make an older Host lose the Silo list entirely.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  WORKSPACE_BOUNDARY_MODES,
  isStorageMode,
  parseWorkspaceManifest,
  resolveEffectiveBoundaryMode,
} from "@wikiwiz/core";
import type { StorageMode, VaultRole, WorkspaceBoundaryMode, WorkspaceManifest } from "@wikiwiz/core";

import type {
  WikiWizCollectionSummary,
  WikiWizSiloSummary,
} from "./contracts.js";

/** Environment variable overriding the WikiWiz Home directory (`D012`). */
export const WIKIWIZ_HOME_ENV_VAR = "WIKIWIZ_HOME" as const;

/** Default WikiWiz Home basename under the user's home directory. */
export const DEFAULT_WIKIWIZ_HOME_DIRNAME = ".wikiwiz" as const;

/** Locked registry filename inside `$WIKIWIZ_HOME` (`silo_registry_default_relpath`). */
export const WORKSPACE_REGISTRY_FILENAME = "registry.json" as const;

import { WORKSPACE_MANIFEST_RELATIVE_PATH } from "./vault.js";

export { WORKSPACE_MANIFEST_RELATIVE_PATH };


/** On-disk registry schema version written by this Host (forward-compatible integer). */
export const WORKSPACE_REGISTRY_VERSION = 1 as const;

/** Silo that owns every workspace whose membership was never made explicit. */
export const DEFAULT_SILO_ID = "default" as const;

/** Display name of {@link DEFAULT_SILO_ID}. */
export const DEFAULT_SILO_NAME = "Default" as const;

/** Suffix appended to a corrupt registry before it is replaced. */
const CORRUPT_REGISTRY_SUFFIX = ".corrupt" as const;

/** One named Life Silo (`work` / `personal` / `school`). */
export interface WorkspaceRegistrySilo {
  readonly siloId: string;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One Organization / Collection inside a Silo, optionally pinned to a parent vault on disk. */
export interface WorkspaceRegistryCollection {
  readonly collectionId: string;
  readonly siloId: string;
  readonly name: string;
  readonly parentVaultPath?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One registered workspace root plus its Silo / Collection membership. */
export interface WorkspaceRegistryWorkspace {
  readonly workspaceId: string;
  readonly workspacePath: string;
  readonly siloId: string;
  readonly collectionId?: string;
  readonly name?: string;
  readonly storageMode?: StorageMode;
  readonly managedVaultPath?: string;
  readonly updatedAt: string;
}

/** The whole `$WIKIWIZ_HOME/registry.json` document (always canonically sorted). */
export interface WorkspaceRegistry {
  readonly version: number;
  readonly silos: readonly WorkspaceRegistrySilo[];
  readonly collections: readonly WorkspaceRegistryCollection[];
  readonly workspaces: readonly WorkspaceRegistryWorkspace[];
}

/** Outcome of one defensive registry read. */
export interface WorkspaceRegistryReadResult {
  /** Absolute `registry.json` path that was read (or would be written). */
  readonly registryPath: string;
  /** `$WIKIWIZ_HOME` directory itself. */
  readonly homeDir: string;
  /** Parsed registry; an empty registry when the file is missing or unreadable. */
  readonly registry: WorkspaceRegistry;
  /** `true` when a regular file existed at {@link registryPath}. */
  readonly existed: boolean;
  /** `true` when the file existed but could not be parsed into a registry. */
  readonly corrupt: boolean;
}

/** Subset of a workspace manifest the boundary/silo surface needs (`D012`). */
export interface WorkspaceManifestIdentity {
  readonly workspaceId: string;
  readonly name: string;
  readonly role: VaultRole;
  readonly boundaryMode: WorkspaceBoundaryMode;
  readonly siloId?: string;
  readonly collectionId?: string;
  readonly inheritsFrom?: string;
  readonly peers?: readonly string[];
  readonly manifest: WorkspaceManifest;
}

/** UTF-16 code-unit comparison; deterministic across locales (never `localeCompare`). */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function trimmedOrUndefined(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Resolves the WikiWiz Home directory (`$WIKIWIZ_HOME`, defaulting to `~/.wikiwiz`).
 *
 * A blank or non-string environment value is ignored rather than treated as `/`.
 */
export function resolveWikiWizHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = trimmedOrUndefined(env[WIKIWIZ_HOME_ENV_VAR]);
  if (fromEnv !== undefined) {
    return path.resolve(fromEnv);
  }
  return path.join(os.homedir(), DEFAULT_WIKIWIZ_HOME_DIRNAME);
}

/** Resolves the absolute `registry.json` path for a (or the default) WikiWiz Home directory. */
export function resolveWorkspaceRegistryPath(homeDir?: string): string {
  const resolvedHome =
    typeof homeDir === "string" && homeDir.trim().length > 0
      ? path.resolve(homeDir.trim())
      : resolveWikiWizHomeDir();
  return path.join(resolvedHome, WORKSPACE_REGISTRY_FILENAME);
}

/** The canonical empty registry (no Silos, no Collections, no registered workspaces). */
export function emptyWorkspaceRegistry(): WorkspaceRegistry {
  return { version: WORKSPACE_REGISTRY_VERSION, silos: [], collections: [], workspaces: [] };
}

/**
 * Parses one already-JSON-parsed registry document defensively.
 *
 * Unknown/invalid entries are dropped individually, so one hostile row can never discard the whole
 * document. Returns `null` only when the top-level value is not an object at all.
 */
function parseWorkspaceRegistry(raw: unknown): WorkspaceRegistry | null {
  if (!isRecord(raw)) {
    return null;
  }
  const nowMarker = "";
  const silos: WorkspaceRegistrySilo[] = [];
  const collections: WorkspaceRegistryCollection[] = [];
  const workspaces: WorkspaceRegistryWorkspace[] = [];

  for (const entry of Array.isArray(raw["silos"]) ? raw["silos"] : []) {
    if (!isRecord(entry)) {
      continue;
    }
    const siloId = trimmedOrUndefined(entry["siloId"]);
    if (siloId === undefined) {
      continue;
    }
    silos.push({
      siloId,
      name: trimmedOrUndefined(entry["name"]) ?? siloId,
      createdAt: trimmedOrUndefined(entry["createdAt"]) ?? nowMarker,
      updatedAt: trimmedOrUndefined(entry["updatedAt"]) ?? nowMarker,
    });
  }

  for (const entry of Array.isArray(raw["collections"]) ? raw["collections"] : []) {
    if (!isRecord(entry)) {
      continue;
    }
    const collectionId = trimmedOrUndefined(entry["collectionId"]);
    const siloId = trimmedOrUndefined(entry["siloId"]);
    if (collectionId === undefined || siloId === undefined) {
      continue;
    }
    const parentVaultPath = trimmedOrUndefined(entry["parentVaultPath"]);
    collections.push({
      collectionId,
      siloId,
      name: trimmedOrUndefined(entry["name"]) ?? collectionId,
      ...(parentVaultPath !== undefined ? { parentVaultPath } : {}),
      createdAt: trimmedOrUndefined(entry["createdAt"]) ?? nowMarker,
      updatedAt: trimmedOrUndefined(entry["updatedAt"]) ?? nowMarker,
    });
  }

  for (const entry of Array.isArray(raw["workspaces"]) ? raw["workspaces"] : []) {
    if (!isRecord(entry)) {
      continue;
    }
    const workspaceId = trimmedOrUndefined(entry["workspaceId"]);
    const workspacePath = trimmedOrUndefined(entry["workspacePath"]);
    if (workspaceId === undefined || workspacePath === undefined) {
      continue;
    }
    const siloId = trimmedOrUndefined(entry["siloId"]) ?? DEFAULT_SILO_ID;
    const collectionId = trimmedOrUndefined(entry["collectionId"]);
    const name = trimmedOrUndefined(entry["name"]);
    const storageMode = isStorageMode(entry["storageMode"]) ? entry["storageMode"] : undefined;
    const managedVaultPath = trimmedOrUndefined(entry["managedVaultPath"]);
    workspaces.push({
      workspaceId,
      workspacePath: normalizeWorkspaceKey(workspacePath),
      siloId,
      ...(collectionId !== undefined ? { collectionId } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(storageMode !== undefined ? { storageMode } : {}),
      ...(managedVaultPath !== undefined
        ? { managedVaultPath: normalizeWorkspaceKey(managedVaultPath) }
        : {}),
      updatedAt: trimmedOrUndefined(entry["updatedAt"]) ?? nowMarker,
    });
  }

  const versionValue = raw["version"];
  const version =
    typeof versionValue === "number" && Number.isFinite(versionValue) && versionValue > 0
      ? Math.trunc(versionValue)
      : WORKSPACE_REGISTRY_VERSION;

  return canonicalizeWorkspaceRegistry({ version, silos, collections, workspaces });
}

/**
 * Sorts and de-duplicates every registry collection so repeated writes converge on one
 * byte-identical document (last write wins for duplicate IDs, keyed by ID).
 */
export function canonicalizeWorkspaceRegistry(registry: WorkspaceRegistry): WorkspaceRegistry {
  const siloById = new Map<string, WorkspaceRegistrySilo>();
  for (const silo of registry.silos) {
    siloById.set(silo.siloId, { ...silo, name: silo.name.trim() || silo.siloId });
  }
  const collectionById = new Map<string, WorkspaceRegistryCollection>();
  for (const collection of registry.collections) {
    collectionById.set(collection.collectionId, {
      ...collection,
      name: collection.name.trim() || collection.collectionId,
    });
  }
  const workspaceByPath = new Map<string, WorkspaceRegistryWorkspace>();
  for (const workspace of registry.workspaces) {
    workspaceByPath.set(normalizeWorkspaceKey(workspace.workspacePath), {
      ...workspace,
      workspacePath: normalizeWorkspaceKey(workspace.workspacePath),
      siloId: workspace.siloId.trim() || DEFAULT_SILO_ID,
    });
  }
  return {
    version:
      Number.isFinite(registry.version) && registry.version > 0
        ? Math.trunc(registry.version)
        : WORKSPACE_REGISTRY_VERSION,
    silos: [...siloById.values()].sort((left, right) =>
      compareCodeUnits(left.siloId, right.siloId),
    ),
    collections: [...collectionById.values()].sort((left, right) =>
      compareCodeUnits(left.collectionId, right.collectionId),
    ),
    workspaces: [...workspaceByPath.values()].sort((left, right) =>
      compareCodeUnits(left.workspacePath, right.workspacePath),
    ),
  };
}

/**
 * Canonical comparison key for a workspace root: `realpath` when the directory exists, otherwise a
 * resolved path with trailing separators removed. Keeps `/tmp/x` and `/private/tmp/x` (macOS) from
 * registering as two workspaces.
 */
export function normalizeWorkspaceKey(candidatePath: string): string {
  const raw = typeof candidatePath === "string" ? candidatePath.trim() : "";
  if (raw.length === 0) {
    return "";
  }
  let resolved: string;
  try {
    resolved = path.resolve(raw);
  } catch {
    return raw;
  }
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved.replace(/[\\/]+$/u, "") || resolved;
  }
}

/** `true` when both paths point at the same registered workspace root. */
export function isSameWorkspaceRoot(left: string, right: string): boolean {
  const leftKey = normalizeWorkspaceKey(left);
  const rightKey = normalizeWorkspaceKey(right);
  return leftKey.length > 0 && leftKey === rightKey;
}

/**
 * Reads `$WIKIWIZ_HOME/registry.json` defensively — never throws.
 *
 * A corrupt document is reported (`corrupt: true`) with an empty registry so the caller keeps
 * working; {@link writeWorkspaceRegistry} quarantines the bad bytes before replacing them.
 */
export function readWorkspaceRegistry(registryPath?: string): WorkspaceRegistryReadResult {
  const homeDir =
    typeof registryPath === "string" && registryPath.trim().length > 0
      ? path.dirname(path.resolve(registryPath))
      : resolveWikiWizHomeDir();
  const resolvedPath =
    typeof registryPath === "string" && registryPath.trim().length > 0
      ? path.resolve(registryPath)
      : resolveWorkspaceRegistryPath(homeDir);

  let rawText: string | null = null;
  let existed = false;
  try {
    rawText = fs.readFileSync(resolvedPath, "utf8");
    existed = true;
  } catch {
    rawText = null;
  }

  if (rawText === null) {
    return {
      registryPath: resolvedPath,
      homeDir,
      registry: emptyWorkspaceRegistry(),
      existed: false,
      corrupt: false,
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return {
      registryPath: resolvedPath,
      homeDir,
      registry: emptyWorkspaceRegistry(),
      existed: true,
      corrupt: true,
    };
  }

  const parsed = parseWorkspaceRegistry(parsedJson);
  if (parsed === null) {
    return {
      registryPath: resolvedPath,
      homeDir,
      registry: emptyWorkspaceRegistry(),
      existed: true,
      corrupt: true,
    };
  }
  return { registryPath: resolvedPath, homeDir, registry: parsed, existed: true, corrupt: false };
}

/** Deterministic JSON rendering of one registry document (canonical order, 2-space indent). */
export function serializeWorkspaceRegistry(registry: WorkspaceRegistry): string {
  const canonical = canonicalizeWorkspaceRegistry(registry);
  return `${JSON.stringify(
    {
      version: canonical.version,
      silos: canonical.silos.map((silo) => ({
        siloId: silo.siloId,
        name: silo.name,
        createdAt: silo.createdAt,
        updatedAt: silo.updatedAt,
      })),
      collections: canonical.collections.map((collection) => ({
        collectionId: collection.collectionId,
        siloId: collection.siloId,
        name: collection.name,
        ...(collection.parentVaultPath !== undefined
          ? { parentVaultPath: collection.parentVaultPath }
          : {}),
        createdAt: collection.createdAt,
        updatedAt: collection.updatedAt,
      })),
      workspaces: canonical.workspaces.map((workspace) => ({
        workspaceId: workspace.workspaceId,
        workspacePath: workspace.workspacePath,
        siloId: workspace.siloId,
        ...(workspace.collectionId !== undefined
          ? { collectionId: workspace.collectionId }
          : {}),
        ...(workspace.name !== undefined ? { name: workspace.name } : {}),
        ...(workspace.storageMode !== undefined ? { storageMode: workspace.storageMode } : {}),
        ...(workspace.managedVaultPath !== undefined
          ? { managedVaultPath: workspace.managedVaultPath }
          : {}),
        updatedAt: workspace.updatedAt,
      })),
    },
    null,
    2,
  )}\n`;
}

/**
 * Atomically writes one registry document (temp file + `rename` in the target directory).
 *
 * A pre-existing *corrupt* registry is renamed to `registry.json.corrupt` first so hand-edited
 * content is recoverable. Returns the absolute path written.
 */
export function writeWorkspaceRegistry(registry: WorkspaceRegistry, registryPath?: string): string {
  const resolvedPath =
    typeof registryPath === "string" && registryPath.trim().length > 0
      ? path.resolve(registryPath)
      : resolveWorkspaceRegistryPath();
  const directory = path.dirname(resolvedPath);
  fs.mkdirSync(directory, { recursive: true });

  if (fs.existsSync(resolvedPath)) {
    const existing = readWorkspaceRegistry(resolvedPath);
    if (existing.corrupt) {
      try {
        fs.renameSync(resolvedPath, `${resolvedPath}${CORRUPT_REGISTRY_SUFFIX}`);
      } catch {
        // Quarantine is best-effort; the atomic replace below still proceeds.
      }
    }
  }

  const payload = serializeWorkspaceRegistry(registry);
  const tempPath = path.join(
    directory,
    `.${WORKSPACE_REGISTRY_FILENAME}.${process.pid}.${Date.now().toString(36)}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, payload, "utf8");
    fs.renameSync(tempPath, resolvedPath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Cleanup must never mask the original write failure.
    }
    throw error;
  }
  return resolvedPath;
}

/** Finds the registry row registered for one workspace root (`null` when unknown). */
export function findRegisteredWorkspace(
  registry: WorkspaceRegistry,
  workspacePath: string,
): WorkspaceRegistryWorkspace | null {
  const key = normalizeWorkspaceKey(workspacePath);
  if (key.length === 0) {
    return null;
  }
  for (const workspace of registry.workspaces) {
    if (workspace.workspacePath === key) {
      return workspace;
    }
  }
  return null;
}

/** Finds the first registry row matching one canonical `workspaceId` (`null` when unknown). */
export function findRegisteredWorkspaceById(
  registry: WorkspaceRegistry,
  workspaceId: string,
): WorkspaceRegistryWorkspace | null {
  const trimmed = typeof workspaceId === "string" ? workspaceId.trim() : "";
  if (trimmed.length === 0) {
    return null;
  }
  for (const workspace of registry.workspaces) {
    if (workspace.workspaceId === trimmed) {
      return workspace;
    }
  }
  return null;
}

/** Adds or replaces one Silo (keeping its original `createdAt`). */
export function upsertRegistrySilo(
  registry: WorkspaceRegistry,
  input: { readonly siloId: string; readonly name?: string; readonly updatedAt?: string },
): WorkspaceRegistry {
  const siloId = input.siloId.trim();
  if (siloId.length === 0) {
    return registry;
  }
  const now = input.updatedAt ?? new Date().toISOString();
  const existing = registry.silos.find((silo) => silo.siloId === siloId);
  const silo: WorkspaceRegistrySilo = {
    siloId,
    name: (input.name?.trim() ?? "") || existing?.name || siloId,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  return canonicalizeWorkspaceRegistry({
    ...registry,
    silos: [...registry.silos.filter((entry) => entry.siloId !== siloId), silo],
  });
}

/** Adds or replaces one Collection (keeping its original `createdAt`). */
export function upsertRegistryCollection(
  registry: WorkspaceRegistry,
  input: {
    readonly collectionId: string;
    readonly siloId: string;
    readonly name?: string;
    readonly parentVaultPath?: string;
    readonly updatedAt?: string;
  },
): WorkspaceRegistry {
  const collectionId = input.collectionId.trim();
  const siloId = input.siloId.trim() || DEFAULT_SILO_ID;
  if (collectionId.length === 0) {
    return registry;
  }
  const now = input.updatedAt ?? new Date().toISOString();
  const existing = registry.collections.find(
    (collection) => collection.collectionId === collectionId,
  );
  const parentVaultPath =
    input.parentVaultPath !== undefined
      ? normalizeWorkspaceKey(input.parentVaultPath)
      : existing?.parentVaultPath;
  const collection: WorkspaceRegistryCollection = {
    collectionId,
    siloId,
    name: (input.name?.trim() ?? "") || existing?.name || collectionId,
    ...(parentVaultPath !== undefined ? { parentVaultPath } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  return canonicalizeWorkspaceRegistry({
    ...registry,
    collections: [
      ...registry.collections.filter((entry) => entry.collectionId !== collectionId),
      collection,
    ],
  });
}

/** Adds or replaces the registration row for one workspace root. */
export function upsertRegistryWorkspace(
  registry: WorkspaceRegistry,
  input: {
    readonly workspaceId: string;
    readonly workspacePath: string;
    readonly siloId?: string;
    readonly collectionId?: string;
    readonly name?: string;
    readonly storageMode?: StorageMode;
    readonly managedVaultPath?: string;
    readonly updatedAt?: string;
  },
): WorkspaceRegistry {
  const workspaceKey = normalizeWorkspaceKey(input.workspacePath);
  if (workspaceKey.length === 0) {
    return registry;
  }
  const existing = findRegisteredWorkspace(registry, workspaceKey);
  const now = input.updatedAt ?? new Date().toISOString();
  const storageMode = input.storageMode ?? existing?.storageMode;
  const managedVaultPath =
    input.managedVaultPath !== undefined
      ? normalizeWorkspaceKey(input.managedVaultPath)
      : existing?.managedVaultPath;
  const record: WorkspaceRegistryWorkspace = {
    workspaceId: input.workspaceId.trim() || path.basename(workspaceKey),
    workspacePath: workspaceKey,
    siloId: (input.siloId?.trim() ?? "") || DEFAULT_SILO_ID,
    ...(input.collectionId !== undefined && input.collectionId.trim().length > 0
      ? { collectionId: input.collectionId.trim() }
      : {}),
    ...(input.name !== undefined && input.name.trim().length > 0
      ? { name: input.name.trim() }
      : {}),
    ...(storageMode !== undefined ? { storageMode } : {}),
    ...(managedVaultPath !== undefined && managedVaultPath.length > 0
      ? { managedVaultPath }
      : {}),
    updatedAt: now,
  };
  return canonicalizeWorkspaceRegistry({
    ...registry,
    workspaces: [
      ...registry.workspaces.filter((entry) => entry.workspacePath !== workspaceKey),
      record,
    ],
  });
}

/** Updates only the display `name` of a registered workspace while preserving `workspaceId` (`D022`). */
export function renameRegistryWorkspace(
  registry: WorkspaceRegistry,
  input: {
    readonly workspacePath?: string;
    readonly workspaceId?: string;
    readonly name: string;
    readonly updatedAt?: string;
  },
): WorkspaceRegistry {
  const trimmedName = input.name.trim();
  if (trimmedName.length === 0) {
    return registry;
  }
  const target =
    (input.workspacePath !== undefined
      ? findRegisteredWorkspace(registry, input.workspacePath)
      : null) ??
    (input.workspaceId !== undefined ? findRegisteredWorkspaceById(registry, input.workspaceId) : null);
  if (target === null) {
    return registry;
  }
  const now = input.updatedAt ?? new Date().toISOString();
  return canonicalizeWorkspaceRegistry({
    ...registry,
    workspaces: registry.workspaces.map((entry) =>
      entry.workspacePath === target.workspacePath
        ? { ...entry, name: trimmedName, updatedAt: now }
        : entry,
    ),
  });
}

/** Drops the registration row for one workspace root (no-op when it was never registered). */
export function removeRegistryWorkspace(
  registry: WorkspaceRegistry,
  workspacePath: string,
): WorkspaceRegistry {
  const key = normalizeWorkspaceKey(workspacePath);
  if (key.length === 0) {
    return registry;
  }
  return canonicalizeWorkspaceRegistry({
    ...registry,
    workspaces: registry.workspaces.filter((entry) => entry.workspacePath !== key),
  });
}

/**
 * Every known Silo as a locked {@link WikiWizSiloSummary} (always includes `default`).
 *
 * A Silo is "known" when it is declared explicitly *or* referenced by a registered workspace /
 * Collection row: a workspace registered into `personal` means that Life Silo exists even if no
 * `silos` entry was ever written for it, and the switcher must still be able to list it.
 */
export function listSiloSummaries(registry: WorkspaceRegistry): readonly WikiWizSiloSummary[] {
  const counts = new Map<string, number>();
  for (const workspace of registry.workspaces) {
    counts.set(workspace.siloId, (counts.get(workspace.siloId) ?? 0) + 1);
  }
  const silos = registry.silos.map((silo) => ({
    siloId: silo.siloId,
    name: silo.name,
    workspaceCount: counts.get(silo.siloId) ?? 0,
  }));
  const declared = new Set(silos.map((silo) => silo.siloId));
  const referenced = new Set<string>([
    ...registry.workspaces.map((workspace) => workspace.siloId),
    ...registry.collections.map((collection) => collection.siloId),
    DEFAULT_SILO_ID,
  ]);
  for (const siloId of referenced) {
    if (declared.has(siloId) || siloId.trim().length === 0) {
      continue;
    }
    silos.push({
      siloId,
      name: siloId === DEFAULT_SILO_ID ? DEFAULT_SILO_NAME : siloId,
      workspaceCount: counts.get(siloId) ?? 0,
    });
  }
  return silos.sort((left, right) => compareCodeUnits(left.siloId, right.siloId));
}

/**
 * Collections inside one Silo (or every Collection when `siloId` is omitted), with their member
 * workspace IDs resolved from the registry's workspace rows.
 */
export function listCollectionSummaries(
  registry: WorkspaceRegistry,
  siloId?: string,
): readonly WikiWizCollectionSummary[] {
  const filter = siloId?.trim();
  const collections = registry.collections.filter(
    (collection) => filter === undefined || filter.length === 0 || collection.siloId === filter,
  );
  return collections
    .map((collection) => {
      const workspaceIds = registry.workspaces
        .filter((workspace) => workspace.collectionId === collection.collectionId)
        .map((workspace) => workspace.workspaceId)
        .sort(compareCodeUnits);
      return {
        collectionId: collection.collectionId,
        siloId: collection.siloId,
        name: collection.name,
        ...(collection.parentVaultPath !== undefined
          ? { parentVaultPath: collection.parentVaultPath }
          : {}),
        workspaceIds,
      };
    })
    .sort((left, right) => compareCodeUnits(left.collectionId, right.collectionId));
}

/**
 * Resolves the Silo owning one workspace (`D012`, `WOS-83`).
 *
 * Precedence, highest first:
 * 1. the workspace manifest's explicit `workspace.silo_id`,
 * 2. the registry row for that workspace root,
 * 3. the caller-supplied harness profile hint (`siloHint`),
 * 4. {@link DEFAULT_SILO_ID}.
 *
 * Keeping the harness hint as a *parameter* is what lets `service/workspace.ts` and `runtime.ts`
 * behave identically in every host.
 */
export function resolveActiveSiloId(input: {
  readonly explicitSiloId?: string;
  readonly registrySiloId?: string;
  readonly dshSiloHint?: string | null;
}): string {
  const explicit = input.explicitSiloId?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }
  const registered = input.registrySiloId?.trim();
  if (registered !== undefined && registered.length > 0) {
    return registered;
  }
  const hint = input.dshSiloHint?.trim();
  if (hint !== undefined && hint.length > 0) {
    return hint;
  }
  return DEFAULT_SILO_ID;
}

/**
 * Reads one workspace's manifest identity (Silo / Collection / boundary metadata) without opening
 * any sidecar or rebuilding an index. Returns `null` for a missing, unreadable, or invalid manifest.
 */
export function readWorkspaceManifestIdentity(
  workspacePath: string,
): WorkspaceManifestIdentity | null {
  const root = typeof workspacePath === "string" ? workspacePath.trim() : "";
  if (root.length === 0) {
    return null;
  }
  const absoluteRoot = path.resolve(root);
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(absoluteRoot, WORKSPACE_MANIFEST_RELATIVE_PATH), "utf8");
  } catch {
    return null;
  }
  const { manifest } = parseWorkspaceManifest(raw, {
    relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH,
  });
  if (manifest === null) {
    return null;
  }
  const peers = (manifest.workspace.peers ?? []).filter((peer) => peer.trim().length > 0);
  const inheritsFrom = trimmedOrUndefined(manifest.workspace.inheritsFrom);
  return {
    workspaceId: manifest.workspace.id,
    name: manifest.workspace.name,
    role: manifest.workspace.role,
    boundaryMode: resolveManifestBoundaryMode(manifest),
    ...(trimmedOrUndefined(manifest.workspace.siloId) !== undefined
      ? { siloId: manifest.workspace.siloId?.trim() }
      : {}),
    ...(trimmedOrUndefined(manifest.workspace.collectionId) !== undefined
      ? { collectionId: manifest.workspace.collectionId?.trim() }
      : {}),
    ...(inheritsFrom !== undefined ? { inheritsFrom } : {}),
    ...(peers.length > 0 ? { peers } : {}),
    manifest,
  };
}

/**
 * Resolves the effective boundary mode of one manifest (`D012`).
 *
 * Thin manifest-shaped wrapper over the locked
 * `@wikiwiz/core` `resolveEffectiveBoundaryMode` policy: an explicit `workspace.boundary_mode`
 * always wins; otherwise `peers` when any peer is configured, else `inherits` when
 * `inherits_from` is set, else the locked default `walled-garden`
 * (`default_workspace_boundary_mode=walled-garden`).
 */
export function resolveManifestBoundaryMode(manifest: WorkspaceManifest): WorkspaceBoundaryMode {
  return resolveEffectiveBoundaryMode(manifest.workspace);
}
