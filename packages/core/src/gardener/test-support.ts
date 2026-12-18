/**
 * Deterministic, offline fixtures for `packages/core/src/gardener/*.test.ts` (`WOS-19`).
 *
 * Every gardener suite runs against this in-memory `VaultSnapshot` plus an injected
 * `FullExecutionAdapterContract` double, so the whole module is testable with zero network,
 * zero Git, and zero SQLite files. Real SQLite stores (`openStagingStoreInMemory` /
 * `openTelemetryStoreInMemory`) are used only by the orchestration/idempotency suites.
 *
 * This file is a *shared read-only contract* between the three pass suites: drift, formalization,
 * and meta-learning tests all consume it. Do not special-case it for one pass.
 */

import type {
  ExecutionEntityKind,
  ExecutionStateType,
  ExecutionWorkRef,
  FullExecutionAdapterContract,
  QuarantinedFindingReceipt,
  QuarantinedFindingSubmission,
  ResolvedExecutionWorkRef,
} from "../contracts/execution.js";
import { parseLinearWorkRef } from "../contracts/execution.js";
import type { HarvestedGitCommit } from "../contracts/metabolism.js";
import type {
  DeliveryState,
  EpistemicStatus,
  InvariantValue,
  NodeInvariants,
  NodeLinks,
  NodeType,
  ScopeSelector,
  WikiNode,
  WorkspaceManifest,
} from "../contracts/ontology.js";
import type {
  ContextMissRecord,
  ProposalReviewDecision,
  ProposalReviewTelemetryEvent,
} from "../contracts/proposals.js";
import type { VaultSnapshot } from "../contracts/validation.js";
import { sha256Hex } from "./internal.js";

/* -------------------------------------------------------------------------------------------- */
/* Constants                                                                                     */
/* -------------------------------------------------------------------------------------------- */

export const GARDENER_FIXTURE_WORKSPACE_ID = "wikiwiz-gardener-fixture" as const;
export const GARDENER_FIXTURE_COMMIT_SHA = "4444444444444444444444444444444444444444" as const;
export const GARDENER_FIXTURE_NOW = "2026-11-27T12:00:00.000Z" as const;
export const GARDENER_FIXTURE_WINDOW_SINCE = "2026-11-20T12:00:00.000Z" as const;
export const GARDENER_FIXTURE_WINDOW_UNTIL = GARDENER_FIXTURE_NOW;

export const GARDENER_FIXTURE_MANIFEST: WorkspaceManifest = {
  schemaVersion: "0.1.0",
  workspace: {
    id: GARDENER_FIXTURE_WORKSPACE_ID,
    name: "WikiWiz Gardener Fixture Workspace",
    role: "product-workspace",
    nodesDir: "wiki",
  },
  storage: {
    canonicalRef: "refs/heads/main",
    derivedIndex: ".wikiwiz/index.sqlite",
    stagingStore: ".wikiwiz/staging.sqlite",
    telemetryStore: ".wikiwiz/telemetry.sqlite",
  },
  ontology: {
    packs: ["wizos-core-v1"],
  },
  modelTiers: {
    frontier: {
      posture: "Ambiguity resolution, architecture, contradiction synthesis, strategic red-teaming",
    },
    economy: {
      posture: "Spec-locked execution, bulk session harvesting, digest generation, deterministic hygiene",
    },
  },
};

/** Canonical vault-relative directories per node type (mirrors `wiki/` layout). */
export function fixtureNodeDirectory(nodeType: NodeType): string {
  switch (nodeType) {
    case "spec":
      return "wiki/specs";
    case "architecture":
      return "wiki/architecture";
    case "decision":
      return "wiki/decisions";
    case "non-goal":
      return "wiki/non-goals";
    case "playbook":
      return "wiki/playbooks";
    case "landmine":
      return "wiki/landmines";
    case "principle":
      return "wiki/principles";
    case "vision":
      return "wiki/vision";
    case "glossary":
      return "wiki/glossary";
    case "strategic-bet":
      return "wiki/strategic-bets";
    case "killed-approach":
      return "wiki/killed-approaches";
    case "env-fact":
      return "wiki/env-facts";
    case "problem":
      return "wiki/problems";
    case "evidence":
      return "wiki/evidence";
    case "metric":
      return "wiki/metrics";
    case "persona":
      return "wiki/personas";
    case "work-ref":
      return "wiki/work-refs";
    case "note":
    default:
      return "wiki/notes";
  }
}

