/**
 * Shared Arc-Grade Calm Typography, Concentric Radii, Hairline Dividers & Drawer Styles
 * (`WOS-21`, updated in `WOS-25` for `D005` & `spec-human-ui-and-reading-ergonomics`).
 *
 * Strict Sprint 2 visual invariants:
 * - 100% `--dsw-alias-*` and `--dsh-*` CSS custom properties (zero hex/rgb/hsl color literals)
 * - Concentric corner radii (`inner = outer - padding`):
 *   `--ww-radius-surface: 20px`, `--ww-radius-panel: 14px`, `--ww-radius-control: 10px`, `--ww-radius-chip: 6px`
 * - `400` and `500` font weights ONLY (never `600`/`700`/`bold`)
 * - Zero `text-transform: uppercase` anywhere in UI chrome
 */

export const WIKIWIZ_RADIUS_TOKENS = {
  surface: "20px",
  panel: "14px",
  control: "10px",
  chip: "6px",
} as const;

export const WIKIWIZ_WEIGHT_SCALE = {
  regular: 400,
  medium: 500,
} as const;

/**
 * Semantic blue/indigo accent tokens (`WOS-33`) mapped strictly to DSH's theme-adaptive
 * `--dsw-alias-link` / `--dsw-alias-state-business-primary` / `--dsw-alias-button-info-fill`
 * (`deepseek-500` in light mode, `deepseek-400` in dark mode — NEVER monochrome
 * `--dsw-alias-button-primary-fill` or `--dsw-alias-brand-primary`).
 */
export const WIKIWIZ_ACCENT_TOKENS = {
  accent:
    "var(--dsw-alias-link, var(--dsw-alias-state-business-primary, var(--dsw-alias-button-info-fill)))",
  accentSubtle: "color-mix(in srgb, var(--ww-accent) 12%, transparent)",
  accentBorder: "color-mix(in srgb, var(--ww-accent) 38%, var(--dsw-alias-border-l2))",
} as const;

