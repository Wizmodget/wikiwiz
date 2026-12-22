/**
 * Vault discovery, canonical project-root binding & manifest extension primitives (`D008`, `D012`, `D013`, `D018`).
 *
 * Supports both WikiWiz storage modes (`D018` §1):
 * - `"in-repo"`: `<project>/.wikiwiz/config.yaml` and `<project>/wiki/` live inside the project folder.
 * - `"managed-separate"`: private Markdown + Git history live under `$WIKIWIZ_HOME/vaults/<slug>-<hash>`,
 *   bound to the canonical project root (`--git-common-dir` for Git repos, realpath folder for plain
 *   folders) in `$WIKIWIZ_HOME/storage-bindings.json` with zero pointer files written into the code repo
 *   (`zero_code_repo_pointer_files: true`).
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  isApprovalCategory,
  isApprovalCategoryAction,
  isApprovalPreset,
  isBackupScope,
  isInRepoHistoryMode,
  isStorageMode,
  isSyncHealthState,
  parseYamlDocument,
} from "@wikiwiz/core";
import type {
  ApprovalCategory,
  ApprovalCategoryAction,
  ApprovalSettingsConfig,
  InRepoHistoryMode,
  StorageMode,
  SyncHealthState,
  WorkspaceBackupConfig,
  WorkspaceStorageConfig,
} from "@wikiwiz/core";

import { resolveWikiWizHomeDir } from "./workspace-registry.js";

/** Locked manifest filename relative to a workspace root. */
export const WORKSPACE_MANIFEST_RELATIVE_PATH = ".wikiwiz/config.yaml" as const;

/** Additive `$WIKIWIZ_HOME` storage-binding filename (`D018` zero-code-repo-pointer binding). */
export const STORAGE_BINDINGS_FILENAME = "storage-bindings.json" as const;
export const STORAGE_BINDINGS_VERSION = 1 as const;
const CORRUPT_BINDINGS_SUFFIX = ".corrupt" as const;

/**
 * Whether `candidateDir` is an initialized WikiWiz vault root.
 *
 * Cheap `statSync`, never throws: a missing/unreadable manifest simply means "not a vault".
 */
export function hasWikiWizManifest(candidateDir: string): boolean {
  if (typeof candidateDir !== "string" || candidateDir.trim().length === 0) {
    return false;
  }
  try {
    return fs.statSync(path.join(candidateDir, WORKSPACE_MANIFEST_RELATIVE_PATH)).isFile();
  } catch {
    return false;
  }
}

