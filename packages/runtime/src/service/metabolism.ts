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

import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  AMBIENT_SIGNAL_PROMOTION_THRESHOLD,
  DAILY_HARVESTER_PRODUCER_ID,
  DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD,
  DeterministicRuleSynthesizer,
  LinearExecutionAdapter,
  SWEEP_LEASE_DEFAULT_TTL_MS,
  auditDrift,
  buildPromotedNoteArchiveProposal,
  buildSymbolStalenessProposals,
  createDailyHarvester,
  createGardenerGraph,
  detectPromotedExploratoryNotes,
  detectSymbolStaleness,
  openRecentChangesStore,
  readSymbolStalenessDiffsFromGit,
  readVaultSnapshot,
} from "@wikiwiz/core";
import {
  auditVaultEntropy,
  findOverlappingScopeCandidates,
  recordLandmineFrictionHit,
} from "@wikiwiz/core/gardener/drift-audit.js";
import type {
  OverlappingScopeCandidate,
  TelemetryMetaDatabaseLike,
} from "@wikiwiz/core/gardener/drift-audit.js";
import type { SymbolStalenessCommitDiff } from "@wikiwiz/core";
import { evaluateProposalRebase, submitProposal } from "./proposals.js";
import type {
  AmbientSignalRecord,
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
  SemanticContradictionFinding,
  SemanticContradictionSeverity,
  StagedProposalRecord,
  StagingStoreContract,
  SweepJournalRecord,
  SweepJournalSkippedItem,
  SweeperCorpusFinding,
  SymbolStalenessFinding,
  TelemetryStore,
  VaultEntropyReport,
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
import { resolveVaultLocation } from "../vault.js";
import { resolveWikiWizHomeDir } from "../workspace-registry.js";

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
  /** Optional explicit lease owner ID for single-flight Sweep coordination (`WOS-206`). */
  readonly leaseOwnerId?: string;
  /**
   * Optional linked code-repository root for `managed-separate` vaults (`D018`, `D023` §6) so
   * commits, symbol-staleness diffs, and transcripts scan the project repo while the vault snapshot
   * reads from `runtime.workspacePath`. Auto-resolved via `resolveVaultLocation` when omitted.
   */
  readonly projectRoot?: string;
  /** Optional `$WIKIWIZ_HOME` override used when resolving `managed-separate` project bindings. */
  readonly homeDir?: string;
  /** Optional environment override used when resolving `managed-separate` project bindings. */
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Classifies whether a signal MUST bypass the ambient repeat accumulator and stage immediately
 * on sighting #1 (`D007`, `D019`, `D023`, `WOS-206`).
 *
 * Explicit human rulings (`decision-hint`, `userDirectedQuote`, `isExplicitHumanRuling`) and
 * empirically verified runtime bugs (`landmine-trap`, `isVerifiedBug`) always stage immediately;
 * only passive, unstated ambient patterns wait for `AMBIENT_SIGNAL_PROMOTION_THRESHOLD` (`2`).
 */
export function shouldStageSignalImmediately(signal: {
  readonly kind?: string;
  readonly isExplicitHumanRuling?: boolean;
  readonly hasUserDirectedQuote?: boolean;
  readonly isVerifiedBug?: boolean;
}): boolean {
  if (
    signal.isExplicitHumanRuling === true ||
    signal.hasUserDirectedQuote === true ||
    signal.isVerifiedBug === true
  ) {
    return true;
  }
  return signal.kind === "decision-hint" || signal.kind === "landmine-trap";
}

export interface EvaluateAmbientSignalInput {
  readonly topicKey: string;
  readonly evidenceRef?: string;
  readonly evidenceRefs?: readonly string[];
  readonly kind?: string;
  readonly isExplicitHumanRuling?: boolean;
  readonly hasUserDirectedQuote?: boolean;
  readonly isVerifiedBug?: boolean;
  readonly observedAt?: string;
}

export interface EvaluateAmbientSignalResult {
  readonly stageImmediately: boolean;
  readonly reason: "explicit-or-verified-bypass" | "ambient-threshold-met" | "ambient-accumulated";
  readonly record?: AmbientSignalRecord;
}

/**
 * Routes explicit human rulings and verified bugs straight to immediate staging while
 * accumulating passive ambient observations until `count >= AMBIENT_SIGNAL_PROMOTION_THRESHOLD` (`2`).
 */
export function evaluateAmbientOrExplicitSignal(
  telemetryStore: Pick<TelemetryStore, "recordAmbientSignal" | "promoteAmbientSignal">,
  workspaceId: string,
  input: EvaluateAmbientSignalInput,
): EvaluateAmbientSignalResult {
  if (shouldStageSignalImmediately(input)) {
    return { stageImmediately: true, reason: "explicit-or-verified-bypass" };
  }
  const recorded = telemetryStore.recordAmbientSignal(workspaceId, {
    topicKey: input.topicKey,
    ...(input.evidenceRef !== undefined ? { evidenceRef: input.evidenceRef } : {}),
    ...(input.evidenceRefs !== undefined ? { evidenceRefs: input.evidenceRefs } : {}),
    ...(input.observedAt !== undefined ? { observedAt: input.observedAt } : {}),
  });
  if (recorded.count >= AMBIENT_SIGNAL_PROMOTION_THRESHOLD) {
    const promoted =
      telemetryStore.promoteAmbientSignal(workspaceId, input.topicKey, input.observedAt) ??
      recorded;
    return { stageImmediately: true, reason: "ambient-threshold-met", record: promoted };
  }
  return { stageImmediately: false, reason: "ambient-accumulated", record: recorded };
}

function collectDismissedSweepTopicKeys(journal: SweepJournalRecord | null): ReadonlySet<string> {
  const keys = new Set<string>();
  if (journal === null) {
    return keys;
  }
  for (const entry of journal.entries) {
    for (const item of entry.skippedItems) {
      if (item.dismissedAt !== undefined && item.dismissedAt.trim().length > 0) {
        keys.add(item.topicKey);
      } else if (/dismiss/iu.test(item.reason)) {
        keys.add(item.topicKey);
      }
    }
  }
  return keys;
}

function sweepProposalTopicKey(proposal: ProposalSubmission): string {
  return `${proposal.operation}:${proposal.targetNodeId}`;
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
  /** Exact symbol/file-path staleness findings from landed diffs (`WOS-208`). */
  readonly symbolStalenessFindings?: readonly SymbolStalenessFinding[];
  /** Implicit semantic contradiction findings from Plane A LLM review (`WOS-208`). */
  readonly semanticContradictions?: readonly SemanticContradictionFinding[];
  /** Vault Entropy & Code-over-Doc self-audit report (`WOS-208`). */
  readonly vaultEntropy?: VaultEntropyReport;
}

export interface AuditSweeperCorpusOptions {
  /** Pending proposals checked against overlapping live `ratified-decision` / `spec` nodes. */
  readonly pendingProposals?: readonly StagedProposalRecord[];
  /** Optional Plane A LLM adapter for implicit semantic contradiction checks (`D023`). */
  readonly llm?: WikiWizLlmAdapter;
  /** Optional telemetry database handle for reading `landmine_friction:` records. */
  readonly telemetryStore?: TelemetryMetaDatabaseLike;
  /** Optional workspace root used to read bounded Git commit diffs for symbol staleness. */
  readonly workspaceRoot?: string;
  /** Optional pre-loaded commit diffs (test seam; bypasses Git when supplied). */
  readonly commitDiffsOverride?: readonly SymbolStalenessCommitDiff[];
  /** Optional max number of overlapping pairs sent to the LLM (`default: 8`). */
  readonly maxSemanticPairs?: number;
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

const MAX_SEMANTIC_CONTRADICTION_PAIRS = 8;

function parseSemanticContradictionResponse(
  rawText: string,
  candidate: OverlappingScopeCandidate,
): SemanticContradictionFinding | null {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as {
      readonly contradicts?: unknown;
      readonly severity?: unknown;
      readonly explanation?: unknown;
      readonly suggestedResolution?: unknown;
    };
    if (parsed.contradicts !== true) {
      return null;
    }
    const severity: SemanticContradictionSeverity =
      parsed.severity === "high" ? "high" : "medium";
    const explanation =
      typeof parsed.explanation === "string" && parsed.explanation.trim().length > 0
        ? parsed.explanation.trim().slice(0, 400)
        : `Pending proposal for \`${candidate.proposal.targetNodeId}\` appears to conflict with \`${candidate.conflictingNode.id}\`.`;
    const suggestedResolution =
      typeof parsed.suggestedResolution === "string" && parsed.suggestedResolution.trim().length > 0
        ? parsed.suggestedResolution.trim().slice(0, 300)
        : "Review both documents together and amend or supersede the conflicting ruling before approving.";
    return {
      proposalId: candidate.proposal.proposalId,
      targetNodeId: candidate.proposal.targetNodeId,
      conflictingNodeId: candidate.conflictingNode.id,
      conflictingNodeTitle: candidate.conflictingNode.title,
      overlappingScopes: candidate.overlappingScopes,
      severity,
      explanation,
      suggestedResolution,
    };
  } catch {
    return null;
  }
}

async function detectSemanticContradictionsWithLlm(
  candidates: readonly OverlappingScopeCandidate[],
  llm: WikiWizLlmAdapter,
  signal?: AbortSignal,
): Promise<readonly SemanticContradictionFinding[]> {
  if (candidates.length === 0 || !llm.isAvailable()) {
    return [];
  }
  const findings: SemanticContradictionFinding[] = [];
  for (const candidate of candidates.slice(0, MAX_SEMANTIC_CONTRADICTION_PAIRS)) {
    assertNotAborted(signal);
    const proposalExcerpt = (candidate.proposal.proposedMarkdown || candidate.proposal.rationale).slice(0, 1200);
    const nodeExcerpt = (candidate.conflictingNode.body || candidate.conflictingNode.rawMarkdown).slice(0, 1200);
    try {
      const response = await llm.complete(
        {
          system:
            "You are a concise knowledge-graph contradiction auditor. Compare a proposed draft against an existing ratified decision or spec sharing the same scope. Reply ONLY with strict JSON: {\"contradicts\": boolean, \"severity\": \"high\"|\"medium\", \"explanation\": string, \"suggestedResolution\": string}. Report contradicts=true only when the two make genuinely incompatible claims or rules.",
          user: [
            `Overlapping scopes: ${candidate.overlappingScopes.join(", ")}`,
            `Proposed draft (target=${candidate.proposal.targetNodeId}):\n${proposalExcerpt}`,
            `Existing ${candidate.conflictingNode.status} ${candidate.conflictingNode.type} (${candidate.conflictingNode.id} — ${candidate.conflictingNode.title}):\n${nodeExcerpt}`,
          ].join("\n\n"),
          maxTokens: 256,
          temperature: 0,
          purpose: "semantic-contradiction-audit",
        },
        {
          ...(signal !== undefined ? { signal } : {}),
        },
      );
      if (response === null) {
        continue;
      }
      const finding = parseSemanticContradictionResponse(response, candidate);
      if (finding !== null) {
        findings.push(finding);
      }
    } catch {
      assertNotAborted(signal);
      // Best-effort Plane A check: degrade cleanly on offline/provider errors.
    }
  }
  return findings;
}

/**
 * Runs the corpus-wide half of one `Sweep` pass (`D010`, `D016`, `WOS-114`, `WOS-208`).
 *
 * Pure and side-effect free: returns counts, structured `SweeperCorpusFinding` items, and
 * actionable `archive-node` / `flag-needs-review` `ProposalSubmission` drafts that
 * `metabolismRunNow` stages idempotently into `.wikiwiz/staging.sqlite` (when `!dryRun`).
 */
export async function auditSweeperCorpus(
  snapshot: VaultSnapshot,
  signal?: AbortSignal,
  options: AuditSweeperCorpusOptions = {},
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

  // Exact backticked symbol & file-path staleness across recent commits (`WOS-208`).
  const commitDiffs =
    options.commitDiffsOverride !== undefined
      ? options.commitDiffsOverride
      : options.workspaceRoot !== undefined
        ? readSymbolStalenessDiffsFromGit(options.workspaceRoot, {
            canonicalRef: snapshot.manifest.storage.canonicalRef || "refs/heads/main",
            limit: 15,
          })
        : [];
  const symbolStalenessFindings = detectSymbolStaleness({
    nodes: snapshot.nodes,
    commitDiffs,
  });
  for (const finding of symbolStalenessFindings) {
    staleSpecNodeIds.add(finding.nodeId);
    findings.push({
      kind: "stale-spec",
      nodeId: finding.nodeId,
      relatedNodeIds: [],
      summary: `${finding.nodeId} references ${finding.changeKind} ${finding.matchKind} \`${finding.symbolOrPath}\` (${finding.commitSha.slice(0, 7)}).`,
      proposedOperation: "flag-needs-review",
    });
  }
  for (const proposal of buildSymbolStalenessProposals(snapshot.nodes, symbolStalenessFindings, {
    producerId: DAILY_HARVESTER_PRODUCER_ID,
    modelTier: "economy",
  })) {
    pushProposalOnce(proposal);
  }

  // Overlapping-scope implicit semantic contradiction check via Plane A LLM (`D023`, `WOS-208`).
  let semanticContradictions: readonly SemanticContradictionFinding[] = [];
  if (
    options.llm !== undefined &&
    options.llm.isAvailable() &&
    options.pendingProposals !== undefined &&
    options.pendingProposals.length > 0
  ) {
    const overlappingPairs = findOverlappingScopeCandidates(
      options.pendingProposals,
      snapshot.nodes,
      { maxPairs: options.maxSemanticPairs ?? MAX_SEMANTIC_CONTRADICTION_PAIRS },
    );
    semanticContradictions = await detectSemanticContradictionsWithLlm(
      overlappingPairs,
      options.llm,
      signal,
    );
    for (const conflict of semanticContradictions) {
      contradictionCount += 1;
      findings.push({
        kind: "unaddressed-contradiction",
        nodeId: conflict.conflictingNodeId,
        relatedNodeIds: [conflict.targetNodeId],
        summary: `Implicit contradiction (${conflict.severity}) between staged proposal for \`${conflict.targetNodeId}\` and \`${conflict.conflictingNodeId}\`: ${conflict.explanation}`,
        proposedOperation: "flag-needs-review",
      });
      const conflictingNode = nodesById.get(conflict.conflictingNodeId);
      if (
        conflictingNode !== undefined &&
        conflictingNode.provenance?.inherited !== true &&
        conflictingNode.rawMarkdown.startsWith("---")
      ) {
        const proposal = buildSweepFlagNeedsReviewProposal(
          conflictingNode,
          `Semantic contradiction (${conflict.severity}) with staged proposal \`${conflict.proposalId}\` targeting \`${conflict.targetNodeId}\`: ${conflict.explanation} ${conflict.suggestedResolution}`,
          [conflict.targetNodeId],
        );
        pushProposalOnce({
          ...proposal,
          structuredPatch: {
            semanticContradiction: conflict,
          },
        });
      }
    }
  }

  // Vault Entropy & Code-over-Doc self-audit (`WOS-208`).
  const vaultEntropy = auditVaultEntropy(snapshot, {
    ...(options.telemetryStore !== undefined
      ? { telemetryStore: options.telemetryStore, workspaceId: snapshot.manifest.workspace.id }
      : {}),
  });

  return {
    contradictionCount,
    staleSpecCount: staleSpecNodeIds.size,
    noteClusterCount: duplicateClusters.length,
    promotedNoteCount: promotedNotes.length,
    promotedNotes,
    findings,
    proposals,
    symbolStalenessFindings,
    semanticContradictions,
    vaultEntropy,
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
  sweepRunId?: string,
  dismissedTopicKeys?: ReadonlySet<string>,
  ambientContext?: {
    readonly telemetryStore: Pick<TelemetryStore, "recordAmbientSignal" | "promoteAmbientSignal">;
    readonly workspaceId: string;
  },
): {
  readonly candidateProposals: readonly ProposalSubmission[];
  readonly stagedProposals: readonly StagedProposalRecord[];
  readonly autoSavedChangeIds: readonly string[];
  readonly skippedItems: readonly SweepJournalSkippedItem[];
} {
  if (corpusProposals.length === 0) {
    return {
      candidateProposals: [],
      stagedProposals: [],
      autoSavedChangeIds: [],
      skippedItems: [],
    };
  }
  if (dryRun) {
    return {
      candidateProposals: corpusProposals,
      stagedProposals: [],
      autoSavedChangeIds: [],
      skippedItems: [],
    };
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
  const autoSavedChangeIds: string[] = [];
  const skippedItems: SweepJournalSkippedItem[] = [];
  try {
    for (const proposal of corpusProposals) {
      const key = `${proposal.operation}\u0000${proposal.targetNodeId}`;
      const topicKey = sweepProposalTopicKey(proposal);
      if (
        dismissedTopicKeys !== undefined &&
        (dismissedTopicKeys.has(topicKey) || dismissedTopicKeys.has(proposal.targetNodeId))
      ) {
        skippedItems.push({ topicKey, reason: "dismissed-in-prior-sweep" });
        continue;
      }
      if (existingKeys.has(key)) {
        skippedItems.push({ topicKey, reason: "already-staged-or-accepted" });
        continue;
      }
      if (ambientContext !== undefined) {
        const patch = proposal.structuredPatch;
        const isPassiveAmbient =
          patch !== undefined &&
          patch !== null &&
          (patch.signalKind === "ambient-observation" || patch.ambientSignal === true);
        const signalResult = evaluateAmbientOrExplicitSignal(
          ambientContext.telemetryStore,
          ambientContext.workspaceId,
          {
            topicKey,
            kind: isPassiveAmbient
              ? "ambient-observation"
              : proposal.candidateNodeType === "landmine"
                ? "landmine-trap"
                : "decision-hint",
            isVerifiedBug: !isPassiveAmbient,
            hasUserDirectedQuote:
              typeof proposal.userDirectedQuote === "string" &&
              proposal.userDirectedQuote.trim().length > 0,
            evidenceRef:
              proposal.provenanceRefs[0]?.uri ?? `sweep://${sweepRunId ?? "run"}/${topicKey}`,
          },
        );
        if (!signalResult.stageImmediately) {
          skippedItems.push({ topicKey, reason: "ambient-accumulated" });
          continue;
        }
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
        if (result.changeId !== undefined && result.changeId.length > 0) {
          autoSavedChangeIds.push(result.changeId);
          if (sweepRunId !== undefined && sweepRunId.length > 0) {
            try {
              recentChangesStore.database
                .prepare("UPDATE recent_changes SET sweep_run_id = ? WHERE change_id = ?")
                .run(sweepRunId, result.changeId);
            } catch {
              // Best-effort sweep_run_id tagging: receipt is already safely persisted.
            }
          }
        }
        staged.push(result.proposal);
        existingKeys.add(key);
      } catch {
        // Best-effort per-proposal staging: never fail an otherwise healthy Sweep.
      }
    }
  } finally {
    recentChangesStore.close();
  }
  return {
    candidateProposals: corpusProposals,
    stagedProposals: staged,
    autoSavedChangeIds,
    skippedItems,
  };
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
    ...(audit.symbolStalenessFindings !== undefined
      ? { symbolStalenessCount: audit.symbolStalenessFindings.length }
      : {}),
    ...(audit.semanticContradictions !== undefined
      ? { semanticContradictionCount: audit.semanticContradictions.length }
      : {}),
    ...(audit.vaultEntropy !== undefined
      ? {
          vaultEntropy: {
            metrics: audit.vaultEntropy.metrics,
            findingCount: audit.vaultEntropy.findings.length,
          },
        }
      : {}),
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
  const workspaceId = harvestSnapshot.manifest.workspace.id;
  const sweepRunId = randomUUID();
  const sweepStartedAt = new Date().toISOString();
  const leaseOwnerId = hooks.leaseOwnerId ?? `pid:${process.pid}:${sweepRunId}`;

  const planning = harvestSnapshot.manifest.planning;
  const planningDisablesLinear = shouldDisableLinearForPlanning(planning);
  const teamKey = resolvePlanningTeamKey(explicitTeamKey, planning);

  const envApiKey = planningDisablesLinear
    ? ""
    : ((hooks.readLinearApiKey ? hooks.readLinearApiKey() : process.env.LINEAR_API_KEY)?.trim() ??
      "");
  const effectiveNoLinear = forceNoLinear || planningDisablesLinear || envApiKey.length === 0;

  let leaseAcquired = false;
  if (!dryRun) {
    const leaseResult = prepared.telemetryStore.acquireSweepLease(
      workspaceId,
      leaseOwnerId,
      SWEEP_LEASE_DEFAULT_TTL_MS,
      { runId: sweepRunId },
    );
    if (!leaseResult.acquired) {
      const skippedReport: DailyHarvestReport = {
        run: {
          runId: sweepRunId,
          workspaceId,
          cadence: "daily-harvester",
          modelTier: "economy",
          status: "skipped",
          windowSince: sinceIso ?? null,
          windowUntil: untilIso ?? sweepStartedAt,
          sourceCommitSha: harvestSnapshot.commitSha,
          sessionsScanned: 0,
          commitsScanned: 0,
          receiptsScanned: 0,
          proposalsSubmitted: 0,
          proposalsCoalesced: 0,
          findingsQuarantined: 0,
          summaryJson: {
            skippedReason: "sweep-lease-held",
            activeLeaseOwnerId: leaseResult.activeLease.ownerId,
            activeLeaseExpiresAt: leaseResult.activeLease.expiresAt,
          },
          errorMessage: null,
          startedAt: sweepStartedAt,
          completedAt: new Date().toISOString(),
        },
        dryRun: false,
        candidateProposals: [],
        stagedProposals: [],
        coalescedCount: 0,
        watermark: prepared.telemetryStore.getMetabolismWatermark(workspaceId, "daily-harvester"),
      };
      return {
        ...skippedReport,
        noLinear: effectiveNoLinear,
        statusLine: "Sweep already in progress — skipped duplicate run.",
        prunerBudget: measureToolPrunerBudget(""),
        truncatedForPruner: false,
      };
    }
    leaseAcquired = true;
  }

  try {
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

    const priorJournal = prepared.telemetryStore.getSweepJournal(workspaceId);
    const dismissedTopicKeys = collectDismissedSweepTopicKeys(priorJournal);

    let sourceWorkspaceRoot = runtime.workspacePath;
    if (typeof hooks.projectRoot === "string" && hooks.projectRoot.trim().length > 0) {
      sourceWorkspaceRoot = path.resolve(hooks.projectRoot.trim());
    } else {
      try {
        const resolvedHomeDir =
          hooks.homeDir ??
          (hooks.env !== undefined ? resolveWikiWizHomeDir(hooks.env) : undefined);
        const location = resolveVaultLocation(runtime.workspacePath, {
          ...(resolvedHomeDir !== undefined ? { homeDir: resolvedHomeDir } : {}),
        });
        if (location.mode === "managed-separate" && location.projectRoot.trim().length > 0) {
          sourceWorkspaceRoot = path.resolve(location.projectRoot);
        }
      } catch {
        // Fall back to `runtime.workspacePath` when storage bindings are unavailable.
      }
    }

    const report = await harvester.runDailyHarvest({
      workspaceRoot: sourceWorkspaceRoot,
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

    // `D010` / `D016` / `WOS-208` Sweeper audit: contradictions (explicit + overlapping-scope
    // semantic when Plane A LLM is active), exact symbol/path staleness, promoted exploratory notes,
    // duplicate clusters, and Vault Entropy / Code-over-Doc metrics.
    const pendingForContradictionAudit = prepared.stagingStore.listProposals({
      status: "pending",
      limit: PENDING_CORPUS_PROPOSAL_SCAN_LIMIT,
    });
    const sweeperAudit = await auditSweeperCorpus(harvestSnapshot, signal, {
      pendingProposals: pendingForContradictionAudit,
      ...(homeStoryAdapter !== undefined ? { llm: homeStoryAdapter } : {}),
      telemetryStore: prepared.telemetryStore,
      workspaceRoot: sourceWorkspaceRoot,
    });
    assertNotAborted(signal);

    // Record silent landmine friction hits when a Sweep flags a landmine as stale (`WOS-208`).
    if (!dryRun && sweeperAudit.symbolStalenessFindings !== undefined) {
      for (const staleFinding of sweeperAudit.symbolStalenessFindings) {
        const node = harvestNodesById.get(staleFinding.nodeId);
        if (node?.type === "landmine") {
          try {
            recordLandmineFrictionHit(
              prepared.telemetryStore,
              workspaceId,
              staleFinding.nodeId,
              `symbol-staleness:${staleFinding.symbolOrPath}`,
              sweepStartedAt,
            );
          } catch {
            // Best-effort friction tracking.
          }
        }
      }
    }

    const corpusStaged = stageCorpusProposalsIdempotently(
      runtime,
      prepared.stagingStore,
      sweeperAudit.proposals,
      dryRun,
      harvestSnapshot.manifest,
      signal,
      sweepRunId,
      dismissedTopicKeys,
      dryRun ? undefined : { telemetryStore: prepared.telemetryStore, workspaceId },
    );
    // Record passive single-hit unresolved `context_misses` in the ambient accumulator so
    // recurring uncovered scopes build cross-sweep evidence without double-counting a miss (`WOS-206`).
    if (!dryRun) {
      try {
        const unresolvedMisses = prepared.telemetryStore.listUnresolvedContextMisses(50);
        for (const miss of unresolvedMisses) {
          const evidenceRef = `context-miss://${miss.missId}`;
          for (const scope of miss.requestedScopes) {
            const topicKey = `context-miss:${scope}`;
            const existing = prepared.telemetryStore.getAmbientSignal(workspaceId, topicKey);
            if (existing?.evidenceRefs.includes(evidenceRef)) {
              continue;
            }
            evaluateAmbientOrExplicitSignal(prepared.telemetryStore, workspaceId, {
              topicKey,
              kind: "ambient-observation",
              evidenceRef,
              observedAt: miss.createdAt,
            });
          }
        }
      } catch {
        // Best-effort passive ambient accumulation: never fail an otherwise healthy Sweep.
      }
    }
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

    if (!dryRun) {
      prepared.telemetryStore.appendSweepJournalEntry(workspaceId, {
        runId: sweepRunId,
        startedAt: sweepStartedAt,
        finishedAt: new Date().toISOString(),
        commitRange: {
          sinceSha: report.watermark?.lastCommitSha ?? null,
          headSha: report.run.sourceCommitSha ?? harvestSnapshot.commitSha ?? null,
        },
        sessionRange: {
          sinceIso: report.run.windowSince ?? null,
          untilIso: report.run.windowUntil,
        },
        stagedProposalIds: augmentedReport.stagedProposals.map((p) => p.proposalId),
        autoSavedChangeIds: corpusStaged.autoSavedChangeIds,
        skippedItems: corpusStaged.skippedItems,
      });
    }

    assertNotAborted(signal);
    return boundHarvestReportForPruner(augmentedReport, effectiveNoLinear, sweeperAudit, {
      corpusProposalsStaged: corpusStaged.stagedProposals.length,
      llmAvailable,
    });
  } finally {
    if (leaseAcquired) {
      prepared.telemetryStore.releaseSweepLease(workspaceId, leaseOwnerId);
    }
  }
}
