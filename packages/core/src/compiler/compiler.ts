/**
 * Deterministic 4-stage Scope-Bound Context Compiler (`context.compile`, `WOS-11`).
 *
 * Implements `wiki/specs/spec-context-compiler-and-metabolism.md` §1 and the locked
 * `ContextCompilerContract` from `packages/core/src/contracts/compiler.ts`:
 *
 * 1. **Stage 1 — Hard Epistemic Filtering & Supersession Tombstoning** (`eligibility.ts`):
 *    archived nodes never enter a pack; superseded bodies are replaced by exact one-line
 *    tombstones when their active successor is packed; delivery/audience policy filters
 *    delivery-bearing specs/bets and (for `external-claims`) all unratified context.
 * 2. **Stage 2 — Exact & Glob Scope Join (Priority Band 1)**: caller selectors join node
 *    scopes bidirectionally; governing human-ratified guardrails pack at `L2` with graceful
 *    `L1`/`L0` degradation; matched exploratory notes pack at `L1` (never full-text `L2`).
 * 3. **Stage 3 — Causal Graph Neighborhood Expansion (Priority Band 2)**: breadth-first
 *    traversal over `derives-from` / `constrains` / `addresses` edges (outbound, plus inbound
 *    `constrains`/`addresses`) from ratified Stage 2 seeds, including inherited federated
 *    `org-root` nodes, plus active caller-scoped `non-goal`s.
 * 4. **Stage 4 — Hybrid Semantic Margin Fill, `D003` Isolation & `L0` Workspace Map
 *    (Priority Band 3)**: `IndexStore.searchFts` ranking with optional cosine fusion when
 *    `node_embeddings` rows and an `embedQuery` hook exist, isolated unratified notes, and an
 *    `L0` navigation map of the remaining graph.
 *
 * Every candidate is packed greedily in the locked
 * `(authorityRank, postureTypeRank, inheritedRank, id)` order with a strict `tokenBudget`.
 * A final deterministic trim pass guarantees both the structured token accounting and the
 * rendered Markdown fit inside the budget (dropped node IDs are reported in
 * `budget.droppedForBudgetIds`).
 *
 * The compiler is pure with respect to the canonical graph: it reads a `VaultSnapshot`
 * (default: `refs/heads/main` via the Git-ref vault reader), rebuilds a throwaway in-memory
 * `index.sqlite`, and never writes canonical state. Telemetry is the only side effect, and
 * only when a `TelemetryStore` is attached.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";

import {
  DEFAULT_CAUSAL_MAX_HOPS,
  DEFAULT_TOKEN_BUDGET,
  TOKEN_ESTIMATOR_ID,
  estimateTokens,
  formatSupersessionTombstone,
} from "../contracts/compiler.js";
import type {
  AudiencePosture,
  CompiledNodeEntry,
  CompiledNodeMatchReason,
  ContextCompileRequest,
  ContextCompilerContract,
  ContextPack,
  ContextPackBudgetSummary,
  ContextPackDiagnostics,
  ContextPackSection,
  CrossVaultProvenance,
  PriorityBand,
  SupersessionTombstone,
} from "../contracts/compiler.js";
import {
  CAUSAL_EXPANSION_VERBS,
  isExternalWorkRefUri,
} from "../contracts/ontology.js";
import type {
  EpistemicStatus,
  LinkVerb,
  NodeType,
  ParsedScopeSelector,
  ResolutionTier,
  WikiNode,
} from "../contracts/ontology.js";
import type { ContextMissReason } from "../contracts/proposals.js";
import type { NodeDigestRecord } from "../contracts/storage.js";
import { resolveNodeOriginKind } from "../contracts/validation.js";
import type {
  GitTreeReadOptions,
  PeerVaultSummary,
  VaultReadMode,
  VaultSnapshot,
} from "../contracts/validation.js";
import { createVaultReadProvider } from "../git/vault-reader.js";
import { generateNodeDigest } from "../storage/digest.js";
import { openIndexStoreInMemory } from "../storage/index-store.js";
import type { IndexStore } from "../storage/index-store.js";
import type { TelemetryStore } from "../storage/telemetry-store.js";
import { evaluateEligibility } from "./eligibility.js";
import type { EligibilityResult } from "./eligibility.js";
import {
  compareCodeUnits,
  compareNodesByRank,
  isHumanRatifiedStatus,
} from "./ranking.js";
import { CONTEXT_PACK_SECTION_HEADINGS, renderContextPackMarkdown } from "./rendering.js";
import type { RenderedSectionInput } from "./rendering.js";
import { matchNodeScopes, parseScopeSelectors } from "./scope-matching.js";

/** Maximum number of FTS5 hits considered for Stage 4 margin fill. */
const FTS_CANDIDATE_LIMIT = 100;

/** Required traversal verbs for the outbound causal walk (Stage 3). */
const OUTBOUND_CAUSAL_VERBS: readonly LinkVerb[] = CAUSAL_EXPANSION_VERBS;

/** Inbound causal verbs: a `constrains`/`addresses` edge pointing at a seed is upstream lineage. */
const INBOUND_CAUSAL_VERBS: readonly LinkVerb[] = ["constrains", "addresses"];

/** Resolution preference by priority band. */
const FULL_RESOLUTIONS: readonly ResolutionTier[] = ["L2", "L1", "L0"];
const DIGEST_RESOLUTIONS: readonly ResolutionTier[] = ["L1", "L0"];
const MAP_RESOLUTIONS: readonly ResolutionTier[] = ["L0"];

/**
 * Stage 2 guardrail types that are packed at full `L2` when human-ratified
 * (`spec-context-compiler-and-metabolism` §1 Stage 2 + WOS-11 acceptance criteria).
 * Other scope-matched ratified nodes still join the pack at `L1` in Priority Band 1.
 */
const STAGE2_FULL_RESOLUTION_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  "landmine",
  "killed-approach",
  "env-fact",
  "decision",
  "spec",
  "architecture",
]);

/**
 * Token budget reserved for deterministic Markdown scaffolding (section headings and the blank
 * lines between blocks). The structured budget summary counts content tokens; reserving the
 * framing up-front guarantees `estimateTokens(renderedMarkdown) <= tokenBudget` as well,
 * without ever dropping a guardrail just to make room for a heading.
 */
const FRAMING_TOKEN_RESERVE = estimateTokens(
  Object.values(CONTEXT_PACK_SECTION_HEADINGS).join("\n\n"),
);

/** The minimal vault-reader surface the compiler needs (compatible with `VaultReadProvider`). */
export interface ContextVaultSource {
  readSnapshot(options: GitTreeReadOptions): VaultSnapshot;
}

