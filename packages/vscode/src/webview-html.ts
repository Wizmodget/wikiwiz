/**
 * Strict-CSP Webview Document & Code-OSS Theme Token Bridge (`D013`, `WOS-91`).
 *
 * Every Webview document this extension renders is produced here as one pure string, so the
 * sandbox contract is auditable without launching an editor: cryptographic per-render nonce,
 * the locked `default-src 'none'` CSP directive (`WOS-86`), and a stylesheet that maps
 * `--vscode-*` theme variables onto the WikiWiz token layers.
 *
 * ## Two token layers, one theme
 *
 * `@wikiwiz/ui` paints itself with `--dsw-alias-*` / `--dsh-*` variables (its DSH origin), which the
 * design system re-exports as `--ww-*` tokens. A Code-OSS Webview has none of those: it injects
 * `--vscode-*` variables for the user's active color theme. So this module bridges in the middle:
 *
 * ```
 * --vscode-*   (Code-OSS, per theme)
 *      ->  --dsw-alias-* / --dsh-*   (what the shared UI consumes)
 *      ->  --ww-*                    (explicit surface/text/border/accent contract)
 * ```
 *
 * The bridge is declared on `body`, not only `:root`, because `@wikiwiz/ui` re-declares
 * `--ww-accent` on `[data-wikiweb-shell]` / `.ww-prose`; an inherited `body` value loses to those
 * closer selectors, while the `--dsw-alias-*` values they resolve *through* are ours.
 *
 * Dark, Light, and High-Contrast all ride the same table: Code-OSS supplies the concrete colors,
 * and High-Contrast additionally swaps hairline borders for its `contrastBorder` so a 320px
 * Activity Bar sidebar reads as a native editor surface in every theme.
 */

import { randomBytes as nodeRandomBytes } from "node:crypto";

import type { WikiWebColorScheme } from "@wikiwiz/ui/contracts";

import {
  WIKIWIZ_WEBVIEW_BOOT_ID,
  WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE,
  WIKIWIZ_WEBVIEW_ROOT_ID,
  WIKIWIZ_WEBVIEW_SURFACE_ATTRIBUTE,
  buildWebviewCspDirective,
  resolveWebviewThemeKind,
} from "./contracts.js";
import type { WikiWizWebviewSurface } from "./contracts.js";

export {
  WIKIWIZ_WEBVIEW_BOOT_ID,
  WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE,
  WIKIWIZ_WEBVIEW_ROOT_ID,
  WIKIWIZ_WEBVIEW_SURFACE_ATTRIBUTE,
  WIKIWIZ_WEBVIEW_THEME_KINDS,
  resolveWebviewThemeKind,
} from "./contracts.js";
export type {
  WikiWizWebviewSurface,
  WikiWizWebviewThemeKind,
} from "./contracts.js";

/**
 * Mints a fresh cryptographic nonce for one Webview render (`24` random bytes -> `32`
 * base64url characters, which satisfies the locked `^[A-Za-z0-9_-]{16,128}$` CSP grammar).
 *
 * A render always gets a new nonce, so a leaked document cannot be replayed by injected markup.
 */
export function createWebviewNonce(
  randomBytes: (size: number) => Uint8Array = nodeRandomBytes,
): string {
  const nonce = Buffer.from(randomBytes(24)).toString("base64url");
  if (!/^[A-Za-z0-9_-]{16,128}$/u.test(nonce)) {
    throw new Error("createWebviewNonce produced an invalid CSP nonce");
  }
  return nonce;
}

export interface ThemeToken {
  readonly name: string;
  readonly value: string;
}

/**
 * The `--vscode-*` -> `--dsw-alias-*` / `--dsh-*` bridge, in cascade order.
 *
 * Every value carries a literal fallback because themes legitimately omit variables
 * (`panel-border` is undefined in many light themes, `testing-iconPassed` is editor-build specific).
 */
