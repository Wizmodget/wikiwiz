/**
 * Self-Contained `SEP-1865` MCP App HTML Document & `--color-*` Theme Bridge (`D013`, `WOS-96`).
 *
 * Produces the single HTML5 document served at `ui://wikiwiz/workspace` (`text/html;profile=mcp-app`).
 * Because MCP App iframes enforce `default-src 'none'; script-src 'self' 'unsafe-inline'; connect-src 'none'`,
 * both the theme stylesheet and the compiled standalone `@wikiwiz/ui` bundle (`dist/mcp-app.js`) are
 * inlined into one self-contained payload (well below Antigravity's 10 MiB resource limit).
 *
 * Theme mapping:
 *
 * ```
 * --color-* / --font-*   (SEP-1865 host style variables: Antigravity 2.0, Claude Desktop, Codex App)
 *   + --ww-fallback-*    (Dark / Light defaults when a host omits optional tokens)
 *   -> --dsw-alias-* / --dsh-* / --ww-*   (consumed by WikiWebShell)
 * ```
 */

import fs from "node:fs";
import { fileURLToPath } from "node:url";

import type { WikiWebColorScheme } from "@wikiwiz/ui/contracts";

import {
  WIKIWIZ_MCP_APP_BOOT_ID,
  WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE,
  WIKIWIZ_MCP_APP_ROOT_ID,
} from "./contracts.js";

export interface McpAppThemeToken {
  readonly name: string;
  readonly value: string;
}

/**
 * Bridges `SEP-1865` `--color-*` and `--font-*` host CSS variables onto the shared `@wikiwiz/ui`
 * token contract, falling back to `--ww-fallback-*` palette slots switched by `data-ww-color-scheme`.
 */
