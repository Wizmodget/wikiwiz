/**
 * Token-Pure Stylesheet for the governed Narrative `Home`
 * (`src/client/views/primer/styles.ts`, `D009`, `WOS-59` / `WOS-60`,
 * `spec-human-ui-and-reading-ergonomics`).
 *
 * The legacy `Start here` primer stylesheet is retired (`WOS-60`): `wiki/home.md` renders through
 * the shared `68ch` reading column instead of the primer's four hardcoded orientation sections.
 *
 * Strict invariants:
 * - 100% `--dsw-alias-*`, `--dsh-*`, and `--ww-*` CSS custom properties (zero hex/rgb/hsl literals).
 * - Font weights strictly `var(--ww-weight-regular, 400)` and `var(--ww-weight-medium, 500)`.
 * - Zero `text-transform: uppercase` anywhere.
 * - Ref-counted `mountHomeViewStyles` called strictly inside `useEffect` (zero outer-scope effects).
 */

import { WIKIWIZ_UI_PACKAGE_ID } from "../../identity.js";

/** Style tag id for the governed Narrative `Home` view (`D009`, `WOS-59`). */
export const HOME_STYLE_TAG_ID = `${WIKIWIZ_UI_PACKAGE_ID}/home.css` as const;

/** `Home` reading measure in `ch` (`spec-human-ui-and-reading-ergonomics` invariant). */
export const HOME_MAX_MEASURE_CH = 68;

