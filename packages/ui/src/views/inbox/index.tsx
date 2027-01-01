/**
 * View 2: Review Queue (`src/client/views/inbox/index.tsx` — `WOS-7`, `WOS-23`, `WOS-140`).
 *
 * Calm Linear-Triage-style editorial review workflow over `.wikiwiz/staging.sqlite`
 * (`D018`, `D019`, `D020`, `D024`, `spec-human-ui-and-reading-ergonomics`):
 * - Queue sidebar groups overlapping pending drafts targeting the same document (`groupKey` /
 *   `targetNodeId`) and renders compact 1-pill + 2-part cards (`ProposalReasonPillBadge` +
 *   origin/time, implication-first summary, and grounded impact lines) with direct `Approve`,
 *   inline `Preview diff`, `Open in doc`, and `Dismiss`.
 * - Quiet footer links to `Recent changes` (`RecentChangesView`), showing `autoSavedTodayCount`
 *   when > 0 with zero sidebar badge.
 * - Inspection pane renders the 1-pill + 2-part brief, `Proposed` / `Before & after` /
 *   `Markdown diff`, and keyboard shortcuts (`j`/`k`/`a`/`e`/`d` with `r` alias/`Esc`).
 */

import {
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  InboxProposalItem,
  ProposalBriefV2,
  ProposalReviewInput,
  ProposalStatus,
  ProposalsListParams,
  WikiWebActiveScope,
} from "../../contracts.js";
import { WikiWizRpcClientError, type WikiWebInboxViewProps } from "../../contracts.js";
import {
  type InboxProposalGroup,
  resolveProposalBriefV2,
} from "./diff.js";
import { INLINE_QUICK_DISMISS_REASON } from "./inline-hunks.js";
import {
  createInboxTranslate,
  type InboxMessageKey,
  type InboxTranslateFn,
} from "./messages.js";
import {
  INBOX_LIST_LIMIT,
  ProposalQueue,
  type InboxCombineMode,
  type InboxCombineOutcome,
} from "./queue.js";
import type { HostCopyTextFn } from "../../design-system/clipboard.js";
import { mountInboxStyles } from "./styles.js";

/**
 * In-place diff hunk reviewer (`WOS-28`, `D020`). `InlineDocumentProposals` is the component mounted
 * through `AtlasReaderPane`'s `renderInlineProposals` slot (`WOS-27` / `WOS-31`); `InboxView`
 * below stays a backwards-compatible fallback wrapper over the same review primitives.
 */
export {
  InlineDocumentProposals,
  InlineHunkActions,
  InlineHunkCard,
  InlineHunkConfirmation,
  InlineHunkDismissForm,
  InlineHunkEditForm,
  InlinePropertyDeltas,
  InlineProseDiff,
  INLINE_QUICK_DISMISS_REASON,
  INLINE_REVIEW_PHASE,
  INLINE_STALE_DISMISS_REASON,
  selectInlineProposals,
  WIKIWEB_INLINE_REVIEWER,
  WIKIWEB_INLINE_UNDO_AUTHOR,
} from "./inline-hunks.js";
export type {
  InlineHunkPhase,
  InlineUndoRecord,
  SelectInlineProposalsOptions,
} from "./inline-hunks.js";
export {
  computePatchSectionAnchorId,
  groupInboxProposalItems,
  mapBriefV2ComparisonMode,
  partitionMarkdownByH2Sections,
  resolveDefaultComparisonMode,
  resolveProposalBriefV2,
  resolveProposalGroupKey,
  resolveProposalSectionAnchorId,
} from "./diff.js";
export type {
  InboxProposalGroup,
  ResolveProposalBriefV2Input,
} from "./diff.js";
export {
  formatApprovalCategoryLabel,
  formatReasonPillLabel,
  localizeBriefOriginLabel,
  proposalReasonPillTone,
} from "./labels.js";
export type { ProposalReasonPillTone } from "./labels.js";
export {
  ProposalBeforeAfter,
  ProposalBriefV2Block,
  ProposalChangeSummary,
  ProposalComparison,
  ProposalProposedProse,
  ProposalReasonPillBadge,
  ProposalStaleBanner,
} from "./readable.js";
export type {
  ProposalBeforeAfterProps,
  ProposalBriefV2BlockProps,
  ProposalChangeSummaryProps,
  ProposalComparisonProps,
  ProposalProposedProseProps,
  ProposalReasonPillBadgeProps,
  ProposalStaleBannerProps,
} from "./readable.js";
export {
  ProposalQueue,
  ProposalQueueCard,
} from "./queue.js";
export type {
  InboxCombineMode,
  InboxCombineOutcome,
  ProposalQueueCardProps,
  ProposalQueueProps,
} from "./queue.js";
export {
  filterRecentChanges,
  RECENT_CHANGES_FILTERS,
  RecentChangesView,
} from "./recent-changes.js";
export type {
  RecentChangesFilter,
  RecentChangesViewProps,
} from "./recent-changes.js";

/**
 * Reviewer identity recorded on `proposal_review_events` / `proposals.reviewed_by`.
 * DSH exposes no Host-side user identity to plugin slots, so the human-driven WikiWiz surface
 * attributes certifications to this stable local reviewer id.
 */
export const WIKIWEB_INBOX_REVIEWER = "wikiweb-human";

export type InboxOpenForm =
  | { readonly kind: "closed" }
  | { readonly kind: "accept-confirm" }
  | { readonly kind: "reject"; readonly reason: string }
  | { readonly kind: "edit"; readonly draft: string };

const CLOSED_FORM: InboxOpenForm = { kind: "closed" };

function buildPendingProposalsListParams(
  scope: Pick<WikiWebActiveScope, "mode" | "workspacePath">,
): ProposalsListParams {
  return {
    scopeMode: scope.mode,
    ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
      ? { workspacePath: scope.workspacePath }
      : {}),
    statuses: ["pending"],
    limit: INBOX_LIST_LIMIT,
  };
}

function stepProposalId(
  items: readonly { readonly proposal: { readonly proposalId: string } }[],
  activeId: string | null,
  direction: 1 | -1,
): string | null {
  if (items.length === 0) {
    return null;
  }
  const currentIndex = items.findIndex((item) => item.proposal.proposalId === activeId);
  if (currentIndex === -1) {
    if (direction === 1) {
      return items[0]?.proposal.proposalId ?? null;
    }
    return items[items.length - 1]?.proposal.proposalId ?? null;
  }
  const nextIndex = (currentIndex + direction + items.length) % items.length;
  return items[nextIndex]?.proposal.proposalId ?? null;
}

