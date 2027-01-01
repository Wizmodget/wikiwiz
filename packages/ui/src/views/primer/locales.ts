/**
 * View-Local Localization for the governed Narrative `Home`
 * (`src/client/views/primer/**`, `D009`, `WOS-59` / `WOS-60`).
 *
 * The shell owns the shared `wikiwiz` locale namespace (`src/client/shell/locales.ts`), which is
 * outside this ticket's write scope. This module owns a view-scoped dictionary and falls back to
 * the shell translator `props.t` for any key it does not define.
 *
 * The legacy `Start here` primer copy (lede, orientation headings, reading-path cards, and
 * shipped/in-progress counters) is retired with `PrimerView` (`WOS-60`).
 *
 * Copy rules (`spec-human-ui-and-reading-ergonomics`): sentence case, no developer jargon,
 * no trailing periods on controls.
 */

import type { WikiWizTranslateFn, WikiWizTranslateParams } from "../../contracts.js";

export type PrimerTranslateFn = (key: string, params?: WikiWizTranslateParams) => string;

export type PrimerMessages = Readonly<Record<string, string>>;

/**
 * English copy for the `Home` header, edit handoff, empty state, and quiet review link.
 * Keys are stable; `primerZhMessages` must mirror this key set exactly.
 */
export const primerEnMessages: PrimerMessages = {
  catchUpLink: "Review {count} pending changes in Inbox",
  catchUpLinkSingle: "Review 1 pending change in Inbox",
  homeViewTitle: "Home",
  homeEdit: "Edit",
  homeLoading: "Loading the project story...",
  homeLoadError: "Home could not be loaded. Reload the window to try again.",
  homeEmptyTitle: "This project has no Home story yet",
  homeEmptyBody:
    "Home is the short, plain-English story of this project: where it came from, what it values, what it does today, and where it is going. Draft a first version from the knowledge base, then review and save it in the editor.",
  homeReadyTitle: "Your knowledge base is ready",
  homeReadyBody:
    "Start by adding a note or working with your AI coding assistant. Lasting decisions, rules, and plans will live here as your project grows.",
  homeEmptyConnectPlanner: "Connect a short-term planner",
  homeEmptyHowItWorks: "How WikiWiz works",
  homeBootstrapAction: "\u2726 Draft Home from knowledge base",
  homeBootstrapLoading: "Drafting Home...",
  homeBootstrapError: "Home could not be drafted right now. Try again.",
  homePeekClose: "Close",
  homePeekOpenFull: "Open full \u2192",
  homePeekSummaryUnavailable: "Open the document to read the full context",
  onboardingAriaLabel: "Set up WikiWiz",
  onboardingTitle: "Set up WikiWiz for {project}",
  onboardingTitleNoName: "Set up WikiWiz for this project",
  onboardingLede:
    "WikiWiz found existing files in this folder. It can read them and draft a starter knowledge base for you to review in your Inbox before anything is saved.",
  onboardingLoading: "Reading this project...",
  onboardingAutoEmptyTitle: "Setting up {project}",
  onboardingAutoEmptyTitleNoName: "Setting up your project",
  onboardingAutoEmptyStatus: "Creating a clean, ready-to-use knowledge base...",
  onboardingAutoEmptyError: "Setting up your knowledge base did not finish. Try again.",
  onboardingPreviewError: "This project could not be read just now. Try again.",
  onboardingRetry: "Try again",
  onboardingSourcesLabel: "What we found",
  onboardingSourcesInlineLabel: "Found",
  onboardingSourceReadme: "README",
  onboardingSourceAgentGuide: "Agent guides",
  onboardingSourceDoc: "Docs",
  onboardingSourceAdr: "Decision records",
  onboardingSourceManifest: "Project config",
  onboardingSourceHistory: "Project history",
  onboardingCommits: "Project history {count}",
  onboardingSourcesEmpty:
    "No project docs found yet. WikiWiz will draft a simple starter knowledge base from the folder name.",
  onboardingModelLabel: "Model",
  onboardingModelLine: "Drafted with {model}.",
  onboardingModelOffline:
    "No AI model is active, so WikiWiz will use its built-in starter template offline.",
  onboardingPlannerTitle: "Short-term planner",
  onboardingPlannerBody:
    "WikiWiz holds lasting decisions, rules, and plans. Your task tracker handles this week's tasks and bugs.",
  onboardingPlannerConnect: "Connect a task tracker",
  onboardingPlannerKnowledgeOnly: "Knowledge base only",
  onboardingPlannerPresetLinear: "Linear",
  onboardingPlannerPresetGithub: "GitHub Issues",
  onboardingPlannerPresetJira: "Jira",
  onboardingPlannerPresetCustom: "Custom",
  onboardingStarterAction: "\u2726 Generate starter knowledge base",
  onboardingStarterLoading: "Drafting starter knowledge base...",
  onboardingStarterHint:
    "Every draft lands in your Inbox first so you can review, edit, or dismiss it before it becomes part of your knowledge base.",
  onboardingEmptyAction: "Start empty instead",
  onboardingEmptyLoading: "Setting up your knowledge base...",
  onboardingEmptyHint: "Creates a clean, ready-to-use knowledge base with no AI calls.",
  onboardingRunError: "Setting up WikiWiz did not finish. Try again.",
  onboardingProjectNameLabel: "Project name",
  onboardingProjectNamePlaceholder: "My project",
  onboardingEmptyLede:
    "Choose where WikiWiz stores this project's knowledge base. You can move it anytime in Settings.",
  onboardingStorageLabel: "Where to store knowledge",
  onboardingStorageSeparateTitle: "Keep separate from project files",
  onboardingStorageSeparateDesc:
    "Plain Markdown and private history live in a WikiWiz-managed folder, leaving your project folder untouched.",
  onboardingStorageInRepoTitle: "Save inside the project folder",
  onboardingStorageInRepoDesc:
    "Docs live inside your project folder and travel with the project's normal sharing and build flow.",
  onboardingHistoryLabel: "How updates are saved",
  onboardingHistoryWithProjectTitle: "Save alongside my project changes",
  onboardingHistoryWithProjectDesc:
    "Writes clean Markdown files without creating separate background history entries.",
  onboardingHistoryAutoTitle: "Save automatically in the background",
  onboardingHistoryAutoDesc:
    "Saves knowledge snapshots automatically after the quiet undo window without touching code edits.",
  onboardingCreateKnowledgeBase: "Create knowledge base",
  onboardingBackupMatchedNotice: "Found an existing private backup for this project.",
  onboardingBackupReconnectAction: "Reconnect backup",
  onboardingModelStarterLabel: "Model for starter drafts",
  onboardingModelRecommendedBadge: "Recommended",
  onboardingConfigureAiLink: "Configure AI…",
  onboardingHandoffAction: "Draft with your coding agent",
  onboardingHandoffLoading: "Sending to your coding agent...",
  onboardingHandoffDone: "Sent starter-pack instructions to your coding agent.",
  onboardingHandoffError: "Could not send to your coding agent. Try again.",
  onboardingPlannerToggle: "Connect a task tracker (optional)",
  onboardingPlannerPresetSelectLabel: "Task tracker",
  onboardingStep1Label: "1. Name & storage",
  onboardingStep2Label: "2. Starter docs",
  onboardingStep1Title: "Set up {project}",
  onboardingStep1TitleNoName: "Set up this project",
  onboardingStep1Lede:
    "Choose where notes live. You can move your knowledge base anytime in Settings.",
  onboardingFolderLabel: "Folder: {slug}",
  onboardingContinueAction: "Continue",
  onboardingBackToStorage: "Back to storage",
  onboardingStep2Title: "Draft a starter knowledge base",
  onboardingStorageSeparateNote:
    "Stays on this computer until you turn on Backup in Settings.",
  onboardingStorageInRepoNote: "Visible to anyone with access to this project.",
  onboardingBackupMatchedTitle: "Found an existing private backup",
  onboardingBackupMatchedBody: "Reconnect to restore your notes and skip setup.",
  onboardingModelDefaultHint: "Defaults to best available",
  onboardingModelBestBadge: "Best available",
  onboardingDirectDraftAction: "Set up & draft starter docs",
  onboardingHandoffCardTitleDirect: "Draft with your {host} agent",
  onboardingHandoffCardTitleClipboard: "Draft with your coding agent",
  onboardingHandoffCardBodyDirect:
    "Sets up your knowledge base and sends /wikiwiz-onboard to a new chat using your existing login. Starter drafts arrive in Inbox automatically.",
  onboardingHandoffCardBodyClipboard:
    "Sets up your knowledge base and prepares a starter /wikiwiz-onboard prompt to copy into a project chat. Drafts appear in Inbox once staged.",
  onboardingHandoffActionDirectChat: "Set up & draft in chat",
  onboardingHandoffActionClipboard: "Set up & get prompt",
  onboardingHandoffLoadingDirect: "Starting chat draft...",
  onboardingHandoffLoadingClipboard: "Setting up...",
  onboardingMoreOptionsToggle: "More setup options",
  onboardingOfflineTemplateTitle: "Built-in offline template",
  onboardingOfflineTemplateDesc: "Drafts simple starter files locally with zero AI calls.",
  onboardingOfflineTemplateAction: "Use offline template",
  onboardingDirectAiTitle: "Direct AI model",
  onboardingDirectAiDesc:
    "Connect a local Ollama model or your own API key in Settings.",
  onboardingEmptyFolderLede:
    "This folder is empty. Choose where WikiWiz stores notes for this project. You can move it anytime in Settings.",
  handoffListeningLabel: "Waiting for drafts...",
  handoffBadgePromptCopied: "Prompt copied",
  handoffTitleDirect: "{host} is drafting your starter docs",
  handoffTitleClipboard: "Draft starter docs in a {project} chat",
  handoffBodyDirect:
    "Drafts for {project} will appear in Inbox automatically as your agent finishes.",
  handoffBodyClipboard:
    "Copy this starter prompt into a {project} chat. Drafts will appear in Inbox once staged.",
  handoffPromptLabel: "Starter prompt",
  handoffShowPrompt: "Show prompt",
  handoffHidePrompt: "Hide prompt",
  handoffCopyPrompt: "Copy prompt",
  handoffCopyShort: "Copy starter prompt",
  handoffCopied: "Copied",
  handoffArrivedTitle: "{count} starter drafts are ready in Inbox",
  handoffArrivedBody:
    "Review, edit, or dismiss each draft for {project} before anything is saved.",
  handoffArrivedAction: "Review in Inbox",
  welcomeAriaLabel: "Open a project",
  welcomeTitle: "Open or set up a project",
  welcomeLede:
    "Choose a folder open in this window or pick any folder on your computer to start your knowledge base.",
  welcomeOpenInWindow: "Open in this window",
  welcomeOpenFolderAction: "Open",
  welcomeSetupFolderAction: "Set up",
  welcomeBackupFound: "Backup found",
  welcomeReadyBadge: "Ready",
  welcomeStatusReady: "Already set up",
  welcomeStatusBackup: "Matches your private backup",
  welcomeStatusExisting: "Existing files found",
  welcomeReconnectAction: "Reconnect",
  welcomeFoldersCount: "{count} folders detected",
  welcomeRemoteFallbackNote:
    "Shown automatically because this remote session has no native folder picker.",
  welcomeChooseFolder: "Add project",
  welcomeChoosingFolder: "Opening folder picker…",
  welcomePathLabel: "Project folder path",
  welcomePathPlaceholder: "/Users/you/projects/my-app",
  welcomeOpenPathAction: "Open project",
  welcomeOpeningPath: "Opening…",
  welcomePathRequired: "Enter a project folder path first.",
  welcomeError: "Could not open this folder: {message}",
};

