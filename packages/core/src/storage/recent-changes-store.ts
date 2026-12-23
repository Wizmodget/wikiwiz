/**
 * Durable Two-Tier Undo & Unified `Recent changes` Store (`.wikiwiz/staging.sqlite`).
 *
 * Implements `RecentChangesStore` (`packages/core/src/contracts/storage.ts`) backed by the
 * `recent_changes` table in `RECENT_CHANGES_SQLITE_DDL`:
 * - Persists `before_markdown` (`null` only when creating a net-new file) so 1-click Undo survives
 *   restarts and works even on non-Git folders or `with-project` in-repo vaults
 *   (`auto_saved_receipts_persist_before_markdown: true`).
 * - Supports instant quiet-window Undo (before background snapshot commit flushes) and durable
 *   post-commit Restore (`attachCommitSha` + `markUndone`).
 * - Never imports `node:sqlite` at runtime directly (`import type` only); opens connections through
 *   `sidecar.ts` so extension bundles remain safe on older Electron hosts (`WOS-95`).
 */

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  RECENT_CHANGES_SWEEP_RUN_ID_INDEX_SQL,
  RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL,
} from "../contracts/ddl.js";
import {
  isApprovalCategory,
  isRoutingTier,
} from "../contracts/ontology.js";
import type { ApprovalCategory, RoutingTier } from "../contracts/ontology.js";
import { isRecentChangeOrigin } from "../contracts/storage.js";
import type {
  ListRecentChangesOptions,
  RecentChangeOrigin,
  RecentChangeReceipt,
  RecentChangesStore,
  RecordRecentChangeInput,
} from "../contracts/storage.js";
import { openSidecarInMemory, openStagingSidecar, withTransaction } from "./sidecar.js";

/** Default page size for `listChanges`. */
export const DEFAULT_RECENT_CHANGES_LIMIT = 50;

/** Hard ceiling so an unbounded `limit` cannot exhaust memory. */
export const MAX_RECENT_CHANGES_LIMIT = 500;

const RECENT_CHANGES_ERROR_PREFIX = "[wikiwiz]";

export interface SqlRecentChangesStore extends RecentChangesStore {
  readonly database: DatabaseSync;
  attachCommitSha: NonNullable<RecentChangesStore["attachCommitSha"]>;
  countAutoSavedSince: NonNullable<RecentChangesStore["countAutoSavedSince"]>;
  listChangesBySweepRunId(
    sweepRunId: string,
    options?: { readonly includeUndone?: boolean },
  ): readonly RecentChangeReceipt[];
}

interface RecentChangeRow {
  readonly change_id: string;
  readonly node_id: string;
  readonly relative_path: string;
  readonly tier: string;
  readonly category: string | null;
  readonly summary: string;
  readonly before_markdown: string | null;
  readonly after_markdown: string | null;
  readonly git_commit_sha: string | null;
  readonly undone_at: string | null;
  readonly created_at: string;
  readonly origin: string | null;
  readonly node_title: string | null;
  readonly user_directed_quote: string | null;
  readonly transcript_verified: number | null;
  readonly proposal_id: string | null;
  readonly sweep_run_id: string | null;
}

function storeError(message: string): Error {
  return new Error(`${RECENT_CHANGES_ERROR_PREFIX} ${message}`);
}

