/**
 * Host Face Entrypoint (`packages/dsh-plugin/src/host/index.ts`) — `WOS-5`.
 *
 * Activates the WikiWiz Host plane in every DSH profile:
 * 1. **Tools** on `ctx.tools`: `context_compile`, `node_read`, `graph_impact`, `proposals_submit`,
 *    plus the pull-first `wikiwiz_search` / `wikiwiz_check` / `wikiwiz_capture` trio
 *    (canonical `refs/heads/main` reads, `D001`).
 * 2. **Skill provider** on `ctx.skills`: bundled Turn-1 `wikiwiz` skill at rank `600`.
 * 3. **`/api/wikiwiz/rpc`** on `ctx.connection.fetch` via optional `ctx.inject(['connection'], ...)`
 *    so headless/CLI profiles still mount tools and skills while Web HTTP and Electron Desktop IPC
 *    share identical RPC parity (`landmine-dsh-electron-ipc-vs-webserver-routes`).
 * 4. **One static Turn-1 Tripwire Map** (`D007` / `WOS-46`) on `agent/pre-step`, plus incremental
 *    `session/event` distillation, plus `ctx.llm` transport wiring for `search.askCited`,
 *    `prose.simplify`, and `metabolism.runNow`.
 * 5. **Generalizable `tools/pre-execute` Guardrail Gate** (`D008` / `WOS-54`, mounted here by
 *    `WOS-55`) sharing ONE {@link SessionGuardrailLedger} with the tools, so a `wikiwiz_check`
 *    executed through `ctx.tools` unlocks the guarded `edit` / `write` / `git commit` it covers.
 *    The gate fails open on infrastructure errors and is a benign no-op where `ctx.on` is missing.
 *
 * `inject` declares the mandatory Host services; `connection` and `llm` stay optional by design.
 */

import { resolveVaultLocation } from "@wikiwiz/runtime";
import type {
  DshAgentModelSelection,
  DshConfigEditorService,
  DshDisposer,
  DshHostContext,
  DshHostLlmService,
} from "../contracts/dsh-sdk.js";
import { WIKIWIZ_PLUGIN_ID, WIKIWIZ_RPC_ROUTE_PATH } from "../contracts/dsh-sdk.js";
import { createWikiWizAiSettingsStore } from "./ai-settings.js";
import { registerWikiWizAutoContext } from "./auto-context.js";
import {
  discoverDshVaultPaths,
  discoverDshWorkspacePaths,
  hasWikiWizManifest,
} from "./dsh-workspaces.js";
import {
  registerWikiWizPreExecuteGate,
  SessionGuardrailLedger,
} from "./pre-execute-gate.js";
import { createWikiWizRpcFetchHandler } from "./rpc.js";
import { createDshHostAgentCliFallbackAdapter } from "./llm.js";
import { createWikiWizHostService } from "./service.js";
import { registerWikiWizSessionDistiller } from "./session-distiller.js";
import { registerWikiWizSkillProvider } from "./skill.js";
import { createDefaultHostToolDependencies, registerWikiWizHostTools } from "./tools.js";

export const name = WIKIWIZ_PLUGIN_ID;

/**
 * Mandatory Host services (`arch-dsh-plugin-contracts` §2.1). DSH provides `tools` and `skills`
 * on the Host plane in every profile; declaring them here guarantees `ctx.tools` / `ctx.skills`
 * exist before `apply` runs, while `connection` remains an optional injection below.
 */
export const inject = ["tools", "skills"] as const;

interface ResolvedHostWorkspaces {
  readonly defaultWorkspacePath: string;
  readonly additionalWorkspacePaths: () => readonly string[];
}

/**
 * Resolves the default workspace and sibling workspaces for `/api/wikiwiz/rpc`.
 *
 * Priority:
 * 1. Explicit `WIKIWIZ_WORKSPACE` environment override.
 * 2. Host `process.cwd()` when it is an initialized WikiWiz vault.
 * 3. In live Cordis Host contexts (`typeof ctx.get === "function"`), auto-discover initialized
 *    WikiWiz vaults from `$DSH_HOME/storages/workspace.json` for `defaultWorkspacePath` (so
 *    Electron Desktop whose `cwd` is `/` resolves active user vaults automatically), while exposing
 *    every active DSH workspace (including brownfield folders awaiting `D011` onboarding) lazily in
 *    `additionalWorkspacePaths` so newly opened folders appear without restarting DSH.
 * 4. Fallback to `process.cwd()`.
 */
