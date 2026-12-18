/**
 * Pure, Deterministic Tactile Reader & Library (`atlas`) Helpers (`WOS-22`, upgraded in `WOS-27`).
 *
 * Deliberately free of React and `node:*` imports so the module stays pure inside the
 * browser Lazy-CJS bundle (`landmine-dsh-client-lazy-cjs-and-ui-primitives-ban`).
 */

import type {
  GraphEdgeRecord,
  NodeCatalogItem,
  NodeDigestRecord,
  NodeGetResult,
  ProseSimplifyParams,
  ProseSimplifyResult,
  WikilinkRecord,
  WikiWebScopeMode,
} from "../../contracts.js";
import { estimateUtf8Tokens } from "../../contracts.js";
import type {
  EpistemicStatus,
  LinkVerb,
  NodeType,
  WikiNode,
} from "@wikiwiz/core/contracts/ontology.js";
import { LINK_VERBS } from "@wikiwiz/core/contracts/ontology.js";
import type {
  NodeTitleIndex,
  WikiWizDraftSeed,
  WikiWizRpcClient,
} from "../../contracts.js";
import {
  cleanDisplayTitle,
  type DocumentTocHeading,
  extractHumanThesis,
  formatNodeTypeLabel,
  groupScopesForHumans,
  resolveNodeNavTitle,
  snapExcerptToCompleteSentences,
  spineChapterForNodeType,
  stripMarkdownInlineFormatting,
  WIKIWIZ_SPINE_CHAPTERS,
  type WikiWizChapterMeta,
  type WikiWizSpineChapterId,
} from "../../design-system/human-labels.js";

export const ATLAS_CATALOG_LIMIT = 100;

/** Quiet 2-stop primary switch above the article headline (`D005` / `WOS-27`). */
export const ATLAS_PRIMARY_READER_MODES = ["article", "keypoints"] as const;
export type AtlasPrimaryReaderMode = (typeof ATLAS_PRIMARY_READER_MODES)[number];

/** Full reader mode union (`"source"` is tucked into a subtle secondary action). */
export const ATLAS_READER_MODES = ["article", "keypoints", "source"] as const;
export type AtlasReaderMode = (typeof ATLAS_READER_MODES)[number];

export interface AtlasScopeParams {
  readonly scopeMode: WikiWebScopeMode;
  readonly workspacePath?: string;
}

/**
 * Builds the locked `NodesListParams` / `NodeGetParams` scope slice:
 * `unified-wizos` vs `workspace` mode plus an optional explicit workspace path.
 */
export function buildScopeParams(scope: {
  readonly mode: WikiWebScopeMode;
  readonly workspacePath?: string;
}): AtlasScopeParams {
  return {
    scopeMode: scope.mode,
    ...(scope.workspacePath ? { workspacePath: scope.workspacePath } : {}),
  };
}

export function scopeModeLabelKey(
  mode: WikiWebScopeMode,
): "scopeModeUnified" | "scopeModeWorkspace" {
  return mode === "workspace" ? "scopeModeWorkspace" : "scopeModeUnified";
}

/**
 * Strips raw inline Markdown delimiters (backticks and bold/italic asterisks) from titles
 * displayed in compact navigation rows, connection chips, and tooltips so raw punctuation
 * never leaks into human labels (`spec-human-ui-and-reading-ergonomics` §4).
 */
export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/(^|\s)\*([^*]+)\*(?=\s|$)/gu, "$1$2")
    .trim();
}

/**
 * Selects the default document to open when `selectedNodeId` is `null` so the reader
 * never greets humans with an empty `"Select a node"` box:
 * 1. Local active `vision` node (`!inherited`)
 * 2. Any active `vision` node
 * 3. First active (`status !== "archived" && status !== "superseded"`) document
 * 4. First catalog item, or `null` when the catalog is empty
 */
