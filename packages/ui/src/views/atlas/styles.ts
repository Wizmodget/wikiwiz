/**
 * View-Scoped Stylesheet for Sprint 2 Tactile Reader (`src/client/views/atlas/` — `WOS-27`).
 *
 * Implements `wiki/specs/spec-human-ui-and-reading-ergonomics.md` & `D005`:
 * - Strict Arc visual restraint: `400` and `500` font weights ONLY, zero all-caps eyebrow kickers,
 *   concentric corner radii (`20px` / `14px` / `10px` / `6px`), and 1px hairline row dividers.
 * - Center `68ch` reading room with quiet 2-stop `Full article | Key points` switch above the title.
 * - Slim (`200px`, bounded `190px–210px`) sticky Read-Along TOC spine (`On this page`, tabular-numeral
 *   `X min left`, vertical progress track + active-heading dot, compact expandable `Connections (N)`).
 * - Anchored `[[wikilink]]` Margin Peek card & floating dark Text-Selection Action Pill.
 * - 100% `--dsw-alias-*` and `--dsh-*` CSS custom properties (zero hex/rgb/hsl color literals).
 */

import { WIKIWIZ_UI_PACKAGE_ID } from "../../identity.js";

export const ATLAS_STYLE_TAG_ID = `${WIKIWIZ_UI_PACKAGE_ID}/atlas.css` as const;