/**
 * Simplified Chinese mirror of `primerEnMessages`. Must hold exactly the same key set.
 */
export const primerZhMessages: PrimerMessages = {
  catchUpLink: "在收件箱查看 {count} 项待审核变更",
  catchUpLinkSingle: "在收件箱查看 1 项待审核变更",
  homeViewTitle: "主页",
  homeEdit: "编辑",
  homeLoading: "正在加载项目故事...",
  homeLoadError: "主页暂时无法加载。请刷新窗口后重试。",
  homeEmptyTitle: "这个项目还没有主页故事",
  homeEmptyBody:
    "主页用平实的语言讲述这个项目的故事：它从哪里来，看重什么，今天在做什么，又将走向哪里。可以从知识库起草第一版，然后在编辑器中审阅并保存。",
  homeReadyTitle: "你的知识库已就绪",
  homeReadyBody:
    "从添加笔记或与你的 AI 编程助手协作开始。随着项目推进，长期决策、规则和方案会沉淀在这里。",
  homeEmptyConnectPlanner: "连接短期任务看板",
  homeEmptyHowItWorks: "了解 WikiWiz 工作方式",
  homeBootstrapAction: "\u2726 从知识库起草主页",
  homeBootstrapLoading: "正在起草主页...",
  homeBootstrapError: "主页暂时无法起草。请重试。",
  homePeekClose: "关闭",
  homePeekOpenFull: "阅读全文 \u2192",
  homePeekSummaryUnavailable: "打开文档以阅读完整内容",
  onboardingAriaLabel: "设置 WikiWiz",
  onboardingTitle: "为 {project} 设置 WikiWiz",
  onboardingTitleNoName: "为这个项目设置 WikiWiz",
  onboardingLede:
    "WikiWiz 在这个文件夹中发现了现有文件。它可以读取这些文件并起草一份初始知识库，供你在收件箱中审阅后再保存。",
  onboardingLoading: "正在读取这个项目...",
  onboardingAutoEmptyTitle: "正在设置 {project}",
  onboardingAutoEmptyTitleNoName: "正在设置你的项目",
  onboardingAutoEmptyStatus: "正在创建干净、开箱即用的知识库...",
  onboardingAutoEmptyError: "知识库初始化未完成。请重试。",
  onboardingPreviewError: "暂时无法读取这个项目。请重试。",
  onboardingRetry: "重试",
  onboardingSourcesLabel: "已发现的内容",
  onboardingSourcesInlineLabel: "已发现",
  onboardingSourceReadme: "README",
  onboardingSourceAgentGuide: "智能体指南",
  onboardingSourceDoc: "文档",
  onboardingSourceAdr: "决策记录",
  onboardingSourceManifest: "项目配置",
  onboardingSourceHistory: "项目记录",
  onboardingCommits: "项目记录 {count}",
  onboardingSourcesEmpty: "暂时没有项目文档。WikiWiz 将根据文件夹名称起草一份简明初始知识库。",
  onboardingModelLabel: "模型",
  onboardingModelLine: "由 {model} 起草。",
  onboardingModelOffline: "当前没有可用的 AI 模型，WikiWiz 将离线使用内置初始模板。",
  onboardingPlannerTitle: "短期计划",
  onboardingPlannerBody:
    "WikiWiz 保存长期决策、规则和方案；你的任务看板负责本周任务和缺陷。",
  onboardingPlannerConnect: "连接任务看板",
  onboardingPlannerKnowledgeOnly: "仅知识库",
  onboardingPlannerPresetLinear: "Linear",
  onboardingPlannerPresetGithub: "GitHub Issues",
  onboardingPlannerPresetJira: "Jira",
  onboardingPlannerPresetCustom: "自定义",
  onboardingStarterAction: "\u2726 生成初始知识库",
  onboardingStarterLoading: "正在起草初始知识库...",
  onboardingStarterHint: "每份草稿都会先进入收件箱，由你审阅、编辑或忽略后再加入知识库。",
  onboardingEmptyAction: "改为从空白开始",
  onboardingEmptyLoading: "正在初始化知识库...",
  onboardingEmptyHint: "创建干净可用的知识库，不调用任何 AI。",
  onboardingRunError: "WikiWiz 的设置没有完成。请重试。",
  onboardingProjectNameLabel: "项目名称",
  onboardingProjectNamePlaceholder: "我的项目",
  onboardingEmptyLede: "选择 WikiWiz 保存此项目知识库的位置。之后可随时在设置中迁移。",
  onboardingStorageLabel: "知识存放位置",
  onboardingStorageSeparateTitle: "与项目文件分开存放",
  onboardingStorageSeparateDesc:
    "纯 Markdown 文档和独立历史保存在 WikiWiz 管理目录中，不改动项目文件夹。",
  onboardingStorageInRepoTitle: "保存在项目文件夹内",
  onboardingStorageInRepoDesc: "文档随项目一起保存和流转，任何有该项目访问权限的人都能看到。",
  onboardingHistoryLabel: "历史保存方式",
  onboardingHistoryWithProjectTitle: "随我的项目改动一并保存",
  onboardingHistoryWithProjectDesc: "写入干净的 Markdown 文件，不单独创建后台历史记录。",
  onboardingHistoryAutoTitle: "在后台自动保存",
  onboardingHistoryAutoDesc: "仅对知识文档后台自动保存快照，不触碰其他未保存代码。",
  onboardingCreateKnowledgeBase: "创建知识库",
  onboardingBackupMatchedNotice: "检测到此项目已有私有备份。",
  onboardingBackupReconnectAction: "重新连接备份",
  onboardingModelStarterLabel: "初始草稿模型",
  onboardingModelRecommendedBadge: "推荐",
  onboardingConfigureAiLink: "配置 AI…",
  onboardingHandoffAction: "由你的编程助手起草",
  onboardingHandoffLoading: "正在发送给编程助手...",
  onboardingHandoffDone: "已将初始知识库起草指令发送给你的编程助手。",
  onboardingHandoffError: "暂时无法发送给编程助手，请重试。",
  onboardingPlannerToggle: "连接任务看板（可选）",
  onboardingPlannerPresetSelectLabel: "任务看板",
  onboardingStep1Label: "1. 名称与存储",
  onboardingStep2Label: "2. 初始文档",
  onboardingStep1Title: "设置 {project}",
  onboardingStep1TitleNoName: "设置这个项目",
  onboardingStep1Lede: "选择笔记存放位置。你可以随时在设置中迁移知识库。",
  onboardingFolderLabel: "文件夹：{slug}",
  onboardingContinueAction: "继续",
  onboardingBackToStorage: "返回存储设置",
  onboardingStep2Title: "起草初始知识库",
  onboardingStorageSeparateNote: "在设置中开启私有备份前，仅保留在本机。",
  onboardingStorageInRepoNote: "任何有该项目访问权限的人都能看到。",
  onboardingBackupMatchedTitle: "检测到已有私有备份",
  onboardingBackupMatchedBody: "重新连接以恢复笔记并跳过设置。",
  onboardingModelDefaultHint: "默认使用最佳可用模型",
  onboardingModelBestBadge: "最佳可用",
  onboardingDirectDraftAction: "设置并起草初始文档",
  onboardingHandoffCardTitleDirect: "由你的 {host} 助手起草",
  onboardingHandoffCardTitleClipboard: "由你的编程助手起草",
  onboardingHandoffCardBodyDirect:
    "初始化知识库并使用你现有的登录向新对话发送 /wikiwiz-onboard。初始草稿会自动出现在收件箱中。",
  onboardingHandoffCardBodyClipboard:
    "初始化知识库并准备 /wikiwiz-onboard 初始提示词，复制到项目对话中后，草稿会自动出现在收件箱中。",
  onboardingHandoffActionDirectChat: "设置并在对话中起草",
  onboardingHandoffActionClipboard: "设置并获取提示词",
  onboardingHandoffLoadingDirect: "正在启动对话起草...",
  onboardingHandoffLoadingClipboard: "正在设置...",
  onboardingMoreOptionsToggle: "更多设置选项",
  onboardingOfflineTemplateTitle: "内置离线模板",
  onboardingOfflineTemplateDesc: "在本地生成简明初始文件，不调用任何 AI。",
  onboardingOfflineTemplateAction: "使用离线模板",
  onboardingDirectAiTitle: "直连 AI 模型",
  onboardingDirectAiDesc: "在设置中连接本地 Ollama 模型或你自己的 API 密钥。",
  onboardingEmptyFolderLede:
    "此文件夹为空。请选择 WikiWiz 保存该项目笔记的位置。之后可随时在设置中迁移。",
  handoffListeningLabel: "正在等待草稿...",
  handoffBadgePromptCopied: "提示词已复制",
  handoffTitleDirect: "{host} 正在起草初始文档",
  handoffTitleClipboard: "在 {project} 对话中起草初始文档",
  handoffBodyDirect: "助手完成后，{project} 的草稿会自动出现在收件箱中。",
  handoffBodyClipboard: "将此初始提示词复制到 {project} 对话中，草稿提交后会出现在收件箱中。",
  handoffPromptLabel: "初始提示词",
  handoffShowPrompt: "显示提示词",
  handoffHidePrompt: "隐藏提示词",
  handoffCopyPrompt: "复制提示词",
  handoffCopyShort: "复制初始提示词",
  handoffCopied: "已复制",
  handoffArrivedTitle: "收件箱中有 {count} 份初始草稿待审阅",
  handoffArrivedBody: "在保存到知识库前，请审阅、编辑或忽略 {project} 的每份草稿。",
  handoffArrivedAction: "前往收件箱审阅",
  welcomeAriaLabel: "打开项目",
  welcomeTitle: "打开或设置一个项目",
  welcomeLede: "选择当前窗口中已打开的文件夹，或从电脑中任选一个文件夹开始使用。",
  welcomeOpenInWindow: "当前窗口已打开",
  welcomeOpenFolderAction: "打开",
  welcomeSetupFolderAction: "设置",
  welcomeBackupFound: "发现备份",
  welcomeReadyBadge: "已就绪",
  welcomeStatusReady: "已完成设置",
  welcomeStatusBackup: "匹配你的私有备份",
  welcomeStatusExisting: "发现现有文件",
  welcomeReconnectAction: "重新连接",
  welcomeFoldersCount: "检测到 {count} 个文件夹",
  welcomeRemoteFallbackNote: "由于此远程会话没有本地文件夹选择器，因此自动显示路径输入框。",
  welcomeChooseFolder: "添加项目",
  welcomeChoosingFolder: "正在打开文件夹选择器…",
  welcomePathLabel: "项目文件夹路径",
  welcomePathPlaceholder: "/Users/you/projects/my-app",
  welcomeOpenPathAction: "打开项目",
  welcomeOpeningPath: "正在打开…",
  welcomePathRequired: "请先输入项目文件夹路径。",
  welcomeError: "无法打开此文件夹：{message}",
};

function interpolate(template: string, params?: WikiWizTranslateParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

/**
 * Builds a view-scoped translator: prefers the `Home` dictionary, falls back to the
 * shell-provided `t` for shared keys.
 */
export function createPrimerTranslator(
  t: WikiWizTranslateFn | undefined,
  locale?: string,
): PrimerTranslateFn {
  const normalized = (locale ?? "en").toLowerCase();
  const dictionary = normalized.startsWith("zh") ? primerZhMessages : primerEnMessages;
  return (key, params) => {
    const template = dictionary[key];
    if (typeof template === "string") {
      return interpolate(template, params);
    }
    return typeof t === "function" ? t(key, params) : key;
  };
}
