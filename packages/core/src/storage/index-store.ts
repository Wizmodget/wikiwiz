/**
 * Disposable Derived Index Store (`index.sqlite`).
 *
 * Implements `wiki/specs/spec-sqlite-ddl-v1.md` §2 design invariants:
 * - **Content-addressed digest persistence:** `node_digests` is keyed by `(node_id,
 *   content_sha256)` with no cascading foreign key, so a transactional graph rebuild can reuse
 *   warm `L0`/`L1` rows (from either generator) whenever a node's raw UTF-8 SHA-256 is unchanged,
 *   and garbage-collect rows whose `(node_id, content_sha256)` pair is no longer current.
 * - **Typed causal edges vs. prose navigation:** `node_edges` stores directional typed links
 *   (including external `work-ref` URIs flagged via `is_external_uri`), while inline
 *   `[[target-id]]` prose references live in `node_wikilinks`.
 * - **Derived FTSE index:** `nodes_fts` row values are derived from the node row, its digest, and
 *   FTS-specific projections (`scopes_text`, deterministic key-sorted `invariants_text`).
 *
 * All SQL string literals are single-quoted: `node:sqlite` ships SQLite compiled with `DQS=0`.
 * All caller-supplied data is bound via `?` parameters — never interpolated.
 */

import type { DatabaseSync } from "node:sqlite";

import { getSidecarBootstrapSql } from "../contracts/ddl.js";
import { LINK_VERBS, isExternalWorkRefUri, parseScopeSelector } from "../contracts/ontology.js";
import type {
  DeliveryState,
  EpistemicStatus,
  InvariantScalar,
  InvariantValue,
  LinkVerb,
  NodeInvariants,
  NodeLinks,
  NodeOriginKind,
  NodeType,
  ScopeNamespace,
  ScopeSelector,
  VaultRole,
  WikiNode,
} from "../contracts/ontology.js";
import {
  MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
  SEARCH_AUTHORITY_MULTIPLIERS,
  SEARCH_FIELD_WEIGHTS,
  SEARCH_INBOUND_HUB_BONUS_CAP,
  type FtsSearchHit,
  type FtsSearchQuery,
  type GlossarySynonymMap,
  type GraphEdgeRecord,
  type IndexRebuildOptions,
  type IndexRebuildSummary,
  type IndexStoreContract,
  type NodeDigestRecord,
  type NodeScopeRecord,
  type SearchTombstoneNotice,
} from "../contracts/storage.js";
import { computeVaultSnapshotDigest } from "../contracts/validation.js";
import type { VaultSnapshot } from "../contracts/validation.js";
import { createNodeDigestRecord } from "./digest.js";
import {
  augmentMultilingualForFtsIndex,
  buildGlossarySynonymMap,
  containsArabic,
  containsCjk,
  foldLatinToAscii,
  formatFts5TokenClause,
  needsMultilingualFtsProjection,
  normalizeArabicToken,
  resolveFts5QueryTerms,
} from "./fts-query.js";
import {
  openIndexSidecar,
  openSidecarInMemory,
  withTransaction,
  type SidecarHandle,
} from "./sidecar.js";

/** Maximum `searchFts` result limit accepted from callers. */
const FTS_LIMIT_MAX = 100;
/** Default `searchFts` result limit. */
const FTS_LIMIT_DEFAULT = 10;
/** `index_meta` key tracking the derived `nodes_fts` text projection version (`WOS-213`). */
const FTS_PROJECTION_VERSION_META_KEY = "fts_projection_version";
/**
 * Current derived `nodes_fts` projection version (zero-DDL CJK bigram/unigram, Arabic
 * normalization, and Vietnamese/German/French Latin-extended folding).
 */
const FTS_PROJECTION_VERSION = "multilingual-v2";

const NODE_COLUMNS = [
  "id",
  "workspace_id",
  "vault_role",
  "inherited",
  // `D012` / `WOS-85`: persisted multi-workspace origin provenance, kept NULL for pre-`D012`
  // local nodes so `getNode` can restore them as `undefined` without a heuristic fallback.
  "origin_kind",
  "origin_workspace_id",
  "origin_workspace_name",
  "relative_path",
  "source_ref",
  "commit_sha",
  "blob_sha",
  "content_sha256",
  "type",
  "status",
  "delivery",
  "needs_review",
  "title",
  "nav_title",
  "topic",
  "owners_json",
  "invariants_json",
  "body_markdown",
  "raw_markdown",
  "indexed_at",
].join(", ");

const DIGEST_COLUMNS = [
  "node_id",
  "content_sha256",
  "l0_signature",
  "l1_digest",
  "l0_tokens",
  "l1_tokens",
  "l2_tokens",
  "generator",
  "created_at",
].join(", ");

/**
 * A disposable derived index store. Extends the locked `IndexStoreContract` with the raw
 * `node:sqlite` connection and `WOS-204` supersession tombstone lookup.
 */
export interface IndexStore extends IndexStoreContract {
  readonly database: DatabaseSync;
  searchTombstones(query: FtsSearchQuery): readonly SearchTombstoneNotice[];
}

type SqlRow = Record<string, unknown>;

function asString(value: unknown): string {
  return typeof value === "string" ? value : String(value);
}

function asNullableString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "string" ? value : String(value);
}

function asNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

