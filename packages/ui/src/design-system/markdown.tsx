/**
 * Shared Typographic Markdown, GFM Table & Human-Titled Wikilink Engine (`WOS-21`).
 *
 * Implements `wiki/specs/spec-human-ui-and-reading-ergonomics.md` §2 Laws 1 & 4:
 * - Zero `dangerouslySetInnerHTML` and zero external npm dependencies.
 * - Strips duplicate leading `# H1` when the article header already displays `node.title`.
 * - Parses headings, paragraphs, ordered/unordered lists (preserving continuation lines),
 *   blockquotes, `---` dividers, fenced code blocks (` ``` ` / ` ~~~ `), and GFM `| tables |`.
 * - Parses inline `**bold**`, `*italics*`, `` `inline code` ``, `[label](url)` links,
 *   LaTeX arrow symbols (`$\rightarrow$` -> `→`), and promotes `[[node-id]]` wikilinks into
 *   human-titled interactive reference chips with `L0` thesis hover previews.
 */

import { Fragment, type JSX, type ReactNode } from "react";
import type { NodeTitleIndex } from "../contracts.js";
import {
  blockAnchorId,
  describeCertification,
  extractHumanThesis,
  resolveNodeNavTitle,
  resolveNodeTitle,
  slugifySectionAnchor,
} from "./human-labels.js";

