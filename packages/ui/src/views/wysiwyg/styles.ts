/**
 * Zero-dependency stylesheet for the Markdown-Backed WYSIWYG Document Editor (`D006`, `WOS-38`).
 *
 * Obeys `spec-human-ui-and-reading-ergonomics.md` §2.1 craft guardrails: semantic `--ww-accent*`
 * tokens only (zero hardcoded hex/rgb/hsl), concentric `20/14/10/6px` radii, `400`/`500` font
 * weights only, zero `text-transform: uppercase`, and a calm `68ch` prose measure.
 *
 * Mounted once per editor through a de-duplicated `<style>` tag, mirroring the Atlas convention.
 */

import { WIKIWIZ_UI_PACKAGE_ID } from "../../identity.js";

export const WYSIWYG_STYLE_TAG_ID = `${WIKIWIZ_UI_PACKAGE_ID}/wysiwyg.css` as const;

export const WYSIWYG_VIEW_CSS = `
/* Author display:flex rules outrank the UA [hidden] rule, so hide explicitly. */
.ww-wy [hidden],
.ww-wy-props [hidden] {
  display: none;
}

.ww-wy {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.ww-wy-props {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-wy-props-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0 6px;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-secondary);
}

.ww-wy-props-summary-text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.ww-wy-props-toggle {
  appearance: none;
  flex: none;
  border: 1px solid transparent;
  background: transparent;
  padding: 2px 6px;
  margin-inline-start: -6px;
  border-radius: var(--ww-radius-control, 10px);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
}

.ww-wy-props-toggle:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-wy-props-toggle:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-wy-props-drawer {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-wy-props-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}

.ww-wy-props-advanced {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-wy-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.ww-wy-title-input {
  flex: 1 1 320px;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 4px 0;
  border: 0;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 22px;
  font-weight: var(--ww-weight-medium, 500);
  letter-spacing: -0.02em;
  line-height: 1.28;
}

.ww-wy-title-input:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 2px;
}

.ww-wy-prop-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-wy-prop-field input,
.ww-wy-prop-field select {
  box-sizing: border-box;
  min-width: 0;
}

.ww-wy-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.ww-wy-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--ww-accent-border);
  background: var(--ww-accent-subtle);
  color: var(--ww-accent);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  cursor: pointer;
}

.ww-wy-chip:hover {
  border-color: var(--ww-accent);
}

.ww-wy-chip-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 24ch;
}

.ww-wy-scope-add {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding-top: 2px;
}

.ww-wy-scope-add input {
  min-width: 180px;
  flex: 1 1 180px;
}

.ww-wy-source {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-wy-source-hint {
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-secondary);
}

.ww-wy-source-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 320px;
  padding: 12px 14px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12.5px);
  line-height: 1.6;
  resize: vertical;
}

.ww-wy-toolbar {
  position: sticky;
  top: -20px;
  z-index: 6;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 2px;
  margin-top: 4px;
  padding: 4px 6px;
  overflow-x: auto;
  scrollbar-width: none;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  box-shadow: 0 -2px 0 2px var(--dsw-alias-bg-layer-page, var(--dsw-alias-bg-base));
}

.ww-wy-toolbar::-webkit-scrollbar {
  display: none;
}

.ww-wy-tool-slot {
  display: contents;
}

.ww-wy-tool-sep {
  flex: none;
  width: 1px;
  height: 16px;
  margin: 0 3px;
  background: var(--dsw-alias-border-l2);
}

.ww-wy-tool {
  box-sizing: border-box;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 26px;
  padding: 0 5px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid transparent;
  background: none;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1;
  cursor: pointer;
}

.ww-wy-tool:hover {
  background: var(--ww-accent-subtle);
  border-color: var(--ww-accent-border);
  color: var(--dsw-alias-label-primary);
}

.ww-wy-tool[aria-pressed="true"] {
  background: var(--ww-accent-subtle);
  border-color: var(--ww-accent-border);
  color: var(--ww-accent);
}

.ww-wy-tool:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-wy-tool-strong {
  font-weight: var(--ww-weight-medium, 500);
}

.ww-wy strong,
.ww-wy-blocks strong {
  font-weight: var(--ww-weight-medium, 500);
}

.ww-wy-tool-em {
  font-style: italic;
}

.ww-wy-blocks {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 68ch;
  min-width: 0;
}

.ww-wy-block {
  position: relative;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  padding: 2px 6px;
  min-width: 0;
}

.ww-wy-block:hover {
  border-color: var(--dsw-alias-border-l3);
}

.ww-wy-block-focused {
  border-color: var(--ww-accent-border);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-wy-block-heading {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
}

.ww-wy-h1 {
  font-size: 22px;
}

.ww-wy-h2 {
  font-size: 18px;
}

.ww-wy-h3 {
  font-size: 15.5px;
}

.ww-wy-h4,
.ww-wy-h5,
.ww-wy-h6 {
  font-size: 14px;
}

.ww-wy-paragraph {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ww-wy-input {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--ww-radius-chip, 6px);
  background: none;
  color: inherit;
  font: inherit;
  line-height: inherit;
  resize: vertical;
  overflow: hidden;
}

.ww-wy-input:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-wy-input-mono {
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12.5px);
}

.ww-wy-code-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  padding: 8px 10px;
}

.ww-wy-code-language {
  align-self: flex-start;
  box-sizing: border-box;
  width: 140px;
  padding: 2px 6px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11.5px;
}

.ww-wy-code-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 72px;
  padding: 6px 8px;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12.5px);
  line-height: 1.6;
  resize: vertical;
}

.ww-wy-quote {
  margin: 0;
  padding: 2px 0 2px 12px;
  border-inline-start: 3px solid var(--ww-accent);
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  line-height: 1.7;
  white-space: pre-wrap;
}

.ww-wy-callout {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--ww-accent-border);
  background: var(--ww-accent-subtle);
}

.ww-wy-callout-head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.ww-wy-callout-tone {
  box-sizing: border-box;
  padding: 2px 6px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--ww-accent-border);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
}

.ww-wy-list {
  margin: 0;
  padding-inline-start: 22px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 14px;
  line-height: 1.7;
  color: var(--dsw-alias-label-primary);
}

.ww-wy-list-item {
  min-width: 0;
}

.ww-wy-list-sub {
  margin-inline-start: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-wy-table-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-x: auto;
}

.ww-wy-table {
  border-collapse: collapse;
  min-width: 100%;
  font-size: 13px;
  line-height: 1.6;
}

.ww-wy-table th,
.ww-wy-table td {
  border: 1px solid var(--dsw-alias-border-l2);
  padding: 4px 6px;
  text-align: start;
  vertical-align: top;
  min-width: 90px;
}

.ww-wy-table th {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-wy-cell-input {
  box-sizing: border-box;
  width: 100%;
  padding: 3px 5px;
  border: 1px solid var(--ww-accent-border);
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  line-height: 1.5;
  white-space: pre-wrap;
  field-sizing: content;
  resize: none;
}

.ww-wy-cell-rich {
  min-height: 22px;
  padding: 3px 5px;
  border-radius: var(--ww-radius-chip, 6px);
  line-height: 1.5;
  white-space: normal;
  word-break: break-word;
  cursor: text;
}

.ww-wy-cell-rich:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-wy-th-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}

.ww-wy-divider {
  height: 1px;
  margin: 6px 0;
  background: var(--dsw-alias-border-l2);
}

.ww-wy-block-actions {
  display: flex;
  gap: 2px;
  align-items: center;
  padding-top: 2px;
}

.ww-wy-block-action {
  box-sizing: border-box;
  height: 22px;
  padding: 0 6px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid transparent;
  background: none;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
}

.ww-wy-block-action:hover {
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}

.ww-wy-add-block {
  align-self: flex-start;
  padding: 4px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px dashed var(--dsw-alias-border-l2);
  background: none;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
}

.ww-wy-add-block:hover {
  border-color: var(--ww-accent-border);
  color: var(--dsw-alias-label-primary);
}

.ww-wy-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 4px;
  padding: 6px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-alias-shadow-popover, none);
  max-height: 260px;
  overflow-y: auto;
}

.ww-wy-menu-title {
  padding: 2px 6px 4px;
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-wy-menu-search {
  box-sizing: border-box;
  width: 100%;
  margin-bottom: 4px;
  padding: 4px 8px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12.5px;
}

.ww-wy-menu-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 5px 8px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid transparent;
  background: none;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  text-align: start;
  cursor: pointer;
}

.ww-wy-menu-item:hover {
  background: var(--ww-accent-subtle);
  border-color: var(--ww-accent-border);
}

.ww-wy-menu-empty {
  padding: 6px 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.ww-wy-menu-meta {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
}

.ww-wy-wikilink {
  display: inline;
  padding: 1px 5px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--ww-accent-subtle);
  color: var(--ww-accent);
  font-weight: var(--ww-weight-regular, 400);
  text-decoration: none;
  white-space: nowrap;
}

.ww-wy-wikilink:hover {
  text-decoration: underline;
}

.ww-wy-inline-code {
  padding: 1px 4px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 0.92em;
}

.ww-wy-inline-link {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 2px 4px;
  font: inherit;
  color: var(--ww-accent);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

.ww-wy-prop-field[hidden],
.ww-wy-cell-input[hidden],
.ww-wy-cell-rich[hidden] {
  display: none;
}

.ww-wy-empty {
  padding: 14px 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.6;
}
`.trim();

/**
 * Ref-counted `<style>` mount for the WYSIWYG stylesheet (`WOS-162`).
 * Safe no-op under the offline `node --test` harness.
 */
export function mountWysiwygStyles(doc: Document | undefined = globalThis.document): () => void {
  if (!doc || !doc.head) {
    return () => {};
  }

  const selector = `style[data-plugin-css=${JSON.stringify(WYSIWYG_STYLE_TAG_ID)}]`;
  const existing = doc.querySelector(selector) as HTMLStyleElement | null;
  if (existing) {
    existing.textContent = WYSIWYG_VIEW_CSS;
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
  styleEl.dataset.pluginCss = WYSIWYG_STYLE_TAG_ID;
  styleEl.dataset.refCount = "1";
  styleEl.textContent = WYSIWYG_VIEW_CSS;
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
