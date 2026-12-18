/**
 * `⌘K` palette source-purity & localization guards (`WOS-30`).
 *
 * Statically asserts the browser-bundle guardrails on every file under
 * `src/client/views/cmdk/**`:
 * - no `@deepseek-ai/dsh-client-ui-*` / `@deepseek-ai/dsh-client-ui-primitives` value imports
 * - no `node:*` imports and no `require()` calls
 * - no hardcoded hex/rgb/hsl color literals (only `--dsw-alias-*` / `--dsh-*` tokens)
 * - relative ESM imports end in `.js` (`moduleResolution: NodeNext`)
 * - sentence-case copy with complete `en` / `zh` key parity
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { cmdkEnMessages, cmdkZhMessages } from "@wikiwiz/ui/views/cmdk/locales.js";
import { CMDK_VIEW_CSS } from "@wikiwiz/ui/views/cmdk/styles.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled suite lives at `dist/__tests__/test/client/cmdk/`; five levels up is the plugin root.
const PLUGIN_ROOT = path.resolve(__dirname, "../../../../..");
const CMDK_SOURCE_DIR = path.resolve(PLUGIN_ROOT, "../ui/src/views/cmdk");

const FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "DSH UI primitive imports", pattern: /@deepseek-ai\/dsh-client-ui-/ },
  { label: "node: builtin imports", pattern: /from\s+["']node:[^"']+["']/ },
  { label: "require() calls", pattern: /\brequire\s*\(/ },
  { label: "hardcoded hex colors", pattern: /#[0-9a-fA-F]{3,8}\b/ },
  { label: "hardcoded rgb/hsl colors", pattern: /\b(?:rgba?|hsla?)\s*\(/ },
];

function cmdkSourceFiles(): readonly string[] {
  return fs
    .readdirSync(CMDK_SOURCE_DIR)
    .filter((entry) => entry.endsWith(".ts") || entry.endsWith(".tsx"))
    .sort();
}

describe("⌘K palette source purity", () => {
  it("has the expected palette source files on disk", () => {
    const files = cmdkSourceFiles();
    assert.ok(files.includes("index.tsx"), "CmdkPalette entrypoint must exist");
    assert.ok(files.includes("styles.ts"), "palette token stylesheet must exist");
    assert.ok(files.includes("locales.ts"), "palette locale dictionary must exist");
  });

  it("never imports DSH UI primitives, node:* builtins or require(), and uses only theme tokens", () => {
    for (const fileName of cmdkSourceFiles()) {
      const source = fs.readFileSync(path.join(CMDK_SOURCE_DIR, fileName), "utf8");
      for (const forbidden of FORBIDDEN_PATTERNS) {
        assert.equal(
          forbidden.pattern.test(source),
          false,
          `${fileName} must not contain ${forbidden.label}`,
        );
      }
    }
  });

  it("uses .js extensions on every relative ESM import", () => {
    const relativeImportPattern = /from\s+["'](\.{1,2}\/[^"']+)["']/g;
    for (const fileName of cmdkSourceFiles()) {
      const source = fs.readFileSync(path.join(CMDK_SOURCE_DIR, fileName), "utf8");
      for (const match of source.matchAll(relativeImportPattern)) {
        const specifier = match[1] ?? "";
        assert.ok(
          specifier.endsWith(".js"),
          `${fileName}: relative import "${specifier}" must end in .js`,
        );
      }
    }
  });

  it("keeps every palette stylesheet color on --dsw-alias-* / --dsh-* custom properties", () => {
    assert.equal(CMDK_VIEW_CSS.includes("#"), false, "no hex literals in the palette stylesheet");
    const COLOR_PROPERTY = /^(?:color|background|background-color|border|border-[a-z]+)$/;
    let checked = 0;
    for (const match of CMDK_VIEW_CSS.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)) {
      const property = match[1] ?? "";
      const value = (match[2] ?? "").trim();
      if (!COLOR_PROPERTY.test(property) || property.endsWith("radius")) {
        continue;
      }
      checked += 1;
      const usesToken = /var\(--ds[wsh]-/.test(value);
      const isNeutral =
        /\btransparent\b/.test(value) || /^(?:none|inherit|0)\b/.test(value);
      const hasRawColor = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/i.test(value);
      assert.equal(hasRawColor, false, `palette "${property}: ${value}" must not use raw colors`);
      assert.ok(
        usesToken || isNeutral,
        `palette declaration "${property}: ${value}" must reference a DSH CSS custom property`,
      );
    }
    assert.ok(checked >= 10, "palette stylesheet declares a real color surface");
  });

  it("mirrors every English copy key in the Chinese dictionary", () => {
    const enKeys = Object.keys(cmdkEnMessages).sort();
    const zhKeys = Object.keys(cmdkZhMessages).sort();
    assert.deepEqual(zhKeys, enKeys, "cmdkZhMessages must mirror cmdkEnMessages exactly");
    for (const key of enKeys) {
      assert.ok((cmdkEnMessages[key] ?? "").length > 0, `${key} has English copy`);
      assert.ok((cmdkZhMessages[key] ?? "").length > 0, `${key} has Chinese copy`);
    }
  });

  it("writes sentence-case copy without shouted words", () => {
    const exceptions = new Set(["UNIMPLEMENTED", "Tab", "Shift+Tab", "Esc", "↵", "↑↓", "DSH", "Agent"]);
    for (const [key, value] of Object.entries(cmdkEnMessages)) {
      const words = value.match(/\b[A-Z]{3,}\b/g) ?? [];
      for (const word of words) {
        assert.ok(
          exceptions.has(word),
          `${key} should not shout "${word}" (sentence case only)`,
        );
      }
    }
  });
});