export const WIKIWIZ_MCP_APP_THEME_TOKENS: readonly McpAppThemeToken[] = [
  // ---- Surfaces -------------------------------------------------------------------------
  { name: "--dsw-alias-bg-base", value: "var(--color-background-primary, var(--ww-fb-bg-base))" },
  {
    name: "--dsw-alias-bg-layer-1",
    value: "var(--color-background-secondary, var(--color-background-primary, var(--ww-fb-bg-1)))",
  },
  {
    name: "--dsw-alias-bg-layer-2",
    value: "var(--color-background-tertiary, var(--color-background-secondary, var(--ww-fb-bg-2)))",
  },
  {
    name: "--dsw-alias-bg-layer-3",
    value: "var(--color-background-tertiary, var(--ww-fb-bg-3))",
  },
  {
    name: "--dsw-alias-bg-layer-page",
    value: "var(--color-background-primary, var(--ww-fb-bg-base))",
  },
  {
    name: "--dsw-alias-bg-mask",
    value: "color-mix(in srgb, var(--color-background-primary, var(--ww-fb-bg-base)) 72%, transparent)",
  },

  // ---- Text -----------------------------------------------------------------------------
  { name: "--dsw-alias-label-primary", value: "var(--color-text-primary, var(--ww-fb-text-1))" },
  {
    name: "--dsw-alias-label-secondary",
    value: "var(--color-text-secondary, var(--ww-fb-text-2))",
  },
  {
    name: "--dsw-alias-label-tertiary",
    value: "var(--color-text-tertiary, var(--color-text-disabled, var(--ww-fb-text-3)))",
  },
  {
    name: "--dsw-alias-label-primary-foreground",
    value: "var(--color-text-inverse, #ffffff)",
  },
  {
    name: "--dsw-alias-label-warning",
    value: "var(--color-text-warning, var(--ww-fb-warn))",
  },

  // ---- Hairline borders -----------------------------------------------------------------
  {
    name: "--dsw-alias-border-l1",
    value: "var(--color-border-primary, var(--ww-fb-border-1))",
  },
  {
    name: "--dsw-alias-border-l2",
    value: "var(--color-border-secondary, var(--color-border-primary, var(--ww-fb-border-2)))",
  },
  {
    name: "--dsw-alias-border-l3",
    value: "var(--color-border-tertiary, var(--color-border-secondary, var(--ww-fb-border-3)))",
  },

  // ---- Semantic states ------------------------------------------------------------------
  {
    name: "--dsw-alias-state-error-primary",
    value: "var(--color-text-danger, var(--ww-fb-error))",
  },
  {
    name: "--dsw-alias-state-warn-primary",
    value: "var(--color-text-warning, var(--ww-fb-warn))",
  },
  {
    name: "--dsw-alias-state-success-primary",
    value: "var(--color-text-success, var(--ww-fb-success))",
  },
  {
    name: "--dsw-alias-state-info-primary",
    value: "var(--color-text-info, var(--ww-fb-accent))",
  },
  {
    name: "--dsw-alias-state-business-primary",
    value: "var(--color-text-info, var(--ww-fb-accent))",
  },

  // ---- Accent, links and buttons --------------------------------------------------------
  { name: "--dsw-alias-link", value: "var(--color-text-info, var(--ww-fb-accent))" },
  { name: "--dsw-alias-brand-primary", value: "var(--color-text-info, var(--ww-fb-accent))" },
  { name: "--dsw-alias-button-info-fill", value: "var(--ww-fb-button-fill)" },
  { name: "--dsw-alias-button-primary-fill", value: "var(--ww-fb-button-fill)" },
  { name: "--dsw-alias-button-primary-hover", value: "var(--ww-fb-button-hover)" },

  // ---- Interactive fills ----------------------------------------------------------------
  {
    name: "--dsw-alias-interactive-bg-hover",
    value: "color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent)",
  },
  {
    name: "--dsw-alias-interactive-bg-active",
    value: "color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent)",
  },
  { name: "--dsw-alias-interactive-hover", value: "var(--dsw-alias-label-primary)" },

  // ---- Elevation ------------------------------------------------------------------------
  { name: "--dsw-alias-shadow-l2", value: "var(--shadow-sm, 0 1px 2px rgba(0, 0, 0, 0.16))" },
  {
    name: "--dsw-alias-shadow-popover",
    value: "var(--shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.28))",
  },

  // ---- Typography -----------------------------------------------------------------------
  {
    name: "--dsh-font-family-text",
    value:
      'var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", system-ui, sans-serif)',
  },
  {
    name: "--dsh-font-family-code",
    value: 'var(--font-mono, ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace)',
  },
  { name: "--dsh-code-font-size", value: "var(--font-text-sm-size, 12px)" },
  { name: "--dsh-content-font-size", value: "var(--font-text-md-size, 13.5px)" },

  // ---- Explicit --ww-* surface / text / border / accent contract ------------------------
  { name: "--ww-surface", value: "var(--dsw-alias-bg-base)" },
  { name: "--ww-surface-raised", value: "var(--dsw-alias-bg-layer-1)" },
  { name: "--ww-surface-sunken", value: "var(--dsw-alias-bg-layer-2)" },
  { name: "--ww-text", value: "var(--dsw-alias-label-primary)" },
  { name: "--ww-text-muted", value: "var(--dsw-alias-label-secondary)" },
  { name: "--ww-text-subtle", value: "var(--dsw-alias-label-tertiary)" },
  { name: "--ww-border", value: "var(--dsw-alias-border-l2)" },
  { name: "--ww-border-strong", value: "var(--dsw-alias-border-l3)" },
  { name: "--ww-accent", value: "var(--dsw-alias-link)" },
  {
    name: "--ww-accent-subtle",
    value: "color-mix(in srgb, var(--ww-accent) 12%, transparent)",
  },
  {
    name: "--ww-accent-border",
    value: "color-mix(in srgb, var(--ww-accent) 38%, transparent)",
  },
  {
    name: "--ww-focus-ring",
    value: "var(--color-ring-primary, var(--ww-accent))",
  },
  {
    name: "--ww-selection",
    value: "color-mix(in srgb, var(--ww-accent) 22%, transparent)",
  },
];

