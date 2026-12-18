/**
 * `context.compile` Host handler suite (`WOS-5`, `test/host/service-compile.test.ts`).
 *
 * Exercises the locked `ContextCompileRpcResult` contract against disposable temp vaults:
 * pack fidelity, strict token-budget enforcement, the 8,192-character pruner budget report,
 * `D003` tombstone + exploratory isolation, Context Miss telemetry receipts, and cooperative
 * cancellation.
 */

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { estimateTokens, formatSupersessionTombstone } from "@wikiwiz/core";
import type { ScopeSelector } from "@wikiwiz/core";

import type { ContextCompileRpcParams } from "../../src/contracts/rpc.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { compileContextRpc } from "@wikiwiz/runtime/service/compile.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { FixtureNode, VaultFixture } from "./helpers/vault-fixture.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function makeFixture(nodes: readonly FixtureNode[]): VaultFixture {
  const fixture = createVaultFixture({
    nodes,
    workspaceId: "wikiwiz-fixture",
    name: "WikiWiz Fixture",
  });
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

function makeRuntime(fixture: VaultFixture): WorkspaceRuntime {
  const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "worktree" });
  cleanups.push(() => {
    runtime.close();
  });
  return runtime;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function assertValidationError(run: () => unknown, label: string): void {
  assert.throws(
    run,
    (error: unknown) => {
      assert.equal(
        (error as { code?: unknown }).code,
        "VALIDATION_ERROR",
        `${label} should raise VALIDATION_ERROR`,
      );
      return true;
    },
  );
}

const COMPILE_NODES: readonly FixtureNode[] = [
  {
    id: "decision-ratified-compiler",
    type: "decision",
    status: "ratified-decision",
    scopes: ["domain:context"],
    body: "The compiler is deterministic, offline, and budget-bounded.",
  },
  {
    id: "note-exploratory-scratch",
    type: "note",
    status: "exploratory",
    scopes: ["domain:context"],
    body: "Unratified scratch idea about semantic margin fill.",
  },
  {
    id: "decision-old-superseded",
    type: "decision",
    status: "superseded",
    scopes: ["domain:supersession"],
    body: "Legacy compiler decision kept only for provenance.",
  },
  {
    id: "decision-current",
    type: "decision",
    status: "active-truth",
    scopes: ["domain:supersession"],
    links: { supersedes: ["decision-old-superseded"] },
    body: "Current compiler decision replacing the legacy one.",
  },
];

const CONTEXT_SCOPES: readonly ScopeSelector[] = ["domain:context"];
const SUPERSESSION_SCOPES: readonly ScopeSelector[] = ["domain:supersession"];

