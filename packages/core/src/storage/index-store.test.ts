/**
 * Offline unit tests for the disposable derived index store (`index.sqlite`).
 *
 * Covers `wiki/specs/spec-sqlite-ddl-v1.md` §2:
 * - transactional graph rebuild from `CUT1_FIXTURE_SNAPSHOT` (nodes, scopes, typed edges, prose
 *   wikilinks, FTS5 rows, `index_meta`);
 * - content-addressed digest cache reuse / recomputation / stale-row garbage collection;
 * - complete `WikiNode` reconstruction, inbound vs. outbound edge traversal, namespace scopes;
 * - safe, bm25-ordered FTS5 lexical search with allowlist/exclusion filters and limit clamping;
 * - `:memory:` and temporary file-backed `.wikiwiz/index.sqlite` reopen persistence.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  CUT1_FIXTURE_COMMIT_SHA,
  CUT1_FIXTURE_INHERITED_COMMIT_SHA,
  CUT1_FIXTURE_SNAPSHOT,
} from "../contracts/fixtures.js";
import type { WikiNode } from "../contracts/ontology.js";
import type { FtsSearchQuery } from "../contracts/storage.js";
import { computeVaultSnapshotDigest } from "../contracts/validation.js";
import type { VaultSnapshot } from "../contracts/validation.js";
import {
  createIndexStore,
  openIndexStore,
  openIndexStoreInMemory,
  type IndexStore,
} from "./index-store.js";
import { createTempWorkspace } from "./test-support.js";

const FIXTURE_NODE_COUNT = CUT1_FIXTURE_SNAPSHOT.nodes.length;
const FIXTURE_EDGE_COUNT = 8;
const FIXTURE_WIKILINK_COUNT = 1;
const FIXTURE_SCOPE_COUNT = 16;

function fixtureNode(nodeId: string): WikiNode {
  const node = CUT1_FIXTURE_SNAPSHOT.nodes.find((candidate) => candidate.id === nodeId);
  assert.ok(node, `missing fixture node: ${nodeId}`);
  return node;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function countRows(store: IndexStore, table: string): number {
  const row = store.database
    .prepare(`SELECT count(*) AS row_count FROM ${table}`)
    .get() as { row_count: number } | undefined;
  assert.ok(row, `count query returned no row for ${table}`);
  return Number(row.row_count);
}

function readIndexMeta(store: IndexStore): ReadonlyMap<string, string> {
  const rows = store.database
    .prepare("SELECT key, value FROM index_meta")
    .all() as ReadonlyArray<Record<string, unknown>>;
  return new Map(rows.map((row) => [String(row.key), String(row.value)]));
}

interface StoredDigestRow {
  readonly nodeId: string;
  readonly contentSha256: string;
  readonly generator: string;
  readonly createdAt: string;
}

function readDigestRows(store: IndexStore): readonly StoredDigestRow[] {
  const rows = store.database
    .prepare(
      "SELECT node_id, content_sha256, generator, created_at FROM node_digests ORDER BY node_id ASC, content_sha256 ASC",
    )
    .all() as ReadonlyArray<Record<string, unknown>>;
  return rows.map((row) => ({
    nodeId: String(row.node_id),
    contentSha256: String(row.content_sha256),
    generator: String(row.generator),
    createdAt: String(row.created_at),
  }));
}

function searchIds(store: IndexStore, query: FtsSearchQuery): readonly string[] {
  return store.searchFts(query).map((hit) => hit.nodeId);
}

/** Replaces one fixture node's body, rewriting its raw Markdown and content hash coherently. */
function replaceNodeBody(node: WikiNode, body: string): WikiNode {
  const frontmatterEnd = node.rawMarkdown.indexOf("\n---", 4);
  assert.ok(frontmatterEnd > 0, `fixture node ${node.id} must have closing frontmatter fence`);
  const frontmatter = node.rawMarkdown.slice(0, frontmatterEnd + 4);
  const rawMarkdown = `${frontmatter}\n\n${body}`;
  return {
    ...node,
    body,
    rawMarkdown,
    provenance: { ...node.provenance, contentSha256: sha256Hex(rawMarkdown) },
  };
}

function snapshotWithNode(snapshot: VaultSnapshot, replacement: WikiNode): VaultSnapshot {
  return {
    ...snapshot,
    nodes: snapshot.nodes.map((node) => (node.id === replacement.id ? replacement : node)),
  };
}

/** Overlays explicit `D012` origin provenance onto a fixture node (content hash untouched). */
function withOrigin(
  node: WikiNode,
  origin: Pick<
    WikiNode["provenance"],
    "originKind" | "originWorkspaceId" | "originWorkspaceName"
  >,
): WikiNode {
  return { ...node, provenance: { ...node.provenance, ...origin } };
}

test("rebuildFromSnapshot populates graph, digest, FTS, and metadata tables", () => {
  const store = openIndexStoreInMemory();
  try {
    const summary = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    assert.equal(summary.workspaceId, "explore-fixture");
    assert.equal(summary.sourceRef, "refs/heads/main");
    assert.equal(summary.commitSha, CUT1_FIXTURE_COMMIT_SHA);
    assert.equal(summary.totalNodes, FIXTURE_NODE_COUNT);
    assert.equal(summary.inheritedNodes, 1, "only principle-calm-surfaces is inherited");
    assert.equal(summary.reusedDigests, 0);
    assert.equal(summary.computedDigests, FIXTURE_NODE_COUNT);
    assert.equal(summary.edgeCount, FIXTURE_EDGE_COUNT);
    assert.equal(summary.wikilinkCount, FIXTURE_WIKILINK_COUNT);
    assert.ok(Number.isFinite(summary.durationMs));
    assert.ok(summary.durationMs >= 0);

    assert.equal(countRows(store, "nodes"), FIXTURE_NODE_COUNT);
    assert.equal(countRows(store, "node_scopes"), FIXTURE_SCOPE_COUNT);
    assert.equal(countRows(store, "node_edges"), FIXTURE_EDGE_COUNT);
    assert.equal(countRows(store, "node_wikilinks"), FIXTURE_WIKILINK_COUNT);
    assert.equal(countRows(store, "node_digests"), FIXTURE_NODE_COUNT);
    assert.equal(countRows(store, "nodes_fts"), FIXTURE_NODE_COUNT);

    const meta = readIndexMeta(store);
    assert.equal(meta.get("workspace_id"), "explore-fixture");
    assert.equal(meta.get("source_ref"), "refs/heads/main");
    assert.equal(meta.get("commit_sha"), CUT1_FIXTURE_COMMIT_SHA);
    const rebuiltAt = meta.get("rebuilt_at");
    assert.ok(rebuiltAt !== undefined);
    assert.equal(Number.isNaN(Date.parse(rebuiltAt)), false, "rebuilt_at must be an ISO timestamp");

    // The inherited node is stored with parent-vault provenance, not the local workspace id.
    const inherited = store.getNode("principle-calm-surfaces");
    assert.ok(inherited !== null);
    assert.equal(inherited.provenance.inherited, true);
    assert.equal(inherited.provenance.workspaceId, "wizos");
    assert.equal(inherited.provenance.vaultRole, "org-root");
    assert.equal(inherited.provenance.commitSha, CUT1_FIXTURE_INHERITED_COMMIT_SHA);

    // `node:sqlite` DQS=0: the committed FTS5 tokenizer literal must be single-quoted and live.
    const tokenizerRow = store.database
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'nodes_fts'")
      .get() as { sql: string } | undefined;
    assert.ok(tokenizerRow);
    assert.ok(tokenizerRow.sql.includes("tokenize = 'porter unicode61'"));
  } finally {
    store.close();
  }
});

