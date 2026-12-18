/**
 * Decoupled Storage Modes, Zero-Footprint Backup & Conflict-Safe Sync Service (`D018`, `WOS-133`).
 *
 * Implements the four `storage.*` Sprint 15 RPC handlers (`Sprint15RpcMethodMap` in
 * `packages/runtime/src/contracts.ts`):
 * - `storage.getStatus`
 * - `storage.configure`
 * - `storage.moveLocation`
 * - `storage.syncNow`
 *
 * Zero-network invariant (`D014` / `D018`): `wikiwiz mcp` and `wikiwiz hook` never call
 * `storageSyncNow` or touch Git remotes. All tests run 100% offline against local bare/filesystem
 * Git repositories.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  isBackupScope,
  isInRepoHistoryMode,
  isStorageMode,
  openRecentChangesStore,
  openStagingStore,
  parseWikiNode,
  parseWorkspaceManifest,
  parseYamlDocument,
  serializeWorkspaceManifest,
  TWO_TIER_UNDO_QUIET_WINDOW_MS,
} from "@wikiwiz/core";
import type {
  InRepoHistoryMode,
  NodeType,
  RecentChangeReceipt,
  StagedProposalRecord,
  StorageMode,
  SyncHealthState,
  WorkspaceBackupConfig,
  WorkspaceManifest,
} from "@wikiwiz/core";

import type {
  StorageConfigureParams,
  StorageConfigureResult,
  StorageGetStatusParams,
  StorageGetStatusResult,
  StorageMoveLocationParams,
  StorageMoveLocationResult,
  StorageSyncNowParams,
  StorageSyncNowResult,
  WikiWizSprint15HostService,
} from "../contracts.js";
import { conflict, internalError, validationError } from "../errors.js";
import {
  commitWikiChanges,
  ensureManagedVaultGitRepo,
  inspectGitCommitSafety,
  QuietBackgroundCommitQueue,
  readHeadSha,
  readUncommittedWikiFiles,
  WIKIWIZ_FALLBACK_AUTHOR_EMAIL,
} from "../git-sync.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import {
  deriveManagedVaultPath,
  hasWikiWizManifest,
  readManifestExtendedFields,
  readStorageBindings,
  resolveCanonicalProjectRoot,
  resolveStorageHomeDir,
  resolveVaultLocation,
  updateManifestExtendedSections,
  upsertStorageBinding,
  WORKSPACE_MANIFEST_RELATIVE_PATH,
  writeStorageBindings,
} from "../vault.js";
import type { ResolveStorageHomeOptions, StorageBindingRecord } from "../vault.js";
import {
  DEFAULT_SILO_ID,
  findRegisteredWorkspace,
  readWorkspaceRegistry,
  resolveActiveSiloId,
  upsertRegistryWorkspace,
  writeWorkspaceRegistry,
} from "../workspace-registry.js";

const GIT_SYNC_TIMEOUT_MS = 15_000 as const;
const ADDRESS_BOOK_FILENAME = ".wikiwiz-address-book.json" as const;
const SYNC_STATE_FILENAME = "sync-state.json" as const;

export interface StorageServiceOptions extends ResolveStorageHomeOptions {
  readonly queue?: QuietBackgroundCommitQueue;
  readonly dshSiloHint?: string | null;
  readonly refreshRuntime?: (workspacePath: string) => WorkspaceRuntime;
  readonly author?: { readonly name: string; readonly email: string };
}

let defaultBackgroundCommitQueue: QuietBackgroundCommitQueue | null = null;

/** Process-wide shared quiet-window background commit queue (`7000ms`, `.unref()`'d timers). */
export function getSharedBackgroundCommitQueue(): QuietBackgroundCommitQueue {
  if (defaultBackgroundCommitQueue === null) {
    defaultBackgroundCommitQueue = new QuietBackgroundCommitQueue({
      quietWindowMs: TWO_TIER_UNDO_QUIET_WINDOW_MS,
    });
  }
  return defaultBackgroundCommitQueue;
}

function resolveRuntimeOrPath(
  target: WorkspaceRuntime | string | undefined,
  paramsWorkspacePath: string | undefined,
): string {
  if (typeof paramsWorkspacePath === "string" && paramsWorkspacePath.trim().length > 0) {
    return path.resolve(paramsWorkspacePath.trim());
  }
  if (typeof target === "string" && target.trim().length > 0) {
    return path.resolve(target.trim());
  }
  if (target !== undefined && typeof target === "object" && "workspacePath" in target) {
    return path.resolve(target.workspacePath);
  }
  throw validationError("storage RPC requires a workspacePath.");
}

function runGit(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout: GIT_SYNC_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    ...(env !== undefined ? { env: { ...process.env, ...env } } : {}),
  }).trim();
}

function tryGit(
  cwd: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): string | null {
  try {
    const out = runGit(cwd, args, env);
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

function deriveWorkspaceId(projectRoot: string): string {
  const base = path.basename(projectRoot) || "project";
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return slug.length > 0 ? slug : "wikiwiz-project";
}

function buildInitialManifest(workspaceId: string, name: string): WorkspaceManifest {
  return {
    schemaVersion: "0.1.0",
    workspace: {
      id: workspaceId,
      name,
      role: "product-workspace",
      boundaryMode: "walled-garden",
      nodesDir: "wiki",
    },
    storage: {
      canonicalRef: "refs/heads/main",
      derivedIndex: ".wikiwiz/index.sqlite",
      stagingStore: ".wikiwiz/staging.sqlite",
      telemetryStore: ".wikiwiz/telemetry.sqlite",
    },
    ontology: {
      packs: ["wizos-core-v1"],
    },
    modelTiers: {
      frontier: {
        posture:
          "Ambiguity resolution, architecture, contradiction synthesis, strategic red-teaming",
      },
      economy: {
        posture:
          "Spec-locked execution, bulk session harvesting, digest generation, deterministic hygiene",
      },
    },
  };
}

function ensureManifestExists(vaultRoot: string, workspaceId: string, projectName: string): string {
  const configPath = path.join(vaultRoot, WORKSPACE_MANIFEST_RELATIVE_PATH);
  if (fs.existsSync(configPath)) {
    return configPath;
  }
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.mkdirSync(path.join(vaultRoot, "wiki"), { recursive: true });
  const yaml = serializeWorkspaceManifest(buildInitialManifest(workspaceId, projectName));
  fs.writeFileSync(configPath, yaml, "utf8");
  return configPath;
}

function readManifestFromVault(vaultRoot: string): WorkspaceManifest | null {
  try {
    const raw = fs.readFileSync(path.join(vaultRoot, WORKSPACE_MANIFEST_RELATIVE_PATH), "utf8");
    return parseWorkspaceManifest(raw, { relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH }).manifest;
  } catch {
    return null;
  }
}

function countMarkdownFiles(dir: string): number {
  if (!fs.existsSync(dir)) {
    return 0;
  }
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += countMarkdownFiles(full);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      count += 1;
    }
  }
  return count;
}

function copyTreeFiltered(
  srcDir: string,
  destDir: string,
  options: { readonly includeExtensions?: readonly string[]; readonly excludeNames?: ReadonlySet<string> } = {},
): number {
  if (!fs.existsSync(srcDir)) {
    return 0;
  }
  let copied = 0;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (options.excludeNames?.has(entry.name)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copied += copyTreeFiltered(srcPath, destPath, options);
    } else if (entry.isFile()) {
      if (
        options.includeExtensions !== undefined &&
        !options.includeExtensions.some((ext) => entry.name.endsWith(ext))
      ) {
        continue;
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(srcPath, destPath);
      copied += 1;
    }
  }
  return copied;
}

function copyOperationalSidecars(srcVault: string, destVault: string): void {
  const srcDir = path.join(srcVault, ".wikiwiz");
  const destDir = path.join(destVault, ".wikiwiz");
  fs.mkdirSync(destDir, { recursive: true });
  for (const filename of ["staging.sqlite", "telemetry.sqlite"]) {
    const srcFile = path.join(srcDir, filename);
    const destFile = path.join(destDir, filename);
    if (fs.existsSync(srcFile)) {
      fs.copyFileSync(srcFile, destFile);
    }
  }
}

function registerProjectInRegistry(
  workspaceId: string,
  projectRoot: string,
  workspaceName: string,
  options: StorageServiceOptions,
  storageInfo?: {
    readonly storageMode: StorageMode;
    readonly managedVaultPath?: string;
  },
): void {
  try {
    const read = readWorkspaceRegistry(options.registryPath);
    const existing = findRegisteredWorkspace(read.registry, projectRoot);
    const siloId = resolveActiveSiloId({
      ...(existing !== null ? { registrySiloId: existing.siloId } : {}),
      dshSiloHint: options.dshSiloHint ?? null,
    });
    const updated = upsertRegistryWorkspace(read.registry, {
      workspaceId,
      workspacePath: projectRoot,
      siloId,
      ...(existing?.collectionId !== undefined ? { collectionId: existing.collectionId } : {}),
      name: workspaceName,
      ...(storageInfo !== undefined
        ? {
            storageMode: storageInfo.storageMode,
            managedVaultPath: storageInfo.managedVaultPath ?? "",
          }
        : {}),
    });
    writeWorkspaceRegistry(updated, read.registryPath);
  } catch {
    // Registry persistence is best-effort alongside storage-bindings.json.
  }
}

function validateBackupConfig(raw: unknown): WorkspaceBackupConfig | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw validationError("storage.configure `backup` must be an object or null.");
  }
  const rec = raw as Record<string, unknown>;
  const enabled = Boolean(rec["enabled"]);
  const scope = rec["scope"] ?? "unified";
  if (!isBackupScope(scope)) {
    throw validationError('storage.configure `backup.scope` must be "unified" or "dedicated".', {
      scope,
    });
  }
  const remoteUrl =
    typeof rec["remoteUrl"] === "string" && rec["remoteUrl"].trim().length > 0
      ? rec["remoteUrl"].trim()
      : undefined;
  const branch =
    typeof rec["branch"] === "string" && rec["branch"].trim().length > 0
      ? rec["branch"].trim()
      : undefined;
  const vaultSlug =
    typeof rec["vaultSlug"] === "string" && rec["vaultSlug"].trim().length > 0
      ? rec["vaultSlug"].trim()
      : undefined;
  if (enabled && remoteUrl === undefined) {
    throw validationError("storage.configure `backup.remoteUrl` is required when backup is enabled.");
  }
  return {
    enabled,
    scope,
    ...(remoteUrl !== undefined ? { remoteUrl } : {}),
    ...(branch !== undefined ? { branch } : {}),
    ...(vaultSlug !== undefined ? { vaultSlug } : {}),
  };
}

