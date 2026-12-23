/**
 * Deterministic `L0` Signature & `L1` Digest Generation (`deterministic-v1`).
 *
 * Implements `wiki/specs/spec-node-anatomy-and-ontology.md` §6:
 * - `L0` (~25–40 tokens): `[id | type | status | delivery] — one-line thesis + governed scopes`.
 * - `L1` (<= 300 tokens): header + deterministic key-sorted `invariants` + active outbound
 *   `constrains` / `supersedes` / `derives-from` / `addresses` edges + lead summary paragraphs.
 * - `L2`: complete canonical Markdown (`estimateTokens(rawMarkdown)`).
 *
 * Generation is a pure function of the `WikiNode` (no clock, no I/O) so warm cache rows in
 * `node_digests` reproduce byte-identically across rebuilds. Token counts always come from the
 * locked `utf8-byte-ceil4-v1` estimator (`estimateTokens`).
 */

import { estimateTokens } from "../contracts/compiler.js";
import type {
  InvariantScalar,
  InvariantValue,
  LinkVerb,
  WikiNode,
} from "../contracts/ontology.js";
import { isExternalWorkRefUri } from "../contracts/ontology.js";
import type { DigestGeneratorId, NodeDigestRecord } from "../contracts/storage.js";

/** Locked deterministic digest generator identifier. */
export const DETERMINISTIC_DIGEST_GENERATOR: DigestGeneratorId = "deterministic-v1";

/** Hard ceiling for `L1` digest tokens (`spec-node-anatomy-and-ontology` §6). */
export const L1_TOKEN_LIMIT = 300;

/**
 * Guaranteed minimum token floor reserved for the `summary:` body when a node has body paragraphs
 * (~85 tokens for `extractL1Summary`'s 340-char window plus ~25 tokens for a leading `#` heading).
 * Overflowing `links:`, `invariants:`, and `scopes:` entries are trimmed before cutting below this
 * floor so invariant-rich or link-heavy nodes keep a readable summary inside `L1_TOKEN_LIMIT`.
 */
export const L1_MIN_SUMMARY_TOKENS = 110;

/**
 * Outbound link verbs surfaced in `L1` digests, in canonical render order.
 * `tracked-by` execution-seam pointers and external URIs are intentionally omitted.
 */
export const L1_EDGE_VERBS = [
  "constrains",
  "supersedes",
  "derives-from",
  "addresses",
] as const satisfies readonly LinkVerb[];

export interface GeneratedNodeDigest {
  readonly l0Signature: string;
  readonly l1Digest: string;
  readonly l0Tokens: number;
  readonly l1Tokens: number;
  readonly l2Tokens: number;
  readonly sectionHeadings: readonly string[];
}

/** Collapses internal whitespace so one-line artifacts stay single-line and deterministic. */
function normalizeInlineText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function formatInvariantScalar(value: InvariantScalar): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return value;
  }
  return String(value);
}

function formatInvariantValue(value: InvariantValue): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => formatInvariantScalar(item)).join(", ")}]`;
  }
  return formatInvariantScalar(value as InvariantScalar);
}

/**
 * Renders the machine-readable `L0` signature:
 * `[<id> | <type> | <status> | <delivery>] — <title> — scopes: <selectors>`.
 */
export function generateL0Signature(node: WikiNode): string {
  const header = `[${node.id} | ${node.type} | ${node.status} | ${node.delivery ?? "-"}]`;
  let signature = `${header} — ${normalizeInlineText(node.title)}`;
  if (node.scopes.length > 0) {
    signature += ` — scopes: ${node.scopes.join(", ")}`;
  }
  return signature;
}

/** Renders lexicographically key-sorted `key=value` invariant entries. */
function renderInvariantEntries(node: WikiNode): readonly string[] {
  const entries = Object.entries(node.invariants);
  if (entries.length === 0) {
    return [];
  }
  entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return entries.map(([key, value]) => `${key}=${formatInvariantValue(value)}`);
}

/** Renders deterministic bullet lines for active outbound `L1` edges (external URIs excluded). */
function renderL1EdgeLines(node: WikiNode): readonly string[] {
  const lines: string[] = [];
  for (const verb of L1_EDGE_VERBS) {
    const targets = node.links[verb] ?? [];
    const seen = new Set<string>();
    for (const target of targets) {
      if (target.length === 0 || isExternalWorkRefUri(target) || seen.has(target)) {
        continue;
      }
      seen.add(target);
      lines.push(`- ${verb} -> ${target}`);
    }
  }
  return lines;
}

/**
 * Extracts top-level `##` ATX headings from a Markdown body (skipping fenced code blocks).
 * Returned titles are normalized, trimmed, and deduplicated case-insensitively in order.
 */
