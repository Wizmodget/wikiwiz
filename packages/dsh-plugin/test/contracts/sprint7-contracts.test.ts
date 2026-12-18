import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildDeterministicProposalHumanBrief,
  buildProposalHumanBriefPrompt,
  DEFAULT_AUTO_CAPTURE_ENABLED,
  formatScopedSpineTopicKey,
  INBOX_NAV_LABEL_EN,
  INBOX_NAV_LABEL_ZH,
  isProposalEscalationKind,
  isWikiWizAiSettingsPersistenceMode,
  isWikiWizRpcMethod,
  parseProposalHumanBriefLlmOutput,
  PROPOSAL_BRIEF_FIELD_MAX_CHARS,
  PROPOSAL_ESCALATION_KINDS,
   resolveProposalEscalationKind,
  shouldEscalateCaptureToHumanInbox,
  shouldFlattenSingleSpineTopic,
  SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS,
  stripCaptureProvenanceFooter,
  SWEEPER_ROUTINE_LABEL_EN,
  SWEEPER_ROUTINE_LABEL_ZH,
  SWEEPER_UNSCHEDULED_LABEL_EN,
  SWEEPER_UNSCHEDULED_LABEL_ZH,
  WIKIWIZ_AI_SETTINGS_PERSISTENCE_MODES,
} from "../../src/contracts/index.js";
import type {
  AiSettingsGetParams,
  AiSettingsGetResult,
  AiSettingsUpdateParams,
  AiSettingsUpdateResult,
  DshConfigEditorService,
  DshHostContext,
  InboxProposalItem,
  MetabolismRunNowResult,
  PendingProposalSummary,
  ProposalHumanBrief,
  SweeperScheduleState,
  TelemetryCatchUpResult,
  WikiWizAiSettings,
  WikiWizRpcClient,
  WikiWizSpineProps,
} from "../../src/contracts/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../..");
const REPO_ROOT = (() => {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, "wiki"))) return override;
  const fallback = path.resolve(PLUGIN_ROOT, "../..");
  return fs.existsSync(path.join(fallback, "wiki")) ? fallback : "";
})();

