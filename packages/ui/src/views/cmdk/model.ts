/**
 * Pure Keyboard, FTS5 Passage & Synthesis-Mode Helpers for the Search Palette
 * (`src/client/views/cmdk/model.ts`, `WOS-37`).
 *
 * Kept free of React and DOM imports so the same predicates drive the live palette and the
 * offline `node --test` suites.
 */

import type {
  AiChatHandoffPayload,
  CrossVaultProvenance,
  NodeCatalogItem,
  SearchAskCitedResult,
} from "../../contracts.js";

/** Debounce window for typing-driven `nodes.list` FTS5 body search (`WOS-37`). */
export const CMDK_DEBOUNCE_MS = 80;

/** Page size requested from `nodes.list` when searching (`WOS-37`). */
export const CMDK_FTS_RESULT_LIMIT = 24;

/** Maximum characters rendered from an FTS5 `snippet()` body match. */
export const CMDK_SNIPPET_MAX_CHARS = 140;

/** Minimum shape needed to walk a DOM-ish event target under `node --test`. */
interface EventTargetLike {
  readonly tagName?: unknown;
  readonly contentEditable?: unknown;
  readonly isContentEditable?: unknown;
  readonly parentElement?: unknown;
  readonly getAttribute?: (name: string) => string | null;
}

const TEXT_ENTRY_TAGS = new Set(["input", "textarea", "select"]);
const EDITABLE_ATTRIBUTE_VALUES = new Set(["true", "plaintext-only"]);

/**
 * `true` when the keyboard event originated inside a text-entry surface, meaning the palette
 * must stay closed: `input`, `textarea`, `select`, or `[contenteditable="true"]` (`WOS-37`).
 *
 * Walks `parentElement` so typing inside an editor nested in a richer field is still respected.
 */
export function isTextEntryTarget(target: unknown): boolean {
  let node: EventTargetLike | null =
    typeof target === "object" && target !== null ? (target as EventTargetLike) : null;
  let depth = 0;
  while (node !== null && depth < 24) {
    const tagName = typeof node.tagName === "string" ? node.tagName.toLowerCase() : "";
    if (TEXT_ENTRY_TAGS.has(tagName)) {
      return true;
    }
    if (node.contentEditable === "true" || node.contentEditable === "plaintext-only") {
      return true;
    }
    if (node.isContentEditable === true) {
      return true;
    }
    if (typeof node.getAttribute === "function") {
      const attribute = node.getAttribute("contenteditable");
      if (attribute !== null && EDITABLE_ATTRIBUTE_VALUES.has(attribute.toLowerCase())) {
        return true;
      }
    }
    node =
      typeof node.parentElement === "object" && node.parentElement !== null
        ? (node.parentElement as EventTargetLike)
        : null;
    depth += 1;
  }
  return false;
}

export interface PaletteShortcutEvent {
  readonly key?: unknown;
  readonly metaKey?: unknown;
  readonly ctrlKey?: unknown;
  readonly shiftKey?: unknown;
  readonly altKey?: unknown;
  readonly target?: unknown;
}

/**
 * Resolves the palette's global opener (`WOS-37`):
 * - `/` opens the palette unless the keystroke came from a text-entry surface.
 * - `Mod+Shift+K` (`Cmd+Shift+K` / `Ctrl+Shift+K`) opens it from anywhere, including editors,
 *   because the deliberate modifier chord is never accidental typing.
 *
 * `false` means "not a palette shortcut"; the caller leaves the event untouched.
 */
export function isPaletteShortcut(event: PaletteShortcutEvent): boolean {
  const key = typeof event.key === "string" ? event.key : "";
  const hasModifier = event.metaKey === true || event.ctrlKey === true;
  if (hasModifier && event.shiftKey === true && (key === "k" || key === "K")) {
    return true;
  }
  if (!hasModifier && event.shiftKey !== true && event.altKey !== true && key === "/") {
    return !isTextEntryTarget(event.target);
  }
  return false;
}

/**
 * Normalizes a SQLite FTS5 `snippet()` value into a single clean line: strips the
 * `\x01/\x02` and `<b>…</b>` match markers, collapses whitespace, repairs em dashes, and clips.
 */
