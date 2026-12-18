/**
 * Deterministic synthesizer tests (`WOS-18`): priority ordering, cross-session coalescing,
 * canonical/pending dedupe, playbook band clamping, and `staging.sqlite` submission validity.
 *
 * All tests are offline: fixtures come from `./test-support.js` and the one staging-store check
 * uses the in-memory SQLite sidecar (no filesystem writes).
 */

import assert from "node:assert/strict";
import test from "node:test";

import type {
  HarvesterInputBundle,
  HarvesterSynthesisContext,
  ProposalSubmission,
  WikiNode,
} from "../contracts/index.js";
import { openStagingStoreInMemory } from "../storage/index.js";
import {
  DeterministicRuleSynthesizer,
  canonicalizeWorkRef,
  classifySignalNodeType,
  createDeterministicRuleSynthesizer,
  deriveScopesFromText,
  excerptOf,
  extractCommitShas,
  extractEscalationBody,
  extractWorkRefs,
  extractWorkspacePaths,
  normalizeSignalKey,
  renderDeliveryShippedMarkdown,
  slugifyNodeId,
  targetPathForNode,
} from "./synthesizer.js";
import {
  TEST_HEAD_SHA,
  TEST_WORKSPACE_ID,
  fixtureIso,
  freshSignal,
  makeCommit,
  makeEscalation,
  makePendingProposal,
  makeReceipt,
  makeTrajectory,
  makeWikiNode,
} from "./test-support.js";

/** Builds a complete `HarvesterInputBundle` for synthesis tests. */
function makeBundle(overrides: Partial<HarvesterInputBundle> = {}): HarvesterInputBundle {
  return {
    workspaceId: TEST_WORKSPACE_ID,
    windowSince: fixtureIso(0),
    windowUntil: fixtureIso(60),
    headCommitSha: TEST_HEAD_SHA,
    trajectories: [],
    commits: [],
    completedReceipts: [],
    escalationThreads: [],
    ...overrides,
  };
}

/** Builds a complete synthesis context for synthesis tests. */
function makeContext(overrides: Partial<HarvesterSynthesisContext> = {}): HarvesterSynthesisContext {
  return {
    existingNodes: [],
    pendingProposals: [],
    playbookNode: null,
    maxProposals: 7,
    ...overrides,
  };
}

/** Runs the deterministic synthesizer with a fresh instance. */
async function synthesize(
  bundle: HarvesterInputBundle,
  context: HarvesterSynthesisContext = makeContext(),
): Promise<readonly ProposalSubmission[]> {
  return new DeterministicRuleSynthesizer().synthesizeProposals(bundle, context);
}

/** Finds a candidate whose target id starts with the given prefix. */
function findByPrefix(
  proposals: readonly ProposalSubmission[],
  prefix: string,
): ProposalSubmission | undefined {
  return proposals.find((proposal) => proposal.targetNodeId.startsWith(prefix));
}