describe("Sprint 7 Contracts: D010, 3-Tier Spine Helpers, Inbox Brief, Sweeper & AI Model/Token Settings (`WOS-63`)", () => {
  it("verifies D010 and updated governed wiki docs (zero em dashes, nav_title <= 34 chars, zero tool-tag leaks)", (t) => {
    if (REPO_ROOT.length === 0) {
      t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
      return;
    }
    const d010Path = path.join(
      REPO_ROOT,
      "wiki/decisions/D010-sidebar-hierarchy-human-review-brief-sweeper-and-ai-controls.md",
    );
    assert.equal(fs.existsSync(d010Path), true, "expected D010 decision file in wiki/decisions/");
    const d010Raw = fs.readFileSync(d010Path, "utf8");
    assert.match(
      d010Raw,
      /^id:\s*D010-sidebar-hierarchy-human-review-brief-sweeper-and-ai-controls$/mu,
    );
    assert.match(d010Raw, /^status:\s*ratified-decision$/mu);
    assert.match(d010Raw, /^nav_title:\s*"D010 · Inbox, Sweeper & AI"$/mu);
    assert.match(d010Raw, /^topic:\s*"DSH plugin & UI"$/mu);
    assert.match(d010Raw, /flatten_single_topic_chapters:\s*true/);
    assert.match(d010Raw, /scoped_topic_expansion_keys:\s*true/);
    assert.match(d010Raw, /propagate_pending_dots_to_collapsed_parents:\s*true/);
    assert.match(d010Raw, /inbox_nav_label:\s*"Inbox"/);
    assert.match(d010Raw, /sweeper_routine_label:\s*"Sweeper"/);
    assert.match(d010Raw, /auto_capture_default_enabled:\s*true/);
    assert.match(d010Raw, /capture_prose_forbids_tool_tags:\s*true/);
    assert.match(d010Raw, /proposal_summary_mid_sentence_truncation:\s*false/);
    assert.equal(d010Raw.includes("\u2014"), false, "D010 prose must contain zero em dashes");

    const principlesRaw = fs.readFileSync(
      path.join(REPO_ROOT, "wiki/principles/principles-core-philosophy.md"),
      "utf8",
    );
    assert.match(
      principlesRaw,
      /\[\[D010-sidebar-hierarchy-human-review-brief-sweeper-and-ai-controls\]\]/,
    );
    assert.equal(
      /Captured live via `?wikiwiz_capture`?/iu.test(principlesRaw),
      false,
      "principles-core-philosophy.md must contain zero Captured live via wikiwiz_capture tags",
    );
    assert.equal(principlesRaw.includes("\u2014"), false);

    const uiSpecRaw = fs.readFileSync(
      path.join(REPO_ROOT, "wiki/specs/spec-human-ui-and-reading-ergonomics.md"),
      "utf8",
    );
    assert.match(uiSpecRaw, /inbox_nav_label:\s*"Inbox"/);
    assert.match(uiSpecRaw, /sweeper_routine_label:\s*"Sweeper"/);
    assert.match(uiSpecRaw, /flatten_single_topic_chapters:\s*true/);
    assert.equal(uiSpecRaw.includes("\u2014"), false);

    const playbookRaw = fs.readFileSync(
      path.join(REPO_ROOT, "wiki/playbooks/playbook-session-and-receipt-harvesting.md"),
      "utf8",
    );
    assert.match(playbookRaw, /^nav_title:\s*"Session capture & Sweeper"$/mu);
    assert.match(playbookRaw, /Sweeper/);
    assert.equal(playbookRaw.includes("\u2014"), false);
  });

  it("locks Sprint 7 spine helpers, Inbox/Sweeper labels, and ai.settings.get / ai.settings.update wire contracts", () => {
    assert.deepEqual(SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS, ["why-we-build"]);
    assert.equal(INBOX_NAV_LABEL_EN, "Inbox");
    assert.equal(INBOX_NAV_LABEL_ZH, "收件箱");
    assert.equal(SWEEPER_ROUTINE_LABEL_EN, "Sweeper");
    assert.equal(SWEEPER_ROUTINE_LABEL_ZH, "清扫器");
    assert.equal(SWEEPER_UNSCHEDULED_LABEL_EN, "Manual");
    assert.equal(SWEEPER_UNSCHEDULED_LABEL_ZH, "手动");

    // Scoped topic expansion keys prevent cross-chapter subcategory collisions
    assert.equal(
      formatScopedSpineTopicKey("decisions", "topic:core-engine"),
      "decisions/topic:core-engine",
    );
    assert.equal(
      formatScopedSpineTopicKey("live-systems", "topic:core-engine"),
      "live-systems/topic:core-engine",
    );
    assert.notEqual(
      formatScopedSpineTopicKey("decisions", "topic:core-engine"),
      formatScopedSpineTopicKey("live-systems", "topic:core-engine"),
    );
    assert.equal(
      formatScopedSpineTopicKey("decisions", "decisions/topic:core-engine"),
      "decisions/topic:core-engine",
      "already-scoped keys must be idempotent",
    );

    // Single-subcategory chapters flatten (`<= 1`), multi-subcategory chapters show folders (`>= 2`)
    assert.equal(shouldFlattenSingleSpineTopic(0), true);
    assert.equal(shouldFlattenSingleSpineTopic(1), true);
    assert.equal(shouldFlattenSingleSpineTopic(2), false);
    assert.equal(shouldFlattenSingleSpineTopic(5), false);

    // AI settings constants & RPC methods
    assert.equal(DEFAULT_AUTO_CAPTURE_ENABLED, true);
    assert.deepEqual(WIKIWIZ_AI_SETTINGS_PERSISTENCE_MODES, [
      "dsh-config",
      "workspace-telemetry",
      "memory",
    ]);
    for (const mode of WIKIWIZ_AI_SETTINGS_PERSISTENCE_MODES) {
      assert.equal(isWikiWizAiSettingsPersistenceMode(mode), true);
    }
    assert.equal(isWikiWizAiSettingsPersistenceMode("file"), false);
    assert.equal(isWikiWizRpcMethod("ai.settings.get"), true);
    assert.equal(isWikiWizRpcMethod("ai.settings.update"), true);

    // Compile-time structural check across all Sprint 7 Host/Client/SDK contracts
    const verifyContracts = (
      ctx: DshHostContext,
      client: WikiWizRpcClient,
      spine: WikiWizSpineProps,
      getParams: AiSettingsGetParams,
      updateParams: AiSettingsUpdateParams,
      aiSettings: WikiWizAiSettings,
      catchUp: TelemetryCatchUpResult,
      runResult: MetabolismRunNowResult,
      inboxItem: InboxProposalItem,
      pendingSummary: PendingProposalSummary,
    ): string => {
      const editor: DshConfigEditorService | undefined = ctx.get?.("configEditor");
      const entry = ctx.fiber?.entry;
      const getRes: Promise<AiSettingsGetResult> | undefined = client.getAiSettings?.(getParams);
      const updRes: Promise<AiSettingsUpdateResult> | undefined =
        client.updateAiSettings?.(updateParams);
      void client.call("ai.settings.get", getParams);
      void client.call("ai.settings.update", updateParams);
      spine.onAiSettingsUpdated?.(aiSettings);
      const sweeper: SweeperScheduleState | undefined = catchUp.sweeperSchedule;
      const brief: ProposalHumanBrief | undefined =
        inboxItem.humanBrief ?? pendingSummary.humanBrief;
      return `${Boolean(editor)}:${Boolean(entry)}:${Boolean(getRes)}:${Boolean(updRes)}:${sweeper?.scheduled ?? false}:${runResult.contradictionCount ?? 0}:${brief?.escalationKind ?? "none"}`;
    };
    assert.equal(typeof verifyContracts, "function");
  });

  it("strips legacy Captured live via wikiwiz_capture footers cleanly without damaging surrounding Markdown", () => {
    const legacyPatch = [
      "---",
      "id: principles-core-philosophy",
      "type: principle",
      "status: active-truth",
      "---",
      "",
      "# WikiWiz Core Principles",
      "",
      "## Captured working note",
      "",
      "Isolate architecture and shared contracts into small Frontier issues.",
      "",
      "Captured live via `wikiwiz_capture` (decision-hint).",
      "",
    ].join("\n");

    const stripped = stripCaptureProvenanceFooter(legacyPatch);
    assert.equal(stripped.includes("wikiwiz_capture"), false);
    assert.match(stripped, /Isolate architecture and shared contracts into small Frontier issues\./);
    assert.equal(stripped.endsWith("\n"), true);

    const unbackticked = " Plain summary.\n\nCaptured live via wikiwiz_capture (working-note)";
    assert.equal(stripCaptureProvenanceFooter(unbackticked), " Plain summary.");
  });

  it("enforces D010 Materiality Escalation Gate (routine exploratory notes stay autonomous; human-governed or targeted edits escalate)", () => {
    // Routine autonomous captures stay out of the human Inbox (`D010` + `D015`)
    assert.equal(
      shouldEscalateCaptureToHumanInbox({
        kind: "working-note",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
      }),
      false,
    );
    assert.equal(
      shouldEscalateCaptureToHumanInbox({
        kind: "design-research",
        candidateNodeType: "evidence",
      }),
      false,
    );

    // `D015`: `landmine-trap` and `decision-hint` always escalate into `Inbox` even without `targetNodeId`
    assert.equal(
      shouldEscalateCaptureToHumanInbox({
        kind: "landmine-trap",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "exploratory",
      }),
      true,
    );
    assert.equal(
      shouldEscalateCaptureToHumanInbox({
        kind: "decision-hint",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "exploratory",
      }),
      true,
    );

    // Targeting an existing canonical node always escalates
    assert.equal(
      shouldEscalateCaptureToHumanInbox({
        kind: "working-note",
        candidateNodeType: "note",
        targetNodeId: "principles-core-philosophy",
      }),
      true,
    );
    // Human-Ratified Zone types always escalate
    for (const governedType of [
      "vision",
      "principle",
      "decision",
      "strategic-bet",
      "non-goal",
      "spec",
    ] as const) {
      assert.equal(
        shouldEscalateCaptureToHumanInbox({
          kind: "decision-hint",
          candidateNodeType: governedType,
          candidateEpistemicStatus: "exploratory",
        }),
        true,
        `expected ${governedType} to escalate to human Inbox`,
      );
    }
    // Promoting directly to active-truth or flagging a contradiction escalates
    assert.equal(
      shouldEscalateCaptureToHumanInbox({
        kind: "landmine-trap",
        candidateNodeType: "landmine",
        candidateEpistemicStatus: "active-truth",
      }),
      true,
    );
    assert.equal(
      shouldEscalateCaptureToHumanInbox({
        kind: "working-note",
        candidateNodeType: "note",
        flagsContradiction: true,
      }),
      true,
    );
  });

  it("builds uncut 4-Part Human Review Briefs without 150/220-char mid-sentence truncation or mechanical title echoes", () => {
    assert.ok(PROPOSAL_BRIEF_FIELD_MAX_CHARS >= 1000);
    for (const kind of PROPOSAL_ESCALATION_KINDS) {
      assert.equal(isProposalEscalationKind(kind), true);
    }
    assert.equal(isProposalEscalationKind("minor-note"), false);

    assert.equal(
      resolveProposalEscalationKind({
        operation: "supersede-node",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
      }),
      "supersedes-prior-ruling",
    );
    assert.equal(
      resolveProposalEscalationKind({
        operation: "flag-needs-review",
        candidateNodeType: "spec",
        candidateEpistemicStatus: "active-truth",
      }),
      "contradiction-or-drift",
    );

    // Exact regression test for the screenshot in UnstructuredThoughts_2026_12_07.docx:
    // ~310-character rationale that previously cut off with `...` after ~150/220 chars and echoed "Adds a new landmine document..."
    const longRationale =
      "When context_compile is called with an empty scopes array, the compiler places L0 topic-index signatures inside pack.workspaceMap while leaving pack.entries empty, so callers inspecting pack.entries alone mistakenly treat a populated vault as empty.";

    const brief = buildDeterministicProposalHumanBrief({
      operation: "create-node",
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "landmine-zero-scope-workspacemap",
      targetTitle: "A Zero-Scope Context Pack Puts Its Content in workspaceMap, Not entries",
      producerId: "dsh-session",
      rationale: `Adds a new landmine document: "A Zero-Scope Context Pack Puts Its Content in workspaceMap, Not entries". ${longRationale}`,
      proposedMarkdown: [
        "---",
        "id: landmine-zero-scope-workspacemap",
        "type: landmine",
        "status: active-truth",
        "---",
        "",
        "# A Zero-Scope Context Pack Puts Its Content in workspaceMap, Not entries",
        "",
        longRationale,
        "",
        "Captured live via `wikiwiz_capture` (landmine-trap).",
      ].join("\n"),
      scopes: ["path:packages/core/**", "domain:context-compiler"],
    });

    assert.equal(brief.escalationKind, "promotes-active-truth");
    assert.equal(
      brief.proposedChange.startsWith("Adds a new"),
      false,
      "proposedChange must never echo the mechanical Adds a new <type> document prefix",
    );
    assert.equal(
      brief.proposedChange.includes("…"),
      false,
      "proposedChange must not truncate a 260-char explanation mid-sentence with an ellipsis",
    );
    assert.ok(
      brief.proposedChange.includes("mistakenly treat a populated vault as empty."),
      "full sentence tail must survive intact",
    );
    assert.equal(brief.proposedChange.includes("wikiwiz_capture"), false);
    assert.match(brief.context, /coding conversation/i);
    assert.match(brief.whyItMatters, /guardrail checks/i);
    assert.match(brief.whyHumanNeeded, /active truth|sign-off/i);

    // LLM prompt + parser round-trip
    const prompt = buildProposalHumanBriefPrompt({
      operation: "patch-node",
      candidateNodeType: "principle",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "principles-core-philosophy",
      targetTitle: "WikiWiz Core Principles",
      targetNodeExists: true,
      producerId: "dsh-session-distiller",
      rationale: "Clarify Frontier vs Economy sprint planning.",
      proposedMarkdown: "# WikiWiz Core Principles\n\nKeep Frontier issues small.",
      currentMarkdown: "# WikiWiz Core Principles\n\nRoute by task difficulty.",
      scopes: ["domain:wizos"],
    });
    assert.equal(prompt.purpose, "wikiwiz-proposal-human-brief");
    assert.equal(prompt.system.includes("Captured live via wikiwiz_capture"), true);

    const parsed = parseProposalHumanBriefLlmOutput(
      `<proposal_human_brief>${JSON.stringify({
        context: "Surfaced while planning Sprint 7 in a DSH session.",
        proposedChange:
          'Updates "WikiWiz Core Principles". Clarifies that Frontier tickets lock contracts while Economy tickets run implementation.',
        whyItMatters: "Prevents expensive Frontier token burn on routine implementation waves.",
        whyHumanNeeded:
          "Modifies an approved core principle — only a human owner can ratify changes to project principles.",
      })}</proposal_human_brief>`,
      "updates-canonical-doc",
    );
    assert.ok(parsed !== null);
    assert.equal(parsed.escalationKind, "updates-canonical-doc");
    assert.equal(parsed.proposedChange.startsWith("Updates "), false);
    assert.equal(
      parsed.whyHumanNeeded.includes("\u2014"),
      false,
      "parser must sanitize em dashes into middle dots",
    );
    assert.equal(parseProposalHumanBriefLlmOutput("<proposal_human_brief>{}</proposal_human_brief>"), null);
  });
});
