/**
 * WikiWiz Reconciled Two-Mode Shell & Shared Token Stylesheet (`D005`, `WOS-31`).
 *
 * Enforces:
 * - `landmine-dsh-sidebar-main-slot-and-chrome-clearance`:
 *   - `[data-platform="darwin"]` top clearance via `var(--dsh-frame-top-clearance, 0px)` on both
 *     the left `234px` spine drag strip and the right stage header without double-padding Windows
 *     (`html[data-windows-titlebar]`).
 *   - Collapsed-sidebar macOS traffic-light & `shell.leading` clearance via
 *     `var(--dsh-frame-leading-clearance, 0px)` (`padding-inline-start: max(var(--wikiwiz-page-inset), var(--dsh-frame-leading-clearance, 0px))`
 *     when the spine collapses on `< 768px`, and `calc(var(--dsh-frame-leading-clearance, 0px) - var(--wikiwiz-spine-width))`
 *     alongside the `234px` spine on desktop).
 *   - `< 768px` narrow viewport `20px` horizontal inset and collapsible chapter spine sheet.
 *   - `data-window-drag` top strip with `-webkit-app-region: no-drag; app-region: no-drag;` on all interactive controls.
 * - `spec-human-ui-and-reading-ergonomics` & `landmine-dsh-client-lazy-cjs-and-ui-primitives-ban`:
 *   - 100% `--dsw-alias-*`, `--dsh-*`, and `--ww-*` CSS custom properties (zero hex/rgb/hsl literals).
 *   - Strictly `400` and `500` font weights, zero `text-transform: uppercase`, concentric `20/14/10/6px` radii.
 *   - Injected ONLY inside `apply(ctx)` via `ctx.effect(...)`, never at outer script evaluation time.
 */

import type { WikiWizDisposer } from "../identity.js";
import { WIKIWIZ_UI_PACKAGE_ID } from "../identity.js";
import { WIKIWIZ_DESIGN_SYSTEM_CSS } from "../design-system/styles.js";

export const WIKIWEB_STYLE_TAG_ID = `${WIKIWIZ_UI_PACKAGE_ID}/shell.css` as const;

