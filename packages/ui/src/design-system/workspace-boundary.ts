/**
 * Multi-Workspace Sharing, Space & Group Primitives (`D012`, `D016`, `WOS-82`, `WOS-116`).
 *
 * Pure, browser-safe helpers behind the plain-English project switcher and unified Settings UI:
 * 1. The grouped Space / Group project switcher (`groupWorkspacesIntoSwitcherSections`),
 *    which scopes the visible project list to the active Space, buckets grouped projects under
 *    their Group header, and places ungrouped projects under *Other projects*.
 * 2. The quiet sharing status pill (`describeBoundaryPill`) that reads *Private*,
 *    *Shared from* `<Parent>`, `<N>` *linked projects*, or combined `<Parent> + <N> linked`.
 * 3. The zero-YAML sharing model (`createBoundaryDraft`, `validateBoundaryDraft`,
 *    `buildConfigureBoundaryParams`) supporting parent knowledge + linked projects simultaneously.
 * 4. Short-term planner preset helpers (`createPlanningDraft`, `applyPlanningPreset`,
 *    `buildWorkspacePlanningConfig`) for `workspace.configurePlanning`.
 *
 * Every string here obeys `D016` and `spec-human-ui-and-reading-ergonomics`: sentence case,
 * plain English, zero developer jargon, zero em dashes, and zero uppercase kickers.
 */

import type { WikiWizTranslateFn, WikiWizTranslateParams } from "../contracts.js";
import {
  resolveEffectiveBoundaryMode,
  type NodeOriginKind,
  type WikiWizCollectionSummary,
  type WikiWizSiloSummary,
  type WorkspaceBoundaryMode,
  type WorkspaceConfigureBoundaryParams,
  type WorkspaceConnectionEdge,
  type WorkspacePlanningConfig,
  type WorkspacePlanningMode,
  type WorkspacePlanningPreset,
  type WorkspaceSummary,
} from "../contracts.js";

/** Sentinel option value that switches the Group selector into *New group* mode. */
export const NEW_COLLECTION_OPTION_VALUE = "__new-collection__" as const;

