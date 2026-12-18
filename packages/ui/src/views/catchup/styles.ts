/**
 * Token-Pure Arc-Grade Stylesheet for `WikiWizSpine` and `CatchUpView`
 * (`WOS-26`, `WOS-65`, `D005`, `D010`, `spec-human-ui-and-reading-ergonomics`).
 *
 * Strict invariants:
 * - 100% `--dsw-alias-*`, `--dsh-*`, and `--ww-*` CSS custom properties (zero hex/rgb/hsl literals).
 * - Font weights strictly `var(--ww-weight-regular, 400)` and `var(--ww-weight-medium, 500)` (`400`/`500` only).
 * - Zero `text-transform: uppercase` anywhere.
 * - Concentric corner radii: `20px` (`--ww-radius-surface`), `14px` (`--ww-radius-panel`),
 *   `10px` (`--ww-radius-control`), `6px` (`--ww-radius-chip`).
 * - Single-column `max-width: 660px` hairline-divided `Inbox` feed and a quiet left spine whose
 *   width flows from `--ww-spine-width` (default `268px`, drag-resizable within `[220, 420]`).
 * - Three unmistakable tiers (`D010`): `12.5px` `label-secondary` categories, `12px`
 *   `label-tertiary` subcategories and `12.5px` `label-secondary` documents, the latter two behind
 *   `1px` hairline tree guides so hierarchy reads at a glance without heavier weights.
 * - Ref-counted `mountCatchUpStyles` called strictly inside `useEffect` (zero outer-scope side effects).
 */

import { WIKIWIZ_UI_PACKAGE_ID } from "../../identity.js";

export const CATCHUP_STYLE_TAG_ID = `${WIKIWIZ_UI_PACKAGE_ID}/catchup.css` as const;