export const WIKIWIZ_WEBVIEW_THEME_TOKENS: readonly ThemeToken[] = [
  // ---- Surfaces -------------------------------------------------------------------------
  { name: "--dsw-alias-bg-base", value: "var(--vscode-editor-background, #1f1f1f)" },
  {
    name: "--dsw-alias-bg-layer-1",
    value: "var(--vscode-sideBar-background, var(--vscode-editor-background, #181818))",
  },
  {
    name: "--dsw-alias-bg-layer-2",
    value:
      "var(--vscode-editorWidget-background, var(--vscode-sideBar-background, var(--vscode-editor-background, #232323)))",
  },
  {
    name: "--dsw-alias-bg-layer-3",
    value:
      "var(--vscode-input-background, var(--vscode-editorWidget-background, var(--vscode-editor-background, #2a2a2a)))",
  },
  {
    name: "--dsw-alias-bg-layer-page",
    value: "var(--vscode-editor-background, #1f1f1f)",
  },
  {
    name: "--dsw-alias-bg-mask",
    value:
      "color-mix(in srgb, var(--vscode-editor-background, #000000) 72%, transparent)",
  },

  // ---- Text -----------------------------------------------------------------------------
  { name: "--dsw-alias-label-primary", value: "var(--vscode-foreground, #cccccc)" },
  {
    name: "--dsw-alias-label-secondary",
    value: "var(--vscode-descriptionForeground, var(--vscode-foreground, #9d9d9d))",
  },
  {
    name: "--dsw-alias-label-tertiary",
    value:
      "var(--vscode-disabledForeground, var(--vscode-descriptionForeground, var(--vscode-foreground, #8b8b8b)))",
  },
  {
    name: "--dsw-alias-label-primary-foreground",
    value: "var(--vscode-button-foreground, #ffffff)",
  },
  {
    name: "--dsw-alias-label-warning",
    value: "var(--vscode-editorWarning-foreground, #cca700)",
  },

  // ---- Hairline borders ----------------------------------------------------------------
  {
    name: "--dsw-alias-border-l1",
    value:
      "var(--vscode-panel-border, var(--vscode-editorWidget-border, rgba(128, 128, 128, 0.18)))",
  },
  {
    name: "--dsw-alias-border-l2",
    value:
      "var(--vscode-editorWidget-border, var(--vscode-panel-border, rgba(128, 128, 128, 0.26)))",
  },
  {
    name: "--dsw-alias-border-l3",
    value:
      "var(--vscode-widget-border, var(--vscode-editorWidget-border, rgba(128, 128, 128, 0.34)))",
  },

  // ---- Semantic states -------------------------------------------------------------------
  { name: "--dsw-alias-state-error-primary", value: "var(--vscode-errorForeground, #f14c4c)" },
  {
    name: "--dsw-alias-state-warn-primary",
    value: "var(--vscode-editorWarning-foreground, #cca700)",
  },
  {
    name: "--dsw-alias-state-success-primary",
    value: "var(--vscode-testing-iconPassed, var(--vscode-charts-green, #89d185))",
  },
  {
    name: "--dsw-alias-state-info-primary",
    value: "var(--vscode-charts-blue, var(--vscode-textLink-foreground, #3794ff))",
  },
  {
    name: "--dsw-alias-state-business-primary",
    value: "var(--vscode-charts-blue, var(--vscode-textLink-foreground, #3794ff))",
  },

  // ---- Accent, links and buttons ---------------------------------------------------------
  { name: "--dsw-alias-link", value: "var(--vscode-textLink-foreground, #3794ff)" },
  {
    name: "--dsw-alias-brand-primary",
    value: "var(--vscode-textLink-foreground, #3794ff)",
  },
  {
    name: "--dsw-alias-button-info-fill",
    value: "var(--vscode-button-background, #0e639c)",
  },
  {
    name: "--dsw-alias-button-primary-fill",
    value: "var(--vscode-button-background, #0e639c)",
  },
  {
    name: "--dsw-alias-button-primary-hover",
    value: "var(--vscode-button-hoverBackground, #1177bb)",
  },

  // ---- Interactive fills ------------------------------------------------------------------
  {
    name: "--dsw-alias-interactive-bg-hover",
    value: "var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.12))",
  },
  {
    name: "--dsw-alias-interactive-bg-active",
    value: "var(--vscode-list-activeSelectionBackground, rgba(128, 128, 128, 0.2))",
  },
  {
    name: "--dsw-alias-interactive-hover",
    value: "var(--vscode-list-hoverForeground, var(--vscode-foreground, #cccccc))",
  },

  // ---- Elevation --------------------------------------------------------------------------
  {
    name: "--dsw-alias-shadow-l2",
    value: "0 1px 2px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.16))",
  },
  {
    name: "--dsw-alias-shadow-popover",
    value: "0 8px 24px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.28))",
  },

  // ---- Typography ------------------------------------------------------------------------
  {
    name: "--dsh-font-family-text",
    value:
      'var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", sans-serif)',
  },
  {
    name: "--dsh-font-family-code",
    value:
      'var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace)',
  },
  { name: "--dsh-code-font-size", value: "var(--vscode-editor-font-size, 12px)" },
  { name: "--dsh-content-font-size", value: "var(--vscode-font-size, 13px)" },

  // ---- Explicit --ww-* surface / text / border / accent contract --------------------------
  {
    name: "--ww-surface",
    value: "var(--vscode-editor-background, #1f1f1f)",
  },
  {
    name: "--ww-surface-raised",
    value: "var(--vscode-sideBar-background, var(--vscode-editor-background, #232323))",
  },
  {
    name: "--ww-surface-sunken",
    value:
      "var(--vscode-input-background, var(--vscode-editorWidget-background, var(--vscode-editor-background, #171717)))",
  },
  { name: "--ww-text", value: "var(--vscode-foreground, #cccccc)" },
  {
    name: "--ww-text-muted",
    value: "var(--vscode-descriptionForeground, var(--vscode-foreground, #9d9d9d))",
  },
  {
    name: "--ww-text-subtle",
    value:
      "var(--vscode-disabledForeground, var(--vscode-descriptionForeground, var(--vscode-foreground, #8b8b8b)))",
  },
  {
    name: "--ww-border",
    value:
      "var(--vscode-panel-border, var(--vscode-editorWidget-border, rgba(128, 128, 128, 0.26)))",
  },
  {
    name: "--ww-border-strong",
    value:
      "var(--vscode-widget-border, var(--vscode-editorWidget-border, rgba(128, 128, 128, 0.34)))",
  },
  { name: "--ww-accent", value: "var(--vscode-textLink-foreground, #3794ff)" },
  {
    name: "--ww-accent-subtle",
    value: "color-mix(in srgb, var(--vscode-textLink-foreground, #3794ff) 12%, transparent)",
  },
  {
    name: "--ww-accent-border",
    value: "color-mix(in srgb, var(--vscode-textLink-foreground, #3794ff) 38%, transparent)",
  },
  {
    name: "--ww-focus-ring",
    value: "var(--vscode-focusBorder, var(--vscode-textLink-foreground, #3794ff))",
  },
  {
    name: "--ww-selection",
    value:
      "var(--vscode-editor-selectionBackground, var(--vscode-list-activeSelectionBackground, rgba(128, 128, 128, 0.24)))",
  },
];

