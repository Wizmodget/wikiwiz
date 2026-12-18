/**
 * Independent conformance audit for the deterministic 4-stage `context.compile` engine
 * (`WOS-11`, `compiler-auditor`).
 *
 * This suite is deliberately written without `./test-helpers.ts`: it re-derives every
 * expectation from the locked contracts (`contracts/compiler.ts`, `contracts/fixtures.ts`,
 * `contracts/ontology.ts`, `contracts/proposals.ts`), the telemetry DDL, the compiler spec,
 * `D003`, and the WOS-11 acceptance criteria. It re-executes the golden cases, attacks the
 * budget/tombstone/D003/telemetry invariants, and dogfoods a live `refs/heads/main` compile.
 *
 * Reviewer note: findings are reported separately from this suite; nothing here weakens the
 * locked golden fixtures or edits deliverable source files.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CUT1_COMPILER_GOLDEN_CASES,
  CUT1_FIXTURE_SNAPSHOT,
  DEFAULT_TOKEN_BUDGET,
  TOKEN_ESTIMATOR_ID,
  estimateTokens,
  formatSupersessionTombstone,
} from "../contracts/index.js";
import type {
  CompiledNodeEntry,
  ContextCompileRequest,
  ContextPack,
  DeliveryState,
  EpistemicStatus,
  NodeLinks,
  NodeType,
  ResolutionTier,
  ScopeSelector,
  VaultSnapshot,
  WikiNode,
} from "../contracts/index.js";
import { readVaultSnapshot } from "../git/index.js";
import { generateNodeDigest, openTelemetryStoreInMemory } from "../storage/index.js";
import {
  createContextCompiler,
  parseScopeSelectors,
  scopeSelectorsMatch,
} from "./index.js";

/* -------------------------------------------------------------------------------------------- */
/* Independent fixtures / helpers                                                                */
/* -------------------------------------------------------------------------------------------- */

const FIXTURE_BY_ID = new Map<string, WikiNode>(
  CUT1_FIXTURE_SNAPSHOT.nodes.map((node) => [node.id, node]),
);
const RATIFIED_STATUSES: ReadonlySet<EpistemicStatus> = new Set<EpistemicStatus>([
  "active-truth",
  "ratified-decision",
]);
const UNRATIFIED_STATUSES: ReadonlySet<EpistemicStatus> = new Set<EpistemicStatus>([
  "exploratory",
  "hypothesis",
]);
const L2_GUARDRAIL_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  "landmine",
  "killed-approach",
  "env-fact",
  "decision",
  "spec",
  "architecture",
]);

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function compilerFor(snapshot: VaultSnapshot = CUT1_FIXTURE_SNAPSHOT) {
  return createContextCompiler({
    workspaceRoot: snapshot.workspaceRoot,
    vaultSource: { readSnapshot: () => snapshot },
  });
}

function compile(
  request: ContextCompileRequest,
  snapshot: VaultSnapshot = CUT1_FIXTURE_SNAPSHOT,
): ContextPack {
  return compilerFor(snapshot).compile(request);
}

/** Every node physically present in a pack (authoritative entries, then navigation map). */
function packNodeIds(pack: ContextPack): readonly string[] {
  return [
    ...pack.entries.map((entry) => entry.nodeId),
    ...pack.workspaceMap.map((entry) => entry.nodeId),
  ];
}

function entryById(pack: ContextPack, nodeId: string): CompiledNodeEntry | undefined {
  return pack.entries.find((entry) => entry.nodeId === nodeId);
}

function sectionById(pack: ContextPack, sectionId: ContextPack["sections"][number]["id"]) {
  return pack.sections.find((section) => section.id === sectionId);
}

/** JSON-stable pack with wall-clock/telemetry-id/order-insensitive diagnostics fields masked. */
function stablePack(pack: ContextPack): unknown {
  const clone = JSON.parse(JSON.stringify(pack)) as {
    diagnostics: Record<string, unknown> & { durationMs?: number; telemetryEventId?: string };
  };
  delete clone.diagnostics.durationMs;
  delete clone.diagnostics.telemetryEventId;
  for (const key of ["excludedArchivedIds", "excludedDeliveryIds", "excludedSupersededIds"]) {
    const value = clone.diagnostics[key];
    if (Array.isArray(value)) {
      value.sort();
    }
  }
  return clone;
}

function assertStableEqual(actual: ContextPack, expected: ContextPack, label: string): void {
  assert.deepEqual(stablePack(actual), stablePack(expected), label);
}

function contentTokenSum(pack: ContextPack): number {
  return (
    pack.tombstones.reduce((total, tombstone) => total + tombstone.tokens, 0) +
    pack.entries.reduce((total, entry) => total + entry.tokens, 0) +
    pack.workspaceMap.reduce((total, entry) => total + entry.tokens, 0)
  );
}

function preferredTier(entry: CompiledNodeEntry): ResolutionTier {
  if (entry.match.priorityBand !== 1) {
    return "L1";
  }
  return RATIFIED_STATUSES.has(entry.status) && L2_GUARDRAIL_TYPES.has(entry.type) ? "L2" : "L1";
}

function expectedBudget(request: ContextCompileRequest): number {
  if (request.tokenBudget === undefined || !Number.isFinite(request.tokenBudget)) {
    return DEFAULT_TOKEN_BUDGET;
  }
  return Math.max(0, Math.trunc(request.tokenBudget));
}

/**
 * Full structural/arithmetic invariant set for any pack: budget strictness, band partition,
 * section coverage, resolution/token coupling, tombstone coupling, and exclusion of
 * archived/superseded content.
 */