test("a second identical rebuild reuses every digest and leaves the derived graph unchanged", () => {
  const store = openIndexStoreInMemory();
  try {
    const firstSummary = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    const firstNodes = store.listNodes();
    const firstDigestRows = readDigestRows(store);
    const firstHits = store.searchFts({ queryText: "244pt" });
    const firstRebuiltAt = readIndexMeta(store).get("rebuilt_at");

    const secondSummary = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(secondSummary.totalNodes, firstSummary.totalNodes);
    assert.equal(secondSummary.reusedDigests, FIXTURE_NODE_COUNT);
    assert.equal(secondSummary.computedDigests, 0);
    assert.equal(secondSummary.edgeCount, FIXTURE_EDGE_COUNT);
    assert.equal(secondSummary.wikilinkCount, FIXTURE_WIKILINK_COUNT);

    // Warm cache rows are reused byte-identically: created_at and generator must survive.
    assert.deepEqual(readDigestRows(store), firstDigestRows);
    assert.equal(readDigestRows(store).every((row) => row.generator === "deterministic-v1"), true);
    const rebuiltAt = readIndexMeta(store).get("rebuilt_at");
    assert.ok(rebuiltAt !== undefined);
    assert.ok(firstRebuiltAt !== undefined);
    assert.ok(Date.parse(rebuiltAt) >= Date.parse(firstRebuiltAt));

    // Rebuild idempotence: full node graph and FTS results are unchanged.
    assert.deepEqual(store.listNodes(), firstNodes);
    assert.deepEqual(store.searchFts({ queryText: "244pt" }), firstHits);
    assert.equal(countRows(store, "nodes"), FIXTURE_NODE_COUNT);
    assert.equal(countRows(store, "nodes_fts"), FIXTURE_NODE_COUNT);

    const digest = store.getDigest("D116-ad-block-sizing");
    assert.ok(digest !== null);
    const warmDigest = firstDigestRows.find((row) => row.nodeId === "D116-ad-block-sizing");
    assert.ok(warmDigest);
    assert.equal(digest.createdAt, warmDigest.createdAt);

    // A third rebuild stays warm as well.
    const thirdSummary = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(thirdSummary.reusedDigests, FIXTURE_NODE_COUNT);
    assert.equal(thirdSummary.computedDigests, 0);
  } finally {
    store.close();
  }
});

test("one content change recomputes exactly one digest and garbage-collects the stale row", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    const changedNodeId = "D116-ad-block-sizing";
    const original = fixtureNode(changedNodeId);
    const originalSha = original.provenance.contentSha256;
    const untouchedBefore = readDigestRows(store).find(
      (row) => row.nodeId === "D082-legacy-banners",
    );
    assert.ok(untouchedBefore);

    const revisedBody =
      "# D116: Compact 244pt Ad Block Sizing\n\n" +
      "Revised sizing note: unique-probe-token body replaces the legacy prose.\n";
    const changed = replaceNodeBody(original, revisedBody);
    const changedSha = changed.provenance.contentSha256;
    assert.notEqual(changedSha, originalSha);

    const summary = store.rebuildFromSnapshot(snapshotWithNode(CUT1_FIXTURE_SNAPSHOT, changed));
    assert.equal(summary.totalNodes, FIXTURE_NODE_COUNT);
    assert.equal(summary.reusedDigests, FIXTURE_NODE_COUNT - 1);
    assert.equal(summary.computedDigests, 1);
    assert.equal(summary.edgeCount, FIXTURE_EDGE_COUNT, "typed links are unchanged");

    // Exactly one digest row per node remains: the stale (node_id, old_sha) pair is collected.
    assert.equal(countRows(store, "node_digests"), FIXTURE_NODE_COUNT);
    const digestRows = readDigestRows(store);
    assert.equal(
      digestRows.some((row) => row.nodeId === changedNodeId && row.contentSha256 === originalSha),
      false,
      "stale digest row must be garbage-collected",
    );

    assert.equal(store.getDigest(changedNodeId, originalSha), null);
    const changedDigest = store.getDigest(changedNodeId, changedSha);
    assert.ok(changedDigest !== null);
    assert.equal(changedDigest.contentSha256, changedSha);
    assert.equal(changedDigest.nodeId, changedNodeId);
    assert.equal(changedDigest.generator, "deterministic-v1");
    assert.equal(store.getDigest(changedNodeId)?.contentSha256, changedSha);

    // Unrelated warm digests keep their original timestamps.
    const untouchedAfter = readDigestRows(store).find((row) => row.nodeId === "D082-legacy-banners");
    assert.deepEqual(untouchedAfter, untouchedBefore);

    // FTS5 row values follow the new body/digest; the replaced prose no longer matches.
    assert.deepEqual(searchIds(store, { queryText: "unique-probe-token" }), [changedNodeId]);
    assert.deepEqual(searchIds(store, { queryText: "rhythm" }), []);

    // A subsequent rebuild of the changed snapshot is warm again.
    const warmAgain = store.rebuildFromSnapshot(snapshotWithNode(CUT1_FIXTURE_SNAPSHOT, changed));
    assert.equal(warmAgain.reusedDigests, FIXTURE_NODE_COUNT);
    assert.equal(warmAgain.computedDigests, 0);
  } finally {
    store.close();
  }
});

test("removing a node from the snapshot garbage-collects its digest row", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(countRows(store, "node_digests"), FIXTURE_NODE_COUNT);

    const prunedSnapshot: VaultSnapshot = {
      ...CUT1_FIXTURE_SNAPSHOT,
      nodes: CUT1_FIXTURE_SNAPSHOT.nodes.filter(
        (node) => node.id !== "archived-alpha-notes",
      ),
    };
    const summary = store.rebuildFromSnapshot(prunedSnapshot);
    assert.equal(summary.totalNodes, FIXTURE_NODE_COUNT - 1);
    assert.equal(summary.reusedDigests, FIXTURE_NODE_COUNT - 1);
    assert.equal(summary.computedDigests, 0);
    assert.equal(countRows(store, "node_digests"), FIXTURE_NODE_COUNT - 1);
    assert.equal(store.getDigest("archived-alpha-notes"), null);
    assert.equal(store.getNode("archived-alpha-notes"), null);
    assert.equal(store.listNodes().length, FIXTURE_NODE_COUNT - 1);
  } finally {
    store.close();
  }
});

test("reuses warm digests from any generator without recomputing them", () => {
  const store = openIndexStoreInMemory();
  try {
    const node = fixtureNode("D082-legacy-banners");
    store.database
      .prepare(
        "INSERT INTO node_digests (node_id, content_sha256, l0_signature, l1_digest, l0_tokens, l1_tokens, l2_tokens, generator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        node.id,
        node.provenance.contentSha256,
        "economy-l0-signature",
        "economy generated l1 digest adapter",
        11,
        22,
        33,
        "economy-model",
        "2026-01-02T03:04:05.000Z",
      );

    const summary = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(summary.reusedDigests, 1);
    assert.equal(summary.computedDigests, FIXTURE_NODE_COUNT - 1);

    const reused = store.getDigest(node.id, node.provenance.contentSha256);
    assert.ok(reused !== null);
    assert.equal(reused.generator, "economy-model");
    assert.equal(reused.l0Signature, "economy-l0-signature");
    assert.equal(reused.l1Digest, "economy generated l1 digest adapter");
    assert.equal(reused.createdAt, "2026-01-02T03:04:05.000Z");

    // The FTS row indexes the warm digest's L1 text rather than a freshly computed one.
    const ftsRow = store.database
      .prepare("SELECT l1_digest FROM nodes_fts WHERE node_id = ?")
      .get(node.id) as { l1_digest: string } | undefined;
    assert.ok(ftsRow);
    assert.equal(ftsRow.l1_digest, "economy generated l1 digest adapter");
  } finally {
    store.close();
  }
});