// ---------------------------------------------------------------------------
// Flipped-pointer project fingerprint & address book (`D018` §3.2)
// ---------------------------------------------------------------------------

export interface ProjectFingerprint {
  readonly isGitRepo: boolean;
  readonly normalizedRemoteUrl?: string;
  readonly rootCommitSha?: string;
  readonly folderBasename: string;
}

export interface UnifiedAddressBookEntry {
  readonly vaultSlug: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly normalizedRemoteUrl?: string;
  readonly rootCommitSha?: string;
  readonly folderBasename: string;
  readonly isGitRepo: boolean;
  readonly updatedAt: string;
}

export interface UnifiedAddressBook {
  readonly version: number;
  readonly vaults: readonly UnifiedAddressBookEntry[];
}

export interface UnifiedAddressBookMatch {
  readonly entry: UnifiedAddressBookEntry;
  readonly matchKind: "remote-url" | "root-commit" | "folder-basename";
  readonly requiresConfirmation: boolean;
}

/** Normalizes SSH/HTTPS/file Git remote URLs for cross-machine flipped-pointer matching (`D018`). */
export function normalizeGitRemoteUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return "";
  }
  const scpMatch = /^[^@]+@([^:]+):(.+)$/u.exec(trimmed);
  if (scpMatch !== null) {
    const host = (scpMatch[1] ?? "").toLowerCase();
    const repoPath = (scpMatch[2] ?? "").replace(/\.git$/iu, "").replace(/^\/+|\/+$/gu, "");
    return `${host}/${repoPath}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "file:") {
      return path.resolve(decodeURIComponent(parsed.pathname)).replace(/\.git$/iu, "");
    }
    const host = parsed.host.toLowerCase();
    const repoPath = parsed.pathname.replace(/\.git$/iu, "").replace(/^\/+|\/+$/gu, "");
    return `${host}/${repoPath}`;
  } catch {
    return path.resolve(trimmed).replace(/\.git$/iu, "");
  }
}

export function computeProjectFingerprint(projectRoot: string): ProjectFingerprint {
  const canonical = resolveCanonicalProjectRoot(projectRoot);
  const folderBasename = path.basename(canonical.projectRoot);
  if (!canonical.isGitRepo) {
    return { isGitRepo: false, folderBasename };
  }
  let remoteRaw = tryGit(canonical.projectRoot, ["remote", "get-url", "origin"]);
  if (remoteRaw === null) {
    const remotes = tryGit(canonical.projectRoot, ["remote"]);
    const firstRemote = remotes?.split(/\r?\n/u)[0]?.trim();
    if (firstRemote) {
      remoteRaw = tryGit(canonical.projectRoot, ["remote", "get-url", firstRemote]);
    }
  }
  const normalizedRemoteUrl =
    remoteRaw !== null ? normalizeGitRemoteUrl(remoteRaw) : undefined;
  const rootCommits = tryGit(canonical.projectRoot, ["rev-list", "--max-parents=0", "HEAD"]);
  const rootCommitSha = rootCommits?.split(/\r?\n/u)[0]?.trim() || undefined;
  return {
    isGitRepo: true,
    ...(normalizedRemoteUrl ? { normalizedRemoteUrl } : {}),
    ...(rootCommitSha ? { rootCommitSha } : {}),
    folderBasename,
  };
}

export function readUnifiedAddressBook(cloneRoot: string): UnifiedAddressBook {
  const filePath = path.join(cloneRoot, ADDRESS_BOOK_FILENAME);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      readonly version?: number;
      readonly vaults?: readonly UnifiedAddressBookEntry[];
    };
    return {
      version: typeof parsed.version === "number" ? parsed.version : 1,
      vaults: Array.isArray(parsed.vaults) ? parsed.vaults : [],
    };
  } catch {
    return { version: 1, vaults: [] };
  }
}

export function writeUnifiedAddressBook(
  cloneRoot: string,
  book: UnifiedAddressBook,
): UnifiedAddressBook {
  const sorted: UnifiedAddressBook = {
    version: 1,
    vaults: [...book.vaults].sort((a, b) => (a.vaultSlug < b.vaultSlug ? -1 : a.vaultSlug > b.vaultSlug ? 1 : 0)),
  };
  fs.writeFileSync(
    path.join(cloneRoot, ADDRESS_BOOK_FILENAME),
    `${JSON.stringify(sorted, null, 2)}\n`,
    "utf8",
  );
  return sorted;
}

export function matchProjectInAddressBook(
  fingerprint: ProjectFingerprint,
  entries: readonly UnifiedAddressBookEntry[],
): UnifiedAddressBookMatch | null {
  if (fingerprint.normalizedRemoteUrl) {
    const byRemote = entries.find(
      (entry) => entry.normalizedRemoteUrl === fingerprint.normalizedRemoteUrl,
    );
    if (byRemote !== undefined) {
      return { entry: byRemote, matchKind: "remote-url", requiresConfirmation: false };
    }
  }
  if (fingerprint.rootCommitSha) {
    const byRoot = entries.find((entry) => entry.rootCommitSha === fingerprint.rootCommitSha);
    if (byRoot !== undefined) {
      return { entry: byRoot, matchKind: "root-commit", requiresConfirmation: false };
    }
  }
  if (!fingerprint.isGitRepo) {
    const byName = entries.filter(
      (entry) => entry.folderBasename === fingerprint.folderBasename,
    );
    if (byName.length === 1 && byName[0] !== undefined) {
      return { entry: byName[0], matchKind: "folder-basename", requiresConfirmation: true };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3-Way Section & Frontmatter Merge + Solo / Multi-Author Conflict Handling
// ---------------------------------------------------------------------------

interface ParsedMarkdownParts {
  readonly frontmatterRaw: string | null;
  readonly bodySections: readonly { readonly key: string; readonly heading: string; readonly text: string }[];
}

function splitMarkdownForMerge(rawMarkdown: string): ParsedMarkdownParts {
  const normalized = rawMarkdown.replace(/\r\n/gu, "\n");
  let frontmatterRaw: string | null = null;
  let body = normalized;
  if (normalized.startsWith("---\n")) {
    const closeIdx = normalized.indexOf("\n---\n", 4);
    if (closeIdx !== -1) {
      frontmatterRaw = normalized.slice(4, closeIdx);
      body = normalized.slice(closeIdx + 5);
    } else if (normalized.endsWith("\n---")) {
      frontmatterRaw = normalized.slice(4, normalized.length - 4);
      body = "";
    }
  }

  const lines = body.split("\n");
  const sections: Array<{ readonly key: string; readonly heading: string; readonly text: string }> = [];
  const occurrence = new Map<string, number>();
  let currentHeading = "";
  let currentKey = "__preamble__";
  let buffer: string[] = [];

  const flush = (): void => {
    const text = buffer.join("\n").replace(/^\n+|\n+$/gu, "");
    if (currentKey !== "__preamble__" || text.length > 0) {
      sections.push({ key: currentKey, heading: currentHeading, text });
    }
  };

  for (const line of lines) {
    if (/^#{1,6}\s+\S/u.test(line)) {
      flush();
      const baseKey = line.trim();
      const count = (occurrence.get(baseKey) ?? 0) + 1;
      occurrence.set(baseKey, count);
      currentHeading = baseKey;
      currentKey = count === 1 ? baseKey : `${baseKey}#${count}`;
      buffer = [];
    } else {
      buffer.push(line);
    }
  }
  flush();

  return { frontmatterRaw, bodySections: sections };
}

function mergeStringSet3Way(
  baseList: readonly string[],
  oursList: readonly string[],
  theirsList: readonly string[],
): readonly string[] {
  const baseSet = new Set(baseList);
  const oursSet = new Set(oursList);
  const theirsSet = new Set(theirsList);
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const item of [...oursList, ...theirsList]) {
    if (seen.has(item)) {
      continue;
    }
    const deletedByOurs = baseSet.has(item) && !oursSet.has(item);
    const deletedByTheirs = baseSet.has(item) && !theirsSet.has(item);
    if (deletedByOurs || deletedByTheirs) {
      continue;
    }
    seen.add(item);
    merged.push(item);
  }
  return merged;
}