export function normalizeFtsSnippet(raw: string | undefined | null): string {
  if (typeof raw !== "string") {
    return "";
  }
  const codeTokens: string[] = [];
  const preCleaned = raw
    .replace(/[\u0001\u0002]/gu, "")
    .replace(/<\/?b>/giu, "")
    .replace(/<\/?mark>/giu, "")
    .replace(/<[^>]+>/gu, "")
    .replace(/(?:^|\s)#{1,6}\s+/gu, " ")
    .replace(/\[\[([^\]]+)\]\]/gu, "$1");

  const masked = preCleaned.replace(
    /``([\s\S]*?)``|`([^`]+)`/gu,
    (_m, dbl: string | undefined, sgl: string | undefined) => {
      const token = `\uE000${codeTokens.length}\uE001`;
      codeTokens.push(dbl ?? sgl ?? "");
      return token;
    },
  );

  const stripped = masked
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/\*\*\*([\s\S]*?)\*\*\*/gu, "$1")
    .replace(/___([\s\S]*?)___/gu, "$1")
    .replace(/\*\*([\s\S]*?)\*\*/gu, "$1")
    .replace(/(^|[\s(\["'“‘*])__([\s\S]*?)__(?=$|[\s.,;:!?)\]"'”’*])/gu, "$1$2")
    .replace(/\*([^\s*](?:[^*]*?[^\s*])?)\*/gu, "$1")
    .replace(/(^|[\s(\["'“‘])_(\S(?:[^_]*?\S)?)_(?=$|[\s.,;:!?)\]"'”’])/gu, "$1$2")
    // Strip unmatched/clipped Markdown emphasis or backtick markers from FTS5 snippet() windows.
    .replace(/\*\*/gu, "")
    .replace(/(^|[\s(\["'“‘…])\*+(?=\S)/gu, "$1")
    .replace(/(?<=\S)\*+(?=$|[\s)\]"'”’…]+|[.,;:!?](?=$|\s|…))/gu, "")
    .replace(/`/gu, "");

  const restored = stripped.replace(/\uE000(\d+)\uE001/gu, (_m, idxStr: string) => {
    return codeTokens[Number.parseInt(idxStr, 10)] ?? "";
  });

  const cleaned = restored
    .replace(/\s*\u2014\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length <= CMDK_SNIPPET_MAX_CHARS) {
    return cleaned;
  }
  const clipped = cleaned.slice(0, CMDK_SNIPPET_MAX_CHARS);
  const lastSpace = clipped.lastIndexOf(" ");
  const body = lastSpace >= 24 ? clipped.slice(0, lastSpace) : clipped;
  return `${body.replace(/[,:;·\-\s]+$/u, "")}…`;
}

/**
 * Orders FTS5 body matches by relevance: `lexicalScore` descending (absent scores last), then
 * title, then `nodeId`, so equal-relevance results never reshuffle between renders.
 */
export function sortPassageMatches(
  items: readonly NodeCatalogItem[],
): readonly NodeCatalogItem[] {
  return [...items].sort((left, right) => {
    const leftScore = typeof left.lexicalScore === "number" ? left.lexicalScore : Number.NEGATIVE_INFINITY;
    const rightScore = typeof right.lexicalScore === "number" ? right.lexicalScore : Number.NEGATIVE_INFINITY;
    if (leftScore !== rightScore) {
      return rightScore - leftScore;
    }
    const byTitle = left.title.localeCompare(right.title);
    return byTitle !== 0 ? byTitle : left.id.localeCompare(right.id);
  });
}

/**
 * Drops passage matches whose `nodeId` is already rendered in a chapter group, so one document
 * never appears twice in the same palette open (`WOS-37`).
 */