function describeError(error: unknown): string {
  if (error instanceof WikiWizRpcClientError) {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

function areStringArraysEqual(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): boolean {
  const listA = Array.isArray(a) ? a : [];
  const listB = Array.isArray(b) ? b : [];
  if (listA.length !== listB.length) {
    return false;
  }
  for (let i = 0; i < listA.length; i += 1) {
    if (listA[i] !== listB[i]) {
      return false;
    }
  }
  return true;
}

function areProposalCountsEqual(
  a: Readonly<Record<ProposalStatus, number>> | null,
  b: Readonly<Record<ProposalStatus, number>> | null,
): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null) {
    return false;
  }
  return (
    a.pending === b.pending &&
    a.accepted === b.accepted &&
    a["edited-and-accepted"] === b["edited-and-accepted"] &&
    a.rejected === b.rejected &&
    a.superseded === b.superseded
  );
}

function areInboxItemsEquivalent(
  a: readonly InboxProposalItem[],
  b: readonly InboxProposalItem[],
): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) {
      return false;
    }
    if (
      left.proposal.proposalId !== right.proposal.proposalId ||
      left.proposal.status !== right.proposal.status ||
      left.proposal.updatedAt !== right.proposal.updatedAt ||
      left.proposal.proposedMarkdown !== right.proposal.proposedMarkdown ||
      left.proposal.rationale !== right.proposal.rationale ||
      (left.baseFreshness ?? null) !== (right.baseFreshness ?? null) ||
      (left.currentHeadSha256 ?? null) !== (right.currentHeadSha256 ?? null) ||
      (left.currentTargetNode?.contentSha256 ?? null) !==
        (right.currentTargetNode?.contentSha256 ?? null) ||
      ((left as { readonly rebaseStatus?: string }).rebaseStatus ?? null) !==
        ((right as { readonly rebaseStatus?: string }).rebaseStatus ?? null) ||
      ((left as { readonly headContentSha256?: string | null }).headContentSha256 ?? null) !==
        ((right as { readonly headContentSha256?: string | null }).headContentSha256 ?? null) ||
      ((left as { readonly autoMergedSectionCount?: number }).autoMergedSectionCount ?? 0) !==
        ((right as { readonly autoMergedSectionCount?: number }).autoMergedSectionCount ?? 0) ||
      ((left as { readonly conflictSections?: readonly unknown[] }).conflictSections?.length ?? 0) !==
        ((right as { readonly conflictSections?: readonly unknown[] }).conflictSections?.length ?? 0) ||
      (left.briefV2?.reasonPill ?? null) !== (right.briefV2?.reasonPill ?? null) ||
      (left.briefV2?.summary ?? null) !== (right.briefV2?.summary ?? null) ||
      (left.briefV2?.originLabel ?? null) !== (right.briefV2?.originLabel ?? null) ||
      (left.briefV2?.userDirectedQuote ?? null) !== (right.briefV2?.userDirectedQuote ?? null) ||
      !areStringArraysEqual(left.briefV2?.impactLines, right.briefV2?.impactLines) ||
      !areStringArraysEqual(left.proposal.replacesProposalIds, right.proposal.replacesProposalIds)
    ) {
      return false;
    }
  }
  return true;
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  const element = target as
    | { readonly tagName?: string; readonly isContentEditable?: boolean }
    | null;
  if (!element) {
    return false;
  }
  const tagName = element.tagName?.toUpperCase();
  return (
    tagName === "INPUT" ||
    tagName === "TEXTAREA" ||
    tagName === "SELECT" ||
    element.isContentEditable === true
  );
}

export interface InboxActionsProps {
  readonly item: InboxProposalItem;
  readonly openForm: InboxOpenForm;
  readonly submitting: boolean;
  readonly t: InboxTranslateFn;
  readonly briefV2?: ProposalBriefV2;
  readonly onAccept: () => void;
  readonly onEdit: () => void;
  readonly onReject: () => void;
  readonly onCancel: () => void;
  readonly onConfirmAccept: () => void;
  readonly onConfirmEdit: () => void;
  readonly onConfirmReject: () => void;
  readonly onRejectReasonChange: (reason: string) => void;
  readonly onEditDraftChange: (draft: string) => void;
  readonly onDraftCombined?: (item: InboxProposalItem) => void;
}

