/**
 * End-to-end Sprint 18 (`WOS-191`) tests for:
 * - Descriptive `wikiwiz_capture` headings (never `## Captured working note`) + `baseMarkdown` &
 *   `ProposalAdditiveStructuredPatch` persistence.
 * - 3-way Markdown merger (`packages/runtime/src/merge.ts`): append/paragraph/bullet composition,
 *   frontmatter preservation (`nav_title`, `topic`, `scopes`, `links`), zero Git conflict markers,
 *   and deterministic `keepBothMarkdown`.
 * - `proposals.list` / `proposals.review` / `changes.undo` / `telemetry.catchUp` auto-rebase and
 *   atomic CAS merge review (`rebased`, `keep-both`, `manual-combine`, 409 on moved head).
 * - Harvester `canAutoRebase` preserving cleanly rebasable concurrent drafts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  DAILY_HARVESTER_PRODUCER_ID,
  createDailyHarvester,
  openRecentChangesStore,
  isProposalAdditiveStructuredPatch,
} from "@wikiwiz/core";
import {
  buildCapturedPatchMarkdown,
  captureKnowledge,
  deriveCaptureSectionHeading,
  openWorkspaceRuntime,
  threeWayMergeMarkdown,
} from "../src/index.js";
import { threeWayMergeMarkdownWithInput } from "../src/merge.js";
import { telemetryCatchUp } from "../src/service/catchup.js";
import {
  listProposals,
  reviewProposal,
  submitProposal,
  undoProposalChange,
} from "../src/service/proposals.js";

function makeTempWorkspace(): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos191-rebase-"));
  fs.mkdirSync(path.join(root, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(root, "wiki", "specs"), { recursive: true });
  fs.mkdirSync(path.join(root, "wiki", "decisions"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".wikiwiz", "config.yaml"),
    [
      "schema_version: '0.1.0'",
      "workspace:",
      "  id: wos191-test",
      "  name: WOS-191 Test",
      "  role: product-workspace",
      "  nodes_dir: wiki",
      "storage:",
      "  canonical_ref: refs/heads/main",
      "  derived_index: .wikiwiz/index.sqlite",
      "  staging_store: .wikiwiz/staging.sqlite",
      "  telemetry_store: .wikiwiz/telemetry.sqlite",
      "ontology:",
      "  packs: [wizos-core-v1]",
      "model_tiers:",
      "  frontier:",
      "    posture: Architecture and contradiction synthesis",
      "  economy:",
      "    posture: Spec-locked execution and harvesting",
      "",
    ].join("\n"),
    "utf8",
  );
  return {
    root,
    cleanup: () => {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

const BASE_SPEC = [
  "---",
  "id: spec-rate-limits",
  "type: spec",
  "status: active-truth",
  "nav_title: Rate Limits",
  "topic: api",
  "owners: [alice]",
  "scopes:",
  "  - domain:api",
  "---",
  "",
  "# Rate Limits",
  "",
  "## Overview",
  "",
  "Requests are throttled per API key.",
  "",
  "## Rules",
  "",
  "- Default burst is 100 requests per minute.",
  "",
].join("\n");

describe("WOS-191: 3-way Markdown merger", () => {
  it("composes independent append-only bullets and paragraphs under the same section with zero conflict markers", () => {
    const ours = BASE_SPEC.replace(
      "- Default burst is 100 requests per minute.",
      "- Default burst is 100 requests per minute.\n- Enterprise burst is 500 requests per minute.",
    );
    const theirs = BASE_SPEC.replace(
      "- Default burst is 100 requests per minute.",
      "- Default burst is 100 requests per minute.\n- Sandbox burst is 20 requests per minute.",
    );

    const result = threeWayMergeMarkdown(BASE_SPEC, ours, theirs);
    assert.equal(result.clean, true);
    assert.equal(result.frontmatterConflict, false);
    assert.equal(result.conflictingSections.length, 0);
    assert.ok(result.autoMergedSectionCount >= 1);
    assert.match(result.mergedMarkdown, /Enterprise burst is 500/);
    assert.match(result.mergedMarkdown, /Sandbox burst is 20/);
    assert.equal(result.mergedMarkdown.includes("<<<<<<<"), false);
    assert.equal(result.mergedMarkdown.includes("======="), false);
    assert.equal(result.mergedMarkdown.includes(">>>>>>>"), false);
  });

  it("preserves frontmatter changes (nav_title, topic, scopes) alongside disjoint prose edits", () => {
    const ours = BASE_SPEC
      .replace("nav_title: Rate Limits", "nav_title: API Rate Limits")
      .replace("topic: api", "topic: gateway")
      .replace("  - domain:api", "  - domain:api\n  - domain:gateway");
    const theirs = BASE_SPEC.replace(
      "Requests are throttled per API key.",
      "Requests are throttled per API key and tenant.",
    );

    const result = threeWayMergeMarkdown(BASE_SPEC, ours, theirs);
    assert.equal(result.clean, true);
    assert.match(result.mergedMarkdown, /nav_title: API Rate Limits/);
    assert.match(result.mergedMarkdown, /topic: gateway/);
    assert.match(result.mergedMarkdown, /domain:gateway/);
    assert.match(result.mergedMarkdown, /per API key and tenant/);
  });

  it("produces deterministic keepBothMarkdown with zero Git conflict markers on true overlap", () => {
    const ours = BASE_SPEC.replace(
      "Requests are throttled per API key.",
      "Requests are throttled per workspace token.",
    );
    const theirs = BASE_SPEC.replace(
      "Requests are throttled per API key.",
      "Requests are throttled per client IP address.",
    );

    const result = threeWayMergeMarkdownWithInput({
      baseMarkdown: BASE_SPEC,
      currentMarkdown: ours,
      proposedMarkdown: theirs,
    });
    assert.equal(result.clean, false);
    assert.equal(result.conflictingSections.length, 1);
    assert.ok(typeof result.keepBothMarkdown === "string");
    assert.match(result.keepBothMarkdown!, /per workspace token/);
    assert.match(result.keepBothMarkdown!, /per client IP address/);
    assert.equal(result.keepBothMarkdown!.includes("<<<<<<<"), false);
    assert.equal(result.keepBothMarkdown!.includes("======="), false);
    assert.equal(result.keepBothMarkdown!.includes(">>>>>>>"), false);
  });
});

describe("WOS-191: descriptive capture headings & additive structuredPatch", () => {
  it("uses descriptive ## <title> headings and falls back to ## Notes for generic titles", () => {
    assert.equal(deriveCaptureSectionHeading("Rate limit fallback"), "## Rate limit fallback");
    assert.equal(deriveCaptureSectionHeading("Working note"), "## Notes");
    assert.equal(deriveCaptureSectionHeading(""), "## Notes");
    assert.equal(deriveCaptureSectionHeading("Captured working note"), "## Notes");

    const patched1 = buildCapturedPatchMarkdown(BASE_SPEC, {
      title: "Rate limit fallback",
      summary: "Return Retry-After headers on HTTP 429.",
      kind: "working-note",
    });
    assert.match(patched1, /## Rate limit fallback/);
    assert.equal(patched1.includes("## Captured working note"), false);

    const patched2 = buildCapturedPatchMarkdown(patched1, {
      title: "Notes",
      summary: "First generic note.",
      kind: "working-note",
    });
    const patched3 = buildCapturedPatchMarkdown(patched2, {
      title: "",
      summary: "Second generic note.",
      kind: "working-note",
    });
    assert.equal((patched3.match(/^## Notes$/gmu) ?? []).length, 1);
    assert.match(patched3, /First generic note\./);
    assert.match(patched3, /Second generic note\./);
  });
});

describe("WOS-191: end-to-end auto-rebase, atomic CAS review & undo", () => {
  it("auto-rebases sibling wikiwiz_capture drafts, preserves both on approval, and undoes only Draft 2", () => {
    const ws = makeTempWorkspace();
    const specPath = path.join(ws.root, "wiki", "specs", "spec-rate-limits.md");
    fs.writeFileSync(specPath, BASE_SPEC, "utf8");
    const runtime = openWorkspaceRuntime({ workspacePath: ws.root, mode: "worktree" });
    const recentChangesStore = openRecentChangesStore(path.join(ws.root, ".wikiwiz", "staging.sqlite"));

    try {
      const cap1 = captureKnowledge(runtime, {
        title: "Retry-After header rule",
        summary: "Always emit Retry-After in seconds on HTTP 429 responses.",
        kind: "working-note",
        targetNodeId: "spec-rate-limits",
      });
      const cap2 = captureKnowledge(runtime, {
        title: "Internal health endpoint bypass",
        summary: "Exempt /healthz probes from API rate limiting.",
        kind: "working-note",
        targetNodeId: "spec-rate-limits",
      });

      assert.equal(cap1.outcome, "staged-proposal");
      assert.equal(cap2.outcome, "staged-proposal");

      const prepared = runtime.prepare();
      const rec1 = prepared.stagingStore.getProposal(cap1.proposalId!);
      const rec2 = prepared.stagingStore.getProposal(cap2.proposalId!);
      assert.ok(rec1 && rec2);
      assert.equal(rec1!.baseMarkdown, BASE_SPEC);
      assert.equal(rec2!.baseMarkdown, BASE_SPEC);
      assert.ok(isProposalAdditiveStructuredPatch(rec1!.structuredPatch));
      assert.ok(isProposalAdditiveStructuredPatch(rec2!.structuredPatch));
      assert.match(rec1!.proposedMarkdown, /## Retry-After header rule/);
      assert.match(rec2!.proposedMarkdown, /## Internal health endpoint bypass/);
      assert.equal(rec1!.proposedMarkdown.includes("Captured working note"), false);
      assert.equal(rec2!.proposedMarkdown.includes("Captured working note"), false);

      // Approve Draft 1
      const rev1 = reviewProposal(
        runtime,
        {
          review: {
            proposalId: cap1.proposalId!,
            decision: "accept",
            reviewer: "alice",
          },
        },
        undefined,
        { recentChangesStore },
      );
      assert.equal(rev1.proposal.status, "accepted");
      const after1 = fs.readFileSync(specPath, "utf8");
      assert.match(after1, /## Retry-After header rule/);

      // Draft 2 should now be cleanly auto-rebased in both proposals.list and telemetry.catchUp
      const listed = listProposals(
        runtime,
        { statuses: ["pending"] },
        undefined,
        { recentChangesStore },
      );
      const item2 = listed.items.find((i) => i.proposal.proposalId === cap2.proposalId);
      assert.ok(item2);
      assert.equal(item2!.rebaseStatus, "auto-rebased");
      assert.equal(item2!.baseFreshness, "rebased");
      assert.equal(item2!.ancestorSource, "proposal-base-markdown");
      assert.ok(item2!.rebasedMarkdown);
      assert.equal(item2!.conflictSections?.length, 0);
      assert.equal(item2!.headContentSha256, rev1.resultingHeadSha256);

      const catchUp = telemetryCatchUp(runtime, {});
      const pending2 = catchUp.pendingProposals.find((p) => p.proposalId === cap2.proposalId);
      assert.ok(pending2);
      assert.equal(pending2!.rebaseStatus, "auto-rebased");
      assert.equal(pending2!.baseFreshness, "rebased");
      assert.equal(pending2!.conflictSectionCount, 0);
      assert.equal(pending2!.headContentSha256, rev1.resultingHeadSha256);

      // One-click approve Draft 2 using previewed expectedHeadSha256
      const rev2 = reviewProposal(
        runtime,
        {
          review: {
            proposalId: cap2.proposalId!,
            decision: "accept",
            reviewer: "alice",
            expectedHeadSha256: item2!.headContentSha256,
          },
        },
        undefined,
        { recentChangesStore },
      );
      assert.equal(rev2.proposal.status, "accepted");
      assert.equal(rev2.appliedResolution, "rebased");
      assert.ok(rev2.changeId);
      const after2 = fs.readFileSync(specPath, "utf8");
      assert.match(after2, /## Retry-After header rule/);
      assert.match(after2, /## Internal health endpoint bypass/);

      // Undo reverses ONLY Draft 2
      const undone = undoProposalChange(
        runtime,
        { changeId: rev2.changeId! },
        undefined,
        { recentChangesStore },
      );
      assert.equal(undone.undone, true);
      const afterUndo = fs.readFileSync(specPath, "utf8");
      assert.match(afterUndo, /## Retry-After header rule/);
      assert.equal(afterUndo.includes("## Internal health endpoint bypass"), false);
    } finally {
      recentChangesStore.close();
      runtime.close();
      ws.cleanup();
    }
  });

  it("handles true same-paragraph overlap via keep-both and edit-and-ratify, and rejects stale expectedHeadSha256 with 409", () => {
    const ws = makeTempWorkspace();
    const specPath = path.join(ws.root, "wiki", "specs", "spec-rate-limits.md");
    fs.writeFileSync(specPath, BASE_SPEC, "utf8");
    const runtime = openWorkspaceRuntime({ workspacePath: ws.root, mode: "worktree" });
    const recentChangesStore = openRecentChangesStore(path.join(ws.root, ".wikiwiz", "staging.sqlite"));

    try {
      const prepared = runtime.prepare();
      const baseNode = prepared.snapshot.nodes.find((n) => n.id === "spec-rate-limits")!;

      const propA = submitProposal(runtime, {
        submission: {
          operation: "patch-node",
          targetNodeId: "spec-rate-limits",
          candidateNodeType: "spec",
          candidateEpistemicStatus: "active-truth",
          targetRelativePath: "wiki/specs/spec-rate-limits.md",
          baseContentSha256: baseNode.provenance.contentSha256,
          proposedMarkdown: BASE_SPEC.replace(
            "Requests are throttled per API key.",
            "Requests are throttled per workspace key.",
          ),
          rationale: "Switch throttling key to workspace.",
          producerId: "cli",
          modelTier: "economy",
          provenanceRefs: [{ uri: "linear://WOS-191", kind: "work-ref" }],
        },
      });
      const propB = submitProposal(runtime, {
        submission: {
          operation: "patch-node",
          targetNodeId: "spec-rate-limits",
          candidateNodeType: "spec",
          candidateEpistemicStatus: "active-truth",
          targetRelativePath: "wiki/specs/spec-rate-limits.md",
          baseContentSha256: baseNode.provenance.contentSha256,
          proposedMarkdown: BASE_SPEC.replace(
            "Requests are throttled per API key.",
            "Requests are throttled per caller IP.",
          ),
          rationale: "Switch throttling key to IP.",
          producerId: "cli",
          modelTier: "economy",
          provenanceRefs: [{ uri: "linear://WOS-191", kind: "work-ref" }],
        },
      });

      // Apply A first
      const revA = reviewProposal(runtime, {
        review: { proposalId: propA.proposal.proposalId, decision: "accept", reviewer: "alice" },
      });

      // B should report true conflict with keepBothMarkdown
      const listed = listProposals(runtime, { statuses: ["pending"] });
      const itemB = listed.items.find((i) => i.proposal.proposalId === propB.proposal.proposalId);
      assert.ok(itemB);
      assert.equal(itemB!.rebaseStatus, "conflict");
      assert.equal(itemB!.baseFreshness, "stale-base");
      assert.equal(itemB!.conflictSections?.length, 1);
      assert.ok(itemB!.keepBothMarkdown);

      // Plain accept without resolution must still throw 409
      assert.throws(
        () =>
          reviewProposal(runtime, {
            review: {
              proposalId: propB.proposal.proposalId,
              decision: "accept",
              reviewer: "alice",
            },
          }),
        /changed after this proposal was staged|SHA-256 mismatch/u,
      );

      // Stale expectedHeadSha256 must throw 409 even with resolution: "keep-both"
      assert.throws(
        () =>
          reviewProposal(runtime, {
            review: {
              proposalId: propB.proposal.proposalId,
              decision: "accept",
              reviewer: "alice",
              resolution: "keep-both",
              expectedHeadSha256: "0".repeat(64),
            },
          }),
        /changed again since your preview/u,
      );

      // Resolving with resolution: "keep-both" and current head SHA succeeds atomically
      const revB = reviewProposal(
        runtime,
        {
          review: {
            proposalId: propB.proposal.proposalId,
            decision: "accept",
            reviewer: "alice",
            resolution: "keep-both",
            expectedHeadSha256: revA.resultingHeadSha256,
          },
        },
        undefined,
        { recentChangesStore },
      );
      assert.equal(revB.proposal.status, "accepted");
      assert.equal(revB.appliedResolution, "keep-both");
      const finalText = fs.readFileSync(specPath, "utf8");
      assert.match(finalText, /per workspace key/);
      assert.match(finalText, /per caller IP/);
      assert.equal(finalText.includes("<<<<<<<"), false);
    } finally {
      recentChangesStore.close();
      runtime.close();
      ws.cleanup();
    }
  });

  it("supports edit-and-ratify (manual-combine) with matching expectedHeadSha256", () => {
    const ws = makeTempWorkspace();
    const specPath = path.join(ws.root, "wiki", "specs", "spec-rate-limits.md");
    fs.writeFileSync(specPath, BASE_SPEC, "utf8");
    const runtime = openWorkspaceRuntime({ workspacePath: ws.root, mode: "worktree" });
    try {
      const prepared = runtime.prepare();
      const baseNode = prepared.snapshot.nodes.find((n) => n.id === "spec-rate-limits")!;
      const prop = submitProposal(runtime, {
        submission: {
          operation: "patch-node",
          targetNodeId: "spec-rate-limits",
          candidateNodeType: "spec",
          candidateEpistemicStatus: "active-truth",
          targetRelativePath: "wiki/specs/spec-rate-limits.md",
          baseContentSha256: baseNode.provenance.contentSha256,
          proposedMarkdown: BASE_SPEC.replace(
            "Requests are throttled per API key.",
            "Requests are throttled per org.",
          ),
          rationale: "Throttle per org.",
          producerId: "cli",
          modelTier: "economy",
          provenanceRefs: [{ uri: "linear://WOS-191", kind: "work-ref" }],
        },
      });
      // Advance head directly on disk
      fs.writeFileSync(
        specPath,
        BASE_SPEC.replace("Requests are throttled per API key.", "Requests are throttled per user."),
        "utf8",
      );
      const afterDisk = runtime.prepare().snapshot.nodes.find((n) => n.id === "spec-rate-limits")!;

      const combined = BASE_SPEC.replace(
        "Requests are throttled per API key.",
        "Requests are throttled per user within each org.",
      );
      const res = reviewProposal(runtime, {
        review: {
          proposalId: prop.proposal.proposalId,
          decision: "edit-and-ratify",
          reviewer: "alice",
          editedMarkdown: combined,
          resolution: "manual-combine",
          expectedHeadSha256: afterDisk.provenance.contentSha256,
        },
      });
      assert.equal(res.proposal.status, "edited-and-accepted");
      assert.equal(res.appliedResolution, "manual-combine");
      assert.match(fs.readFileSync(specPath, "utf8"), /per user within each org/);
    } finally {
      runtime.close();
      ws.cleanup();
    }
  });

  it("Harvester preserves cleanly rebasable drafts when canAutoRebase returns true", async () => {
    const ws = makeTempWorkspace();
    const specPath = path.join(ws.root, "wiki", "specs", "spec-rate-limits.md");
    fs.writeFileSync(specPath, BASE_SPEC, "utf8");
    const runtime = openWorkspaceRuntime({ workspacePath: ws.root, mode: "worktree" });
    try {
      const prepared = runtime.prepare();
      const baseNode = prepared.snapshot.nodes.find((n) => n.id === "spec-rate-limits")!;
      const staged = prepared.stagingStore.submitProposal({
        operation: "patch-node",
        targetNodeId: "spec-rate-limits",
        candidateNodeType: "spec",
        candidateEpistemicStatus: "active-truth",
        targetRelativePath: "wiki/specs/spec-rate-limits.md",
        baseContentSha256: baseNode.provenance.contentSha256,
        baseMarkdown: BASE_SPEC,
        proposedMarkdown: BASE_SPEC + "\n## Harvested note\n\nKeep retry window configurable.\n",
        structuredPatch: {
          kind: "additive-section",
          mode: "append-section",
          heading: "## Harvested note",
          sectionBody: "Keep retry window configurable.",
        },
        rationale: "Add harvested note.",
        producerId: DAILY_HARVESTER_PRODUCER_ID,
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session:s1", kind: "dsh-session" }],
      });

      // Advance head
      fs.writeFileSync(specPath, BASE_SPEC.replace("nav_title: Rate Limits", "nav_title: New Title"), "utf8");
      const updatedSnap = runtime.prepare().snapshot;

      const harvester = createDailyHarvester({
        trajectorySource: {
          scanTrajectories: async () => [],
        },
        commitSource: {
          scanCommits: async () => ({ headCommitSha: null, commits: [] }),
        },
        synthesizer: {
          synthesizerId: "noop",
          synthesizeProposals: async () => [],
        },
        canAutoRebase: () => true,
      });

      const report = await harvester.runDailyHarvest({
        workspaceRoot: ws.root,
        vaultSource: { readSnapshot: () => updatedSnap },
        stagingStore: prepared.stagingStore,
        telemetryStore: prepared.telemetryStore,
        dryRun: false,
      });
      assert.deepEqual(report.retiredStaleProposalIds, []);
      assert.equal(prepared.stagingStore.getProposal(staged.proposalId)?.status, "pending");
    } finally {
      runtime.close();
      ws.cleanup();
    }
  });
});