export const WIKIWIZ_DESIGN_SYSTEM_CSS = `
/* ========================================================================== */
/* Arc Concentric Radii, 400/500 Weights & Semantic Accent Tokens (D005/WOS-33) */
/* ========================================================================== */

:root,
[data-wikiwiz-shell],
[data-wikiweb-shell],
.ww-prose,
.ww-drawer-panel {
  --ww-radius-surface: 20px;
  --ww-radius-panel: 14px;
  --ww-radius-control: 10px;
  --ww-radius-chip: 6px;
  --ww-weight-regular: 400;
  --ww-weight-medium: 500;
  --ww-accent: var(--dsw-alias-link, var(--dsw-alias-state-business-primary, var(--dsw-alias-button-info-fill)));
  --ww-accent-subtle: color-mix(in srgb, var(--ww-accent) 12%, transparent);
  --ww-accent-border: color-mix(in srgb, var(--ww-accent) 38%, var(--dsw-alias-border-l2));
}

.ww-tabular-nums {
  font-variant-numeric: tabular-nums;
}

/* ========================================================================== */
/* Concentric Controls & 1px Hairline-Divided Row Groups                      */
/* ========================================================================== */

.ww-segmented {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
}

.ww-segmented-btn {
  appearance: none;
  border: 1px solid transparent;
  border-radius: var(--ww-radius-control, 10px);
  padding: 5px 12px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.3;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.ww-segmented-btn:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-segmented-btn[aria-selected="true"],
.ww-segmented-btn[data-active="true"] {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-divided-group {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-divided-row {
  padding: 12px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

/* ========================================================================== */
/* Typography & Calm Reading Measure (Magic Ink / 68ch)                       */
/* ========================================================================== */

.ww-prose {
  --wikiwiz-prose-measure: 68ch;
  max-width: var(--wikiwiz-prose-measure);
  color: var(--dsw-alias-label-primary);
  font-size: calc(var(--dsh-content-font-size, 14px) + 1px);
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.72;
  letter-spacing: -0.005em;
}

.ww-prose > *:first-child {
  margin-top: 0;
}

.ww-prose > *:last-child {
  margin-bottom: 0;
}

.ww-prose strong,
.ww-prose-strong,
.ww-ds-callout strong {
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-prose-h2 {
  margin: 28px 0 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
  font-size: 18px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  letter-spacing: -0.015em;
  color: var(--dsw-alias-label-primary);
  scroll-margin-top: 24px;
}

.ww-prose-h3 {
  margin: 22px 0 8px;
  font-size: 15.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  color: var(--dsw-alias-label-primary);
  scroll-margin-top: 24px;
}

.ww-prose-h4 {
  margin: 18px 0 6px;
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
  scroll-margin-top: 24px;
}

@keyframes ww-section-pulse {
  0% {
    background: var(--ww-accent-subtle);
  }
  100% {
    background: transparent;
  }
}

.ww-prose-section-highlight {
  border-radius: var(--ww-radius-chip, 6px);
  animation: ww-section-pulse 1.5s ease-out 1;
}

.ww-prose-p {
  margin: 0 0 14px;
  color: var(--dsw-alias-label-primary);
}

.ww-prose-ul,
.ww-prose-ol {
  margin: 0 0 16px;
  padding-inline-start: 22px;
}

.ww-prose-li {
  margin-bottom: 6px;
  padding-inline-start: 2px;
}

.ww-prose-li::marker {
  color: var(--dsw-alias-label-tertiary);
}

.ww-prose-sublist {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 6px;
  padding-inline-start: 4px;
}

.ww-prose-subli {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.ww-prose-subbullet {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  user-select: none;
}

.ww-prose-quote {
  margin: 16px 0;
  padding: 10px 16px;
  border-inline-start: 3px solid var(--ww-accent);
  background: var(--dsw-alias-bg-layer-2);
  border-radius: 0 var(--ww-radius-control, 10px) var(--ww-radius-control, 10px) 0;
  color: var(--dsw-alias-label-secondary);
}

.ww-prose-quote-line {
  margin: 0;
}

.ww-prose-quote-line + .ww-prose-quote-line {
  margin-top: 6px;
}

.ww-prose-hr {
  border: none;
  border-top: 1px solid var(--dsw-alias-border-l3);
  margin: 24px 0;
}

.ww-prose-inline-code {
  padding: 1.5px 5px;
  border-radius: var(--ww-radius-chip, 6px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 0.88em;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: break-word;
  word-break: normal;
}

.ww-prose-inline-code-short {
  white-space: nowrap;
}

.ww-prose-code-block {
  margin: 16px 0;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
}

.ww-prose-code-header {
  padding: 6px 14px;
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  letter-spacing: 0.01em;
  color: var(--dsw-alias-label-tertiary);
  border-bottom: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-prose-pre {
  margin: 0;
  padding: 12px 14px;
  overflow-x: auto;
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12px);
  line-height: 1.55;
  color: var(--dsw-alias-label-primary);
}

.ww-prose-table-wrap {
  margin: 18px 0;
  overflow-x: auto;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
}

.ww-prose-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  line-height: 1.5;
}

.ww-prose-table th {
  padding: 9px 12px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-weight: var(--ww-weight-medium, 500);
  font-size: 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}

.ww-prose-table td {
  padding: 9px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  vertical-align: top;
}

.ww-prose-table tbody tr:last-child td {
  border-bottom: none;
}

.ww-prose-link {
  color: var(--ww-accent);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.ww-wikilink-wrap {
  white-space: nowrap;
}

.ww-wikilink-chip,
.ww-wikilink-ref {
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

.ww-wikilink-chip:hover,
.ww-wikilink-ref:hover {
  background: transparent;
  border-color: transparent;
  color: var(--ww-accent);
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
  text-decoration-color: color-mix(in srgb, var(--ww-accent) 60%, transparent);
}

.ww-wikilink-static {
  padding: 0;
  margin: 0;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--ww-accent);
}

/* ========================================================================== */
/* Semantic Human Badges & Typed Domain Cards                                 */
/* ========================================================================== */

.ww-ds-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  line-height: 17px;
  font-weight: var(--ww-weight-medium, 500);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}

.ww-ds-tone-certified,
.ww-ds-tone-shipped {
  color: var(--dsw-alias-state-success-primary);
  border-color: var(--dsw-alias-state-success-primary);
}

.ww-ds-tone-active,
.ww-ds-tone-progress {
  color: var(--ww-accent);
  border-color: var(--ww-accent-border);
}

.ww-ds-tone-caution {
  color: var(--dsw-alias-state-warn-primary);
  border-color: var(--dsw-alias-state-warn-primary);
}

.ww-ds-tone-danger {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
}

.ww-ds-tone-planned,
.ww-ds-tone-draft,
.ww-ds-tone-muted {
  color: var(--dsw-alias-label-secondary);
  border-color: var(--dsw-alias-border-l3);
}

.ww-ds-callout {
  padding: 12px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-ds-callout-caution {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 26%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6.5%, var(--dsw-alias-bg-layer-1));
}

.ww-ds-callout-danger {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 24%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, var(--dsw-alias-bg-layer-1));
}

.ww-ds-callout-muted {
  border-color: color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 3%, var(--dsw-alias-bg-layer-1));
}

.ww-ds-callout-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-ds-callout-caution .ww-ds-callout-title::before,
.ww-ds-callout-danger .ww-ds-callout-title::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.ww-ds-callout-caution .ww-ds-callout-title::before {
  background: var(--dsw-alias-state-warn-primary);
}

.ww-ds-callout-danger .ww-ds-callout-title::before {
  background: var(--dsw-alias-state-error-primary);
}

.ww-ds-callout-body {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}

.ww-ds-spec-card {
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}

.ww-ds-spec-card-head {
  padding: 8px 14px;
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  letter-spacing: 0.01em;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-2);
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-ds-spec-dl {
  margin: 0;
  display: grid;
  grid-template-columns: minmax(140px, 220px) 1fr;
}

.ww-ds-spec-card-compact .ww-ds-spec-dl {
  grid-template-columns: 1fr;
}

.ww-ds-spec-row {
  display: contents;
}

.ww-ds-spec-dt,
.ww-ds-spec-dd {
  margin: 0;
  padding: 8px 14px;
  font-size: 12.5px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-ds-spec-row:last-child .ww-ds-spec-dt,
.ww-ds-spec-row:last-child .ww-ds-spec-dd {
  border-bottom: none;
}

.ww-ds-spec-dt {
  color: var(--dsw-alias-label-secondary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-ds-spec-dd {
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 12px;
  word-break: break-word;
}

/* ========================================================================== */
/* Legacy Overview Classes (preserved for Wave 1 transition until WOS-26/31)  */
/* ========================================================================== */

.ww-overview {
  max-width: 1120px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.ww-overview-attention {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--ww-accent-border);
}

.ww-overview-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 20px;
  align-items: stretch;
}

@media (max-width: 860px) {
  .ww-overview-hero {
    grid-template-columns: 1fr;
  }
}

.ww-overview-vision-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  padding: 24px 26px;
  border-radius: var(--ww-radius-surface, 20px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
}

.ww-overview-eyebrow {
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
}

.ww-overview-vision-title {
  margin: 4px 0 8px;
  font-size: 21px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--dsw-alias-label-primary);
}

.ww-overview-vision-thesis {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.65;
  color: var(--dsw-alias-label-secondary);
}

.ww-overview-principles-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 14px;
  padding: 22px 24px;
  border-radius: var(--ww-radius-surface, 20px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
}

.ww-overview-stat-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.ww-overview-stat {
  padding: 12px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-overview-stat-value {
  font-size: 20px;
  font-weight: var(--ww-weight-medium, 500);
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
  color: var(--dsw-alias-label-primary);
}

.ww-overview-stat-label {
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary);
}

.ww-overview-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ww-overview-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.ww-overview-section-title {
  margin: 0;
  font-size: 16px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-overview-section-sub {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-overview-lanes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
}

@media (max-width: 920px) {
  .ww-overview-lanes {
    grid-template-columns: 1fr;
  }
}

.ww-overview-lane {
  padding: 14px;
  border-radius: var(--ww-radius-surface, 20px);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-overview-lane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-overview-node-card {
  appearance: none;
  width: 100%;
  text-align: left;
  padding: 11px 12px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
  transition: border-color 120ms ease, background 120ms ease;
}

.ww-overview-node-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
}

.ww-overview-node-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-overview-node-card-title {
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}

.ww-overview-node-card-thesis {
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ww-overview-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
  align-items: start;
}

@media (max-width: 860px) {
  .ww-overview-two-col {
    grid-template-columns: 1fr;
  }
}

/* ========================================================================== */
/* Slide-Over Agent View Drawer                                               */
/* ========================================================================== */

.ww-drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: var(--dsw-alias-bg-mask, color-mix(in srgb, var(--dsw-alias-bg-base) 68%, transparent));
  display: flex;
  justify-content: flex-end;
}

.ww-drawer-panel {
  box-sizing: border-box;
  width: min(680px, 92vw);
  height: 100%;
  background: var(--dsw-alias-bg-base);
  border-inline-start: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ww-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 20px;
  background: var(--dsw-alias-bg-layer-1);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}

.ww-drawer-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-drawer-title {
  margin: 0;
  font-size: 15px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-drawer-subtitle {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.ww-drawer-body {
  flex: 1;
  min-height: 0;
  padding: 18px 20px 28px;
  overflow-y: auto;
}

/* ========================================================================== */
/* Zero-Dependency Custom Dropdown Primitive (D024, WOS-139)                  */
/* ========================================================================== */

.ww-dropdown {
  position: relative;
  display: inline-block;
  width: 100%;
  min-width: 0;
}

.ww-dropdown-trigger {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, var(--dsw-alias-border-l2));
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}

.ww-dropdown-sm .ww-dropdown-trigger {
  padding: 6px 10px;
  font-size: 12.5px;
}

.ww-dropdown-trigger:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
}

.ww-dropdown[data-open="true"] .ww-dropdown-trigger {
  border-color: var(--ww-accent-border);
  background: var(--dsw-alias-bg-base);
}

.ww-dropdown-trigger:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ww-dropdown-trigger-value {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-dropdown-trigger-prefix {
  color: var(--dsw-alias-label-tertiary);
  margin-inline-end: 2px;
}

.ww-dropdown-trigger-label {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
  overflow: hidden;
  text-overflow: ellipsis;
}

.ww-dropdown-trigger-placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.ww-dropdown-trigger-badge {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l3);
}

.ww-dropdown-trigger-caret {
  flex: none;
  display: inline-flex;
  color: var(--dsw-alias-label-tertiary);
}

.ww-dropdown-chevron {
  transition: transform 140ms ease;
}

.ww-dropdown-chevron[data-expanded="true"] {
  transform: rotate(180deg);
}

.ww-dropdown-menu {
  position: absolute;
  inset-inline-start: 0;
  top: calc(100% + 6px);
  z-index: 80;
  box-sizing: border-box;
  width: 100%;
  min-width: 210px;
  max-height: 280px;
  overflow-y: auto;
  padding: 6px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 9%, var(--dsw-alias-border-l2));
  background: var(--dsw-alias-bg-base);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-dropdown-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-dropdown-group-label {
  padding: 4px 8px 2px;
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
}

.ww-dropdown-option {
  appearance: none;
  width: 100%;
  border: none;
  border-radius: var(--ww-radius-control, 10px);
  padding: 7px 10px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: background 120ms ease;
}

.ww-dropdown-option:hover:not(:disabled),
.ww-dropdown-option[data-highlighted="true"]:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-dropdown-option[data-selected="true"] {
  background: var(--ww-accent-subtle);
}

.ww-dropdown-option:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ww-dropdown-option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-dropdown-option-label {
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-dropdown-option-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.ww-dropdown-option-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l3);
}

.ww-dropdown-option-check {
  color: var(--ww-accent);
  font-size: 12px;
}

.ww-dropdown-option-desc {
  font-size: 12px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
}

/* ========================================================================== */
/* Unified Scope-Grouped Settings Modal & Compact Sheet (D024, WOS-139)       */
/* ========================================================================== */

.ww-settings-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: stretch;
  justify-content: flex-end;
  padding: 0;
  background: var(--dsw-alias-bg-mask, color-mix(in srgb, var(--dsw-alias-bg-base) 68%, transparent));
}

.ww-settings-backdrop[data-compact="true"] {
  padding: 0;
  align-items: stretch;
}

.ww-settings-modal {
  box-sizing: border-box;
  width: min(680px, 100vw);
  height: 100%;
  border-radius: 0;
  border: none;
  border-inline-start: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 9%, var(--dsw-alias-border-l2));
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  box-shadow: -16px 0 42px color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent);
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  overflow: hidden;
}

.ww-settings-sheet {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ww-settings-sheet-bar {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  background: var(--dsw-alias-bg-layer-1);
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
}

.ww-settings-sheet-picker {
  flex: 1;
  min-width: 0;
}

.ww-settings-done-btn {
  appearance: none;
  flex: none;
  padding: 6px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, var(--dsw-alias-border-l2));
  background: var(--dsw-alias-bg-base);
  color: var(--ww-accent);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
}

.ww-settings-rail {
  box-sizing: border-box;
  padding: 18px 12px;
  background: var(--dsw-alias-bg-layer-1);
  border-inline-end: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  display: flex;
  flex-direction: column;
  gap: 18px;
  overflow-y: auto;
}

.ww-settings-rail-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ww-settings-rail-heading {
  padding: 2px 10px 6px;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-settings-rail-item {
  appearance: none;
  border: none;
  border-radius: var(--ww-radius-control, 10px);
  padding: 7px 10px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  text-align: left;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.ww-settings-rail-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-rail-item[data-active="true"] {
  background: var(--ww-accent-subtle);
  color: var(--ww-accent);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-settings-rail-footer {
  margin-top: auto;
  padding: 12px 10px 0;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
}

.ww-settings-sheet-footer {
  flex: none;
  padding: 10px 16px;
  background: var(--dsw-alias-bg-layer-1);
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
}

.ww-settings-attribution-link {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  color: var(--dsw-alias-label-tertiary);
  text-decoration: none;
  transition: color 120ms ease;
}

.ww-settings-attribution-link:hover,
.ww-settings-attribution-link:focus-visible {
  color: var(--dsw-alias-label-primary);
  text-decoration: underline;
}

.ww-settings-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ww-settings-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 22px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
}

.ww-settings-head-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ww-settings-head-title {
  margin: 0;
  font-size: 16px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-head-scope {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-settings-close-btn {
  appearance: none;
  border: none;
  border-radius: var(--ww-radius-chip, 6px);
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.ww-settings-close-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 22px 24px;
}

.ww-settings-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ww-settings-lead {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

.ww-settings-subsection {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-settings-subhead {
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-radio-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-settings-radio-card {
  appearance: none;
  width: 100%;
  text-align: left;
  padding: 12px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition: border-color 140ms ease, background 140ms ease;
}

.ww-settings-radio-card:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-settings-radio-card[data-active="true"] {
  border-color: var(--ww-accent-border);
  background: var(--ww-accent-subtle);
}

.ww-settings-card-title {
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-card-desc {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}

.ww-settings-scope-note {
  padding: 9px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-secondary);
}

.ww-settings-callout {
  padding: 11px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-settings-callout-caution {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 26%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6.5%, var(--dsw-alias-bg-layer-1));
}

.ww-settings-callout-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 2px;
}

.ww-settings-seg-wrap {
  display: inline-flex;
  flex-wrap: wrap;
  padding: 3px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 4.5%, transparent);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  gap: 2px;
}

.ww-settings-seg-btn {
  appearance: none;
  padding: 5px 10px;
  border-radius: 8px;
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-secondary);
  background: transparent;
  border: 0;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease;
}

.ww-settings-seg-btn:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}

.ww-settings-seg-btn[aria-pressed="true"] {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent);
}

.ww-settings-label-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ww-settings-tip-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.ww-settings-tip-btn {
  appearance: none;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 15%, transparent);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.ww-settings-tip-btn:hover,
.ww-settings-tip-btn:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-tip-bubble {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  width: 300px;
  max-width: min(300px, calc(100vw - 64px));
  padding: 10px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.5;
  box-shadow: 0 12px 30px color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent);
  z-index: 40;
  opacity: 0;
  pointer-events: none;
  transform: translateY(3px);
  transition: opacity 120ms ease, transform 120ms ease;
}

.ww-settings-tip-wrap:hover .ww-settings-tip-bubble,
.ww-settings-tip-wrap:focus-within .ww-settings-tip-bubble,
.ww-settings-tip-wrap[data-open="true"] .ww-settings-tip-bubble {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0);
}

.ww-settings-callout-title {
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-callout-desc {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}

.ww-settings-empty-box {
  padding: 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.ww-settings-field-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ww-settings-field-row > .ww-boundary-input {
  flex: 1;
  min-width: 0;
}

.ww-settings-status-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 4px;
}

.ww-settings-status-text {
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

.ww-settings-backup-fields,
.ww-settings-custom-planner {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-settings-disclosure {
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}

.ww-settings-disclosure-trigger {
  appearance: none;
  width: 100%;
  border: none;
  padding: 11px 14px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
}

.ww-settings-disclosure-trigger:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-settings-category-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
}

.ww-settings-category-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
}

.ww-settings-category-row:last-child {
  border-bottom: none;
}

.ww-settings-category-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ww-settings-category-title {
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-settings-category-desc {
  font-size: 12px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
}

.ww-settings-category-pill {
  appearance: none;
  flex: none;
  padding: 4px 10px;
  border-radius: 999px;
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
  border: 1px solid transparent;
}

.ww-settings-pill-auto {
  color: var(--dsw-alias-state-success-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 28%, transparent);
}

.ww-settings-pill-inbox {
  color: var(--dsw-alias-state-warn-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, transparent);
}

/* Connections SVG & Reciprocal Matrix (D021 + D024) */
.ww-connections-map {
  padding: 12px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-connections-map-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ww-connections-map-title {
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-connections-map-caption {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-connections-svg {
  display: block;
  width: 100%;
  height: auto;
  color: var(--dsw-alias-label-secondary);
}

.ww-connections-svg-node {
  fill: var(--dsw-alias-bg-base);
  stroke: color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent);
  stroke-width: 1;
}

.ww-connections-svg-center {
  fill: var(--ww-accent-subtle);
  stroke: var(--ww-accent-border);
  stroke-width: 1.25;
}

.ww-connections-svg-label,
.ww-connections-svg-center-label {
  fill: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-connections-svg-empty {
  fill: var(--dsw-alias-label-tertiary);
}

.ww-connections-svg-sub {
  fill: var(--dsw-alias-label-tertiary);
}

.ww-connections-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.ww-connections-matrix {
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}

.ww-connections-matrix-head,
.ww-connections-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 128px 128px;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
}

.ww-connections-matrix-head {
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
}

.ww-connections-col-head,
.ww-connections-cell {
  display: flex;
  justify-content: center;
  text-align: center;
}

.ww-connections-row {
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
}

.ww-connections-row:last-child {
  border-bottom: none;
}

.ww-connections-peer-name {
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-connections-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-connections-card {
  padding: 12px 14px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-connections-card-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ww-connections-card-label {
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
}

/* Reworked ? Help Popover (D024 §4) */
.ww-help-subtitle {
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}

.ww-help-rows {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ww-help-row {
  padding: 9px 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ww-help-row-title {
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-help-row-body {
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}

.ww-help-shortcuts {
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}

.ww-help-shortcuts-toggle {
  appearance: none;
  width: 100%;
  border: none;
  padding: 8px 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
}

.ww-help-shortcuts-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px 10px;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
}

.ww-help-shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.ww-help-shortcut-label {
  color: var(--dsw-alias-label-secondary);
}

.ww-help-shortcut-keys {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.ww-help-kbd {
  padding: 1px 6px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11px;
}

.ww-help-update-available {
  appearance: none;
  border: none;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);
  color: var(--dsw-alias-state-warn-primary);
  font: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
}

/* Option A Project Switcher & Add Project Panel (WOS-197) */
.ww-project-switcher-menu-adding {
  min-width: min(336px, calc(100vw - 24px));
  max-width: min(368px, calc(100vw - 24px));
  padding: 14px 16px;
}

.ww-project-switcher-add-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--ww-radius-control, 8px);
  background: transparent;
  color: var(--ww-accent);
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  text-align: left;
  cursor: pointer;
}

.ww-project-switcher-add-row:hover:not(:disabled) {
  background: var(--ww-accent-subtle);
}

.ww-project-switcher-add-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ww-project-switcher-add-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-project-switcher-add-title {
  font-size: 14px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-project-switcher-back-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  padding: 3px 6px;
  border-radius: var(--ww-radius-chip, 6px);
  cursor: pointer;
  white-space: nowrap;
}

.ww-project-switcher-back-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-project-switcher-open-folders {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-project-switcher-section-label {
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-tertiary);
  padding: 0;
}

.ww-project-switcher-folder-list {
  display: flex;
  flex-direction: column;
}

.ww-project-switcher-open-folder-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border: 0;
  border-radius: 0;
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  background: transparent;
}

.ww-project-switcher-open-folder-row:last-child {
  border-bottom: 0;
  padding-bottom: 4px;
}

.ww-project-switcher-open-folder-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.ww-project-switcher-open-folder-name {
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
  white-space: normal;
  overflow-wrap: anywhere;
}

.ww-project-switcher-open-folder-sub {
  font-size: 12px;
  line-height: 1.35;
  color: var(--dsw-alias-label-secondary);
}

.ww-project-switcher-open-folder-sub-backup {
  color: var(--ww-accent);
}

.ww-project-switcher-open-folder-btn {
  flex: none;
  height: 28px;
  padding: 0 11px;
  border-radius: var(--ww-radius-control, 10px);
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  white-space: nowrap;
}

.ww-boundary-secondary-btn.ww-project-switcher-open-folder-btn {
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}

.ww-boundary-secondary-btn.ww-project-switcher-open-folder-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-boundary-primary-btn.ww-project-switcher-open-folder-btn {
  border: 1px solid var(--ww-accent);
  background: var(--ww-accent);
  color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base));
}

.ww-project-switcher-add-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
}

.ww-boundary-secondary-btn.ww-project-switcher-choose-btn {
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  justify-content: center;
  gap: 7px;
}

.ww-boundary-secondary-btn.ww-project-switcher-choose-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}

.ww-project-switcher-choose-icon {
  flex: none;
  color: var(--dsw-alias-label-secondary);
}

.ww-boundary-ghost-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  padding: 5px 10px;
  border-radius: var(--ww-radius-control, 8px);
  cursor: pointer;
  white-space: nowrap;
}

.ww-boundary-ghost-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
`.trim();
