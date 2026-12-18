/**
 * Deterministic rule-based candidate-learning synthesizer for the Speed 1 Daily `Economy`
 * Harvester (`WOS-18`).
 *
 * Source of truth:
 * - `wiki/specs/spec-context-compiler-and-metabolism.md` §2 (Speed 1)
 * - `wiki/playbooks/playbook-session-and-receipt-harvesting.md` §1–§2
 * - `packages/core/src/contracts/metabolism.ts` (`HarvesterSynthesizerContract`)
 *
 * The synthesizer is deliberately **offline and model-free**: every emitted
 * `ProposalSubmission` derives from a concrete `provenanceRef` (work-ref, escalation comment,
 * `dsh://session/*`, `git://commit/*`, or `wiki://node`) and a fixed cue table, so repeated runs
 * over the same inputs produce byte-identical candidates (`deterministic-rules-v1`). Scheduled
 * DSH sessions can inject an `Economy`-tier model callback through `HarvesterSynthesizerContract`
 * instead; this implementation is the always-available fallback.
 *
 * Hard governance boundaries (`D003`):
 * - Every created candidate is staged with `candidateEpistemicStatus: "exploratory"`; nothing here
 *   writes `active-truth` / `ratified-decision`. `patch-node` candidates mirror the existing node's
 *   own status so human ratification stays the only promotion path.
 * - Candidates are dropped when they collide with an existing `wiki/` node id/path/title or with a
 *   pending `staging.sqlite` proposal, then capped at the playbook proposal band.
 */

import {
  DAILY_HARVESTER_PRODUCER_ID,
  DAILY_HARVESTER_TARGET_PROPOSAL_BAND,
} from "../contracts/index.js";
import type {
  ContextMissRecord,
  DefensiveCommentExcerpt,
  HarvesterInputBundle,
  HarvesterSynthesisContext,
  HarvesterSynthesizerContract,
  NodeType,
  ProposalOperation,
  ProposalSubmission,
  ProvenanceRef,
  ScopeSelector,
  WikiNode,
} from "../contracts/index.js";
import {
  evaluateDefensiveCommentHygiene,
  formatHumanProvenanceBullet,
  isTestOrFixturePath,
  stripCommentPrefixes,
} from "./hygiene.js";
import { detectStructuralDocStaleness } from "./structural-staleness.js";

/** Stable identifier recorded in proposal rationale/metadata (`producerId` stays `daily-harvester`). */
export const DAILY_HARVESTER_SYNTHESIZER_ID = "deterministic-rules-v1";

/** Cognitive posture reported on every proposal (`ProposalProducerTier`). */
export const DAILY_HARVESTER_PRODUCER_TIER = "economy" as const;

/** Maximum characters kept for one quoted evidence excerpt. */
const MAX_EXCERPT_CHARS = 280;

/** Maximum characters kept for a generated node title. */
const MAX_TITLE_CHARS = 90;

/** Maximum characters kept for the slug component of a generated node id. */
const MAX_ID_SLUG_CHARS = 48;

/** Maximum provenance refs attached to one candidate (Inbox readability bound). */
const MAX_PROVENANCE_REFS = 12;

/** Maximum governed scopes attached to one candidate. */
const MAX_SCOPES = 3;

/**
 * Impact ordering from `playbook-session-and-receipt-harvesting` §2: unresolved escalations and
 * cross-session landmines outrank defensive comments, which outrank `delivery` reconciliations.
 *
 * Sprint 4 (`D007`, `WOS-45`) inserts two conversation-derived tiers: explicit human rulings
 * (`humanDecision`, 15) outrank low-level tool errors (`crossSessionToolError`, 20), and repeated
 * context misses on an uncovered scope (`contextMissCoverage`, 18) are drafted automatically
 * instead of being left for a human to hand-author.
 */
const PRIORITY = {
  escalation: 10,
  humanDecision: 15,
  contextMissCoverage: 18,
  crossSessionToolError: 20,
  structuralDocStaleness: 22,
  defensiveComment: 30,
  deliveryReconciliation: 40,
} as const;

/** Node types this deterministic extractor is allowed to propose. */
type CandidateNodeType = Extract<NodeType, "landmine" | "env-fact" | "killed-approach" | "spec">;

/**
 * Cues that one human `user/message` turn states a durable design ruling, preference, or explicit
 * constraint worth carrying into `wiki/` (`D007`). Deliberately narrow: conversational moves
 * (`"continue"`, `"sounds good"`) and task kicks (`"Let's start WOS-45"`) must not become nodes.
 */
const HUMAN_RULING_PATTERN =
  /\b(?:let'?s\s+(?:use|keep|remove|drop|rename|call|make|avoid|not)\b|we\s+should\s+(?:never|always|use|keep|remove|avoid)\b|i\s+(?:want|prefer|don'?t\s+want)\b|instead\s+of\b|rather\s+than\b|do\s+not\s+use\b|never\s+use\b|always\s+use\b|must\s+not\b|should\s+never\b|the\s+rule\s+is\b|decided\s+to\b)/iu;

/** Minimum stripped human-turn length before the ruling cue is trusted (filters "let's go"). */
const MIN_HUMAN_RULING_CHARS = 48;

/** Maximum human-ruling candidates emitted per run so the playbook band stays reviewable. */
const MAX_HUMAN_DECISION_CANDIDATES = 3;

/** Maximum context-miss coverage candidates emitted per run. */
const MAX_CONTEXT_MISS_CANDIDATES = 4;

/** Maximum structural doc-staleness flags emitted per run (inside the playbook proposal band). */
const MAX_STRUCTURAL_DOC_CANDIDATES = 3;

/** Minimum unresolved misses on one uncovered scope before the Harvester drafts a coverage note. */
export const MIN_CONTEXT_MISS_CLUSTER_SIZE = 2;

/** Canonical directory per node type (matches the existing `wiki/` layer layout). */
const NODE_TYPE_DIRECTORY: Readonly<Record<CandidateNodeType, string>> = {
  landmine: "wiki/landmines",
  "env-fact": "wiki/env-facts",
  "killed-approach": "wiki/killed-approaches",
  spec: "wiki/specs",
};

/** Cues that a captured signal is a falsified implementation dead end. */
const KILLED_APPROACH_PATTERN =
  /\b(?:killed[- ]approach|dead[- ]end|abandon(?:ed|ing|s)?\s+(?:the|this|that)\s+approach|ruled\s+out|do\s+not\s+re-?attempt)\b/iu;

/**
 * Cues that a signal is really a host/toolchain fact rather than an architectural trap.
 *
 * Deliberately conservative: bare runtime names (`zstd`, `node:zlib`, …) appear inside ordinary
 * file paths (e.g. `zstd-frames.ts`) and must not reclassify an architectural landmine.
 */
const ENV_FACT_PATTERN =
  /\b(?:ENOENT|EACCES|EPERM|ENOTDIR|ENOSPC|EMFILE|permission\s+denied|not\s+found|unsupported|toolchain|version\s+mismatch|engines?|postinstall|build\s+script|platform-specific)\b/iu;

/** Locates the marker that prefixes circuit-breaker escalations. */
const ESCALATION_MARKER_PATTERN = /\[NEEDS\s+FRONTIER\]/iu;

/**
 * A genuine escalation *body* starts with the marker (optionally after a JSON quote/backtick
 * wrapper) and states a concrete blocker. Agent/instruction text that merely mentions
 * `[NEEDS FRONTIER]` mid-sentence (e.g. `AGENTS.md`, specs, tool results reading those files) is
 * rejected instead of being staged as a bogus card.
 */
const ESCALATION_BODY_PATTERN =
  /^["'`\\\s]*\[NEEDS\s+FRONTIER\][\s:'"–—-]*(?<body>[\s\S]*)$/iu;

