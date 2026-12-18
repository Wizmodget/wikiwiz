/**
 * Deterministic, zero-dependency Markdown <-> `WysiwygBlock` AST codec (`D006`, `WOS-38`).
 *
 * The visual editor never invents its own storage format: canonical `wiki/**\/*.md` Git Markdown
 * stays the single source of truth (`D001`). This module is the only place that translates between
 * that Markdown and the locked `WOS-33` `WysiwygBlock` / `WysiwygInlineSpan` union.
 *
 * Guarantees:
 * - `serializeDocumentModelToMarkdown(parseMarkdownToDocumentModel(raw)) === raw` for every
 *   real `wiki/**\/*.md` node (byte-exact round-trip, asserted in `test/client/wysiwyg/`).
 * - Parsing is pure and deterministic: identical input always yields identical block ids.
 * - Frontmatter keys that the properties bar does not edit (`invariants`, `links`, and any
 *   unknown key) are preserved byte-for-byte by keeping their original YAML lines.
 * - Only the nine locked block kinds and six locked inline span kinds are ever produced, so
 *   serialization cannot drift into HTML or proprietary JSON.
 */

import {
  DELIVERY_STATES,
  EPISTEMIC_STATUSES,
  NODE_TYPES,
  isDeliveryState,
  isEpistemicStatus,
  isNodeType,
  isScopeSelector,
} from "@wikiwiz/core/contracts/ontology.js";
import type {
  DeliveryState,
  EpistemicStatus,
  InvariantValue,
  NodeInvariants,
  NodeLinks,
  NodeType,
  ScopeSelector,
} from "@wikiwiz/core/contracts/ontology.js";
import type {
  WysiwygBlock,
  WysiwygCalloutTone,
  WysiwygDocumentModel,
  WysiwygDocumentProperties,
  WysiwygInlineSpan,
  WysiwygListItem,
  WysiwygPreservedFrontmatter,
  WysiwygTableAlignment,
} from "../../contracts.js";

// ============================================================================
// Line grammar
// ============================================================================

const FRONTMATTER_FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;
const TOP_LEVEL_YAML_KEY = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:/u;
const HEADING_LINE = /^(#{1,6})[ \t]+(.*)$/u;
const FENCE_LINE = /^(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/u;
const CLOSING_FENCE_LINE = /^(`{3,}|~{3,})[ \t]*$/u;
const BULLET_LINE = /^([-*+])[ \t]+(.*)$/u;
const ORDERED_LINE = /^(\d{1,9})([.)])[ \t]+(.*)$/u;
const THEMATIC_BREAK_LINE = /^(?:-[ \t]*){3,}$|^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/u;
const BLOCKQUOTE_LINE = /^>[ \t]?(.*)$/u;
const CALLOUT_MARKER_LINE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/iu;
const CALLOUT_TITLE_LINE = /^\*\*(.+)\*\*[ \t]*$/u;
const TABLE_ROW_LINE = /^\|.*\|[ \t]*$/u;
const TABLE_SEPARATOR_LINE = /^\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/u;
const TASK_ITEM_PREFIX = /^\[([ xX])\][ \t]+(.*)$/u;

/** Frontmatter keys edited through the structured properties header. */
const EDITABLE_YAML_KEYS = [
  "id",
  "type",
  "status",
  "delivery",
  "nav_title",
  "topic",
  "owners",
  "scopes",
  "needs_review",
] as const;

const PRESERVED_YAML_KEYS = ["invariants", "links"] as const;

/** Canonical frontmatter key order used when rewriting or synthesizing a YAML block. */
const CANONICAL_YAML_KEY_ORDER = [
  "id",
  "type",
  "status",
  "delivery",
  "nav_title",
  "topic",
  "owners",
  "scopes",
  "invariants",
  "links",
  "needs_review",
] as const;

const CALLOUT_TONE_BY_MARKER: Readonly<Record<string, WysiwygCalloutTone>> = {
  note: "note",
  tip: "tip",
  important: "important",
  warning: "warning",
  caution: "caution",
};

const CALLOUT_MARKER_BY_TONE: Readonly<Record<WysiwygCalloutTone, string>> = {
  note: "NOTE",
  tip: "TIP",
  important: "IMPORTANT",
  warning: "WARNING",
  caution: "CAUTION",
};

const TABLE_ALIGNMENT_MARKERS: Readonly<Record<WysiwygTableAlignment, string>> = {
  left: ":---",
  center: ":---:",
  right: "---:",
  none: "---",
};

interface ParseState {
  seq: number;
}

function nextBlockId(state: ParseState): string {
  state.seq += 1;
  return `wy-${state.seq}`;
}

// ============================================================================
// Inline spans
// ============================================================================

function isWhitespaceChar(value: string | undefined): boolean {
  return value === undefined || value === " " || value === "\t" || value === "\n";
}

/**
 * Finds the closing delimiter index for a `*` / `**` emphasis run, applying a simplified
 * right-flanking rule so globs (`packages/**`) and lone asterisks stay literal text.
 */
function findEmphasisClose(raw: string, from: number, delimiter: "*" | "**"): number {
  let cursor = raw.indexOf(delimiter, from);
  while (cursor !== -1) {
    const previous = raw[cursor - 1];
    const isFlanking =
      previous !== undefined && previous !== " " && previous !== "\t" && previous !== "\n";
    if (isFlanking) {
      return cursor;
    }
    cursor = raw.indexOf(delimiter, cursor + 1);
  }
  return -1;
}

function parseWikilinkTarget(inner: string): WysiwygInlineSpan | null {
  const target = inner.replace(/[ \t]+$/u, "");
  if (target.length === 0 || target.includes("[")) {
    return null;
  }
  const separator = target.indexOf("|");
  if (separator === -1) {
    return { kind: "wikilink", targetNodeId: target };
  }
  const nodeId = target.slice(0, separator).trim();
  const label = target.slice(separator + 1).trim();
  if (nodeId.length === 0) {
    return null;
  }
  return label.length > 0
    ? { kind: "wikilink", targetNodeId: nodeId, displayLabel: label }
    : { kind: "wikilink", targetNodeId: nodeId };
}

/**
 * Parses one inline Markdown run into the locked six-kind `WysiwygInlineSpan` union.
 * Deterministic and idempotent: `parseInline(serializeInline(parseInline(raw)))` is stable.
 */
export function parseInlineSpans(raw: string): readonly WysiwygInlineSpan[] {
  const spans: WysiwygInlineSpan[] = [];
  let pendingText = "";
  let index = 0;

  const flushText = (): void => {
    if (pendingText.length > 0) {
      spans.push({ kind: "text", text: pendingText });
      pendingText = "";
    }
  };

  while (index < raw.length) {
    const char = raw[index] ?? "";

    if (char === "`") {
      const close = raw.indexOf("`", index + 1);
      if (close > index + 1) {
        const code = raw.slice(index + 1, close);
        const wikilink =
          code.startsWith("[[") && code.endsWith("]]")
            ? parseWikilinkTarget(code.slice(2, -2))
            : null;
        flushText();
        if (wikilink !== null && wikilink.kind === "wikilink") {
          spans.push({ ...wikilink, codeWrapped: true });
        } else {
          spans.push({ kind: "code", code });
        }
        index = close + 1;
        continue;
      }
    }

    if (char === "*") {
      if (raw.startsWith("**", index) && !isWhitespaceChar(raw[index + 2])) {
        const close = findEmphasisClose(raw, index + 2, "**");
        if (close !== -1) {
          flushText();
          spans.push({ kind: "bold", children: parseInlineSpans(raw.slice(index + 2, close)) });
          index = close + 2;
          continue;
        }
      } else if (!isWhitespaceChar(raw[index + 1])) {
        const close = findEmphasisClose(raw, index + 1, "*");
        if (close !== -1) {
          flushText();
          spans.push({ kind: "italic", children: parseInlineSpans(raw.slice(index + 1, close)) });
          index = close + 1;
          continue;
        }
      }
    }

    if (char === "[" && raw.startsWith("[[", index)) {
      const close = raw.indexOf("]]", index + 2);
      if (close !== -1) {
        const wikilink = parseWikilinkTarget(raw.slice(index + 2, close));
        if (wikilink !== null) {
          flushText();
          spans.push(wikilink);
          index = close + 2;
          continue;
        }
      }
    }

    if (char === "[") {
      const link = /^\[([^\]\n]+)\]\(([^)\n]+)\)/u.exec(raw.slice(index));
      if (link !== null) {
        const label = link[1] ?? "";
        const destination = (link[2] ?? "").trim();
        const titled = /^(\S+)[ \t]+"([^"]*)"$/u.exec(destination);
        const href = titled === null ? destination : (titled[1] ?? "");
        const title = titled === null ? null : (titled[2] ?? "");
        if (href.length > 0) {
          flushText();
          spans.push({
            kind: "link",
            href,
            children: parseInlineSpans(label),
            ...(title !== null && title.length > 0 ? { title } : {}),
          });
          index += link[0].length;
          continue;
        }
      }
    }

    pendingText += char;
    index += 1;
  }

  flushText();
  return spans;
}

