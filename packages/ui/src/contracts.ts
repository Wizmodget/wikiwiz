/**
 * Portable UI, Transport, Host-Adapter & Standalone DOM Mount Contracts for `@wikiwiz/ui` (`D013`, `WOS-86`).
 *
 * Locked upstream by `WOS-86` (`[Frontier]`) so:
 * - `WOS-88` (`@wikiwiz/ui`) implements `WikiWebShell`, dual `fetch`/`postMessage` RPC clients,
 *   `< 720px` responsive layout adaptation, and `mountStandaloneWikiWeb`,
 * - `WOS-89` (`wikiwiz-dsh-plugin`) delegates its browser shell to `@wikiwiz/ui` over `fetch`,
 * - `WOS-91` (`@wikiwiz/vscode`) mounts `@wikiwiz/ui` inside Code-OSS Activity Bar & Editor Webviews
 *   over `vscode.postMessage` with strict `default-src 'none'` nonce CSP.
 *
 * Browser-purity invariant (`D013`): Zero `node:*` imports and zero host-specific globals.
 */

import type { ReactNode } from "react";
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
  DeliveryState,
  EpistemicStatus,
  GraphImpactParams,
  GraphImpactResult,
  HomeBootstrapParams,
  HomeBootstrapResult,
  InboxProposalItem,
  MetabolismRunNowParams,
  MetabolismRunNowResult,
  NodeCatalogItem,
  NodeDetail,
  NodeGetParams,
  NodeGetResult,
  NodeInvariants,
  NodeLinks,
  NodesListParams,
  NodesListResult,
  NodeSummary,
  NodeType,
  OnboardingInitializeParams,
  OnboardingInitializeResult,
  OnboardingPreviewParams,
  OnboardingPreviewResult,
  OnboardingRunMode,
  OnboardingRunParams,
  OnboardingRunResult,
  OnboardingSourceItem,
  OnboardingSourceKind,
  OnboardingStarterDraftSummary,
  ProposalHumanBrief,
  ProposalReviewParams,
  ProposalReviewResult,
  ProposalsDraftCombinedParams,
  ProposalsDraftCombinedResult,
  ProposalsGetRevisionParams,
  ProposalsGetRevisionResult,
  ProposalsListParams,
  ProposalsListResult,
  ProposalsRestoreSupersededParams,
  ProposalsRestoreSupersededResult,
  ProposalSubmitParams,
  ProposalSubmitResult,
  ProseSimplifyParams,
  ProseSimplifyResult,
  ScopeSelector,
  SearchAskCitedParams,
  SearchAskCitedResult,
  StorageConfigureParams,
  StorageConfigureResult,
  StorageGetStatusParams,
  StorageGetStatusResult,
  StorageMoveLocationParams,
  StorageMoveLocationResult,
  StorageSyncNowParams,
  StorageSyncNowResult,
  SweeperScheduleState,
  TelemetryCatchUpParams,
  TelemetryCatchUpResult,
  UpdateApplyParams,
  UpdateApplyResult,
  UpdateCheckHostChannel,
  WikiNode,
  WikiWebScopeMode,
  WikiWizAiModelOption,
  WikiWizAiModelSelection,
  WikiWizAiSettings,
  WikiWizCollectionSummary,
  WikiWizRpcErrorCode,
  WikiWizRpcErrorPayload,
  WikiWizRpcMethod,
  WikiWizRpcMethodMap,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WikiWizSiloSummary,
  WikiWizTranslateFn,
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
  WorkspaceSummary,
  WorkspaceUnregisterParams,
  WorkspaceUnregisterResult,
} from "@wikiwiz/runtime/contracts";

export * from "@wikiwiz/runtime/contracts";

// ============================================================================
// Responsive Viewport & Layout Breakpoints (`D013`, `WOS-86` / `WOS-88` / `WOS-91`)
// ============================================================================

/**
 * Container/viewport width ceiling (`<= 720px`) below which `WikiWebShell` enters compact
 * drawer/stacked navigation mode so `320px`–`380px` Code-OSS Activity Bar sidebars and split
 * editor panes never clip horizontally.
 */
export const WIKIWIZ_COMPACT_VIEWPORT_MAX_PX = 720 as const;
export const WIKIWIZ_SIDEBAR_MIN_VIEWPORT_PX = 320 as const;
export const WIKIWIZ_DESKTOP_DEFAULT_VIEWPORT = {
  width: 1440,
  height: 900,
} as const;

export function isCompactWikiWebViewport(widthPx: number | undefined | null): boolean {
  return (
    typeof widthPx === "number" &&
    Number.isFinite(widthPx) &&
    widthPx > 0 &&
    widthPx <= WIKIWIZ_COMPACT_VIEWPORT_MAX_PX
  );
}

// ============================================================================
// Dual-Transport RPC Contracts (`fetch` & `postMessage` — `D013`)
// ============================================================================

export const DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT = "api/wikiwiz/rpc" as const;
export const DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS = 30_000 as const;

export interface WikiWizRpcCallOptions {
  readonly signal?: AbortSignal;
}

export class WikiWizRpcClientError extends Error {
  readonly code: WikiWizRpcErrorCode;
  readonly status: number;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(payload: WikiWizRpcErrorPayload, status = 400) {
    super(payload.message);
    this.name = "WikiWizRpcClientError";
    this.code = payload.code;
    this.status = status;
    this.details = payload.details;
  }
}

