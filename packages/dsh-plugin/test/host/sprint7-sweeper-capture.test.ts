/**
 * Sprint 7 Host backend: Sweeper unification, materiality gate, prose-clean capture & the uncut
 * 4-Part Human Review Brief (`D010`, `WOS-64`).
 *
 * Offline coverage for:
 *
 * 1. **Sweeper** — one `metabolism.runNow` pass runs the receipt harvest *and* the corpus audit,
 *    returning `contradictionCount` / `staleSpecCount` / `noteClusterCount` plus a calm `statusLine`.
 * 2. **Honest schedule state** — `telemetry.catchUp` reports `Sweeper · Manual` (`scheduled: false`)
 *    unless a live Automation task is actually supplied.
 * 3. **Zero tool-tag prose leaks** — captured Markdown never contains
 *    `Captured live via wikiwiz_capture (...)`, and legacy footers are healed on the next capture.
 * 4. **Materiality gate** — routine net-new notes stay exploratory on disk; canonical edits and
 *    Human-Ratified Zone types reach the Inbox.
 * 5. **Uncut 4-Part Human Review Brief** — hydrated on `proposals.list` and `telemetry.catchUp`
 *    with no `150`/`220`-char truncation and no mechanical title echo.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

import { openStagingStore } from "@wikiwiz/core";
import type { WikiNode } from "@wikiwiz/core";

import { stripCaptureProvenanceFooter } from "../../src/contracts/host-prompts.js";
import type { WikiWizCaptureToolOutput } from "../../src/contracts/rpc.js";
import type {
  InboxProposalItem,
  MetabolismRunNowResult,
  ProposalsListResult,
  TelemetryCatchUpResult,
} from "../../src/contracts/rpc.js";
import { captureKnowledge } from "@wikiwiz/runtime/capture.js";
import { buildCapturedPatchMarkdown } from "@wikiwiz/runtime/capture.js";
import { createWikiWizRpcFetchHandler } from "../../src/host/rpc.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { countNoteClusters } from "@wikiwiz/runtime/service/metabolism.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import { loadBundledWikiWizSkill } from "../../src/host/skill.js";
import { DAILY_HARVESTER_SCHEDULE_TEMPLATE } from "@wikiwiz/runtime/metabolism/templates.js";
import { validateScheduleTemplate } from "@wikiwiz/runtime/metabolism/validate.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { FixtureNode } from "./helpers/vault-fixture.js";

const OWNER_PEER = { principal: { kind: "owner" as const } };

/** Matches the forbidden pre-`D010` tool-tag footer (`capture_prose_forbids_tool_tags`). */
const NOCAPTURE = /Captured live via/iu;

function makeHarness(options: { readonly nodes?: readonly FixtureNode[] } = {}) {
  const fixture = createVaultFixture({
    workspaceId: "sprint7-fixture",
    name: "Sprint 7 Fixture",
    ...(options.nodes !== undefined ? { nodes: options.nodes } : {}),
  });
  const handle = createWikiWizHostService({
    defaultWorkspacePath: fixture.root,
    metabolism: { readLinearApiKey: () => undefined },
  });
  const fetchRpc = createWikiWizRpcFetchHandler(handle.service);
  return {
    fixture,
    async callRpc<TResult = unknown>(method: string, params: Record<string, unknown> = {}) {
      const res = await fetchRpc(
        new Request("http://127.0.0.1/api/wikiwiz/rpc", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "req-s7", method, params }),
        }),
        OWNER_PEER,
      );
      return {
        status: res.status,
        body: (await res.json()) as {
          readonly ok: boolean;
          readonly result: TResult;
          readonly error?: any;
        },
      };
    },
    /** Runs the real capture path (`wikiwiz_capture`'s shared core) against the live worktree. */
    capture(input: Parameters<typeof captureKnowledge>[1]): WikiWizCaptureToolOutput {
      const runtime: WorkspaceRuntime = openWorkspaceRuntime({
        workspacePath: fixture.root,
        mode: "worktree",
      });
      try {
        return captureKnowledge(runtime, input, undefined);
      } finally {
        runtime.close();
      }
    },
    cleanup(): void {
      handle.close();
      fixture.cleanup();
    },
  };
}

