/**
 * Sentence-case localization dictionaries + translator factory for `LineageView` / `System flow`
 * (`views/lineage/locales.ts` — rebuilt in `WOS-29` for `D005`).
 *
 * Enforces `spec-human-ui-and-reading-ergonomics` §2.1:
 * - Natural sentence case everywhere (*Foundations*, *Decisions*, *Live systems*, *Guardrails*,
 *   *Read document*, *Grounded in X · Shapes Y systems*).
 * - Zero em dashes and zero all-caps eyebrow text in UI chrome.
 */

import type { WikiWizTranslateFn, WikiWizTranslateParams } from "../../contracts.js";
import type { WikiWizFlowColumnId } from "../../design-system/index.js";

export type LineageTranslateFn = (
  key: string,
  params?: WikiWizTranslateParams,
) => string;

export type LineageMessages = Readonly<Record<string, string>>;

export const FLOW_COLUMN_TITLE_KEYS: Readonly<Record<WikiWizFlowColumnId, string>> = {
  "why-we-build": "colWhyWeBuild",
  decisions: "colDecisions",
  "live-systems": "colLiveSystems",
  guardrails: "colGuardrails",
};

export const enLineageMessages: LineageMessages = {
  viewTitle: "System flow",
  viewSubtitle:
    "Trace how foundations and ratified decisions shape live systems and guardrails.",
  colWhyWeBuild: "Foundations",
  colDecisions: "Decisions",
  colLiveSystems: "Live systems",
  colGuardrails: "Guardrails",
  columnEmpty: "No documents in this column",
  stageHint: "Hover or click any card to trace upstream roots and downstream impact",
  showAllAction: "Show all",
  readDocumentAction: "Read document",
  impactConnectionsOne: "Grounded in {upstream} · Shapes 1 system",
  impactConnectionsMany: "Grounded in {upstream} · Shapes {downstream} systems",
  impactIdlePrompt:
    "Hover or select any card above to inspect its thesis and causal impact.",
  impactThesisFallback: "Official governance document in this project.",
  decisionSubtitle: "Decision {code}",
  healthAttentionOne: "1 item needs review",
  healthAttentionMany: "{count} items need review",
  workingNotesCountOne: "1 working note in Read mode",
  workingNotesCountMany: "{count} working notes in Read mode",
  loading: "Loading system flow…",
  loadingHint: "Mapping causal connections across the workspace.",
  loadingFocusedOn: "Focusing {title}",
  errorTitle: "System flow unavailable",
  unimplementedTitle: "Host graph engine pending",
  unimplementedBody:
    "The WikiWiz host graph engine is not active yet. System flow populates once the host graph RPC is available.",
  emptyTitle: "No system flow documents in this view",
  emptyBody:
    "No foundations, decision, live system, or guardrail documents matched the active workspace scope.",
  retry: "Retry",
};

export const zhLineageMessages: LineageMessages = {
  viewTitle: "系统流向",
  viewSubtitle: "追踪核心基础与已批准决策如何塑造在线系统与运行护栏。",
  colWhyWeBuild: "核心基础",
  colDecisions: "关键决策",
  colLiveSystems: "在线系统",
  colGuardrails: "运行护栏",
  columnEmpty: "此列暂无文档",
  stageHint: "悬停或点击任意卡片以追踪上游根源与下游影响",
  showAllAction: "显示全部",
  readDocumentAction: "阅读文档",
  impactConnectionsOne: "源于 {upstream} 项依据 · 塑造 1 项系统",
  impactConnectionsMany: "源于 {upstream} 项依据 · 塑造 {downstream} 项系统",
  impactIdlePrompt: "悬停或选择上方卡片以查看核心论点与因果影响范围。",
  impactThesisFallback: "当前项目中的正式治理文档。",
  decisionSubtitle: "决策 {code}",
  healthAttentionOne: "1 项待复核",
  healthAttentionMany: "{count} 项待复核",
  workingNotesCountOne: "另有 1 篇工作笔记",
  workingNotesCountMany: "另有 {count} 篇工作笔记",
  loading: "正在加载系统流向…",
  loadingHint: "正在梳理工作区文档与因果依赖关系。",
  loadingFocusedOn: "当前聚焦 {title}",
  errorTitle: "系统流向暂不可用",
  unimplementedTitle: "Host 图谱引擎待接入",
  unimplementedBody:
    "WikiWiz Host 图谱引擎尚未激活，待图谱服务就绪后将自动加载系统流向。",
  emptyTitle: "当前视图暂无系统流向文档",
  emptyBody: "当前工作区范围内未匹配到核心基础、决策、在线系统或运行护栏文档。",
  retry: "重试",
};

/** Locale bucket used for dictionary lookup; unknown locales fall back to `en`. */
export function normalizeLineageLocale(locale: string): "en" | "zh" {
  return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function interpolate(
  template: string,
  params: WikiWizTranslateParams | undefined,
): string {
  if (params === undefined) {
    return template;
  }
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Creates a `{param}`-interpolating translator over the view dictionary with a shell `t`
 * fallback. Pure: safe to call during render / inside `useMemo`.
 */
export function createLineageTranslator(
  t: WikiWizTranslateFn,
  locale: string,
): LineageTranslateFn {
  const dictionary =
    normalizeLineageLocale(locale) === "zh" ? zhLineageMessages : enLineageMessages;
  return (key, params) => {
    const template =
      dictionary[key] ??
      (typeof t === "function" ? t(key, params) : key);
    return interpolate(template, params);
  };
}
