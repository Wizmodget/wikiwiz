/**
 * Disposable SQLite Sidecar Bootstrap, Schema Versioning & Connection Handling.
 *
 * Implements `wiki/specs/spec-sqlite-ddl-v1.md` §1:
 * - Every sidecar connection applies `SIDECAR_PRAGMAS_SQL` (`WAL`, `NORMAL`, foreign keys,
 *   busy timeout, `PRAGMA user_version = 1`) plus the locked v1 DDL for its sidecar.
 * - `.wikiwiz/index.sqlite` is purely derived from Git (`D001`): a `PRAGMA user_version`
 *   mismatch, a corrupt database file, or a structurally incomplete schema drops all
 *   objects and rebuilds v1 cleanly.
 * - `.wikiwiz/staging.sqlite` / `.wikiwiz/telemetry.sqlite` hold local operational state:
 *   fresh files (`user_version = 0`) initialize v1 idempotently, while an unknown *newer*
 *   schema version fails loudly rather than silently discarding unratified proposals or
 *   telemetry receipts.
 *
 * All SQL literals are single-quoted (`node:sqlite` compiles SQLite with `DQS=0`).
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL,
  SQLITE_SCHEMA_VERSION,
  getSidecarBootstrapSql,
} from "../contracts/ddl.js";
import type { SidecarName } from "../contracts/storage.js";

/** Minimum Node.js version that ships built-in `node:sqlite` (`DatabaseSync`) with FTS5 enabled. */
export const MIN_NODE_SQLITE_VERSION = "22.16.0";

/** Official Node.js download URL surfaced when a runtime lacks `node:sqlite` or FTS5. */
export const NODE_DOWNLOAD_URL = "https://nodejs.org/en/download" as const;

const MIN_NODE_SQLITE_MAJOR = 22;
const MIN_NODE_SQLITE_MINOR = 16;
const MISSING_FTS5_PATTERN = /no such module:\s*fts5/iu;
const FTS5_PROBE_SQL = "CREATE VIRTUAL TABLE _wikiwiz_fts5_probe USING fts5(x)";

/**
 * Self-contained `node -e` snippet that probes a Node.js executable for `node:sqlite` + FTS5 and
 * emits a single JSON object `{ version, ok, reason? }` to stdout (exit `0` when usable, `1` when
 * missing `node:sqlite` or FTS5).
 */
export const NODE_SQLITE_PROBE_SCRIPT = [
  'const version = process.versions.node ?? "";',
  "try {",
  '  const { DatabaseSync } = require("node:sqlite");',
  '  const db = new DatabaseSync(":memory:");',
  `  try { db.exec(${JSON.stringify(FTS5_PROBE_SQL)}); } finally { db.close(); }`,
  "  process.stdout.write(JSON.stringify({ version, ok: true }));",
  "} catch (error) {",
  "  const reason = error && error.message ? String(error.message) : String(error);",
  "  process.stdout.write(JSON.stringify({ version, ok: false, reason }));",
  "  process.exitCode = 1;",
  "}",
].join(" ");

/** Returns `true` when `raw` represents Node.js `>= 22.16.0`. */
export function isSupportedNodeSqliteVersion(raw: string): boolean {
  const match = /^\s*v?(\d+)\.(\d+)(?:\.(\d+))?/u.exec(raw);
  if (match === null) {
    return false;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) {
    return false;
  }
  return (
    major > MIN_NODE_SQLITE_MAJOR ||
    (major === MIN_NODE_SQLITE_MAJOR && minor >= MIN_NODE_SQLITE_MINOR)
  );
}

function isMissingFts5Error(error: unknown): boolean {
  return MISSING_FTS5_PATTERN.test(describeError(error));
}

function assertDatabaseSupportsFts5(DatabaseSyncCtor: DatabaseSyncConstructor): void {
  const probe = new DatabaseSyncCtor(":memory:");
  try {
    probe.exec(FTS5_PROBE_SQL);
  } catch (error) {
    throw new NodeSqliteUnavailableError(error);
  } finally {
    try {
      probe.close();
    } catch {
      // Ignore cleanup failures on the ephemeral in-memory probe database.
    }
  }
}