/** Minimal canonical node set for the materiality-gate and brief cases. */
const BRIEF_NODES: readonly FixtureNode[] = [
  {
    id: "decision-locked-compiler",
    type: "decision",
    status: "ratified-decision",
    scopes: ["domain:context"],
    body: "The compiler is deterministic, offline, and budget-bounded.",
  },
  {
    id: "spec-stale-export",
    type: "spec",
    status: "active-truth",
    needsReview: true,
    scopes: ["domain:context"],
    body: "The plugin exports a Host face and a browser face.",
  },
  {
    id: "landmine-pruner",
    type: "landmine",
    status: "active-truth",
    scopes: ["domain:dsh-plugin"],
    body: "Never import cordis inside the browser bundle.",
  },
];

// ============================================================================
// 1. Sweeper corpus audit
// ============================================================================

describe("Sweeper pass — harvest plus corpus audit (`D010`, `WOS-64`)", () => {
  it("reports contradiction, stale-spec and duplicate-note counts with one calm status line", async () => {
    const h = makeHarness({
      nodes: [
        ...BRIEF_NODES,
        // Two exploratory notes describing the same subject -> one duplicate-note cluster.
        {
          id: "note-empty-search-quick-actions",
          type: "note",
          status: "exploratory",
          body: "Empty search should show quick actions.",
        },
        {
          id: "note-empty-search-quick-actions-retired",
          type: "note",
          status: "exploratory",
          body: "Empty search quick actions were retired.",
        },
      ],
    });
    try {
      const { status, body } = await h.callRpc<MetabolismRunNowResult>("metabolism.runNow", {
        noLinear: true,
        dryRun: true,
      });
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      const result = body.result;

      // The receipt harvest still ran (Sweep is additive, not a replacement).
      assert.equal(typeof result.run.sessionsScanned, "number");
      assert.equal(result.noLinear, true);

      // Corpus audit counts are present and honest for this fixture.
      assert.equal(typeof result.contradictionCount, "number");
      assert.equal(result.staleSpecCount, 1);
      assert.ok((result.noteClusterCount ?? 0) >= 1);

      assert.match(result.statusLine, /^Previewed \d+ sessions?/u);
      assert.match(result.statusLine, /1 stale spec/u);
      assert.match(result.statusLine, /note cluster/u);
      assert.match(result.statusLine, /\d+ drafts?$/u);
    } finally {
      h.cleanup();
    }
  });

  it("counts duplicate exploratory note clusters deterministically", () => {
    const nodes = [
      { id: "note-empty-search-quick-actions", title: "Empty search quick actions", type: "note", status: "exploratory" },
      { id: "note-empty-search-quick-actions-retired", title: "Empty search quick actions retired", type: "note", status: "exploratory" },
      { id: "note-totally-different-topic", title: "Totally different topic", type: "note", status: "exploratory" },
      { id: "note-ratified", title: "Empty search quick actions", type: "note", status: "active-truth" },
    ] as unknown as readonly WikiNode[];
    assert.equal(countNoteClusters(nodes), 1);
    assert.equal(countNoteClusters([]), 0);
  });

  it("reports `Sweeper · Manual` with no live Automation task", async () => {
    const h = makeHarness();
    try {
      const manual = (await h.callRpc<TelemetryCatchUpResult>("telemetry.catchUp", {})).body.result;
      assert.equal(manual.harvesterSchedule.label, "Sweeper");
      assert.equal(manual.harvesterSchedule.localScheduleLabel, "Manual");
      assert.equal(manual.harvesterSchedule.scheduled, false);
      assert.equal(manual.harvesterSchedule.rrule, "");
      assert.equal(manual.sweeperSchedule?.label, "Sweeper");
      assert.equal(manual.sweeperSchedule?.localScheduleLabel, "Manual");
    } finally {
      h.cleanup();
    }
  });
});

// ============================================================================
// 2. Prose-clean capture + materiality gate
// ============================================================================

