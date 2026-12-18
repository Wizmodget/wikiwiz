/**
 * Sprint 6 governed `Home` Host tests (`WOS-58`, `test/host/sprint6-home.test.ts`).
 *
 * Offline coverage for the two locked `WOS-57` surfaces implemented here:
 * 1. `home.bootstrap` — `ctx.llm` synthesis through `buildHomeBootstrapPrompt` /
 *    `parseHomeBootstrapLlmOutput`, the deterministic offline 4-section fallback, the rejected-output
 *    fallback, empty-vault starter drafts, and the `/api/wikiwiz/rpc` dispatch envelope.
 * 2. Two-Horizon Harvester `wiki/home.md` story-drift proposals — one coalesced `patch-node`
 *    proposal per run with `baseContentSha256` CAS, pending-card coalescing, dry-run previews, and
 *    hard rejection of sprint/ticket leakage (`D009`).
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import type {
  CompletedWorkReceipt,
  DailyHarvestReport,
  DailyHarvesterContract,
  HarvesterInputBundle,
  HarvesterSynthesisContext,
  HarvesterSynthesizerContract,
  HarvestedGitCommit,
  MetabolismRunRecord,
  ProposalSubmission,
  WikiNode,
} from "@wikiwiz/core";
import type {
  DshConnectionPeer,
  DshHostLlmService,
  DshLlmFinishReason,
  DshLlmGenerateOptions,
  DshLlmStreamChunk,
} from "../../src/contracts/dsh-sdk.js";
import type {
  HomeBootstrapResult,
  MetabolismRunNowResult,
  ProposalsListResult,
} from "../../src/contracts/rpc.js";
import { createWikiWizRpcFetchHandler } from "../../src/host/rpc.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import {
  HOME_BOOTSTRAP_LLM_REJECTED_REASON,
  HOME_BOOTSTRAP_OFFLINE_REASON,
} from "@wikiwiz/runtime/service/home.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { CreateVaultFixtureOptions, FixtureNode, VaultFixture } from "./helpers/vault-fixture.js";

const OWNER_PEER: DshConnectionPeer = { principal: { kind: "owner" } };

const FIXTURE_HOME_BODY = [
  "# Home",
  "",
  "Fixture project that keeps truthful knowledge in Git Markdown.",
  "",
  "## History",
  "",
  "Started with one ratified storage decision.",
  "",
  "## Principles and values",
  "",
  "Write plainly and keep ratified truth separate from drafts.",
  "",
  "## Current state",
  "",
  "A calm reader and a pull-first agent guardrail are shipped.",
  "",
  "## Future direction",
  "",
  "Explore federated project memory across repositories.",
  "",
].join("\n");

const HOME_FIXTURE_NODES: readonly FixtureNode[] = [
  {
    id: "vision-fixture",
    type: "vision",
    status: "active-truth",
    scopes: ["domain:context-management"],
    body: "Every teammate and agent should work from one verified project story.",
  },
  {
    id: "principle-plain-english",
    type: "principle",
    status: "active-truth",
    scopes: ["domain:context-management"],
    body: "Write canonical documents for a smart Day-1 teammate in plain English.",
  },
  {
    id: "decision-ratified-storage",
    type: "decision",
    status: "ratified-decision",
    scopes: ["path:packages/core/**"],
    body: "Canonical truth lives in typed Markdown on refs/heads/main with disposable SQLite indices.",
  },
  {
    id: "decision-unratified-draft",
    type: "decision",
    status: "active-truth",
    scopes: ["domain:context-management"],
    body: "A draft decision that humans have not ratified yet.",
  },
  {
    id: "spec-shipped-home",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["surface:dsh-web-gui"],
    body: "The reader shows a governed narrative Home story at wiki/home.md.",
  },
  {
    id: "spec-planned-home",
    type: "spec",
    status: "active-truth",
    delivery: "planned",
    scopes: ["surface:dsh-web-gui"],
    body: "A planned specification that has not shipped yet.",
  },
  {
    id: "bet-federated",
    type: "strategic-bet",
    status: "active-truth",
    scopes: ["domain:context-management"],
    body: "Federated vault inheritance will let org truth flow into product workspaces.",
  },
  {
    id: "nongoal-sprint-board",
    type: "non-goal",
    status: "active-truth",
    scopes: ["domain:context-management"],
    body: "WikiWiz will never become a sprint board or ticket tracker.",
  },
  {
    id: "note-scratch",
    type: "note",
    status: "exploratory",
    scopes: ["domain:context-management"],
    body: "An unratified scratch idea that must never feed the canonical Home story.",
  },
  {
    id: "home",
    type: "playbook",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["domain:context-management"],
    title: "Home",
    body: FIXTURE_HOME_BODY,
  },
];

const FORBIDDEN_BOOTSTRAP_SOURCE_IDS = [
  "home",
  "decision-unratified-draft",
  "spec-planned-home",
  "note-scratch",
];

interface MockLlm {
  readonly llm: DshHostLlmService;
  readonly calls: DshLlmGenerateOptions[];
}

/** Deterministic `ctx.llm` double that streams a per-call reply selected by `reply`. */
function makeMockLlm(reply: (options: DshLlmGenerateOptions) => string): MockLlm {
  const calls: DshLlmGenerateOptions[] = [];
  const llm: DshHostLlmService = {
    listProviders: () => [{ id: "mock-provider", name: "Mock Provider" }],
    listModels: async (provider: string) => [{ provider, id: "mock-model", name: "Mock Model" }],
    stream(options: DshLlmGenerateOptions): AsyncIterable<DshLlmStreamChunk> {
      calls.push(options);
      const text = reply(options);
      return (async function* (): AsyncGenerator<DshLlmStreamChunk> {
        const midpoint = Math.ceil(text.length / 2);
        const finish: DshLlmFinishReason = { kind: "stop" };
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: text.slice(0, midpoint) };
        yield { type: "text-delta", index: 0, text: text.slice(midpoint) };
        yield { type: "block-end", index: 0, block: { type: "text", text } };
        yield { type: "finish", reason: finish };
      })();
    },
  };
  return { llm, calls };
}

