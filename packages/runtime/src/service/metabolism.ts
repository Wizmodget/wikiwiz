/**
 * `metabolism.runNow` Host handler (`WOS-25`, `src/host/service/metabolism.ts`).
 *
 * Triggers an on-demand Speed 1 `DailyHarvester.runDailyHarvest` from the Spine footer (`Run`):
 * - Uses `noLinear: true` (`executionAdapter: null`) automatically whenever `LINEAR_API_KEY` is
 *   absent in `process.env` (or `params.noLinear === true`), and live `LinearExecutionAdapter`
 *   when `LINEAR_API_KEY` is present.
 * - Persists full uncompacted proposals & run receipts into `.wikiwiz/staging.sqlite` and
 *   `.wikiwiz/telemetry.sqlite` (unless `dryRun: true`).
 * - Bounds the serialized wire payload safely below DSH's `8,192`-character tool-result pruner
 *   ceiling (`WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS`).
 */

import path from "node:path";

import {
  DAILY_HARVESTER_PRODUCER_ID,
  DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD,
  DeterministicRuleSynthesizer,
  LinearExecutionAdapter,
  auditDrift,
  buildPromotedNoteArchiveProposal,
  createDailyHarvester,
  createGardenerGraph,
  detectPromotedExploratoryNotes,
  openRecentChangesStore,
  readVaultSnapshot,
} from "@wikiwiz/core";
import { evaluateProposalRebase, submitProposal } from "./proposals.js";
import type {
  CompletedWorkReceipt,
  DailyHarvestReport,
  DailyHarvesterContract,
  FullExecutionAdapterContract,
  HarvesterInputBundle,
  HarvesterSynthesizerContract,
  HarvestedGitCommit,
  PromotedNoteCandidate,
  ProposalSubmission,
  ProvenanceRef,
  StagedProposalRecord,
  StagingStoreContract,
  SweeperCorpusFinding,
  VaultSnapshot,
  WikiNode,
  WorkspacePlanningConfig,
} from "@wikiwiz/core";

import {
  WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
  measureToolPrunerBudget,
} from "../contracts.js";
import {
  countHomeMarkdownBodyWords,
  hasMissingHomeStorySections,
  hasTwoHorizonPmLeakage,
  isEligibleHomeBootstrapNode,
} from "../prompts.js";
import type {
  HarvesterHomeStoryNodeUpdate,
  HarvesterHomeStoryReceiptSummary,
} from "../prompts.js";
import {
  HOME_MAX_WORDS_BUDGET,
  HOME_NODE_ID,
  HOME_RELATIVE_PATH,
} from "../contracts.js";
import type {
  BackgroundAiPlane,
  MetabolismRunNowParams,
  MetabolismRunNowResult,
} from "../contracts.js";
import { validationError } from "../errors.js";
import { deriveHomeSourceThesis } from "./home.js";
import type { WikiWizLlmAdapter } from "../llm.js";
import { synthesizeHarvesterHomeStoryUpdate } from "../llm.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";

/**
 * Safety ceiling for `JSON.stringify(result)` so even with the outer `{ ok: true, id, result }`
 * RPC JSON envelope, the wire payload always stays comfortably below `8,192` characters.
 */
const MAX_SERIALIZED_REPORT_CHARS = WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS - 640;

const MAX_HARVEST_PROPOSALS_LIMIT = 50;

export interface MetabolismServiceHooks {
  readonly dailyHarvester?: DailyHarvesterContract;
  readonly createLinearAdapter?: (apiKey: string) => FullExecutionAdapterContract;
  readonly readLinearApiKey?: () => string | undefined;
  /**
   * Candidate synthesizer passed through to `DailyHarvester.runDailyHarvest` (`WOS-34`).
   *
   * The Host wires a `ctx.llm`-backed Harvester candidate filter when a provider route is active;
   * offline calls fall back to the harvester's own `DeterministicRuleSynthesizer`.
   */
  readonly synthesizer?: HarvesterSynthesizerContract;
  /**
   * Optional `ctx.llm` adapter used to synthesize at most one coalesced `wiki/home.md`
   * story-drift `patch-node` proposal (`WOS-58`, `D009`). Offline runs stage no Home proposal.
   */
  readonly llm?: WikiWizLlmAdapter;
  /** Optional Plane A execution plane serving this Sweep (`D023` §1). */
  readonly plane?: BackgroundAiPlane;
}

function resolveOptionalBoolean(
  value: boolean | undefined,
  field: string,
): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw validationError(`metabolism.runNow \`${field}\` must be a boolean.`, {
      [field]: value,
    });
  }
  return value;
}

function resolveOptionalMaxProposals(value: number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw validationError("metabolism.runNow `maxProposals` must be a finite number.", {
      maxProposals: value,
    });
  }
  return Math.min(MAX_HARVEST_PROPOSALS_LIMIT, Math.max(1, Math.trunc(value)));
}

function resolveOptionalIso(value: string | undefined, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError(`metabolism.runNow \`${field}\` must be a non-empty ISO-8601 string.`, {
      [field]: value,
    });
  }
  const parsed = new Date(value.trim());
  if (Number.isNaN(parsed.getTime())) {
    throw validationError(`metabolism.runNow \`${field}\` is not a valid ISO-8601 timestamp.`, {
      [field]: value,
    });
  }
  return parsed.toISOString();
}

function resolveOptionalTeamKey(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError("metabolism.runNow `teamKey` must be a non-empty string.", {
      teamKey: value,
    });
  }
  return value.trim();
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return count === 1 ? singular : plural;
}

/**
 * Corpus-wide Sweeper audit counts, findings, and actionable Inbox proposals (`D010`, `D016`, `WOS-114`).
 *
 * `Sweep` is not just a receipt scan: it detects contradictions, stale specs, promoted exploratory
 * notes, and duplicate exploratory-note clusters, turning them into actionable low-noise Inbox
 * proposals instead of dead footer counts.
 */
