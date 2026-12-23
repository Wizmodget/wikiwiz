import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  AMBIENT_SIGNAL_META_KEY_PREFIX,
  AMBIENT_SIGNAL_PROMOTION_THRESHOLD,
  ALWAYS_INBOX_HARD_FLOOR_REASONS,
  APPROVAL_CATEGORIES,
  APPROVAL_CATEGORY_ACTIONS,
  APPROVAL_PRESETS,
  APPROVAL_PRESET_CATEGORY_DEFAULTS,
  AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO,
  BACKUP_SCOPES,
  CODE_OVER_DOC_FRICTION_THRESHOLD,
  COMBINED_SCHEMA_SQL,
  CORE_LAW_NODE_TYPES,
  DISTILLATION_BATCH_MAX_CHARS,
  LANDMINE_FRICTION_META_KEY_PREFIX,
  MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
  MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE,
  RECENT_CHANGES_SWEEP_RUN_ID_INDEX_SQL,
  RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL,
  SEARCH_AUTHORITY_MULTIPLIERS,
  SEARCH_FIELD_WEIGHTS,
  SEARCH_INBOUND_HUB_BONUS_CAP,
  SEMANTIC_CONTRADICTION_SEVERITIES,
  SWEEP_JOURNAL_MAX_ENTRIES,
  SWEEP_JOURNAL_META_KEY_PREFIX,
  SWEEP_LEASE_DEFAULT_TTL_MS,
  SWEEP_LEASE_META_KEY_PREFIX,
  SYMBOL_STALENESS_CHANGE_KINDS,
  SYMBOL_STALENESS_MATCH_KINDS,
  TOOL_TRANSITION_EXCERPT_MAX_CHARS,
  TOOL_TRANSITION_OUTCOMES,
  TRIPWIRE_GUARDRAIL_NODE_TYPES,
  UNTRUSTED_TRANSCRIPT_PRODUCERS,
  VAULT_ENTROPY_AMENDMENT_CHAIN_THRESHOLD,
  VAULT_ENTROPY_FINDING_KINDS,
  VAULT_ENTROPY_MICRO_LANDMINE_CLUSTER_THRESHOLD,
  formatAmbientSignalMetaKey,
  formatLandmineFrictionMetaKey,
  formatSweepJournalMetaKey,
  formatSweepLeaseMetaKey,
  isToolTransitionOutcome,
  isTripwireGuardrailNodeType,
  isUntrustedTranscriptProducer,
  requiresUntrustedTranscriptTripwireInbox,
  CUT1_COMPILER_GOLDEN_CASES,
  CUT1_FIXTURE_NODES,
  CUT1_PROPOSAL_SUBMISSION_FIXTURE,
  CUT3_COMPLETED_RECEIPT_FIXTURE,
  CUT3_ESCALATION_RECEIPT_FIXTURE,
  CUT3_GIT_COMMIT_FIXTURE,
  CUT3_QUARANTINED_FINDING_FIXTURE,
  CUT3_TRAJECTORY_SUMMARY_FIXTURE,
  DAILY_HARVESTER_TARGET_PROPOSAL_BAND,
  DEFAULT_APPROVAL_PRESET,
  DEFAULT_GIT_REF_FALLBACKS,
  DEFAULT_RATIFICATION_COMMIT_MODE,
  DELIVERY_STATES,
  DSH_IGNORED_USER_MESSAGE_SOURCE_KINDS,
  EPISTEMIC_STATUSES,
  HARVESTER_PLAYBOOK_NODE_ID,
  INDEX_SQLITE_DDL,
  IN_REPO_HISTORY_MODES,
  LINK_VERBS,
  METABOLISM_CADENCES,
  METABOLISM_RUN_STATUSES,
  NODE_TYPES,
  PROPOSAL_ADDITIVE_PATCH_MODES,
  PROPOSAL_BASE_FRESHNESS_VALUES,
  PROPOSAL_BRIEF_V2_COMPARISON_MODES,
  PROPOSAL_REBASE_STATUSES,
  PROPOSAL_REASON_PILLS,
  PROPOSAL_REVIEW_DECISIONS,
  PROPOSAL_REVIEW_RESOLUTIONS,
  PROPOSAL_STATUSES,
  RATIFICATION_COMMIT_MODES,
  RECENT_CHANGES_SQLITE_DDL,
  RECENT_CHANGE_ORIGINS,
  ROUTING_TIERS,
  SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX,
  SIDECAR_PRAGMAS_SQL,
  SPRINT4_TRAJECTORY_SUMMARY_FIXTURE,
  SQLITE_SCHEMA_VERSION,
  STAGING_SQLITE_DDL,
  STORAGE_MODES,
  SYNC_HEALTH_STATES,
  TELEMETRY_SQLITE_DDL,
  TRANSCRIPT_HARNESS_IDS,
  TWO_TIER_UNDO_QUIET_WINDOW_MS,
  classifyPorcelainOverlayStatus,
  computeProposalBaseFreshness,
  encodeDshProjectKey,
  estimateTokens,
  formatSessionCaptureCheckpointMetaKey,
  formatSessionWatermarkMetaKey,
  formatSupersessionTombstone,
  getGovernanceZone,
  getSidecarBootstrapSql,
  isApprovalCategory,
  isApprovalCategoryAction,
  isApprovalPreset,
  isBackupScope,
  isDeliveryState,
  isEpistemicStatus,
  isExecutionEntityKind,
  isExecutionStateType,
  isExternalWorkRefUri,
  isIgnoredDshUserMessageSourceKind,
  isInRepoHistoryMode,
  isLinkVerb,
  isMetabolismCadence,
  isMetabolismRunStatus,
  isNodeType,
  isProposalAdditivePatchMode,
  isProposalAdditiveStructuredPatch,
  isProposalBaseFreshness,
  isProposalBriefV2ComparisonMode,
  isProposalRebaseStatus,
  isProposalReasonPill,
  isProposalReviewResolution,
  isRatificationCommitMode,
  isRecentChangeOrigin,
  isRoutingTier,
  isScopeSelector,
  isStorageMode,
  isSyncHealthState,
  isTranscriptHarnessId,
  parseLinearWorkRef,
  parseScopeSelector,
  parseSessionCaptureCheckpoint,
  parseSessionWatermarkCursor,
  sanitizeQuarantinedFindingLabels,
  sanitizeQuarantinedFindingTitle,
  serializeSessionCaptureCheckpoint,
  serializeSessionWatermarkCursor,
  NODE_ORIGIN_KINDS,
  SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX,
  WORKSPACE_BOUNDARY_MODES,
  computeUtf8Sha256Hex,
  computeVaultSnapshotDigest,
  formatSessionGuardrailCoverageMetaKey,
  isNodeOriginKind,
  isWorkspaceBoundaryMode,
  normalizeGuardrailCoverageValues,
  parseSessionGuardrailCoverage,
  resolveEffectiveApprovalCategoryAction,
  resolveEffectiveApprovalMap,
  resolveEffectiveBoundaryMode,
  resolveNodeOriginKind,
  serializeSessionGuardrailCoverage,
  stripSystemReminderBlocks,
} from "./index.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
// Works whether executed from `src/contracts/` or compiled `dist/contracts/`
const repoRoot = path.resolve(currentDir, "../../../..");
const schemaSqlPath = path.join(repoRoot, "packages/core/src/contracts/schema.sql");
const dogfoodOverride = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
const specDdlMdPath =
  dogfoodOverride && fs.existsSync(path.join(dogfoodOverride, "wiki/specs/spec-sqlite-ddl-v1.md"))
    ? path.join(dogfoodOverride, "wiki/specs/spec-sqlite-ddl-v1.md")
    : path.join(repoRoot, "wiki/specs/spec-sqlite-ddl-v1.md");

test("schema.sql and wiki/specs/spec-sqlite-ddl-v1.md match programmatic DDL constants byte-for-byte", () => {
  const diskSchemaSql = fs.readFileSync(schemaSqlPath, "utf8");
  assert.equal(diskSchemaSql, COMBINED_SCHEMA_SQL);

  if (!fs.existsSync(specDdlMdPath)) {
    return;
  }
  const specMd = fs.readFileSync(specDdlMdPath, "utf8");
  const sqlBlocks = Array.from(
    specMd.matchAll(/```sql\n([\s\S]*?)\n```/g),
    (match) => match[1],
  );
  assert.equal(sqlBlocks.length, 4, "Expected exactly 4 SQL blocks in spec-sqlite-ddl-v1.md");
  assert.equal(sqlBlocks[0], SIDECAR_PRAGMAS_SQL);
  assert.equal(sqlBlocks[1], INDEX_SQLITE_DDL);
  assert.equal(sqlBlocks[2], STAGING_SQLITE_DDL);
  assert.equal(sqlBlocks[3], TELEMETRY_SQLITE_DDL);
});

