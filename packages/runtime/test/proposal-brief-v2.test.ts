/**
 * `D020` Implication-First Compact `ProposalBriefV2` tests (`WOS-134`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  PROPOSAL_REASON_PILLS,
  openWorkspaceRuntime,
} from "../src/index.js";
import type { ProposalReasonPill } from "../src/index.js";
import {
  buildProposalBriefV2,
  buildProposalBriefV2ForRecord,
  computeProposalMarkdownDiffMetrics,
  formatBriefOriginLabel,
  formatHumanScopeArea,
} from "../src/proposal-brief.js";
import { listProposals, submitProposal } from "../src/service/proposals.js";
import { nodeMarkdown, nodeRelativePath, seedVault } from "./support/vault-fixture.js";

test("ProposalBriefV2 forbids canned boilerplate and omits impactLines when no grounded facts exist", () => {
  const brief = buildProposalBriefV2({
    operation: "create-node",
    candidateNodeType: "decision",
    candidateEpistemicStatus: "ratified-decision",
    targetNodeId: "D099-clean-brief",
    targetTitle: "D099: Clean Brief",
    producerId: "dsh-session:1",
    summary: "Replaces the 4-row template with a 2-part brief.",
    rationale: "Replaces the 4-row template with a 2-part brief.",
    proposedMarkdown: nodeMarkdown({
      id: "D099-clean-brief",
      title: "D099: Clean Brief",
      type: "decision",
      status: "ratified-decision",
      body: "Replaces the 4-row template with a 2-part brief.",
    }),
  });

  assert.equal(brief.reasonPill, "new-decision");
  assert.equal(brief.originLabel, "From chat");
  assert.equal(brief.summary, "Replaces the 4-row template with a 2-part brief.");
  assert.deepEqual(brief.impactLines, []);
  assert.equal(brief.defaultComparisonMode, "proposed");
  assert.equal(brief.groupKey, "D099-clean-brief");

  // Ensure zero legacy filler phrases ever appear.
  const joined = [brief.summary, ...brief.impactLines].join(" ");
  assert.doesNotMatch(joined, /Shapes project-wide direction/iu);
  assert.doesNotMatch(joined, /Keeps shared project documentation/iu);
  assert.doesNotMatch(joined, /Only a human owner can ratify/iu);
});

test("ProposalBriefV2 never truncates mid-sentence (proposal_summary_mid_sentence_truncation: false)", () => {
  const longRationale =
    "First complete sentence explains why the routing tier changed. " +
    "Second complete sentence explains that core governance stays in Inbox while operational docs auto-save. " +
    "Third sentence is over 300 characters long and discusses extra historical context about Sprint 14.";

  const brief = buildProposalBriefV2({
    operation: "patch-node",
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "spec-routing",
    producerId: "sweeper",
    rationale: longRationale,
    proposedMarkdown: "# Routing\n\nBody.\n",
  });

  assert.equal(brief.reasonPill, "spec-update");
  assert.equal(brief.originLabel, "Sweeper");
  assert.doesNotMatch(brief.summary, /…$/u);
  assert.match(brief.summary, /[.!?]$/u);
  assert.equal(
    brief.summary,
    "First complete sentence explains why the routing tier changed. Second complete sentence explains that core governance stays in Inbox while operational docs auto-save.",
  );
});

test("ProposalBriefV2 computes grounded impactLines: supersedes, inbound docs, property deltas, human scope areas, and deletion ratio", () => {
  const beforeMd = [
    "---",
    "id: spec-inbox",
    "type: spec",
    "status: hypothesis",
    "delivery: planned",
    "owners: [john]",
    "invariants:",
    "  inbox_brief_max_parts: 4",
    "---",
    "",
    "# Inbox Spec",
    "",
    "Line 1.",
    "Line 2.",
    "Line 3.",
    "Line 4.",
    "Line 5.",
  ].join("\n");

  const afterMd = [
    "---",
    "id: spec-inbox",
    "type: spec",
    "status: active-truth",
    "delivery: in-progress",
    "owners: [john]",
    "invariants:",
    "  inbox_brief_max_parts: 2",
    "---",
    "",
    "# Inbox Spec",
    "",
    "Line 1.",
    "Replaced everything else.",
  ].join("\n");

  const brief = buildProposalBriefV2({
    operation: "supersede-node",
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "spec-inbox",
    supersedesNodeId: "D010-old",
    supersededTitle: "D010 · Inbox, Sweeper & AI",
    producerId: "daily-harvester",
    summary: "Cuts brief chrome down to one pill and two parts.",
    implications: ["Simplifies inline review headers to one line"],
    proposedMarkdown: afterMd,
    currentMarkdown: beforeMd,
    inboundLinkedTitles: ["UI & reading design", "Home"],
    createdAt: "2026-12-16T23:00:00.000Z",
    nowIso: "2026-12-16T23:14:00.000Z",
  });

  // >30% deletion promotes `large-rewrite` and defaults to `before-after`.
  assert.equal(brief.reasonPill, "large-rewrite");
  assert.equal(brief.originLabel, "Sweeper · 14m ago");
  assert.equal(brief.defaultComparisonMode, "before-after");
  assert.ok((brief.deletionRatio ?? 0) > 0.3);

  assert.ok(brief.impactLines.includes("Simplifies inline review headers to one line"));
  assert.ok(brief.impactLines.includes("Replaces D010 · Inbox, Sweeper & AI"));
  assert.ok(brief.impactLines.includes("Affects 2 linked docs: UI & reading design, Home"));
  assert.ok(brief.impactLines.includes("Status: Hypothesis → Active truth"));
  assert.ok(brief.impactLines.includes("Delivery: Planned → In progress"));
  assert.ok(brief.impactLines.includes("Inbox brief max parts: 4 → 2"));
  assert.ok(brief.impactLines.some((line) => /Removes \d+% of this doc/u.test(line)));
});

test("ProposalBriefV2 translates guardrail scopes into plain area names without raw path globs", () => {
  assert.equal(formatHumanScopeArea("path:packages/runtime/**"), "Runtime");
  assert.equal(formatHumanScopeArea("path:packages/core/**"), "Core engine");
  assert.equal(formatHumanScopeArea("domain:ui-architecture"), "UI architecture");
  assert.equal(formatHumanScopeArea("surface:dsh-web-gui"), "Web UI");

  const brief = buildProposalBriefV2({
    operation: "create-node",
    candidateNodeType: "landmine",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "landmine-imports",
    producerId: "wikiwiz_capture",
    scopes: ["path:packages/runtime/**", "domain:ui-architecture"],
    proposedMarkdown: nodeMarkdown({
      id: "landmine-imports",
      title: "Browser bundle purity",
      type: "landmine",
      status: "active-truth",
      body: "Keep node:* out of proposal-brief.ts.",
    }),
  });

  assert.equal(brief.reasonPill, "new-guardrail");
  assert.deepEqual(brief.impactLines, ["Checks edits in Runtime, UI architecture"]);
  assert.equal(brief.impactLines.join(" ").includes("path:"), false);
});

test("Pure paragraph deletion surfaces removedParagraphCount and defaults to before-after", () => {
  const beforeMd = [
    "---",
    "id: arch-x",
    "type: architecture",
    "status: active-truth",
    "owners: [john]",
    "---",
    "",
    "# Arch X",
    "",
    "Paragraph one stays.",
    "",
    "Paragraph two is removed cleanly.",
    "",
    "Paragraph three stays.",
    "",
    "Paragraph four stays.",
    "",
    "Paragraph five stays.",
  ].join("\n");

  const afterMd = [
    "---",
    "id: arch-x",
    "type: architecture",
    "status: active-truth",
    "owners: [john]",
    "---",
    "",
    "# Arch X",
    "",
    "Paragraph one stays.",
    "",
    "Paragraph three stays.",
    "",
    "Paragraph four stays.",
    "",
    "Paragraph five stays.",
  ].join("\n");

  const metrics = computeProposalMarkdownDiffMetrics(beforeMd, afterMd);
  assert.equal(metrics.removedParagraphCount, 1);
  assert.equal(metrics.hasPureParagraphDeletion, true);
  assert.ok(metrics.deletionRatio <= 0.3);

  const brief = buildProposalBriefV2({
    operation: "patch-node",
    candidateNodeType: "architecture",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "arch-x",
    currentMarkdown: beforeMd,
    proposedMarkdown: afterMd,
  });
  assert.equal(brief.removedParagraphCount, 1);
  assert.equal(brief.defaultComparisonMode, "before-after");
});

test("All 11 ProposalReasonPill slugs and calm origin labels are reachable", () => {
  const seen = new Set<ProposalReasonPill>();

  seen.add(
    buildProposalBriefV2({
      operation: "create-node",
      candidateNodeType: "decision",
      candidateEpistemicStatus: "ratified-decision",
      targetNodeId: "d1",
      proposedMarkdown: "# D1\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "patch-node",
      candidateNodeType: "decision",
      candidateEpistemicStatus: "ratified-decision",
      targetNodeId: "d2",
      proposedMarkdown: "# D2\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "patch-node",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "s1",
      proposedMarkdown: "# S1\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "patch-node",
      candidateNodeType: "strategic-bet",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "b1",
      proposedMarkdown: "# B1\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "create-node",
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "l1",
      proposedMarkdown: "# L1\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "supersede-node",
      candidateNodeType: "decision",
      candidateEpistemicStatus: "ratified-decision",
      targetNodeId: "d3",
      supersedesNodeId: "d1",
      proposedMarkdown: "# D3\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "patch-node",
      candidateNodeType: "architecture",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "a1",
      currentMarkdown: "# A1\n\nOne\nTwo\nThree\n",
      proposedMarkdown: "# A1\n\nReplaced\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "patch-node",
      candidateNodeType: "decision",
      candidateEpistemicStatus: "ratified-decision",
      targetNodeId: "d4",
      userDirectedQuote: "Update D4",
      transcriptVerified: false,
      proposedMarkdown: "# D4\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "flag-needs-review",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "s2",
      proposedMarkdown: "# S2\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "patch-node",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "s3",
      isTeamConflict: true,
      proposedMarkdown: "# S3\n",
    }).reasonPill,
  );
  seen.add(
    buildProposalBriefV2({
      operation: "archive-node",
      candidateNodeType: "decision",
      candidateEpistemicStatus: "archived",
      targetNodeId: "d5",
      proposedMarkdown: "# D5\n",
    }).reasonPill,
  );

  assert.deepEqual([...seen].sort(), [...PROPOSAL_REASON_PILLS].sort());

  assert.equal(formatBriefOriginLabel("dsh-session:abc"), "From chat");
  assert.equal(formatBriefOriginLabel("daily-harvester"), "Sweeper");
  assert.equal(formatBriefOriginLabel("sync-conflict", { isTeamConflict: true }), "Shared backup");
  assert.equal(formatBriefOriginLabel("onboarding-setup"), "Setup");
  assert.equal(formatBriefOriginLabel("atlas-editor"), "Your edit");
});

test("proposals.list hydrates briefV2, groupKey, and real inbound-doc impact for staged drafts", (t) => {
  const vault = seedVault(t, {
    workspaceId: "brief-list",
    nodes: [
      {
        id: "d001-core",
        title: "Core Rule",
        type: "decision",
        status: "ratified-decision",
        body: "Core rule body.",
      },
      {
        id: "spec-consumer",
        title: "Consumer Spec",
        type: "spec",
        status: "active-truth",
        links: { "derives-from": ["d001-core"] },
        body: "Follows d001.",
      },
    ],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());

  const staged = submitProposal(runtime, {
    workspacePath: vault.dir,
    submission: {
      operation: "patch-node",
      targetNodeId: "d001-core",
      candidateNodeType: "decision",
      candidateEpistemicStatus: "ratified-decision",
      targetRelativePath: nodeRelativePath("d001-core"),
      proposedMarkdown: nodeMarkdown({
        id: "d001-core",
        title: "Core Rule",
        type: "decision",
        status: "ratified-decision",
        body: "Core rule body.\nAmended clause.",
      }),
      summary: "Adds an amended clause to Core Rule.",
      rationale: "Adds an amended clause to Core Rule.",
      producerId: "sweeper",
      modelTier: "economy",
      provenanceRefs: [{ uri: "dsh-session:1", kind: "dsh-session" }],
    },
  });

  const listed = listProposals(runtime, { statuses: ["pending"] });
  assert.equal(listed.items.length, 1);
  const item = listed.items[0]!;
  assert.equal(item.proposal.proposalId, staged.proposal.proposalId);
  assert.equal(item.groupKey, "d001-core");
  assert.equal(item.briefV2?.reasonPill, "rule-update");
  assert.ok(item.briefV2?.originLabel.startsWith("Sweeper"));
  assert.equal(item.briefV2?.summary, "Adds an amended clause to Core Rule.");
  assert.ok(item.briefV2?.impactLines.some((line) => line.includes("Affects 1 linked doc: Consumer Spec")));

  const directBrief = buildProposalBriefV2ForRecord(staged.proposal, null);
  assert.equal(directBrief.groupKey, "d001-core");
});

test("In-place paragraph edits keep hasPureParagraphDeletion false and defaultComparisonMode proposed, while dropped paragraphs default to before-after", () => {
  const beforeMd = [
    "---",
    "id: spec-editing",
    "type: spec",
    "status: active-truth",
    "owners: [john]",
    "---",
    "",
    "# Editing Spec",
    "",
    "Paragraph one stays untouched.",
    "",
    "Paragraph two describes fast local indexing.",
    "",
    "Paragraph three stays untouched.",
    "",
    "Paragraph four stays untouched.",
  ].join("\n");

  const inPlaceEditMd = beforeMd.replace(
    "Paragraph two describes fast local indexing.",
    "Paragraph two describes deterministic local indexing.",
  );

  const inPlaceMetrics = computeProposalMarkdownDiffMetrics(beforeMd, inPlaceEditMd);
  assert.equal(inPlaceMetrics.removedParagraphCount, 0);
  assert.equal(inPlaceMetrics.hasPureParagraphDeletion, false);
  assert.ok(inPlaceMetrics.deletionRatio <= 0.3);

  const inPlaceBrief = buildProposalBriefV2({
    operation: "patch-node",
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "spec-editing",
    currentMarkdown: beforeMd,
    proposedMarkdown: inPlaceEditMd,
  });
  assert.equal(inPlaceBrief.defaultComparisonMode, "proposed");

  const droppedMd = beforeMd.replace("\nParagraph two describes fast local indexing.\n", "\n");
  const droppedMetrics = computeProposalMarkdownDiffMetrics(beforeMd, droppedMd);
  assert.equal(droppedMetrics.removedParagraphCount, 1);
  assert.equal(droppedMetrics.hasPureParagraphDeletion, true);

  const droppedBrief = buildProposalBriefV2({
    operation: "patch-node",
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "spec-editing",
    currentMarkdown: beforeMd,
    proposedMarkdown: droppedMd,
  });
  assert.equal(droppedBrief.defaultComparisonMode, "before-after");
});

test("ProposalBriefV2 preserves dotfiles, paths, and versions like .wikiwiz/*.sqlite without splitting mid-sentence", () => {
  const rationaleWithDotfile =
    "During the walkthrough, linked Git worktrees were confirmed to share .wikiwiz/*.sqlite sidecars and v1.0.0 receipts so waves never drop pending human review items across branches.";

  const brief = buildProposalBriefV2({
    operation: "patch-node",
    candidateNodeType: "decision",
    candidateEpistemicStatus: "ratified-decision",
    targetNodeId: "D001-hybrid",
    producerId: "wikiwiz_capture",
    rationale: rationaleWithDotfile,
    proposedMarkdown: "# D001\n\nBody.\n",
  });

  assert.equal(brief.summary, rationaleWithDotfile);
  assert.ok(brief.summary.includes(".wikiwiz/*.sqlite"));
  assert.ok(brief.summary.includes("drop pending human review items across branches."));
});

test("ProposalBriefV2 bounds summary length without mid-sentence truncation when first sentence >= 180 chars", () => {
  const longFirst =
    "Consolidates the entire Sprint 16 runtime approval routing, quiet background commit queue, durable recent-changes receipt ordering, and Sweeper housekeeping pipeline into one deterministic path.";
  assert.ok(longFirst.length >= 180);
  const second = "Also documents every remaining edge case in extensive historical detail for future maintainers.";

  const brief = buildProposalBriefV2({
    operation: "patch-node",
    candidateNodeType: "spec",
    candidateEpistemicStatus: "active-truth",
    targetNodeId: "spec-routing",
    producerId: "sweeper",
    rationale: `${longFirst} ${second}`,
    proposedMarkdown: "# Routing\n\nBody.\n",
  });

  assert.equal(brief.summary, longFirst);
  assert.doesNotMatch(brief.summary, /…$/u);
  assert.match(brief.summary, /[.!?]$/u);
});
