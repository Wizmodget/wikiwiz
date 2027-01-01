/**
 * View-Scoped Token Stylesheet for the floating `⌘K` Dual-Mode Palette
 * (`src/client/views/cmdk/**`, `WOS-30`).
 *
 * `landmine-dsh-client-lazy-cjs-and-ui-primitives-ban` guardrail compliance:
 * - 100% DSH `--dsw-alias-*` / `--dsh-*` CSS custom properties for automatic light/dark
 *   parity (`body[data-ds-dark-theme]`) with zero hardcoded color literals.
 * - Rendered declaratively by React inside the mounted palette (never injected at outer
 *   script scope, never appended to `document.head`), so it is HMR-safe and unmounts with
 *   the component.
 */

export const CMDK_STYLE_TAG_ATTRIBUTE = "cmdk" as const;

/** Uniform selectable row height (px) — the gliding highlight slides by whole rows. */
export const CMDK_ROW_HEIGHT_PX = 44;

/**
 * Two-line FTS5 passage row height (px) — title plus its 1-line body `snippet` (`WOS-37`).
 * Kept in lockstep with `.ww-cmdk-row[data-cmdk-row-variant="passage"]` so the gliding
 * highlight still lands on whole rows.
 */
export const CMDK_PASSAGE_ROW_HEIGHT_PX = 60;

/** Uniform non-selectable group heading height (px). */
export const CMDK_GROUP_HEADING_HEIGHT_PX = 26;