export function buildMcpAppThemeCss(defaultColorScheme: WikiWebColorScheme = "dark"): string {
  const declarations = WIKIWIZ_MCP_APP_THEME_TOKENS.map(
    (token) => `  ${token.name}: ${token.value};`,
  ).join("\n");

  return [
    "/* WikiWiz MCP App theme bridge: SEP-1865 --color-* variables feed shared UI tokens. */",
    ":root {",
    `  color-scheme: ${defaultColorScheme === "light" ? "light" : "dark"};`,
    "  --ww-fb-bg-base: #16171a;",
    "  --ww-fb-bg-1: #1c1e22;",
    "  --ww-fb-bg-2: #23262b;",
    "  --ww-fb-bg-3: #2b2f36;",
    "  --ww-fb-text-1: #eceef2;",
    "  --ww-fb-text-2: #9ea4b0;",
    "  --ww-fb-text-3: #707784;",
    "  --ww-fb-border-1: rgba(255, 255, 255, 0.08);",
    "  --ww-fb-border-2: rgba(255, 255, 255, 0.13);",
    "  --ww-fb-border-3: rgba(255, 255, 255, 0.2);",
    "  --ww-fb-accent: #4ea1ff;",
    "  --ww-fb-button-fill: #2563eb;",
    "  --ww-fb-button-hover: #1d4ed8;",
    "  --ww-fb-error: #f87171;",
    "  --ww-fb-warn: #fbbf24;",
    "  --ww-fb-success: #4ade80;",
    "}",
    "",
    "@media (prefers-color-scheme: dark) {",
    "  :root {",
    "    color-scheme: dark;",
    "    --ww-fb-bg-base: #16171a;",
    "    --ww-fb-bg-1: #1c1e22;",
    "    --ww-fb-bg-2: #23262b;",
    "    --ww-fb-bg-3: #2b2f36;",
    "    --ww-fb-text-1: #eceef2;",
    "    --ww-fb-text-2: #9ea4b0;",
    "    --ww-fb-text-3: #707784;",
    "    --ww-fb-border-1: rgba(255, 255, 255, 0.08);",
    "    --ww-fb-border-2: rgba(255, 255, 255, 0.13);",
    "    --ww-fb-border-3: rgba(255, 255, 255, 0.2);",
    "    --ww-fb-accent: #4ea1ff;",
    "    --ww-fb-button-fill: #2563eb;",
    "    --ww-fb-button-hover: #1d4ed8;",
    "    --ww-fb-error: #f87171;",
    "    --ww-fb-warn: #fbbf24;",
    "    --ww-fb-success: #4ade80;",
    "  }",
    "}",
    "",
    "@media (prefers-color-scheme: light) {",
    "  :root {",
    "    color-scheme: light;",
    "    --ww-fb-bg-base: #ffffff;",
    "    --ww-fb-bg-1: #f7f8fa;",
    "    --ww-fb-bg-2: #eff1f5;",
    "    --ww-fb-bg-3: #e5e8ef;",
    "    --ww-fb-text-1: #181a1f;",
    "    --ww-fb-text-2: #555b66;",
    "    --ww-fb-text-3: #808794;",
    "    --ww-fb-border-1: rgba(15, 23, 42, 0.08);",
    "    --ww-fb-border-2: rgba(15, 23, 42, 0.13);",
    "    --ww-fb-border-3: rgba(15, 23, 42, 0.2);",
    "    --ww-fb-accent: #2563eb;",
    "    --ww-fb-button-fill: #2563eb;",
    "    --ww-fb-button-hover: #1d4ed8;",
    "    --ww-fb-error: #dc2626;",
    "    --ww-fb-warn: #d97706;",
    "    --ww-fb-success: #16a34a;",
    "  }",
    "}",
    "",
    `[${WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE}="dark"],`,
    '[data-theme="dark"] {',
    "  color-scheme: dark;",
    "  --ww-fb-bg-base: #16171a;",
    "  --ww-fb-bg-1: #1c1e22;",
    "  --ww-fb-bg-2: #23262b;",
    "  --ww-fb-bg-3: #2b2f36;",
    "  --ww-fb-text-1: #eceef2;",
    "  --ww-fb-text-2: #9ea4b0;",
    "  --ww-fb-text-3: #707784;",
    "  --ww-fb-border-1: rgba(255, 255, 255, 0.08);",
    "  --ww-fb-border-2: rgba(255, 255, 255, 0.13);",
    "  --ww-fb-border-3: rgba(255, 255, 255, 0.2);",
    "  --ww-fb-accent: #4ea1ff;",
    "  --ww-fb-button-fill: #2563eb;",
    "  --ww-fb-button-hover: #1d4ed8;",
    "  --ww-fb-error: #f87171;",
    "  --ww-fb-warn: #fbbf24;",
    "  --ww-fb-success: #4ade80;",
    "}",
    "",
    `[${WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE}="light"],`,
    '[data-theme="light"] {',
    "  color-scheme: light;",
    "  --ww-fb-bg-base: #ffffff;",
    "  --ww-fb-bg-1: #f7f8fa;",
    "  --ww-fb-bg-2: #eff1f5;",
    "  --ww-fb-bg-3: #e5e8ef;",
    "  --ww-fb-text-1: #181a1f;",
    "  --ww-fb-text-2: #555b66;",
    "  --ww-fb-text-3: #808794;",
    "  --ww-fb-border-1: rgba(15, 23, 42, 0.08);",
    "  --ww-fb-border-2: rgba(15, 23, 42, 0.13);",
    "  --ww-fb-border-3: rgba(15, 23, 42, 0.2);",
    "  --ww-fb-accent: #2563eb;",
    "  --ww-fb-button-fill: #2563eb;",
    "  --ww-fb-button-hover: #1d4ed8;",
    "  --ww-fb-error: #dc2626;",
    "  --ww-fb-warn: #d97706;",
    "  --ww-fb-success: #16a34a;",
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
    "  width: 100%;",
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
    `#${WIKIWIZ_MCP_APP_ROOT_ID} {`,
    "  width: 100%;",
    "  height: 100vh;",
    "  min-height: 0;",
    "  min-width: 0;",
    "  overflow: hidden;",
    "}",
    "",
    `#${WIKIWIZ_MCP_APP_BOOT_ID} {`,
    "  position: fixed;",
    "  inset: 0;",
    "  z-index: 9999;",
    "  background: var(--dsw-alias-bg-base);",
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
    `#${WIKIWIZ_MCP_APP_BOOT_ID} .ww-boot-mark {`,
    "  color: var(--dsw-alias-label-primary);",
    "  font-size: 14px;",
    "  font-weight: 500;",
    "  letter-spacing: 0.01em;",
    "}",
    "",
    `#${WIKIWIZ_MCP_APP_BOOT_ID} .ww-boot-note {`,
    "  font-size: 12px;",
    "}",
    "",
  ].join("\n");
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/"/gu, "&quot;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;");
}

