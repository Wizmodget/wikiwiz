/**
 * Shared internals for the Weekly `Frontier` Epistemic Gardener (`WOS-19`, `Cut 3` Speed 2).
 *
 * This module is the *only* place the three gardener passes (`drift-audit.ts`,
 * `formalization.ts`, `meta-learning.ts`) and the orchestrator (`weekly-gardener.ts`) share
 * mutable knowledge about each other: pass input/output interfaces, deterministic node-graph
 * traversal, frontmatter patch helpers, provenance-ref builders, and the locked default
 * thresholds from `wiki/playbooks/playbook-session-and-receipt-harvesting.md` §3.
 *
 * Governance (`D003`): the gardener never writes `wiki/` Markdown nodes. Every function here returns
 * candidate Markdown/proposals that must travel through `StagingStoreContract.submitProposal`
 * (knowledge) or `FullExecutionAdapterContract.fileQuarantinedFinding` (code/gate defects).
 */

import { createHash } from "node:crypto";
import * as path from "node:path";

import { parseGenericExternalWorkRef, parseLinearWorkRef } from "../contracts/execution.js";
import type {
  FullExecutionAdapterContract,
  ResolvedExecutionWorkRef,
} from "../contracts/execution.js";
import {
  HUMAN_RATIFIED_STATUSES,
  isExternalWorkRefUri,
  parseScopeSelector,
} from "../contracts/ontology.js";
import type { LinkVerb, ScopeSelector, WikiNode } from "../contracts/ontology.js";
import type { HarvestedGitCommit } from "../contracts/metabolism.js";
import type {
  ContextMissRecord,
  ProposalProducerTier,
  ProposalReviewTelemetryEvent,
  ProposalSubmission,
  ProvenanceRef,
} from "../contracts/proposals.js";

/* -------------------------------------------------------------------------------------------- */
/* Locked gardener identity & defaults (playbook `playbook-session-and-receipt-harvesting` §3)   */
/* -------------------------------------------------------------------------------------------- */

/** Producer id recorded on every gardener-originated Context Diff Proposal. */
export const GARDENER_PRODUCER_ID = "weekly-gardener" as const;

/** Playbook owner: the gardener synthesizes at `Frontier` posture (`spec-context-compiler-and-metabolism` §2). */
export const GARDENER_MODEL_TIER: ProposalProducerTier = "frontier";

/** Default inbound `challenges` edge count that triggers a `hypothesis` review finding. */
export const DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD = 2;

/** Default minimum combined Context Miss + `exploratory` note count per scope cluster. */
export const DEFAULT_FORMALIZATION_CLUSTER_THRESHOLD = 2;

/** Default automated-producer rejection rate in `[0, 1]` that triggers playbook tuning. */
export const DEFAULT_PLAYBOOK_REJECTION_RATE_THRESHOLD = 0.3;

/** Default mean reviewer edit distance (characters) that triggers playbook tuning. */
export const DEFAULT_PLAYBOOK_EDIT_DISTANCE_THRESHOLD_CHARS = 240;

/** Cold-start lookback window for a weekly cadence: 7 days. */
export const DEFAULT_GARDENER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Automated producers whose Ratification Inbox taste the meta-learning loop tunes. */
export const AUTOMATED_PRODUCER_IDS = ["daily-harvester", "weekly-gardener"] as const;

/** Node types eligible for `all-tracked-work-completed` delivery reconciliation. */
export const DELIVERY_RECONCILIATION_NODE_TYPES = [
  "spec",
  "architecture",
  "strategic-bet",
] as const;

/** Page size ceiling used when the gardener lists telemetry rows. */
export const GARDENER_TELEMETRY_LIST_LIMIT = 500;

/* -------------------------------------------------------------------------------------------- */
/* Deterministic primitives                                                                      */
/* -------------------------------------------------------------------------------------------- */

/** Lowercase 64-char SHA-256 hex digest of UTF-8 text. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Deterministic code-unit comparator (never locale-dependent). */
export function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Deduplicates and code-unit-sorts string values. */
export function dedupeSorted(values: Iterable<string>): readonly string[] {
  return [...new Set(values)].sort(compareStrings);
}

/** Slugifies arbitrary text into a lowercase `[a-z0-9-]` identifier segment. */
export function slugify(text: string, maxLength = 48): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+/u, "")
    .replace(/-+$/u, "")
    .slice(0, maxLength)
    .replace(/-+$/u, "");
  return slug.length > 0 ? slug : "cluster";
}