test("getDigest resolves an exact content hash or the latest created_at row", () => {
  const store = openIndexStoreInMemory();
  try {
    const nodeId = "D082-legacy-banners";
    const olderSha = "a".repeat(64);
    const newerSha = "b".repeat(64);
    const insert = store.database.prepare(
      "INSERT INTO node_digests (node_id, content_sha256, l0_signature, l1_digest, l0_tokens, l1_tokens, l2_tokens, generator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    insert.run(nodeId, olderSha, "older-l0", "older l1", 1, 2, 3, "deterministic-v1", "2026-01-01T00:00:00.000Z");
    insert.run(nodeId, newerSha, "newer-l0", "newer l1", 4, 5, 6, "deterministic-v1", "2026-02-01T00:00:00.000Z");

    assert.equal(store.getDigest(nodeId)?.l0Signature, "newer-l0");
    assert.equal(store.getDigest(nodeId, olderSha)?.l0Signature, "older-l0");
    assert.equal(store.getDigest(nodeId, newerSha)?.l1Digest, "newer l1");
    assert.equal(store.getDigest(nodeId, "c".repeat(64)), null);
    assert.equal(store.getDigest("missing-node"), null);
  } finally {
    store.close();
  }
});

test("getNode/listNodes reconstruct complete canonical WikiNodes", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    const nodes = store.listNodes();
    assert.equal(nodes.length, FIXTURE_NODE_COUNT);
    const ids = nodes.map((node) => node.id);
    assert.deepEqual(ids, [...ids].sort(), "listNodes must order by id");

    for (const expected of CUT1_FIXTURE_SNAPSHOT.nodes) {
      const actual = store.getNode(expected.id);
      assert.ok(actual, `missing node ${expected.id}`);
      // `node_scopes` has no ordinal column (PK is (node_id, selector)), so scope order is
      // normalized lexicographically on read; every other field round-trips byte-identically.
      assert.deepEqual(
        { ...actual, scopes: [...actual.scopes].sort() },
        { ...expected, scopes: [...expected.scopes].sort() },
        `roundtrip mismatch for ${expected.id}`,
      );
      assert.equal(Object.hasOwn(actual, "needsReview"), false, "false needs_review is omitted");
    }

    // Typed links are grouped per verb; prose wikilinks keep prose order via `ordinal`.
    const d116 = store.getNode("D116-ad-block-sizing");
    assert.ok(d116);
    assert.deepEqual(d116.links, {
      supersedes: ["D082-legacy-banners"],
      constrains: ["spec-ad-rendering"],
      "tracked-by": ["linear://WOS-2"],
    });
    const d082 = store.getNode("D082-legacy-banners");
    assert.ok(d082);
    assert.deepEqual(d082.wikilinks, ["D116-ad-block-sizing"]);
    assert.equal(Object.hasOwn(d082, "delivery"), false, "NULL delivery is omitted");

    const planned = store.getNode("spec-ad-rendering");
    assert.ok(planned);
    assert.equal(planned.delivery, "planned");
    const shipped = store.getNode("spec-feed-core");
    assert.ok(shipped);
    assert.equal(shipped.delivery, "shipped");

    assert.equal(store.getNode("missing-node"), null);
  } finally {
    store.close();
  }
});

test("round-trips optional needsReview and delivery flags", () => {
  const store = openIndexStoreInMemory();
  try {
    const base = fixtureNode("spec-ad-rendering");
    const flagged: WikiNode = { ...base, delivery: "retired", needsReview: true };
    const summary = store.rebuildFromSnapshot({ ...CUT1_FIXTURE_SNAPSHOT, nodes: [flagged] });
    assert.equal(summary.totalNodes, 1);

    const loaded = store.getNode(flagged.id);
    assert.ok(loaded);
    assert.equal(loaded.needsReview, true);
    assert.equal(loaded.delivery, "retired");

    const needsReviewRow = store.database
      .prepare("SELECT needs_review, delivery FROM nodes WHERE id = ?")
      .get(flagged.id) as { needs_review: number; delivery: string } | undefined;
    assert.ok(needsReviewRow);
    assert.equal(Number(needsReviewRow.needs_review), 1);
    assert.equal(needsReviewRow.delivery, "retired");
  } finally {
    store.close();
  }
});

test("getOutboundEdges/getInboundEdges are directional, filterable, and deterministically ordered", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    assert.deepEqual(store.getOutboundEdges("D116-ad-block-sizing"), [
      {
        sourceId: "D116-ad-block-sizing",
        verb: "constrains",
        targetId: "spec-ad-rendering",
        isExternalUri: false,
        ordinal: 0,
      },
      {
        sourceId: "D116-ad-block-sizing",
        verb: "supersedes",
        targetId: "D082-legacy-banners",
        isExternalUri: false,
        ordinal: 0,
      },
      {
        sourceId: "D116-ad-block-sizing",
        verb: "tracked-by",
        targetId: "linear://WOS-2",
        isExternalUri: true,
        ordinal: 0,
      },
    ]);

    // ordinals preserve per-verb frontmatter link order.
    assert.deepEqual(store.getOutboundEdges("spec-ad-rendering", ["derives-from"]), [
      {
        sourceId: "spec-ad-rendering",
        verb: "derives-from",
        targetId: "D116-ad-block-sizing",
        isExternalUri: false,
        ordinal: 0,
      },
      {
        sourceId: "spec-ad-rendering",
        verb: "derives-from",
        targetId: "principle-calm-surfaces",
        isExternalUri: false,
        ordinal: 1,
      },
    ]);

    // Inbound traversal walks target_id, ordered by (verb, ordinal, source).
    assert.deepEqual(store.getInboundEdges("spec-ad-rendering"), [
      {
        sourceId: "D116-ad-block-sizing",
        verb: "constrains",
        targetId: "spec-ad-rendering",
        isExternalUri: false,
        ordinal: 0,
      },
      {
        sourceId: "ng-cut1-no-video-ads",
        verb: "constrains",
        targetId: "spec-ad-rendering",
        isExternalUri: false,
        ordinal: 0,
      },
    ]);
    assert.deepEqual(
      store.getInboundEdges("spec-ad-rendering", ["constrains"]).map((edge) => edge.sourceId),
      ["D116-ad-block-sizing", "ng-cut1-no-video-ads"],
    );
    assert.deepEqual(
      store.getInboundEdges("D082-legacy-banners").map((edge) => edge.sourceId),
      ["D116-ad-block-sizing"],
    );

    assert.deepEqual(store.getOutboundEdges("D116-ad-block-sizing", ["supersedes"]).map((edge) => edge.targetId), [
      "D082-legacy-banners",
    ]);
    assert.deepEqual(store.getInboundEdges("spec-ad-rendering", ["derives-from"]), []);
    assert.deepEqual(store.getOutboundEdges("D116-ad-block-sizing", []), []);
    assert.deepEqual(store.getInboundEdges("spec-ad-rendering", []), []);
    assert.deepEqual(store.getOutboundEdges("missing-node"), []);
    assert.deepEqual(store.getInboundEdges("missing-node"), []);
  } finally {
    store.close();
  }
});

test("getScopesForNamespace returns deterministically ordered namespace rows", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    assert.deepEqual(store.getScopesForNamespace("path"), [
      {
        nodeId: "landmine-swiftui-geometryreader-loop",
        selector: "path:App/*.swift",
        namespace: "path",
        pattern: "App/*.swift",
      },
      {
        nodeId: "D082-legacy-banners",
        selector: "path:App/AdBanner.swift",
        namespace: "path",
        pattern: "App/AdBanner.swift",
      },
      {
        nodeId: "D116-ad-block-sizing",
        selector: "path:App/AdBanner.swift",
        namespace: "path",
        pattern: "App/AdBanner.swift",
      },
      {
        nodeId: "archived-alpha-notes",
        selector: "path:App/AdBanner.swift",
        namespace: "path",
        pattern: "App/AdBanner.swift",
      },
      {
        nodeId: "spec-ad-rendering",
        selector: "path:App/AdBanner.swift",
        namespace: "path",
        pattern: "App/AdBanner.swift",
      },
    ]);
    // Determinism: repeated reads must return identical arrays.
    assert.deepEqual(store.getScopesForNamespace("path"), store.getScopesForNamespace("path"));

    assert.equal(store.getScopesForNamespace("domain").length, 5);
    assert.equal(store.getScopesForNamespace("surface").length, 4);
    assert.deepEqual(store.getScopesForNamespace("gate"), [
      {
        nodeId: "playbook-ad-snapshot-testing",
        selector: "gate:ui-snapshots",
        namespace: "gate",
        pattern: "ui-snapshots",
      },
    ]);
    assert.deepEqual(store.getScopesForNamespace("channel"), [
      {
        nodeId: "spec-feed-core",
        selector: "channel:launch-copy",
        namespace: "channel",
        pattern: "launch-copy",
      },
    ]);
    assert.deepEqual(store.getScopesForNamespace("persona"), []);
  } finally {
    store.close();
  }
});

