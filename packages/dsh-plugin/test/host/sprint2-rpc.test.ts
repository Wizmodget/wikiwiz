/**
 * Sprint 2 Host RPC Extension Tests (`WOS-25`, `test/host/sprint2-rpc.test.ts`).
 *
 * Covers:
 * 1. `telemetry.catchUp`: pending proposal summaries, spine target dots, deterministic
 *    `BlindSpotCluster` grouping, recent certifications vs rejections, Harvester schedule hint,
 *    and `sinceIso` (`Mark all read`) attention count filtering.
 * 2. `metabolism.runNow`: offline `noLinear: true` fallback when `LINEAR_API_KEY` is absent,
 *    live `LinearExecutionAdapter` activation when `LINEAR_API_KEY` is set, and strict `< 8,192`
 *    char pruner-budget compaction on oversized reports.
 * 3. `search.askCited`: grounded sentence synthesis over `context.compile` + `searchFts` with
 *    1-based `CitedSourceSpan` citations, empty-match safety, and zero synthetic `context_misses`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { parseLinearWorkRef } from "@wikiwiz/core";
import type {
  DailyHarvestReport,
  DailyHarvesterContract,
  FullExecutionAdapterContract,
} from "@wikiwiz/core";

import { DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS } from "../../src/contracts/dsh-sdk.js";
import type {
  MetabolismRunNowResult,
  SearchAskCitedResult,
  TelemetryCatchUpResult,
} from "../../src/contracts/rpc.js";
import { createWikiWizRpcFetchHandler } from "../../src/host/rpc.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import {
  createWikiWizHostService,
  type CreateWikiWizHostServiceOptions,
} from "../../src/host/service.js";
import { boundHarvestReportForPruner } from "@wikiwiz/runtime/service/metabolism.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";

const OWNER_PEER = { principal: { kind: "owner" as const } };

function makeServiceHarness(
  extraOptions: Partial<CreateWikiWizHostServiceOptions> = {},
) {
  const fixture = createVaultFixture({
    workspaceId: "sprint2-fixture",
    name: "Sprint 2 Fixture",
  });
  const handle = createWikiWizHostService({
    defaultWorkspacePath: fixture.root,
    ...extraOptions,
  });
  const fetchRpc = createWikiWizRpcFetchHandler(handle.service);

  async function callRpc<TResult = any>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<{ readonly status: number; readonly body: { readonly ok: boolean; readonly result: TResult; readonly error?: any } }> {
    const res = await fetchRpc(
      new Request("http://127.0.0.1/api/wikiwiz/rpc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "req-s2", method, params }),
      }),
      OWNER_PEER,
    );
    return {
      status: res.status,
      body: (await res.json()) as any,
    };
  }

  return {
    fixture,
    handle,
    callRpc,
    cleanup(): void {
      try {
        handle.close();
      } finally {
        fixture.cleanup();
      }
    },
  };
}

describe("Sprint 2 Host RPC extensions (`WOS-25`)", () => {
  it("telemetry.catchUp returns pending proposals, clustered blind spots, certifications, and Harvester footer metadata", async () => {
    const h = makeServiceHarness();
    try {
      // 1. Baseline empty catch-up state
      const initial = await h.callRpc<TelemetryCatchUpResult>("telemetry.catchUp", {});
      assert.equal(initial.status, 200);
      assert.equal(initial.body.ok, true);
      assert.equal(initial.body.result.workspaceId, "sprint2-fixture");
      assert.deepEqual(initial.body.result.pendingProposals, []);
      assert.deepEqual(initial.body.result.pendingTargetNodeIds, []);
      assert.deepEqual(initial.body.result.blindSpotClusters, []);
      assert.equal(initial.body.result.unresolvedMissCount, 0);
      assert.deepEqual(initial.body.result.recentCertifications, []);
      assert.equal(initial.body.result.latestHarvesterRun, null);
      // `D010` honest schedule state: the routine is `Sweeper`, and no background task runs by
      // default, so the footer must never advertise a fictional `6:00 am` slot.
      assert.equal(initial.body.result.harvesterSchedule.label, "Sweeper");
      assert.equal(initial.body.result.harvesterSchedule.localScheduleLabel, "Manual");
      assert.equal(initial.body.result.harvesterSchedule.scheduled, false);
      assert.equal(initial.body.result.harvesterSchedule.rrule, "");
      assert.equal(initial.body.result.sweeperSchedule?.label, "Sweeper");
      assert.equal(initial.body.result.sweeperSchedule?.localScheduleLabel, "Manual");
      assert.equal(initial.body.result.attentionCount, 0);

      // 2. Stage two proposals (1 patch-node on existing decision, 1 net-new create-node)
      const submitPatch = await h.callRpc("proposals.submit", {
        submission: {
          operation: "patch-node",
          targetNodeId: "decision-ratified-compiler",
          candidateNodeType: "decision",
          candidateEpistemicStatus: "ratified-decision",
          targetRelativePath: "wiki/decision-ratified-compiler.md",
          proposedMarkdown: [
            "---",
            "id: decision-ratified-compiler",
            "type: decision",
            "status: ratified-decision",
            "owners: [john]",
            "scopes:",
            "  - domain:context",
            "---",
            "",
            "# D009: Deterministic Compiler",
            "",
            "Updated deterministic compiler body.",
            "",
          ].join("\n"),
          rationale: "Add Sprint 2 cited search detail.",
          producerId: "daily-harvester",
          modelTier: "economy",
          scopes: ["domain:context"],
          provenanceRefs: [{ uri: "linear://WOS-25", kind: "work-ref" }],
        },
      });
      assert.equal(submitPatch.status, 200);

      const submitCreate = await h.callRpc("proposals.submit", {
        submission: {
          operation: "create-node",
          targetNodeId: "landmine-new-trap",
          candidateNodeType: "landmine",
          candidateEpistemicStatus: "active-truth",
          targetRelativePath: "wiki/landmine-new-trap.md",
          proposedMarkdown: [
            "---",
            "id: landmine-new-trap",
            "type: landmine",
            "status: active-truth",
            "owners: [john]",
            "scopes:",
            "  - domain:dsh-plugin",
            "---",
            "",
            "# Landmine: Concentric Modal Clipping Trap",
            "",
            "Keep modal padding concentric.",
            "",
          ].join("\n"),
          rationale: "Captured from UI audit.",
          producerId: "weekly-gardener",
          modelTier: "frontier",
          scopes: ["domain:dsh-plugin"],
          provenanceRefs: [{ uri: "linear://WOS-25", kind: "work-ref" }],
        },
      });
      assert.equal(submitCreate.status, 200);
      const createProposalId = submitCreate.body.result.proposal.proposalId as string;

      // Seed unresolved Context Misses via a sidecar write (simulating agent `context_compile` misses)
      const directRuntime = openWorkspaceRuntime({ workspacePath: h.fixture.root });
      try {
        const prepared = directRuntime.prepare();
        prepared.telemetryStore.recordContextMiss({
          workspaceId: "sprint2-fixture",
          reason: "zero-governing-nodes",
          requestedScopes: ["domain:billing", "path:packages/billing/src/invoice.ts"],
          queryText: "How are enterprise invoices prorated?",
          workRef: "linear://WOS-99",
        });
        prepared.telemetryStore.recordContextMiss({
          workspaceId: "sprint2-fixture",
          reason: "unmatched-scope-selector",
          requestedScopes: ["domain:billing", "path:packages/billing/src/tax.ts"],
          queryText: "Tax calculation guardrails",
        });
        prepared.telemetryStore.recordContextMiss({
          workspaceId: "sprint2-fixture",
          reason: "zero-governing-nodes",
          requestedScopes: ["path:packages/analytics/src/events.ts"],
          queryText: "Analytics schema contract",
        });
      } finally {
        directRuntime.close();
      }

      // 3. Verify catchUp aggregates proposals + clustered blind spots
      const mid = await h.callRpc<TelemetryCatchUpResult>("telemetry.catchUp", {});
      assert.equal(mid.status, 200);
      assert.equal(mid.body.result.pendingProposals.length, 2);
      assert.deepEqual(mid.body.result.pendingTargetNodeIds, [
        "decision-ratified-compiler",
        "landmine-new-trap",
      ]);
      const createdSummary = mid.body.result.pendingProposals.find(
        (p) => p.targetNodeId === "landmine-new-trap",
      );
      assert.ok(createdSummary);
      assert.equal(createdSummary.targetNodeExists, false);
      assert.equal(createdSummary.targetTitle, "Concentric Modal Clipping Trap");

      assert.equal(mid.body.result.unresolvedMissCount, 3);
      assert.equal(mid.body.result.blindSpotClusters.length, 2);

      const billingCluster = mid.body.result.blindSpotClusters[0]!;
      assert.equal(billingCluster.clusterKey, "domain:billing");
      assert.equal(billingCluster.label, "Billing domain");
      assert.equal(billingCluster.missCount, 2);
      assert.deepEqual(billingCluster.scopes, [
        "domain:billing",
        "path:packages/billing/src/invoice.ts",
        "path:packages/billing/src/tax.ts",
      ]);
      assert.deepEqual(billingCluster.workRefs, ["linear://WOS-99"]);
      assert.ok(!billingCluster.label.includes("—"), "cluster label must not contain em dashes");

      const analyticsCluster = mid.body.result.blindSpotClusters[1]!;
      assert.equal(analyticsCluster.clusterKey, "path:packages/analytics/**");
      assert.equal(analyticsCluster.missCount, 1);

      assert.equal(mid.body.result.attentionCount, 4); // 2 pending proposals + 2 blind spot clusters

      // 4. Certify one proposal (`accept`) and reject the other (`reject`), then verify recentCertifications
      const acceptRes = await h.callRpc("proposals.review", {
        review: {
          proposalId: createProposalId,
          decision: "accept",
          reviewer: "john",
        },
      });
      assert.equal(acceptRes.status, 200);

      const patchProposalId = submitPatch.body.result.proposal.proposalId as string;
      const rejectRes = await h.callRpc("proposals.review", {
        review: {
          proposalId: patchProposalId,
          decision: "reject",
          reviewer: "john",
          reason: "Superseded by newer wording.",
        },
      });
      assert.equal(rejectRes.status, 200);

      const afterReviews = await h.callRpc<TelemetryCatchUpResult>("telemetry.catchUp", {});
      assert.equal(afterReviews.body.result.pendingProposals.length, 0);
      assert.equal(afterReviews.body.result.recentCertifications.length, 1);
      assert.equal(afterReviews.body.result.recentCertifications[0]!.proposalId, createProposalId);
      assert.equal(afterReviews.body.result.recentCertifications[0]!.decision, "accept");
      assert.equal(afterReviews.body.result.recentReviewEvents.length, 2);

      // 5. `sinceIso` watermark (`Mark all read`) clears `attentionCount` when nothing newer arrived
      const futureWatermark = new Date(Date.now() + 60_000).toISOString();
      const markedRead = await h.callRpc<TelemetryCatchUpResult>("telemetry.catchUp", {
        sinceIso: futureWatermark,
      });
      assert.equal(markedRead.body.result.attentionCount, 0);
    } finally {
      h.cleanup();
    }
  });

  it("metabolism.runNow defaults to noLinear: true when LINEAR_API_KEY is absent, runs live adapter when present, and bounds output < 8,192 chars", async () => {
    const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-runnow-dsh-"));
    const prevDshHome = process.env.DSH_HOME;
    const prevLinearKey = process.env.LINEAR_API_KEY;
    process.env.DSH_HOME = tmpDshHome;
    delete process.env.LINEAR_API_KEY;

    let liveAdapterConstructedWithKey: string | null = null;
    const fakeAdapter: FullExecutionAdapterContract = {
      scheme: "linear",
      parseWorkRef: parseLinearWorkRef,
      async resolveWorkRefs() {
        return new Map();
      },
      async listCompletedReceipts() {
        return [];
      },
      async listEscalationThreads() {
        return [];
      },
      async fileQuarantinedFinding() {
        throw new Error("unexpected quarantine write");
      },
    };

    let injectedLinearKey: string | undefined = undefined;
    const h = makeServiceHarness({
      metabolism: {
        readLinearApiKey: () => injectedLinearKey,
        createLinearAdapter: (key) => {
          liveAdapterConstructedWithKey = key;
          return fakeAdapter;
        },
      },
    });

    try {
      // 1. Offline run when `LINEAR_API_KEY` is absent
      const offlineRun = await h.callRpc<MetabolismRunNowResult>("metabolism.runNow", {});
      assert.equal(offlineRun.status, 200);
      assert.equal(offlineRun.body.ok, true);
      assert.equal(offlineRun.body.result.noLinear, true);
      assert.equal(liveAdapterConstructedWithKey, null);
      assert.equal(offlineRun.body.result.run.cadence, "daily-harvester");
      assert.equal(offlineRun.body.result.run.status, "succeeded");
      assert.match(
        offlineRun.body.result.statusLine,
        /^Swept \d+ sessions?(?: · \d+ (?:contradictions?|stale specs?|note clusters?))* · \d+ drafts?$/,
      );
      assert.equal(offlineRun.body.result.prunerBudget.exceedsThreshold, false);
      assert.ok(
        JSON.stringify(offlineRun.body).length < DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
      );

      // Subsequent `telemetry.catchUp` surfaces `latestHarvesterRun`
      const catchUpAfter = await h.callRpc<TelemetryCatchUpResult>("telemetry.catchUp", {});
      assert.ok(catchUpAfter.body.result.latestHarvesterRun !== null);
      assert.equal(
        catchUpAfter.body.result.latestHarvesterRun?.runId,
        offlineRun.body.result.run.runId,
      );

      // 2. Live adapter path when `LINEAR_API_KEY` is present
      injectedLinearKey = "lin_api_test_key_123";
      const liveRun = await h.callRpc<MetabolismRunNowResult>("metabolism.runNow", {
        dryRun: true,
      });
      assert.equal(liveRun.status, 200);
      assert.equal(liveRun.body.result.noLinear, false);
      assert.equal(liveAdapterConstructedWithKey, "lin_api_test_key_123");
      assert.match(
        liveRun.body.result.statusLine,
        /^Previewed \d+ sessions?(?: · \d+ (?:contradictions?|stale specs?|note clusters?))* · \d+ drafts?$/,
      );

      // 3. Oversized harvest report compaction strictly below 8,192-char ceiling
      const giantMarkdown = `# Giant Draft\n\n${"Detailed architectural prose paragraph. ".repeat(80)}`;
      const oversizedProposals = Array.from({ length: 7 }, (_, i) => ({
        operation: "create-node" as const,
        targetNodeId: `landmine-giant-${i}`,
        candidateNodeType: "landmine" as const,
        candidateEpistemicStatus: "exploratory" as const,
        targetRelativePath: `wiki/landmines/landmine-giant-${i}.md`,
        proposedMarkdown: giantMarkdown,
        rationale: `Extracted from trajectory ${i}: ${"context detail ".repeat(30)}`,
        producerId: "daily-harvester",
        modelTier: "economy" as const,
        scopes: ["domain:dsh-plugin"] as const,
        provenanceRefs: [
          {
            uri: `dsh://session/s-${i}`,
            kind: "dsh-session" as const,
            excerpt: "tool error excerpt ".repeat(20),
          },
        ],
      }));
      const giantReport: DailyHarvestReport = {
        run: {
          runId: "run-giant",
          workspaceId: "sprint2-fixture",
          cadence: "daily-harvester",
          modelTier: "economy",
          status: "succeeded",
          windowSince: "2026-11-29T00:00:00.000Z",
          windowUntil: "2026-11-30T00:00:00.000Z",
          sourceCommitSha: "a".repeat(40),
          sessionsScanned: 12,
          commitsScanned: 5,
          receiptsScanned: 4,
          proposalsSubmitted: 7,
          proposalsCoalesced: 0,
          findingsQuarantined: 0,
          summaryJson: { note: "x".repeat(4000) },
          errorMessage: null,
          startedAt: "2026-11-30T06:00:00.000Z",
          completedAt: "2026-11-30T06:00:02.000Z",
        },
        dryRun: false,
        candidateProposals: oversizedProposals,
        stagedProposals: oversizedProposals.map((p, i) => ({
          proposalId: `prop-${i}`,
          fingerprintSha256: String(i).repeat(64).slice(0, 64),
          status: "pending",
          operation: p.operation,
          targetNodeId: p.targetNodeId,
          supersedesNodeId: null,
          candidateNodeType: p.candidateNodeType,
          candidateEpistemicStatus: p.candidateEpistemicStatus,
          targetRelativePath: p.targetRelativePath,
          baseContentSha256: null,
          proposedMarkdown: p.proposedMarkdown,
          structuredPatch: { raw: "y".repeat(2000) },
          rationale: p.rationale,
          producerId: p.producerId,
          modelTier: p.modelTier,
          confidence: 0.9,
          scopes: p.scopes,
          provenanceRefs: p.provenanceRefs,
          createdAt: "2026-11-30T06:00:01.000Z",
          updatedAt: "2026-11-30T06:00:01.000Z",
          reviewedAt: null,
          reviewedBy: null,
          reviewNote: null,
          appliedCommitSha: null,
        })),
        coalescedCount: 0,
        watermark: null,
      };

      assert.ok(
        JSON.stringify(giantReport).length > 30_000,
        "precondition: raw giant report exceeds 8,192 chars",
      );
      const bounded = boundHarvestReportForPruner(giantReport, true);
      assert.equal(bounded.truncatedForPruner, true);
      assert.equal(bounded.prunerBudget.exceedsThreshold, false);
      // Called without a corpus audit: the status line stays the calm sessions+drafts receipt.
      assert.equal(bounded.statusLine, "Swept 12 sessions · 7 drafts");
      assert.ok(
        JSON.stringify({ ok: true, id: "req-giant", result: bounded }).length <
          DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
        "full RPC envelope must stay strictly below 8,192 chars",
      );

      // Also verify end-to-end via RPC with an injected giant harvester
      const giantHarvester: DailyHarvesterContract = {
        async runDailyHarvest() {
          return giantReport;
        },
      };
      const hGiant = makeServiceHarness({
        metabolism: {
          dailyHarvester: giantHarvester,
          readLinearApiKey: () => undefined,
        },
      });
      try {
        const giantRes = await hGiant.callRpc<MetabolismRunNowResult>("metabolism.runNow", {});
        assert.equal(giantRes.status, 200);
        assert.equal(giantRes.body.result.truncatedForPruner, true);
        assert.ok(
          JSON.stringify(giantRes.body).length < DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
        );
      } finally {
        hGiant.cleanup();
      }
    } finally {
      h.cleanup();
      if (prevDshHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prevDshHome;
      if (prevLinearKey === undefined) delete process.env.LINEAR_API_KEY;
      else process.env.LINEAR_API_KEY = prevLinearKey;
      fs.rmSync(tmpDshHome, { recursive: true, force: true });
    }
  });

  it("search.askCited synthesizes grounded sentences with explicit 1-based citation spans and zero false context misses", async () => {
    const h = makeServiceHarness();
    try {
      // 1. Blank query returns 422 VALIDATION_ERROR
      const bad = await h.callRpc("search.askCited", { query: "   " });
      assert.equal(bad.status, 422);
      assert.equal(bad.body.ok, false);
      assert.equal(bad.body.error.code, "VALIDATION_ERROR");

      // 2. Grounded query over canonical fixture nodes
      const cited = await h.callRpc<SearchAskCitedResult>("search.askCited", {
        query: "Why must tool output stay below the 8,192 pruner ceiling?",
        limit: 3,
      });
      assert.equal(cited.status, 200);
      assert.equal(cited.body.ok, true);
      assert.equal(cited.body.result.empty, false);
      assert.ok(cited.body.result.sentences.length >= 1);
      assert.ok(cited.body.result.sentences.length <= 3);
      assert.equal(cited.body.result.sentences.length, cited.body.result.sources.length);
      assert.equal(cited.body.result.prunerBudget.exceedsThreshold, false);

      const topSource = cited.body.result.sources[0]!;
      assert.equal(topSource.citationNumber, 1);
      assert.equal(topSource.nodeId, "landmine-tool-result-pruner");
      assert.equal(topSource.status, "active-truth");
      assert.match(topSource.excerpt, /8,192/);

      const topSentence = cited.body.result.sentences[0]!;
      assert.equal(topSentence.sentenceIndex, 0);
      assert.deepEqual(topSentence.citationNumbers, [1]);
      assert.equal(topSentence.citations[0]!.nodeId, "landmine-tool-result-pruner");
      assert.match(cited.body.result.answerText, /\[1\]/);

      // 3. Unmatched query returns empty grounded result without polluting telemetry context_misses
      const unmatched = await h.callRpc<SearchAskCitedResult>("search.askCited", {
        query: "xyzzy quantum hyperdrive telemetry",
      });
      assert.equal(unmatched.status, 200);
      assert.equal(unmatched.body.result.empty, true);
      assert.deepEqual(unmatched.body.result.sentences, []);
      assert.deepEqual(unmatched.body.result.sources, []);
      assert.equal(unmatched.body.result.answerText, "");

      const catchUp = await h.callRpc<TelemetryCatchUpResult>("telemetry.catchUp", {});
      assert.equal(
        catchUp.body.result.unresolvedMissCount,
        0,
        "interactive ⌘K search.askCited queries must never record synthetic agent context_misses",
      );
    } finally {
      h.cleanup();
    }
  });
});
