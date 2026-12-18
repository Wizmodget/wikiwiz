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
  localizeBriefOriginLabel,
  proposalStatusClassName,
  proposalStatusMessageKey,
  resolveProposalHumanTitle,
} from "./labels.js";
import type { InboxTranslateFn } from "./messages.js";
import {
  ProposalBriefV2Block,
  ProposalComparison,
  ProposalReasonPillBadge,
} from "./readable.js";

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
  onDraftCombined,
}: ProposalQueueCardProps): JSX.Element {
  const [previewOpen, setPreviewOpen] = useState<boolean>(false);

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
  const isStale = item.baseFreshness === "stale-base";
  const isConflict =
    briefV2.reasonPill === "conflict" || briefV2.reasonPill === "team-conflict";
  const beforeBody = parseFrontmatter(item.currentTargetNode?.rawMarkdown ?? "").body;
  const proposedBody = parseFrontmatter(proposal.proposedMarkdown).body;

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
            <span
              className="ww-inbox-card-source"
              data-inbox-card-source={proposal.producerId}
              data-proposal-origin="true"
            >
              {originDisplay}
            </span>
          </span>
          {proposal.status !== "pending" ? (
            <span className={proposalStatusClassName(proposal.status)}>
              {t(proposalStatusMessageKey(proposal.status))}
            </span>
          ) : null}
        </span>

        {!grouped ? (
          <span className="ww-inbox-card-title" data-inbox-card-title="true">
            {humanTitle}
          </span>
        ) : null}

        <ProposalBriefV2Block brief={briefV2} t={t} locale={locale} flat={true} />
      </button>

      {isPending && isStale ? (
        <div
          className="ww-inbox-stale-notice"
          role="note"
          data-inbox-stale-notice="true"
        >
          <span className="ww-inbox-stale-dot" aria-hidden="true" />
          <span>{t("staleProposalTitle")}</span>
        </div>
      ) : null}

      {isPending ? (
        <div className="ww-inbox-card-actions" data-inbox-card-actions={proposal.proposalId}>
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
                disabled={submitting || isStale}
                aria-disabled={isStale}
                title={isStale ? t("staleProposalBlockedNotice") : undefined}
                onClick={() => {
                  if (!isStale) {
                    onApproveDirectly(item);
                  }
                }}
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
              className="ww-btn ww-inbox-card-btn"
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
              className="ww-btn ww-inbox-card-btn"
              data-action="quick-dismiss-proposal"
              data-proposal-id={proposal.proposalId}
              disabled={submitting}
              onClick={() => onQuickDismiss(item)}
            >
              {dismissLabel}
            </button>
          ) : null}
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
  readonly onQuickDismiss?: (item: InboxProposalItem) => void;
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
  onQuickDismiss,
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
                {...(onDraftCombined !== undefined ? { onDraftCombined } : {})}
              />
            );
          }

          const leadItem = group.items[0]!;
          const groupTitle = resolveProposalHumanTitle(leadItem, catalogIndex);
          const openGroupLabel =
            group.items.length === 2 ? t("actionOpenBothInDoc") : t("actionOpenAllInDoc");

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
                {navigation || onOpenGroupInDoc ? (
                  <button
                    type="button"
                    className="ww-btn ww-inbox-card-btn"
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