test("searchFts orders by bm25 with positive scores and optional snippets", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    const hits = store.searchFts({ queryText: "snapshot layout verification" });
    assert.ok(hits.length > 0);
    assert.equal(hits[0].nodeId, "playbook-ad-snapshot-testing");
    for (const hit of hits) {
      assert.ok(hit.lexicalScore > 0, `lexicalScore must be positive for ${hit.nodeId}`);
      assert.ok(store.getNode(hit.nodeId) !== null);
    }
    for (let index = 1; index < hits.length; index += 1) {
      assert.ok(
        hits[index].lexicalScore <= hits[index - 1].lexicalScore,
        "hits must be sorted by descending lexical relevance",
      );
    }
    const playbookSnippet = hits[0].snippet;
    assert.ok(playbookSnippet !== undefined);
    assert.ok(playbookSnippet.toLowerCase().includes("snapshot"));

    // Indexed digest, scope, title, invariant, and body columns all participate in MATCH.
    // `D082-legacy-banners` (`superseded`) and `archived-alpha-notes` (`archived`) are excluded
    // by default (`WOS-204`) unless `includeRetired: true` is passed.
    assert.deepEqual(searchIds(store, { queryText: "ad_block_height_pt" }), [
      "D116-ad-block-sizing",
    ]);
    assert.deepEqual(searchIds(store, { queryText: "ad_block_height_pt", includeRetired: true }), [
      "D116-ad-block-sizing",
      "D082-legacy-banners",
    ]);
    assert.deepEqual(searchIds(store, { queryText: "244pt" }), [
      "D116-ad-block-sizing",
      "spec-ad-rendering",
      "playbook-ad-snapshot-testing",
      "landmine-swiftui-geometryreader-loop",
    ]);

    // Punctuation-heavy natural queries are tokenized, never interpreted as FTS5 syntax.
    assert.deepEqual(searchIds(store, { queryText: "path:App/AdBanner.swift" }), [
      "D116-ad-block-sizing",
      "spec-ad-rendering",
    ]);
    const retiredScopeIds = searchIds(store, {
      queryText: "path:App/AdBanner.swift",
      includeRetired: true,
    });
    assert.equal(retiredScopeIds.length, 4);
    assert.ok(retiredScopeIds.includes("D082-legacy-banners"));
    assert.ok(retiredScopeIds.includes("archived-alpha-notes"));
    assert.deepEqual(retiredScopeIds.slice(0, 2), ["D116-ad-block-sizing", "spec-ad-rendering"]);
  } finally {
    store.close();
  }
});

test("searchFts applies allowlist and exclusion filters", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    assert.deepEqual(searchIds(store, { queryText: "244pt", allowedTypes: ["landmine"] }), [
      "landmine-swiftui-geometryreader-loop",
    ]);
    assert.deepEqual(
      searchIds(store, { queryText: "244pt", allowedStatuses: ["ratified-decision"] }),
      ["D116-ad-block-sizing"],
    );
    assert.deepEqual(searchIds(store, { queryText: "244pt", allowedStatuses: ["archived"] }), []);
    assert.deepEqual(
      searchIds(store, { queryText: "244pt", excludeNodeIds: ["D116-ad-block-sizing", "playbook-ad-snapshot-testing"] }),
      ["spec-ad-rendering", "landmine-swiftui-geometryreader-loop"],
    );
    assert.deepEqual(
      searchIds(store, { queryText: "feed", allowedDeliveries: ["shipped"] }),
      ["spec-feed-core"],
    );
    assert.deepEqual(
      searchIds(store, { queryText: "feed", allowedDeliveries: ["planned"] }),
      ["spec-ad-rendering"],
    );
    // Strict allowlists: an explicitly empty allowlist matches no rows.
    assert.deepEqual(searchIds(store, { queryText: "244pt", allowedStatuses: [] }), []);
    assert.deepEqual(searchIds(store, { queryText: "244pt", allowedTypes: [] }), []);
    assert.deepEqual(searchIds(store, { queryText: "244pt", allowedDeliveries: [] }), []);
  } finally {
    store.close();
  }
});

test("searchFts falls back to OR when the precise AND match is empty", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    // "geometryreader" and "snapshot" live in disjoint documents: AND yields nothing, OR recovers both.
    assert.deepEqual(searchIds(store, { queryText: "geometryreader snapshot" }), [
      "playbook-ad-snapshot-testing",
      "landmine-swiftui-geometryreader-loop",
    ]);
  } finally {
    store.close();
  }
});

test("searchFts clamps limits, handles tokenless queries, and resists SQL injection attempts", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);

    assert.equal(store.searchFts({ queryText: "244pt" }).length, 4);
    assert.equal(store.searchFts({ queryText: "244pt", limit: 1 }).length, 1);
    assert.equal(store.searchFts({ queryText: "244pt", limit: 2 }).length, 2);
    assert.equal(store.searchFts({ queryText: "244pt", limit: 0 }).length, 1, "limit clamps to >= 1");
    assert.equal(store.searchFts({ queryText: "244pt", limit: 1000 }).length, 4, "limit clamps to <= 100");

    // Punctuation-only and empty queries have no searchable terms and must not issue MATCH.
    assert.deepEqual(store.searchFts({ queryText: "!!! ::: ???" }), []);
    assert.deepEqual(store.searchFts({ queryText: "   " }), []);
    assert.deepEqual(store.searchFts({ queryText: "" }), []);

    // Hostile query text is tokenized into quoted MATCH terms, never interpolated into SQL.
    const hostile = store.searchFts({ queryText: "'); DROP TABLE nodes; --" });
    assert.ok(Array.isArray(hostile));
    assert.equal(countRows(store, "nodes"), FIXTURE_NODE_COUNT, "nodes table must survive");
    assert.equal(countRows(store, "nodes_fts"), FIXTURE_NODE_COUNT);
    assert.ok(store.getNode("D116-ad-block-sizing") !== null);
    assert.equal(store.searchFts({ queryText: "'); DROP TABLE nodes; --", limit: 1 }).length, 1);
  } finally {
    store.close();
  }
});

