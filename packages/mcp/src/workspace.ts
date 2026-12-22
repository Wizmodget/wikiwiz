/**
 * MCP workspace resolution (`D008`, `D012`, `D013`).
 *
 * One MCP server serves one WikiWiz vault. Which vault is decided here, deterministically and
 * without ever introspecting a host object:
 *
 * 1. `WikiWizMcpServerOptions.workspacePath` — explicit server configuration (an MCP client's
 *    `cwd`-independent "project root" setting).
 * 2. `WIKIWIZ_WORKSPACE` — the shell wrapper's explicit override.
 * 3. `process.cwd()` — the common case: an MCP client spawns the server inside the project.
 * 4. An optional `$WIKIWIZ_HOME/registry.json` override (`D012` silo registry) — consulted only
 *    when the directory the server happens to start in is not itself a vault, and only when the
 *    caller supplied an explicit registry path, so tests stay hermetic and a user's real registry
 *    is never read as a side effect of resolving a workspace.
 *
 * Every candidate is canonicalized through the locked `D008` `resolveCanonicalVaultRoot` seam, so a
 * server started inside `.worktrees/wos-*` shares the primary vault's `.wikiwiz/*.sqlite` and
 * `wiki/` overlay instead of fragmenting them.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  hasWikiWizManifest,
  normalizeWorkspaceKey,
  readWorkspaceRegistry,
  resolveCanonicalWorkspaceRoot,
  resolveVaultLocation,
} from "@wikiwiz/runtime";
import type { ResolveStorageHomeOptions } from "@wikiwiz/runtime";
import type { McpRootDescriptor } from "./contracts.js";

/** Environment variable a shell wrapper (or an IDE MCP config) can pin the workspace with. */
export const WIKIWIZ_WORKSPACE_ENV_VAR = "WIKIWIZ_WORKSPACE" as const;

/** Where the resolved workspace path came from (diagnostics and tests only). */
export type McpWorkspaceSource = "option" | "env" | "cwd" | "registry";

/** Outcome of resolving the workspace an MCP server serves. */
export interface McpWorkspaceResolution {
  /** The directory the caller asked for, after `D008` canonicalization when it is a vault. */
  readonly requestedPath: string;
  /**
   * Canonical primary-vault root, or `null` when the server was not started inside a WikiWiz
   * vault. A `null` workspace is a supported mode: `tools/list` still works, and `initialize`
   * simply omits the Turn-1 tripwire map.
   */
  readonly workspacePath: string | null;
  /** Which precedence rung produced {@link requestedPath}. */
  readonly source: McpWorkspaceSource;
}

/** Options for {@link resolveMcpWorkspace}. */
export interface ResolveMcpWorkspaceOptions {
  /** `WikiWizMcpServerOptions.workspacePath`. */
  readonly workspacePath?: string;
  /** `WikiWizMcpServerOptions.workspaceRegistryPath` (explicit `registry.json` override). */
  readonly workspaceRegistryPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}