function safeRealpath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved.replace(/[\\/]+$/u, "") || resolved;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimmedOrUndefined(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function tryGitText(cwd: string, args: readonly string[]): string | null {
  try {
    const out = execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

function readLinkedGitDirPointer(candidateDir: string): string | null {
  const dotGit = path.join(candidateDir, ".git");
  try {
    if (!fs.statSync(dotGit).isFile()) {
      return null;
    }
    const raw = fs.readFileSync(dotGit, "utf8");
    const match = /^gitdir:\s*(.+?)\s*$/mu.exec(raw);
    const target = match?.[1];
    return target !== undefined && target.length > 0
      ? path.resolve(candidateDir, target)
      : null;
  } catch {
    return null;
  }
}

function primaryRepoRootFromCommonDir(commonDir: string): string | null {
  const normalized = path.resolve(commonDir);
  if (path.basename(normalized) === ".git") {
    return path.dirname(normalized);
  }
  const worktreesDir = path.dirname(normalized);
  if (
    path.basename(worktreesDir) === "worktrees" &&
    path.basename(path.dirname(worktreesDir)) === ".git"
  ) {
    return path.dirname(path.dirname(worktreesDir));
  }
  return null;
}

export interface CanonicalProjectRoot {
  /** Normalized primary project directory (`realpath`). */
  readonly projectRoot: string;
  /** `--git-common-dir` realpath for Git repositories, or `projectRoot` for plain folders. */
  readonly canonicalProjectKey: string;
  readonly isGitRepo: boolean;
}

function hasAnyAncestorDotGit(startDir: string): boolean {
  let cursor = startDir;
  for (;;) {
    try {
      fs.lstatSync(path.join(cursor, ".git"));
      return true;
    } catch {
      // Not present at this level; walk up.
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return false;
    }
    cursor = parent;
  }
}

/**
 * Resolves the canonical project root and binding key (`--git-common-dir` for Git repos,
 * folder path for plain folders) so linked `.worktrees/*` checkouts share the same binding.
 */
export function resolveCanonicalProjectRoot(candidateDir: string): CanonicalProjectRoot {
  const resolved = safeRealpath(candidateDir);

  // Fast path (~0.03 ms, 0 git spawns): inspect `.git` directly when no Git env overrides exist.
  if (
    process.env["GIT_DIR"] === undefined &&
    process.env["GIT_WORK_TREE"] === undefined
  ) {
    const dotGit = path.join(resolved, ".git");
    try {
      const stat = fs.lstatSync(dotGit);
      if (stat.isDirectory() && fs.existsSync(path.join(dotGit, "HEAD"))) {
        return {
          projectRoot: resolved,
          canonicalProjectKey: safeRealpath(dotGit),
          isGitRepo: true,
        };
      }
      if (stat.isFile()) {
        const linkedGitDir = readLinkedGitDirPointer(resolved);
        if (linkedGitDir !== null) {
          let commonDirRaw = linkedGitDir;
          const commonDirFile = path.join(linkedGitDir, "commondir");
          try {
            if (fs.existsSync(commonDirFile)) {
              const rel = fs.readFileSync(commonDirFile, "utf8").trim();
              if (rel.length > 0) {
                commonDirRaw = path.resolve(linkedGitDir, rel);
              }
            }
          } catch {
            // Fall back to linkedGitDir itself.
          }
          const commonDir = safeRealpath(commonDirRaw);
          const primaryFromCommon = primaryRepoRootFromCommonDir(commonDir);
          const projectRoot = safeRealpath(primaryFromCommon ?? resolved);
          return {
            projectRoot,
            canonicalProjectKey: commonDir,
            isGitRepo: true,
          };
        }
      }
    } catch {
      // No `.git` directly at `resolved`; check if any ancestor has `.git` before spawning git.
      if (!hasAnyAncestorDotGit(resolved)) {
        return {
          projectRoot: resolved,
          canonicalProjectKey: resolved,
          isGitRepo: false,
        };
      }
    }
  }

  const insideWorkTree = tryGitText(resolved, ["rev-parse", "--is-inside-work-tree"]);
  if (insideWorkTree === "true") {
    const commonDirRaw =
      tryGitText(resolved, ["rev-parse", "--path-format=absolute", "--git-common-dir"]) ??
      tryGitText(resolved, ["rev-parse", "--git-common-dir"]) ??
      readLinkedGitDirPointer(resolved);
    if (commonDirRaw !== null) {
      const commonDir = safeRealpath(path.resolve(resolved, commonDirRaw));
      const topLevel = tryGitText(resolved, ["rev-parse", "--show-toplevel"]);
      const primaryFromCommon = primaryRepoRootFromCommonDir(commonDir);
      const projectRoot = safeRealpath(primaryFromCommon ?? topLevel ?? resolved);
      return {
        projectRoot,
        canonicalProjectKey: commonDir,
        isGitRepo: true,
      };
    }
  }
  return {
    projectRoot: resolved,
    canonicalProjectKey: resolved,
    isGitRepo: false,
  };
}

// ---------------------------------------------------------------------------
// `$WIKIWIZ_HOME/storage-bindings.json`
// ---------------------------------------------------------------------------

export interface StorageBindingRecord {
  readonly canonicalProjectKey: string;
  readonly projectRoot: string;
  readonly workspaceId: string;
  readonly workspaceName?: string;
  readonly isGitRepo: boolean;
  readonly mode: StorageMode;
  readonly managedVaultPath?: string;
  readonly inRepoHistoryMode?: InRepoHistoryMode;
  readonly pendingGitInitChoice?: boolean;
  readonly initializedAsGitRepo?: boolean;
  readonly backup?: WorkspaceBackupConfig | null;
  readonly syncHealth?: SyncHealthState;
  readonly syncMessage?: string | null;
  readonly lastSyncedAt?: string | null;
  readonly updatedAt: string;
}

export interface StorageBindingsDocument {
  readonly version: number;
  readonly bindings: readonly StorageBindingRecord[];
}

export interface StorageBindingsReadResult {
  readonly bindingsPath: string;
  readonly homeDir: string;
  readonly document: StorageBindingsDocument;
  readonly existed: boolean;
  readonly corrupt: boolean;
}

export interface ResolveStorageHomeOptions {
  readonly registryPath?: string;
  readonly homeDir?: string;
}

export function resolveStorageHomeDir(options: ResolveStorageHomeOptions = {}): string {
  const registryPath = trimmedOrUndefined(options.registryPath);
  if (registryPath !== undefined) {
    return safeRealpath(path.dirname(path.resolve(registryPath)));
  }
  const homeDir = trimmedOrUndefined(options.homeDir);
  if (homeDir !== undefined) {
    return safeRealpath(homeDir);
  }
  return safeRealpath(resolveWikiWizHomeDir());
}

export function resolveStorageBindingsPath(options: ResolveStorageHomeOptions = {}): string {
  return path.join(resolveStorageHomeDir(options), STORAGE_BINDINGS_FILENAME);
}

export function deriveManagedVaultPath(
  projectRoot: string,
  workspaceId: string,
  canonicalProjectKey: string,
  options: ResolveStorageHomeOptions = {},
): string {
  const homeDir = resolveStorageHomeDir(options);
  const baseSlug = (workspaceId || path.basename(projectRoot) || "vault")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  const slug = baseSlug.length > 0 ? baseSlug : "vault";
  const hash = createHash("sha256").update(canonicalProjectKey).digest("hex").slice(0, 8);
  return path.join(homeDir, "vaults", `${slug}-${hash}`);
}

function parseBackupConfig(raw: unknown): WorkspaceBackupConfig | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  if (!isRecord(raw)) {
    return undefined;
  }
  const scope = isBackupScope(raw["scope"]) ? raw["scope"] : "unified";
  const enabled = typeof raw["enabled"] === "boolean" ? raw["enabled"] : false;
  const remoteUrl = trimmedOrUndefined(raw["remoteUrl"]);
  const branch = trimmedOrUndefined(raw["branch"]);
  const vaultSlug = trimmedOrUndefined(raw["vaultSlug"]);
  return {
    enabled,
    scope,
    ...(remoteUrl !== undefined ? { remoteUrl } : {}),
    ...(branch !== undefined ? { branch } : {}),
    ...(vaultSlug !== undefined ? { vaultSlug } : {}),
  };
}

function canonicalizeStorageBindings(doc: StorageBindingsDocument): StorageBindingsDocument {
  const byKey = new Map<string, StorageBindingRecord>();
  for (const record of doc.bindings) {
    const key = record.canonicalProjectKey.trim();
    if (key.length === 0) {
      continue;
    }
    byKey.set(key, record);
  }
  return {
    version:
      Number.isFinite(doc.version) && doc.version > 0
        ? Math.trunc(doc.version)
        : STORAGE_BINDINGS_VERSION,
    bindings: [...byKey.values()].sort((left, right) =>
      compareCodeUnits(left.canonicalProjectKey, right.canonicalProjectKey),
    ),
  };
}

function parseStorageBindings(raw: unknown): StorageBindingsDocument | null {
  if (!isRecord(raw)) {
    return null;
  }
  const entries = Array.isArray(raw["bindings"]) ? raw["bindings"] : [];
  const bindings: StorageBindingRecord[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) {
      continue;
    }
    const canonicalProjectKey = trimmedOrUndefined(entry["canonicalProjectKey"]);
    const projectRoot = trimmedOrUndefined(entry["projectRoot"]);
    const workspaceId = trimmedOrUndefined(entry["workspaceId"]);
    if (canonicalProjectKey === undefined || projectRoot === undefined || workspaceId === undefined) {
      continue;
    }
    const mode: StorageMode = isStorageMode(entry["mode"]) ? entry["mode"] : "in-repo";
    const managedVaultPath = trimmedOrUndefined(entry["managedVaultPath"]);
    const inRepoHistoryMode = isInRepoHistoryMode(entry["inRepoHistoryMode"])
      ? entry["inRepoHistoryMode"]
      : undefined;
    const backup = parseBackupConfig(entry["backup"]);
    const syncHealth = isSyncHealthState(entry["syncHealth"]) ? entry["syncHealth"] : undefined;
    const workspaceName = trimmedOrUndefined(entry["workspaceName"]);
    const syncMessage =
      entry["syncMessage"] === null ? null : trimmedOrUndefined(entry["syncMessage"]);
    const lastSyncedAt =
      entry["lastSyncedAt"] === null ? null : trimmedOrUndefined(entry["lastSyncedAt"]);
    bindings.push({
      canonicalProjectKey,
      projectRoot: safeRealpath(projectRoot),
      workspaceId,
      ...(workspaceName !== undefined ? { workspaceName } : {}),
      isGitRepo: entry["isGitRepo"] === true,
      mode,
      ...(managedVaultPath !== undefined ? { managedVaultPath: path.resolve(managedVaultPath) } : {}),
      ...(inRepoHistoryMode !== undefined ? { inRepoHistoryMode } : {}),
      ...(typeof entry["pendingGitInitChoice"] === "boolean"
        ? { pendingGitInitChoice: entry["pendingGitInitChoice"] }
        : {}),
      ...(typeof entry["initializedAsGitRepo"] === "boolean"
        ? { initializedAsGitRepo: entry["initializedAsGitRepo"] }
        : {}),
      ...(backup !== undefined ? { backup } : {}),
      ...(syncHealth !== undefined ? { syncHealth } : {}),
      ...(syncMessage !== undefined ? { syncMessage } : {}),
      ...(lastSyncedAt !== undefined ? { lastSyncedAt } : {}),
      updatedAt: trimmedOrUndefined(entry["updatedAt"]) ?? "",
    });
  }
  const versionRaw = raw["version"];
  const version =
    typeof versionRaw === "number" && Number.isFinite(versionRaw) && versionRaw > 0
      ? Math.trunc(versionRaw)
      : STORAGE_BINDINGS_VERSION;
  return canonicalizeStorageBindings({ version, bindings });
}

export function readStorageBindings(
  options: ResolveStorageHomeOptions = {},
): StorageBindingsReadResult {
  const homeDir = resolveStorageHomeDir(options);
  const bindingsPath = resolveStorageBindingsPath(options);
  let rawText: string | null = null;
  let existed = false;
  try {
    rawText = fs.readFileSync(bindingsPath, "utf8");
    existed = true;
  } catch {
    rawText = null;
  }

  if (rawText === null) {
    return {
      bindingsPath,
      homeDir,
      document: { version: STORAGE_BINDINGS_VERSION, bindings: [] },
      existed: false,
      corrupt: false,
    };
  }

  try {
    const parsedJson: unknown = JSON.parse(rawText);
    const parsed = parseStorageBindings(parsedJson);
    if (parsed !== null) {
      return { bindingsPath, homeDir, document: parsed, existed: true, corrupt: false };
    }
  } catch {
    // Fall through to corrupt handling.
  }

  return {
    bindingsPath,
    homeDir,
    document: { version: STORAGE_BINDINGS_VERSION, bindings: [] },
    existed: true,
    corrupt: true,
  };
}

export function writeStorageBindings(
  document: StorageBindingsDocument,
  options: ResolveStorageHomeOptions = {},
): string {
  const bindingsPath = resolveStorageBindingsPath(options);
  const directory = path.dirname(bindingsPath);
  fs.mkdirSync(directory, { recursive: true });

  if (fs.existsSync(bindingsPath)) {
    const existing = readStorageBindings(options);
    if (existing.corrupt) {
      try {
        fs.renameSync(bindingsPath, `${bindingsPath}${CORRUPT_BINDINGS_SUFFIX}`);
      } catch {
        // Best-effort quarantine.
      }
    }
  }

  const canonical = canonicalizeStorageBindings(document);
  const payload = `${JSON.stringify(canonical, null, 2)}\n`;
  const tempPath = path.join(
    directory,
    `.${STORAGE_BINDINGS_FILENAME}.${process.pid}.${Date.now().toString(36)}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, payload, "utf8");
    fs.renameSync(tempPath, bindingsPath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Cleanup must never mask the write error.
    }
    throw error;
  }
  return bindingsPath;
}

export function findStorageBinding(
  document: StorageBindingsDocument,
  canonicalProjectKey: string,
  projectRoot?: string,
): StorageBindingRecord | null {
  const normalizedRoot = projectRoot !== undefined ? safeRealpath(projectRoot) : undefined;
  for (const record of document.bindings) {
    if (record.canonicalProjectKey === canonicalProjectKey) {
      return record;
    }
    if (normalizedRoot !== undefined && record.projectRoot === normalizedRoot) {
      return record;
    }
  }
  return null;
}

export function upsertStorageBinding(
  document: StorageBindingsDocument,
  record: StorageBindingRecord,
): StorageBindingsDocument {
  return canonicalizeStorageBindings({
    ...document,
    bindings: [
      ...document.bindings.filter(
        (existing) =>
          existing.canonicalProjectKey !== record.canonicalProjectKey &&
          existing.projectRoot !== record.projectRoot,
      ),
      record,
    ],
  });
}

export interface ResolvedVaultLocation {
  readonly mode: StorageMode;
  readonly projectRoot: string;
  readonly vaultRoot: string;
  readonly canonicalProjectKey: string;
  readonly isGitRepo: boolean;
  readonly binding: StorageBindingRecord | null;
}

/**
 * Resolves the effective storage mode and vault directory for a project path or managed vault path,
 * checking `$WIKIWIZ_HOME/storage-bindings.json` without writing any pointer files into code repos.
 */
export function resolveVaultLocation(
  candidateDir: string,
  options: ResolveStorageHomeOptions = {},
): ResolvedVaultLocation {
  const canonical = resolveCanonicalProjectRoot(candidateDir);
  const { document } = readStorageBindings(options);
  const byProject = findStorageBinding(document, canonical.canonicalProjectKey, canonical.projectRoot);
  if (byProject !== null) {
    if (byProject.mode === "managed-separate" && byProject.managedVaultPath !== undefined) {
      return {
        mode: "managed-separate",
        projectRoot: byProject.projectRoot,
        vaultRoot: byProject.managedVaultPath,
        canonicalProjectKey: byProject.canonicalProjectKey,
        isGitRepo: canonical.isGitRepo,
        binding: byProject,
      };
    }
    return {
      mode: byProject.mode,
      projectRoot: canonical.projectRoot,
      vaultRoot: canonical.projectRoot,
      canonicalProjectKey: canonical.canonicalProjectKey,
      isGitRepo: canonical.isGitRepo,
      binding: byProject,
    };
  }

  // Also allow callers passing the managed vault path directly.
  const resolvedCandidate = safeRealpath(candidateDir);
  for (const record of document.bindings) {
    if (
      record.managedVaultPath !== undefined &&
      safeRealpath(record.managedVaultPath) === resolvedCandidate
    ) {
      return {
        mode: "managed-separate",
        projectRoot: record.projectRoot,
        vaultRoot: record.managedVaultPath,
        canonicalProjectKey: record.canonicalProjectKey,
        isGitRepo: record.isGitRepo,
        binding: record,
      };
    }
  }

  const ext = readManifestExtendedFields(canonical.projectRoot);
  const mode: StorageMode =
    ext.storageConfig?.mode === "managed-separate" && ext.storageConfig.managedVaultPath
      ? "managed-separate"
      : "in-repo";
  return {
    mode,
    projectRoot: canonical.projectRoot,
    vaultRoot:
      mode === "managed-separate" && ext.storageConfig?.managedVaultPath
        ? path.resolve(ext.storageConfig.managedVaultPath)
        : canonical.projectRoot,
    canonicalProjectKey: canonical.canonicalProjectKey,
    isGitRepo: canonical.isGitRepo,
    binding: null,
  };
}

// ---------------------------------------------------------------------------
// `.wikiwiz/config.yaml` extended storage & approvals helpers (`D018` / `D019`)
// ---------------------------------------------------------------------------

export interface ManifestExtendedFields {
  readonly storageConfig?: WorkspaceStorageConfig;
  readonly approvals?: ApprovalSettingsConfig;
  readonly initializedAsGitRepo?: boolean;
}

/**
 * Reads `D018` `storage.*` and `D019` `approvals.*` fields directly from `.wikiwiz/config.yaml`
 * so updates work cleanly even before upstream `manifest.ts` materializes every Sprint 15 key.
 */
export function readManifestExtendedFields(vaultRoot: string): ManifestExtendedFields {
  const manifestFile = path.join(path.resolve(vaultRoot), WORKSPACE_MANIFEST_RELATIVE_PATH);
  let raw: string;
  try {
    raw = fs.readFileSync(manifestFile, "utf8");
  } catch {
    return {};
  }
  const doc = parseYamlDocument(raw, { relativePath: WORKSPACE_MANIFEST_RELATIVE_PATH });
  const root = doc.value;

  let storageConfig: WorkspaceStorageConfig | undefined;
  let initializedAsGitRepo: boolean | undefined;
  const storageRaw = root["storage"];
  if (isRecord(storageRaw)) {
    const mode = isStorageMode(storageRaw["mode"]) ? storageRaw["mode"] : undefined;
    const inRepoHistoryMode = isInRepoHistoryMode(storageRaw["in_repo_history_mode"])
      ? storageRaw["in_repo_history_mode"]
      : undefined;
    const managedVaultPath = trimmedOrUndefined(storageRaw["managed_vault_path"]);
    const pendingGitInitChoice =
      typeof storageRaw["pending_git_init_choice"] === "boolean"
        ? storageRaw["pending_git_init_choice"]
        : undefined;
    if (typeof storageRaw["initialized_as_git_repo"] === "boolean") {
      initializedAsGitRepo = storageRaw["initialized_as_git_repo"];
    }
    let backup: WorkspaceBackupConfig | undefined;
    const backupRaw = storageRaw["backup"];
    if (isRecord(backupRaw)) {
      const enabled = typeof backupRaw["enabled"] === "boolean" ? backupRaw["enabled"] : false;
      const scope = isBackupScope(backupRaw["scope"]) ? backupRaw["scope"] : "unified";
      const remoteUrl = trimmedOrUndefined(backupRaw["remote_url"]);
      const branch = trimmedOrUndefined(backupRaw["branch"]);
      const vaultSlug = trimmedOrUndefined(backupRaw["vault_slug"]);
      backup = {
        enabled,
        scope,
        ...(remoteUrl !== undefined ? { remoteUrl } : {}),
        ...(branch !== undefined ? { branch } : {}),
        ...(vaultSlug !== undefined ? { vaultSlug } : {}),
      };
    }
    if (
      mode !== undefined ||
      inRepoHistoryMode !== undefined ||
      managedVaultPath !== undefined ||
      pendingGitInitChoice !== undefined ||
      backup !== undefined
    ) {
      storageConfig = {
        ...(mode !== undefined ? { mode } : {}),
        ...(inRepoHistoryMode !== undefined ? { inRepoHistoryMode } : {}),
        ...(managedVaultPath !== undefined ? { managedVaultPath } : {}),
        ...(pendingGitInitChoice !== undefined ? { pendingGitInitChoice } : {}),
        ...(backup !== undefined ? { backup } : {}),
      };
    }
  }

  let approvals: ApprovalSettingsConfig | undefined;
  const approvalsRaw = root["approvals"];
  if (isRecord(approvalsRaw)) {
    const preset = isApprovalPreset(approvalsRaw["preset"]) ? approvalsRaw["preset"] : "balanced";
    const overridesRaw = approvalsRaw["category_overrides"];
    const overrides: Partial<Record<ApprovalCategory, ApprovalCategoryAction>> = {};
    if (isRecord(overridesRaw)) {
      for (const [key, val] of Object.entries(overridesRaw)) {
        if (isApprovalCategory(key) && isApprovalCategoryAction(val)) {
          overrides[key] = val;
        }
      }
    }
    approvals = {
      preset,
      ...(Object.keys(overrides).length > 0 ? { categoryOverrides: overrides } : {}),
    };
  }

  return {
    ...(storageConfig !== undefined ? { storageConfig } : {}),
    ...(approvals !== undefined ? { approvals } : {}),
    ...(initializedAsGitRepo !== undefined ? { initializedAsGitRepo } : {}),
  };
}

function formatYamlScalar(value: string): string {
  const plainSafe =
    /^[A-Za-z0-9_./][A-Za-z0-9_./:@+-]*$/u.test(value) &&
    value !== "true" &&
    value !== "false" &&
    value !== "null" &&
    value !== "~" &&
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value);
  if (plainSafe) {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * Surgically updates `storage` sub-keys and/or the `approvals` block in `.wikiwiz/config.yaml`
 * while preserving every existing manifest section verbatim.
 */
export function updateManifestExtendedSections(
  vaultRoot: string,
  updates: {
    readonly storage?: {
      readonly mode?: StorageMode;
      readonly inRepoHistoryMode?: InRepoHistoryMode | null;
      readonly managedVaultPath?: string | null;
      readonly pendingGitInitChoice?: boolean | null;
      readonly initializedAsGitRepo?: boolean | null;
      readonly backup?: WorkspaceBackupConfig | null;
    };
    readonly approvals?: ApprovalSettingsConfig;
  },
): string {
  const configPath = path.join(path.resolve(vaultRoot), WORKSPACE_MANIFEST_RELATIVE_PATH);
  const raw = fs.readFileSync(configPath, "utf8");
  const lines = raw.replace(/\r\n/gu, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const findTopLevelRange = (sectionKey: string): { start: number; end: number } | null => {
    const start = lines.findIndex((line) => new RegExp(`^${sectionKey}:\\s*$`, "u").test(line));
    if (start === -1) {
      return null;
    }
    let end = start + 1;
    while (end < lines.length) {
      const line = lines[end] ?? "";
      if (/^[A-Za-z0-9_.-]+:/u.test(line)) {
        break;
      }
      end += 1;
    }
    return { start, end };
  };

  if (updates.storage !== undefined) {
    const currentExt = readManifestExtendedFields(vaultRoot).storageConfig;
    const currentInit = readManifestExtendedFields(vaultRoot).initializedAsGitRepo;
    const range = findTopLevelRange("storage");
    if (range !== null) {
      // Preserve existing required storage keys (canonical_ref, derived_index, staging_store,
      // telemetry_store, ratification_commit_mode) while rewriting D018 extension keys.
      const d018TopKeys = new Set([
        "mode",
        "in_repo_history_mode",
        "managed_vault_path",
        "pending_git_init_choice",
        "initialized_as_git_repo",
        "backup",
      ]);
      const preserved: string[] = [];
      let skippingNested = false;
      for (let i = range.start + 1; i < range.end; i += 1) {
        const line = lines[i] ?? "";
        const match = /^  ([A-Za-z0-9_.-]+):/u.exec(line);
        if (match !== null) {
          skippingNested = d018TopKeys.has(match[1] ?? "");
          if (skippingNested) {
            continue;
          }
        } else if (skippingNested && (/^    /u.test(line) || line.trim() === "")) {
          continue;
        }
        preserved.push(line);
      }

      const nextMode = updates.storage.mode ?? currentExt?.mode;
      const nextHistory =
        updates.storage.inRepoHistoryMode === null
          ? undefined
          : (updates.storage.inRepoHistoryMode ?? currentExt?.inRepoHistoryMode);
      const nextManagedPath =
        updates.storage.managedVaultPath === null
          ? undefined
          : (updates.storage.managedVaultPath ?? currentExt?.managedVaultPath);
      const nextPendingGit =
        updates.storage.pendingGitInitChoice === null
          ? undefined
          : (updates.storage.pendingGitInitChoice ?? currentExt?.pendingGitInitChoice);
      const nextInitGit =
        updates.storage.initializedAsGitRepo === null
          ? undefined
          : (updates.storage.initializedAsGitRepo ?? currentInit);
      const nextBackup =
        updates.storage.backup === null
          ? undefined
          : (updates.storage.backup ?? currentExt?.backup);

      const added: string[] = [];
      if (nextMode !== undefined) {
        added.push(`  mode: ${formatYamlScalar(nextMode)}`);
      }
      if (nextHistory !== undefined) {
        added.push(`  in_repo_history_mode: ${formatYamlScalar(nextHistory)}`);
      }
      if (nextManagedPath !== undefined) {
        added.push(`  managed_vault_path: ${formatYamlScalar(nextManagedPath)}`);
      }
      if (nextPendingGit !== undefined) {
        added.push(`  pending_git_init_choice: ${nextPendingGit ? "true" : "false"}`);
      }
      if (nextInitGit !== undefined) {
        added.push(`  initialized_as_git_repo: ${nextInitGit ? "true" : "false"}`);
      }
      if (nextBackup !== undefined) {
        added.push("  backup:");
        added.push(`    enabled: ${nextBackup.enabled ? "true" : "false"}`);
        added.push(`    scope: ${formatYamlScalar(nextBackup.scope)}`);
        if (nextBackup.remoteUrl !== undefined) {
          added.push(`    remote_url: ${formatYamlScalar(nextBackup.remoteUrl)}`);
        }
        if (nextBackup.branch !== undefined) {
          added.push(`    branch: ${formatYamlScalar(nextBackup.branch)}`);
        }
        if (nextBackup.vaultSlug !== undefined) {
          added.push(`    vault_slug: ${formatYamlScalar(nextBackup.vaultSlug)}`);
        }
      }
      lines.splice(range.start + 1, range.end - range.start - 1, ...preserved, ...added);
    }
  }

  if (updates.approvals !== undefined) {
    const approvalsLines: string[] = [
      "approvals:",
      `  preset: ${formatYamlScalar(updates.approvals.preset)}`,
    ];
    const overrides = updates.approvals.categoryOverrides ?? {};
    const overrideEntries = Object.entries(overrides).filter(
      (entry): entry is [string, ApprovalCategoryAction] => entry[1] !== undefined,
    );
    if (overrideEntries.length > 0) {
      approvalsLines.push("  category_overrides:");
      for (const [key, action] of overrideEntries.sort(([a], [b]) => compareCodeUnits(a, b))) {
        approvalsLines.push(`    ${key}: ${formatYamlScalar(action)}`);
      }
    }

    const existingRange = findTopLevelRange("approvals");
    if (existingRange !== null) {
      lines.splice(
        existingRange.start,
        existingRange.end - existingRange.start,
        ...approvalsLines,
      );
    } else {
      const modelTiersRange = findTopLevelRange("model_tiers");
      if (modelTiersRange !== null) {
        lines.splice(modelTiersRange.start, 0, ...approvalsLines);
      } else {
        lines.push(...approvalsLines);
      }
    }
  }

  const nextYaml = `${lines.join("\n")}\n`;
  const tempPath = path.join(
    path.dirname(configPath),
    `.config.yaml.tmp.${process.pid}.${Date.now().toString(36)}`,
  );
  try {
    fs.writeFileSync(tempPath, nextYaml, "utf8");
    fs.renameSync(tempPath, configPath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
    throw error;
  }
  return configPath;
}
