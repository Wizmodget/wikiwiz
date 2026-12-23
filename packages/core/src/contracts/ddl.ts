/**
 * Programmatic SQLite v1 DDL Constants (`index.sqlite`, `staging.sqlite`, `telemetry.sqlite`).
 *
 * Mirrors `packages/core/src/contracts/schema.sql` and `wiki/specs/spec-sqlite-ddl-v1.md`
 * byte-for-byte so bundled/dist runtimes never suffer missing-asset `ENOENT` failures.
 * Verified by `contracts.test.ts`.
 */

import type { SidecarName } from "./storage.js";

export const SQLITE_SCHEMA_VERSION = 1 as const;

export const SCHEMA_HEADER_COMMENT = [
  "-- WikiWiz SQLite Sidecar Schemas (v1)",
  "-- Canonical mirror of `wiki/specs/spec-sqlite-ddl-v1.md`.",
  "-- Compatible with Node.js `node:sqlite` (`DatabaseSync`, SQLite >= 3.45 with FTS5 + JSON).",
].join("\n");

export const SIDECAR_PRAGMAS_SQL = `PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA user_version = 1;`;

export const INDEX_SQLITE_DDL = `CREATE TABLE IF NOT EXISTS index_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  vault_role TEXT NOT NULL CHECK (vault_role IN ('org-root', 'product-workspace')),
  inherited INTEGER NOT NULL DEFAULT 0 CHECK (inherited IN (0, 1)),
  origin_kind TEXT CHECK (origin_kind IS NULL OR origin_kind IN ('local', 'inherited-parent', 'peer-workspace')),
  origin_workspace_id TEXT,
  origin_workspace_name TEXT,
  relative_path TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  commit_sha TEXT,
  blob_sha TEXT,
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  type TEXT NOT NULL CHECK (type IN (
    'note', 'vision', 'persona', 'problem', 'evidence', 'non-goal',
    'strategic-bet', 'decision', 'metric', 'principle', 'spec',
    'architecture', 'playbook', 'glossary', 'killed-approach',
    'landmine', 'env-fact', 'work-ref'
  )),
  status TEXT NOT NULL CHECK (status IN (
    'exploratory', 'hypothesis', 'active-truth',
    'ratified-decision', 'superseded', 'archived'
  )),
  delivery TEXT CHECK (delivery IS NULL OR delivery IN (
    'planned', 'in-progress', 'shipped', 'retired'
  )),
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  title TEXT NOT NULL,
  nav_title TEXT CHECK (nav_title IS NULL OR (length(trim(nav_title)) > 0 AND length(nav_title) <= 42)),
  topic TEXT CHECK (topic IS NULL OR (length(trim(topic)) > 0 AND length(topic) <= 64)),
  owners_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(owners_json)),
  invariants_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(invariants_json)),
  body_markdown TEXT NOT NULL,
  raw_markdown TEXT NOT NULL,
  indexed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nodes_status_type ON nodes (status, type);
CREATE INDEX IF NOT EXISTS idx_nodes_delivery ON nodes (delivery) WHERE delivery IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_nodes_needs_review ON nodes (needs_review) WHERE needs_review = 1;
CREATE INDEX IF NOT EXISTS idx_nodes_content_sha256 ON nodes (content_sha256);

CREATE TABLE IF NOT EXISTS node_scopes (
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  selector TEXT NOT NULL,
  namespace TEXT NOT NULL CHECK (namespace IN (
    'path', 'gate', 'domain', 'surface', 'channel', 'persona'
  )),
  pattern TEXT NOT NULL,
  PRIMARY KEY (node_id, selector)
);

CREATE INDEX IF NOT EXISTS idx_node_scopes_namespace_pattern ON node_scopes (namespace, pattern);
CREATE INDEX IF NOT EXISTS idx_node_scopes_selector ON node_scopes (selector);

CREATE TABLE IF NOT EXISTS node_edges (
  source_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  verb TEXT NOT NULL CHECK (verb IN (
    'derives-from', 'addresses', 'constrains', 'supports',
    'challenges', 'supersedes', 'contradicts', 'tracked-by'
  )),
  target_id TEXT NOT NULL,
  is_external_uri INTEGER NOT NULL DEFAULT 0 CHECK (is_external_uri IN (0, 1)),
  ordinal INTEGER NOT NULL DEFAULT 0 CHECK (ordinal >= 0),
  PRIMARY KEY (source_id, verb, target_id)
);

CREATE INDEX IF NOT EXISTS idx_node_edges_target_verb ON node_edges (target_id, verb);
CREATE INDEX IF NOT EXISTS idx_node_edges_verb_source ON node_edges (verb, source_id);

CREATE TABLE IF NOT EXISTS node_wikilinks (
  source_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL DEFAULT 0 CHECK (ordinal >= 0),
  PRIMARY KEY (source_id, target_id)
);

CREATE INDEX IF NOT EXISTS idx_node_wikilinks_target ON node_wikilinks (target_id);

CREATE TABLE IF NOT EXISTS node_digests (
  node_id TEXT NOT NULL,
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  l0_signature TEXT NOT NULL,
  l1_digest TEXT NOT NULL,
  l0_tokens INTEGER NOT NULL CHECK (l0_tokens >= 0),
  l1_tokens INTEGER NOT NULL CHECK (l1_tokens >= 0),
  l2_tokens INTEGER NOT NULL CHECK (l2_tokens >= 0),
  generator TEXT NOT NULL DEFAULT 'deterministic-v1' CHECK (generator IN ('deterministic-v1', 'economy-model')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (node_id, content_sha256)
);

CREATE INDEX IF NOT EXISTS idx_node_digests_sha256 ON node_digests (content_sha256);

CREATE TABLE IF NOT EXISTS node_embeddings (
  node_id TEXT NOT NULL,
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  model_id TEXT NOT NULL,
  dimensions INTEGER NOT NULL CHECK (dimensions > 0),
  vector_f32 BLOB NOT NULL CHECK (octet_length(vector_f32) = dimensions * 4),
  created_at TEXT NOT NULL,
  PRIMARY KEY (node_id, content_sha256, model_id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
  node_id UNINDEXED,
  title,
  scopes_text,
  invariants_text,
  l1_digest,
  body_markdown,
  tokenize = 'porter unicode61'
);`;