/* -------------------------------------------------------------------------------------------- */
/* WikiNode builder                                                                              */
/* -------------------------------------------------------------------------------------------- */

function serializeInvariantValue(value: InvariantValue): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => serializeInvariantScalar(entry)).join(", ")}]`;
  }
  return serializeInvariantScalar(value as Exclude<InvariantValue, readonly unknown[]>);
}

function serializeInvariantScalar(value: string | number | boolean | null): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return /^[A-Za-z0-9_./-]+$/u.test(value) ? value : JSON.stringify(value);
  }
  return String(value);
}

function renderRawMarkdown(params: {
  readonly id: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly owners: readonly string[];
  readonly scopes: readonly ScopeSelector[];
  readonly invariants: NodeInvariants;
  readonly links: NodeLinks;
  readonly needsReview: boolean;
  readonly title: string;
  readonly body: string;
}): string {
  const lines: string[] = ["---", `id: ${params.id}`, `type: ${params.type}`, `status: ${params.status}`];
  if (params.delivery !== undefined) {
    lines.push(`delivery: ${params.delivery}`);
  }
  lines.push(`owners: [${params.owners.join(", ")}]`);
  if (params.scopes.length === 0) {
    lines.push("scopes: []");
  } else {
    lines.push("scopes:", ...params.scopes.map((scope) => `  - ${scope}`));
  }
  const invariantKeys = Object.keys(params.invariants).sort();
  if (invariantKeys.length === 0) {
    lines.push("invariants: {}");
  } else {
    lines.push(
      "invariants:",
      ...invariantKeys.map((key) => `  ${key}: ${serializeInvariantValue(params.invariants[key] as InvariantValue)}`),
    );
  }
  const linkVerbs = Object.keys(params.links).sort();
  if (linkVerbs.length === 0) {
    lines.push("links: {}");
  } else {
    lines.push("links:");
    for (const verb of linkVerbs) {
      const targets = params.links[verb as keyof NodeLinks] ?? [];
      lines.push(`  ${verb}:`, ...targets.map((target) => `    - ${target}`));
    }
  }
  if (params.needsReview) {
    lines.push("needs_review: true");
  }
  lines.push("---", "", `# ${params.title}`, "", params.body.replace(/\s+$/u, ""), "");
  return lines.join("\n");
}

function extractWikilinks(body: string): readonly string[] {
  const matches = body.matchAll(/\[\[([^\]\n]+)\]\]/gu);
  return [...new Set([...matches].map((match) => (match[1] as string).trim()))];
}

export interface GardenerFixtureNodeParams {
  readonly id: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly owners?: readonly string[];
  readonly scopes?: readonly ScopeSelector[];
  readonly invariants?: NodeInvariants;
  readonly links?: NodeLinks;
  readonly needsReview?: boolean;
  readonly title?: string;
  readonly body?: string;
  readonly relativePath?: string;
  readonly inherited?: boolean;
}

