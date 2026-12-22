/**
 * Presentational Review Queue & Editorial Cards (`src/client/views/inbox/queue.tsx` — `WOS-7`, `WOS-23`, `WOS-151`).
 *
 * Implements `wiki/specs/spec-human-ui-and-reading-ergonomics.md`:
 * - Leads each queue card with a plain-English reason pill, calm origin attribution, and
 *   the target's human title resolved via `resolveNodeTitle` / `# Heading`.
 * - Groups overlapping pending drafts targeting the same document (`groupKey` / `targetNodeId`).
 */

import { useState, type JSX } from "react";
import type {
  InboxProposalItem,
  NodeTitleIndex,
  WikiWebNavigationActions,
} from "../../contracts.js";
import {
  groupInboxProposalItems,
  parseFrontmatter,
  resolveProposalBriefV2,
  type InboxProposalGroup,
} from "./diff.js";
import {
  formatEditorialActionLabel,
  formatProposalUndoneLabel,
  isProposalUndone,
  localizeBriefOriginLabel,
  proposalStatusClassName,
  proposalStatusMessageKey,
  resolveProposalHumanTitle,
} from "./labels.js";
import type { InboxTranslateFn } from "./messages.js";
import {
  buildKeepBothFallbackMarkdown,
  isDuplicateSummaryProse,
  ProposalBriefV2Block,
  ProposalComparison,
  ProposalReasonPillBadge,
} from "./readable.js";
import { RichMarkdownArticle } from "../../design-system/index.js";

/** Default page size requested from `proposals.list` (server clamps to its own ceiling). */
export const INBOX_LIST_LIMIT = 100;

export interface ProposalQueueCardProps {
  readonly item: InboxProposalItem;
  readonly active: boolean;
  readonly catalogIndex?: NodeTitleIndex;
  readonly locale: string;
  readonly t: InboxTranslateFn;
  readonly navigation?: WikiWebNavigationActions;
  readonly submitting?: boolean;
  /** When `true` (grouped sub-row), hides the repeated document title. */
  readonly grouped?: boolean;
  readonly onSelect: (proposalId: string) => void;
  readonly onApproveDirectly?: (item: InboxProposalItem) => void;
  readonly onQuickDismiss?: (item: InboxProposalItem) => void;
  readonly onKeepBoth?: (item: InboxProposalItem) => void;
  readonly onEditCombine?: (item: InboxProposalItem) => void;
  readonly onDraftCombined?: (item: InboxProposalItem) => void;
}

function openProposalInDoc(
  item: InboxProposalItem,
  navigation: WikiWebNavigationActions | undefined,
): void {
  if (!navigation) {
    return;
  }
  if (typeof navigation.openInlineReview === "function") {
    navigation.openInlineReview(item.proposal.targetNodeId, item.proposal.proposalId);
    return;
  }
  navigation.openAtlas(item.proposal.targetNodeId);
}