/** Composite cache key for the `(node_id, content_sha256)` digest primary key. */
function digestKey(nodeId: string, contentSha256: string): string {
  return `${nodeId}\u0000${contentSha256}`;
}

function formatInvariantScalar(value: InvariantScalar): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return value;
  }
  return String(value);
}

function formatInvariantValue(value: InvariantValue): string {
  if (Array.isArray(value)) {
    return value.map((item) => formatInvariantScalar(item)).join(", ");
  }
  return formatInvariantScalar(value as InvariantScalar);
}

/**
 * Renders `nodes_fts.invariants_text` as deterministic lexicographically key-sorted `key=value`
 * pairs (space-separated so the FTS5 `porter unicode61` tokenizer indexes each token).
 */
function renderInvariantsText(invariants: NodeInvariants): string {
  return Object.keys(invariants)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((key) => `${key}=${formatInvariantValue(invariants[key])}`)
    .join(" ");
}

function parseSectionHeadingsFromL1(l1Digest: string): readonly string[] | undefined {
  for (const line of l1Digest.split(/\r?\n/u)) {
    if (!line.startsWith("sections: ")) {
      continue;
    }
    const items = line
      .slice("sections: ".length)
      .split(/\s+\|\s+/u)
      .map((item) => item.replace(/^##\s+/u, "").trim())
      .filter((item) => item.length > 0);
    return items.length > 0 ? items : undefined;
  }
  return undefined;
}

function toDigestRecord(row: SqlRow): NodeDigestRecord {
  const l1Digest = asString(row.l1_digest);
  const sectionHeadings = parseSectionHeadingsFromL1(l1Digest);
  return {
    nodeId: asString(row.node_id),
    contentSha256: asString(row.content_sha256),
    l0Signature: asString(row.l0_signature),
    l1Digest,
    l0Tokens: asNumber(row.l0_tokens),
    l1Tokens: asNumber(row.l1_tokens),
    l2Tokens: asNumber(row.l2_tokens),
    generator: asString(row.generator) as NodeDigestRecord["generator"],
    createdAt: asString(row.created_at),
    ...(sectionHeadings !== undefined ? { sectionHeadings } : {}),
  };
}

function toEdgeRecord(row: SqlRow): GraphEdgeRecord {
  return {
    sourceId: asString(row.source_id),
    verb: asString(row.verb) as LinkVerb,
    targetId: asString(row.target_id),
    isExternalUri: asNumber(row.is_external_uri) !== 0,
    ordinal: asNumber(row.ordinal),
  };
}

function loadNodeScopes(database: DatabaseSync, nodeId: string): readonly ScopeSelector[] {
  const rows = database
    .prepare("SELECT selector FROM node_scopes WHERE node_id = ? ORDER BY selector ASC")
    .all(nodeId) as ReadonlyArray<SqlRow>;
  return rows.map((row) => asString(row.selector) as ScopeSelector);
}

/** Groups typed edges by verb; per-verb target arrays follow insertion (`ordinal`) order. */
function loadNodeLinks(database: DatabaseSync, nodeId: string): NodeLinks {
  const rows = database
    .prepare(
      "SELECT verb, target_id FROM node_edges WHERE source_id = ? ORDER BY verb ASC, ordinal ASC, target_id ASC",
    )
    .all(nodeId) as ReadonlyArray<SqlRow>;
  const grouped: Partial<Record<LinkVerb, string[]>> = {};
  for (const row of rows) {
    const verb = asString(row.verb) as LinkVerb;
    const targetId = asString(row.target_id);
    const targets = grouped[verb] ?? (grouped[verb] = []);
    targets.push(targetId);
  }
  return grouped;
}

function loadNodeWikilinks(database: DatabaseSync, nodeId: string): readonly string[] {
  const rows = database
    .prepare("SELECT target_id FROM node_wikilinks WHERE source_id = ? ORDER BY ordinal ASC")
    .all(nodeId) as ReadonlyArray<SqlRow>;
  return rows.map((row) => asString(row.target_id));
}

/** Reconstructs a complete canonical `WikiNode` from its `nodes` row plus child tables. */
function buildNode(database: DatabaseSync, row: SqlRow): WikiNode {
  const nodeId = asString(row.id);
  const delivery = asNullableString(row.delivery);
  const navTitle = asNullableString(row.nav_title);
  const topic = asNullableString(row.topic);
  const needsReview = asNumber(row.needs_review) !== 0;
  // `D012` / `WOS-85`: origin provenance round-trips exactly as stored. A `NULL` column is a
  // pre-`D012` local node and must stay *absent* (not `undefined`) so deep equality against
  // `WikiNode` fixtures holds and no heuristic origin is invented on read.
  const originKind = asNullableString(row.origin_kind);
  const originWorkspaceId = asNullableString(row.origin_workspace_id);
  const originWorkspaceName = asNullableString(row.origin_workspace_name);
  return {
    id: nodeId,
    type: asString(row.type) as NodeType,
    status: asString(row.status) as EpistemicStatus,
    ...(delivery !== null ? { delivery: delivery as DeliveryState } : {}),
    ...(navTitle !== null ? { navTitle } : {}),
    ...(topic !== null ? { topic } : {}),
    owners: JSON.parse(asString(row.owners_json)) as readonly string[],
    scopes: loadNodeScopes(database, nodeId),
    invariants: JSON.parse(asString(row.invariants_json)) as NodeInvariants,
    links: loadNodeLinks(database, nodeId),
    ...(needsReview ? { needsReview: true } : {}),
    title: asString(row.title),
    body: asString(row.body_markdown),
    rawMarkdown: asString(row.raw_markdown),
    wikilinks: loadNodeWikilinks(database, nodeId),
    provenance: {
      workspaceId: asString(row.workspace_id),
      vaultRole: asString(row.vault_role) as VaultRole,
      inherited: asNumber(row.inherited) !== 0,
      ...(originKind !== null ? { originKind: originKind as NodeOriginKind } : {}),
      ...(originWorkspaceId !== null ? { originWorkspaceId } : {}),
      ...(originWorkspaceName !== null ? { originWorkspaceName } : {}),
      sourceRef: asString(row.source_ref),
      commitSha: asNullableString(row.commit_sha),
      blobSha: asNullableString(row.blob_sha),
      contentSha256: asString(row.content_sha256),
      relativePath: asString(row.relative_path),
    },
  };
}

/** Clamps a caller-supplied FTS limit to `1..100`, defaulting to `10`. */
function clampFtsLimit(limit: number | undefined): number {
  const raw = limit === undefined ? FTS_LIMIT_DEFAULT : Number(limit);
  if (!Number.isFinite(raw)) {
    return FTS_LIMIT_DEFAULT;
  }
  return Math.min(FTS_LIMIT_MAX, Math.max(1, Math.trunc(raw)));
}

const FTS_FALLBACK_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/** Loads live glossary nodes from SQLite to rebuild the in-memory synonym map after reopen. */
function loadGlossarySynonymMapFromDb(database: DatabaseSync): GlossarySynonymMap {
  const rows = database
    .prepare(
      "SELECT id, type, status, title, body_markdown, raw_markdown FROM nodes WHERE type = 'glossary' AND status NOT IN ('archived', 'superseded') ORDER BY id ASC",
    )
    .all() as ReadonlyArray<SqlRow>;
  const glossaryNodes = rows.map((row) => ({
    id: asString(row.id),
    type: asString(row.type) as NodeType,
    status: asString(row.status) as EpistemicStatus,
    title: asString(row.title),
    body: asString(row.body_markdown),
    rawMarkdown: asString(row.raw_markdown),
  }));
  return buildGlossarySynonymMap(glossaryNodes, MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN);
}

/**
 * Resolves the effective `AND` and `OR` FTS5 MATCH expressions for a query using the
 * store's cached glossary synonym map.
 */
function buildSearchMatchPair(
  queryText: string,
  synonymMap: GlossarySynonymMap,
): { readonly andMatch: string; readonly orMatch: string | null } | null {
  const rawTerms = resolveFts5QueryTerms(queryText, synonymMap);
  if (rawTerms.length === 0) {
    return null;
  }
  const contentTerms = rawTerms.filter(
    (entry) =>
      entry.isPhrase ||
      containsCjk(entry.term) ||
      (entry.term.length >= 2 && !FTS_FALLBACK_STOPWORDS.has(entry.term.toLowerCase())),
  );
  const effectiveTerms = contentTerms.length > 0 ? contentTerms : rawTerms;
  const clauses = effectiveTerms.map((entry) =>
    formatFts5TokenClause(
      entry.term,
      synonymMap,
      MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
      entry.synonymKey,
    ),
  );
  if (clauses.length === 0) {
    return null;
  }
  const andMatch = clauses.join(" AND ");
  const orMatch = clauses.join(" OR ");
  return {
    andMatch,
    orMatch: orMatch.length > 0 && orMatch !== andMatch ? orMatch : null,
  };
}

/**
 * Builds a clean prose snippet from canonical `nodes.body_markdown` for documents whose
 * `nodes_fts` row carries synthetic multilingual projection terms (CJK unigrams/bigrams,
 * normalized Arabic, or folded Vietnamese/German/French tokens) so projected tokens never leak
 * into `FtsSearchHit.snippet`.
 */
function buildCleanCanonicalSnippet(bodyMarkdown: string, queryText: string): string | null {
  const flattened = bodyMarkdown
    .replace(/\r?\n/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (flattened.length === 0) {
    return null;
  }
  const maxLen = 140;
  if (flattened.length <= maxLen) {
    return flattened;
  }

  const lowerBody = flattened.toLowerCase();
  const candidates: string[] = [];
  const trimmedQuery = queryText.trim();
  if (trimmedQuery.length > 0) {
    candidates.push(trimmedQuery.toLowerCase());
  }
  for (const match of trimmedQuery.normalize("NFKC").matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const term = match[0].toLowerCase();
    if (term.length > 0 && term !== trimmedQuery.toLowerCase()) {
      candidates.push(term);
    }
  }

  let matchIndex = -1;
  for (const candidate of candidates) {
    const found = lowerBody.indexOf(candidate);
    if (found >= 0) {
      matchIndex = found;
      break;
    }
  }

  // Fallback for Arabic-normalized or unaccented Vietnamese/German/French queries: find the
  // first canonical word in `flattened` whose normalized/folded form matches a query token.
  if (matchIndex < 0 && candidates.length > 0) {
    const foldedTargets = new Set<string>();
    for (const candidate of candidates) {
      if (containsArabic(candidate)) {
        foldedTargets.add(normalizeArabicToken(candidate));
      } else {
        foldedTargets.add(foldLatinToAscii(candidate));
      }
    }
    for (const bodyWord of flattened.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
      const word = bodyWord[0];
      const lowerWord = word.toLowerCase();
      const key = containsArabic(lowerWord)
        ? normalizeArabicToken(lowerWord)
        : foldLatinToAscii(lowerWord);
      if (foldedTargets.has(key) && bodyWord.index !== undefined) {
        matchIndex = bodyWord.index;
        break;
      }
    }
  }

  if (matchIndex < 0) {
    return `${flattened.slice(0, maxLen).trimEnd()} …`;
  }
  const start = Math.max(0, matchIndex - 40);
  const end = Math.min(flattened.length, start + maxLen);
  const slice = flattened.slice(start, end).trim();
  const prefix = start > 0 ? "… " : "";
  const suffix = end < flattened.length ? " …" : "";
  return `${prefix}${slice}${suffix}`;
}

/** Lightweight inbound-link hub multiplier bonus capped at `SEARCH_INBOUND_HUB_BONUS_CAP`. */
function computeInboundHubBonus(inboundCount: number): number {
  if (inboundCount <= 0) {
    return 0;
  }
  return Math.min(SEARCH_INBOUND_HUB_BONUS_CAP, Math.log1p(inboundCount) * 0.08);
}

/**
 * Executes one weighted FTS5 `MATCH` query with retired-node filtering, epistemic authority
 * multipliers, and capped inbound-link hub bonus.
 *
 * `nodes_fts` column order (see `schema.sql`):
 * `(node_id UNINDEXED, title, scopes_text, invariants_text, l1_digest, body_markdown)`.
 */
function executeFtsMatch(
  database: DatabaseSync,
  matchQuery: string,
  query: FtsSearchQuery,
  limit: number,
  options?: { readonly forceStatuses?: readonly EpistemicStatus[] },
): readonly FtsSearchHit[] {
  const conditions: string[] = ["nodes_fts MATCH ?"];
  const parameters: Array<string | number> = [matchQuery];

  const allowlistConditions: string[] = [];
  if (options?.forceStatuses !== undefined) {
    if (options.forceStatuses.length === 0) {
      return [];
    }
    allowlistConditions.push(`status IN (${placeholders(options.forceStatuses.length)})`);
    parameters.push(...options.forceStatuses);
  } else if (query.allowedStatuses !== undefined) {
    if (query.allowedStatuses.length === 0) {
      return [];
    }
    allowlistConditions.push(`status IN (${placeholders(query.allowedStatuses.length)})`);
    parameters.push(...query.allowedStatuses);
  } else if (query.includeRetired !== true && query.include_retired !== true) {
    // Default out retired records (`WOS-204`); `DQS=0` requires single-quoted SQL literals.
    allowlistConditions.push("status NOT IN ('archived', 'superseded')");
  }
  if (query.allowedDeliveries !== undefined) {
    if (query.allowedDeliveries.length === 0) {
      return [];
    }
    allowlistConditions.push(`delivery IN (${placeholders(query.allowedDeliveries.length)})`);
    parameters.push(...query.allowedDeliveries);
  }
  if (query.allowedTypes !== undefined) {
    if (query.allowedTypes.length === 0) {
      return [];
    }
    allowlistConditions.push(`type IN (${placeholders(query.allowedTypes.length)})`);
    parameters.push(...query.allowedTypes);
  }
  if (allowlistConditions.length > 0) {
    conditions.push(
      `node_id IN (SELECT id FROM nodes WHERE ${allowlistConditions.join(" AND ")})`,
    );
  }

  const excluded = query.excludeNodeIds ?? [];
  if (excluded.length > 0) {
    conditions.push(`node_id NOT IN (${placeholders(excluded.length)})`);
    parameters.push(...excluded);
  }

  // Overfetch so authority + inbound-hub reranking can promote higher-trust docs inside top `limit`.
  const candidateLimit = Math.min(FTS_LIMIT_MAX, Math.max(limit * 3, 25));
  parameters.push(candidateLimit);
  const bm25Expr = `bm25(nodes_fts, 0.0, ${SEARCH_FIELD_WEIGHTS.title}, ${SEARCH_FIELD_WEIGHTS.scopesText}, ${SEARCH_FIELD_WEIGHTS.invariantsText}, ${SEARCH_FIELD_WEIGHTS.l1Digest}, ${SEARCH_FIELD_WEIGHTS.bodyMarkdown})`;
  const sql = [
    "SELECT",
    "node_id,",
    `${bm25Expr} AS rank_value,`,
    "snippet(nodes_fts, 5, '', '', ' … ', 12) AS snippet_text",
    "FROM nodes_fts",
    `WHERE ${conditions.join(" AND ")}`,
    `ORDER BY ${bm25Expr} ASC`,
    "LIMIT ?",
  ].join(" ");

  const rows = database.prepare(sql).all(...parameters) as ReadonlyArray<SqlRow>;
  if (rows.length === 0) {
    return [];
  }

  const nodeIds = rows.map((row) => asString(row.node_id));
  const idPlaceholders = placeholders(nodeIds.length);
  const statusRows = database
    .prepare(`SELECT id, status, body_markdown FROM nodes WHERE id IN (${idPlaceholders})`)
    .all(...nodeIds) as ReadonlyArray<SqlRow>;
  const statusById = new Map<string, EpistemicStatus>();
  const bodyById = new Map<string, string>();
  for (const statusRow of statusRows) {
    const id = asString(statusRow.id);
    statusById.set(id, asString(statusRow.status) as EpistemicStatus);
    bodyById.set(id, asString(statusRow.body_markdown));
  }

  const inboundRows = database
    .prepare(
      `SELECT target_id, count(*) AS inbound_count FROM node_edges WHERE is_external_uri = 0 AND target_id IN (${idPlaceholders}) GROUP BY target_id`,
    )
    .all(...nodeIds) as ReadonlyArray<SqlRow>;
  const inboundCountById = new Map<string, number>();
  for (const inboundRow of inboundRows) {
    inboundCountById.set(asString(inboundRow.target_id), asNumber(inboundRow.inbound_count));
  }

  const ranked = rows.map((row) => {
    const nodeId = asString(row.node_id);
    const rank = asNumber(row.rank_value);
    const rawBm25 = rank < 0 ? -rank : Number.MIN_VALUE;
    const status = statusById.get(nodeId) ?? "exploratory";
    const authorityMultiplier = SEARCH_AUTHORITY_MULTIPLIERS[status] ?? 1.0;
    const inboundBonus = computeInboundHubBonus(inboundCountById.get(nodeId) ?? 0);
    const lexicalScore = rawBm25 * authorityMultiplier * (1 + inboundBonus);
    const canonicalBody = bodyById.get(nodeId) ?? "";
    const snippet = needsMultilingualFtsProjection(canonicalBody)
      ? buildCleanCanonicalSnippet(canonicalBody, query.queryText)
      : asNullableString(row.snippet_text);
    return snippet !== null && snippet.length > 0
      ? { nodeId, lexicalScore, snippet }
      : { nodeId, lexicalScore };
  });

  ranked.sort((left, right) => {
    if (right.lexicalScore !== left.lexicalScore) {
      return right.lexicalScore - left.lexicalScore;
    }
    return left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0;
  });

  return ranked.slice(0, limit);
}

/**
 * Resolves the active successor node ID for a `superseded` node by walking `supersedes` edges
 * (guarded against cycles). Returns `null` when no active successor exists.
 */
function findActiveSuccessorId(database: DatabaseSync, supersededId: string): string | null {
  const visited = new Set<string>([supersededId]);
  const queue: string[] = [supersededId];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const rows = database
      .prepare(
        "SELECT e.source_id, n.status FROM node_edges e JOIN nodes n ON n.id = e.source_id WHERE e.verb = 'supersedes' AND e.target_id = ? ORDER BY e.source_id ASC",
      )
      .all(currentId) as ReadonlyArray<SqlRow>;
    for (const row of rows) {
      const candidateId = asString(row.source_id);
      const status = asString(row.status) as EpistemicStatus;
      if (visited.has(candidateId)) {
        continue;
      }
      visited.add(candidateId);
      if (status !== "archived" && status !== "superseded") {
        return candidateId;
      }
      if (status === "superseded") {
        queue.push(candidateId);
      }
    }
  }
  return null;
}

/** Reads one `index_meta.value`, treating a missing key as `null`. */
function readIndexMetaValue(database: DatabaseSync, key: string): string | null {
  const row = database
    .prepare("SELECT value FROM index_meta WHERE key = ?")
    .get(key) as { readonly value?: unknown } | undefined;
  return typeof row?.value === "string" ? row.value : null;
}

/**
 * `true` when `index_meta` already describes exactly this snapshot (`D012`, `WOS-81`).
 *
 * Both the locked `computeVaultSnapshotDigest` value **and** the node count must match, so an
 * index written by an older `WOS-78`-era store (digest present, count absent) or a digest that
 * drifted from a partially applied snapshot can never be mistaken for a current one.
 */
function isIndexSnapshotCurrent(
  database: DatabaseSync,
  snapshot: VaultSnapshot,
  snapshotDigest: string,
): boolean {
  if (readIndexMetaValue(database, "snapshot_digest") !== snapshotDigest) {
    return false;
  }
  if (readIndexMetaValue(database, FTS_PROJECTION_VERSION_META_KEY) !== FTS_PROJECTION_VERSION) {
    return false;
  }
  const storedNodeCount = readIndexMetaValue(database, "node_count");
  if (storedNodeCount === null) {
    return false;
  }
  const parsedNodeCount = Number(storedNodeCount);
  return Number.isInteger(parsedNodeCount) && parsedNodeCount === snapshot.nodes.length;
}

/**
 * Builds the summary for a skipped rebuild without writing anything (`WOS-81`).
 *
 * Every digest is already warm, so `reusedDigests` is the full node count; the edge and wikilink
 * totals are read back from the untouched tables so a caller's log stays truthful on this path.
 */
function summarizeUnchangedIndex(
  database: DatabaseSync,
  snapshot: VaultSnapshot,
  snapshotDigest: string,
): Omit<IndexRebuildSummary, "durationMs"> {
  const edgeRow = database
    .prepare("SELECT count(*) AS row_count FROM node_edges")
    .get() as { readonly row_count?: unknown } | undefined;
  const wikilinkRow = database
    .prepare("SELECT count(*) AS row_count FROM node_wikilinks")
    .get() as { readonly row_count?: unknown } | undefined;

  return {
    workspaceId: snapshot.manifest.workspace.id,
    sourceRef: snapshot.sourceRef,
    commitSha: snapshot.commitSha,
    totalNodes: snapshot.nodes.length,
    inheritedNodes: snapshot.nodes.filter((node) => node.provenance.inherited).length,
    reusedDigests: snapshot.nodes.length,
    computedDigests: 0,
    edgeCount: Number(edgeRow?.row_count ?? 0),
    wikilinkCount: Number(wikilinkRow?.row_count ?? 0),
    skippedUnchanged: true,
    snapshotDigest,
  };
}

function createIndexStoreWithClose(
  database: DatabaseSync,
  closeBacking: () => void,
): IndexStore {
  // Derived index files are self-healing: re-applying the locked v1 DDL is idempotent and keeps
  // a raw `DatabaseSync` handed to `createIndexStore` usable without a separate bootstrap step.
  database.exec(getSidecarBootstrapSql("index.sqlite"));

  let closed = false;
  let glossarySynonyms: GlossarySynonymMap | null = null;

  const ensureGlossarySynonyms = (): GlossarySynonymMap => {
    if (glossarySynonyms === null) {
      glossarySynonyms = loadGlossarySynonymMapFromDb(database);
    }
    return glossarySynonyms;
  };

  return {
    database,

    rebuildFromSnapshot(
      snapshot: VaultSnapshot,
      options?: IndexRebuildOptions,
    ): IndexRebuildSummary {
      const startedAt = Date.now();
      const rebuiltAt = new Date().toISOString();
      const snapshotDigest = computeVaultSnapshotDigest(snapshot);

      // `D012` / `WOS-81`: an unchanged snapshot means the on-disk index is already byte-identical
      // to what a full rebuild would produce, so skip every destructive DELETE/INSERT + FTS5 write.
      if (
        options?.forceRebuild !== true &&
        isIndexSnapshotCurrent(database, snapshot, snapshotDigest)
      ) {
        glossarySynonyms = buildGlossarySynonymMap(
          snapshot.nodes,
          MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
        );
        return {
          ...summarizeUnchangedIndex(database, snapshot, snapshotDigest),
          durationMs: Math.max(0, Date.now() - startedAt),
        };
      }

      const partial = withTransaction(
        database,
        (): Omit<IndexRebuildSummary, "durationMs"> => {
          // 1. Read the content-addressed digest cache before touching graph tables.
          const warmRows = database
            .prepare(`SELECT ${DIGEST_COLUMNS} FROM node_digests`)
            .all() as ReadonlyArray<SqlRow>;
          const warmDigests = new Map<string, NodeDigestRecord>();
          for (const row of warmRows) {
            const record = toDigestRecord(row);
            warmDigests.set(digestKey(record.nodeId, record.contentSha256), record);
          }

          // 2. Plan digests: reuse warm `(node_id, content_sha256)` rows unchanged (any
          //    generator), compute the rest deterministically with one rebuild timestamp.
          const currentKeys = new Set<string>();
          const plannedDigests: NodeDigestRecord[] = [];
          const computedRows: NodeDigestRecord[] = [];
          let reusedDigests = 0;
          let computedDigests = 0;
          for (const node of snapshot.nodes) {
            const contentSha256 = node.provenance.contentSha256;
            const key = digestKey(node.id, contentSha256);
            currentKeys.add(key);
            const warm = warmDigests.get(key);
            if (warm !== undefined) {
              reusedDigests += 1;
              plannedDigests.push(warm);
              continue;
            }
            const computed = createNodeDigestRecord(node, rebuiltAt);
            computedRows.push(computed);
            plannedDigests.push(computed);
            computedDigests += 1;
          }

          // 3. Garbage-collect digest rows whose `(node_id, content_sha256)` pair is no longer
          //    current; warm rows stay byte-identical (created_at/generator preserved).
          const deleteDigest = database.prepare(
            "DELETE FROM node_digests WHERE node_id = ? AND content_sha256 = ?",
          );
          for (const row of warmRows) {
            const nodeId = asString(row.node_id);
            const contentSha256 = asString(row.content_sha256);
            if (!currentKeys.has(digestKey(nodeId, contentSha256))) {
              deleteDigest.run(nodeId, contentSha256);
            }
          }

          const insertDigest = database.prepare(
            `INSERT INTO node_digests (${DIGEST_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const record of computedRows) {
            insertDigest.run(
              record.nodeId,
              record.contentSha256,
              record.l0Signature,
              record.l1Digest,
              record.l0Tokens,
              record.l1Tokens,
              record.l2Tokens,
              record.generator,
              record.createdAt,
            );
          }

          // 4. Clear the derived graph in foreign-key-safe order (children before parents).
          database.exec("DELETE FROM node_wikilinks");
          database.exec("DELETE FROM node_edges");
          database.exec("DELETE FROM node_scopes");
          database.exec("DELETE FROM nodes_fts");
          database.exec("DELETE FROM nodes");

          const insertNode = database.prepare(
            `INSERT INTO nodes (${NODE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );
          const insertScope = database.prepare(
            "INSERT OR IGNORE INTO node_scopes (node_id, selector, namespace, pattern) VALUES (?, ?, ?, ?)",
          );
          const insertEdge = database.prepare(
            "INSERT OR IGNORE INTO node_edges (source_id, verb, target_id, is_external_uri, ordinal) VALUES (?, ?, ?, ?, ?)",
          );
          const insertWikilink = database.prepare(
            "INSERT OR IGNORE INTO node_wikilinks (source_id, target_id, ordinal) VALUES (?, ?, ?)",
          );
          const insertFts = database.prepare(
            "INSERT INTO nodes_fts (node_id, title, scopes_text, invariants_text, l1_digest, body_markdown) VALUES (?, ?, ?, ?, ?, ?)",
          );

          let edgeCount = 0;
          let wikilinkCount = 0;

          for (let index = 0; index < snapshot.nodes.length; index += 1) {
            const node = snapshot.nodes[index];
            const digest = plannedDigests[index];

            insertNode.run(
              node.id,
              node.provenance.workspaceId,
              node.provenance.vaultRole,
              node.provenance.inherited ? 1 : 0,
              node.provenance.originKind ?? null,
              node.provenance.originWorkspaceId ?? null,
              node.provenance.originWorkspaceName ?? null,
              node.provenance.relativePath,
              node.provenance.sourceRef,
              node.provenance.commitSha,
              node.provenance.blobSha,
              node.provenance.contentSha256,
              node.type,
              node.status,
              node.delivery ?? null,
              node.needsReview === true ? 1 : 0,
              node.title,
              node.navTitle ?? null,
              node.topic ?? null,
              JSON.stringify(node.owners),
              JSON.stringify(node.invariants),
              node.body,
              node.rawMarkdown,
              rebuiltAt,
            );

            for (const selector of node.scopes) {
              const parsed = parseScopeSelector(selector);
              if (parsed === null) {
                continue;
              }
              insertScope.run(node.id, parsed.raw, parsed.namespace, parsed.pattern);
            }

            for (const verb of LINK_VERBS) {
              const targets = node.links[verb] ?? [];
              for (let ordinal = 0; ordinal < targets.length; ordinal += 1) {
                const targetId = targets[ordinal];
                const result = insertEdge.run(
                  node.id,
                  verb,
                  targetId,
                  isExternalWorkRefUri(targetId) ? 1 : 0,
                  ordinal,
                );
                edgeCount += Number(result.changes);
              }
            }

            for (let ordinal = 0; ordinal < node.wikilinks.length; ordinal += 1) {
              const result = insertWikilink.run(node.id, node.wikilinks[ordinal], ordinal);
              wikilinkCount += Number(result.changes);
            }

            insertFts.run(
              node.id,
              augmentMultilingualForFtsIndex(
                [node.title, node.navTitle, node.topic].filter(Boolean).join(" "),
              ),
              augmentMultilingualForFtsIndex(node.scopes.join(" ")),
              renderInvariantsText(node.invariants),
              augmentMultilingualForFtsIndex(digest.l1Digest),
              augmentMultilingualForFtsIndex(node.body),
            );
          }

          // 5. Record the rebuild provenance in `index_meta`.
          const upsertMeta = database.prepare(
            "INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          );
          upsertMeta.run("workspace_id", snapshot.manifest.workspace.id);
          upsertMeta.run("source_ref", snapshot.sourceRef);
          upsertMeta.run("commit_sha", snapshot.commitSha ?? "");
          upsertMeta.run("rebuilt_at", rebuiltAt);
          // `D012` / `WOS-81`: the digest + node count are the skip gate for the next rebuild.
          upsertMeta.run("snapshot_digest", snapshotDigest);
          upsertMeta.run("node_count", String(snapshot.nodes.length));
          upsertMeta.run(FTS_PROJECTION_VERSION_META_KEY, FTS_PROJECTION_VERSION);

          return {
            workspaceId: snapshot.manifest.workspace.id,
            sourceRef: snapshot.sourceRef,
            commitSha: snapshot.commitSha,
            totalNodes: snapshot.nodes.length,
            inheritedNodes: snapshot.nodes.filter((node) => node.provenance.inherited).length,
            reusedDigests,
            computedDigests,
            edgeCount,
            wikilinkCount,
            skippedUnchanged: false,
            snapshotDigest,
          };
        },
      );

      glossarySynonyms = buildGlossarySynonymMap(
        snapshot.nodes,
        MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
      );

      return {
        ...partial,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    },

    getNode(nodeId: string): WikiNode | null {
      const row = database
        .prepare(`SELECT ${NODE_COLUMNS} FROM nodes WHERE id = ?`)
        .get(nodeId) as SqlRow | undefined;
      return row === undefined ? null : buildNode(database, row);
    },

    listNodes(): readonly WikiNode[] {
      const rows = database
        .prepare(`SELECT ${NODE_COLUMNS} FROM nodes ORDER BY id ASC`)
        .all() as ReadonlyArray<SqlRow>;
      return rows.map((row) => buildNode(database, row));
    },

    getDigest(nodeId: string, contentSha256?: string): NodeDigestRecord | null {
      const row =
        contentSha256 === undefined
          ? (database
              .prepare(
                `SELECT ${DIGEST_COLUMNS} FROM node_digests WHERE node_id = ? ORDER BY created_at DESC, content_sha256 DESC LIMIT 1`,
              )
              .get(nodeId) as SqlRow | undefined)
          : (database
              .prepare(
                `SELECT ${DIGEST_COLUMNS} FROM node_digests WHERE node_id = ? AND content_sha256 = ? LIMIT 1`,
              )
              .get(nodeId, contentSha256) as SqlRow | undefined);
      return row === undefined ? null : toDigestRecord(row);
    },

    getOutboundEdges(sourceId: string, verbs?: readonly LinkVerb[]): readonly GraphEdgeRecord[] {
      if (verbs !== undefined && verbs.length === 0) {
        return [];
      }
      const conditions = ["source_id = ?"];
      const parameters: string[] = [sourceId];
      if (verbs !== undefined) {
        conditions.push(`verb IN (${placeholders(verbs.length)})`);
        parameters.push(...verbs);
      }
      const rows = database
        .prepare(
          `SELECT source_id, verb, target_id, is_external_uri, ordinal FROM node_edges WHERE ${conditions.join(
            " AND ",
          )} ORDER BY verb ASC, ordinal ASC, target_id ASC`,
        )
        .all(...parameters) as ReadonlyArray<SqlRow>;
      return rows.map(toEdgeRecord);
    },

    getInboundEdges(targetId: string, verbs?: readonly LinkVerb[]): readonly GraphEdgeRecord[] {
      if (verbs !== undefined && verbs.length === 0) {
        return [];
      }
      const conditions = ["target_id = ?"];
      const parameters: string[] = [targetId];
      if (verbs !== undefined) {
        conditions.push(`verb IN (${placeholders(verbs.length)})`);
        parameters.push(...verbs);
      }
      const rows = database
        .prepare(
          `SELECT source_id, verb, target_id, is_external_uri, ordinal FROM node_edges WHERE ${conditions.join(
            " AND ",
          )} ORDER BY verb ASC, ordinal ASC, source_id ASC`,
        )
        .all(...parameters) as ReadonlyArray<SqlRow>;
      return rows.map(toEdgeRecord);
    },

    getScopesForNamespace(namespace: ScopeNamespace): readonly NodeScopeRecord[] {
      const rows = database
        .prepare(
          "SELECT node_id, selector, namespace, pattern FROM node_scopes WHERE namespace = ? ORDER BY pattern ASC, node_id ASC",
        )
        .all(namespace) as ReadonlyArray<SqlRow>;
      return rows.map((row) => ({
        nodeId: asString(row.node_id),
        selector: asString(row.selector) as ScopeSelector,
        namespace: asString(row.namespace) as ScopeNamespace,
        pattern: asString(row.pattern),
      }));
    },

    searchFts(query: FtsSearchQuery): readonly FtsSearchHit[] {
      const limit = clampFtsLimit(query.limit);
      const matchPair = buildSearchMatchPair(query.queryText, ensureGlossarySynonyms());
      if (matchPair === null) {
        return [];
      }
      const andHits = executeFtsMatch(database, matchPair.andMatch, query, limit);
      if (andHits.length > 0) {
        return andHits;
      }
      if (matchPair.orMatch === null) {
        return [];
      }
      // Precision-first: retry content tokens with OR so partially-overlapping documents are
      // still discoverable without matching English stopwords like `and` or `the` everywhere.
      return executeFtsMatch(database, matchPair.orMatch, query, limit);
    },

    searchTombstones(query: FtsSearchQuery): readonly SearchTombstoneNotice[] {
      const matchPair = buildSearchMatchPair(query.queryText, ensureGlossarySynonyms());
      if (matchPair === null) {
        return [];
      }
      const limit = clampFtsLimit(query.limit);
      let supersededHits = executeFtsMatch(database, matchPair.andMatch, query, limit, {
        forceStatuses: ["superseded"],
      });
      if (supersededHits.length === 0 && matchPair.orMatch !== null) {
        supersededHits = executeFtsMatch(database, matchPair.orMatch, query, limit, {
          forceStatuses: ["superseded"],
        });
      }
      const tombstones: SearchTombstoneNotice[] = [];
      const seen = new Set<string>();
      for (const hit of supersededHits) {
        if (seen.has(hit.nodeId)) {
          continue;
        }
        const successorId = findActiveSuccessorId(database, hit.nodeId);
        if (successorId === null) {
          continue;
        }
        seen.add(hit.nodeId);
        tombstones.push({
          supersededNodeId: hit.nodeId,
          supersededByNodeId: successorId,
          notice: `TOMBSTONE: ${hit.nodeId} is superseded by ${successorId}`,
        });
      }
      return tombstones;
    },

    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      closeBacking();
    },
  };
}

/**
 * Wraps an already-open `node:sqlite` connection in an `IndexStore`, ensuring the locked v1
 * `index.sqlite` schema is present. `close()` is idempotent and closes the wrapped connection.
 */
export function createIndexStore(database: DatabaseSync): IndexStore {
  return createIndexStoreWithClose(database, () => database.close());
}

function openStoreFromHandle(handle: SidecarHandle): IndexStore {
  try {
    return createIndexStoreWithClose(handle.database, () => handle.close());
  } catch (error) {
    handle.close();
    throw error;
  }
}

/** Opens (bootstraps) a file-backed `.wikiwiz/index.sqlite` derived index store. */
export function openIndexStore(filePath: string): IndexStore {
  return openStoreFromHandle(openIndexSidecar(filePath));
}

/** Opens a disposable in-memory `index.sqlite` derived index store. */
export function openIndexStoreInMemory(): IndexStore {
  return openStoreFromHandle(openSidecarInMemory("index.sqlite"));
}
