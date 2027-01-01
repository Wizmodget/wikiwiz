/**
 * In-Place Proposal Diff Hunk Reviewer (`src/client/views/inbox/inline-hunks.tsx` — `WOS-28`, `D005`).
 *
 * Retires the standalone three-pane Review Queue as the primary certification destination: staged
 * Harvester / Gardener proposals render as calm hunks **inside the target article** mounted through
 * `AtlasReaderPane`'s `renderInlineProposals` slot (`InlineProposalSlotProps`, `WOS-27` / `WOS-31`).
 *
 * Behaviour locked by `D005` §3 and `spec-human-ui-and-reading-ergonomics`:
 * - **Header bar** with plain-English source attribution (*Proposed overnight · Daily Harvester*,
 *   *Proposed · Weekly Gardener*, *Session draft*) plus compact `Certify change · ⌘↵` / `Edit` /
 *   `Dismiss` actions.
 * - **Word-level inline diff** (`diffProse` in `./diff.ts`): paragraph context stays readable while
 *   exact removed words render as `<del>` and added words as `<ins>`; frontmatter changes collapse
 *   into clean human property delta pills (`Delivery: In progress → Shipped`) with zero raw YAML.
 * - **Net-new `create-node` draft mode** renders the full proposed article via `RichMarkdownArticle`
 *   behind a `Certify new document · ⌘↵` | `Edit draft` | `Dismiss` bar.
 * - **Confirm morph:** certifying calls `rpc.reviewProposal({ decision: "accept" })` and morphs the
 *   same card in place into `✓ Certified in place · Undo ⌘Z` (no layout jump, no modal).
 * - **Undo ⌘Z** re-stages the pre-certification canonical Markdown through `atlas.saveNode` in
 *   `"stage-proposal"` mode, so `D003` human ratification is never bypassed by an undo.
 *
 * `.wikiwiz/telemetry.sqlite` meta-learning feedback survives untouched: `Edit` sends
 * `"edit-and-ratify"` with the edited Markdown and `Dismiss` sends `"reject"` with a one-line reason.
 */