/** Builds a complete `WikiNode` (frontmatter + body + Git provenance) from terse overrides. */
export function makeGardenerNode(params: GardenerFixtureNodeParams): WikiNode {
  const title = params.title ?? `Fixture ${params.id}`;
  const body = params.body ?? `Fixture body for \`${params.id}\`.`;
  const owners = params.owners ?? ["john"];
  const scopes = params.scopes ?? [];
  const invariants = params.invariants ?? {};
  const links = params.links ?? {};
  const needsReview = params.needsReview ?? false;
  const rawMarkdown = renderRawMarkdown({
    id: params.id,
    type: params.type,
    status: params.status,
    ...(params.delivery === undefined ? {} : { delivery: params.delivery }),
    owners,
    scopes,
    invariants,
    links,
    needsReview,
    title,
    body,
  });
  const inherited = params.inherited ?? false;
  return {
    id: params.id,
    type: params.type,
    status: params.status,
    ...(params.delivery === undefined ? {} : { delivery: params.delivery }),
    owners,
    scopes,
    invariants,
    links,
    ...(needsReview ? { needsReview: true } : {}),
    title,
    body,
    rawMarkdown,
    wikilinks: extractWikilinks(body),
    provenance: {
      workspaceId: inherited ? "wizos" : GARDENER_FIXTURE_WORKSPACE_ID,
      vaultRole: inherited ? "org-root" : "product-workspace",
      inherited,
      sourceRef: "refs/heads/main",
      commitSha: GARDENER_FIXTURE_COMMIT_SHA,
      blobSha: null,
      contentSha256: sha256Hex(rawMarkdown),
      relativePath:
        params.relativePath ?? `${fixtureNodeDirectory(params.type)}/${params.id}.md`,
    },
  };
}

/* -------------------------------------------------------------------------------------------- */
/* The gardener fixture graph (covers every pass and all 6 GardenerDriftKinds)                   */
/* -------------------------------------------------------------------------------------------- */