test("WOS-204: searchFts excludes retired by default, emits tombstones, ranks by authority/hubs, and expands glossary synonyms", () => {
  const base = fixtureNode("D116-ad-block-sizing");
  const makeNode = (overrides: Partial<WikiNode> & { id: string; title: string; body: string }): WikiNode => {
    const rawMarkdown = `---\nid: ${overrides.id}\ntype: ${overrides.type ?? "note"}\nstatus: ${overrides.status ?? "exploratory"}\n---\n\n${overrides.body}`;
    return {
      ...base,
      ...overrides,
      type: overrides.type ?? "note",
      status: overrides.status ?? "exploratory",
      delivery: overrides.delivery,
      scopes: overrides.scopes ?? ["domain:search-test"],
      invariants: overrides.invariants ?? {},
      links: overrides.links ?? {},
      wikilinks: [],
      rawMarkdown,
      provenance: {
        ...base.provenance,
        relativePath: `wiki/notes/${overrides.id}.md`,
        contentSha256: sha256Hex(rawMarkdown),
      },
    };
  };

  const exploratory = makeNode({
    id: "note-draft-cache",
    title: "Cache policy guidance",
    type: "note",
    status: "exploratory",
    body: "Cache policy guidance for offline bundles and local queries.",
  });
  const ratified = makeNode({
    id: "D900-ratified-cache",
    title: "Cache policy guidance",
    type: "decision",
    status: "ratified-decision",
    body: "Cache policy guidance for offline bundles and local queries.",
  });
  const superseded = makeNode({
    id: "D800-old-cache",
    title: "Old banner cache",
    type: "decision",
    status: "superseded",
    body: "Legacy zorbflux cache guidance replaced by D900.",
  });
  const successor = makeNode({
    id: "D901-new-cache",
    title: "Modern cache design",
    type: "decision",
    status: "ratified-decision",
    body: "Modern cache design with strict immutability.",
    links: { supersedes: ["D800-old-cache"] },
  });
  const archived = makeNode({
    id: "archived-zorbflux",
    title: "Archived zorbflux draft",
    type: "note",
    status: "archived",
    body: "Archived zorbflux experiment.",
  });
  const glossary = makeNode({
    id: "glossary-jargon",
    title: "Glossary: Jargon",
    type: "glossary",
    status: "active-truth",
    body: [
      "- **Sweeper** (dreaming, harvester, gardener): Background maintenance agent.",
      "",
      "### DeepSeek Harness",
      "Aliases: DSH",
    ].join("\n"),
  });
  const sweeperDoc = makeNode({
    id: "spec-sweeper-engine",
    title: "Sweeper engine specification",
    type: "spec",
    status: "active-truth",
    body: "## Architecture\n\nRuns offline checks.\n\n## Limits\n\nBounded token budget.",
  });
  const dshDoc = makeNode({
    id: "arch-deepseek-harness",
    title: "DeepSeek Harness adapter",
    type: "architecture",
    status: "active-truth",
    body: "Hosts plugin tools and RPC.",
  });

  const snapshot: VaultSnapshot = {
    ...CUT1_FIXTURE_SNAPSHOT,
    nodes: [
      ...CUT1_FIXTURE_SNAPSHOT.nodes,
      exploratory,
      ratified,
      superseded,
      successor,
      archived,
      glossary,
      sweeperDoc,
      dshDoc,
    ],
  };

  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(snapshot);

    // 1. Authority ranking: identical lexical terms -> ratified-decision outranks exploratory.
    const cacheIds = searchIds(store, { queryText: "Cache policy guidance" });
    assert.ok(cacheIds.indexOf("D900-ratified-cache") >= 0);
    assert.ok(cacheIds.indexOf("note-draft-cache") >= 0);
    assert.ok(cacheIds.indexOf("D900-ratified-cache") < cacheIds.indexOf("note-draft-cache"));

    // 2. Default retired filtering + include_retired alias.
    assert.deepEqual(searchIds(store, { queryText: "zorbflux" }), []);
    const withRetired = searchIds(store, { queryText: "zorbflux", include_retired: true });
    assert.deepEqual(withRetired, ["D800-old-cache", "archived-zorbflux"]);

    // 3. Tombstones emitted when a query matches a superseded node with an active successor.
    const tombstones = store.searchTombstones({ queryText: "zorbflux" });
    assert.deepEqual(tombstones, [
      {
        supersededNodeId: "D800-old-cache",
        supersededByNodeId: "D901-new-cache",
        notice: "TOMBSTONE: D800-old-cache is superseded by D901-new-cache",
      },
    ]);

    // 4. Glossary synonym expansion: "dreaming" -> Sweeper doc, "DSH" -> DeepSeek Harness doc.
    assert.ok(searchIds(store, { queryText: "dreaming" }).includes("spec-sweeper-engine"));
    assert.ok(searchIds(store, { queryText: "DSH" }).includes("arch-deepseek-harness"));

    // 5. Digest sectionHeadings round-trip from stored L1 digest.
    const sweeperDigest = store.getDigest("spec-sweeper-engine");
    assert.ok(sweeperDigest !== null);
    assert.deepEqual(sweeperDigest.sectionHeadings, ["Architecture", "Limits"]);
    assert.ok(sweeperDigest.l1Digest.includes("sections: ## Architecture | ## Limits"));
  } finally {
    store.close();
  }
});

test("createIndexStore wraps a raw DatabaseSync and bootstraps the v1 schema", () => {
  const database = new DatabaseSync(":memory:");
  const preexisting = database
    .prepare("SELECT count(*) AS row_count FROM sqlite_master WHERE type = 'table' AND name = 'nodes'")
    .get() as { row_count: number } | undefined;
  assert.ok(preexisting);
  assert.equal(Number(preexisting.row_count), 0);

  const store = createIndexStore(database);
  try {
    assert.equal(store.database, database);
    const summary = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(summary.totalNodes, FIXTURE_NODE_COUNT);
    assert.equal(store.listNodes().length, FIXTURE_NODE_COUNT);
    assert.ok(store.getDigest("D116-ad-block-sizing") !== null);
  } finally {
    store.close();
    // Idempotent close: a second call must not throw.
    store.close();
  }
});

test("file-backed .wikiwiz/index.sqlite persists warm digests and FTS across reopen", (t) => {
  const workspace = createTempWorkspace("wikiwiz-index-store-");
  t.after(() => workspace.cleanup());
  const indexFilePath = workspace.sidecarPath("index.sqlite");
  assert.equal(fs.existsSync(workspace.sidecarDir), false);

  const store = openIndexStore(indexFilePath);
  try {
    assert.equal(fs.statSync(workspace.sidecarDir).isDirectory(), true);
    assert.equal(fs.existsSync(indexFilePath), true);
    const summary = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(summary.computedDigests, FIXTURE_NODE_COUNT);
    assert.equal(summary.reusedDigests, 0);
    assert.equal(searchIds(store, { queryText: "244pt" }).length, 4);
  } finally {
    store.close();
    store.close();
  }

  const reopened = openIndexStore(indexFilePath);
  try {
    assert.equal(reopened.listNodes().length, FIXTURE_NODE_COUNT);
    assert.ok(reopened.getNode("spec-ad-rendering") !== null);
    assert.ok(reopened.getDigest("D116-ad-block-sizing") !== null);

    // Reopening an intact index reuses content-addressed digests written by the prior process.
    const warm = reopened.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(warm.reusedDigests, FIXTURE_NODE_COUNT);
    assert.equal(warm.computedDigests, 0);
    assert.equal(countRows(reopened, "node_digests"), FIXTURE_NODE_COUNT);
    assert.ok(reopened.searchFts({ queryText: "244pt" }).length > 0);
  } finally {
    reopened.close();
  }
});

test("Sprint 3 (`WOS-33`): round-trips navTitle and topic in index.sqlite and indexes them in nodes_fts", () => {
  const store = openIndexStoreInMemory();
  try {
    const base = fixtureNode("D116-ad-block-sizing");
    const enriched: WikiNode = {
      ...base,
      navTitle: "D116 · Compact 244pt ad block",
      topic: "Monetization & feed",
    };
    const summary = store.rebuildFromSnapshot({ ...CUT1_FIXTURE_SNAPSHOT, nodes: [enriched] });
    assert.equal(summary.totalNodes, 1);

    const loaded = store.getNode(enriched.id);
    assert.ok(loaded);
    assert.equal(loaded.navTitle, "D116 · Compact 244pt ad block");
    assert.equal(loaded.topic, "Monetization & feed");

    // Searching by unique topic or nav_title phrase hits nodes_fts while preserving body snippet column
    const topicHits = store.searchFts({ queryText: "Monetization" });
    assert.equal(topicHits.length, 1);
    assert.equal(topicHits[0]?.nodeId, enriched.id);

    // CHECK constraint rejects > 42 char nav_title at SQLite level
    assert.throws(() => {
      store.database
        .prepare("UPDATE nodes SET nav_title = ? WHERE id = ?")
        .run("z".repeat(43), enriched.id);
    });
  } finally {
    store.close();
  }
});


/* -------------------------------------------------------------------------------------------- */
/* Snapshot-digest skip (`D012`, `WOS-78` / `WOS-81`)                                             */
/* -------------------------------------------------------------------------------------------- */

/** Reads the distinct `nodes.indexed_at` stamps, which a real rebuild always rewrites. */
function nodeIndexedAtStamps(store: IndexStore): readonly unknown[] {
  return store.database
    .prepare("SELECT DISTINCT indexed_at FROM nodes ORDER BY indexed_at")
    .all()
    .map((row) => (row as Record<string, unknown>).indexed_at);
}

/** Reads the distinct `node_digests.created_at` stamps, which warm rows must preserve. */
function digestCreatedAtStamps(store: IndexStore): readonly unknown[] {
  return store.database
    .prepare("SELECT DISTINCT created_at FROM node_digests ORDER BY created_at")
    .all()
    .map((row) => (row as Record<string, unknown>).created_at);
}