/** Minimum meaningful escalation body length (filters stray marker-only fragments). */
const MIN_ESCALATION_BODY_CHARS = 20;

/** Workspace-relative path tokens worth quoting as evidence (`packages/core/...`, `wiki/...`). */
const WORKSPACE_PATH_PATTERN =
  /\b((?:packages|apps|wiki|Scripts|\.wikiwiz)(?:\/[A-Za-z0-9._@+~-]+)+)/gu;

/** Explicit tracker URIs, e.g. `linear://P-WOS-17`. */
const WORK_REF_URI_PATTERN = /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[A-Za-z0-9._~/-]*(?:WOS|WIZ)-\d+\b/gu;

/** Bare tracker identifiers, e.g. `WOS-18` or `P-WOS-17`. */
const BARE_WORK_REF_PATTERN = /\b(?:P-)?(?:WOS|WIZ)-\d+\b/gu;

/** Short or full Git commit SHAs quoted inside receipt/escalation text. */
const COMMIT_SHA_PATTERN = /\b[0-9a-f]{7,40}\b/gu;

/** Everything a candidate must clear before it may be staged. */
interface LearnedCandidate {
  /** Lower number stages first (`playbook-session-and-receipt-harvesting` §2 priority order). */
  readonly priority: number;
  /** Normalized signal identity used to coalesce parallel sessions hitting the same trap. */
  readonly dedupeKey: string;
  /** Normalized candidate title, compared against canonical node/pending-proposal titles. */
  readonly titleKey: string;
  /** Submission payload; provenance refs are merged onto this draft when candidates coalesce. */
  submission: ProposalSubmission;
  /** Number of distinct contributing sessions/commits that produced this signal. */
  sources: number;
}

/** One line of rendered evidence. */
interface EvidenceLine {
  readonly uri: string;
  readonly kind: ProvenanceRef["kind"];
  readonly excerpt?: string;
}

/** Inputs for rendering a complete, ratifiable `create-node` Markdown document. */
interface CreateNodeDraft {
  readonly id: string;
  readonly type: CandidateNodeType;
  readonly title: string;
  readonly observation: string;
  readonly evidence: readonly EvidenceLine[];
  readonly guardrail: string;
  readonly scopes: readonly ScopeSelector[];
  readonly trackedBy: readonly string[];
  readonly derivesFrom: readonly string[];
  readonly sourceCount: number;
}

/* -------------------------------------------------------------------------------------------- */
/* Deterministic text helpers (exported for focused unit tests)                                   */
/* -------------------------------------------------------------------------------------------- */

/** Lowercases, strips YAML-hostile characters, and hyphenates text into a node-id slug. */
export function slugifyNodeId(text: string, maxLength = MAX_ID_SLUG_CHARS): string {
  const slug = text
    .toLowerCase()
    .replace(/`/gu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, maxLength)
    .replace(/-+$/u, "");
  return slug;
}

/** Collapses a signal excerpt into a stable identity key for cross-session coalescing. */
export function normalizeSignalKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/`/gu, "")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .slice(0, 200);
}

/** Truncates free text to a single-line, quote-safe excerpt. */
export function excerptOf(text: string, maxLength = MAX_EXCERPT_CHARS): string {
  const collapsed = text
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(" ")
    .replace(/\s+/gu, " ")
    .replace(/[`|]/gu, "'")
    .trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  const clipped = collapsed.slice(0, maxLength);
  const lastStop = Math.max(clipped.lastIndexOf(". "), clipped.lastIndexOf("; "));
  if (lastStop >= 36) {
    return clipped.slice(0, lastStop + 1).trim();
  }
  const lastClause = Math.max(clipped.lastIndexOf(": "), clipped.lastIndexOf(", "));
  if (lastClause >= 36) {
    return clipped.slice(0, lastClause).trim();
  }
  const lastSpace = clipped.lastIndexOf(" ");
  return (lastSpace >= 24 ? clipped.slice(0, lastSpace) : clipped)
    .replace(/[,;:\s]+$/u, "")
    .trim();
}

/** Derives a human-readable node title from a signal excerpt. */
export function titleFromSignal(text: string, maxLength = MAX_TITLE_CHARS): string {
  const stripped = stripCommentPrefixes(text);
  const excerpt = excerptOf(stripped.length > 0 ? stripped : text, maxLength);
  return excerpt.length > 0 ? excerpt : "Unnamed harvested signal";
}

/**
 * Extracts the concrete body of a genuine `[NEEDS FRONTIER]` escalation string.
 *
 * Returns `null` when the marker is merely mentioned mid-text (documentation, spec snippets, tool
 * output reading `AGENTS.md`) or when the trailing body carries no actionable detail.
 */
export function extractEscalationBody(text: string): string | null {
  const match = ESCALATION_BODY_PATTERN.exec(text.trimStart());
  if (match === null) {
    return null;
  }
  const body = (match.groups?.["body"] ?? "").replace(/\\n/gu, "\n").trim();
  return body.length >= MIN_ESCALATION_BODY_CHARS ? body : null;
}

/** Returns `true` when the signal looks like a falsified implementation dead end. */
export function looksLikeKilledApproach(text: string): boolean {
  return KILLED_APPROACH_PATTERN.test(text);
}

/** Returns `true` when the signal looks like a host/toolchain fact. */
export function looksLikeEnvFact(text: string): boolean {
  return ENV_FACT_PATTERN.test(text);
}

/** Picks the candidate node type for an unstructured signal. */
export function classifySignalNodeType(text: string): CandidateNodeType {
  if (looksLikeKilledApproach(text)) {
    return "killed-approach";
  }
  if (looksLikeEnvFact(text)) {
    return "env-fact";
  }
  return "landmine";
}

/** Extracts deduplicated workspace-relative paths mentioned in free text. */
export function extractWorkspacePaths(text: string, limit = 8): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(WORKSPACE_PATH_PATTERN)) {
    const raw = (match[1] ?? "").replace(/[.,;:)\]]+$/u, "");
    if (raw.length === 0 || raw.includes("..")) {
      continue;
    }
    found.add(raw);
    if (found.size >= limit) {
      break;
    }
  }
  return [...found].sort();
}

/** Canonicalizes a bare tracker identifier into a `linear://` work-ref URI. */
export function canonicalizeWorkRef(raw: string): string {
  const trimmed = raw.trim();
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(trimmed)) {
    const withoutFragment = trimmed.replace(/#.*$/u, "");
    return withoutFragment.endsWith("/") ? withoutFragment.slice(0, -1) : withoutFragment;
  }
  const match = /\b((?:P-)?(?:WOS|WIZ)-\d+)\b/u.exec(trimmed);
  return match === null ? "" : `linear://${match[1]}`;
}

/** Extracts canonical `linear://` work refs from free text, preserving explicit URIs. */
export function extractWorkRefs(text: string, limit = 8): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(WORK_REF_URI_PATTERN)) {
    found.add(canonicalizeWorkRef(match[0]));
  }
  for (const match of text.matchAll(BARE_WORK_REF_PATTERN)) {
    found.add(canonicalizeWorkRef(match[0]));
  }
  return [...found].filter((uri) => uri.length > 0).sort().slice(0, limit);
}

/** Extracts short/full Git commit SHAs from free text (excluding bare decimal runs). */
export function extractCommitShas(text: string, limit = 4): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(COMMIT_SHA_PATTERN)) {
    const sha = match[0];
    // A bare decimal run is far more likely an id/line number than a commit SHA.
    if (/^\d+$/u.test(sha)) {
      continue;
    }
    found.add(sha);
    if (found.size >= limit) {
      break;
    }
  }
  return [...found].sort();
}

