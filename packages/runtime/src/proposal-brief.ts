/**
 * Browser-Safe Canonical Proposal Brief & Capture-Provenance Text Helpers (`D010`, `D013`, `WOS-63`/`WOS-64`/`WOS-94`).
 *
 * Single source of truth shared by `@wikiwiz/runtime` host services (`proposals.list`,
 * `telemetry.catchUp`, `onboarding.preview`), `@wikiwiz/runtime` prompt builders (`./prompts.ts`),
 * and browser UI packages (`@wikiwiz/ui`, DSH `client.js`, Code-OSS `webview.js`, MCP App
 * `mcp-app.js`):
 *
 * - `stripCaptureProvenanceFooter` — strips legacy `Captured live via wikiwiz_capture (...)` lines
 *   from Markdown prose (`D010`: prose never carries tool tags).
 * - `resolveProposalEscalationKind` — classifies why a staged proposal requires a human decision.
 * - `buildDeterministicProposalHumanBrief` — offline, zero-LLM 4-part review brief with zero
 *   mid-sentence truncation, zero mechanical title echo, and zero em-dash clutter.
 * - `buildProposalHumanBriefForRecord` & `sanitizeStagedProposalProse` — record-level wrappers so
 *   `proposals.list` and `telemetry.catchUp` render byte-identical briefs for the same staged row.
 *
 * Browser-bundle invariant (`D013`): 100% pure TypeScript importing ONLY `./contracts.js` — zero
 * `node:*` imports, zero `@wikiwiz/core` root imports, and zero dependency on `./prompts.js`.
 */

import {
  AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO,
  getGovernanceZone,
} from "./contracts.js";
import type {
  ApprovalCategory,
  EpistemicStatus,
  NodeType,
  ProposalBriefV2,
  ProposalBriefV2ComparisonMode,
  ProposalEscalationKind,
  ProposalHumanBrief,
  ProposalOperation,
  ProposalReasonPill,
  ProposalSubmission,
  ProvenanceRef,
  ScopeSelector,
  StagedProposalRecord,
  WikiNode,
} from "./contracts.js";

// ============================================================================
// Capture-Provenance Sanitizer (`D010`)
// ============================================================================

/**
 * Matches legacy `Captured live via \`wikiwiz_capture\` (<kind>).` lines that pre-`D010` capture
 * helpers appended into Markdown document bodies.
 */
export const CAPTURE_PROVENANCE_LINE_RE =
  /^[ \t]*Captured live via `?wikiwiz_capture`?\s*\([^)\r\n]+\)\.?\s*$/gimu;

/**
 * Strips any `Captured live via wikiwiz_capture (...)` provenance footer lines from Markdown while
 * preserving surrounding frontmatter, headings, and prose (`D010`, `capture_prose_forbids_tool_tags`).
 */
export function stripCaptureProvenanceFooter(markdown: string): string {
  if (!markdown || markdown.length === 0) {
    return "";
  }
  const hadTrailingNewline = /\r?\n$/u.test(markdown);
  const cleaned = markdown
    .replace(/\r\n?/gu, "\n")
    .replace(CAPTURE_PROVENANCE_LINE_RE, "")
    .replace(/\n{3,}/gu, "\n\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n+$/u, "");
  if (cleaned.length === 0) {
    return "";
  }
  return hadTrailingNewline ? `${cleaned}\n` : cleaned;
}

// ============================================================================
// Minimal Frontmatter Scalar & Lead-Title Readers (`@internal` shared with `./prompts.ts`)
// ============================================================================

/** @internal Shared lightweight YAML frontmatter scalar reader (used by `./prompts.ts`). */
export function parseSimpleFrontmatterScalars(markdown: string): Readonly<Record<string, string>> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(markdown.trim());
  if (!match?.[1]) {
    return {};
  }
  const map: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/u)) {
    const kv = /^([a-zA-Z0-9_-]+):\s*(.+)$/u.exec(line.trim());
    if (kv?.[1] && kv[2]) {
      map[kv[1]] = kv[2].trim().replace(/^['"]|['"]$/gu, "");
    }
  }
  return map;
}

/** @internal Shared lead-title extractor (used by `./prompts.ts`). */
export function extractLeadTitleFromMarkdown(markdown: string): string {
  const fm = parseSimpleFrontmatterScalars(markdown);
  if (fm.nav_title && fm.nav_title.length > 0) {
    return fm.nav_title;
  }
  const trimmed = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "").trim();
  const h1 = /^#\s+(.+)$/mu.exec(trimmed);
  return h1?.[1]?.trim() ?? fm.id ?? "document";
}

// ============================================================================
// Proposal Escalation Classification & Untruncated 4-Part Human Brief (`D010`)
// ============================================================================

export interface ResolveProposalEscalationInput {
  readonly operation: ProposalSubmission["operation"];
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetNodeExists?: boolean;
  readonly supersedesNodeId?: string | null;
}

/** Classifies why a staged proposal requires a human decision (`D010`). */
export function resolveProposalEscalationKind(
  input: ResolveProposalEscalationInput,
): ProposalEscalationKind {
  if (
    input.operation === "supersede-node" ||
    (typeof input.supersedesNodeId === "string" && input.supersedesNodeId.trim().length > 0)
  ) {
    return "supersedes-prior-ruling";
  }
  if (input.operation === "flag-needs-review") {
    return "contradiction-or-drift";
  }
  if (
    input.operation === "patch-node" ||
    input.operation === "archive-node" ||
    input.targetNodeExists === true
  ) {
    return "updates-canonical-doc";
  }
  if (getGovernanceZone(input.candidateNodeType, "exploratory") === "human-ratified") {
    return "new-ratified-governance";
  }
  return "promotes-active-truth";
}

export interface BuildProposalHumanBriefInput {
  readonly operation: ProposalSubmission["operation"];
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetNodeId: string;
  readonly targetTitle?: string | null;
  readonly targetNodeExists?: boolean;
  readonly supersedesNodeId?: string | null;
  readonly producerId?: string | null;
  readonly rationale?: string | null;
  readonly proposedMarkdown: string;
  readonly currentMarkdown?: string | null;
  readonly scopes?: readonly ScopeSelector[];
  readonly provenanceRefs?: readonly ProvenanceRef[];
}

