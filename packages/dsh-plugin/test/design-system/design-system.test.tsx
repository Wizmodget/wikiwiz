import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildNodeTitleIndex,
  cleanDisplayTitle,
  deriveTopicLabel,
  describeCertification,
  describeDarkCockpitSpineStatus,
  describeDelivery,
  estimateReadingMinutesLeft,
  extractAnchoredKeyPoints,
  extractHumanThesis,
  extractTocHeadings,
  flowColumnForNodeType,
  GuardrailBanner,
  groupChapterItemsByTopic,
  groupScopesForHumans,
  InvariantsSpecTable,
  isSettledDarkCockpitBaseline,
  resolveNodeNavTitle,
  resolveSpineNavTitle,
  RichMarkdownArticle,
  slugifyTopicId,
  spineChapterForNodeType,
  stripMarkdownInlineFormatting,
  SupersessionBanner,
  WIKIWIZ_ACCENT_TOKENS,
  WIKIWIZ_DESIGN_SYSTEM_CSS,
  WIKIWIZ_FLOW_COLUMNS,
  WIKIWIZ_RADIUS_TOKENS,
  WIKIWIZ_SPINE_CHAPTERS,
  WIKIWIZ_WEIGHT_SCALE,
} from "@wikiwiz/ui/design-system";
import type { NodeCatalogItem } from "../../src/contracts/rpc.js";
import { mountTestComponent } from "../helpers/vnode-harness.js";

