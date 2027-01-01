/**
 * `search.askCited` Host handler (`WOS-25`, `src/host/service/ask-cited.ts`).
 *
 * Synthesizes 100%-grounded summary sentences for `⌘K`'s `Tab` Cited Answer mode:
 * - Combines `indexStore.searchFts` lexical retrieval with `@wikiwiz/core`'s `createContextCompiler`
 *   4-stage authority & causal lineage ranking (without writing synthetic `context_misses` to
 *   `.wikiwiz/telemetry.sqlite`).
 * - When a Host `ctx.llm` provider route is active (`WOS-34`), streams the locked WOS-33
 *   `buildAskCitedPrompt(...)` payload and validates the result with `parseAskCitedLlmOutput(...)`,
 *   returning `synthesisMode: "llm"` with parsed `[1]`..`[N]` `CitedAnswerSentence`s.
 * - Otherwise (offline / unusable rewrite) returns the deterministic grounded passage sentences
 *   with `synthesisMode: "passages-only"`.
 * - Emits explicit `CitedSourceSpan` objects (`citationNumber`, `nodeId`, `title`, `type`,
 *   `status`, `delivery`, `excerpt`) attached to each `CitedAnswerSentence` so hovering `[1]` or
 *   source row `[1]` highlights the exact sentence span it supports.
 */

import {
  resolveCrossVaultProvenance,
  resolveDirectionalVaultSnapshot,
} from "@wikiwiz/core/compiler/compiler.js";
import {
  createContextCompiler,
  openIndexStoreInMemory,
  parseScopeSelector,
  resolveNodeOriginKind,
} from "@wikiwiz/core";
import type {
  CompiledNodeEntry,
  EpistemicStatus,
  IndexStore,
  ScopeSelector,
  VaultSnapshot,
  WikiNode,
} from "@wikiwiz/core";

import {
  buildAskCitedPrompt,
  parseAskCitedLlmOutput,
} from "../prompts.js";
import type { AskCitedPromptSource, ParsedAskCitedOutput } from "../prompts.js";
import {
  WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
  measureToolPrunerBudget,
} from "../contracts.js";
import { WIKIWEB_SCOPE_MODES } from "../contracts.js";
import type {
  AiChatHandoffPayload,
  BackgroundAiPlane,
  CitedAnswerSentence,
  CitedSourceSpan,
  SearchAskCitedParams,
  SearchAskCitedResult,
  WikiWebScopeMode,
} from "../contracts.js";
import { validationError } from "../errors.js";
import type { WikiWizLlmAdapter } from "../llm.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";

const DEFAULT_CITED_LIMIT = 4;
const MIN_CITED_LIMIT = 1;
const MAX_CITED_LIMIT = 8;
const COMPILE_BUDGET_TOKENS = 2400;

const ELIGIBLE_ANSWER_STATUSES: readonly EpistemicStatus[] = [
  "ratified-decision",
  "active-truth",
  "hypothesis",
  "exploratory",
];

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "do",
  "does",
  "for",
  "from",
  "how",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "our",
  "should",
  "that",
  "the",
  "to",
  "we",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
]);

const REDUNDANT_TITLE_PREFIX =
  /^(?:Spec|Specification|Architecture|Playbook|Landmine|Killed\s+Approach|Non-Goal|Glossary|Principle|Vision|Exploratory\s+Note)\s*:\s*/iu;

const DECISION_CODE_PREFIX = /^(D[0-9]{3,4})\s*:\s*(.+)$/u;

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resolveScopeMode(value: WikiWebScopeMode | undefined): WikiWebScopeMode {
  if (value === undefined) {
    return "unified-wizos";
  }
  if (!(WIKIWEB_SCOPE_MODES as readonly string[]).includes(value as string)) {
    throw validationError(
      `search.askCited \`scopeMode\` must be one of ${WIKIWEB_SCOPE_MODES.join(", ")}.`,
      { scopeMode: value },
    );
  }
  return value;
}

function resolveLimit(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_CITED_LIMIT;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw validationError("search.askCited `limit` must be a finite number.", { limit: value });
  }
  return Math.min(MAX_CITED_LIMIT, Math.max(MIN_CITED_LIMIT, Math.trunc(value)));
}

function resolveQuery(value: unknown): string {
  if (typeof value !== "string") {
    throw validationError("search.askCited requires a `query` string.", { query: value });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw validationError("search.askCited requires a non-empty `query` string.");
  }
  return trimmed;
}