/**
 * Transport-agnostic envelope sender backing `createWikiWizRpcClient({ transport })`.
 */
export interface WikiWizRpcTransport {
  send<M extends WikiWizRpcMethod>(
    request: WikiWizRpcRequest<M>,
    options?: WikiWizRpcCallOptions,
  ): Promise<WikiWizRpcResponse<M>>;
  dispose?(): void;
}

/**
 * Bidirectional `postMessage` bridge implemented by Code-OSS Webviews (`acquireVsCodeApi()`)
 * and MCP Apps inline frames (`window.parent.postMessage`).
 */
export interface WikiWizPostMessageBridge<TOut = unknown, TIn = unknown> {
  postMessage(message: TOut): void;
  subscribe(listener: (message: TIn) => void): () => void;
}

export interface CreateFetchRpcClientOptions {
  /** Must stay document-relative (no leading `/`) per `landmine-dsh-electron-ipc-vs-webserver-routes`. */
  readonly endpoint?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface CreatePostMessageRpcClientOptions {
  /** Per-request timeout in ms before rejecting with `WikiWizRpcClientError("INTERNAL_ERROR")` (default `30_000`). */
  readonly timeoutMs?: number;
  /** Outbound envelope discriminator (defaults to `"ww:rpc-request"`). */
  readonly requestType?: string;
  /** Inbound envelope discriminator (defaults to `"ww:rpc-response"`). */
  readonly responseType?: string;
}

export interface WikiWizRpcClient {
  call<M extends WikiWizRpcMethod>(
    method: M,
    params: WikiWizRpcMethodMap[M]["params"],
    options?: WikiWizRpcCallOptions,
  ): Promise<WikiWizRpcMethodMap[M]["result"]>;

