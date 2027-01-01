/**
 * Disposable SQLite Sidecar Store Contracts (`index.sqlite`, `staging.sqlite`, `telemetry.sqlite`).
 *
 * Derived from:
 * - `wiki/decisions/D001-hybrid-git-markdown-storage.md`
 * - `wiki/specs/spec-sqlite-ddl-v1.md`
 */

import type {
  MetabolismCadence,
  MetabolismRunInput,
  MetabolismRunRecord,
  MetabolismWatermarkInput,
  MetabolismWatermarkRecord,
  SessionCaptureCheckpointInput,
  SessionCaptureCheckpointRecord,
  SessionGuardrailCoverageInput,
  SessionGuardrailCoverageRecord,
  SessionWatermarkCursor,
  SessionWatermarkCursorInput,
} from "./metabolism.js";
import type {
  ApprovalCategory,
  DeliveryState,
  EpistemicStatus,
  LinkVerb,
  NodeType,
  RoutingTier,
  ScopeNamespace,
  ScopeSelector,
  WikiNode,
} from "./ontology.js";
import type {
  CompileTelemetryEvent,
  ContextMissInput,
  ContextMissRecord,
  ProposalReviewInput,
  ProposalReviewTelemetryEvent,
  ProposalStatus,
  ProposalSubmission,
  StagedProposalRecord,
} from "./proposals.js";
import type { VaultSnapshot } from "./validation.js";

export const SIDECAR_NAMES = [
  "index.sqlite",
  "staging.sqlite",
  "telemetry.sqlite",
] as const;

export type SidecarName = (typeof SIDECAR_NAMES)[number];

export type DigestGeneratorId = "deterministic-v1" | "economy-model";

export interface NodeDigestRecord {
  readonly nodeId: string;
  readonly contentSha256: string;
  /** `L0` (~25–40 tokens): `[id | type | status | delivery] — one-line thesis + governed scopes`. */
  readonly l0Signature: string;
  /** `L1` (~150–300 tokens): core claims, invariants, outbound constraints, supersession notes. */
  readonly l1Digest: string;
  readonly l0Tokens: number;
  readonly l1Tokens: number;
  readonly l2Tokens: number;
  readonly generator: DigestGeneratorId;
  readonly createdAt: string;
  /** Optional `L1` section outline headings extracted from the canonical Markdown (`WOS-201` / `WOS-203`). */
  readonly sectionHeadings?: readonly string[];
}

export interface GraphEdgeRecord {
  readonly sourceId: string;
  readonly verb: LinkVerb;
  readonly targetId: string;
  readonly isExternalUri: boolean;
  readonly ordinal: number;
}

export interface WikilinkRecord {
  readonly sourceId: string;
  readonly targetId: string;
  readonly ordinal: number;
}

export interface NodeScopeRecord {
  readonly nodeId: string;
  readonly selector: ScopeSelector;
  readonly namespace: ScopeNamespace;
  readonly pattern: string;
}

export interface NodeEmbeddingRecord {
  readonly nodeId: string;
  readonly contentSha256: string;
  readonly modelId: string;
  readonly dimensions: number;
  readonly vector: Float32Array;
  readonly createdAt: string;
}

/**
 * Authority ranking multipliers applied after FTS5 BM25 scoring (`WOS-201` / `WOS-204`).
 * Ensures human-ratified decisions and active truth outrank exploratory drafts and retired notes
 * when lexical relevance is comparable.
 */
export const SEARCH_AUTHORITY_MULTIPLIERS = {
  "ratified-decision": 1.35,
  "active-truth": 1.2,
  hypothesis: 0.95,
  exploratory: 0.8,
  superseded: 0.35,
  archived: 0.25,
} as const satisfies Readonly<Record<EpistemicStatus, number>>;

/**
 * Column weights passed to SQLite FTS5 `bm25(nodes_fts, ...)` aligned to `nodes_fts` column order:
 * `(title, scopes_text, invariants_text, l1_digest, body_markdown)` (`WOS-201` / `WOS-204`).
 */
export const SEARCH_FIELD_WEIGHTS = {
  title: 10.0,
  scopesText: 6.0,
  invariantsText: 5.0,
  l1Digest: 3.0,
  bodyMarkdown: 1.0,
} as const;

/** Maximum additive multiplier cap from inbound graph references (`WOS-201` / `WOS-204`). */
export const SEARCH_INBOUND_HUB_BONUS_CAP = 0.25 as const;

