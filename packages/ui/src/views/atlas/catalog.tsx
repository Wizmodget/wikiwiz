/**
 * Standalone Chapter Tree (`src/client/views/atlas/catalog.tsx` — `WOS-22`, updated in `WOS-27`).
 *
 * Groups documents into Sprint 2's sentence-case `WIKIWIZ_SPINE_CHAPTERS` (*Foundations*,
 * *Live systems*, *Decisions*, *Guardrails*, *Future direction*, *Working notes*), applying
 * Dark-Cockpit signal
 * discipline (`describeDarkCockpitSpineStatus`: settled shipped truth renders with zero noisy
 * badges) and concentric `10px` control radii. Hidden automatically when `WikiWizSpine` is
 * mounted by the reconciled Sprint 2 shell (`hideCatalogPane={true}`).
 */

import { type JSX, useState } from "react";
import type { WikiWizTranslateFn } from "../../contracts.js";
import type {
  DeliveryState,
  EpistemicStatus,
  NodeCatalogItem,
  NodeType,
  NodesListResult,
} from "../../contracts.js";
import type { WikiWebActiveScope } from "../../contracts.js";
import {
  DELIVERY_STATES,
  EPISTEMIC_STATUSES,
  NODE_TYPES,
} from "../../contracts.js";
import {
  cleanDisplayTitle,
  CustomDropdown,
  describeCertification,
  describeDarkCockpitSpineStatus,
  describeDelivery,
  DocumentOriginPill,
  extractHumanThesis,
  formatNodeTypeLabel,
  isNonLocalOrigin,
  type WikiWizSpineChapterId,
} from "../../design-system/index.js";
import {
  groupCatalogBySpineChapter,
  scopeModeLabelKey,
  stripInlineMarkdown,
} from "./helpers.js";
import { atlasText } from "./text.js";

export type AtlasCatalogState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly result: NodesListResult };

export type AtlasNodeTypeFilter = "all" | NodeType;
export type AtlasStatusFilter = "all" | EpistemicStatus;
export type AtlasDeliveryFilter = "all" | DeliveryState;

export interface AtlasCatalogPaneProps {
  readonly t: WikiWizTranslateFn;
  readonly scope: WikiWebActiveScope;
  readonly state: AtlasCatalogState;
  readonly selectedNodeId: string | null;
  readonly query: string;
  readonly nodeTypeFilter: AtlasNodeTypeFilter;
  readonly statusFilter: AtlasStatusFilter;
  readonly deliveryFilter: AtlasDeliveryFilter;
  readonly onQueryChange: (value: string) => void;
  readonly onNodeTypeFilterChange: (value: string) => void;
  readonly onStatusFilterChange: (value: string) => void;
  readonly onDeliveryFilterChange: (value: string) => void;
  readonly onResetFilters: () => void;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onNewNote: () => void;
}

function renderCatalogItemMeta(
  t: WikiWizTranslateFn,
  item: NodeCatalogItem,
): JSX.Element | null {
  const statusNote = describeDarkCockpitSpineStatus(item);
  const nonLocal = isNonLocalOrigin(item.originKind);
  if (!statusNote && !item.inherited && !nonLocal) {
    return null;
  }

  return (
    <span className="ww-atlas-tree-sub">
      {statusNote ? (
        <span
          className={
            item.needsReview || item.status === "superseded"
              ? "ww-atlas-tree-flag-warn"
              : item.delivery === "in-progress"
                ? "ww-atlas-tree-flag-progress"
                : undefined
          }
          data-atlas-item-field="status"
        >
          {statusNote}
        </span>
      ) : null}
      {nonLocal ? (
        <DocumentOriginPill
          t={t}
          originKind={item.originKind}
          originWorkspaceName={item.originWorkspaceName}
          variant="row"
        />
      ) : item.inherited ? (
        <span data-atlas-item-indicator="inherited">
          {atlasText(t, "inheritedShort")}
        </span>
      ) : null}
    </span>
  );
}