export const BOUNDARY_TEXT = {
  boundaryPillLabel: "Project settings",
  boundaryPillWalled: "Private",
  boundaryPillInherits: "Shared from {parent}",
  boundaryPillInheritsBare: "Shared parent",
  boundaryPillPeersOne: "1 linked project",
  boundaryPillPeers: "{count} linked projects",
  boundaryPillPeersBare: "Linked projects",
  boundaryPillCombined: "{parent} + {count} linked",
  boundaryPopoverTitle: "Project settings",
  boundaryPopoverDescription:
    "Choose which other projects this one can read. Edits made here stay inside this project.",
  boundaryPopoverScope: "Current project: {workspace}",
  boundaryModeGroupLabel: "Shared knowledge",
  boundaryModeWalled: "This project only",
  boundaryModeWalledHint: "Keep this project private. Documents from other projects stay separate.",
  boundaryModeInherits: "Share from a parent project",
  boundaryModeInheritsHint:
    "Read shared team or organization knowledge alongside this project.",
  boundaryModePeers: "Link other projects",
  boundaryModePeersHint:
    "Read selected related projects. Links stay one level deep.",
  boundaryParentPathLabel: "Parent project",
  boundaryParentPathPlaceholder: "/Users/you/team-docs",
  boundaryParentPickPlaceholder: "Choose a known project or group",
  boundaryCreateParentLabel: "Create parent project folder if missing",
  boundaryCreateParentHint: "Creates the shared parent folder before connecting it.",
  boundaryPeerPathsLabel: "Linked projects",
  boundaryPeerPathLabel: "Project folder path",
  boundaryPeerPathPlaceholder: "/Users/you/projects/billing",
  boundaryPeerKnownLabel: "Link a known project",
  boundaryAddPeer: "Add",
  boundaryLinkPeer: "Link",
  boundaryRemovePeer: "Remove {path}",
  boundaryPeersEmpty: "No linked projects yet.",
  boundarySiloLabel: "Space",
  boundarySiloNone: "No space assigned",
  boundaryCollectionLabel: "Group",
  boundaryCollectionNone: "Ungrouped",
  boundaryCollectionNew: "New group",
  boundaryCollectionNameLabel: "New group name",
  boundaryCollectionNamePlaceholder: "Acme, CS 101, Journal club",
  boundarySave: "Save sharing settings",
  boundarySaving: "Saving…",
  boundaryCancel: "Cancel",
  boundaryClose: "Close",
  boundarySaved: "Sharing settings updated.",
  boundaryUnsupported:
    "Sharing changes are not available in this build yet. Your configuration is unchanged.",
  boundaryErrorSave: "Could not update sharing settings: {message}",
  boundaryErrorParentPathRequired: "Choose or enter a parent project first.",
  boundaryErrorPeerPathRequired: "Add at least one linked project.",
  boundaryErrorSelfParent: "A project cannot share from itself.",
  boundaryErrorSelfPeer: "A project cannot link to itself.",
  workspaceSiloSelectLabel: "Active space",
  workspaceGroupStandalone: "Other projects",
  workspaceSelectLabel: "Switch project",
  workspaceAddProject: "+ Add project",
  workspaceAddProjectTitle: "Add a project folder",
  workspaceAddProjectPathLabel: "Project folder path",
  workspaceAddProjectPathPlaceholder: "/Users/you/projects/my-app",
  workspaceAddProjectNameLabel: "Display name (optional)",
  workspaceAddProjectNamePlaceholder: "My app",
  workspaceAddProjectSubmit: "Add project",
  workspaceAddProjectAdding: "Adding…",
  workspaceAddProjectSuccess: "Project added.",
  workspaceAddProjectPathRequired: "Enter a project folder path first.",
  workspaceAddProjectError: "Could not add project: {message}",
  workspaceAddProjectUnsupported: "Adding projects is not available in this host yet.",
  settingsTabSharing: "Shared knowledge",
  settingsTabPlanner: "Short-term planner",
  settingsTabUpdates: "Updates",
  plannerDescription:
    "WikiWiz stores lasting knowledge. Connect your short-term task tracker or use WikiWiz as a standalone knowledge base.",
  plannerModeLabel: "Planner setup",
  plannerModeExternal: "Connected task tracker",
  plannerModeExternalHint: "Pair WikiWiz with an external tracker for sprints, tasks, and bugs.",
  plannerModeKnowledgeOnly: "Knowledge base only",
  plannerModeKnowledgeOnlyHint: "Use WikiWiz strictly for lasting docs with no task tracker.",
  plannerPresetLabel: "Task tracker",
  plannerPresetLinear: "Linear",
  plannerPresetGithub: "GitHub Issues",
  plannerPresetJira: "Jira",
  plannerPresetCustom: "Custom",
  plannerTrackerNameLabel: "Tracker name",
  plannerTrackerNamePlaceholder: "Notion, ClickUp, or internal tracker",
  plannerUriSchemesLabel: "Link prefixes (comma-separated)",
  plannerUriSchemesPlaceholder: "linear, github, jira",
  plannerSyncStatusLabel: "Automatic receipt sync",
  plannerSyncStatusActive: "Active ({adapter})",
  plannerSyncStatusOff: "Off (links and manual checks only)",
  plannerSave: "Save planner settings",
  plannerSaving: "Saving…",
  plannerSaved: "Planner settings updated.",
  plannerUnsupported: "Planner settings are not available in this build yet.",
  plannerErrorSave: "Could not update planner settings: {message}",
  updatesSectionTitle: "Automatic update checks",
  updatesAutoCheckLabel: "Check for new WikiWiz versions automatically",
  updatesAutoCheckHint:
    "Performs a private check once per day with no account or device identifiers.",
  updatesEnvDisabled: "Disabled by environment variable ({envVar}).",
  updatesCheckNow: "Check for updates",
  updatesChecking: "Checking…",
  updatesUpToDate: "You are up to date (v{version}).",
  updatesAvailable: "Update available: v{version}",
  updatesOffline: "Could not check for updates while offline.",
  updatesError: "Could not check for updates: {message}",
  updatesUnsupported: "Update checks are not available in this build yet.",
  originPillLabel: "Document source",
  originPillInherited: "Shared · {workspace}",
  originPillInheritedBare: "Shared",
  originPillPeer: "Linked · {workspace}",
  originPillPeerBare: "Linked",
  originShortInherited: "Shared",
  originShortPeer: "Linked",
  originReadOnlyInherited:
    "Read-only here. This document lives in {workspace}. Open it there to edit, or suggest an update instead.",
  originReadOnlyPeer:
    "Read-only here. This document lives in {workspace}. Open it there to edit, or suggest an update instead.",
  originReadOnlyFallback:
    "Read-only here. This document comes from another project. Open it there to edit, or suggest an update instead.",
} as const;

export type BoundaryTextKey = keyof typeof BOUNDARY_TEXT;

