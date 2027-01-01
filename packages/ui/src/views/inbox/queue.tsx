/**
 * Presentational Review Queue & Editorial Cards (`src/client/views/inbox/queue.tsx` — `WOS-7`, `WOS-23`, `WOS-151`).
 *
 * Implements `wiki/specs/spec-human-ui-and-reading-ergonomics.md`:
 * - Leads each queue card with a plain-English reason pill, calm origin attribution, and
 *   the target's human title resolved via `resolveNodeTitle` / `# Heading`.
 * - Groups overlapping pending drafts targeting the same document (`groupKey` / `targetNodeId`).
 */

import { useEffect, useRef, useState, type JSX } from "react";
import type {
  InboxProposalItem,
  NodeTitleIndex,
  WikiWebNavigationActions,
} from "../../contracts.js";
import {
  copyTextToClipboard,
  type HostCopyTextFn,
} from "../../design-system/clipboard.js";
import { RichMarkdownArticle } from "../../design-system/index.js";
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

/** Default page size requested from `proposals.list` (server clamps to its own ceiling). */
export const INBOX_LIST_LIMIT = 100;

export type InboxCombineMode = "ai" | "direct-chat" | "manual-prompt";

export type InboxCombineOutcome =
  | { readonly kind: "ai-combined"; readonly supersededCount: number }
  | { readonly kind: "chat-started"; readonly draftCount: number; readonly projectName: string }
  | {
      readonly kind: "manual-prompt";
      readonly copyablePrompt: string;
      readonly draftCount: number;
      readonly projectName: string;
    }
  | { readonly kind: "error"; readonly message: string };

const COMBINE_COPY_RESET_MS = 1800;

