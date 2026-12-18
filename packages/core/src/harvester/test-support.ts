/**
 * Shared deterministic fixtures for the `harvester` test suites (`WOS-18`).
 *
 * Every fixture is a complete, valid lockdown contract object so tests exercise the real
 * `HarvesterInputBundle` shapes instead of bespoke partial literals. The builders never touch
 * the filesystem, network, or clock, keeping the whole harvester suite offline and reproducible.
 */

import type {
  CompletedWorkReceipt,
  DshSessionTrajectorySummary,
  EscalationThreadReceipt,
  HarvestedGitCommit,
  ProvenanceRef,
  ScopeSelector,
  StagedProposalRecord,
  WikiNode,
} from "../contracts/index.js";

export const TEST_WORKSPACE_ID = "wizos-core-v1";
export const TEST_WORKSPACE_ROOT = "/tmp/wikiwiz-harvester-fixture";
export const TEST_CANONICAL_REF = "refs/heads/main";
export const TEST_HEAD_SHA = "1805b32aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/** Builds an ISO-8601 UTC timestamp for minute offsets from the fixture epoch. */
export function fixtureIso(minutesFromEpoch: number, baseIso = "2026-11-27T00:00:00.000Z"): string {
  return new Date(Date.parse(baseIso) + minutesFromEpoch * 60_000).toISOString();
}

/** A complete `WikiNode` with overridable fields. */
export function makeWikiNode(overrides: Partial<WikiNode> = {}): WikiNode {
  const id = overrides.id ?? "landmine-fixture-node";
  return {
    id,
    type: "landmine",
    status: "active-truth",
    owners: ["fixture-owner"],
    scopes: ["path:packages/core/src/harvester/**"],
    invariants: {},
    links: {},
    title: overrides.title ?? "Fixture Landmine",
    body: "Fixture body.\n",
    rawMarkdown: overrides.rawMarkdown ?? `---\nid: ${id}\ntype: landmine\nstatus: active-truth\n---\n\n# Fixture\n`,
    wikilinks: [],
    provenance: {
      workspaceId: TEST_WORKSPACE_ID,
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: TEST_CANONICAL_REF,
      commitSha: "1805b32bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      blobSha: null,
      contentSha256: "a".repeat(64),
      relativePath: `wiki/landmines/${id}.md`,
      ...overrides.provenance,
    },
    ...overrides,
  };
}

/** A complete `DshSessionTrajectorySummary` with overridable fields. */
export function makeTrajectory(
  overrides: Partial<DshSessionTrajectorySummary> = {},
): DshSessionTrajectorySummary {
  const sessionId = overrides.sessionId ?? "session-fixture-0001";
  return {
    sessionId,
    cwd: TEST_WORKSPACE_ROOT,
    origin: "user",
    parentSessionId: null,
    title: "Fixture session",
    providerId: "deepseek-official",
    modelId: "deepseek-flash",
    createdAtIso: fixtureIso(0),
    lastEventAtIso: fixtureIso(30),
    mtimeMs: Date.parse(fixtureIso(30)),
    frameCount: 4,
    eventCount: 42,
    completedTurnCount: 1,
    interruptedTurnCount: 0,
    toolErrorExcerpts: [],
    escalationExcerpts: [],
    referencedPaths: [],
    referencedWorkRefs: [],
    ...overrides,
  };
}

/** A complete `HarvestedGitCommit` with overridable fields. */
export function makeCommit(overrides: Partial<HarvestedGitCommit> = {}): HarvestedGitCommit {
  const commitSha = overrides.commitSha ?? "c".repeat(40);
  return {
    commitSha,
    shortSha: commitSha.slice(0, 7),
    subject: "Fixture commit",
    body: "",
    authorName: "Fixture Author",
    committedAtIso: fixtureIso(10),
    changedPaths: ["packages/core/src/harvester/daily-harvester.ts"],
    defensiveComments: [],
    referencedWorkRefs: [],
    ...overrides,
  };
}

/** A `CompletedWorkReceipt` for a `Done` issue. */
export function makeReceipt(overrides: Partial<CompletedWorkReceipt> = {}): CompletedWorkReceipt {
  const externalId = overrides.workRef?.externalId ?? "WOS-18";
  return {
    workRef: {
      uri: `linear://${externalId}`,
      scheme: "linear",
      externalId,
      entityKind: "issue",
      teamKey: "WOS",
      number: 18,
      ...overrides.workRef,
    },
    entityKind: "issue",
    title: "Fixture completed work",
    summaryMarkdown: "Fixture summary.",
    closingReceiptMarkdown: null,
    referencedCommitShas: [],
    referencedBranches: [],
    labels: ["tier:economy"],
    modelTier: "economy",
    projectRef: null,
    completedAt: fixtureIso(20),
    updatedAt: fixtureIso(20),
    ...overrides,
  };
}

/** An `EscalationThreadReceipt` carrying a `[NEEDS FRONTIER]` circuit-breaker comment. */
export function makeEscalation(
  overrides: Partial<EscalationThreadReceipt> = {},
): EscalationThreadReceipt {
  const externalId = overrides.workRef?.externalId ?? "WOS-17";
  return {
    workRef: {
      uri: `linear://${externalId}`,
      scheme: "linear",
      externalId,
      entityKind: "issue",
      teamKey: "WOS",
      number: 17,
      ...overrides.workRef,
    },
    issueTitle: "Fixture escalated issue",
    commentId: "comment-fixture-1",
    author: "fixture-agent",
    escalationMarkdown:
      "[NEEDS FRONTIER] `execFileSync` inherits parent stderr; pin `stdio` for every child git call.",
    createdAt: fixtureIso(15),
    updatedAt: fixtureIso(15),
    resolved: false,
    url: `https://linear.app/fixture/issue/${externalId}#comment-fixture-1`,
    ...overrides,
  };
}

/** A provenance ref that the staging store accepts. */
export function makeProvenanceRef(
  uri: string,
  kind: ProvenanceRef["kind"] = "work-ref",
): ProvenanceRef {
  return { uri, kind };
}

/** A pending `StagedProposalRecord` keyed to a candidate identity. */
export function makePendingProposal(
  overrides: Partial<StagedProposalRecord> = {},
): StagedProposalRecord {
  const targetNodeId = overrides.targetNodeId ?? "landmine-fixture-node";
  return {
    proposalId: overrides.proposalId ?? "proposal-fixture-1",
    fingerprintSha256: overrides.fingerprintSha256 ?? "f".repeat(64),
    status: "pending",
    operation: "create-node",
    targetNodeId,
    supersedesNodeId: null,
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "exploratory",
    targetRelativePath: `wiki/landmines/${targetNodeId}.md`,
    baseContentSha256: null,
    proposedMarkdown: "---\nid: landmine-fixture-node\n---\n",
    structuredPatch: null,
    rationale: "Fixture pending proposal.",
    producerId: "daily-harvester",
    modelTier: "economy",
    confidence: 0.5,
    scopes: ["path:packages/core/src/harvester/**"] as readonly ScopeSelector[],
    provenanceRefs: [{ uri: "linear://WOS-18", kind: "work-ref" }],
    createdAt: fixtureIso(5),
    updatedAt: fixtureIso(5),
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null,
    appliedCommitSha: null,
    ...overrides,
  };
}

/** A fresh never-aborted `AbortSignal`. */
export function freshSignal(): AbortSignal {
  return new AbortController().signal;
}