export const ATLAS_VIEW_CSS = `
/* ========================================================================== */
/* Tactile Reading Room Layout (2-Column or Legacy 3-Column)                  */
/* ========================================================================== */

.ww-atlas {
  --ww-radius-surface: 20px;
  --ww-radius-panel: 14px;
  --ww-radius-control: 10px;
  --ww-radius-chip: 6px;
  --ww-weight-regular: 400;
  --ww-weight-medium: 500;
  --ww-accent: var(--dsw-alias-link, var(--dsw-alias-state-business-primary, var(--dsw-alias-button-info-fill)));
  --ww-accent-subtle: color-mix(in srgb, var(--ww-accent) 12%, transparent);
  --ww-accent-border: color-mix(in srgb, var(--ww-accent) 38%, var(--dsw-alias-border-l2));
  box-sizing: border-box;
  width: 100%;
  max-width: 1400px;
  margin: 0 auto;
}

.ww-atlas-layout {
  display: grid;
  grid-template-columns: 244px minmax(0, 1fr) 224px;
  gap: 28px;
  align-items: start;
}

.ww-atlas-layout[data-catalog="hidden"] {
  grid-template-columns: minmax(0, 1fr) 224px;
  gap: 32px;
}

.ww-atlas-layout[data-editing="true"],
.ww-atlas-layout[data-spine="hidden"] {
  grid-template-columns: 244px minmax(0, 1fr);
}

.ww-atlas-layout[data-catalog="hidden"][data-editing="true"],
.ww-atlas-layout[data-catalog="hidden"][data-spine="hidden"] {
  grid-template-columns: minmax(0, 1fr);
}

@media (max-width: 1080px) {
  .ww-atlas-layout {
    grid-template-columns: 228px minmax(0, 1fr);
    gap: 24px;
  }

  .ww-atlas-layout .ww-atlas-rail {
    grid-column: 2;
    position: static;
    width: 100%;
    max-width: var(--wikiwiz-prose-measure, 68ch);
    margin: 0 auto;
    padding-top: 18px;
    border-top: 1px solid var(--dsw-alias-border-l3);
  }

  .ww-atlas-layout .ww-atlas-toc-spine {
    position: static;
    width: 100%;
    min-width: 0;
    max-width: var(--wikiwiz-prose-measure, 68ch);
    padding-inline-start: 0;
    border-inline-start: none;
  }

  .ww-atlas-layout[data-catalog="hidden"] {
    grid-template-columns: minmax(0, 1fr) 224px;
    gap: 24px;
  }

  .ww-atlas-layout[data-catalog="hidden"] .ww-atlas-rail {
    grid-column: auto;
    position: sticky;
    top: 16px;
    width: 224px;
    max-width: 224px;
    margin: 0;
    padding-top: 0;
    border-top: none;
  }

  .ww-atlas-layout[data-catalog="hidden"] .ww-atlas-toc-spine {
    width: 200px;
    min-width: 190px;
    max-width: 210px;
    padding-inline-start: 16px;
    border-inline-start: 1px solid var(--dsw-alias-border-l3);
  }
}

@media (max-width: 899px) {
  .ww-atlas-layout,
  .ww-atlas-layout[data-catalog="hidden"],
  .ww-atlas-layout[data-editing="true"],
  .ww-atlas-layout[data-spine="hidden"],
  .ww-atlas-layout[data-catalog="hidden"][data-editing="true"],
  .ww-atlas-layout[data-catalog="hidden"][data-spine="hidden"] {
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
  }

  .ww-atlas-sidebar {
    border-inline-end: none;
    padding-inline-end: 0;
    border-bottom: 1px solid var(--dsw-alias-border-l3);
    padding-bottom: 16px;
  }

  .ww-atlas-layout .ww-atlas-rail,
  .ww-atlas-layout[data-catalog="hidden"] .ww-atlas-rail {
    grid-column: 1;
    position: static;
    width: 100%;
    max-width: var(--wikiwiz-prose-measure, 68ch);
    margin: 0 auto;
    padding-top: 18px;
    border-top: 1px solid var(--dsw-alias-border-l3);
  }

  .ww-atlas-layout .ww-atlas-toc-spine,
  .ww-atlas-layout[data-catalog="hidden"] .ww-atlas-toc-spine {
    position: static;
    width: 100%;
    min-width: 0;
    max-width: var(--wikiwiz-prose-measure, 68ch);
    margin: 0;
    padding-inline-start: 0;
    border-inline-start: none;
  }
}

/* ========================================================================== */
/* Left Column: Sentence-Case Chapter Tree (hidden when WikiWizSpine active)  */
/* ========================================================================== */

.ww-atlas-sidebar {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding-inline-end: 18px;
  border-inline-end: 1px solid var(--dsw-alias-border-l3);
}

.ww-atlas-sidebar-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-atlas-new-note-btn {
  flex: none;
  white-space: nowrap;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--ww-radius-control, 10px);
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
}

.ww-atlas-sidebar-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-sidebar-count {
  font-weight: var(--ww-weight-medium, 500);
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-sidebar-dot {
  color: var(--dsw-alias-border-l1);
}

.ww-atlas-search-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-atlas-search {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-atlas-search::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-search:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
  background: var(--dsw-alias-bg-base);
}

.ww-atlas-filter-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.ww-atlas-filter-select {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 28px;
  padding: 0 6px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
  text-overflow: ellipsis;
}

.ww-atlas-filter-select[data-active="true"] {
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-atlas-filter-select:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-atlas-filter-reset-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-text-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  padding: 3px 8px;
  border-radius: var(--ww-radius-control, 10px);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.3;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-atlas-text-btn:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-atlas-text-btn[aria-pressed="true"],
.ww-atlas-text-btn[data-active="true"] {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l2);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-atlas-tree {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ww-atlas-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ww-atlas-group-toggle {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  border: none;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
  text-align: left;
}

.ww-atlas-group-toggle:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-atlas-group-toggle-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ww-atlas-group-chevron {
  font-size: 10px;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-group-count {
  font-size: 11px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-group-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-atlas-tree-item {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-atlas-tree-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-atlas-tree-item[aria-pressed="true"] {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l2);
}

.ww-atlas-tree-item:focus-visible,
.ww-atlas-group-toggle:focus-visible,
.ww-atlas-segment-btn:focus-visible,
.ww-atlas-conn-link:focus-visible,
.ww-atlas-toc-link:focus-visible,
.ww-atlas-keypoint-jump:focus-visible,
.ww-atlas-text-btn:focus-visible,
.ww-atlas-pill-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-atlas-tree-item-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-atlas-tree-headline-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.ww-atlas-tree-code {
  flex: none;
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-tree-headline {
  font-size: 13px;
  line-height: 1.38;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ww-atlas-tree-item[aria-pressed="true"] .ww-atlas-tree-headline {
  font-weight: var(--ww-weight-medium, 500);
}

.ww-atlas-tree-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  line-height: 1.35;
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-tree-flag-warn {
  color: var(--dsw-alias-state-warn-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-atlas-tree-flag-progress {
  color: var(--dsw-alias-brand-primary);
}

/* ========================================================================== */
/* Center Column: Warm 68ch Tactile Reading Room                              */
/* ========================================================================== */

.ww-atlas-center {
  min-width: 0;
  width: 100%;
}

.ww-atlas-article {
  --wikiwiz-prose-measure: 68ch;
  position: relative;
  max-width: var(--wikiwiz-prose-measure);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.ww-atlas-article-header {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-atlas-top-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ww-atlas-secondary-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ww-atlas-segmented {
  display: inline-flex;
  align-items: center;
  padding: 4px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  gap: 2px;
}

.ww-atlas-segment-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.3;
  padding: 4px 11px;
  border-radius: var(--ww-radius-control, 10px);
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-atlas-segment-btn:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-segment-btn[aria-pressed="true"] {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-atlas-headline {
  margin: 0;
  font-size: 25px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.28;
  letter-spacing: -0.02em;
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-headline-code {
  padding: 1px 6px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 0.84em;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-meta-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.ww-atlas-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ww-atlas-code-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-type-meta {
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-inline-proposals {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ww-atlas-inline-proposals:empty {
  display: none;
}

.ww-atlas-typed-cards {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* ========================================================================== */
/* Paragraph-Anchored Key Points Mode                                         */
/* ========================================================================== */

.ww-atlas-keypoints {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ww-atlas-thesis-lead {
  margin: 0;
  padding: 12px 16px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  font-size: 14.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.62;
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-keypoints-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-atlas-keypoint-row {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr) auto;
  align-items: start;
  gap: 10px;
  padding: 13px 2px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-atlas-keypoint-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  margin-top: 1px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  font-variant-numeric: tabular-nums;
}

.ww-atlas-keypoint-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.ww-atlas-keypoint-text {
  margin: 0;
  font-size: 14.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.58;
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-keypoint-section {
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-keypoint-jump {
  appearance: none;
  flex: none;
  padding: 4px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--ww-accent-border);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--ww-accent);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-atlas-keypoint-jump:hover {
  background: var(--ww-accent-subtle);
  border-color: var(--ww-accent);
}

/* ========================================================================== */
/* Unboxed Inline [[Wikilinks]] & Right-Margin L1 Peek Card (WOS-39)          */
/* ========================================================================== */

.ww-atlas-prose-host {
  position: relative;
}

.ww-wikilink-chip {
  appearance: none;
  display: inline;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--ww-accent);
  font: inherit;
  font-size: inherit;
  font-weight: var(--ww-weight-medium, 500);
  line-height: inherit;
  text-decoration: none;
  cursor: pointer;
  vertical-align: baseline;
  transition: color 120ms ease, text-decoration-color 120ms ease;
}

.ww-wikilink-chip:hover {
  background: transparent;
  border: none;
  color: var(--ww-accent);
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
  text-decoration-color: color-mix(in srgb, var(--ww-accent) 60%, transparent);
}

.ww-atlas-peek-card {
  box-sizing: border-box;
  width: 100%;
  padding: 13px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--ww-accent-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-atlas-peek-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-atlas-peek-badges {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.ww-atlas-peek-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-peek-thesis {
  margin: 0;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.54;
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-peek-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 2px;
}

.ww-atlas-peek-open-btn {
  appearance: none;
  padding: 5px 11px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--ww-accent-border);
  background: var(--ww-accent-subtle);
  color: var(--ww-accent);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-atlas-peek-open-btn:hover {
  border-color: var(--ww-accent);
  background: var(--dsw-alias-interactive-bg-hover);
}

/* ========================================================================== */
/* Floating Dark Text-Selection Action Pill & Conciseness Draft Card          */
/* ========================================================================== */

.ww-atlas-selection-pill {
  box-sizing: border-box;
  position: absolute;
  z-index: 26;
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  gap: 2px;
  padding: 4px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-label-primary);
  box-shadow: 0 6px 20px var(--dsw-elevation-stroke-color, transparent);
  white-space: nowrap;
}

@media (max-width: 520px) {
  .ww-atlas-selection-pill {
    flex-wrap: wrap;
    white-space: normal;
  }
}

body[data-ds-dark-theme] .ww-atlas-selection-pill {
  background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l1);
}

.ww-atlas-pill-btn {
  appearance: none;
  padding: 5px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  cursor: pointer;
  transition: opacity 120ms ease, background 120ms ease;
}

.ww-atlas-pill-btn:hover {
  opacity: 0.86;
}

body[data-ds-dark-theme] .ww-atlas-pill-btn:hover {
  opacity: 1;
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-atlas-pill-sep {
  opacity: 0.45;
  font-size: 11px;
  user-select: none;
}

.ww-atlas-rewrite-card {
  padding: 14px 16px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--ww-accent-border);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-atlas-rewrite-status {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.48;
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-rewrite-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-atlas-rewrite-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-rewrite-sub {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-rewrite-diff {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-atlas-rewrite-original {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  text-decoration: line-through;
}

.ww-atlas-rewrite-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 62px;
  padding: 8px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13.5px;
  line-height: 1.55;
  resize: vertical;
}

.ww-atlas-rewrite-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

/* ========================================================================== */
/* Right Column: Sticky Margin Rail (.ww-atlas-rail) & Read-Along TOC Spine   */
/* ========================================================================== */

.ww-atlas-rail {
  box-sizing: border-box;
  position: sticky;
  top: 16px;
  width: 224px;
  min-width: 190px;
  max-width: 224px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ww-atlas-toc-spine {
  box-sizing: border-box;
  width: 200px;
  min-width: 190px;
  max-width: 210px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-inline-start: 16px;
  border-inline-start: 1px solid var(--dsw-alias-border-l3);
}

.ww-atlas-toc-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-atlas-toc-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.ww-atlas-toc-title {
  margin: 0;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-min-left {
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}

.ww-atlas-toc-body {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-inline-start: 12px;
}

.ww-atlas-toc-track {
  position: absolute;
  inset-inline-start: 2px;
  top: 4px;
  bottom: 4px;
  width: 2px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3);
  overflow: hidden;
}

.ww-atlas-toc-track-fill {
  width: 100%;
  background: var(--ww-accent);
  transition: height 140ms ease;
}

.ww-atlas-toc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-atlas-toc-item {
  position: relative;
}

.ww-atlas-toc-dot {
  position: absolute;
  inset-inline-start: -12.5px;
  top: 9px;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: transparent;
  transition: background 140ms ease;
}

.ww-atlas-toc-item[data-active="true"] .ww-atlas-toc-dot {
  background: var(--ww-accent);
}

.ww-atlas-toc-link {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  text-align: left;
  padding: 4px 8px;
  border: none;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.38;
  cursor: pointer;
  transition: color 120ms ease, background 120ms ease;
}

.ww-atlas-toc-link[data-level="3"] {
  padding-inline-start: 16px;
  font-size: 11.5px;
}

.ww-atlas-toc-link:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-atlas-toc-item[data-active="true"] .ww-atlas-toc-link {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

/* ========================================================================== */
/* Compact Expandable Connections (N) Card                                    */
/* ========================================================================== */

.ww-atlas-connections-card {
  padding: 4px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-atlas-connections-toggle {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 10px;
  border: none;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.ww-atlas-connections-toggle:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-atlas-connections-body {
  padding: 4px 6px 6px;
  border-top: 1px solid var(--dsw-alias-border-l3);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-atlas-conn-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-atlas-conn-verb {
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-conn-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ww-atlas-conn-link {
  appearance: none;
  width: 100%;
  text-align: left;
  padding: 5px 8px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
  color: var(--ww-accent);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-atlas-conn-link:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--ww-accent-border);
}

.ww-atlas-conn-external {
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
}

/* ========================================================================== */
/* Shared Captions, Empty States, Alerts & Source Block                       */
/* ========================================================================== */

.ww-atlas-caption {
  margin: 0;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-tertiary);
}

.ww-atlas-source-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  background: var(--dsw-alias-bg-layer-1);
  border-bottom: 1px solid var(--dsw-alias-border-l3);
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
}

.ww-atlas-empty-state {
  max-width: 540px;
  margin: 24px auto;
  padding: 24px;
  border-radius: var(--ww-radius-surface, 20px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-atlas-alert {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
}

/* ========================================================================== */
/* Governed Split/Tabbed Editor (D003)                                        */
/* ========================================================================== */

.ww-atlas-editor {
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ww-atlas-editor-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-atlas-editor-head-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ww-atlas-editor-head-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ww-atlas-editor-title {
  margin: 0;
  font-size: 18px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-editor-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 14px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
}

.ww-atlas-editor-meta-grid > label:last-child {
  grid-column: 1 / -1;
}

.ww-atlas-editor-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
}

.ww-atlas-editor-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 18px;
  align-items: stretch;
}

.ww-atlas-editor-workspace[data-mode="write"],
.ww-atlas-editor-workspace[data-mode="preview"],
[data-atlas-editor-source="closed"] .ww-atlas-editor-workspace[data-mode="split"] {
  grid-template-columns: minmax(0, 1fr);
}

[data-atlas-editor="true"][data-atlas-editor-source="closed"] {
  max-width: 820px;
  margin-inline: auto;
}

.ww-atlas-segmented[hidden],
.ww-atlas-editor-pane[hidden] {
  display: none;
}

@media (max-width: 980px) {
  .ww-atlas-editor-workspace {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ww-atlas-editor-pane {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.ww-atlas-editor-pane-label {
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-atlas-editor-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 360px;
  padding: 12px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12.5px);
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.6;
  resize: vertical;
}

.ww-atlas-editor-textarea:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-atlas-editor-preview {
  box-sizing: border-box;
  min-height: 360px;
  padding: 18px 22px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  overflow-x: auto;
}

.ww-atlas-editor-preview-title {
  margin: 0 0 14px;
  font-size: 20px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  color: var(--dsw-alias-label-primary);
}

.ww-atlas-editor-secondary-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}

@media (max-width: 760px) {
  .ww-atlas-editor-secondary-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ww-atlas-editor-outcome {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-state-success-primary);
  color: var(--dsw-alias-state-success-primary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-atlas-editor-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-atlas-editor-rationale {
  flex: 1 1 200px;
  min-width: 180px;
}

.ww-atlas-editor-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
`.trim();

