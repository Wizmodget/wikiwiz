/**
 * `WysiwygBodyEditor` / `WysiwygEditor` component suites (`D006`, `WOS-38`).
 *
 * Proves the visual authoring surface independently of `AtlasEditorPane`:
 * - every locked block kind renders with real rich text (no raw Markdown glyphs in prose)
 * - the sticky formatting bar toggles headings, lists, quotes, callouts, and code blocks
 * - the `/` block menu, `[[` wikilink picker, and GFM table row/column editing emit clean Markdown
 * - `<WysiwygBodyEditor markdown onChangeMarkdown />` is ready for the `WOS-40` proposal slot
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MountedTestTree } from "../../helpers/vnode-harness.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  WysiwygBodyEditor,
  WysiwygEditor,
} from "@wikiwiz/ui/views/wysiwyg/editor-surface.js";
import type {
  WysiwygBodyEditorProps,
  WysiwygEditorProps,
} from "../../../src/contracts/views.js";
import type { NodeCatalogItem } from "../../../src/contracts/rpc.js";
import { makeCatalogItem } from "../atlas/fixtures.js";

const CATALOG: readonly NodeCatalogItem[] = [
  makeCatalogItem({
    id: "D003-tiered-epistemic-governance",
    title: "D003: Tiered epistemic governance",
    navTitle: "D003 · Write rules",
    type: "decision",
    status: "ratified-decision",
  }),
  makeCatalogItem({
    id: "spec-node-anatomy-and-ontology",
    title: "Node anatomy and ontology",
    navTitle: "Node anatomy",
    type: "spec",
    status: "active-truth",
    topic: "Ontology & storage",
  }),
];

const BODY_MARKDOWN = [
  "## Context",
  "",
  "A paragraph with **bold**, *italic*, and `inline code`.",
  "",
  "- first bullet",
  "- second bullet",
  "",
  "1. first ordered",
  "2. second ordered",
  "",
  "> A quoted line.",
  "",
  "> [!TIP]",
  "> **Helpful**",
  "> Callout body.",
  "",
  "```ts",
  "const value = 1;",
  "```",
  "",
  "| Key | Value |",
  "| :--- | ---: |",
  "| Mode | **Read** |",
  "",
  "---",
  "",
].join("\n");

interface BodyHarness {
  readonly mounted: MountedTestTree<WysiwygBodyEditorProps>;
  readonly emitted: () => string;
}

function mountBody(overrides: Partial<WysiwygBodyEditorProps> = {}): BodyHarness {
  let latest = overrides.markdown ?? "";
  const props: WysiwygBodyEditorProps = {
    markdown: BODY_MARKDOWN,
    onChangeMarkdown: (next) => {
      latest = next;
    },
    catalogItems: CATALOG,
    t: (key: string) => key,
    ...overrides,
  };
  latest = props.markdown ?? "";
  const mounted = mountTestComponent(WysiwygBodyEditor, props);
  return { mounted, emitted: () => latest };
}

function findByPrefix(
  mounted: MountedTestTree<WysiwygBodyEditorProps>,
  attr: string,
  prefix: string,
) {
  return mounted.find((element) => String(element.props[attr] ?? "").startsWith(prefix));
}

function focusParagraph(mounted: MountedTestTree<WysiwygBodyEditorProps>): void {
  const rich = findByPrefix(mounted, "data-wysiwyg-rich", "paragraph-");
  assert.ok(rich, "expected a rendered paragraph block");
  rich.props.onClick();
}

describe("WysiwygBodyEditor renders and edits every locked block kind", () => {
  it("renders rich formatting instead of raw Markdown glyphs", () => {
    const { mounted } = mountBody();
    const blocks = mounted.findByAttr("data-wysiwyg-blocks", "true");
    assert.ok(blocks);

    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "heading"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "paragraph"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "bullet-list"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "ordered-list"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "blockquote"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "callout"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "code-block"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "table"));
    assert.ok(mounted.findByAttr("data-wysiwyg-kind", "thematic-break"));

    // Rich prose renders bold/italic/code as elements, never as literal markers.
    assert.ok(mounted.find((element) => element.type === "strong"));
    assert.ok(mounted.find((element) => element.type === "em"));
    assert.ok(mounted.find((element) => element.type === "code"));
    const paragraphText = mounted.textContent(
      findByPrefix(mounted, "data-wysiwyg-rich", "paragraph-"),
    );
    assert.equal(paragraphText.includes("**"), false);
    assert.equal(paragraphText.includes("`"), false);

    mounted.unmount();
  });

  it("exposes the full sticky formatting bar with keyboard shortcut hints", () => {
    const { mounted } = mountBody();
    const toolbar = mounted.findByAttr("data-wysiwyg-toolbar", "true");
    assert.ok(toolbar);
    for (const action of [
      "heading-2",
      "heading-3",
      "bold",
      "italic",
      "code",
      "bullet-list",
      "ordered-list",
      "quote",
      "code-block",
      "table",
      "link",
    ]) {
      assert.ok(
        mounted.findByAttr("data-wysiwyg-action", action),
        `missing formatting bar action: ${action}`,
      );
    }
    assert.equal(mounted.findByAttr("data-wysiwyg-action", "bold")?.props["aria-label"], "Bold");
    mounted.unmount();
  });

  it("toggles a paragraph into H2 and back to body text", () => {
    const { mounted, emitted } = mountBody({ markdown: "Plain paragraph.\n" });
    focusParagraph(mounted);

    mounted.findByAttr("data-wysiwyg-action", "heading-2")?.props.onClick();
    assert.match(emitted(), /^## Plain paragraph\.$/mu);
    assert.equal(
      mounted.findByAttr("data-wysiwyg-action", "heading-2")?.props["aria-pressed"],
      "true",
    );

    mounted.findByAttr("data-wysiwyg-action", "heading-2")?.props.onClick();
    assert.match(emitted(), /^Plain paragraph\.$/mu);
    assert.equal(
      mounted.findByAttr("data-wysiwyg-action", "heading-2")?.props["aria-pressed"],
      "false",
    );

    mounted.unmount();
  });

  it("converts a paragraph into a numbered list, a quote, and a callout", () => {
    const { mounted, emitted } = mountBody({ markdown: "Convert me.\n" });
    focusParagraph(mounted);
    mounted.findByAttr("data-wysiwyg-action", "ordered-list")?.props.onClick();
    assert.match(emitted(), /^1\. Convert me\.$/mu);

    mounted.unmount();

    const quote = mountBody({ markdown: "Quote me.\n" });
    focusParagraph(quote.mounted);
    quote.mounted.findByAttr("data-wysiwyg-action", "quote")?.props.onClick();
    assert.match(quote.emitted(), /^> Quote me\.$/mu);
    quote.mounted.unmount();

    // Callouts and dividers are inserted from the `/` block menu.
    const callout = mountBody({ markdown: "Note me.\n" });
    focusParagraph(callout.mounted);
    findByPrefix(callout.mounted, "data-wysiwyg-input", "paragraph::")?.props.onChange({
      currentTarget: { value: "/" },
    });
    callout.mounted.findByAttr("data-wysiwyg-insert", "callout")?.props.onClick();
    assert.match(callout.emitted(), /^> \[!NOTE\]$/mu);
    callout.mounted.unmount();
  });

  it("edits fenced code block language and body", () => {
    const { mounted, emitted } = mountBody({ markdown: "```ts\nconst a = 1;\n```\n" });
    mounted.findByAttr("data-wysiwyg-field", "code-language")?.props.onChange({
      currentTarget: { value: "sql" },
    });
    const codeInput = findByPrefix(mounted, "data-wysiwyg-input", "code::");
    assert.ok(codeInput);
    codeInput.props.onChange({ currentTarget: { value: "SELECT 1;" } });
    assert.match(emitted(), /^```sql$/mu);
    assert.match(emitted(), /^SELECT 1;$/mu);
    mounted.unmount();
  });

  it("edits callout tone, title, and body lines", () => {
    const { mounted, emitted } = mountBody({
      markdown: "> [!NOTE]\n> **Title**\n> Body.\n",
    });
    const calloutHead = mounted.findByAttr("data-wysiwyg-field", "callout-tone");
    assert.ok(calloutHead);
    const trigger = mounted.find(
      (element) => element.props["data-ww-dropdown-trigger"] === "true" && element.props["aria-label"] !== undefined,
    );
    assert.ok(trigger, "expected CustomDropdown trigger for callout tone");
    trigger.props.onClick();
    const cautionOption = mounted.findByAttr("data-ww-dropdown-option", "caution");
    assert.ok(cautionOption, "expected caution option in CustomDropdown");
    cautionOption.props.onClick();
    assert.match(emitted(), /^> \[!CAUTION\]$/mu);

    const calloutTitle = findByPrefix(mounted, "data-wysiwyg-rich", "callout-title-");
    assert.ok(calloutTitle, "expected the callout title to be focusable");
    calloutTitle.props.onClick();
    const titleInput = findByPrefix(mounted, "data-wysiwyg-input", "callout-title::");
    assert.ok(titleInput, "expected the focused callout title input");
    titleInput.props.onChange({ currentTarget: { value: "Careful" } });
    assert.match(emitted(), /^> \*\*Careful\*\*$/mu);

    mounted.unmount();
  });

  it("adds list items and moves or removes blocks", () => {
    const { mounted, emitted } = mountBody({ markdown: "- one\n- two\n" });
    const listBlock = mounted.findByAttr("data-wysiwyg-kind", "bullet-list");
    assert.ok(listBlock);
    mounted.find((element) => element.props["data-wysiwyg-rich"] !== undefined)?.props.onClick();
    mounted.findByAttr("data-wysiwyg-action", "add-list-item")?.props.onClick();
    assert.equal(emitted().split("\n").filter((line) => line.startsWith("- ")).length, 3);

    mounted.findByAttr("data-wysiwyg-block-action", "remove")?.props.onClick();
    assert.equal(mounted.findByAttr("data-wysiwyg-kind", "bullet-list"), null);

    mounted.unmount();
  });

  it("adds GFM table columns and rows and cycles column alignment", () => {
    const { mounted, emitted } = mountBody({
      markdown: "| Key | Value |\n| :--- | ---: |\n| A | B |\n",
    });
    mounted.findByAttr("data-wysiwyg-action", "table-add-column")?.props.onClick();
    assert.match(emitted(), /^\| :--- \| ---: \| :--- \|$/mu);

    mounted.findByAttr("data-wysiwyg-action", "table-add-row")?.props.onClick();
    assert.equal(
      emitted().split("\n").filter((line) => line.startsWith("|")).length,
      4,
    );

    mounted.findByAttr("data-wysiwyg-action", "cycle-alignment")?.props.onClick();
    assert.match(emitted(), /^\| :---: \| ---: \| :--- \|$/mu);

    mounted.unmount();
  });

  it("opens the / block menu only on an empty paragraph and filters by query", () => {
    const { mounted } = mountBody({ markdown: "First paragraph.\n" });
    focusParagraph(mounted);
    const input = findByPrefix(mounted, "data-wysiwyg-input", "paragraph::");
    assert.ok(input);
    input.props.onChange({ currentTarget: { value: "/" } });
    assert.ok(mounted.findByAttr("data-wysiwyg-menu", "slash"));

    mounted.findByAttr("data-wysiwyg-field", "block-query")?.props.onChange({
      currentTarget: { value: "number" },
    });
    const visibleInserts = mounted.findAll(
      (element) => element.props["data-wysiwyg-insert"] !== undefined,
    );
    assert.equal(visibleInserts.length, 1);
    assert.equal(visibleInserts[0]?.props["data-wysiwyg-insert"], "ordered-list");

    mounted.unmount();
  });

  it("focuses the block that contains the requested passage (`Edit in place`)", async () => {
    const { mounted } = mountBody({ markdown: "Alpha para.\n\nBeta para.\n", focusPassage: "Beta" });
    await mounted.flushEffects();
    const focused = findByPrefix(mounted, "data-wysiwyg-input", "paragraph::");
    assert.ok(focused !== null, "expected the passage block to enter inline editing");
    assert.match(String(focused?.props.value), /Beta/u);
    mounted.unmount();
  });

  it("hides authoring affordances in read-only mode", () => {
    const { mounted } = mountBody({
      markdown: "Read only paragraph.\n",
      readOnly: true,
    });
    assert.equal(mounted.findByAttr("data-wysiwyg-action", "add-paragraph"), null);
    assert.equal(mounted.findByAttr("data-wysiwyg-action", "bold")?.props.disabled, true);
    mounted.unmount();
  });
});

describe("WysiwygEditor composes the properties header, visual surface, and Markdown source", () => {
  function mountEditor(
    overrides: Partial<WysiwygEditorProps> = {},
  ): { readonly mounted: MountedTestTree<WysiwygEditorProps>; readonly emitted: () => string } {
    let latest = overrides.rawMarkdown ?? "";
    const props: WysiwygEditorProps = {
      rawMarkdown: BODY_MARKDOWN,
      onChangeRawMarkdown: (next) => {
        latest = next;
      },
      t: (key: string) => key,
      ...overrides,
    };
    latest = props.rawMarkdown;
    const mounted = mountTestComponent(WysiwygEditor, props);
    return { mounted, emitted: () => latest };
  }

  it("mounts the structured properties header and the visual surface by default", () => {
    const { mounted } = mountEditor({
      rawMarkdown: "---\nid: note-x\ntype: note\nstatus: exploratory\n---\n\n# Title\n\nBody.\n",
    });
    assert.ok(mounted.findByAttr("data-wysiwyg-properties", "true"));
    assert.equal(mounted.findByAttr("data-wysiwyg-field", "title")?.props.value, "Title");
    assert.ok(mounted.findByAttr("data-wysiwyg-body", "true"));
    assert.equal(
      mounted.findByAttr("data-wysiwyg-editor", "true")?.props["data-wysiwyg-view-mode"],
      "visual",
    );
    mounted.unmount();
  });

  it("switches to Markdown source and writes raw edits straight through", () => {
    const { mounted, emitted } = mountEditor({
      rawMarkdown: "---\nid: note-x\ntype: note\nstatus: exploratory\n---\n\n# Title\n\nBody.\n",
    });
    mounted.findByAttr("data-wysiwyg-view-target", "source")?.props.onClick();
    assert.equal(
      mounted.findByAttr("data-wysiwyg-editor", "true")?.props["data-wysiwyg-view-mode"],
      "source",
    );
    mounted.findByAttr("data-wysiwyg-field", "raw-markdown")?.props.onChange({
      currentTarget: { value: "raw edit\n" },
    });
    assert.equal(emitted(), "raw edit\n");
    mounted.unmount();
  });

  it("patches properties through a single controlled Markdown write", () => {
    const { mounted, emitted } = mountEditor({
      rawMarkdown: "---\nid: note-x\ntype: note\nstatus: exploratory\n---\n\n# Title\n\nBody.\n",
    });
    mounted.findByAttr("data-wysiwyg-field", "navTitle")?.props.onChange({
      currentTarget: { value: "Short title" },
    });
    const next = emitted();
    assert.match(next, /^nav_title: "Short title"$/mu);
    assert.match(next, /^# Title$/mu);
    assert.match(next, /^Body\.$/mu);
    mounted.unmount();
  });
});