test("index.sqlite DDL executes cleanly in node:sqlite and enforces constraints + FTS5", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(getSidecarBootstrapSql("index.sqlite"));

    const userVersion = db.prepare("PRAGMA user_version").get() as { user_version: number };
    assert.equal(userVersion.user_version, SQLITE_SCHEMA_VERSION);

    const fixture = CUT1_FIXTURE_NODES.find((n) => n.id === "D116-ad-block-sizing");
    assert.ok(fixture);

    db.prepare(`
      INSERT INTO nodes (
        id, workspace_id, vault_role, inherited, relative_path, source_ref,
        commit_sha, blob_sha, content_sha256, type, status, delivery,
        needs_review, title, owners_json, invariants_json, body_markdown, raw_markdown, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      fixture.id,
      fixture.provenance.workspaceId,
      fixture.provenance.vaultRole,
      fixture.provenance.inherited ? 1 : 0,
      fixture.provenance.relativePath,
      fixture.provenance.sourceRef,
      fixture.provenance.commitSha,
      fixture.provenance.blobSha,
      fixture.provenance.contentSha256,
      fixture.type,
      fixture.status,
      fixture.delivery ?? null,
      fixture.needsReview ? 1 : 0,
      fixture.title,
      JSON.stringify(fixture.owners),
      JSON.stringify(fixture.invariants),
      fixture.body,
      fixture.rawMarkdown,
      "2026-11-27T05:00:00.000Z",
    );

    for (const selector of fixture.scopes) {
      const parsed = parseScopeSelector(selector);
      assert.ok(parsed);
      db.prepare(
        "INSERT INTO node_scopes (node_id, selector, namespace, pattern) VALUES (?, ?, ?, ?)",
      ).run(fixture.id, parsed.raw, parsed.namespace, parsed.pattern);
    }

    db.prepare(
      "INSERT INTO node_edges (source_id, verb, target_id, is_external_uri, ordinal) VALUES (?, ?, ?, ?, ?)",
    ).run(fixture.id, "supersedes", "D082-legacy-banners", 0, 0);

    db.prepare(`
      INSERT INTO node_digests (
        node_id, content_sha256, l0_signature, l1_digest,
        l0_tokens, l1_tokens, l2_tokens, generator, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      fixture.id,
      fixture.provenance.contentSha256,
      "[D116-ad-block-sizing | decision | ratified-decision] — Compact 244pt ad sizing",
      "Standardizes feed ad height at 244pt.",
      20,
      40,
      estimateTokens(fixture.rawMarkdown),
      "deterministic-v1",
      "2026-11-27T05:00:00.000Z",
    );

    db.prepare(`
      INSERT INTO nodes_fts (node_id, title, scopes_text, invariants_text, l1_digest, body_markdown)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      fixture.id,
      fixture.title,
      fixture.scopes.join(" "),
      "ad_block_height_pt 244",
      "Standardizes feed ad height at 244pt.",
      fixture.body,
    );

    const ftsHits = db
      .prepare("SELECT node_id, bm25(nodes_fts) AS rank FROM nodes_fts WHERE nodes_fts MATCH ?")
      .all("244pt OR rhythm") as Array<{ node_id: string; rank: number }>;
    assert.equal(ftsHits.length, 1);
    assert.equal(ftsHits[0]?.node_id, "D116-ad-block-sizing");

    // Verify FTS5 delete by UNINDEXED node_id works cleanly
    db.prepare("DELETE FROM nodes_fts WHERE node_id = ?").run(fixture.id);
    const afterDelete = db
      .prepare("SELECT count(*) AS cnt FROM nodes_fts")
      .get() as { cnt: number };
    assert.equal(afterDelete.cnt, 0);

    // Verify node deletion cascades scopes and edges while preserving SHA256 digest cache
    db.prepare("DELETE FROM nodes WHERE id = ?").run(fixture.id);
    const scopeCount = db
      .prepare("SELECT count(*) AS cnt FROM node_scopes")
      .get() as { cnt: number };
    const edgeCount = db
      .prepare("SELECT count(*) AS cnt FROM node_edges")
      .get() as { cnt: number };
    const digestCount = db
      .prepare("SELECT count(*) AS cnt FROM node_digests")
      .get() as { cnt: number };
    assert.equal(scopeCount.cnt, 0);
    assert.equal(edgeCount.cnt, 0);
    assert.equal(digestCount.cnt, 1, "SHA256 digest cache must survive node table rebuilds");

    // Verify CHECK constraint rejects invalid digest sha
    assert.throws(() => {
      db.prepare(
        "INSERT INTO node_digests (node_id, content_sha256, l0_signature, l1_digest, l0_tokens, l1_tokens, l2_tokens, generator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run("bad", "short-sha", "l0", "l1", 1, 1, 1, "deterministic-v1", "2026-11-27T05:00:00Z");
    });

    // Sprint 10 (`D012` / `D013`, `WOS-86`): verify nullable `origin_kind`, `origin_workspace_id`,
    // and `origin_workspace_name` columns accept NULL + all 3 `NodeOriginKind` values and reject invalid values.
    const insertWithProvenance = db.prepare(`
      INSERT INTO nodes (
        id, workspace_id, vault_role, inherited, origin_kind, origin_workspace_id, origin_workspace_name,
        relative_path, source_ref, commit_sha, blob_sha, content_sha256, type, status, delivery,
        needs_review, title, owners_json, invariants_json, body_markdown, raw_markdown, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const [idx, originKind, originWsId, originWsName] of [
      [1, null, null, null],
      [2, "local", "wikiwiz", "WikiWiz"],
      [3, "inherited-parent", "acme-org", "Acme Org"],
      [4, "peer-workspace", "billing", "Billing Service"],
    ] as const) {
      insertWithProvenance.run(
        `prov-${idx}`,
        "wikiwiz",
        "product-workspace",
        originKind === null || originKind === "local" ? 0 : 1,
        originKind,
        originWsId,
        originWsName,
        `wiki/prov-${idx}.md`,
        "refs/heads/main",
        null,
        null,
        fixture.provenance.contentSha256,
        "note",
        "exploratory",
        null,
        0,
        `Provenance ${idx}`,
        "[]",
        "{}",
        "Body",
        "Raw",
        "2026-12-08T15:00:00.000Z",
      );
    }
    const storedPeer = db
      .prepare(
        "SELECT origin_kind, origin_workspace_id, origin_workspace_name FROM nodes WHERE id = ?",
      )
      .get("prov-4") as {
      origin_kind: string | null;
      origin_workspace_id: string | null;
      origin_workspace_name: string | null;
    };
    assert.deepEqual({ ...storedPeer }, {
      origin_kind: "peer-workspace",
      origin_workspace_id: "billing",
      origin_workspace_name: "Billing Service",
    });

    assert.throws(() => {
      insertWithProvenance.run(
        "prov-bad",
        "wikiwiz",
        "product-workspace",
        1,
        "remote-cloud",
        "bad",
        "Bad",
        "wiki/prov-bad.md",
        "refs/heads/main",
        null,
        null,
        fixture.provenance.contentSha256,
        "note",
        "exploratory",
        null,
        0,
        "Bad Provenance",
        "[]",
        "{}",
        "Body",
        "Raw",
        "2026-12-08T15:00:00.000Z",
      );
    });
  } finally {
    db.close();
  }
});