export function extractSectionHeadings(body: string): readonly string[] {
  const headings: string[] = [];
  const seen = new Set<string>();
  let fenceChar: string | null = null;
  let fenceLength = 0;

  for (const rawLine of body.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    const fenceMatch = /^(`{3,}|~{3,})/u.exec(trimmed);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      if (fenceChar === null) {
        fenceChar = marker[0]!;
        fenceLength = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLength) {
        fenceChar = null;
        fenceLength = 0;
      }
      continue;
    }
    if (fenceChar !== null) {
      continue;
    }
    const headingMatch = /^##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u.exec(trimmed);
    if (headingMatch === null) {
      continue;
    }
    const title = normalizeInlineText(headingMatch[1]!);
    if (title.length === 0) {
      continue;
    }
    const key = title.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    headings.push(title);
  }
  return headings;
}

/** Splits a Markdown body into trimmed paragraphs on blank-line boundaries. */
function splitBodyParagraphs(body: string): readonly string[] {
  return body
    .split(/\r?\n[ \t]*\r?\n/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

/** True when a paragraph holds only Markdown ATX headings or thematic breaks (no prose yet). */
function isNonProseLeadParagraph(paragraph: string): boolean {
  const lines = paragraph
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return (
    lines.length > 0 &&
    lines.every((line) => /^#{1,6}(?:\s|$)/u.test(line) || /^(?:[-*_]\s*){3,}$/u.test(line))
  );
}

function formatDigestHead(headerLines: readonly string[]): string {
  return headerLines.length > 0 ? `${headerLines.join("\n")}\nsummary:\n` : "summary:\n";
}

function fitsHeadBudget(headerLines: readonly string[], maxHeadTokens: number): boolean {
  return estimateTokens(formatDigestHead(headerLines)) <= maxHeadTokens;
}

/**
 * Keeps the longest deterministic prefix of `items` on a single `label: ...` header line whose
 * resulting digest head stays within `maxHeadTokens`.
 */
function fitDelimitedLine(
  prefixLines: readonly string[],
  label: string,
  items: readonly string[],
  separator: string,
  maxHeadTokens: number,
): { readonly line: string | null; readonly complete: boolean } {
  const kept: string[] = [];
  for (const item of items) {
    const candidate = `${label}: ${[...kept, item].join(separator)}`;
    if (!fitsHeadBudget([...prefixLines, candidate], maxHeadTokens)) {
      break;
    }
    kept.push(item);
  }
  return {
    line: kept.length > 0 ? `${label}: ${kept.join(separator)}` : null,
    complete: kept.length === items.length,
  };
}

/**
 * Trims lower-priority header sections (`links:`, then `invariants:`, then `scopes:`, and finally
 * `owners:` / `title:` for pathological headers) so `summary:` keeps its reserved token floor.
 */
function fitHeaderLinesForSummary(
  node: WikiNode,
  nodeLine: string,
  titleLine: string,
  typeLine: string,
  invariantEntries: readonly string[],
  edgeLines: readonly string[],
  sectionHeadings: readonly string[],
  maxHeadTokens: number,
): readonly string[] {
  const coreLines: string[] = [nodeLine, titleLine, typeLine];
  if (!fitsHeadBudget(coreLines, maxHeadTokens)) {
    const normalizedTitle = normalizeInlineText(node.title);
    const titleOverhead = estimateTokens(`${nodeLine}\ntitle: \n${typeLine}\nsummary:\n`);
    const trimmedTitle = truncateToTokenBudget(
      normalizedTitle,
      Math.max(0, maxHeadTokens - titleOverhead),
    );
    const minimal =
      trimmedTitle.length > 0 ? [nodeLine, `title: ${trimmedTitle}`, typeLine] : [nodeLine, typeLine];
    if (fitsHeadBudget(minimal, maxHeadTokens)) {
      return minimal;
    }
    const nodeBudget = Math.max(0, maxHeadTokens - estimateTokens("\nsummary:\n"));
    const trimmedNode = truncateToTokenBudget(nodeLine, nodeBudget);
    return trimmedNode.length > 0 ? [trimmedNode] : [];
  }

  let complete = true;
  if (node.owners.length === 0) {
    if (fitsHeadBudget([...coreLines, "owners: none"], maxHeadTokens)) {
      coreLines.push("owners: none");
    } else {
      complete = false;
    }
  } else {
    const fittedOwners = fitDelimitedLine(coreLines, "owners", node.owners, ", ", maxHeadTokens);
    if (fittedOwners.line !== null) {
      coreLines.push(fittedOwners.line);
    }
    complete = fittedOwners.complete;
  }

  if (complete) {
    if (node.scopes.length === 0) {
      if (fitsHeadBudget([...coreLines, "scopes: none"], maxHeadTokens)) {
        coreLines.push("scopes: none");
      } else {
        complete = false;
      }
    } else {
      const fittedScopes = fitDelimitedLine(coreLines, "scopes", node.scopes, ", ", maxHeadTokens);
      if (fittedScopes.line !== null) {
        coreLines.push(fittedScopes.line);
      }
      complete = fittedScopes.complete;
    }
  }

  if (complete && invariantEntries.length > 0) {
    const fittedInvariants = fitDelimitedLine(
      coreLines,
      "invariants",
      invariantEntries,
      "; ",
      maxHeadTokens,
    );
    if (fittedInvariants.line !== null) {
      coreLines.push(fittedInvariants.line);
    }
    complete = fittedInvariants.complete;
  }

  if (complete && edgeLines.length > 0 && fitsHeadBudget([...coreLines, "links:", edgeLines[0]], maxHeadTokens)) {
    coreLines.push("links:");
    for (const edgeLine of edgeLines) {
      if (!fitsHeadBudget([...coreLines, edgeLine], maxHeadTokens)) {
        break;
      }
      coreLines.push(edgeLine);
    }
  }

  if (sectionHeadings.length > 0) {
    const fittedSections = fitDelimitedLine(
      coreLines,
      "sections",
      sectionHeadings.map((heading) => `## ${heading}`),
      " | ",
      maxHeadTokens,
    );
    if (fittedSections.line !== null) {
      coreLines.push(fittedSections.line);
    }
  }

  return coreLines;
}

