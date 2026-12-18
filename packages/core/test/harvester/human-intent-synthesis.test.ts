/**
 * Human-intent weighting & automatic context-miss coverage notes (`D007`, `WOS-45`).
 *
 * Covers every WOS-45 synthesis acceptance criterion:
 * 1. Explicit human steering / design rulings (`humanTurns`) become `exploratory` candidates and
 *    outrank low-level cross-session tool errors in the staged proposal band.
 * 2. Conversational moves (`"continue"`, `"Let's start WOS-45"`) never become nodes.
 * 3. `>= 2` unresolved `ContextMissRecord`s on one uncovered `path:` / `domain:` scope
 *    auto-draft a concise `exploratory` spec instead of leaving raw misses for humans.
 *
 * All fixtures are local, offline, and deterministic; no filesystem or network access.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  ContextMissRecord,
  DshSessionTrajectorySummary,
  HarvesterInputBundle,
  HarvesterSynthesisContext,
  ProvenanceRef,
  StagedProposalRecord,
  WikiNode,
} from "@wikiwiz/core";
import {
  DeterministicRuleSynthesizer,
  MIN_CONTEXT_MISS_CLUSTER_SIZE,
  classifyHumanRulingNodeType,
  isGovernedScopeSelector,
  looksLikeHumanRuling,
  targetPathForNode,
} from "@wikiwiz/core";

const WORKSPACE_ID = "wikiwiz";
const BASE_ISO = "2026-12-03T00:00:00.000Z";
const HEAD_SHA = "1805b32aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function at(minutes: number): string {
  return new Date(Date.parse(BASE_ISO) + minutes * 60_000).toISOString();
}

/** A complete `DshSessionTrajectorySummary` with the Sprint 4 human-turn fields. */
function makeTrajectory(
  overrides: Partial<DshSessionTrajectorySummary> = {},
): DshSessionTrajectorySummary {
  const sessionId = overrides.sessionId ?? "session-fixture-0001";
  return {
    sessionId,
    cwd: "/tmp/wikiwiz-harvester-fixture",
    origin: "user",
    parentSessionId: null,
    title: "Fixture session",
    providerId: "deepseek-official",
    modelId: "deepseek-flash",
    createdAtIso: at(0),
    lastEventAtIso: at(30),
    mtimeMs: Date.parse(at(30)),
    frameCount: 4,
    eventCount: 42,
    completedTurnCount: 1,
    interruptedTurnCount: 0,
    toolErrorExcerpts: [],
    escalationExcerpts: [],
    referencedPaths: [],
    referencedWorkRefs: [],
    humanTurns: [],
    assistantConclusions: [],
    sessionWatermarkSeq: 40,
    ...overrides,
  };
}

function makeBundle(overrides: Partial<HarvesterInputBundle> = {}): HarvesterInputBundle {
  return {
    workspaceId: WORKSPACE_ID,
    windowSince: at(0),
    windowUntil: at(60),
    headCommitSha: HEAD_SHA,
    trajectories: [],
    commits: [],
    completedReceipts: [],
    escalationThreads: [],
    ...overrides,
  };
}

function makeContextMiss(overrides: Partial<ContextMissRecord> = {}): ContextMissRecord {
  const missId = overrides.missId ?? "miss-fixture-1";
  return {
    missId,
    workspaceId: WORKSPACE_ID,
    reason: "zero-governing-nodes",
    requestedScopes: ["path:packages/cli/**"],
    resolvedByNodeId: null,
    createdAt: at(5),
    queryText: "How does the CLI resolve the workspace manifest?",
    ...overrides,
  };
}

/** Synthesis context with no canonical nodes or pending proposals unless overridden. */
function makeContext(
  overrides: Partial<HarvesterSynthesisContext> = {},
): HarvesterSynthesisContext {
  return {
    existingNodes: [],
    pendingProposals: [],
    playbookNode: null,
    maxProposals: 7,
    ...overrides,
  };
}

/** A long, explicit design ruling that clears the length and cue gates. */
const HUMAN_RULING =
  "Let's use a two-column layout instead of tabs for the review card so a newcomer can scan it quickly.";

