/**
 * Canonical WikiWiz Localization Dictionaries (`en` + `zh`).
 *
 * `meta.title` and `meta.description` are kept byte-identical to `locale/en.json`
 * and `locale/zh.json` (verified in `test/contracts/`). All English UI labels follow
 * DSH sentence-case conventions with zero em dashes (`D005`, `spec-human-ui-and-reading-ergonomics`).
 */

export interface WikiWizLocaleMessages {
  readonly meta: {
    readonly title: string;
    readonly description: string;
  };
  readonly sidebarLabel: string;
  readonly headerTitle: string;
  readonly headerSubtitle: string;
  readonly breadcrumbLabel: string;
  readonly breadcrumbPrimer: string;
  readonly breadcrumbCatchUp: string;
  readonly breadcrumbDraft: string;
  /** `Edit against current doc` rebase stage on a `stale-base` draft (`D007`, `WOS-47` / `WOS-49`). */
  readonly rebaseEditorLabel: string;
  readonly rebaseRationaleIntro: string;
  readonly rebaseSummaryHeader: string;
  readonly rebaseRationaleHeader: string;
  readonly rebaseLoadError: string;
  readonly homeEditorLabel: string;
  readonly homeBootstrapRationale: string;
  readonly openSearchCommandLabel: string;
  readonly chapterWhyWeBuild: string;
  readonly chapterDecisions: string;
  readonly chapterLiveSystems: string;
  readonly chapterGuardrails: string;
  readonly chapterFutureDirection: string;
  readonly chapterWorkingNotes: string;
  readonly canvasModeLabel: string;
  readonly modeRead: string;
  readonly modeSystemFlow: string;
  readonly toggleMobileSpine: string;
  readonly closeMobileSpine: string;
  readonly expandToFullPanel: string;
  readonly scopeModeGroupLabel: string;
  readonly scopeUnifiedWizos: string;
  readonly scopeWorkspaceOnly: string;
  readonly workspaceSelectLabel: string;
  readonly activeWorkspaceFallback: string;
  readonly statusCanonicalRef: string;
  readonly statusNodesCount: string;
  readonly statusInheritedCount: string;
  readonly statusNeedsReviewCount: string;
  readonly statusHostConnecting: string;
  readonly statusHostPendingEngine: string;
  readonly statusHostErrorPrefix: string;
  readonly navLabel: string;
  readonly tabOverview: string;
  readonly tabAtlas: string;
  readonly tabInbox: string;
  readonly tabLineage: string;
  readonly stubReadyBadge: string;
  readonly stubInboxTitle: string;
  readonly stubInboxDescription: string;
  readonly stubLineageTitle: string;
  readonly stubLineageDescription: string;
  readonly stubLensTitle: string;
  readonly stubLensDescription: string;
  readonly stageErrorTitle: string;
  /** `D012` / `D016` (`WOS-82` / `WOS-116`) plain-English project switcher, sharing, planner & updates copy. */
  readonly boundaryPillLabel: string;
  readonly boundaryPillWalled: string;
  readonly boundaryPillInherits: string;
  readonly boundaryPillInheritsBare: string;
  readonly boundaryPillPeersOne: string;
  readonly boundaryPillPeers: string;
  readonly boundaryPillPeersBare: string;
  readonly boundaryPillCombined: string;
  readonly boundaryPopoverTitle: string;
  readonly boundaryPopoverDescription: string;
  readonly boundaryPopoverScope: string;
  readonly boundaryModeGroupLabel: string;
  readonly boundaryModeWalled: string;
  readonly boundaryModeWalledHint: string;
  readonly boundaryModeInherits: string;
  readonly boundaryModeInheritsHint: string;
  readonly boundaryModePeers: string;
  readonly boundaryModePeersHint: string;
  readonly boundaryParentPathLabel: string;
  readonly boundaryParentPathPlaceholder: string;
  readonly boundaryParentPickPlaceholder: string;
  readonly boundaryCreateParentLabel: string;
  readonly boundaryCreateParentHint: string;
  readonly boundaryPeerPathsLabel: string;
  readonly boundaryPeerPathLabel: string;
  readonly boundaryPeerPathPlaceholder: string;
  readonly boundaryPeerKnownLabel: string;
  readonly boundaryAddPeer: string;
  readonly boundaryLinkPeer: string;
  readonly boundaryRemovePeer: string;
  readonly boundaryPeersEmpty: string;
  readonly boundarySiloLabel: string;
  readonly boundarySiloNone: string;
  readonly boundaryCollectionLabel: string;
  readonly boundaryCollectionNone: string;
  readonly boundaryCollectionNew: string;
  readonly boundaryCollectionNameLabel: string;
  readonly boundaryCollectionNamePlaceholder: string;
  readonly boundarySave: string;
  readonly boundarySaving: string;
  readonly boundaryCancel: string;
  readonly boundaryClose: string;
  readonly boundarySaved: string;
  readonly boundaryUnsupported: string;
  readonly boundaryErrorSave: string;
  readonly boundaryErrorParentPathRequired: string;
  readonly boundaryErrorPeerPathRequired: string;
  readonly boundaryErrorSelfParent: string;
  readonly boundaryErrorSelfPeer: string;
  readonly workspaceAddProject: string;
  readonly workspaceAddProjectTitle: string;
  readonly workspaceAddProjectPathLabel: string;
  readonly workspaceAddProjectPathPlaceholder: string;
  readonly workspaceAddProjectNameLabel: string;
  readonly workspaceAddProjectNamePlaceholder: string;
  readonly workspaceAddProjectSubmit: string;
  readonly workspaceAddProjectAdding: string;
  readonly workspaceAddProjectSuccess: string;
  readonly workspaceAddProjectPathRequired: string;
  readonly workspaceAddProjectError: string;
  readonly workspaceAddProjectUnsupported: string;
  readonly settingsTabSharing: string;
  readonly settingsTabPlanner: string;
  readonly settingsTabUpdates: string;
  readonly plannerDescription: string;
  readonly plannerModeLabel: string;
  readonly plannerModeExternal: string;
  readonly plannerModeExternalHint: string;
  readonly plannerModeKnowledgeOnly: string;
  readonly plannerModeKnowledgeOnlyHint: string;
  readonly plannerPresetLabel: string;
  readonly plannerPresetLinear: string;
  readonly plannerPresetGithub: string;
  readonly plannerPresetJira: string;
  readonly plannerPresetCustom: string;
  readonly plannerTrackerNameLabel: string;
  readonly plannerTrackerNamePlaceholder: string;
  readonly plannerUriSchemesLabel: string;
  readonly plannerUriSchemesPlaceholder: string;
  readonly plannerSyncStatusLabel: string;
  readonly plannerSyncStatusActive: string;
  readonly plannerSyncStatusOff: string;
  readonly plannerSave: string;
  readonly plannerSaving: string;
  readonly plannerSaved: string;
  readonly plannerUnsupported: string;
  readonly plannerErrorSave: string;
  readonly updatesSectionTitle: string;
  readonly updatesAutoCheckLabel: string;
  readonly updatesAutoCheckHint: string;
  readonly updatesEnvDisabled: string;
  readonly updatesCheckNow: string;
  readonly updatesChecking: string;
  readonly updatesUpdating: string;
  readonly updatesUpToDateShort: string;
  readonly updatesOfflineShort: string;
  readonly updatesCheckFailedShort: string;
  readonly updatesAutoOffShort: string;
  readonly updatesUpToDate: string;
  readonly updatesAvailable: string;
  readonly updatesOffline: string;
  readonly updatesError: string;
  readonly updatesUnsupported: string;
  /** `D016` (`WOS-117`) plain-English `?` Help menu, Feedback link & dismissible Update banner. */
  readonly helpButtonLabel: string;
  readonly helpMenuTitle: string;
  readonly helpClose: string;
  readonly helpVersionLabel: string;
  readonly helpSubmitFeedback: string;
  readonly updateBannerTitle: string;
  readonly updateBannerUpdateAction: string;
  readonly updateBannerUpdating: string;
  readonly updateBannerUpdated: string;
  readonly updateBannerRestartEditor: string;
  readonly updateBannerReloadWindow: string;
  readonly updateBannerOpenExtensions: string;
  readonly updateBannerFailed: string;
  readonly updateBannerRetry: string;
  readonly updateBannerLocalSource: string;
  readonly updateBannerPluginManager: string;
  readonly updateBannerCopy: string;
  readonly updateBannerCopied: string;
  readonly updateBannerReleaseNotes: string;
  readonly updateBannerDismiss: string;
  readonly updateBannerDismissShort: string;
  readonly workspaceSiloSelectLabel: string;
  readonly workspaceGroupStandalone: string;
  readonly originPillLabel: string;
  readonly originPillInherited: string;
  readonly originPillInheritedBare: string;
  readonly originPillPeer: string;
  readonly originPillPeerBare: string;
  readonly originShortInherited: string;
  readonly originShortPeer: string;
  readonly originReadOnlyInherited: string;
  readonly originReadOnlyPeer: string;
  readonly originReadOnlyFallback: string;
  readonly stageErrorDescription: string;
  readonly stageErrorReturnHome: string;
  readonly stageErrorRetry: string;
  /** Sprint 15 (`D018`, `D019`, `D021`, `D022`, `D024`, `WOS-144`) shell controls, Undo toasts & locales. */
  readonly headerSyncPaused: string;
  readonly headerSyncPausedHint: string;
  readonly headerConnectedOne: string;
  readonly headerConnectedMany: string;
  readonly headerSettingsLabel: string;
  readonly modeSystemFlowCompact: string;
  readonly breadcrumbRecentChanges: string;
  readonly recentChangesLabel: string;
  readonly undoToastUndoAction: string;
  readonly undoToastDismiss: string;
  readonly undoToastDirectEditSaved: string;
  readonly undoToastAutoSaved: string;
  readonly undoToastProposalApproved: string;
  readonly undoToastWorkspaceRemoved: string;
  readonly undoToastRestored: string;
  readonly undoToastRestoredWorkspace: string;
  readonly undoToastError: string;
  readonly askNextTimeAction: string;
  readonly handoffFallbackNotice: string;
  readonly backToPreviousWorkspace: string;
  readonly dismissBackBar: string;
  readonly [key: string]: unknown;
}