export interface SweeperCorpusAudit {
  /** `active-truth` / `ratified-decision` nodes still contradicted by a live node. */
  readonly contradictionCount: number;
  /** `spec` / `architecture` nodes flagged `needsReview` or churned while under review. */
  readonly staleSpecCount: number;
  /** Groups of two or more duplicate `exploratory` notes describing the same subject. */
  readonly noteClusterCount: number;
  /** Exploratory notes detected as already promoted into live canonical documents (`D016`). */
  readonly promotedNoteCount: number;
  /** Detailed promoted-note matches detected during this Sweep. */
  readonly promotedNotes: readonly PromotedNoteCandidate[];
  /** Actionable corpus-hygiene findings (`SWEEPER_CORPUS_FINDING_KINDS`). */
  readonly findings: readonly SweeperCorpusFinding[];
  /** Actionable `archive-node` / `flag-needs-review` drafts ready for idempotent Inbox staging. */
  readonly proposals: readonly ProposalSubmission[];
}

/** Default hypothesis-challenge threshold mirrored from `@wikiwiz/core`'s Gardener. */
const SWEEPER_HYPOTHESIS_CHALLENGE_THRESHOLD = DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD;

/** Node types whose `needsReview` flag counts as a stale specification. */
const STALE_SPEC_NODE_TYPES: ReadonlySet<string> = new Set(["spec", "architecture"]);

/** Short words that carry no subject signal in a note title. */
const NOTE_TITLE_STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it",
  "must", "not", "of", "on", "or", "should", "that", "the", "their", "then", "this", "to",
  "when", "with", "without",
]);

/** Extract lowercase subject tokens from a note title (stopwords and 1-char noise dropped). */
function noteTitleTokens(node: WikiNode): ReadonlySet<string> {
  const source = `${node.title} ${node.id}`.toLowerCase();
  const tokens = source
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 1 && !NOTE_TITLE_STOPWORDS.has(token));
  return new Set(tokens);
}

/** Jaccard similarity of two token sets (`0` when either side is empty). */
function tokenSimilarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) {
      shared += 1;
    }
  }
  return shared / (left.size + right.size - shared);
}

/**
 * Deterministic duplicate-note clustering (connected components at similarity `>= 0.5`).
 *
 * Only local live `exploratory` `note` / `evidence` nodes participate: canonical truth is never
 * "duplicated", and inherited/peer read-only nodes are excluded.
 */