/** Convenience: run the deterministic synthesizer over one bundle/context. */
async function synthesize(
  bundle: HarvesterInputBundle,
  context: HarvesterSynthesisContext,
) {
  return new DeterministicRuleSynthesizer().synthesizeProposals(bundle, context);
}

describe("human-ruling classification", () => {
  it("accepts explicit design rulings and rejects conversational moves", () => {
    assert.equal(looksLikeHumanRuling(HUMAN_RULING), true);
    assert.equal(looksLikeHumanRuling("We should never show raw scope globs in navigation."), true);
    assert.equal(looksLikeHumanRuling("I prefer rendered prose over word-level diffs here."), true);

    assert.equal(looksLikeHumanRuling("Let's start WOS-45"), false);
    assert.equal(looksLikeHumanRuling("continue"), false);
    assert.equal(looksLikeHumanRuling("Sounds good, please proceed with the plan."), false);
    // Clears the length gate but no ruling cue.
    assert.equal(
      looksLikeHumanRuling(
        "I read the whole document and it looks generally reasonable to me at this stage.",
      ),
      false,
    );
  });

  it("classifies a human ruling as a spec by default and honours stronger cues", () => {
    assert.equal(classifyHumanRulingNodeType(HUMAN_RULING), "spec");
    assert.equal(
      classifyHumanRulingNodeType("That approach is a dead end; do not re-attempt the polling loop."),
      "killed-approach",
    );
    assert.equal(
      classifyHumanRulingNodeType("The toolchain throws ENOENT on the postinstall build script."),
      "env-fact",
    );
  });
});

describe("human turns as candidate notes", () => {
  it("stages a human ruling as an exploratory spec with session provenance", async () => {
    const bundle = makeBundle({
      trajectories: [
        makeTrajectory({
          sessionId: "session-human-0001",
          humanTurns: [{ seq: 28, timestampIso: at(14), text: HUMAN_RULING }],
          referencedWorkRefs: ["linear://WOS-45"],
        }),
      ],
    });

    const candidates = await synthesize(bundle, makeContext());

    assert.equal(candidates.length, 1);
    const [candidate] = candidates;
    assert.equal(candidate?.operation, "create-node");
    assert.equal(candidate?.candidateNodeType, "spec");
    assert.equal(candidate?.candidateEpistemicStatus, "exploratory");
    assert.equal(candidate?.producerId, "daily-harvester");
    assert.equal(candidate?.modelTier, "economy");
    assert.ok(
      candidate?.targetRelativePath.startsWith("wiki/specs/"),
      `expected a wiki/specs path, got ${String(candidate?.targetRelativePath)}`,
    );
    assert.ok(
      candidate?.provenanceRefs.some(
        (ref: ProvenanceRef) =>
          ref.kind === "dsh-session" && ref.uri === "dsh://session/session-human-0001",
      ),
      "the human turn must be traced back to its DSH session",
    );
    assert.ok(
      candidate?.provenanceRefs.some(
        (ref: ProvenanceRef) => ref.uri === "linear://WOS-45" && ref.kind === "work-ref",
      ),
    );
    assert.match(candidate?.proposedMarkdown ?? "", /^---\nid: spec-/u);
    assert.match(candidate?.proposedMarkdown ?? "", /status: exploratory/u);
  });

  it("never stages conversational turns", async () => {
    const bundle = makeBundle({
      trajectories: [
        makeTrajectory({
          sessionId: "session-chat-0001",
          humanTurns: [
            { seq: 2, timestampIso: at(1), text: "Let's start WOS-45" },
            { seq: 9, timestampIso: at(2), text: "continue" },
            { seq: 14, timestampIso: at(3), text: "Sounds good, please proceed." },
          ],
        }),
      ],
    });

    assert.deepEqual(await synthesize(bundle, makeContext()), []);
  });

  it("ranks human rulings above cross-session tool errors", async () => {
    const sharedError = "bash: Error: EBUSY: resource busy or locked, open '.wikiwiz/index.sqlite'";
    const bundle = makeBundle({
      trajectories: [
        makeTrajectory({
          sessionId: "session-human-0002",
          humanTurns: [{ seq: 12, timestampIso: at(6), text: HUMAN_RULING }],
        }),
        makeTrajectory({
          sessionId: "session-errors-a",
          toolErrorExcerpts: [sharedError],
          humanTurns: [],
        }),
        makeTrajectory({
          sessionId: "session-errors-b",
          toolErrorExcerpts: [sharedError],
          humanTurns: [],
        }),
      ],
    });

    const candidates = await synthesize(bundle, makeContext());
    assert.equal(candidates.length, 2, "one human note plus one coalesced tool-error landmine");
    assert.equal(candidates[0]?.candidateNodeType, "spec", "the human ruling stages first");
    assert.equal(candidates[1]?.candidateNodeType, "landmine");
  });

  it("caps the number of human-ruling candidates per run", async () => {
    const rulings = [
      HUMAN_RULING,
      "We should never show raw scope globs in the primary navigation spine.",
      "I want the audit trail rendered as a compact list rather than a wide table layout.",
      "Let's keep the empty state quiet instead of showing a promotional illustration block.",
    ];
    const bundle = makeBundle({
      trajectories: [
        makeTrajectory({
          sessionId: "session-human-0003",
          humanTurns: rulings.map((text, index) => ({
            seq: index + 1,
            timestampIso: at(index),
            text,
          })),
        }),
      ],
    });

    const candidates = await synthesize(bundle, makeContext());
    assert.equal(candidates.length, 3, "human-ruling candidates are capped at three per run");
  });

  it("respects the proposal band cap", async () => {
    const bundle = makeBundle({
      trajectories: [
        makeTrajectory({
          sessionId: "session-human-0004",
          humanTurns: [{ seq: 4, timestampIso: at(2), text: HUMAN_RULING }],
        }),
      ],
    });
    assert.deepEqual(await synthesize(bundle, makeContext({ maxProposals: 0 })), []);
  });
});

