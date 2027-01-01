/**
 * Layer 1 Multilingual Engine UI Tests:
 * - Combining-mark-safe section anchor & topic slugification (Hindi Devanagari, Arabic, Vietnamese).
 * - Multilingual sentence snapping (`。！？`, Hindi `।`, Arabic `؟`) without spurious trailing `.`.
 * - Bidi `dir="auto"` on prose blocks and `dir="ltr"` on inline/fenced code blocks in `RichMarkdownArticle`.
 * - Bidi `dir="auto"` / `dir="ltr"` separation in `WysiwygBodyEditor` and `CmdkPalette`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  RichMarkdownArticle,
  slugifySectionAnchor,
  slugifyTopicId,
  snapExcerptToCompleteSentences,
} from "../src/design-system/index.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { WysiwygEditor } from "../src/views/wysiwyg/index.js";
import {
  asDocument,
  asNode,
  FakeElement,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

function findAllByTag(root: FakeElement, tagName: string): FakeElement[] {
  const out: FakeElement[] = [];
  const target = tagName.toUpperCase();
  const visit = (node: FakeElement): void => {
    if (node.tagName === target) {
      out.push(node);
    }
    for (const child of node.childNodes) {
      if (child instanceof FakeElement) {
        visit(child);
      }
    }
  };
  visit(root);
  return out;
}

test("slugifySectionAnchor and slugifyTopicId preserve Hindi, Arabic, and Vietnamese combining marks", () => {
  assert.equal(slugifySectionAnchor("डेटाबेस कॉन्फ़िगरेशन", 0), "sec-0-डेटाबेस-कॉन्फ़िगरेशन");
  assert.equal(slugifyTopicId("हिंदी डेटाबेस"), "topic:हिंदी-डेटाबेस");
  assert.equal(slugifySectionAnchor("الإعدادات الأولية", 1), "sec-1-الإعدادات-الأولية");
  assert.equal(slugifySectionAnchor("Cơ sở dữ liệu tiếng Việt", 2), "sec-2-cơ-sở-dữ-liệu-tiếng-việt");
});

test("snapExcerptToCompleteSentences handles CJK, Hindi danda, and Arabic punctuation cleanly", () => {
  assert.equal(
    snapExcerptToCompleteSentences("第一句说明约束。第二句说明细节。第三句是补充说明。"),
    "第一句说明约束。第二句说明细节。",
  );
  assert.equal(
    snapExcerptToCompleteSentences("यह स्थानीय ज्ञान आधार है। यह ऑफ़लाइन चलता है।"),
    "यह स्थानीय ज्ञान आधार है। यह ऑफ़लाइन चलता है।",
  );
  assert.equal(
    snapExcerptToCompleteSentences("هل يعمل هذا النظام محلياً بدون سحابة؟ نعم يعمل محلياً."),
    "هل يعمل هذا النظام محلياً بدون سحابة؟ نعم يعمل محلياً.",
  );
});

test("RichMarkdownArticle sets dir=auto on prose blocks and dir=ltr on inline and fenced code", () => {
  const { document, restore } = installFakeGlobals();
  try {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(document));
    const arabicDoc = [
      "## الإعدادات الأولية",
      "",
      "يستخدم هذا المستودع `packages/core/src/storage/fts-query.ts` للبحث المحلي.",
      "",
      "- عنصر القائمة الأول",
      "",
      "> ملاحظة مهمة بالعربية",
      "",
      "```ts",
      "const version = 'multilingual-v2';",
      "```",
      "",
      "| الحقل | القيمة |",
      "| --- | --- |",
      "| اللغة | العربية |",
    ].join("\n");

    root.render(<RichMarkdownArticle markdown={arabicDoc} />);
    flushPendingWork();

    const h2s = findAllByTag(container, "h2");
    assert.equal(h2s.length, 1);
    assert.equal(h2s[0]?.getAttribute("dir"), "auto");

    const paragraphs = findAllByTag(container, "p");
    assert.ok(paragraphs.length >= 2);
    for (const p of paragraphs) {
      assert.equal(p.getAttribute("dir"), "auto");
    }

    const listItems = findAllByTag(container, "li");
    assert.equal(listItems.length, 1);
    assert.equal(listItems[0]?.getAttribute("dir"), "auto");

    const quotes = findAllByTag(container, "blockquote");
    assert.equal(quotes.length, 1);
    assert.equal(quotes[0]?.getAttribute("dir"), "auto");

    const pres = findAllByTag(container, "pre");
    assert.equal(pres.length, 1);
    assert.equal(pres[0]?.getAttribute("dir"), "ltr");

    const inlineCodes = findAllByTag(container, "code").filter(
      (el) => el.getAttribute("class")?.includes("ww-prose-inline-code") === true,
    );
    assert.equal(inlineCodes.length, 1);
    assert.equal(inlineCodes[0]?.getAttribute("dir"), "ltr");

    const cells = [...findAllByTag(container, "th"), ...findAllByTag(container, "td")];
    assert.equal(cells.length, 4);
    for (const cell of cells) {
      assert.equal(cell.getAttribute("dir"), "auto");
    }

    root.unmount();
  } finally {
    restore();
  }
});

test("WysiwygEditor keeps dir=auto on prose blocks and dir=ltr on code and raw source", () => {
  const { document, restore } = installFakeGlobals();
  try {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(document));
    const md = [
      "---",
      "id: spec-ar-bidi",
      "type: spec",
      "status: active-truth",
      "---",
      "",
      "# الإعدادات الأولية",
      "",
      "فقرة عربية لاختبار الاتجاه التلقائي.",
      "",
      "```ts",
      "export const ok = true;",
      "```",
    ].join("\n");

    root.render(
      <WysiwygEditor
        rawMarkdown={md}
        onChangeRawMarkdown={() => {}}
      />,
    );
    flushPendingWork();

    const richDivs = findAllByTag(container, "div").filter(
      (el) => el.getAttribute("data-wysiwyg-rich") !== null,
    );
    assert.ok(richDivs.length >= 1);
    for (const div of richDivs) {
      assert.equal(div.getAttribute("dir"), "auto");
    }

    const codeAreas = findAllByTag(container, "textarea").filter(
      (el) => el.getAttribute("class")?.includes("ww-wy-code-textarea") === true,
    );
    assert.equal(codeAreas.length, 1);
    assert.equal(codeAreas[0]?.getAttribute("dir"), "ltr");

    const rawSourceAreas = findAllByTag(container, "textarea").filter(
      (el) => el.getAttribute("class")?.includes("ww-wy-source-textarea") === true,
    );
    assert.ok(rawSourceAreas.length >= 1);
    for (const area of rawSourceAreas) {
      assert.equal(area.getAttribute("dir"), "ltr");
    }
    assert.ok(
      rawSourceAreas.some((el) => el.getAttribute("data-wysiwyg-field") === "raw-markdown"),
    );

    root.unmount();
  } finally {
    restore();
  }
});
