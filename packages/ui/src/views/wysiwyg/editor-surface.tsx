/**
 * Interactive Visual Block & Inline Editor (`D006`, `WOS-38`).
 *
 * A zero-dependency, AST-backed rich-text surface over the locked `WysiwygBlock` union:
 *
 * - **Sticky formatting bar:** `H2`, `H3`, **Bold** (`⌘B`), *Italic* (`⌘I`), `Code` (`⌘E`),
 *   bullet list, numbered list, quote, code block, table (`+ Row` / `+ Column` / editable cells),
 *   and link.
 * - **`/` block menu** on empty paragraphs and a **`[[` filterable wikilink popover** that inserts
 *   human-titled `[[node-id]]` pills from `catalogItems` / `catalogIndex`.
 * - **Calm live-preview editing:** the focused block shows its inline Markdown source; every other
 *   block renders fully formatted prose at the `68ch` measure, so the page never looks like a
 *   `<textarea>` and never shows a raw `---` frontmatter fence.
 *
 * `<WysiwygBodyEditor />` is exported for proposal draft editing (`WOS-40`).
 */

import {
  type ChangeEvent,
  type JSX,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CustomDropdown,
  type CustomDropdownOption,
  isImeComposingEvent,
} from "../../design-system/index.js";
import type { WikiWizTranslateFn } from "../../contracts.js";
import type { NodeCatalogItem } from "../../contracts.js";
import type { NodeTitleIndex } from "../../contracts.js";
import type {
  WysiwygBlock,
  WysiwygBodyEditorProps,
  WysiwygCalloutTone,
  WysiwygDocumentProperties,
  WysiwygEditorProps,
  WysiwygEditorViewMode,
  WysiwygInlineSpan,
  WysiwygListItem,
  WysiwygTableAlignment,
} from "../../contracts.js";
import {
  applyInlineMarker,
  createParagraphBlock,
  nextWysiwygBlockId,
  parseInlineSpans,
  parseMarkdownBlocks,
  parseMarkdownToDocumentModel,
  serializeBlocksToMarkdown,
  serializeDocumentModelToMarkdown,
  serializeInlineSpans,
  spansToPlainText,
} from "./markdown-ast.js";
import type { WysiwygInlineMarker } from "./markdown-ast.js";
import { WysiwygPropertiesBar } from "./properties-bar.js";
import { mountWysiwygStyles } from "./styles.js";
import { wysiwygText } from "./text.js";
import { resolveNodeTitle } from "../../design-system/index.js";

// ============================================================================
// Editable inline units (one textarea per addressable inline run)
// ============================================================================

const UNIT_SEPARATOR = "::";

function unitKey(kind: string, blockId: string, suffix?: number | string): string {
  return [kind, blockId, ...(suffix === undefined ? [] : [String(suffix)])].join(UNIT_SEPARATOR);
}

interface UnitParts {
  readonly kind: string;
  readonly blockId: string;
  readonly suffix: string | null;
}

function splitUnitKey(key: string): UnitParts | null {
  const [kind, blockId, suffix] = key.split(UNIT_SEPARATOR);
  if (kind === undefined || blockId === undefined) {
    return null;
  }
  return { kind, blockId, suffix: suffix ?? null };
}

