/**
 * SQLite-backed `SessionGuardrailLedger` suites (`D012`, `WOS-81` / `WOS-83`).
 *
 * Verifies the Host ledger's durable coverage row (`telemetry_meta`
 * `guardrail_coverage:<workspaceId>:<sessionId>`):
 * - coverage, pending edits, and the Two-Horizon rule read survive a brand-new ledger instance
 *   (the Host/restart path) instead of being replayed from session JSONLs;
 * - the field-specific `WOS-81` merge contract is honored rather than pre-merged in the Host
 *   (`coveredPaths` / `coveredScopes` / `inspectedNodeIds` union, `pendingEditPaths` replaces,
 *   `postEditClean` derives, `horizonRuleRead` is sticky);
 * - a workspace that is not a vault, or a `@wikiwiz/core` without the accessors, degrades to a
 *   silent no-op instead of breaking the gate.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import type { ScopeSelector } from "@wikiwiz/core";

import { SessionGuardrailLedger } from "../../src/host/pre-execute-gate.js";
import {
  createWorkspaceSessionCoverageStore,
  openWorkspaceTelemetry,
} from "@wikiwiz/runtime/telemetry.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { VaultFixture } from "./helpers/vault-fixture.js";

const SESSION_KEY = "dsh-session:sprint9-ledger";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function makeFixture(): VaultFixture {
  const fixture = createVaultFixture({ workspaceId: "ledger-ws" });
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

function makeStore(fixture: VaultFixture) {
  const store = createWorkspaceSessionCoverageStore(fixture.root);
  cleanups.push(() => {
    store.close();
  });
  return store;
}

/** Reads the persisted coverage row exactly as the next Host process would. */
function readRow(fixture: VaultFixture, sessionKey: string) {
  const handle = openWorkspaceTelemetry(fixture.root);
  assert.ok(handle, "the fixture workspace must expose a telemetry sidecar");
  try {
    const read = handle.telemetryStore.getSessionGuardrailCoverage;
    if (typeof read !== "function") {
      return null;
    }
    return read.call(handle.telemetryStore, handle.workspaceId, sessionKey) ?? null;
  } finally {
    handle.telemetryStore.close();
  }
}

const GUARDRAIL_SCOPES: readonly ScopeSelector[] = ["domain:context"];

