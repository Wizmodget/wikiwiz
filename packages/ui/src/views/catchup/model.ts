/**
 * Pure Deterministic View-Model & Dark-Cockpit Helpers for `WikiWizSpine` and `CatchUpView`
 * (`WOS-26`, `D005`, `spec-human-ui-and-reading-ergonomics`).
 *
 * Enforces:
 * - Dark-Cockpit spine suppression: settled `active-truth` / `ratified-decision` + `shipped` (or unset)
 *   rows carry zero badges and zero status text; fresh pending proposals show a 6px accent dot; only
 *   non-baseline items (*In progress*, *Planned*, *Draft*, *Needs review*) carry subtle status text.
 * - Fresh-only attention math (`D007`, `WOS-48`): `Catch up` badges, unread counts, and spine dots
 *   count only human-reviewable proposals, never `stale-base` Harvester drafts or raw context misses.
 * - `Mark all read` watermark math (`Caught up ✓`).
 * - Strict Arc copy hygiene: sentence case everywhere and zero em dashes in UI chrome.
 */

import { HOME_NODE_ID } from "../../contracts.js";
import type {
  AiSettingsUpdateParams,
  MetabolismRunNowParams,
  MetabolismRunNowResult,
  MetabolismRunRecord,
  NodeCatalogItem,
  NodeOriginKind,
  NodeType,
  PendingProposalSummary,
  ProposalOperation,
  ProposalReviewParams,
  ProposalReviewResult,
  ProposalReviewTelemetryEvent,
  ScopeSelector,
  SweeperScheduleState,
  TelemetryCatchUpParams,
  TelemetryCatchUpResult,
  WikiWizAiSettings,
  WorkspaceSummary,
} from "../../contracts.js";
import type {
  NodeTitleIndex,
  WikiWizRpcCallOptions,
  WikiWizRpcClient,
} from "../../contracts.js";
import {
  clampSpineWidthPx,
  formatScopedSpineTopicKey,
  SWEEPER_ROUTINE_LABEL_EN,
  SWEEPER_ROUTINE_LABEL_ZH,
  SWEEPER_UNSCHEDULED_LABEL_EN,
  SWEEPER_UNSCHEDULED_LABEL_ZH,
  WIKIWIZ_SPINE_WIDTH_BOUNDS,
} from "../../contracts.js";
import {
  cleanDisplayTitle,
  describeDarkCockpitSpineStatus,
  extractHumanThesis,
  formatNodeTypeLabel,
  groupChapterItemsByTopic,
  isSettledDarkCockpitBaseline,
  partitionChapterItemsByTopic,
  resolveNodeTitle,
  resolveSpineNavTitle,
  spineChapterForNode,
  WIKIWIZ_SPINE_CHAPTERS,
  type TopicGroupableItem,
  type WikiWizSpineChapterId,
} from "../../design-system/index.js";

// ============================================================================
// Typed RPC Dispatch Helpers (compatible with `call` and optional mock shorthands)
// ============================================================================

export function callTelemetryCatchUp(
  rpc: WikiWizRpcClient,
  params: TelemetryCatchUpParams = {},
  options?: WikiWizRpcCallOptions,
): Promise<TelemetryCatchUpResult> {
  if (typeof rpc.catchUp === "function") {
    return rpc.catchUp(params, options);
  }
  return rpc.call("telemetry.catchUp", params, options);
}

export function callMetabolismRunNow(
  rpc: WikiWizRpcClient,
  params: MetabolismRunNowParams = {},
  options?: WikiWizRpcCallOptions,
): Promise<MetabolismRunNowResult> {
  if (typeof rpc.runHarvesterNow === "function") {
    return rpc.runHarvesterNow(params, options);
  }
  return rpc.call("metabolism.runNow", params, options);
}

/**
 * Sprint 7 (`D010`, `WOS-65`): reads the transparent background AI settings that back the spine
 * footer popover. Prefers the typed client shorthand and falls back to the raw wire method.
 */
export function callAiSettingsGet(
  rpc: WikiWizRpcClient,
  params: { readonly workspacePath?: string } = {},
  options?: WikiWizRpcCallOptions,
): Promise<WikiWizAiSettings> {
  if (typeof rpc.getAiSettings === "function") {
    return rpc.getAiSettings(params, options);
  }
  return rpc.call("ai.settings.get", params, options);
}

/**
 * Sprint 7 (`D010`, `WOS-65`): persists a 1-click auto-capture toggle or background model pick.
 * Errors loudly rather than faking a local-only write, so the footer never claims a saving that
 * did not happen.
 */
export function callAiSettingsUpdate(
  rpc: WikiWizRpcClient,
  params: AiSettingsUpdateParams,
  options?: WikiWizRpcCallOptions,
): Promise<WikiWizAiSettings> {
  if (typeof rpc.updateAiSettings === "function") {
    return rpc.updateAiSettings(params, options);
  }
  return rpc.call("ai.settings.update", params, options);
}

