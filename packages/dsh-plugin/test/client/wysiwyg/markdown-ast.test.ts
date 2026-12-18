/**
 * Lossless Markdown <-> `WysiwygBlock` AST codec suites (`D006`, `WOS-38`).
 *
 * Proves the parser/serializer pair against **every** real `wiki/**\/*.md` node shape on disk:
 * - zero block or inline data loss (`parse(serialize(model))` deep-equals `model`)
 * - byte-exact YAML frontmatter preservation (`invariants`, `links`, and unknown keys untouched)
 * - deterministic, idempotent serialization (a second round-trip changes nothing)
 * - the locked nine block kinds / six inline span kinds only (no HTML, no proprietary JSON)
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { WysiwygBlock } from "../../../src/contracts/views.js";
import {
  applyInlineMarker,
  blockInlineMarkdown,
  createParagraphBlock,
  nextWysiwygBlockId,
  parseInlineSpans,
  parseMarkdownBlocks,
  parseMarkdownToDocumentModel,
  serializeBlocksToMarkdown,
  serializeDocumentModelToMarkdown,
  serializeInlineSpans,
  spansToPlainText,
} from "@wikiwiz/ui/views/wysiwyg/markdown-ast.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled suite lives at `dist/__tests__/test/client/wysiwyg`; seven levels up is the repo root.
const REPO_ROOT = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
);
const DOGFOOD_OVERRIDE = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
const WIKI_ROOT =
  DOGFOOD_OVERRIDE && fs.existsSync(path.join(DOGFOOD_OVERRIDE, "wiki"))
    ? path.join(DOGFOOD_OVERRIDE, "wiki")
    : fs.existsSync(path.join(REPO_ROOT, "wiki"))
      ? path.join(REPO_ROOT, "wiki")
      : null;

function wikiNodeFiles(): readonly string[] {
  if (WIKI_ROOT === null) {
    return [];
  }
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".md")) {
        files.push(full);
      }
    }
  };
  walk(WIKI_ROOT);
  return files.sort();
}

function frontmatterOf(source: string): string {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---/u.exec(source);
  return match === null ? "" : (match[1] ?? "");
}

function blockKinds(blocks: readonly WysiwygBlock[]): readonly string[] {
  return blocks.map((block) => block.kind);
}

const ALL_BLOCK_KINDS = [
  "heading",
  "paragraph",
  "bullet-list",
  "ordered-list",
  "code-block",
  "blockquote",
  "table",
  "callout",
  "thematic-break",
] as const;

describe("Markdown <-> WysiwygBlock codec: real wiki corpus round-trip", { skip: WIKI_ROOT === null ? "private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)" : false }, () => {
  const files = wikiNodeFiles();

  it("finds the full canonical wiki corpus on disk", () => {
    assert.ok(files.length >= 22, `expected at least 22 wiki nodes, found ${files.length}`);
    assert.ok(
      files.some((file) => file.endsWith("D006-markdown-backed-wysiwyg-editor.md")),
      "the D006 decision node must be part of the round-trip corpus",
    );
  });

  it("parses every wiki node into locked block kinds only", () => {
    for (const file of files) {
      const model = parseMarkdownToDocumentModel(fs.readFileSync(file, "utf8"));
      for (const kind of blockKinds(model.blocks)) {
        assert.ok(
          (ALL_BLOCK_KINDS as readonly string[]).includes(kind),
          `${path.basename(file)} produced a non-locked block kind: ${kind}`,
        );
      }
    }
  });

  it("round-trips every wiki node with zero block, inline, or property loss", () => {
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const model = parseMarkdownToDocumentModel(source);
      const serialized = serializeDocumentModelToMarkdown(model);
      const reparsed = parseMarkdownToDocumentModel(serialized);
      assert.deepEqual(
        reparsed,
        model,
        `${path.basename(file)} lost fidelity across Markdown -> AST -> Markdown -> AST`,
      );
    }
  });

  it("preserves every frontmatter byte except line layout of editable keys", () => {
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const serialized = serializeDocumentModelToMarkdown(
        parseMarkdownToDocumentModel(source),
      );
      assert.equal(
        frontmatterOf(serialized),
        frontmatterOf(source),
        `${path.basename(file)} frontmatter must be preserved byte-safely`,
      );
    }
  });

  it("preserves invariants and typed links byte-for-byte", () => {
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const model = parseMarkdownToDocumentModel(source);
      const serialized = serializeDocumentModelToMarkdown(model);
      const raw = model.preservedFrontmatter.rawFrontmatterYaml;
      assert.ok(raw !== null, `${path.basename(file)} must carry raw frontmatter`);
      for (const key of ["invariants", "links"] as const) {
        const block = new RegExp(`^${key}:$[\\s\\S]*?(?=^[A-Za-z_]|$)`, "mu").exec(raw ?? "");
        if (block === null) {
          continue;
        }
        assert.ok(
          serialized.includes((block[0] ?? "").trimEnd()),
          `${path.basename(file)} must preserve the raw "${key}:" block byte-for-byte`,
        );
      }
    }
  });

  it("serializes idempotently (a second pass is a fixed point)", () => {
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const first = serializeDocumentModelToMarkdown(parseMarkdownToDocumentModel(source));
      const second = serializeDocumentModelToMarkdown(
        parseMarkdownToDocumentModel(first),
      );
      assert.equal(second, first, `${path.basename(file)} serialization is not idempotent`);
    }
  });

  it("lifts the leading H1 into properties.title and keeps it out of the block list", () => {
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const model = parseMarkdownToDocumentModel(source);
      const bodyStart = source.indexOf("\n---", 3) + 4;
      const body = source.slice(bodyStart === 3 ? 0 : bodyStart);
      const leadingH1 = /^#[ \t](.*)$/mu.exec(body.trimStart())?.[1] ?? null;

      assert.equal(model.hasLeadingH1, true, `${path.basename(file)} must carry a leading H1`);
      assert.ok(model.properties.title.length > 0);
      assert.equal(
        model.properties.title,
        leadingH1,
        `${path.basename(file)} must lift the exact H1 text into properties.title`,
      );
      assert.equal(
        model.blocks.some((block) => block.kind === "heading" && block.level === 1),
        false,
        `${path.basename(file)} must not duplicate the H1 inside the visual blocks`,
      );
    }
  });

  it("keeps every prose wikilink reachable as a wikilink or code-wrapped wikilink span", () => {
    const flatten = (blocks: readonly WysiwygBlock[]): string[] => {
      const out: string[] = [];
      const visitSpans = (spans: readonly { kind: string }[]): void => {
        for (const span of spans) {
          const record = span as unknown as {
            readonly kind: string;
            readonly targetNodeId?: string;
            readonly children?: readonly { kind: string }[];
            readonly text?: string;
            readonly code?: string;
          };
          if (record.kind === "wikilink" && record.targetNodeId !== undefined) {
            out.push(record.targetNodeId);
          }
          if (record.children !== undefined) {
            visitSpans(record.children);
          }
        }
      };
      for (const block of blocks) {
        switch (block.kind) {
          case "heading":
          case "paragraph":
            visitSpans(block.children);
            break;
          case "bullet-list":
          case "ordered-list":
            for (const item of block.items) {
              visitSpans(item.children);
              if (item.subBlocks !== undefined) {
                out.push(...flatten(item.subBlocks));
              }
            }
            break;
          case "blockquote":
          case "callout":
            for (const line of block.lines) {
              visitSpans(line);
            }
            if (block.kind === "callout" && block.title !== undefined) {
              visitSpans(block.title);
            }
            break;
          case "table":
            for (const cell of block.headers) {
              visitSpans(cell);
            }
            for (const row of block.rows) {
              for (const cell of row) {
                visitSpans(cell);
              }
            }
            break;
          default:
            break;
        }
      }
      return out;
    };

    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const body = source.slice(source.indexOf("\n---", 3) + 4);
      const expected = [...body.matchAll(/\[\[([a-zA-Z0-9_./:-]+)\]\]/gu)].map(
        (match) => match[1] ?? "",
      );
      if (expected.length === 0) {
        continue;
      }
      const model = parseMarkdownToDocumentModel(source);
      const found = flatten(model.blocks);
      for (const nodeId of expected) {
        assert.ok(
          found.includes(nodeId),
          `${path.basename(file)} lost the [[${nodeId}]] wikilink in the AST`,
        );
      }
    }
  });
});

describe("Frontmatter editing preserves untouched keys byte-safely", () => {
  const SOURCE = [
    "---",
    "id: spec-human-ui-and-reading-ergonomics",
    "type: spec",
    'status: "active-truth"',
    "delivery: shipped",
    "owners: [john]",
    "scopes:",
    "  - domain:ui-architecture",
    "  - path:packages/dsh-plugin/src/client/**",
    "invariants:",
    "  prose_max_measure_ch: 68",
    "  canvas_modes: [read, flow]",
    "links:",
    "  derives-from:",
    "    - vision-wikiwiz",
    "  tracked-by:",
    "    - linear://P-WOS-19",
    "---",
    "",
    "# Reading ergonomics",
    "",
    "Body prose.",
    "",
  ].join("\n");

  it("rewrites only the edited key and leaves the rest of the YAML verbatim", () => {
    const model = parseMarkdownToDocumentModel(SOURCE);
    const next = serializeDocumentModelToMarkdown({
      ...model,
      properties: { ...model.properties, navTitle: "Reading ergonomics", topic: "UI & design" },
    });

    assert.match(next, /^nav_title: "Reading ergonomics"$/mu);
    assert.match(next, /^topic: "UI & design"$/mu);
    // Unedited keys keep their original quoting and ordering.
    assert.match(next, /^status: "active-truth"$/mu);
    assert.match(next, /^owners: \[john\]$/mu);
    assert.match(next, /^  prose_max_measure_ch: 68$/mu);
    assert.match(next, /^  canvas_modes: \[read, flow\]$/mu);
    assert.match(next, /^    - linear:\/\/P-WOS-19$/mu);
  });

  it("edits scopes as a block list and drops a removed delivery state", () => {
    const model = parseMarkdownToDocumentModel(SOURCE);
    const next = serializeDocumentModelToMarkdown({
      ...model,
      properties: {
        ...model.properties,
        scopes: ["domain:design"],
        delivery: undefined,
      },
    });
    assert.match(next, /^scopes:\n {2}- domain:design$/mu);
    assert.equal(/^delivery:/mu.test(next), false);
    assert.match(next, /^invariants:$/mu);
  });

  it("never invents a frontmatter fence for a document that had none", () => {
    const model = parseMarkdownToDocumentModel("# Draft\n\nHello\n");
    assert.equal(model.preservedFrontmatter.rawFrontmatterYaml, null);
    assert.equal(model.properties.id, "");
    const next = serializeDocumentModelToMarkdown({
      ...model,
      properties: { ...model.properties, status: "exploratory" },
    });
    assert.equal(next, "# Draft\n\nHello\n");
  });

  it("keeps a trailing space typed into the H1 title (caret never eats a keystroke)", () => {
    const model = parseMarkdownToDocumentModel("# Draft\n\nHello\n");
    const next = serializeDocumentModelToMarkdown({
      ...model,
      properties: { ...model.properties, title: "Draft " },
    });
    assert.equal(next, "# Draft \n\nHello\n");
    assert.equal(parseMarkdownToDocumentModel(next).properties.title, "Draft ");
  });
});

describe("Inline span parsing and serialization", () => {
  it("round-trips bold, italic, inline code, links, wikilinks, and code-wrapped wikilinks", () => {
    const cases = [
      "Plain prose only.",
      "A **bold claim** and an *italic aside*.",
      "Inline `code` inside prose.",
      "Read [the spec](https://example.com/spec) first.",
      'Read [the spec](https://example.com/spec "Spec title") first.',
      "See [[D004-spine-first-left-sidebar-surface]] for details.",
      "See `[[D004-spine-first-left-sidebar-surface]]` in a code span.",
      "A **bold *(nested italic `code`)* claim**.",
      "Genuine globs like `packages/**` stay literal.",
      "Paragraph `[[a]]` and [[b|Label b]].",
    ];
    for (const raw of cases) {
      const spans = parseInlineSpans(raw);
      assert.equal(serializeInlineSpans(spans), raw, `inline round-trip failed for: ${raw}`);
    }
  });

  it("treats numeric and star literals as plain text when no emphasis pair exists", () => {
    const spans = parseInlineSpans("Use *.md and *.ts globs");
    assert.equal(spans.every((span) => span.kind === "text"), true);
    assert.equal(serializeInlineSpans(spans), "Use *.md and *.ts globs");
  });

  it("flattens to plain human text for filters and labels", () => {
    assert.equal(
      spansToPlainText(parseInlineSpans("A **bold** `code` [[node|label]]")),
      "A bold code label",
    );
  });

  it("toggles bold, italic, and code markers around a selection", () => {
    const bold = applyInlineMarker("hello world", 6, 11, "bold");
    assert.equal(bold.value, "hello **world**");
    assert.equal(bold.value.slice(bold.selectionStart, bold.selectionEnd), "world");

    const unwrapped = applyInlineMarker(bold.value, bold.selectionStart, bold.selectionEnd, "bold");
    assert.equal(unwrapped.value, "hello world");

    const italic = applyInlineMarker("hello", 0, 5, "italic");
    assert.equal(italic.value, "*hello*");

    const code = applyInlineMarker("hello", 0, 0, "code");
    assert.equal(code.value, "``hello");
    assert.equal(code.selectionStart, 1);
  });
});

describe("Block parsing for every locked block kind", () => {
  const SOURCE = [
    "# Locked kinds",
    "",
    "## Context",
    "Tight paragraph directly under a heading.",
    "",
    "- first bullet",
    "- second bullet",
    "  ```ts",
    "  const value = 1;",
    "  ```",
    "  - nested bullet",
    "  > quoted inside a list",
    "",
    "1. first ordered",
    "2. second ordered",
    "",
    "> A plain blockquote line.",
    "",
    "> [!WARNING]",
    "> **Watch out**",
    "> Callout body line.",
    "",
    "```sql",
    "SELECT 1;",
    "```",
    "",
    "| Layer | Type |",
    "| :--- | ---: |",
    "| Why | `vision` |",
    "| | `persona` |",
    "",
    "---",
    "",
  ].join("\n");

  it("parses all nine locked block kinds deterministically", () => {
    const model = parseMarkdownToDocumentModel(SOURCE);
    const kinds = new Set(blockKinds(model.blocks));
    assert.deepEqual(
      [...kinds].sort(),
      [
        "blockquote",
        "bullet-list",
        "callout",
        "code-block",
        "heading",
        "ordered-list",
        "paragraph",
        "table",
        "thematic-break",
      ],
      "every locked block kind must be produced",
    );

    const bulletList = model.blocks.find((block) => block.kind === "bullet-list");
    assert.ok(bulletList !== undefined && bulletList.kind === "bullet-list");
    assert.equal(bulletList.items.length, 2);
    assert.equal(bulletList.items[1]?.subBlocks?.length, 3);
    assert.equal(bulletList.items[1]?.subBlocks?.[0]?.kind, "code-block");
    assert.equal(bulletList.items[1]?.subBlocks?.[1]?.kind, "bullet-list");
    assert.equal(bulletList.items[1]?.subBlocks?.[2]?.kind, "blockquote");

    const callout = model.blocks.find((block) => block.kind === "callout");
    assert.ok(callout !== undefined && callout.kind === "callout");
    assert.equal(callout.tone, "warning");
    assert.equal(serializeInlineSpans(callout.title ?? []), "Watch out");

    const table = model.blocks.find((block) => block.kind === "table");
    assert.ok(table !== undefined && table.kind === "table");
    assert.deepEqual(table.alignments, ["left", "right"]);
    assert.equal(table.rows.length, 2);

    const codeBlock = model.blocks.find((block) => block.kind === "code-block");
    assert.ok(codeBlock !== undefined && codeBlock.kind === "code-block");
    assert.equal(codeBlock.language, "sql");
    assert.equal(codeBlock.fence, "```");
  });

  it("serializes the parsed document back to a fixed point with zero data loss", () => {
    const model = parseMarkdownToDocumentModel(SOURCE);
    const serialized = serializeDocumentModelToMarkdown(model);
    assert.deepEqual(parseMarkdownToDocumentModel(serialized), model);
    assert.match(serialized, /^# Locked kinds$/mu);
    assert.match(serialized, /^ {2}```ts$/mu);
    assert.match(serialized, /^ {2}- nested bullet$/mu);
    assert.match(serialized, /^> \[!WARNING\]$/mu);
    assert.match(serialized, /^\| :--- \| ---: \|$/mu);
    assert.match(serialized, /^\| \| `persona` \|$/mu);
  });

  it("round-trips a frontmatter-free body through the body-only codec", () => {
    const body = "## Heading\n\nA paragraph.\n\n- one\n- two\n";
    const blocks = parseMarkdownBlocks(body);
    assert.equal(serializeBlocksToMarkdown(blocks), body);
  });

  it("exposes the inline Markdown of a block for the focused inline editor", () => {
    const blocks = parseMarkdownBlocks("A **bold** claim.\n");
    const first = blocks[0];
    assert.ok(first !== undefined);
    assert.equal(blockInlineMarkdown(first), "A **bold** claim.");
  });

  it("allocates collision-free block ids for inserted blocks", () => {
    const blocks = parseMarkdownBlocks("- one\n- two\n");
    const next = nextWysiwygBlockId(blocks);
    assert.equal(blocks.some((block) => block.id === next), false);
    const created = createParagraphBlock(next);
    assert.equal(created.kind, "paragraph");
    assert.equal(created.id, next);
  });
});
