/**
 * Thin DSH `ctx.tools` registration shell over `@wikiwiz/runtime` (`D007`, `D013`, `WOS-89`).
 *
 * Delegates all seven canonical tool definitions (`context_compile`, `node_read`, `graph_impact`,
 * `proposals_submit`, `wikiwiz_search`, `wikiwiz_check`, `wikiwiz_capture`), JSON Schema compilation,
 * pruner-bounded Markdown rendering, and `SessionGuardrailLedger` coverage recording to
 * `@wikiwiz/runtime`, while supplying DSH's `WorkingDirectoryService.ensure(agent, signal)`
 * workspace resolution and `dsh-session:<id>` / `dsh-agent:<id>` caller provenance.
 */

import {
  HOST_TOOL_READ_MODE,
  WikiWizHostError,
  assertGuardrailInspectionToolNames,
  assertNotAborted,
  createDefaultHostToolDependencies as createRuntimeDefaultHostToolDependencies,
  createWikiWizToolDefinitions,
  internalError,
  openWorkspaceRuntime,
  resolveVaultLocation,
} from "@wikiwiz/runtime";
import type {
  HostToolDependencies,
  WikiWizToolCallContext,
  WikiWizToolDefinition,
  WorkspaceRuntime,
} from "@wikiwiz/runtime";
import { WIKIWIZ_ALL_HOST_TOOL_NAMES, defineTool } from "../contracts/dsh-sdk.js";
import type {
  DshDisposer,
  DshHostContext,
  DshToolDefinition,
  DshToolExecutionContext,
} from "../contracts/dsh-sdk.js";
import { describeCaller, resolveToolWorkspacePath } from "./agent-workspace.js";
import { hasWikiWizManifest } from "./dsh-workspaces.js";
import { getDefaultSessionGuardrailLedger } from "./pre-execute-gate.js";
import type { SessionGuardrailLedger } from "./pre-execute-gate.js";

export type { HostToolDependencies };

export interface RegisterWikiWizHostToolsOptions {
  readonly openRuntime?: (workspacePath: string) => WorkspaceRuntime;
  /** Shared session guardrail ledger (defaults to the process-wide singleton). */
  readonly ledger?: SessionGuardrailLedger;
  /** Optional durable `recent_changes` store for Tier 2 auto-save receipts (`D019`). */
  readonly recentChangesStore?: HostToolDependencies["recentChangesStore"];
  /** Optional per-workspace `recent_changes` store resolver (`D019`). */
  readonly resolveRecentChangesStore?: HostToolDependencies["resolveRecentChangesStore"];
  /** Optional vault location resolver (`in-repo` vs `managed-separate`, `D018`). */
  readonly resolveVaultLocation?: HostToolDependencies["resolveVaultLocation"];
}

/** Canonical tool runtime factory: `refs/heads/main` reads only (`arch-dsh-plugin-contracts` §2.1). */
export function createDefaultHostToolDependencies(): HostToolDependencies {
  const runtimeDefaults = createRuntimeDefaultHostToolDependencies();
  return {
    openRuntime: (workspacePath: string): WorkspaceRuntime => {
      const location = resolveVaultLocation(workspacePath);
      // Only redirect when `workspacePath` has an explicit `managed-separate` binding; never climb
      // to an unrelated `in-repo` ancestor vault (`host-runtime-must-not-climb-to-an-ancestor-vault-for`).
      const targetPath =
        location.mode === "managed-separate" &&
        location.binding !== null &&
        hasWikiWizManifest(location.vaultRoot)
          ? location.vaultRoot
          : workspacePath;
      return openWorkspaceRuntime({ workspacePath: targetPath, mode: HOST_TOOL_READ_MODE });
    },
    ledger: getDefaultSessionGuardrailLedger(),
    ...(runtimeDefaults.resolveRecentChangesStore !== undefined
      ? { resolveRecentChangesStore: runtimeDefaults.resolveRecentChangesStore }
      : {}),
    ...(runtimeDefaults.resolveVaultLocation !== undefined
      ? { resolveVaultLocation: runtimeDefaults.resolveVaultLocation }
      : {}),
  };
}

