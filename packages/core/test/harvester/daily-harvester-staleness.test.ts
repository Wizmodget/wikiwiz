/**
 * Daily Harvester wiring for stale-base retirement & context-miss coverage notes
 * (`D007`, `WOS-45`).
 *
 * Proves the orchestration guarantees that the unit suites cannot see on their own:
 * 1. `runDailyHarvest` retires stale unreviewed Harvester `patch-node` drafts before synthesis
 *    dedupe and reports their ids on `DailyHarvestReport.retiredStaleProposalIds`.
 * 2. `dryRun` never retires anything.
 * 3. An empty canonical vault disables retirement entirely (a missing node set must never
 *    mass-retire every draft as `stale-base`).
 * 4. Unresolved `telemetry.sqlite` context misses flow into synthesis and stage a coverage note.
 *
 * Everything runs against in-memory SQLite sidecars and stub sources; the suite is offline.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

import type {
  GitCommitHarvestSourceContract,
  GitCommitScanOptions,
  HarvestedGitCommit,
  ProposalSubmission,
  SessionTrajectoryScanOptions,
  SessionTrajectorySourceContract,
  StagedProposalRecord,
  VaultSnapshot,
  WorkspaceManifest,
  WikiNode,
} from "@wikiwiz/core";
import {
  DAILY_HARVESTER_CADENCE,
  createDailyHarvester,
  openStagingStoreInMemory,
  openTelemetryStoreInMemory,
} from "@wikiwiz/core";

const WORKSPACE_ID = "wikiwiz";
const UNTIL_ISO = "2026-12-03T12:00:00.000Z";
const SINCE_ISO = "2026-12-03T11:00:00.000Z";
const BASE_SHA = "a".repeat(64);
const REWRITTEN_SHA = "b".repeat(64);

function makeManifest(): WorkspaceManifest {
  return {
    schemaVersion: "0.1.0",
    workspace: {
      id: WORKSPACE_ID,
      name: "Fixture Workspace",
      role: "product-workspace",
      nodesDir: "wiki",
    },
    storage: {
      canonicalRef: "refs/heads/main",
      derivedIndex: ".wikiwiz/index.sqlite",
      stagingStore: ".wikiwiz/staging.sqlite",
      telemetryStore: ".wikiwiz/telemetry.sqlite",
    },
    ontology: { packs: ["wizos-core-v1"] },
    modelTiers: {
      frontier: { posture: "ambiguity" },
      economy: { posture: "spec-locked execution" },
    },
  };
}

/** A canonical node whose current digest on `main` is `contentSha256`. */
function makeNode(id: string, contentSha256: string): WikiNode {
  return {
    id,
    type: "landmine",
    status: "active-truth",
    owners: ["john"],
    scopes: ["path:packages/core/src/harvester/**"],
    invariants: {},
    links: {},
    title: "Fixture Landmine",
    body: "Fixture body.\n",
    rawMarkdown: `---\nid: ${id}\ntype: landmine\nstatus: active-truth\n---\n\n# Fixture\n`,
    wikilinks: [],
    provenance: {
      workspaceId: WORKSPACE_ID,
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: "1805b32bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      blobSha: null,
      contentSha256,
      relativePath: `wiki/landmines/${id}.md`,
    },
  };
}

function makeVaultSource(nodes: readonly WikiNode[]): {
  readSnapshot(options: { workspaceRoot: string }): VaultSnapshot;
} {
  const snapshot: VaultSnapshot = {
    manifest: makeManifest(),
    workspaceRoot: "/fixture",
    sourceRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodes,
    diagnostics: [],
  };
  return { readSnapshot: () => snapshot };
}

const emptyTrajectorySource: SessionTrajectorySourceContract = {
  async scanTrajectories(options: SessionTrajectoryScanOptions) {
    void options;
    return [];
  },
};

const emptyCommitSource: GitCommitHarvestSourceContract = {
  async scanCommits(options: GitCommitScanOptions) {
    void options;
    return { headCommitSha: null, commits: [] as readonly HarvestedGitCommit[] };
  },
};

