/**
 * Dual-Transport Typed RPC Client for `@wikiwiz/ui` (`D013`, `WOS-88`).
 *
 * `WikiWebShell` never talks to a filesystem or a Node runtime: it issues typed
 * `WikiWizRpcMethod` calls and one of three transports carries the envelope.
 *
 * 1. `createFetchRpcClient` — DSH Web and Electron Desktop. Preserves the document-relative
 *    `'api/wikiwiz/rpc'` path (never a leading `/`) so `--public-url` subpath reverse proxies and
 *    Electron `file://` IPC both resolve identically
 *    (`landmine-dsh-electron-ipc-vs-webserver-routes`), and honours
 *    `globalThis.__DSH_TRANSPORT__.fetch` when the Desktop shell injects it.
 * 2. `createPostMessageRpcClient` — Code-OSS Webviews (`acquireVsCodeApi().postMessage`) and
 *    MCP Apps inline frames. Emits the Locked `WOS-86` wire envelopes
 *    (`{ type: "ww:rpc-request", request }` / `{ type: "ww:rpc-response", response }`) verbatim so
 *    `@wikiwiz/vscode`'s `extension.cjs` and this webview agree without translation.
 * 3. `createWikiWizRpcClient({ transport })` — any host that can produce a `WikiWizRpcTransport`
 *    (in-process tests, Tauri/Electron bridge, stdio bridge via a worker).
 *
 * Every failure mode hydrates into `WikiWizRpcClientError` with a stable `code`, so calling views
 * never branch on transport-specific error shapes.
 */

import type {
  AiDeleteApiKeyParams,
  AiDeleteApiKeyResult,
  AiGetGlobalSettingsParams,
  AiGetGlobalSettingsResult,
  AiHandoffActionParams,
  AiHandoffActionResult,
  AiListHostModelsParams,
  AiListHostModelsResult,
  AiSaveApiKeyParams,
  AiSaveApiKeyResult,
  AiSettingsGetParams,
  AiSettingsGetResult,
  AiSettingsUpdateParams,
  AiSettingsUpdateResult,
  AiTestConnectionParams,
  AiTestConnectionResult,
  AiUpdateGlobalSettingsParams,
  AiUpdateGlobalSettingsResult,
  AppCheckUpdateParams,
  AppCheckUpdateResult,
  AppCopyTextParams,
  AppCopyTextResult,
  ApprovalsGetSettingsParams,
  ApprovalsGetSettingsResult,
  ApprovalsUpdateSettingsParams,
  ApprovalsUpdateSettingsResult,
  AppUpdateSettingsParams,
  AppUpdateSettingsResult,
  AtlasSaveNodeParams,
  AtlasSaveNodeResult,
  ChangesAskNextTimeParams,
  ChangesAskNextTimeResult,
  ChangesListRecentParams,
  ChangesListRecentResult,
  ChangesUndoParams,
  ChangesUndoResult,
  ChangesUndoSweepParams,
  ChangesUndoSweepResult,
  ContextCompileRpcParams,
  ContextCompileRpcResult,
  GraphImpactParams,
  GraphImpactResult,
  HomeBootstrapParams,
  HomeBootstrapResult,
  MetabolismRunNowParams,
  MetabolismRunNowResult,
  NodeGetParams,
  NodeGetResult,
  NodesListParams,
  NodesListResult,
  OnboardingInitializeParams,
  OnboardingInitializeResult,
  OnboardingPreviewParams,
  OnboardingPreviewResult,
  OnboardingRunParams,
  OnboardingRunResult,
  ProposalsDraftCombinedParams,
  ProposalsDraftCombinedResult,
  ProposalsGetRevisionParams,
  ProposalsListParams,
  ProposalsListResult,
  ProposalsRestoreSupersededParams,
  ProposalsRestoreSupersededResult,
  ProposalReviewParams,
  ProposalReviewResult,
  ProposalSubmitParams,
  ProposalSubmitResult,
  ProseSimplifyParams,
  ProseSimplifyResult,
  SearchAskCitedParams,
  SearchAskCitedResult,
  Sprint15RpcMethod,
  Sprint15RpcMethodMap,
  StorageConfigureParams,
  StorageConfigureResult,
  StorageGetStatusParams,
  StorageGetStatusResult,
  StorageMoveLocationParams,
  StorageMoveLocationResult,
  StorageSyncNowParams,
  StorageSyncNowResult,
  TelemetryCatchUpParams,
  TelemetryCatchUpResult,
  UpdateApplyParams,
  UpdateApplyResult,
  WikiWizRpcErrorPayload,
  WikiWizRpcMethod,
  WikiWizRpcMethodMap,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WorkspaceCommitWikiParams,
  WorkspaceCommitWikiResult,
  WorkspaceConfigureBoundaryParams,
  WorkspaceConfigureBoundaryResult,
  WorkspaceConfigurePlanningParams,
  WorkspaceConfigurePlanningResult,
  WorkspaceDiscoverOpenFoldersParams,
  WorkspaceDiscoverOpenFoldersResult,
  WorkspacePickFolderParams,
  WorkspacePickFolderResult,
  WorkspaceRegisterParams,
  WorkspaceRegisterResult,
  WorkspaceRenameParams,
  WorkspaceRenameResult,
  WorkspaceSetConnectionEdgeParams,
  WorkspaceSetConnectionEdgeResult,
  WorkspaceStatusParams,
  WorkspaceStatusResult,
  WorkspaceUnregisterParams,
  WorkspaceUnregisterResult,
} from "./contracts.js";
import {
  type CreateFetchRpcClientOptions,
  type CreatePostMessageRpcClientOptions,
  DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS,
  DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT,
  UPDATE_APPLY_RPC_TIMEOUT_MS,
  type WikiWizPostMessageBridge,
  type WikiWizRpcCallOptions,
  type WikiWizRpcClient,
  WikiWizRpcClientError,
  type WikiWizRpcTransport,
} from "./contracts.js";