export function pickDefaultLibraryNode(
  items: readonly NodeCatalogItem[],
): string | null {
  if (items.length === 0) {
    return null;
  }
  const active = items.filter(
    (item) => item.status !== "archived" && item.status !== "superseded",
  );
  const localVision = active.find((item) => item.type === "vision" && !item.inherited);
  if (localVision) {
    return localVision.id;
  }
  const anyVision = active.find((item) => item.type === "vision");
  if (anyVision) {
    return anyVision.id;
  }
  if (active[0]) {
    return active[0].id;
  }
  return items[0]?.id ?? null;
}

export interface GroupedChapterBucket {
  readonly chapter: WikiWizChapterMeta<WikiWizSpineChapterId>;
  readonly items: readonly NodeCatalogItem[];
}

function whyChapterPriority(item: NodeCatalogItem): number {
  switch (item.type) {
    case "vision":
      return 0;
    case "principle":
      return 1;
    case "problem":
      return 2;
    case "persona":
      return 3;
    case "evidence":
      return 4;
    case "metric":
      return 5;
    default:
      return 6;
  }
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortChapterItems(
  chapterId: WikiWizSpineChapterId,
  items: readonly NodeCatalogItem[],
  preserveSearchRank: boolean,
): readonly NodeCatalogItem[] {
  if (preserveSearchRank || items.length <= 1) {
    return items;
  }
  const copy = [...items];
  copy.sort((left, right) => {
    const leftInactive = left.status === "superseded" || left.status === "archived" ? 1 : 0;
    const rightInactive = right.status === "superseded" || right.status === "archived" ? 1 : 0;
    if (leftInactive !== rightInactive) {
      return leftInactive - rightInactive;
    }
    if (chapterId === "why-we-build") {
      const pDiff = whyChapterPriority(left) - whyChapterPriority(right);
      if (pDiff !== 0) {
        return pDiff;
      }
    }
    if (chapterId === "decisions") {
      const leftCode = cleanDisplayTitle(left.title).codeTag ?? left.id;
      const rightCode = cleanDisplayTitle(right.title).codeTag ?? right.id;
      const codeDiff = compareCodeUnits(leftCode, rightCode);
      if (codeDiff !== 0) {
        return codeDiff;
      }
    }
    const leftTitle = cleanDisplayTitle(left.title).headline;
    const rightTitle = cleanDisplayTitle(right.title).headline;
    const titleDiff = compareCodeUnits(leftTitle, rightTitle);
    return titleDiff !== 0 ? titleDiff : compareCodeUnits(left.id, right.id);
  });
  return copy;
}

/**
 * Buckets catalog items into Sprint 2's sentence-case `WIKIWIZ_SPINE_CHAPTERS`
 * (*Foundations*, *Live systems*, *Decisions*, *Guardrails*, *Future direction*, *Working notes*),
 * omitting empty chapters so navigation stays calm (`D005`).
 */
export function groupCatalogBySpineChapter(
  items: readonly NodeCatalogItem[],
  preserveSearchRank = false,
): readonly GroupedChapterBucket[] {
  const map = new Map<WikiWizSpineChapterId, NodeCatalogItem[]>();
  for (const item of items) {
    const chapterId = spineChapterForNodeType(item.type);
    const list = map.get(chapterId);
    if (list) {
      list.push(item);
    } else {
      map.set(chapterId, [item]);
    }
  }

  const buckets: GroupedChapterBucket[] = [];
  for (const chapter of WIKIWIZ_SPINE_CHAPTERS) {
    const raw = map.get(chapter.id);
    if (raw && raw.length > 0) {
      buckets.push({
        chapter,
        items: sortChapterItems(chapter.id, raw, preserveSearchRank),
      });
    }
  }
  return buckets;
}

const L1_FALLBACK_MAX_LINES = 10;
const L1_FALLBACK_MAX_CHARS = 900;

/**
 * Deterministic human-readable `L1` summary fallback when `.wikiwiz/index.sqlite`
 * does not yet hold a prebuilt `NodeDigestRecord`.
 */
export function deriveL1Digest(node: WikiNode): string {
  const paragraphs = node.body
    .split(/\r?\n[ \t]*\r?\n/u)
    .map((block) => block.trim())
    .filter(
      (block) =>
        block.length > 0 &&
        !block.startsWith("# ") &&
        !block.startsWith("```") &&
        block !== "---",
    );

  const selected: string[] = [];
  let usedChars = 0;
  for (const block of paragraphs) {
    if (selected.length >= L1_FALLBACK_MAX_LINES) {
      break;
    }
    if (usedChars + block.length > L1_FALLBACK_MAX_CHARS && selected.length > 0) {
      break;
    }
    selected.push(block);
    usedChars += block.length + 2;
  }

  if (selected.length === 0) {
    return node.body.trim();
  }
  return selected.join("\n\n");
}

/**
 * Strips `deterministic-v1` machine metadata headers (`node:`, `title:`, `type: ... | delivery: none`,
 * `invariants:`, `links:`) from a sidecar `l1Digest` so key-point fallbacks render clean prose.
 */
export function cleanDigestForExecutiveSummary(
  l1Digest: string,
  node: WikiNode,
): string {
  const trimmed = l1Digest.trim();
  if (trimmed.length === 0) {
    return deriveL1Digest(node);
  }

  const summaryMarker = /(?:^|\r?\n)summary:\s*\r?\n/u.exec(trimmed);
  if (summaryMarker) {
    const afterSummary = trimmed
      .slice(summaryMarker.index + summaryMarker[0].length)
      .trim();
    if (afterSummary.length > 0) {
      return afterSummary;
    }
  }

  if (/^node:\s+\S+\r?\ntitle:/u.test(trimmed)) {
    return deriveL1Digest(node);
  }

  return trimmed;
}

export interface AtlasResolvedTiers {
  readonly l0Signature: string;
  readonly l1SummaryMarkdown: string;
  readonly l2RawMarkdown: string;
  readonly tokens: {
    readonly l0: number;
    readonly l1: number;
    readonly l2: number;
  };
  readonly derived: boolean;
}

export function resolveAtlasTiers(
  node: WikiNode,
  digest: NodeDigestRecord | null,
): AtlasResolvedTiers {
  const l0Signature = digest?.l0Signature ?? "";
  const rawL1 = digest?.l1Digest ?? deriveL1Digest(node);
  const l1SummaryMarkdown = cleanDigestForExecutiveSummary(rawL1, node);
  const l2RawMarkdown = node.rawMarkdown;

  return {
    derived: digest === null,
    l0Signature,
    l1SummaryMarkdown,
    l2RawMarkdown,
    tokens: {
      l0: digest?.l0Tokens ?? estimateUtf8Tokens(l0Signature),
      l1: digest?.l1Tokens ?? estimateUtf8Tokens(rawL1),
      l2: digest?.l2Tokens ?? estimateUtf8Tokens(l2RawMarkdown),
    },
  };
}

export interface AtlasEdgeGroup {
  readonly verb: LinkVerb;
  readonly edges: readonly GraphEdgeRecord[];
}

/** Groups typed edges by `LinkVerb` in canonical ontology order. */
export function groupEdgesByVerb(
  edges: readonly GraphEdgeRecord[],
): readonly AtlasEdgeGroup[] {
  const buckets = new Map<LinkVerb, GraphEdgeRecord[]>();
  for (const edge of edges) {
    const bucket = buckets.get(edge.verb);
    if (bucket) {
      bucket.push(edge);
    } else {
      buckets.set(edge.verb, [edge]);
    }
  }
  const groups: AtlasEdgeGroup[] = [];
  for (const verb of LINK_VERBS) {
    const bucket = buckets.get(verb);
    if (bucket && bucket.length > 0) {
      groups.push({ verb, edges: bucket });
    }
  }
  return groups;
}

/**
 * Extracts active replacement decision/node IDs from `inboundEdges` where `verb === "supersedes"`
 * (`replacementNode --supersedes--> currentNode`).
 */
export function extractSupersededByIds(
  inboundEdges: readonly GraphEdgeRecord[],
): readonly string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const edge of inboundEdges) {
    if (edge.verb === "supersedes" && !edge.isExternalUri && !seen.has(edge.sourceId)) {
      seen.add(edge.sourceId);
      ids.push(edge.sourceId);
    }
  }
  return ids;
}