export const STAGING_SQLITE_DDL = `CREATE TABLE IF NOT EXISTS staging_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proposals (
  proposal_id TEXT PRIMARY KEY NOT NULL,
  fingerprint_sha256 TEXT NOT NULL CHECK (length(fingerprint_sha256) = 64),
  operation TEXT NOT NULL CHECK (operation IN (
    'create-node', 'patch-node', 'supersede-node', 'flag-needs-review', 'archive-node'
  )),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'accepted', 'edited-and-accepted', 'rejected', 'superseded'
  )),
  target_node_id TEXT NOT NULL,
  supersedes_node_id TEXT,
  candidate_node_type TEXT NOT NULL CHECK (candidate_node_type IN (
    'note', 'vision', 'persona', 'problem', 'evidence', 'non-goal',
    'strategic-bet', 'decision', 'metric', 'principle', 'spec',
    'architecture', 'playbook', 'glossary', 'killed-approach',
    'landmine', 'env-fact', 'work-ref'
  )),
  candidate_epistemic_status TEXT NOT NULL CHECK (candidate_epistemic_status IN (
    'exploratory', 'hypothesis', 'active-truth',
    'ratified-decision', 'superseded', 'archived'
  )),
  target_relative_path TEXT NOT NULL,
  base_content_sha256 TEXT CHECK (base_content_sha256 IS NULL OR length(base_content_sha256) = 64),
  base_markdown TEXT,
  proposed_markdown TEXT NOT NULL,
  structured_patch_json TEXT CHECK (structured_patch_json IS NULL OR json_valid(structured_patch_json)),
  rationale TEXT NOT NULL,
  producer_id TEXT NOT NULL,
  model_tier TEXT NOT NULL CHECK (model_tier IN ('frontier', 'economy', 'human')),
  confidence REAL CHECK (confidence IS NULL OR (confidence >= 0.0 AND confidence <= 1.0)),
  scopes_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(scopes_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_at TEXT,
  reviewed_by TEXT,
  review_note TEXT,
  applied_commit_sha TEXT
);

CREATE INDEX IF NOT EXISTS idx_proposals_status_created ON proposals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proposals_target_node ON proposals (target_node_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_proposals_fingerprint_pending
  ON proposals (fingerprint_sha256) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS proposal_provenance_refs (
  proposal_id TEXT NOT NULL REFERENCES proposals(proposal_id) ON DELETE CASCADE,
  ref_uri TEXT NOT NULL,
  ref_kind TEXT NOT NULL CHECK (ref_kind IN (
    'work-ref', 'git-commit', 'dsh-session', 'wiki-node', 'file-path', 'escalation-comment'
  )),
  excerpt TEXT,
  PRIMARY KEY (proposal_id, ref_uri)
);

CREATE INDEX IF NOT EXISTS idx_proposal_provenance_uri ON proposal_provenance_refs (ref_uri);`;