test("Sprint 9 (`WOS-81`): an unchanged snapshot digest skips every destructive rebuild write", () => {
  const store = openIndexStoreInMemory();
  try {
    const first = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(first.skippedUnchanged, false);
    assert.equal(first.snapshotDigest, computeVaultSnapshotDigest(CUT1_FIXTURE_SNAPSHOT));
    assert.match(String(first.snapshotDigest), /^[0-9a-f]{64}$/);

    const metaAfterFirst = readIndexMeta(store);
    assert.equal(metaAfterFirst.get("snapshot_digest"), first.snapshotDigest);
    assert.equal(metaAfterFirst.get("node_count"), String(FIXTURE_NODE_COUNT));
    const rebuiltAt = metaAfterFirst.get("rebuilt_at");
    assert.ok(rebuiltAt !== undefined);

    const nodeStamps = nodeIndexedAtStamps(store);
    const digestStamps = digestCreatedAtStamps(store);
    const hits = store.searchFts({ queryText: "244pt" });
    assert.equal(hits.length > 0, true);

    const skipped = store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(skipped.skippedUnchanged, true);
    assert.equal(skipped.snapshotDigest, first.snapshotDigest);
    assert.equal(skipped.workspaceId, "explore-fixture");
    assert.equal(skipped.sourceRef, "refs/heads/main");
    assert.equal(skipped.commitSha, CUT1_FIXTURE_COMMIT_SHA);
    assert.equal(skipped.totalNodes, FIXTURE_NODE_COUNT);
    assert.equal(skipped.inheritedNodes, 1);
    assert.equal(skipped.reusedDigests, FIXTURE_NODE_COUNT);
    assert.equal(skipped.computedDigests, 0);
    assert.equal(skipped.edgeCount, FIXTURE_EDGE_COUNT);
    assert.equal(skipped.wikilinkCount, FIXTURE_WIKILINK_COUNT);
    assert.ok(skipped.durationMs >= 0);

    // Zero table writes: neither the rebuild provenance nor any per-row stamp moved.
    assert.equal(readIndexMeta(store).get("rebuilt_at"), rebuiltAt);
    assert.deepEqual(nodeIndexedAtStamps(store), nodeStamps);
    assert.deepEqual(digestCreatedAtStamps(store), digestStamps);
    assert.deepEqual(store.searchFts({ queryText: "244pt" }), hits);
    assert.equal(countRows(store, "nodes"), FIXTURE_NODE_COUNT);
    assert.equal(countRows(store, "nodes_fts"), FIXTURE_NODE_COUNT);
    assert.equal(countRows(store, "node_scopes"), FIXTURE_SCOPE_COUNT);
    assert.equal(countRows(store, "node_edges"), FIXTURE_EDGE_COUNT);

    // FTS5 search and L0/L1 digests stay 100% intact across the skip.
    for (const node of CUT1_FIXTURE_SNAPSHOT.nodes) {
      const digest = store.getDigest(node.id, node.provenance.contentSha256);
      assert.ok(digest, `missing digest for ${node.id}`);
      assert.ok(digest.l0Signature.length > 0, `empty L0 signature for ${node.id}`);
      assert.ok(digest.l1Digest.length > 0, `empty L1 digest for ${node.id}`);
    }

    // A third pass is still a no-op.
    assert.equal(store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT).skippedUnchanged, true);
  } finally {
    store.close();
  }
});

test("Sprint 9 (`WOS-81`): digest, node-count and forceRebuild each defeat the skip", () => {
  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    const baselineDigest = readIndexMeta(store).get("snapshot_digest");
    assert.ok(baselineDigest !== undefined);

    // (a) A content change yields a new digest and a real rebuild.
    const original = fixtureNode("D116-ad-block-sizing");
    const changed = replaceNodeBody(
      original,
      "# D116: Compact 244pt Ad Block Sizing\n\nzzquuxprobe sizing digest marker body.\n",
    );
    const changedSnapshot = snapshotWithNode(CUT1_FIXTURE_SNAPSHOT, changed);
    const rebuilt = store.rebuildFromSnapshot(changedSnapshot);
    assert.equal(rebuilt.skippedUnchanged, false);
    assert.notEqual(rebuilt.snapshotDigest, baselineDigest);
    assert.equal(rebuilt.snapshotDigest, computeVaultSnapshotDigest(changedSnapshot));
    assert.equal(readIndexMeta(store).get("snapshot_digest"), rebuilt.snapshotDigest);
    assert.equal(readIndexMeta(store).get("node_count"), String(FIXTURE_NODE_COUNT));
    assert.deepEqual(searchIds(store, { queryText: "zzquuxprobe" }), [changed.id]);

    // (b) Node-count drift alone defeats the skip, then heals the stored count.
    store.database
      .prepare("UPDATE index_meta SET value = ? WHERE key = 'node_count'")
      .run(String(FIXTURE_NODE_COUNT + 3));
    const countDrift = store.rebuildFromSnapshot(changedSnapshot);
    assert.equal(countDrift.skippedUnchanged, false);
    assert.equal(readIndexMeta(store).get("node_count"), String(FIXTURE_NODE_COUNT));

    // (c) An index written before `node_count` existed rebuilds instead of skipping.
    store.database.prepare("DELETE FROM index_meta WHERE key = 'node_count'").run();
    const legacy = store.rebuildFromSnapshot(changedSnapshot);
    assert.equal(legacy.skippedUnchanged, false);
    assert.equal(legacy.snapshotDigest, rebuilt.snapshotDigest);

    // (d) A raw tamper survives a skip (no writes) but not an explicit `forceRebuild`.
    store.database
      .prepare("UPDATE nodes SET body_markdown = 'tampered' WHERE id = ?")
      .run(changed.id);
    assert.equal(store.rebuildFromSnapshot(changedSnapshot).skippedUnchanged, true);
    assert.equal(store.getNode(changed.id)?.body, "tampered");

    const forced = store.rebuildFromSnapshot(changedSnapshot, { forceRebuild: true });
    assert.equal(forced.skippedUnchanged, false);
    assert.equal(forced.snapshotDigest, rebuilt.snapshotDigest);
    assert.equal(forced.computedDigests, 0, "warm digests are reused, not recomputed");
    assert.equal(forced.reusedDigests, FIXTURE_NODE_COUNT);
    assert.equal(store.getNode(changed.id)?.body, changed.body);
    assert.deepEqual(searchIds(store, { queryText: "zzquuxprobe" }), [changed.id]);
  } finally {
    store.close();
  }
});

test("Sprint 9 (`WOS-81`): two handles on one WAL index file skip the second back-to-back rebuild", (t) => {
  const workspace = createTempWorkspace("wikiwiz-index-digest-skip-");
  t.after(() => workspace.cleanup());
  const indexFilePath = workspace.sidecarPath("index.sqlite");

  const first = openIndexStore(indexFilePath);
  const second = openIndexStore(indexFilePath);
  try {
    const initial = first.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(initial.skippedUnchanged, false);
    const snapshotDigest = initial.snapshotDigest;
    assert.ok(snapshotDigest !== undefined);
    const rebuiltAt = readIndexMeta(first).get("rebuilt_at");
    assert.ok(rebuiltAt !== undefined);

    const secondSummary = second.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(secondSummary.skippedUnchanged, true);
    assert.equal(secondSummary.snapshotDigest, snapshotDigest);
    assert.equal(secondSummary.totalNodes, FIXTURE_NODE_COUNT);
    assert.equal(secondSummary.reusedDigests, FIXTURE_NODE_COUNT);
    assert.equal(secondSummary.computedDigests, 0);
    assert.equal(secondSummary.edgeCount, FIXTURE_EDGE_COUNT);

    // Zero writes: the second handle observes an untouched index and intact FTS5 + digests.
    assert.equal(readIndexMeta(second).get("rebuilt_at"), rebuiltAt);
    assert.equal(readIndexMeta(second).get("snapshot_digest"), snapshotDigest);
    assert.equal(second.listNodes().length, FIXTURE_NODE_COUNT);
    assert.equal(second.searchFts({ queryText: "244pt" }).length > 0, true);
    for (const node of CUT1_FIXTURE_SNAPSHOT.nodes) {
      assert.ok(
        second.getDigest(node.id, node.provenance.contentSha256) !== null,
        `handle 2 lost the digest for ${node.id}`,
      );
    }

    // Both handles agree the index is current.
    assert.equal(first.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT).skippedUnchanged, true);
  } finally {
    first.close();
    second.close();
  }
});