function cleanDisplayNodeTitle(rawTitle: string): string {
  const normalized = rawTitle
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
    .trim();
  const decisionMatch = DECISION_CODE_PREFIX.exec(normalized);
  if (decisionMatch?.[1] && decisionMatch[2]) {
    return `${decisionMatch[1]}: ${decisionMatch[2].trim()}`;
  }
  const stripped = normalized.replace(REDUNDANT_TITLE_PREFIX, "").trim();
  return stripped.length > 0 ? stripped : normalized;
}

function humanizeSlug(nodeId: string): string {
  const trimmed = nodeId.trim();
  const decisionSlug = /^(D[0-9]{3,4})-(.+)$/u.exec(trimmed);
  if (decisionSlug?.[1] && decisionSlug[2]) {
    const words = decisionSlug[2].replace(/-/gu, " ");
    return `${decisionSlug[1]}: ${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  }
  const stripped = trimmed
    .replace(/^(?:spec|arch|landmine|playbook|ng|vision|principles|glossary|note)-/u, "")
    .replace(/-/gu, " ");
  return stripped.length > 0
    ? `${stripped.charAt(0).toUpperCase()}${stripped.slice(1)}`
    : trimmed;
}

function stripMarkdownToPlainProse(
  text: string,
  titleById: ReadonlyMap<string, string>,
): string {
  return text
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
    .replace(/\$\\leftrightarrow\$|\\leftrightarrow/gu, "↔")
    .replace(/\[\[([^\]]+)\]\]/gu, (_match, rawId: string) => {
      const id = rawId.trim();
      return titleById.get(id) ?? humanizeSlug(id);
    })
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/\*([^*]+)\*/gu, "$1")
    .replace(/\s*—\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim();
}

function extractQueryTokens(query: string): readonly string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const match of query.normalize("NFKC").toLowerCase().matchAll(/[\p{L}\p{M}\p{N}_-]+/gu)) {
    const token = match[0];
    if (token.length < 2 || STOP_WORDS.has(token) || seen.has(token)) {
      continue;
    }
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

function extractExplicitScopes(query: string): readonly ScopeSelector[] {
  const found: ScopeSelector[] = [];
  const seen = new Set<string>();
  for (const part of query.split(/\s+/u)) {
    const cleaned = part.replace(/^[([{'"`]+|[)\]}'"`.,;!?]+$/gu, "");
    const parsed = parseScopeSelector(cleaned);
    if (parsed !== null && !seen.has(parsed.raw)) {
      seen.add(parsed.raw);
      found.push(parsed.raw);
    }
  }
  return found;
}

function statusAuthorityWeight(status: EpistemicStatus): number {
  switch (status) {
    case "ratified-decision":
      return 4;
    case "active-truth":
      return 3.5;
    case "hypothesis":
      return 2;
    case "exploratory":
      return 1;
    default:
      return 0;
  }
}

function extractCandidatePassages(
  node: WikiNode,
  titleById: ReadonlyMap<string, string>,
): readonly string[] {
  const withoutCode = node.body.replace(/```[\s\S]*?```/gu, "\n").replace(/~~~[\s\S]*?~~~/gu, "\n");
  const lines = withoutCode.split(/\r?\n/u);
  const passages: string[] = [];
  let paragraphBuf: string[] = [];

  const flushParagraph = (): void => {
    if (paragraphBuf.length > 0) {
      const joined = stripMarkdownToPlainProse(paragraphBuf.join(" "), titleById);
      if (joined.length >= 24) {
        passages.push(joined);
      }
      paragraphBuf = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      flushParagraph();
      continue;
    }
    if (/^#{1,6}\s+/u.test(trimmed) || /^[-*_]{3,}\s*$/u.test(trimmed) || trimmed.includes("|")) {
      flushParagraph();
      continue;
    }
    const listMatch = /^(?:[-*+]|\d+[.)])\s+(.*)$/u.exec(trimmed);
    if (listMatch?.[1]) {
      flushParagraph();
      const cleanedItem = stripMarkdownToPlainProse(listMatch[1], titleById);
      if (cleanedItem.length >= 20) {
        passages.push(cleanedItem);
      }
      continue;
    }
    const quoteMatch = /^>\s?(.*)$/u.exec(trimmed);
    if (quoteMatch?.[1]) {
      flushParagraph();
      const cleanedQuote = stripMarkdownToPlainProse(quoteMatch[1], titleById);
      if (cleanedQuote.length >= 20) {
        passages.push(cleanedQuote);
      }
      continue;
    }
    paragraphBuf.push(trimmed);
  }
  flushParagraph();
  return passages;
}