/** Maps a mentioned workspace path to a tight `path:` scope selector. */
function scopeForWorkspacePath(relativePath: string): ScopeSelector | null {
  const normalized = relativePath.replace(/\\/gu, "/").replace(/^\.\//u, "");
  if (normalized.startsWith(".wikiwiz/")) {
    return "path:.wikiwiz/**";
  }
  const directory = normalized.includes("/") ? normalized.slice(0, normalized.lastIndexOf("/")) : "";
  if (directory.length === 0) {
    return null;
  }
  // Keep the first two path segments (`packages/core/src/...` -> `packages/core/**`) so the
  // selector stays broad enough for Stage 2 scoping while remaining path-governed.
  const segments = directory.split("/");
  const anchor = segments.length > 2 ? segments.slice(0, 2).join("/") : directory;
  return `path:${anchor}/**`;
}

/** Derives up to `MAX_SCOPES` governed scopes from signal text, with a domain fallback. */
export function deriveScopesFromText(text: string): ScopeSelector[] {
  const scopes = new Set<ScopeSelector>();
  for (const path of extractWorkspacePaths(text, 6)) {
    const scope = scopeForWorkspacePath(path);
    if (scope !== null) {
      scopes.add(scope);
    }
    if (scopes.size >= MAX_SCOPES) {
      break;
    }
  }
  if (scopes.size === 0) {
    scopes.add("domain:automation-metabolism");
  }
  return [...scopes].slice(0, MAX_SCOPES);
}

/** Escapes a string as a YAML double-quoted scalar (valid YAML for every printable string). */
function yamlString(value: string): string {
  return JSON.stringify(value);
}

/** Renders a valid, human-editable Markdown node ready for Ratification Inbox preview. */
export function renderCreateNodeMarkdown(draft: CreateNodeDraft): string {
  const frontmatter: string[] = [
    "---",
    `id: ${draft.id}`,
    `type: ${draft.type}`,
    "status: exploratory",
    "owners:",
    `  - ${DAILY_HARVESTER_PRODUCER_ID}`,
    "scopes:",
    ...draft.scopes.map((scope) => `  - ${yamlString(scope)}`),
  ];
  if (draft.derivesFrom.length > 0 || draft.trackedBy.length > 0) {
    frontmatter.push("links:");
    if (draft.derivesFrom.length > 0) {
      frontmatter.push("  derives-from:");
      for (const target of draft.derivesFrom) {
        frontmatter.push(`    - ${yamlString(target)}`);
      }
    }
    if (draft.trackedBy.length > 0) {
      frontmatter.push("  tracked-by:");
      for (const target of draft.trackedBy) {
        frontmatter.push(`    - ${yamlString(target)}`);
      }
    }
  }
  frontmatter.push("---", "");

  const evidenceLines =
    draft.evidence.length > 0
      ? draft.evidence.map((item) => formatHumanProvenanceBullet(item))
      : ["- (no machine-readable provenance; review before accepting)"];

  return [
    ...frontmatter,
    `# ${headingLabelForNodeType(draft.type)}: ${draft.title}`,
    "",
    "## Observation",
    "",
    draft.observation,
    "",
    "## Evidence",
    "",
    ...evidenceLines,
    "",
    "## Required guardrail",
    "",
    draft.guardrail,
    "",
    "## Harvester metadata",
    "",
    `- Producer: \`${DAILY_HARVESTER_PRODUCER_ID}\` (\`${DAILY_HARVESTER_SYNTHESIZER_ID}\`)`,
    `- Coalesced sources: ${String(draft.sourceCount)}`,
    "- Epistemic status is `exploratory` until a human ratifies this card in the Inbox (`D003`).",
    "",
  ].join("\n");
}

/** Human-facing heading label per candidate node type. */
function headingLabelForNodeType(nodeType: CandidateNodeType): string {
  switch (nodeType) {
    case "spec":
      return "Invariant";
    case "env-fact":
      return "Environment fact";
    case "killed-approach":
      return "Killed approach";
    case "landmine":
    default:
      return "Landmine";
  }
}

/** Rewrites a canonical node's frontmatter `delivery` state to `shipped`, preserving all else. */
export function renderDeliveryShippedMarkdown(node: WikiNode): string {
  const raw = node.rawMarkdown;
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(raw);
  if (match === null) {
    throw new Error(
      `cannot render a delivery patch for node "${node.id}": raw markdown has no frontmatter fence`,
    );
  }
  const headerText = match[1] ?? "";
  const body = raw.slice(match[0].length);
  const lines = headerText.split(/\r?\n/u);
  const deliveryIndex = lines.findIndex((line) => /^delivery\s*:/u.test(line));
  if (deliveryIndex >= 0) {
    lines[deliveryIndex] = "delivery: shipped";
  } else {
    const statusIndex = lines.findIndex((line) => /^status\s*:/u.test(line));
    if (statusIndex >= 0) {
      lines.splice(statusIndex + 1, 0, "delivery: shipped");
    } else {
      lines.push("delivery: shipped");
    }
  }
  return `---\n${lines.join("\n")}\n---${body}`;
}

/**
 * Preview Markdown for a `flag-needs-review` proposal: the node's own frontmatter with
 * `needs_review: true`, inserted after `status:` so the Inbox diff is a single reviewable line.
 */
export function renderNeedsReviewMarkdown(node: WikiNode): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(node.rawMarkdown);
  if (match === null) {
    throw new Error(
      `cannot render a needs-review patch for node "${node.id}": raw markdown has no frontmatter fence`,
    );
  }
  const headerText = match[1] ?? "";
  const body = node.rawMarkdown.slice(match[0].length);
  const lines = headerText.split(/\r?\n/u);
  const needsReviewIndex = lines.findIndex((line) => /^needs_review\s*:/u.test(line));
  if (needsReviewIndex >= 0) {
    lines[needsReviewIndex] = "needs_review: true";
  } else {
    const statusIndex = lines.findIndex((line) => /^status\s*:/u.test(line));
    if (statusIndex >= 0) {
      lines.splice(statusIndex + 1, 0, "needs_review: true");
    } else {
      lines.push("needs_review: true");
    }
  }
  return `---\n${lines.join("\n")}\n---${body}`;
}

/* -------------------------------------------------------------------------------------------- */
/* Candidate construction                                                                        */
/* -------------------------------------------------------------------------------------------- */

/** Returns the canonical vault-relative Markdown path for a generated node. */
export function targetPathForNode(nodeType: CandidateNodeType, nodeId: string): string {
  return `${NODE_TYPE_DIRECTORY[nodeType]}/${nodeId}.md`;
}

/** Builds the required guardrail paragraph for a candidate node type. */
function guardrailForNodeType(nodeType: CandidateNodeType): string {
  switch (nodeType) {
    case "killed-approach":
      return "Do not re-attempt this approach without new empirical evidence; cite this node when proposing an alternative.";
    case "env-fact":
      return "Treat this as a host/toolchain fact discovered empirically. Verify the exact version before relying on it, and do not re-audit it from scratch.";
    case "spec":
      return "Codify this invariant before changing the governed paths; downstream specs and implementations must satisfy it.";
    case "landmine":
    default:
      return "Future sessions working in these scopes must check this trap before repeating the same approach; escalate instead of stacking a workaround.";
  }
}

/** Collapses duplicate provenance URIs while preserving first position. */
function dedupeProvenanceRefs(refs: readonly ProvenanceRef[]): ProvenanceRef[] {
  const byUri = new Map<string, ProvenanceRef>();
  for (const ref of refs) {
    if (!byUri.has(ref.uri)) {
      byUri.set(ref.uri, ref);
    }
  }
  return [...byUri.values()].slice(0, MAX_PROVENANCE_REFS);
}

/** Builds evidence lines from provenance refs, preserving order. */
function evidenceFromProvenance(refs: readonly ProvenanceRef[]): EvidenceLine[] {
  return refs.map((ref) => ({
    uri: ref.uri,
    kind: ref.kind,
    ...(ref.excerpt === undefined ? {} : { excerpt: excerptOf(ref.excerpt, 160) }),
  }));
}