import {
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { WikiWizTranslateFn } from "../../contracts.js";
import type {
  AtlasSaveNodeParams,
  DeliveryState,
  InboxProposalItem,
  NodeCatalogItem,
  ProposalReviewDecision,
  ProposalReviewInput,
  ProposalTargetNodeSnapshot,
  StagedProposalRecord,
} from "../../contracts.js";
import { stripCaptureProvenanceFooter } from "@wikiwiz/runtime/proposal-brief";
import { WikiWizRpcClientError } from "../../contracts.js";
import type {
  InlineProposalMutationEvent,
  InlineProposalSlotProps,
  NodeTitleIndex,
  StaleProposalRebaseHandoff,
  WikiWebNavigationActions,
  WysiwygDraftMarkdownEditorSlotProps,
} from "../../contracts.js";
import {
  CertificationBadge,
  DeliveryBadge,
  formatNodeTypeLabel,
  isImeComposingEvent,
  RichMarkdownArticle,
  toneClassName,
} from "../../design-system/index.js";
import {
  parseFrontmatter,
  parseProposedDelivery,
  resolveProposalBriefV2,
  resolveProposalSectionAnchorId,
  summarizeHumanPropertyDeltas,
} from "./diff.js";
import {
  formatEditorialActionLabel,
  localizeBriefOriginLabel,
  resolveProposalHumanTitle,
} from "./labels.js";
import { createInboxTranslate, type InboxTranslateFn } from "./messages.js";
import { ProvenanceRefList } from "./provenance.js";
import {
  buildKeepBothFallbackMarkdown,
  isDuplicateSummaryProse,
  ProposalChangeSummary,
  ProposalComparison,
  ProposalProposedProse,
  ProposalReasonPillBadge,
  ProposalStaleBanner,
} from "./readable.js";

/**
 * Reviewer identity recorded on `proposal_review_events` for in-article certification.
 * Mirrors `WIKIWEB_INBOX_REVIEWER` so both review surfaces attribute to the same local reviewer.
 */
export const WIKIWEB_INLINE_REVIEWER = "wikiweb-human";

/** Author recorded on the re-staged proposal produced by `Undo ⌘Z`. */
export const WIKIWEB_INLINE_UNDO_AUTHOR = "wikiweb-inline-undo";

/** Concise default reason recorded on 1-click inline dismissals of fresh drafts. */
export const INLINE_QUICK_DISMISS_REASON = "Dismissed inline." as const;

/** Automatic reason recorded when dismissing a `stale-base` draft. */
export const INLINE_STALE_DISMISS_REASON =
  "Dismissed outdated draft (written against an older document revision)." as const;

/** Session-scoped undo snapshot captured the moment a hunk is approved in place. */
export interface InlineUndoRecord {
  readonly proposal: StagedProposalRecord;
  /** Canonical target snapshot *before* approval — `null` only for net-new docs. */
  readonly currentTargetNode: ProposalTargetNodeSnapshot | null;
  /** Markdown that was actually applied (proposal body, or the edited draft). */
  readonly appliedMarkdown: string;
  readonly decision: ProposalReviewDecision;
  /** Matching `recent_changes.change_id` for `D018`/`D019` real 1-click Undo when supported by host. */
  readonly changeId?: string | null;
}

export type InlineHunkPhase =
  | { readonly kind: "review" }
  | { readonly kind: "edit"; readonly draft: string }
  | { readonly kind: "dismiss"; readonly reason: string }
  | { readonly kind: "certified"; readonly undo: InlineUndoRecord | null }
  | {
      readonly kind: "dismissed";
      readonly stale?: boolean;
      readonly noteSaved?: boolean;
    }
  | { readonly kind: "undone"; readonly realUndo?: boolean };

export const INLINE_REVIEW_PHASE: InlineHunkPhase = { kind: "review" };

export interface SelectInlineProposalsOptions {
  /**
   * Optional Sprint 3 section-anchor filter (`WOS-39`):
   * - `undefined`: return all pending proposals for `targetNodeId`
   * - `null`: return only top-of-article / frontmatter-only / pre-heading / net-new proposals
   * - `"sec-..."`: return only `patch-node` proposals anchored to that `##` section
   */
  readonly sectionAnchorId?: string | null;
  readonly canonicalMarkdown?: string | null;
}

/** Pending proposals whose staged target is `targetNodeId` (and optional `sectionAnchorId`), order-preserved. */
export function selectInlineProposals(
  items: readonly InboxProposalItem[],
  targetNodeId: string,
  options?: SelectInlineProposalsOptions,
): readonly InboxProposalItem[] {
  const pending = items.filter(
    (item) =>
      item.proposal.targetNodeId === targetNodeId && item.proposal.status === "pending",
  );
  if (options?.sectionAnchorId === undefined) {
    return pending;
  }
  return pending.filter(
    (item) =>
      resolveProposalSectionAnchorId(item, options.canonicalMarkdown) ===
      options.sectionAnchorId,
  );
}

function describeError(error: unknown): string {
  return error instanceof WikiWizRpcClientError
    ? error.message
    : error instanceof Error
      ? error.message
      : String(error);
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

function isCreateDraft(item: InboxProposalItem): boolean {
  return item.proposal.operation === "create-node" && item.currentTargetNode === null;
}

// ============================================================================
// Card pieces
// ============================================================================

export interface InlineHunkActionsProps {
  readonly isCreate: boolean;
  /** `true` when `proposal.baseFreshness === "stale-base"` — blind certification is blocked. */
  readonly stale?: boolean;
  readonly submitting: boolean;
  readonly t: InboxTranslateFn;
  readonly onCertify: () => void;
  readonly onEdit: () => void;
  readonly onDismiss: () => void;
}

/**
 * Compact certification bar: two quiet secondary actions, one primary calm action.
 *
 * A `stale-base` draft keeps the primary action visible but disabled (`WOS-47`) and omits duplicate
 * secondary header buttons because `ProposalStaleBanner` right below presents the two explicit
 * outdated-draft escape hatches (`Dismiss outdated draft` and `Edit against current doc`).
 */
export function InlineHunkActions({
  isCreate,
  stale = false,
  submitting,
  t,
  onCertify,
  onEdit,
  onDismiss,
}: InlineHunkActionsProps): JSX.Element {
  return (
    <div className="ww-inline-hunk-actions">
      <button
        type="button"
        className="ww-btn ww-btn-primary ww-inline-hunk-certify"
        data-action="inline-certify"
        data-inline-certify-disabled={stale ? "true" : undefined}
        disabled={submitting || stale}
        aria-disabled={stale}
        title={stale ? t("staleProposalBlockedNotice") : undefined}
        onClick={stale ? undefined : onCertify}
      >
        <span>{isCreate ? t("inlineCertifyNewAction") : t("inlineCertifyAction")}</span>
        <kbd className="ww-inline-hunk-kbd" aria-hidden="true">
          {t("inlineCertifyShortcut")}
        </kbd>
      </button>
      {!stale ? (
        <>
          <button
            type="button"
            className="ww-btn"
            data-action="inline-edit"
            disabled={submitting}
            onClick={onEdit}
          >
            {isCreate ? t("inlineEditDraftAction") : t("inlineEditAction")}
          </button>
          <button
            type="button"
            className="ww-btn"
            data-action="inline-dismiss"
            disabled={submitting}
            onClick={onDismiss}
          >
            {t("inlineDismissAction")}
          </button>
        </>
      ) : null}
    </div>
  );
}

export interface InlineProseDiffProps {
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  readonly catalogIndex?: NodeTitleIndex;
  readonly t: InboxTranslateFn;
}

/**
 * Readable proposal prose (`WOS-47`).
 *
 * Retains the historical export name for shell compatibility, but no longer interleaves
 * `<del>` / `<ins>` word runs across rewritten paragraphs: `ProposalProposedProse` renders clean
 * typography by default and keeps inline highlights only for tiny, otherwise-identical paragraphs
 * (`D007` / `MAX_INLINE_WORD_DIFF_RATIO`).
 */
export function InlineProseDiff({
  beforeMarkdown,
  afterMarkdown,
  catalogIndex,
  t,
}: InlineProseDiffProps): JSX.Element {
  return (
    <ProposalProposedProse
      beforeMarkdown={beforeMarkdown}
      afterMarkdown={afterMarkdown}
      {...(catalogIndex !== undefined ? { catalogIndex } : {})}
      t={t}
    />
  );
}

export interface InlinePropertyDeltasProps {
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  readonly isCreate: boolean;
  readonly catalogIndex?: NodeTitleIndex;
  readonly t: InboxTranslateFn;
}

/** Frontmatter changes as human pills (`Delivery: In progress → Shipped`), never raw YAML. */
export function InlinePropertyDeltas({
  beforeMarkdown,
  afterMarkdown,
  isCreate,
  catalogIndex,
  t,
}: InlinePropertyDeltasProps): JSX.Element | null {
  const deltas = useMemo(() => {
    const before = parseFrontmatter(beforeMarkdown);
    const after = parseFrontmatter(afterMarkdown);
    return summarizeHumanPropertyDeltas(before, after, {
      isCreate,
      ...(catalogIndex !== undefined ? { catalogIndex } : {}),
    });
  }, [beforeMarkdown, afterMarkdown, isCreate, catalogIndex]);

  if (deltas.length === 0) {
    return null;
  }

  return (
    <section className="ww-inline-hunk-properties" aria-label={t("frontmatterHeading")}>
      <div className="ww-inline-hunk-delta-list" role="list" data-inline-property-deltas="true">
        {deltas.map((delta) => (
          <span
            key={delta.key}
            role="listitem"
            className={`${toneClassName(delta.tone)} ww-inline-hunk-delta`}
            data-inline-property={`${delta.kind}:${delta.key}`}
          >
            {delta.summary}
          </span>
        ))}
      </div>
    </section>
  );
}

export interface InlineHunkEditFormProps {
  readonly draft: string;
  readonly submitting: boolean;
  readonly t: InboxTranslateFn;
  readonly rawTranslate?: WikiWizTranslateFn;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly renderDraftEditor?: (props: WysiwygDraftMarkdownEditorSlotProps) => ReactNode;
  readonly onDraftChange: (draft: string) => void;
  readonly onCancel: () => void;
  readonly onRatify: () => void;
}

/** Inline Markdown / WYSIWYG editor (`WOS-39` / `WOS-40`) with live preview fallback. */
export function InlineHunkEditForm({
  draft,
  submitting,
  t,
  rawTranslate,
  catalogItems,
  catalogIndex,
  renderDraftEditor,
  onDraftChange,
  onCancel,
  onRatify,
}: InlineHunkEditFormProps): JSX.Element {
  const previewBody = useMemo(() => parseFrontmatter(draft).body, [draft]);
  const empty = draft.trim().length === 0;

  return (
    <div className="ww-inline-hunk-editor" role="group" aria-label={t("inlineEditHeading")}>
      {renderDraftEditor ? (
        <div className="ww-inline-hunk-wysiwyg" data-inline-edit-wysiwyg="true">
          {renderDraftEditor({
            markdown: draft,
            onChangeMarkdown: onDraftChange,
            ...(catalogItems !== undefined ? { catalogItems } : {}),
            ...(catalogIndex !== undefined ? { catalogIndex } : {}),
            readOnly: submitting,
            ...(rawTranslate !== undefined ? { t: rawTranslate } : {}),
          })}
        </div>
      ) : (
        <>
          <label className="ww-inline-hunk-field">
            <span className="ww-inline-hunk-field-label">{t("inlineEditHeading")}</span>
            <textarea
              className="ww-inbox-textarea ww-inline-hunk-textarea"
              data-inline-edit-draft="true"
              value={draft}
              onChange={(event) => onDraftChange(event.currentTarget.value)}
            />
          </label>

          <div className="ww-inline-hunk-preview" data-inline-edit-preview="true">
            <span className="ww-inline-hunk-field-label">{t("inlineEditLivePreview")}</span>
            {previewBody.trim().length > 0 ? (
              <RichMarkdownArticle
                markdown={previewBody}
                {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                stripLeadingH1={true}
              />
            ) : (
              <p className="ww-inline-hunk-muted">{t("previewEmptyBody")}</p>
            )}
          </div>
        </>
      )}

      <div className="ww-inline-hunk-actions">
        <button
          type="button"
          className="ww-btn ww-btn-primary"
          data-action="inline-ratify-edited"
          disabled={submitting || empty}
          onClick={onRatify}
        >
          {submitting ? t("inlineSubmitting") : t("inlineRatifyEdited")}
        </button>
        <button
          type="button"
          className="ww-btn"
          data-action="inline-cancel"
          disabled={submitting}
          onClick={onCancel}
        >
          {t("inlineCancelAction")}
        </button>
      </div>
    </div>
  );
}

export interface InlineHunkDismissFormProps {
  readonly reason: string;
  readonly submitting: boolean;
  readonly t: InboxTranslateFn;
  readonly onReasonChange: (reason: string) => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/** Optional post-dismiss one-line note so Sweeper can learn why a draft missed the mark. */
export function InlineHunkDismissForm({
  reason,
  submitting,
  t,
  onReasonChange,
  onCancel,
  onConfirm,
}: InlineHunkDismissFormProps): JSX.Element {
  const empty = reason.trim().length === 0;

  return (
    <div className="ww-inline-hunk-editor" role="group" aria-label={t("inlineDismissHeading")}>
      <label className="ww-inline-hunk-field">
        <span className="ww-inline-hunk-field-label">{t("inlineDismissHeading")}</span>
        <input
          type="text"
          className="ww-inline-hunk-input"
          data-inline-dismiss-reason="true"
          placeholder={t("inlineDismissPlaceholder")}
          value={reason}
          onChange={(event) => onReasonChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (isImeComposingEvent(event)) {
              return;
            }
            if (event.key === "Enter" && !empty && !submitting) {
              event.preventDefault?.();
              onConfirm();
              return;
            }
            if (event.key === "Escape" && !submitting) {
              event.preventDefault?.();
              onCancel();
            }
          }}
        />
      </label>

      <div className="ww-inline-hunk-actions">
        <button
          type="button"
          className="ww-btn ww-btn-primary"
          data-action="inline-confirm-dismiss"
          disabled={submitting || empty}
          onClick={onConfirm}
        >
          {submitting ? t("inlineSubmitting") : t("inlineDismissConfirm")}
        </button>
        <button
          type="button"
          className="ww-btn"
          data-action="inline-cancel"
          disabled={submitting}
          onClick={onCancel}
        >
          {t("inlineCancelAction")}
        </button>
      </div>
    </div>
  );
}

/** Calm green confirmation row the card morphs into after certification. */
export function InlineHunkConfirmation({
  undoAvailable,
  undoTooltip,
  submitting,
  t,
  onUndo,
}: {
  readonly undoAvailable: boolean;
  readonly undoTooltip?: string;
  readonly submitting: boolean;
  readonly t: InboxTranslateFn;
  readonly onUndo: () => void;
}): JSX.Element {
  return (
    <div className="ww-inline-hunk-confirm" role="status" data-inline-certified="true">
      <span className="ww-inline-hunk-confirm-text" data-inline-certified-row="true">
        {t("inlineCertifiedRow")}
      </span>
      {undoAvailable ? (
        <span className="ww-inline-hunk-confirm-undo">
          <span className="ww-inline-hunk-confirm-sep" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            className="ww-btn ww-inline-hunk-undo"
            data-action="inline-undo"
            disabled={submitting}
            title={undoTooltip ?? t("inlineUndoCaveat")}
            onClick={onUndo}
          >
            <span>{t("inlineUndoAction")}</span>
            <kbd className="ww-inline-hunk-kbd" aria-hidden="true">
              {t("inlineUndoShortcut")}
            </kbd>
          </button>
        </span>
      ) : null}
    </div>
  );
}

// ============================================================================
// Smooth scroll-to-focused-draft (`D010`, `P-WOS-38`, `WOS-66`)
// ============================================================================

/** Scroll geometry locked by `D010`: glide the focused draft to the visual center. */
export const INLINE_CARD_SCROLL_OPTIONS = {
  behavior: "smooth",
  block: "center",
} as const;

/**
 * Safely invokes `scrollIntoView` on one inline card element.
 *
 * The `typeof … === "function"` guard keeps the offline `node --test` vnode harness (which renders
 * plain vnodes with no DOM element methods) from ever throwing, and a hostile or partial DOM mock
 * is swallowed so a nicety never breaks review.
 */
export function scrollInlineCardIntoView(cardEl: unknown): boolean {
  if (cardEl === null || cardEl === undefined) {
    return false;
  }
  const scrollIntoView = (cardEl as { readonly scrollIntoView?: unknown }).scrollIntoView;
  if (typeof scrollIntoView !== "function") {
    return false;
  }
  try {
    (scrollIntoView as (this: unknown, options: ScrollIntoViewOptions) => void).call(cardEl, {
      ...INLINE_CARD_SCROLL_OPTIONS,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the rendered card element for `proposalId`. The attached React ref wins; a
 * `[data-proposal-id]` document scan covers the frames before a ref callback lands (and any shell
 * that re-parents the card). Returns `null` when there is no DOM at all.
 */
export function findInlineCardElement(
  proposalId: string,
  registered: ReadonlyMap<string, unknown>,
): unknown {
  const attached = registered.get(proposalId);
  if (attached !== null && attached !== undefined) {
    return attached;
  }
  const doc = globalThis.document;
  if (!doc || typeof doc.querySelectorAll !== "function") {
    return null;
  }
  try {
    for (const node of Array.from(doc.querySelectorAll("[data-proposal-id]"))) {
      if (node.getAttribute("data-proposal-id") === proposalId) {
        return node;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** Schedules work on the next animation frame, falling back to a microtask. */
export function scheduleInlineScroll(run: () => void): void {
  const raf = globalThis.requestAnimationFrame;
  if (typeof raf === "function") {
    raf(run);
    return;
  }
  void Promise.resolve().then(run);
}

/**
 * Decides whether the newly focused draft still needs a smooth scroll (`D010`).
 *
 * Returns the proposal id that should be recorded as last-scrolled, or `null` when no scroll is
 * due. Each draft is scrolled at most once per focus change, and never while its phase is
 * anything other than `"review"`, so typing or dismissing inside the hunk never yanks the page.
 */
export function shouldScrollToFocusedProposal(input: {
  readonly focusedProposalId?: string | null;
  readonly matchedProposalId?: string | null;
  readonly phaseKind: InlineHunkPhase["kind"];
  readonly lastScrolledProposalId: string | null;
}): string | null {
  const focused =
    typeof input.focusedProposalId === "string" ? input.focusedProposalId.trim() : "";
  if (focused.length === 0 || input.matchedProposalId !== focused) {
    return null;
  }
  if (input.phaseKind !== "review") {
    return null;
  }
  return input.lastScrolledProposalId === focused ? null : focused;
}

// ============================================================================
// InlineDocumentProposals — the mounted slot
// ============================================================================

interface InlineHunkCardModelProps {
  readonly item: InboxProposalItem;
  readonly phase: InlineHunkPhase;
  readonly t: InboxTranslateFn;
  readonly rawTranslate?: WikiWizTranslateFn;
  readonly locale: string;
  readonly canonicalMarkdown?: string | null;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly renderDraftEditor?: (props: WysiwygDraftMarkdownEditorSlotProps) => ReactNode;
  readonly navigation?: WikiWebNavigationActions;
  readonly onSelectNode?: (nodeId: string) => void;
  /** Rebase handoff target for `Edit & combine` on stale/diverged drafts (`WOS-47`, `WOS-192`). */
  readonly onEditAgainstCurrentDoc?: (handoff: StaleProposalRebaseHandoff) => void;
  readonly onKeepBoth?: () => void;
  readonly onDraftCombined?: () => void;
  /** Card DOM ref used by the smooth scroll-to-focused-draft effect (`D010`, `WOS-66`). */
  readonly cardRef?: (element: HTMLElement | null) => void;
  readonly focused: boolean;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onCertify: () => void;
  readonly onEdit: () => void;
  readonly onDismiss: () => void;
  readonly onAddDismissNote?: () => void;
  readonly onCancel: () => void;
  readonly onConfirmDismiss: () => void;
  readonly onRatifyEdited: () => void;
  readonly onDraftChange: (draft: string) => void;
  readonly onReasonChange: (reason: string) => void;
  readonly onUndo: () => void;
}

/**
 * One in-place proposal hunk. The outer card identity (and `min-height`) is stable across
 * `review → certified`, so certification never causes a jarring layout jump (`D005`).
 */
export function InlineHunkCard({
  item,
  phase,
  t,
  rawTranslate,
  locale,
  canonicalMarkdown,
  catalogItems,
  catalogIndex,
  renderDraftEditor,
  navigation,
  onSelectNode,
  onEditAgainstCurrentDoc,
  onKeepBoth,
  onDraftCombined,
  cardRef,
  focused,
  submitting,
  error,
  onCertify,
  onEdit,
  onDismiss,
  onAddDismissNote,
  onCancel,
  onConfirmDismiss,
  onRatifyEdited,
  onDraftChange,
  onReasonChange,
  onUndo,
}: InlineHunkCardModelProps): JSX.Element {
  const { proposal, currentTargetNode } = item;
  const isCreate = isCreateDraft(item);

  const humanTitle = resolveProposalHumanTitle(item, catalogIndex);
  const editorialAction = formatEditorialActionLabel(
    proposal.operation,
    proposal.candidateNodeType,
    t,
    locale,
  );

  const beforeMarkdown = currentTargetNode?.rawMarkdown ?? canonicalMarkdown ?? "";
  const proposedMarkdown = proposal.proposedMarkdown;
  const afterDocument = useMemo(() => parseFrontmatter(proposedMarkdown), [proposedMarkdown]);
  const proposedDelivery = useMemo<DeliveryState | undefined>(
    () => parseProposedDelivery(afterDocument),
    [afterDocument],
  );
  const resolvedAnchorId = useMemo(
    () => resolveProposalSectionAnchorId(item, canonicalMarkdown),
    [item, canonicalMarkdown],
  );

  const beforeBody = useMemo(() => parseFrontmatter(beforeMarkdown).body, [beforeMarkdown]);
  /** Legacy capture footers are stripped before any human-readable preview (`D010`). */
  const proposedBody = useMemo(
    () => stripCaptureProvenanceFooter(afterDocument.body),
    [afterDocument],
  );

  const briefV2 = useMemo(
    () =>
      resolveProposalBriefV2({
        item,
        title: humanTitle,
        canonicalMarkdown: beforeMarkdown,
        ...(catalogIndex !== undefined ? { catalogIndex } : {}),
      }),
    [item, humanTitle, beforeMarkdown, catalogIndex],
  );
  const sourceLabel = useMemo(
    () => localizeBriefOriginLabel(briefV2.originLabel, t, locale),
    [briefV2.originLabel, t, locale],
  );
  const isConflict =
    briefV2.reasonPill === "conflict" || briefV2.reasonPill === "team-conflict";

  /** `stale-base` means the canonical file moved on after this draft was staged (`D007`). */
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
      : isStale
        ? buildKeepBothFallbackMarkdown(beforeMarkdown, proposedMarkdown)
        : null;
  const headContentSha256 =
    (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
    item.currentHeadSha256 ??
    null;
  const summaryDuplicatesBody = !isCreate && isDuplicateSummaryProse(briefV2.summary, proposedBody);

  const openNode = useCallback(
    (nodeId: string) => {
      if (onSelectNode) {
        onSelectNode(nodeId);
        return;
      }
      navigation?.openAtlas(nodeId);
    },
    [navigation, onSelectNode],
  );

  const [sourcesOpen, setSourcesOpen] = useState<boolean>(false);
  const undoCandidate = phase.kind === "certified" ? phase.undo : null;

  const sourcesDisclosureElement =
    proposal.provenanceRefs.length > 0 ? (
      <div className="ww-inline-hunk-sources" data-inline-sources="true">
        <button
          type="button"
          className="ww-inline-hunk-sources-toggle"
          data-action="toggle-inline-sources"
          aria-expanded={sourcesOpen ? "true" : "false"}
          onClick={() => setSourcesOpen((open) => !open)}
        >
          <span aria-hidden="true">{sourcesOpen ? "▾" : "▸"}</span>
          <span>
            {t("inlineSourcesDisclosure", { count: proposal.provenanceRefs.length })}
          </span>
        </button>
        {sourcesOpen ? (
          <ProvenanceRefList
            refs={proposal.provenanceRefs}
            {...(catalogIndex !== undefined ? { catalogIndex } : {})}
            t={t}
            {...(navigation !== undefined ? { navigation } : {})}
            onOpenNode={openNode}
          />
        ) : null}
      </div>
    ) : null;

  const headerElement = (
    <header className="ww-inline-hunk-head">
      <div className="ww-inline-hunk-head-left">
        <ProposalReasonPillBadge pill={briefV2.reasonPill} t={t} />
        <span className="ww-inbox-meta-sep" aria-hidden="true">·</span>
        <span className="ww-inline-hunk-source" data-inline-source-attribution="true">
          {sourceLabel}
        </span>
      </div>
    </header>
  );

  const footerElement =
    phase.kind === "review" ? (
      <footer className="ww-inline-hunk-footer" data-inline-hunk-footer="true">
        <InlineHunkActions
          isCreate={isCreate}
          stale={isStale}
          submitting={submitting}
          t={t}
          onCertify={onCertify}
          onEdit={onEdit}
          onDismiss={onDismiss}
        />
        {sourcesDisclosureElement}
      </footer>
    ) : null;

  const staleBannerElement =
    phase.kind === "review" && isStale ? (
      <ProposalStaleBanner
        t={t}
        submitting={submitting}
        missingAncestor={isMissingAncestor}
        autoMergedSectionCount={autoMergedSectionCount}
        conflictSectionCount={conflictSections.length}
        keepBothMarkdown={effectiveKeepBothMarkdown}
        {...(onKeepBoth ? { onKeepBoth } : {})}
        {...(onDraftCombined ? { onDraftCombined } : {})}
        onDismissOutdated={onDismiss}
        onEditAgainstCurrent={() => {
          if (onEditAgainstCurrentDoc !== undefined) {
            const handoff: StaleProposalRebaseHandoff & {
              readonly keepBothMarkdown?: string | null;
              readonly expectedHeadSha256?: string | null;
            } = {
              proposalId: proposal.proposalId,
              targetNodeId: proposal.targetNodeId,
              plainSummary: briefV2.summary,
              rationale: proposal.rationale,
              proposedMarkdown,
              ...(effectiveKeepBothMarkdown !== null
                ? { keepBothMarkdown: effectiveKeepBothMarkdown }
                : {}),
              ...(headContentSha256 !== null ? { expectedHeadSha256: headContentSha256 } : {}),
            };
            onEditAgainstCurrentDoc(handoff);
            return;
          }
          onEdit();
        }}
      />
    ) : null;

  return (
    <article
      ref={cardRef}
      className={isCreate ? "ww-inline-hunk ww-inline-hunk-open-canvas" : "ww-inline-hunk"}
      data-inline-hunk="true"
      data-proposal-id={proposal.proposalId}
      data-inline-hunk-phase={phase.kind}
      data-inline-hunk-create={isCreate ? "true" : undefined}
      data-inline-open-canvas={isCreate ? "true" : undefined}
      data-inline-hunk-focused={focused ? "true" : undefined}
      data-inline-target-node={proposal.targetNodeId}
      data-inline-target-anchor={resolvedAnchorId ?? "top"}
      aria-label={`${editorialAction} · ${humanTitle}`}
    >
      {isCreate && phase.kind === "review" ? (
        <div className="ww-inline-hunk-open-canvas-bar" data-inline-open-canvas-bar="true">
          {headerElement}
          {staleBannerElement}
        </div>
      ) : (
        <>
          {headerElement}
          {staleBannerElement}
        </>
      )}

      {phase.kind === "review" ? (
        <>
          {isCreate ? (
            <div className="ww-inline-hunk-draft" data-inline-new-draft="true">
              <h2 className="ww-inline-hunk-draft-title" data-inline-draft-title="true">
                {humanTitle}
              </h2>
              <div className="ww-inline-hunk-draft-meta">
                <span className="ww-ds-badge ww-ds-tone-muted">
                  {formatNodeTypeLabel(proposal.candidateNodeType)}
                </span>
                <CertificationBadge status={proposal.candidateEpistemicStatus} />
                <DeliveryBadge delivery={proposedDelivery} />
              </div>
              {proposedBody.trim().length > 0 ? (
                <RichMarkdownArticle
                  markdown={proposedBody}
                  {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                  {...(onSelectNode !== undefined ? { onSelectNode: openNode } : {})}
                  stripLeadingH1={true}
                />
              ) : (
                <p className="ww-inline-hunk-muted">{t("previewEmptyBody")}</p>
              )}
            </div>
          ) : (
            <>
              {!summaryDuplicatesBody ? (
                <ProposalChangeSummary briefV2={briefV2} t={t} locale={locale} flat={true}>
                  <InlinePropertyDeltas
                    beforeMarkdown={beforeMarkdown}
                    afterMarkdown={proposedMarkdown}
                    isCreate={false}
                    {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                    t={t}
                  />
                </ProposalChangeSummary>
              ) : (
                <InlinePropertyDeltas
                  beforeMarkdown={beforeMarkdown}
                  afterMarkdown={proposedMarkdown}
                  isCreate={false}
                  {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                  t={t}
                />
              )}
              <ProposalComparison
                beforeMarkdown={beforeBody}
                afterMarkdown={proposedBody}
                briefV2={briefV2}
                isConflict={isConflict}
                proposalKey={proposal.proposalId}
                {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                t={t}
              />
            </>
          )}
        </>
      ) : null}

      {footerElement}

      {phase.kind === "edit" ? (
        <InlineHunkEditForm
          draft={phase.draft}
          submitting={submitting}
          t={t}
          {...(rawTranslate !== undefined ? { rawTranslate } : {})}
          {...(catalogItems !== undefined ? { catalogItems } : {})}
          {...(catalogIndex !== undefined ? { catalogIndex } : {})}
          {...(renderDraftEditor !== undefined ? { renderDraftEditor } : {})}
          onDraftChange={onDraftChange}
          onCancel={onCancel}
          onRatify={onRatifyEdited}
        />
      ) : null}

      {phase.kind === "dismiss" ? (
        <InlineHunkDismissForm
          reason={phase.reason}
          submitting={submitting}
          t={t}
          onReasonChange={onReasonChange}
          onCancel={onCancel}
          onConfirm={onConfirmDismiss}
        />
      ) : null}

      {phase.kind === "certified" ? (
        <InlineHunkConfirmation
          undoAvailable={undoCandidate !== null}
          undoTooltip={
            undoCandidate?.changeId ? t("inlineUndoDirectTooltip") : t("inlineUndoCaveat")
          }
          submitting={submitting}
          t={t}
          onUndo={onUndo}
        />
      ) : null}

      {phase.kind === "dismissed" ? (
        phase.stale === true ? (
          <p
            className="ww-inline-hunk-resolved"
            role="status"
            data-inline-dismissed="true"
            data-inline-dismissed-stale="true"
          >
            {t("inlineDismissedStaleRow")}
          </p>
        ) : phase.noteSaved === true ? (
          <p
            className="ww-inline-hunk-resolved"
            role="status"
            data-inline-dismissed="true"
            data-inline-dismissed-noted="true"
          >
            {t("inlineDismissedNoteSavedRow")}
          </p>
        ) : (
          <div className="ww-inline-hunk-confirm" role="status" data-inline-dismissed="true">
            <span className="ww-inline-hunk-resolved">{t("inlineDismissedRow")}</span>
            {onAddDismissNote !== undefined ? (
              <span className="ww-inline-hunk-confirm-undo">
                <span className="ww-inline-hunk-confirm-sep" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  className="ww-btn ww-inline-hunk-undo"
                  data-action="inline-add-dismiss-note"
                  disabled={submitting}
                  onClick={onAddDismissNote}
                >
                  {t("inlineAddDismissNoteAction")}
                </button>
              </span>
            ) : null}
          </div>
        )
      ) : null}

      {phase.kind === "undone" ? (
        <p className="ww-inline-hunk-resolved" data-inline-undone="true">
          {phase.realUndo ? t("inlineUndoAppliedNotice") : t("inlineUndoNotice")}
        </p>
      ) : null}

      {error !== null ? (
        <p className="ww-inline-hunk-error" role="alert" data-inline-error="true">
          {error}
        </p>
      ) : null}
    </article>
  );
}

/**
 * `InlineDocumentProposals` — the `renderInlineProposals` slot body (`InlineProposalSlotProps`).
 *
 * Given `targetNodeId`, filters (or fetches) pending staged proposals targeting that document and
 * renders one calm inline hunk per proposal, each certifiable in place with `⌘↵` and undoable
 * with `⌘Z`.
 */
export interface InlineDocumentProposalsProps extends InlineProposalSlotProps {
  /** Optional `✦ Draft combined` handoff callback for stale/conflicting proposals (`WOS-226`). */
  readonly onDraftCombined?: (item: InboxProposalItem) => void;
}

export function InlineDocumentProposals(props: InlineDocumentProposalsProps): JSX.Element | null {
  const {
    rpc,
    scope,
    targetNodeId,
    currentNode,
    initialProposals,
    focusedProposalId,
    sectionAnchorId,
    renderDraftEditor,
    catalogItems,
    catalogIndex,
    locale = "en",
    t,
    navigation,
    onProposalMutated,
    onSelectNode,
    onEditAgainstCurrentDoc,
    onDraftCombined,
  } = props;

  const tr = useMemo(() => createInboxTranslate(t, locale), [t, locale]);
  const canonicalMarkdown = currentNode?.rawMarkdown ?? null;

  const [fetchedItems, setFetchedItems] = useState<readonly InboxProposalItem[]>([]);
  const [loading, setLoading] = useState<boolean>(initialProposals === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [phases, setPhases] = useState<Readonly<Record<string, InlineHunkPhase>>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const items = useMemo(() => {
    const source = initialProposals !== undefined ? initialProposals : fetchedItems;
    return selectInlineProposals(source, targetNodeId, {
      ...(sectionAnchorId !== undefined ? { sectionAnchorId } : {}),
      canonicalMarkdown,
    });
  }, [initialProposals, fetchedItems, targetNodeId, sectionAnchorId, canonicalMarkdown]);

  const mountedRef = useRef<boolean>(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Fetch once unless the shell pre-supplied the proposal list (`WOS-31`).
  useEffect(() => {
    if (initialProposals !== undefined) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void (async () => {
      try {
        const result = await rpc.listProposals({
          targetNodeId,
          statuses: ["pending"],
          ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
            ? { workspacePath: scope.workspacePath }
            : {}),
        });
        if (cancelled) {
          return;
        }
        setFetchedItems(selectInlineProposals(result.items, targetNodeId));
      } catch (error) {
        if (cancelled) {
          return;
        }
        setFetchedItems([]);
        setLoadError(describeError(error));
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rpc, targetNodeId, initialProposals, scope.workspacePath]);

  const phaseOf = useCallback(
    (proposalId: string): InlineHunkPhase => phases[proposalId] ?? INLINE_REVIEW_PHASE,
    [phases],
  );

  const setPhase = useCallback((proposalId: string, phase: InlineHunkPhase) => {
    setPhases((current) => ({ ...current, [proposalId]: phase }));
  }, []);

  // --- Smooth scroll-to-focused-draft (`D010`, `P-WOS-38`, `WOS-66`) -----------------------
  const cardElementsRef = useRef<Map<string, unknown>>(new Map());
  const lastScrolledProposalIdRef = useRef<string | null>(null);

  /**
   * Stable card-ref callback shared by every hunk: registers the `<article>` under its
   * `data-proposal-id` so the focus effect can scroll it, and drops it again on detach.
   */
  const registerCardElement = useCallback((element: HTMLElement | null) => {
    const registry = cardElementsRef.current;
    for (const [proposalId, registered] of registry) {
      if (registered === element) {
        registry.delete(proposalId);
      }
    }
    if (element === null || typeof element.getAttribute !== "function") {
      return;
    }
    const proposalId = element.getAttribute("data-proposal-id");
    if (proposalId !== null && proposalId.length > 0) {
      registry.set(proposalId, element);
    }
  }, []);

  useEffect(() => {
    // Top-anchored proposals (`sectionAnchorId === null`) sit right below the document `<h1>`;
    // skipping smooth center-scroll avoids clipping the top half of the `<h1>` under the header.
    if (sectionAnchorId === null) {
      return;
    }
    const focusedId =
      typeof focusedProposalId === "string" ? focusedProposalId.trim() : "";
    if (focusedId.length === 0) {
      // Clearing focus re-arms the next focus of the same draft.
      lastScrolledProposalIdRef.current = null;
      return;
    }
    const matched = items.find((entry) => entry.proposal.proposalId === focusedId);
    const targetId = shouldScrollToFocusedProposal({
      focusedProposalId: focusedId,
      matchedProposalId: matched?.proposal.proposalId ?? null,
      phaseKind: phaseOf(focusedId).kind,
      lastScrolledProposalId: lastScrolledProposalIdRef.current,
    });
    if (targetId === null) {
      return;
    }
    lastScrolledProposalIdRef.current = targetId;
    // Next frame/microtask: the card is committed by then, and offline vnode harnesses never
    // have DOM methods, so `scrollInlineCardIntoView` simply reports `false`.
    scheduleInlineScroll(() => {
      if (!mountedRef.current) {
        return;
      }
      scrollInlineCardIntoView(findInlineCardElement(targetId, cardElementsRef.current));
    });
  }, [focusedProposalId, items, phaseOf, sectionAnchorId]);

  const clearError = useCallback((proposalId: string) => {
    setErrors((current) => {
      if (!(proposalId in current)) {
        return current;
      }
      const next = { ...current };
      delete next[proposalId];
      return next;
    });
  }, []);

  const setError = useCallback((proposalId: string, message: string) => {
    setErrors((current) => ({ ...current, [proposalId]: message }));
  }, []);

  const notifyMutation = useCallback(
    async (item: InboxProposalItem, action: InlineProposalMutationEvent["action"]) => {
      try {
        await onProposalMutated?.({
          proposalId: item.proposal.proposalId,
          targetNodeId: item.proposal.targetNodeId,
          action,
        });
      } catch {
        // The shell owns its own error surface; a listener failure must not mask a good review.
      }
      try {
        await navigation?.refreshWorkspaceStatus();
      } catch {
        // Same rationale as above: certification already succeeded.
      }
    },
    [navigation, onProposalMutated],
  );

  /**
   * Wraps `proposals.review`. `"accept"` and `"edit-and-ratify"` capture a session-scoped undo
   * snapshot; an accepted net-new document has no prior content, so it offers no undo affordance.
   */
  const runReview = useCallback(
    async (
      item: InboxProposalItem,
      decision: ProposalReviewDecision,
      options: {
        readonly editedMarkdown?: string;
        readonly reason?: string;
        readonly stale?: boolean;
        readonly noteSaved?: boolean;
        readonly resolution?: "rebased" | "keep-both" | "manual-combine";
        readonly expectedHeadSha256?: string | null;
      } = {},
    ) => {
      const proposalId = item.proposal.proposalId;
      const { editedMarkdown, reason, stale = false, noteSaved = false, resolution, expectedHeadSha256 } = options;
      // `stale-base`: the canonical file moved on after this draft was staged, so a blind
      // `accept` would replay an outdated snapshot over newer prose (`D007`, `WOS-47`).
      if (decision === "accept" && item.baseFreshness === "stale-base" && resolution !== "keep-both") {
        setError(proposalId, tr("staleProposalBlockedNotice"));
        return;
      }
      setSubmittingId(proposalId);
      clearError(proposalId);
      setNotice(null);
      try {
        const review: ProposalReviewInput = {
          proposalId,
          decision,
          reviewer: WIKIWEB_INLINE_REVIEWER,
          ...(editedMarkdown !== undefined ? { editedMarkdown } : {}),
          ...(reason !== undefined ? { reason } : {}),
          ...(resolution !== undefined ? { resolution } : {}),
          ...(expectedHeadSha256 !== undefined ? { expectedHeadSha256 } : {}),
        };
        const reviewResult = await rpc.reviewProposal({
          ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
            ? { workspacePath: scope.workspacePath }
            : {}),
          review,
        });
        if (!mountedRef.current) {
          return;
        }
        if (decision === "reject") {
          setPhase(proposalId, {
            kind: "dismissed",
            stale,
            noteSaved,
          });
        } else {
          const changeId =
            reviewResult?.changeId ?? reviewResult?.approveReceipt?.changeId ?? null;
          const restoreTarget =
            item.currentTargetNode ??
            (currentNode !== null && currentNode !== undefined && currentNode.id === targetNodeId
              ? {
                  id: currentNode.id,
                  title: currentNode.title,
                  type: currentNode.type,
                  status: currentNode.status,
                  owners: currentNode.owners,
                  scopes: currentNode.scopes,
                  invariants: currentNode.invariants,
                  relativePath: item.proposal.targetRelativePath,
                  contentSha256: item.proposal.baseContentSha256 ?? "",
                  rawMarkdown: currentNode.rawMarkdown,
                }
              : null);
          const canRealUndo = Boolean(changeId && typeof rpc.undoChange === "function");
          setPhase(proposalId, {
            kind: "certified",
            undo:
              restoreTarget !== null || canRealUndo
                ? {
                    proposal: item.proposal,
                    currentTargetNode: restoreTarget,
                    appliedMarkdown: editedMarkdown ?? item.proposal.proposedMarkdown,
                    decision,
                    ...(changeId ? { changeId } : {}),
                  }
                : null,
          });
        }
        if (decision !== "reject" || !noteSaved) {
          await notifyMutation(item, decision === "reject" ? "reject" : decision);
        }
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        setError(
          proposalId,
          `${decision === "reject" ? tr("inlineErrorPrefix") : tr("inlineCertifyErrorPrefix")} ${describeError(error)}`,
        );
      } finally {
        if (mountedRef.current) {
          setSubmittingId(null);
        }
      }
    },
    [
      clearError,
      currentNode,
      notifyMutation,
      rpc,
      scope.workspacePath,
      setError,
      setPhase,
      targetNodeId,
      tr,
    ],
  );

  /**
   * `Undo ⌘Z` uses `D018`/`D019` real `changes.undo` (`before_markdown` restore) whenever the host
   * supplies `changeId` + `rpc.undoChange`, falling back to `atlas.saveNode` `"stage-proposal"`
   * only for legacy hosts/mocks.
   */
  const runUndo = useCallback(
    async (item: InboxProposalItem, undo: InlineUndoRecord) => {
      const proposalId = item.proposal.proposalId;
      setSubmittingId(proposalId);
      clearError(proposalId);
      setNotice(null);
      try {
        if (undo.changeId && typeof rpc.undoChange === "function") {
          await rpc.undoChange({
            ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
              ? { workspacePath: scope.workspacePath }
              : {}),
            changeId: undo.changeId,
          });
          if (!mountedRef.current) {
            return;
          }
          setPhase(proposalId, { kind: "undone", realUndo: true });
          setNotice(tr("inlineUndoAppliedNotice"));
          await notifyMutation(item, "undo");
          return;
        }
        if (!undo.currentTargetNode) {
          return;
        }
        const params: AtlasSaveNodeParams = {
          ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
            ? { workspacePath: scope.workspacePath }
            : {}),
          mode: "stage-proposal",
          operation: "patch-node",
          nodeId: undo.currentTargetNode.id,
          candidateNodeType: undo.currentTargetNode.type,
          candidateEpistemicStatus: undo.currentTargetNode.status,
          targetRelativePath: undo.currentTargetNode.relativePath,
          rawMarkdown: undo.currentTargetNode.rawMarkdown,
          rationale: `Undo of in-place certification for proposal ${proposalId}: re-staging the previous canonical content for human re-review.`,
          author: WIKIWEB_INLINE_UNDO_AUTHOR,
          ...(undo.proposal.scopes.length > 0 ? { scopes: undo.proposal.scopes } : {}),
        };
        await rpc.saveAtlasNode(params);
        if (!mountedRef.current) {
          return;
        }
        setPhase(proposalId, { kind: "undone" });
        setNotice(tr("inlineUndoNotice"));
        await notifyMutation(item, "undo");
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        setError(proposalId, `${tr("inlineUndoErrorPrefix")} ${describeError(error)}`);
      } finally {
        if (mountedRef.current) {
          setSubmittingId(null);
        }
      }
    },
    [
      clearError,
      notifyMutation,
      rpc,
      scope.workspacePath,
      setError,
      setPhase,
      tr,
    ],
  );

  const certifiableItem = useMemo<InboxProposalItem | null>(() => {
    if (focusedProposalId !== null && focusedProposalId !== undefined) {
      const focusedItem = items.find(
        (item) =>
          item.proposal.proposalId === focusedProposalId &&
          phaseOf(item.proposal.proposalId).kind === "review",
      );
      if (focusedItem) {
        return focusedItem;
      }
    }
    return items.find((item) => phaseOf(item.proposal.proposalId).kind === "review") ?? null;
  }, [focusedProposalId, items, phaseOf]);

  const undoableEntry = useMemo<{ item: InboxProposalItem; undo: InlineUndoRecord } | null>(() => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (!item) {
        continue;
      }
      const phase = phaseOf(item.proposal.proposalId);
      if (phase.kind === "certified" && phase.undo !== null) {
        return { item, undo: phase.undo };
      }
    }
    return null;
  }, [items, phaseOf]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement> | KeyboardEvent) => {
      if ((event as KeyboardEvent).defaultPrevented || isImeComposingEvent(event)) {
        return;
      }
      if (isTextEntryTarget(event.target as EventTarget | null)) {
        return;
      }
      const withModifier = event.metaKey === true || event.ctrlKey === true;
      if (!withModifier || submittingId !== null) {
        return;
      }
      if (event.key === "Enter") {
        if (certifiableItem !== null) {
          event.preventDefault?.();
          if (certifiableItem.baseFreshness === "stale-base") {
            setError(certifiableItem.proposal.proposalId, tr("staleProposalBlockedNotice"));
            return;
          }
          void runReview(certifiableItem, "accept");
        }
        return;
      }
      if (event.key === "z" || event.key === "Z") {
        if (undoableEntry !== null) {
          event.preventDefault?.();
          void runUndo(undoableEntry.item, undoableEntry.undo);
        }
      }
    },
    [certifiableItem, runReview, runUndo, setError, submittingId, tr, undoableEntry],
  );

  // Also bind on `window` so `⌘↵` / `⌘Z` work in the live browser when focus sits on
  // the spine or `document.body` (especially after the `Certify change` button morphs away),
  // while yielding to open modal dialogs (`⌘K`, `Agent view`).
  useEffect(() => {
    const win = globalThis.window;
    if (!win || typeof win.addEventListener !== "function" || items.length === 0) {
      return undefined;
    }
    const onWindowKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) {
        return;
      }
      const doc = globalThis.document;
      if (doc && typeof doc.querySelector === "function" && doc.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }
      handleKeyDown(event);
    };
    win.addEventListener("keydown", onWindowKeyDown);
    return () => {
      win.removeEventListener("keydown", onWindowKeyDown);
    };
  }, [handleKeyDown, items.length]);

  if (loadError !== null && (sectionAnchorId === undefined || sectionAnchorId === null)) {
    return (
      <section
        className="ww-inline-hunks"
        data-inline-hunks="true"
        data-inline-hunks-state="error"
        aria-label={tr("inlineHunksLabel")}
      >
        <p className="ww-inline-hunk-error" role="alert" data-inline-load-error="true">
          {tr("inlineErrorPrefix")} {loadError}
        </p>
      </section>
    );
  }

  // Nothing staged for this document/section: stay invisible so the article reads untouched.
  if (items.length === 0) {
    return null;
  }

  return (
    <section
      className="ww-inline-hunks"
      data-inline-hunks="true"
      data-inline-hunks-state={loading ? "loading" : "ready"}
      data-inline-target-node={targetNodeId}
      data-inline-section-anchor={
        sectionAnchorId === undefined ? undefined : (sectionAnchorId ?? "top")
      }
      aria-label={tr("inlineHunksLabel")}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      {notice !== null ? (
        <p className="ww-inline-hunk-notice" role="status" data-inline-notice="true">
          {notice}
        </p>
      ) : null}

      {items.map((item) => {
        const proposalId = item.proposal.proposalId;
        const phase = phaseOf(proposalId);
        return (
          <InlineHunkCard
            key={proposalId}
            item={item}
            phase={phase}
            t={tr}
            {...(t !== undefined ? { rawTranslate: t } : {})}
            locale={locale}
            canonicalMarkdown={canonicalMarkdown}
            {...(catalogItems !== undefined ? { catalogItems } : {})}
            {...(catalogIndex !== undefined ? { catalogIndex } : {})}
            {...(renderDraftEditor !== undefined ? { renderDraftEditor } : {})}
            {...(navigation !== undefined ? { navigation } : {})}
            {...(onSelectNode !== undefined ? { onSelectNode } : {})}
            {...(onEditAgainstCurrentDoc !== undefined ? { onEditAgainstCurrentDoc } : {})}
            {...(onDraftCombined !== undefined
              ? { onDraftCombined: () => onDraftCombined(item) }
              : {})}
            cardRef={registerCardElement}
            focused={focusedProposalId === proposalId}
            submitting={submittingId === proposalId}
            error={errors[proposalId] ?? null}
            onCertify={() => {
              const rs = (item as { readonly rebaseStatus?: string }).rebaseStatus;
              const isRebased = item.baseFreshness === "rebased" || rs === "auto-rebased";
              const headSha =
                (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
                item.currentHeadSha256 ??
                null;
              void runReview(
                item,
                "accept",
                isRebased ? { resolution: "rebased", expectedHeadSha256: headSha } : {},
              );
            }}
            onKeepBoth={() => {
              const headSha =
                (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
                item.currentHeadSha256 ??
                null;
              void runReview(item, "accept", {
                resolution: "keep-both",
                expectedHeadSha256: headSha,
              });
            }}
            onEdit={() => {
              clearError(proposalId);
              setPhase(proposalId, { kind: "edit", draft: item.proposal.proposedMarkdown });
            }}
            onDismiss={() => {
              const stale = item.baseFreshness === "stale-base";
              void runReview(item, "reject", {
                reason: stale ? INLINE_STALE_DISMISS_REASON : INLINE_QUICK_DISMISS_REASON,
                stale,
              });
            }}
            onAddDismissNote={() => {
              clearError(proposalId);
              setPhase(proposalId, { kind: "dismiss", reason: "" });
            }}
            onCancel={() => {
              clearError(proposalId);
              const current = phaseOf(proposalId);
              if (current.kind === "dismiss") {
                setPhase(proposalId, { kind: "dismissed", stale: false, noteSaved: false });
                return;
              }
              setPhase(proposalId, { kind: "review" });
            }}
            onConfirmDismiss={() => {
              const current = phaseOf(proposalId);
              if (current.kind !== "dismiss") {
                return;
              }
              const reason = current.reason.trim();
              if (reason.length === 0) {
                setError(proposalId, tr("inlineDismissReasonRequired"));
                return;
              }
              void runReview(item, "reject", { reason, noteSaved: true });
            }}
            onRatifyEdited={() => {
              const current = phaseOf(proposalId);
              if (current.kind !== "edit") {
                return;
              }
              if (current.draft.trim().length === 0) {
                setError(proposalId, tr("inlineEditRequired"));
                return;
              }
              void runReview(item, "edit-and-ratify", { editedMarkdown: current.draft });
            }}
            onDraftChange={(draft) => {
              clearError(proposalId);
              setPhase(proposalId, { kind: "edit", draft });
            }}
            onReasonChange={(reason) => {
              clearError(proposalId);
              setPhase(proposalId, { kind: "dismiss", reason });
            }}
            onUndo={() => {
              const current = phaseOf(proposalId);
              if (current.kind === "certified" && current.undo !== null) {
                void runUndo(item, current.undo);
              }
            }}
          />
        );
      })}
    </section>
  );
}

export default InlineDocumentProposals;
