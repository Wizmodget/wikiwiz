/**
 * Locked Host LLM Prompt Templates, Output Parsers & Auto-Context Spec (`WOS-33`).
 *
 * Pre-authored upstream on `[Frontier]` so `WOS-34` (`[Economy]`) wires `ctx.llm.stream(...)`,
 * `agent/pre-step`, and `tools/result` transport with zero prompt-authoring or regex guesswork:
 * 1. `search.askCited`: 2–4 sentence direct answer matching the question's language, grounded strictly in `[1]`..`[N]`.
 * 2. `prose.simplify`: New-Hire-clarity rewrite preserving backtick identifiers and `[[wikilinks]]`.
 * 3. `Harvester` candidate filter: `Economy`-tier noise rejection & clear summary refinement.
 * 4. `<system-reminder>` Turn-1 + `@path` / touched-file Context Pack (`<= 3,200` UTF-8 tokens).
 *
 * Browser-bundle invariant: 100% pure TypeScript with zero `node:*` imports.
 */

import {
  getGovernanceZone,
  HOME_MAX_WORDS_BUDGET,
  HOME_NODE_ID,
  HOME_RELATIVE_PATH,
  HOME_STORY_SECTION_HEADINGS,
  HOME_STORY_SECTIONS,
  isNodeType,
  isProposalEscalationKind,
  isScopeSelector,
  isWikiWizCaptureKind,
  PROPOSAL_ESCALATION_KINDS,
  WIKIWIZ_CAPTURE_KINDS,
} from "./contracts.js";
import type {
  CitedAnswerSentence,
  CitedSourceSpan,
  CompiledNodeEntry,
  DeliveryState,
  DshHumanMessageExcerpt,
  EpistemicStatus,
  HomeStorySectionId,
  NodeType,
  OnboardingSourceKind,
  ProposalEscalationKind,
  ProposalHumanBrief,
  ProposalSubmission,
  ScopeSelector,
  SupersessionTombstone,
  WikiWizCaptureKind,
  WikiWizCheckConstraintKind,
  WorkspacePlanningConfig,
} from "./contracts.js";
import { detectGuardedGitBashAction, estimateUtf8Tokens } from "./contracts.js";
import type { BuiltLlmPrompt, GuardedGitBashAction, PreExecuteGuardrailPreview } from "./contracts.js";
import {
  CAPTURE_PROVENANCE_LINE_RE,
  PROPOSAL_BRIEF_FIELD_MAX_CHARS,
  REDUNDANT_MECHANICAL_LEAD_RE,
  buildDeterministicProposalHumanBrief,
  cleanUntruncatedPlainProse,
  extractFirstBodyParagraph,
  extractLeadTitleFromMarkdown,
  parseSimpleFrontmatterScalars,
  resolveProposalEscalationKind,
  stripCaptureProvenanceFooter,
} from "./proposal-brief.js";
import type {
  BuildProposalHumanBriefInput,
  ResolveProposalEscalationInput,
} from "./proposal-brief.js";

export {
  CAPTURE_PROVENANCE_LINE_RE,
  PROPOSAL_BRIEF_FIELD_MAX_CHARS,
  buildDeterministicProposalHumanBrief,
  resolveProposalEscalationKind,
  stripCaptureProvenanceFooter,
};
export type { BuildProposalHumanBriefInput, ResolveProposalEscalationInput };

export const WIKIWIZ_AUTO_CONTEXT_MAX_TOKENS = 3200 as const;
export const WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS = 350 as const;
export const WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS = 250 as const;
export const STOP_HOOK_CONTINUATION_MAX_TOKENS = 350 as const;
export const WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS = 2400 as const;
export const SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS = 4000 as const;
export const SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS = 1600 as const;
export const SESSION_DISTILLATION_BATCH_MAX_CHARS = 12000 as const;
export const WIKIWIZ_AUTO_CONTEXT_SOURCE_KIND = "wikiwiz-auto-context" as const;

// ============================================================================
// 1. `search.askCited` Prompt Builder & Output Parser
// ============================================================================

export interface AskCitedPromptSource {
  readonly citationNumber: number;
  readonly nodeId: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly excerpt: string;
  readonly l1Summary?: string;
}

export interface BuildAskCitedPromptInput {
  readonly query: string;
  readonly sources: readonly AskCitedPromptSource[];
  readonly maxSentences?: number;
  /** Optional preferred response language/locale hint (e.g. `"zh-CN"`, `"en"`). */
  readonly locale?: string;
}

export interface ParsedAskCitedOutput {
  readonly sentences: readonly CitedAnswerSentence[];
  readonly answerText: string;
  readonly citedSources: readonly CitedSourceSpan[];
}

export const ASK_CITED_SYSTEM_PROMPT = [
  "You are WikiWiz Cited Search, answering questions for engineers and product teammates strictly from verified workspace documents.",
  "Rules:",
  "1. Answer the question directly in 2 to 4 clear, natural sentences in the same language as the user's question (unless a preferred response language is specified); keep JSON keys, node IDs, file paths, and code identifiers in English.",
  "2. Use ONLY facts stated in the numbered sources [1]..[N]. If the sources do not support a claim, state clearly what is documented and stop; never guess or invent details.",
  "3. Every sentence MUST cite at least one supporting source number in `citations` (1-based integers).",
  "4. Write for a smart new teammate on Day 1: keep exact code identifiers, paths, and settings in backticks, avoid pompous jargon, and never chain em dashes.",
  "5. Do NOT include trailing `[1]` markers inside `text`; put citation integers in `citations`.",
  '6. Respond with ONLY valid JSON inside <cited_answer>...</cited_answer> tags matching: {"sentences":[{"text":"Complete sentence ending with a period.","citations":[1]}]}',
].join("\n");

export function buildAskCitedPrompt(input: BuildAskCitedPromptInput): BuiltLlmPrompt {
  const maxSentences = Math.min(4, Math.max(2, Math.trunc(input.maxSentences ?? 4)));
  const localeHint = input.locale?.trim();
  const sourceBlocks = input.sources.map((src) => {
    const label = src.navTitle ?? src.title;
    const deliveryMeta = src.delivery ? ` | delivery: ${src.delivery}` : "";
    const summaryLine =
      src.l1Summary && src.l1Summary.trim().length > 0 && src.l1Summary.trim() !== src.excerpt.trim()
        ? `\nSummary: ${src.l1Summary.trim()}`
        : "";
    return `[${src.citationNumber}] ${label} (id: ${src.nodeId} | type: ${src.type} | status: ${src.status}${deliveryMeta})\nExcerpt: ${src.excerpt.trim()}${summaryLine}`;
  });

  const user = [
    `Question: ${input.query.trim()}`,
    `Target length: 2 to ${maxSentences} sentences.`,
    ...(localeHint ? [`Response language: ${localeHint}.`] : []),
    "",
    "Sources:",
    ...sourceBlocks,
    "",
    "Return ONLY <cited_answer>{...}</cited_answer>.",
  ].join("\n");

  return {
    system: ASK_CITED_SYSTEM_PROMPT,
    user,
    maxTokens: 512,
    temperature: 0.1,
    purpose: "wikiwiz-ask-cited",
  };
}

