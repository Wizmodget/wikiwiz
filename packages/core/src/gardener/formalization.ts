/**
 * Pass 2 of the Weekly `Frontier` Epistemic Gardener (`WOS-19`, `Cut 3` Speed 2):
 * **Progressive Formalization & Context Miss Clustering**.
 *
 * Derived from `wiki/specs/spec-context-compiler-and-metabolism.md` §2 (Speed 2) and
 * `wiki/playbooks/playbook-session-and-receipt-harvesting.md` §3.
 *
 * Two independent signal sources describe the same missing knowledge:
 *
 * 1. **Context Misses** — a `context.compile` call that found zero governing nodes for its
 *    requested `ScopeSelector`s. Each unresolved `ContextMissRecord` is a direct vote for
 *    "this scope has no formalized node yet".
 * 2. **`exploratory` notes** — agent-written raw captures (`D003` autonomous zone) that keep
 *    accumulating on one scope without ever being promoted into a typed `playbook` /
 *    `landmine` node.
 *
 * When `totalSignalCount = missIds.length + exploratoryNodeIds.length` reaches the configured
 * threshold for one **exact canonical** selector, the pass emits one `ContextMissCluster` plus
 * one `create-node` `ProposalSubmission` (`playbook` when only misses voted, `landmine` when at
 * least one exploratory note was captured). The proposal travels through
 * `StagingStoreContract.submitProposal` for human ratification: this pass is pure, writes no
 * files, mutates no nodes, and never promotes itself to `active-truth` (`D003` §2).
 */

import type { ScopeSelector } from "../contracts/ontology.js";
import { parseScopeSelector } from "../contracts/ontology.js";
import type { ContextMissCluster } from "../contracts/metabolism.js";
import type { ProposalSubmission } from "../contracts/proposals.js";
import { detectPromotedExploratoryNotes } from "./drift-audit.js";
import type { FormalizationInput, FormalizationResult, GardenerGraph } from "./internal.js";
import {
  GARDENER_MODEL_TIER,
  GARDENER_PRODUCER_ID,
  compareStrings,
  dedupeProvenanceRefs,
  dedupeSorted,
  stableNodeId,
  throwIfAborted,
  wikiProvenanceRef,
} from "./internal.js";

/** Candidate node types this pass can formalize a cluster into (`wizos-core-v1`). */
export type FormalizationCandidateNodeType = "landmine" | "playbook";

/** Maximum number of representative `queryText` samples carried on one cluster. */
export const FORMALIZATION_SAMPLE_QUERY_LIMIT = 3;

/** Canonical vault directories for the two formalization candidate types. */
const CANDIDATE_DIRECTORIES: Readonly<Record<FormalizationCandidateNodeType, string>> = {
  landmine: "wiki/landmines",
  playbook: "wiki/playbooks",
};

/** Mutable per-selector tally used while grouping the two signal sources. */
interface ClusterAccumulator {
  readonly selector: ScopeSelector;
  readonly missIds: Set<string>;
  readonly exploratoryNodeIds: Set<string>;
  readonly sampleQueries: Set<string>;
}

/* -------------------------------------------------------------------------------------------- */
/* Public entry point                                                                            */
/* -------------------------------------------------------------------------------------------- */

/**
 * Groups unresolved Context Misses and `exploratory` nodes by shared canonical `ScopeSelector`
 * and stages one candidate `playbook` / `landmine` node per qualifying cluster.
 *
 * Deterministic and pure: identical inputs yield byte-identical outputs, nodes are only read,
 * no clock / filesystem / SQLite is touched, and proposals are never submitted here.
 */
export function clusterFormalization(input: FormalizationInput): FormalizationResult {
  throwIfAborted(input.signal);

  const threshold = normalizeClusterThreshold(input.clusterThreshold);
  const accumulators = new Map<string, ClusterAccumulator>();

  // Signal source 1: every unresolved Context Miss votes for each of its requested scopes.
  for (const miss of input.unresolvedMisses) {
    const selectors = canonicalSelectors(miss.requestedScopes);
    if (selectors.length === 0) {
      continue;
    }
    const queryText = miss.queryText?.trim() ?? "";
    for (const selector of selectors) {
      const accumulator = accumulatorFor(accumulators, selector);
      accumulator.missIds.add(miss.missId);
      if (queryText.length > 0) {
        accumulator.sampleQueries.add(queryText);
      }
    }
  }

  // Signal source 2: every live, unretired `exploratory` node votes for each of its declared scopes.
  // Archived, superseded, or already-promoted exploratory notes never distort formalization counts (`D016`).
  const promotedExploratoryIds = new Set(
    detectPromotedExploratoryNotes(input.graph).map((candidate) => candidate.exploratoryNodeId),
  );
  for (const node of input.graph.nodes) {
    if (node.status !== "exploratory") {
      continue;
    }
    if (promotedExploratoryIds.has(node.id)) {
      continue;
    }
    const supersededByLiveNode = input.graph
      .inboundSources(node.id, "supersedes")
      .some((source) => source.status !== "archived" && source.status !== "superseded");
    if (supersededByLiveNode) {
      continue;
    }
    for (const selector of canonicalSelectors(node.scopes)) {
      accumulatorFor(accumulators, selector).exploratoryNodeIds.add(node.id);
    }
  }

  const clusters: ContextMissCluster[] = [];
  for (const clusterKey of [...accumulators.keys()].sort(compareStrings)) {
    const accumulator = accumulators.get(clusterKey);
    if (accumulator === undefined) {
      continue;
    }
    const missIds = dedupeSorted(accumulator.missIds);
    const exploratoryNodeIds = dedupeSorted(accumulator.exploratoryNodeIds);
    const totalSignalCount = missIds.length + exploratoryNodeIds.length;
    if (totalSignalCount < threshold) {
      continue;
    }
    clusters.push({
      clusterKey,
      scopes: [accumulator.selector],
      missIds,
      exploratoryNodeIds,
      sampleQueries: dedupeSorted(accumulator.sampleQueries).slice(
        0,
        FORMALIZATION_SAMPLE_QUERY_LIMIT,
      ),
      totalSignalCount,
    });
  }

  const proposals: ProposalSubmission[] = [];
  for (const cluster of clusters) {
    const proposal = buildCandidateProposal(cluster, input.graph);
    if (proposal !== null) {
      proposals.push(proposal);
    }
  }

  return { clusters, proposals };
}