/**
 * Renders the bridged variable table for one color scheme.
 *
 * The High Contrast override block is emitted for **every** scheme: it is inert until
 * `data-ww-color-scheme="high-contrast"` lands on the mount root, which is exactly what a live
 * `ww:theme-sync` message does. That keeps a theme switch a one-attribute repaint instead of a
 * document reload that would throw away the reader's DOM scroll position.
 */
export function buildThemeTokenCss(colorScheme: WikiWebColorScheme): string {
  const declarations = WIKIWIZ_WEBVIEW_THEME_TOKENS.map(
    (token) => `  ${token.name}: ${token.value};`,
  ).join("\n");

  const lines: string[] = [];
  lines.push(
    "/* WikiWiz Webview theme bridge: Code-OSS --vscode-* variables feed the shared UI tokens. */",
    ":root {",
    `  color-scheme: ${colorScheme === "light" ? "light" : "dark"};`,
    "}",
    "",
    ":root,",
    "body {",
    declarations,
    "}",
    "",
    "html,",
    "body {",
    "  margin: 0;",
    "  padding: 0;",
    "  height: 100%;",
    "  background: var(--dsw-alias-bg-base);",
    "}",
    "",
    "body {",
    "  background: var(--dsw-alias-bg-base);",
    "  color: var(--dsw-alias-label-primary);",
    "  font-family: var(--dsh-font-family-text);",
    "  font-size: var(--dsh-content-font-size);",
    "  -webkit-font-smoothing: antialiased;",
    "  overflow: hidden;",
    "}",
    "",
    "* {",
    "  box-sizing: border-box;",
    "}",
    "",
    "::selection {",
    "  background: var(--ww-selection);",
    "}",
    "",
    `#${WIKIWIZ_WEBVIEW_ROOT_ID} {`,
    "  height: 100vh;",
    "  min-width: 0;",
    "  overflow: hidden;",
    "}",
    "",
    `[${WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE}="light"] {`,
    "  color-scheme: light;",
    "}",
    "",
    `[${WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE}="dark"] {`,
    "  color-scheme: dark;",
    "}",
    "",
    `[${WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE}="high-contrast"] {`,
    "  --dsw-alias-border-l1: var(--vscode-contrastBorder, currentColor);",
    "  --dsw-alias-border-l2: var(--vscode-contrastBorder, currentColor);",
    "  --dsw-alias-border-l3: var(--vscode-contrastActiveBorder, var(--vscode-contrastBorder, currentColor));",
    "  --ww-border: var(--vscode-contrastBorder, currentColor);",
    "  --ww-border-strong: var(--vscode-contrastActiveBorder, var(--vscode-contrastBorder, currentColor));",
    "  --ww-focus-ring: var(--vscode-focusBorder, var(--vscode-contrastActiveBorder, currentColor));",
    "}",
  );

  lines.push(
    "",
    `#${WIKIWIZ_WEBVIEW_BOOT_ID} {`,
    "  display: flex;",
    "  flex-direction: column;",
    "  gap: 6px;",
    "  align-items: flex-start;",
    "  justify-content: center;",
    "  height: 100vh;",
    "  padding: 24px;",
    "  color: var(--dsw-alias-label-secondary);",
    "  font-family: var(--dsh-font-family-text);",
    "}",
    "",
    `#${WIKIWIZ_WEBVIEW_BOOT_ID} .ww-boot-mark {`,
    "  color: var(--dsw-alias-label-primary);",
    "  font-size: 14px;",
    "  font-weight: var(--ww-weight-medium, 500);",
    "  letter-spacing: 0.01em;",
    "}",
    "",
    `#${WIKIWIZ_WEBVIEW_BOOT_ID} .ww-boot-note {`,
    "  font-size: 12px;",
    "}",
  );

  return `${lines.join("\n")}\n`;
}