/** Builds a `create-node` submission from a rendered draft. */
function createNodeSubmission(options: {
  readonly draft: CreateNodeDraft;
  readonly provenance: readonly ProvenanceRef[];
  readonly confidence: number;
  readonly rationale: string;
}): ProposalSubmission {
  const operation: ProposalOperation = "create-node";
  return {
    operation,
    targetNodeId: options.draft.id,
    candidateNodeType: options.draft.type,
    candidateEpistemicStatus: "exploratory",
    targetRelativePath: targetPathForNode(options.draft.type, options.draft.id),
    proposedMarkdown: renderCreateNodeMarkdown(options.draft),
    rationale: options.rationale,
    producerId: DAILY_HARVESTER_PRODUCER_ID,
    modelTier: DAILY_HARVESTER_PRODUCER_TIER,
    confidence: options.confidence,
    scopes: options.draft.scopes,
    provenanceRefs: dedupeProvenanceRefs(options.provenance),
  };
}

/** Stable dedupe identity for a generated node candidate. */
function dedupeKeyFor(nodeType: CandidateNodeType, signalText: string): string {
  return `${nodeType}:${normalizeSignalKey(signalText)}`;
}

/** Chooses a deterministic, collision-free node id within one synthesis run. */
function allocateNodeId(
  nodeType: CandidateNodeType,
  signalText: string,
  workRef: string | null,
  taken: ReadonlySet<string>,
): string {
  const baseSlug = slugifyNodeId(signalText) || (workRef === null ? "" : slugifyNodeId(workRef));
  const stem = `${nodeType}-${baseSlug || "harvested-signal"}`;
  if (!taken.has(stem)) {
    return stem;
  }
  const suffix = slugifyNodeId(`${workRef ?? ""}-${normalizeSignalKey(signalText)}`, 24) || "signal";
  const suffixed = `${stem}-${suffix}`;
  if (!taken.has(suffixed)) {
    return suffixed;
  }
  let counter = 2;
  // Saturation guard: the band cap bounds real candidates long before this loop matters.
  while (taken.has(`${suffixed}-${String(counter)}`)) {
    counter += 1;
  }
  return `${suffixed}-${String(counter)}`;
}

/* -------------------------------------------------------------------------------------------- */
/* Existing/pending dedupe index                                                                 */
/* -------------------------------------------------------------------------------------------- */

/** All identities a fresh candidate must not collide with. */
interface DedupeIndex {
  readonly nodeIds: ReadonlySet<string>;
  readonly relativePaths: ReadonlySet<string>;
  readonly nodeTitleKeys: ReadonlySet<string>;
  readonly pendingNodeIds: ReadonlySet<string>;
  readonly pendingPaths: ReadonlySet<string>;
  readonly pendingTitleKeys: ReadonlySet<string>;
}

/** Builds the collision index from canonical nodes plus pending `staging.sqlite` proposals. */
function buildDedupeIndex(context: HarvesterSynthesisContext): DedupeIndex {
  const nodeIds = new Set<string>();
  const relativePaths = new Set<string>();
  const nodeTitleKeys = new Set<string>();
  for (const node of context.existingNodes) {
    nodeIds.add(node.id);
    relativePaths.add(node.provenance.relativePath);
    const titleKey = normalizeSignalKey(node.title);
    if (titleKey.length > 0) {
      nodeTitleKeys.add(titleKey);
    }
  }
  const pendingNodeIds = new Set<string>();
  const pendingPaths = new Set<string>();
  const pendingTitleKeys = new Set<string>();
  for (const proposal of context.pendingProposals) {
    pendingNodeIds.add(proposal.targetNodeId);
    pendingPaths.add(proposal.targetRelativePath);
    // Extract the proposed card's `# Heading: title` so re-runs with different slugs still coalesce.
    const heading = /^#\s+[^:\n]+:\s*(.+)$/mu.exec(proposal.proposedMarkdown);
    if (heading !== null) {
      const titleKey = normalizeSignalKey(heading[1] ?? "");
      if (titleKey.length > 0) {
        pendingTitleKeys.add(titleKey);
      }
    }
  }
  return { nodeIds, relativePaths, nodeTitleKeys, pendingNodeIds, pendingPaths, pendingTitleKeys };
}

/** Returns `true` when a candidate collides with canonical truth or a pending proposal. */
function collidesWithIndex(candidate: LearnedCandidate, index: DedupeIndex): boolean {
  const submission = candidate.submission;
  if (submission.operation === "create-node") {
    if (index.nodeIds.has(submission.targetNodeId) || index.pendingNodeIds.has(submission.targetNodeId)) {
      return true;
    }
    if (index.relativePaths.has(submission.targetRelativePath)) {
      return true;
    }
    if (index.pendingPaths.has(submission.targetRelativePath)) {
      return true;
    }
    if (candidate.titleKey.length > 0) {
      if (index.nodeTitleKeys.has(candidate.titleKey) || index.pendingTitleKeys.has(candidate.titleKey)) {
        return true;
      }
    }
    return false;
  }
  // patch-node targets must exist and must not already be pending.
  return !index.nodeIds.has(submission.targetNodeId) || index.pendingNodeIds.has(submission.targetNodeId);
}

/* -------------------------------------------------------------------------------------------- */
/* Signal extraction                                                                             */
/* -------------------------------------------------------------------------------------------- */

/** Extracts candidates from unresolved `[NEEDS FRONTIER]` escalation threads. */
function candidatesFromEscalations(
  bundle: HarvesterInputBundle,
  takenIds: Set<string>,
): LearnedCandidate[] {
  const candidates: LearnedCandidate[] = [];
  for (const receipt of bundle.escalationThreads) {
    const rawBody = receipt.escalationMarkdown.replace(ESCALATION_MARKER_PATTERN, "").trim();
    if (rawBody.length === 0) {
      continue;
    }
    const nodeType = classifySignalNodeType(rawBody);
    const title = titleFromSignal(rawBody);
    const nodeId = allocateNodeId(nodeType, title, receipt.workRef.uri, takenIds);
    takenIds.add(nodeId);
    const provenance: ProvenanceRef[] = [
      { uri: receipt.workRef.uri, kind: "work-ref", excerpt: excerptOf(receipt.issueTitle, 120) },
      {
        uri: receipt.url ?? `${receipt.workRef.uri}#comment/${receipt.commentId}`,
        kind: "escalation-comment",
        excerpt: excerptOf(rawBody, 160),
      },
    ];
    for (const sha of extractCommitShas(rawBody)) {
      provenance.push({ uri: `git://commit/${sha}`, kind: "git-commit" });
    }
    for (const workRef of extractWorkRefs(rawBody)) {
      provenance.push({ uri: workRef, kind: "work-ref" });
    }
    for (const path of extractWorkspacePaths(rawBody, 3)) {
      provenance.push({ uri: `file://${path}`, kind: "file-path" });
    }
    const draft: CreateNodeDraft = {
      id: nodeId,
      type: nodeType,
      title,
      observation: excerptOf(rawBody, 1200),
      evidence: evidenceFromProvenance(provenance),
      guardrail: guardrailForNodeType(nodeType),
      scopes: deriveScopesFromText(rawBody),
      trackedBy: [receipt.workRef.uri],
      derivesFrom: [],
      sourceCount: 1,
    };
    candidates.push({
      priority: PRIORITY.escalation,
      dedupeKey: dedupeKeyFor(nodeType, title),
      titleKey: normalizeSignalKey(title),
      submission: createNodeSubmission({
        draft,
        provenance,
        confidence: 0.8,
        rationale: `An autonomous session hit the \`[NEEDS FRONTIER]\` circuit-breaker on ${receipt.workRef.uri}. The escalation comment documents an unrecorded architectural ${nodeType === "env-fact" ? "environment fact" : nodeType === "killed-approach" ? "dead end" : "trap"} that future sessions in these scopes would otherwise rediscover.`,
      }),
      sources: 1,
    });
  }
  return candidates;
}

