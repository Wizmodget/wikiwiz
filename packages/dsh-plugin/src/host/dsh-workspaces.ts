/**
 * DSH Host Workspace Vault Auto-Discovery (`WOS-16`).
 *
 * When `wikiwiz-dsh-plugin` runs inside the Electron Desktop app (`DSH_PROFILE=desktop`),
 * `process.cwd()` of the Host process is `/` rather than a repository checkout. Reading DSH's
 * persisted `$DSH_HOME/storages/workspace.json` domain table lets the Host automatically pick
 * the most recently active initialized WikiWiz vault (`<workspace>/.wikiwiz/config.yaml`) and
 * list sibling initialized vaults in the top-bar workspace switcher without requiring manual
 * `WIKIWIZ_WORKSPACE` environment variables.
 *
 * **Canonical worktree dedupe (`D008` / `WOS-52` / `WOS-55`):** DSH records every directory the
 * user opened, including linked `git worktree` checkouts (`.worktrees/*`) of the same repository.
 * Each of those used to surface as a separate vault entry, fragmenting sidecars and the switcher.
 * Entries that are themselves vault roots are therefore canonicalized through
 * `resolveCanonicalVaultRoot`, which redirects a linked worktree to its primary repository (same
 * `workspace.id`) and drops the duplicate row. The climb only ever runs from an entry that already
 * carries `.wikiwiz/config.yaml`, so a plain project directory or a non-vault subdirectory is never
 * promoted to an ancestor vault by discovery (`host-runtime-must-not-climb-to-an-ancestor-vault-for`).
 *
 * **Silo seam (`D012` / `WOS-83`):** this module is the one and only place `$DSH_HOME` is read for
 * the multi-workspace surface. {@link resolveDshHomeSiloIdHint} exposes a non-default profile
 * basename as a plain `siloId` hint so the host-neutral registry (`workspace-registry.ts`) and
 * `service/workspace.ts` never depend on DSH being installed.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveCanonicalVaultRoot } from "@wikiwiz/core";

interface RawDshWorkspaceEntry {
  readonly path?: unknown;
  readonly updatedAt?: unknown;
  readonly createdAt?: unknown;
}

export function hasWikiWizManifest(candidateDir: string): boolean {
  if (candidateDir.trim().length === 0) {
    return false;
  }
  try {
    return fs.statSync(path.join(candidateDir, ".wikiwiz", "config.yaml")).isFile();
  } catch {
    return false;
  }
}

export function resolveDefaultDshHomeDir(): string {
  const fromEnv = process.env.DSH_HOME;
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
    return path.resolve(fromEnv.trim());
  }
  return path.join(os.homedir(), ".dsh");
}

/** Basenames that carry no Silo signal: the default DSH profile and generic aliases. */
const NON_SILO_DSH_HOME_BASENAMES: ReadonlySet<string> = new Set([
  ".dsh",
  "dsh",
  "default",
  "main",
  "base",
]);

/**
 * Maps a non-default `$DSH_HOME` profile basename onto a Life Silo ID hint (`D012`, `WOS-83`).
 *
 * This is the **only** `$DSH_HOME`-dependent value the Silo surface consumes, and it is returned as
 * plain data so `service/workspace.ts` / `runtime.ts` keep working identically with no DSH install
 * (protecting the Sprint 10 `@wikiwiz/runtime` / `@wikiwiz/mcp` / `.vsix` extraction seam).
 *
 * A user who runs DSH with `DSH_HOME=~/.dsh-work` is expressing "this profile is my Work life";
 * that intent becomes the default Silo for a workspace whose manifest carries no explicit
 * `workspace.silo_id`. The default `~/.dsh` profile carries no such signal and returns `null`, as
 * does any basename that reduces to nothing (`.dsh`, `dsh`, `default`, `main`, `base`).
 *
 * @example
 * resolveDshHomeSiloIdHint("/Users/me/.dsh-work")   // "work"
 * resolveDshHomeSiloIdHint("/Users/me/dsh_personal") // "personal"
 * resolveDshHomeSiloIdHint("/Users/me/.dsh")         // null (default profile)
 */
export function resolveDshHomeSiloIdHint(
  dshHomeDir: string = resolveDefaultDshHomeDir(),
): string | null {
  const raw = typeof dshHomeDir === "string" ? dshHomeDir.trim() : "";
  if (raw.length === 0) {
    return null;
  }
  const basename = path.basename(path.resolve(raw)).toLowerCase();
  if (basename.length === 0 || NON_SILO_DSH_HOME_BASENAMES.has(basename)) {
    return null;
  }
  const withoutLeadingDots = basename.replace(/^\.+/u, "");
  // Strip the `dsh` product prefix plus any separator (`dsh-work`, `dsh_personal`, `dsh.school`).
  const withoutProductPrefix = withoutLeadingDots.replace(/^dsh[-_.\s]*/u, "");
  const siloId = withoutProductPrefix
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  if (siloId.length === 0 || NON_SILO_DSH_HOME_BASENAMES.has(siloId)) {
    return null;
  }
  return siloId;
}

const GIT_WORKTREE_PATH_SEGMENT_RE = /(?:^|[\\/])\.worktrees(?:[\\/]|$)/u;

function readRawDshWorkspaceEntries(dshHomeDir: string): readonly RawDshWorkspaceEntry[] {
  const storageFile = path.join(dshHomeDir, "storages", "workspace.json");
  let rawText: string;
  try {
    rawText = fs.readFileSync(storageFile, "utf8");
  } catch {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return [];
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [];
  }

  const tables = (parsed as { readonly tables?: unknown }).tables;
  if (tables === null || typeof tables !== "object" || Array.isArray(tables)) {
    return [];
  }

  const workspacesMap = (tables as { readonly workspaces?: unknown }).workspaces;
  if (
    workspacesMap === null ||
    typeof workspacesMap !== "object" ||
    Array.isArray(workspacesMap)
  ) {
    return [];
  }

  return Object.values(workspacesMap as Record<string, RawDshWorkspaceEntry>);
}

