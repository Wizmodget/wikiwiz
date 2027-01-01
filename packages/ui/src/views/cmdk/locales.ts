/**
 * View-Local Localization for the floating `⌘K` Dual-Mode Palette
 * (`src/client/views/cmdk/**`, `WOS-30`).
 *
 * The shell owns the shared `wikiwiz` locale namespace (`src/client/shell/locales.ts`),
 * which is upstream-locked by `WOS-4` and outside this ticket's write scope. To keep the
 * palette fully localized without editing shared files, this module owns a view-scoped
 * dictionary and falls back to the shell translator `props.t` for any key it does not
 * define.
 *
 * Copy rules (`spec-human-ui-and-reading-ergonomics`): sentence case, no developer jargon,
 * no trailing periods on controls.
 */

import type { WikiWizTranslateFn, WikiWizTranslateParams } from "../../contracts.js";

export type CmdkTranslateFn = (key: string, params?: WikiWizTranslateParams) => string;

export type CmdkMessages = Readonly<Record<string, string>>;

/**
 * English copy for every palette label, group heading, hint, and status string.
 * Keys are stable; `cmdkZhMessages` must mirror this key set exactly.
 */
export const cmdkEnMessages: CmdkMessages = {
  dialogLabel: "Search or ask",
  inputLabel: "Search documents or ask a question",
  placeholder: "Search or ask a question…",
  placeholderAsk: "Ask a question about the knowledge base…",
  modeSearch: "Search",
  modeAsk: "Cited answer",
  tabToAsk: "Tab to ask",
  shiftTabToSearch: "Shift+Tab to search",
  askIntentHint: "Press Enter to ground a cited answer",
  clear: "Clear query",
  close: "Close search",
  groupActions: "Quick actions",
  groupWhyWeBuild: "Foundations",
  groupLiveSystems: "Live systems",
  groupDecisions: "Decisions",
  groupGuardrails: "Guardrails",
  groupFutureDirection: "Future direction",
  groupPassages: "Matching passages",
  groupInProject: "In {project}",
  groupLocalProjectFallback: "In this project",
  groupConnectedProjects: "From connected projects",
  connectedProjectFallback: "Connected project",
  jumpToProjectLabel: "Open in {project}",
  actionNewScratchNote: "New working note",
  actionNewScratchNoteHint: "Start a draft note",
  actionSwitchToSystemFlow: "Switch to System flow",
  actionSwitchToSystemFlowHint: "See how notes, decisions, and rules connect",
  actionRunHarvesterNow: "Run Sweeper now",
  actionRunHarvesterNowHint: "Sweep sessions and suggest updates",
  emptyQueryHint: "Type to search {count} documents, or press Tab to ask a cited question.",
  noDocuments: "No documents in this workspace yet.",
  noMatches: "No documents match “{query}”.",
  noMatchingActions: "No quick actions match “{query}”.",
  matchCount: "{count} results",
  matchCountSingle: "1 result",
  askIdleTitle: "Ask your knowledge base",
  askIdleBody: "Type a question, then press Enter to ground an answer in cited passages.",
  askLoading: "Grounding an answer in your knowledge base…",
  askErrorTitle: "Cited answer unavailable",
  askErrorBody: "The cited answer search failed. Search documents instead.",
  askUnimplemented:
    "Cited answers are not available right now. Search documents instead.",
  askEmptyTitle: "No grounded answer",
  askEmptyBody: "No knowledge base passage matched this question. Try different words.",
  askSourcesLabel: "Sources",
  askAnswerLabel: "Grounded answer",
  askPassagesOnlyHeading: "Matching passages (model offline)",
  askPassagesOnlyBody:
    "AI answers are turned off right now, so here are the matching passages from your knowledge base.",
  askHandoffHeading: "Matching passages",
  askHandoffBody:
    "Direct answers are off, so here are the matching passages. Send them to your assistant for a full answer.",
  askInChatButton: "Ask in chat →",
  askHandoffSending: "Sending…",
  askHandoffSent: "Started in chat",
  askHandoffCopied: "Copied",
  askCopyPromptButton: "Copy prompt",
  askViewPromptButton: "View prompt",
  askHidePromptButton: "Hide prompt",
  askCopyHintWithDocs: "Copy this question with {count} cited docs into a {project} chat",
  askCopyHintOneDoc: "Copy this question with 1 cited doc into a {project} chat",
  askCopyHintPlain: "Copy this question into a {project} chat",
  askProjectFallback: "project",
  askRulesOnlyHeading: "Matching passages",
  askRulesOnlyBody:
    "AI answers are turned off right now, so here are the matching passages from your knowledge base.",
  askCitationLabel: "Citation {number}",
  askSourceOpen: "Open {title}",
  askSourceNumber: "Source {number}",
  askHighlightHint: "Hover a citation to highlight the sentence it supports.",
  askTruncated: "This answer was shortened for readability.",
  footerMove: "↑↓ move",
  footerOpen: "↵ open",
  footerAsk: "Tab ask",
  footerClose: "Esc close",
};

