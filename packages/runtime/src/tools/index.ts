/**
 * Canonical tool registry (`D007`, `D013`).
 *
 * Builds the six model-facing pull-first tools once, in one place, so every harness publishes an
 * identical set:
 *
 * - Discovery & reads: `wikiwiz_search` (BM25 + scope discovery), `node_read` (paginated L0/L1/L2),
 *   `graph_impact` (lineage & staleness).
 * - Verification & writes: `wikiwiz_check` (active guardrail verification + optional
 *   `include_context`), `wikiwiz_capture` (live steering capture), `proposals_submit` (Context Diffs).
 *
 * Standalone `context_compile` is retired from the model-facing surface in Sprint 19 (`WOS-203`);
 * internal `context.compile` RPC and `wikiwiz compile` CLI remain intact.
 *
 * Tools read canonical `refs/heads/main` truth through a per-call `git-ref` runtime
 * (`HOST_TOOL_READ_MODE`, `D001`) so an agent can never read a drifted checkout. Tests and
 * alternative hosts inject `openRuntime` to substitute offline fixtures/runtimes.
 *
 * A harness adapter registers each {@link WikiWizToolDefinition} on its own tool service; this
 * module deliberately knows no host context object.
 */

import fs from "node:fs";
import path from "node:path";

import { openRecentChangesStore, parseWorkspaceManifest } from "@wikiwiz/core";
import type { RecentChangesStore } from "@wikiwiz/core";

import { WIKIWIZ_CANONICAL_TOOL_NAMES } from "../contracts.js";
import type { WikiWizToolDefinition } from "../contracts.js";
import { internalError } from "../errors.js";
import {
  assertGuardrailInspectionToolNames,
  getDefaultSessionGuardrailLedger,
} from "../guardrail.js";
import type { SessionGuardrailLedger } from "../guardrail.js";
import { HOST_TOOL_READ_MODE, openWorkspaceRuntime } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { resolveVaultLocation } from "../vault.js";
import type { ResolveStorageHomeOptions } from "../vault.js";
import { createWikiWizCaptureTool } from "./capture.js";
import { createWikiWizCheckTool } from "./check.js";
import { createGraphImpactTool } from "./graph-impact.js";
import { createNodeReadTool } from "./node-read.js";
import { createProposalsSubmitTool } from "./proposals-submit.js";
import { createWikiWizSearchTool } from "./search.js";

/** Shared dependencies injected into every tool definition (overridable in offline tests). */
export interface HostToolDependencies {
  /** Opens a canonical `git-ref` (`refs/heads/main`) runtime for one workspace path. */
  readonly openRuntime: (workspacePath: string) => WorkspaceRuntime;
  /**
   * Session guardrail ledger shared with the `PreToolUse` gate (`D008`). Optional; callers default
   * it to the process-wide singleton so a gate registered without an explicit ledger still sees
   * `wikiwiz_check` / `node_read` coverage.
   */
  readonly ledger?: SessionGuardrailLedger;
  /**
   * Optional per-workspace guardrail ledger resolver (`D012`, `D015`). When a workspace-neutral
   * global MCP server serves multiple repositories from one process, this routes each
   * `wikiwiz_check` / `node_read` coverage write into the target workspace's own
   * `.wikiwiz/telemetry.sqlite` so sibling `wikiwiz hook pre-tool-use` subprocesses unlock in
   * every repository independently.
   */
  readonly resolveLedger?: (workspacePath: string) => SessionGuardrailLedger;
  /** Optional durable `recent_changes` store for Tier 2 auto-save receipts (`D019`). */
  readonly recentChangesStore?: RecentChangesStore;
  /** Optional per-workspace `recent_changes` store resolver (`D019`). */
  readonly resolveRecentChangesStore?: (workspacePath: string) => RecentChangesStore | undefined;
  /** Optional vault location resolver (`in-repo` vs `managed-separate`, `D018`). */
  readonly resolveVaultLocation?: typeof resolveVaultLocation;
}

