/**
 * `telemetry.catchUp` Host handler (`WOS-25`, `src/host/service/catchup.ts`).
 *
 * Powers Sprint 2's Dark-Cockpit Chapter Spine and chronological `Catch up` feed (`D005`):
 * - Pending `StagedProposalRecord` summaries + distinct `pendingTargetNodeIds` for spine dots.
 * - Unresolved `ContextMissRecord`s deterministically clustered by scope/domain (`BlindSpotCluster`).
 * - Recent `ProposalReviewTelemetryEvent` certifications (`accept` / `edit-and-ratify`).
 * - Latest `MetabolismRunRecord` + Harvester schedule metadata for the 1-line spine footer.
 */

import { parseScopeSelector } from "@wikiwiz/core";
import type {
  ContextMissRecord,
  ProposalReviewTelemetryEvent,
  ScopeSelector,
  StagedProposalRecord,
  VaultSnapshot,
  WikiNode,
} from "@wikiwiz/core";

import { evaluateProposalRebase } from "./proposals.js";

import {
  buildProposalPlainSummary,
  stripCaptureProvenanceFooter,
} from "../prompts.js";
import { createUninitializedWorkspaceSummary, WIKIWEB_SCOPE_MODES } from "../contracts.js";
import type {
  BlindSpotCluster,
  HarvesterScheduleHint,
  PendingProposalSummary,
  TelemetryCatchUpParams,
  TelemetryCatchUpResult,
  WikiWebScopeMode,
} from "../contracts.js";
import { DAILY_HARVESTER_TITLE } from "../metabolism/templates.js";
import { validationError } from "../errors.js";
import { isExistingUninitializedWorkspaceDir } from "../onboarding.js";
import { buildProposalHumanBriefForRecord } from "../proposal-brief.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";

const DEFAULT_PROPOSAL_LIMIT = 50;
const MAX_PROPOSAL_LIMIT = 200;

const DEFAULT_MISS_LIMIT = 100;
const MAX_MISS_LIMIT = 500;

const DEFAULT_REVIEW_EVENT_LIMIT = 20;
const MAX_REVIEW_EVENT_LIMIT = 100;

const MAX_SAMPLE_QUERIES_PER_CLUSTER = 3;

const REDUNDANT_TITLE_PREFIX =
  /^(?:Spec|Specification|Architecture|Playbook|Landmine|Killed\s+Approach|Non-Goal|Glossary|Principle|Vision|Exploratory\s+Note)\s*:\s*/iu;

const DECISION_CODE_PREFIX = /^(D[0-9]{3,4})\s*:\s*(.+)$/u;

/**
 * Honest Sweeper schedule state (`D010`, `WOS-64`).
 *
 * WikiWiz mounts **no** background `Automation task` by default: scheduled scans exist only when a
 * human activates a `schedule_create` template. Advertising `"6:00 am"` made the footer promise a
 * routine that never ran, so the unscheduled default is `Sweeper · Manual` (`scheduled: false`).
 */
const SWEEPER_SCHEDULE_HINT: HarvesterScheduleHint = {
  label: "Sweeper",
  localScheduleLabel: "Manual",
  rrule: "",
  taskTitle: DAILY_HARVESTER_TITLE,
  scheduled: false,
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resolveScopeMode(value: WikiWebScopeMode | undefined): WikiWebScopeMode {
  if (value === undefined) {
    return "unified-wizos";
  }
  if (!(WIKIWEB_SCOPE_MODES as readonly string[]).includes(value as string)) {
    throw validationError(
      `telemetry.catchUp \`scopeMode\` must be one of ${WIKIWEB_SCOPE_MODES.join(", ")}.`,
      { scopeMode: value },
    );
  }
  return value;
}

function resolveBoundedLimit(
  value: number | undefined,
  field: string,
  defaultValue: number,
  maxValue: number,
): number {
  if (value === undefined) {
    return defaultValue;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw validationError(`telemetry.catchUp \`${field}\` must be a finite number.`, {
      [field]: value,
    });
  }
  return Math.min(maxValue, Math.max(1, Math.trunc(value)));
}

function resolveOptionalSinceIso(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError("telemetry.catchUp `sinceIso` must be a non-empty ISO-8601 string.", {
      sinceIso: value,
    });
  }
  const parsed = new Date(value.trim());
  if (Number.isNaN(parsed.getTime())) {
    throw validationError("telemetry.catchUp `sinceIso` is not a valid ISO-8601 timestamp.", {
      sinceIso: value,
    });
  }
  return parsed.toISOString();
}