export interface CreateWikiWizRpcClientOptions {
  readonly transport: WikiWizRpcTransport;
  /** Optional deterministic request-id factory (offline tests pin ids). */
  readonly createRequestId?: () => string;
}

/**
 * Locked `WOS-86` / `@wikiwiz/vscode` postMessage envelope shapes.
 *
 * Declared structurally here (rather than importing `@wikiwiz/vscode`, which would invert the
 * dependency) so the wire format is checked at compile time in both packages.
 */
export interface WikiWizPostMessageRpcRequestEnvelope {
  readonly type: string;
  readonly request: WikiWizRpcRequest;
}

export interface WikiWizPostMessageRpcResponseEnvelope {
  readonly type: string;
  readonly response: WikiWizRpcResponse;
}

/** Envelope sender: resolves the raw wire envelope, never throws for a well-formed `ok: false`. */
type EnvelopeSender = <M extends WikiWizRpcMethod>(
  request: WikiWizRpcRequest<M>,
  options?: WikiWizRpcCallOptions,
) => Promise<WikiWizRpcResponse<M>>;

interface GlobalWithDshTransport {
  readonly __DSH_TRANSPORT__?: {
    readonly fetch?: typeof fetch;
  };
}

function resolveDefaultFetch(): typeof fetch {
  const hostGlobal = globalThis as typeof globalThis & GlobalWithDshTransport;
  const transportFetch = hostGlobal.__DSH_TRANSPORT__?.fetch;
  if (typeof transportFetch === "function") {
    return transportFetch.bind(hostGlobal.__DSH_TRANSPORT__);
  }
  if (typeof globalThis.fetch === "function") {
    return globalThis.fetch.bind(globalThis);
  }
  throw new WikiWizRpcClientError(
    {
      code: "INTERNAL_ERROR",
      message: "WikiWizRpcClient: no fetch implementation available on globalThis",
    },
    0,
  );
}

function isRpcErrorPayload(value: unknown): value is WikiWizRpcErrorPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { code?: unknown }).code === "string" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

/**
 * Shared envelope unwrapper: validates the discriminant, then either returns `result` or throws a
 * hydrated `WikiWizRpcClientError`. Keeps all three transports behaviourally identical.
 */
function unwrapEnvelope<M extends WikiWizRpcMethod>(
  method: M,
  parsed: WikiWizRpcResponse<M> | null | undefined,
  status: number,
): WikiWizRpcMethodMap[M]["result"] {
  if (!parsed || typeof parsed !== "object" || typeof parsed.ok !== "boolean") {
    throw new WikiWizRpcClientError(
      {
        code: "INTERNAL_ERROR",
        message: `WikiWiz RPC "${method}" returned malformed response envelope`,
      },
      status,
    );
  }
  if (parsed.ok === false) {
    const payload = isRpcErrorPayload(parsed.error)
      ? parsed.error
      : {
          code: "INTERNAL_ERROR" as const,
          message: `WikiWiz RPC "${method}" failed without a readable error payload`,
        };
    throw new WikiWizRpcClientError(payload, status);
  }
  return parsed.result;
}

