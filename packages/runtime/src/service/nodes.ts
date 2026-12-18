/**
 * `nodes.list` & `nodes.get` Host handlers (`WOS-5`, `src/host/service/nodes.ts`).
 *
 * Serves the Atlas catalog from the prepared `VaultSnapshot` + derived index: epistemic /
 * delivery badges, scope & invariant pills, `L0`/`L1`/`L2` token counts, inbound/outbound edge
 * counts, and optional FTS5 lexical ranking.
 *
 * Determinism: every output list is id-sorted (UTF-16 code-unit comparison, never
 * `localeCompare`); query results are ordered by descending `lexicalScore` then id. Scope modes
 * follow the locked contract (`"workspace"` = local `inherited === false` nodes only,
 * `"unified-wizos"` = local + inherited org-root nodes).
 */

import type { DatabaseSync } from "node:sqlite";

import {
  resolveCrossVaultProvenance,
  resolveDirectionalVaultSnapshot,
} from "@wikiwiz/core/compiler/compiler.js";
import type { CrossVaultProvenance } from "@wikiwiz/core";
import {
  MAX_NAV_TITLE_CHARS,
  MAX_TOPIC_CHARS,
  NODE_TYPE_LAYER,
  getGovernanceZone,
  isDeliveryState,
  isEpistemicStatus,
  isNodeType,
  isResolutionTier,
  openIndexStoreInMemory,
  resolveNodeOriginKind,
} from "@wikiwiz/core";
import type {
  IndexStore,
  NodeDigestRecord,
  NodeLayer,
  WikiNode,
  WikilinkRecord,
} from "@wikiwiz/core";

import { createUninitializedWorkspaceSummary, WIKIWEB_SCOPE_MODES } from "../contracts.js";
import type {
  DeliveryState,
  EpistemicStatus,
  NodeCatalogItem,
  NodeGetParams,
  NodeGetResult,
  NodeType,
  NodesListParams,
  NodesListResult,
  WikiWebScopeMode,
} from "../contracts.js";
import { validationError } from "../errors.js";
import { isExistingUninitializedWorkspaceDir } from "../onboarding.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { readWorkspaceManifestIdentity } from "../workspace-registry.js";
import { resolveVaultPathReference } from "./workspace.js";

/** Catalog page size when the caller omits `limit` (`AtlasCatalogPane` requests exactly this). */
const DEFAULT_LIST_LIMIT = 100;
const MIN_LIST_LIMIT = 1;
const MAX_LIST_LIMIT = 500;

/** UTF-16 code-unit comparison; deterministic across locales (never `localeCompare`). */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Validates the optional scope-mode parameter against the locked `WIKIWEB_SCOPE_MODES`. */
function resolveScopeMode(
  value: WikiWebScopeMode | undefined,
  method: string,
): WikiWebScopeMode {
  if (value === undefined) {
    return "unified-wizos";
  }
  if (!(WIKIWEB_SCOPE_MODES as readonly string[]).includes(value as string)) {
    throw validationError(
      `${method} \`scopeMode\` must be one of ${WIKIWEB_SCOPE_MODES.join(", ")}.`,
      { scopeMode: value },
    );
  }
  return value;
}

/** Clamps `nodes.list.limit` to `1..500`, defaulting to `100`. */
function resolveListLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return DEFAULT_LIST_LIMIT;
  }
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    throw validationError("nodes.list `limit` must be a finite number.", { limit });
  }
  return Math.min(MAX_LIST_LIMIT, Math.max(MIN_LIST_LIMIT, Math.trunc(limit)));
}

function readOptionalArray<T>(
  value: readonly T[] | undefined,
  method: string,
  label: string,
): readonly T[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw validationError(`${method} \`${label}\` must be an array.`, { [label]: value });
  }
  return value;
}

function readOptionalTypes(
  value: readonly NodeType[] | undefined,
): readonly NodeType[] | undefined {
  const types = readOptionalArray(value, "nodes.list", "types");
  if (types === undefined) {
    return undefined;
  }
  for (const type of types) {
    if (!isNodeType(type as string)) {
      throw validationError(`nodes.list \`types\` contains an unknown node type: ${String(type)}`);
    }
  }
  return types;
}