function resolveHostWorkspaces(ctx: DshHostContext): ResolvedHostWorkspaces {
  const isLiveCordisContext = typeof ctx.get === "function";
  const listAdditionalWorkspaces = (): readonly string[] =>
    isLiveCordisContext ? discoverDshWorkspacePaths() : [];

  const fromEnv = process.env.WIKIWIZ_WORKSPACE;
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
    return {
      defaultWorkspacePath: fromEnv.trim(),
      additionalWorkspacePaths: listAdditionalWorkspaces,
    };
  }

  const cwd = process.cwd();
  const cwdLocation = resolveVaultLocation(cwd);
  if (
    hasWikiWizManifest(cwd) ||
    (cwdLocation.mode === "managed-separate" &&
      cwdLocation.binding !== null &&
      hasWikiWizManifest(cwdLocation.vaultRoot))
  ) {
    return {
      defaultWorkspacePath: cwd,
      additionalWorkspacePaths: listAdditionalWorkspaces,
    };
  }

  const discoveredVaults = isLiveCordisContext ? discoverDshVaultPaths() : [];
  if (discoveredVaults.length > 0 && discoveredVaults[0] !== undefined) {
    return {
      defaultWorkspacePath: discoveredVaults[0],
      additionalWorkspacePaths: listAdditionalWorkspaces,
    };
  }

  return {
    defaultWorkspacePath: cwd,
    additionalWorkspacePaths: listAdditionalWorkspaces,
  };
}

function resolveOptionalHostLlm(ctx: DshHostContext): DshHostLlmService | undefined {
  if (typeof ctx.get === "function") {
    try {
      const viaGet = ctx.get<DshHostLlmService>("llm");
      if (viaGet !== undefined) {
        return viaGet;
      }
    } catch {
      // Fall through to defensive non-Cordis mock check below.
    }
    // Live Cordis contexts expose `ctx.inject` and throw on direct `ctx.llm` property reads when
    // `"llm"` is omitted from `inject`. Only fall back to `ctx.llm` on partial unit-test mocks.
    if (typeof ctx.inject === "function") {
      return undefined;
    }
  }
  try {
    return ctx.llm;
  } catch {
    return undefined;
  }
}

