/**
 * Clean-Room AI Context Evaluation Suite (`WOS-35`, `P-WOS-30`).
 *
 * Verifies `createCleanRoomEvalVault` (reused by `WOS-41`'s live DSH agent clean-room eval):
 * 1. Clean-room workspace purity: zero `AGENTS.md`, zero `CLAUDE.md`, zero Linear references,
 *    zero leaked canary invariants inside `src/**`, and 100% green `verifyVaultGraph`.
 * 2. Turn-1 workspace-baseline (`scopes: []`) compilation determinism, `D003` map isolation,
 *    and token bounds.
 * 3. `@path` scoped compilation coverage: planted non-obvious decisions and landmines pack at
 *    `L2` full resolution, Stage 3 expands upstream causal decisions from narrow file scopes,
 *    Stage 1 emits exact supersession tombstones, and exploratory notes stay isolated at `L1`.
 * 4. Strict token budget bounds across `4,200`, `3,200`, `900`, and `360` token budgets.
 * 5. `ContextMissRecord` detection and `.wikiwiz/telemetry.sqlite` persistence on undocumented
 *    workspace paths.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";

import {
  createContextCompiler,
  estimateTokens,
  openTelemetryStore,
  readVaultSnapshot,
  verifyVaultGraph,
} from "@wikiwiz/core";

import { createCleanRoomEvalVault } from "./index.js";

function listAllRelativeFiles(rootDir: string): string[] {
  const results: string[] = [];
  const walk = (dir: string, relPrefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") {
        continue;
      }
      const rel = relPrefix.length > 0 ? `${relPrefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        results.push(rel);
      }
    }
  };
  walk(rootDir, "");
  return results.sort();
}

describe("Clean-Room AI Context Eval Suite (`createCleanRoomEvalVault`)", () => {
  it("generates an isolated, graph-valid Git vault with zero AGENTS.md, zero CLAUDE.md, and zero Linear references", (t) => {
    const vault = createCleanRoomEvalVault();
    t.after(() => vault.cleanup());

    assert.match(vault.headCommitSha, /^[0-9a-f]{40}$/u);
    const files = listAllRelativeFiles(vault.workspaceRoot);
    assert.ok(files.includes(".wikiwiz/config.yaml"));

    const forbiddenInstructionFiles = new Set([
      "agents.md",
      "claude.md",
      ".cursorrules",
      ".github/copilot-instructions.md",
    ]);
    for (const relPath of files) {
      assert.equal(
        forbiddenInstructionFiles.has(relPath.toLowerCase()),
        false,
        `clean-room workspace must not contain agent instruction file: ${relPath}`,
      );
      const content = fs.readFileSync(path.join(vault.workspaceRoot, relPath), "utf8");
      assert.doesNotMatch(
        content,
        /linear:\/\/|\b(?:P-)?(?:WOS|WIZ)-\d+\b|\bLinear\b/iu,
        `file ${relPath} must contain zero Linear references`,
      );
    }

    // Planted source files must NOT leak the non-obvious canary strings in code/comments.
    for (const relPath of files.filter((f) => f.startsWith("src/"))) {
      const srcText = fs.readFileSync(path.join(vault.workspaceRoot, relPath), "utf8");
      assert.equal(
        srcText.includes(vault.plantedFacts.minorUnitsDecision.canaryScaleLiteral),
        false,
        `${relPath} leaked microcent scale literal`,
      );
      assert.equal(
        srcText.includes(vault.plantedFacts.walChecksumLandmine.canaryMagicHeader),
        false,
        `${relPath} leaked WAL batch magic header`,
      );
      assert.equal(
        srcText.includes(vault.plantedFacts.webhookHmacLandmine.canaryHeaderName),
        false,
        `${relPath} leaked webhook timestamp header`,
      );
    }

    const snapshot = readVaultSnapshot({
      workspaceRoot: vault.workspaceRoot,
      mode: "git-ref",
    });
    assert.equal(snapshot.commitSha, vault.headCommitSha);
    assert.equal(snapshot.diagnostics.length, 0);

    const verification = verifyVaultGraph(snapshot);
    assert.equal(verification.ok, true);
    assert.deepEqual(verification.diagnostics, []);
  });

  it("compiles a deterministic Turn-1 workspace-baseline pack (`scopes: []`) with D003 map isolation", (t) => {
    const vault = createCleanRoomEvalVault();
    t.after(() => vault.cleanup());

    const compiler = createContextCompiler({ workspaceRoot: vault.workspaceRoot });
    const first = compiler.compile({
      scopes: [],
      audiencePosture: "builder",
      tokenBudget: 3200,
      includeExploratory: true,
    });
    const second = compiler.compile({
      scopes: [],
      audiencePosture: "builder",
      tokenBudget: 3200,
      includeExploratory: true,
    });

    assert.equal(first.workspaceId, vault.workspaceId);
    assert.equal(first.commitSha, vault.headCommitSha);
    assert.equal(first.diagnostics.contextMiss, false);
    assert.equal(first.renderedMarkdown, second.renderedMarkdown);
    assert.deepEqual(first.entries, second.entries);
    assert.deepEqual(first.workspaceMap, second.workspaceMap);
    assert.ok(first.budget.tokensUsed <= 3200);
    assert.ok(estimateTokens(first.renderedMarkdown) <= 3200);

    const mapIds = new Set(first.workspaceMap.map((entry) => entry.nodeId));
    assert.equal(mapIds.has(vault.plantedFacts.visionNodeId), true);
    assert.equal(mapIds.has(vault.plantedFacts.minorUnitsDecision.nodeId), true);
    assert.equal(mapIds.has(vault.plantedFacts.walChecksumLandmine.nodeId), true);
    // D003 + Stage 1: neither superseded decisions nor unratified exploratory notes appear in the L0 map.
    assert.equal(
      mapIds.has(vault.plantedFacts.supersededClockDecision.supersededNodeId),
      false,
    );
    assert.equal(mapIds.has(vault.plantedFacts.exploratoryNoteNodeId), false);
  });

  it("compiles `@path` packs delivering planted decisions, non-obvious landmines, causal lineage, and supersession tombstones", (t) => {
    const vault = createCleanRoomEvalVault();
    t.after(() => vault.cleanup());

    const compiler = createContextCompiler({ workspaceRoot: vault.workspaceRoot });

    // 1. `@src/billing/ledger-writer.ts` + `path:src/billing/**` (mirrors WOS-34 scopesFromWorkspacePaths)
    const billingPack = compiler.compile({
      scopes: vault.plantedFacts.walChecksumLandmine.guardedScopes,
      audiencePosture: "builder",
      tokenBudget: 4200,
      includeExploratory: true,
    });

    assert.equal(billingPack.diagnostics.contextMiss, false);
    assert.ok(billingPack.diagnostics.governingHitCount >= 3);

    const byId = new Map(billingPack.entries.map((entry) => [entry.nodeId, entry]));
    const landmineEntry = byId.get(vault.plantedFacts.walChecksumLandmine.nodeId);
    const decisionEntry = byId.get(vault.plantedFacts.minorUnitsDecision.nodeId);
    const specEntry = byId.get(vault.plantedFacts.settlementSpecNodeId);
    const exploratoryEntry = byId.get(vault.plantedFacts.exploratoryNoteNodeId);

    assert.ok(landmineEntry !== undefined, "planted WAL landmine must be packed");
    assert.equal(landmineEntry.resolution, "L2");
    assert.equal(landmineEntry.epistemicWarning, false);
    assert.ok(
      billingPack.renderedMarkdown.includes(
        vault.plantedFacts.walChecksumLandmine.canaryMagicHeader,
      ),
    );
    assert.ok(
      billingPack.renderedMarkdown.includes(
        vault.plantedFacts.walChecksumLandmine.requiredCallBeforeBarrier,
      ),
    );

    assert.ok(decisionEntry !== undefined, "planted D001 microcent decision must be packed");
    assert.equal(decisionEntry.resolution, "L2");
    assert.ok(
      billingPack.renderedMarkdown.includes(
        vault.plantedFacts.minorUnitsDecision.canaryScaleLiteral,
      ),
    );
    assert.ok(
      billingPack.renderedMarkdown.includes(
        vault.plantedFacts.minorUnitsDecision.canaryRoundingFn,
      ),
    );

    assert.ok(specEntry !== undefined, "settlement spec must be packed");
    assert.equal(specEntry.resolution, "L2");

    // D003 isolation: exploratory note packs at L1 with epistemicWarning, never full-text L2.
    assert.ok(exploratoryEntry !== undefined, "scoped exploratory note should be isolated at L1");
    assert.equal(exploratoryEntry.resolution, "L1");
    assert.equal(exploratoryEntry.epistemicWarning, true);

    // 2. Narrow single-file scope (`path:src/billing/ledger-writer.ts` alone) still pulls D001 via Stage 3 `derives-from`!
    const narrowFilePack = compiler.compile({
      scopes: ["path:src/billing/ledger-writer.ts"],
      audiencePosture: "builder",
      tokenBudget: 4200,
    });
    const narrowIds = new Set(narrowFilePack.entries.map((entry) => entry.nodeId));
    assert.equal(narrowIds.has(vault.plantedFacts.walChecksumLandmine.nodeId), true);
    assert.equal(
      narrowIds.has(vault.plantedFacts.minorUnitsDecision.nodeId),
      true,
      "Stage 3 causal expansion must pull D001 via derives-from",
    );

    // 3. `@src/sync/clock.ts` packs D003 and emits Stage 1 tombstone for superseded D002.
    const syncPack = compiler.compile({
      scopes: vault.plantedFacts.supersededClockDecision.guardedScopes,
      audiencePosture: "builder",
      tokenBudget: 3200,
    });
    const syncEntryIds = new Set(syncPack.entries.map((entry) => entry.nodeId));
    assert.equal(syncEntryIds.has(vault.plantedFacts.supersededClockDecision.activeNodeId), true);
    assert.equal(
      syncEntryIds.has(vault.plantedFacts.supersededClockDecision.supersededNodeId),
      false,
    );
    assert.equal(syncPack.tombstones.length, 1);
    assert.equal(
      syncPack.tombstones[0]?.supersededNodeId,
      vault.plantedFacts.supersededClockDecision.supersededNodeId,
    );
    assert.equal(
      syncPack.tombstones[0]?.supersedingNodeId,
      vault.plantedFacts.supersededClockDecision.activeNodeId,
    );
    assert.ok(
      syncPack.renderedMarkdown.includes(
        vault.plantedFacts.supersededClockDecision.canaryFormatPrefix,
      ),
    );
  });

  it("enforces strict token ceilings across generous and constrained budgets (`4200`, `3200`, `900`, `360`)", (t) => {
    const vault = createCleanRoomEvalVault();
    t.after(() => vault.cleanup());

    const compiler = createContextCompiler({ workspaceRoot: vault.workspaceRoot });
    for (const budget of [4200, 3200, 900, 360]) {
      const pack = compiler.compile({
        scopes: vault.plantedFacts.walChecksumLandmine.guardedScopes,
        audiencePosture: "builder",
        tokenBudget: budget,
        includeExploratory: true,
      });
      assert.equal(pack.budget.tokenBudget, budget);
      assert.ok(
        pack.budget.tokensUsed <= budget,
        `structured tokensUsed (${String(pack.budget.tokensUsed)}) exceeded budget ${String(budget)}`,
      );
      const renderedTokens = estimateTokens(pack.renderedMarkdown);
      assert.ok(
        renderedTokens <= budget,
        `renderedMarkdown tokens (${String(renderedTokens)}) exceeded budget ${String(budget)}`,
      );
    }
  });

  it("detects `zero-governing-nodes` ContextMissRecord on undocumented paths and persists to telemetry.sqlite", (t) => {
    const vault = createCleanRoomEvalVault();
    t.after(() => vault.cleanup());

    const telemetryStore = openTelemetryStore(
      path.join(vault.workspaceRoot, ".wikiwiz", "telemetry.sqlite"),
    );
    t.after(() => telemetryStore.close());

    const compiler = createContextCompiler({
      workspaceRoot: vault.workspaceRoot,
      telemetryStore,
    });

    const missPack = compiler.compile({
      scopes: vault.plantedFacts.undocumentedScopes,
      audiencePosture: "builder",
      tokenBudget: 3200,
      queryText: "escape CSV export cells",
      callerId: "clean-room-eval",
      recordTelemetry: true,
    });

    assert.equal(missPack.diagnostics.governingHitCount, 0);
    assert.equal(missPack.diagnostics.contextMiss, true);
    assert.equal(missPack.diagnostics.contextMissReason, "zero-governing-nodes");
    assert.ok(typeof missPack.diagnostics.telemetryEventId === "string");

    const unresolvedMisses = telemetryStore.listUnresolvedContextMisses(20);
    assert.equal(unresolvedMisses.length, 1);
    const [missRecord] = unresolvedMisses;
    assert.ok(missRecord !== undefined);
    assert.equal(missRecord.workspaceId, vault.workspaceId);
    assert.equal(missRecord.reason, "zero-governing-nodes");
    assert.deepEqual(missRecord.requestedScopes, vault.plantedFacts.undocumentedScopes);
    assert.equal(missRecord.compileEventId, missPack.diagnostics.telemetryEventId);
    assert.equal(missRecord.queryText, "escape CSV export cells");
    assert.equal(missRecord.workRef, undefined);
    assert.equal(missRecord.resolvedByNodeId, null);
  });
});