/**
 * Returns deduplicated source node IDs that cite the current node via inline `[[wikilink]]`
 * prose without already appearing in `inboundEdges`.
 */
export function extraInboundWikilinkSources(
  currentNodeId: string,
  inboundEdges: readonly GraphEdgeRecord[],
  inboundWikilinks: readonly WikilinkRecord[],
): readonly string[] {
  const covered = new Set<string>([currentNodeId]);
  for (const edge of inboundEdges) {
    if (!edge.isExternalUri) {
      covered.add(edge.sourceId);
    }
  }
  const sources: string[] = [];
  for (const wl of inboundWikilinks) {
    if (!covered.has(wl.sourceId)) {
      covered.add(wl.sourceId);
      sources.push(wl.sourceId);
    }
  }
  return sources;
}

// ============================================================================
// Sprint 2 Read-Along Scroll Geometry & Selection Pill Positioning (`WOS-27`)
// ============================================================================

export function computeScrollProgress(metrics: {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}): number {
  const maxScroll = metrics.scrollHeight - metrics.clientHeight;
  if (!Number.isFinite(maxScroll) || maxScroll <= 0) {
    return metrics.scrollTop > 0 ? 1 : 0;
  }
  const ratio = metrics.scrollTop / maxScroll;
  if (!Number.isFinite(ratio)) {
    return 0;
  }
  return Math.min(1, Math.max(0, ratio));
}

