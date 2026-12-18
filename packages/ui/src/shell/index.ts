/**
 * Public Barrel for the Portable WikiWeb Shell (`packages/ui/src/shell/index.ts`, `D013`, `WOS-88`).
 *
 * Intentionally excludes DSH-only host bindings that remain in `wikiwiz-dsh-plugin` (`WOS-89`):
 * `WikiWizSidebarIcon` (DSH sidebar slot) and `search-shortcut` (`ctx.shortcuts`). Harness-specific
 * chrome belongs to the harness package; `@wikiwiz/ui` owns only what renders identically anywhere.
 */

export * from "./error-boundary.js";
export * from "./keyboard.js";
export * from "./locales.js";
export * from "./state-persistence.js";
export * from "./styles.js";
export * from "./wiki-sync.js";
export * from "./wiki-sync-controls.js";
export * from "./WikiWebShell.js";