function isDatabaseNotOpenError(error: unknown): boolean {
  return (
    error instanceof Error &&
    ((error as { code?: unknown }).code === "ERR_INVALID_STATE" ||
      /database is not open/iu.test(error.message))
  );
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw storeError(`recent_changes.${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function optionalTrimmedString(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw storeError(`recent_changes.${fieldName} must be a string or null`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function optionalNullableText(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw storeError(`recent_changes.${fieldName} must be a string or null`);
  }
  return value;
}

function clampListLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return DEFAULT_RECENT_CHANGES_LIMIT;
  }
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    throw storeError("recent_changes list limit must be a finite number");
  }
  const floored = Math.trunc(limit);
  if (floored < 1) {
    return 1;
  }
  return Math.min(floored, MAX_RECENT_CHANGES_LIMIT);
}

function rowToReceipt(row: RecentChangeRow): RecentChangeReceipt {
  const category =
    row.category !== null && isApprovalCategory(row.category) ? row.category : null;
  const origin =
    row.origin !== null && isRecentChangeOrigin(row.origin) ? row.origin : null;
  const tier: RoutingTier = isRoutingTier(row.tier) ? row.tier : "auto-saved";
  return {
    changeId: row.change_id,
    nodeId: row.node_id,
    relativePath: row.relative_path,
    tier,
    category,
    summary: row.summary,
    beforeMarkdown: row.before_markdown,
    afterMarkdown: row.after_markdown,
    gitCommitSha: row.git_commit_sha,
    undoneAt: row.undone_at,
    createdAt: row.created_at,
    origin,
    nodeTitle: row.node_title,
    userDirectedQuote: row.user_directed_quote,
    transcriptVerified:
      row.transcript_verified === null ? null : row.transcript_verified === 1,
    proposalId: row.proposal_id,
    sweepRunId: row.sweep_run_id,
  };
}

const SELECT_COLUMNS = `
  change_id, node_id, relative_path, tier, category, summary,
  before_markdown, after_markdown, git_commit_sha, undone_at, created_at,
  origin, node_title, user_directed_quote, transcript_verified, proposal_id,
  sweep_run_id
`;

function ensureSweepRunIdColumn(database: DatabaseSync): void {
  const columns = database
    .prepare("PRAGMA table_info(recent_changes)")
    .all() as readonly { readonly name?: unknown }[];
  if (columns.length === 0) {
    return;
  }
  const hasSweepRunId = columns.some((column) => column.name === "sweep_run_id");
  if (!hasSweepRunId) {
    database.exec(RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL);
  }
  database.exec(RECENT_CHANGES_SWEEP_RUN_ID_INDEX_SQL);
}

function buildRecentChangesStore(
  database: DatabaseSync,
  closeDatabase: () => void,
): SqlRecentChangesStore {
  let closed = false;

  ensureSweepRunIdColumn(database);

  const insertStmt = database.prepare(`
    INSERT INTO recent_changes (
      change_id, node_id, relative_path, tier, category, summary,
      before_markdown, after_markdown, git_commit_sha, undone_at, created_at,
      origin, node_title, user_directed_quote, transcript_verified, proposal_id,
      sweep_run_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const selectByIdStmt = database.prepare(`
    SELECT ${SELECT_COLUMNS}
    FROM recent_changes
    WHERE change_id = ?
  `);

  const markUndoneStmt = database.prepare(`
    UPDATE recent_changes
    SET undone_at = ?
    WHERE change_id = ? AND undone_at IS NULL
  `);

  const attachCommitStmt = database.prepare(`
    UPDATE recent_changes
    SET git_commit_sha = ?
    WHERE change_id = ?
  `);

  const countAutoSavedStmt = database.prepare(`
    SELECT COUNT(*) AS count
    FROM recent_changes
    WHERE tier = 'auto-saved' AND undone_at IS NULL AND created_at >= ?
  `);

  function recordChange(input: RecordRecentChangeInput): RecentChangeReceipt {
    const changeId = optionalTrimmedString(input.changeId, "changeId") ?? randomUUID();
    const nodeId = requireNonEmptyString(input.nodeId, "nodeId");
    const relativePath = requireNonEmptyString(input.relativePath, "relativePath");
    if (!isRoutingTier(input.tier)) {
      throw storeError(`recent_changes.tier is invalid: ${String(input.tier)}`);
    }
    const tier: RoutingTier = input.tier;

    let category: ApprovalCategory | null = null;
    if (input.category !== undefined && input.category !== null) {
      if (!isApprovalCategory(input.category)) {
        throw storeError(`recent_changes.category is invalid: ${String(input.category)}`);
      }
      category = input.category;
    }

    let origin: RecentChangeOrigin | null = null;
    if (input.origin !== undefined && input.origin !== null) {
      if (!isRecentChangeOrigin(input.origin)) {
        throw storeError(`recent_changes.origin is invalid: ${String(input.origin)}`);
      }
      origin = input.origin;
    }

    const summary = requireNonEmptyString(input.summary, "summary");
    const beforeMarkdown = optionalNullableText(input.beforeMarkdown, "beforeMarkdown");
    const afterMarkdown = optionalNullableText(input.afterMarkdown, "afterMarkdown");
    const gitCommitSha = optionalTrimmedString(input.gitCommitSha, "gitCommitSha");
    const createdAt = optionalTrimmedString(input.createdAt, "createdAt") ?? new Date().toISOString();
    const nodeTitle = optionalTrimmedString(input.nodeTitle, "nodeTitle");
    const userDirectedQuote = optionalNullableText(input.userDirectedQuote, "userDirectedQuote");
    const transcriptVerifiedInt =
      input.transcriptVerified === true ? 1 : input.transcriptVerified === false ? 0 : null;
    const proposalId = optionalTrimmedString(input.proposalId, "proposalId");
    const sweepRunId = optionalTrimmedString(input.sweepRunId, "sweepRunId");

    withTransaction(database, () => {
      insertStmt.run(
        changeId,
        nodeId,
        relativePath,
        tier,
        category,
        summary,
        beforeMarkdown,
        afterMarkdown,
        gitCommitSha,
        null,
        createdAt,
        origin,
        nodeTitle,
        userDirectedQuote,
        transcriptVerifiedInt,
        proposalId,
        sweepRunId,
      );
    });

    const row = selectByIdStmt.get(changeId) as RecentChangeRow | undefined;
    if (row === undefined) {
      throw storeError(`failed to read back recorded change "${changeId}"`);
    }
    return rowToReceipt(row);
  }

  function getChange(changeId: string): RecentChangeReceipt | null {
    if (typeof changeId !== "string" || changeId.trim().length === 0) {
      return null;
    }
    const row = selectByIdStmt.get(changeId.trim()) as RecentChangeRow | undefined;
    return row === undefined ? null : rowToReceipt(row);
  }

  function listChanges(options: ListRecentChangesOptions = {}): readonly RecentChangeReceipt[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.includeUndone !== true) {
      clauses.push("undone_at IS NULL");
    }
    if (options.nodeId !== undefined) {
      const nodeId = requireNonEmptyString(options.nodeId, "nodeId");
      clauses.push("node_id = ?");
      params.push(nodeId);
    }
    if (options.tier !== undefined) {
      if (!isRoutingTier(options.tier)) {
        throw storeError(`recent_changes.tier filter is invalid: ${String(options.tier)}`);
      }
      clauses.push("tier = ?");
      params.push(options.tier);
    }
    if (options.category !== undefined) {
      if (!isApprovalCategory(options.category)) {
        throw storeError(`recent_changes.category filter is invalid: ${String(options.category)}`);
      }
      clauses.push("category = ?");
      params.push(options.category);
    }
    if (options.origin !== undefined) {
      if (!isRecentChangeOrigin(options.origin)) {
        throw storeError(`recent_changes.origin filter is invalid: ${String(options.origin)}`);
      }
      clauses.push("origin = ?");
      params.push(options.origin);
    }
    if (options.sinceIso !== undefined && options.sinceIso.trim().length > 0) {
      clauses.push("created_at >= ?");
      params.push(options.sinceIso.trim());
    }
    if (options.sweepRunId !== undefined) {
      const sweepRunId = requireNonEmptyString(options.sweepRunId, "sweepRunId");
      clauses.push("sweep_run_id = ?");
      params.push(sweepRunId);
    }

    const limit = clampListLimit(options.limit);
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const sql = `
      SELECT ${SELECT_COLUMNS}
      FROM recent_changes
      ${whereSql}
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `;
    const rows = database.prepare(sql).all(...params, limit) as unknown as readonly RecentChangeRow[];
    return rows.map(rowToReceipt);
  }

  function markUndone(changeId: string, undoneAt?: string): RecentChangeReceipt | null {
    if (typeof changeId !== "string" || changeId.trim().length === 0) {
      return null;
    }
    const id = changeId.trim();
    const existing = getChange(id);
    if (existing === null) {
      return null;
    }
    if (existing.undoneAt !== null) {
      return existing;
    }
    const timestamp = optionalTrimmedString(undoneAt, "undoneAt") ?? new Date().toISOString();
    withTransaction(database, () => {
      markUndoneStmt.run(timestamp, id);
    });
    return getChange(id);
  }

  function attachCommitSha(changeIds: readonly string[], gitCommitSha: string): number {
    const sha = requireNonEmptyString(gitCommitSha, "gitCommitSha");
    const validIds = [
      ...new Set(
        changeIds
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          .map((id) => id.trim()),
      ),
    ];
    if (validIds.length === 0) {
      return 0;
    }
    return withTransaction(database, () => {
      let updated = 0;
      for (const id of validIds) {
        const result = attachCommitStmt.run(sha, id);
        updated += Number(result.changes ?? 0);
      }
      return updated;
    });
  }

  function countAutoSavedSince(sinceIso: string): number {
    const since = requireNonEmptyString(sinceIso, "sinceIso");
    const row = countAutoSavedStmt.get(since) as { readonly count?: number } | undefined;
    return typeof row?.count === "number" && Number.isFinite(row.count) ? row.count : 0;
  }

  function listChangesBySweepRunId(
    sweepRunId: string,
    options: { readonly includeUndone?: boolean } = {},
  ): readonly RecentChangeReceipt[] {
    const id = requireNonEmptyString(sweepRunId, "sweepRunId");
    return listChanges({
      sweepRunId: id,
      includeUndone: options.includeUndone ?? true,
      limit: MAX_RECENT_CHANGES_LIMIT,
    });
  }

  function close(): void {
    if (closed) {
      return;
    }
    closed = true;
    try {
      closeDatabase();
    } catch (error) {
      if (!isDatabaseNotOpenError(error)) {
        throw error;
      }
    }
  }

  return {
    database,
    recordChange,
    getChange,
    listChanges,
    listChangesBySweepRunId,
    markUndone,
    attachCommitSha,
    countAutoSavedSince,
    close,
  };
}

/** Wraps an already-bootstrapped `staging.sqlite` connection without closing the caller's handle. */
export function createRecentChangesStore(database: DatabaseSync): SqlRecentChangesStore {
  return buildRecentChangesStore(database, () => {
    // Caller retains ownership of the shared staging.sqlite connection.
  });
}

/** Opens `.wikiwiz/staging.sqlite` and exposes its `recent_changes` store. */
export function openRecentChangesStore(filePath: string): SqlRecentChangesStore {
  const handle = openStagingSidecar(filePath);
  return buildRecentChangesStore(handle.database, () => handle.close());
}

/** Opens a fresh in-memory `staging.sqlite` `recent_changes` store for offline tests. */
export function openRecentChangesStoreInMemory(): SqlRecentChangesStore {
  const handle = openSidecarInMemory("staging.sqlite");
  return buildRecentChangesStore(handle.database, () => handle.close());
}