export const SWITCHER_LIFECYCLE_TEXT = {
  workspaceSwitcherEmpty: "Select project",
  workspaceLinkTooltipConnected: "Connected (read-only)",
  workspaceLinkTooltipReads: "{name} reads {peers} (read-only)",
  workspaceLinkTooltipReadBy: "{peers} reads {name} (read-only)",
  workspaceLinkTooltipBoth: "Connected with {peers} (read-only)",
  workspaceRowActionsLabel: "Project actions for {name}",
  workspaceRenameAction: "Rename",
  workspaceRenameSave: "Save",
  workspaceRenameLabel: "Project name",
  workspaceRenameRequired: "Enter a project name.",
  workspaceRenameError: "Could not rename project: {message}",
  workspaceRemoveAction: "Remove from WikiWiz",
  workspaceRemoveConfirmTitle: "Remove {name} from WikiWiz?",
  workspaceRemoveConfirmBody:
    "Removes this project from WikiWiz. Your files and knowledge base stay untouched on disk.",
  workspaceRemoveConfirmButton: "Remove from WikiWiz",
  workspaceRemoveError: "Could not remove project: {message}",
  workspaceOpenInWindowHeading: "Open in this window",
  workspaceFoundInEditorHeading: "Found in your editor",
  workspaceAddProjectMenu: "+ Add project",
  workspaceAddProjectPanelTitle: "Add a project",
  workspaceAddProjectBack: "← Back",
  workspaceFolderExistingDocs: "Existing WikiWiz docs found",
  workspaceFolderBackupFound: "Backup found in your sync repo",
  workspaceFolderNotSetUp: "Not set up yet",
  workspaceChooseAnotherFolder: "Choose another folder…",
  workspaceOpenFolderSetup: "Set up",
  workspaceOpenFolderOpen: "Open",
  workspaceOpenFolderBackupMatch: "Backup found",
  workspaceChooseFolder: "Add project",
  workspaceChoosingFolder: "Opening folder picker…",
} as const;

export type SwitcherLifecycleTextKey = keyof typeof SWITCHER_LIFECYCLE_TEXT;

export const SWITCHER_LIFECYCLE_ZH_TEXT: Readonly<Record<SwitcherLifecycleTextKey, string>> = {
  workspaceSwitcherEmpty: "选择项目",
  workspaceLinkTooltipConnected: "已连接（只读）",
  workspaceLinkTooltipReads: "{name} 读取 {peers}（只读）",
  workspaceLinkTooltipReadBy: "{peers} 读取 {name}（只读）",
  workspaceLinkTooltipBoth: "已与 {peers} 双向只读连接",
  workspaceRowActionsLabel: "{name} 的项目操作",
  workspaceRenameAction: "重命名",
  workspaceRenameSave: "保存",
  workspaceRenameLabel: "项目名称",
  workspaceRenameRequired: "请输入项目名称。",
  workspaceRenameError: "无法重命名项目：{message}",
  workspaceRemoveAction: "从 WikiWiz 移除",
  workspaceRemoveConfirmTitle: "要从 WikiWiz 中移除 {name} 吗？",
  workspaceRemoveConfirmBody: "仅从 WikiWiz 列表中移除。磁盘上的项目文件和知识库会完整保留。",
  workspaceRemoveConfirmButton: "从 WikiWiz 移除",
  workspaceRemoveError: "无法移除项目：{message}",
  workspaceOpenInWindowHeading: "当前窗口已打开",
  workspaceFoundInEditorHeading: "在编辑器中发现",
  workspaceAddProjectMenu: "+ 添加项目",
  workspaceAddProjectPanelTitle: "添加项目",
  workspaceAddProjectBack: "← 返回",
  workspaceFolderExistingDocs: "已发现 WikiWiz 文档",
  workspaceFolderBackupFound: "在同步仓库中发现备份",
  workspaceFolderNotSetUp: "尚未设置",
  workspaceChooseAnotherFolder: "选择其他文件夹…",
  workspaceOpenFolderSetup: "设置",
  workspaceOpenFolderOpen: "打开",
  workspaceOpenFolderBackupMatch: "发现备份",
  workspaceChooseFolder: "添加项目",
  workspaceChoosingFolder: "正在打开文件夹选择器…",
};

export function switcherLifecycleText(
  t: WikiWizTranslateFn | undefined,
  isZh: boolean,
  key: SwitcherLifecycleTextKey,
  params?: WikiWizTranslateParams,
): string {
  if (typeof t === "function") {
    const translated = t(key, params);
    if (typeof translated === "string" && translated.length > 0 && translated !== key) {
      return formatTemplate(translated, params);
    }
  }
  const template = isZh ? SWITCHER_LIFECYCLE_ZH_TEXT[key] : SWITCHER_LIFECYCLE_TEXT[key];
  return formatTemplate(template, params);
}

function formatTemplate(template: string, params?: WikiWizTranslateParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, paramName: string) =>
    paramName in params ? String(params[paramName]) : match,
  );
}

/**
 * Resolves plain-English boundary/settings copy: prefers the shell translation when present,
 * otherwise falls back to the local sentence-case English table so standalone view tests never
 * need a shell locale service.
 */
export function boundaryText(
  t: WikiWizTranslateFn | undefined,
  key: BoundaryTextKey,
  params?: WikiWizTranslateParams,
): string {
  const translated = typeof t === "function" ? t(key, params) : key;
  const template =
    typeof translated === "string" && translated.length > 0 && translated !== key
      ? translated
      : BOUNDARY_TEXT[key];
  return formatTemplate(template, params);
}

function normalizePathForCompare(input: string): string {
  return input
    .trim()
    .replace(/\\/gu, "/")
    .replace(/\/+$/u, "")
    .toLowerCase();
}