export const HOME_VIEW_CSS = `
/* ========================================================================== */
/* Governed Narrative Home (68ch measured column, D009 / WOS-59)              */
/* ========================================================================== */

.ww-home {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  max-width: ${HOME_MAX_MEASURE_CH}ch;
  margin: 0 auto;
  padding: 28px 24px 56px;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-text, inherit);
  font-size: 14px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.7;
}

.ww-home-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-home-title {
  margin: 0;
  font-size: 22px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  letter-spacing: -0.01em;
}

.ww-home-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
}

.ww-home-action {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-action:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-home-action:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 1px;
}

.ww-home-prose {
  padding: 10px 0 0;
}

.ww-home-prose h2 {
  margin: 24px 0 6px;
  font-size: 16px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}

.ww-home-prose h2:first-child {
  margin-top: 16px;
}

.ww-home-prose p {
  margin: 0 0 12px;
}

.ww-home-prose ul,
.ww-home-prose ol {
  margin: 0 0 12px;
  padding-inline-start: 20px;
}

.ww-home-inline-proposals {
  padding: 8px 0 4px;
}

.ww-home-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 18px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-home-footer-link {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-footer-link:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-home-footer-link:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 1px;
}

.ww-home-state {
  margin: 0;
  padding: 12px 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-home-empty {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 24px 0 8px;
}

.ww-home-empty-title {
  margin: 0;
  font-size: 16px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
}

.ww-home-empty-body {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.65;
}

.ww-home-empty-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding-top: 6px;
}

.ww-home-empty-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-home-empty-link {
  appearance: none;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-empty-link:hover {
  color: var(--dsw-alias-label-primary);
  text-decoration: underline;
}

.ww-home-empty-link:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 2px;
  border-radius: var(--ww-radius-chip, 6px);
}

.ww-home-bootstrap {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-bootstrap:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-home-bootstrap:focus-visible {
  outline: 2px solid var(--ww-accent);
  outline-offset: 1px;
}

.ww-home-bootstrap[disabled] {
  cursor: default;
  color: var(--dsw-alias-label-tertiary);
}

.ww-home-bootstrap-error {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-home-peek-card {
  position: absolute;
  inset-inline-start: calc(100% + 16px);
  z-index: 6;
  box-sizing: border-box;
  width: 228px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-alias-shadow-l2, none);
  color: var(--dsw-alias-label-primary);
}

@media (max-width: 1219px) {
  .ww-home-peek-card {
    inset-inline-start: auto;
    inset-inline-end: 24px;
    width: auto;
    max-width: min(264px, calc(100% - 48px));
  }
}

.ww-home-peek-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-home-peek-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ww-home-peek-close {
  appearance: none;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.3;
  cursor: pointer;
}

.ww-home-peek-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-home-peek-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}

.ww-home-peek-thesis {
  margin: 0;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.ww-home-peek-footer {
  display: flex;
  align-items: center;
  padding-top: 2px;
}

.ww-home-peek-open {
  appearance: none;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--ww-accent, var(--dsw-alias-brand-primary));
  font-family: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  cursor: pointer;
}

.ww-home-peek-open:hover {
  text-decoration: underline;
}

/* ========================================================================== */
/* Guided existing-project onboarding (D011 / WOS-76)                         */
/* ========================================================================== */

.ww-home-onboarding {
  --ww-onboarding-accent: var(--dsw-alias-link, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)));
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 8px 0 28px;
}

.ww-home-onboarding-title {
  margin: 0;
  font-size: 22px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  letter-spacing: -0.01em;
}

.ww-home-onboarding-lede {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.65;
}

.ww-home-onboarding-model {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
}

.ww-home-onboarding-model-label {
  color: var(--dsw-alias-label-tertiary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-home-onboarding-model-value {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-home-onboarding-sources {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
}

.ww-home-onboarding-sources-label {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-home-onboarding-chips {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  row-gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ww-home-onboarding-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
}

.ww-home-onboarding-chip + .ww-home-onboarding-chip::before {
  content: "·";
  margin: 0 7px;
  color: var(--dsw-alias-label-tertiary);
}

.ww-home-onboarding-chip-count {
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-home-onboarding-sources-empty {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.6;
}

.ww-home-onboarding-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding-top: 4px;
}

.ww-home-onboarding-primary {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--ww-onboarding-accent);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-onboarding-primary:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-home-onboarding-primary:focus-visible,
.ww-home-onboarding-secondary:focus-visible,
.ww-home-onboarding-retry:focus-visible {
  outline: 2px solid var(--ww-onboarding-accent);
  outline-offset: 1px;
}

.ww-home-onboarding-primary[disabled],
.ww-home-onboarding-secondary[disabled] {
  cursor: default;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-home-onboarding-secondary,
.ww-home-onboarding-retry {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border: 1px solid transparent;
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-onboarding-secondary:hover,
.ww-home-onboarding-retry:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-home-onboarding-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
}

.ww-home-onboarding-error {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
}

.ww-home-onboarding-error-actions {
  padding-top: 4px;
}

.ww-home-onboarding-planner {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-home-onboarding-planner-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
}

.ww-home-onboarding-planner-body {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
}

.ww-home-onboarding-planner-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ww-home-onboarding-planner-choice {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  padding: 6px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-onboarding-planner-choice:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-home-onboarding-planner-choice[data-selected="true"] {
  border-color: var(--ww-onboarding-accent);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
  background: var(--dsw-alias-bg-base);
}

.ww-home-onboarding-planner-choice:focus-visible,
.ww-home-onboarding-planner-preset:focus-visible {
  outline: 2px solid var(--ww-onboarding-accent);
  outline-offset: 1px;
}

.ww-home-onboarding-planner-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 2px;
}

.ww-home-onboarding-planner-preset {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-control, 10px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  cursor: pointer;
}

.ww-home-onboarding-planner-preset:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ww-home-onboarding-planner-preset[data-selected="true"] {
  border-color: var(--ww-onboarding-accent);
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

/* ========================================================================== */
/* D018 + D022 + D023 Storage-First Onboarding & Zero-Project Welcome         */
/* ========================================================================== */

.ww-home-onboarding-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ww-home-onboarding-field-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
}

.ww-home-onboarding-input {
  box-sizing: border-box;
  width: 100%;
  padding: 8px 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
}

.ww-home-onboarding-input:focus-visible {
  outline: 2px solid var(--ww-onboarding-accent);
  outline-offset: 1px;
}

.ww-home-onboarding-storage {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-home-onboarding-radio-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 600px) {
  .ww-home-onboarding-radio-group {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ww-home-onboarding-radio-card {
  appearance: none;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 12px 13px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 8%, var(--dsw-alias-border-l2));
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  text-align: start;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}

.ww-home-onboarding-radio-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-home-onboarding-radio-card[data-active="true"] {
  border-color: var(--ww-onboarding-accent);
  background: var(--dsw-alias-bg-base);
}

.ww-home-onboarding-radio-card:focus-visible {
  outline: 2px solid var(--ww-onboarding-accent);
  outline-offset: 1px;
}

.ww-home-onboarding-radio-title {
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  color: var(--dsw-alias-label-primary);
}

.ww-home-onboarding-radio-desc {
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.ww-home-onboarding-backup-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 13px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-secondary);
}

.ww-home-onboarding-model-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ww-home-onboarding-link-btn {
  appearance: none;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--ww-onboarding-accent);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-onboarding-link-btn:hover {
  text-decoration: underline;
}

.ww-home-onboarding-link-btn:focus-visible,
.ww-home-onboarding-handoff-btn:focus-visible,
.ww-home-onboarding-planner-toggle:focus-visible,
.ww-welcome-open-btn:focus-visible {
  outline: 2px solid var(--ww-onboarding-accent);
  outline-offset: 1px;
}

.ww-home-onboarding-handoff-btn {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--ww-onboarding-accent);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  cursor: pointer;
}

.ww-home-onboarding-handoff-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-home-onboarding-handoff-status {
  margin: 0;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  color: var(--dsw-alias-label-secondary);
}

.ww-home-onboarding-planner-toggle {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
  text-align: start;
  cursor: pointer;
}

.ww-home-onboarding-planner-toggle:hover {
  color: var(--dsw-alias-label-primary);
}

.ww-home-onboarding-planner-caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  color: var(--dsw-alias-label-tertiary);
  transition: transform 140ms ease;
}

.ww-home-onboarding-planner-toggle[aria-expanded="true"] .ww-home-onboarding-planner-caret {
  transform: rotate(90deg);
}

.ww-welcome {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 12px 0 32px;
}

.ww-welcome-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-welcome-section-label {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
}

.ww-welcome-folder-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}

.ww-welcome-folder-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
}

.ww-welcome-folder-row:last-child {
  border-bottom: 0;
}

.ww-welcome-folder-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.ww-welcome-folder-name {
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-welcome-backup-chip {
  flex: none;
  padding: 2px 7px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: var(--ww-weight-regular, 400);
}

.ww-welcome-open-btn {
  appearance: none;
  flex: none;
  padding: 5px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-base);
  color: var(--ww-onboarding-accent);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
  cursor: pointer;
}

.ww-welcome-open-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-welcome-manual-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
}

/* ========================================================================== */
/* Sprint 17 Calm Two-Step Onboarding, Live Handoff & Welcome Polish          */
/* ========================================================================== */

.ww-onb-step-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.ww-onb-step-pills {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ww-onb-step-pill {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  cursor: pointer;
}

.ww-onb-step-pill:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-onb-step-pill[data-active="true"] {
  border-color: color-mix(in srgb, var(--ww-onboarding-accent) 36%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--ww-onboarding-accent) 10%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  font-weight: var(--ww-weight-medium, 500);
}

.ww-onb-step-pill[data-done="true"] {
  color: var(--dsw-alias-label-secondary);
}

.ww-onb-step-sep {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.ww-onb-back-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ww-onb-back-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 6px;
  border: 0;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.35;
  cursor: pointer;
}

.ww-onb-back-btn:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-onb-field-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
}

.ww-onb-muted {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  font-variant-numeric: tabular-nums;
}

.ww-onb-radio-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ww-onb-radio-card-row {
  flex-direction: row;
  align-items: flex-start;
  gap: 10px;
}

.ww-onb-radio-ring {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-base);
}

.ww-home-onboarding-radio-card[data-active="true"] .ww-onb-radio-ring {
  border-color: var(--ww-onboarding-accent);
}

.ww-onb-radio-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: transparent;
}

.ww-home-onboarding-radio-card[data-active="true"] .ww-onb-radio-dot {
  background: var(--ww-onboarding-accent);
}

.ww-onb-radio-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ww-onb-radio-note {
  font-size: 11.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.45;
  color: var(--dsw-alias-label-tertiary);
}

.ww-onb-nested-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-onb-callout {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-panel, 14px);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-onb-callout-info {
  border-color: color-mix(in srgb, var(--ww-onboarding-accent) 28%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--ww-onboarding-accent) 6%, var(--dsw-alias-bg-layer-1));
}

.ww-onb-callout-success {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--ww-onboarding-accent)) 30%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--ww-onboarding-accent)) 6%, var(--dsw-alias-bg-layer-1));
}

.ww-onb-callout-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.ww-onb-callout-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.4;
}

.ww-onb-callout-desc {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.55;
}

.ww-onb-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--ww-radius-chip, 6px);
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.35;
  white-space: nowrap;
}

.ww-onb-pill-info {
  border-color: color-mix(in srgb, var(--ww-onboarding-accent) 28%, transparent);
  background: color-mix(in srgb, var(--ww-onboarding-accent) 12%, transparent);
  color: var(--ww-onboarding-accent);
}

.ww-onb-pill-success {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--ww-onboarding-accent)) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--ww-onboarding-accent)) 12%, transparent);
  color: var(--dsw-alias-state-success-primary, var(--ww-onboarding-accent));
}

.ww-onb-disclosure-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 4px;
}

.ww-onb-disclosure-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l3);
}

.ww-onb-disclosure-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.ww-onb-pulse-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--ww-onboarding-accent);
  font-size: 12.5px;
  font-weight: var(--ww-weight-medium, 500);
}

.ww-onb-pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--ww-onboarding-accent);
}

.ww-onb-prompt-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-base);
  overflow: hidden;
}

.ww-onb-prompt-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
}

.ww-onb-prompt-label {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11.5px;
  font-weight: var(--ww-weight-medium, 500);
}

.ww-onb-prompt-copy-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border: 1px solid transparent;
  border-radius: var(--ww-radius-chip, 6px);
  background: transparent;
  color: var(--ww-onboarding-accent);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--ww-weight-medium, 500);
  line-height: 1.3;
  cursor: pointer;
}

.ww-onb-prompt-copy-btn:hover {
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ww-onb-prompt-copy-btn:focus-visible {
  outline: 2px solid var(--ww-onboarding-accent);
  outline-offset: 1px;
}

.ww-onb-prompt-box {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--ww-radius-control, 10px);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-family-mono, monospace);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

.ww-onb-prompt-box-embedded {
  border: 0;
  border-radius: 0;
}

.ww-welcome-folder-icon {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
}

.ww-welcome-folder-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.ww-welcome-folder-name-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ww-welcome-folder-sub {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ww-welcome-remote-note {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: var(--ww-weight-regular, 400);
  line-height: 1.5;
}

.ww-onb-step-pill:focus-visible,
.ww-onb-back-btn:focus-visible {
  outline: 2px solid var(--ww-onboarding-accent);
  outline-offset: 1px;
}

@media (max-width: 480px) {
  .ww-welcome-folder-row {
    gap: 8px;
    padding: 10px 12px;
  }

  .ww-home-onboarding-actions {
    width: 100%;
  }

  .ww-home-onboarding-primary {
    width: 100%;
    justify-content: center;
  }
}
`.trim();

function mountStyleSheet(
  tagId: string,
  css: string,
  doc: Document | undefined,
): () => void {
  if (!doc || !doc.head) {
    return () => {};
  }

  const selector = `style[data-plugin-css=${JSON.stringify(tagId)}]`;
  const existing = doc.querySelector(selector) as HTMLStyleElement | null;
  if (existing) {
    existing.textContent = css;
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
  styleEl.dataset.pluginCss = tagId;
  styleEl.dataset.refCount = "1";
  styleEl.textContent = css;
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

/** Ref-counted `<style>` mount for the governed Narrative `Home` view. */
export function mountHomeViewStyles(doc: Document | undefined = globalThis.document): () => void {
  return mountStyleSheet(HOME_STYLE_TAG_ID, HOME_VIEW_CSS, doc);
}