export function AtlasCatalogPane({
  t,
  scope,
  state,
  selectedNodeId,
  query,
  nodeTypeFilter,
  statusFilter,
  deliveryFilter,
  onQueryChange,
  onNodeTypeFilterChange,
  onStatusFilterChange,
  onDeliveryFilterChange,
  onResetFilters,
  onSelectNode,
  onNewNote,
}: AtlasCatalogPaneProps): JSX.Element {
  const [collapsedChapters, setCollapsedChapters] = useState<ReadonlySet<WikiWizSpineChapterId>>(
    () => new Set<WikiWizSpineChapterId>(),
  );

  const toggleChapter = (chapterId: WikiWizSpineChapterId): void => {
    setCollapsedChapters((prev) => {
      const next = new Set(prev);
      if (next.has(chapterId)) {
        next.delete(chapterId);
      } else {
        next.add(chapterId);
      }
      return next;
    });
  };

  const totalCount = state.status === "ready" ? state.result.totalCount : 0;
  const hasActiveFilters =
    query.trim().length > 0 ||
    nodeTypeFilter !== "all" ||
    statusFilter !== "all" ||
    deliveryFilter !== "all";

  const buckets =
    state.status === "ready"
      ? groupCatalogBySpineChapter(state.result.items, query.trim().length > 0)
      : [];

  return (
    <nav
      className="ww-atlas-sidebar"
      data-atlas-pane="catalog"
      aria-label={atlasText(t, "sectionLabel")}
    >
      <div className="ww-atlas-sidebar-top">
        <div className="ww-atlas-sidebar-meta">
          <span
            className="ww-atlas-sidebar-count"
            data-atlas-total-count={String(totalCount)}
          >
            {atlasText(t, "catalogTotal", { count: totalCount })}
          </span>
          <span className="ww-atlas-sidebar-dot" aria-hidden="true">
            ·
          </span>
          <span
            data-atlas-scope-mode={scope.mode}
            aria-label={atlasText(t, "scopesHeaderLabel")}
          >
            {atlasText(t, scopeModeLabelKey(scope.mode))}
          </span>
        </div>

        <button
          type="button"
          className="ww-btn ww-atlas-new-note-btn"
          data-atlas-action="new-note"
          onClick={onNewNote}
        >
          + {atlasText(t, "newNote")}
        </button>
      </div>

      <div className="ww-atlas-search-wrap">
        <input
          className="ww-atlas-search"
          type="search"
          data-atlas-filter="query"
          aria-label={atlasText(t, "catalogSearchLabel")}
          placeholder={atlasText(t, "catalogSearchPlaceholder")}
          value={query}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
        />

        <div className="ww-atlas-filter-strip">
          <div
            data-atlas-filter="type"
            data-active={nodeTypeFilter !== "all" ? "true" : "false"}
          >
            <CustomDropdown
              size="sm"
              className="ww-atlas-filter-select"
              data-testid="atlas-filter-type"
              aria-label={atlasText(t, "catalogTypeFilterLabel")}
              value={nodeTypeFilter}
              options={[
                { value: "all", label: atlasText(t, "catalogAllTypes") },
                ...NODE_TYPES.map((type) => ({
                  value: type,
                  label: formatNodeTypeLabel(type),
                })),
              ]}
              onChange={(value) => onNodeTypeFilterChange(value)}
            />
          </div>

          <div
            data-atlas-filter="status"
            data-active={statusFilter !== "all" ? "true" : "false"}
          >
            <CustomDropdown
              size="sm"
              className="ww-atlas-filter-select"
              data-testid="atlas-filter-status"
              aria-label={atlasText(t, "catalogStatusFilterLabel")}
              value={statusFilter}
              options={[
                { value: "all", label: atlasText(t, "catalogAllStatuses") },
                ...EPISTEMIC_STATUSES.map((status) => ({
                  value: status,
                  label: describeCertification(status).label,
                })),
              ]}
              onChange={(value) => onStatusFilterChange(value)}
            />
          </div>

          <div
            data-atlas-filter="delivery"
            data-active={deliveryFilter !== "all" ? "true" : "false"}
          >
            <CustomDropdown
              size="sm"
              className="ww-atlas-filter-select"
              data-testid="atlas-filter-delivery"
              aria-label={atlasText(t, "catalogDeliveryFilterLabel")}
              value={deliveryFilter}
              options={[
                { value: "all", label: atlasText(t, "catalogAllDeliveries") },
                ...DELIVERY_STATES.map((delivery) => ({
                  value: delivery,
                  label: describeDelivery(delivery)?.label ?? delivery,
                })),
              ]}
              onChange={(value) => onDeliveryFilterChange(value)}
            />
          </div>
        </div>

        {hasActiveFilters ? (
          <div className="ww-atlas-filter-reset-row">
            <span>{atlasText(t, "catalogFilteredLabel")}</span>
            <button
              type="button"
              className="ww-atlas-text-btn"
              data-atlas-action="clear-filters"
              onClick={onResetFilters}
            >
              {atlasText(t, "catalogResetFilters")}
            </button>
          </div>
        ) : null}
      </div>

      {state.status === "loading" ? (
        <p className="ww-atlas-caption" data-atlas-catalog-state="loading">
          {atlasText(t, "catalogLoading")}
        </p>
      ) : null}

      {state.status === "error" ? (
        <p
          role="alert"
          className="ww-atlas-alert"
          data-atlas-catalog-state="error"
          data-atlas-alert="catalog"
        >
          {atlasText(t, "catalogError", { message: state.message })}
        </p>
      ) : null}

      {state.status === "ready" && state.result.items.length === 0 ? (
        <p className="ww-atlas-caption" data-atlas-catalog-state="empty">
          {atlasText(t, "catalogEmpty")}
        </p>
      ) : null}

      {state.status === "ready" && buckets.length > 0 ? (
        <div className="ww-atlas-tree" data-atlas-catalog-state="ready">
          {buckets.map((bucket) => {
            const isCollapsed = collapsedChapters.has(bucket.chapter.id);
            return (
              <section
                key={bucket.chapter.id}
                className="ww-atlas-group"
                data-atlas-group-section={bucket.chapter.id}
              >
                <button
                  type="button"
                  className="ww-atlas-group-toggle"
                  data-atlas-causal-group={bucket.chapter.id}
                  aria-expanded={!isCollapsed}
                  title={bucket.chapter.subtitle}
                  onClick={() => toggleChapter(bucket.chapter.id)}
                >
                  <span className="ww-atlas-group-toggle-left">
                    <span className="ww-atlas-group-chevron" aria-hidden="true">
                      {isCollapsed ? "▸" : "▾"}
                    </span>
                    <span>{bucket.chapter.title}</span>
                  </span>
                  <span className="ww-atlas-group-count">{bucket.items.length}</span>
                </button>

                {!isCollapsed ? (
                  <ul className="ww-atlas-group-list">
                    {bucket.items.map((item) => {
                      const isSelected = item.id === selectedNodeId;
                      const { codeTag, headline: rawHeadline } = cleanDisplayTitle(item.title);
                      const headline = stripInlineMarkdown(rawHeadline);
                      const certDesc = describeCertification(item.status);
                      const thesis = extractHumanThesis(item.l0Signature, item.title);
                      const hoverTitle = [
                        codeTag ? `${codeTag}: ${headline}` : headline,
                        `(${certDesc.label})`,
                        thesis ? `· ${thesis}` : null,
                      ]
                        .filter(Boolean)
                        .join(" ");

                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            className="ww-atlas-tree-item"
                            data-atlas-catalog-item={item.id}
                            aria-pressed={isSelected ? "true" : "false"}
                            aria-current={isSelected ? "true" : undefined}
                            title={hoverTitle}
                            onClick={() => onSelectNode(item.id)}
                          >
                            <span className="ww-atlas-tree-item-body">
                              <span className="ww-atlas-tree-headline-row">
                                {codeTag ? (
                                  <span className="ww-atlas-tree-code">{codeTag}</span>
                                ) : null}
                                <span className="ww-atlas-tree-headline">{headline}</span>
                              </span>
                              {renderCatalogItemMeta(t, item)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : null}
    </nav>
  );
}