function trimmedOrUndefined(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Returns `true` when `candidate` is a non-project directory (plugin install folder under
 * `~/.gemini/config/plugins/*`, a directory containing both `plugin.json` and `mcp_config.json`,
 * `$HOME`, or the filesystem root). Used to prevent workspace-neutral global MCP servers from
 * pretending the plugin install directory is a user project (`D022`).
 */
export function isNonProjectDirectory(
  candidate: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const resolved = path.resolve(candidate);
  if (path.dirname(resolved) === resolved) {
    return true;
  }
  try {
    const homeEnv = trimmedOrUndefined(env["HOME"]);
    const homeDir = path.resolve(homeEnv ?? os.homedir());
    if (resolved === homeDir) {
      return true;
    }
    const pluginsRoot = path.join(homeDir, ".gemini", "config", "plugins");
    if (resolved === pluginsRoot || isAncestorOf(pluginsRoot, resolved)) {
      return true;
    }
  } catch {
    // Ignore home resolution failures in restricted environments.
  }
  const normalizedPosix = resolved.replace(/\\/gu, "/");
  if (/\/\.gemini\/config\/plugins(?:\/|$)/u.test(normalizedPosix)) {
    return true;
  }
  try {
    if (
      fs.existsSync(path.join(resolved, "plugin.json")) &&
      fs.existsSync(path.join(resolved, "mcp_config.json"))
    ) {
      return true;
    }
  } catch {
    // Unreadable directory is not proof of a plugin directory.
  }
  return false;
}

/** `true` when `ancestor` is `candidate` itself or one of its descendants (both absolute). */
function isAncestorOf(ancestor: string, candidate: string): boolean {
  const relative = path.relative(ancestor, candidate);
  return relative.length === 0 || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Picks one registered workspace from an explicit `$WIKIWIZ_HOME/registry.json` (`D012`).
 *
 * Prefers the registered workspace that physically contains `requestedPath` (so a server spawned in
 * a sub-directory of a registered silo workspace still finds it), then falls back to the most
 * recently updated registration. Returns `null` for a missing/corrupt registry or an empty list.
 */
function resolveRegisteredWorkspace(
  registryPath: string,
  requestedPath: string,
): string | null {
  const read = readWorkspaceRegistry(registryPath);
  if (read.existed && read.corrupt) {
    return null;
  }
  const requestedKey = normalizeWorkspaceKey(requestedPath);
  let best: {
    readonly workspacePath: string;
    readonly updatedAt: string;
    readonly contains: boolean;
  } | null = null;
  for (const workspace of read.registry.workspaces) {
    const registeredKey = normalizeWorkspaceKey(workspace.workspacePath);
    if (registeredKey.length === 0) {
      continue;
    }
    const candidate = {
      workspacePath: registeredKey,
      updatedAt: workspace.updatedAt,
      contains: requestedKey.length > 0 && isAncestorOf(registeredKey, requestedKey),
    };
    if (best === null) {
      best = candidate;
      continue;
    }
    if (candidate.contains !== best.contains) {
      if (candidate.contains) {
        best = candidate;
      }
      continue;
    }
    if (candidate.updatedAt > best.updatedAt) {
      best = candidate;
    }
  }
  return best === null ? null : best.workspacePath;
}

/** Canonicalizes one candidate directory to a vault root (including `managed-separate` bindings), or `null` when it is not a vault. */
function canonicalVaultRoot(
  candidate: string,
  storageOptions?: ResolveStorageHomeOptions,
): string | null {
  try {
    if (hasWikiWizManifest(candidate)) {
      return resolveCanonicalWorkspaceRoot(candidate);
    }
    const location = resolveVaultLocation(candidate, storageOptions);
    if (
      location.mode === "managed-separate" &&
      location.binding !== null &&
      hasWikiWizManifest(location.vaultRoot)
    ) {
      return location.vaultRoot;
    }
    return resolveCanonicalWorkspaceRoot(candidate);
  } catch {
    // A hostile/unreadable directory must degrade to "no workspace", never break the handshake.
    return null;
  }
}

function resolveRung(
  value: string,
  source: McpWorkspaceSource,
  storageOptions?: ResolveStorageHomeOptions,
): McpWorkspaceResolution | null {
  const requestedPath = path.resolve(value);
  const resolved = canonicalVaultRoot(requestedPath, storageOptions);
  return resolved === null ? null : { requestedPath: resolved, workspacePath: resolved, source };
}

/**
 * Resolves the vault an MCP server serves (see the module header for the precedence ladder).
 *
 * Never throws: an unresolvable workspace yields `{ workspacePath: null }`, which the server treats
 * as "vault-less mode" rather than an `initialize` failure. An MCP client must always be able to
 * complete a handshake even if its `cwd` is not (yet) a WikiWiz project.
 */
export function resolveMcpWorkspace(
  options: ResolveMcpWorkspaceOptions = {},
): McpWorkspaceResolution {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const explicitOption = trimmedOrUndefined(options.workspacePath);
  const explicitEnv = trimmedOrUndefined(env[WIKIWIZ_WORKSPACE_ENV_VAR]);

  const registryOverride = trimmedOrUndefined(options.workspaceRegistryPath);
  const storageOptions: ResolveStorageHomeOptions | undefined =
    registryOverride !== undefined ? { registryPath: registryOverride } : undefined;

  // An explicit option or env var names *the* workspace: if it is not a vault, that is an honest
  // "vault-less" answer and must never be silently upgraded to some other registered vault.
  if (explicitOption !== undefined) {
    return (
      resolveRung(explicitOption, "option", storageOptions) ?? {
        requestedPath: path.resolve(explicitOption),
        workspacePath: null,
        source: "option",
      }
    );
  }
  if (explicitEnv !== undefined) {
    return (
      resolveRung(explicitEnv, "env", storageOptions) ?? {
        requestedPath: path.resolve(explicitEnv),
        workspacePath: null,
        source: "env",
      }
    );
  }

  const resolvedCwd = path.resolve(cwd);
  const nonProjectCwd = isNonProjectDirectory(resolvedCwd, env);
  if (!nonProjectCwd) {
    const fromCwd = resolveRung(resolvedCwd, "cwd", storageOptions);
    if (fromCwd !== null) {
      return fromCwd;
    }
  }

  // `D012`: an MCP server launched from `$HOME` or a plugin install dir can still find the active
  // silo workspace, but only through a registry path the caller explicitly named.
  if (registryOverride !== undefined) {
    const registered = resolveRegisteredWorkspace(registryOverride, resolvedCwd);
    if (registered !== null) {
      const fromRegistry = resolveRung(registered, "registry", storageOptions);
      if (fromRegistry !== null) {
        return fromRegistry;
      }
    }
  }

  return { requestedPath: resolvedCwd, workspacePath: null, source: "cwd" };
}

/**
 * Converts MCP `roots/list` `file://` URI descriptors into normalized local filesystem paths (`D022` §3).
 * Non-`file://` or malformed URIs are skipped quietly.
 */
export function mcpRootsToFolderCandidates(
  roots: readonly McpRootDescriptor[],
): readonly string[] {
  const seen = new Set<string>();
  const folders: string[] = [];
  for (const root of roots) {
    const rawUri = typeof root?.uri === "string" ? root.uri.trim() : "";
    if (!rawUri.toLowerCase().startsWith("file://")) {
      continue;
    }
    try {
      const fsPath = path.resolve(fileURLToPath(rawUri));
      if (!seen.has(fsPath)) {
        seen.add(fsPath);
        folders.push(fsPath);
      }
    } catch {
      // Ignore invalid file:// URIs.
    }
  }
  return folders;
}

export interface McpOpenFolderCandidate {
  readonly folderPath: string;
  readonly source: "mcp-roots" | "recent";
}

/**
 * Merges MCP `roots/list` filesystem paths with recently observed `workspace_path` tool
 * arguments (`D022` §3), preserving `mcp-roots` precedence and deduplicating by resolved path.
 */
export function mergeOpenFolderCandidates(
  mcpRootFolders: readonly string[],
  recentWorkspacePaths: readonly string[],
): readonly McpOpenFolderCandidate[] {
  const seen = new Set<string>();
  const merged: McpOpenFolderCandidate[] = [];

  for (const folderPath of mcpRootFolders) {
    const trimmed = trimmedOrUndefined(folderPath);
    if (trimmed === undefined) {
      continue;
    }
    const resolved = path.resolve(trimmed);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      merged.push({ folderPath: resolved, source: "mcp-roots" });
    }
  }

  for (const recentPath of recentWorkspacePaths) {
    const trimmed = trimmedOrUndefined(recentPath);
    if (trimmed === undefined) {
      continue;
    }
    const resolved = path.resolve(trimmed);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      merged.push({ folderPath: resolved, source: "recent" });
    }
  }

  return merged;
}