test("escalation thread becomes a validated exploratory landmine card", async () => {
  const escalation = makeEscalation({
    escalationMarkdown:
      "[NEEDS FRONTIER] `zstdDecompressSync` must be called per frame; see `packages/core/src/harvester/zstd-frames.ts`.",
  });
  const proposals = await synthesize(makeBundle({ escalationThreads: [escalation] }));

  assert.equal(proposals.length, 1);
  const [proposal] = proposals;
  assert.ok(proposal !== undefined);
  assert.equal(proposal.operation, "create-node");
  assert.equal(proposal.candidateNodeType, "landmine");
  assert.equal(proposal.candidateEpistemicStatus, "exploratory");
  assert.match(proposal.targetNodeId, /^landmine-/u);
  assert.equal(proposal.targetRelativePath, `wiki/landmines/${proposal.targetNodeId}.md`);
  assert.equal(proposal.producerId, "daily-harvester");
  assert.equal(proposal.modelTier, "economy");
  const kinds = proposal.provenanceRefs.map((ref) => ref.kind);
  assert.ok(kinds.includes("work-ref"), "escalation must cite its tracker work-ref");
  assert.ok(kinds.includes("escalation-comment"), "escalation must cite its comment");
  assert.ok((proposal.scopes ?? []).includes("path:packages/core/**"));
  assert.match(proposal.proposedMarkdown, /^---\nid: landmine-/u);
  assert.match(proposal.proposedMarkdown, /status: exploratory/u);
  assert.match(proposal.proposedMarkdown, /^# Landmine:/mu);
  assert.ok((proposal.confidence ?? 0) > 0.5);

  // The card must be accepted by the real staging validator (no filesystem sidecar writes).
  const store = openStagingStoreInMemory();
  try {
    const staged = store.submitProposal(proposal);
    assert.equal(staged.status, "pending");
    assert.equal(staged.fingerprintSha256.length, 64);
  } finally {
    store.close();
  }
});

test("defensive comment cues map to the right node types", async () => {
  const invariantCommit = makeCommit({
    commitSha: "d".repeat(40),
    defensiveComments: [
      {
        relativePath: "packages/core/src/harvester/zstd-frames.ts",
        lineNumber: 12,
        commentText:
          "// invariant: each appended Zstandard frame is independently checksummed and flushed at turn completion so frame-by-frame scanning never reads across partial trailing writes during session recovery",
        matchedCue: "invariant",
      },
    ],
  });
  const envCommit = makeCommit({
    commitSha: "e".repeat(40),
    defensiveComments: [
      {
        relativePath: "Scripts/verify.sh",
        lineNumber: 4,
        commentText:
          "# caveat: ENOENT from child execution means the bundled toolchain Node binary path was not resolved before invoking workspace verification scripts in isolated headless environments",
        matchedCue: "caveat",
      },
    ],
  });

  const proposals = await synthesize(makeBundle({ commits: [invariantCommit, envCommit] }));
  const spec = findByPrefix(proposals, "spec-");
  const env = findByPrefix(proposals, "env-fact-");
  assert.ok(spec !== undefined, "invariant cue should yield a spec card");
  assert.ok(env !== undefined, "ENOENT cue should yield an env-fact card");
  assert.equal(spec.candidateNodeType, "spec");
  assert.equal(env.candidateNodeType, "env-fact");
  assert.equal(spec.targetRelativePath, `wiki/specs/${spec.targetNodeId}.md`);
  assert.equal(env.targetRelativePath, `wiki/env-facts/${env.targetNodeId}.md`);
  assert.ok(spec.provenanceRefs.some((ref) => ref.kind === "git-commit"));
  assert.ok(spec.provenanceRefs.some((ref) => ref.kind === "file-path"));
});

test("only genuine [NEEDS FRONTIER] bodies become trajectory cards", async () => {
  const genuine =
    '"[NEEDS FRONTIER] `node:zlib` `zstdDecompressSync` stops after frame 0 on concatenated logs (`1` row instead of `480`). Need a multi-frame scanner."';
  const noiseMention =
    "sqlite`** — `[NEEDS FRONTIER]` escalation correlations, and Inbox review meta-learning receipts.";
  const markerOnly = "[NEEDS FRONTIER] see AGENTS.md";
  const bundle = makeBundle({
    trajectories: [
      makeTrajectory({ sessionId: "session-real", escalationExcerpts: [genuine, noiseMention, markerOnly] }),
    ],
  });
  const proposals = await synthesize(bundle);
  assert.equal(proposals.length, 1);
  const [proposal] = proposals;
  assert.ok(proposal !== undefined);
  assert.match(proposal.proposedMarkdown, /zstdDecompressSync/u);
  assert.doesNotMatch(proposal.proposedMarkdown, /escalation correlations/u);
  assert.deepEqual(proposal.provenanceRefs.map((ref) => ref.uri), ["dsh://session/session-real"]);

  assert.equal(extractEscalationBody(genuine)?.startsWith("`node:zlib`"), true);
  assert.equal(extractEscalationBody(noiseMention), null);
  assert.equal(extractEscalationBody(markerOnly), null);
});

test("the same tool failure across two sessions coalesces into one landmine", async () => {
  const sharedError =
    "bash: Error: zstdDecompressSync stopped after frame 0 (only the session header decoded)";
  const bundle = makeBundle({
    trajectories: [
      makeTrajectory({ sessionId: "session-a", toolErrorExcerpts: [sharedError] }),
      makeTrajectory({ sessionId: "session-b", toolErrorExcerpts: [sharedError] }),
    ],
  });
  const proposals = await synthesize(bundle);
  assert.equal(proposals.length, 1);
  const [proposal] = proposals;
  assert.ok(proposal !== undefined);
  const sessionRefs = proposal.provenanceRefs.filter((ref) => ref.kind === "dsh-session");
  assert.deepEqual(
    sessionRefs.map((ref) => ref.uri),
    ["dsh://session/session-a", "dsh://session/session-b"],
  );
  assert.equal(proposal.confidence, 0.65);
});

test("an isolated single-session tool failure is dropped as ephemeral", async () => {
  const proposals = await synthesize(
    makeBundle({
      trajectories: [
        makeTrajectory({
          toolErrorExcerpts: ["bash: permission denied while chmod +x ./Scripts/verify.sh"],
        }),
      ],
    }),
  );
  assert.deepEqual(proposals, []);
});

test("identical defensive comments from parallel commits coalesce into one card", async () => {
  const commentText =
    "// workaround: pin child process stdio descriptors to pipe instead of inherit so expected git rev-parse failures never leak raw stderr onto JSON command output";
  const comment = {
    relativePath: "packages/core/src/harvester/git-commit-source.ts",
    lineNumber: 1,
    commentText,
    matchedCue: "workaround",
  };
  const proposals = await synthesize(
    makeBundle({
      commits: [
        makeCommit({ commitSha: "a".repeat(40), defensiveComments: [comment] }),
        makeCommit({ commitSha: "b".repeat(40), defensiveComments: [{ ...comment, lineNumber: 40 }] }),
      ],
    }),
  );
  assert.equal(proposals.length, 1);
  const [proposal] = proposals;
  assert.ok(proposal !== undefined);
  const gitRefs = proposal.provenanceRefs.filter((ref) => ref.kind === "git-commit");
  assert.deepEqual(
    gitRefs.map((ref) => ref.uri).sort(),
    [`git://commit/${"a".repeat(40)}`, `git://commit/${"b".repeat(40)}`],
  );
});

test("completed receipts patch stale spec delivery state and skip shipped nodes", async () => {
  const staleSpec = makeWikiNode({
    id: "spec-metabolism",
    type: "spec",
    status: "active-truth",
    title: "Metabolism Spec",
    delivery: "planned",
    links: { "tracked-by": ["linear://WOS-12"] },
    rawMarkdown: [
      "---",
      "id: spec-metabolism",
      "type: spec",
      "status: active-truth",
      "delivery: planned",
      "owners: [john]",
      "---",
      "",
      "# Metabolism Spec",
      "",
    ].join("\n"),
    provenance: {
      workspaceId: TEST_WORKSPACE_ID,
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
      contentSha256: "b".repeat(64),
      relativePath: "wiki/specs/spec-metabolism.md",
    },
  });
  const shippedSpec = makeWikiNode({
    id: "spec-already-shipped",
    type: "spec",
    status: "active-truth",
    title: "Already Shipped Spec",
    delivery: "shipped",
    links: { "tracked-by": ["linear://WOS-12"] },
  });
  const receipt = makeReceipt({ workRef: { uri: "linear://WOS-12", scheme: "linear", externalId: "WOS-12" } });

  const proposals = await synthesize(
    makeBundle({ completedReceipts: [receipt] }),
    makeContext({ existingNodes: [staleSpec, shippedSpec] }),
  );
  assert.equal(proposals.length, 1);
  const [proposal] = proposals;
  assert.ok(proposal !== undefined);
  assert.equal(proposal.operation, "patch-node");
  assert.equal(proposal.targetNodeId, "spec-metabolism");
  assert.equal(proposal.targetRelativePath, "wiki/specs/spec-metabolism.md");
  assert.equal(proposal.baseContentSha256, "b".repeat(64));
  assert.equal(proposal.candidateEpistemicStatus, "active-truth");
  assert.match(proposal.proposedMarkdown, /^delivery: shipped$/mu);
  assert.doesNotMatch(proposal.proposedMarkdown, /^delivery: planned$/mu);
  assert.ok(proposal.provenanceRefs.some((ref) => ref.kind === "wiki-node"));
  assert.ok(proposal.provenanceRefs.some((ref) => ref.kind === "work-ref"));
});

test("candidates colliding with existing nodes or pending proposals are dropped", async () => {
  const escalation = makeEscalation();
  const context = makeContext();
  const first = await synthesize(makeBundle({ escalationThreads: [escalation] }), context);
  assert.equal(first.length, 1);
  const target = first[0];
  assert.ok(target !== undefined);

  const collidingNode: WikiNode = makeWikiNode({
    id: target.targetNodeId,
    title: "Unrelated title",
    provenance: {
      workspaceId: TEST_WORKSPACE_ID,
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
      contentSha256: "c".repeat(64),
      relativePath: target.targetRelativePath,
    },
  });
  const withExisting = await synthesize(
    makeBundle({ escalationThreads: [escalation] }),
    makeContext({ existingNodes: [collidingNode] }),
  );
  assert.deepEqual(withExisting, [], "a duplicate of canonical truth must not be re-staged");

  const pending = makePendingProposal({
    targetNodeId: target.targetNodeId,
    targetRelativePath: target.targetRelativePath,
    proposedMarkdown: target.proposedMarkdown,
  });
  const withPending = await synthesize(
    makeBundle({ escalationThreads: [escalation] }),
    makeContext({ pendingProposals: [pending] }),
  );
  assert.deepEqual(withPending, [], "pending proposals must coalesce instead of re-staging");
});

test("output is capped at maxProposals in playbook priority order", async () => {
  const bundle = makeBundle({
    escalationThreads: [
      makeEscalation({
        workRef: { uri: "linear://WOS-17", scheme: "linear", externalId: "WOS-17" },
        escalationMarkdown: "[NEEDS FRONTIER] first escalation about child git stdio pinning",
      }),
    ],
    trajectories: [
      makeTrajectory({ sessionId: "session-x", toolErrorExcerpts: ["recurring ENOENT toolchain failure"] }),
      makeTrajectory({ sessionId: "session-y", toolErrorExcerpts: ["recurring ENOENT toolchain failure"] }),
    ],
    commits: [
      makeCommit({
        defensiveComments: [
          {
            relativePath: "packages/core/src/harvester/zstd-frames.ts",
            lineNumber: 3,
            commentText:
              "// landmine: frame zero is the only frame decoded by a single-shot zstdDecompressSync call on concatenated session logs so every later turn event gets silently dropped",
            matchedCue: "landmine",
          },
        ],
      }),
    ],
  });
  const proposals = await synthesize(bundle, makeContext({ maxProposals: 2 }));
  assert.equal(proposals.length, 2);
  assert.match(proposals[0]?.targetNodeId ?? "", /^landmine-/u);
});

test("the playbook node's tuned band invariant clamps the cap", async () => {
  const playbookNode = makeWikiNode({
    id: "playbook-session-and-receipt-harvesting",
    type: "playbook",
    title: "Harvesting Playbook",
    invariants: { daily_proposal_band_max: 4 },
  });
  const escalations = [1, 2, 3, 4, 5, 6].map((index) =>
    makeEscalation({
      commentId: `comment-${String(index)}`,
      workRef: {
        uri: `linear://WOS-${String(20 + index)}`,
        scheme: "linear",
        externalId: `WOS-${String(20 + index)}`,
      },
      escalationMarkdown: `[NEEDS FRONTIER] distinct escalation number ${String(index)} about scope ${String(index)}`,
    }),
  );
  const proposals = await synthesize(
    makeBundle({ escalationThreads: escalations }),
    makeContext({ playbookNode, maxProposals: 7 }),
  );
  assert.ok(proposals.length <= 4);
  assert.equal(proposals.length, 4);
});

test("synthesis is deterministic and every card carries provenance", async () => {
  const bundle = makeBundle({
    escalationThreads: [makeEscalation()],
    trajectories: [
      makeTrajectory({ sessionId: "s1", toolErrorExcerpts: ["repeated zstd frame error"] }),
      makeTrajectory({ sessionId: "s2", toolErrorExcerpts: ["repeated zstd frame error"] }),
    ],
    commits: [
      makeCommit({
        defensiveComments: [
          {
            relativePath: "packages/core/src/harvester/git-commit-source.ts",
            lineNumber: 1,
            commentText:
              "// do not invoke execFileSync without pinned stdio pipes because failed git probe subprocesses otherwise echo raw diagnostics directly onto parent process stderr",
            matchedCue: "do not",
          },
        ],
      }),
    ],
  });
  const first = await synthesize(bundle);
  const second = await synthesize(bundle);
  assert.deepEqual(first, second);
  assert.ok(first.length >= 2);
  for (const proposal of first) {
    assert.ok(proposal.provenanceRefs.length > 0, `${proposal.targetNodeId} lacks provenance`);
  }
  const directoryByType: Readonly<Record<string, string>> = {
    landmine: "wiki/landmines",
    "env-fact": "wiki/env-facts",
    "killed-approach": "wiki/killed-approaches",
    spec: "wiki/specs",
  };
  for (const proposal of first) {
    assert.equal(
      proposal.targetRelativePath,
      `${directoryByType[proposal.candidateNodeType] ?? "wiki/notes"}/${proposal.targetNodeId}.md`,
    );
  }
  const ids = new Set(first.map((proposal) => proposal.targetNodeId));
  assert.equal(ids.size, first.length, "target node ids must be unique");
});

test("maxProposals 0 disables synthesis and an aborted signal rejects", async () => {
  const bundle = makeBundle({ escalationThreads: [makeEscalation()] });
  assert.deepEqual(await synthesize(bundle, makeContext({ maxProposals: 0 })), []);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => synthesize(bundle, makeContext({ signal: controller.signal })),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
});

test("text helpers extract canonical work-refs, paths, cues, and slots", () => {
  assert.equal(canonicalizeWorkRef("WOS-18"), "linear://WOS-18");
  assert.equal(canonicalizeWorkRef("linear://P-WOS-17#frag"), "linear://P-WOS-17");
  assert.deepEqual(extractWorkRefs("See WOS-18 and linear://P-WOS-17."), [
    "linear://P-WOS-17",
    "linear://WOS-18",
  ]);
  assert.deepEqual(extractWorkspacePaths("edited packages/core/src/harvester/zstd-frames.ts"), [
    "packages/core/src/harvester/zstd-frames.ts",
  ]);
  assert.equal(classifySignalNodeType("this approach was a dead end"), "killed-approach");
  assert.equal(classifySignalNodeType("HTTP 404 not found from the toolchain"), "env-fact");
  assert.equal(classifySignalNodeType("events were silently dropped"), "landmine");
  assert.deepEqual(extractCommitShas("landed in 1805b32 and deadbeef"), ["1805b32", "deadbeef"]);
  assert.equal(slugifyNodeId("  Hello, World!  "), "hello-world");
  assert.equal(excerptOf("a\n b\t c"), "a b c");
  assert.equal(normalizeSignalKey("A-b  c!"), "a b c");
  assert.equal(targetPathForNode("landmine", "landmine-x"), "wiki/landmines/landmine-x.md");
  assert.ok(deriveScopesFromText("touch packages/core/src/x.ts").includes("path:packages/core/**"));
  assert.deepEqual(deriveScopesFromText("no paths at all"), ["domain:automation-metabolism"]);
  assert.equal(createDeterministicRuleSynthesizer().synthesizerId, "deterministic-rules-v1");
  assert.equal(freshSignal().aborted, false);
});

test("renderDeliveryShippedMarkdown inserts delivery when missing", () => {
  const node = makeWikiNode({
    id: "spec-no-delivery",
    type: "spec",
    rawMarkdown: ["---", "id: spec-no-delivery", "type: spec", "status: active-truth", "---", "", "# Spec", ""].join("\n"),
  });
  const patched = renderDeliveryShippedMarkdown(node);
  assert.match(patched, /^status: active-truth\ndelivery: shipped$/mu);
  assert.throws(
    () => renderDeliveryShippedMarkdown(makeWikiNode({ rawMarkdown: "no frontmatter" })),
    /no frontmatter fence/u,
  );
});
