/**
 * Editorial Action Labels, Human Title Resolution & Calm Source Attribution
 * for View 2: Review Queue (`WOS-7`, `WOS-23`).
 *
 * Implements `wiki/specs/spec-human-ui-and-reading-ergonomics.md` §2 Laws 3–4:
 * - Translates `(operation, candidateNodeType)` into plain-English editorial labels
 *   (*New Landmine*, *Update Specification*, *Supersede Decision*, *Flag for Review*,
 *   *Archive Non-Goal*).
 * - Resolves human document titles via `resolveNodeTitle(targetNodeId, catalogIndex)`
 *   and extracts `# Heading` from `proposedMarkdown` for net-new `create-node` items.
 * - Translates technical `producerId` strings into calm human source attribution
 *   (*Daily Harvester*, *Weekly Gardener*, *Session proposal*, *Manual draft*).
 * - Formats provenance URIs into crisp human chips (*Linear WOS-16*, *Commit 1805b32*,
 *   resolved Wiki document titles).
 */

import type {
  ApprovalCategory,
  InboxProposalItem,
  NodeType,
  ProposalOperation,
  ProposalProducerTier,
  ProposalReasonPill,
  ProposalStatus,
  ProvenanceRef,
} from "../../contracts.js";
import type { NodeTitleIndex } from "../../contracts.js";
import {
  cleanDisplayTitle,
  formatExternalWorkRef,
  formatNodeTypeLabel,
  resolveNodeTitle,
} from "../../design-system/index.js";
import { parseFrontmatter } from "./diff.js";
import {
  type InboxMessageKey,
  type InboxTranslateFn,
  isChineseLocale,
} from "./messages.js";

const EDITORIAL_NODE_TYPE_ZH: Readonly<Record<NodeType, string>> = {
  vision: "愿景",
  principle: "核心原则",
  persona: "用户画像",
  problem: "问题定义",
  evidence: "实证依据",
  "strategic-bet": "战略押注",
  metric: "关键指标",
  decision: "决策",
  "non-goal": "非目标",
  architecture: "架构",
  spec: "规范",
  playbook: "操作手册",
  glossary: "术语表",
  landmine: "避坑指南",
  "killed-approach": "否决方案",
  "env-fact": "环境事实",
  note: "工作笔记",
  "work-ref": "工作引用",
};

const OPERATION_KEYS: Readonly<Record<ProposalOperation, InboxMessageKey>> = {
  "create-node": "operationCreate",
  "patch-node": "operationPatch",
  "supersede-node": "operationSupersede",
  "flag-needs-review": "operationFlag",
  "archive-node": "operationArchive",
};

const STATUS_KEYS: Readonly<Record<ProposalStatus, InboxMessageKey>> = {
  pending: "statusPending",
  accepted: "statusAccepted",
  "edited-and-accepted": "statusEditedAccepted",
  rejected: "statusRejected",
  superseded: "statusSuperseded",
};

const TIER_KEYS: Readonly<Record<ProposalProducerTier, InboxMessageKey>> = {
  frontier: "tierFrontier",
  economy: "tierEconomy",
  human: "tierHuman",
};

export function operationMessageKey(operation: ProposalOperation): InboxMessageKey {
  return OPERATION_KEYS[operation];
}

export function proposalStatusMessageKey(status: ProposalStatus): InboxMessageKey {
  return STATUS_KEYS[status];
}

export function producerTierMessageKey(tier: ProposalProducerTier): InboxMessageKey {
  return TIER_KEYS[tier];
}

export function proposalStatusClassName(status: ProposalStatus): string {
  return `ww-inbox-badge ww-inbox-status-${status}`;
}

/**
 * True when an accepted/edited-and-accepted Inbox history item has a persisted `recent_changes`
 * undo timestamp (`WOS-171`). `ProposalStatus` itself stays immutable.
 */
export function isProposalUndone(item: InboxProposalItem): boolean {
  return (
    (item.proposal.status === "accepted" ||
      item.proposal.status === "edited-and-accepted") &&
    typeof item.undoneAt === "string" &&
    item.undoneAt.length > 0
  );
}