/**
 * Escapes `</script` sequences inside an inline JavaScript payload so the HTML parser can never
 * close `<script>` early on a string literal inside Markdown/HTML utilities.
 */
export function escapeInlineScriptContent(scriptText: string): string {
  return scriptText.replace(/<\/script/giu, "<\\/script");
}

let cachedDefaultBundle: string | null = null;

/**
 * Resolves the compiled `dist/mcp-app.js` artifact from either `dist/` (production) or
 * `dist/__tests__/src/` (`node --test`).
 */
export function readDefaultMcpAppBundle(): string {
  if (cachedDefaultBundle !== null) {
    return cachedDefaultBundle;
  }
  const candidates = [
    new URL("./mcp-app.js", import.meta.url),
    new URL("../../mcp-app.js", import.meta.url),
    new URL("../../dist/mcp-app.js", import.meta.url),
  ];
  for (const candidateUrl of candidates) {
    try {
      const filePath = fileURLToPath(candidateUrl);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        cachedDefaultBundle = fs.readFileSync(filePath, "utf8");
        return cachedDefaultBundle;
      }
    } catch {
      // Try next candidate location.
    }
  }
  throw new Error(
    '@wikiwiz/mcp: compiled "dist/mcp-app.js" bundle not found; run "pnpm --filter @wikiwiz/mcp build"',
  );
}