/**
 * Thrown when `@wikiwiz/core` attempts to open a `.wikiwiz/*.sqlite` sidecar inside a JavaScript
 * runtime that does not provide Node.js `>= 22.16.0` `node:sqlite` with FTS5 (for example, a
 * Code-OSS extension host running an older embedded Electron runtime or Node `22.5–22.15`).
 */
export class NodeSqliteUnavailableError extends Error {
  readonly code = "ERR_NODE_SQLITE_UNAVAILABLE" as const;

  constructor(cause?: unknown) {
    const detail = cause instanceof Error ? cause.message : cause === undefined ? "" : String(cause);
    super(
      `[wikiwiz] node:sqlite with FTS5 is unavailable in this runtime (${process.versions.node ?? "unknown"}). ` +
        `WikiWiz requires Node.js >= ${MIN_NODE_SQLITE_VERSION}. ` +
        `Download Node.js at ${NODE_DOWNLOAD_URL}.` +
        (detail.length > 0 ? ` (${detail})` : ""),
      cause !== undefined ? { cause } : undefined,
    );
    this.name = "NodeSqliteUnavailableError";
  }
}

type DatabaseSyncConstructor = new (location: string) => DatabaseSync;

const NODE_SQLITE_BUILTIN = "node:sqlite";
let sidecarRequire: NodeJS.Require | null = null;

function getSidecarRequire(): NodeJS.Require {
  if (sidecarRequire === null) {
    sidecarRequire = createRequire(import.meta.url);
  }
  return sidecarRequire;
}

/**
 * Lazily resolves `DatabaseSync` from the built-in `node:sqlite` module.
 *
 * Deferring the lookup out of module evaluation guarantees that bundles embedding `@wikiwiz/core`
 * (such as `@wikiwiz/vscode`'s `dist/extension.cjs`) load cleanly on older Code-OSS Electron hosts
 * so the extension can route RPC traffic through an external Node.js `>= 22.5.0` worker instead of
 * crashing before `activate()` runs (`WOS-95`).
 */
export function loadDatabaseSync(): DatabaseSyncConstructor {
  try {
    const loaded = getSidecarRequire()(NODE_SQLITE_BUILTIN) as {
      readonly DatabaseSync?: DatabaseSyncConstructor;
    };
    if (typeof loaded?.DatabaseSync !== "function") {
      throw new Error("node:sqlite did not export DatabaseSync");
    }
    return loaded.DatabaseSync;
  } catch (error) {
    throw new NodeSqliteUnavailableError(error);
  }
}

/**
 * Returns `true` when the current JavaScript runtime provides `node:sqlite` (`DatabaseSync`) with
 * FTS5 enabled, `false` on older runtimes (such as Electron builds embedding Node.js `< 22.16.0`
 * or custom SQLite builds compiled without FTS5).
 */
export function isNodeSqliteAvailable(): boolean {
  try {
    const DatabaseSyncCtor = loadDatabaseSync();
    assertDatabaseSupportsFts5(DatabaseSyncCtor);
    return true;
  } catch {
    return false;
  }
}

export interface SidecarOpenOptions {
  /**
   * Drop and recreate every sidecar object when `PRAGMA user_version` is neither `0`
   * (fresh file) nor `SQLITE_SCHEMA_VERSION`.
   *
   * Defaults to `true` for the derived `index.sqlite` and to `false` for the
   * operational staging/telemetry stores (local state is preserved or fails loudly).
   */
  readonly rebuildOnVersionMismatch?: boolean;
  /**
   * Delete and recreate the database file when SQLite reports file-level corruption.
   * Defaults to `true` for the derived `index.sqlite`, `false` otherwise.
   */
  readonly rebuildOnCorruption?: boolean;
}

