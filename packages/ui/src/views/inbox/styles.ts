/**
 * View-Scoped Stylesheet for View 2: Review Queue (`WOS-7`, `WOS-23`).
 *
 * Enforces `spec-human-ui-and-reading-ergonomics` & `landmine-dsh-client-lazy-cjs-and-ui-primitives-ban`:
 * - 100% `--dsw-alias-*` / `--dsh-*` custom properties (zero hardcoded hex, rgb, or hsl colors)
 *   for seamless light and dark theme contrast (`body[data-ds-dark-theme]`).
 * - Borderless `68ch` typographic reading canvas for `Rendered preview` with generous breathing room.
 * - Zero external UI-primitive runtime imports; injected strictly via `useEffect`.
 */

import { WIKIWIZ_UI_PACKAGE_ID } from "../../identity.js";

export const INBOX_STYLE_TAG_ID = `${WIKIWIZ_UI_PACKAGE_ID}/inbox.css` as const;

export const INBOX_VIEW_CSS = `
.ww-inbox {
  --ww-radius-surface: 20px;
  --ww-radius-panel: 14px;
  --ww-radius-control: 10px;
  --ww-radius-chip: 6px;
  --ww-weight-regular: 400;
  --ww-weight-medium: 500;
  --ww-accent: var(--dsw-alias-link, var(--dsw-alias-state-business-primary, var(--dsw-alias-button-info-fill)));
  --ww-accent-subtle: color-mix(in srgb, var(--ww-accent) 12%, transparent);
  --ww-accent-border: color-mix(in srgb, var(--ww-accent) 38%, var(--dsw-alias-border-l2));
  --ww-soft-border: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  max-width: 660px;
  width: 100%;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

/* ========================================================================== */
/* Left Sidebar: Calm Queue & Collapsible Filters                             */
/* ========================================================================== */

.ww-inbox-queue {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.ww-inbox-queue-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.ww-inbox-heading {
  margin: 0;
  font-size: 16px;
  font-weight: var(--ww-weight-medium, 500);
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
}

.ww-inbox-subtitle {
  margin: 2px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.ww-inbox-filter-shell {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-inbox-toolbar-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-inbox-toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ww-inbox-filter-toggle,
.ww-inbox-refresh-btn {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
}

.ww-inbox-filter-toggle[aria-expanded="true"] {
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
}

.ww-inbox-scope-caption {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.ww-inbox-count-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 18px;
  padding: 3px 9px;
  border-radius: var(--ww-radius-control, 10px);
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}

.ww-inbox-count-chip:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-inbox-count-chip[aria-pressed="true"] {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
  border-color: var(--dsw-alias-brand-primary);
}

.ww-inbox-count-num {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-filters {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 12px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-inbox-filter-reset-row {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
}

.ww-inbox-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.ww-inbox-field-label {
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-caught-up {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: var(--ww-radius-chip, 6px);
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-state-success-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, transparent);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 24%, transparent);
}

.ww-inbox-stale-notice {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 4px 0 0;
  padding: 10px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 26%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, var(--dsw-alias-bg-layer-1));
  font-size: 12.5px;
  color: var(--dsw-alias-label-primary);
}

.ww-overlap-notice {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, var(--dsw-alias-bg-layer-1));
}

.ww-overlap-notice-title {
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-state-warn-primary);
}

.ww-overlap-notice-body {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}

.ww-overlap-section-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-overlap-link-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--ww-accent);
  cursor: pointer;
}

.ww-overlap-link-btn:hover {
  text-decoration: underline;
}

.ww-overlap-ready-note {
  padding: 6px 8px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-base);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.ww-overlap-keepboth-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
}

.ww-overlap-keepboth-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.ww-overlap-keepboth-body {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--ww-accent-subtle);
  font-size: 13px;
}

.ww-overlap-keepboth-label {
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-meta-sep {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.ww-inbox-group-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ww-inline-hunk-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
}

.ww-btn-ghost {
  border-color: transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
}

.ww-btn-ghost:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-inbox-cards {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0;
}

.ww-inbox-cards > li:not(.ww-inbox-group) + li:not(.ww-inbox-group) {
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
}

.ww-inbox-cards > li.ww-inbox-group + li.ww-inbox-group {
  margin-top: 14px;
}

.ww-inbox-card-shell {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 18px 0;
  border-radius: 0;
  border: none;
  background: transparent;
  transition: background 120ms ease;
}

.ww-inbox-card-shell[data-inbox-card-active="true"] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 4%, transparent);
}

.ww-inbox-card {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0;
  text-align: start;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
}

.ww-inbox-card-shell:hover,
.ww-inbox-group-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-inbox-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.ww-inbox-card-top-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.ww-inbox-card .ww-read-brief-v2-flat {
  padding: 0;
  border-bottom: none;
}

.ww-inbox-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 4px;
}

.ww-overlap-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ww-overlap-actions-primary,
.ww-overlap-actions-secondary {
  display: contents;
}

.ww-overlap-dismiss-btn {
  margin-inline-start: auto;
}

.ww-shell[data-ww-compact="true"] .ww-overlap-actions[data-overlap-has-ai="true"] {
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
}

.ww-shell[data-ww-compact="true"] .ww-overlap-actions[data-overlap-has-ai="true"] .ww-overlap-actions-primary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}

.ww-shell[data-ww-compact="true"] .ww-overlap-actions[data-overlap-has-ai="true"] .ww-overlap-actions-primary .ww-btn {
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  white-space: nowrap;
}

.ww-shell[data-ww-compact="true"] .ww-overlap-actions[data-overlap-has-ai="true"] .ww-overlap-actions-secondary {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

@media (max-width: 520px) {
  .ww-overlap-actions[data-overlap-has-ai="true"] {
    flex-direction: column;
    align-items: stretch;
    gap: 5px;
  }

  .ww-overlap-actions[data-overlap-has-ai="true"] .ww-overlap-actions-primary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
  }

  .ww-overlap-actions[data-overlap-has-ai="true"] .ww-overlap-actions-primary .ww-btn {
    height: 26px;
    padding: 0 8px;
    font-size: 12px;
    white-space: nowrap;
  }

  .ww-overlap-actions[data-overlap-has-ai="true"] .ww-overlap-actions-secondary {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }
}

.ww-inbox-card-btn {
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  white-space: nowrap;
}

.ww-inbox-card-diff-preview {
  padding-top: 6px;
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
}

.ww-inbox-combine-tray {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
}

.ww-inbox-combine-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 12px;
}

.ww-inbox-combine-copy-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 220px;
}

.ww-inbox-combine-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
}

.ww-inbox-combine-body {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.45;
}

.ww-inbox-combine-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ww-inbox-combine-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsh-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 180px;
  overflow: auto;
}

.ww-inbox-combine-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.45;
}

.ww-inbox-combine-status[data-inbox-combine-status="error"] {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}

.ww-inbox-replaces-meta {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-inbox-group {
  display: flex;
  flex-direction: column;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}

.ww-inbox-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 13px;
  border-bottom: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
  background: var(--dsw-alias-bg-layer-2);
}

.ww-inbox-group-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ww-inbox-group-pill {
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-inbox-group-rows {
  display: flex;
  flex-direction: column;
}

.ww-inbox-group-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 13px;
  transition: background 120ms ease;
}

.ww-inbox-group-row + .ww-inbox-group-row {
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
}

.ww-inbox-group-row[data-inbox-card-active="true"] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent);
}

.ww-inbox-recent-footer {
  padding-top: 6px;
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
}

.ww-inbox-recent-footer-link {
  appearance: none;
  border: none;
  background: transparent;
  padding: 4px 2px;
  font: inherit;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  text-align: start;
}

.ww-inbox-recent-footer-link:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
  text-decoration: underline;
}

.ww-inbox-recent-footer-link:disabled {
  cursor: default;
}

.ww-inbox-card:focus-visible,
.ww-inbox-count-chip:focus-visible,
.ww-inbox-inspect-tab:focus-visible,
.ww-inbox-segmented button:focus-visible,
.ww-inbox-recent-footer-link:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-inbox-card-action {
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-brand-primary);
}

.ww-inbox-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.38;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.ww-inbox-card-rationale {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.48;
  color: var(--dsw-alias-label-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ww-inbox-card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  padding-top: 2px;
}

.ww-inbox-card-source {
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-card-badges {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.ww-inbox-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  white-space: nowrap;
}

.ww-inbox-status-pending {
  color: var(--dsw-alias-state-warn-primary);
  border-color: var(--dsw-alias-state-warn-primary);
}

.ww-inbox-status-accepted,
.ww-inbox-status-edited-and-accepted {
  color: var(--dsw-alias-state-success-primary);
  border-color: var(--dsw-alias-state-success-primary);
}

.ww-inbox-status-rejected {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
}

.ww-inbox-status-superseded {
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-card-shell[data-inbox-proposal-undone="true"] .ww-inbox-card-title,
.ww-inbox-group-row[data-inbox-proposal-undone="true"] .ww-inbox-card-title {
  color: var(--dsw-alias-label-secondary);
}

/* ========================================================================== */
/* Right Column: Editorial Brief, Rendered Preview & Calm Certification Bar   */
/* ========================================================================== */

.ww-inbox-main-column {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

.ww-inbox-brief-surface {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.ww-inbox-brief-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-inbox-brief-eyebrow-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}

.ww-inbox-action-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: var(--ww-radius-chip, 6px);
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-brand-primary);
}

.ww-inbox-source-meta {
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

.ww-inbox-brief-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ww-inbox-pane-title {
  margin: 0;
  font-size: 23px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.28;
  letter-spacing: -0.018em;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.ww-inbox-why-callout {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 24%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, var(--dsw-alias-bg-layer-1));
}

.ww-inbox-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.ww-inbox-section-title {
  margin: 0;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-rationale {
  margin: 0;
  max-width: 72ch;
  font-size: 14px;
  line-height: 1.62;
  color: var(--dsw-alias-label-primary);
  white-space: pre-wrap;
}

.ww-inbox-provenance-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-inbox-provenance-label {
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-provenance {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ww-inbox-provenance-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  text-decoration: none;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-inbox-provenance-chip:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
}

.ww-inbox-provenance-wiki {
  color: var(--dsw-alias-brand-primary);
}

.ww-inbox-provenance-static {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.ww-inbox-provenance-unsafe {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 6px;
  border: 1px dashed var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  cursor: not-allowed;
}

.ww-inbox-provenance-chip:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-inbox-delta-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ww-inbox-delta-badge {
  font-size: 12px;
  padding: 3px 10px;
  white-space: normal;
}

/* ========================================================================== */
/* Primary Reading Tabs: Rendered Preview First, Markdown Diff Secondary      */
/* ========================================================================== */

.ww-inbox-inspect-tabs-wrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.ww-inbox-inspect-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}

.ww-inbox-inspect-tab {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px 10px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
}

.ww-inbox-inspect-tab:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-inbox-inspect-tab[aria-selected="true"] {
  color: var(--dsw-alias-label-primary);
  border-bottom-color: var(--dsw-alias-brand-primary);
}

.ww-inbox-diff-stat-pill {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}

.ww-inbox-preview-canvas {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 4px 0 12px;
  min-width: 0;
}

.ww-inbox-preview-meta-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.ww-inbox-preview-scopes {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 5px;
}

.ww-inbox-scope-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
}

.ww-inbox-code {
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11px;
}

.ww-inbox-diff-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.ww-inbox-diff-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-inbox-segmented {
  display: inline-flex;
  gap: 2px;
  padding: 4px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
}

.ww-inbox-segmented button {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  padding: 3px 9px;
  border-radius: var(--ww-radius-control, 10px);
  cursor: pointer;
}

.ww-inbox-segmented button[aria-pressed="true"] {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-inbox-diff {
  max-height: 460px;
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12px);
  line-height: 18px;
}

.ww-inbox-diff-row {
  display: grid;
  grid-template-columns: 44px 44px minmax(0, 1fr);
}

.ww-inbox-diff-num {
  color: var(--dsw-alias-label-tertiary);
  padding: 0 6px;
  text-align: end;
  user-select: none;
}

.ww-inbox-diff-text {
  margin: 0;
  padding: 0 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-primary);
}

.ww-inbox-diff-row[data-diff-line-kind="added"] {
  background: var(--dsw-alias-bg-layer-1);
}

.ww-inbox-diff-row[data-diff-line-kind="added"] .ww-inbox-diff-text,
.ww-inbox-diff-split .ww-inbox-diff-text[data-diff-cell-kind="added"] {
  border-inline-start: 3px solid var(--dsw-alias-state-success-primary);
}

.ww-inbox-diff-row[data-diff-line-kind="added"] .ww-inbox-diff-text::before,
.ww-inbox-diff-split .ww-inbox-diff-text[data-diff-cell-kind="added"]::before {
  content: "+ ";
  color: var(--dsw-alias-state-success-primary);
}

.ww-inbox-diff-row[data-diff-line-kind="removed"] {
  background: var(--dsw-alias-bg-base);
}

.ww-inbox-diff-row[data-diff-line-kind="removed"] .ww-inbox-diff-text,
.ww-inbox-diff-split .ww-inbox-diff-text[data-diff-cell-kind="removed"] {
  border-inline-start: 3px solid var(--dsw-alias-state-error-primary);
}

.ww-inbox-diff-row[data-diff-line-kind="removed"] .ww-inbox-diff-text::before,
.ww-inbox-diff-split .ww-inbox-diff-text[data-diff-cell-kind="removed"]::before {
  content: "− ";
  color: var(--dsw-alias-state-error-primary);
}

.ww-inbox-diff-split {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.ww-inbox-diff-split > div {
  min-width: 0;
}

.ww-inbox-diff-split > div + div {
  border-inline-start: 1px solid var(--dsw-alias-border-l3);
}

.ww-inbox-diff-split-head {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  padding: 4px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-inbox-diff-split-row {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
}

.ww-inbox-diff-plain {
  padding: 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  font-family: var(--dsh-font-family-text, system-ui, sans-serif);
}

/* ========================================================================== */
/* Calm Certification Bar & Feedback States                                   */
/* ========================================================================== */

.ww-inbox-cert-bar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-inbox-cert-bar-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-inbox-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ww-inbox-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 10.5px;
  line-height: 1;
}

.ww-inbox-kbd-primary {
  background: transparent;
  border-color: currentColor;
  color: inherit;
  opacity: 0.85;
}

.ww-inbox-confirm {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}

.ww-inbox-confirm-prompt {
  margin: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
}

.ww-inbox-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-inbox-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 220px;
  padding: 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12px);
  line-height: 1.55;
  resize: vertical;
}

.ww-inbox-textarea-compact {
  min-height: 96px;
  font-family: var(--dsh-font-family-text, system-ui, sans-serif);
  font-size: 13px;
}

.ww-inbox-textarea:focus {
  outline: var(--dsw-focus-ring-width, 2px) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-inbox-error {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12.5px;
}

.ww-inbox-notice {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-state-success-primary);
  color: var(--dsw-alias-state-success-primary);
  font-size: 12.5px;
}

.ww-inbox-empty {
  padding: 20px;
  border: 1px dashed var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-panel, 14px);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-inbox-empty-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-inbox-empty-body {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

.ww-inbox-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-inbox-muted {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

/* ========================================================================== */
/* In-Place Proposal Diff Hunks (WOS-28, D005 §3)                              */
/* ========================================================================== */

.ww-inline-hunks {
  --ww-accent: var(--dsw-alias-link, var(--dsw-alias-state-business-primary, var(--dsw-alias-button-info-fill)));
  --ww-accent-subtle: color-mix(in srgb, var(--ww-accent) 12%, transparent);
  --ww-accent-border: color-mix(in srgb, var(--ww-accent) 38%, var(--dsw-alias-border-l2));
  --ww-soft-border: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin: 14px 0;
  outline: none;
}

/* Flattened single soft-bordered shell (D020 §3); morphs in place cleanly. */
.ww-inline-hunk {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  min-height: 88px;
  padding: 14px 16px;
  border: 1px solid var(--ww-soft-border);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  transition: border-color 160ms ease, background-color 160ms ease;
}

.ww-inline-hunk-open-canvas {
  border: none;
  border-radius: 0;
  background: transparent;
  padding: 0;
  max-width: 68ch;
  gap: 14px;
}

.ww-inline-hunk-open-canvas-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  border: 1px solid var(--ww-soft-border);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-inline-hunk[data-inline-hunk-focused="true"]:not(.ww-inline-hunk-open-canvas) {
  border-color: var(--ww-accent);
  background: color-mix(in srgb, var(--ww-accent) 4%, var(--dsw-alias-bg-layer-1));
}

.ww-inline-hunk[data-inline-hunk-phase="certified"] {
  border-color: var(--dsw-alias-state-success-primary);
}

.ww-inline-hunk[data-inline-hunk-phase="dismissed"],
.ww-inline-hunk[data-inline-hunk-phase="undone"] {
  border-color: var(--dsw-alias-border-l3);
}

.ww-inline-hunk-head {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--ww-soft-border);
}

@media (max-width: 520px) {
  .ww-inline-hunk-head {
    flex-wrap: wrap;
    row-gap: 6px;
  }
}

.ww-inline-hunk-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
}

.ww-inline-hunk-source {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  letter-spacing: 0.01em;
  color: var(--dsw-alias-label-secondary);
}

.ww-inline-hunk-actions {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  white-space: nowrap;
}

.ww-inline-hunk-actions .ww-btn {
  white-space: nowrap;
  flex-shrink: 0;
}

@media (max-width: 420px) {
  .ww-inline-hunk-kbd {
    display: none;
  }
}

.ww-inline-hunk-kbd {
  margin-inline-start: 6px;
  padding: 1px 4px;
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 10px;
  line-height: 1.4;
  color: var(--dsw-alias-label-tertiary);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-chip, 6px);
}

.ww-btn-primary .ww-inline-hunk-kbd {
  color: inherit;
  border-color: currentColor;
  background: transparent;
  opacity: 0.88;
}

/* --- Word-level prose diff ------------------------------------------------ */

.ww-inline-hunk-diff {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13.5px;
  line-height: 1.62;
  color: var(--dsw-alias-label-primary);
}

.ww-inline-hunk-line {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ww-inline-hunk-line-changed {
  padding-inline-start: 10px;
  border-inline-start: 1px solid var(--ww-accent-border);
}

.ww-inline-hunk-heading {
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  color: var(--dsw-alias-label-primary);
}

.ww-inline-hunk-del {
  color: var(--dsw-alias-label-tertiary);
  text-decoration: line-through;
  text-decoration-color: var(--dsw-alias-state-error-primary);
  text-decoration-thickness: 1px;
}

.ww-inline-hunk-ins {
  color: var(--dsw-alias-label-primary);
  text-decoration: none;
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent);
  border-radius: 3px;
  padding: 0 1px;
}

/* --- Human property delta pills ------------------------------------------ */

.ww-inline-hunk-properties {
  display: flex;
  flex-wrap: wrap;
}

.ww-inline-hunk-delta-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ww-inline-hunk-delta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  box-sizing: border-box;
  padding: 3px 8px;
  font-size: 11.5px;
  line-height: 1.4;
  font-weight: var(--ww-weight-medium, 500);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-1);
  white-space: normal;
  overflow-wrap: anywhere;
}

/* --- Net-new draft mode --------------------------------------------------- */

.ww-inline-hunk-draft {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-inline-hunk-draft-title {
  margin: 0;
  font-size: 20px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--dsw-alias-label-primary);
}

.ww-inline-hunk-draft-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

/* --- Edit / dismiss editors ---------------------------------------------- */

.ww-inline-hunk-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-inline-hunk-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-inline-hunk-field-label {
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-inline-hunk-textarea {
  min-height: 180px;
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 12.5px;
  line-height: 1.55;
}

.ww-inline-hunk-input {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 10px;
  font: inherit;
  font-size: 12.5px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
}

.ww-inline-hunk-preview {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-base);
  max-height: 320px;
  overflow-y: auto;
}

/* --- Confirmation morph -------------------------------------------------- */

.ww-inline-hunk-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  font-size: 12.5px;
}

.ww-inline-hunk-confirm-text {
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-state-success-primary);
}

.ww-inline-hunk-confirm-undo {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ww-inline-hunk-confirm-sep {
  color: var(--dsw-alias-label-tertiary);
}

.ww-inline-hunk-undo {
  padding: 1px 6px;
  font-size: 12px;
}

.ww-inline-hunk-resolved {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

/* --- Notices & errors ---------------------------------------------------- */

.ww-inline-hunk-notice {
  margin: 0;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-control, 10px);
}

.ww-inline-hunk-error {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}

.ww-inline-hunk-muted {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

.ww-inline-hunk-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

/* --- Semantic 1-Pill + 2-Part Brief (D020) -------------------------------- */
/* Sentence case only, weights 400/500, and 100% theme tokens. */

.ww-reason-pill {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  white-space: nowrap;
  padding: 0;
  border-radius: 0;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
}

.ww-reason-pill-info {
  color: var(--ww-accent);
  background: transparent;
  border: none;
}

.ww-reason-pill-warn {
  color: var(--dsw-alias-state-warn-primary);
  background: transparent;
  border: none;
}

.ww-reason-pill-danger {
  color: var(--dsw-alias-state-error-primary);
  background: transparent;
  border: none;
}

.ww-read-brief-v2 {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 12px 14px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
  border-radius: var(--ww-radius-control, 10px);
}

.ww-read-brief-v2-flat {
  padding: 0 0 8px;
  border: none;
  border-bottom: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
  border-radius: 0;
  background: transparent;
}

.ww-read-brief-v2-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ww-read-brief-v2-origin {
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary);
}

.ww-read-brief-v2-summary {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.55;
  font-weight: 400;
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-primary);
}

.ww-read-brief-v2-quote {
  margin: 0;
  padding-inline-start: 10px;
  border-inline-start: 2px solid var(--dsw-alias-border-l2);
  font-size: 12.5px;
  line-height: 1.5;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary);
}

.ww-read-brief-v2-quote-prefix {
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.ww-read-brief-v2-impact {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.ww-read-brief-v2-impact-list {
  margin: 0;
  padding-inline-start: 16px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ww-read-brief-v2-impact-item {
  font-size: 12px;
  line-height: 1.48;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary);
}

.ww-inbox-brief-extras {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-inbox-conflict-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-inbox-team-automerge {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

/* --- Compare toggle, pure deletion indicator & Before/After blocks ------ */

.ww-read-compare {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: 8px;
  margin: 0;
}

.ww-read-compare-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.ww-read-compare-label {
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-read-prose-block {
  margin: 0;
  min-width: 0;
}

.ww-read-removed-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 24%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent);
  font-size: 12.5px;
}

.ww-inline-hunk-sources {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-inline-hunk-sources-toggle {
  appearance: none;
  border: none;
  background: transparent;
  padding: 2px 0;
  font: inherit;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  align-self: flex-start;
}

.ww-inline-hunk-sources-toggle:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-read-removed-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.ww-read-removed-label {
  font-weight: 500;
  color: var(--dsw-alias-state-error-primary);
}

.ww-read-removed-preview {
  color: var(--dsw-alias-label-tertiary);
  text-decoration: line-through;
}

.ww-read-removed-link {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  color: var(--ww-accent);
  cursor: pointer;
}

.ww-read-compare-blocks {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: 10px;
  margin: 0;
}

.ww-read-compare-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  margin: 0;
}

.ww-read-compare-pane {
  min-width: 0;
  overflow-wrap: anywhere;
  padding: 10px 12px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
  border-radius: var(--ww-radius-control, 10px);
}

.ww-inline-hunk .ww-read-compare-pane {
  border: none;
  border-radius: 0;
  background: transparent;
  padding: 8px 0;
}

.ww-inline-hunk .ww-read-compare-pane + .ww-read-compare-pane {
  border-top: 1px solid var(--ww-soft-border);
  padding-top: 10px;
}

.ww-read-compare-pane-after {
  border-color: var(--ww-accent-border);
  background: color-mix(in srgb, var(--ww-accent) 4%, var(--dsw-alias-bg-layer-1));
}

.ww-read-compare-pane-head {
  margin-bottom: 6px;
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}

/* --- Unified Recent Changes Timeline (D018 + D019) ------------------------ */

.ww-recent {
  --ww-accent: var(--dsw-alias-link, var(--dsw-alias-state-business-primary, var(--dsw-alias-button-info-fill)));
  --ww-soft-border: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  max-width: 780px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ww-recent-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ww-recent-head-top {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-recent-head-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-recent-title {
  margin: 0;
  font-size: 20px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-recent-subtitle {
  margin: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}

.ww-recent-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ww-recent-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-recent-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 13px 15px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l2));
  background: var(--dsw-alias-bg-layer-1);
}

.ww-recent-row-head {
  display: flex;
  flex-wrap: nowrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.ww-recent-batch-title {
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
  min-width: 0;
}

.ww-recent-row.is-undone .ww-recent-batch-title {
  color: var(--dsw-alias-label-secondary);
}

.ww-recent-meta {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
  flex-shrink: 0;
}

.ww-sweep-children {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
  margin-top: 2px;
  min-width: 0;
}

.ww-sweep-child {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 0 10px 12px;
  border-left: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l3));
  margin-left: 3px;
  min-width: 0;
}

.ww-sweep-child + .ww-sweep-child {
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
}

.ww-sweep-child-head {
  display: flex;
  flex-wrap: nowrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.ww-sweep-child-title {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  text-align: start;
}

.ww-sweep-child-title:hover {
  color: var(--ww-accent);
  text-decoration: underline;
}

.ww-sweep-child.is-undone .ww-sweep-child-title {
  color: var(--dsw-alias-label-secondary);
}

.ww-sweep-child-summary {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.45;
}

.ww-sweep-child-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ww-recent-origin-text {
  color: var(--dsw-alias-label-secondary);
}

.ww-recent-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
}

.ww-recent-row-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ww-recent-row-title {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  text-align: start;
}

.ww-recent-row-title:hover {
  color: var(--ww-accent);
  text-decoration: underline;
}

.ww-recent-origin-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--ww-soft-border, var(--dsw-alias-border-l3));
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
}

.ww-recent-undone-badge {
  color: var(--dsw-alias-state-warn-primary);
  font-size: 12px;
  font-weight: 500;
}

.ww-recent-time {
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-recent-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ww-recent-summary {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

.ww-recent-verified-tag {
  color: var(--dsw-alias-state-success-primary);
  font-weight: 500;
}

.ww-recent-ask-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

.ww-recent-ask-saved {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-state-success-primary);
}

.ww-recent-diff-wrap {
  padding-top: 4px;
  border-top: 1px solid var(--ww-soft-border);
}

.ww-recent-technical {
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-recent-technical-body {
  padding-top: 4px;
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
}

/* --- stale-base guard (WOS-47) ------------------------------------------ */

.ww-inline-hunk-stale {
  margin: 0;
}

.ww-inline-hunk-stale-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

@media (max-width: 960px) {
  .ww-read-compare-group {
    grid-template-columns: minmax(0, 1fr);
  }
}

`.trim();

/**
 * Ref-counted `<style>` mount for the Inbox & inline-draft stylesheet (`WOS-162`).
 * De-duplicated by tag id so unmounting `InboxView` or `RecentChangesView` while `WikiWebShell`
 * remains mounted never strips styles from inline document drafts. No-ops without a document.
 */
export function mountInboxStyles(doc: Document | undefined = globalThis.document): () => void {
  if (!doc || !doc.head) {
    return () => {};
  }

  const selector = `style[data-plugin-css=${JSON.stringify(INBOX_STYLE_TAG_ID)}]`;
  const existing = doc.querySelector(selector) as HTMLStyleElement | null;
  if (existing) {
    existing.textContent = INBOX_VIEW_CSS;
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
  styleEl.dataset.pluginCss = INBOX_STYLE_TAG_ID;
  styleEl.dataset.refCount = "1";
  styleEl.textContent = INBOX_VIEW_CSS;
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
