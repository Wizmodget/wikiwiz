import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildNodeTitleIndex } from "@wikiwiz/ui/design-system";
import { InboxView, InlineDocumentProposals } from "@wikiwiz/ui/views/inbox";
import { createInboxTranslate } from "@wikiwiz/ui/views/inbox/messages.js";
import { isSafeProvenanceUri, ProvenanceRefList } from "@wikiwiz/ui/views/inbox/provenance.js";
import { INBOX_VIEW_CSS } from "@wikiwiz/ui/views/inbox/styles.js";
import type { InboxProposalItem, NodeCatalogItem } from "../../../src/contracts/rpc.js";
import { mountTestComponent, type MountedTestTree } from "../../helpers/vnode-harness.js";
import {
  createInboxItem,
  createInboxScope,
  createMixedQueue,
  createMockInboxRpc,
  createNavigationSpies,
} from "./mock-rpc.js";
import { createInboxProps, settle } from "./test-utils.js";

function cards(mounted: MountedTestTree<any>): string[] {
  return mounted
    .findAll((el) => "data-inbox-proposal" in el.props)
    .map((el) => String(el.props["data-inbox-proposal"]));
}

const SAMPLE_CATALOG: readonly NodeCatalogItem[] = [
  {
    id: "decision-ratification-inbox",
    title: "D007: Ratification Inbox Workflow",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    owners: ["john"],
    scopes: ["domain:governance"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: "wiki/decisions/decision-ratification-inbox.md",
    contentSha256: "2".repeat(64),
    governanceZone: "human-ratified",
    l0Signature:
      "[decision-ratification-inbox | decision | ratified-decision] — Human review queue for staged Context Diffs.",
    l0Tokens: 20,
    l1Tokens: 120,
    l2Tokens: 450,
    outboundEdgeCount: 2,
    inboundEdgeCount: 1,
  },
  {
    id: "D001-hybrid-git-markdown-storage",
    title: "D001: Hybrid Git Markdown + Disposable SQLite Sidecars",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    owners: ["john"],
    scopes: ["domain:storage-architecture"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: "wiki/decisions/D001-hybrid-git-markdown-storage.md",
    contentSha256: "3".repeat(64),
    governanceZone: "human-ratified",
    l0Signature:
      "[D001-hybrid-git-markdown-storage | decision | ratified-decision] — Canonical Markdown in Git with disposable SQLite sidecars.",
    l0Tokens: 22,
    l1Tokens: 140,
    l2Tokens: 500,
    outboundEdgeCount: 1,
    inboundEdgeCount: 3,
  },
  {
    id: "spec-human-ui-and-reading-ergonomics",
    title: "Spec: Human-First WikiWiz UI & Reading Ergonomics",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "in-progress",
    owners: ["john"],
    scopes: ["domain:design"],
    invariants: { prose_max_measure_ch: 68 },
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: "wiki/specs/spec-human-ui-and-reading-ergonomics.md",
    contentSha256: "4".repeat(64),
    governanceZone: "human-ratified",
    l0Signature:
      "[spec-human-ui-and-reading-ergonomics | spec | active-truth | in-progress] — Calm typography and editorial review workflow.",
    l0Tokens: 24,
    l1Tokens: 150,
    l2Tokens: 600,
    outboundEdgeCount: 2,
    inboundEdgeCount: 0,
  },
];

describe("Review Queue sidebar, editorial brief & proposed-version-first inspection", () => {
  it("loads the pending queue with secondary filters collapsed, human source attribution, and zero raw UUIDs", async () => {
    const mock = createMockInboxRpc({ items: createMixedQueue() });
    const selectionCalls: (string | null)[] = [];
    const pendingCountCalls: number[] = [];
    const { navigation } = createNavigationSpies();
    const catalogIndex = buildNodeTitleIndex(SAMPLE_CATALOG);

    const mounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: mock.client,
        scope: createInboxScope(),
        navigation,
        catalogItems: SAMPLE_CATALOG,
        catalogIndex,
        selectedProposalId: null,
        onSelectProposal: (proposalId) => selectionCalls.push(proposalId),
        onPendingCountChange: (count) => pendingCountCalls.push(count),
      }),
    );
    await settle(mounted);

    assert.equal(mock.listCalls.length, 1, "one load per filter/scope change");
    const firstList = mock.listCalls[0]!;
    assert.equal(firstList.scopeMode, "workspace");
    assert.equal(firstList.workspacePath, "/Users/test/WizOS/WikiWiz");
    assert.deepEqual(firstList.statuses, ["pending"]);

    assert.deepEqual(cards(mounted), ["prop-pending", "prop-frontier"]);
    assert.equal(pendingCountCalls.at(-1), 2);
    assert.equal(selectionCalls[0], "prop-pending", "auto-selects the first pending card");

    // Single-column feed: zero <select>, zero Refresh button, zero secondary filter drawer.
    assert.equal(mounted.findAll((el) => el.type === "select").length, 0);
    assert.equal(mounted.findByAttr("data-action", "refresh-inbox"), null);
    assert.equal(mounted.findByAttr("data-inbox-secondary-filters", "true"), null);
    assert.equal(mounted.findByAttr("data-inbox-caught-up", "true"), null);

    // Never leaks raw proposalId UUIDs or technical `producer_id` strings in visible copy
    const fullText = mounted.textContent(mounted.root);
    assert.ok(!fullText.includes("prop-pending"), "must not render raw proposalId UUIDs");
    assert.ok(!fullText.includes("prop-frontier"), "must not render raw proposalId UUIDs");
    assert.ok(!fullText.includes("daily-harvester"), "must replace raw producer_id with human source");
    assert.match(fullText, /Sweeper/);
    assert.match(fullText, /2 drafts on this doc/);
    assert.match(fullText, /Open both in doc/);
    assert.match(fullText, /D007: Ratification Inbox Workflow/);

    mounted.unmount();
  });

  it("leads queue cards with semantic 1-pill badges, resolves # Heading for net-new create-node cards, and shows D020 origin labels", async () => {
    const catalogIndex = buildNodeTitleIndex(SAMPLE_CATALOG);
    const items: readonly InboxProposalItem[] = [
      createInboxItem({
        proposalId: "uuid-9911-landmine",
        operation: "create-node",
        targetNodeId: "landmine-sqlite-dqs",
        candidateNodeType: "landmine",
        producerId: "dsh-session:7df7aa",
        modelTier: "economy",
        proposedMarkdown: [
          "---",
          "id: landmine-sqlite-dqs",
          "type: landmine",
          "status: active-truth",
          "---",
          "",
          "# Landmine: SQLite Double-Quoted String Trap",
          "",
          "SQLite treats double-quoted identifiers as string literals when unbound.",
        ].join("\n"),
      }),
      createInboxItem({
        proposalId: "uuid-9912-spec",
        operation: "patch-node",
        targetNodeId: "spec-human-ui-and-reading-ergonomics",
        candidateNodeType: "spec",
        producerId: "wikiweb-atlas",
        modelTier: "human",
      }),
      createInboxItem({
        proposalId: "uuid-9913-supersede",
        operation: "supersede-node",
        targetNodeId: "D008-unified-review-flow",
        supersedesNodeId: "decision-ratification-inbox",
        candidateNodeType: "decision",
        producerId: "weekly-gardener",
        modelTier: "frontier",
        proposedMarkdown: [
          "---",
          "id: D008-unified-review-flow",
          "type: decision",
          "status: ratified-decision",
          "---",
          "",
          "# D008: Unified Editorial Review Flow",
          "",
          "Replaces legacy diff triage.",
        ].join("\n"),
      }),
      createInboxItem({
        proposalId: "uuid-9914-flag",
        operation: "flag-needs-review",
        targetNodeId: "D001-hybrid-git-markdown-storage",
        candidateNodeType: "decision",
        producerId: "daily-harvester",
        modelTier: "economy",
      }),
      createInboxItem({
        proposalId: "uuid-9915-archive",
        operation: "archive-node",
        targetNodeId: "ng-cut-1-boundaries",
        candidateNodeType: "non-goal",
        producerId: "weekly-gardener",
        modelTier: "frontier",
        proposedMarkdown: [
          "---",
          "id: ng-cut-1-boundaries",
          "type: non-goal",
          "status: archived",
          "---",
          "",
          "# Non-Goal: Cut 1 Scope Boundaries",
        ].join("\n"),
      }),
    ];
    // Ensure net-new / uncatalogued items without existing snapshots resolve from `# Heading`
    const normalizedItems: readonly InboxProposalItem[] = items.map((item, idx) =>
      idx === 2 || idx === 4 ? { ...item, currentTargetNode: null } : item,
    );

    const mock = createMockInboxRpc({ items: normalizedItems });
    const { navigation } = createNavigationSpies();
    const mounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: mock.client,
        scope: createInboxScope(),
        navigation,
        catalogIndex,
        selectedProposalId: "uuid-9911-landmine",
        onSelectProposal: () => {},
      }),
    );
    await settle(mounted);

    const reasonPills = mounted
      .findAll((el) => "data-proposal-reason-pill" in el.props)
      .slice(0, 5)
      .map((el) => mounted.textContent(el));
    assert.deepEqual(reasonPills, [
      "New guardrail",
      "Spec update",
      "Replaces earlier rule",
      "Conflict",
      "Retire doc",
    ]);

    const cardTitles = mounted
      .findAll((el) => el.props["data-inbox-card-title"] === "true")
      .map((el) => mounted.textContent(el));
    assert.deepEqual(cardTitles, [
      "SQLite Double-Quoted String Trap",
      "Human-First WikiWiz UI & Reading Ergonomics",
      "D008: Unified Editorial Review Flow",
      "D001: Hybrid Git Markdown + Disposable SQLite Sidecars",
      "Cut 1 Scope Boundaries",
    ]);

    const sourceLabels = mounted
      .findAll((el) => "data-inbox-card-source" in el.props)
      .map((el) => mounted.textContent(el));
    assert.deepEqual(sourceLabels, [
      "From chat",
      "Your edit",
      "Sweeper",
      "Sweeper",
      "Sweeper",
    ]);

    assert.ok(!mounted.textContent(mounted.root).includes("uuid-9911-landmine"));

    mounted.unmount();
  });

  it("parses inline Markdown in rationale, strips heading backticks, and formats slash-delimited session sources + static commit/file receipts", async () => {
    const item = createInboxItem({
      proposalId: "prop-dogfood-real",
      operation: "create-node",
      targetNodeId: "landmine-dsh-working-directory-service",
      candidateNodeType: "landmine",
      producerId: "dsh-session/wos-20",
      modelTier: "economy",
      rationale:
        "In DSH `0.2.2-rc.1`, `ctx.get(\"workingDirectory\")` returns *WorkingDirectoryService* rather than a **path string**.",
      proposedMarkdown: [
        "---",
        "id: landmine-dsh-working-directory-service",
        "type: landmine",
        "status: exploratory",
        "owners: [john]",
        "---",
        "",
        "# Landmine: DSH `workingDirectory` Context Value Is a `WorkingDirectoryService`",
        "",
        "Always await `ensure(exec.agent, exec.signal)`.",
      ].join("\n"),
      provenanceRefs: [
        { uri: "linear://WOS-20", kind: "work-ref" },
        { uri: "62cba332a6538655e97641dfb884b6161f85f51c", kind: "git-commit" },
        { uri: "packages/dsh-plugin/src/host/runtime.ts", kind: "file-path" },
        { uri: "javascript:alert(1)", kind: "file-path" },
      ],
    });
    const mock = createMockInboxRpc({ items: [item] });
    const { navigation } = createNavigationSpies();
    const mounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: mock.client,
        scope: createInboxScope(),
        navigation,
        selectedProposalId: "prop-dogfood-real",
        onSelectProposal: () => {},
      }),
    );
    await settle(mounted);

    const cardSource = mounted.findByAttr("data-inbox-card-source", "dsh-session/wos-20");
    assert.ok(cardSource);
    assert.equal(mounted.textContent(cardSource), "From chat");

    const cardTitle = mounted.findByAttr("data-inbox-card-title", "true");
    assert.ok(cardTitle);
    assert.equal(
      mounted.textContent(cardTitle),
      "DSH workingDirectory Context Value Is a WorkingDirectoryService",
    );

    const summary = mounted.findByAttr("data-brief-summary", "true");
    assert.ok(summary);
    const summaryText = mounted.textContent(summary);
    assert.ok(!summaryText.includes("`0.2.2-rc.1`"), "inline code backticks must be parsed");
    assert.ok(!summaryText.includes("**path string**"), "inline bold asterisks must be parsed");

    mounted.unmount();

    const tr = createInboxTranslate(undefined, "en");
    const provMounted = mountTestComponent(ProvenanceRefList, {
      refs: item.proposal.provenanceRefs,
      t: tr,
      navigation,
    });
    const staticChips = provMounted
      .findAll((el) => el.props["data-provenance-static"] === "true")
      .map((el) => provMounted.textContent(el));
    assert.deepEqual(staticChips, [
      "Change 62cba33",
      "packages/dsh-plugin/src/host/runtime.ts",
    ]);
    assert.equal(provMounted.findAll((el) => "data-provenance-unsafe" in el.props).length, 1);
    provMounted.unmount();
  });

  it("renders collapsed-by-default Sources (N) disclosure in InlineDocumentProposals with safe provenance chips", async () => {
    const catalogIndex = buildNodeTitleIndex(SAMPLE_CATALOG);
    const item = createInboxItem({
      proposalId: "prop-uuid-7788",
      operation: "patch-node",
      targetNodeId: "spec-human-ui-and-reading-ergonomics",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      provenanceRefs: [
        { uri: "linear://WOS-16", kind: "work-ref", excerpt: "WOS-16 landing receipt" },
        { uri: "git://commit/1805b329999999999999", kind: "git-commit" },
        { uri: "dsh://session/abc12345def", kind: "dsh-session" },
        { uri: "wiki://node/D001-hybrid-git-markdown-storage", kind: "wiki-node" },
        { uri: "javascript:alert(document.cookie)", kind: "file-path" },
        { uri: "data:text/html,<script>alert(1)</script>", kind: "file-path" },
      ],
    });
    const mock = createMockInboxRpc({ items: [item] });
    const { navigation, openedAtlas } = createNavigationSpies();

    const mounted = mountTestComponent(InlineDocumentProposals, {
      rpc: mock.client,
      scope: createInboxScope(),
      targetNodeId: "spec-human-ui-and-reading-ergonomics",
      initialProposals: [item],
      locale: "en",
      catalogIndex,
      navigation,
    });
    await settle(mounted);

    const toggle = mounted.findByAttr("data-action", "toggle-inline-sources");
    assert.ok(toggle);
    assert.equal(toggle.props["aria-expanded"], "false");
    assert.match(mounted.textContent(toggle), /Sources \(6\)/);
    assert.equal(mounted.findByAttr("data-inbox-provenance", "true"), null);

    toggle.props.onClick();
    await settle(mounted);
    assert.equal(mounted.findByAttr("data-action", "toggle-inline-sources")?.props["aria-expanded"], "true");

    const links = mounted.findAll(
      (el) => el.type === "a" && "data-provenance-kind" in el.props,
    );
    assert.equal(links.length, 4);
    assert.deepEqual(
      links.map((link) => mounted.textContent(link)),
      [
        "Linear WOS-16",
        "Change 1805b32",
        "Session abc12345",
        "D001: Hybrid Git Markdown + Disposable SQLite Sidecars",
      ],
    );

    let prevented = false;
    links[3]!.props.onClick({ preventDefault: () => (prevented = true) });
    assert.equal(prevented, true);
    assert.deepEqual(openedAtlas, ["D001-hybrid-git-markdown-storage"]);

    const unsafe = mounted.findAll((el) => "data-provenance-unsafe" in el.props);
    assert.equal(unsafe.length, 2);
    assert.equal(
      mounted.findAll(
        (el) => el.type === "a" && /javascript:|data:/u.test(String(el.props.href)),
      ).length,
      0,
    );

    mounted.unmount();
  });

  it("allows only known provenance schemes into clickable anchors", () => {
    for (const safe of [
      "linear://WOS-7",
      "github://Wizmodget/wikiwiz/issues/42",
      "jira://PROJ-123",
      "wizwork://WOS-99",
      "git://commit/a748d71",
      "dsh://session/abc123",
      "wiki://node/decision-ratification-inbox",
      "wikiwiz://node/n1",
      "https://linear.app/wizmodget/issue/WOS-7",
      "http://example.com/receipt",
    ]) {
      assert.equal(isSafeProvenanceUri(safe), true, `${safe} should be linkable`);
    }
    for (const unsafe of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "//example.com/scheme-relative",
      "not-a-uri",
    ]) {
      assert.equal(isSafeProvenanceUri(unsafe), false, `${unsafe} must render inert`);
    }
  });

  it("renders Chinese editorial copy when the active locale is zh", async () => {
    const mock = createMockInboxRpc({ items: [createInboxItem()] });
    const { navigation } = createNavigationSpies();
    const mountedZh = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: mock.client,
        scope: createInboxScope(),
        navigation,
        selectedProposalId: "prop-101",
        onSelectProposal: () => {},
        locale: "zh-CN",
      }),
    );
    await settle(mountedZh);
    const text = mountedZh.textContent(mountedZh.root);
    assert.match(text, /收件箱/);
    assert.match(text, /规则更新/);
    assert.match(text, /清扫器/);
    assert.match(text, /预览变更/);
    assert.match(text, /批准/);
    mountedZh.unmount();
  });

  it("surfaces list failures and empty queues without crashing", async () => {
    const failing = createMockInboxRpc({
      listError: new Error("staging.sqlite is unavailable"),
    });
    const { navigation } = createNavigationSpies();
    const errorMounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: failing.client,
        scope: createInboxScope(),
        navigation,
        selectedProposalId: null,
        onSelectProposal: () => {},
      }),
    );
    await settle(errorMounted);
    const errorBanner = errorMounted.findByAttr("data-inbox-queue-error", "true");
    assert.ok(errorBanner);
    assert.match(errorMounted.textContent(errorBanner), /staging\.sqlite is unavailable/);
    errorMounted.unmount();

    const empty = createMockInboxRpc({ items: [] });
    const emptyMounted = mountTestComponent(
      InboxView,
      createInboxProps({
        rpc: empty.client,
        scope: createInboxScope(),
        navigation,
        selectedProposalId: null,
        onSelectProposal: () => {},
      }),
    );
    await settle(emptyMounted);
    assert.ok(emptyMounted.findByAttr("data-inbox-empty", "true"));
    assert.match(emptyMounted.textContent(emptyMounted.root), /Review queue is clear/);
    emptyMounted.unmount();
  });
});

export type { InboxProposalItem };
