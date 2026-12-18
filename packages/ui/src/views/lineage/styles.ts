/**
 * Arc-Grade 4-Column Bezier `System flow` Stylesheet (`views/lineage/styles.ts` — `WOS-29`).
 *
 * Enforces `D005`, `spec-human-ui-and-reading-ergonomics` & `landmine-dsh-client-lazy-cjs-and-ui-primitives-ban`:
 * - 100% `--dsw-alias-*`, `--dsh-*`, and `--ww-*` CSS custom properties (zero hex or raw color literals).
 * - Two font weights ONLY: `400` (`--ww-weight-regular`) and `500` (`--ww-weight-medium`).
 * - Zero `text-transform: uppercase`.
 * - Concentric corner radii: `20px` outer stage & Impact Detail Bar (`--ww-radius-surface`),
 *   `13px` flow cards (`--ww-flow-card-radius`), `10px` buttons/controls (`--ww-radius-control`),
 *   `6px` chips (`--ww-radius-chip`).
 * - Active trace cards & Bezier paths lit in `--ww-accent` / `--ww-accent-subtle` (`stroke-width: 2.2`),
 *   unrelated cards & paths dimmed to `opacity: 0.32`.
 */

export const LINEAGE_VIEW_CSS = `
.ww-lineage-view {
  --ww-radius-surface: 20px;
  --ww-flow-card-radius: 13px;
  --ww-radius-panel: 14px;
  --ww-radius-control: 10px;
  --ww-radius-chip: 6px;
  --ww-weight-regular: 400;
  --ww-weight-medium: 500;
  --ww-accent: var(--dsw-alias-link, var(--dsw-alias-state-business-primary, var(--dsw-alias-button-info-fill)));
  --ww-accent-subtle: color-mix(in srgb, var(--ww-accent) 12%, var(--dsw-alias-bg-base));
  --ww-accent-border: color-mix(in srgb, var(--ww-accent) 38%, var(--dsw-alias-border-l2));
  box-sizing: border-box;
  width: 100%;
  max-width: 1320px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 11px;
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-regular, 400);
}

/* ========================================================================== */
/* Stage Header Strip                                                         */
/* ========================================================================== */

.ww-flow-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 2px 4px;
}

.ww-flow-topbar-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
  min-width: 0;
}

.ww-flow-title {
  margin: 0;
  font-size: 18px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--dsw-alias-label-primary);
}

.ww-flow-subtitle {
  margin: 0;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}

.ww-flow-topbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ww-flow-attention-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
}

.ww-flow-attention-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-state-warn-primary);
  flex: none;
}

.ww-flow-ghost-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.ww-flow-ghost-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
}

.ww-flow-ghost-btn:focus-visible,
.ww-flow-primary-btn:focus-visible,
.ww-flow-card:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid
    var(--dsw-focus-ring-color, var(--ww-accent));
  outline-offset: 2px;
}

/* ========================================================================== */
/* 4-Column Outer Stage (20px Radius) & Bezier SVG Overlay                    */
/* ========================================================================== */

.ww-flow-stage {
  box-sizing: border-box;
  border-radius: var(--ww-radius-surface, 20px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  padding: 14px 18px 15px;
  overflow: hidden;
}

.ww-flow-scroll {
  width: 100%;
  overflow-x: auto;
  overflow-y: visible;
  -webkit-overflow-scrolling: touch;
}

.ww-flow-canvas {
  position: relative;
  width: 100%;
  min-width: 860px;
}

.ww-flow-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
  z-index: 1;
}

.ww-flow-edge {
  fill: none;
  stroke: var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));
  stroke-width: 1.35;
  stroke-linecap: round;
  opacity: 0.72;
  transition:
    stroke 150ms ease,
    stroke-width 150ms ease,
    opacity 150ms ease;
}

.ww-flow-edge[data-flow-edge-kind="conflict"] {
  stroke: var(--dsw-alias-state-error-primary);
  stroke-dasharray: 4 4;
}

.ww-flow-edge[data-flow-edge-kind="supersedes"] {
  stroke: var(--dsw-alias-state-warn-primary);
  stroke-dasharray: 3 3;
}

.ww-flow-edge[data-flow-edge-state="active"] {
  stroke: var(--ww-accent);
  stroke-width: 2.2;
  opacity: 1;
}

.ww-flow-edge[data-flow-edge-state="active"][data-flow-edge-kind="conflict"] {
  stroke: var(--dsw-alias-state-error-primary);
  stroke-width: 2.2;
  opacity: 1;
}

.ww-flow-edge[data-flow-edge-state="dimmed"] {
  opacity: 0.32;
}

.ww-flow-anchor-dot {
  fill: var(--ww-accent);
  transition: opacity 150ms ease;
}

/* ========================================================================== */
/* 4 Left-to-Right Columns & Concentric 13px Cards                            */
/* ========================================================================== */

.ww-flow-columns {
  position: relative;
  z-index: 2;
  display: grid;
  grid-template-columns: repeat(4, minmax(185px, 1fr));
  gap: 56px;
  padding: 2px;
  align-items: start;
}

.ww-flow-column {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.ww-flow-column-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-flow-column-title {
  margin: 0;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  color: var(--dsw-alias-label-secondary);
}

.ww-flow-column-count {
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}

.ww-flow-card-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
  background: var(--dsw-alias-bg-layer-1);
  border-radius: var(--ww-radius-panel, 14px);
}

.ww-flow-card-item {
  margin: 0;
  padding: 0;
}

.ww-flow-card {
  appearance: none;
  box-sizing: border-box;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 7px 11px;
  border-radius: var(--ww-radius-panel, 14px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition:
    border-color 150ms ease,
    background 150ms ease,
    opacity 150ms ease,
    box-shadow 150ms ease;
}

.ww-flow-card:hover {
  border-color: var(--ww-accent);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-flow-node-focused,
.ww-flow-card[data-flow-state="active"] {
  border-color: var(--ww-accent);
  background: var(--ww-accent-subtle);
  box-shadow: 0 0 0 1px var(--ww-accent);
}

.ww-flow-node-connected,
.ww-flow-card[data-flow-state="upstream"],
.ww-flow-card[data-flow-state="downstream"] {
  border-color: var(--ww-accent-border);
  background: var(--ww-accent-subtle);
}

.ww-flow-card[data-flow-state="conflict"] {
  border-color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-base);
}

.ww-flow-card[data-flow-state="related"] {
  border-color: var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-bg-base);
}

.ww-flow-card[data-flow-state="dimmed"] {
  opacity: 0.32;
}

.ww-flow-card-title {
  width: 100%;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  letter-spacing: -0.008em;
  color: var(--dsw-alias-label-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ww-flow-card-meta {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ww-flow-card-review-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-state-warn-primary);
  flex: none;
}

.ww-flow-card-subtitle {
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ww-flow-column-empty {
  margin: 0;
  padding: 10px 4px;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-tertiary);
}

/* ========================================================================== */
/* Bottom Impact Detail Bar (20px Surface Radius, 10px Primary Control)       */
/* ========================================================================== */

.ww-flow-impact-bar {
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 12px 18px;
  border-radius: var(--ww-radius-surface, 20px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-flow-impact-main {
  flex: 1 1 360px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ww-flow-impact-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
  min-width: 0;
}

.ww-flow-impact-title {
  margin: 0;
  font-size: 15px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
}

.ww-flow-impact-connections {
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
  color: var(--ww-accent);
}

.ww-flow-impact-thesis {
  margin: 0;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.ww-flow-impact-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.ww-flow-primary-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 16px;
  border-radius: var(--ww-radius-control, 10px);
  border: 1px solid var(--ww-accent);
  background: var(--ww-accent);
  color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base));
  font: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease, opacity 140ms ease;
}

.ww-flow-primary-btn:hover {
  opacity: 0.9;
}

.ww-flow-idle-prompt {
  margin: 0;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-secondary);
}

/* ========================================================================== */
/* Loading, Empty & Error States                                              */
/* ========================================================================== */

.ww-lineage-loading,
.ww-lineage-empty,
.ww-lineage-notice,
.ww-lineage-error {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 20px 22px;
  border-radius: var(--ww-radius-surface, 20px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 13.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

.ww-lineage-error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 26%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, var(--dsw-alias-bg-layer-1));
}

.ww-lineage-notice {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6.5%, var(--dsw-alias-bg-layer-1));
}

.ww-lineage-notice-title,
.ww-lineage-error-title,
.ww-lineage-empty-title {
  margin: 0;
  font-size: 15px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
}

.ww-lineage-hint {
  margin: 0;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
}

.ww-lineage-focal-fallback-id {
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-lineage-error-detail {
  margin: 0;
  font-family: var(--dsh-font-family-code, var(--dsw-font-mono, monospace));
  font-size: var(--dsh-code-font-size, 12px);
  color: var(--dsw-alias-state-error-primary);
}

.ww-flow-foreign-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}

.ww-flow-foreign-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid color-mix(in srgb, var(--ww-accent) 24%, transparent);
  background: color-mix(in srgb, var(--ww-accent) 9%, transparent);
  color: var(--ww-accent);
  font: inherit;
  font-size: 11px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.ww-flow-foreign-chip:hover {
  border-color: color-mix(in srgb, var(--ww-accent) 40%, transparent);
  background: color-mix(in srgb, var(--ww-accent) 15%, transparent);
}

@media (max-width: 767px) {
  .ww-flow-stage {
    padding: 14px 14px 16px;
  }

  .ww-flow-impact-bar {
    padding: 14px 16px;
    align-items: flex-start;
  }

  .ww-flow-impact-actions {
    width: 100%;
  }

  .ww-flow-primary-btn {
    width: 100%;
  }
}
`.trim();