export const CMDK_VIEW_CSS = `
.ww-cmdk-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: var(--dsw-alias-bg-mask, color-mix(in srgb, var(--dsw-alias-bg-base) 64%, transparent));
}

.ww-cmdk-dialog {
  --ww-radius-surface: 20px;
  --ww-radius-panel: 14px;
  --ww-radius-control: 10px;
  --ww-radius-chip: 6px;
  --ww-weight-regular: 400;
  --ww-weight-medium: 500;
  box-sizing: border-box;
  position: fixed;
  top: max(11vh, calc(var(--dsh-frame-top-clearance, 0px) + 12px));
  left: 50%;
  z-index: 91;
  display: flex;
  flex-direction: column;
  width: min(640px, calc(100vw - 32px));
  max-height: 74vh;
  overflow: hidden;
  transform: translateX(-50%);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-elevation-stroke-color, var(--dsw-alias-border-l2));
  border-radius: var(--ww-radius-surface, 20px);
  box-shadow: 0 18px 42px -18px var(--dsw-elevation-stroke-color, transparent);
  font-weight: var(--ww-weight-regular, 400);
}

@media (max-width: 767px) {
  .ww-cmdk-dialog {
    top: max(20px, calc(var(--dsh-frame-top-clearance, 0px) + 12px));
    width: calc(100vw - 24px);
    max-height: 80vh;
  }

  .ww-cmdk-search-row {
    flex-wrap: wrap;
  }
}

@media (max-width: 520px) {
  .ww-cmdk-row[data-cmdk-row-kind="action"] {
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 2px;
    height: auto;
    min-height: ${CMDK_PASSAGE_ROW_HEIGHT_PX}px;
    padding: 8px 10px;
  }

  .ww-cmdk-row[data-cmdk-row-kind="action"] .ww-cmdk-row-title,
  .ww-cmdk-row[data-cmdk-row-kind="action"] .ww-cmdk-row-hint {
    flex: 0 0 auto;
    width: 100%;
    overflow: visible;
    text-overflow: clip;
    white-space: normal;
  }

  .ww-cmdk-row[data-cmdk-row-kind="action"] .ww-cmdk-row-hint {
    line-height: 1.35;
  }

  .ww-cmdk-glide {
    display: none;
  }

  .ww-cmdk-row[data-active="true"] {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.ww-cmdk-search-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-cmdk-mode-chip {
  flex: 0 0 auto;
  padding: 3px 9px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

button.ww-cmdk-mode-chip {
  cursor: pointer;
}

button.ww-cmdk-mode-chip:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--ww-accent));
  outline-offset: 2px;
}

.ww-cmdk-mode-chip[data-mode="ask"] {
  border-color: var(--ww-accent, var(--dsw-alias-link));
  color: var(--ww-accent, var(--dsw-alias-link));
  background: var(--ww-accent-subtle, var(--dsw-alias-interactive-hover));
}

.ww-cmdk-input {
  flex: 1 1 180px;
  min-width: 0;
  border: 0;
  outline: 0;
  padding: 2px 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-text, inherit);
  font-size: 15px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 22px;
}

.ww-cmdk-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.ww-cmdk-input:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
  border-radius: var(--ww-radius-chip, 6px);
}

.ww-cmdk-ask-intent {
  flex: 0 0 auto;
  color: var(--dsw-alias-brand-primary);
  font-size: 11px;
  font-weight: var(--ww-weight-regular, 400);
  white-space: nowrap;
}

.ww-cmdk-ask-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 6px 2px;
}

.ww-cmdk-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 8px 10px;
}

.ww-cmdk-list {
  position: relative;
  display: flex;
  flex-direction: column;
}

.ww-cmdk-glide {
  position: absolute;
  left: 0;
  right: 0;
  height: ${CMDK_ROW_HEIGHT_PX}px;
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-interactive-bg-hover);
  pointer-events: none;
  transition: transform 120ms cubic-bezier(0.2, 0, 0.2, 1);
}

.ww-cmdk-group-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  height: ${CMDK_GROUP_HEADING_HEIGHT_PX}px;
  padding: 0 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  text-transform: none;
}

.ww-cmdk-row {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 10px;
  box-sizing: border-box;
  width: 100%;
  height: ${CMDK_ROW_HEIGHT_PX}px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-text, inherit);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}

.ww-cmdk-row:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: -2px;
}

.ww-cmdk-row[data-active="true"] .ww-cmdk-row-title {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-cmdk-row-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-cmdk-row-hint {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-cmdk-row-meta {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ww-cmdk-row-origin,
.ww-cmdk-source-origin {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--ww-accent-subtle, var(--dsw-alias-interactive-hover));
  color: var(--ww-accent, var(--dsw-alias-link));
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 16px;
  white-space: nowrap;
}

/* WOS-37 FTS5 body-match passage rows: title with its 1-line SQLite snippet beneath. */
.ww-cmdk-row[data-cmdk-row-variant="passage"] {
  height: ${CMDK_PASSAGE_ROW_HEIGHT_PX}px;
  align-items: center;
}

.ww-cmdk-row-body {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
  min-width: 0;
  flex: 1 1 auto;
}

.ww-cmdk-row-snippet {
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-cmdk-row[data-active="true"] .ww-cmdk-row-snippet {
  color: var(--dsw-alias-label-secondary);
}

.ww-cmdk-snippet-mark {
  background: var(--ww-accent-subtle, var(--dsw-alias-interactive-hover));
  color: var(--dsw-alias-label-primary);
  border-radius: 3px;
  padding: 0 2px;
  font-weight: var(--ww-weight-medium, 500);
}

/* WOS-37 / D023 honest passages + Ask in chat handoff view for search.askCited. */
.ww-cmdk-passages-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 2px 6px;
}

.ww-cmdk-passages-heading {
  margin: 0;
  padding: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
}

.ww-cmdk-handoff-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ww-cmdk-handoff-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--ww-accent, var(--dsw-alias-link));
  border-radius: var(--ww-radius-control, 10px);
  background: var(--ww-accent-subtle, var(--dsw-alias-interactive-hover));
  color: var(--ww-accent, var(--dsw-alias-link));
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 16px;
  white-space: nowrap;
  cursor: pointer;
}

.ww-cmdk-handoff-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-cmdk-handoff-btn:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--ww-accent, var(--dsw-alias-link)));
  outline-offset: 2px;
}

.ww-cmdk-handoff-status {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  white-space: nowrap;
}

.ww-cmdk-handoff-btn-secondary {
  border-color: var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
}

.ww-cmdk-handoff-btn-secondary:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-cmdk-handoff-pre {
  margin: 0 0 10px;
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
  max-height: 160px;
  overflow: auto;
}

.ww-cmdk-passages-note {
  margin: 0;
  padding: 0 2px 10px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
}

.ww-cmdk-empty {
  margin: 0;
  padding: 18px 10px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  line-height: 20px;
}

.ww-cmdk-notice {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 8px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.ww-cmdk-notice strong {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
}

.ww-cmdk-notice[data-tone="error"] {
  border-color: var(--dsw-alias-state-error-primary);
}

.ww-cmdk-notice[data-tone="warn"] {
  border-color: var(--dsw-alias-state-warn-primary);
}

.ww-cmdk-answer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 4px;
}

.ww-cmdk-answer-heading {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
}

.ww-cmdk-answer-prose {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 24px;
}

.ww-cmdk-sentence {
  border-radius: var(--ww-radius-chip, 6px);
  transition: background-color 120ms ease;
}

.ww-cmdk-sentence[data-highlighted="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  box-shadow: 0 0 0 2px var(--dsw-alias-interactive-bg-hover);
}

.ww-cmdk-sentence + .ww-cmdk-sentence {
  margin-left: 4px;
}

.ww-cmdk-citation {
  display: inline-flex;
  align-items: center;
  margin: 0 1px 0 3px;
  padding: 0 5px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--ww-accent, var(--dsw-alias-link));
  font-family: var(--dsw-font-mono, var(--dsh-font-family-code, monospace));
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 18px;
  vertical-align: 1px;
  cursor: pointer;
}

.ww-cmdk-citation[data-highlighted="true"] {
  border-color: var(--ww-accent, var(--dsw-alias-link));
  background: var(--ww-accent-subtle, var(--dsw-alias-interactive-hover));
  color: var(--ww-accent, var(--dsw-alias-link));
}

.ww-cmdk-citation:focus-visible,
.ww-cmdk-source:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--ww-accent, var(--dsw-alias-link)));
  outline-offset: 2px;
}

.ww-cmdk-sources {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 6px 8px 10px;
}

.ww-cmdk-sources-label {
  padding: 4px 6px 6px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
}

.ww-cmdk-source {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px;
  border: 1px solid transparent;
  border-top-color: var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-text, inherit);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}

.ww-cmdk-source:hover,
.ww-cmdk-source[data-highlighted="true"] {
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
}

.ww-cmdk-source-number {
  flex: 0 0 auto;
  color: var(--ww-accent, var(--dsw-alias-link));
  font-family: var(--dsw-font-mono, var(--dsh-font-family-code, monospace));
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
}

.ww-cmdk-source-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ww-cmdk-source-title {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-cmdk-source-excerpt {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.ww-cmdk-source-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}

.ww-cmdk-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 8px 14px;
  border-top: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.ww-cmdk-footer-spacer {
  flex: 1 1 auto;
}
`.trim();