export function pickActiveTocHeading(
  headings: readonly DocumentTocHeading[],
  offsets: ReadonlyArray<{ readonly anchorId: string; readonly top: number }>,
  activationThresholdPx = 120,
): string | null {
  if (headings.length === 0) {
    return null;
  }
  if (offsets.length === 0) {
    return headings[0]?.anchorId ?? null;
  }
  const topByAnchor = new Map<string, number>();
  for (const entry of offsets) {
    topByAnchor.set(entry.anchorId, entry.top);
  }
  let candidate = headings[0]?.anchorId ?? null;
  for (const heading of headings) {
    const top = topByAnchor.get(heading.anchorId);
    if (top !== undefined && top <= activationThresholdPx) {
      candidate = heading.anchorId;
    }
  }
  return candidate;
}

export interface SelectionBoxRect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export interface SelectionPillPosition {
  readonly top: number;
  readonly left: number;
  readonly adjustedForHeading: boolean;
}

/**
 * Positions the floating selection pill cleanly above the selected prose while guaranteeing
 * zero overlap with `.ww-atlas-article-header` badges or `<h1>`/`<h2>`/`<h3>`/`<h4>` headings
 * (`WOS-27` AC4, `WOS-39`).
 */
export function computeSelectionPillPosition(params: {
  readonly selectionRect: SelectionBoxRect;
  readonly stageRect: SelectionBoxRect;
  readonly headingRects: readonly SelectionBoxRect[];
  readonly headerRect?: SelectionBoxRect | null;
  readonly pillWidth?: number;
  readonly pillHeight?: number;
  readonly gap?: number;
}): SelectionPillPosition {
  const pillWidth = params.pillWidth ?? 336;
  const pillHeight = params.pillHeight ?? 36;
  const gap = params.gap ?? 10;

  const stageWidth = Math.max(pillWidth, params.stageRect.right - params.stageRect.left);
  const selTop = params.selectionRect.top - params.stageRect.top;
  const selBottom = params.selectionRect.bottom - params.stageRect.top;
  const selWidth = Math.max(0, params.selectionRect.right - params.selectionRect.left);
  const selCenterX = params.selectionRect.left - params.stageRect.left + selWidth / 2;

  const maxLeft = Math.max(0, stageWidth - pillWidth);
  const left = Math.min(maxLeft, Math.max(0, Math.round(selCenterX - pillWidth / 2)));

  let top = Math.round(selTop - pillHeight - gap);
  let adjustedForHeading = false;

  const obstacleRects: readonly SelectionBoxRect[] = params.headerRect
    ? [params.headerRect, ...params.headingRects]
    : params.headingRects;

  const relativeObstacles = obstacleRects
    .map((rect) => ({
      top: rect.top - params.stageRect.top,
      bottom: rect.bottom - params.stageRect.top,
      left: rect.left - params.stageRect.left,
      right: rect.right - params.stageRect.left,
    }))
    .sort((a, b) => b.bottom - a.bottom);

  const collidesWithAny = (candidateTop: number): boolean =>
    relativeObstacles.some(
      (obs) =>
        left < obs.right + 4 &&
        left + pillWidth > obs.left - 4 &&
        candidateTop < obs.bottom + 4 &&
        candidateTop + pillHeight > obs.top - 4,
    );

  for (const obstacle of relativeObstacles) {
    const overlapsHorizontally = left < obstacle.right + 4 && left + pillWidth > obstacle.left - 4;
    const overlapsVertically = top < obstacle.bottom + 4 && top + pillHeight > obstacle.top - 4;
    if (overlapsHorizontally && overlapsVertically) {
      top = Math.round(obstacle.top - pillHeight - 8);
      adjustedForHeading = true;
    }
  }

  if (top < 4) {
    const candidateTop = 4;
    const collidesSelectionAtTop =
      candidateTop < selBottom + 2 && candidateTop + pillHeight > selTop - 2;
    if (collidesWithAny(candidateTop) || collidesSelectionAtTop) {
      let belowTop = Math.round(selBottom + gap);
      if (params.headerRect) {
        const relHeaderBottom = params.headerRect.bottom - params.stageRect.top;
        if (
          left < params.headerRect.right - params.stageRect.left + 4 &&
          left + pillWidth > params.headerRect.left - params.stageRect.left - 4 &&
          belowTop < relHeaderBottom + 6
        ) {
          belowTop = Math.round(relHeaderBottom + 6);
        }
      }
      top = belowTop;
      adjustedForHeading = true;
    } else {
      top = candidateTop;
    }
  }

  return { top, left, adjustedForHeading };
}

