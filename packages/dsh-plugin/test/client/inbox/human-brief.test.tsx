/**
 * Offline tests for the Uncut 4-Part Human Review Brief (`D010`, `P-WOS-38`, `WOS-66`).
 *
 * Locks the acceptance bar that makes inline proposal review genuinely worth a human's time:
 * 1. zero `220`-char mid-sentence `…` truncation on long rationales,
 * 2. no mechanical `"Adds a new <type> document: <Title>"` headline echo,
 * 3. legacy `Captured live via wikiwiz_capture (...)` footers never reach review prose,
 * 4. `Sweeper` source attribution with backwards-compatible historical producer IDs,
 * 5. Host-supplied briefs win, partial ones fall back to deterministic synthesis.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InboxView } from "@wikiwiz/ui/views/inbox";
import {
  InlineDocumentProposals,
  selectInlineProposals,
} from "@wikiwiz/ui/views/inbox/inline-hunks.js";
import {
  resolveProposalBriefV2,
  resolveProposalHumanBrief,
} from "@wikiwiz/ui/views/inbox/diff.js";
import {
  formatHumanProducerSource,
  formatInlineProposalSourceLabel,
  formatEditorialActionLabel,
  resolveProposalHumanTitle,
} from "@wikiwiz/ui/views/inbox/labels.js";
import { createInboxTranslate } from "@wikiwiz/ui/views/inbox/messages.js";
import type { InboxProposalItem, ProposalHumanBrief } from "../../../src/contracts/rpc.js";
import type { InlineProposalSlotProps } from "../../../src/contracts/views.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  createInboxItem,
  createInboxScope,
  createMockInboxRpc,
  createNavigationSpies,
  PENDING_MARKDOWN,
} from "./mock-rpc.js";
import { createInboxProps, settle } from "./test-utils.js";

const TARGET_NODE = "decision-ratification-inbox";

/** A single > 300-char sentence: the old `220`-char clamp used to cut this off mid-sentence. */
const LONG_RATIONALE =
  "Sweeper compared the shipped D010 decision against the release checklist and found that the human review brief must state the four review parts explicitly, that the scroll target must center the focused draft without stealing typing focus, and that legacy capture footers must never leak into human-readable prose, so this proposal records the precise wording reviewers will read.";

const LEGACY_FOOTER_MARKDOWN = [
  "---",
  "id: decision-ratification-inbox",
  "type: decision",
  "status: active-truth",
  "owners: [john]",
  "---",
  "",
  "# Ratification Inbox",
  "",
  "Humans triage staged Context Diff proposals before any of them can become canonical truth.",
  "",
  "Captured live via `wikiwiz_capture` (decision-hint).",
  "",
].join("\n");

function itemWith(overrides: Partial<InboxProposalItem> = {}): InboxProposalItem {
  const base = createInboxItem();
  return { ...base, ...overrides };
}

function itemWithProposed(
  rawMarkdown: string,
  overrides: Partial<InboxProposalItem> = {},
): InboxProposalItem {
  const base = createInboxItem();
  return {
    ...base,
    proposal: { ...base.proposal, proposedMarkdown: rawMarkdown },
    currentTargetNode: base.currentTargetNode
      ? { ...base.currentTargetNode, rawMarkdown: PENDING_MARKDOWN }
      : null,
    ...overrides,
  };
}

function createInlineProps(
  rpc: InlineProposalSlotProps["rpc"],
  overrides: Partial<InlineProposalSlotProps> = {},
): InlineProposalSlotProps {
  return {
    rpc,
    scope: createInboxScope(),
    targetNodeId: TARGET_NODE,
    currentNode: null,
    locale: "en",
    t: (key: string) => key,
    ...overrides,
  };
}

async function mountInlineCard(
  item: InboxProposalItem,
  overrides: Partial<InlineProposalSlotProps> = {},
) {
  const mock = createMockInboxRpc({ items: [item] });
  const { navigation } = createNavigationSpies();
  const mounted = mountTestComponent(
    InlineDocumentProposals,
    createInlineProps(mock.client, {
      navigation,
      initialProposals: [item],
      ...overrides,
    }),
  );
  await settle(mounted);
  return { mock, mounted };
}