export function dedupePassageMatches(
  items: readonly NodeCatalogItem[],
  alreadyShownNodeIds: ReadonlySet<string>,
  limit: number = CMDK_FTS_RESULT_LIMIT,
): readonly NodeCatalogItem[] {
  const out: NodeCatalogItem[] = [];
  const seen = new Set<string>();
  for (const item of sortPassageMatches(items)) {
    if (alreadyShownNodeIds.has(item.id) || seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    out.push(item);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

/** The two honest rendering modes for `search.askCited` (`WOS-33`). */
export type CmdkSynthesisMode = "llm" | "passages-only";

/**
 * Reads `SearchAskCitedResult.synthesisMode`, defaulting to `"llm"` so pre-`WOS-33` receipts
 * keep rendering their grounded answer. Plane B fallback modes (`coding-agent-handoff` /
 * `rules-only`) always resolve to `"passages-only"` (`D023`).
 */
export function resolveSynthesisMode(result: SearchAskCitedResult): CmdkSynthesisMode {
  if (
    result.synthesisMode === "passages-only" ||
    result.plane === "coding-agent-handoff" ||
    result.plane === "rules-only" ||
    (result.handoff !== undefined && result.synthesisMode !== "llm")
  ) {
    return "passages-only";
  }
  return "llm";
}

/** `true` when the palette shows extracted passages instead of a synthesized answer. */
export function isPassagesOnly(result: SearchAskCitedResult): boolean {
  return resolveSynthesisMode(result) === "passages-only";
}

/** `true` when an entry originates from a connected 1-hop project (`D021` §3). */
export function isConnectedHit(item: CrossVaultProvenance): boolean {
  return item.isLocal === false;
}

/** Resolves a human owning-project label for cross-vault provenance badges (`D021` §3). */
export function resolveConnectedWorkspaceLabel(
  item: CrossVaultProvenance,
  fallbackLabel: string,
): string {
  const name = item.owningWorkspaceName?.trim();
  if (name && name.length > 0) {
    return name;
  }
  const id = item.owningWorkspaceId?.trim();
  if (id && id.length > 0) {
    return id;
  }
  return fallbackLabel;
}

/**
 * Merges and deduplicates connected-project hits across catalog matches and FTS5 passage matches,
 * preferring entries that carry a `snippet` and ordering by relevance then title.
 */
export function mergeConnectedSearchHits(
  titleMatches: readonly { readonly item: NodeCatalogItem; readonly score: number }[],
  passageMatches: readonly NodeCatalogItem[],
  limit: number = CMDK_FTS_RESULT_LIMIT,
): readonly NodeCatalogItem[] {
  const byKey = new Map<string, { item: NodeCatalogItem; score: number }>();
  const keyFor = (item: NodeCatalogItem): string =>
    `${item.owningWorkspacePath ?? item.owningWorkspaceId ?? "connected"}::${item.id}`;

  for (const entry of titleMatches) {
    if (!isConnectedHit(entry.item)) {
      continue;
    }
    byKey.set(keyFor(entry.item), { item: entry.item, score: entry.score });
  }

  for (const passage of passageMatches) {
    if (!isConnectedHit(passage)) {
      continue;
    }
    const key = keyFor(passage);
    const existing = byKey.get(key);
    const lexicalBonus =
      typeof passage.lexicalScore === "number" ? passage.lexicalScore : 0;
    if (existing) {
      byKey.set(key, {
        item: {
          ...existing.item,
          ...(passage.snippet !== undefined ? { snippet: passage.snippet } : {}),
          ...(passage.lexicalScore !== undefined ? { lexicalScore: passage.lexicalScore } : {}),
        },
        score: existing.score + lexicalBonus,
      });
    } else {
      byKey.set(key, { item: passage, score: lexicalBonus });
    }
  }

  return [...byKey.values()]
    .sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      const byTitle = left.item.title.localeCompare(right.item.title);
      return byTitle !== 0 ? byTitle : left.item.id.localeCompare(right.item.id);
    })
    .slice(0, limit)
    .map((entry) => entry.item);
}

/**
 * Ensures a valid `AiChatHandoffPayload` exists when `search.askCited` reports
 * `plane: "coding-agent-handoff"` (`D023` §1).
 */
export function resolveAskChatHandoff(
  query: string,
  result: SearchAskCitedResult,
  workspacePath?: string,
): AiChatHandoffPayload | null {
  if (result.handoff) {
    return result.handoff;
  }
  if (result.plane !== "coding-agent-handoff") {
    return null;
  }
  const citedNodeIds = result.sources.map((source) => source.nodeId);
  const contextLines = result.sources.map((source) => {
    const owner =
      source.isLocal === false && (source.owningWorkspaceName ?? source.owningWorkspaceId)
        ? ` (${source.owningWorkspaceName ?? source.owningWorkspaceId})`
        : "";
    return `[${source.citationNumber}] ${source.nodeId} - ${source.title}${owner}: ${source.excerpt}`;
  });
  const contextMarkdown = contextLines.length > 0 ? contextLines.join("\n") : undefined;
  const prompt =
    contextMarkdown !== undefined
      ? `Answer this question using the WikiWiz passages below:\n\nQuestion: ${query}\n\nMatched passages:\n${contextMarkdown}`
      : `Search the WikiWiz knowledge base to answer: ${query}`;
  return {
    action: "ask-in-chat",
    label: "Ask in chat →",
    prompt,
    ...(workspacePath ? { workspacePath } : {}),
    ...(citedNodeIds.length > 0 ? { citedNodeIds } : {}),
    ...(contextMarkdown !== undefined ? { contextMarkdown } : {}),
  };
}