export const GARDENER_FIXTURE_NODES: readonly WikiNode[] = [
  // ---- Pass 1: `all-tracked-work-completed` (every tracked ref is completed) -----------------
  makeGardenerNode({
    id: "spec-gardener-delivery-ready",
    type: "spec",
    status: "active-truth",
    delivery: "planned",
    scopes: ["path:packages/core/src/gardener/**", "domain:automation-metabolism"],
    links: { "tracked-by": ["linear://WOS-19", "linear://WOS-20"] },
    title: "Spec: Gardener Delivery Ready",
    body: "Every tracked work item is Done, so `delivery` should flip from `planned` to `shipped`.",
  }),
  // ---- Pass 1 control: one tracked ref still `started` -> no delivery finding ----------------
  makeGardenerNode({
    id: "arch-gardener-delivery-partial",
    type: "architecture",
    status: "active-truth",
    delivery: "in-progress",
    scopes: ["path:packages/core/src/gardener/**", "domain:automation-metabolism"],
    links: { "tracked-by": ["linear://WOS-19", "linear://WOS-21"] },
    title: "Architecture: Gardener Delivery Partial",
  }),
  // ---- Pass 1: `broken-external-work-ref` (unparsable URI) ----------------------------------
  makeGardenerNode({
    id: "spec-gardener-broken-ref",
    type: "spec",
    status: "active-truth",
    delivery: "planned",
    scopes: ["path:packages/core/src/gardener/**", "domain:automation-metabolism"],
    links: { "tracked-by": ["linear://not-a-work-ref"] },
    title: "Spec: Gardener Broken Work Ref",
  }),
  // ---- Pass 1: `broken-external-work-ref` (parseable but unresolvable URI) -------------------
  makeGardenerNode({
    id: "spec-gardener-unresolved-ref",
    type: "spec",
    status: "active-truth",
    delivery: "in-progress",
    scopes: ["path:packages/core/src/gardener/**", "domain:automation-metabolism"],
    links: { "tracked-by": ["linear://WOS-999"] },
    title: "Spec: Gardener Unresolved Work Ref",
  }),
  // ---- Pass 1: `governed-paths-churned-on-needs-review` (stale ratified decision) ------------
  makeGardenerNode({
    id: "decision-gardener-stale",
    type: "decision",
    status: "ratified-decision",
    needsReview: true,
    scopes: ["path:packages/core/src/gardener/**", "domain:automation-metabolism"],
    links: { constrains: ["spec-gardener-delivery-ready"] },
    title: "Decision: Gardener Stale Contract",
    body: "This decision is flagged `needs_review` while code keeps churning under its paths.",
  }),
  // ---- Pass 1: `unaddressed-contradiction` (live target) ------------------------------------
  makeGardenerNode({
    id: "spec-gardener-contradiction",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["domain:automation-metabolism"],
    links: { contradicts: ["decision-gardener-stale"] },
    title: "Spec: Gardener Contradiction",
  }),
  // ---- Pass 1 control: contradiction against a superseded node is already resolved -----------
  makeGardenerNode({
    id: "spec-gardener-contradiction-resolved",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["domain:automation-metabolism"],
    links: { contradicts: ["D-gardener-superseded"] },
    title: "Spec: Gardener Contradiction Resolved",
  }),
  makeGardenerNode({
    id: "D-gardener-superseded",
    type: "decision",
    status: "superseded",
    scopes: ["domain:automation-metabolism"],
    title: "D: Gardener Superseded Decision",
  }),
  // ---- Pass 1: `hypothesis-challenge-threshold` (two inbound `challenges` edges) -------------
  makeGardenerNode({
    id: "hypothesis-gardener-challenged",
    type: "note",
    status: "hypothesis",
    scopes: ["domain:automation-metabolism"],
    title: "Hypothesis: Gardener Challenge Threshold",
  }),
  makeGardenerNode({
    id: "evidence-gardener-challenge-a",
    type: "evidence",
    status: "active-truth",
    scopes: ["domain:automation-metabolism"],
    links: { challenges: ["hypothesis-gardener-challenged"] },
    title: "Evidence: Gardener Challenge A",
  }),
  makeGardenerNode({
    id: "evidence-gardener-challenge-b",
    type: "evidence",
    status: "active-truth",
    scopes: ["domain:automation-metabolism"],
    links: { challenges: ["hypothesis-gardener-challenged"] },
    title: "Evidence: Gardener Challenge B",
  }),
  // ---- Pass 1: `expired-cut-line-non-goal` (cut-2 already completed) ------------------------
  makeGardenerNode({
    id: "non-goal-gardener-expired",
    type: "non-goal",
    status: "active-truth",
    invariants: { cut_line_phase: "cut-2" },
    scopes: ["domain:automation-metabolism"],
    title: "Non-Goal: Gardener Expired Cut Line",
  }),
  // ---- Pass 1 control: non-goal on an unfinished cut line -> no finding ---------------------
  makeGardenerNode({
    id: "non-goal-gardener-active",
    type: "non-goal",
    status: "active-truth",
    invariants: { cut_line_phase: "cut-3" },
    scopes: ["domain:automation-metabolism"],
    title: "Non-Goal: Gardener Active Cut Line",
  }),
  // ---- Pass 1 control: clean, shipped spec -> no findings -----------------------------------
  makeGardenerNode({
    id: "spec-gardener-clean",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["domain:automation-metabolism"],
    links: { "tracked-by": ["linear://WOS-16"] },
    title: "Spec: Gardener Clean",
  }),
  // ---- Pass 2: two `exploratory` notes sharing one `ScopeSelector` --------------------------
  makeGardenerNode({
    id: "note-gardener-exploratory-a",
    type: "note",
    status: "exploratory",
    scopes: ["domain:gardener-formalization"],
    title: "Exploratory: Gardener Formalization A",
    body: "Agents keep re-deriving the gardener pass ordering.",
  }),
  makeGardenerNode({
    id: "note-gardener-exploratory-b",
    type: "note",
    status: "exploratory",
    scopes: ["domain:gardener-formalization"],
    title: "Exploratory: Gardener Formalization B",
    body: "Second unstructured note about the same recurring gap.",
  }),
  // ---- Pass 3: the canonical tuning target playbook -----------------------------------------
  makeGardenerNode({
    id: "playbook-session-and-receipt-harvesting",
    type: "playbook",
    status: "active-truth",
    delivery: "in-progress",
    scopes: [
      "domain:automation-metabolism",
      "path:packages/core/src/harvester/**",
      "path:packages/core/src/gardener/**",
    ],
    invariants: {
      hypothesis_challenge_threshold: 2,
      formalization_cluster_threshold: 2,
      playbook_rejection_rate_threshold: 0.3,
      playbook_edit_distance_threshold_chars: 240,
    },
    links: {
      "derives-from": ["spec-context-compiler-and-metabolism", "arch-federated-context-and-execution-seam"],
      "tracked-by": ["linear://P-WOS-17", "linear://WOS-16"],
    },
    title: "Playbook: Daily Session/Receipt Harvesting & Weekly Epistemic Gardening",
    body: [
      "## 1. Signal Selection Rubric (What Earns a Node)",
      "",
      "Stage a Context Diff Proposal only when a candidate learning is non-obvious, reusable,",
      "and deduplicated across parallel waves.",
      "",
      "## 2. Speed 1 — Daily `Economy` Harvester Rules",
      "",
      "Stage 3–7 high-signal proposals per active 24h window.",
      "",
      "## 3. Speed 2 — Weekly `Frontier` Gardener & Meta-Learning Rules",
      "",
      "Audit delivery drift, cluster Context Misses, and self-tune this playbook from Inbox reviews.",
    ].join("\n"),
  }),
];

