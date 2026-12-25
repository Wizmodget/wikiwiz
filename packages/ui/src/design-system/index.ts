/**
 * Public Barrel for WikiWiz Human-First Client Design System (`WOS-21`).
 *
 * `D012` / `WOS-82` adds the shared multi-workspace boundary primitives (pure Silo / Collection
 * grouping and boundary-copy helpers) plus the grouped switcher, quiet boundary pill, zero-YAML
 * boundaries popover, and non-local provenance pill, all built from plain semantic elements so
 * they extract cleanly into `@wikiwiz/ui` in Sprint 10.
 *
 * `D024` / `WOS-139` adds the zero-dependency `CustomDropdown` primitive and the scope-grouped
 * unified `SettingsModal` (plus reworked `HelpMenuPopover`).
 */

export * from "./human-labels.js";
export * from "./markdown.js";
export * from "./styles.js";
export * from "./typed-cards.js";
export * from "./workspace-boundary.js";
export * from "./boundary-controls.js";
export * from "./custom-dropdown.js";
export * from "./settings-modal.js";
export * from "./help-menu.js";
export * from "./keyboard.js";
export * from "./update-banner.js";
