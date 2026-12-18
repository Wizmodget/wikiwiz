/**
 * Atlas Source Purity & Sprint 2 Arc Visual Restraint Guard (`WOS-6` AC5, `WOS-27` AC6).
 *
 * Statically asserts browser-bundle and Arc craft guardrails on every file under
 * `src/client/views/atlas/**`:
 * - no `@deepseek-ai/dsh-client-ui-*` / `@deepseek-ai/dsh-client-ui-primitives` value imports
 * - no `node:*` imports and no `require()` calls
 * - no hardcoded hex/rgb/hsl color literals (only `--dsw-alias-*` / `--dsh-*` tokens)
 * - relative ESM imports end in `.js` (`moduleResolution: NodeNext`)
 * - strict `400` and `500` font weights ONLY (zero `600`/`650`/`700`/`bold`)
 * - zero `text-transform: uppercase` and zero em dashes (`—`) in UI chrome copy
 * - concentric corner radii (`20px` / `14px` / `10px` / `6px`) and `190px`–`210px` TOC spine width
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ATLAS_VIEW_CSS } from "@wikiwiz/ui/views/atlas/styles.js";
import { ATLAS_TEXT } from "@wikiwiz/ui/views/atlas/text.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled suite lives at `dist/__tests__/test/client/atlas/`; five levels up is the plugin root.
const PLUGIN_ROOT = path.resolve(__dirname, "../../../../..");
const ATLAS_SOURCE_DIR = path.resolve(PLUGIN_ROOT, "../ui/src/views/atlas");

const FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: "DSH UI primitive imports",
    pattern: /@deepseek-ai\/dsh-client-ui-/,
  },
  {
    label: "node: builtin imports",
    pattern: /from\s+["']node:[^"']+["']/,
  },
  {
    label: "require() calls",
    pattern: /\brequire\s*\(/,
  },
  {
    label: "hardcoded hex colors",
    pattern: /#[0-9a-fA-F]{3,8}\b/,
  },
  {
    label: "hardcoded rgb/hsl colors",
    pattern: /\b(?:rgba?|hsla?)\s*\(/,
  },
  {
    label: "uppercase eyebrow kickers (text-transform: uppercase)",
    pattern: /text-transform\s*:\s*uppercase/i,
  },
];

function atlasSourceFiles(): readonly string[] {
  return fs
    .readdirSync(ATLAS_SOURCE_DIR)
    .filter((entry) => entry.endsWith(".ts") || entry.endsWith(".tsx"))
    .sort();
}

describe("Atlas source purity & Sprint 2 Arc visual restraint", () => {
  it("has the expected Atlas source files on disk", () => {
    const files = atlasSourceFiles();
    assert.ok(files.includes("index.tsx"), "AtlasView entrypoint must exist");
    assert.ok(files.includes("reader.tsx"), "AtlasReaderPane must exist");
    assert.ok(files.length >= 6);
  });

  it("never imports DSH UI primitives, node:* builtins, require(), uppercase kickers, or hardcoded colors", () => {
    for (const fileName of atlasSourceFiles()) {
      const source = fs.readFileSync(path.join(ATLAS_SOURCE_DIR, fileName), "utf8");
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
    for (const fileName of atlasSourceFiles()) {
      const source = fs.readFileSync(path.join(ATLAS_SOURCE_DIR, fileName), "utf8");
      for (const match of source.matchAll(relativeImportPattern)) {
        const specifier = match[1] ?? "";
        assert.ok(
          specifier.endsWith(".js"),
          `${fileName}: relative import "${specifier}" must end in .js`,
        );
      }
    }
  });

  it("keeps inline style colors on --dsw-alias-* / --dsh-* custom properties only", () => {
    for (const fileName of atlasSourceFiles()) {
      const source = fs.readFileSync(path.join(ATLAS_SOURCE_DIR, fileName), "utf8");
      const colorValues = [...source.matchAll(/(?:color|background|borderColor)\s*:\s*"([^"]+)"/g)].map(
        (match) => match[1] ?? "",
      );
      for (const value of colorValues) {
        const isVar = value.startsWith("var(--dsw-") || value.startsWith("var(--dsh-");
        assert.ok(
          isVar || !/^(?:#|rgb|hsl)/i.test(value),
          `${fileName}: style color "${value}" must reference a DSH CSS custom property`,
        );
      }
    }
  });

  it("enforces 400 and 500 font weights ONLY across ATLAS_VIEW_CSS and inline styles", () => {
    const cssWeights = [...ATLAS_VIEW_CSS.matchAll(/font-weight:\s*([^;]+);/g)].map((m) =>
      m[1]!.trim(),
    );
    assert.ok(cssWeights.length >= 12);
    for (const weight of cssWeights) {
      assert.ok(
        weight === "400" ||
          weight === "500" ||
          weight === "var(--ww-weight-regular, 400)" ||
          weight === "var(--ww-weight-medium, 500)",
        `Disallowed CSS font-weight "${weight}": Sprint 2 permits only 400 and 500`,
      );
    }

    for (const fileName of atlasSourceFiles()) {
      const source = fs.readFileSync(path.join(ATLAS_SOURCE_DIR, fileName), "utf8");
      assert.equal(
        /fontWeight\s*:\s*(?:6\d\d|7\d\d|8\d\d|9\d\d|["']bold["'])/u.test(source),
        false,
        `${fileName} must not set inline fontWeight > 500`,
      );
    }
  });

  it("enforces concentric corner radii (20px / 14px / 10px / 6px), slim 190px–210px TOC spine, sentence case, and zero em dashes", () => {
    assert.match(ATLAS_VIEW_CSS, /--ww-radius-surface:\s*20px/);
    assert.match(ATLAS_VIEW_CSS, /--ww-radius-panel:\s*14px/);
    assert.match(ATLAS_VIEW_CSS, /--ww-radius-control:\s*10px/);
    assert.match(ATLAS_VIEW_CSS, /--ww-radius-chip:\s*6px/);
    assert.match(ATLAS_VIEW_CSS, /\.ww-atlas-toc-spine[\s\S]*?min-width:\s*190px[\s\S]*?max-width:\s*210px/);
    assert.match(ATLAS_VIEW_CSS, /body\[data-ds-dark-theme\]\s+\.ww-atlas-selection-pill/);

    for (const [key, copy] of Object.entries(ATLAS_TEXT)) {
      assert.equal(
        copy.includes("—"),
        false,
        `ATLAS_TEXT.${key} must not contain em dashes ("${copy}")`,
      );
    }

    assert.equal(ATLAS_TEXT.modeFullArticle, "Full article");
    assert.equal(ATLAS_TEXT.modeKeyPoints, "Key points");
    assert.equal(ATLAS_TEXT.tocHeading, "On this page");
    assert.equal(ATLAS_TEXT.selectionRewriteSimpler, "✦ Rewrite simpler");
    assert.equal(ATLAS_TEXT.selectionEditInPlace, "Edit in place");
    assert.equal(ATLAS_TEXT.selectionCopyQuote, "Copy quote");
  });
});