/** Reviewer identity recorded when dismissing a proposal directly from an `Inbox` card. */
export const INBOX_QUICK_DISMISS_REVIEWER = "human:wikiweb-inbox" as const;

/** Concise telemetry note recorded on 1-click `Inbox` dismissals (`proposals.review`). */
export const INBOX_QUICK_DISMISS_REASON = "Dismissed from Inbox." as const;

/**
 * Dismisses a pending proposal directly from an `Inbox` row via `proposals.review` (`reject`),
 * transitioning the staged proposal out of `pending` without mutating canonical `wiki/` files.
 */
export function callDismissProposalFromInbox(
  rpc: WikiWizRpcClient,
  params: {
    readonly proposalId: string;
    readonly workspacePath?: string;
    readonly reason?: string;
  },
  options?: WikiWizRpcCallOptions,
): Promise<ProposalReviewResult> {
  const reviewParams: ProposalReviewParams = {
    ...(params.workspacePath !== undefined ? { workspacePath: params.workspacePath } : {}),
    review: {
      proposalId: params.proposalId,
      decision: "reject",
      reviewer: INBOX_QUICK_DISMISS_REVIEWER,
      reason:
        typeof params.reason === "string" && params.reason.trim().length > 0
          ? params.reason.trim()
          : INBOX_QUICK_DISMISS_REASON,
    },
  };
  if (typeof rpc.reviewProposal === "function") {
    return rpc.reviewProposal(reviewParams, options);
  }
  return rpc.call("proposals.review", reviewParams, options);
}

// ============================================================================
// Arc Copy Hygiene & Human Formatting (Zero Em Dashes, Sentence Case)
// ============================================================================

const EM_DASH_CODEPOINT_RE = /\s*\u2014\s*/gu;

/**
 * Normalizes any stray em dashes (`\u2014`) into middle dots (`·`) and collapses extra whitespace
 * so UI chrome, tooltips, rationales, and status lines stay 100% em-dash-free (`D005`).
 */