/** Maximum expanded glossary aliases appended per query token (`WOS-201` / `WOS-204`). */
export const MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN = 3 as const;

/** One glossary canonical term plus its synonym aliases extracted from a `type: glossary` node. */
export interface GlossaryAliasEntry {
  readonly canonicalTerm: string;
  readonly aliases: readonly string[];
  readonly sourceNodeId: string;
}

/** Normalized lowercase query token -> bounded synonym expansions derived from vault glossary docs. */
export type GlossarySynonymMap = Readonly<Record<string, readonly string[]>>;

/** Supersession tombstone notice returned alongside search hits when a superseded doc matches (`WOS-201` / `WOS-204`). */
export interface SearchTombstoneNotice {
  readonly supersededNodeId: string;
  readonly supersededByNodeId: string;
  readonly notice: string;
}

export interface FtsSearchQuery {
  readonly queryText: string;
  readonly limit?: number;
  readonly excludeNodeIds?: readonly string[];
  readonly allowedStatuses?: readonly EpistemicStatus[];
  readonly allowedDeliveries?: readonly DeliveryState[];
  readonly allowedTypes?: readonly NodeType[];
  /** When `true`, include `archived` and `superseded` nodes (defaults to `false`, `WOS-201` / `WOS-204`). */
  readonly includeRetired?: boolean;
  /** Snake-case alias accepted by tool callers (`WOS-201` / `WOS-204`). */
  readonly include_retired?: boolean;
}

export interface FtsSearchHit {
  readonly nodeId: string;
  /** Normalized positive relevance score derived from SQLite FTS5 `bm25(nodes_fts)`. */
  readonly lexicalScore: number;
  readonly snippet?: string;
  /** Directional 1-hop cross-vault provenance (`D021` §3, `WOS-132` / `WOS-137`). */
  readonly owningWorkspaceId?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
}

export interface IndexRebuildSummary {
  readonly workspaceId: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly totalNodes: number;
  readonly inheritedNodes: number;
  readonly reusedDigests: number;
  readonly computedDigests: number;
  readonly edgeCount: number;
  readonly wikilinkCount: number;
  readonly durationMs: number;
  /**
   * `true` when `index_meta.snapshot_digest` (plus `node_count`) already matched
   * `computeVaultSnapshotDigest(snapshot)` so no table `DELETE`/`INSERT` or FTS5 rebuild ran
   * (`D012`, `WOS-78` / `WOS-81`).
   */
  readonly skippedUnchanged?: boolean;
  /** Deterministic `computeVaultSnapshotDigest(snapshot)` evaluated for this rebuild (`D012`). */
  readonly snapshotDigest?: string;
}

export interface IndexRebuildOptions {
  readonly forceRebuild?: boolean;
}

export interface IndexStoreContract {
  /**
   * Rebuilds the derived index from one canonical snapshot.
   *
   * `options.forceRebuild` bypasses the snapshot-digest skip so a caller can force a full
   * transactional `DELETE`/`INSERT` + FTS5 rebuild even when the snapshot is unchanged (`WOS-81`).
   */
  rebuildFromSnapshot(
    snapshot: VaultSnapshot,
    options?: IndexRebuildOptions,
  ): IndexRebuildSummary;
  getNode(nodeId: string): WikiNode | null;
  listNodes(): readonly WikiNode[];
  getDigest(nodeId: string, contentSha256?: string): NodeDigestRecord | null;
  getOutboundEdges(sourceId: string, verbs?: readonly LinkVerb[]): readonly GraphEdgeRecord[];
  getInboundEdges(targetId: string, verbs?: readonly LinkVerb[]): readonly GraphEdgeRecord[];
  getScopesForNamespace(namespace: ScopeNamespace): readonly NodeScopeRecord[];
  searchFts(query: FtsSearchQuery): readonly FtsSearchHit[];
  close(): void;
}