test("staging.sqlite and telemetry.sqlite DDLs execute and enforce partial unique dedup index", () => {
  const stagingDb = new DatabaseSync(":memory:");
  const telemetryDb = new DatabaseSync(":memory:");
  try {
    stagingDb.exec(getSidecarBootstrapSql("staging.sqlite"));
    telemetryDb.exec(getSidecarBootstrapSql("telemetry.sqlite"));

    const sub = CUT1_PROPOSAL_SUBMISSION_FIXTURE;
    const fp = "a".repeat(64);
    const insertProposal = stagingDb.prepare(`
      INSERT INTO proposals (
        proposal_id, fingerprint_sha256, operation, status, target_node_id,
        candidate_node_type, candidate_epistemic_status, target_relative_path,
        proposed_markdown, rationale, producer_id, model_tier, confidence,
        scopes_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertProposal.run(
      "prop_1",
      fp,
      sub.operation,
      "pending",
      sub.targetNodeId,
      sub.candidateNodeType,
      sub.candidateEpistemicStatus,
      sub.targetRelativePath,
      sub.proposedMarkdown,
      sub.rationale,
      sub.producerId,
      sub.modelTier,
      sub.confidence ?? null,
      JSON.stringify(sub.scopes ?? []),
      "2026-11-27T05:00:00Z",
      "2026-11-27T05:00:00Z",
    );

    // Duplicate pending fingerprint must fail partial unique index
    assert.throws(() => {
      insertProposal.run(
        "prop_2",
        fp,
        sub.operation,
        "pending",
        sub.targetNodeId,
        sub.candidateNodeType,
        sub.candidateEpistemicStatus,
        sub.targetRelativePath,
        sub.proposedMarkdown,
        sub.rationale,
        sub.producerId,
        sub.modelTier,
        sub.confidence ?? null,
        JSON.stringify(sub.scopes ?? []),
        "2026-11-27T05:01:00Z",
        "2026-11-27T05:01:00Z",
      );
    });

    // Once rejected, a new pending proposal with the same fingerprint is allowed
    stagingDb.prepare("UPDATE proposals SET status = 'rejected' WHERE proposal_id = ?").run("prop_1");
    insertProposal.run(
      "prop_3",
      fp,
      sub.operation,
      "pending",
      sub.targetNodeId,
      sub.candidateNodeType,
      sub.candidateEpistemicStatus,
      sub.targetRelativePath,
      sub.proposedMarkdown,
      sub.rationale,
      sub.producerId,
      sub.modelTier,
      sub.confidence ?? null,
      JSON.stringify(sub.scopes ?? []),
      "2026-11-27T05:02:00Z",
      "2026-11-27T05:02:00Z",
    );

    // Telemetry event + Context Miss FK
    telemetryDb.prepare(`
      INSERT INTO compile_events (
        event_id, workspace_id, caller_id, work_ref, audience_posture,
        source_ref, commit_sha, requested_scopes_json, query_text,
        token_budget, tokens_used, included_node_ids_json,
        tombstone_count, governing_hit_count, duration_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "evt_1",
      "wikiwiz",
      "dsh-session:1",
      "linear://WOS-2",
      "builder",
      "refs/heads/main",
      "a748d71",
      JSON.stringify(["path:Unknown.ts"]),
      null,
      6000,
      0,
      "[]",
      0,
      0,
      1.25,
      "2026-11-27T05:00:00Z",
    );

    telemetryDb.prepare(`
      INSERT INTO context_misses (
        miss_id, compile_event_id, workspace_id, reason,
        requested_scopes_json, work_ref, model_tier, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "miss_1",
      "evt_1",
      "wikiwiz",
      "zero-governing-nodes",
      JSON.stringify(["path:Unknown.ts"]),
      "linear://WOS-2",
      "economy",
      "2026-11-27T05:00:00Z",
    );

    const unresolved = telemetryDb
      .prepare("SELECT count(*) AS cnt FROM context_misses WHERE resolved_by_node_id IS NULL")
      .get() as { cnt: number };
    assert.equal(unresolved.cnt, 1);
  } finally {
    stagingDb.close();
    telemetryDb.close();
  }
});

test("ontology guards, scope parser, token estimator, and golden fixtures satisfy invariants", () => {
  assert.equal(NODE_TYPES.length, 18);
  assert.equal(EPISTEMIC_STATUSES.length, 6);
  assert.equal(DELIVERY_STATES.length, 4);
  assert.equal(LINK_VERBS.length, 8);

  for (const t of NODE_TYPES) assert.equal(isNodeType(t), true);
  for (const s of EPISTEMIC_STATUSES) assert.equal(isEpistemicStatus(s), true);
  for (const d of DELIVERY_STATES) assert.equal(isDeliveryState(d), true);
  for (const v of LINK_VERBS) assert.equal(isLinkVerb(v), true);

  assert.equal(isNodeType("unknown-type"), false);
  assert.equal(isScopeSelector("path:packages/core/**"), true);
  assert.equal(isScopeSelector("unknown:foo"), false);
  assert.equal(isScopeSelector("path:"), false);
  assert.deepEqual(parseScopeSelector("  domain:monetization "), {
    raw: "domain:monetization",
    namespace: "domain",
    pattern: "monetization",
  });

  assert.equal(isExternalWorkRefUri("linear://WOS-2"), true);
  assert.equal(isExternalWorkRefUri("wizwork://wave/1"), true);
  assert.equal(isExternalWorkRefUri("D001-hybrid-git-markdown-storage"), false);

  assert.equal(getGovernanceZone("note", "exploratory"), "autonomous-agent");
  assert.equal(getGovernanceZone("landmine", "exploratory"), "autonomous-agent");
  assert.equal(getGovernanceZone("landmine", "active-truth"), "human-ratified");
  assert.equal(getGovernanceZone("decision", "exploratory"), "human-ratified");

  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);

  assert.equal(
    formatSupersessionTombstone("D082", "D116"),
    "TOMBSTONE: D082 is superseded by D116. Ignore legacy references to D082.",
  );

  // Fixture nodes must be sorted lexicographically by id and have valid SHA256 hashes
  const ids = CUT1_FIXTURE_NODES.map((n) => n.id);
  assert.deepEqual(ids, [...ids].sort());
  assert.equal(CUT1_COMPILER_GOLDEN_CASES.length, 4);
});

test("Cut 3 ExecutionAdapter & Metabolism contracts, URI parsers, quarantine guards, and DSH project keys", () => {
  assert.deepEqual( parseLinearWorkRef("linear://wos-12"), {
    uri: "linear://WOS-12",
    scheme: "linear",
    externalId: "WOS-12",
    entityKind: "issue",
    teamKey: "WOS",
    number: 12,
  });
  assert.deepEqual(parseLinearWorkRef("  linear://P-wos-17 "), {
    uri: "linear://P-WOS-17",
    scheme: "linear",
    externalId: "P-WOS-17",
    entityKind: "project",
    teamKey: "WOS",
    number: 17,
  });
  assert.equal(parseLinearWorkRef("linear://WOS-0"), null);
  assert.equal(parseLinearWorkRef("linear://P-WOS-0"), null);
  assert.equal(parseLinearWorkRef("wizwork://WOS-12"), null);
  assert.equal(parseLinearWorkRef("WOS-12"), null);

  // AGENTS.md §6 quarantine title & label invariants
  assert.equal(
    sanitizeQuarantinedFindingTitle(CUT3_QUARANTINED_FINDING_FIXTURE.title),
    "[Triage] Stale delivery badge on spec-node-anatomy-and-ontology after Cut 1 completion",
  );
  assert.equal(
    sanitizeQuarantinedFindingTitle("[Frontier] [Triage] Drift in ContextPack Lens"),
    "[Triage] Drift in ContextPack Lens",
  );
  assert.throws(() => sanitizeQuarantinedFindingTitle("[Economy]   "));

  assert.deepEqual(
    sanitizeQuarantinedFindingLabels(["metabolism", "tier:economy", "TIER:FRONTIER", "Bug"]),
    ["Bug", "finding", "metabolism", "wikiwiz"],
  );

  // Exact match to @deepseek-ai/dsh-session-persistence-jsonl projectKey(cwd)
  assert.equal(
    encodeDshProjectKey("/Users/dev/projects/wikiwiz"),
    "--Users-dev-projects-wikiwiz--",
  );
  assert.equal(
    encodeDshProjectKey(
      "/Users/dev/Library/CloudStorage/Drive-dev@example.com/My Drive/Acme/Explore",
    ),
    "--Users-dev-Library-CloudStorage-Drive-dev~0040example.com-My~0020Drive-Acme-Explore--",
  );
  assert.throws(() => encodeDshProjectKey(""));

  for (const cadence of METABOLISM_CADENCES) {
    assert.equal(isMetabolismCadence(cadence), true);
  }
  assert.equal(isMetabolismCadence("hourly"), false);

  for (const status of METABOLISM_RUN_STATUSES) {
    assert.equal(isMetabolismRunStatus(status), true);
  }
  assert.equal(isExecutionEntityKind("issue"), true);
  assert.equal(isExecutionEntityKind("project"), true);
  assert.equal(isExecutionStateType("backlog"), true);
  assert.equal(HARVESTER_PLAYBOOK_NODE_ID, "playbook-session-and-receipt-harvesting");
  assert.deepEqual(DAILY_HARVESTER_TARGET_PROPOSAL_BAND, { min: 3, max: 7 });

  assert.equal(CUT3_COMPLETED_RECEIPT_FIXTURE.workRef.uri, "linear://WOS-12");
  assert.equal(CUT3_ESCALATION_RECEIPT_FIXTURE.resolved, true);
  assert.equal(CUT3_TRAJECTORY_SUMMARY_FIXTURE.frameCount, 238);
  assert.equal(CUT3_GIT_COMMIT_FIXTURE.defensiveComments.length, 1);
});

test("Sprint 4 D007 proposal baseFreshness, humanTurns stripping, and sessionWatermarkSeq cursor contracts", () => {
  assert.deepEqual(PROPOSAL_BASE_FRESHNESS_VALUES, ["fresh", "rebased", "stale-base"]);
  assert.equal(isProposalBaseFreshness("fresh"), true);
  assert.equal(isProposalBaseFreshness("rebased"), true);
  assert.equal(isProposalBaseFreshness("stale-base"), true);
  assert.equal(isProposalBaseFreshness("unknown"), false);

  const shaA = "a".repeat(64);
  const shaB = "b".repeat(64);
  assert.equal(
    computeProposalBaseFreshness({
      operation: "patch-node",
      baseContentSha256: shaA,
      currentHeadSha256: shaA,
    }),
    "fresh",
  );
  assert.equal(
    computeProposalBaseFreshness({
      operation: "patch-node",
      baseContentSha256: shaA,
      currentHeadSha256: shaB,
    }),
    "stale-base",
  );
  assert.equal(
    computeProposalBaseFreshness({
      operation: "patch-node",
      baseContentSha256: shaA,
      currentHeadSha256: null,
    }),
    "stale-base",
  );
  assert.equal(
    computeProposalBaseFreshness({
      operation: "create-node",
      baseContentSha256: null,
      currentHeadSha256: null,
    }),
    "fresh",
  );
  assert.equal(
    computeProposalBaseFreshness({
      operation: "create-node",
      baseContentSha256: null,
      currentHeadSha256: shaA,
    }),
    "stale-base",
  );
  assert.equal(
    computeProposalBaseFreshness({
      operation: "patch-node",
      baseContentSha256: null,
      currentHeadSha256: null,
    }),
    "stale-base",
  );

  assert.deepEqual(DSH_IGNORED_USER_MESSAGE_SOURCE_KINDS, [
    "agent-instructions",
    "wikiwiz-auto-context",
  ]);
  assert.equal(isIgnoredDshUserMessageSourceKind("wikiwiz-auto-context"), true);
  assert.equal(isIgnoredDshUserMessageSourceKind("agent-instructions"), true);
  assert.equal(isIgnoredDshUserMessageSourceKind("user"), false);

  assert.equal(
    stripSystemReminderBlocks(
      "<system-reminder>\nAuto context dump\n</system-reminder>\nLet's simplify the review card.\n<system-reminder>Time sampled</system-reminder>",
    ),
    "Let's simplify the review card.",
  );
  assert.equal(stripSystemReminderBlocks("<system-reminder>only reminder</system-reminder>"), "");

  const metaKey = formatSessionWatermarkMetaKey("wikiwiz", "sess-123");
  assert.equal(metaKey, "session_watermark:wikiwiz:sess-123");
  assert.throws(() => formatSessionWatermarkMetaKey("", "sess-123"));

  const serializedCursor = serializeSessionWatermarkCursor({
    workspaceId: "wikiwiz",
    sessionId: "sess-123",
    sessionWatermarkSeq: 95,
    updatedAt: "2026-12-03T15:30:00.000Z",
  });
  const parsedCursor = parseSessionWatermarkCursor(serializedCursor);
  assert.deepEqual(parsedCursor, {
    workspaceId: "wikiwiz",
    sessionId: "sess-123",
    sessionWatermarkSeq: 95,
    lastDistilledSeq: 95,
    updatedAt: "2026-12-03T15:30:00.000Z",
  });
  assert.equal(parseSessionWatermarkCursor("{bad-json"), null);
  assert.throws(() =>
    serializeSessionWatermarkCursor({
      workspaceId: "wikiwiz",
      sessionId: "sess-123",
      sessionWatermarkSeq: -2,
    }),
  );

  assert.equal(SPRINT4_TRAJECTORY_SUMMARY_FIXTURE.humanTurns?.length, 2);
  assert.equal(SPRINT4_TRAJECTORY_SUMMARY_FIXTURE.assistantConclusions?.length, 1);
  assert.equal(SPRINT4_TRAJECTORY_SUMMARY_FIXTURE.sessionWatermarkSeq, 95);
});

test("Sprint 5 D008 canonical vault resolver, Git ref fallbacks, and dirty overlay status contracts", async () => {
  assert.deepEqual(DEFAULT_GIT_REF_FALLBACKS, [
    "refs/heads/main",
    "refs/heads/master",
    "HEAD",
    "worktree",
  ]);

  // Modified, added, untracked, and renamed working-tree/index files overlay onto the base Git snapshot
  assert.equal(classifyPorcelainOverlayStatus(" M"), "overlay");
  assert.equal(classifyPorcelainOverlayStatus("M "), "overlay");
  assert.equal(classifyPorcelainOverlayStatus("MM"), "overlay");
  assert.equal(classifyPorcelainOverlayStatus("A "), "overlay");
  assert.equal(classifyPorcelainOverlayStatus("AM"), "overlay");
  assert.equal(classifyPorcelainOverlayStatus("??"), "overlay");
  assert.equal(classifyPorcelainOverlayStatus("R "), "overlay");

  // Deleted `.md` files (staged or unstaged) drop from the overlaid snapshot
  assert.equal(classifyPorcelainOverlayStatus(" D"), "delete");
  assert.equal(classifyPorcelainOverlayStatus("D "), "delete");
  assert.equal(classifyPorcelainOverlayStatus("MD"), "delete");
  assert.equal(classifyPorcelainOverlayStatus("AD"), "delete");

  // Crucial D001 invariant: clean unmodified or ignored files never overwrite refs/heads/main blobs
  assert.equal(classifyPorcelainOverlayStatus("  "), "ignore");
  assert.equal(classifyPorcelainOverlayStatus("!!"), "ignore");
  assert.equal(classifyPorcelainOverlayStatus(""), "ignore");

  // Verify GitTreeReadOptions & CanonicalVaultRootResolver re-export cleanly from compiler.js and index.js
  const compilerMod = await import("./compiler.js");
  assert.equal(typeof compilerMod.estimateTokens, "function");

  const readOpts: import("./compiler.js").GitTreeReadOptions = {
    workspaceRoot: "/tmp/repo",
    mode: "git-ref",
    overlayDirtyPrimaryWorktree: true,
    fallbackRefs: DEFAULT_GIT_REF_FALLBACKS,
    includeInherited: true,
  };
  assert.equal(readOpts.overlayDirtyPrimaryWorktree, true);
  assert.deepEqual(readOpts.fallbackRefs, DEFAULT_GIT_REF_FALLBACKS);

  const mockResolver: import("./index.js").CanonicalVaultRootResolver = (candidateDir, options) => {
    if (!candidateDir.trim() || (options?.maxAncestorDepth ?? 64) <= 0) {
      return null;
    }
    return candidateDir.includes("/.worktrees/")
      ? candidateDir.split("/.worktrees/")[0]!
      : candidateDir;
  };
  assert.equal(mockResolver("/repo/.worktrees/wos-52/packages/core"), "/repo");
  assert.equal(mockResolver(""), null);
});


/* ------------------------------------------------------------------------------------------------ */
/* Sprint 9 (`D012`, `WOS-78`): boundary modes, node origin, snapshot digest & guardrail coverage    */
/* ------------------------------------------------------------------------------------------------ */

function baseManifest(
  workspace: Partial<import("./ontology.js").WorkspaceManifest["workspace"]> = {},
): import("./ontology.js").WorkspaceManifest {
  return {
    schemaVersion: "0.1.0",
    workspace: {
      id: "wikiwiz",
      name: "WikiWiz",
      role: "product-workspace",
      nodesDir: "wiki",
      ...workspace,
    },
    storage: {
      canonicalRef: "refs/heads/main",
      derivedIndex: ".wikiwiz/index.sqlite",
      stagingStore: ".wikiwiz/staging.sqlite",
      telemetryStore: ".wikiwiz/telemetry.sqlite",
    },
    ontology: { packs: ["wizos-core-v1"] },
    modelTiers: { frontier: { posture: "f" }, economy: { posture: "e" } },
  };
}

function snapshotNode(
  id: string,
  provenance: Partial<import("./ontology.js").NodeProvenance> = {},
): import("./ontology.js").WikiNode {
  return {
    id,
    title: id,
    type: "note",
    status: "exploratory",
    owners: ["john"],
    scopes: [],
    invariants: {},
    links: {},
    body: "",
    rawMarkdown: "",
    wikilinks: [],
    provenance: {
      workspaceId: "wikiwiz",
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
      contentSha256: "a".repeat(64),
      relativePath: `wiki/${id}.md`,
      ...provenance,
    },
  };
}

function baseSnapshot(
  manifest = baseManifest(),
  nodes: readonly import("./ontology.js").WikiNode[] = [snapshotNode("D001")],
): import("./validation.js").VaultSnapshot {
  return {
    manifest,
    workspaceRoot: "/tmp/wikiwiz",
    sourceRef: "refs/heads/main",
    commitSha: "ada43b8",
    inheritedCommitSha: null,
    nodes,
    diagnostics: [],
  };
}

test("Sprint 9 D012 boundary modes resolve deterministically and preserve pre-D012 manifests", () => {
  assert.deepEqual(WORKSPACE_BOUNDARY_MODES, ["walled-garden", "inherits", "peers"]);
  assert.deepEqual(NODE_ORIGIN_KINDS, ["local", "inherited-parent", "peer-workspace"]);

  for (const mode of WORKSPACE_BOUNDARY_MODES) {
    assert.equal(isWorkspaceBoundaryMode(mode), true);
    assert.equal(resolveEffectiveBoundaryMode({ boundaryMode: mode }), mode);
  }
  assert.equal(isWorkspaceBoundaryMode("profile"), false);
  assert.equal(isWorkspaceBoundaryMode(undefined), false);

  // Explicit boundary mode always wins over inferred fields
  assert.equal(
    resolveEffectiveBoundaryMode({
      boundaryMode: "walled-garden",
      inheritsFrom: "~/org-vault",
      peers: ["../peer"],
    }),
    "walled-garden",
  );
  // peers beats inherits when both are configured (opt-in sibling links are the wider scope)
  assert.equal(
    resolveEffectiveBoundaryMode({ inheritsFrom: "~/org-vault", peers: ["../sibling"] }),
    "peers",
  );
  // Blank/whitespace peer entries never flip the mode
  assert.equal(
    resolveEffectiveBoundaryMode({ inheritsFrom: "~/org-vault", peers: ["   "] }),
    "inherits",
  );
  assert.equal(resolveEffectiveBoundaryMode({}), "walled-garden");
  assert.equal(resolveEffectiveBoundaryMode({ inheritsFrom: "" }), "walled-garden");

  for (const kind of NODE_ORIGIN_KINDS) assert.equal(isNodeOriginKind(kind), true);
  assert.equal(isNodeOriginKind("remote"), false);

  assert.equal(resolveNodeOriginKind({ originKind: "peer-workspace", inherited: true }), "peer-workspace");
  assert.equal(resolveNodeOriginKind({ inherited: true }), "inherited-parent");
  assert.equal(resolveNodeOriginKind({ inherited: false }), "local");
  assert.equal(resolveNodeOriginKind({ originKind: "invalid" as never, inherited: false }), "local");
});

test("Sprint 9 D012 computeUtf8Sha256Hex matches node:crypto across multi-block and unicode input", () => {
  const cases = [
    "",
    "a",
    "abc",
    "x".repeat(55),
    "x".repeat(56),
    "x".repeat(64),
    "x".repeat(1000),
    "caf\u00e9 \u{1f680} \u4e2d\u6587",
    JSON.stringify({ nodes: Array.from({ length: 40 }, (_, i) => `node-${i}`) }),
  ];
  for (const input of cases) {
    assert.equal(
      computeUtf8Sha256Hex(input),
      createHash("sha256").update(input, "utf8").digest("hex"),
      `sha256 mismatch for ${JSON.stringify(input.slice(0, 24))}`,
    );
  }
});

test("Sprint 9 D012 computeVaultSnapshotDigest is stable, order-independent and boundary-sensitive", () => {
  const first = snapshotNode("D001", { contentSha256: "1".repeat(64) });
  const second = snapshotNode("D002", {
    inherited: true,
    originKind: "inherited-parent",
    contentSha256: "2".repeat(64),
  });
  const base = baseSnapshot(baseManifest(), [second, first]);

  const digest = computeVaultSnapshotDigest(base);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, computeVaultSnapshotDigest(baseSnapshot(baseManifest(), [first, second])));

  // Boundary manifest fields change the digest
  for (const changed of [
    baseManifest({ boundaryMode: "peers", peers: ["../billing"] }),
    baseManifest({ boundaryMode: "inherits", inheritsFrom: "~/org-vault" }),
    baseManifest({ siloId: "work" }),
    baseManifest({ collectionId: "acme" }),
    baseManifest({ name: "WikiWiz Renamed" }),
  ]) {
    assert.notEqual(computeVaultSnapshotDigest(baseSnapshot(changed, [first, second])), digest);
  }

  // Peer ordering and duplicate entries never change the digest (deterministic dedup + sort)
  assert.equal(
    computeVaultSnapshotDigest(
      baseSnapshot(
        baseManifest({ boundaryMode: "peers", peers: ["../a", "../b", " ../a "] }),
        [first, second],
      ),
    ),
    computeVaultSnapshotDigest(
      baseSnapshot(
        baseManifest({ boundaryMode: "peers", peers: ["../b", "../a"] }),
        [first, second],
      ),
    ),
  );

  // Ref/commit, relativePath, and upstream workspace attribution each invalidate the digest
  assert.notEqual(
    computeVaultSnapshotDigest({ ...base, sourceRef: "worktree", commitSha: null }),
    digest,
  );
  assert.notEqual(
    computeVaultSnapshotDigest(
      baseSnapshot(baseManifest(), [
        snapshotNode("D001", { contentSha256: "1".repeat(64), relativePath: "wiki/specs/D001.md" }),
        second,
      ]),
    ),
    digest,
  );
  assert.notEqual(
    computeVaultSnapshotDigest(
      baseSnapshot(baseManifest(), [
        first,
        snapshotNode("D002", {
          inherited: true,
          originKind: "inherited-parent",
          originWorkspaceId: "acme-org",
          originWorkspaceName: "Acme Org",
          contentSha256: "2".repeat(64),
        }),
      ]),
    ),
    digest,
  );

  // Node content, origin kind and inheritance each change the digest
  assert.notEqual(
    computeVaultSnapshotDigest(
      baseSnapshot(baseManifest(), [
        snapshotNode("D001", { contentSha256: "9".repeat(64) }),
        second,
      ]),
    ),
    digest,
  );
  assert.notEqual(
    computeVaultSnapshotDigest(
      baseSnapshot(baseManifest(), [
        snapshotNode("D001", { inherited: true, originKind: "peer-workspace" }),
        second,
      ]),
    ),
    digest,
  );
  assert.notEqual(
    computeVaultSnapshotDigest(baseSnapshot(baseManifest(), [first])),
    digest,
  );
});

test("Sprint 9 D012 SessionGuardrailCoverage serializers dedupe, sort and round-trip canonical JSON", () => {
  assert.equal(SESSION_GUARDRAIL_COVERAGE_META_KEY_PREFIX, "guardrail_coverage:");
  assert.equal(
    formatSessionGuardrailCoverageMetaKey("wikiwiz", "sess-9"),
    "guardrail_coverage:wikiwiz:sess-9",
  );
  assert.throws(() => formatSessionGuardrailCoverageMetaKey("", "sess-9"));
  assert.throws(() => formatSessionGuardrailCoverageMetaKey("wikiwiz", "  "));

  assert.deepEqual(normalizeGuardrailCoverageValues(["b", " a ", "a", ""]), ["a", "b"]);
  assert.deepEqual(normalizeGuardrailCoverageValues(undefined), []);

  const serialized = serializeSessionGuardrailCoverage({
    workspaceId: "wikiwiz",
    sessionId: "sess-9",
    coveredPaths: ["packages/core/src/index.ts", " packages/core/src/index.ts ", "packages/cli/**"],
    coveredScopes: ["path:packages/core/**", "domain:storage-architecture", "not-a-scope" as never],
    postEditClean: true,
    horizonRuleRead: false,
    updatedAt: "2026-12-07T22:00:00.000Z",
  });
  const parsed = parseSessionGuardrailCoverage(serialized);
  assert.deepEqual(parsed, {
    workspaceId: "wikiwiz",
    sessionId: "sess-9",
    coveredPaths: ["packages/cli/**", "packages/core/src/index.ts"],
    coveredScopes: ["domain:storage-architecture", "path:packages/core/**"],
    postEditClean: true,
    horizonRuleRead: false,
    updatedAt: "2026-12-07T22:00:00.000Z",
  });

  // A legacy seven-key row keeps exactly those keys (no invented optional arrays)
  assert.deepEqual(Object.keys(JSON.parse(serialized) as object).sort(), [
    "coveredPaths",
    "coveredScopes",
    "horizonRuleRead",
    "postEditClean",
    "sessionId",
    "updatedAt",
    "workspaceId",
  ]);

  // Optional ledger arrays survive the round trip only when supplied
  const withLedger = parseSessionGuardrailCoverage(
    serializeSessionGuardrailCoverage({
      workspaceId: "wikiwiz",
      sessionId: "sess-9",
      inspectedNodeIds: ["D012", "D003", "D003"],
      pendingEditPaths: ["packages/core/src/contracts/validation.ts"],
      postEditClean: false,
      horizonRuleRead: true,
    }),
  );
  assert.deepEqual(withLedger?.inspectedNodeIds, ["D003", "D012"]);
  assert.deepEqual(withLedger?.pendingEditPaths, ["packages/core/src/contracts/validation.ts"]);
  assert.equal(withLedger?.postEditClean, false);
  assert.equal(withLedger?.horizonRuleRead, true);

  // Omitted postEditClean defaults to true when pendingEditPaths is empty/absent, and false when pending edits exist
  const defaultClean = parseSessionGuardrailCoverage(
    serializeSessionGuardrailCoverage({
      workspaceId: "wikiwiz",
      sessionId: "sess-clean",
      coveredPaths: ["packages/core/src/index.ts"],
    }),
  );
  assert.equal(defaultClean?.postEditClean, true);

  const defaultDirty = parseSessionGuardrailCoverage(
    serializeSessionGuardrailCoverage({
      workspaceId: "wikiwiz",
      sessionId: "sess-dirty",
      pendingEditPaths: ["packages/core/src/index.ts"],
    }),
  );
  assert.equal(defaultDirty?.postEditClean, false);

  assert.equal(parseSessionGuardrailCoverage(null), null);
  assert.equal(parseSessionGuardrailCoverage("{bad-json"), null);
  assert.equal(parseSessionGuardrailCoverage(JSON.stringify({ workspaceId: "" })), null);
  assert.throws(() => serializeSessionGuardrailCoverage({ workspaceId: "", sessionId: "s" }));
});

test("Sprint 12 D015 ratification commit modes, multi-harness transcript IDs & capture checkpoint ledger", () => {
  assert.deepEqual(RATIFICATION_COMMIT_MODES, ["manual", "commit-on-ratify", "wiki-branch"]);
  assert.equal(DEFAULT_RATIFICATION_COMMIT_MODE, "manual");
  for (const mode of RATIFICATION_COMMIT_MODES) {
    assert.equal(isRatificationCommitMode(mode), true);
  }
  assert.equal(isRatificationCommitMode("auto-push"), false);

  assert.deepEqual(TRANSCRIPT_HARNESS_IDS, ["dsh", "antigravity", "claude-code", "codex", "cursor"]);
  for (const harness of TRANSCRIPT_HARNESS_IDS) {
    assert.equal(isTranscriptHarnessId(harness), true);
  }
  assert.equal(isTranscriptHarnessId("unknown-harness"), false);

  assert.equal(SESSION_CAPTURE_CHECKPOINT_META_KEY_PREFIX, "capture_checkpoint:");
  assert.equal(
    formatSessionCaptureCheckpointMetaKey("wizmodget-com", "sess-12"),
    "capture_checkpoint:wizmodget-com:sess-12",
  );
  assert.throws(() => formatSessionCaptureCheckpointMetaKey("", "sess-12"));
  assert.throws(() => formatSessionCaptureCheckpointMetaKey("wizmodget-com", "   "));

  const serialized = serializeSessionCaptureCheckpoint({
    workspaceId: "wizmodget-com",
    sessionId: "sess-12",
    editedPaths: ["wrangler.jsonc", "index.html", "wrangler.jsonc"],
    committedShas: ["abc1234", "def5678", "abc1234"],
    capturedNodeIds: ["landmine-cf-dns"],
    proposedNodeIds: ["home", "architecture-static-site-layout"],
    lastCheckedHeadSha: "def5678",
    lastCheckedDiffDigest: "0123456789abcdef",
    lastCheckedTranscriptSeq: 14,
    lastStopPromptedAt: "2026-12-09T20:00:00.000Z",
    stopPromptCount: 1,
    updatedAt: "2026-12-09T20:01:00.000Z",
  });
  const parsed = parseSessionCaptureCheckpoint(serialized);
  assert.deepEqual(parsed, {
    workspaceId: "wizmodget-com",
    sessionId: "sess-12",
    editedPaths: ["index.html", "wrangler.jsonc"],
    committedShas: ["abc1234", "def5678"],
    capturedNodeIds: ["landmine-cf-dns"],
    proposedNodeIds: ["architecture-static-site-layout", "home"],
    lastCheckedHeadSha: "def5678",
    lastCheckedDiffDigest: "0123456789abcdef",
    lastCheckedTranscriptSeq: 14,
    lastStopPromptedAt: "2026-12-09T20:00:00.000Z",
    stopPromptCount: 1,
    updatedAt: "2026-12-09T20:01:00.000Z",
  });

  assert.equal(parseSessionCaptureCheckpoint(null), null);
  assert.equal(parseSessionCaptureCheckpoint("{bad-json"), null);
  assert.equal(parseSessionCaptureCheckpoint(JSON.stringify({ workspaceId: "" })), null);
  assert.throws(() => serializeSessionCaptureCheckpoint({ workspaceId: "", sessionId: "s" }));
});

test("Sprint 15 D018-D024 storage modes, recent_changes DDL, approvals, brief V2 & directional connections", () => {
  // D018 storage enums & guards
  assert.deepEqual(STORAGE_MODES, ["managed-separate", "in-repo"]);
  assert.deepEqual(IN_REPO_HISTORY_MODES, ["with-project", "auto-background"]);
  assert.deepEqual(BACKUP_SCOPES, ["unified", "dedicated"]);
  assert.deepEqual(SYNC_HEALTH_STATES, ["idle", "syncing", "synced", "paused", "conflict"]);
  assert.equal(TWO_TIER_UNDO_QUIET_WINDOW_MS, 7000);
  for (const mode of STORAGE_MODES) assert.equal(isStorageMode(mode), true);
  for (const mode of IN_REPO_HISTORY_MODES) assert.equal(isInRepoHistoryMode(mode), true);
  for (const scope of BACKUP_SCOPES) assert.equal(isBackupScope(scope), true);
  for (const state of SYNC_HEALTH_STATES) assert.equal(isSyncHealthState(state), true);
  assert.equal(isStorageMode("cloud"), false);
  assert.equal(isSyncHealthState("broken"), false);

  // D019 approval presets, 5 categories, hard floor & effective resolver
  assert.deepEqual(APPROVAL_PRESETS, ["strict", "balanced", "hands-off"]);
  assert.equal(DEFAULT_APPROVAL_PRESET, "balanced");
  assert.equal(APPROVAL_CATEGORIES.length, 5);
  assert.deepEqual(APPROVAL_CATEGORIES, [
    "housekeeping",
    "factual-operational",
    "verified-runtime-traps",
    "user-directed-chat",
    "core-governance",
  ]);
  assert.deepEqual(APPROVAL_CATEGORY_ACTIONS, ["auto-save", "inbox"]);
  assert.deepEqual(ALWAYS_INBOX_HARD_FLOOR_REASONS, [
    "ratified-deletion-or-archive",
    "contradiction",
    "multi-author-sync-conflict",
  ]);
  assert.equal(AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO, 0.3);
  assert.deepEqual(CORE_LAW_NODE_TYPES, ["vision", "principle", "non-goal", "decision"]);
  assert.deepEqual(ROUTING_TIERS, ["scratch", "auto-saved", "inbox"]);
  for (const preset of APPROVAL_PRESETS) assert.equal(isApprovalPreset(preset), true);
  for (const cat of APPROVAL_CATEGORIES) assert.equal(isApprovalCategory(cat), true);
  for (const act of APPROVAL_CATEGORY_ACTIONS) assert.equal(isApprovalCategoryAction(act), true);
  for (const tier of ROUTING_TIERS) assert.equal(isRoutingTier(tier), true);
  for (const origin of RECENT_CHANGE_ORIGINS) assert.equal(isRecentChangeOrigin(origin), true);
  assert.equal(isApprovalPreset("yolo"), false);
  assert.equal(isApprovalCategory("unknown"), false);
  assert.equal(isRoutingTier("discard"), false);

  assert.equal(resolveEffectiveApprovalCategoryAction(undefined, "housekeeping"), "auto-save");
  assert.equal(resolveEffectiveApprovalCategoryAction(undefined, "core-governance"), "inbox");
  assert.deepEqual(resolveEffectiveApprovalMap({ preset: "strict" }), APPROVAL_PRESET_CATEGORY_DEFAULTS.strict);
  assert.deepEqual(
    resolveEffectiveApprovalMap({
      preset: "balanced",
      categoryOverrides: { "factual-operational": "inbox", "core-governance": "auto-save" },
    }),
    {
      housekeeping: "auto-save",
      "factual-operational": "inbox",
      "verified-runtime-traps": "auto-save",
      "user-directed-chat": "auto-save",
      "core-governance": "auto-save",
    },
  );

  // D020 reason pills & ProposalBriefV2 comparison modes
  assert.equal(PROPOSAL_REASON_PILLS.length, 11);
  for (const pill of PROPOSAL_REASON_PILLS) assert.equal(isProposalReasonPill(pill), true);
  assert.equal(isProposalReasonPill("bogus-pill"), false);
  assert.deepEqual(PROPOSAL_BRIEF_V2_COMPARISON_MODES, ["proposed", "before-after"]);
  assert.equal(isProposalBriefV2ComparisonMode("proposed"), true);
  assert.equal(isProposalBriefV2ComparisonMode("before-after"), true);
  assert.equal(isProposalBriefV2ComparisonMode("rendered"), false);

  const brief: import("./proposals.js").ProposalBriefV2 = {
    reasonPill: "large-rewrite",
    originLabel: "From chat · 2m ago",
    summary: "Replaces the binary Inbox gate with three routing tiers.",
    impactLines: ["Removes 44% of this section — held for your check"],
    defaultComparisonMode: "before-after",
    groupKey: "spec-context-compiler-and-metabolism",
    deletionRatio: 0.44,
    removedParagraphCount: 1,
  };
  const approveReceipt: import("./proposals.js").ProposalDirectApproveReceipt = {
    proposalId: "prop_1",
    targetNodeId: "spec-context-compiler-and-metabolism",
    targetRelativePath: "wiki/specs/spec-context-compiler-and-metabolism.md",
    changeId: "chg_1",
    undoQuietWindowUntil: "2026-12-16T23:25:07.000Z",
    approvedAt: "2026-12-16T23:25:00.000Z",
    approvedBy: "john",
  };
  const undoReceipt: import("./proposals.js").ProposalUndoReceipt = {
    changeId: "chg_1",
    proposalId: "prop_1",
    targetNodeId: "spec-context-compiler-and-metabolism",
    targetRelativePath: "wiki/specs/spec-context-compiler-and-metabolism.md",
    mode: "instant",
    restoredPriorContent: true,
    restoreCommitSha: null,
    undoneAt: "2026-12-16T23:25:03.000Z",
  };
  assert.equal(brief.reasonPill, "large-rewrite");
  assert.equal(approveReceipt.changeId, undoReceipt.changeId);

  // D018 + D019 + D021/D024 manifest fields alongside legacy boundary YAML fields
  const sprint15Manifest: import("./ontology.js").WorkspaceManifest = {
    ...baseManifest({ boundaryMode: "peers", peers: ["../legacy-peer"] }),
    storage: {
      canonicalRef: "refs/heads/main",
      derivedIndex: ".wikiwiz/index.sqlite",
      stagingStore: ".wikiwiz/staging.sqlite",
      telemetryStore: ".wikiwiz/telemetry.sqlite",
      mode: "managed-separate",
      managedVaultPath: "/tmp/managed/wikiwiz",
      backup: { enabled: true, scope: "unified", remoteUrl: "git@example.com:user/vaults.git" },
    },
    approvals: {
      preset: "balanced",
      categoryOverrides: { housekeeping: "auto-save" },
    },
    connections: [
      {
        targetWorkspaceId: "acme-org",
        targetWorkspaceName: "Acme Org",
        activeReadsPeer: true,
        peerReadsActive: false,
      },
    ],
  };
  assert.equal(sprint15Manifest.storage.mode, "managed-separate");
  assert.equal(sprint15Manifest.approvals?.preset, "balanced");
  assert.equal(sprint15Manifest.connections?.[0]?.activeReadsPeer, true);

  // D018 recent_changes SQLite DDL inside staging.sqlite bootstrap & standalone constant
  const stagingDb = new DatabaseSync(":memory:");
  try {
    stagingDb.exec(getSidecarBootstrapSql("staging.sqlite"));
    // Idempotent re-apply
    stagingDb.exec(RECENT_CHANGES_SQLITE_DDL);

    const columns = (
      stagingDb.prepare("PRAGMA table_info(recent_changes)").all() as Array<{ name: string }>
    ).map((row) => row.name);
    for (const requiredCol of [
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
    ]) {
      assert.ok(columns.includes(requiredCol), `missing recent_changes column ${requiredCol}`);
    }

    const insertMinimal = stagingDb.prepare(`
      INSERT INTO recent_changes (
        change_id, node_id, relative_path, tier, category, summary,
        before_markdown, after_markdown, git_commit_sha, undone_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMinimal.run(
      "chg_1",
      "env-fact-node",
      "wiki/env-facts/env-fact-node.md",
      "auto-saved",
      "factual-operational",
      "Updated minimum Node version to 22.5.",
      "# Old\n",
      "# New\n",
      null,
      null,
      "2026-12-16T23:20:00.000Z",
    );
    // Net-new file allows NULL before_markdown
    insertMinimal.run(
      "chg_2",
      "landmine-new",
      "wiki/landmines/landmine-new.md",
      "auto-saved",
      "verified-runtime-traps",
      "Added verified trap.",
      null,
      "# Trap\n",
      "a".repeat(40),
      "2026-12-16T23:21:00.000Z",
      "2026-12-16T23:20:30.000Z",
    );

    const activeCount = stagingDb
      .prepare("SELECT count(*) AS cnt FROM recent_changes WHERE undone_at IS NULL")
      .get() as { cnt: number };
    assert.equal(activeCount.cnt, 1);

    // Invalid tier rejected
    assert.throws(() => {
      insertMinimal.run(
        "chg_bad_tier",
        "n",
        "wiki/n.md",
        "invalid-tier",
        null,
        "bad",
        null,
        null,
        null,
        null,
        "2026-12-16T23:22:00.000Z",
      );
    });
    // Invalid category rejected
    assert.throws(() => {
      insertMinimal.run(
        "chg_bad_cat",
        "n",
        "wiki/n.md",
        "auto-saved",
        "unknown-category",
        "bad",
        null,
        null,
        null,
        null,
        "2026-12-16T23:22:00.000Z",
      );
    });

    const indexes = (
      stagingDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'recent_changes'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.ok(indexes.includes("idx_recent_changes_created"));
    assert.ok(indexes.includes("idx_recent_changes_node"));
    assert.ok(indexes.includes("idx_recent_changes_active"));
  } finally {
    stagingDb.close();
  }
});

test("Sprint 18 WOS-190 3-way proposal auto-rebase, additive patch, CAS review & immutable ProposalStatus contracts", () => {
  // WOS-171 human contract ruling: ProposalStatus & ProposalReviewDecision stay immutable
  assert.deepEqual(PROPOSAL_STATUSES, [
    "pending",
    "accepted",
    "edited-and-accepted",
    "rejected",
    "superseded",
  ]);
  assert.deepEqual(PROPOSAL_REVIEW_DECISIONS, ["accept", "edit-and-ratify", "reject"]);

  // Rebase statuses & review resolutions
  assert.deepEqual(PROPOSAL_REBASE_STATUSES, [
    "up-to-date",
    "auto-rebased",
    "conflict",
    "missing-ancestor",
  ]);
  for (const status of PROPOSAL_REBASE_STATUSES) {
    assert.equal(isProposalRebaseStatus(status), true);
  }
  assert.equal(isProposalRebaseStatus("unknown"), false);

  assert.deepEqual(PROPOSAL_REVIEW_RESOLUTIONS, ["rebased", "keep-both", "manual-combine"]);
  for (const resolution of PROPOSAL_REVIEW_RESOLUTIONS) {
    assert.equal(isProposalReviewResolution(resolution), true);
  }
  assert.equal(isProposalReviewResolution("force-overwrite"), false);

  // computeProposalBaseFreshness maps evaluated rebaseStatus while staying SHA-backward-compatible
  const shaA = "a".repeat(64);
  const shaB = "b".repeat(64);
  assert.equal(
    computeProposalBaseFreshness({
      operation: "patch-node",
      baseContentSha256: shaA,
      currentHeadSha256: shaB,
      rebaseStatus: "auto-rebased",
    }),
    "rebased",
  );
  assert.equal(
    computeProposalBaseFreshness({
      operation: "patch-node",
      baseContentSha256: shaA,
      currentHeadSha256: shaB,
      rebaseStatus: "conflict",
    }),
    "stale-base",
  );
  assert.equal(
    computeProposalBaseFreshness({
      operation: "patch-node",
      baseContentSha256: shaA,
      currentHeadSha256: shaB,
      rebaseStatus: "missing-ancestor",
    }),
    "stale-base",
  );
  assert.equal(
    computeProposalBaseFreshness({
      operation: "patch-node",
      baseContentSha256: shaA,
      currentHeadSha256: shaA,
      rebaseStatus: "up-to-date",
    }),
    "fresh",
  );

  // Additive structuredPatch modes & runtime guard
  assert.deepEqual(PROPOSAL_ADDITIVE_PATCH_MODES, [
    "append-section",
    "append-to-section",
    "append-document-end",
  ]);
  for (const mode of PROPOSAL_ADDITIVE_PATCH_MODES) {
    assert.equal(isProposalAdditivePatchMode(mode), true);
  }
  assert.equal(isProposalAdditivePatchMode("replace-whole-file"), false);

  const validAdditive: import("./proposals.js").ProposalAdditiveStructuredPatch = {
    kind: "additive-section",
    mode: "append-section",
    heading: "## Rate limit fallback",
    captureTitle: "Rate limit fallback",
    sectionBody: "Retry with exponential backoff after 429 responses.",
    captureKind: "decision-hint",
    addedScopes: ["path:packages/runtime/**"],
  };
  assert.equal(isProposalAdditiveStructuredPatch(validAdditive), true);
  assert.equal(
    isProposalAdditiveStructuredPatch({
      kind: "additive-append",
      mode: "append-to-section",
      targetSectionHeading: "## Notes",
      sectionBody: "- Preserve nav_title and topic on rebase.",
    }),
    true,
  );
  assert.equal(
    isProposalAdditiveStructuredPatch({
      kind: "additive-section",
      mode: "append-section",
      sectionBody: "   ",
    }),
    false,
  );
  assert.equal(
    isProposalAdditiveStructuredPatch({
      kind: "multi-author-sync-conflict",
      mode: "append-section",
      sectionBody: "body",
    }),
    false,
  );

  // Shared 3-way merger, rebase evaluation, and CAS review contract shapes
  const mergeInput: import("./proposals.js").ThreeWayMarkdownMergeInput = {
    baseMarkdown: "---\nid: spec-a\n---\n\n# Spec A\n\nBase body.\n",
    currentMarkdown: "---\nid: spec-a\nnav_title: \"Spec A\"\n---\n\n# Spec A\n\nBase body.\n\n## Note 1\n\nFirst note.\n",
    proposedMarkdown: "---\nid: spec-a\n---\n\n# Spec A\n\nBase body.\n\n## Note 2\n\nSecond note.\n",
    structuredPatch: validAdditive,
  };
  const mergeFn: import("./proposals.js").ThreeWayMarkdownMerger = (input) => ({
    clean: true,
    mergedMarkdown: `${input.currentMarkdown}\n## Note 2\n\nSecond note.\n`,
    theirsPreferredMarkdown: input.proposedMarkdown,
    keepBothMarkdown: `${input.currentMarkdown}\n## Note 2\n\nSecond note.\n`,
    conflictingSections: [],
    autoMergedSectionCount: 1,
    frontmatterConflict: false,
  });
  const mergeResult = mergeFn(mergeInput);
  assert.equal(mergeResult.clean, true);
  assert.equal(mergeResult.autoMergedSectionCount, 1);

  const evaluation: import("./proposals.js").ProposalRebaseEvaluation = {
    baseFreshness: "rebased",
    rebaseStatus: "auto-rebased",
    ancestorSource: "proposal-base-markdown",
    headContentSha256: shaB,
    rebasedMarkdown: mergeResult.mergedMarkdown,
    keepBothMarkdown: null,
    conflictSections: [],
    autoMergedSectionCount: 1,
    frontmatterConflict: false,
  };
  assert.equal(evaluation.baseFreshness, "rebased");

  const casReview: import("./proposals.js").ProposalReviewInput = {
    proposalId: "prop_1",
    decision: "accept",
    reviewer: "john",
    expectedHeadSha256: shaB,
    resolution: "rebased",
  };
  assert.equal(casReview.expectedHeadSha256, shaB);
  assert.equal(casReview.resolution, "rebased");

  // SQLite proposals table in STAGING_SQLITE_DDL & schema.sql persists nullable base_markdown & structured_patch_json
  const stagingDb = new DatabaseSync(":memory:");
  try {
    stagingDb.exec(getSidecarBootstrapSql("staging.sqlite"));
    const cols = (
      stagingDb.prepare("PRAGMA table_info(proposals)").all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.ok(cols.includes("base_markdown"), "proposals table must include nullable base_markdown");
    assert.ok(
      cols.includes("structured_patch_json"),
      "proposals table must include nullable structured_patch_json",
    );

    const insertWithBase = stagingDb.prepare(`
      INSERT INTO proposals (
        proposal_id, fingerprint_sha256, operation, status, target_node_id,
        candidate_node_type, candidate_epistemic_status, target_relative_path,
        base_content_sha256, base_markdown, proposed_markdown, structured_patch_json,
        rationale, producer_id, model_tier, scopes_json, created_at, updated_at
      ) VALUES (?, ?, 'patch-node', 'pending', 'spec-a', 'spec', 'active-truth', 'wiki/specs/spec-a.md',
        ?, ?, ?, ?, 'Append rate limit note', 'wikiwiz_capture', 'economy', '[]',
        '2026-12-21T17:00:00.000Z', '2026-12-21T17:00:00.000Z')
    `);
    insertWithBase.run(
      "prop_s18_1",
      "c".repeat(64),
      shaA,
      mergeInput.baseMarkdown,
      mergeInput.proposedMarkdown,
      JSON.stringify(validAdditive),
    );
    const saved = stagingDb
      .prepare("SELECT base_markdown, structured_patch_json FROM proposals WHERE proposal_id = ?")
      .get("prop_s18_1") as { base_markdown: string | null; structured_patch_json: string | null };
    assert.equal(saved.base_markdown, mergeInput.baseMarkdown);
    assert.deepEqual(JSON.parse(saved.structured_patch_json ?? "null"), validAdditive);

    // Invalid JSON in structured_patch_json is rejected by CHECK(json_valid(...))
    assert.throws(() => {
      insertWithBase.run(
        "prop_s18_bad_json",
        "d".repeat(64),
        shaA,
        null,
        mergeInput.proposedMarkdown,
        "{not-valid-json",
      );
    });
  } finally {
    stagingDb.close();
  }
});

test("Sprint 19 WOS-201 contracts: sweep_run_id DDL & migration, D019 Tripwire fence, search weights, transition receipts, sweeper meta & corpus audit seams", () => {
  // 1. D019 untrusted-transcript Tripwire fence
  assert.deepEqual(UNTRUSTED_TRANSCRIPT_PRODUCERS, [
    "daily-harvester",
    "host-session-distiller",
    "wikiwiz-sweeper",
  ]);
  assert.deepEqual(TRIPWIRE_GUARDRAIL_NODE_TYPES, ["landmine", "decision"]);
  for (const producer of UNTRUSTED_TRANSCRIPT_PRODUCERS) {
    assert.equal(isUntrustedTranscriptProducer(producer), true);
  }
  assert.equal(isUntrustedTranscriptProducer("human-editor"), false);
  for (const nodeType of TRIPWIRE_GUARDRAIL_NODE_TYPES) {
    assert.equal(isTripwireGuardrailNodeType(nodeType), true);
  }
  assert.equal(isTripwireGuardrailNodeType("playbook"), false);

  assert.equal(
    requiresUntrustedTranscriptTripwireInbox({
      producerId: "wikiwiz-sweeper",
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
    }),
    true,
  );
  assert.equal(
    requiresUntrustedTranscriptTripwireInbox({
      producerId: "daily-harvester",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "ratified-decision",
    }),
    true,
  );
  assert.equal(
    requiresUntrustedTranscriptTripwireInbox({
      producerId: "host-session-distiller",
      candidateNodeType: "playbook",
      candidateEpistemicStatus: "active-truth",
    }),
    false,
  );
  assert.equal(
    requiresUntrustedTranscriptTripwireInbox({
      producerId: "wikiwiz_capture",
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
    }),
    false,
  );

  // 2. Search ranking multipliers, field weights, hub cap & glossary synonym types
  assert.ok(
    SEARCH_AUTHORITY_MULTIPLIERS["ratified-decision"] > SEARCH_AUTHORITY_MULTIPLIERS["active-truth"],
  );
  assert.ok(
    SEARCH_AUTHORITY_MULTIPLIERS["active-truth"] > SEARCH_AUTHORITY_MULTIPLIERS.exploratory,
  );
  assert.ok(SEARCH_AUTHORITY_MULTIPLIERS.exploratory > SEARCH_AUTHORITY_MULTIPLIERS.superseded);
  assert.ok(SEARCH_FIELD_WEIGHTS.title > SEARCH_FIELD_WEIGHTS.bodyMarkdown);
  assert.equal(SEARCH_INBOUND_HUB_BONUS_CAP, 0.25);
  assert.equal(MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN, 3);

  const glossaryEntry: import("./storage.js").GlossaryAliasEntry = {
    canonicalTerm: "context compiler",
    aliases: ["pack compiler", "four-stage compiler"],
    sourceNodeId: "glossary-core-terms",
  };
  const synonymMap: import("./storage.js").GlossarySynonymMap = {
    "pack compiler": ["context compiler"],
  };
  const ftsQuery: import("./storage.js").FtsSearchQuery = {
    queryText: "pack compiler",
    includeRetired: false,
  };
  assert.equal(glossaryEntry.aliases.length, 2);
  assert.equal(synonymMap["pack compiler"]?.[0], "context compiler");
  assert.equal(ftsQuery.includeRetired, false);

  // 3. Distillation transition receipts & batch constants
  assert.equal(DISTILLATION_BATCH_MAX_CHARS, 12_000);
  assert.equal(MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE, 24);
  assert.equal(TOOL_TRANSITION_EXCERPT_MAX_CHARS, 400);
  assert.deepEqual(TOOL_TRANSITION_OUTCOMES, ["resolved", "mitigated"]);
  assert.equal(isToolTransitionOutcome("resolved"), true);
  assert.equal(isToolTransitionOutcome("mitigated"), true);
  assert.equal(isToolTransitionOutcome("failed"), false);

  const receipt: import("./metabolism.js").ToolTransitionReceipt = {
    commandOrTool: "bash",
    errorExcerpt: "ERR_SQLITE_ERROR: double-quoted string literal",
    recoveryExcerpt: "Switched to single-quoted SQL string literal",
    outcome: "resolved",
    seq: 42,
    targetPath: "packages/core/src/contracts/ddl.ts",
    provenanceUri: "dsh://session/abc",
  };
  assert.equal(receipt.outcome, "resolved");

  // 4. Sweeper continuity journal, ambient signals, lease & landmine friction meta keys
  assert.equal(SWEEP_JOURNAL_META_KEY_PREFIX, "sweep_journal:");
  assert.equal(SWEEP_JOURNAL_MAX_ENTRIES, 25);
  assert.equal(formatSweepJournalMetaKey("wikiwiz"), "sweep_journal:wikiwiz");
  assert.equal(AMBIENT_SIGNAL_META_KEY_PREFIX, "ambient_signal:");
  assert.equal(AMBIENT_SIGNAL_PROMOTION_THRESHOLD, 2);
  assert.equal(formatAmbientSignalMetaKey("wikiwiz", "sqlite-dqs"), "ambient_signal:wikiwiz:sqlite-dqs");
  assert.equal(SWEEP_LEASE_META_KEY_PREFIX, "sweep_lease:");
  assert.equal(SWEEP_LEASE_DEFAULT_TTL_MS, 10 * 60 * 1000);
  assert.equal(formatSweepLeaseMetaKey("wikiwiz"), "sweep_lease:wikiwiz");
  assert.equal(LANDMINE_FRICTION_META_KEY_PREFIX, "landmine_friction:");
  assert.equal(CODE_OVER_DOC_FRICTION_THRESHOLD, 5);
  assert.equal(
    formatLandmineFrictionMetaKey("wikiwiz", "landmine-dqs"),
    "landmine_friction:wikiwiz:landmine-dqs",
  );

  // 5. Symbol staleness, semantic contradictions & vault entropy audit shapes
  assert.deepEqual(SYMBOL_STALENESS_MATCH_KINDS, ["file-path", "code-symbol"]);
  assert.deepEqual(SYMBOL_STALENESS_CHANGE_KINDS, ["deleted", "renamed", "symbol-removed"]);
  assert.deepEqual(SEMANTIC_CONTRADICTION_SEVERITIES, ["high", "medium"]);
  assert.equal(VAULT_ENTROPY_MICRO_LANDMINE_CLUSTER_THRESHOLD, 4);
  assert.equal(VAULT_ENTROPY_AMENDMENT_CHAIN_THRESHOLD, 3);
  assert.deepEqual(VAULT_ENTROPY_FINDING_KINDS, [
    "micro-landmine-cluster",
    "amendment-chain",
    "code-over-doc",
  ]);

  const entropyReport: import("./metabolism.js").VaultEntropyReport = {
    generatedAt: "2026-12-23T05:00:00.000Z",
    metrics: {
      microLandmineClusters: 1,
      amendmentChains: 1,
      codeOverDocCandidates: 1,
    },
    findings: [
      {
        kind: "code-over-doc",
        summary: "Landmine hit 6 times in recent sessions.",
        suggestedAction: "Enforce via lint rule.",
        nodeIds: ["landmine-dqs"],
        scope: "path:packages/core/**",
      },
    ],
    totalLiveNodes: 42,
    landmineCount: 10,
  };
  assert.equal(entropyReport.findings.length, 1);

  // 6. recent_changes.sweep_run_id DDL + index + legacy ALTER TABLE migration
  assert.equal(
    RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL,
    "ALTER TABLE recent_changes ADD COLUMN sweep_run_id TEXT;",
  );
  assert.match(RECENT_CHANGES_SWEEP_RUN_ID_INDEX_SQL, /idx_recent_changes_sweep_run_id/);

  const freshDb = new DatabaseSync(":memory:");
  try {
    freshDb.exec(getSidecarBootstrapSql("staging.sqlite"));
    const cols = (
      freshDb.prepare("PRAGMA table_info(recent_changes)").all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.ok(cols.includes("sweep_run_id"), "fresh recent_changes must include sweep_run_id");
    const indexes = (
      freshDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'recent_changes'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.ok(indexes.includes("idx_recent_changes_sweep_run_id"));
  } finally {
    freshDb.close();
  }

  // Legacy pre-Sprint-19 recent_changes table migrates cleanly via exported migration SQL
  const legacyDb = new DatabaseSync(":memory:");
  try {
    legacyDb.exec(`
      CREATE TABLE recent_changes (
        change_id TEXT PRIMARY KEY NOT NULL,
        node_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        tier TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    legacyDb.exec(RECENT_CHANGES_SWEEP_RUN_ID_MIGRATION_SQL);
    legacyDb.exec(RECENT_CHANGES_SWEEP_RUN_ID_INDEX_SQL);
    legacyDb
      .prepare(
        "INSERT INTO recent_changes (change_id, node_id, relative_path, tier, summary, created_at, sweep_run_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "chg_sweep_1",
        "note-1",
        "wiki/notes/note-1.md",
        "auto-saved",
        "Sweeper archived promoted note",
        "2026-12-23T05:00:00.000Z",
        "sweep_run_001",
      );
    const row = legacyDb
      .prepare("SELECT sweep_run_id FROM recent_changes WHERE change_id = ?")
      .get("chg_sweep_1") as { sweep_run_id: string | null };
    assert.equal(row.sweep_run_id, "sweep_run_001");
  } finally {
    legacyDb.close();
  }
});