/** ID-sorted snapshot matching the vault read provider's canonical ordering. */
export const GARDENER_FIXTURE_SNAPSHOT: VaultSnapshot = {
  manifest: GARDENER_FIXTURE_MANIFEST,
  workspaceRoot: `/fixtures/${GARDENER_FIXTURE_WORKSPACE_ID}`,
  sourceRef: "refs/heads/main",
  commitSha: GARDENER_FIXTURE_COMMIT_SHA,
  inheritedCommitSha: null,
  nodes: [...GARDENER_FIXTURE_NODES].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  ),
  diagnostics: [],
};

/** Looks a fixture node up by canonical ID; throws loudly on typos. */
export function gardenerFixtureNode(nodeId: string): WikiNode {
  const node = GARDENER_FIXTURE_NODES.find((candidate) => candidate.id === nodeId);
  if (node === undefined) {
    throw new Error(`[wikiwiz] unknown gardener fixture node '${nodeId}'`);
  }
  return node;
}

/** Returns the fixture snapshot with extra nodes merged in canonical ID-sorted order. */
export function snapshotWithGardenerNodes(
  extraNodes: readonly WikiNode[],
  base: VaultSnapshot = GARDENER_FIXTURE_SNAPSHOT,
): VaultSnapshot {
  const byId = new Map(base.nodes.map((node) => [node.id, node]));
  for (const node of extraNodes) {
    byId.set(node.id, node);
  }
  return {
    ...base,
    nodes: [...byId.values()].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    ),
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Execution-adapter double (`resolveWorkRefs` + `fileQuarantinedFinding`)                       */
/* -------------------------------------------------------------------------------------------- */

export interface ResolvedWorkRefOverrides {
  readonly title?: string;
  readonly state?: string;
  readonly stateType?: ExecutionStateType;
  readonly labels?: readonly string[];
  readonly completedAt?: string | null;
  readonly projectRef?: string | null;
  readonly blockedByRefs?: readonly string[];
  readonly entityKind?: ExecutionEntityKind;
}

/** Builds a resolved live tracker ref for a canonical `linear://` URI. */
export function makeResolvedWorkRef(
  uri: string,
  overrides: ResolvedWorkRefOverrides = {},
): ResolvedExecutionWorkRef {
  const parsed = parseLinearWorkRef(uri);
  if (parsed === null) {
    throw new Error(`[wikiwiz] fixture work ref '${uri}' is not canonical`);
  }
  const stateType = overrides.stateType ?? "completed";
  return {
    ...parsed,
    entityKind: overrides.entityKind ?? parsed.entityKind ?? "issue",
    title: overrides.title ?? `${parsed.externalId} fixture work item`,
    state: overrides.state ?? (stateType === "completed" ? "Done" : "In Progress"),
    stateType,
    labels: overrides.labels ?? [],
    updatedAt: GARDENER_FIXTURE_NOW,
    completedAt:
      overrides.completedAt !== undefined
        ? overrides.completedAt
        : stateType === "completed"
          ? GARDENER_FIXTURE_NOW
          : null,
    projectRef: overrides.projectRef ?? null,
    blockedByRefs: overrides.blockedByRefs ?? [],
  };
}

/** Default live tracker state used by the gardener fixture graph. */
export const GARDENER_FIXTURE_RESOLVED_WORK_REFS: ReadonlyMap<string, ResolvedExecutionWorkRef> =
  new Map<string, ResolvedExecutionWorkRef>([
    ["linear://WOS-16", makeResolvedWorkRef("linear://WOS-16", { stateType: "completed" })],
    ["linear://WOS-19", makeResolvedWorkRef("linear://WOS-19", { stateType: "completed" })],
    ["linear://WOS-20", makeResolvedWorkRef("linear://WOS-20", { stateType: "completed" })],
    ["linear://WOS-21", makeResolvedWorkRef("linear://WOS-21", { stateType: "started" })],
    [
      "linear://P-WOS-17",
      makeResolvedWorkRef("linear://P-WOS-17", {
        entityKind: "project",
        stateType: "started",
        state: "In Progress",
      }),
    ],
  ]);

export interface FixtureExecutionAdapterOptions {
  readonly resolved?: ReadonlyMap<string, ResolvedExecutionWorkRef>;
  /** When set, `resolveWorkRefs` rejects with this error (adapter outage simulation). */
  readonly resolveError?: Error;
}

export interface FixtureExecutionAdapter extends FullExecutionAdapterContract {
  readonly quarantinedSubmissions: readonly QuarantinedFindingSubmission[];
  readonly resolveWorkRefsCalls: readonly (readonly string[])[];
}

/**
 * In-memory `FullExecutionAdapterContract` double. `resolveWorkRefs` returns only the URIs in
 * the injected map, so an unknown-but-parseable URI surfaces as `unresolved` exactly like a
 * deleted Linear issue. Quarantined submissions are recorded for assertions.
 */
export function createFixtureExecutionAdapter(
  options: FixtureExecutionAdapterOptions = {},
): FixtureExecutionAdapter {
  const resolved = options.resolved ?? GARDENER_FIXTURE_RESOLVED_WORK_REFS;
  const quarantinedSubmissions: QuarantinedFindingSubmission[] = [];
  const resolveWorkRefsCalls: string[][] = [];

  return {
    scheme: "linear",
    parseWorkRef(uri: string): ExecutionWorkRef | null {
      return parseLinearWorkRef(uri);
    },
    async resolveWorkRefs(
      uris: readonly string[],
    ): Promise<ReadonlyMap<string, ResolvedExecutionWorkRef>> {
      resolveWorkRefsCalls.push([...uris]);
      if (options.resolveError !== undefined) {
        throw options.resolveError;
      }
      const found = new Map<string, ResolvedExecutionWorkRef>();
      for (const uri of uris) {
        const match = resolved.get(uri);
        if (match !== undefined) {
          found.set(uri, match);
        }
      }
      return found;
    },
    async listCompletedReceipts() {
      return [];
    },
    async listEscalationThreads() {
      return [];
    },
    async fileQuarantinedFinding(
      submission: QuarantinedFindingSubmission,
    ): Promise<QuarantinedFindingReceipt> {
      quarantinedSubmissions.push(submission);
      const created = quarantinedSubmissions.length - 1;
      const externalId = `WOS-${900 + created}`;
      return {
        workRef: {
          uri: `linear://${externalId}`,
          scheme: "linear",
          externalId,
          entityKind: "issue",
          teamKey: "WOS",
          number: 900 + created,
        },
        created: true,
        state: "Backlog",
        stateType: "backlog",
        title: submission.title,
        dedupKey: submission.dedupKey,
        url: `https://linear.app/fixture/issue/${externalId}`,
      };
    },
    get quarantinedSubmissions(): readonly QuarantinedFindingSubmission[] {
      return quarantinedSubmissions;
    },
    get resolveWorkRefsCalls(): readonly (readonly string[])[] {
      return resolveWorkRefsCalls;
    },
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Commit / review-event / context-miss builders                                                 */
/* -------------------------------------------------------------------------------------------- */

export interface FixtureCommitParams {
  readonly commitSha: string;
  readonly shortSha?: string;
  readonly subject?: string;
  readonly body?: string;
  readonly committedAtIso?: string;
  readonly changedPaths: readonly string[];
  readonly referencedWorkRefs?: readonly string[];
}

/** Builds a landed `HarvestedGitCommit` fixture. */
export function makeGardenerCommit(params: FixtureCommitParams): HarvestedGitCommit {
  return {
    commitSha: params.commitSha,
    shortSha: params.shortSha ?? params.commitSha.slice(0, 7),
    subject: params.subject ?? `Fixture commit ${params.shortSha ?? params.commitSha.slice(0, 7)}`,
    body: params.body ?? "",
    authorName: "Fixture Author",
    committedAtIso: params.committedAtIso ?? GARDENER_FIXTURE_NOW,
    changedPaths: [...params.changedPaths],
    defensiveComments: [],
    referencedWorkRefs: params.referencedWorkRefs ?? [],
  };
}

/** A commit touching a path governed by `decision-gardener-stale` (`needs_review: true`). */
export const GARDENER_FIXTURE_CHURN_COMMIT = makeGardenerCommit({
  commitSha: "abcdef1234567890abcdef1234567890abcdef12",
  subject: "Gardener: churn a path governed by a needs-review decision",
  changedPaths: [
    "packages/core/src/gardener/internal.ts",
    "packages/core/src/gardener/weekly-gardener.ts",
  ],
  referencedWorkRefs: ["linear://WOS-19"],
});

/** A commit touching no governed path (control). */
export const GARDENER_FIXTURE_UNRELATED_COMMIT = makeGardenerCommit({
  commitSha: "fedcba0987654321fedcba0987654321fedcba09",
  subject: "Unrelated docs tweak",
  changedPaths: ["docs/readme.md"],
});

export interface FixtureReviewEventParams {
  readonly reviewId: string;
  readonly proposalId?: string;
  readonly producerId?: string;
  readonly decision: ProposalReviewDecision;
  readonly reason?: string | null;
  readonly editDistanceChars?: number;
  readonly reviewer?: string;
  readonly createdAt?: string;
  readonly targetNodeId?: string;
}

/** Builds a `ProposalReviewTelemetryEvent` fixture (Ratification Inbox receipt). */
export function makeReviewEvent(
  params: FixtureReviewEventParams,
): ProposalReviewTelemetryEvent {
  return {
    reviewId: params.reviewId,
    proposalId: params.proposalId ?? `proposal-${params.reviewId}`,
    producerId: params.producerId ?? "daily-harvester",
    producerModelTier: "economy",
    operation: "create-node",
    candidateNodeType: "landmine",
    targetNodeId: params.targetNodeId ?? "landmine-fixture-review",
    decision: params.decision,
    reason: params.reason ?? null,
    editDistanceChars: params.editDistanceChars ?? 0,
    reviewer: params.reviewer ?? "john",
    createdAt: params.createdAt ?? GARDENER_FIXTURE_NOW,
  };
}

export interface FixtureContextMissParams {
  readonly missId: string;
  readonly reason?: ContextMissRecord["reason"];
  readonly requestedScopes: readonly string[];
  readonly queryText?: string;
  readonly workRef?: string;
  readonly createdAt?: string;
  readonly resolvedByNodeId?: string | null;
}

/** Builds a `ContextMissRecord` fixture (unresolved by default). */
export function makeContextMiss(params: FixtureContextMissParams): ContextMissRecord {
  return {
    missId: params.missId,
    workspaceId: GARDENER_FIXTURE_WORKSPACE_ID,
    reason: params.reason ?? "zero-governing-nodes",
    requestedScopes: [...params.requestedScopes],
    ...(params.queryText === undefined ? {} : { queryText: params.queryText }),
    ...(params.workRef === undefined ? {} : { workRef: params.workRef }),
    resolvedByNodeId: params.resolvedByNodeId ?? null,
    createdAt: params.createdAt ?? GARDENER_FIXTURE_NOW,
  };
}