export interface StagingStoreContract {
  submitProposal(submission: ProposalSubmission): StagedProposalRecord;
  getProposal(
    proposalId: string,
    options?: {
      readonly currentHeadSha256?: string | null;
      readonly headSha256ByNodeId?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
    },
  ): StagedProposalRecord | null;
  listProposals(options?: {
    readonly status?: ProposalStatus;
    readonly targetNodeId?: string;
    readonly limit?: number;
    readonly headSha256ByNodeId?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  }): readonly StagedProposalRecord[];
  reviewProposal(input: ProposalReviewInput): StagedProposalRecord;
  /**
   * Updates the recorded `review_note` on an already-`rejected` proposal (for example, when a
   * reviewer clicks 1-click `Dismiss` and then adds an optional note for Sweeper).
   */
  updateRejectedReason?(input: {
    readonly proposalId: string;
    readonly reason: string;
    readonly reviewer: string;
  }): StagedProposalRecord;
  /**
   * Optional Sprint 4 (`D007`, `WOS-45`) helper retiring unreviewed Harvester-generated `patch-node`
   * drafts whose `baseContentSha256` is `stale-base` relative to `refs/heads/main`.
   */
  retireStaleProposals?(options: {
    readonly headSha256ByNodeId: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
    readonly producerIds?: readonly string[];
    readonly operations?: readonly ProposalSubmission["operation"][];
    readonly reviewedBy?: string;
    readonly reason?: string;
  }): readonly StagedProposalRecord[];
  /**
   * Restores pending proposals that were marked `superseded` when `combinedProposalId` was staged
   * (e.g. if the human dismisses the combined draft and chooses `Restore earlier drafts`).
   */
  restoreSupersededProposals?(input: {
    readonly combinedProposalId: string;
    readonly reviewer?: string;
  }): readonly StagedProposalRecord[];
  close(): void;
}

export interface TelemetryStoreContract {
  recordCompileEvent(
    event: Omit<CompileTelemetryEvent, "eventId" | "createdAt"> & {
      readonly eventId?: string;
      readonly createdAt?: string;
    },
  ): CompileTelemetryEvent;
  recordContextMiss(input: ContextMissInput): ContextMissRecord;
  resolveContextMiss(missId: string, resolvedByNodeId: string): void;
  listUnresolvedContextMisses(limit?: number): readonly ContextMissRecord[];
  recordProposalReviewEvent(
    event: Omit<ProposalReviewTelemetryEvent, "reviewId" | "createdAt"> & {
      readonly reviewId?: string;
      readonly createdAt?: string;
    },
  ): ProposalReviewTelemetryEvent;
  /**
   * Updates the `reason` on the latest `reject` telemetry event for `proposalId` in place so an
   * optional post-dismiss note refines feedback without double-counting the rejection.
   */
  updateLatestRejectionReason?(input: {
    readonly proposalId: string;
    readonly reason: string;
    readonly reviewer: string;
  }): ProposalReviewTelemetryEvent | null;
  listProposalReviewEvents(limit?: number): readonly ProposalReviewTelemetryEvent[];
  listProposalReviewEventsSince(
    sinceIso: string,
    limit?: number,
  ): readonly ProposalReviewTelemetryEvent[];
  getMetabolismWatermark(
    workspaceId: string,
    cadence: MetabolismCadence,
  ): MetabolismWatermarkRecord | null;
  upsertMetabolismWatermark(input: MetabolismWatermarkInput): MetabolismWatermarkRecord;
  recordMetabolismRun(input: MetabolismRunInput): MetabolismRunRecord;
  listMetabolismRuns(options?: {
    readonly workspaceId?: string;
    readonly cadence?: MetabolismCadence;
    readonly limit?: number;
  }): readonly MetabolismRunRecord[];
  /** Optional Sprint 4 (`D007`, `WOS-46`) per-session distillation watermark accessors (`telemetry_meta`). */
  getSessionWatermark?(workspaceId: string, sessionId: string): SessionWatermarkCursor | null;
  upsertSessionWatermark?(input: SessionWatermarkCursorInput): SessionWatermarkCursor;
  listSessionWatermarks?(workspaceId: string): readonly SessionWatermarkCursor[];
  /**
   * Optional Sprint 9 (`D012`, `WOS-78` / `WOS-81` / `WOS-83`) SQLite `SessionGuardrailLedger`
   * accessors persisting `guardrail_coverage:<workspaceId>:<sessionId>` rows in `telemetry_meta`.
   */
  getSessionGuardrailCoverage?(
    workspaceId: string,
    sessionId: string,
  ): SessionGuardrailCoverageRecord | null;
  upsertSessionGuardrailCoverage?(
    input: SessionGuardrailCoverageInput,
  ): SessionGuardrailCoverageRecord;
  listSessionGuardrailCoverages?(workspaceId: string): readonly SessionGuardrailCoverageRecord[];
  /**
   * Optional Sprint 12 (`D015`) SQLite `SessionCaptureCheckpoint` accessors persisting
   * `capture_checkpoint:<workspaceId>:<sessionId>` rows in `telemetry_meta`.
   */
  getSessionCaptureCheckpoint?(
    workspaceId: string,
    sessionId: string,
  ): SessionCaptureCheckpointRecord | null;
  upsertSessionCaptureCheckpoint?(
    input: SessionCaptureCheckpointInput,
  ): SessionCaptureCheckpointRecord;
  listSessionCaptureCheckpoints?(workspaceId: string): readonly SessionCaptureCheckpointRecord[];
  close(): void;
}