test("Sprint 10 (`WOS-85`): D012 origin provenance round-trips through rebuildFromSnapshot and getNode", () => {
  const store = openIndexStoreInMemory();
  try {
    const local = withOrigin(fixtureNode("D116-ad-block-sizing"), {
      originKind: "local",
      originWorkspaceId: "explore-fixture",
    });
    const inherited = withOrigin(fixtureNode("principle-calm-surfaces"), {
      originKind: "inherited-parent",
      originWorkspaceId: "acme-org",
      originWorkspaceName: "Acme Org",
    });
    const peer = withOrigin(fixtureNode("D082-legacy-banners"), {
      originKind: "peer-workspace",
      originWorkspaceId: "peer-labs",
      originWorkspaceName: "Peer Labs",
    });
    const provenanceSnapshot = [local, inherited, peer].reduce(
      (snapshot, node) => snapshotWithNode(snapshot, node),
      CUT1_FIXTURE_SNAPSHOT,
    );

    const summary = store.rebuildFromSnapshot(provenanceSnapshot);
    assert.equal(summary.skippedUnchanged, false);
    assert.equal(summary.totalNodes, FIXTURE_NODE_COUNT);
    assert.equal(summary.inheritedNodes, 1, "origin provenance must not rewrite the inherited flag");

    // Round-trip fidelity: exact deep equality means no heuristic fallback and no stray keys.
    for (const expected of [local, inherited, peer]) {
      const stored = store.getNode(expected.id);
      assert.ok(stored, `missing node ${expected.id}`);
      assert.deepEqual(
        stored.provenance,
        expected.provenance,
        `provenance mismatch for ${expected.id}`,
      );
    }

    // The columns hold the raw values, not just a derived `inherited` boolean.
    const row = store.database
      .prepare(
        "SELECT origin_kind, origin_workspace_id, origin_workspace_name FROM nodes WHERE id = ?",
      )
      .get(inherited.id) as Record<string, unknown>;
    assert.equal(row.origin_kind, "inherited-parent");
    assert.equal(row.origin_workspace_id, "acme-org");
    assert.equal(row.origin_workspace_name, "Acme Org");

    const peerStored = store.getNode(peer.id);
    assert.ok(peerStored);
    assert.equal(peerStored.provenance.inherited, false, "a peer node is not locally inherited");
    assert.equal(peerStored.provenance.originKind, "peer-workspace");

    // Backward compatibility: a pre-`D012` node has `NULL` columns and therefore absent keys.
    const legacyLocal = store.getNode("spec-ad-rendering");
    assert.ok(legacyLocal);
    for (const key of ["originKind", "originWorkspaceId", "originWorkspaceName"] as const) {
      assert.equal(
        Object.hasOwn(legacyLocal.provenance, key),
        false,
        `NULL ${key} must stay absent, not undefined`,
      );
    }
    const legacyRow = store.database
      .prepare(
        "SELECT origin_kind, origin_workspace_id, origin_workspace_name FROM nodes WHERE id = ?",
      )
      .get("spec-ad-rendering") as Record<string, unknown>;
    assert.deepEqual(
      {
        origin_kind: legacyRow.origin_kind,
        origin_workspace_id: legacyRow.origin_workspace_id,
        origin_workspace_name: legacyRow.origin_workspace_name,
      },
      { origin_kind: null, origin_workspace_id: null, origin_workspace_name: null },
    );

    // Snapshot-digest skip must preserve provenance: the second call writes nothing.
    const skipped = store.rebuildFromSnapshot(provenanceSnapshot);
    assert.equal(skipped.skippedUnchanged, true);
    assert.equal(skipped.reusedDigests, FIXTURE_NODE_COUNT);
    for (const expected of [local, inherited, peer]) {
      assert.deepEqual(store.getNode(expected.id)?.provenance, expected.provenance);
    }

    // A forced rebuild rewrites every row and still restores the same provenance.
    const forced = store.rebuildFromSnapshot(provenanceSnapshot, { forceRebuild: true });
    assert.equal(forced.skippedUnchanged, false);
    for (const expected of [local, inherited, peer]) {
      assert.deepEqual(store.getNode(expected.id)?.provenance, expected.provenance);
    }
  } finally {
    store.close();
  }
});

test("Sprint 10 (`WOS-85`): a pre-D012 index.sqlite rebuilds instead of failing on missing columns", (t) => {
  const workspace = createTempWorkspace("wikiwiz-index-origin-legacy-");
  t.after(() => workspace.cleanup());
  const indexFilePath = workspace.sidecarPath("index.sqlite");

  // A real Sprint 9 index: current snapshot, digest skip gate warm.
  const seeded = openIndexStore(indexFilePath);
  try {
    assert.equal(seeded.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT).skippedUnchanged, false);
    assert.ok(readIndexMeta(seeded).get("snapshot_digest") !== undefined);
  } finally {
    seeded.close();
  }

  // Strip the three `D012` columns to reproduce a pre-Sprint-10 `.wikiwiz/index.sqlite`.
  const legacy = new DatabaseSync(indexFilePath);
  try {
    for (const column of ["origin_kind", "origin_workspace_id", "origin_workspace_name"]) {
      legacy.exec(`ALTER TABLE nodes DROP COLUMN ${column}`);
    }
  } finally {
    legacy.close();
  }

  const repaired = openIndexStore(indexFilePath);
  try {
    // Opening the legacy file dropped every derived object, so the digest gate cannot skip.
    const rebuilt = repaired.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
    assert.equal(rebuilt.skippedUnchanged, false, "a rebuilt legacy index must not be skipped");
    assert.equal(rebuilt.totalNodes, FIXTURE_NODE_COUNT);
    assert.equal(rebuilt.edgeCount, FIXTURE_EDGE_COUNT);

    const d116 = repaired.getNode("D116-ad-block-sizing");
    assert.ok(d116, "nodes must be readable after the automatic rebuild");
    assert.equal(Object.hasOwn(d116.provenance, "originKind"), false);
    assert.deepEqual(repaired.listNodes().length, FIXTURE_NODE_COUNT);
  } finally {
    repaired.close();
  }
});