function formatCleanNodeTitle(rawTitle: string): string {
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

function humanizeSlugFallback(nodeId: string): string {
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

function extractLeadingH1Title(markdown: string): string | null {
  const withoutFrontmatter = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "");
  const match = /^#\s+(.+)$/mu.exec(withoutFrontmatter);
  if (!match?.[1]) {
    return null;
  }
  return formatCleanNodeTitle(match[1]);
}

function buildPendingProposalSummary(
  proposal: StagedProposalRecord,
  nodesById: ReadonlyMap<string, WikiNode>,
  workspacePath: string,
): PendingProposalSummary {
  const existing = nodesById.get(proposal.targetNodeId);
  const targetTitle = existing
    ? formatCleanNodeTitle(existing.title)
    : (extractLeadingH1Title(proposal.proposedMarkdown) ??
      humanizeSlugFallback(proposal.targetNodeId));

  const rebaseEval = evaluateProposalRebase(proposal, existing ?? null, { workspacePath });
  const effectiveProposedMarkdown =
    rebaseEval.rebaseStatus === "auto-rebased" && rebaseEval.rebasedMarkdown !== null
      ? rebaseEval.rebasedMarkdown
      : proposal.proposedMarkdown;
  const diffProposal: StagedProposalRecord =
    effectiveProposedMarkdown === proposal.proposedMarkdown
      ? proposal
      : { ...proposal, proposedMarkdown: effectiveProposedMarkdown };
  return {
    proposalId: proposal.proposalId,
    operation: proposal.operation,
    targetNodeId: proposal.targetNodeId,
    targetTitle,
    targetNodeExists: existing !== undefined,
    supersedesNodeId: proposal.supersedesNodeId,
    candidateNodeType: proposal.candidateNodeType,
    candidateEpistemicStatus: proposal.candidateEpistemicStatus,
    targetRelativePath: proposal.targetRelativePath,
    rationale: stripCaptureProvenanceFooter(proposal.rationale),
    producerId: proposal.producerId,
    modelTier: proposal.modelTier,
    confidence: proposal.confidence,
    scopes: proposal.scopes,
    provenanceRefs: proposal.provenanceRefs,
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
    baseContentSha256: proposal.baseContentSha256,
    baseFreshness: rebaseEval.baseFreshness,
    currentHeadSha256: rebaseEval.headContentSha256,
    headContentSha256: rebaseEval.headContentSha256,
    rebaseStatus: rebaseEval.rebaseStatus,
    conflictSectionCount: rebaseEval.conflictSections.length,
    autoMergedSectionCount: rebaseEval.autoMergedSectionCount,
    plainSummary: buildProposalPlainSummary({
      operation: proposal.operation,
      candidateNodeType: proposal.candidateNodeType,
      candidateEpistemicStatus: proposal.candidateEpistemicStatus,
      targetNodeId: proposal.targetNodeId,
      targetTitle,
      rationale: stripCaptureProvenanceFooter(proposal.rationale),
      proposedMarkdown: effectiveProposedMarkdown,
      currentMarkdown: existing?.rawMarkdown ?? null,
    }),
    // `D010`: the Inbox feed renders the same uncut 4-part brief as the full Inbox list.
    humanBrief: buildProposalHumanBriefForRecord(diffProposal, existing ?? null),
  };
}

function normalizePathClusterKey(pattern: string): string {
  const clean = pattern.replace(/^\.?\//u, "").trim();
  const segments = clean.split("/").filter((part) => part.length > 0 && part !== "**" && part !== "*");
  if (segments[0] === "packages" && segments[1] !== undefined) {
    return `path:packages/${segments[1]}/**`;
  }
  if (segments[0] === "wiki" && segments[1] !== undefined) {
    return `path:wiki/${segments[1]}/**`;
  }
  if (segments[0] === "Scripts") {
    return "path:Scripts/**";
  }
  if (segments.length >= 2) {
    return `path:${segments[0]}/${segments[1]}/**`;
  }
  return `path:${clean}`;
}

function derivePrimaryClusterKey(selectors: readonly ScopeSelector[]): string {
  const parsedList = selectors
    .map((sel) => parseScopeSelector(sel))
    .filter((item): item is NonNullable<ReturnType<typeof parseScopeSelector>> => item !== null);

  const domain = parsedList.find((item) => item.namespace === "domain");
  if (domain) return domain.raw;

  const surface = parsedList.find((item) => item.namespace === "surface");
  if (surface) return surface.raw;

  const nonPath = parsedList.find((item) => item.namespace !== "path");
  if (nonPath) return nonPath.raw;

  const firstPath = parsedList.find((item) => item.namespace === "path");
  if (firstPath) {
    return normalizePathClusterKey(firstPath.pattern);
  }

  return "unscoped";
}

function formatClusterLabel(clusterKey: string): string {
  if (clusterKey === "unscoped") {
    return "Unscoped context requests";
  }
  const colonIdx = clusterKey.indexOf(":");
  if (colonIdx <= 0) {
    return clusterKey;
  }
  const ns = clusterKey.slice(0, colonIdx);
  const pattern = clusterKey.slice(colonIdx + 1);
  if (ns === "path") {
    return pattern;
  }
  const words = pattern.replace(/[-_]+/gu, " ").trim();
  const capitalized =
    words.length > 0 ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : pattern;
  if (ns === "domain") return `${capitalized} domain`;
  if (ns === "surface") return `${capitalized} surface`;
  if (ns === "gate") return `${capitalized} gate`;
  return `${capitalized} (${ns})`;
}

interface MutableBlindSpotAccumulator {
  readonly clusterKey: string;
  readonly scopes: Set<ScopeSelector>;
  readonly missIds: string[];
  readonly reasons: Set<ContextMissRecord["reason"]>;
  readonly sampleQueries: string[];
  readonly sampleQuerySet: Set<string>;
  readonly workRefs: Set<string>;
  latestMissAt: string;
  readonly misses: ContextMissRecord[];
}

export function clusterUnresolvedMisses(
  misses: readonly ContextMissRecord[],
): readonly BlindSpotCluster[] {
  if (misses.length === 0) {
    return [];
  }

  const groups = new Map<string, MutableBlindSpotAccumulator>();

  for (const miss of misses) {
    const canonicalScopes: ScopeSelector[] = [];
    const seenScopes = new Set<string>();
    for (const rawScope of miss.requestedScopes) {
      const parsed = parseScopeSelector(rawScope);
      if (parsed !== null && !seenScopes.has(parsed.raw)) {
        seenScopes.add(parsed.raw);
        canonicalScopes.push(parsed.raw);
      }
    }

    const clusterKey = derivePrimaryClusterKey(canonicalScopes);
    let acc = groups.get(clusterKey);
    if (acc === undefined) {
      acc = {
        clusterKey,
        scopes: new Set<ScopeSelector>(),
        missIds: [],
        reasons: new Set<ContextMissRecord["reason"]>(),
        sampleQueries: [],
        sampleQuerySet: new Set<string>(),
        workRefs: new Set<string>(),
        latestMissAt: miss.createdAt,
        misses: [],
      };
      groups.set(clusterKey, acc);
    }

    for (const scope of canonicalScopes) {
      acc.scopes.add(scope);
    }
    if (acc.scopes.size === 0 && clusterKey.startsWith("path:")) {
      const fallback = parseScopeSelector(clusterKey);
      if (fallback !== null) {
        acc.scopes.add(fallback.raw);
      }
    }

    acc.missIds.push(miss.missId);
    acc.reasons.add(miss.reason);
    acc.misses.push(miss);
    if (miss.createdAt > acc.latestMissAt) {
      acc.latestMissAt = miss.createdAt;
    }

    const sampleCandidate = (miss.queryText ?? miss.escalationSummary ?? "").trim();
    if (
      sampleCandidate.length > 0 &&
      !acc.sampleQuerySet.has(sampleCandidate) &&
      acc.sampleQueries.length < MAX_SAMPLE_QUERIES_PER_CLUSTER
    ) {
      acc.sampleQuerySet.add(sampleCandidate);
      acc.sampleQueries.push(sampleCandidate);
    }

    if (miss.workRef && miss.workRef.trim().length > 0) {
      acc.workRefs.add(miss.workRef.trim());
    }
  }

  const clusters: BlindSpotCluster[] = [];
  for (const acc of groups.values()) {
    const sortedScopes = [...acc.scopes].sort(compareCodeUnits);
    clusters.push({
      clusterKey: acc.clusterKey,
      label: formatClusterLabel(acc.clusterKey),
      scopes: sortedScopes,
      missIds: acc.missIds,
      missCount: acc.missIds.length,
      reasons: [...acc.reasons].sort(compareCodeUnits),
      sampleQueries: acc.sampleQueries,
      workRefs: [...acc.workRefs].sort(compareCodeUnits),
      latestMissAt: acc.latestMissAt,
      misses: acc.misses,
    });
  }

  clusters.sort(
    (left, right) =>
      right.missCount - left.missCount ||
      compareCodeUnits(right.latestMissAt, left.latestMissAt) ||
      compareCodeUnits(left.clusterKey, right.clusterKey),
  );

  return clusters;
}

function indexVisibleNodes(
  snapshot: VaultSnapshot,
  scopeMode: WikiWebScopeMode,
): ReadonlyMap<string, WikiNode> {
  const map = new Map<string, WikiNode>();
  for (const node of snapshot.nodes) {
    if (scopeMode === "workspace" && node.provenance.inherited) {
      continue;
    }
    map.set(node.id, node);
  }
  return map;
}

function countUnresolvedMisses(database: { prepare(sql: string): { get(): unknown } }): number {
  const row = database
    .prepare("SELECT COUNT(*) AS count FROM context_misses WHERE resolved_by_node_id IS NULL")
    .get() as { readonly count?: unknown } | undefined;
  const count = row?.count;
  return typeof count === "number" && Number.isFinite(count) ? count : 0;
}

/**
 * Optional Host hooks for `telemetry.catchUp`.
 *
 * `sweeperSchedule` lets a live DSH `Automation task` report its real recurrence, so the footer can
 * honestly say `Sweeper · 6:00 am` *only* when such a task exists. Omitted (the default), the
 * footer stays `Sweeper · Manual` (`D010`).
 */
export interface TelemetryCatchUpHooks {
  readonly sweeperSchedule?: HarvesterScheduleHint;
}

export function telemetryCatchUp(
  runtime: WorkspaceRuntime,
  params: TelemetryCatchUpParams,
  signal?: AbortSignal,
  hooks: TelemetryCatchUpHooks = {},
): TelemetryCatchUpResult {
  assertNotAborted(signal);
  const scopeMode = resolveScopeMode(params.scopeMode);
  const proposalLimit = resolveBoundedLimit(
    params.proposalLimit,
    "proposalLimit",
    DEFAULT_PROPOSAL_LIMIT,
    MAX_PROPOSAL_LIMIT,
  );
  const missLimit = resolveBoundedLimit(
    params.missLimit,
    "missLimit",
    DEFAULT_MISS_LIMIT,
    MAX_MISS_LIMIT,
  );
  const reviewEventLimit = resolveBoundedLimit(
    params.reviewEventLimit,
    "reviewEventLimit",
    DEFAULT_REVIEW_EVENT_LIMIT,
    MAX_REVIEW_EVENT_LIMIT,
  );
  const sinceIso = resolveOptionalSinceIso(params.sinceIso);

  const sweepState: HarvesterScheduleHint =
    hooks.sweeperSchedule !== undefined && hooks.sweeperSchedule.scheduled === true
      ? { ...hooks.sweeperSchedule, label: "Sweeper" }
      : SWEEPER_SCHEDULE_HINT;

  if (isExistingUninitializedWorkspaceDir(runtime.workspacePath)) {
    const uninitialized = createUninitializedWorkspaceSummary({
      workspacePath: runtime.workspacePath,
    });
    return {
      workspaceId: uninitialized.workspaceId,
      pendingProposals: [],
      pendingTargetNodeIds: [],
      blindSpotClusters: [],
      unresolvedMissCount: 0,
      recentCertifications: [],
      recentReviewEvents: [],
      latestHarvesterRun: null,
      latestMetabolismRun: null,
      harvesterSchedule: sweepState,
      sweeperSchedule: sweepState,
      attentionCount: 0,
    };
  }

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  const workspaceId = prepared.snapshot.manifest.workspace.id;
  const nodesById = indexVisibleNodes(prepared.snapshot, scopeMode);

  const rawPending = [...prepared.stagingStore.listProposals({
    status: "pending",
    limit: proposalLimit,
  })].sort(
    (left, right) =>
      compareCodeUnits(right.updatedAt, left.updatedAt) ||
      compareCodeUnits(right.createdAt, left.createdAt) ||
      compareCodeUnits(left.proposalId, right.proposalId),
  );

  const pendingProposals = rawPending.map((proposal) =>
    buildPendingProposalSummary(proposal, nodesById, runtime.workspacePath),
  );

  const pendingTargetNodeIds = [
    ...new Set(pendingProposals.map((item) => item.targetNodeId)),
  ].sort(compareCodeUnits);

  const unresolvedMisses = prepared.telemetryStore.listUnresolvedContextMisses(missLimit);
  const totalUnresolvedMissCount = Math.max(
    unresolvedMisses.length,
    countUnresolvedMisses(prepared.telemetryStore.database),
  );
  const blindSpotClusters = clusterUnresolvedMisses(unresolvedMisses);

  const rawReviewScanLimit = Math.min(500, reviewEventLimit * 3);
  const recentReviewEvents = prepared.telemetryStore.listProposalReviewEvents(rawReviewScanLimit);
  const recentCertifications: ProposalReviewTelemetryEvent[] = [];
  for (const event of recentReviewEvents) {
    if (event.decision === "accept" || event.decision === "edit-and-ratify") {
      recentCertifications.push(event);
      if (recentCertifications.length >= reviewEventLimit) {
        break;
      }
    }
  }

  const harvesterRunsForWorkspace = prepared.telemetryStore.listMetabolismRuns({
    workspaceId,
    cadence: "daily-harvester",
    limit: 1,
  });
  const latestHarvesterRun =
    harvesterRunsForWorkspace[0] ??
    prepared.telemetryStore.listMetabolismRuns({ cadence: "daily-harvester", limit: 1 })[0] ??
    null;

  const allRunsForWorkspace = prepared.telemetryStore.listMetabolismRuns({
    workspaceId,
    limit: 1,
  });
  const latestMetabolismRun =
    allRunsForWorkspace[0] ??
    prepared.telemetryStore.listMetabolismRuns({ limit: 1 })[0] ??
    null;

  const unreadProposals =
    sinceIso === undefined
      ? pendingProposals.length
      : pendingProposals.filter((item) => item.updatedAt > sinceIso).length;
  const unreadBlindSpots =
    sinceIso === undefined
      ? blindSpotClusters.length
      : blindSpotClusters.filter((cluster) => cluster.latestMissAt > sinceIso).length;

  assertNotAborted(signal);
  return {
    workspaceId,
    pendingProposals,
    pendingTargetNodeIds,
    blindSpotClusters,
    unresolvedMissCount: totalUnresolvedMissCount,
    recentCertifications,
    recentReviewEvents: recentReviewEvents.slice(0, reviewEventLimit),
    latestHarvesterRun,
    latestMetabolismRun,
    harvesterSchedule: sweepState,
    sweeperSchedule: sweepState,
    attentionCount: unreadProposals + unreadBlindSpots,
  };
}