/** Calm Approval Bar: clear primary/secondary actions + explicit confirmation forms. */
export function InboxActions({
  item,
  openForm,
  submitting,
  t,
  briefV2,
  onAccept,
  onEdit,
  onReject,
  onCancel,
  onConfirmAccept,
  onConfirmEdit,
  onConfirmReject,
  onRejectReasonChange,
  onEditDraftChange,
  onDraftCombined,
}: InboxActionsProps): JSX.Element {
  const pending = item.proposal.status === "pending";
  /** A `stale-base` draft was staged against an older revision (`D007`, `WOS-47`). */
  const stale = pending && item.baseFreshness === "stale-base";
  const resolvedBrief = useMemo(
    () => briefV2 ?? resolveProposalBriefV2({ item }),
    [briefV2, item],
  );
  const acceptLabel =
    resolvedBrief.reasonPill === "deletion"
      ? t("retireDocAction")
      : resolvedBrief.reasonPill === "team-conflict"
        ? t("teamConflictUseTheirs")
        : (item.proposal.operation === "create-node" &&
            (item.currentTargetNode === null || item.currentTargetNode === undefined))
          ? t("inlineCertifyNewAction")
          : t("actionAccept");
  const rejectLabel =
    resolvedBrief.reasonPill === "deletion"
      ? t("retireKeepActiveAction")
      : resolvedBrief.reasonPill === "team-conflict"
        ? t("teamConflictKeepMine")
        : t("actionReject");

  return (
    <section
      className="ww-inbox-cert-bar"
      data-inbox-actions="true"
      aria-label={t("actionsHeading")}
    >
      <div className="ww-inbox-cert-bar-head">
        <h3 className="ww-inbox-section-title">{t("actionsHeading")}</h3>
        <span
          className="ww-inbox-hint"
          data-inbox-keyboard-hint="true"
          aria-label={t("keyboardShortcutsLabel")}
        >
          {t("keyboardHint")}
        </span>
      </div>

      {!pending ? (
        <p className="ww-inbox-muted" data-inbox-resolved-notice="true">
          {t("resolvedNotice")}
        </p>
      ) : null}

      {stale ? (
        <p className="ww-inbox-stale-notice" role="note" data-inbox-stale-notice="true">
          {t("staleProposalBlockedNotice")}
        </p>
      ) : null}

      {pending && openForm.kind === "closed" ? (
        <div className="ww-inbox-actions">
          <button
            type="button"
            className="ww-btn ww-btn-primary"
            data-action="accept-proposal"
            data-inbox-certify-disabled={stale ? "true" : undefined}
            disabled={submitting || stale}
            aria-disabled={stale}
            title={stale ? t("staleProposalBlockedNotice") : undefined}
            onClick={stale ? undefined : onAccept}
          >
            <span>{acceptLabel}</span>
            <kbd className="ww-inbox-kbd ww-inbox-kbd-primary">A</kbd>
          </button>
          <button
            type="button"
            className="ww-btn"
            data-action="edit-proposal"
            disabled={submitting}
            onClick={onEdit}
          >
            <span>{t("actionEditRatify")}</span>
            <kbd className="ww-inbox-kbd">E</kbd>
          </button>
          {resolvedBrief.reasonPill === "team-conflict" && onDraftCombined ? (
            <button
              type="button"
              className="ww-btn"
              data-action="draft-combined-conflict"
              disabled={submitting}
              onClick={() => onDraftCombined(item)}
            >
              <span>{t("teamConflictDraftCombined")}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="ww-btn"
            data-action="reject-proposal"
            disabled={submitting}
            onClick={onReject}
          >
            <span>{rejectLabel}</span>
            <kbd className="ww-inbox-kbd">D</kbd>
          </button>
        </div>
      ) : null}

      {pending && openForm.kind === "accept-confirm" ? (
        <div
          className="ww-inbox-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-label={t("acceptConfirmPrompt")}
          data-inbox-confirm="accept"
        >
          <p className="ww-inbox-confirm-prompt">{t("acceptConfirmPrompt")}</p>
          <div className="ww-inbox-actions">
            <button
              type="button"
              className="ww-btn ww-btn-primary"
              data-action="confirm-accept"
              disabled={submitting}
              onClick={onConfirmAccept}
            >
              {submitting ? t("submittingLabel") : t("actionConfirmRatify")}
            </button>
            <button
              type="button"
              className="ww-btn"
              data-action="cancel-review"
              disabled={submitting}
              onClick={onCancel}
            >
              {t("actionCancel")}
            </button>
          </div>
        </div>
      ) : null}

      {pending && openForm.kind === "reject" ? (
        <div
          className="ww-inbox-editor"
          role="group"
          aria-label={t("rejectReasonLabel")}
          data-inbox-form="reject"
        >
          <p className="ww-inbox-confirm-prompt">{t("rejectFormPrompt")}</p>
          <label className="ww-inbox-field">
            <span className="ww-inbox-field-label">{t("rejectReasonLabel")}</span>
            <textarea
              className="ww-inbox-textarea ww-inbox-textarea-compact"
              data-inbox-reject-reason="true"
              placeholder={t("rejectReasonPlaceholder")}
              value={openForm.reason}
              onChange={(event) => onRejectReasonChange(event.currentTarget.value)}
            />
          </label>
          <div className="ww-inbox-actions">
            <button
              type="button"
              className="ww-btn ww-btn-primary"
              data-action="confirm-reject"
              disabled={submitting || openForm.reason.trim().length === 0}
              onClick={onConfirmReject}
            >
              {submitting ? t("submittingLabel") : t("actionConfirmReject")}
            </button>
            <button
              type="button"
              className="ww-btn"
              data-action="cancel-review"
              disabled={submitting}
              onClick={onCancel}
            >
              {t("actionCancel")}
            </button>
          </div>
        </div>
      ) : null}

      {pending && openForm.kind === "edit" ? (
        <div
          className="ww-inbox-editor"
          role="group"
          aria-label={t("editMarkdownLabel")}
          data-inbox-form="edit"
        >
          <p className="ww-inbox-confirm-prompt">{t("editMarkdownHint")}</p>
          <label className="ww-inbox-field">
            <span className="ww-inbox-field-label">{t("editMarkdownLabel")}</span>
            <textarea
              className="ww-inbox-textarea"
              data-inbox-edit-draft="true"
              placeholder={t("editMarkdownPlaceholder")}
              value={openForm.draft}
              onChange={(event) => onEditDraftChange(event.currentTarget.value)}
            />
          </label>
          <div className="ww-inbox-actions">
            <button
              type="button"
              className="ww-btn ww-btn-primary"
              data-action="confirm-edit-ratify"
              disabled={submitting || openForm.draft.trim().length === 0}
              onClick={onConfirmEdit}
            >
              {submitting ? t("submittingLabel") : t("actionRatifyEdited")}
            </button>
            <button
              type="button"
              className="ww-btn"
              data-action="cancel-review"
              disabled={submitting}
              onClick={onCancel}
            >
              {t("actionCancel")}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export interface InboxViewProps extends WikiWebInboxViewProps {
  /** Opens the unified `Recent changes` timeline (`D018` + `D019`, `WOS-144`). */
  readonly onOpenRecentChanges?: () => void;
  /** Optional direct-approve handler for Inbox cards (`D020`). */
  readonly onApproveDirectly?: (item: InboxProposalItem) => void | Promise<void>;
  /** Optional batched direct-approve handler for same-doc groups (`WOS-196`). */
  readonly onApproveGroupAll?: (group: InboxProposalGroup) => void | Promise<void>;
  /** Optional quick-dismiss handler for Inbox cards (`D020`). */
  readonly onQuickDismiss?: (item: InboxProposalItem) => void | Promise<void>;
  /**
   * Suppresses the redundant in-flow `ww-inbox-notice` status banner when the host shell
   * already renders the non-layout-shifting floating Undo toast (`require-redundant-ui-and-copy-audit`).
   * Recovery notices with interactive actions (e.g. restoring superseded combined drafts) remain visible.
   */
  readonly suppressInlineStatusNotice?: boolean;
  /** Optional `Edit & combine` handler for diverged Inbox cards (`WOS-192`). */
  readonly onEditCombine?: (item: InboxProposalItem) => void | Promise<void>;
  /** Optional `✦ Combine with AI` / `✦ Combine in chat` handler for conflicting drafts (`D020`, `D023`). */
  readonly onDraftCombined?: (
    item: InboxProposalItem,
    siblingConflictingItems?: readonly InboxProposalItem[],
  ) => void | InboxCombineOutcome | Promise<void | InboxCombineOutcome>;
  /** Controls mode-aware combine label (`✦ Combine with AI` vs `✦ Combine in chat`). */
  readonly combineMode?: InboxCombineMode;
  readonly copyText?: HostCopyTextFn;
  readonly preferHostCopyFirst?: boolean;
  /** Optional handler restoring earlier superseded drafts when a combined draft is dismissed. */
  readonly onRestoreSuperseded?: (combinedProposalId: string) => void | Promise<void>;
  /** Optional Undo callback for the post-approve Undo toast (`D018`). */
  readonly onUndoChange?: (changeId: string) => void | Promise<void>;
  /**
   * Monotonic refresh nonce from the shell (local SQLite revision poller, host push subscription,
   * or inline mutation). Increments trigger a silent background reload preserving active selection,
   * expanded disclosures, and any in-progress inline edit form without a full-screen loading flash.
   */
  readonly externalRefreshNonce?: number;
}

export function InboxView({
  rpc,
  scope,
  locale,
  t,
  navigation,
  catalogIndex,
  selectedProposalId,
  onSelectProposal,
  onPendingCountChange,
  onOpenRecentChanges,
  onApproveDirectly,
  onApproveGroupAll,
  onQuickDismiss,
  onEditCombine,
  onDraftCombined,
  combineMode = "manual-prompt",
  copyText,
  preferHostCopyFirst = false,
  onRestoreSuperseded,
  onUndoChange,
  externalRefreshNonce,
  suppressInlineStatusNotice = false,
}: InboxViewProps): JSX.Element {
  const tr = useMemo(() => createInboxTranslate(t, locale), [t, locale]);

  const [items, setItems] = useState<readonly InboxProposalItem[]>([]);
  const [counts, setCounts] = useState<Readonly<Record<ProposalStatus, number>> | null>(null);
  const [autoSavedTodayCount, setAutoSavedTodayCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState<number>(0);
  const [openForm, setOpenForm] = useState<InboxOpenForm>(CLOSED_FORM);
  const [busyProposalIds, setBusyProposalIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastApprovedChangeId, setLastApprovedChangeId] = useState<string | null>(null);
  const [lastDismissedCombined, setLastDismissedCombined] = useState<{
    readonly proposalId: string;
    readonly replacedCount: number;
  } | null>(null);
  const submitting = busyProposalIds.size > 0;

  // Latest-callback & snapshot refs keep async completions atomic without redundant shell renders.
  const itemsRef = useRef<readonly InboxProposalItem[]>(items);
  itemsRef.current = items;
  const countsRef = useRef<Readonly<Record<ProposalStatus, number>> | null>(counts);
  countsRef.current = counts;
  const lastReportedPendingRef = useRef<number | null>(null);
  const selectedProposalIdRef = useRef<string | null>(selectedProposalId);
  selectedProposalIdRef.current = selectedProposalId;
  const onSelectProposalRef = useRef(onSelectProposal);
  onSelectProposalRef.current = onSelectProposal;
  const onPendingCountChangeRef = useRef(onPendingCountChange);
  onPendingCountChangeRef.current = onPendingCountChange;
  const requestSeqRef = useRef(0);

  const withBusyProposals = useCallback(
    async (ids: readonly string[], run: () => Promise<void>): Promise<void> => {
      if (ids.length === 0) {
        await run();
        return;
      }
      setBusyProposalIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) {
          next.add(id);
        }
        return next;
      });
      try {
        await run();
      } finally {
        setBusyProposalIds((prev) => {
          let changed = false;
          for (const id of ids) {
            if (prev.has(id)) {
              changed = true;
              break;
            }
          }
          if (!changed) {
            return prev;
          }
          const next = new Set(prev);
          for (const id of ids) {
            next.delete(id);
          }
          return next;
        });
      }
    },
    [],
  );

  const removeProposalsOptimistically = useCallback(
    (
      removedIds: ReadonlySet<string>,
      options?: { readonly invalidateInFlight?: boolean },
    ): void => {
      if (removedIds.size === 0) {
        return;
      }
      if (options?.invalidateInFlight !== false) {
        // Invalidate any pre-mutation background `proposals.list` in flight so it cannot
        // briefly resurrect an already-resolved card before the post-mutation fetch lands.
        requestSeqRef.current += 1;
      }

      const current = itemsRef.current;
    const removedFirstIndex = current.findIndex((entry) =>
      removedIds.has(entry.proposal.proposalId),
    );
    if (removedFirstIndex === -1) {
      return;
    }
    const remaining = current.filter((entry) => !removedIds.has(entry.proposal.proposalId));
    const removedPendingCount = current.reduce(
      (sum, entry) =>
        sum + (removedIds.has(entry.proposal.proposalId) && entry.proposal.status === "pending" ? 1 : 0),
      0,
    );

    itemsRef.current = remaining;
    setItems(remaining);

    const prevCounts = countsRef.current;
    const nextCounts =
      prevCounts !== null
        ? {
            ...prevCounts,
            pending: Math.max(0, prevCounts.pending - removedPendingCount),
          }
        : null;
    if (nextCounts !== null) {
      countsRef.current = nextCounts;
      setCounts(nextCounts);
    }

    const nextPendingCount =
      nextCounts !== null
        ? nextCounts.pending
        : remaining.filter((entry) => entry.proposal?.status === "pending").length;
    if (lastReportedPendingRef.current !== nextPendingCount) {
      lastReportedPendingRef.current = nextPendingCount;
      onPendingCountChangeRef.current?.(nextPendingCount);
    }

    const currentSelected = selectedProposalIdRef.current;
    if (currentSelected !== null && currentSelected !== undefined && removedIds.has(currentSelected)) {
      const nextSelected =
        remaining[Math.min(removedFirstIndex, remaining.length - 1)]?.proposal?.proposalId ?? null;
      if (nextSelected !== currentSelected) {
        onSelectProposalRef.current(nextSelected);
      }
    }
  }, []);

  useEffect(() => mountInboxStyles(), []);

  const listParams = useMemo(
    () =>
      buildPendingProposalsListParams({
        mode: scope.mode,
        workspacePath: scope.workspacePath,
      }),
    [scope.mode, scope.workspacePath],
  );

  const loadProposals = useCallback(
    async (options?: { readonly silent?: boolean }) => {
      const silent = options?.silent === true;
      const requestSeq = requestSeqRef.current + 1;
      requestSeqRef.current = requestSeq;
      if (!silent) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const result = await rpc.listProposals(listParams);
        if (requestSeq !== requestSeqRef.current) {
          return;
        }
        const nextItems = Array.isArray(result?.items) ? result.items : [];
        const nextCounts =
          result?.countsByStatus !== undefined && result?.countsByStatus !== null
            ? result.countsByStatus
            : null;
        const nextAutoSaved =
          result?.autoSavedTodayCount !== undefined && result?.autoSavedTodayCount !== null
            ? result.autoSavedTodayCount
            : 0;
        const nextPendingCount =
          nextCounts !== null && nextCounts.pending !== undefined && nextCounts.pending !== null
            ? nextCounts.pending
            : nextItems.filter((item) => item.proposal?.status === "pending").length;

        if (!silent || !areInboxItemsEquivalent(itemsRef.current, nextItems)) {
          itemsRef.current = nextItems;
          setItems(nextItems);
        }
        if (!silent || !areProposalCountsEqual(countsRef.current, nextCounts)) {
          countsRef.current = nextCounts;
          setCounts(nextCounts);
        }
        setAutoSavedTodayCount(nextAutoSaved);
        if (silent) {
          setLoadError(null);
        }
        if (lastReportedPendingRef.current !== nextPendingCount) {
          lastReportedPendingRef.current = nextPendingCount;
          onPendingCountChangeRef.current?.(nextPendingCount);
        }

        const currentSelected = selectedProposalIdRef.current;
        const selectionStillPresent =
          currentSelected !== null &&
          currentSelected !== undefined &&
          nextItems.some((item) => item.proposal?.proposalId === currentSelected);
        if (!selectionStillPresent) {
          const fallbackSelected = nextItems[0]?.proposal?.proposalId ?? null;
          if (!silent || fallbackSelected !== currentSelected) {
            onSelectProposalRef.current(fallbackSelected);
          }
        }
      } catch (error) {
        if (requestSeq !== requestSeqRef.current) {
          return;
        }
        if (!silent) {
          setItems([]);
          setCounts(null);
          setLoadError(describeError(error));
        }
      } finally {
        if (!silent && requestSeq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [rpc, listParams],
  );

  const prevRpcRef = useRef<InboxViewProps["rpc"] | null>(null);
  const prevListParamsRef = useRef<ProposalsListParams | null>(null);
  const prevReloadTokenRef = useRef<number>(reloadToken);
  const prevExternalRefreshNonceRef = useRef<number | undefined>(externalRefreshNonce);

  useEffect(() => {
    const rpcChanged = prevRpcRef.current !== rpc;
    const scopeChanged = prevListParamsRef.current !== listParams;
    const reloadChanged = prevReloadTokenRef.current !== reloadToken;
    const externalChanged =
      externalRefreshNonce !== undefined &&
      prevExternalRefreshNonceRef.current !== externalRefreshNonce;
    prevRpcRef.current = rpc;
    prevListParamsRef.current = listParams;
    prevReloadTokenRef.current = reloadToken;
    prevExternalRefreshNonceRef.current = externalRefreshNonce;

    if (rpcChanged || scopeChanged) {
      void loadProposals({ silent: false });
      return;
    }
    if (reloadChanged || externalChanged) {
      void loadProposals({ silent: true });
    }
  }, [loadProposals, rpc, listParams, reloadToken, externalRefreshNonce]);

  const activeItem = useMemo<InboxProposalItem | null>(() => {
    if (items.length === 0) {
      return null;
    }
    if (selectedProposalId !== null && selectedProposalId !== undefined) {
      const selected = items.find((item) => item.proposal?.proposalId === selectedProposalId);
      if (selected) {
        return selected;
      }
    }
    return items[0] ?? null;
  }, [items, selectedProposalId]);

  const activeProposalId = activeItem?.proposal.proposalId ?? null;
  const prevActiveIdRef = useRef<string | null>(activeProposalId);
  useEffect(() => {
    if (prevActiveIdRef.current !== activeProposalId) {
      prevActiveIdRef.current = activeProposalId;
      setOpenForm(CLOSED_FORM);
      setActionError(null);
    }
  }, [activeProposalId]);

  const pendingItem =
    activeItem !== null && activeItem.proposal.status === "pending" ? activeItem : null;

  const runReview = useCallback(
    async (
      review: ProposalReviewInput,
      noticeKey: InboxMessageKey,
      options?: { readonly forceNotice?: boolean },
    ) => {
      await withBusyProposals([review.proposalId], async () => {
        setActionError(null);
        if (!suppressInlineStatusNotice || lastDismissedCombined !== null) {
          setNotice(null);
        }
        setLastApprovedChangeId(null);
        try {
          const result = await rpc.reviewProposal({
            ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
              ? { workspacePath: scope.workspacePath }
              : {}),
            review,
          });
          // Optimistically remove the resolved proposal in one atomic pass instead of
          // morphing it into a transient resolved card and snapping it out on reload.
          removeProposalsOptimistically(new Set([result.proposal.proposalId]));
          setOpenForm(CLOSED_FORM);
          if (!suppressInlineStatusNotice || options?.forceNotice === true) {
            setNotice(tr(noticeKey));
            const changeId = result.changeId ?? result.approveReceipt?.changeId ?? null;
            if (review.decision !== "reject" && changeId !== null) {
              setLastApprovedChangeId(changeId);
            }
          }
          setReloadToken((value) => value + 1);
          try {
            await navigation.refreshWorkspaceStatus();
          } catch {
            // The shell renders its own Host-status banner; a failed refresh must not mask success.
          }
        } catch (error) {
          setActionError(`${tr("reviewErrorPrefix")} ${describeError(error)}`);
        }
      });
    },
    [
      lastDismissedCombined,
      navigation,
      removeProposalsOptimistically,
      rpc,
      scope.workspacePath,
      suppressInlineStatusNotice,
      tr,
      withBusyProposals,
    ],
  );

  const openAcceptConfirm = useCallback(() => {
    // Blind approval is blocked while the draft's base is stale (`D007`, `WOS-47`).
    if (pendingItem !== null && pendingItem.baseFreshness === "stale-base") {
      setNotice(null);
      setActionError(tr("staleProposalBlockedNotice"));
      return;
    }
    setActionError(null);
    setNotice(null);
    setOpenForm({ kind: "accept-confirm" });
  }, [pendingItem, tr]);

  const openEditForm = useCallback(() => {
    if (!pendingItem) {
      return;
    }
    setActionError(null);
    setNotice(null);
    setOpenForm({ kind: "edit", draft: pendingItem.proposal.proposedMarkdown });
  }, [pendingItem]);

  const openRejectForm = useCallback(() => {
    setActionError(null);
    setNotice(null);
    setOpenForm({ kind: "reject", reason: "" });
  }, []);

  const cancelForm = useCallback(() => {
    setOpenForm(CLOSED_FORM);
  }, []);

  const confirmAccept = useCallback(() => {
    if (!pendingItem) {
      return;
    }
    if (pendingItem.baseFreshness === "stale-base") {
      setOpenForm(CLOSED_FORM);
      setActionError(tr("staleProposalBlockedNotice"));
      return;
    }
    void runReview(
      {
        proposalId: pendingItem.proposal.proposalId,
        decision: "accept",
        reviewer: WIKIWEB_INBOX_REVIEWER,
      },
      "ratifiedNotice",
    );
  }, [pendingItem, runReview, tr]);

  const confirmReject = useCallback(() => {
    if (!pendingItem || openForm.kind !== "reject") {
      return;
    }
    const reason = openForm.reason.trim();
    if (reason.length === 0) {
      setActionError(tr("rejectReasonRequired"));
      return;
    }
    void runReview(
      {
        proposalId: pendingItem.proposal.proposalId,
        decision: "reject",
        reviewer: WIKIWEB_INBOX_REVIEWER,
        reason,
      },
      "rejectedNotice",
    );
  }, [pendingItem, openForm, runReview, tr]);

  const confirmEdit = useCallback(() => {
    if (!pendingItem || openForm.kind !== "edit") {
      return;
    }
    const draft = openForm.draft;
    if (draft.trim().length === 0) {
      setActionError(tr("editMarkdownRequired"));
      return;
    }
    void runReview(
      {
        proposalId: pendingItem.proposal.proposalId,
        decision: "edit-and-ratify",
        reviewer: WIKIWEB_INBOX_REVIEWER,
        editedMarkdown: draft,
        ...(pendingItem.baseFreshness === "stale-base"
          ? {
              expectedHeadSha256:
                (pendingItem as { readonly headContentSha256?: string | null }).headContentSha256 ??
                pendingItem.currentHeadSha256 ??
                null,
              resolution: "manual-combine" as const,
            }
          : {}),
      },
      "editedRatifiedNotice",
    );
  }, [pendingItem, openForm, runReview, tr]);

  const handleApproveDirectly = useCallback(
    async (item: InboxProposalItem) => {
      if (item.baseFreshness === "stale-base") {
        setNotice(null);
        setActionError(tr("staleProposalBlockedNotice"));
        return;
      }
      if (onApproveDirectly) {
        await withBusyProposals([item.proposal.proposalId], async () => {
          requestSeqRef.current += 1;
          setActionError(null);
          if (!suppressInlineStatusNotice || lastDismissedCombined !== null) {
            setNotice(null);
          }
          setLastDismissedCombined(null);
          try {
            await onApproveDirectly(item);
            removeProposalsOptimistically(new Set([item.proposal.proposalId]), {
              invalidateInFlight: externalRefreshNonce === undefined,
            });
            if (!suppressInlineStatusNotice) {
              setNotice(tr("directApprovedNotice"));
            }
            if (externalRefreshNonce === undefined) {
              setReloadToken((value) => value + 1);
            }
          } catch (error) {
            setActionError(`${tr("reviewErrorPrefix")} ${describeError(error)}`);
          }
        });
        return;
      }
      const rebaseStatus = (item as { readonly rebaseStatus?: string }).rebaseStatus;
      const headSha =
        (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
        item.currentHeadSha256 ??
        null;
      const isRebased = item.baseFreshness === "rebased" || rebaseStatus === "auto-rebased";
      await runReview(
        {
          proposalId: item.proposal.proposalId,
          decision: "accept",
          reviewer: WIKIWEB_INBOX_REVIEWER,
          approveDirectly: true,
          ...(isRebased ? { resolution: "rebased" as const, expectedHeadSha256: headSha } : {}),
        },
        "directApprovedNotice",
      );
    },
    [
      externalRefreshNonce,
      lastDismissedCombined,
      onApproveDirectly,
      removeProposalsOptimistically,
      runReview,
      suppressInlineStatusNotice,
      tr,
      withBusyProposals,
    ],
  );

  const handleKeepBoth = useCallback(
    async (item: InboxProposalItem) => {
      const headSha =
        (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
        item.currentHeadSha256 ??
        null;
      await runReview(
        {
          proposalId: item.proposal.proposalId,
          decision: "accept",
          reviewer: WIKIWEB_INBOX_REVIEWER,
          approveDirectly: true,
          resolution: "keep-both",
          expectedHeadSha256: headSha,
        },
        "directApprovedNotice",
      );
    },
    [runReview],
  );

  const handleApproveGroupAll = useCallback(
    async (group: InboxProposalGroup) => {
      const groupIds = group.items.map((entry) => entry.proposal.proposalId);
      await withBusyProposals(groupIds, async () => {
        requestSeqRef.current += 1;
        setActionError(null);
        if (!suppressInlineStatusNotice || lastDismissedCombined !== null) {
          setNotice(null);
        }
        setLastDismissedCombined(null);
        const approvedIds = new Set<string>();
        try {
          if (onApproveGroupAll) {
            await onApproveGroupAll(group);
            for (const id of groupIds) {
              approvedIds.add(id);
            }
            removeProposalsOptimistically(approvedIds, {
              invalidateInFlight: externalRefreshNonce === undefined,
            });
            if (!suppressInlineStatusNotice) {
              setNotice(tr("directApprovedNotice"));
            }
            if (externalRefreshNonce === undefined) {
              setReloadToken((value) => value + 1);
            }
            return;
          }
          for (const item of group.items) {
            if (onApproveDirectly) {
              await onApproveDirectly(item);
              approvedIds.add(item.proposal.proposalId);
              continue;
            }
            const rebaseStatus = (item as { readonly rebaseStatus?: string }).rebaseStatus;
            const headSha =
              (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
              item.currentHeadSha256 ??
              null;
            const isRebased = item.baseFreshness === "rebased" || rebaseStatus === "auto-rebased";
            await rpc.reviewProposal({
              ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
                ? { workspacePath: scope.workspacePath }
                : {}),
              review: {
                proposalId: item.proposal.proposalId,
                decision: "accept",
                reviewer: WIKIWEB_INBOX_REVIEWER,
                approveDirectly: true,
                ...(isRebased ? { resolution: "rebased" as const, expectedHeadSha256: headSha } : {}),
              },
            });
            approvedIds.add(item.proposal.proposalId);
          }
          removeProposalsOptimistically(approvedIds);
          if (!suppressInlineStatusNotice) {
            setNotice(tr("directApprovedNotice"));
          }
          if (!onApproveDirectly || externalRefreshNonce === undefined) {
            setReloadToken((value) => value + 1);
          }
          if (!onApproveDirectly) {
            try {
              await navigation.refreshWorkspaceStatus();
            } catch {
              // Shell status refresh failure never masks approval success.
            }
          }
        } catch (error) {
          if (approvedIds.size > 0) {
            removeProposalsOptimistically(approvedIds);
          }
          setActionError(`${tr("reviewErrorPrefix")} ${describeError(error)}`);
        }
      });
    },
    [
      externalRefreshNonce,
      lastDismissedCombined,
      navigation,
      onApproveDirectly,
      onApproveGroupAll,
      removeProposalsOptimistically,
      rpc,
      scope.workspacePath,
      suppressInlineStatusNotice,
      tr,
      withBusyProposals,
    ],
  );

  const handleQuickDismiss = useCallback(
    async (item: InboxProposalItem) => {
      const replacedCount = Array.isArray(item.proposal.replacesProposalIds)
        ? item.proposal.replacesProposalIds.length
        : 0;
      const rememberRestore = () => {
        setLastApprovedChangeId(null);
        setLastDismissedCombined(
          replacedCount > 0
            ? { proposalId: item.proposal.proposalId, replacedCount }
            : null,
        );
      };
      if (onQuickDismiss) {
        await withBusyProposals([item.proposal.proposalId], async () => {
          requestSeqRef.current += 1;
          setActionError(null);
          if (!suppressInlineStatusNotice || lastDismissedCombined !== null) {
            setNotice(null);
          }
          try {
            await onQuickDismiss(item);
            removeProposalsOptimistically(new Set([item.proposal.proposalId]), {
              invalidateInFlight: externalRefreshNonce === undefined,
            });
            rememberRestore();
            if (!suppressInlineStatusNotice || replacedCount > 0) {
              setNotice(tr("rejectedNotice"));
            }
            if (externalRefreshNonce === undefined) {
              setReloadToken((value) => value + 1);
            }
          } catch (error) {
            setActionError(`${tr("reviewErrorPrefix")} ${describeError(error)}`);
          }
        });
        return;
      }
      await runReview(
        {
          proposalId: item.proposal.proposalId,
          decision: "reject",
          reviewer: WIKIWEB_INBOX_REVIEWER,
          reason: INLINE_QUICK_DISMISS_REASON,
        },
        "rejectedNotice",
        { forceNotice: replacedCount > 0 },
      );
      rememberRestore();
    },
    [
      externalRefreshNonce,
      lastDismissedCombined,
      onQuickDismiss,
      removeProposalsOptimistically,
      runReview,
      suppressInlineStatusNotice,
      tr,
      withBusyProposals,
    ],
  );

  const handleRestoreSuperseded = useCallback(async () => {
    if (lastDismissedCombined === null) {
      return;
    }
    const target = lastDismissedCombined;
    await withBusyProposals([target.proposalId], async () => {
      setActionError(null);
      try {
        if (onRestoreSuperseded) {
          await onRestoreSuperseded(target.proposalId);
        } else if (typeof rpc.restoreSupersededProposals === "function") {
          await rpc.restoreSupersededProposals({
            ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
              ? { workspacePath: scope.workspacePath }
              : {}),
            combinedProposalId: target.proposalId,
            reviewer: WIKIWEB_INBOX_REVIEWER,
          });
        } else {
          return;
        }
        setLastDismissedCombined(null);
        setNotice(suppressInlineStatusNotice ? null : tr("combineRestoredNotice"));
        if (!onRestoreSuperseded || externalRefreshNonce === undefined) {
          setReloadToken((value) => value + 1);
        }
        if (!onRestoreSuperseded) {
          try {
            await navigation.refreshWorkspaceStatus();
          } catch {
            // Shell status refresh failure never masks restore success.
          }
        }
      } catch (error) {
        setActionError(`${tr("reviewErrorPrefix")} ${describeError(error)}`);
      }
    });
  }, [
    externalRefreshNonce,
    lastDismissedCombined,
    navigation,
    onRestoreSuperseded,
    rpc,
    scope.workspacePath,
    suppressInlineStatusNotice,
    tr,
    withBusyProposals,
  ]);

  const handleOpenGroupInDoc = useCallback(
    (group: InboxProposalGroup) => {
      const lead = group.items[0];
      if (!lead) {
        return;
      }
      if (typeof navigation.openInlineReview === "function") {
        navigation.openInlineReview(group.targetNodeId, lead.proposal.proposalId);
        return;
      }
      navigation.openAtlas(group.targetNodeId);
    },
    [navigation],
  );

  const handleUndoLastApproved = useCallback(async () => {
    if (lastApprovedChangeId === null) {
      return;
    }
    const changeId = lastApprovedChangeId;
    await withBusyProposals([`undo:${changeId}`], async () => {
      setActionError(null);
      try {
        if (onUndoChange) {
          await onUndoChange(changeId);
        } else if (typeof rpc.undoChange === "function") {
          await rpc.undoChange({
            ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
              ? { workspacePath: scope.workspacePath }
              : {}),
            changeId,
          });
        } else {
          return;
        }
        setLastApprovedChangeId(null);
        setNotice(suppressInlineStatusNotice ? null : tr("inlineUndoAppliedNotice"));
        if (!onUndoChange || externalRefreshNonce === undefined) {
          setReloadToken((value) => value + 1);
        }
        if (!onUndoChange) {
          try {
            await navigation.refreshWorkspaceStatus();
          } catch {
            // Shell status refresh failure never masks undo success.
          }
        }
      } catch (error) {
        setActionError(`${tr("recentUndoErrorPrefix")} ${describeError(error)}`);
      }
    });
  }, [
    externalRefreshNonce,
    lastApprovedChangeId,
    navigation,
    onUndoChange,
    rpc,
    scope.workspacePath,
    suppressInlineStatusNotice,
    tr,
    withBusyProposals,
  ]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (isTextEntryTarget(event.target as EventTarget | null)) {
        return;
      }
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const key = event.key;

      if (openForm.kind !== "closed") {
        if (key === "Escape") {
          cancelForm();
          event.preventDefault?.();
        }
        return;
      }

      const activeId = activeItem?.proposal.proposalId ?? null;
      const pending = pendingItem !== null;

      if (key === "j" || key === "k") {
        const nextId = stepProposalId(items, activeId, key === "j" ? 1 : -1);
        if (nextId !== null && nextId !== activeId) {
          onSelectProposal(nextId);
          event.preventDefault?.();
        }
        return;
      }
      if (!pending) {
        return;
      }
      if (key === "a") {
        openAcceptConfirm();
        event.preventDefault?.();
        return;
      }
      if (key === "e") {
        openEditForm();
        event.preventDefault?.();
        return;
      }
      if (key === "d" || key === "r") {
        openRejectForm();
        event.preventDefault?.();
      }
    },
    [
      activeItem,
      cancelForm,
      items,
      onSelectProposal,
      openAcceptConfirm,
      openEditForm,
      openForm.kind,
      openRejectForm,
      pendingItem,
    ],
  );

  // Document-level shortcuts keep `j`/`k`/approval keys working after the shell moves focus
  // outside the view; the root handler marks handled events via `preventDefault` to avoid doubling.
  useEffect(() => {
    if (typeof document === "undefined" || typeof document.addEventListener !== "function") {
      return;
    }
    const listener = (event: globalThis.KeyboardEvent): void => {
      handleKeyDown(event as unknown as ReactKeyboardEvent<HTMLElement>);
    };
    document.addEventListener("keydown", listener);
    return () => {
      document.removeEventListener("keydown", listener);
    };
  }, [handleKeyDown]);

  const canUndoNotice =
    lastApprovedChangeId !== null &&
    (onUndoChange !== undefined || typeof rpc.undoChange === "function");
  const canRestoreSupersededNotice =
    lastDismissedCombined !== null &&
    (onRestoreSuperseded !== undefined ||
      typeof rpc.restoreSupersededProposals === "function");
  const showRecentFooter = onOpenRecentChanges !== undefined || autoSavedTodayCount > 0;
  const pendingCount = counts?.pending ?? items.filter((i) => i.proposal.status === "pending").length;
  const pendingSubtitle =
    pendingCount === 0
      ? tr("inboxSubtitleCaughtUp")
      : pendingCount === 1
        ? tr("inboxSubtitlePendingOne")
        : tr("inboxSubtitlePendingMany", { count: pendingCount });

  return (
    <section
      className="ww-inbox"
      data-wikiweb-view="inbox"
      data-inbox-scope-mode={scope.mode}
      aria-label={tr("title")}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <header key="inbox-head" className="ww-inbox-queue-head">
        <div>
          <h2 className="ww-inbox-heading">{tr("title")}</h2>
          <p className="ww-inbox-subtitle" data-inbox-subtitle="true">
            {pendingSubtitle}
          </p>
        </div>
        {!loading && pendingCount === 0 ? (
          <span className="ww-inbox-caught-up" data-inbox-caught-up="true">
            {tr("inboxCaughtUpBadge")}
          </span>
        ) : null}
      </header>

      {notice !== null ? (
        <div key="inbox-notice" className="ww-inbox-notice" role="status" data-inbox-notice="true">
          <span>{notice}</span>
          {canUndoNotice ? (
            <button
              type="button"
              className="ww-btn ww-inbox-card-btn"
              data-action="undo-direct-approve"
              data-inbox-undo-toast="true"
              data-change-id={lastApprovedChangeId ?? undefined}
              disabled={submitting}
              onClick={() => {
                void handleUndoLastApproved();
              }}
            >
              {tr("directApprovedUndoAction")}
            </button>
          ) : null}
          {canRestoreSupersededNotice && lastDismissedCombined !== null ? (
            <button
              type="button"
              className="ww-btn ww-inbox-card-btn"
              data-action="restore-superseded-proposals"
              data-combined-proposal-id={lastDismissedCombined.proposalId}
              disabled={submitting}
              onClick={() => {
                void handleRestoreSuperseded();
              }}
            >
              {lastDismissedCombined.replacedCount === 1
                ? tr("combineRestoreEarlierOne")
                : tr("combineRestoreEarlierMany", {
                    count: lastDismissedCombined.replacedCount,
                  })}
            </button>
          ) : null}
        </div>
      ) : null}

      {actionError !== null ? (
        <div key="inbox-action-error" className="ww-inbox-error" role="alert" data-inbox-action-error="true">
          <span>{actionError}</span>
        </div>
      ) : null}

      {pendingItem !== null && openForm.kind === "accept-confirm" ? (
        <div
          key="inbox-confirm"
          className="ww-inbox-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-label={tr("acceptConfirmPrompt")}
          data-inbox-confirm="accept"
        >
          <p className="ww-inbox-confirm-prompt">{tr("acceptConfirmPrompt")}</p>
          <div className="ww-inbox-actions">
            <button
              type="button"
              className="ww-btn ww-btn-primary"
              data-action="confirm-accept"
              disabled={submitting}
              onClick={confirmAccept}
            >
              {submitting ? tr("submittingLabel") : tr("actionConfirmRatify")}
            </button>
            <button
              type="button"
              className="ww-btn"
              data-action="cancel-review"
              disabled={submitting}
              onClick={cancelForm}
            >
              {tr("actionCancel")}
            </button>
          </div>
        </div>
      ) : null}

      {pendingItem !== null && openForm.kind === "reject" ? (
        <div
          key="inbox-reject"
          className="ww-inbox-editor"
          role="group"
          aria-label={tr("rejectReasonLabel")}
          data-inbox-form="reject"
        >
          <p className="ww-inbox-confirm-prompt">{tr("rejectFormPrompt")}</p>
          <label className="ww-inbox-field">
            <span className="ww-inbox-field-label">{tr("rejectReasonLabel")}</span>
            <textarea
              className="ww-inbox-textarea ww-inbox-textarea-compact"
              data-inbox-reject-reason="true"
              placeholder={tr("rejectReasonPlaceholder")}
              value={openForm.reason}
              onChange={(event) => setOpenForm({ kind: "reject", reason: event.currentTarget.value })}
            />
          </label>
          <div className="ww-inbox-actions">
            <button
              type="button"
              className="ww-btn ww-btn-primary"
              data-action="confirm-reject"
              disabled={submitting || openForm.reason.trim().length === 0}
              onClick={confirmReject}
            >
              {submitting ? tr("submittingLabel") : tr("actionConfirmReject")}
            </button>
            <button
              type="button"
              className="ww-btn"
              data-action="cancel-review"
              disabled={submitting}
              onClick={cancelForm}
            >
              {tr("actionCancel")}
            </button>
          </div>
        </div>
      ) : null}

      {pendingItem !== null && openForm.kind === "edit" ? (
        <div
          key="inbox-edit"
          className="ww-inbox-editor"
          role="group"
          aria-label={tr("editMarkdownLabel")}
          data-inbox-form="edit"
        >
          <p className="ww-inbox-confirm-prompt">{tr("editMarkdownHint")}</p>
          <label className="ww-inbox-field">
            <span className="ww-inbox-field-label">{tr("editMarkdownLabel")}</span>
            <textarea
              className="ww-inbox-textarea"
              data-inbox-edit-draft="true"
              placeholder={tr("editMarkdownPlaceholder")}
              value={openForm.draft}
              onChange={(event) => setOpenForm({ kind: "edit", draft: event.currentTarget.value })}
            />
          </label>
          <div className="ww-inbox-actions">
            <button
              type="button"
              className="ww-btn ww-btn-primary"
              data-action="confirm-edit-ratify"
              disabled={submitting || openForm.draft.trim().length === 0}
              onClick={confirmEdit}
            >
              {submitting ? tr("submittingLabel") : tr("actionRatifyEdited")}
            </button>
            <button
              type="button"
              className="ww-btn"
              data-action="cancel-review"
              disabled={submitting}
              onClick={cancelForm}
            >
              {tr("actionCancel")}
            </button>
          </div>
        </div>
      ) : null}

      <ProposalQueue
        key="inbox-queue"
        items={items}
        activeProposalId={activeProposalId}
        catalogIndex={catalogIndex}
        locale={locale}
        loading={loading}
        error={loadError}
        t={tr}
        navigation={navigation}
        submitting={false}
        submittingProposalIds={busyProposalIds}
        onSelect={onSelectProposal}
        onApproveDirectly={(item) => {
          void handleApproveDirectly(item);
        }}
        onApproveGroupAll={(group) => {
          void handleApproveGroupAll(group);
        }}
        onKeepBoth={(item) => {
          void handleKeepBoth(item);
        }}
        onQuickDismiss={(item) => {
          void handleQuickDismiss(item);
        }}
        {...(onEditCombine
          ? {
              onEditCombine: (item: InboxProposalItem) => {
                void onEditCombine(item);
              },
            }
          : {
              onEditCombine: (item: InboxProposalItem) => {
                onSelectProposal(item.proposal.proposalId);
                const keepBoth = (item as { readonly keepBothMarkdown?: string | null })
                  .keepBothMarkdown;
                setOpenForm({
                  kind: "edit",
                  draft:
                    typeof keepBoth === "string" && keepBoth.trim().length > 0
                      ? keepBoth
                      : item.proposal.proposedMarkdown,
                });
              },
            })}
        {...(onDraftCombined ? { onDraftCombined } : {})}
        combineMode={combineMode}
        {...(copyText !== undefined ? { copyText } : {})}
        {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
        onOpenGroupInDoc={handleOpenGroupInDoc}
      />

      {showRecentFooter ? (
        <footer key="inbox-footer" className="ww-inbox-recent-footer" data-inbox-recent-footer="true">
          <button
            type="button"
            className="ww-inbox-recent-footer-link"
            data-action="open-recent-changes"
            disabled={!onOpenRecentChanges}
            onClick={() => onOpenRecentChanges?.()}
          >
            {autoSavedTodayCount === 1
              ? tr("recentFooterWithCountOne")
              : autoSavedTodayCount > 1
                ? tr("recentFooterWithCountMany", { count: autoSavedTodayCount })
                : tr("recentFooterLinkOnly")}
          </button>
        </footer>
      ) : null}
    </section>
  );
}

export default InboxView;