export const CATCHUP_VIEW_CSS = `
/* ========================================================================== */
/* Quiet Dark-Cockpit Chapter Spine (268px default, resizable 220px-420px)    */
/* ========================================================================== */

.ww-spine {
  box-sizing: border-box;
  position: relative;
  width: var(--ww-spine-width, 268px);
  /* Never overflow the shell's spine slot: WOS-40 widens .ww-spine-shell to match. */
  min-width: min(var(--ww-spine-width, 268px), 100%);
  max-width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-1);
  border-inline-end: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-regular, 400);
  user-select: none;
}

.ww-spine-resize-handle {
  position: absolute;
  top: 0;
  inset-inline-end: 0;
  bottom: 0;
  z-index: 2;
  width: 4px;
  cursor: col-resize;
  background: transparent;
  touch-action: none;
}

.ww-spine-resize-handle:hover,
.ww-spine-resize-handle:focus-visible,
.ww-spine[data-spine-resizing="true"] .ww-spine-resize-handle {
  background: var(--ww-accent-border);
}

.ww-spine-resize-handle:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: -2px;
}

.ww-spine-filter-input {
  box-sizing: border-box;
  width: 100%;
  padding: 5px 8px;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-text, inherit);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
}

.ww-spine-filter-input:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 1px;
  border-radius: var(--ww-radius-control, 10px);
}

.ww-spine-topic {
  display: flex;
  flex-direction: column;
}

/*
 * D010 level 2 (subcategory): one indent step inside the chapter list behind a 1px tree guide,
 * so a folder never reads as a peer of its category or as a document row.
 */
.ww-spine-topic-toggle {
  appearance: none;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  width: auto;
  margin-inline-start: 13px;
  padding: 4px 8px;
  padding-inline-start: 8px;
  border: 0;
  border-inline-start: 1px solid var(--dsw-alias-border-l3);
  border-radius: 0 var(--ww-radius-control, 10px) var(--ww-radius-control, 10px) 0;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  text-align: start;
  cursor: pointer;
}

.ww-spine-topic-toggle:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}

.ww-spine-topic-toggle:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: -2px;
  border-radius: 0 var(--ww-radius-control, 10px) var(--ww-radius-control, 10px) 0;
}

.ww-spine-topic-caret {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  color: var(--dsw-alias-label-tertiary);
}

/* D010 crisp stroke chevron: 12px square, rotating 90deg when the tier is open. */
.ww-spine-chevron {
  display: block;
  width: 12px;
  height: 12px;
  transform: rotate(0deg);
  transition: transform 140ms ease;
}

.ww-spine-chapter-toggle[aria-expanded="true"] .ww-spine-chevron,
.ww-spine-topic-toggle[aria-expanded="true"] .ww-spine-chevron {
  transform: rotate(90deg);
}

.ww-spine-topic-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-spine-topic-count {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 10.5px;
}

.ww-spine-topic-items {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-inline-start: 13px;
  padding-inline-start: 12px;
  border-inline-start: 1px solid var(--dsw-alias-border-l3);
}

@media (max-width: 767px) {
  .ww-spine {
    width: 100%;
    min-width: 0;
    height: auto;
    border-inline-end: none;
    border-bottom: 1px solid var(--dsw-alias-border-l2);
  }

  .ww-spine-resize-handle {
    display: none;
  }
}

.ww-spine-top {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 10px 8px;
}

.ww-spine-cmdk-trigger {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}

.ww-spine-cmdk-trigger:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
  color: var(--dsw-alias-label-primary);
}

.ww-spine-cmdk-trigger:focus-visible,
.ww-spine-nav-row:focus-visible,
.ww-spine-chapter-toggle:focus-visible,
.ww-spine-doc-row:focus-visible,
.ww-spine-run-btn:focus-visible,
.ww-spine-footer-status-btn:focus-visible,
.ww-catchup-row-link:focus-visible,
.ww-catchup-action-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-spine-cmdk-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-spine-cmdk-shortcut {
  flex: none;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}

.ww-spine-nav-row {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.ww-spine-nav-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-spine-nav-row[data-active="true"] {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-spine-count-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--ww-radius-chip, 6px);
  background: color-mix(in srgb, var(--ww-accent) 16%, var(--dsw-alias-bg-layer-2));
  color: var(--ww-accent);
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.ww-spine-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ww-spine-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* D010 level 1 (category): the widest, most contrasted tier, still hairline-quiet. */
.ww-spine-chapter-toggle {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border: none;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
}

.ww-spine-chapter-toggle:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-spine-chapter-caret {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-spine-chapter-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-spine-chapter-count {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 10.5px;
}

.ww-spine-chapter-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.ww-spine-doc-row {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.38;
  text-align: left;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

/*
 * D010 level 3 (document): a second indent step behind its own hairline guide. Flattened
 * single-subcategory chapters indent by the same first step a subcategory would have used, so the
 * document tier never jumps between chapters.
 */
.ww-spine-topic-items .ww-spine-doc-row,
.ww-spine-chapter-list[data-spine-chapter-flattened="true"] .ww-spine-doc-row {
  width: auto;
  padding-inline-start: 8px;
  border-inline-start: 1px solid var(--dsw-alias-border-l3);
  border-radius: 0 var(--ww-radius-control, 10px) var(--ww-radius-control, 10px) 0;
}

.ww-spine-topic-items .ww-spine-doc-row {
  margin-inline-start: 12px;
}

.ww-spine-chapter-list[data-spine-chapter-flattened="true"] .ww-spine-doc-row {
  margin-inline-start: 13px;
}

.ww-spine-doc-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-spine-doc-row[data-active="true"] {
  background: var(--dsw-alias-bg-layer-2);
  border-color: transparent;
  border-inline-start-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}

.ww-spine-doc-label {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-spine-doc-signals {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ww-spine-doc-status {
  font-size: 11px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}

.ww-spine-proposal-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ww-accent);
  flex: none;
}

.ww-spine-empty-chapter {
  padding: 4px 8px;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-tertiary);
}

/* ========================================================================== */
/* 1-Line Harvester Routine Footer                                            */
/* ========================================================================== */

@keyframes ww-harvester-shimmer {
  0% {
    opacity: 0.62;
  }
  50% {
    opacity: 1;
  }
  100% {
    opacity: 0.62;
  }
}

.ww-spine-footer {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-top: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  color: var(--dsw-alias-label-secondary);
}

.ww-spine-footer[data-harvester-state="running"] .ww-spine-footer-status {
  animation: ww-harvester-shimmer 1.3s ease-in-out infinite;
}

.ww-spine-footer-status {
  min-width: 0;
  flex: 1;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-spine-harvester-dot {
  flex: none;
  font-size: 9px;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary);
}

.ww-spine-harvester-dot[data-harvester-dot="healthy"] {
  color: var(--dsw-alias-state-success-primary);
}

.ww-spine-harvester-dot[data-harvester-dot="running"] {
  color: var(--dsw-alias-brand-primary);
}

.ww-spine-harvester-dot[data-harvester-dot="error"] {
  color: var(--dsw-alias-state-error-primary);
}

.ww-spine-footer-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-spine-run-btn {
  appearance: none;
  flex: none;
  padding: 2px 7px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-spine-run-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}

.ww-spine-run-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

/* ========================================================================== */
/* Sprint 15 (D023) Clickable Sweeper Status -> Background AI Settings         */
/* ========================================================================== */

.ww-spine-footer-status-btn {
  appearance: none;
  padding: 2px 4px;
  margin: -2px -4px;
  border: 0;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.ww-spine-footer-status-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-spine-footer-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

/* ========================================================================== */
/* D021 + D022 Always-Visible Switcher & Flush-Right 24px Row Actions         */
/* ========================================================================== */

.ww-project-switcher-compact {
  width: auto;
  max-width: 220px;
}

.ww-project-switcher-trigger-compact {
  padding: 4px 8px;
  font-size: 12.5px;
  border-radius: var(--ww-radius-chip, 6px);
}

.ww-project-switcher-link-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
}

.ww-project-switcher-row-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-project-switcher-row {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  border-radius: var(--ww-radius-control, 10px);
  transition: background 120ms ease;
}

.ww-project-switcher-row-wrap:hover .ww-project-switcher-row,
.ww-project-switcher-row-wrap[data-row-menu-open="true"] .ww-project-switcher-row {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-project-switcher-row-wrap[data-active="true"] .ww-project-switcher-row {
  background: var(--dsw-alias-bg-layer-2);
}

.ww-project-switcher-row .ww-project-switcher-option {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 4px 6px 8px;
  background: transparent;
}

.ww-project-switcher-row .ww-project-switcher-option[data-active="true"] {
  background: transparent;
}

.ww-project-switcher-option-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.ww-project-switcher-row-trailing {
  position: relative;
  flex: 0 0 24px;
  width: 24px;
  height: 24px;
  margin-inline-end: 2px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.ww-project-switcher-more-btn {
  appearance: none;
  box-sizing: border-box;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.ww-project-switcher-more-btn-sr {
  position: absolute;
  inset: 0;
  opacity: 0;
}

.ww-project-switcher-row-wrap:hover .ww-project-switcher-more-btn-sr,
.ww-project-switcher-row-wrap:focus-within .ww-project-switcher-more-btn-sr,
.ww-project-switcher-row-wrap[data-row-menu-open="true"] .ww-project-switcher-more-btn-sr {
  opacity: 1;
}

.ww-project-switcher-row-wrap:hover .ww-project-switcher-check,
.ww-project-switcher-row-wrap:focus-within .ww-project-switcher-check,
.ww-project-switcher-row-wrap[data-row-menu-open="true"] .ww-project-switcher-check {
  opacity: 0;
}

.ww-project-switcher-more-btn:hover,
.ww-project-switcher-row-wrap[data-row-menu-open="true"] .ww-project-switcher-more-btn {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}

.ww-project-switcher-more-btn:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 1px;
  opacity: 1;
}

.ww-project-switcher-row-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 2px 0 4px;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-base);
}

.ww-project-switcher-row-menu-item {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  text-align: start;
  cursor: pointer;
}

.ww-project-switcher-row-menu-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-project-switcher-row-menu-danger {
  color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary));
}

.ww-project-switcher-rename-row,
.ww-project-switcher-remove-confirm {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-base);
}

.ww-project-switcher-rename-input {
  width: 100%;
  box-sizing: border-box;
}

.ww-project-switcher-inline-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.ww-project-switcher-remove-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-project-switcher-remove-body {
  margin: 0;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}

.ww-project-switcher-add-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-project-switcher-open-folders {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-project-switcher-section-label {
  padding: 2px 4px;
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
}

.ww-project-switcher-open-folder-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 6px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
}

.ww-project-switcher-open-folder-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.ww-project-switcher-open-folder-name {
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-project-switcher-backup-chip {
  flex: none;
  padding: 1px 5px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 10.5px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-project-switcher-open-folder-btn {
  appearance: none;
  flex: none;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--ww-accent);
  font: inherit;
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
}

.ww-project-switcher-open-folder-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-project-switcher-choose-btn {
  width: 100%;
  justify-content: center;
}

/* ========================================================================== */
/* Clean Chronological Catch up Feed (Single-Column max-width: 660px)         */
/* ========================================================================== */

.ww-catchup {
  box-sizing: border-box;
  width: 100%;
  max-width: 660px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 28px;
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-regular, 400);
}

.ww-catchup-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-catchup-head-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.ww-catchup-title {
  margin: 0;
  font-size: 20px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--dsw-alias-label-primary);
}

.ww-catchup-subtitle {
  margin: 0;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}

.ww-catchup-caught-up {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-state-success-primary);
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  white-space: nowrap;
}

.ww-catchup-action-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-catchup-action-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-catchup-action-btn:disabled,
.ww-catchup-dismiss-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.ww-catchup-action-btn:focus-visible,
.ww-catchup-dismiss-btn:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 1px;
}

.ww-catchup-dismiss-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}

.ww-catchup-dismiss-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}

.ww-catchup-dismiss-error {
  margin: 4px 0 0;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  color: var(--dsw-alias-state-error-primary);
}

.ww-catchup-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-catchup-section-head {
  display: flex;
  align-items: center;
}

.ww-catchup-section-title {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  color: var(--dsw-alias-label-primary);
}

/* Closed-by-default disclosure head: the whole title row is the hit target. */
.ww-catchup-section-toggle {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 2px 0;
  border: 0;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.ww-catchup-section-toggle:hover .ww-catchup-section-label {
  color: var(--dsw-alias-label-primary);
}

.ww-catchup-section-toggle:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 2px;
}

.ww-catchup-section-caret {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-catchup-section-chevron {
  display: block;
  width: 12px;
  height: 12px;
  transform: rotate(0deg);
  transition: transform 140ms ease;
}

.ww-catchup-section-toggle[aria-expanded="true"] .ww-catchup-section-chevron {
  transform: rotate(90deg);
}

.ww-catchup-section-label {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-catchup-section-count {
  flex: none;
  margin-inline-start: auto;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}

.ww-catchup-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 13px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-catchup-row-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-catchup-row-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ww-catchup-unread-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary);
  flex: none;
}

.ww-catchup-row-link {
  appearance: none;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}

.ww-catchup-row-link:hover {
  color: var(--dsw-alias-brand-primary);
}

.ww-catchup-row-meta {
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  color: var(--dsw-alias-label-tertiary);
}

.ww-catchup-row-body {
  margin: 0;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

.ww-catchup-row-side {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 1px;
}

.ww-catchup-empty-line {
  margin: 0;
  padding: 12px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-tertiary);
}
`.trim();