/** A schema-valid LLM `<home_markdown>` draft for `home.bootstrap`. */
function llmHomeMarkdown(extraParagraph = "Canonical truth stays in typed Git Markdown."): string {
  return [
    "---",
    "id: home",
    "type: playbook",
    "status: active-truth",
    "delivery: shipped",
    'nav_title: "Home"',
    'topic: "Strategy & mission"',
    "owners: [john]",
    "scopes:",
    "  - domain:context-management",
    "---",
    "",
    "# Home",
    "",
    "Fixture project keeps one verified story for people and agents (`[[vision-fixture]]`).",
    "",
    "## History",
    "",
    `Ratified the foundational storage decision (\`[[decision-ratified-storage]]\`). ${extraParagraph}`,
    "",
    "## Principles and values",
    "",
    "Write plainly for a Day-1 teammate (`[[principle-plain-english]]`).",
    "",
    "## Current state",
    "",
    "The reader ships a governed Home story (`[[spec-shipped-home]]`).",
    "",
    "## Future direction",
    "",
    "Federated project memory is a long-horizon bet (`[[bet-federated]]`).",
    "",
  ].join("\n");
}

function wrapHomeMarkdown(markdown: string): string {
  return `<home_markdown>\n${markdown}\n</home_markdown>`;
}

function wrapHomeStoryUpdate(update: {
  readonly shouldUpdate: boolean;
  readonly rationale?: string;
  readonly proposedMarkdown?: string;
}): string {
  return `<home_story_update>${JSON.stringify(update)}</home_story_update>`;
}

