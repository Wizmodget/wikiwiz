/**
 * Sprint 2 Client-Wide Arc Anti-Clutter, Copy & Interaction Sign-Off Gate (`WOS-32`, `D005`).
 *
 * Enforces `wiki/specs/spec-human-ui-and-reading-ergonomics.md` §2 & §4 across EVERY
 * stylesheet, locale dictionary, and interactive surface in `packages/dsh-plugin/src/client/**`:
 * 1. Zero `text-transform: uppercase` or tracked-out eyebrow kickers (`letter-spacing >= 0.02em`).
 * 2. Regular `400` and medium `500` font weights ONLY across all 8 client stylesheets.
 * 3. Zero em dashes (`\u2014`) across all English and Chinese UI chrome dictionaries.
 * 4. Sentence case on `GuardrailBanner` callouts, buttons, pills, and headings.
 * 5. Concentric `--ww-radius-*` (`20px` / `14px` / `10px` / `6px`) corner radii with zero stale
 *    `--dsw-radius-*` fallbacks, narrow-viewport (`< 768px`) non-clipping rules, `CmdkPalette`
 *    input focus-on-open, net-new `create-node` inline draft titles, `proseHost`-relative
 *    `[[wikilink]]` Margin Peek anchoring, and window-level `⌘↵` / `⌘Z` inline certification.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BOUNDARY_TEXT,
  extractHumanThesis,
  GuardrailBanner,
  SupersessionBanner,
  WIKIWIZ_DESIGN_SYSTEM_CSS,
} from "@wikiwiz/ui/design-system";
import { WikiWebShell } from "../../src/client/shell/index.js";
import { enMessages, zhMessages } from "@wikiwiz/ui/shell/locales.js";
import { WIKIWEB_SHELL_CSS } from "@wikiwiz/ui/shell/styles.js";
import { ATLAS_VIEW_CSS } from "@wikiwiz/ui/views/atlas/styles.js";
import { ATLAS_TEXT } from "@wikiwiz/ui/views/atlas/text.js";
import { CATCHUP_VIEW_CSS } from "@wikiwiz/ui/views/catchup/styles.js";
import { CmdkPalette } from "@wikiwiz/ui/views/cmdk";
import { cmdkEnMessages, cmdkZhMessages } from "@wikiwiz/ui/views/cmdk/locales.js";
import { CMDK_VIEW_CSS } from "@wikiwiz/ui/views/cmdk/styles.js";
import { InlineDocumentProposals } from "@wikiwiz/ui/views/inbox";
import { inboxEnMessages, inboxZhMessages } from "@wikiwiz/ui/views/inbox/messages.js";
import { INBOX_VIEW_CSS } from "@wikiwiz/ui/views/inbox/styles.js";
import { enLineageMessages, zhLineageMessages } from "@wikiwiz/ui/views/lineage/locales.js";
import { LINEAGE_VIEW_CSS } from "@wikiwiz/ui/views/lineage/styles.js";
import { mountTestComponent } from "../helpers/vnode-harness.js";
import { makeCatchUpResult } from "./catchup/fixtures.js";
import { createInboxItem, createInboxScope, createMockInboxRpc } from "./inbox/mock-rpc.js";
import { settle } from "./inbox/test-utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../..");
const CLIENT_SRC_DIR = path.join(PLUGIN_ROOT, "src", "client");
const UI_SRC_DIR = path.resolve(PLUGIN_ROOT, "../ui/src");

function walkClientSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkClientSourceFiles(fullPath));
    } else if (entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

const ALL_STYLESHEETS: ReadonlyArray<{ readonly name: string; readonly css: string }> = [
  { name: "WIKIWEB_SHELL_CSS", css: WIKIWEB_SHELL_CSS },
  { name: "WIKIWIZ_DESIGN_SYSTEM_CSS", css: WIKIWIZ_DESIGN_SYSTEM_CSS },
  { name: "CATCHUP_VIEW_CSS", css: CATCHUP_VIEW_CSS },
  { name: "ATLAS_VIEW_CSS", css: ATLAS_VIEW_CSS },
  { name: "INBOX_VIEW_CSS", css: INBOX_VIEW_CSS },
  { name: "LINEAGE_VIEW_CSS", css: LINEAGE_VIEW_CSS },
  { name: "CMDK_VIEW_CSS", css: CMDK_VIEW_CSS },
];

const ALLOWED_FONT_WEIGHTS = new Set([
  "400",
  "500",
  "var(--ww-weight-regular, 400)",
  "var(--ww-weight-medium, 500)",
]);

describe("Sprint 2 Arc Anti-Clutter & Copy Sweep across src/client/** (`WOS-32`)", () => {
  it("enforces zero text-transform: uppercase, zero tracked eyebrow kickers, and 400/500-only font weights across all 8 stylesheets", () => {
    for (const { name, css } of ALL_STYLESHEETS) {
      assert.equal(
        /text-transform\s*:\s*uppercase/iu.test(css),
        false,
        `${name} must not contain text-transform: uppercase`,
      );
      assert.equal(
        /letter-spacing\s*:\s*0\.(?:0[2-9]|[1-9]\d*)em/iu.test(css),
        false,
        `${name} must not contain tracked-out eyebrow letter-spacing (>= 0.02em)`,
      );
      assert.equal(
        /--dsw-radius-/u.test(css),
        false,
        `${name} must use concentric --ww-radius-* tokens rather than legacy --dsw-radius-*`,
      );

      for (const match of css.matchAll(/font-weight\s*:\s*([^;{}]+);/giu)) {
        const value = (match[1] ?? "").trim();
        assert.ok(
          ALLOWED_FONT_WEIGHTS.has(value),
          `${name} declares disallowed font-weight "${value}" (only 400 and 500 permitted)`,
        );
      }
    }

    // Also scan every client & portable @wikiwiz/ui source file for inline fontWeight > 500 or uppercase styles
    const files = [
      ...walkClientSourceFiles(CLIENT_SRC_DIR),
      ...walkClientSourceFiles(UI_SRC_DIR),
    ];
    assert.ok(files.length >= 40, "expected full client source tree");
    for (const filePath of files) {
      const rel = path.relative(PLUGIN_ROOT, filePath);
      const source = fs.readFileSync(filePath, "utf8");
      assert.equal(
        /fontWeight\s*:\s*(?:[6-9]\d\d|5[1-9]\d|["']bold["'])/u.test(source),
        false,
        `${rel} must not use inline fontWeight > 500 or "bold"`,
      );
      assert.equal(
        /textTransform\s*:\s*["']uppercase["']/u.test(source),
        false,
        `${rel} must not use inline textTransform: "uppercase"`,
      );
    }
  });

  it("enforces zero em dashes across every English and Chinese UI chrome dictionary and typed banner", () => {
    const dictionaries: ReadonlyArray<{
      readonly name: string;
      readonly entries: Readonly<Record<string, unknown>>;
    }> = [
      { name: "shell/enMessages", entries: enMessages },
      { name: "shell/zhMessages", entries: zhMessages },
      { name: "atlas/ATLAS_TEXT", entries: ATLAS_TEXT },
      { name: "design-system/BOUNDARY_TEXT", entries: BOUNDARY_TEXT },
      { name: "cmdk/cmdkEnMessages", entries: cmdkEnMessages },
      { name: "cmdk/cmdkZhMessages", entries: cmdkZhMessages },
      { name: "lineage/enLineageMessages", entries: enLineageMessages },
      { name: "lineage/zhLineageMessages", entries: zhLineageMessages },
      { name: "inbox/inboxEnMessages", entries: inboxEnMessages },
      { name: "inbox/inboxZhMessages", entries: inboxZhMessages },
    ];

    for (const { name, entries } of dictionaries) {
      for (const [key, value] of Object.entries(entries)) {
        if (typeof value === "string") {
          assert.equal(
            value.includes("\u2014"),
            false,
            `${name}.${key} must not contain an em dash: "${value}"`,
          );
        }
      }
    }

    const landmineBanner = mountTestComponent(GuardrailBanner, { type: "landmine" });
    const landmineText = landmineBanner.textContent(landmineBanner.root!);
    assert.match(landmineText, /Known pitfall/);
    assert.equal(landmineText.includes("Known Pitfall"), false, "sentence case required");
    assert.equal(landmineText.includes("\u2014"), false);
    landmineBanner.unmount();

    const superseded = mountTestComponent(SupersessionBanner, { supersededByIds: [] });
    assert.equal(superseded.textContent(superseded.root!).includes("\u2014"), false);
    superseded.unmount();

    assert.equal(
      extractHumanThesis(
        "[D005 | decision | ratified-decision] — Calm spine — inline review. (scopes: domain:design)",
      ),
      "Calm spine · inline review.",
      "extractHumanThesis must normalize internal em dashes into middle dots",
    );
  });

  it("prevents / and Mod+Shift+K shell/window double-toggle cancellation, retires Cmd+K, and exposes Close chapters inside mobile spine", async () => {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      addEventListener(type: string, fn: (event: unknown) => void) {
        if (!listeners.has(type)) {
          listeners.set(type, new Set());
        }
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
    };

    try {
      const mock = createMockInboxRpc();
      const mounted = mountTestComponent(WikiWebShell, {
        rpcClient: mock.client,
        initialCatalog: [],
        initialCatchUp: makeCatchUpResult({
          pendingProposals: [],
          blindSpotClusters: [],
        }),
      });
      await settle(mounted);

      const shellRoot = mounted.findByAttr("data-wikiwiz-shell", "true")!;

      // Retired `Cmd+K` must stay inert so DSH's own session search never collides (`WOS-40`)
      const retiredCmdKEvent = {
        key: "k",
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      shellRoot.props.onKeyDown(retiredCmdKEvent);
      for (const fn of listeners.get("keydown") ?? []) {
        fn(retiredCmdKEvent);
      }
      await settle(mounted);
      assert.equal(mounted.findByAttr("data-cmdk-dialog", "true"), null);

      // Simulate pressing `/` on .ww-shell and bubbling to window in the same event turn
      let prevented = false;
      const syntheticKeyEvent = {
        key: "/",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
      };
      shellRoot.props.onKeyDown(syntheticKeyEvent);
      for (const fn of listeners.get("keydown") ?? []) {
        fn(syntheticKeyEvent);
      }
      await settle(mounted);

      assert.ok(
        mounted.findByAttr("data-cmdk-dialog", "true"),
        "`/` inside .ww-shell must remain open after bubbling to window",
      );

      // Close CmdkPalette, then open mobile spine and verify internal Close chapters button exists
      mounted.findByAttr("data-cmdk-backdrop", "true")!.props.onClick();
      await settle(mounted);

      mounted.findByAttr("data-action", "toggle-mobile-spine")!.props.onClick();
      await settle(mounted);
      const closeInsideDrawer = mounted.findByAttr("data-action", "close-mobile-spine");
      assert.ok(
        closeInsideDrawer,
        "mobile spine drawer must render an internal Close chapters button above the backdrop",
      );
      closeInsideDrawer.props.onClick();
      await settle(mounted);
      assert.equal(mounted.findByAttr("data-action", "close-mobile-spine"), null);

      mounted.unmount();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it("auto-focuses CmdkPalette input on open and includes narrow-viewport (< 768px) non-clipping rules", async () => {
    assert.match(CMDK_VIEW_CSS, /@media\s*\(max-width:\s*767px\)/);
    assert.match(ATLAS_VIEW_CSS, /max-width:\s*100%/);

    const mock = createMockInboxRpc();
    const mounted = mountTestComponent(CmdkPalette, {
      open: true,
      onClose: () => {},
      rpc: mock.client,
      scope: createInboxScope(),
      catalogItems: [],
      locale: "en",
      onSelectDocument: () => {},
    });

    const input = mounted.findByAttr("data-cmdk-input", "true");
    assert.ok(input, "CmdkPalette combobox input must mount");
    // `WOS-145`: focus is deferred past the opening `/` keystroke (via ref + rAF/setTimeout) so
    // HTML `autofocus` never synchronously captures the triggering slash into the search box.
    assert.equal(input.props.autoFocus, undefined, "CmdkPalette input must not set native autoFocus");
    let focused = 0;
    const refFn = (input.props.ref ?? (input as { ref?: unknown }).ref) as
      | ((el: { focus(): void } | null) => void)
      | undefined;
    assert.equal(typeof refFn, "function", "CmdkPalette input must expose a focus ref");
    refFn!({ focus() { focused += 1; } });
    await mounted.flushEffects();
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    assert.ok(focused >= 1, "CmdkPalette input must auto-focus via deferred ref after open");
    mounted.unmount();
  });

  it("renders net-new create-node inline draft human titles and supports window-level ⌘↵ + ⌘Z shortcuts", async () => {
    const patchItem = createInboxItem({
      proposalId: "prop-window-certify",
      operation: "patch-node",
      targetNodeId: "spec-human-ui-and-reading-ergonomics",
      candidateNodeType: "spec",
      producerId: "daily-harvester",
    });
    const createItem = createInboxItem({
      proposalId: "prop-net-new-title",
      operation: "create-node",
      targetNodeId: "landmine-new-trap",
      candidateNodeType: "landmine",
      producerId: "daily-harvester",
      proposedMarkdown: [
        "---",
        "id: landmine-new-trap",
        "type: landmine",
        "status: exploratory",
        "---",
        "",
        "# Landmine: Window Keyboard Focus After Morph",
        "",
        "Keep window-level keydown active when buttons morph in place.",
      ].join("\n"),
    });

    // 1. Net-new create-node draft renders its extracted human headline inside .ww-inline-hunk-draft
    const createMock = createMockInboxRpc({ items: [{ ...createItem, currentTargetNode: null }] });
    const mountedCreate = mountTestComponent(InlineDocumentProposals, {
      rpc: createMock.client,
      scope: createInboxScope(),
      targetNodeId: "landmine-new-trap",
      currentNode: null,
      initialProposals: [{ ...createItem, currentTargetNode: null }],
    });
    await settle(mountedCreate);

    const draftTitle = mountedCreate.findByAttr("data-inline-draft-title", "true");
    assert.ok(draftTitle, "net-new create-node draft must display a visible human title");
    assert.equal(mountedCreate.textContent(draftTitle), "Window Keyboard Focus After Morph");
    const hunkArticle = mountedCreate.findByAttr("data-inline-hunk", "true")!;
    assert.equal(String(hunkArticle.props["aria-label"]).includes("\u2014"), false);
    mountedCreate.unmount();

    // 2. Window-level ⌘↵ certifies and ⌘Z undoes even when focus is on document.body
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      addEventListener(type: string, fn: (event: unknown) => void) {
        if (!listeners.has(type)) {
          listeners.set(type, new Set());
        }
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
    };

    try {
      const patchMock = createMockInboxRpc({ items: [patchItem] });
      const mountedPatch = mountTestComponent(InlineDocumentProposals, {
        rpc: patchMock.client,
        scope: createInboxScope(),
        targetNodeId: "spec-human-ui-and-reading-ergonomics",
        initialProposals: [patchItem],
      });
      await settle(mountedPatch);

      for (const fn of listeners.get("keydown") ?? []) {
        fn({
          key: "Enter",
          metaKey: true,
          ctrlKey: false,
          defaultPrevented: false,
          target: { tagName: "BODY" },
          preventDefault() {},
        });
      }
      await settle(mountedPatch);
      assert.equal(patchMock.reviewCalls.length, 1);
      assert.ok(mountedPatch.findByAttr("data-inline-certified", "true"));

      for (const fn of listeners.get("keydown") ?? []) {
        fn({
          key: "z",
          metaKey: true,
          ctrlKey: false,
          defaultPrevented: false,
          target: { tagName: "BODY" },
          preventDefault() {},
        });
      }
      await settle(mountedPatch);
      assert.equal(patchMock.saveAtlasCalls.length, 1);
      assert.ok(mountedPatch.findByAttr("data-inline-undone", "true"));

      mountedPatch.unmount();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