export const TELEMETRY_SQLITE_DDL = `CREATE TABLE IF NOT EXISTS telemetry_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS compile_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  caller_id TEXT,
  work_ref TEXT,
  audience_posture TEXT NOT NULL CHECK (audience_posture IN ('builder', 'critic', 'external-claims')),
  source_ref TEXT NOT NULL,
  commit_sha TEXT,
  requested_scopes_json TEXT NOT NULL CHECK (json_valid(requested_scopes_json)),
  query_text TEXT,
  token_budget INTEGER NOT NULL CHECK (token_budget > 0),
  tokens_used INTEGER NOT NULL CHECK (tokens_used >= 0),
  included_node_ids_json TEXT NOT NULL CHECK (json_valid(included_node_ids_json)),
  tombstone_count INTEGER NOT NULL DEFAULT 0 CHECK (tombstone_count >= 0),
  governing_hit_count INTEGER NOT NULL DEFAULT 0 CHECK (governing_hit_count >= 0),
  duration_ms REAL NOT NULL CHECK (duration_ms >= 0.0),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_compile_events_created ON compile_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_compile_events_work_ref ON compile_events (work_ref) WHERE work_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS context_misses (
  miss_id TEXT PRIMARY KEY NOT NULL,
  compile_event_id TEXT REFERENCES compile_events(event_id) ON DELETE SET NULL,
  workspace_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'zero-governing-nodes', 'needs-frontier-escalation', 'unmatched-scope-selector'
  )),
  requested_scopes_json TEXT NOT NULL CHECK (json_valid(requested_scopes_json)),
  query_text TEXT,
  work_ref TEXT,
  model_tier TEXT CHECK (model_tier IS NULL OR model_tier IN ('frontier', 'economy')),
  escalation_summary TEXT,
  resolved_by_node_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_context_misses_reason_created ON context_misses (reason, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_context_misses_unresolved
  ON context_misses (created_at DESC) WHERE resolved_by_node_id IS NULL;

CREATE TABLE IF NOT EXISTS proposal_review_events (
  review_id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  producer_id TEXT NOT NULL,
  producer_model_tier TEXT NOT NULL CHECK (producer_model_tier IN ('frontier', 'economy', 'human')),
  operation TEXT NOT NULL CHECK (operation IN (
    'create-node', 'patch-node', 'supersede-node', 'flag-needs-review', 'archive-node'
  )),
  candidate_node_type TEXT NOT NULL CHECK (candidate_node_type IN (
    'note', 'vision', 'persona', 'problem', 'evidence', 'non-goal',
    'strategic-bet', 'decision', 'metric', 'principle', 'spec',
    'architecture', 'playbook', 'glossary', 'killed-approach',
    'landmine', 'env-fact', 'work-ref'
  )),
  target_node_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('accept', 'edit-and-ratify', 'reject')),
  reason TEXT,
  edit_distance_chars INTEGER NOT NULL DEFAULT 0 CHECK (edit_distance_chars >= 0),
  reviewer TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_proposal_reviews_decision_created ON proposal_review_events (decision, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proposal_reviews_producer ON proposal_review_events (producer_id, decision);

CREATE TABLE IF NOT EXISTS metabolism_watermarks (
  workspace_id TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('daily-harvester', 'weekly-gardener')),
  last_window_until TEXT NOT NULL,
  last_commit_sha TEXT,
  last_session_mtime_ms INTEGER CHECK (last_session_mtime_ms IS NULL OR last_session_mtime_ms >= 0),
  last_run_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, cadence)
);

CREATE TABLE IF NOT EXISTS metabolism_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('daily-harvester', 'weekly-gardener')),
  model_tier TEXT NOT NULL CHECK (model_tier IN ('frontier', 'economy')),
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  window_since TEXT,
  window_until TEXT NOT NULL,
  source_commit_sha TEXT,
  sessions_scanned INTEGER NOT NULL DEFAULT 0 CHECK (sessions_scanned >= 0),
  commits_scanned INTEGER NOT NULL DEFAULT 0 CHECK (commits_scanned >= 0),
  receipts_scanned INTEGER NOT NULL DEFAULT 0 CHECK (receipts_scanned >= 0),
  proposals_submitted INTEGER NOT NULL DEFAULT 0 CHECK (proposals_submitted >= 0),
  proposals_coalesced INTEGER NOT NULL DEFAULT 0 CHECK (proposals_coalesced >= 0),
  findings_quarantined INTEGER NOT NULL DEFAULT 0 CHECK (findings_quarantined >= 0),
  summary_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(summary_json)),
  error_message TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_metabolism_runs_cadence_started
  ON metabolism_runs (workspace_id, cadence, started_at DESC);`;