export interface SidecarHandle {
  readonly name: SidecarName;
  /** Absolute path for on-disk sidecars; `":memory:"` for in-memory connections. */
  readonly filePath: string;
  readonly database: DatabaseSync;
  readonly inMemory: boolean;
  /** Idempotent close of the underlying `DatabaseSync` connection. */
  close(): void;
}

/**
 * Sidecar objects in dependency-safe drop order (children before parents; FTS5 virtual
 * table before the plain tables its shadow tables would otherwise outlive).
 */
const SIDECAR_OBJECTS: Readonly<Record<SidecarName, readonly string[]>> = {
  "index.sqlite": [
    "nodes_fts",
    "node_embeddings",
    "node_digests",
    "node_wikilinks",
    "node_edges",
    "node_scopes",
    "nodes",
    "index_meta",
  ],
  "staging.sqlite": ["recent_changes", "proposal_provenance_refs", "proposals", "staging_meta"],
  "telemetry.sqlite": [
    "metabolism_runs",
    "metabolism_watermarks",
    "proposal_review_events",
    "context_misses",
    "compile_events",
    "telemetry_meta",
  ],
};

/**
 * Columns the stores query. A version-1 database missing any of these has a structurally
 * incomplete schema (e.g. a partially written migration) and must not be trusted.
 */
const REQUIRED_COLUMNS: Readonly<Record<SidecarName, Readonly<Record<string, readonly string[]>>>> = {
  "index.sqlite": {
    index_meta: ["key", "value"],
    nodes: [
      "id",
      "workspace_id",
      "vault_role",
      "inherited",
      // `D012` / `WOS-85`: multi-workspace origin provenance. Pre-Sprint-10 `index.sqlite` files
      // predate these columns, so listing them here is what turns a silent `no such column`
      // failure into a clean derived-index rebuild.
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
    ],
    node_scopes: ["node_id", "selector", "namespace", "pattern"],
    node_edges: ["source_id", "verb", "target_id", "is_external_uri", "ordinal"],
    node_wikilinks: ["source_id", "target_id", "ordinal"],
    node_digests: [
      "node_id",
      "content_sha256",
      "l0_signature",
      "l1_digest",
      "l0_tokens",
      "l1_tokens",
      "l2_tokens",
      "generator",
      "created_at",
    ],
    node_embeddings: ["node_id", "content_sha256", "model_id", "dimensions", "vector_f32", "created_at"],
    nodes_fts: ["node_id", "title", "scopes_text", "invariants_text", "l1_digest", "body_markdown"],
  },
  "staging.sqlite": {
    staging_meta: ["key", "value"],
    proposals: [
      "proposal_id",
      "fingerprint_sha256",
      "operation",
      "status",
      "target_node_id",
      "supersedes_node_id",
      "candidate_node_type",
      "candidate_epistemic_status",
      "target_relative_path",
      "base_content_sha256",
      "proposed_markdown",
      "structured_patch_json",
      "rationale",
      "producer_id",
      "model_tier",
      "confidence",
      "scopes_json",
      "created_at",
      "updated_at",
      "reviewed_at",
      "reviewed_by",
      "review_note",
      "applied_commit_sha",
    ],
    proposal_provenance_refs: ["proposal_id", "ref_uri", "ref_kind", "excerpt"],
    recent_changes: [
      "change_id",
      "node_id",
      "relative_path",
      "tier",
      "category",
      "summary",
      "before_markdown",
      "after_markdown",
      "git_commit_sha",
      "undone_at",
      "created_at",
      "origin",
      "node_title",
      "user_directed_quote",
      "transcript_verified",
      "proposal_id",
    ],
  },
  "telemetry.sqlite": {
    telemetry_meta: ["key", "value"],
    compile_events: [
      "event_id",
      "workspace_id",
      "caller_id",
      "work_ref",
      "audience_posture",
      "source_ref",
      "commit_sha",
      "requested_scopes_json",
      "query_text",
      "token_budget",
      "tokens_used",
      "included_node_ids_json",
      "tombstone_count",
      "governing_hit_count",
      "duration_ms",
      "created_at",
    ],
    context_misses: [
      "miss_id",
      "compile_event_id",
      "workspace_id",
      "reason",
      "requested_scopes_json",
      "query_text",
      "work_ref",
      "model_tier",
      "escalation_summary",
      "resolved_by_node_id",
      "created_at",
    ],
    proposal_review_events: [
      "review_id",
      "proposal_id",
      "producer_id",
      "producer_model_tier",
      "operation",
      "candidate_node_type",
      "target_node_id",
      "decision",
      "reason",
      "edit_distance_chars",
      "reviewer",
      "created_at",
    ],
    metabolism_watermarks: [
      "workspace_id",
      "cadence",
      "last_window_until",
      "last_commit_sha",
      "last_session_mtime_ms",
      "last_run_id",
      "updated_at",
    ],
    metabolism_runs: [
      "run_id",
      "workspace_id",
      "cadence",
      "model_tier",
      "status",
      "window_since",
      "window_until",
      "source_commit_sha",
      "sessions_scanned",
      "commits_scanned",
      "receipts_scanned",
      "proposals_submitted",
      "proposals_coalesced",
      "findings_quarantined",
      "summary_json",
      "error_message",
      "started_at",
      "completed_at",
    ],
  },
};