describe("Compact 1-Pill + 2-Part Brief (`D020`, `WOS-140`)", () => {
  it("renders briefV2 summary with zero 4-part boilerplate and zero mid-sentence ellipsis when supplied", async () => {
    assert.ok(LONG_RATIONALE.length > 300, "fixture is genuinely long");

    const item = itemWithProposed(PENDING_MARKDOWN, {
      plainSummary: LONG_RATIONALE,
      briefV2: {
        reasonPill: "rule-update",
        originLabel: "Sweeper",
        summary: LONG_RATIONALE,
        impactLines: [],
        defaultComparisonMode: "proposed",
        groupKey: TARGET_NODE,
      },
    });
    const brief = resolveProposalBriefV2({ item, title: "Ratification inbox" });
    assert.equal(brief.summary, LONG_RATIONALE);
    assert.equal(brief.summary.includes("…"), false, "no truncated tail");

    const { mounted } = await mountInlineCard(item);
    const summaryEl = mounted.findByAttr("data-brief-summary", "true");
    assert.ok(summaryEl);
    const text = mounted.textContent(summaryEl);
    assert.equal(text, LONG_RATIONALE);
    assert.ok(text.length > 300, "rendered prose is not clipped");
    assert.match(text, /precise wording reviewers will read\.$/u);
    assert.equal(mounted.findByAttr("data-brief-field", "context"), null, "no 4-part Context boilerplate");
    assert.equal(mounted.findByAttr("data-brief-field", "why-it-matters"), null, "no Why it matters filler");
    assert.equal(mounted.findByAttr("data-brief-field", "why-human-needed"), null, "no Why this needs your call filler");
  });

  it("strips legacy `Captured live via wikiwiz_capture` footers from brief and preview prose", async () => {
    const item = itemWithProposed(LEGACY_FOOTER_MARKDOWN, {
      plainSummary: [
        "Sweeper flagged that the ratification brief needs a grounded impact line.",
        "Captured live via `wikiwiz_capture` (working-note).",
      ].join("\n"),
    });

    const brief = resolveProposalHumanBrief({ item, title: "Ratification inbox" });
    assert.equal(brief.proposedChange.includes("wikiwiz_capture"), false);

    const { mounted } = await mountInlineCard(item);
    const summaryEl = mounted.findByAttr("data-brief-summary", "true");
    assert.ok(summaryEl);
    assert.equal(mounted.textContent(summaryEl).includes("wikiwiz_capture"), false);

    const afterText = mounted.textContent(
      mounted.findByAttr("data-compare-after", "true") ??
        mounted.findByAttr("data-inline-proposed-prose", "true"),
    );
    assert.equal(afterText.includes("wikiwiz_capture"), false);
    assert.match(afterText, /Humans triage staged Context Diff proposals/u);
  });

  it("prefers a complete Host-supplied brief and falls back when it is partial", () => {
    const supplied: ProposalHumanBrief = {
      context: "Captured from a coding conversation covering domain:governance.",
      proposedChange: "Adds an explicit why-it-matters line to the ratification brief.",
      whyItMatters: "Keeps future reviewers from re-litigating the same trade-off.",
      whyHumanNeeded: "This modifies an approved decision, so a human must sign off.",
      escalationKind: "updates-canonical-doc",
    };
    const withBrief = resolveProposalHumanBrief({
      item: itemWith({ humanBrief: supplied }),
      title: "Ratification inbox",
    });
    assert.deepEqual(withBrief, supplied);

    const partial = resolveProposalHumanBrief({
      item: itemWith({
        humanBrief: { ...supplied, whyHumanNeeded: "" },
      }),
      title: "Ratification inbox",
    });
    assert.notEqual(partial.whyHumanNeeded, "");
    assert.match(partial.context, /Sweeper/u);

    const invalidKind = resolveProposalHumanBrief({
      item: itemWith({
        humanBrief: { ...supplied, escalationKind: "not-a-kind" as never },
      }),
      title: "Ratification inbox",
    });
    assert.equal(invalidKind.escalationKind, "updates-canonical-doc");
  });

  it("derives the brief deterministically per producer when the Host supplies none", () => {
    const sweeper = resolveProposalBriefV2({
      item: itemWith(),
      title: "Ratification inbox",
    });
    assert.equal(sweeper.originLabel, "Sweeper");
    assert.equal(sweeper.reasonPill, "rule-update");

    const session = resolveProposalBriefV2({
      item: itemWith({
        proposal: { ...createInboxItem().proposal, producerId: "dsh-session-abc" },
      }),
      title: "Ratification inbox",
    });
    assert.equal(session.originLabel, "From chat");

    const human = resolveProposalBriefV2({
      item: itemWith({
        proposal: { ...createInboxItem().proposal, producerId: "atlas-editor" },
      }),
      title: "Ratification inbox",
    });
    assert.equal(human.originLabel, "Your edit");
  });
});

