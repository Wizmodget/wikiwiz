/**
 * Golden conformance suite for the deterministic 4-stage `context.compile` engine (`WOS-11`).
 *
 * Drives every locked `CUT1_COMPILER_GOLDEN_CASES` expectation from
 * `packages/core/src/contracts/fixtures.ts` and additionally enforces the invariants the
 * ticket's acceptance criteria promise over the whole pack: exact tombstone bytes, strict
 * token budget, deterministic ordering, `D003` section isolation, and compile determinism.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  CUT1_COMPILER_GOLDEN_CASES,
  CUT1_FIXTURE_SNAPSHOT,
  DEFAULT_TOKEN_BUDGET,
  TOKEN_ESTIMATOR_ID,
  estimateTokens,
  formatSupersessionTombstone,
} from "../contracts/index.js";
import type { CompiledNodeEntry, ContextPack } from "../contracts/index.js";
import {
  createFixtureCompiler,
  entryById,
  includedNodeIds,
  sectionById,
  stablePack,
} from "./test-helpers.js";

const FIXTURE_NODE_IDS = new Set(CUT1_FIXTURE_SNAPSHOT.nodes.map((node) => node.id));

/** Sum of every token-bearing component in the pack (independent budget cross-check). */
function contentTokenSum(pack: ContextPack): number {
  const tombstoneTokens = pack.tombstones.reduce(
    (total, tombstone) => total + tombstone.tokens,
    0,
  );
  const entryTokens = pack.entries.reduce((total, entry) => total + entry.tokens, 0);
  const mapTokens = pack.workspaceMap.reduce((total, entry) => total + entry.tokens, 0);
  return tombstoneTokens + entryTokens + mapTokens;
}

function assertEntry(
  entries: readonly CompiledNodeEntry[],
  nodeId: string,
  label: string,
): CompiledNodeEntry {
  const entry = entries.find((candidate) => candidate.nodeId === nodeId);
  assert.ok(entry !== undefined, `${label}: expected entry "${nodeId}"`);
  return entry;
}

