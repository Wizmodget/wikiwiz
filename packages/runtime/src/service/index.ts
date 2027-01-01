/**
 * Host-neutral RPC service composition (`D013`).
 *
 * Binds every locked `WikiWizRpcMethodMap` method to its implementation module, resolving one
 * lazily-opened `WorkspaceRuntime` per absolute workspace path. RPC reads use the live working tree
 * (`HOST_RPC_READ_MODE`) so governed edits are immediately visible without auto-committing (`D003`).
 *
 * The service is the single backend seam shared by DSH (`/api/wikiwiz/rpc`), the stdio MCP server,
 * the Code-OSS webview, and the CLI:
 * - An optional {@link WikiWizLlmAdapter} drives `search.askCited`, `prose.simplify`,
 *   `metabolism.runNow`, `onboarding.run`, and `home.bootstrap`; with no adapter every one of them
 *   degrades to deterministic output.
 * - {@link WikiWizHostServiceHandle.compilePack} exposes Context Pack compilation for a harness's
 *   automatic prompt-injection step without opening a second runtime.
 * - Every host-specific knob is plain data (`siloHint`, `workspaceRegistryPath`, config hooks), so
 *   this file never reads a host environment variable or imports a host SDK.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { openRecentChangesStore, openStagingStore } from "@wikiwiz/core";
import type {
  ContextCompileRequest,
  ContextPack,
  RecentChangesStore,
  StagingStore,
} from "@wikiwiz/core";

import { openWorkspaceRuntime } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { HOST_RPC_READ_MODE, resolveRpcWorkspacePath } from "../runtime.js";
import { buildWikiWizTripwireCatalog } from "../tripwire-catalog.js";
import type { WikiWizTripwireCatalog } from "../tripwire-catalog.js";
import { createWorkspaceSessionCoverageStore } from "../telemetry.js";
import type { SessionGuardrailCoverageStore } from "../telemetry.js";
import { createNoopLlmAdapter } from "../contracts.js";
import type {
  WikiWizAiModelSelection,
  WikiWizHostService,
  WikiWizRpcMethod,
  WikiWizRpcMethodMap,
} from "../contracts.js";
import { createWikiWizAiSettingsStore, invalidateAutoReviewCache } from "../ai-settings.js";
import type { GlobalAiSettingsStore, WikiWizAiSettingsStore } from "../ai-settings.js";
import { verifyTranscriptQuote } from "../approvals.js";
import { registerCaptureBackgroundCommitQueue } from "../capture.js";
import type { CredentialVault, HostSecretStorageAdapter } from "../credential-vault.js";
import { QuietBackgroundCommitQueue } from "../git-sync.js";
import {
  createLlmHarvesterSynthesizer,
  isHostAgentLlmAdapter,
  withEffectiveRoute,
  type BackgroundAiHostEnvironment,
  type WikiWizLlmAdapter,
} from "../llm.js";
import { isExistingUninitializedWorkspaceDir } from "../onboarding.js";
import {
  hasWikiWizManifest,
  readManifestExtendedFields,
  readStorageBindings,
  resolveStorageHomeDir,
  resolveVaultLocation,
} from "../vault.js";
import {
  findRegisteredWorkspace,
  readWorkspaceManifestIdentity,
  readWorkspaceRegistry,
} from "../workspace-registry.js";
import {
  aiSettingsGet,
  aiSettingsUpdate,
  createAiSettingsServiceHandlers,
  type AiHandoffDispatcher,
} from "./ai-settings.js";
import { approvalsGetSettings, approvalsUpdateSettings } from "./approvals.js";
import { searchAskCited } from "./ask-cited.js";
import { saveAtlasNode } from "./atlas.js";
import {
  createAutoSweepCoordinator,
  type AutoSweepCoordinator,
  type AutoSweepServiceOptions,
} from "./auto-sweep.js";
import { DAILY_HARVESTER_TITLE } from "../metabolism/templates.js";
import { telemetryCatchUp } from "./catchup.js";
import { appCopyText } from "./clipboard.js";
import type { AppCopyTextServiceOptions, CustomCopyTextFn } from "./clipboard.js";
import { compileContextRpc } from "./compile.js";
import { graphImpact } from "./graph.js";
import { homeBootstrap } from "./home.js";
import { metabolismRunNow, type MetabolismServiceHooks } from "./metabolism.js";
import { getNode, listNodes } from "./nodes.js";
import { onboardingInitialize, onboardingPreview, onboardingRun } from "./onboarding.js";
import { workspaceConfigurePlanning } from "./planning.js";
import {
  draftCombinedProposals,
  getProposalsRevision,
  listProposals,
  restoreSupersededProposals,
  reviewProposal,
  submitProposal,
} from "./proposals.js";
import { createRecentChangesRpcHandlers } from "./recent-changes.js";
import { proseSimplify } from "./simplify.js";
import {
  computeProjectFingerprint,
  connectUnifiedBackupAndMatch,
  createStorageRpcHandlers,
  matchProjectInAddressBook,
  normalizeGitRemoteUrl,
  readUnifiedAddressBook,
  storageSyncNowAsync,
} from "./storage.js";
import { appApplyUpdate, appCheckUpdate, appUpdateSettings } from "./update.js";
import type { UpdateCheckServiceOptions } from "./update.js";
import {
  workspaceCommitWiki,
  workspaceConfigureBoundary,
  workspaceDiscoverOpenFolders,
  workspacePickFolder,
  workspaceSetConnectionEdge,
  workspaceStatus,
  type WorkspaceDiscoverOpenFoldersHooks,
  type WorkspacePickFolderHooks,
} from "./workspace.js";
import {
  workspaceRegister,
  workspaceRename,
  workspaceUnregister,
} from "./workspace-register.js";

export interface CreateWikiWizHostServiceOptions {
  /** Workspace used when a request omits `workspacePath` (the Host process workspace). */
  readonly defaultWorkspacePath: string;
  /** Optional sibling WikiWiz workspace paths (or live discovery thunk) surfaced in `workspace.status`. */
  readonly additionalWorkspacePaths?: readonly string[] | (() => readonly string[]);
  /** Merge inherited federated `org-root` vaults (defaults to `true`). */
  readonly includeInherited?: boolean;
  /** Injectable runtime factory for offline tests (defaults to a worktree-mode runtime). */
  readonly openRuntime?: (workspacePath: string) => WorkspaceRuntime;
  /** Injectable metabolism hooks for deterministic offline testing of `metabolism.runNow`. */
  readonly metabolism?: MetabolismServiceHooks;
  /** Pluggable model adapter or lazy getter (`undefined` = deterministic/offline mode). */
  readonly llm?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
  /** Preferred default `(provider, model)` route, or lazy host-default lookup. */
  readonly llmRoute?:
    | Readonly<WikiWizAiModelSelection>
    | (() => Readonly<WikiWizAiModelSelection> | undefined);
  /** Optional host config-persistence hook forwarded to the `ai.settings` store. */
  readonly persistAiSettings?: (state: {
    readonly autoCaptureEnabled: boolean;
    readonly backgroundModel: WikiWizAiModelSelection | null;
  }) => Promise<boolean> | boolean;
  /** Optional host-side read of a previously persisted `ai.settings` block. */
  readonly readAiSettings?: () =>
    | { readonly autoCaptureEnabled: boolean; readonly backgroundModel: WikiWizAiModelSelection | null }
    | null
    | undefined;
  /**
   * Shared `ai.settings` store (`D010`, `WOS-64`). The Host passes the same instance to the
   * turn-end session distiller so a toggle applies on the next checkpoint; omitted, this service
   * builds one from `llm` / `llmRoute` alone.
   */
  readonly aiSettings?: WikiWizAiSettingsStore;
  /**
   * Overrides `$WIKIWIZ_HOME/registry.json` (`D012`, `WOS-83`) — used by offline tests and a custom
   * `$WIKIWIZ_HOME` so a developer's real registry never leaks into a fixture workspace.
   */
  readonly workspaceRegistryPath?: string;
  /**
   * Default Life-Silo hint for workspaces with no explicit `workspace.silo_id` (`D012`).
   *
   * Plain data: the harness resolves its own home-directory convention (a DSH profile passes its
   * home silo id) and hands it over, so the runtime reads no environment variable.
   */
  readonly siloHint?: string | null;
  /** Optional update-checker overrides for isolated offline tests or host-channel defaults (`D014` §1a). */
  readonly updateCheck?: UpdateCheckServiceOptions;
  /** Optional `$WIKIWIZ_HOME` directory override for global AI settings, credentials, and storage bindings. */
  readonly homeDir?: string;
  /** Optional environment dictionary override for global AI settings & credential resolution. */
  readonly env?: NodeJS.ProcessEnv;
  /** Calling harness identifier (`"dsh"`, `"vscode"`, `"antigravity"`, `"generic"`) for `approvals.*` / transcript verification. */
  readonly harness?: string;
  /** Explicit override for whether the host supports verbatim transcript verification (`D019`). */
  readonly transcriptVerificationSupported?: boolean;
  /** Optional host-managed credential vault (`D023` §3). */
  readonly credentialVault?: CredentialVault;
  /** Optional host encrypted secret storage adapter (e.g. VS Code `SecretStorage`, `D023` §3). */
  readonly secretStorage?: HostSecretStorageAdapter;
  /** Optional shared global Background AI settings store (`D023` §2). */
  readonly globalAiSettings?: GlobalAiSettingsStore;
  /** Optional direct host LLM adapter for Two-Plane Background AI (`D023`). Defaults to `llm`. */
  readonly hostLlm?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
  /** Optional Plane A background host-agent adapter (`D023`). */
  readonly hostAgentAdapter?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
  /** Host capability descriptor (`hostLabel`, `hostBuiltinAvailable`, `hostAgentAvailable`, `supportsCodingAgentHandoff`). */
  readonly host?:
    | BackgroundAiHostEnvironment
    | (() => BackgroundAiHostEnvironment | Promise<BackgroundAiHostEnvironment>);
  /** Optional coding-agent / host-agent handoff dispatcher (`ai.handoffAction`). */
  readonly dispatchHandoff?: AiHandoffDispatcher;
  /** Injectable `fetch` for offline tests of `ai.testConnection` and `ai.listHostModels`. */
  readonly fetchImpl?: typeof fetch;
  /** Host open-folder discovery hook for `workspace.discoverOpenFolders` (`D022` §3). */
  readonly openFolders?: WorkspaceDiscoverOpenFoldersHooks["openFolders"];
  /** Whether the host supports a native OS folder picker dialog (`D022` §3). */
  readonly supportsNativePicker?: WorkspaceDiscoverOpenFoldersHooks["supportsNativePicker"];
  /** Native OS folder picker callback for `workspace.pickFolder` (`D022` §3). */
  readonly pickFolder?: WorkspacePickFolderHooks["pickFolder"];
  /** Optional unified-backup vault matcher for `workspace.discoverOpenFolders` & `onboarding.preview`. */
  readonly matchedBackupSlugResolver?: (folderPath: string) => string | null;
  /** Optional quiet-window background commit queue for `storage.*` & `changes.*` (`D018`). */
  readonly backgroundCommitQueue?: QuietBackgroundCommitQueue;
  /** Optional callback invoked when `ai.updateGlobalSettings` changes `autoReviewFinishedChats`. */
  readonly onAutoReviewChanged?: (enabled: boolean) => void | Promise<void>;
  /** Optional local OS clipboard override (`app.copyText`) for custom hosts or offline tests (`WOS-212`). */
  readonly copyText?: AppCopyTextServiceOptions | CustomCopyTextFn;
  /** Optional Layer A host idle & on-open automatic Sweeper configuration (`D023` §6). */
  readonly autoSweep?: AutoSweepServiceOptions;
}

