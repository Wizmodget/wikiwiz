/**
 * Offline Unit & Interaction Suite for `WikiWizSpine` (`WOS-26` / `WOS-65`).
 *
 * Verifies:
 * 1. Top `Search or ask... · /` trigger pill opening the Search palette (`WOS-37`).
 * 2. `Inbox` row (renamed from `Catch up` in `D010`) count pill shown *only* for fresh
 *    (`baseFreshness !== "stale-base"`) proposals awaiting a human call; context misses and stale
 *    drafts never raise it (`D007`, `WOS-48`).
 * 3. Sentence-case chapters (*Foundations*, *Live systems*, *Decisions*, *Guardrails*, and
 *    *Future direction* / *Working notes* only when non-empty) obeying Dark-Cockpit signal discipline:
 *    - settled `active-truth` / `ratified-decision` + `shipped` (or unset) items render zero badges;
 *    - documents with pending proposals show a 6px accent dot (`data-spine-proposal-dot="true"`);
 *    - only non-baseline items (*In progress*, *Draft*, *Needs review*, *Superseded*) show subtle text.
 * 4. Internal `Blind spots` rows (`N misses`, raw `ScopeSelector` globs) are fully retired from
 *    primary navigation (`WOS-48`).
 * 5. 1-line Sweeper footer (`● Sweeper · Manual` + `Run`) calling `metabolism.runNow` through
 *    `idle -> running -> completed` (`N new drafts` / `Up to date`, with full receipt in `title`)
 *    and `error -> Retry`, plus a real clock time only when a scheduled task is genuinely active (`D010`).
 * 6. Sprint 7 (`D010`) navigation: `why-we-build` opens by default, single-subcategory chapters
 *    flatten, subcategory keys are chapter-scoped (`decisions/topic:core-engine`), and fresh
 *    pending dots bubble onto collapsed categories and subcategories.
 * 7. Sprint 7 (`D010`) transparency: the Background AI popover toggles `Auto-capture from chats`
 *    and re-picks the `Background AI model` through `ai.settings.get` / `ai.settings.update`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveSpineNavTitle } from "@wikiwiz/ui/design-system/human-labels.js";
import {
  resolveSweeperFooterText,
  resolveSweeperFooterTooltip,
} from "@wikiwiz/ui/views/catchup/model.js";
import { WikiWizSpine } from "@wikiwiz/ui/views/catchup/spine.js";
import type {
  MetabolismRunNowResult,
  NodeCatalogItem,
  WikiWizAiSettings,
} from "../../../src/contracts/rpc.js";
import type { WikiWizSpineTarget } from "../../../src/contracts/views.js";
import {
  mountTestComponent,
  type MountedTestTree,
  type RenderedNode,
} from "../../helpers/vnode-harness.js";
import {
  CATCHUP_BASE_CATALOG,
  createMockRpcClient,
  MOCK_ACTIVE_SCOPE,
  makeAiSettings,
  makeCatchUpResult,
  makeRunNowResult,
  SAMPLE_PENDING_PROPOSALS,
  SAMPLE_STALE_PROPOSAL,
  SAMPLE_WORKING_NOTE,
} from "./fixtures.js";

/** Recursively reports whether any descendant carries `attr === value` (`D010` dot bubbling). */
function subtreeHasAttr(node: RenderedNode | null | undefined, attr: string, value: unknown): boolean {
  if (node === null || node === undefined || typeof node === "string") {
    return false;
  }
  if (node.props[attr] === value) {
    return true;
  }
  return node.children.some((child) => subtreeHasAttr(child, attr, value));
}

/**
 * `D009` / `WOS-60` / `D010`: only `why-we-build` starts open and every topic folder starts closed.
 * Tests that assert on document rows expand each section through its own toggle, exercising the
 * real user gesture.
 */
async function expandAllSections(
  mounted: MountedTestTree<Record<string, any>>,
): Promise<void> {
  for (let pass = 0; pass < 8; pass += 1) {
    const collapsed = mounted
      .findAll((el) => "data-spine-chapter-toggle" in el.props)
      .filter((el) => el.props["aria-expanded"] === false);
    if (collapsed.length === 0) {
      break;
    }
    collapsed[0]!.props.onClick();
    await mounted.flushEffects();
  }
  for (let pass = 0; pass < 16; pass += 1) {
    const collapsed = mounted
      .findAll((el) => "data-spine-topic-toggle" in el.props)
      .filter((el) => el.props["aria-expanded"] === false);
    if (collapsed.length === 0) {
      break;
    }
    collapsed[0]!.props.onClick();
    await mounted.flushEffects();
  }
}