/**
 * Builds the full `WikiWizRpcClient` method surface over a single envelope sender.
 *
 * Every typed method (`workspaceStatus`, `listNodes`, …) is a thin alias of `call`, exactly like the
 * Host's `WikiWizRpcMethodMap`, so adding a method upstream never drifts between transports.
 */
function createClientFromSender(
  send: EnvelopeSender,
  createRequestId: () => string,
): WikiWizRpcClient {
  async function call<M extends WikiWizRpcMethod>(
    method: M,
    params: WikiWizRpcMethodMap[M]["params"],
    callOptions?: WikiWizRpcCallOptions,
  ): Promise<WikiWizRpcMethodMap[M]["result"]> {
    const request: WikiWizRpcRequest<M> = {
      id: createRequestId(),
      method,
      params,
    };
    const envelope = await send(request, callOptions);
    return unwrapEnvelope(method, envelope, 200);
  }

  /**
   * Typed dispatch bridge for the 22 locked Sprint 15 RPCs (`D018`–`D024`, `WOS-132`) prior to
   * their promotion into `WikiWizRpcMethodMap` by `WOS-138`. Hosts without a handler yet return
   * a standard hydrated `UNKNOWN_METHOD` `WikiWizRpcClientError`.
   */
  function callSprint15<M extends Sprint15RpcMethod>(
    method: M,
    params: Sprint15RpcMethodMap[M]["params"],
    callOptions?: WikiWizRpcCallOptions,
  ): Promise<Sprint15RpcMethodMap[M]["result"]> {
    return call(
      method as unknown as WikiWizRpcMethod,
      params as unknown as WikiWizRpcMethodMap[WikiWizRpcMethod]["params"],
      callOptions,
    ) as Promise<Sprint15RpcMethodMap[M]["result"]>;
  }

  return {
    call,
    workspaceStatus(params: WorkspaceStatusParams = {}, callOptions) {
      return call("workspace.status", params, callOptions);
    },
    commitWiki(params: WorkspaceCommitWikiParams = {}, callOptions) {
      return call("workspace.commitWiki", params, callOptions);
    },
    listNodes(params: NodesListParams = {}, callOptions) {
      return call("nodes.list", params, callOptions);
    },
    getNode(params: NodeGetParams, callOptions) {
      return call("nodes.get", params, callOptions);
    },
    saveAtlasNode(params: AtlasSaveNodeParams, callOptions) {
      return call("atlas.saveNode", params, callOptions);
    },
    listProposals(params: ProposalsListParams = {}, callOptions) {
      return call("proposals.list", params, callOptions);
    },
    getProposalsRevision(params: ProposalsGetRevisionParams = {}, callOptions) {
      return call("proposals.getRevision", params, callOptions);
    },
    submitProposal(params: ProposalSubmitParams, callOptions) {
      return call("proposals.submit", params, callOptions);
    },
    reviewProposal(params: ProposalReviewParams, callOptions) {
      return call("proposals.review", params, callOptions);
    },
    getGraphImpact(params: GraphImpactParams = {}, callOptions) {
      return call("graph.impact", params, callOptions);
    },
    compileContext(params: ContextCompileRpcParams, callOptions) {
      return call("context.compile", params, callOptions);
    },
    catchUp(params: TelemetryCatchUpParams = {}, callOptions) {
      return call("telemetry.catchUp", params, callOptions);
    },
    runHarvesterNow(params: MetabolismRunNowParams = {}, callOptions) {
      return call("metabolism.runNow", params, callOptions);
    },
    askCited(params: SearchAskCitedParams, callOptions) {
      return call("search.askCited", params, callOptions);
    },
    simplifyProse(params: ProseSimplifyParams, callOptions) {
      return call("prose.simplify", params, callOptions);
    },
    bootstrapHome(params: HomeBootstrapParams = {}, callOptions) {
      return call("home.bootstrap", params, callOptions);
    },
    getAiSettings(params: AiSettingsGetParams = {}, callOptions) {
      return call("ai.settings.get", params, callOptions);
    },
    updateAiSettings(params: AiSettingsUpdateParams, callOptions) {
      return call("ai.settings.update", params, callOptions);
    },
    previewOnboarding(params: OnboardingPreviewParams = {}, callOptions) {
      return call("onboarding.preview", params, callOptions);
    },
    runOnboarding(params: OnboardingRunParams = {}, callOptions) {
      return call("onboarding.run", params, callOptions);
    },
    /**
     * `D012` typed wrapper: switches boundary mode / parent inheritance / peer links /
     * Silo-Collection membership with zero raw YAML editing.
     */
    configureWorkspaceBoundary(
      params: WorkspaceConfigureBoundaryParams,
      callOptions,
    ) {
      return call("workspace.configureBoundary", params, callOptions);
    },
    configurePlanning(
      params: WorkspaceConfigurePlanningParams,
      callOptions,
    ) {
      return call("workspace.configurePlanning", params, callOptions);
    },
    registerWorkspace(
      params: WorkspaceRegisterParams,
      callOptions,
    ) {
      return call("workspace.register", params, callOptions);
    },
    checkUpdate(
      params: AppCheckUpdateParams = {},
      callOptions,
    ) {
      return call("app.checkUpdate", params, callOptions);
    },
    applyUpdate(
      params: UpdateApplyParams = {},
      callOptions,
    ) {
      const requestedTimeout = (callOptions as { readonly timeoutMs?: number } | undefined)
        ?.timeoutMs;
      const timeoutMs =
        typeof requestedTimeout === "number" &&
        Number.isFinite(requestedTimeout) &&
        requestedTimeout > 0
          ? requestedTimeout
          : UPDATE_APPLY_RPC_TIMEOUT_MS;
      return call(
        "update.apply",
        params,
        {
          ...(callOptions ?? {}),
          timeoutMs,
        } as WikiWizRpcCallOptions,
      );
    },
    updateAppSettings(
      params: AppUpdateSettingsParams,
      callOptions,
    ) {
      return call("app.updateSettings", params, callOptions);
    },
    copyText(
      params: AppCopyTextParams,
      callOptions,
    ) {
      return call("app.copyText", params, callOptions);
    },
    getStorageStatus(params: StorageGetStatusParams = {}, callOptions): Promise<StorageGetStatusResult> {
      return callSprint15("storage.getStatus", params, callOptions);
    },
    configureStorage(params: StorageConfigureParams, callOptions): Promise<StorageConfigureResult> {
      return callSprint15("storage.configure", params, callOptions);
    },
    moveStorageLocation(
      params: StorageMoveLocationParams,
      callOptions,
    ): Promise<StorageMoveLocationResult> {
      return callSprint15("storage.moveLocation", params, callOptions);
    },
    syncStorageNow(params: StorageSyncNowParams = {}, callOptions): Promise<StorageSyncNowResult> {
      return callSprint15("storage.syncNow", params, callOptions);
    },
    listRecentChanges(
      params: ChangesListRecentParams = {},
      callOptions,
    ): Promise<ChangesListRecentResult> {
      return callSprint15("changes.listRecent", params, callOptions);
    },
    undoChange(params: ChangesUndoParams, callOptions): Promise<ChangesUndoResult> {
      return callSprint15("changes.undo", params, callOptions);
    },
    undoSweep(params: ChangesUndoSweepParams, callOptions): Promise<ChangesUndoSweepResult> {
      return call("changes.undoSweep", params, callOptions);
    },
    askNextTime(params: ChangesAskNextTimeParams, callOptions): Promise<ChangesAskNextTimeResult> {
      return callSprint15("changes.askNextTime", params, callOptions);
    },
    getApprovalSettings(
      params: ApprovalsGetSettingsParams = {},
      callOptions,
    ): Promise<ApprovalsGetSettingsResult> {
      return callSprint15("approvals.getSettings", params, callOptions);
    },
    updateApprovalSettings(
      params: ApprovalsUpdateSettingsParams,
      callOptions,
    ): Promise<ApprovalsUpdateSettingsResult> {
      return callSprint15("approvals.updateSettings", params, callOptions);
    },
    setConnectionEdge(
      params: WorkspaceSetConnectionEdgeParams,
      callOptions,
    ): Promise<WorkspaceSetConnectionEdgeResult> {
      return callSprint15("workspace.setConnectionEdge", params, callOptions);
    },
    renameWorkspace(params: WorkspaceRenameParams, callOptions): Promise<WorkspaceRenameResult> {
      return callSprint15("workspace.rename", params, callOptions);
    },
    unregisterWorkspace(
      params: WorkspaceUnregisterParams,
      callOptions,
    ): Promise<WorkspaceUnregisterResult> {
      return callSprint15("workspace.unregister", params, callOptions);
    },
    discoverOpenFolders(
      params: WorkspaceDiscoverOpenFoldersParams = {},
      callOptions,
    ): Promise<WorkspaceDiscoverOpenFoldersResult> {
      return callSprint15("workspace.discoverOpenFolders", params, callOptions);
    },
    pickFolder(params: WorkspacePickFolderParams = {}, callOptions): Promise<WorkspacePickFolderResult> {
      return callSprint15("workspace.pickFolder", params, callOptions);
    },
    initializeOnboarding(
      params: OnboardingInitializeParams,
      callOptions,
    ): Promise<OnboardingInitializeResult> {
      return callSprint15("onboarding.initialize", params, callOptions);
    },
    saveApiKey(params: AiSaveApiKeyParams, callOptions): Promise<AiSaveApiKeyResult> {
      return callSprint15("ai.saveApiKey", params, callOptions);
    },
    deleteApiKey(params: AiDeleteApiKeyParams = {}, callOptions): Promise<AiDeleteApiKeyResult> {
      return callSprint15("ai.deleteApiKey", params, callOptions);
    },
    getGlobalAiSettings(
      params: AiGetGlobalSettingsParams = {},
      callOptions,
    ): Promise<AiGetGlobalSettingsResult> {
      return callSprint15("ai.getGlobalSettings", params, callOptions);
    },
    updateGlobalAiSettings(
      params: AiUpdateGlobalSettingsParams,
      callOptions,
    ): Promise<AiUpdateGlobalSettingsResult> {
      return callSprint15("ai.updateGlobalSettings", params, callOptions);
    },
    testAiConnection(
      params: AiTestConnectionParams = {},
      callOptions,
    ): Promise<AiTestConnectionResult> {
      return callSprint15("ai.testConnection", params, callOptions);
    },
    listHostModels(
      params: AiListHostModelsParams = {},
      callOptions,
    ): Promise<AiListHostModelsResult> {
      return callSprint15("ai.listHostModels", params, callOptions);
    },
    handoffAiAction(params: AiHandoffActionParams, callOptions): Promise<AiHandoffActionResult> {
      return callSprint15("ai.handoffAction", params, callOptions);
    },
    draftCombinedProposals(
      params: ProposalsDraftCombinedParams,
      callOptions,
    ): Promise<ProposalsDraftCombinedResult> {
      return call("proposals.draftCombined", params, callOptions);
    },
    restoreSupersededProposals(
      params: ProposalsRestoreSupersededParams,
      callOptions,
    ): Promise<ProposalsRestoreSupersededResult> {
      return call("proposals.restoreSuperseded", params, callOptions);
    },
  };
}

