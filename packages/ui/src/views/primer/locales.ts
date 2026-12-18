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
    "WikiWiz found existing files in this folder. It can read them and draft a starter knowledge base for you to review in Inbox before anything is saved.",
  onboardingLoading: "Reading this project...",
  onboardingAutoEmptyTitle: "Setting up {project}",
  onboardingAutoEmptyTitleNoName: "Setting up your project",
  onboardingAutoEmptyStatus: "Creating a clean, ready-to-use knowledge base...",
  onboardingAutoEmptyError: "Setting up your knowledge base did not finish. Try again.",
  onboardingPreviewError: "This project could not be read just now. Try again.",
  onboardingRetry: "Try again",
  onboardingSourcesLabel: "What we found",
  onboardingSourceReadme: "README",
  onboardingSourceAgentGuide: "Agent guides",
  onboardingSourceDoc: "Docs",
  onboardingSourceAdr: "Decision records",
  onboardingSourceManifest: "Project config",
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
    "Every draft lands in Inbox first so you can review, edit, or dismiss it before it becomes part of your knowledge base.",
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
    "Plain Markdown and private history live in a WikiWiz-managed folder, leaving your project folder untouched. Stays on this computer until backup is turned on.",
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
  welcomeAriaLabel: "Open a project",
  welcomeTitle: "Open or set up a project",
  welcomeLede:
    "Choose a folder open in this window or pick any folder on your computer to start your knowledge base.",
  welcomeOpenInWindow: "Open in this window",
  welcomeOpenFolderAction: "Open",
  welcomeSetupFolderAction: "Set up",
  welcomeBackupFound: "Backup found",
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
  onboardingSourceReadme: "README",
  onboardingSourceAgentGuide: "智能体指南",
  onboardingSourceDoc: "文档",
  onboardingSourceAdr: "决策记录",
  onboardingSourceManifest: "项目配置",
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
    "纯 Markdown 文档和独立历史保存在 WikiWiz 管理目录中，不改动项目文件夹。未开启私有备份前仅保留在本机。",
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
  welcomeAriaLabel: "打开项目",
  welcomeTitle: "打开或设置一个项目",
  welcomeLede: "选择当前窗口中已打开的文件夹，或从电脑中任选一个文件夹开始使用。",
  welcomeOpenInWindow: "当前窗口已打开",
  welcomeOpenFolderAction: "打开",
  welcomeSetupFolderAction: "设置",
  welcomeBackupFound: "发现备份",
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