/**
 * Canonicalizes one raw selector to its exact cluster key (`<namespace>:<pattern>`), or `null`
 * when `parseScopeSelector` rejects it. Exported for pass-level tests and orchestrator previews.
 */
export function clusterKeyForSelector(raw: string): string | null {
  return parseScopeSelector(raw)?.raw ?? null;
}

/* -------------------------------------------------------------------------------------------- */
/* Signal canonicalization                                                                       */
/* -------------------------------------------------------------------------------------------- */

/**
 * Maps raw scope strings to their canonical selector form, dropping unparsable entries and
 * collapsing normalization duplicates (e.g. `" path:x "` and `"path:x"` are one cluster).
 */
function canonicalSelectors(rawScopes: readonly string[]): readonly ScopeSelector[] {
  const selectors: ScopeSelector[] = [];
  const seen = new Set<string>();
  for (const raw of rawScopes) {
    const parsed = parseScopeSelector(raw);
    if (parsed === null || seen.has(parsed.raw)) {
      continue;
    }
    seen.add(parsed.raw);
    selectors.push(parsed.raw);
  }
  return selectors;
}

function accumulatorFor(
  accumulators: Map<string, ClusterAccumulator>,
  selector: ScopeSelector,
): ClusterAccumulator {
  const existing = accumulators.get(selector);
  if (existing !== undefined) {
    return existing;
  }
  const created: ClusterAccumulator = {
    selector,
    missIds: new Set<string>(),
    exploratoryNodeIds: new Set<string>(),
    sampleQueries: new Set<string>(),
  };
  accumulators.set(selector, created);
  return created;
}

/**
 * Clamps the injected cluster threshold to at least `1`; a `threshold` of `0` (or a non-finite
 * value from a misconfigured caller) must never cluster on zero evidence.
 */
function normalizeClusterThreshold(clusterThreshold: number): number {
  if (!Number.isFinite(clusterThreshold)) {
    return 1;
  }
  return clusterThreshold < 1 ? 1 : clusterThreshold;
}

/* -------------------------------------------------------------------------------------------- */
/* Candidate proposal construction                                                               */
/* -------------------------------------------------------------------------------------------- */

function candidateNodeTypeFor(cluster: ContextMissCluster): FormalizationCandidateNodeType {
  return cluster.exploratoryNodeIds.length > 0 ? "landmine" : "playbook";
}

/**
 * Builds the `create-node` Context Diff for one cluster, or `null` when the deterministic
 * target node id already exists in the vault (a previous proposal was ratified, so re-staging
 * it would resurrect a settled node).
 */
function buildCandidateProposal(
  cluster: ContextMissCluster,
  graph: GardenerGraph,
): ProposalSubmission | null {
  const candidateNodeType = candidateNodeTypeFor(cluster);
  const targetNodeId = stableNodeId(candidateNodeType, cluster.clusterKey);
  if (graph.getNode(targetNodeId) !== null) {
    return null;
  }

  const provenanceRefs = dedupeProvenanceRefs(
    cluster.exploratoryNodeIds.map((nodeId) => wikiProvenanceRef(nodeId)),
  );

  return {
    operation: "create-node",
    targetNodeId,
    candidateNodeType,
    candidateEpistemicStatus: "exploratory",
    targetRelativePath: `${CANDIDATE_DIRECTORIES[candidateNodeType]}/${targetNodeId}.md`,
    proposedMarkdown: renderCandidateMarkdown(cluster, candidateNodeType, targetNodeId),
    structuredPatch: {
      clusterKey: cluster.clusterKey,
      contextMissIds: cluster.missIds,
      exploratoryNodeIds: cluster.exploratoryNodeIds,
    },
    rationale: renderCandidateRationale(cluster, candidateNodeType),
    producerId: GARDENER_PRODUCER_ID,
    modelTier: GARDENER_MODEL_TIER,
    scopes: cluster.scopes,
    provenanceRefs,
  };
}