for (const golden of CUT1_COMPILER_GOLDEN_CASES) {
  test(`golden ${golden.name}`, () => {
    const pack = createFixtureCompiler().compile(golden.request);

    // --- Provenance & request echo ---------------------------------------------------------
    assert.equal(pack.packVersion, "1.0");
    assert.equal(pack.workspaceId, CUT1_FIXTURE_SNAPSHOT.manifest.workspace.id);
    assert.equal(pack.sourceRef, CUT1_FIXTURE_SNAPSHOT.sourceRef);
    assert.equal(pack.commitSha, CUT1_FIXTURE_SNAPSHOT.commitSha);
    assert.equal(pack.audiencePosture, golden.request.audiencePosture ?? "builder");
    assert.deepEqual(pack.requestedScopes, golden.request.scopes);

    // --- Required / forbidden members ------------------------------------------------------
    const presentIds = includedNodeIds(pack);
    for (const nodeId of golden.mustIncludeEntryIds) {
      assert.ok(
        presentIds.includes(nodeId),
        `${golden.name}: expected "${nodeId}" in pack, got ${JSON.stringify(presentIds)}`,
      );
    }
    for (const nodeId of golden.mustExcludeEntryIds) {
      assert.ok(
        !presentIds.includes(nodeId),
        `${golden.name}: forbidden node "${nodeId}" leaked into the pack`,
      );
    }

    // --- Exact supersession tombstones -----------------------------------------------------
    assert.deepEqual(
      pack.tombstones.map((tombstone) => tombstone.line),
      golden.expectedTombstoneLines,
      `${golden.name}: tombstone lines must match the locked golden expectation`,
    );
    for (const tombstone of pack.tombstones) {
      assert.equal(
        tombstone.line,
        formatSupersessionTombstone(
          tombstone.supersededNodeId,
          tombstone.supersedingNodeId,
        ),
        "tombstone line must come from formatSupersessionTombstone",
      );
      assert.equal(tombstone.tokens, estimateTokens(tombstone.line));
      // A tombstone may only exist while its active successor is actually packed.
      assert.ok(
        includedNodeIds(pack).includes(tombstone.supersedingNodeId),
        `tombstone for "${tombstone.supersededNodeId}" emitted without its successor`,
      );
    }

    // --- Context miss semantics ------------------------------------------------------------
    assert.equal(pack.diagnostics.contextMiss, golden.expectedContextMiss);
    if (golden.expectedContextMiss) {
      assert.equal(pack.diagnostics.contextMissReason, "zero-governing-nodes");
      assert.equal(pack.diagnostics.governingHitCount, 0);
    } else {
      assert.equal(pack.diagnostics.contextMissReason, undefined);
      assert.ok(pack.diagnostics.governingHitCount > 0);
    }

    // --- `D003` Compiler Isolation Guarantee ----------------------------------------------
    const unratifiedSection = sectionById(pack, "unratified-exploratory-notes");
    for (const entry of pack.entries) {
      const exploratory = entry.status === "exploratory" || entry.status === "hypothesis";
      assert.equal(
        entry.epistemicWarning,
        exploratory,
        `${entry.nodeId}: epistemicWarning must mirror exploratory/hypothesis status`,
      );
      if (exploratory) {
        assert.ok(
          unratifiedSection?.nodeIds.includes(entry.nodeId),
          `${entry.nodeId}: exploratory entry must live in unratified-exploratory-notes`,
        );
        assert.notEqual(
          entry.resolution,
          "L2",
          `${entry.nodeId}: unratified context must never be injected as full L2 text`,
        );
      } else {
        assert.ok(
          !(unratifiedSection?.nodeIds ?? []).includes(entry.nodeId),
          `${entry.nodeId}: ratified entry leaked into the unratified section`,
        );
      }
    }
    for (const nodeId of golden.mustIsolateExploratoryIds) {
      const entry = assertEntry(pack.entries, nodeId, golden.name);
      assert.equal(entry.epistemicWarning, true, `${nodeId}: must be flagged epistemicWarning`);
      assert.equal(entry.resolution, "L1", `${nodeId}: isolated exploratory notes pack at L1`);
    }

    // --- Section integrity -----------------------------------------------------------------
    for (const section of pack.sections) {
      assert.ok(section.heading.length > 0, `${section.id}: heading must not be empty`);
      assert.equal(new Set(section.nodeIds).size, section.nodeIds.length);
    }
    const sectionNodeCount = new Map<string, number>();
    for (const section of pack.sections) {
      for (const nodeId of section.nodeIds) {
        sectionNodeCount.set(nodeId, (sectionNodeCount.get(nodeId) ?? 0) + 1);
      }
    }
    for (const entry of pack.entries) {
      assert.equal(sectionNodeCount.get(entry.nodeId), 1, `${entry.nodeId}: exactly one section`);
    }
    for (const entry of pack.workspaceMap) {
      assert.equal(sectionNodeCount.get(entry.nodeId), 1, `${entry.nodeId}: exactly one section`);
      assert.ok(
        (sectionById(pack, "workspace-l0-map")?.nodeIds ?? []).includes(entry.nodeId),
        `${entry.nodeId}: workspace-map entry must be in the map section`,
      );
      assert.equal(entry.resolution, "L0");
    }

    // --- Strict deterministic budget -------------------------------------------------------
    const { budget } = pack;
    assert.equal(budget.tokenEstimatorId, TOKEN_ESTIMATOR_ID);
    assert.equal(budget.tokenBudget, golden.request.tokenBudget ?? DEFAULT_TOKEN_BUDGET);
    assert.ok(
      budget.tokensUsed <= budget.tokenBudget,
      `${golden.name}: tokensUsed ${budget.tokensUsed} > budget ${budget.tokenBudget}`,
    );
    assert.equal(budget.tokensRemaining, budget.tokenBudget - budget.tokensUsed);
    assert.equal(
      budget.tokensUsed,
      budget.tombstoneTokens + budget.band1Tokens + budget.band2Tokens + budget.band3Tokens,
      `${golden.name}: budget summary bands must reconcile to tokensUsed`,
    );
    assert.equal(
      budget.tokensUsed,
      contentTokenSum(pack),
      `${golden.name}: tokensUsed must equal tombstones + entries + workspaceMap tokens`,
    );
    for (const entry of pack.entries) {
      assert.equal(entry.tokens, estimateTokens(entry.renderedContent));
    }
    for (const entry of pack.workspaceMap) {
      assert.equal(entry.tokens, estimateTokens(entry.renderedContent));
    }
    assert.ok(
      estimateTokens(pack.renderedMarkdown) <= budget.tokenBudget,
      `${golden.name}: rendered payload exceeds tokenBudget`,
    );
    assert.equal(
      pack.sections.reduce((total, section) => total + section.tokens, 0),
      budget.tokensUsed,
      `${golden.name}: section tokens must reconcile to tokensUsed`,
    );

    // --- Deterministic ordering ------------------------------------------------------------
    let previousBand = 0;
    for (const entry of pack.entries) {
      assert.ok(
        entry.match.priorityBand >= previousBand,
        `${entry.nodeId}: entries must be ordered by non-decreasing priority band`,
      );
      previousBand = entry.match.priorityBand;
      assert.ok(FIXTURE_NODE_IDS.has(entry.nodeId), `${entry.nodeId}: unknown fixture node`);
    }

    // --- Rendered payload carries every packed node and tombstone --------------------------
    for (const entry of [...pack.entries, ...pack.workspaceMap]) {
      assert.ok(
        pack.renderedMarkdown.includes(entry.nodeId),
        `${entry.nodeId}: rendered Markdown must mention every packed node`,
      );
    }

    // --- Determinism: a second compile is byte-identical (excluding durationMs) -----------
    const again = createFixtureCompiler().compile(golden.request);
    assert.deepEqual(stablePack(again), stablePack(pack));
  });
}