describe("context.compile", () => {
  it("compiles a pack and reports the pruner budget for its rendered Markdown", () => {
    const fixture = makeFixture(COMPILE_NODES);
    const runtime = makeRuntime(fixture);

    const result = compileContextRpc(runtime, {
      request: { scopes: CONTEXT_SCOPES, audiencePosture: "builder", tokenBudget: 1200 },
    });
    const { pack, prunerBudget } = result;

    assert.equal(pack.packVersion, "1.0");
    assert.equal(pack.workspaceId, "wikiwiz-fixture");
    assert.equal(pack.sourceRef, "worktree");
    assert.equal(pack.commitSha, null);
    assert.equal(pack.audiencePosture, "builder");
    assert.deepEqual(pack.requestedScopes, CONTEXT_SCOPES);
    assert.equal(pack.budget.tokenEstimatorId, "utf8-byte-ceil4-v1");
    assert.equal(pack.budget.tokenBudget, 1200);
    assert.ok(pack.budget.tokensUsed <= 1200);
    assert.ok(
      estimateTokens(pack.renderedMarkdown) <= 1200,
      "the rendered payload must fit the requested token budget",
    );
    assert.equal(pack.diagnostics.contextMiss, false);
    assert.equal(result.unresolvedMisses, undefined);
    assert.ok(pack.entries.some((entry) => entry.nodeId === "decision-ratified-compiler"));

    assert.equal(prunerBudget.renderedChars, pack.renderedMarkdown.length);
    assert.equal(prunerBudget.thresholdChars, 8192);
    assert.equal(prunerBudget.headChars, 4096);
    assert.equal(prunerBudget.tailChars, 1024);
    assert.equal(prunerBudget.exceedsThreshold, false);
    assert.equal(prunerBudget.headroomChars, 8192 - prunerBudget.renderedChars);
  });

  it("isolates exploratory context into its own D003 section", () => {
    const fixture = makeFixture(COMPILE_NODES);
    const runtime = makeRuntime(fixture);

    const included = compileContextRpc(runtime, {
      request: { scopes: CONTEXT_SCOPES, tokenBudget: 2000 },
    });
    const exploratoryEntry = included.pack.entries.find(
      (entry) => entry.nodeId === "note-exploratory-scratch",
    );
    assert.ok(exploratoryEntry, "expected the scoped exploratory note to be packed");
    assert.equal(exploratoryEntry.epistemicWarning, true);
    assert.equal(exploratoryEntry.status, "exploratory");

    const unratifiedSection = included.pack.sections.find(
      (section) => section.id === "unratified-exploratory-notes",
    );
    assert.ok(unratifiedSection);
    assert.deepEqual(unratifiedSection.nodeIds, ["note-exploratory-scratch"]);
    assert.equal(unratifiedSection.epistemicAuthority, "unratified-exploratory");

    const ratifiedSection = included.pack.sections.find(
      (section) => section.id === "ratified-guardrails-and-truth",
    );
    assert.ok(ratifiedSection);
    assert.equal(ratifiedSection.nodeIds.includes("note-exploratory-scratch"), false);
    assert.ok(ratifiedSection.nodeIds.includes("decision-ratified-compiler"));
    assert.match(included.pack.renderedMarkdown, /NOT HUMAN-RATIFIED/);

    const excluded = compileContextRpc(runtime, {
      request: { scopes: CONTEXT_SCOPES, tokenBudget: 2000, includeExploratory: false },
    });
    assert.equal(
      excluded.pack.entries.some((entry) => entry.nodeId === "note-exploratory-scratch"),
      false,
    );
    assert.equal(
      excluded.pack.sections.some((section) => section.id === "unratified-exploratory-notes"),
      false,
    );
  });

  it("emits the exact supersession tombstone once the successor is packed", () => {
    const fixture = makeFixture(COMPILE_NODES);
    const runtime = makeRuntime(fixture);

    const result = compileContextRpc(runtime, {
      request: { scopes: SUPERSESSION_SCOPES, tokenBudget: 3000 },
    });
    const { pack } = result;

    assert.equal(pack.tombstones.length, 1);
    const tombstone = pack.tombstones[0];
    assert.ok(tombstone);
    assert.equal(tombstone.supersededNodeId, "decision-old-superseded");
    assert.equal(tombstone.supersedingNodeId, "decision-current");
    assert.equal(
      tombstone.line,
      formatSupersessionTombstone("decision-old-superseded", "decision-current"),
    );
    assert.equal(tombstone.line, "TOMBSTONE: decision-old-superseded is superseded by decision-current. Ignore legacy references to decision-old-superseded.");
    assert.ok(pack.diagnostics.excludedSupersededIds.includes("decision-old-superseded"));
    assert.equal(
      pack.entries.some((entry) => entry.nodeId === "decision-old-superseded"),
      false,
      "superseded bodies never enter a pack",
    );
    assert.ok(pack.entries.some((entry) => entry.nodeId === "decision-current"));
    assert.ok(pack.renderedMarkdown.includes(tombstone.line));
    assert.match(pack.renderedMarkdown, /## Supersession Tombstones/);

    const tombstoneSection = pack.sections.find(
      (section) => section.id === "supersession-tombstones",
    );
    assert.ok(tombstoneSection);
    assert.equal(tombstoneSection.epistemicAuthority, "tombstone");
    assert.equal(tombstoneSection.tokens, tombstone.tokens);
    assert.equal(pack.budget.tombstoneTokens, tombstone.tokens);
  });

  it("reports unresolved Context Miss receipts on the context-miss path", () => {
    const fixture = makeFixture(COMPILE_NODES);
    const runtime = makeRuntime(fixture);

    // A valid but unmatched selector yields `zero-governing-nodes`.
    const unmatched = compileContextRpc(runtime, {
      request: { scopes: ["domain:no-such-domain"], tokenBudget: 1000 },
    });
    assert.equal(unmatched.pack.diagnostics.contextMiss, true);
    assert.equal(unmatched.pack.diagnostics.contextMissReason, "zero-governing-nodes");
    assert.equal(unmatched.pack.diagnostics.governingHitCount, 0);
    assert.equal(unmatched.unresolvedMisses?.length, 1);
    const zeroGoverningMiss = unmatched.unresolvedMisses?.[0];
    assert.ok(zeroGoverningMiss);
    assert.equal(zeroGoverningMiss.reason, "zero-governing-nodes");
    assert.deepEqual(zeroGoverningMiss.requestedScopes, ["domain:no-such-domain"]);
    assert.equal(zeroGoverningMiss.resolvedByNodeId, null);
    assert.equal(unmatched.prunerBudget.exceedsThreshold, false);

    // An unparseable selector array yields `unmatched-scope-selector`.
    const unmatchedScope = compileContextRpc(runtime, {
      request: { scopes: ["domain:"], tokenBudget: 1000 },
    });
    assert.equal(unmatchedScope.pack.diagnostics.contextMiss, true);
    assert.equal(
      unmatchedScope.pack.diagnostics.contextMissReason,
      "unmatched-scope-selector",
    );
    assert.equal(
      unmatchedScope.unresolvedMisses?.[0]?.reason,
      "unmatched-scope-selector",
    );

    // A governing hit is never a Context Miss and carries no receipts.
    const matched = compileContextRpc(runtime, {
      request: { scopes: CONTEXT_SCOPES, tokenBudget: 1200 },
    });
    assert.equal(matched.pack.diagnostics.contextMiss, false);
    assert.equal(matched.unresolvedMisses, undefined);
  });

  it("caps the unresolved miss payload at the newest 20 receipts", () => {
    const fixture = makeFixture(COMPILE_NODES);
    const runtime = makeRuntime(fixture);
    const prepared = runtime.prepare();

    for (let index = 0; index < 25; index += 1) {
      prepared.telemetryStore.recordContextMiss({
        workspaceId: prepared.snapshot.manifest.workspace.id,
        reason: "needs-frontier-escalation",
        requestedScopes: ["domain:seeded-miss"],
      });
    }

    const result = compileContextRpc(runtime, {
      request: { scopes: ["domain:no-such-domain"], tokenBudget: 1000 },
    });

    assert.equal(result.pack.diagnostics.contextMiss, true);
    assert.equal(result.unresolvedMisses?.length, 20);
    assert.equal(result.unresolvedMisses?.every((miss) => miss.resolvedByNodeId === null), true);
  });

  it("validates the request envelope and rejects pre-aborted signals", () => {
    const fixture = makeFixture(COMPILE_NODES);
    const runtime = makeRuntime(fixture);

    assertValidationError(
      () => compileContextRpc(runtime, {} as ContextCompileRpcParams),
      "context.compile request",
    );
    assertValidationError(
      () =>
        compileContextRpc(runtime, {
          request: { scopes: undefined } as unknown as ContextCompileRpcParams["request"],
        }),
      "context.compile request.scopes",
    );
    assert.throws(
      () =>
        compileContextRpc(
          runtime,
          { request: { scopes: CONTEXT_SCOPES } },
          AbortSignal.abort(),
        ),
      isAbortError,
    );
  });
});
