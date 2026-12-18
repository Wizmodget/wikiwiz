/**
 * Source Purity & Contract Guard Tests (`D013`, `WOS-88`).
 *
 * `@wikiwiz/ui` is the shared renderer for DSH Web/Electron, Code-OSS Webviews, and MCP Apps
 * frames, so two invariants are load-bearing and must fail the build rather than surface as a
 * blank panel:
 *
 * 1. **Browser purity** — zero `node:*` imports, zero `require()`, zero `@deepseek-ai/*` strings
 *    anywhere under `src/`.
 * 2. **No backticks inside CSS template literals** — a single Markdown-style quote inside a
 *    `*_CSS` literal silently closes the string and produces `TS1005`/`TS1443` errors far from the
 *    real site (`landmine-css-template-literal-backticks`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS,
  DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT,
  WIKIWIZ_COMPACT_VIEWPORT_MAX_PX,
  WIKIWIZ_SIDEBAR_MIN_VIEWPORT_PX,
  isCompactWikiWebViewport,
} from "../src/contracts.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(testDir, "../../..");
const srcRoot = path.join(packageRoot, "src");

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listSourceFiles(full, out);
    } else if (entry.isFile() && /\.tsx?$/u.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const sourceFiles = listSourceFiles(srcRoot).sort();

test("the package source tree is discoverable and non-trivial", () => {
  assert.ok(sourceFiles.length >= 60, `expected >= 60 source files, found ${sourceFiles.length}`);
});

test("zero node:* imports and zero require() calls under src/", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles) {
    const text = fs.readFileSync(file, "utf8");
    const relative = path.relative(packageRoot, file);
    if (/(?:from|import|require\s*\()\s*["']node:/u.test(text)) {
      offenders.push(`${relative}: node: specifier`);
    }
    if (/\brequire\s*\(/u.test(text)) {
      offenders.push(`${relative}: require() call`);
    }
  }
  assert.deepEqual(offenders, [], `browser-purity violations:\n${offenders.join("\n")}`);
});

test("zero harness-owned package specifiers under src/", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles) {
    const text = fs.readFileSync(file, "utf8");
    if (text.includes("@deepseek-ai/")) {
      offenders.push(path.relative(packageRoot, file));
    }
  }
  assert.deepEqual(offenders, [], `harness coupling found in:\n${offenders.join("\n")}`);
});

test("no backtick characters inside any *_CSS template literal", () => {
  // Only stylesheet constants are in scope (`CATCHUP_VIEW_CSS`, `WIKIWIZ_DESIGN_SYSTEM_CSS`, ...).
  // Other template literals in the package legitimately contain backticks (Markdown fences, regex
  // sources), which is why the scan is anchored on the identifier suffix rather than every `= \``.
  const CSS_CONST_RE = /export const ([A-Z][A-Z0-9]*_CSS)\s*=\s*`/gu;
  const offenders: string[] = [];
  for (const file of sourceFiles) {
    const text = fs.readFileSync(file, "utf8");
    const relative = path.relative(packageRoot, file);
    CSS_CONST_RE.lastIndex = 0;
    let match: RegExpExecArray | null = CSS_CONST_RE.exec(text);
    while (match) {
      const literalStart = CSS_CONST_RE.lastIndex;
      const name = match[1];
      let index = literalStart;
      let terminated = false;
      while (index < text.length) {
        const char = text[index];
        if (char === "\\") {
          index += 2;
          continue;
        }
        if (char === "`") {
          terminated = true;
          break;
        }
        index += 1;
      }
      assert.ok(terminated, `${relative}: unterminated CSS literal for ${name}`);
      const afterLiteral = text.slice(index + 1, index + 32);
      if (!/^\s*(?:\.trim\(\))?\s*;/u.test(afterLiteral)) {
        const line = text.slice(0, index).split("\n").length;
        offenders.push(
          `${relative}:${line}: ${name} closed early — likely a stray backtick inside the CSS`,
        );
      }
      CSS_CONST_RE.lastIndex = index + 1;
      match = CSS_CONST_RE.exec(text);
    }
  }
  assert.deepEqual(offenders, [], `CSS template literal hazards:\n${offenders.join("\n")}`);
});

test("compact viewport contract locks 720px ceiling and 320px sidebar floor", () => {
  assert.equal(WIKIWIZ_COMPACT_VIEWPORT_MAX_PX, 720);
  assert.equal(WIKIWIZ_SIDEBAR_MIN_VIEWPORT_PX, 320);
  for (const width of [320, 360, 380, 719, 720]) {
    assert.equal(isCompactWikiWebViewport(width), true, `${width}px must be compact`);
  }
  for (const width of [721, 900, 1440]) {
    assert.equal(isCompactWikiWebViewport(width), false, `${width}px must be full viewport`);
  }
  assert.equal(isCompactWikiWebViewport(undefined), false);
  assert.equal(isCompactWikiWebViewport(Number.NaN), false);
});

test("RPC transport defaults stay document-relative and time-bounded", () => {
  assert.equal(DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT, "api/wikiwiz/rpc");
  assert.equal(DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT.startsWith("/"), false);
  assert.equal(DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS, 30_000);
});