/** Returns `true` when `filePath` denotes an in-memory SQLite database. */
export function isInMemoryDatabasePath(filePath: string): boolean {
  return filePath === ":memory:" || filePath.includes("mode=memory");
}

/** Resolves the canonical workspace sidecar path: `<workspaceRoot>/.wikiwiz/<sidecar>`. */
export function resolveSidecarPath(workspaceRoot: string, sidecar: SidecarName): string {
  return path.join(path.resolve(workspaceRoot), ".wikiwiz", sidecar);
}

/** Creates the parent `.wikiwiz/` directory on demand (no-op for in-memory databases). */
export function ensureParentDirectory(filePath: string): void {
  if (isInMemoryDatabasePath(filePath)) {
    return;
  }
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
}

/** Reads `PRAGMA user_version`, returning `0` for fresh SQLite files. */
export function readSchemaVersion(database: DatabaseSync): number {
  const row = database.prepare("PRAGMA user_version").get() as
    | Record<string, unknown>
    | undefined;
  const value = row?.user_version;
  return typeof value === "number" ? value : Number(value ?? 0);
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
}

function removeDatabaseFiles(filePath: string): void {
  for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    try {
      fs.rmSync(candidate, { force: true });
    } catch {
      // A locked/absent sidecar artifact is safe to ignore: the reopen below is authoritative.
    }
  }
}

function listColumns(database: DatabaseSync, table: string): readonly string[] {
  const rows = database.prepare(`PRAGMA table_info(${table})`).all() as ReadonlyArray<
    Record<string, unknown>
  >;
  return rows.map((row) => String(row.name));
}

/**
 * Returns human-readable problems with the current sidecar schema. An empty array means
 * the file contains every required v1 table/column and passes `PRAGMA integrity_check`.
 */
export function findSchemaProblems(database: DatabaseSync, sidecar: SidecarName): readonly string[] {
  const problems: string[] = [];
  const expected = REQUIRED_COLUMNS[sidecar];

  const integrity = database.prepare("PRAGMA integrity_check").all() as ReadonlyArray<
    Record<string, unknown>
  >;
  for (const row of integrity) {
    const value = String(row.integrity_check ?? "");
    if (value.toLowerCase() !== "ok") {
      problems.push(`integrity_check: ${value}`);
    }
  }

  for (const [table, requiredColumns] of Object.entries(expected)) {
    const actual = new Set(listColumns(database, table));
    if (actual.size === 0) {
      problems.push(`missing table: ${table}`);
      continue;
    }
    for (const column of requiredColumns) {
      if (!actual.has(column)) {
        problems.push(`missing column: ${table}.${column}`);
      }
    }
  }
  return problems;
}

/** Returns `true` when the sidecar passes integrity and structural completeness checks. */
export function isSidecarSchemaIntact(database: DatabaseSync, sidecar: SidecarName): boolean {
  return findSchemaProblems(database, sidecar).length === 0;
}