/**
 * Builds a collision-resistant, deterministic node id from a kind prefix and a natural key:
 * `<prefix>-<slug>-<sha256(key)[0..8]>`. The 8-hex suffix keeps hostile/overlong keys unique.
 */
export function stableNodeId(prefix: string, key: string): string {
  return `${prefix}-${slugify(key)}-${sha256Hex(key).slice(0, 8)}`;
}

/** Throws a `DOMException`-shaped abort error when the caller's signal fired. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    const error = new Error("The weekly gardener run was aborted.");
    error.name = "AbortError";
    throw error;
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Provenance-ref builders                                                                       */
/* -------------------------------------------------------------------------------------------- */

/** `wiki://<node-id>` provenance ref for a canonical Markdown node. */
export function wikiProvenanceRef(nodeId: string, excerpt?: string): ProvenanceRef {
  return excerpt === undefined
    ? { uri: `wiki://${nodeId}`, kind: "wiki-node" }
    : { uri: `wiki://${nodeId}`, kind: "wiki-node", excerpt };
}

/** `linear://...` (or `wizwork://...`) provenance ref for an external work item. */
export function workRefProvenanceRef(uri: string, excerpt?: string): ProvenanceRef {
  return excerpt === undefined
    ? { uri, kind: "work-ref" }
    : { uri, kind: "work-ref", excerpt };
}

/** `git://commit/<sha>` provenance ref for a landed commit. */
export function commitProvenanceRef(commitSha: string, excerpt?: string): ProvenanceRef {
  const uri = `git://commit/${commitSha}`;
  return excerpt === undefined
    ? { uri, kind: "git-commit" }
    : { uri, kind: "git-commit", excerpt };
}

/** Deterministic de-duplication of provenance refs keyed by canonical URI (first occurrence wins). */
export function dedupeProvenanceRefs(refs: readonly ProvenanceRef[]): readonly ProvenanceRef[] {
  const byUri = new Map<string, ProvenanceRef>();
  for (const ref of refs) {
    if (!byUri.has(ref.uri)) {
      byUri.set(ref.uri, ref);
    }
  }
  return [...byUri.values()];
}

/* -------------------------------------------------------------------------------------------- */
/* Node graph (frontmatter `links.*` are the canonical in-memory edge source)                    */
/* -------------------------------------------------------------------------------------------- */

/** Read-only typed-edge view over a `VaultSnapshot`'s nodes, derived from frontmatter `links`. */
export interface GardenerGraph {
  readonly nodes: readonly WikiNode[];
  getNode(nodeId: string): WikiNode | null;
  /** External/internal target IDs of `node.links[verb]`, deduplicated and order-preserving. */
  outboundTargets(nodeId: string, verb: LinkVerb): readonly string[];
  /** Nodes whose frontmatter `links[verb]` contains `targetId`, in canonical node order. */
  inboundSources(targetId: string, verb: LinkVerb): readonly WikiNode[];
}

/**
 * Builds a deterministic bidirectional edge index over the vault nodes. Inline `[[wikilinks]]`
 * are prose navigation, not typed causal edges, and are intentionally excluded.
 */
export function createGardenerGraph(nodes: readonly WikiNode[]): GardenerGraph {
  const byId = new Map<string, WikiNode>();
  for (const node of nodes) {
    byId.set(node.id, node);
  }

  const inbound = new Map<string, WikiNode[]>();
  for (const node of nodes) {
    for (const verb of Object.keys(node.links) as LinkVerb[]) {
      const targets = node.links[verb];
      if (targets === undefined) {
        continue;
      }
      for (const target of new Set(targets)) {
        const key = `${verb}\u0000${target}`;
        const bucket = inbound.get(key);
        if (bucket === undefined) {
          inbound.set(key, [node]);
        } else {
          bucket.push(node);
        }
      }
    }
  }

  return {
    nodes,
    getNode(nodeId: string): WikiNode | null {
      return byId.get(nodeId) ?? null;
    },
    outboundTargets(nodeId: string, verb: LinkVerb): readonly string[] {
      const node = byId.get(nodeId);
      const targets = node?.links[verb];
      return targets === undefined ? [] : [...new Set(targets)];
    },
    inboundSources(targetId: string, verb: LinkVerb): readonly WikiNode[] {
      return inbound.get(`${verb}\u0000${targetId}`) ?? [];
    },
  };
}