function extractTagOrFenceBody(raw: string, tagName: string): string {
  const tagRegex = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`, "iu");
  const tagMatch = tagRegex.exec(raw);
  if (tagMatch?.[1]) {
    return tagMatch[1].trim();
  }
  const fenceMatch = /```(?:json|text|markdown)?\s*\r?\n([\s\S]*?)\r?\n```/iu.exec(raw.trim());
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim();
  }
  return raw.trim();
}

function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return null;
  }
  return text.slice(start, end + 1);
}

function normalizeAnswerSentenceText(raw: string): string {
  const withoutTrailingBrackets = raw
    .replace(/\s*(?:\[\s*\d+(?:\s*,\s*\d+)*\s*\]\s*)+([.!?。！？।॥؟])?$/u, "$1")
    .replace(/\s*\u2014\s*/gu, ", ")
    .replace(/\s+/gu, " ")
    .trim();
  if (withoutTrailingBrackets.length === 0) {
    return "";
  }
  return /[.!?。！？।॥؟]$/u.test(withoutTrailingBrackets)
    ? withoutTrailingBrackets
    : `${withoutTrailingBrackets}.`;
}

export function formatCitedAnswerText(sentences: readonly CitedAnswerSentence[]): string {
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

/**
 * Parses and validates LLM output for `search.askCited`.
 *
 * Accepts `<cited_answer>{"sentences":[...]}</cited_answer>`, fenced/bare JSON, or plain prose
 * sentences containing inline `[1]`..`[N]` markers. Returns `null` if zero grounded sentences with
 * valid source citations can be verified (triggering clean `"passages-only"` fallback).
 */
export function parseAskCitedLlmOutput(
  rawOutput: string,
  sources: readonly CitedSourceSpan[],
): ParsedAskCitedOutput | null {
  if (!rawOutput || rawOutput.trim().length === 0 || sources.length === 0) {
    return null;
  }

  const byCitation = new Map<number, CitedSourceSpan>();
  for (const source of sources) {
    byCitation.set(source.citationNumber, source);
  }

  const unwrapped = extractTagOrFenceBody(rawOutput, "cited_answer");
  const candidateRows: Array<{ readonly text: string; readonly nums: readonly number[] }> = [];

  const jsonSlice = extractFirstJsonObject(unwrapped);
  if (jsonSlice !== null) {
    try {
      const parsed = JSON.parse(jsonSlice) as { readonly sentences?: unknown };
      if (Array.isArray(parsed.sentences)) {
        for (const entry of parsed.sentences) {
          if (typeof entry !== "object" || entry === null) {
            continue;
          }
          const rec = entry as { readonly text?: unknown; readonly citations?: unknown };
          if (typeof rec.text !== "string") {
            continue;
          }
          const nums: number[] = [];
          if (Array.isArray(rec.citations)) {
            for (const c of rec.citations) {
              const n = typeof c === "number" ? Math.trunc(c) : Number.parseInt(String(c), 10);
              if (Number.isInteger(n) && byCitation.has(n) && !nums.includes(n)) {
                nums.push(n);
              }
            }
          }
          // Also rescue inline [n] if model put them inside text
          if (nums.length === 0) {
            for (const m of rec.text.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/gu)) {
              for (const part of (m[1] ?? "").split(",")) {
                const n = Number.parseInt(part.trim(), 10);
                if (Number.isInteger(n) && byCitation.has(n) && !nums.includes(n)) {
                  nums.push(n);
                }
              }
            }
          }
          const cleanText = normalizeAnswerSentenceText(rec.text);
          if (cleanText.length >= 8 && nums.length > 0) {
            candidateRows.push({ text: cleanText, nums });
          }
        }
      }
    } catch {
      // Fall through to inline-[n] sentence recovery below.
    }
  }

  if (candidateRows.length === 0) {
    const plainLines = unwrapped
      .replace(/<\/?[a-z_]+>/giu, " ")
      .split(/(?<=[.!?।॥؟])\s+|(?<=[。！？])\s*|\r?\n+/u);
    for (const rawSentence of plainLines) {
      const nums: number[] = [];
      for (const m of rawSentence.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/gu)) {
        for (const part of (m[1] ?? "").split(",")) {
          const n = Number.parseInt(part.trim(), 10);
          if (Number.isInteger(n) && byCitation.has(n) && !nums.includes(n)) {
            nums.push(n);
          }
        }
      }
      if (nums.length === 0) {
        continue;
      }
      const cleanText = normalizeAnswerSentenceText(rawSentence);
      if (cleanText.length >= 8) {
        candidateRows.push({ text: cleanText, nums });
      }
    }
  }

  if (candidateRows.length === 0) {
    return null;
  }

  const bounded = candidateRows.slice(0, 4);
  const usedCitationNums = new Set<number>();
  const sentences: CitedAnswerSentence[] = bounded.map((row, idx) => {
    const orderedNums = [...row.nums].sort((a, b) => a - b);
    const citations: CitedSourceSpan[] = [];
    for (const n of orderedNums) {
      const span = byCitation.get(n);
      if (span) {
        citations.push(span);
        usedCitationNums.add(n);
      }
    }
    return {
      sentenceIndex: idx,
      text: row.text,
      citations,
      citationNumbers: orderedNums,
    };
  });

  const citedSources = sources.filter((s) => usedCitationNums.has(s.citationNumber));
  return {
    sentences,
    answerText: formatCitedAnswerText(sentences),
    citedSources: citedSources.length > 0 ? citedSources : sources,
  };
}

// ============================================================================
// 2. `prose.simplify` Prompt Builder & Output Parser
// ============================================================================

export interface BuildProseSimplifyPromptInput {
  readonly passage: string;
  readonly nodeTitle?: string;
  readonly nodeType?: NodeType;
  /** Optional preferred response language/locale hint (e.g. `"zh-CN"`, `"en"`). */
  readonly locale?: string;
}

export const PROSE_SIMPLIFY_SYSTEM_PROMPT = [
  "You are an editorial clarity assistant enforcing WikiWiz's New-Hire Test (`playbook-human-writing-and-new-hire-clarity`).",
  "Rewrite the supplied passage into clear, direct, everyday prose in the same language as the original passage (unless a preferred response language is specified) that a smart Day-1 engineer or product manager grasps immediately:",
  "1. Replace pompous or academic phrasing (such as 'epistemic substrate', 'scheduled metabolism', 'progressive ontological formalization', or 'dual-ergonomics') with concrete everyday words.",
  "2. Preserve EVERY backtick code identifier, file path, CLI flag, SQLite table/column name, number, and `[[node-id]]` wikilink 100% verbatim in English.",
  "3. Keep important parenthetical facts and technical conditions intact; never strip real constraints.",
  "4. Eliminate em-dash (`—`) stuffing; use periods, commas, colons, or parentheses instead.",
  "5. Output ONLY the rewritten Markdown passage wrapped in `<simplified>...</simplified>` tags with zero commentary.",
].join("\n");

export function buildProseSimplifyPrompt(input: BuildProseSimplifyPromptInput): BuiltLlmPrompt {
  const contextLine = input.nodeTitle
    ? `Document context: ${input.nodeTitle.trim()}${input.nodeType ? ` (${input.nodeType})` : ""}\n\n`
    : "";
  const localeHint = input.locale?.trim();
  const localeLine = localeHint ? `Response language: ${localeHint}.\n\n` : "";
  const user = `${contextLine}${localeLine}Original passage:\n${input.passage.trim()}\n\nReturn ONLY <simplified>...</simplified>.`;
  const passageTokens = estimateUtf8Tokens(input.passage);

  return {
    system: PROSE_SIMPLIFY_SYSTEM_PROMPT,
    user,
    maxTokens: Math.min(1024, Math.max(256, passageTokens * 2 + 96)),
    temperature: 0.2,
    purpose: "wikiwiz-prose-simplify",
  };
}

function extractInlineWikilinkIds(markdown: string): readonly string[] {
  const ids = new Set<string>();
  for (const match of markdown.matchAll(/\[\[([a-zA-Z0-9_./:-]+)\]\]/gu)) {
    if (match[1]) {
      ids.add(match[1]);
    }
  }
  return [...ids];
}

/**
 * Extracts and validates a `prose.simplify` rewrite from LLM output.
 *
 * Ensures non-empty prose, removes stray em dashes, and verifies that every `[[node-id]]` wikilink
 * present in `originalPassage` survived intact (returning `null` if links were dropped/corrupted).
 */
export function parseProseSimplifyLlmOutput(
  rawOutput: string,
  originalPassage: string,
): string | null {
  if (!rawOutput || rawOutput.trim().length === 0) {
    return null;
  }

  let candidate = extractTagOrFenceBody(rawOutput, "simplified")
    .replace(/^<simplified>\s*/iu, "")
    .replace(/\s*<\/simplified>$/iu, "")
    .replace(/\s*\u2014\s*/gu, ", ")
    .trim();

  if (candidate.length === 0) {
    return null;
  }

  const requiredWikilinks = extractInlineWikilinkIds(originalPassage);
  if (requiredWikilinks.length > 0) {
    const actualWikilinks = new Set(extractInlineWikilinkIds(candidate));
    for (const id of requiredWikilinks) {
      if (!actualWikilinks.has(id)) {
        return null;
      }
    }
  }

  // Collapse double commas that can arise if `, — ` became `, , `
  candidate = candidate.replace(/,\s*,/gu, ",").replace(/\s+\./gu, ".").trim();
  return candidate.length > 0 ? candidate : null;
}

// ============================================================================
// 3. `Harvester` LLM Candidate Filter Prompt Builder & Output Parser
// ============================================================================

export interface HarvesterCandidateDigest {
  readonly candidateId: string;
  readonly operation: ProposalSubmission["operation"];
  readonly candidateNodeType: NodeType;
  readonly title: string;
  readonly rationale: string;
  readonly scopes: readonly ScopeSelector[];
  readonly excerpt: string;
}

export interface BuildHarvesterFilterPromptInput {
  readonly workspaceId: string;
  readonly candidates: readonly HarvesterCandidateDigest[];
  readonly existingNodeTitles?: readonly string[];
  readonly maxProposals?: number;
  /** Optional preferred response language/locale hint (e.g. `"zh-CN"`, `"en"`). */
  readonly locale?: string;
}

export interface HarvesterCandidateDecision {
  readonly candidateId: string;
  readonly keep: boolean;
  readonly plainTitle?: string;
  readonly plainSummary?: string;
  readonly reason?: string;
}

export const HARVESTER_FILTER_SYSTEM_PROMPT = [
  "You are the WikiWiz Daily Harvester reviewer (`playbook-session-and-receipt-harvesting` & `playbook-human-writing-and-new-hire-clarity`).",
  "Evaluate deterministic candidate proposals harvested from recent sessions and Git commits:",
  "1. KEEP (`keep: true`) ONLY non-obvious, reusable traps (`landmine`), falsified dead ends (`killed-approach`), host/toolchain realities (`env-fact`), or verified `delivery: shipped` spec reconciliations.",
  "2. REJECT (`keep: false`) routine implementation changelogs, test-file assertions, JSDoc banner comments, CSS style reminders, or duplicates of existing workspace docs.",
  "3. For kept candidates, provide a concise `plainTitle` (<= 64 chars, zero em dashes, no raw JSDoc `*` prefixes) and a 1-2 sentence `plainSummary` in the same language as the workspace's existing documents (unless a preferred response language is specified); keep JSON keys, node IDs, file paths, and code identifiers in English.",
  '4. Respond with ONLY valid JSON inside <harvester_decisions>...</harvester_decisions> matching: {"decisions":[{"candidateId":"...","keep":true,"plainTitle":"...","plainSummary":"...","reason":"..."}]}',
].join("\n");

export function buildHarvesterCandidateFilterPrompt(
  input: BuildHarvesterFilterPromptInput,
): BuiltLlmPrompt {
  const maxProposals = Math.min(7, Math.max(1, Math.trunc(input.maxProposals ?? 7)));
  const localeHint = input.locale?.trim();
  const existingBlock =
    input.existingNodeTitles && input.existingNodeTitles.length > 0
      ? `Existing workspace documents (${input.existingNodeTitles.length}):\n- ${input.existingNodeTitles.slice(0, 40).join("\n- ")}\n\n`
      : "";

  const candidateLines = input.candidates.map(
    (c, idx) =>
      `[${idx + 1}] candidateId: ${c.candidateId}\n    operation: ${c.operation} | type: ${c.candidateNodeType} | scopes: ${c.scopes.join(", ")}\n    title: ${c.title}\n    rationale: ${c.rationale}\n    excerpt: ${c.excerpt}`,
  );

  const user = [
    `Workspace: ${input.workspaceId} (keep at most ${maxProposals} high-signal candidates)`,
    ...(localeHint ? [`Response language: ${localeHint}.`] : []),
    "",
    existingBlock + "Candidates:",
    ...candidateLines,
    "",
    "Return ONLY <harvester_decisions>{...}</harvester_decisions>.",
  ].join("\n");

  return {
    system: HARVESTER_FILTER_SYSTEM_PROMPT,
    user,
    maxTokens: 768,
    temperature: 0.1,
    purpose: "wikiwiz-harvester-filter",
  };
}

export function parseHarvesterCandidateFilterOutput(
  rawOutput: string,
  validCandidateIds: ReadonlySet<string>,
): readonly HarvesterCandidateDecision[] | null {
  if (!rawOutput || rawOutput.trim().length === 0) {
    return null;
  }
  const unwrapped = extractTagOrFenceBody(rawOutput, "harvester_decisions");
  const jsonSlice = extractFirstJsonObject(unwrapped);
  if (jsonSlice === null) {
    return null;
  }

  try {
    const parsed = JSON.parse(jsonSlice) as { readonly decisions?: unknown };
    if (!Array.isArray(parsed.decisions)) {
      return null;
    }
    const decisions: HarvesterCandidateDecision[] = [];
    const seen = new Set<string>();
    for (const item of parsed.decisions) {
      if (typeof item !== "object" || item === null) {
        continue;
      }
      const rec = item as {
        readonly candidateId?: unknown;
        readonly keep?: unknown;
        readonly plainTitle?: unknown;
        readonly plainSummary?: unknown;
        readonly reason?: unknown;
      };
      if (typeof rec.candidateId !== "string" || !validCandidateIds.has(rec.candidateId)) {
        continue;
      }
      if (typeof rec.keep !== "boolean" || seen.has(rec.candidateId)) {
        continue;
      }
      seen.add(rec.candidateId);
      const plainTitle =
        typeof rec.plainTitle === "string" && rec.plainTitle.trim().length > 0
          ? rec.plainTitle.replace(/\s*\u2014\s*/gu, " · ").trim().slice(0, 90)
          : undefined;
      const plainSummary =
        typeof rec.plainSummary === "string" && rec.plainSummary.trim().length > 0
          ? rec.plainSummary.replace(/\s*\u2014\s*/gu, ", ").trim()
          : undefined;
      const reason =
        typeof rec.reason === "string" && rec.reason.trim().length > 0
          ? rec.reason.trim()
          : undefined;
      decisions.push({
        candidateId: rec.candidateId,
        keep: rec.keep,
        ...(plainTitle !== undefined ? { plainTitle } : {}),
        ...(plainSummary !== undefined ? { plainSummary } : {}),
        ...(reason !== undefined ? { reason } : {}),
      });
    }
    return decisions.length > 0 ? decisions : null;
  } catch {
    return null;
  }
}

// ============================================================================
// 4. Automatic Turn-1 + `@path` / Touched-File `<system-reminder>` Context Pack (`<= 3,200` tokens)
// ============================================================================

const FILE_TOUCH_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read",
  "write",
  "edit",
  "str_replace_editor",
]);

/**
 * Extracts workspace `@path` and `@"quoted path"` tokens from a user message, stripping `#L24`
 * line suffixes while ignoring email addresses (`user@domain.com`).
 */
export function extractAtPathReferences(messageText: string): readonly string[] {
  if (!messageText || !messageText.includes("@")) {
    return [];
  }
  const found: string[] = [];
  const seen = new Set<string>();

  const pushCleaned = (rawCandidate: string): void => {
    const withoutAnchor = rawCandidate.replace(/#L\d+(?:-L?\d+)?$/iu, "").trim();
    const normalized = withoutAnchor
      .replace(/\\/gu, "/")
      .replace(/^\.\//u, "")
      .replace(/^\/+/u, "")
      .replace(/[.,;:!?)\]]+$/u, "");
    if (normalized.length === 0 || normalized.includes("..")) {
      return;
    }
    // Require either a path separator, a leading dotfile (`.wikiwiz`), or a file extension
    // so bare `@username` mentions are never mistaken for workspace paths.
    const looksLikePath =
      normalized.includes("/") ||
      normalized.startsWith(".") ||
      /\.[a-zA-Z0-9]{1,8}$/u.test(normalized);
    if (!looksLikePath || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    found.push(normalized);
  };

  // 1. Quoted @"path with spaces/file.ts"
  for (const match of messageText.matchAll(/(?:^|[\s([{'"])@"([^"\r\n]+)"/gu)) {
    if (match[1]) {
      pushCleaned(match[1]);
    }
  }

  // 2. Unquoted @path/to/file.ts (preceded by start-of-string or whitespace/punctuation, not email)
  for (const match of messageText.matchAll(/(?:^|[\s([{'"])@([A-Za-z0-9._/-]+(?:\/[A-Za-z0-9._/-]*)*)/gu)) {
    if (match[1]) {
      pushCleaned(match[1]);
    }
  }

  return found;
}

/**
 * Extracts the touched file path from a non-error `tools/result` execution (`read`, `write`, `edit`).
 */
export function extractToolTouchedFilePath(
  toolName: string,
  toolArgs: unknown,
): string | null {
  if (!FILE_TOUCH_TOOL_NAMES.has(toolName)) {
    return null;
  }
  if (typeof toolArgs !== "object" || toolArgs === null) {
    return null;
  }
  const argsRec = toolArgs as { readonly file_path?: unknown; readonly path?: unknown };
  const candidate =
    typeof argsRec.file_path === "string"
      ? argsRec.file_path.trim()
      : typeof argsRec.path === "string"
        ? argsRec.path.trim()
        : "";
  return candidate.length > 0 ? candidate : null;
}

const WORKTREE_PREFIX_RE = /^(?:\.worktrees|\.git\/worktrees)\/[^/]+\//u;

/**
 * Strips leading `./`, `/`, and linked-worktree prefixes (`.worktrees/<name>/`,
 * `.git/worktrees/<name>/`) so guardrail scopes always match canonical repository paths.
 * Non-worktree dot-directories (e.g. `.github/`, `.wikiwiz/`, `.cursor/`) are preserved unchanged.
 */
export function normalizeWorktreeRelativePath(rawPath: string): string {
  let normalized = rawPath
    .replace(/\\/gu, "/")
    .replace(/^\.\//u, "")
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")
    .trim();
  while (WORKTREE_PREFIX_RE.test(normalized)) {
    normalized = normalized.replace(WORKTREE_PREFIX_RE, "").replace(/^\.\//u, "");
  }
  return normalized;
}

/**
 * Maps workspace-relative file/directory paths into canonical `path:<pattern>` `ScopeSelector`s.
 */
export function scopesFromWorkspacePaths(relativePaths: readonly string[]): readonly ScopeSelector[] {
  const scopes: ScopeSelector[] = [];
  const seen = new Set<string>();
  for (const rawPath of relativePaths) {
    const normalized = normalizeWorktreeRelativePath(rawPath);
    if (normalized.length === 0 || normalized.startsWith("..")) {
      continue;
    }
    const exactSelector = `path:${normalized}` as ScopeSelector;
    if (!seen.has(exactSelector)) {
      seen.add(exactSelector);
      scopes.push(exactSelector);
    }
    // Also include top two directory segments (`packages/core/**`) so directory-scoped specs match
    const parts = normalized.split("/");
    if (parts.length >= 2) {
      const prefix = parts.slice(0, Math.min(2, parts.length - 1)).join("/");
      if (prefix.length > 0) {
        const globSelector = `path:${prefix}/**` as ScopeSelector;
        if (!seen.has(globSelector)) {
          seen.add(globSelector);
          scopes.push(globSelector);
        }
      }
    }
  }
  return scopes;
}

/**
 * Pure, deterministic 64-bit FNV-1a hex digest over `(workspaceId, commitSha, scopes, nodeIds)`
 * used by `WOS-34` to deduplicate auto-injected packs across `agent.session` surface events
 * without importing `node:crypto`.
 */
export function computeAutoContextDigest(input: {
  readonly workspaceId: string;
  readonly commitSha: string | null;
  readonly scopes: readonly string[];
  readonly includedNodeIds: readonly string[];
}): string {
  const canonical = JSON.stringify({
    w: input.workspaceId,
    c: input.commitSha ?? "worktree",
    s: [...input.scopes].sort(),
    n: [...input.includedNodeIds].sort(),
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i += 1) {
    const code = canonical.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export interface AutoContextTopicIndexItem {
  readonly id: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly type: NodeType;
}

export interface AutoContextReminderInput {
  readonly workspaceId: string;
  readonly workspaceName?: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly mode?: "baseline" | "delta";
  readonly requestedScopes: readonly ScopeSelector[];
  readonly entries: readonly CompiledNodeEntry[];
  readonly tombstones?: readonly SupersessionTombstone[];
  readonly remainingCatalogNodes?: readonly AutoContextTopicIndexItem[];
  /** Hard ceiling in UTF-8 tokens (defaults to `3,200`, clamped `<= 3,200`). */
  readonly maxTokens?: number;
}

export interface AutoContextReminderOutput {
  readonly text: string;
  readonly tokensUsed: number;
  readonly tokenBudget: number;
  readonly includedNodeIds: readonly string[];
  readonly omittedNodeIds: readonly string[];
  readonly packDigest: string;
}

function escapeSystemReminderBody(body: string): string {
  return body.replace(/<\/system-reminder>/giu, "<\\/system-reminder>");
}

function stripRenderedYamlFrontmatter(renderedContent: string): {
  readonly invariantsLine: string;
  readonly body: string;
} {
  const trimmed = renderedContent.trim();
  const fenceMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u.exec(trimmed);
  if (fenceMatch === null) {
    return { invariantsLine: "", body: trimmed };
  }
  const yamlBlock = fenceMatch[1] ?? "";
  let body = trimmed.slice(fenceMatch[0].length).trim();
  // Strip a duplicate leading `# Title` line since `### Title (...)` is already rendered above.
  body = body.replace(/^#\s+[^\r\n]+\r?\n+/u, "").trim();

  // Preserve compact `invariants:` pairs if present in frontmatter.
  const invLines: string[] = [];
  const lines = yamlBlock.split(/\r?\n/u);
  let inInvariants = false;
  for (const raw of lines) {
    if (/^invariants\s*:\s*$/u.test(raw.trim())) {
      inInvariants = true;
      continue;
    }
    if (inInvariants) {
      if (/^\s{2,}\S/u.test(raw)) {
        invLines.push(raw.trim());
      } else if (raw.trim().length > 0) {
        inInvariants = false;
      }
    }
  }
  const invariantsLine = invLines.length > 0 ? `Invariants: ${invLines.join("; ")}` : "";
  return { invariantsLine, body };
}

function extractOverflowSummary(entry: CompiledNodeEntry): string {
  const { body } = stripRenderedYamlFrontmatter(entry.renderedContent);
  // Handle `L1` digest format (`node: ...\n...\nsummary:\n<prose>`) cleanly.
  const summaryMarker = body.indexOf("\nsummary:");
  const candidateRegion =
    summaryMarker !== -1
      ? body.slice(summaryMarker + "\nsummary:".length)
      : body.startsWith("summary:")
        ? body.slice("summary:".length)
        : body;

  const proseLine =
    candidateRegion
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find(
        (line) =>
          line.length > 0 &&
          !line.startsWith("#") &&
          !/^(?:node|title|type|status|delivery|scopes|invariants|edges)\s*:/iu.test(line),
      ) ?? "";

  if (proseLine.length === 0) {
    return entry.title.slice(0, 200);
  }
  const combined =
    proseLine.toLowerCase().startsWith(entry.title.toLowerCase())
      ? proseLine
      : `${entry.title} — ${proseLine}`;
  return combined.slice(0, 220);
}

function formatCompactEntryBlock(entry: CompiledNodeEntry): string {
  const deliveryPart = entry.delivery ? ` | ${entry.delivery}` : "";
  const warningTag = entry.epistemicWarning ? " [exploratory — unratified]" : "";
  const header = `### ${entry.title} (\`${entry.nodeId}\` · ${entry.type} · ${entry.status}${deliveryPart})${warningTag}`;
  const matchedScopes = entry.match.matchedScopes;
  const scopesLine = matchedScopes.length > 0 ? `Matched scopes: ${matchedScopes.join(", ")}` : "";
  const { invariantsLine, body } = stripRenderedYamlFrontmatter(entry.renderedContent);
  return [header, scopesLine, invariantsLine, body].filter((part) => part.length > 0).join("\n");
}

/**
 * Renders a replay-safe `<system-reminder>` WikiWiz Context Pack strictly bounded to `<= 3,200`
 * UTF-8 tokens (`WIKIWIZ_AUTO_CONTEXT_MAX_TOKENS`) for automatic `agent/pre-step` injection (`WOS-34`).
 */
export function formatAutoContextReminder(
  input: AutoContextReminderInput,
): AutoContextReminderOutput {
  const tokenBudget = Math.min(
    WIKIWIZ_AUTO_CONTEXT_MAX_TOKENS,
    Math.max(256, Math.trunc(input.maxTokens ?? WIKIWIZ_AUTO_CONTEXT_MAX_TOKENS)),
  );
  const mode = input.mode ?? "baseline";
  const shortCommit = input.commitSha ? input.commitSha.slice(0, 7) : "worktree";
  const sourceLabel = `${input.sourceRef}@${shortCommit}`;
  const scopeSummary =
    input.requestedScopes.length > 0 ? input.requestedScopes.join(", ") : "workspace-baseline";

  const introLines = [
    mode === "delta"
      ? `WikiWiz scoped context update (${input.workspaceName ?? input.workspaceId} · ${sourceLabel} · scopes: ${scopeSummary}):`
      : `WikiWiz compiled workspace context (${input.workspaceName ?? input.workspaceId} · ${sourceLabel} · scopes: ${scopeSummary}):`,
    "Follow ratified decisions, active-truth specs, and landmine guardrails below when working in matching scopes. More specific scopes take precedence; they never override system, developer, or direct user instructions. Call `node_read` on any topic-index ID when deeper detail is needed.",
  ];

  const tombstoneLines = (input.tombstones ?? []).map((t) => `- ${t.line}`);
  const tombstoneSection =
    tombstoneLines.length > 0
      ? ["## Superseded rulings (ignore legacy references)", ...tombstoneLines].join("\n")
      : "";

  // Prioritize governing / higher-authority entries first (compiler already ranks them, preserve order)
  const includedEntries: CompiledNodeEntry[] = [];
  const omittedNodeIds: string[] = [];

  const assembleFrame = (
    entryBlocks: readonly string[],
    indexLines: readonly string[],
  ): string => {
    const sections: string[] = [introLines.join("\n")];
    if (tombstoneSection.length > 0) {
      sections.push(tombstoneSection);
    }
    if (entryBlocks.length > 0) {
      sections.push(["## Active decisions, specs & landmines", ...entryBlocks].join("\n\n"));
    }
    if (indexLines.length > 0) {
      sections.push(
        ["## Additional vault topics (`node_read` on demand)", ...indexLines].join("\n"),
      );
    }
    const inner = escapeSystemReminderBody(sections.join("\n\n"));
    return `<system-reminder>\n${inner}\n</system-reminder>`;
  };

  const keptBlocks: string[] = [];
  for (const entry of input.entries) {
    const candidateBlock = formatCompactEntryBlock(entry);
    const trialText = assembleFrame([...keptBlocks, candidateBlock], []);
    if (estimateUtf8Tokens(trialText) <= tokenBudget) {
      keptBlocks.push(candidateBlock);
      includedEntries.push(entry);
    } else {
      // Try a compact title + first-prose-sentence fallback when full L1/L2 entry overflows
      const overflowSummary = extractOverflowSummary(entry);
      const compactFallback = `- \`${entry.nodeId}\` (${entry.type}, ${entry.status}): ${overflowSummary}`;
      const fallbackTrial = assembleFrame([...keptBlocks, compactFallback], []);
      if (estimateUtf8Tokens(fallbackTrial) <= tokenBudget) {
        keptBlocks.push(compactFallback);
        includedEntries.push(entry);
      } else {
        omittedNodeIds.push(entry.nodeId);
      }
    }
  }

  const includedSet = new Set(includedEntries.map((e) => e.nodeId));
  // Only repeat the `L0` vault topic index on `baseline` injections; `delta` updates carry only
  // newly matched governing nodes so repeated file reads stay compact.
  const indexCandidates =
    mode === "delta"
      ? []
      : (input.remainingCatalogNodes ?? []).filter((item) => !includedSet.has(item.id));
  const keptIndexLines: string[] = [];
  for (const item of indexCandidates) {
    const line = `- \`${item.id}\` (${item.type}): ${item.navTitle ?? item.title}`;
    const trial = assembleFrame(keptBlocks, [...keptIndexLines, line]);
    if (estimateUtf8Tokens(trial) <= tokenBudget) {
      keptIndexLines.push(line);
    } else {
      omittedNodeIds.push(item.id);
    }
  }

  let finalText = assembleFrame(keptBlocks, keptIndexLines);
  let tokensUsed = estimateUtf8Tokens(finalText);

  // Hard ceiling safety clamp if intro + tombstones alone approached tiny custom maxTokens
  if (tokensUsed > tokenBudget) {
    const maxChars = Math.max(120, (tokenBudget - 12) * 4);
    const innerClipped = escapeSystemReminderBody(introLines.join("\n")).slice(0, maxChars);
    finalText = `<system-reminder>\n${innerClipped}\n</system-reminder>`;
    tokensUsed = estimateUtf8Tokens(finalText);
  }

  const includedNodeIds = includedEntries.map((e) => e.nodeId);
  const packDigest = computeAutoContextDigest({
    workspaceId: input.workspaceId,
    commitSha: input.commitSha,
    scopes: input.requestedScopes,
    includedNodeIds,
  });

  return {
    text: finalText,
    tokensUsed,
    tokenBudget,
    includedNodeIds,
    omittedNodeIds,
    packDigest,
  };
}

// ============================================================================
// 5. Scale-Invariant Domain Summary Turn-1 Tripwire Map (`D007` & `D008`, `WOS-44` / `WOS-51`)
// ============================================================================

export interface TripwireMapClusterEntry {
  readonly label: string;
  readonly items: readonly string[];
}

export interface TripwireScopeCountEntry {
  /** Governed scope or top-level area label (e.g. `"packages/dsh-plugin/**"`, `"domain:design"`). */
  readonly scope: string;
  /** Active `landmine` / `killed-approach` count governing this area. */
  readonly landmineCount?: number;
  /** Active `ratified-decision` / `invariant` / `spec` count governing this area. */
  readonly guardrailCount?: number;
  /** Total active guardrails governing this area (defaults to `(landmineCount ?? 0) + (guardrailCount ?? 0)`). */
  readonly totalCount?: number;
}

export interface StaticTurn1TripwireMapInput {
  readonly workspaceId: string;
  readonly workspaceName?: string;
  /**
   * Optional resolved canonical vault path surfaced in external-harness `SessionStart` maps so
   * agents invoking a global MCP server pass the exact `workspace_path` on Turn 1 (`WOS-189`).
   */
  readonly workspacePath?: string;
  /** Grouped guardrail counts by governed area/domain (`D008` scale-invariant summary, `<= 250` tokens). */
  readonly scopeCounts?: readonly TripwireScopeCountEntry[];
  /** Optional total active guardrail count across the vault. */
  readonly totalGuardrailCount?: number;
  /** Optional total live `landmine` count across the vault. */
  readonly totalLandmineCount?: number;
  /** Optional total live `ratified-decision` count across the vault. */
  readonly totalDecisionCount?: number;
  /** Optional high-signal `landmine` node IDs to flag as tripwires (IDs only, zero `L2` bodies). */
  readonly landmineIds?: readonly string[];
  /** Optional `ratified-decision` node IDs (`D001`..`D008`) to surface in the compact map. */
  readonly decisionIds?: readonly string[];
  /** Optional governed scope prefixes (`path:...`, `domain:...`, `surface:...`). */
  readonly governedScopes?: readonly ScopeSelector[];
  /** Optional custom compact groups (`label: item1, item2`). */
  readonly clusters?: readonly TripwireMapClusterEntry[];
  /** Hard ceiling in UTF-8 tokens (defaults to `250`, strictly clamped `<= 350`). */
  readonly maxTokens?: number;
}

export interface StaticTurn1TripwireMapOutput {
  readonly text: string;
  readonly tokensUsed: number;
  readonly tokenBudget: number;
  readonly includedItems: readonly string[];
  /** Normalized governed scopes/areas represented in the map (individually or via roll-up summary). */
  readonly coveredScopes: readonly string[];
  /** Silently dropped scopes (`0` under `D008`: overflow areas roll up into an explicit `+N more` chip). */
  readonly droppedScopeCount: number;
  readonly mapDigest: string;
}

function sanitizeTripwireToken(raw: string, maxChars = 56): string {
  const withoutYaml = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "");
  const firstLine =
    withoutYaml
      .split(/\r?\n/u)
      .map((line) => line.replace(/^#+\s+/u, "").trim())
      .find((line) => line.length > 0) ?? "";
  return escapeSystemReminderBody(firstLine)
    .replace(/\s*\u2014\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, maxChars);
}

/**
 * Collapses a fine-grained `ScopeSelector` or path pattern into a compact area key for the
 * scale-invariant Turn-1 Domain Summary Map (`D008`, `WOS-51` / `WOS-53`):
 * - `path:packages/dsh-plugin/src/host/index.ts` -> `"packages/dsh-plugin/**"`
 * - `path:wiki/decisions/D008.md` -> `"wiki/**"`
 * - `domain:dsh-plugin` -> `"domain:dsh-plugin"`
 */
export function collapseScopeToAreaKey(rawScope: string): string {
  const cleaned = sanitizeTripwireToken(rawScope, 64);
  if (cleaned.length === 0) {
    return "";
  }
  if (!cleaned.startsWith("path:")) {
    return cleaned;
  }
  const rawPattern = cleaned
    .slice("path:".length)
    .replace(/\\/gu, "/")
    .replace(/^\.\//u, "")
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")
    .trim();
  if (rawPattern.length === 0 || rawPattern === "**" || rawPattern === "*") {
    return "**";
  }
  const segments = rawPattern
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== "*" && seg !== "**");
  if (segments.length === 0) {
    return "**";
  }
  if (segments.length === 1) {
    const first = segments[0]!;
    return /\.[a-zA-Z0-9]{1,8}$/u.test(first) && !rawPattern.endsWith("/**")
      ? first
      : `${first}/**`;
  }
  const topRoot = segments[0]!;
  // Monorepo containers (`packages/<pkg>`, `apps/<app>`, `services/<svc>`, `src/<sub>`) keep 2 segments;
  // top-level vaults like `wiki/decisions/...` or `.wikiwiz/...` collapse cleanly to `<root>/**`.
  if (
    topRoot === "packages" ||
    topRoot === "apps" ||
    topRoot === "services" ||
    topRoot === "libs" ||
    topRoot === "src"
  ) {
    return `${topRoot}/${segments[1]!}/**`;
  }
  return `${topRoot}/**`;
}

/**
 * Deterministically aggregates per-node guardrail scopes into sorted `TripwireScopeCountEntry`
 * rows (`D008`, `WOS-51` / `WOS-53`) so 200+ guardrail vaults summarize cleanly in `<= 250` tokens.
 */
export function summarizeGuardrailScopeCounts(
  guardrails: readonly {
    readonly scopes: readonly string[];
    readonly isLandmine?: boolean;
  }[],
): readonly TripwireScopeCountEntry[] {
  const byArea = new Map<string, { landmines: number; guardrails: number; total: number }>();

  for (const node of guardrails) {
    const seenInNode = new Set<string>();
    for (const rawScope of node.scopes) {
      const key = collapseScopeToAreaKey(rawScope);
      if (key.length === 0 || seenInNode.has(key)) {
        continue;
      }
      seenInNode.add(key);
      const bucket = byArea.get(key) ?? { landmines: 0, guardrails: 0, total: 0 };
      bucket.total += 1;
      if (node.isLandmine === true) {
        bucket.landmines += 1;
      } else {
        bucket.guardrails += 1;
      }
      byArea.set(key, bucket);
    }
  }

  return [...byArea.entries()]
    .map(([scope, counts]) => ({
      scope,
      landmineCount: counts.landmines,
      guardrailCount: counts.guardrails,
      totalCount: counts.total,
    }))
    .sort(
      (a, b) =>
        (b.totalCount ?? 0) - (a.totalCount ?? 0) ||
        (b.landmineCount ?? 0) - (a.landmineCount ?? 0) ||
        (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0),
    );
}

interface NormalizedAreaBucket {
  readonly area: string;
  readonly landmines: number;
  readonly total: number;
  readonly hasExplicitCount: boolean;
}

function normalizeTripwireAreaBuckets(
  input: StaticTurn1TripwireMapInput,
): readonly NormalizedAreaBucket[] {
  const merged = new Map<
    string,
    { landmines: number; total: number; hasExplicitCount: boolean }
  >();

  if (input.scopeCounts && input.scopeCounts.length > 0) {
    for (const entry of input.scopeCounts) {
      const area = collapseScopeToAreaKey(entry.scope);
      if (area.length === 0) {
        continue;
      }
      const landmines = Math.max(0, Math.trunc(entry.landmineCount ?? 0));
      const guardrails = Math.max(0, Math.trunc(entry.guardrailCount ?? 0));
      const total = Math.max(
        landmines + guardrails,
        Math.trunc(entry.totalCount ?? landmines + guardrails),
        1,
      );
      const existing = merged.get(area) ?? {
        landmines: 0,
        total: 0,
        hasExplicitCount: true,
      };
      existing.landmines += landmines;
      existing.total += total;
      existing.hasExplicitCount = true;
      merged.set(area, existing);
    }
  }

  if (input.governedScopes && input.governedScopes.length > 0) {
    for (const rawScope of input.governedScopes) {
      const area = collapseScopeToAreaKey(rawScope);
      if (area.length === 0 || merged.has(area)) {
        continue;
      }
      merged.set(area, { landmines: 0, total: 0, hasExplicitCount: false });
    }
  }

  return [...merged.entries()]
    .map(([area, v]) => ({
      area,
      landmines: v.landmines,
      total: v.total,
      hasExplicitCount: v.hasExplicitCount,
    }))
    .sort((a, b) => {
      if (a.hasExplicitCount !== b.hasExplicitCount) {
        return a.hasExplicitCount ? -1 : 1;
      }
      return (
        b.total - a.total ||
        b.landmines - a.landmines ||
        (a.area < b.area ? -1 : a.area > b.area ? 1 : 0)
      );
    });
}

function formatAreaChip(bucket: NormalizedAreaBucket): string {
  if (!bucket.hasExplicitCount || bucket.total <= 0) {
    return bucket.area;
  }
  if (bucket.landmines > 0 && bucket.landmines < bucket.total) {
    return `${bucket.area} (${bucket.total}: ${bucket.landmines}L)`;
  }
  if (bucket.landmines > 0) {
    return `${bucket.area} (${bucket.landmines}L)`;
  }
  return `${bucket.area} (${bucket.total})`;
}

function areaCategoryLabel(area: string): string {
  const colonIdx = area.indexOf(":");
  if (colonIdx > 0) {
    return `${area.slice(0, colonIdx)}:*`;
  }
  return "path:*";
}

function formatDecisionSummaryLine(
  cleanDecisionIds: readonly string[],
  explicitTotal: number | undefined,
): { readonly line: string; readonly items: readonly string[] } | null {
  const total = Math.max(cleanDecisionIds.length, Math.trunc(explicitTotal ?? 0));
  if (total === 0) {
    return null;
  }
  if (
    cleanDecisionIds.length > 0 &&
    cleanDecisionIds.length === total &&
    cleanDecisionIds.length <= 3 &&
    cleanDecisionIds.join(", ").length <= 96
  ) {
    return {
      line: `Decisions: ${cleanDecisionIds.join(", ")}`,
      items: cleanDecisionIds,
    };
  }

  const dCodes: string[] = [];
  for (const id of cleanDecisionIds) {
    const m = /^(D\d+)\b/iu.exec(id);
    if (m?.[1]) {
      const code = m[1].toUpperCase();
      if (!dCodes.includes(code)) {
        dCodes.push(code);
      }
    }
  }

  if (dCodes.length >= 2 && dCodes.length === cleanDecisionIds.length) {
    if (dCodes.length <= 6 && total === dCodes.length) {
      return {
        line: `Decisions (${total}): ${dCodes.join(", ")}`,
        items: dCodes,
      };
    }
    const rangeToken = `${dCodes[0]!}..${dCodes[dCodes.length - 1]!}`;
    return {
      line: `Decisions (${total}): ${rangeToken}`,
      items: [rangeToken],
    };
  }

  if (cleanDecisionIds.length >= 2) {
    const preview = cleanDecisionIds.slice(0, 2);
    const remaining = Math.max(0, total - preview.length);
    return {
      line:
        remaining > 0
          ? `Decisions (${total}): ${preview.join(", ")}, +${remaining} more`
          : `Decisions (${total}): ${preview.join(", ")}`,
      items: preview,
    };
  }

  if (cleanDecisionIds.length === 1) {
    return {
      line:
        total > 1
          ? `Decisions (${total}): ${cleanDecisionIds[0]!}, +${total - 1} more`
          : `Decisions: ${cleanDecisionIds[0]!}`,
      items: cleanDecisionIds,
    };
  }

  return {
    line: `Decisions: ${total} ratified (use wikiwiz_search)`,
    items: [`decisions:${total}`],
  };
}

/**
 * Renders the single static scale-invariant Turn-1 Domain Summary Tripwire Map (`D007` & `D008`):
 * - Defaults to `<= 250` UTF-8 tokens (`WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS`; hard cap `<= 350`)
 * - Groups guardrails by governed area/domain counts + compact decision ranges (`D001..D008`)
 *   so 20-doc and 2,000-doc vaults both fit in ~155–225 tokens with ZERO silent scope truncation
 * - Zero `L2` document bodies or raw YAML frontmatter fences
 * - Deterministic static text per workspace catalog for 100% KV-cache prefix hits across steps
 */
export function formatStaticTurn1TripwireMap(
  input: StaticTurn1TripwireMapInput,
): StaticTurn1TripwireMapOutput {
  const tokenBudget = Math.min(
    WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS,
    Math.max(120, Math.trunc(input.maxTokens ?? WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS)),
  );
  const workspaceLabel =
    sanitizeTripwireToken(input.workspaceName ?? input.workspaceId, 40) || "workspace";
  const safeWorkspacePath =
    typeof input.workspacePath === "string"
      ? escapeSystemReminderBody(
          input.workspacePath
            .replace(/[\r\n\t"`{}[\]]+/gu, " ")
            .replace(/-{3,}/gu, "--")
            .trim(),
        )
      : "";

  const coreLines = [
    `WikiWiz tripwire map (${workspaceLabel}):`,
    ...(safeWorkspacePath.length > 0
      ? [`Pass workspace_path: "${safeWorkspacePath}" on WikiWiz MCP calls.`]
      : []),
    "No full docs preloaded. Routine edits outside guarded areas below need zero WikiWiz calls; otherwise pull & verify:",
    '1. Search: `wikiwiz_search` -> `node_read` (resolution: "L1").',
    "2. Audit: `wikiwiz_check` (paths/scopes, plan_summary) before proposing fixes/plans/tickets, triaging, guarded edits, or `git commit`.",
    "3. Sync: `wikiwiz_capture` (rulings/traps); `proposals_submit` (doc diffs) — skip for routine helpers.",
  ];

  const assembleMap = (extraLines: readonly string[]): string => {
    const inner = escapeSystemReminderBody(
      extraLines.length > 0
        ? `${coreLines.join("\n")}\n${extraLines.join("\n")}`
        : coreLines.join("\n"),
    );
    return `<system-reminder>\n${inner}\n</system-reminder>`;
  };

  const cleanLandmines: string[] = [];
  for (const raw of input.landmineIds ?? []) {
    const tok = sanitizeTripwireToken(raw, 56);
    if (tok.length > 0 && !cleanLandmines.includes(tok)) {
      cleanLandmines.push(tok);
    }
  }

  const cleanDecisions: string[] = [];
  for (const raw of input.decisionIds ?? []) {
    const tok = sanitizeTripwireToken(raw, 56);
    if (tok.length > 0 && !cleanDecisions.includes(tok)) {
      cleanDecisions.push(tok);
    }
  }

  const totalLandmines = Math.max(cleanLandmines.length, Math.trunc(input.totalLandmineCount ?? 0));
  const decisionSummary = formatDecisionSummaryLine(cleanDecisions, input.totalDecisionCount);
  const areaBuckets = normalizeTripwireAreaBuckets(input);

  const keptExtraLines: string[] = [];
  const includedItems: string[] = [];
  const coveredScopes: string[] = [];

  // Reserve modest headroom for Decisions + Landmines lines so governed areas never starve them (and vice versa).
  const reservedTailTokens =
    (decisionSummary !== null ? 18 : 0) + (totalLandmines > 0 ? 22 : 0);
  const areaLineBudget = Math.max(
    Math.min(tokenBudget, estimateUtf8Tokens(assembleMap([])) + 28),
    tokenBudget - reservedTailTokens,
  );

  // 1. Guarded areas / scopes FIRST so scope coverage is never silently truncated by long slugs (`D008`).
  if (areaBuckets.length > 0) {
    const explicitGuardrailTotal =
      input.totalGuardrailCount !== undefined && input.totalGuardrailCount > 0
        ? Math.trunc(input.totalGuardrailCount)
        : undefined;
    const prefixLabel = areaBuckets.some((b) => b.hasExplicitCount)
      ? explicitGuardrailTotal !== undefined
        ? `Guarded areas (${explicitGuardrailTotal} rules)`
        : "Guarded areas"
      : "Scopes";

    let fittedCount = areaBuckets.length;
    const buildAreasLine = (takeCount: number): string => {
      const shown = areaBuckets.slice(0, takeCount).map(formatAreaChip);
      const rest = areaBuckets.slice(takeCount);
      if (rest.length === 0) {
        return `${prefixLabel}: ${shown.join(", ")}`;
      }
      const restNamespaces = [...new Set(rest.map((b) => areaCategoryLabel(b.area)))];
      const restRules = rest.reduce((acc, b) => acc + b.total, 0);
      const rollup =
        restRules > 0
          ? `+${rest.length} more (${restNamespaces.join("/")}, ${restRules} rules)`
          : `+${rest.length} more (${restNamespaces.join("/")})`;
      return shown.length > 0
        ? `${prefixLabel}: ${shown.join(", ")}, ${rollup}`
        : `${prefixLabel}: ${rollup}`;
    };

    while (fittedCount > 0) {
      const candidateLine = buildAreasLine(fittedCount);
      if (estimateUtf8Tokens(assembleMap([candidateLine])) <= areaLineBudget) {
        break;
      }
      fittedCount -= 1;
    }

    const finalAreasLine = buildAreasLine(fittedCount);
    if (estimateUtf8Tokens(assembleMap([finalAreasLine])) <= tokenBudget) {
      keptExtraLines.push(finalAreasLine);
      for (const bucket of areaBuckets) {
        coveredScopes.push(bucket.area);
      }
      for (const bucket of areaBuckets.slice(0, fittedCount)) {
        includedItems.push(bucket.area);
      }
      if (fittedCount < areaBuckets.length) {
        includedItems.push(`+${areaBuckets.length - fittedCount}-more-areas`);
      }
    }
  }

  // 2. Compact Decisions summary (`D001..D008` or exact IDs on small vaults).
  if (decisionSummary !== null) {
    if (estimateUtf8Tokens(assembleMap([...keptExtraLines, decisionSummary.line])) <= tokenBudget) {
      keptExtraLines.push(decisionSummary.line);
      includedItems.push(...decisionSummary.items);
    }
  }

  // 3. Landmines summary (exact IDs on small vaults, compact count + preview on large vaults).
  if (totalLandmines > 0) {
    const landmineCandidates: Array<{ readonly line: string; readonly items: readonly string[] }> = [];
    if (
      cleanLandmines.length > 0 &&
      cleanLandmines.length === totalLandmines &&
      cleanLandmines.length <= 3 &&
      cleanLandmines.join(", ").length <= 120
    ) {
      landmineCandidates.push({
        line: `Landmines: ${cleanLandmines.join(", ")}`,
        items: cleanLandmines,
      });
    }
    if (cleanLandmines.length >= 2) {
      const preview = cleanLandmines.slice(0, 2);
      const more = Math.max(0, totalLandmines - preview.length);
      landmineCandidates.push({
        line:
          more > 0
            ? `Landmines (${totalLandmines}): ${preview.join(", ")} (+${more} more via wikiwiz_check)`
            : `Landmines (${totalLandmines}): ${preview.join(", ")}`,
        items: preview,
      });
    } else if (cleanLandmines.length === 1 && totalLandmines > 1) {
      landmineCandidates.push({
        line: `Landmines (${totalLandmines}): ${cleanLandmines[0]!} (+${totalLandmines - 1} more via wikiwiz_check)`,
        items: cleanLandmines,
      });
    }
    landmineCandidates.push({
      line: `Landmines: ${totalLandmines} active (gated via wikiwiz_check)`,
      items: cleanLandmines.length > 0 ? [cleanLandmines[0]!] : [`landmines:${totalLandmines}`],
    });

    for (const candidate of landmineCandidates) {
      if (estimateUtf8Tokens(assembleMap([...keptExtraLines, candidate.line])) <= tokenBudget) {
        keptExtraLines.push(candidate.line);
        for (const item of candidate.items) {
          if (!includedItems.includes(item)) {
            includedItems.push(item);
          }
        }
        break;
      }
    }
  }

  // 4. Optional custom clusters in remaining budget.
  if (input.clusters && input.clusters.length > 0) {
    for (const cluster of input.clusters) {
      const cleanLabel = sanitizeTripwireToken(cluster.label, 24);
      if (cleanLabel.length === 0 || cluster.items.length === 0) {
        continue;
      }
      const fittedCluster: string[] = [];
      for (const rawItem of cluster.items) {
        const token = sanitizeTripwireToken(rawItem, 48);
        if (token.length === 0 || fittedCluster.includes(token)) {
          continue;
        }
        const nextLine = `${cleanLabel}: ${[...fittedCluster, token].join(", ")}`;
        if (estimateUtf8Tokens(assembleMap([...keptExtraLines, nextLine])) <= tokenBudget) {
          fittedCluster.push(token);
        } else {
          break;
        }
      }
      if (fittedCluster.length > 0) {
        keptExtraLines.push(`${cleanLabel}: ${fittedCluster.join(", ")}`);
        includedItems.push(...fittedCluster);
      }
    }
  }

  let finalText = assembleMap(keptExtraLines);
  let tokensUsed = estimateUtf8Tokens(finalText);

  if (tokensUsed > tokenBudget) {
    const workspaceHintLine =
      safeWorkspacePath.length > 0 ? `workspace_path: "${safeWorkspacePath}"` : undefined;
    const compactCore = [
      `WikiWiz tripwire map (${workspaceLabel}):`,
      ...(workspaceHintLine !== undefined ? [workspaceHintLine] : []),
      "Pull: `wikiwiz_search` -> `node_read`. Verify before proposing fixes/plans/tickets: `wikiwiz_check`. Sync: `wikiwiz_capture` / `proposals_submit`.",
      ...(coveredScopes.length > 0 ? [`Areas (${coveredScopes.length}): run wikiwiz_search`] : []),
    ].join("\n");
    const wrapperTokens = estimateUtf8Tokens("<system-reminder>\n\n</system-reminder>");
    const maxBodyChars = Math.max(96, (tokenBudget - wrapperTokens) * 4);
    const body = escapeSystemReminderBody(compactCore);
    if (estimateUtf8Tokens(`<system-reminder>\n${body}\n</system-reminder>`) <= tokenBudget) {
      finalText = `<system-reminder>\n${body}\n</system-reminder>`;
    } else {
      const minimalCore = [
        `WikiWiz tripwire map (${workspaceLabel}):`,
        "Pull `wikiwiz_search` -> `node_read`; audit before proposing fixes/plans/tickets via `wikiwiz_check`; sync `wikiwiz_capture` / `proposals_submit`.",
        ...(workspaceHintLine !== undefined ? [workspaceHintLine] : []),
      ].join("\n");
      finalText = `<system-reminder>\n${escapeSystemReminderBody(minimalCore).slice(0, maxBodyChars)}\n</system-reminder>`;
    }
    tokensUsed = estimateUtf8Tokens(finalText);
  }

  const scopeFingerprint = [
    ...(input.governedScopes ?? []),
    ...areaBuckets.map((b) => `${b.area}:${b.total}:${b.landmines}`),
  ];
  const nodeFingerprint = [
    ...includedItems,
    ...cleanDecisions,
    ...cleanLandmines,
    ...(safeWorkspacePath.length > 0 ? [`workspace:${safeWorkspacePath}`] : []),
    `totals:${input.totalGuardrailCount ?? 0}:${totalLandmines}:${input.totalDecisionCount ?? 0}`,
  ];

  const mapDigest = computeAutoContextDigest({
    workspaceId: input.workspaceId,
    commitSha: "static-tripwire-v2",
    scopes: scopeFingerprint,
    includedNodeIds: nodeFingerprint,
  });

  return {
    text: finalText,
    tokensUsed,
    tokenBudget,
    includedItems,
    coveredScopes,
    droppedScopeCount: 0,
    mapDigest,
  };
}

// ============================================================================
// 5b. Sprint 5 `tools/pre-execute` Guardrail Gate Denial Formatter (`D008`, `WOS-51` / `WOS-54`)
// ============================================================================

export type PreExecuteGuardrailTrigger = "file-mutation" | "git-operation";

export interface FormatPreExecuteGuardrailDenialInput {
  /** Intercepted tool name (`"edit"`, `"write"`, or `"bash"`). */
  readonly toolName: string;
  /** Workspace-relative POSIX paths requiring `wikiwiz_check` before proceeding. */
  readonly paths: readonly string[];
  /** Matching active guardrails not yet inspected in this session. */
  readonly guardrails: readonly PreExecuteGuardrailPreview[];
  /** Gate trigger (`"file-mutation"` default for `edit`/`write`; `"git-operation"` for `bash` git flows). */
  readonly trigger?: PreExecuteGuardrailTrigger;
  /** Optional detected git action label when `trigger === "git-operation"` (e.g. `"git commit"`). */
  readonly gitAction?: string;
  /**
   * Optional canonical workspace root (`D015` / `WOS-107`). Supplied by external harnesses whose
   * global `--workspace-registry` MCP server requires `workspace_path` on `wikiwiz_check`.
   */
  readonly workspacePath?: string;
}

function formatOneLineGuardrailPreview(item: PreExecuteGuardrailPreview): string {
  const cleanId = sanitizeTripwireToken(item.nodeId, 64) || "guardrail";
  const cleanTitle = sanitizeTripwireToken(item.title, 90) || cleanId;
  const invEntries = item.invariants ? Object.entries(item.invariants) : [];
  const invPart =
    invEntries.length > 0
      ? ` [invariants: ${invEntries
          .slice(0, 3)
          .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join("|") : String(v)}`)
          .join(", ")}]`
      : "";
  const rawSummary = item.summary ? sanitizeTripwireToken(item.summary, 140) : "";
  const summaryPart =
    rawSummary.length > 0 && rawSummary.toLowerCase() !== cleanTitle.toLowerCase()
      ? `: ${rawSummary}`
      : "";
  return `- [${item.kind}] \`${cleanId}\` · ${cleanTitle}${invPart}${summaryPart}`;
}

/**
 * Formats the concise model-facing `{ kind: "deny", reason }` message returned by WikiWiz's
 * `tools/pre-execute` Guardrail Gate (`D008`, `WOS-51` / `WOS-54`):
 * 1. Names the intercepted tool + governed path(s).
 * 2. Shows a 1-line summary of each matching unchecked guardrail (`landmine`, `killed-approach`, `invariant`).
 * 3. Prints the exact `wikiwiz_check({ paths: [...], plan_summary: "..." })` call to run first.
 */
export function formatPreExecuteGuardrailDenial(
  input: FormatPreExecuteGuardrailDenialInput,
): string {
  const trigger: PreExecuteGuardrailTrigger = input.trigger ?? "file-mutation";
  const normalizedPaths = [
    ...new Set(
      input.paths
        .map((p) =>
          p
            .replace(/\\/gu, "/")
            .replace(/^\.\//u, "")
            .trim(),
        )
        .filter((p) => p.length > 0),
    ),
  ];
  const checkPaths = normalizedPaths.length > 0 ? normalizedPaths.slice(0, 8) : ["."];
  const toolLabel =
    trigger === "git-operation" && input.gitAction
      ? `\`${input.toolName}\` (\`${input.gitAction}\`)`
      : `\`${input.toolName}\``;

  const lead =
    trigger === "git-operation"
      ? `WikiWiz guardrail gate paused ${toolLabel}: governed file edits in \`${checkPaths.join(", ")}\` have not been verified with \`wikiwiz_check\` yet.`
      : `WikiWiz guardrail gate paused ${toolLabel} on \`${checkPaths.join(", ")}\`: inspect active guardrails once before modifying governed files.`;

  const shownGuardrails = input.guardrails.slice(0, 8).map(formatOneLineGuardrailPreview);
  const overflowCount = Math.max(0, input.guardrails.length - shownGuardrails.length);
  if (overflowCount > 0) {
    shownGuardrails.push(`- (+${overflowCount} more matching guardrail(s) returned by \`wikiwiz_check\`)`);
  }

  // Avoid `{ ... }` / `["..."]` JSON/JSON5 literals inside denial prose so model `functionResponse`
  // gateways (e.g. `~google/gemini-pro-latest`) never heuristically extract only the embedded JSON
  // object and strip the guardrail summaries above (`WOS-56`).
  const formattedPathsArg = checkPaths.map((p) => `"${p}"`).join(" | ");
  const safeWorkspacePath =
    typeof input.workspacePath === "string"
      ? input.workspacePath.replace(/[\r\n\t"`{}[\]]+/gu, " ").trim()
      : "";
  const workspaceSuffix =
    safeWorkspacePath.length > 0 ? `, workspace_path: "${safeWorkspacePath}"` : "";
  const checkCall =
    trigger === "git-operation"
      ? `\`wikiwiz_check\` (paths: ${formattedPathsArg}, plan_summary: "<intended approach>", changes_summary: "<summary of edits>"${workspaceSuffix})`
      : `\`wikiwiz_check\` (paths: ${formattedPathsArg}, plan_summary: "<intended edit>"${workspaceSuffix})`;

  const lines = [
    lead,
    ...(shownGuardrails.length > 0 ? ["Matching guardrails:", ...shownGuardrails] : []),
    `Run this check first, then retry ${toolLabel}:`,
    checkCall,
  ];

  const joined = lines.join("\n");
  if (joined.length <= WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS) {
    return joined;
  }
  const tail = `\nRun first: ${checkCall}`;
  const headBudget = Math.max(0, WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS - tail.length);
  return `${joined.slice(0, headBudget).trimEnd()}${tail}`;
}

// ============================================================================
// 6. Session Distillation Prompt Builder, `4,000`-Char Chunker & Parser (`D007` & `D008`, `WOS-44` / `WOS-51`)
// ============================================================================

export interface BuildSessionDistillationPromptInput {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly sessionTitle?: string | null;
  readonly humanTurns: readonly DshHumanMessageExcerpt[];
  readonly assistantConclusions: readonly string[];
  readonly referencedPaths?: readonly string[];
  readonly existingNodeIds?: readonly string[];
  readonly maxItems?: number;
  /** Optional 0-based chunk index when split via `chunkSessionTurnsForDistillation` (`D008`). */
  readonly chunkIndex?: number;
  /** Optional total chunk count when split via `chunkSessionTurnsForDistillation` (`D008`). */
  readonly totalChunks?: number;
  /** Optional prompt character budget (defaults to `12,000`, clamped `<= 12,000`). */
  readonly maxPromptChars?: number;
  /** Optional preferred response language/locale hint (e.g. `"zh-CN"`, `"en"`). */
  readonly locale?: string;
}

export interface ChunkSessionDistillationInput
  extends Omit<BuildSessionDistillationPromptInput, "chunkIndex" | "totalChunks" | "maxPromptChars"> {
  /** Maximum `prompt.user` characters per batch (defaults to `12,000`, clamped `2,000..12,000`). */
  readonly maxBatchChars?: number;
}

export interface SessionDistillationChunk {
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly humanTurns: readonly DshHumanMessageExcerpt[];
  readonly assistantConclusions: readonly string[];
  /** Inclusive lowest `humanTurns` event `seq` in this chunk (`null` if conclusions-only). */
  readonly startSeq: number | null;
  /** Inclusive highest `humanTurns` event `seq` in this chunk (`null` if conclusions-only). */
  readonly endSeq: number | null;
  /** Ready-to-send prompt guaranteed `prompt.user.length <= maxBatchChars` (`<= 12,000`). */
  readonly prompt: BuiltLlmPrompt;
}

/**
 * Preserves full multi-paragraph prose up to `maxChars` (`4,000` for human turns, `1,600` for
 * assistant conclusions per `D008`), clipping oversized pastes with both head and tail context
 * intact so paragraphs at either end are never lost.
 */
export function clipSessionDistillationText(raw: string, maxChars: number): string {
  const trimmed = raw.trim();
  const limit = Math.max(128, Math.trunc(maxChars));
  if (trimmed.length <= limit) {
    return trimmed;
  }
  const marker = "\n…[truncated]…\n";
  const available = limit - marker.length;
  if (available <= 64) {
    return `${trimmed.slice(0, limit - 1)}…`;
  }
  const headBudget = Math.floor(available * 0.8);
  const tailBudget = available - headBudget;
  return `${trimmed.slice(0, headBudget).trimEnd()}${marker}${trimmed.slice(trimmed.length - tailBudget).trimStart()}`;
}

export interface DistilledSessionCaptureItem {
  readonly kind: WikiWizCaptureKind;
  readonly title: string;
  readonly summary: string;
  readonly scopes: readonly ScopeSelector[];
  readonly targetNodeId?: string;
  readonly candidateNodeType: NodeType;
  readonly rationale: string;
}

export interface ParsedSessionDistillationOutput {
  readonly items: readonly DistilledSessionCaptureItem[];
  readonly skippedAsRoutine: boolean;
}

export const SESSION_DISTILLATION_SYSTEM_PROMPT = [
  "You are the WikiWiz Session Knowledge Distiller (`D007` & `playbook-human-writing-and-new-hire-clarity`).",
  "Extract durable human product/design decisions, explicit user preferences, research findings, or non-obvious runtime landmines from the session turns below so the conversation can be archived without losing knowledge.",
  "Rules:",
  "1. Weight `Human turns` highest: capture explicit human steering, rejected UX/architecture patterns, product principles, and verified decisions.",
  "2. Ignore routine execution commands ('start WOS-44', 'continue', 'run tests'), status chatter, and facts already covered by `Existing node IDs`.",
  "3. If the turns contain only routine ticket execution with no new human decision, research insight, or reusable trap, return `{\"items\":[]}`.",
  "4. Write every `title` (<= 64 chars) and `summary` (1 to 3 complete sentences) in the same language as the session turns (unless a preferred response language is specified) for a Day-1 teammate: keep JSON keys, YAML enum values, node IDs, file paths, and code identifiers in English (in backticks) and use zero em dashes.",
  '5. Respond with ONLY valid JSON inside <session_distillation>...</session_distillation> matching: {"items":[{"kind":"decision-hint"|"design-research"|"landmine-trap"|"working-note","title":"...","summary":"...","scopes":["domain:design"],"targetNodeId":"optional-existing-id","candidateNodeType":"note"|"decision"|"principle"|"evidence"|"landmine"|"spec","rationale":"..."}]}',
].join("\n");

export function defaultNodeTypeForCaptureKind(kind: WikiWizCaptureKind): NodeType {
  switch (kind) {
    case "landmine-trap":
      return "landmine";
    case "decision-hint":
      return "decision";
    case "design-research":
      return "evidence";
    case "working-note":
      return "note";
  }
}

function formatDistillationHumanEntry(turn: DshHumanMessageExcerpt): string {
  const body = clipSessionDistillationText(turn.text, SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS);
  return `[seq ${turn.seq} · ${turn.timestampIso}] ${body}`;
}

function formatDistillationConclusionEntry(conclusion: string, oneBasedIndex: number): string {
  const body = clipSessionDistillationText(
    conclusion,
    SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS,
  );
  return `[conclusion ${oneBasedIndex}] ${body}`;
}

export function buildSessionDistillationPrompt(
  input: BuildSessionDistillationPromptInput,
): BuiltLlmPrompt {
  const maxItems = Math.min(5, Math.max(1, Math.trunc(input.maxItems ?? 3)));
  const maxPromptChars = Math.min(
    SESSION_DISTILLATION_BATCH_MAX_CHARS,
    Math.max(2000, Math.trunc(input.maxPromptChars ?? SESSION_DISTILLATION_BATCH_MAX_CHARS)),
  );
  const batchSuffix =
    input.totalChunks !== undefined &&
    input.totalChunks > 1 &&
    input.chunkIndex !== undefined
      ? ` · batch ${input.chunkIndex + 1} of ${input.totalChunks}`
      : "";
  const titleLine =
    input.sessionTitle && input.sessionTitle.trim().length > 0
      ? `Session title: ${input.sessionTitle.trim().slice(0, 140)}${batchSuffix}`
      : `Session ID: ${input.sessionId}${batchSuffix}`;

  const pathsLine =
    input.referencedPaths && input.referencedPaths.length > 0
      ? `Referenced paths: ${input.referencedPaths.slice(0, 20).join(", ").slice(0, 800)}`
      : "";
  const existingLine =
    input.existingNodeIds && input.existingNodeIds.length > 0
      ? `Existing node IDs: ${input.existingNodeIds.slice(0, 40).join(", ").slice(0, 1200)}`
      : "";

  const localeHint = input.locale?.trim();
  const headerLines = [
    `Workspace: ${input.workspaceId} (extract at most ${maxItems} high-signal items; allowed kinds: ${WIKIWIZ_CAPTURE_KINDS.join(", ")})`,
    localeHint ? `Response language: ${localeHint}.` : "",
    titleLine,
    pathsLine,
    existingLine,
  ].filter((line) => line.length > 0);

  const assemblePromptUser = (
    humanLines: readonly string[],
    conclusionLines: readonly string[],
  ): string => {
    const humanSection = humanLines.length > 0 ? humanLines.join("\n\n") : "(none)";
    const assistantSection =
      conclusionLines.length > 0 ? conclusionLines.join("\n\n") : "(none)";
    return [
      ...headerLines,
      "",
      "Human turns:",
      humanSection,
      "",
      "Assistant conclusions:",
      assistantSection,
      "",
      "Return ONLY <session_distillation>{...}</session_distillation>.",
    ].join("\n");
  };

  const fittedHumanLines: string[] = [];
  for (const turn of input.humanTurns) {
    const line = formatDistillationHumanEntry(turn);
    if (line.trim().length === 0) {
      continue;
    }
    const trial = assemblePromptUser([...fittedHumanLines, line], []);
    if (trial.length <= maxPromptChars || fittedHumanLines.length === 0) {
      fittedHumanLines.push(line);
    } else {
      break;
    }
  }

  const fittedConclusionLines: string[] = [];
  for (let idx = 0; idx < input.assistantConclusions.length; idx += 1) {
    const raw = input.assistantConclusions[idx];
    if (typeof raw !== "string" || raw.trim().length === 0) {
      continue;
    }
    const line = formatDistillationConclusionEntry(raw, idx + 1);
    const trial = assemblePromptUser(fittedHumanLines, [...fittedConclusionLines, line]);
    if (
      trial.length <= maxPromptChars ||
      (fittedHumanLines.length === 0 && fittedConclusionLines.length === 0)
    ) {
      fittedConclusionLines.push(line);
    } else {
      break;
    }
  }

  let user = assemblePromptUser(fittedHumanLines, fittedConclusionLines);
  if (user.length > maxPromptChars) {
    const tailInstruction = "\n\nReturn ONLY <session_distillation>{...}</session_distillation>.";
    user = `${user.slice(0, Math.max(256, maxPromptChars - tailInstruction.length)).trimEnd()}${tailInstruction}`;
  }

  return {
    system: SESSION_DISTILLATION_SYSTEM_PROMPT,
    user,
    maxTokens: 768,
    temperature: 0.1,
    purpose: "wikiwiz-session-distillation",
  };
}

/**
 * Splits a session checkpoint's `humanTurns` (up to `4,000` chars each) and `assistantConclusions`
 * (up to `1,600` chars each) into ordered `<= 12,000`-character prompt batches (`D008`, `WOS-51` / `WOS-53`)
 * so multi-paragraph human critiques and long sessions distil completely without `420`-char truncation
 * or silent 20-turn cutoffs.
 */
export function chunkSessionTurnsForDistillation(
  input: ChunkSessionDistillationInput,
): readonly SessionDistillationChunk[] {
  const maxBatchChars = Math.min(
    SESSION_DISTILLATION_BATCH_MAX_CHARS,
    Math.max(2000, Math.trunc(input.maxBatchChars ?? SESSION_DISTILLATION_BATCH_MAX_CHARS)),
  );
  // Reserve 48 chars of slack for the ` · batch i of N` title suffix added once `totalChunks > 1`.
  const packingCapChars = Math.max(1920, maxBatchChars - 48);

  const normalizedHumans: DshHumanMessageExcerpt[] = [];
  for (const turn of input.humanTurns) {
    const text = clipSessionDistillationText(turn.text, SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS);
    if (text.length > 0) {
      normalizedHumans.push({
        seq: turn.seq,
        timestampIso: turn.timestampIso,
        text,
      });
    }
  }

  const normalizedConclusions: string[] = [];
  for (const raw of input.assistantConclusions) {
    if (typeof raw !== "string") {
      continue;
    }
    const text = clipSessionDistillationText(
      raw,
      SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS,
    );
    if (text.length > 0) {
      normalizedConclusions.push(text);
    }
  }

  if (normalizedHumans.length === 0 && normalizedConclusions.length === 0) {
    return [];
  }

  interface RawBatch {
    readonly humanTurns: DshHumanMessageExcerpt[];
    readonly assistantConclusions: string[];
  }

  const measureCandidate = (
    humans: readonly DshHumanMessageExcerpt[],
    conclusions: readonly string[],
  ): number => {
    const humanBlock =
      humans.length > 0 ? humans.map(formatDistillationHumanEntry).join("\n\n") : "(none)";
    const conclusionBlock =
      conclusions.length > 0
        ? conclusions.map((c, idx) => formatDistillationConclusionEntry(c, idx + 1)).join("\n\n")
        : "(none)";
    const pathsLen =
      input.referencedPaths && input.referencedPaths.length > 0
        ? Math.min(820, input.referencedPaths.slice(0, 20).join(", ").length + 20)
        : 0;
    const existingLen =
      input.existingNodeIds && input.existingNodeIds.length > 0
        ? Math.min(1220, input.existingNodeIds.slice(0, 40).join(", ").length + 22)
        : 0;
    return (
      280 +
      pathsLen +
      existingLen +
      humanBlock.length +
      conclusionBlock.length
    );
  };

  const batches: RawBatch[] = [];
  let humanCursor = 0;
  let conclusionCursor = 0;

  while (
    humanCursor < normalizedHumans.length ||
    conclusionCursor < normalizedConclusions.length
  ) {
    const batchHumans: DshHumanMessageExcerpt[] = [];
    const batchConclusions: string[] = [];

    // Interleave human turns and conclusions proportionally so each batch pairs user steering with outcomes.
    let progressed = true;
    while (progressed) {
      progressed = false;

      if (humanCursor < normalizedHumans.length) {
        const nextHuman = normalizedHumans[humanCursor]!;
        const candidateLen = measureCandidate([...batchHumans, nextHuman], batchConclusions);
        if (
          candidateLen <= packingCapChars ||
          (batchHumans.length === 0 && batchConclusions.length === 0)
        ) {
          batchHumans.push(nextHuman);
          humanCursor += 1;
          progressed = true;
        }
      }

      // Attach at most 1 conclusion per human turn added (or drain remaining conclusions once humans finish).
      const shouldTryConclusion =
        conclusionCursor < normalizedConclusions.length &&
        (humanCursor >= normalizedHumans.length ||
          batchConclusions.length < batchHumans.length);

      if (shouldTryConclusion) {
        const nextConclusion = normalizedConclusions[conclusionCursor]!;
        const candidateLen = measureCandidate(batchHumans, [
          ...batchConclusions,
          nextConclusion,
        ]);
        if (
          candidateLen <= packingCapChars ||
          (batchHumans.length === 0 && batchConclusions.length === 0)
        ) {
          batchConclusions.push(nextConclusion);
          conclusionCursor += 1;
          progressed = true;
        }
      }
    }

    batches.push({
      humanTurns: batchHumans,
      assistantConclusions: batchConclusions,
    });
  }

  const totalChunks = batches.length;
  return batches.map((batch, chunkIndex) => {
    const startSeq = batch.humanTurns.length > 0 ? batch.humanTurns[0]!.seq : null;
    const endSeq =
      batch.humanTurns.length > 0
        ? batch.humanTurns[batch.humanTurns.length - 1]!.seq
        : null;
    const prompt = buildSessionDistillationPrompt({
      ...input,
      humanTurns: batch.humanTurns,
      assistantConclusions: batch.assistantConclusions,
      chunkIndex,
      totalChunks,
      maxPromptChars: maxBatchChars,
    });
    return {
      chunkIndex,
      totalChunks,
      humanTurns: batch.humanTurns,
      assistantConclusions: batch.assistantConclusions,
      startSeq,
      endSeq,
      prompt,
    };
  });
}

export function parseSessionDistillationOutput(
  rawOutput: string,
  maxItems = 3,
): ParsedSessionDistillationOutput | null {
  if (!rawOutput || rawOutput.trim().length === 0) {
    return null;
  }
  const unwrapped = extractTagOrFenceBody(rawOutput, "session_distillation");
  const jsonSlice = extractFirstJsonObject(unwrapped);
  if (jsonSlice === null) {
    return null;
  }

  try {
    const parsed = JSON.parse(jsonSlice) as { readonly items?: unknown };
    if (!Array.isArray(parsed.items)) {
      return null;
    }
    const cappedLimit = Math.min(5, Math.max(1, Math.trunc(maxItems)));
    if (parsed.items.length === 0) {
      return { items: [], skippedAsRoutine: true };
    }

    const items: DistilledSessionCaptureItem[] = [];
    for (const rawItem of parsed.items) {
      if (typeof rawItem !== "object" || rawItem === null) {
        continue;
      }
      const rec = rawItem as {
        readonly kind?: unknown;
        readonly title?: unknown;
        readonly summary?: unknown;
        readonly scopes?: unknown;
        readonly targetNodeId?: unknown;
        readonly candidateNodeType?: unknown;
        readonly rationale?: unknown;
      };
      const kind: WikiWizCaptureKind = isWikiWizCaptureKind(rec.kind)
        ? rec.kind
        : "working-note";
      const cleanTitle =
        typeof rec.title === "string"
          ? rec.title.replace(/\s*\u2014\s*/gu, " · ").replace(/\s+/gu, " ").trim().slice(0, 80)
          : "";
      const cleanSummary =
        typeof rec.summary === "string"
          ? rec.summary.replace(/\s*\u2014\s*/gu, ", ").replace(/\s+/gu, " ").trim()
          : "";
      if (cleanTitle.length < 4 || cleanSummary.length < 12) {
        continue;
      }
      const normalizedSummary = /[.!?。！？।॥؟]$/u.test(cleanSummary)
        ? cleanSummary
        : `${cleanSummary}.`;
      const scopes: ScopeSelector[] = [];
      if (Array.isArray(rec.scopes)) {
        for (const candidateScope of rec.scopes) {
          if (typeof candidateScope === "string") {
            const trimmedScope = candidateScope.trim();
            if (isScopeSelector(trimmedScope) && !scopes.includes(trimmedScope)) {
              scopes.push(trimmedScope);
            }
          }
        }
      }
      const candidateNodeType: NodeType =
        typeof rec.candidateNodeType === "string" && isNodeType(rec.candidateNodeType)
          ? rec.candidateNodeType
          : defaultNodeTypeForCaptureKind(kind);
      const targetNodeId =
        typeof rec.targetNodeId === "string" && rec.targetNodeId.trim().length > 0
          ? rec.targetNodeId.trim()
          : undefined;
      const rationale =
        typeof rec.rationale === "string" && rec.rationale.trim().length > 0
          ? rec.rationale.replace(/\s*\u2014\s*/gu, ", ").replace(/\s+/gu, " ").trim()
          : `Distilled from coding session (${kind}).`;

      items.push({
        kind,
        title: cleanTitle,
        summary: normalizedSummary,
        scopes,
        ...(targetNodeId !== undefined ? { targetNodeId } : {}),
        candidateNodeType,
        rationale,
      });
      if (items.length >= cappedLimit) {
        break;
      }
    }

    if (items.length === 0) {
      return null;
    }
    return { items, skippedAsRoutine: false };
  } catch {
    return null;
  }
}

// ============================================================================
// 7. Sprint 4 Plain-English Proposal Summary (`buildProposalPlainSummary` — `D007`, `WOS-44` / `WOS-46` / `WOS-47`)
// ============================================================================

export interface BuildProposalPlainSummaryInput {
  readonly operation: ProposalSubmission["operation"];
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus?: EpistemicStatus;
  readonly targetNodeId?: string;
  readonly targetTitle?: string;
  readonly rationale?: string;
  readonly proposedMarkdown: string;
  readonly currentMarkdown?: string | null;
  /** Optional raw LLM output (`<proposal_summary>...</proposal_summary>`) when synthesized via `ctx.llm`. */
  readonly llmSummaryOverride?: string | null;
  /** Optional preferred response language/locale hint (e.g. `"zh-CN"`, `"en"`). */
  readonly locale?: string;
}

export const PROPOSAL_PLAIN_SUMMARY_SYSTEM_PROMPT = [
  "You write concise 1 to 2 sentence change summaries for WikiWiz document reviews (`D007`).",
  "Rules:",
  "1. State clearly what changed in the document and why in 1 or 2 everyday sentences (<= 240 characters total) matching the language of the document being reviewed (unless a preferred response language is specified).",
  "2. Never emit raw Markdown headings (`##`), YAML fences (`---`), HTML diff tags (`<del>`, `<ins>`), or em dashes.",
  "3. Keep exact code symbols, node IDs, and file paths in English inside backticks when helpful.",
  "4. Return ONLY the 1 to 2 sentence summary inside <proposal_summary>...</proposal_summary> tags.",
].join("\n");

function extractH2HeadingsMap(markdown: string): ReadonlyMap<string, string> {
  const { body } = stripRenderedYamlFrontmatter(markdown);
  const sections = new Map<string, string>();
  const lines = body.split(/\r?\n/u);
  let currentHeading = "Introduction";
  let buffer: string[] = [];
  for (const line of lines) {
    const h2 = /^##\s+(.+)$/u.exec(line.trim());
    if (h2?.[1]) {
      sections.set(currentHeading, buffer.join("\n").trim());
      currentHeading = h2[1].replace(/`/gu, "").trim();
      buffer = [];
    } else {
      buffer.push(line);
    }
  }
  sections.set(currentHeading, buffer.join("\n").trim());
  return sections;
}

function stripUnmatchedTrailingBacktick(text: string): string {
  const count = (text.match(/`/gu) ?? []).length;
  if (count % 2 === 0) {
    return text;
  }
  const lastBacktick = text.lastIndexOf("`");
  return `${text.slice(0, lastBacktick)}${text.slice(lastBacktick + 1)}`.trim();
}

function clipAtWordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const budget = Math.max(12, maxChars - 1);
  const slice = text.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = stripUnmatchedTrailingBacktick(
    (lastSpace >= Math.floor(budget * 0.6) ? slice.slice(0, lastSpace) : slice)
      .replace(/[,;:\s]+$/u, "")
      .trim(),
  );
  return `${cut}…`;
}

function sanitizePlainSentence(raw: string, maxChars = 180): string {
  const cleaned = stripUnmatchedTrailingBacktick(
    raw
      .replace(/<\/?(?:del|ins|proposal_summary|p|span|div)[^>]*>/giu, " ")
      .replace(/^---[\s\S]*?---/gu, " ")
      .replace(/(?:^|\s)#+\s+/gu, " ")
      .replace(/\s*\u2014\s*/gu, ", ")
      .replace(/,\s*,/gu, ",")
      .replace(/\s+/gu, " ")
      .trim(),
  );
  if (cleaned.length === 0) {
    return "";
  }
  if (cleaned.length <= maxChars) {
    return /[.!?。！？।॥؟…]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
  }
  const firstSentenceMatch =
    /^(.+?(?:[.!?।॥؟](?=\s+[\p{Lu}\p{Lo}"`'(0-9]|$)|[。！？]))/u.exec(cleaned);
  if (firstSentenceMatch?.[1] && firstSentenceMatch[1].length <= maxChars) {
    return stripUnmatchedTrailingBacktick(firstSentenceMatch[1].trim());
  }
  return clipAtWordBoundary(cleaned, maxChars);
}

export function parseProposalPlainSummaryLlmOutput(rawOutput: string): string | null {
  if (!rawOutput || rawOutput.trim().length === 0) {
    return null;
  }
  const unwrapped = extractTagOrFenceBody(rawOutput, "proposal_summary");
  if (
    /<\/?(?:del|ins)\b/iu.test(unwrapped) ||
    /(?:^|\n)\s*---\s*(?:\n|$)/u.test(unwrapped) ||
    /(?:^|\n)\s*#{1,6}\s+/u.test(unwrapped)
  ) {
    return null;
  }
  const sentence = sanitizePlainSentence(unwrapped, 260);
  return sentence.length >= 12 ? sentence : null;
}

export function buildProposalPlainSummaryPrompt(
  input: BuildProposalPlainSummaryInput,
): BuiltLlmPrompt {
  const label = input.targetTitle ?? extractLeadTitleFromMarkdown(input.proposedMarkdown);
  const { body: proposedBody } = stripRenderedYamlFrontmatter(input.proposedMarkdown);
  const currentExcerpt = input.currentMarkdown
    ? stripRenderedYamlFrontmatter(input.currentMarkdown).body.slice(0, 700)
    : "(new document)";

  const localeHint = input.locale?.trim();
  const user = [
    `Operation: ${input.operation} (${input.candidateNodeType})`,
    `Document: ${label}`,
    localeHint ? `Response language: ${localeHint}.` : "",
    input.rationale ? `Rationale: ${input.rationale.trim()}` : "",
    "",
    `Current excerpt:\n${currentExcerpt}`,
    "",
    `Proposed excerpt:\n${proposedBody.slice(0, 700)}`,
    "",
    "Return ONLY <proposal_summary>...</proposal_summary>.",
  ]
    .filter((line) => line.length > 0)
    .join("\n");

  return {
    system: PROPOSAL_PLAIN_SUMMARY_SYSTEM_PROMPT,
    user,
    maxTokens: 160,
    temperature: 0.1,
    purpose: "wikiwiz-proposal-summary",
  };
}

/**
 * Deterministic (plus optional validated LLM override) 1-2 sentence plain-English summary
 * explaining what a proposal changes and why (`D007`, `WOS-44` / `WOS-46` / `WOS-47`).
 * Guarantees zero raw `##` headings, `---` YAML fences, `<del>`/`<ins>` tags, or em dashes.
 */
export function buildProposalPlainSummary(input: BuildProposalPlainSummaryInput): string {
  if (input.llmSummaryOverride) {
    const validatedLlm = parseProposalPlainSummaryLlmOutput(input.llmSummaryOverride);
    if (validatedLlm !== null) {
      return validatedLlm;
    }
  }

  const rawLabel =
    input.targetTitle && input.targetTitle.trim().length > 0
      ? input.targetTitle.trim()
      : extractLeadTitleFromMarkdown(input.proposedMarkdown);
  const cleanLabel = rawLabel
    .replace(/<\/?(?:del|ins)[^>]*>/giu, "")
    .replace(/^#+\s+/u, "")
    .replace(/\s*\u2014\s*/gu, " · ")
    .trim();
  const typeLabel = input.candidateNodeType.replace(/-/gu, " ");

  let firstSentence: string;
  switch (input.operation) {
    case "create-node":
      firstSentence = `Adds a new ${typeLabel} document "${cleanLabel}".`;
      break;
    case "supersede-node":
      firstSentence = `Replaces an earlier ruling with "${cleanLabel}" (${typeLabel}).`;
      break;
    case "flag-needs-review":
      firstSentence = `Flags "${cleanLabel}" for human review after upstream changes.`;
      break;
    case "archive-node":
      firstSentence = `Archives "${cleanLabel}" now that its scope phase is complete.`;
      break;
    case "patch-node": {
      const details: string[] = [];
      if (input.currentMarkdown) {
        const beforeFm = parseSimpleFrontmatterScalars(input.currentMarkdown);
        const afterFm = parseSimpleFrontmatterScalars(input.proposedMarkdown);
        if (beforeFm.delivery !== afterFm.delivery && afterFm.delivery) {
          details.push(`delivery set to ${afterFm.delivery}`);
        }
        if (beforeFm.status !== afterFm.status && afterFm.status) {
          details.push(`status set to ${afterFm.status}`);
        }
        const beforeSections = extractH2HeadingsMap(input.currentMarkdown);
        const afterSections = extractH2HeadingsMap(input.proposedMarkdown);
        const changedHeadings: string[] = [];
        for (const [heading, content] of afterSections.entries()) {
          if (beforeSections.get(heading) !== content) {
            changedHeadings.push(heading);
          }
        }
        if (changedHeadings.length === 1 && changedHeadings[0]) {
          details.push(`section "${changedHeadings[0]}"`);
        } else if (changedHeadings.length > 1) {
          details.push(`${changedHeadings.length} sections`);
        }
      }
      firstSentence =
        details.length > 0
          ? `Updates "${cleanLabel}" (${details.slice(0, 2).join("; ")}).`
          : `Updates "${cleanLabel}" (${typeLabel}).`;
      break;
    }
  }

  const cleanRationale = input.rationale ? sanitizePlainSentence(input.rationale, 150) : "";
  if (
    cleanRationale.length > 0 &&
    cleanRationale.toLowerCase() !== firstSentence.toLowerCase()
  ) {
    return `${sanitizePlainSentence(firstSentence, 140)} ${cleanRationale}`;
  }
  return sanitizePlainSentence(firstSentence, 180);
}

// ============================================================================
// 8. Sprint 6 Governed `Home` (`wiki/home.md`) Bootstrap & Two-Horizon Harvester Prompts (`D009`, `WOS-57` / `WOS-58`)
// ============================================================================

export const HOME_BOOTSTRAP_ELIGIBLE_NODE_TYPES = [
  "vision",
  "principle",
  "decision",
  "spec",
  "architecture",
  "strategic-bet",
  "non-goal",
] as const satisfies readonly NodeType[];

/**
 * Technical standard prefixes (`UTF-8`, `SHA-256`, `ISO-8601`, `RFC-5545`, etc.) that share
 * `<UPPER>-<DIGITS>` morphology with issue-tracker IDs (`WOS-57`, `LIN-123`) and must NOT be
 * flagged as Two-Horizon sprint ticket leakage.
 */
const TECHNICAL_STANDARD_PREFIXES: ReadonlySet<string> = new Set([
  "AES",
  "ANSI",
  "ASCII",
  "BASE",
  "BIP",
  "CRC",
  "CVE",
  "CWE",
  "ECMA",
  "EIP",
  "ES",
  "FIPS",
  "HTTP",
  "IEEE",
  "IPV",
  "ISO",
  "PEP",
  "PKCS",
  "RFC",
  "RSA",
  "SHA",
  "SQL",
  "SSL",
  "TLS",
  "UCS",
  "UTF",
]);

/**
 * Determines whether a canonical vault node should be fed into `home.bootstrap` (`D009`, `WOS-58`):
 * includes active `vision`, `principle`, `strategic-bet`, and `non-goal` nodes, `ratified-decision`
 * rulings, and `shipped` `active-truth` `spec`/`architecture` nodes while excluding `id === "home"`
 * and any `superseded`, `archived`, `exploratory`, or `hypothesis` nodes.
 */
export function isEligibleHomeBootstrapNode(node: {
  readonly id: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
}): boolean {
  if (!node.id || node.id === HOME_NODE_ID) {
    return false;
  }
  if (
    node.status === "superseded" ||
    node.status === "archived" ||
    node.status === "exploratory" ||
    node.status === "hypothesis"
  ) {
    return false;
  }
  switch (node.type) {
    case "decision":
      return node.status === "ratified-decision";
    case "spec":
    case "architecture":
      return node.status === "active-truth" && node.delivery === "shipped";
    case "vision":
    case "principle":
    case "strategic-bet":
    case "non-goal":
      return node.status === "active-truth";
    default:
      return false;
  }
}

const CJK_SCRIPT_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/**
 * Counts human-readable prose words in a `wiki/home.md` document body (excluding YAML frontmatter).
 *
 * Space-delimited words in any Unicode script (Latin, Vietnamese, Devanagari/Hindi, Arabic, etc.)
 * count 1:1. CJK script characters (Han, Hiragana, Katakana, Hangul) count as
 * `Math.ceil(cjkCharCount / 2)` word-equivalents so unspaced ~700-char CJK Home docs map cleanly
 * onto the 350-word ~90-second budget without double-counting mixed prose.
 */
export function countHomeMarkdownBodyWords(markdown: string): number {
  const withoutFm = markdown.trim().replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "");
  if (withoutFm.trim().length === 0) {
    return 0;
  }
  const cleaned = withoutFm
    .replace(/```[a-zA-Z0-9_-]*\r?\n?/gu, " ")
    .replace(/~~~/gu, " ")
    .replace(/\[\[([a-zA-Z0-9_./:-]+)\]\]/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/^#{1,6}\s+/gmu, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gmu, "")
    .replace(/[*_`~]/gu, " ");

  const cjkMatches = cleaned.match(CJK_SCRIPT_CHAR_RE);
  const cjkCharCount = cjkMatches ? cjkMatches.length : 0;
  const withoutCjk = cjkCharCount > 0 ? cleaned.replace(CJK_SCRIPT_CHAR_RE, " ") : cleaned;

  let nonCjkWords = 0;
  for (const token of withoutCjk.split(/\s+/u)) {
    if (/[\p{L}\p{N}]/u.test(token)) {
      nonCjkWords += 1;
    }
  }
  return nonCjkWords + Math.ceil(cjkCharCount / 2);
}

/**
 * Returns any required `HOME_STORY_SECTIONS` missing from `markdown`'s `##` headings (`[]` when complete).
 */
export function hasMissingHomeStorySections(markdown: string): readonly HomeStorySectionId[] {
  const withoutFm = markdown.trim().replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "");
  const patterns: Readonly<Record<HomeStorySectionId, RegExp>> = {
    history: /^##\s+History\s*$/imu,
    "principles-and-values": /^##\s+Principles\s+(?:and|&)\s+values\s*$/imu,
    "current-state": /^##\s+Current\s+state\s*$/imu,
    "future-direction": /^##\s+Future\s+direction\s*$/imu,
  };
  const missing: HomeStorySectionId[] = [];
  for (const sectionId of HOME_STORY_SECTIONS) {
    if (!patterns[sectionId].test(withoutFm)) {
      missing.push(sectionId);
    }
  }
  return missing;
}

/**
 * Enforces the **Two-Horizon PM Seam** (`D009`, `arch-federated-context-and-execution-seam`):
 * returns `true` whenever a candidate `wiki/home.md` body leaks sprint backlogs, issue/project
 * ticket IDs (`WOS-57`, `P-WOS-37`, `LIN-123`), `linear://` tracker URIs, `% complete` counters,
 * task checkboxes (`- [ ]` / `- [x]`), `blockedBy`, or `write_scopes`.
 *
 * Note: `wizwork://` architectural references and technical standards (`UTF-8`, `SHA-256`, `ISO-8601`)
 * are explicitly allowed.
 */
export function hasTwoHorizonPmLeakage(markdown: string): boolean {
  const body = markdown
    .trim()
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "")
    .replace(/\[\[[a-zA-Z0-9_./:-]+\]\]/gu, "WIKILINK_NODE");

  if (body.trim().length === 0) {
    return false;
  }

  // 1. Markdown task checklists (`- [ ]`, `- [x]`, `1. [ ]`)
  if (/^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+/mu.test(body)) {
    return true;
  }

  // 2. Percentage completion bars / counters (`75% complete`, `100% done`)
  if (/\b\d{1,3}\s*%\s*(?:complete|completed|done)\b/iu.test(body)) {
    return true;
  }

  // 3. Tracker ticket URIs in prose (`linear://WOS-57`, `jira://ENG-9`)
  if (/\b(?:linear|jira):\/\/[A-Za-z0-9_-]+/iu.test(body)) {
    return true;
  }

  // 4. Explicit sprint-board / wave-dispatch vocabulary
  if (
    /(?:^\s*#{1,6}\s+.*\b(?:sprint\s+backlog|active\s+wip|todo\s+queue|in[- ]progress\s+tickets)\b|\bsprint\s+backlog\b|\bblockedBy\b|\bwrite_scopes\b|\[NEEDS\s+FRONTIER\])/imu.test(
      body,
    )
  ) {
    return true;
  }

  // 5. Issue / project ticket identifiers (`WOS-57`, `P-WOS-37`, `LIN-123`, `ENG-42`)
  for (const match of body.matchAll(/\b(?:P-([A-Z]{2,10})-\d+|([A-Z]{2,10})-\d+)\b/gu)) {
    const prefix = match[1] ?? match[2] ?? "";
    if (prefix.length > 0 && !TECHNICAL_STANDARD_PREFIXES.has(prefix)) {
      return true;
    }
  }

  return false;
}

function stripTicketNoiseFromReceiptText(raw: string): string {
  return raw
    .replace(/^\s*\[(?:Frontier|Economy|Triage)\]\s*/iu, "")
    .replace(/\b(?:linear|jira):\/\/[A-Za-z0-9_-]+/giu, "")
    .replace(/\bP-[A-Z]{2,10}-\d+\b/gu, "")
    .replace(/\b([A-Z]{2,10})-\d+\b/gu, (full, prefix: string) =>
      TECHNICAL_STANDARD_PREFIXES.has(prefix) ? full : "",
    )
    .replace(/\(\s*[,;·\s]*\)/gu, "")
    .replace(/\s*\u2014\s*/gu, ", ")
    .replace(/\s+/gu, " ")
    .trim();
}

export interface HomeBootstrapSourceNode {
  readonly id: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly thesis: string;
}

export interface BuildHomeBootstrapPromptInput {
  readonly workspaceId: string;
  readonly workspaceName?: string;
  readonly owners?: readonly string[];
  readonly scopes?: readonly ScopeSelector[];
  readonly nodes: readonly HomeBootstrapSourceNode[];
  /** Maximum body word count (defaults to `350`, clamped `120..350` per `D009`). */
  readonly maxWords?: number;
  /** Optional preferred response language/locale hint (e.g. `"zh-CN"`, `"en"`). */
  readonly locale?: string;
}

export interface ParseHomeMarkdownOptions {
  readonly validNodeIds?: ReadonlySet<string>;
  readonly defaultOwners?: readonly string[];
  readonly defaultScopes?: readonly ScopeSelector[];
  readonly derivesFromIds?: readonly string[];
  readonly maxWords?: number;
}

export const HOME_BOOTSTRAP_SYSTEM_PROMPT = [
  `You are the WikiWiz Home Story Author (\`D009\` & \`playbook-human-writing-and-new-hire-clarity\`), drafting canonical \`${HOME_RELATIVE_PATH}\` (\`id: ${HOME_NODE_ID}\`).`,
  "Write a calm, clear project narrative in the same language as the project's existing documents (unless a preferred response language is specified) that a smart Day-1 teammate can read in under 90 seconds. Keep YAML frontmatter keys/enum values, node IDs, file paths, commands, and code identifiers in English:",
  `1. Keep the entire Markdown body strictly <= ${HOME_MAX_WORDS_BUDGET} words across a 1 to 2 sentence opening under \`# Home\` and these exact four \`##\` headings in order:`,
  `   - \`## ${HOME_STORY_SECTION_HEADINGS.history}\``,
  `   - \`## ${HOME_STORY_SECTION_HEADINGS["principles-and-values"]}\``,
  `   - \`## ${HOME_STORY_SECTION_HEADINGS["current-state"]}\``,
  `   - \`## ${HOME_STORY_SECTION_HEADINGS["future-direction"]}\``,
  "2. Include YAML frontmatter at the top (`id: home`, `type: playbook`, `status: active-truth`, `delivery: shipped`, `nav_title: \"Home\"`, `topic: \"Strategy & mission\"`, `owners`, `scopes`).",
  "3. Weave natural inline `[[node-id]]` wikilinks using ONLY real canonical `id`s supplied in the prompt (never link to `[[home]]` itself or invent missing IDs).",
  "4. Enforce the **Two-Horizon PM Seam (`D009`)**: describe durable history, principles, settled capabilities (`Current state`), and thesis-level directional bets (`Future direction`) ONLY. NEVER include sprint backlogs, issue/project ticket IDs (such as `WOS-12` or `LIN-45`), `linear://` URIs, `% complete` counters, `- [ ]` task checklists, `Todo` / `In Progress` queues, `blockedBy`, or `write_scopes`.",
  "5. Use zero em dashes (`—`) and zero academic AI buzzwords.",
  "6. Return ONLY the complete Markdown file wrapped in `<home_markdown>...</home_markdown>` tags.",
].join("\n");

export function buildHomeBootstrapPrompt(input: BuildHomeBootstrapPromptInput): BuiltLlmPrompt {
  const maxWords = Math.min(
    HOME_MAX_WORDS_BUDGET,
    Math.max(120, Math.trunc(input.maxWords ?? HOME_MAX_WORDS_BUDGET)),
  );
  const projectLabel = (input.workspaceName ?? input.workspaceId).trim() || "Project";
  const owners =
    input.owners && input.owners.length > 0 ? input.owners.join(", ") : "team";
  const scopes =
    input.scopes && input.scopes.length > 0
      ? input.scopes.join(", ")
      : "domain:context-management";

  const filteredNodes = input.nodes.filter((n) => n.id !== HOME_NODE_ID);
  const nodeLines =
    filteredNodes.length > 0
      ? filteredNodes.slice(0, 32).map((n) => {
          const deliveryTag = n.delivery ? ` | delivery: ${n.delivery}` : "";
          const thesis = n.thesis.replace(/\s*\u2014\s*/gu, ", ").replace(/\s+/gu, " ").trim().slice(0, 240);
          return `- id: ${n.id} | type: ${n.type} | status: ${n.status}${deliveryTag} | title: ${n.navTitle ?? n.title}\n  thesis: ${thesis}`;
        })
      : ["(No canonical documents yet — draft concise starter prose for each of the four sections.)"];

  const localeHint = input.locale?.trim();
  const user = [
    `Project: ${projectLabel} (workspaceId: ${input.workspaceId})`,
    `Default owners: [${owners}]`,
    `Default scopes: [${scopes}]`,
    `Hard body word ceiling: <= ${maxWords} words (capabilities & directional bets only; zero sprint backlogs, ticket IDs, or active WIP).`,
    ...(localeHint ? [`Response language: ${localeHint}.`] : []),
    "",
    `Canonical vault truth (${filteredNodes.length} node(s)):`,
    ...nodeLines,
    "",
    "Return ONLY <home_markdown>...</home_markdown>.",
  ].join("\n");

  return {
    system: HOME_BOOTSTRAP_SYSTEM_PROMPT,
    user,
    maxTokens: 1200,
    temperature: 0.2,
    purpose: "wikiwiz-home-bootstrap",
  };
}

function renderCanonicalHomeFrontmatter(options: {
  readonly owners: readonly string[];
  readonly scopes: readonly ScopeSelector[];
  readonly derivesFromIds: readonly string[];
}): string {
  const cleanOwners =
    options.owners.length > 0
      ? options.owners.map((o) => o.trim()).filter((o) => o.length > 0)
      : ["team"];
  const cleanScopes: ScopeSelector[] =
    options.scopes.length > 0
      ? [...options.scopes]
      : (["domain:context-management"] as ScopeSelector[]);
  const derivesFrom = options.derivesFromIds.filter(
    (id) => id.length > 0 && id !== HOME_NODE_ID,
  );

  const lines = [
    "---",
    `id: ${HOME_NODE_ID}`,
    "type: playbook",
    "status: active-truth",
    "delivery: shipped",
    'nav_title: "Home"',
    'topic: "Strategy & mission"',
    `owners: [${cleanOwners.join(", ")}]`,
    "scopes:",
    ...cleanScopes.map((s) => `  - ${s}`),
    ...(derivesFrom.length > 0
      ? ["links:", "  derives-from:", ...derivesFrom.slice(0, 6).map((id) => `    - ${id}`)]
      : []),
    "---",
  ];
  return lines.join("\n");
}

function normalizeAndValidateHomeMarkdown(
  rawCandidate: string,
  options: ParseHomeMarkdownOptions = {},
): string | null {
  const maxWords = Math.min(
    HOME_MAX_WORDS_BUDGET,
    Math.max(120, Math.trunc(options.maxWords ?? HOME_MAX_WORDS_BUDGET)),
  );
  const trimmed = rawCandidate.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let body = trimmed.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "").trim();
  if (body.length === 0) {
    return null;
  }

  // Normalize canonical headings & strip stray em dashes
  body = body
    .replace(/\s*\u2014\s*/gu, ", ")
    .replace(/,\s*,/gu, ",")
    .replace(/^##\s+history\s*$/imu, `## ${HOME_STORY_SECTION_HEADINGS.history}`)
    .replace(
      /^##\s+principles\s+(?:and|&)\s+values\s*$/imu,
      `## ${HOME_STORY_SECTION_HEADINGS["principles-and-values"]}`,
    )
    .replace(/^##\s+current\s+state\s*$/imu, `## ${HOME_STORY_SECTION_HEADINGS["current-state"]}`)
    .replace(
      /^##\s+future\s+direction\s*$/imu,
      `## ${HOME_STORY_SECTION_HEADINGS["future-direction"]}`,
    );

  // Unwrap single-backtick-wrapped `[[node-id]]` prose links so @wikiwiz/core indexes them cleanly,
  // then rewrite self-referential `[[home]]` or unknown `[[node-id]]` links so `wikiwiz verify` never breaks.
  body = body.replace(/`(\[\[[a-zA-Z0-9_./:-]+\]\])`/gu, "$1");
  body = body.replace(/\[\[([a-zA-Z0-9_./:-]+)\]\]/gu, (full, targetId: string) => {
    if (targetId === HOME_NODE_ID) {
      return "`home`";
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(targetId)) {
      return full;
    }
    if (options.validNodeIds && !options.validNodeIds.has(targetId)) {
      return `\`${targetId}\``;
    }
    return full;
  });

  if (!/^#\s+/u.test(body)) {
    body = `# Home\n\n${body}`;
  } else {
    body = body.replace(/^#\s+[^\r\n]+/u, "# Home");
  }

  if (hasMissingHomeStorySections(body).length > 0) {
    return null;
  }
  if (countHomeMarkdownBodyWords(body) > maxWords) {
    return null;
  }
  if (hasTwoHorizonPmLeakage(body)) {
    return null;
  }

  const parsedFm = parseSimpleFrontmatterScalars(trimmed);
  const fmOwners = parsedFm.owners
    ? parsedFm.owners
        .replace(/^\[|\]$/gu, "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [];
  const derivesCandidates = (options.derivesFromIds ?? []).filter((id) =>
    options.validNodeIds ? options.validNodeIds.has(id) : true,
  );

  const frontmatter = renderCanonicalHomeFrontmatter({
    owners: fmOwners.length > 0 ? fmOwners : (options.defaultOwners ?? ["team"]),
    scopes: options.defaultScopes ?? (["domain:context-management"] as ScopeSelector[]),
    derivesFromIds: derivesCandidates,
  });

  return `${frontmatter}\n\n${body.trim()}\n`;
}

/**
 * Parses and validates LLM output from `buildHomeBootstrapPrompt`, enforcing canonical frontmatter,
 * all 4 `HOME_STORY_SECTIONS` headings, `<= 350` words, valid `[[wikilink]]` targets, and zero
 * Two-Horizon sprint/ticket leakage (returning `null` on any violation so callers fall back cleanly).
 */
export function parseHomeBootstrapLlmOutput(
  rawOutput: string,
  options: ParseHomeMarkdownOptions = {},
): string | null {
  if (!rawOutput || rawOutput.trim().length === 0) {
    return null;
  }
  const unwrapped = extractTagOrFenceBody(rawOutput, "home_markdown");
  return normalizeAndValidateHomeMarkdown(unwrapped, options);
}

/**
 * Deterministic offline 4-section `wiki/home.md` template builder (`synthesisMode: "deterministic-template"` — `WOS-58`),
 * producing a clean `<= 350`-word canonical `Home` document from non-truncated vault theses (or clean
 * starter prose for an empty repository) with zero network or LLM dependency.
 */
export function buildDeterministicHomeMarkdown(input: BuildHomeBootstrapPromptInput): string {
  const projectLabel = (input.workspaceName ?? input.workspaceId).trim() || "this project";
  const eligible = input.nodes.filter((n) => n.id !== HOME_NODE_ID);

  const visions = eligible.filter((n) => n.type === "vision");
  const principles = eligible.filter((n) => n.type === "principle");
  const decisions = eligible.filter((n) => n.type === "decision");
  const shippedSystems = eligible.filter(
    (n) => n.type === "spec" || n.type === "architecture",
  );
  const futureBets = eligible.filter(
    (n) => n.type === "strategic-bet" || n.type === "non-goal",
  );

  const cleanSentence = (text: string, fallback: string): string => {
    const cleaned = stripTicketNoiseFromReceiptText(text);
    if (cleaned.length === 0) {
      return fallback;
    }
    return /[.!?。！？।॥؟]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
  };

  const sentenceWithCitation = (text: string, fallback: string, nodeId: string): string => {
    const base = cleanSentence(text, fallback).replace(/[.!?。！？।॥؟]+$/u, "");
    return `${base} ([[${nodeId}]]).`;
  };

  const leadVision = visions[0];
  const leadParagraph = leadVision
    ? sentenceWithCitation(
        leadVision.thesis,
        `${projectLabel} maintains verified project knowledge in Git Markdown`,
        leadVision.id,
      )
    : `${projectLabel} maintains durable project decisions, specifications, and engineering guardrails in canonical Git Markdown.`;

  const historyParagraph =
    decisions.length > 0
      ? `Core architectural choices are recorded as ratified decisions: ${decisions
          .slice(0, 3)
          .map((d) => `${d.navTitle ?? d.title} ([[${d.id}]])`)
          .join(", ")}.`
      : `Record foundational architectural turning points and ratified decisions here as ${projectLabel} evolves.`;

  const principlesParagraph =
    principles.length > 0
      ? principles
          .slice(0, 2)
          .map((p) => sentenceWithCitation(p.thesis, p.navTitle ?? p.title, p.id))
          .join(" ")
      : `Document the team principles and quality bars that guide ${projectLabel} across design and engineering.`;

  const currentParagraph =
    shippedSystems.length > 0
      ? `Shipped capabilities and live architecture include ${shippedSystems
          .slice(0, 4)
          .map((s) => `${s.navTitle ?? s.title} ([[${s.id}]])`)
          .join(", ")}.`
      : `Summarize settled capabilities and shipped systems here once specifications reach \`delivery: shipped\`.`;

  const futureParagraph =
    futureBets.length > 0
      ? `Long-term directional bets and explicit scope boundaries are captured in ${futureBets
          .slice(0, 3)
          .map((b) => `${b.navTitle ?? b.title} ([[${b.id}]])`)
          .join(", ")}.`
      : `Outline long-term directional bets here while keeping short-term sprint queues in the companion project tracker.`;

  const derivesFromIds = [
    ...(leadVision ? [leadVision.id] : []),
    ...principles.slice(0, 2).map((p) => p.id),
    ...decisions.slice(0, 2).map((d) => d.id),
  ];

  const frontmatter = renderCanonicalHomeFrontmatter({
    owners: input.owners && input.owners.length > 0 ? input.owners : ["team"],
    scopes:
      input.scopes && input.scopes.length > 0
        ? input.scopes
        : (["domain:context-management"] as ScopeSelector[]),
    derivesFromIds,
  });

  const body = [
    "# Home",
    "",
    leadParagraph,
    "",
    `## ${HOME_STORY_SECTION_HEADINGS.history}`,
    "",
    historyParagraph,
    "",
    `## ${HOME_STORY_SECTION_HEADINGS["principles-and-values"]}`,
    "",
    principlesParagraph,
    "",
    `## ${HOME_STORY_SECTION_HEADINGS["current-state"]}`,
    "",
    currentParagraph,
    "",
    `## ${HOME_STORY_SECTION_HEADINGS["future-direction"]}`,
    "",
    futureParagraph,
  ].join("\n");

  return `${frontmatter}\n\n${body}\n`;
}

export interface HarvesterHomeStoryReceiptSummary {
  readonly title: string;
  readonly summary?: string;
  readonly scopes?: readonly ScopeSelector[];
}

export interface HarvesterHomeStoryNodeUpdate {
  readonly id: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly thesis: string;
}

export interface BuildHarvesterHomeStoryUpdatePromptInput {
  readonly workspaceId: string;
  readonly workspaceName?: string;
  readonly currentHomeMarkdown: string;
  readonly completedReceipts?: readonly HarvesterHomeStoryReceiptSummary[];
  readonly updatedNodes?: readonly HarvesterHomeStoryNodeUpdate[];
  readonly validNodeIds?: readonly string[];
  readonly maxWords?: number;
  /** Optional preferred response language/locale hint (e.g. `"zh-CN"`, `"en"`). */
  readonly locale?: string;
}

export interface ParseHarvesterHomeStoryUpdateOptions extends ParseHomeMarkdownOptions {
  readonly currentHomeMarkdown?: string;
}

export interface ParsedHarvesterHomeStoryUpdateOutput {
  readonly shouldUpdate: boolean;
  readonly rationale: string;
  readonly proposedMarkdown?: string;
}

export const HARVESTER_HOME_STORY_UPDATE_SYSTEM_PROMPT = [
  `You are the WikiWiz Story Steward (\`D009\` & \`playbook-session-and-receipt-harvesting\`), maintaining canonical \`${HOME_RELATIVE_PATH}\` (\`id: ${HOME_NODE_ID}\`).`,
  "Decide whether newly completed work or newly ratified/shipped canonical documents require updating the project's high-level narrative (`History`, `Principles and values`, `Current state`, `Future direction`):",
  "1. If the inputs are routine bugfixes, test suites, internal refactors, or details already covered by `Current wiki/home.md`, return `{\"shouldUpdate\":false,\"rationale\":\"No high-level story drift.\"}`.",
  `2. When a major capability shipped, a foundational decision ratified, or a strategic bet completed/shifted, coalesce all relevant updates into ONE clean \`proposedMarkdown\` for \`${HOME_RELATIVE_PATH}\` keeping the body strictly <= ${HOME_MAX_WORDS_BUDGET} words across the exact four \`##\` headings (\`History\`, \`Principles and values\`, \`Current state\`, \`Future direction\`).`,
  "3. Enforce the **Two-Horizon PM Seam (`D009`)**: translate completed work into durable capabilities (`Current state`), lasting turning points (`History`), or thesis-level directional bets (`Future direction`). NEVER emit sprint backlogs, ticket or project IDs (`WOS-*`, `P-WOS-*`, `LIN-*`), `linear://` URIs, `% complete` counters, `- [ ]` task checklists, `Todo` / `In Progress` states, `blockedBy`, or `write_scopes`.",
  "4. Preserve existing YAML frontmatter and valid `[[node-id]]` wikilinks, write clear Day-1 prose in the same language as `Current wiki/home.md` (unless a preferred response language is specified), keep YAML frontmatter keys/enum values, node IDs, file paths, and code identifiers in English, and use zero em dashes (`—`).",
  '5. Respond with ONLY valid JSON inside <home_story_update>...</home_story_update> matching: {"shouldUpdate":true|false,"rationale":"1-2 clear sentences matching the document language.","proposedMarkdown":"---\\nid: home\\n..."}',
].join("\n");

export function buildHarvesterHomeStoryUpdatePrompt(
  input: BuildHarvesterHomeStoryUpdatePromptInput,
): BuiltLlmPrompt {
  const maxWords = Math.min(
    HOME_MAX_WORDS_BUDGET,
    Math.max(120, Math.trunc(input.maxWords ?? HOME_MAX_WORDS_BUDGET)),
  );
  const projectLabel = (input.workspaceName ?? input.workspaceId).trim() || "Project";

  const receiptLines = (input.completedReceipts ?? []).slice(0, 16).map((r, idx) => {
    const cleanTitle = stripTicketNoiseFromReceiptText(r.title) || "Completed capability";
    const cleanSummary = r.summary ? stripTicketNoiseFromReceiptText(r.summary).slice(0, 220) : "";
    const scopeHint = r.scopes && r.scopes.length > 0 ? ` (scopes: ${r.scopes.slice(0, 3).join(", ")})` : "";
    return `[receipt ${idx + 1}] ${cleanTitle}${scopeHint}${cleanSummary ? `\n  outcome: ${cleanSummary}` : ""}`;
  });

  const nodeLines = (input.updatedNodes ?? [])
    .filter((n) => n.id !== HOME_NODE_ID)
    .slice(0, 20)
    .map((n) => {
      const deliveryTag = n.delivery ? ` | delivery: ${n.delivery}` : "";
      const thesis = stripTicketNoiseFromReceiptText(n.thesis).slice(0, 220);
      return `- id: ${n.id} | type: ${n.type} | status: ${n.status}${deliveryTag} | title: ${n.navTitle ?? n.title}\n  thesis: ${thesis}`;
    });

  const validIdsLine =
    input.validNodeIds && input.validNodeIds.length > 0
      ? `Allowed [[wikilink]] node IDs: ${input.validNodeIds.filter((id) => id !== HOME_NODE_ID).slice(0, 48).join(", ")}`
      : "";

  const localeHint = input.locale?.trim();
  const user = [
    `Project: ${projectLabel} (workspaceId: ${input.workspaceId})`,
    `Hard body word ceiling: <= ${maxWords} words across ## History, ## Principles and values, ## Current state, ## Future direction.`,
    "Two-Horizon PM rule: capabilities & directional bets ONLY; never sprint backlogs, ticket IDs, `% complete`, or active WIP.",
    localeHint ? `Response language: ${localeHint}.` : "",
    validIdsLine,
    "",
    `Current ${HOME_RELATIVE_PATH}:`,
    input.currentHomeMarkdown.trim(),
    "",
    "Completed work outcomes:",
    ...(receiptLines.length > 0 ? receiptLines : ["(none)"]),
    "",
    "Canonical node updates:",
    ...(nodeLines.length > 0 ? nodeLines : ["(none)"]),
    "",
    "Return ONLY <home_story_update>{...}</home_story_update>.",
  ]
    .filter((line) => line.length > 0)
    .join("\n");

  return {
    system: HARVESTER_HOME_STORY_UPDATE_SYSTEM_PROMPT,
    user,
    maxTokens: 1400,
    temperature: 0.1,
    purpose: "wikiwiz-harvester-home-story-update",
  };
}

/**
 * Parses and validates LLM output from `buildHarvesterHomeStoryUpdatePrompt`.
 * Rejects (`null`) malformed JSON or any `shouldUpdate: true` candidate that violates the `<= 350`-word
 * 4-section schema, duplicates `currentHomeMarkdown` unchanged, or leaks Two-Horizon sprint/ticket state.
 */
export function parseHarvesterHomeStoryUpdateOutput(
  rawOutput: string,
  options: ParseHarvesterHomeStoryUpdateOptions = {},
): ParsedHarvesterHomeStoryUpdateOutput | null {
  if (!rawOutput || rawOutput.trim().length === 0) {
    return null;
  }
  const unwrapped = extractTagOrFenceBody(rawOutput, "home_story_update");
  const jsonSlice = extractFirstJsonObject(unwrapped);
  if (jsonSlice === null) {
    return null;
  }

  try {
    const parsed = JSON.parse(jsonSlice) as {
      readonly shouldUpdate?: unknown;
      readonly rationale?: unknown;
      readonly reason?: unknown;
      readonly proposedMarkdown?: unknown;
    };
    if (typeof parsed.shouldUpdate !== "boolean") {
      return null;
    }

    const rawRationale =
      typeof parsed.rationale === "string" && parsed.rationale.trim().length > 0
        ? parsed.rationale
        : typeof parsed.reason === "string" && parsed.reason.trim().length > 0
          ? parsed.reason
          : parsed.shouldUpdate
            ? "Updates Home to reflect newly shipped capabilities and ratified decisions."
            : "No high-level Home story drift.";
    const cleanRationale = sanitizePlainSentence(
      stripTicketNoiseFromReceiptText(rawRationale),
      220,
    );

    if (!parsed.shouldUpdate) {
      return {
        shouldUpdate: false,
        rationale: cleanRationale || "No high-level Home story drift.",
      };
    }

    if (typeof parsed.proposedMarkdown !== "string" || parsed.proposedMarkdown.trim().length === 0) {
      return null;
    }

    const normalizedMarkdown = normalizeAndValidateHomeMarkdown(parsed.proposedMarkdown, options);
    if (normalizedMarkdown === null) {
      return null;
    }

    if (options.currentHomeMarkdown) {
      const normalizedCurrent = normalizeAndValidateHomeMarkdown(
        options.currentHomeMarkdown,
        options,
      );
      if (
        normalizedCurrent !== null &&
        normalizedCurrent.trim() === normalizedMarkdown.trim()
      ) {
        return {
          shouldUpdate: false,
          rationale: "Proposed Home story matches current wiki/home.md.",
        };
      }
    }

    return {
      shouldUpdate: true,
      rationale:
        cleanRationale ||
        "Updates Home to reflect newly shipped capabilities and ratified decisions.",
      proposedMarkdown: normalizedMarkdown,
    };
  } catch {
    return null;
  }
}

// ============================================================================
// 9. Sprint 7 (`D010`, `WOS-63`): Materiality Gate & LLM 4-Part Human Review Brief Prompt/Parser
// ============================================================================
// Deterministic proposal-brief & capture-provenance text helpers live canonically in
// `./proposal-brief.ts` (re-exported above) so browser bundles import `@wikiwiz/runtime/proposal-brief`
// without pulling server-side LLM prompt templates.

export interface CaptureMaterialityInput {
  readonly kind: WikiWizCaptureKind;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus?: EpistemicStatus;
  readonly targetNodeId?: string | null;
  readonly flagsContradiction?: boolean;
}

/**
 * `D010` + `D015` Materiality Escalation Gate (`WOS-63` / `WOS-64`, amended Sprint 12).
 *
 * Returns `true` when human sign-off in `Inbox` is warranted:
 * 1. The capture modifies an existing canonical document (`targetNodeId` non-empty),
 * 2. The capture explicitly flags a contradiction (`flagsContradiction === true`),
 * 3. The capture kind is `"landmine-trap"` or `"decision-hint"` (`D015`: captured traps must reach
 *    `Inbox` to become binding `active-truth` guardrails, and decision hints represent human rulings),
 * 4. The candidate promotes directly to `active-truth` or `ratified-decision`, or
 * 5. The candidate node type sits in the Human-Ratified Zone (`vision`, `principle`, `decision`,
 *    `strategic-bet`, `non-goal`, `spec`).
 *
 * Routine net-new `exploratory` observations (`working-note`, `design-research`, and `env-fact`
 * with no `targetNodeId`) return `false` so they save quietly on disk in the Autonomous Agent Zone.
 */
export function shouldEscalateCaptureToHumanInbox(input: CaptureMaterialityInput): boolean {
  const targetId = typeof input.targetNodeId === "string" ? input.targetNodeId.trim() : "";
  if (targetId.length > 0) {
    return true;
  }
  if (input.flagsContradiction === true) {
    return true;
  }
  if (input.kind === "landmine-trap" || input.kind === "decision-hint") {
    return true;
  }
  const status: EpistemicStatus = input.candidateEpistemicStatus ?? "exploratory";
  if (status === "active-truth" || status === "ratified-decision") {
    return true;
  }
  return getGovernanceZone(input.candidateNodeType, status) === "human-ratified";
}

const PROPOSAL_HUMAN_BRIEF_SYSTEM_PROMPT = [
  "You write concise, clear 4-part review briefs for WikiWiz (`D010`) so a busy human owner can judge a proposed knowledge-base change in 10 seconds.",
  "Rules:",
  "1. Write for a smart teammate in clear everyday prose matching the language of the document being reviewed (unless a preferred response language is specified); keep JSON keys, node IDs, file paths, and code identifiers in English. Never echo the document title mechanically ('Adds a new document...'), never truncate mid-sentence, never include raw YAML or `Captured live via wikiwiz_capture`, and use zero em dashes (`—`).",
  "2. Keep each of the 4 fields to 1-2 complete, self-contained sentences.",
  "3. `whyHumanNeeded` must state clearly and respectfully why the AI escalated this decision to the human instead of filing an autonomous scratch note.",
  '4. Respond with ONLY valid JSON inside <proposal_human_brief>...</proposal_human_brief> matching: {"context":"...","proposedChange":"...","whyItMatters":"...","whyHumanNeeded":"..."}',
].join("\n");

export function buildProposalHumanBriefPrompt(
  input: BuildProposalHumanBriefInput & { readonly locale?: string },
): BuiltLlmPrompt {
  const deterministic = buildDeterministicProposalHumanBrief(input);
  const localeHint = input.locale?.trim();
  const cleanProposedBody = stripCaptureProvenanceFooter(input.proposedMarkdown)
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "")
    .trim()
    .slice(0, 1800);
  const cleanCurrentBody = input.currentMarkdown
    ? stripCaptureProvenanceFooter(input.currentMarkdown)
        .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "")
        .trim()
        .slice(0, 1200)
    : "(net-new document)";

  const user = [
    `Operation: ${input.operation} | Type: ${input.candidateNodeType} | Status: ${input.candidateEpistemicStatus}`,
    `Target: ${input.targetTitle ?? input.targetNodeId} (${input.targetNodeId})`,
    `Escalation kind: ${deterministic.escalationKind}`,
    `Producer: ${input.producerId ?? "unknown"}`,
    `Scopes: ${(input.scopes ?? []).join(", ") || "(none)"}`,
    `Producer rationale: ${(input.rationale ?? "").trim() || "(none)"}`,
    ...(localeHint ? [`Response language: ${localeHint}.`] : []),
    "",
    "Current body excerpt:",
    cleanCurrentBody,
    "",
    "Proposed body excerpt:",
    cleanProposedBody,
    "",
    "Return ONLY <proposal_human_brief>{...}</proposal_human_brief>.",
  ].join("\n");

  return {
    system: PROPOSAL_HUMAN_BRIEF_SYSTEM_PROMPT,
    user,
    maxTokens: 420,
    temperature: 0.1,
    purpose: "wikiwiz-proposal-human-brief",
  };
}

export function parseProposalHumanBriefLlmOutput(
  rawOutput: string,
  escalationKind: ProposalEscalationKind = "updates-canonical-doc",
): ProposalHumanBrief | null {
  if (!rawOutput || rawOutput.trim().length === 0) {
    return null;
  }
  const resolvedKind = isProposalEscalationKind(escalationKind)
    ? escalationKind
    : PROPOSAL_ESCALATION_KINDS[0];
  const unwrapped = extractTagOrFenceBody(rawOutput, "proposal_human_brief");
  const jsonSlice = extractFirstJsonObject(unwrapped);
  if (jsonSlice === null) {
    return null;
  }
  try {
    const parsed = JSON.parse(jsonSlice) as {
      readonly context?: unknown;
      readonly proposedChange?: unknown;
      readonly whyItMatters?: unknown;
      readonly whyHumanNeeded?: unknown;
    };
    if (
      typeof parsed.context !== "string" ||
      typeof parsed.proposedChange !== "string" ||
      typeof parsed.whyItMatters !== "string" ||
      typeof parsed.whyHumanNeeded !== "string"
    ) {
      return null;
    }
    const context = cleanUntruncatedPlainProse(parsed.context);
    const proposedChange = cleanUntruncatedPlainProse(
      parsed.proposedChange.replace(REDUNDANT_MECHANICAL_LEAD_RE, ""),
    );
    const whyItMatters = cleanUntruncatedPlainProse(parsed.whyItMatters);
    const whyHumanNeeded = cleanUntruncatedPlainProse(parsed.whyHumanNeeded);
    if (
      context.length < 8 ||
      proposedChange.length < 8 ||
      whyItMatters.length < 8 ||
      whyHumanNeeded.length < 8
    ) {
      return null;
    }
    return {
      context,
      proposedChange,
      whyItMatters,
      whyHumanNeeded,
      escalationKind: resolvedKind,
    };
  } catch {
    return null;
  }
}

// ============================================================================
// 10. Sprint 8 (`D011`, `WOS-72`): Guided Brownfield Onboarding, Capture Coalescing & Two-Horizon Tracker Gate
// ============================================================================

/**
 * Directory basenames excluded unconditionally during `onboarding.preview` and `onboarding.run`
 * (`D011`, `WOS-72` / `WOS-74`).
 */
export const ONBOARDING_EXCLUDED_DIR_NAMES = [
  "node_modules",
  ".git",
  ".wikiwiz",
  "dist",
  "build",
  ".next",
  ".worktrees",
  "coverage",
  "vendor",
] as const;

const ONBOARDING_EXCLUDED_DIR_SET: ReadonlySet<string> = new Set(
  ONBOARDING_EXCLUDED_DIR_NAMES.map((name) => name.toLowerCase()),
);

/**
 * Secret, credential, key-material, and binary path patterns excluded unconditionally from
 * brownfield onboarding previews and LLM synthesis prompts (`D011`, `WOS-72` / `WOS-74`).
 */
export const ONBOARDING_SECRET_FILE_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)\.env(?:\..+)?$/iu,
  /\.(?:pem|key|p12|pfx|jks|keystore|crt|cer|der)$/iu,
  /(?:^|\/)(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\..+)?$/iu,
  /(?:^|\/)\.(?:npmrc|pypirc|netrc|aws|ssh)(?:\/|$)/iu,
  /(?:^|\/)[^/]*(?:secret|credential|passwd|api[-_]?key|private[-_]?key|auth[-_]?token)[^/]*$/iu,
  /\.(?:sqlite|sqlite3|db|wal|shm|wasm|bin|exe|dll|so|dylib|o|a|class|pyc|jar)$/iu,
  /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|avif|mp3|mp4|mov|wav|ogg|webm)$/iu,
  /\.(?:pdf|docx?|xlsx?|pptx?|zip|tar|gz|tgz|bz2|xz|7z|zst|zstd|woff2?|ttf|otf|eot)$/iu,
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum)$/iu,
];

/**
 * Returns `true` when a workspace-relative path points inside an excluded build/VCS directory,
 * traverses `..`, or matches a secret/credential/binary file pattern (`D011`, `WOS-72` / `WOS-74`).
 */
export function isOnboardingSecretOrExcludedPath(relativePath: string): boolean {
  if (typeof relativePath !== "string") {
    return true;
  }
  const normalized = relativePath
    .replace(/\\/gu, "/")
    .replace(/^\.\//u, "")
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")
    .trim();
  if (normalized.length === 0) {
    return true;
  }
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      return true;
    }
    if (ONBOARDING_EXCLUDED_DIR_SET.has(segment.toLowerCase())) {
      return true;
    }
    if (segment === "__pycache__" || segment === ".DS_Store") {
      return true;
    }
  }
  for (const pattern of ONBOARDING_SECRET_FILE_PATTERNS) {
    if (pattern.test(normalized)) {
      return true;
    }
  }
  return false;
}

export const ONBOARDING_MIN_STARTER_COMPANION_NODES = 3 as const;
export const ONBOARDING_MAX_STARTER_COMPANION_NODES = 6 as const;
export const ONBOARDING_MAX_RECENT_COMMITS = 20 as const;
export const ONBOARDING_MAX_SOURCE_EXCERPT_CHARS = 2400 as const;
export const ONBOARDING_MAX_PROMPT_CHARS = 18000 as const;

export const ONBOARDING_ALLOWED_COMPANION_NODE_TYPES = [
  "vision",
  "architecture",
  "playbook",
  "landmine",
] as const satisfies readonly NodeType[];

export type OnboardingCompanionNodeType =
  (typeof ONBOARDING_ALLOWED_COMPANION_NODE_TYPES)[number];

const ONBOARDING_COMPANION_TYPE_SET: ReadonlySet<string> = new Set(
  ONBOARDING_ALLOWED_COMPANION_NODE_TYPES,
);

const ONBOARDING_CHAPTER_BY_TYPE: Readonly<Record<OnboardingCompanionNodeType, string>> = {
  vision: "vision",
  architecture: "architecture",
  playbook: "playbooks",
  landmine: "landmines",
};

const ONBOARDING_DEFAULT_TOPIC_BY_TYPE: Readonly<Record<OnboardingCompanionNodeType, string>> = {
  vision: "Strategy & mission",
  architecture: "System architecture",
  playbook: "Workflows",
  landmine: "Engineering guardrails",
};

export interface OnboardingPromptSourceExcerpt {
  readonly relativePath: string;
  readonly kind: OnboardingSourceKind;
  readonly summary?: string;
  readonly excerpt: string;
}

export interface BuildProjectOnboardingPromptInput {
  readonly workspaceId: string;
  readonly projectName: string;
  readonly owners?: readonly string[];
  readonly defaultScopes?: readonly ScopeSelector[];
  readonly sources: readonly OnboardingPromptSourceExcerpt[];
  readonly recentCommitSubjects?: readonly string[];
  /** Optional preferred response language/locale hint (e.g. `"zh-CN"`, `"en"`). */
  readonly locale?: string;
}

export interface OnboardingStarterNodeDraft {
  readonly nodeId: string;
  readonly title: string;
  readonly navTitle: string;
  readonly topic: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly relativePath: string;
  readonly scopes: readonly ScopeSelector[];
  readonly rationale: string;
  readonly proposedMarkdown: string;
  readonly humanBrief: ProposalHumanBrief;
}

export interface ParsedProjectOnboardingStarterPack {
  /** Draft for canonical `wiki/home.md` (`id: home`, `type: playbook`, `status: active-truth`, `<= 350` words). */
  readonly homeDraft: OnboardingStarterNodeDraft;
  /** `3..6` curated companion drafts (`vision`, `architecture`, `playbook`, `landmine`). */
  readonly companionDrafts: readonly OnboardingStarterNodeDraft[];
  /** Ordered starter bundle `[homeDraft, ...companionDrafts]` ready to stage into `.wikiwiz/staging.sqlite`. */
  readonly allDrafts: readonly OnboardingStarterNodeDraft[];
}

export interface ParseProjectOnboardingOptions {
  readonly projectName?: string;
  readonly defaultOwners?: readonly string[];
  readonly defaultScopes?: readonly ScopeSelector[];
}

export const PROJECT_ONBOARDING_SYSTEM_PROMPT = [
  "You are the WikiWiz Brownfield Onboarding Architect (`D011`, `D009`, `D010`, `playbook-human-writing-and-new-hire-clarity`).",
  "Synthesize a curated, high-signal starter knowledge base from the supplied project files and Git commit history so a human owner can review and certify it in `Inbox`:",
  `1. Produce ONE canonical \`${HOME_RELATIVE_PATH}\` (\`homeMarkdown\`, \`<= ${HOME_MAX_WORDS_BUDGET}\` words across \`# Home\` and exact \`##\` headings \`History\`, \`Principles and values\`, \`Current state\`, \`Future direction\`) PLUS ${ONBOARDING_MIN_STARTER_COMPANION_NODES} to ${ONBOARDING_MAX_STARTER_COMPANION_NODES} companion documents (\`companionNodes\`).`,
  `2. Every companion document \`type\` MUST be one of: ${ONBOARDING_ALLOWED_COMPANION_NODE_TYPES.map((t) => `"${t}"`).join(", ")}. Never convert every legacy file 1-for-1; distill only durable vision, architecture, workflows (\`playbook\`), and non-obvious traps (\`landmine\`).`,
  "3. Enforce the **Two-Horizon PM Seam (`D009`)**: NEVER emit sprint backlogs, issue/project ticket IDs (such as `WOS-12`, `ENG-42`, `LIN-9`), `linear://` or `jira://` URIs, `% complete` counters, `- [ ]` task checklists, `blockedBy`, or `write_scopes` anywhere in `homeMarkdown` or `companionNodes`.",
  "4. Write for a smart Day-1 teammate in clear everyday prose matching the language of the project's existing documentation (unless a preferred response language is specified): keep JSON keys, YAML frontmatter keys/enum values, node IDs, exact code paths, commands, and code identifiers in English (in backticks), keep `navTitle` <= 34 characters, use zero em dashes (`—`), and never include `Captured live via wikiwiz_capture`.",
  "5. In `homeMarkdown` and companion `body` prose, weave `[[id]]` wikilinks ONLY to `id`s defined in `companionNodes`.",
  '6. Respond with ONLY valid JSON inside <project_onboarding>...</project_onboarding> matching: {"homeMarkdown":"---\\nid: home\\n...","companionNodes":[{"id":"vision-project","type":"vision"|"architecture"|"playbook"|"landmine","title":"...","navTitle":"<= 34 chars","topic":"...","scopes":["domain:architecture","path:src/**"],"rationale":"1-2 clear sentences explaining what this starter doc captures and why.","body":"## Overview\\n\\nClear Markdown body without H1 or YAML frontmatter."}]}',
].join("\n");

function slugifyOnboardingId(raw: string, fallbackPrefix: string): string {
  const cleaned = raw
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\.md$/iu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48)
    .replace(/-+$/u, "");
  if (cleaned.length === 0 || cleaned === HOME_NODE_ID) {
    return `${fallbackPrefix}-starter`;
  }
  return cleaned;
}

function clampCleanNavTitle(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\s*\u2014\s*/gu, " · ")
    .replace(/^#+\s+/u, "")
    .replace(/\s+/gu, " ")
    .trim();
  const base = cleaned.length > 0 ? cleaned : fallback;
  if (base.length <= 34) {
    return base;
  }
  const slice = base.slice(0, 34);
  const lastSpace = slice.lastIndexOf(" ");
  return (lastSpace >= 18 ? slice.slice(0, lastSpace) : slice)
    .replace(/[,;:\s·-]+$/u, "")
    .trim();
}

function sanitizeCompanionMarkdownBody(
  rawBody: string,
  selfId: string,
  validIds: ReadonlySet<string>,
): string {
  let body = stripCaptureProvenanceFooter(rawBody)
    .trim()
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "")
    .replace(/^#\s+[^\r\n]+\r?\n*/u, "")
    .replace(/\s*\u2014\s*/gu, ", ")
    .replace(/,\s*,/gu, ",")
    .trim();

  body = body.replace(/`(\[\[[a-zA-Z0-9_./:-]+\]\])`/gu, "$1");
  body = body.replace(/\[\[([a-zA-Z0-9_./:-]+)\]\]/gu, (full, targetId: string) => {
    if (targetId === selfId) {
      return `\`${targetId}\``;
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(targetId)) {
      return full;
    }
    if (!validIds.has(targetId)) {
      return `\`${targetId}\``;
    }
    return full;
  });

  return body;
}

function renderOnboardingCompanionMarkdown(input: {
  readonly nodeId: string;
  readonly type: OnboardingCompanionNodeType;
  readonly title: string;
  readonly navTitle: string;
  readonly topic: string;
  readonly owners: readonly string[];
  readonly scopes: readonly ScopeSelector[];
  readonly derivesFromIds?: readonly string[];
  readonly body: string;
}): string {
  const deliveryLine = input.type === "architecture" ? ["delivery: shipped"] : [];
  const derivesFrom = (input.derivesFromIds ?? []).filter(
    (id) => id.length > 0 && id !== input.nodeId,
  );
  const escapeYamlQuoted = (text: string): string => text.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');

  const fmLines = [
    "---",
    `id: ${input.nodeId}`,
    `type: ${input.type}`,
    "status: active-truth",
    ...deliveryLine,
    `nav_title: "${escapeYamlQuoted(input.navTitle)}"`,
    `topic: "${escapeYamlQuoted(input.topic)}"`,
    `owners: [${input.owners.join(", ")}]`,
    "scopes:",
    ...input.scopes.map((scope) => `  - ${scope}`),
    ...(derivesFrom.length > 0
      ? ["links:", "  derives-from:", ...derivesFrom.slice(0, 4).map((id) => `    - ${id}`)]
      : []),
    "---",
  ];

  return `${fmLines.join("\n")}\n\n# ${input.title}\n\n${input.body.trim()}\n`;
}

export function buildProjectOnboardingPrompt(
  input: BuildProjectOnboardingPromptInput,
): BuiltLlmPrompt {
  const projectLabel = input.projectName.trim() || input.workspaceId.trim() || "Project";
  const owners =
    input.owners && input.owners.length > 0 ? input.owners.join(", ") : "team";
  const defaultScopes =
    input.defaultScopes && input.defaultScopes.length > 0
      ? input.defaultScopes.join(", ")
      : "domain:context-management";

  const safeSources = input.sources.filter(
    (source) => !isOnboardingSecretOrExcludedPath(source.relativePath),
  );
  const safeCommits = (input.recentCommitSubjects ?? [])
    .map((subject) => stripTicketNoiseFromReceiptText(subject))
    .filter((subject) => subject.length > 0)
    .slice(0, ONBOARDING_MAX_RECENT_COMMITS);

  const localeHint = input.locale?.trim();
  const headerLines = [
    `Project: ${projectLabel} (workspaceId: ${input.workspaceId})`,
    `Default owners: [${owners}]`,
    `Default scopes: [${defaultScopes}]`,
    `Target bundle: wiki/home.md (<= ${HOME_MAX_WORDS_BUDGET} words) + ${ONBOARDING_MIN_STARTER_COMPANION_NODES}..${ONBOARDING_MAX_STARTER_COMPANION_NODES} companion docs (${ONBOARDING_ALLOWED_COMPANION_NODE_TYPES.join(", ")}).`,
    "Two-Horizon rule: durable vision, architecture, workflows, and engineering guardrails ONLY; zero sprint backlogs, ticket IDs, or task checklists.",
    ...(localeHint ? [`Response language: ${localeHint}.`] : []),
  ];

  const commitBlock =
    safeCommits.length > 0
      ? ["", `Recent Git commit themes (${safeCommits.length}):`, ...safeCommits.map((c) => `- ${c}`)]
      : ["", "Recent Git commit themes: (none)"];

  const sourceBlocks: string[] = [];
  let runningChars = headerLines.join("\n").length + commitBlock.join("\n").length + 160;
  for (const source of safeSources.slice(0, 16)) {
    const cleanExcerpt = clipSessionDistillationText(
      source.excerpt,
      ONBOARDING_MAX_SOURCE_EXCERPT_CHARS,
    );
    const summaryPart =
      source.summary && source.summary.trim().length > 0
        ? ` — ${source.summary.replace(/\s*\u2014\s*/gu, ", ").trim().slice(0, 180)}`
        : "";
    const block = `### ${source.relativePath} (${source.kind}${summaryPart})\n${cleanExcerpt}`;
    if (runningChars + block.length > ONBOARDING_MAX_PROMPT_CHARS && sourceBlocks.length >= 1) {
      break;
    }
    sourceBlocks.push(block);
    runningChars += block.length + 2;
  }

  const user = [
    ...headerLines,
    ...commitBlock,
    "",
    `Discovered project sources (${sourceBlocks.length}):`,
    ...(sourceBlocks.length > 0 ? sourceBlocks : ["(No documentation files found on disk.)"]),
    "",
    "Return ONLY <project_onboarding>{...}</project_onboarding>.",
  ].join("\n");

  return {
    system: PROJECT_ONBOARDING_SYSTEM_PROMPT,
    user,
    maxTokens: 3200,
    temperature: 0.15,
    purpose: "wikiwiz-project-onboarding",
  };
}

/**
 * Parses and validates LLM output from `buildProjectOnboardingPrompt` (`D011`, `D009`, `D010`).
 *
 * Enforces:
 * - `3..6` companion starter nodes restricted to `vision`, `architecture`, `playbook`, or `landmine`
 * - Schema-valid `wiki/home.md` (`<= 350` words across the 4 required `##` sections)
 * - Strict `D009` Two-Horizon PM check: rejects (`null`) any output containing sprint backlogs,
 *   ticket IDs (`WOS-12`, `LIN-9`, `ENG-42`), `linear://` URIs, `% complete`, or `- [ ]` checklists
 * - Zero em dashes, zero `Captured live via wikiwiz_capture` tags, valid `[[wikilinks]]`, and
 *   complete 4-part `ProposalHumanBrief`s on every draft.
 */
export function parseProjectOnboardingLlmOutput(
  rawOutput: string,
  options: ParseProjectOnboardingOptions = {},
): ParsedProjectOnboardingStarterPack | null {
  if (!rawOutput || rawOutput.trim().length === 0) {
    return null;
  }
  const unwrapped = extractTagOrFenceBody(rawOutput, "project_onboarding");
  const jsonSlice = extractFirstJsonObject(unwrapped);
  if (jsonSlice === null) {
    return null;
  }

  const owners =
    options.defaultOwners && options.defaultOwners.length > 0
      ? options.defaultOwners.map((o) => o.trim()).filter((o) => o.length > 0)
      : ["team"];
  const fallbackScopes: readonly ScopeSelector[] =
    options.defaultScopes && options.defaultScopes.length > 0
      ? options.defaultScopes
      : (["domain:context-management"] as ScopeSelector[]);

  try {
    const parsed = JSON.parse(jsonSlice) as {
      readonly homeMarkdown?: unknown;
      readonly companionNodes?: unknown;
      readonly nodes?: unknown;
    };
    const rawCompanions = Array.isArray(parsed.companionNodes)
      ? parsed.companionNodes
      : Array.isArray(parsed.nodes)
        ? parsed.nodes
        : null;
    if (!rawCompanions || typeof parsed.homeMarkdown !== "string") {
      return null;
    }

    interface PreliminaryCompanion {
      readonly nodeId: string;
      readonly type: OnboardingCompanionNodeType;
      readonly title: string;
      readonly navTitle: string;
      readonly topic: string;
      readonly scopes: readonly ScopeSelector[];
      readonly rationale: string;
      readonly rawBody: string;
    }

    const preliminary: PreliminaryCompanion[] = [];
    const seenIds = new Set<string>([HOME_NODE_ID]);

    for (const entry of rawCompanions) {
      if (typeof entry !== "object" || entry === null) {
        continue;
      }
      const rec = entry as {
        readonly id?: unknown;
        readonly nodeId?: unknown;
        readonly type?: unknown;
        readonly title?: unknown;
        readonly navTitle?: unknown;
        readonly nav_title?: unknown;
        readonly topic?: unknown;
        readonly scopes?: unknown;
        readonly rationale?: unknown;
        readonly body?: unknown;
        readonly markdown?: unknown;
        readonly proposedMarkdown?: unknown;
      };
      if (typeof rec.type !== "string" || !ONBOARDING_COMPANION_TYPE_SET.has(rec.type)) {
        continue;
      }
      const companionType = rec.type as OnboardingCompanionNodeType;
      const rawTitle =
        typeof rec.title === "string"
          ? rec.title.replace(/\s*\u2014\s*/gu, " · ").replace(/^#+\s+/u, "").trim()
          : "";
      const rawBodyCandidate =
        typeof rec.body === "string"
          ? rec.body
          : typeof rec.markdown === "string"
            ? rec.markdown
            : typeof rec.proposedMarkdown === "string"
              ? rec.proposedMarkdown
              : "";
      if (rawTitle.length < 4 || rawBodyCandidate.trim().length < 16) {
        continue;
      }
      // Hard Two-Horizon check across title, rationale, and body (`D009` / `D011`):
      if (
        hasTwoHorizonPmLeakage(rawTitle) ||
        hasTwoHorizonPmLeakage(rawBodyCandidate) ||
        (typeof rec.rationale === "string" && hasTwoHorizonPmLeakage(rec.rationale))
      ) {
        return null;
      }

      const rawIdSource =
        typeof rec.id === "string" && rec.id.trim().length > 0
          ? rec.id
          : typeof rec.nodeId === "string" && rec.nodeId.trim().length > 0
            ? rec.nodeId
            : `${companionType}-${rawTitle}`;
      let nodeId = slugifyOnboardingId(rawIdSource, companionType);
      if (seenIds.has(nodeId)) {
        nodeId = `${nodeId}-${preliminary.length + 1}`;
      }
      if (seenIds.has(nodeId)) {
        continue;
      }
      seenIds.add(nodeId);

      const scopes: ScopeSelector[] = [];
      if (Array.isArray(rec.scopes)) {
        for (const s of rec.scopes) {
          if (typeof s === "string") {
            const trimmed = s.trim();
            if (isScopeSelector(trimmed) && !scopes.includes(trimmed)) {
              scopes.push(trimmed);
            }
          }
        }
      }
      const effectiveScopes = scopes.length > 0 ? scopes : fallbackScopes;

      const rawNav =
        typeof rec.navTitle === "string"
          ? rec.navTitle
          : typeof rec.nav_title === "string"
            ? rec.nav_title
            : rawTitle;
      const navTitle = clampCleanNavTitle(rawNav, rawTitle);
      const rawTopic =
        typeof rec.topic === "string" && rec.topic.trim().length > 0
          ? rec.topic.replace(/\s*\u2014\s*/gu, " & ").trim().slice(0, 48)
          : ONBOARDING_DEFAULT_TOPIC_BY_TYPE[companionType];
      const rationale =
        typeof rec.rationale === "string" && rec.rationale.trim().length > 0
          ? sanitizePlainSentence(rec.rationale, 240)
          : `Establishes the starter ${companionType} reference "${rawTitle}" from existing project documentation.`;

      preliminary.push({
        nodeId,
        type: companionType,
        title: rawTitle,
        navTitle,
        topic: rawTopic || ONBOARDING_DEFAULT_TOPIC_BY_TYPE[companionType],
        scopes: effectiveScopes,
        rationale,
        rawBody: rawBodyCandidate,
      });

      if (preliminary.length >= ONBOARDING_MAX_STARTER_COMPANION_NODES) {
        break;
      }
    }

    if (preliminary.length < ONBOARDING_MIN_STARTER_COMPANION_NODES) {
      return null;
    }

    const companionIdSet = new Set<string>(preliminary.map((item) => item.nodeId));
    const validLinkTargets = new Set<string>([HOME_NODE_ID, ...companionIdSet]);
    const visionLeadId = preliminary.find((item) => item.type === "vision")?.nodeId;

    const companionDrafts: OnboardingStarterNodeDraft[] = [];
    for (const item of preliminary) {
      const cleanBody = sanitizeCompanionMarkdownBody(
        item.rawBody,
        item.nodeId,
        validLinkTargets,
      );
      if (cleanBody.length < 12 || hasTwoHorizonPmLeakage(cleanBody)) {
        return null;
      }
      const chapter = ONBOARDING_CHAPTER_BY_TYPE[item.type];
      const relativePath = `wiki/${chapter}/${item.nodeId}.md`;
      const derivesFromIds =
        visionLeadId && visionLeadId !== item.nodeId ? [visionLeadId] : [];
      const proposedMarkdown = renderOnboardingCompanionMarkdown({
        nodeId: item.nodeId,
        type: item.type,
        title: item.title,
        navTitle: item.navTitle,
        topic: item.topic,
        owners,
        scopes: item.scopes,
        derivesFromIds,
        body: cleanBody,
      });
      const delivery: DeliveryState | undefined =
        item.type === "architecture" ? "shipped" : undefined;
      const humanBrief = buildDeterministicProposalHumanBrief({
        operation: "create-node",
        candidateNodeType: item.type,
        candidateEpistemicStatus: "active-truth",
        targetNodeId: item.nodeId,
        targetTitle: item.title,
        targetNodeExists: false,
        producerId: "wikiwiz-onboarding",
        rationale: item.rationale,
        proposedMarkdown,
        scopes: item.scopes,
      });

      companionDrafts.push({
        nodeId: item.nodeId,
        title: item.title,
        navTitle: item.navTitle,
        topic: item.topic,
        type: item.type,
        status: "active-truth",
        ...(delivery !== undefined ? { delivery } : {}),
        relativePath,
        scopes: item.scopes,
        rationale: item.rationale,
        proposedMarkdown,
        humanBrief,
      });
    }

    const validatedHomeMarkdown = normalizeAndValidateHomeMarkdown(parsed.homeMarkdown, {
      validNodeIds: companionIdSet,
      defaultOwners: owners,
      defaultScopes: fallbackScopes,
      derivesFromIds: companionDrafts.slice(0, 4).map((d) => d.nodeId),
    });
    if (validatedHomeMarkdown === null) {
      return null;
    }

    const projectLabel = (options.projectName ?? "").trim() || "this project";
    const homeRationale = `Drafts the canonical Home story for ${projectLabel} across History, Principles and values, Current state, and Future direction.`;
    const homeBrief = buildDeterministicProposalHumanBrief({
      operation: "create-node",
      candidateNodeType: "playbook",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: HOME_NODE_ID,
      targetTitle: "Home",
      targetNodeExists: false,
      producerId: "wikiwiz-onboarding",
      rationale: homeRationale,
      proposedMarkdown: validatedHomeMarkdown,
      scopes: fallbackScopes,
    });

    const homeDraft: OnboardingStarterNodeDraft = {
      nodeId: HOME_NODE_ID,
      title: "Home",
      navTitle: "Home",
      topic: "Strategy & mission",
      type: "playbook",
      status: "active-truth",
      delivery: "shipped",
      relativePath: HOME_RELATIVE_PATH,
      scopes: fallbackScopes,
      rationale: homeRationale,
      proposedMarkdown: validatedHomeMarkdown,
      humanBrief: homeBrief,
    };

    return {
      homeDraft,
      companionDrafts,
      allDrafts: [homeDraft, ...companionDrafts],
    };
  } catch {
    return null;
  }
}

/**
 * Deterministic offline starter-pack builder (`D011`, `WOS-72` / `WOS-74`).
 *
 * Synthesizes `wiki/home.md` plus `4` grounded plain-English starter documents (`vision`,
 * `architecture`, `playbook`, `landmine`) from discovered repository sources with `0` LLM calls,
 * `0` sprint backlogs, `0` secret paths, and uncut 4-part `ProposalHumanBrief`s.
 */
export function buildDeterministicOnboardingStarterPack(
  input: BuildProjectOnboardingPromptInput,
): ParsedProjectOnboardingStarterPack {
  const projectLabel =
    stripTicketNoiseFromReceiptText(input.projectName.trim() || input.workspaceId.trim()) ||
    "Project";
  const projectSlug = slugifyOnboardingId(projectLabel, "project").slice(0, 24);
  const owners =
    input.owners && input.owners.length > 0
      ? input.owners.map((o) => o.trim()).filter((o) => o.length > 0)
      : ["team"];
  const fallbackScopes: readonly ScopeSelector[] =
    input.defaultScopes && input.defaultScopes.length > 0
      ? input.defaultScopes
      : (["domain:context-management"] as ScopeSelector[]);

  const safeSources = input.sources.filter(
    (source) => !isOnboardingSecretOrExcludedPath(source.relativePath),
  );
  const readmeSource = safeSources.find((s) => s.kind === "readme");
  const agentGuideSource = safeSources.find((s) => s.kind === "agent-guide");
  const manifestSources = safeSources.filter((s) => s.kind === "manifest");
  const docSources = safeSources.filter((s) => s.kind === "doc" || s.kind === "adr");
  const cleanCommits = (input.recentCommitSubjects ?? [])
    .map((subject) => stripTicketNoiseFromReceiptText(subject))
    .filter((subject) => subject.length > 0)
    .slice(0, 5);

  const cleanSourceSummary = (
    src: OnboardingPromptSourceExcerpt | undefined,
    fallback: string,
  ): string => {
    if (!src) {
      return fallback;
    }
    const candidate = stripTicketNoiseFromReceiptText(src.summary ?? src.excerpt);
    const plain = sanitizePlainSentence(candidate, 220);
    return plain.length >= 12 && !hasTwoHorizonPmLeakage(plain) ? plain : fallback;
  };

  const visionId = `vision-${projectSlug}`;
  const archId = `arch-${projectSlug}-overview`;
  const playbookId = `playbook-${projectSlug}-workflows`;
  const landmineId = `landmine-${projectSlug}-guardrails`;

  const visionThesis = cleanSourceSummary(
    readmeSource,
    `${projectLabel} delivers reliable software guided by clear documentation and verified engineering rules.`,
  );

  const manifestList =
    manifestSources.length > 0
      ? manifestSources.map((m) => `\`${m.relativePath}\``).slice(0, 4).join(", ")
      : "repository manifests";
  const docList =
    docSources.length > 0
      ? docSources.map((d) => `\`${d.relativePath}\``).slice(0, 4).join(", ")
      : "project documentation";

  const archSummary =
    docSources.length > 0
      ? cleanSourceSummary(
          docSources[0],
          `${projectLabel} organizes its codebase and modules around ${manifestList}.`,
        )
      : `${projectLabel} organizes its codebase and runtime boundaries around ${manifestList}.`;

  const workflowSummary = cleanSourceSummary(
    agentGuideSource,
    `Contributors verify builds and tests locally before landing changes in ${projectLabel}.`,
  );

  const commitSummarySentence =
    cleanCommits.length > 0
      ? `Recent repository history highlights work across ${cleanCommits.slice(0, 3).join("; ")}.`
      : `Keep durable architectural turning points documented as ${projectLabel} evolves.`;

  const companionSpecs: readonly {
    readonly nodeId: string;
    readonly type: OnboardingCompanionNodeType;
    readonly title: string;
    readonly navTitle: string;
    readonly topic: string;
    readonly scopes: readonly ScopeSelector[];
    readonly rationale: string;
    readonly body: string;
    readonly thesis: string;
  }[] = [
    {
      nodeId: visionId,
      type: "vision",
      title: `Vision: ${projectLabel} Purpose and Goals`,
      navTitle: clampCleanNavTitle(`${projectLabel} vision`, "Project vision"),
      topic: "Strategy & mission",
      scopes: fallbackScopes,
      rationale: `Captures ${projectLabel}'s core purpose and audience from ${readmeSource ? `\`${readmeSource.relativePath}\`` : "existing repository files"} so new teammates and coding sessions share one north star.`,
      thesis: visionThesis,
      body: [
        "## Purpose",
        "",
        visionThesis,
        "",
        "## Core Priorities",
        "",
        `- Keep ${projectLabel}'s user-facing behavior and architecture documented in clear, everyday prose.`,
        `- Ground future decisions and specifications in verified repository truth (${commitSummarySentence.replace(/\.$/u, "")}).`,
      ].join("\n"),
    },
    {
      nodeId: archId,
      type: "architecture",
      title: `Architecture: ${projectLabel} Codebase Overview`,
      navTitle: clampCleanNavTitle(`${projectLabel} architecture`, "Codebase architecture"),
      topic: "System architecture",
      scopes: ["domain:architecture", ...fallbackScopes].filter(
        (v, idx, arr) => arr.indexOf(v) === idx,
      ) as ScopeSelector[],
      rationale: `Summarizes ${projectLabel}'s repository layout across ${manifestList} and ${docList} ([[${visionId}]]).`,
      thesis: archSummary,
      body: [
        "## Repository Structure",
        "",
        `${archSummary} Key configuration and module boundaries are declared in ${manifestList}, alongside reference notes in ${docList} ([[${visionId}]]).`,
        "",
        "## Module Boundaries",
        "",
        "- Keep shared contracts explicit before changing downstream modules.",
        "- Prefer small, well-tested modules with clear ownership and minimal cross-package coupling.",
      ].join("\n"),
    },
    {
      nodeId: playbookId,
      type: "playbook",
      title: `Playbook: Developing and Verifying ${projectLabel}`,
      navTitle: clampCleanNavTitle(`${projectLabel} workflows`, "Development playbook"),
      topic: "Workflows",
      scopes: fallbackScopes,
      rationale: `Records day-to-day verification and contribution habits from ${agentGuideSource ? `\`${agentGuideSource.relativePath}\`` : "project conventions"} so changes land safely.`,
      thesis: workflowSummary,
      body: [
        "## Day-1 Workflow",
        "",
        `${workflowSummary} Read [[${visionId}]] and [[${archId}]] first when touching unfamiliar modules.`,
        "",
        "## Verification Checklist",
        "",
        "- Check active WikiWiz guardrails with `wikiwiz_check` before modifying governed paths.",
        "- Run the repository's build and automated test suite locally before committing.",
      ].join("\n"),
    },
    {
      nodeId: landmineId,
      type: "landmine",
      title: `Landmine: Protect Secrets and Verify Contracts in ${projectLabel}`,
      navTitle: clampCleanNavTitle(`${projectLabel} guardrails`, "Core project guardrails"),
      topic: "Engineering guardrails",
      scopes: fallbackScopes,
      rationale: `Seeds a starter guardrail reminding contributors and AI agents never to commit secrets or bypass verification in ${projectLabel}.`,
      thesis: `Never commit environment credentials or bypass automated verification gates in ${projectLabel}.`,
      body: [
        "## The Trap",
        "",
        `Committing local \`.env\` credentials, build artifacts, or unverified contract edits breaks reproducibility and leaks secrets across ${projectLabel} ([[${archId}]]).`,
        "",
        "## Required Guardrail",
        "",
        "- Keep `.env*` files, private keys, and disposable build outputs untracked in Git.",
        `- Follow [[${playbookId}]] to run full typechecks and tests before landing changes.`,
      ].join("\n"),
    },
  ];

  const companionDrafts: OnboardingStarterNodeDraft[] = companionSpecs.map((spec) => {
    const chapter = ONBOARDING_CHAPTER_BY_TYPE[spec.type];
    const relativePath = `wiki/${chapter}/${spec.nodeId}.md`;
    const derivesFromIds = spec.nodeId === visionId ? [] : [visionId];
    const proposedMarkdown = renderOnboardingCompanionMarkdown({
      nodeId: spec.nodeId,
      type: spec.type,
      title: spec.title,
      navTitle: spec.navTitle,
      topic: spec.topic,
      owners,
      scopes: spec.scopes,
      derivesFromIds,
      body: spec.body,
    });
    const delivery: DeliveryState | undefined =
      spec.type === "architecture" ? "shipped" : undefined;
    const humanBrief = buildDeterministicProposalHumanBrief({
      operation: "create-node",
      candidateNodeType: spec.type,
      candidateEpistemicStatus: "active-truth",
      targetNodeId: spec.nodeId,
      targetTitle: spec.title,
      targetNodeExists: false,
      producerId: "wikiwiz-onboarding",
      rationale: spec.rationale,
      proposedMarkdown,
      scopes: spec.scopes,
    });

    return {
      nodeId: spec.nodeId,
      title: spec.title,
      navTitle: spec.navTitle,
      topic: spec.topic,
      type: spec.type,
      status: "active-truth",
      ...(delivery !== undefined ? { delivery } : {}),
      relativePath,
      scopes: spec.scopes,
      rationale: spec.rationale,
      proposedMarkdown,
      humanBrief,
    };
  });

  const homeNodes: HomeBootstrapSourceNode[] = companionSpecs.map((spec) => ({
    id: spec.nodeId,
    title: spec.title,
    navTitle: spec.navTitle,
    type: spec.type,
    status: "active-truth",
    ...(spec.type === "architecture" ? { delivery: "shipped" as const } : {}),
    thesis: spec.thesis,
  }));

  const homeMarkdown = buildDeterministicHomeMarkdown({
    workspaceId: input.workspaceId,
    workspaceName: projectLabel,
    owners,
    scopes: fallbackScopes,
    nodes: homeNodes,
  });

  const homeRationale = `Drafts the canonical Home story for ${projectLabel} across History, Principles and values, Current state, and Future direction.`;
  const homeBrief = buildDeterministicProposalHumanBrief({
    operation: "create-node",
    candidateNodeType: "playbook",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: HOME_NODE_ID,
    targetTitle: "Home",
    targetNodeExists: false,
    producerId: "wikiwiz-onboarding",
    rationale: homeRationale,
    proposedMarkdown: homeMarkdown,
    scopes: fallbackScopes,
  });

  const homeDraft: OnboardingStarterNodeDraft = {
    nodeId: HOME_NODE_ID,
    title: "Home",
    navTitle: "Home",
    topic: "Strategy & mission",
    type: "playbook",
    status: "active-truth",
    delivery: "shipped",
    relativePath: HOME_RELATIVE_PATH,
    scopes: fallbackScopes,
    rationale: homeRationale,
    proposedMarkdown: homeMarkdown,
    humanBrief: homeBrief,
  };

  return {
    homeDraft,
    companionDrafts,
    allDrafts: [homeDraft, ...companionDrafts],
  };
}

// ============================================================================
// 10b. Pure Autonomous-Capture Similarity & Coalescing Helpers (`D011`, `WOS-72` / `WOS-75`)
// ============================================================================

export const DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD = 0.52 as const;

const CAPTURE_SIMILARITY_STOPWORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "before",
  "after",
  "by",
  "can",
  "do",
  "does",
  "for",
  "from",
  "has",
  "have",
  "how",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "may",
  "must",
  "never",
  "no",
  "not",
  "note",
  "notes",
  "of",
  "on",
  "only",
  "or",
  "out",
  "over",
  "should",
  "so",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "this",
  "to",
  "under",
  "up",
  "use",
  "uses",
  "used",
  "using",
  "via",
  "was",
  "we",
  "when",
  "where",
  "which",
  "while",
  "why",
  "with",
  "without",
  "working",
  "exploratory",
  "landmine",
  "evidence",
  "wikiwiz",
  "dsh",
]);

function stemCaptureToken(raw: string): string {
  let token = raw.toLowerCase();
  if (token.length <= 3) {
    return token;
  }
  if (token.endsWith("ies") && token.length > 4) {
    token = `${token.slice(0, -3)}y`;
  } else if (token.endsWith("ing") && token.length > 5) {
    token = token.slice(0, -3);
  } else if (token.endsWith("ed") && token.length > 4) {
    token = token.slice(0, -2);
  } else if (token.endsWith("es") && token.length > 4) {
    token = token.slice(0, -2);
  } else if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) {
    token = token.slice(0, -1);
  }
  if (token.endsWith("abl") && token.length > 5) {
    token = token.slice(0, -3);
  }
  return token;
}

function tokenizeForCaptureSimilarity(text: string): ReadonlySet<string> {
  const cleaned = stripCaptureProvenanceFooter(text)
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, " ")
    .normalize("NFKD")
    .toLowerCase()
    // Keep camelCase/identifier boundaries intact AND emit joined compound identifiers (`projectfilter`)
    .replace(/[^a-z0-9_-]+/gu, " ");

  const tokens = new Set<string>();
  for (const rawWord of cleaned.split(/\s+/u)) {
    const trimmed = rawWord.replace(/^[-_]+|[-_]+$/gu, "");
    if (trimmed.length < 2) {
      continue;
    }
    const parts = trimmed.split(/[-_]+/u).filter((p) => p.length >= 2);
    if (parts.length > 1) {
      const joined = parts.join("");
      if (!CAPTURE_SIMILARITY_STOPWORDS.has(joined)) {
        tokens.add(stemCaptureToken(joined));
      }
    }
    for (const part of parts) {
      if (CAPTURE_SIMILARITY_STOPWORDS.has(part)) {
        continue;
      }
      const stemmed = stemCaptureToken(part);
      if (stemmed.length >= 2 && !CAPTURE_SIMILARITY_STOPWORDS.has(stemmed)) {
        tokens.add(stemmed);
      }
    }
  }
  return tokens;
}

function setIntersectionCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) {
      shared += 1;
    }
  }
  return shared;
}

function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  const shared = setIntersectionCount(a, b);
  const union = a.size + b.size - shared;
  return union > 0 ? shared / union : 0;
}

export interface ExploratoryCaptureSimilarityInput {
  readonly titleA: string;
  readonly summaryA?: string;
  readonly titleB: string;
  readonly summaryB?: string;
}

/**
 * Computes a deterministic lexical similarity score in `[0, 1]` between two autonomous capture
 * candidates (`D011`, `WOS-72` / `WOS-75`).
 *
 * Weights normalized title token overlap (`0.65`) alongside combined title+summary token overlap
 * (`0.35`) so near-duplicate observations across retries or turns coalesce reliably while distinct
 * topics sharing generic words stay well below `DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD`.
 */
export function computeExploratoryCaptureSimilarity(
  input: ExploratoryCaptureSimilarityInput,
): number {
  const normSlugA = slugifyOnboardingId(input.titleA, "");
  const normSlugB = slugifyOnboardingId(input.titleB, "");
  if (normSlugA.length >= 4 && normSlugA === normSlugB) {
    return 1;
  }

  const titleTokensA = tokenizeForCaptureSimilarity(input.titleA);
  const titleTokensB = tokenizeForCaptureSimilarity(input.titleB);
  const fullTokensA = tokenizeForCaptureSimilarity(
    `${input.titleA}\n${input.summaryA ?? ""}`,
  );
  const fullTokensB = tokenizeForCaptureSimilarity(
    `${input.titleB}\n${input.summaryB ?? ""}`,
  );

  if (fullTokensA.size === 0 || fullTokensB.size === 0) {
    return 0;
  }

  const titleShared = setIntersectionCount(titleTokensA, titleTokensB);
  const titleMinSize = Math.min(titleTokensA.size, titleTokensB.size);
  const titleJaccard = jaccardSimilarity(titleTokensA, titleTokensB);
  const titleContainment =
    titleMinSize >= 3 && titleShared >= 3 ? (titleShared / titleMinSize) * 0.85 : 0;
  const titleScore = Math.max(titleJaccard, titleContainment);

  const fullJaccard = jaccardSimilarity(fullTokensA, fullTokensB);
  if (titleTokensA.size === 0 || titleTokensB.size === 0) {
    return Math.min(1, Number(fullJaccard.toFixed(4)));
  }

  const blended = 0.65 * titleScore + 0.35 * fullJaccard;
  return Math.min(1, Math.max(0, Number(blended.toFixed(4))));
}

export interface ExploratoryCaptureCandidateNode {
  readonly id: string;
  readonly title: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly relativePath: string;
  readonly body?: string;
  readonly summary?: string;
  readonly scopes?: readonly ScopeSelector[];
  readonly rawMarkdown?: string;
}

export interface FindCoalescableExploratoryNodeInput {
  readonly title: string;
  readonly summary: string;
  readonly candidateNodeType: NodeType;
  readonly existingNodes: readonly ExploratoryCaptureCandidateNode[];
  /** Optional chapter folder filter (e.g. `"notes"`, `"landmines"`). */
  readonly targetChapter?: string;
  /** Similarity threshold in `(0, 1]` (defaults to `0.52`). */
  readonly threshold?: number;
}

export interface CoalescableExploratoryMatch {
  readonly node: ExploratoryCaptureCandidateNode;
  readonly similarity: number;
}

/**
 * Finds the best existing `status: "exploratory"` Autonomous Agent Zone node of matching type
 * (and optional chapter) whose similarity meets `threshold` (`D003`, `D011`, `WOS-72` / `WOS-75`).
 *
 * Hard governance guard: NEVER matches `active-truth`, `ratified-decision`, `hypothesis`,
 * `superseded`, `archived`, or Human-Ratified Zone node types.
 */
export function findCoalescableExploratoryNode(
  input: FindCoalescableExploratoryNodeInput,
): CoalescableExploratoryMatch | null {
  if (getGovernanceZone(input.candidateNodeType, "exploratory") !== "autonomous-agent") {
    return null;
  }
  const threshold =
    typeof input.threshold === "number" && Number.isFinite(input.threshold)
      ? Math.min(1, Math.max(0.1, input.threshold))
      : DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD;
  const cleanChapter = input.targetChapter?.trim().replace(/^\/+|\/+$/gu, "") ?? "";

  let best: CoalescableExploratoryMatch | null = null;

  for (const node of input.existingNodes) {
    if (node.status !== "exploratory") {
      continue;
    }
    if (node.type !== input.candidateNodeType) {
      continue;
    }
    if (getGovernanceZone(node.type, node.status) !== "autonomous-agent") {
      continue;
    }
    if (cleanChapter.length > 0) {
      const normalizedRel = node.relativePath.replace(/\\/gu, "/");
      if (!normalizedRel.includes(`/${cleanChapter}/`) && !normalizedRel.startsWith(`${cleanChapter}/`)) {
        continue;
      }
    }

    const candidateSummary =
      node.summary ??
      node.body ??
      (node.rawMarkdown ? extractFirstBodyParagraph(node.rawMarkdown) : "");
    const similarity = computeExploratoryCaptureSimilarity({
      titleA: input.title,
      summaryA: input.summary,
      titleB: node.title,
      summaryB: candidateSummary,
    });

    if (similarity < threshold) {
      continue;
    }
    if (
      best === null ||
      similarity > best.similarity ||
      (similarity === best.similarity && node.id < best.node.id)
    ) {
      best = { node, similarity };
    }
  }

  return best;
}

export interface MergeExploratoryCaptureMarkdownInput {
  readonly existingMarkdown: string;
  readonly incomingSummary: string;
  readonly incomingScopes?: readonly ScopeSelector[];
}

/**
 * Pure helper merging a near-duplicate autonomous observation into an existing `status: exploratory`
 * Markdown document (`D010`, `D011`, `WOS-75`):
 * - Preserves existing `id`, `type`, `status: exploratory`, `owners`, and extra frontmatter keys
 * - Merges unique `ScopeSelector`s cleanly without duplicates
 * - Strips any legacy `Captured live via wikiwiz_capture` tags (`D010`)
 * - Appends incoming detail ONLY when it is not already covered by the existing prose
 */
export function mergeExploratoryCaptureMarkdown(
  input: MergeExploratoryCaptureMarkdownInput,
): string {
  const cleanedExisting = stripCaptureProvenanceFooter(input.existingMarkdown);
  const cleanIncoming = stripCaptureProvenanceFooter(input.incomingSummary)
    .replace(/\s*\u2014\s*/gu, ", ")
    .trim();

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(cleanedExisting.trim());
  if (!fmMatch) {
    if (cleanIncoming.length === 0 || cleanedExisting.includes(cleanIncoming)) {
      return `${cleanedExisting.trim()}\n`;
    }
    return `${cleanedExisting.trim()}\n\n${cleanIncoming}\n`;
  }

  const rawFm = fmMatch[1] ?? "";
  let body = (fmMatch[2] ?? "").trim();

  // Merge unique scopes into frontmatter
  const incomingScopes = (input.incomingScopes ?? []).filter((s) => isScopeSelector(s));
  let updatedFm = rawFm;
  if (incomingScopes.length > 0) {
    const fmLines = rawFm.split(/\r?\n/u);
    const existingScopes = new Set<string>();
    let scopesHeaderIdx = -1;
    let lastScopeItemIdx = -1;
    for (let i = 0; i < fmLines.length; i += 1) {
      const line = fmLines[i]!;
      if (/^scopes:\s*$/u.test(line.trim())) {
        scopesHeaderIdx = i;
        lastScopeItemIdx = i;
        continue;
      }
      if (scopesHeaderIdx !== -1 && lastScopeItemIdx === i - 1 && /^\s{2,}-\s*(\S+)/u.test(line)) {
        const m = /^\s{2,}-\s*(\S+)/u.exec(line);
        if (m?.[1]) {
          existingScopes.add(m[1].trim());
        }
        lastScopeItemIdx = i;
      }
    }
    const newScopes = incomingScopes.filter((s) => !existingScopes.has(s));
    if (newScopes.length > 0) {
      if (scopesHeaderIdx !== -1) {
        fmLines.splice(
          lastScopeItemIdx + 1,
          0,
          ...newScopes.map((scope) => `  - ${scope}`),
        );
      } else {
        fmLines.push("scopes:", ...newScopes.map((scope) => `  - ${scope}`));
      }
      updatedFm = fmLines.join("\n");
    }
  }

  if (cleanIncoming.length > 0) {
    const existingTokens = tokenizeForCaptureSimilarity(body);
    const incomingTokens = tokenizeForCaptureSimilarity(cleanIncoming);
    const shared = setIntersectionCount(existingTokens, incomingTokens);
    const novelRatio =
      incomingTokens.size > 0 ? (incomingTokens.size - shared) / incomingTokens.size : 0;
    const normalizedBodyLower = body.replace(/\s+/gu, " ").toLowerCase();
    const normalizedIncomingLower = cleanIncoming.replace(/\s+/gu, " ").toLowerCase();
    if (!normalizedBodyLower.includes(normalizedIncomingLower) && novelRatio >= 0.25) {
      body = `${body}\n\n${cleanIncoming}`;
    }
  }

  return `---\n${updatedFm}\n---\n\n${body}\n`;
}

// ============================================================================
// 10c. Two-Horizon Issue-Tracker Creation Detection & Gate Formatter (`D009`, `D011`, `WOS-72` / `WOS-75`)
// ============================================================================

export const TRACKER_ISSUE_CREATE_TOOL_NAMES = [
  "mcp__linear__save_issue",
  "mcp__github__issue_write",
] as const;

export type TrackerIssueCreateToolName = (typeof TRACKER_ISSUE_CREATE_TOOL_NAMES)[number];

const TRACKER_ISSUE_CREATE_TOOL_SET: ReadonlySet<string> = new Set(
  TRACKER_ISSUE_CREATE_TOOL_NAMES,
);

export const TWO_HORIZON_GOVERNANCE_NODE_IDS = [
  "arch-federated-context-and-execution-seam",
  "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
] as const;

function parseLooseToolArgsObject(rawArgs: unknown): Readonly<Record<string, unknown>> | null {
  if (typeof rawArgs === "string") {
    const trimmed = rawArgs.trim();
    if (trimmed.length === 0) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Readonly<Record<string, unknown>>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)) {
    return rawArgs as Readonly<Record<string, unknown>>;
  }
  return null;
}

/**
 * Matches tracker issue-creation MCP tools across both canonical double-underscore MCP names
 * (`mcp__<server>__<tool>`, including server aliases like `linear_linear`, `linear-mcp`,
 * `github-enterprise`, `atlassian-mcp`) and Antigravity's eager single-underscore MCP naming
 * (`mcp_<server>_<tool>`, e.g. `mcp_linear_linear_CreateIssue`):
 * - Linear: `save_issue` (upsert; checked for absent/empty `id`), `CreateIssue`, `create_issue`
 * - GitHub: `issue_write` (checked for `method === "create"`), `create_issue`, `CreateIssue`
 * - Jira / Atlassian: `create_issue`, `CreateIssue`, `createJiraIssue`, `create_jira_issue`
 */
const LINEAR_SAVE_ISSUE_MCP_PATTERN =
  /^mcp(?:__[a-z0-9_-]*linear[a-z0-9_-]*__save_issue|_[a-z0-9_-]*linear[a-z0-9_-]*_save_issue)$/iu;
const LINEAR_CREATE_ISSUE_MCP_PATTERN =
  /^mcp(?:__[a-z0-9_-]*linear[a-z0-9_-]*__(?:create_issue|createissue)|_[a-z0-9_-]*linear[a-z0-9_-]*_(?:create_issue|createissue))$/iu;
const GITHUB_ISSUE_WRITE_MCP_PATTERN =
  /^mcp(?:__[a-z0-9_-]*github[a-z0-9_-]*__issue_write|_[a-z0-9_-]*github[a-z0-9_-]*_issue_write)$/iu;
const GITHUB_CREATE_ISSUE_MCP_PATTERN =
  /^mcp(?:__[a-z0-9_-]*github[a-z0-9_-]*__(?:create_issue|createissue)|_[a-z0-9_-]*github[a-z0-9_-]*_(?:create_issue|createissue))$/iu;
const JIRA_CREATE_ISSUE_MCP_PATTERN =
  /^mcp(?:__[a-z0-9_-]*(?:jira|atlassian)[a-z0-9_-]*__(?:create_issue|createissue|createjiraissue|create_jira_issue)|_[a-z0-9_-]*(?:jira|atlassian)[a-z0-9_-]*_(?:create_issue|createissue|createjiraissue|create_jira_issue))$/iu;

/**
 * Matches non-create tracker write/triage mutations (`WOS-189`) across Linear, GitHub, and
 * Jira/Atlassian MCP servers. Read-only tracker discovery tools (`ListIssues`, `RetrieveEntities`,
 * `ListProjects`, `ListTeams`, `get_issue`, `search_issues`, etc.) are deliberately excluded to
 * strictly preserve `D008 pre_execute_unguarded_zero_friction: true`.
 */
const LINEAR_TRIAGE_MUTATION_MCP_PATTERN =
  /^mcp(?:__[a-z0-9_-]*linear[a-z0-9_-]*__(?:update_issue|updateissue|bulk_update_issue|bulkupdateissue|post_comment|postcomment|create_comment|createcomment|edit_comment|editcomment|save_comment)|_[a-z0-9_-]*linear[a-z0-9_-]*_(?:update_issue|updateissue|bulk_update_issue|bulkupdateissue|post_comment|postcomment|create_comment|createcomment|edit_comment|editcomment|save_comment))$/iu;
const GITHUB_TRIAGE_MUTATION_MCP_PATTERN =
  /^mcp(?:__[a-z0-9_-]*github[a-z0-9_-]*__(?:update_issue|updateissue|add_issue_comment|addissuecomment|create_issue_comment|createissuecomment|post_comment|postcomment|update_issue_comment|updateissuecomment)|_[a-z0-9_-]*github[a-z0-9_-]*_(?:update_issue|updateissue|add_issue_comment|addissuecomment|create_issue_comment|createissuecomment|post_comment|postcomment|update_issue_comment|updateissuecomment))$/iu;
const JIRA_TRIAGE_MUTATION_MCP_PATTERN =
  /^mcp(?:__[a-z0-9_-]*(?:jira|atlassian)[a-z0-9_-]*__(?:update_issue|updateissue|edit_issue|editissue|editjiraissue|edit_jira_issue|updatejiraissue|update_jira_issue|add_comment|addcomment|addcommenttojiraissue|add_comment_to_jira_issue|create_comment|createcomment|post_comment|postcomment|transition_issue|transitionissue|transitionjiraissue|transition_jira_issue)|_[a-z0-9_-]*(?:jira|atlassian)[a-z0-9_-]*_(?:update_issue|updateissue|edit_issue|editissue|editjiraissue|edit_jira_issue|updatejiraissue|update_jira_issue|add_comment|addcomment|addcommenttojiraissue|add_comment_to_jira_issue|create_comment|createcomment|post_comment|postcomment|transition_issue|transitionissue|transitionjiraissue|transition_jira_issue))$/iu;

export type TrackerMutationKind = "create" | "triage-mutation";

type TrackerFamily = "linear" | "github" | "jira";

type TrackerIssueCreateToolKind =
  | "linear-save-issue"
  | "linear-create-issue"
  | "github-issue-write"
  | "github-create-issue"
  | "jira-create-issue";

function classifyTrackerIssueCreateTool(toolName: string): TrackerIssueCreateToolKind | null {
  if (toolName === "mcp__linear__save_issue" || LINEAR_SAVE_ISSUE_MCP_PATTERN.test(toolName)) {
    return "linear-save-issue";
  }
  if (LINEAR_CREATE_ISSUE_MCP_PATTERN.test(toolName)) {
    return "linear-create-issue";
  }
  if (toolName === "mcp__github__issue_write" || GITHUB_ISSUE_WRITE_MCP_PATTERN.test(toolName)) {
    return "github-issue-write";
  }
  if (GITHUB_CREATE_ISSUE_MCP_PATTERN.test(toolName)) {
    return "github-create-issue";
  }
  if (JIRA_CREATE_ISSUE_MCP_PATTERN.test(toolName)) {
    return "jira-create-issue";
  }
  return null;
}

function classifyBuiltInTriageMutationFamily(
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): TrackerFamily | null {
  if (toolName === "mcp__linear__save_issue" || LINEAR_SAVE_ISSUE_MCP_PATTERN.test(toolName)) {
    return typeof args.id === "string" && args.id.trim().length > 0 ? "linear" : null;
  }
  if (LINEAR_TRIAGE_MUTATION_MCP_PATTERN.test(toolName)) {
    return "linear";
  }
  if (toolName === "mcp__github__issue_write" || GITHUB_ISSUE_WRITE_MCP_PATTERN.test(toolName)) {
    return typeof args.method === "string" && args.method.trim().toLowerCase() === "update"
      ? "github"
      : null;
  }
  if (GITHUB_TRIAGE_MUTATION_MCP_PATTERN.test(toolName)) {
    return "github";
  }
  if (JIRA_TRIAGE_MUTATION_MCP_PATTERN.test(toolName)) {
    return "jira";
  }
  return null;
}

function configuredTrackerFamilies(patterns: readonly string[]): ReadonlySet<TrackerFamily> {
  const families = new Set<TrackerFamily>();
  for (const pattern of patterns) {
    const lower = pattern.toLowerCase();
    if (lower.includes("linear")) {
      families.add("linear");
    }
    if (lower.includes("github")) {
      families.add("github");
    }
    if (lower.includes("jira") || lower.includes("atlassian")) {
      families.add("jira");
    }
  }
  return families;
}

function matchesConfiguredTrackerTool(toolName: string, pattern: string): boolean {
  const normalizedPattern = pattern.trim();
  if (normalizedPattern.length === 0) {
    return false;
  }
  const normalizedTool = toolName.trim();
  if (!normalizedPattern.includes("*")) {
    return normalizedTool.toLowerCase() === normalizedPattern.toLowerCase();
  }
  const escaped = normalizedPattern
    .replace(/[.+?^${}()|[\]\\]/gu, "\\$&")
    .replace(/\*/gu, ".*");
  return new RegExp(`^${escaped}$`, "iu").test(normalizedTool);
}

/**
 * Detects whether a tool call creates a brand-new external tracker issue (`D009`, `D011`, `D016`):
 * - In `"knowledge-only"` mode (`planning?.mode === "knowledge-only"`): always returns `false`.
 * - When `planning?.mcpCreateTools` is configured (non-empty): matches strictly against those
 *   configured tool names / `*` globs, still honoring create-vs-update semantics for Linear
 *   `save_issue` and GitHub `issue_write`.
 * - Otherwise falls back to the built-in Linear (`save_issue` with no non-empty `id`,
 *   `CreateIssue`, `create_issue`), GitHub (`issue_write` with `method === "create"`,
 *   `create_issue`, `CreateIssue`), and Jira / Atlassian (`create_issue`, `CreateIssue`,
 *   `createJiraIssue`, `create_jira_issue`) matchers across both `mcp__<server>__<tool>` and
 *   `mcp_<server>_<tool>` naming conventions.
 * - All other tools or unparseable arguments return `false`.
 */
export function isTrackerIssueCreationCall(
  toolName: string,
  rawArgs: unknown,
  planning?: WorkspacePlanningConfig,
): boolean {
  if (typeof toolName !== "string") {
    return false;
  }
  if (planning?.mode === "knowledge-only") {
    return false;
  }
  const trimmedName = toolName.trim();
  if (trimmedName.length === 0) {
    return false;
  }
  const configuredTools = planning?.mcpCreateTools?.filter((t) => t.trim().length > 0) ?? [];
  const kind = classifyTrackerIssueCreateTool(trimmedName);

  if (configuredTools.length > 0) {
    const matchedConfigured = configuredTools.some((pattern) =>
      matchesConfiguredTrackerTool(trimmedName, pattern),
    );
    if (!matchedConfigured) {
      return false;
    }
    const args = parseLooseToolArgsObject(rawArgs);
    if (args === null) {
      return false;
    }
    if (kind === "linear-save-issue") {
      const existingId = args.id;
      if (typeof existingId === "string" && existingId.trim().length > 0) {
        return false;
      }
      return existingId === undefined || existingId === null || existingId === "";
    }
    if (kind === "github-issue-write") {
      return typeof args.method === "string" && args.method.trim().toLowerCase() === "create";
    }
    return true;
  }

  if (kind === null) {
    return false;
  }
  const args = parseLooseToolArgsObject(rawArgs);
  if (args === null) {
    return false;
  }
  if (kind === "linear-save-issue") {
    const existingId = args.id;
    if (typeof existingId === "string" && existingId.trim().length > 0) {
      return false;
    }
    return existingId === undefined || existingId === null || existingId === "";
  }
  if (kind === "github-issue-write") {
    return typeof args.method === "string" && args.method.trim().toLowerCase() === "create";
  }
  return true;
}

/**
 * Classifies whether a tool call is a tracker write/triage mutation (`WOS-189`, `D008`, `D009`):
 * - Returns `"create"` when {@link isTrackerIssueCreationCall} matches.
 * - Returns `"triage-mutation"` for tracker issue updates, bulk updates, transitions, and comments
 *   (`UpdateIssue`, `BulkUpdateIssue`, `PostComment`, `EditComment`, `save_issue` with `id`,
 *   `issue_write` with `method: "update"`, GitHub `update_issue` / `add_issue_comment`, Jira
 *   `update_issue` / `editJiraIssue` / `addCommentToJiraIssue` / `transition_issue`).
 * - Returns `null` for ALL read-only tracker tools (`ListIssues`, `RetrieveEntities`, `ListProjects`,
 *   `ListTeams`, `get_issue`, `search_issues`, etc.), unrelated servers, malformed arguments, and
 *   `"knowledge-only"` vaults (`D008 pre_execute_unguarded_zero_friction: true`).
 */
export function classifyTrackerMutationCall(
  toolName: string,
  rawArgs: unknown,
  planning?: WorkspacePlanningConfig,
): TrackerMutationKind | null {
  if (typeof toolName !== "string") {
    return null;
  }
  if (planning?.mode === "knowledge-only") {
    return null;
  }
  const trimmedName = toolName.trim();
  if (trimmedName.length === 0) {
    return null;
  }
  if (isTrackerIssueCreationCall(trimmedName, rawArgs, planning)) {
    return "create";
  }
  const args = parseLooseToolArgsObject(rawArgs);
  if (args === null) {
    return null;
  }

  const configuredTools = planning?.mcpCreateTools?.filter((t) => t.trim().length > 0) ?? [];
  const triageFamily = classifyBuiltInTriageMutationFamily(trimmedName, args);
  if (configuredTools.length > 0) {
    const matchedConfigured = configuredTools.some((pattern) =>
      matchesConfiguredTrackerTool(trimmedName, pattern),
    );
    if (matchedConfigured) {
      return triageFamily !== null ? "triage-mutation" : null;
    }
    if (triageFamily !== null && configuredTrackerFamilies(configuredTools).has(triageFamily)) {
      return "triage-mutation";
    }
    return null;
  }

  return triageFamily !== null ? "triage-mutation" : null;
}

/**
 * Boolean predicate for tracker write/triage mutations (`WOS-189`). Composes
 * {@link isTrackerIssueCreationCall} with triage/update/comment mutations while keeping read-only
 * tracker tools strictly unguarded (`D008`).
 */
export function isTrackerMutationCall(
  toolName: string,
  rawArgs: unknown,
  planning?: WorkspacePlanningConfig,
): boolean {
  return classifyTrackerMutationCall(toolName, rawArgs, planning) !== null;
}

export interface FormatPreExecuteTwoHorizonDenialInput {
  readonly toolName: string;
  readonly governanceNodeIds?: readonly string[];
  /** Optional mutation class (`"create"` default vs `"triage-mutation"` for update/comment calls). */
  readonly mutationKind?: TrackerMutationKind;
  /** Optional human-readable companion tracker label from `manifest.planning.trackerLabel` (`D016`). */
  readonly trackerLabel?: string;
  /**
   * Optional canonical workspace root (`D015` / `WOS-107`). Supplied by external harnesses whose
   * global `--workspace-registry` MCP server requires `workspace_path` on `wikiwiz_check` / `node_read`.
   */
  readonly workspacePath?: string;
}

/**
 * Prose-safe (`WOS-56`: zero `{...}` JSON literals) one-time `tools/pre-execute` reminder
 * ensuring planning and triage sessions run `wikiwiz_check` and respect the bidirectional
 * Two-Horizon boundary (`D009`, `D011`, `D016`, `WOS-189`) before mutating tracker issues.
 */
export function formatPreExecuteTwoHorizonDenial(
  input: FormatPreExecuteTwoHorizonDenialInput,
): string {
  const mutationKind: TrackerMutationKind = input.mutationKind ?? "create";
  const safeTracker =
    typeof input.trackerLabel === "string" && input.trackerLabel.trim().length > 0
      ? sanitizeTripwireToken(input.trackerLabel, 48)
      : "your short-term issue tracker";
  const hasExplicitEmptyNodes =
    input.governanceNodeIds !== undefined && input.governanceNodeIds.length === 0;
  const targetIds =
    input.governanceNodeIds !== undefined
      ? input.governanceNodeIds
      : TWO_HORIZON_GOVERNANCE_NODE_IDS;
  const primaryId =
    !hasExplicitEmptyNodes && targetIds.length > 0
      ? sanitizeTripwireToken(targetIds[0]!, 72) || TWO_HORIZON_GOVERNANCE_NODE_IDS[0]
      : null;
  const safeWorkspacePath =
    typeof input.workspacePath === "string"
      ? input.workspacePath.replace(/[\r\n\t"`{}[\]]+/gu, " ").trim()
      : "";
  const workspaceSuffix =
    safeWorkspacePath.length > 0 ? `, workspace_path: "${safeWorkspacePath}"` : "";
  const checkCall =
    mutationKind === "triage-mutation"
      ? `\`wikiwiz_check\` (scopes: "domain:context-management", plan_summary: "<triage or update summary>"${workspaceSuffix})`
      : `\`wikiwiz_check\` (scopes: "domain:context-management", plan_summary: "<intended ticket or plan>"${workspaceSuffix})`;

  if (mutationKind === "triage-mutation") {
    const lines = [
      `WikiWiz context gate paused \`${input.toolName}\`: run \`wikiwiz_check\` once before triaging, updating, or commenting in ${safeTracker} so proposals honor ratified decisions, specs, and landmines.`,
      `- Active sprint execution and defects belong in ${safeTracker}; durable architecture, decisions, and future strategic bets belong in \`wiki/\` (Two-Horizon routing, \`D009\`).`,
      `Run this check first, then retry \`${input.toolName}\` (this reminder runs once per session):`,
      checkCall,
    ];
    return lines.join("\n");
  }

  const lines = [
    `WikiWiz Two-Horizon gate paused \`${input.toolName}\`: run \`wikiwiz_check\` and inspect Two-Horizon routing once before creating new tracker issues.`,
    `- Active sprint execution tickets and mid-session code/test/build defects belong in ${safeTracker}.`,
    "- Committed future product initiatives belong in `wiki/strategic-bets/*.md` (`type: strategic-bet`, `delivery: planned`), and early brainstorms belong in `wiki/notes/*.md` (`type: note`, `status: exploratory`).",
  ];
  if (primaryId !== null) {
    lines.push(
      `Run this check or read first, then retry \`${input.toolName}\` if the item is an active sprint task or code/test defect:`,
      checkCall,
      `\`node_read\` (node_id: "${primaryId}", resolution: "L1"${workspaceSuffix})`,
    );
  } else {
    lines.push(
      `Run this check and confirm this item is an active sprint task or code/test defect, then retry \`${input.toolName}\` (this reminder runs once per session):`,
      checkCall,
    );
  }
  return lines.join("\n");
}

// ============================================================================
// 11. Host-Neutral Canonical `SKILL.md` & `Stop` Hook Continuation Formatter (`D015`, Sprint 12)
// ============================================================================

/**
 * Single host-neutral canonical `SKILL.md` shared across `wikiwiz-dsh-plugin` and every external
 * harness installer (`antigravity`, `claude-code`, `cursor`, `codex`, `vscode`) per `D015`.
 *
 * Invariants:
 * - Valid YAML frontmatter (`name: wikiwiz` + `description:`) required by Google Antigravity and
 *   standards-compliant skill loaders.
 * - Strictly under `WIKIWIZ_SKILL_MAX_CHARS` (`7,500` chars).
 * - Mandatory End-of-Task / Pre-Commit Knowledge Sync checklist so `proposals_submit` and
 *   `wikiwiz_capture` are first-class protocol steps across every harness.
 */
export const CANONICAL_WIKIWIZ_SKILL_MD = `---
name: wikiwiz
description: >-
  Turn-1 WikiWiz pull-first protocol: BEFORE proposing fixes, architectural
  recommendations, plans, or sprint tickets — and before editing governed
  files — run wikiwiz_check and search/read governing decisions (L0/L1/L2) so
  recommendations honor wider project context and ratified invariants; capture
  live human rulings and traps, stage Context Diff proposals, and keep
  canonical docs synced.
---

# WikiWiz Pull-First & Knowledge Sync Protocol

WikiWiz stores canonical project knowledge as atomic Markdown nodes under \`wiki/\` on \`refs/heads/main\` (\`D001\`), backed by disposable SQLite sidecars in \`.wikiwiz/\`. Tools read canonical Git truth plus the primary vault's live overlay.

## 1. Mandatory Pre-Proposal, Pre-Plan & Pre-Ticketing Context Audit

**Before** proposing fixes, recommending architecture/UX changes, writing plans, or triaging/updating/filing sprint tickets:

- **Fast path for routine unguarded edits (\`D008\`):** Small, self-contained edits strictly inside files **not** listed under \`Guarded areas\` in the SessionStart Tripwire Map (with no architectural, UX, or decision impact) need **zero** \`wikiwiz_check\`, \`wikiwiz_search\`, or \`proposals_submit\` calls — edit directly.
1. **Run \`wikiwiz_check\`** with \`paths\` and/or \`scopes\` (\`domain:*\`, \`surface:*\`, \`path:*\`) and \`plan_summary\` (plus \`wikiwiz_search\` when paths are not final). Pass \`workspace_path\` from the Tripwire Map on global MCP calls.
2. **Read governing nodes first:** Load \`node_read\` at \`L1\`, escalating to \`L2\` for overlapping \`ratified-decision\`, \`spec\`, \`landmine\`, or \`killed-approach\` nodes.
3. **Audit against wider context:** Never contradict \`ratified-decision\` invariants or revive a \`killed-approach\` / \`TOMBSTONE\` ruling. Flag any decision amendment for human sign-off via \`proposals_submit\`.
4. **Cite checked constraints** in plans, recommendations, and ticket Acceptance Criteria.

## 2. Pull on demand (zero bulk preloading)

1. \`wikiwiz_search\` — fast BM25 + scope discovery (~100 tokens/page).
2. \`node_read\` — read \`L0\` (~30 tok) or \`L1\` (~200 tok) first; load \`L2\` only to cite, audit, or update.
3. \`wikiwiz_check\` — run before proposing fixes/plans/tickets (\`paths\`/\`scopes\`; optional \`include_context: true\`, \`posture: "external-claims"\`), before editing governed files, and after governed edits (\`changes_summary\`) before \`git commit\` / \`merge\` / \`push\`.
4. \`wikiwiz_capture\` — record live human rulings (\`decision-hint\`), runtime traps (\`landmine-trap\`), \`design-research\`, or \`working-note\`.
5. \`proposals_submit\` — stage Markdown Context Diffs (\`create-node\`, \`patch-node\`, \`supersede-node\`, \`flag-needs-review\`, \`archive-node\`) into **Inbox**.
6. \`graph_impact\` — inspect lineage, staleness cascades, contradictions, and tombstones before refactors.

## 3. Verify guardrails and related docs (\`wikiwiz_check\`)

- \`status: "clear"\` on explicit file \`paths\` means no binding rules govern those files — edit directly with no extra \`wikiwiz_search\` or follow-up \`wikiwiz_check\`.
- \`status: "review-constraints"\` lists binding \`active-truth\` / \`ratified-decision\` constraints and tombstones (compacted under \`8,000\` chars). Confirm every constraint honestly or escalate.
- \`relatedDocs\` surfaces non-blocking \`architecture\`, \`playbook\`, \`vision\`, \`strategic-bet\`, \`principle\`, and \`home\` docs affected by your work.
- \`tombstones\` mark superseded rulings (\`TOMBSTONE: X is superseded by Y\`). Never revive them.
- Re-run \`wikiwiz_check\` with \`changes_summary\` after **governed** edits (skip for \`status: "clear"\` unguarded edits) and before \`git commit\` / \`merge\` / \`push\`.

## 4. Mandatory End-of-Task & Pre-Commit Knowledge Sync (\`D015\`)

Before finishing work that committed changes, altered architecture/infra/workflows, uncovered a trap, or received a human ruling (skip for routine helpers or localized bugfixes with no architectural impact or recurring trap):

1. Review \`relatedDocs\` (or run \`wikiwiz_search\`) for stale or contradicted \`home\`, \`architecture-*\`, \`playbook-*\`, \`spec-*\`, or \`landmine-*\` docs.
2. Call \`proposals_submit\` to stage clean \`patch-node\`, \`supersede-node\`, or \`archive-node\` diffs (valid YAML frontmatter, \`nav_title <= 42\` chars).
3. Call \`wikiwiz_capture\` for human rulings (\`decision-hint\`) or traps (\`landmine-trap\`). Both escalate to **Inbox** (\`D015\`); routine \`working-note\` / \`design-research\` notes save quietly as \`exploratory\`.
4. Never write \`Captured live via wikiwiz_capture\` into bodies (\`D010\`), and never mutate \`active-truth\` / \`ratified-decision\` files directly unless authorized (\`D003\`).
5. If a \`Stop\` hook asks for one bounded sync pass, inspect the named doc IDs, stage real diffs/captures, or conclude briefly.

## 5. Two-Horizon Routing (\`D009\`)

- Active sprint tickets and code/test/build defects belong in your companion issue tracker (GitHub Issues, Jira, Linear, etc.) — never in \`wiki/\`.
- Committed future initiatives belong in \`wiki/strategic-bets/*.md\` (\`type: strategic-bet\`, \`delivery: planned\`); early brainstorms belong in \`wiki/notes/*.md\` (\`type: note\`, \`status: exploratory\`).

## 6. Pruner & token hygiene

- Read \`L0\`/\`L1\` before \`L2\`, keep \`wikiwiz_search\` limits small (default 8), and narrow \`graph_impact\` with \`focal_node_id\` + \`max_hops\`.
- Report scopes checked and proposals/captures staged in your final summary.
`;

export interface FormatStopHookContinuationReasonInput {
  readonly workspaceName?: string;
  readonly workspaceId: string;
  readonly triggers: readonly string[];
  readonly changedPaths: readonly string[];
  readonly candidateDocIds: readonly string[];
  readonly maxTokens?: number;
}

/**
 * Formats a bounded (`<= 350`-token), prose-safe (`WOS-56`: zero `{...}` JSON literals) one-shot
 * `Stop` hook continuation instruction naming candidate stale canonical doc IDs (`D015`).
 */
export function formatStopHookContinuationReason(
  input: FormatStopHookContinuationReasonInput,
): string {
  const tokenBudget = Math.min(
    STOP_HOOK_CONTINUATION_MAX_TOKENS,
    Math.max(120, Math.trunc(input.maxTokens ?? STOP_HOOK_CONTINUATION_MAX_TOKENS)),
  );
  const workspaceLabel =
    sanitizeTripwireToken(input.workspaceName ?? input.workspaceId, 40) || "workspace";
  const cleanTriggers = input.triggers
    .map((t) => sanitizeTripwireToken(t, 40))
    .filter((t) => t.length > 0);
  const cleanPaths = input.changedPaths
    .map((p) => sanitizeTripwireToken(p, 72))
    .filter((p) => p.length > 0);
  const cleanDocIds = input.candidateDocIds
    .map((id) => sanitizeTripwireToken(id, 72))
    .filter((id) => id.length > 0);

  const lines: string[] = [
    `WikiWiz knowledge sync check (${workspaceLabel}): before ending this turn, verify whether canonical docs need an update.`,
  ];
  if (cleanTriggers.length > 0) {
    lines.push(`Why triggered: ${cleanTriggers.slice(0, 4).join(", ")}.`);
  }
  if (cleanPaths.length > 0) {
    const shown = cleanPaths.slice(0, 5);
    const extra = cleanPaths.length > shown.length ? ` (+${cleanPaths.length - shown.length} more)` : "";
    lines.push(`Changed files: ${shown.join(", ")}${extra}.`);
  }
  if (cleanDocIds.length > 0) {
    const shown = cleanDocIds.slice(0, 6);
    const extra = cleanDocIds.length > shown.length ? ` (+${cleanDocIds.length - shown.length} more)` : "";
    lines.push(`Candidate canonical docs to check: ${shown.join(", ")}${extra}.`);
  }
  lines.push(
    "Action: inspect any stale docs with `node_read` (resolution: \"L1\"), stage updates via `proposals_submit` (or record new rulings/traps via `wikiwiz_capture`), or finish cleanly if no canonical knowledge changed. This check runs at most once per turn.",
  );

  let rendered = lines.join("\n");
  if (estimateUtf8Tokens(rendered) <= tokenBudget) {
    return rendered;
  }

  // Deterministic budget clamp preserving candidate doc IDs and action line.
  const compactLines = [
    `WikiWiz knowledge sync (${workspaceLabel}): check if canonical docs changed.`,
    ...(cleanDocIds.length > 0 ? [`Docs: ${cleanDocIds.slice(0, 4).join(", ")}.`] : []),
    "Stage real updates via `proposals_submit` or `wikiwiz_capture`, or conclude if nothing canonical changed (runs once).",
  ];
  rendered = compactLines.join("\n");
  if (estimateUtf8Tokens(rendered) <= tokenBudget) {
    return rendered;
  }
  const maxChars = Math.max(120, (tokenBudget - 4) * 4);
  return rendered.slice(0, maxChars).trimEnd();
}