/**
 * Discovers initialized WikiWiz workspace roots registered in DSH's `storages/workspace.json`,
 * ordered newest `updatedAt` first, de-duplicated by canonical primary vault root. Never throws on
 * missing or malformed storage files.
 */
export function discoverDshVaultPaths(dshHomeDir: string = resolveDefaultDshHomeDir()): readonly string[] {
  const candidates: Array<{ readonly resolvedPath: string; readonly sortTimestamp: string }> = [];
  const seen = new Set<string>();

  for (const rawEntry of readRawDshWorkspaceEntries(dshHomeDir)) {
    if (rawEntry === null || typeof rawEntry !== "object") {
      continue;
    }
    if (typeof rawEntry.path !== "string" || rawEntry.path.trim().length === 0) {
      continue;
    }
    let resolvedPath: string;
    try {
      resolvedPath = fs.realpathSync(rawEntry.path.trim());
    } catch {
      continue;
    }
    // Only an entry that is *itself* an initialized vault qualifies; discovery never climbs to an
    // ancestor vault on behalf of a plain directory (`host-runtime-must-not-climb-to-an-ancestor-vault-for`).
    if (!hasWikiWizManifest(resolvedPath)) {
      continue;
    }
    // Canonicalize linked worktrees onto the primary vault (`D008` / `WOS-52`). The resolver is
    // best-effort, so an older `@wikiwiz/core` or an unreadable manifest leaves the entry untouched.
    let canonicalPath = resolvedPath;
    try {
      canonicalPath = resolveCanonicalVaultRoot(resolvedPath) ?? resolvedPath;
    } catch {
      canonicalPath = resolvedPath;
    }
    if (seen.has(canonicalPath)) {
      continue;
    }
    seen.add(canonicalPath);
    const sortTimestamp =
      typeof rawEntry.updatedAt === "string"
        ? rawEntry.updatedAt
        : typeof rawEntry.createdAt === "string"
          ? rawEntry.createdAt
          : "";
    candidates.push({ resolvedPath: canonicalPath, sortTimestamp });
  }

  candidates.sort(
    (a, b) => b.sortTimestamp.localeCompare(a.sortTimestamp) || a.resolvedPath.localeCompare(b.resolvedPath),
  );
  return candidates.map((entry) => entry.resolvedPath);
}

/**
 * Discovers every active DSH workspace directory in `storages/workspace.json` — both initialized
 * WikiWiz vaults (canonicalized via `resolveCanonicalVaultRoot`) and uninitialized brownfield
 * folders eligible for guided onboarding (`D011`).
 *
 * Guardrail (`host-runtime-must-not-climb-to-an-ancestor-vault-for`): non-vault directories are
 * never passed to `resolveCanonicalVaultRoot` so an uninitialized project folder is never promoted
 * to an ancestor vault; linked `.worktrees/*` scratch checkouts without manifests are skipped so
 * worktrees never clutter the workspace switcher.
 */
export function discoverDshWorkspacePaths(
  dshHomeDir: string = resolveDefaultDshHomeDir(),
): readonly string[] {
  const candidates: Array<{ readonly resolvedPath: string; readonly sortTimestamp: string }> = [];
  const seen = new Set<string>();

  for (const rawEntry of readRawDshWorkspaceEntries(dshHomeDir)) {
    if (rawEntry === null || typeof rawEntry !== "object") {
      continue;
    }
    if (typeof rawEntry.path !== "string" || rawEntry.path.trim().length === 0) {
      continue;
    }
    let resolvedPath: string;
    try {
      resolvedPath = fs.realpathSync(rawEntry.path.trim());
      if (!fs.statSync(resolvedPath).isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }

    let canonicalPath = resolvedPath;
    if (hasWikiWizManifest(resolvedPath)) {
      try {
        canonicalPath = resolveCanonicalVaultRoot(resolvedPath) ?? resolvedPath;
      } catch {
        canonicalPath = resolvedPath;
      }
    } else if (GIT_WORKTREE_PATH_SEGMENT_RE.test(resolvedPath)) {
      continue;
    }

    if (seen.has(canonicalPath)) {
      continue;
    }
    seen.add(canonicalPath);
    const sortTimestamp =
      typeof rawEntry.updatedAt === "string"
        ? rawEntry.updatedAt
        : typeof rawEntry.createdAt === "string"
          ? rawEntry.createdAt
          : "";
    candidates.push({ resolvedPath: canonicalPath, sortTimestamp });
  }

  candidates.sort(
    (a, b) =>
      b.sortTimestamp.localeCompare(a.sortTimestamp) ||
      a.resolvedPath.localeCompare(b.resolvedPath),
  );
  return candidates.map((entry) => entry.resolvedPath);
}

/**
 * Discovers active DSH workspace folders from `$DSH_HOME/storages/workspace.json` tagged with
 * `source: "dsh"` for `workspace.discoverOpenFolders` (`D022` §3).
 */
export function discoverDshOpenFolders(
  dshHomeDir: string = resolveDefaultDshHomeDir(),
): ReadonlyArray<{ readonly folderPath: string; readonly source: "dsh" }> {
  return discoverDshWorkspacePaths(dshHomeDir).map((folderPath) => ({
    folderPath,
    source: "dsh" as const,
  }));
}