/** Generous safety ceiling against pathological multi-kilobyte inputs (never clips normal prose). */
export const PROPOSAL_BRIEF_FIELD_MAX_CHARS = 1200 as const;

/** @internal Shared redundant mechanical lead-sentence matcher (used by `./prompts.ts`). */
export const REDUNDANT_MECHANICAL_LEAD_RE =
  /^(?:Adds a new [^"]+\s+document:?\s*"[^"]+"\.?|Updates\s+"[^"]+"(?:\s*\([^)]*\))?\.?|Replaces an earlier ruling with\s+"[^"]+"(?:\s*\([^)]*\))?\.?|Flags\s+"[^"]+"\s+for human review[^.]*\.?|Archives\s+"[^"]+"[^.]*\.?)\s*/iu;

/** @internal Shared untruncated plain-prose normalizer (used by `./prompts.ts`). */
export function cleanUntruncatedPlainProse(raw: string): string {
  const withoutFooter = stripCaptureProvenanceFooter(raw);
  const cleaned = withoutFooter
    .replace(/\s*\u2014\s*/gu, " · ")
    .replace(/<\/?(?:del|ins)[^>]*>/giu, "")
    .replace(/^\s*---+\s*$/gmu, "")
    .replace(/^\s*(?:>\s*)+/gmu, "")
    .replace(/^\s*#{1,6}\s+/gmu, "")
    .replace(/^\s*[-*+]\s+/gmu, "")
    .replace(/\[\[([A-Za-z0-9._-]+)\]\]/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length === 0) {
    return "";
  }
  if (cleaned.length <= PROPOSAL_BRIEF_FIELD_MAX_CHARS) {
    return /[.!?。！？।॥؟]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
  }
  // Only reached on pathological > 1,200-char inputs: cut cleanly at the last complete sentence.
  const slice = cleaned.slice(0, PROPOSAL_BRIEF_FIELD_MAX_CHARS);
  const lastPeriod = Math.max(
    slice.lastIndexOf(". "),
    slice.lastIndexOf("! "),
    slice.lastIndexOf("? "),
    slice.lastIndexOf("। "),
    slice.lastIndexOf("؟ "),
    slice.lastIndexOf("。"),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("？"),
  );
  if (lastPeriod >= 240) {
    return slice.slice(0, lastPeriod + 1).trim();
  }
  return `${slice.trim()}.`;
}

/** @internal Shared first-body-paragraph extractor (used by `./prompts.ts`). */
export function extractFirstBodyParagraph(markdown: string): string {
  const cleaned = stripCaptureProvenanceFooter(markdown).replace(
    /^---\r?\n[\s\S]*?\r?\n---\r?\n?/u,
    "",
  );
  const paragraphs = cleaned
    .split(/\r?\n[ \t]*\r?\n/u)
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && !block.startsWith("#"));
  return paragraphs[0] ?? "";
}

function formatScopePhrase(scopes: readonly ScopeSelector[] | undefined): string {
  if (!scopes || scopes.length === 0) {
    return "";
  }
  const readable = scopes
    .slice(0, 2)
    .map((scope) => {
      const idx = scope.indexOf(":");
      return idx > 0 ? scope.slice(idx + 1) : scope;
    })
    .filter((part) => part.length > 0);
  return readable.length > 0 ? ` covering ${readable.join(" and ")}` : "";
}

function describeBriefContext(input: BuildProposalHumanBriefInput): string {
  const producer = (input.producerId ?? "").trim().toLowerCase();
  const scopePhrase = formatScopePhrase(input.scopes);
  if (producer === "human" || producer === "atlas-editor") {
    return `Drafted directly in the document editor${scopePhrase}.`;
  }
  if (producer.includes("onboarding")) {
    return `Synthesized from existing project files during guided WikiWiz setup${scopePhrase}.`;
  }
  if (
    producer.includes("sweeper") ||
    producer.includes("gardener") ||
    producer.includes("harvester")
  ) {
    return `Surfaced by Sweeper while checking canonical documents against recent project work${scopePhrase}.`;
  }
  if (producer.startsWith("dsh-session") || producer === "wikiwiz_capture" || producer.includes("session")) {
    return `Captured from a coding conversation${scopePhrase}.`;
  }
  return `Proposed update staged for review${scopePhrase}.`;
}

function describeWhyItMatters(
  input: BuildProposalHumanBriefInput,
  escalationKind: ProposalEscalationKind,
): string {
  const scopePhrase = formatScopePhrase(input.scopes);
  if (escalationKind === "supersedes-prior-ruling") {
    return "Replaces an older ruling with a clear tombstone so teammates and coding sessions stop following outdated guidance.";
  }
  if (escalationKind === "contradiction-or-drift") {
    return "Highlights a mismatch between documentation and recent changes before future work relies on stale assumptions.";
  }
  switch (input.candidateNodeType) {
    case "landmine":
    case "killed-approach":
      return `Protects future coding sessions${scopePhrase} by flagging this trap in guardrail checks before edits or commits.`;
    case "vision":
    case "principle":
    case "decision":
    case "strategic-bet":
    case "non-goal":
      return "Shapes project-wide direction and constrains how downstream specifications and coding sessions make trade-offs.";
    case "spec":
    case "architecture":
      return `Keeps the authoritative specification${scopePhrase} accurate for both Day-1 readers and automated guardrail checks.`;
    default:
      return `Keeps shared project documentation${scopePhrase} accurate and trustworthy.`;
  }
}

const BRIEF_REDUNDANT_TITLE_PREFIX_RE =
  /^(?:Spec|Specification|Architecture|Playbook|Landmine|Killed\s+Approach|Environment\s+Fact|Working\s+Note|Exploratory\s+Note|Note|Non-Goal|Glossary|Principle|Vision|Strategic\s+Bet)\s*:\s*/iu;

function describeWhyHumanNeeded(
  input: BuildProposalHumanBriefInput,
  escalationKind: ProposalEscalationKind,
  cleanTitle: string,
): string {
  const typeLabel = input.candidateNodeType.replace(/-/gu, " ");
  switch (escalationKind) {
    case "supersedes-prior-ruling":
      return "AI cannot retire or replace an approved ruling on its own; your sign-off confirms the new direction.";
    case "contradiction-or-drift":
      return "Resolving a conflict or staleness flag requires a human judgment call rather than an automatic AI edit.";
    case "updates-canonical-doc":
      return `This modifies the approved "${cleanTitle}" ${typeLabel} rather than saving a scratch note, so your approval keeps canonical truth trustworthy.`;
    case "new-ratified-governance":
      return `New ${typeLabel} documents define project policy and scope boundaries that only a human owner can ratify.`;
    case "promotes-active-truth":
      if (
        input.candidateEpistemicStatus !== "active-truth" &&
        input.candidateEpistemicStatus !== "ratified-decision"
      ) {
        return `Submitted explicitly for your review before adding this ${input.candidateEpistemicStatus.replace(/-/gu, " ")} ${typeLabel} to the vault.`;
      }
      return `Promoting this ${typeLabel} to active truth makes it a binding rule for future sessions, which requires your sign-off.`;
  }
}

/**
 * Builds a complete, untruncated 4-Part Human Review Brief (`D010`, `WOS-63` / `WOS-64` / `WOS-66`).
 *
 * Guarantees:
 * - Zero `150`/`220`-char mid-sentence `…` truncation (`proposal_summary_mid_sentence_truncation: false`).
 * - Zero `"Adds a new <type> document..."` mechanical title repetition.
 * - Zero `"Captured live via wikiwiz_capture (...)"` tool-tag leaks.
 * - Zero em-dash clutter (`\u2014`).
 */
export function buildDeterministicProposalHumanBrief(
  input: BuildProposalHumanBriefInput,
): ProposalHumanBrief {
  const rawTitle =
    input.targetTitle && input.targetTitle.trim().length > 0
      ? input.targetTitle.trim()
      : extractLeadTitleFromMarkdown(input.proposedMarkdown);
  const strippedTitle = rawTitle
    .replace(/<\/?(?:del|ins)[^>]*>/giu, "")
    .replace(/^#+\s+/u, "")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\s*\u2014\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim();
  const withoutTypePrefix = strippedTitle.replace(BRIEF_REDUNDANT_TITLE_PREFIX_RE, "").trim();
  const cleanTitle = withoutTypePrefix || strippedTitle || input.targetNodeId;

  const escalationKind = resolveProposalEscalationKind({
    operation: input.operation,
    candidateNodeType: input.candidateNodeType,
    candidateEpistemicStatus: input.candidateEpistemicStatus,
    ...(input.targetNodeExists !== undefined ? { targetNodeExists: input.targetNodeExists } : {}),
    ...(input.supersedesNodeId !== undefined ? { supersedesNodeId: input.supersedesNodeId } : {}),
  });

  const strippedRationale = (input.rationale ?? "")
    .replace(REDUNDANT_MECHANICAL_LEAD_RE, "")
    .trim();
  const rationaleProse = cleanUntruncatedPlainProse(strippedRationale);
  const bodyLeadProse = cleanUntruncatedPlainProse(extractFirstBodyParagraph(input.proposedMarkdown));

  let proposedChange =
    rationaleProse.length > 0 &&
    rationaleProse.toLowerCase() !== `${cleanTitle.toLowerCase()}.`
      ? rationaleProse
      : bodyLeadProse;

  if (proposedChange.length === 0) {
    const typeLabel = input.candidateNodeType.replace(/-/gu, " ");
    proposedChange =
      input.operation === "archive-node"
        ? `Marks "${cleanTitle}" as archived now that its scope is retired.`
        : input.operation === "flag-needs-review"
          ? `Flags "${cleanTitle}" for review after upstream changes.`
          : `Updates the ${typeLabel} "${cleanTitle}".`;
  }

  return {
    context: describeBriefContext(input),
    proposedChange,
    whyItMatters: describeWhyItMatters(input, escalationKind),
    whyHumanNeeded: describeWhyHumanNeeded(input, escalationKind, cleanTitle),
    escalationKind,
  };
}

// ============================================================================
// Staged-Record Brief Hydration & Wire-Copy Sanitizer (`D010`, `WOS-64`)
// ============================================================================

/**
 * Builds the plain-English review brief for one staged proposal.
 *
 * `target` is the *current canonical* node from the same snapshot that produced the prose summary,
 * so `whyHumanNeeded` can name the real document rather than guessing from the draft body.
 */
export function buildProposalHumanBriefForRecord(
  proposal: StagedProposalRecord,
  target: WikiNode | null,
): ProposalHumanBrief {
  return buildDeterministicProposalHumanBrief({
    operation: proposal.operation,
    candidateNodeType: proposal.candidateNodeType,
    candidateEpistemicStatus: proposal.candidateEpistemicStatus,
    targetNodeId: proposal.targetNodeId,
    ...(target !== null ? { targetTitle: target.title } : {}),
    targetNodeExists: target !== null,
    ...(proposal.supersedesNodeId != null ? { supersedesNodeId: proposal.supersedesNodeId } : {}),
    producerId: proposal.producerId,
    rationale: proposal.rationale,
    proposedMarkdown: proposal.proposedMarkdown,
    currentMarkdown: target?.rawMarkdown ?? null,
    scopes: proposal.scopes,
    provenanceRefs: proposal.provenanceRefs,
  });
}

/**
 * Heals legacy pre-`D010` tool-tag prose in a pending draft before it reaches the Inbox.
 *
 * Proposal records staged before `WOS-64` may still carry `Captured live via wikiwiz_capture (...)`
 * lines in their Markdown body or rationale. Rewriting the *wire copy* (never the stored row) keeps
 * the review surface and its diffs clean without silently mutating what a human is being asked to
 * certify; a fresh capture through `buildCapturedPatchMarkdown` heals the durable copy instead.
 */
export function sanitizeStagedProposalProse(
  proposal: StagedProposalRecord,
): StagedProposalRecord {
  const proposedMarkdown = stripCaptureProvenanceFooter(proposal.proposedMarkdown);
  const rationale = stripCaptureProvenanceFooter(proposal.rationale);
  if (
    proposedMarkdown === proposal.proposedMarkdown &&
    rationale === proposal.rationale
  ) {
    return proposal;
  }
  return { ...proposal, proposedMarkdown, rationale };
}

// ============================================================================
// Sprint 15 `D020` Implication-First Compact Brief (`ProposalBriefV2`)
// ============================================================================

export interface ProposalPropertyDelta {
  readonly key: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly formatted: string;
}

export interface ProposalMarkdownDiffMetrics {
  readonly beforeBodyLineCount: number;
  readonly deletedBodyLineCount: number;
  readonly deletionRatio: number;
  readonly removedHeadings: readonly string[];
  readonly removedParagraphCount: number;
  readonly hasPureParagraphDeletion: boolean;
  readonly propertyDeltas: readonly ProposalPropertyDelta[];
}

export interface BuildProposalBriefV2Input {
  readonly operation: ProposalOperation;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetNodeId: string;
  readonly targetTitle?: string | null;
  readonly targetNodeExists?: boolean;
  readonly supersedesNodeId?: string | null;
  readonly supersededTitle?: string | null;
  readonly producerId?: string | null;
  readonly summary?: string | null;
  readonly rationale?: string | null;
  readonly implications?: readonly string[] | null;
  readonly proposedMarkdown: string;
  readonly currentMarkdown?: string | null;
  readonly scopes?: readonly ScopeSelector[];
  readonly provenanceRefs?: readonly ProvenanceRef[];
  readonly createdAt?: string | null;
  readonly nowIso?: string | null;
  readonly inboundLinkedTitles?: readonly string[];
  readonly inboundLinkedCount?: number;
  readonly userDirectedQuote?: string | null;
  readonly transcriptVerified?: boolean | null;
  readonly approvalCategory?: ApprovalCategory;
  readonly isTeamConflict?: boolean;
  readonly autoMergedSectionCount?: number;
  readonly escalationNote?: string | null;
}

export interface ProposalBriefV2RecordContext {
  readonly inboundLinkedTitles?: readonly string[];
  readonly inboundLinkedCount?: number;
  readonly supersededTitle?: string | null;
  readonly nowIso?: string | null;
  readonly escalationNote?: string | null;
  readonly isTeamConflict?: boolean;
  readonly autoMergedSectionCount?: number;
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u;
const CONTRADICTS_LINK_RE = /^\s*contradicts\s*:/mu;
const NEEDS_REVIEW_TRUE_RE = /^\s*needs_review\s*:\s*true\s*$/mu;

function stripFrontmatterBlock(markdown: string): string {
  return stripCaptureProvenanceFooter(markdown).replace(FRONTMATTER_BLOCK_RE, "");
}

function extractBodyParagraphBlocks(markdown: string): readonly string[] {
  const body = stripFrontmatterBlock(markdown);
  return body
    .split(/\r?\n[ \t]*\r?\n/u)
    .map((block) => block.replace(/\s+/gu, " ").trim())
    .filter(
      (block) =>
        block.length > 0 &&
        !/^#{1,6}\s+/u.test(block) &&
        !/^---+\s*$/u.test(block),
    );
}

function extractTopLevelHeadings(markdown: string): readonly string[] {
  const body = stripFrontmatterBlock(markdown);
  const headings: string[] = [];
  for (const line of body.split(/\r?\n/u)) {
    const match = /^#{1,2}\s+(.+?)\s*$/u.exec(line);
    if (match?.[1]) {
      headings.push(match[1].trim());
    }
  }
  return headings;
}

function extractFrontmatterBlock(markdown: string): string {
  const match = FRONTMATTER_BLOCK_RE.exec(markdown.trim());
  return match?.[1] ?? "";
}

function parseFrontmatterInvariantsMap(markdown: string): Readonly<Record<string, string>> {
  const block = extractFrontmatterBlock(markdown);
  if (block.length === 0) {
    return {};
  }
  const lines = block.split(/\r?\n/u);
  const invariants: Record<string, string> = {};
  let inInvariants = false;
  for (const line of lines) {
    if (/^invariants\s*:\s*$/u.test(line)) {
      inInvariants = true;
      continue;
    }
    if (inInvariants) {
      if (/^\s+/u.test(line)) {
        const kv = /^\s+([a-zA-Z0-9_-]+)\s*:\s*(.+?)\s*$/u.exec(line);
        if (kv?.[1] && kv[2]) {
          invariants[kv[1]] = kv[2].replace(/^['"]|['"]$/gu, "");
        }
        continue;
      }
      if (line.trim().length > 0) {
        inInvariants = false;
      }
    }
  }
  return invariants;
}

function formatPropertyToken(raw: string): string {
  const cleaned = raw.trim().replace(/[-_]+/gu, " ");
  if (cleaned.length === 0) {
    return raw;
  }
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function computeFrontmatterPropertyDeltas(
  currentMarkdown: string | null | undefined,
  proposedMarkdown: string,
): readonly ProposalPropertyDelta[] {
  if (!currentMarkdown || currentMarkdown.trim().length === 0) {
    return [];
  }
  const beforeFm = parseSimpleFrontmatterScalars(currentMarkdown);
  const afterFm = parseSimpleFrontmatterScalars(proposedMarkdown);
  const deltas: ProposalPropertyDelta[] = [];

  if (beforeFm.status && afterFm.status && beforeFm.status !== afterFm.status) {
    const before = formatPropertyToken(beforeFm.status);
    const after = formatPropertyToken(afterFm.status);
    deltas.push({
      key: "status",
      label: "Status",
      before,
      after,
      formatted: `Status: ${before} → ${after}`,
    });
  }
  if (beforeFm.delivery !== afterFm.delivery && (beforeFm.delivery || afterFm.delivery)) {
    const before = beforeFm.delivery ? formatPropertyToken(beforeFm.delivery) : "Unset";
    const after = afterFm.delivery ? formatPropertyToken(afterFm.delivery) : "Unset";
    deltas.push({
      key: "delivery",
      label: "Delivery",
      before,
      after,
      formatted: `Delivery: ${before} → ${after}`,
    });
  }
  if (beforeFm.type && afterFm.type && beforeFm.type !== afterFm.type) {
    const before = formatPropertyToken(beforeFm.type);
    const after = formatPropertyToken(afterFm.type);
    deltas.push({
      key: "type",
      label: "Type",
      before,
      after,
      formatted: `Type: ${before} → ${after}`,
    });
  }

  const beforeInv = parseFrontmatterInvariantsMap(currentMarkdown);
  const afterInv = parseFrontmatterInvariantsMap(proposedMarkdown);
  for (const key of Object.keys(afterInv)) {
    if (key in beforeInv && beforeInv[key] !== afterInv[key]) {
      const label = formatPropertyToken(key);
      deltas.push({
        key,
        label,
        before: beforeInv[key]!,
        after: afterInv[key]!,
        formatted: `${label}: ${beforeInv[key]} → ${afterInv[key]}`,
      });
    }
  }
  return deltas;
}

/**
 * Computes deterministic body-line deletion ratio, removed headings/paragraphs, and property
 * deltas between `currentMarkdown` and `proposedMarkdown` (`D019` §4, `D020` §1 & §3).
 */
export function computeProposalMarkdownDiffMetrics(
  currentMarkdown: string | null | undefined,
  proposedMarkdown: string,
): ProposalMarkdownDiffMetrics {
  if (!currentMarkdown || currentMarkdown.trim().length === 0) {
    return {
      beforeBodyLineCount: 0,
      deletedBodyLineCount: 0,
      deletionRatio: 0,
      removedHeadings: [],
      removedParagraphCount: 0,
      hasPureParagraphDeletion: false,
      propertyDeltas: [],
    };
  }

  const toLines = (md: string): readonly string[] =>
    stripFrontmatterBlock(md)
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

  const beforeLines = toLines(currentMarkdown);
  const afterLines = toLines(proposedMarkdown);

  const afterLineCounts = new Map<string, number>();
  for (const line of afterLines) {
    afterLineCounts.set(line, (afterLineCounts.get(line) ?? 0) + 1);
  }
  let deletedBodyLineCount = 0;
  for (const line of beforeLines) {
    const remaining = afterLineCounts.get(line) ?? 0;
    if (remaining > 0) {
      afterLineCounts.set(line, remaining - 1);
    } else {
      deletedBodyLineCount += 1;
    }
  }

  const beforeBodyLineCount = beforeLines.length;
  const deletionRatio =
    beforeBodyLineCount === 0 ? 0 : deletedBodyLineCount / beforeBodyLineCount;

  const afterHeadingSet = new Set(
    extractTopLevelHeadings(proposedMarkdown).map((heading) => heading.toLowerCase()),
  );
  const removedHeadings = extractTopLevelHeadings(currentMarkdown).filter(
    (heading) => !afterHeadingSet.has(heading.toLowerCase()),
  );

  const beforeBlocks = extractBodyParagraphBlocks(currentMarkdown);
  const afterBlocks = extractBodyParagraphBlocks(proposedMarkdown);
  const afterBlockCounts = new Map<string, number>();
  for (const block of afterBlocks) {
    afterBlockCounts.set(block, (afterBlockCounts.get(block) ?? 0) + 1);
  }
  const unmatchedBefore: string[] = [];
  for (const block of beforeBlocks) {
    const remaining = afterBlockCounts.get(block) ?? 0;
    if (remaining > 0) {
      afterBlockCounts.set(block, remaining - 1);
    } else {
      unmatchedBefore.push(block);
    }
  }
  let unmatchedAfterCount = 0;
  for (const remaining of afterBlockCounts.values()) {
    unmatchedAfterCount += remaining;
  }
  const removedParagraphCount = Math.max(0, unmatchedBefore.length - unmatchedAfterCount);

  return {
    beforeBodyLineCount,
    deletedBodyLineCount,
    deletionRatio,
    removedHeadings,
    removedParagraphCount,
    hasPureParagraphDeletion: removedParagraphCount > 0,
    propertyDeltas: computeFrontmatterPropertyDeltas(currentMarkdown, proposedMarkdown),
  };
}

const KNOWN_AREA_LABELS: Readonly<Record<string, string>> = {
  "packages/core": "Core engine",
  "packages/runtime": "Runtime",
  "packages/ui": "UI",
  "packages/mcp": "MCP server",
  "packages/cli": "CLI",
  "packages/vscode": "VS Code extension",
  "packages/dsh-plugin": "DSH plugin",
  wiki: "Wiki docs",
  scripts: "Scripts",
  "dsh-web-gui": "Web UI",
  "ui-architecture": "UI architecture",
  "context-management": "Context engine",
  "automation-metabolism": "Sweeper",
};

/**
 * Translates a `<namespace>:<pattern>` selector into a plain human area name rather than dumping
 * raw `path:` globs into Inbox briefs (`D020` §1).
 */
export function formatHumanScopeArea(scope: ScopeSelector): string {
  const colonIdx = scope.indexOf(":");
  const ns = colonIdx > 0 ? scope.slice(0, colonIdx) : "";
  const pattern = (colonIdx > 0 ? scope.slice(colonIdx + 1) : scope).trim();

  if (ns === "path") {
    const clean = pattern
      .replace(/^\.?\//u, "")
      .replace(/\/\*\*$/u, "")
      .replace(/\/\*$/u, "")
      .replace(/^\*\*\/?$/u, "");
    if (clean.length === 0) {
      return "Repository";
    }
    const lowerClean = clean.toLowerCase();
    for (const [prefix, label] of Object.entries(KNOWN_AREA_LABELS)) {
      if (lowerClean === prefix || lowerClean.startsWith(`${prefix}/`)) {
        return label;
      }
    }
    const segments = clean.split("/").filter((seg) => seg.length > 0 && seg !== "*" && seg !== "**");
    const last = segments[segments.length - 1] ?? clean;
    const words = last.replace(/\.[a-z0-9]+$/iu, "").replace(/[-_]+/gu, " ").trim();
    return words.length > 0 ? words.charAt(0).toUpperCase() + words.slice(1) : clean;
  }

  const known = KNOWN_AREA_LABELS[pattern.toLowerCase()];
  if (known !== undefined) {
    return known;
  }
  const words = pattern.replace(/[-_]+/gu, " ").trim();
  return words.length > 0 ? words.charAt(0).toUpperCase() + words.slice(1) : pattern;
}

function formatRelativeAgeShort(createdAt: string, nowIso: string): string | null {
  const createdMs = Date.parse(createdAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs)) {
    return null;
  }
  const deltaMin = Math.max(0, Math.floor((nowMs - createdMs) / 60_000));
  if (deltaMin < 1) {
    return "Just now";
  }
  if (deltaMin < 60) {
    return `${deltaMin}m ago`;
  }
  const deltaHours = Math.floor(deltaMin / 60);
  if (deltaHours < 24) {
    return `${deltaHours}h ago`;
  }
  const deltaDays = Math.floor(deltaHours / 24);
  if (deltaDays === 1) {
    return "Yesterday";
  }
  return `${deltaDays}d ago`;
}

/**
 * Formats a calm plain-English origin attribution (`From chat`, `Sweeper`, `Shared backup`,
 * `Setup`, `Your edit`) aligned with `D020` §1 & §4.
 */
export function formatBriefOriginLabel(
  producerId: string | undefined | null,
  options?: {
    readonly isTeamConflict?: boolean;
    readonly userDirectedQuote?: string | null;
    readonly createdAt?: string | null;
    readonly nowIso?: string | null;
  },
): string {
  const normalized = (producerId ?? "").trim().toLowerCase();
  let base: string;
  if (
    options?.isTeamConflict === true ||
    normalized.includes("sync") ||
    normalized.includes("backup")
  ) {
    base = "Shared backup";
  } else if (
    normalized.includes("sweeper") ||
    normalized.includes("harvester") ||
    normalized.includes("gardener")
  ) {
    base = "Sweeper";
  } else if (normalized.includes("onboarding")) {
    base = "Setup";
  } else if (
    normalized === "human" ||
    normalized === "atlas-editor" ||
    normalized === "wikiweb-atlas"
  ) {
    base = "Your edit";
  } else if (
    (typeof options?.userDirectedQuote === "string" && options.userDirectedQuote.trim().length > 0) ||
    normalized.startsWith("dsh-session") ||
    normalized.includes("session") ||
    normalized === "wikiwiz_capture" ||
    normalized === "claude-code" ||
    normalized === "cursor" ||
    normalized === "codex" ||
    normalized === "antigravity" ||
    normalized === "mcp"
  ) {
    base = "From chat";
  } else if (normalized === "cli") {
    base = "CLI";
  } else {
    base = "Draft";
  }

  if (options?.createdAt && options?.nowIso) {
    const age = formatRelativeAgeShort(options.createdAt, options.nowIso);
    if (age !== null) {
      return `${base} · ${age}`;
    }
  }
  return base;
}

function proposedMarkdownSignalsContradiction(markdown: string): boolean {
  const frontmatter = extractFrontmatterBlock(markdown);
  if (frontmatter.length === 0) {
    return false;
  }
  return CONTRADICTS_LINK_RE.test(frontmatter) || NEEDS_REVIEW_TRUE_RE.test(frontmatter);
}

/**
 * Resolves the single semantic reason pill for a `ProposalBriefV2` card (`D020` §1).
 */
export function resolveProposalReasonPill(input: {
  readonly operation: ProposalOperation;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly supersedesNodeId?: string | null;
  readonly proposedMarkdown: string;
  readonly userDirectedQuote?: string | null;
  readonly transcriptVerified?: boolean | null;
  readonly isTeamConflict?: boolean;
  readonly deletionRatio?: number;
}): ProposalReasonPill {
  if (input.isTeamConflict === true) {
    return "team-conflict";
  }
  if (input.operation === "archive-node" || input.candidateEpistemicStatus === "archived") {
    return "deletion";
  }
  if (
    input.operation === "flag-needs-review" ||
    proposedMarkdownSignalsContradiction(input.proposedMarkdown)
  ) {
    return "conflict";
  }
  if (
    typeof input.userDirectedQuote === "string" &&
    input.userDirectedQuote.trim().length > 0 &&
    input.transcriptVerified !== true
  ) {
    return "needs-quick-ok";
  }
  if ((input.deletionRatio ?? 0) > AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO) {
    return "large-rewrite";
  }
  if (
    input.operation === "supersede-node" ||
    (typeof input.supersedesNodeId === "string" && input.supersedesNodeId.trim().length > 0)
  ) {
    return "supersedes";
  }
  if (input.operation === "create-node") {
    if (
      input.candidateNodeType === "decision" ||
      input.candidateNodeType === "principle" ||
      input.candidateNodeType === "vision" ||
      input.candidateNodeType === "non-goal"
    ) {
      return "new-decision";
    }
    if (
      input.candidateNodeType === "landmine" ||
      input.candidateNodeType === "killed-approach"
    ) {
      return "new-guardrail";
    }
  }
  if (input.candidateNodeType === "strategic-bet") {
    return "plan-update";
  }
  if (input.candidateNodeType === "spec" || input.candidateNodeType === "architecture") {
    return "spec-update";
  }
  return "rule-update";
}

function splitCompleteSentences(text: string): readonly string[] {
  const trimmedInput = text.trim();
  if (trimmedInput.length === 0) {
    return [];
  }
  const boundaryPattern = /(?:[.!?।॥؟]+['")\]”’]*(?=\s+|$)|[。！？]+['")\]”’」』】]*)/gu;
  const sentences: string[] = [];
  let startIndex = 0;
  for (const match of trimmedInput.matchAll(boundaryPattern)) {
    const matchIndex = match.index ?? 0;
    const endIndex = matchIndex + match[0].length;
    const part = trimmedInput.slice(startIndex, endIndex).trim();
    if (part.length > 0) {
      sentences.push(part);
    }
    startIndex = endIndex;
  }
  const tail = trimmedInput.slice(startIndex).trim();
  if (tail.length > 0) {
    sentences.push(tail);
  }
  return sentences;
}

function normalizeBriefV2Prose(raw: string): string {
  const withoutFooter = stripCaptureProvenanceFooter(raw);
  const cleaned = withoutFooter
    .replace(/<\/?(?:del|ins)[^>]*>/giu, "")
    .replace(/^\s*---+\s*$/gmu, "")
    .replace(/^\s*(?:>\s*)+/gmu, "")
    .replace(/^\s*#{1,6}\s+/gmu, "")
    .replace(/^\s*[-*+]\s+/gmu, "")
    .replace(/\[\[([A-Za-z0-9._-]+)\]\]/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length === 0) {
    return "";
  }
  return /[.!?。！？।॥؟]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
}

function cleanDisplayTitleForComparison(rawTitle: string): string {
  return rawTitle
    .replace(/<\/?(?:del|ins)[^>]*>/giu, "")
    .replace(/^#+\s+/u, "")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(BRIEF_REDUNDANT_TITLE_PREFIX_RE, "")
    .replace(/\s+/gu, " ")
    .trim();
}

const MAX_FIRST_SENTENCE_SOLO_CHARS = 180;
const MAX_TWO_SENTENCE_SUMMARY_CHARS = 280;

function boundCompleteSentences(text: string): string {
  const sentences = splitCompleteSentences(text);
  if (sentences.length <= 1) {
    return sentences[0] ?? text;
  }
  const first = sentences[0]!;
  if (first.length >= MAX_FIRST_SENTENCE_SOLO_CHARS) {
    return first;
  }
  const combined = `${first} ${sentences[1]!}`;
  if (combined.length > MAX_TWO_SENTENCE_SUMMARY_CHARS) {
    return first;
  }
  return combined;
}

function buildCompactBriefV2Summary(input: BuildProposalBriefV2Input): string {
  const rawTitle =
    input.targetTitle && input.targetTitle.trim().length > 0
      ? input.targetTitle.trim()
      : extractLeadTitleFromMarkdown(input.proposedMarkdown);
  const cleanTitle = cleanDisplayTitleForComparison(rawTitle) || input.targetNodeId;

  const explicitSummary = normalizeBriefV2Prose(
    (input.summary ?? "").replace(REDUNDANT_MECHANICAL_LEAD_RE, "").trim(),
  );
  if (
    explicitSummary.length > 0 &&
    explicitSummary.toLowerCase() !== `${cleanTitle.toLowerCase()}.`
  ) {
    return boundCompleteSentences(explicitSummary);
  }

  const rationale = normalizeBriefV2Prose(
    (input.rationale ?? "").replace(REDUNDANT_MECHANICAL_LEAD_RE, "").trim(),
  );
  if (rationale.length > 0 && rationale.toLowerCase() !== `${cleanTitle.toLowerCase()}.`) {
    return boundCompleteSentences(rationale);
  }

  const bodyLead = normalizeBriefV2Prose(extractFirstBodyParagraph(input.proposedMarkdown));
  if (bodyLead.length > 0) {
    return boundCompleteSentences(bodyLead);
  }

  if (input.operation === "archive-node" || input.candidateEpistemicStatus === "archived") {
    return "Retires this document now that its scope is no longer active.";
  }
  if (input.operation === "flag-needs-review") {
    return "Flags a mismatch between this document and recent project changes.";
  }
  return `Updates "${cleanTitle}".`;
}

function buildBriefV2ImpactLines(
  input: BuildProposalBriefV2Input,
  metrics: ProposalMarkdownDiffMetrics,
  reasonPill: ProposalReasonPill,
): readonly string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (raw: string): void => {
    const cleaned = stripCaptureProvenanceFooter(raw).replace(/\s+/gu, " ").trim();
    if (cleaned.length === 0) {
      return;
    }
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      lines.push(cleaned);
    }
  };

  // 1. Agent-authored downstream consequences (up to 2 crisp points).
  if (Array.isArray(input.implications)) {
    for (const point of input.implications.slice(0, 2)) {
      if (typeof point === "string") {
        pushUnique(point);
      }
    }
  }

  // 2. Replaced document.
  if (typeof input.supersedesNodeId === "string" && input.supersedesNodeId.trim().length > 0) {
    const replaced = input.supersededTitle?.trim() || input.supersedesNodeId.trim();
    pushUnique(`Replaces ${replaced}`);
  }

  // 3. Grounded inbound / affected linked docs.
  const inboundTitles = (input.inboundLinkedTitles ?? [])
    .map((title) => title.trim())
    .filter((title) => title.length > 0);
  const inboundCount = Math.max(inboundTitles.length, input.inboundLinkedCount ?? 0);
  if (inboundCount > 0) {
    const preview =
      inboundTitles.length > 0
        ? `: ${inboundTitles.slice(0, 3).join(", ")}${inboundCount > 3 ? ` (+${inboundCount - 3})` : ""}`
        : "";
    if (input.operation === "archive-node" || input.candidateEpistemicStatus === "archived") {
      pushUnique(`Still linked by ${inboundCount} ${inboundCount === 1 ? "doc" : "docs"}${preview}`);
    } else {
      pushUnique(`Affects ${inboundCount} linked ${inboundCount === 1 ? "doc" : "docs"}${preview}`);
    }
  }

  // 4. Concrete frontmatter property deltas.
  for (const delta of metrics.propertyDeltas.slice(0, 3)) {
    pushUnique(delta.formatted);
  }

  // 5. Plain-English guardrail coverage area names (never raw `path:**` globs).
  if (
    (input.candidateNodeType === "landmine" || input.candidateNodeType === "killed-approach") &&
    Array.isArray(input.scopes) &&
    input.scopes.length > 0
  ) {
    const areaNames: string[] = [];
    for (const scope of input.scopes) {
      const area = formatHumanScopeArea(scope);
      if (area !== "Repository" && !areaNames.includes(area)) {
        areaNames.push(area);
      }
    }
    if (areaNames.length > 0) {
      pushUnique(`Checks edits in ${areaNames.slice(0, 3).join(", ")}`);
    }
  }

  // 6. D019 blast-radius & quote-verification facts.
  if (metrics.deletionRatio > AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO) {
    const pct = Math.round(metrics.deletionRatio * 100);
    pushUnique(`Removes ${pct}% of this doc — held for your check`);
  } else if (metrics.removedHeadings.length > 0) {
    pushUnique(`Removes section "${metrics.removedHeadings[0]}" — held for your check`);
  }

  if (typeof input.escalationNote === "string" && input.escalationNote.trim().length > 0) {
    pushUnique(input.escalationNote.trim());
  } else if (reasonPill === "needs-quick-ok") {
    pushUnique("Host cannot verify chat quotes automatically for core decisions");
  }

  return lines;
}

/**
 * Builds the `D020` compact 1-pill + 2-part implication-first `ProposalBriefV2`:
 * - 1 semantic `reasonPill` + calm `originLabel`
 * - Part 1: `summary` (1–2 complete plain-English sentences, never truncated mid-sentence)
 * - Part 2: `impactLines` (real graph/diff consequences; strictly `[]` when empty, zero filler)
 */
export function buildProposalBriefV2(input: BuildProposalBriefV2Input): ProposalBriefV2 {
  const metrics = computeProposalMarkdownDiffMetrics(
    input.currentMarkdown,
    input.proposedMarkdown,
  );
  const reasonPill = resolveProposalReasonPill({
    operation: input.operation,
    candidateNodeType: input.candidateNodeType,
    candidateEpistemicStatus: input.candidateEpistemicStatus,
    ...(input.supersedesNodeId !== undefined ? { supersedesNodeId: input.supersedesNodeId } : {}),
    proposedMarkdown: input.proposedMarkdown,
    ...(input.userDirectedQuote !== undefined
      ? { userDirectedQuote: input.userDirectedQuote }
      : {}),
    ...(input.transcriptVerified !== undefined
      ? { transcriptVerified: input.transcriptVerified }
      : {}),
    ...(input.isTeamConflict !== undefined ? { isTeamConflict: input.isTeamConflict } : {}),
    deletionRatio: metrics.deletionRatio,
  });

  const originLabel = formatBriefOriginLabel(input.producerId, {
    ...(input.isTeamConflict !== undefined ? { isTeamConflict: input.isTeamConflict } : {}),
    ...(input.userDirectedQuote !== undefined
      ? { userDirectedQuote: input.userDirectedQuote }
      : {}),
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
    ...(input.nowIso !== undefined ? { nowIso: input.nowIso } : {}),
  });

  const summary = buildCompactBriefV2Summary(input);
  const impactLines = buildBriefV2ImpactLines(input, metrics, reasonPill);

  const defaultComparisonMode: ProposalBriefV2ComparisonMode =
    metrics.deletionRatio > AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO ||
    metrics.hasPureParagraphDeletion ||
    input.operation === "archive-node" ||
    input.candidateEpistemicStatus === "archived" ||
    reasonPill === "conflict" ||
    reasonPill === "team-conflict" ||
    reasonPill === "large-rewrite" ||
    reasonPill === "deletion"
      ? "before-after"
      : "proposed";

  const trimmedQuote =
    typeof input.userDirectedQuote === "string" && input.userDirectedQuote.trim().length > 0
      ? input.userDirectedQuote.trim()
      : undefined;

  return {
    reasonPill,
    originLabel,
    summary,
    impactLines,
    defaultComparisonMode,
    groupKey: input.targetNodeId.trim() || "proposal",
    ...(trimmedQuote !== undefined ? { userDirectedQuote: trimmedQuote } : {}),
    ...(metrics.deletionRatio > 0
      ? { deletionRatio: Number(metrics.deletionRatio.toFixed(4)) }
      : {}),
    ...(metrics.removedParagraphCount > 0
      ? { removedParagraphCount: metrics.removedParagraphCount }
      : {}),
    ...(input.autoMergedSectionCount !== undefined && input.autoMergedSectionCount > 0
      ? { autoMergedSectionCount: input.autoMergedSectionCount }
      : {}),
  };
}

/**
 * Hydrates `ProposalBriefV2` for a staged `StagedProposalRecord` using the current canonical
 * target node and optional inbound graph context (`D020`).
 */
export function buildProposalBriefV2ForRecord(
  proposal: StagedProposalRecord,
  target: WikiNode | null,
  context: ProposalBriefV2RecordContext = {},
): ProposalBriefV2 {
  return buildProposalBriefV2({
    operation: proposal.operation,
    candidateNodeType: proposal.candidateNodeType,
    candidateEpistemicStatus: proposal.candidateEpistemicStatus,
    targetNodeId: proposal.targetNodeId,
    ...(target !== null ? { targetTitle: target.title } : {}),
    targetNodeExists: target !== null,
    ...(proposal.supersedesNodeId != null ? { supersedesNodeId: proposal.supersedesNodeId } : {}),
    ...(context.supersededTitle !== undefined ? { supersededTitle: context.supersededTitle } : {}),
    producerId: proposal.producerId,
    ...(proposal.summary !== undefined ? { summary: proposal.summary } : {}),
    rationale: proposal.rationale,
    ...(proposal.implications !== undefined ? { implications: proposal.implications } : {}),
    proposedMarkdown: proposal.proposedMarkdown,
    currentMarkdown: target?.rawMarkdown ?? null,
    scopes: proposal.scopes,
    provenanceRefs: proposal.provenanceRefs,
    createdAt: proposal.createdAt,
    ...(context.nowIso !== undefined ? { nowIso: context.nowIso } : {}),
    ...(context.inboundLinkedTitles !== undefined
      ? { inboundLinkedTitles: context.inboundLinkedTitles }
      : {}),
    ...(context.inboundLinkedCount !== undefined
      ? { inboundLinkedCount: context.inboundLinkedCount }
      : {}),
    ...(proposal.userDirectedQuote !== undefined
      ? { userDirectedQuote: proposal.userDirectedQuote }
      : {}),
    ...(proposal.transcriptVerified !== undefined
      ? { transcriptVerified: proposal.transcriptVerified }
      : {}),
    ...(proposal.approvalCategory !== undefined
      ? { approvalCategory: proposal.approvalCategory }
      : {}),
    ...(context.isTeamConflict !== undefined ? { isTeamConflict: context.isTeamConflict } : {}),
    ...(context.autoMergedSectionCount !== undefined
      ? { autoMergedSectionCount: context.autoMergedSectionCount }
      : {}),
    ...(context.escalationNote !== undefined ? { escalationNote: context.escalationNote } : {}),
  });
}
