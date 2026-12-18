/**
 * Shared fixtures and assertions for `packages/core/src/compiler/*.test.ts` (`WOS-11`).
 *
 * Every compiler test runs against the locked `CUT1_FIXTURE_SNAPSHOT` through an injected
 * `ContextVaultSource`, so the suite is fully offline and byte-deterministic. Only the dogfood
 * suite reads the real `refs/heads/main` graph.
 */

import { CUT1_FIXTURE_SNAPSHOT } from "../contracts/index.js";
import type { ContextPack, VaultSnapshot, WikiNode } from "../contracts/index.js";
import type { TelemetryStore } from "../storage/telemetry-store.js";
import { createContextCompiler } from "./index.js";
import type { ContextCompiler, ContextVaultSource } from "./index.js";

export interface FixtureCompilerOptions {
  readonly snapshot?: VaultSnapshot;
  readonly telemetryStore?: TelemetryStore;
}

/** Creates a compiler bound to the locked fixture snapshot (or an explicit override). */
export function createFixtureCompiler(
  options: FixtureCompilerOptions = {},
): ContextCompiler {
  const snapshot = options.snapshot ?? CUT1_FIXTURE_SNAPSHOT;
  const source: ContextVaultSource = { readSnapshot: () => snapshot };
  return createContextCompiler({
    workspaceRoot: snapshot.workspaceRoot,
    vaultSource: source,
    ...(options.telemetryStore !== undefined
      ? { telemetryStore: options.telemetryStore }
      : {}),
  });
}

/** Strips the wall-clock `durationMs` (the only non-deterministic pack field). */
export function stablePack(pack: ContextPack): unknown {
  const { durationMs: _durationMs, ...diagnostics } = pack.diagnostics;
  return { ...pack, diagnostics };
}

/** All node IDs physically present in the pack (authoritative entries then workspace map). */
export function includedNodeIds(pack: ContextPack): readonly string[] {
  return [
    ...pack.entries.map((entry) => entry.nodeId),
    ...pack.workspaceMap.map((entry) => entry.nodeId),
  ];
}

/** Sorted pack node IDs, convenient for set assertions. */
export function sortedIncludedNodeIds(pack: ContextPack): readonly string[] {
  return [...includedNodeIds(pack)].sort();
}

export function entryById(pack: ContextPack, nodeId: string) {
  return pack.entries.find((entry) => entry.nodeId === nodeId);
}

export function sectionById(pack: ContextPack, sectionId: ContextPack["sections"][number]["id"]) {
  return pack.sections.find((section) => section.id === sectionId);
}

/** Returns the snapshot with `node` merged in canonical ID-sorted order. */
export function snapshotWithNode(base: VaultSnapshot, node: WikiNode): VaultSnapshot {
  const nodes = [...base.nodes, node].sort((left, right) => {
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return { ...base, nodes };
}