describe("WikiWizSpine — Quiet Dark-Cockpit Chapter Spine (`WOS-26`)", () => {
  it("renders the Search or ask... · / trigger, Inbox count pill only when > 0, and hides Working notes when empty", async () => {
    let cmdkCalls = 0;
    const selectedTargets: WikiWizSpineTarget[] = [];
    const catchUpData = makeCatchUpResult();

    const mounted = mountTestComponent(WikiWizSpine, {
      rpc: createMockRpcClient(),
      scope: MOCK_ACTIVE_SCOPE,
      activeTarget: { kind: "catchup" },
      onSelectTarget: (target) => selectedTargets.push(target),
      onOpenCmdk: () => {
        cmdkCalls += 1;
      },
      catalogItems: CATCHUP_BASE_CATALOG,
      catchUpData,
    });

    // 1. Top `Search or ask... · /` trigger pill (`WOS-37` replaced the `⌘K` hint)
    const cmdkTrigger = mounted.findByAttr("data-spine-action", "open-cmdk");
    assert.ok(cmdkTrigger);
    assert.equal(mounted.textContent(cmdkTrigger), "Search or ask... · /");
    cmdkTrigger.props.onClick();
    assert.equal(cmdkCalls, 1);

    // 2. `Inbox` row (renamed from `Catch up` in `D010`) shows a count pill for the 2 fresh
    // proposals only (misses never count)
    const catchUpRow = mounted.findByAttr("data-spine-target", "catchup");
    assert.ok(catchUpRow);
    assert.equal(catchUpRow.props["aria-current"], "page");
    assert.match(
      mounted.textContent(catchUpRow),
      /^Inbox/,
      "the top-level row reads Inbox, not Catch up",
    );
    const badge = mounted.findByAttr("data-spine-catchup-badge", "true");
    assert.ok(badge);
    assert.equal(mounted.textContent(badge), "2");

    // 3. Sentence-case core chapters render; `Future direction` & `Working notes` hide when empty
    const chapterIds = mounted
      .findAll((el) => "data-spine-chapter" in el.props)
      .map((el) => String(el.props["data-spine-chapter"]));
    assert.deepEqual(chapterIds, [
      "why-we-build",
      "live-systems",
      "decisions",
      "guardrails",
    ]);

    const spineText = mounted.textContent();
    assert.ok(spineText.includes("Foundations"));
    assert.ok(spineText.includes("Live systems"));
    assert.ok(spineText.includes("Decisions"));
    assert.ok(spineText.includes("Guardrails"));
    assert.ok(
      !spineText.includes("Future direction"),
      "Future direction chapter must hide when 0 strategic-bet items exist",
    );
    assert.ok(
      !spineText.includes("Working notes"),
      "Working notes chapter must hide when 0 notes/work-refs exist",
    );
    assert.ok(!spineText.includes("—"), "Spine chrome must contain zero em dashes");

    // `D010` (`WOS-65`): `why-we-build` opens on a fresh boot so newcomers see orientation
    // immediately, while every engineering chapter still starts closed behind a crisp chevron.
    for (const chapterId of chapterIds) {
      const toggle = mounted.findByAttr("data-spine-chapter-toggle", chapterId)!;
      assert.equal(
        toggle.props["aria-expanded"],
        chapterId === "why-we-build",
        `${chapterId} default expansion follows SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS`,
      );
    }
    const chevrons = mounted.findAll((el) => el.props.className === "ww-spine-chevron");
    assert.ok(
      chevrons.length >= chapterIds.length,
      "every tier renders a crisp svg chevron instead of a 10px Unicode caret",
    );
    for (const chevron of chevrons) {
      assert.equal(chevron.props.width, "12");
      assert.equal(chevron.props.height, "12");
      assert.equal(chevron.props.stroke, "currentColor");
      assert.equal(chevron.props.strokeWidth, "1.5");
      assert.equal(chevron.props.strokeLinecap, "round");
      assert.equal(chevron.props.strokeLinejoin, "round");
      assert.equal(chevron.props.fill, "none");
    }
    for (const chapterId of chapterIds) {
      const toggle = mounted.findByAttr("data-spine-chapter-toggle", chapterId)!;
      assert.ok(
        !/\u25B8|\u25BE/u.test(mounted.textContent(toggle)),
        `${chapterId} must not fall back to a Unicode triangle`,
      );
    }
    const chapterCounts = mounted
      .findAll((el) => "data-spine-chapter-count" in el.props)
      .map((el) => Number(el.props["data-spine-chapter-count"]));
    assert.equal(
      chapterCounts.length,
      chapterIds.length,
      "every chapter header reports a quiet tabular item count",
    );

    // Only the default-open orientation chapter reveals rows at rest, and it is single-topic so it
    // flattens (no intermediate subcategory click).
    assert.deepEqual(
      mounted.findAll((el) => "data-spine-doc" in el.props).map((el) => el.props["data-spine-doc"]),
      ["vision-wikiwiz"],
      "closed chapters hide every document row while Foundations shows its flattened rows",
    );
    assert.equal(
      mounted.findByAttr("data-spine-topic-toggle", "topic:strategy-mission"),
      null,
      "a single-subcategory chapter must not render an intermediate subcategory toggle",
    );
    assert.equal(
      mounted
        .findByAttr("data-spine-chapter-list", "why-we-build")!
        .props["data-spine-chapter-flattened"],
      "true",
      "Foundations flattens its single subcategory",
    );
    await expandAllSections(mounted);
    assert.ok(
      mounted.findAll((el) => "data-spine-doc" in el.props).length > 0,
      "opening the chapters reveals their document rows",
    );

    // 4. Re-rendering with `Future direction` + `Working notes` items and `unreadAttentionCount = 0` shows both chapters & suppresses Catch up pill
    const sampleBet: NodeCatalogItem = {
      ...CATCHUP_BASE_CATALOG[0]!,
      id: "bet-future-ui",
      title: "Strategic bet: Future direction navigation",
      type: "strategic-bet",
      layer: "choices",
      delivery: "planned",
      relativePath: "wiki/strategic-bets/bet-future-ui.md",
    };
    mounted.rerender({
      rpc: createMockRpcClient(),
      scope: MOCK_ACTIVE_SCOPE,
      activeTarget: { kind: "doc", nodeId: SAMPLE_WORKING_NOTE.id },
      onSelectTarget: (target) => selectedTargets.push(target),
      onOpenCmdk: () => {
        cmdkCalls += 1;
      },
      catalogItems: [...CATCHUP_BASE_CATALOG, sampleBet, SAMPLE_WORKING_NOTE],
      catchUpData,
      unreadAttentionCount: 0,
    });

    assert.equal(
      mounted.findByAttr("data-spine-catchup-badge", "true"),
      null,
      "Catch up count pill must disappear completely when unread count is 0",
    );
    assert.deepEqual(
      mounted
        .findAll((el) => "data-spine-chapter" in el.props)
        .map((el) => String(el.props["data-spine-chapter"])),
      [
        "why-we-build",
        "live-systems",
        "decisions",
        "guardrails",
        "future-direction",
        "working-notes",
      ],
    );
    const futureChapter = mounted.findByAttr("data-spine-chapter", "future-direction");
    assert.ok(futureChapter, "Future direction chapter renders once non-empty");
    assert.ok(mounted.textContent(futureChapter).includes("Future direction"));
    const notesChapter = mounted.findByAttr("data-spine-chapter", "working-notes");
    assert.ok(notesChapter, "Working notes chapter renders once non-empty");
    assert.ok(mounted.textContent(notesChapter).includes("Working notes"));

    await expandAllSections(mounted);
    const noteRow = mounted.findByAttr("data-spine-doc", SAMPLE_WORKING_NOTE.id);
    assert.ok(noteRow);
    assert.equal(noteRow.props["aria-current"], "page");
    assert.match(mounted.textContent(noteRow), /Draft/);

    // Clicking Catch up navigates back to `{ kind: "catchup" }`
    mounted.findByAttr("data-spine-target", "catchup")!.props.onClick();
    assert.deepEqual(selectedTargets, [{ kind: "catchup" }]);

    mounted.unmount();
  });

  it("enforces Dark-Cockpit signal discipline: zero badges on settled truth, 6px dot on pending proposals, subtle status text only on non-baseline items", async () => {
    const selectedTargets: WikiWizSpineTarget[] = [];
    const catchUpData = makeCatchUpResult({
      // `spec-sqlite-ddl-v1` is settled (`active-truth` + `shipped`) AND has a fresh pending proposal
      pendingProposals: [...SAMPLE_PENDING_PROPOSALS, SAMPLE_STALE_PROPOSAL],
      pendingTargetNodeIds: [
        ...SAMPLE_PENDING_PROPOSALS.map((proposal) => proposal.targetNodeId),
        SAMPLE_STALE_PROPOSAL.targetNodeId,
      ],
    });

    const mounted = mountTestComponent(WikiWizSpine, {
      rpc: createMockRpcClient(),
      scope: MOCK_ACTIVE_SCOPE,
      activeTarget: { kind: "catchup" },
      onSelectTarget: (target) => selectedTargets.push(target),
      onOpenCmdk: () => {},
      catalogItems: [...CATCHUP_BASE_CATALOG, SAMPLE_WORKING_NOTE],
      catchUpData,
    });

    await expandAllSections(mounted);

    // 1. Settled baseline items without pending proposals (`vision-wikiwiz`, `D001`, `landmine`) have ZERO status text and ZERO dots
    for (const settledId of [
      "vision-wikiwiz",
      "D001-hybrid-git-markdown-storage",
      "landmine-dsh-client-lazy-cjs",
    ]) {
      const row = mounted.findByAttr("data-spine-doc", settledId);
      assert.ok(row, `Expected row for ${settledId}`);
      assert.equal(row.props["data-settled-baseline"], "true");
      const statusChildren = row.children.filter(
        (child) =>
          typeof child !== "string" &&
          child.props.className === "ww-spine-doc-signals",
      );
      assert.equal(
        statusChildren.length,
        0,
        `Settled baseline row ${settledId} must render zero badges or signal spans`,
      );
    }

    // Never render noisy Sprint 1 certification/delivery pills in the spine
    const fullText = mounted.textContent();
    assert.ok(!fullText.includes("Active truth"));
    assert.ok(!fullText.includes("Ratified"));
    assert.ok(!fullText.includes("Shipped"));

    // 2. Settled item WITH pending proposal (`spec-sqlite-ddl-v1`) renders 6px accent dot and zero text badge
    const pendingSqlRow = mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1");
    assert.ok(pendingSqlRow);
    assert.equal(
      mounted.textContent(pendingSqlRow),
      "Disposable SQLite Sidecar Schemas",
      "Pending proposal on settled doc must add a 6px dot without noisy badge text",
    );
    const allDots = mounted.findAll(
      (el) => el.props["data-spine-proposal-dot"] === "true",
    );
    assert.equal(allDots.length, 1);

    // 3. Non-baseline items carry subtle sentence-case status text
    const inProgressRow = mounted.findByAttr(
      "data-spine-doc",
      "spec-human-ui-and-reading-ergonomics",
    );
    assert.ok(inProgressRow);
    assert.match(mounted.textContent(inProgressRow), /In progress$/);

    const needsReviewRow = mounted.findByAttr("data-spine-doc", "arch-flagged-drift");
    assert.ok(needsReviewRow);
    assert.match(mounted.textContent(needsReviewRow), /Needs review$/);

    const draftRow = mounted.findByAttr("data-spine-doc", SAMPLE_WORKING_NOTE.id);
    assert.ok(draftRow);
    assert.match(mounted.textContent(draftRow), /Draft$/);

    const supersededRow = mounted.findByAttr(
      "data-spine-doc",
      "D004-spine-first-left-sidebar-surface",
    );
    assert.ok(supersededRow);
    assert.match(mounted.textContent(supersededRow), /Superseded$/);

    // Clicking a document row selects `{ kind: "doc", nodeId }`
    inProgressRow.props.onClick();
    assert.deepEqual(selectedTargets, [
      { kind: "doc", nodeId: "spec-human-ui-and-reading-ergonomics" },
    ]);

    // Collapsing and re-expanding a chapter works cleanly
    const decisionsToggle = mounted.findByAttr(
      "data-spine-chapter-toggle",
      "decisions",
    );
    assert.ok(decisionsToggle);
    assert.equal(decisionsToggle.props["aria-expanded"], true);
    decisionsToggle.props.onClick();
    await mounted.flushEffects();
    assert.equal(
      mounted.findByAttr("data-spine-doc", "D001-hybrid-git-markdown-storage"),
      null,
    );
    mounted.findByAttr("data-spine-chapter-toggle", "decisions")!.props.onClick();
    await mounted.flushEffects();
    assert.ok(
      mounted.findByAttr("data-spine-doc", "D001-hybrid-git-markdown-storage"),
    );

    mounted.unmount();
  });

  it("retires Blind spots rows and excludes stale-base drafts from accent dots (`WOS-48`)", async () => {
    const catchUpData = makeCatchUpResult({
      pendingProposals: [...SAMPLE_PENDING_PROPOSALS, SAMPLE_STALE_PROPOSAL],
      pendingTargetNodeIds: [
        ...SAMPLE_PENDING_PROPOSALS.map((proposal) => proposal.targetNodeId),
        SAMPLE_STALE_PROPOSAL.targetNodeId,
      ],
    });

    const mounted = mountTestComponent(WikiWizSpine, {
      rpc: createMockRpcClient(),
      scope: MOCK_ACTIVE_SCOPE,
      activeTarget: { kind: "catchup" },
      onSelectTarget: () => {},
      onOpenCmdk: () => {},
      catalogItems: CATCHUP_BASE_CATALOG,
      catchUpData,
    });

    // Internal miss telemetry and raw scope globs never reach primary navigation.
    const fullText = mounted.textContent();
    assert.equal(mounted.findByAttr("data-spine-group", "blind-spots"), null);
    assert.equal(fullText.includes("Blind spots"), false);
    assert.equal(fullText.includes("Billing webhooks domain"), false);
    assert.equal(fullText.includes("domain:billing-webhooks"), false);
    assert.equal(/\b\d+ (?:miss|misses)\b/u.test(fullText), false);

    await expandAllSections(mounted);

    // Only fresh proposals light accent dots. `SAMPLE_STALE_PROPOSAL` targets
    // `spec-human-ui-and-reading-ergonomics`, so that settled-looking row stays quiet.
    const staleTargetRow = mounted.findByAttr(
      "data-spine-doc",
      "spec-human-ui-and-reading-ergonomics",
    );
    assert.ok(staleTargetRow);
    assert.equal(staleTargetRow.props["data-settled-baseline"], "false");
    const staleRowChildren = staleTargetRow.children.filter(
      (child) =>
        typeof child !== "string" &&
        child.props.className === "ww-spine-doc-signals",
    );
    assert.equal(
      staleRowChildren.length,
      1,
      "the non-baseline row still shows its quiet status text, never a proposal dot",
    );

    const freshDotRow = mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1");
    assert.ok(freshDotRow);
    assert.ok(
      freshDotRow.children.some(
        (child) =>
          typeof child !== "string" &&
          child.props.className === "ww-spine-doc-signals",
      ),
      "the fresh proposal target renders the accent-dot signal span",
    );
    assert.equal(
      mounted
        .findAll((el) => el.props["data-spine-proposal-dot"] === "true").length,
      1,
      "only the fresh proposal target carries a 6px accent dot",
    );

    mounted.unmount();
  });

  it("drives the 1-line Sweeper footer across idle, running shimmer, in-place confirmation, and error retry states", async () => {
    let resolveHarvest: ((value: MetabolismRunNowResult) => void) | null = null;
    let rejectHarvest: ((reason: Error) => void) | null = null;
    let runCallCount = 0;
    const completedResults: MetabolismRunNowResult[] = [];

    const rpc = createMockRpcClient({
      onRunNow: () => {
        runCallCount += 1;
        return new Promise<MetabolismRunNowResult>((resolve, reject) => {
          resolveHarvest = resolve;
          rejectHarvest = reject;
        });
      },
    });

    const mounted = mountTestComponent(WikiWizSpine, {
      rpc,
      scope: MOCK_ACTIVE_SCOPE,
      activeTarget: { kind: "catchup" },
      onSelectTarget: () => {},
      onOpenCmdk: () => {},
      catalogItems: CATCHUP_BASE_CATALOG,
      catchUpData: makeCatchUpResult(),
      onHarvesterCompleted: (res) => {
        completedResults.push(res);
      },
    });

    // 1. Idle state (`D010`): `● Sweeper · Manual` + `Run` (never repeating `Sweep` twice). The
    // retired `6:00 am` copy advertised a sweep that was never scheduled, so an unscheduled
    // routine must say `Manual`.
    const footerIdle = mounted.findByAttr("data-spine-harvester", "true");
    assert.ok(footerIdle);
    assert.equal(footerIdle.props["data-harvester-state"], "idle");
    assert.match(mounted.textContent(footerIdle), /● Sweeper · Manual/);
    assert.ok(
      !mounted.textContent(footerIdle).includes("6:00 am"),
      "an unscheduled routine never advertises a clock time",
    );

    const runBtnIdle = mounted.findByAttr("data-spine-action", "run-harvester");
    assert.ok(runBtnIdle);
    assert.equal(mounted.textContent(runBtnIdle), "Run");
    assert.equal(runBtnIdle.props.disabled, false);

    // 2. Click `Run` -> running state with shimmer and disabled button while promise is pending
    const firstClickPromise = Promise.resolve(runBtnIdle.props.onClick());
    assert.equal(runCallCount, 1);

    const footerRunning = mounted.findByAttr("data-spine-harvester", "true")!;
    assert.equal(footerRunning.props["data-harvester-state"], "running");
    assert.equal(footerRunning.props["aria-busy"], true);
    assert.match(mounted.textContent(footerRunning), /● Sweeping\.\.\./);
    assert.equal(
      mounted.textContent(footerRunning).includes("Sweeper · Sweeping"),
      false,
      "running copy must not repeat Sweep twice",
    );
    assert.equal(
      mounted.findByAttr("data-spine-action", "run-harvester")!.props.disabled,
      true,
    );

    // 3. Resolve `metabolism.runNow` -> concise inline confirmation `2 new drafts` with full receipt in `title`
    resolveHarvest!(makeRunNowResult({ statusLine: "Scanned 5 sessions · 2 drafts" }));
    await firstClickPromise;
    await new Promise<void>((r) => setTimeout(r, 0));

    const footerDone = mounted.findByAttr("data-spine-harvester", "true")!;
    assert.equal(footerDone.props["data-harvester-state"], "completed");
    assert.match(
      mounted.textContent(footerDone),
      /● 2 new drafts/,
    );
    assert.equal(
      mounted.findByAttr("role", "status")!.props.title,
      "Scanned 5 sessions · 2 drafts",
      "full detailed receipt stays available in the footer status tooltip",
    );
    assert.equal(
      mounted.findByAttr("data-spine-action", "open-sweeper-inbox"),
      null,
      "redundant Open Inbox footer button is removed",
    );
    assert.equal(completedResults.length, 1);
    assert.equal(
      mounted.findByAttr("data-spine-action", "run-harvester")!.props.disabled,
      false,
    );

    // 4. Trigger a second run that rejects -> `Sweep failed` + `Retry`
    const secondClickPromise = Promise.resolve(
      mounted.findByAttr("data-spine-action", "run-harvester")!.props.onClick(),
    );
    assert.equal(runCallCount, 2);
    rejectHarvest!(new Error("SQLite busy lock"));
    await secondClickPromise;
    await new Promise<void>((r) => setTimeout(r, 0));

    const footerError = mounted.findByAttr("data-spine-harvester", "true")!;
    assert.equal(footerError.props["data-harvester-state"], "error");
    assert.match(mounted.textContent(footerError), /● Sweep failed/);
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-spine-action", "run-harvester")!),
      "Retry",
    );

    mounted.unmount();
  });
});