// ============================================================================
// Right-Margin `L1` Peek Summary & Real `prose.simplify` RPC Helpers (`WOS-39`)
// ============================================================================

/**
 * Extracts a concise 1–2 sentence `L1` summary from a `NodeCatalogItem` when available,
 * returning `null` when the caller should fall back to `rpc.getNode({ nodeId, resolution: "L1" })`.
 */
export function resolveCatalogItemPeekSummary(
  item: NodeCatalogItem | undefined,
  catalogIndex?: NodeTitleIndex,
): string | null {
  if (!item) {
    return null;
  }
  if (item.l1Summary && item.l1Summary.trim().length > 0) {
    const snapped = snapExcerptToCompleteSentences(item.l1Summary, 220, catalogIndex);
    if (snapped.length > 0) {
      return snapped;
    }
  }
  const l0Thesis = extractHumanThesis(item.l0Signature, item.title);
  if (l0Thesis.length > 0) {
    const snapped = snapExcerptToCompleteSentences(l0Thesis, 220, catalogIndex);
    if (snapped.length > 0) {
      return snapped;
    }
  }
  return null;
}

/**
 * Resolves a human-readable `L1` summary from `nodes.get` (`resolution: "L1"`) so existing
 * vault documents never fall back to placeholder text (`WOS-39`).
 */