/** Last meaningful path segment, used for calm *Shared from* `<Parent>` labels. */
export function parentVaultLabel(inheritsFrom: string | undefined | null): string | null {
  if (typeof inheritsFrom !== "string") {
    return null;
  }
  const segments = inheritsFrom
    .trim()
    .replace(/\\/gu, "/")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== "~");
  const last = segments.at(-1);
  return last && last.length > 0 ? last : null;
}

/**
 * Effective on-disk boundary mode for a `workspace.status` summary.
 *
 * Falls back to `walled-garden` when a pre-`D012` Host omits `boundaryMode`, and upgrades to
 * `inherits` / `peers` when only the older `inheritsFrom` / `peerPaths` fields are present
 * (`resolveEffectiveBoundaryMode`, `D012`).
 */
export function resolveWorkspaceBoundaryMode(
  workspace: WorkspaceSummary | null | undefined,
): WorkspaceBoundaryMode {
  if (!workspace) {
    return "walled-garden";
  }
  return resolveEffectiveBoundaryMode({
    boundaryMode: workspace.boundaryMode ?? null,
    inheritsFrom: workspace.inheritsFrom ?? null,
    peers: workspace.peerPaths ?? null,
  });
}

/**
 * Chooses the Space to scope the switcher to: an explicitly persisted space wins, then the
 * active project's own space, then the first registry space, otherwise `null`.
 */
export function resolveActiveSiloId(options: {
  readonly silos?: readonly WikiWizSiloSummary[] | undefined;
  readonly requestedSiloId?: string | undefined;
  readonly workspaceSiloId?: string | undefined;
}): string | null {
  const silos = options.silos ?? [];
  const known = new Set(silos.map((silo) => silo.siloId));
  const requested = options.requestedSiloId?.trim();
  if (requested && known.has(requested)) {
    return requested;
  }
  const own = options.workspaceSiloId?.trim();
  if (own && known.has(own)) {
    return own;
  }
  return silos[0]?.siloId ?? null;
}

export interface WorkspaceCollectionGroup {
  readonly kind: "collection";
  readonly collectionId: string;
  readonly name: string;
  readonly workspaces: readonly WorkspaceSummary[];
}

export interface WorkspaceStandaloneGroup {
  readonly kind: "standalone";
  readonly workspaces: readonly WorkspaceSummary[];
}

export type WorkspaceSwitcherGroup = WorkspaceCollectionGroup | WorkspaceStandaloneGroup;

export interface WorkspaceSwitcherSections {
  /** Space the switcher is currently scoped to (`null` when the registry has no spaces). */
  readonly activeSiloId: string | null;
  /** Projects visible inside the active space, in stable input order. */
  readonly visibleWorkspaces: readonly WorkspaceSummary[];
  /** Group buckets first (registry order), then one trailing *Other projects* group. */
  readonly groups: readonly WorkspaceSwitcherGroup[];
}

/**
 * Buckets the visible project list for the grouped switcher (`D012`, `D016`, `WOS-82`, `WOS-116`).
 */
export function groupWorkspacesIntoSwitcherSections(options: {
  readonly workspaces: readonly WorkspaceSummary[];
  readonly collections?: readonly WikiWizCollectionSummary[] | undefined;
  readonly silos?: readonly WikiWizSiloSummary[] | undefined;
  readonly requestedSiloId?: string | undefined;
  readonly workspaceSiloId?: string | undefined;
}): WorkspaceSwitcherSections {
  const silos = options.silos ?? [];
  const activeSiloId = resolveActiveSiloId({
    silos,
    requestedSiloId: options.requestedSiloId,
    workspaceSiloId: options.workspaceSiloId,
  });

  const visibleWorkspaces =
    activeSiloId === null
      ? options.workspaces
      : options.workspaces.filter(
          (workspace) =>
            !workspace.siloId || workspace.siloId.trim() === "" || workspace.siloId === activeSiloId,
        );

  const claimed = new Set<WorkspaceSummary>();
  const groups: WorkspaceSwitcherGroup[] = [];
  const collections = (options.collections ?? []).filter(
    (collection) => activeSiloId === null || collection.siloId === activeSiloId,
  );

  for (const collection of collections) {
    const members = visibleWorkspaces.filter(
      (workspace) =>
        !claimed.has(workspace) && workspace.collectionId === collection.collectionId,
    );
    if (members.length === 0) {
      continue;
    }
    for (const member of members) {
      claimed.add(member);
    }
    groups.push({
      kind: "collection",
      collectionId: collection.collectionId,
      name: collection.name,
      workspaces: members,
    });
  }

  const standalone = visibleWorkspaces.filter((workspace) => !claimed.has(workspace));
  if (standalone.length > 0) {
    groups.push({ kind: "standalone", workspaces: standalone });
  }

  return { activeSiloId, visibleWorkspaces, groups };
}

export interface WorkspaceConnectionIndicator {
  readonly connected: boolean;
  readonly edgeCount: number;
  readonly tooltip: string | null;
}