const SHELL_CHROME_CSS = `
.ww-shell {
  --wikiwiz-spine-width: 234px;
  --wikiwiz-page-inset: clamp(24px, 3.5vw, 40px);
  --wikiwiz-header-top-inset: 12px;
  box-sizing: border-box;
  position: relative;
  display: flex;
  flex-direction: row;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-text, system-ui, -apple-system, sans-serif);
  font-size: var(--dsh-content-font-size, 14px);
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  overflow: hidden;
}

.ww-spine-shell {
  box-sizing: border-box;
  flex: none;
  width: var(--wikiwiz-spine-width, 234px);
  min-width: var(--wikiwiz-spine-width, 234px);
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-1);
}

.ww-spine-drag-clearance {
  box-sizing: border-box;
  flex: none;
  width: 100%;
  height: 0;
  background: var(--dsw-alias-bg-layer-1);
  border-inline-end: 1px solid var(--dsw-alias-border-l2);
}

[data-platform="darwin"] .ww-spine-drag-clearance {
  height: var(--dsh-frame-top-clearance, 0px);
}

.ww-spine-shell > .ww-spine {
  flex: 1;
  min-height: 0;
}

.ww-spine-backdrop {
  display: none;
}

.ww-spine-mobile-bar {
  display: none;
}

.ww-btn.ww-spine-toggle-btn {
  display: none;
}

.ww-stage {
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  overflow: hidden;
}

.ww-header {
  box-sizing: border-box;
  flex: none;
  display: flex;
  flex-direction: column;
  padding-top: var(--wikiwiz-header-top-inset);
  padding-bottom: 12px;
  padding-inline-start: max(
    var(--wikiwiz-page-inset),
    calc(var(--dsh-frame-leading-clearance, 0px) - var(--wikiwiz-spine-width, 234px))
  );
  padding-inline-end: var(--wikiwiz-page-inset);
  background: var(--dsw-alias-bg-base);
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

[data-platform="darwin"] .ww-header {
  padding-top: calc(var(--wikiwiz-header-top-inset) + var(--dsh-frame-top-clearance, 0px));
}

/* ==========================================================================
   Compact drawer mode, container-driven (D013, WOS-88)
   --------------------------------------------------------------------------
   Media queries measure the WINDOW, so a 340px Code-OSS Activity Bar sidebar on a 1440px monitor
   would otherwise report "wide" and clip horizontally. WikiWebShell measures its own root element
   and stamps data-ww-compact (isCompactWikiWebViewport: width <= 720px), so these rules apply per
   mounted instance. No backtick characters inside this template literal
   (landmine-css-template-literal-backticks).
   ========================================================================== */
.ww-shell[data-ww-compact="true"] {
  --wikiwiz-page-inset: 16px;
}

.ww-shell[data-ww-compact="true"] .ww-header {
  --wikiwiz-page-inset: 10px;
  min-height: 44px;
  padding-top: 0;
  padding-bottom: 0;
  padding-inline-start: max(var(--wikiwiz-page-inset), var(--dsh-frame-leading-clearance, 0px));
  padding-inline-end: 10px;
  justify-content: center;
}

.ww-shell[data-ww-compact="true"] .ww-header-bar {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 44px;
}

.ww-shell[data-ww-compact="true"] .ww-stage-leading {
  flex: 1 1 auto;
  min-width: 0;
  gap: 6px;
}

.ww-shell[data-ww-compact="true"] .ww-toolbar {
  flex: none;
  flex-wrap: nowrap;
  gap: 4px;
}

.ww-shell[data-ww-compact="true"] .ww-btn.ww-spine-toggle-btn {
  display: inline-flex;
}

.ww-shell[data-ww-compact="true"] .ww-breadcrumb {
  display: none;
}

.ww-shell[data-ww-compact="true"] .ww-header-project-switcher {
  min-width: 0;
  flex: 0 1 auto;
  max-width: 156px;
}

.ww-shell[data-ww-compact="true"] .ww-header-project-switcher button {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-shell[data-ww-compact="true"] .ww-expand-icon-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  flex: none;
}

.ww-shell[data-ww-compact="true"] .ww-breadcrumb-chapter,
.ww-shell[data-ww-compact="true"] .ww-breadcrumb-sep {
  display: none;
}

@media (max-width: 520px) {
  .ww-breadcrumb {
    display: none;
  }
}

.ww-shell[data-ww-compact="true"] .ww-stage,
.ww-shell[data-ww-compact="true"] .ww-stage-body {
  min-width: 0;
  overflow-x: hidden;
}

.ww-shell[data-ww-compact="true"] .ww-spine-shell[data-mobile-open="false"] {
  display: none;
}

.ww-shell[data-ww-compact="true"] .ww-spine-shell[data-mobile-open="true"] {
  position: fixed;
  inset-block: 0;
  inset-inline-start: 0;
  z-index: 35;
  width: min(272px, 86vw);
  min-width: 0;
  height: 100%;
  border-inline-end: 1px solid var(--dsw-alias-border-l2);
}

.ww-shell[data-ww-compact="true"] .ww-spine-shell[data-mobile-open="true"] > .ww-spine {
  width: 100%;
  min-width: 0;
  height: 100%;
  border-inline-end: none;
  border-bottom: none;
}

.ww-shell[data-ww-compact="true"] .ww-spine-shell[data-mobile-open="true"] .ww-spine-mobile-bar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-top: 10px;
  padding-bottom: 6px;
  padding-inline-start: max(12px, var(--dsh-frame-leading-clearance, 0px));
  padding-inline-end: 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-shell[data-ww-compact="true"] .ww-spine-backdrop {
  display: block;
  position: fixed;
  inset: 0;
  z-index: 34;
  background: var(--dsw-alias-bg-mask, color-mix(in srgb, var(--dsw-alias-bg-base) 64%, transparent));
}

/* WYSIWYG chrome and Atlas panes stack instead of forcing a horizontal scroller. */
.ww-shell[data-ww-compact="true"] .ww-atlas-layout {
  grid-template-columns: minmax(0, 1fr);
}

.ww-shell[data-ww-compact="true"] .ww-wysiwyg-properties-bar {
  flex-wrap: wrap;
}

.ww-header-bar {
  display: grid;
  grid-template-columns: minmax(96px, 1fr) auto minmax(0, 1.35fr);
  align-items: center;
  gap: 12px 16px;
  min-width: 0;
}

@media (max-width: 960px) {
  .ww-header-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
  }
}

.ww-shell[data-ww-compact="true"] .ww-header-bar {
  flex-wrap: nowrap;
}

.ww-no-drag,
.ww-header button,
.ww-header select,
.ww-header input,
.ww-header a {
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.ww-stage-leading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ww-breadcrumb {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 13px;
  line-height: 1.4;
}

.ww-breadcrumb-chapter {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-weight: var(--ww-weight-regular, 400);
  white-space: nowrap;
}

.ww-breadcrumb-sep {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-weight: var(--ww-weight-regular, 400);
}

.ww-breadcrumb-current {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-stage-mode-switch {
  justify-self: center;
}

.ww-toolbar {
  justify-self: end;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}

.ww-workspace-controls {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ww-scope-switcher {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  gap: 2px;
}

.ww-scope-option {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  padding: 4px 10px;
  border-radius: var(--ww-radius-control, 10px);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-scope-option:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-scope-option[aria-pressed="true"] {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-select,
.ww-input {
  box-sizing: border-box;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.ww-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ww-btn-primary {
  background: var(--dsw-alias-button-primary-fill);
  border-color: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}

.ww-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.ww-btn:focus-visible,
.ww-segmented-btn:focus-visible,
.ww-scope-option:focus-visible,
.ww-select:focus-visible,
.ww-input:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 16px;
  font-weight: var(--ww-weight-medium, 500);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
}

.ww-pill-code {
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12px);
}

.ww-badge-ratified {
  color: var(--dsw-alias-state-success-primary);
  border-color: var(--dsw-alias-state-success-primary);
}

.ww-badge-warn {
  color: var(--dsw-alias-state-warn-primary);
  border-color: var(--dsw-alias-state-warn-primary);
}

.ww-badge-error {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
}

.ww-badge-brand {
  color: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}

.ww-status-banner {
  box-sizing: border-box;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px var(--wikiwiz-page-inset);
  background: var(--dsw-alias-bg-layer-2);
  border-bottom: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-viewport {
  box-sizing: border-box;
  flex: 1;
  min-height: 0;
  width: 100%;
  padding: 20px var(--wikiwiz-page-inset) 28px;
  overflow: auto;
}

.ww-shell[data-ww-compact="false"] .ww-viewport {
  scrollbar-gutter: stable;
}

.ww-card {
  box-sizing: border-box;
  padding: 20px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
}

.ww-error-boundary {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 240px;
  padding: 32px var(--wikiwiz-page-inset, 24px);
}

.ww-error-boundary[data-wikiwiz-error-boundary="root"] {
  height: 100%;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-text, system-ui, -apple-system, sans-serif);
}

.ww-error-boundary-card {
  box-sizing: border-box;
  width: 100%;
  max-width: 520px;
  padding: 20px 22px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-error-boundary-title {
  margin: 0;
  font-size: 15px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  color: var(--dsw-alias-label-primary);
}

.ww-error-boundary-desc {
  margin: 0;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

.ww-error-boundary-detail {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.45;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}

.ww-error-boundary-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

[data-platform="darwin"] .ww-drawer-head {
  padding-top: calc(14px + var(--dsh-frame-top-clearance, 0px));
}

.ww-drawer-topbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 10px 20px;
  background: var(--dsw-alias-bg-layer-1);
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

[data-platform="darwin"] .ww-drawer-topbar {
  padding-top: calc(10px + var(--dsh-frame-top-clearance, 0px));
}

/* ========================================================================== */
/* D012 / WOS-82 grouped silo switcher, quiet boundary pill, popover & origin  */
/* ========================================================================== */

.ww-select-silo {
  max-width: 132px;
}

.ww-select-workspace {
  max-width: 208px;
}

.ww-boundary-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.ww-boundary-pill {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-boundary-pill:hover,
.ww-boundary-pill:focus-visible {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-boundary-pill[data-boundary-open="true"] {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}

.ww-boundary-pill[data-boundary-quiet="true"] {
  border-color: transparent;
  padding-inline: 4px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-boundary-pill[data-boundary-quiet="true"] .ww-boundary-pill-caret {
  opacity: 0;
}

.ww-boundary-pill[data-boundary-quiet="true"]:hover .ww-boundary-pill-caret,
.ww-boundary-pill[data-boundary-quiet="true"]:focus-visible .ww-boundary-pill-caret {
  opacity: 1;
}

.ww-boundary-pill-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-label-tertiary);
}

.ww-boundary-pill[data-boundary-mode="inherits"] .ww-boundary-pill-dot {
  background: var(--ww-accent);
}

.ww-boundary-pill[data-boundary-mode="peers"] .ww-boundary-pill-dot {
  background: color-mix(in srgb, var(--ww-accent) 55%, var(--dsw-alias-label-tertiary));
}

.ww-boundary-pill-label {
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-boundary-pill-caret {
  flex: none;
  font-size: 9px;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary);
  transition: opacity 120ms ease;
}

.ww-boundary-popover {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 40;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(372px, calc(100vw - 32px));
  max-height: min(70vh, 640px);
  overflow-y: auto;
  padding: 16px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-alias-shadow-popover, var(--dsw-alias-shadow-l2, none));
  color: var(--dsw-alias-label-primary);
  text-align: start;
}

.ww-boundary-popover-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.ww-boundary-popover-title {
  margin: 0;
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}

.ww-boundary-popover-close {
  appearance: none;
  flex: none;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 14px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1;
  cursor: pointer;
}

.ww-boundary-popover-close:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-boundary-popover-desc,
.ww-boundary-popover-scope,
.ww-boundary-hint {
  margin: 0;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

.ww-boundary-popover-scope {
  color: var(--dsw-alias-label-tertiary);
}

.ww-boundary-modes {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-boundary-mode {
  appearance: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-boundary-mode:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-boundary-mode[data-active="true"] {
  border-color: var(--ww-accent-border);
  background: var(--ww-accent-subtle);
}

.ww-boundary-mode-name {
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
}

.ww-boundary-mode-hint {
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.ww-boundary-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-boundary-label {
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
}

.ww-boundary-input,
.ww-boundary-select {
  box-sizing: border-box;
  height: 30px;
  min-width: 0;
  width: 100%;
  padding: 0 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-boundary-input:focus-visible,
.ww-boundary-select:focus-visible {
  outline: 2px solid var(--ww-accent-border);
  outline-offset: 1px;
}

.ww-boundary-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
}

.ww-boundary-peer-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ww-boundary-peer-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ww-boundary-peer-chip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px 4px 10px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-primary);
}

.ww-boundary-peer-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-boundary-peer-remove {
  appearance: none;
  flex: none;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1;
  cursor: pointer;
}

.ww-boundary-peer-remove:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-boundary-error {
  margin: 0;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  color: var(--dsw-alias-label-warning, var(--dsw-alias-label-secondary));
}

.ww-boundary-saved {
  margin: 0;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  color: var(--ww-accent);
}

.ww-boundary-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.ww-boundary-primary-btn,
.ww-boundary-secondary-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--ww-radius-control, 10px);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}

.ww-boundary-primary-btn {
  border: 1px solid var(--dsw-alias-button-primary-fill, var(--ww-accent));
  background: var(--dsw-alias-button-primary-fill, var(--ww-accent));
  color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base));
  font-weight: var(--ww-weight-medium, 500);
}

.ww-boundary-primary-btn:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, var(--ww-accent));
}

.ww-boundary-primary-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.ww-boundary-secondary-btn {
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-weight: var(--ww-weight-regular, 400);
}

.ww-boundary-secondary-btn:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-origin-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  white-space: nowrap;
}

.ww-origin-pill-row {
  border-color: transparent;
  background: transparent;
  padding-inline: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 10.5px;
}

.ww-stage-readonly-notice {
  margin: 8px 0 0;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

/* ========================================================================== */
/* D015 / WOS-101 calm uncommitted-wiki sync pill and one-click popover        */
/* ========================================================================== */

.ww-wiki-sync-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.ww-wiki-sync-pill {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  max-width: 100%;
  padding: 0 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-wiki-sync-pill:hover,
.ww-wiki-sync-pill:focus-visible {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-wiki-sync-pill[data-wiki-sync-open="true"] {
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}

.ww-wiki-sync-pill-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ww-accent);
  opacity: 0.72;
}

.ww-wiki-sync-pill-label {
  flex: none;
  white-space: nowrap;
}

.ww-wiki-sync-pill-breakdown {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  white-space: nowrap;
}

.ww-shell[data-ww-compact="true"] .ww-wiki-sync-pill-breakdown {
  display: none;
}

@media (max-width: 1480px) {
  .ww-wiki-sync-pill-breakdown {
    display: none;
  }
}

.ww-wiki-sync-pill-caret {
  flex: none;
  font-size: 9px;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary);
}

.ww-wiki-sync-popover {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 40;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(404px, calc(100vw - 32px));
  max-height: min(72vh, 660px);
  overflow-y: auto;
  padding: 16px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-alias-shadow-popover, var(--dsw-alias-shadow-l2, none));
  color: var(--dsw-alias-label-primary);
  text-align: start;
}

.ww-wiki-sync-popover-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.ww-wiki-sync-popover-title {
  margin: 0;
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}

.ww-wiki-sync-popover-close {
  appearance: none;
  flex: none;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 14px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
}

.ww-wiki-sync-popover-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-wiki-sync-popover-desc {
  margin: 0;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

.ww-wiki-sync-files {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-control, 10px);
}

.ww-wiki-sync-file {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 10px;
  border-top: 1px solid var(--dsw-alias-border-l3);
  font-size: 12px;
  line-height: 1.45;
}

.ww-wiki-sync-file:first-child {
  border-top: 0;
}

.ww-wiki-sync-file-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
}

.ww-wiki-sync-file-kind {
  flex: none;
  font-size: 10.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-wiki-sync-overflow,
.ww-wiki-sync-excluded {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
}

.ww-wiki-sync-toggle {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
}

.ww-wiki-sync-toggle:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-wiki-sync-toggle-track {
  position: relative;
  flex: none;
  width: 26px;
  height: 14px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l2);
  transition: background 120ms ease;
}

.ww-wiki-sync-toggle-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  transition: transform 120ms ease;
}

.ww-wiki-sync-toggle[data-active="true"] .ww-wiki-sync-toggle-track {
  background: var(--ww-accent);
}

.ww-wiki-sync-toggle[data-active="true"] .ww-wiki-sync-toggle-thumb {
  background: var(--dsw-alias-label-primary-foreground);
  transform: translateX(12px);
}

.ww-wiki-sync-error,
.ww-wiki-sync-status {
  margin: 0;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
}

.ww-wiki-sync-error {
  color: var(--dsw-alias-label-primary);
}

.ww-wiki-sync-status {
  color: var(--dsw-alias-label-secondary);
}

.ww-wiki-sync-popover-foot {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-wiki-sync-foot-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
}

.ww-wiki-sync-commit {
  appearance: none;
  align-self: flex-start;
  height: 32px;
  padding: 0 14px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-button-primary-fill);
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
  transition: background 120ms ease;
}

.ww-wiki-sync-commit:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.ww-wiki-sync-commit:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* ========================================================================== */
/* D016 / WOS-116 custom sidebar project switcher and unified settings        */
/* ========================================================================== */

.ww-control-chevron {
  display: block;
  width: 12px;
  height: 12px;
  transform: rotate(0deg);
  transition: transform 140ms ease;
}

.ww-control-chevron[data-expanded="true"] {
  transform: rotate(180deg);
}

.ww-spine-project-switcher {
  position: relative;
  width: 100%;
}

.ww-project-switcher {
  position: relative;
  width: 100%;
}

.ww-project-switcher-trigger {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  text-align: start;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-project-switcher-trigger:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
}

.ww-project-switcher-trigger:focus-visible,
.ww-project-switcher-option:focus-visible,
.ww-project-switcher-space-btn:focus-visible,
.ww-project-switcher-add-btn:focus-visible,
.ww-settings-tab:focus-visible,
.ww-settings-preset-btn:focus-visible,
.ww-settings-pick-chip:focus-visible,
.ww-settings-switch:focus-visible,
.ww-settings-link-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
  outline-offset: 1px;
}

.ww-project-switcher-trigger-copy {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.ww-project-switcher-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-project-switcher-space {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
}

.ww-project-switcher-caret {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
}

.ww-project-switcher-menu {
  position: absolute;
  top: calc(100% + 6px);
  inset-inline-start: 0;
  z-index: 45;
  box-sizing: border-box;
  width: 100%;
  min-width: 220px;
  max-width: calc(100vw - 24px);
  max-height: min(65vh, 420px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-alias-shadow-popover, var(--dsw-alias-shadow-l2, none));
}

.ww-project-switcher-spaces {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-project-switcher-space-btn {
  appearance: none;
  padding: 4px 9px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-project-switcher-space-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-project-switcher-space-btn[data-active="true"] {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-project-switcher-listbox {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-project-switcher-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-project-switcher-group-label {
  padding: 2px 8px;
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
  line-height: 1.4;
}

.ww-project-switcher-option {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  text-align: start;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.ww-project-switcher-option:hover,
.ww-project-switcher-option[data-highlighted="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-project-switcher-option[data-active="true"] {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-project-switcher-option-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-project-switcher-check {
  flex: none;
  font-size: 12px;
  color: var(--ww-accent);
}

.ww-project-switcher-footer {
  padding-top: 6px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-project-switcher-add-btn {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  padding: 6px 8px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  text-align: start;
  cursor: pointer;
}

.ww-project-switcher-add-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-project-switcher-add-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-settings-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
}

.ww-settings-tab {
  appearance: none;
  padding: 5px 6px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.3;
  cursor: pointer;
  text-align: center;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-settings-tab:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-settings-tab[data-active="true"] {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-settings-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ww-boundary-toggle-card {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 8px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-boundary-toggle-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-boundary-toggle-card[data-active="true"] {
  border-color: var(--ww-accent-border);
  background: var(--ww-accent-subtle);
}

.ww-boundary-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ww-settings-link-btn {
  appearance: none;
  align-self: flex-start;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  text-decoration: underline;
  cursor: pointer;
}

.ww-settings-link-btn:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-settings-known-peers {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-settings-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.ww-settings-pick-chip {
  appearance: none;
  padding: 3px 8px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
}

.ww-settings-pick-chip:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-preset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.ww-settings-preset-btn {
  appearance: none;
  padding: 7px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  text-align: start;
  cursor: pointer;
}

.ww-settings-preset-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-preset-btn[data-active="true"] {
  border-color: var(--ww-accent-border);
  background: var(--ww-accent-subtle);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-settings-status-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
}

.ww-settings-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-settings-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ww-settings-switch {
  appearance: none;
  flex: none;
  position: relative;
  width: 34px;
  height: 20px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease;
}

.ww-settings-switch[aria-checked="true"] {
  background: var(--ww-accent);
  border-color: var(--ww-accent);
}

.ww-settings-switch:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ww-settings-switch-thumb {
  display: block;
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  transform: translateX(0);
  transition: transform 140ms ease;
}

.ww-settings-switch[aria-checked="true"] .ww-settings-switch-thumb {
  background: var(--dsw-alias-label-primary-foreground);
  transform: translateX(14px);
}

.ww-settings-inline-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ww-settings-inline-actions .ww-boundary-secondary-btn,
.ww-settings-status-footer .ww-boundary-secondary-btn,
.ww-settings-field-row .ww-boundary-secondary-btn,
.ww-settings-callout-actions .ww-boundary-secondary-btn,
.ww-connections-actions .ww-boundary-secondary-btn {
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-settings-inline-actions .ww-boundary-secondary-btn:hover:not(:disabled),
.ww-settings-status-footer .ww-boundary-secondary-btn:hover:not(:disabled),
.ww-settings-field-row .ww-boundary-secondary-btn:hover:not(:disabled),
.ww-settings-callout-actions .ww-boundary-secondary-btn:hover:not(:disabled),
.ww-connections-actions .ww-boundary-secondary-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-settings-divider {
  height: 1px;
  background: var(--dsw-alias-border-l3);
}

.ww-shell[data-ww-compact="true"] .ww-project-switcher-menu {
  width: min(280px, calc(100vw - 24px));
  min-width: min(240px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
}

.ww-shell[data-ww-compact="true"] .ww-project-switcher-menu-adding {
  position: fixed;
  top: calc(var(--ww-header-height, 44px) + 6px);
  inset-inline: 12px;
  right: auto;
  width: auto;
  min-width: 0;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - var(--ww-header-height, 44px) - 20px);
}

.ww-project-switcher-menu > * {
  flex-shrink: 0;
}

.ww-shell[data-ww-compact="true"] .ww-boundary-popover {
  position: fixed;
  top: calc(var(--ww-header-height, 56px) + 6px);
  inset-inline: 12px;
  right: auto;
  width: auto;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - var(--ww-header-height, 56px) - 20px);
}

.ww-shell[data-ww-compact="true"] .ww-help-popover {
  position: fixed;
  top: calc(var(--ww-header-height, 56px) + 6px);
  inset-inline: 12px;
  right: auto;
  width: auto;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - var(--ww-header-height, 56px) - 20px);
}

.ww-shell[data-ww-compact="true"] .ww-wiki-sync-popover {
  position: fixed;
  top: calc(var(--ww-header-height, 56px) + 6px);
  inset-inline: 12px;
  right: auto;
  width: auto;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - var(--ww-header-height, 56px) - 20px);
}

@media (max-width: 720px) {
  .ww-boundary-popover {
    position: fixed;
    top: calc(var(--ww-header-height, 56px) + 6px);
    inset-inline: 12px;
    right: auto;
    width: auto;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - var(--ww-header-height, 56px) - 20px);
  }
  .ww-help-popover {
    position: fixed;
    top: calc(var(--ww-header-height, 56px) + 6px);
    inset-inline: 12px;
    right: auto;
    width: auto;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - var(--ww-header-height, 56px) - 20px);
  }
  .ww-wiki-sync-popover {
    position: fixed;
    top: calc(var(--ww-header-height, 56px) + 6px);
    inset-inline: 12px;
    right: auto;
    width: auto;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - var(--ww-header-height, 56px) - 20px);
  }
}

/* ========================================================================== */
/* D016 / WOS-117 plain-English Help menu & dismissible Update banner         */
/* ========================================================================== */

.ww-help-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.ww-help-trigger {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-help-trigger:hover,
.ww-help-trigger:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l3);
}

.ww-help-trigger[data-help-open="true"] {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}

.ww-help-trigger:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 1px;
}

.ww-help-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  box-sizing: border-box;
  width: 360px;
  max-width: min(360px, calc(100vw - 24px));
  max-height: calc(100vh - var(--ww-header-height, 56px) - 24px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-alias-shadow-popover, var(--dsw-alias-shadow-l2, none));
  color: var(--dsw-alias-label-primary);
}

.ww-help-popover > * {
  flex-shrink: 0;
}

.ww-help-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-help-title {
  margin: 0;
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}

.ww-help-close {
  appearance: none;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
}

.ww-help-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-help-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-help-section-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  color: var(--dsw-alias-label-primary);
}

.ww-help-list {
  margin: 0;
  padding-inline-start: 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
}

.ww-help-footer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-help-footer-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-help-version {
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.ww-help-feedback-link {
  color: var(--dsw-alias-label-secondary);
  text-decoration: none;
}

.ww-help-feedback-link:hover {
  color: var(--dsw-alias-label-primary);
  text-decoration: underline;
}

.ww-help-footer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ww-help-update-btn {
  appearance: none;
  padding: 5px 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  cursor: pointer;
}

.ww-help-update-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-help-update-btn[disabled] {
  cursor: default;
  color: var(--dsw-alias-label-tertiary);
}

.ww-help-update-status {
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-secondary);
}

.ww-update-banner {
  box-sizing: border-box;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px var(--wikiwiz-page-inset);
  background: var(--dsw-alias-bg-layer-1);
  border-bottom: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  min-width: 0;
}

.ww-shell[data-ww-compact="true"] .ww-update-banner {
  padding: 8px 12px;
}

.ww-update-banner.ww-ub-tone-success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
  border-bottom-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent);
}

.ww-update-banner.ww-ub-tone-error {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  border-bottom-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent);
}

.ww-ub-row,
.ww-ub-row-bottom {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  width: 100%;
}

.ww-ub-left {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.ww-ub-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.ww-shell[data-ww-compact="true"] .ww-ub-right {
  gap: 6px;
}

.ww-update-banner-title {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
  white-space: nowrap;
  flex-shrink: 0;
}

.ww-ub-tone-success .ww-update-banner-title {
  color: var(--dsw-alias-state-success-primary);
}

.ww-ub-tone-error .ww-update-banner-title {
  color: var(--dsw-alias-state-error-primary);
}

.ww-ub-detail {
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-update-banner-cmd-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-width: 0;
}

.ww-update-banner-cmd {
  display: inline-block;
  max-width: 100%;
  overflow-x: auto;
  padding: 2px 8px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  white-space: nowrap;
}

.ww-update-banner-copy,
.ww-ub-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l3));
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.ww-update-banner-copy:hover,
.ww-ub-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-ub-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.ww-ub-btn-primary {
  background: var(--ww-accent, var(--dsw-alias-brand-primary));
  border-color: var(--ww-accent, var(--dsw-alias-brand-primary));
  color: var(--dsw-alias-label-primary-foreground);
}

.ww-ub-btn-primary:hover:not(:disabled) {
  filter: brightness(0.92);
}

.ww-update-banner-dismiss-icon {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  flex-shrink: 0;
}

.ww-update-banner-dismiss-icon:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-update-banner-link {
  color: var(--ww-accent, var(--dsw-alias-brand-primary));
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  text-decoration: none;
  white-space: nowrap;
}

.ww-update-banner-link:hover {
  text-decoration: underline;
}

.ww-pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--ww-accent, var(--dsw-alias-brand-primary));
  display: inline-block;
  flex-shrink: 0;
  animation: wwUpdatePulse 1.1s ease-in-out infinite;
}

@keyframes wwUpdatePulse {
  0%, 100% { opacity: 0.35; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1.1); }
}

/* Settings -> Updates version row & quiet callouts (Sprint 19 WOS-210) */

.ww-settings-version-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-settings-version-meta {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
  overflow: hidden;
}

.ww-settings-version-meta strong {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
  white-space: nowrap;
  flex-shrink: 0;
}

.ww-settings-version-meta > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-settings-version-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ww-settings-quiet-callout {
  padding: 11px 13px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
}

.ww-settings-quiet-callout.is-ok {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
  color: var(--dsw-alias-state-success-primary);
}

.ww-settings-quiet-callout.is-err {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-quiet-callout-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  min-width: 0;
}

.ww-settings-err-title {
  color: var(--dsw-alias-state-error-primary);
  font-weight: var(--ww-weight-medium, 500);
}

/* ========================================================================== */
/* Sprint 15 calm top-right header, compact switcher & 7s Undo toast          */
/* ========================================================================== */

.ww-shell[data-ww-compact="true"] .ww-btn.ww-spine-toggle-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  flex: none;
}

.ww-spine-toggle-icon {
  font-size: 14px;
  line-height: 1;
}

.ww-header-project-switcher {
  min-width: 0;
  max-width: 190px;
  flex: 0 1 auto;
}

.ww-shell[data-ww-narrow-flow="true"] .ww-header-project-switcher {
  max-width: 140px;
}

.ww-sync-paused-pill {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, currentColor) 32%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, currentColor) 10%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-state-warn-primary, var(--dsw-alias-label-primary));
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-sync-paused-pill:hover,
.ww-sync-paused-pill:focus-visible {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, currentColor) 16%, var(--dsw-alias-bg-layer-1));
}

.ww-sync-paused-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  flex: none;
}

.ww-connected-chip {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-connected-chip:hover,
.ww-connected-chip:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
}

.ww-settings-trigger {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}

.ww-settings-trigger:hover,
.ww-settings-trigger:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l3);
}

.ww-settings-trigger[data-settings-open="true"] {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-trigger:focus-visible,
.ww-sync-paused-pill:focus-visible,
.ww-connected-chip:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 1px;
}

.ww-undo-toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 45;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  max-width: min(420px, calc(100vw - 32px));
  padding: 10px 12px 10px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-alias-shadow-popover, var(--dsw-alias-shadow-l2, none));
  font-size: 13px;
  line-height: 1.4;
}

.ww-shell[data-ww-compact="true"] .ww-undo-toast {
  left: 12px;
  right: 12px;
  bottom: 12px;
  max-width: calc(100vw - 24px);
}

.ww-undo-toast-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ww-undo-toast-message {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-regular, 400);
}

.ww-undo-toast-error {
  color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary));
  font-size: 12px;
}

.ww-undo-toast-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.ww-undo-toast-btn {
  appearance: none;
  padding: 4px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--ww-accent, var(--dsw-alias-brand-primary));
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
}

.ww-undo-toast-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-undo-toast-close {
  appearance: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.ww-undo-toast-close:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
`.trim();

export const WIKIWEB_SHELL_CSS = `${SHELL_CHROME_CSS}\n\n${WIKIWIZ_DESIGN_SYSTEM_CSS}`;

/**
 * Ref-counted `<style>` mount for WikiWiz's `--dsw-alias-*` stylesheet (`dsh-client-hmr` safe, `WOS-162`).
 */
export function mountWikiWebStyles(doc: Document | undefined = globalThis.document): WikiWizDisposer {
  if (!doc || !doc.head) {
    return () => {};
  }

  const selector = `style[data-plugin-css=${JSON.stringify(WIKIWEB_STYLE_TAG_ID)}]`;
  const existing = doc.querySelector(selector) as HTMLStyleElement | null;
  if (existing) {
    existing.textContent = WIKIWEB_SHELL_CSS;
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
  styleEl.dataset.pluginCss = WIKIWEB_STYLE_TAG_ID;
  styleEl.dataset.refCount = "1";
  styleEl.textContent = WIKIWEB_SHELL_CSS;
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