function applyBootstrap(database: DatabaseSync, sidecar: SidecarName): void {
  if (sidecar === "staging.sqlite") {
    const existingColumns = listColumns(database, "recent_changes");
    if (existingColumns.length > 0 && !existingColumns.includes("sweep_run_id")) {
      database.exec(RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL);
    }
  }
  database.exec(getSidecarBootstrapSql(sidecar));
}

function dropAllSidecarObjects(database: DatabaseSync, sidecar: SidecarName): void {
  // Foreign keys are enabled on every connection; drop children before parents.
  database.exec("PRAGMA foreign_keys = OFF");
  for (const object of SIDECAR_OBJECTS[sidecar]) {
    database.exec(`DROP TABLE IF EXISTS ${object}`);
  }
  database.exec("PRAGMA foreign_keys = ON");
}

function probeDatabase(database: DatabaseSync): void {
  // Force SQLite to read the file header + schema so corruption surfaces during bootstrap
  // rather than on the caller's first query.
  database.prepare("PRAGMA schema_version").get();
}

function connectDatabase(
  sidecar: SidecarName,
  filePath: string,
  inMemory: boolean,
  rebuildOnCorruption: boolean,
): DatabaseSync {
  // Resolve `node:sqlite` (and FTS5 for `index.sqlite`) before entering the corruption-recovery
  // block so a missing builtin or FTS5 module surfaces cleanly as `NodeSqliteUnavailableError` and
  // never deletes a user's sidecar file.
  const DatabaseSyncCtor = loadDatabaseSync();
  if (sidecar === "index.sqlite") {
    assertDatabaseSupportsFts5(DatabaseSyncCtor);
  }
  let database: DatabaseSync | null = null;
  try {
    database = new DatabaseSyncCtor(filePath);
    probeDatabase(database);
    return database;
  } catch (error) {
    const primaryError = error;
    if (database !== null) {
      try {
        database.close();
      } catch {
        // Already unusable; the recovery path below owns the file.
      }
    }
    if (!inMemory && rebuildOnCorruption) {
      removeDatabaseFiles(filePath);
      const recovered = new DatabaseSyncCtor(filePath);
      probeDatabase(recovered);
      return recovered;
    }
    throw new Error(
      `[wikiwiz] failed to open ${sidecar} at ${filePath}: ${describeError(primaryError)}`,
      { cause: primaryError },
    );
  }
}

/**
 * Opens (and bootstraps) a disposable sidecar database.
 *
 * Recovery policy:
 * - version `0` (fresh file) → initialize v1 idempotently;
 * - version `SQLITE_SCHEMA_VERSION` → re-apply idempotent DDL (self-heals missing objects);
 * - unknown version with `rebuildOnVersionMismatch` → drop everything and rebuild v1;
 * - structural schema problems with rebuild allowed (or a fresh file) → drop/rebuild;
 * - otherwise throw, preserving local operational state rather than destroying it.
 */