describe("Sweeper source attribution (`D010`, `WOS-66`)", () => {
  const en = createInboxTranslate(undefined, "en");
  const zh = createInboxTranslate(undefined, "zh");

  it("renders `Sweeper` / `清扫器` for the renamed metabolism routine", () => {
    assert.equal(formatHumanProducerSource("sweeper", "economy", en), "Sweeper");
    assert.equal(formatHumanProducerSource("metabolism-sweeper", "economy", en), "Sweeper");
    assert.equal(formatHumanProducerSource("sweeper", "economy", zh), "清扫器");
    assert.equal(
      formatInlineProposalSourceLabel("sweeper", "economy", en),
      "Proposed · Sweeper",
    );
  });

  it("maps historical harvester and gardener producer ids to Sweeper", () => {
    assert.equal(formatHumanProducerSource("daily-harvester", "economy", en), "Sweeper");
    assert.equal(formatHumanProducerSource("weekly-gardener", "economy", en), "Sweeper");
    assert.equal(
      formatInlineProposalSourceLabel("daily-harvester", "economy", en),
      "Proposed overnight · Sweeper",
    );
    assert.equal(formatHumanProducerSource("daily-harvester", "economy", zh), "清扫器");
    assert.equal(formatHumanProducerSource("weekly-gardener", "economy", zh), "清扫器");
  });

  it("localizes D020 reason pills in English and Chinese", () => {
    assert.equal(en("pillNewDecision"), "New decision");
    assert.equal(en("pillRuleUpdate"), "Rule update");
    assert.equal(zh("pillNewDecision"), "新决策");
    assert.equal(zh("pillRuleUpdate"), "规则更新");
  });
});

describe("Inspection pane 1-pill + 2-part Brief (`D020`, `WOS-140`)", () => {
  it("renders the 1-pill + 2-part brief and zero 4-part boilerplate in the queue inspector", async () => {
    const item = createInboxItem();
    const mock = createMockInboxRpc({ items: [item] });
    const { navigation } = createNavigationSpies();
    const mounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: mock.client,
        scope: createInboxScope(),
        navigation,
        selectedProposalId: "prop-101",
        onSelectProposal: () => {},
      }),
    );
    await settle(mounted);

    const summary = mounted.findByAttr("data-inline-change-summary", "true");
    assert.ok(summary);
    assert.equal(summary.props["data-inbox-brief-v2"], "true");
    assert.ok(mounted.findByAttr("data-brief-summary", "true"));
    assert.ok(mounted.findByAttr("data-proposal-reason-pill", "rule-update"));
    for (const retired of ["context", "proposed-change", "why-it-matters", "why-human-needed"]) {
      assert.equal(mounted.findByAttr("data-brief-field", retired), null, `${retired} is retired`);
    }
    assert.equal(mounted.findByAttr("data-inline-summary-headline", "true"), null);
    assert.doesNotMatch(mounted.textContent(summary), /Adds a new/u);
  });

  it("keeps the editorial action label and human title helpers unchanged", () => {
    const item = createInboxItem();
    const en = createInboxTranslate(undefined, "en");
    assert.equal(formatEditorialActionLabel(item.proposal.operation, "decision", en), "Update Decision");
    assert.equal(resolveProposalHumanTitle(item), "Ratification inbox");
    assert.equal(selectInlineProposals([item], TARGET_NODE).length, 1);
  });
});