export function ProposalQueueCard({
  item,
  active,
  catalogIndex,
  locale,
  t,
  navigation,
  submitting = false,
  grouped = false,
  onSelect,
  onApproveDirectly,
  onQuickDismiss,
  onKeepBoth,
  onEditCombine,
  onDraftCombined,
}: ProposalQueueCardProps): JSX.Element {
  const [previewOpen, setPreviewOpen] = useState<boolean>(false);
  const [keepBothPreviewOpen, setKeepBothPreviewOpen] = useState<boolean>(false);
  const [readySectionsOpen, setReadySectionsOpen] = useState<boolean>(false);

  const { proposal } = item;
  const actionLabel = formatEditorialActionLabel(
    proposal.operation,
    proposal.candidateNodeType,
    t,
    locale,
  );
  const humanTitle = resolveProposalHumanTitle(item, catalogIndex);
  const briefV2 = resolveProposalBriefV2({
    item,
    title: humanTitle,
    ...(catalogIndex !== undefined ? { catalogIndex } : {}),
  });
  const originDisplay = localizeBriefOriginLabel(briefV2.originLabel, t, locale);
  const isPending = proposal.status === "pending";
  const isUndone = isProposalUndone(item);
  const rebaseStatus = (item as { readonly rebaseStatus?: string }).rebaseStatus;
  const isStale =
    item.baseFreshness === "stale-base" ||
    rebaseStatus === "conflict" ||
    rebaseStatus === "missing-ancestor";
  const isMissingAncestor = rebaseStatus === "missing-ancestor";
  const autoMergedSectionCount =
    (item as { readonly autoMergedSectionCount?: number }).autoMergedSectionCount ?? 0;
  const conflictSections =
    (item as { readonly conflictSections?: readonly unknown[] }).conflictSections ?? [];
  const rawKeepBoth = (item as { readonly keepBothMarkdown?: string | null }).keepBothMarkdown;
  const effectiveKeepBothMarkdown =
    typeof rawKeepBoth === "string" && rawKeepBoth.trim().length > 0
      ? rawKeepBoth
      : buildKeepBothFallbackMarkdown(
          item.currentTargetNode?.rawMarkdown ?? "",
          proposal.proposedMarkdown,
        );
  const isConflict =
    isStale || briefV2.reasonPill === "conflict" || briefV2.reasonPill === "team-conflict";
  const beforeBody = parseFrontmatter(item.currentTargetNode?.rawMarkdown ?? "").body;
  const proposedBody = parseFrontmatter(proposal.proposedMarkdown).body;
  const summaryDuplicatesBody = previewOpen && isDuplicateSummaryProse(briefV2.summary, proposedBody);

  const overlapMetaParts: string[] = [];
  if (conflictSections.length > 0) {
    overlapMetaParts.push(
      conflictSections.length === 1
        ? t("overlapConflictCountOne")
        : t("overlapConflictCountMany", { count: conflictSections.length }),
    );
  }
  if (autoMergedSectionCount > 0) {
    overlapMetaParts.push(
      autoMergedSectionCount === 1
        ? t("overlapReadyCountOne")
        : t("overlapReadyCountMany", { count: autoMergedSectionCount }),
    );
  }

  const approveLabel =
    briefV2.reasonPill === "deletion"
      ? t("retireDocAction")
      : briefV2.reasonPill === "team-conflict"
        ? t("teamConflictUseTheirs")
        : proposal.operation === "create-node" && item.currentTargetNode === null
          ? t("inlineCertifyNewAction")
          : t("actionDirectApprove");

  const dismissLabel = isStale
    ? t("staleProposalDismissAction")
    : briefV2.reasonPill === "deletion"
      ? t("retireKeepActiveAction")
      : briefV2.reasonPill === "team-conflict"
        ? t("teamConflictKeepMine")
        : briefV2.reasonPill === "conflict"
          ? t("conflictKeepAsIs")
          : t("actionReject");

  const cardInner = (
    <div
      className={grouped ? "ww-inbox-group-row" : "ww-inbox-card-shell"}
      data-inbox-group-item={grouped ? proposal.proposalId : undefined}
      data-inbox-card-active={active ? "true" : undefined}
      data-inbox-proposal-undone={isUndone ? "true" : undefined}
    >
      <button
        type="button"
        className={grouped ? "ww-inbox-card ww-inbox-card-grouped" : "ww-inbox-card"}
        aria-current={active ? "true" : undefined}
        aria-label={`${actionLabel}: ${humanTitle}`}
        data-inbox-proposal={proposal.proposalId}
        data-proposal-status={proposal.status}
        onClick={() => onSelect(proposal.proposalId)}
      >
        <span className="ww-inbox-card-top">
          <span className="ww-inbox-card-top-left">
            <ProposalReasonPillBadge pill={briefV2.reasonPill} t={t} />
            <span className="ww-inbox-meta-sep" aria-hidden="true">·</span>
            <span
              className="ww-inbox-card-source"
              data-inbox-card-source={proposal.producerId}
              data-proposal-origin="true"
            >
              {originDisplay}
            </span>
          </span>
          {proposal.status !== "pending" ? (
            <span className="ww-inbox-card-badges">
              <span className={proposalStatusClassName(proposal.status)}>
                {t(proposalStatusMessageKey(proposal.status))}
              </span>
              {isUndone ? (
                <span className="ww-recent-undone-badge" data-inbox-undone-badge="true">
                  {formatProposalUndoneLabel(locale)}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>

        {!grouped ? (
          <span className="ww-inbox-card-title" data-inbox-card-title="true">
            {humanTitle}
          </span>
        ) : null}

        {!summaryDuplicatesBody ? (
          <ProposalBriefV2Block brief={briefV2} t={t} locale={locale} flat={true} />
        ) : null}
      </button>

      {isPending && isStale ? (
        <div
          className="ww-overlap-notice ww-inbox-stale-notice"
          role="note"
          data-inbox-stale-notice="true"
        >
          <div className="ww-overlap-notice-title">{t("staleProposalTitle")}</div>
          <div className="ww-overlap-notice-body">
            {isMissingAncestor
              ? t("staleProposalMissingAncestorBody")
              : t("staleProposalBody")}
          </div>
          {overlapMetaParts.length > 0 ? (
            <div className="ww-overlap-section-meta">
              <span>{overlapMetaParts.join(" · ")}</span>
              {autoMergedSectionCount > 0 ? (
                <button
                  type="button"
                  className="ww-overlap-link-btn"
                  data-action="toggle-ready-sections"
                  aria-expanded={readySectionsOpen}
                  onClick={() => setReadySectionsOpen((open) => !open)}
                >
                  {readySectionsOpen ? t("overlapHideReady") : t("overlapShowReady")}
                </button>
              ) : null}
            </div>
          ) : null}
          {readySectionsOpen && autoMergedSectionCount > 0 ? (
            <div className="ww-overlap-ready-note" data-overlap-ready-sections="true">
              {t("teamConflictAutoMergedNote", { count: autoMergedSectionCount })}
            </div>
          ) : null}
        </div>
      ) : null}

      {isPending && isStale && keepBothPreviewOpen ? (
        <div
          className="ww-overlap-keepboth-preview"
          data-overlap-keepboth-preview={proposal.proposalId}
        >
          <div className="ww-overlap-keepboth-head">
            <span>{t("overlapKeepBothPreviewHeading")}</span>
            <button
              type="button"
              className="ww-overlap-link-btn"
              onClick={() => setKeepBothPreviewOpen(false)}
            >
              {t("overlapBackAction")}
            </button>
          </div>
          <div className="ww-overlap-keepboth-body">
            <div className="ww-overlap-keepboth-label">{t("overlapKeepBothCombinedLabel")}</div>
            <RichMarkdownArticle
              markdown={parseFrontmatter(effectiveKeepBothMarkdown).body}
              stripLeadingH1={false}
            />
          </div>
          <div className="ww-inbox-card-actions">
            {onKeepBoth ? (
              <button
                type="button"
                className="ww-btn ww-btn-primary ww-inbox-card-btn"
                data-action="apply-keep-both"
                data-proposal-id={proposal.proposalId}
                disabled={submitting}
                onClick={() => onKeepBoth(item)}
              >
                {t("overlapApplyKeepBothAction")}
              </button>
            ) : null}
            <button
              type="button"
              className="ww-btn ww-btn-ghost ww-inbox-card-btn"
              disabled={submitting}
              onClick={() => setKeepBothPreviewOpen(false)}
            >
              {t("actionCancel")}
            </button>
          </div>
        </div>
      ) : null}

      {isPending ? (
        <div
          className={
            isStale ? "ww-inbox-card-actions ww-overlap-actions" : "ww-inbox-card-actions"
          }
          data-inbox-card-actions={proposal.proposalId}
          data-overlap-actions={isStale ? "true" : undefined}
          data-overlap-has-ai={isStale ? (onDraftCombined ? "true" : "false") : undefined}
        >
          {isStale ? (
            <>
              <div className="ww-overlap-actions-primary">
                {onKeepBoth ? (
                  <button
                    type="button"
                    className="ww-btn ww-btn-primary ww-inbox-card-btn"
                    data-action="toggle-keep-both-preview"
                    data-proposal-id={proposal.proposalId}
                    disabled={submitting}
                    onClick={() => setKeepBothPreviewOpen((open) => !open)}
                  >
                    {t("overlapKeepBothAction")}
                  </button>
                ) : null}
                {onEditCombine ? (
                  <button
                    type="button"
                    className="ww-btn ww-inbox-card-btn"
                    data-action="edit-combine-proposal"
                    data-proposal-id={proposal.proposalId}
                    disabled={submitting}
                    onClick={() => onEditCombine(item)}
                  >
                    {t("staleProposalEditAction")}
                  </button>
                ) : null}
                {onDraftCombined ? (
                  <button
                    type="button"
                    className="ww-btn ww-inbox-card-btn"
                    data-action="draft-combined-conflict"
                    data-proposal-id={proposal.proposalId}
                    disabled={submitting}
                    onClick={() => onDraftCombined(item)}
                  >
                    {t("teamConflictDraftCombined")}
                  </button>
                ) : null}
                {navigation && !onEditCombine ? (
                  <button
                    type="button"
                    className="ww-btn ww-inbox-card-btn"
                    data-action="open-in-doc"
                    data-proposal-id={proposal.proposalId}
                    onClick={() => openProposalInDoc(item, navigation)}
                  >
                    {t("actionOpenInDoc")}
                  </button>
                ) : null}
              </div>
              {onQuickDismiss ? (
                <div className="ww-overlap-actions-secondary">
                  <button
                    type="button"
                    className="ww-btn ww-btn-ghost ww-inbox-card-btn ww-overlap-dismiss-btn"
                    data-action="quick-dismiss-proposal"
                    data-proposal-id={proposal.proposalId}
                    disabled={submitting}
                    onClick={() => onQuickDismiss(item)}
                  >
                    {dismissLabel}
                  </button>
                </div>
              ) : null}
            </>
          ) : (
            <>
              {briefV2.reasonPill === "conflict" ? (
                <button
                  type="button"
                  className="ww-btn ww-btn-primary ww-inbox-card-btn"
                  data-action="open-in-doc"
                  data-proposal-id={proposal.proposalId}
                  disabled={submitting}
                  onClick={() => openProposalInDoc(item, navigation)}
                >
                  {t("conflictOpenResolve")}
                </button>
              ) : (
                onApproveDirectly && (
                  <button
                    type="button"
                    className="ww-btn ww-btn-primary ww-inbox-card-btn"
                    data-action="direct-approve-proposal"
                    data-proposal-id={proposal.proposalId}
                    disabled={submitting}
                    onClick={() => onApproveDirectly(item)}
                  >
                    {approveLabel}
                  </button>
                )
              )}

              <button
                type="button"
                className="ww-btn ww-inbox-card-btn"
                data-action="toggle-preview-diff"
                data-proposal-id={proposal.proposalId}
                aria-expanded={previewOpen}
                onClick={() => setPreviewOpen((open) => !open)}
              >
                {previewOpen ? t("actionHideDiff") : t("actionPreviewDiff")}
              </button>

              {navigation && briefV2.reasonPill !== "conflict" ? (
                <button
                  type="button"
                  className="ww-btn ww-btn-ghost ww-inbox-card-btn"
                  data-action="open-in-doc"
                  data-proposal-id={proposal.proposalId}
                  onClick={() => openProposalInDoc(item, navigation)}
                >
                  {t("actionOpenInDoc")}
                </button>
              ) : null}

              {briefV2.reasonPill === "team-conflict" && onDraftCombined ? (
                <button
                  type="button"
                  className="ww-btn ww-inbox-card-btn"
                  data-action="draft-combined-conflict"
                  data-proposal-id={proposal.proposalId}
                  disabled={submitting}
                  onClick={() => onDraftCombined(item)}
                >
                  {t("teamConflictDraftCombined")}
                </button>
              ) : null}

              {onQuickDismiss ? (
                <button
                  type="button"
                  className="ww-btn ww-btn-ghost ww-inbox-card-btn"
                  data-action="quick-dismiss-proposal"
                  data-proposal-id={proposal.proposalId}
                  disabled={submitting}
                  onClick={() => onQuickDismiss(item)}
                >
                  {dismissLabel}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {previewOpen ? (
        <div
          className="ww-inbox-card-diff-preview"
          data-inbox-card-diff-preview={proposal.proposalId}
        >
          <ProposalComparison
            beforeMarkdown={beforeBody}
            afterMarkdown={proposedBody}
            briefV2={briefV2}
            isConflict={isConflict}
            proposalKey={proposal.proposalId}
            {...(catalogIndex !== undefined ? { catalogIndex } : {})}
            t={t}
          />
        </div>
      ) : null}
    </div>
  );

  if (grouped) {
    return cardInner;
  }
  return <li>{cardInner}</li>;
}

export interface ProposalQueueProps {
  readonly items: readonly InboxProposalItem[];
  readonly activeProposalId: string | null;
  readonly catalogIndex?: NodeTitleIndex;
  readonly locale: string;
  readonly loading: boolean;
  readonly error: string | null;
  readonly t: InboxTranslateFn;
  readonly navigation?: WikiWebNavigationActions;
  readonly submitting?: boolean;
  readonly onSelect: (proposalId: string) => void;
  readonly onApproveDirectly?: (item: InboxProposalItem) => void;
  readonly onApproveGroupAll?: (group: InboxProposalGroup) => void;
  readonly onQuickDismiss?: (item: InboxProposalItem) => void;
  readonly onKeepBoth?: (item: InboxProposalItem) => void;
  readonly onEditCombine?: (item: InboxProposalItem) => void;
  readonly onDraftCombined?: (item: InboxProposalItem) => void;
  readonly onOpenGroupInDoc?: (group: InboxProposalGroup) => void;
}

/** Queue body: error banner, loading placeholder, empty state, or same-doc grouped proposal cards. */
export function ProposalQueue({
  items,
  activeProposalId,
  catalogIndex,
  locale,
  loading,
  error,
  t,
  navigation,
  submitting = false,
  onSelect,
  onApproveDirectly,
  onApproveGroupAll,
  onQuickDismiss,
  onKeepBoth,
  onEditCombine,
  onDraftCombined,
  onOpenGroupInDoc,
}: ProposalQueueProps): JSX.Element {
  if (error !== null) {
    return (
      <div className="ww-inbox-error" role="alert" data-inbox-queue-error="true">
        <span>{t("queueErrorPrefix")}</span>
        <span>{error}</span>
      </div>
    );
  }
  if (loading && items.length === 0) {
    return (
      <div className="ww-inbox-empty" data-inbox-loading="true" aria-live="polite">
        <p className="ww-inbox-empty-body">{t("loadingQueue")}</p>
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="ww-inbox-empty" data-inbox-empty="true">
        <p className="ww-inbox-empty-title">{t("emptyQueueTitle")}</p>
        <p className="ww-inbox-empty-body">{t("emptyQueueBody")}</p>
      </div>
    );
  }

  const groups = groupInboxProposalItems(items);

  return (
    <>
      <ul className="ww-inbox-cards" data-inbox-queue="true">
        {groups.map((group) => {
          if (group.items.length === 1) {
            const single = group.items[0]!;
            return (
              <ProposalQueueCard
                key={single.proposal.proposalId}
                item={single}
                active={single.proposal.proposalId === activeProposalId}
                {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                locale={locale}
                t={t}
                {...(navigation !== undefined ? { navigation } : {})}
                submitting={submitting}
                onSelect={onSelect}
                {...(onApproveDirectly !== undefined ? { onApproveDirectly } : {})}
                {...(onQuickDismiss !== undefined ? { onQuickDismiss } : {})}
                {...(onKeepBoth !== undefined ? { onKeepBoth } : {})}
                {...(onEditCombine !== undefined ? { onEditCombine } : {})}
                {...(onDraftCombined !== undefined ? { onDraftCombined } : {})}
              />
            );
          }

          const leadItem = group.items[0]!;
          const groupTitle = resolveProposalHumanTitle(leadItem, catalogIndex);
          const openGroupLabel =
            group.items.length === 2 ? t("actionOpenBothInDoc") : t("actionOpenAllInDoc");
          const allGroupCleanlyApprovable = group.items.every((entry) => {
            const rs = (entry as { readonly rebaseStatus?: string }).rebaseStatus;
            return (
              entry.proposal.status === "pending" &&
              entry.baseFreshness !== "stale-base" &&
              rs !== "conflict" &&
              rs !== "missing-ancestor"
            );
          });

          return (
            <li
              key={`group-${group.groupKey}`}
              className="ww-inbox-group"
              data-inbox-group={group.groupKey}
              data-inbox-group-count={group.items.length}
            >
              <div className="ww-inbox-group-head">
                <div className="ww-inbox-group-title-wrap">
                  <span className="ww-inbox-card-title" data-inbox-group-title="true">
                    {groupTitle}
                  </span>
                  <span className="ww-inbox-group-pill" data-inbox-group-pill="true">
                    {t("groupDraftsCountLabel", { count: group.items.length })}
                  </span>
                </div>
                <div className="ww-inbox-group-actions">
                  {allGroupCleanlyApprovable && onApproveGroupAll ? (
                    <button
                      type="button"
                      className="ww-btn ww-btn-primary ww-inbox-card-btn"
                      data-action="approve-group-all"
                      data-group-target={group.targetNodeId}
                      disabled={submitting}
                      onClick={() => onApproveGroupAll(group)}
                    >
                      {t("actionApproveAll", { count: group.items.length })}
                    </button>
                  ) : null}
                  {navigation || onOpenGroupInDoc ? (
                    <button
                      type="button"
                      className="ww-btn ww-btn-ghost ww-inbox-card-btn"
                      data-action="open-group-in-doc"
                      data-group-target={group.targetNodeId}
                      onClick={() => {
                        if (onOpenGroupInDoc) {
                          onOpenGroupInDoc(group);
                          return;
                        }
                        openProposalInDoc(leadItem, navigation);
                      }}
                    >
                      {openGroupLabel}
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="ww-inbox-group-rows">
                {group.items.map((item) => (
                  <ProposalQueueCard
                    key={item.proposal.proposalId}
                    item={item}
                    active={item.proposal.proposalId === activeProposalId}
                    {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                    locale={locale}
                    t={t}
                    {...(navigation !== undefined ? { navigation } : {})}
                    submitting={submitting}
                    grouped={true}
                    onSelect={onSelect}
                    {...(onApproveDirectly !== undefined ? { onApproveDirectly } : {})}
                    {...(onQuickDismiss !== undefined ? { onQuickDismiss } : {})}
                    {...(onKeepBoth !== undefined ? { onKeepBoth } : {})}
                    {...(onEditCombine !== undefined ? { onEditCombine } : {})}
                    {...(onDraftCombined !== undefined ? { onDraftCombined } : {})}
                  />
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {items.length >= INBOX_LIST_LIMIT ? (
        <p className="ww-inbox-hint" data-inbox-queue-limited="true" aria-live="polite">
          {t("queueLimitedHint", { count: INBOX_LIST_LIMIT })}
        </p>
      ) : null}
    </>
  );
}