export const enMessages: WikiWizLocaleMessages = {
  meta: {
    title: "WikiWiz",
    description: "Compiled organizational context graph, Turn-1 skills, and left-sidebar WikiWiz UI for WizOS.",
  },
  sidebarLabel: "WikiWiz",
  headerTitle: "WikiWiz",
  headerSubtitle: "Shared strategy, decisions, and living specs",
  breadcrumbLabel: "Current location",
  breadcrumbPrimer: "Home",
  breadcrumbCatchUp: "Inbox",
  breadcrumbDraft: "New draft",
  rebaseEditorLabel: "Edit against current document",
  rebaseRationaleIntro:
    "This draft was written against an older version of this document. The editor below shows the current approved text, so re-apply only the intent described here.",
  rebaseSummaryHeader: "Outdated draft summary",
  rebaseRationaleHeader: "Original rationale",
  rebaseLoadError: "Could not load the current version of this document. Try again.",
  homeEditorLabel: "Edit Home",
  homeBootstrapRationale:
    "Drafted from {count} knowledge base documents. Review the wording, then save or suggest an update.",
  openSearchCommandLabel: "Search WikiWiz",
  chapterWhyWeBuild: "Foundations",
  chapterDecisions: "Decisions",
  chapterLiveSystems: "Live systems",
  chapterGuardrails: "Guardrails",
  chapterFutureDirection: "Future direction",
  chapterWorkingNotes: "Working notes",
  canvasModeLabel: "Stage mode",
  modeRead: "Read",
  modeSystemFlow: "System flow",
  toggleMobileSpine: "Toggle sidebar",
  closeMobileSpine: "Close sidebar",
  expandToFullPanel: "Open in editor",
  scopeModeGroupLabel: "Knowledge base scope",
  scopeUnifiedWizos: "Shared + this project",
  scopeWorkspaceOnly: "This project",
  workspaceSelectLabel: "Switch project",
  activeWorkspaceFallback: "Current project",
  statusCanonicalRef: "Version {ref}",
  statusNodesCount: "{count} docs",
  statusInheritedCount: "{count} shared",
  statusNeedsReviewCount: "{count} needs review",
  statusHostConnecting: "Loading knowledge base…",
  statusHostPendingEngine: "Host engine offline or awaiting runtime activation.",
  statusHostErrorPrefix: "Host RPC status:",
  navLabel: "WikiWiz views",
  tabOverview: "Overview",
  tabAtlas: "Library",
  tabInbox: "Review queue",
  tabLineage: "Causal map",
  stubReadyBadge: "Mount point locked",
  stubInboxTitle: "Review queue",
  stubInboxDescription: "Review suggested updates in Inbox: approve, edit and approve, or dismiss with feedback.",
  stubLineageTitle: "Lineage & impact radar",
  stubLineageDescription: "Inspect causal provenance layers, upstream staleness cascades, contradictions, and unaddressed problems.",
  stubLensTitle: "Context pack lens",
  stubLensDescription: "Preview and inspect compiled context packs and size limits.",
  stageErrorTitle: "Unable to display this view",
  stageErrorDescription:
    "Something went wrong while rendering this page. You can select another document from the sidebar or return to Home.",
  stageErrorReturnHome: "Return to Home",
  stageErrorRetry: "Try again",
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
  boundaryModePeersHint: "Read selected related projects. Links stay one level deep.",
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
    "Checks every 4 hours with no account or device IDs.",
  updatesEnvDisabled: "Disabled by environment variable ({envVar}).",
  updatesCheckNow: "Check for updates",
  updatesChecking: "Checking…",
  updatesUpdating: "Updating…",
  updatesUpToDateShort: "Up to date",
  updatesOfflineShort: "Offline",
  updatesCheckFailedShort: "Check failed",
  updatesAutoOffShort: "Automatic checks off",
  updatesUpToDate: "You are up to date (v{version}).",
  updatesAvailable: "Update available: v{version}",
  updatesOffline: "Could not check for updates while offline.",
  updatesError: "Could not check for updates: {message}",
  updatesUnsupported: "Update checks are not available in this build yet.",
  helpButtonLabel: "Help and how WikiWiz works",
  helpMenuTitle: "How WikiWiz works",
  helpClose: "Close",
  helpVersionLabel: "Version {version}",
  helpSubmitFeedback: "Submit feedback",
  updateBannerTitle: "v{version} available",
  updateBannerUpdateAction: "Update",
  updateBannerUpdating: "Updating to v{version}…",
  updateBannerUpdated: "Updated to v{version}",
  updateBannerRestartEditor: "Restart editor to apply.",
  updateBannerReloadWindow: "Reload window",
  updateBannerOpenExtensions: "Open Extensions",
  updateBannerFailed: "Update failed",
  updateBannerRetry: "Retry",
  updateBannerLocalSource: "Installed from local source.",
  updateBannerPluginManager: "Update in Plugin Manager.",
  updateBannerCopy: "Copy",
  updateBannerCopied: "Copied",
  updateBannerReleaseNotes: "Release notes",
  updateBannerDismiss: "Dismiss update notice",
  updateBannerDismissShort: "Dismiss",
  workspaceSiloSelectLabel: "Active space",
  workspaceGroupStandalone: "Other projects",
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
  headerSyncPaused: "Sync paused",
  headerSyncPausedHint: "Sync paused. Open storage and backup settings to resolve.",
  headerConnectedOne: "1 connected",
  headerConnectedMany: "{count} connected",
  headerSettingsLabel: "Settings",
  modeSystemFlowCompact: "Flow",
  breadcrumbRecentChanges: "Recent changes",
  recentChangesLabel: "Recent changes",
  undoToastUndoAction: "Undo",
  undoToastDismiss: "Dismiss",
  undoToastDirectEditSaved: "Saved changes to {title}",
  undoToastAutoSaved: "Auto-saved update to {title}",
  undoToastProposalApproved: "Approved update to {title}",
  undoToastWorkspaceRemoved: "Removed {name} from WikiWiz",
  undoToastRestored: "Restored",
  undoToastRestoredWorkspace: "Restored {name}",
  undoToastError: "Could not undo: {message}",
  askNextTimeAction: "Ask next time",
  handoffFallbackNotice: "Could not send directly to your coding assistant. Prompt copied if available.",
  backToPreviousWorkspace: "Back to {name}",
  dismissBackBar: "Dismiss",
};

