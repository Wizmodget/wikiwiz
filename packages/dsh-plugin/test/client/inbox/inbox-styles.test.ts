import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import InboxViewDefault, { InboxView } from "@wikiwiz/ui/views/inbox";
import {
  createInboxTranslate,
  formatInboxTemplate,
  inboxEnMessages,
  inboxZhMessages,
  isChineseLocale,
} from "@wikiwiz/ui/views/inbox/messages.js";
import {
  INBOX_STYLE_TAG_ID,
  INBOX_VIEW_CSS,
  mountInboxStyles,
} from "@wikiwiz/ui/views/inbox/styles.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../../..");
const INBOX_SRC_DIR = path.resolve(PLUGIN_ROOT, "../ui/src/views/inbox");

function readInboxSources(): Array<{ readonly file: string; readonly text: string }> {
  return fs
    .readdirSync(INBOX_SRC_DIR)
    .filter((file) => /\.(?:ts|tsx)$/u.test(file))
    .map((file) => ({
      file,
      text: fs.readFileSync(path.join(INBOX_SRC_DIR, file), "utf8"),
    }));
}

describe("Review Queue bundle guardrails, token purity & localization", () => {
  it("exports the locked named and default InboxView mount contract", () => {
    assert.equal(typeof InboxView, "function");
    assert.equal(typeof InboxViewDefault, "function");
    assert.equal(InboxViewDefault, InboxView);
  });

  it("styles strictly with DSH theme tokens and zero hardcoded colors", () => {
    assert.equal(INBOX_STYLE_TAG_ID, "@wikiwiz/ui/inbox.css");
    assert.ok(INBOX_VIEW_CSS.includes("var(--dsw-alias-"));
    assert.ok(INBOX_VIEW_CSS.includes("var(--dsh-font-family-code"));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/u.test(INBOX_VIEW_CSS), "no hardcoded hex colors");
    assert.ok(!/\brgba?\(/u.test(INBOX_VIEW_CSS), "no rgb()/rgba() colors");
    assert.ok(!/\bhsla?\(/u.test(INBOX_VIEW_CSS), "no hsl()/hsla() colors");
    for (const requiredClass of [
      ".ww-inbox-card",
      ".ww-inbox-why-callout",
      ".ww-inbox-delta-badge",
      ".ww-inbox-preview-canvas",
      ".ww-inbox-inspect-tab",
      ".ww-inbox-diff-row",
      ".ww-inbox-diff-split",
      ".ww-inbox-cert-bar",
      ".ww-inbox-confirm",
      ".ww-inbox-notice",
      ".ww-inbox-error",
      ".ww-inbox-textarea",
    ]) {
      assert.ok(INBOX_VIEW_CSS.includes(requiredClass), `missing ${requiredClass}`);
    }
    assert.match(INBOX_VIEW_CSS, /max-width:\s*660px/);
    assert.match(
      INBOX_VIEW_CSS,
      /\.ww-inline-hunk\s*\{[\s\S]*?border:\s*1px solid var\(--ww-soft-border\)/,
    );
    assert.match(
      INBOX_VIEW_CSS,
      /\.ww-inline-hunk-head\s*\{[\s\S]*?flex-wrap:\s*nowrap/,
    );
    assert.match(
      INBOX_VIEW_CSS,
      /\.ww-inline-hunk-actions\s*\{[\s\S]*?white-space:\s*nowrap/,
    );
    assert.match(
      INBOX_VIEW_CSS,
      /\.ww-inline-hunk-open-canvas\s*\{[\s\S]*?max-width:\s*68ch/,
    );
    assert.match(
      INBOX_VIEW_CSS,
      /\.ww-inline-hunk-line-changed\s*\{[\s\S]*?border-inline-start:\s*1px solid var\(--ww-accent-border\)/,
    );
    assert.equal(
      /border(?:-inline-start)?:\s*2px solid var\(--dsw-alias-(?:button-primary-fill|brand-primary)\)/.test(
        INBOX_VIEW_CSS,
      ),
      false,
      "inline hunk borders must use soft tonal border rather than 2px monochrome primary fill",
    );
  });

  it("styles the 1-pill + 2-part Brief with sentence-case 400/500 weights and theme tokens (`D020`)", () => {
    const start = INBOX_VIEW_CSS.indexOf(".ww-reason-pill {");
    assert.notEqual(start, -1, "brief container rule exists");
    const end = INBOX_VIEW_CSS.indexOf("/* --- Compare", start + 1);
    const briefBlock = INBOX_VIEW_CSS.slice(start, end === -1 ? undefined : end);

    for (const requiredSelector of [
      ".ww-reason-pill",
      ".ww-read-brief-v2",
      ".ww-read-brief-v2-summary",
      ".ww-read-brief-v2-quote",
      ".ww-read-brief-v2-impact",
    ]) {
      assert.ok(briefBlock.includes(requiredSelector), `missing ${requiredSelector}`);
    }
    assert.equal(briefBlock.includes("text-transform"), false, "zero uppercase transforms");
    for (const weight of briefBlock.matchAll(/font-weight:\s*([^;]+);/gu)) {
      assert.ok(
        weight[1] !== undefined && /^(?:400|500)$/u.test(weight[1].trim()),
        `brief weights stay 400/500, saw ${weight[1]}`,
      );
    }
    for (const color of briefBlock.matchAll(/color:\s*([^;]+);/gu)) {
      assert.match(
        color[1] ?? "",
        /^var\(--(?:dsw-alias|ww)-/u,
        `brief colors use theme tokens, saw ${color[1]}`,
      );
    }
  });

  it("never imports DSH UI primitives, Node builtins, or dangerouslySetInnerHTML in any Inbox module", () => {
    const bannedUiImport = /(?:from\s*|require\(\s*)["']@deepseek-ai\/dsh-client-ui/u;
    for (const { file, text } of readInboxSources()) {
      assert.ok(!bannedUiImport.test(text), `${file} must not import @deepseek-ai/dsh-client-ui-*`);
      assert.ok(!/from\s+["'](?:node:|fs|path)/u.test(text), `${file} must stay browser-safe`);
      assert.ok(
        !text.includes("dangerouslySetInnerHTML"),
        `${file} must not use dangerouslySetInnerHTML`,
      );
    }
  });

  it("injects its stylesheet idempotently in a document and cleans up on dispose", () => {
    const created: Array<{
      tag: string;
      dataset: Record<string, string>;
      textContent: string;
      removed: boolean;
      remove(): void;
    }> = [];
    const doc = {
      head: {
        appendChild(element: (typeof created)[number]) {
          created.push(element);
        },
      },
      querySelector() {
        return null;
      },
      createElement(tag: string) {
        const element = {
          tag,
          dataset: {} as Record<string, string>,
          textContent: "",
          removed: false,
          remove() {
            element.removed = true;
          },
        };
        return element;
      },
    };

    const dispose = mountInboxStyles(doc as unknown as Document);
    assert.equal(created.length, 1);
    assert.equal(created[0]!.tag, "style");
    assert.equal(created[0]!.dataset.plugin, "@wikiwiz/ui");
    assert.equal(created[0]!.dataset.pluginCss, INBOX_STYLE_TAG_ID);
    assert.equal(created[0]!.textContent, INBOX_VIEW_CSS);

    dispose();
    assert.equal(created[0]!.removed, true);

    // Re-hit path: an existing tag is updated and removed, never duplicated.
    let existingRemoved = false;
    const existing = {
      textContent: "",
      remove() {
        existingRemoved = true;
      },
    };
    const docWithExisting = {
      head: { appendChild() {} },
      querySelector() {
        return existing;
      },
      createElement() {
        throw new Error("must not create a second style tag");
      },
    };
    const disposeExisting = mountInboxStyles(docWithExisting as unknown as Document);
    assert.equal(existing.textContent, INBOX_VIEW_CSS);
    disposeExisting();
    assert.equal(existingRemoved, true);

    // No document (`node --test` vnode harness) is a safe no-op.
    const noop = mountInboxStyles(undefined);
    assert.equal(typeof noop, "function");
    noop();
  });

  it("keeps en and zh dictionaries complete and falls back deterministically", () => {
    assert.deepEqual(Object.keys(inboxZhMessages).sort(), Object.keys(inboxEnMessages).sort());
    assert.equal(isChineseLocale("zh"), true);
    assert.equal(isChineseLocale("zh-CN"), true);
    assert.equal(isChineseLocale("en-US"), false);

    const english = createInboxTranslate((key) => key, "en");
    assert.equal(english("actionAccept"), "Approve");
    assert.equal(english("actionEditRatify"), "Edit");
    assert.equal(english("actionReject"), "Dismiss");
    assert.equal(
      english("queueLimitedHint", { count: 100 }),
      "Showing the first 100 items. Use Filter to narrow the queue.",
    );

    const chinese = createInboxTranslate(undefined, "zh-Hans");
    assert.equal(chinese("actionAccept"), "批准");

    const shellOverride = createInboxTranslate((key) => `shell:${key}`, "zh");
    assert.equal(shellOverride("actionAccept"), "shell:actionAccept");

    const throwingTranslator = createInboxTranslate(() => {
      throw new Error("locale service unavailable");
    }, "en");
    assert.equal(throwingTranslator("actionReject"), "Dismiss");

    assert.equal(formatInboxTemplate("Hi {name}", { name: "WizOS" }), "Hi WizOS");
    assert.equal(formatInboxTemplate("Keep {unknown}"), "Keep {unknown}");
  });
});