function resolveConnectionEdgeLabel(
  edge: WorkspaceConnectionEdge,
  allWorkspaces: readonly WorkspaceSummary[] | undefined,
): string {
  const explicit = edge.targetWorkspaceName?.trim();
  if (explicit) {
    return explicit;
  }
  const byId = allWorkspaces?.find((ws) => ws.workspaceId === edge.targetWorkspaceId);
  if (byId?.name?.trim()) {
    return byId.name.trim();
  }
  if (edge.targetWorkspacePath) {
    const seg = parentVaultLabel(edge.targetWorkspacePath);
    if (seg) {
      return seg;
    }
  }
  return edge.targetWorkspaceId;
}

/**
 * Resolves the quiet switcher connection link icon state (`D021` §2, `D022` §1).
 *
 * Checks `workspace.connections` for any active edge (`activeReadsPeer || peerReadsActive`) and
 * falls back to legacy `inheritsFrom` / `peerPaths` / `inheritedNodeCount` / `peerNodeCount`
 * fields for pre-`D021` summaries.
 */
export function describeWorkspaceConnectionIndicator(
  workspace: WorkspaceSummary | null | undefined,
  allWorkspaces?: readonly WorkspaceSummary[],
  t?: WikiWizTranslateFn,
): WorkspaceConnectionIndicator {
  if (!workspace) {
    return { connected: false, edgeCount: 0, tooltip: null };
  }

  const activeEdges = (workspace.connections ?? []).filter(
    (edge) => edge.activeReadsPeer || edge.peerReadsActive,
  );
  if (activeEdges.length > 0) {
    const readsNames = activeEdges
      .filter((edge) => edge.activeReadsPeer)
      .map((edge) => resolveConnectionEdgeLabel(edge, allWorkspaces));
    const readByNames = activeEdges
      .filter((edge) => edge.peerReadsActive && !edge.activeReadsPeer)
      .map((edge) => resolveConnectionEdgeLabel(edge, allWorkspaces));

    let tooltip: string;
    if (readsNames.length > 0 && readByNames.length === 0) {
      tooltip = switcherLifecycleText(t, false, "workspaceLinkTooltipReads", {
        name: workspace.name,
        peers: readsNames.join(", "),
      });
    } else if (readByNames.length > 0 && readsNames.length === 0) {
      tooltip = switcherLifecycleText(t, false, "workspaceLinkTooltipReadBy", {
        name: workspace.name,
        peers: readByNames.join(", "),
      });
    } else {
      const combined = [...new Set([...readsNames, ...readByNames])];
      tooltip = switcherLifecycleText(t, false, "workspaceLinkTooltipBoth", {
        peers: combined.join(", "),
      });
    }
    return { connected: true, edgeCount: activeEdges.length, tooltip };
  }

  const parent = parentVaultLabel(workspace.inheritsFrom);
  const peers = (workspace.peerPaths ?? [])
    .map((p) => parentVaultLabel(p))
    .filter((label): label is string => label !== null);
  const legacyCount =
    (parent ? 1 : 0) +
    peers.length +
    (parent === null && (workspace.inheritedNodeCount ?? 0) > 0 ? 1 : 0) +
    (peers.length === 0 && (workspace.peerNodeCount ?? 0) > 0 ? 1 : 0);

  if (legacyCount > 0) {
    const names = [...(parent ? [parent] : []), ...peers];
    const tooltip =
      names.length > 0
        ? switcherLifecycleText(t, false, "workspaceLinkTooltipReads", {
            name: workspace.name,
            peers: names.join(", "),
          })
        : switcherLifecycleText(t, false, "workspaceLinkTooltipConnected");
    return { connected: true, edgeCount: legacyCount, tooltip };
  }

  return { connected: false, edgeCount: 0, tooltip: null };
}

export interface BoundaryPillDescriptor {
  readonly mode: WorkspaceBoundaryMode;
  readonly labelKey: BoundaryTextKey;
  readonly labelParams: WikiWizTranslateParams;
  /** Short mode word used by tests and `data-boundary-mode` consumers. */
  readonly shortLabel: string;
}

/** Calm one-line sharing descriptor behind the Settings pill. */
export function describeBoundaryPill(
  workspace: WorkspaceSummary | null | undefined,
): BoundaryPillDescriptor {
  const mode = resolveWorkspaceBoundaryMode(workspace);
  const parent = parentVaultLabel(workspace?.inheritsFrom);
  const peerCount = workspace?.peerPaths?.filter((path) => path.trim().length > 0).length ?? 0;

  if (mode === "peers" && parent && peerCount > 0) {
    return {
      mode,
      labelKey: "boundaryPillCombined",
      labelParams: { parent, count: peerCount },
      shortLabel: `${parent} + ${peerCount} linked`,
    };
  }
  if (mode === "inherits") {
    return {
      mode,
      labelKey: parent ? "boundaryPillInherits" : "boundaryPillInheritsBare",
      labelParams: parent ? { parent } : {},
      shortLabel: parent ?? "parent",
    };
  }
  if (mode === "peers") {
    if (peerCount === 1) {
      return { mode, labelKey: "boundaryPillPeersOne", labelParams: {}, shortLabel: "1 linked" };
    }
    if (peerCount > 1) {
      return {
        mode,
        labelKey: "boundaryPillPeers",
        labelParams: { count: peerCount },
        shortLabel: `${peerCount} linked`,
      };
    }
    return { mode, labelKey: "boundaryPillPeersBare", labelParams: {}, shortLabel: "linked" };
  }
  return { mode, labelKey: "boundaryPillWalled", labelParams: {}, shortLabel: "private" };
}