/**
 * Ref-counted `<style>` mount for `WikiWizSpine` and `CatchUpView`.
 * Safe no-op under headless `node --test` and zero outer-scope side effects for Lazy-CJS.
 */
export function mountCatchUpStyles(doc: Document | undefined = globalThis.document): () => void {
  if (!doc || !doc.head) {
    return () => {};
  }

  const selector = `style[data-plugin-css=${JSON.stringify(CATCHUP_STYLE_TAG_ID)}]`;
  const existing = doc.querySelector(selector) as HTMLStyleElement | null;
  if (existing) {
    existing.textContent = CATCHUP_VIEW_CSS;
    const prevRefs = Number.parseInt(existing.dataset.refCount ?? "1", 10);
    existing.dataset.refCount = String((Number.isFinite(prevRefs) ? prevRefs : 1) + 1);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const currentRefs = Number.parseInt(existing.dataset.refCount ?? "1", 10);
      const nextRefs = (Number.isFinite(currentRefs) ? currentRefs : 1) - 1;
      if (nextRefs <= 0) {
        existing.remove();
      } else {
        existing.dataset.refCount = String(nextRefs);
      }
    };
  }

  const styleEl = doc.createElement("style");
  styleEl.dataset.plugin = WIKIWIZ_UI_PACKAGE_ID;
  styleEl.dataset.pluginCss = CATCHUP_STYLE_TAG_ID;
  styleEl.dataset.refCount = "1";
  styleEl.textContent = CATCHUP_VIEW_CSS;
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