function rawSessionIdFromExec(exec: DshToolExecutionContext): string | undefined {
  const candidates: Array<string | undefined> = [
    exec.agent?.session?.id,
    exec.agent?.sessionId,
    exec.agent?.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

function toDshToolDefinition<TArgs, TValue>(
  definition: WikiWizToolDefinition<TArgs, TValue>,
): DshToolDefinition<TArgs, TValue> {
  return defineTool<TArgs, TValue>({
    name: definition.name,
    description: definition.description,
    parameters: definition.inputSchema,
    output: {
      schema: definition.outputSchema,
      render: (args, value) => definition.renderResult(args, value),
    },
    ...(definition.timeoutMs !== undefined ? { timeoutMs: definition.timeoutMs } : {}),
    ...(definition.isConcurrencySafe !== undefined
      ? { isConcurrencySafe: definition.isConcurrencySafe }
      : {}),
    async execute(args: TArgs, exec: DshToolExecutionContext): Promise<TValue> {
      assertNotAborted(exec.signal);
      let workspacePath: string | undefined;
      const rawRecord =
        typeof args === "object" && args !== null && !Array.isArray(args)
          ? (args as { readonly workspace_path?: unknown })
          : null;
      const hasExplicitOverride =
        typeof rawRecord?.workspace_path === "string" &&
        rawRecord.workspace_path.trim().length > 0;

      if (rawRecord !== null && !hasExplicitOverride && rawRecord.workspace_path === undefined) {
        try {
          workspacePath = await resolveToolWorkspacePath(exec, undefined);
        } catch (error) {
          // Defer only the missing-workspace BAD_REQUEST so `@wikiwiz/runtime` validates tool
          // arguments first and then raises the identical BAD_REQUEST; propagate aborts and
          // real `WorkingDirectoryService.ensure()` failures verbatim.
          if (!(error instanceof WikiWizHostError) || error.code !== "BAD_REQUEST") {
            throw error;
          }
        }
      }

      const callerId = describeCaller(exec);
      const sessionId = rawSessionIdFromExec(exec);
      const context: WikiWizToolCallContext = {
        signal: exec.signal,
        harness: "dsh",
        ...(workspacePath !== undefined ? { workspacePath } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(callerId !== null ? { producerId: callerId } : {}),
      };
      const result = await definition.execute(args, context);
      return result.value;
    },
  });
}

/**
 * Registers all seven canonical tools on `ctx.tools` and returns a reverse-order disposer.
 */
export function registerWikiWizHostTools(
  ctx: DshHostContext,
  options: RegisterWikiWizHostToolsOptions = {},
): DshDisposer {
  const tools = ctx.tools;
  if (tools === undefined) {
    return () => {};
  }

  const defaultDeps = createDefaultHostToolDependencies();
  const dependencies: HostToolDependencies = {
    openRuntime: options.openRuntime ?? defaultDeps.openRuntime,
    ledger: options.ledger ?? getDefaultSessionGuardrailLedger(),
    ...(options.recentChangesStore !== undefined
      ? { recentChangesStore: options.recentChangesStore }
      : {}),
    ...(options.resolveRecentChangesStore !== undefined
      ? { resolveRecentChangesStore: options.resolveRecentChangesStore }
      : defaultDeps.resolveRecentChangesStore !== undefined
        ? { resolveRecentChangesStore: defaultDeps.resolveRecentChangesStore }
        : {}),
    ...(options.resolveVaultLocation !== undefined
      ? { resolveVaultLocation: options.resolveVaultLocation }
      : defaultDeps.resolveVaultLocation !== undefined
        ? { resolveVaultLocation: defaultDeps.resolveVaultLocation }
        : {}),
  };

  const runtimeDefs = createWikiWizToolDefinitions(dependencies);
  const definitions: readonly DshToolDefinition<any, any>[] = runtimeDefs.map((def) =>
    toDshToolDefinition(def),
  );

  const registeredNames = definitions.map((definition) => definition.name).join(",");
  const expectedNames = WIKIWIZ_ALL_HOST_TOOL_NAMES.join(",");
  if (registeredNames !== expectedNames) {
    throw internalError(
      `WikiWiz Host tool registration drift: registered [${registeredNames}] but the locked contract expects [${expectedNames}]`,
    );
  }
  assertGuardrailInspectionToolNames(definitions.map((definition) => definition.name));

  const disposers: DshDisposer[] = [];
  try {
    for (const definition of definitions) {
      disposers.push(tools.register(definition));
    }
  } catch (error) {
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      try {
        disposers[index]?.();
      } catch {
        // Rollback must never mask the registration failure that triggered it.
      }
    }
    throw error;
  }

  return () => {
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      try {
        disposers[index]?.();
      } catch {
        // Disposal must never mask the originating failure.
      }
    }
  };
}