  workspaceStatus(
    params?: WorkspaceStatusParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceStatusResult>;

  /**
   * Isolated-index `wiki/`-only Git sync (`D015`). Commits nothing until a human presses the calm
   * **Commit `wiki/` changes** button; the runtime keeps code edits dirty and never force-pushes.
   */
  commitWiki?(
    params?: WorkspaceCommitWikiParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceCommitWikiResult>;

  listNodes(
    params?: NodesListParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<NodesListResult>;

  getNode(
    params: NodeGetParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<NodeGetResult>;

  saveAtlasNode(
    params: AtlasSaveNodeParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AtlasSaveNodeResult>;

  listProposals(
    params?: ProposalsListParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ProposalsListResult>;

  /** Lightweight local staging revision probe for live Inbox auto-refresh (`D005`, `D019`, Sprint 17). */
  getProposalsRevision?(
    params?: ProposalsGetRevisionParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ProposalsGetRevisionResult>;

  submitProposal(
    params: ProposalSubmitParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ProposalSubmitResult>;

  reviewProposal(
    params: ProposalReviewParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ProposalReviewResult>;

  getGraphImpact(
    params?: GraphImpactParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<GraphImpactResult>;

  compileContext(
    params: ContextCompileRpcParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ContextCompileRpcResult>;

  catchUp?(
    params?: TelemetryCatchUpParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<TelemetryCatchUpResult>;

  runHarvesterNow?(
    params?: MetabolismRunNowParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<MetabolismRunNowResult>;

  askCited?(
    params: SearchAskCitedParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<SearchAskCitedResult>;

  simplifyProse?(
    params: ProseSimplifyParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ProseSimplifyResult>;

  bootstrapHome?(
    params?: HomeBootstrapParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<HomeBootstrapResult>;

  getAiSettings?(
    params?: AiSettingsGetParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiSettingsGetResult>;

  updateAiSettings?(
    params: AiSettingsUpdateParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiSettingsUpdateResult>;

  previewOnboarding?(
    params?: OnboardingPreviewParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<OnboardingPreviewResult>;

  runOnboarding?(
    params?: OnboardingRunParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<OnboardingRunResult>;

  configureWorkspaceBoundary?(
    params: WorkspaceConfigureBoundaryParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceConfigureBoundaryResult>;

  /** Zero-YAML companion short-term planner settings (`D016`, `WOS-111` / `WOS-116`). */
  configurePlanning?(
    params: WorkspaceConfigurePlanningParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceConfigurePlanningResult>;

  /** Host-neutral non-DSH project registration (`D016`, `WOS-115` / `WOS-116`). */
  registerWorkspace?(
    params: WorkspaceRegisterParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceRegisterResult>;

  /** Privacy-respecting passive release update check (`D014` §1a, `D016`, `WOS-112` / `WOS-117`). */
  checkUpdate?(
    params?: AppCheckUpdateParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AppCheckUpdateResult>;

  /** User-initiated 1-click self-update (`D016`, `WOS-200` / `WOS-209` / `WOS-210`). */
  applyUpdate?(
    params?: UpdateApplyParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<UpdateApplyResult>;

  /** Opt-out persistence for automatic update checks (`D014` §1a, `D016`, `WOS-112` / `WOS-116`). */
  updateAppSettings?(
    params: AppUpdateSettingsParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AppUpdateSettingsResult>;

  /** Local-only host OS clipboard copy fallback (`WOS-212`). */
  copyText?(
    params: AppCopyTextParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AppCopyTextResult>;

  // --- Sprint 15 optional typed wrappers (`D018`–`D024`, `WOS-132`) ---

  getStorageStatus?(
    params?: StorageGetStatusParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<StorageGetStatusResult>;

  configureStorage?(
    params: StorageConfigureParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<StorageConfigureResult>;

  moveStorageLocation?(
    params: StorageMoveLocationParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<StorageMoveLocationResult>;

  syncStorageNow?(
    params?: StorageSyncNowParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<StorageSyncNowResult>;

  listRecentChanges?(
    params?: ChangesListRecentParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ChangesListRecentResult>;

  undoChange?(
    params: ChangesUndoParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ChangesUndoResult>;

  /** 1-click Whole-Sweep Undo reversing all active receipts for one `sweepRunId` (`WOS-206` / `WOS-210`). */
  undoSweep?(
    params: ChangesUndoSweepParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ChangesUndoSweepResult>;

  askNextTime?(
    params: ChangesAskNextTimeParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ChangesAskNextTimeResult>;

  getApprovalSettings?(
    params?: ApprovalsGetSettingsParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ApprovalsGetSettingsResult>;

  updateApprovalSettings?(
    params: ApprovalsUpdateSettingsParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ApprovalsUpdateSettingsResult>;

  setConnectionEdge?(
    params: WorkspaceSetConnectionEdgeParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceSetConnectionEdgeResult>;

  renameWorkspace?(
    params: WorkspaceRenameParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceRenameResult>;

  unregisterWorkspace?(
    params: WorkspaceUnregisterParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceUnregisterResult>;

  discoverOpenFolders?(
    params?: WorkspaceDiscoverOpenFoldersParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspaceDiscoverOpenFoldersResult>;

  pickFolder?(
    params?: WorkspacePickFolderParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<WorkspacePickFolderResult>;

  initializeOnboarding?(
    params: OnboardingInitializeParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<OnboardingInitializeResult>;

  /** Write-only API key save (`D023` §3, never returns plaintext secret). */
  saveApiKey?(
    params: AiSaveApiKeyParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiSaveApiKeyResult>;

  deleteApiKey?(
    params?: AiDeleteApiKeyParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiDeleteApiKeyResult>;

  getGlobalAiSettings?(
    params?: AiGetGlobalSettingsParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiGetGlobalSettingsResult>;

  updateGlobalAiSettings?(
    params: AiUpdateGlobalSettingsParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiUpdateGlobalSettingsResult>;

  testAiConnection?(
    params?: AiTestConnectionParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiTestConnectionResult>;

  listHostModels?(
    params?: AiListHostModelsParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiListHostModelsResult>;

  handoffAiAction?(
    params: AiHandoffActionParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<AiHandoffActionResult>;

  draftCombinedProposals?(
    params: ProposalsDraftCombinedParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ProposalsDraftCombinedResult>;

  restoreSupersededProposals?(
    params: ProposalsRestoreSupersededParams,
    options?: WikiWizRpcCallOptions,
  ): Promise<ProposalsRestoreSupersededResult>;
}

/**
 * Scope-grouped Unified Settings modal/sheet sections (`D024` §1, `WOS-132` / `WOS-139`).
 */
export const WIKIWIZ_SETTINGS_PROJECT_TAB_IDS = [
  "connections",
  "storage",
  "approvals",
  "planner",
] as const;

export const WIKIWIZ_SETTINGS_GLOBAL_TAB_IDS = [
  "background-ai",
  "updates",
] as const;

export const WIKIWIZ_SETTINGS_TAB_IDS = [
  ...WIKIWIZ_SETTINGS_PROJECT_TAB_IDS,
  ...WIKIWIZ_SETTINGS_GLOBAL_TAB_IDS,
] as const;

export type WikiWizSettingsTabId = (typeof WIKIWIZ_SETTINGS_TAB_IDS)[number];

// ============================================================================
// Two-Mode Canvas, Spine & Host-Adapter Shell Contracts (`D005`, `D010`, `D013`)
// ============================================================================

export const WIKIWIZ_CANVAS_MODES = ["read", "flow"] as const;
export type WikiWizCanvasMode = (typeof WIKIWIZ_CANVAS_MODES)[number];

export function isWikiWizCanvasMode(value: string): value is WikiWizCanvasMode {
  return (WIKIWIZ_CANVAS_MODES as readonly string[]).includes(value);
}

export const WIKIWIZ_SPINE_WIDTH_BOUNDS = {
  min: 220,
  max: 420,
  default: 268,
} as const;

export function clampSpineWidthPx(widthPx: number | undefined | null): number {
  if (typeof widthPx !== "number" || !Number.isFinite(widthPx)) {
    return WIKIWIZ_SPINE_WIDTH_BOUNDS.default;
  }
  return Math.min(
    WIKIWIZ_SPINE_WIDTH_BOUNDS.max,
    Math.max(WIKIWIZ_SPINE_WIDTH_BOUNDS.min, Math.round(widthPx)),
  );
}

export const PRIMER_SPINE_TARGET = { kind: "primer" } as const;
export const HOME_SPINE_TARGET = PRIMER_SPINE_TARGET;

export const DEFAULT_EXPANDED_CHAPTER_IDS: readonly string[] = [] as const;
export const DEFAULT_EXPANDED_TOPIC_IDS: readonly string[] = [] as const;
export const SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS: readonly string[] = ["why-we-build"] as const;

export const INBOX_NAV_LABEL_EN = "Inbox" as const;
export const INBOX_NAV_LABEL_ZH = "收件箱" as const;
export const SWEEPER_ROUTINE_LABEL_EN = "Sweeper" as const;
export const SWEEPER_ROUTINE_LABEL_ZH = "清扫器" as const;
export const SWEEPER_UNSCHEDULED_LABEL_EN = "Manual" as const;
export const SWEEPER_UNSCHEDULED_LABEL_ZH = "手动" as const;

export function formatScopedSpineTopicKey(chapterId: string, topicId: string): string {
  const cleanChapter = chapterId.trim();
  const cleanTopic = topicId.trim();
  if (cleanChapter.length === 0) {
    return cleanTopic;
  }
  if (cleanTopic.length === 0) {
    return cleanChapter;
  }
  if (cleanTopic.startsWith(`${cleanChapter}/`)) {
    return cleanTopic;
  }
  return `${cleanChapter}/${cleanTopic}`;
}

export function shouldFlattenSingleSpineTopic(topicCount: number): boolean {
  return typeof topicCount === "number" && Number.isFinite(topicCount) && topicCount <= 1;
}

export function normalizeExpandedIds(ids: readonly string[] | undefined | null): readonly string[] {
  if (!Array.isArray(ids) || ids.length === 0) {
    return DEFAULT_EXPANDED_CHAPTER_IDS;
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== "string") {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }
  return normalized;
}

export function toggleExpandedId(
  currentIds: readonly string[] | undefined | null,
  targetId: string,
): readonly string[] {
  const trimmed = targetId.trim();
  const normalized = normalizeExpandedIds(currentIds);
  if (trimmed.length === 0) {
    return normalized;
  }
  if (normalized.includes(trimmed)) {
    return normalized.filter((id) => id !== trimmed);
  }
  return [...normalized, trimmed];
}

export type WikiWizSpineTarget =
  | { readonly kind: "primer" }
  | { readonly kind: "catchup" }
  | { readonly kind: "doc"; readonly nodeId: string };

export function isWikiWizSpineTarget(value: unknown): value is WikiWizSpineTarget {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as { readonly kind?: unknown; readonly nodeId?: unknown };
  if (candidate.kind === "primer" || candidate.kind === "catchup") {
    return true;
  }
  return (
    candidate.kind === "doc" &&
    typeof candidate.nodeId === "string" &&
    candidate.nodeId.trim().length > 0
  );
}

export type WikiWebColorScheme = "dark" | "light" | "high-contrast";
export type WikiWebHostSurfaceKind = "full-page" | "sidebar" | "editor-panel" | "standalone";

/**
 * Optional host environment hooks passed to `WikiWebShell` (`D013`).
 *
 * All hooks are optional: when omitted, `@wikiwiz/ui` falls back cleanly to local state,
 * `navigator.language` (`enMessages` / `zhMessages`), and container/window resize measurement.
 */
export interface WikiWebShellHostAdapter {
  /** Presentation surface hint (`"sidebar"` in Activity Bar, `"editor-panel"` in tab, `"full-page"` in DSH). */
  readonly surface?: WikiWebHostSurfaceKind;
  /** Initial or controlled active locale code (`"en"`, `"zh-CN"`, etc.). */
  readonly locale?: string;
  /** Optional reactive subscription notified when the host switches locale. */
  readonly subscribeLocale?: (listener: (nextLocale: string) => void) => () => void;
  /** Optional host translation function override. */
  readonly translate?: WikiWizTranslateFn;
  /** Optional host color scheme (`"dark" | "light" | "high-contrast"`). */
  readonly colorScheme?: WikiWebColorScheme;
  /** Optional external `http(s)://` link handler (e.g. forwarding `ww:open-external` to `vscode.env.openExternal`). */
  readonly openExternalUrl?: (url: string) => void | Promise<void>;
  /** Optional 1-click "Expand in Editor Tab" callback surfaced in compact Activity Bar sidebars (`WOS-91`). */
  readonly onExpandToFullPanel?: (focusTarget?: WikiWizSpineTarget) => void;
  /** Optional host window-chrome clearance in pixels (e.g. macOS traffic lights in Electron). */
  readonly frameClearancePx?: {
    readonly top?: number;
    readonly leading?: number;
  };
  /** Optional host viewport width observable override. */
  readonly getViewportWidthPx?: () => number | undefined;
  readonly subscribeLayout?: (listener: () => void) => () => void;
  /** Optional storage key prefix for `sessionStorage` state persistence. */
  readonly storageKeyPrefix?: string;
  /** Optional update-check host channel (`"dsh" | "vscode" | "antigravity" | "cli"`) for host-aware upgrade guidance (`D016`). */
  readonly updateChannel?: UpdateCheckHostChannel;
  /** Optional host capability override for coding-agent handoff (`D020`, `WOS-156` / `WOS-159`). */
  readonly supportsCodingAgentHandoff?: boolean;
  /** Optional Plane A coding-agent handoff delivery mode (`D023` §1, `WOS-182`). */
  readonly codingAgentHandoffMode?: "direct-chat" | "clipboard-prompt";
  /** Optional host push subscription fired when `.wikiwiz/staging.sqlite` changes (VS Code / DSH file watcher, Sprint 17). */
  readonly subscribeInboxChanges?: (listener: () => void) => () => void;
  /** Optional host-native or host-RPC clipboard writer (`WOS-212`). Returns `true` only when copied. */
  readonly copyText?: (text: string) => Promise<boolean> | boolean;
  /** When `true`, try `copyText` ahead of browser Clipboard APIs (e.g. VS Code `vscode.env.clipboard`). */
  readonly preferHostCopyFirst?: boolean;
  /** Optional host 1-click window reload hook after extension upgrade (e.g. VS Code `workbench.action.reloadWindow`, `WOS-200`). */
  readonly reloadHostWindow?: () => void | Promise<void>;
  /** Optional host Extensions view launcher for manual/sideloaded VS Code upgrades (`WOS-200`). */
  readonly openExtensionsView?: () => void | Promise<void>;
  /** Optional host visibility-change subscription for retained webviews (`retainContextWhenHidden: true`, `WOS-200`). */
  readonly subscribeVisibilityChanged?: (listener: (visible: boolean) => void) => () => void;
}

/**
 * Options accepted by `mountStandaloneWikiWeb(container, options)` (`D013`, `WOS-88` / `WOS-91`).
 */
export interface StandaloneMountOptions {
  readonly rpc: WikiWizRpcClient;
  readonly host?: WikiWebShellHostAdapter;
  readonly initialWorkspacePath?: string;
  readonly initialTarget?: WikiWizSpineTarget;
  readonly initialCanvasMode?: WikiWizCanvasMode;
}

/**
 * Imperative lifecycle handle returned by `mountStandaloneWikiWeb(container, options)` (`D013`).
 */
export interface StandaloneMountHandle {
  update(nextOptions: Partial<StandaloneMountOptions>): void;
  focusTarget(target: WikiWizSpineTarget, canvasMode?: WikiWizCanvasMode): void;
  setColorScheme(colorScheme: WikiWebColorScheme): void;
  unmount(): void;
}

// ============================================================================
// View, Diff, WYSIWYG & Shell Navigation Contracts
// ============================================================================

export interface WikiWizDraftSeed {
  readonly scopes: readonly ScopeSelector[];
  readonly suggestedType?: NodeType;
  readonly suggestedTitle?: string;
  readonly sourceClusterKey?: string;
  readonly targetNodeId?: string;
  readonly suggestedRationale?: string;
  readonly staleProposalId?: string;
}

export const PROPOSAL_COMPARISON_MODES = ["rendered", "before-after"] as const;
export type ProposalComparisonMode = (typeof PROPOSAL_COMPARISON_MODES)[number];

export function isProposalComparisonMode(value: unknown): value is ProposalComparisonMode {
  return (
    typeof value === "string" &&
    (PROPOSAL_COMPARISON_MODES as readonly string[]).includes(value)
  );
}

export const MAX_INLINE_WORD_DIFF_RATIO = 0.18 as const;
export const MAX_INLINE_WORD_DIFF_CHANGED_WORDS = 4 as const;

export function shouldRenderInlineWordDiff(input: {
  readonly changedWordCount: number;
  readonly totalWordCount: number;
}): boolean {
  if (
    !Number.isFinite(input.changedWordCount) ||
    !Number.isFinite(input.totalWordCount) ||
    input.changedWordCount <= 0 ||
    input.totalWordCount <= 0
  ) {
    return false;
  }
  if (input.changedWordCount > MAX_INLINE_WORD_DIFF_CHANGED_WORDS) {
    return false;
  }
  return input.changedWordCount / input.totalWordCount <= MAX_INLINE_WORD_DIFF_RATIO;
}

export interface StaleProposalRebaseHandoff {
  readonly proposalId: string;
  readonly targetNodeId: string;
  readonly plainSummary: string;
  readonly rationale: string;
  readonly proposedMarkdown: string;
}

export const WIKIWEB_PRIMARY_VIEW_IDS = ["overview", "atlas", "inbox", "lineage"] as const;
export type WikiWebPrimaryViewId = (typeof WIKIWEB_PRIMARY_VIEW_IDS)[number];

export const WIKIWEB_VIEW_IDS = ["overview", "atlas", "inbox", "lineage", "lens"] as const;
export type WikiWebViewId = (typeof WIKIWEB_VIEW_IDS)[number];

export function isWikiWebViewId(value: string): value is WikiWebViewId {
  return (WIKIWEB_VIEW_IDS as readonly string[]).includes(value);
}

export function isWikiWebPrimaryViewId(value: string): value is WikiWebPrimaryViewId {
  return (WIKIWEB_PRIMARY_VIEW_IDS as readonly string[]).includes(value);
}

export type NodeTitleIndex = ReadonlyMap<string, NodeCatalogItem>;

export interface WikiWebActiveScope {
  readonly mode: WikiWebScopeMode;
  readonly workspacePath?: string;
  readonly activeSiloId?: string;
  readonly workspaceSummary: WorkspaceSummary | null;
  readonly silos?: readonly WikiWizSiloSummary[];
  readonly collections?: readonly WikiWizCollectionSummary[];
}

export type CmdkPaletteMode = "search" | "ask";

export interface WikiWebNavigationActions {
  openPrimer?(): void;
  openOverview?(): void;
  openCatchUp?(): void;
  openAtlas(nodeId?: string | null): void;
  openInbox(proposalId?: string | null): void;
  openInlineReview?(targetNodeId: string, proposalId?: string | null): void;
  openDraftFromScopes?(seed: WikiWizDraftSeed): void;
  openRebaseFromStaleProposal?(handoff: StaleProposalRebaseHandoff): void;
  openLineage(focalNodeId?: string | null): void;
  switchCanvasMode?(mode: WikiWizCanvasMode): void;
  openCmdk?(initialQuery?: string, initialMode?: CmdkPaletteMode): void;
  openLens(scopes?: readonly ScopeSelector[]): void;
  refreshWorkspaceStatus(): Promise<void>;
}

export interface WikiWebViewCommonProps {
  readonly rpc: WikiWizRpcClient;
  readonly scope: WikiWebActiveScope;
  readonly locale: string;
  readonly t: WikiWizTranslateFn;
  readonly navigation: WikiWebNavigationActions;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
}

export const WYSIWYG_INLINE_SPAN_KINDS = [
  "text",
  "bold",
  "italic",
  "code",
  "link",
  "wikilink",
] as const;

export type WysiwygInlineSpanKind = (typeof WYSIWYG_INLINE_SPAN_KINDS)[number];

export type WysiwygInlineSpan =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "bold"; readonly children: readonly WysiwygInlineSpan[] }
  | { readonly kind: "italic"; readonly children: readonly WysiwygInlineSpan[] }
  | { readonly kind: "code"; readonly code: string }
  | {
      readonly kind: "link";
      readonly href: string;
      readonly children: readonly WysiwygInlineSpan[];
      readonly title?: string;
    }
  | {
      readonly kind: "wikilink";
      readonly targetNodeId: string;
      readonly displayLabel?: string;
      readonly codeWrapped?: boolean;
    };

export const WYSIWYG_BLOCK_KINDS = [
  "heading",
  "paragraph",
  "bullet-list",
  "ordered-list",
  "code-block",
  "blockquote",
  "table",
  "callout",
  "thematic-break",
] as const;

export type WysiwygBlockKind = (typeof WYSIWYG_BLOCK_KINDS)[number];

export function isWysiwygBlockKind(value: string): value is WysiwygBlockKind {
  return (WYSIWYG_BLOCK_KINDS as readonly string[]).includes(value);
}

export type WysiwygTableAlignment = "left" | "center" | "right" | "none";
export type WysiwygCalloutTone = "note" | "tip" | "important" | "warning" | "caution";

export interface WysiwygListItem {
  readonly id: string;
  readonly children: readonly WysiwygInlineSpan[];
  readonly subBlocks?: readonly WysiwygBlock[];
  readonly checked?: boolean;
}

export interface WysiwygHeadingBlock {
  readonly id: string;
  readonly kind: "heading";
  readonly level: 1 | 2 | 3 | 4 | 5 | 6;
  readonly children: readonly WysiwygInlineSpan[];
}

export interface WysiwygParagraphBlock {
  readonly id: string;
  readonly kind: "paragraph";
  readonly children: readonly WysiwygInlineSpan[];
}

export interface WysiwygBulletListBlock {
  readonly id: string;
  readonly kind: "bullet-list";
  readonly marker?: "-" | "*" | "+";
  readonly items: readonly WysiwygListItem[];
}

export interface WysiwygOrderedListBlock {
  readonly id: string;
  readonly kind: "ordered-list";
  readonly start?: number;
  readonly delimiter?: "." | ")";
  readonly items: readonly WysiwygListItem[];
}

export interface WysiwygCodeBlock {
  readonly id: string;
  readonly kind: "code-block";
  readonly language: string;
  readonly code: string;
  readonly fence?: "```" | "~~~";
}

export interface WysiwygBlockquoteBlock {
  readonly id: string;
  readonly kind: "blockquote";
  readonly lines: readonly (readonly WysiwygInlineSpan[])[];
}

export interface WysiwygTableBlock {
  readonly id: string;
  readonly kind: "table";
  readonly alignments: readonly WysiwygTableAlignment[];
  readonly headers: readonly (readonly WysiwygInlineSpan[])[];
  readonly rows: readonly (readonly (readonly WysiwygInlineSpan[])[])[];
}

export interface WysiwygCalloutBlock {
  readonly id: string;
  readonly kind: "callout";
  readonly tone: WysiwygCalloutTone;
  readonly title?: readonly WysiwygInlineSpan[];
  readonly lines: readonly (readonly WysiwygInlineSpan[])[];
}

export interface WysiwygThematicBreakBlock {
  readonly id: string;
  readonly kind: "thematic-break";
}

export type WysiwygBlock =
  | WysiwygHeadingBlock
  | WysiwygParagraphBlock
  | WysiwygBulletListBlock
  | WysiwygOrderedListBlock
  | WysiwygCodeBlock
  | WysiwygBlockquoteBlock
  | WysiwygTableBlock
  | WysiwygCalloutBlock
  | WysiwygThematicBreakBlock;

export interface WysiwygDocumentProperties {
  readonly id: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly topic?: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly scopes: readonly ScopeSelector[];
  readonly owners: readonly string[];
  readonly needsReview?: boolean;
}

export interface WysiwygPreservedFrontmatter {
  readonly rawFrontmatterYaml: string | null;
  readonly invariants: NodeInvariants;
  readonly links: NodeLinks;
  readonly extraYamlLines?: readonly string[];
}

export interface WysiwygDocumentModel {
  readonly properties: WysiwygDocumentProperties;
  readonly preservedFrontmatter: WysiwygPreservedFrontmatter;
  readonly blocks: readonly WysiwygBlock[];
  readonly hasLeadingH1: boolean;
}

export type WysiwygEditorViewMode = "visual" | "source";

export interface WysiwygBodyEditorProps {
  readonly blocks?: readonly WysiwygBlock[];
  readonly onChangeBlocks?: (nextBlocks: readonly WysiwygBlock[]) => void;
  readonly markdown?: string;
  readonly onChangeMarkdown?: (nextMarkdown: string) => void;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly focusPassage?: string | null;
  readonly readOnly?: boolean;
  readonly placeholder?: string;
  readonly t?: WikiWizTranslateFn;
}

export interface WysiwygDraftMarkdownEditorSlotProps {
  readonly markdown: string;
  readonly onChangeMarkdown: (nextMarkdown: string) => void;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly readOnly?: boolean;
  readonly t?: WikiWizTranslateFn;
}

export interface WysiwygEditorProps {
  readonly rawMarkdown: string;
  readonly onChangeRawMarkdown: (nextRawMarkdown: string) => void;
  readonly isNewNode?: boolean;
  readonly onChangeProperties?: (properties: WysiwygDocumentProperties) => void;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly focusPassage?: string | null;
  readonly defaultViewMode?: WysiwygEditorViewMode;
  readonly readOnly?: boolean;
  readonly t?: WikiWizTranslateFn;
}

export const PRIMER_SECTION_IDS = [
  "what-this-project-is",
  "key-architectural-choices",
  "reading-paths-by-goal",
  "live-status",
] as const;

export type PrimerSectionId = (typeof PRIMER_SECTION_IDS)[number];

export const PRIMER_READING_PATH_IDS = [
  "new-to-the-project",
  "codebase-and-guardrails",
  "how-learning-loops-work",
] as const;

export type PrimerReadingPathId = (typeof PRIMER_READING_PATH_IDS)[number];

export interface PrimerReadingPathCard {
  readonly id: PrimerReadingPathId;
  readonly title: string;
  readonly description: string;
  readonly nodeIds: readonly string[];
}

export interface PrimerViewProps extends WikiWebViewCommonProps {
  readonly catalogLoading?: boolean;
  readonly catchUpData?: TelemetryCatchUpResult | null;
  readonly unreadCatchUpCount?: number;
  readonly onSelectDocument: (nodeId: string) => void;
  readonly onOpenCatchUp: () => void;
  readonly onOpenSearch?: (initialQuery?: string, initialMode?: CmdkPaletteMode) => void;
  readonly onSwitchCanvasMode?: (mode: WikiWizCanvasMode) => void;
}

export interface HomeViewProps extends WikiWebViewCommonProps {
  readonly catalogLoading?: boolean;
  readonly catchUpData?: TelemetryCatchUpResult | null;
  readonly unreadCatchUpCount?: number;
  readonly externalRefreshNonce?: number;
  readonly onEditHomeNode?: (homeNode: WikiNode) => void;
  readonly renderInlineProposals?: (
    homeNode: WikiNode,
    sectionAnchorId?: string | null,
  ) => ReactNode;
  readonly onBootstrapDraftReady?: (result: HomeBootstrapResult) => void;
  readonly workspaceInitialized?: boolean;
  readonly onOnboardingCompleted?: (result: OnboardingRunResult) => void | Promise<void>;
  readonly onOpenCatchUp: () => void;
  readonly onSelectDocument: (nodeId: string) => void;
}

export interface InlineProposalMutationEvent {
  readonly proposalId: string;
  readonly targetNodeId: string;
  readonly action: "accept" | "edit-and-ratify" | "reject" | "undo";
}

export interface InlineProposalSlotProps {
  readonly rpc: WikiWizRpcClient;
  readonly scope: WikiWebActiveScope;
  readonly targetNodeId: string;
  readonly currentNode?: WikiNode | null;
  readonly initialProposals?: readonly InboxProposalItem[];
  readonly focusedProposalId?: string | null;
  readonly sectionAnchorId?: string | null;
  readonly renderDraftEditor?: (props: WysiwygDraftMarkdownEditorSlotProps) => ReactNode;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly locale?: string;
  readonly t?: WikiWizTranslateFn;
  readonly navigation?: WikiWebNavigationActions;
  readonly onProposalMutated?: (event: InlineProposalMutationEvent) => void | Promise<void>;
  readonly onEditAgainstCurrentDoc?: (handoff: StaleProposalRebaseHandoff) => void;
  readonly onSelectNode?: (nodeId: string) => void;
}

export interface CmdkPaletteProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onOpen?: (initialQuery?: string, initialMode?: CmdkPaletteMode) => void;
  readonly rpc: WikiWizRpcClient;
  readonly scope: WikiWebActiveScope;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly locale?: string;
  readonly t?: WikiWizTranslateFn;
  readonly initialQuery?: string;
  readonly initialMode?: CmdkPaletteMode;
  readonly onSelectDocument: (nodeId: string) => void;
  readonly onSelectPrimer?: () => void;
  readonly onSwitchCanvasMode?: (mode: WikiWizCanvasMode) => void;
  readonly onCreateScratchNote?: (seed?: WikiWizDraftSeed) => void;
  readonly onRunHarvesterNow?: () => void | Promise<void>;
  readonly onOpenAgentView?: (scopes?: readonly ScopeSelector[]) => void;
}

export interface WikiWizSpineProps {
  readonly rpc: WikiWizRpcClient;
  readonly scope: WikiWebActiveScope;
  readonly activeTarget: WikiWizSpineTarget;
  readonly onSelectTarget: (target: WikiWizSpineTarget) => void;
  readonly onOpenCmdk: (initialQuery?: string, initialMode?: CmdkPaletteMode) => void;
  readonly onDraftFromBlindSpot?: (seed: WikiWizDraftSeed) => void;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catchUpData?: TelemetryCatchUpResult | null;
  readonly unreadAttentionCount?: number;
  readonly onHarvesterCompleted?: (result: MetabolismRunNowResult) => void | Promise<void>;
  readonly spineWidthPx?: number;
  readonly onSpineWidthChange?: (nextWidthPx: number) => void;
  readonly expandedChapterIds?: readonly string[];
  readonly onToggleChapterId?: (chapterId: string) => void;
  readonly onExpandedChapterIdsChange?: (nextExpandedChapterIds: readonly string[]) => void;
  readonly expandedTopicIds?: readonly string[];
  readonly onExpandedTopicIdsChange?: (nextExpandedTopicIds: readonly string[]) => void;
  readonly collapsedTopicIds?: readonly string[];
  readonly onToggleTopicId?: (topicId: string) => void;
  readonly onCollapsedTopicIdsChange?: (nextCollapsedTopicIds: readonly string[]) => void;
  readonly aiSettings?: WikiWizAiSettings | null;
  readonly onAiSettingsUpdated?: (nextSettings: WikiWizAiSettings) => void | Promise<void>;
  readonly locale?: string;
  readonly t?: WikiWizTranslateFn;
}

export interface WikiWizCatchUpViewProps extends WikiWebViewCommonProps {
  readonly catchUpData?: TelemetryCatchUpResult | null;
  readonly catalogLoading?: boolean;
  readonly readAtIso?: string | null;
  readonly onMarkAllRead?: (readAtIso: string) => void;
  readonly onDraftFromBlindSpot?: (seed: WikiWizDraftSeed) => void;
  readonly onReviewProposalInline?: (targetNodeId: string, proposalId: string) => void;
  readonly onProposalDismissed?: (proposalId: string, targetNodeId: string) => void | Promise<void>;
}

export interface WikiWebOverviewViewProps extends WikiWebViewCommonProps {
  readonly catalogLoading?: boolean;
}

export interface WikiWebAtlasViewProps extends WikiWebViewCommonProps {
  readonly selectedNodeId: string | null;
  readonly onSelectNode: (nodeId: string | null) => void;
  readonly renderInlineProposals?: (node: WikiNode, sectionAnchorId?: string | null) => ReactNode;
  readonly renderDraftEditor?: (props: WysiwygDraftMarkdownEditorSlotProps) => ReactNode;
  readonly hideCatalogPane?: boolean;
  readonly draftSeed?: WikiWizDraftSeed | null;
  readonly onDraftSeedConsumed?: () => void;
}

export interface WikiWebInboxViewProps extends WikiWebViewCommonProps {
  readonly selectedProposalId: string | null;
  readonly onSelectProposal: (proposalId: string | null) => void;
  readonly onPendingCountChange?: (pendingCount: number) => void;
}

export interface WikiWebLineageViewProps extends WikiWebViewCommonProps {
  readonly focalNodeId: string | null;
  readonly onSelectFocalNode: (nodeId: string | null) => void;
}

export interface WikiWebLensViewProps extends WikiWebViewCommonProps {
  readonly initialScopes: readonly ScopeSelector[];
  readonly onScopesChange?: (scopes: readonly ScopeSelector[]) => void;
}

export interface WikiWebPersistedShellState {
  readonly activeView: WikiWebViewId;
  readonly scopeMode: WikiWebScopeMode;
  readonly workspacePath?: string;
  readonly selectedNodeId: string | null;
  readonly selectedProposalId: string | null;
  readonly focalNodeId: string | null;
  readonly lensScopes: readonly ScopeSelector[];
  readonly agentInspectorOpen?: boolean;
  readonly canvasMode?: WikiWizCanvasMode;
  readonly spineTarget?: WikiWizSpineTarget;
  readonly catchUpReadAtIso?: string | null;
  readonly spineWidthPx?: number;
  readonly expandedChapterIds?: readonly string[];
  readonly expandedTopicIds?: readonly string[];
  readonly collapsedTopicIds?: readonly string[];
  readonly activeSiloId?: string;
}

export type { NodeDetail, NodeSummary };