/** Narrows to the two non-local origin kinds merged from a parent or linked project (`D012`). */
export function isNonLocalOrigin(
  originKind: NodeOriginKind | undefined | null,
): originKind is "inherited-parent" | "peer-workspace" {
  return originKind === "inherited-parent" || originKind === "peer-workspace";
}

export interface DocumentOriginDescriptor {
  readonly originKind: NodeOriginKind;
  /** Full provenance pill copy (`Shared · Acme` / `Linked · Billing`). */
  readonly labelKey: BoundaryTextKey;
  readonly labelParams: WikiWizTranslateParams;
  /** Quiet single-word indicator for dense search and spine rows. */
  readonly shortLabelKey: BoundaryTextKey;
}

/**
 * Provenance descriptor for a non-local document, or `null` for local documents.
 */
export function describeDocumentOrigin(
  originKind: NodeOriginKind | undefined | null,
  originWorkspaceName: string | undefined | null,
): DocumentOriginDescriptor | null {
  if (!isNonLocalOrigin(originKind)) {
    return null;
  }
  const name = typeof originWorkspaceName === "string" ? originWorkspaceName.trim() : "";
  if (originKind === "inherited-parent") {
    return {
      originKind,
      labelKey: name ? "originPillInherited" : "originPillInheritedBare",
      labelParams: name ? { workspace: name } : {},
      shortLabelKey: "originShortInherited",
    };
  }
  return {
    originKind,
    labelKey: name ? "originPillPeer" : "originPillPeerBare",
    labelParams: name ? { workspace: name } : {},
    shortLabelKey: "originShortPeer",
  };
}

/** Calm read-only explanation shown instead of a silent WYSIWYG save failure (`D003`, `D012`). */
export function describeOriginReadOnlyNotice(
  originKind: NodeOriginKind | undefined | null,
  originWorkspaceName: string | undefined | null,
): { readonly labelKey: BoundaryTextKey; readonly labelParams: WikiWizTranslateParams } | null {
  if (!isNonLocalOrigin(originKind)) {
    return null;
  }
  const name = typeof originWorkspaceName === "string" ? originWorkspaceName.trim() : "";
  if (name.length === 0) {
    return { labelKey: "originReadOnlyFallback", labelParams: {} };
  }
  return {
    labelKey: originKind === "inherited-parent" ? "originReadOnlyInherited" : "originReadOnlyPeer",
    labelParams: { workspace: name },
  };
}

export interface BoundaryDraft {
  readonly mode: WorkspaceBoundaryMode;
  readonly shareWithParent: boolean;
  readonly shareWithPeers: boolean;
  readonly inheritsFrom: string;
  readonly peerPaths: readonly string[];
  readonly siloId: string;
  readonly collectionId: string;
  readonly collectionName: string;
  readonly createParentVaultIfMissing: boolean;
}

/** Computes the wire `WorkspaceBoundaryMode` from independent parent & linked-project toggles. */
export function resolveDraftBoundaryMode(
  shareWithParent: boolean,
  shareWithPeers: boolean,
): WorkspaceBoundaryMode {
  if (shareWithPeers) {
    return "peers";
  }
  if (shareWithParent) {
    return "inherits";
  }
  return "walled-garden";
}

/** Seeds popover form state from the current `workspace.status` summary (`D012`, `D016`). */
export function createBoundaryDraft(
  workspace: WorkspaceSummary | null | undefined,
  defaults?: { readonly siloId?: string | undefined },
): BoundaryDraft {
  const mode = resolveWorkspaceBoundaryMode(workspace);
  const inheritsFrom = workspace?.inheritsFrom?.trim() ?? "";
  const peerPaths = [...(workspace?.peerPaths ?? [])];
  const hasPeers = peerPaths.some((entry) => entry.trim().length > 0);
  const shareWithParent = mode === "inherits" || (mode === "peers" && inheritsFrom.length > 0);
  const shareWithPeers = mode === "peers" && (hasPeers || inheritsFrom.length === 0);
  return {
    mode,
    shareWithParent,
    shareWithPeers,
    inheritsFrom,
    peerPaths,
    siloId: (workspace?.siloId ?? defaults?.siloId ?? "").trim(),
    collectionId: workspace?.collectionId?.trim() ?? "",
    collectionName: "",
    createParentVaultIfMissing: false,
  };
}

