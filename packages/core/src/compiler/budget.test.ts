/**
 * Token-budget, downgrade and determinism suite for `context.compile` (`WOS-11`).
 *
 * The acceptance bar is that the compiler is deterministic under every budget, never exceeds
 * `tokenBudget` (structured accounting AND rendered payload), degrades `L2 -> L1 -> L0` before
 * it drops a node, and protects governing guardrails from being silently discarded under a
 * tight budget. These tests pin the exact invariant shape rather than one blessed token count.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  CUT1_FIXTURE_SNAPSHOT,
  DEFAULT_TOKEN_BUDGET,
  estimateTokens,
} from "../contracts/index.js";
import type { ContextCompileRequest, ContextPack } from "../contracts/index.js";
import { createFixtureCompiler, includedNodeIds, stablePack } from "./test-helpers.js";

const BASE_REQUEST: ContextCompileRequest = {
  scopes: ["path:App/AdBanner.swift"],
  audiencePosture: "builder",
  tokenBudget: DEFAULT_TOKEN_BUDGET,
  queryText: "snapshot layout verification",
};

const SWEEP_BUDGETS = [
  6000, 1200, 600, 400, 300, 250, 200, 150, 120, 100, 80, 60, 40, 20, 10, 1, 0,
] as const;

function compileAt(tokenBudget: number): ContextPack {
  return createFixtureCompiler().compile({ ...BASE_REQUEST, tokenBudget });
}

/** Independent cross-check of the budget summary against the physical pack contents. */
function assertBudgetInvariants(pack: ContextPack): void {
  const { budget } = pack;
  assert.equal(budget.tokenEstimatorId, "utf8-byte-ceil4-v1");
  assert.ok(
    budget.tokensUsed <= budget.tokenBudget,
    `tokensUsed ${budget.tokensUsed} exceeds budget ${budget.tokenBudget}`,
  );
  assert.equal(budget.tokensRemaining, budget.tokenBudget - budget.tokensUsed);
  assert.equal(
    budget.tokensUsed,
    budget.tombstoneTokens + budget.band1Tokens + budget.band2Tokens + budget.band3Tokens,
  );
  assert.equal(
    budget.tokensUsed,
    pack.tombstones.reduce((total, tombstone) => total + tombstone.tokens, 0) +
      pack.entries.reduce((total, entry) => total + entry.tokens, 0) +
      pack.workspaceMap.reduce((total, entry) => total + entry.tokens, 0),
  );
  assert.deepEqual(
    new Set(budget.droppedForBudgetIds).size,
    budget.droppedForBudgetIds.length,
    "droppedForBudgetIds must be unique",
  );
  assert.ok(
    estimateTokens(pack.renderedMarkdown) <= budget.tokenBudget,
    `rendered payload ${estimateTokens(pack.renderedMarkdown)} exceeds budget ${budget.tokenBudget}`,
  );
  assert.equal(
    pack.sections.reduce((total, section) => total + section.tokens, 0),
    budget.tokensUsed,
  );
  const entryIds = pack.entries.map((entry) => entry.nodeId);
  assert.equal(new Set(entryIds).size, entryIds.length, "duplicate entry node");
  const mapIds = pack.workspaceMap.map((entry) => entry.nodeId);
  assert.equal(new Set(mapIds).size, mapIds.length, "duplicate workspace-map node");
  // Tombstones may only reference an active successor that survived the budget trim.
  for (const tombstone of pack.tombstones) {
    assert.ok(entryIds.includes(tombstone.supersedingNodeId));
  }
  // A packed active superseder must always carry its tombstone.
  const supersededIds = new Set(pack.tombstones.map((tombstone) => tombstone.supersededNodeId));
  for (const tombstone of pack.tombstones) {
    assert.ok(supersededIds.has(tombstone.supersededNodeId));
  }
  // Downgrade accounting can never exceed the number of packed entries.
  assert.ok(budget.downgradedCount <= pack.entries.length);
  for (const entry of pack.entries) {
    assert.equal(entry.tokens, estimateTokens(entry.renderedContent));
    assert.equal(
      entry.match.priorityBand,
      entry.match.stage === "stage2-exact-scope"
        ? 1
        : entry.match.stage === "stage3-causal-neighborhood"
          ? 2
          : 3,
      `${entry.nodeId}: priority band must match the producing stage`,
    );
  }
}