describe("D012 SQLite-backed SessionGuardrailLedger", () => {
  it("restores checked coverage and pending edits in a brand-new ledger without any session log", () => {
    const fixture = makeFixture();
    const first = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });

    const checkResult = first.recordCheck(SESSION_KEY, {
      paths: ["packages/dsh-plugin/src/host/runtime.ts"],
      workspacePath: fixture.root,
    });
    assert.ok(checkResult.addedScopes >= 1, "a check must record at least one scope");
    first.recordGovernedEdit(SESSION_KEY, {
      path: "packages/dsh-plugin/src/host/atlas.ts",
      guardrails: [],
    });

    // A second ledger (a restarted Host) sees the same session through SQLite only.
    const second = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });
    assert.equal(second.hasSession(SESSION_KEY), true);
    assert.equal(
      second.isNodeCovered(SESSION_KEY, { id: "landmine-x", scopes: GUARDRAIL_SCOPES }),
      false,
      "an unrelated guardrail scope must stay uncovered",
    );

    const row = readRow(fixture, SESSION_KEY);
    assert.ok(row, "the coverage row must be persisted");
    assert.deepEqual(row.coveredPaths, ["packages/dsh-plugin/src/host/runtime.ts"]);
    assert.deepEqual(row.pendingEditPaths, ["packages/dsh-plugin/src/host/atlas.ts"]);
    assert.equal(row.postEditClean, false);

    // The restored pending edit is what blocks `git commit` after a restart.
    assert.deepEqual(
      second.pendingGovernedEdits(SESSION_KEY).map((edit) => edit.path),
      ["packages/dsh-plugin/src/host/atlas.ts"],
    );
  });

  it("replaces pendingEditPaths (the one shrinking collection) so a passing check unblocks commit", () => {
    const fixture = makeFixture();
    const ledger = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });

    ledger.recordGovernedEdit(SESSION_KEY, {
      path: "packages/dsh-plugin/src/host/runtime.ts",
      guardrails: [],
    });
    ledger.recordGovernedEdit(SESSION_KEY, {
      path: "packages/dsh-plugin/src/host/atlas.ts",
      guardrails: [],
    });
    // The store's locked normalizer code-unit sorts every collection on write.
    assert.deepEqual(readRow(fixture, SESSION_KEY)?.pendingEditPaths, [
      "packages/dsh-plugin/src/host/atlas.ts",
      "packages/dsh-plugin/src/host/runtime.ts",
    ]);

    // A check covering one edited path clears only that path.
    ledger.recordCheck(SESSION_KEY, {
      paths: ["packages/dsh-plugin/src/host/runtime.ts"],
      workspacePath: fixture.root,
    });
    const partial = readRow(fixture, SESSION_KEY);
    assert.deepEqual(partial?.pendingEditPaths, ["packages/dsh-plugin/src/host/atlas.ts"]);
    assert.equal(partial?.postEditClean, false);

    // Covering the last one empties the set and derives postEditClean = true.
    ledger.recordCheck(SESSION_KEY, {
      paths: ["packages/dsh-plugin/src/host/atlas.ts"],
      workspacePath: fixture.root,
    });
    const cleared = readRow(fixture, SESSION_KEY);
    assert.deepEqual(cleared?.pendingEditPaths, []);
    assert.equal(cleared?.postEditClean, true);
    assert.deepEqual(
      new SessionGuardrailLedger({ coverageStore: makeStore(fixture) }).pendingGovernedEdits(
        SESSION_KEY,
      ),
      [],
      "a restarted Host must not resurrect a cleared pending edit",
    );
  });

  it("unions coveredPaths across checks instead of overwriting them", () => {
    const fixture = makeFixture();
    const ledger = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });

    ledger.recordCheck(SESSION_KEY, {
      paths: ["packages/dsh-plugin/src/host/runtime.ts"],
      workspacePath: fixture.root,
    });
    ledger.recordCheck(SESSION_KEY, {
      paths: ["packages/dsh-plugin/src/host/service/nodes.ts"],
      workspacePath: fixture.root,
    });

    const row = readRow(fixture, SESSION_KEY);
    assert.deepEqual(row?.coveredPaths, [
      "packages/dsh-plugin/src/host/runtime.ts",
      "packages/dsh-plugin/src/host/service/nodes.ts",
    ]);

    // A restarted ledger re-derives scope coverage from the persisted paths alone.
    const restarted = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });
    assert.equal(
      restarted.isNodeCovered(SESSION_KEY, {
        id: "landmine-host",
        scopes: ["path:packages/dsh-plugin/src/host/**"],
      }),
      true,
    );
  });

  it("persists inspected node ids so a restart never re-asks for node_read coverage", () => {
    const fixture = makeFixture();
    const ledger = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });

    ledger.recordInspectedNode(SESSION_KEY, "D012-host-neutral-multi-workspace-boundaries");
    const row = readRow(fixture, SESSION_KEY);
    assert.deepEqual(row?.inspectedNodeIds, ["D012-host-neutral-multi-workspace-boundaries"]);

    const restarted = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });
    assert.equal(
      restarted.isNodeCovered(SESSION_KEY, {
        id: "D012-host-neutral-multi-workspace-boundaries",
        scopes: ["domain:wizos"],
      }),
      true,
    );
  });

  it("keeps the Two-Horizon rule read sticky against a later coverage upsert", () => {
    const fixture = makeFixture();
    const ledger = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });

    assert.equal(ledger.hasPromptedTwoHorizon(SESSION_KEY), false);
    ledger.markTwoHorizonPrompted(SESSION_KEY);
    assert.equal(readRow(fixture, SESSION_KEY)?.horizonRuleRead, true);
    assert.equal(
      new SessionGuardrailLedger({ coverageStore: makeStore(fixture) }).hasPromptedTwoHorizon(
        SESSION_KEY,
      ),
      true,
      "a restarted Host must never re-ask the D009 prompt",
    );

    // A subsequent coverage write that omits the flag cannot revoke it.
    ledger.recordCheck(SESSION_KEY, {
      paths: ["packages/dsh-plugin/src/host/runtime.ts"],
      workspacePath: fixture.root,
    });
    assert.equal(readRow(fixture, SESSION_KEY)?.horizonRuleRead, true);
  });

  it("creates no coverage row for read-only probes and only writes on a real mutation", () => {
    const fixture = makeFixture();
    const ledger = new SessionGuardrailLedger({ coverageStore: makeStore(fixture) });

    assert.equal(ledger.isNodeCovered(SESSION_KEY, { id: "landmine-y", scopes: [] }), false);
    assert.deepEqual(ledger.pendingGovernedEdits(SESSION_KEY), []);
    assert.equal(ledger.hasPromptedTwoHorizon(SESSION_KEY), false);
    assert.equal(readRow(fixture, SESSION_KEY), null);

    ledger.markTwoHorizonPrompted(SESSION_KEY);
    assert.ok(readRow(fixture, SESSION_KEY));
  });

  it("degrades to a silent no-op store for a directory that is not a vault", () => {
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-no-vault-"));
    cleanups.push(() => {
      fs.rmSync(plainDir, { recursive: true, force: true });
    });

    const store = createWorkspaceSessionCoverageStore(plainDir);
    cleanups.push(() => {
      store.close();
    });
    assert.equal(store.readCoverage(SESSION_KEY), null);
    store.writeCoverage(SESSION_KEY, { coveredPaths: ["a.ts"] });
    assert.deepEqual(fs.readdirSync(plainDir), [], "no sidecar may be created for a non-vault");

    // The ledger still works in memory; only durability is unavailable.
    const ledger = new SessionGuardrailLedger({ coverageStore: store });
    ledger.recordInspectedNode(SESSION_KEY, "landmine-z");
    assert.equal(ledger.isNodeCovered(SESSION_KEY, { id: "landmine-z", scopes: [] }), true);
  });

  it("tolerates a hostile coverage store without breaking the gate", () => {
    const hostile = {
      readCoverage(): never {
        throw new Error("boom");
      },
      writeCoverage(): never {
        throw new Error("boom");
      },
      close(): void {
        throw new Error("boom");
      },
    };
    const ledger = new SessionGuardrailLedger({ coverageStore: hostile });

    assert.equal(ledger.hasSession(SESSION_KEY), false);
    assert.equal(ledger.recordInspectedNode(SESSION_KEY, "landmine-hostile"), true);
    assert.equal(ledger.isNodeCovered(SESSION_KEY, { id: "landmine-hostile", scopes: [] }), true);
    ledger.recordCheck(SESSION_KEY, { paths: ["a.ts"] });
    ledger.markTwoHorizonPrompted(SESSION_KEY);
    assert.equal(ledger.hasPromptedTwoHorizon(SESSION_KEY), true);
    assert.deepEqual(ledger.pendingGovernedEdits(SESSION_KEY), []);
  });
});