function readOptionalStatuses(
  value: readonly EpistemicStatus[] | undefined,
): readonly EpistemicStatus[] | undefined {
  const statuses = readOptionalArray(value, "nodes.list", "statuses");
  if (statuses === undefined) {
    return undefined;
  }
  for (const status of statuses) {
    if (!isEpistemicStatus(status as string)) {
      throw validationError(
        `nodes.list \`statuses\` contains an unknown epistemic status: ${String(status)}`,
      );
    }
  }
  return statuses;
}

function readOptionalDeliveries(
  value: readonly DeliveryState[] | undefined,
): readonly DeliveryState[] | undefined {
  const deliveries = readOptionalArray(value, "nodes.list", "deliveries");
  if (deliveries === undefined) {
    return undefined;
  }
  for (const delivery of deliveries) {
    if (!isDeliveryState(delivery as string)) {
      throw validationError(
        `nodes.list \`deliveries\` contains an unknown delivery state: ${String(delivery)}`,
      );
    }
  }
  return deliveries;
}

function readQueryText(value: string | undefined): string {
  if (value === undefined) {
    return "";
  }
  if (typeof value !== "string") {
    throw validationError("nodes.list `query` must be a string.", { query: value });
  }
  return value.trim();
}

/**
 * Maps one canonical node to the Atlas catalog row.
 *
 * `L0`/`L1`/`L2` token counts come from the derived index digest keyed by
 * `(node_id, content_sha256)`; a missing digest row is reported honestly as an empty signature
 * plus zero tokens (the runtime's `prepare()` normally guarantees a row for every snapshot node).
 */
import { extractL1Summary } from "./ask-cited.js";

/** Spine-chapter label used when a node omits explicit `topic` frontmatter (`WOS-34`). */
const NODE_LAYER_TOPIC: Readonly<Record<NodeLayer, string>> = {
  "raw-entry": "Working notes",
  why: "Foundations",
  choices: "Decisions",
  "what-and-how": "Live systems",
  "empirical-guardrails": "Guardrails",
  "execution-seam": "Execution seam",
};

