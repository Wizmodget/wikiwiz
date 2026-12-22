/**
 * WOS-193 Theme 11: Split Shipped Strategic Bets Out of Future Direction & Spine Clarity Polish
 * (`packages/ui/test/spine-theme11-polish.test.tsx`).
 *
 * Covers:
 * 1. Delivery-aware chapter routing (`spineChapterForNode`) across `WikiWizSpine`, `CmdkPalette`,
 *    and `groupCatalogBySpineChapter`: `delivery: "shipped"` `strategic-bet` -> `Foundations`
 *    (`why-we-build`), `planned` / `in-progress` / unset -> `Future direction`, hiding
 *    `Future direction` automatically when no active bets remain, and preserving exact reading
 *    chapter order.
 * 2. Deterministic singleton topic-folder folding (`partitionChapterItemsByTopic`,
 *    `groupChapterItemsByTopic(..., { foldSingletons: true })`, `partitionSpineRowsByTopic`,
 *    `groupSpineRowsByTopic`) working cleanly with `flatten_single_topic_chapters: true`,
 *    `spine_topics_closed_by_default: true`, chapter-scoped `expandedTopicIds`, bubbled pending
 *    proposal dots, and `D021` foreign-vault exclusion.
 * 3. Dark-Cockpit zero-badge settled baseline (`D005`) and tightened `268px` / compact (`380px`)
 *    spine status badge styling (`allowed_font_weights=400|500`, zero uppercase, zero raw colors,
 *    zero template-literal backticks).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type {
  NodeCatalogItem,
  PendingProposalSummary,
  TelemetryCatchUpResult,
  WikiWizRpcClient,
  WikiWizRpcMethod,
  WikiWizRpcRequest,
  WikiWizRpcResponse,
  WorkspaceSummary,
} from "../src/contracts.js";
import { createWikiWizRpcClient } from "../src/index.js";
import {
  describeDarkCockpitSpineStatus,
  groupChapterItemsByTopic,
  isSettledDarkCockpitBaseline,
  partitionChapterItemsByTopic,
  spineChapterForNode,
  spineChapterForNodeType,
  WIKIWIZ_SPINE_CHAPTERS,
} from "../src/design-system/human-labels.js";
import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import { groupCatalogBySpineChapter } from "../src/views/atlas/helpers.js";
import {
  buildPendingTargetNodeSet,
  groupCatalogIntoSpineChapters,
  groupSpineRowsByTopic,
  partitionSpineRowsByTopic,
} from "../src/views/catchup/model.js";
import { WikiWizSpine } from "../src/views/catchup/spine.js";
import { CATCHUP_VIEW_CSS } from "../src/views/catchup/styles.js";
import { CmdkPalette } from "../src/views/cmdk/index.js";
import { CMDK_VIEW_CSS } from "../src/views/cmdk/styles.js";
import {
  createPrimerTranslator,
  primerEnMessages,
  primerZhMessages,
} from "../src/views/primer/locales.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STYLES_SOURCE_PATH = path.resolve(__dirname, "../../../src/views/catchup/styles.ts");

function makeCatalogItem(
  overrides: Partial<NodeCatalogItem> & Pick<NodeCatalogItem, "id" | "title" | "type">,
): NodeCatalogItem {
  return {
    layer: "what-and-how",
    status: "active-truth",
    owners: ["john"],
    scopes: ["domain:ui-architecture"],
    invariants: {},
    needsReview: false,
    inherited: false,
    isLocal: true,
    originKind: "local",
    workspaceId: "wikiwiz",
    relativePath: `wiki/${overrides.id}.md`,
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: `[${overrides.id}] Calm summary.`,
    l0Tokens: 20,
    l1Tokens: 90,
    l2Tokens: 320,
    outboundEdgeCount: 1,
    inboundEdgeCount: 1,
    ...overrides,
  };
}

function makeWorkspaceSummary(): WorkspaceSummary {
  return {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace",
    workspacePath: "/Users/test/WikiWiz",
    canonicalRef: "refs/heads/main",
    commitSha: "d1b8550",
    inheritedCommitSha: null,
    nodeCount: 12,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
  };
}

function makeMockRpc(catalogItems: readonly NodeCatalogItem[] = []): WikiWizRpcClient {
  return createWikiWizRpcClient({
    transport: {
      async send<M extends WikiWizRpcMethod>(
        request: WikiWizRpcRequest<M>,
      ): Promise<WikiWizRpcResponse<M>> {
        const respond = (result: unknown): WikiWizRpcResponse<M> =>
          ({ ok: true, id: request.id, result }) as WikiWizRpcResponse<M>;
        switch (request.method) {
          case "nodes.list":
            return respond({
              workspaceId: "wikiwiz",
              sourceRef: "refs/heads/main",
              commitSha: "d1b8550",
              totalCount: catalogItems.length,
              items: catalogItems,
            });
          case "telemetry.catchUp":
            return respond({
              workspaceId: "wikiwiz",
              pendingProposals: [],
              pendingTargetNodeIds: [],
              blindSpotClusters: [],
              unresolvedMissCount: 0,
              recentCertifications: [],
              recentReviewEvents: [],
              latestHarvesterRun: null,
              latestMetabolismRun: null,
              attentionCount: 0,
            });
          case "ai.settings.get":
            return respond({
              autoCaptureEnabled: true,
              backgroundModel: null,
              defaultModel: { provider: "deepseek", model: "deepseek-chat" },
              effectiveModel: { provider: "deepseek", model: "deepseek-chat" },
              availableModels: [],
              persistenceMode: "dsh-config",
            });
          default:
            return respond({});
        }
      },
    },
  });
}

function makeCatchUp(
  pendingProposals: readonly PendingProposalSummary[] = [],
): TelemetryCatchUpResult {
  return {
    workspaceId: "wikiwiz",
    pendingProposals,
    pendingTargetNodeIds: [...new Set(pendingProposals.map((p) => p.targetNodeId))],
    blindSpotClusters: [],
    unresolvedMissCount: 0,
    recentCertifications: [],
    recentReviewEvents: [],
    latestHarvesterRun: null,
    latestMetabolismRun: null,
    harvesterSchedule: {
      label: "Sweeper",
      localScheduleLabel: "Manual",
      rrule: "",
      taskTitle: "Sweep WikiWiz",
      scheduled: false,
    },
    sweeperSchedule: {
      label: "Sweeper",
      localScheduleLabel: "Manual",
      rrule: "",
      taskTitle: "Sweep WikiWiz",
      scheduled: false,
    },
    attentionCount: pendingProposals.length,
  };
}

function makePendingProposal(targetNodeId: string): PendingProposalSummary {
  return {
    proposalId: `prop-${targetNodeId}`,
    operation: "patch-node",
    targetNodeId,
    targetTitle: targetNodeId,
    targetNodeExists: true,
    supersedesNodeId: null,
    candidateNodeType: "decision",
    candidateEpistemicStatus: "ratified-decision",
    targetRelativePath: `wiki/decisions/${targetNodeId}.md`,
    rationale: "Update wording after review.",
    producerId: "dsh-session:wos-193",
    modelTier: "frontier",
    confidence: 0.92,
    scopes: ["domain:ui-architecture"],
    provenanceRefs: [{ uri: "linear://WOS-193", kind: "work-ref" }],
    createdAt: "2026-12-21T16:00:00.000Z",
    updatedAt: "2026-12-21T16:05:00.000Z",
    baseContentSha256: "b".repeat(64),
    baseFreshness: "fresh",
  };
}

function click(el: FakeElement | null | undefined): void {
  assert.ok(el, "expected clickable FakeElement");
  el.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  flushPendingWork();
}

function findAll(
  root: FakeElement,
  predicate: (el: FakeElement) => boolean,
): FakeElement[] {
  const hits: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    if (predicate(node)) {
      hits.push(node);
    }
    for (const child of node.childNodes) {
      if (child instanceof FakeElement) {
        walk(child);
      }
    }
  };
  for (const child of root.childNodes) {
    if (child instanceof FakeElement) {
      walk(child);
    }
  }
  return hits;
}

test("spineChapterForNode routes shipped strategic bets to Foundations and keeps active bets in Future direction", () => {
  assert.deepEqual(
    WIKIWIZ_SPINE_CHAPTERS.map((c) => c.id),
    [
      "why-we-build",
      "live-systems",
      "decisions",
      "guardrails",
      "future-direction",
      "working-notes",
    ],
  );
  assert.deepEqual(
    WIKIWIZ_SPINE_CHAPTERS.map((c) => c.title),
    [
      "Foundations",
      "Live systems",
      "Decisions",
      "Guardrails",
      "Future direction",
      "Working notes",
    ],
  );

  // Backwards-compatible type-only mapping keeps strategic-bet -> future-direction
  assert.equal(spineChapterForNodeType("strategic-bet"), "future-direction");

  // Delivery-aware routing (Theme 11)
  assert.equal(
    spineChapterForNode({ type: "strategic-bet", delivery: "shipped" }),
    "why-we-build",
  );
  assert.equal(
    spineChapterForNode({ type: "strategic-bet", delivery: "planned" }),
    "future-direction",
  );
  assert.equal(
    spineChapterForNode({ type: "strategic-bet", delivery: "in-progress" }),
    "future-direction",
  );
  assert.equal(
    spineChapterForNode({ type: "strategic-bet" }),
    "future-direction",
  );
  assert.equal(
    spineChapterForNode({ type: "strategic-bet", delivery: "retired" }),
    "working-notes",
  );
  assert.equal(
    spineChapterForNode({
      type: "strategic-bet",
      status: "exploratory",
      relativePath: "wiki/notes/bet-draft.md",
    }),
    "working-notes",
  );

  // Atlas catalog bucketing uses the exact same rule
  const atlasBuckets = groupCatalogBySpineChapter([
    makeCatalogItem({
      id: "bet-shipped",
      title: "Strategic Bet: Shipped bet",
      type: "strategic-bet",
      delivery: "shipped",
    }),
    makeCatalogItem({
      id: "bet-planned",
      title: "Strategic Bet: Planned bet",
      type: "strategic-bet",
      delivery: "planned",
    }),
  ]);
  assert.deepEqual(
    atlasBuckets.map((b) => ({ chapter: b.chapter.id, ids: b.items.map((i) => i.id) })),
    [
      { chapter: "why-we-build", ids: ["bet-shipped"] },
      { chapter: "future-direction", ids: ["bet-planned"] },
    ],
  );
});

test("groupCatalogIntoSpineChapters hides Future direction when only shipped bets exist and enforces D021 foreign-vault exclusion", () => {
  const vision = makeCatalogItem({
    id: "vision-wikiwiz",
    title: "Vision: Shared Memory",
    navTitle: "Vision & goals",
    type: "vision",
    topic: "Strategy & mission",
  });
  const shippedBet = makeCatalogItem({
    id: "bet-onboarding",
    title: "Strategic Bet: Existing-project onboarding",
    navTitle: "Existing-project onboarding",
    type: "strategic-bet",
    delivery: "shipped",
    topic: "Strategy & mission",
    relativePath: "wiki/strategic-bets/bet-onboarding.md",
  });
  const foreignPlannedBet = makeCatalogItem({
    id: "bet-peer-planned",
    title: "Strategic Bet: Peer planned bet",
    type: "strategic-bet",
    delivery: "planned",
    isLocal: false,
    inherited: true,
    originKind: "peer-workspace",
    originWorkspaceName: "Peer Vault",
  });
  const foreignShippedBet = makeCatalogItem({
    id: "bet-inherited-shipped",
    title: "Strategic Bet: Inherited shipped bet",
    type: "strategic-bet",
    delivery: "shipped",
    isLocal: false,
    inherited: true,
    originKind: "inherited-parent",
    originWorkspaceName: "Org Shared",
  });

  const onlyShippedChapters = groupCatalogIntoSpineChapters(
    [vision, shippedBet, foreignPlannedBet, foreignShippedBet],
    new Set(),
  );
  assert.deepEqual(
    onlyShippedChapters.map((c) => c.id),
    ["why-we-build", "live-systems", "decisions", "guardrails"],
    "Future direction hides automatically when only shipped local bets and foreign bets exist",
  );
  const foundations = onlyShippedChapters.find((c) => c.id === "why-we-build")!;
  assert.deepEqual(
    foundations.items.map((r) => r.nodeId),
    ["vision-wikiwiz", "bet-onboarding"],
    "shipped local strategic bet graduates to Foundations; foreign bets stay excluded per D021",
  );
  const shippedRow = foundations.items.find((r) => r.nodeId === "bet-onboarding")!;
  assert.equal(shippedRow.settledBaseline, true);
  assert.equal(shippedRow.subtleStatusText, null);

  // Adding planned, in-progress, and unset local bets reveals Future direction in exact order
  const plannedBet = makeCatalogItem({
    id: "bet-find",
    title: "Strategic Bet: In-document find",
    navTitle: "In-document find",
    type: "strategic-bet",
    delivery: "planned",
    topic: "Strategy & mission",
  });
  const inProgressBet = makeCatalogItem({
    id: "bet-multi-harness",
    title: "Strategic Bet: Multi-harness portability",
    navTitle: "Multi-harness portability",
    type: "strategic-bet",
    delivery: "in-progress",
    topic: "Strategy & mission",
  });
  const unsetBet = makeCatalogItem({
    id: "bet-unset",
    title: "Strategic Bet: Early exploration",
    navTitle: "Early exploration",
    type: "strategic-bet",
    topic: "Strategy & mission",
  });

  const mixedChapters = groupCatalogIntoSpineChapters(
    [vision, shippedBet, plannedBet, inProgressBet, unsetBet, foreignPlannedBet],
    new Set(),
  );
  assert.deepEqual(
    mixedChapters.map((c) => c.id),
    ["why-we-build", "live-systems", "decisions", "guardrails", "future-direction"],
  );
  const futureChapter = mixedChapters.find((c) => c.id === "future-direction")!;
  assert.deepEqual(
    futureChapter.items.map((r) => ({ id: r.nodeId, status: r.subtleStatusText })),
    [
      { id: "bet-find", status: "Planned" },
      { id: "bet-multi-harness", status: "In progress" },
      { id: "bet-unset", status: null },
    ],
  );
});

test("partitionChapterItemsByTopic and groupSpineRowsByTopic prevent singleton topic-folder fragmentation deterministically", () => {
  // 1. Multi-topic chapter with multi-doc folders + isolated 1-doc topics (explicit and auto-derived)
  const mixedItems = [
    makeCatalogItem({
      id: "D001-storage",
      title: "D001: Storage",
      type: "decision",
      topic: "Core engine",
    }),
    makeCatalogItem({
      id: "D002-ontology",
      title: "D002: Ontology",
      type: "decision",
      topic: "Core engine",
    }),
    makeCatalogItem({
      id: "D004-spine",
      title: "D004: Spine",
      type: "decision",
      topic: "DSH plugin & UI",
    }),
    makeCatalogItem({
      id: "D005-calm",
      title: "D005: Calm UI",
      type: "decision",
      topic: "DSH plugin & UI",
    }),
    makeCatalogItem({
      id: "D090-context-check",
      title: "D090: Context check",
      type: "decision",
      scopes: ["domain:context-management"],
    }),
    makeCatalogItem({
      id: "D091-ui-mockup",
      title: "D091: UI mockup gate",
      type: "decision",
      scopes: ["domain:ui-architecture"],
    }),
    makeCatalogItem({
      id: "D092-isolated-explicit",
      title: "D092: Isolated explicit topic",
      type: "decision",
      topic: "Standalone topic",
    }),
  ];

  const partition = partitionChapterItemsByTopic(mixedItems);
  assert.deepEqual(
    partition.folders.map((f) => ({ id: f.topicId, count: f.items.length })),
    [
      { id: "topic:core-engine", count: 2 },
      { id: "topic:dsh-plugin-ui", count: 2 },
    ],
    "only multi-doc folders remain collapsible; zero 1-item folders created",
  );
  assert.deepEqual(
    partition.unfolderedItems.map((i) => i.id),
    ["D090-context-check", "D091-ui-mockup", "D092-isolated-explicit"],
    "all 3 singletons fold into deterministically sorted direct chapter rows",
  );

  // Raw groupChapterItemsByTopic preserves backwards-compatible buckets when foldSingletons is omitted,
  // and folds singletons into General when { foldSingletons: true }.
  const rawBuckets = groupChapterItemsByTopic(mixedItems);
  assert.equal(rawBuckets.length, 5);
  const foldedBuckets = groupChapterItemsByTopic(mixedItems, { foldSingletons: true });
  assert.deepEqual(
    foldedBuckets.map((g) => ({ id: g.topicId, label: g.label, count: g.items.length })),
    [
      { id: "topic:core-engine", label: "Core engine", count: 2 },
      { id: "topic:dsh-plugin-ui", label: "DSH plugin & UI", count: 2 },
      { id: "topic:general", label: "General", count: 3 },
    ],
  );

  // 2. Chapter with ONLY auto-derived singletons (0 multi-doc folders, 0 explicit topics) flattens completely
  const autoSingletons = [
    makeCatalogItem({
      id: "landmine-dist",
      title: "Landmine: Distribution guard",
      type: "landmine",
      scopes: ["domain:distribution"],
    }),
    makeCatalogItem({
      id: "landmine-runtime",
      title: "Landmine: Runtime guard",
      type: "landmine",
      scopes: ["domain:runtime"],
    }),
    makeCatalogItem({
      id: "landmine-ui",
      title: "Landmine: UI guard",
      type: "landmine",
      scopes: ["domain:ui-architecture"],
    }),
  ];
  const autoPartition = partitionChapterItemsByTopic(autoSingletons);
  assert.equal(autoPartition.folders.length, 0);
  assert.equal(autoPartition.unfolderedItems.length, 3);

  // groupSpineRowsByTopic mirrors folded grouping via adapters
  const chapters = groupCatalogIntoSpineChapters(mixedItems, new Set());
  const decisionsChapter = chapters.find((c) => c.id === "decisions")!;
  const spinePartition = partitionSpineRowsByTopic(decisionsChapter.items);
  assert.equal(spinePartition.folders.length, 2);
  assert.equal(spinePartition.unfolderedItems.length, 3);
  const spineFolded = groupSpineRowsByTopic(decisionsChapter.items);
  assert.deepEqual(
    spineFolded.map((f) => ({ id: f.topicId, count: f.items.length })),
    [
      { id: "topic:core-engine", count: 2 },
      { id: "topic:dsh-plugin-ui", count: 2 },
      { id: "topic:general", count: 3 },
    ],
  );
});

test("WikiWizSpine live mount: shipped bets graduate to Foundations, singletons fold without breaking scoped keys or pending dots", () => {
  const globals = installFakeGlobals({ width: 1440 });
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));

  try {
    const catalog: readonly NodeCatalogItem[] = [
      makeCatalogItem({
        id: "vision-wikiwiz",
        title: "Vision: Shared Memory",
        navTitle: "Vision & goals",
        type: "vision",
        topic: "Strategy & mission",
      }),
      makeCatalogItem({
        id: "bet-shipped-onboarding",
        title: "Strategic Bet: Existing-project onboarding",
        navTitle: "Existing-project onboarding",
        type: "strategic-bet",
        delivery: "shipped",
        topic: "Strategy & mission",
      }),
      makeCatalogItem({
        id: "bet-planned-find",
        title: "Strategic Bet: In-document Cmd/Ctrl+F find",
        navTitle: "In-document Cmd/Ctrl+F find",
        type: "strategic-bet",
        delivery: "planned",
        topic: "Strategy & mission",
      }),
      makeCatalogItem({
        id: "bet-progress-harness",
        title: "Strategic Bet: Multi-harness portability",
        navTitle: "Multi-harness portability",
        type: "strategic-bet",
        delivery: "in-progress",
        topic: "Strategy & mission",
      }),
      // Decisions: 2 multi-doc folders + 1 auto-derived singleton with a pending proposal
      makeCatalogItem({
        id: "D001-storage",
        title: "D001: Storage",
        navTitle: "D001 · Storage",
        type: "decision",
        status: "ratified-decision",
        topic: "Core engine",
      }),
      makeCatalogItem({
        id: "D002-ontology",
        title: "D002: Ontology",
        navTitle: "D002 · Ontology",
        type: "decision",
        status: "ratified-decision",
        topic: "Core engine",
      }),
      makeCatalogItem({
        id: "D004-spine",
        title: "D004: Spine",
        navTitle: "D004 · Spine",
        type: "decision",
        status: "ratified-decision",
        topic: "Interface",
      }),
      makeCatalogItem({
        id: "D005-calm",
        title: "D005: Calm UI",
        navTitle: "D005 · Calm UI",
        type: "decision",
        status: "ratified-decision",
        topic: "Interface",
      }),
      makeCatalogItem({
        id: "D099-singleton-decision",
        title: "D099: Singleton governance ruling",
        navTitle: "D099 · Singleton ruling",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:governance"],
      }),
      // Live systems: same-named Core engine folder (2 docs) + Interface folder (2 docs)
      makeCatalogItem({
        id: "spec-core-a",
        title: "Spec: Core compiler",
        navTitle: "Core compiler",
        type: "spec",
        delivery: "shipped",
        topic: "Core engine",
      }),
      makeCatalogItem({
        id: "spec-core-b",
        title: "Spec: SQLite sidecar",
        navTitle: "SQLite sidecar",
        type: "spec",
        delivery: "shipped",
        topic: "Core engine",
      }),
      makeCatalogItem({
        id: "spec-ui-a",
        title: "Spec: UI layout",
        navTitle: "UI layout",
        type: "spec",
        delivery: "in-progress",
        topic: "Interface",
      }),
      makeCatalogItem({
        id: "spec-ui-b",
        title: "Spec: Reading room",
        navTitle: "Reading room",
        type: "spec",
        delivery: "shipped",
        needsReview: true,
        topic: "Interface",
      }),
      // Guardrails: 3 auto-derived singletons -> flattens completely!
      makeCatalogItem({
        id: "landmine-a",
        title: "Landmine: Distribution guard",
        navTitle: "Distribution guard",
        type: "landmine",
        scopes: ["domain:distribution"],
      }),
      makeCatalogItem({
        id: "landmine-b",
        title: "Landmine: Runtime guard",
        navTitle: "Runtime guard",
        type: "landmine",
        scopes: ["domain:runtime"],
      }),
      makeCatalogItem({
        id: "landmine-c",
        title: "Landmine: UI guard",
        navTitle: "UI guard",
        type: "landmine",
        scopes: ["domain:ui-architecture"],
      }),
      // Foreign peer doc must stay excluded per D021
      makeCatalogItem({
        id: "bet-foreign-planned",
        title: "Strategic Bet: Peer vault bet",
        type: "strategic-bet",
        delivery: "planned",
        isLocal: false,
        inherited: true,
        originKind: "peer-workspace",
        originWorkspaceName: "Peer",
      }),
    ];

    const catchUp = makeCatchUp([
      makePendingProposal("D099-singleton-decision"),
      makePendingProposal("spec-core-a"),
    ]);

    root.render(
      <WikiWizSpine
        rpc={makeMockRpc(catalog)}
        scope={{
          mode: "workspace",
          workspacePath: "/Users/test/WikiWiz",
          workspaceSummary: makeWorkspaceSummary(),
        }}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={catalog}
        catchUpData={catchUp}
      />,
    );
    flushPendingWork();

    // 1. Foundations is open by default, flattened (single Strategy & mission topic), and includes the shipped bet with zero badges
    const foundationsList = container.querySelector('[data-spine-chapter-list="why-we-build"]');
    assert.ok(foundationsList);
    assert.equal(foundationsList.getAttribute("data-spine-chapter-flattened"), "true");
    const shippedRow = container.querySelector('[data-spine-doc="bet-shipped-onboarding"]');
    assert.ok(shippedRow, "shipped strategic bet appears inside Foundations");
    assert.equal(shippedRow.getAttribute("data-settled-baseline"), "true");
    assert.equal(
      findAll(shippedRow, (el) => el.hasAttribute("data-spine-doc-status")).length,
      0,
      "settled shipped strategic bet wears zero badges under D005",
    );

    // 2. Collapsed Decisions & Live systems both bubble their 6px pending-proposal dots
    const decisionsToggle = container.querySelector('[data-spine-chapter-toggle="decisions"]')!;
    const liveToggle = container.querySelector('[data-spine-chapter-toggle="live-systems"]')!;
    assert.ok(decisionsToggle.querySelector('[data-spine-chapter-proposal-dot="true"]'));
    assert.ok(liveToggle.querySelector('[data-spine-chapter-proposal-dot="true"]'));

    // 3. Expand Decisions & Live systems:
    //    - Decisions keeps Core engine (2) + Interface (2) closed, folds D099 directly with its 6px dot visible!
    //    - Opening decisions/topic:core-engine does NOT open live-systems/topic:core-engine!
    click(decisionsToggle);
    click(liveToggle);

    assert.equal(
      container.querySelector('[data-spine-topic-toggle-key="decisions/topic:governance"]'),
      null,
      "singleton Governance topic must not create a 1-item folder in Decisions",
    );
    const singletonRow = container.querySelector('[data-spine-doc="D099-singleton-decision"]');
    assert.ok(singletonRow, "folded singleton renders directly inside Decisions");
    assert.ok(
      singletonRow.querySelector('[data-spine-proposal-dot="true"]'),
      "folded singleton shows its pending dot immediately once Decisions opens",
    );

    const decCoreToggle = container.querySelector(
      '[data-spine-topic-toggle-key="decisions/topic:core-engine"]',
    )!;
    const liveCoreToggle = container.querySelector(
      '[data-spine-topic-toggle-key="live-systems/topic:core-engine"]',
    )!;
    assert.equal(decCoreToggle.getAttribute("data-spine-topic-expanded"), "false");
    assert.equal(liveCoreToggle.getAttribute("data-spine-topic-expanded"), "false");
    assert.ok(
      liveCoreToggle.querySelector('[data-spine-topic-proposal-dot="true"]'),
      "collapsed multi-doc folder still bubbles its pending dot",
    );

    click(decCoreToggle);
    assert.equal(decCoreToggle.getAttribute("data-spine-topic-expanded"), "true");
    assert.equal(
      liveCoreToggle.getAttribute("data-spine-topic-expanded"),
      "false",
      "chapter-scoped expandedTopicIds prevents cross-chapter bleed",
    );

    // 4. Expand Guardrails: 3 auto-derived singletons flatten cleanly with zero folder toggles
    click(container.querySelector('[data-spine-chapter-toggle="guardrails"]'));
    const guardrailsList = container.querySelector('[data-spine-chapter-list="guardrails"]')!;
    assert.equal(guardrailsList.getAttribute("data-spine-chapter-flattened"), "true");
    assert.equal(
      findAll(guardrailsList, (el) => el.hasAttribute("data-spine-topic-toggle")).length,
      0,
      "all-singleton auto-derived chapter renders zero folder toggles",
    );
    assert.ok(container.querySelector('[data-spine-doc="landmine-a"]'));
    assert.ok(container.querySelector('[data-spine-doc="landmine-b"]'));
    assert.ok(container.querySelector('[data-spine-doc="landmine-c"]'));

    // 5. Expand Future direction: only active local bets render (foreign peer excluded per D021)
    click(container.querySelector('[data-spine-chapter-toggle="future-direction"]'));
    const plannedRow = container.querySelector('[data-spine-doc="bet-planned-find"]');
    const inProgressRow = container.querySelector('[data-spine-doc="bet-progress-harness"]');
    assert.ok(plannedRow);
    assert.ok(inProgressRow);
    assert.equal(container.querySelector('[data-spine-doc="bet-foreign-planned"]'), null);
    assert.equal(
      plannedRow.querySelector('[data-spine-doc-status="Planned"]')?.getAttribute("title"),
      "Planned",
    );
    assert.equal(
      inProgressRow.querySelector('[data-spine-doc-status="In progress"]')?.getAttribute("title"),
      "In progress",
    );
  } finally {
    root.unmount();
    globals.restore();
  }
});

test("CmdkPalette routes shipped strategic bets into Foundations and active bets into Future direction", () => {
  const globals = installFakeGlobals({ width: 1440 });
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));

  try {
    const catalog: readonly NodeCatalogItem[] = [
      makeCatalogItem({
        id: "bet-shipped-one",
        title: "Strategic Bet: Shipped bet alpha",
        type: "strategic-bet",
        delivery: "shipped",
      }),
      makeCatalogItem({
        id: "bet-planned-one",
        title: "Strategic Bet: Planned bet alpha",
        type: "strategic-bet",
        delivery: "planned",
      }),
      makeCatalogItem({
        id: "bet-progress-one",
        title: "Strategic Bet: Active bet alpha",
        type: "strategic-bet",
        delivery: "in-progress",
      }),
      makeCatalogItem({
        id: "bet-unset-one",
        title: "Strategic Bet: Unset bet alpha",
        type: "strategic-bet",
      }),
    ];

    root.render(
      <CmdkPalette
        open={true}
        onClose={() => {}}
        rpc={makeMockRpc(catalog)}
        scope={{
          mode: "workspace",
          workspacePath: "/Users/test/WikiWiz",
          workspaceSummary: makeWorkspaceSummary(),
        }}
        catalogItems={catalog}
        initialQuery="alpha"
        onSelectDocument={() => {}}
      />,
    );
    flushPendingWork();

    assert.equal(
      container
        .querySelector('[data-cmdk-row-id="doc:bet-shipped-one"]')
        ?.getAttribute("data-cmdk-group-row"),
      "why-we-build",
    );
    assert.equal(
      container
        .querySelector('[data-cmdk-row-id="doc:bet-planned-one"]')
        ?.getAttribute("data-cmdk-group-row"),
      "future-direction",
    );
    assert.equal(
      container
        .querySelector('[data-cmdk-row-id="doc:bet-progress-one"]')
        ?.getAttribute("data-cmdk-group-row"),
      "future-direction",
    );
    assert.equal(
      container
        .querySelector('[data-cmdk-row-id="doc:bet-unset-one"]')
        ?.getAttribute("data-cmdk-group-row"),
      "future-direction",
    );
  } finally {
    root.unmount();
    globals.restore();
  }
});

test("268px spine badge CSS tightens spacing/truncation while honoring D005, 400/500 weights, and zero CSS backticks", () => {
  // 1. Dark-Cockpit settled baseline invariant stays untouched
  assert.equal(
    isSettledDarkCockpitBaseline({
      status: "active-truth",
      delivery: "shipped",
      needsReview: false,
    }),
    true,
  );
  assert.equal(
    describeDarkCockpitSpineStatus({
      status: "active-truth",
      delivery: "shipped",
      needsReview: false,
    }),
    null,
  );
  assert.equal(
    describeDarkCockpitSpineStatus({
      status: "active-truth",
      delivery: "planned",
      needsReview: false,
    }),
    "Planned",
  );

  // 2. Compact 268px / 380px badge layout rules
  assert.match(CATCHUP_VIEW_CSS, /\.ww-spine-doc-row\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?gap:\s*6px;/);
  assert.match(
    CATCHUP_VIEW_CSS,
    /\.ww-spine-doc-label\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?flex:\s*1 1 auto;[\s\S]*?text-overflow:\s*ellipsis;/,
  );
  assert.match(
    CATCHUP_VIEW_CSS,
    /\.ww-spine-doc-signals\s*\{[\s\S]*?flex:\s*0 0 auto;[\s\S]*?flex-shrink:\s*0;[\s\S]*?max-width:\s*none;/,
  );
  assert.match(
    CATCHUP_VIEW_CSS,
    /\.ww-spine-doc-status\s*\{[\s\S]*?flex:\s*0 0 auto;[\s\S]*?flex-shrink:\s*0;[\s\S]*?max-width:\s*none;[\s\S]*?white-space:\s*nowrap;[\s\S]*?font-size:\s*10\.5px;[\s\S]*?font-weight:\s*var\(--ww-weight-regular,\s*400\);/,
  );
  assert.match(
    CATCHUP_VIEW_CSS,
    /\.ww-spine-proposal-dot\s*\{[\s\S]*?width:\s*6px;[\s\S]*?height:\s*6px;[\s\S]*?flex-shrink:\s*0;/,
  );
  assert.match(
    CATCHUP_VIEW_CSS,
    /\.ww-spine-chapter-list\[data-spine-chapter-flattened="false"\]\s*>\s*\.ww-spine-doc-row\s*\{[\s\S]*?margin-inline-start:\s*13px;/,
  );

  // 3. Zero backticks inside the CSS template literal (`landmine-css-template-literal-backticks`)
  assert.equal(CATCHUP_VIEW_CSS.includes("`"), false);
  const stylesSource = fs.readFileSync(STYLES_SOURCE_PATH, "utf8");
  const templateMatch = /export const CATCHUP_VIEW_CSS = `([\s\S]*?)`\.trim\(\);/u.exec(
    stylesSource,
  );
  assert.ok(templateMatch && templateMatch[1]);
  assert.equal(
    templateMatch[1].includes("`"),
    false,
    "CATCHUP_VIEW_CSS source template must contain zero backticks",
  );

  // 4. Font weights strictly 400 / 500, zero uppercase, zero raw hex/rgb/hsl colors
  const weights = [...CATCHUP_VIEW_CSS.matchAll(/font-weight:\s*([^;]+);/gu)].map((m) =>
    m[1]!.trim(),
  );
  assert.ok(weights.length >= 12);
  for (const w of weights) {
    assert.ok(
      w === "400" ||
        w === "500" ||
        w === "var(--ww-weight-regular, 400)" ||
        w === "var(--ww-weight-medium, 500)",
      `Disallowed font-weight "${w}"`,
    );
  }
  assert.equal(/text-transform:\s*uppercase/iu.test(CATCHUP_VIEW_CSS), false);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/u.test(CATCHUP_VIEW_CSS), false);
  assert.equal(/\b(?:rgba?|hsla?)\s*\(/u.test(CATCHUP_VIEW_CSS), false);
  assert.ok(buildPendingTargetNodeSet(makeCatchUp([makePendingProposal("D001")])).has("D001"));
});

test("WOS-199: all-singleton explicit-topic chapter flattens to folders: [] and renders directly on the hairline", () => {
  const futureItems = [
    makeCatalogItem({
      id: "bet-realtime",
      title: "Strategic Bet: Live sync",
      navTitle: "Live sync",
      type: "strategic-bet",
      delivery: "in-progress",
      topic: "Realtime",
    }),
    makeCatalogItem({
      id: "bet-mission",
      title: "Strategic Bet: Multi-harness support",
      navTitle: "Multi-harness support",
      type: "strategic-bet",
      delivery: "planned",
      topic: "Strategy & mission",
    }),
  ];
  const chapters = groupCatalogIntoSpineChapters(futureItems, new Set());
  const futureChapter = chapters.find((c) => c.id === "future-direction")!;
  assert.ok(futureChapter);

  const layout = partitionSpineRowsByTopic(futureChapter.items);
  assert.equal(layout.folders.length, 0, "all-singleton explicit topics must yield folders: []");
  assert.deepEqual(
    layout.unfolderedItems.map((row) => row.nodeId),
    ["bet-realtime", "bet-mission"],
  );

  const foldedGroups = groupSpineRowsByTopic(futureChapter.items);
  assert.equal(foldedGroups.length, 1);
  assert.equal(foldedGroups[0]?.topicId, "topic:general");
  assert.equal(foldedGroups[0]?.items.length, 2);

  // Live mount check: zero 1-item topic toggles rendered inside Future direction
  const globals = installFakeGlobals({ width: 268 });
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));
  try {
    root.render(
      <WikiWizSpine
        rpc={makeMockRpc(futureItems)}
        scope={{
          mode: "workspace",
          workspacePath: "/Users/test/WikiWiz",
          workspaceSummary: makeWorkspaceSummary(),
        }}
        activeTarget={{ kind: "primer" }}
        onSelectTarget={() => {}}
        onOpenCmdk={() => {}}
        catalogItems={futureItems}
        catchUpData={makeCatchUp([])}
      />,
    );
    flushPendingWork();
    click(container.querySelector('[data-spine-chapter-toggle="future-direction"]'));
    const futureList = container.querySelector('[data-spine-chapter-list="future-direction"]')!;
    assert.equal(futureList.getAttribute("data-spine-chapter-flattened"), "true");
    assert.equal(
      findAll(futureList, (el) => el.hasAttribute("data-spine-topic-toggle")).length,
      0,
      "Future direction with two 1-item explicit topics must render zero topic folder toggles",
    );
    assert.ok(container.querySelector('[data-spine-doc="bet-realtime"]'));
    assert.ok(container.querySelector('[data-spine-doc="bet-mission"]'));
  } finally {
    root.unmount();
    globals.restore();
  }
});

test("WOS-199: narrow Command Palette stacks action title and description cleanly at <=520px", () => {
  assert.match(
    CMDK_VIEW_CSS,
    /@media\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\.ww-cmdk-row\[data-cmdk-row-kind="action"\]\s*\{[\s\S]*?flex-direction:\s*column;[\s\S]*?align-items:\s*flex-start;[\s\S]*?gap:\s*2px;/,
  );
  assert.match(
    CMDK_VIEW_CSS,
    /@media\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\.ww-cmdk-glide\s*\{\s*display:\s*none;\s*\}/,
  );
  assert.equal(CMDK_VIEW_CSS.includes("`"), false);
});

test("WOS-199: Home pending-changes link pluralizes cleanly for count === 1 vs count > 1", () => {
  assert.deepEqual(
    Object.keys(primerEnMessages).sort(),
    Object.keys(primerZhMessages).sort(),
    "primerEnMessages and primerZhMessages must hold the exact same key set",
  );
  const en = createPrimerTranslator(undefined, "en");
  assert.equal(en("catchUpLinkSingle", { count: 1 }), "Review 1 pending change in Inbox");
  assert.equal(en("catchUpLink", { count: 2 }), "Review 2 pending changes in Inbox");

  const zh = createPrimerTranslator(undefined, "zh");
  assert.equal(zh("catchUpLinkSingle", { count: 1 }), "在收件箱查看 1 项待审核变更");
  assert.equal(zh("catchUpLink", { count: 2 }), "在收件箱查看 2 项待审核变更");
});