/**
 * Simplified Chinese mirror of `cmdkEnMessages`. Must hold exactly the same key set.
 */
export const cmdkZhMessages: CmdkMessages = {
  dialogLabel: "搜索或提问",
  inputLabel: "搜索文档或提问",
  placeholder: "搜索或提问…",
  placeholderAsk: "就知识库提问…",
  modeSearch: "搜索",
  modeAsk: "引用回答",
  tabToAsk: "Tab 提问",
  shiftTabToSearch: "Shift+Tab 返回搜索",
  askIntentHint: "按 Enter 生成引用回答",
  clear: "清空查询",
  close: "关闭搜索",
  groupActions: "快捷操作",
  groupWhyWeBuild: "核心基础",
  groupLiveSystems: "运行系统",
  groupDecisions: "决策",
  groupGuardrails: "护栏",
  groupFutureDirection: "未来方向",
  groupPassages: "匹配段落",
  groupInProject: "在 {project} 中",
  groupLocalProjectFallback: "当前项目中",
  groupConnectedProjects: "来自已连接项目",
  connectedProjectFallback: "已连接项目",
  jumpToProjectLabel: "在 {project} 中打开",
  actionNewScratchNote: "新建工作笔记",
  actionNewScratchNoteHint: "新建一份工作草稿",
  actionSwitchToSystemFlow: "切换到系统流视图",
  actionSwitchToSystemFlowHint: "查看笔记、决策与规则之间的关联",
  actionRunHarvesterNow: "立即运行清扫器",
  actionRunHarvesterNowHint: "清扫会话并建议更新",
  emptyQueryHint: "输入以搜索 {count} 份文档，或按 Tab 提出引用问题。",
  noDocuments: "该工作区暂无文档。",
  noMatches: "没有与“{query}”匹配的文档。",
  noMatchingActions: "没有与“{query}”匹配的快捷操作。",
  matchCount: "{count} 条结果",
  matchCountSingle: "1 条结果",
  askIdleTitle: "向知识库提问",
  askIdleBody: "输入问题后按 Enter，基于引用段落生成回答。",
  askLoading: "正在知识库中查找依据…",
  askErrorTitle: "引用回答不可用",
  askErrorBody: "引用回答搜索失败，请改用文档搜索。",
  askUnimplemented: "引用回答暂不可用，请改用文档搜索。",
  askEmptyTitle: "暂无有依据的回答",
  askEmptyBody: "没有匹配该问题的知识库段落，请换一种说法。",
  askSourcesLabel: "来源",
  askAnswerLabel: "有依据的回答",
  askPassagesOnlyHeading: "匹配段落（模型离线）",
  askPassagesOnlyBody: "当前未启用 AI 回答，以下是知识库中与你问题直接匹配的段落。",
  askHandoffHeading: "匹配段落",
  askHandoffBody: "当前未开启即时回答，以下是匹配段落。可发送给助手继续生成完整回答。",
  askInChatButton: "在对话中提问 →",
  askHandoffSending: "发送中…",
  askHandoffSent: "已在对话中开启",
  askHandoffCopied: "已复制",
  askCopyPromptButton: "复制提示词",
  askViewPromptButton: "查看提示词",
  askHidePromptButton: "隐藏提示词",
  askCopyHintWithDocs: "将此问题及 {count} 篇引用文档复制到 {project} 对话中",
  askCopyHintOneDoc: "将此问题及 1 篇引用文档复制到 {project} 对话中",
  askCopyHintPlain: "将此问题复制到 {project} 对话中",
  askProjectFallback: "当前项目",
  askRulesOnlyHeading: "匹配段落",
  askRulesOnlyBody: "当前处于仅规则模式，以下是知识库中与你问题匹配的段落。",
  askCitationLabel: "引用 {number}",
  askSourceOpen: "打开 {title}",
  askSourceNumber: "来源 {number}",
  askHighlightHint: "悬停引用可高亮其支撑的句子。",
  askTruncated: "该回答已适当精简，以便阅读。",
  footerMove: "↑↓ 移动",
  footerOpen: "↵ 打开",
  footerAsk: "Tab 提问",
  footerClose: "Esc 关闭",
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
 * Builds a view-scoped translator: prefers the palette dictionary, falls back to the
 * shell-provided `t` for shared keys.
 */
export function createCmdkTranslator(
  t: WikiWizTranslateFn | undefined,
  locale?: string,
): CmdkTranslateFn {
  const normalized = (locale ?? "en").toLowerCase();
  const dictionary = normalized.startsWith("zh") ? cmdkZhMessages : cmdkEnMessages;
  return (key, params) => {
    const template = dictionary[key];
    if (typeof template === "string") {
      return interpolate(template, params);
    }
    return typeof t === "function" ? t(key, params) : key;
  };
}