export type RichMarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly string[] }
  | { readonly kind: "quote"; readonly lines: readonly string[] }
  | { readonly kind: "code"; readonly language: string; readonly text: string }
  | {
      readonly kind: "table";
      readonly headers: readonly string[];
      readonly alignments: readonly ("left" | "center" | "right")[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly kind: "divider" };

const FENCE_OPEN_PATTERN = /^(`{3,}|~{3,})(.*)$/u;
const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/u;
const DIVIDER_PATTERN = /^(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/u;
const UNORDERED_ITEM_PATTERN = /^\s*[-*+]\s+(.*)$/u;
const ORDERED_ITEM_PATTERN = /^\s*\d+[.)]\s+(.*)$/u;
const QUOTE_LINE_PATTERN = /^>\s?(.*)$/u;
const TABLE_SEPARATOR_CELL_PATTERN = /^:?-{2,}:?$/u;

export function normalizeProseSymbols(text: string): string {
  return text
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
    .replace(/\$\\leftrightarrow\$|\\leftrightarrow/gu, "↔")
    .replace(/\$\\times\$|\\times/gu, "×");
}

function splitTableRow(rawLine: string): string[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed.includes("|")) {
    return null;
  }
  const inner = trimmed.replace(/^\|/u, "").replace(/\|$/u, "");
  return inner.split("|").map((cell) => cell.trim());
}

function parseTableAlignments(
  separatorLine: string,
  expectedColumns: number,
): ("left" | "center" | "right")[] | null {
  const cells = splitTableRow(separatorLine);
  if (!cells || cells.length !== expectedColumns || cells.length === 0) {
    return null;
  }
  const alignments: ("left" | "center" | "right")[] = [];
  for (const cell of cells) {
    if (!TABLE_SEPARATOR_CELL_PATTERN.test(cell)) {
      return null;
    }
    const startsColon = cell.startsWith(":");
    const endsColon = cell.endsWith(":");
    if (startsColon && endsColon) alignments.push("center");
    else if (endsColon) alignments.push("right");
    else alignments.push("left");
  }
  return alignments;
}

export interface ParseRichMarkdownOptions {
  /** Strip the first block when it is a `# Level-1 Heading` (defaults to `true`). */
  readonly stripLeadingH1?: boolean;
}

export function parseRichMarkdownBlocks(
  source: string,
  options: ParseRichMarkdownOptions = {},
): readonly RichMarkdownBlock[] {
  const stripLeadingH1 = options.stripLeadingH1 ?? true;
  const lines = source.split(/\r?\n/u);
  const blocks: RichMarkdownBlock[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = (): void => {
    if (paragraphLines.length > 0) {
      blocks.push({
        kind: "paragraph",
        text: paragraphLines.join(" ").trim(),
      });
      paragraphLines = [];
    }
  };

  let index = 0;
  while (index < lines.length) {
    const rawLine = lines[index] ?? "";
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      flushParagraph();
      index += 1;
      continue;
    }

    // 1. Fenced code block (``` or ~~~)
    const fenceOpen = FENCE_OPEN_PATTERN.exec(trimmed);
    if (fenceOpen && fenceOpen[1]) {
      flushParagraph();
      const marker = fenceOpen[1];
      const fenceChar = marker[0] ?? "`";
      const language = (fenceOpen[2] ?? "").trim();
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = (lines[index] ?? "").trim();
        if (
          candidate.length >= marker.length &&
          candidate.startsWith(fenceChar.repeat(marker.length)) &&
          [...candidate].every((c) => c === fenceChar)
        ) {
          index += 1;
          break;
        }
        codeLines.push(lines[index] ?? "");
        index += 1;
      }
      blocks.push({ kind: "code", language, text: codeLines.join("\n") });
      continue;
    }

    // 2. Horizontal divider (--- / ***)
    if (DIVIDER_PATTERN.test(trimmed)) {
      flushParagraph();
      blocks.push({ kind: "divider" });
      index += 1;
      continue;
    }

    // 3. Heading (# .. ######)
    const headingMatch = HEADING_PATTERN.exec(trimmed);
    if (headingMatch && headingMatch[1]) {
      flushParagraph();
      const level = Math.min(Math.max(headingMatch[1].length, 1), 6) as 1 | 2 | 3 | 4 | 5 | 6;
      const text = (headingMatch[2] ?? "").trim();
      if (stripLeadingH1 && blocks.length === 0 && level === 1) {
        index += 1;
        continue;
      }
      blocks.push({ kind: "heading", level, text });
      index += 1;
      continue;
    }

    // 4. GFM Table (header row followed by | --- | separator row)
    if (index + 1 < lines.length && trimmed.includes("|")) {
      const headerCells = splitTableRow(rawLine);
      const nextLine = lines[index + 1] ?? "";
      const alignments =
        headerCells && headerCells.length > 0
          ? parseTableAlignments(nextLine, headerCells.length)
          : null;
      if (headerCells && alignments) {
        flushParagraph();
        index += 2;
        const rows: string[][] = [];
        while (index < lines.length) {
          const rowLine = (lines[index] ?? "").trim();
          if (rowLine.length === 0 || !rowLine.includes("|")) {
            break;
          }
          const cells = splitTableRow(rowLine);
          if (!cells) {
            break;
          }
          const normalizedRow = headerCells.map((_, colIdx) => cells[colIdx] ?? "");
          rows.push(normalizedRow);
          index += 1;
        }
        blocks.push({
          kind: "table",
          headers: headerCells,
          alignments,
          rows,
        });
        continue;
      }
    }

    // 5. Blockquote (> ...)
    const quoteMatch = QUOTE_LINE_PATTERN.exec(trimmed);
    if (quoteMatch) {
      flushParagraph();
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const qCandidate = (lines[index] ?? "").trim();
        const m = QUOTE_LINE_PATTERN.exec(qCandidate);
        if (!m) {
          break;
        }
        quoteLines.push((m[1] ?? "").trim());
        index += 1;
      }
      blocks.push({ kind: "quote", lines: quoteLines });
      continue;
    }

    // 6. Ordered or Unordered List (supporting indented continuation lines)
    const unorderedMatch = UNORDERED_ITEM_PATTERN.exec(rawLine);
    const orderedMatch = ORDERED_ITEM_PATTERN.exec(rawLine);
    if (unorderedMatch || orderedMatch) {
      flushParagraph();
      const isOrdered = orderedMatch !== null;
      const items: string[] = [];
      while (index < lines.length) {
        const listRaw = lines[index] ?? "";
        const listTrim = listRaw.trim();
        if (listTrim.length === 0) {
          break;
        }
        const m = isOrdered
          ? ORDERED_ITEM_PATTERN.exec(listRaw)
          : UNORDERED_ITEM_PATTERN.exec(listRaw);
        if (m) {
          items.push((m[1] ?? "").trim());
          index += 1;
          continue;
        }
        // Indented continuation or nested bullet folded cleanly into the item
        if (/^\s{2,}\S/u.test(listRaw) && items.length > 0) {
          if (/^[-*+]\s+/u.test(listTrim)) {
            const nestedBullet = listTrim.replace(/^[-*+]\s+/u, "");
            items[items.length - 1] = `${items[items.length - 1]}\n• ${nestedBullet}`;
          } else {
            items[items.length - 1] = `${items[items.length - 1]} ${listTrim}`;
          }
          index += 1;
          continue;
        }
        break;
      }
      blocks.push({ kind: "list", ordered: isOrdered, items });
      continue;
    }

    paragraphLines.push(trimmed);
    index += 1;
  }

  flushParagraph();
  return blocks;
}

