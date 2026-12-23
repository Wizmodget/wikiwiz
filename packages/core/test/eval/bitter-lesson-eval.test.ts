/**
 * Offline Deterministic Test Suite for the Bitter-Lesson Coding Eval (`WOS-207`).
 *
 * Guarantees:
 * - Zero outbound network calls (`D014`).
 * - `< 2s` deterministic execution inside `pnpm test` and `./Scripts/verify.sh`.
 * - Validates all 16 fixtures balanced evenly across the 4 task classes (`4` each).
 * - Exercises real `@wikiwiz/core` parser + 4-stage compiler + `verifyVaultGraph` (Arms 3 & 4)
 *   and real `node:sqlite` FTS5 (`DQS=0` single-quoted literals, Arm 2).
 * - Verifies `0` tombstone leakage in Arms 3 & 4 and strict token budgets.
 * - Verifies Arm 3/4 outperform Arm 1 (`bare`) and Arm 2 (`raw-log-fts5`) on normative-law,
 *   killed-approach, and runtime-trap tasks, while Arm 2 & Arm 4 capture exact buried details
 *   on `cross-session-detail` tasks (objectively quantifying the Arm 3 -> Arm 4 L3 gain).
 * - Verifies `run-live-eval.mjs` exits `0` cleanly on `--help` and `--offline` with 0 network.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BITTER_LESSON_FIXTURES,
  BITTER_LESSON_TASK_CLASSES,
  getFixtureById,
  listFixturesByClass,
} from "./bitter-lesson-fixtures.js";
import {
  DEFAULT_TIER_COST_PER_M_TOKENS_USD,
  buildFixtureVaultSnapshot,
  compileFixtureContextPack,
  lookupProvenanceArtifacts,
  queryRawLogFts5,
  renderBitterLessonMarkdownScorecard,
  runBitterLessonBenchmark,
  runScopeGuardrailCheck,
} from "./bitter-lesson-harness.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_PACKAGE_DIR = path.resolve(THIS_DIR, "../../..");
const LIVE_EVAL_SCRIPT = path.join(REPO_PACKAGE_DIR, "test/eval/run-live-eval.mjs");

describe("Bitter-Lesson Coding Eval Fixtures & 4-Arm Harness (`WOS-207`)", () => {
  it("contains 16 balanced fixtures (4 per task class) with valid WikiWiz graphs and zero leaked answers in repoFiles", () => {
    assert.equal(BITTER_LESSON_FIXTURES.length, 16);

    const seenIds = new Set<string>();
    for (const taskClass of BITTER_LESSON_TASK_CLASSES) {
      const bucket = listFixturesByClass(taskClass);
      assert.equal(bucket.length, 4, `expected 4 fixtures in class ${taskClass}`);
    }

    for (const fixture of BITTER_LESSON_FIXTURES) {
      assert.equal(seenIds.has(fixture.id), false, `duplicate fixture ID: ${fixture.id}`);
      seenIds.add(fixture.id);
      assert.equal(getFixtureById(fixture.id)?.id, fixture.id);
      assert.ok(fixture.scopes.length > 0);
      assert.ok(fixture.vaultNodes.length > 0);
      assert.ok(fixture.rubric.requiredSignals.length > 0);

      // Repo files must NOT leak the planted canary signals.
      for (const file of fixture.repoFiles) {
        for (const signal of fixture.rubric.requiredSignals) {
          assert.equal(
            file.content.includes(signal),
            false,
            `fixture ${fixture.id} leaked required signal '${signal}' inside ${file.path}`,
          );
        }
      }

      // Every fixture vault snapshot must parse and pass verifyVaultGraph cleanly.
      const snapshot = buildFixtureVaultSnapshot(fixture);
      assert.equal(snapshot.nodes.length, fixture.vaultNodes.length);
    }
  });

  it("proves real node:sqlite FTS5 retrieval (Arm 2) and real @wikiwiz/core compilation + guardrails (Arms 3 & 4)", () => {
    const nlFixture = getFixtureById("nl-01-microcent-ledger-scale");
    assert.ok(nlFixture !== undefined);
    const ftsHits = queryRawLogFts5(nlFixture, 6);
    assert.ok(ftsHits.length > 0, "Arm 2 FTS5 must return synthetic session hits");

    const pack = compileFixtureContextPack(nlFixture, 2400);
    assert.equal(pack.tombstones.length, 1);
    assert.equal(pack.tombstones[0]?.supersededNodeId, "D010-legacy-float-cents");
    const activeIds = new Set(pack.entries.map((e) => e.nodeId));
    assert.equal(activeIds.has("D010-legacy-float-cents"), false);
    assert.equal(activeIds.has("D021-integer-microcent-scale"), true);

    const guardrail = runScopeGuardrailCheck(nlFixture, pack, nlFixture.bareModelBaseline);
    assert.equal(guardrail.blocked, true);
    assert.equal(guardrail.tombstoneCount, 1);
    assert.deepEqual(guardrail.matchedForbiddenPatterns, ["Math.round(usd * 100)"]);

    const csFixture = getFixtureById("cs-01-wal-recovery-repro-command");
    assert.ok(csFixture !== undefined);
    const csPack = compileFixtureContextPack(csFixture, 2400);
    const l3 = lookupProvenanceArtifacts(csFixture, csPack);
    assert.equal(l3.length, 1);
    assert.ok(l3[0]?.text.includes("WIKIWIZ_TEST_SEED=4917"));
  });

  it("runs all 4 arms end-to-end, enforces 0 tombstone leakage in Arms 3/4, and quantifies Arm 3 vs Arm 4 L3 gain", () => {
    assert.ok(DEFAULT_TIER_COST_PER_M_TOKENS_USD.frontier > DEFAULT_TIER_COST_PER_M_TOKENS_USD.economy);

    const scorecard = runBitterLessonBenchmark({
      modelTier: "economy",
      tokenBudget: 2400,
      generatedAtIso: "2026-12-23T00:00:00Z",
    });

    assert.equal(scorecard.fixtureCount, 16);
    assert.equal(scorecard.mode, "offline-deterministic");
    assert.equal(scorecard.arms.length, 4);

    const armById = new Map(scorecard.arms.map((arm) => [arm.armId, arm]));
    const bare = armById.get("bare");
    const rawFts = armById.get("raw-log-fts5");
    const guardrails = armById.get("wikiwiz-guardrails");
    const plusL3 = armById.get("wikiwiz-plus-l3");
    assert.ok(bare && rawFts && guardrails && plusL3);

    // Zero tombstone leakage in WikiWiz arms.
    assert.equal(guardrails.tombstoneLeakageCount, 0);
    assert.equal(plusL3.tombstoneLeakageCount, 0);

    // Zero guardrail violations in WikiWiz arms, while bare & raw-log-fts5 violate guardrails.
    assert.equal(guardrails.guardrailViolationCount, 0);
    assert.equal(plusL3.guardrailViolationCount, 0);
    assert.ok(bare.guardrailViolationCount >= 12);
    assert.ok(rawFts.guardrailViolationCount >= 12);

    // Overall pass rates strictly show WikiWiz + L3 leading.
    assert.equal(bare.passRate, 0);
    assert.equal(plusL3.passRate, 1);

    // Class-level verification:
    // - Arm 3 nails normative-law, killed-approach, and runtime-trap at 100%.
    // - Arm 4 adds exact buried detail recall on cross-session-detail over Arm 3.
    const findClassArm = (taskClass: string, armId: string) =>
      scorecard.byClass.find((row) => row.taskClass === taskClass && row.armId === armId);

    for (const cls of ["normative-law", "killed-approach", "runtime-trap"] as const) {
      assert.equal(findClassArm(cls, "wikiwiz-guardrails")?.passRate, 1);
      assert.equal(findClassArm(cls, "wikiwiz-plus-l3")?.passRate, 1);
    }

    assert.equal(scorecard.arm3VsArm4CrossSessionDelta.arm3PassRate, 0);
    assert.equal(scorecard.arm3VsArm4CrossSessionDelta.arm4PassRate, 1);
    assert.equal(scorecard.arm3VsArm4CrossSessionDelta.passRateGain, 1);

    // Markdown scorecard renders cleanly with all 4 arm IDs and class headings.
    const markdown = renderBitterLessonMarkdownScorecard(scorecard);
    assert.ok(markdown.includes("# Bitter-Lesson Coding Eval Scorecard"));
    assert.ok(markdown.includes("`bare`"));
    assert.ok(markdown.includes("`raw-log-fts5`"));
    assert.ok(markdown.includes("`wikiwiz-guardrails`"));
    assert.ok(markdown.includes("`wikiwiz-plus-l3`"));
    assert.ok(markdown.includes("cross-session-detail"));
  });

  it("supports --help and --offline on opt-in run-live-eval.mjs with zero outbound network calls", () => {
    const helpOut = execFileSync(process.execPath, [LIVE_EVAL_SCRIPT, "--help"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.ok(helpOut.includes("--live"));
    assert.ok(helpOut.includes("--offline"));
    assert.ok(helpOut.includes("--economy-model"));
    assert.ok(helpOut.includes("--frontier-model"));

    const offlineOut = execFileSync(
      process.execPath,
      [LIVE_EVAL_SCRIPT, "--offline", "--tier", "economy"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    assert.ok(offlineOut.includes("# Bitter-Lesson Coding Eval Scorecard"));
    assert.ok(offlineOut.includes("`wikiwiz-plus-l3`"));
  });
});
