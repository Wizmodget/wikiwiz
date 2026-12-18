/**
 * Workspace, canonical Git-ref, and disposable SQLite sidecar wiring for the `wikiwiz` CLI
 * (`WOS-12`, `WOS-20`, `D001`, `D004`).
 *
 * Every helper here is offline and deterministic. Canonical reads go through the shared
 * `@wikiwiz/core` vault reader; derived stores are disposable gitignored artifacts that the
 * CLI may rebuild on demand.
 */

import {
  openIndexStore,
  openStagingStore,
  openTelemetryStore,
  readVaultSnapshot,
  resolveSidecarPath,
} from "@wikiwiz/core";
import type {
  GitTreeReadOptions,
  IndexRebuildSummary,
  IndexStore,
  StagingStore,
  TelemetryStore,
  VaultSnapshot,
} from "@wikiwiz/core";

import { hasWikiWizManifest, resolveVaultLocation } from "@wikiwiz/runtime/vault.js";

import type { CommonCommandArgs } from "./args.js";

/**
 * Resolves the effective vault root for CLI workspace commands, supporting both `in-repo`
 * (`<project>/.wikiwiz/config.yaml`) and `managed-separate` (`~/.wikiwiz/vaults/...`) layouts.
 */
export function resolveCliVaultRoot(workspaceRoot: string): string {
  if (hasWikiWizManifest(workspaceRoot)) {
    return workspaceRoot;
  }
  try {
    const location = resolveVaultLocation(workspaceRoot);
    if (location.mode === "managed-separate" && hasWikiWizManifest(location.vaultRoot)) {
      return location.vaultRoot;
    }
  } catch {
    // Fall back to the caller-supplied path when uninitialized or unreachable.
  }
  return workspaceRoot;
}

/** Translates validated CLI flags into the locked `GitTreeReadOptions` contract. */
export function toReadOptions(args: CommonCommandArgs): GitTreeReadOptions {
  return {
    workspaceRoot: resolveCliVaultRoot(args.workspaceRoot),
    mode: args.mode,
    ...(args.gitRef !== undefined ? { gitRef: args.gitRef } : {}),
  };
}

/** Reads the canonical snapshot for the resolved Git ref (or explicit `--worktree`). */
export function readWorkspaceSnapshot(args: CommonCommandArgs): VaultSnapshot {
  return readVaultSnapshot(toReadOptions(args));
}

/** An opened derived index plus the summary of the rebuild that just populated it. */
export interface OpenRebuiltIndex {
  readonly store: IndexStore;
  readonly summary: IndexRebuildSummary;
}

/**
 * Opens `.wikiwiz/index.sqlite`, rebuilds it from `snapshot`, and keeps the store open.
 *
 * The caller owns the returned store and must `close()` it. On rebuild failure the store is
 * closed before the error propagates so a failed command never leaks a SQLite handle.
 */
export function rebuildDerivedIndex(
  workspaceRoot: string,
  snapshot: VaultSnapshot,
): OpenRebuiltIndex {
  const vaultRoot = resolveCliVaultRoot(workspaceRoot);
  const store = openIndexStore(resolveSidecarPath(vaultRoot, "index.sqlite"));
  try {
    const summary = store.rebuildFromSnapshot(snapshot);
    return { store, summary };
  } catch (error) {
    store.close();
    throw error;
  }
}

/**
 * Ensures the operational sidecars exist and carry the locked `v1` schema
 * (`.wikiwiz/staging.sqlite` and `.wikiwiz/telemetry.sqlite`).
 *
 * Both are disposable local state, so this only bootstraps them; it never mutates graph data.
 */
export function ensureOperationalSidecars(workspaceRoot: string): void {
  const vaultRoot = resolveCliVaultRoot(workspaceRoot);
  openStagingStore(resolveSidecarPath(vaultRoot, "staging.sqlite")).close();
  openTelemetryStore(resolveSidecarPath(vaultRoot, "telemetry.sqlite")).close();
}

/** Opens `.wikiwiz/telemetry.sqlite` for `context.compile` read logging. */
export function openWorkspaceTelemetry(workspaceRoot: string): TelemetryStore {
  return openTelemetryStore(resolveSidecarPath(resolveCliVaultRoot(workspaceRoot), "telemetry.sqlite"));
}

/* -------------------------------------------------------------------------------------------- */
/* Metabolism commands (`harvest` / `garden`) sidecar wiring                                     */
/* -------------------------------------------------------------------------------------------- */

/**
 * Reads the canonical snapshot metabolism commands run against.
 *
 * `harvest` and `garden` always resolve `refs/heads/main` (or the manifest's canonical ref),
 * never the working tree: watermarks, run receipts, and proposal provenance are keyed to the
 * landed commit lineage (`D001`), so a drifted checkout must not feed the metabolism loop.
 */
export function readCanonicalSnapshot(workspaceRoot: string): VaultSnapshot {
  return readVaultSnapshot({ workspaceRoot: resolveCliVaultRoot(workspaceRoot), mode: "git-ref" });
}

/** Durable sidecars shared by the harvester and the gardener (Ratification Inbox state). */
export interface WorkspaceSidecars {
  readonly stagingStore: StagingStore;
  readonly telemetryStore: TelemetryStore;
}

/**
 * Opens `.wikiwiz/staging.sqlite` and `.wikiwiz/telemetry.sqlite` together.
 *
 * Both are disposable `D001` state, so this bootstraps them on demand. The caller owns both
 * handles and must `close()` them; on a partial failure the already-opened store is closed so
 * a failed command never leaks a SQLite handle.
 */
export function openWorkspaceSidecars(workspaceRoot: string): WorkspaceSidecars {
  const vaultRoot = resolveCliVaultRoot(workspaceRoot);
  const stagingStore = openStagingStore(resolveSidecarPath(vaultRoot, "staging.sqlite"));
  try {
    const telemetryStore = openTelemetryStore(
      resolveSidecarPath(vaultRoot, "telemetry.sqlite"),
    );
    return { stagingStore, telemetryStore };
  } catch (error) {
    stagingStore.close();
    throw error;
  }
}

/** Closes both sidecars, releasing each handle even when the first close throws. */
export function closeWorkspaceSidecars(sidecars: WorkspaceSidecars): void {
  try {
    sidecars.stagingStore.close();
  } finally {
    sidecars.telemetryStore.close();
  }
}