/**
 * Sprint 15 (`D018` / `D019`, `WOS-132`) durable Undo & `Recent changes` table hosted inside the
 * operational `staging.sqlite` sidecar (never dropped on derived-index rebuilds).
 *
 * Kept as a dedicated additive constant so `STAGING_SQLITE_DDL` stays byte-identical to the four
 * locked SQL blocks in `wiki/specs/spec-sqlite-ddl-v1.md`, while `COMBINED_SCHEMA_SQL` (mirrored in
 * `schema.sql`) and `getSidecarBootstrapSql("staging.sqlite")` include it automatically.
 */
export const RECENT_CHANGES_SQLITE_DDL = `CREATE TABLE IF NOT EXISTS recent_changes (
  change_id TEXT PRIMARY KEY NOT NULL,
  node_id TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('scratch', 'auto-saved', 'inbox')),
  category TEXT CHECK (category IS NULL OR category IN (
    'housekeeping', 'factual-operational', 'verified-runtime-traps',
    'user-directed-chat', 'core-governance'
  )),
  summary TEXT NOT NULL,
  before_markdown TEXT,
  after_markdown TEXT,
  git_commit_sha TEXT,
  undone_at TEXT,
  created_at TEXT NOT NULL,
  origin TEXT CHECK (origin IS NULL OR origin IN (
    'auto-saved', 'from-chat', 'your-edit', 'inbox-approved', 'sync-stash'
  )),
  node_title TEXT,
  user_directed_quote TEXT,
  transcript_verified INTEGER CHECK (transcript_verified IS NULL OR transcript_verified IN (0, 1)),
  proposal_id TEXT,
  sweep_run_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_recent_changes_created ON recent_changes (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_recent_changes_node ON recent_changes (node_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_recent_changes_active ON recent_changes (created_at DESC) WHERE undone_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_recent_changes_sweep_run_id ON recent_changes (sweep_run_id, created_at DESC);`;

/**
 * Additive idempotent SQLite migration adding `sweep_run_id` onto pre-Sprint-19 `recent_changes`
 * tables (`D018` / `D019` / `D023`, `WOS-201` / `WOS-206`).
 */
export const RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL =
  "ALTER TABLE recent_changes ADD COLUMN sweep_run_id TEXT;" as const;

/**
 * Supporting index DDL paired with `RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL` for whole-sweep Undo.
 */
export const RECENT_CHANGES_SWEEP_RUN_ID_INDEX_SQL =
  "CREATE INDEX IF NOT EXISTS idx_recent_changes_sweep_run_id ON recent_changes (sweep_run_id, created_at DESC);" as const;

export const COMBINED_SCHEMA_SQL = `${SCHEMA_HEADER_COMMENT}

-- @sidecar: common-pragmas
${SIDECAR_PRAGMAS_SQL}

-- @sidecar: index.sqlite
${INDEX_SQLITE_DDL}

-- @sidecar: staging.sqlite
${STAGING_SQLITE_DDL}

-- @sidecar: telemetry.sqlite
${TELEMETRY_SQLITE_DDL}

-- @extension: staging.sqlite/recent_changes
${RECENT_CHANGES_SQLITE_DDL}
`;

/**
 * Returns the complete bootstrap SQL (pragmas + sidecar DDL) for a given sidecar store.
 */
export function getSidecarBootstrapSql(sidecar: SidecarName): string {
  switch (sidecar) {
    case "index.sqlite":
      return `${SIDECAR_PRAGMAS_SQL}\n\n${INDEX_SQLITE_DDL}\n`;
    case "staging.sqlite":
      return `${SIDECAR_PRAGMAS_SQL}\n\n${STAGING_SQLITE_DDL}\n\n${RECENT_CHANGES_SQLITE_DDL}\n`;
    case "telemetry.sqlite":
      return `${SIDECAR_PRAGMAS_SQL}\n\n${TELEMETRY_SQLITE_DDL}\n`;
  }
}