/** Quiet localized label for reverted Inbox history items (`WOS-171`). */
export function formatProposalUndoneLabel(locale = "en"): string {
  return isChineseLocale(locale) ? "已撤销" : "Undone";
}

/**
 * Plain-English editorial action label leading each queue card and inspection brief:
 * e.g. *New Landmine*, *Update Specification*, *Supersede Decision*, *Flag for Review*,
 * *Archive Non-Goal*.
 */
export function formatEditorialActionLabel(
  operation: ProposalOperation,
  candidateNodeType: NodeType,
  t: InboxTranslateFn,
  locale = "en",
): string {
  if (operation === "flag-needs-review") {
    return t("operationFlag");
  }
  const typeLabel = isChineseLocale(locale)
    ? EDITORIAL_NODE_TYPE_ZH[candidateNodeType]
    : formatNodeTypeLabel(candidateNodeType);
  return t(OPERATION_KEYS[operation], { type: typeLabel });
}

/**
 * Replaces technical `producer_id` strings with calm human source attribution:
 * *Daily Harvester*, *Weekly Gardener*, *Session proposal*, *Manual draft*.
 */
export function formatHumanProducerSource(
  producerId: string,
  modelTier: ProposalProducerTier,
  t: InboxTranslateFn,
): string {
  const normalized = producerId.trim().toLowerCase();
  if (normalized === "daily-harvester" || normalized.startsWith("daily-harvester:")) {
    return t("sourceDailyHarvester");
  }
  if (normalized === "weekly-gardener" || normalized.startsWith("weekly-gardener:")) {
    return t("sourceWeeklyGardener");
  }
  // `D010` renames the overnight metabolism routine to "Sweeper". Historical
  // `daily-harvester` / `weekly-gardener` rows above stay readable for old proposals.
  if (normalized.includes("sweeper")) {
    return t("sourceSweeper");
  }
  if (
    modelTier === "human" ||
    normalized === "cli" ||
    normalized === "manual" ||
    normalized === "human" ||
    normalized === "wikiweb-atlas" ||
    normalized === "wikiweb-human"
  ) {
    return t("sourceManualDraft");
  }
  if (
    normalized === "dsh-session" ||
    normalized.startsWith("dsh-session-") ||
    normalized.startsWith("dsh-session:") ||
    normalized.startsWith("dsh-session/") ||
    normalized === "wikiwiz_capture" ||
    normalized.startsWith("session:") ||
    normalized.startsWith("session/") ||
    normalized.startsWith("session-") ||
    normalized.startsWith("agent:") ||
    normalized.startsWith("agent/") ||
    normalized.startsWith("wos-")
  ) {
    return t("sourceSessionProposal");
  }
  // Fallback for custom automated producers: humanize kebab/snake identifiers calmly.
  const words = producerId.trim().replace(/[:_-]+/gu, " ").trim();
  if (words.length === 0) {
    return t("sourceSessionProposal");
  }
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** Strips inline Markdown punctuation (`**`, `*`, `` ` ``, `[[...]]`) for plain card previews/titles. */
export function stripInlineMarkdownSyntax(text: string): string {
  return text
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
    .replace(/\[\[([^\]]+)\]\]/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?)]|$)/gu, "$1$2")
    .trim();
}

const LEADING_H1_PATTERN = /^#\s+(.+)$/mu;

/**
 * Extracts the first level-1 `# Heading` from a Markdown document's body
 * (ignoring YAML frontmatter and fenced code blocks).
 */
export function extractProposedHeadingTitle(markdown: string): string | null {
  const { body } = parseFrontmatter(markdown);
  const lines = body.split(/\r?\n/u);
  let inFence = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(?:`{3,}|~{3,})/u.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const match = LEADING_H1_PATTERN.exec(trimmed);
    if (match && match[1]) {
      const cleaned = stripInlineMarkdownSyntax(match[1]);
      if (cleaned.length > 0) {
        const { codeTag, headline } = cleanDisplayTitle(cleaned);
        return codeTag ? `${codeTag}: ${headline}` : headline;
      }
    }
  }
  return null;
}

/**
 * Resolves the human title of a proposal target:
 * 1. Canonical `catalogIndex` entry via `resolveNodeTitle(targetNodeId, catalogIndex)` (stripped of backticks).
 * 2. `currentTargetNode.title` when present (cleaned via `cleanDisplayTitle`).
 * 3. Leading `# Heading` extracted from `proposal.proposedMarkdown` (for net-new `create-node` cards).
 * 4. Humanized slug fallback via `resolveNodeTitle`.
 */
export function resolveProposalHumanTitle(
  item: InboxProposalItem,
  catalogIndex?: NodeTitleIndex,
): string {
  const { proposal, currentTargetNode } = item;

  if (catalogIndex?.has(proposal.targetNodeId)) {
    return stripInlineMarkdownSyntax(resolveNodeTitle(proposal.targetNodeId, catalogIndex));
  }

  if (currentTargetNode && currentTargetNode.title.trim().length > 0) {
    const { codeTag, headline } = cleanDisplayTitle(
      stripInlineMarkdownSyntax(currentTargetNode.title),
    );
    return codeTag ? `${codeTag}: ${headline}` : headline;
  }

  const extractedHeading = extractProposedHeadingTitle(proposal.proposedMarkdown);
  if (extractedHeading !== null) {
    return extractedHeading;
  }

  return stripInlineMarkdownSyntax(resolveNodeTitle(proposal.targetNodeId, catalogIndex));
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Formats an ISO-8601 timestamp into a calm UTC calendar label (`Nov 27, 2026`). */
export function formatCalmTimestamp(isoTimestamp: string, locale = "en"): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(isoTimestamp.trim());
  if (!match || !match[1] || !match[2] || !match[3]) {
    return isoTimestamp;
  }
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (monthIdx < 0 || monthIdx > 11 || Number.isNaN(day)) {
    return isoTimestamp;
  }
  if (isChineseLocale(locale)) {
    return `${year}年${monthIdx + 1}月${day}日`;
  }
  return `${MONTH_ABBR[monthIdx]} ${day}, ${year}`;
}

/** Extracts the node id from `wiki://node/<id>` or `wiki://<id>` provenance URIs. */
export function wikiNodeIdFromProvenanceUri(uri: string): string | null {
  const match = /^(?:wiki|wikiwiz):\/\/(?:node\/)?([^/?#]+)/iu.exec(uri.trim());
  return match?.[1] ?? null;
}

const GIT_COMMIT_URI_PATTERN = /^git:\/\/commit\/([0-9a-fA-F]{7,40})/iu;
const BARE_HEX_SHA_PATTERN = /^[0-9a-fA-F]{7,40}$/u;
const DSH_SESSION_URI_PATTERN = /^dsh:\/\/session\/([^/?#]+)/iu;
const LINEAR_HTTPS_PATTERN = /^https?:\/\/linear\.app\/[^/]+\/issue\/([A-Za-z]+-\d+)/iu;
const REPO_RELATIVE_FILE_REF_PATTERN = /^(?:file:\/\/|path:)?([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)$/u;

/**
 * True when a non-linkable `ProvenanceRef` is a benign informational receipt
 * (bare commit SHA or workspace-relative file path) rather than an unsafe URI scheme.
 */
export function isBenignStaticProvenanceRef(ref: ProvenanceRef): boolean {
  const raw = ref.uri.trim();
  if (ref.kind === "git-commit" && BARE_HEX_SHA_PATTERN.test(raw)) {
    return true;
  }
  if (ref.kind === "file-path") {
    const m = REPO_RELATIVE_FILE_REF_PATTERN.exec(raw);
    if (m?.[1] && !m[1].includes("..")) {
      return true;
    }
  }
  return false;
}

/**
 * Formats a `ProvenanceRef` into a clean, human-scannable chip label:
 * - `linear://WOS-16` -> `Linear WOS-16`
 * - `git://commit/1805b32...` or bare SHA -> `Commit 1805b32`
 * - `wiki://node/D003-...` -> resolved human document title
 * - `dsh://session/abc123...` -> `Session abc123`
 * - `file://packages/...` or `path:packages/...` -> clean workspace-relative path
 */
export function formatProvenanceChipLabel(
  ref: ProvenanceRef,
  catalogIndex: NodeTitleIndex | undefined,
  t: InboxTranslateFn,
): string {
  const rawUri = ref.uri.trim();

  const wikiId = wikiNodeIdFromProvenanceUri(rawUri);
  if (wikiId !== null) {
    return stripInlineMarkdownSyntax(resolveNodeTitle(wikiId, catalogIndex));
  }

  if (/^(?:linear|github|jira|wizwork):\/\//iu.test(rawUri)) {
    return formatExternalWorkRef(rawUri);
  }

  const linearHttps = LINEAR_HTTPS_PATTERN.exec(rawUri);
  if (linearHttps?.[1]) {
    return `Linear ${linearHttps[1].toUpperCase()}`;
  }

  const commitMatch = GIT_COMMIT_URI_PATTERN.exec(rawUri);
  if (commitMatch?.[1]) {
    return t("provenanceCommitChip", { sha: commitMatch[1].slice(0, 7).toLowerCase() });
  }
  if (ref.kind === "git-commit") {
    const tailSha = /([0-9a-fA-F]{7,40})$/u.exec(rawUri);
    if (tailSha?.[1]) {
      return t("provenanceCommitChip", { sha: tailSha[1].slice(0, 7).toLowerCase() });
    }
  }

  const sessionMatch = DSH_SESSION_URI_PATTERN.exec(rawUri);
  if (sessionMatch?.[1]) {
    return t("provenanceSessionChip", { id: sessionMatch[1].slice(0, 8) });
  }

  if (ref.kind === "file-path") {
    const relMatch = REPO_RELATIVE_FILE_REF_PATTERN.exec(rawUri);
    if (relMatch?.[1] && !relMatch[1].includes("..")) {
      return relMatch[1];
    }
  }

  if (ref.kind === "escalation-comment") {
    return t("provenanceEscalationChip");
  }

  if (/^https?:\/\//iu.test(rawUri)) {
    try {
      const parsed = new URL(rawUri);
      const compactPath = parsed.pathname === "/" ? "" : parsed.pathname;
      const combined = `${parsed.hostname}${compactPath}`;
      return combined.length > 38 ? `${combined.slice(0, 35)}…` : combined;
    } catch {
      return rawUri;
    }
  }

  return rawUri;
}

// ============================================================================
// In-Place Hunk Source Attribution (`WOS-28`)
// ============================================================================

/**
 * Plain-English header label for an inline diff hunk (`D005` §3).
 *
 * *Proposed overnight · Daily Harvester* — an automated overnight metabolism run staged it.
 * *Proposed · Weekly Gardener*     — a scheduled pass staged it during the working day.
 * *Session draft*                  — an agent or human drafted it inside a live session.
 * *Manual draft · <source>*        — a human hand-authored it.
 */
export function formatInlineProposalSourceLabel(
  producerId: string,
  modelTier: ProposalProducerTier,
  t: InboxTranslateFn,
): string {
  const normalized = producerId.trim().toLowerCase();
  const readableSource = formatHumanProducerSource(producerId, modelTier, t);

  if (normalized === "daily-harvester" || normalized.startsWith("daily-harvester:")) {
    return t("inlineSourceOvernight", { source: readableSource });
  }
  if (normalized === "weekly-gardener" || normalized.startsWith("weekly-gardener:")) {
    return t("inlineSourceProposed", { source: readableSource });
  }
  if (
    modelTier === "human" ||
    normalized === "cli" ||
    normalized === "manual" ||
    normalized === "human" ||
    normalized === "wikiweb-atlas" ||
    normalized === "wikiweb-human"
  ) {
    if (readableSource === t("sourceManualDraft")) {
      return readableSource;
    }
    return t("inlineSourceManualDraft", { source: readableSource });
  }
  if (
    normalized === "dsh-session" ||
    normalized.startsWith("dsh-session-") ||
    normalized.startsWith("dsh-session:") ||
    normalized.startsWith("dsh-session/") ||
    normalized === "wikiwiz_capture" ||
    normalized.startsWith("session:") ||
    normalized.startsWith("session/") ||
    normalized.startsWith("session-") ||
    normalized.startsWith("agent:") ||
    normalized.startsWith("agent/") ||
    normalized.startsWith("wos-")
  ) {
    return t("inlineSourceSessionDraft");
  }
  return t("inlineSourceProposed", { source: readableSource });
}

// ============================================================================
// D020 Semantic Reason Pills & D019 Approval Category Labels
// ============================================================================

export type ProposalReasonPillTone = "info" | "warn" | "danger";

const REASON_PILL_TONES: Readonly<Record<ProposalReasonPill, ProposalReasonPillTone>> = {
  "new-decision": "info",
  "rule-update": "info",
  "spec-update": "info",
  "plan-update": "info",
  "new-guardrail": "info",
  supersedes: "info",
  "large-rewrite": "warn",
  "needs-quick-ok": "warn",
  conflict: "warn",
  "team-conflict": "warn",
  deletion: "danger",
};

const REASON_PILL_KEYS: Readonly<Record<ProposalReasonPill, InboxMessageKey>> = {
  "new-decision": "pillNewDecision",
  "rule-update": "pillRuleUpdate",
  "spec-update": "pillSpecUpdate",
  "plan-update": "pillPlanUpdate",
  "new-guardrail": "pillNewGuardrail",
  supersedes: "pillSupersedes",
  "large-rewrite": "pillLargeRewrite",
  "needs-quick-ok": "pillNeedsQuickOk",
  conflict: "pillConflict",
  "team-conflict": "pillTeamConflict",
  deletion: "pillDeletion",
};

export function proposalReasonPillTone(pill: ProposalReasonPill): ProposalReasonPillTone {
  return REASON_PILL_TONES[pill] ?? "info";
}

export function formatReasonPillLabel(pill: ProposalReasonPill, t: InboxTranslateFn): string {
  const key = REASON_PILL_KEYS[pill] ?? "pillRuleUpdate";
  return t(key);
}

const APPROVAL_CATEGORY_KEYS: Readonly<Record<ApprovalCategory, InboxMessageKey>> = {
  housekeeping: "recentCategoryHousekeeping",
  "factual-operational": "recentCategoryFactualOperational",
  "verified-runtime-traps": "recentCategoryVerifiedRuntimeTraps",
  "user-directed-chat": "recentCategoryUserDirectedChat",
  "core-governance": "recentCategoryCoreGovernance",
};

export function formatApprovalCategoryLabel(
  category: ApprovalCategory,
  t: InboxTranslateFn,
): string {
  return t(APPROVAL_CATEGORY_KEYS[category]);
}

export function localizeBriefOriginLabel(
  originLabel: string,
  t: InboxTranslateFn,
  locale = "en",
): string {
  if (!isChineseLocale(locale)) {
    return originLabel;
  }
  const [rawBase, ...rest] = originLabel.split(" · ");
  const base = (rawBase ?? "").trim();
  let translatedBase = base;
  if (base === "From chat") {
    translatedBase = t("recentOriginFromChat");
  } else if (base === "Sweeper") {
    translatedBase = t("sourceSweeper");
  } else if (base === "Shared backup") {
    translatedBase = t("recentOriginSyncStash");
  } else if (base === "Your edit") {
    translatedBase = t("recentOriginYourEdit");
  }
  return rest.length > 0 ? `${translatedBase} · ${rest.join(" · ")}` : translatedBase;
}