function createSequentialRequestIds(prefix: string): () => string {
  let seq = 1;
  return () => {
    const id = `${prefix}-${seq}`;
    seq += 1;
    return id;
  };
}

/**
 * Transport-agnostic client over an arbitrary `WikiWizRpcTransport` (`D013`).
 *
 * The transport owns framing and I/O; this wrapper owns request identity and error hydration.
 */
export function createWikiWizRpcClient(
  options: CreateWikiWizRpcClientOptions,
): WikiWizRpcClient {
  const { transport } = options;
  if (!transport || typeof transport.send !== "function") {
    throw new WikiWizRpcClientError(
      {
        code: "INTERNAL_ERROR",
        message: "createWikiWizRpcClient requires a transport implementing send()",
      },
      0,
    );
  }
  const send: EnvelopeSender = <M extends WikiWizRpcMethod>(
    request: WikiWizRpcRequest<M>,
    callOptions?: WikiWizRpcCallOptions,
  ) => transport.send(request, callOptions);
  return createClientFromSender(send, options.createRequestId ?? createSequentialRequestIds("ww-rpc"));
}

/**
 * `fetch`-backed client for DSH Web / Electron Desktop (`D013`, `WOS-88`).
 *
 * The endpoint must stay document-relative: a leading `/` breaks `--public-url` subpath proxies and
 * Electron `file://` IPC (`landmine-dsh-electron-ipc-vs-webserver-routes`).
 */