/** A `patch-node` draft whose recorded base digest is `BASE_SHA`. */
function patchSubmission(targetNodeId: string): ProposalSubmission {
  return {
    operation: "patch-node",
    targetNodeId,
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "active-truth",
    targetRelativePath: `wiki/landmines/${targetNodeId}.md`,
    baseContentSha256: BASE_SHA,
    proposedMarkdown: `---\nid: ${targetNodeId}\ntype: landmine\nstatus: active-truth\n---\n\n# Fixture: ${targetNodeId}\n`,
    rationale: "Fixture stale patch.",
    producerId: "daily-harvester",
    modelTier: "economy",
    scopes: ["path:packages/core/src/harvester/**"],
    provenanceRefs: [{ uri: "dsh://session/session-fixture-1", kind: "dsh-session" }],
  };
}

async function makeTempWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "wos45-harvest-"));
}

describe("DailyHarvester stale-base retirement", () => {
  it("retires a stale Harvester patch draft and reports its id", async (t) => {
    const workspaceRoot = await makeTempWorkspace();
    t.after(() => fs.rm(workspaceRoot, { recursive: true, force: true }));
    const stagingStore = openStagingStoreInMemory();
    const telemetryStore = openTelemetryStoreInMemory();
    t.after(() => {
      stagingStore.close();
      telemetryStore.close();
    });

    const stale: StagedProposalRecord = stagingStore.submitProposal(patchSubmission("node-stale"));
    const fresh = stagingStore.submitProposal(patchSubmission("node-fresh"));

    const harvester = createDailyHarvester({ now: () => new Date(UNTIL_ISO) });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      sinceIso: SINCE_ISO,
      untilIso: UNTIL_ISO,
      vaultSource: makeVaultSource([
        makeNode("node-stale", REWRITTEN_SHA),
        makeNode("node-fresh", BASE_SHA),
      ]),
      trajectorySource: emptyTrajectorySource,
      commitSource: emptyCommitSource,
      stagingStore,
      telemetryStore,
    });

    assert.deepEqual(report.retiredStaleProposalIds, [stale.proposalId]);
    assert.equal(stagingStore.getProposal(stale.proposalId)?.status, "superseded");
    assert.equal(stagingStore.getProposal(fresh.proposalId)?.status, "pending");
    assert.equal(
      report.run.summaryJson?.["retiredStaleProposals"],
      1,
      "the run receipt records how many drafts were retired",
    );
  });

  it("never retires anything during a dry run", async (t) => {
    const workspaceRoot = await makeTempWorkspace();
    t.after(() => fs.rm(workspaceRoot, { recursive: true, force: true }));
    const stagingStore = openStagingStoreInMemory();
    const telemetryStore = openTelemetryStoreInMemory();
    t.after(() => {
      stagingStore.close();
      telemetryStore.close();
    });

    const stale = stagingStore.submitProposal(patchSubmission("node-stale"));
    const harvester = createDailyHarvester({ now: () => new Date(UNTIL_ISO) });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      sinceIso: SINCE_ISO,
      untilIso: UNTIL_ISO,
      dryRun: true,
      vaultSource: makeVaultSource([makeNode("node-stale", REWRITTEN_SHA)]),
      trajectorySource: emptyTrajectorySource,
      commitSource: emptyCommitSource,
      stagingStore,
      telemetryStore,
    });

    assert.deepEqual(report.retiredStaleProposalIds, []);
    assert.equal(stagingStore.getProposal(stale.proposalId)?.status, "pending");
    assert.deepEqual(telemetryStore.listMetabolismRuns(), []);
  });

  it("does not mass-retire drafts when the canonical vault failed to load", async (t) => {
    const workspaceRoot = await makeTempWorkspace();
    t.after(() => fs.rm(workspaceRoot, { recursive: true, force: true }));
    const stagingStore = openStagingStoreInMemory();
    const telemetryStore = openTelemetryStoreInMemory();
    t.after(() => {
      stagingStore.close();
      telemetryStore.close();
    });

    const draft = stagingStore.submitProposal(patchSubmission("node-stale"));
    const harvester = createDailyHarvester({ now: () => new Date(UNTIL_ISO) });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      sinceIso: SINCE_ISO,
      untilIso: UNTIL_ISO,
      // Deliberately empty node set: every draft would look stale-base without the guard.
      vaultSource: makeVaultSource([]),
      trajectorySource: emptyTrajectorySource,
      commitSource: emptyCommitSource,
      stagingStore,
      telemetryStore,
    });

    assert.deepEqual(report.retiredStaleProposalIds, []);
    assert.equal(stagingStore.getProposal(draft.proposalId)?.status, "pending");
  });
});