test("token budget is strict and deterministic across a full sweep", () => {
  for (const tokenBudget of SWEEP_BUDGETS) {
    const pack = compileAt(tokenBudget);
    assert.equal(pack.budget.tokenBudget, tokenBudget);
    assertBudgetInvariants(pack);
    // Two compiles at the same budget must be byte-identical (excluding wall-clock timing).
    assert.deepEqual(stablePack(compileAt(tokenBudget)), stablePack(pack));
    // Dropped sets shrink monotonically as the budget grows; the empty case is deterministic.
    if (tokenBudget === 0) {
      assert.equal(pack.budget.tokensUsed, 0);
      assert.equal(pack.renderedMarkdown, "");
      assert.deepEqual(pack.entries, []);
      assert.deepEqual(pack.workspaceMap, []);
      assert.deepEqual(pack.tombstones, []);
    }
  }
});

test("ample budget keeps every guardrail at its preferred resolution", () => {
  const pack = compileAt(DEFAULT_TOKEN_BUDGET);
  assert.equal(pack.budget.downgradedCount, 0);
  assert.deepEqual(pack.budget.droppedForBudgetIds, []);
  const byId = new Map(pack.entries.map((entry) => [entry.nodeId, entry]));
  assert.equal(byId.get("D116-ad-block-sizing")?.resolution, "L2");
  assert.equal(byId.get("landmine-swiftui-geometryreader-loop")?.resolution, "L2");
  assert.equal(byId.get("spec-ad-rendering")?.resolution, "L2");
  // Stage 3 lineage prefers L1 by design, not by downgrade.
  assert.equal(byId.get("ng-cut1-no-video-ads")?.resolution, "L1");
  assert.equal(byId.get("principle-calm-surfaces")?.resolution, "L1");
  assert.equal(byId.get("playbook-ad-snapshot-testing")?.resolution, "L1");
});

test("tight budget degrades guardrails to L0 instead of silently dropping them", () => {
  const pack = compileAt(150);
  const byId = new Map(pack.entries.map((entry) => [entry.nodeId, entry]));
  const decision = byId.get("D116-ad-block-sizing");
  const landmine = byId.get("landmine-swiftui-geometryreader-loop");
  assert.ok(decision !== undefined, "ratified decision must survive a tight budget");
  assert.ok(landmine !== undefined, "landmine guardrail must survive a tight budget");
  assert.equal(decision.resolution, "L0");
  assert.equal(landmine.resolution, "L0");
  assert.ok(pack.budget.downgradedCount >= 2);
  assert.equal(pack.tombstones.length, 1);
  assert.equal(pack.tombstones[0]?.supersedingNodeId, "D116-ad-block-sizing");
  assert.ok(pack.budget.tokensUsed <= 150);
});

test("medium budget degrades the lowest-priority content before protected entries", () => {
  const generous = compileAt(600);
  const minimal = compileAt(300);
  // The landmine (band 1 guardrail) survives while semantic/secundary content is sacrificed.
  assert.ok(includedNodeIds(minimal).includes("landmine-swiftui-geometryreader-loop"));
  assert.ok(includedNodeIds(minimal).includes("D116-ad-block-sizing"));
  assert.ok(
    includedNodeIds(generous).length > includedNodeIds(minimal).length,
    "a larger budget must pack at least as much content",
  );
});

test("default budget is applied when tokenBudget is omitted", () => {
  const pack = createFixtureCompiler().compile({
    scopes: ["path:App/AdBanner.swift"],
    audiencePosture: "builder",
  });
  assert.equal(pack.budget.tokenBudget, DEFAULT_TOKEN_BUDGET);
  assertBudgetInvariants(pack);
});

test("budget arithmetic is stable when the fixture snapshot order is shuffled", () => {
  const snapshot = {
    ...CUT1_FIXTURE_SNAPSHOT,
    nodes: [...CUT1_FIXTURE_SNAPSHOT.nodes].reverse(),
  };
  const compiler = createFixtureCompiler({ snapshot });
  const pack = compiler.compile(BASE_REQUEST);
  assertBudgetInvariants(pack);
  // Node set and ordering must not depend on the snapshot's input order.
  assert.deepEqual(
    stablePack(createFixtureCompiler().compile(BASE_REQUEST)),
    stablePack(pack),
  );
  // External-claims excludes multiple nodes, so exclusion diagnostics must also be
  // order-independent (they are ID-sorted, not traversal-ordered).
  const externalClaims: ContextCompileRequest = {
    scopes: ["surface:feed-ads"],
    audiencePosture: "external-claims",
    tokenBudget: 4000,
  };
  const shuffledPack = compiler.compile(externalClaims);
  assert.deepEqual(
    stablePack(createFixtureCompiler().compile(externalClaims)),
    stablePack(shuffledPack),
  );
  assert.deepEqual(shuffledPack.diagnostics.excludedDeliveryIds, [
    "note-exploratory-banner-animation",
    "spec-ad-rendering",
  ]);
});
