/**
 * `D012` workspace boundary enforcement for agent tools (`D015`).
 *
 * A globally spawned MCP server has no natural project: the harness that starts it may be looking at
 * any repository. Two very different callers therefore need deliberately different scopes:
 *
 * - **The human Workspace Switcher** (`wikiwiz_open`, `wikiwiz_ui_query`, `wikiwiz_ui_mutate`) is
 *   *supposed* to roam every vault in the active silo. It is gated separately by the registry's
 *   `additionalWorkspacePaths`, so this module never touches it.
 * - **Agent tools** (`wikiwiz_search`, `node_read`, `context_compile`, `graph_impact`,
 *   `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`) must respect the boundary mode of the
 *   workspace the session is actually in. A `walled-garden` vault must return its own knowledge or
 *   nothing — never a neighbour's — while `inherits` / `peers` explicitly opt into read-only upstream
 *   and sibling traversal (`peers_transitive_traversal: false`).
 *
 * Before `D015`, `workspace_path` was `path.resolve`d and trusted, so any harness could read any
 * vault by passing a path — the exact "unchecked `workspace_path` overrides" gap recorded in
 * `future-sprint-antigravity-global-mcp-d012-boundaries-and-discovery`. This module is the fix, and
 * it lives in `@wikiwiz/mcp` because the runtime's own `resolveToolWorkspacePath` must stay a
 * transport-agnostic path resolver (DSH supplies its workspace directly and has no override surface).
 */

import fs from "node:fs";
import path from "node:path";

import {
  hasWikiWizManifest,
  readWorkspaceManifestIdentity,
  resolveCanonicalWorkspaceRoot,
  resolveVaultLocation,
} from "@wikiwiz/runtime";
import type { ResolveStorageHomeOptions, WorkspaceManifestIdentity } from "@wikiwiz/runtime";

/** Outcome of one `workspace_path` authorization. */
export type AgentWorkspaceDecision =
  | { readonly kind: "allow"; readonly workspacePath: string; readonly reason: string }
  | { readonly kind: "deny"; readonly reason: string };

/** Input to {@link authorizeAgentWorkspacePath}. */
export interface AuthorizeAgentWorkspaceInput {
  /**
   * Canonical vault root the server is bound to, or `null` when it was spawned workspace-neutral
   * (the global-install case, `D015`).
   */
  readonly activeWorkspacePath: string | null;
  /** Raw `workspace_path` argument from the tool call. */
  readonly requestedPath: string;
  /** Directory relative paths resolve against (the MCP server's `cwd`). */
  readonly cwd?: string;
  /** Optional `$WIKIWIZ_HOME` / `registry.json` override for resolving `managed-separate` bindings (`D018`). */
  readonly registryPath?: string;
  readonly homeDir?: string;
}

function samePath(left: string, right: string): boolean {
  const resolvePhysical = (p: string): string => {
    const abs = path.resolve(p);
    try {
      return fs.realpathSync(abs);
    } catch {
      return abs;
    }
  };
  return resolvePhysical(left) === resolvePhysical(right);
}

/** Canonicalizes one candidate path to a vault root (including `managed-separate` bindings), or `null` when it is not a vault. */
function canonicalVault(
  candidate: string,
  cwd: string | undefined,
  storageOptions?: ResolveStorageHomeOptions,
): string | null {
  const absolute = path.isAbsolute(candidate)
    ? candidate
    : path.resolve(cwd ?? process.cwd(), candidate);
  if (hasWikiWizManifest(absolute)) {
    return resolveCanonicalWorkspaceRoot(absolute);
  }
  const location = resolveVaultLocation(absolute, storageOptions);
  if (
    location.mode === "managed-separate" &&
    location.binding !== null &&
    hasWikiWizManifest(location.vaultRoot)
  ) {
    return location.vaultRoot;
  }
  return resolveCanonicalWorkspaceRoot(absolute);
}

function identityOf(workspacePath: string): WorkspaceManifestIdentity | null {
  try {
    return readWorkspaceManifestIdentity(workspacePath);
  } catch {
    return null;
  }
}

/**
 * Decides whether an agent tool may operate on `requestedPath`.
 *
 * Precedence:
 * 1. A workspace-neutral server (global install) has no wall to violate: the harness supplies the
 *    active project per call. The target must still be an initialized vault.
 * 2. Same vault — always allowed.
 * 3. `walled-garden` (the `D012` default) — denied, with a message naming the active workspace.
 * 4. `inherits` — allowed only for the declared `inherits_from` parent.
 * 5. `peers` — allowed for a declared sibling peer (non-transitive).
 *
 * Anything else — including an unreadable manifest on either side — is denied: a boundary gate fails
 * closed.
 */