function extractCleanThesisFromDigest(
  node: WikiNode,
  indexStore: IndexStore,
  titleById: ReadonlyMap<string, string>,
): string {
  const digest = indexStore.getDigest(node.id, node.provenance.contentSha256);
  if (!digest?.l0Signature) {
    return "";
  }
  return stripMarkdownToPlainProse(
    digest.l0Signature
      .replace(/^\[[^\]]+\]\s*(?:—|--|-|:)\s*/u, "")
      .replace(/\s*(?:—|--|-)?\s*\(?scopes:\s*[^)]+\)?\.?\s*$/iu, "")
      .replace(/\s*\[scopes:[^\]]+\]\s*$/iu, ""),
    titleById,
  );
}

function clampSentence(raw: string, maxChars: number): string {
  const cleaned = raw.replace(/\s+/gu, " ").trim();
  if (cleaned.length === 0) {
    return "";
  }
  if (cleaned.length <= maxChars) {
    return /[.!?。！？।॥؟]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
  }
  // Prefer breaking at a sentence boundary when available within budget
  const firstSentence =
    /^(.{16,}?(?:[.!?।॥؟](?=\s|$)|[。！？]))/u.exec(cleaned.slice(0, maxChars));
  if (firstSentence?.[1]) {
    return firstSentence[1].trim();
  }
  const slice = cleaned.slice(0, maxChars - 1).replace(/\s+\S*$/u, "").trim();
  return `${slice.length > 0 ? slice : cleaned.slice(0, maxChars - 1)}…`;
}

function isLocalNode(node: WikiNode): boolean {
  return !node.provenance.inherited && resolveNodeOriginKind(node.provenance) === "local";
}

function selectBestPassageAndSentence(
  node: WikiNode,
  queryTokens: readonly string[],
  indexStore: IndexStore,
  titleById: ReadonlyMap<string, string>,
  displayTitle: string,
): { readonly sentenceText: string; readonly excerpt: string } {
  const passages = extractCandidatePassages(node, titleById);
  const thesis = extractCleanThesisFromDigest(node, indexStore, titleById);
  const cachedDigest = indexStore.getDigest(node.id, node.provenance.contentSha256);
  const l1Summary = cachedDigest === null ? "" : extractL1Summary(cachedDigest.l1Digest);

  let bestPassage = passages[0] ?? (l1Summary.length > 0 ? l1Summary : thesis);
  let bestScore = -1;

  for (let idx = 0; idx < passages.length; idx += 1) {
    const passage = passages[idx]!;
    const lower = passage.toLowerCase();
    let hits = 0;
    for (const token of queryTokens) {
      if (lower.includes(token)) {
        hits += 1;
      }
    }
    // Slight preference for earlier lead passages on ties
    const score = hits * 10 - idx * 0.25;
    if (score > bestScore) {
      bestScore = score;
      bestPassage = passage;
    }
  }

  const excerpt = clampSentence(
    bestPassage.length > 0
      ? bestPassage
      : l1Summary.length > 0
        ? l1Summary
        : `${displayTitle} governs this capability.`,
    220,
  );

  // Use the matched passage when it directly hits query terms, else pair displayTitle + thesis/L1/lead
  const baseSentence =
    bestScore >= 10 && bestPassage.length > 0
      ? bestPassage
      : thesis.length > 0
        ? thesis
        : l1Summary.length > 0
          ? l1Summary
          : bestPassage;

  const normalizedSentence =
    baseSentence.toLowerCase().includes(displayTitle.toLowerCase()) ||
    (node.id.startsWith("D0") && baseSentence.includes(node.id.slice(0, 4)))
      ? clampSentence(baseSentence, 190)
      : clampSentence(`${displayTitle}: ${baseSentence}`, 200);

  return {
    sentenceText:
      normalizedSentence.length > 0
        ? normalizedSentence
        : `${displayTitle} defines this governed surface.`,
    excerpt,
  };
}

interface RankedCandidate {
  readonly node: WikiNode;
  readonly score: number;
  readonly directMatch: boolean;
}