const SAMPLE_CATALOG: readonly NodeCatalogItem[] = [
  {
    id: "D001-hybrid-git-markdown-storage",
    title: "D001: Hybrid Split-Plane Storage",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    owners: ["john"],
    scopes: ["domain:storage-architecture", "path:wiki/**"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: "wiki/decisions/D001-hybrid-git-markdown-storage.md",
    contentSha256: "1".repeat(64),
    governanceZone: "human-ratified",
    l0Signature:
      "[D001-hybrid-git-markdown-storage | decision | ratified-decision] — Canonical Git Markdown paired with disposable SQLite sidecars. (scopes: domain:storage-architecture, path:wiki/**)",
    l0Tokens: 28,
    l1Tokens: 140,
    l2Tokens: 480,
    outboundEdgeCount: 1,
    inboundEdgeCount: 4,
  },
];

describe("Human-First Design System (`WOS-21`)", () => {
  it("strips machine prefixes/scopes from L0 theses, cleans redundant title prefixes, and hides unset delivery", () => {
    assert.equal(
      extractHumanThesis(SAMPLE_CATALOG[0]!.l0Signature, SAMPLE_CATALOG[0]!.title),
      "Canonical Git Markdown paired with disposable SQLite sidecars.",
    );

    assert.deepEqual(cleanDisplayTitle("Spec: WikiWiz Node Anatomy"), {
      codeTag: null,
      headline: "WikiWiz Node Anatomy",
    });
    assert.deepEqual(cleanDisplayTitle("D001: Hybrid Split-Plane Storage"), {
      codeTag: "D001",
      headline: "Hybrid Split-Plane Storage",
    });

    assert.equal(describeCertification("ratified-decision").label, "Ratified");
    assert.equal(describeDelivery(undefined), null);
    assert.equal(describeDelivery("shipped")?.label, "Shipped");

    const grouped = groupScopesForHumans([
      "domain:design",
      "surface:dsh-web-gui",
      "path:packages/dsh-plugin/**",
      "gate:verify",
    ]);
    assert.deepEqual(grouped.domains, ["design"]);
    assert.deepEqual(grouped.surfaces, ["dsh-web-gui"]);
    assert.deepEqual(grouped.paths, ["packages/dsh-plugin/**"]);
    assert.deepEqual(grouped.gates, ["verify"]);

    assert.ok(
      !/#[0-9a-fA-F]{3,8}\b/.test(WIKIWIZ_DESIGN_SYSTEM_CSS),
      "design-system CSS must stay 100% token-pure with zero hex literals",
    );
  });

  it("renders rich Markdown with GFM tables, inline formatting, math arrows, H1 dedup, and human-titled wikilinks", () => {
    const index = buildNodeTitleIndex(SAMPLE_CATALOG);
    const clicked: string[] = [];

    const md = [
      "# Duplicate H1 Should Be Stripped",
      "",
      "## Core Architecture ($\\rightarrow$ Clean Arrows)",
      "",
      "This is **bold**, *italic*, `inlineCode()`, and a reference to `[[D001-hybrid-git-markdown-storage]]`.",
      "",
      "| Question | Answer |",
      "| :--- | :--- |",
      "| Storage | [[D001-hybrid-git-markdown-storage]] |",
      "",
      "---",
      "",
      "> Calm reading wins.",
    ].join("\n");

    const mounted = mountTestComponent(RichMarkdownArticle, {
      markdown: md,
      catalogIndex: index,
      onSelectNode: (id) => clicked.push(id),
    });

    const fullText = mounted.textContent(mounted.root!);
    assert.ok(!fullText.includes("Duplicate H1 Should Be Stripped"), "leading H1 must be stripped");
    assert.ok(!fullText.includes("**bold**"), "raw ** markers must not leak");
    assert.ok(!fullText.includes("\\rightarrow"), "raw LaTeX arrows must normalize to →");
    assert.ok(fullText.includes("Core Architecture (→ Clean Arrows)"));
    assert.ok(
      fullText.includes("D001 · Hybrid Split-Plane Storage"),
      "inline wikilink must render concise resolveSpineNavTitle",
    );

    const table = mounted.find((el) => el.type === "table");
    assert.ok(table, "GFM pipe table must render as a semantic <table>");

    const wikilinkBtn = mounted.findByAttr("data-atlas-wikilink", "D001-hybrid-git-markdown-storage");
    assert.ok(wikilinkBtn);
    assert.match(String(wikilinkBtn.props.className), /\bww-wikilink-chip\b/);
    assert.match(String(wikilinkBtn.props.title), /Canonical Git Markdown/);
    wikilinkBtn.props.onClick();
    assert.deepEqual(clicked, ["D001-hybrid-git-markdown-storage"]);

    mounted.unmount();

    // Verify zero extra spaces inside surrounding parentheses and unboxed CSS on .ww-wikilink-chip
    const navIndex = buildNodeTitleIndex([
      {
        ...SAMPLE_CATALOG[0]!,
        navTitle: "D001 · Git + SQLite storage",
      },
    ]);
    const parenMounted = mountTestComponent(RichMarkdownArticle, {
      markdown: "Grounded in ( [[D001-hybrid-git-markdown-storage]] ) for speed.",
      catalogIndex: navIndex,
      onSelectNode: () => {},
    });
    assert.equal(
      parenMounted.textContent(parenMounted.root!),
      "Grounded in (D001 · Git + SQLite storage) for speed.",
    );
    parenMounted.unmount();
    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /\.ww-wikilink-chip[\s\S]*?border:\s*none/);
    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /\.ww-wikilink-chip:hover[\s\S]*?text-decoration:\s*underline/);
  });

  it("renders deterministic typed cards (InvariantsSpecTable & SupersessionBanner)", () => {
    const index = buildNodeTitleIndex(SAMPLE_CATALOG);
    const mountedTable = mountTestComponent(InvariantsSpecTable, {
      invariants: {
        prose_max_measure_ch: 68,
        require_live_browser_visual_check: true,
      },
    });
    const text = mountedTable.textContent(mountedTable.root!);
    assert.match(text, /Prose max measure ch/);
    assert.match(text, /68/);
    assert.match(text, /Yes/);
    mountedTable.unmount();

    const banner = mountTestComponent(SupersessionBanner, {
      supersededByIds: ["D001-hybrid-git-markdown-storage"],
      catalogIndex: index,
    });
    const bannerText = banner.textContent(banner.root!);
    assert.match(bannerText, /D001: Hybrid Split-Plane Storage/);
    assert.ok(!bannerText.includes("—"), "SupersessionBanner must not contain em dashes");
    banner.unmount();

    const landmineBanner = mountTestComponent(GuardrailBanner, { type: "landmine" });
    const landmineText = landmineBanner.textContent(landmineBanner.root!);
    assert.match(landmineText, /Known pitfall/);
    assert.ok(!landmineText.includes("Operational landmine"));
    assert.ok(!landmineText.includes("—"));
    landmineBanner.unmount();

    const killedBanner = mountTestComponent(GuardrailBanner, { type: "killed-approach" });
    const killedText = killedBanner.textContent(killedBanner.root!);
    assert.match(killedText, /Ruled-out approach · already tested/);
    assert.ok(!killedText.includes("Falsified approach"));
    assert.ok(!killedText.includes("—"));
    killedBanner.unmount();

    const nonGoalBanner = mountTestComponent(GuardrailBanner, { type: "non-goal" });
    const nonGoalText = nonGoalBanner.textContent(nonGoalBanner.root!);
    assert.match(nonGoalText, /Out of scope for now/);
    assert.ok(!nonGoalText.includes("Phase-scoped non-goal"));
    assert.ok(!nonGoalText.includes("—"));
    nonGoalBanner.unmount();
  });

  it("enforces Sprint 2 Arc concentric radii, 400/500-only weights, Dark-Cockpit rules, and paragraph-anchored Key Points (`WOS-25`)", () => {
    // 1. Concentric radius & 400/500 weight tokens
    assert.deepEqual(WIKIWIZ_RADIUS_TOKENS, {
      surface: "20px",
      panel: "14px",
      control: "10px",
      chip: "6px",
    });
    assert.deepEqual(WIKIWIZ_WEIGHT_SCALE, { regular: 400, medium: 500 });
    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /--ww-radius-surface:\s*20px/);
    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /--ww-radius-panel:\s*14px/);
    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /--ww-radius-control:\s*10px/);
    assert.ok(
      !/text-transform:\s*uppercase/i.test(WIKIWIZ_DESIGN_SYSTEM_CSS),
      "Arc anti-clutter rule: zero text-transform: uppercase in design-system CSS",
    );
    assert.ok(
      !/\b(?:rgba?|hsla?)\s*\(/i.test(WIKIWIZ_DESIGN_SYSTEM_CSS),
      "design-system CSS must not contain hardcoded rgb/hsl color functions",
    );

    const declaredWeights = [
      ...WIKIWIZ_DESIGN_SYSTEM_CSS.matchAll(/font-weight:\s*([^;]+);/g),
    ].map((m) => m[1]!.trim());
    assert.ok(declaredWeights.length >= 8);
    for (const weight of declaredWeights) {
      assert.ok(
        weight === "400" ||
          weight === "500" ||
          weight === "var(--ww-weight-regular, 400)" ||
          weight === "var(--ww-weight-medium, 500)",
        `Disallowed font-weight "${weight}": Sprint 2 permits only 400 and 500`,
      );
    }

    // 2. Sentence-case chapters, 4-column flow & Dark-Cockpit badge suppression
    assert.deepEqual(
      WIKIWIZ_FLOW_COLUMNS.map((c) => c.title),
      ["Foundations", "Decisions", "Live systems", "Guardrails"],
    );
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
    assert.equal(spineChapterForNodeType("vision"), "why-we-build");
    assert.equal(spineChapterForNodeType("playbook"), "live-systems");
    assert.equal(spineChapterForNodeType("strategic-bet"), "future-direction");
    assert.equal(
      WIKIWIZ_SPINE_CHAPTERS.find((c) => c.id === "future-direction")?.hideWhenEmpty,
      true,
    );
    assert.equal(flowColumnForNodeType("strategic-bet"), "why-we-build");
    assert.equal(flowColumnForNodeType("landmine"), "guardrails");

    assert.equal(
      isSettledDarkCockpitBaseline({
        status: "ratified-decision",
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
        delivery: "in-progress",
        needsReview: false,
      }),
      "In progress",
    );
    assert.equal(
      describeDarkCockpitSpineStatus({
        status: "exploratory",
        needsReview: false,
      }),
      "Draft",
    );
    assert.equal(
      describeDarkCockpitSpineStatus({
        status: "active-truth",
        delivery: "shipped",
        needsReview: true,
      }),
      "Needs review",
    );

    // 3. Paragraph-anchored Key Points + Read-Along TOC parity with RichMarkdownArticle
    const sampleDoc = [
      "# D005: One Calm Place",
      "",
      "## Context",
      "",
      "Splitting reading, triage, and causal maps across four top tabs created unnecessary context switching.",
      "",
      "## Decision",
      "",
      "1. Quiet Dark-Cockpit Chapter Spine keeps settled shipped truth free of badge clutter.",
      "2. Staged diffs render inline inside the target article with 1-keystroke certification.",
      "",
      "## Tradeoffs",
      "",
      "Existing wrapper exports stay intact until shell consolidation lands.",
    ].join("\n");

    const toc = extractTocHeadings(sampleDoc);
    assert.deepEqual(
      toc.map((h) => h.title),
      ["Context", "Decision", "Tradeoffs"],
    );

    const keyPoints = extractAnchoredKeyPoints({ bodyMarkdown: sampleDoc, maxPoints: 4 });
    assert.equal(keyPoints.length, 4);
    assert.deepEqual(
      keyPoints.map((kp) => kp.number),
      [1, 2, 3, 4],
    );
    assert.equal(keyPoints[0]!.sectionTitle, "Context");
    assert.equal(keyPoints[1]!.sectionTitle, "Decision");

    const targetAnchor = keyPoints[1]!.anchorId;
    const mountedArticle = mountTestComponent(RichMarkdownArticle, {
      markdown: sampleDoc,
      highlightedAnchorId: targetAnchor,
    });
    for (const kp of keyPoints) {
      const anchoredNode = mountedArticle.findByAttr("data-section-anchor", kp.anchorId);
      assert.ok(
        anchoredNode,
        `Key point #${kp.number} anchor "${kp.anchorId}" must exist on RichMarkdownArticle`,
      );
    }
    const highlightedEl = mountedArticle.findByAttr("data-section-anchor", targetAnchor);
    assert.match(String(highlightedEl?.props.className), /ww-prose-section-highlight/);
    mountedArticle.unmount();

    assert.equal(estimateReadingMinutesLeft(600, 0), 3);
    assert.equal(estimateReadingMinutesLeft(600, 0.99), 0);
  });

  it("enforces Sprint 3 semantic --ww-accent tokens, resolveSpineNavTitle, and groupChapterItemsByTopic (`WOS-33`)", () => {
    // 1. Semantic blue/indigo accent tokens (never monochrome --dsw-alias-button-primary-fill)
    assert.match(WIKIWIZ_ACCENT_TOKENS.accent, /--dsw-alias-link/);
    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /--ww-accent:\s*var\(--dsw-alias-link/);
    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /--ww-accent-subtle:\s*color-mix/);
    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /--ww-accent-border:\s*color-mix/);
    assert.equal(
      WIKIWIZ_DESIGN_SYSTEM_CSS.includes("--dsw-alias-button-primary-fill"),
      false,
      "design-system CSS must never bind accent tokens to monochrome --dsw-alias-button-primary-fill",
    );
    assert.equal(
      WIKIWIZ_DESIGN_SYSTEM_CSS.includes("--dsw-alias-brand-primary"),
      false,
      "design-system CSS must use --ww-accent instead of monochrome --dsw-alias-brand-primary",
    );

    // 2. Concise nav_title resolution with zero mid-word cuts
    assert.equal(
      resolveSpineNavTitle({
        id: "D006-markdown-backed-wysiwyg-editor",
        title: "D006: Markdown-Backed WYSIWYG Document Editor",
        navTitle: "D006 · WYSIWYG editor",
      }),
      "D006 · WYSIWYG editor",
    );
    const derivedFallback = resolveSpineNavTitle({
      id: "D005-calm-two-mode-spine-and-inline-review",
      title:
        "D005: One Calm Place (Dark-Cockpit Chapter Spine, Two-Mode Canvas & Inline Diff Certification)",
    });
    assert.equal(derivedFallback, "D005 · One Calm Place");
    assert.ok(derivedFallback.length <= 38);

    const catalogIndex = buildNodeTitleIndex([
      {
        ...SAMPLE_CATALOG[0]!,
        navTitle: "D001 · Git + SQLite storage",
      },
    ]);
    assert.equal(
      resolveNodeNavTitle("D001-hybrid-git-markdown-storage", catalogIndex),
      "D001 · Git + SQLite storage",
    );

    // 3. Deterministic topic derivation & nested folder grouping
    assert.equal(slugifyTopicId("DSH plugin & UI"), "topic:dsh-plugin-ui");
    assert.equal(
      deriveTopicLabel({
        id: "landmine-sqlite",
        title: "SQLite DQS",
        scopes: ["domain:dsh-ui-architecture"],
      }),
      "DSH UI architecture",
    );
    assert.equal(
      deriveTopicLabel({
        id: "spec-billing-vat",
        title: "VAT Rules",
        relativePath: "wiki/specs/global-billing/spec-billing-vat.md",
      }),
      "Global billing",
    );

    const grouped = groupChapterItemsByTopic([
      {
        id: "D005-calm",
        title: "D005: Calm UI",
        navTitle: "D005 · Two-mode calm UI",
        topic: "DSH plugin & UI",
      },
      {
        id: "note-scratch",
        title: "Scratch note",
      },
      {
        id: "D001-storage",
        title: "D001: Storage",
        navTitle: "D001 · Git + SQLite storage",
        topic: "Core engine",
      },
      {
        id: "D004-spine",
        title: "D004: Spine",
        navTitle: "D004 · Left-sidebar spine",
        topic: "DSH plugin & UI",
      },
    ]);

    assert.deepEqual(
      grouped.map((g) => ({ id: g.topicId, label: g.label, count: g.items.length })),
      [
        { id: "topic:core-engine", label: "Core engine", count: 1 },
        { id: "topic:dsh-plugin-ui", label: "DSH plugin & UI", count: 2 },
        { id: "topic:general", label: "General", count: 1 },
      ],
    );
    assert.deepEqual(
      grouped[1]!.items.map((i) => i.id),
      ["D004-spine", "D005-calm"],
      "Decisions inside a topic folder must order numerically (D004 before D005)",
    );

    // 4. RichMarkdownArticle renderAfterHeading slot for section-anchored hunks (`WOS-39`)
    const mdWithSections = "## Context\n\nOpening context.\n\n## Decision\n\nRatified rule.";
    const headings = extractTocHeadings(mdWithSections);
    const decisionAnchor = headings[1]!.anchorId;
    const mountedWithSlot = mountTestComponent(RichMarkdownArticle, {
      markdown: mdWithSections,
      renderAfterHeading: (anchorId) =>
        anchorId === decisionAnchor ? (
          <div data-test-inline-hunk={anchorId}>Staged section diff</div>
        ) : null,
    });
    const injectedSlot = mountedWithSlot.findByAttr("data-test-inline-hunk", decisionAnchor);
    assert.ok(injectedSlot, "renderAfterHeading must mount hunk directly after matching heading");
    mountedWithSlot.unmount();
  });

  it("strips Strategic Bet prefixes, protects inline-code asterisks, and preserves wikilink/short-code wrapping (`WOS-129`)", () => {
    // 1. Redundant "Strategic Bet:" title prefix is stripped cleanly.
    assert.deepEqual(cleanDisplayTitle("Strategic Bet: Workspace Boundaries"), {
      codeTag: null,
      headline: "Workspace Boundaries",
    });
    assert.equal(
      resolveSpineNavTitle({
        id: "bet-workspace-boundaries",
        title: "Strategic Bet: Workspace Boundaries",
        type: "strategic-bet",
      }),
      "Workspace Boundaries",
    );

    // 2. Inline code containing `*` inside **bold** / *italic* / __bold__ must never leak `*`.
    assert.equal(
      stripMarkdownInlineFormatting("**Rejected `docs/*.md` 1-for-1**"),
      "Rejected docs/*.md 1-for-1",
    );
    assert.equal(
      stripMarkdownInlineFormatting("*See `packages/ui/**` and `a*b` for details*"),
      "See packages/ui/** and a*b for details",
    );
    assert.equal(
      stripMarkdownInlineFormatting("__`WOS-*` tickets__ keep `snake_case_name` intact"),
      "WOS-* tickets keep snake_case_name intact",
    );

    const keyPoints = extractAnchoredKeyPoints({
      bodyMarkdown: [
        "## Decisions",
        "",
        "- **Rejected `docs/*.md` 1-for-1** because atomic governance needs typed nodes.",
      ].join("\n"),
      maxPoints: 3,
    });
    assert.equal(keyPoints.length, 1);
    assert.equal(
      keyPoints[0]!.text,
      "Rejected docs/*.md 1-for-1 because atomic governance needs typed nodes.",
      "Key points must strip **bold** and backticks cleanly while preserving docs/*.md",
    );

    // 3. Wikilink parentheses/punctuation wrap with .ww-wikilink-wrap; short code spans get nowrap class.
    const index = buildNodeTitleIndex([
      {
        ...SAMPLE_CATALOG[0]!,
        navTitle: "D001 · Git + SQLite storage",
      },
    ]);
    const mounted = mountTestComponent(RichMarkdownArticle, {
      markdown:
        "Run `wikiwiz doctor` or inspect `packages/ui/src/design-system/markdown.tsx` ( [[D001-hybrid-git-markdown-storage]] ).",
      catalogIndex: index,
      onSelectNode: () => {},
    });

    const codeNodes = mounted.findAll((el) => el.type === "code");
    assert.equal(codeNodes.length, 2);
    assert.match(
      String(codeNodes[0]!.props.className),
      /\bww-prose-inline-code-short\b/,
      "short inline code (<= 24 chars) must include .ww-prose-inline-code-short",
    );
    assert.equal(
      String(codeNodes[1]!.props.className),
      "ww-prose-inline-code",
      "long inline code (> 24 chars) must wrap normally without .ww-prose-inline-code-short",
    );

    const wikilinkWrap = mounted.findByAttr("className", "ww-wikilink-wrap");
    assert.ok(wikilinkWrap, "parenthesized wikilink must be wrapped in .ww-wikilink-wrap");
    assert.equal(
      mounted.textContent(wikilinkWrap),
      "(D001 · Git + SQLite storage).",
      "wrapper must keep opening paren, wikilink chip, and trailing punctuation together",
    );
    mounted.unmount();

    assert.match(WIKIWIZ_DESIGN_SYSTEM_CSS, /\.ww-wikilink-wrap\s*\{[\s\S]*?white-space:\s*nowrap/);
    assert.match(
      WIKIWIZ_DESIGN_SYSTEM_CSS,
      /\.ww-prose-inline-code-short\s*\{[\s\S]*?white-space:\s*nowrap/,
    );
    assert.match(
      WIKIWIZ_DESIGN_SYSTEM_CSS,
      /\.ww-prose-inline-code\s*\{[\s\S]*?overflow-wrap:\s*break-word/,
    );
    assert.ok(
      !/\.ww-prose-inline-code\s*\{[^}]*overflow-wrap:\s*anywhere/u.test(WIKIWIZ_DESIGN_SYSTEM_CSS),
      ".ww-prose-inline-code must use overflow-wrap: break-word instead of anywhere",
    );
  });
});