function assertPackInvariants(
  pack: ContextPack,
  request: ContextCompileRequest,
  universe: ReadonlyMap<string, WikiNode> = FIXTURE_BY_ID,
): void {
  const { budget } = pack;
  assert.equal(pack.packVersion, "1.0");
  assert.equal(budget.tokenEstimatorId, TOKEN_ESTIMATOR_ID);
  assert.equal(budget.tokenBudget, expectedBudget(request));
  assert.equal(pack.audiencePosture, request.audiencePosture ?? "builder");
  assert.deepEqual(pack.requestedScopes, request.scopes);

  assert.equal(budget.tokensUsed, contentTokenSum(pack), "tokensUsed == tombstones + entries + map");
  assert.equal(
    budget.tokensUsed,
    budget.tombstoneTokens + budget.band1Tokens + budget.band2Tokens + budget.band3Tokens,
    "tokensUsed == tombstone + band1 + band2 + band3",
  );
  assert.ok(budget.tokensUsed <= budget.tokenBudget, "tokensUsed must never exceed tokenBudget");
  assert.equal(budget.tokensRemaining, budget.tokenBudget - budget.tokensUsed);
  assert.ok(
    estimateTokens(pack.renderedMarkdown) <= budget.tokenBudget,
    "rendered Markdown must never exceed tokenBudget",
  );

  // Bands partition the authoritative entries; band 3 also carries the L0 map.
  for (const band of [1, 2, 3] as const) {
    const entryTokens = pack.entries
      .filter((entry) => entry.match.priorityBand === band)
      .reduce((total, entry) => total + entry.tokens, 0);
    const actual =
      band === 1 ? budget.band1Tokens : band === 2 ? budget.band2Tokens : budget.band3Tokens;
    const mapTokens =
      band === 3
        ? pack.workspaceMap.reduce((total, entry) => total + entry.tokens, 0)
        : 0;
    assert.equal(actual, entryTokens + mapTokens, `band${band} token accounting`);
  }

  // Sections: every packed node belongs to exactly one logical section and tokens reconcile.
  assert.equal(
    pack.sections.reduce((total, section) => total + section.tokens, 0),
    budget.tokensUsed,
    "section tokens must sum to tokensUsed",
  );
  const entrySections = new Map<string, string>();
  const mapSectionIds = new Set<string>();
  for (const section of pack.sections) {
    for (const nodeId of section.nodeIds) {
      if (section.id === "workspace-l0-map") {
        mapSectionIds.add(nodeId);
        continue;
      }
      assert.equal(entrySections.get(nodeId), undefined, `${nodeId}: duplicate section membership`);
      entrySections.set(nodeId, section.id);
    }
  }
  for (const entry of pack.entries) {
    assert.ok(entrySections.has(entry.nodeId), `${entry.nodeId}: entry in no section`);
    if (entry.epistemicWarning) {
      assert.equal(entrySections.get(entry.nodeId), "unratified-exploratory-notes");
    } else if (entry.match.priorityBand === 2) {
      assert.equal(entrySections.get(entry.nodeId), "causal-lineage-context");
    } else {
      assert.equal(entrySections.get(entry.nodeId), "ratified-guardrails-and-truth");
    }
  }
  for (const entry of pack.workspaceMap) {
    assert.equal(entry.resolution, "L0");
    assert.equal(entry.epistemicWarning, false, `${entry.nodeId}: unratified map row`);
    assert.ok(mapSectionIds.has(entry.nodeId), `${entry.nodeId}: map row outside L0 section`);
    assert.equal(entrySections.get(entry.nodeId), undefined);
  }

  // Entry provenance/resolution coupling.
  for (const entry of pack.entries) {
    const node = universe.get(entry.nodeId);
    if (node !== undefined) {
      assert.equal(entry.contentSha256, node.provenance.contentSha256);
      assert.equal(entry.contentSha256, sha256(node.rawMarkdown));
      assert.equal(entry.relativePath, node.provenance.relativePath);
      assert.equal(entry.workspaceId, node.provenance.workspaceId);
      assert.equal(entry.inherited, node.provenance.inherited);
      assert.equal(entry.needsReview, node.needsReview === true);
      const digest = generateNodeDigest(node);
      const expectedContent =
        entry.resolution === "L2"
          ? node.rawMarkdown
          : entry.resolution === "L1"
            ? digest.l1Digest
            : digest.l0Signature;
      const expectedTokens =
        entry.resolution === "L2"
          ? digest.l2Tokens
          : entry.resolution === "L1"
            ? digest.l1Tokens
            : digest.l0Tokens;
      assert.equal(entry.renderedContent, expectedContent, `${entry.nodeId}: tier bytes`);
      assert.equal(entry.tokens, expectedTokens, `${entry.nodeId}: digest tier tokens`);
    }
    assert.equal(entry.tokens, estimateTokens(entry.renderedContent));
    assert.equal(entry.epistemicWarning, UNRATIFIED_STATUSES.has(entry.status));
    assert.equal(
      entry.match.priorityBand,
      entry.match.stage === "stage2-exact-scope"
        ? 1
        : entry.match.stage === "stage3-causal-neighborhood"
          ? 2
          : 3,
      `${entry.nodeId}: priorityBand must match producing stage`,
    );
    if (entry.match.stage === "stage2-exact-scope") {
      assert.ok(entry.match.matchedScopes.length > 0);
      for (const matched of entry.match.matchedScopes) {
        assert.ok(request.scopes.includes(matched));
      }
    } else {
      assert.deepEqual(entry.match.matchedScopes, []);
    }
    if (entry.match.causalVia !== undefined) {
      const via = entry.match.causalVia;
      assert.ok(via.hopDistance >= 1 && via.hopDistance <= (request.maxCausalHops ?? 2));
      assert.ok(["derives-from", "constrains", "addresses"].includes(via.verb));
      assert.ok(universe.has(via.fromNodeId), `${entry.nodeId}: causalVia source missing`);
    }
    if (entry.match.stage === "stage4-semantic-margin" && entry.match.relevanceScore !== undefined) {
      assert.ok(Number.isFinite(entry.match.relevanceScore));
      assert.ok(entry.match.relevanceScore > 0);
    }
  }

  const expectedDowngrades = pack.entries.filter(
    (entry) => entry.resolution !== preferredTier(entry),
  ).length;
  assert.equal(budget.downgradedCount, expectedDowngrades, "downgradedCount definition");

  assert.equal(new Set(budget.droppedForBudgetIds).size, budget.droppedForBudgetIds.length);
  const physicallyPacked = new Set(packNodeIds(pack));
  for (const droppedId of budget.droppedForBudgetIds) {
    assert.ok(!physicallyPacked.has(droppedId), `${droppedId}: dropped but packed`);
    assert.ok(universe.has(droppedId), `${droppedId}: dropped id is not canonical`);
  }

  for (const tombstone of pack.tombstones) {
    assert.equal(
      tombstone.line,
      formatSupersessionTombstone(tombstone.supersededNodeId, tombstone.supersedingNodeId),
    );
    assert.equal(tombstone.tokens, estimateTokens(tombstone.line));
    assert.ok(entryById(pack, tombstone.supersedingNodeId) !== undefined, "tombstone without entry");
  }

  const surfaces = JSON.stringify({
    entries: pack.entries,
    workspaceMap: pack.workspaceMap,
    sections: pack.sections,
    tombstones: pack.tombstones,
    renderedMarkdown: pack.renderedMarkdown,
  });
  for (const entry of [...pack.entries, ...pack.workspaceMap]) {
    assert.ok(entry.status !== "archived", `${entry.nodeId}: archived node packed`);
    assert.ok(entry.status !== "superseded", `${entry.nodeId}: superseded node packed`);
  }
  assert.ok(!surfaces.includes("Legacy 320pt Ad Banner Sizing"), "superseded title leaked");
  assert.ok(!surfaces.includes("Archived Alpha Brainstorm"), "archived title leaked");
}