export function sanitizeChromeText(raw: string | undefined | null): string {
  if (!raw) {
    return "";
  }
  return raw
    .replace(EM_DASH_CODEPOINT_RE, " · ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/^\/\/+\s*/u, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export function pluralizeWord(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return count === 1 ? singular : plural;
}

export function formatShortTimestamp(iso: string | undefined | null): string {
  if (!iso) {
    return "";
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }
  const months = [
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
  ];
  const month = months[parsed.getUTCMonth()] ?? "Jan";
  const day = parsed.getUTCDate();
  return `${month} ${day}`;
}

function formatNodeTypePhraseLower(type: NodeType): string {
  const label = formatNodeTypeLabel(type);
  return label.toLowerCase();
}

const ZH_NODE_TYPE_PHRASES: Readonly<Record<NodeType, string>> = {
  vision: "愿景",
  principle: "原则",
  persona: "用户画像",
  problem: "问题",
  evidence: "证据",
  "strategic-bet": "战略押注",
  metric: "指标",
  decision: "决策",
  "non-goal": "阶段非目标",
  architecture: "架构",
  spec: "规范",
  playbook: "手册",
  glossary: "术语表",
  landmine: "暗礁护栏",
  "killed-approach": "已弃方案",
  "env-fact": "环境事实",
  note: "工作笔记",
  "work-ref": "工作引用",
};

export function describeProposalOperation(
  operation: ProposalOperation,
  candidateType: NodeType,
  supersedesNodeId?: string | null,
  catalogIndex?: NodeTitleIndex,
  isZh = false,
): string {
  if (isZh) {
    const zhType = ZH_NODE_TYPE_PHRASES[candidateType] ?? candidateType;
    switch (operation) {
      case "create-node":
        return `新增${zhType}`;
      case "patch-node":
        return `更新${zhType}`;
      case "supersede-node":
        return supersedesNodeId
          ? `取代 ${sanitizeChromeText(resolveNodeTitle(supersedesNodeId, catalogIndex))}`
          : `取代早期${zhType}`;
      case "flag-needs-review":
        return "标记待审";
      case "archive-node":
        return `归档${zhType}`;
    }
  }
  switch (operation) {
    case "create-node":
      return `New ${formatNodeTypePhraseLower(candidateType)}`;
    case "patch-node":
      return `Update ${formatNodeTypePhraseLower(candidateType)}`;
    case "supersede-node":
      return supersedesNodeId
        ? `Replaces ${sanitizeChromeText(resolveNodeTitle(supersedesNodeId, catalogIndex))}`
        : `Replaces earlier ${formatNodeTypePhraseLower(candidateType)}`;
    case "flag-needs-review":
      return "Flagged for review";
    case "archive-node":
      return `Archive ${formatNodeTypePhraseLower(candidateType)}`;
  }
}

export function describeProducerSource(
  producerId: string | undefined | null,
  isZh = false,
): string {
  const normalized = typeof producerId === "string" ? producerId.trim().toLowerCase() : "";
  if (
    normalized.includes("sweeper") ||
    normalized === "daily-harvester" ||
    normalized.includes("harvester")
  ) {
    return isZh ? SWEEPER_ROUTINE_LABEL_ZH : SWEEPER_ROUTINE_LABEL_EN;
  }
  if (normalized === "weekly-gardener" || normalized.includes("gardener")) {
    return isZh ? "每周巡检" : "Weekly check";
  }
  if (normalized === "human" || normalized === "atlas-editor") {
    return isZh ? "由你撰写" : "Written by you";
  }
  if (normalized.startsWith("dsh-session") || normalized.includes("session") || normalized === "wikiwiz_capture") {
    return isZh ? "来自对话会话" : "From an agent session";
  }
  if (normalized === "cli") {
    return isZh ? "来自命令行" : "From the command line";
  }
  return isZh ? "变更草稿" : "Draft change";
}

export function resolveProposalDisplayTitle(
  proposal: PendingProposalSummary,
  catalogIndex?: NodeTitleIndex,
): string {
  if (proposal.targetNodeExists && catalogIndex?.has(proposal.targetNodeId)) {
    return sanitizeChromeText(resolveNodeTitle(proposal.targetNodeId, catalogIndex));
  }
  if (typeof proposal.targetTitle === "string" && proposal.targetTitle.trim().length > 0) {
    const { codeTag, headline } = cleanDisplayTitle(proposal.targetTitle);
    return sanitizeChromeText(codeTag ? `${codeTag}: ${headline}` : headline);
  }
  const fallbackNodeId = typeof proposal.targetNodeId === "string" ? proposal.targetNodeId : "";
  return sanitizeChromeText(resolveNodeTitle(fallbackNodeId, catalogIndex));
}

export function describeCertificationDecision(
  event: Pick<ProposalReviewTelemetryEvent, "decision" | "operation" | "candidateNodeType">,
  isZh = false,
): string {
  if (isZh) {
    const prefix = event.decision === "edit-and-ratify" ? "已编辑并批准" : "已批准";
    const zhType = ZH_NODE_TYPE_PHRASES[event.candidateNodeType] ?? event.candidateNodeType;
    return `${prefix} · ${zhType}`;
  }
  const prefix =
    event.decision === "edit-and-ratify" ? "Edited and approved" : "Approved";
  return `${prefix} · ${formatNodeTypeLabel(event.candidateNodeType).toLowerCase()}`;
}

// ============================================================================
// Fresh-Only Human-Reviewable Proposals (`D007`, `WOS-48`)
// ============================================================================

/**
 * `D007`: a proposal is actionable by a human only while its staged base still matches
 * `refs/heads/main`. Harvester drafts auto-retired as `stale-base` must never drive the
 * `Catch up` badge, unread row dots, or spine accent dots.
 */
export function isActionableProposal(
  proposal: Pick<PendingProposalSummary, "baseFreshness">,
): boolean {
  return proposal.baseFreshness !== "stale-base";
}

/** Count of pending proposals that genuinely await a human decision. */
export function countActionableProposals(
  catchUpData: TelemetryCatchUpResult | null | undefined,
): number {
  if (!catchUpData) {
    return 0;
  }
  return catchUpData.pendingProposals.filter(isActionableProposal).length;
}

// ============================================================================
// Dark-Cockpit Spine Chapter Bucketing & Proposal Accent Dots
// ============================================================================

export interface SpineDocumentRowModel {
  readonly nodeId: string;
  readonly displayTitle: string;
  /**
   * Concise `resolveSpineNavTitle(item)` label (`WOS-33` / `WOS-37`), always populated so the
   * foldered spine never re-derives a different label between renders.
   */
  readonly navTitle: string;
  /** Frontmatter `topic` used by `groupChapterItemsByTopic` for nested folder labels. */
  readonly topic?: string;
  /** Canonical scopes, used as a folder-label fallback when `topic` is unset. */
  readonly scopes: readonly ScopeSelector[];
  /** Vault-relative path, used as the `wiki/<layer>/<topic>/` folder-label fallback. */
  readonly relativePath: string;
  readonly settledBaseline: boolean;
  /** Non-null ONLY for non-baseline documents (*In progress*, *Planned*, *Draft*, *Needs review*, etc.). */
  readonly subtleStatusText: string | null;
  /** `true` when `>= 1` pending staged proposal targets this `nodeId` (renders 6px accent dot). */
  readonly hasPendingProposal: boolean;
  /**
   * `D012` (`WOS-82`): non-local provenance so a dense spine row can disambiguate an inherited or
   * peer document with one quiet word instead of a full pill. Absent for local documents.
   */
  readonly originKind?: NodeOriginKind;
  /** Human-readable upstream workspace name for the quiet provenance indicator (`D012`). */
  readonly originWorkspaceName?: string;
}

export interface SpineChapterGroupModel {
  readonly id: WikiWizSpineChapterId;
  readonly title: string;
  readonly subtitle: string;
  readonly items: readonly SpineDocumentRowModel[];
}

/** One collapsible nested topic folder inside a spine chapter (`WOS-37`). */
export interface SpineTopicFolderModel {
  /** Deterministic `"topic:<slug>"` key persisted through `expandedTopicIds` (`D009` / `WOS-60`). */
  readonly topicId: string;
  /** Sentence-case folder heading (e.g. `"Core engine"`). */
  readonly label: string;
  readonly items: readonly SpineDocumentRowModel[];
}

/** Partitioned topic layout for one spine chapter (`WOS-193` Theme 11). */
export interface SpineChapterTopicLayout {
  readonly folders: readonly SpineTopicFolderModel[];
  /** Singleton rows folded out of 1-document topics to render directly under the chapter. */
  readonly unfolderedItems: readonly SpineDocumentRowModel[];
}

function buildRowTopicAdapters(rows: readonly SpineDocumentRowModel[]): {
  readonly rowByNodeId: ReadonlyMap<string, SpineDocumentRowModel>;
  readonly adapters: readonly TopicGroupableItem[];
} {
  const rowByNodeId = new Map<string, SpineDocumentRowModel>();
  const adapters: TopicGroupableItem[] = rows.map((row) => {
    rowByNodeId.set(row.nodeId, row);
    return {
      id: row.nodeId,
      title: row.displayTitle,
      navTitle: row.navTitle,
      ...(row.topic !== undefined ? { topic: row.topic } : {}),
      scopes: row.scopes,
      relativePath: row.relativePath,
    };
  });
  return { rowByNodeId, adapters };
}

/**
 * Partitions a chapter's rows into collapsible topic folders plus unfoldered direct chapter rows
 * (`WOS-193` Theme 11, `WOS-199`). Any chapter with zero multi-doc topic folders (`count >= 2`)
 * flattens every row directly onto `unfolderedItems` with `folders: []` so zero 1-item folders
 * are ever rendered.
 */
export function partitionSpineRowsByTopic(
  rows: readonly SpineDocumentRowModel[],
): SpineChapterTopicLayout {
  if (rows.length === 0) {
    return { folders: [], unfolderedItems: [] };
  }
  const { rowByNodeId, adapters } = buildRowTopicAdapters(rows);
  const partition = partitionChapterItemsByTopic(adapters);
  const mappedFolders: SpineTopicFolderModel[] = partition.folders.map((group) => ({
    topicId: group.topicId,
    label: group.label,
    items: group.items
      .map((item) => rowByNodeId.get(item.id))
      .filter((row): row is SpineDocumentRowModel => row !== undefined),
  }));
  const mappedUnfoldered: SpineDocumentRowModel[] = partition.unfolderedItems
    .map((item) => rowByNodeId.get(item.id))
    .filter((row): row is SpineDocumentRowModel => row !== undefined);
  const multiDocFolders = mappedFolders.filter((folder) => folder.items.length >= 2);
  if (multiDocFolders.length === 0) {
    return {
      folders: [],
      unfolderedItems: [
        ...mappedFolders.flatMap((folder) => folder.items),
        ...mappedUnfoldered,
      ],
    };
  }
  const singletonItems = mappedFolders
    .filter((folder) => folder.items.length < 2)
    .flatMap((folder) => folder.items);
  return {
    folders: multiDocFolders,
    unfolderedItems: [...singletonItems, ...mappedUnfoldered],
  };
}

/**
 * Groups a chapter's rows into nested topic folders via `groupChapterItemsByTopic` (`WOS-33`),
 * folding isolated 1-document topics (`WOS-193` Theme 11, `WOS-199`) while preserving
 * deterministic ordering.
 */
export function groupSpineRowsByTopic(
  rows: readonly SpineDocumentRowModel[],
): readonly SpineTopicFolderModel[] {
  if (rows.length === 0) {
    return [];
  }
  const { rowByNodeId, adapters } = buildRowTopicAdapters(rows);
  const groups = groupChapterItemsByTopic(adapters, { foldSingletons: true });
  const mapped: SpineTopicFolderModel[] = groups.map((group) => ({
    topicId: group.topicId,
    label: group.label,
    items: group.items
      .map((item) => rowByNodeId.get(item.id))
      .filter((row): row is SpineDocumentRowModel => row !== undefined),
  }));
  const multiDocFolders = mapped.filter((folder) => folder.items.length >= 2);
  const singletonItems = mapped
    .filter((folder) => folder.items.length < 2)
    .flatMap((folder) => folder.items);
  if (singletonItems.length === 0) {
    return multiDocFolders;
  }
  const existingGeneral = multiDocFolders.find((folder) => folder.topicId === "topic:general");
  if (existingGeneral) {
    return multiDocFolders.map((folder) =>
      folder.topicId === "topic:general"
        ? { ...folder, items: [...folder.items, ...singletonItems] }
        : folder,
    );
  }
  return [
    ...multiDocFolders,
    { topicId: "topic:general", label: "General", items: singletonItems },
  ];
}

/**
 * Drag-resize math for the spine's `4px` right-edge handle (`WOS-37`): the pointer delta is
 * clamped to the locked `[220, 420]` px band from `WIKIWIZ_SPINE_WIDTH_BOUNDS`.
 */
export function resolveSpineDragWidthPx(
  startWidthPx: number,
  startClientX: number,
  nextClientX: number,
): number {
  const delta = nextClientX - startClientX;
  return clampSpineWidthPx(startWidthPx + delta);
}

/** Keyboard nudging for the focusable resize handle, clamped to the same `[220, 420]` band. */
export function resolveSpineNudgeWidthPx(
  currentWidthPx: number,
  deltaPx: number,
): number {
  return clampSpineWidthPx(currentWidthPx + deltaPx);
}

/** Default spine width restored on handle double-click (`268px`, `WOS-37`). */
export const SPINE_DEFAULT_WIDTH_PX = WIKIWIZ_SPINE_WIDTH_BOUNDS.default;

export function buildPendingTargetNodeSet(
  catchUpData: TelemetryCatchUpResult | null | undefined,
): ReadonlySet<string> {
  const set = new Set<string>();
  if (!catchUpData) {
    return set;
  }
  for (const proposal of catchUpData.pendingProposals) {
    if (
      !isActionableProposal(proposal) ||
      typeof proposal.targetNodeId !== "string" ||
      proposal.targetNodeId.trim().length === 0
    ) {
      continue;
    }
    set.add(proposal.targetNodeId);
  }
  // Coarse host ids are only a fallback when the detailed proposal rows are unavailable;
  // otherwise `stale-base` drafts would still light spine dots (`D007`, `WOS-48`).
  if (catchUpData.pendingProposals.length === 0) {
    for (const id of catchUpData.pendingTargetNodeIds) {
      if (typeof id === "string" && id.trim().length > 0) {
        set.add(id);
      }
    }
  }
  return set;
}

/**
 * `D021` §2 (`sidebar_excludes_foreign_vault_docs: true`): returns `true` only for documents
 * owned locally by the active project, excluding inherited or peer-project documents.
 */
export function isLocalSpineCatalogItem(
  item: Pick<NodeCatalogItem, "isLocal" | "inherited" | "originKind">,
): boolean {
  if (item.isLocal === false || item.inherited === true) {
    return false;
  }
  if (item.originKind !== undefined && item.originKind !== "local") {
    return false;
  }
  return true;
}

/**
 * Buckets the local catalog into the sentence-case spine chapters (`WOS-26` / `WOS-37` / `D021`).
 *
 * `D009` / `WOS-60`: the canonical front-door story doc (`id: home`, `wiki/home.md`) is excluded so
 * it never appears twice in the sidebar now that the `Home` stage renders it directly.
 * `D021`: foreign-project documents are excluded so every sidebar stays 100% local.
 */
export function groupCatalogIntoSpineChapters(
  catalogItems: readonly NodeCatalogItem[],
  pendingTargetNodeIds: ReadonlySet<string>,
  activeDocNodeId?: string | null,
): readonly SpineChapterGroupModel[] {
  const buckets = new Map<WikiWizSpineChapterId, SpineDocumentRowModel[]>();
  for (const chapter of WIKIWIZ_SPINE_CHAPTERS) {
    buckets.set(chapter.id, []);
  }

  for (const item of catalogItems) {
    if (!isLocalSpineCatalogItem(item)) {
      continue;
    }
    if (item.id === HOME_NODE_ID) {
      continue;
    }
    if (item.status === "archived" && item.id !== activeDocNodeId) {
      continue;
    }
    const chapterId: WikiWizSpineChapterId = spineChapterForNode(item);
    const list = buckets.get(chapterId);
    if (!list) {
      continue;
    }
    const { codeTag, headline } = cleanDisplayTitle(item.title);
    const displayTitle = sanitizeChromeText(
      codeTag ? `${codeTag}: ${headline}` : headline,
    );
    const settledBaseline = isSettledDarkCockpitBaseline(item);
    const subtleStatusText = settledBaseline
      ? null
      : describeDarkCockpitSpineStatus(item);

    list.push({
      nodeId: item.id,
      displayTitle,
      navTitle: resolveSpineNavTitle(item),
      ...(item.topic !== undefined ? { topic: item.topic } : {}),
      scopes: item.scopes,
      relativePath: item.relativePath,
      settledBaseline,
      subtleStatusText,
      hasPendingProposal: pendingTargetNodeIds.has(item.id),
      ...(item.originKind !== undefined ? { originKind: item.originKind } : {}),
      ...(item.originWorkspaceName !== undefined
        ? { originWorkspaceName: item.originWorkspaceName }
        : {}),
    });
  }

  const groups: SpineChapterGroupModel[] = [];
  for (const chapter of WIKIWIZ_SPINE_CHAPTERS) {
    const items = buckets.get(chapter.id) ?? [];
    if (chapter.hideWhenEmpty && items.length === 0) {
      continue;
    }
    groups.push({
      id: chapter.id,
      title: chapter.title,
      subtitle: chapter.subtitle,
      items,
    });
  }
  return groups;
}

// ============================================================================
// Unread Watermark & `Mark all read` (`Caught up ✓`) Calculations
// ============================================================================

function toComparableEpochMs(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

export function isTimestampUnread(
  itemIso: string,
  readAtIso: string | null | undefined,
): boolean {
  if (!readAtIso) {
    return true;
  }
  const itemMs = toComparableEpochMs(itemIso);
  const readMs = toComparableEpochMs(readAtIso);
  if (itemMs !== null && readMs !== null) {
    return itemMs > readMs;
  }
  return itemIso > readAtIso;
}

export function computeCatchUpWatermarkIso(
  catchUpData: TelemetryCatchUpResult | null | undefined,
  nowIso: string = new Date().toISOString(),
): string {
  let maxIso = nowIso;
  let maxMs = toComparableEpochMs(nowIso) ?? 0;

  const consider = (candidate: string | undefined): void => {
    if (!candidate) {
      return;
    }
    const candidateMs = toComparableEpochMs(candidate);
    if (candidateMs !== null) {
      if (candidateMs >= maxMs) {
        maxMs = candidateMs;
        maxIso = new Date(candidateMs).toISOString();
      }
    } else if (candidate > maxIso) {
      maxIso = candidate;
    }
  };

  if (catchUpData) {
    for (const proposal of catchUpData.pendingProposals) {
      if (!isActionableProposal(proposal)) {
        continue;
      }
      consider(proposal.updatedAt);
      consider(proposal.createdAt);
    }
  }

  return maxIso;
}

/**
 * Unread human-reviewable proposals (`D007`, `WOS-48`). Raw context misses and `stale-base`
 * Harvester drafts are internal engine chores, so they never inflate the `Catch up` badge.
 */
export function countUnreadCatchUpItems(
  catchUpData: TelemetryCatchUpResult | null | undefined,
  readAtIso: string | null | undefined,
): number {
  if (!catchUpData) {
    return 0;
  }
  const actionable = catchUpData.pendingProposals.filter(isActionableProposal);
  if (!readAtIso) {
    return actionable.length;
  }
  return actionable.filter((proposal) =>
    isTimestampUnread(proposal.updatedAt, readAtIso),
  ).length;
}

export function computeSpineAttentionCount(options: {
  readonly unreadAttentionCount?: number;
  readonly catchUpData?: TelemetryCatchUpResult | null;
  readonly workspaceSummary?: WorkspaceSummary | null;
}): number {
  if (options.unreadAttentionCount !== undefined) {
    return Math.max(0, options.unreadAttentionCount);
  }
  if (options.catchUpData !== undefined) {
    if (options.catchUpData === null) {
      return 0;
    }
    return Math.max(0, countActionableProposals(options.catchUpData));
  }
  // Coarse fallback when no `telemetry.catchUp` payload is available (`WOS-48`): context
  // misses stay internal, so only pending proposals can raise the badge.
  return Math.max(0, options.workspaceSummary?.pendingProposalCount ?? 0);
}

// ============================================================================
// Baseline Certified Catalog Fallback (when gitignored telemetry.sqlite is fresh)
// ============================================================================

export interface CertifiedCatalogFallbackRow {
  readonly nodeId: string;
  readonly displayTitle: string;
  readonly thesis: string;
  readonly typeLabel: string;
  readonly statusLabel: string;
}

export function buildCertifiedCatalogFallbackRows(
  catalogItems: readonly NodeCatalogItem[],
  maxRows = 6,
): readonly CertifiedCatalogFallbackRow[] {
  const eligible = catalogItems.filter(
    (item) => item.status === "ratified-decision" || item.status === "active-truth",
  );
  return eligible.slice(0, maxRows).map((item) => {
    const { codeTag, headline } = cleanDisplayTitle(item.title);
    const displayTitle = sanitizeChromeText(
      codeTag ? `${codeTag}: ${headline}` : headline,
    );
    const rawThesis = sanitizeChromeText(extractHumanThesis(item.l0Signature, item.title));
    const thesis =
      rawThesis.toLowerCase() === displayTitle.toLowerCase() ? "" : rawThesis;
    const statusLabel =
      item.status === "ratified-decision" ? "Approved" : "Settled";
    return {
      nodeId: item.id,
      displayTitle,
      thesis,
      typeLabel: formatNodeTypeLabel(item.type).toLowerCase(),
      statusLabel,
    };
  });
}

// ============================================================================
// 1-Line Harvester Routine Footer State Helpers (`metabolism.runNow`)
// ============================================================================

export type HarvesterRunUiState = "idle" | "running" | "completed" | "error";

export type HarvesterDotTone = "healthy" | "running" | "error" | "idle";

export function resolveHarvesterDotTone(
  uiState: HarvesterRunUiState,
  latestRun: MetabolismRunRecord | null | undefined,
): HarvesterDotTone {
  if (uiState === "running") {
    return "running";
  }
  if (uiState === "error") {
    return "error";
  }
  if (uiState === "completed") {
    return "healthy";
  }
  if (!latestRun) {
    return "idle";
  }
  if (latestRun.status === "failed") {
    return "error";
  }
  if (latestRun.status === "running") {
    return "running";
  }
  if (latestRun.status === "succeeded") {
    return "healthy";
  }
  return "idle";
}

export function countSweeperStagedDrafts(
  result: MetabolismRunNowResult | null | undefined,
): number {
  if (!result) {
    return 0;
  }
  if (result.dryRun) {
    return result.candidateProposals?.length ?? 0;
  }
  return Math.max(
    result.stagedProposals?.length ?? 0,
    result.run?.proposalsSubmitted ?? 0,
    result.corpusProposalsStaged ?? 0,
  );
}

export function formatHarvesterConfirmationLine(
  result: MetabolismRunNowResult,
  isZh = false,
): string {
  const explicit = sanitizeChromeText(result.statusLine);
  if (explicit.length > 0) {
    if (
      result.llmAvailable === false &&
      !/offline|deterministic|离线/iu.test(explicit)
    ) {
      return `${explicit} · ${isZh ? "离线模式" : "Offline"}`;
    }
    return explicit;
  }
  const sessions = result.run?.sessionsScanned ?? 0;
  const drafts = countSweeperStagedDrafts(result);
  const parts: string[] = [];
  if (isZh) {
    parts.push(result.dryRun ? `已预览 ${sessions} 次会话` : `已扫描 ${sessions} 次会话`);
    if ((result.promotedNoteCount ?? 0) > 0) {
      parts.push(`${result.promotedNoteCount} 篇已提升笔记`);
    }
    if ((result.contradictionCount ?? 0) > 0) {
      parts.push(`${result.contradictionCount} 项冲突`);
    }
    if ((result.staleSpecCount ?? 0) > 0) {
      parts.push(`${result.staleSpecCount} 篇待更新规范`);
    }
    parts.push(`${drafts} 份草稿`);
    if (result.llmAvailable === false) {
      parts.push("离线模式");
    }
    return parts.join(" · ");
  }
  const verb = result.dryRun ? "Previewed" : "Scanned";
  parts.push(`${verb} ${sessions} ${pluralizeWord(sessions, "session")}`);
  if ((result.promotedNoteCount ?? 0) > 0) {
    const promoted = result.promotedNoteCount ?? 0;
    parts.push(`${promoted} ${pluralizeWord(promoted, "promoted note")}`);
  }
  if ((result.contradictionCount ?? 0) > 0) {
    const contradictions = result.contradictionCount ?? 0;
    parts.push(`${contradictions} ${pluralizeWord(contradictions, "contradiction")}`);
  }
  if ((result.staleSpecCount ?? 0) > 0) {
    const stale = result.staleSpecCount ?? 0;
    parts.push(`${stale} ${pluralizeWord(stale, "stale doc")}`);
  }
  parts.push(`${drafts} ${pluralizeWord(drafts, "draft")}`);
  if (result.llmAvailable === false) {
    parts.push("Offline");
  }
  return parts.join(" · ");
}

// ============================================================================
// Sprint 7 Scoped Subcategory Expansion Keys (`D010`, `WOS-65`)
// ============================================================================

/**
 * Resolves the chapter-scoped subcategory keys that are currently open (`D010`).
 *
 * Sprint 6 persisted bare `topic:<slug>` ids, which made expanding *Core engine* under
 * *Decisions* also expand it under *Live systems* and *Guardrails*. Sprint 7 keys every folder by
 * `${chapterId}/${topicId}`. Legacy unscoped ids are still honored, but only for the first chapter
 * that owns that slug, so older persisted sessions keep working without resurrecting the bleed.
 */
export function resolveExpandedSpineTopicKeys(
  chapters: readonly SpineChapterGroupModel[],
  foldersByChapterId: ReadonlyMap<string, readonly SpineTopicFolderModel[]>,
  expandedTopicIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  const claimedLegacyTopicIds = new Set<string>();
  for (const chapter of chapters) {
    const folders = foldersByChapterId.get(chapter.id) ?? [];
    for (const folder of folders) {
      const scopedKey = formatScopedSpineTopicKey(chapter.id, folder.topicId);
      const legacyClaimed = claimedLegacyTopicIds.has(folder.topicId);
      if (expandedTopicIds.has(scopedKey)) {
        keys.add(scopedKey);
        claimedLegacyTopicIds.add(folder.topicId);
        continue;
      }
      if (!legacyClaimed && expandedTopicIds.has(folder.topicId)) {
        keys.add(scopedKey);
        claimedLegacyTopicIds.add(folder.topicId);
      }
    }
  }
  return keys;
}

// ============================================================================
// Sprint 7 Sweeper Footer & Background AI Popover (`D010`, `WOS-65`)
// ============================================================================

/** Routine name in the spine footer (`D010`): `"Sweeper"` / `"清扫器"`. */
export function resolveSweeperRoutineLabel(isZh: boolean): string {
  return isZh ? SWEEPER_ROUTINE_LABEL_ZH : SWEEPER_ROUTINE_LABEL_EN;
}

/**
 * Honest schedule line (`D010`): `"Manual"` unless a real DSH scheduled task is active, because
 * the retired `"6:00 am"` copy advertised a sweep that was never scheduled.
 */
export function resolveSweeperScheduleLabel(
  sweeperSchedule: SweeperScheduleState | null | undefined,
  isZh: boolean,
): string {
  if (sweeperSchedule?.scheduled === true) {
    const scheduled = sanitizeChromeText(sweeperSchedule.localScheduleLabel);
    if (scheduled.length > 0) {
      if (isZh && scheduled.toLowerCase() === "auto") {
        return "自动";
      }
      return scheduled;
    }
  }
  return isZh ? SWEEPER_UNSCHEDULED_LABEL_ZH : SWEEPER_UNSCHEDULED_LABEL_EN;
}

export interface SweeperFooterTextInput {
  readonly uiState: HarvesterRunUiState;
  readonly lastRunResult: MetabolismRunNowResult | null;
  readonly sweeperSchedule?: SweeperScheduleState | null;
  readonly rulesOnly?: boolean;
  readonly isZh: boolean;
}

/**
 * Concise post-Sweeper status text that fits in a `268px` spine alongside `Run` (`WOS-122`).
 * Full diagnostics stay in the `title` tooltip via `formatHarvesterConfirmationLine`.
 */
export function formatSweeperCompletedSummary(
  result: MetabolismRunNowResult,
  isZh = false,
): string {
  const drafts = countSweeperStagedDrafts(result);
  if (drafts > 0) {
    return isZh
      ? `新增 ${drafts} 份草稿`
      : `${drafts} new ${pluralizeWord(drafts, "draft")}`;
  }
  return isZh ? "已是最新" : "Up to date";
}

/** Single-line footer copy across idle, running shimmer, in-place confirmation, and error. */
export function resolveSweeperFooterText(input: SweeperFooterTextInput): string {
  const routine = resolveSweeperRoutineLabel(input.isZh);
  if (input.uiState === "running") {
    return input.isZh ? "清扫中..." : "Sweeping...";
  }
  if (input.uiState === "completed" && input.lastRunResult) {
    return formatSweeperCompletedSummary(input.lastRunResult, input.isZh);
  }
  if (input.uiState === "error") {
    return input.isZh ? "清扫失败" : "Sweep failed";
  }
  if (input.rulesOnly === true && input.sweeperSchedule?.scheduled !== true) {
    return input.isZh ? `${routine} · 仅规则模式` : `${routine} · Rules only`;
  }
  return `${routine} · ${resolveSweeperScheduleLabel(input.sweeperSchedule, input.isZh)}`;
}

/**
 * Resolves the footer status `title` tooltip so hover diagnostics keep the full Sweeper receipt
 * (`formatHarvesterConfirmationLine`) and describe Sweeper's full corpus-audit scope (`D023`).
 */
export function resolveSweeperFooterTooltip(
  input: SweeperFooterTextInput & { readonly error?: string | null },
): string {
  if (typeof input.error === "string" && input.error.length > 0) {
    return input.error;
  }
  if (input.uiState === "completed" && input.lastRunResult) {
    return sanitizeChromeText(
      formatHarvesterConfirmationLine(input.lastRunResult, input.isZh),
    );
  }
  const base = resolveSweeperFooterText(input);
  return input.isZh
    ? `${base} · 审阅近期对话并检查文档中的冲突、重复笔记与过期规范`
    : `${base} · Reviews recent chats and audits docs for contradictions, duplicates, and drift`;
}