test("WOS-213: CJK FTS5 search, multi-word glossary expansion, and v1.1.0 index projection refresh", () => {
  const base = fixtureNode("D116-ad-block-sizing");
  const makeNode = (overrides: Partial<WikiNode> & { id: string; title: string; body: string }): WikiNode => {
    const rawMarkdown = `---\nid: ${overrides.id}\ntype: ${overrides.type ?? "note"}\nstatus: ${overrides.status ?? "active-truth"}\n---\n\n${overrides.body}`;
    return {
      ...base,
      ...overrides,
      type: overrides.type ?? "note",
      status: overrides.status ?? "active-truth",
      delivery: overrides.delivery,
      scopes: overrides.scopes ?? ["domain:search-cjk"],
      invariants: overrides.invariants ?? {},
      links: overrides.links ?? {},
      wikilinks: [],
      rawMarkdown,
      provenance: {
        ...base.provenance,
        relativePath: `wiki/notes/${overrides.id}.md`,
        contentSha256: sha256Hex(rawMarkdown),
      },
    };
  };

  const cjkBody = "数据库连接池配置与超时策略，适用于 SQLite 并发读取场景。";
  const cjkDoc = makeNode({
    id: "spec-db-pool-cjk",
    title: "SQLite 连接池配置",
    type: "spec",
    status: "active-truth",
    body: cjkBody,
  });
  const mixedDoc = makeNode({
    id: "spec-mixed-sqlite",
    title: "混合脚本索引",
    type: "spec",
    status: "active-truth",
    body: "采用SQLite连接池管理并发事务。",
  });
  const authDoc = makeNode({
    id: "spec-auth-service",
    title: "Authentication gateway",
    type: "spec",
    status: "active-truth",
    body: "Handles token authentication and session verification.",
  });
  const englishPoolDoc = makeNode({
    id: "spec-en-db-pool",
    title: "DB pool sizing",
    type: "spec",
    status: "active-truth",
    body: "Configures DB pool bounds for read replicas.",
  });
  const glossary = makeNode({
    id: "glossary-auth-terms",
    title: "Glossary: Auth",
    type: "glossary",
    status: "active-truth",
    body: [
      "- **Authentication** (sign-in flow, login-flow): Verifying user identity.",
      "- **Pull-First Context** (context check): Read governing docs before editing.",
      "- **DB pool** (连接池): Shared database connection pool.",
    ].join("\n"),
  });

  const snapshot: VaultSnapshot = {
    ...CUT1_FIXTURE_SNAPSHOT,
    nodes: [...CUT1_FIXTURE_SNAPSHOT.nodes, cjkDoc, mixedDoc, authDoc, englishPoolDoc, glossary],
  };

  const store = openIndexStoreInMemory();
  try {
    const initial = store.rebuildFromSnapshot(snapshot);
    assert.equal(initial.skippedUnchanged, false);
    assert.equal(readIndexMeta(store).get("fts_projection_version"), "multilingual-v2");

    // Canonical `nodes` table content stays untouched.
    assert.equal(store.getNode("spec-db-pool-cjk")?.body, cjkBody);

    // Unspaced Chinese substring queries, mixed English+Chinese, and single-char CJK queries.
    const poolHits = store.searchFts({ queryText: "连接池" });
    assert.ok(poolHits.some((hit) => hit.nodeId === "spec-db-pool-cjk"));
    // CJK glossary alias expands bidirectionally (`连接池` <-> `DB pool`).
    assert.ok(poolHits.some((hit) => hit.nodeId === "spec-en-db-pool"));
    // Clean prose snippet from canonical body (never synthetic bigram/unigram soup).
    const cjkHit = poolHits.find((hit) => hit.nodeId === "spec-db-pool-cjk");
    assert.ok(cjkHit?.snippet !== undefined);
    assert.ok(cjkHit.snippet.includes("数据库连接池配置与超时策略"));
    assert.equal(cjkHit.snippet.includes("数据 据库"), false);
    assert.equal(cjkHit.snippet.includes("数 据 库"), false);

    assert.deepEqual(searchIds(store, { queryText: "超时策略" }), ["spec-db-pool-cjk"]);
    assert.ok(searchIds(store, { queryText: "SQLite 连接池" }).includes("spec-db-pool-cjk"));
    assert.ok(searchIds(store, { queryText: "SQLite 连接池" }).includes("spec-mixed-sqlite"));
    assert.ok(searchIds(store, { queryText: "SQLite" }).includes("spec-mixed-sqlite"));
    assert.ok(searchIds(store, { queryText: "SQLite连接池" }).includes("spec-db-pool-cjk"));
    const singleCharIds = searchIds(store, { queryText: "池" });
    assert.ok(singleCharIds.includes("spec-db-pool-cjk"));
    assert.ok(singleCharIds.includes("spec-mixed-sqlite"));

    // English `DB pool` expands to CJK alias `连接池`.
    assert.ok(searchIds(store, { queryText: "DB pool" }).includes("spec-db-pool-cjk"));

    // Multi-word and hyphenated glossary aliases expand to canonical terms.
    assert.ok(searchIds(store, { queryText: "sign-in flow" }).includes("spec-auth-service"));
    assert.ok(searchIds(store, { queryText: "login-flow" }).includes("spec-auth-service"));
    assert.ok(searchIds(store, { queryText: "sign in flow" }).includes("spec-auth-service"));

    // Simulate a pre-existing v1.1.0 index sidecar: snapshot_digest and node_count match,
    // but `fts_projection_version` is absent and `nodes_fts` has unaugmented raw CJK text.
    store.database.prepare("DELETE FROM index_meta WHERE key = 'fts_projection_version'").run();
    store.database
      .prepare("UPDATE nodes_fts SET title = ?, l1_digest = ?, body_markdown = ? WHERE node_id = ?")
      .run("SQLite 连接池配置", cjkBody, cjkBody, "spec-db-pool-cjk");
    assert.deepEqual(searchIds(store, { queryText: "超时策略" }), []);

    // Next rebuild automatically detects the stale projection, refreshes nodes_fts, and reuses digests.
    const refreshed = store.rebuildFromSnapshot(snapshot);
    assert.equal(refreshed.skippedUnchanged, false);
    assert.equal(refreshed.reusedDigests, snapshot.nodes.length);
    assert.equal(refreshed.computedDigests, 0);
    assert.equal(readIndexMeta(store).get("fts_projection_version"), "multilingual-v2");
    assert.deepEqual(searchIds(store, { queryText: "超时策略" }), ["spec-db-pool-cjk"]);

    // Simulate a pre-existing v1.1.1 (`cjk-bigram-v1`) index sidecar upgrading to `multilingual-v2`.
    store.database
      .prepare("UPDATE index_meta SET value = 'cjk-bigram-v1' WHERE key = 'fts_projection_version'")
      .run();
    const upgraded = store.rebuildFromSnapshot(snapshot);
    assert.equal(upgraded.skippedUnchanged, false);
    assert.equal(upgraded.reusedDigests, snapshot.nodes.length);
    assert.equal(upgraded.computedDigests, 0);
    assert.equal(readIndexMeta(store).get("fts_projection_version"), "multilingual-v2");
  } finally {
    store.close();
  }
});

test("Multilingual IndexStore: Arabic/Vietnamese/German/Hindi snippets stay clean and never leak projected tokens", () => {
  const base = fixtureNode("D116-ad-block-sizing");
  const makeNode = (id: string, title: string, body: string): WikiNode => {
    const rawMarkdown = `---\nid: ${id}\ntype: spec\nstatus: active-truth\n---\n\n${body}`;
    return {
      ...base,
      id,
      title,
      type: "spec",
      status: "active-truth",
      scopes: ["domain:i18n"],
      invariants: {},
      links: {},
      wikilinks: [],
      body,
      rawMarkdown,
      provenance: {
        ...base.provenance,
        relativePath: `wiki/specs/${id}.md`,
        contentSha256: sha256Hex(rawMarkdown),
      },
    };
  };

  const arBody = "تحدد هذه الوثيقة الإعدادات الأولية لمُجَمَّع اتصالات قاعدة البيانات المحلية.";
  const viBody = "Tài liệu này định nghĩa nhóm kết nối cơ sở dữ liệu bằng tiếng Việt cho kho cục bộ.";
  const deBody = "Diese Übersicht beschreibt die maximale Größe für den lokalen Verbindungspool.";
  const hiBody = "यह दस्तावेज़ डेटाबेस कनेक्शन पूल और कैश कॉन्फ़िगरेशन का वर्णन करता है।";

  const snapshot: VaultSnapshot = {
    ...CUT1_FIXTURE_SNAPSHOT,
    nodes: [
      ...CUT1_FIXTURE_SNAPSHOT.nodes,
      makeNode("spec-ar-pool", "الإعدادات الأولية", arBody),
      makeNode("spec-vi-pool", "Cơ sở dữ liệu", viBody),
      makeNode("spec-de-pool", "Pool-Übersicht", deBody),
      makeNode("spec-hi-pool", "हिंदी डेटाबेस पूल", hiBody),
    ],
  };

  const store = openIndexStoreInMemory();
  try {
    store.rebuildFromSnapshot(snapshot);

    const arHits = store.searchFts({ queryText: "الاعدادات الاوليه" });
    const arHit = arHits.find((hit) => hit.nodeId === "spec-ar-pool");
    assert.ok(arHit?.snippet !== undefined);
    assert.ok(arHit.snippet.includes("الإعدادات الأولية"));
    assert.equal(arHit.snippet.includes("الاعدادات"), false, "projected normalized Arabic must not leak into snippet");

    const viHits = store.searchFts({ queryText: "dinh nghia du lieu" });
    const viHit = viHits.find((hit) => hit.nodeId === "spec-vi-pool");
    assert.ok(viHit?.snippet !== undefined);
    assert.ok(viHit.snippet.includes("định nghĩa"));
    assert.equal(viHit.snippet.includes("dinh nghia"), false, "projected ASCII Vietnamese must not leak into snippet");

    const deHits = store.searchFts({ queryText: "Groesse Uebersicht" });
    const deHit = deHits.find((hit) => hit.nodeId === "spec-de-pool");
    assert.ok(deHit?.snippet !== undefined);
    assert.ok(deHit.snippet.includes("Übersicht"));
    assert.equal(deHit.snippet.includes("Uebersicht"), false, "projected German digraph must not leak into snippet");

    const hiHits = store.searchFts({ queryText: "डेटाबेस कनेक्शन कॉन्फ़िगरेशन" });
    assert.ok(hiHits.some((hit) => hit.nodeId === "spec-hi-pool"));
  } finally {
    store.close();
  }
});