const SAFE_LINK_PROTOCOL = /^(?:https?:|mailto:)/iu;

function extractWikiIdFromRelativeHref(href: string): string | null {
  const mdMatch = /(?:^|\/)([A-Za-z0-9_.-]+)\.md(?:#.*)?$/u.exec(href.trim());
  return mdMatch?.[1] ?? null;
}

export interface InlineRenderContext {
  readonly catalogIndex?: NodeTitleIndex;
  readonly onSelectNode?: (nodeId: string) => void;
  readonly onHoverWikilink?: (nodeId: string | null) => void;
}

/**
 * Tokenizes inline Markdown (`code`, `[[wikilink]]`, `[label](href)`, `**bold**`, `*italic*`)
 * in a single deterministic pass without `dangerouslySetInnerHTML`.
 */
export function renderRichInline(
  rawText: string,
  ctx: InlineRenderContext,
  keyPrefix: string,
): readonly ReactNode[] {
  const text = normalizeProseSymbols(rawText);
  const out: ReactNode[] = [];
  let cursor = 0;
  let tokenCounter = 0;

  const pushPlain = (end: number): void => {
    if (end > cursor) {
      out.push(text.slice(cursor, end));
    }
  };

  const skipSpacesBeforeClosingParen = (nextIdx: number): number => {
    const closeSpaceMatch = /^([ \t]+)\)/u.exec(text.slice(nextIdx));
    if (closeSpaceMatch?.[1]) {
      return nextIdx + closeSpaceMatch[1].length;
    }
    return nextIdx;
  };

  /**
   * Collapses stray spaces inside surrounding parentheses (`( [[id]] )` -> `([[id]])`) and
   * wraps adjacent `(` / trailing punctuation with the wikilink button in `.ww-wikilink-wrap`
   * so opening parentheses or punctuation never orphan across line breaks.
   */
  const pushWikilinkWithGlue = (
    plainEnd: number,
    afterChipIdx: number,
    chip: JSX.Element,
    wrapKey: string,
  ): number => {
    const rawPrefix =
      plainEnd > cursor ? text.slice(cursor, plainEnd).replace(/\(\s+$/u, "(") : "";
    let prefix = rawPrefix;
    let leadingParen = "";
    if (rawPrefix.endsWith("(")) {
      prefix = rawPrefix.slice(0, -1);
      leadingParen = "(";
    }
    if (prefix.length > 0) {
      out.push(prefix);
    }

    let nextIdx = skipSpacesBeforeClosingParen(afterChipIdx);
    let trailingPunct = "";
    const trailingMatch = /^[),.;:!?]+/u.exec(text.slice(nextIdx));
    if (trailingMatch?.[0]) {
      trailingPunct = trailingMatch[0];
      nextIdx += trailingPunct.length;
    }

    if (leadingParen.length > 0 || trailingPunct.length > 0) {
      out.push(
        <span key={wrapKey} className="ww-wikilink-wrap">
          {leadingParen}
          {chip}
          {trailingPunct}
        </span>,
      );
    } else {
      out.push(chip);
    }
    return nextIdx;
  };

  let i = 0;
  while (i < text.length) {
    // 1. Inline backtick code (`...` or ``...``)
    if (text[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === "`") {
        tickLen += 1;
      }
      const delimiter = "`".repeat(tickLen);
      const closeIdx = text.indexOf(delimiter, i + tickLen);
      if (closeIdx !== -1) {
        const codeContent = text.slice(i + tickLen, closeIdx);
        // If someone wrote `[[node-id]]` wrapped in backticks inside prose, check if it's a real catalog node!
        const innerWikilink = /^\[\[([A-Za-z0-9_./:-]+)\]\]$/u.exec(codeContent.trim());
        if (innerWikilink?.[1] && ctx.catalogIndex?.has(innerWikilink[1]) && ctx.onSelectNode) {
          const k = `${keyPrefix}-cwl-${tokenCounter++}`;
          const chip = renderWikilinkChip(innerWikilink[1], ctx, k);
          cursor = pushWikilinkWithGlue(i, closeIdx + tickLen, chip, `${k}-wrap`);
          i = cursor;
          continue;
        }
        pushPlain(i);
        const isShortCode = !codeContent.includes("\n") && codeContent.length <= 24;
        const codeClassName = isShortCode
          ? "ww-prose-inline-code ww-prose-inline-code-short"
          : "ww-prose-inline-code";
        out.push(
          <code key={`${keyPrefix}-code-${tokenCounter++}`} className={codeClassName} dir="ltr">
            {codeContent}
          </code>,
        );
        cursor = closeIdx + tickLen;
        i = cursor;
        continue;
      }
    }

    // 2. [[wikilink]]
    if (text[i] === "[" && text[i + 1] === "[") {
      const closeIdx = text.indexOf("]]", i + 2);
      if (closeIdx !== -1) {
        const target = text.slice(i + 2, closeIdx).trim();
        if (target.length > 0 && !target.includes("\n")) {
          const k = `${keyPrefix}-wl-${tokenCounter++}`;
          const chip = renderWikilinkChip(target, ctx, k);
          cursor = pushWikilinkWithGlue(i, closeIdx + 2, chip, `${k}-wrap`);
          i = cursor;
          continue;
        }
      }
    }

    // 3. Standard Markdown link [label](href)
    if (text[i] === "[") {
      const closeBracket = text.indexOf("](", i + 1);
      if (closeBracket !== -1) {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen !== -1) {
          const labelText = text.slice(i + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          const localWikiId = extractWikiIdFromRelativeHref(href);
          if (localWikiId && ctx.onSelectNode) {
            const k = `${keyPrefix}-mdwl-${tokenCounter++}`;
            const chip = (
              <button
                key={k}
                type="button"
                className="ww-wikilink-chip ww-wikilink-ref"
                data-atlas-wikilink={localWikiId}
                onClick={() => ctx.onSelectNode?.(localWikiId)}
              >
                {renderRichInline(labelText, ctx, k)}
              </button>
            );
            cursor = pushWikilinkWithGlue(i, closeParen + 1, chip, `${k}-wrap`);
            i = cursor;
            continue;
          }
          pushPlain(i);
          if (SAFE_LINK_PROTOCOL.test(href)) {
            const k = `${keyPrefix}-a-${tokenCounter++}`;
            out.push(
              <a
                key={k}
                className="ww-prose-link"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {renderRichInline(labelText, ctx, k)}
              </a>,
            );
          } else {
            const k = `${keyPrefix}-span-${tokenCounter++}`;
            out.push(<span key={k}>{renderRichInline(labelText, ctx, k)}</span>);
          }
          cursor = closeParen + 1;
          i = cursor;
          continue;
        }
      }
    }

    // 4. Bold (**...**)
    if (text[i] === "*" && text[i + 1] === "*") {
      const closeBold = text.indexOf("**", i + 2);
      if (closeBold > i + 2) {
        pushPlain(i);
        const inner = text.slice(i + 2, closeBold);
        const k = `${keyPrefix}-b-${tokenCounter++}`;
        out.push(
          <strong key={k} className="ww-prose-strong">
            {renderRichInline(inner, ctx, k)}
          </strong>,
        );
        cursor = closeBold + 2;
        i = cursor;
        continue;
      }
    }

    // 5. Italic (*...*)
    if (
      text[i] === "*" &&
      text[i + 1] !== "*" &&
      text[i + 1] !== " " &&
      text[i + 1] !== undefined
    ) {
      const closeItalic = text.indexOf("*", i + 1);
      if (closeItalic > i + 1 && text[closeItalic - 1] !== " ") {
        pushPlain(i);
        const inner = text.slice(i + 1, closeItalic);
        const k = `${keyPrefix}-em-${tokenCounter++}`;
        out.push(<em key={k}>{renderRichInline(inner, ctx, k)}</em>);
        cursor = closeItalic + 1;
        i = cursor;
        continue;
      }
    }

    i += 1;
  }

  pushPlain(text.length);
  return out;
}