/** Canonical tool runtime factory: `refs/heads/main` reads only (`arch-dsh-plugin-contracts` §2.1). */
export function createDefaultHostToolDependencies(
  storageOptions?: ResolveStorageHomeOptions,
): HostToolDependencies {
  const recentChangesCache = new Map<string, RecentChangesStore>();
  const resolveRecentChangesStore = (workspacePath: string): RecentChangesStore | undefined => {
    try {
      const location = resolveVaultLocation(workspacePath, storageOptions);
      const vaultRoot = path.resolve(location.vaultRoot);
      const existing = recentChangesCache.get(vaultRoot);
      if (existing !== undefined) {
        return existing;
      }
      const configPath = path.join(vaultRoot, ".wikiwiz", "config.yaml");
      if (!fs.existsSync(configPath)) {
        return undefined;
      }
      const raw = fs.readFileSync(configPath, "utf8");
      const parsed = parseWorkspaceManifest(raw, { relativePath: ".wikiwiz/config.yaml" });
      if (parsed.manifest === null) {
        return undefined;
      }
      const rel = parsed.manifest.storage.stagingStore || ".wikiwiz/staging.sqlite";
      const stagingDbPath = path.resolve(vaultRoot, rel);
      const relativeToRoot = path.relative(vaultRoot, stagingDbPath);
      if (
        relativeToRoot.length === 0 ||
        relativeToRoot.startsWith("..") ||
        path.isAbsolute(relativeToRoot)
      ) {
        return undefined;
      }
      const store = openRecentChangesStore(stagingDbPath);
      recentChangesCache.set(vaultRoot, store);
      return store;
    } catch {
      return undefined;
    }
  };

  return {
    openRuntime: (workspacePath: string): WorkspaceRuntime =>
      openWorkspaceRuntime({
        workspacePath,
        mode: HOST_TOOL_READ_MODE,
        ...(storageOptions?.registryPath !== undefined
          ? { registryPath: storageOptions.registryPath }
          : {}),
        ...(storageOptions?.homeDir !== undefined ? { homeDir: storageOptions.homeDir } : {}),
      }),
    ledger: getDefaultSessionGuardrailLedger(),
    resolveRecentChangesStore,
    resolveVaultLocation: (workspacePath, opts) =>
      resolveVaultLocation(workspacePath, opts ?? storageOptions),
  };
}

/**
 * Builds all six canonical model-facing tool definitions in the locked registration order.
 *
 * Throws on registration drift: the locked contract array and the constructed tool list must agree
 * name-for-name, because harness adapters register by name and the guardrail ledger hydrates by name.
 */
export function createWikiWizToolDefinitions(
  dependencies: HostToolDependencies = createDefaultHostToolDependencies(),
): readonly WikiWizToolDefinition<any, any>[] {
  const definitions: readonly WikiWizToolDefinition<any, any>[] = [
    createWikiWizSearchTool(dependencies),
    createNodeReadTool(dependencies),
    createGraphImpactTool(dependencies),
    createWikiWizCheckTool(dependencies),
    createWikiWizCaptureTool(dependencies),
    createProposalsSubmitTool(dependencies),
  ];

  const registeredNames = definitions.map((definition) => definition.name).join(",");
  const expectedNames = WIKIWIZ_CANONICAL_TOOL_NAMES.join(",");
  if (registeredNames !== expectedNames) {
    throw internalError(
      `WikiWiz tool registration drift: registered [${registeredNames}] but the locked contract expects [${expectedNames}]`,
    );
  }
  // PreToolUse hydration replays `tool/call` events by name (`D008`): a rename here that skipped
  // the guardrail module would silently disable resume coverage.
  assertGuardrailInspectionToolNames(definitions.map((definition) => definition.name));
  return definitions;
}

/** Looks up one canonical tool definition by name. */
export function findWikiWizToolDefinition(
  definitions: readonly WikiWizToolDefinition<any, any>[],
  name: string,
): WikiWizToolDefinition<any, any> | null {
  return definitions.find((definition) => definition.name === name) ?? null;
}