export function authorizeAgentWorkspacePath(
  input: AuthorizeAgentWorkspaceInput,
): AgentWorkspaceDecision {
  const requested = input.requestedPath.trim();
  if (requested.length === 0) {
    return { kind: "deny", reason: "`workspace_path` was empty" };
  }
  const storageOptions: ResolveStorageHomeOptions | undefined =
    input.registryPath !== undefined || input.homeDir !== undefined
      ? {
          ...(input.registryPath !== undefined ? { registryPath: input.registryPath } : {}),
          ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
        }
      : undefined;
  const target = canonicalVault(requested, input.cwd, storageOptions);
  if (target === null) {
    return {
      kind: "deny",
      reason: `\`workspace_path\` "${requested}" is not an initialized WikiWiz vault; omit it to use this session's workspace.`,
    };
  }

  if (input.activeWorkspacePath === null) {
    return {
      kind: "allow",
      workspacePath: target,
      reason: "workspace-neutral server: the harness supplied the active project",
    };
  }
  const active = path.resolve(input.activeWorkspacePath);
  if (samePath(active, target)) {
    return { kind: "allow", workspacePath: target, reason: "active workspace" };
  }

  const activeIdentity = identityOf(active);
  if (activeIdentity === null) {
    return {
      kind: "deny",
      reason: `this server is bound to ${active}, whose manifest is unreadable; refusing cross-workspace access (D012).`,
    };
  }

  if (activeIdentity.boundaryMode === "walled-garden") {
    return {
      kind: "deny",
      reason: `workspace "${activeIdentity.workspaceId}" is a walled-garden vault (D012); it cannot read ${target}. Declare an explicit \`inherits_from\` parent or \`peers\` link to allow read-only traversal.`,
    };
  }

  if (activeIdentity.boundaryMode === "inherits") {
    const parent = activeIdentity.inheritsFrom?.trim();
    if (parent !== undefined && parent.length > 0) {
      const parentRoot =
        canonicalVault(parent, active, storageOptions) ?? path.resolve(active, parent);
      if (samePath(parentRoot, target)) {
        return {
          kind: "allow",
          workspacePath: target,
          reason: `declared inherits_from parent of ${activeIdentity.workspaceId}`,
        };
      }
    }
    return {
      kind: "deny",
      reason: `workspace "${activeIdentity.workspaceId}" inherits only from ${activeIdentity.inheritsFrom ?? "(none)"}; ${target} is outside that boundary (D012, non-transitive).`,
    };
  }

  // `peers`
  const peers = activeIdentity.peers ?? [];
  for (const peer of peers) {
    const peerRoot = canonicalVault(peer, active, storageOptions) ?? path.resolve(active, peer);
    if (samePath(peerRoot, target)) {
      return {
        kind: "allow",
        workspacePath: target,
        reason: `declared peer of ${activeIdentity.workspaceId}`,
      };
    }
  }
  return {
    kind: "deny",
    reason: `workspace "${activeIdentity.workspaceId}" declares ${peers.length} peer(s); ${target} is not one of them (D012, peers_transitive_traversal=false).`,
  };
}

/**
 * Builds the guard a server injects into `callMcpTool`, capturing the server's active workspace once.
 *
 * The gate throws on a denied override, which the tool adapter renders as an `isError` result the
 * model can read and correct. A `walled-garden` vault simply denies every override.
 */
export function createAgentWorkspaceGuard(input: {
  readonly activeWorkspacePath: string | null;
  readonly cwd?: string;
  readonly registryPath?: string;
  readonly homeDir?: string;
}): (requestedPath: string) => void {
  return (requestedPath: string): void => {
    const decision = authorizeAgentWorkspacePath({
      activeWorkspacePath: input.activeWorkspacePath,
      requestedPath,
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(input.registryPath !== undefined ? { registryPath: input.registryPath } : {}),
      ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
    });
    if (decision.kind === "deny") {
      throw new Error(decision.reason);
    }
  };
}

/** Prose describing the boundary an agent session is under (surfaced by `wikiwiz doctor`). */
export function describeWorkspaceBoundary(workspacePath: string | null): string {
  if (workspacePath === null) {
    return "workspace-neutral global server: agent tools bind per call to the harness-supplied project";
  }
  const identity = identityOf(workspacePath);
  if (identity === null) {
    return `unreadable manifest at ${workspacePath}; cross-workspace overrides fail closed`;
  }
  if (identity.boundaryMode === "walled-garden") {
    return `walled-garden (${identity.workspaceId}): agent tools are strictly isolated`;
  }
  if (identity.boundaryMode === "inherits") {
    return `inherits (${identity.workspaceId}): agent tools may read ${identity.inheritsFrom ?? "(no parent)"}`;
  }
  return `peers (${identity.workspaceId}): agent tools may read ${(identity.peers ?? []).join(", ") || "(no peers)"}`;
}