/** Extracts candidates from trajectory-level `[NEEDS FRONTIER]` excerpts. */
function candidatesFromTrajectoryEscalations(
  bundle: HarvesterInputBundle,
  takenIds: Set<string>,
): LearnedCandidate[] {
  const candidates: LearnedCandidate[] = [];
  for (const trajectory of bundle.trajectories) {
    for (const rawExcerpt of trajectory.escalationExcerpts) {
      const body = extractEscalationBody(rawExcerpt);
      if (body === null) {
        continue;
      }
      const nodeType = classifySignalNodeType(body);
      const title = titleFromSignal(body);
      const nodeId = allocateNodeId(nodeType, title, null, takenIds);
      takenIds.add(nodeId);
      const workRefs = trajectory.referencedWorkRefs
        .map((ref) => canonicalizeWorkRef(ref))
        .filter((uri) => uri.length > 0)
        .sort();
      const provenance: ProvenanceRef[] = [
        {
          uri: `dsh://session/${trajectory.sessionId}`,
          kind: "dsh-session",
          excerpt: excerptOf(body, 160),
        },
      ];
      for (const workRef of workRefs) {
        provenance.push({ uri: workRef, kind: "work-ref" });
      }
      for (const path of extractWorkspacePaths(body, 3)) {
        provenance.push({ uri: `file://${path}`, kind: "file-path" });
      }
      const draft: CreateNodeDraft = {
        id: nodeId,
        type: nodeType,
        title,
        observation: excerptOf(body, 1200),
        evidence: evidenceFromProvenance(provenance),
        guardrail: guardrailForNodeType(nodeType),
        scopes: deriveScopesFromText(body),
        trackedBy: workRefs,
        derivesFrom: [],
        sourceCount: 1,
      };
      candidates.push({
        priority: PRIORITY.escalation,
        dedupeKey: dedupeKeyFor(nodeType, title),
        titleKey: normalizeSignalKey(title),
        submission: createNodeSubmission({
          draft,
          provenance,
          confidence: 0.7,
          rationale: `DSH session ${trajectory.sessionId} emitted a \`[NEEDS FRONTIER]\` escalation that was never converted into a canonical guardrail. The persisted trajectory is the reproducible source.`,
        }),
        sources: 1,
      });
    }
  }
  return candidates;
}

/** Groups tool errors by normalized identity so parallel sessions hitting one trap coalesce. */
function candidatesFromCrossSessionToolErrors(
  bundle: HarvesterInputBundle,
  takenIds: Set<string>,
): LearnedCandidate[] {
  const groups = new Map<
    string,
    { readonly excerpt: string; readonly sessions: Set<string>; readonly workRefs: Set<string> }
  >();
  for (const trajectory of bundle.trajectories) {
    for (const rawExcerpt of trajectory.toolErrorExcerpts) {
      const excerpt = excerptOf(rawExcerpt, MAX_EXCERPT_CHARS);
      const key = normalizeSignalKey(excerpt);
      if (key.length === 0) {
        continue;
      }
      const workRefs = trajectory.referencedWorkRefs
        .map((ref) => canonicalizeWorkRef(ref))
        .filter((uri) => uri.length > 0);
      const existing = groups.get(key);
      if (existing === undefined) {
        groups.set(key, { excerpt, sessions: new Set([trajectory.sessionId]), workRefs: new Set(workRefs) });
      } else {
        existing.sessions.add(trajectory.sessionId);
        for (const uri of workRefs) {
          existing.workRefs.add(uri);
        }
      }
    }
  }
  const candidates: LearnedCandidate[] = [];
  for (const [key, group] of groups) {
    // A single isolated tool failure is usually an ephemeral typo or transient hiccup; the
    // playbook only earns a node when the trap recurs across sessions/waves.
    if (group.sessions.size < 2) {
      continue;
    }
    const nodeType: CandidateNodeType = looksLikeEnvFact(group.excerpt) ? "env-fact" : "landmine";
    const title = titleFromSignal(group.excerpt);
    const nodeId = allocateNodeId(nodeType, title, null, takenIds);
    takenIds.add(nodeId);
    const provenance: ProvenanceRef[] = [...group.sessions].sort().map((sessionId) => ({
      uri: `dsh://session/${sessionId}`,
      kind: "dsh-session" as const,
      excerpt: excerptOf(group.excerpt, 140),
    }));
    for (const workRef of [...group.workRefs].sort()) {
      provenance.push({ uri: workRef, kind: "work-ref" });
    }
    const draft: CreateNodeDraft = {
      id: nodeId,
      type: nodeType,
      title,
      observation: `The same tool failure recurred across ${String(group.sessions.size)} DSH sessions: ${group.excerpt}`,
      evidence: evidenceFromProvenance(provenance),
      guardrail: guardrailForNodeType(nodeType),
      scopes: deriveScopesFromText(group.excerpt),
      trackedBy: [...group.workRefs].sort(),
      derivesFrom: [],
      sourceCount: group.sessions.size,
    };
    candidates.push({
      priority: PRIORITY.crossSessionToolError,
      dedupeKey: `cross-session:${key}`,
      titleKey: normalizeSignalKey(title),
      submission: createNodeSubmission({
        draft,
        provenance,
        confidence: Math.min(0.9, 0.65 + 0.05 * Math.max(0, group.sessions.size - 2)),
        rationale: `Independent DSH sessions (${[...group.sessions].sort().join(", ")}) rediscovered the same tool failure. Cross-session recurrence clears the "non-obvious & reusable" bar from \`playbook-session-and-receipt-harvesting\` §1.`,
      }),
      sources: group.sessions.size,
    });
  }
  return candidates;
}

/* -------------------------------------------------------------------------------------------- */
/* Human-intent candidates (`D007`, `WOS-45`)                                                    */
/* -------------------------------------------------------------------------------------------- */

/**
 * Picks the node type for an explicit human ruling. Unlike unstructured telemetry, a human
 * requirement defaults to `spec` (an invariant to codify) rather than `landmine`.
 */
export function classifyHumanRulingNodeType(text: string): CandidateNodeType {
  if (looksLikeKilledApproach(text)) {
    return "killed-approach";
  }
  if (looksLikeEnvFact(text)) {
    return "env-fact";
  }
  return "spec";
}

/** Returns `true` when one human turn carries a durable ruling worth a canonical note. */
export function looksLikeHumanRuling(text: string): boolean {
  const stripped = text.trim();
  if (stripped.length < MIN_HUMAN_RULING_CHARS) {
    return false;
  }
  return HUMAN_RULING_PATTERN.test(stripped);
}

/**
 * Stages candidate notes from real human `user/message` turns.
 *
 * Human steering carries the product intent that tool-error telemetry can never show (`D007`), so
 * these candidates sort above `crossSessionToolError`. Only turns that clear
 * {@link looksLikeHumanRuling} qualify; conversational moves are ignored.
 */
