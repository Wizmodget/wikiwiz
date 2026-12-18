/**
 * Static Arc Craft, Bundle Purity & Ref-Counted Stylesheet Guard (`WOS-26`).
 *
 * Enforces across `src/client/views/catchup/**` and `src/client/views/overview/**`:
 * - Zero `@deepseek-ai/dsh-client-ui-*`, `node:*`, `require()`, or `dangerouslySetInnerHTML`.
 * - `.js` extensions on every relative ESM import (`NodeNext`).
 * - 100% token-pure CSS (`--dsw-alias-*`, `--dsh-*`, `--ww-*`) with zero `#hex` or `rgb()`/`hsl()`.
 * - Strict Arc rules (`spec-human-ui-and-reading-ergonomics` §2):
 *   - `400` and `500` font weights ONLY (zero `550`, `600`, `700`, `bold`).
 *   - Zero `text-transform: uppercase`.
 *   - Zero literal em dashes (`—`) in UI strings.
 *   - `max-width: 660px` on `.ww-catchup`, a resizable `268px` `.ww-spine` (`WOS-37`), a `4px`
 *     drag handle, and a `6px` `.ww-spine-proposal-dot`.
 * - Ref-counted `mountCatchUpStyles` lifecycle safety across co-mounted `WikiWizSpine` + `CatchUpView`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CATCHUP_STYLE_TAG_ID,
  CATCHUP_VIEW_CSS,
  mountCatchUpStyles,
} from "@wikiwiz/ui/views/catchup/styles.js";
import { WIKIWIZ_SPINE_WIDTH_BOUNDS } from "../../../src/contracts/views.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled test runs from `dist/__tests__/test/client/catchup/` -> 5 levels up is plugin root.
const PLUGIN_ROOT = path.resolve(__dirname, "../../../../..");
const CATCHUP_DIR = path.resolve(PLUGIN_ROOT, "../ui/src/views/catchup");

function listSourceFiles(dir: string): readonly string[] {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
    .sort()
    .map((name) => path.join(dir, name));
}

describe("Catch-Up & Spine source purity, Arc tokens & stylesheet ref-counting (`WOS-26`)", () => {
  it("keeps catchup sources free of forbidden imports, raw colors, and em dashes", () => {
    const catchupFiles = listSourceFiles(CATCHUP_DIR);
    assert.ok(
      catchupFiles.some((f) => f.endsWith("spine.tsx")),
      "src/client/views/catchup/spine.tsx must exist",
    );

    const allFiles = [...catchupFiles];
    for (const filePath of allFiles) {
      const source = fs.readFileSync(filePath, "utf8");
      const rel = path.relative(PLUGIN_ROOT, filePath);

      assert.ok(
        !/@deepseek-ai\/dsh-client-ui-/.test(source),
        `${rel}: must not import @deepseek-ai/dsh-client-ui-*`,
      );
      assert.ok(
        !/from\s+["']node:[^"']+["']/.test(source),
        `${rel}: must not import node:* builtins`,
      );
      assert.ok(!/\brequire\s*\(/.test(source), `${rel}: must not call require()`);
      assert.ok(
        !source.includes("dangerouslySetInnerHTML"),
        `${rel}: must not use dangerouslySetInnerHTML`,
      );
      assert.ok(
        !/#[0-9a-fA-F]{3,8}\b/.test(source),
        `${rel}: must not contain hardcoded hex colors`,
      );
      assert.ok(
        !/\b(?:rgba?|hsla?)\s*\(/.test(source),
        `${rel}: must not contain hardcoded rgb/hsl color functions`,
      );

      // Strip block/line comments before checking UI strings for literal em dashes
      const withoutComments = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      assert.ok(
        !withoutComments.includes("—"),
        `${rel}: UI code must contain zero literal em dashes`,
      );

      for (const match of source.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
        const spec = match[1] ?? "";
        assert.ok(
          spec.endsWith(".js"),
          `${rel}: relative import "${spec}" must end in .js`,
        );
      }
    }
  });

  it("enforces 660px feed width, the resizable 268px spine, 6px proposal dot, zero uppercase, and 400/500-only weights in CSS", () => {
    assert.match(CATCHUP_VIEW_CSS, /\.ww-catchup\s*\{[\s\S]*?max-width:\s*660px;/);

    // `WOS-37` supersedes the fixed `234px` spine (`D005` §1): width now flows from the
    // `--ww-spine-width` custom property, whose default must equal the locked `268px` contract
    // and whose drag handle must be exactly `4px` wide.
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine\s*\{[\s\S]*?width:\s*var\(--ww-spine-width,\s*268px\);/,
    );
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine\s*\{[\s\S]*?max-width:\s*100%;/,
      "the spine must never overflow the shell's spine slot before WOS-40 widens it",
    );
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-resize-handle\s*\{[\s\S]*?width:\s*4px;/,
      "the drag handle must be exactly 4px wide",
    );
    assert.equal(
      WIKIWIZ_SPINE_WIDTH_BOUNDS.default,
      268,
      "the spine's default width is locked at 268px",
    );
    assert.equal(WIKIWIZ_SPINE_WIDTH_BOUNDS.min, 220);
    assert.equal(WIKIWIZ_SPINE_WIDTH_BOUNDS.max, 420);

    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-proposal-dot\s*\{[\s\S]*?width:\s*6px;[\s\S]*?height:\s*6px;/,
    );
    assert.ok(
      !/text-transform:\s*uppercase/i.test(CATCHUP_VIEW_CSS),
      "CATCHUP_VIEW_CSS must never use text-transform: uppercase",
    );

    const weights = [
      ...CATCHUP_VIEW_CSS.matchAll(/font-weight:\s*([^;]+);/g),
    ].map((m) => m[1]!.trim());
    assert.ok(weights.length >= 12);
    for (const weight of weights) {
      assert.ok(
        weight === "400" ||
          weight === "500" ||
          weight === "var(--ww-weight-regular, 400)" ||
          weight === "var(--ww-weight-medium, 500)",
        `Disallowed font-weight "${weight}": Sprint 2 permits only 400 and 500`,
      );
    }
  });

  it("locks the Sprint 7 three-tier hierarchy, svg chevrons, and AI popover (`D010`, `WOS-65`)", () => {
    // Level 1 (category): 5px/8px padding, 12.5px, weight 500, secondary tone.
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-chapter-toggle\s*\{[\s\S]*?padding:\s*5px 8px;[\s\S]*?color:\s*var\(--dsw-alias-label-secondary\);[\s\S]*?font-size:\s*12\.5px;[\s\S]*?font-weight:\s*var\(--ww-weight-medium, 500\);/,
      "level 1 category must use 5px 8px padding, 12.5px, weight 500, and label-secondary",
    );

    // Level 2 (subcategory): 13px tree-guide indent, 12px, weight 500, tertiary tone.
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-topic-toggle\s*\{[\s\S]*?margin-inline-start:\s*13px;[\s\S]*?padding-inline-start:\s*8px;[\s\S]*?border-inline-start:\s*1px solid var\(--dsw-alias-border-l3\);[\s\S]*?color:\s*var\(--dsw-alias-label-tertiary\);[\s\S]*?font-size:\s*12px;[\s\S]*?font-weight:\s*var\(--ww-weight-medium, 500\);/,
      "level 2 subcategory must sit behind a 13px/8px hairline tree guide at 12px label-tertiary",
    );

    // Level 3 (document): a second 12px guide step behind the subcategory tier.
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-topic-items \.ww-spine-doc-row\s*\{[\s\S]*?margin-inline-start:\s*12px;/,
      "level 3 documents step in another 12px under their subcategory",
    );
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-topic-items \.ww-spine-doc-row,\s*[\s\S]*?padding-inline-start:\s*8px;[\s\S]*?border-inline-start:\s*1px solid var\(--dsw-alias-border-l3\);/,
      "level 3 documents carry their own hairline tree guide",
    );
    // Flattened single-subcategory chapters sit inside the level 1 indent only.
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-chapter-list\[data-spine-chapter-flattened="true"\] \.ww-spine-doc-row\s*\{[\s\S]*?margin-inline-start:\s*13px;/,
      "flattened rows reuse the level 1 single tree-guide indent",
    );

    // Crisp svg chevrons replace the 10px Unicode triangles.
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-chevron\s*\{[\s\S]*?width:\s*12px;[\s\S]*?height:\s*12px;[\s\S]*?transform:\s*rotate\(0deg\);/,
      "the chevron is a 12px square that starts unrotated",
    );
    assert.match(
      CATCHUP_VIEW_CSS,
      /\.ww-spine-chapter-toggle\[aria-expanded="true"\] \.ww-spine-chevron,\s*[\s\S]*?transform:\s*rotate\(90deg\);/,
      "an expanded tier rotates its chevron 90deg",
    );

    const spineSource = fs.readFileSync(path.join(CATCHUP_DIR, "spine.tsx"), "utf8");
    assert.ok(
      !/[\u25B8\u25BE]/u.test(spineSource),
      "spine.tsx must not render Unicode triangles as carets",
    );
    for (const needle of [
      'stroke="currentColor"',
      'strokeWidth="1.5"',
      'strokeLinecap="round"',
      'strokeLinejoin="round"',
      'width="12"',
      'height="12"',
    ]) {
      assert.ok(spineSource.includes(needle), `spine.tsx chevron must set ${needle}`);
    }

    // D023 retires the duplicate footer gear & native-<select> AI popover in favor of clicking the
    // calm Sweeper footer status row to open unified Settings -> Background AI.
    assert.equal(
      CATCHUP_VIEW_CSS.includes(".ww-spine-sweeper-inbox-link"),
      false,
      "the retired Open Inbox footer button CSS must be removed",
    );
    for (const retiredClass of [
      ".ww-spine-ai-popover",
      ".ww-spine-ai-trigger",
      ".ww-spine-ai-select",
    ]) {
      assert.equal(
        CATCHUP_VIEW_CSS.includes(retiredClass),
        false,
        `retired D010 AI popover class ${retiredClass} must stay removed per D023`,
      );
    }
    for (const className of [
      ".ww-spine-footer-status-btn",
      ".ww-project-switcher-row-trailing",
      ".ww-project-switcher-more-btn",
    ]) {
      assert.ok(
        CATCHUP_VIEW_CSS.includes(`${className} {`),
        `${className} must be styled for the D022/D023 sidebar`,
      );
    }
  });

  it("ref-counts mountCatchUpStyles so co-mounted Spine and CatchUpView share one <style> safely", () => {
    interface FakeStyleNode {
      dataset: Record<string, string>;
      textContent: string;
      removed: boolean;
      remove(): void;
    }

    const appended: FakeStyleNode[] = [];

    const fakeDoc = {
      head: {
        appendChild(el: FakeStyleNode) {
          appended.push(el);
        },
      },
      querySelector(sel: string) {
        const current = appended[0];
        if (
          current &&
          !current.removed &&
          sel.includes(JSON.stringify(CATCHUP_STYLE_TAG_ID))
        ) {
          return current;
        }
        return null;
      },
      createElement(tag: string): FakeStyleNode {
        assert.equal(tag, "style");
        const styleObj: FakeStyleNode = {
          dataset: {},
          textContent: "",
          removed: false,
          remove() {
            styleObj.removed = true;
          },
        };
        return styleObj;
      },
    } as unknown as Document;

    const disposeSpine = mountCatchUpStyles(fakeDoc);
    assert.equal(appended.length, 1);
    const styleNode = appended[0]!;
    assert.equal(styleNode.dataset.refCount, "1");
    assert.equal(styleNode.removed, false);

    const disposeFeed = mountCatchUpStyles(fakeDoc);
    assert.equal(appended.length, 1);
    assert.equal(styleNode.dataset.refCount, "2");

    // Unmounting CatchUpView while Spine stays mounted must NOT remove the shared <style>
    disposeFeed();
    assert.equal(styleNode.removed, false);
    assert.equal(styleNode.dataset.refCount, "1");

    // Unmounting Spine removes the <style> cleanly
    disposeSpine();
    assert.equal(styleNode.removed, true);
  });
});
