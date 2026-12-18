/**
 * Live dogfood suite for `context.compile` (`WOS-11`).
 *
 * This is the end-to-end oracle: it compiles a Context Pack from WikiWiz's own canonical
 * `refs/heads/main` graph (never the drifted working tree), checks the pack's Git provenance
 * against the real commit, verifies deterministic output, exercises the `telemetry.sqlite`
 * compile-event / context-miss receipts, and finally proves the `@wikiwiz/core` root barrel
 * exposes the public surface downstream tickets (`@wikiwiz/cli`, `wikiwiz-dsh-plugin`) need.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as core from "../index.js";
import { estimateTokens } from "../contracts/index.js";
import { openTelemetryStoreInMemory } from "../storage/index.js";
import { readVaultSnapshot } from "../git/index.js";
import { createContextCompiler } from "./index.js";
import { stablePack } from "./test-helpers.js";

function findWorkspaceRoot(): string {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (fs.existsSync(path.join(directory, "pnpm-workspace.yaml"))) {
      return directory;
    }
    const parent = path.dirname(directory);
    assert.notEqual(parent, directory, "could not locate repo root containing pnpm-workspace.yaml");
    directory = parent;
  }
}

const workspaceRoot = findWorkspaceRoot();
const dogfoodRoot: string | null = (() => {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(override, "wiki"))) {
    return override;
  }
  if (fs.existsSync(path.join(workspaceRoot, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(workspaceRoot, "wiki"))) {
    return workspaceRoot;
  }
  return null;
})();
const repoRoot = dogfoodRoot ?? "";
const DOGFOOD_SKIP = dogfoodRoot === null ? "private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)" : false;

function git(...args: readonly string[]): string {
  return execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
}

const liveCompiler = dogfoodRoot !== null ? createContextCompiler({ workspaceRoot: dogfoodRoot }) : null;

const LIVE_REQUEST = {
  scopes: ["domain:context-compiler"],
  audiencePosture: "builder",
  tokenBudget: 6000,
  queryText: "deterministic four stage context compilation",
} as const;

test("live dogfood: compile resolves refs/heads/main provenance and packs real wiki nodes", { skip: DOGFOOD_SKIP }, () => {
  const snapshot = readVaultSnapshot({ workspaceRoot: repoRoot });
  const pack = liveCompiler!.compile(LIVE_REQUEST);
  const mainSha = git("rev-parse", "refs/heads/main").trim();

  assert.equal(pack.packVersion, "1.0");
  assert.equal(pack.workspaceId, "wikiwiz");
  assert.equal(pack.sourceRef, "refs/heads/main");
  assert.equal(pack.commitSha, mainSha);
  assert.equal(pack.audiencePosture, "builder");
  assert.deepEqual(pack.requestedScopes, LIVE_REQUEST.scopes);

  const snapshotById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  assert.ok(pack.entries.length > 0, "live graph must produce authoritative context");
  for (const entry of [...pack.entries, ...pack.workspaceMap]) {
    const node = snapshotById.get(entry.nodeId);
    assert.ok(node !== undefined, `${entry.nodeId}: not a canonical wiki node`);
    // Provenance is derived from the snapshot, never hardcoded, so federated/inherited
    // nodes or a future parent vault do not make this suite stale.
    assert.equal(entry.workspaceId, node.provenance.workspaceId);
    assert.equal(entry.inherited, node.provenance.inherited);
    assert.equal(entry.relativePath, node.provenance.relativePath);
    assert.equal(entry.contentSha256, node.provenance.contentSha256);
  }
  // The compiler spec governing this ticket's own domain must be packed.
  assert.ok(
    pack.entries.some((entry) => entry.nodeId === "spec-context-compiler-and-metabolism"),
    "domain:context-compiler compile must include its governing spec",
  );
  // No superseded/archived node may ever survive into the live pack.
  for (const entry of [...pack.entries, ...pack.workspaceMap]) {
    assert.ok(entry.status !== "archived" && entry.status !== "superseded");
  }
  // Tombstones are derived dynamically: one per superseded node whose active successor is a
  // packed entry (a future wiki landing may legitimately add supersessions).
  const packedEntryIds = new Set(pack.entries.map((entry) => entry.nodeId));
  const expectedTombstonePairs = snapshot.nodes
    .filter((node) => node.status === "superseded")
    .flatMap((superseded) => {
      const successor = snapshot.nodes.find(
        (candidate) =>
          candidate.status !== "superseded" &&
          candidate.status !== "archived" &&
          (candidate.links.supersedes ?? []).includes(superseded.id) &&
          packedEntryIds.has(candidate.id),
      );
      return successor === undefined
        ? []
        : [{ superseded: superseded.id, successor: successor.id }];
    });
  assert.equal(pack.tombstones.length, expectedTombstonePairs.length);
  for (const tombstone of pack.tombstones) {
    assert.equal(
      tombstone.line,
      core.formatSupersessionTombstone(
        tombstone.supersededNodeId,
        tombstone.supersedingNodeId,
      ),
    );
    assert.equal(snapshotById.get(tombstone.supersededNodeId)?.status, "superseded");
  }

  // Strict budget holds on the real graph.
  assert.ok(pack.budget.tokensUsed <= LIVE_REQUEST.tokenBudget);
  assert.equal(
    estimateTokens(pack.renderedMarkdown) <= LIVE_REQUEST.tokenBudget,
    true,
  );
  assert.equal(
    pack.sections.reduce((total, section) => total + section.tokens, 0),
    pack.budget.tokensUsed,
  );
});

test("live dogfood: compile is deterministic across repeated runs", { skip: DOGFOOD_SKIP }, () => {
  const request = { ...LIVE_REQUEST, recordTelemetry: false } as const;
  const first = liveCompiler!.compile(request);
  const second = liveCompiler!.compile(request);
  assert.deepEqual(stablePack(second), stablePack(first));
});

test("live dogfood: telemetry records compile events and zero-governing context misses", { skip: DOGFOOD_SKIP }, () => {
  const telemetryStore = openTelemetryStoreInMemory();
  try {
    const compiler = createContextCompiler({
      workspaceRoot: repoRoot,
      telemetryStore,
    });

    const pack = compiler.compile(LIVE_REQUEST);
    assert.ok(pack.diagnostics.telemetryEventId !== undefined);
    let rows = telemetryStore.database
      .prepare("SELECT * FROM compile_events ORDER BY rowid ASC")
      .all() as ReadonlyArray<Record<string, unknown>>;
    assert.equal(rows.length, 1);
    const event = rows[0];
    assert.ok(event !== undefined);
    assert.equal(event.workspace_id, "wikiwiz");
    assert.equal(event.source_ref, "refs/heads/main");
    assert.equal(event.commit_sha, git("rev-parse", "refs/heads/main").trim());
    assert.equal(event.audience_posture, "builder");
    assert.equal(event.token_budget, LIVE_REQUEST.tokenBudget);
    assert.equal(event.tokens_used, pack.budget.tokensUsed);
    assert.equal(event.tombstone_count, 0);
    assert.equal(event.governing_hit_count, pack.diagnostics.governingHitCount);
    const included = JSON.parse(String(event.included_node_ids_json)) as readonly string[];
    for (const entry of pack.entries) {
      assert.ok(included.includes(entry.nodeId));
    }
    assert.equal(
      (
        telemetryStore.database
          .prepare("SELECT COUNT(*) AS count FROM context_misses")
          .get() as { count: number }
      ).count,
      0,
    );

    // An unmatched scope must record exactly one zero-governing-nodes context miss.
    const missPack = compiler.compile({
      scopes: ["path:Services/Billing/StripeWebhook.ts"],
      audiencePosture: "builder",
      tokenBudget: 4000,
    });
    assert.equal(missPack.diagnostics.contextMiss, true);
    assert.equal(missPack.diagnostics.contextMissReason, "zero-governing-nodes");
    assert.ok(missPack.diagnostics.telemetryEventId !== undefined);
    rows = telemetryStore.database
      .prepare("SELECT * FROM compile_events ORDER BY rowid ASC")
      .all() as ReadonlyArray<Record<string, unknown>>;
    assert.equal(rows.length, 2);
    const misses = telemetryStore.database
      .prepare("SELECT * FROM context_misses ORDER BY rowid ASC")
      .all() as ReadonlyArray<Record<string, unknown>>;
    assert.equal(misses.length, 1);
    const miss = misses[0];
    assert.ok(miss !== undefined);
    assert.equal(miss.reason, "zero-governing-nodes");
    assert.equal(miss.workspace_id, "wikiwiz");
    assert.equal(miss.compile_event_id, missPack.diagnostics.telemetryEventId);
    assert.deepEqual(JSON.parse(String(miss.requested_scopes_json)), [
      "path:Services/Billing/StripeWebhook.ts",
    ]);

    // A degenerate caller budget must not trip the v1 `CHECK (token_budget > 0)` constraint.
    const emptyPack = compiler.compile({
      scopes: ["domain:context-compiler"],
      audiencePosture: "builder",
      tokenBudget: 0,
    });
    assert.equal(emptyPack.budget.tokensUsed, 0);
    const emptyRow = telemetryStore.database
      .prepare("SELECT * FROM compile_events ORDER BY rowid DESC LIMIT 1")
      .get() as Record<string, unknown>;
    assert.equal(emptyRow.token_budget, 1);
    assert.equal(emptyRow.tokens_used, 0);
  } finally {
    telemetryStore.close();
  }
});

test("live dogfood: recordTelemetry:false suppresses every telemetry write", { skip: DOGFOOD_SKIP }, () => {
  const telemetryStore = openTelemetryStoreInMemory();
  try {
    const compiler = createContextCompiler({
      workspaceRoot: repoRoot,
      telemetryStore,
    });
    const pack = compiler.compile({ ...LIVE_REQUEST, recordTelemetry: false });
    assert.equal(pack.diagnostics.telemetryEventId, undefined);
    const count = (
      telemetryStore.database
        .prepare("SELECT COUNT(*) AS count FROM compile_events")
        .get() as { count: number }
    ).count;
    assert.equal(count, 0);
  } finally {
    telemetryStore.close();
  }
});

test("public barrel exposes the @wikiwiz/core surface downstream tickets consume", () => {
  assert.equal(typeof core.createContextCompiler, "function");
  assert.equal(typeof core.compileContext, "function");
  assert.equal(typeof core.estimateTokens, "function");
  assert.equal(typeof core.formatSupersessionTombstone, "function");
  assert.equal(core.TOKEN_ESTIMATOR_ID, "utf8-byte-ceil4-v1");
  assert.equal(core.DEFAULT_TOKEN_BUDGET, 6000);
  assert.equal(typeof core.readVaultSnapshot, "function");
  assert.equal(typeof core.parseWikiNode, "function");
  assert.equal(typeof core.computeContentSha256, "function");
  assert.equal(typeof core.createIndexStore, "function");
  assert.equal(typeof core.openTelemetryStore, "function");
  assert.equal(typeof core.evaluateEligibility, "function");
  assert.equal(typeof core.matchNodeScopes, "function");
  assert.equal(typeof core.renderContextPackMarkdown, "function");
  // The package's root entrypoint must resolve to the same barrel.
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(workspaceRoot, "packages", "core", "package.json"), "utf8"),
  ) as { main?: string; types?: string };
  assert.equal(packageJson.main, "./dist/index.js");
  assert.equal(packageJson.types, "./dist/index.d.ts");
});