function candidatesFromHumanTurns(
  bundle: HarvesterInputBundle,
  takenIds: Set<string>,
): LearnedCandidate[] {
  const candidates: LearnedCandidate[] = [];
  for (const trajectory of bundle.trajectories) {
    const sessionWorkRefs = trajectory.referencedWorkRefs
      .map((ref) => canonicalizeWorkRef(ref))
      .filter((uri) => uri.length > 0);
    for (const turn of trajectory.humanTurns ?? []) {
      if (candidates.length >= MAX_HUMAN_DECISION_CANDIDATES) {
        return candidates;
      }
      if (!looksLikeHumanRuling(turn.text)) {
        continue;
      }
      const nodeType = classifyHumanRulingNodeType(turn.text);
      const title = titleFromSignal(turn.text);
      const nodeId = allocateNodeId(nodeType, title, null, takenIds);
      takenIds.add(nodeId);
      const turnWorkRefs = extractWorkRefs(turn.text, 3);
      const trackedBy = [...new Set([...turnWorkRefs, ...sessionWorkRefs])].sort();
      const provenance = dedupeProvenanceRefs([
        {
          uri: `dsh://session/${trajectory.sessionId}`,
          kind: "dsh-session",
          excerpt: excerptOf(turn.text, 160),
        },
        ...trackedBy.map((uri) => ({ uri, kind: "work-ref" as const })),
        ...extractWorkspacePaths(turn.text, 3).map((path) => ({
          uri: `file://${path}`,
          kind: "file-path" as const,
        })),
      ]);
      const draft: CreateNodeDraft = {
        id: nodeId,
        type: nodeType,
        title,
        observation: excerptOf(turn.text, 1200),
        evidence: evidenceFromProvenance(provenance),
        guardrail: guardrailForNodeType(nodeType),
        scopes: deriveScopesFromText(turn.text),
        trackedBy,
        derivesFrom: [],
        sourceCount: 1,
      };
      candidates.push({
        priority: PRIORITY.humanDecision,
        dedupeKey: dedupeKeyFor(nodeType, title),
        titleKey: normalizeSignalKey(title),
        submission: createNodeSubmission({
          draft,
          provenance,
          confidence: 0.72,
          rationale: `Human turn (seq ${String(turn.seq)}) in DSH session ${trajectory.sessionId} stated an explicit design ruling. Human steering outranks tool-error telemetry (\`D007\`), so this is staged as an \`exploratory\` candidate for Inbox ratification.`,
        }),
        sources: 1,
      });
    }
  }
  return candidates;
}

/* -------------------------------------------------------------------------------------------- */
/* Context-miss coverage candidates (`D007`, `WOS-45`)                                          */
/* -------------------------------------------------------------------------------------------- */

/** One uncovered governed scope and the unresolved misses that repeatedly asked for it. */
interface ContextMissGroup {
  readonly scope: string;
  readonly missIds: Set<string>;
  readonly queries: Set<string>;
  readonly workRefs: Set<string>;
}

/** Returns `true` for a canonical `path:` / `domain:` / `surface:` selector. */
export function isGovernedScopeSelector(value: string): boolean {
  return /^(?:path|domain|surface):\S/u.test(value.trim());
}

/** Maps a governed scope to the workspace path it names (or `null` for `domain:`/`surface:`). */
function workspacePathForScope(scope: string): string | null {
  if (!scope.startsWith("path:")) {
    return null;
  }
  const rawPath = scope
    .slice("path:".length)
    .replace(/\*.*$/u, "")
    .replace(/\/+$/u, "");
  return rawPath.length > 0 ? rawPath : null;
}

/**
 * Evidence for one coverage cluster: real work refs first, then the covered path, and finally the
 * telemetry miss ids as the reproducible receipt when a `domain:`/`surface:` scope names no path.
 */
function contextMissProvenance(group: ContextMissGroup): ProvenanceRef[] {
  const refs: ProvenanceRef[] = [...group.workRefs]
    .sort()
    .map((uri) => ({ uri, kind: "work-ref" as const }));
  const coveredPath = workspacePathForScope(group.scope);
  if (coveredPath !== null) {
    refs.push({ uri: `file://${coveredPath}`, kind: "file-path" });
  }
  if (refs.length === 0) {
    for (const missId of [...group.missIds].sort().slice(0, 3)) {
      refs.push({ uri: `context-miss://${missId}`, kind: "escalation-comment" });
    }
  }
  return dedupeProvenanceRefs(refs);
}

/**
 * Drafts an `exploratory` coverage note when `telemetry.sqlite` records
 * `>= MIN_CONTEXT_MISS_CLUSTER_SIZE` unresolved misses on one uncovered governed scope (`D007`).
 *
 * This retires the old `Blind spots` chore of leaving raw miss rows for a human to hand-author.
 */
function candidatesFromContextMisses(
  context: HarvesterSynthesisContext,
  takenIds: Set<string>,
): LearnedCandidate[] {
  const misses: readonly ContextMissRecord[] = context.unresolvedContextMisses ?? [];
  if (misses.length === 0) {
    return [];
  }

  const groups = new Map<string, ContextMissGroup>();
  for (const miss of misses) {
    const workRef = typeof miss.workRef === "string" ? canonicalizeWorkRef(miss.workRef) : "";
    for (const rawScope of miss.requestedScopes) {
      const scope = rawScope.trim();
      if (!isGovernedScopeSelector(scope)) {
        continue;
      }
      const existing = groups.get(scope);
      const group =
        existing ??
        ({
          scope,
          missIds: new Set<string>(),
          queries: new Set<string>(),
          workRefs: new Set<string>(),
        } satisfies ContextMissGroup);
      group.missIds.add(miss.missId);
      if (typeof miss.queryText === "string" && miss.queryText.trim().length > 0) {
        group.queries.add(miss.queryText.trim());
      }
      if (workRef.length > 0) {
        group.workRefs.add(workRef);
      }
      if (existing === undefined) {
        groups.set(scope, group);
      }
    }
  }

  const candidates: LearnedCandidate[] = [];
  for (const group of [...groups.values()].sort((left, right) =>
    left.scope < right.scope ? -1 : left.scope > right.scope ? 1 : 0,
  )) {
    if (candidates.length >= MAX_CONTEXT_MISS_CANDIDATES) {
      break;
    }
    if (group.missIds.size < MIN_CONTEXT_MISS_CLUSTER_SIZE) {
      continue;
    }
    const nodeType: CandidateNodeType = "spec";
    const title = titleFromSignal(`Coverage gap for ${group.scope}`);
    const nodeId = allocateNodeId(nodeType, title, null, takenIds);
    takenIds.add(nodeId);
    const provenance = contextMissProvenance(group);
    const sampleQueries = [...group.queries].sort().slice(0, 3);
    const observation = [
      `${String(group.missIds.size)} unresolved \`context_compile\` misses share the uncovered scope \`${group.scope}\`.`,
      sampleQueries.length === 0
        ? ""
        : `Representative queries: ${sampleQueries
            .map((query) => JSON.stringify(excerptOf(query, 120)))
            .join("; ")}.`,
      "Draft the missing governing note so future sessions pull context instead of re-asking.",
    ]
      .filter((part) => part.length > 0)
      .join(" ");
    const draft: CreateNodeDraft = {
      id: nodeId,
      type: nodeType,
      title,
      observation,
      evidence: evidenceFromProvenance(provenance),
      guardrail: guardrailForNodeType(nodeType),
      scopes: [group.scope as ScopeSelector],
      trackedBy: [...group.workRefs].sort(),
      derivesFrom: [],
      sourceCount: group.missIds.size,
    };
    candidates.push({
      priority: PRIORITY.contextMissCoverage,
      dedupeKey: `context-miss:${group.scope}`,
      titleKey: normalizeSignalKey(title),
      submission: createNodeSubmission({
        draft,
        provenance,
        confidence: Math.min(
          0.8,
          0.55 + 0.05 * (group.missIds.size - MIN_CONTEXT_MISS_CLUSTER_SIZE),
        ),
        rationale: `${String(group.missIds.size)} unresolved \`ContextMissRecord\` rows share the canonical scope \`${group.scope}\`. \`D007\` requires the Harvester to auto-draft a coverage note at \`>= ${String(MIN_CONTEXT_MISS_CLUSTER_SIZE)}\` misses instead of leaving raw misses for humans to hand-author.`,
      }),
      sources: group.missIds.size,
    });
  }
  return candidates;
}

