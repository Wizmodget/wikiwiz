/**
 * Strict-CSP Webview Document & Theme Token Bridge Tests (`D013`, `WOS-91`).
 *
 * The Webview sandbox is a security boundary, not a rendering detail: these tests assert the locked
 * CSP directive byte-for-byte, a fresh cryptographic nonce per render, complete `--vscode-*` ->
 * WikiWiz token coverage (derived from the UI's own sources, so the audit cannot go stale), and a
 * document with exactly one external reference — the extension's own bundled script.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  WIKIWIZ_WEBVIEW_BOOT_ID,
  WIKIWIZ_WEBVIEW_ROOT_ID,
  buildWebviewCspDirective,
  resolveWebviewThemeKind,
} from "../src/contracts.js";
import {
  WIKIWIZ_WEBVIEW_THEME_TOKENS,
  buildThemeTokenCss,
  createWebviewNonce,
  renderWebviewHtml,
} from "../src/webview-html.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");
const packagesRoot = path.resolve(pkgRoot, "..");

const CSP_SOURCE = "vscode-webview://0b8c8f0d-1a2b-4c3d-9e8f-abc123456789";

function readUiSources(): string[] {
  const root = path.join(packagesRoot, "ui", "src");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        files.push(absolute);
      }
    }
  };
  walk(root);
  return files;
}

test("nonce is cryptographic, base64url, and fresh for every render", () => {
  const nonce = createWebviewNonce();
  assert.match(nonce, /^[A-Za-z0-9_-]{16,128}$/u);
  assert.equal(nonce.length, 32);

  const second = createWebviewNonce();
  assert.notEqual(nonce, second);

  const deterministicRandom = (size: number): Uint8Array => new Uint8Array(size).fill(7);
  const pinned = createWebviewNonce(deterministicRandom);
  assert.equal(pinned, createWebviewNonce(deterministicRandom));
  assert.match(pinned, /^[A-Za-z0-9_-]{16,128}$/u);
  assert.equal(
    buildWebviewCspDirective({ cspSource: CSP_SOURCE, nonce: pinned }),
    `default-src 'none'; img-src ${CSP_SOURCE} data:; style-src 'unsafe-inline'; script-src 'nonce-${pinned}';`,
  );
});

test("CSP directive is the locked strict policy and rejects weak inputs", () => {
  const nonce = "nonce_abcdef1234567890";
  assert.equal(
    buildWebviewCspDirective({ cspSource: CSP_SOURCE, nonce }),
    `default-src 'none'; img-src ${CSP_SOURCE} data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';`,
  );
  assert.throws(() => buildWebviewCspDirective({ cspSource: "", nonce }));
  assert.throws(() => buildWebviewCspDirective({ cspSource: CSP_SOURCE, nonce: "short" }));
  assert.throws(() =>
    buildWebviewCspDirective({ cspSource: CSP_SOURCE, nonce: "has spaces in it 123456" }),
  );
});

test("theme kinds map from the normalized color scheme", () => {
  assert.equal(resolveWebviewThemeKind("dark"), "vscode-dark");
  assert.equal(resolveWebviewThemeKind("light"), "vscode-light");
  assert.equal(resolveWebviewThemeKind("high-contrast"), "vscode-high-contrast");
});

test("every --dsw-alias-* token the shared UI consumes is bridged from --vscode-*", () => {
  const used = new Set<string>();
  for (const file of readUiSources()) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(/--dsw-alias-[a-z0-9]+(?:-[a-z0-9]+)*/gu)) {
      used.add(match[0]);
    }
  }
  assert.ok(used.size >= 25, `expected the UI to consume many alias tokens, found ${used.size}`);

  const css = buildThemeTokenCss("dark");
  const missing = [...used].filter((token) => !css.includes(`${token}:`)).sort();
  assert.deepEqual(missing, [], `unbridged UI tokens: ${missing.join(", ")}`);

  for (const token of WIKIWIZ_WEBVIEW_THEME_TOKENS) {
    assert.match(
      token.value,
      /var\(--vscode-|var\(--dsh-|color-mix\(|0 1px|0 8px/u,
      `token ${token.name} must resolve through Code-OSS variables`,
    );
  }
});

test("theme bridge exposes explicit --ww-* surface, text, border and accent tokens", () => {
  const css = buildThemeTokenCss("dark");
  for (const token of [
    "--ww-surface:",
    "--ww-surface-raised:",
    "--ww-surface-sunken:",
    "--ww-text:",
    "--ww-text-muted:",
    "--ww-text-subtle:",
    "--ww-border:",
    "--ww-border-strong:",
    "--ww-accent:",
    "--ww-accent-subtle:",
    "--ww-accent-border:",
    "--ww-focus-ring:",
  ]) {
    assert.ok(css.includes(token), `missing ${token}`);
  }

  // The High Contrast block must ship in every render so a live theme-sync is a one-attribute repaint
  // instead of a document reload that would discard the reader's scroll position.
  for (const scheme of ["dark", "light", "high-contrast"] as const) {
    const schemeCss = buildThemeTokenCss(scheme);
    assert.ok(schemeCss.includes('[data-ww-color-scheme="high-contrast"]'));
    assert.ok(schemeCss.includes("--vscode-contrastBorder"));
    assert.ok(schemeCss.includes(`color-scheme: ${scheme === "light" ? "light" : "dark"}`));
  }

  // No backticks inside the CSS template literals (landmine-css-template-literal-backticks).
  assert.equal(css.includes("`"), false);
});

test("rendered document carries the locked CSP, one nonce script, and zero network surface", () => {
  const nonce = createWebviewNonce();
  const html = renderWebviewHtml({
    cspSource: CSP_SOURCE,
    nonce,
    scriptUri: "vscode-resource://mock-webview/dist/webview.js",
    colorScheme: "dark",
    surface: "editor-panel",
    locale: "en-CA",
    title: "WikiWiz Workspace",
  });

  assert.ok(html.startsWith("<!DOCTYPE html>"));
  const csp = buildWebviewCspDirective({ cspSource: CSP_SOURCE, nonce });
  assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${csp}" />`));
  assert.ok(html.includes(`<script nonce="${nonce}" src="vscode-resource://mock-webview/dist/webview.js"></script>`));
  assert.ok(html.includes(`id="${WIKIWIZ_WEBVIEW_ROOT_ID}"`));
  assert.ok(html.includes(`id="${WIKIWIZ_WEBVIEW_BOOT_ID}"`));
  assert.ok(html.includes('data-ww-surface="editor-panel"'));
  assert.ok(html.includes('data-ww-color-scheme="dark"'));
  assert.ok(html.includes('data-vscode-theme-kind="vscode-dark"'));
  assert.ok(html.includes('lang="en-CA"'));

  // Exactly one script element, and it is external (no inline code to nonce-bypass).
  const scriptTags = html.match(/<script\b[^>]*>/gu) ?? [];
  assert.equal(scriptTags.length, 1);
  assert.ok(scriptTags[0]?.includes(" src="));

  // No inline event handlers, no eval, no data:text/html, no second stylesheet or image fetch.
  assert.equal(/\son[a-z]+\s*=/iu.test(html), false);
  assert.equal(html.includes("eval("), false);
  assert.equal(html.includes("data:text/html"), false);
  assert.equal(/<link\b/iu.test(html), false);
  assert.equal(/<img\b/iu.test(html), false);
  assert.equal(/https?:\/\//u.test(html), false);
  assert.equal(/<(?:iframe|object|embed|base)\b/iu.test(html), false);

  const second = renderWebviewHtml({
    cspSource: CSP_SOURCE,
    nonce: createWebviewNonce(),
    scriptUri: "vscode-resource://mock-webview/dist/webview.js",
    colorScheme: "light",
    surface: "sidebar",
  });
  assert.notEqual(html, second);
  assert.ok(second.includes('data-vscode-theme-kind="vscode-light"'));
  assert.ok(second.includes('data-ww-surface="sidebar"'));
});

test("document attributes are escaped, never interpolated raw", () => {
  const html = renderWebviewHtml({
    cspSource: CSP_SOURCE,
    nonce: createWebviewNonce(),
    scriptUri: 'vscode-resource://mock/"onerror="alert(1)',
    colorScheme: "high-contrast",
    surface: "sidebar",
    title: '<script>alert("x")</script>',
    locale: 'en"><script>alert(1)</script>',
  });
  assert.equal(html.includes('"onerror="alert(1)'), false);
  assert.ok(html.includes("&quot;onerror=&quot;alert(1)"));
  assert.ok(html.includes("&lt;script&gt;alert"));
  assert.equal(html.includes('<script>alert("x")</script>'), false);
  assert.ok(html.includes('data-vscode-theme-kind="vscode-high-contrast"'));
  assert.ok(html.includes('[data-ww-color-scheme="light"]'));
  assert.ok(html.includes('[data-ww-color-scheme="dark"]'));
});