function makeHandle(options: CreateVaultFixtureOptions & { llm?: DshHostLlmService }) {
  const fixture = createVaultFixture(options);
  const handle = createWikiWizHostService({
    defaultWorkspacePath: fixture.root,
    ...(options.llm !== undefined ? { llm: options.llm } : {}),
  });
  return {
    fixture,
    handle,
    cleanup(): void {
      try {
        handle.close();
      } finally {
        fixture.cleanup();
      }
    },
  };
}

/** Concatenates every text block in one recorded `ctx.llm` request. */
function callUserText(call: DshLlmGenerateOptions): string {
  const parts: string[] = [];
  for (const message of call.messages) {
    for (const block of message.content) {
      if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      }
    }
  }
  return parts.join("\n");
}

function sha256Of(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function listHomeProposals(
  handle: ReturnType<typeof createWikiWizHostService>,
  fixture: VaultFixture,
): readonly ProposalsListResult["items"][number][] {
  const result = handle.service["proposals.list"](
    { workspacePath: fixture.root, statuses: ["pending"], targetNodeId: "home" },
    {},
  ) as ProposalsListResult;
  return result.items.filter((item) => item.proposal.targetNodeId === "home");
}

/* -------------------------------------------------------------------------------------------- */
/* `home.bootstrap`                                                                              */
/* -------------------------------------------------------------------------------------------- */

describe("`home.bootstrap` Host RPC (`WOS-58`)", () => {
  it("synthesizes a canonical Home draft through ctx.llm and excludes ineligible nodes", async () => {
    const mock = makeMockLlm(() => wrapHomeMarkdown(llmHomeMarkdown()));
    const harness = makeHandle({ llm: mock.llm, nodes: HOME_FIXTURE_NODES });
    try {
      const result = (await harness.handle.service["home.bootstrap"](
        { workspacePath: harness.fixture.root },
        {},
      )) as HomeBootstrapResult;

      assert.equal(result.synthesisMode, "llm");
      assert.equal(result.workspaceId, "wikifixture");
      assert.ok(result.targetNodeId === "home");
      assert.ok(result.targetRelativePath === "wiki/home.md");
      assert.ok(result.wordCount !== undefined && result.wordCount <= 350);
      assert.equal(result.reason, undefined);
      assert.match(result.draftMarkdown, /^---\nid: home\n/u);
      assert.match(result.draftMarkdown, /^type: playbook$/mu);
      assert.match(result.draftMarkdown, /^status: active-truth$/mu);
      assert.match(result.draftMarkdown, /^nav_title: "Home"$/mu);
      for (const heading of ["## History", "## Principles and values", "## Current state", "## Future direction"]) {
        assert.ok(result.draftMarkdown.includes(heading), `missing heading ${heading}`);
      }
      assert.match(result.draftMarkdown, /\(\[\[vision-fixture\]\]\)/u);

      const sourceIds = result.sourceNodeIds ?? [];
      assert.ok(sourceIds.includes("vision-fixture"));
      assert.ok(sourceIds.includes("principle-plain-english"));
      assert.ok(sourceIds.includes("decision-ratified-storage"));
      assert.ok(sourceIds.includes("spec-shipped-home"));
      assert.ok(sourceIds.includes("bet-federated"));
      assert.ok(sourceIds.includes("nongoal-sprint-board"));
      for (const forbidden of FORBIDDEN_BOOTSTRAP_SOURCE_IDS) {
        assert.ok(!sourceIds.includes(forbidden), `unexpected source node ${forbidden}`);
      }
      assert.equal(result.sourceNodeCount, sourceIds.length);

      const homeCall = mock.calls.find((call) => call.purpose === "wikiwiz-home-bootstrap");
      assert.ok(homeCall !== undefined);
      assert.match(homeCall.system ?? "", /WikiWiz Home Story Author/u);
      assert.ok((homeCall.maxTokens ?? 0) > 0);
    } finally {
      harness.cleanup();
    }
  });

  it("falls back to the deterministic 4-section template when the model leaks sprint state", async () => {
    const leaky = llmHomeMarkdown("Shipped WOS-58 and closed 40% of the sprint backlog.");
    const mock = makeMockLlm(() => wrapHomeMarkdown(leaky));
    const harness = makeHandle({ llm: mock.llm, nodes: HOME_FIXTURE_NODES });
    try {
      const result = (await harness.handle.service["home.bootstrap"](
        { workspacePath: harness.fixture.root },
        {},
      )) as HomeBootstrapResult;

      assert.equal(result.synthesisMode, "deterministic-template");
      assert.equal(result.reason, HOME_BOOTSTRAP_LLM_REJECTED_REASON);
      assert.ok(result.wordCount !== undefined && result.wordCount <= 350);
      assert.doesNotMatch(result.draftMarkdown, /WOS-58|\bP-WOS-\d+|linear:\/\//u);
      assert.match(result.draftMarkdown, /## History/u);
      assert.match(result.draftMarkdown, /## Future direction/u);
    } finally {
      harness.cleanup();
    }
  });

  it("returns the deterministic template offline with vault titles and theses", async () => {
    const harness = makeHandle({ nodes: HOME_FIXTURE_NODES });
    try {
      const result = (await harness.handle.service["home.bootstrap"](
        { workspacePath: harness.fixture.root },
        {},
      )) as HomeBootstrapResult;

      assert.equal(result.synthesisMode, "deterministic-template");
      assert.equal(result.reason, HOME_BOOTSTRAP_OFFLINE_REASON);
      assert.ok(result.sourceNodeCount >= 6);
      assert.ok(result.wordCount !== undefined && result.wordCount <= 350);
      for (const heading of ["## History", "## Principles and values", "## Current state", "## Future direction"]) {
        assert.ok(result.draftMarkdown.includes(heading), `missing heading ${heading}`);
      }
      assert.match(result.draftMarkdown, /\[\[vision-fixture\]\]/u);
      assert.match(result.draftMarkdown, /\[\[decision-ratified-storage\]\]/u);
      assert.match(result.draftMarkdown, /\[\[spec-shipped-home\]\]/u);
      assert.match(result.draftMarkdown, /^nav_title: "Home"$/mu);
      assert.doesNotMatch(result.draftMarkdown, /note-scratch|spec-planned-home|decision-unratified/u);
    } finally {
      harness.cleanup();
    }
  });

  it("bootstraps a clean starter draft for an empty vault", async () => {
    const harness = makeHandle({ nodes: [] });
    try {
      const result = (await harness.handle.service["home.bootstrap"](
        { workspacePath: harness.fixture.root, workspaceName: "Brand New Project" },
        {},
      )) as HomeBootstrapResult;

      assert.equal(result.synthesisMode, "deterministic-template");
      assert.equal(result.sourceNodeCount, 0);
      assert.deepEqual(result.sourceNodeIds, []);
      assert.ok(result.wordCount !== undefined && result.wordCount > 0 && result.wordCount <= 350);
      for (const heading of ["## History", "## Principles and values", "## Current state", "## Future direction"]) {
        assert.ok(result.draftMarkdown.includes(heading), `missing heading ${heading}`);
      }
      assert.match(result.draftMarkdown, /Brand New Project/u);
    } finally {
      harness.cleanup();
    }
  });

  it("dispatches through the locked `/api/wikiwiz/rpc` envelope", async () => {
    const mock = makeMockLlm(() => wrapHomeMarkdown(llmHomeMarkdown()));
    const harness = makeHandle({ llm: mock.llm, nodes: HOME_FIXTURE_NODES });
    try {
      const handler = createWikiWizRpcFetchHandler(harness.handle.service);
      const response = await handler(
        new Request("http://127.0.0.1/api/wikiwiz/rpc", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: "home-1",
            method: "home.bootstrap",
            params: { workspacePath: harness.fixture.root },
          }),
        }),
        OWNER_PEER,
      );
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        ok: boolean;
        id: string;
        result: HomeBootstrapResult;
      };
      assert.equal(body.ok, true);
      assert.equal(body.id, "home-1");
      assert.equal(body.result.synthesisMode, "llm");
      assert.match(body.result.draftMarkdown, /## Current state/u);
    } finally {
      harness.cleanup();
    }
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Two-Horizon Harvester `wiki/home.md` story-drift proposals                                    */
/* -------------------------------------------------------------------------------------------- */

function makeRunRecord(bundle: HarvesterInputBundle): MetabolismRunRecord {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    workspaceId: bundle.workspaceId,
    cadence: "daily-harvester",
    modelTier: "economy",
    status: "succeeded",
    windowSince: bundle.windowSince,
    windowUntil: bundle.windowUntil,
    sourceCommitSha: bundle.headCommitSha,
    sessionsScanned: 0,
    commitsScanned: bundle.commits.length,
    receiptsScanned: bundle.completedReceipts.length,
    proposalsSubmitted: 0,
    proposalsCoalesced: 0,
    findingsQuarantined: 0,
    summaryJson: { sessionsScanned: 0, proposalsSubmitted: 0 },
    errorMessage: null,
    startedAt: bundle.windowUntil,
    completedAt: bundle.windowUntil,
  };
}

/** Synthesizer double that returns no baseline proposals (Home story is the only candidate). */
const EMPTY_SYNTHESIZER: HarvesterSynthesizerContract = {
  synthesizerId: "test-empty-synthesizer",
  async synthesizeProposals(): Promise<readonly ProposalSubmission[]> {
    return [];
  },
};

/**
 * Harvester double that faithfully exercises the locked seam: it forwards a crafted input bundle
 * into the injected synthesizer (so the Host can capture the bundle), then returns the report.
 */
function makeHarvesterDouble(
  bundle: HarvesterInputBundle,
  capture: { runs: number; bundles: HarvesterInputBundle[] },
): DailyHarvesterContract {
  return {
    async runDailyHarvest(options): Promise<DailyHarvestReport> {
      capture.runs += 1;
      capture.bundles.push(bundle);
      const context: HarvesterSynthesisContext = {
        existingNodes: [] as readonly WikiNode[],
        pendingProposals: [],
        playbookNode: null,
        maxProposals: 7,
      };
      const candidates =
        options.synthesizer !== undefined
          ? await options.synthesizer.synthesizeProposals(bundle, context)
          : [];
      return {
        run: makeRunRecord(bundle),
        dryRun: options.dryRun ?? false,
        candidateProposals: candidates,
        stagedProposals: [],
        coalescedCount: 0,
        watermark: null,
      };
    },
  };
}

function makeReceipt(overrides: Partial<CompletedWorkReceipt> = {}): CompletedWorkReceipt {
  const iso = "2026-12-04T12:00:00.000Z";
  return {
    workRef: {
      uri: "linear://WOS-901",
      scheme: "linear",
      externalId: "WOS-901",
      entityKind: "issue",
    },
    entityKind: "issue",
    title: "Ship the calm reader and Home story",
    summaryMarkdown: "Implemented the governed Home surface in the reader.",
    closingReceiptMarkdown: "Verified offline: home.bootstrap and Home story proposals stage cleanly.",
    referencedCommitShas: [],
    referencedBranches: [],
    labels: ["economy"],
    modelTier: "economy",
    projectRef: null,
    completedAt: iso,
    updatedAt: iso,
    ...overrides,
  };
}

function makeBundle(
  fixture: VaultFixture,
  receipts: readonly CompletedWorkReceipt[],
  commits: readonly HarvestedGitCommit[] = [],
): HarvesterInputBundle {
  return {
    workspaceId: "wikiwiz-host",
    windowSince: null,
    windowUntil: "2026-12-04T12:00:00.000Z",
    headCommitSha: fixture.commitSha,
    trajectories: [],
    commits,
    completedReceipts: receipts,
    escalationThreads: [],
  };
}

function makeCommit(changedPaths: readonly string[], shortSha = "abc1234"): HarvestedGitCommit {
  return {
    commitSha: `${shortSha}000000000000000000000000000000000000`,
    shortSha,
    subject: "Ship canonical capability",
    body: "",
    authorName: "WikiWiz Fixture",
    committedAtIso: "2026-12-04T11:00:00.000Z",
    changedPaths,
    defensiveComments: [],
    referencedWorkRefs: [],
  };
}

function makeHomeHarness(options: {
  readonly storyReply: (callIndex: number) => string;
  readonly receipts?: readonly CompletedWorkReceipt[];
  readonly commits?: readonly HarvestedGitCommit[];
  readonly nodes?: readonly FixtureNode[];
}) {
  const storyCallIndex = { value: 0 };
  const mock = makeMockLlm((call) => {
    if (call.purpose === "wikiwiz-harvester-home-story-update") {
      const index = storyCallIndex.value;
      storyCallIndex.value += 1;
      return options.storyReply(index);
    }
    return "{}";
  });
  const fixture = createVaultFixture({ nodes: options.nodes ?? HOME_FIXTURE_NODES });
  const capture = { runs: 0, bundles: [] as HarvesterInputBundle[] };
  const bundle = makeBundle(fixture, options.receipts ?? [makeReceipt()], options.commits ?? []);
  const handle = createWikiWizHostService({
    defaultWorkspacePath: fixture.root,
    llm: mock.llm,
    metabolism: {
      dailyHarvester: makeHarvesterDouble(bundle, capture),
      synthesizer: EMPTY_SYNTHESIZER,
    },
  });
  return {
    fixture,
    handle,
    mock,
    capture,
    bundle,
    cleanup(): void {
      try {
        handle.close();
      } finally {
        fixture.cleanup();
      }
    },
  };
}

describe("Harvester `wiki/home.md` story-drift proposals (`WOS-58`)", () => {
  it("stages one coalesced patch-node proposal with baseContentSha256 and the Two-Horizon seam", async () => {
    const harness = makeHomeHarness({
      storyReply: () =>
        wrapHomeStoryUpdate({
          shouldUpdate: true,
          rationale:
            "The calm reader and governed Home story shipped, so Current state now describes settled capability.",
          proposedMarkdown: llmHomeMarkdown("The reader shipped a governed Home story."),
        }),
    });
    try {
      const result = (await harness.handle.service["metabolism.runNow"](
        { workspacePath: harness.fixture.root, dryRun: false, noLinear: true },
        {},
      )) as MetabolismRunNowResult;

      const homeStaged = result.stagedProposals.filter(
        (proposal) => proposal.targetNodeId === "home",
      );
      assert.equal(homeStaged.length, 1);
      const proposal = homeStaged[0]!;
      assert.equal(proposal.operation, "patch-node");
      assert.equal(proposal.targetRelativePath, "wiki/home.md");
      assert.equal(proposal.producerId, "daily-harvester");
      assert.equal(proposal.modelTier, "economy");
      assert.ok(proposal.baseContentSha256 !== null);
      assert.equal(proposal.baseContentSha256, sha256Of(harness.fixture.read("wiki/home.md")));
      assert.doesNotMatch(proposal.proposedMarkdown, /WOS-\d+|P-WOS-\d+|linear:\/\//u);
      for (const heading of ["## History", "## Principles and values", "## Current state", "## Future direction"]) {
        assert.ok(proposal.proposedMarkdown.includes(heading), `missing heading ${heading}`);
      }
      assert.ok(result.run.proposalsSubmitted >= 1);

      const pending = listHomeProposals(harness.handle, harness.fixture);
      assert.equal(pending.length, 1);
      assert.equal(pending[0]!.proposal.proposalId, proposal.proposalId);
      assert.equal(pending[0]!.baseFreshness, "fresh");
      assert.equal(pending[0]!.currentHeadSha256, proposal.baseContentSha256);

      const storyCall = harness.mock.calls.find(
        (call) => call.purpose === "wikiwiz-harvester-home-story-update",
      );
      assert.ok(storyCall !== undefined);
      assert.match(storyCall.system ?? "", /WikiWiz Story Steward/u);
      const storyUser = callUserText(storyCall);
      assert.match(storyUser, /Current wiki\/home\.md/u);
      assert.match(storyUser, /Ship the calm reader and Home story/u);
      assert.doesNotMatch(storyUser, /WOS-901/u);
    } finally {
      harness.cleanup();
    }
  });

  it("keeps at most one pending Home proposal across repeated harvests", async () => {
    const harness = makeHomeHarness({
      storyReply: (index) =>
        wrapHomeStoryUpdate({
          shouldUpdate: true,
          rationale: `Story drift pass ${index + 1}.`,
          proposedMarkdown: llmHomeMarkdown(
            index === 0 ? "First settled capability pass." : "Second settled capability wording.",
          ),
        }),
    });
    try {
      const first = (await harness.handle.service["metabolism.runNow"](
        { workspacePath: harness.fixture.root, noLinear: true },
        {},
      )) as MetabolismRunNowResult;
      assert.equal(
        first.stagedProposals.filter((proposal) => proposal.targetNodeId === "home").length,
        1,
      );

      const second = (await harness.handle.service["metabolism.runNow"](
        { workspacePath: harness.fixture.root, noLinear: true },
        {},
      )) as MetabolismRunNowResult;
      assert.equal(
        second.stagedProposals.filter((proposal) => proposal.targetNodeId === "home").length,
        0,
      );

      const pending = listHomeProposals(harness.handle, harness.fixture);
      assert.equal(pending.length, 1);
      assert.match(pending[0]!.proposal.rationale, /Story drift pass 1/u);
    } finally {
      harness.cleanup();
    }
  });

  it("previews a deterministic-staging candidate on dry runs without writing staging.sqlite", async () => {
    const harness = makeHomeHarness({
      storyReply: () =>
        wrapHomeStoryUpdate({
          shouldUpdate: true,
          rationale: "Previewing the Home story drift for this window.",
          proposedMarkdown: llmHomeMarkdown("Preview pass."),
        }),
    });
    try {
      const preview = (await harness.handle.service["metabolism.runNow"](
        { workspacePath: harness.fixture.root, dryRun: true, noLinear: true },
        {},
      )) as MetabolismRunNowResult;

      assert.equal(preview.dryRun, true);
      assert.equal(preview.stagedProposals.length, 0);
      const candidates = preview.candidateProposals.filter(
        (proposal) => proposal.targetNodeId === "home",
      );
      assert.equal(candidates.length, 1);
      assert.equal(candidates[0]!.operation, "patch-node");
      assert.equal(candidates[0]!.targetRelativePath, "wiki/home.md");
      assert.equal(listHomeProposals(harness.handle, harness.fixture).length, 0);
    } finally {
      harness.cleanup();
    }
  });

  it("rejects model output that leaks sprint backlogs or ticket IDs", async () => {
    const harness = makeHomeHarness({
      storyReply: () =>
        wrapHomeStoryUpdate({
          shouldUpdate: true,
          rationale: "Sprint WOS-58 moved to 80% complete.",
          proposedMarkdown: llmHomeMarkdown("Sprint backlog: WOS-58, WOS-59, WOS-60."),
        }),
    });
    try {
      const result = (await harness.handle.service["metabolism.runNow"](
        { workspacePath: harness.fixture.root, noLinear: true },
        {},
      )) as MetabolismRunNowResult;

      assert.equal(
        result.stagedProposals.filter((proposal) => proposal.targetNodeId === "home").length,
        0,
      );
      assert.equal(
        result.candidateProposals.filter((proposal) => proposal.targetNodeId === "home").length,
        0,
      );
      assert.equal(listHomeProposals(harness.handle, harness.fixture).length, 0);
    } finally {
      harness.cleanup();
    }
  });

  it("does nothing when the harvest window carries no receipts or canonical updates", async () => {
    const harness = makeHomeHarness({
      receipts: [],
      storyReply: () =>
        wrapHomeStoryUpdate({
          shouldUpdate: true,
          rationale: "Should never be reached without drift inputs.",
          proposedMarkdown: llmHomeMarkdown("Never staged."),
        }),
    });
    try {
      const result = (await harness.handle.service["metabolism.runNow"](
        { workspacePath: harness.fixture.root, noLinear: true },
        {},
      )) as MetabolismRunNowResult;

      assert.equal(
        result.candidateProposals.filter((proposal) => proposal.targetNodeId === "home").length,
        0,
      );
      assert.equal(
        harness.mock.calls.filter(
          (call) => call.purpose === "wikiwiz-harvester-home-story-update",
        ).length,
        0,
      );
      assert.equal(listHomeProposals(harness.handle, harness.fixture).length, 0);
    } finally {
      harness.cleanup();
    }
  });

  it("proposes Home story drift from newly shipped canonical nodes without receipts", async () => {
    const harness = makeHomeHarness({
      receipts: [],
      commits: [
        makeCommit(["wiki/spec-shipped-home.md", "wiki/note-scratch.md"]),
      ],
      storyReply: () =>
        wrapHomeStoryUpdate({
          shouldUpdate: true,
          rationale: "A shipped capability now belongs in Current state.",
          proposedMarkdown: llmHomeMarkdown("A newly shipped capability."),
        }),
    });
    try {
      const result = (await harness.handle.service["metabolism.runNow"](
        { workspacePath: harness.fixture.root, noLinear: true },
        {},
      )) as MetabolismRunNowResult;

      const homeStaged = result.stagedProposals.filter(
        (proposal) => proposal.targetNodeId === "home",
      );
      assert.equal(homeStaged.length, 1);
      assert.ok(homeStaged[0]!.baseContentSha256 !== null);

      const storyCall = harness.mock.calls.find(
        (call) => call.purpose === "wikiwiz-harvester-home-story-update",
      );
      assert.ok(storyCall !== undefined);
      const storyUser = callUserText(storyCall);
      assert.match(storyUser, /Canonical node updates/u);
      assert.match(storyUser, /- id: spec-shipped-home/u);
      assert.doesNotMatch(storyUser, /- id: note-scratch/u);
    } finally {
      harness.cleanup();
    }
  });

  it("stays offline when no workspace `wiki/home.md` exists", async () => {
    const nodesWithoutHome = HOME_FIXTURE_NODES.filter((node) => node.id !== "home");
    const harness = makeHomeHarness({
      nodes: nodesWithoutHome,
      storyReply: () =>
        wrapHomeStoryUpdate({
          shouldUpdate: true,
          rationale: "Should not run without a canonical Home node.",
          proposedMarkdown: llmHomeMarkdown("Never staged."),
        }),
    });
    try {
      const result = (await harness.handle.service["metabolism.runNow"](
        { workspacePath: harness.fixture.root, noLinear: true },
        {},
      )) as MetabolismRunNowResult;

      assert.equal(
        result.stagedProposals.filter((proposal) => proposal.targetNodeId === "home").length,
        0,
      );
      assert.equal(
        harness.mock.calls.filter(
          (call) => call.purpose === "wikiwiz-harvester-home-story-update",
        ).length,
        0,
      );
    } finally {
      harness.cleanup();
    }
  });
});