function mergeFrontmatter3Way(
  baseRaw: string | null,
  oursRaw: string | null,
  theirsRaw: string | null,
): { readonly conflict: boolean; readonly frontmatterRaw: string | null } {
  if (oursRaw === theirsRaw) {
    return { conflict: false, frontmatterRaw: oursRaw };
  }
  if (oursRaw === baseRaw) {
    return { conflict: false, frontmatterRaw: theirsRaw };
  }
  if (theirsRaw === baseRaw) {
    return { conflict: false, frontmatterRaw: oursRaw };
  }
  if (oursRaw === null || theirsRaw === null) {
    return { conflict: true, frontmatterRaw: oursRaw ?? theirsRaw };
  }

  const baseDoc = baseRaw !== null ? parseYamlDocument(baseRaw).value : {};
  const oursDoc = parseYamlDocument(oursRaw).value;
  const theirsDoc = parseYamlDocument(theirsRaw).value;

  const allKeys = [...new Set([...Object.keys(baseDoc), ...Object.keys(oursDoc), ...Object.keys(theirsDoc)])];
  const mergedMap: Record<string, unknown> = {};
  let hasConflict = false;

  for (const key of allKeys) {
    const bVal = baseDoc[key];
    const oVal = oursDoc[key];
    const tVal = theirsDoc[key];
    if (JSON.stringify(oVal) === JSON.stringify(tVal)) {
      if (oVal !== undefined) mergedMap[key] = oVal;
      continue;
    }
    if (JSON.stringify(oVal) === JSON.stringify(bVal)) {
      if (tVal !== undefined) mergedMap[key] = tVal;
      continue;
    }
    if (JSON.stringify(tVal) === JSON.stringify(bVal)) {
      if (oVal !== undefined) mergedMap[key] = oVal;
      continue;
    }

    if (key === "scopes") {
      const bArr = Array.isArray(bVal) ? bVal.map(String) : [];
      const oArr = Array.isArray(oVal) ? oVal.map(String) : [];
      const tArr = Array.isArray(tVal) ? tVal.map(String) : [];
      mergedMap[key] = mergeStringSet3Way(bArr, oArr, tArr);
      continue;
    }
    if (key === "links" && typeof oVal === "object" && oVal !== null && typeof tVal === "object" && tVal !== null) {
      const bLinks = (typeof bVal === "object" && bVal !== null ? bVal : {}) as Record<string, unknown>;
      const oLinks = oVal as Record<string, unknown>;
      const tLinks = tVal as Record<string, unknown>;
      const verbs = [...new Set([...Object.keys(bLinks), ...Object.keys(oLinks), ...Object.keys(tLinks)])];
      const mergedLinks: Record<string, readonly string[]> = {};
      for (const verb of verbs) {
        const bV = Array.isArray(bLinks[verb]) ? (bLinks[verb] as unknown[]).map(String) : [];
        const oV = Array.isArray(oLinks[verb]) ? (oLinks[verb] as unknown[]).map(String) : [];
        const tV = Array.isArray(tLinks[verb]) ? (tLinks[verb] as unknown[]).map(String) : [];
        const mV = mergeStringSet3Way(bV, oV, tV);
        if (mV.length > 0) {
          mergedLinks[verb] = mV;
        }
      }
      mergedMap[key] = mergedLinks;
      continue;
    }

    hasConflict = true;
    if (oVal !== undefined) {
      mergedMap[key] = oVal;
    }
  }

  if (hasConflict) {
    return { conflict: true, frontmatterRaw: oursRaw };
  }

  const lines: string[] = [];
  for (const [key, val] of Object.entries(mergedMap)) {
    if (Array.isArray(val)) {
      if (key === "owners") {
        lines.push(`${key}: [${val.map((v) => String(v)).join(", ")}]`);
      } else {
        lines.push(`${key}:`);
        for (const item of val) {
          lines.push(`  - ${String(item)}`);
        }
      }
    } else if (typeof val === "object" && val !== null) {
      lines.push(`${key}:`);
      for (const [subKey, subVal] of Object.entries(val as Record<string, unknown>)) {
        if (Array.isArray(subVal)) {
          lines.push(`  ${subKey}:`);
          for (const item of subVal) {
            lines.push(`    - ${String(item)}`);
          }
        } else {
          lines.push(`  ${subKey}: ${String(subVal)}`);
        }
      }
    } else {
      lines.push(`${key}: ${String(val)}`);
    }
  }
  return { conflict: false, frontmatterRaw: lines.join("\n") };
}

export interface MarkdownConflictSection {
  readonly key: string;
  readonly heading: string;
  readonly oursText: string;
  readonly theirsText: string;
  readonly baseText: string | null;
}

export interface ThreeWayMergeResult {
  readonly clean: boolean;
  readonly mergedMarkdown: string;
  readonly theirsPreferredMarkdown: string;
  readonly conflictingSections: readonly MarkdownConflictSection[];
  readonly autoMergedSectionCount: number;
  readonly frontmatterConflict: boolean;
}

/**
 * Deterministic 3-way frontmatter (`scopes`, `links`) + heading-section Markdown merge (`D018` §5).
 * Never emits Git `<<<<<<<` conflict markers (`sync_never_writes_git_conflict_markers: true`).
 */