export interface WikiWizHostServiceHandle {
  readonly service: WikiWizHostService;
  /**
   * Compiles a Context Pack against a workspace path for the automatic `agent/pre-step`
   * injection seam (`WOS-34`), reusing this handle's cached runtime per workspace.
   */
  compilePack(
    workspacePath: string,
    request: ContextCompileRequest,
    signal?: AbortSignal,
  ): ContextPack | null;
  /**
   * Reads the static Turn-1 tripwire catalog (landmine/decision IDs + governed `domain:` scopes)
   * for one workspace root (`D007`, `WOS-46`). Returns `null` when the vault cannot be read so the
   * `agent/pre-step` seam degrades to a silent no-op.
   */
  readTripwireCatalog(
    workspacePath: string,
    signal?: AbortSignal,
  ): WikiWizTripwireCatalog | null;
  /** The shared `ctx.llm` adapter (`isAvailable() === false` when no provider route is active). */
  readonly llm: WikiWizLlmAdapter;
  /** The shared `ai.settings` store (`D010`) also used by the turn-end session distiller. */
  readonly aiSettings: WikiWizAiSettingsStore;
  /**
   * SQLite backing for the Host `SessionGuardrailLedger` (`D012`, `WOS-83`): the locked
   * `guardrail_coverage:<workspaceId>:<sessionId>` row in this workspace's
   * `.wikiwiz/telemetry.sqlite`, so coverage survives a Host/Subprocess restart without replaying
   * zstd session JSONLs.
   */
  readonly sessionCoverageStore: SessionGuardrailCoverageStore;
  /** Nudges the Layer A idle auto-sweep debounce timer after host activity (`D023` §6). */
  notifySweepActivity?(workspacePath?: string): void;
  /** Closes every lazily-opened workspace runtime. */
  close(): void;
}

