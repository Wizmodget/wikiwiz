/**
 * Unified `Recent changes` Timeline with 1-Click Durable Restore/Undo & Inline `Ask next time`
 * (`D018` §4, `D019` §5, `WOS-140`).
 *
 * Replaces `CatchUpView`'s legacy collapsed `Recently approved` section with one chronological
 * timeline (`All | Auto-saved | From chat | Your edits`) backed by `changes.listRecent`,
 * `changes.undo` (real `before_markdown` restore — never re-staging a second proposal), and
 * `changes.askNextTime` (switching an `ApprovalCategory` to `"inbox"`).
 */

import { type JSX, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  WikiWizRpcClientError,
  type ApprovalCategory,
  type ChangesAskNextTimeResult,
  type ChangesListRecentParams,
  type ChangesListRecentResult,
  type ChangesUndoResult,
  type ChangesUndoSweepResult,
  type NodeTitleIndex,
  type RecentChangeOrigin,
  type RecentChangeReceipt,
  type WikiWebActiveScope,
  type WikiWebNavigationActions,
  type WikiWizRpcClient,
  type WikiWizTranslateFn,
} from "../../contracts.js";
import { resolveNodeTitle } from "../../design-system/index.js";
import { stripCaptureProvenanceFooter } from "@wikiwiz/runtime/proposal-brief";
import { parseFrontmatter } from "./diff.js";
import {
  formatApprovalCategoryLabel,
  formatCalmTimestamp,
  stripInlineMarkdownSyntax,
} from "./labels.js";
import {
  createInboxTranslate,
  type InboxMessageKey,
  type InboxTranslateFn,
} from "./messages.js";
import { ProposalBeforeAfter } from "./readable.js";
import { mountInboxStyles } from "./styles.js";

export const RECENT_CHANGES_FILTERS = [
  "all",
  "auto-saved",
  "from-chat",
  "your-edits",
] as const;

export type RecentChangesFilter = (typeof RECENT_CHANGES_FILTERS)[number];

export function filterRecentChanges(
  items: readonly RecentChangeReceipt[],
  filter: RecentChangesFilter,
): readonly RecentChangeReceipt[] {
  if (filter === "all") {
    return items;
  }
  return items.filter((item) => {
    if (filter === "auto-saved") {
      return (
        item.origin === "auto-saved" ||
        (item.origin == null &&
          item.tier === "auto-saved" &&
          !(typeof item.userDirectedQuote === "string" && item.userDirectedQuote.trim().length > 0))
      );
    }
    if (filter === "from-chat") {
      return (
        item.origin === "from-chat" ||
        (item.origin == null &&
          typeof item.userDirectedQuote === "string" &&
          item.userDirectedQuote.trim().length > 0)
      );
    }
    return item.origin === "your-edit";
  });
}

function originLabelKey(receipt: RecentChangeReceipt): InboxMessageKey {
  const origin: RecentChangeOrigin | null | undefined = receipt.origin;
  switch (origin) {
    case "auto-saved":
      return "recentOriginAutoSaved";
    case "from-chat":
      return "recentOriginFromChat";
    case "your-edit":
      return "recentOriginYourEdit";
    case "inbox-approved":
      return "recentOriginInboxApproved";
    case "sync-stash":
      return "recentOriginSyncStash";
    default:
      if (typeof receipt.userDirectedQuote === "string" && receipt.userDirectedQuote.trim().length > 0) {
        return "recentOriginFromChat";
      }
      if (receipt.tier === "auto-saved") {
        return "recentOriginAutoSaved";
      }
      return "recentOriginInboxApproved";
  }
}

function filterLabelKey(filter: RecentChangesFilter): InboxMessageKey {
  switch (filter) {
    case "all":
      return "recentFilterAll";
    case "auto-saved":
      return "recentFilterAutoSaved";
    case "from-chat":
      return "recentFilterFromChat";
    case "your-edits":
      return "recentFilterYourEdits";
  }
}