/** Builds a snapshot with extra nodes merged into canonical ID order. */
function snapshotWith(extraNodes: readonly WikiNode[]): VaultSnapshot {
  const nodes = [...CUT1_FIXTURE_SNAPSHOT.nodes, ...extraNodes].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  return { ...CUT1_FIXTURE_SNAPSHOT, nodes };
}

interface SyntheticNodeInput {
  readonly id: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly scopes: readonly ScopeSelector[];
  readonly delivery?: DeliveryState;
  readonly needsReview?: boolean;
  readonly links?: NodeLinks;
  readonly inherited?: boolean;
  readonly rawMarkdown?: string;
}

/** Constructs a valid `WikiNode` from the fixture shape for adversarial probes. */
function makeNode(input: SyntheticNodeInput): WikiNode {
  const base = FIXTURE_BY_ID.get("principle-calm-surfaces");
  assert.ok(base !== undefined);
  const rawMarkdown =
    input.rawMarkdown ??
    `---\nid: ${input.id}\ntype: ${input.type}\nstatus: ${input.status}\nowners: [auditor]\n---\n\n# ${input.id}\n\nSynthetic audit node.\n`;
  return {
    id: input.id,
    type: input.type,
    status: input.status,
    ...(input.delivery !== undefined ? { delivery: input.delivery } : {}),
    owners: ["auditor"],
    scopes: input.scopes,
    invariants: {},
    links: input.links ?? {},
    ...(input.needsReview !== undefined ? { needsReview: input.needsReview } : {}),
    title: input.id,
    body: rawMarkdown,
    rawMarkdown,
    wikilinks: [],
    provenance: {
      ...base.provenance,
      inherited: input.inherited ?? false,
      vaultRole: input.inherited === true ? "org-root" : "product-workspace",
      workspaceId: input.inherited === true ? "wizos" : CUT1_FIXTURE_SNAPSHOT.manifest.workspace.id,
      relativePath: `wiki/audit/${input.id}.md`,
      contentSha256: sha256(rawMarkdown),
    },
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Golden cases — locked hard expectations                                                       */
/* -------------------------------------------------------------------------------------------- */

for (const golden of CUT1_COMPILER_GOLDEN_CASES) {
  test(`audit golden ${golden.name}: locked expectations + invariants`, () => {
    const pack = compile(golden.request);

    assert.equal(pack.packVersion, "1.0");
    assert.equal(pack.workspaceId, CUT1_FIXTURE_SNAPSHOT.manifest.workspace.id);
    assert.equal(pack.sourceRef, CUT1_FIXTURE_SNAPSHOT.sourceRef);
    assert.equal(pack.commitSha, CUT1_FIXTURE_SNAPSHOT.commitSha);
    assert.equal(pack.audiencePosture, golden.request.audiencePosture ?? "builder");
    assert.deepEqual(pack.requestedScopes, golden.request.scopes);

    const present = packNodeIds(pack);
    for (const nodeId of golden.mustIncludeEntryIds) {
      assert.ok(present.includes(nodeId), `expected "${nodeId}" in [${present.join(", ")}]`);
    }
    for (const nodeId of golden.mustExcludeEntryIds) {
      assert.ok(!present.includes(nodeId), `forbidden "${nodeId}" leaked into [${present.join(", ")}]`);
    }

    assert.deepEqual(
      pack.tombstones.map((tombstone) => tombstone.line),
      golden.expectedTombstoneLines,
    );

    assert.equal(pack.diagnostics.contextMiss, golden.expectedContextMiss);
    if (golden.expectedContextMiss) {
      assert.equal(pack.diagnostics.contextMissReason, "zero-governing-nodes");
      assert.equal(pack.diagnostics.governingHitCount, 0);
      assert.deepEqual(pack.entries, []);
      assert.deepEqual(pack.tombstones, []);
    } else {
      assert.equal(pack.diagnostics.contextMissReason, undefined);
      assert.ok(pack.diagnostics.governingHitCount > 0);
    }

    const unratifiedIds = sectionById(pack, "unratified-exploratory-notes")?.nodeIds ?? [];
    for (const nodeId of golden.mustIsolateExploratoryIds) {
      assert.ok(unratifiedIds.includes(nodeId), `"${nodeId}" missing from unratified section`);
      const entry = entryById(pack, nodeId);
      assert.ok(entry !== undefined);
      assert.equal(entry.epistemicWarning, true);
      assert.notEqual(entry.resolution, "L2");
      for (const section of pack.sections) {
        if (section.id === "unratified-exploratory-notes") continue;
        assert.ok(!section.nodeIds.includes(nodeId), `"${nodeId}" leaked into ${section.id}`);
      }
    }

    assertPackInvariants(pack, golden.request);
  });
}

test("audit golden: supersession tombstone bytes are the locked 118-byte / 30-token line", () => {
  const pack = compile(CUT1_COMPILER_GOLDEN_CASES[0].request);
  assert.equal(pack.tombstones.length, 1);
  const tombstone = pack.tombstones[0];
  assert.ok(tombstone !== undefined);
  assert.equal(
    tombstone.line,
    "TOMBSTONE: D082-legacy-banners is superseded by D116-ad-block-sizing. Ignore legacy references to D082-legacy-banners.",
  );
  assert.equal(Buffer.byteLength(tombstone.line, "utf8"), 118);
  assert.equal(tombstone.tokens, 30);
  assert.equal(tombstone.supersededNodeId, "D082-legacy-banners");
  assert.equal(tombstone.supersedingNodeId, "D116-ad-block-sizing");
});

test("audit golden: governingHitCount is post-Stage-1 and pre-budget", () => {
  assert.equal(compile(CUT1_COMPILER_GOLDEN_CASES[0].request).diagnostics.governingHitCount, 3);
  assert.equal(compile(CUT1_COMPILER_GOLDEN_CASES[1].request).diagnostics.governingHitCount, 2);
  assert.equal(compile(CUT1_COMPILER_GOLDEN_CASES[2].request).diagnostics.governingHitCount, 2);
  // A degenerate budget that packs nothing still reports the scope join it observed.
  const tiny = compile({ ...CUT1_COMPILER_GOLDEN_CASES[0].request, tokenBudget: 10 });
  assert.equal(tiny.diagnostics.governingHitCount, 3);
  assert.equal(tiny.diagnostics.contextMiss, false);
});

/* -------------------------------------------------------------------------------------------- */
/* Budget strictness + downgrade determinism                                                     */
/* -------------------------------------------------------------------------------------------- */

const BASE = CUT1_COMPILER_GOLDEN_CASES[0].request;

test("audit budget: exhaustive 0..120 strictness and two-run determinism", () => {
  for (let tokenBudget = 0; tokenBudget <= 120; tokenBudget += 1) {
    const request: ContextCompileRequest = { ...BASE, tokenBudget };
    const first = compile(request);
    const second = compile(request);
    assertPackInvariants(first, request);
    assertStableEqual(second, first, `budget ${tokenBudget} is not deterministic`);
  }
});

test("audit budget: wider sweep keeps strict accounting + rendered-payload bound", () => {
  for (const tokenBudget of [0, 1, 30, 55, 60, 80, 100, 150, 200, 300, 400, 600, 1000, 2000, 4000, 6000, 12000]) {
    for (const golden of CUT1_COMPILER_GOLDEN_CASES) {
      const request: ContextCompileRequest = { ...golden.request, tokenBudget };
      assertPackInvariants(compile(request), request);
    }
  }
});

test("audit budget: zero, negative, fractional, NaN, omitted", () => {
  const zero = compile({ ...BASE, tokenBudget: 0 });
  assert.equal(zero.budget.tokensUsed, 0);
  assert.equal(zero.renderedMarkdown, "");
  assert.deepEqual(zero.entries, []);
  assert.deepEqual(zero.workspaceMap, []);
  assert.deepEqual(zero.tombstones, []);

  const negative = compile({ ...BASE, tokenBudget: -42 });
  assert.equal(negative.budget.tokenBudget, 0);
  assert.equal(negative.budget.tokensUsed, 0);

  const fractional = compile({ ...BASE, tokenBudget: 0.9 });
  assert.equal(fractional.budget.tokenBudget, 0);

  const notANumber = compile({ ...BASE, tokenBudget: Number.NaN });
  assert.equal(notANumber.budget.tokenBudget, DEFAULT_TOKEN_BUDGET);

  const { tokenBudget: _omitted, ...withoutBudget } = BASE;
  assert.equal(compile(withoutBudget).budget.tokenBudget, DEFAULT_TOKEN_BUDGET);
});

test("audit budget: guardrails degrade L2 -> L1 -> L0 before being dropped", () => {
  let sawGuardrailAtL0 = false;
  for (let tokenBudget = 60; tokenBudget <= 240; tokenBudget += 1) {
    const pack = compile({ ...BASE, tokenBudget });
    if (
      pack.entries.some(
        (entry) => L2_GUARDRAIL_TYPES.has(entry.type) && entry.resolution === "L0",
      )
    ) {
      sawGuardrailAtL0 = true;
      break;
    }
  }
  assert.ok(sawGuardrailAtL0, "guardrails must degrade to L0 before being dropped");
});

test("audit budget: tombstone disappears with its successor instead of overrunning", () => {
  for (let tokenBudget = 0; tokenBudget <= 400; tokenBudget += 5) {
    const pack = compile({ ...BASE, tokenBudget });
    assert.ok(pack.budget.tokensUsed <= tokenBudget);
    for (const tombstone of pack.tombstones) {
      assert.ok(entryById(pack, tombstone.supersedingNodeId) !== undefined);
    }
    const d116 = entryById(pack, "D116-ad-block-sizing");
    if (d116 !== undefined) {
      assert.equal(pack.tombstones.length, 1, `budget ${tokenBudget}: D116 packed without tombstone`);
    }
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Determinism                                                                                   */
/* -------------------------------------------------------------------------------------------- */

test("audit determinism: repeated compiles identical modulo timing/event id", () => {
  for (const golden of CUT1_COMPILER_GOLDEN_CASES) {
    const request: ContextCompileRequest = { ...golden.request, recordTelemetry: false };
    assertStableEqual(compile(request), compile(request), golden.name);
  }
});

test("audit determinism: snapshot node order does not change the pack", () => {
  const permutations = [
    (nodes: readonly WikiNode[]) => [...nodes].reverse(),
    (nodes: readonly WikiNode[]) => [...nodes.slice(5), ...nodes.slice(0, 5)],
  ];
  for (const golden of CUT1_COMPILER_GOLDEN_CASES.slice(0, 3)) {
    const request: ContextCompileRequest = { ...golden.request, recordTelemetry: false };
    const baseline = compile(request);
    for (const permute of permutations) {
      const shuffled: VaultSnapshot = { ...CUT1_FIXTURE_SNAPSHOT, nodes: permute(CUT1_FIXTURE_SNAPSHOT.nodes) };
      assertStableEqual(compile(request, shuffled), baseline, `${golden.name}: shuffled snapshot`);
    }
  }
});

test("audit causal: maxCausalHops=1 keeps hop-1 lineage and drops hop-2", () => {
  const defaultHops = compile(CUT1_COMPILER_GOLDEN_CASES[2].request);
  assert.ok(entryById(defaultHops, "principle-calm-surfaces") !== undefined, "default 2 hops reaches hop 2");
  const oneHopRequest: ContextCompileRequest = { ...CUT1_COMPILER_GOLDEN_CASES[2].request, maxCausalHops: 1 };
  const oneHop = compile(oneHopRequest);
  assertPackInvariants(oneHop, oneHopRequest);
  assert.ok(entryById(oneHop, "spec-ad-rendering") !== undefined, "hop-1 lineage must survive");
  assert.equal(entryById(oneHop, "principle-calm-surfaces"), undefined, "hop-2 node must be excluded");
});

test("audit determinism: packaged entries are grouped by ascending priority band", () => {
  const pack = compile(BASE);
  let previousBand = 0;
  for (const entry of pack.entries) {
    assert.ok(entry.match.priorityBand >= previousBand);
    previousBand = entry.match.priorityBand;
  }
});

/* -------------------------------------------------------------------------------------------- */
/* D003 isolation                                                                                */
/* -------------------------------------------------------------------------------------------- */

test("audit D003: exploratory/hypothesis isolation and section ordering", () => {
  const pack = compile(CUT1_COMPILER_GOLDEN_CASES[2].request);
  for (const entry of pack.entries) {
    assert.equal(entry.epistemicWarning, UNRATIFIED_STATUSES.has(entry.status));
    if (entry.epistemicWarning) {
      assert.notEqual(entry.resolution, "L2");
      assert.ok(
        (sectionById(pack, "unratified-exploratory-notes")?.nodeIds ?? []).includes(entry.nodeId),
      );
    }
  }
  const ratifiedIndex = pack.renderedMarkdown.indexOf("## Human-Ratified Guardrails & Truth");
  const unratifiedIndex = pack.renderedMarkdown.indexOf("## Unratified Exploratory Notes");
  assert.ok(ratifiedIndex >= 0);
  assert.ok(unratifiedIndex > ratifiedIndex, "unratified notes must render after ratified truth");

  const hypothesis = makeNode({
    id: "note-audit-hypothesis",
    type: "note",
    status: "hypothesis",
    scopes: ["domain:design"],
    rawMarkdown:
      "---\nid: note-audit-hypothesis\ntype: note\nstatus: hypothesis\nowners: [auditor]\nscopes:\n  - domain:design\n---\n\n# Hypothesis\n\nAUDIT-HYPOTHESIS-NEEDLE unproven.\n",
  });
  const snapshot = snapshotWith([hypothesis]);
  const builderPack = compile(
    { scopes: ["domain:design"], audiencePosture: "builder", tokenBudget: 6000 },
    snapshot,
  );
  const entry = entryById(builderPack, hypothesis.id);
  assert.ok(entry !== undefined);
  assert.equal(entry.epistemicWarning, true);
  assert.notEqual(entry.resolution, "L2");
  assert.deepEqual(sectionById(builderPack, "unratified-exploratory-notes")?.nodeIds, [
    hypothesis.id,
  ]);

  const externalPack = compile(
    { scopes: ["domain:design"], audiencePosture: "external-claims", tokenBudget: 6000 },
    snapshot,
  );
  assert.ok(!packNodeIds(externalPack).includes(hypothesis.id));
  assert.ok(!externalPack.renderedMarkdown.includes("AUDIT-HYPOTHESIS-NEEDLE"));
});

/* -------------------------------------------------------------------------------------------- */
/* Delivery filtering / external-claims                                                          */
/* -------------------------------------------------------------------------------------------- */

test("audit external-claims: locked to shipped, overrides ignored, no unratified context", () => {
  const baseRequest: ContextCompileRequest = {
    scopes: ["surface:feed-ads"],
    audiencePosture: "external-claims",
    tokenBudget: 4000,
  };
  const baseline = compile(baseRequest);
  assert.deepEqual(
    [...baseline.entries.map((entry) => entry.nodeId)].sort(),
    ["D116-ad-block-sizing", "principle-calm-surfaces", "spec-feed-core"],
  );
  for (const allowedDeliveries of [["planned"], ["retired"], []] as readonly (readonly DeliveryState[])[]) {
    const pack = compile({ ...baseRequest, allowedDeliveries });
    assert.deepEqual(
      [...pack.entries.map((entry) => entry.nodeId)].sort(),
      ["D116-ad-block-sizing", "principle-calm-surfaces", "spec-feed-core"],
      `allowedDeliveries override ${JSON.stringify(allowedDeliveries)} must be ignored`,
    );
    assert.ok(!packNodeIds(pack).includes("spec-ad-rendering"));
  }
  const relaxed = compile({ ...baseRequest, includeExploratory: true });
  assert.ok(!packNodeIds(relaxed).includes("note-exploratory-banner-animation"));
  for (const entry of [...relaxed.entries, ...relaxed.workspaceMap]) {
    assert.ok(RATIFIED_STATUSES.has(entry.status));
  }
  const surfaces = JSON.stringify({
    entries: baseline.entries,
    workspaceMap: baseline.workspaceMap,
    sections: baseline.sections,
    renderedMarkdown: baseline.renderedMarkdown,
  });
  for (const needle of [
    "Native Feed Ad Rendering",
    "Feed ad slots reserve a deterministic 244pt frame",
    "skeleton_fade_ms",
    "Subtle Shimmer vs Static Placeholder",
    "Unratified observation from session harvest",
  ]) {
    assert.ok(!surfaces.includes(needle), `external-claims leaked "${needle}"`);
  }
});

test("audit delivery: delivery-less spec is unshippable, delivery-less decision is claimable", () => {
  const specNoDelivery = makeNode({
    id: "spec-audit-no-delivery",
    type: "spec",
    status: "active-truth",
    scopes: ["surface:feed-ads"],
  });
  const decisionNoDelivery = makeNode({
    id: "D999-audit-no-delivery",
    type: "decision",
    status: "ratified-decision",
    scopes: ["surface:feed-ads"],
  });
  const snapshot = snapshotWith([specNoDelivery, decisionNoDelivery]);
  const pack = compile(
    { scopes: ["surface:feed-ads"], audiencePosture: "external-claims", tokenBudget: 6000 },
    snapshot,
  );
  assert.ok(!packNodeIds(pack).includes(specNoDelivery.id));
  assert.ok(packNodeIds(pack).includes(decisionNoDelivery.id));
});

test("audit delivery: explicit allowedDeliveries filters only delivery-bearing nodes", () => {
  const request: ContextCompileRequest = {
    scopes: ["path:App/AdBanner.swift"],
    audiencePosture: "builder",
    tokenBudget: 6000,
    allowedDeliveries: ["planned"],
  };
  const pack = compile(request);
  assertPackInvariants(pack, request);
  const present = packNodeIds(pack);
  assert.ok(present.includes("spec-ad-rendering"), "planned spec must survive");
  assert.ok(!present.includes("spec-feed-core"), "shipped spec must be filtered");
  assert.ok(present.includes("D116-ad-block-sizing"), "delivery-less decision must survive");
});

/* -------------------------------------------------------------------------------------------- */
/* Context miss semantics                                                                        */
/* -------------------------------------------------------------------------------------------- */

test("audit context miss: reasons, empty scopes, partial matches, empty graph", () => {
  const unmatched = compile(CUT1_COMPILER_GOLDEN_CASES[3].request);
  assert.equal(unmatched.diagnostics.contextMiss, true);
  assert.equal(unmatched.diagnostics.contextMissReason, "zero-governing-nodes");
  assert.deepEqual(unmatched.entries, []);

  const invalidScopes = ["bogus", "path:", "::"] as unknown as readonly ScopeSelector[];
  const unparsable = compile({ scopes: invalidScopes, audiencePosture: "builder", tokenBudget: 6000 });
  assert.equal(unparsable.diagnostics.contextMiss, true);
  assert.equal(unparsable.diagnostics.contextMissReason, "unmatched-scope-selector");

  const mixedScopes = ["bogus", "path:Services/Billing/StripeWebhook.ts"] as unknown as readonly ScopeSelector[];
  const mixed = compile({ scopes: mixedScopes, audiencePosture: "builder", tokenBudget: 6000 });
  assert.equal(mixed.diagnostics.contextMiss, true);
  assert.equal(mixed.diagnostics.contextMissReason, "zero-governing-nodes");

  const emptyScopes = compile({ scopes: [], audiencePosture: "builder", tokenBudget: 6000 });
  assert.equal(emptyScopes.diagnostics.contextMiss, false);
  assert.equal(emptyScopes.diagnostics.contextMissReason, undefined);
  assert.equal(emptyScopes.entries.length, 0);
  assert.ok(emptyScopes.workspaceMap.length > 0);

  const partial = compile({
    scopes: ["path:App/AdBanner.swift", "path:No/Such/File.ts"],
    audiencePosture: "builder",
    tokenBudget: 6000,
  });
  assert.equal(partial.diagnostics.contextMiss, false);

  const emptyGraph = compile(
    { scopes: ["domain:design"], audiencePosture: "builder", tokenBudget: 6000 },
    { ...CUT1_FIXTURE_SNAPSHOT, nodes: [] },
  );
  assert.equal(emptyGraph.diagnostics.contextMiss, true);
  assert.equal(emptyGraph.budget.tokensUsed, 0);
});

/* -------------------------------------------------------------------------------------------- */
/* Telemetry coupling                                                                            */
/* -------------------------------------------------------------------------------------------- */

test("audit telemetry: compile event + context-miss link reproduce the pack", () => {
  const telemetry = openTelemetryStoreInMemory();
  try {
    const compiler = createContextCompiler({
      workspaceRoot: CUT1_FIXTURE_SNAPSHOT.workspaceRoot,
      vaultSource: { readSnapshot: () => CUT1_FIXTURE_SNAPSHOT },
      telemetryStore: telemetry,
    });
    const request: ContextCompileRequest = {
      ...CUT1_COMPILER_GOLDEN_CASES[0].request,
      callerId: "audit:session",
      workRef: "linear://WOS-11",
    };
    const pack = compiler.compile(request);
    const events = telemetry.database
      .prepare("SELECT * FROM compile_events ORDER BY rowid ASC")
      .all() as readonly Record<string, unknown>[];
    assert.equal(events.length, 1);
    const event = events[0];
    assert.ok(event !== undefined);
    assert.equal(pack.diagnostics.telemetryEventId, event.event_id);
    assert.equal(event.workspace_id, pack.workspaceId);
    assert.equal(event.caller_id, "audit:session");
    assert.equal(event.work_ref, "linear://WOS-11");
    assert.equal(event.audience_posture, pack.audiencePosture);
    assert.equal(event.source_ref, pack.sourceRef);
    assert.equal(event.commit_sha, pack.commitSha);
    assert.deepEqual(JSON.parse(String(event.requested_scopes_json)), [...pack.requestedScopes]);
    assert.equal(event.token_budget, pack.budget.tokenBudget);
    assert.equal(event.tokens_used, pack.budget.tokensUsed);
    assert.deepEqual(JSON.parse(String(event.included_node_ids_json)), [...packNodeIds(pack)]);
    assert.equal(event.tombstone_count, pack.tombstones.length);
    assert.equal(event.governing_hit_count, pack.diagnostics.governingHitCount);
    assert.ok(Number(event.duration_ms) >= 0);
    assert.equal(
      (telemetry.database.prepare("SELECT COUNT(*) AS c FROM context_misses").get() as { c: number }).c,
      0,
    );

    const missPack = compiler.compile(CUT1_COMPILER_GOLDEN_CASES[3].request);
    const misses = telemetry.database
      .prepare("SELECT * FROM context_misses")
      .all() as readonly Record<string, unknown>[];
    assert.equal(misses.length, 1);
    const miss = misses[0];
    assert.ok(miss !== undefined);
    assert.equal(miss.compile_event_id, missPack.diagnostics.telemetryEventId);
    assert.equal(miss.reason, "zero-governing-nodes");
    assert.equal(miss.resolved_by_node_id, null);
    assert.equal(telemetry.listUnresolvedContextMisses().length, 1);
  } finally {
    telemetry.close();
  }
});

test("audit telemetry: recordTelemetry:false, no store, and degenerate budgets never crash", () => {
  const noStore = compile({ ...BASE, recordTelemetry: false });
  assert.equal(noStore.diagnostics.telemetryEventId, undefined);
  assert.equal(compile(BASE).diagnostics.telemetryEventId, undefined);

  const telemetry = openTelemetryStoreInMemory();
  try {
    const compiler = createContextCompiler({
      workspaceRoot: CUT1_FIXTURE_SNAPSHOT.workspaceRoot,
      vaultSource: { readSnapshot: () => CUT1_FIXTURE_SNAPSHOT },
      telemetryStore: telemetry,
    });
    compiler.compile({ ...BASE, recordTelemetry: false });
    assert.equal(
      (telemetry.database.prepare("SELECT COUNT(*) AS c FROM compile_events").get() as { c: number }).c,
      0,
    );
    // The locked v1 DDL is `CHECK (token_budget > 0)`; 0 / negative / fractional must not trip it.
    for (const tokenBudget of [0, -1, -1000, 0.5]) {
      compiler.compile({ ...BASE, tokenBudget });
    }
    const rows = telemetry.database
      .prepare("SELECT token_budget, tokens_used FROM compile_events ORDER BY rowid ASC")
      .all() as unknown as readonly { token_budget: number; tokens_used: number }[];
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.ok(row.token_budget >= 1);
      assert.ok(row.tokens_used >= 0);
    }
  } finally {
    telemetry.close();
  }
});

/* -------------------------------------------------------------------------------------------- */
/* Scope-matching unit probes                                                                    */
/* -------------------------------------------------------------------------------------------- */

test("audit scopes: bidirectional glob, namespace isolation, invalid selectors", () => {
  const literal = parseScopeSelectors(["path:App/AdBanner.swift"])[0];
  const glob = parseScopeSelectors(["path:App/*.swift"])[0];
  assert.ok(literal !== undefined && glob !== undefined);
  assert.ok(scopeSelectorsMatch(literal, glob));
  assert.ok(scopeSelectorsMatch(glob, literal));

  const pathSelector = parseScopeSelectors(["path:monetization"])[0];
  const domainSelector = parseScopeSelectors(["domain:monetization"])[0];
  assert.ok(pathSelector !== undefined && domainSelector !== undefined);
  assert.equal(scopeSelectorsMatch(pathSelector, domainSelector), false);

  const broadMonetization = parseScopeSelectors(["domain:monet*"])[0];
  const monetization = parseScopeSelectors(["domain:monetization"])[0];
  assert.ok(broadMonetization !== undefined && monetization !== undefined);
  assert.ok(scopeSelectorsMatch(broadMonetization, monetization));

  const upperCase = parseScopeSelectors(["domain:Monetization"])[0];
  assert.ok(upperCase !== undefined);
  assert.equal(scopeSelectorsMatch(upperCase, monetization), false);

  assert.deepEqual(parseScopeSelectors(["bogus", "path:", "domain:"]), []);

  // End-to-end: a caller-side broader glob still joins a literal node scope.
  const broadPack = compile({ scopes: ["path:App/**"], audiencePosture: "builder", tokenBudget: 6000 });
  assert.ok(packNodeIds(broadPack).includes("D116-ad-block-sizing"));
});

/* -------------------------------------------------------------------------------------------- */
/* Multiple supersessions                                                                        */
/* -------------------------------------------------------------------------------------------- */

test("audit tombstones: multiple supersessions emit exact ordered lines", () => {
  const rawA = "---\nid: D900-a\ntype: decision\nstatus: superseded\nowners: [auditor]\n---\n\n# A\n";
  const rawB = "---\nid: D901-b\ntype: decision\nstatus: superseded\nowners: [auditor]\n---\n\n# B\n";
  const rawNew = "---\nid: D902-audit-new\ntype: decision\nstatus: ratified-decision\nowners: [auditor]\nscopes:\n  - domain:monetization\nlinks:\n  supersedes:\n    - D901-b\n    - D900-a\n---\n\n# New\n";
  const snapshot = snapshotWith([
    makeNode({ id: "D900-a", type: "decision", status: "superseded", scopes: ["domain:monetization"], rawMarkdown: rawA }),
    makeNode({ id: "D901-b", type: "decision", status: "superseded", scopes: ["domain:monetization"], rawMarkdown: rawB }),
    makeNode({
      id: "D902-audit-new",
      type: "decision",
      status: "ratified-decision",
      scopes: ["domain:monetization"],
      links: { supersedes: ["D901-b", "D900-a"] },
      rawMarkdown: rawNew,
    }),
  ]);
  const pack = compile({ scopes: ["domain:monetization"], audiencePosture: "builder", tokenBudget: 6000 }, snapshot);
  const newTombstones = pack.tombstones.filter(
    (tombstone) => tombstone.supersedingNodeId === "D902-audit-new",
  );
  assert.deepEqual(
    newTombstones.map((tombstone) => tombstone.line),
    [
      formatSupersessionTombstone("D900-a", "D902-audit-new"),
      formatSupersessionTombstone("D901-b", "D902-audit-new"),
    ],
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Public barrel                                                                                 */
/* -------------------------------------------------------------------------------------------- */

test("audit barrel: @wikiwiz/core root entrypoint re-exports the Cut 1 surface", async () => {
  const core = await import("../index.js");
  for (const exportName of [
    "createContextCompiler",
    "compileContext",
    "estimateTokens",
    "formatSupersessionTombstone",
    "CUT1_COMPILER_GOLDEN_CASES",
    "CUT1_FIXTURE_SNAPSHOT",
    "openIndexStoreInMemory",
    "openTelemetryStoreInMemory",
    "readVaultSnapshot",
    "verifyVaultGraph",
    "parseWikiNode",
    "parseWorkspaceManifest",
    "evaluateEligibility",
    "matchNodeScopes",
    "renderContextPackMarkdown",
  ]) {
    assert.ok(exportName in core, `missing root export "${exportName}"`);
  }
  assert.equal(typeof core.createContextCompiler, "function");
  assert.equal(typeof core.compileContext, "function");
  assert.equal(core.TOKEN_ESTIMATOR_ID, "utf8-byte-ceil4-v1");
  assert.equal(core.DEFAULT_TOKEN_BUDGET, 6000);
});

/* -------------------------------------------------------------------------------------------- */
/* Live dogfood against the real refs/heads/main graph                                           */
/* -------------------------------------------------------------------------------------------- */

function findDogfoodRoot(): string | null {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(override, "wiki"))) {
    return override;
  }
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (fs.existsSync(path.join(directory, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(directory, "wiki"))) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

const DOGFOOD_ROOT = findDogfoodRoot();
const REPO_ROOT = DOGFOOD_ROOT ?? "";

function git(...args: readonly string[]): string {
  return execFileSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8" }).trim();
}

test("audit dogfood: live refs/heads/main compile provenance + determinism + telemetry", (t) => {
  if (DOGFOOD_ROOT === null) {
    t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
    return;
  }
  const mainSha = git("rev-parse", "refs/heads/main");
  const committedNodeCount = git("ls-tree", "-r", "--name-only", "refs/heads/main", "--", "wiki")
    .split("\n")
    .filter((line) => line.endsWith(".md")).length;
  const snapshot = readVaultSnapshot({ workspaceRoot: REPO_ROOT });
  assert.equal(snapshot.sourceRef, "refs/heads/main");
  assert.equal(snapshot.commitSha, mainSha);
  assert.equal(snapshot.nodes.length, committedNodeCount);
  const universe = new Map(snapshot.nodes.map((node) => [node.id, node]));

  const request: ContextCompileRequest = {
    scopes: ["domain:context-compiler"],
    audiencePosture: "builder",
    tokenBudget: 6000,
    queryText: "deterministic four stage context compilation",
    workRef: "linear://WOS-11",
  };

  const telemetry = openTelemetryStoreInMemory();
  try {
    const compiler = createContextCompiler({ workspaceRoot: REPO_ROOT, telemetryStore: telemetry });
    const pack = compiler.compile(request);
    assertPackInvariants(pack, request, universe);
    assert.equal(pack.workspaceId, "wikiwiz");
    assert.equal(pack.sourceRef, "refs/heads/main");
    assert.equal(pack.commitSha, mainSha);
    assert.ok(pack.entries.length > 0);
    assert.ok(pack.entries.some((entry) => entry.nodeId === "spec-context-compiler-and-metabolism"));
    for (const entry of [...pack.entries, ...pack.workspaceMap]) {
      assert.ok(universe.has(entry.nodeId), `${entry.nodeId}: not a canonical wiki node`);
      assert.equal(entry.workspaceId, "wikiwiz");
      assert.ok(entry.status !== "archived" && entry.status !== "superseded");
    }

    const event = telemetry.database
      .prepare("SELECT * FROM compile_events ORDER BY rowid ASC")
      .get() as Record<string, unknown> | undefined;
    assert.ok(event !== undefined);
    assert.equal(pack.diagnostics.telemetryEventId, event.event_id);
    assert.equal(event.source_ref, "refs/heads/main");
    assert.equal(event.commit_sha, mainSha);
    assert.deepEqual(JSON.parse(String(event.included_node_ids_json)), [...packNodeIds(pack)]);

    const first = compiler.compile({ ...request, recordTelemetry: false });
    const second = compiler.compile({ ...request, recordTelemetry: false });
    assertStableEqual(second, first, "live graph compile is not deterministic");
  } finally {
    telemetry.close();
  }
});