export function openSidecar(
  sidecar: SidecarName,
  filePath: string,
  options: SidecarOpenOptions = {},
): SidecarHandle {
  const inMemory = isInMemoryDatabasePath(filePath);
  const derived = sidecar === "index.sqlite";
  const rebuildOnVersionMismatch = options.rebuildOnVersionMismatch ?? derived;
  const rebuildOnCorruption = options.rebuildOnCorruption ?? derived;

  if (!inMemory) {
    ensureParentDirectory(filePath);
  }

  const database = connectDatabase(sidecar, filePath, inMemory, rebuildOnCorruption);
  try {
    const version = readSchemaVersion(database);

    if (version !== 0 && version !== SQLITE_SCHEMA_VERSION) {
      if (!rebuildOnVersionMismatch) {
        throw new Error(
          `[wikiwiz] ${sidecar} at ${filePath} has unsupported PRAGMA user_version=${version} ` +
            `(expected ${SQLITE_SCHEMA_VERSION}); refusing to discard local operational state.`,
        );
      }
      dropAllSidecarObjects(database, sidecar);
      applyBootstrap(database, sidecar);
    } else if (version === 0) {
      // Fresh SQLite file: initialize v1 idempotently.
      try {
        applyBootstrap(database, sidecar);
      } catch (error) {
        if (error instanceof NodeSqliteUnavailableError || isMissingFts5Error(error)) {
          throw error instanceof NodeSqliteUnavailableError
            ? error
            : new NodeSqliteUnavailableError(error);
        }
        if (!rebuildOnVersionMismatch) {
          throw error;
        }
        dropAllSidecarObjects(database, sidecar);
        applyBootstrap(database, sidecar);
      }
    } else {
      // Already v1: `CREATE ... IF NOT EXISTS` repairs missing tables/indexes without data loss.
      // A structurally incomplete v1 schema (e.g. wrong-column tables) can make the idempotent
      // DDL itself fail, so derived stores rebuild up-front instead of trusting partial state.
      const problems = findSchemaProblems(database, sidecar);
      if (problems.length > 0 && rebuildOnVersionMismatch) {
        dropAllSidecarObjects(database, sidecar);
        applyBootstrap(database, sidecar);
      } else {
        applyBootstrap(database, sidecar);
      }
    }

    if (!isSidecarSchemaIntact(database, sidecar)) {
      if (rebuildOnVersionMismatch || version === 0) {
        dropAllSidecarObjects(database, sidecar);
        applyBootstrap(database, sidecar);
      }
      const remaining = findSchemaProblems(database, sidecar);
      if (remaining.length > 0) {
        throw new Error(
          `[wikiwiz] ${sidecar} at ${filePath} failed schema integrity after rebuild: ` +
            remaining.join("; "),
        );
      }
    }
  } catch (error) {
    try {
      database.close();
    } catch {
      // Ignore: the original failure is the actionable error.
    }
    if (error instanceof NodeSqliteUnavailableError || isMissingFts5Error(error)) {
      throw error instanceof NodeSqliteUnavailableError
        ? error
        : new NodeSqliteUnavailableError(error);
    }
    throw error;
  }

  let closed = false;
  return {
    name: sidecar,
    filePath,
    database,
    inMemory,
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      database.close();
    },
  };
}

/** Opens a disposable in-memory sidecar (fresh v1 schema). */
export function openSidecarInMemory(sidecar: SidecarName): SidecarHandle {
  return openSidecar(sidecar, ":memory:", {
    rebuildOnVersionMismatch: true,
    rebuildOnCorruption: true,
  });
}

/** Opens `.wikiwiz/index.sqlite`-style derived index store connections. */
export function openIndexSidecar(filePath: string, options: SidecarOpenOptions = {}): SidecarHandle {
  return openSidecar("index.sqlite", filePath, options);
}

/** Opens `.wikiwiz/staging.sqlite`-style operational staging store connections. */
export function openStagingSidecar(filePath: string, options: SidecarOpenOptions = {}): SidecarHandle {
  return openSidecar("staging.sqlite", filePath, options);
}

/** Opens `.wikiwiz/telemetry.sqlite`-style operational telemetry store connections. */
export function openTelemetrySidecar(
  filePath: string,
  options: SidecarOpenOptions = {},
): SidecarHandle {
  return openSidecar("telemetry.sqlite", filePath, options);
}

/**
 * Runs `fn` inside an immediate write transaction, rolling back on any thrown error.
 * Nested transactions are not supported.
 */
export function withTransaction<T>(database: DatabaseSync, fn: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // The transaction may already have been rolled back by SQLite itself.
    }
    throw error;
  }
}

export {
  createRecentChangesStore,
  DEFAULT_RECENT_CHANGES_LIMIT,
  MAX_RECENT_CHANGES_LIMIT,
  openRecentChangesStore,
  openRecentChangesStoreInMemory,
} from "./recent-changes-store.js";
export type { SqlRecentChangesStore } from "./recent-changes-store.js";
