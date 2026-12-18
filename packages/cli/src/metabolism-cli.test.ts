/**
 * Integration tests for `wikiwiz harvest` / `wikiwiz garden` (`WOS-20`, Cut 3 metabolism
 * wiring).
 *
 * Like `cli.test.ts`, every assertion drives the BUILT executable
 * (`node packages/cli/dist/index.js ...`) against throwaway offline Git repositories, so the
 * tested surface is exactly what `Scripts/verify.sh` and scheduled DSH sessions invoke. The
 * end-to-end loop test additionally uses the real `.wikiwiz/` SQLite stores and the same
 * Ratification Inbox write path as the Host RPC (`packages/dsh-plugin/src/host/service/
 * proposals.ts`): `stagingStore.reviewProposal(...)` followed by
 * `telemetryStore.recordProposalReviewEvent(...)`.
 *
 * Covered contract (`WOS-20` acceptance criteria):
 * - `--help` exits 0 per command; invalid flags/values (including malformed `--since`/`--until`
 *   and non-integer `--max-proposals`) exit 2; runtime failures exit 1.
 * - `--json` prints exactly one `DailyHarvestReport` / `WeeklyGardenReport` document; the human
 *   summary begins with `wikiwiz harvest:` / `wikiwiz garden:`.
 * - `--no-linear` runs fully offline (`executionAdapter: null`); Linear enabled without
 *   credentials degrades loudly instead of pretending receipts were scanned.
 * - `--dry-run` computes the full report but stages nothing and advances no watermark.
 * - harvest -> staging.sqlite -> Inbox review -> proposal_review_events -> garden meta-learning
 *   produces a `patch-node` Context Diff against the harvesting playbook (`D003`).
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { openStagingStore, openTelemetryStore } from "@wikiwiz/core";
import type {
  DailyHarvestReport,
  ProposalReviewDecision,
  StagedProposalRecord,
  StagingStore,
  TelemetryStore,
  WeeklyGardenReport,
} from "@wikiwiz/core";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

/** Canonical tuning target the gardener patches (`HARVESTER_PLAYBOOK_NODE_ID`). */
const PLAYBOOK_NODE_ID = "playbook-session-and-receipt-harvesting";

/** Reviewer identity used for every simulated Ratification Inbox decision. */
const REVIEWER = "john";

/** Two distinct reviewer rejection notes so the meta-learning report extracts two themes. */
const GENERIC_REJECTION_REASON =
  "Too generic; quote the exact failure mode and governed path.";
const MISSING_PROBE_REJECTION_REASON =
  "Missing the concrete probe command that proves the trap.";

interface CliRunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface CliRunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