export function createFetchRpcClient(
  options: CreateFetchRpcClientOptions = {},
): WikiWizRpcClient {
  const endpoint = options.endpoint ?? DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT;
  if (endpoint.startsWith("/")) {
    throw new WikiWizRpcClientError(
      {
        code: "BAD_REQUEST",
        message:
          `WikiWiz fetch RPC endpoint "${endpoint}" must be document-relative (no leading "/") ` +
          "per landmine-dsh-electron-ipc-vs-webserver-routes",
      },
      0,
    );
  }

  const send: EnvelopeSender = async <M extends WikiWizRpcMethod>(
    request: WikiWizRpcRequest<M>,
    callOptions?: WikiWizRpcCallOptions,
  ): Promise<WikiWizRpcResponse<M>> => {
    const fetchFn = options.fetchImpl ?? resolveDefaultFetch();
    let response: Response;
    try {
      response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify(request),
        ...(callOptions?.signal !== undefined ? { signal: callOptions.signal } : {}),
      });
    } catch (cause) {
      // Abort and transport-level network failures share one hydrated shape so views never see a
      // raw DOMException/TypeError escaping from `fetch`.
      const aborted =
        typeof cause === "object" &&
        cause !== null &&
        (cause as { name?: unknown }).name === "AbortError";
      throw new WikiWizRpcClientError(
        {
          code: "INTERNAL_ERROR",
          message: aborted
            ? `WikiWiz RPC "${request.method}" was aborted`
            : `WikiWiz RPC "${request.method}" transport failed: ${
                cause instanceof Error ? cause.message : String(cause)
              }`,
          ...(aborted ? { details: { aborted: true } } : {}),
        },
        0,
      );
    }

    let parsed: WikiWizRpcResponse<M> | null = null;
    try {
      parsed = (await response.json()) as WikiWizRpcResponse<M>;
    } catch {
      throw new WikiWizRpcClientError(
        {
          code: "INTERNAL_ERROR",
          message: `WikiWiz RPC "${request.method}" returned non-JSON HTTP ${response.status}`,
        },
        response.status,
      );
    }
    if (!parsed || typeof parsed !== "object" || typeof parsed.ok !== "boolean") {
      throw new WikiWizRpcClientError(
        {
          code: "INTERNAL_ERROR",
          message: `WikiWiz RPC "${request.method}" returned malformed response envelope`,
        },
        response.status,
      );
    }
    if (parsed.ok === false) {
      // Preserve the real HTTP status on the hydrated error; only the fetch transport can know it.
      const payload = isRpcErrorPayload(parsed.error)
        ? parsed.error
        : {
            code: "INTERNAL_ERROR" as const,
            message: `WikiWiz RPC "${request.method}" failed without a readable error payload`,
          };
      throw new WikiWizRpcClientError(payload, response.status);
    }
    return parsed;
  };

  return createClientFromSender(send, createSequentialRequestIds("ww-fetch"));
}