export interface ContextCompilerOptions {
  /** Workspace root used for canonical Git-ref vault reads. */
  readonly workspaceRoot: string;
  /** Injectable vault source (defaults to the canonical `GitRefVaultReadProvider`). */
  readonly vaultSource?: ContextVaultSource;
  /** Optional telemetry sidecar; compile events / context misses are recorded when attached. */
  readonly telemetryStore?: TelemetryStore;
  /**
   * Optional caller-owned derived index already rebuilt from the same `VaultSnapshot`.
   *
   * Supplying it lets Cut 2 pre-seed `node_embeddings` (and reuse a warm on-disk
   * `.wikiwiz/index.sqlite`) so Stage 4 cosine fusion can actually activate. The compiler
   * never closes a caller-owned store; when omitted it builds and disposes a throwaway
   * in-memory index per compile.
   */
  readonly indexStore?: IndexStore;
  /** Whether inherited federated `org-root` vaults are merged (defaults to the reader's `true`). */
  readonly includeInherited?: boolean;
  /**
   * Optional deterministic query-embedding hook enabling cosine-similarity fusion in Stage 4.
   * Fusion only activates when `node_embeddings` rows exist in the derived index; without
   * this hook (or without embedding rows) Stage 4 is pure FTS5 lexical ranking.
   */
  readonly embedQuery?: (queryText: string) => Float32Array | readonly number[] | null;
}

/** A `ContextCompilerContract` bound to one workspace root. */
export interface ContextCompiler extends ContextCompilerContract {
  readonly workspaceRoot: string;
}

/* -------------------------------------------------------------------------------------------- */
/* Small deterministic helpers                                                                   */
/* -------------------------------------------------------------------------------------------- */

/**
 * Normalizes a caller budget to a non-negative integer. Absent / non-finite values fall back
 * to `DEFAULT_TOKEN_BUDGET`; fractional budgets truncate toward zero (deterministic).
 */
function normalizeTokenBudget(budget: number | undefined): number {
  if (budget === undefined || !Number.isFinite(budget)) {
    return DEFAULT_TOKEN_BUDGET;
  }
  return Math.max(0, Math.trunc(budget));
}

function normalizeMaxCausalHops(hops: 1 | 2 | undefined): 1 | 2 {
  return hops === 1 ? 1 : hops === 2 ? 2 : DEFAULT_CAUSAL_MAX_HOPS;
}

/** Appends a node ID to the deterministic dropped list exactly once. */
function addDropped(droppedIds: string[], nodeId: string): void {
  if (!droppedIds.includes(nodeId)) {
    droppedIds.push(nodeId);
  }
}

function dedupeIds(ids: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

function toFloat32Array(vector: Float32Array | readonly number[]): Float32Array {
  return vector instanceof Float32Array ? vector : Float32Array.from(vector);
}

/** Little-endian `Float32Array` view over a SQLite BLOB (copied so alignment is guaranteed). */
function decodeFloat32Blob(blob: Uint8Array): Float32Array {
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer);
}

/** Cosine similarity in `[-1, 1]`; zero for degenerate/empty vectors. */
function cosineSimilarity(left: Float32Array, right: Float32Array): number {
  if (left.length !== right.length || left.length === 0) {
    return 0;
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) {
    return 0;
  }
  const cosine = dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
  return Number.isFinite(cosine) ? cosine : 0;
}

/* -------------------------------------------------------------------------------------------- */
/* Directional 1-hop cross-vault resolution & provenance (`D021`, `WOS-137`)                     */
/* -------------------------------------------------------------------------------------------- */

export interface CrossVaultProvenanceLookup {
  readonly activeWorkspaceId: string;
  readonly activeWorkspaceName: string;
  readonly activeWorkspacePath: string;
  readonly nameById: ReadonlyMap<string, string>;
  readonly pathById: ReadonlyMap<string, string>;
}

export interface ResolveDirectionalSnapshotOptions {
  readonly snapshot: VaultSnapshot;
  readonly vaultSource?: ContextVaultSource;
  readonly includeInherited?: boolean;
  readonly gitRef?: string;
  readonly mode?: VaultReadMode;
  readonly overlayDirtyPrimaryWorktree?: boolean;
}

export interface DirectionalSnapshotResolution {
  readonly snapshot: VaultSnapshot;
  readonly changed: boolean;
  readonly provenanceLookup: CrossVaultProvenanceLookup;
}

function resolveVaultEntryPath(workspaceRoot: string, entry: string): string | null {
  const trimmed = entry.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed === "~") {
    return path.resolve(os.homedir());
  }
  if (trimmed.startsWith("~/")) {
    return path.resolve(path.join(os.homedir(), trimmed.slice(2)));
  }
  if (trimmed.startsWith("~")) {
    return null;
  }
  return path.resolve(workspaceRoot, trimmed);
}