describe("context-miss coverage notes", () => {
  it("drafts one exploratory spec for a path scope with repeated misses", async () => {
    const bundle = makeBundle();
    const context = makeContext({
      unresolvedContextMisses: [
        makeContextMiss({
          missId: "miss-path-1",
          requestedScopes: ["path:packages/cli/**"],
          workRef: "WOS-45",
          queryText: "Where does the CLI parse the workspace manifest?",
        }),
        makeContextMiss({
          missId: "miss-path-2",
          requestedScopes: ["path:packages/cli/**"],
          workRef: "WOS-45",
          queryText: "Which module owns CLI flag normalization?",
        }),
      ],
    });

    const candidates = await synthesize(bundle, context);

    assert.equal(candidates.length, 1);
    const [candidate] = candidates;
    assert.equal(candidate?.operation, "create-node");
    assert.equal(candidate?.candidateNodeType, "spec");
    assert.equal(candidate?.candidateEpistemicStatus, "exploratory");
    assert.deepEqual(candidate?.scopes, ["path:packages/cli/**"]);
    assert.match(candidate?.proposedMarkdown ?? "", /Coverage gap/u);
    assert.ok(
      candidate?.provenanceRefs.some(
        (ref: ProvenanceRef) => ref.uri === "linear://WOS-45" && ref.kind === "work-ref",
      ),
    );
    assert.ok(
      candidate?.provenanceRefs.some(
        (ref: ProvenanceRef) => ref.uri === "file://packages/cli" && ref.kind === "file-path",
      ),
      "the covered path is cited as evidence",
    );
    assert.match(candidate?.rationale ?? "", /unresolved `ContextMissRecord`/u);
  });

  it("stays silent below the miss threshold", async () => {
    const context = makeContext({
      unresolvedContextMisses: [
        makeContextMiss({ missId: "miss-single", requestedScopes: ["path:packages/cli/**"] }),
      ],
    });
    assert.equal(MIN_CONTEXT_MISS_CLUSTER_SIZE, 2);
    assert.deepEqual(await synthesize(makeBundle(), context), []);
  });

  it("falls back to miss-id receipts for a domain scope with no work ref", async () => {
    const context = makeContext({
      unresolvedContextMisses: [
        makeContextMiss({
          missId: "miss-domain-1",
          requestedScopes: ["domain:billing"],
          queryText: "How are invoice line items reconciled?",
        }),
        makeContextMiss({
          missId: "miss-domain-2",
          requestedScopes: ["domain:billing"],
          queryText: "Which spec owns proration rules?",
        }),
      ],
    });

    const candidates = await synthesize(makeBundle(), context);
    assert.equal(candidates.length, 1);
    const refs = candidates[0]?.provenanceRefs ?? [];
    assert.ok(
      refs.some(
        (ref: ProvenanceRef) =>
          ref.kind === "escalation-comment" && ref.uri === "context-miss://miss-domain-1",
      ),
      "a domain-only cluster still carries a reproducible receipt",
    );
  });

  it("ignores unparseable scope strings", () => {
    assert.equal(isGovernedScopeSelector("path:packages/core/**"), true);
    assert.equal(isGovernedScopeSelector("domain:context-compiler"), true);
    assert.equal(isGovernedScopeSelector("surface:dsh-web-gui"), true);
    assert.equal(isGovernedScopeSelector("packages/core/**"), false);
    assert.equal(isGovernedScopeSelector(""), false);
  });

  it("only counts misses that share the exact same scope", async () => {
    const context = makeContext({
      unresolvedContextMisses: [
        makeContextMiss({ missId: "m1", requestedScopes: ["path:packages/cli/**"] }),
        makeContextMiss({ missId: "m2", requestedScopes: ["path:packages/core/**"] }),
        makeContextMiss({ missId: "m3", requestedScopes: ["domain:harvester"] }),
      ],
    });
    assert.deepEqual(await synthesize(makeBundle(), context), []);
  });

  it("suppresses a coverage note whose target is already pending in staging", async () => {
    const context = makeContext({
      unresolvedContextMisses: [
        makeContextMiss({ missId: "m1", requestedScopes: ["path:packages/cli/**"] }),
        makeContextMiss({ missId: "m2", requestedScopes: ["path:packages/cli/**"] }),
      ],
    });

    const [first] = await synthesize(makeBundle(), context);
    assert.ok(first !== undefined);
    assert.equal(
      first.targetRelativePath,
      targetPathForNode("spec", first.targetNodeId),
    );

    const pending: StagedProposalRecord = {
      proposalId: "proposal-pending-1",
      fingerprintSha256: "f".repeat(64),
      status: "pending",
      operation: "create-node",
      targetNodeId: first.targetNodeId,
      supersedesNodeId: null,
      candidateNodeType: "spec",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: first.targetRelativePath,
      baseContentSha256: null,
      proposedMarkdown: first.proposedMarkdown,
      structuredPatch: null,
      rationale: first.rationale,
      producerId: "daily-harvester",
      modelTier: "economy",
      confidence: 0.55,
      scopes: first.scopes ?? [],
      provenanceRefs: first.provenanceRefs,
      createdAt: at(10),
      updatedAt: at(10),
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: null,
      appliedCommitSha: null,
    };

    const second = await synthesize(
      makeBundle(),
      makeContext({ ...context, pendingProposals: [pending] }),
    );
    assert.deepEqual(second, [], "an identical pending draft must not be staged twice");
  });

  it("suppresses a coverage note when the canonical node already exists", async () => {
    const context = makeContext({
      unresolvedContextMisses: [
        makeContextMiss({ missId: "m1", requestedScopes: ["path:packages/cli/**"] }),
        makeContextMiss({ missId: "m2", requestedScopes: ["path:packages/cli/**"] }),
      ],
    });
    const [first] = await synthesize(makeBundle(), context);
    assert.ok(first !== undefined);

    const existing: WikiNode = {
      id: first.targetNodeId,
      type: "spec",
      status: "exploratory",
      owners: ["john"],
      scopes: first.scopes ?? [],
      invariants: {},
      links: {},
      title: "Coverage gap",
      body: "Body.\n",
      rawMarkdown: "---\nid: x\n---\n",
      wikilinks: [],
      provenance: {
        workspaceId: WORKSPACE_ID,
        vaultRole: "product-workspace",
        inherited: false,
        sourceRef: "refs/heads/main",
        commitSha: HEAD_SHA,
        blobSha: null,
        contentSha256: "a".repeat(64),
        relativePath: first.targetRelativePath,
      },
    };

    const second = await synthesize(
      makeBundle(),
      makeContext({ ...context, existingNodes: [existing] }),
    );
    assert.deepEqual(second, [], "a ratified coverage note must not be resurrected");
  });
});