function renderWikilinkChip(
  targetId: string,
  ctx: InlineRenderContext,
  key: string,
): JSX.Element {
  const item = ctx.catalogIndex?.get(targetId);
  const displayTitle = resolveNodeNavTitle(targetId, ctx.catalogIndex);
  const fullTitle = resolveNodeTitle(targetId, ctx.catalogIndex);
  const summaryText =
    item?.l1Summary?.trim() || (item ? extractHumanThesis(item.l0Signature, item.title) : "");
  const cert = item ? describeCertification(item.status).label : null;
  const hoverSummary = [fullTitle, cert ? `(${cert})` : null, summaryText ? `· ${summaryText}` : null]
    .filter(Boolean)
    .join(" ");

  if (!ctx.onSelectNode) {
    return (
      <span key={key} className="ww-wikilink-chip ww-wikilink-static" title={hoverSummary}>
        {displayTitle}
      </span>
    );
  }

  return (
    <button
      key={key}
      type="button"
      className="ww-wikilink-chip ww-wikilink-ref"
      data-atlas-wikilink={targetId}
      title={hoverSummary}
      onClick={() => ctx.onSelectNode?.(targetId)}
      {...(ctx.onHoverWikilink
        ? {
            onMouseEnter: () => ctx.onHoverWikilink?.(targetId),
            onMouseLeave: () => ctx.onHoverWikilink?.(null),
            onFocus: () => ctx.onHoverWikilink?.(targetId),
            onBlur: () => ctx.onHoverWikilink?.(null),
          }
        : {})}
    >
      {displayTitle}
    </button>
  );
}

