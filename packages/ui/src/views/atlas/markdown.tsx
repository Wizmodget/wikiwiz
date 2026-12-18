/**
 * Tactile Reader (`atlas`) Typographic Article & Live-Preview Markdown Adapter (`WOS-22`, `WOS-27`).
 *
 * Delegates prose rendering to `RichMarkdownArticle` (`src/client/design-system/markdown.tsx`)
 * so `Read` articles and the Governed Editor's Live Preview share identical `68ch` typography,
 * GFM `<table>` rendering, inline formatting, math symbol normalization, leading `# H1`
 * deduplication, `highlightedAnchorId` section-jump pulses, and `[[wikilink]]` Margin Peek hooks.
 */

import type { JSX, ReactNode } from "react";
import type { NodeTitleIndex } from "../../contracts.js";
import { normalizeProseSymbols, RichMarkdownArticle } from "../../design-system/index.js";

const YAML_FRONTMATTER_BLOCK = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;
const LEADING_H1_LINE = /^\s*#\s+(.+?)\s*$/mu;

export interface MarkdownPreviewSlice {
  /** Stripped prose body with any leading YAML frontmatter fence removed. */
  readonly body: string;
  /** Extracted `# H1` title from the prose body when present, for live preview headers. */
  readonly headingTitle: string | null;
}

/**
 * Strips leading `--- ... ---` YAML frontmatter from raw canonical Markdown so the Governed
 * Editor's Live Rich Preview never leaks raw frontmatter keys above rendered prose.
 */
export function extractMarkdownPreviewSlice(rawMarkdown: string): MarkdownPreviewSlice {
  const stripped = rawMarkdown.replace(YAML_FRONTMATTER_BLOCK, "").trimStart();
  const h1Match = LEADING_H1_LINE.exec(stripped);
  return {
    body: stripped,
    headingTitle: h1Match?.[1]?.trim() ?? null,
  };
}

/**
 * Formats inline code (`` `...` ``) and bold (`**...**`) inside article `<h1>` / `<h2>`
 * headlines so titles like ``Browser `./client` Bundles`` render cleanly without raw backticks.
 */
export function renderHeadlineInline(rawHeadline: string, keyPrefix = "hl"): readonly ReactNode[] {
  const normalized = normalizeProseSymbols(rawHeadline).replace(/\*\*([^*]+)\*\*/gu, "$1");
  const out: ReactNode[] = [];
  let cursor = 0;
  let tokenIdx = 0;
  const codePattern = /`([^`]+)`/gu;
  let match = codePattern.exec(normalized);
  while (match !== null) {
    if (match.index > cursor) {
      out.push(normalized.slice(cursor, match.index));
    }
    out.push(
      <code key={`${keyPrefix}-c-${tokenIdx++}`} className="ww-atlas-headline-code">
        {match[1]}
      </code>,
    );
    cursor = match.index + match[0].length;
    match = codePattern.exec(normalized);
  }
  if (cursor < normalized.length) {
    out.push(normalized.slice(cursor));
  }
  return out.length > 0 ? out : [normalized];
}

export interface AtlasMarkdownProseProps {
  readonly body: string;
  readonly catalogIndex?: NodeTitleIndex;
  readonly onSelectNode?: (nodeId: string) => void;
  readonly onHoverWikilink?: (nodeId: string | null) => void;
  readonly highlightedAnchorId?: string | null;
  readonly stripLeadingH1?: boolean;
  readonly renderAfterHeading?: (anchorId: string, level: 1 | 2 | 3 | 4 | 5 | 6) => ReactNode;
}

export function AtlasMarkdownProse({
  body,
  catalogIndex,
  onSelectNode,
  onHoverWikilink,
  highlightedAnchorId,
  stripLeadingH1 = true,
  renderAfterHeading,
}: AtlasMarkdownProseProps): JSX.Element {
  return (
    <RichMarkdownArticle
      markdown={body}
      {...(catalogIndex ? { catalogIndex } : {})}
      {...(onSelectNode ? { onSelectNode } : {})}
      {...(onHoverWikilink ? { onHoverWikilink } : {})}
      {...(highlightedAnchorId !== undefined ? { highlightedAnchorId } : {})}
      {...(renderAfterHeading ? { renderAfterHeading } : {})}
      stripLeadingH1={stripLeadingH1}
    />
  );
}