/** Deterministic Inbox rationale that names the cluster, both signal counts, and the threshold. */
function renderCandidateRationale(
  cluster: ContextMissCluster,
  candidateNodeType: FormalizationCandidateNodeType,
): string {
  return [
    `Weekly gardener formalization pass: totalSignalCount=${cluster.totalSignalCount}`,
    `independent signals (${cluster.missIds.length} unresolved context miss(es),`,
    `${cluster.exploratoryNodeIds.length} exploratory note(s)) share the canonical scope`,
    `selector ${JSON.stringify(cluster.clusterKey)}, so a candidate \`${candidateNodeType}\` node`,
    "is staged for the Ratification Inbox. The gardener only ever proposes `exploratory`",
    "status (`D003`); a human decides whether this becomes live knowledge.",
  ].join(" ");
}

/* -------------------------------------------------------------------------------------------- */
/* Deterministic candidate Markdown (proposal preview only — never written to `wiki/`)           */
/* -------------------------------------------------------------------------------------------- */

/**
 * Renders a complete, parseable `exploratory` node document for the Ratification Inbox:
 * required frontmatter (`id`, `type`, `status`, `owners`, `scopes`) plus a body that cites every
 * underlying Context Miss, exploratory note, and representative query.
 *
 * `owners` must stay non-empty (`wizos-core-v1` `INVALID_OWNERS`), so the staging producer owns
 * the candidate exactly like the locked `CUT1_PROPOSAL_SUBMISSION_FIXTURE` (`owners:
 * [daily-harvester]` for its `create-node` proposal). A human owner is never invented.
 */
function renderCandidateMarkdown(
  cluster: ContextMissCluster,
  candidateNodeType: FormalizationCandidateNodeType,
  targetNodeId: string,
): string {
  const headingNoun = candidateNodeType === "landmine" ? "Landmine" : "Playbook";
  const lines: string[] = [
    "---",
    `id: ${yamlScalar(targetNodeId)}`,
    `type: ${candidateNodeType}`,
    "status: exploratory",
    `owners: [${GARDENER_PRODUCER_ID}]`,
    "scopes:",
    `  - ${yamlScalar(cluster.clusterKey)}`,
    "---",
    "",
    `# ${headingNoun}: Recurring Context Gap Cluster ${yamlQuoted(cluster.clusterKey)}`,
    "",
    `Staged autonomously by the weekly \`Frontier\` Epistemic Gardener (\`D003\` exploratory`,
    `posture; never \`active-truth\`). ${cluster.totalSignalCount} independent signals share the`,
    `canonical scope selector ${renderInlineCodeOrQuoted(cluster.clusterKey)}, which is enough`,
    `evidence to formalize them into a single \`${candidateNodeType}\` node.`,
  ];

  if (cluster.missIds.length > 0) {
    lines.push(
      "",
      `## Context Misses (${cluster.missIds.length})`,
      "",
      ...cluster.missIds.map((missId) => `- ${renderInlineCodeOrQuoted(missId)}`),
    );
  }

  if (cluster.exploratoryNodeIds.length > 0) {
    lines.push(
      "",
      `## Exploratory Notes (${cluster.exploratoryNodeIds.length})`,
      "",
      ...cluster.exploratoryNodeIds.map((nodeId) => `- ${renderInlineCodeOrQuoted(nodeId)}`),
    );
  }

  if (cluster.sampleQueries.length > 0) {
    lines.push(
      "",
      "## Sample Queries",
      "",
      ...cluster.sampleQueries.map((queryText) => `- ${yamlQuoted(queryText)}`),
    );
  }

  lines.push(
    "",
    "## Ratification",
    "",
    "A human reviewer accepts, edits, or rejects this candidate in the Ratification Inbox.",
    "The gardener never promotes it to `active-truth` on its own.",
  );

  return `${lines.join("\n")}\n`;
}

/** Characters a YAML plain scalar may contain without quoting (conservative subset). */
const YAML_PLAIN_SCALAR = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/u;
/** Scalars YAML 1.1/1.2 would reinterpret as booleans/null must stay quoted. */
const YAML_RESERVED_SCALARS = /^(?:true|false|null|yes|no|on|off|~)$/iu;

/** Renders a YAML scalar, double-quoting anything that is not an obviously safe plain scalar. */
function yamlScalar(value: string): string {
  if (YAML_PLAIN_SCALAR.test(value) && !YAML_RESERVED_SCALARS.test(value)) {
    return value;
  }
  return yamlQuoted(value);
}

/** JSON double-quoted form; JSON string escapes are valid YAML 1.2 double-quoted scalars. */
function yamlQuoted(value: string): string {
  return JSON.stringify(value);
}

/** Inline code for single-line values without backticks; otherwise a JSON-quoted fallback. */
function renderInlineCodeOrQuoted(value: string): string {
  return value.length > 0 && !/[\r\n`]/u.test(value) ? `\`${value}\`` : yamlQuoted(value);
}