function humanizeSegment(segment: string): string {
  const spaced = segment.replace(/[-_]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (spaced.length === 0) {
    return segment;
  }
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
}

const REDUNDANT_NAV_TITLE_PREFIX_RE =
  /^(?:Spec|Specification|Architecture|Playbook|Landmine|Killed\s+Approach|Environment\s+Fact|Working\s+Note|Exploratory\s+Note|Note|Non-Goal|Glossary|Principle|Vision|Strategic\s+Bet)\s*:\s*/iu;

const DECISION_NAV_CODE_RE = /^(D[0-9]{3,4})\s*:\s*(.+)$/u;

/** Clamps a catalog label to `maxChars` cleanly at a word boundary (never mid-word or mid-backtick). */
function clampCatalogLabel(raw: string, maxChars: number): string {
  const normalized = raw
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/`/gu, "")
    .replace(/\s*\u2014\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const budget = Math.max(1, maxChars - 1);
  const slice = normalized.slice(0, budget + 1);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= 12) {
    const wordSafe = slice
      .slice(0, lastSpace)
      .replace(/[,:;·\-/(&+\s]+$/u, "")
      .trim();
    if (wordSafe.length > 0) {
      return `${wordSafe}…`;
    }
  }
  return `${normalized.slice(0, budget).trimEnd()}…`;
}

/**
 * Concise sidebar/card navigation title (`WOS-33` `nav_title`, `<= 42` chars).
 *
 * Explicit frontmatter always wins; otherwise redundant type prefixes (`Landmine: `, `Spec: `) and
 * inline backticks are stripped before clamping at a word boundary.
 */
function deriveNavTitle(node: WikiNode): string {
  if (typeof node.navTitle === "string" && node.navTitle.trim().length > 0) {
    return clampCatalogLabel(node.navTitle, MAX_NAV_TITLE_CHARS);
  }
  const trimmedTitle = node.title.trim();
  const decisionMatch = DECISION_NAV_CODE_RE.exec(trimmedTitle);
  const cleanedTitle =
    decisionMatch && decisionMatch[1] && decisionMatch[2]
      ? `${decisionMatch[1]} · ${decisionMatch[2].trim()}`
      : trimmedTitle.replace(REDUNDANT_NAV_TITLE_PREFIX_RE, "").trim() || trimmedTitle;
  const derived = clampCatalogLabel(cleanedTitle, MAX_NAV_TITLE_CHARS);
  return derived.length > 0 ? derived : clampCatalogLabel(node.id, MAX_NAV_TITLE_CHARS);
}

/**
 * Nested topic folder label (`WOS-33` `topic`, `<= 64` chars).
 *
 * Priority: explicit frontmatter, then the vault directory the node lives in, then the
 * ontology layer's spine chapter.
 */
function deriveTopic(node: WikiNode): string {
  if (typeof node.topic === "string" && node.topic.trim().length > 0) {
    return node.topic.trim().slice(0, MAX_TOPIC_CHARS);
  }
  const relativePath = node.provenance.relativePath.replace(/\\/gu, "/");
  const directoryMatch = /^wiki\/([^/]+)\//u.exec(relativePath);
  const directory = directoryMatch?.[1];
  if (directory !== undefined && directory.trim().length > 0) {
    return clampCatalogLabel(humanizeSegment(directory), MAX_TOPIC_CHARS);
  }
  if (node.type === "strategic-bet") {
    return "Future direction";
  }
  return NODE_LAYER_TOPIC[NODE_TYPE_LAYER[node.type]];
}

/** 1–2 sentence executive summary derived from the `L1` digest, falling back to lead prose. */
function deriveL1Summary(
  node: WikiNode,
  digest: NodeDigestRecord | null | undefined,
): string {
  if (digest !== null && digest !== undefined) {
    const fromDigest = extractL1Summary(digest.l1Digest);
    if (fromDigest.length > 0) {
      return fromDigest;
    }
  }
  const bodyWithoutCode = node.body.replace(/```[\s\S]*?```/gu, " ").replace(/~~~[\s\S]*?~~~/gu, " ");
  const leadParagraph =
    bodyWithoutCode
      .split(/\r?\n[ \t]*\r?\n/u)
      .map((paragraph) => paragraph.replace(/^#{1,6}\s+.*$/gmu, "").trim())
      .find((paragraph) => paragraph.length > 0) ?? "";
  return extractL1Summary(leadParagraph);
}

/** Resolves the owning workspace path on disk for local or 1-hop connected nodes (`D021` §3). */
function resolveOwningWorkspacePath(
  node: WikiNode,
  runtimeWorkspacePath: string,
  manifest: {
    readonly workspace: {
      readonly id: string;
      readonly inheritsFrom?: string;
      readonly peers?: readonly string[];
    };
    readonly connections?: readonly {
      readonly targetWorkspaceId: string;
      readonly targetWorkspacePath?: string;
    }[];
  },
): string | undefined {
  if (!node.provenance.inherited) {
    return runtimeWorkspacePath;
  }
  const owningId = node.provenance.originWorkspaceId ?? node.provenance.workspaceId;
  const matchedEdge = manifest.connections?.find(
    (edge) => edge.targetWorkspaceId === owningId && edge.targetWorkspacePath !== undefined,
  );
  if (matchedEdge?.targetWorkspacePath !== undefined) {
    return resolveVaultPathReference(runtimeWorkspacePath, matchedEdge.targetWorkspacePath);
  }
  const candidates: string[] = [];
  if (manifest.workspace.inheritsFrom !== undefined) {
    candidates.push(manifest.workspace.inheritsFrom);
  }
  for (const peer of manifest.workspace.peers ?? []) {
    candidates.push(peer);
  }
  for (const ref of candidates) {
    const resolved = resolveVaultPathReference(runtimeWorkspacePath, ref);
    const identity = readWorkspaceManifestIdentity(resolved);
    if (identity?.workspaceId === owningId) {
      return resolved;
    }
  }
  return undefined;
}

/** Builds one Atlas catalog row, including the `WOS-33` navigation metadata (`WOS-34`) and `D021` provenance. */
function toCatalogItem(
  node: WikiNode,
  indexStore: IndexStore,
  lexicalScore: number | undefined,
  snippet: string | undefined,
  localContext: { readonly workspacePath: string; readonly workspaceName: string },
  crossVaultProvenance?: CrossVaultProvenance,
): NodeCatalogItem {
  const digest = indexStore.getDigest(node.id, node.provenance.contentSha256);
  const provenance = node.provenance;
  const isLocal = crossVaultProvenance ? crossVaultProvenance.isLocal : !provenance.inherited;
  const originWorkspaceId =
    crossVaultProvenance?.owningWorkspaceId ?? provenance.originWorkspaceId ?? provenance.workspaceId;
  const originWorkspaceName =
    crossVaultProvenance?.owningWorkspaceName ??
    provenance.originWorkspaceName ??
    (isLocal ? localContext.workspaceName : undefined);
  const owningWorkspacePath =
    crossVaultProvenance?.owningWorkspacePath ??
    (isLocal ? localContext.workspacePath : undefined);
  return {
    id: node.id,
    title: node.title,
    navTitle: deriveNavTitle(node),
    topic: deriveTopic(node),
    type: node.type,
    layer: NODE_TYPE_LAYER[node.type],
    status: node.status,
    ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
    owners: node.owners,
    scopes: node.scopes,
    invariants: node.invariants,
    needsReview: node.needsReview === true,
    inherited: provenance.inherited,
    workspaceId: provenance.workspaceId,
    relativePath: provenance.relativePath,
    contentSha256: provenance.contentSha256,
    // `D012` (`WOS-83`) + `D021` (`WOS-135`): cross-vault provenance on every catalog item.
    originKind: resolveNodeOriginKind(provenance),
    ...(originWorkspaceId !== undefined ? { originWorkspaceId } : {}),
    ...(originWorkspaceName !== undefined ? { originWorkspaceName } : {}),
    ...(originWorkspaceId !== undefined ? { owningWorkspaceId: originWorkspaceId } : {}),
    ...(originWorkspaceName !== undefined ? { owningWorkspaceName: originWorkspaceName } : {}),
    ...(owningWorkspacePath !== undefined ? { owningWorkspacePath } : {}),
    isLocal,
    governanceZone: getGovernanceZone(node.type, node.status),
    l0Signature: digest?.l0Signature ?? "",
    l1Summary: deriveL1Summary(node, digest),
    l0Tokens: digest?.l0Tokens ?? 0,
    l1Tokens: digest?.l1Tokens ?? 0,
    l2Tokens: digest?.l2Tokens ?? 0,
    outboundEdgeCount: indexStore.getOutboundEdges(node.id).length,
    inboundEdgeCount: indexStore.getInboundEdges(node.id).length,
    ...(lexicalScore !== undefined ? { lexicalScore } : {}),
    ...(snippet !== undefined && snippet.length > 0 ? { snippet } : {}),
  };
}

/** Reads inbound `[[wikilink]]` rows for one target id, deterministically source-id sorted. */
function loadInboundWikilinks(
  database: DatabaseSync,
  targetId: string,
): readonly WikilinkRecord[] {
  const rows = database
    .prepare(
      "SELECT source_id, target_id, ordinal FROM node_wikilinks WHERE target_id = ? ORDER BY source_id ASC, ordinal ASC",
    )
    .all(targetId) as ReadonlyArray<Record<string, unknown>>;
  return rows.map((row) => ({
    sourceId: String(row.source_id),
    targetId: String(row.target_id),
    ordinal: Number(row.ordinal),
  }));
}

interface ScoredNode {
  readonly node: WikiNode;
  readonly lexicalScore: number;
  readonly snippet?: string;
}

export function listNodes(
  runtime: WorkspaceRuntime,
  params: NodesListParams,
  signal?: AbortSignal,
): NodesListResult {
  assertNotAborted(signal);
  const scopeMode = resolveScopeMode(params.scopeMode, "nodes.list");
  void scopeMode;
  const types = readOptionalTypes(params.types);
  const statuses = readOptionalStatuses(params.statuses);
  const deliveries = readOptionalDeliveries(params.deliveries);
  const queryText = readQueryText(params.query);
  const limit = resolveListLimit(params.limit);

  if (isExistingUninitializedWorkspaceDir(runtime.workspacePath)) {
    const uninitialized = createUninitializedWorkspaceSummary({
      workspacePath: runtime.workspacePath,
    });
    return {
      workspaceId: uninitialized.workspaceId,
      sourceRef: uninitialized.canonicalRef,
      commitSha: null,
      totalCount: 0,
      items: [],
    };
  }

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  const localContext = {
    workspacePath: runtime.workspacePath,
    workspaceName: prepared.snapshot.manifest.workspace.name,
  };

  const matchesFilters = (node: WikiNode): boolean => {
    if (types !== undefined && !types.includes(node.type)) {
      return false;
    }
    if (statuses !== undefined && !statuses.includes(node.status)) {
      return false;
    }
    if (deliveries !== undefined && !deliveries.includes(node.delivery as DeliveryState)) {
      // A node without a `delivery` state never satisfies an explicit delivery filter.
      return false;
    }
    return true;
  };

  let totalCount: number;
  let items: readonly NodeCatalogItem[];

  if (queryText.length > 0) {
    assertNotAborted(signal);
    // `D021` §3: active search queries include 1-hop `activeReadsPeer` connected projects even
    // when legacy persisted `scopeMode === "workspace"` (since `D021` retired the header scope
    // toggle), while sidebar catalog listings (`queryText.length === 0`) remain strictly local.
    const directional = resolveDirectionalVaultSnapshot({
      snapshot: prepared.snapshot,
      includeInherited: true,
      mode: runtime.mode,
      overlayDirtyPrimaryWorktree: runtime.overlayDirtyPrimaryWorktree,
    });
    const needsEphemeralIndex = directional.changed;
    const activeIndexStore = needsEphemeralIndex ? openIndexStoreInMemory() : prepared.indexStore;
    try {
      if (needsEphemeralIndex) {
        activeIndexStore.rebuildFromSnapshot(directional.snapshot);
      }
      const searchScoped = directional.snapshot.nodes.filter(matchesFilters);
      const hits = activeIndexStore.searchFts({
        queryText,
        limit,
        ...(types !== undefined ? { allowedTypes: types } : {}),
        ...(statuses !== undefined ? { allowedStatuses: statuses } : {}),
        ...(deliveries !== undefined ? { allowedDeliveries: deliveries } : {}),
      });
      const hitById = new Map<string, { readonly lexicalScore: number; readonly snippet?: string }>();
      for (const hit of hits) {
        hitById.set(hit.nodeId, {
          lexicalScore: hit.lexicalScore,
          ...(hit.snippet !== undefined ? { snippet: hit.snippet } : {}),
        });
      }
      const scored: ScoredNode[] = [];
      for (const node of searchScoped) {
        const hit = hitById.get(node.id);
        if (hit !== undefined) {
          scored.push({
            node,
            lexicalScore: hit.lexicalScore,
            ...(hit.snippet !== undefined ? { snippet: hit.snippet } : {}),
          });
        }
      }
      scored.sort(
        (left, right) =>
          right.lexicalScore - left.lexicalScore || compareCodeUnits(left.node.id, right.node.id),
      );
      totalCount = scored.length;
      items = scored.slice(0, limit).map((entry) =>
        toCatalogItem(
          entry.node,
          activeIndexStore,
          entry.lexicalScore,
          entry.snippet,
          localContext,
          resolveCrossVaultProvenance(entry.node, directional.provenanceLookup),
        ),
      );
    } finally {
      if (needsEphemeralIndex) {
        activeIndexStore.close();
      }
    }
  } else {
    // `D021` (`sidebar_excludes_foreign_vault_docs: true`): local sidebar node trees exclude
    // foreign-vault docs (`provenance.inherited === true`) regardless of `scopeMode`.
    const ordered = prepared.snapshot.nodes
      .filter((node) => !node.provenance.inherited && matchesFilters(node))
      .sort((left, right) => compareCodeUnits(left.id, right.id));
    totalCount = ordered.length;
    items = ordered
      .slice(0, limit)
      .map((node) => toCatalogItem(node, prepared.indexStore, undefined, undefined, localContext));
  }

  assertNotAborted(signal);
  return {
    workspaceId: prepared.snapshot.manifest.workspace.id,
    sourceRef: prepared.snapshot.sourceRef,
    commitSha: prepared.snapshot.commitSha,
    totalCount,
    items,
  };
}

export function getNode(
  runtime: WorkspaceRuntime,
  params: NodeGetParams,
  signal?: AbortSignal,
): NodeGetResult {
  assertNotAborted(signal);

  const nodeId = typeof params.nodeId === "string" ? params.nodeId.trim() : "";
  if (nodeId.length === 0) {
    throw validationError("nodes.get requires a non-empty `nodeId` string.", {
      nodeId: params.nodeId,
    });
  }
  const scopeMode = resolveScopeMode(params.scopeMode, "nodes.get");
  // Accepted for contract compatibility; `NodeGetResult` already carries the full canonical
  // node plus its digest, so callers select the `L0`/`L1`/`L2` view client-side.
  const resolution = params.resolution ?? "L2";
  if (!isResolutionTier(resolution as string)) {
    throw validationError(
      "nodes.get `resolution` must be one of L0, L1, L2.",
      { resolution: params.resolution },
    );
  }

  const unknown: NodeGetResult = {
    node: null,
    digest: null,
    outboundEdges: [],
    inboundEdges: [],
    inboundWikilinks: [],
    governanceZone: null,
  };

  if (isExistingUninitializedWorkspaceDir(runtime.workspacePath)) {
    return unknown;
  }

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  // Prefer the freshly prepared snapshot node: it carries the full `D012` multi-workspace
  // provenance (`originKind` / `originWorkspaceId` / `originWorkspaceName`) that the derived
  // SQLite index does not persist yet, and it is the exact state the index was just rebuilt from.
  const node =
    prepared.snapshot.nodes.find((entry) => entry.id === nodeId) ??
    prepared.indexStore.getNode(nodeId);
  if (node === null) {
    return unknown;
  }
  // `"workspace"` scope mode hides inherited org-root nodes from graph inspection by contract
  // (`WIKIWEB_SCOPE_MODES`); the locked result shape allows `node: null`, so report it as absent
  // instead of leaking an out-of-scope node.
  if (scopeMode === "workspace" && node.provenance.inherited) {
    return unknown;
  }

  const isLocal = !node.provenance.inherited;
  const owningWorkspaceId = node.provenance.originWorkspaceId ?? node.provenance.workspaceId;
  const owningWorkspaceName =
    node.provenance.originWorkspaceName ??
    (isLocal ? prepared.snapshot.manifest.workspace.name : undefined);
  const owningWorkspacePath = resolveOwningWorkspacePath(
    node,
    runtime.workspacePath,
    prepared.snapshot.manifest,
  );

  const result: NodeGetResult = {
    node,
    digest: prepared.indexStore.getDigest(node.id, node.provenance.contentSha256),
    outboundEdges: prepared.indexStore.getOutboundEdges(node.id),
    inboundEdges: prepared.indexStore.getInboundEdges(node.id),
    inboundWikilinks: loadInboundWikilinks(prepared.indexStore.database, node.id),
    governanceZone: getGovernanceZone(node.type, node.status),
    // `D012` (`WOS-83`) + `D021` (`WOS-135`): top-level origin and owning vault path for 1-click jump.
    originKind: resolveNodeOriginKind(node.provenance),
    originWorkspaceId: owningWorkspaceId,
    ...(owningWorkspaceName !== undefined ? { originWorkspaceName: owningWorkspaceName } : {}),
    ...(owningWorkspacePath !== undefined ? { originWorkspacePath: owningWorkspacePath } : {}),
    owningWorkspaceId,
    ...(owningWorkspaceName !== undefined ? { owningWorkspaceName } : {}),
    ...(owningWorkspacePath !== undefined ? { owningWorkspacePath } : {}),
    isLocal,
  };

  assertNotAborted(signal);
  return result;
}
