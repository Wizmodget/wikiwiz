/**
 * Stage 4 hybrid semantic margin fill suite (`WOS-11`).
 *
 * The compiler normally owns a throwaway in-memory index, which never contains
 * `node_embeddings` rows. `ContextCompilerOptions.indexStore` lets a caller (Cut 2 embeddings
 * pipeline, a warm on-disk `index.sqlite`) supply a prepared index, which is what makes the
 * "hybrid FTS5 + cosine similarity fusion when `node_embeddings` rows exist" branch real and
 * testable rather than vacuous.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { CUT1_FIXTURE_SNAPSHOT } from "../contracts/index.js";
import type { ContextCompileRequest, ContextPack } from "../contracts/index.js";
import { openIndexStoreInMemory } from "../storage/index.js";
import type { IndexStore } from "../storage/index.js";
import { createContextCompiler } from "./index.js";
import type { ContextVaultSource } from "./index.js";

const FIXTURE_SOURCE: ContextVaultSource = {
  readSnapshot: () => CUT1_FIXTURE_SNAPSHOT,
};

/**
 * Unmatched scope → no Stage 2/3 entries, so every `feed`-matching node is pulled by Stage 4
 * FTS with a distinct lexical score (spec-feed-core > spec-ad-rendering > D116 > note).
 */
const FEED_REQUEST: ContextCompileRequest = {
  scopes: ["path:Services/Billing/StripeWebhook.ts"],
  audiencePosture: "builder",
  tokenBudget: 6000,
  queryText: "feed",
};

const LEXICAL_ORDER = [
  "spec-feed-core",
  "spec-ad-rendering",
  "D116-ad-block-sizing",
  "note-exploratory-banner-animation",
] as const;

function fixtureNode(nodeId: string) {
  const node = CUT1_FIXTURE_SNAPSHOT.nodes.find((candidate) => candidate.id === nodeId);
  assert.ok(node !== undefined, `fixture node ${nodeId} missing`);
  return node;
}

function buildIndex(): IndexStore {
  const indexStore = openIndexStoreInMemory();
  indexStore.rebuildFromSnapshot(CUT1_FIXTURE_SNAPSHOT);
  return indexStore;
}

/** Inserts one `node_embeddings` row using the real locked v1 DDL blob layout. */
function insertEmbedding(
  indexStore: IndexStore,
  nodeId: string,
  vector: readonly number[],
  modelId = "test-hash-v1",
): void {
  const node = fixtureNode(nodeId);
  const bytes = new Uint8Array(Float32Array.from(vector).buffer);
  indexStore.database
    .prepare(
      "INSERT OR REPLACE INTO node_embeddings (node_id, content_sha256, model_id, dimensions, vector_f32, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      node.id,
      node.provenance.contentSha256,
      modelId,
      vector.length,
      bytes,
      "2026-01-01T00:00:00.000Z",
    );
}

function compileWith(
  indexStore: IndexStore,
  embedQuery?: (queryText: string) => Float32Array | readonly number[] | null,
): ContextPack {
  return createContextCompiler({
    workspaceRoot: CUT1_FIXTURE_SNAPSHOT.workspaceRoot,
    vaultSource: FIXTURE_SOURCE,
    indexStore,
    ...(embedQuery !== undefined ? { embedQuery } : {}),
  }).compile(FEED_REQUEST);
}

function semanticScores(pack: ContextPack): Map<string, number> {
  const scores = new Map<string, number>();
  for (const entry of pack.entries) {
    assert.equal(entry.match.stage, "stage4-semantic-margin");
    assert.equal(entry.match.priorityBand, 3);
    const score = entry.match.relevanceScore;
    assert.ok(score !== undefined && score > 0);
    scores.set(entry.nodeId, score);
  }
  return scores;
}