export type BoundaryValidationErrorKey =
  | "boundaryErrorParentPathRequired"
  | "boundaryErrorPeerPathRequired"
  | "boundaryErrorSelfParent"
  | "boundaryErrorSelfPeer";

export type BoundaryDraftValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly errorKey: BoundaryValidationErrorKey };

function resolveEffectiveDraftFlags(draft: BoundaryDraft): {
  readonly useParent: boolean;
  readonly usePeers: boolean;
} {
  // Respect explicit toggles, while staying compatible with legacy tests that mutate only `mode`.
  if (draft.mode === "walled-garden" && !draft.shareWithParent && !draft.shareWithPeers) {
    return { useParent: false, usePeers: false };
  }
  if (draft.shareWithParent || draft.shareWithPeers) {
    return {
      useParent: draft.shareWithParent,
      usePeers: draft.shareWithPeers,
    };
  }
  return {
    useParent: draft.mode === "inherits",
    usePeers: draft.mode === "peers",
  };
}

/**
 * Client-side guardrails mirroring the Host's rejection rules (`WOS-83`, `WOS-116`): validates
 * parent knowledge and linked projects independently so both can be combined safely.
 */
export function validateBoundaryDraft(
  draft: BoundaryDraft,
  workspacePath: string | undefined | null,
): BoundaryDraftValidation {
  const selfPath = workspacePath ? normalizePathForCompare(workspacePath) : null;
  const { useParent, usePeers } = resolveEffectiveDraftFlags(draft);

  if (useParent) {
    const parent = draft.inheritsFrom.trim();
    if (parent.length === 0) {
      return { ok: false, errorKey: "boundaryErrorParentPathRequired" };
    }
    if (selfPath !== null && normalizePathForCompare(parent) === selfPath) {
      return { ok: false, errorKey: "boundaryErrorSelfParent" };
    }
  }
  if (usePeers) {
    const peers = draft.peerPaths.filter((path) => path.trim().length > 0);
    if (peers.length === 0) {
      return { ok: false, errorKey: "boundaryErrorPeerPathRequired" };
    }
    if (selfPath !== null && peers.some((path) => normalizePathForCompare(path) === selfPath)) {
      return { ok: false, errorKey: "boundaryErrorSelfPeer" };
    }
  }
  return { ok: true };
}

export function dedupePeerPaths(peerPaths: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of peerPaths) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = normalizePathForCompare(trimmed);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Maps calm popover state onto the locked `workspace.configureBoundary` request (`WOS-78`, `WOS-116`).
 *
 * Supports combining shared parent knowledge (`inheritsFrom`) + linked projects (`peerPaths`)
 * simultaneously by emitting `boundaryMode: "peers"` with both fields populated.
 */
export function buildConfigureBoundaryParams(
  draft: BoundaryDraft,
): WorkspaceConfigureBoundaryParams {
  const { useParent, usePeers } = resolveEffectiveDraftFlags(draft);
  const boundaryMode = resolveDraftBoundaryMode(useParent, usePeers);
  const siloId = draft.siloId.trim();
  const isNewCollection = draft.collectionId === NEW_COLLECTION_OPTION_VALUE;
  const collectionId = isNewCollection ? "" : draft.collectionId.trim();
  const collectionName = isNewCollection ? draft.collectionName.trim() : "";
  const parentPath = draft.inheritsFrom.trim();
  return {
    boundaryMode,
    ...(useParent && parentPath.length > 0 ? { inheritsFrom: parentPath } : {}),
    ...(usePeers ? { peerPaths: dedupePeerPaths(draft.peerPaths) } : {}),
    ...(siloId.length > 0 ? { siloId } : {}),
    ...(collectionId.length > 0 ? { collectionId } : {}),
    ...(collectionName.length > 0 ? { collectionName } : {}),
    ...(useParent && draft.createParentVaultIfMissing
      ? { createParentVaultIfMissing: true }
      : {}),
  };
}

export interface BoundaryPillPresentation {
  readonly visible: boolean;
  /**
   * `true` when the pill is the only workspace control on screen: a single standalone private
   * project the reader has never touched (`spec-human-ui-and-reading-ergonomics`).
   */
  readonly quiet: boolean;
}

/**
 * Presence and emphasis of the quiet header settings pill (`D012`, `D016`, `WOS-82`, `WOS-116`).
 */
export function resolveBoundaryPillPresentation(options: {
  readonly workspace: WorkspaceSummary | null | undefined;
  readonly workspaceInitialized: boolean;
  readonly boundaryTouched: boolean;
  readonly workspaceCount: number;
}): BoundaryPillPresentation {
  const { workspace } = options;
  if (!options.workspaceInitialized || !workspace) {
    return { visible: false, quiet: true };
  }
  const mode = resolveWorkspaceBoundaryMode(workspace);
  const configured =
    options.boundaryTouched ||
    mode !== "walled-garden" ||
    Boolean(
      workspace.siloId ||
        workspace.collectionId ||
        (workspace.peerPaths?.length ?? 0) > 0 ||
        (workspace.inheritedNodeCount ?? 0) > 0,
    );
  const quiet = !configured && options.workspaceCount <= 1;
  return { visible: true, quiet };
}