/** Longest code-point prefix whose token estimate is `<= maxTokens` (never splits a code point). */
function truncateToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0) {
    return "";
  }
  if (estimateTokens(text) <= maxTokens) {
    return text;
  }
  const codePoints = Array.from(text);
  let low = 0;
  let high = codePoints.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = codePoints.slice(0, mid).join("");
    if (estimateTokens(candidate) <= maxTokens) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return codePoints.slice(0, low).join("").trimEnd();
}

/**
 * Renders the `L1` digest: deterministic header, key-sorted invariants, active outbound
 * causal edges, and lead summary paragraphs packed up to `L1_TOKEN_LIMIT` tokens.
 */
export function generateL1Digest(node: WikiNode): string {
  const nodeLine = `node: ${node.id}`;
  const titleLine = `title: ${normalizeInlineText(node.title)}`;
  const typeLine = `type: ${node.type} | status: ${node.status} | delivery: ${node.delivery ?? "none"}`;
  const fullHeaderLines: string[] = [
    nodeLine,
    titleLine,
    typeLine,
    `owners: ${node.owners.length > 0 ? node.owners.join(", ") : "none"}`,
    `scopes: ${node.scopes.length > 0 ? node.scopes.join(", ") : "none"}`,
  ];

  const invariantEntries = renderInvariantEntries(node);
  if (invariantEntries.length > 0) {
    fullHeaderLines.push(`invariants: ${invariantEntries.join("; ")}`);
  }

  const edgeLines = renderL1EdgeLines(node);
  if (edgeLines.length > 0) {
    fullHeaderLines.push("links:", ...edgeLines);
  }

  const sectionHeadings = extractSectionHeadings(node.body);
  if (sectionHeadings.length > 0) {
    fullHeaderLines.push(`sections: ${sectionHeadings.map((heading) => `## ${heading}`).join(" | ")}`);
  }

  const paragraphs = splitBodyParagraphs(node.body);
  if (paragraphs.length === 0) {
    return truncateToTokenBudget(fullHeaderLines.join("\n"), L1_TOKEN_LIMIT);
  }

  const fullSummaryBody = paragraphs.join("\n\n");
  const fullRenderedFits =
    estimateTokens(`${formatDigestHead(fullHeaderLines)}${fullSummaryBody}`) <= L1_TOKEN_LIMIT;
  const summaryFloorTokens = Math.min(L1_MIN_SUMMARY_TOKENS, estimateTokens(fullSummaryBody));
  const maxHeadTokens = Math.max(0, L1_TOKEN_LIMIT - summaryFloorTokens);
  const headerLines =
    fullRenderedFits || fitsHeadBudget(fullHeaderLines, maxHeadTokens)
      ? fullHeaderLines
      : fitHeaderLinesForSummary(
          node,
          nodeLine,
          titleLine,
          typeLine,
          invariantEntries,
          edgeLines,
          sectionHeadings,
          maxHeadTokens,
        );

  const head = formatDigestHead(headerLines);
  let text = head;
  let hasProseParagraph = false;
  for (let index = 0; index < paragraphs.length; index += 1) {
    const paragraph = paragraphs[index];
    const separator = index === 0 ? "" : "\n";
    const candidate = `${text}${separator}${paragraph}\n`;
    if (estimateTokens(candidate) <= L1_TOKEN_LIMIT) {
      text = candidate;
      if (!isNonProseLeadParagraph(paragraph)) {
        hasProseParagraph = true;
      }
      continue;
    }
    if (!hasProseParagraph) {
      // Keep the longest deterministic prefix until at least one prose paragraph is represented
      // (so a leading `# Title` paragraph cannot consume the slot and drop a long opening body).
      const prefix = `${text}${separator}`;
      const remaining = L1_TOKEN_LIMIT - estimateTokens(prefix);
      const truncated = truncateToTokenBudget(paragraph, Math.max(0, remaining));
      if (truncated.length > 0) {
        text = `${prefix}${truncated}\n`;
      }
    }
    break;
  }

  const rendered = text.trimEnd();
  return estimateTokens(rendered) <= L1_TOKEN_LIMIT
    ? rendered
    : truncateToTokenBudget(rendered, L1_TOKEN_LIMIT);
}

/**
 * Generates all three deterministic resolution tiers for a parsed node. Pure and repeatable.
 */
export function generateNodeDigest(node: WikiNode): GeneratedNodeDigest {
  const l0Signature = generateL0Signature(node);
  const l1Digest = generateL1Digest(node);
  const sectionHeadings = extractSectionHeadings(node.body);
  return {
    l0Signature,
    l1Digest,
    l0Tokens: estimateTokens(l0Signature),
    l1Tokens: estimateTokens(l1Digest),
    l2Tokens: estimateTokens(node.rawMarkdown),
    sectionHeadings,
  };
}

/**
 * Builds a fully populated `node_digests` row for `node`. `createdAt` is injected so callers
 * control persistence timing while signature/digest bytes stay content-addressed.
 */
export function createNodeDigestRecord(
  node: WikiNode,
  createdAt: string = new Date().toISOString(),
): NodeDigestRecord {
  const generated = generateNodeDigest(node);
  return {
    nodeId: node.id,
    contentSha256: node.provenance.contentSha256,
    l0Signature: generated.l0Signature,
    l1Digest: generated.l1Digest,
    l0Tokens: generated.l0Tokens,
    l1Tokens: generated.l1Tokens,
    l2Tokens: generated.l2Tokens,
    generator: DETERMINISTIC_DIGEST_GENERATOR,
    createdAt,
    ...(generated.sectionHeadings.length > 0
      ? { sectionHeadings: generated.sectionHeadings }
      : {}),
  };
}