/** Every option needed to render one Webview document. */
export interface WebviewHtmlOptions {
  /** `webview.cspSource` from the Code-OSS host. */
  readonly cspSource: string;
  /** Per-render nonce from {@link createWebviewNonce}. */
  readonly nonce: string;
  /** `webview.asWebviewUri(...)` for the compiled `dist/webview.js`. */
  readonly scriptUri: string;
  readonly colorScheme: WikiWebColorScheme;
  readonly surface: WikiWizWebviewSurface;
  /** BCP-47 tag for the document (`navigator.language` by the time the bundle runs). */
  readonly locale?: string;
  readonly title?: string;
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/"/gu, "&quot;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;");
}

/**
 * Renders the complete Webview HTML document.
 *
 * The output contains exactly one external reference — the `script` element pointing at the
 * extension's own `webview.js` through `asWebviewUri` — and no inline script at all, so the locked
 * CSP (`script-src 'nonce-...'`) is the only execution path and there is no network surface.
 */
export function renderWebviewHtml(options: WebviewHtmlOptions): string {
  const csp = buildWebviewCspDirective({
    cspSource: options.cspSource,
    nonce: options.nonce,
  });
  const themeKind = resolveWebviewThemeKind(options.colorScheme);
  const locale = options.locale !== undefined && options.locale.trim().length > 0
    ? options.locale.trim()
    : "en";
  const title = options.title ?? "WikiWiz";
  const scriptUri = escapeAttribute(options.scriptUri);

  return `<!DOCTYPE html>
<html lang="${escapeAttribute(locale)}" ${WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE}="${options.colorScheme}" data-vscode-theme-kind="${themeKind}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="${options.colorScheme === "light" ? "light" : "dark"}" />
<title>${escapeAttribute(title)}</title>
<style>
${buildThemeTokenCss(options.colorScheme)}</style>
</head>
<body ${WIKIWIZ_WEBVIEW_SURFACE_ATTRIBUTE}="${options.surface}" ${WIKIWIZ_WEBVIEW_COLOR_SCHEME_ATTRIBUTE}="${options.colorScheme}">
<div id="${WIKIWIZ_WEBVIEW_BOOT_ID}" role="status" aria-live="polite">
<span class="ww-boot-mark">WikiWiz</span>
<span class="ww-boot-note">Opening your project knowledge...</span>
</div>
<div id="${WIKIWIZ_WEBVIEW_ROOT_ID}"></div>
<script nonce="${escapeAttribute(options.nonce)}" src="${scriptUri}"></script>
</body>
</html>
`;
}
