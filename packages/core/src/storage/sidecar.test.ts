/**
 * Offline unit tests for disposable sidecar bootstrap, schema versioning, and transactions.
 *
 * Covers `wiki/specs/spec-sqlite-ddl-v1.md` §1 rebuild rules across `:memory:` and temporary
 * file-backed `.wikiwiz/*.sqlite` databases.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { SQLITE_SCHEMA_VERSION, getSidecarBootstrapSql } from "../contracts/ddl.js";
import {
  NodeSqliteUnavailableError,
  ensureParentDirectory,
  findSchemaProblems,
  isInMemoryDatabasePath,
  isNodeSqliteAvailable,
  isSidecarSchemaIntact,
  loadDatabaseSync,
  openIndexSidecar,
  openSidecarInMemory,
  openStagingSidecar,
  openTelemetrySidecar,
  readSchemaVersion,
  resolveSidecarPath,
  withTransaction,
} from "./sidecar.js";
import { createTempWorkspace } from "./test-support.js";

test("resolveSidecarPath maps workspace roots to canonical .wikiwiz sidecars", () => {
  const workspaceRoot = path.join(path.sep, "tmp", "wikiwiz-workspace");
  assert.equal(
    resolveSidecarPath(workspaceRoot, "index.sqlite"),
    path.join(workspaceRoot, ".wikiwiz", "index.sqlite"),
  );
  assert.equal(
    resolveSidecarPath(workspaceRoot, "staging.sqlite"),
    path.join(workspaceRoot, ".wikiwiz", "staging.sqlite"),
  );
  assert.equal(
    resolveSidecarPath(workspaceRoot, "telemetry.sqlite"),
    path.join(workspaceRoot, ".wikiwiz", "telemetry.sqlite"),
  );
});

test("isInMemoryDatabasePath detects :memory: and shared-cache memory URIs", () => {
  assert.equal(isInMemoryDatabasePath(":memory:"), true);
  assert.equal(isInMemoryDatabasePath("file:wikiwiz?mode=memory&cache=shared"), true);
  assert.equal(isInMemoryDatabasePath(".wikiwiz/index.sqlite"), false);
  assert.equal(isInMemoryDatabasePath("/tmp/wikiwiz/index.sqlite"), false);
});

test("ensureParentDirectory creates nested parent directories on demand", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const target = path.join(workspace.root, "nested", "deeper", "index.sqlite");
  assert.equal(fs.existsSync(path.dirname(target)), false);
  ensureParentDirectory(target);
  assert.equal(fs.statSync(path.dirname(target)).isDirectory(), true);
  // In-memory paths must never touch the filesystem.
  ensureParentDirectory(":memory:");
});

test("fresh index.sqlite creates .wikiwiz/, sets user_version=1, and installs the full v1 schema", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const sidecarPath = workspace.sidecarPath("index.sqlite");
  assert.equal(fs.existsSync(workspace.sidecarDir), false);

  const handle = openIndexSidecar(sidecarPath);
  try {
    assert.equal(fs.statSync(workspace.sidecarDir).isDirectory(), true);
    assert.equal(fs.existsSync(sidecarPath), true);
    assert.equal(readSchemaVersion(handle.database), SQLITE_SCHEMA_VERSION);
    assert.deepEqual(findSchemaProblems(handle.database, "index.sqlite"), []);
    assert.equal(isSidecarSchemaIntact(handle.database, "index.sqlite"), true);

    const { count } = handle.database
      .prepare(
        "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN ('nodes','node_edges','node_digests','nodes_fts')",
      )
      .get() as { count: number };
    assert.equal(count, 4);
  } finally {
    handle.close();
  }

  // Reopening an intact v1 sidecar is idempotent.
  const reopened = openIndexSidecar(sidecarPath);
  try {
    assert.equal(readSchemaVersion(reopened.database), SQLITE_SCHEMA_VERSION);
    assert.deepEqual(findSchemaProblems(reopened.database, "index.sqlite"), []);
  } finally {
    reopened.close();
  }
});

test("index.sqlite drops and rebuilds cleanly when PRAGMA user_version mismatches", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const sidecarPath = workspace.sidecarPath("index.sqlite");

  const handle = openIndexSidecar(sidecarPath);
  handle.database
    .prepare("INSERT INTO index_meta (key, value) VALUES (?, ?)")
    .run("schema_origin", "stale-v0");
  handle.database.exec("PRAGMA user_version = 7");
  handle.close();

  const rebuilt = openIndexSidecar(sidecarPath);
  try {
    assert.equal(readSchemaVersion(rebuilt.database), SQLITE_SCHEMA_VERSION);
    assert.deepEqual(findSchemaProblems(rebuilt.database, "index.sqlite"), []);
    const { count } = rebuilt.database
      .prepare("SELECT count(*) AS count FROM index_meta")
      .get() as { count: number };
    assert.equal(count, 0, "version mismatch must drop stale derived state");
  } finally {
    rebuilt.close();
  }
});

test("index.sqlite recovers from a corrupt database file", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  ensureParentDirectory(workspace.sidecarPath("index.sqlite"));
  fs.writeFileSync(workspace.sidecarPath("index.sqlite"), "this is not a SQLite database at all", "utf8");

  const handle = openIndexSidecar(workspace.sidecarPath("index.sqlite"));
  try {
    assert.equal(readSchemaVersion(handle.database), SQLITE_SCHEMA_VERSION);
    assert.deepEqual(findSchemaProblems(handle.database, "index.sqlite"), []);
    handle.database
      .prepare("INSERT INTO index_meta (key, value) VALUES (?, ?)")
      .run("recovered", "true");
  } finally {
    handle.close();
  }
});

test("index.sqlite rebuilds a structurally incomplete user_version=1 schema", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  ensureParentDirectory(workspace.sidecarPath("index.sqlite"));

  const broken = new DatabaseSync(workspace.sidecarPath("index.sqlite"));
  broken.exec("CREATE TABLE nodes (id TEXT PRIMARY KEY)");
  broken.exec(`PRAGMA user_version = ${SQLITE_SCHEMA_VERSION}`);
  broken.close();

  const repaired = openIndexSidecar(workspace.sidecarPath("index.sqlite"));
  try {
    assert.deepEqual(findSchemaProblems(repaired.database, "index.sqlite"), []);
    const columns = (
      repaired.database.prepare("PRAGMA table_info(nodes)").all() as unknown as ReadonlyArray<{ name: string }>
    ).map((row) => row.name);
    assert.ok(columns.includes("body_markdown"), "nodes table must be rebuilt with v1 columns");
    assert.ok(columns.includes("content_sha256"));
  } finally {
    repaired.close();
  }
});

test("Sprint 10 (`WOS-85`): index.sqlite rebuilds a v1 file missing the D012 origin columns", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const sidecarPath = workspace.sidecarPath("index.sqlite");
  ensureParentDirectory(sidecarPath);

  // A pre-Sprint-10 `index.sqlite` is byte-identical to the locked v1 schema minus the three
  // `D012` provenance columns, still carrying `PRAGMA user_version = 1`.
  const legacy = new DatabaseSync(sidecarPath);
  try {
    legacy.exec(getSidecarBootstrapSql("index.sqlite"));
    for (const column of ["origin_kind", "origin_workspace_id", "origin_workspace_name"]) {
      legacy.exec(`ALTER TABLE nodes DROP COLUMN ${column}`);
    }
    legacy
      .prepare("INSERT INTO index_meta (key, value) VALUES (?, ?)")
      .run("legacy_marker", "sprint-9");
    assert.equal(readSchemaVersion(legacy), SQLITE_SCHEMA_VERSION);

    // The completeness contract is what flags the file: all three columns must be named.
    const problems = findSchemaProblems(legacy, "index.sqlite");
    assert.ok(problems.includes("missing column: nodes.origin_kind"), problems.join("; "));
    assert.ok(problems.includes("missing column: nodes.origin_workspace_id"), problems.join("; "));
    assert.ok(
      problems.includes("missing column: nodes.origin_workspace_name"),
      problems.join("; "),
    );
  } finally {
    legacy.close();
  }

  const rebuilt = openIndexSidecar(sidecarPath);
  try {
    assert.equal(readSchemaVersion(rebuilt.database), SQLITE_SCHEMA_VERSION);
    assert.deepEqual(findSchemaProblems(rebuilt.database, "index.sqlite"), []);
    const columns = (
      rebuilt.database.prepare("PRAGMA table_info(nodes)").all() as unknown as ReadonlyArray<{
        name: string;
      }>
    ).map((row) => row.name);
    for (const column of ["origin_kind", "origin_workspace_id", "origin_workspace_name"]) {
      assert.ok(columns.includes(column), `nodes must be rebuilt with ${column}`);
    }
    // Derived index: the rebuild drops the file's contents instead of partially reusing them.
    assert.equal(
      rebuilt.database.prepare("SELECT value FROM index_meta WHERE key = ?").get("legacy_marker"),
      undefined,
    );
  } finally {
    rebuilt.close();
  }
});

test("staging.sqlite and telemetry.sqlite initialize fresh files idempotently and preserve local state", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());

  const stagingPath = workspace.sidecarPath("staging.sqlite");
  const staging = openStagingSidecar(stagingPath);
  staging.database
    .prepare("INSERT INTO staging_meta (key, value) VALUES (?, ?)")
    .run("keep", "pending-proposal");
  assert.equal(readSchemaVersion(staging.database), SQLITE_SCHEMA_VERSION);
  assert.deepEqual(findSchemaProblems(staging.database, "staging.sqlite"), []);
  staging.close();

  const stagingReopened = openStagingSidecar(stagingPath);
  try {
    assert.equal(readSchemaVersion(stagingReopened.database), SQLITE_SCHEMA_VERSION);
    const row = stagingReopened.database
      .prepare("SELECT value FROM staging_meta WHERE key = ?")
      .get("keep") as { value: string };
    assert.equal(row.value, "pending-proposal");
  } finally {
    stagingReopened.close();
  }

  const telemetryPath = workspace.sidecarPath("telemetry.sqlite");
  const telemetry = openTelemetrySidecar(telemetryPath);
  telemetry.database
    .prepare("INSERT INTO telemetry_meta (key, value) VALUES (?, ?)")
    .run("keep", "compile-log");
  telemetry.close();

  const telemetryReopened = openTelemetrySidecar(telemetryPath);
  try {
    assert.equal(readSchemaVersion(telemetryReopened.database), SQLITE_SCHEMA_VERSION);
    assert.deepEqual(findSchemaProblems(telemetryReopened.database, "telemetry.sqlite"), []);
  } finally {
    telemetryReopened.close();
  }
});

test("staging.sqlite refuses an unknown future schema version instead of discarding local state", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const stagingPath = workspace.sidecarPath("staging.sqlite");

  const staging = openStagingSidecar(stagingPath);
  staging.database.exec("PRAGMA user_version = 9");
  staging.close();

  assert.throws(
    () => openStagingSidecar(stagingPath),
    /unsupported PRAGMA user_version=9/u,
  );

  // The rejected open must not have destroyed the file.
  assert.equal(fs.existsSync(stagingPath), true);
});

test("in-memory sidecars bootstrap all three stores without touching the filesystem", () => {
  for (const sidecar of ["index.sqlite", "staging.sqlite", "telemetry.sqlite"] as const) {
    const handle = openSidecarInMemory(sidecar);
    try {
      assert.equal(handle.inMemory, true);
      assert.equal(handle.filePath, ":memory:");
      assert.equal(readSchemaVersion(handle.database), SQLITE_SCHEMA_VERSION);
      assert.deepEqual(findSchemaProblems(handle.database, sidecar), []);
    } finally {
      handle.close();
    }
  }
});

test("withTransaction commits on success and rolls back on thrown errors", () => {
  const handle = openSidecarInMemory("index.sqlite");
  try {
    withTransaction(handle.database, () => {
      handle.database
        .prepare("INSERT INTO index_meta (key, value) VALUES (?, ?)")
        .run("committed", "yes");
    });

    assert.throws(() =>
      withTransaction(handle.database, () => {
        handle.database
          .prepare("INSERT INTO index_meta (key, value) VALUES (?, ?)")
          .run("rolled-back", "no");
        throw new Error("boom");
      }),
    );

    const rows = handle.database
      .prepare("SELECT key FROM index_meta ORDER BY key")
      .all() as unknown as ReadonlyArray<{ key: string }>;
    assert.deepEqual(
      rows.map((row) => row.key),
      ["committed"],
    );
  } finally {
    handle.close();
  }
});

test("WOS-95: node:sqlite is lazy-loaded via createRequire and reports availability cleanly", () => {
  const sidecarSource = fs.readFileSync(
    path.resolve(import.meta.dirname, "../../src/storage/sidecar.ts"),
    "utf8",
  );
  assert.equal(
    /^\s*import\s+\{[^}]*\}\s+from\s+["']node:sqlite["']/mu.test(sidecarSource),
    false,
    "sidecar.ts must use a type-only import for node:sqlite so bundles activate on Electron < Node 22.5",
  );
  assert.equal(isNodeSqliteAvailable(), true);
  assert.equal(typeof loadDatabaseSync(), "function");

  const err = new NodeSqliteUnavailableError(new Error("No such built-in module: node:sqlite"));
  assert.equal(err.code, "ERR_NODE_SQLITE_UNAVAILABLE");
  assert.match(err.message, /22\.16\.0/u);
  assert.match(err.message, /FTS5/u);
  assert.match(err.message, /https:\/\/nodejs\.org\/en\/download/u);
});

test("Sprint 15 (`WOS-133`): staging.sqlite self-heals missing recent_changes table without dropping proposals", (t) => {
  const workspace = createTempWorkspace();
  t.after(() => workspace.cleanup());
  const stagingPath = workspace.sidecarPath("staging.sqlite");
  ensureParentDirectory(stagingPath);

  const legacy = new DatabaseSync(stagingPath);
  try {
    legacy.exec(getSidecarBootstrapSql("staging.sqlite"));
    legacy.exec("DROP TABLE recent_changes");
    legacy
      .prepare("INSERT INTO staging_meta (key, value) VALUES (?, ?)")
      .run("legacy_marker", "sprint-14");
    const problems = findSchemaProblems(legacy, "staging.sqlite");
    assert.ok(problems.includes("missing table: recent_changes"), problems.join("; "));
  } finally {
    legacy.close();
  }

  const healed = openStagingSidecar(stagingPath);
  try {
    assert.deepEqual(findSchemaProblems(healed.database, "staging.sqlite"), []);
    const row = healed.database
      .prepare("SELECT value FROM staging_meta WHERE key = ?")
      .get("legacy_marker") as { value: string } | undefined;
    assert.equal(row?.value, "sprint-14");
  } finally {
    healed.close();
  }
});