test("stage 4 is pure lexical FTS5 when no embeddings exist", () => {
  const indexStore = buildIndex();
  try {
    const pack = compileWith(indexStore);
    assert.deepEqual(
      pack.entries.map((entry) => entry.nodeId),
      [...LEXICAL_ORDER],
      "lexical bm25 ordering",
    );
    const scores = semanticScores(pack);
    assert.equal(scores.get("spec-feed-core"), 1, "lexical scores are max-normalized");
    // Query embedding hook alone is not enough: no embedding rows must mean no fusion.
    const hookOnly = compileWith(indexStore, () => Float32Array.of(1, 0));
    assert.deepEqual(
      hookOnly.entries.map((entry) => entry.nodeId),
      [...LEXICAL_ORDER],
    );
    assert.deepEqual(
      semanticScores(hookOnly),
      scores,
      "no node_embeddings rows => lexical scores unchanged",
    );
    // The caller-owned index store is not closed by the compiler.
    assert.ok(indexStore.getNode("spec-feed-core") !== null);
  } finally {
    indexStore.close();
  }
});

test("cosine similarity fusion re-ranks Stage 4 candidates when embeddings exist", () => {
  const indexStore = buildIndex();
  try {
    const lexical = semanticScores(compileWith(indexStore));
    // Query vector [1, 0]. Every node is aligned with the query except spec-feed-core,
    // which is orthogonal — so the lexically-first node must lose the hybrid ranking.
    for (const nodeId of LEXICAL_ORDER) {
      insertEmbedding(
        indexStore,
        nodeId,
        nodeId === "spec-feed-core" ? [0, 1] : [1, 0],
      );
    }

    const hybrid = compileWith(indexStore, () => Float32Array.of(1, 0));
    const hybridScores = semanticScores(hybrid);

    const lexScore = lexical.get("spec-feed-core");
    const aligned = hybridScores.get("spec-ad-rendering");
    const orthogonal = hybridScores.get("spec-feed-core");
    assert.ok(lexScore !== undefined && aligned !== undefined && orthogonal !== undefined);
    // 0.5 * normalizedLexical + 0.5 * max(0, cosine)
    assert.ok(
      Math.abs(orthogonal - 0.5 * lexScore) < 1e-9,
      `orthogonal ranking expected ${0.5 * lexScore}, got ${orthogonal}`,
    );
    const alignedLexical = lexical.get("spec-ad-rendering");
    assert.ok(alignedLexical !== undefined);
    assert.ok(
      Math.abs(aligned - (0.5 * alignedLexical + 0.5)) < 1e-9,
      `aligned ranking expected ${0.5 * alignedLexical + 0.5}, got ${aligned}`,
    );

    assert.deepEqual(
      hybrid.entries.map((entry) => entry.nodeId),
      [
        "spec-ad-rendering",
        "D116-ad-block-sizing",
        "note-exploratory-banner-animation",
        "spec-feed-core",
      ],
      "cosine fusion must move the lexically-first orthogonal node to last",
    );
  } finally {
    indexStore.close();
  }
});

test("a null query embedding degrades to lexical ranking", () => {
  const indexStore = buildIndex();
  try {
    const lexical = semanticScores(compileWith(indexStore));
    for (const nodeId of LEXICAL_ORDER) {
      insertEmbedding(indexStore, nodeId, [1, 0]);
    }
    // A null embedding (offline / model unavailable) must not fuse.
    const nullHook = compileWith(indexStore, () => null);
    assert.deepEqual(semanticScores(nullHook), lexical);
    assert.deepEqual(
      nullHook.entries.map((entry) => entry.nodeId),
      [...LEXICAL_ORDER],
    );
  } finally {
    indexStore.close();
  }
});

test("dimension-mismatched embeddings are ignored, never compared as garbage", () => {
  const indexStore = buildIndex();
  try {
    const lexical = semanticScores(compileWith(indexStore));
    for (const nodeId of LEXICAL_ORDER) {
      insertEmbedding(indexStore, nodeId, [1, 0, 0]);
    }
    const mismatched = compileWith(indexStore, () => Float32Array.of(1, 0));
    assert.deepEqual(semanticScores(mismatched), lexical);
    assert.deepEqual(
      mismatched.entries.map((entry) => entry.nodeId),
      [...LEXICAL_ORDER],
    );
  } finally {
    indexStore.close();
  }
});