function runCli(args: readonly string[], options: CliRunOptions = {}): CliRunResult {
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: options.cwd ?? process.cwd(),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1", ...options.env },
  });
  assert.equal(result.error, undefined, `failed to spawn CLI: ${String(result.error)}`);
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function assertStatus(result: CliRunResult, expected: number, context: string): void {
  assert.equal(
    result.status,
    expected,
    `${context}: expected exit ${expected}, got ${result.status}\n` +
      `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
}

function parseJson<T>(result: CliRunResult, context: string): T {
  try {
    return JSON.parse(result.stdout) as T;
  } catch (error) {
    throw new Error(
      `${context}: stdout was not a single JSON document (${String(error)}): ${result.stdout}`,
    );
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Throwaway Git repository helpers                                                              */
/* -------------------------------------------------------------------------------------------- */

function makeTempRoot(t: TestContext, prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function writeRepoFile(dir: string, relativePath: string, contents: string): void {
  const absolutePath = path.join(dir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, "utf8");
}

function commitRepo(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-20",
      "-c",
      "user.email=wos20@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { encoding: "utf8" },
  );
  return git(dir, ["rev-parse", "HEAD"]);
}

const MANIFEST_YAML = [
  "# Throwaway WOS-20 metabolism CLI fixture",
  "schema_version: 0.1.0",
  "workspace:",
  "  id: cli-metabolism-fixture",
  "  name: CLI Metabolism Fixture Workspace",
  "  role: product-workspace",
  "  nodes_dir: wiki",
  "storage:",
  "  canonical_ref: refs/heads/main",
  "  derived_index: .wikiwiz/index.sqlite",
  "  staging_store: .wikiwiz/staging.sqlite",
  "  telemetry_store: .wikiwiz/telemetry.sqlite",
  "ontology:",
  "  packs:",
  "    - wizos-core-v1",
  "model_tiers:",
  "  frontier:",
  '    posture: "Ambiguity resolution, architecture"',
  "  economy:",
  '    posture: "Spec-locked execution, deterministic hygiene"',
  "",
].join("\n");

const PLAYBOOK_MARKDOWN = [
  "---",
  `id: ${PLAYBOOK_NODE_ID}`,
  "type: playbook",
  "status: active-truth",
  "delivery: in-progress",
  "owners: [john]",
  "scopes:",
  "  - domain:automation-metabolism",
  "invariants:",
  "  daily_proposal_band_max: 7",
  "links: {}",
  "---",
  "",
  "# Playbook: Daily Session/Receipt Harvesting & Weekly Epistemic Gardening",
  "",
  "## 1. Signal Selection Rubric (What Earns a Node)",
  "",
  "Stage a Context Diff only for non-obvious, reusable learnings.",
  "",
  "## 2. Speed 1 — Daily `Economy` Harvester Rules",
  "",
  "Stage 3–7 high-signal proposals per active 24h window.",
  "",
].join("\n");

/**
 * Three newly added defensive comments in the seeded commit are the deterministic Speed 1
 * signal: the harvester turns each into one `create-node` candidate via its own real rule
 * engine (nothing is stubbed).
 */
const DEFENSIVE_COMMENT_FILE = [
  "export function fixtureStdio(): void {",
  "  // Never call child git subprocesses with inherited stdio descriptors because expected rev-parse probe failures echo fatal diagnostics onto stderr and corrupt structured JSON command output.",
  "}",
  "",
  "export function fixtureSqlite(): void {",
  "  // Do not reuse one shared SQLite connection across concurrent async write transactions because interleaved begin and commit statements leak write locks across request boundaries.",
  "}",
  "",
].join("\n");

const DEFENSIVE_INVARIANT_FILE = [
  "// Invariant: the deterministic staging proposal fingerprint must sort object keys recursively and ignore insertion order in memory caches so repeated harvester runs coalesce cleanly.",
  "export const fixtureInvariant = 1;",
  "",
].join("\n");

interface SeedRepoOptions {
  /** Include the canonical harvesting playbook node (required by garden meta-learning). */
  readonly includePlaybook?: boolean;
  /** Include the commit-defensive-comment fixtures that the harvester turns into cards. */
  readonly includeDefensiveComments?: boolean;
}

/** Creates a throwaway Git repo with the metabolism fixture graph + one seeded commit. */
function seedMetabolismRepo(
  t: TestContext,
  options: SeedRepoOptions = {},
): { dir: string; commitSha: string } {
  const dir = makeTempRoot(t, "wos20-metabolism-cli-");
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  writeRepoFile(dir, ".wikiwiz/config.yaml", MANIFEST_YAML);
  writeRepoFile(
    dir,
    ".gitignore",
    ".wikiwiz/*.sqlite\n.wikiwiz/*.sqlite-shm\n.wikiwiz/*.sqlite-wal\n",
  );
  if (options.includePlaybook !== false) {
    writeRepoFile(
      dir,
      `wiki/playbooks/${PLAYBOOK_NODE_ID}.md`,
      PLAYBOOK_MARKDOWN,
    );
  }
  if (options.includeDefensiveComments !== false) {
    writeRepoFile(
      dir,
      "packages/core/src/harvester/fixture-traps.ts",
      DEFENSIVE_COMMENT_FILE,
    );
    writeRepoFile(
      dir,
      "packages/core/src/harvester/fixture-invariant.ts",
      DEFENSIVE_INVARIANT_FILE,
    );
  }
  const commitSha = commitRepo(dir, "fixture seed");
  return { dir, commitSha };
}

/* -------------------------------------------------------------------------------------------- */
/* SQLite sidecar inspection helpers                                                             */
/* -------------------------------------------------------------------------------------------- */

function stagingStoreFor(dir: string): StagingStore {
  return openStagingStore(path.join(dir, ".wikiwiz", "staging.sqlite"));
}

function telemetryStoreFor(dir: string): TelemetryStore {
  return openTelemetryStore(path.join(dir, ".wikiwiz", "telemetry.sqlite"));
}

/**
 * Mirrors the Host RPC's Ratification Inbox telemetry write
 * (`packages/dsh-plugin/src/host/service/proposals.ts` `recordReviewTelemetry`): the staging
 * store persists the decision, then one review event records what the gardener meta-learns from.
 */
function recordReviewEvent(
  telemetryStore: TelemetryStore,
  proposal: StagedProposalRecord,
  decision: ProposalReviewDecision,
  options: { readonly reason?: string; readonly editDistanceChars?: number } = {},
): void {
  telemetryStore.recordProposalReviewEvent({
    proposalId: proposal.proposalId,
    producerId: proposal.producerId,
    producerModelTier: proposal.modelTier,
    operation: proposal.operation,
    candidateNodeType: proposal.candidateNodeType,
    targetNodeId: proposal.targetNodeId,
    decision,
    reason: options.reason ?? null,
    editDistanceChars: options.editDistanceChars ?? 0,
    reviewer: REVIEWER,
  });
}

/* -------------------------------------------------------------------------------------------- */
/* Help (exit 0) and invalid arguments (exit 2)                                                  */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz harvest/garden — help exits 0", () => {
  for (const args of [
    ["harvest", "--help"],
    ["harvest", "-h"],
    ["garden", "--help"],
    ["garden", "-h"],
  ]) {
    it(`prints usage for: wikiwiz ${args.join(" ")}`, () => {
      const result = runCli(args);
      assertStatus(result, 0, `wikiwiz ${args.join(" ")}`);
      assert.match(result.stdout, /Usage: wikiwiz (harvest|garden) \[options\]/);
    });
  }
});

describe("wikiwiz harvest/garden — invalid arguments exit 2", () => {
  const cases: readonly (readonly string[])[] = [
    ["harvest", "--not-a-flag"],
    ["harvest", "--ref", "refs/heads/main"],
    ["harvest", "--worktree"],
    ["harvest", "stray-positional"],
    ["harvest", "--workspace", ""],
    ["harvest", "--since", "not-an-instant"],
    ["harvest", "--until", "2026-13-40T00:00:00Z"],
    ["harvest", "--since", ""],
    ["harvest", "--since", "2026-11-28T00:00:00Z", "--until", "2026-11-27T00:00:00Z"],
    ["harvest", "--max-proposals", "abc"],
    ["harvest", "--max-proposals", "1.5"],
    ["harvest", "--max-proposals=-3"],
    ["harvest", "--team", " "],
    ["garden", "--completed-phase", ""],
    ["garden", "--ref", "main"],
    ["garden", "--worktree"],
  ];

  for (const args of cases) {
    it(`exits 2 for: wikiwiz ${args.map((arg) => (arg.length === 0 ? '""' : arg)).join(" ")}`, () => {
      const result = runCli(args);
      assertStatus(result, 2, `wikiwiz ${args.join(" ")}`);
      assert.ok(
        result.stderr.length > 0,
        "invalid arguments must explain themselves on stderr",
      );
    });
  }
});

describe("wikiwiz harvest/garden — runtime failures exit 1", () => {
  it("harvest exits 1 for a missing workspace", (t) => {
    const missing = path.join(makeTempRoot(t, "wos20-missing-"), "does-not-exist");
    const result = runCli(["harvest", "--no-linear", "--workspace", missing, "--json"]);
    assertStatus(result, 1, "harvest missing workspace");
    assert.match(result.stderr, /wikiwiz: /);
  });

  it("garden exits 1 for a missing workspace", (t) => {
    const missing = path.join(makeTempRoot(t, "wos20-missing-"), "does-not-exist");
    const result = runCli(["garden", "--no-linear", "--workspace", missing, "--json"]);
    assertStatus(result, 1, "garden missing workspace");
    assert.match(result.stderr, /wikiwiz: /);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* wikiwiz harvest — offline report, staging, dry-run                                            */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz harvest — offline report and staging", () => {
  it("stages real candidate cards and reports schema-valid DailyHarvestReport JSON", (t) => {
    const { dir, commitSha } = seedMetabolismRepo(t);
    const result = runCli(["harvest", "--no-linear", "--json"], { cwd: dir });
    assertStatus(result, 0, "harvest --no-linear --json");
    const report = parseJson<DailyHarvestReport>(result, "harvest --json");

    assert.equal(report.dryRun, false);
    assert.equal(report.run.cadence, "daily-harvester");
    assert.equal(report.run.modelTier, "economy");
    assert.equal(report.run.status, "succeeded");
    assert.equal(report.run.workspaceId, "cli-metabolism-fixture");
    assert.match(report.run.runId, /^[0-9a-f-]{36}$/);
    assert.equal(report.run.sourceCommitSha, commitSha);
    assert.equal(typeof report.run.windowSince, "string");
    assert.equal(typeof report.run.windowUntil, "string");
    assert.equal(report.run.commitsScanned, 1);
    assert.equal(report.run.sessionsScanned, 0);
    assert.equal(report.run.receiptsScanned, 0, "--no-linear must not scan receipts");

    // The deterministic rule synthesizer turns the three seeded defensive comments into cards.
    assert.equal(report.candidateProposals.length, 3);
    assert.equal(report.stagedProposals.length, 3);
    assert.equal(report.coalescedCount, 0);
    assert.ok(report.watermark !== null, "a real run must persist its watermark");
    assert.equal(report.watermark?.cadence, "daily-harvester");

    for (const proposal of report.candidateProposals) {
      assert.equal(proposal.operation, "create-node");
      assert.equal(proposal.producerId, "daily-harvester");
      assert.equal(proposal.modelTier, "economy");
      assert.equal(proposal.candidateEpistemicStatus, "exploratory");
      assert.ok(proposal.provenanceRefs.length > 0, "no card may lack provenance");
      assert.match(proposal.proposedMarkdown, /status: exploratory/);
    }

    // The cards landed in the real sidecar, and the run receipt/watermark are durable.
    const staging = stagingStoreFor(dir);
    const telemetry = telemetryStoreFor(dir);
    try {
      const pending = staging.listProposals({ status: "pending" });
      assert.equal(pending.length, 3);
      assert.deepEqual(
        pending.map((proposal) => proposal.targetNodeId).sort(),
        report.stagedProposals.map((proposal) => proposal.targetNodeId).sort(),
      );
      const runs = telemetry.listMetabolismRuns({ cadence: "daily-harvester" });
      assert.equal(runs.length, 1);
      assert.equal(runs[0]?.status, "succeeded");
      assert.equal(
        telemetry.getMetabolismWatermark("cli-metabolism-fixture", "daily-harvester")
          ?.lastWindowUntil,
        report.watermark?.lastWindowUntil,
      );
    } finally {
      staging.close();
      telemetry.close();
    }

    assert.equal(git(dir, ["status", "--porcelain"]), "", "harvest must leave the tree clean");
  });

  it("prints a human summary beginning with `wikiwiz harvest:`", (t) => {
    const { dir } = seedMetabolismRepo(t);
    const result = runCli(["harvest", "--no-linear"], { cwd: dir });
    assertStatus(result, 0, "harvest human output");
    assert.match(result.stdout, /^wikiwiz harvest: succeeded/);
    assert.match(result.stdout, /3 candidate proposals, 3 staged, 0 coalesced/);
    assert.match(result.stdout, /staged [0-9a-f-]{36} create-node /);
  });

  it("honors --max-proposals as a positive staging cap", (t) => {
    const { dir } = seedMetabolismRepo(t);
    const result = runCli(["harvest", "--no-linear", "--max-proposals", "2", "--json"], {
      cwd: dir,
    });
    assertStatus(result, 0, "harvest --max-proposals 2");
    const report = parseJson<DailyHarvestReport>(result, "harvest capped report");
    assert.equal(report.candidateProposals.length, 2);
    assert.equal(report.stagedProposals.length, 2);
  });

  it("--dry-run computes candidates but stages nothing and advances no watermark", (t) => {
    const { dir } = seedMetabolismRepo(t);
    const first = runCli(["harvest", "--no-linear", "--dry-run", "--json"], { cwd: dir });
    assertStatus(first, 0, "harvest --dry-run --json");
    const report = parseJson<DailyHarvestReport>(first, "harvest dry-run report");

    assert.equal(report.dryRun, true);
    assert.equal(report.candidateProposals.length, 3);
    assert.equal(report.stagedProposals.length, 0);
    assert.equal(report.coalescedCount, 0);
    assert.equal(report.watermark, null);

    // A second dry run must remain equally write-free (no cards, no receipts, no watermark).
    const second = runCli(["harvest", "--no-linear", "--dry-run", "--json"], { cwd: dir });
    assertStatus(second, 0, "second harvest --dry-run");

    const staging = stagingStoreFor(dir);
    const telemetry = telemetryStoreFor(dir);
    try {
      assert.deepEqual(staging.listProposals(), [], "dry run must leave staging empty");
      assert.deepEqual(telemetry.listMetabolismRuns({ cadence: "daily-harvester" }), []);
      assert.equal(
        telemetry.getMetabolismWatermark("cli-metabolism-fixture", "daily-harvester"),
        null,
      );
    } finally {
      staging.close();
      telemetry.close();
    }
    assert.equal(git(dir, ["status", "--porcelain"]), "", "dry run must leave the tree clean");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Linear boundary — --no-linear offline, honest degradation without credentials                 */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz harvest/garden — Linear execution boundary", () => {
  it("degrades loudly (never silently) when Linear is enabled without credentials", (t) => {
    const { dir } = seedMetabolismRepo(t);
    const home = makeTempRoot(t, "wos20-home-");
    // Empty HOME => no ~/.dsh/.env; empty key => resolveLinearApiKey throws offline.
    const env = { HOME: home, LINEAR_API_KEY: "" };
    const result = runCli(["harvest", "--json"], { cwd: dir, env });
    assertStatus(result, 0, "harvest without Linear credentials");
    assert.match(result.stderr, /warning: Linear execution is enabled but unavailable/);
    assert.match(result.stderr, /--no-linear/);
    const report = parseJson<DailyHarvestReport>(result, "degraded harvest report");
    assert.equal(report.stagedProposals.length, 3, "offline sources must still run");
    assert.equal(report.run.receiptsScanned, 0);
  });

  it("--no-linear never warns about Linear and keeps --json stdout a single document", (t) => {
    const { dir } = seedMetabolismRepo(t);
    const result = runCli(["harvest", "--no-linear", "--json"], { cwd: dir });
    assertStatus(result, 0, "harvest --no-linear");
    assert.doesNotMatch(result.stderr, /warning: Linear execution/);
    assert.doesNotThrow(() => JSON.parse(result.stdout) as DailyHarvestReport);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* End-to-end: harvest -> Inbox review -> telemetry -> garden meta-learning playbook tuning      */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz metabolism — Ratification Inbox feedback loop (offline end-to-end)", () => {
  it("reviews harvested cards and makes the gardener stage a playbook tuning patch", (t) => {
    const { dir } = seedMetabolismRepo(t);

    // ---- Hop 1: Speed 1 harvest stages real Context Diff cards into staging.sqlite -----------
    const harvest = runCli(["harvest", "--no-linear", "--json"], { cwd: dir });
    assertStatus(harvest, 0, "e2e harvest");
    const harvestReport = parseJson<DailyHarvestReport>(harvest, "e2e harvest report");
    assert.equal(harvestReport.stagedProposals.length, 3);

    // ---- Hop 2: Ratification Inbox review through the exact Host RPC write path --------------
    const stagingStore = stagingStoreFor(dir);
    const telemetryStore = telemetryStoreFor(dir);
    let editedDistanceChars = 0;
    try {
      const pending = stagingStore.listProposals({ status: "pending" });
      assert.equal(pending.length, 3);
      const [first, second, third] = pending;
      assert.ok(first !== undefined && second !== undefined && third !== undefined);

      // 2 rejections (distinct reviewer notes) + 1 large edit-and-ratify: both locked tuning
      // thresholds (rejection rate 0.3 / mean edit distance 240 chars) are crossed.
      const rejectedOnce = stagingStore.reviewProposal({
        proposalId: first.proposalId,
        decision: "reject",
        reviewer: REVIEWER,
        reason: GENERIC_REJECTION_REASON,
      });
      recordReviewEvent(telemetryStore, rejectedOnce, "reject", {
        reason: GENERIC_REJECTION_REASON,
      });

      const rejectedTwice = stagingStore.reviewProposal({
        proposalId: third.proposalId,
        decision: "reject",
        reviewer: REVIEWER,
        reason: MISSING_PROBE_REJECTION_REASON,
      });
      recordReviewEvent(telemetryStore, rejectedTwice, "reject", {
        reason: MISSING_PROBE_REJECTION_REASON,
      });

      const editedMarkdown = `${second.proposedMarkdown}\n## Reviewer guardrail\n\n${"Quote the exact failing command and governed path. ".repeat(24)}\n`;
      editedDistanceChars = editedMarkdown.length - second.proposedMarkdown.length;
      assert.ok(
        editedDistanceChars >= 240,
        `expected a large edit distance, got ${editedDistanceChars}`,
      );
      const edited = stagingStore.reviewProposal({
        proposalId: second.proposalId,
        decision: "edit-and-ratify",
        reviewer: REVIEWER,
        editedMarkdown,
      });
      recordReviewEvent(telemetryStore, edited, "edit-and-ratify", {
        editDistanceChars: editedDistanceChars,
      });

      assert.equal(telemetryStore.listProposalReviewEvents().length, 3);
      assert.deepEqual(stagingStore.listProposals({ status: "pending" }), []);
    } finally {
      stagingStore.close();
      telemetryStore.close();
    }

    // ---- Hop 3: Speed 2 garden dry run previews the self-tuning patch without writing ---------
    const windowSinceIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const gardenDry = runCli(
      ["garden", "--no-linear", "--dry-run", "--json", "--since", windowSinceIso],
      { cwd: dir },
    );
    assertStatus(gardenDry, 0, "e2e garden dry run");
    const dryReport = parseJson<WeeklyGardenReport>(gardenDry, "e2e garden dry-run report");
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.run.cadence, "weekly-gardener");
    assert.equal(dryReport.metaLearning.totalReviews, 3);
    assert.equal(dryReport.metaLearning.tuningTriggered, true);
    assert.ok(dryReport.metaLearning.proposedPlaybookPatch !== null);
    assert.equal(
      dryReport.metaLearning.proposedPlaybookPatch?.targetNodeId,
      PLAYBOOK_NODE_ID,
    );
    assert.ok(
      dryReport.candidateProposals.some(
        (proposal) =>
          proposal.operation === "patch-node" && proposal.targetNodeId === PLAYBOOK_NODE_ID,
      ),
      "meta-learning must surface the playbook patch as a candidate",
    );
    assert.equal(dryReport.stagedProposals.length, 0);

    const stagingAfterDry = stagingStoreFor(dir);
    try {
      assert.deepEqual(stagingAfterDry.listProposals({ status: "pending" }), []);
    } finally {
      stagingAfterDry.close();
    }

    // ---- Hop 4: real garden run stages the playbook tuning patch -----------------------------
    const garden = runCli(
      ["garden", "--no-linear", "--json", "--since", windowSinceIso],
      { cwd: dir },
    );
    assertStatus(garden, 0, "e2e garden");
    const report = parseJson<WeeklyGardenReport>(garden, "e2e garden report");
    assert.equal(report.run.status, "succeeded");
    assert.equal(report.run.modelTier, "frontier");
    assert.equal(report.metaLearning.tuningTriggered, true);
    assert.ok(report.watermark !== null);

    const harvesterStats = report.metaLearning.byProducer.find(
      (producer) => producer.producerId === "daily-harvester",
    );
    assert.ok(harvesterStats !== undefined, "expected daily-harvester review stats");
    assert.equal(harvesterStats?.rejectCount, 2);
    assert.equal(harvesterStats?.editAndRatifyCount, 1);
    assert.equal(harvesterStats?.acceptCount, 0);
    assert.equal(harvesterStats?.totalReviewed, 3);
    assert.ok((harvesterStats?.meanEditDistanceChars ?? 0) >= 240);
    assert.deepEqual(
      [...report.metaLearning.topRejectionThemes].sort(),
      [
        "missing the concrete probe command that proves the trap",
        "too generic quote the exact failure mode and governed path",
      ],
    );

    const stagedPatch = report.stagedProposals.find(
      (proposal) => proposal.targetNodeId === PLAYBOOK_NODE_ID,
    );
    assert.ok(stagedPatch !== undefined, "garden must stage the playbook patch");
    assert.equal(stagedPatch?.operation, "patch-node");
    assert.equal(stagedPatch?.producerId, "weekly-gardener");
    assert.equal(stagedPatch?.candidateNodeType, "playbook");
    assert.match(stagedPatch?.proposedMarkdown ?? "", /## 4\. Meta-Learning Tuning/);
    assert.match(stagedPatch?.proposedMarkdown ?? "", /too generic quote the exact failure mode/);
    assert.match(stagedPatch?.rationale ?? "", /locked tuning thresholds/);

    // ---- Persisted loop state: patch pending in staging.sqlite, receipts in telemetry.sqlite --
    const staging = stagingStoreFor(dir);
    const telemetry = telemetryStoreFor(dir);
    try {
      const pending = staging.listProposals({ status: "pending" });
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.targetNodeId, PLAYBOOK_NODE_ID);
      assert.match(pending[0]?.proposedMarkdown ?? "", /## 4\. Meta-Learning Tuning/);

      assert.equal(telemetry.listProposalReviewEvents().length, 3);
      const gardenRuns = telemetry.listMetabolismRuns({ cadence: "weekly-gardener" });
      assert.equal(gardenRuns.length, 1);
      assert.equal(gardenRuns[0]?.status, "succeeded");
      assert.equal(
        telemetry.getMetabolismWatermark("cli-metabolism-fixture", "weekly-gardener")
          ?.lastWindowUntil,
        report.watermark?.lastWindowUntil,
      );
    } finally {
      staging.close();
      telemetry.close();
    }
    assert.equal(git(dir, ["status", "--porcelain"]), "", "garden must leave the tree clean");
  });

  it("garden reports no tuning when the Inbox has no review history", (t) => {
    const { dir } = seedMetabolismRepo(t);
    const result = runCli(["garden", "--no-linear", "--json"], { cwd: dir });
    assertStatus(result, 0, "garden with no reviews");
    const report = parseJson<WeeklyGardenReport>(result, "garden no-review report");
    assert.equal(report.metaLearning.totalReviews, 0);
    assert.equal(report.metaLearning.tuningTriggered, false);
    assert.equal(report.metaLearning.proposedPlaybookPatch, null);
  });

  it("prints a human garden summary beginning with `wikiwiz garden:`", (t) => {
    const { dir } = seedMetabolismRepo(t);
    const result = runCli(["garden", "--no-linear"], { cwd: dir });
    assertStatus(result, 0, "garden human output");
    assert.match(result.stdout, /^wikiwiz garden: succeeded/);
    assert.match(result.stdout, /meta-learning not triggered/);
  });
});