function resolveOptionalDefaultModelRoute(
  ctx: DshHostContext,
): Readonly<DshAgentModelSelection> | undefined {
  if (typeof ctx.get !== "function") {
    return undefined;
  }
  try {
    const defaultModelService = ctx.get<{
      currentSelection?: () => Readonly<DshAgentModelSelection> | undefined;
    }>("agentDefaultModel");
    return typeof defaultModelService?.currentSelection === "function"
      ? defaultModelService.currentSelection()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the audited `@deepseek-ai/dsh-config-editor` service (`D010`, `WOS-64`).
 *
 * Only a live Cordis profile exposes it; standalone/CLI/unit-test Hosts return `undefined` so
 * `ai.settings` persists through `.wikiwiz/telemetry.sqlite` or memory instead of failing.
 */
function resolveOptionalConfigEditor(
  ctx: DshHostContext,
): DshConfigEditorService | undefined {
  if (typeof ctx.get !== "function") {
    return undefined;
  }
  try {
    return ctx.get<DshConfigEditorService>("configEditor");
  } catch {
    return undefined;
  }
}

export function apply(ctx: DshHostContext): DshDisposer {
  const disposers: DshDisposer[] = [];
  const hostWorkspaces = resolveHostWorkspaces(ctx);
  const warnHost = (message: string, error?: unknown): void => {
    ctx.logger?.warn(message, error);
  };

  /**
   * One shared `ai.settings` store (`D010`, `WOS-64`) for the RPC surface *and* the turn-end
   * distiller, so toggling `Auto-capture from chats` applies on the very next checkpoint. Both
   * resolvers stay lazy: `configEditor` / `fiber.entry` only exist inside a live Cordis profile.
   */
  const aiSettings = createWikiWizAiSettingsStore({
    llm: () => resolveOptionalHostLlm(ctx),
    defaultModelRoute: () => resolveOptionalDefaultModelRoute(ctx),
    configEditor: () => resolveOptionalConfigEditor(ctx),
    fiberEntry: () => ctx.fiber?.entry,
  });
  /**
   * One guardrail ledger per plugin instance (`D008` / `WOS-55`). The `tools/pre-execute` gate and
   * the pull-first tools MUST share this exact instance: `wikiwiz_check` executed through `ctx.tools`
   * records scope coverage here, and the gate consults it on the next guarded mutation. Mounting a
   * gate with the default singleton while the tools record elsewhere would silently re-ask every
   * edit. A resumed session rehydrates coverage from its durable `tool/call` / `tool/result` log, so
   * an in-memory-only ledger never loses enforcement across reloads.
   */
  const guardrailLedger = new SessionGuardrailLedger();

  const serviceHandle = createWikiWizHostService({
    defaultWorkspacePath: hostWorkspaces.defaultWorkspacePath,
    additionalWorkspacePaths: hostWorkspaces.additionalWorkspacePaths,
    llm: () => resolveOptionalHostLlm(ctx),
    llmRoute: () => resolveOptionalDefaultModelRoute(ctx),
    hostAgentAdapter: () => createDshHostAgentCliFallbackAdapter(),
    aiSettings,
    autoSweep: { enabled: true },
  });
  disposers.push(() => serviceHandle.close());

  // `D012` / `WOS-83`: back the shared ledger with `.wikiwiz/telemetry.sqlite` so `wikiwiz_check`
  // coverage, `postEditClean`, and the Two-Horizon rule read survive a Host/subprocess restart
  // immediately. The store is owned (and closed) by the service handle; without a SQLite row the
  // ledger still falls back to replaying the session log for legacy pre-SQLite sessions.
  guardrailLedger.setCoverageStore(serviceHandle.sessionCoverageStore);

  // Single static Turn-1 Tripwire Map (`D007` / `WOS-46`). One injection per workspace root, no
  // `tools/result` deltas; an unreadable vault degrades to a silent no-op.
  disposers.push(
    registerWikiWizAutoContext(ctx, {
      readCatalog: (workspacePath, signal) =>
        serviceHandle.readTripwireCatalog(workspacePath, signal),
      warn: warnHost,
    }),
  );

  const hostToolDependencies = createDefaultHostToolDependencies();

  // Incremental session distillation (`D007` / `WOS-46`): `turn/end` checkpoints distil human
  // steering into exploratory notes / staged proposals without ever mutating ratified truth.
  disposers.push(
    registerWikiWizSessionDistiller(ctx, {
      openRuntime: hostToolDependencies.openRuntime,
      llm: serviceHandle.llm,
      aiSettings,
      producerId: "dsh-session-distiller",
      modelTier: "economy",
      onTurnSettled: (workspacePath) => {
        serviceHandle.notifySweepActivity?.(workspacePath);
      },
      warn: warnHost,
    }),
  );

  // `tools/pre-execute` Guardrail Gate (`D008` / `WOS-54`, mounted by `WOS-55`). Registered after
  // the context seams and before the tools so reverse disposal removes the tools first — coverage
  // records can never outlive the `wikiwiz_check` tool that produces them.
  disposers.push(
    registerWikiWizPreExecuteGate(ctx, {
      ledger: guardrailLedger,
      openRuntime: hostToolDependencies.openRuntime,
      guardrailCacheTtlMs: 0,
      warn: warnHost,
    }),
  );

  if (ctx.tools !== undefined) {
    disposers.push(
      registerWikiWizHostTools(ctx, {
        ledger: guardrailLedger,
        openRuntime: hostToolDependencies.openRuntime,
        ...(hostToolDependencies.resolveRecentChangesStore !== undefined
          ? { resolveRecentChangesStore: hostToolDependencies.resolveRecentChangesStore }
          : {}),
        ...(hostToolDependencies.resolveVaultLocation !== undefined
          ? { resolveVaultLocation: hostToolDependencies.resolveVaultLocation }
          : {}),
      }),
    );
  }
  if (ctx.skills !== undefined) {
    disposers.push(registerWikiWizSkillProvider(ctx.skills));
  }

  const fetchRpc = createWikiWizRpcFetchHandler(serviceHandle.service);

  const registerConnectionRoute = (connCtx: DshHostContext): DshDisposer => {
    if (connCtx.connection === undefined) {
      return () => {};
    }
    return connCtx.connection.fetch.register({
      path: WIKIWIZ_RPC_ROUTE_PATH,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: fetchRpc,
    });
  };

  if (typeof ctx.inject === "function") {
    disposers.push(ctx.inject(["connection"], registerConnectionRoute));
  } else if (ctx.connection !== undefined) {
    disposers.push(registerConnectionRoute(ctx));
  }

  return () => {
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      disposers[index]?.();
    }
  };
}