function rankNodesForCitedAnswer(
  snapshot: VaultSnapshot,
  indexStore: IndexStore,
  scopeMode: WikiWebScopeMode,
  rawQuery: string,
  limit: number,
): readonly WikiNode[] {
  const eligibleNodes = snapshot.nodes.filter((node) => {
    if (scopeMode === "workspace" && node.provenance.inherited) {
      return false;
    }
    return ELIGIBLE_ANSWER_STATUSES.includes(node.status);
  });
  if (eligibleNodes.length === 0) {
    return [];
  }

  const queryTokens = extractQueryTokens(rawQuery);
  const explicitScopes = extractExplicitScopes(rawQuery);

  const ftsHits = indexStore.searchFts({
    queryText: rawQuery,
    limit: Math.max(limit * 3, 12),
    allowedStatuses: ELIGIBLE_ANSWER_STATUSES,
  });
  const ftsScoreById = new Map<string, number>();
  for (const hit of ftsHits) {
    ftsScoreById.set(hit.nodeId, hit.lexicalScore);
  }

  // Seed `context.compile` with explicit scopes + top lexical node scopes (without recording
  // synthetic telemetry misses for interactive `⌘K` human lookups).
  const seedScopes = new Set<ScopeSelector>(explicitScopes);
  for (const hit of ftsHits.slice(0, 4)) {
    const node = eligibleNodes.find((item) => item.id === hit.nodeId);
    if (node) {
      for (const s of node.scopes) {
        seedScopes.add(s);
      }
    }
  }
  if (seedScopes.size === 0 && queryTokens.length > 0) {
    for (const node of eligibleNodes) {
      const haystack = `${node.id} ${node.title} ${node.scopes.join(" ")}`.toLowerCase();
      if (queryTokens.some((tok) => haystack.includes(tok))) {
        for (const s of node.scopes) {
          seedScopes.add(s);
        }
      }
    }
  }

  const compiledById = new Map<string, CompiledNodeEntry>();
  if (seedScopes.size > 0) {
    const compiler = createContextCompiler({
      workspaceRoot: ".",
      vaultSource: { readSnapshot: () => snapshot },
      includeInherited: scopeMode === "unified-wizos",
      indexStore,
    });
    const pack = compiler.compile({
      scopes: [...seedScopes].slice(0, 12),
      queryText: rawQuery,
      audiencePosture: "builder",
      tokenBudget: COMPILE_BUDGET_TOKENS,
      recordTelemetry: false,
    });
    for (const entry of pack.entries) {
      compiledById.set(entry.nodeId, entry);
    }
  }

  const ranked: RankedCandidate[] = [];
  for (const node of eligibleNodes) {
    const ftsScore = ftsScoreById.get(node.id) ?? 0;
    const lowerId = node.id.toLowerCase();
    const lowerTitle = node.title.toLowerCase();
    const lowerScopes = node.scopes.join(" ").toLowerCase();

    let tokenTitleHits = 0;
    let tokenScopeHits = 0;
    for (const tok of queryTokens) {
      if (lowerId.includes(tok) || lowerTitle.includes(tok)) {
        tokenTitleHits += 1;
      } else if (lowerScopes.includes(tok)) {
        tokenScopeHits += 1;
      }
    }

    const explicitScopeHit =
      explicitScopes.length > 0 && explicitScopes.some((s) => node.scopes.includes(s));

    const compiledEntry = compiledById.get(node.id);
    const compiledBoost =
      compiledEntry === undefined
        ? 0
        : compiledEntry.match.stage === "stage2-exact-scope"
          ? 6
          : compiledEntry.match.stage === "stage3-causal-neighborhood"
            ? 3
            : 4;

    const directMatch =
      ftsScore > 0 || tokenTitleHits > 0 || tokenScopeHits > 0 || explicitScopeHit;

    if (!directMatch && compiledEntry === undefined) {
      continue;
    }

    const totalScore =
      ftsScore * 12 +
      tokenTitleHits * 16 +
      tokenScopeHits * 8 +
      (explicitScopeHit ? 14 : 0) +
      compiledBoost +
      statusAuthorityWeight(node.status);

    ranked.push({
      node,
      score: totalScore,
      directMatch,
    });
  }

  const hasDirectMatches = ranked.some((entry) => entry.directMatch);
  if (!hasDirectMatches && explicitScopes.length === 0) {
    return [];
  }

  ranked.sort(
    (left, right) =>
      Number(right.directMatch) - Number(left.directMatch) ||
      right.score - left.score ||
      Number(isLocalNode(right.node)) - Number(isLocalNode(left.node)) ||
      compareCodeUnits(left.node.id, right.node.id),
  );

  // Keep direct matches plus at most 1 compiled causal upstream anchor when direct matches exist
  const selected: WikiNode[] = [];
  let causalExtras = 0;
  for (const candidate of ranked) {
    if (selected.length >= limit) {
      break;
    }
    if (!candidate.directMatch) {
      if (causalExtras >= 1) {
        continue;
      }
      causalExtras += 1;
    }
    selected.push(candidate.node);
  }

  return selected;
}

