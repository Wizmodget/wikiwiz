/**
 * Portable Package Identity for `@wikiwiz/ui` (`D013`).
 *
 * Replaces the retired harness-scoped identity constants the browser shell used while it lived
 * inside `wikiwiz-dsh-plugin`. `@wikiwiz/ui` is the shared renderer for every harness
 * (DSH Web/Electron, Code-OSS Webviews, MCP Apps), so the style-tag namespace and disposer type must
 * be host-neutral: no harness-owned package specifier may appear anywhere in this package.
 */

/**
 * Stable namespace stamped onto every `<style data-plugin>` node injected by the shared shell.
 * Harnesses key style teardown and DevTools attribution off this value, so it must never change.
 */
export const WIKIWIZ_UI_PACKAGE_ID = "@wikiwiz/ui" as const;

/**
 * Idempotent teardown callback returned by effectful mounts (`mountWikiWebStyles`, host adapters).
 */
export type WikiWizDisposer = () => void;
