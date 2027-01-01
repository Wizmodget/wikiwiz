/**
 * Unified Scope-Grouped Settings Modal & Compact Full-Pane Sheet (`D024`, `D018`, `D019`, `D021`, `D023`, `WOS-139`).
 *
 * Consolidates all six v1.0.0 settings surfaces into one calm modal (`~760px` on desktop) or
 * full-pane sheet (`<= 720px` compact viewports) with zero native select elements:
 *
 * **This project (`<Active Project>`):**
 * 1. `connections`: Live Read access map SVG + reciprocal two-toggle matrix (`D021` + `D024` §2).
 * 2. `storage`: Explicit 2-mode storage cards, reversible Move storage location, Private backup, & Back up now (`D018`).
 * 3. `approvals`: Strict / Balanced / Hands-off presets, Always-Inbox floor, & collapsed 5-row customize disclosure (`D019`).
 * 4. `planner`: Slim v1.0.0 choice (`Separate task tracker` with CustomDropdown vs. `Knowledge base only`, `D016`/`D024`).
 *
 * **All projects:**
 * 5. `background-ai`: Global scope, 4-source CustomDropdown (`host-builtin` | `ollama` | `api-key` | `off`),
 *    write-only API key entry + OS vault readout, Ollama model detection/picker, Test connection, &
 *    global `Auto-review finished chats` toggle with full Sweeper corpus-audit copy (`D023`).
 * 6. `updates`: Auto-check toggle, version status, & Check now — with zero legacy `+ Add project` form (`D024`).
 *
 * Hook discipline (`hooks-after-early-returns-bypass-naive-vnode-harness`): every React hook is
 * declared unconditionally before any early `return`.
 */

import { type JSX, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AI_API_KEY_PROVIDERS,
  type AiApiKeyProvider,
  type AiGlobalSettings,
  type AppCheckUpdateResult,
  APPROVAL_CATEGORIES,
  APPROVAL_PRESETS,
  type ApprovalCategory,
  type ApprovalCategoryAction,
  type ApprovalPreset,
  type ApprovalsGetSettingsResult,
  BACKGROUND_AI_SOURCES,
  type BackgroundAiSource,
  type BackupScope,
  type CredentialStorageKind,
  type InRepoHistoryMode,
  isCompactWikiWebViewport,
  resolveEffectiveApprovalCategoryAction,
  type StorageGetStatusResult,
  type StorageMode,
  type SyncHealthState,
  type UpdateApplyResult,
  type UpdateCheckHostChannel,
  WIKIWIZ_SETTINGS_GLOBAL_TAB_IDS,
  WIKIWIZ_SETTINGS_PROJECT_TAB_IDS,
  WIKIWIZ_SETTINGS_TAB_IDS,
  type WikiWizRpcClient,
  type WikiWizSettingsTabId,
  type WikiWizTranslateFn,
  type WikiWizTranslateParams,
  type WorkspaceConfigurePlanningParams,
  type WorkspaceConfigurePlanningResult,
  type WorkspaceConnectionEdge,
  type WorkspacePlanningPreset,
  type WorkspaceSetConnectionEdgeParams,
  type WorkspaceSetConnectionEdgeResult,
  type WorkspaceSummary,
} from "../contracts.js";
import { copyTextToClipboard, type HostCopyTextFn } from "./clipboard.js";
import { CustomDropdown, type CustomDropdownGroup, type CustomDropdownOption } from "./custom-dropdown.js";
import { WIKIWIZ_UI_VERSION } from "./help-menu.js";
import type { UpdateLifecyclePhase } from "./update-banner.js";
import {
  applyPlanningPreset,
  boundaryText,
  buildWorkspacePlanningConfig,
  createPlanningDraft,
  type PlanningDraft,
} from "./workspace-boundary.js";

/** Canonical public homepage URL for quiet Settings footer attribution (`D017`). */
export const WIKIWIZ_HOMEPAGE_URL = "https://wizmodget.com/wikiwiz" as const;

export type LegacySettingsTabInput = WikiWizSettingsTabId | "sharing";

export function normalizeSettingsTabId(
  tab: LegacySettingsTabInput | undefined,
): WikiWizSettingsTabId {
  if (tab === "sharing" || tab === undefined) {
    return "connections";
  }
  if ((WIKIWIZ_SETTINGS_TAB_IDS as readonly string[]).includes(tab)) {
    return tab;
  }
  return "connections";
}

function interpolateParams(template: string, params?: WikiWizTranslateParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/gu, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

function detectZhLocale(t: WikiWizTranslateFn | undefined, locale: string | undefined): boolean {
  if (typeof locale === "string" && locale.toLowerCase().startsWith("zh")) {
    return true;
  }
  if (typeof t === "function") {
    const probe = t("settingsTabUpdates") || t("helpMenuTitle") || "";
    if (/[\u4e00-\u9fff]/u.test(probe)) {
      return true;
    }
  }
  return false;
}

function modalText(
  t: WikiWizTranslateFn | undefined,
  isZh: boolean,
  key: string,
  enFallback: string,
  zhFallback: string,
  params?: WikiWizTranslateParams,
): string {
  if (typeof t === "function") {
    const translated = t(key, params);
    if (typeof translated === "string" && translated.length > 0 && translated !== key) {
      return interpolateParams(translated, params);
    }
  }
  return interpolateParams(isZh ? zhFallback : enFallback, params);
}

function normalizePathKey(input: string): string {
  return input.trim().replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase();
}

function describeRpcError(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  return String(err);
}

function readRpcErrorCode(err: unknown): string {
  return typeof err === "object" && err !== null && "code" in err
    ? String((err as { code?: unknown }).code)
    : "";
}

function resolveInitialCompact(
  compactProp: boolean | undefined,
  viewportWidthPx: number | undefined,
): boolean {
  if (typeof compactProp === "boolean") {
    return compactProp;
  }
  if (typeof viewportWidthPx === "number") {
    return isCompactWikiWebViewport(viewportWidthPx);
  }
  const winWidth =
    typeof globalThis.window !== "undefined" ? globalThis.window.innerWidth : undefined;
  return isCompactWikiWebViewport(winWidth);
}

interface PeerConnectionRow {
  readonly workspaceId: string;
  readonly workspacePath?: string;
  readonly name: string;
  readonly activeReadsPeer: boolean;
  readonly peerReadsActive: boolean;
}

function buildInitialPeerConnections(
  workspace: WorkspaceSummary | null | undefined,
  workspaces: readonly WorkspaceSummary[] | undefined,
): readonly PeerConnectionRow[] {
  const selfId = workspace?.workspaceId ?? "";
  const selfPathKey = workspace?.workspacePath ? normalizePathKey(workspace.workspacePath) : "";
  const edgeById = new Map<string, WorkspaceConnectionEdge>();
  const edgeByPath = new Map<string, WorkspaceConnectionEdge>();
  for (const edge of workspace?.connections ?? []) {
    edgeById.set(edge.targetWorkspaceId, edge);
    if (edge.targetWorkspacePath) {
      edgeByPath.set(normalizePathKey(edge.targetWorkspacePath), edge);
    }
  }

  // Legacy fallback: `inheritsFrom` or `peerPaths` from `.wikiwiz/config.yaml` map to activeReadsPeer=true (`D021`).
  const legacyReadPaths = new Set<string>();
  if (workspace?.inheritsFrom?.trim()) {
    legacyReadPaths.add(normalizePathKey(workspace.inheritsFrom));
  }
  for (const p of workspace?.peerPaths ?? []) {
    if (p.trim()) {
      legacyReadPaths.add(normalizePathKey(p));
    }
  }

  const seenKeys = new Set<string>();
  const rows: PeerConnectionRow[] = [];

  for (const candidate of workspaces ?? []) {
    const candPathKey = normalizePathKey(candidate.workspacePath);
    if (
      (selfId && candidate.workspaceId === selfId) ||
      (selfPathKey && candPathKey === selfPathKey)
    ) {
      continue;
    }
    const dedupeKey = candidate.workspaceId || candPathKey;
    if (!dedupeKey || seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);
    const edge = edgeById.get(candidate.workspaceId) ?? edgeByPath.get(candPathKey);
    rows.push({
      workspaceId: candidate.workspaceId,
      workspacePath: candidate.workspacePath,
      name: candidate.name,
      activeReadsPeer: edge ? edge.activeReadsPeer : legacyReadPaths.has(candPathKey),
      peerReadsActive: edge ? edge.peerReadsActive : false,
    });
  }

  for (const edge of workspace?.connections ?? []) {
    if (seenKeys.has(edge.targetWorkspaceId)) {
      continue;
    }
    seenKeys.add(edge.targetWorkspaceId);
    rows.push({
      workspaceId: edge.targetWorkspaceId,
      ...(edge.targetWorkspacePath ? { workspacePath: edge.targetWorkspacePath } : {}),
      name: edge.targetWorkspaceName ?? edge.targetWorkspaceId,
      activeReadsPeer: edge.activeReadsPeer,
      peerReadsActive: edge.peerReadsActive,
    });
  }

  return rows;
}

function buildDefaultStorageStatus(
  workspace: WorkspaceSummary | null | undefined,
): StorageGetStatusResult {
  const mode: StorageMode = workspace?.storageConfig?.mode ?? "in-repo";
  return {
    workspaceId: workspace?.workspaceId ?? "project",
    workspacePath: workspace?.workspacePath ?? "",
    mode,
    vaultPath:
      workspace?.storageConfig?.managedVaultPath ??
      (workspace?.workspacePath ? `${workspace.workspacePath}/wiki` : ""),
    isGitRepo: true,
    inRepoHistoryMode: workspace?.storageConfig?.inRepoHistoryMode ?? "with-project",
    pendingGitInitChoice: workspace?.storageConfig?.pendingGitInitChoice ?? false,
    backup: workspace?.storageConfig?.backup ?? null,
    syncHealth: workspace?.syncHealth ?? "idle",
    syncMessage: null,
    lastSyncedAt: null,
    pendingCommitCount: workspace?.uncommittedWikiFiles?.length ?? 0,
    hasConflict: false,
    quietWindowMs: 7000,
  };
}

function buildDefaultApprovalsResult(
  workspace: WorkspaceSummary | null | undefined,
): ApprovalsGetSettingsResult {
  const settings = workspace?.approvals ?? { preset: "balanced" as const };
  return {
    workspaceId: workspace?.workspaceId ?? "project",
    settings,
    effectiveByCategory: {
      housekeeping: resolveEffectiveApprovalCategoryAction(settings, "housekeeping"),
      "factual-operational": resolveEffectiveApprovalCategoryAction(settings, "factual-operational"),
      "verified-runtime-traps": resolveEffectiveApprovalCategoryAction(
        settings,
        "verified-runtime-traps",
      ),
      "user-directed-chat": resolveEffectiveApprovalCategoryAction(settings, "user-directed-chat"),
      "core-governance": resolveEffectiveApprovalCategoryAction(settings, "core-governance"),
    },
    hardFloorReasons: [
      "ratified-deletion-or-archive",
      "contradiction",
      "multi-author-sync-conflict",
    ],
    transcriptVerificationSupported: true,
  };
}

function buildDefaultGlobalAiSettings(): AiGlobalSettings {
  return {
    source: "host-builtin",
    autoReviewFinishedChats: true,
    modelId: null,
    provider: "gemini",
    ollamaBaseUrl: "http://127.0.0.1:11434",
    ollamaModel: null,
    apiKeyBaseUrl: null,
    apiKeyModel: null,
    credential: {
      hasApiKey: false,
      storageKind: "none",
      keyHint: null,
      envVarName: null,
      provider: null,
      updatedAt: null,
    },
    capabilities: {
      planeA: "direct",
      planeB: "direct",
      hostLabel: "Host",
      hostBuiltinAvailable: true,
      hostAgentAvailable: false,
      supportsInlineAsk: true,
      supportsInlineSimplify: true,
      reason: null,
    },
  };
}

function formatCredentialStorageLabel(
  storageKind: CredentialStorageKind,
  keyHint: string | null,
  envVarName: string | null | undefined,
  isZh: boolean,
): string {
  const tail = keyHint ? ` · ${keyHint}` : "";
  switch (storageKind) {
    case "macos-keychain":
      return isZh ? `已安全保存于 macOS Keychain${tail}` : `Saved in macOS Keychain${tail}`;
    case "windows-dpapi":
      return isZh
        ? `已安全保存于 Windows 凭据存储${tail}`
        : `Saved in Windows Credential Locker${tail}`;
    case "linux-libsecret":
      return isZh ? `已安全保存于 Linux 密钥环${tail}` : `Saved in Linux Keyring${tail}`;
    case "vscode-secret-storage":
      return isZh ? `已安全保存于 IDE 密钥存储${tail}` : `Saved in IDE Secret Storage${tail}`;
    case "env-var-ref":
      return isZh
        ? `引用环境变量（${envVarName || "未设置"}）`
        : `Environment variable (${envVarName || "unset"})`;
    case "session-memory":
      return isZh ? `仅保存在本次会话内存中${tail}` : `Memory only (this session)${tail}`;
    case "none":
    default:
      return isZh ? "尚未保存 API 密钥" : "No API key saved";
  }
}

function formatSyncHealthLabel(health: SyncHealthState, isZh: boolean): string {
  switch (health) {
    case "syncing":
      return isZh ? "正在同步…" : "Backing up…";
    case "synced":
      return isZh ? "已备份" : "Backed up";
    case "paused":
      return isZh ? "同步已暂停" : "Sync paused";
    case "conflict":
      return isZh ? "存在等待处理的内容冲突" : "Needs review in Inbox";
    case "idle":
    default:
      return isZh ? "就绪" : "Ready";
  }
}

function formatHumanTimestamp(iso: string | null | undefined, isZh: boolean): string {
  if (!iso || typeof iso !== "string") {
    return "";
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return "";
  }
  const diffMs = Math.max(0, Date.now() - ms);
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 1) {
    return isZh ? "刚刚" : "Just now";
  }
  if (diffMins < 60) {
    return isZh ? `${diffMins} 分钟前` : `${diffMins}m ago`;
  }
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    return isZh ? `${diffHours} 小时前` : `${diffHours}h ago`;
  }
  try {
    return new Intl.DateTimeFormat(isZh ? "zh-CN" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toDateString();
  }
}

type KeyStorageChoice = "keychain" | "env-var-ref" | "session-memory";

function toKeyStorageChoice(kind: CredentialStorageKind | undefined): KeyStorageChoice {
  if (kind === "env-var-ref") {
    return "env-var-ref";
  }
  if (kind === "session-memory") {
    return "session-memory";
  }
  return "keychain";
}

function defaultEnvVarForProvider(provider: AiApiKeyProvider): string {
  switch (provider) {
    case "gemini":
      return "GEMINI_API_KEY";
    case "anthropic":
      return "ANTHROPIC_API_KEY";
    case "openai":
    case "openai-compatible":
    default:
      return "OPENAI_API_KEY";
  }
}

function defaultModelForProvider(provider: AiApiKeyProvider): string {
  switch (provider) {
    case "gemini":
      return "gemini-2.5-flash";
    case "anthropic":
      return "claude-sonnet-4-20250514";
    case "openai":
    case "openai-compatible":
    default:
      return "gpt-4.1-mini";
  }
}