interface CaretState {
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

function listItemsOf(block: WysiwygBlock): readonly WysiwygListItem[] | null {
  return block.kind === "bullet-list" || block.kind === "ordered-list" ? block.items : null;
}

function plainTextOfBlock(block: WysiwygBlock): string {
  const items = listItemsOf(block);
  if (items !== null) {
    return items.map((item) => spansToPlainText(item.children)).join("\n");
  }
  switch (block.kind) {
    case "heading":
    case "paragraph":
      return spansToPlainText(block.children);
    case "blockquote":
    case "callout":
      return block.lines.map((line) => spansToPlainText(line)).join("\n");
    case "code-block":
      return block.code;
    case "table":
      return block.headers.map((cell) => spansToPlainText(cell)).join(" ");
    default:
      return "";
  }
}

function findBlock(blocks: readonly WysiwygBlock[], blockId: string): WysiwygBlock | null {
  for (const block of blocks) {
    if (block.id === blockId) {
      return block;
    }
    const items = listItemsOf(block);
    if (items !== null) {
      for (const item of items) {
        if (item.subBlocks !== undefined) {
          const nested = findBlock(item.subBlocks, blockId);
          if (nested !== null) {
            return nested;
          }
        }
      }
    }
  }
  return null;
}

/** Replaces the spans of one addressable inline run, returning a new immutable block list. */
export function replaceInlineUnit(
  blocks: readonly WysiwygBlock[],
  key: string,
  spans: readonly WysiwygInlineSpan[],
): readonly WysiwygBlock[] {
  const parts = splitUnitKey(key);
  if (parts === null) {
    return blocks;
  }
  const mapBlocks = (list: readonly WysiwygBlock[]): readonly WysiwygBlock[] =>
    list.map((block) => {
      const items = listItemsOf(block);
      if (items !== null) {
        const nextItems = items.map((item) => {
          if (
            parts.kind === "item" &&
            block.id === parts.blockId &&
            item.id === parts.suffix
          ) {
            return { ...item, children: spans };
          }
          if (item.subBlocks === undefined) {
            return item;
          }
          const nextSubBlocks = mapBlocks(item.subBlocks);
          return nextSubBlocks === item.subBlocks ? item : { ...item, subBlocks: nextSubBlocks };
        });
        return block.id === parts.blockId || nextItems !== items
          ? ({ ...block, items: nextItems } as WysiwygBlock)
          : block;
      }

      if (block.id !== parts.blockId) {
        return block;
      }

      if (parts.kind === "paragraph" && block.kind === "paragraph") {
        return { ...block, children: spans };
      }
      if (parts.kind === "heading" && block.kind === "heading") {
        return { ...block, children: spans };
      }
      if (block.kind === "blockquote") {
        const lineIndex = parts.kind === "quote" ? Number(parts.suffix ?? "-1") : -1;
        if (lineIndex >= 0 && lineIndex < block.lines.length) {
          const lines = block.lines.map((line, index) => (index === lineIndex ? spans : line));
          return { ...block, lines };
        }
        return block;
      }
      if (block.kind === "callout") {
        if (parts.kind === "callout-title") {
          return { ...block, title: spans };
        }
        const lineIndex = parts.kind === "callout-body" ? Number(parts.suffix ?? "-1") : -1;
        if (lineIndex >= 0 && lineIndex < block.lines.length) {
          const lines = block.lines.map((line, index) => (index === lineIndex ? spans : line));
          return { ...block, lines };
        }
      }
      return block;
    });

  return mapBlocks(blocks);
}

function replaceBlockInList(
  blocks: readonly WysiwygBlock[],
  blockId: string,
  nextBlock: WysiwygBlock,
): readonly WysiwygBlock[] {
  return blocks.map((block) => {
    if (block.id === blockId) {
      return nextBlock;
    }
    const items = listItemsOf(block);
    if (items === null) {
      return block;
    }
    let changed = false;
    const nextItems = items.map((item) => {
      if (item.subBlocks === undefined) {
        return item;
      }
      const nextSubBlocks = replaceBlockInList(item.subBlocks, blockId, nextBlock);
      if (nextSubBlocks === item.subBlocks) {
        return item;
      }
      changed = true;
      return { ...item, subBlocks: nextSubBlocks };
    });
    return changed ? ({ ...block, items: nextItems } as WysiwygBlock) : block;
  });
}

// ============================================================================
// Inline rendering
// ============================================================================

interface InlineTextProps {
  readonly spans: readonly WysiwygInlineSpan[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly keyPrefix: string;
}

function wikilinkLabel(nodeId: string, catalogIndex?: NodeTitleIndex): string {
  const item = catalogIndex?.get(nodeId);
  return item?.navTitle ?? resolveNodeTitle(nodeId, catalogIndex);
}

export function WysiwygInlineText({
  spans,
  catalogIndex,
  keyPrefix,
}: InlineTextProps): JSX.Element {
  return (
    <>
      {spans.map((span, index) => {
        const key = `${keyPrefix}-${index}`;
        switch (span.kind) {
          case "text":
            return <span key={key}>{span.text}</span>;
          case "bold":
            return (
              <strong key={key}>
                <WysiwygInlineText
                  spans={span.children}
                  {...(catalogIndex ? { catalogIndex } : {})}
                  keyPrefix={key}
                />
              </strong>
            );
          case "italic":
            return (
              <em key={key}>
                <WysiwygInlineText
                  spans={span.children}
                  {...(catalogIndex ? { catalogIndex } : {})}
                  keyPrefix={key}
                />
              </em>
            );
          case "code":
            return (
              <code key={key} className="ww-wy-inline-code">
                {span.code}
              </code>
            );
          case "link":
            return (
              <a key={key} className="ww-wy-inline-link" href={span.href}>
                <WysiwygInlineText
                  spans={span.children}
                  {...(catalogIndex ? { catalogIndex } : {})}
                  keyPrefix={key}
                />
              </a>
            );
          case "wikilink":
            return (
              <span
                key={key}
                className="ww-wy-wikilink"
                data-wysiwyg-wikilink={span.targetNodeId}
                title={span.targetNodeId}
              >
                {span.displayLabel ?? wikilinkLabel(span.targetNodeId, catalogIndex)}
              </span>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

// ============================================================================
// Formatting bar
// ============================================================================

export type WysiwygFormatAction =
  | "heading-2"
  | "heading-3"
  | "body-text"
  | "bold"
  | "italic"
  | "code"
  | "bullet-list"
  | "ordered-list"
  | "quote"
  | "code-block"
  | "table"
  | "link"
  | "divider"
  | "callout";

interface FormattingBarProps {
  readonly activeBlock: WysiwygBlock | null;
  readonly readOnly: boolean;
  readonly linkOpen: boolean;
  readonly onAction: (action: WysiwygFormatAction) => void;
  readonly t?: WikiWizTranslateFn;
}

function WysiwygFormattingBar({
  activeBlock,
  readOnly,
  linkOpen,
  onAction,
  t,
}: FormattingBarProps): JSX.Element {
  const pressed = (action: WysiwygFormatAction): "true" | "false" => {
    if (activeBlock === null) {
      return "false";
    }
    switch (action) {
      case "heading-2":
        return activeBlock.kind === "heading" && activeBlock.level === 2 ? "true" : "false";
      case "heading-3":
        return activeBlock.kind === "heading" && activeBlock.level === 3 ? "true" : "false";
      case "bullet-list":
        return activeBlock.kind === "bullet-list" ? "true" : "false";
      case "ordered-list":
        return activeBlock.kind === "ordered-list" ? "true" : "false";
      case "quote":
        return activeBlock.kind === "blockquote" ? "true" : "false";
      case "code-block":
        return activeBlock.kind === "code-block" ? "true" : "false";
      case "table":
        return activeBlock.kind === "table" ? "true" : "false";
      case "callout":
        return activeBlock.kind === "callout" ? "true" : "false";
      case "divider":
        return activeBlock.kind === "thematic-break" ? "true" : "false";
      default:
        return "false";
    }
  };

  interface FormatTool {
    readonly action: WysiwygFormatAction;
    readonly content: JSX.Element | string;
    readonly title: string;
    readonly className?: string;
    readonly sepBefore?: boolean;
  }

  const iconProps = {
    viewBox: "0 0 16 16",
    width: "14",
    height: "14",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.5",
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": "true" as const,
  };

  const tools: readonly FormatTool[] = [
    { action: "heading-2", content: wysiwygText(t, "formatH2"), title: wysiwygText(t, "formatH2Label") },
    { action: "heading-3", content: wysiwygText(t, "formatH3"), title: wysiwygText(t, "formatH3Label") },
    {
      action: "bold",
      content: "B",
      title: wysiwygText(t, "formatBold"),
      className: "ww-wy-tool-strong",
    },
    {
      action: "italic",
      content: "I",
      title: wysiwygText(t, "formatItalic"),
      className: "ww-wy-tool-em",
    },
    {
      action: "code",
      content: (
        <svg {...iconProps}>
          <path d="M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3" />
        </svg>
      ),
      title: wysiwygText(t, "formatCode"),
    },
    {
      action: "bullet-list",
      sepBefore: true,
      content: (
        <svg {...iconProps}>
          <circle cx="3" cy="4.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="3" cy="8" r="1" fill="currentColor" stroke="none" />
          <circle cx="3" cy="11.5" r="1" fill="currentColor" stroke="none" />
          <path d="M6.5 4.5h7M6.5 8h7M6.5 11.5h7" />
        </svg>
      ),
      title: wysiwygText(t, "formatBulletList"),
    },
    {
      action: "ordered-list",
      content: (
        <svg {...iconProps}>
          <path d="M2.5 4h1v2.5M2.2 9.5h1.8l-1.8 2h1.8M6.5 4.5h7M6.5 8h7M6.5 11.5h7" />
        </svg>
      ),
      title: wysiwygText(t, "formatOrderedList"),
    },
    {
      action: "quote",
      content: (
        <svg {...iconProps}>
          <path d="M3 4v8M6.5 5.5h6.5M6.5 8.5h5M6.5 11.5h3.5" />
        </svg>
      ),
      title: wysiwygText(t, "formatQuote"),
    },
    {
      action: "code-block",
      content: (
        <svg {...iconProps}>
          <rect x="2" y="2.5" width="12" height="11" rx="2" />
          <path d="M6 6.2 4.3 8 6 9.8M10 6.2 11.7 8 10 9.8" />
        </svg>
      ),
      title: wysiwygText(t, "formatCodeBlock"),
    },
    {
      action: "table",
      content: (
        <svg {...iconProps}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
          <path d="M2 6.2h12M2 9.8h12M6.5 2.5v11" />
        </svg>
      ),
      title: wysiwygText(t, "formatTable"),
    },
    {
      action: "link",
      content: (
        <svg {...iconProps}>
          <path d="M6.5 9.5a3 3 0 0 0 4.2.3l1.6-1.6a3 3 0 0 0-4.2-4.2l-.9.9" />
          <path d="M9.5 6.5a3 3 0 0 0-4.2-.3L3.7 7.8a3 3 0 0 0 4.2 4.2l.9-.9" />
        </svg>
      ),
      title: wysiwygText(t, "formatLink"),
    },
  ];

  return (
    <div
      className="ww-wy-toolbar"
      data-wysiwyg-toolbar="true"
      role="toolbar"
      aria-label={wysiwygText(t, "toolbarLabel")}
    >
      {tools.map((tool) => (
        <span key={tool.action} className="ww-wy-tool-slot">
          {tool.sepBefore ? <span className="ww-wy-tool-sep" aria-hidden="true" /> : null}
          <button
            type="button"
            className={`ww-wy-tool${tool.className !== undefined ? ` ${tool.className}` : ""}`}
            data-wysiwyg-action={tool.action}
            aria-label={tool.title}
            title={tool.title}
            aria-pressed={linkOpen && tool.action === "link" ? "true" : pressed(tool.action)}
            disabled={readOnly}
            onClick={() => onAction(tool.action)}
          >
            {tool.content}
          </button>
        </span>
      ))}
    </div>
  );
}

// ============================================================================
// Block insert menu (slash) & wikilink picker
// ============================================================================

export type WysiwygInsertKind =
  | "paragraph"
  | "heading-2"
  | "heading-3"
  | "bullet-list"
  | "ordered-list"
  | "quote"
  | "code-block"
  | "table"
  | "divider"
  | "callout";

interface BlockMenuProps {
  readonly query: string;
  readonly onQueryChange: (next: string) => void;
  readonly onInsert: (kind: WysiwygInsertKind) => void;
  readonly t?: WikiWizTranslateFn;
}

type BlockMenuItem = {
  readonly kind: WysiwygInsertKind;
  readonly key:
    | "blockText"
    | "formatH2"
    | "formatH3"
    | "formatBulletList"
    | "formatOrderedList"
    | "formatQuote"
    | "formatCodeBlock"
    | "formatTable"
    | "formatCallout"
    | "formatDivider";
};

const BLOCK_MENU_ITEMS: readonly BlockMenuItem[] = [
  { kind: "paragraph", key: "blockText" },
  { kind: "heading-2", key: "formatH2" },
  { kind: "heading-3", key: "formatH3" },
  { kind: "bullet-list", key: "formatBulletList" },
  { kind: "ordered-list", key: "formatOrderedList" },
  { kind: "quote", key: "formatQuote" },
  { kind: "code-block", key: "formatCodeBlock" },
  { kind: "table", key: "formatTable" },
  { kind: "callout", key: "formatCallout" },
  { kind: "divider", key: "formatDivider" },
];

function WysiwygBlockMenu({
  query,
  onQueryChange,
  onInsert,
  t,
}: BlockMenuProps): JSX.Element {
  const needle = query.trim().toLowerCase();
  const matches = BLOCK_MENU_ITEMS.filter((item) => {
    const label = wysiwygText(t, item.key).toLowerCase();
    return needle.length === 0 || label.includes(needle);
  });

  return (
    <div className="ww-wy-menu" data-wysiwyg-menu="slash" role="menu">
      <span className="ww-wy-menu-title">{wysiwygText(t, "blockMenuTitle")}</span>
      <input
        className="ww-wy-menu-search"
        data-wysiwyg-field="block-query"
        aria-label={wysiwygText(t, "blockMenuLabel")}
        placeholder={wysiwygText(t, "blockMenuTitle")}
        value={query}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
      />
      {matches.length === 0 ? (
        <span className="ww-wy-menu-empty">{wysiwygText(t, "blockMenuEmpty")}</span>
      ) : (
        matches.map((item) => (
          <button
            key={item.kind}
            type="button"
            className="ww-wy-menu-item"
            data-wysiwyg-insert={item.kind}
            role="menuitem"
            onClick={() => onInsert(item.kind)}
          >
            {wysiwygText(t, item.key)}
          </button>
        ))
      )}
    </div>
  );
}

interface WikilinkMenuProps {
  readonly query: string;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly onQueryChange: (next: string) => void;
  readonly onPick: (nodeId: string) => void;
  readonly t?: WikiWizTranslateFn;
}

function WysiwygWikilinkMenu({
  query,
  catalogItems,
  catalogIndex,
  onQueryChange,
  onPick,
  t,
}: WikilinkMenuProps): JSX.Element {
  const needle = query.trim().toLowerCase();
  const candidates = useMemo(() => {
    const pool: readonly NodeCatalogItem[] =
      catalogItems ??
      (catalogIndex !== undefined ? [...catalogIndex.values()] : []);
    const filtered = pool.filter((item) => {
      if (needle.length === 0) {
        return true;
      }
      const haystack = [item.id, item.title, item.navTitle ?? "", item.topic ?? ""]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
    return filtered.slice(0, 8);
  }, [catalogItems, catalogIndex, needle]);

  return (
    <div className="ww-wy-menu" data-wysiwyg-menu="wikilink" role="menu">
      <span className="ww-wy-menu-title">{wysiwygText(t, "wikilinkMenuTitle")}</span>
      <input
        className="ww-wy-menu-search"
        data-wysiwyg-field="wikilink-query"
        aria-label={wysiwygText(t, "wikilinkMenuLabel")}
        placeholder={wysiwygText(t, "wikilinkMenuTitle")}
        value={query}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
      />
      {candidates.length === 0 ? (
        <span className="ww-wy-menu-empty">{wysiwygText(t, "wikilinkMenuEmpty")}</span>
      ) : (
        candidates.map((item) => (
          <button
            key={item.id}
            type="button"
            className="ww-wy-menu-item"
            data-wysiwyg-wikilink-option={item.id}
            role="menuitem"
            onClick={() => onPick(item.id)}
          >
            <span>{item.navTitle ?? resolveNodeTitle(item.id, catalogIndex)}</span>
            <span className="ww-wy-menu-meta">{item.id}</span>
          </button>
        ))
      )}
    </div>
  );
}

// ============================================================================
// Body editor
// ============================================================================

function asHeading(block: WysiwygBlock, level: 2 | 3): WysiwygBlock {
  if (block.kind === "heading") {
    // Pressing the same heading level again returns the block to plain body text.
    return block.level === level ? asParagraph(block) : { ...block, level };
  }
  if (block.kind === "paragraph") {
    return { id: block.id, kind: "heading", level, children: block.children };
  }
  return { id: block.id, kind: "heading", level, children: [] };
}

function asParagraph(block: WysiwygBlock): WysiwygBlock {
  if (block.kind === "paragraph") {
    return block;
  }
  if (block.kind === "heading") {
    return { id: block.id, kind: "paragraph", children: block.children };
  }
  return { id: block.id, kind: "paragraph", children: [] };
}

function asList(
  block: WysiwygBlock,
  kind: "bullet-list" | "ordered-list",
  nextId: string,
): WysiwygBlock {
  if (block.kind === kind) {
    return asParagraph(block);
  }
  const existingItems = listItemsOf(block);
  const items: readonly WysiwygListItem[] =
    existingItems !== null && existingItems.length > 0
      ? existingItems
      : [{ id: nextId, children: block.kind === "paragraph" || block.kind === "heading" ? block.children : [] }];
  return kind === "bullet-list"
    ? { id: block.id, kind, marker: "-", items }
    : { id: block.id, kind, items };
}

function asQuote(block: WysiwygBlock): WysiwygBlock {
  if (block.kind === "blockquote") {
    return asParagraph(block);
  }
  const text =
    block.kind === "paragraph" || block.kind === "heading" ? block.children : [];
  return { id: block.id, kind: "blockquote", lines: [text] };
}

function asCodeBlock(block: WysiwygBlock): WysiwygBlock {
  if (block.kind === "code-block") {
    return asParagraph(block);
  }
  const code =
    block.kind === "paragraph" || block.kind === "heading"
      ? serializeInlineSpans(block.children)
      : "";
  return { id: block.id, kind: "code-block", language: "", code, fence: "```" };
}

function asCallout(block: WysiwygBlock): WysiwygBlock {
  if (block.kind === "callout") {
    return asParagraph(block);
  }
  const text = block.kind === "paragraph" || block.kind === "heading" ? block.children : [];
  return { id: block.id, kind: "callout", tone: "note", lines: [text] };
}

function asTable(block: WysiwygBlock): WysiwygBlock {
  if (block.kind === "table") {
    return asParagraph(block);
  }
  return {
    id: block.id,
    kind: "table",
    alignments: ["left", "left"],
    headers: [[], []],
    rows: [[[], []]],
  };
}

function emptyCellSpans(): readonly WysiwygInlineSpan[] {
  return [];
}

const CALLOUT_TONE_OPTIONS: readonly CustomDropdownOption<WysiwygCalloutTone>[] = [
  { value: "note", label: "Note" },
  { value: "tip", label: "Tip" },
  { value: "important", label: "Important" },
  { value: "warning", label: "Warning" },
  { value: "caution", label: "Caution" },
];

const TABLE_ALIGNMENT_CYCLE: readonly WysiwygTableAlignment[] = [
  "none",
  "left",
  "center",
  "right",
];

export function WysiwygBodyEditor(props: WysiwygBodyEditorProps): JSX.Element {
  const {
    blocks: blocksProp,
    onChangeBlocks,
    markdown,
    onChangeMarkdown,
    catalogItems,
    catalogIndex,
    focusPassage = null,
    readOnly = false,
    placeholder,
    t,
  } = props;

  const incoming = useMemo(() => {
    if (typeof markdown === "string") {
      return markdown;
    }
    return blocksProp !== undefined ? serializeBlocksToMarkdown(blocksProp) : "";
  }, [markdown, blocksProp]);

  const [blocks, setBlocks] = useState<readonly WysiwygBlock[]>(() =>
    blocksProp !== undefined ? blocksProp : parseMarkdownBlocks(incoming),
  );
  const lastEmitted = useRef<string>(incoming);
  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
  const [focusedCellKey, setFocusedCellKey] = useState<string | null>(null);
  const [caret, setCaret] = useState<CaretState | null>(null);
  const [slashBlockId, setSlashBlockId] = useState<string | null>(null);
  const [slashQuery, setSlashQuery] = useState<string>("");
  const [wikilinkState, setWikilinkState] = useState<{
    readonly key: string;
    readonly tokenStart: number;
    readonly query: string;
  } | null>(null);
  const [linkOpen, setLinkOpen] = useState<boolean>(false);
  const [linkHref, setLinkHref] = useState<string>("");
  const focusApplied = useRef<string | null>(null);

  useEffect(() => mountWysiwygStyles(), []);

  useEffect(() => {
    if (incoming === lastEmitted.current) {
      return;
    }
    lastEmitted.current = incoming;
    setBlocks(parseMarkdownBlocks(incoming));
  }, [incoming]);

  useEffect(() => {
    if (focusPassage === null || focusPassage.trim().length === 0) {
      return;
    }
    if (focusApplied.current === focusPassage) {
      return;
    }
    const needle = focusPassage.trim();
    const match = blocks.find((block) => plainTextOfBlock(block).includes(needle));
    if (match === undefined) {
      return;
    }
    focusApplied.current = focusPassage;
    setFocusedBlockId(match.id);
  }, [focusPassage, blocks]);

  const commit = (next: readonly WysiwygBlock[]): void => {
    const nextMarkdown = serializeBlocksToMarkdown(next);
    lastEmitted.current = nextMarkdown;
    setBlocks(next);
    onChangeBlocks?.(next);
    onChangeMarkdown?.(nextMarkdown);
  };

  const activeBlock = focusedBlockId === null ? null : findBlock(blocks, focusedBlockId);

  const updateBlock = (blockId: string, nextBlock: WysiwygBlock): void => {
    commit(replaceBlockInList(blocks, blockId, nextBlock));
  };

  const unitValue = (key: string): string => {
    const parts = splitUnitKey(key);
    if (parts === null) {
      return "";
    }
    const block = findBlock(blocks, parts.blockId);
    if (block === null) {
      return "";
    }
    const items = listItemsOf(block);
    if (items !== null && parts.kind === "item") {
      const item = items.find((candidate) => candidate.id === parts.suffix);
      return item === undefined ? "" : serializeInlineSpans(item.children);
    }
    if (block.kind === "paragraph" || block.kind === "heading") {
      return serializeInlineSpans(block.children);
    }
    if (block.kind === "blockquote") {
      const index = Number(parts.suffix ?? "-1");
      return serializeInlineSpans(block.lines[index] ?? []);
    }
    if (block.kind === "callout") {
      if (parts.kind === "callout-title") {
        return serializeInlineSpans(block.title ?? []);
      }
      const index = Number(parts.suffix ?? "-1");
      return serializeInlineSpans(block.lines[index] ?? []);
    }
    return "";
  };

  const applyCaretEdit = (key: string, edit: { value: string; selectionStart: number; selectionEnd: number }): void => {
    const parts = splitUnitKey(key);
    if (parts === null) {
      return;
    }
    commit(replaceInlineUnit(blocks, key, parseInlineSpans(edit.value)));
    setCaret({ key, start: edit.selectionStart, end: edit.selectionEnd });
  };

  const applyMarkerToFocused = (marker: WysiwygInlineMarker): void => {
    if (caret === null) {
      return;
    }
    const value = unitValue(caret.key);
    const edit = applyInlineMarker(value, caret.start, caret.end, marker);
    applyCaretEdit(caret.key, edit);
  };

  const handleUnitChange = (event: ChangeEvent<HTMLTextAreaElement>, key: string): void => {
    const value = event.currentTarget.value;
    const selectionStart = event.currentTarget.selectionStart ?? value.length;
    const selectionEnd = event.currentTarget.selectionEnd ?? selectionStart;
    commit(replaceInlineUnit(blocks, key, parseInlineSpans(value)));
    setCaret({ key, start: selectionStart, end: selectionEnd });

    const beforeCaret = value.slice(0, selectionStart);
    const tokenStart = beforeCaret.lastIndexOf("[[");
    if (tokenStart !== -1 && !beforeCaret.slice(tokenStart).includes("]]")) {
      setWikilinkState({ key, tokenStart, query: beforeCaret.slice(tokenStart + 2) });
    } else if (wikilinkState !== null && wikilinkState.key === key) {
      setWikilinkState(null);
    }

    const slashEligible =
      key.startsWith("paragraph") || key.startsWith("heading");
    if (slashEligible && value.startsWith("/") && !value.includes("\n")) {
      setSlashBlockId(key.split(UNIT_SEPARATOR)[1] ?? null);
      setSlashQuery(value.slice(1));
    } else if (slashBlockId !== null) {
      setSlashBlockId(null);
    }
  };

  const handleUnitKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, key: string): void => {
    if (isImeComposingEvent(event)) {
      return;
    }
    const modifier = event.metaKey || event.ctrlKey;
    if (modifier) {
      const lower = event.key.toLowerCase();
      const marker: WysiwygInlineMarker | null =
        lower === "b" ? "bold" : lower === "i" ? "italic" : lower === "e" ? "code" : null;
      if (marker !== null) {
        event.preventDefault?.();
        const value = unitValue(key);
        const start = event.currentTarget.selectionStart ?? 0;
        const end = event.currentTarget.selectionEnd ?? start;
        applyCaretEdit(key, applyInlineMarker(value, start, end, marker));
      }
    }
  };

  const insertParagraph = (): void => {
    const nextId = nextWysiwygBlockId(blocks);
    const nextBlock = createParagraphBlock(nextId);
    commit([...blocks, nextBlock]);
    setFocusedBlockId(nextId);
  };

  const applyFormat = (action: WysiwygFormatAction): void => {
    if (action === "bold" || action === "italic" || action === "code") {
      applyMarkerToFocused(action);
      return;
    }
    if (action === "link") {
      setLinkOpen((current) => !current);
      return;
    }
    if (action === "divider") {
      const nextId = nextWysiwygBlockId(blocks);
      commit([...blocks, { id: nextId, kind: "thematic-break" }]);
      return;
    }
    if (action === "table") {
      const nextId = nextWysiwygBlockId(blocks);
      commit([...blocks, asTable(createParagraphBlock(nextId))]);
      return;
    }

    const target = activeBlock;
    const base = target ?? createParagraphBlock(nextWysiwygBlockId(blocks));
    let nextBlock: WysiwygBlock;
    switch (action) {
      case "heading-2":
        nextBlock = asHeading(base, 2);
        break;
      case "heading-3":
        nextBlock = asHeading(base, 3);
        break;
      case "body-text":
        nextBlock = asParagraph(base);
        break;
      case "bullet-list":
        nextBlock = asList(base, "bullet-list", nextWysiwygBlockId(blocks));
        break;
      case "ordered-list":
        nextBlock = asList(base, "ordered-list", nextWysiwygBlockId(blocks));
        break;
      case "quote":
        nextBlock = asQuote(base);
        break;
      case "callout":
        nextBlock = asCallout(base);
        break;
      case "code-block":
        nextBlock = asCodeBlock(base);
        break;
      default:
        return;
    }

    if (target === null) {
      commit([...blocks, nextBlock]);
      setFocusedBlockId(nextBlock.id);
      return;
    }
    updateBlock(target.id, nextBlock);
  };

  const insertBlockAs = (kind: WysiwygInsertKind): void => {
    const targetId = slashBlockId ?? focusedBlockId;
    setSlashBlockId(null);
    setSlashQuery("");
    if (kind === "divider" || kind === "table") {
      const nextId = nextWysiwygBlockId(blocks);
      const fresh = asTable(createParagraphBlock(nextId));
      commit([...blocks, kind === "table" ? fresh : { id: nextId, kind: "thematic-break" }]);
      setFocusedBlockId(nextId);
      return;
    }
    const base =
      targetId === null
        ? createParagraphBlock(nextWysiwygBlockId(blocks))
        : (findBlock(blocks, targetId) ?? createParagraphBlock(nextWysiwygBlockId(blocks)));
    const nextId = nextWysiwygBlockId(blocks);
    const nextBlock =
      kind === "paragraph"
        ? asParagraph({ ...base, id: base.id })
        : kind === "heading-2"
          ? asHeading({ ...base, id: base.id }, 2)
          : kind === "heading-3"
            ? asHeading({ ...base, id: base.id }, 3)
            : kind === "bullet-list"
              ? asList({ ...base, id: base.id }, "bullet-list", nextId)
              : kind === "ordered-list"
                ? asList({ ...base, id: base.id }, "ordered-list", nextId)
                : kind === "quote"
                  ? asQuote({ ...base, id: base.id })
                  : kind === "callout"
                    ? asCallout({ ...base, id: base.id })
                    : asCodeBlock({ ...base, id: base.id });

    if (targetId === null) {
      commit([...blocks, { ...nextBlock, id: nextId }]);
      setFocusedBlockId(nextId);
      return;
    }
    updateBlock(targetId, nextBlock);
    setFocusedBlockId(nextBlock.id);
  };

  const insertWikilink = (nodeId: string): void => {
    const state = wikilinkState;
    if (state === null) {
      return;
    }
    const parts = splitUnitKey(state.key);
    if (parts === null) {
      setWikilinkState(null);
      return;
    }
    const current = unitValue(state.key);
    const afterToken = current.slice(state.tokenStart);
    const closeIndex = afterToken.indexOf("]]");
    const removeEnd = closeIndex === -1 ? current.length : state.tokenStart + closeIndex + 2;
    const token = `[[${nodeId}]]`;
    const nextValue = `${current.slice(0, state.tokenStart)}${token}${current.slice(removeEnd)}`;
    setWikilinkState(null);
    applyCaretEdit(state.key, {
      value: nextValue,
      selectionStart: state.tokenStart + token.length,
      selectionEnd: state.tokenStart + token.length,
    });
  };

  const applyLink = (): void => {
    const href = linkHref.trim();
    if (href.length === 0) {
      setLinkOpen(false);
      return;
    }
    const key = caret?.key ?? (focusedBlockId === null ? null : unitKey("paragraph", focusedBlockId));
    if (key === null) {
      return;
    }
    const value = unitValue(key);
    const start = caret?.start ?? 0;
    const end = caret?.end ?? value.length;
    const label = value.slice(start, end);
    const markdown = `[${label.length > 0 ? label : href}](${href})`;
    setLinkOpen(false);
    setLinkHref("");
    applyCaretEdit(key, {
      value: `${value.slice(0, start)}${markdown}${value.slice(end)}`,
      selectionStart: start + markdown.length,
      selectionEnd: start + markdown.length,
    });
  };

  const addTableRow = (block: WysiwygBlock): void => {
    if (block.kind !== "table") {
      return;
    }
    const width = Math.max(1, block.headers.length);
    const row = Array.from({ length: width }, () => emptyCellSpans());
    updateBlock(block.id, { ...block, rows: [...block.rows, row] });
  };

  const addTableColumn = (block: WysiwygBlock): void => {
    if (block.kind !== "table") {
      return;
    }
    updateBlock(block.id, {
      ...block,
      alignments: [...block.alignments, "left"],
      headers: [...block.headers, emptyCellSpans()],
      rows: block.rows.map((row) => [...row, emptyCellSpans()]),
    });
  };

  const cycleAlignment = (block: WysiwygBlock, column: number): void => {
    if (block.kind !== "table") {
      return;
    }
    const nextAlignments = block.alignments.map((alignment, index) => {
      if (index !== column) {
        return alignment;
      }
      const current = TABLE_ALIGNMENT_CYCLE.indexOf(alignment);
      return TABLE_ALIGNMENT_CYCLE[(current + 1) % TABLE_ALIGNMENT_CYCLE.length] ?? "none";
    });
    updateBlock(block.id, { ...block, alignments: nextAlignments });
  };

  const removeBlock = (blockId: string): void => {
    commit(blocks.filter((block) => block.id !== blockId));
    if (focusedBlockId === blockId) {
      setFocusedBlockId(null);
    }
  };

  const moveBlock = (blockId: string, direction: -1 | 1): void => {
    const index = blocks.findIndex((block) => block.id === blockId);
    const targetIndex = index + direction;
    if (index === -1 || targetIndex < 0 || targetIndex >= blocks.length) {
      return;
    }
    const next = [...blocks];
    const [moved] = next.splice(index, 1);
    if (moved === undefined) {
      return;
    }
    next.splice(targetIndex, 0, moved);
    commit(next);
  };

  const renderEditableUnit = (
    key: string,
    spans: readonly WysiwygInlineSpan[],
    className: string,
    label: string,
    options?: { readonly rows?: number },
  ): JSX.Element => {
    const value = serializeInlineSpans(spans);
    return (
      <textarea
        className={`ww-wy-input ${className}`}
        dir="auto"
        data-wysiwyg-input={key}
        aria-label={label}
        rows={options?.rows ?? 1}
        value={value}
        readOnly={readOnly}
        onChange={(event) => handleUnitChange(event, key)}
        onKeyDown={(event) => handleUnitKeyDown(event, key)}
        onFocus={() => setCaret({ key, start: 0, end: 0 })}
      />
    );
  };

  const renderRichUnit = (
    spans: readonly WysiwygInlineSpan[],
    keyPrefix: string,
    onFocusBlock: () => void,
  ): JSX.Element => (
    <div
      className="ww-wy-paragraph"
      dir="auto"
      role="button"
      tabIndex={0}
      data-wysiwyg-rich={keyPrefix}
      onClick={onFocusBlock}
      onKeyDown={(event) => {
        if (isImeComposingEvent(event)) {
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          onFocusBlock();
        }
      }}
    >
      {spans.length === 0 ? (
        <span className="ww-wy-empty">
          {placeholder ?? wysiwygText(t, "blockTextPlaceholder")}
        </span>
      ) : (
        <WysiwygInlineText
          spans={spans}
          {...(catalogIndex ? { catalogIndex } : {})}
          keyPrefix={keyPrefix}
        />
      )}
    </div>
  );

  const renderBlock = (block: WysiwygBlock, nested: boolean): JSX.Element => {
    const focused = focusedBlockId === block.id;
    const blockClass = `ww-wy-block${focused ? " ww-wy-block-focused" : ""}`;
    const focusMe = (): void => {
      setFocusedBlockId(block.id);
    };
    const actions = (
      <div className="ww-wy-block-actions" data-wysiwyg-block-actions={block.id}>
        {!nested ? (
          <>
            <button
              type="button"
              className="ww-wy-block-action"
              data-wysiwyg-block-action="up"
              aria-label={wysiwygText(t, "blockMoveUp")}
              disabled={readOnly}
              onClick={() => moveBlock(block.id, -1)}
            >
              {wysiwygText(t, "blockMoveUp")}
            </button>
            <button
              type="button"
              className="ww-wy-block-action"
              data-wysiwyg-block-action="down"
              aria-label={wysiwygText(t, "blockMoveDown")}
              disabled={readOnly}
              onClick={() => moveBlock(block.id, 1)}
            >
              {wysiwygText(t, "blockMoveDown")}
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="ww-wy-block-action"
          data-wysiwyg-block-action="remove"
          aria-label={wysiwygText(t, "blockRemove")}
          disabled={readOnly}
          onClick={() => removeBlock(block.id)}
        >
          {wysiwygText(t, "blockRemove")}
        </button>
      </div>
    );

    switch (block.kind) {
      case "heading": {
        const tag = `h${Math.min(6, Math.max(1, block.level))}` as
          | "h1"
          | "h2"
          | "h3"
          | "h4"
          | "h5"
          | "h6";
        const Tag = tag;
        return (
          <div key={block.id} className={blockClass} data-wysiwyg-block={block.id} data-wysiwyg-kind="heading">
            <Tag className={`ww-wy-block-heading ww-wy-h${block.level}`}>
              {focused ? (
                renderEditableUnit(
                  unitKey("heading", block.id),
                  block.children,
                  `ww-wy-h${block.level}`,
                  wysiwygText(t, "formatH2Label"),
                )
              ) : (
                <span role="button" tabIndex={0} onClick={focusMe} data-wysiwyg-rich={`heading-${block.id}`}>
                  <WysiwygInlineText
                    spans={block.children}
                    {...(catalogIndex ? { catalogIndex } : {})}
                    keyPrefix={`heading-${block.id}`}
                  />
                </span>
              )}
            </Tag>
            {focused ? actions : null}
          </div>
        );
      }

      case "paragraph":
        return (
          <div key={block.id} className={blockClass} data-wysiwyg-block={block.id} data-wysiwyg-kind="paragraph">
            {focused
              ? renderEditableUnit(
                  unitKey("paragraph", block.id),
                  block.children,
                  "",
                  wysiwygText(t, "blockTextPlaceholder"),
                  { rows: 2 },
                )
              : renderRichUnit(block.children, `paragraph-${block.id}`, focusMe)}
            {focused ? actions : null}
          </div>
        );

      case "bullet-list":
      case "ordered-list": {
        const ListTag = block.kind === "ordered-list" ? "ol" : "ul";
        return (
          <div key={block.id} className={blockClass} data-wysiwyg-block={block.id} data-wysiwyg-kind={block.kind}>
            <ListTag
              className="ww-wy-list"
              {...(block.kind === "ordered-list" && (block.start ?? 1) !== 1 ? { start: block.start } : {})}
            >
              {block.items.map((item) => (
                <li key={item.id} className="ww-wy-list-item" data-wysiwyg-item={item.id}>
                  {focused ? (
                    renderEditableUnit(
                      unitKey("item", block.id, item.id),
                      item.children,
                      "",
                      wysiwygText(t, "formatBulletList"),
                    )
                  ) : (
                    <span
                      role="button"
                      tabIndex={0}
                      data-wysiwyg-rich={`item-${item.id}`}
                      onClick={focusMe}
                    >
                      <WysiwygInlineText
                        spans={item.children}
                        {...(catalogIndex ? { catalogIndex } : {})}
                        keyPrefix={`item-${item.id}`}
                      />
                    </span>
                  )}
                  {item.subBlocks !== undefined ? (
                    <div className="ww-wy-list-sub">
                      {item.subBlocks.map((subBlock) => renderBlock(subBlock, true))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ListTag>
            {focused && !readOnly ? (
              <button
                type="button"
                className="ww-wy-add-block"
                data-wysiwyg-action="add-list-item"
                onClick={() => {
                  const items = block.items;
                  if (items === null) {
                    return;
                  }
                  updateBlock(block.id, {
                    ...block,
                    items: [...items, { id: nextWysiwygBlockId(blocks), children: [] }],
                  } as WysiwygBlock);
                }}
              >
                {wysiwygText(t, "listAddItem")}
              </button>
            ) : null}
            {focused ? actions : null}
          </div>
        );
      }

      case "code-block":
        return (
          <div key={block.id} className={blockClass} data-wysiwyg-block={block.id} data-wysiwyg-kind="code-block">
            <div className="ww-wy-code-block" dir="ltr">
              <input
                className="ww-wy-code-language"
                dir="ltr"
                data-wysiwyg-field="code-language"
                aria-label={wysiwygText(t, "codeLanguageLabel")}
                placeholder={wysiwygText(t, "codeLanguageLabel")}
                value={block.language}
                readOnly={readOnly}
                onChange={(event) =>
                  updateBlock(block.id, { ...block, language: event.currentTarget.value })
                }
              />
              <textarea
                className="ww-wy-code-textarea"
                dir="ltr"
                data-wysiwyg-input={unitKey("code", block.id)}
                aria-label={wysiwygText(t, "formatCodeBlock")}
                value={block.code}
                readOnly={readOnly}
                rows={Math.min(14, Math.max(3, block.code.split("\n").length))}
                onChange={(event) =>
                  updateBlock(block.id, { ...block, code: event.currentTarget.value })
                }
              />
            </div>
            {actions}
          </div>
        );

      case "blockquote":
        return (
          <div key={block.id} className={blockClass} data-wysiwyg-block={block.id} data-wysiwyg-kind="blockquote">
            <blockquote className="ww-wy-quote">
              {block.lines.map((line, index) =>
                focused ? (
                  <div key={`${block.id}-${index}`}>
                    {renderEditableUnit(
                      unitKey("quote", block.id, index),
                      line,
                      "",
                      wysiwygText(t, "formatQuote"),
                      { rows: 1 },
                    )}
                  </div>
                ) : (
                  <div
                    key={`${block.id}-${index}`}
                    role="button"
                    tabIndex={0}
                    data-wysiwyg-rich={`quote-${block.id}`}
                    onClick={focusMe}
                  >
                    <WysiwygInlineText
                      spans={line}
                      {...(catalogIndex ? { catalogIndex } : {})}
                      keyPrefix={`quote-${block.id}-${index}`}
                    />
                  </div>
                ),
              )}
            </blockquote>
            {focused ? actions : null}
          </div>
        );

      case "callout":
        return (
          <div key={block.id} className={blockClass} data-wysiwyg-block={block.id} data-wysiwyg-kind="callout">
            <div className="ww-wy-callout">
              <div className="ww-wy-callout-head" data-wysiwyg-field="callout-tone">
                <CustomDropdown<WysiwygCalloutTone>
                  value={block.tone}
                  options={CALLOUT_TONE_OPTIONS}
                  size="sm"
                  className="ww-wy-callout-tone"
                  aria-label={wysiwygText(t, "calloutToneLabel")}
                  data-testid="wysiwyg-callout-tone"
                  disabled={readOnly}
                  onChange={(tone) => {
                    updateBlock(block.id, { ...block, tone });
                  }}
                />
                {focused ? (
                  renderEditableUnit(
                    unitKey("callout-title", block.id),
                    block.title ?? [],
                    "",
                    wysiwygText(t, "calloutTitleLabel"),
                  )
                ) : (
                  <span
                    role="button"
                    tabIndex={0}
                    data-wysiwyg-rich={`callout-title-${block.id}`}
                    onClick={focusMe}
                  >
                    <WysiwygInlineText
                      spans={block.title ?? []}
                      {...(catalogIndex ? { catalogIndex } : {})}
                      keyPrefix={`callout-title-${block.id}`}
                    />
                  </span>
                )}
              </div>
              {block.lines.map((line, index) =>
                focused ? (
                  <div key={`${block.id}-line-${index}`}>
                    {renderEditableUnit(
                      unitKey("callout-body", block.id, index),
                      line,
                      "",
                      wysiwygText(t, "formatCallout"),
                    )}
                  </div>
                ) : (
                  <div
                    key={`${block.id}-line-${index}`}
                    className="ww-wy-paragraph"
                    role="button"
                    tabIndex={0}
                    data-wysiwyg-rich={`callout-${block.id}`}
                    onClick={focusMe}
                  >
                    <WysiwygInlineText
                      spans={line}
                      {...(catalogIndex ? { catalogIndex } : {})}
                      keyPrefix={`callout-${block.id}-${index}`}
                    />
                  </div>
                ),
              )}
            </div>
            {focused ? actions : null}
          </div>
        );

      case "table":
        return (
          <div key={block.id} className={blockClass} data-wysiwyg-block={block.id} data-wysiwyg-kind="table">
            <div className="ww-wy-table-wrap">
              <table className="ww-wy-table">
                <thead>
                  <tr>
                    {block.headers.map((cell, column) => {
                      const headerCellKey = `table-h::${block.id}::${column}`;
                      const alignVal = block.alignments[column] ?? "none";
                      const alignGlyph =
                        alignVal === "left"
                          ? "←"
                          : alignVal === "center"
                            ? "↔"
                            : alignVal === "right"
                              ? "→"
                              : "↔";
                      const isHeaderEditing = !readOnly && focusedCellKey === headerCellKey;
                      return (
                        <th key={`${block.id}-h-${column}`} data-wysiwyg-alignment={alignVal}>
                          <div className="ww-wy-th-head">
                            <div
                              className="ww-wy-cell-rich"
                              hidden={isHeaderEditing}
                              onClick={() => {
                                if (!readOnly) {
                                  setFocusedBlockId(block.id);
                                  setFocusedCellKey(headerCellKey);
                                }
                              }}
                            >
                              <WysiwygInlineText
                                spans={cell}
                                keyPrefix={`${block.id}-h-${column}`}
                                {...(catalogIndex ? { catalogIndex } : {})}
                              />
                            </div>
                            <textarea
                              className="ww-wy-cell-input"
                              dir="auto"
                              data-wysiwyg-cell={`h-${column}`}
                              hidden={!isHeaderEditing}
                              aria-label={wysiwygText(t, "tableHeaderCell", { index: column + 1 })}
                              rows={Math.max(1, Math.ceil(serializeInlineSpans(cell).length / 28))}
                              value={serializeInlineSpans(cell)}
                              readOnly={readOnly}
                              onBlur={() => setFocusedCellKey(null)}
                              onChange={(event) =>
                                updateBlock(block.id, {
                                  ...block,
                                  headers: block.headers.map((current, index) =>
                                    index === column
                                      ? parseInlineSpans(event.currentTarget.value)
                                      : current,
                                  ),
                                })
                              }
                            />
                            <button
                              type="button"
                              className="ww-wy-block-action"
                              data-wysiwyg-action="cycle-alignment"
                              aria-label={`Alignment ${column + 1} (${alignVal})`}
                              title={`Column alignment: ${alignVal}`}
                              disabled={readOnly}
                              onClick={() => cycleAlignment(block, column)}
                            >
                              {alignGlyph}
                            </button>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={`${block.id}-r-${rowIndex}`}>
                      {row.map((cell, column) => {
                        const bodyCellKey = `table-c::${block.id}::${rowIndex}::${column}`;
                        const isBodyEditing = !readOnly && focusedCellKey === bodyCellKey;
                        return (
                          <td key={`${block.id}-r-${rowIndex}-c-${column}`}>
                            <div
                              className="ww-wy-cell-rich"
                              hidden={isBodyEditing}
                              onClick={() => {
                                if (!readOnly) {
                                  setFocusedBlockId(block.id);
                                  setFocusedCellKey(bodyCellKey);
                                }
                              }}
                            >
                              <WysiwygInlineText
                                spans={cell}
                                keyPrefix={`${block.id}-r-${rowIndex}-c-${column}`}
                                {...(catalogIndex ? { catalogIndex } : {})}
                              />
                            </div>
                            <textarea
                              className="ww-wy-cell-input"
                              dir="auto"
                              data-wysiwyg-cell={`${rowIndex}-${column}`}
                              hidden={!isBodyEditing}
                              aria-label={wysiwygText(t, "tableCell", {
                                row: rowIndex + 1,
                                column: column + 1,
                              })}
                              rows={Math.max(1, Math.ceil(serializeInlineSpans(cell).length / 36))}
                              value={serializeInlineSpans(cell)}
                              readOnly={readOnly}
                              onBlur={() => setFocusedCellKey(null)}
                              onChange={(event) =>
                                updateBlock(block.id, {
                                  ...block,
                                  rows: block.rows.map((current, index) =>
                                    index !== rowIndex
                                      ? current
                                      : current.map((existing, cellIndex) =>
                                          cellIndex === column
                                            ? parseInlineSpans(event.currentTarget.value)
                                            : existing,
                                        ),
                                  ),
                                })
                              }
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="ww-wy-block-actions">
                <button
                  type="button"
                  className="ww-wy-block-action"
                  data-wysiwyg-action="table-add-row"
                  disabled={readOnly}
                  onClick={() => addTableRow(block)}
                >
                  {wysiwygText(t, "tableAddRow")}
                </button>
                <button
                  type="button"
                  className="ww-wy-block-action"
                  data-wysiwyg-action="table-add-column"
                  disabled={readOnly}
                  onClick={() => addTableColumn(block)}
                >
                  {wysiwygText(t, "tableAddColumn")}
                </button>
              </div>
            </div>
            {actions}
          </div>
        );

      case "thematic-break":
        return (
          <div key={block.id} className={blockClass} data-wysiwyg-block={block.id} data-wysiwyg-kind="thematic-break">
            <hr className="ww-wy-divider" />
            {actions}
          </div>
        );

    }
  };

  return (
    <div className="ww-wy" data-wysiwyg-body="true" data-wysiwyg-block-count={blocks.length}>
      <WysiwygFormattingBar
        activeBlock={activeBlock}
        readOnly={readOnly}
        linkOpen={linkOpen}
        onAction={applyFormat}
        {...(t ? { t } : {})}
      />

      {linkOpen ? (
        <div className="ww-wy-menu" data-wysiwyg-menu="link">
          <input
            className="ww-wy-menu-search"
            data-wysiwyg-field="link-href"
            aria-label={wysiwygText(t, "formatLinkHref")}
            placeholder={wysiwygText(t, "formatLinkHrefPlaceholder")}
            value={linkHref}
            onChange={(event) => setLinkHref(event.currentTarget.value)}
          />
          <button
            type="button"
            className="ww-wy-menu-item"
            data-wysiwyg-action="insert-link"
            onClick={applyLink}
          >
            {wysiwygText(t, "formatLinkInsert")}
          </button>
        </div>
      ) : null}

      <div className="ww-wy-blocks" data-wysiwyg-blocks="true">
        {blocks.length === 0 ? (
          <span className="ww-wy-empty">{wysiwygText(t, "documentEmpty")}</span>
        ) : (
          blocks.map((block) => renderBlock(block, false))
        )}
      </div>

      {slashBlockId !== null ? (
        <WysiwygBlockMenu
          query={slashQuery}
          onQueryChange={setSlashQuery}
          onInsert={insertBlockAs}
          {...(t ? { t } : {})}
        />
      ) : null}

      {wikilinkState !== null ? (
        <WysiwygWikilinkMenu
          query={wikilinkState.query}
          {...(catalogItems ? { catalogItems } : {})}
          {...(catalogIndex ? { catalogIndex } : {})}
          onQueryChange={(next) =>
            setWikilinkState((current) => (current === null ? null : { ...current, query: next }))
          }
          onPick={insertWikilink}
          {...(t ? { t } : {})}
        />
      ) : null}

      {!readOnly ? (
        <button
          type="button"
          className="ww-wy-add-block"
          data-wysiwyg-action="add-paragraph"
          onClick={insertParagraph}
        >
          {wysiwygText(t, "blockTextPlaceholder")}
        </button>
      ) : null}

    </div>
  );
}

// ============================================================================
// Full document editor (properties header + body + Markdown source toggle)
// ============================================================================

export function WysiwygEditor({
  rawMarkdown,
  onChangeRawMarkdown,
  onChangeProperties,
  catalogItems,
  catalogIndex,
  focusPassage = null,
  defaultViewMode = "visual",
  readOnly = false,
  t,
}: WysiwygEditorProps): JSX.Element {
  const model = useMemo(() => parseMarkdownToDocumentModel(rawMarkdown), [rawMarkdown]);
  const [viewMode, setViewMode] = useState<WysiwygEditorViewMode>(defaultViewMode);
  const bodyMarkdown = useMemo(() => serializeBlocksToMarkdown(model.blocks), [model]);

  useEffect(() => mountWysiwygStyles(), []);

  const emitModel = (patch: Partial<WysiwygDocumentProperties>): void => {
    const nextModel = { ...model, properties: { ...model.properties, ...patch } };
    const nextRaw = serializeDocumentModelToMarkdown(nextModel);
    onChangeRawMarkdown(nextRaw);
    onChangeProperties?.(nextModel.properties);
  };

  return (
    <div className="ww-wy" data-wysiwyg-editor="true" data-wysiwyg-view-mode={viewMode}>

      <WysiwygPropertiesBar
        properties={model.properties}
        onChange={(next) => {
          const nextModel = { ...model, properties: next };
          const nextRaw = serializeDocumentModelToMarkdown(nextModel);
          onChangeRawMarkdown(nextRaw);
          onChangeProperties?.(next);
        }}
        {...(catalogItems ? { catalogItems } : {})}
        readOnly={readOnly}
        {...(t ? { t } : {})}
      />

      <div className="ww-wy-block-actions">
        <button
          type="button"
          className="ww-wy-tool"
          data-wysiwyg-action="view-mode"
          data-wysiwyg-view-target="visual"
          aria-pressed={viewMode === "visual" ? "true" : "false"}
          onClick={() => setViewMode("visual")}
        >
          {wysiwygText(t, "modeVisual")}
        </button>
        <button
          type="button"
          className="ww-wy-tool"
          data-wysiwyg-action="view-mode"
          data-wysiwyg-view-target="source"
          aria-pressed={viewMode === "source" ? "true" : "false"}
          onClick={() => setViewMode("source")}
        >
          {wysiwygText(t, "modeSource")}
        </button>
      </div>

      <div hidden={viewMode !== "visual"}>
        <WysiwygBodyEditor
          markdown={bodyMarkdown}
          onChangeMarkdown={(next) => {
            onChangeRawMarkdown(
              serializeDocumentModelToMarkdown({ ...model, blocks: parseMarkdownBlocks(next) }),
            );
          }}
          {...(catalogItems ? { catalogItems } : {})}
          {...(catalogIndex ? { catalogIndex } : {})}
          focusPassage={focusPassage}
          readOnly={readOnly}
          {...(t ? { t } : {})}
        />
      </div>

      <div
        className="ww-wy-source"
        data-wysiwyg-source="raw"
        hidden={viewMode !== "source"}
      >
        <span className="ww-wy-source-hint">{wysiwygText(t, "modeSource")}</span>
        <textarea
          className="ww-wy-source-textarea"
          dir="ltr"
          data-wysiwyg-field="raw-markdown"
          aria-label={wysiwygText(t, "modeSource")}
          value={rawMarkdown}
          readOnly={readOnly}
          onChange={(event) => onChangeRawMarkdown(event.currentTarget.value)}
        />
      </div>

    </div>
  );
}