function canonicalVaultIdentity(vaultRoot: string): string {
  const absolute = path.resolve(vaultRoot);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

function isVaultDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isLocalVaultNode(node: WikiNode): boolean {
  return !node.provenance.inherited && resolveNodeOriginKind(node.provenance) === "local";
}

/**
 * Resolves `CrossVaultProvenance` (`owningWorkspaceId`, `owningWorkspaceName`,
 * `owningWorkspacePath`, `isLocal`) for one canonical or cross-vault `WikiNode` (`D021` §3).
 */
export function resolveCrossVaultProvenance(
  node: WikiNode,
  lookup: CrossVaultProvenanceLookup,
): CrossVaultProvenance {
  const isLocal = isLocalVaultNode(node);
  const owningWorkspaceId = node.provenance.originWorkspaceId ?? node.provenance.workspaceId;
  const owningWorkspaceName =
    node.provenance.originWorkspaceName ??
    lookup.nameById.get(owningWorkspaceId) ??
    (isLocal ? lookup.activeWorkspaceName : undefined);
  const owningWorkspacePath =
    lookup.pathById.get(owningWorkspaceId) ??
    (isLocal ? lookup.activeWorkspacePath : undefined);
  return {
    owningWorkspaceId,
    ...(owningWorkspaceName !== undefined ? { owningWorkspaceName } : {}),
    ...(owningWorkspacePath !== undefined ? { owningWorkspacePath } : {}),
    isLocal,
  };
}

function readOneHopConnectedVault(
  targetRoot: string,
  activeWorkspaceId: string,
  activeCanonicalRoot: string,
  options: ResolveDirectionalSnapshotOptions,
): VaultSnapshot | null {
  const readMode: VaultReadMode =
    options.mode ?? (options.snapshot.sourceRef === "worktree" ? "worktree" : "git-ref");
  const readOptions: GitTreeReadOptions = {
    workspaceRoot: targetRoot,
    mode: readMode,
    includeInherited: false,
    includePeers: false,
    ...(options.gitRef !== undefined ? { gitRef: options.gitRef } : {}),
    ...(options.overlayDirtyPrimaryWorktree !== undefined
      ? { overlayDirtyPrimaryWorktree: options.overlayDirtyPrimaryWorktree }
      : {}),
  };

  if (options.vaultSource !== undefined) {
    const candidate = options.vaultSource.readSnapshot(readOptions);
    const candidateCanonical = canonicalVaultIdentity(candidate.workspaceRoot);
    if (
      candidateCanonical !== activeCanonicalRoot &&
      candidate.manifest.workspace.id !== activeWorkspaceId
    ) {
      return candidate;
    }
    // Single-snapshot test/runtime closures return the active workspace regardless of `workspaceRoot`;
    // fall back to the real vault reader only when the target directory has an initialized vault.
    if (!fs.existsSync(path.join(targetRoot, ".wikiwiz", "config.yaml"))) {
      return null;
    }
  }

  return createVaultReadProvider().readSnapshot(readOptions);
}

/**
 * Enforces `D021` 1-hop directional read-only compilation & search boundaries:
 * - When `manifest.connections` is defined, reads ONLY explicit 1-hop `activeReadsPeer: true` vaults,
 *   never traverses `peerReadsActive`-only edges (`activeReadsPeer: false`), and never traverses
 *   2-hop peers-of-peers (`peers_transitive_traversal: false`).
 * - When `manifest.connections` is absent, preserves legacy `inheritsFrom` / `peers` behavior.
 * - Builds a complete `CrossVaultProvenanceLookup` mapping workspace IDs to names and paths.
 */
export function resolveDirectionalVaultSnapshot(
  options: ResolveDirectionalSnapshotOptions,
): DirectionalSnapshotResolution {
  const { snapshot } = options;
  const activeWorkspaceId = snapshot.manifest.workspace.id;
  const activeWorkspaceName = snapshot.manifest.workspace.name;
  const activeWorkspacePath = snapshot.workspaceRoot;
  const activeCanonicalRoot = canonicalVaultIdentity(activeWorkspacePath);
  const includeInherited = options.includeInherited !== false;

  const nameById = new Map<string, string>([[activeWorkspaceId, activeWorkspaceName]]);
  const pathById = new Map<string, string>([[activeWorkspaceId, activeWorkspacePath]]);

  for (const summary of snapshot.peerSnapshots ?? []) {
    if (summary.workspaceName !== undefined && summary.workspaceName.trim().length > 0) {
      nameById.set(summary.workspaceId, summary.workspaceName);
    }
    if (summary.workspaceRoot.trim().length > 0) {
      pathById.set(summary.workspaceId, summary.workspaceRoot);
    }
  }

  const inheritsFrom = snapshot.manifest.workspace.inheritsFrom;
  if (typeof inheritsFrom === "string" && inheritsFrom.trim().length > 0) {
    const parentRoot = resolveVaultEntryPath(activeWorkspacePath, inheritsFrom);
    if (parentRoot !== null) {
      for (const node of snapshot.nodes) {
        if (resolveNodeOriginKind(node.provenance) === "inherited-parent") {
          const parentId = node.provenance.originWorkspaceId ?? node.provenance.workspaceId;
          pathById.set(parentId, parentRoot);
          if (node.provenance.originWorkspaceName !== undefined) {
            nameById.set(parentId, node.provenance.originWorkspaceName);
          }
        }
      }
    }
  }

  for (const edge of snapshot.manifest.connections ?? []) {
    if (edge.targetWorkspaceName !== undefined && edge.targetWorkspaceName.trim().length > 0) {
      nameById.set(edge.targetWorkspaceId, edge.targetWorkspaceName);
    }
    if (edge.targetWorkspacePath !== undefined) {
      const resolvedPath = resolveVaultEntryPath(activeWorkspacePath, edge.targetWorkspacePath);
      if (resolvedPath !== null) {
        pathById.set(edge.targetWorkspaceId, resolvedPath);
      }
    }
  }

  for (const node of snapshot.nodes) {
    const ownerId = node.provenance.originWorkspaceId ?? node.provenance.workspaceId;
    if (node.provenance.originWorkspaceName !== undefined && !nameById.has(ownerId)) {
      nameById.set(ownerId, node.provenance.originWorkspaceName);
    }
  }

  const provenanceLookup: CrossVaultProvenanceLookup = {
    activeWorkspaceId,
    activeWorkspaceName,
    activeWorkspacePath,
    nameById,
    pathById,
  };

  if (!includeInherited) {
    const localOnly = snapshot.nodes.filter(isLocalVaultNode);
    const changed = localOnly.length !== snapshot.nodes.length;
    return {
      snapshot: changed
        ? {
            ...snapshot,
            nodes: localOnly,
            peerSnapshots: undefined,
          }
        : snapshot,
      changed,
      provenanceLookup,
    };
  }

  const connections = snapshot.manifest.connections;
  if (connections === undefined) {
    return {
      snapshot,
      changed: false,
      provenanceLookup,
    };
  }

  const readableEdges = connections.filter((edge) => edge.activeReadsPeer === true);
  const forbiddenEdges = connections.filter((edge) => edge.activeReadsPeer !== true);
  const readableIds = new Set(readableEdges.map((edge) => edge.targetWorkspaceId));
  const forbiddenIds = new Set(forbiddenEdges.map((edge) => edge.targetWorkspaceId));

  const keptNodes: WikiNode[] = [];
  let changed = false;
  for (const node of snapshot.nodes) {
    if (isLocalVaultNode(node)) {
      keptNodes.push(node);
      continue;
    }
    const originKind = resolveNodeOriginKind(node.provenance);
    const ownerId = node.provenance.originWorkspaceId ?? node.provenance.workspaceId;
    if (originKind === "inherited-parent") {
      if (forbiddenIds.has(ownerId)) {
        changed = true;
        continue;
      }
      keptNodes.push(node);
      continue;
    }
    // `peer-workspace`: only keep if explicitly allowed by an `activeReadsPeer: true` edge.
    if (readableIds.has(ownerId) && !forbiddenIds.has(ownerId)) {
      keptNodes.push(node);
    } else {
      changed = true;
    }
  }

  const claimedNodeIds = new Set(keptNodes.map((node) => node.id));
  const loadedPeerIds = new Set(
    keptNodes
      .filter((node) => resolveNodeOriginKind(node.provenance) === "peer-workspace")
      .map((node) => node.provenance.originWorkspaceId ?? node.provenance.workspaceId),
  );
  const seenRoots = new Set<string>([activeCanonicalRoot]);
  const addedSummaries: PeerVaultSummary[] = [];
  const mergedDiagnostics = [...snapshot.diagnostics];

  for (const edge of readableEdges) {
    if (edge.targetWorkspacePath === undefined) {
      continue;
    }
    const targetRoot = resolveVaultEntryPath(activeWorkspacePath, edge.targetWorkspacePath);
    if (targetRoot === null) {
      continue;
    }
    const canonicalTarget = canonicalVaultIdentity(targetRoot);
    if (seenRoots.has(canonicalTarget)) {
      continue;
    }
    if (!isVaultDirectory(targetRoot)) {
      continue;
    }
    seenRoots.add(canonicalTarget);

    if (
      loadedPeerIds.has(edge.targetWorkspaceId) ||
      (snapshot.peerSnapshots ?? []).some(
        (summary) =>
          summary.workspaceId === edge.targetWorkspaceId ||
          canonicalVaultIdentity(summary.workspaceRoot) === canonicalTarget,
      )
    ) {
      pathById.set(edge.targetWorkspaceId, targetRoot);
      continue;
    }

    const peerSnap = readOneHopConnectedVault(
      targetRoot,
      activeWorkspaceId,
      activeCanonicalRoot,
      options,
    );
    if (peerSnap === null) {
      continue;
    }

    const resolvedPeerId = peerSnap.manifest.workspace.id || edge.targetWorkspaceId;
    const resolvedPeerName =
      edge.targetWorkspaceName ?? peerSnap.manifest.workspace.name ?? resolvedPeerId;
    nameById.set(resolvedPeerId, resolvedPeerName);
    nameById.set(edge.targetWorkspaceId, resolvedPeerName);
    pathById.set(resolvedPeerId, targetRoot);
    pathById.set(edge.targetWorkspaceId, targetRoot);

    // Strictly 1-hop: ignore any inherited or peer nodes inside the target vault.
    const peerLocalNodes = peerSnap.nodes.filter(isLocalVaultNode);
    let addedForPeer = 0;
    for (const peerNode of peerLocalNodes) {
      if (claimedNodeIds.has(peerNode.id)) {
        mergedDiagnostics.push({
          code: "SHADOWED_INHERITED_NODE",
          severity: "warning",
          nodeId: peerNode.id,
          relativePath: peerNode.provenance.relativePath,
          message: `peer node "${peerNode.id}" from "${resolvedPeerName}" is shadowed by a higher-precedence layer`,
        });
        continue;
      }
      claimedNodeIds.add(peerNode.id);
      addedForPeer += 1;
      keptNodes.push({
        ...peerNode,
        provenance: {
          ...peerNode.provenance,
          workspaceId: resolvedPeerId,
          inherited: true,
          originKind: "peer-workspace",
          originWorkspaceId: resolvedPeerId,
          originWorkspaceName: resolvedPeerName,
        },
      });
    }

    if (addedForPeer > 0) {
      changed = true;
    }
    loadedPeerIds.add(resolvedPeerId);
    addedSummaries.push({
      workspaceId: resolvedPeerId,
      workspaceName: resolvedPeerName,
      workspaceRoot: targetRoot,
      sourceRef: peerSnap.sourceRef,
      commitSha: peerSnap.commitSha,
      nodeCount: peerLocalNodes.length,
    });
  }

  const existingSummaries = (snapshot.peerSnapshots ?? []).filter(
    (summary) => readableIds.has(summary.workspaceId) && !forbiddenIds.has(summary.workspaceId),
  );
  const summaryById = new Map<string, PeerVaultSummary>();
  for (const summary of existingSummaries) {
    summaryById.set(summary.workspaceId, summary);
  }
  for (const summary of addedSummaries) {
    summaryById.set(summary.workspaceId, summary);
  }
  const nextPeerSnapshots = [...summaryById.values()].sort(
    (left, right) =>
      compareCodeUnits(left.workspaceId, right.workspaceId) ||
      compareCodeUnits(left.workspaceRoot, right.workspaceRoot),
  );

  if (!changed && addedSummaries.length === 0) {
    return {
      snapshot,
      changed: false,
      provenanceLookup,
    };
  }

  keptNodes.sort((left, right) => compareCodeUnits(left.id, right.id));
  return {
    snapshot: {
      ...snapshot,
      nodes: keptNodes,
      diagnostics: mergedDiagnostics,
      ...(nextPeerSnapshots.length > 0 ? { peerSnapshots: nextPeerSnapshots } : {}),
    },
    changed: true,
    provenanceLookup,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Packing state                                                                                 */
/* -------------------------------------------------------------------------------------------- */

interface PackedEntryState {
  readonly node: WikiNode;
  readonly entry: CompiledNodeEntry;
  readonly preferredResolution: ResolutionTier;
  readonly downgraded: boolean;
}

interface PackingState {
  remainingTokens: number;
  readonly packed: PackedEntryState[];
  readonly packedIds: Set<string>;
  readonly attemptedIds: Set<string>;
  readonly droppedIds: string[];
  readonly workspaceMap: CompiledNodeEntry[];
}

interface CompileContext {
  readonly indexStore: IndexStore;
  readonly snapshot: VaultSnapshot;
  readonly provenanceLookup: CrossVaultProvenanceLookup;
  readonly options: ContextCompilerOptions;
  readonly request: ContextCompileRequest;
  readonly audiencePosture: AudiencePosture;
  readonly tokenBudget: number;
  readonly maxCausalHops: 1 | 2;
  readonly includeExploratory: boolean;
  readonly callerScopes: readonly ParsedScopeSelector[];
  readonly queryText: string | undefined;
  readonly eligibility: EligibilityResult;
  readonly eligibleById: ReadonlyMap<string, WikiNode>;
}

interface CausalCandidate {
  readonly node: WikiNode;
  readonly causalVia: NonNullable<CompiledNodeMatchReason["causalVia"]>;
}

type ResolutionSource = Pick<NodeDigestRecord, "l0Signature" | "l1Digest">;

/** Prefers the warm content-addressed digest row; falls back to deterministic generation. */
function resolveDigest(indexStore: IndexStore, node: WikiNode): ResolutionSource {
  const cached = indexStore.getDigest(node.id, node.provenance.contentSha256);
  if (cached !== null) {
    return { l0Signature: cached.l0Signature, l1Digest: cached.l1Digest };
  }
  const generated = generateNodeDigest(node);
  return { l0Signature: generated.l0Signature, l1Digest: generated.l1Digest };
}

function renderNodeAtResolution(
  node: WikiNode,
  digest: ResolutionSource,
  resolution: ResolutionTier,
): { readonly content: string; readonly tokens: number } {
  const content =
    resolution === "L2"
      ? node.rawMarkdown
      : resolution === "L1"
        ? digest.l1Digest
        : digest.l0Signature;
  return { content, tokens: estimateTokens(content) };
}

function buildCompiledNodeEntry(
  node: WikiNode,
  renderedContent: string,
  tokens: number,
  resolution: ResolutionTier,
  match: CompiledNodeMatchReason,
  provenanceLookup: CrossVaultProvenanceLookup,
): CompiledNodeEntry {
  const crossVault = resolveCrossVaultProvenance(node, provenanceLookup);
  return {
    nodeId: node.id,
    title: node.title,
    type: node.type,
    status: node.status,
    ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
    inherited: node.provenance.inherited,
    workspaceId: node.provenance.workspaceId,
    // `D012` provenance survives compilation so hosts/UI can render calm inheritance pills
    // and never mistake an upstream parent/peer node for a locally-owned one (`WOS-80`).
    originKind: resolveNodeOriginKind(node.provenance),
    originWorkspaceId: node.provenance.originWorkspaceId ?? node.provenance.workspaceId,
    ...(node.provenance.originWorkspaceName !== undefined
      ? { originWorkspaceName: node.provenance.originWorkspaceName }
      : {}),
    ...crossVault,
    relativePath: node.provenance.relativePath,
    contentSha256: node.provenance.contentSha256,
    resolution,
    tokens,
    epistemicWarning: node.status === "exploratory" || node.status === "hypothesis",
    needsReview: node.needsReview === true,
    match,
    renderedContent,
  };
}

/**
 * Attempts to pack `node` at the first resolution tier that fits the remaining budget.
 * A node is attempted at most once per compile; failures are recorded deterministically.
 */
function packNode(
  state: PackingState,
  context: CompileContext,
  node: WikiNode,
  match: CompiledNodeMatchReason,
  preferred: readonly ResolutionTier[],
): boolean {
  if (state.attemptedIds.has(node.id)) {
    return false;
  }
  state.attemptedIds.add(node.id);

  const digest = resolveDigest(context.indexStore, node);
  for (const resolution of preferred) {
    const rendered = renderNodeAtResolution(node, digest, resolution);
    if (rendered.tokens > state.remainingTokens) {
      continue;
    }
    state.remainingTokens -= rendered.tokens;
    state.packed.push({
      node,
      entry: buildCompiledNodeEntry(
        node,
        rendered.content,
        rendered.tokens,
        resolution,
        match,
        context.provenanceLookup,
      ),
      preferredResolution: preferred[0],
      downgraded: resolution !== preferred[0],
    });
    state.packedIds.add(node.id);
    return true;
  }
  addDropped(state.droppedIds, node.id);
  return false;
}

/* -------------------------------------------------------------------------------------------- */
/* Stage 2 — Exact & glob scope join (Priority Band 1)                                           */
/* -------------------------------------------------------------------------------------------- */

function runStage2(
  state: PackingState,
  context: CompileContext,
  seeds: string[],
): number {
  const matched = context.eligibility.eligible
    .map((node) => ({
      node,
      matchedScopes: matchNodeScopes(context.callerScopes, node.scopes),
    }))
    .filter((candidate) => candidate.matchedScopes.length > 0)
    .sort((left, right) => compareNodesByRank(left.node, right.node));

  let governingHitCount = 0;
  for (const candidate of matched) {
    const governing = isHumanRatifiedStatus(candidate.node.status);
    if (governing) {
      governingHitCount += 1;
    }
    const match: CompiledNodeMatchReason = {
      stage: "stage2-exact-scope",
      priorityBand: 1,
      matchedScopes: candidate.matchedScopes,
    };
    const packed = packNode(
      state,
      context,
      candidate.node,
      match,
      governing && STAGE2_FULL_RESOLUTION_TYPES.has(candidate.node.type)
        ? FULL_RESOLUTIONS
        : DIGEST_RESOLUTIONS,
    );
    if (packed && governing) {
      seeds.push(candidate.node.id);
    }
  }
  return governingHitCount;
}

/* -------------------------------------------------------------------------------------------- */
/* Stage 3 — Causal graph neighborhood expansion (Priority Band 2)                               */
/* -------------------------------------------------------------------------------------------- */

function collectCausalCandidates(
  state: PackingState,
  context: CompileContext,
  frontier: readonly string[],
  hopDistance: number,
): readonly CausalCandidate[] {
  const collected = new Map<string, CausalCandidate>();

  const consider = (targetId: string, fromNodeId: string, verb: LinkVerb): void => {
    if (targetId === fromNodeId || isExternalWorkRefUri(targetId)) {
      return;
    }
    if (state.attemptedIds.has(targetId) || collected.has(targetId)) {
      return;
    }
    const node = context.eligibleById.get(targetId);
    if (node === undefined || !isHumanRatifiedStatus(node.status)) {
      return;
    }
    collected.set(targetId, {
      node,
      causalVia: { fromNodeId, verb, hopDistance },
    });
  };

  for (const fromNodeId of frontier) {
    for (const verb of OUTBOUND_CAUSAL_VERBS) {
      for (const edge of context.indexStore.getOutboundEdges(fromNodeId, [verb])) {
        consider(edge.targetId, fromNodeId, verb);
      }
    }
    for (const verb of INBOUND_CAUSAL_VERBS) {
      for (const edge of context.indexStore.getInboundEdges(fromNodeId, [verb])) {
        consider(edge.sourceId, fromNodeId, verb);
      }
    }
  }

  return [...collected.values()].sort((left, right) =>
    compareNodesByRank(left.node, right.node),
  );
}

function runStage3(state: PackingState, context: CompileContext, seeds: readonly string[]): void {
  let frontier = [...seeds];
  for (let hop = 1; hop <= context.maxCausalHops && frontier.length > 0; hop += 1) {
    const candidates = collectCausalCandidates(state, context, frontier, hop);
    const nextFrontier: string[] = [];
    for (const candidate of candidates) {
      const match: CompiledNodeMatchReason = {
        stage: "stage3-causal-neighborhood",
        priorityBand: 2,
        matchedScopes: [],
        causalVia: candidate.causalVia,
      };
      if (packNode(state, context, candidate.node, match, DIGEST_RESOLUTIONS)) {
        nextFrontier.push(candidate.node.id);
      }
    }
    frontier = nextFrontier;
  }

  // Active cut-line `non-goal`s bound to the caller's scopes are always relevant lineage,
  // even when no typed edge connects them to a Stage 2 seed.
  if (context.callerScopes.length > 0) {
    const scopedNonGoals = context.eligibility.eligible
      .filter(
        (node) =>
          node.type === "non-goal" &&
          isHumanRatifiedStatus(node.status) &&
          !state.attemptedIds.has(node.id) &&
          matchNodeScopes(context.callerScopes, node.scopes).length > 0,
      )
      .sort(compareNodesByRank);
    for (const node of scopedNonGoals) {
      packNode(
        state,
        context,
        node,
        {
          stage: "stage3-causal-neighborhood",
          priorityBand: 2,
          matchedScopes: [],
        },
        DIGEST_RESOLUTIONS,
      );
    }
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Stage 4 — Hybrid semantic margin fill & L0 workspace map (Priority Band 3)                    */
/* -------------------------------------------------------------------------------------------- */

/** Loads the newest deterministic embedding row per node when dimensions match the query. */
function loadEmbeddings(
  context: CompileContext,
  nodeIds: readonly string[],
  dimensions: number,
): ReadonlyMap<string, Float32Array> {
  const statement = context.indexStore.database.prepare(
    "SELECT dimensions, vector_f32 FROM node_embeddings WHERE node_id = ? AND content_sha256 = ? ORDER BY model_id ASC LIMIT 1",
  );
  const embeddings = new Map<string, Float32Array>();
  for (const nodeId of nodeIds) {
    const node = context.eligibleById.get(nodeId);
    if (node === undefined) {
      continue;
    }
    const row = statement.get(nodeId, node.provenance.contentSha256) as
      | Record<string, unknown>
      | undefined;
    if (row === undefined || Number(row.dimensions) !== dimensions) {
      continue;
    }
    const blob = row.vector_f32;
    if (!(blob instanceof Uint8Array)) {
      continue;
    }
    const vector = decodeFloat32Blob(blob);
    if (vector.length === dimensions) {
      embeddings.set(nodeId, vector);
    }
  }
  return embeddings;
}

interface SemanticHit {
  readonly nodeId: string;
  readonly relevanceScore: number;
}

function rankSemanticHits(
  context: CompileContext,
  hits: readonly { readonly nodeId: string; readonly lexicalScore: number }[],
): readonly SemanticHit[] {
  const candidateHits = hits.filter((hit) => context.eligibleById.has(hit.nodeId));
  if (candidateHits.length === 0) {
    return [];
  }
  const maxLexical = candidateHits.reduce(
    (maximum, hit) => Math.max(maximum, hit.lexicalScore),
    0,
  );

  let queryVector: Float32Array | null = null;
  if (context.options.embedQuery !== undefined && context.queryText !== undefined) {
    const embedded = context.options.embedQuery(context.queryText);
    if (embedded !== null) {
      const vector = toFloat32Array(embedded);
      if (vector.length > 0) {
        queryVector = vector;
      }
    }
  }
  const embeddings =
    queryVector === null
      ? null
      : loadEmbeddings(
          context,
          candidateHits.map((hit) => hit.nodeId),
          queryVector.length,
        );
  const fuseCosine = embeddings !== null && embeddings.size > 0;

  return candidateHits
    .map((hit): SemanticHit => {
      const lexicalScore = maxLexical > 0 ? hit.lexicalScore / maxLexical : 0;
      let relevanceScore = lexicalScore;
      if (fuseCosine && queryVector !== null) {
        const vector = embeddings.get(hit.nodeId);
        if (vector !== undefined) {
          relevanceScore =
            0.5 * lexicalScore + 0.5 * Math.max(0, cosineSimilarity(queryVector, vector));
        }
      }
      return { nodeId: hit.nodeId, relevanceScore };
    })
    .sort(
      (left, right) =>
        right.relevanceScore - left.relevanceScore ||
        compareCodeUnits(left.nodeId, right.nodeId),
    );
}

function runStage4(state: PackingState, context: CompileContext): void {
  if (context.queryText === undefined) {
    return;
  }
  const allowedStatuses: EpistemicStatus[] = context.includeExploratory
    ? ["active-truth", "ratified-decision", "hypothesis", "exploratory"]
    : ["active-truth", "ratified-decision"];
  const hits = context.indexStore.searchFts({
    queryText: context.queryText,
    limit: FTS_CANDIDATE_LIMIT,
    excludeNodeIds: [...state.packedIds],
    allowedStatuses,
  });
  for (const hit of rankSemanticHits(context, hits)) {
    const node = context.eligibleById.get(hit.nodeId);
    if (node === undefined || state.attemptedIds.has(node.id)) {
      continue;
    }
    packNode(
      state,
      context,
      node,
      {
        stage: "stage4-semantic-margin",
        priorityBand: 3,
        matchedScopes: [],
        relevanceScore: hit.relevanceScore,
      },
      DIGEST_RESOLUTIONS,
    );
  }
}

/** Causal neighbors of already-packed entries, used to order the `L0` navigation map. */
function computeAdjacentIds(state: PackingState, context: CompileContext): ReadonlySet<string> {
  const adjacent = new Set<string>();
  for (const nodeId of state.packedIds) {
    for (const verb of OUTBOUND_CAUSAL_VERBS) {
      for (const edge of context.indexStore.getOutboundEdges(nodeId, [verb])) {
        adjacent.add(edge.targetId);
      }
    }
    for (const verb of INBOUND_CAUSAL_VERBS) {
      for (const edge of context.indexStore.getInboundEdges(nodeId, [verb])) {
        adjacent.add(edge.sourceId);
      }
    }
  }
  return adjacent;
}

function runWorkspaceMap(state: PackingState, context: CompileContext): void {
  const adjacent = computeAdjacentIds(state, context);
  // The navigation map is a ratified-graph map (`D003` §3): unratified `exploratory` /
  // `hypothesis` notes may only ever appear through the isolated
  // `unratified-exploratory-notes` section, never as bare navigation rows.
  const candidates = context.eligibility.eligible
    .filter(
      (node) =>
        isHumanRatifiedStatus(node.status) &&
        !state.attemptedIds.has(node.id) &&
        !state.packedIds.has(node.id),
    )
    .map((node) => ({ node, adjacencyRank: adjacent.has(node.id) ? 0 : 1 }))
    .sort(
      (left, right) =>
        left.adjacencyRank - right.adjacencyRank ||
        compareNodesByRank(left.node, right.node),
    );

  for (const candidate of candidates) {
    const digest = resolveDigest(context.indexStore, candidate.node);
    const rendered = renderNodeAtResolution(candidate.node, digest, "L0");
    if (rendered.tokens > state.remainingTokens) {
      addDropped(state.droppedIds, candidate.node.id);
      continue;
    }
    state.remainingTokens -= rendered.tokens;
    state.workspaceMap.push(
      buildCompiledNodeEntry(
        candidate.node,
        rendered.content,
        rendered.tokens,
        MAP_RESOLUTIONS[0],
        {
          stage: "stage4-semantic-margin",
          priorityBand: 3,
          matchedScopes: [],
        },
        context.provenanceLookup,
      ),
    );
    state.attemptedIds.add(candidate.node.id);
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Tombstones, sections, budget accounting, rendering                                            */
/* -------------------------------------------------------------------------------------------- */

function computeTombstones(
  context: CompileContext,
  packedNodeIds: ReadonlySet<string>,
): readonly SupersessionTombstone[] {
  const pairs = [...context.eligibility.supersessionCandidates].sort(
    (left, right) =>
      compareCodeUnits(left.supersededNodeId, right.supersededNodeId) ||
      compareCodeUnits(left.supersedingNodeId, right.supersedingNodeId),
  );
  const tombstones: SupersessionTombstone[] = [];
  for (const pair of pairs) {
    if (!packedNodeIds.has(pair.supersedingNodeId)) {
      continue;
    }
    const line = formatSupersessionTombstone(
      pair.supersededNodeId,
      pair.supersedingNodeId,
    );
    tombstones.push({
      supersededNodeId: pair.supersededNodeId,
      supersedingNodeId: pair.supersedingNodeId,
      line,
      tokens: estimateTokens(line),
    });
  }
  return tombstones;
}

interface SectionGroups {
  readonly ratified: readonly CompiledNodeEntry[];
  readonly causal: readonly CompiledNodeEntry[];
  readonly unratified: readonly CompiledNodeEntry[];
}

function groupEntries(state: PackingState): SectionGroups {
  const ratified: CompiledNodeEntry[] = [];
  const causal: CompiledNodeEntry[] = [];
  const unratified: CompiledNodeEntry[] = [];
  for (const packedState of state.packed) {
    const entry = packedState.entry;
    if (entry.epistemicWarning) {
      unratified.push(entry);
    } else if (entry.match.priorityBand === 2) {
      causal.push(entry);
    } else {
      ratified.push(entry);
    }
  }
  return { ratified, causal, unratified };
}

function sumEntryTokens(entries: readonly CompiledNodeEntry[]): number {
  return entries.reduce((total, entry) => total + entry.tokens, 0);
}

function renderPack(
  state: PackingState,
  tombstones: readonly SupersessionTombstone[],
): string {
  const groups = groupEntries(state);
  const sections: RenderedSectionInput[] = [
    {
      id: "supersession-tombstones",
      contents: tombstones.map((tombstone) => tombstone.line),
    },
    {
      id: "ratified-guardrails-and-truth",
      contents: groups.ratified.map((entry) => entry.renderedContent),
    },
    {
      id: "causal-lineage-context",
      contents: groups.causal.map((entry) => entry.renderedContent),
    },
    {
      id: "unratified-exploratory-notes",
      contents: groups.unratified.map((entry) => entry.renderedContent),
    },
    {
      id: "workspace-l0-map",
      contents: state.workspaceMap.map((entry) => entry.renderedContent),
    },
  ];
  return renderContextPackMarkdown(sections);
}

function summarizeBudget(
  tokenBudget: number,
  state: PackingState,
  tombstones: readonly SupersessionTombstone[],
): ContextPackBudgetSummary {
  let band1Tokens = 0;
  let band2Tokens = 0;
  let band3Tokens = 0;
  let downgradedCount = 0;
  for (const packedState of state.packed) {
    const band: PriorityBand = packedState.entry.match.priorityBand;
    if (band === 1) {
      band1Tokens += packedState.entry.tokens;
    } else if (band === 2) {
      band2Tokens += packedState.entry.tokens;
    } else {
      band3Tokens += packedState.entry.tokens;
    }
    if (packedState.downgraded) {
      downgradedCount += 1;
    }
  }
  band3Tokens += sumEntryTokens(state.workspaceMap);
  const tombstoneTokens = tombstones.reduce(
    (total, tombstone) => total + tombstone.tokens,
    0,
  );
  const tokensUsed = tombstoneTokens + band1Tokens + band2Tokens + band3Tokens;
  return {
    tokenEstimatorId: TOKEN_ESTIMATOR_ID,
    tokenBudget,
    tokensUsed,
    tokensRemaining: Math.max(0, tokenBudget - tokensUsed),
    tombstoneTokens,
    band1Tokens,
    band2Tokens,
    band3Tokens,
    downgradedCount,
    droppedForBudgetIds: [...state.droppedIds],
  };
}

function buildSections(
  state: PackingState,
  tombstones: readonly SupersessionTombstone[],
): readonly ContextPackSection[] {
  const groups = groupEntries(state);
  const sections: ContextPackSection[] = [];
  const tombstoneTokens = tombstones.reduce(
    (total, tombstone) => total + tombstone.tokens,
    0,
  );
  if (tombstones.length > 0) {
    sections.push({
      id: "supersession-tombstones",
      heading: CONTEXT_PACK_SECTION_HEADINGS["supersession-tombstones"],
      epistemicAuthority: "tombstone",
      nodeIds: [],
      tokens: tombstoneTokens,
    });
  }
  if (groups.ratified.length > 0) {
    sections.push({
      id: "ratified-guardrails-and-truth",
      heading: CONTEXT_PACK_SECTION_HEADINGS["ratified-guardrails-and-truth"],
      epistemicAuthority: "human-ratified",
      nodeIds: groups.ratified.map((entry) => entry.nodeId),
      tokens: sumEntryTokens(groups.ratified),
    });
  }
  if (groups.causal.length > 0) {
    sections.push({
      id: "causal-lineage-context",
      heading: CONTEXT_PACK_SECTION_HEADINGS["causal-lineage-context"],
      epistemicAuthority: "human-ratified",
      nodeIds: groups.causal.map((entry) => entry.nodeId),
      tokens: sumEntryTokens(groups.causal),
    });
  }
  if (groups.unratified.length > 0) {
    sections.push({
      id: "unratified-exploratory-notes",
      heading: CONTEXT_PACK_SECTION_HEADINGS["unratified-exploratory-notes"],
      epistemicAuthority: "unratified-exploratory",
      nodeIds: groups.unratified.map((entry) => entry.nodeId),
      tokens: sumEntryTokens(groups.unratified),
    });
  }
  if (state.workspaceMap.length > 0) {
    sections.push({
      id: "workspace-l0-map",
      heading: CONTEXT_PACK_SECTION_HEADINGS["workspace-l0-map"],
      epistemicAuthority: "navigation-map",
      nodeIds: state.workspaceMap.map((entry) => entry.nodeId),
      tokens: sumEntryTokens(state.workspaceMap),
    });
  }
  return sections;
}

/* -------------------------------------------------------------------------------------------- */
/* Pack finalization (strict budget enforcement + telemetry)                                     */
/* -------------------------------------------------------------------------------------------- */

/** The next lower resolution tier, or `null` when the entry is already at `L0`. */
function downgradeResolution(resolution: ResolutionTier): ResolutionTier | null {
  return resolution === "L2" ? "L1" : resolution === "L1" ? "L0" : null;
}

/**
 * Finds the lowest-cost resolution tier below `current` that actually shrinks the rendered
 * content. A short node's `L1` digest can be larger than its `L2` source, so the trimmer skips
 * non-reducing intermediate tiers instead of giving up and dropping the node.
 */
function findReducedResolution(
  context: CompileContext,
  current: PackedEntryState,
): { readonly resolution: ResolutionTier; readonly content: string; readonly tokens: number } | null {
  const digest = resolveDigest(context.indexStore, current.node);
  let tier = downgradeResolution(current.entry.resolution);
  while (tier !== null) {
    const rendered = renderNodeAtResolution(current.node, digest, tier);
    if (rendered.tokens < current.entry.tokens) {
      return { resolution: tier, content: rendered.content, tokens: rendered.tokens };
    }
    tier = downgradeResolution(tier);
  }
  return null;
}

function finalizePack(
  state: PackingState,
  context: CompileContext,
  governingHitCount: number,
  startedAt: number,
): ContextPack {
  let tombstones = computeTombstones(context, state.packedIds);
  const refreshTombstones = (): void => {
    tombstones = computeTombstones(
      context,
      new Set(state.packed.map((packedState) => packedState.entry.nodeId)),
    );
  };

  // Strict budget enforcement: both the structured accounting and the rendered payload must
  // fit. Content degrades before it disappears: the lowest-priority entry is first squashed
  // `L2 -> L1 -> L0` (governing guardrails keep their meaning at digest resolution instead of
  // vanishing under a tight budget), and only a node already at `L0` is dropped. Tombstones
  // are recomputed on every mutation because dropping a superseding entry removes its
  // tombstone too.
  for (;;) {
    const renderedMarkdown = renderPack(state, tombstones);
    const budget = summarizeBudget(context.tokenBudget, state, tombstones);
    if (
      budget.tokensUsed <= context.tokenBudget &&
      estimateTokens(renderedMarkdown) <= context.tokenBudget
    ) {
      break;
    }
    if (state.workspaceMap.length > 0) {
      const victim = state.workspaceMap.pop();
      if (victim !== undefined) {
        addDropped(state.droppedIds, victim.nodeId);
      }
      continue;
    }
    if (state.packed.length > 0) {
      const lastIndex = state.packed.length - 1;
      const current = state.packed[lastIndex];
      const reduced = findReducedResolution(context, current);
      if (reduced !== null) {
        state.packed[lastIndex] = {
          node: current.node,
          entry: buildCompiledNodeEntry(
            current.node,
            reduced.content,
            reduced.tokens,
            reduced.resolution,
            current.entry.match,
            context.provenanceLookup,
          ),
          preferredResolution: current.preferredResolution,
          downgraded: reduced.resolution !== current.preferredResolution,
        };
        refreshTombstones();
        continue;
      }
      state.packed.pop();
      addDropped(state.droppedIds, current.entry.nodeId);
      refreshTombstones();
      continue;
    }
    if (tombstones.length > 0) {
      for (const tombstone of tombstones) {
        addDropped(state.droppedIds, tombstone.supersededNodeId);
      }
      tombstones = [];
      continue;
    }
    break;
  }

  const renderedMarkdown = renderPack(state, tombstones);
  const budget = summarizeBudget(context.tokenBudget, state, tombstones);
  const workspaceId = context.snapshot.manifest.workspace.id;
  const sourceRef = context.snapshot.sourceRef;
  const commitSha = context.snapshot.commitSha;

  const contextMiss =
    context.request.scopes.length > 0 && governingHitCount === 0;
  const contextMissReason: ContextMissReason | undefined =
    contextMiss && context.callerScopes.length === 0
      ? "unmatched-scope-selector"
      : contextMiss
        ? "zero-governing-nodes"
        : undefined;

  const durationMs = Math.max(0, Math.round(performance.now() - startedAt));

  const includedNodeIds = dedupeIds([
    ...state.packed.map((packedState) => packedState.entry.nodeId),
    ...state.workspaceMap.map((entry) => entry.nodeId),
  ]);

  let telemetryEventId: string | undefined;
  const telemetryStore: TelemetryStore | undefined = context.options.telemetryStore;
  if (telemetryStore !== undefined && (context.request.recordTelemetry ?? true)) {
    const event = telemetryStore.recordCompileEvent({
      workspaceId,
      callerId: context.request.callerId ?? null,
      workRef: context.request.workRef ?? null,
      audiencePosture: context.audiencePosture,
      sourceRef,
      commitSha,
      requestedScopes: context.request.scopes,
      queryText: context.queryText ?? null,
      // Locked v1 telemetry DDL declares `CHECK (token_budget > 0)`; a degenerate caller
      // budget of `0` still compiles correctly (empty pack) but the receipt records the
      // smallest schema-valid budget instead of tripping a constraint.
      tokenBudget: Math.max(1, context.tokenBudget),
      tokensUsed: budget.tokensUsed,
      includedNodeIds,
      tombstoneCount: tombstones.length,
      governingHitCount,
      durationMs,
    });
    telemetryEventId = event.eventId;
    if (contextMiss) {
      telemetryStore.recordContextMiss({
        workspaceId,
        reason: contextMissReason ?? "zero-governing-nodes",
        requestedScopes: context.request.scopes,
        compileEventId: event.eventId,
        ...(context.queryText !== undefined ? { queryText: context.queryText } : {}),
        ...(context.request.workRef !== undefined
          ? { workRef: context.request.workRef }
          : {}),
      });
    }
  }

  const diagnostics: ContextPackDiagnostics = {
    excludedArchivedIds: context.eligibility.excludedArchivedIds,
    excludedDeliveryIds: context.eligibility.excludedDeliveryIds,
    excludedSupersededIds: context.eligibility.excludedSupersededIds,
    governingHitCount,
    contextMiss,
    ...(contextMissReason !== undefined ? { contextMissReason } : {}),
    ...(telemetryEventId !== undefined ? { telemetryEventId } : {}),
    durationMs,
  };

  return {
    packVersion: "1.0",
    workspaceId,
    sourceRef,
    commitSha,
    audiencePosture: context.audiencePosture,
    requestedScopes: context.request.scopes,
    tombstones,
    entries: state.packed.map((packedState) => packedState.entry),
    workspaceMap: [...state.workspaceMap],
    sections: buildSections(state, tombstones),
    renderedMarkdown,
    budget,
    diagnostics,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Entrypoints                                                                                   */
/* -------------------------------------------------------------------------------------------- */

function compileRequest(
  source: ContextVaultSource,
  options: ContextCompilerOptions,
  request: ContextCompileRequest,
): ContextPack {
  const startedAt = performance.now();

  const audiencePosture: AudiencePosture = request.audiencePosture ?? "builder";
  const tokenBudget = normalizeTokenBudget(request.tokenBudget);
  const maxCausalHops = normalizeMaxCausalHops(request.maxCausalHops);
  const includeExploratory =
    request.includeExploratory ?? audiencePosture !== "external-claims";
  const callerScopes = parseScopeSelectors(request.scopes);
  const queryText =
    request.queryText !== undefined && request.queryText.trim().length > 0
      ? request.queryText
      : undefined;

  const rawSnapshot = source.readSnapshot({
    workspaceRoot: options.workspaceRoot,
    ...(options.includeInherited !== undefined
      ? { includeInherited: options.includeInherited }
      : {}),
    ...(request.gitRef !== undefined ? { gitRef: request.gitRef } : {}),
  });
  const directional = resolveDirectionalVaultSnapshot({
    snapshot: rawSnapshot,
    vaultSource: source,
    ...(options.includeInherited !== undefined
      ? { includeInherited: options.includeInherited }
      : {}),
    ...(request.gitRef !== undefined ? { gitRef: request.gitRef } : {}),
  });
  const snapshot = directional.snapshot;

  const eligibility = evaluateEligibility(snapshot.nodes, {
    audiencePosture,
    ...(request.allowedDeliveries !== undefined
      ? { allowedDeliveries: request.allowedDeliveries }
      : {}),
    includeExploratory,
  });
  const eligibleById = new Map<string, WikiNode>(
    eligibility.eligible.map((node) => [node.id, node]),
  );

  const needsEphemeralIndex = options.indexStore === undefined || directional.changed;
  const indexStore = needsEphemeralIndex ? openIndexStoreInMemory() : options.indexStore;
  try {
    if (needsEphemeralIndex) {
      indexStore.rebuildFromSnapshot(snapshot);
    }

    const context: CompileContext = {
      indexStore,
      snapshot,
      provenanceLookup: directional.provenanceLookup,
      options,
      request,
      audiencePosture,
      tokenBudget,
      maxCausalHops,
      includeExploratory,
      callerScopes,
      queryText,
      eligibility,
      eligibleById,
    };

    const state: PackingState = {
      remainingTokens: Math.max(0, tokenBudget - FRAMING_TOKEN_RESERVE),
      packed: [],
      packedIds: new Set<string>(),
      attemptedIds: new Set<string>(),
      droppedIds: [],
      workspaceMap: [],
    };

    const seeds: string[] = [];
    const governingHitCount = runStage2(state, context, seeds);
    runStage3(state, context, seeds);
    runStage4(state, context);
    runWorkspaceMap(state, context);

    return finalizePack(state, context, governingHitCount, startedAt);
  } finally {
    if (needsEphemeralIndex) {
      indexStore.close();
    }
  }
}

/**
 * Creates a deterministic `context.compile` compiler bound to one workspace root.
 *
 * Canonical reads default to the Git-ref vault reader (`refs/heads/main` or the request's
 * `gitRef` override); tests may inject a fixture `vaultSource`. The compiler is stateless
 * across calls, so a single instance is safe for repeated or concurrent compiles.
 */
export function createContextCompiler(options: ContextCompilerOptions): ContextCompiler {
  const source: ContextVaultSource = options.vaultSource ?? createVaultReadProvider();
  return {
    workspaceRoot: options.workspaceRoot,
    compile(request: ContextCompileRequest): ContextPack {
      return compileRequest(source, options, request);
    },
  };
}

/** One-shot convenience wrapper around `createContextCompiler(options).compile(request)`. */
export function compileContext(
  options: ContextCompilerOptions,
  request: ContextCompileRequest,
): ContextPack {
  return createContextCompiler(options).compile(request);
}