function formatAnswerTextWithCitations(sentences: readonly CitedAnswerSentence[]): string {
  return sentences
    .map((sentence) => {
      const marker = `[${sentence.citationNumbers.join(", ")}]`;
      const trimmed = sentence.text.trim();
      const punctMatch = /([.!?。！？।॥؟])$/u.exec(trimmed);
      if (punctMatch?.[1]) {
        return `${trimmed.slice(0, -1)} ${marker}${punctMatch[1]}`;
      }
      return `${trimmed} ${marker}.`;
    })
    .join(" ");
}

const L1_METADATA_LINE_RE =
  /^(node|title|type|status|delivery|owners|scopes|invariants|links):(?:\s|$)/u;

const L1_METADATA_LABELS = [
  "node:",
  "title:",
  "type:",
  "status:",
  "delivery:",
  "owners:",
  "scopes:",
  "invariants:",
  "links:",
  "summary:",
] as const;

const L1_LINE_SUMMARY_RE = /(?:^|\r?\n)[ \t]*summary:[ \t]*/u;
const L1_COLLAPSED_SUMMARY_RE = /(?:^|\s)summary:(?:\s+|$)/gu;
const L1_COLLAPSED_HEADER_CONTINUATION_RE =
  /(?:^|\s)(?:type:\s*\S+\s*\|\s*status:|owners:\s|scopes:\s|invariants:\s|links:(?:\s|$))/u;

/**
 * Extracts prose after a collapsed single-line `summary:` marker while ignoring `summary:` tokens
 * embedded inside earlier header values (such as `title: Executive summary: Q4 type: spec | ...`).
 */
function extractCollapsedHeaderSummary(line: string): string {
  for (const match of line.matchAll(L1_COLLAPSED_SUMMARY_RE)) {
    const matchIndex = match.index;
    if (matchIndex === undefined) {
      continue;
    }
    const before = line.slice(0, matchIndex);
    if (
      /(?:^|\s)title:\s/u.test(before) &&
      !/(?:^|\s)(?:type|owners|scopes|invariants|links):(?:\s|$)/u.test(before)
    ) {
      continue;
    }
    const after = line.slice(matchIndex + match[0].length).trim();
    if (!L1_COLLAPSED_HEADER_CONTINUATION_RE.test(after)) {
      return after;
    }
  }
  return "";
}

/**
 * Strips leading `deterministic-v1` metadata lines (`node:`, `title:`, `type:`, `owners:`,
 * `scopes:`, `invariants:`, `links:`, plus any indented continuation or `links:`/YAML bullet lines
 * and truncated trailing header labels) so cached digests without `summary:` never leak raw headers.
 */
function stripL1MetadataHeaders(text: string): string {
  const lines = text.split(/\r?\n/u);
  let lastNonEmptyIndex = lines.length - 1;
  while (lastNonEmptyIndex >= 0 && lines[lastNonEmptyIndex].trim().length === 0) {
    lastNonEmptyIndex -= 1;
  }

  const kept: string[] = [];
  let activeBlock: string | null = null;
  let activeBlockEmptyValue = false;
  let sawMetadataHeader = false;

  for (let index = 0; index <= lastNonEmptyIndex; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      activeBlock = null;
      activeBlockEmptyValue = false;
      if (kept.length > 0) {
        kept.push("");
      }
      continue;
    }

    if (kept.length === 0) {
      const headerMatch = L1_METADATA_LINE_RE.exec(trimmed);
      if (headerMatch !== null) {
        sawMetadataHeader = true;
        activeBlock = headerMatch[1];
        activeBlockEmptyValue = trimmed.slice(headerMatch[0].length).trim().length === 0;
        continue;
      }

      if (activeBlock !== null) {
        const isIndented = /^[ \t]+/u.test(line);
        const isBlockBullet =
          (activeBlock === "links" || activeBlockEmptyValue) &&
          (trimmed === "-" || trimmed.startsWith("- "));
        if (isIndented || isBlockBullet) {
          continue;
        }
        activeBlock = null;
        activeBlockEmptyValue = false;
      }

      if (
        index === lastNonEmptyIndex &&
        sawMetadataHeader &&
        L1_METADATA_LABELS.some((label) => label.startsWith(trimmed))
      ) {
        continue;
      }
    }

    kept.push(line);
  }

  return kept.join("\n").trim();
}

/**
 * Derives a plain-English 1–2 sentence executive summary from a deterministic `L1` digest.
 *
 * The digest's `summary:` section is the node's lead prose; markdown emphasis, inline code, and
 * wikilinks are stripped so the summary is safe inside a prompt or a catalog row. When a cached
 * digest lacks `summary:` (or contains only deterministic header lines), raw metadata headers are
 * stripped so callers receive `""` and fall back cleanly to human thesis/body copy.
 */