/** `true` when the node is human-ratified (`active-truth` / `ratified-decision`, `D003` §2). */
export function isActiveTruthNode(node: WikiNode): boolean {
  return (HUMAN_RATIFIED_STATUSES as readonly string[]).includes(node.status);
}

/** External `tracked-by` URIs (`linear://...`, `wizwork://...`) declared by a node. */
export function externalTrackedByUris(node: WikiNode): readonly string[] {
  const targets = node.links["tracked-by"];
  if (targets === undefined) {
    return [];
  }
  return [...new Set(targets.filter((target) => isExternalWorkRefUri(target)))];
}

/** Every parsed `path:` scope selector on a node, in frontmatter order. */
export function nodePathScopePatterns(node: WikiNode): readonly string[] {
  const patterns: string[] = [];
  for (const selector of node.scopes) {
    const parsed = parseScopeSelector(selector);
    if (parsed !== null && parsed.namespace === "path") {
      const pattern = normalizePathPattern(parsed.pattern);
      if (pattern.length > 0) {
        patterns.push(pattern);
      }
    }
  }
  return patterns;
}

function normalizePathPattern(pattern: string): string {
  let normalized = pattern.trim().replace(/\\/gu, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  normalized = normalized.replace(/^\/+/u, "");
  return normalized;
}

function safeMatchesGlob(candidate: string, pattern: string): boolean {
  const matcher = (path.posix as { matchesGlob?: (input: string, glob: string) => boolean })
    .matchesGlob;
  if (typeof matcher !== "function") {
    throw new Error(
      "[wikiwiz] weekly gardener requires Node.js >=22.16.0 " +
        "(path.posix.matchesGlob is unavailable in this runtime). " +
        "Download Node.js at https://nodejs.org/en/download.",
    );
  }
  try {
    return matcher.call(path.posix, candidate, pattern);
  } catch {
    return false;
  }
}

/**
 * Whether a landed repository-relative path is governed by one of a node's `path:` scopes.
 *
 * Mirrors `compiler/scope-matching.ts` semantics: glob comparison runs both ways so a concrete
 * changed path joins a globbed node scope, and a globbed caller path also joins a concrete
 * node scope (e.g. `packages/core/src/gardener/**` vs `packages/core/src/gardener/internal.ts`).
 */
export function nodeGovernsPath(node: WikiNode, changedPath: string): boolean {
  const normalizedCandidate = normalizePathPattern(changedPath);
  if (normalizedCandidate.length === 0) {
    return false;
  }
  for (const pattern of nodePathScopePatterns(node)) {
    if (
      safeMatchesGlob(normalizedCandidate, pattern) ||
      safeMatchesGlob(pattern, normalizedCandidate)
    ) {
      return true;
    }
  }
  return false;
}

/* -------------------------------------------------------------------------------------------- */
/* External work-ref resolution (`FullExecutionAdapterContract.resolveWorkRefs`)                 */
/* -------------------------------------------------------------------------------------------- */

/** Offline-safe resolution result for one node's `tracked-by` URIs. */
export interface WorkRefResolution {
  /** Successfully resolved live tracker state, keyed by the *requested* canonical URI. */
  readonly resolved: ReadonlyMap<string, ResolvedExecutionWorkRef>;
  /** Syntactically invalid URIs (the adapter and the locked `linear://` parser both reject them). */
  readonly unparsable: readonly string[];
  /** Parseable URIs the adapter could not resolve (deleted/inaccessible work items). */
  readonly unresolved: readonly string[];
  /** `false` when no execution adapter was injected (resolution is unavailable, not broken). */
  readonly resolutionAvailable: boolean;
}

/**
 * Parses and (when an adapter is present) resolves a node's external `tracked-by` URIs.
 *
 * Never throws for hostile input: unparsable URIs land in `unparsable`, and an adapter failure
 * degrades to `unresolved` instead of crashing the whole weekly run offline.
 */
export async function resolveNodeWorkRefs(
  uris: readonly string[],
  executionAdapter: FullExecutionAdapterContract | null,
  signal?: AbortSignal,
): Promise<WorkRefResolution> {
  const unparsable: string[] = [];
  const adapterParseable: string[] = [];
  const seen = new Set<string>();
  const activeScheme = executionAdapter?.scheme.trim().toLowerCase() ?? null;

  for (const raw of uris) {
    const uri = raw.trim();
    if (uri.length === 0 || seen.has(uri)) {
      continue;
    }
    seen.add(uri);
    const parsedByAdapter = executionAdapter?.parseWorkRef(uri) ?? null;
    if (parsedByAdapter !== null) {
      adapterParseable.push(uri);
      continue;
    }
    const separatorIndex = uri.indexOf("://");
    const scheme = separatorIndex > 0 ? uri.slice(0, separatorIndex).toLowerCase() : "";
    if (scheme === "linear") {
      if (parseLinearWorkRef(uri) === null) {
        unparsable.push(uri);
      }
      continue;
    }
    if (activeScheme !== null && scheme === activeScheme) {
      // The active adapter owns this scheme and rejected the URI shape.
      unparsable.push(uri);
      continue;
    }
    // Any other syntactically valid external work-ref URI (`github://`, `jira://`, `wizwork://`,
    // `notion://`, `https://`, etc.) without an active adapter is valid and unmonitored (`D016`).
    const generic = parseGenericExternalWorkRef(uri);
    if (generic === null || !isExternalWorkRefUri(generic.uri)) {
      unparsable.push(uri);
      continue;
    }
  }

  unparsable.sort(compareStrings);

  if (executionAdapter === null) {
    return {
      resolved: new Map(),
      unparsable,
      unresolved: [],
      resolutionAvailable: false,
    };
  }

  if (adapterParseable.length === 0) {
    return {
      resolved: new Map(),
      unparsable,
      unresolved: [],
      resolutionAvailable: true,
    };
  }

  throwIfAborted(signal);
  let resolvedMap: ReadonlyMap<string, ResolvedExecutionWorkRef>;
  try {
    resolvedMap = await executionAdapter.resolveWorkRefs(adapterParseable, {
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (signal?.aborted === true) {
      throw error;
    }
    return {
      resolved: new Map(),
      unparsable,
      unresolved: [...adapterParseable].sort(compareStrings),
      resolutionAvailable: true,
    };
  }

  const resolved = new Map<string, ResolvedExecutionWorkRef>();
  const unresolved: string[] = [];
  for (const uri of adapterParseable) {
    const live = resolvedMap.get(uri);
    if (live === undefined) {
      unresolved.push(uri);
    } else {
      resolved.set(uri, live);
    }
  }
  unresolved.sort(compareStrings);
  return { resolved, unparsable, unresolved, resolutionAvailable: true };
}

/* -------------------------------------------------------------------------------------------- */
/* Markdown / frontmatter patch helpers (proposal previews only — never written to disk)         */
/* -------------------------------------------------------------------------------------------- */

interface FrontmatterBounds {
  /** Exclusive index of the opening `---` line's terminating newline. */
  readonly bodyStart: number;
  /** Inclusive index where the closing `---` line starts, or `-1` when unterminated. */
  readonly closeStart: number;
}

function findFrontmatterBounds(rawMarkdown: string): FrontmatterBounds {
  const opening = rawMarkdown.startsWith("---\n")
    ? 4
    : rawMarkdown.startsWith("---\r\n")
      ? 5
      : -1;
  if (opening === -1) {
    throw new Error("[wikiwiz] gardener cannot patch a node without YAML frontmatter");
  }
  const closingLine = /\r?\n---(?:\r?\n|$)/u.exec(rawMarkdown.slice(opening - 1));
  if (closingLine === null) {
    throw new Error("[wikiwiz] gardener cannot patch a node with unterminated YAML frontmatter");
  }
  return {
    bodyStart: opening,
    closeStart: opening - 1 + closingLine.index,
  };
}

/**
 * Sets (or inserts) one scalar frontmatter key, preserving every other byte of the document.
 *
 * Used only to build `ProposalSubmission.proposedMarkdown` previews for the Ratification Inbox;
 * the helper never writes to `wiki/` Markdown nodes.
 */
export function setFrontmatterScalar(
  rawMarkdown: string,
  key: string,
  value: string,
): string {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/u.test(key)) {
    throw new Error(`[wikiwiz] gardener frontmatter key is not a YAML identifier: '${key}'`);
  }
  if (/[\r\n]/u.test(value)) {
    throw new Error(`[wikiwiz] gardener frontmatter value must be single-line for '${key}'`);
  }
  const bounds = findFrontmatterBounds(rawMarkdown);
  const frontmatter = rawMarkdown.slice(0, bounds.closeStart);
  const remainder = rawMarkdown.slice(bounds.closeStart);
  const linePattern = new RegExp(`^${key}:[^\\r\\n]*$`, "mu");
  const rendered = `${key}: ${value}`;

  if (linePattern.test(frontmatter)) {
    const patched = frontmatter.replace(linePattern, rendered);
    return `${patched}${remainder}`;
  }

  // Insert directly after `status:` (a required key) so the diff stays adjacent and reviewable.
  const statusPattern = /^status:[^\r\n]*$/mu;
  if (statusPattern.test(frontmatter)) {
    const patched = frontmatter.replace(statusPattern, (line) => `${line}\n${rendered}`);
    return `${patched}${remainder}`;
  }

  const trimmedFrontmatter = frontmatter.replace(/\r?\n$/u, "");
  return `${trimmedFrontmatter}\n${rendered}${remainder.startsWith("\n") ? "" : "\n"}${remainder}`;
}

/** Preview Markdown for a `patch-node` proposal flipping a node's `delivery` to `shipped`. */
export function nodeDeliveryShippedMarkdown(node: WikiNode): string {
  return setFrontmatterScalar(node.rawMarkdown, "delivery", "shipped");
}

/** Preview Markdown for a `flag-needs-review` proposal setting `needs_review: true`. */
export function nodeNeedsReviewMarkdown(node: WikiNode): string {
  return setFrontmatterScalar(node.rawMarkdown, "needs_review", "true");
}

/** Preview Markdown for an `archive-node` proposal setting `status: archived`. */
export function nodeArchivedMarkdown(node: WikiNode): string {
  return setFrontmatterScalar(node.rawMarkdown, "status", "archived");
}

/**
 * Appends a deterministic `##` section before the trailing newline of a Markdown document.
 * Used to build the meta-learning playbook tuning patch preview.
 */
export function appendMarkdownSection(
  rawMarkdown: string,
  heading: string,
  body: string,
): string {
  const normalizedHeading = heading.startsWith("#") ? heading : `## ${heading}`;
  const trimmed = rawMarkdown.replace(/\s+$/u, "");
  return `${trimmed}\n\n${normalizedHeading}\n\n${body.replace(/\s+$/u, "")}\n`;
}

/** Vault-relative target path of a node's Markdown file (from Git provenance). */
export function nodeTargetRelativePath(node: WikiNode): string {
  return node.provenance.relativePath;
}

/* -------------------------------------------------------------------------------------------- */
/* Cross-pass interfaces (locked so the three passes compose without touching each other)        */
/* -------------------------------------------------------------------------------------------- */

/** Inputs for Pass 1 (`drift-audit.ts`). */
export interface DriftAuditInput {
  readonly graph: GardenerGraph;
  /** Landed `main` commits in the watermarked window (empty when no commit source was injected). */
  readonly commits: readonly HarvestedGitCommit[];
  readonly executionAdapter: FullExecutionAdapterContract | null;
  readonly hypothesisChallengeThreshold: number;
  readonly completedCutLinePhases: readonly string[];
  readonly signal?: AbortSignal;
}

/** Deterministic Pass 1 output. */
export interface DriftAuditResult {
  readonly findings: readonly import("../contracts/metabolism.js").GardenerDriftFinding[];
  readonly proposals: readonly ProposalSubmission[];
}

/** Inputs for Pass 2 (`formalization.ts`). */
export interface FormalizationInput {
  readonly graph: GardenerGraph;
  readonly unresolvedMisses: readonly ContextMissRecord[];
  readonly clusterThreshold: number;
  readonly signal?: AbortSignal;
}

/** Deterministic Pass 2 output. */
export interface FormalizationResult {
  readonly clusters: readonly import("../contracts/metabolism.js").ContextMissCluster[];
  readonly proposals: readonly ProposalSubmission[];
}

/** Inputs for Pass 3 (`meta-learning.ts`). */
export interface MetaLearningInput {
  readonly events: readonly ProposalReviewTelemetryEvent[];
  /** Current canonical `HARVESTER_PLAYBOOK_NODE_ID` node, or `null` when absent from the vault. */
  readonly playbookNode: WikiNode | null;
  readonly windowSince: string | null;
  readonly windowUntil: string;
  readonly rejectionRateThreshold: number;
  readonly editDistanceThresholdChars: number;
  readonly signal?: AbortSignal;
}

/** Shared scope selector type alias re-exported for pass modules. */
export type { ScopeSelector };