function truncateSvgLabel(text: string, maxChars = 16): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxChars - 1)}…`;
}

/**
 * Live directional Read access map SVG (`D021` + `D024` §2).
 * Renders >= 12px labels and directional arrowheads without crowding or overlap.
 */
function ConnectionsReadMapSvg({
  activeName,
  peers,
  isZh,
}: {
  readonly activeName: string;
  readonly peers: readonly PeerConnectionRow[];
  readonly isZh: boolean;
}): JSX.Element {
  const incomingPeers = peers.filter((p) => p.activeReadsPeer);
  const outgoingPeers = peers.filter((p) => p.peerReadsActive);
  const maxSide = Math.max(incomingPeers.length, outgoingPeers.length, 1);
  const rowHeight = 40;
  const height = Math.max(128, maxSide * rowHeight + 44);
  const width = 560;
  const centerX = 280;
  const centerY = Math.round(height / 2);

  return (
    <div className="ww-connections-map" data-connections-map="true">
      <div className="ww-connections-map-head">
        <span className="ww-connections-map-title">
          {isZh ? "读取权限图谱" : "Read access map"}
        </span>
        <span className="ww-connections-map-caption">
          {isZh ? "只读 · 任何项目都无法修改其他项目" : "Read-only · No project can edit another"}
        </span>
      </div>
      <svg
        className="ww-connections-svg"
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        role="img"
        aria-label={isZh ? "跨项目只读关系图" : "Cross-project read-only access diagram"}
      >
        <defs>
          <marker
            id="ww-conn-arrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 1 2 L 9 5 L 1 8 z" fill="currentColor" />
          </marker>
        </defs>

        {incomingPeers.length > 0 ? (
          <text
            x="78"
            y="14"
            textAnchor="middle"
            fontSize="12"
            className="ww-connections-svg-sub"
            data-connections-svg-role="read-only-here"
          >
            {isZh ? "此处只读" : "Read-only here"}
          </text>
        ) : null}

        {outgoingPeers.length > 0 ? (
          <text
            x="482"
            y="14"
            textAnchor="middle"
            fontSize="12"
            className="ww-connections-svg-sub"
            data-connections-svg-role="can-read-this"
          >
            {isZh ? "可读取本项目" : "Can read this project"}
          </text>
        ) : null}

        {incomingPeers.map((peer, index) => {
          const y = Math.round(
            ((index + 1) * height) / (incomingPeers.length + 1),
          );
          return (
            <g key={`in-${peer.workspaceId}`} className="ww-connections-svg-edge">
              <path
                d={`M 148 ${y} C 185 ${y}, 190 ${centerY}, 212 ${centerY}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                markerEnd="url(#ww-conn-arrow)"
              />
              <rect
                x="12"
                y={y - 14}
                width="132"
                height="28"
                rx="8"
                className="ww-connections-svg-node"
              />
              <text
                x="78"
                y={y + 4}
                textAnchor="middle"
                fontSize="12"
                className="ww-connections-svg-label"
              >
                {truncateSvgLabel(peer.name, 15)}
              </text>
            </g>
          );
        })}

        {outgoingPeers.map((peer, index) => {
          const y = Math.round(
            ((index + 1) * height) / (outgoingPeers.length + 1),
          );
          return (
            <g key={`out-${peer.workspaceId}`} className="ww-connections-svg-edge">
              <path
                d={`M 348 ${centerY} C 370 ${centerY}, 375 ${y}, 412 ${y}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                markerEnd="url(#ww-conn-arrow)"
              />
              <rect
                x="416"
                y={y - 14}
                width="132"
                height="28"
                rx="8"
                className="ww-connections-svg-node"
              />
              <text
                x="482"
                y={y + 4}
                textAnchor="middle"
                fontSize="12"
                className="ww-connections-svg-label"
              >
                {truncateSvgLabel(peer.name, 15)}
              </text>
            </g>
          );
        })}

        <rect
          x={centerX - 66}
          y={centerY - 17}
          width="132"
          height="34"
          rx="10"
          className="ww-connections-svg-center"
        />
        <text
          x={centerX}
          y={centerY + 4}
          textAnchor="middle"
          fontSize="12.5"
          className="ww-connections-svg-center-label"
        >
          {truncateSvgLabel(activeName, 14)}
        </text>

        {incomingPeers.length === 0 && outgoingPeers.length === 0 ? (
          <text
            x={centerX}
            y={centerY + 34}
            textAnchor="middle"
            fontSize="12"
            className="ww-connections-svg-empty"
          >
            {isZh ? "当前仅限本项目访问（未连接其他项目）" : "Private to this project (no cross-project reads)"}
          </text>
        ) : null}
      </svg>
    </div>
  );
}

export interface SettingsModalProps {
  readonly open: boolean;
  readonly t?: WikiWizTranslateFn;
  readonly locale?: string;
  readonly rpc?: WikiWizRpcClient | null;
  readonly workspace: WorkspaceSummary | null | undefined;
  readonly workspaces?: readonly WorkspaceSummary[] | undefined;
  readonly initialTab?: LegacySettingsTabInput;
  readonly compact?: boolean;
  readonly viewportWidthPx?: number;
  readonly hostChannel?: UpdateCheckHostChannel | undefined;
  readonly initialStorageStatus?: StorageGetStatusResult | null;
  readonly initialApprovalSettings?: ApprovalsGetSettingsResult | null;
  readonly initialGlobalAiSettings?: AiGlobalSettings | null;
  readonly initialUpdateResult?: AppCheckUpdateResult | null;
  readonly onClose: () => void;
  readonly onSetConnectionEdge?: (
    params: WorkspaceSetConnectionEdgeParams,
  ) => void | Promise<WorkspaceSetConnectionEdgeResult | void>;
  readonly onConnectionsUpdated?: (connections: readonly WorkspaceConnectionEdge[]) => void;
  readonly onStorageUpdated?: (status: StorageGetStatusResult) => void;
  readonly onApprovalsUpdated?: (settings: ApprovalsGetSettingsResult) => void;
  readonly onPlanningConfigured?: (
    result: WorkspaceConfigurePlanningResult,
    params: WorkspaceConfigurePlanningParams,
  ) => void;
  readonly onGlobalAiUpdated?: (settings: AiGlobalSettings) => void;
  readonly onUpdateChecked?: (result: AppCheckUpdateResult) => void;
  readonly onAddProject?: () => void | Promise<void>;
  readonly openExternalUrl?: (url: string) => void | Promise<void>;
  /** Lifted update lifecycle state shared with `UpdateBanner` (`WOS-200`, `WOS-210`). */
  readonly updatePhase?: UpdateLifecyclePhase;
  readonly updateApplyResult?: UpdateApplyResult | null;
  readonly updateErrorMessage?: string | null;
  readonly onApplyUpdate?: () => void | Promise<void>;
  readonly onReloadHostWindow?: () => void | Promise<void>;
  readonly onOpenExtensionsView?: () => void | Promise<void>;
  readonly copyText?: HostCopyTextFn;
  readonly preferHostCopyFirst?: boolean;
}

/**
 * Scope-grouped Unified Settings modal (`> 720px`) & full-pane sheet (`<= 720px`) (`D024`).
 */
export function SettingsModal({
  open,
  t,
  locale,
  rpc,
  workspace,
  workspaces,
  initialTab = "connections",
  compact: compactProp,
  viewportWidthPx,
  hostChannel,
  initialStorageStatus = null,
  initialApprovalSettings = null,
  initialGlobalAiSettings = null,
  initialUpdateResult = null,
  onClose,
  onSetConnectionEdge,
  onConnectionsUpdated,
  onStorageUpdated,
  onApprovalsUpdated,
  onPlanningConfigured,
  onGlobalAiUpdated,
  onUpdateChecked,
  onAddProject,
  openExternalUrl,
  updatePhase = "idle",
  updateApplyResult = null,
  updateErrorMessage = null,
  onApplyUpdate,
  onReloadHostWindow,
  onOpenExtensionsView,
  copyText,
  preferHostCopyFirst,
}: SettingsModalProps): JSX.Element | null {
  const isZh = detectZhLocale(t, locale);
  const compact = resolveInitialCompact(compactProp, viewportWidthPx);

  const [activeTab, setActiveTab] = useState<WikiWizSettingsTabId>(() =>
    normalizeSettingsTabId(initialTab),
  );

  // --- Connections state (`D021` + `D024` §2) ---
  const [peerConnections, setPeerConnections] = useState<readonly PeerConnectionRow[]>(() =>
    buildInitialPeerConnections(workspace, workspaces),
  );
  const [connectionBusyKey, setConnectionBusyKey] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  // --- Storage & backup state (`D018`) ---
  const [storageStatus, setStorageStatus] = useState<StorageGetStatusResult>(
    () => initialStorageStatus ?? buildDefaultStorageStatus(workspace),
  );
  const [selectedStorageMode, setSelectedStorageMode] = useState<StorageMode>(
    () => (initialStorageStatus ?? buildDefaultStorageStatus(workspace)).mode,
  );
  const [selectedInRepoHistoryMode, setSelectedInRepoHistoryMode] = useState<InRepoHistoryMode>(
    () => (initialStorageStatus ?? buildDefaultStorageStatus(workspace)).inRepoHistoryMode ?? "with-project",
  );
  const [backupEnabled, setBackupEnabled] = useState<boolean>(
    () => (initialStorageStatus ?? buildDefaultStorageStatus(workspace)).backup?.enabled ?? false,
  );
  const [backupScope, setBackupScope] = useState<BackupScope>(
    () => (initialStorageStatus ?? buildDefaultStorageStatus(workspace)).backup?.scope ?? "unified",
  );
  const [backupRemoteUrl, setBackupRemoteUrl] = useState<string>(
    () => (initialStorageStatus ?? buildDefaultStorageStatus(workspace)).backup?.remoteUrl ?? "",
  );
  const [storageBusy, setStorageBusy] = useState<boolean>(false);
  const [storageMessage, setStorageMessage] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);

  // --- Approvals state (`D019`) ---
  const [approvalData, setApprovalData] = useState<ApprovalsGetSettingsResult>(
    () => initialApprovalSettings ?? buildDefaultApprovalsResult(workspace),
  );
  const [customizeApprovalsOpen, setCustomizeApprovalsOpen] = useState<boolean>(false);
  const [approvalsBusy, setApprovalsBusy] = useState<boolean>(false);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);

  // --- Planner state (`D016`/`D024`) ---
  const [planningDraft, setPlanningDraft] = useState<PlanningDraft>(() =>
    createPlanningDraft(workspace?.planning),
  );
  const [planningSaving, setPlanningSaving] = useState<boolean>(false);
  const [planningSaved, setPlanningSaved] = useState<boolean>(false);
  const [planningError, setPlanningError] = useState<string | null>(null);

  // --- Background AI state (`D023`) ---
  const [aiSettings, setAiSettings] = useState<AiGlobalSettings>(
    () => initialGlobalAiSettings ?? buildDefaultGlobalAiSettings(),
  );
  const [aiApiKeyInput, setAiApiKeyInput] = useState<string>("");
  const [aiSelectedProvider, setAiSelectedProvider] = useState<AiApiKeyProvider>(
    () =>
      (initialGlobalAiSettings?.provider &&
      (AI_API_KEY_PROVIDERS as readonly string[]).includes(initialGlobalAiSettings.provider)
        ? initialGlobalAiSettings.provider
        : "gemini") as AiApiKeyProvider,
  );
  const [aiOllamaUrl, setAiOllamaUrl] = useState<string>(
    () => initialGlobalAiSettings?.ollamaBaseUrl ?? "http://127.0.0.1:11434",
  );
  const [aiOllamaModels, setAiOllamaModels] = useState<readonly string[]>([]);
  const [aiHostModels, setAiHostModels] = useState<readonly string[]>([]);
  const [aiApiKeyModelInput, setAiApiKeyModelInput] = useState<string>(
    () => initialGlobalAiSettings?.apiKeyModel ?? "",
  );
  const [aiApiKeyBaseUrlInput, setAiApiKeyBaseUrlInput] = useState<string>(
    () => initialGlobalAiSettings?.apiKeyBaseUrl ?? "",
  );
  const [aiKeyStorageChoice, setAiKeyStorageChoice] = useState<KeyStorageChoice>(
    () => toKeyStorageChoice(initialGlobalAiSettings?.credential.storageKind),
  );
  const [aiEnvVarNameInput, setAiEnvVarNameInput] = useState<string>(
    () =>
      initialGlobalAiSettings?.credential.envVarName ??
      defaultEnvVarForProvider(
        (initialGlobalAiSettings?.provider &&
        (AI_API_KEY_PROVIDERS as readonly string[]).includes(initialGlobalAiSettings.provider)
          ? initialGlobalAiSettings.provider
          : "gemini") as AiApiKeyProvider,
      ),
  );
  const [autoReviewTipOpen, setAutoReviewTipOpen] = useState<boolean>(false);
  const [aiBusy, setAiBusy] = useState<boolean>(false);
  const [aiTestMessage, setAiTestMessage] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // --- Updates state (`D016`/`D024`) ---
  const [updateCheckEnabled, setUpdateCheckEnabled] = useState<boolean>(true);
  const [updateOptOutEnvVar, setUpdateOptOutEnvVar] = useState<string | null>(null);
  const [updateSaving, setUpdateSaving] = useState<boolean>(false);
  const [updateChecking, setUpdateChecking] = useState<boolean>(false);
  const [updateResult, setUpdateResult] = useState<AppCheckUpdateResult | null>(initialUpdateResult);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateCmdCopied, setUpdateCmdCopied] = useState<boolean>(false);
  const updateCmdRef = useRef<HTMLElement | null>(null);
  const updateCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mountedRef = useRef<boolean>(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (updateCopyTimerRef.current !== null) {
        clearTimeout(updateCopyTimerRef.current);
        updateCopyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (initialUpdateResult !== null) {
      setUpdateResult(initialUpdateResult);
      setUpdateCheckEnabled(initialUpdateResult.updateCheckEnabled);
      if (initialUpdateResult.optOutEnvVar !== undefined) {
        setUpdateOptOutEnvVar(initialUpdateResult.optOutEnvVar ?? null);
      }
    }
  }, [initialUpdateResult]);

  // Re-sync tab when opened or initialTab changes.
  useEffect(() => {
    if (open) {
      setActiveTab(normalizeSettingsTabId(initialTab));
    }
  }, [open, initialTab]);

  // Re-sync workspace-derived state when opening or switching workspace.
  const prevOpenRef = useRef<boolean>(open);
  const prevWorkspacePathRef = useRef<string>(workspace?.workspacePath ?? "");
  useEffect(() => {
    const currentPath = workspace?.workspacePath ?? "";
    const reopened = open && !prevOpenRef.current;
    const switched = open && currentPath !== prevWorkspacePathRef.current;
    prevOpenRef.current = open;
    prevWorkspacePathRef.current = currentPath;
    if (reopened || switched) {
      setPeerConnections(buildInitialPeerConnections(workspace, workspaces));
      setConnectionError(null);

      const nextStorage = initialStorageStatus ?? buildDefaultStorageStatus(workspace);
      setStorageStatus(nextStorage);
      setSelectedStorageMode(nextStorage.mode);
      setSelectedInRepoHistoryMode(nextStorage.inRepoHistoryMode ?? "with-project");
      setBackupEnabled(nextStorage.backup?.enabled ?? false);
      setBackupScope(nextStorage.backup?.scope ?? "unified");
      setBackupRemoteUrl(nextStorage.backup?.remoteUrl ?? "");
      setStorageMessage(null);
      setStorageError(null);

      setApprovalData(initialApprovalSettings ?? buildDefaultApprovalsResult(workspace));
      setCustomizeApprovalsOpen(false);
      setApprovalsError(null);

      setPlanningDraft(createPlanningDraft(workspace?.planning));
      setPlanningSaved(false);
      setPlanningError(null);

      if (initialGlobalAiSettings) {
        setAiSettings(initialGlobalAiSettings);
        setAiOllamaUrl(initialGlobalAiSettings.ollamaBaseUrl ?? "http://127.0.0.1:11434");
        setAiApiKeyModelInput(initialGlobalAiSettings.apiKeyModel ?? "");
        setAiApiKeyBaseUrlInput(initialGlobalAiSettings.apiKeyBaseUrl ?? "");
        setAiKeyStorageChoice(toKeyStorageChoice(initialGlobalAiSettings.credential.storageKind));
        const nextProv = (initialGlobalAiSettings.provider &&
        (AI_API_KEY_PROVIDERS as readonly string[]).includes(initialGlobalAiSettings.provider)
          ? initialGlobalAiSettings.provider
          : "gemini") as AiApiKeyProvider;
        setAiSelectedProvider(nextProv);
        setAiEnvVarNameInput(
          initialGlobalAiSettings.credential.envVarName ?? defaultEnvVarForProvider(nextProv),
        );
      }
      setAiApiKeyInput("");
      setAiTestMessage(null);
      setAiError(null);
      setAutoReviewTipOpen(false);
    }
  }, [
    open,
    workspace,
    workspaces,
    initialStorageStatus,
    initialApprovalSettings,
    initialGlobalAiSettings,
  ]);

  // Hydrate tab-specific RPC state when opened/switched.
  useEffect(() => {
    if (!open || !rpc) {
      return undefined;
    }
    let cancelled = false;
    const wp = workspace?.workspacePath;

    if (activeTab === "storage" && typeof rpc.getStorageStatus === "function") {
      void rpc
        .getStorageStatus(wp ? { workspacePath: wp } : {})
        .then((res) => {
          if (!cancelled && mountedRef.current) {
            setStorageStatus(res);
            setSelectedStorageMode(res.mode);
            setSelectedInRepoHistoryMode(res.inRepoHistoryMode ?? "with-project");
            setBackupEnabled(res.backup?.enabled ?? false);
            setBackupScope(res.backup?.scope ?? "unified");
            setBackupRemoteUrl(res.backup?.remoteUrl ?? "");
          }
        })
        .catch(() => {});
    }

    if (
      activeTab === "approvals" &&
      typeof rpc.getApprovalSettings === "function" &&
      !initialApprovalSettings
    ) {
      void rpc
        .getApprovalSettings(wp ? { workspacePath: wp } : {})
        .then((res) => {
          if (!cancelled && mountedRef.current) {
            setApprovalData(res);
          }
        })
        .catch(() => {});
    }

    if (activeTab === "background-ai" && typeof rpc.getGlobalAiSettings === "function") {
      void rpc
        .getGlobalAiSettings(wp ? { workspacePath: wp } : {})
        .then((res) => {
          if (!cancelled && mountedRef.current) {
            setAiSettings(res);
            setAiOllamaUrl(res.ollamaBaseUrl ?? "http://127.0.0.1:11434");
            setAiApiKeyModelInput(res.apiKeyModel ?? "");
            setAiApiKeyBaseUrlInput(res.apiKeyBaseUrl ?? "");
            setAiKeyStorageChoice(toKeyStorageChoice(res.credential.storageKind));
            if (
              res.provider &&
              (AI_API_KEY_PROVIDERS as readonly string[]).includes(res.provider)
            ) {
              const prov = res.provider as AiApiKeyProvider;
              setAiSelectedProvider(prov);
              setAiEnvVarNameInput(
                res.credential.envVarName ?? defaultEnvVarForProvider(prov),
              );
            } else {
              setAiEnvVarNameInput(
                res.credential.envVarName ?? defaultEnvVarForProvider(aiSelectedProvider),
              );
            }
          }
        })
        .catch(() => {});
    }

    if (
      activeTab === "background-ai" &&
      aiSettings.source === "host-builtin" &&
      aiSettings.capabilities.hostBuiltinAvailable &&
      typeof rpc.listHostModels === "function"
    ) {
      void rpc
        .listHostModels({ source: "host-builtin" })
        .then((res) => {
          if (!cancelled && mountedRef.current) {
            setAiHostModels(res.models.map((m) => m.model));
          }
        })
        .catch(() => {});
    }

    if (activeTab === "updates" && typeof rpc.updateAppSettings === "function") {
      void rpc
        .updateAppSettings({})
        .then((res) => {
          if (!cancelled && mountedRef.current) {
            setUpdateCheckEnabled(res.updateCheckEnabled);
            setUpdateOptOutEnvVar(res.optOutEnvVar ?? null);
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [
    open,
    activeTab,
    rpc,
    workspace?.workspacePath,
    initialStorageStatus,
    initialApprovalSettings,
    initialGlobalAiSettings,
  ]);

  // Escape dismissal.
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const win = typeof globalThis.window !== "undefined" ? globalThis.window : undefined;
    if (!win || typeof win.addEventListener !== "function") {
      return undefined;
    }
    const handleKeyDown = (event: { key?: unknown; preventDefault?: () => void }): void => {
      if (event.key === "Escape") {
        event.preventDefault?.();
        onClose();
      }
    };
    win.addEventListener("keydown", handleKeyDown as EventListener);
    return () => {
      win.removeEventListener("keydown", handleKeyDown as EventListener);
    };
  }, [open, onClose]);

  const tabMeta = useMemo<
    Readonly<Record<WikiWizSettingsTabId, { readonly label: string; readonly scope: "project" | "global" }>>
  >(
    () => ({
      connections: {
        label: modalText(t, isZh, "settingsTabConnections", "Connections", "项目连接"),
        scope: "project",
      },
      storage: {
        label: modalText(t, isZh, "settingsTabStorage", "Storage & backup", "存储与备份"),
        scope: "project",
      },
      approvals: {
        label: modalText(t, isZh, "settingsTabApprovals", "Approvals", "审批设置"),
        scope: "project",
      },
      planner: {
        label: modalText(t, isZh, "settingsTabPlannerShort", "Planner", "计划看板"),
        scope: "project",
      },
      "background-ai": {
        label: modalText(t, isZh, "settingsTabBackgroundAi", "Background AI", "后台 AI"),
        scope: "global",
      },
      updates: {
        label: modalText(t, isZh, "settingsTabUpdates", "Updates", "更新"),
        scope: "global",
      },
    }),
    [t, isZh],
  );

  const sectionDropdownGroups = useMemo<readonly CustomDropdownGroup<WikiWizSettingsTabId>[]>(() => {
    const projectTitle = workspace?.name
      ? isZh
        ? `当前项目（${workspace.name}）`
        : `This project (${workspace.name})`
      : isZh
        ? "当前项目"
        : "This project";
    const globalTitle = isZh ? "所有项目" : "All projects";
    return [
      {
        id: "project",
        label: projectTitle,
        options: WIKIWIZ_SETTINGS_PROJECT_TAB_IDS.map((tabId) => ({
          value: tabId,
          label: tabMeta[tabId].label,
        })),
      },
      {
        id: "global",
        label: globalTitle,
        options: WIKIWIZ_SETTINGS_GLOBAL_TAB_IDS.map((tabId) => ({
          value: tabId,
          label: tabMeta[tabId].label,
        })),
      },
    ];
  }, [workspace?.name, isZh, tabMeta]);

  const plannerDropdownOptions = useMemo<readonly CustomDropdownOption<WorkspacePlanningPreset>[]>(
    () => [
      { value: "linear", label: boundaryText(t, "plannerPresetLinear") },
      { value: "github-issues", label: boundaryText(t, "plannerPresetGithub") },
      { value: "jira", label: boundaryText(t, "plannerPresetJira") },
      { value: "custom", label: isZh ? "自定义…" : "Custom…" },
    ],
    [t, isZh],
  );

  const aiSourceOptions = useMemo<readonly CustomDropdownOption<BackgroundAiSource>[]>(() => {
    const rawHostLabel = (aiSettings.capabilities.hostLabel ?? "").trim();
    const normalizedHostLabel = rawHostLabel.toLowerCase();
    const isGenericHostLabel =
      rawHostLabel.length === 0 ||
      normalizedHostLabel === "this app" ||
      normalizedHostLabel === "host" ||
      rawHostLabel === "当前应用";
    const hostBuiltinLabel = isGenericHostLabel
      ? isZh
        ? "使用内置应用模型"
        : "Use built-in app model"
      : isZh
        ? `使用 ${rawHostLabel}`
        : `Use ${rawHostLabel}`;
    return BACKGROUND_AI_SOURCES.map((source) => {
      switch (source) {
        case "host-builtin":
          return {
            value: source,
            label: hostBuiltinLabel,
            description: isZh
              ? "使用当前宿主应用的内置模型或后台助手"
              : "Use your current app's built-in model or background assistant",
          };
        case "ollama":
          return {
            value: source,
            label: isZh ? "本地模型" : "Local model",
            description: isZh
              ? "通过本机运行的 Ollama 或 LM Studio 模型处理"
              : "Run locally via Ollama or LM Studio on this computer",
          };
        case "api-key":
          return {
            value: source,
            label: isZh ? "使用自己的 API 密钥" : "Your own API key",
            description: isZh
              ? "使用保存在系统加密钥匙串中的个人 API 密钥"
              : "Use your own key stored in your OS encrypted keychain",
          };
        case "off":
        default:
          return {
            value: source,
            label: isZh ? "关闭：仅规则" : "Off: rules only",
            description: isZh
              ? "不调用后台模型，仅使用确定性规则检查"
              : "Deterministic checks only with zero background AI calls",
          };
      }
    });
  }, [aiSettings.capabilities.hostLabel, isZh]);

  const hostModelOptions = useMemo<readonly CustomDropdownOption<string>[]>(() => {
    const known = new Set<string>(aiHostModels);
    if (aiSettings.modelId) {
      known.add(aiSettings.modelId);
    }
    return [...known].map((modelId) => ({ value: modelId, label: modelId }));
  }, [aiHostModels, aiSettings.modelId]);

  const apiKeyProviderOptions = useMemo<readonly CustomDropdownOption<AiApiKeyProvider>[]>(
    () => [
      { value: "gemini", label: "Gemini" },
      { value: "anthropic", label: "Anthropic" },
      { value: "openai", label: "OpenAI" },
      { value: "openai-compatible", label: isZh ? "兼容 OpenAI 的接口" : "OpenAI-compatible" },
    ],
    [isZh],
  );

  const ollamaModelOptions = useMemo<readonly CustomDropdownOption<string>[]>(() => {
    const known = new Set<string>(aiOllamaModels);
    if (aiSettings.ollamaModel) {
      known.add(aiSettings.ollamaModel);
    }
    return [...known].map((modelId) => ({ value: modelId, label: modelId }));
  }, [aiOllamaModels, aiSettings.ollamaModel]);

  if (!open) {
    return null;
  }

  const activeName = workspace?.name ?? (isZh ? "当前项目" : "This project");
  const workspacePath = workspace?.workspacePath;

  // --- Handlers ---

  const handleToggleConnectionEdge = async (
    peer: PeerConnectionRow,
    direction: "activeReadsPeer" | "peerReadsActive",
  ): Promise<void> => {
    const nextActiveReads =
      direction === "activeReadsPeer" ? !peer.activeReadsPeer : peer.activeReadsPeer;
    const nextPeerReads =
      direction === "peerReadsActive" ? !peer.peerReadsActive : peer.peerReadsActive;

    const params: WorkspaceSetConnectionEdgeParams = {
      ...(workspacePath ? { workspacePath } : {}),
      targetWorkspaceId: peer.workspaceId,
      ...(peer.workspacePath ? { targetWorkspacePath: peer.workspacePath } : {}),
      activeReadsPeer: nextActiveReads,
      peerReadsActive: nextPeerReads,
    };

    // Optimistically reflect in matrix + live SVG map immediately.
    setPeerConnections((prev) =>
      prev.map((row) =>
        row.workspaceId === peer.workspaceId
          ? { ...row, activeReadsPeer: nextActiveReads, peerReadsActive: nextPeerReads }
          : row,
      ),
    );
    setConnectionError(null);
    setConnectionBusyKey(`${peer.workspaceId}:${direction}`);

    try {
      const handler = onSetConnectionEdge ?? rpc?.setConnectionEdge;
      if (typeof handler === "function") {
        const res = await handler(params);
        if (!mountedRef.current) {
          return;
        }
        if (res && Array.isArray(res.connections)) {
          onConnectionsUpdated?.(res.connections);
        }
      }
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      // Roll back optimistic state on error.
      setPeerConnections((prev) =>
        prev.map((row) =>
          row.workspaceId === peer.workspaceId ? peer : row,
        ),
      );
      setConnectionError(describeRpcError(err));
    } finally {
      if (mountedRef.current) {
        setConnectionBusyKey(null);
      }
    }
  };

  const handleMoveStorageLocation = async (): Promise<void> => {
    setStorageBusy(true);
    setStorageError(null);
    setStorageMessage(null);
    try {
      const backupPayload = backupEnabled
        ? {
            enabled: true,
            scope: backupScope,
            ...(backupRemoteUrl.trim() ? { remoteUrl: backupRemoteUrl.trim() } : {}),
          }
        : null;
      if (typeof rpc?.moveStorageLocation === "function") {
        const res = await rpc.moveStorageLocation({
          ...(workspacePath ? { workspacePath } : {}),
          targetMode: selectedStorageMode,
          ...(selectedStorageMode === "in-repo"
            ? { inRepoHistoryMode: selectedInRepoHistoryMode }
            : {}),
          backup: backupPayload,
        });
        if (!mountedRef.current) {
          return;
        }
        setStorageStatus(res.status);
        setSelectedStorageMode(res.status.mode);
        onStorageUpdated?.(res.status);
        setStorageMessage(
          isZh ? "已更新知识库存储位置。" : "Storage location moved.",
        );
      } else {
        setStorageError(
          isZh
            ? "当前构建暂不支持迁移存储位置。"
            : "Moving storage location is not available in this build.",
        );
      }
    } catch (err) {
      if (mountedRef.current) {
        setStorageError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setStorageBusy(false);
      }
    }
  };

  const handleSaveStorageConfig = async (overrides?: {
    inRepoHistoryMode?: InRepoHistoryMode;
    backupEnabled?: boolean;
    backupScope?: BackupScope;
    pendingGitInitChoice?: boolean;
  }): Promise<void> => {
    const nextHistory = overrides?.inRepoHistoryMode ?? selectedInRepoHistoryMode;
    const nextBackupEnabled = overrides?.backupEnabled ?? backupEnabled;
    const nextBackupScope = overrides?.backupScope ?? backupScope;
    setStorageBusy(true);
    setStorageError(null);
    setStorageMessage(null);
    try {
      const backupPayload = nextBackupEnabled
        ? {
            enabled: true,
            scope: nextBackupScope,
            ...(backupRemoteUrl.trim() ? { remoteUrl: backupRemoteUrl.trim() } : {}),
          }
        : { enabled: false, scope: nextBackupScope };
      if (typeof rpc?.configureStorage === "function") {
        const res = await rpc.configureStorage({
          ...(workspacePath ? { workspacePath } : {}),
          inRepoHistoryMode: nextHistory,
          backup: backupPayload,
          ...(overrides?.pendingGitInitChoice !== undefined
            ? { pendingGitInitChoice: overrides.pendingGitInitChoice }
            : {}),
        });
        if (!mountedRef.current) {
          return;
        }
        setStorageStatus(res.status);
        onStorageUpdated?.(res.status);
        setStorageMessage(isZh ? "存储与备份设置已更新。" : "Storage & backup settings saved.");
      } else {
        setStorageError(
          isZh
            ? "当前构建暂不支持保存存储与备份设置。"
            : "Saving storage & backup settings is not available in this build.",
        );
      }
    } catch (err) {
      if (mountedRef.current) {
        setStorageError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setStorageBusy(false);
      }
    }
  };

  const handleSyncStorageNow = async (): Promise<void> => {
    setStorageBusy(true);
    setStorageError(null);
    setStorageMessage(null);
    try {
      if (typeof rpc?.syncStorageNow === "function") {
        const res = await rpc.syncStorageNow({
          ...(workspacePath ? { workspacePath } : {}),
          pull: true,
          push: true,
        });
        if (!mountedRef.current) {
          return;
        }
        setStorageStatus(res.status);
        onStorageUpdated?.(res.status);
        setStorageMessage(res.message || (isZh ? "已完成备份。" : "Backup complete."));
      } else {
        setStorageMessage(
          isZh ? "当前宿主暂不支持立即备份。" : "Backup sync is not available in this build yet.",
        );
      }
    } catch (err) {
      if (mountedRef.current) {
        setStorageError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setStorageBusy(false);
      }
    }
  };

  const handleUpdateApprovalPreset = async (preset: ApprovalPreset): Promise<void> => {
    setApprovalsBusy(true);
    setApprovalsError(null);
    const optimisticSettings = {
      preset,
      ...(approvalData.settings.categoryOverrides
        ? { categoryOverrides: approvalData.settings.categoryOverrides }
        : {}),
    };
    const optimistic: ApprovalsGetSettingsResult = {
      ...approvalData,
      settings: optimisticSettings,
      effectiveByCategory: {
        housekeeping: resolveEffectiveApprovalCategoryAction(optimisticSettings, "housekeeping"),
        "factual-operational": resolveEffectiveApprovalCategoryAction(
          optimisticSettings,
          "factual-operational",
        ),
        "verified-runtime-traps": resolveEffectiveApprovalCategoryAction(
          optimisticSettings,
          "verified-runtime-traps",
        ),
        "user-directed-chat": resolveEffectiveApprovalCategoryAction(
          optimisticSettings,
          "user-directed-chat",
        ),
        "core-governance": resolveEffectiveApprovalCategoryAction(
          optimisticSettings,
          "core-governance",
        ),
      },
    };
    setApprovalData(optimistic);
    try {
      if (typeof rpc?.updateApprovalSettings === "function") {
        const res = await rpc.updateApprovalSettings({
          ...(workspacePath ? { workspacePath } : {}),
          preset,
        });
        if (!mountedRef.current) {
          return;
        }
        setApprovalData(res);
        onApprovalsUpdated?.(res);
      } else {
        onApprovalsUpdated?.(optimistic);
      }
    } catch (err) {
      if (mountedRef.current) {
        setApprovalsError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setApprovalsBusy(false);
      }
    }
  };

  const handleToggleApprovalCategory = async (
    category: ApprovalCategory,
    nextAction: ApprovalCategoryAction,
  ): Promise<void> => {
    setApprovalsBusy(true);
    setApprovalsError(null);
    const nextOverrides = {
      ...(approvalData.settings.categoryOverrides ?? {}),
      [category]: nextAction,
    };
    const optimisticSettings = {
      ...approvalData.settings,
      categoryOverrides: nextOverrides,
    };
    const optimistic: ApprovalsGetSettingsResult = {
      ...approvalData,
      settings: optimisticSettings,
      effectiveByCategory: {
        ...approvalData.effectiveByCategory,
        [category]: nextAction,
      },
    };
    setApprovalData(optimistic);
    try {
      if (typeof rpc?.updateApprovalSettings === "function") {
        const res = await rpc.updateApprovalSettings({
          ...(workspacePath ? { workspacePath } : {}),
          categoryOverrides: { [category]: nextAction },
        });
        if (!mountedRef.current) {
          return;
        }
        setApprovalData(res);
        onApprovalsUpdated?.(res);
      } else {
        onApprovalsUpdated?.(optimistic);
      }
    } catch (err) {
      if (mountedRef.current) {
        setApprovalsError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setApprovalsBusy(false);
      }
    }
  };

  const handleSavePlanning = async (): Promise<void> => {
    const configurePlanning = rpc?.configurePlanning;
    if (typeof configurePlanning !== "function") {
      setPlanningError(boundaryText(t, "plannerUnsupported"));
      return;
    }
    setPlanningSaving(true);
    setPlanningSaved(false);
    setPlanningError(null);
    try {
      const planning = buildWorkspacePlanningConfig(planningDraft);
      const params: WorkspaceConfigurePlanningParams = {
        ...(workspacePath ? { workspacePath } : {}),
        planning,
      };
      const result = await configurePlanning(params);
      if (!mountedRef.current) {
        return;
      }
      setPlanningSaved(true);
      onPlanningConfigured?.(result, params);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setPlanningError(
        readRpcErrorCode(err) === "UNIMPLEMENTED"
          ? boundaryText(t, "plannerUnsupported")
          : boundaryText(t, "plannerErrorSave", { message: describeRpcError(err) }),
      );
    } finally {
      if (mountedRef.current) {
        setPlanningSaving(false);
      }
    }
  };

  const handleUpdateGlobalAi = async (patch: {
    source?: BackgroundAiSource;
    autoReviewFinishedChats?: boolean;
    modelId?: string | null;
    provider?: AiApiKeyProvider;
    ollamaBaseUrl?: string;
    ollamaModel?: string | null;
    apiKeyBaseUrl?: string | null;
    apiKeyModel?: string | null;
  }): Promise<void> => {
    setAiBusy(true);
    setAiError(null);
    setAiTestMessage(null);
    const optimistic: AiGlobalSettings = {
      ...aiSettings,
      ...patch,
    };
    setAiSettings(optimistic);
    try {
      if (typeof rpc?.updateGlobalAiSettings === "function") {
        const res = await rpc.updateGlobalAiSettings(patch);
        if (!mountedRef.current) {
          return;
        }
        setAiSettings(res);
        onGlobalAiUpdated?.(res);
      } else {
        onGlobalAiUpdated?.(optimistic);
      }
    } catch (err) {
      if (mountedRef.current) {
        setAiError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setAiBusy(false);
      }
    }
  };

  const handleSaveApiKey = async (): Promise<void> => {
    const trimmedKey = aiApiKeyInput.trim();
    const trimmedEnvVar = aiEnvVarNameInput.trim();
    if (aiKeyStorageChoice === "env-var-ref") {
      if (trimmedEnvVar.length === 0) {
        setAiError(isZh ? "请输入环境变量名称。" : "Enter an environment variable name.");
        return;
      }
    } else if (trimmedKey.length === 0) {
      setAiError(isZh ? "请输入 API 密钥后再保存。" : "Enter an API key to save.");
      return;
    }
    setAiBusy(true);
    setAiError(null);
    try {
      if (typeof rpc?.saveApiKey === "function") {
        const res = await rpc.saveApiKey({
          provider: aiSelectedProvider,
          ...(aiKeyStorageChoice === "env-var-ref"
            ? {
                preferredStorageKind: "env-var-ref" as const,
                envVarName: trimmedEnvVar,
              }
            : aiKeyStorageChoice === "session-memory"
              ? {
                  apiKey: trimmedKey,
                  preferredStorageKind: "session-memory" as const,
                }
              : {
                  apiKey: trimmedKey,
                }),
        });
        if (!mountedRef.current) {
          return;
        }
        setAiApiKeyInput("");
        const next: AiGlobalSettings = {
          ...aiSettings,
          source: "api-key",
          provider: aiSelectedProvider,
          credential: res.credential,
        };
        setAiSettings(next);
        onGlobalAiUpdated?.(next);
      } else {
        setAiError(
          isZh ? "当前宿主暂不支持保存 API 密钥。" : "Saving API keys is not available in this build yet.",
        );
      }
    } catch (err) {
      if (mountedRef.current) {
        setAiError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setAiBusy(false);
      }
    }
  };

  const handleDeleteApiKey = async (): Promise<void> => {
    setAiBusy(true);
    setAiError(null);
    try {
      if (typeof rpc?.deleteApiKey === "function") {
        const res = await rpc.deleteApiKey({ provider: aiSelectedProvider });
        if (!mountedRef.current) {
          return;
        }
        setAiApiKeyInput("");
        const next: AiGlobalSettings = {
          ...aiSettings,
          credential: res.credential,
        };
        setAiSettings(next);
        onGlobalAiUpdated?.(next);
      }
    } catch (err) {
      if (mountedRef.current) {
        setAiError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setAiBusy(false);
      }
    }
  };

  const handleDetectOllamaModels = async (): Promise<void> => {
    setAiBusy(true);
    setAiError(null);
    setAiTestMessage(null);
    try {
      if (typeof rpc?.listHostModels === "function") {
        const res = await rpc.listHostModels({
          source: "ollama",
          detectLocalOllama: true,
          ollamaBaseUrl: aiOllamaUrl.trim() || "http://127.0.0.1:11434",
        });
        if (!mountedRef.current) {
          return;
        }
        const ids = res.models.map((m) => m.model);
        setAiOllamaModels(ids);
        if (res.recommendedModelId) {
          if (typeof rpc.updateGlobalAiSettings === "function") {
            const updated = await rpc.updateGlobalAiSettings({
              source: "ollama",
              ollamaBaseUrl: aiOllamaUrl.trim() || "http://127.0.0.1:11434",
              ollamaModel: res.recommendedModelId,
            });
            if (!mountedRef.current) {
              return;
            }
            setAiSettings(updated);
            onGlobalAiUpdated?.(updated);
          } else {
            setAiSettings((prev) => ({ ...prev, ollamaModel: res.recommendedModelId }));
          }
        }
        setAiTestMessage(
          res.message ||
            (ids.length > 0
              ? isZh
                ? `已检测到 ${ids.length} 个本地模型`
                : `Detected ${ids.length} local model${ids.length === 1 ? "" : "s"}`
              : isZh
                ? "未检测到运行中的本地模型"
                : "No local models detected"),
        );
      }
    } catch (err) {
      if (mountedRef.current) {
        setAiError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setAiBusy(false);
      }
    }
  };

  const handleTestAiConnection = async (): Promise<void> => {
    setAiBusy(true);
    setAiError(null);
    setAiTestMessage(null);
    try {
      if (typeof rpc?.testAiConnection === "function") {
        const res = await rpc.testAiConnection({
          source: aiSettings.source,
          ...(aiSettings.source === "api-key" ? { provider: aiSelectedProvider } : {}),
          ...(aiSettings.source === "ollama" ? { baseUrl: aiOllamaUrl.trim() } : {}),
        });
        if (!mountedRef.current) {
          return;
        }
        if (res.ok) {
          setAiTestMessage(res.message);
        } else {
          setAiError(res.message);
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setAiError(describeRpcError(err));
      }
    } finally {
      if (mountedRef.current) {
        setAiBusy(false);
      }
    }
  };

  const handleToggleAutoUpdate = async (): Promise<void> => {
    const updateSettings = rpc?.updateAppSettings;
    if (typeof updateSettings !== "function") {
      setUpdateError(boundaryText(t, "updatesUnsupported"));
      return;
    }
    const nextEnabled = !updateCheckEnabled;
    setUpdateSaving(true);
    setUpdateError(null);
    try {
      const res = await updateSettings({ updateCheckEnabled: nextEnabled });
      if (!mountedRef.current) {
        return;
      }
      setUpdateCheckEnabled(res.updateCheckEnabled);
      setUpdateOptOutEnvVar(res.optOutEnvVar ?? null);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setUpdateError(
        readRpcErrorCode(err) === "UNIMPLEMENTED"
          ? boundaryText(t, "updatesUnsupported")
          : boundaryText(t, "updatesError", { message: describeRpcError(err) }),
      );
    } finally {
      if (mountedRef.current) {
        setUpdateSaving(false);
      }
    }
  };

  const handleCheckUpdateNow = async (): Promise<void> => {
    const checkUpdate = rpc?.checkUpdate;
    if (typeof checkUpdate !== "function") {
      setUpdateError(boundaryText(t, "updatesUnsupported"));
      return;
    }
    setUpdateChecking(true);
    setUpdateError(null);
    try {
      const res = await checkUpdate({
        force: true,
        ...(hostChannel !== undefined ? { hostChannel } : {}),
      });
      if (!mountedRef.current) {
        return;
      }
      setUpdateResult(res);
      setUpdateCheckEnabled(res.updateCheckEnabled);
      if (res.optOutEnvVar !== undefined) {
        setUpdateOptOutEnvVar(res.optOutEnvVar ?? null);
      }
      onUpdateChecked?.(res);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setUpdateError(
        readRpcErrorCode(err) === "UNIMPLEMENTED"
          ? boundaryText(t, "updatesUnsupported")
          : boundaryText(t, "updatesError", { message: describeRpcError(err) }),
      );
    } finally {
      if (mountedRef.current) {
        setUpdateChecking(false);
      }
    }
  };

  // --- Approval category metadata (`D019`) ---
  const approvalCategoryRows: ReadonlyArray<{
    readonly id: ApprovalCategory;
    readonly title: string;
    readonly description: string;
  }> = [
    {
      id: "housekeeping",
      title: isZh ? "日常清理与笔记归档" : "Housekeeping & note cleanup",
      description: isZh
        ? "归档已采纳的工作笔记、修复失效链接以及整理常规元数据。"
        : "Archive promoted working notes, fix broken links, and tidy routine metadata.",
    },
    {
      id: "factual-operational",
      title: isZh ? "事实与运行操作更新" : "Factual & operational updates",
      description: isZh
        ? "更新环境事实、术语表、证据记录及日常操作指南。"
        : "Update environment facts, glossary terms, evidence, and routine playbook edits.",
    },
    {
      id: "verified-runtime-traps",
      title: isZh ? "已验证的运行时陷阱" : "Verified runtime traps",
      description: isZh
        ? "新增附带真实报错或测试依据的防踩坑提示。"
        : "Add new pitfall guards backed by real command or test evidence.",
    },
    {
      id: "user-directed-chat",
      title: isZh ? "你在对话中明确要求的修改" : "Updates requested in chat",
      description:
        approvalData.transcriptVerificationSupported === false
          ? isZh
            ? "根据你在对话中的原话直接记录（部分宿主无法自动核验核心原则的对话记录，届时会在收件箱等你确认）。"
            : "Saved when you ask directly in chat (when this app cannot verify chat quotes automatically, core decisions wait in Inbox)."
          : isZh
            ? "当你在对话中明确要求 AI 记录或修改某条内容时自动保存。"
            : "Save directly when you explicitly ask your AI in chat to record an update.",
    },
    {
      id: "core-governance",
      title: isZh ? "核心决策与规范" : "Core decisions & specs",
      description: isZh
        ? "由 AI 主动发起的愿景、原则、决策、路线或规范修改。"
        : "AI-initiated edits to vision, principles, decisions, strategic bets, and specs.",
    },
  ];

  const currentVersion =
    typeof updateResult?.currentVersion === "string" && updateResult.currentVersion.trim().length > 0
      ? updateResult.currentVersion.trim()
      : WIKIWIZ_UI_VERSION;

  const activeScopeLabel =
    tabMeta[activeTab].scope === "project"
      ? isZh
        ? `当前项目：${activeName}`
        : `This project: ${activeName}`
      : isZh
        ? "适用于所有项目"
        : "All projects";

  const dialogTitle = isZh ? "设置" : "Settings";

  const handleAttributionClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (typeof openExternalUrl === "function") {
      event.preventDefault();
      void openExternalUrl(WIKIWIZ_HOMEPAGE_URL);
    }
  };

  const attributionLink = (
    <a
      className="ww-settings-attribution-link"
      href={WIKIWIZ_HOMEPAGE_URL}
      target="_blank"
      rel="noopener noreferrer"
      data-settings-action="open-attribution"
      onClick={handleAttributionClick}
    >
      WikiWiz by Wizmodget ↗
    </a>
  );

  return (
    <div
      className="ww-settings-backdrop"
      data-settings-backdrop="true"
      data-compact={compact ? "true" : "false"}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={compact ? "ww-settings-sheet" : "ww-settings-modal"}
        role="dialog"
        aria-modal="true"
        aria-label={dialogTitle}
        data-wikiwiz-settings-modal="true"
        data-wikiweb-settings-popover="true"
        data-wikiweb-boundary-popover="true"
        data-settings-layout={compact ? "sheet" : "modal"}
        data-settings-active-tab={activeTab}
      >
        {compact ? (
          <div className="ww-settings-sheet-bar" data-settings-sheet-bar="true">
            <div className="ww-settings-sheet-picker">
              <CustomDropdown<WikiWizSettingsTabId>
                value={activeTab}
                groups={sectionDropdownGroups}
                triggerPrefix={isZh ? "设置 / " : "Settings / "}
                size="sm"
                aria-label={isZh ? "选择设置分类" : "Settings section"}
                data-testid="settings-section-picker"
                onChange={(nextTab) => setActiveTab(nextTab)}
              />
            </div>
            <button
              type="button"
              className="ww-settings-done-btn"
              data-settings-action="close"
              onClick={onClose}
            >
              {isZh ? "完成" : "Done"}
            </button>
          </div>
        ) : (
          <aside
            className="ww-settings-rail"
            role="tablist"
            aria-orientation="vertical"
            aria-label={dialogTitle}
            data-settings-rail="true"
            data-settings-tablist="true"
          >
            <div className="ww-settings-rail-group" data-settings-scope-group="project">
              <div className="ww-settings-rail-heading">
                {isZh ? "当前项目" : "This project"}
              </div>
              {WIKIWIZ_SETTINGS_PROJECT_TAB_IDS.map((tabId) => {
                const active = activeTab === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    role="tab"
                    className="ww-settings-rail-item"
                    aria-selected={active ? "true" : "false"}
                    data-settings-tab={tabId}
                    data-active={active ? "true" : "false"}
                    onClick={() => setActiveTab(tabId)}
                  >
                    {tabMeta[tabId].label}
                  </button>
                );
              })}
            </div>

            <div className="ww-settings-rail-group" data-settings-scope-group="global">
              <div className="ww-settings-rail-heading">
                {isZh ? "所有项目" : "All projects"}
              </div>
              {WIKIWIZ_SETTINGS_GLOBAL_TAB_IDS.map((tabId) => {
                const active = activeTab === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    role="tab"
                    className="ww-settings-rail-item"
                    aria-selected={active ? "true" : "false"}
                    data-settings-tab={tabId}
                    data-active={active ? "true" : "false"}
                    onClick={() => setActiveTab(tabId)}
                  >
                    {tabMeta[tabId].label}
                  </button>
                );
              })}
            </div>

            <footer className="ww-settings-rail-footer" data-settings-attribution="true">
              {attributionLink}
            </footer>
          </aside>
        )}

        <div className="ww-settings-main">
          {!compact ? (
            <header className="ww-settings-head">
              <div className="ww-settings-head-copy">
                <h2 className="ww-settings-head-title">{tabMeta[activeTab].label}</h2>
                <p className="ww-settings-head-scope" data-settings-active-scope="true">
                  {activeScopeLabel}
                </p>
              </div>
              <button
                type="button"
                className="ww-settings-close-btn"
                data-settings-action="close"
                aria-label={boundaryText(t, "boundaryClose")}
                title={boundaryText(t, "boundaryClose")}
                onClick={onClose}
              >
                ×
              </button>
            </header>
          ) : null}

          <div className="ww-settings-body">
            {/* 1. Connections (`D021` + `D024` §2) */}
            {activeTab === "connections" ? (
              <div className="ww-settings-panel" role="tabpanel" data-settings-panel="connections">
                <p className="ww-settings-lead">
                  {isZh
                    ? "控制哪些项目可以相互读取知识库。跨项目访问始终为只读且仅限一层，编辑仍保留在所属项目内。"
                    : "Choose which projects can read each other. Connections are always read-only and one hop deep."}
                </p>

                <ConnectionsReadMapSvg
                  activeName={activeName}
                  peers={peerConnections}
                  isZh={isZh}
                />

                <div className="ww-connections-actions">
                  <button
                    type="button"
                    className="ww-boundary-secondary-btn"
                    data-settings-action="connect-project"
                    disabled={connectionBusyKey !== null}
                    onClick={() => {
                      if (typeof onAddProject === "function") {
                        void onAddProject();
                        return;
                      }
                      if (typeof rpc?.pickFolder === "function") {
                        setConnectionError(null);
                        setConnectionBusyKey("connect-project");
                        void rpc
                          .pickFolder({
                            title: isZh ? "选择另一个项目文件夹" : "Choose another folder…",
                          })
                          .then(async (picked) => {
                            if (picked.cancelled || !picked.folderPath) {
                              return;
                            }
                            if (typeof rpc.registerWorkspace === "function") {
                              await rpc.registerWorkspace({
                                workspacePath: picked.folderPath,
                              });
                            }
                          })
                          .catch((err) => {
                            if (mountedRef.current) {
                              setConnectionError(describeRpcError(err));
                            }
                          })
                          .finally(() => {
                            if (mountedRef.current) {
                              setConnectionBusyKey(null);
                            }
                          });
                      }
                    }}
                  >
                    {isZh ? "+ 连接项目" : "+ Connect project"}
                  </button>
                </div>

                {peerConnections.length === 0 ? (
                  <div className="ww-settings-empty-box" data-connections-empty="true">
                    {isZh
                      ? "目前还没有其他已添加的项目。通过顶部项目切换器添加另一个项目后，即可在此配置单向或双向只读连接。"
                      : "No other projects registered yet. Add another project in the project switcher to configure read-only connections here."}
                  </div>
                ) : compact ? (
                  <div className="ww-connections-cards" data-connections-matrix="true">
                    {peerConnections.map((peer) => (
                      <div
                        key={peer.workspaceId}
                        className="ww-connections-card"
                        data-connection-card={peer.workspaceId}
                      >
                        <div className="ww-connections-peer-name">{peer.name}</div>
                        <div className="ww-connections-card-row">
                          <span className="ww-connections-card-label">
                            {isZh ? `${activeName} 读取 ${peer.name}` : `${activeName} reads ${peer.name}`}
                          </span>
                          <button
                            type="button"
                            role="switch"
                            className="ww-settings-switch"
                            aria-checked={peer.activeReadsPeer ? "true" : "false"}
                            aria-label={`${activeName} reads ${peer.name}`}
                            disabled={connectionBusyKey === `${peer.workspaceId}:activeReadsPeer`}
                            data-connection-toggle="active-reads"
                            data-connection-peer={peer.workspaceId}
                            onClick={() => {
                              void handleToggleConnectionEdge(peer, "activeReadsPeer");
                            }}
                          >
                            <span className="ww-settings-switch-thumb" aria-hidden="true" />
                          </button>
                        </div>
                        <div className="ww-connections-card-row">
                          <span className="ww-connections-card-label">
                            {isZh ? `${peer.name} 读取 ${activeName}` : `${peer.name} reads ${activeName}`}
                          </span>
                          <button
                            type="button"
                            role="switch"
                            className="ww-settings-switch"
                            aria-checked={peer.peerReadsActive ? "true" : "false"}
                            aria-label={`${peer.name} reads ${activeName}`}
                            disabled={connectionBusyKey === `${peer.workspaceId}:peerReadsActive`}
                            data-connection-toggle="reads-active"
                            data-connection-peer={peer.workspaceId}
                            onClick={() => {
                              void handleToggleConnectionEdge(peer, "peerReadsActive");
                            }}
                          >
                            <span className="ww-settings-switch-thumb" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ww-connections-matrix" data-connections-matrix="true">
                    <div className="ww-connections-matrix-head">
                      <span>{isZh ? "项目" : "Project"}</span>
                      <span className="ww-connections-col-head" data-connection-col="active-reads">
                        {isZh ? `${activeName} 读取` : `${activeName} reads`}
                      </span>
                      <span className="ww-connections-col-head" data-connection-col="reads-active">
                        {isZh ? `读取 ${activeName}` : `Reads ${activeName}`}
                      </span>
                    </div>
                    {peerConnections.map((peer) => (
                      <div
                        key={peer.workspaceId}
                        className="ww-connections-row"
                        data-connection-row={peer.workspaceId}
                      >
                        <span className="ww-connections-peer-name">{peer.name}</span>
                        <div className="ww-connections-cell">
                          <button
                            type="button"
                            role="switch"
                            className="ww-settings-switch"
                            aria-checked={peer.activeReadsPeer ? "true" : "false"}
                            aria-label={`${activeName} reads ${peer.name}`}
                            disabled={connectionBusyKey === `${peer.workspaceId}:activeReadsPeer`}
                            data-connection-toggle="active-reads"
                            data-connection-peer={peer.workspaceId}
                            onClick={() => {
                              void handleToggleConnectionEdge(peer, "activeReadsPeer");
                            }}
                          >
                            <span className="ww-settings-switch-thumb" aria-hidden="true" />
                          </button>
                        </div>
                        <div className="ww-connections-cell">
                          <button
                            type="button"
                            role="switch"
                            className="ww-settings-switch"
                            aria-checked={peer.peerReadsActive ? "true" : "false"}
                            aria-label={`${peer.name} reads ${activeName}`}
                            disabled={connectionBusyKey === `${peer.workspaceId}:peerReadsActive`}
                            data-connection-toggle="reads-active"
                            data-connection-peer={peer.workspaceId}
                            onClick={() => {
                              void handleToggleConnectionEdge(peer, "peerReadsActive");
                            }}
                          >
                            <span className="ww-settings-switch-thumb" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {connectionError ? (
                  <p className="ww-boundary-error" role="alert" data-connections-error="true">
                    {connectionError}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* 2. Storage & backup (`D018`) */}
            {activeTab === "storage" ? (
              <div className="ww-settings-panel" role="tabpanel" data-settings-panel="storage">
                <p className="ww-settings-lead">
                  {isZh
                    ? "选择知识库文档的保存位置，并按需开启跨设备私有备份。"
                    : "Choose where your knowledge docs live, and optionally keep a private backup synced across devices."}
                </p>

                <div
                  className="ww-settings-radio-group"
                  role="radiogroup"
                  aria-label={isZh ? "存储位置" : "Storage location"}
                  data-storage-mode-group="true"
                >
                  <button
                    type="button"
                    role="radio"
                    className="ww-settings-radio-card"
                    aria-checked={selectedStorageMode === "managed-separate" ? "true" : "false"}
                    data-storage-mode="managed-separate"
                    data-active={selectedStorageMode === "managed-separate" ? "true" : "false"}
                    onClick={() => {
                      setSelectedStorageMode("managed-separate");
                      setStorageMessage(null);
                      setStorageError(null);
                    }}
                  >
                    <span className="ww-settings-card-title">
                      {isZh ? "与项目文件分开存放" : "Keep separate from project files"}
                    </span>
                    <span className="ww-settings-card-desc">
                      {isZh
                        ? "纯 Markdown 文档和独立历史保存在 WikiWiz 管理目录中，不改动项目文件夹。未开启私有备份前仅保留在本机。"
                        : "Plain Markdown and private history live in a WikiWiz-managed folder, leaving your project folder untouched. Stays on this computer until backup is turned on."}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    className="ww-settings-radio-card"
                    aria-checked={selectedStorageMode === "in-repo" ? "true" : "false"}
                    data-storage-mode="in-repo"
                    data-active={selectedStorageMode === "in-repo" ? "true" : "false"}
                    onClick={() => {
                      setSelectedStorageMode("in-repo");
                      setStorageMessage(null);
                      setStorageError(null);
                    }}
                  >
                    <span className="ww-settings-card-title">
                      {isZh ? "保存在项目文件夹内" : "Save inside the project folder"}
                    </span>
                    <span className="ww-settings-card-desc">
                      {isZh
                        ? "文档随项目一起保存和流转，任何有该项目访问权限的人都能看到。"
                        : "Docs live inside your project folder and travel with the project's normal sharing and build flow."}
                    </span>
                  </button>
                </div>

                {selectedStorageMode === "in-repo" && storageStatus.isGitRepo ? (
                  <div className="ww-settings-subsection" data-storage-history-mode="true">
                    <div className="ww-settings-subhead">
                      {isZh ? "历史保存方式" : "How updates are saved"}
                    </div>
                    <div className="ww-settings-radio-group" role="radiogroup">
                      <button
                        type="button"
                        role="radio"
                        className="ww-settings-radio-card"
                        aria-checked={selectedInRepoHistoryMode === "with-project" ? "true" : "false"}
                        data-storage-history="with-project"
                        data-active={selectedInRepoHistoryMode === "with-project" ? "true" : "false"}
                        onClick={() => {
                          setSelectedInRepoHistoryMode("with-project");
                          void handleSaveStorageConfig({ inRepoHistoryMode: "with-project" });
                        }}
                      >
                        <span className="ww-settings-card-title">
                          {isZh ? "随我的项目改动一并保存" : "Save alongside my project changes"}
                        </span>
                        <span className="ww-settings-card-desc">
                          {isZh
                            ? "写入干净的 Markdown 文件，不单独创建后台历史记录。"
                            : "Writes clean Markdown files without creating separate background history entries."}
                        </span>
                      </button>

                      <button
                        type="button"
                        role="radio"
                        className="ww-settings-radio-card"
                        aria-checked={selectedInRepoHistoryMode === "auto-background" ? "true" : "false"}
                        data-storage-history="auto-background"
                        data-active={selectedInRepoHistoryMode === "auto-background" ? "true" : "false"}
                        onClick={() => {
                          setSelectedInRepoHistoryMode("auto-background");
                          void handleSaveStorageConfig({ inRepoHistoryMode: "auto-background" });
                        }}
                      >
                        <span className="ww-settings-card-title">
                          {isZh ? "在后台自动保存" : "Save automatically in the background"}
                        </span>
                        <span className="ww-settings-card-desc">
                          {isZh
                            ? "仅对知识文档后台自动保存快照，不触碰其他未保存代码。"
                            : "Saves knowledge snapshots automatically after the quiet undo window without touching code edits."}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {storageStatus.pendingGitInitChoice ? (
                  <div
                    className="ww-settings-callout ww-settings-callout-caution"
                    role="region"
                    data-storage-git-init-prompt="true"
                  >
                    <span className="ww-settings-callout-title">
                      {isZh
                        ? "检测到此文件夹已启用版本历史"
                        : "Version history detected in this folder"}
                    </span>
                    <span className="ww-settings-callout-desc">
                      {isZh
                        ? "请选择如何保存知识库文档的更新："
                        : "Choose how WikiWiz should save updates inside this project folder:"}
                    </span>
                    <div className="ww-settings-callout-actions">
                      <button
                        type="button"
                        className="ww-boundary-secondary-btn"
                        data-storage-git-init-choice="with-project"
                        disabled={storageBusy}
                        onClick={() => {
                          setSelectedInRepoHistoryMode("with-project");
                          void handleSaveStorageConfig({
                            inRepoHistoryMode: "with-project",
                            pendingGitInitChoice: false,
                          });
                        }}
                      >
                        {isZh ? "随我的项目改动一并保存" : "Save alongside my project changes"}
                      </button>
                      <button
                        type="button"
                        className="ww-boundary-secondary-btn"
                        data-storage-git-init-choice="auto-background"
                        disabled={storageBusy}
                        onClick={() => {
                          setSelectedInRepoHistoryMode("auto-background");
                          void handleSaveStorageConfig({
                            inRepoHistoryMode: "auto-background",
                            pendingGitInitChoice: false,
                          });
                        }}
                      >
                        {isZh ? "在后台自动保存" : "Save automatically in the background"}
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="ww-settings-inline-actions">
                  <button
                    type="button"
                    className="ww-boundary-secondary-btn"
                    data-storage-action="move-location"
                    disabled={storageBusy || selectedStorageMode === storageStatus.mode}
                    onClick={() => {
                      void handleMoveStorageLocation();
                    }}
                  >
                    {isZh ? "迁移存储位置" : "Move storage location"}
                  </button>
                </div>

                {selectedStorageMode !== "in-repo" ? (
                  <>
                    <div className="ww-settings-divider" aria-hidden="true" />

                    <div className="ww-settings-subsection" data-storage-backup-section="true">
                      <div className="ww-settings-toggle-row">
                        <div className="ww-boundary-toggle-copy">
                          <span className="ww-settings-card-title">
                            {isZh ? "私有备份与设备同步" : "Private backup & device sync"}
                          </span>
                          <span className="ww-settings-card-desc">
                            {isZh
                              ? "使用你自己的私有仓库自动备份并在其他电脑上自动关联。"
                              : "Back up to your own private repository and reconnect automatically on other computers."}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          className="ww-settings-switch"
                          aria-checked={backupEnabled ? "true" : "false"}
                          aria-label={isZh ? "启用私有备份与设备同步" : "Private backup & device sync"}
                          data-storage-backup-toggle="true"
                          disabled={storageBusy}
                          onClick={() => {
                            const next = !backupEnabled;
                            setBackupEnabled(next);
                            setStorageError(null);
                            setStorageMessage(null);
                            if (!next || backupRemoteUrl.trim().length > 0) {
                              void handleSaveStorageConfig({ backupEnabled: next });
                            }
                          }}
                        >
                          <span className="ww-settings-switch-thumb" aria-hidden="true" />
                        </button>
                      </div>

                      {backupEnabled ? (
                        <div className="ww-settings-backup-fields">
                          <div className="ww-settings-radio-group" role="radiogroup">
                            <button
                              type="button"
                              role="radio"
                              className="ww-settings-radio-card"
                              aria-checked={backupScope === "unified" ? "true" : "false"}
                              data-storage-backup-scope="unified"
                              data-active={backupScope === "unified" ? "true" : "false"}
                              onClick={() => {
                                setBackupScope("unified");
                                if (backupRemoteUrl.trim().length > 0) {
                                  void handleSaveStorageConfig({ backupScope: "unified" });
                                }
                              }}
                            >
                              <span className="ww-settings-card-title">
                                {isZh ? "所有项目共用一个备份" : "One backup for all my projects"}
                              </span>
                              <span className="ww-settings-card-desc">
                                {isZh
                                  ? "连接一次私有备份，所有独立存放的项目共用并自动匹配。"
                                  : "Connect one private backup once; all separate projects back up together."}
                              </span>
                            </button>

                            <button
                              type="button"
                              role="radio"
                              className="ww-settings-radio-card"
                              aria-checked={backupScope === "dedicated" ? "true" : "false"}
                              data-storage-backup-scope="dedicated"
                              data-active={backupScope === "dedicated" ? "true" : "false"}
                              onClick={() => {
                                setBackupScope("dedicated");
                                if (backupRemoteUrl.trim().length > 0) {
                                  void handleSaveStorageConfig({ backupScope: "dedicated" });
                                }
                              }}
                            >
                              <span className="ww-settings-card-title">
                                {isZh ? "仅此项目使用独立备份" : "Separate backup just for this project"}
                              </span>
                              <span className="ww-settings-card-desc">
                                {isZh
                                  ? "适合与特定协作者共享单个项目而无需暴露其他项目。"
                                  : "Use a dedicated private backup when sharing just this project with teammates."}
                              </span>
                            </button>
                          </div>

                          <div className="ww-settings-field-row">
                            <input
                              type="text"
                              className="ww-boundary-input"
                              spellCheck={false}
                              autoComplete="off"
                              data-storage-backup-remote="true"
                              aria-label={isZh ? "私有备份地址" : "Private backup URL"}
                              placeholder="https://github.com/you/my-wiki-backup.git"
                              value={backupRemoteUrl}
                              onChange={(event) => setBackupRemoteUrl(event.currentTarget.value)}
                            />
                            <button
                              type="button"
                              className="ww-boundary-secondary-btn"
                              data-storage-action="save-backup"
                              disabled={storageBusy}
                              onClick={() => {
                                void handleSaveStorageConfig();
                              }}
                            >
                              {isZh ? "保存备份地址" : "Save"}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      <div className="ww-settings-status-footer">
                        <span className="ww-settings-status-text" data-storage-sync-status="true">
                          {formatSyncHealthLabel(storageStatus.syncHealth, isZh)}
                          {formatHumanTimestamp(storageStatus.lastSyncedAt, isZh)
                            ? ` · ${formatHumanTimestamp(storageStatus.lastSyncedAt, isZh)}`
                            : ""}
                        </span>
                        <button
                          type="button"
                          className="ww-boundary-secondary-btn"
                          data-storage-action="sync-now"
                          disabled={storageBusy}
                          onClick={() => {
                            void handleSyncStorageNow();
                          }}
                        >
                          {isZh ? "立即备份" : "Back up now"}
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="ww-settings-card-desc" data-storage-inrepo-backup-note="true">
                    {isZh
                      ? "私有备份仅适用于分开存放的知识库；保存在项目文件夹内的文档会随项目本身的仓库一起流转。"
                      : "Private backup is scoped to separate storage because files inside the project folder travel with your project's own repository."}
                  </p>
                )}

                {storageMessage ? (
                  <p className="ww-boundary-saved" role="status" data-storage-message="true">
                    {storageMessage}
                  </p>
                ) : null}
                {storageError ? (
                  <p className="ww-boundary-error" role="alert" data-storage-error="true">
                    {storageError}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* 3. Approvals (`D019`) */}
            {activeTab === "approvals" ? (
              <div className="ww-settings-panel" role="tabpanel" data-settings-panel="approvals">
                <p className="ww-settings-lead">
                  {isZh
                    ? "决定哪些 AI 建议会自动保存（并支持一键撤销），哪些必须在收件箱等待你确认。"
                    : "Choose which updates save quietly with 1-click Undo and which wait in Inbox for your OK."}
                </p>

                <div
                  className="ww-settings-radio-group"
                  role="radiogroup"
                  aria-label={isZh ? "审批预设" : "Approval preset"}
                  data-approvals-presets="true"
                >
                  {APPROVAL_PRESETS.map((preset) => {
                    const active = approvalData.settings.preset === preset;
                    const title =
                      preset === "strict"
                        ? isZh
                          ? "严格"
                          : "Strict"
                        : preset === "balanced"
                          ? isZh
                            ? "均衡（默认）"
                            : "Balanced (Default)"
                          : isZh
                            ? "自动为主"
                            : "Hands-off";
                    const desc =
                      preset === "strict"
                        ? isZh
                          ? "正式文档的所有修改都先在收件箱等待你确认。"
                          : "Every change to official docs waits in Inbox for your review."
                        : preset === "balanced"
                          ? isZh
                            ? "自动保存常规清理、事实更新、已验证陷阱和你在对话中直接要求的修改；核心决策与规范留在收件箱。"
                            : "Auto-saves housekeeping, factual updates, verified traps, and chat-requested edits; holds core decisions & specs in Inbox."
                          : isZh
                            ? "几乎所有更新都会自动保存至最近更改并提供一键撤销，仅保留安全底线在收件箱。"
                            : "Auto-saves nearly all updates with 1-click Undo, reserving Inbox strictly for the safety floor.";
                    return (
                      <button
                        key={preset}
                        type="button"
                        role="radio"
                        className="ww-settings-radio-card"
                        aria-checked={active ? "true" : "false"}
                        data-approval-preset={preset}
                        data-active={active ? "true" : "false"}
                        disabled={approvalsBusy}
                        onClick={() => {
                          void handleUpdateApprovalPreset(preset);
                        }}
                      >
                        <span className="ww-settings-card-title">{title}</span>
                        <span className="ww-settings-card-desc">{desc}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="ww-settings-callout" data-approvals-hard-floor="true">
                  <span className="ww-settings-callout-title">
                    {isZh ? "始终进入收件箱的安全底线" : "Always-Inbox safety floor"}
                  </span>
                  <span className="ww-settings-callout-desc">
                    {isZh
                      ? "删除或归档正式文档、标记内容冲突以及多人同步冲突，在任何模式下都会始终进入收件箱等待确认。"
                      : "Deleting or archiving official docs, flagging contradictions, and multi-author sync conflicts always wait in Inbox across all presets."}
                  </span>
                </div>

                <div className="ww-settings-disclosure" data-approvals-customize="true">
                  <button
                    type="button"
                    className="ww-settings-disclosure-trigger"
                    aria-expanded={customizeApprovalsOpen ? "true" : "false"}
                    data-approvals-action="toggle-customize"
                    onClick={() => setCustomizeApprovalsOpen((prev) => !prev)}
                  >
                    <span>{isZh ? "按分类自定义" : "Customize by category"}</span>
                    <span className="ww-settings-disclosure-caret" aria-hidden="true">
                      {customizeApprovalsOpen ? "▾" : "▸"}
                    </span>
                  </button>

                  {customizeApprovalsOpen ? (
                    <div className="ww-settings-category-list" data-approvals-category-list="true">
                      {approvalCategoryRows.map((row) => {
                        const action = approvalData.effectiveByCategory[row.id];
                        const isAuto = action === "auto-save";
                        const nextAction: ApprovalCategoryAction = isAuto ? "inbox" : "auto-save";
                        return (
                          <div
                            key={row.id}
                            className="ww-settings-category-row"
                            data-approval-category={row.id}
                          >
                            <div className="ww-settings-category-copy">
                              <span className="ww-settings-category-title">{row.title}</span>
                              <span className="ww-settings-category-desc">{row.description}</span>
                            </div>
                            <button
                              type="button"
                              className={
                                isAuto
                                  ? "ww-settings-category-pill ww-settings-pill-auto"
                                  : "ww-settings-category-pill ww-settings-pill-inbox"
                              }
                              data-approval-pill={action}
                              data-approval-category-toggle={row.id}
                              disabled={approvalsBusy}
                              onClick={() => {
                                void handleToggleApprovalCategory(row.id, nextAction);
                              }}
                            >
                              {isAuto
                                ? isZh
                                  ? "自动保存"
                                  : "Auto-save"
                                : isZh
                                  ? "在收件箱等待确认"
                                  : "Wait in Inbox"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                {approvalsError ? (
                  <p className="ww-boundary-error" role="alert" data-approvals-error="true">
                    {approvalsError}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* 4. Planner (`D016` / `D024` §1) */}
            {activeTab === "planner" ? (
              <div className="ww-settings-panel" role="tabpanel" data-settings-panel="planner">
                <p className="ww-settings-lead">
                  {boundaryText(t, "plannerDescription")}
                </p>

                <div
                  className="ww-settings-radio-group"
                  role="radiogroup"
                  aria-label={boundaryText(t, "plannerModeLabel")}
                  data-planning-mode-group="true"
                >
                  <button
                    type="button"
                    role="radio"
                    className="ww-settings-radio-card"
                    data-planning-mode="external-tracker"
                    data-active={planningDraft.mode === "external-tracker" ? "true" : "false"}
                    aria-checked={planningDraft.mode === "external-tracker" ? "true" : "false"}
                    onClick={() => {
                      setPlanningError(null);
                      setPlanningSaved(false);
                      setPlanningDraft((prev) => ({ ...prev, mode: "external-tracker" }));
                    }}
                  >
                    <span className="ww-settings-card-title">
                      {isZh ? "独立任务看板" : "Separate task tracker"}
                    </span>
                    <span className="ww-settings-card-desc">
                      {boundaryText(t, "plannerModeExternalHint")}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    className="ww-settings-radio-card"
                    data-planning-mode="knowledge-only"
                    data-active={planningDraft.mode === "knowledge-only" ? "true" : "false"}
                    aria-checked={planningDraft.mode === "knowledge-only" ? "true" : "false"}
                    onClick={() => {
                      setPlanningError(null);
                      setPlanningSaved(false);
                      setPlanningDraft((prev) => ({ ...prev, mode: "knowledge-only", adapter: "none" }));
                    }}
                  >
                    <span className="ww-settings-card-title">
                      {isZh ? "仅知识库" : "Knowledge only"}
                    </span>
                    <span className="ww-settings-card-desc">
                      {boundaryText(t, "plannerModeKnowledgeOnlyHint")}
                    </span>
                  </button>
                </div>

                {planningDraft.mode === "external-tracker" ? (
                  <div className="ww-settings-subsection" data-planning-presets="true">
                    <span className="ww-boundary-label">
                      {boundaryText(t, "plannerPresetLabel")}
                    </span>
                    <CustomDropdown<WorkspacePlanningPreset>
                      value={planningDraft.preset}
                      options={plannerDropdownOptions}
                      aria-label={boundaryText(t, "plannerPresetLabel")}
                      data-testid="planner-preset-dropdown"
                      onChange={(preset) => {
                        setPlanningError(null);
                        setPlanningSaved(false);
                        setPlanningDraft((prev) => applyPlanningPreset(prev, preset));
                      }}
                    />

                    {planningDraft.preset === "custom" ? (
                      <div className="ww-settings-custom-planner">
                        <label className="ww-boundary-label" htmlFor="ww-planner-label">
                          {boundaryText(t, "plannerTrackerNameLabel")}
                        </label>
                        <input
                          id="ww-planner-label"
                          className="ww-boundary-input"
                          type="text"
                          data-planning-field="tracker-label"
                          placeholder={boundaryText(t, "plannerTrackerNamePlaceholder")}
                          value={planningDraft.trackerLabel}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            setPlanningDraft((prev) => ({ ...prev, trackerLabel: value }));
                          }}
                        />
                        <label className="ww-boundary-label" htmlFor="ww-planner-schemes">
                          {boundaryText(t, "plannerUriSchemesLabel")}
                        </label>
                        <input
                          id="ww-planner-schemes"
                          className="ww-boundary-input"
                          type="text"
                          spellCheck={false}
                          data-planning-field="uri-schemes"
                          placeholder={boundaryText(t, "plannerUriSchemesPlaceholder")}
                          value={planningDraft.uriSchemesText}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            setPlanningDraft((prev) => ({ ...prev, uriSchemesText: value }));
                          }}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {planningError !== null ? (
                  <p className="ww-boundary-error" role="alert" data-planning-error="true">
                    {planningError}
                  </p>
                ) : null}
                {planningSaved && planningError === null ? (
                  <p className="ww-boundary-saved" role="status" data-planning-saved="true">
                    {boundaryText(t, "plannerSaved")}
                  </p>
                ) : null}

                <div className="ww-boundary-actions">
                  <button
                    type="button"
                    className="ww-boundary-primary-btn"
                    data-planning-action="save"
                    disabled={planningSaving}
                    aria-busy={planningSaving ? "true" : "false"}
                    onClick={() => {
                      void handleSavePlanning();
                    }}
                  >
                    {planningSaving ? boundaryText(t, "plannerSaving") : boundaryText(t, "plannerSave")}
                  </button>
                </div>
              </div>
            ) : null}

            {/* 5. Background AI (`D023` + `D024` §1) */}
            {activeTab === "background-ai" ? (
              <div className="ww-settings-panel" role="tabpanel" data-settings-panel="background-ai">
                <div className="ww-settings-subsection">
                  <span className="ww-boundary-label">
                    {isZh ? "后台 AI 来源" : "Background AI source"}
                  </span>
                  <CustomDropdown<BackgroundAiSource>
                    value={aiSettings.source}
                    options={aiSourceOptions}
                    aria-label={isZh ? "后台 AI 来源" : "Background AI source"}
                    data-testid="background-ai-source-dropdown"
                    disabled={aiBusy}
                    onChange={(nextSource) => {
                      void handleUpdateGlobalAi({ source: nextSource });
                    }}
                  />
                </div>

                {aiSettings.source === "host-builtin" ? (
                  <div className="ww-settings-subsection" data-ai-source-panel="host-builtin">
                    {aiSettings.capabilities.hostBuiltinAvailable && hostModelOptions.length > 0 ? (
                      <>
                        <span className="ww-boundary-label">
                          {isZh ? "日常后台模型" : "Routine background model"}
                        </span>
                        <CustomDropdown<string>
                          value={aiSettings.modelId ?? ""}
                          options={hostModelOptions}
                          placeholder={isZh ? "选择内置模型" : "Choose built-in model"}
                          aria-label={isZh ? "选择宿主内置模型" : "Select host built-in model"}
                          data-testid="background-ai-host-model-dropdown"
                          disabled={aiBusy}
                          onChange={(modelId) => {
                            void handleUpdateGlobalAi({ source: "host-builtin", modelId });
                          }}
                        />
                      </>
                    ) : null}
                    <div className="ww-settings-callout">
                      <span className="ww-settings-callout-title">
                        {aiSettings.capabilities.hostBuiltinAvailable
                          ? isZh
                            ? "宿主内置模型已就绪"
                            : "Host built-in AI ready"
                          : aiSettings.capabilities.hostAgentAvailable
                            ? isZh
                              ? "后台助手已就绪"
                              : "Background agent ready"
                            : isZh
                              ? "当前宿主未提供内置后台模型"
                              : "Built-in model unavailable in this host"}
                      </span>
                      <span className="ww-settings-callout-desc">
                        {aiSettings.capabilities.reason ||
                          (isZh
                            ? "使用当前应用的已有登录态运行，无需额外 API 密钥。"
                            : "Uses your current app's existing session with no separate API key needed.")}
                      </span>
                      {!aiSettings.capabilities.hostBuiltinAvailable ? (
                        <div className="ww-settings-callout-actions">
                          <button
                            type="button"
                            className="ww-boundary-secondary-btn"
                            data-ai-action="switch-to-ollama"
                            disabled={aiBusy}
                            onClick={() => {
                              void handleUpdateGlobalAi({ source: "ollama" });
                            }}
                          >
                            {isZh ? "本地模型" : "Local model"}
                          </button>
                          <button
                            type="button"
                            className="ww-boundary-secondary-btn"
                            data-ai-action="switch-to-api-key"
                            disabled={aiBusy}
                            onClick={() => {
                              void handleUpdateGlobalAi({ source: "api-key" });
                            }}
                          >
                            {isZh ? "API 密钥" : "API key"}
                          </button>
                          <button
                            type="button"
                            className="ww-boundary-ghost-btn"
                            data-ai-action="test-connection"
                            disabled={aiBusy}
                            onClick={() => {
                              void handleTestAiConnection();
                            }}
                          >
                            {isZh ? "测试连接" : "Test connection"}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {aiSettings.source === "ollama" ? (
                  <div className="ww-settings-subsection" data-ai-source-panel="ollama">
                    <label className="ww-boundary-label" htmlFor="ww-ollama-url">
                      {isZh ? "本地服务地址" : "Ollama endpoint"}
                    </label>
                    <div className="ww-settings-field-row">
                      <input
                        id="ww-ollama-url"
                        type="text"
                        className="ww-boundary-input"
                        spellCheck={false}
                        data-ai-field="ollama-url"
                        value={aiOllamaUrl}
                        onChange={(event) => setAiOllamaUrl(event.currentTarget.value)}
                      />
                      <button
                        type="button"
                        className="ww-boundary-secondary-btn"
                        data-ai-action="detect-ollama"
                        disabled={aiBusy}
                        onClick={() => {
                          void handleDetectOllamaModels();
                        }}
                      >
                        {isZh ? "检测本地模型" : "Detect models"}
                      </button>
                    </div>

                    <span className="ww-boundary-label">
                      {isZh ? "本地模型" : "Model"}
                    </span>
                    <CustomDropdown<string>
                      value={aiSettings.ollamaModel ?? ""}
                      options={ollamaModelOptions}
                      placeholder={
                        isZh ? "点击上方“检测本地模型”获取列表" : "Click Detect models to choose"
                      }
                      aria-label={isZh ? "选择本地模型" : "Select Ollama model"}
                      data-testid="background-ai-ollama-model-dropdown"
                      disabled={aiBusy || ollamaModelOptions.length === 0}
                      onChange={(modelId) => {
                        void handleUpdateGlobalAi({
                          source: "ollama",
                          ollamaBaseUrl: aiOllamaUrl.trim() || "http://127.0.0.1:11434",
                          ollamaModel: modelId,
                        });
                      }}
                    />
                  </div>
                ) : null}

                {aiSettings.source === "api-key" ? (
                  <div className="ww-settings-subsection" data-ai-source-panel="api-key">
                    <span className="ww-boundary-label">
                      {isZh ? "服务商" : "Provider"}
                    </span>
                    <CustomDropdown<AiApiKeyProvider>
                      value={aiSelectedProvider}
                      options={apiKeyProviderOptions}
                      aria-label={isZh ? "API 服务商" : "API provider"}
                      data-testid="background-ai-provider-dropdown"
                      disabled={aiBusy}
                      onChange={(provider) => {
                        setAiSelectedProvider(provider);
                        setAiEnvVarNameInput(defaultEnvVarForProvider(provider));
                        void handleUpdateGlobalAi({ source: "api-key", provider });
                      }}
                    />

                    <label className="ww-boundary-label" htmlFor="ww-ai-api-key-model">
                      {isZh ? "模型" : "Model"}
                    </label>
                    <input
                      id="ww-ai-api-key-model"
                      type="text"
                      className="ww-boundary-input"
                      spellCheck={false}
                      data-ai-field="api-key-model"
                      placeholder={defaultModelForProvider(aiSelectedProvider)}
                      value={aiApiKeyModelInput}
                      onChange={(event) => setAiApiKeyModelInput(event.currentTarget.value)}
                      onBlur={() => {
                        const trimmed = aiApiKeyModelInput.trim() || null;
                        if (trimmed !== (aiSettings.apiKeyModel ?? null)) {
                          void handleUpdateGlobalAi({
                            source: "api-key",
                            provider: aiSelectedProvider,
                            apiKeyModel: trimmed,
                          });
                        }
                      }}
                    />

                    {aiSelectedProvider === "openai-compatible" ? (
                      <>
                        <label className="ww-boundary-label" htmlFor="ww-ai-api-key-base-url">
                          {isZh ? "接口地址 (Base URL)" : "Base URL"}
                        </label>
                        <input
                          id="ww-ai-api-key-base-url"
                          type="text"
                          className="ww-boundary-input"
                          spellCheck={false}
                          data-ai-field="api-key-base-url"
                          placeholder="https://api.example.com/v1"
                          value={aiApiKeyBaseUrlInput}
                          onChange={(event) => setAiApiKeyBaseUrlInput(event.currentTarget.value)}
                          onBlur={() => {
                            const trimmed = aiApiKeyBaseUrlInput.trim() || null;
                            if (trimmed !== (aiSettings.apiKeyBaseUrl ?? null)) {
                              void handleUpdateGlobalAi({
                                source: "api-key",
                                provider: "openai-compatible",
                                apiKeyBaseUrl: trimmed,
                              });
                            }
                          }}
                        />
                      </>
                    ) : null}

                    <span className="ww-boundary-label">
                      {isZh ? "密钥保存方式" : "Key storage"}
                    </span>
                    <div
                      className="ww-settings-seg-wrap"
                      role="group"
                      aria-label={isZh ? "密钥保存方式" : "Key storage"}
                      data-ai-storage-selector="true"
                    >
                      <button
                        type="button"
                        className="ww-settings-seg-btn"
                        aria-pressed={aiKeyStorageChoice === "keychain" ? "true" : "false"}
                        data-ai-storage-choice="keychain"
                        onClick={() => setAiKeyStorageChoice("keychain")}
                      >
                        {isZh ? "系统钥匙串" : "OS keychain"}
                      </button>
                      <button
                        type="button"
                        className="ww-settings-seg-btn"
                        aria-pressed={aiKeyStorageChoice === "env-var-ref" ? "true" : "false"}
                        data-ai-storage-choice="env-var-ref"
                        onClick={() => setAiKeyStorageChoice("env-var-ref")}
                      >
                        {isZh ? "环境变量" : "Env variable"}
                      </button>
                      <button
                        type="button"
                        className="ww-settings-seg-btn"
                        aria-pressed={aiKeyStorageChoice === "session-memory" ? "true" : "false"}
                        data-ai-storage-choice="session-memory"
                        onClick={() => setAiKeyStorageChoice("session-memory")}
                      >
                        {isZh ? "仅限本次会话" : "This session only"}
                      </button>
                    </div>

                    {aiKeyStorageChoice === "env-var-ref" ? (
                      <>
                        <label className="ww-boundary-label" htmlFor="ww-ai-env-var">
                          {isZh ? "环境变量名称" : "Environment variable name"}
                        </label>
                        <div className="ww-settings-field-row">
                          <input
                            id="ww-ai-env-var"
                            type="text"
                            className="ww-boundary-input"
                            autoComplete="off"
                            spellCheck={false}
                            data-ai-field="api-key-env-var"
                            placeholder={defaultEnvVarForProvider(aiSelectedProvider)}
                            value={aiEnvVarNameInput}
                            onChange={(event) => setAiEnvVarNameInput(event.currentTarget.value)}
                          />
                          <button
                            type="button"
                            className="ww-boundary-primary-btn"
                            data-ai-action="save-api-key"
                            disabled={aiBusy || aiEnvVarNameInput.trim().length === 0}
                            onClick={() => {
                              void handleSaveApiKey();
                            }}
                          >
                            {isZh ? "保存密钥" : "Save key"}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <label className="ww-boundary-label" htmlFor="ww-ai-api-key">
                          {isZh ? "API 密钥（仅用于写入保存）" : "API key (write-only)"}
                        </label>
                        <div className="ww-settings-field-row">
                          <input
                            id="ww-ai-api-key"
                            type="password"
                            className="ww-boundary-input"
                            autoComplete="off"
                            spellCheck={false}
                            data-ai-field="api-key-input"
                            placeholder={
                              aiSettings.credential.hasApiKey
                                ? isZh
                                  ? "输入新密钥以替换"
                                  : "Enter a new key to replace"
                                : isZh
                                  ? "粘贴你的 API 密钥"
                                  : "Paste your API key"
                            }
                            value={aiApiKeyInput}
                            onChange={(event) => setAiApiKeyInput(event.currentTarget.value)}
                          />
                          <button
                            type="button"
                            className="ww-boundary-primary-btn"
                            data-ai-action="save-api-key"
                            disabled={aiBusy || aiApiKeyInput.trim().length === 0}
                            onClick={() => {
                              void handleSaveApiKey();
                            }}
                          >
                            {isZh ? "保存密钥" : "Save key"}
                          </button>
                        </div>
                      </>
                    )}

                    <div className="ww-settings-status-footer">
                      <span className="ww-settings-status-text" data-ai-credential-status="true">
                        {formatCredentialStorageLabel(
                          aiSettings.credential.storageKind,
                          aiSettings.credential.keyHint,
                          aiSettings.credential.envVarName,
                          isZh,
                        )}
                      </span>
                      {aiSettings.credential.hasApiKey ? (
                        <button
                          type="button"
                          className="ww-boundary-secondary-btn"
                          data-ai-action="delete-api-key"
                          disabled={aiBusy}
                          onClick={() => {
                            void handleDeleteApiKey();
                          }}
                        >
                          {isZh ? "移除密钥" : "Remove key"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {aiSettings.source === "off" ? (
                  <div className="ww-settings-callout" data-ai-source-panel="off">
                    <span className="ww-settings-callout-title">
                      {isZh ? "已开启仅规则模式" : "Rules-only mode active"}
                    </span>
                    <span className="ww-settings-callout-desc">
                      {isZh
                        ? "文档阅读、搜索、规则校验、收件箱审阅、私有备份以及清扫器的确定性检查（矛盾、重复笔记、过期规范）均正常离线运行；仅暂停后台 AI 摘要与行内改写。"
                        : "Reading, search, rule checks, Inbox, private backup, and deterministic Sweeper audits (contradictions, duplicates, stale specs) all run offline. Only AI summaries and inline rewrites pause."}
                    </span>
                  </div>
                ) : null}

                {aiSettings.source !== "off" &&
                !(aiSettings.source === "host-builtin" && !aiSettings.capabilities.hostBuiltinAvailable) ? (
                  <div className="ww-settings-inline-actions">
                    <button
                      type="button"
                      className="ww-boundary-secondary-btn"
                      data-ai-action="test-connection"
                      disabled={aiBusy}
                      onClick={() => {
                        void handleTestAiConnection();
                      }}
                    >
                      {isZh ? "测试连接" : "Test connection"}
                    </button>
                  </div>
                ) : null}

                {aiTestMessage ? (
                  <p className="ww-boundary-saved" role="status" data-ai-test-result="true">
                    {aiTestMessage}
                  </p>
                ) : null}
                {aiError ? (
                  <p className="ww-boundary-error" role="alert" data-ai-error="true">
                    {aiError}
                  </p>
                ) : null}

                <div className="ww-settings-divider" aria-hidden="true" />

                <div className="ww-settings-toggle-row">
                  <div className="ww-settings-label-row">
                    <span className="ww-settings-card-title">
                      {isZh ? "自动审阅已结束的对话" : "Auto-review finished chats"}
                    </span>
                    <span
                      className="ww-settings-tip-wrap"
                      data-open={autoReviewTipOpen ? "true" : "false"}
                    >
                      <button
                        type="button"
                        className="ww-settings-tip-btn"
                        aria-label={isZh ? "关于自动审阅已结束的对话" : "About auto-review finished chats"}
                        aria-expanded={autoReviewTipOpen ? "true" : "false"}
                        data-ai-auto-review-tip-trigger="true"
                        onClick={() => setAutoReviewTipOpen((prev) => !prev)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape" && autoReviewTipOpen) {
                            event.stopPropagation();
                            setAutoReviewTipOpen(false);
                          }
                        }}
                      >
                        ?
                      </button>
                      <span
                        className="ww-settings-tip-bubble"
                        role="tooltip"
                        data-ai-auto-review-tip="true"
                      >
                        {isZh
                          ? "适用于所有项目。清扫器会在对话结束后整理遗漏重点，并巡检整个知识库中的内容矛盾、重复笔记、过期规范与可归档笔记；对话进行中助手仍可实时记录。"
                          : "Applies to all projects. Sweeper reviews finished chats and audits your wiki for contradictions, duplicate notes, stale specs, and promoted notes ready to archive. Live tools still capture notes during active chats."}
                      </span>
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    className="ww-settings-switch"
                    data-ai-auto-review-toggle="true"
                    aria-checked={aiSettings.autoReviewFinishedChats ? "true" : "false"}
                    aria-label={isZh ? "自动审阅已结束的对话" : "Auto-review finished chats"}
                    disabled={aiBusy}
                    onClick={() => {
                      void handleUpdateGlobalAi({
                        autoReviewFinishedChats: !aiSettings.autoReviewFinishedChats,
                      });
                    }}
                  >
                    <span className="ww-settings-switch-thumb" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : null}

            {/* 6. Updates (`D016` / `D024` §1, `WOS-200` / `WOS-210`) */}
            {activeTab === "updates" ? (() => {
              const latestVersion =
                (updateApplyResult?.installedVersion ?? updateResult?.latestVersion ?? "").trim();
              const isAvailable =
                updateResult?.status === "update-available" && latestVersion.length > 0;
              const releaseCandidate =
                updateResult?.releaseNotesUrl ?? updateResult?.releaseUrl ?? null;
              const releaseUrl =
                typeof releaseCandidate === "string" && releaseCandidate.trim().length > 0
                  ? releaseCandidate.trim()
                  : null;
              const canSelfUpdate =
                updateResult?.canSelfUpdate === true && typeof onApplyUpdate === "function";
              const canReload =
                typeof onReloadHostWindow === "function" &&
                updateApplyResult?.canReloadHost !== false;
              const provenance =
                updateApplyResult?.installProvenance ?? updateResult?.installProvenance;
              const hasExplicitManualCommand =
                updateResult !== null &&
                updateResult !== undefined &&
                Object.prototype.hasOwnProperty.call(updateResult, "manualUpgradeCommand") &&
                updateResult.manualUpgradeCommand !== undefined;
              const cmdCandidate =
                updateApplyResult !== null && updateApplyResult !== undefined
                  ? updateApplyResult.manualFallbackCommand
                  : hasExplicitManualCommand
                    ? updateResult.manualUpgradeCommand
                    : (updateResult?.upgradeCommand ?? null);
              const manualCommand =
                typeof cmdCandidate === "string" && cmdCandidate.trim().length > 0
                  ? cmdCandidate.trim()
                  : null;
              const applyErrorText =
                (updateErrorMessage && updateErrorMessage.trim().length > 0
                  ? updateErrorMessage.trim()
                  : updateApplyResult?.error && updateApplyResult.error.trim().length > 0
                    ? updateApplyResult.error.trim()
                    : "");
              const restartHintText =
                updateApplyResult?.restartHint && updateApplyResult.restartHint.trim().length > 0
                  ? updateApplyResult.restartHint.trim()
                  : modalText(
                      t,
                      isZh,
                      "updateBannerRestartEditor",
                      "Restart editor to apply.",
                      "请重启编辑器以应用更新。",
                    );

              const handleCopyManualCommand = (): void => {
                if (!manualCommand) {
                  return;
                }
                void copyTextToClipboard(manualCommand, {
                  hostCopyText: copyText,
                  preferHostFirst: preferHostCopyFirst,
                  fallbackSelectElement: updateCmdRef.current,
                }).then((ok) => {
                  if (!mountedRef.current || !ok) {
                    return;
                  }
                  setUpdateCmdCopied(true);
                  if (updateCopyTimerRef.current !== null) {
                    clearTimeout(updateCopyTimerRef.current);
                  }
                  updateCopyTimerRef.current = setTimeout(() => {
                    if (mountedRef.current) {
                      setUpdateCmdCopied(false);
                    }
                    updateCopyTimerRef.current = null;
                  }, 1800);
                });
              };

              const handleReleaseNotesClick = (event: MouseEvent<HTMLAnchorElement>): void => {
                if (releaseUrl && typeof openExternalUrl === "function") {
                  event.preventDefault();
                  void openExternalUrl(releaseUrl);
                }
              };

              const releaseNotesLink = releaseUrl ? (
                <a
                  className="ww-update-banner-link"
                  href={releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-settings-action="open-release-notes"
                  onClick={handleReleaseNotesClick}
                >
                  {modalText(
                    t,
                    isZh,
                    "updateBannerReleaseNotes",
                    "Release notes",
                    "更新日志",
                  )}
                </a>
              ) : null;

              const statusSuffix =
                updateResult === null
                  ? null
                  : updateResult.status === "offline"
                    ? modalText(t, isZh, "updatesOfflineShort", "Offline", "离线")
                    : updateResult.status === "error"
                      ? modalText(t, isZh, "updatesCheckFailedShort", "Check failed", "检查失败")
                      : updateResult.status === "disabled" || updateOptOutEnvVar !== null
                        ? modalText(
                            t,
                            isZh,
                            "updatesAutoOffShort",
                            "Automatic checks off",
                            "自动检查已关闭",
                          )
                        : updateResult.status === "up-to-date"
                          ? modalText(t, isZh, "updatesUpToDateShort", "Up to date", "已是最新")
                          : null;

              const checkNowButton = (
                <button
                  type="button"
                  className="ww-boundary-secondary-btn"
                  data-settings-action="check-update"
                  disabled={updateChecking}
                  aria-busy={updateChecking ? "true" : "false"}
                  onClick={() => {
                    void handleCheckUpdateNow();
                  }}
                >
                  {updateChecking
                    ? boundaryText(t, "updatesChecking")
                    : isZh
                      ? "立即检查"
                      : "Check now"}
                </button>
              );

              const commandChip = manualCommand ? (
                <div className="ww-settings-quiet-callout-row">
                  <span className="ww-update-banner-cmd-wrap">
                    <code
                      ref={(el) => {
                        updateCmdRef.current = el;
                      }}
                      className="ww-update-banner-cmd"
                      data-settings-update-command="true"
                    >
                      {manualCommand}
                    </code>
                    <button
                      type="button"
                      className="ww-update-banner-copy"
                      data-settings-action="copy-update-command"
                      onClick={handleCopyManualCommand}
                    >
                      {updateCmdCopied
                        ? modalText(t, isZh, "updateBannerCopied", "Copied", "已复制")
                        : modalText(t, isZh, "updateBannerCopy", "Copy", "复制")}
                    </button>
                  </span>
                </div>
              ) : null;

              return (
                <div className="ww-settings-panel" role="tabpanel" data-settings-panel="updates">
                  <div className="ww-settings-toggle-row">
                    <div className="ww-boundary-toggle-copy">
                      <span className="ww-settings-card-title">
                        {boundaryText(t, "updatesAutoCheckLabel")}
                      </span>
                      <span className="ww-settings-card-desc">
                        {boundaryText(t, "updatesAutoCheckHint")}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      className="ww-settings-switch"
                      data-settings-update-toggle="true"
                      aria-checked={
                        updateOptOutEnvVar !== null ? "false" : updateCheckEnabled ? "true" : "false"
                      }
                      aria-label={boundaryText(t, "updatesAutoCheckLabel")}
                      disabled={updateSaving || updateOptOutEnvVar !== null}
                      onClick={() => {
                        void handleToggleAutoUpdate();
                      }}
                    >
                      <span className="ww-settings-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>

                  {updateOptOutEnvVar !== null ? (
                    <p className="ww-boundary-hint" data-settings-update-env="true">
                      {boundaryText(t, "updatesEnvDisabled", { envVar: updateOptOutEnvVar })}
                    </p>
                  ) : null}

                  {updatePhase === "restart-required" ? (
                    <div
                      className="ww-settings-quiet-callout is-ok"
                      role="status"
                      data-settings-update-restart="true"
                    >
                      <div className="ww-settings-quiet-callout-row">
                        <span>
                          <strong>
                            {modalText(
                              t,
                              isZh,
                              "updateBannerUpdated",
                              "Updated to v{version}",
                              "已更新至 v{version}",
                              { version: latestVersion || currentVersion },
                            )}
                          </strong>
                          {!canReload ? ` · ${restartHintText}` : ""}
                        </span>
                        {canReload ? (
                          <button
                            type="button"
                            className="ww-ub-btn ww-ub-btn-primary"
                            data-settings-action="reload-window"
                            onClick={() => {
                              void onReloadHostWindow?.();
                            }}
                          >
                            {modalText(
                              t,
                              isZh,
                              "updateBannerReloadWindow",
                              "Reload window",
                              "重新加载窗口",
                            )}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : updatePhase === "updating" ? (
                    <div className="ww-settings-version-row" data-settings-update-phase="updating">
                      <div className="ww-settings-version-meta">
                        <strong data-settings-version-label="true">
                          {latestVersion
                            ? `v${currentVersion} → v${latestVersion}`
                            : `v${currentVersion}`}
                        </strong>
                      </div>
                      <div className="ww-settings-version-actions">
                        <button
                          type="button"
                          className="ww-ub-btn"
                          disabled
                          data-settings-action="apply-update"
                        >
                          <span className="ww-pulse-dot" aria-hidden="true" />
                          {modalText(t, isZh, "updatesUpdating", "Updating…", "正在更新…")}
                        </button>
                      </div>
                    </div>
                  ) : updatePhase === "error" ? (
                    <>
                      <div className="ww-settings-version-row" data-settings-update-phase="error">
                        <div className="ww-settings-version-meta">
                          <strong data-settings-version-label="true">
                            {latestVersion
                              ? `v${currentVersion} → v${latestVersion}`
                              : `v${currentVersion}`}
                          </strong>
                          {releaseNotesLink}
                        </div>
                        <div className="ww-settings-version-actions">
                          {typeof onApplyUpdate === "function" ? (
                            <button
                              type="button"
                              className="ww-ub-btn"
                              data-settings-action="retry-update"
                              onClick={() => {
                                void onApplyUpdate();
                              }}
                            >
                              {modalText(t, isZh, "updateBannerRetry", "Retry", "重试")}
                            </button>
                          ) : (
                            checkNowButton
                          )}
                        </div>
                      </div>
                      <div
                        className="ww-settings-quiet-callout is-err"
                        role="alert"
                        data-settings-update-error="true"
                      >
                        <div>
                          <span className="ww-settings-err-title">
                            {modalText(t, isZh, "updateBannerFailed", "Update failed", "更新失败")}
                          </span>
                          {applyErrorText.length > 0 ? (
                            <span> · {applyErrorText}</span>
                          ) : null}
                        </div>
                        {commandChip}
                      </div>
                    </>
                  ) : isAvailable ? (
                    <>
                      <div className="ww-settings-version-row" data-settings-update-phase="available">
                        <div className="ww-settings-version-meta">
                          <strong data-settings-version-label="true">
                            {`v${currentVersion} → v${latestVersion}`}
                          </strong>
                          {releaseNotesLink}
                        </div>
                        <div className="ww-settings-version-actions">
                          {canSelfUpdate ? (
                            <button
                              type="button"
                              className="ww-ub-btn ww-ub-btn-primary"
                              data-settings-action="apply-update"
                              onClick={() => {
                                void onApplyUpdate?.();
                              }}
                            >
                              {modalText(t, isZh, "updateBannerUpdateAction", "Update", "更新")}
                            </button>
                          ) : provenance === "vscode" &&
                            typeof onOpenExtensionsView === "function" &&
                            !manualCommand ? (
                            <button
                              type="button"
                              className="ww-ub-btn"
                              data-settings-action="open-extensions"
                              onClick={() => {
                                void onOpenExtensionsView();
                              }}
                            >
                              {modalText(
                                t,
                                isZh,
                                "updateBannerOpenExtensions",
                                "Open Extensions",
                                "打开扩展",
                              )}
                            </button>
                          ) : (
                            checkNowButton
                          )}
                        </div>
                      </div>
                      {!canSelfUpdate ? (
                        <div className="ww-settings-quiet-callout" data-settings-update-fallback="true">
                          {provenance === "dsh" ? (
                            <span>
                              {modalText(
                                t,
                                isZh,
                                "updateBannerPluginManager",
                                "Update in Plugin Manager.",
                                "请在插件管理器中更新。",
                              )}
                            </span>
                          ) : provenance === "source-checkout" ? (
                            <span>
                              {modalText(
                                t,
                                isZh,
                                "updateBannerLocalSource",
                                "Installed from local source.",
                                "从本地源码安装。",
                              )}
                            </span>
                          ) : commandChip ? (
                            commandChip
                          ) : updateResult.upgradeHint ? (
                            <span>{updateResult.upgradeHint.replace(/`/gu, "")}</span>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <div className="ww-settings-version-row" data-settings-update-phase="idle">
                      <div className="ww-settings-version-meta">
                        <strong data-settings-version-label="true">{`v${currentVersion}`}</strong>
                        {statusSuffix ? <span>{`· ${statusSuffix}`}</span> : null}
                      </div>
                      <div className="ww-settings-version-actions">{checkNowButton}</div>
                    </div>
                  )}

                  {updateError !== null ? (
                    <p className="ww-boundary-error" role="alert" data-settings-update-error="true">
                      {updateError}
                    </p>
                  ) : null}
                </div>
              );
            })() : null}
          </div>

          {compact ? (
            <footer className="ww-settings-sheet-footer" data-settings-attribution="true">
              {attributionLink}
            </footer>
          ) : null}
        </div>
      </div>
    </div>
  );
}