test("golden 1: inherited org-root lineage and fixed non-goal are packed at L1", () => {
  const golden = CUT1_COMPILER_GOLDEN_CASES[0];
  const pack = createFixtureCompiler().compile(golden.request);

  const principle = assertEntry(pack.entries, "principle-calm-surfaces", "golden 1");
  assert.equal(principle.inherited, true, "principle-calm-surfaces is inherited from org-root");
  assert.equal(principle.workspaceId, "wizos");
  assert.equal(principle.resolution, "L1");

  const nonGoal = assertEntry(pack.entries, "ng-cut1-no-video-ads", "golden 1");
  assert.equal(nonGoal.type, "non-goal");
  assert.equal(nonGoal.match.priorityBand, 2, "cut-line non-goals are causal lineage (band 2)");
  assert.equal(nonGoal.resolution, "L1");

  const playbook = assertEntry(pack.entries, "playbook-ad-snapshot-testing", "golden 1");
  assert.equal(playbook.match.stage, "stage4-semantic-margin");
  assert.equal(playbook.match.priorityBand, 3);
  assert.ok(
    (playbook.match.relevanceScore ?? 0) > 0,
    "FTS margin fill must carry a positive relevance score",
  );
});

test("golden 4: no governing nodes yields an empty pack plus a context miss", () => {
  const golden = CUT1_COMPILER_GOLDEN_CASES[3];
  const pack = createFixtureCompiler().compile(golden.request);

  assert.deepEqual(pack.entries, []);
  assert.deepEqual(pack.tombstones, []);
  assert.equal(pack.diagnostics.contextMiss, true);
  assert.equal(pack.diagnostics.contextMissReason, "zero-governing-nodes");
  assert.equal(pack.budget.tokensUsed, pack.budget.band3Tokens);
  assert.ok(pack.workspaceMap.length > 0, "the L0 map must still tell the agent what exists");
  // Archived and superseded nodes are excluded from the map too; their bodies never render.
  assert.ok(!includedNodeIds(pack).includes("archived-alpha-notes"));
  assert.ok(!includedNodeIds(pack).includes("D082-legacy-banners"));
  assert.ok(!pack.renderedMarkdown.includes("Legacy 320pt Ad Banner Sizing"));
  assert.ok(!pack.renderedMarkdown.includes("Archived Alpha Brainstorm"));
});

test("golden packages exclude archived and superseded nodes everywhere", () => {
  for (const golden of CUT1_COMPILER_GOLDEN_CASES) {
    const pack = createFixtureCompiler().compile(golden.request);
    assert.ok(pack.diagnostics.excludedArchivedIds.includes("archived-alpha-notes"));
    assert.ok(pack.diagnostics.excludedSupersededIds.includes("D082-legacy-banners"));
    for (const nodeId of golden.mustExcludeEntryIds) {
      assert.ok(
        !pack.renderedMarkdown.includes(`id: ${nodeId}`),
        `${golden.name}: "${nodeId}" frontmatter leaked into rendered Markdown`,
      );
    }
  }
});

test("golden 2: external-claims delivery filter excludes planned specs only", () => {
  const golden = CUT1_COMPILER_GOLDEN_CASES[1];
  const pack = createFixtureCompiler().compile(golden.request);

  assert.ok(pack.diagnostics.excludedDeliveryIds.includes("spec-ad-rendering"));
  assert.ok(pack.diagnostics.excludedDeliveryIds.includes("note-exploratory-banner-animation"));
  const shippedSpec = assertEntry(pack.entries, "spec-feed-core", "golden 2");
  assert.equal(shippedSpec.delivery, "shipped");
  // A delivery-less decision is not "unshippable": D116 remains authoritative context.
  const decision = entryById(pack, "D116-ad-block-sizing");
  assert.ok(decision !== undefined);
  assert.equal(decision.delivery, undefined);
});
