/**
 * Unit + SQLite integration tests for Vault Entropy self-audit, landmine friction recording,
 * and overlapping-scope semantic contradiction candidates (`WOS-208`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  CODE_OVER_DOC_FRICTION_THRESHOLD,
  type StagedProposalRecord,
  type WikiNode,
  openTelemetryStore,
} from "../index.js";
import {
  auditVaultEntropy,
  findOverlappingScopeCandidates,
  readLandmineFrictionRecords,
  recordLandmineFrictionHit,
} from "./drift-audit.js";

function makeNode(overrides: Partial<WikiNode> & { readonly id: string }): WikiNode {
  return {
    id: overrides.id,
    title: overrides.title ?? overrides.id,
    type: overrides.type ?? "landmine",
    status: overrides.status ?? "active-truth",
    owners: ["team"],
    scopes: overrides.scopes ?? ["path:packages/core/**"],
    invariants: {},
    links: overrides.links ?? {},
    wikilinks: [],
    body: overrides.body ?? "body",
    rawMarkdown: overrides.rawMarkdown ?? `---\nid: ${overrides.id}\ntype: ${overrides.type ?? "landmine"}\nstatus: ${overrides.status ?? "active-truth"}\n---\nbody\n`,
    provenance: {
      workspaceId: "entropy-ws",
      vaultRole: "product-workspace",
      sourceRef: "refs/heads/main",
      relativePath: `wiki/${overrides.id}.md`,
      commitSha: "a".repeat(40),
      blobSha: "c".repeat(40),
      contentSha256: "b".repeat(64),
      inherited: false,
    },
  } as WikiNode;
}

describe("Vault Entropy, Code-over-Doc friction & overlapping-scope candidates (WOS-208)", () => {
  it("detects 4-landmine clusters, 3-deep amendment chains, and >= 5-hit code-over-doc candidates", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-entropy-"));
    const telemetry = openTelemetryStore(path.join(dir, "telemetry.sqlite"));
    try {
      const landmines = [1, 2, 3, 4].map((i) =>
        makeNode({
          id: `lm-${i}`,
          type: "landmine",
          scopes: ["path:packages/runtime/src/guardrail.ts"],
        }),
      );
      const chain = [
        makeNode({
          id: "D003-v3",
          type: "decision",
          status: "ratified-decision",
          links: { supersedes: ["D002-v2"] },
        }),
        makeNode({
          id: "D002-v2",
          type: "decision",
          status: "superseded",
          links: { supersedes: ["D001-v1"] },
        }),
        makeNode({
          id: "D001-v1",
          type: "decision",
          status: "superseded",
        }),
      ];

      for (let hit = 1; hit <= CODE_OVER_DOC_FRICTION_THRESHOLD; hit += 1) {
        recordLandmineFrictionHit(telemetry, "entropy-ws", "lm-1", `guardrail-hit-${hit}`);
      }
      const frictionRecords = readLandmineFrictionRecords(telemetry, "entropy-ws");
      assert.equal(frictionRecords.length, 1);
      assert.equal(frictionRecords[0]!.hitCount, CODE_OVER_DOC_FRICTION_THRESHOLD);

      const report = auditVaultEntropy([...landmines, ...chain], {
        telemetryStore: telemetry,
        workspaceId: "entropy-ws",
        generatedAt: "2026-12-23T06:00:00.000Z",
      });

      assert.equal(report.metrics.microLandmineClusters, 1);
      assert.equal(report.metrics.amendmentChains, 1);
      assert.equal(report.metrics.codeOverDocCandidates, 1);
      assert.equal(report.findings.length, 3);
      assert.deepEqual(
        report.findings.map((f) => f.kind).sort(),
        ["amendment-chain", "code-over-doc", "micro-landmine-cluster"],
      );
      assert.equal(report.landmineCount, 4);
      assert.equal(report.totalLiveNodes, 5);
    } finally {
      telemetry.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pairs pending proposals with overlapping ratified-decision/spec nodes and skips bare path:**", () => {
    const decision = makeNode({
      id: "D010-cache",
      type: "decision",
      status: "ratified-decision",
      scopes: ["domain:compiler", "path:**"],
    });
    const proposal: StagedProposalRecord = {
      proposalId: "prop-1",
      fingerprintSha256: "fp-1".padEnd(64, "0"),
      status: "pending",
      operation: "create-node",
      targetNodeId: "note-new-cache",
      supersedesNodeId: null,
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/notes/note-new-cache.md",
      baseContentSha256: null,
      proposedMarkdown: "Disable cache entirely.",
      structuredPatch: null,
      rationale: "New caching idea",
      producerId: "daily-harvester",
      modelTier: "economy",
      confidence: 0.7,
      scopes: ["domain:compiler", "path:**"],
      provenanceRefs: [],
      createdAt: "2026-12-23T06:00:00.000Z",
      updatedAt: "2026-12-23T06:00:00.000Z",
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: null,
      appliedCommitSha: null,
    };

    const candidates = findOverlappingScopeCandidates([proposal], [decision]);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]!.conflictingNode.id, "D010-cache");
    assert.deepEqual(candidates[0]!.overlappingScopes, ["domain:compiler"]);
  });
});