/**
 * Plain-English timeline origin buckets for the unified `Recent changes` feed (`D019` §5).
 */
export const RECENT_CHANGE_ORIGINS = [
  "auto-saved",
  "from-chat",
  "your-edit",
  "inbox-approved",
  "sync-stash",
] as const;

export type RecentChangeOrigin = (typeof RECENT_CHANGE_ORIGINS)[number];

export function isRecentChangeOrigin(value: unknown): value is RecentChangeOrigin {
  return (
    typeof value === "string" &&
    (RECENT_CHANGE_ORIGINS as readonly string[]).includes(value)
  );
}

/**
 * Durable receipt persisted in SQLite `recent_changes` for two-tier Undo and the unified
 * `Recent changes` timeline (`D018` §4, `D019` §5, `WOS-132` / `WOS-133`).
 *
 * `beforeMarkdown` stores full prior UTF-8 Markdown (`null` only when creating a net-new file) so
 * 1-click Undo survives restarts and works on non-Git or `with-project` vaults
 * (`auto_saved_receipts_persist_before_markdown: true`).
 */
export interface RecentChangeReceipt {
  readonly changeId: string;
  readonly nodeId: string;
  readonly relativePath: string;
  readonly tier: RoutingTier;
  readonly category: ApprovalCategory | null;
  readonly summary: string;
  readonly beforeMarkdown: string | null;
  readonly afterMarkdown: string | null;
  readonly gitCommitSha: string | null;
  readonly undoneAt: string | null;
  readonly createdAt: string;
  readonly origin?: RecentChangeOrigin | null;
  readonly nodeTitle?: string | null;
  readonly userDirectedQuote?: string | null;
  readonly transcriptVerified?: boolean | null;
  readonly proposalId?: string | null;
  /** Optional Sweeper run ID linking multi-file auto-saved changes for whole-sweep Undo (`WOS-201` / `WOS-206`). */
  readonly sweepRunId?: string | null;
}

export interface RecordRecentChangeInput {
  readonly changeId?: string;
  readonly nodeId: string;
  readonly relativePath: string;
  readonly tier: RoutingTier;
  readonly category?: ApprovalCategory | null;
  readonly summary: string;
  readonly beforeMarkdown: string | null;
  readonly afterMarkdown: string | null;
  readonly gitCommitSha?: string | null;
  readonly createdAt?: string;
  readonly origin?: RecentChangeOrigin | null;
  readonly nodeTitle?: string | null;
  readonly userDirectedQuote?: string | null;
  readonly transcriptVerified?: boolean | null;
  readonly proposalId?: string | null;
  /** Optional Sweeper run ID linking multi-file auto-saved changes for whole-sweep Undo (`WOS-201` / `WOS-206`). */
  readonly sweepRunId?: string | null;
}

export interface ListRecentChangesOptions {
  readonly limit?: number;
  readonly nodeId?: string;
  readonly tier?: RoutingTier;
  readonly category?: ApprovalCategory;
  readonly origin?: RecentChangeOrigin;
  readonly includeUndone?: boolean;
  readonly sinceIso?: string;
  /** Optional Sweeper run ID filter (`recent_changes.sweep_run_id`, `WOS-201` / `WOS-206`). */
  readonly sweepRunId?: string;
}

/**
 * SQLite-backed store contract for durable `recent_changes` Undo receipts (`D018` / `D019`).
 */
export interface RecentChangesStore {
  recordChange(input: RecordRecentChangeInput): RecentChangeReceipt;
  getChange(changeId: string): RecentChangeReceipt | null;
  listChanges(options?: ListRecentChangesOptions): readonly RecentChangeReceipt[];
  markUndone(changeId: string, undoneAt?: string): RecentChangeReceipt | null;
  /** Attaches the flushed background snapshot commit SHA after the `7000ms` quiet window closes. */
  attachCommitSha?(changeIds: readonly string[], gitCommitSha: string): number;
  /** Counts non-undone Tier 2 `"auto-saved"` receipts created at or after `sinceIso`. */
  countAutoSavedSince?(sinceIso: string): number;
  close(): void;
}
