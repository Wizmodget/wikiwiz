/**
 * Inbox ratification promotion cleanup tests (`D016`, `WOS-114`):
 * - Approving a proposal that promotes an exploratory note via `supersedesNodeId`,
 *   `links.supersedes`, or explicit `wiki://` promotion provenance cleanly archives the source
 *   exploratory note in the same ratification step so duplicates never linger.
 * - Rejecting a proposal or citing a canonical node leaves the referenced node untouched.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { openRecentChangesStore } from "@wikiwiz/core";
import { openWorkspaceRuntime } from "../src/index.js";
import { reviewProposal, submitProposal } from "../src/service/proposals.js";

function createTempProposalVault(nodes: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-proposals-retire-"));
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: proposals-retire-test",
      "  name: Proposals Retire Test",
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
      "model_tiers:",
      "  frontier:",
      "    posture: Frontier",
      "  economy:",
      "    posture: Economy",
    ].join("\n") + "\n",
    "utf8",
  );
  for (const [relPath, content] of Object.entries(nodes)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  return dir;
}

describe("Inbox promotion retires source exploratory notes (`D016`, `WOS-114`)", () => {
  it("archives source exploratory note on accept when promoted via supersedesNodeId or wiki:// provenance", () => {
    const dir = createTempProposalVault({
      "wiki/notes/note-source-supersedes.md": [
        "---",
        "id: note-source-supersedes",
        "type: note",
        "status: exploratory",
        "owners: [team]",
        "scopes:",
        "  - domain:runtime",
        "---",
        "",
        "# Source note via supersedes",
        "",
        "Working note before promotion.",
        "",
      ].join("\n"),
      "wiki/notes/note-source-provenance.md": [
        "---",
        "id: note-source-provenance",
        "type: note",
        "status: exploratory",
        "owners: [team]",
        "scopes:",
        "  - domain:runtime",
        "---",
        "",
        "# Source note via provenance",
        "",
        "Working note cited by wiki:// provenance.",
        "",
      ].join("\n"),
      "wiki/decisions/D001-existing.md": [
        "---",
        "id: D001-existing",
        "type: decision",
        "status: ratified-decision",
        "owners: [team]",
        "scopes:",
        "  - domain:runtime",
        "---",
        "",
        "# D001: Existing canonical decision",
        "",
        "Must never be archived when cited in provenance.",
        "",
      ].join("\n"),
    });

    const runtime = openWorkspaceRuntime({ workspacePath: dir, mode: "worktree" });
    try {
      const staged = submitProposal(runtime, {
        submission: {
          operation: "create-node",
          targetNodeId: "spec-promoted-runtime",
          supersedesNodeId: "note-source-supersedes",
          candidateNodeType: "spec",
          candidateEpistemicStatus: "active-truth",
          targetRelativePath: "wiki/specs/spec-promoted-runtime.md",
          proposedMarkdown: [
            "---",
            "id: spec-promoted-runtime",
            "type: spec",
            "status: active-truth",
            "owners: [team]",
            "scopes:",
            "  - domain:runtime",
            "---",
            "",
            "# Promoted Runtime Spec",
            "",
            "Ratified specification promoted from working notes.",
            "",
          ].join("\n"),
          rationale: "Promote exploratory runtime notes into canonical spec.",
          producerId: "daily-harvester",
          modelTier: "economy",
          scopes: ["domain:runtime"],
          provenanceRefs: [
            { uri: "wiki://note-source-provenance", kind: "wiki-node" },
            { uri: "wiki://D001-existing", kind: "wiki-node" },
          ],
        },
      });

      const reviewed = reviewProposal(runtime, {
        review: {
          proposalId: staged.proposal.proposalId,
          decision: "accept",
          reviewer: "john",
        },
      });

      assert.equal(reviewed.proposal.status, "accepted");
      assert.equal(reviewed.appliedRelativePath, "wiki/specs/spec-promoted-runtime.md");

      // Both source exploratory notes are archived on disk and in the rebuilt index.
      const supersedesDisk = fs.readFileSync(
        path.join(dir, "wiki/notes/note-source-supersedes.md"),
        "utf8",
      );
      const provenanceDisk = fs.readFileSync(
        path.join(dir, "wiki/notes/note-source-provenance.md"),
        "utf8",
      );
      const canonicalDisk = fs.readFileSync(
        path.join(dir, "wiki/decisions/D001-existing.md"),
        "utf8",
      );

      assert.match(supersedesDisk, /^status: archived$/mu);
      assert.match(provenanceDisk, /^status: archived$/mu);
      assert.match(canonicalDisk, /^status: ratified-decision$/mu);

      const snapshotAfter = runtime.prepare().snapshot;
      assert.equal(
        snapshotAfter.nodes.find((n) => n.id === "note-source-supersedes")?.status,
        "archived",
      );
      assert.equal(
        snapshotAfter.nodes.find((n) => n.id === "note-source-provenance")?.status,
        "archived",
      );
      assert.equal(
        snapshotAfter.nodes.find((n) => n.id === "D001-existing")?.status,
        "ratified-decision",
      );

      // `D019` §1: retired exploratory notes also persist `recent_changes` receipts with `beforeMarkdown`.
      const recentStore = openRecentChangesStore(path.join(dir, ".wikiwiz", "staging.sqlite"));
      try {
        const recent = recentStore.listChanges({ limit: 20 });
        const retiredIds = new Set(recent.map((r) => r.nodeId));
        assert.ok(retiredIds.has("note-source-supersedes"));
        assert.ok(retiredIds.has("note-source-provenance"));
        const retiredReceipt = recent.find((r) => r.nodeId === "note-source-supersedes");
        assert.ok(retiredReceipt?.beforeMarkdown?.includes("status: exploratory"));
      } finally {
        recentStore.close();
      }
    } finally {
      runtime.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves source exploratory note untouched when proposal is rejected", () => {
    const dir = createTempProposalVault({
      "wiki/notes/note-keep-on-reject.md": [
        "---",
        "id: note-keep-on-reject",
        "type: note",
        "status: exploratory",
        "owners: [team]",
        "scopes:",
        "  - domain:runtime",
        "---",
        "",
        "# Note kept on reject",
        "",
        "Still exploratory.",
        "",
      ].join("\n"),
    });

    const runtime = openWorkspaceRuntime({ workspacePath: dir, mode: "worktree" });
    try {
      const staged = submitProposal(runtime, {
        submission: {
          operation: "create-node",
          targetNodeId: "spec-rejected-promotion",
          supersedesNodeId: "note-keep-on-reject",
          candidateNodeType: "spec",
          candidateEpistemicStatus: "active-truth",
          targetRelativePath: "wiki/specs/spec-rejected-promotion.md",
          proposedMarkdown: [
            "---",
            "id: spec-rejected-promotion",
            "type: spec",
            "status: active-truth",
            "owners: [team]",
            "scopes:",
            "  - domain:runtime",
            "---",
            "",
            "# Rejected Spec",
            "",
            "Not ready yet.",
            "",
          ].join("\n"),
          rationale: "Draft promotion.",
          producerId: "daily-harvester",
          modelTier: "economy",
          scopes: ["domain:runtime"],
          provenanceRefs: [{ uri: "wiki://note-keep-on-reject", kind: "wiki-node" }],
        },
      });

      const reviewed = reviewProposal(runtime, {
        review: {
          proposalId: staged.proposal.proposalId,
          decision: "reject",
          reason: "Not ready for ratification yet.",
          reviewer: "john",
        },
      });
      assert.equal(reviewed.proposal.status, "rejected");

      const noteDisk = fs.readFileSync(
        path.join(dir, "wiki/notes/note-keep-on-reject.md"),
        "utf8",
      );
      assert.match(noteDisk, /^status: exploratory$/mu);
    } finally {
      runtime.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