/** Serializes the locked six-kind inline union back to CommonMark / GFM inline Markdown. */
export function serializeInlineSpans(spans: readonly WysiwygInlineSpan[]): string {
  let out = "";
  for (const span of spans) {
    switch (span.kind) {
      case "text":
        out += span.text;
        break;
      case "bold":
        out += `**${serializeInlineSpans(span.children)}**`;
        break;
      case "italic":
        out += `*${serializeInlineSpans(span.children)}*`;
        break;
      case "code":
        out += `\`${span.code}\``;
        break;
      case "link": {
        const title = span.title !== undefined && span.title.length > 0 ? ` "${span.title}"` : "";
        out += `[${serializeInlineSpans(span.children)}](${span.href}${title})`;
        break;
      }
      case "wikilink": {
        const label =
          span.displayLabel !== undefined && span.displayLabel.length > 0
            ? `|${span.displayLabel}`
            : "";
        const token = `[[${span.targetNodeId}${label}]]`;
        out += span.codeWrapped === true ? `\`${token}\`` : token;
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** Flattens inline spans to plain human text (search filters, aria labels, previews). */
export function spansToPlainText(spans: readonly WysiwygInlineSpan[]): string {
  let out = "";
  for (const span of spans) {
    switch (span.kind) {
      case "text":
        out += span.text;
        break;
      case "code":
        out += span.code;
        break;
      case "wikilink":
        out += span.displayLabel ?? span.targetNodeId;
        break;
      case "bold":
      case "italic":
      case "link":
        out += spansToPlainText(span.children);
        break;
      default:
        break;
    }
  }
  return out;
}

export type WysiwygInlineMarker = "bold" | "italic" | "code";

export interface WysiwygInlineEdit {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

/**
 * Toggles a `**bold**` / `*italic*` / `` `code` `` marker around the current selection, or wraps
 * the collapsed caret so the author types inside the new marker pair (`⌘B`, `⌘I`, `⌘E`).
 */
export function applyInlineMarker(
  raw: string,
  selectionStart: number,
  selectionEnd: number,
  marker: WysiwygInlineMarker,
): WysiwygInlineEdit {
  const open = marker === "bold" ? "**" : marker === "italic" ? "*" : "`";
  const start = Math.max(0, Math.min(selectionStart, raw.length));
  const end = Math.max(start, Math.min(selectionEnd, raw.length));
  const selected = raw.slice(start, end);

  if (selected.length === 0) {
    const value = `${raw.slice(0, start)}${open}${open}${raw.slice(end)}`;
    return { value, selectionStart: start + open.length, selectionEnd: start + open.length };
  }

  const before = raw.slice(Math.max(0, start - open.length), start);
  const after = raw.slice(end, end + open.length);
  if (before === open && after === open) {
    const value = `${raw.slice(0, start - open.length)}${selected}${raw.slice(end + open.length)}`;
    return {
      value,
      selectionStart: start - open.length,
      selectionEnd: end - open.length,
    };
  }

  const wrapped = `${open}${selected}${open}`;
  return {
    value: `${raw.slice(0, start)}${wrapped}${raw.slice(end)}`,
    selectionStart: start + open.length,
    selectionEnd: start + open.length + selected.length,
  };
}

// ============================================================================
// YAML frontmatter
// ============================================================================

export interface YamlEntry {
  readonly key: string;
  readonly lines: readonly string[];
}

const EMPTY_YAML_RESULT: readonly YamlEntry[] = [];

function splitTrailingBlankLine(lines: readonly string[]): readonly string[] {
  const copy = [...lines];
  while (copy.length > 0 && copy[copy.length - 1] === "") {
    copy.pop();
  }
  return copy;
}

/** Splits a frontmatter body into ordered top-level `key: ...` entries (continuations included). */
export function splitYamlEntries(frontmatterYaml: string): readonly YamlEntry[] {
  if (frontmatterYaml.trim().length === 0) {
    return EMPTY_YAML_RESULT;
  }
  const entries: { key: string; lines: string[] }[] = [];
  for (const line of frontmatterYaml.replace(/\r\n/gu, "\n").split("\n")) {
    const keyMatch = TOP_LEVEL_YAML_KEY.exec(line);
    if (keyMatch !== null) {
      entries.push({ key: keyMatch[1] ?? "", lines: [line] });
      continue;
    }
    const current = entries[entries.length - 1];
    if (current !== undefined) {
      current.lines.push(line);
    }
  }
  return entries.map((entry) => ({ key: entry.key, lines: entry.lines }));
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === "string" ? parsed : trimmed.slice(1, -1);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/gu, "'");
  }
  return trimmed;
}

function yamlScalar(entry: YamlEntry | undefined): string | null {
  if (entry === undefined) {
    return null;
  }
  const first = entry.lines[0] ?? "";
  const keyMatch = TOP_LEVEL_YAML_KEY.exec(first);
  if (keyMatch === null) {
    return null;
  }
  const inlineValue = first.slice(keyMatch[0].length);
  const value = unquoteYamlScalar(inlineValue);
  return value.length > 0 ? value : null;
}

function yamlFlowArray(entry: YamlEntry | undefined): readonly string[] | null {
  if (entry === undefined) {
    return null;
  }
  const first = entry.lines[0] ?? "";
  const keyMatch = TOP_LEVEL_YAML_KEY.exec(first);
  if (keyMatch === null) {
    return null;
  }
  const inlineValue = first.slice(keyMatch[0].length).trim();
  if (!inlineValue.startsWith("[") || !inlineValue.endsWith("]")) {
    return null;
  }
  const inner = inlineValue.slice(1, -1).trim();
  if (inner.length === 0) {
    return [];
  }
  return inner
    .split(",")
    .map((part) => unquoteYamlScalar(part))
    .filter((part) => part.length > 0);
}

function yamlBlockList(entry: YamlEntry | undefined): readonly string[] | null {
  if (entry === undefined) {
    return null;
  }
  const items: string[] = [];
  for (const line of entry.lines.slice(1)) {
    const itemMatch = /^[ \t]+-[ \t]+(.*)$/u.exec(line);
    if (itemMatch !== null) {
      const value = unquoteYamlScalar(itemMatch[1] ?? "");
      if (value.length > 0) {
        items.push(value);
      }
    }
  }
  return items;
}

function yamlStringList(entry: YamlEntry | undefined): readonly string[] {
  const flow = yamlFlowArray(entry);
  if (flow !== null) {
    return flow;
  }
  return yamlBlockList(entry) ?? [];
}

function yamlMappingEntries(entry: YamlEntry | undefined): readonly YamlEntry[] {
  if (entry === undefined) {
    return EMPTY_YAML_RESULT;
  }
  const entries: { key: string; lines: string[] }[] = [];
  for (const line of entry.lines.slice(1)) {
    const keyMatch = /^[ \t]{1,}([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:(.*)$/u.exec(line);
    if (keyMatch !== null) {
      entries.push({ key: keyMatch[1] ?? "", lines: [keyMatch[2] ?? ""] });
      continue;
    }
    const current = entries[entries.length - 1];
    if (current !== undefined) {
      current.lines.push(line);
    }
  }
  return entries.map((item) => ({ key: item.key, lines: item.lines }));
}

function parseInvariantValue(raw: string): InvariantValue {
  const trimmed = raw.trim();
  if (trimmed === "true") {
    return true;
  }
  if (trimmed === "false") {
    return false;
  }
  if (trimmed === "null" || trimmed === "~") {
    return null;
  }
  if (/^-?\d+(?:\.\d+)?$/u.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) {
      return [];
    }
    return inner
      .split(",")
      .map((part) => parseInvariantValue(part))
      .filter(
        (part): part is string | number | boolean | null =>
          typeof part !== "object" || part === null,
      );
  }
  return unquoteYamlScalar(trimmed);
}

function parseInvariants(entry: YamlEntry | undefined): NodeInvariants {
  const invariants: Record<string, InvariantValue> = {};
  for (const item of yamlMappingEntries(entry)) {
    const first = item.lines[0] ?? "";
    const nested = item.lines.slice(1);
    invariants[item.key] =
      nested.length > 0 && first.trim().length === 0
        ? nested
        : parseInvariantValue(first);
  }
  return invariants;
}

function parseLinks(entry: YamlEntry | undefined): NodeLinks {
  const links: Record<string, readonly string[]> = {};
  for (const item of yamlMappingEntries(entry)) {
    const targets: string[] = [];
    for (const line of item.lines) {
      const itemMatch = /^[ \t]*-[ \t]+(.*)$/u.exec(line);
      if (itemMatch !== null) {
        const target = unquoteYamlScalar(itemMatch[1] ?? "");
        if (target.length > 0) {
          targets.push(target);
        }
      }
    }
    if (targets.length > 0) {
      links[item.key] = targets;
    }
  }
  return links as NodeLinks;
}

function buildPreservedFrontmatter(
  frontmatterYaml: string | null,
  entries: readonly YamlEntry[],
): WysiwygPreservedFrontmatter {
  const findEntry = (key: string): YamlEntry | undefined =>
    entries.find((entry) => entry.key === key);
  const preservedKeys = new Set<string>([...PRESERVED_YAML_KEYS, ...EDITABLE_YAML_KEYS]);
  const extraYamlLines = entries
    .filter((entry) => !preservedKeys.has(entry.key))
    .flatMap((entry) => entry.lines);

  return {
    rawFrontmatterYaml: frontmatterYaml,
    invariants: parseInvariants(findEntry("invariants")),
    links: parseLinks(findEntry("links")),
    ...(extraYamlLines.length > 0 ? { extraYamlLines } : {}),
  };
}

function asNodeType(raw: string | null): NodeType {
  return raw !== null && isNodeType(raw) ? raw : (NODE_TYPES[0] ?? "note");
}

function asEpistemicStatus(raw: string | null): EpistemicStatus {
  return raw !== null && isEpistemicStatus(raw)
    ? raw
    : (EPISTEMIC_STATUSES[0] ?? "exploratory");
}

function asDeliveryState(raw: string | null): DeliveryState | null {
  return raw !== null && isDeliveryState(raw) ? raw : null;
}

function asScopes(values: readonly string[]): readonly ScopeSelector[] {
  return values.filter((value): value is ScopeSelector => isScopeSelector(value));
}

function buildProperties(
  title: string,
  entries: readonly YamlEntry[],
): WysiwygDocumentProperties {
  const findEntry = (key: string): YamlEntry | undefined =>
    entries.find((entry) => entry.key === key);
  const id = yamlScalar(findEntry("id")) ?? "";
  const navTitle = yamlScalar(findEntry("nav_title"));
  const topic = yamlScalar(findEntry("topic"));
  const delivery = asDeliveryState(yamlScalar(findEntry("delivery")));
  const needsReviewRaw = yamlScalar(findEntry("needs_review"));

  return {
    id,
    title,
    ...(navTitle !== null ? { navTitle } : {}),
    ...(topic !== null ? { topic } : {}),
    type: asNodeType(yamlScalar(findEntry("type"))),
    status: asEpistemicStatus(yamlScalar(findEntry("status"))),
    ...(delivery !== null ? { delivery } : {}),
    scopes: asScopes(yamlStringList(findEntry("scopes"))),
    owners: yamlStringList(findEntry("owners")),
    ...(needsReviewRaw === "true" ? { needsReview: true } : {}),
  };
}

/** Quotes human-facing strings (`nav_title`, `topic`) whenever they contain whitespace. */
function quoteYamlText(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9_./-]*$/u.test(value) ? value : JSON.stringify(value);
}

function quoteYamlScalar(value: string): string {
  const plain = /^[A-Za-z0-9][A-Za-z0-9 _./@-]*$/u.test(value) && !/[ \t]$/u.test(value);
  return plain ? value : JSON.stringify(value);
}

function describeEditableYamlLines(
  properties: WysiwygDocumentProperties,
): ReadonlyMap<string, readonly string[]> {
  const desired = new Map<string, readonly string[]>();
  desired.set("id", [`id: ${quoteYamlScalar(properties.id)}`]);
  desired.set("type", [`type: ${properties.type}`]);
  desired.set("status", [`status: ${properties.status}`]);
  if (properties.delivery !== undefined) {
    desired.set("delivery", [`delivery: ${properties.delivery}`]);
  }
  if (properties.navTitle !== undefined && properties.navTitle.trim().length > 0) {
    desired.set("nav_title", [`nav_title: ${quoteYamlText(properties.navTitle)}`]);
  }
  if (properties.topic !== undefined && properties.topic.trim().length > 0) {
    desired.set("topic", [`topic: ${quoteYamlText(properties.topic)}`]);
  }
  if (properties.owners.length > 0) {
    desired.set("owners", [
      `owners: [${properties.owners.map((owner) => quoteYamlScalar(owner)).join(", ")}]`,
    ]);
  }
  desired.set(
    "scopes",
    properties.scopes.length === 0
      ? ["scopes: []"]
      : ["scopes:", ...properties.scopes.map((scope) => `  - ${scope}`)],
  );
  if (properties.needsReview === true) {
    desired.set("needs_review", ["needs_review: true"]);
  }
  return desired;
}

interface ParsedEditableYaml {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly delivery: string | null;
  readonly navTitle: string | null;
  readonly topic: string | null;
  readonly owners: readonly string[];
  readonly scopes: readonly string[];
  readonly needsReview: boolean;
}

function readEditableYaml(entries: readonly YamlEntry[]): ParsedEditableYaml {
  const findEntry = (key: string): YamlEntry | undefined =>
    entries.find((entry) => entry.key === key);
  return {
    id: yamlScalar(findEntry("id")) ?? "",
    type: yamlScalar(findEntry("type")) ?? "",
    status: yamlScalar(findEntry("status")) ?? "",
    delivery: yamlScalar(findEntry("delivery")),
    navTitle: yamlScalar(findEntry("nav_title")),
    topic: yamlScalar(findEntry("topic")),
    owners: yamlStringList(findEntry("owners")),
    scopes: yamlStringList(findEntry("scopes")),
    needsReview: yamlScalar(findEntry("needs_review")) === "true",
  };
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

function yamlKeyValueUnchanged(
  key: string,
  current: ParsedEditableYaml,
  properties: WysiwygDocumentProperties,
): boolean {
  switch (key) {
    case "id":
      return current.id === properties.id;
    case "type":
      return current.type === properties.type;
    case "status":
      return current.status === properties.status;
    case "delivery":
      return current.delivery === (properties.delivery ?? null);
    case "nav_title":
      return current.navTitle === (properties.navTitle ?? null);
    case "topic":
      return current.topic === (properties.topic ?? null);
    case "owners":
      return sameStringList(current.owners, properties.owners);
    case "scopes":
      return sameStringList(current.scopes, properties.scopes);
    case "needs_review":
      return current.needsReview === (properties.needsReview === true);
    default:
      return false;
  }
}

function canonicalKeyRank(key: string): number {
  const index = CANONICAL_YAML_KEY_ORDER.indexOf(
    key as (typeof CANONICAL_YAML_KEY_ORDER)[number],
  );
  return index === -1 ? CANONICAL_YAML_KEY_ORDER.length : index;
}

/**
 * Rewrites only the frontmatter keys the properties header owns, preserving every other YAML
 * line byte-for-byte and keeping the canonical key order used across `wiki/**\/*.md`.
 */
function patchFrontmatterYaml(
  rawFrontmatterYaml: string,
  properties: WysiwygDocumentProperties,
): string {
  const entries = splitYamlEntries(rawFrontmatterYaml);
  const current = readEditableYaml(entries);
  const desired = describeEditableYamlLines(properties);
  const editableKeys = new Set<string>(EDITABLE_YAML_KEYS);

  const resolved = new Map<string, readonly string[]>();
  for (const entry of entries) {
    if (!editableKeys.has(entry.key)) {
      resolved.set(entry.key, entry.lines);
      continue;
    }
    const wanted = desired.get(entry.key);
    if (wanted === undefined) {
      continue;
    }
    resolved.set(
      entry.key,
      yamlKeyValueUnchanged(entry.key, current, properties) ? entry.lines : wanted,
    );
  }
  for (const [key, lines] of desired) {
    if (!resolved.has(key)) {
      resolved.set(key, lines);
    }
  }

  const orderedKeys = [...resolved.keys()].sort((left, right) => {
    const rankDelta = canonicalKeyRank(left) - canonicalKeyRank(right);
    return rankDelta !== 0 ? rankDelta : 0;
  });

  return orderedKeys.flatMap((key) => resolved.get(key) ?? []).join("\n");
}

function serializeFrontmatterBlock(model: WysiwygDocumentModel): string | null {
  const { rawFrontmatterYaml, extraYamlLines } = model.preservedFrontmatter;
  if (rawFrontmatterYaml !== null) {
    return `---\n${patchFrontmatterYaml(rawFrontmatterYaml, model.properties)}\n---`;
  }
  if (extraYamlLines !== undefined && extraYamlLines.length > 0) {
    return `---\n${extraYamlLines.join("\n")}\n---`;
  }
  return null;
}

// ============================================================================
// Block parsing
// ============================================================================

function leadingSpaceCount(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === " ") {
    count += 1;
  }
  return count;
}

function isBlankLine(line: string): boolean {
  return line.trim().length === 0;
}

function splitTableCells(line: string): readonly string[] {
  const trimmed = line.trim();
  const inner = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed;
  const withoutTrailing = inner.endsWith("|") ? inner.slice(0, -1) : inner;
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < withoutTrailing.length; index += 1) {
    const char = withoutTrailing[index] ?? "";
    if (char === "\\" && withoutTrailing[index + 1] === "|") {
      cell += "|";
      index += 1;
      continue;
    }
    if (char === "|") {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function parseTableAlignments(separatorLine: string): readonly WysiwygTableAlignment[] {
  return splitTableCells(separatorLine).map((cell) => {
    const startsWithColon = cell.startsWith(":");
    const endsWithColon = cell.endsWith(":");
    if (startsWithColon && endsWithColon) {
      return "center";
    }
    if (startsWithColon) {
      return "left";
    }
    if (endsWithColon) {
      return "right";
    }
    return "none";
  });
}

function parseCalloutTone(markerLine: string): WysiwygCalloutTone | null {
  const match = CALLOUT_MARKER_LINE.exec(markerLine);
  if (match === null) {
    return null;
  }
  return CALLOUT_TONE_BY_MARKER[(match[1] ?? "").toLowerCase()] ?? null;
}

function parseListItem(
  state: ParseState,
  rawChildren: string,
): WysiwygListItem {
  const taskMatch = TASK_ITEM_PREFIX.exec(rawChildren);
  if (taskMatch === null) {
    return {
      id: nextBlockId(state),
      children: parseInlineSpans(rawChildren),
    };
  }
  return {
    id: nextBlockId(state),
    children: parseInlineSpans(taskMatch[2] ?? ""),
    checked: (taskMatch[1] ?? "").toLowerCase() === "x",
  };
}

interface ListParseResult {
  readonly blocks: readonly WysiwygBlock[];
  readonly nextIndex: number;
}

function collectItemContentLines(
  lines: readonly string[],
  from: number,
  contentIndent: number,
): { readonly content: readonly string[]; readonly nextIndex: number } {
  const content: string[] = [];
  let cursor = from;
  while (cursor < lines.length) {
    const line = lines[cursor] ?? "";
    if (isBlankLine(line)) {
      let probe = cursor;
      while (probe < lines.length && isBlankLine(lines[probe] ?? "")) {
        probe += 1;
      }
      const nextLine = lines[probe] ?? "";
      if (probe < lines.length && leadingSpaceCount(nextLine) >= contentIndent) {
        for (let blank = cursor; blank < probe; blank += 1) {
          content.push("");
        }
        cursor = probe;
        continue;
      }
      break;
    }
    if (leadingSpaceCount(line) < contentIndent) {
      break;
    }
    content.push(line.slice(contentIndent));
    cursor += 1;
  }
  return { content: splitTrailingBlankLine(content), nextIndex: cursor };
}

function parseBulletList(
  lines: readonly string[],
  start: number,
  state: ParseState,
): ListParseResult {
  const firstMatch = BULLET_LINE.exec(lines[start] ?? "");
  const marker = (firstMatch?.[1] ?? "-") as "-" | "*" | "+";
  const items: WysiwygListItem[] = [];
  let cursor = start;

  while (cursor < lines.length) {
    const line = lines[cursor] ?? "";
    const match = BULLET_LINE.exec(line);
    if (match === null || match[1] !== marker) {
      break;
    }
    const contentIndent = leadingSpaceCount(line) + marker.length + 1;
    const collected = collectItemContentLines(lines, cursor + 1, contentIndent);
    const item = parseListItem(state, match[2] ?? "");
    const subBlocks = collected.content.length > 0 ? parseBlocks(collected.content, state) : [];
    items.push(subBlocks.length > 0 ? { ...item, subBlocks } : item);
    cursor = collected.nextIndex;
  }

  return {
    blocks: [{ id: nextBlockId(state), kind: "bullet-list", marker, items }],
    nextIndex: cursor,
  };
}

function parseOrderedList(
  lines: readonly string[],
  start: number,
  state: ParseState,
): ListParseResult {
  const firstMatch = ORDERED_LINE.exec(lines[start] ?? "");
  const startNumber = Number(firstMatch?.[1] ?? "1");
  const delimiter = (firstMatch?.[2] ?? ".") as "." | ")";
  const items: WysiwygListItem[] = [];
  let cursor = start;

  while (cursor < lines.length) {
    const line = lines[cursor] ?? "";
    const match = ORDERED_LINE.exec(line);
    if (match === null || match[2] !== delimiter) {
      break;
    }
    const markerText = `${match[1] ?? "1"}${delimiter}`;
    const contentIndent = leadingSpaceCount(line) + markerText.length + 1;
    const collected = collectItemContentLines(lines, cursor + 1, contentIndent);
    const item = parseListItem(state, match[3] ?? "");
    const subBlocks = collected.content.length > 0 ? parseBlocks(collected.content, state) : [];
    items.push(subBlocks.length > 0 ? { ...item, subBlocks } : item);
    cursor = collected.nextIndex;
  }

  return {
    blocks: [
      {
        id: nextBlockId(state),
        kind: "ordered-list",
        ...(startNumber !== 1 ? { start: startNumber } : {}),
        ...(delimiter !== "." ? { delimiter } : {}),
        items,
      },
    ],
    nextIndex: cursor,
  };
}

function parseCodeBlock(
  lines: readonly string[],
  start: number,
  state: ParseState,
): ListParseResult {
  const firstMatch = FENCE_LINE.exec(lines[start] ?? "");
  const fenceToken = firstMatch?.[1] ?? "```";
  const fence = fenceToken.startsWith("~") ? "~~~" : "```";
  const language = (firstMatch?.[2] ?? "").trim();
  const codeLines: string[] = [];
  let cursor = start + 1;

  while (cursor < lines.length) {
    const line = lines[cursor] ?? "";
    const closeMatch = CLOSING_FENCE_LINE.exec(line);
    if (closeMatch !== null && closeMatch[1]?.startsWith(fenceToken[0] ?? "`") === true) {
      cursor += 1;
      break;
    }
    codeLines.push(line);
    cursor += 1;
  }

  return {
    blocks: [
      {
        id: nextBlockId(state),
        kind: "code-block",
        language,
        code: codeLines.join("\n"),
        fence,
      },
    ],
    nextIndex: cursor,
  };
}

function parseBlockquote(
  lines: readonly string[],
  start: number,
  state: ParseState,
): ListParseResult {
  const collected: string[] = [];
  let cursor = start;
  while (cursor < lines.length) {
    const match = BLOCKQUOTE_LINE.exec(lines[cursor] ?? "");
    if (match === null) {
      break;
    }
    collected.push(match[1] ?? "");
    cursor += 1;
  }

  const tone = collected.length > 0 ? parseCalloutTone(collected[0] ?? "") : null;
  if (tone === null) {
    return {
      blocks: [
        {
          id: nextBlockId(state),
          kind: "blockquote",
          lines: collected.map((line) => parseInlineSpans(line)),
        },
      ],
      nextIndex: cursor,
    };
  }

  const bodyLines = collected.slice(1);
  while (bodyLines.length > 0 && (bodyLines[0] ?? "").trim().length === 0) {
    bodyLines.shift();
  }
  const titleMatch = bodyLines.length > 0 ? CALLOUT_TITLE_LINE.exec(bodyLines[0] ?? "") : null;
  const title = titleMatch !== null ? parseInlineSpans(titleMatch[1] ?? "") : null;
  const lines2 =
    titleMatch !== null
      ? bodyLines.slice(1).map((line) => parseInlineSpans(line))
      : bodyLines.map((line) => parseInlineSpans(line));

  return {
    blocks: [
      {
        id: nextBlockId(state),
        kind: "callout",
        tone,
        ...(title !== null ? { title } : {}),
        lines: lines2,
      },
    ],
    nextIndex: cursor,
  };
}

function parseTable(
  lines: readonly string[],
  start: number,
  state: ParseState,
): ListParseResult {
  const headerCells = splitTableCells(lines[start] ?? "");
  const alignments = parseTableAlignments(lines[start + 1] ?? "");
  const rows: (readonly (readonly WysiwygInlineSpan[])[])[] = [];
  let cursor = start + 2;

  while (cursor < lines.length) {
    const line = lines[cursor] ?? "";
    if (!TABLE_ROW_LINE.test(line)) {
      break;
    }
    rows.push(splitTableCells(line).map((cell) => parseInlineSpans(cell)));
    cursor += 1;
  }

  return {
    blocks: [
      {
        id: nextBlockId(state),
        kind: "table",
        alignments,
        headers: headerCells.map((cell) => parseInlineSpans(cell)),
        rows,
      },
    ],
    nextIndex: cursor,
  };
}

function startsBlockAt(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (isBlankLine(line)) {
    return true;
  }
  if (leadingSpaceCount(line) > 0) {
    return false;
  }
  return (
    FENCE_LINE.test(line) ||
    HEADING_LINE.test(line) ||
    BULLET_LINE.test(line) ||
    ORDERED_LINE.test(line) ||
    BLOCKQUOTE_LINE.test(line) ||
    THEMATIC_BREAK_LINE.test(line) ||
    TABLE_ROW_LINE.test(line)
  );
}

function parseBlocks(lines: readonly string[], state: ParseState): readonly WysiwygBlock[] {
  const blocks: WysiwygBlock[] = [];
  let cursor = 0;

  while (cursor < lines.length) {
    const line = lines[cursor] ?? "";
    if (isBlankLine(line)) {
      cursor += 1;
      continue;
    }

    if (leadingSpaceCount(line) === 0) {
      if (FENCE_LINE.test(line)) {
        const parsed = parseCodeBlock(lines, cursor, state);
        blocks.push(...parsed.blocks);
        cursor = parsed.nextIndex;
        continue;
      }

      const headingMatch = HEADING_LINE.exec(line);
      if (headingMatch !== null) {
        const level = (headingMatch[1] ?? "#").length;
        blocks.push({
          id: nextBlockId(state),
          kind: "heading",
          level: Math.min(6, Math.max(1, level)) as 1 | 2 | 3 | 4 | 5 | 6,
          children: parseInlineSpans((headingMatch[2] ?? "").trim()),
        });
        cursor += 1;
        continue;
      }

      if (THEMATIC_BREAK_LINE.test(line)) {
        blocks.push({ id: nextBlockId(state), kind: "thematic-break" });
        cursor += 1;
        continue;
      }

      if (BLOCKQUOTE_LINE.test(line)) {
        const parsed = parseBlockquote(lines, cursor, state);
        blocks.push(...parsed.blocks);
        cursor = parsed.nextIndex;
        continue;
      }

      if (
        TABLE_ROW_LINE.test(line) &&
        TABLE_SEPARATOR_LINE.test(lines[cursor + 1] ?? "")
      ) {
        const parsed = parseTable(lines, cursor, state);
        blocks.push(...parsed.blocks);
        cursor = parsed.nextIndex;
        continue;
      }

      if (BULLET_LINE.test(line)) {
        const parsed = parseBulletList(lines, cursor, state);
        blocks.push(...parsed.blocks);
        cursor = parsed.nextIndex;
        continue;
      }

      if (ORDERED_LINE.test(line)) {
        const parsed = parseOrderedList(lines, cursor, state);
        blocks.push(...parsed.blocks);
        cursor = parsed.nextIndex;
        continue;
      }
    }

    const paragraphLines: string[] = [];
    while (cursor < lines.length && !startsBlockAt(lines, cursor)) {
      paragraphLines.push(lines[cursor] ?? "");
      cursor += 1;
    }
    if (paragraphLines.length === 0) {
      blocks.push({
        id: nextBlockId(state),
        kind: "paragraph",
        children: parseInlineSpans(line),
      });
      cursor += 1;
      continue;
    }
    blocks.push({
      id: nextBlockId(state),
      kind: "paragraph",
      children: parseInlineSpans(paragraphLines.join("\n")),
    });
  }

  return blocks;
}

// ============================================================================
// Block serialization
// ============================================================================

function serializeListItemContent(listItem: WysiwygListItem): string {
  const checkbox =
    listItem.checked === undefined ? "" : listItem.checked ? "[x] " : "[ ] ";
  return `${checkbox}${serializeInlineSpans(listItem.children)}`;
}

function serializeBlockLines(block: WysiwygBlock, indent: number): readonly string[] {
  const prefix = " ".repeat(indent);

  switch (block.kind) {
    case "heading":
      return [`${prefix}${"#".repeat(block.level)} ${serializeInlineSpans(block.children)}`];

    case "paragraph":
      return [`${prefix}${serializeInlineSpans(block.children)}`];

    case "thematic-break":
      return [`${prefix}---`];

    case "code-block": {
      const fence = block.fence ?? "```";
      const language = block.language.trim();
      const codeLines = block.code.length > 0 ? block.code.split("\n") : [];
      return [
        `${prefix}${fence}${language}`,
        ...codeLines.map((line) => (line.length > 0 ? `${prefix}${line}` : line)),
        `${prefix}${fence}`,
      ];
    }

    case "blockquote":
      return block.lines.map((line) => {
        const content = serializeInlineSpans(line);
        return content.length > 0 ? `${prefix}> ${content}` : `${prefix}>`;
      });

    case "callout": {
      const lines = [`${prefix}> [!${CALLOUT_MARKER_BY_TONE[block.tone]}]`];
      if (block.title !== undefined) {
        lines.push(`${prefix}> **${serializeInlineSpans(block.title)}**`);
      }
      for (const line of block.lines) {
        const content = serializeInlineSpans(line);
        lines.push(content.length > 0 ? `${prefix}> ${content}` : `${prefix}>`);
      }
      return lines;
    }

    case "table": {
      const renderRow = (cells: readonly (readonly WysiwygInlineSpan[])[]): string => {
        const rendered = cells.map((cell) => {
          const text = serializeInlineSpans(cell).replace(/\|/gu, "\\|");
          return text.length > 0 ? ` ${text} ` : " ";
        });
        return `${prefix}|${rendered.join("|")}|`;
      };
      const separator = `|${block.alignments
        .map((alignment) => ` ${TABLE_ALIGNMENT_MARKERS[alignment]} `)
        .join("|")}|`;
      return [
        renderRow(block.headers),
        `${prefix}${separator}`,
        ...block.rows.map((row) => renderRow(row)),
      ];
    }

    case "bullet-list": {
      const marker = block.marker ?? "-";
      const itemIndent = indent + marker.length + 1;
      const lines: string[] = [];
      for (const listItem of block.items) {
        lines.push(`${prefix}${marker} ${serializeListItemContent(listItem)}`);
        for (const subBlock of listItem.subBlocks ?? []) {
          lines.push(...serializeBlockLines(subBlock, itemIndent));
        }
      }
      return lines;
    }

    case "ordered-list": {
      const delimiter = block.delimiter ?? ".";
      const start = block.start ?? 1;
      const lines: string[] = [];
      block.items.forEach((listItem, index) => {
        const markerText = `${start + index}${delimiter}`;
        lines.push(`${prefix}${markerText} ${serializeListItemContent(listItem)}`);
        for (const subBlock of listItem.subBlocks ?? []) {
          lines.push(...serializeBlockLines(subBlock, indent + markerText.length + 1));
        }
      });
      return lines;
    }

    default:
      return [];
  }
}

function serializeBlock(block: WysiwygBlock): string {
  return serializeBlockLines(block, 0).join("\n");
}

function isEmptyParagraph(block: WysiwygBlock): boolean {
  return block.kind === "paragraph" && serializeInlineSpans(block.children).trim().length === 0;
}

// ============================================================================
// Public codec
// ============================================================================

interface LeadingTitleResult {
  readonly title: string;
  readonly hasLeadingH1: boolean;
  readonly lines: readonly string[];
}

function extractLeadingTitle(lines: readonly string[]): LeadingTitleResult {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (isBlankLine(line)) {
      continue;
    }
    const headingMatch = HEADING_LINE.exec(line);
    if (headingMatch !== null && (headingMatch[1] ?? "").length === 1) {
      const rest = [...lines];
      rest[index] = "";
      return {
        // Never trimmed: a trailing space is a real keystroke while the author types a new word.
        title: headingMatch[2] ?? "",
        hasLeadingH1: true,
        lines: rest,
      };
    }
    break;
  }
  return { title: "", hasLeadingH1: false, lines };
}

/**
 * Parses canonical `wiki/**\/*.md` Markdown into the locked `WysiwygDocumentModel`.
 *
 * The leading `# H1` is lifted into `properties.title` (and flagged by `hasLeadingH1`) so the
 * visual editor can present it as a structured Title field instead of raw Markdown; every
 * remaining block is parsed into the nine-kind `WysiwygBlock` union.
 */
export function parseMarkdownToDocumentModel(rawMarkdown: string): WysiwygDocumentModel {
  const source = rawMarkdown.replace(/\r\n/gu, "\n");
  const fence = FRONTMATTER_FENCE.exec(source);
  const frontmatterYaml = fence === null ? null : (fence[1] ?? "");
  const body = fence === null ? source : source.slice(fence[0].length);
  const lines = splitTrailingBlankLine(body.split("\n"));
  const entries = frontmatterYaml === null ? EMPTY_YAML_RESULT : splitYamlEntries(frontmatterYaml);
  const leading = extractLeadingTitle(lines);
  const state: ParseState = { seq: 0 };

  return {
    properties: buildProperties(leading.title, entries),
    preservedFrontmatter: buildPreservedFrontmatter(frontmatterYaml, entries),
    blocks: parseBlocks(leading.lines, state),
    hasLeadingH1: leading.hasLeadingH1,
  };
}

/**
 * Serializes a `WysiwygDocumentModel` back into canonical, diff-friendly CommonMark + GFM
 * Markdown with byte-preserved frontmatter (`D001`, `D006`).
 */
export function serializeDocumentModelToMarkdown(model: WysiwygDocumentModel): string {
  const frontmatterBlock = serializeFrontmatterBlock(model);
  const bodyParts: string[] = [];
  if (model.hasLeadingH1) {
    bodyParts.push(`# ${model.properties.title}`);
  }
  for (const block of model.blocks) {
    if (isEmptyParagraph(block)) {
      continue;
    }
    bodyParts.push(serializeBlock(block));
  }
  const body = bodyParts.filter((part) => part.length > 0).join("\n\n");

  if (frontmatterBlock === null) {
    return body.length > 0 ? `${body}\n` : "";
  }
  return body.length > 0 ? `${frontmatterBlock}\n\n${body}\n` : `${frontmatterBlock}\n`;
}

// ============================================================================
// Editing helpers
// ============================================================================

/** Parses a frontmatter-free Markdown body into visual blocks (`WysiwygBodyEditor` input). */
export function parseMarkdownBlocks(markdown: string): readonly WysiwygBlock[] {
  return parseBlocks(splitTrailingBlankLine(markdown.replace(/\r\n/gu, "\n").split("\n")), {
    seq: 0,
  });
}

/** Serializes visual blocks back to a frontmatter-free Markdown body. */
export function serializeBlocksToMarkdown(blocks: readonly WysiwygBlock[]): string {
  const parts = blocks
    .filter((block) => !isEmptyParagraph(block))
    .map((block) => serializeBlock(block))
    .filter((part) => part.length > 0);
  return parts.length > 0 ? `${parts.join("\n\n")}\n` : "";
}

/** Returns the inline Markdown source for one block, used by the focused inline editor. */
export function blockInlineMarkdown(block: WysiwygBlock): string {
  switch (block.kind) {
    case "heading":
    case "paragraph":
      return serializeInlineSpans(block.children);
    case "bullet-list":
    case "ordered-list":
      return block.items.map((item) => serializeInlineSpans(item.children)).join("\n");
    case "blockquote":
      return block.lines.map((line) => serializeInlineSpans(line)).join("\n");
    case "callout":
      return block.lines.map((line) => serializeInlineSpans(line)).join("\n");
    case "code-block":
      return block.code;
    case "table":
      return block.headers.map((cell) => serializeInlineSpans(cell)).join(" | ");
    case "thematic-break":
      return "";
    default:
      return "";
  }
}

/** Creates a fresh deterministic block id that cannot collide with the given blocks. */
export function nextWysiwygBlockId(blocks: readonly WysiwygBlock[]): string {
  let highest = 0;
  const visit = (value: string): void => {
    const numeric = Number(value.replace(/^wy-/u, ""));
    if (Number.isFinite(numeric) && numeric > highest) {
      highest = numeric;
    }
  };
  const walkBlocks = (list: readonly WysiwygBlock[]): void => {
    for (const block of list) {
      visit(block.id);
      if (block.kind === "bullet-list" || block.kind === "ordered-list") {
        for (const item of block.items) {
          visit(item.id);
          if (item.subBlocks !== undefined) {
            walkBlocks(item.subBlocks);
          }
        }
      }
    }
  };
  walkBlocks(blocks);
  return `wy-${highest + 1}`;
}

/** Builds an empty paragraph block ready for `/`-menu or plain prose input. */
export function createParagraphBlock(id: string, children: readonly WysiwygInlineSpan[] = []): WysiwygBlock {
  return { id, kind: "paragraph", children };
}

/** Maps a delivery filter value onto the ontology enum (properties-bar dropdown helper). */
export function isWysiwygDeliveryState(value: string): value is DeliveryState {
  return (DELIVERY_STATES as readonly string[]).includes(value);
}