export function createWikiWizHostService(
  options: CreateWikiWizHostServiceOptions,
): WikiWizHostServiceHandle {
  const openRuntime =
    options.openRuntime ??
    ((workspacePath: string): WorkspaceRuntime =>
      openWorkspaceRuntime({
        workspacePath,
        mode: HOST_RPC_READ_MODE,
        ...(options.includeInherited !== undefined
          ? { includeInherited: options.includeInherited }
          : {}),
      }));

  const isolatedHomeDir =
    options.homeDir ??
    (options.workspaceRegistryPath !== undefined
      ? path.dirname(path.resolve(options.workspaceRegistryPath))
      : undefined);

  const storageHomeOptions = {
    ...(isolatedHomeDir !== undefined ? { homeDir: isolatedHomeDir } : {}),
    ...(options.workspaceRegistryPath !== undefined
      ? { registryPath: options.workspaceRegistryPath }
      : {}),
  };

  const resolveVaultWorkspacePath = (requestedPath: string): string => {
    if (hasWikiWizManifest(requestedPath)) {
      return requestedPath;
    }
    try {
      const location = resolveVaultLocation(requestedPath, storageHomeOptions);
      if (location.mode === "managed-separate" && hasWikiWizManifest(location.vaultRoot)) {
        return location.vaultRoot;
      }
    } catch {
      // Fall back to registry lookup below.
    }
    if (options.workspaceRegistryPath !== undefined || isolatedHomeDir !== undefined) {
      try {
        const reg = readWorkspaceRegistry(options.workspaceRegistryPath);
        const match = findRegisteredWorkspace(reg.registry, requestedPath);
        if (
          match?.storageMode === "managed-separate" &&
          match.managedVaultPath !== undefined &&
          hasWikiWizManifest(match.managedVaultPath)
        ) {
          return match.managedVaultPath;
        }
      } catch {
        // Best-effort lookup; fall back to requested path.
      }
    }
    return requestedPath;
  };

  const runtimes = new Map<string, WorkspaceRuntime>();
  const recentChangesStores = new Map<string, RecentChangesStore>();
  const revisionStagingStores = new Map<string, StagingStore>();
  const captureQueueUnregisters: (() => void)[] = [];
  const registeredCaptureQueuePaths = new Set<string>();

  const registerCaptureQueueForPath = (workspacePath: string, queue: QuietBackgroundCommitQueue): void => {
    const key = path.resolve(workspacePath);
    if (registeredCaptureQueuePaths.has(key)) {
      return;
    }
    registeredCaptureQueuePaths.add(key);
    captureQueueUnregisters.push(registerCaptureBackgroundCommitQueue(key, queue));
  };

  const runtimeFor = (params: { readonly workspacePath?: string }): WorkspaceRuntime => {
    const requestedPath = resolveRpcWorkspacePath(
      params.workspacePath,
      options.defaultWorkspacePath,
    );
    const workspacePath = resolveVaultWorkspacePath(requestedPath);
    registerCaptureQueueForPath(requestedPath, commitQueue);
    registerCaptureQueueForPath(workspacePath, commitQueue);
    const existing = runtimes.get(workspacePath);
    if (existing !== undefined) {
      return existing;
    }
    const runtime = openRuntime(workspacePath);
    runtimes.set(workspacePath, runtime);
    return runtime;
  };

  const recentChangesStoreFor = (runtime: WorkspaceRuntime): RecentChangesStore | undefined => {
    const vaultRoot = path.resolve(runtime.workspacePath);
    if (isExistingUninitializedWorkspaceDir(vaultRoot)) {
      return undefined;
    }
    const existing = recentChangesStores.get(vaultRoot);
    if (existing !== undefined) {
      return existing;
    }
    try {
      const identity = readWorkspaceManifestIdentity(vaultRoot);
      const rel = identity?.manifest.storage.stagingStore || ".wikiwiz/staging.sqlite";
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
      recentChangesStores.set(vaultRoot, store);
      return store;
    } catch {
      return undefined;
    }
  };

  const revisionStagingStoreFor = (stagingDbPath: string): StagingStore => {
    const key = path.resolve(stagingDbPath);
    const existing = revisionStagingStores.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const store = openStagingStore(key);
    revisionStagingStores.set(key, store);
    return store;
  };

  /**
   * `D012` boundary options shared by `workspace.status` / `workspace.configureBoundary`.
   * The Silo hint is plain data supplied by the harness, so these handlers behave identically in
   * every host.
   */
  const boundaryOptions = {
    ...(options.workspaceRegistryPath !== undefined
      ? { registryPath: options.workspaceRegistryPath }
      : {}),
    dshSiloHint: options.siloHint ?? null,
  };

  const updateCheckOptions: UpdateCheckServiceOptions = {
    ...(isolatedHomeDir !== undefined && options.updateCheck?.homeDir === undefined
      ? { homeDir: isolatedHomeDir }
      : {}),
    ...(options.updateCheck ?? {}),
  };

  const clipboardOptions: AppCopyTextServiceOptions =
    typeof options.copyText === "function"
      ? { copyText: options.copyText }
      : (options.copyText ?? {});

  /**
   * Closes and reopens the cached runtime after `workspace.configureBoundary` rewrote
   * `.wikiwiz/config.yaml`, so the returned status is computed from the manifest just written. The
   * cache is keyed by *requested* path while a linked `.worktrees/*` checkout canonicalizes to the
   * primary vault, so every entry resolving to that canonical root is refreshed.
   */
  const refreshRuntime = (workspacePath: string): WorkspaceRuntime => {
    const requestedTarget = path.resolve(workspacePath);
    const resolvedTarget = path.resolve(resolveVaultWorkspacePath(requestedTarget));
    const targets = new Set<string>([requestedTarget, resolvedTarget]);

    for (const target of targets) {
      const cachedStore = recentChangesStores.get(target);
      if (cachedStore !== undefined) {
        try {
          cachedStore.close();
        } catch {
          // Disposal must never mask a reopen failure.
        }
        recentChangesStores.delete(target);
      }
      for (const [dbPath, revStore] of [...revisionStagingStores.entries()]) {
        if (dbPath === target || dbPath.startsWith(`${target}${path.sep}`)) {
          try {
            revStore.close();
          } catch {
            // Disposal must never mask a reopen failure.
          }
          revisionStagingStores.delete(dbPath);
        }
      }
    }

    for (const [key, runtime] of [...runtimes.entries()]) {
      let runtimeRoot: string;
      try {
        runtimeRoot = path.resolve(runtime.workspacePath);
      } catch {
        continue;
      }
      if (!targets.has(runtimeRoot) && !targets.has(path.resolve(key))) {
        continue;
      }
      const cachedStore = recentChangesStores.get(runtimeRoot);
      if (cachedStore !== undefined) {
        try {
          cachedStore.close();
        } catch {
          // Disposal must never mask a reopen failure.
        }
        recentChangesStores.delete(runtimeRoot);
      }
      try {
        runtime.close();
      } catch {
        // Disposal must never mask a reopen failure.
      }
      runtimes.delete(key);
    }
    return runtimeFor({ workspacePath: requestedTarget });
  };

  /**
   * `D012` (`WOS-83`) durable `SessionGuardrailLedger` backing for the Host's default workspace.
   * Lazily opened, so a Host that never runs the gate never creates a sidecar.
   */
  const sessionCoverageStore = createWorkspaceSessionCoverageStore(
    options.defaultWorkspacePath,
  );

  const resolveLlmAdapter = (): WikiWizLlmAdapter => {
    if (typeof options.llm === "function") {
      try {
        return options.llm() ?? createNoopLlmAdapter();
      } catch {
        return createNoopLlmAdapter();
      }
    }
    return options.llm ?? createNoopLlmAdapter();
  };
  const llmAdapter = resolveLlmAdapter();
  const aiSettings =
    options.aiSettings ??
    createWikiWizAiSettingsStore({
      llm: () => resolveLlmAdapter(),
      ...(options.llmRoute !== undefined ? { defaultModelRoute: options.llmRoute } : {}),
      ...(options.persistAiSettings !== undefined
        ? { persistConfig: options.persistAiSettings }
        : {}),
      ...(options.readAiSettings !== undefined ? { readConfig: options.readAiSettings } : {}),
      ...(isolatedHomeDir !== undefined ? { homeDir: isolatedHomeDir } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
    });

  const aiSettingsHandlers = createAiSettingsServiceHandlers({
    ...(isolatedHomeDir !== undefined ? { homeDir: isolatedHomeDir } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.credentialVault !== undefined ? { credentialVault: options.credentialVault } : {}),
    ...(options.secretStorage !== undefined ? { secretStorage: options.secretStorage } : {}),
    ...(options.globalAiSettings !== undefined ? { globalStore: options.globalAiSettings } : {}),
    hostLlm: options.hostLlm ?? (() => resolveLlmAdapter()),
    ...(options.hostAgentAdapter !== undefined
      ? { hostAgentAdapter: options.hostAgentAdapter }
      : {}),
    ...(options.host !== undefined ? { host: options.host } : {}),
    ...(options.dispatchHandoff !== undefined ? { dispatchHandoff: options.dispatchHandoff } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
  });

  const resolvePlaneAdapters = async (workspacePath: string) => {
    const resolved = await aiSettingsHandlers.resolveTwoPlaneAdapters();
    const bindHostRoute = (adapter: WikiWizLlmAdapter): WikiWizLlmAdapter =>
      resolved.source === "host-builtin" && adapter.isAvailable() && !isHostAgentLlmAdapter(adapter)
        ? withEffectiveRoute(adapter, () => aiSettings.resolveEffectiveSelection(workspacePath))
        : adapter;
    return {
      ...resolved,
      planeA: bindHostRoute(resolved.planeA),
      planeB: bindHostRoute(resolved.planeB),
    };
  };

  let serviceClosed = false;
  const commitQueue =
    options.backgroundCommitQueue ??
    new QuietBackgroundCommitQueue({
      onFlush: (vaultPath, result) => {
        if (serviceClosed || !result.committed) {
          return;
        }
        try {
          const location = resolveVaultLocation(vaultPath, storageHomeOptions);
          const backup =
            location.binding?.backup ??
            readManifestExtendedFields(location.vaultRoot).storageConfig?.backup;
          if (backup === undefined || backup === null || !backup.enabled || !backup.remoteUrl) {
            return;
          }
        } catch {
          return;
        }
        const pushTimer = setTimeout(() => {
          if (serviceClosed) {
            return;
          }
          void storageSyncNowAsync(
            vaultPath,
            { workspacePath: vaultPath, pull: false, push: true },
            undefined,
            { ...storageHomeOptions, queue: commitQueue },
          ).catch(() => {
            // Non-blocking, offline-safe, error-isolated background push (`D018` §5.1).
          });
        }, 0);
        pushTimer.unref?.();
      },
    });
  registerCaptureQueueForPath(options.defaultWorkspacePath, commitQueue);
  registerCaptureQueueForPath(resolveVaultWorkspacePath(options.defaultWorkspacePath), commitQueue);
  const storageHandlers = createStorageRpcHandlers(runtimeFor, {
    ...storageHomeOptions,
    dshSiloHint: options.siloHint ?? null,
    refreshRuntime,
    queue: commitQueue,
  });
  const requiredStorageHandlers = storageHandlers as Required<typeof storageHandlers>;
  const requiredAiHandlers = aiSettingsHandlers.handlers as Required<
    typeof aiSettingsHandlers.handlers
  >;
  const recentChangesHandlers = createRecentChangesRpcHandlers(runtimeFor, {
    ...storageHomeOptions,
    refreshRuntime,
    queue: commitQueue,
  });
  const defaultMatchedBackupSlugResolver = (folderPath: string): string | null => {
    try {
      const { document } = readStorageBindings(storageHomeOptions);
      const unifiedBinding = document.bindings.find(
        (binding) =>
          binding.backup?.enabled === true &&
          binding.backup.scope === "unified" &&
          typeof binding.backup.remoteUrl === "string" &&
          binding.backup.remoteUrl.trim().length > 0,
      );
      const remoteUrl = unifiedBinding?.backup?.remoteUrl;
      if (remoteUrl === undefined) {
        return null;
      }
      const homeDir = resolveStorageHomeDir(storageHomeOptions);
      const remoteKey = normalizeGitRemoteUrl(remoteUrl) || remoteUrl;
      const cloneHash = createHash("sha256").update(remoteKey).digest("hex").slice(0, 12);
      const cloneDir = path.join(homeDir, "backups", "unified", cloneHash);
      if (!fs.existsSync(cloneDir)) {
        return null;
      }
      const book = readUnifiedAddressBook(cloneDir);
      if (book.vaults.length === 0) {
        return null;
      }
      const fingerprint = computeProjectFingerprint(path.resolve(folderPath));
      const match = matchProjectInAddressBook(fingerprint, book.vaults);
      return match?.entry.vaultSlug ?? null;
    } catch {
      return null;
    }
  };
  const matchedBackupSlugResolver =
    options.matchedBackupSlugResolver ?? defaultMatchedBackupSlugResolver;
  const approvalsOptions = {
    refreshRuntime,
    ...(options.harness !== undefined ? { harness: options.harness } : {}),
    ...(options.transcriptVerificationSupported !== undefined
      ? { transcriptVerificationSupported: options.transcriptVerificationSupported }
      : {}),
  };

  const resolveAdditionalWorkspaces =
    options.additionalWorkspacePaths === undefined
      ? undefined
      : (): readonly string[] => {
          const extras =
            typeof options.additionalWorkspacePaths === "function"
              ? options.additionalWorkspacePaths()
              : (options.additionalWorkspacePaths ?? []);
          return [options.defaultWorkspacePath, ...extras];
        };

  let autoSweepCoordinator: AutoSweepCoordinator | null = null;

  const service: WikiWizHostService = {
    "workspace.status": (params, context) => {
      const runtime = runtimeFor(params);
      return workspaceStatus(
        runtime,
        params,
        context.signal,
        resolveAdditionalWorkspaces,
        boundaryOptions,
      );
    },
    "nodes.list": (params, context) => listNodes(runtimeFor(params), params, context.signal),
    "nodes.get": (params, context) => getNode(runtimeFor(params), params, context.signal),
    "atlas.saveNode": (params, context) => {
      const result = saveAtlasNode(runtimeFor(params), params, context.signal, {
        ...storageHomeOptions,
        queue: commitQueue,
      });
      autoSweepCoordinator?.notifyActivity(
        resolveRpcWorkspacePath(params.workspacePath, options.defaultWorkspacePath),
      );
      return result;
    },
    "proposals.list": (params, context) => {
      const runtime = runtimeFor(params);
      const recentChangesStore = recentChangesStoreFor(runtime);
      return listProposals(runtime, params, context.signal, {
        ...(recentChangesStore !== undefined ? { recentChangesStore } : {}),
      });
    },
    "proposals.getRevision": (params, context) =>
      getProposalsRevision(runtimeFor(params), params, context.signal, {
        getStagingStore: revisionStagingStoreFor,
      }),
    "proposals.submit": async (params, context) => {
      const runtime = runtimeFor(params);
      const recentChangesStore = recentChangesStoreFor(runtime);
      const requestedWorkspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      let projectRoot = requestedWorkspacePath;
      try {
        projectRoot = resolveVaultLocation(requestedWorkspacePath, storageHomeOptions).projectRoot;
      } catch {
        // Fall back to the requested workspace path when location resolution fails.
      }
      const effectiveHarness = params.harness ?? options.harness;
      const resolvedHost =
        typeof options.host === "function" ? await options.host() : options.host;
      const hostLabel =
        resolvedHost !== undefined && resolvedHost !== null
          ? resolvedHost.hostLabel
          : undefined;
      const quote =
        typeof params?.submission?.userDirectedQuote === "string"
          ? params.submission.userDirectedQuote.trim()
          : "";
      const transcriptVerification =
        quote.length > 0
          ? await verifyTranscriptQuote({
              workspacePath: projectRoot,
              quote,
              ...(params.sessionId !== undefined ? { sessionId: params.sessionId } : {}),
              ...(effectiveHarness !== undefined ? { harness: effectiveHarness } : {}),
              ...(context.signal !== undefined ? { signal: context.signal } : {}),
            })
          : undefined;
      const result = submitProposal(runtime, params, context.signal, {
        ...(recentChangesStore !== undefined ? { recentChangesStore } : {}),
        ...(effectiveHarness !== undefined ? { harness: effectiveHarness } : {}),
        ...(hostLabel !== undefined ? { hostLabel } : {}),
        recentChangesOptions: { ...storageHomeOptions, queue: commitQueue },
        ...(transcriptVerification !== undefined
          ? {
              transcriptVerification: {
                supported: transcriptVerification.supported,
                verified: transcriptVerification.verified,
              },
            }
          : {}),
      });
      autoSweepCoordinator?.notifyActivity(requestedWorkspacePath);
      return result;
    },
    "proposals.review": (params, context) => {
      const runtime = runtimeFor(params);
      const recentChangesStore = recentChangesStoreFor(runtime);
      const result = reviewProposal(runtime, params, context.signal, {
        ...(recentChangesStore !== undefined ? { recentChangesStore } : {}),
        recentChangesOptions: { ...storageHomeOptions, queue: commitQueue },
      });
      autoSweepCoordinator?.notifyActivity(
        resolveRpcWorkspacePath(params.workspacePath, options.defaultWorkspacePath),
      );
      return result;
    },
    "proposals.draftCombined": async (params, context) => {
      const workspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const { planeA } = await resolvePlaneAdapters(workspacePath);
      return draftCombinedProposals(runtimeFor(params), params, context.signal, planeA);
    },
    "proposals.restoreSuperseded": (params, context) =>
      restoreSupersededProposals(runtimeFor(params), params, context.signal),
    "graph.impact": (params, context) => graphImpact(runtimeFor(params), params, context.signal),
    "context.compile": (params, context) =>
      compileContextRpc(runtimeFor(params), params, context.signal),
    "telemetry.catchUp": (params, context) => {
      const requestedWorkspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const autoActive =
        autoSweepCoordinator !== null &&
        autoSweepCoordinator.isActive() &&
        aiSettings.isAutoCaptureEnabled(requestedWorkspacePath);
      return telemetryCatchUp(
        runtimeFor(params),
        params,
        context.signal,
        autoActive
          ? {
              sweeperSchedule: {
                label: "Sweeper",
                localScheduleLabel: "Auto",
                rrule: "",
                taskTitle: DAILY_HARVESTER_TITLE,
                scheduled: true,
              },
            }
          : {},
      );
    },
    "metabolism.runNow": async (params, context) => {
      const workspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const { capabilities, planeA } = await resolvePlaneAdapters(workspacePath);
      const metabolismHooks: MetabolismServiceHooks = {
        ...(options.metabolism ?? {}),
        ...(options.metabolism?.synthesizer === undefined && planeA.isAvailable()
          ? { synthesizer: createLlmHarvesterSynthesizer({ adapter: planeA }) }
          : {}),
        llm: planeA,
        plane: options.metabolism?.plane ?? capabilities.planeA,
        ...(isolatedHomeDir !== undefined ? { homeDir: isolatedHomeDir } : {}),
        ...(options.env !== undefined ? { env: options.env } : {}),
      };
      return metabolismRunNow(runtimeFor(params), params, context.signal, metabolismHooks);
    },
    "search.askCited": async (params, context) => {
      const workspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const { capabilities, planeB } = await resolvePlaneAdapters(workspacePath);
      return searchAskCited(runtimeFor(params), params, context.signal, planeB, {
        plane: capabilities.planeB,
      });
    },
    "prose.simplify": async (params, context) => {
      const workspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const { capabilities, planeB } = await resolvePlaneAdapters(workspacePath);
      return proseSimplify(runtimeFor(params), params, context.signal, planeB, {
        plane: capabilities.planeB,
      });
    },
    "home.bootstrap": async (params, context) => {
      const workspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const { planeA } = await resolvePlaneAdapters(workspacePath);
      return homeBootstrap(runtimeFor(params), params, context.signal, planeA);
    },
    "ai.settings.get": (params) =>
      aiSettingsGet(
        resolveRpcWorkspacePath(params.workspacePath, options.defaultWorkspacePath),
        params,
        aiSettings,
      ),
    "ai.settings.update": async (params) => {
      const targetWorkspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const result = await aiSettingsUpdate(targetWorkspacePath, params, aiSettings);
      if (typeof params?.autoCaptureEnabled === "boolean") {
        autoSweepCoordinator?.onAutoReviewChanged(
          result.autoCaptureEnabled,
          targetWorkspacePath,
        );
      }
      return result;
    },
    "onboarding.preview": async (params, context) => {
      const workspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const starterModels = await aiSettingsHandlers.listStarterModels();
      const onboardingAiSettings: WikiWizAiSettingsStore = {
        ...aiSettings,
        async read(targetWorkspacePath: string) {
          const base = await aiSettings.read(targetWorkspacePath);
          if (starterModels.length === 0) {
            return base;
          }
          const seen = new Set(base.availableModels.map((model) => `${model.provider}:${model.model}`));
          const mergedModels = [...base.availableModels];
          for (const model of starterModels) {
            const key = `${model.provider}:${model.model}`;
            if (!seen.has(key)) {
              seen.add(key);
              mergedModels.push(model);
            }
          }
          const effectiveModel =
            base.effectiveModel ??
            (mergedModels[0] !== undefined
              ? { provider: mergedModels[0].provider, model: mergedModels[0].model }
              : null);
          return {
            ...base,
            availableModels: mergedModels,
            effectiveModel,
          };
        },
      };
      return onboardingPreview(workspacePath, params, context.signal, {
        aiSettings: onboardingAiSettings,
        ...(boundaryOptions.registryPath !== undefined
          ? { registryPath: boundaryOptions.registryPath }
          : {}),
        matchedBackupSlugResolver,
      });
    },
    "onboarding.run": async (params, context) => {
      const workspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const { planeA } = await resolvePlaneAdapters(workspacePath);
      const result = await onboardingRun(workspacePath, params, context.signal, {
        runtime: runtimeFor({ workspacePath }),
        openRuntime,
        llm: planeA,
        registerInWorkspaceRegistry: true,
        ...(boundaryOptions.registryPath !== undefined
          ? { registryPath: boundaryOptions.registryPath }
          : {}),
        siloHint: boundaryOptions.dshSiloHint,
      });
      refreshRuntime(workspacePath);
      return result;
    },
    "onboarding.initialize": async (params, context) => {
      const workspacePath = resolveRpcWorkspacePath(
        params.workspacePath,
        options.defaultWorkspacePath,
      );
      const { planeA } = await resolvePlaneAdapters(workspacePath);
      const result = await onboardingInitialize(workspacePath, params, context.signal, {
        runtime: runtimeFor({ workspacePath }),
        openRuntime,
        llm: planeA,
        registerInWorkspaceRegistry: true,
        ...(boundaryOptions.registryPath !== undefined
          ? { registryPath: boundaryOptions.registryPath }
          : {}),
        siloHint: boundaryOptions.dshSiloHint,
      });
      refreshRuntime(workspacePath);
      return result;
    },
    /**
     * `D012` (`WOS-78` contract, `WOS-83` implementation): zero-YAML boundary configuration.
     *
     * Validates every requested path (self-inheritance, self-peer, secret/system locations),
     * optionally scaffolds a missing Organization / Profile parent vault, rewrites
     * `.wikiwiz/config.yaml` through `serializeWorkspaceManifest`, updates `$WIKIWIZ_HOME/registry.json`
     * atomically, refreshes the cached runtime, and returns the recomputed status so the shell
     * repaints without a second round trip.
     */
    "workspace.commitWiki": (params, context) => {
      const result = workspaceCommitWiki(runtimeFor(params), params, context.signal);
      autoSweepCoordinator?.notifyActivity(
        resolveRpcWorkspacePath(params.workspacePath, options.defaultWorkspacePath),
      );
      return result;
    },
    "workspace.configurePlanning": (params, context) =>
      workspaceConfigurePlanning(runtimeFor(params), params, context.signal, {
        refreshRuntime,
        ...(resolveAdditionalWorkspaces !== undefined
          ? { additionalWorkspacePaths: resolveAdditionalWorkspaces }
          : {}),
        ...boundaryOptions,
      }),
    "workspace.register": (params, context) =>
      workspaceRegister(params, context.signal, boundaryOptions),
    "workspace.configureBoundary": (params, context) =>
      workspaceConfigureBoundary(runtimeFor(params), params, context.signal, {
        refreshRuntime,
        ...(resolveAdditionalWorkspaces !== undefined
          ? { additionalWorkspacePaths: resolveAdditionalWorkspaces }
          : {}),
        ...boundaryOptions,
      }),
    "workspace.setConnectionEdge": (params, context) =>
      workspaceSetConnectionEdge(runtimeFor(params), params, context.signal, {
        refreshRuntime,
        ...(resolveAdditionalWorkspaces !== undefined
          ? { additionalWorkspacePaths: resolveAdditionalWorkspaces }
          : {}),
        ...boundaryOptions,
      }),
    "workspace.rename": (params, context) =>
      workspaceRename(params, context.signal, {
        ...boundaryOptions,
        refreshRuntime,
      }),
    "workspace.unregister": (params, context) =>
      workspaceUnregister(params, context.signal, {
        ...boundaryOptions,
        refreshRuntime,
      }),
    "workspace.discoverOpenFolders": (params, context) =>
      workspaceDiscoverOpenFolders(params, context.signal, {
        ...(boundaryOptions.registryPath !== undefined
          ? { registryPath: boundaryOptions.registryPath }
          : {}),
        ...(options.openFolders !== undefined ? { openFolders: options.openFolders } : {}),
        ...(options.supportsNativePicker !== undefined
          ? { supportsNativePicker: options.supportsNativePicker }
          : {}),
        matchedBackupSlugResolver,
      }),
    "workspace.pickFolder": (params, context) =>
      workspacePickFolder(params, context.signal, {
        ...(options.pickFolder !== undefined ? { pickFolder: options.pickFolder } : {}),
      }),
    "app.checkUpdate": (params, context) =>
      appCheckUpdate(params, context.signal, updateCheckOptions),
    "app.updateSettings": (params) => appUpdateSettings(params, updateCheckOptions),
    "app.copyText": (params, context) =>
      appCopyText(params, context.signal, clipboardOptions),
    "update.apply": (params, context) =>
      appApplyUpdate(params, context.signal, updateCheckOptions),
    "approvals.getSettings": (params, context) =>
      approvalsGetSettings(runtimeFor(params), params, context.signal, approvalsOptions),
    "approvals.updateSettings": (params, context) =>
      approvalsUpdateSettings(runtimeFor(params), params, context.signal, approvalsOptions),
    ...(storageHandlers as Required<typeof storageHandlers>),
    "storage.configure": (params, context) => {
      if (
        params?.backup?.enabled === true &&
        params.backup.scope === "unified" &&
        typeof params.backup.remoteUrl === "string" &&
        params.backup.remoteUrl.trim().length > 0 &&
        !params.backup.vaultSlug
      ) {
        const workspacePath = resolveRpcWorkspacePath(
          params.workspacePath,
          options.defaultWorkspacePath,
        );
        try {
          const outcome = connectUnifiedBackupAndMatch(
            workspacePath,
            params.backup.remoteUrl,
            {
              ...storageHomeOptions,
              ...(params.backup.branch !== undefined ? { branch: params.backup.branch } : {}),
              dshSiloHint: options.siloHint ?? null,
              refreshRuntime,
              queue: commitQueue,
            },
          );
          if (outcome.matched !== null && outcome.configured !== null) {
            refreshRuntime(workspacePath);
            return {
              ...outcome.configured,
              matchedVaults: [outcome.matched.entry.vaultSlug],
            };
          }
          const configured = requiredStorageHandlers["storage.configure"](params, context);
          return {
            ...configured,
            matchedVaults: outcome.matched !== null ? [outcome.matched.entry.vaultSlug] : [],
          };
        } catch {
          // Fall back to standard storage.configure when unified clone/match cannot run offline.
        }
      }
      return requiredStorageHandlers["storage.configure"](params, context);
    },
    ...(recentChangesHandlers as Required<typeof recentChangesHandlers>),
    ...requiredAiHandlers,
    "ai.updateGlobalSettings": async (params, context) => {
      const result = await requiredAiHandlers["ai.updateGlobalSettings"](params, context);
      if (params?.autoReviewFinishedChats !== undefined) {
        invalidateAutoReviewCache(aiSettings);
        autoSweepCoordinator?.onAutoReviewChanged(
          result.autoReviewFinishedChats ?? false,
          options.defaultWorkspacePath,
        );
        await options.onAutoReviewChanged?.(result.autoReviewFinishedChats ?? false);
      }
      return result;
    },
  };

  if (options.autoSweep?.enabled === true) {
    autoSweepCoordinator = createAutoSweepCoordinator({
      options: options.autoSweep,
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(isolatedHomeDir !== undefined ? { homeDir: isolatedHomeDir } : {}),
      ...(options.workspaceRegistryPath !== undefined
        ? { registryPath: options.workspaceRegistryPath }
        : {}),
      isAutoReviewEnabled: () =>
        aiSettingsHandlers.globalStore.isAutoReviewEnabled() &&
        aiSettings.isAutoCaptureEnabled(options.defaultWorkspacePath),
      runSweep: async (targetWorkspacePath, signal) => {
        await service["metabolism.runNow"]({ workspacePath: targetWorkspacePath }, { signal });
      },
    });
    autoSweepCoordinator.scheduleOnOpen(options.defaultWorkspacePath);
  }

  return {
    service,
    llm: llmAdapter,
    aiSettings,
    sessionCoverageStore,
    notifySweepActivity(workspacePath?: string): void {
      autoSweepCoordinator?.notifyActivity(workspacePath ?? options.defaultWorkspacePath);
    },
    compilePack(workspacePath: string, request: ContextCompileRequest, signal?: AbortSignal) {
      const runtime = runtimeFor({ workspacePath });
      return runtime.compile(request, signal).pack;
    },
    readTripwireCatalog(
      workspacePath: string,
      signal?: AbortSignal,
    ): WikiWizTripwireCatalog | null {
      try {
        const prepared = runtimeFor({ workspacePath }).prepare(signal);
        return buildWikiWizTripwireCatalog(prepared.snapshot);
      } catch {
        return null;
      }
    },
    close(): void {
      serviceClosed = true;
      for (const unregister of captureQueueUnregisters) {
        try {
          unregister();
        } catch {
          // Disposal must never mask the originating failure.
        }
      }
      captureQueueUnregisters.length = 0;
      registeredCaptureQueuePaths.clear();
      try {
        autoSweepCoordinator?.close();
      } catch {
        // Disposal must never mask the originating failure.
      }
      try {
        commitQueue.flushAll();
      } catch {
        // Disposal must never mask the originating failure.
      }
      try {
        sessionCoverageStore.close();
      } catch {
        // Disposal must never mask the originating failure.
      }
      for (const store of recentChangesStores.values()) {
        try {
          store.close();
        } catch {
          // Disposal must never mask the originating failure.
        }
      }
      recentChangesStores.clear();
      for (const store of revisionStagingStores.values()) {
        try {
          store.close();
        } catch {
          // Disposal must never mask the originating failure.
        }
      }
      revisionStagingStores.clear();
      for (const runtime of runtimes.values()) {
        try {
          runtime.close();
        } catch {
          // Disposal must never mask the originating failure.
        }
      }
      runtimes.clear();
    },
  };
}