/**
 * `WOS-37` Sprint 3 scalable-navigation upgrades plus `D009` / `WOS-60` calm defaults: the `Home`
 * row, drag-resizable width, closed-by-default chapters and topic folders, and no inline filter.
 */
describe("WikiWizSpine — Home row, drag resize & closed-by-default folders (`WOS-37` / `WOS-60`)", () => {
  function installFakeWindow(): {
    readonly dispatch: (type: string, event: Record<string, unknown>) => void;
    readonly restore: () => void;
    readonly listenerCount: (type: string) => number;
  } {
    const registry = new Map<string, Array<(event: any) => void>>();
    (globalThis as any).window = {
      addEventListener(type: string, handler: (event: any) => void) {
        const list = registry.get(type) ?? [];
        list.push(handler);
        registry.set(type, list);
      },
      removeEventListener(type: string, handler: (event: any) => void) {
        const list = registry.get(type);
        if (!list) {
          return;
        }
        const index = list.indexOf(handler);
        if (index >= 0) {
          list.splice(index, 1);
        }
      },
    };
    return {
      dispatch(type, event) {
        for (const handler of [...(registry.get(type) ?? [])]) {
          handler(event);
        }
      },
      restore() {
        delete (globalThis as any).window;
      },
      listenerCount(type) {
        return (registry.get(type) ?? []).length;
      },
    };
  }

  function baseProps(
    overrides: Record<string, unknown> = {},
  ): any {
    return {
      rpc: createMockRpcClient(),
      scope: MOCK_ACTIVE_SCOPE,
      activeTarget: { kind: "catchup" },
      onSelectTarget: () => {},
      onOpenCmdk: () => {},
      catalogItems: CATCHUP_BASE_CATALOG,
      catchUpData: makeCatchUpResult(),
      ...overrides,
    };
  }

  it("renders a `Home` row above `Catch up` that navigates to { kind: \"primer\" }", () => {
    const selected: WikiWizSpineTarget[] = [];
    const mounted = mountTestComponent(
      WikiWizSpine,
      baseProps({ onSelectTarget: (target: WikiWizSpineTarget) => selected.push(target) }),
    );

    const primerRow = mounted.findByAttr("data-spine-target", "primer");
    assert.ok(primerRow, "Home row must render");
    assert.equal(mounted.textContent(primerRow), "Home");
    assert.equal(primerRow.props["data-active"], "false");

    // Ordering: `Home` precedes `Inbox` and calm zero-badge `Recent changes` in the rendered tree.
    const navRows = mounted
      .findAll((el) => "data-spine-target" in el.props)
      .map((el) => String(el.props["data-spine-target"]));
    assert.deepEqual(navRows, ["primer", "catchup", "recent-changes"]);
    const recentRow = mounted.findByAttr("data-spine-target", "recent-changes");
    assert.ok(recentRow);
    assert.equal(mounted.textContent(recentRow), "Recent changes");
    assert.equal(
      recentRow.children.some(
        (child) =>
          typeof child !== "string" &&
          String(child.props.className ?? "").includes("ww-spine-count-pill"),
      ),
      false,
      "Recent changes must carry zero sidebar badge (D019)",
    );

    primerRow.props.onClick();
    assert.deepEqual(selected, [{ kind: "primer" }]);

    // Active hydration marks the row as the current page.
    mounted.rerender(
      baseProps({ activeTarget: { kind: "primer" }, onSelectTarget: () => {} }),
    );
    assert.equal(
      mounted.findByAttr("data-spine-target", "primer")!.props["aria-current"],
      "page",
    );

    mounted.unmount();
  });

  it("renders document labels through `resolveSpineNavTitle` rather than raw titles", async () => {
    const mounted = mountTestComponent(WikiWizSpine, baseProps());
    await expandAllSections(mounted);
    const item = CATCHUP_BASE_CATALOG.find(
      (candidate) => candidate.id === "D001-hybrid-git-markdown-storage",
    )!;
    const row = mounted.findByAttr("data-spine-doc", item.id);
    assert.ok(row);
    assert.equal(mounted.textContent(row), resolveSpineNavTitle(item));
    assert.notEqual(mounted.textContent(row), item.title);
    // Full canonical title stays reachable as the hover tooltip.
    assert.equal(row.props.title, item.title);
    mounted.unmount();
  });

  it("drags the 4px handle smoothly within [220, 420] px and resets to 268px on double-click", async () => {
    const fake = installFakeWindow();
    try {
      const widths: number[] = [];
      const mounted = mountTestComponent(
        WikiWizSpine,
        baseProps({ onSpineWidthChange: (next: number) => widths.push(next) }),
      );
      await mounted.flushEffects();

      const aside = mounted.findByAttr("data-wikiwiz-spine", "true");
      assert.ok(aside);
      assert.equal(aside.props.style["--ww-spine-width"], "268px");
      assert.equal(aside.props["data-spine-width-px"], 268);

      const handle = mounted.findByAttr("data-spine-resize-handle", "true");
      assert.ok(handle, "the 4px drag handle must render");
      assert.equal(handle.props.role, "separator");
      assert.equal(handle.props["aria-orientation"], "vertical");
      assert.equal(handle.props["aria-valuemin"], 220);
      assert.equal(handle.props["aria-valuemax"], 420);
      assert.equal(handle.props["aria-valuenow"], 268);

      // 1. Drag right by 60px -> 328px, smoothly reported to the shell.
      handle.props.onMouseDown({ clientX: 300, button: 0 });
      await mounted.flushEffects();
      assert.equal(fake.listenerCount("mousemove"), 1);
      fake.dispatch("mousemove", { clientX: 360 });
      assert.equal(widths.at(-1), 328);
      assert.equal(
        mounted.findByAttr("data-wikiwiz-spine", "true")!.props.style["--ww-spine-width"],
        "328px",
      );

      // 2. Dragging far right clamps at the 420px ceiling.
      fake.dispatch("mousemove", { clientX: 9000 });
      assert.equal(widths.at(-1), 420);

      // 3. Dragging far left clamps at the 220px floor.
      fake.dispatch("mousemove", { clientX: -9000 });
      assert.equal(widths.at(-1), 220);

      // 4. Releasing removes the window listeners and clears the dragging state.
      fake.dispatch("mouseup", {});
      await mounted.flushEffects();
      assert.equal(fake.listenerCount("mousemove"), 0);
      assert.equal(
        mounted.findByAttr("data-wikiwiz-spine", "true")!.props["data-spine-resizing"],
        "false",
      );

      // 5. Double-click resets to the 268px default.
      mounted
        .findByAttr("data-spine-resize-handle", "true")!
        .props.onDoubleClick({ preventDefault() {} });
      assert.equal(widths.at(-1), 268);
      assert.equal(
        mounted.findByAttr("data-wikiwiz-spine", "true")!.props.style["--ww-spine-width"],
        "268px",
      );

      // 6. Keyboard nudging stays inside the band (Shift = 4x step).
      const keyboardHandle = mounted.findByAttr("data-spine-resize-handle", "true")!;
      keyboardHandle.props.onKeyDown({ key: "ArrowRight", preventDefault() {} });
      assert.equal(widths.at(-1), 284);
      keyboardHandle.props.onKeyDown({ key: "ArrowLeft", shiftKey: true, preventDefault() {} });
      assert.equal(widths.at(-1), 220);
      keyboardHandle.props.onKeyDown({ key: "End", preventDefault() {} });
      assert.equal(widths.at(-1), 420);

      mounted.unmount();
    } finally {
      fake.restore();
    }
  });

  it("honors a shell-controlled `spineWidthPx` instead of internal state", async () => {
    const widths: number[] = [];
    const mounted = mountTestComponent(
      WikiWizSpine,
      baseProps({
        spineWidthPx: 320,
        onSpineWidthChange: (next: number) => widths.push(next),
      }),
    );
    await mounted.flushEffects();
    assert.equal(
      mounted.findByAttr("data-wikiwiz-spine", "true")!.props.style["--ww-spine-width"],
      "320px",
    );

    mounted
      .findByAttr("data-spine-resize-handle", "true")!
      .props.onDoubleClick({ preventDefault() {} });
    assert.equal(widths.at(-1), 268);
    // Controlled: the parent owns the value, so the rendered width stays 320px until it updates.
    assert.equal(
      mounted.findByAttr("data-wikiwiz-spine", "true")!.props.style["--ww-spine-width"],
      "320px",
    );
    mounted.unmount();
  });

  it("flattens a single-subcategory or all-singleton chapter and renders folders only when multi-doc topics exist (`D010`, `WOS-199`)", async () => {
    const multiDocCatalog: readonly NodeCatalogItem[] = [
      ...CATCHUP_BASE_CATALOG,
      {
        ...CATCHUP_BASE_CATALOG.find((item) => item.id === "D001-hybrid-git-markdown-storage")!,
        id: "D002-core-engine-index",
        title: "D002: Core Engine Index",
        topic: "Core engine",
        relativePath: "wiki/decisions/D002-core-engine-index.md",
      },
      {
        ...CATCHUP_BASE_CATALOG.find((item) => item.id === "D004-spine-first-left-sidebar-surface")!,
        id: "D005-calm-two-mode-spine",
        title: "D005: Calm Two-Mode Spine",
        topic: "Interface",
        status: "ratified-decision",
        relativePath: "wiki/decisions/D005-calm-two-mode-spine.md",
      },
    ];
    const mounted = mountTestComponent(
      WikiWizSpine,
      baseProps({
        catalogItems: multiDocCatalog,
        expandedChapterIds: ["why-we-build", "decisions", "live-systems", "guardrails"],
      }),
    );

    // *Foundations* owns exactly one subcategory (*Strategy & mission*), so it flattens: the
    // document rows render directly under the category with zero intermediate toggle.
    assert.equal(
      mounted.findByAttr("data-spine-chapter-list", "why-we-build")!.props[
        "data-spine-chapter-flattened"
      ],
      "true",
      "a one-subcategory chapter flattens its rows",
    );
    assert.equal(
      mounted.findByAttr("data-spine-topic-toggle-key", "why-we-build/topic:strategy-mission"),
      null,
      "the flattened chapter renders zero intermediate subcategory buttons",
    );
    assert.ok(
      mounted.findByAttr("data-spine-doc", "vision-wikiwiz"),
      "flattened rows are revealed by the single category click",
    );

    // *Guardrails* is the same shape.
    assert.equal(
      mounted.findByAttr("data-spine-chapter-list", "guardrails")!.props[
        "data-spine-chapter-flattened"
      ],
      "true",
    );
    assert.ok(mounted.findByAttr("data-spine-doc", "landmine-dsh-client-lazy-cjs"));

    // *Decisions* owns two subcategories, so collapsible folders replace the flat list.
    assert.equal(
      mounted.findByAttr("data-spine-chapter-list", "decisions")!.props[
        "data-spine-chapter-flattened"
      ],
      "false",
    );
    assert.ok(mounted.findByAttr("data-spine-topic-toggle-key", "decisions/topic:core-engine"));
    assert.ok(mounted.findByAttr("data-spine-topic-toggle-key", "decisions/topic:interface"));
    assert.equal(
      mounted.findByAttr("data-spine-doc", "D001-hybrid-git-markdown-storage"),
      null,
      "a multi-folder chapter still hides its rows until a folder opens",
    );

    mounted.unmount();
  });

  it("keys subcategory expansion per chapter so a same-named folder never opens in another chapter (`D010`)", async () => {
    const topicToggles: string[] = [];
    const expandedChanges: Array<readonly string[]> = [];
    const multiCoreEngineCatalog: readonly NodeCatalogItem[] = [
      ...CATCHUP_BASE_CATALOG,
      {
        ...CATCHUP_BASE_CATALOG.find((item) => item.id === "D001-hybrid-git-markdown-storage")!,
        id: "D002-core-engine-index",
        title: "D002: Core Engine Index",
        topic: "Core engine",
        relativePath: "wiki/decisions/D002-core-engine-index.md",
      },
      {
        ...CATCHUP_BASE_CATALOG.find((item) => item.id === "D004-spine-first-left-sidebar-surface")!,
        id: "D005-calm-two-mode-spine",
        title: "D005: Calm Two-Mode Spine",
        topic: "Interface",
        status: "ratified-decision",
        relativePath: "wiki/decisions/D005-calm-two-mode-spine.md",
      },
      {
        ...CATCHUP_BASE_CATALOG.find((item) => item.id === "spec-sqlite-ddl-v1")!,
        id: "arch-core-engine-runtime",
        title: "Architecture: Core Engine Runtime",
        type: "architecture",
        topic: "Core engine",
        relativePath: "wiki/architecture/arch-core-engine-runtime.md",
      },
    ];
    const mounted = mountTestComponent(
      WikiWizSpine,
      baseProps({
        catalogItems: multiCoreEngineCatalog,
        expandedChapterIds: ["decisions", "live-systems"],
        expandedTopicIds: [],
        onToggleTopicId: (topicKey: string) => topicToggles.push(topicKey),
        onExpandedTopicIdsChange: (next: readonly string[]) => expandedChanges.push(next),
      }),
    );

    const decisionsToggle = mounted.findByAttr(
      "data-spine-topic-toggle-key",
      "decisions/topic:core-engine",
    );
    assert.ok(decisionsToggle, "subcategory keys are scoped by `<chapterId>/<topicId>`");
    assert.equal(decisionsToggle.props["data-spine-topic-toggle"], "topic:core-engine");
    assert.equal(decisionsToggle.props["data-spine-topic-label"], "Core engine");
    assert.equal(
      decisionsToggle.props["aria-expanded"],
      false,
      "a topic folder starts closed even inside an opened chapter",
    );
    assert.ok(
      mounted.findByAttr("data-spine-topic-toggle-key", "live-systems/topic:core-engine"),
      "the same slug renders as an independent folder under Live systems",
    );
    assert.ok(
      !mounted.textContent(decisionsToggle).includes("\u25B8"),
      "the subcategory tier uses an svg chevron, not a Unicode triangle",
    );

    const folderCounts = mounted
      .findAll((el) => "data-spine-topic-count" in el.props)
      .map((el) => Number(el.props["data-spine-topic-count"]));
    assert.ok(
      folderCounts.some((count) => count > 0),
      "every rendered folder must report its item count",
    );

    // The toggle callback receives the chapter-scoped key, never a bare slug.
    decisionsToggle.props.onClick();
    assert.deepEqual(topicToggles, ["decisions/topic:core-engine"]);

    // Opening a scoped key reveals only that chapter's folder.
    mounted.rerender(
      baseProps({
        catalogItems: multiCoreEngineCatalog,
        expandedChapterIds: ["decisions", "live-systems"],
        expandedTopicIds: ["decisions/topic:core-engine"],
      }),
    );
    assert.equal(
      mounted.findByAttr("data-spine-topic-toggle-key", "decisions/topic:core-engine")!.props[
        "aria-expanded"
      ],
      true,
    );
    assert.equal(
      mounted.findByAttr("data-spine-topic-toggle-key", "live-systems/topic:core-engine")!.props[
        "aria-expanded"
      ],
      false,
      "expanding Core engine under Decisions must never open Core engine under Live systems",
    );
    assert.ok(mounted.findByAttr("data-spine-doc", "D001-hybrid-git-markdown-storage"));
    assert.equal(mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1"), null);

    // Sprint 6 legacy unscoped ids still work, but only for the first owning chapter (`live-systems`).
    mounted.rerender(
      baseProps({
        catalogItems: multiCoreEngineCatalog,
        expandedChapterIds: ["live-systems", "decisions"],
        expandedTopicIds: ["topic:core-engine"],
      }),
    );
    assert.equal(
      mounted.findByAttr("data-spine-topic-toggle-key", "live-systems/topic:core-engine")!.props[
        "aria-expanded"
      ],
      true,
      "legacy unscoped topic ids stay honored for backwards compatibility",
    );
    assert.equal(
      mounted.findByAttr("data-spine-topic-toggle-key", "decisions/topic:core-engine")!.props[
        "aria-expanded"
      ],
      false,
      "legacy ids never bleed into a second chapter",
    );
    mounted.unmount();

    // A fresh toggle writes back a chapter-scoped key so the shell persists the Sprint 7 shape.
    const uncontrolled = mountTestComponent(
      WikiWizSpine,
      baseProps({
        catalogItems: multiCoreEngineCatalog,
        expandedChapterIds: ["decisions"],
        expandedTopicIds: [],
        onExpandedTopicIdsChange: (next: readonly string[]) => expandedChanges.push(next),
      }),
    );
    uncontrolled
      .findByAttr("data-spine-topic-toggle-key", "decisions/topic:interface")!
      .props.onClick();
    assert.deepEqual(expandedChanges.at(-1), ["decisions/topic:interface"]);
    uncontrolled.unmount();
  });

  it("renders no inline filter at any catalog size and keeps chapter headers calm (`D009`)", async () => {
    const small = mountTestComponent(WikiWizSpine, baseProps());
    assert.equal(
      small.findByAttr("data-spine-filter-input", "true"),
      null,
      "the retired inline filter must never render",
    );
    assert.equal(small.textContent().includes("Filter documents"), false);
    small.unmount();

    const template = CATCHUP_BASE_CATALOG[0]!;
    const manyCatalog: readonly NodeCatalogItem[] = Array.from({ length: 40 }, (_, index) => ({
      ...template,
      id: `vision-synthetic-${index}`,
      title: `Vision: Alpha series ${index}`,
      relativePath: `wiki/why/vision-${index}.md`,
    }));

    const mounted = mountTestComponent(
      WikiWizSpine,
      baseProps({ catalogItems: manyCatalog }),
    );
    assert.equal(
      mounted.findByAttr("data-spine-filter-input", "true"),
      null,
      "no inline filter even for a 40-document vault",
    );

    // Chapter headers stay compact: `Foundations  40` with a quiet tabular count and a crisp
    // svg chevron. `D010` opens this orientation chapter by default, so its flattened rows show.
    const chapterToggle = mounted.findByAttr("data-spine-chapter-toggle", "why-we-build");
    assert.ok(chapterToggle);
    assert.equal(chapterToggle.props["aria-expanded"], true);
    const chapterText = mounted.textContent(chapterToggle);
    assert.ok(
      !/\u25B8|\u25BE/u.test(chapterText),
      "the chapter chevron is an svg, never a Unicode triangle",
    );
    assert.match(chapterText, /Foundations\s*40/, "chapter header shows its item count");
    assert.equal(
      mounted.findAll((el) => "data-spine-doc" in el.props).length,
      40,
      "the default-open orientation chapter reveals its flattened rows",
    );

    // Collapsing it drops the whole vault back to calm headers only.
    chapterToggle.props.onClick();
    await mounted.flushEffects();
    assert.equal(
      mounted.findByAttr("data-spine-chapter-toggle", "why-we-build")!.props["aria-expanded"],
      false,
    );
    assert.equal(
      mounted.findAll((el) => "data-spine-doc" in el.props).length,
      0,
      "collapsing the chapter hides every document row",
    );

    mounted.unmount();
  });

  it("excludes the canonical `home` node from every spine chapter (`D009`)", async () => {
    const homeItem: NodeCatalogItem = {
      ...CATCHUP_BASE_CATALOG[0]!,
      id: "home",
      title: "Home",
      type: "playbook",
      relativePath: "wiki/home.md",
    };
    const mounted = mountTestComponent(
      WikiWizSpine,
      baseProps({ catalogItems: [...CATCHUP_BASE_CATALOG, homeItem] }),
    );
    await expandAllSections(mounted);

    assert.equal(
      mounted.findByAttr("data-spine-doc", "home"),
      null,
      "wiki/home.md must never appear twice in the sidebar",
    );
    assert.equal(
      mounted.textContent().split("Home").length - 1,
      1,
      "only the top-level `Home` row carries that label",
    );

    mounted.unmount();
  });
});

/**
 * Sprint 7 (`D010`, `WOS-65`): bubbled Dark-Cockpit dots, the honest `Sweeper` footer, and the
 * transparent Background AI model/auto-capture popover.
 */
describe("WikiWizSpine - Sprint 7 bubbled dots, Sweeper & Background AI popover (`D010`)", () => {
  function sprint7Props(overrides: Record<string, unknown> = {}): any {
    return {
      rpc: createMockRpcClient(),
      scope: MOCK_ACTIVE_SCOPE,
      activeTarget: { kind: "catchup" },
      onSelectTarget: () => {},
      onOpenCmdk: () => {},
      catalogItems: CATCHUP_BASE_CATALOG,
      catchUpData: makeCatchUpResult(),
      ...overrides,
    };
  }

  it("bubbles the 6px pending dot onto collapsed categories and subcategories (`D010`)", async () => {
    const multiCoreEngineCatalog: readonly NodeCatalogItem[] = [
      ...CATCHUP_BASE_CATALOG,
      {
        ...CATCHUP_BASE_CATALOG.find((item) => item.id === "D001-hybrid-git-markdown-storage")!,
        id: "D002-core-engine-index",
        title: "D002: Core Engine Index",
        topic: "Core engine",
        relativePath: "wiki/decisions/D002-core-engine-index.md",
      },
      {
        ...CATCHUP_BASE_CATALOG.find((item) => item.id === "D004-spine-first-left-sidebar-surface")!,
        id: "D005-calm-two-mode-spine",
        title: "D005: Calm Two-Mode Spine",
        topic: "Interface",
        status: "ratified-decision",
        relativePath: "wiki/decisions/D005-calm-two-mode-spine.md",
      },
      {
        ...CATCHUP_BASE_CATALOG.find((item) => item.id === "spec-sqlite-ddl-v1")!,
        id: "arch-core-engine-runtime",
        title: "Architecture: Core Engine Runtime",
        type: "architecture",
        topic: "Core engine",
        relativePath: "wiki/architecture/arch-core-engine-runtime.md",
      },
    ];
    const mounted = mountTestComponent(
      WikiWizSpine,
      sprint7Props({
        catalogItems: multiCoreEngineCatalog,
        expandedChapterIds: [],
        expandedTopicIds: [],
      }),
    );

    // 1. Everything is closed: only the chapter that owns the pending document bubbles.
    const chapterDots = mounted.findAll(
      (el) => el.props["data-spine-chapter-proposal-dot"] === "true",
    );
    assert.equal(chapterDots.length, 1, "a collapsed chapter with a pending doc shows the dot");
    assert.equal(
      chapterDots[0]!.props.className,
      "ww-spine-proposal-dot",
      "the bubbled dot reuses the locked 6px accent class",
    );
    const liveSystemsToggle = mounted.findByAttr(
      "data-spine-chapter-toggle",
      "live-systems",
    )!;
    assert.equal(
      subtreeHasAttr(liveSystemsToggle, "data-spine-chapter-proposal-dot", "true"),
      true,
      "the dot lands on Live systems, which owns the pending spec",
    );
    assert.equal(
      subtreeHasAttr(
        mounted.findByAttr("data-spine-chapter-toggle", "decisions")!,
        "data-spine-chapter-proposal-dot",
        "true",
      ),
      false,
      "a chapter with no pending document stays quiet",
    );
    assert.equal(
      mounted.findAll((el) => el.props["data-spine-proposal-dot"] === "true").length,
      0,
      "closed parents hide their document rows, so no document dot renders",
    );

    // 2. Expanding the chapter moves the dot down to the collapsed subcategory.
    mounted.rerender(
      sprint7Props({
        catalogItems: multiCoreEngineCatalog,
        expandedChapterIds: ["live-systems"],
        expandedTopicIds: [],
      }),
    );
    assert.equal(
      mounted.findAll((el) => el.props["data-spine-chapter-proposal-dot"] === "true").length,
      0,
      "the chapter dot disappears the moment the chapter is expanded",
    );
    const coreEngineToggle = mounted.findByAttr(
      "data-spine-topic-toggle-key",
      "live-systems/topic:core-engine",
    )!;
    const interfaceToggle = mounted.findByAttr(
      "data-spine-topic-toggle-key",
      "live-systems/topic:interface",
    )!;
    assert.equal(
      subtreeHasAttr(coreEngineToggle, "data-spine-topic-proposal-dot", "true"),
      true,
      "the collapsed subcategory that owns the pending document bubbles",
    );
    assert.equal(
      subtreeHasAttr(interfaceToggle, "data-spine-topic-proposal-dot", "true"),
      false,
      "a sibling subcategory with no pending document stays quiet",
    );

    // 3. Expanding the subcategory reveals the target row and hides the parent bubble.
    mounted.rerender(
      sprint7Props({
        catalogItems: multiCoreEngineCatalog,
        expandedChapterIds: ["live-systems"],
        expandedTopicIds: ["live-systems/topic:core-engine"],
      }),
    );
    assert.equal(
      mounted.findAll((el) => el.props["data-spine-topic-proposal-dot"] === "true").length,
      0,
      "expanding the subcategory hides its bubbled dot",
    );
    assert.equal(
      mounted.findAll((el) => el.props["data-spine-proposal-dot"] === "true").length,
      1,
      "only the target document row glows once revealed",
    );
    assert.equal(
      subtreeHasAttr(
        mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1")!,
        "data-spine-proposal-dot",
        "true",
      ),
      true,
      "the deepest visible container is the pending document itself",
    );

    mounted.unmount();
  });

  it("folds singleton topics into direct chapter rows and graduates shipped strategic bets to Foundations (`WOS-193`)", async () => {
    const shippedBet: NodeCatalogItem = {
      ...CATCHUP_BASE_CATALOG[0]!,
      id: "bet-shipped-onboarding",
      title: "Strategic Bet: Existing-project onboarding",
      navTitle: "Existing-project onboarding",
      type: "strategic-bet",
      layer: "choices",
      status: "active-truth",
      delivery: "shipped",
      topic: "Strategy & mission",
      relativePath: "wiki/strategic-bets/bet-shipped-onboarding.md",
    };

    const mounted = mountTestComponent(
      WikiWizSpine,
      sprint7Props({
        catalogItems: [...CATCHUP_BASE_CATALOG, shippedBet],
        expandedChapterIds: ["why-we-build", "live-systems"],
        expandedTopicIds: [],
      }),
    );

    // 1. Shipped strategic bet sits in Foundations with zero badges, and Future direction hides.
    assert.equal(
      mounted.findByAttr("data-spine-chapter", "future-direction"),
      null,
      "Future direction hides when only shipped strategic bets exist",
    );
    const shippedRow = mounted.findByAttr("data-spine-doc", "bet-shipped-onboarding");
    assert.ok(shippedRow, "shipped strategic bet must render inside Foundations");
    assert.equal(shippedRow.props["data-settled-baseline"], "true");
    assert.equal(
      shippedRow.children.filter(
        (child) =>
          typeof child !== "string" &&
          child.props.className === "ww-spine-doc-signals",
      ).length,
      0,
      "shipped strategic bet wears zero badges under Dark-Cockpit rules",
    );

    // 2. Singleton `Core engine` (1 doc) in `Live systems` folds directly out of a 1-item folder
    //    while multi-doc `Interface` (2 docs) stays a collapsed folder, and the singleton's
    //    pending-proposal dot renders directly once `Live systems` opens.
    assert.equal(
      mounted.findByAttr("data-spine-topic-toggle-key", "live-systems/topic:core-engine"),
      null,
      "1-document topic alongside multi-doc folder must not render a noisy 1-item folder",
    );
    assert.ok(
      mounted.findByAttr("data-spine-topic-toggle-key", "live-systems/topic:interface"),
      "multi-doc Interface folder stays collapsible",
    );
    const directSingletonRow = mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1");
    assert.ok(
      directSingletonRow,
      "folded singleton renders directly under Live systems without an extra folder click",
    );
    assert.equal(
      subtreeHasAttr(directSingletonRow, "data-spine-proposal-dot", "true"),
      true,
      "folded singleton row still displays its 6px pending-proposal dot",
    );

    mounted.unmount();
  });

  it("shows a real schedule time only when `sweeperSchedule.scheduled` is true (`D010`)", () => {
    const mounted = mountTestComponent(
      WikiWizSpine,
      sprint7Props({
        catchUpData: makeCatchUpResult({
          sweeperSchedule: {
            label: "Sweeper",
            localScheduleLabel: "6:00 am",
            rrule: "FREQ=DAILY;BYHOUR=6;BYMINUTE=0",
            taskTitle: "Sweep WikiWiz epistemic graph",
            scheduled: true,
          },
        }),
      }),
    );
    const footer = mounted.findByAttr("data-spine-harvester", "true")!;
    assert.match(
      mounted.textContent(footer),
      /● Sweeper · 6:00 am/,
      "a genuinely scheduled routine reports its local time",
    );
    mounted.unmount();
  });

  it("localizes the Inbox row, chapter titles, and the Sweeper footer into zh (`D010`)", () => {
    const sampleBet: NodeCatalogItem = {
      ...CATCHUP_BASE_CATALOG[0]!,
      id: "bet-zh-future",
      title: "Strategic bet: ZH check",
      type: "strategic-bet",
      layer: "choices",
      delivery: "planned",
      relativePath: "wiki/strategic-bets/bet-zh-future.md",
    };
    const mounted = mountTestComponent(
      WikiWizSpine,
      sprint7Props({
        locale: "zh-CN",
        catalogItems: [...CATCHUP_BASE_CATALOG, sampleBet, SAMPLE_WORKING_NOTE],
      }),
    );
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-spine-target", "catchup")),
      "收件箱2",
    );
    const spineText = mounted.textContent();
    assert.ok(spineText.includes("核心基础"));
    assert.ok(spineText.includes("运行系统"));
    assert.ok(spineText.includes("决策"));
    assert.ok(spineText.includes("护栏"));
    assert.ok(spineText.includes("未来方向"));
    assert.ok(spineText.includes("工作笔记"));
    const footer = mounted.findByAttr("data-spine-harvester", "true")!;
    assert.match(mounted.textContent(footer), /● 清扫器 · 手动/);
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-spine-action", "run-harvester")!),
      "运行",
    );
    mounted.unmount();
  });

  it("retires SpineSettingsGear and routes footer status click to onOpenAiSettings (`D023`)", async () => {
    let aiSettingsClicks = 0;
    const mounted = mountTestComponent(
      WikiWizSpine,
      sprint7Props({
        onOpenAiSettings: () => {
          aiSettingsClicks += 1;
        },
      }),
    );
    await mounted.flushEffects();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await mounted.flushEffects();

    // 1. Retired gear trigger & native-<select> popover must never render.
    assert.equal(mounted.findByAttr("data-spine-action", "toggle-ai-settings"), null);
    assert.equal(mounted.findByAttr("data-spine-ai-gear", "true"), null);
    assert.equal(mounted.findByAttr("data-spine-ai-popover", "true"), null);
    assert.equal(mounted.findAll((el) => el.type === "select").length, 0);

    // 2. Clicking the calm Sweeper footer status opens Background AI settings.
    const statusTrigger = mounted.findByAttr("data-spine-action", "open-ai-settings");
    assert.ok(statusTrigger, "Sweeper footer status must be clickable to open Background AI settings");
    assert.match(mounted.textContent(statusTrigger), /●\s*Sweeper · Manual/u);
    assert.match(
      String(statusTrigger.props.title ?? ""),
      /contradictions|duplicates|drift/iu,
      "Sweeper tooltip reflects full corpus-audit scope (D023)",
    );
    statusTrigger.props.onClick();
    assert.equal(aiSettingsClicks, 1);

    mounted.unmount();
  });

  it("shows `○ Sweeper · Rules only` when Background AI is off or unconfigured (`D023`)", async () => {
    const offlineMounted = mountTestComponent(
      WikiWizSpine,
      sprint7Props({
        aiSettings: makeAiSettings({
          backgroundModel: null,
          defaultModel: null,
          effectiveModel: null,
          availableModels: [],
        }),
      }),
    );
    await offlineMounted.flushEffects();
    const offlineTrigger = offlineMounted.findByAttr("data-spine-action", "open-ai-settings")!;
    assert.match(offlineMounted.textContent(offlineTrigger), /○\s*Sweeper · Rules only/u);
    offlineMounted.unmount();

    const disabledMounted = mountTestComponent(
      WikiWizSpine,
      sprint7Props({ aiSettings: makeAiSettings({ autoCaptureEnabled: false }) }),
    );
    await disabledMounted.flushEffects();
    const disabledTrigger = disabledMounted.findByAttr("data-spine-action", "open-ai-settings")!;
    assert.match(disabledMounted.textContent(disabledTrigger), /○\s*Sweeper · Rules only/u);
    disabledMounted.unmount();
  });

  it("shows concise post-Sweeper footer status, omits Open Inbox, and preserves full receipt in tooltip (`WOS-122`)", async () => {
    const mounted = mountTestComponent(
      WikiWizSpine,
      sprint7Props({
        rpc: createMockRpcClient({
          onRunNow: async () =>
            makeRunNowResult({
              statusLine: "",
              promotedNoteCount: 2,
              corpusProposalsStaged: 2,
              llmAvailable: false,
            }),
        }),
      }),
    );
    await mounted.flushEffects();

    const runBtn = mounted.findByAttr("data-spine-action", "run-harvester")!;
    runBtn.props.onClick();
    await mounted.flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await mounted.flushEffects();

    const footer = mounted.findByAttr("data-spine-sweeper", "true")!;
    const footerText = mounted.textContent(footer);
    assert.match(footerText, /● 2 new drafts/);
    assert.equal(footerText.includes("Open Inbox"), false);
    assert.equal(mounted.findByAttr("data-spine-action", "open-sweeper-inbox"), null);

    const statusEl = mounted.findByAttr("role", "status")!;
    const statusTitle = String(statusEl.props.title ?? "");
    assert.match(statusTitle, /2 promoted notes/);
    assert.match(statusTitle, /2 drafts/);
    assert.match(statusTitle, /Offline/);

    // Singular, zero-draft, and zh concise variants + full tooltip preservation.
    const oneDraftResult = makeRunNowResult({
      statusLine: "",
      stagedProposals: [{} as any],
      run: { ...makeRunNowResult().run!, proposalsSubmitted: 1 },
    });
    assert.equal(
      resolveSweeperFooterText({
        uiState: "completed",
        lastRunResult: oneDraftResult,
        isZh: false,
      }),
      "1 new draft",
    );

    const zeroDraftResult = makeRunNowResult({
      statusLine: "Swept 6 sessions · 0 drafts",
      stagedProposals: [],
      corpusProposalsStaged: 0,
      run: { ...makeRunNowResult().run!, sessionsScanned: 6, proposalsSubmitted: 0 },
    });
    assert.equal(
      resolveSweeperFooterText({
        uiState: "completed",
        lastRunResult: zeroDraftResult,
        isZh: false,
      }),
      "Up to date",
    );
    assert.equal(
      resolveSweeperFooterTooltip({
        uiState: "completed",
        lastRunResult: zeroDraftResult,
        isZh: false,
      }),
      "Swept 6 sessions · 0 drafts",
    );
    assert.equal(
      resolveSweeperFooterText({
        uiState: "completed",
        lastRunResult: makeRunNowResult({ statusLine: "" }),
        isZh: true,
      }),
      "新增 2 份草稿",
    );
    assert.equal(
      resolveSweeperFooterText({
        uiState: "completed",
        lastRunResult: zeroDraftResult,
        isZh: true,
      }),
      "已是最新",
    );

    mounted.unmount();
  });
});