export function findDuplicateNoteClusters(
  nodes: readonly WikiNode[],
): readonly (readonly WikiNode[])[] {
  const candidates = nodes.filter(
    (node) =>
      (node.type === "note" || node.type === "evidence") &&
      node.status === "exploratory" &&
      node.provenance?.inherited !== true,
  );
  const tokens = candidates.map(noteTitleTokens);
  const parent = candidates.map((_, index) => index);
  const find = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]!]!;
      current = parent[current]!;
    }
    return current;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) {
      parent[rightRoot] = leftRoot;
    }
  };
  for (let left = 0; left < candidates.length; left += 1) {
    for (let right = left + 1; right < candidates.length; right += 1) {
      if (tokenSimilarity(tokens[left]!, tokens[right]!) >= 0.5) {
        union(left, right);
      }
    }
  }
  const groups = new Map<number, WikiNode[]>();
  for (let index = 0; index < candidates.length; index += 1) {
    const root = find(index);
    const bucket = groups.get(root);
    if (bucket === undefined) {
      groups.set(root, [candidates[index]!]);
    } else {
      bucket.push(candidates[index]!);
    }
  }
  const clusters: (readonly WikiNode[])[] = [];
  for (const group of groups.values()) {
    if (group.length >= 2) {
      group.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
      clusters.push(group);
    }
  }
  clusters.sort((left, right) => {
    const leftId = left[0]?.id ?? "";
    const rightId = right[0]?.id ?? "";
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
  return clusters;
}

/**
 * Counts duplicate `exploratory` note clusters (connected components at similarity `>= 0.5`).
 */
export function countNoteClusters(nodes: readonly WikiNode[]): number {
  return findDuplicateNoteClusters(nodes).length;
}

function patchFrontmatterScalarForSweep(
  rawMarkdown: string,
  key: string,
  value: string,
): string {
  const opening = rawMarkdown.startsWith("---\n")
    ? 4
    : rawMarkdown.startsWith("---\r\n")
      ? 5
      : -1;
  if (opening === -1) {
    return rawMarkdown;
  }
  const closingMatch = /\r?\n---(?:\r?\n|$)/u.exec(rawMarkdown.slice(opening - 1));
  if (closingMatch === null) {
    return rawMarkdown;
  }
  const closeStart = opening - 1 + closingMatch.index;
  const frontmatter = rawMarkdown.slice(0, closeStart);
  const remainder = rawMarkdown.slice(closeStart);
  const linePattern = new RegExp(`^${key}:[^\\r\\n]*$`, "mu");
  const rendered = `${key}: ${value}`;
  if (linePattern.test(frontmatter)) {
    return `${frontmatter.replace(linePattern, rendered)}${remainder}`;
  }
  const statusPattern = /^status:[^\r\n]*$/mu;
  if (statusPattern.test(frontmatter)) {
    return `${frontmatter.replace(statusPattern, (line) => `${line}\n${rendered}`)}${remainder}`;
  }
  const trimmedFrontmatter = frontmatter.replace(/\r?\n$/u, "");
  return `${trimmedFrontmatter}\n${rendered}${remainder.startsWith("\n") ? "" : "\n"}${remainder}`;
}

function buildSweepFlagNeedsReviewProposal(
  node: WikiNode,
  rationale: string,
  relatedNodeIds: readonly string[] = [],
): ProposalSubmission {
  const provenanceRefs: ProvenanceRef[] = [
    { uri: `wiki://${node.id}`, kind: "wiki-node" },
    ...relatedNodeIds
      .filter((id) => id !== node.id)
      .map((id): ProvenanceRef => ({ uri: `wiki://${id}`, kind: "wiki-node" })),
  ];
  return {
    operation: "flag-needs-review",
    targetNodeId: node.id,
    candidateNodeType: node.type,
    candidateEpistemicStatus: node.status,
    targetRelativePath: node.provenance.relativePath,
    baseContentSha256: node.provenance.contentSha256,
    proposedMarkdown: patchFrontmatterScalarForSweep(node.rawMarkdown, "needs_review", "true"),
    rationale,
    producerId: DAILY_HARVESTER_PRODUCER_ID,
    modelTier: "economy",
    scopes: node.scopes,
    provenanceRefs,
  };
}

function buildDuplicateNoteArchiveProposal(
  duplicate: WikiNode,
  primary: WikiNode,
): ProposalSubmission {
  return {
    operation: "archive-node",
    targetNodeId: duplicate.id,
    candidateNodeType: duplicate.type,
    candidateEpistemicStatus: "archived",
    targetRelativePath: duplicate.provenance.relativePath,
    baseContentSha256: duplicate.provenance.contentSha256,
    proposedMarkdown: patchFrontmatterScalarForSweep(duplicate.rawMarkdown, "status", "archived"),
    rationale:
      `This exploratory ${duplicate.type} duplicates \`${primary.id}\` (${primary.title}). ` +
      `Archive it to keep working notes consolidated and noise-free.`,
    producerId: DAILY_HARVESTER_PRODUCER_ID,
    modelTier: "economy",
    scopes: duplicate.scopes,
    provenanceRefs: [
      { uri: `wiki://${duplicate.id}`, kind: "wiki-node" },
      { uri: `wiki://${primary.id}`, kind: "wiki-node" },
    ],
  };
}

/**
 * Runs the corpus-wide half of one `Sweep` pass (`D010`, `D016`, `WOS-114`).
 *
 * Pure and side-effect free: returns counts, structured `SweeperCorpusFinding` items, and
 * actionable `archive-node` / `flag-needs-review` `ProposalSubmission` drafts that
 * `metabolismRunNow` stages idempotently into `.wikiwiz/staging.sqlite` (when `!dryRun`).
 */
export async function auditSweeperCorpus(
  snapshot: VaultSnapshot,
  signal?: AbortSignal,
): Promise<SweeperCorpusAudit> {
  assertNotAborted(signal);
  const nodesById = new Map<string, WikiNode>();
  for (const node of snapshot.nodes) {
    nodesById.set(node.id, node);
  }

  let contradictionCount = 0;
  let churnedReviewNodeIds: readonly string[] = [];
  const findings: SweeperCorpusFinding[] = [];
  const proposals: ProposalSubmission[] = [];
  const proposedKeys = new Set<string>();

  const pushProposalOnce = (proposal: ProposalSubmission): void => {
    const key = `${proposal.operation}\u0000${proposal.targetNodeId}`;
    if (proposedKeys.has(key)) {
      return;
    }
    proposedKeys.add(key);
    proposals.push(proposal);
  };

  try {
    const graph = createGardenerGraph(snapshot.nodes);
    const result = await auditDrift({
      graph,
      commits: [],
      executionAdapter: null,
      hypothesisChallengeThreshold: SWEEPER_HYPOTHESIS_CHALLENGE_THRESHOLD,
      completedCutLinePhases: [],
      ...(signal !== undefined ? { signal } : {}),
    });
    for (const finding of result.findings) {
      if (finding.kind === "unaddressed-contradiction") {
        contradictionCount += 1;
        const node = nodesById.get(finding.nodeId);
        const liveTargets = graph
          .outboundTargets(finding.nodeId, "contradicts")
          .filter((targetId) => {
            const target = graph.getNode(targetId);
            return target !== null && target.status !== "superseded" && target.status !== "archived";
          });
        findings.push({
          kind: "unaddressed-contradiction",
          nodeId: finding.nodeId,
          relatedNodeIds: liveTargets,
          summary: finding.summary,
          proposedOperation: "flag-needs-review",
        });
        if (node !== undefined && node.provenance?.inherited !== true && node.rawMarkdown.startsWith("---")) {
          pushProposalOnce(
            buildSweepFlagNeedsReviewProposal(
              node,
              finding.summary,
              liveTargets,
            ),
          );
        }
      }
    }
    churnedReviewNodeIds = result.findings
      .filter((finding) => finding.kind === "governed-paths-churned-on-needs-review")
      .map((finding) => finding.nodeId);
  } catch {
    assertNotAborted(signal);
    // A malformed edge graph must never fail an otherwise healthy Sweep.
  }
  assertNotAborted(signal);

  const churned = new Set(churnedReviewNodeIds);
  const staleSpecNodeIds = new Set<string>();
  for (const node of snapshot.nodes) {
    if (!STALE_SPEC_NODE_TYPES.has(node.type)) {
      continue;
    }
    if (node.needsReview === true || churned.has(node.id)) {
      staleSpecNodeIds.add(node.id);
      const summary = `${node.id} (${node.type}) is flagged for review and may be out of date.`;
      findings.push({
        kind: "stale-spec",
        nodeId: node.id,
        relatedNodeIds: [],
        summary,
        proposedOperation: "flag-needs-review",
      });
      if (node.provenance?.inherited !== true && node.rawMarkdown.startsWith("---")) {
        pushProposalOnce(
          buildSweepFlagNeedsReviewProposal(
            node,
            `Stale ${node.type} \`${node.id}\` needs review before agents rely on it as current truth.`,
          ),
        );
      }
    }
  }

  // Detect exploratory notes already promoted into live canonical documents (`D016`, `WOS-114`).
  const promotedNotes = detectPromotedExploratoryNotes(snapshot.nodes);
  const promotedNoteIds = new Set<string>();
  for (const candidate of promotedNotes) {
    promotedNoteIds.add(candidate.exploratoryNodeId);
    const exploratoryNode = nodesById.get(candidate.exploratoryNodeId);
    findings.push({
      kind: "promoted-exploratory-note",
      nodeId: candidate.exploratoryNodeId,
      relatedNodeIds: [candidate.canonicalNodeId],
      summary: `Exploratory note ${candidate.exploratoryNodeId} is already covered by ${candidate.canonicalNodeId} (${candidate.matchReason}).`,
      proposedOperation: "archive-node",
    });
    if (
      exploratoryNode !== undefined &&
      exploratoryNode.provenance?.inherited !== true &&
      exploratoryNode.rawMarkdown.startsWith("---")
    ) {
      pushProposalOnce(
        buildPromotedNoteArchiveProposal(exploratoryNode, candidate, {
          producerId: DAILY_HARVESTER_PRODUCER_ID,
          modelTier: "economy",
        }),
      );
    }
  }

  // Detect duplicate exploratory note clusters (excluding notes already queued for promotion archival).
  const nonPromotedNodes = snapshot.nodes.filter((node) => !promotedNoteIds.has(node.id));
  const duplicateClusters = findDuplicateNoteClusters(nonPromotedNodes);
  for (const cluster of duplicateClusters) {
    // Keep the richest note (longest body, tie-broken by lexicographically smallest id) and propose archiving duplicates.
    const ranked = [...cluster].sort((left, right) => {
      const leftLen = left.body?.trim().length ?? 0;
      const rightLen = right.body?.trim().length ?? 0;
      if (leftLen !== rightLen) {
        return rightLen - leftLen;
      }
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
    const primary = ranked[0]!;
    const duplicates = ranked.slice(1);
    findings.push({
      kind: "duplicate-exploratory-cluster",
      nodeId: primary.id,
      relatedNodeIds: duplicates.map((node) => node.id),
      summary: `${cluster.length} duplicate working notes cover the same topic as ${primary.id}; archive redundant drafts.`,
      proposedOperation: "archive-node",
    });
    for (const duplicate of duplicates) {
      if (duplicate.provenance?.inherited !== true && duplicate.rawMarkdown.startsWith("---")) {
        pushProposalOnce(buildDuplicateNoteArchiveProposal(duplicate, primary));
      }
    }
  }

  return {
    contradictionCount,
    staleSpecCount: staleSpecNodeIds.size,
    noteClusterCount: duplicateClusters.length,
    promotedNoteCount: promotedNotes.length,
    promotedNotes,
    findings,
    proposals,
  };
}

/**
 * Formats the calm one-line Sweeper receipt (`D010`, `D016`).
 *
 * Examples: `Swept 3 sessions · 1 contradiction · 2 drafts` and
 * `Previewed 3 sessions · 2 stale specs · 1 promoted note · 1 note cluster · 2 drafts`.
 * Zero-valued segments are omitted so a clean sweep stays one short sentence.
 */
export function formatSweeperStatusLine(
  report: DailyHarvestReport,
  audit?: SweeperCorpusAudit | undefined,
): string {
  const sessions = report.run.sessionsScanned;
  const parts: string[] = [
    `${report.dryRun ? "Previewed" : "Swept"} ${sessions} ${pluralize(sessions, "session")}`,
  ];
  if (audit !== undefined) {
    if (audit.contradictionCount > 0) {
      parts.push(
        `${audit.contradictionCount} ${pluralize(audit.contradictionCount, "contradiction")}`,
      );
    }
    if (audit.staleSpecCount > 0) {
      parts.push(`${audit.staleSpecCount} ${pluralize(audit.staleSpecCount, "stale spec")}`);
    }
    if (audit.promotedNoteCount > 0) {
      parts.push(
        `${audit.promotedNoteCount} ${pluralize(audit.promotedNoteCount, "promoted note")}`,
      );
    }
    if (audit.noteClusterCount > 0) {
      parts.push(`${audit.noteClusterCount} ${pluralize(audit.noteClusterCount, "note cluster")}`);
    }
  }
  const drafts = report.dryRun
    ? report.candidateProposals.length
    : report.stagedProposals.length;
  parts.push(`${drafts} ${pluralize(drafts, "draft")}`);
  return parts.join(" · ");
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function compactProvenanceRefs(
  refs: readonly ProvenanceRef[],
  maxRefs: number,
  maxExcerptChars: number,
): readonly ProvenanceRef[] {
  return refs.slice(0, maxRefs).map((ref) => ({
    uri: ref.uri,
    kind: ref.kind,
    ...(ref.excerpt !== undefined
      ? { excerpt: truncateText(ref.excerpt, maxExcerptChars) }
      : {}),
  }));
}

function compactCandidateProposal(
  proposal: ProposalSubmission,
  maxMarkdownChars: number,
  maxRationaleChars: number,
): ProposalSubmission {
  return {
    ...proposal,
    proposedMarkdown: truncateText(proposal.proposedMarkdown, maxMarkdownChars),
    rationale: truncateText(proposal.rationale, maxRationaleChars),
    provenanceRefs: compactProvenanceRefs(proposal.provenanceRefs, 3, 80),
    ...(proposal.structuredPatch !== undefined ? { structuredPatch: {} } : {}),
  };
}

function compactStagedProposal(
  record: StagedProposalRecord,
  maxMarkdownChars: number,
  maxRationaleChars: number,
): StagedProposalRecord {
  return {
    ...record,
    proposedMarkdown: truncateText(record.proposedMarkdown, maxMarkdownChars),
    rationale: truncateText(record.rationale, maxRationaleChars),
    provenanceRefs: compactProvenanceRefs(record.provenanceRefs, 3, 80),
    structuredPatch: record.structuredPatch !== null ? {} : null,
  };
}

/**
 * Bounds a `DailyHarvestReport` into a `MetabolismRunNowResult` whose JSON representation is
 * guaranteed `< WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS` (`8,192` chars).
 */
export function boundHarvestReportForPruner(
  report: DailyHarvestReport,
  noLinear: boolean,
  audit?: SweeperCorpusAudit | undefined,
  extras?: {
    readonly corpusProposalsStaged?: number;
    readonly llmAvailable?: boolean;
  },
): MetabolismRunNowResult {
  const statusLine = formatSweeperStatusLine(report, audit);

  const buildEnvelope = (
    candidate: DailyHarvestReport,
    truncatedForPruner: boolean,
  ): MetabolismRunNowResult => {
    const provisional: MetabolismRunNowResult = {
      ...candidate,
      noLinear,
      statusLine,
      prunerBudget: measureToolPrunerBudget(""),
      truncatedForPruner,
      ...(audit !== undefined
        ? {
            contradictionCount: audit.contradictionCount,
            staleSpecCount: audit.staleSpecCount,
            noteClusterCount: audit.noteClusterCount,
            promotedNoteCount: audit.promotedNoteCount,
          }
        : {}),
      ...(extras?.corpusProposalsStaged !== undefined
        ? { corpusProposalsStaged: extras.corpusProposalsStaged }
        : {}),
      ...(extras?.llmAvailable !== undefined ? { llmAvailable: extras.llmAvailable } : {}),
    };
    const serialized = JSON.stringify(provisional);
    return {
      ...provisional,
      prunerBudget: measureToolPrunerBudget(serialized),
    };
  };

  // Tier 0: Full unmodified report when already safely within ceiling
  const untouched = buildEnvelope(report, false);
  if (untouched.prunerBudget.renderedChars <= MAX_SERIALIZED_REPORT_CHARS) {
    return untouched;
  }

  // Tier 1: Trim Markdown previews and long rationales on wire copies (SQLite retains full text)
  const tier1Report: DailyHarvestReport = {
    ...report,
    candidateProposals: report.candidateProposals.map((p) =>
      compactCandidateProposal(p, 240, 160),
    ),
    stagedProposals: report.stagedProposals.map((p) =>
      compactStagedProposal(p, 240, 160),
    ),
  };
  const tier1 = buildEnvelope(tier1Report, true);
  if (tier1.prunerBudget.renderedChars <= MAX_SERIALIZED_REPORT_CHARS) {
    return tier1;
  }

  // Tier 2: Drop wire `proposedMarkdown` bodies & compact `summaryJson` while keeping metadata
  const tier2Report: DailyHarvestReport = {
    ...report,
    run: {
      ...report.run,
      summaryJson: {
        sessionsScanned: report.run.sessionsScanned,
        commitsScanned: report.run.commitsScanned,
        receiptsScanned: report.run.receiptsScanned,
        proposalsSubmitted: report.run.proposalsSubmitted,
        ...(audit !== undefined
          ? {
              sweeperScope: SWEEPER_AUDIT_SCOPE_TAGS,
              contradictionCount: audit.contradictionCount,
              staleSpecCount: audit.staleSpecCount,
              noteClusterCount: audit.noteClusterCount,
              promotedNoteCount: audit.promotedNoteCount,
              corpusFindingCount: audit.findings.length,
            }
          : {}),
      },
      errorMessage:
        report.run.errorMessage !== null
          ? truncateText(report.run.errorMessage, 240)
          : null,
    },
    candidateProposals: report.candidateProposals
      .slice(0, 5)
      .map((p) => compactCandidateProposal(p, 0, 96)),
    stagedProposals: report.stagedProposals
      .slice(0, 5)
      .map((p) => compactStagedProposal(p, 0, 96)),
  };
  const tier2 = buildEnvelope(tier2Report, true);
  if (tier2.prunerBudget.renderedChars <= MAX_SERIALIZED_REPORT_CHARS) {
    return tier2;
  }

  // Tier 3: Hard floor — return run & watermark summary with empty wire proposal arrays
  const tier3Report: DailyHarvestReport = {
    ...tier2Report,
    candidateProposals: [],
    stagedProposals: [],
  };
  return buildEnvelope(tier3Report, true);
}

/* -------------------------------------------------------------------------------------------- */
/* Two-Horizon `wiki/home.md` story-drift proposals (`WOS-58`, `D009`)                          */
/* -------------------------------------------------------------------------------------------- */

/** Prompt-bounded number of completed receipts fed into one Home story synthesis. */
const HOME_STORY_MAX_RECEIPTS = 16;
/** Prompt-bounded number of newly ratified/shipped node updates fed into one synthesis. */
const HOME_STORY_MAX_UPDATED_NODES = 20;
/** Pending-card scan bound when checking for an existing coalesced Home proposal. */
const PENDING_HOME_PROPOSAL_SCAN_LIMIT = 25;
/** Home story proposals are Economy-posture drafts awaiting human ratification (`D003`). */
const HOME_STORY_PROPOSAL_CONFIDENCE = 0.65;

/** Captures the Harvester's input bundle so the Host can synthesize a Home story proposal. */
interface HomeStoryHarvestCapture {
  bundle: HarvesterInputBundle | null;
}

/** Decorates a synthesizer to record the bundle the Harvester scanned, without changing output. */
function withHarvesterInputCapture(
  inner: HarvesterSynthesizerContract,
  capture: HomeStoryHarvestCapture,
): HarvesterSynthesizerContract {
  return {
    synthesizerId: inner.synthesizerId,
    async synthesizeProposals(bundle, context) {
      capture.bundle = bundle;
      return inner.synthesizeProposals(bundle, context);
    },
  };
}

function toHomeStoryNodeUpdate(node: WikiNode): HarvesterHomeStoryNodeUpdate {
  return {
    id: node.id,
    title: node.title,
    ...(node.navTitle !== undefined ? { navTitle: node.navTitle } : {}),
    type: node.type,
    status: node.status,
    ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
    thesis: deriveHomeSourceThesis(node),
  };
}

/**
 * Selects canonical nodes touched by this harvest window that could legitimately move the `Home`
 * story: ratified decisions and shipped specs/architectures, active vision/principle/strategic-bet/
 * non-goal nodes, never `home` itself and never superseded/archived/exploratory nodes.
 */
function selectHomeStoryNodeUpdates(
  nodes: readonly WikiNode[],
  commits: readonly HarvestedGitCommit[],
): readonly HarvesterHomeStoryNodeUpdate[] {
  const idByRelativePath = new Map<string, string>();
  for (const node of nodes) {
    idByRelativePath.set(node.provenance.relativePath.replaceAll("\\", "/"), node.id);
  }

  const changedNodeIds = new Set<string>();
  for (const commit of commits) {
    for (const changedPath of commit.changedPaths) {
      const nodeId = idByRelativePath.get(changedPath.replaceAll("\\", "/"));
      if (nodeId !== undefined) {
        changedNodeIds.add(nodeId);
      }
    }
  }

  return nodes
    .filter(
      (node) =>
        changedNodeIds.has(node.id) &&
        isEligibleHomeBootstrapNode({
          id: node.id,
          type: node.type,
          status: node.status,
          ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
        }),
    )
    .slice(0, HOME_STORY_MAX_UPDATED_NODES)
    .map(toHomeStoryNodeUpdate);
}

function toHomeStoryReceiptSummary(
  receipt: CompletedWorkReceipt,
): HarvesterHomeStoryReceiptSummary {
  const outcome = (receipt.closingReceiptMarkdown ?? receipt.summaryMarkdown ?? "").trim();
  return {
    title: receipt.title,
    ...(outcome.length > 0 ? { summary: outcome } : {}),
  };
}

function buildHomeStoryProvenanceRefs(
  receipts: readonly CompletedWorkReceipt[],
  commits: readonly HarvestedGitCommit[],
): readonly ProvenanceRef[] {
  const refs: ProvenanceRef[] = receipts.slice(0, 3).map((receipt) => ({
    uri: receipt.workRef.uri,
    kind: "work-ref",
    ...(receipt.title.trim().length > 0 ? { excerpt: receipt.title.trim().slice(0, 120) } : {}),
  }));
  for (const commit of commits.slice(0, 2)) {
    refs.push({ uri: `git://commit/${commit.shortSha}`, kind: "git-commit" });
  }
  return refs;
}

interface HomeStoryStageOutcome {
  /** The coalesced `patch-node` Context Diff body (always populated when synthesis succeeds). */
  readonly candidate: ProposalSubmission;
  /** Staged card when the run persisted the proposal, `null` for dry runs and coalesced runs. */
  readonly stagedProposal: StagedProposalRecord | null;
}

interface SynthesizeHomeStoryProposalOptions {
  readonly stagingStore: StagingStoreContract;
  readonly snapshot: VaultSnapshot;
  readonly homeNode: WikiNode;
  readonly capture: HomeStoryHarvestCapture;
  readonly adapter: WikiWizLlmAdapter;
  readonly dryRun: boolean;
  readonly signal?: AbortSignal;
}

/**
 * Synthesizes at most **one** coalesced `patch-node` proposal for `wiki/home.md` from this run's
 * completed receipts and newly ratified/shipped canonical nodes, then stages it unless:
 * - the run is a preview (`dryRun: true`), in which case it is returned as a candidate draft, or
 * - a pending Home `patch-node` proposal already exists, in which case this run's story drift is
 *   coalesced into that single card instead of stacking a duplicate.
 */
async function synthesizeHomeStoryProposal(
  options: SynthesizeHomeStoryProposalOptions,
): Promise<HomeStoryStageOutcome | null> {
  const { snapshot, homeNode, capture, adapter, dryRun, stagingStore, signal } = options;
  const receipts = capture.bundle?.completedReceipts ?? [];
  const commits = capture.bundle?.commits ?? [];
  const updatedNodes = selectHomeStoryNodeUpdates(snapshot.nodes, commits);

  // Nothing in this window could have moved the durable project story.
  if (receipts.length === 0 && updatedNodes.length === 0) {
    return null;
  }

  const validNodeIds = snapshot.nodes.map((node) => node.id);
  const completion = await synthesizeHarvesterHomeStoryUpdate(
    adapter,
    {
      workspaceId: snapshot.manifest.workspace.id,
      workspaceName: snapshot.manifest.workspace.name,
      currentHomeMarkdown: homeNode.rawMarkdown,
      completedReceipts: receipts.slice(0, HOME_STORY_MAX_RECEIPTS).map(toHomeStoryReceiptSummary),
      updatedNodes,
      validNodeIds,
      maxWords: HOME_MAX_WORDS_BUDGET,
    },
    {
      validNodeIds: new Set(validNodeIds),
      maxWords: HOME_MAX_WORDS_BUDGET,
      currentHomeMarkdown: homeNode.rawMarkdown,
      ...(signal !== undefined ? { signal } : {}),
    },
  );
  assertNotAborted(signal);

  if (completion === null || !completion.shouldUpdate || completion.proposedMarkdown === undefined) {
    return null;
  }

  const proposedMarkdown = completion.proposedMarkdown;
  // Defense in depth: the parser already enforces these, but a Home proposal must never leak
  // sprint/ticket state into canonical narrative truth (`D009` Two-Horizon PM seam).
  if (
    hasMissingHomeStorySections(proposedMarkdown).length > 0 ||
    hasTwoHorizonPmLeakage(proposedMarkdown) ||
    countHomeMarkdownBodyWords(proposedMarkdown) > HOME_MAX_WORDS_BUDGET
  ) {
    return null;
  }

  const candidate: ProposalSubmission = {
    operation: "patch-node",
    targetNodeId: HOME_NODE_ID,
    candidateNodeType: homeNode.type,
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: HOME_RELATIVE_PATH,
    baseContentSha256: homeNode.provenance.contentSha256,
    proposedMarkdown,
    rationale: completion.rationale,
    producerId: DAILY_HARVESTER_PRODUCER_ID,
    modelTier: "economy",
    confidence: HOME_STORY_PROPOSAL_CONFIDENCE,
    scopes: homeNode.scopes,
    provenanceRefs: buildHomeStoryProvenanceRefs(receipts, commits),
  };

  if (dryRun) {
    return { candidate, stagedProposal: null };
  }

  const pendingHomeProposals = stagingStore.listProposals({
    status: "pending",
    targetNodeId: HOME_NODE_ID,
    limit: PENDING_HOME_PROPOSAL_SCAN_LIMIT,
  });
  if (pendingHomeProposals.some((proposal) => proposal.operation === "patch-node")) {
    // Coalesce into the existing single pending Home card rather than stacking duplicates.
    return { candidate, stagedProposal: null };
  }

  const stagedProposal = stagingStore.submitProposal(candidate);
  return { candidate, stagedProposal };
}

function appendHomeStoryProposalToReport(
  report: DailyHarvestReport,
  outcome: HomeStoryStageOutcome,
  dryRun: boolean,
): DailyHarvestReport {
  const candidateProposals = [...report.candidateProposals, outcome.candidate];
  if (dryRun || outcome.stagedProposal === null) {
    return { ...report, candidateProposals };
  }
  return {
    ...report,
    candidateProposals,
    stagedProposals: [...report.stagedProposals, outcome.stagedProposal],
    run: {
      ...report.run,
      proposalsSubmitted: report.run.proposalsSubmitted + 1,
    },
  };
}

function readCanonicalHarvestSnapshot(
  runtime: WorkspaceRuntime,
  fallbackSnapshot: VaultSnapshot,
): VaultSnapshot {
  try {
    return readVaultSnapshot({
      workspaceRoot: runtime.workspacePath,
      mode: "git-ref",
      includeInherited: true,
    });
  } catch {
    return fallbackSnapshot;
  }
}

/** Pending-card scan bound when checking for duplicate corpus hygiene proposals. */
const PENDING_CORPUS_PROPOSAL_SCAN_LIMIT = 200;

function shouldDisableLinearForPlanning(planning: WorkspacePlanningConfig | undefined): boolean {
  if (planning === undefined) {
    return false;
  }
  if (planning.mode === "knowledge-only") {
    return true;
  }
  if (planning.adapter !== undefined && planning.adapter !== "linear") {
    return true;
  }
  if (
    planning.preset !== undefined &&
    planning.preset !== "linear" &&
    planning.adapter !== "linear"
  ) {
    return true;
  }
  return false;
}

function resolvePlanningTeamKey(
  explicitTeamKey: string | undefined,
  planning: WorkspacePlanningConfig | undefined,
): string | undefined {
  if (explicitTeamKey !== undefined) {
    return explicitTeamKey;
  }
  const fromTeamKey = planning?.teamKey?.trim();
  if (fromTeamKey && fromTeamKey.length > 0) {
    return fromTeamKey;
  }
  const firstPrefix = planning?.issueKeyPrefixes?.[0]?.trim();
  if (firstPrefix && firstPrefix.length > 0) {
    return firstPrefix;
  }
  return undefined;
}

function stageCorpusProposalsIdempotently(
  runtime: WorkspaceRuntime,
  stagingStore: StagingStoreContract,
  corpusProposals: readonly ProposalSubmission[],
  dryRun: boolean,
  manifest: VaultSnapshot["manifest"],
  signal?: AbortSignal,
): {
  readonly candidateProposals: readonly ProposalSubmission[];
  readonly stagedProposals: readonly StagedProposalRecord[];
} {
  if (corpusProposals.length === 0) {
    return { candidateProposals: [], stagedProposals: [] };
  }
  if (dryRun) {
    return { candidateProposals: corpusProposals, stagedProposals: [] };
  }
  const pending = stagingStore.listProposals({
    status: "pending",
    limit: PENDING_CORPUS_PROPOSAL_SCAN_LIMIT,
  });
  const accepted = stagingStore.listProposals({
    status: "accepted",
    limit: PENDING_CORPUS_PROPOSAL_SCAN_LIMIT,
  });
  const existingKeys = new Set([
    ...pending.map((record) => `${record.operation}\u0000${record.targetNodeId}`),
    ...accepted
      .filter((record) => record.operation === "archive-node")
      .map((record) => `${record.operation}\u0000${record.targetNodeId}`),
  ]);
  const stagingDbPath = path.resolve(
    runtime.workspacePath,
    manifest.storage.stagingStore || ".wikiwiz/staging.sqlite",
  );
  const recentChangesStore = openRecentChangesStore(stagingDbPath);
  const staged: StagedProposalRecord[] = [];
  try {
    for (const proposal of corpusProposals) {
      const key = `${proposal.operation}\u0000${proposal.targetNodeId}`;
      if (existingKeys.has(key)) {
        continue;
      }
      try {
        // `D019` §2: route Sweeper cleanup through `submitProposal` so `housekeeping`
        // (archiving promoted/duplicate notes) auto-saves under `balanced` with a receipt.
        const result = submitProposal(
          runtime,
          { submission: proposal },
          signal,
          { recentChangesStore },
        );
        staged.push(result.proposal);
        existingKeys.add(key);
      } catch {
        // Best-effort per-proposal staging: never fail an otherwise healthy Sweep.
      }
    }
  } finally {
    recentChangesStore.close();
  }
  return { candidateProposals: corpusProposals, stagedProposals: staged };
}

/** Canonical Sweeper corpus-audit & session-review dimensions recorded in run receipts (`D023`). */
export const SWEEPER_AUDIT_SCOPE_TAGS = [
  "finished-sessions",
  "contradictions",
  "duplicate-notes",
  "stale-specs",
  "promoted-notes",
  "home-story",
] as const;

function appendCorpusProposalsToReport(
  report: DailyHarvestReport,
  candidates: readonly ProposalSubmission[],
  staged: readonly StagedProposalRecord[],
  audit: SweeperCorpusAudit,
  extras?: {
    readonly llmAvailable?: boolean;
    readonly plane?: BackgroundAiPlane;
  },
): DailyHarvestReport {
  const enrichedSummaryJson: Record<string, unknown> = {
    ...report.run.summaryJson,
    sweeperScope: SWEEPER_AUDIT_SCOPE_TAGS,
    sessionsScanned: report.run.sessionsScanned,
    contradictionCount: audit.contradictionCount,
    staleSpecCount: audit.staleSpecCount,
    noteClusterCount: audit.noteClusterCount,
    promotedNoteCount: audit.promotedNoteCount,
    corpusFindingCount: audit.findings.length,
    corpusProposalsStaged: staged.length,
    ...(extras?.llmAvailable !== undefined ? { llmAvailable: extras.llmAvailable } : {}),
    ...(extras?.plane !== undefined ? { planeA: extras.plane } : {}),
  };
  return {
    ...report,
    candidateProposals: [...report.candidateProposals, ...candidates],
    stagedProposals: [...report.stagedProposals, ...staged],
    run: {
      ...report.run,
      proposalsSubmitted: report.run.proposalsSubmitted + staged.length,
      summaryJson: enrichedSummaryJson,
    },
  };
}

export async function metabolismRunNow(
  runtime: WorkspaceRuntime,
  params: MetabolismRunNowParams,
  signal?: AbortSignal,
  hooks: MetabolismServiceHooks = {},
): Promise<MetabolismRunNowResult> {
  assertNotAborted(signal);
  const dryRun = resolveOptionalBoolean(params.dryRun, "dryRun") ?? false;
  const forceNoLinear = resolveOptionalBoolean(params.noLinear, "noLinear") ?? false;
  const maxProposals = resolveOptionalMaxProposals(params.maxProposals);
  const sinceIso = resolveOptionalIso(params.sinceIso, "sinceIso");
  const untilIso = resolveOptionalIso(params.untilIso, "untilIso");
  const explicitTeamKey = resolveOptionalTeamKey(params.teamKey);

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  const harvestSnapshot = readCanonicalHarvestSnapshot(runtime, prepared.snapshot);
  const planning = harvestSnapshot.manifest.planning;
  const planningDisablesLinear = shouldDisableLinearForPlanning(planning);
  const teamKey = resolvePlanningTeamKey(explicitTeamKey, planning);

  const envApiKey = planningDisablesLinear
    ? ""
    : ((hooks.readLinearApiKey ? hooks.readLinearApiKey() : process.env.LINEAR_API_KEY)?.trim() ??
      "");
  const effectiveNoLinear = forceNoLinear || planningDisablesLinear || envApiKey.length === 0;

  const executionAdapter: FullExecutionAdapterContract | null = effectiveNoLinear
    ? null
    : hooks.createLinearAdapter
      ? hooks.createLinearAdapter(envApiKey)
      : new LinearExecutionAdapter({ apiKey: envApiKey });

  const harvestNodesById = new Map<string, WikiNode>();
  for (const node of harvestSnapshot.nodes) {
    harvestNodesById.set(node.id, node);
  }
  const harvester =
    hooks.dailyHarvester ??
    createDailyHarvester({
      canAutoRebase: (record) => {
        const currentTarget = harvestNodesById.get(record.targetNodeId) ?? null;
        return (
          evaluateProposalRebase(record, currentTarget, {
            workspacePath: runtime.workspacePath,
          }).rebaseStatus === "auto-rebased"
        );
      },
    });

  const canonicalHomeNode = harvestSnapshot.nodes.find((node) => node.id === HOME_NODE_ID) ?? null;
  const homeStoryAdapter = hooks.llm;
  const llmAvailable = homeStoryAdapter !== undefined && homeStoryAdapter.isAvailable();
  const homeStoryActive = canonicalHomeNode !== null && llmAvailable;
  const homeStoryCapture: HomeStoryHarvestCapture = { bundle: null };
  const effectiveSynthesizer = homeStoryActive
    ? withHarvesterInputCapture(
        hooks.synthesizer ?? new DeterministicRuleSynthesizer(),
        homeStoryCapture,
      )
    : hooks.synthesizer;

  const report = await harvester.runDailyHarvest({
    workspaceRoot: runtime.workspacePath,
    dryRun,
    vaultSource: { readSnapshot: () => harvestSnapshot },
    indexStore: prepared.indexStore,
    stagingStore: prepared.stagingStore,
    telemetryStore: prepared.telemetryStore,
    executionAdapter,
    ...(effectiveSynthesizer !== undefined ? { synthesizer: effectiveSynthesizer } : {}),
    ...(maxProposals !== undefined ? { maxProposals } : {}),
    ...(sinceIso !== undefined ? { sinceIso } : {}),
    ...(untilIso !== undefined ? { untilIso } : {}),
    ...(teamKey !== undefined ? { teamKey } : {}),
    ...(signal !== undefined ? { signal } : {}),
  });

  assertNotAborted(signal);

  // `D010` / `D016` Sweeper v1.0: audit the corpus for contradictions, stale specs, promoted
  // exploratory notes, and duplicate note clusters, staging low-noise Inbox cleanup drafts
  // idempotently when `!dryRun`.
  const sweeperAudit = await auditSweeperCorpus(harvestSnapshot, signal);
  assertNotAborted(signal);

  const corpusStaged = stageCorpusProposalsIdempotently(
    runtime,
    prepared.stagingStore,
    sweeperAudit.proposals,
    dryRun,
    harvestSnapshot.manifest,
    signal,
  );
  let augmentedReport = appendCorpusProposalsToReport(
    report,
    corpusStaged.candidateProposals,
    corpusStaged.stagedProposals,
    sweeperAudit,
    {
      llmAvailable,
      ...(hooks.plane !== undefined ? { plane: hooks.plane } : {}),
    },
  );

  if (
    homeStoryActive &&
    canonicalHomeNode !== null &&
    homeStoryAdapter !== undefined &&
    homeStoryCapture.bundle !== null
  ) {
    try {
      const homeStoryOutcome = await synthesizeHomeStoryProposal({
        stagingStore: prepared.stagingStore,
        snapshot: harvestSnapshot,
        homeNode: canonicalHomeNode,
        capture: homeStoryCapture,
        adapter: homeStoryAdapter,
        dryRun,
        ...(signal !== undefined ? { signal } : {}),
      });
      if (homeStoryOutcome !== null) {
        augmentedReport = appendHomeStoryProposalToReport(augmentedReport, homeStoryOutcome, dryRun);
      }
    } catch {
      // Home story synthesis is best-effort: never fail an otherwise healthy harvest because the
      // auxiliary narrative call or its staging write was unavailable.
      assertNotAborted(signal);
    }
  }

  assertNotAborted(signal);
  return boundHarvestReportForPruner(augmentedReport, effectiveNoLinear, sweeperAudit, {
    corpusProposalsStaged: corpusStaged.stagedProposals.length,
    llmAvailable,
  });
}