describe("prose-clean capture & materiality gate (`D010`)", () => {
  it("saves a routine net-new working note as an exploratory document with no tool-tag prose", () => {
    const h = makeHarness({ nodes: BRIEF_NODES });
    try {
      const output = h.capture({
        title: "Turbo mode batches two passes",
        summary: "Batching two compiler passes cut rebuild time on the fixture vault.",
        kind: "working-note",
      });
      assert.equal(output.outcome, "saved-exploratory-note");
      const markdown = h.fixture.read(output.relativePath);
      assert.equal(/Captured live via/iu.test(markdown), false);
      assert.match(markdown, /status: exploratory/u);
    } finally {
      h.cleanup();
    }
  });

  it("escalates a canonical edit and a Human-Ratified Zone type into the Inbox", () => {
    const h = makeHarness({ nodes: BRIEF_NODES });
    try {
      const patch = h.capture({
        title: "Compiler cache ruling",
        summary: "The cache is keyed by workspace id.",
        kind: "decision-hint",
        targetNodeId: "decision-locked-compiler",
      });
      assert.equal(patch.outcome, "staged-proposal");
      assert.equal(patch.nodeId, "decision-locked-compiler");

      const governed = h.capture({
        title: "Human interface principle",
        summary: "Calm surfaces beat dense dashboards.",
        kind: "decision-hint",
        candidateNodeType: "principle",
      });
      assert.equal(governed.outcome, "staged-proposal");
    } finally {
      h.cleanup();
    }
  });

  it("heals a legacy provenance footer while building a patch against a canonical document", () => {
    const current = [
      "---",
      "id: decision-locked-compiler",
      "---",
      "",
      "# Compiler",
      "",
      "Body.",
      "",
      "Captured live via `wikiwiz_capture` (working-note).",
      "",
    ].join("\n");
    const patched = buildCapturedPatchMarkdown(current, {
      summary: "A new observation.",
      kind: "working-note",
    });
    assert.equal(/Captured live via/iu.test(patched), false);
    assert.match(patched, /## Notes/u);
    assert.equal(patched.includes("## Captured working note"), false);
    // Idempotent on already-clean input.
    const clean = stripCaptureProvenanceFooter(current);
    assert.equal(stripCaptureProvenanceFooter(clean), clean);
  });
});

  it("heals a legacy provenance footer on the Inbox wire copy without mutating the stored draft", async () => {
    const h = makeHarness({ nodes: BRIEF_NODES });
    const legacyFooter = "Captured live via `wikiwiz_capture` (working-note).";
    try {
      // Simulate a pre-`D010` row written straight into `staging.sqlite` (before the fix landed).
      const store = openStagingStore(path.join(h.fixture.root, ".wikiwiz", "staging.sqlite"));
      try {
        store.submitProposal({
          operation: "create-node",
          targetNodeId: "note-legacy-draft",
          candidateNodeType: "note",
          candidateEpistemicStatus: "exploratory",
          targetRelativePath: "wiki/notes/note-legacy-draft.md",
          proposedMarkdown: [
            "---",
            "id: note-legacy-draft",
            "type: note",
            "status: exploratory",
            "owners: [john]",
            "---",
            "",
            "# Legacy draft",
            "",
            "Body written before D010.",
            "",
            legacyFooter,
            "",
          ].join("\n"),
          rationale: `Legacy rationale.\n\n${legacyFooter}`,
          producerId: "wikiwiz_capture",
          modelTier: "economy",
          scopes: [],
          provenanceRefs: [],
        });
      } finally {
        store.close();
      }

      const list = await h.callRpc<ProposalsListResult>("proposals.list", {});
      const item = list.body.result.items[0];
      assert.ok(item !== undefined, "the legacy draft must surface in the Inbox");
      assert.equal(NOCAPTURE.test(item.proposal.proposedMarkdown), false);
      assert.equal(NOCAPTURE.test(item.proposal.rationale), false);
      assert.equal(NOCAPTURE.test(item.plainSummary ?? ""), false);
      assert.equal(NOCAPTURE.test(JSON.stringify(item.humanBrief)), false);

      // The durable draft is untouched: the human still certifies exactly what was staged.
      const reopened = openStagingStore(path.join(h.fixture.root, ".wikiwiz", "staging.sqlite"));
      try {
        const stored = reopened.listProposals()[0];
        assert.ok(stored !== undefined);
        assert.equal(NOCAPTURE.test(stored.proposedMarkdown), true);
      } finally {
        reopened.close();
      }
    } finally {
      h.cleanup();
    }
  });

// ============================================================================
// 3. Uncut 4-Part Human Review Brief
// ============================================================================

const LONG_RATIONALE =
  "The human owner explicitly ruled during the review conversation that the sidebar footer must show the active model " +
  "instead of a fictional scheduled time, because a teammate reading the panel needs to know exactly which model is " +
  "billing tokens before they leave auto-capture enabled overnight.";

describe("uncut 4-Part Human Review Brief hydration (`D010`)", () => {
  it("hydrates context / proposedChange / whyItMatters / whyHumanNeeded without truncation", async () => {
    const h = makeHarness({ nodes: BRIEF_NODES });
    try {
      const staged = h.capture({
        title: "Compiler budget ruling",
        summary: "Cache entries expire after one hour.",
        kind: "decision-hint",
        targetNodeId: "decision-locked-compiler",
        rationale: LONG_RATIONALE,
      });
      assert.equal(staged.outcome, "staged-proposal");

      const list = await h.callRpc<ProposalsListResult>("proposals.list", {});
      const item: InboxProposalItem | undefined = list.body.result.items[0];
      assert.ok(item !== undefined, "expected the staged patch in the Inbox");
      const brief = item.humanBrief;
      assert.ok(brief !== undefined, "proposals.list must hydrate humanBrief");
      assert.ok(brief.context.length > 0);
      assert.ok(brief.proposedChange.length > 0);
      assert.ok(brief.whyItMatters.length > 0);
      assert.ok(brief.whyHumanNeeded.length > 0);
      assert.equal(brief.escalationKind, "updates-canonical-doc");
      assert.equal(/…$/u.test(brief.proposedChange), false, "no mid-sentence ellipsis");
      assert.ok(
        brief.proposedChange.includes("billing tokens"),
        "the full rationale text must survive (no 150/220-char cut)",
      );
      assert.equal(/^Adds a new /u.test(brief.proposedChange), false, "no mechanical title echo");
      assert.equal(/Captured live via/iu.test(JSON.stringify(brief)), false);
    } finally {
      h.cleanup();
    }
  });

  it("hydrates the same brief on every telemetry.catchUp pending summary", async () => {
    const h = makeHarness({ nodes: BRIEF_NODES });
    try {
      const staged = h.capture({
        title: "Calm surfaces",
        summary: "Calm surfaces beat dense dashboards.",
        kind: "decision-hint",
        candidateNodeType: "principle",
        rationale: "Human steering during the Sprint 7 walkthrough.",
      });
      assert.equal(staged.outcome, "staged-proposal");

      const catchUp = await h.callRpc<TelemetryCatchUpResult>("telemetry.catchUp", {});
      const pending = catchUp.body.result.pendingProposals[0];
      assert.ok(pending !== undefined, "expected one pending proposal");
      const brief = pending.humanBrief;
      assert.ok(brief !== undefined, "telemetry.catchUp must hydrate humanBrief");
      assert.equal(brief.escalationKind, "new-ratified-governance");
      assert.ok(brief.whyHumanNeeded.length > 0);
      assert.equal(/Captured live via/iu.test(JSON.stringify(brief)), false);
    } finally {
      h.cleanup();
    }
  });
});

// ============================================================================
// 4. Schedule template + skill terminology
// ============================================================================

describe("Sweeper terminology stays aligned (`D010`)", () => {
  it("titles the daily Automation task as a Sweep and mentions the corpus audit", () => {
    assert.equal(/^Sweep /u.test(DAILY_HARVESTER_SCHEDULE_TEMPLATE.title), true);
    assert.equal(
      DAILY_HARVESTER_SCHEDULE_TEMPLATE.prompt.includes("duplicate exploratory-note clusters"),
      true,
    );
    const result = validateScheduleTemplate(DAILY_HARVESTER_SCHEDULE_TEMPLATE);
    assert.equal(result.ok, true, JSON.stringify(result));
  });

  it("keeps the bundled skill prose-clean and Sweeper-aware", () => {
    const { content } = loadBundledWikiWizSkill();
    assert.equal(content.length < 7500, true);
    assert.match(content, /Sweeper/u);
    assert.match(content, /Captured live via wikiwiz_capture/u);
    assert.match(content, /Auto-capture from chats/u);
    assert.match(content, /ai\.settings\.update/u);
  });
});