/** Determines the candidate node type for a newly added defensive comment. */
function classifyDefensiveComment(
  cleanedText: string,
  matchedCue: string,
): CandidateNodeType {
  if (looksLikeKilledApproach(cleanedText)) {
    return "killed-approach";
  }
  if (looksLikeEnvFact(cleanedText)) {
    return "env-fact";
  }
  return matchedCue.trim() === "invariant" ? "spec" : "landmine";
}

/** Extracts candidates from newly added defensive comments in harvested commits. */
function candidatesFromDefensiveComments(
  bundle: HarvesterInputBundle,
  takenIds: Set<string>,
): LearnedCandidate[] {
  const candidates: LearnedCandidate[] = [];
  for (const commit of bundle.commits) {
    for (const comment of commit.defensiveComments) {
      const evaluated = evaluateDefensiveCommentHygiene({
        relativePath: comment.relativePath,
        rawComment: comment.commentText,
        startLineNumber: comment.lineNumber,
      });
      if (evaluated === null) {
        continue;
      }
      const cleanedComment = evaluated.cleanedText;
      const cueLabel = evaluated.matchedCue.trim();
      const nodeType = classifyDefensiveComment(cleanedComment, cueLabel);
      const title = titleFromSignal(cleanedComment);
      const nodeId = allocateNodeId(nodeType, title, null, takenIds);
      takenIds.add(nodeId);
      const workRefs = commit.referencedWorkRefs
        .map((ref) => canonicalizeWorkRef(ref))
        .filter((uri) => uri.length > 0)
        .sort();
      const scopeSeed =
        isTestOrFixturePath(comment.relativePath) &&
        evaluated.implicatedProductionPaths.length > 0
          ? evaluated.implicatedProductionPaths.join(" ")
          : `${comment.relativePath} ${evaluated.implicatedProductionPaths.join(" ")}`;
      const provenance: ProvenanceRef[] = [
        {
          uri: `git://commit/${commit.commitSha}`,
          kind: "git-commit",
          excerpt: excerptOf(commit.subject, 120),
        },
        {
          uri: `file://${comment.relativePath}`,
          kind: "file-path",
          excerpt: `${comment.relativePath}:${String(comment.lineNumber)} (matched cue '${cueLabel}')`,
        },
      ];
      for (const workRef of workRefs) {
        provenance.push({ uri: workRef, kind: "work-ref" });
      }
      const draft: CreateNodeDraft = {
        id: nodeId,
        type: nodeType,
        title,
        observation: `Commit \`${commit.shortSha}\` ("${excerptOf(commit.subject, 100)}") documented an operational guardrail at \`${comment.relativePath}:${String(comment.lineNumber)}\`: ${excerptOf(cleanedComment, 600)}`,
        evidence: evidenceFromProvenance(provenance),
        guardrail: guardrailForNodeType(nodeType),
        scopes: deriveScopesFromText(scopeSeed),
        trackedBy: workRefs,
        derivesFrom: [],
        sourceCount: 1,
      };
      candidates.push({
        priority: PRIORITY.defensiveComment,
        dedupeKey: dedupeKeyFor(nodeType, cleanedComment),
        titleKey: normalizeSignalKey(title),
        submission: createNodeSubmission({
          draft,
          provenance,
          confidence: 0.7,
          rationale: `Commit \`${commit.shortSha}\` added an operational defensive comment matching cue \`${cueLabel}\` at \`${comment.relativePath}:${String(comment.lineNumber)}\`. Newly committed defensive comments are an explicit Speed 1 harvesting signal (\`playbook-session-and-receipt-harvesting\` §2).`,
        }),
        sources: 1,
      });
    }
  }
  return candidates;
}

/** Structural subset of `CompletedWorkReceipt` used by the reconciliation extractor. */
type CompletedReceiptLike = HarvesterInputBundle["completedReceipts"][number];

/** Extracts `delivery`-drift `patch-node` candidates from completed tracker receipts. */
function candidatesFromDeliveryReconciliation(
  bundle: HarvesterInputBundle,
  context: HarvesterSynthesisContext,
): LearnedCandidate[] {
  if (bundle.completedReceipts.length === 0) {
    return [];
  }
  const receiptByUri = new Map<string, CompletedReceiptLike>();
  for (const receipt of bundle.completedReceipts) {
    receiptByUri.set(canonicalizeWorkRef(receipt.workRef.uri), receipt);
  }
  const candidates: LearnedCandidate[] = [];
  for (const node of context.existingNodes) {
    if (node.type !== "spec" && node.type !== "architecture") {
      continue;
    }
    if (node.delivery === "shipped" || node.delivery === "retired") {
      continue;
    }
    const trackedBy = node.links["tracked-by"] ?? [];
    const completedTracked: CompletedReceiptLike[] = [];
    for (const ref of trackedBy) {
      const receipt = receiptByUri.get(canonicalizeWorkRef(ref));
      if (receipt !== undefined) {
        completedTracked.push(receipt);
      }
    }
    if (completedTracked.length === 0) {
      continue;
    }
    const provenance: ProvenanceRef[] = [
      { uri: `wiki://${node.id}`, kind: "wiki-node", excerpt: `delivery: ${node.delivery ?? "unset"}` },
    ];
    for (const receipt of completedTracked) {
      provenance.push({
        uri: canonicalizeWorkRef(receipt.workRef.uri),
        kind: "work-ref",
        excerpt: excerptOf(receipt.title, 120),
      });
      for (const sha of receipt.referencedCommitShas) {
        provenance.push({ uri: `git://commit/${sha}`, kind: "git-commit" });
      }
    }
    const completionRefs = completedTracked
      .map((receipt) => canonicalizeWorkRef(receipt.workRef.uri))
      .join(", ");
    candidates.push({
      priority: PRIORITY.deliveryReconciliation,
      dedupeKey: `delivery:${node.id}`,
      titleKey: normalizeSignalKey(node.title),
      sources: completedTracked.length,
      submission: {
        operation: "patch-node",
        targetNodeId: node.id,
        candidateNodeType: node.type,
        candidateEpistemicStatus: node.status,
        targetRelativePath: node.provenance.relativePath,
        baseContentSha256: node.provenance.contentSha256,
        proposedMarkdown: renderDeliveryShippedMarkdown(node),
        rationale: `Tracked work ${completionRefs} completed while \`${node.id}\` still declares \`delivery: ${node.delivery ?? "unset"}\`. Speed 1 item 4 reconciles \`spec\`/\`architecture\` delivery state when the cut-line issue lands.`,
        producerId: DAILY_HARVESTER_PRODUCER_ID,
        modelTier: DAILY_HARVESTER_PRODUCER_TIER,
        confidence: 0.9,
        scopes: node.scopes.length > 0 ? node.scopes.slice(0, MAX_SCOPES) : ["domain:automation-metabolism"],
        provenanceRefs: dedupeProvenanceRefs(provenance),
      },
    });
  }
  return candidates;
}

/* -------------------------------------------------------------------------------------------- */
/* Structural doc staleness (`D015`, `WOS-99`)                                                  */
/* -------------------------------------------------------------------------------------------- */

/**
 * Extracts `flag-needs-review` candidates when landed commits invalidate a live
 * architecture/playbook/spec/landmine/`home` doc without editing it.
 *
 * Two deterministic signals, both model-free:
 * - infrastructure anchors (`wrangler.*`, `vercel.json`, `Dockerfile`, `_redirects`, root package
 *   manifests) added/removed while the doc still describes the old deployment model;
 * - significant churn inside a doc's declared `path:` scopes with the doc itself untouched.
 */