function describeError(error: unknown): string {
  if (error instanceof WikiWizRpcClientError) {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

async function callListRecent(
  rpc: WikiWizRpcClient,
  params: ChangesListRecentParams,
): Promise<ChangesListRecentResult> {
  if (typeof rpc.listRecentChanges === "function") {
    return rpc.listRecentChanges(params);
  }
  return rpc.call(
    "changes.listRecent" as never,
    params as never,
  ) as Promise<ChangesListRecentResult>;
}

async function callUndoChange(
  rpc: WikiWizRpcClient,
  params: { readonly workspacePath?: string; readonly changeId: string },
): Promise<ChangesUndoResult> {
  if (typeof rpc.undoChange === "function") {
    return rpc.undoChange(params);
  }
  return rpc.call("changes.undo" as never, params as never) as Promise<ChangesUndoResult>;
}

export type RecentChangesDisplayEntry =
  | {
      readonly kind: "single";
      readonly receipt: RecentChangeReceipt;
    }
  | {
      readonly kind: "sweep-batch";
      readonly sweepRunId: string;
      readonly receipts: readonly RecentChangeReceipt[];
    };

/**
 * Groups receipts sharing a non-null `sweepRunId` ONLY when batch size >= 2 (`WOS-200`, `WOS-210`).
 * Single-document sweeps render flat as standard rows. Preserves chronological display order.
 */
export function groupRecentChangesForDisplay(
  items: readonly RecentChangeReceipt[],
): readonly RecentChangesDisplayEntry[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const runId = typeof item.sweepRunId === "string" ? item.sweepRunId.trim() : "";
    if (runId.length > 0) {
      counts.set(runId, (counts.get(runId) ?? 0) + 1);
    }
  }
  const batchesByRunId = new Map<string, RecentChangeReceipt[]>();
  const entries: RecentChangesDisplayEntry[] = [];
  for (const item of items) {
    const runId = typeof item.sweepRunId === "string" ? item.sweepRunId.trim() : "";
    if (runId.length > 0 && (counts.get(runId) ?? 0) >= 2) {
      let bucket = batchesByRunId.get(runId);
      if (!bucket) {
        bucket = [];
        batchesByRunId.set(runId, bucket);
        entries.push({ kind: "sweep-batch", sweepRunId: runId, receipts: bucket });
      }
      bucket.push(item);
    } else {
      entries.push({ kind: "single", receipt: item });
    }
  }
  return entries;
}

async function callUndoSweep(
  rpc: WikiWizRpcClient,
  params: { readonly workspacePath?: string; readonly sweepRunId: string },
): Promise<ChangesUndoSweepResult> {
  if (typeof rpc.undoSweep === "function") {
    return rpc.undoSweep(params);
  }
  return rpc.call(
    "changes.undoSweep" as never,
    params as never,
  ) as Promise<ChangesUndoSweepResult>;
}

async function callAskNextTime(
  rpc: WikiWizRpcClient,
  params: {
    readonly workspacePath?: string;
    readonly category: ApprovalCategory;
    readonly changeId?: string;
    readonly action?: "inbox" | "auto-save";
  },
): Promise<ChangesAskNextTimeResult> {
  if (typeof rpc.askNextTime === "function") {
    return rpc.askNextTime(params);
  }
  return rpc.call(
    "changes.askNextTime" as never,
    params as never,
  ) as Promise<ChangesAskNextTimeResult>;
}

export interface RecentChangesViewProps {
  readonly rpc: WikiWizRpcClient;
  readonly scope: WikiWebActiveScope;
  readonly locale?: string;
  readonly t?: WikiWizTranslateFn;
  readonly navigation?: WikiWebNavigationActions;
  readonly catalogIndex?: NodeTitleIndex;
  readonly initialChanges?: readonly RecentChangeReceipt[];
  readonly onOpenInbox?: () => void;
  readonly onOpenDocument?: (nodeId: string) => void;
  readonly onUndoChange?: (
    change: RecentChangeReceipt,
  ) => Promise<ChangesUndoResult | void> | ChangesUndoResult | void;
  readonly onAskNextTime?: (
    category: ApprovalCategory,
    change: RecentChangeReceipt,
  ) => Promise<ChangesAskNextTimeResult | void> | ChangesAskNextTimeResult | void;
}

export function RecentChangesView({
  rpc,
  scope,
  locale = "en",
  t,
  navigation,
  catalogIndex,
  initialChanges,
  onOpenInbox,
  onOpenDocument,
  onUndoChange,
  onAskNextTime,
}: RecentChangesViewProps): JSX.Element {
  const tr: InboxTranslateFn = useMemo(() => createInboxTranslate(t, locale), [t, locale]);

  const [filter, setFilter] = useState<RecentChangesFilter>("all");
  const [items, setItems] = useState<readonly RecentChangeReceipt[]>(initialChanges ?? []);
  const [loading, setLoading] = useState<boolean>(initialChanges === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expandedDiffIds, setExpandedDiffIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [undoingSweepRunId, setUndoingSweepRunId] = useState<string | null>(null);
  const [expandedSweepIds, setExpandedSweepIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [sweepErrors, setSweepErrors] = useState<Readonly<Record<string, string>>>({});
  const [askingCategoryKey, setAskingCategoryKey] = useState<string | null>(null);
  const [askedChangeIds, setAskedChangeIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const mountedRef = useRef<boolean>(true);

  useEffect(() => mountInboxStyles(), []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialChanges !== undefined) {
      setItems(initialChanges);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    const params: ChangesListRecentParams = {
      includeUndone: true,
      limit: 100,
      ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
        ? { workspacePath: scope.workspacePath }
        : {}),
    };
    void callListRecent(rpc, params)
      .then((result) => {
        if (!cancelled && mountedRef.current) {
          setItems(result.items);
        }
      })
      .catch((error) => {
        if (!cancelled && mountedRef.current) {
          setItems([]);
          setLoadError(describeError(error));
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialChanges, rpc, scope.workspacePath]);

  const filteredItems = useMemo(() => filterRecentChanges(items, filter), [items, filter]);
  const displayEntries = useMemo(
    () => groupRecentChangesForDisplay(filteredItems),
    [filteredItems],
  );

  const toggleSweepExpanded = useCallback((sweepRunId: string) => {
    setExpandedSweepIds((prev) => {
      const next = new Set(prev);
      if (next.has(sweepRunId)) {
        next.delete(sweepRunId);
      } else {
        next.add(sweepRunId);
      }
      return next;
    });
  }, []);

  const handleUndoSweep = useCallback(
    async (sweepRunId: string) => {
      setUndoingSweepRunId(sweepRunId);
      setSweepErrors((prev) => {
        if (!(sweepRunId in prev)) return prev;
        const next = { ...prev };
        delete next[sweepRunId];
        return next;
      });
      try {
        const res = await callUndoSweep(rpc, {
          ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
            ? { workspacePath: scope.workspacePath }
            : {}),
          sweepRunId,
        });
        if (!mountedRef.current) {
          return;
        }
        const nowIso = new Date().toISOString();
        const undoneIds = new Set(
          res.outcomes.filter((o) => o.undone).map((o) => o.changeId),
        );
        if (undoneIds.size > 0) {
          setItems((current) =>
            current.map((entry) =>
              undoneIds.has(entry.changeId)
                ? { ...entry, undoneAt: entry.undoneAt ?? nowIso }
                : entry,
            ),
          );
        }
        const failedOutcomes = res.outcomes.filter((o) => !o.undone && o.error);
        if (res.failedCount > 0 || failedOutcomes.length > 0) {
          const failedLabels = failedOutcomes
            .map((o) => o.relativePath.split("/").pop() ?? o.relativePath)
            .filter((s) => s.length > 0);
          const filesLabel =
            failedLabels.length > 0 ? failedLabels.join(", ") : `${res.failedCount} file(s)`;
          setSweepErrors((prev) => ({
            ...prev,
            [sweepRunId]: tr("recentSweepPartialError", { files: filesLabel }),
          }));
        }
        try {
          await navigation?.refreshWorkspaceStatus();
        } catch {
          // Shell status refresh failure never masks successful restore.
        }
      } catch (error) {
        if (mountedRef.current) {
          setSweepErrors((prev) => ({
            ...prev,
            [sweepRunId]: `${tr("recentUndoErrorPrefix")} ${describeError(error)}`,
          }));
        }
      } finally {
        if (mountedRef.current) {
          setUndoingSweepRunId(null);
        }
      }
    },
    [navigation, rpc, scope.workspacePath, tr],
  );

  const toggleDiff = useCallback((changeId: string) => {
    setExpandedDiffIds((prev) => {
      const next = new Set(prev);
      if (next.has(changeId)) {
        next.delete(changeId);
      } else {
        next.add(changeId);
      }
      return next;
    });
  }, []);

  const handleOpenDoc = useCallback(
    (nodeId: string) => {
      if (onOpenDocument) {
        onOpenDocument(nodeId);
        return;
      }
      navigation?.openAtlas(nodeId);
    },
    [navigation, onOpenDocument],
  );

  const handleUndo = useCallback(
    async (receipt: RecentChangeReceipt) => {
      const { changeId } = receipt;
      setUndoingId(changeId);
      setRowErrors((prev) => {
        if (!(changeId in prev)) return prev;
        const next = { ...prev };
        delete next[changeId];
        return next;
      });
      try {
        let updatedReceipt: RecentChangeReceipt | undefined;
        if (onUndoChange) {
          const res = await onUndoChange(receipt);
          if (res && typeof res === "object" && "change" in res) {
            updatedReceipt = res.change;
          }
        } else {
          const res = await callUndoChange(rpc, {
            ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
              ? { workspacePath: scope.workspacePath }
              : {}),
            changeId,
          });
          updatedReceipt = res.change;
        }
        if (!mountedRef.current) {
          return;
        }
        const nowIso = updatedReceipt?.undoneAt ?? new Date().toISOString();
        setItems((current) =>
          current.map((entry) =>
            entry.changeId === changeId
              ? updatedReceipt ?? { ...entry, undoneAt: nowIso }
              : entry,
          ),
        );
        try {
          await navigation?.refreshWorkspaceStatus();
        } catch {
          // Shell status refresh failure never masks successful restore.
        }
      } catch (error) {
        if (mountedRef.current) {
          setRowErrors((prev) => ({
            ...prev,
            [changeId]: `${tr("recentUndoErrorPrefix")} ${describeError(error)}`,
          }));
        }
      } finally {
        if (mountedRef.current) {
          setUndoingId(null);
        }
      }
    },
    [navigation, onUndoChange, rpc, scope.workspacePath, tr],
  );

  const handleAskNextTime = useCallback(
    async (receipt: RecentChangeReceipt) => {
      if (!receipt.category) {
        return;
      }
      const { changeId, category } = receipt;
      setAskingCategoryKey(changeId);
      setRowErrors((prev) => {
        if (!(changeId in prev)) return prev;
        const next = { ...prev };
        delete next[changeId];
        return next;
      });
      try {
        if (onAskNextTime) {
          await onAskNextTime(category, receipt);
        } else {
          await callAskNextTime(rpc, {
            ...(scope.workspacePath !== undefined && scope.workspacePath.length > 0
              ? { workspacePath: scope.workspacePath }
              : {}),
            category,
            changeId,
            action: "inbox",
          });
        }
        if (!mountedRef.current) {
          return;
        }
        setAskedChangeIds((prev) => {
          const next = new Set(prev);
          next.add(changeId);
          return next;
        });
      } catch (error) {
        if (mountedRef.current) {
          setRowErrors((prev) => ({
            ...prev,
            [changeId]: `${tr("recentAskErrorPrefix")} ${describeError(error)}`,
          }));
        }
      } finally {
        if (mountedRef.current) {
          setAskingCategoryKey(null);
        }
      }
    },
    [onAskNextTime, rpc, scope.workspacePath, tr],
  );

  return (
    <section
      className="ww-recent"
      data-wikiweb-view="recent-changes"
      data-recent-changes-view="true"
      aria-label={tr("recentTitle")}
    >
      <header className="ww-recent-head">
        <div className="ww-recent-head-top">
          <h2 className="ww-recent-title">{tr("recentTitle")}</h2>
          {onOpenInbox ? (
            <button
              type="button"
              className="ww-btn ww-btn-ghost"
              data-action="back-to-inbox"
              onClick={onOpenInbox}
            >
              {tr("recentBackToInbox")}
            </button>
          ) : null}
        </div>
        <p className="ww-recent-subtitle">{tr("recentSubtitle")}</p>
      </header>

      <div className="ww-recent-filters" role="group" aria-label={tr("recentTitle")}>
        {RECENT_CHANGES_FILTERS.map((entry) => (
          <button
            key={entry}
            type="button"
            className="ww-inbox-count-chip"
            aria-pressed={filter === entry}
            data-recent-filter={entry}
            onClick={() => setFilter(entry)}
          >
            {tr(filterLabelKey(entry))}
          </button>
        ))}
      </div>

      {loadError !== null ? (
        <div className="ww-inbox-error" role="alert" data-recent-error="true">
          <span>{tr("recentErrorPrefix")}</span>
          <span>{loadError}</span>
        </div>
      ) : loading ? (
        <div className="ww-inbox-empty" data-recent-loading="true" aria-live="polite">
          <p className="ww-inbox-empty-body">{tr("recentLoading")}</p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="ww-inbox-empty" data-recent-empty="true">
          <p className="ww-inbox-empty-title">{tr("recentEmptyTitle")}</p>
          <p className="ww-inbox-empty-body">{tr("recentEmptyBody")}</p>
        </div>
      ) : (
        <ul className="ww-recent-list" data-recent-list="true">
          {displayEntries.map((entry) => {
            if (entry.kind === "sweep-batch") {
              const { sweepRunId, receipts } = entry;
              const total = receipts.length;
              const activeCount = receipts.filter((r) => r.undoneAt === null).length;
              const allUndone = activeCount === 0;
              const partialUndone = activeCount > 0 && activeCount < total;
              const isExpanded = expandedSweepIds.has(sweepRunId);
              const isUndoingSweep = undoingSweepRunId === sweepRunId;
              const sweepError = sweepErrors[sweepRunId] ?? null;
              const dateLabel = formatCalmTimestamp(receipts[0]!.createdAt, locale);
              const firstSummary = stripCaptureProvenanceFooter(receipts[0]!.summary);
              const batchSummary =
                firstSummary.length > 0 ? firstSummary : tr("recentSweepSummaryDefault");

              return (
                <li
                  key={`sweep:${sweepRunId}`}
                  className={allUndone ? "ww-recent-row is-undone" : "ww-recent-row"}
                  data-sweep-batch={sweepRunId}
                  data-recent-origin="auto-saved"
                  data-recent-undone={allUndone ? "true" : undefined}
                >
                  <div className="ww-recent-row-head">
                    <span className="ww-recent-batch-title">{tr("recentSweepTitle")}</span>
                    <span className="ww-recent-meta">
                      {allUndone ? (
                        <>
                          <span className="ww-recent-time">{dateLabel}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="ww-recent-undone-badge" data-recent-undone-badge="true">
                            {tr("recentUndoneBadge")}
                          </span>
                        </>
                      ) : partialUndone ? (
                        <>
                          <span className="ww-recent-origin-text">
                            {tr("recentSweepPartialActive", { active: activeCount, total })}
                          </span>
                          <span aria-hidden="true"> · </span>
                          <span className="ww-recent-time">{dateLabel}</span>
                        </>
                      ) : (
                        <>
                          <span className="ww-recent-origin-text">
                            {tr("recentSweepDocCount", { count: total })}
                          </span>
                          <span aria-hidden="true"> · </span>
                          <span className="ww-recent-time">{dateLabel}</span>
                        </>
                      )}
                    </span>
                  </div>

                  <p className="ww-recent-summary">{batchSummary}</p>

                  {isExpanded ? (
                    <div className="ww-sweep-children" data-sweep-children={sweepRunId}>
                      {receipts.map((receipt) => {
                        const childTitle =
                          receipt.nodeTitle && receipt.nodeTitle.trim().length > 0
                            ? stripInlineMarkdownSyntax(receipt.nodeTitle)
                            : stripInlineMarkdownSyntax(
                                resolveNodeTitle(receipt.nodeId, catalogIndex),
                              );
                        const isChildUndone = receipt.undoneAt !== null;
                        const isChildUndoing = undoingId === receipt.changeId;
                        const isChildDiffOpen = expandedDiffIds.has(receipt.changeId);
                        const childRowError = rowErrors[receipt.changeId] ?? null;
                        const childBeforeBody = parseFrontmatter(receipt.beforeMarkdown ?? "").body;
                        const childAfterBody = parseFrontmatter(receipt.afterMarkdown ?? "").body;
                        const childSummary = stripCaptureProvenanceFooter(receipt.summary);

                        return (
                          <div
                            key={receipt.changeId}
                            className={isChildUndone ? "ww-sweep-child is-undone" : "ww-sweep-child"}
                            data-recent-change={receipt.changeId}
                            data-recent-undone={isChildUndone ? "true" : undefined}
                          >
                            <div className="ww-sweep-child-head">
                              <button
                                type="button"
                                className="ww-sweep-child-title"
                                data-action="open-recent-doc"
                                data-node-id={receipt.nodeId}
                                onClick={() => handleOpenDoc(receipt.nodeId)}
                              >
                                {childTitle}
                              </button>
                              {isChildUndone ? (
                                <span className="ww-recent-meta">
                                  <span
                                    className="ww-recent-undone-badge"
                                    data-recent-undone-badge="true"
                                  >
                                    {tr("recentUndoneBadge")}
                                  </span>
                                </span>
                              ) : null}
                            </div>

                            {childSummary.length > 0 ? (
                              <p className="ww-sweep-child-summary">{childSummary}</p>
                            ) : null}

                            {isChildDiffOpen ? (
                              <div
                                className="ww-recent-diff-wrap"
                                data-recent-diff={receipt.changeId}
                              >
                                <ProposalBeforeAfter
                                  beforeMarkdown={childBeforeBody}
                                  afterMarkdown={childAfterBody}
                                  {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                                  t={tr}
                                />
                              </div>
                            ) : null}

                            <div className="ww-sweep-child-actions">
                              <button
                                type="button"
                                className="ww-btn ww-btn-ghost ww-inbox-card-btn"
                                data-action="toggle-recent-diff"
                                data-change-id={receipt.changeId}
                                aria-expanded={isChildDiffOpen}
                                onClick={() => toggleDiff(receipt.changeId)}
                              >
                                {isChildDiffOpen
                                  ? tr("recentHideDiffAction")
                                  : tr("recentShowDiffAction")}
                              </button>
                              {!isChildUndone ? (
                                <button
                                  type="button"
                                  className="ww-btn ww-inbox-card-btn"
                                  data-action="undo-recent-change"
                                  data-change-id={receipt.changeId}
                                  disabled={isChildUndoing || isUndoingSweep}
                                  onClick={() => {
                                    void handleUndo(receipt);
                                  }}
                                >
                                  {isChildUndoing ? tr("recentUndoing") : tr("recentUndoAction")}
                                </button>
                              ) : null}
                            </div>

                            {childRowError !== null ? (
                              <p
                                className="ww-inline-hunk-error"
                                role="alert"
                                data-recent-row-error="true"
                              >
                                {childRowError}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {(() => {
                    // Deduplicate "Ask next time" once per distinct undone auto-saved category
                    // within a Sweeper batch card (`require-redundant-ui-and-copy-audit`).
                    const seenAskCategories = new Set<string>();
                    const batchAskReceipts: RecentChangeReceipt[] = [];
                    for (const receipt of receipts) {
                      if (
                        receipt.category !== null &&
                        receipt.undoneAt !== null &&
                        (receipt.origin === "auto-saved" ||
                          (receipt.origin == null && receipt.tier === "auto-saved")) &&
                        !seenAskCategories.has(receipt.category)
                      ) {
                        seenAskCategories.add(receipt.category);
                        batchAskReceipts.push(receipt);
                      }
                    }
                    return batchAskReceipts.map((askReceipt) => {
                      const categoryLabel = formatApprovalCategoryLabel(askReceipt.category!, tr);
                      const isBatchAsking = askingCategoryKey === askReceipt.changeId;
                      const isBatchAskSaved = askedChangeIds.has(askReceipt.changeId);
                      return (
                        <div
                          key={`batch-ask-${askReceipt.category}`}
                          className="ww-recent-ask-row"
                          data-recent-ask-row={askReceipt.changeId}
                        >
                          {isBatchAskSaved ? (
                            <span
                              className="ww-recent-ask-saved"
                              data-ask-next-time-saved="true"
                              role="status"
                            >
                              {tr("recentAskNextTimeSaved", {
                                category: categoryLabel,
                              })}
                            </span>
                          ) : (
                            <>
                              <span className="ww-recent-ask-prompt">
                                {tr("recentAskNextTimePrompt", {
                                  category: categoryLabel,
                                })}
                              </span>
                              <button
                                type="button"
                                className="ww-btn ww-inbox-card-btn"
                                data-action="ask-next-time"
                                data-change-id={askReceipt.changeId}
                                data-approval-category={askReceipt.category ?? undefined}
                                disabled={isBatchAsking}
                                onClick={() => {
                                  void handleAskNextTime(askReceipt);
                                }}
                              >
                                {tr("recentAskNextTimeAction")}
                              </button>
                            </>
                          )}
                        </div>
                      );
                    });
                  })()}

                  <div className="ww-recent-footer">
                    <button
                      type="button"
                      className="ww-btn ww-btn-ghost ww-inbox-card-btn"
                      data-action="toggle-sweep-docs"
                      data-sweep-run-id={sweepRunId}
                      aria-expanded={isExpanded}
                      onClick={() => toggleSweepExpanded(sweepRunId)}
                    >
                      {isExpanded ? tr("recentSweepHideDocs") : tr("recentSweepViewDocs")}
                    </button>
                    {!allUndone ? (
                      <button
                        type="button"
                        className="ww-btn ww-inbox-card-btn"
                        data-action="undo-whole-sweep"
                        data-sweep-run-id={sweepRunId}
                        disabled={isUndoingSweep}
                        onClick={() => {
                          void handleUndoSweep(sweepRunId);
                        }}
                      >
                        {isUndoingSweep ? tr("recentSweepUndoing") : tr("recentSweepUndoAction")}
                      </button>
                    ) : null}
                  </div>

                  {sweepError !== null ? (
                    <p
                      className="ww-inline-hunk-error"
                      role="alert"
                      data-sweep-error={sweepRunId}
                    >
                      {sweepError}
                    </p>
                  ) : null}
                </li>
              );
            }

            const receipt = entry.receipt;
            const title =
              receipt.nodeTitle && receipt.nodeTitle.trim().length > 0
                ? stripInlineMarkdownSyntax(receipt.nodeTitle)
                : stripInlineMarkdownSyntax(resolveNodeTitle(receipt.nodeId, catalogIndex));
            const isUndone = receipt.undoneAt !== null;
            const isUndoing = undoingId === receipt.changeId;
            const isAsking = askingCategoryKey === receipt.changeId;
            const isDiffOpen = expandedDiffIds.has(receipt.changeId);
            const askSaved = askedChangeIds.has(receipt.changeId);
            const rowError = rowErrors[receipt.changeId] ?? null;
            const canAskNextTime =
              receipt.category !== null &&
              isUndone &&
              (receipt.origin === "auto-saved" ||
                (receipt.origin == null && receipt.tier === "auto-saved"));
            const categoryLabel =
              receipt.category !== null ? formatApprovalCategoryLabel(receipt.category, tr) : "";
            const beforeBody = parseFrontmatter(receipt.beforeMarkdown ?? "").body;
            const afterBody = parseFrontmatter(receipt.afterMarkdown ?? "").body;
            const cleanSummary = stripCaptureProvenanceFooter(receipt.summary);
            const dateLabel = formatCalmTimestamp(receipt.createdAt, locale);

            return (
              <li
                key={receipt.changeId}
                className="ww-recent-row"
                data-recent-change={receipt.changeId}
                data-recent-origin={receipt.origin ?? receipt.tier}
                data-recent-undone={isUndone ? "true" : undefined}
              >
                <div className="ww-recent-row-head">
                  <button
                    type="button"
                    className="ww-recent-row-title"
                    data-action="open-recent-doc"
                    data-node-id={receipt.nodeId}
                    onClick={() => handleOpenDoc(receipt.nodeId)}
                  >
                    {title}
                  </button>
                  <span className="ww-recent-meta">
                    {isUndone ? (
                      <>
                        <span className="ww-recent-time">{dateLabel}</span>
                        <span aria-hidden="true"> · </span>
                        <span className="ww-recent-undone-badge" data-recent-undone-badge="true">
                          {tr("recentUndoneBadge")}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="ww-recent-origin-text" data-recent-origin-pill="true">
                          {tr(originLabelKey(receipt))}
                        </span>
                        <span aria-hidden="true"> · </span>
                        <span className="ww-recent-time">{dateLabel}</span>
                      </>
                    )}
                  </span>
                </div>

                {cleanSummary.length > 0 ? (
                  <p className="ww-recent-summary" data-recent-summary="true">
                    {cleanSummary}
                  </p>
                ) : null}

                {receipt.userDirectedQuote ? (
                  <blockquote className="ww-read-brief-v2-quote" data-recent-quote="true">
                    <span className="ww-read-brief-v2-quote-prefix">
                      {tr("quoteYouSaidPrefix")}{" "}
                    </span>
                    <span>&ldquo;{receipt.userDirectedQuote}&rdquo;</span>
                    {receipt.transcriptVerified === true ? (
                      <span className="ww-recent-verified-tag">
                        {" "}
                        · {tr("recentTranscriptVerified")}
                      </span>
                    ) : null}
                  </blockquote>
                ) : null}

                {isDiffOpen ? (
                  <div className="ww-recent-diff-wrap" data-recent-diff={receipt.changeId}>
                    <ProposalBeforeAfter
                      beforeMarkdown={beforeBody}
                      afterMarkdown={afterBody}
                      {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                      t={tr}
                    />
                    <div className="ww-recent-technical-body" data-recent-technical-details="true">
                      <span>{receipt.relativePath}</span>
                      {receipt.gitCommitSha ? (
                        <span> · {receipt.gitCommitSha.slice(0, 7)}</span>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {canAskNextTime ? (
                  <div className="ww-recent-ask-row" data-recent-ask-row={receipt.changeId}>
                    {askSaved ? (
                      <span
                        className="ww-recent-ask-saved"
                        data-ask-next-time-saved="true"
                        role="status"
                      >
                        {tr("recentAskNextTimeSaved", { category: categoryLabel })}
                      </span>
                    ) : (
                      <>
                        <span className="ww-recent-ask-prompt">
                          {tr("recentAskNextTimePrompt", { category: categoryLabel })}
                        </span>
                        <button
                          type="button"
                          className="ww-btn ww-inbox-card-btn"
                          data-action="ask-next-time"
                          data-change-id={receipt.changeId}
                          data-approval-category={receipt.category ?? undefined}
                          disabled={isAsking}
                          onClick={() => {
                            void handleAskNextTime(receipt);
                          }}
                        >
                          {tr("recentAskNextTimeAction")}
                        </button>
                      </>
                    )}
                  </div>
                ) : null}

                <div className="ww-recent-footer">
                  <button
                    type="button"
                    className="ww-btn ww-btn-ghost ww-inbox-card-btn"
                    data-action="toggle-recent-diff"
                    data-change-id={receipt.changeId}
                    aria-expanded={isDiffOpen}
                    onClick={() => toggleDiff(receipt.changeId)}
                  >
                    {isDiffOpen ? tr("recentHideDiffAction") : tr("recentShowDiffAction")}
                  </button>
                  {!isUndone ? (
                    <button
                      type="button"
                      className="ww-btn ww-inbox-card-btn"
                      data-action="undo-recent-change"
                      data-change-id={receipt.changeId}
                      disabled={isUndoing}
                      onClick={() => {
                        void handleUndo(receipt);
                      }}
                    >
                      {isUndoing
                        ? tr("recentUndoing")
                        : receipt.gitCommitSha
                          ? tr("recentRestoreAction")
                          : tr("recentUndoAction")}
                    </button>
                  ) : null}
                </div>

                {rowError !== null ? (
                  <p className="ww-inline-hunk-error" role="alert" data-recent-row-error="true">
                    {rowError}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default RecentChangesView;