// ============================================================================
// Zero-YAML Short-Term Planner Draft Model (`D016`, `WOS-116`)
// ============================================================================

export interface PlanningDraft {
  readonly mode: WorkspacePlanningMode;
  readonly preset: WorkspacePlanningPreset;
  readonly trackerLabel: string;
  readonly uriSchemesText: string;
  readonly mcpCreateTools: readonly string[];
  readonly adapter: "none" | "linear";
  readonly teamKey: string;
  readonly issueKeyPrefixes: readonly string[];
}

const PRESET_TEMPLATES: Readonly<
  Record<
    WorkspacePlanningPreset,
    {
      readonly trackerLabel: string;
      readonly uriSchemes: readonly string[];
      readonly mcpCreateTools: readonly string[];
    }
  >
> = {
  linear: {
    trackerLabel: "Linear",
    uriSchemes: ["linear"],
    mcpCreateTools: ["*linear*create*issue*", "*linear*save*issue*"],
  },
  "github-issues": {
    trackerLabel: "GitHub Issues",
    uriSchemes: ["github"],
    mcpCreateTools: ["*github*issue*write*", "*github*create*issue*"],
  },
  jira: {
    trackerLabel: "Jira",
    uriSchemes: ["jira"],
    mcpCreateTools: ["*jira*create*issue*"],
  },
  notion: {
    trackerLabel: "Notion",
    uriSchemes: ["notion"],
    mcpCreateTools: ["*notion*create*"],
  },
  clickup: {
    trackerLabel: "ClickUp",
    uriSchemes: ["clickup"],
    mcpCreateTools: ["*clickup*create*"],
  },
  custom: {
    trackerLabel: "Custom tracker",
    uriSchemes: [],
    mcpCreateTools: [],
  },
  none: {
    trackerLabel: "",
    uriSchemes: [],
    mcpCreateTools: [],
  },
};

export function createPlanningDraft(
  planning: WorkspacePlanningConfig | undefined | null,
): PlanningDraft {
  if (!planning) {
    return {
      mode: "knowledge-only",
      preset: "linear",
      trackerLabel: PRESET_TEMPLATES.linear.trackerLabel,
      uriSchemesText: PRESET_TEMPLATES.linear.uriSchemes.join(", "),
      mcpCreateTools: PRESET_TEMPLATES.linear.mcpCreateTools,
      adapter: "none",
      teamKey: "",
      issueKeyPrefixes: [],
    };
  }
  const preset: WorkspacePlanningPreset = planning.preset ?? "custom";
  const template = PRESET_TEMPLATES[preset];
  return {
    mode: planning.mode,
    preset,
    trackerLabel: planning.trackerLabel?.trim() || template.trackerLabel,
    uriSchemesText: (planning.uriSchemes ?? template.uriSchemes).join(", "),
    mcpCreateTools: planning.mcpCreateTools ?? template.mcpCreateTools,
    adapter: planning.adapter === "linear" ? "linear" : "none",
    teamKey: planning.teamKey?.trim() ?? "",
    issueKeyPrefixes: planning.issueKeyPrefixes ?? [],
  };
}

export function applyPlanningPreset(
  prev: PlanningDraft,
  preset: WorkspacePlanningPreset,
): PlanningDraft {
  const template = PRESET_TEMPLATES[preset];
  return {
    ...prev,
    mode: "external-tracker",
    preset,
    trackerLabel: preset === "custom" ? prev.trackerLabel : template.trackerLabel,
    uriSchemesText:
      preset === "custom" ? prev.uriSchemesText : template.uriSchemes.join(", "),
    mcpCreateTools: preset === "custom" ? prev.mcpCreateTools : template.mcpCreateTools,
    adapter: preset === "linear" ? prev.adapter : "none",
  };
}

export function buildWorkspacePlanningConfig(draft: PlanningDraft): WorkspacePlanningConfig {
  if (draft.mode === "knowledge-only") {
    return {
      mode: "knowledge-only",
      adapter: "none",
    };
  }
  const uriSchemes = draft.uriSchemesText
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  const trackerLabel = draft.trackerLabel.trim();
  const teamKey = draft.teamKey.trim();
  return {
    mode: "external-tracker",
    preset: draft.preset,
    ...(trackerLabel.length > 0 ? { trackerLabel } : {}),
    ...(uriSchemes.length > 0 ? { uriSchemes } : {}),
    ...(draft.mcpCreateTools.length > 0 ? { mcpCreateTools: draft.mcpCreateTools } : {}),
    ...(draft.issueKeyPrefixes.length > 0 ? { issueKeyPrefixes: draft.issueKeyPrefixes } : {}),
    ...(teamKey.length > 0 ? { teamKey } : {}),
    adapter: draft.adapter,
  };
}