export function extractL1Summary(l1Digest: string, maxChars = 340): string {
  if (typeof l1Digest !== "string") {
    return "";
  }
  const trimmed = l1Digest.trim();
  if (trimmed.length === 0) {
    return "";
  }

  const lineSummaryMatch = L1_LINE_SUMMARY_RE.exec(trimmed);
  let section: string;
  if (lineSummaryMatch !== null) {
    section = trimmed.slice(lineSummaryMatch.index + lineSummaryMatch[0].length);
  } else if (!/\r?\n/u.test(trimmed) && L1_METADATA_LINE_RE.test(trimmed)) {
    section = extractCollapsedHeaderSummary(trimmed);
  } else {
    section = stripL1MetadataHeaders(trimmed);
  }

  if (section.trim().length === 0) {
    return "";
  }
  const plain = section
    .replace(/^\s*#{1,6}\s+[^\r\n]*$/gmu, "")
    .replace(/^\s*[-*+]\s+/gmu, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu, (_match, target: string, alias?: string) =>
      alias !== undefined && alias.trim().length > 0 ? alias.trim() : target.trim(),
    )
    .replace(/\s+/gu, " ")
    .trim();
  if (plain.length === 0) {
    return "";
  }
  // Split ONLY on sentence-ending punctuation followed by whitespace + sentence start (or CJK
  // full-width sentence punctuation) so periods inside `.wikiwiz/`, `Node.js`, `v0.1.0`, or
  // `0.2.2-rc.1` are never mistaken for sentence ends.
  const sentences = plain
    .split(/(?:(?<=[.!?।॥؟])\s+(?=[\p{Lu}\p{Lo}0-9"`(\[])|(?<=[。！？])\s*)/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const first = sentences[0] ?? plain;
  if (first.length <= maxChars) {
    const second = sentences[1];
    if (second !== undefined && first.length + 1 + second.length <= maxChars) {
      return `${first} ${second}`;
    }
    return first;
  }

  // Never chop mid-word: snap to the last word boundary within `maxChars`.
  const slice = first.slice(0, Math.max(24, maxChars - 1));
  const lastSpace = slice.lastIndexOf(" ");
  const wordSafe = (lastSpace >= 24 ? slice.slice(0, lastSpace) : slice).replace(/[,;:\s]+$/u, "");
  return `${wordSafe}…`;
}

/**
 * Streams one `search.askCited` synthesis through `ctx.llm`.
 *
 * Returns `null` when no route is active, the model produced no text, or the parser could not
 * verify at least one grounded sentence with a valid source citation (clean `"passages-only"`
 * fallback in the caller).
 */
async function synthesizeCitedAnswer(
  query: string,
  promptSources: readonly AskCitedPromptSource[],
  citationSpans: readonly CitedSourceSpan[],
  llm: WikiWizLlmAdapter | undefined,
  signal: AbortSignal | undefined,
): Promise<ParsedAskCitedOutput | null> {
  if (llm === undefined || !llm.isAvailable() || promptSources.length === 0) {
    return null;
  }
  const prompt = buildAskCitedPrompt({
    query,
    sources: promptSources,
    maxSentences: MAX_CITED_LIMIT,
  });
  const raw = await llm.complete(prompt, {
    ...(signal !== undefined ? { signal } : {}),
  });
  if (raw === null) {
    return null;
  }
  const parsed = parseAskCitedLlmOutput(raw, citationSpans);
  if (parsed === null || parsed.sentences.length === 0) {
    return null;
  }
  return parsed;
}

export interface SearchAskCitedOptions {
  /**
   * Optional Plane B execution override (`D023` §1).
   * - `"direct"`: inline model synthesis when `llm` resolves a route.
   * - `"coding-agent-handoff"`: skip inline LLM and return 0ms passages + `AiChatHandoffPayload`.
   * - `"rules-only"`: explicit offline/rules-only mode; return 0ms passages without handoff.
   */
  readonly plane?: BackgroundAiPlane;
  /** When `false`, suppresses `handoff` and reports `plane: "rules-only"` on fallback. */
  readonly allowHandoff?: boolean;
  /** Optional skill name attached to `AiChatHandoffPayload.skillName`. */
  readonly skillName?: string;
}

function buildAskInChatHandoff(input: {
  readonly query: string;
  readonly workspacePath: string;
  readonly sources: readonly CitedSourceSpan[];
  readonly promptSources?: readonly AskCitedPromptSource[];
  readonly skillName?: string;
  readonly maxContextChars?: number;
}): AiChatHandoffPayload {
  const maxContextChars = input.maxContextChars ?? 900;
  const citedNodeIds = input.sources.map((source) => source.nodeId);
  const l1ByNum = new Map<number, string>();
  for (const ps of input.promptSources ?? []) {
    if (ps.l1Summary) {
      l1ByNum.set(ps.citationNumber, ps.l1Summary);
    }
  }

  const passageLines: string[] = [];
  let usedChars = 0;
  for (const source of input.sources) {
    const ownerTag =
      source.isLocal === false && (source.owningWorkspaceName ?? source.owningWorkspaceId)
        ? ` (${source.owningWorkspaceName ?? source.owningWorkspaceId})`
        : "";
    const detail = (l1ByNum.get(source.citationNumber) || source.excerpt).slice(0, 180);
    const line = `[${source.citationNumber}] ${source.nodeId} — ${source.title}${ownerTag}: ${detail}`;
    if (usedChars + line.length + 1 > maxContextChars && passageLines.length > 0) {
      break;
    }
    passageLines.push(line);
    usedChars += line.length + 1;
  }

  const contextMarkdown =
    passageLines.length > 0 ? passageLines.join("\n").slice(0, maxContextChars) : undefined;
  const prompt =
    contextMarkdown !== undefined
      ? [
          "Answer this question using the WikiWiz knowledge base passages below (use `node_read` for full details if needed):",
          "",
          `Question: ${input.query}`,
          "",
          "Matched passages:",
          contextMarkdown,
        ]
          .join("\n")
          .slice(0, maxContextChars + 320)
      : `Search the WikiWiz knowledge base (\`wikiwiz_search\` / \`node_read\`) to answer: ${input.query}`;

  return {
    action: "ask-in-chat",
    label: "Ask in chat →",
    prompt,
    workspacePath: input.workspacePath,
    ...(input.skillName !== undefined ? { skillName: input.skillName } : {}),
    citedNodeIds,
    ...(contextMarkdown !== undefined ? { contextMarkdown } : {}),
  };
}

function finalizeAskCitedResult(
  payload: Omit<SearchAskCitedResult, "prunerBudget">,
): SearchAskCitedResult {
  const serialized = JSON.stringify({ ...payload, prunerBudget: measureToolPrunerBudget("") });
  let candidate = payload;
  if (
    serialized.length > WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS - 160 &&
    candidate.handoff !== undefined
  ) {
    const compactHandoff: AiChatHandoffPayload = {
      action: candidate.handoff.action,
      ...(candidate.handoff.label !== undefined ? { label: candidate.handoff.label } : {}),
      prompt: candidate.handoff.prompt.slice(0, 320),
      ...(candidate.handoff.workspacePath !== undefined
        ? { workspacePath: candidate.handoff.workspacePath }
        : {}),
      ...(candidate.handoff.skillName !== undefined
        ? { skillName: candidate.handoff.skillName }
        : {}),
      ...(candidate.handoff.citedNodeIds !== undefined
        ? { citedNodeIds: candidate.handoff.citedNodeIds }
        : {}),
    };
    candidate = { ...candidate, handoff: compactHandoff };
  }
  const budgetSeed = { ...candidate, prunerBudget: measureToolPrunerBudget("") };
  return {
    ...candidate,
    prunerBudget: measureToolPrunerBudget(JSON.stringify(budgetSeed)),
  };
}

export async function searchAskCited(
  runtime: WorkspaceRuntime,
  params: SearchAskCitedParams,
  signal?: AbortSignal,
  llm?: WikiWizLlmAdapter,
  options?: SearchAskCitedOptions,
): Promise<SearchAskCitedResult> {
  assertNotAborted(signal);
  const query = resolveQuery(params.query);
  const scopeMode = resolveScopeMode(params.scopeMode);
  const limit = resolveLimit(params.limit);

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  const directional = resolveDirectionalVaultSnapshot({
    snapshot: prepared.snapshot,
    includeInherited: scopeMode === "unified-wizos",
    mode: runtime.mode,
    overlayDirtyPrimaryWorktree: runtime.overlayDirtyPrimaryWorktree,
  });
  const effectiveSnapshot = directional.snapshot;
  const provenanceLookup = directional.provenanceLookup;
  const workspaceId = effectiveSnapshot.manifest.workspace.id;

  const requestedPlane = options?.plane;
  const allowHandoff = options?.allowHandoff !== false && requestedPlane !== "rules-only";
  const directModelAllowed =
    requestedPlane !== "rules-only" &&
    requestedPlane !== "coding-agent-handoff" &&
    llm !== undefined &&
    llm.isAvailable();
  const fallbackPlane: BackgroundAiPlane = allowHandoff
    ? "coding-agent-handoff"
    : "rules-only";

  const needsEphemeralIndex = directional.changed;
  const activeIndexStore = needsEphemeralIndex ? openIndexStoreInMemory() : prepared.indexStore;

  try {
    if (needsEphemeralIndex) {
      activeIndexStore.rebuildFromSnapshot(effectiveSnapshot);
    }

    const titleById = new Map<string, string>();
    for (const node of effectiveSnapshot.nodes) {
      titleById.set(node.id, cleanDisplayNodeTitle(node.title));
    }

    const selectedNodes = rankNodesForCitedAnswer(
      effectiveSnapshot,
      activeIndexStore,
      scopeMode,
      query,
      limit,
    );

    if (selectedNodes.length === 0) {
      const emptyHandoff =
        !directModelAllowed && allowHandoff
          ? buildAskInChatHandoff({
              query,
              workspacePath: runtime.workspacePath,
              sources: [],
              ...(options?.skillName !== undefined ? { skillName: options.skillName } : {}),
            })
          : undefined;
      return finalizeAskCitedResult({
        workspaceId,
        query,
        sentences: [],
        sources: [],
        answerText: "",
        empty: true,
        synthesisMode: "passages-only",
        plane: directModelAllowed ? "direct" : fallbackPlane,
        ...(emptyHandoff !== undefined ? { handoff: emptyHandoff } : {}),
      });
    }

    const queryTokens = extractQueryTokens(query);
    const sources: CitedSourceSpan[] = [];
    const promptSources: AskCitedPromptSource[] = [];
    const deterministicSentences: CitedAnswerSentence[] = [];

    for (let idx = 0; idx < selectedNodes.length; idx += 1) {
      const node = selectedNodes[idx]!;
      const citationNumber = idx + 1;
      const displayTitle = titleById.get(node.id) ?? cleanDisplayNodeTitle(node.title);
      const { sentenceText, excerpt } = selectBestPassageAndSentence(
        node,
        queryTokens,
        activeIndexStore,
        titleById,
        displayTitle,
      );
      const provenance = resolveCrossVaultProvenance(node, provenanceLookup);

      const span: CitedSourceSpan = {
        citationNumber,
        nodeId: node.id,
        title: displayTitle,
        type: node.type,
        status: node.status,
        ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
        excerpt,
        ...provenance,
      };

      sources.push(span);

      const digest = activeIndexStore.getDigest(node.id, node.provenance.contentSha256);
      const l1Summary = digest === null ? "" : extractL1Summary(digest.l1Digest);
      promptSources.push({
        citationNumber,
        nodeId: node.id,
        title: displayTitle,
        ...(node.navTitle !== undefined ? { navTitle: node.navTitle } : {}),
        type: node.type,
        status: node.status,
        ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
        excerpt,
        ...(l1Summary.length > 0 ? { l1Summary } : {}),
      });

      deterministicSentences.push({
        sentenceIndex: idx,
        text: sentenceText,
        citations: [span],
        citationNumbers: [citationNumber],
      });
    }

    const llmSynthesis = directModelAllowed
      ? await synthesizeCitedAnswer(
          query,
          promptSources,
          sources,
          llm,
          signal,
        )
      : null;
    assertNotAborted(signal);

    if (llmSynthesis !== null) {
      return finalizeAskCitedResult({
        workspaceId,
        query,
        sentences: llmSynthesis.sentences,
        sources: llmSynthesis.citedSources,
        answerText: llmSynthesis.answerText,
        empty: false,
        synthesisMode: "llm",
        plane: "direct",
      });
    }

    const answerText = formatAnswerTextWithCitations(deterministicSentences);
    const handoff = allowHandoff
      ? buildAskInChatHandoff({
          query,
          workspacePath: runtime.workspacePath,
          sources,
          promptSources,
          ...(options?.skillName !== undefined ? { skillName: options.skillName } : {}),
        })
      : undefined;

    assertNotAborted(signal);
    return finalizeAskCitedResult({
      workspaceId,
      query,
      sentences: deterministicSentences,
      sources,
      answerText,
      empty: false,
      synthesisMode: "passages-only",
      plane: fallbackPlane,
      ...(handoff !== undefined ? { handoff } : {}),
    });
  } finally {
    if (needsEphemeralIndex) {
      activeIndexStore.close();
    }
  }
}
