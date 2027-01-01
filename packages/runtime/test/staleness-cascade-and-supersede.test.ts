/**
 * Sprint 21 `WOS-225` / `WOS-219` Contracts A & B + `wikiwiz_capture` backup-push queue tests:
 *
 * - Fixture 1: `supersede-node` full E2E (automatic `status: superseded` flip, 1-hop
 *   `needs_review: true` cascade, `D018`/`D019` Undo receipts + `changesUndo`, immediate
 *   `TOMBSTONE` in `wikiwiz_search` & `wikiwiz_check`, immediate `graph_impact` anomalies).
 * - Fixture 2: Material vs. non-material upstream edits in `atlas.saveNode` and `proposals.review`
 *   (typo/cosmetic = 0 downstream writes; invariant/scope/heading/multi-line body edit = 1-hop
 *   `needs_review: true` with 2nd-hop untouched on disk; direct Atlas `links.supersedes` save).
 * - Fixture 3: `D012` foreign read-only vault isolation + edge cases (self, missing,
 *   already-superseded/archived) + `D016`/`WOS-114` exploratory archival regression.
 * - Fixture 4: `wikiwiz_capture` backup-push `QuietBackgroundCommitQueue` `onFlush` firing for both
 *   Tier-2 auto-saves and captured `exploratory` working notes via `createWikiWizHostService`.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { openRecentChangesStore } from "@wikiwiz/core";
import type { VaultSnapshot } from "@wikiwiz/core";

import { captureKnowledge } from "../src/capture.js";
import { QuietBackgroundCommitQueue } from "../src/git-sync.js";
import { openWorkspaceRuntime } from "../src/index.js";
import { saveAtlasNode } from "../src/service/atlas.js";
import { graphImpact } from "../src/service/graph.js";
import { createWikiWizHostService } from "../src/service/index.js";
import {
  reviewProposal,
  submitProposal,
} from "../src/service/proposals.js";
import { changesUndo } from "../src/service/recent-changes.js";
import { createWikiWizCheckTool } from "../src/tools/check.js";
import { createWikiWizSearchTool } from "../src/tools/search.js";

function createTempVault(
  nodes: Readonly<Record<string, string>>,
  options: {
    readonly workspaceId?: string;
    readonly workspaceName?: string;
    readonly extraConfigLines?: readonly string[];
    readonly storageConfigLines?: readonly string[];
    readonly parentVault?: string;
  } = {},
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-wos225-"));
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  const lines = [
    "schema_version: 0.1.0",
    "workspace:",
    `  id: ${options.workspaceId ?? "wos225-test"}`,
    `  name: ${options.workspaceName ?? "WOS-225 Test"}`,
    "  role: product-workspace",
    "  nodes_dir: wiki",
    "storage:",
    "  canonical_ref: refs/heads/main",
    "  derived_index: .wikiwiz/index.sqlite",
    "  staging_store: .wikiwiz/staging.sqlite",
    "  telemetry_store: .wikiwiz/telemetry.sqlite",
    ...(options.storageConfigLines ?? []),
    "ontology:",
    "  packs:",
    "    - wizos-core-v1",
    "model_tiers:",
    "  frontier:",
    "    posture: Frontier",
    "  economy:",
    "    posture: Economy",
    ...(options.parentVault !== undefined
      ? ["federation:", `  parent_vault: ${options.parentVault}`]
      : []),
    ...(options.extraConfigLines ?? []),
  ];
  fs.writeFileSync(path.join(dir, ".wikiwiz", "config.yaml"), `${lines.join("\n")}\n`, "utf8");
  for (const [relPath, content] of Object.entries(nodes)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  return dir;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "WOS225 Test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "wos225@wikiwiz.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
}

function makeToolContext(workspacePath: string) {
  return {
    workspacePath,
    sessionId: "test-session",
    producerId: "test-agent",
    modelTier: "economy" as const,
  };
}

function buildSnapshotWithForeignNodes(
  base: VaultSnapshot,
  foreignNodes: readonly VaultSnapshot["nodes"][number][],
): VaultSnapshot {
  return {
    ...base,
    nodes: [...base.nodes, ...foreignNodes],
  };
}

describe("WOS-225 Contracts A & B + capture backup push", () => {
  it("Fixture 1: supersede-node flips target to superseded, cascades needs_review: true 1-hop, supports Undo, and emits immediate tombstones & graph anomalies", async () => {
    const oldAuthMd = [
      "---",
      "id: D010-old-auth",
      "type: decision",
      "status: ratified-decision",
      "owners: [team]",
      "scopes:",
      "  - path:src/auth/**",
      "links:",
      "  constrains:",
      "    - playbook-auth-ops",
      "---",
      "",
      "# D010: Old Auth Flow",
      "",
      "Legacy session cookie auth rule kept verbatim in body.",
      "",
    ].join("\n");

    const dir = createTempVault({
      "wiki/decisions/D010-old-auth.md": oldAuthMd,
      "wiki/specs/spec-auth-flow.md": [
        "---",
        "id: spec-auth-flow",
        "type: spec",
        "status: active-truth",
        "owners: [team]",
        "scopes:",
        "  - path:src/auth/**",
        "links:",
        "  derives-from:",
        "    - D010-old-auth",
        "---",
        "",
        "# Auth Flow Spec",
        "",
        "Implements session authentication.",
        "",
      ].join("\n"),
      "wiki/playbooks/playbook-auth-ops.md": [
        "---",
        "id: playbook-auth-ops",
        "type: playbook",
        "status: active-truth",
        "owners: [team]",
        "scopes:",
        "  - path:src/auth/**",
        "---",
        "",
        "# Auth Ops Playbook",
        "",
        "Rotation steps for auth sessions.",
        "",
      ].join("\n"),
      "wiki/specs/spec-already-flagged.md": [
        "---",
        "id: spec-already-flagged",
        "type: spec",
        "status: active-truth",
        "needs_review: true",
        "owners: [team]",
        "scopes:",
        "  - path:src/auth/**",
        "links:",
        "  derives-from:",
        "    - D010-old-auth",
        "---",
        "",
        "# Already Flagged Spec",
        "",
        "Must not be re-flagged or receive a duplicate receipt.",
        "",
      ].join("\n"),
    });

    const runtime = openWorkspaceRuntime({ workspacePath: dir, mode: "worktree" });
    const recentChangesStore = openRecentChangesStore(path.join(dir, ".wikiwiz", "staging.sqlite"));
    try {
      const staged = submitProposal(runtime, {
        submission: {
          operation: "supersede-node",
          targetNodeId: "D020-new-auth",
          supersedesNodeId: "D010-old-auth",
          candidateNodeType: "decision",
          candidateEpistemicStatus: "ratified-decision",
          targetRelativePath: "wiki/decisions/D020-new-auth.md",
          proposedMarkdown: [
            "---",
            "id: D020-new-auth",
            "type: decision",
            "status: ratified-decision",
            "owners: [team]",
            "scopes:",
            "  - path:src/auth/**",
            "links:",
            "  supersedes:",
            "    - D010-old-auth",
            "---",
            "",
            "# D020: New Token Auth Flow",
            "",
            "Use short-lived signed bearer tokens for API authentication.",
            "",
          ].join("\n"),
          rationale: "Supersede legacy cookie auth with signed bearer tokens.",
          producerId: "agent-frontier",
          modelTier: "frontier",
          scopes: ["path:src/auth/**"],
          provenanceRefs: [{ uri: "wiki://D010-old-auth", kind: "wiki-node" }],
        },
      });

      const reviewed = reviewProposal(
        runtime,
        {
          review: {
            proposalId: staged.proposal.proposalId,
            decision: "accept",
            reviewer: "john",
          },
        },
        undefined,
        { recentChangesStore },
      );

      assert.deepEqual(reviewed.supersededNodeIds, ["D010-old-auth"]);
      assert.deepEqual(reviewed.flaggedStaleNodeIds, ["playbook-auth-ops", "spec-auth-flow"]);

      const oldAuthDisk = fs.readFileSync(path.join(dir, "wiki/decisions/D010-old-auth.md"), "utf8");
      assert.match(oldAuthDisk, /^status: superseded$/mu);
      assert.doesNotMatch(oldAuthDisk, /^updated:/mu);
      assert.ok(oldAuthDisk.includes("Legacy session cookie auth rule kept verbatim in body."));

      const specDisk = fs.readFileSync(path.join(dir, "wiki/specs/spec-auth-flow.md"), "utf8");
      const playbookDisk = fs.readFileSync(path.join(dir, "wiki/playbooks/playbook-auth-ops.md"), "utf8");
      assert.match(specDisk, /^needs_review: true$/mu);
      assert.match(playbookDisk, /^needs_review: true$/mu);
      assert.doesNotMatch(specDisk, /needs_review: "true"/u);
      assert.doesNotMatch(playbookDisk, /needs_review: "true"/u);

      // Verify durable `recent_changes` receipts (with no duplicate for `spec-already-flagged`).
      const receipts = recentChangesStore.listChanges({ limit: 20 });
      const receiptNodeIds = receipts.map((r) => r.nodeId);
      assert.ok(receiptNodeIds.includes("D020-new-auth"));
      assert.ok(receiptNodeIds.includes("D010-old-auth"));
      assert.ok(receiptNodeIds.includes("spec-auth-flow"));
      assert.ok(receiptNodeIds.includes("playbook-auth-ops"));
      assert.equal(receiptNodeIds.includes("spec-already-flagged"), false);

      const oldAuthReceipt = receipts.find((r) => r.nodeId === "D010-old-auth");
      assert.equal(oldAuthReceipt?.beforeMarkdown, oldAuthMd);
      assert.equal(oldAuthReceipt?.summary, 'Marked "D010: Old Auth Flow" as superseded by "D020: New Token Auth Flow"');

      const specReceipt = receipts.find((r) => r.nodeId === "spec-auth-flow");
      assert.equal(
        specReceipt?.summary,
        'Flagged "Auth Flow Spec" for review after upstream "D010: Old Auth Flow" was superseded',
      );

      // Immediate `wikiwiz_search`, `wikiwiz_check`, and `graph_impact` visibility.
      const toolDeps = {
        openRuntime: (wp: string) => openWorkspaceRuntime({ workspacePath: wp, mode: "worktree" }),
      };
      const searchTool = createWikiWizSearchTool(toolDeps);
      const searchOut = (
        await searchTool.execute(
          { query: "Old Auth Flow", workspace_path: dir },
          makeToolContext(dir),
        )
      ).value;
      assert.equal(
        searchOut.hits.some((h) => h.nodeId === "D010-old-auth"),
        false,
      );
      assert.ok(
        searchOut.tombstones?.some((t) =>
          t.notice.includes("TOMBSTONE: D010-old-auth is superseded by D020-new-auth"),
        ),
      );

      const checkTool = createWikiWizCheckTool(toolDeps);
      const checkOut = (
        await checkTool.execute(
          {
            paths: ["src/auth/login.ts"],
            plan_summary: "Update auth login handler",
            workspace_path: dir,
          },
          makeToolContext(dir),
        )
      ).value;
      assert.equal(
        checkOut.constraints.some((c) => c.nodeId === "D010-old-auth"),
        false,
      );
      assert.ok(
        checkOut.tombstones.some((line) =>
          line.includes("TOMBSTONE: D010-old-auth is superseded by D020-new-auth"),
        ),
      );

      const impact = graphImpact(runtime, { workspacePath: dir, focalNodeId: "D010-old-auth" });
      assert.ok(
        impact.anomalies.supersededTombstones.some(
          (t) => t.supersededNodeId === "D010-old-auth" && t.supersedingNodeId === "D020-new-auth",
        ),
      );
      assert.ok(
        impact.anomalies.stalenessCascades.some(
          (c) => c.upstreamNodeId === "D010-old-auth" && c.upstreamReason === "superseded",
        ),
      );
      const specNode = impact.nodes.find((n) => n.id === "spec-auth-flow");
      const playbookNode = impact.nodes.find((n) => n.id === "playbook-auth-ops");
      assert.equal(specNode?.needsReview, true);
      assert.equal(playbookNode?.needsReview, true);

      // Calling `changesUndo` on `D010-old-auth`'s receipt restores `status: ratified-decision`.
      const undoRes = changesUndo(
        runtime,
        { workspacePath: dir, changeId: oldAuthReceipt!.changeId },
      );
      assert.equal(undoRes.undone, true);
      const restoredOldAuth = fs.readFileSync(path.join(dir, "wiki/decisions/D010-old-auth.md"), "utf8");
      assert.match(restoredOldAuth, /^status: ratified-decision$/mu);
    } finally {
      recentChangesStore.close();
      runtime.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Fixture 2: distinguishes typo/cosmetic edits (0 cascade) from material edits (1-hop only) and direct Atlas supersedes", () => {
    const d010Initial = [
      "---",
      "id: D010-cache",
      "type: decision",
      "status: ratified-decision",
      "nav_title: Cache Policy",
      "owners: [team]",
      "scopes:",
      "  - domain:cache",
      "invariants:",
      "  max_ttl_seconds: 300",
      "---",
      "",
      "# D010: Cache Policy",
      "",
      "Entries are ratifed for five minutes across every read endpoint in production.",
      "",
    ].join("\n");

    const dir = createTempVault({
      "wiki/decisions/D010-cache.md": d010Initial,
      "wiki/vision/vision-main.md": [
        "---",
        "id: vision-main",
        "type: vision",
        "status: active-truth",
        "owners: [team]",
        "scopes:",
        "  - domain:product",
        "---",
        "",
        "# Product Vision",
        "",
        "Keep every developer workflow local-first and fast.",
        "",
      ].join("\n"),
      "wiki/principles/principle-calm.md": [
        "---",
        "id: principle-calm",
        "type: principle",
        "status: active-truth",
        "owners: [team]",
        "scopes:",
        "  - domain:ux",
        "---",
        "",
        "# Calm UX Principle",
        "",
        "Minimize chrome and never nag with redundant controls.",
        "",
      ].join("\n"),
      "wiki/specs/spec-cache.md": [
        "---",
        "id: spec-cache",
        "type: spec",
        "status: active-truth",
        "owners: [team]",
        "scopes:",
        "  - domain:cache",
        "links:",
        "  derives-from:",
        "    - D010-cache",
        "---",
        "",
        "# Cache Spec",
        "",
        "1st-hop spec deriving from D010-cache.",
        "",
      ].join("\n"),
      "wiki/architecture/arch-cache.md": [
        "---",
        "id: arch-cache",
        "type: architecture",
        "status: active-truth",
        "owners: [team]",
        "scopes:",
        "  - domain:cache",
        "links:",
        "  derives-from:",
        "    - D010-cache",
        "---",
        "",
        "# Cache Architecture",
        "",
        "1st-hop architecture deriving from D010-cache.",
        "",
      ].join("\n"),
      "wiki/playbooks/playbook-second-hop.md": [
        "---",
        "id: playbook-second-hop",
        "type: playbook",
        "status: active-truth",
        "owners: [team]",
        "scopes:",
        "  - domain:cache",
        "links:",
        "  derives-from:",
        "    - spec-cache",
        "---",
        "",
        "# Second Hop Playbook",
        "",
        "Derives from spec-cache (2nd hop from D010-cache); must NOT be mutated on disk.",
        "",
      ].join("\n"),
      "wiki/specs/spec-vision.md": [
        "---",
        "id: spec-vision",
        "type: spec",
        "status: active-truth",
        "owners: [team]",
        "links:",
        "  derives-from:",
        "    - vision-main",
        "---",
        "",
        "# Vision Spec",
        "",
        "Derives from vision-main.",
        "",
      ].join("\n"),
      "wiki/playbooks/playbook-calm.md": [
        "---",
        "id: playbook-calm",
        "type: playbook",
        "status: active-truth",
        "owners: [team]",
        "links:",
        "  derives-from:",
        "    - principle-calm",
        "---",
        "",
        "# Calm Playbook",
        "",
        "Derives from principle-calm.",
        "",
      ].join("\n"),
    });

    const runtime = openWorkspaceRuntime({ workspacePath: dir, mode: "worktree" });
    const recentChangesStore = openRecentChangesStore(path.join(dir, ".wikiwiz", "staging.sqlite"));
    try {
      // 1) Typo-only + cosmetic nav_title edit via `atlas.saveNode` -> ZERO cascade.
      const typoMd = d010Initial
        .replace("nav_title: Cache Policy", "nav_title: Cache Policy v1")
        .replace("ratifed", "ratified");
      const typoRes = saveAtlasNode(runtime, {
        mode: "auto-governed",
        nodeId: "D010-cache",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D010-cache.md",
        rawMarkdown: typoMd,
      });
      assert.equal(typoRes.outcome, "saved-direct");
      assert.equal(typoRes.flaggedStaleNodeIds, undefined);
      assert.doesNotMatch(
        fs.readFileSync(path.join(dir, "wiki/specs/spec-cache.md"), "utf8"),
        /needs_review/u,
      );
      assert.doesNotMatch(
        fs.readFileSync(path.join(dir, "wiki/architecture/arch-cache.md"), "utf8"),
        /needs_review/u,
      );
      assert.equal(
        recentChangesStore.listChanges({ limit: 20 }).filter((r) => r.nodeId === "spec-cache").length,
        0,
      );

      // 2) Material invariant edit on `D010-cache` -> flags 1-hop `arch-cache` & `spec-cache` ONLY.
      const invariantMd = typoMd.replace("max_ttl_seconds: 300", "max_ttl_seconds: 60");
      const matRes = saveAtlasNode(runtime, {
        mode: "auto-governed",
        nodeId: "D010-cache",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D010-cache.md",
        rawMarkdown: invariantMd,
      });
      assert.equal(matRes.outcome, "saved-direct");
      assert.deepEqual(matRes.flaggedStaleNodeIds, ["arch-cache", "spec-cache"]);
      assert.match(
        fs.readFileSync(path.join(dir, "wiki/specs/spec-cache.md"), "utf8"),
        /^needs_review: true$/mu,
      );
      assert.match(
        fs.readFileSync(path.join(dir, "wiki/architecture/arch-cache.md"), "utf8"),
        /^needs_review: true$/mu,
      );
      // 2nd-hop doc untouched on disk.
      assert.doesNotMatch(
        fs.readFileSync(path.join(dir, "wiki/playbooks/playbook-second-hop.md"), "utf8"),
        /needs_review/u,
      );

      // `graph_impact` immediately surfaces `needsReview: true` on 1st-hop and `stalenessCascades` on 2nd-hop.
      const impact = graphImpact(runtime, { workspacePath: dir, focalNodeId: "spec-cache" });
      assert.equal(impact.nodes.find((n) => n.id === "spec-cache")?.needsReview, true);
      assert.ok(
        impact.anomalies.stalenessCascades.some(
          (c) =>
            c.upstreamNodeId === "spec-cache" &&
            c.impactedNodeIds.includes("playbook-second-hop"),
        ),
      );

      // 3) Material edit on `vision` (`active-truth`) via `proposals.review`.
      const visionNode = runtime.prepare().snapshot.nodes.find((n) => n.id === "vision-main")!;
      const stagedVision = submitProposal(runtime, {
        submission: {
          operation: "patch-node",
          targetNodeId: "vision-main",
          candidateNodeType: "vision",
          candidateEpistemicStatus: "active-truth",
          targetRelativePath: "wiki/vision/vision-main.md",
          baseContentSha256: visionNode.provenance.contentSha256,
          proposedMarkdown: visionNode.rawMarkdown.replace(
            "Keep every developer workflow local-first and fast.",
            "## Updated Direction\n\nSupport both local-first and federated cloud workflows.",
          ),
          rationale: "Update vision heading and body.",
          producerId: "agent",
          modelTier: "frontier",
          provenanceRefs: [],
        },
      });
      const reviewedVision = reviewProposal(
        runtime,
        { review: { proposalId: stagedVision.proposal.proposalId, decision: "accept", reviewer: "john" } },
        undefined,
        { recentChangesStore },
      );
      assert.deepEqual(reviewedVision.flaggedStaleNodeIds, ["spec-vision"]);

      // 4) Material scope edit on `principle` (`active-truth`) via `atlas.saveNode`.
      const principleNode = runtime.prepare().snapshot.nodes.find((n) => n.id === "principle-calm")!;
      const principleRes = saveAtlasNode(runtime, {
        mode: "auto-governed",
        nodeId: "principle-calm",
        candidateNodeType: "principle",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: "wiki/principles/principle-calm.md",
        rawMarkdown: principleNode.rawMarkdown.replace(
          "  - domain:ux",
          "  - domain:ux\n  - domain:onboarding",
        ),
      });
      assert.equal(principleRes.outcome, "saved-direct");
      assert.deepEqual(principleRes.flaggedStaleNodeIds, ["playbook-calm"]);

      // 5) Direct Atlas save of a local `ratified-decision` carrying `links.supersedes: [D010-cache]`.
      const d020Res = saveAtlasNode(runtime, {
        mode: "auto-governed",
        nodeId: "D020-cache-v2",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D020-cache-v2.md",
        rawMarkdown: [
          "---",
          "id: D020-cache-v2",
          "type: decision",
          "status: ratified-decision",
          "owners: [team]",
          "scopes:",
          "  - domain:cache",
          "links:",
          "  supersedes:",
          "    - D010-cache",
          "---",
          "",
          "# D020: Cache Policy v2",
          "",
          "Replaces D010-cache with per-tenant cache partitioning.",
          "",
        ].join("\n"),
      });
      assert.equal(d020Res.outcome, "saved-direct");
      assert.deepEqual(d020Res.supersededNodeIds, ["D010-cache"]);
      assert.match(
        fs.readFileSync(path.join(dir, "wiki/decisions/D010-cache.md"), "utf8"),
        /^status: superseded$/mu,
      );
    } finally {
      recentChangesStore.close();
      runtime.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Fixture 3: isolates D012 foreign read-only vaults, skips self/missing/retired targets, and preserves D016 exploratory archival", () => {
    const parentDir = createTempVault(
      {
        "wiki/decisions/D001-parent.md": [
          "---",
          "id: D001-parent",
          "type: decision",
          "status: ratified-decision",
          "owners: [org]",
          "scopes:",
          "  - domain:org",
          "---",
          "",
          "# D001: Parent Decision",
          "",
          "Read-only inherited parent ruling.",
          "",
        ].join("\n"),
        "wiki/specs/spec-parent.md": [
          "---",
          "id: spec-parent",
          "type: spec",
          "status: active-truth",
          "owners: [org]",
          "links:",
          "  derives-from:",
          "    - D001-parent",
          "---",
          "",
          "# Parent Spec",
          "",
          "Read-only inherited spec.",
          "",
        ].join("\n"),
      },
      { workspaceId: "parent-org", workspaceName: "Parent Org" },
    );

    const childDir = createTempVault(
      {
        "wiki/decisions/D010-already-superseded.md": [
          "---",
          "id: D010-already-superseded",
          "type: decision",
          "status: superseded",
          "owners: [team]",
          "---",
          "",
          "# Already Superseded",
          "",
          "Should be skipped.",
          "",
        ].join("\n"),
        "wiki/decisions/D011-already-archived.md": [
          "---",
          "id: D011-already-archived",
          "type: decision",
          "status: archived",
          "owners: [team]",
          "---",
          "",
          "# Already Archived",
          "",
          "Should be skipped.",
          "",
        ].join("\n"),
        "wiki/notes/note-exploratory.md": [
          "---",
          "id: note-exploratory",
          "type: note",
          "status: exploratory",
          "owners: [team]",
          "---",
          "",
          "# Exploratory Working Note",
          "",
          "Must archive (`status: archived`), never flip to `superseded`.",
          "",
        ].join("\n"),
      },
      { workspaceId: "child-app", workspaceName: "Child App" },
    );

    const parentRuntime = openWorkspaceRuntime({ workspacePath: parentDir, mode: "worktree" });
    const childRuntime = openWorkspaceRuntime({ workspacePath: childDir, mode: "worktree" });
    try {
      const parentSnapshot = parentRuntime.prepare().snapshot;
      const inheritedNodes = parentSnapshot.nodes.map((node) => ({
        ...node,
        provenance: {
          ...node.provenance,
          inherited: true,
          originKind: "inherited-parent" as const,
          originWorkspaceId: "parent-org",
        },
      }));

      // Wrap `childRuntime.prepare` so the snapshot exposes the read-only inherited nodes.
      const basePrepare = childRuntime.prepare.bind(childRuntime);
      const wrappedRuntime = {
        ...childRuntime,
        prepare(signal?: AbortSignal) {
          const p = basePrepare(signal);
          return {
            ...p,
            snapshot: buildSnapshotWithForeignNodes(p.snapshot, inheritedNodes),
          };
        },
      };

      const staged = submitProposal(wrappedRuntime, {
        submission: {
          operation: "supersede-node",
          targetNodeId: "D099-local",
          supersedesNodeId: "note-exploratory",
          candidateNodeType: "decision",
          candidateEpistemicStatus: "ratified-decision",
          targetRelativePath: "wiki/decisions/D099-local.md",
          proposedMarkdown: [
            "---",
            "id: D099-local",
            "type: decision",
            "status: ratified-decision",
            "owners: [team]",
            "links:",
            "  supersedes:",
            "    - D099-local",
            "    - missing-node-id",
            "    - D001-parent",
            "    - D010-already-superseded",
            "    - D011-already-archived",
            "    - note-exploratory",
            "---",
            "",
            "# D099: Local Replacement",
            "",
            "Exercises all 5 Contract A target guards.",
            "",
          ].join("\n"),
          rationale: "Guard verification.",
          producerId: "agent",
          modelTier: "frontier",
          provenanceRefs: [],
        },
      });

      const reviewed = reviewProposal(wrappedRuntime, {
        review: {
          proposalId: staged.proposal.proposalId,
          decision: "accept",
          reviewer: "john",
        },
      });

      assert.equal(reviewed.supersededNodeIds, undefined);
      assert.equal(reviewed.flaggedStaleNodeIds, undefined);

      // Foreign parent vault is completely untouched on disk.
      assert.match(
        fs.readFileSync(path.join(parentDir, "wiki/decisions/D001-parent.md"), "utf8"),
        /^status: ratified-decision$/mu,
      );
      assert.doesNotMatch(
        fs.readFileSync(path.join(parentDir, "wiki/specs/spec-parent.md"), "utf8"),
        /needs_review/u,
      );

      // Already-retired targets stay untouched.
      assert.match(
        fs.readFileSync(path.join(childDir, "wiki/decisions/D010-already-superseded.md"), "utf8"),
        /^status: superseded$/mu,
      );
      assert.match(
        fs.readFileSync(path.join(childDir, "wiki/decisions/D011-already-archived.md"), "utf8"),
        /^status: archived$/mu,
      );

      // `D016`/`WOS-114`: exploratory note is archived, never superseded.
      assert.match(
        fs.readFileSync(path.join(childDir, "wiki/notes/note-exploratory.md"), "utf8"),
        /^status: archived$/mu,
      );
    } finally {
      parentRuntime.close();
      childRuntime.close();
      fs.rmSync(parentDir, { recursive: true, force: true });
      fs.rmSync(childDir, { recursive: true, force: true });
    }
  });

  it("Fixture 4: createWikiWizHostService wires wikiwiz_capture onto the backup-push QuietBackgroundCommitQueue for both Tier-2 auto-saves and exploratory working notes", () => {
    const dir = createTempVault(
      {
        "wiki/env-facts/env-capture.md": [
          "---",
          "id: env-capture",
          "type: env-fact",
          "status: active-truth",
          "owners: [team]",
          "scopes:",
          "  - domain:capture",
          "---",
          "",
          "# Capture Env Fact",
          "",
          "Original capture env fact content.",
          "",
        ].join("\n"),
      },
      {
        workspaceId: "capture-queue-test",
        workspaceName: "Capture Queue Test",
        storageConfigLines: [
          "  mode: in-repo",
          "  in_repo_history_mode: auto-background",
        ],
      },
    );
    initGitRepo(dir);

    const flushedPaths: string[] = [];
    const customQueue = new QuietBackgroundCommitQueue({
      quietWindowMs: 60_000,
      onFlush: (vaultPath, result) => {
        flushedPaths.push(`${vaultPath}:${result.committed}`);
      },
    });

    const handle = createWikiWizHostService({
      defaultWorkspacePath: dir,
      backgroundCommitQueue: customQueue,
    });
    const runtime = openWorkspaceRuntime({ workspacePath: dir, mode: "worktree" });
    const recentChangesStore = openRecentChangesStore(path.join(dir, ".wikiwiz", "staging.sqlite"));
    try {
      // 1) Tier-2 auto-saved capture (hands-off preset) triggers customQueue.onFlush.
      const autoSaved = captureKnowledge(
        runtime,
        {
          title: "Add retry note",
          summary: "Document bounded retry backoff for capture queue flushes.",
          kind: "working-note",
          targetNodeId: "env-capture",
        },
        undefined,
        undefined,
        undefined,
        {
          recentChangesStore,
          approvalSettings: {
            preset: "hands-off",
            categoryOverrides: {
              housekeeping: "auto-save",
              "factual-operational": "auto-save",
              "core-governance": "inbox",
              "user-directed-chat": "auto-save",
            },
          },
        },
      );
      assert.equal(autoSaved.routingTier, "auto-saved");
      customQueue.flush(dir);
      assert.ok(flushedPaths.length >= 1, "Expected Tier-2 auto-save to flush through service queue");

      const countAfterTier2 = flushedPaths.length;

      // 2) Captured exploratory working note (no targetNodeId) also triggers customQueue.onFlush.
      const exploratory = captureKnowledge(
        runtime,
        {
          title: "Observed queue batching detail",
          summary: "Working note confirming exploratory notes flush remote backups automatically.",
          kind: "working-note",
        },
        undefined,
        undefined,
        undefined,
        { recentChangesStore },
      );
      assert.equal(exploratory.outcome, "saved-exploratory-note");
      assert.equal(exploratory.routingTier, "scratch");
      customQueue.flush(dir);
      assert.ok(
        flushedPaths.length > countAfterTier2,
        "Expected captured exploratory working note to flush through service queue",
      );
    } finally {
      recentChangesStore.close();
      runtime.close();
      handle.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
