/**
 * DSH Host RPC service wrapper (`D013`, `D022`, `D023`, `WOS-89`, `WOS-138`).
 *
 * Delegates all 46 RPC handlers, `WorkspaceRuntime` caching, tripwire catalog builds, and
 * `~/.wikiwiz/registry.json` Silo/Collection operations to `@wikiwiz/runtime`, while supplying the
 * DSH-specific host bindings:
 * 1. `createWikiWizLlmAdapter(llm, llmRoute)` wrapping DSH's `ctx.llm` stream runtime (Plane A + B),
 * 2. `resolveDshHomeSiloIdHint()` (`dsh-workspaces.ts`) as the default `siloHint` when
 *    `dshSiloHint` is omitted, and
 * 3. `discoverDshOpenFolders()` (`$DSH_HOME/storages/workspace.json`) for `workspace.discoverOpenFolders`.
 */

export * from "@wikiwiz/runtime/service/index.js";
export type {
  HostServiceCallContext,
  WikiWizHostService,
} from "@wikiwiz/runtime/contracts";

import {
  invalidateAutoReviewCache,
  isLocalDesktopPickerSupported,
  pickLocalDesktopFolder,
} from "@wikiwiz/runtime";
import type { WorkspacePickFolderParams } from "@wikiwiz/runtime/contracts";
import {
  createWikiWizHostService as createRuntimeHostService,
  type CreateWikiWizHostServiceOptions as RuntimeHostServiceOptions,
  type WikiWizHostServiceHandle,
} from "@wikiwiz/runtime/service/index.js";
import type {
  DshAgentModelSelection,
  DshHostLlmService,
} from "../contracts/dsh-sdk.js";
import { discoverDshOpenFolders, resolveDshHomeSiloIdHint } from "./dsh-workspaces.js";
import { createWikiWizLlmAdapter } from "./llm.js";

/** DSH-shaped `createWikiWizHostService` options. */
export interface CreateWikiWizHostServiceOptions
  extends Omit<RuntimeHostServiceOptions, "llm" | "llmRoute" | "siloHint" | "hostLlm"> {
  /** Audited DSH `ctx.llm` service or lazy Cordis lookup (`undefined` = deterministic/offline). */
  readonly llm?: DshHostLlmService | (() => DshHostLlmService | undefined);
  /** Calling agent's or profile's preferred `(provider, model)` route. */
  readonly llmRoute?:
    | Readonly<DshAgentModelSelection>
    | (() => Readonly<DshAgentModelSelection> | undefined);
  /**
   * Optional DSH home-silo hint override (`D012`); defaults to `resolveDshHomeSiloIdHint()` so
   * `$DSH_HOME` silo grouping works automatically in DSH profiles without leaking `$DSH_HOME` into
   * `@wikiwiz/runtime`.
   */
  readonly dshSiloHint?: string | null;
}

/**
 * Builds the Host service handle, binding DSH's `ctx.llm`, `$DSH_HOME` silo hint, and
 * `workspace.json` open-folder discovery onto `@wikiwiz/runtime`'s `createWikiWizHostService`.
 */
export function createWikiWizHostService(
  options: CreateWikiWizHostServiceOptions,
): WikiWizHostServiceHandle {
  const { llm, llmRoute, dshSiloHint, ...rest } = options;
  const resolvedSiloHint =
    dshSiloHint !== undefined ? dshSiloHint : resolveDshHomeSiloIdHint();
  const llmAdapter = createWikiWizLlmAdapter(llm, llmRoute);
  const hostAgentAdapter = rest.hostAgentAdapter;
  const resolvedSupportsNativePicker =
    rest.supportsNativePicker ??
    (rest.pickFolder !== undefined ? true : () => isLocalDesktopPickerSupported());
  const resolvedPickFolder =
    rest.pickFolder ??
    (isLocalDesktopPickerSupported()
      ? (params: WorkspacePickFolderParams, signal?: AbortSignal) =>
          pickLocalDesktopFolder({
            ...(params.title !== undefined ? { title: params.title } : {}),
            ...(params.defaultPath !== undefined ? { defaultPath: params.defaultPath } : {}),
            ...(params.openLabel !== undefined ? { openLabel: params.openLabel } : {}),
            ...(signal !== undefined ? { signal } : {}),
          })
      : undefined);
  return createRuntimeHostService({
    ...rest,
    llm: llmAdapter,
    hostLlm: llmAdapter,
    ...(hostAgentAdapter !== undefined ? { hostAgentAdapter } : {}),
    ...(llmRoute !== undefined ? { llmRoute } : {}),
    siloHint: resolvedSiloHint,
    harness: rest.harness ?? "dsh",
    host:
      rest.host ??
      (() => {
        const resolvedHostAgent =
          typeof hostAgentAdapter === "function" ? hostAgentAdapter() : hostAgentAdapter;
        return {
          hostId: "dsh",
          hostLabel: "DeepSeek Harness",
          hostBuiltinAvailable: llmAdapter.isAvailable(),
          hostAgentAvailable: resolvedHostAgent?.isAvailable() === true,
          supportsCodingAgentHandoff: false,
        };
      }),
    openFolders: rest.openFolders ?? (() => discoverDshOpenFolders()),
    supportsNativePicker: resolvedSupportsNativePicker,
    ...(resolvedPickFolder !== undefined ? { pickFolder: resolvedPickFolder } : {}),
    ...(rest.matchedBackupSlugResolver !== undefined
      ? { matchedBackupSlugResolver: rest.matchedBackupSlugResolver }
      : {}),
    onAutoReviewChanged: async (enabled) => {
      invalidateAutoReviewCache(rest.aiSettings);
      await rest.onAutoReviewChanged?.(enabled);
    },
    updateCheck: {
      defaultHostChannel: "dsh",
      ...rest.updateCheck,
    },
  });
}