/**
 * Ref-counted `<style>` mount for the Tactile Reader (`atlas`) stylesheet (`WOS-162`).
 * Safe no-op under the offline `node --test` harness.
 */
export function mountAtlasStyles(doc: Document | undefined = globalThis.document): () => void {
  if (!doc || !doc.head) {
    return () => {};
  }

  const selector = `style[data-plugin-css=${JSON.stringify(ATLAS_STYLE_TAG_ID)}]`;
  const existing = doc.querySelector(selector) as HTMLStyleElement | null;
  if (existing) {
    existing.textContent = ATLAS_VIEW_CSS;
    const dataset = existing.dataset as Record<string, string | undefined> | undefined;
    if (dataset) {
      const prevRefs = Number.parseInt(dataset.refCount ?? "0", 10);
      dataset.refCount = String((Number.isFinite(prevRefs) ? prevRefs : 0) + 1);
    }
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (!dataset) {
        existing.remove();
        return;
      }
      const currentRefs = Number.parseInt(dataset.refCount ?? "1", 10);
      const nextRefs = (Number.isFinite(currentRefs) ? currentRefs : 1) - 1;
      if (nextRefs <= 0) {
        existing.remove();
      } else {
        dataset.refCount = String(nextRefs);
      }
    };
  }

  const styleEl = doc.createElement("style");
  styleEl.dataset.plugin = WIKIWIZ_UI_PACKAGE_ID;
  styleEl.dataset.pluginCss = ATLAS_STYLE_TAG_ID;
  styleEl.dataset.refCount = "1";
  styleEl.textContent = ATLAS_VIEW_CSS;
  doc.head.appendChild(styleEl);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const currentRefs = Number.parseInt(styleEl.dataset.refCount ?? "1", 10);
    const nextRefs = (Number.isFinite(currentRefs) ? currentRefs : 1) - 1;
    if (nextRefs <= 0) {
      styleEl.remove();
    } else {
      styleEl.dataset.refCount = String(nextRefs);
    }
  };
}