describe("DailyHarvester context-miss coverage notes", () => {
  it("stages an exploratory coverage spec from repeated telemetry misses", async (t) => {
    const workspaceRoot = await makeTempWorkspace();
    t.after(() => fs.rm(workspaceRoot, { recursive: true, force: true }));
    const stagingStore = openStagingStoreInMemory();
    const telemetryStore = openTelemetryStoreInMemory();
    t.after(() => {
      stagingStore.close();
      telemetryStore.close();
    });

    for (const queryText of [
      "Where does the CLI parse the workspace manifest?",
      "Which module owns CLI flag normalization?",
    ]) {
      telemetryStore.recordContextMiss({
        workspaceId: WORKSPACE_ID,
        reason: "zero-governing-nodes",
        requestedScopes: ["path:packages/cli/**"],
        queryText,
        workRef: "WOS-45",
      });
    }
    assert.equal(telemetryStore.listUnresolvedContextMisses().length, 2);

    const harvester = createDailyHarvester({ now: () => new Date(UNTIL_ISO) });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      sinceIso: SINCE_ISO,
      untilIso: UNTIL_ISO,
      vaultSource: makeVaultSource([]),
      trajectorySource: emptyTrajectorySource,
      commitSource: emptyCommitSource,
      stagingStore,
      telemetryStore,
    });

    assert.equal(report.stagedProposals.length, 1);
    const [staged] = report.stagedProposals;
    assert.equal(staged?.candidateNodeType, "spec");
    assert.equal(staged?.candidateEpistemicStatus, "exploratory");
    assert.deepEqual(staged?.scopes, ["path:packages/cli/**"]);
    assert.match(staged?.proposedMarkdown ?? "", /Coverage gap/u);
    assert.ok(
      staged?.provenanceRefs.some(
        (ref) => ref.uri === "linear://WOS-45" && ref.kind === "work-ref",
      ),
    );

    const persisted = stagingStore.listProposals({ status: "pending" });
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0]?.proposalId, staged?.proposalId);
  });

  it("stage nothing when only a single miss is recorded", async (t) => {
    const workspaceRoot = await makeTempWorkspace();
    t.after(() => fs.rm(workspaceRoot, { recursive: true, force: true }));
    const stagingStore = openStagingStoreInMemory();
    const telemetryStore = openTelemetryStoreInMemory();
    t.after(() => {
      stagingStore.close();
      telemetryStore.close();
    });

    telemetryStore.recordContextMiss({
      workspaceId: WORKSPACE_ID,
      reason: "zero-governing-nodes",
      requestedScopes: ["path:packages/cli/**"],
      queryText: "Only one miss so far.",
    });

    const harvester = createDailyHarvester({ now: () => new Date(UNTIL_ISO) });
    const report = await harvester.runDailyHarvest({
      workspaceRoot,
      sinceIso: SINCE_ISO,
      untilIso: UNTIL_ISO,
      vaultSource: makeVaultSource([]),
      trajectorySource: emptyTrajectorySource,
      commitSource: emptyCommitSource,
      stagingStore,
      telemetryStore,
    });

    assert.deepEqual(report.stagedProposals, []);
    assert.deepEqual(stagingStore.listProposals(), []);
    assert.equal(
      telemetryStore.getMetabolismWatermark(WORKSPACE_ID, DAILY_HARVESTER_CADENCE)?.lastWindowUntil,
      UNTIL_ISO,
    );
  });
});