export function resolvePeekSummaryFromNodeResult(
  result: NodeGetResult | null | undefined,
  catalogIndex?: NodeTitleIndex,
): string | null {
  const node = result?.node;
  if (!node) {
    return null;
  }
  const l1Markdown = cleanDigestForExecutiveSummary(result?.digest?.l1Digest ?? "", node);
  const candidateBlocks = l1Markdown
    .split(/\r?\n[ \t]*\r?\n/u)
    .map((block) =>
      block
        .split(/\r?\n/u)
        .filter((line) => !/^\s*#{1,6}\s+/u.test(line) && !/^\s*```/u.test(line))
        .join(" ")
        .trim(),
    )
    .filter((block) => block.length >= 12 && block !== "---");

  for (const block of candidateBlocks) {
    const snapped = snapExcerptToCompleteSentences(block, 220, catalogIndex);
    if (snapped.length >= 12) {
      return snapped;
    }
  }

  const l0Thesis = extractHumanThesis(result?.digest?.l0Signature, node.title);
  if (l0Thesis.length > 0) {
    return snapExcerptToCompleteSentences(l0Thesis, 220, catalogIndex);
  }

  const grouped = groupScopesForHumans(node.scopes);
  const scopeParts = [
    ...grouped.domains.map((d) => d.replace(/-/gu, " ")),
    ...grouped.surfaces.map((s) => s.replace(/-/gu, " ")),
    ...grouped.paths.slice(0, 2),
  ];
  const typeLabel = formatNodeTypeLabel(node.type);
  if (scopeParts.length > 0) {
    return `${typeLabel} governing ${scopeParts.slice(0, 3).join(", ")}.`;
  }
  return `${typeLabel} in ${node.provenance.relativePath}.`;
}

/**
 * Invokes the Host `prose.simplify` RPC (`ctx.llm`) to rewrite a selected passage for clarity
 * while preserving backtick identifiers and `[[wikilinks]]` (`WOS-33` / `WOS-34` / `WOS-39`).
 */
export async function rewritePassageSimpler(
  rpc: Pick<WikiWizRpcClient, "call"> & Partial<Pick<WikiWizRpcClient, "simplifyProse">>,
  params: ProseSimplifyParams,
): Promise<ProseSimplifyResult> {
  const payload: ProseSimplifyParams = {
    passage: params.passage.trim(),
    ...(params.nodeTitle ? { nodeTitle: params.nodeTitle } : {}),
    ...(params.nodeId ? { nodeId: params.nodeId } : {}),
    ...(params.nodeType ? { nodeType: params.nodeType } : {}),
    ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
  };
  return rpc.call("prose.simplify", payload);
}

export interface MarkdownPassageMatch {
  readonly startOffset: number;
  readonly endOffset: number;
  /** 1-based line number in `rawMarkdown` for editor pre-scrolling. */
  readonly startLine: number;
  readonly matchedSlice: string;
}

function lineNumberAtOffset(source: string, offset: number): number {
  let line = 1;
  const limit = Math.min(source.length, Math.max(0, offset));
  for (let i = 0; i < limit; i += 1) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

function stripInlineWithNavTitles(raw: string, catalogIndex?: NodeTitleIndex): string {
  const withNav = raw
    .replace(/`\[\[([^\]]+)\]\]`/gu, (_m, id: string) => resolveNodeNavTitle(id.trim(), catalogIndex))
    .replace(/\[\[([^\]]+)\]\]/gu, (_m, id: string) => resolveNodeNavTitle(id.trim(), catalogIndex));
  return stripMarkdownInlineFormatting(withNav, catalogIndex);
}

/**
 * Finds the character range and 1-based line number of a selected rendered passage inside
 * `rawMarkdown`, tolerating inline Markdown tokens (`**bold**`, `` `code` ``, `[[wikilink]]`).
 */
export function findPassageRangeInMarkdown(
  rawMarkdown: string,
  selectedPassage: string,
  catalogIndex?: NodeTitleIndex,
): MarkdownPassageMatch | null {
  const needle = selectedPassage.trim();
  if (needle.length === 0 || rawMarkdown.length === 0) {
    return null;
  }

  // 1. Exact literal match
  const exactIdx = rawMarkdown.indexOf(needle);
  if (exactIdx !== -1) {
    return {
      startOffset: exactIdx,
      endOffset: exactIdx + needle.length,
      startLine: lineNumberAtOffset(rawMarkdown, exactIdx),
      matchedSlice: rawMarkdown.slice(exactIdx, exactIdx + needle.length),
    };
  }

  // 2. Normalized plain-text line / paragraph match (strips **bold**, `code`, [[wikilinks]])
  const normalizedNeedle = stripMarkdownInlineFormatting(needle, catalogIndex).toLowerCase();
  const navNormalizedNeedle = stripInlineWithNavTitles(needle, catalogIndex).toLowerCase();
  if (normalizedNeedle.length === 0 && navNormalizedNeedle.length === 0) {
    return null;
  }

  const lines = rawMarkdown.split("\n");
  let offset = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const bodySlice = line.replace(/^(?:[-*+]|\d+[.)]|#+|>)\s+/u, "");
    const strippedLine = stripMarkdownInlineFormatting(bodySlice, catalogIndex).toLowerCase();
    const navStrippedLine = stripInlineWithNavTitles(bodySlice, catalogIndex).toLowerCase();
    const matches =
      (normalizedNeedle.length > 0 && strippedLine.includes(normalizedNeedle)) ||
      (navNormalizedNeedle.length > 0 && navStrippedLine.includes(navNormalizedNeedle));
    if (matches) {
      const prefixMatch = /^(?:\s*(?:[-*+]|\d+[.)]|#+|>)\s+)/u.exec(line);
      const prefixLen = prefixMatch?.[0]?.length ?? 0;
      const lineStart = offset + prefixLen;
      const lineEnd = offset + line.replace(/\r$/u, "").length;
      return {
        startOffset: lineStart,
        endOffset: lineEnd,
        startLine: i + 1,
        matchedSlice: rawMarkdown.slice(lineStart, lineEnd),
      };
    }
    offset += line.length + 1;
  }

  return null;
}

export function replaceSelectedPassageInMarkdown(
  rawMarkdown: string,
  selectedPassage: string,
  replacement: string,
  catalogIndex?: NodeTitleIndex,
): {
  readonly updatedMarkdown: string;
  readonly replaced: boolean;
  readonly startLine: number;
} {
  const match = findPassageRangeInMarkdown(rawMarkdown, selectedPassage, catalogIndex);
  if (!match) {
    return {
      updatedMarkdown: rawMarkdown,
      replaced: false,
      startLine: 1,
    };
  }
  const updatedMarkdown =
    rawMarkdown.slice(0, match.startOffset) +
    replacement +
    rawMarkdown.slice(match.endOffset);
  return {
    updatedMarkdown,
    replaced: true,
    startLine: match.startLine,
  };
}

// ============================================================================
// Draft Seed Helper (`Blind spots -> Draft spec` / `⌘K` Scratch Note)
// ============================================================================

export interface DraftSeedEditorDefaults {
  readonly nodeId: string;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetRelativePath: string;
  readonly rawMarkdown: string;
  readonly scopesText: string;
}

function directoryForNodeType(type: NodeType): string {
  switch (type) {
    case "spec":
      return "specs";
    case "decision":
      return "decisions";
    case "architecture":
      return "architecture";
    case "playbook":
      return "playbooks";
    case "landmine":
      return "landmines";
    case "non-goal":
      return "non-goals";
    case "vision":
      return "vision";
    case "principle":
      return "principles";
    case "glossary":
      return "glossary";
    case "strategic-bet":
      return "strategic-bets";
    default:
      return "notes";
  }
}

export function buildDraftSeedInitialValues(seed: WikiWizDraftSeed): DraftSeedEditorDefaults {
  const candidateNodeType: NodeType =
    seed.suggestedType ?? (seed.scopes.length > 0 ? "spec" : "note");
  const candidateEpistemicStatus: EpistemicStatus =
    candidateNodeType === "note" ? "exploratory" : "active-truth";

  const title =
    seed.suggestedTitle?.trim() ||
    (candidateNodeType === "spec" ? "New specification" : "New working note");
  const slugBase = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
  const prefix = candidateNodeType === "spec" ? "spec" : candidateNodeType === "note" ? "note" : candidateNodeType;
  const nodeId = slugBase.startsWith(`${prefix}-`)
    ? slugBase
    : `${prefix}-${slugBase || "draft"}`;
  const folder = directoryForNodeType(candidateNodeType);
  const targetRelativePath = `wiki/${folder}/${nodeId}.md`;
  const scopesText = seed.scopes.join("\n");
  const rawMarkdown = `# ${title}\n\n## Purpose\n\nDocument the governing contract and invariants for these scopes.\n`;

  return {
    nodeId,
    candidateNodeType,
    candidateEpistemicStatus,
    targetRelativePath,
    rawMarkdown,
    scopesText,
  };
}