export function threeWayMergeMarkdown(
  baseMarkdown: string | null,
  oursMarkdown: string,
  theirsMarkdown: string,
): ThreeWayMergeResult {
  if (oursMarkdown === theirsMarkdown) {
    return {
      clean: true,
      mergedMarkdown: oursMarkdown,
      theirsPreferredMarkdown: theirsMarkdown,
      conflictingSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }
  if (baseMarkdown !== null && oursMarkdown === baseMarkdown) {
    return {
      clean: true,
      mergedMarkdown: theirsMarkdown,
      theirsPreferredMarkdown: theirsMarkdown,
      conflictingSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }
  if (baseMarkdown !== null && theirsMarkdown === baseMarkdown) {
    return {
      clean: true,
      mergedMarkdown: oursMarkdown,
      theirsPreferredMarkdown: oursMarkdown,
      conflictingSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }

  const baseParts = baseMarkdown !== null ? splitMarkdownForMerge(baseMarkdown) : { frontmatterRaw: null, bodySections: [] };
  const oursParts = splitMarkdownForMerge(oursMarkdown);
  const theirsParts = splitMarkdownForMerge(theirsMarkdown);

  const fmMerge = mergeFrontmatter3Way(
    baseParts.frontmatterRaw,
    oursParts.frontmatterRaw,
    theirsParts.frontmatterRaw,
  );

  const baseMap = new Map(baseParts.bodySections.map((s) => [s.key, s]));
  const oursMap = new Map(oursParts.bodySections.map((s) => [s.key, s]));
  const theirsMap = new Map(theirsParts.bodySections.map((s) => [s.key, s]));

  const orderedKeys: string[] = [];
  const seenKeys = new Set<string>();
  for (const s of [...oursParts.bodySections, ...theirsParts.bodySections]) {
    if (!seenKeys.has(s.key)) {
      seenKeys.add(s.key);
      orderedKeys.push(s.key);
    }
  }

  const conflictingSections: MarkdownConflictSection[] = [];
  const mergedOursBlocks: string[] = [];
  const mergedTheirsBlocks: string[] = [];
  let autoMergedSectionCount = 0;

  for (const key of orderedKeys) {
    const bSec = baseMap.get(key);
    const oSec = oursMap.get(key);
    const tSec = theirsMap.get(key);
    const bText = bSec?.text ?? null;
    const oText = oSec?.text ?? null;
    const tText = tSec?.text ?? null;
    const heading = oSec?.heading || tSec?.heading || bSec?.heading || "";

    const render = (text: string | null): string | null => {
      if (text === null) return null;
      return heading.length > 0 ? (text.length > 0 ? `${heading}\n\n${text}` : heading) : text;
    };

    if (oText === tText) {
      const rendered = render(oText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
      }
      continue;
    }
    if (bText !== null && oText === bText) {
      const rendered = render(tText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
      }
      autoMergedSectionCount += 1;
      continue;
    }
    if (bText !== null && tText === bText) {
      const rendered = render(oText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
      }
      autoMergedSectionCount += 1;
      continue;
    }
    // Also auto-merge cleanly if one side added a section that wasn't in base or the other side.
    if (bText === null && oText === null && tText !== null) {
      const rendered = render(tText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
      }
      autoMergedSectionCount += 1;
      continue;
    }
    if (bText === null && tText === null && oText !== null) {
      const rendered = render(oText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
      }
      autoMergedSectionCount += 1;
      continue;
    }

    conflictingSections.push({
      key,
      heading: heading || "(document header)",
      oursText: oText ?? "",
      theirsText: tText ?? "",
      baseText: bText,
    });
    const oursRendered = render(oText);
    if (oursRendered !== null) {
      mergedOursBlocks.push(oursRendered);
    }
    const theirsRendered = render(tText);
    if (theirsRendered !== null) {
      mergedTheirsBlocks.push(theirsRendered);
    }
  }

  const assemble = (fm: string | null, blocks: readonly string[]): string => {
    const body = blocks.join("\n\n");
    if (fm !== null) {
      return body.length > 0 ? `---\n${fm}\n---\n\n${body}\n` : `---\n${fm}\n---\n`;
    }
    return body.length > 0 ? `${body}\n` : "";
  };

  return {
    clean: !fmMerge.conflict && conflictingSections.length === 0,
    mergedMarkdown: assemble(fmMerge.frontmatterRaw, mergedOursBlocks),
    theirsPreferredMarkdown: assemble(
      fmMerge.conflict ? theirsParts.frontmatterRaw : fmMerge.frontmatterRaw,
      mergedTheirsBlocks,
    ),
    conflictingSections,
    autoMergedSectionCount,
    frontmatterConflict: fmMerge.conflict,
  };
}

// ---------------------------------------------------------------------------
// Status & Configure & MoveLocation
// ---------------------------------------------------------------------------

function buildStatusResult(
  projectRoot: string,
  options: StorageServiceOptions,
): StorageGetStatusResult {
  const location = resolveVaultLocation(projectRoot, options);
  const queue = options.queue ?? getSharedBackgroundCommitQueue();
  const manifest = readManifestFromVault(location.vaultRoot);
  const ext = readManifestExtendedFields(location.vaultRoot);
  const binding = location.binding;

  // Detect plain-folder -> `git init` transition (`D018` §2)
  let pendingGitInitChoice =
    binding?.pendingGitInitChoice ?? ext.storageConfig?.pendingGitInitChoice ?? false;
  let inRepoHistoryMode =
    binding?.inRepoHistoryMode ?? ext.storageConfig?.inRepoHistoryMode;

  if (location.mode === "managed-separate") {
    // Plain folder running `git init` in managed-separate mode silently upgrades fingerprint.
    pendingGitInitChoice = false;
    if (
      location.isGitRepo &&
      binding !== null &&
      !binding.isGitRepo
    ) {
      const { document } = readStorageBindings(options);
      writeStorageBindings(
        upsertStorageBinding(document, {
          ...binding,
          isGitRepo: true,
          pendingGitInitChoice: false,
          updatedAt: new Date().toISOString(),
        }),
        options,
      );
    }
  } else {
    const wasPlainFolder =
      binding?.initializedAsGitRepo === false || ext.initializedAsGitRepo === false;
    if (wasPlainFolder && location.isGitRepo && inRepoHistoryMode === undefined) {
      pendingGitInitChoice = true;
    }
  }

  const workspaceId =
    binding?.workspaceId ??
    manifest?.workspace.id ??
    deriveWorkspaceId(location.projectRoot);
  const backup = binding?.backup ?? ext.storageConfig?.backup ?? null;
  const syncHealth: SyncHealthState = binding?.syncHealth ?? "idle";
  const syncMessage = binding?.syncMessage ?? null;
  const lastSyncedAt = binding?.lastSyncedAt ?? null;

  let pendingCommitCount = queue.getPendingCount(location.vaultRoot);
  if (
    pendingCommitCount === 0 &&
    manifest !== null &&
    (location.mode === "managed-separate" || inRepoHistoryMode === "auto-background")
  ) {
    try {
      pendingCommitCount = readUncommittedWikiFiles(location.vaultRoot, manifest).length;
    } catch {
      pendingCommitCount = 0;
    }
  }

  return {
    workspaceId,
    workspacePath: location.projectRoot,
    mode: location.mode,
    vaultPath: location.vaultRoot,
    isGitRepo: location.isGitRepo,
    ...(location.mode === "in-repo" && inRepoHistoryMode !== undefined
      ? { inRepoHistoryMode }
      : {}),
    ...(pendingGitInitChoice ? { pendingGitInitChoice: true } : {}),
    backup,
    syncHealth,
    syncMessage,
    lastSyncedAt,
    pendingCommitCount,
    hasConflict: syncHealth === "conflict",
    quietWindowMs: queue.quietWindowMs,
  };
}

export function storageGetStatus(
  target: WorkspaceRuntime | string | undefined,
  params: StorageGetStatusParams,
  signal?: AbortSignal,
  options: StorageServiceOptions = {},
): StorageGetStatusResult {
  assertNotAborted(signal);
  const requested = resolveRuntimeOrPath(target, params?.workspacePath);
  return buildStatusResult(requested, options);
}

export function storageConfigure(
  target: WorkspaceRuntime | string | undefined,
  params: StorageConfigureParams,
  signal?: AbortSignal,
  options: StorageServiceOptions = {},
): StorageConfigureResult {
  assertNotAborted(signal);
  const requested = resolveRuntimeOrPath(target, params?.workspacePath);
  const currentLoc = resolveVaultLocation(requested, options);
  const canonical = resolveCanonicalProjectRoot(currentLoc.projectRoot);

  if (params.mode !== undefined && !isStorageMode(params.mode)) {
    throw validationError('storage.configure `mode` must be "managed-separate" or "in-repo".', {
      mode: params.mode,
    });
  }
  if (params.inRepoHistoryMode !== undefined && !isInRepoHistoryMode(params.inRepoHistoryMode)) {
    throw validationError(
      'storage.configure `inRepoHistoryMode` must be "with-project" or "auto-background".',
      { inRepoHistoryMode: params.inRepoHistoryMode },
    );
  }
  const validatedBackup = validateBackupConfig(params.backup);

  const nextMode: StorageMode = params.mode ?? currentLoc.mode;
  const existingManifest = readManifestFromVault(currentLoc.vaultRoot);
  const workspaceId =
    currentLoc.binding?.workspaceId ??
    existingManifest?.workspace.id ??
    deriveWorkspaceId(canonical.projectRoot);
  const workspaceName =
    currentLoc.binding?.workspaceName ??
    existingManifest?.workspace.name ??
    path.basename(canonical.projectRoot);

  const vaultRoot =
    nextMode === "managed-separate"
      ? (currentLoc.binding?.managedVaultPath ??
          deriveManagedVaultPath(
            canonical.projectRoot,
            workspaceId,
            canonical.canonicalProjectKey,
            options,
          ))
      : canonical.projectRoot;

  if (nextMode === "managed-separate") {
    fs.mkdirSync(vaultRoot, { recursive: true });
    ensureManagedVaultGitRepo(vaultRoot, { author: options.author });
  }
  const configPath = ensureManifestExists(vaultRoot, workspaceId, workspaceName);

  const nextInRepoHistoryMode: InRepoHistoryMode | undefined =
    nextMode === "in-repo"
      ? (params.inRepoHistoryMode ?? currentLoc.binding?.inRepoHistoryMode)
      : undefined;
  const nextPendingGitInitChoice =
    params.pendingGitInitChoice !== undefined
      ? params.pendingGitInitChoice
      : params.inRepoHistoryMode !== undefined
        ? false
        : currentLoc.binding?.pendingGitInitChoice;

  const prevExt = readManifestExtendedFields(vaultRoot);
  const nextBackup =
    validatedBackup === undefined ? (currentLoc.binding?.backup ?? prevExt.storageConfig?.backup) : validatedBackup;

  const initializedAsGitRepo =
    currentLoc.binding?.initializedAsGitRepo ??
    prevExt.initializedAsGitRepo ??
    canonical.isGitRepo;

  updateManifestExtendedSections(vaultRoot, {
    storage: {
      mode: nextMode,
      inRepoHistoryMode: nextInRepoHistoryMode ?? null,
      managedVaultPath: nextMode === "managed-separate" ? vaultRoot : null,
      pendingGitInitChoice: nextPendingGitInitChoice ?? null,
      initializedAsGitRepo,
      ...(validatedBackup !== undefined ? { backup: validatedBackup } : {}),
    },
  });

  if (nextMode === "managed-separate") {
    try {
      const manifest = readManifestFromVault(vaultRoot);
      if (manifest !== null) {
        ensureManagedVaultGitRepo(vaultRoot, { author: options.author });
        runGit(vaultRoot, ["add", ".wikiwiz/config.yaml", ".wikiwiz/.gitignore"]);
        const status = tryGit(vaultRoot, ["status", "--porcelain"]);
        if (status !== null) {
          runGit(vaultRoot, [
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-q",
            "-m",
            "wiki: update storage configuration",
          ]);
        }
      }
    } catch {
      // Non-fatal: manifest is already written cleanly on disk.
    }
  }

  const { document } = readStorageBindings(options);
  const nextRecord: StorageBindingRecord = {
    canonicalProjectKey: canonical.canonicalProjectKey,
    projectRoot: canonical.projectRoot,
    workspaceId,
    workspaceName,
    isGitRepo: canonical.isGitRepo,
    mode: nextMode,
    ...(nextMode === "managed-separate" ? { managedVaultPath: vaultRoot } : {}),
    ...(nextInRepoHistoryMode !== undefined ? { inRepoHistoryMode: nextInRepoHistoryMode } : {}),
    ...(nextPendingGitInitChoice !== undefined
      ? { pendingGitInitChoice: nextPendingGitInitChoice }
      : {}),
    initializedAsGitRepo,
    ...(nextBackup !== undefined ? { backup: nextBackup } : {}),
    ...(currentLoc.binding?.syncHealth !== undefined
      ? { syncHealth: currentLoc.binding.syncHealth }
      : { syncHealth: "idle" }),
    ...(currentLoc.binding?.syncMessage !== undefined
      ? { syncMessage: currentLoc.binding.syncMessage }
      : {}),
    ...(currentLoc.binding?.lastSyncedAt !== undefined
      ? { lastSyncedAt: currentLoc.binding.lastSyncedAt }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  writeStorageBindings(upsertStorageBinding(document, nextRecord), options);
  registerProjectInRegistry(workspaceId, canonical.projectRoot, workspaceName, options, {
    storageMode: nextMode,
    managedVaultPath: nextMode === "managed-separate" ? vaultRoot : "",
  });

  options.refreshRuntime?.(vaultRoot);
  return {
    status: buildStatusResult(canonical.projectRoot, options),
    configPath,
  };
}

export function storageMoveLocation(
  target: WorkspaceRuntime | string | undefined,
  params: StorageMoveLocationParams,
  signal?: AbortSignal,
  options: StorageServiceOptions = {},
): StorageMoveLocationResult {
  assertNotAborted(signal);
  if (!isStorageMode(params?.targetMode)) {
    throw validationError('storage.moveLocation `targetMode` must be "managed-separate" or "in-repo".', {
      targetMode: params?.targetMode,
    });
  }
  const validatedBackup = validateBackupConfig(params.backup);
  const requested = resolveRuntimeOrPath(target, params.workspacePath);
  const currentLoc = resolveVaultLocation(requested, options);
  const canonical = resolveCanonicalProjectRoot(currentLoc.projectRoot);
  const previousMode = currentLoc.mode;
  const previousVaultPath = currentLoc.vaultRoot;

  if (previousMode === params.targetMode) {
    if (params.inRepoHistoryMode !== undefined || params.backup !== undefined) {
      storageConfigure(
        canonical.projectRoot,
        {
          workspacePath: canonical.projectRoot,
          ...(params.inRepoHistoryMode !== undefined
            ? { inRepoHistoryMode: params.inRepoHistoryMode }
            : {}),
          ...(params.backup !== undefined ? { backup: params.backup } : {}),
        },
        signal,
        options,
      );
    }
    return {
      moved: false,
      previousMode,
      previousVaultPath,
      newMode: params.targetMode,
      newVaultPath: previousVaultPath,
      filesMovedCount: 0,
      status: buildStatusResult(canonical.projectRoot, options),
    };
  }

  // Flush any queued quiet-window commits on the old location before moving files.
  const queue = options.queue ?? getSharedBackgroundCommitQueue();
  queue.flush(previousVaultPath);

  const oldManifest = readManifestFromVault(previousVaultPath);
  const nodesDirRel = oldManifest?.workspace.nodesDir ?? "wiki";
  const workspaceId =
    currentLoc.binding?.workspaceId ??
    oldManifest?.workspace.id ??
    deriveWorkspaceId(canonical.projectRoot);
  const workspaceName =
    currentLoc.binding?.workspaceName ??
    oldManifest?.workspace.name ??
    path.basename(canonical.projectRoot);

  const newVaultPath =
    params.targetMode === "managed-separate"
      ? (currentLoc.binding?.managedVaultPath ??
          deriveManagedVaultPath(
            canonical.projectRoot,
            workspaceId,
            canonical.canonicalProjectKey,
            options,
          ))
      : canonical.projectRoot;

  fs.mkdirSync(newVaultPath, { recursive: true });
  if (params.targetMode === "managed-separate") {
    ensureManagedVaultGitRepo(newVaultPath, { author: options.author });
  }

  const oldNodesDir = path.join(previousVaultPath, nodesDirRel);
  const newNodesDir = path.join(newVaultPath, nodesDirRel);
  const filesMovedCount = copyTreeFiltered(oldNodesDir, newNodesDir);

  // Copy manifest + operational sidecars (`staging.sqlite`, `telemetry.sqlite`).
  const oldConfigPath = path.join(previousVaultPath, WORKSPACE_MANIFEST_RELATIVE_PATH);
  const newConfigPath = path.join(newVaultPath, WORKSPACE_MANIFEST_RELATIVE_PATH);
  if (fs.existsSync(oldConfigPath)) {
    fs.mkdirSync(path.dirname(newConfigPath), { recursive: true });
    fs.copyFileSync(oldConfigPath, newConfigPath);
  } else {
    ensureManifestExists(newVaultPath, workspaceId, workspaceName);
  }
  copyOperationalSidecars(previousVaultPath, newVaultPath);

  const nextInRepoHistoryMode: InRepoHistoryMode | undefined =
    params.targetMode === "in-repo"
      ? (params.inRepoHistoryMode ?? currentLoc.binding?.inRepoHistoryMode ?? "with-project")
      : undefined;
  const nextBackup =
    validatedBackup === undefined ? currentLoc.binding?.backup : validatedBackup;

  updateManifestExtendedSections(newVaultPath, {
    storage: {
      mode: params.targetMode,
      inRepoHistoryMode: nextInRepoHistoryMode ?? null,
      managedVaultPath: params.targetMode === "managed-separate" ? newVaultPath : null,
      pendingGitInitChoice: null,
      initializedAsGitRepo: canonical.isGitRepo,
      ...(validatedBackup !== undefined ? { backup: validatedBackup } : {}),
    },
  });

  if (params.targetMode === "managed-separate") {
    ensureManagedVaultGitRepo(newVaultPath, { author: options.author });
    runGit(newVaultPath, ["add", "-A"]);
    const dirty = tryGit(newVaultPath, ["status", "--porcelain"]);
    if (dirty !== null) {
      runGit(newVaultPath, [
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "wiki: move vault to managed-separate storage",
      ]);
    }
    // Remove wiki/ and .wikiwiz/ from the code repo so zero pointer files remain (`D018`).
    if (fs.existsSync(oldNodesDir) && countMarkdownFiles(newNodesDir) >= countMarkdownFiles(oldNodesDir)) {
      fs.rmSync(oldNodesDir, { recursive: true, force: true });
    }
    const oldWikiWizDir = path.join(previousVaultPath, ".wikiwiz");
    if (fs.existsSync(oldWikiWizDir)) {
      fs.rmSync(oldWikiWizDir, { recursive: true, force: true });
    }
  } else {
    // Moving back from managed-separate -> in-repo: remove temporary managed vault directory.
    if (fs.existsSync(previousVaultPath) && previousVaultPath !== canonical.projectRoot) {
      fs.rmSync(previousVaultPath, { recursive: true, force: true });
    }
  }

  const { document } = readStorageBindings(options);
  writeStorageBindings(
    upsertStorageBinding(document, {
      canonicalProjectKey: canonical.canonicalProjectKey,
      projectRoot: canonical.projectRoot,
      workspaceId,
      workspaceName,
      isGitRepo: canonical.isGitRepo,
      mode: params.targetMode,
      ...(params.targetMode === "managed-separate" ? { managedVaultPath: newVaultPath } : {}),
      ...(nextInRepoHistoryMode !== undefined ? { inRepoHistoryMode: nextInRepoHistoryMode } : {}),
      initializedAsGitRepo: canonical.isGitRepo,
      ...(nextBackup !== undefined ? { backup: nextBackup } : {}),
      syncHealth: "idle",
      syncMessage: null,
      ...(currentLoc.binding?.lastSyncedAt !== undefined
        ? { lastSyncedAt: currentLoc.binding.lastSyncedAt }
        : {}),
      updatedAt: new Date().toISOString(),
    }),
    options,
  );
  registerProjectInRegistry(workspaceId, canonical.projectRoot, workspaceName, options, {
    storageMode: params.targetMode,
    managedVaultPath: params.targetMode === "managed-separate" ? newVaultPath : "",
  });

  options.refreshRuntime?.(newVaultPath);
  return {
    moved: true,
    previousMode,
    previousVaultPath,
    newMode: params.targetMode,
    newVaultPath,
    filesMovedCount,
    status: buildStatusResult(canonical.projectRoot, options),
  };
}

// ---------------------------------------------------------------------------
// Backup & Zero-Loss Sync (`storage.syncNow`)
// ---------------------------------------------------------------------------

interface SyncMetaState {
  readonly lastSyncedRemoteSha?: string;
}

function readSyncState(vaultRoot: string): SyncMetaState {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(vaultRoot, ".wikiwiz", SYNC_STATE_FILENAME), "utf8"),
    ) as SyncMetaState;
  } catch {
    return {};
  }
}

function writeSyncState(vaultRoot: string, state: SyncMetaState): void {
  const filePath = path.join(vaultRoot, ".wikiwiz", SYNC_STATE_FILENAME);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function listMarkdownRelativePaths(vaultRoot: string, nodesDir: string): string[] {
  const baseDir = path.join(vaultRoot, nodesDir);
  if (!fs.existsSync(baseDir)) {
    return [];
  }
  const results: string[] = [];
  const walk = (dir: string, relPrefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = `${relPrefix}/${entry.name}`;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        results.push(rel);
      }
    }
  };
  walk(baseDir, nodesDir);
  return results.sort();
}

function readCommitAuthorMeta(
  repoRoot: string,
  ref: string,
): { readonly email: string; readonly name: string; readonly timestampSec: number } {
  const raw = tryGit(repoRoot, ["log", "-1", "--format=%ae%n%an%n%ct", ref]);
  if (raw === null) {
    return { email: "", name: "", timestampSec: 0 };
  }
  const [email = "", name = "", ts = "0"] = raw.split(/\r?\n/u);
  const parsedTs = Number.parseInt(ts, 10);
  return {
    email: email.trim().toLowerCase(),
    name: name.trim(),
    timestampSec: Number.isFinite(parsedTs) ? parsedTs : 0,
  };
}

function readGitBlobOrNull(repoRoot: string, ref: string, repoRelativePath: string): string | null {
  try {
    return execFileSync("git", ["-C", repoRoot, "show", `${ref}:${repoRelativePath}`], {
      encoding: "utf8",
      timeout: GIT_SYNC_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

function listGitTreeMarkdownPaths(
  repoRoot: string,
  ref: string,
  subPrefix: string,
): string[] {
  const out = tryGit(repoRoot, ["ls-tree", "-r", "--name-only", "-z", ref, "--", subPrefix]);
  if (out === null) {
    return [];
  }
  return out
    .split("\u0000")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p.endsWith(".md"))
    .sort();
}

interface ReconcileOutcome {
  readonly conflictProposalIds: readonly string[];
  readonly stashedChangeIds: readonly string[];
  readonly changed: boolean;
}

function reconcileDivergedMarkdownFile(input: {
  readonly vaultRoot: string;
  readonly manifest: WorkspaceManifest;
  readonly relativePath: string;
  readonly baseMarkdown: string | null;
  readonly oursMarkdown: string | null;
  readonly theirsMarkdown: string | null;
  readonly oursAuthor: { readonly email: string; readonly name: string; readonly timestampSec: number };
  readonly theirsAuthor: { readonly email: string; readonly name: string; readonly timestampSec: number };
  readonly remoteCommitSha: string;
  readonly stagingDbPath: string;
}): {
  readonly finalMarkdown: string | null;
  readonly stashedChangeId?: string;
  readonly conflictProposalId?: string;
} {
  const { oursMarkdown, theirsMarkdown, baseMarkdown } = input;
  if (oursMarkdown === theirsMarkdown) {
    return { finalMarkdown: oursMarkdown };
  }
  if (baseMarkdown !== null && oursMarkdown === baseMarkdown) {
    return { finalMarkdown: theirsMarkdown };
  }
  if (baseMarkdown !== null && theirsMarkdown === baseMarkdown) {
    return { finalMarkdown: oursMarkdown };
  }
  if (oursMarkdown === null && theirsMarkdown !== null) {
    return { finalMarkdown: theirsMarkdown };
  }
  if (theirsMarkdown === null && oursMarkdown !== null) {
    return { finalMarkdown: oursMarkdown };
  }
  if (oursMarkdown === null || theirsMarkdown === null) {
    return { finalMarkdown: oursMarkdown ?? theirsMarkdown };
  }

  const merge = threeWayMergeMarkdown(baseMarkdown, oursMarkdown, theirsMarkdown);
  if (merge.clean) {
    return { finalMarkdown: merge.mergedMarkdown };
  }

  const parsedOurs = parseWikiNode({
    rawMarkdown: oursMarkdown,
    relativePath: input.relativePath,
    workspaceId: input.manifest.workspace.id,
    vaultRole: input.manifest.workspace.role,
    inherited: false,
    sourceRef: "worktree",
    commitSha: null,
    blobSha: null,
  });
  const nodeId =
    parsedOurs.node?.id ??
    path.posix.basename(input.relativePath, ".md");
  const nodeTitle = parsedOurs.node?.title ?? nodeId;
  const nodeType: NodeType = parsedOurs.node?.type ?? "note";
  const nodeStatus = parsedOurs.node?.status ?? "exploratory";

  const oursEmail = input.oursAuthor.email.trim().toLowerCase();
  const theirsEmail = input.theirsAuthor.email.trim().toLowerCase();
  const isSameAuthor =
    oursEmail.length > 0 &&
    oursEmail !== WIKIWIZ_FALLBACK_AUTHOR_EMAIL &&
    oursEmail === theirsEmail;

  const recentStore = openRecentChangesStore(input.stagingDbPath);
  try {
    if (isSameAuthor) {
      // Solo collision: keep newest automatically and stash older version in Recent changes (`D018` §5).
      const theirsIsNewer = input.theirsAuthor.timestampSec > input.oursAuthor.timestampSec;
      const winningMarkdown = theirsIsNewer
        ? merge.theirsPreferredMarkdown
        : merge.mergedMarkdown;
      const losingMarkdown = theirsIsNewer ? oursMarkdown : theirsMarkdown;
      const stashed = recentStore.recordChange({
        nodeId,
        relativePath: input.relativePath,
        tier: "auto-saved",
        origin: "sync-stash",
        nodeTitle,
        summary: `Kept newest version during solo sync; stashed older version (${merge.conflictingSections.map((s) => s.heading).join(", ")})`,
        beforeMarkdown: losingMarkdown,
        afterMarkdown: winningMarkdown,
      });
      return {
        finalMarkdown: winningMarkdown,
        stashedChangeId: stashed.changeId,
      };
    }

    // Multi-author collision: keep local intact (0 conflict markers), stash theirs, stage section-only Inbox proposal.
    const stashed = recentStore.recordChange({
      nodeId,
      relativePath: input.relativePath,
      tier: "auto-saved",
      origin: "sync-stash",
      nodeTitle,
      summary: `Saved teammate version from ${input.theirsAuthor.name || input.theirsAuthor.email || "teammate"} before Inbox conflict review`,
      beforeMarkdown: theirsMarkdown,
      afterMarkdown: oursMarkdown,
    });

    const stagingStore = openStagingStore(input.stagingDbPath);
    try {
      const baseSha256 = createHash("sha256").update(oursMarkdown, "utf8").digest("hex");
      const sectionHeadings = merge.conflictingSections.map((s) => s.heading).join(", ");
      const collapsedNote =
        merge.autoMergedSectionCount > 0
          ? ` (${merge.autoMergedSectionCount} non-conflicting section(s) auto-merged/collapsed)`
          : "";
      const proposal: StagedProposalRecord = stagingStore.submitProposal({
        operation: "patch-node",
        targetNodeId: nodeId,
        candidateNodeType: nodeType,
        candidateEpistemicStatus: nodeStatus,
        targetRelativePath: input.relativePath,
        baseContentSha256: baseSha256,
        proposedMarkdown: merge.theirsPreferredMarkdown,
        structuredPatch: {
          kind: "multi-author-sync-conflict",
          conflictReason: "multi-author-sync-conflict",
          autoMergedSectionCount: merge.autoMergedSectionCount,
          frontmatterConflict: merge.frontmatterConflict,
          conflictingSections: merge.conflictingSections,
          remoteAuthor: input.theirsAuthor,
          remoteCommitSha: input.remoteCommitSha,
        },
        rationale: `Multi-author sync conflict on section(s): ${sectionHeadings}${collapsedNote}. Choose Keep mine or Use theirs in Inbox.`,
        producerId: "wikiwiz-sync",
        modelTier: "human",
        provenanceRefs: [
          {
            uri: `git-commit:${input.remoteCommitSha}`,
            kind: "git-commit",
            excerpt: `Conflicting sections: ${sectionHeadings}`,
          },
        ],
      });
      return {
        finalMarkdown: oursMarkdown,
        stashedChangeId: stashed.changeId,
        conflictProposalId: proposal.proposalId,
      };
    } finally {
      stagingStore.close();
    }
  } finally {
    recentStore.close();
  }
}

function updateBindingSyncMetadata(
  canonicalProjectKey: string,
  projectRoot: string,
  patch: {
    readonly syncHealth: SyncHealthState;
    readonly syncMessage: string | null;
    readonly lastSyncedAt?: string | null;
  },
  options: StorageServiceOptions,
): void {
  const { document } = readStorageBindings(options);
  const existing = document.bindings.find(
    (b) => b.canonicalProjectKey === canonicalProjectKey || b.projectRoot === projectRoot,
  );
  if (existing === undefined) {
    return;
  }
  writeStorageBindings(
    upsertStorageBinding(document, {
      ...existing,
      syncHealth: patch.syncHealth,
      syncMessage: patch.syncMessage,
      ...(patch.lastSyncedAt !== undefined ? { lastSyncedAt: patch.lastSyncedAt } : {}),
      updatedAt: new Date().toISOString(),
    }),
    options,
  );
}

function ensureUnifiedCloneReady(
  homeDir: string,
  remoteUrl: string,
  branch: string,
  author?: { readonly name: string; readonly email: string },
): { readonly cloneDir: string; readonly remoteHeadSha: string | null } {
  const remoteKey = normalizeGitRemoteUrl(remoteUrl) || remoteUrl;
  const cloneHash = createHash("sha256").update(remoteKey).digest("hex").slice(0, 12);
  const cloneDir = path.join(homeDir, "backups", "unified", cloneHash);

  if (!fs.existsSync(path.join(cloneDir, ".git"))) {
    fs.mkdirSync(path.dirname(cloneDir), { recursive: true });
    try {
      runGit(path.dirname(cloneDir), ["clone", "-q", remoteUrl, cloneDir]);
    } catch {
      fs.mkdirSync(cloneDir, { recursive: true });
      ensureManagedVaultGitRepo(cloneDir, { author });
      runGit(cloneDir, ["remote", "add", "origin", remoteUrl]);
    }
  } else {
    const existingRemote = tryGit(cloneDir, ["remote", "get-url", "origin"]);
    if (existingRemote === null) {
      runGit(cloneDir, ["remote", "add", "origin", remoteUrl]);
    } else if (existingRemote !== remoteUrl) {
      runGit(cloneDir, ["remote", "set-url", "origin", remoteUrl]);
    }
  }

  ensureManagedVaultGitRepo(cloneDir, { author });

  // Fetch remote branch if present.
  try {
    runGit(cloneDir, ["fetch", "-q", "origin", branch]);
  } catch {
    // Empty remote repository without branch yet is normal on first sync.
  }

  const remoteRef = `refs/remotes/origin/${branch}`;
  const remoteHeadSha = tryGit(cloneDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`]);
  const localBranchRef = `refs/heads/${branch}`;
  const localHeadSha = tryGit(cloneDir, ["rev-parse", "--verify", "--quiet", `${localBranchRef}^{commit}`]);

  if (remoteHeadSha !== null) {
    if (localHeadSha === null) {
      runGit(cloneDir, ["checkout", "-q", "-B", branch, remoteHeadSha]);
    } else if (localHeadSha !== remoteHeadSha) {
      const isAncestor = tryGit(cloneDir, ["merge-base", "--is-ancestor", localHeadSha, remoteHeadSha]);
      if (isAncestor === null) {
        // Fast-forward or reset unified clone to remote head before applying per-vault 3-way merge.
        const remoteIsAncestor = tryGit(cloneDir, ["merge-base", "--is-ancestor", remoteHeadSha, localHeadSha]);
        if (remoteIsAncestor === null) {
          // Remote has commits local clone hasn't pulled; reset local unified clone to remoteHeadSha
          // (vault's own local managedVaultPath holds local edits for 3-way merge).
          runGit(cloneDir, ["checkout", "-q", "-B", branch, remoteHeadSha]);
        }
      } else {
        runGit(cloneDir, ["checkout", "-q", "-B", branch, remoteHeadSha]);
      }
    }
  } else if (localHeadSha === null) {
    tryGit(cloneDir, ["checkout", "-q", "-B", branch]);
  }

  return { cloneDir, remoteHeadSha };
}

function syncManagedVaultWithUnifiedBackup(input: {
  readonly vaultRoot: string;
  readonly projectRoot: string;
  readonly manifest: WorkspaceManifest;
  readonly backup: WorkspaceBackupConfig;
  readonly pull: boolean;
  readonly push: boolean;
  readonly homeDir: string;
  readonly author?: { readonly name: string; readonly email: string };
}): {
  readonly commitSha: string | null;
  readonly pulledCommitSha: string | null;
  readonly pushed: boolean;
  readonly conflictProposalIds: readonly string[];
  readonly stashedChangeIds: readonly string[];
  readonly message: string;
} {
  const remoteUrl = input.backup.remoteUrl!;
  const branch = input.backup.branch || "main";
  const nodesDir = input.manifest.workspace.nodesDir;
  const vaultSlug = input.backup.vaultSlug || path.basename(input.vaultRoot);
  const stagingDbPath = path.join(input.vaultRoot, ".wikiwiz", "staging.sqlite");

  const { cloneDir, remoteHeadSha } = ensureUnifiedCloneReady(
    input.homeDir,
    remoteUrl,
    branch,
    input.author,
  );

  const conflictProposalIds: string[] = [];
  const stashedChangeIds: string[] = [];
  const syncState = readSyncState(input.vaultRoot);
  const vaultPrefixInClone = `vaults/${vaultSlug}`;

  // 1. Pull & 3-way reconcile against remote if present
  if (input.pull && remoteHeadSha !== null) {
    const baseSha = syncState.lastSyncedRemoteSha ?? null;
    const basePaths =
      baseSha !== null
        ? listGitTreeMarkdownPaths(cloneDir, baseSha, `${vaultPrefixInClone}/${nodesDir}`)
        : [];
    const remotePaths = listGitTreeMarkdownPaths(
      cloneDir,
      remoteHeadSha,
      `${vaultPrefixInClone}/${nodesDir}`,
    );
    const localPaths = listMarkdownRelativePaths(input.vaultRoot, nodesDir);

    const allRelPaths = new Set<string>(localPaths);
    for (const p of [...basePaths, ...remotePaths]) {
      const prefix = `${vaultPrefixInClone}/`;
      if (p.startsWith(prefix)) {
        allRelPaths.add(p.slice(prefix.length));
      }
    }

    const oursAuthor = readCommitAuthorMeta(input.vaultRoot, "HEAD");
    const theirsAuthor = readCommitAuthorMeta(cloneDir, remoteHeadSha);
    const updatedPaths: string[] = [];

    for (const relPath of [...allRelPaths].sort()) {
      const cloneRelPath = `${vaultPrefixInClone}/${relPath}`;
      const baseMarkdown =
        baseSha !== null ? readGitBlobOrNull(cloneDir, baseSha, cloneRelPath) : null;
      const theirsMarkdown = readGitBlobOrNull(cloneDir, remoteHeadSha, cloneRelPath);
      const localAbs = path.join(input.vaultRoot, ...relPath.split("/"));
      const oursMarkdown = fs.existsSync(localAbs) ? fs.readFileSync(localAbs, "utf8") : null;

      if (theirsMarkdown === null && oursMarkdown === null) {
        continue;
      }

      const reconciled = reconcileDivergedMarkdownFile({
        vaultRoot: input.vaultRoot,
        manifest: input.manifest,
        relativePath: relPath,
        baseMarkdown,
        oursMarkdown,
        theirsMarkdown,
        oursAuthor,
        theirsAuthor,
        remoteCommitSha: remoteHeadSha,
        stagingDbPath,
      });
      if (reconciled.stashedChangeId !== undefined) {
        stashedChangeIds.push(reconciled.stashedChangeId);
      }
      if (reconciled.conflictProposalId !== undefined) {
        conflictProposalIds.push(reconciled.conflictProposalId);
      }
      if (reconciled.finalMarkdown !== oursMarkdown) {
        updatedPaths.push(relPath);
        if (reconciled.finalMarkdown === null) {
          fs.rmSync(localAbs, { force: true });
        } else {
          fs.mkdirSync(path.dirname(localAbs), { recursive: true });
          fs.writeFileSync(localAbs, reconciled.finalMarkdown, "utf8");
        }
      }
    }

    if (updatedPaths.length > 0) {
      // Commit only the pulled/merged updates inside the vault locally.
      const mergedCommit = commitWikiChanges({
        workspacePath: input.vaultRoot,
        manifest: input.manifest,
        paths: updatedPaths,
        message: "wiki: sync merged updates from unified backup",
        ...(input.author !== undefined ? { author: input.author } : {}),
      });
      void mergedCommit;
    }
  }

  // 2. Mirror local vault + flipped-pointer address book into unified clone and push
  let pushed = false;
  if (input.push && conflictProposalIds.length === 0) {
    const destVaultDir = path.join(cloneDir, "vaults", vaultSlug);
    const destNodesDir = path.join(destVaultDir, nodesDir);
    fs.rmSync(destNodesDir, { recursive: true, force: true });
    copyTreeFiltered(path.join(input.vaultRoot, nodesDir), destNodesDir);
    const localConfig = path.join(input.vaultRoot, WORKSPACE_MANIFEST_RELATIVE_PATH);
    if (fs.existsSync(localConfig)) {
      fs.mkdirSync(path.join(destVaultDir, ".wikiwiz"), { recursive: true });
      fs.copyFileSync(localConfig, path.join(destVaultDir, WORKSPACE_MANIFEST_RELATIVE_PATH));
    }

    // Update flipped-pointer address book inside unified backup repo (NEVER in code repo!)
    const fingerprint = computeProjectFingerprint(input.projectRoot);
    const book = readUnifiedAddressBook(cloneDir);
    const entry: UnifiedAddressBookEntry = {
      vaultSlug,
      workspaceId: input.manifest.workspace.id,
      workspaceName: input.manifest.workspace.name,
      ...(fingerprint.normalizedRemoteUrl !== undefined
        ? { normalizedRemoteUrl: fingerprint.normalizedRemoteUrl }
        : {}),
      ...(fingerprint.rootCommitSha !== undefined
        ? { rootCommitSha: fingerprint.rootCommitSha }
        : {}),
      folderBasename: fingerprint.folderBasename,
      isGitRepo: fingerprint.isGitRepo,
      updatedAt: new Date().toISOString(),
    };
    writeUnifiedAddressBook(cloneDir, {
      version: 1,
      vaults: [...book.vaults.filter((v) => v.vaultSlug !== vaultSlug), entry],
    });

    runGit(cloneDir, ["add", "-A"]);
    const cloneDirty = tryGit(cloneDir, ["status", "--porcelain"]);
    if (cloneDirty !== null) {
      runGit(cloneDir, [
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        `wiki: backup ${vaultSlug}`,
      ]);
    }
    const cloneHead = readHeadSha(cloneDir);
    if (cloneHead !== null) {
      runGit(cloneDir, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
      pushed = true;
      writeSyncState(input.vaultRoot, { lastSyncedRemoteSha: cloneHead });
    }
  } else if (remoteHeadSha !== null && conflictProposalIds.length === 0) {
    writeSyncState(input.vaultRoot, { lastSyncedRemoteSha: remoteHeadSha });
  }

  return {
    commitSha: readHeadSha(input.vaultRoot),
    pulledCommitSha: remoteHeadSha,
    pushed,
    conflictProposalIds,
    stashedChangeIds,
    message:
      conflictProposalIds.length > 0
        ? `Sync paused: ${conflictProposalIds.length} multi-author conflict(s) staged in Inbox.`
        : stashedChangeIds.length > 0
          ? `Synced with ${stashedChangeIds.length} solo conflict(s) resolved (newest kept; older stashed in Recent changes).`
          : "Synced with unified backup.",
  };
}

function syncVaultWithDedicatedBackup(input: {
  readonly vaultRoot: string;
  readonly manifest: WorkspaceManifest;
  readonly backup: WorkspaceBackupConfig;
  readonly pull: boolean;
  readonly push: boolean;
  readonly author?: { readonly name: string; readonly email: string };
}): {
  readonly commitSha: string | null;
  readonly pulledCommitSha: string | null;
  readonly pushed: boolean;
  readonly conflictProposalIds: readonly string[];
  readonly stashedChangeIds: readonly string[];
  readonly message: string;
} {
  const remoteUrl = input.backup.remoteUrl!;
  const branch = input.backup.branch || "main";
  const nodesDir = input.manifest.workspace.nodesDir;
  const stagingDbPath = path.join(input.vaultRoot, ".wikiwiz", "staging.sqlite");

  const existingRemote = tryGit(input.vaultRoot, ["remote", "get-url", "wikiwiz-backup"]);
  if (existingRemote === null) {
    runGit(input.vaultRoot, ["remote", "add", "wikiwiz-backup", remoteUrl]);
  } else if (existingRemote !== remoteUrl) {
    runGit(input.vaultRoot, ["remote", "set-url", "wikiwiz-backup", remoteUrl]);
  }

  const trackingRef = `refs/wikiwiz-backup/${branch}`;
  try {
    runGit(input.vaultRoot, ["fetch", "-q", "wikiwiz-backup", `${branch}:${trackingRef}`]);
  } catch {
    // Empty remote repository without target branch yet.
  }

  const remoteHeadSha = tryGit(input.vaultRoot, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${trackingRef}^{commit}`,
  ]);
  const localHeadSha = readHeadSha(input.vaultRoot);
  const conflictProposalIds: string[] = [];
  const stashedChangeIds: string[] = [];

  if (input.pull && remoteHeadSha !== null && remoteHeadSha !== localHeadSha) {
    const mergeBaseSha =
      localHeadSha !== null
        ? tryGit(input.vaultRoot, ["merge-base", localHeadSha, remoteHeadSha])
        : null;

    if (mergeBaseSha !== remoteHeadSha) {
      // Remote has commits local doesn't have: 3-way merge without writing `<<<<<<<` markers!
      const basePaths =
        mergeBaseSha !== null
          ? listGitTreeMarkdownPaths(input.vaultRoot, mergeBaseSha, nodesDir)
          : [];
      const remotePaths = listGitTreeMarkdownPaths(input.vaultRoot, remoteHeadSha, nodesDir);
      const localPaths = listMarkdownRelativePaths(input.vaultRoot, nodesDir);
      const allPaths = [...new Set([...basePaths, ...remotePaths, ...localPaths])].sort();

      const oursAuthor = readCommitAuthorMeta(input.vaultRoot, "HEAD");
      const theirsAuthor = readCommitAuthorMeta(input.vaultRoot, remoteHeadSha);

      for (const relPath of allPaths) {
        const baseMarkdown =
          mergeBaseSha !== null ? readGitBlobOrNull(input.vaultRoot, mergeBaseSha, relPath) : null;
        const theirsMarkdown = readGitBlobOrNull(input.vaultRoot, remoteHeadSha, relPath);
        const localAbs = path.join(input.vaultRoot, ...relPath.split("/"));
        const oursMarkdown = fs.existsSync(localAbs) ? fs.readFileSync(localAbs, "utf8") : null;

        const reconciled = reconcileDivergedMarkdownFile({
          vaultRoot: input.vaultRoot,
          manifest: input.manifest,
          relativePath: relPath,
          baseMarkdown,
          oursMarkdown,
          theirsMarkdown,
          oursAuthor,
          theirsAuthor,
          remoteCommitSha: remoteHeadSha,
          stagingDbPath,
        });
        if (reconciled.stashedChangeId !== undefined) {
          stashedChangeIds.push(reconciled.stashedChangeId);
        }
        if (reconciled.conflictProposalId !== undefined) {
          conflictProposalIds.push(reconciled.conflictProposalId);
        }
        if (reconciled.finalMarkdown !== oursMarkdown) {
          if (reconciled.finalMarkdown === null) {
            fs.rmSync(localAbs, { force: true });
          } else {
            fs.mkdirSync(path.dirname(localAbs), { recursive: true });
            fs.writeFileSync(localAbs, reconciled.finalMarkdown, "utf8");
          }
        }
      }

      if (conflictProposalIds.length === 0) {
        // Build the merged tree in an isolated index so real code index entries are never disturbed.
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-sync-merge-"));
        try {
          const indexPath = path.join(tempRoot, "index");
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
          if (localHeadSha !== null) {
            runGit(input.vaultRoot, ["read-tree", `${localHeadSha}^{tree}`], env);
          }
          const mergedPaths = [...new Set([...remotePaths, ...localPaths])].sort();
          for (const relPath of mergedPaths) {
            const absPath = path.join(input.vaultRoot, ...relPath.split("/"));
            if (!fs.existsSync(absPath)) {
              tryGit(input.vaultRoot, ["update-index", "--force-remove", "--", relPath], env);
              continue;
            }
            const blobSha = runGit(input.vaultRoot, ["hash-object", "-w", "--", absPath]);
            runGit(
              input.vaultRoot,
              ["update-index", "--add", "--replace", "--cacheinfo", `100644,${blobSha},${relPath}`],
              env,
            );
          }
          const mergedTree = runGit(input.vaultRoot, ["write-tree"], env);
          const parents =
            localHeadSha !== null
              ? ["-p", localHeadSha, "-p", remoteHeadSha]
              : ["-p", remoteHeadSha];
          const mergeCommit = runGit(
            input.vaultRoot,
            ["commit-tree", mergedTree, ...parents, "-m", "wiki: sync 3-way merge"],
            env,
          );
          const attachedBranch = tryGit(input.vaultRoot, ["symbolic-ref", "--quiet", "HEAD"]);
          const targetRef = attachedBranch ?? "HEAD";
          runGit(input.vaultRoot, ["update-ref", targetRef, mergeCommit]);
          for (const relPath of mergedPaths) {
            const absPath = path.join(input.vaultRoot, ...relPath.split("/"));
            if (fs.existsSync(absPath)) {
              tryGit(input.vaultRoot, ["update-index", "--add", "--remove", "--", relPath]);
            } else {
              tryGit(input.vaultRoot, ["update-index", "--force-remove", "--", relPath]);
            }
          }
        } finally {
          fs.rmSync(tempRoot, { recursive: true, force: true });
        }
      }
    }
  }

  let pushed = false;
  if (input.push && conflictProposalIds.length === 0) {
    runGit(input.vaultRoot, ["push", "-q", "wikiwiz-backup", `HEAD:refs/heads/${branch}`]);
    pushed = true;
  }

  return {
    commitSha: readHeadSha(input.vaultRoot),
    pulledCommitSha: remoteHeadSha,
    pushed,
    conflictProposalIds,
    stashedChangeIds,
    message:
      conflictProposalIds.length > 0
        ? `Sync paused: ${conflictProposalIds.length} multi-author conflict(s) staged in Inbox.`
        : stashedChangeIds.length > 0
          ? `Synced with ${stashedChangeIds.length} solo conflict(s) resolved (newest kept; older stashed in Recent changes).`
          : "Synced with dedicated backup.",
  };
}

/**
 * Reconnects a project folder on a new machine from an existing `unified` backup repository
 * via flipped-pointer address-book auto-matching (`D018` §3.2).
 */
export function connectUnifiedBackupAndMatch(
  projectPath: string,
  backupRemoteUrl: string,
  options: StorageServiceOptions & { readonly branch?: string; readonly confirmFolderMatch?: boolean } = {},
): {
  readonly matched: UnifiedAddressBookMatch | null;
  readonly configured: StorageConfigureResult | null;
} {
  const canonical = resolveCanonicalProjectRoot(projectPath);
  const homeDir = resolveStorageHomeDir(options);
  const branch = options.branch || "main";
  const { cloneDir } = ensureUnifiedCloneReady(homeDir, backupRemoteUrl, branch, options.author);
  const book = readUnifiedAddressBook(cloneDir);
  const fingerprint = computeProjectFingerprint(canonical.projectRoot);
  const match = matchProjectInAddressBook(fingerprint, book.vaults);
  if (match === null) {
    return { matched: null, configured: null };
  }
  if (match.requiresConfirmation && options.confirmFolderMatch !== true) {
    return { matched: match, configured: null };
  }

  const configured = storageConfigure(
    canonical.projectRoot,
    {
      workspacePath: canonical.projectRoot,
      mode: "managed-separate",
      backup: {
        enabled: true,
        scope: "unified",
        remoteUrl: backupRemoteUrl,
        branch,
        vaultSlug: match.entry.vaultSlug,
      },
    },
    undefined,
    options,
  );
  const loc = resolveVaultLocation(canonical.projectRoot, options);
  const sourceDir = path.join(cloneDir, "vaults", match.entry.vaultSlug);
  if (fs.existsSync(sourceDir)) {
    copyTreeFiltered(sourceDir, loc.vaultRoot);
    ensureManagedVaultGitRepo(loc.vaultRoot, { author: options.author });
    runGit(loc.vaultRoot, ["add", "-A"]);
    const dirty = tryGit(loc.vaultRoot, ["status", "--porcelain"]);
    if (dirty !== null) {
      runGit(loc.vaultRoot, [
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "wiki: hydrate vault from unified backup",
      ]);
    }
  }
  return { matched: match, configured };
}

export function storageSyncNow(
  target: WorkspaceRuntime | string | undefined,
  params: StorageSyncNowParams,
  signal?: AbortSignal,
  options: StorageServiceOptions = {},
): StorageSyncNowResult {
  assertNotAborted(signal);
  const requested = resolveRuntimeOrPath(target, params?.workspacePath);
  const location = resolveVaultLocation(requested, options);
  const queue = options.queue ?? getSharedBackgroundCommitQueue();
  const manifest = readManifestFromVault(location.vaultRoot);

  if (manifest === null) {
    throw validationError(
      "storage.syncNow requires an initialized WikiWiz vault (.wikiwiz/config.yaml).",
      { workspacePath: location.projectRoot, vaultPath: location.vaultRoot },
    );
  }

  // 1. Flush pending quiet-window WikiWiz writes first.
  const flushed = queue.flush(location.vaultRoot);
  if (flushed.status === "deferred") {
    updateBindingSyncMetadata(
      location.canonicalProjectKey,
      location.projectRoot,
      { syncHealth: "paused", syncMessage: flushed.message },
      options,
    );
    return {
      synced: false,
      syncHealth: "paused",
      commitSha: null,
      message: flushed.message,
      status: buildStatusResult(location.projectRoot, options),
    };
  }
  if (flushed.status === "failed") {
    updateBindingSyncMetadata(
      location.canonicalProjectKey,
      location.projectRoot,
      { syncHealth: "paused", syncMessage: flushed.message },
      options,
    );
    return {
      synced: false,
      syncHealth: "paused",
      commitSha: null,
      message: flushed.message,
      status: buildStatusResult(location.projectRoot, options),
    };
  }

  let localCommitSha: string | null = flushed.commitSha;
  // Also commit any remaining uncommitted wiki files if we are in managed-separate or auto-background.
  const inRepoHistoryMode =
    location.binding?.inRepoHistoryMode ??
    readManifestExtendedFields(location.vaultRoot).storageConfig?.inRepoHistoryMode;

  if (
    localCommitSha === null &&
    (location.mode === "managed-separate" || inRepoHistoryMode === "auto-background")
  ) {
    let wikiWizPaths: readonly string[] | undefined;
    let uncommittedChangeIds: readonly string[] = [];
    const stagingDbPath = path.resolve(
      location.vaultRoot,
      manifest.storage.stagingStore || ".wikiwiz/staging.sqlite",
    );

    if (location.mode === "in-repo") {
      // In `in-repo` `auto-background` mode, never sweep external editor edits to `wiki/*.md` (`D018` §4.2).
      const recentStore = openRecentChangesStore(stagingDbPath);
      try {
        const pendingReceipts: readonly RecentChangeReceipt[] = recentStore
          .listChanges({ limit: 500, includeUndone: false })
          .filter((r) => r.gitCommitSha === null && r.relativePath.trim().length > 0);
        wikiWizPaths = [...new Set(pendingReceipts.map((r) => r.relativePath))];
        uncommittedChangeIds = pendingReceipts.map((r) => r.changeId);
      } finally {
        recentStore.close();
      }
    }

    if (wikiWizPaths === undefined || wikiWizPaths.length > 0) {
      const safety = inspectGitCommitSafety(location.vaultRoot);
      if (!safety.safe) {
        updateBindingSyncMetadata(
          location.canonicalProjectKey,
          location.projectRoot,
          { syncHealth: "paused", syncMessage: safety.message },
          options,
        );
        return {
          synced: false,
          syncHealth: "paused",
          commitSha: null,
          message: safety.message,
          status: buildStatusResult(location.projectRoot, options),
        };
      }
      const commitRes = commitWikiChanges({
        workspacePath: location.vaultRoot,
        manifest,
        ...(wikiWizPaths !== undefined ? { paths: wikiWizPaths } : {}),
        includeExploratory: true,
        ...(options.author !== undefined ? { author: options.author } : {}),
      });
      localCommitSha = commitRes.commitSha;
      if (
        commitRes.committed &&
        commitRes.commitSha !== null &&
        uncommittedChangeIds.length > 0
      ) {
        const attachStore = openRecentChangesStore(stagingDbPath);
        try {
          attachStore.attachCommitSha(uncommittedChangeIds, commitRes.commitSha);
        } finally {
          attachStore.close();
        }
      }
    }
  }

  const backup =
    location.binding?.backup ?? readManifestExtendedFields(location.vaultRoot).storageConfig?.backup;

  if (backup === undefined || backup === null || !backup.enabled || !backup.remoteUrl) {
    const nowIso = new Date().toISOString();
    updateBindingSyncMetadata(
      location.canonicalProjectKey,
      location.projectRoot,
      { syncHealth: "synced", syncMessage: null, lastSyncedAt: nowIso },
      options,
    );
    return {
      synced: true,
      syncHealth: "synced",
      commitSha: localCommitSha ?? readHeadSha(location.vaultRoot),
      pushed: false,
      message:
        localCommitSha !== null
          ? "Committed pending wiki updates locally."
          : "Vault is up to date.",
      status: buildStatusResult(location.projectRoot, options),
    };
  }

  const pull = params.pull !== false;
  const push = params.push !== false;
  const homeDir = resolveStorageHomeDir(options);

  try {
    const remoteResult =
      backup.scope === "unified"
        ? syncManagedVaultWithUnifiedBackup({
            vaultRoot: location.vaultRoot,
            projectRoot: location.projectRoot,
            manifest,
            backup,
            pull,
            push,
            homeDir,
            author: options.author,
          })
        : syncVaultWithDedicatedBackup({
            vaultRoot: location.vaultRoot,
            manifest,
            backup,
            pull,
            push,
            author: options.author,
          });

    const syncHealth: SyncHealthState =
      remoteResult.conflictProposalIds.length > 0 ? "conflict" : "synced";
    const nowIso = new Date().toISOString();
    updateBindingSyncMetadata(
      location.canonicalProjectKey,
      location.projectRoot,
      {
        syncHealth,
        syncMessage: remoteResult.conflictProposalIds.length > 0 ? remoteResult.message : null,
        ...(syncHealth === "synced" ? { lastSyncedAt: nowIso } : {}),
      },
      options,
    );
    options.refreshRuntime?.(location.vaultRoot);

    return {
      synced: remoteResult.conflictProposalIds.length === 0,
      syncHealth,
      commitSha: remoteResult.commitSha ?? localCommitSha,
      pulledCommitSha: remoteResult.pulledCommitSha,
      pushed: remoteResult.pushed,
      ...(remoteResult.conflictProposalIds.length > 0
        ? { conflictProposalIds: remoteResult.conflictProposalIds }
        : {}),
      ...(remoteResult.stashedChangeIds.length > 0
        ? { stashedChangeIds: remoteResult.stashedChangeIds }
        : {}),
      message: remoteResult.message,
      status: buildStatusResult(location.projectRoot, options),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateBindingSyncMetadata(
      location.canonicalProjectKey,
      location.projectRoot,
      { syncHealth: "paused", syncMessage: message },
      options,
    );
    return {
      synced: false,
      syncHealth: "paused",
      commitSha: localCommitSha,
      pushed: false,
      message,
      status: buildStatusResult(location.projectRoot, options),
    };
  }
}

/** Factory returning typed RPC handlers ready for `WOS-138` wiring in `service/index.ts`. */
export function createStorageRpcHandlers(
  runtimeFor: (params: { readonly workspacePath?: string }) => WorkspaceRuntime,
  options: StorageServiceOptions = {},
): Pick<
  WikiWizSprint15HostService,
  "storage.getStatus" | "storage.configure" | "storage.moveLocation" | "storage.syncNow"
> {
  return {
    "storage.getStatus": (params, context) =>
      storageGetStatus(runtimeFor(params), params, context.signal, options),
    "storage.configure": (params, context) =>
      storageConfigure(runtimeFor(params), params, context.signal, options),
    "storage.moveLocation": (params, context) =>
      storageMoveLocation(runtimeFor(params), params, context.signal, options),
    "storage.syncNow": (params, context) =>
      storageSyncNow(runtimeFor(params), params, context.signal, options),
  };
}