interface PendingPostMessageRequest {
  resolve(envelope: WikiWizRpcResponse): void;
  reject(error: WikiWizRpcClientError): void;
  timer: ReturnType<typeof setTimeout> | undefined;
  detachAbort: (() => void) | undefined;
}

function readEnvelopeRequestId(message: unknown): string | null {
  if (typeof message !== "object" || message === null) {
    return null;
  }
  const response = (message as { response?: unknown }).response;
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const id = (response as { id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * `postMessage`-backed client for Code-OSS Webviews and MCP Apps inline frames (`D013`, `WOS-88`).
 *
 * - Request/response correlation is by the locked `WikiWizRpcRequest.id`
 *   (`WW-*` envelopes carry `{ type: "ww:rpc-request", request }` / `{ type: "ww:rpc-response", response }`).
 * - A per-request timer rejects a silent host with `INTERNAL_ERROR` instead of hanging the shell.
 * - `AbortSignal` cancellation detaches the pending entry and rejects with `details.aborted = true`.
 * - `dispose()` detaches the bridge subscription and rejects every in-flight request.
 */
export function createPostMessageRpcClient(
  bridge: WikiWizPostMessageBridge,
  options: CreatePostMessageRpcClientOptions = {},
): WikiWizRpcClient {
  if (!bridge || typeof bridge.postMessage !== "function" || typeof bridge.subscribe !== "function") {
    throw new WikiWizRpcClientError(
      {
        code: "INTERNAL_ERROR",
        message:
          "createPostMessageRpcClient requires a bridge implementing postMessage() and subscribe()",
      },
      0,
    );
  }

  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS;
  const requestType = options.requestType ?? "ww:rpc-request";
  const responseType = options.responseType ?? "ww:rpc-response";

  const pending = new Map<string, PendingPostMessageRequest>();

  const unsubscribe = bridge.subscribe((message: unknown) => {
    if (typeof message !== "object" || message === null) {
      return;
    }
    if ((message as { type?: unknown }).type !== responseType) {
      return;
    }
    const requestId = readEnvelopeRequestId(message);
    if (requestId === null) {
      return;
    }
    const entry = pending.get(requestId);
    if (!entry) {
      return;
    }
    pending.delete(requestId);
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
    }
    entry.detachAbort?.();
    entry.resolve((message as WikiWizPostMessageRpcResponseEnvelope).response);
  });

  const send: EnvelopeSender = <M extends WikiWizRpcMethod>(
    request: WikiWizRpcRequest<M>,
    callOptions?: WikiWizRpcCallOptions,
  ): Promise<WikiWizRpcResponse<M>> => {
    const signal = callOptions?.signal;
    if (signal?.aborted === true) {
      return Promise.reject(
        new WikiWizRpcClientError(
          {
            code: "INTERNAL_ERROR",
            message: `WikiWiz RPC "${request.method}" was aborted before delivery`,
            details: { aborted: true },
          },
          0,
        ),
      );
    }

    const perRequestTimeout = (callOptions as { readonly timeoutMs?: number } | undefined)
      ?.timeoutMs;
    const effectiveTimeoutMs =
      typeof perRequestTimeout === "number" &&
      Number.isFinite(perRequestTimeout) &&
      perRequestTimeout > 0
        ? perRequestTimeout
        : timeoutMs;

    return new Promise<WikiWizRpcResponse<M>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(request.id);
        entry.detachAbort?.();
        reject(
          new WikiWizRpcClientError(
            {
              code: "INTERNAL_ERROR",
              message: `WikiWiz RPC "${request.method}" timed out after ${effectiveTimeoutMs}ms`,
              details: { requestId: request.id, timeoutMs: effectiveTimeoutMs },
            },
            0,
          ),
        );
      }, effectiveTimeoutMs);

      const onAbort = () => {
        const active = pending.get(request.id);
        if (!active) {
          return;
        }
        pending.delete(request.id);
        clearTimeout(active.timer);
        active.detachAbort?.();
        reject(
          new WikiWizRpcClientError(
            {
              code: "INTERNAL_ERROR",
              message: `WikiWiz RPC "${request.method}" was aborted`,
              details: { requestId: request.id, aborted: true },
            },
            0,
          ),
        );
      };

      const entry: PendingPostMessageRequest = {
        resolve: (envelope) => resolve(envelope as WikiWizRpcResponse<M>),
        reject,
        timer,
        detachAbort: undefined,
      };

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
        entry.detachAbort = () => {
          signal.removeEventListener("abort", onAbort);
        };
      }

      pending.set(request.id, entry);

      try {
        bridge.postMessage({
          type: requestType,
          request,
        } satisfies WikiWizPostMessageRpcRequestEnvelope);
      } catch (cause) {
        pending.delete(request.id);
        clearTimeout(timer);
        entry.detachAbort?.();
        reject(
          new WikiWizRpcClientError(
            {
              code: "INTERNAL_ERROR",
              message: `WikiWiz RPC "${request.method}" could not post to the host bridge: ${
                cause instanceof Error ? cause.message : String(cause)
              }`,
            },
            0,
          ),
        );
      }
    });
  };

  const client = createClientFromSender(send, createSequentialRequestIds("ww-pm"));
  const dispose = () => {
    unsubscribe();
    for (const [requestId, entry] of pending) {
      pending.delete(requestId);
      if (entry.timer !== undefined) {
        clearTimeout(entry.timer);
      }
      entry.detachAbort?.();
      entry.reject(
        new WikiWizRpcClientError(
          {
            code: "INTERNAL_ERROR",
            message: `WikiWiz RPC "${requestId}" was cancelled because the bridge was disposed`,
            details: { requestId, disposed: true },
          },
          0,
        ),
      );
    }
  };

  return Object.assign(client, { dispose }) as WikiWizRpcClient & { dispose(): void };
}