function isConflictingPendingItem(entry: InboxProposalItem): boolean {
  if (entry.proposal.status !== "pending") {
    return false;
  }
  const rs = (entry as { readonly rebaseStatus?: string }).rebaseStatus;
  return (
    entry.baseFreshness === "stale-base" ||
    rs === "conflict" ||
    rs === "missing-ancestor" ||
    entry.briefV2?.reasonPill === "team-conflict"
  );
}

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
  /** All pending conflicting items targeting the same document (bundled on combine). */
  readonly siblingConflictingItems?: readonly InboxProposalItem[];
  /** Controls mode-aware combine label (`✦ Combine with AI` vs `✦ Combine in chat`). */
  readonly combineMode?: InboxCombineMode;
  readonly copyText?: HostCopyTextFn;
  readonly preferHostCopyFirst?: boolean;
  readonly onSelect: (proposalId: string) => void;
  readonly onApproveDirectly?: (item: InboxProposalItem) => void;
  readonly onQuickDismiss?: (item: InboxProposalItem) => void;
  readonly onKeepBoth?: (item: InboxProposalItem) => void;
  readonly onEditCombine?: (item: InboxProposalItem) => void;
  readonly onDraftCombined?: (
    item: InboxProposalItem,
    siblingConflictingItems?: readonly InboxProposalItem[],
  ) => void | InboxCombineOutcome | Promise<void | InboxCombineOutcome>;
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
  siblingConflictingItems,
  combineMode = "manual-prompt",
  copyText,
  preferHostCopyFirst = false,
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
  const [combining, setCombining] = useState<boolean>(false);
  const [combineOutcome, setCombineOutcome] = useState<InboxCombineOutcome | null>(null);
  const [combinePromptOpen, setCombinePromptOpen] = useState<boolean>(false);
  const [combineCopied, setCombineCopied] = useState<boolean>(false);
  const combinePreRef = useRef<HTMLPreElement | null>(null);
  const combineCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (combineCopyTimerRef.current !== null) {
        clearTimeout(combineCopyTimerRef.current);
        combineCopyTimerRef.current = null;
      }
    };
  }, []);

  const handleCombineClick = (): void => {
    if (!onDraftCombined || combining) {
      return;
    }
    setCombining(true);
    setCombineOutcome(null);
    setCombinePromptOpen(false);
    setCombineCopied(false);
    void (async () => {
      try {
        const result = await Promise.resolve(onDraftCombined(item, siblingConflictingItems));
        if (!mountedRef.current) {
          return;
        }
        if (result !== undefined && result !== null) {
          if (result.kind === "ai-combined") {
            setCombineOutcome(null);
          } else {
            setCombineOutcome(result);
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          setCombineOutcome({
            kind: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        if (mountedRef.current) {
          setCombining(false);
        }
      }
    })();
  };

  const handleCopyCombinePrompt = (): void => {
    if (combineOutcome?.kind !== "manual-prompt") {
      return;
    }
    void copyTextToClipboard(combineOutcome.copyablePrompt, {
      hostCopyText: copyText,
      preferHostFirst: preferHostCopyFirst,
      fallbackSelectElement: combinePreRef.current,
    }).then((copied) => {
      if (!mountedRef.current || !copied) {
        return;
      }
      setCombineCopied(true);
      if (combineCopyTimerRef.current !== null) {
        clearTimeout(combineCopyTimerRef.current);
      }
      combineCopyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setCombineCopied(false);
        }
      }, COMBINE_COPY_RESET_MS);
    });
  };

  const combineButtonLabel = combining
    ? t("combineRunningLabel")
    : combineMode === "ai"
      ? t("combineWithAiAction")
      : t("combineInChatAction");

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
        key="card-main"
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
            {Array.isArray(proposal.replacesProposalIds) &&
            proposal.replacesProposalIds.length > 0 ? (
              <>
                <span className="ww-inbox-meta-sep" aria-hidden="true">·</span>
                <span
                  className="ww-inbox-replaces-meta"
                  data-inbox-replaces-count={proposal.replacesProposalIds.length}
                >
                  {proposal.replacesProposalIds.length === 1
                    ? t("combineReplacesEarlierOne")
                    : t("combineReplacesEarlierMany", {
                        count: proposal.replacesProposalIds.length,
                      })}
                </span>
              </>
            ) : null}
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
          key="card-stale"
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
          key="card-keepboth"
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
          key="card-actions"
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
                    data-combine-mode={combineMode}
                    disabled={submitting || combining}
                    onClick={handleCombineClick}
                  >
                    {combineButtonLabel}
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
                  data-combine-mode={combineMode}
                  disabled={submitting || combining}
                  onClick={handleCombineClick}
                >
                  {combineButtonLabel}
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

      {combineOutcome?.kind === "manual-prompt" ? (
        <div
          key="card-combine-manual"
          className="ww-inbox-combine-tray"
          role="region"
          data-inbox-combine-tray={proposal.proposalId}
        >
          <div className="ww-inbox-combine-row">
            <div className="ww-inbox-combine-copy-group">
              <p className="ww-inbox-combine-title">
                {combineOutcome.draftCount > 1
                  ? t("combineTrayTitleMany", { count: combineOutcome.draftCount })
                  : t("combineTrayTitleOne")}
              </p>
              <p className="ww-inbox-combine-body">
                {t("combineTrayBody", { project: combineOutcome.projectName })}
              </p>
            </div>
            <div className="ww-inbox-combine-actions">
              <button
                type="button"
                className="ww-btn ww-btn-primary ww-inbox-card-btn"
                data-action="copy-combine-prompt"
                data-proposal-id={proposal.proposalId}
                onClick={handleCopyCombinePrompt}
              >
                {combineCopied ? t("combineCopiedAction") : t("combineCopyPromptAction")}
              </button>
              <button
                type="button"
                className="ww-btn ww-inbox-card-btn"
                data-action="toggle-combine-prompt"
                aria-expanded={combinePromptOpen ? "true" : "false"}
                onClick={() => setCombinePromptOpen((open) => !open)}
              >
                {combinePromptOpen
                  ? t("combineHidePromptAction")
                  : t("combineViewPromptAction")}
              </button>
              <button
                type="button"
                className="ww-btn ww-btn-ghost ww-inbox-card-btn"
                data-action="dismiss-combine-tray"
                aria-label={t("combineDismissTrayAria")}
                onClick={() => {
                  setCombineOutcome(null);
                  setCombinePromptOpen(false);
                  setCombineCopied(false);
                }}
              >
                ×
              </button>
            </div>
          </div>
          {combinePromptOpen ? (
            <pre
              ref={combinePreRef}
              className="ww-inbox-combine-pre"
              data-inbox-combine-prompt={proposal.proposalId}
            >
              {combineOutcome.copyablePrompt}
            </pre>
          ) : null}
        </div>
      ) : null}

      {combineOutcome?.kind === "chat-started" ? (
        <div
          key="card-combine-chat"
          className="ww-inbox-combine-status"
          role="status"
          data-inbox-combine-status="chat-started"
        >
          <span>
            {combineOutcome.draftCount > 1
              ? t("combineChatStartedMany", {
                  count: combineOutcome.draftCount,
                  project: combineOutcome.projectName,
                })
              : t("combineChatStartedOne", { project: combineOutcome.projectName })}
          </span>
          <button
            type="button"
            className="ww-btn ww-btn-ghost ww-inbox-card-btn"
            data-action="dismiss-combine-status"
            aria-label={t("combineDismissTrayAria")}
            onClick={() => setCombineOutcome(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      {combineOutcome?.kind === "error" ? (
        <div
          key="card-combine-error"
          className="ww-inbox-combine-status"
          role="alert"
          data-inbox-combine-status="error"
        >
          <span>{combineOutcome.message}</span>
          <button
            type="button"
            className="ww-btn ww-btn-ghost ww-inbox-card-btn"
            data-action="dismiss-combine-status"
            aria-label={t("combineDismissTrayAria")}
            onClick={() => setCombineOutcome(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      {previewOpen ? (
        <div
          key="card-diff-preview"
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
  /** Per-proposal in-flight set so acting on one card never dims unrelated cards. */
  readonly submittingProposalIds?: ReadonlySet<string>;
  readonly onSelect: (proposalId: string) => void;
  readonly onApproveDirectly?: (item: InboxProposalItem) => void;
  readonly onApproveGroupAll?: (group: InboxProposalGroup) => void;
  readonly onQuickDismiss?: (item: InboxProposalItem) => void;
  readonly onKeepBoth?: (item: InboxProposalItem) => void;
  readonly onEditCombine?: (item: InboxProposalItem) => void;
  readonly onDraftCombined?: (
    item: InboxProposalItem,
    siblingConflictingItems?: readonly InboxProposalItem[],
  ) => void | InboxCombineOutcome | Promise<void | InboxCombineOutcome>;
  readonly combineMode?: InboxCombineMode;
  readonly copyText?: HostCopyTextFn;
  readonly preferHostCopyFirst?: boolean;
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
  submittingProposalIds,
  onSelect,
  onApproveDirectly,
  onApproveGroupAll,
  onQuickDismiss,
  onKeepBoth,
  onEditCombine,
  onDraftCombined,
  combineMode = "manual-prompt",
  copyText,
  preferHostCopyFirst = false,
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
      <ul key="inbox-cards" className="ww-inbox-cards" data-inbox-queue="true">
        {groups.map((group) => {
          if (group.items.length === 1) {
            const single = group.items[0]!;
            const cardSubmitting =
              submitting || Boolean(submittingProposalIds?.has(single.proposal.proposalId));
            return (
              <ProposalQueueCard
                key={single.proposal.proposalId}
                item={single}
                active={single.proposal.proposalId === activeProposalId}
                {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                locale={locale}
                t={t}
                {...(navigation !== undefined ? { navigation } : {})}
                submitting={cardSubmitting}
                combineMode={combineMode}
                {...(copyText !== undefined ? { copyText } : {})}
                {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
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
          const groupSubmitting =
            submitting ||
            group.items.some((entry) => Boolean(submittingProposalIds?.has(entry.proposal.proposalId)));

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
                      disabled={groupSubmitting}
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
                {(() => {
                  const groupConflicting = group.items.filter(isConflictingPendingItem);
                  return group.items.map((item) => {
                    const rowSubmitting =
                      submitting || Boolean(submittingProposalIds?.has(item.proposal.proposalId));
                    return (
                      <ProposalQueueCard
                        key={item.proposal.proposalId}
                        item={item}
                        active={item.proposal.proposalId === activeProposalId}
                        {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                        locale={locale}
                        t={t}
                        {...(navigation !== undefined ? { navigation } : {})}
                        submitting={rowSubmitting}
                        grouped={true}
                        siblingConflictingItems={
                          groupConflicting.length > 0 ? groupConflicting : [item]
                        }
                        combineMode={combineMode}
                        {...(copyText !== undefined ? { copyText } : {})}
                        {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
                        onSelect={onSelect}
                        {...(onApproveDirectly !== undefined ? { onApproveDirectly } : {})}
                        {...(onQuickDismiss !== undefined ? { onQuickDismiss } : {})}
                        {...(onKeepBoth !== undefined ? { onKeepBoth } : {})}
                        {...(onEditCombine !== undefined ? { onEditCombine } : {})}
                        {...(onDraftCombined !== undefined ? { onDraftCombined } : {})}
                      />
                    );
                  });
                })()}
              </div>
            </li>
          );
        })}
      </ul>
      {items.length >= INBOX_LIST_LIMIT ? (
        <p key="inbox-queue-limited" className="ww-inbox-hint" data-inbox-queue-limited="true" aria-live="polite">
          {t("queueLimitedHint", { count: INBOX_LIST_LIMIT })}
        </p>
      ) : null}
    </>
  );
}