function candidatesFromStructuralDocStaleness(
  bundle: HarvesterInputBundle,
  context: HarvesterSynthesisContext,
): LearnedCandidate[] {
  if (bundle.commits.length === 0) {
    return [];
  }
  const findings = detectStructuralDocStaleness({
    nodes: context.existingNodes,
    commits: bundle.commits,
  });
  const candidates: LearnedCandidate[] = [];
  for (const finding of findings) {
    if (candidates.length >= MAX_STRUCTURAL_DOC_CANDIDATES) {
      break;
    }
    const node = finding.node;
    // A doc already flagged by a human or an earlier run needs no second card.
    if (node.needsReview === true) {
      continue;
    }
    const provenance: ProvenanceRef[] = [
      { uri: `wiki://${node.id}`, kind: "wiki-node", excerpt: excerptOf(finding.summary, 200) },
    ];
    for (const commit of finding.commits.slice(0, 4)) {
      provenance.push({
        uri: `git://commit/${commit.commitSha}`,
        kind: "git-commit",
        excerpt: excerptOf(commit.subject, 120),
      });
    }
    for (const changedPath of finding.changedPaths.slice(0, 3)) {
      provenance.push({ uri: `file://${changedPath}`, kind: "file-path" });
    }
    const signalLabel = finding.kind === "infra-anchor" ? "infrastructure-anchor" : "scoped-churn";
    candidates.push({
      priority: PRIORITY.structuralDocStaleness,
      dedupeKey: `structural-staleness:${node.id}`,
      titleKey: normalizeSignalKey(node.title),
      sources: finding.commits.length,
      submission: {
        operation: "flag-needs-review",
        targetNodeId: node.id,
        candidateNodeType: node.type,
        candidateEpistemicStatus: node.status,
        targetRelativePath: node.provenance.relativePath,
        baseContentSha256: node.provenance.contentSha256,
        proposedMarkdown: renderNeedsReviewMarkdown(node),
        rationale:
          `${finding.summary} Deterministic structural staleness pass ` +
          `(\`${DAILY_HARVESTER_SYNTHESIZER_ID}\`, ${signalLabel}, zero LLM calls): flag ` +
          `\`${node.id}\` for human re-review before it is compiled as truth.`,
        producerId: DAILY_HARVESTER_PRODUCER_ID,
        modelTier: DAILY_HARVESTER_PRODUCER_TIER,
        confidence: finding.kind === "infra-anchor" ? 0.8 : 0.7,
        scopes:
          node.scopes.length > 0 ? node.scopes.slice(0, MAX_SCOPES) : ["domain:automation-metabolism"],
        provenanceRefs: dedupeProvenanceRefs(provenance),
      },
    });
  }
  return candidates;
}

/* -------------------------------------------------------------------------------------------- */
/* Coalescing, ordering, capping                                                                 */
/* -------------------------------------------------------------------------------------------- */

/** Merges duplicate candidates (same normalized signal) into one, pooling provenance + sources. */
function coalesceCandidates(candidates: readonly LearnedCandidate[]): LearnedCandidate[] {
  const merged = new Map<string, LearnedCandidate>();
  for (const candidate of candidates) {
    const existing = merged.get(candidate.dedupeKey);
    if (existing === undefined) {
      merged.set(candidate.dedupeKey, candidate);
      continue;
    }
    const combined = dedupeProvenanceRefs([
      ...existing.submission.provenanceRefs,
      ...candidate.submission.provenanceRefs,
    ]);
    const sources = existing.sources + candidate.sources;
    const baseConfidence = Math.max(
      existing.submission.confidence ?? 0.5,
      candidate.submission.confidence ?? 0.5,
    );
    merged.set(candidate.dedupeKey, {
      priority: Math.min(existing.priority, candidate.priority),
      dedupeKey: candidate.dedupeKey,
      titleKey: existing.titleKey,
      sources,
      submission: {
        ...existing.submission,
        confidence: Math.min(0.95, Number((baseConfidence + 0.05 * (sources - 1)).toFixed(2))),
        provenanceRefs: combined,
      },
    });
  }
  return [...merged.values()];
}

/** Reads `daily_proposal_band_max` from the harvester playbook node's invariants, when present. */
function readPlaybookBandMax(playbookNode: WikiNode | null): number {
  if (playbookNode === null) {
    return DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max;
  }
  const raw = playbookNode.invariants["daily_proposal_band_max"];
  const numeric = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 1) {
    return DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max;
  }
  return Math.min(Math.trunc(numeric), DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max);
}

/** Resolves the effective proposal cap from options + the playbook node's tuned invariant. */
function resolveMaxProposals(context: HarvesterSynthesisContext): number {
  const requested = Number.isFinite(context.maxProposals)
    ? Math.trunc(context.maxProposals)
    : DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max;
  const tunedBandMax = readPlaybookBandMax(context.playbookNode);
  return Math.max(0, Math.min(requested, tunedBandMax));
}

/** Raises a standard `AbortError` when the caller signals cancellation. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    const error = new Error("daily harvester synthesis aborted");
    error.name = "AbortError";
    throw error;
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Public synthesizer                                                                            */
/* -------------------------------------------------------------------------------------------- */

/**
 * Deterministic, offline `HarvesterSynthesizerContract` implementation.
 *
 * @example
 * ```ts
 * const synthesizer = new DeterministicRuleSynthesizer();
 * const candidates = await synthesizer.synthesizeProposals(bundle, {
 *   existingNodes, pendingProposals, playbookNode, maxProposals: 7,
 * });
 * ```
 */
export class DeterministicRuleSynthesizer implements HarvesterSynthesizerContract {
  readonly synthesizerId = DAILY_HARVESTER_SYNTHESIZER_ID;

  async synthesizeProposals(
    bundle: HarvesterInputBundle,
    context: HarvesterSynthesisContext,
  ): Promise<readonly ProposalSubmission[]> {
    throwIfAborted(context.signal);
    const maxProposals = resolveMaxProposals(context);
    if (maxProposals === 0) {
      return [];
    }

    const takenIds = new Set<string>();
    const rawCandidates: LearnedCandidate[] = [
      ...candidatesFromEscalations(bundle, takenIds),
      ...candidatesFromHumanTurns(bundle, takenIds),
      ...candidatesFromContextMisses(context, takenIds),
      ...candidatesFromTrajectoryEscalations(bundle, takenIds),
      ...candidatesFromCrossSessionToolErrors(bundle, takenIds),
      ...candidatesFromDefensiveComments(bundle, takenIds),
      ...candidatesFromDeliveryReconciliation(bundle, context),
      ...candidatesFromStructuralDocStaleness(bundle, context),
    ];
    throwIfAborted(context.signal);
    if (rawCandidates.length === 0) {
      return [];
    }

    const index = buildDedupeIndex(context);
    const seenIds = new Set<string>();
    const seenPaths = new Set<string>();
    const accepted: LearnedCandidate[] = [];

    // Deterministic pre-sort so coalescing and capping never depend on Map/insertion order.
    const ordered = coalesceCandidates(rawCandidates).sort((left, right) => {
      if (left.priority !== right.priority) {
        return left.priority - right.priority;
      }
      return left.dedupeKey < right.dedupeKey ? -1 : left.dedupeKey > right.dedupeKey ? 1 : 0;
    });

    for (const candidate of ordered) {
      if (accepted.length >= maxProposals) {
        break;
      }
      throwIfAborted(context.signal);
      // Playbook bar #2: no candidate may be staged without verifiable provenance.
      if (candidate.submission.provenanceRefs.length === 0) {
        continue;
      }
      if (collidesWithIndex(candidate, index)) {
        continue;
      }
      if (
        seenIds.has(candidate.submission.targetNodeId) ||
        seenPaths.has(candidate.submission.targetRelativePath)
      ) {
        continue;
      }
      seenIds.add(candidate.submission.targetNodeId);
      seenPaths.add(candidate.submission.targetRelativePath);
      accepted.push(candidate);
    }

    return accepted.map((candidate) => candidate.submission);
  }
}

/** Convenience factory mirroring the other `createXxx` helpers in `@wikiwiz/core`. */
export function createDeterministicRuleSynthesizer(): DeterministicRuleSynthesizer {
  return new DeterministicRuleSynthesizer();
}