export const zhMessages: WikiWizLocaleMessages = {
  meta: {
    title: "WikiWiz",
    description: "面向 WizOS 的编译型组织知识图谱、首轮技能与侧边栏 WikiWiz 界面。",
  },
  sidebarLabel: "WikiWiz",
  headerTitle: "WikiWiz",
  headerSubtitle: "共享战略、决策与演进规范",
  breadcrumbLabel: "当前位置",
  breadcrumbPrimer: "主页",
  breadcrumbCatchUp: "收件箱",
  breadcrumbDraft: "新建草稿",
  rebaseEditorLabel: "基于当前文档编辑",
  rebaseRationaleIntro:
    "这份草稿是基于该文档的旧版本撰写的。下方编辑器显示当前已批准文本，请仅重新应用此处描述的意图。",
  rebaseSummaryHeader: "过期草稿摘要",
  rebaseRationaleHeader: "原始理由",
  rebaseLoadError: "无法加载该文档的当前版本，请重试。",
  homeEditorLabel: "编辑主页",
  homeBootstrapRationale: "根据知识库中的 {count} 篇文档起草。请先审阅措辞，然后保存或建议更新。",
  openSearchCommandLabel: "搜索 WikiWiz",
  chapterWhyWeBuild: "核心基础",
  chapterDecisions: "决策",
  chapterLiveSystems: "运行系统",
  chapterGuardrails: "护栏",
  chapterFutureDirection: "未来方向",
  chapterWorkingNotes: "工作笔记",
  canvasModeLabel: "画布模式",
  modeRead: "阅读",
  modeSystemFlow: "系统流",
  toggleMobileSpine: "切换侧边栏",
  closeMobileSpine: "收起侧边栏",
  expandToFullPanel: "在编辑器中打开",
  scopeModeGroupLabel: "知识库范围",
  scopeUnifiedWizos: "共享 + 当前项目",
  scopeWorkspaceOnly: "当前项目",
  workspaceSelectLabel: "切换项目",
  activeWorkspaceFallback: "当前项目",
  statusCanonicalRef: "版本 {ref}",
  statusNodesCount: "{count} 篇文档",
  statusInheritedCount: "{count} 篇共享",
  statusNeedsReviewCount: "{count} 篇待复核",
  statusHostConnecting: "正在读取知识库状态…",
  statusHostPendingEngine: "Host 引擎离线或等待运行时激活。",
  statusHostErrorPrefix: "Host RPC 状态：",
  navLabel: "WikiWiz 视图导航",
  tabOverview: "总览",
  tabAtlas: "知识库",
  tabInbox: "审阅队列",
  tabLineage: "因果图谱",
  stubReadyBadge: "挂载契约已锁定",
  stubInboxTitle: "审阅队列",
  stubInboxDescription: "在收件箱中审阅建议更新：批准、编辑后批准，或附原因忽略。",
  stubLineageTitle: "血缘与影响雷达",
  stubLineageDescription: "自顶向下检视五层因果链路、上游过期级联、矛盾边与未覆盖问题。",
  stubLensTitle: "上下文包透镜",
  stubLensDescription: "预览并检查编译后的上下文包与长度上限。",
  stageErrorTitle: "无法显示此页面",
  stageErrorDescription: "渲染此页面时发生异常。您可以从侧边栏选择其他文档，或返回主页。",
  stageErrorReturnHome: "返回主页",
  stageErrorRetry: "重试",
  boundaryPillLabel: "项目设置",
  boundaryPillWalled: "仅限此项目",
  boundaryPillInherits: "共享自 {parent}",
  boundaryPillInheritsBare: "共享上级",
  boundaryPillPeersOne: "1 个关联项目",
  boundaryPillPeers: "{count} 个关联项目",
  boundaryPillPeersBare: "关联项目",
  boundaryPillCombined: "{parent} + {count} 个关联",
  boundaryPopoverTitle: "项目设置",
  boundaryPopoverDescription: "选择此项目可以读取哪些其他项目。这里的编辑只会保存在当前项目中。",
  boundaryPopoverScope: "当前项目：{workspace}",
  boundaryModeGroupLabel: "共享知识",
  boundaryModeWalled: "仅限此项目",
  boundaryModeWalledHint: "保持此项目独立私密，其他项目的文档保持分离。",
  boundaryModeInherits: "共享上级项目知识",
  boundaryModeInheritsHint: "在当前项目文档之上读取团队或组织的共享知识。",
  boundaryModePeers: "关联其他项目",
  boundaryModePeersHint: "读取选定的相关项目，关联只延伸一层。",
  boundaryParentPathLabel: "上级项目",
  boundaryParentPathPlaceholder: "/Users/you/team-docs",
  boundaryParentPickPlaceholder: "选择已知项目或分组",
  boundaryCreateParentLabel: "若上级项目文件夹不存在则创建",
  boundaryCreateParentHint: "在连接前先创建共享上级文件夹。",
  boundaryPeerPathsLabel: "关联项目",
  boundaryPeerPathLabel: "项目文件夹路径",
  boundaryPeerPathPlaceholder: "/Users/you/projects/billing",
  boundaryPeerKnownLabel: "关联已知项目",
  boundaryAddPeer: "添加",
  boundaryLinkPeer: "关联",
  boundaryRemovePeer: "移除 {path}",
  boundaryPeersEmpty: "尚未关联任何项目。",
  boundarySiloLabel: "空间",
  boundarySiloNone: "未分配空间",
  boundaryCollectionLabel: "分组",
  boundaryCollectionNone: "未分组",
  boundaryCollectionNew: "新建分组",
  boundaryCollectionNameLabel: "新分组名称",
  boundaryCollectionNamePlaceholder: "Acme、CS 101、读书会",
  boundarySave: "保存共享设置",
  boundarySaving: "正在保存…",
  boundaryCancel: "取消",
  boundaryClose: "关闭",
  boundarySaved: "共享设置已更新。",
  boundaryUnsupported: "当前版本暂不支持修改共享设置，配置保持不变。",
  boundaryErrorSave: "无法更新共享设置：{message}",
  boundaryErrorParentPathRequired: "请先选择或填写上级项目。",
  boundaryErrorPeerPathRequired: "请至少关联一个项目。",
  boundaryErrorSelfParent: "项目不能共享自身。",
  boundaryErrorSelfPeer: "项目不能关联自身。",
  workspaceAddProject: "+ 添加项目",
  workspaceAddProjectTitle: "添加项目文件夹",
  workspaceAddProjectPathLabel: "项目文件夹路径",
  workspaceAddProjectPathPlaceholder: "/Users/you/projects/my-app",
  workspaceAddProjectNameLabel: "显示名称（可选）",
  workspaceAddProjectNamePlaceholder: "我的应用",
  workspaceAddProjectSubmit: "添加项目",
  workspaceAddProjectAdding: "正在添加…",
  workspaceAddProjectSuccess: "已添加项目。",
  workspaceAddProjectPathRequired: "请先输入项目文件夹路径。",
  workspaceAddProjectError: "无法添加项目：{message}",
  workspaceAddProjectUnsupported: "当前宿主暂不支持添加项目。",
  settingsTabSharing: "共享知识",
  settingsTabPlanner: "短期计划",
  settingsTabUpdates: "更新",
  plannerDescription: "WikiWiz 保存长期知识。你可以连接短期任务看板，或仅将其用作独立知识库。",
  plannerModeLabel: "计划模式",
  plannerModeExternal: "已连接任务看板",
  plannerModeExternalHint: "将 WikiWiz 与外部任务看板搭配使用，分别管理长期知识与短期任务。",
  plannerModeKnowledgeOnly: "仅知识库",
  plannerModeKnowledgeOnlyHint: "仅将 WikiWiz 用于长期文档，不连接任务看板。",
  plannerPresetLabel: "任务看板",
  plannerPresetLinear: "Linear",
  plannerPresetGithub: "GitHub Issues",
  plannerPresetJira: "Jira",
  plannerPresetCustom: "自定义",
  plannerTrackerNameLabel: "看板名称",
  plannerTrackerNamePlaceholder: "Notion、ClickUp 或内部看板",
  plannerUriSchemesLabel: "链接前缀（逗号分隔）",
  plannerUriSchemesPlaceholder: "linear, github, jira",
  plannerSyncStatusLabel: "自动回执同步",
  plannerSyncStatusActive: "已开启（{adapter}）",
  plannerSyncStatusOff: "已关闭（仅支持链接与手动检查）",
  plannerSave: "保存计划设置",
  plannerSaving: "正在保存…",
  plannerSaved: "计划设置已更新。",
  plannerUnsupported: "当前版本暂不支持修改计划设置。",
  plannerErrorSave: "无法更新计划设置：{message}",
  updatesSectionTitle: "自动检查更新",
  updatesAutoCheckLabel: "自动检查 WikiWiz 新版本",
  updatesAutoCheckHint: "每 4 小时检查一次，不发送任何账号或设备标识。",
  updatesEnvDisabled: "已由环境变量（{envVar}）禁用。",
  updatesCheckNow: "检查更新",
  updatesChecking: "正在检查…",
  updatesUpdating: "正在更新…",
  updatesUpToDateShort: "已是最新",
  updatesOfflineShort: "离线",
  updatesCheckFailedShort: "检查失败",
  updatesAutoOffShort: "自动检查已关闭",
  updatesUpToDate: "当前已是最新版本（v{version}）。",
  updatesAvailable: "发现新版本：v{version}",
  updatesOffline: "离线状态下无法检查更新。",
  updatesError: "无法检查更新：{message}",
  updatesUnsupported: "当前版本暂不支持检查更新。",
  helpButtonLabel: "帮助与 WikiWiz 工作方式",
  helpMenuTitle: "WikiWiz 工作方式",
  helpClose: "关闭",
  helpVersionLabel: "版本 {version}",
  helpSubmitFeedback: "提交反馈",
  updateBannerTitle: "v{version} 可用",
  updateBannerUpdateAction: "更新",
  updateBannerUpdating: "正在更新至 v{version}…",
  updateBannerUpdated: "已更新至 v{version}",
  updateBannerRestartEditor: "请重启编辑器以应用更新。",
  updateBannerReloadWindow: "重新加载窗口",
  updateBannerOpenExtensions: "打开扩展",
  updateBannerFailed: "更新失败",
  updateBannerRetry: "重试",
  updateBannerLocalSource: "从本地源码安装。",
  updateBannerPluginManager: "请在插件管理器中更新。",
  updateBannerCopy: "复制",
  updateBannerCopied: "已复制",
  updateBannerReleaseNotes: "更新日志",
  updateBannerDismiss: "关闭更新提示",
  updateBannerDismissShort: "关闭",
  workspaceSiloSelectLabel: "当前空间",
  workspaceGroupStandalone: "其他项目",
  originPillLabel: "文档来源",
  originPillInherited: "共享 · {workspace}",
  originPillInheritedBare: "共享",
  originPillPeer: "关联 · {workspace}",
  originPillPeerBare: "关联",
  originShortInherited: "共享",
  originShortPeer: "关联",
  originReadOnlyInherited: "此处为只读。该文档位于 {workspace}。请在那里编辑，或改为提交修改建议。",
  originReadOnlyPeer: "此处为只读。该文档位于 {workspace}。请在那里编辑，或改为提交修改建议。",
  originReadOnlyFallback: "此处为只读。该文档来自其他项目。请在那里编辑，或改为提交修改建议。",
  headerSyncPaused: "同步已暂停",
  headerSyncPausedHint: "同步已暂停，请打开存储与备份设置处理。",
  headerConnectedOne: "已连接 1 个",
  headerConnectedMany: "已连接 {count} 个",
  headerSettingsLabel: "设置",
  modeSystemFlowCompact: "流程",
  breadcrumbRecentChanges: "最近更改",
  recentChangesLabel: "最近更改",
  undoToastUndoAction: "撤销",
  undoToastDismiss: "关闭",
  undoToastDirectEditSaved: "已保存对 {title} 的更改",
  undoToastAutoSaved: "已自动保存对 {title} 的更新",
  undoToastProposalApproved: "已批准对 {title} 的更新",
  undoToastWorkspaceRemoved: "已从 WikiWiz 中移除 {name}",
  undoToastRestored: "已恢复",
  undoToastRestoredWorkspace: "已恢复 {name}",
  undoToastError: "无法撤销：{message}",
  askNextTimeAction: "下次询问",
  handoffFallbackNotice: "无法直接发送到编程助手，已复制提示词（若可用）。",
  backToPreviousWorkspace: "返回 {name}",
  dismissBackBar: "关闭",
};