export interface RenderMcpAppHtmlOptions {
  /** Compiled standalone JS bundle (defaults to `dist/mcp-app.js`). */
  readonly bundleJs?: string;
  readonly colorScheme?: WikiWebColorScheme;
  readonly locale?: string;
  readonly title?: string;
}

const MAX_CUSTOM_HTML_CACHE_ENTRIES = 8;
const cachedDefaultHtml = new Map<string, string>();
const cachedCustomHtml = new Map<string, { readonly bundleJs: string; readonly html: string }>();

export function renderMcpAppHtml(options: RenderMcpAppHtmlOptions = {}): string {
  const explicitColorScheme = options.colorScheme;
  const colorScheme = explicitColorScheme ?? "dark";
  const locale =
    options.locale !== undefined && options.locale.trim().length > 0
      ? options.locale.trim()
      : "en";
  const title = options.title ?? "WikiWiz";
  const useDefaultBundle = options.bundleJs === undefined;
  const cacheKey = `${explicitColorScheme ?? "auto"}\0${locale}\0${title}`;

  if (useDefaultBundle) {
    const cached = cachedDefaultHtml.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
  } else {
    const cached = cachedCustomHtml.get(cacheKey);
    if (cached !== undefined && cached.bundleJs === options.bundleJs) {
      return cached.html;
    }
  }

  const bundleJs = useDefaultBundle ? readDefaultMcpAppBundle() : (options.bundleJs as string);
  const safeInlineScript = escapeInlineScriptContent(bundleJs);
  const htmlThemeAttrs =
    explicitColorScheme !== undefined
      ? ` data-theme="${explicitColorScheme === "light" ? "light" : "dark"}" ${WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE}="${explicitColorScheme}"`
      : "";
  const bodyThemeAttr =
    explicitColorScheme !== undefined
      ? ` ${WIKIWIZ_MCP_APP_COLOR_SCHEME_ATTRIBUTE}="${explicitColorScheme}"`
      : "";
  const metaColorScheme =
    explicitColorScheme !== undefined
      ? explicitColorScheme === "light"
        ? "light"
        : "dark"
      : "light dark";

  const html = `<!DOCTYPE html>
<html lang="${escapeAttribute(locale)}"${htmlThemeAttrs}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="${metaColorScheme}" />
<title>${escapeAttribute(title)}</title>
<style>
${buildMcpAppThemeCss(colorScheme)}</style>
</head>
<body${bodyThemeAttr}>
<div id="${WIKIWIZ_MCP_APP_BOOT_ID}" role="status" aria-live="polite">
<span class="ww-boot-mark">WikiWiz</span>
<span class="ww-boot-note">Opening your project knowledge...</span>
</div>
<div id="${WIKIWIZ_MCP_APP_ROOT_ID}"></div>
<script>
${safeInlineScript}
</script>
</body>
</html>
`;

  if (useDefaultBundle) {
    cachedDefaultHtml.set(cacheKey, html);
  } else {
    if (cachedCustomHtml.size >= MAX_CUSTOM_HTML_CACHE_ENTRIES) {
      const oldestKey = cachedCustomHtml.keys().next().value;
      if (oldestKey !== undefined) {
        cachedCustomHtml.delete(oldestKey);
      }
    }
    cachedCustomHtml.set(cacheKey, { bundleJs, html });
  }

  return html;
}
