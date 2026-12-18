/**
 * Unit & adversarial offline tests for planner-agnostic `tracked-by` work-ref resolution
 * (`D016`, `WOS-111`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  openStagingStore,
  openTelemetryStore,
  readVaultSnapshot,
  runWeeklyGarden,
  verifyVaultGraph,
} from "@wikiwiz/core";
import type { FullExecutionAdapterContract, ResolvedExecutionWorkRef } from "@wikiwiz/core";
import { resolveNodeWorkRefs } from "@wikiwiz/core/gardener/internal.js";

function writeTempVault(nodeBody: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-gardener-workrefs-"));
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(dir, "wiki", "specs"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: external-tracker-vault",
      "  name: External Tracker Vault",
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
      "planning:",
      "  mode: external-tracker",
      "  preset: github-issues",
      '  tracker_label: "GitHub Issues"',
      "  uri_schemes:",
      "    - github",
      "    - jira",
      "    - wizwork",
      "    - notion",
      "    - https",
      "  adapter: none",
      "model_tiers:",
      "  frontier:",
      "    posture: Frontier",
      "  economy:",
      "    posture: Economy",
    ].join("\n") + "\n",
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "wiki", "specs", "spec-multi-tracker.md"), nodeBody, "utf8");
  return dir;
}

describe("gardener planner-agnostic tracked-by resolution", () => {
  it("treats valid non-Linear URIs as valid/unmonitored when offline (adapter = null)", async () => {
    const uris = [
      "github://wizmodget/wikiwiz/issues/42",
      "jira://ENG-108",
      "wizwork://wave/1",
      "notion://workspace/page-abc",
      "clickup://task/999",
      "https://github.com/wizmodget/wikiwiz/issues/42",
    ];
    const resolution = await resolveNodeWorkRefs(uris, null);
    assert.deepEqual(resolution.unparsable, []);
    assert.deepEqual(resolution.unresolved, []);
    assert.equal(resolution.resolved.size, 0);
    assert.equal(resolution.resolutionAvailable, false);
  });

  it("does not pass non-Linear URIs to an active Linear adapter and still flags malformed URIs", async () => {
    const requested: string[] = [];
    const fakeLinearAdapter: FullExecutionAdapterContract = {
      scheme: "linear",
      parseWorkRef(uri) {
        if (uri === "linear://ENG-7") {
          return { uri, scheme: "linear", externalId: "ENG-7", entityKind: "issue", teamKey: "ENG", number: 7 };
        }
        return null;
      },
      async resolveWorkRefs(uris) {
        requested.push(...uris);
        const map = new Map<string, ResolvedExecutionWorkRef>();
        for (const uri of uris) {
          if (uri === "linear://ENG-7") {
            map.set(uri, {
              uri,
              scheme: "linear",
              externalId: "ENG-7",
              entityKind: "issue",
              teamKey: "ENG",
              number: 7,
              title: "Valid issue",
              state: "Done",
              stateType: "completed",
              labels: [],
              updatedAt: "2026-12-10T00:00:00.000Z",
              completedAt: "2026-12-10T00:00:00.000Z",
              projectRef: null,
              blockedByRefs: [],
            });
          }
        }
        return map;
      },
      async listCompletedReceipts() {
        return [];
      },
      async listEscalationThreads() {
        return [];
      },
      async fileQuarantinedFinding() {
        throw new Error("unused");
      },
    };

    const resolution = await resolveNodeWorkRefs(
      [
        "linear://ENG-7",
        "github://org/repo/issues/99",
        "jira://APP-12",
        "https://linear.app/team/issue/ENG-7",
        "linear://not-a-valid-key",
        "github://",
        "not-a-uri",
      ],
      fakeLinearAdapter,
    );

    assert.deepEqual(requested, ["linear://ENG-7"]);
    assert.equal(resolution.resolved.size, 1);
    assert.deepEqual(resolution.unresolved, []);
    assert.deepEqual(resolution.unparsable, ["github://", "linear://not-a-valid-key", "not-a-uri"]);
  });

  it("passes wikiwiz verify and weekly garden offline with zero broken-external-work-ref findings", async () => {
    const dir = writeTempVault(
      [
        "---",
        "id: spec-multi-tracker",
        "type: spec",
        "status: active-truth",
        "delivery: in-progress",
        "owners: [team]",
        "scopes:",
        "  - path:packages/core/**",
        "links:",
        "  tracked-by:",
        "    - github://wizmodget/wikiwiz/issues/42",
        "    - jira://ENG-108",
        "    - wizwork://wave/1",
        "    - notion://page/123",
        "    - https://github.com/wizmodget/wikiwiz/issues/42",
        "---",
        "",
        "# Multi-Tracker Spec",
        "",
        "Tracked outside Linear.",
        "",
      ].join("\n"),
    );

    const stagingStore = openStagingStore(path.join(dir, ".wikiwiz", "staging.sqlite"));
    const telemetryStore = openTelemetryStore(path.join(dir, ".wikiwiz", "telemetry.sqlite"));
    try {
      const snapshot = readVaultSnapshot({ workspaceRoot: dir, mode: "worktree" });
      const verification = verifyVaultGraph({ workspaceRoot: dir, mode: "worktree" });
      assert.equal(
        verification.diagnostics.filter((d) => d.severity === "error").length,
        0,
        `unexpected verify errors: ${JSON.stringify(verification.diagnostics)}`,
      );

      const report = await runWeeklyGarden({
        workspaceRoot: dir,
        vaultSource: { readSnapshot: () => snapshot },
        stagingStore,
        telemetryStore,
        executionAdapter: null,
        dryRun: true,
      });

      const brokenFindings = report.driftFindings.filter(
        (f) => f.kind === "broken-external-work-ref",
      );
      assert.deepEqual(brokenFindings, []);
    } finally {
      stagingStore.close();
      telemetryStore.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