export interface RichMarkdownArticleProps {
  readonly markdown: string;
  readonly catalogIndex?: NodeTitleIndex;
  readonly onSelectNode?: (nodeId: string) => void;
  readonly onHoverWikilink?: (nodeId: string | null) => void;
  readonly highlightedAnchorId?: string | null;
  readonly stripLeadingH1?: boolean;
  /** Optional Sprint 3 slot (`WOS-39`) rendering section-anchored proposal hunks immediately below a heading. */
  readonly renderAfterHeading?: (anchorId: string, level: 1 | 2 | 3 | 4 | 5 | 6) => ReactNode;
}

export function RichMarkdownArticle({
  markdown,
  catalogIndex,
  onSelectNode,
  onHoverWikilink,
  highlightedAnchorId,
  stripLeadingH1 = true,
  renderAfterHeading,
}: RichMarkdownArticleProps): JSX.Element {
  const blocks = parseRichMarkdownBlocks(markdown, { stripLeadingH1 });
  const ctx: InlineRenderContext = {
    ...(catalogIndex ? { catalogIndex } : {}),
    ...(onSelectNode ? { onSelectNode } : {}),
    ...(onHoverWikilink ? { onHoverWikilink } : {}),
  };

  let headingOrdinal = 0;

  return (
    <div className="ww-prose" data-atlas-prose="true">
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        const nonHeadingAnchor = blockAnchorId(idx);
        const withHighlight = (baseClass: string, anchor: string): string =>
          highlightedAnchorId === anchor
            ? `${baseClass} ww-prose-section-highlight`
            : baseClass;

        switch (block.kind) {
          case "heading": {
            const anchorId = slugifySectionAnchor(block.text, headingOrdinal);
            headingOrdinal += 1;
            const content = renderRichInline(block.text, ctx, key);
            const afterSlot = renderAfterHeading ? renderAfterHeading(anchorId, block.level) : null;
            let headingEl: JSX.Element;
            if (block.level <= 2) {
              headingEl = (
                <h2
                  key={key}
                  id={anchorId}
                  dir="auto"
                  className={withHighlight("ww-prose-h2", anchorId)}
                  data-atlas-markdown-heading={block.level}
                  data-section-anchor={anchorId}
                >
                  {content}
                </h2>
              );
            } else if (block.level === 3) {
              headingEl = (
                <h3
                  key={key}
                  id={anchorId}
                  dir="auto"
                  className={withHighlight("ww-prose-h3", anchorId)}
                  data-atlas-markdown-heading={block.level}
                  data-section-anchor={anchorId}
                >
                  {content}
                </h3>
              );
            } else {
              headingEl = (
                <h4
                  key={key}
                  id={anchorId}
                  dir="auto"
                  className={withHighlight("ww-prose-h4", anchorId)}
                  data-atlas-markdown-heading={block.level}
                  data-section-anchor={anchorId}
                >
                  {content}
                </h4>
              );
            }
            if (afterSlot !== null && afterSlot !== undefined && afterSlot !== false) {
              return (
                <Fragment key={`${key}-sec-wrap`}>
                  {headingEl}
                  {afterSlot}
                </Fragment>
              );
            }
            return headingEl;
          }

          case "paragraph":
            return (
              <p
                key={key}
                id={nonHeadingAnchor}
                dir="auto"
                className={withHighlight("ww-prose-p", nonHeadingAnchor)}
                data-section-anchor={nonHeadingAnchor}
              >
                {renderRichInline(block.text, ctx, key)}
              </p>
            );

          case "list": {
            const items = block.items.map((itemText, itemIdx) => {
              const subLines = itemText.split("\n• ");
              if (subLines.length === 1) {
                return (
                  <li key={`${key}-li-${itemIdx}`} dir="auto" className="ww-prose-li">
                    {renderRichInline(itemText, ctx, `${key}-li-${itemIdx}`)}
                  </li>
                );
              }
              return (
                <li key={`${key}-li-${itemIdx}`} dir="auto" className="ww-prose-li">
                  {renderRichInline(subLines[0] ?? "", ctx, `${key}-li-${itemIdx}-head`)}
                  <div className="ww-prose-sublist">
                    {subLines.slice(1).map((sub, subIdx) => (
                      <div key={`${key}-li-${itemIdx}-sub-${subIdx}`} dir="auto" className="ww-prose-subli">
                        <span className="ww-prose-subbullet" aria-hidden="true">
                          •
                        </span>
                        <span>
                          {renderRichInline(sub, ctx, `${key}-li-${itemIdx}-sub-${subIdx}`)}
                        </span>
                      </div>
                    ))}
                  </div>
                </li>
              );
            });
            return block.ordered ? (
              <ol
                key={key}
                id={nonHeadingAnchor}
                className={withHighlight("ww-prose-ol", nonHeadingAnchor)}
                data-atlas-markdown-list="ordered"
                data-section-anchor={nonHeadingAnchor}
              >
                {items}
              </ol>
            ) : (
              <ul
                key={key}
                id={nonHeadingAnchor}
                className={withHighlight("ww-prose-ul", nonHeadingAnchor)}
                data-atlas-markdown-list="unordered"
                data-section-anchor={nonHeadingAnchor}
              >
                {items}
              </ul>
            );
          }

          case "quote":
            return (
              <blockquote key={key} dir="auto" className="ww-prose-quote">
                {block.lines.map((line, lIdx) => (
                  <p key={`${key}-q-${lIdx}`} dir="auto" className="ww-prose-quote-line">
                    {renderRichInline(line, ctx, `${key}-q-${lIdx}`)}
                  </p>
                ))}
              </blockquote>
            );

          case "code":
            return (
              <div key={key} dir="ltr" className="ww-prose-code-block">
                {block.language.length > 0 ? (
                  <div className="ww-prose-code-header">{block.language}</div>
                ) : null}
                <pre className="ww-prose-pre" dir="ltr" data-atlas-markdown-code={block.language}>
                  <code>{block.text}</code>
                </pre>
              </div>
            );

          case "table":
            return (
              <div key={key} className="ww-prose-table-wrap">
                <table className="ww-prose-table">
                  <thead>
                    <tr>
                      {block.headers.map((hdr, colIdx) => (
                        <th
                          key={`${key}-th-${colIdx}`}
                          dir="auto"
                          style={
                            block.alignments[colIdx]
                              ? { textAlign: block.alignments[colIdx] }
                              : undefined
                          }
                        >
                          {renderRichInline(hdr, ctx, `${key}-th-${colIdx}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`}>
                        {row.map((cell, colIdx) => (
                          <td
                            key={`${key}-td-${rIdx}-${colIdx}`}
                            dir="auto"
                            style={
                              block.alignments[colIdx]
                                ? { textAlign: block.alignments[colIdx] }
                                : undefined
                            }
                          >
                            {renderRichInline(cell, ctx, `${key}-td-${rIdx}-${colIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case "divider":
            return <hr key={key} className="ww-prose-hr" />;
        }
      })}
    </div>
  );
}
