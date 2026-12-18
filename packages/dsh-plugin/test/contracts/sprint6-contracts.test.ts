import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildDeterministicHomeMarkdown,
  buildHarvesterHomeStoryUpdatePrompt,
  buildHomeBootstrapPrompt,
  countHomeMarkdownBodyWords,
  DEFAULT_EXPANDED_CHAPTER_IDS,
  DEFAULT_EXPANDED_TOPIC_IDS,
  hasMissingHomeStorySections,
  hasTwoHorizonPmLeakage,
  HOME_BOOTSTRAP_ELIGIBLE_NODE_TYPES,
  HOME_BOOTSTRAP_SYNTHESIS_MODES,
  HOME_MAX_WORDS_BUDGET,
  HOME_NODE_ID,
  HOME_RELATIVE_PATH,
  HOME_SPINE_TARGET,
  HOME_STORY_SECTION_HEADINGS,
  HOME_STORY_SECTIONS,
  isEligibleHomeBootstrapNode,
  isHomeBootstrapSynthesisMode,
  isHomeStorySectionId,
  isWikiWizRpcMethod,
  normalizeExpandedIds,
  parseHarvesterHomeStoryUpdateOutput,
  parseHomeBootstrapLlmOutput,
  PRIMER_SPINE_TARGET,
  toggleExpandedId,
} from "../../src/contracts/index.js";
import type {
  HomeBootstrapParams,
  HomeBootstrapResult,
  HomeViewProps,
  WikiNode,
  WikiWebPersistedShellState,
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

describe("Sprint 6 Contracts: D009, Canonical wiki/home.md, Closed-by-Default Spine, HomeViewProps & Two-Horizon Home Prompts (`WOS-57`)", () => {
  it("verifies D009, canonical wiki/home.md (<= 320 words, 4 sections, zero sprint lists), and reconciled architecture/spec docs", (t) => {
    if (REPO_ROOT.length === 0) {
      t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
      return;
    }
    const d009Path = path.join(
      REPO_ROOT,
      "wiki/decisions/D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam.md",
    );
    assert.equal(fs.existsSync(d009Path), true, "expected D009 decision file in wiki/decisions/");
    const d009Raw = fs.readFileSync(d009Path, "utf8");
    assert.match(d009Raw, /^id:\s*D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam$/mu);
    assert.match(d009Raw, /^status:\s*ratified-decision$/mu);
    assert.match(d009Raw, /^nav_title:\s*"D009 · Narrative Home & PM seam"$/mu);
    assert.match(d009Raw, /^topic:\s*"DSH plugin & UI"$/mu);
    assert.match(d009Raw, /spine_chapters_closed_by_default:\s*true/);
    assert.match(d009Raw, /spine_topics_closed_by_default:\s*true/);
    assert.match(d009Raw, /cmdk_empty_query_prelists_docs:\s*false/);
    assert.match(d009Raw, /agent_view_drawer_retired:\s*true/);
    assert.match(d009Raw, /canonical_home_node_id:\s*"home"/);
    assert.match(d009Raw, /home_allows_sprint_backlogs:\s*false/);
    assert.equal(d009Raw.includes("\u2014"), false, "D009 prose must not contain em-dash clutter");

    const homePath = path.join(REPO_ROOT, HOME_RELATIVE_PATH);
    assert.equal(fs.existsSync(homePath), true, "expected canonical wiki/home.md");
    const homeRaw = fs.readFileSync(homePath, "utf8");
    assert.match(homeRaw, /^id:\s*home$/mu);
    assert.match(homeRaw, /^type:\s*playbook$/mu);
    assert.match(homeRaw, /^status:\s*active-truth$/mu);
    assert.match(homeRaw, /^nav_title:\s*"Home"$/mu);
    assert.deepEqual(hasMissingHomeStorySections(homeRaw), []);
    const bodyWords = countHomeMarkdownBodyWords(homeRaw);
    assert.ok(
      bodyWords > 80 && bodyWords <= 320,
      `Expected wiki/home.md body words in (80, 320], got ${bodyWords}`,
    );
    assert.equal(
      hasTwoHorizonPmLeakage(homeRaw),
      false,
      "Canonical wiki/home.md must contain zero sprint backlogs, ticket IDs, or task lists",
    );
    assert.equal(homeRaw.includes("\u2014"), false, "wiki/home.md must contain zero em dashes");
    assert.match(homeRaw, /\[\[vision-wikiwiz\]\]/);
    assert.match(homeRaw, /\[\[D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam\]\]/);
    assert.equal(
      /`\[\[/.test(homeRaw),
      false,
      "Canonical wiki/home.md prose wikilinks must not be muffled inside inline-code backticks",
    );

    const archSeam = fs.readFileSync(
      path.join(REPO_ROOT, "wiki/architecture/arch-federated-context-and-execution-seam.md"),
      "utf8",
    );
    assert.match(archSeam, /Two-Horizon Boundary/);
    assert.match(archSeam, /wizwork:\/\//);
    assert.match(archSeam, /\[\[D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam\]\]/);

    const uiSpec = fs.readFileSync(
      path.join(REPO_ROOT, "wiki/specs/spec-human-ui-and-reading-ergonomics.md"),
      "utf8",
    );
    assert.match(uiSpec, /spine_chapters_closed_by_default:\s*true/);
    assert.match(uiSpec, /canonical_home_node_id:\s*"home"/);
    assert.match(uiSpec, /`Agent view` \(`LensView`\) retired/);

    const d005 = fs.readFileSync(
      path.join(REPO_ROOT, "wiki/decisions/D005-calm-two-mode-spine-and-inline-review.md"),
      "utf8",
    );
    assert.match(d005, /\[\[D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam\]\]/);
    assert.match(d005, /home\.bootstrap/);
  });

  it("locks HOME_* RPC constants, home.bootstrap wire types, closed-by-default spine props, and HomeViewProps", () => {
    assert.equal(HOME_NODE_ID, "home");
    assert.equal(HOME_RELATIVE_PATH, "wiki/home.md");
    assert.equal(HOME_MAX_WORDS_BUDGET, 350);
    assert.deepEqual(HOME_STORY_SECTIONS, [
      "history",
      "principles-and-values",
      "current-state",
      "future-direction",
    ]);
    assert.deepEqual(HOME_STORY_SECTION_HEADINGS, {
      history: "History",
      "principles-and-values": "Principles and values",
      "current-state": "Current state",
      "future-direction": "Future direction",
    });
    for (const section of HOME_STORY_SECTIONS) {
      assert.equal(isHomeStorySectionId(section), true);
    }
    assert.equal(isHomeStorySectionId("sprint-backlog"), false);

    assert.deepEqual(HOME_BOOTSTRAP_SYNTHESIS_MODES, ["llm", "deterministic-template"]);
    assert.equal(isHomeBootstrapSynthesisMode("llm"), true);
    assert.equal(isHomeBootstrapSynthesisMode("deterministic-template"), true);
    assert.equal(isHomeBootstrapSynthesisMode("unavailable"), false);
    assert.equal(isWikiWizRpcMethod("home.bootstrap"), true);

    assert.deepEqual(HOME_SPINE_TARGET, PRIMER_SPINE_TARGET);
    assert.deepEqual(DEFAULT_EXPANDED_CHAPTER_IDS, []);
    assert.deepEqual(DEFAULT_EXPANDED_TOPIC_IDS, []);
    assert.deepEqual(normalizeExpandedIds(undefined), []);
    assert.deepEqual(normalizeExpandedIds([" decisions ", "", "decisions", "guardrails"]), [
      "decisions",
      "guardrails",
    ]);
    assert.deepEqual(toggleExpandedId([], "decisions"), ["decisions"]);
    assert.deepEqual(toggleExpandedId(["decisions", "guardrails"], "decisions"), ["guardrails"]);

    // Compile-time structural verification across all Sprint 6 view/shell/RPC contracts
    const verifyViewAndRpcContracts = (
      client: WikiWizRpcClient,
      spine: WikiWizSpineProps,
      persisted: WikiWebPersistedShellState,
      homeView: HomeViewProps,
      params: HomeBootstrapParams,
      result: HomeBootstrapResult,
    ): string => {
      const chapters = spine.expandedChapterIds ?? DEFAULT_EXPANDED_CHAPTER_IDS;
      const topics = spine.expandedTopicIds ?? DEFAULT_EXPANDED_TOPIC_IDS;
      spine.onToggleChapterId?.("decisions");
      spine.onExpandedChapterIdsChange?.(chapters);
      spine.onExpandedTopicIdsChange?.(topics);
      void client.bootstrapHome?.(params);
      void client.call("home.bootstrap", params);
      homeView.onEditHomeNode?.({ id: HOME_NODE_ID } as WikiNode);
      homeView.renderInlineProposals?.({ id: HOME_NODE_ID } as WikiNode, "sec-current-state");
      homeView.onBootstrapDraftReady?.(result);
      homeView.onOpenCatchUp();
      homeView.onSelectDocument("vision-wikiwiz");
      return `${persisted.expandedChapterIds?.length ?? 0}:${persisted.expandedTopicIds?.length ?? 0}:${result.synthesisMode}:${result.sourceNodeCount}`;
    };
    assert.equal(typeof verifyViewAndRpcContracts, "function");
  });

  it("enforces home.bootstrap node eligibility, <= 350-word 4-section parsing, deterministic fallback, and Two-Horizon PM checks", () => {
    assert.deepEqual(HOME_BOOTSTRAP_ELIGIBLE_NODE_TYPES, [
      "vision",
      "principle",
      "decision",
      "spec",
      "architecture",
      "strategic-bet",
      "non-goal",
    ]);

    assert.equal(
      isEligibleHomeBootstrapNode({ id: "vision-wikiwiz", type: "vision", status: "active-truth" }),
      true,
    );
    assert.equal(
      isEligibleHomeBootstrapNode({
        id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
        type: "decision",
        status: "ratified-decision",
      }),
      true,
    );
    assert.equal(
      isEligibleHomeBootstrapNode({
        id: "spec-human-ui-and-reading-ergonomics",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
      }),
      true,
    );
    // Excluded cases: `home` itself, unshipped specs, superseded/archived/exploratory nodes, working notes & landmines
    assert.equal(
      isEligibleHomeBootstrapNode({
        id: HOME_NODE_ID,
        type: "playbook",
        status: "active-truth",
        delivery: "shipped",
      }),
      false,
    );
    assert.equal(
      isEligibleHomeBootstrapNode({
        id: "spec-draft",
        type: "spec",
        status: "active-truth",
        delivery: "in-progress",
      }),
      false,
    );
    assert.equal(
      isEligibleHomeBootstrapNode({
        id: "D000-old",
        type: "decision",
        status: "superseded",
      }),
      false,
    );
    assert.equal(
      isEligibleHomeBootstrapNode({
        id: "note-scratch",
        type: "note",
        status: "exploratory",
      }),
      false,
    );
    assert.equal(
      isEligibleHomeBootstrapNode({
        id: "landmine-ipc",
        type: "landmine",
        status: "active-truth",
      }),
      false,
    );

    const sampleNodes = [
      {
        id: "vision-acme",
        title: "Acme Vision",
        type: "vision" as const,
        status: "active-truth" as const,
        thesis: "Acme keeps billing rules and engineering specs verified in UTF-8 Git Markdown.",
      },
      {
        id: "principles-acme",
        title: "Acme Principles",
        type: "principle" as const,
        status: "active-truth" as const,
        thesis: "Prefer deterministic SHA-256 verification over guesswork.",
      },
      {
        id: "D001-storage",
        title: "D001 Storage",
        navTitle: "D001 · Git storage",
        type: "decision" as const,
        status: "ratified-decision" as const,
        thesis: "Store canonical truth in Git Markdown with disposable SQLite sidecars.",
      },
      {
        id: "spec-billing",
        title: "Billing Spec",
        navTitle: "Billing ledger",
        type: "spec" as const,
        status: "active-truth" as const,
        delivery: "shipped" as const,
        thesis: "Idempotent ledger settlements run offline and online.",
      },
      {
        id: "bet-multi-currency",
        title: "Multi-Currency Bet",
        navTitle: "Multi-currency settlement",
        type: "strategic-bet" as const,
        status: "active-truth" as const,
        thesis: "Expand settlement support across regional currencies.",
      },
    ];

    const bootstrapPrompt = buildHomeBootstrapPrompt({
      workspaceId: "acme",
      workspaceName: "Acme Ledger",
      owners: ["alice"],
      scopes: ["domain:billing"],
      nodes: [
        ...sampleNodes,
        {
          id: "home",
          title: "Existing Home",
          type: "playbook",
          status: "active-truth",
          thesis: "Must be excluded from bootstrap prompt input.",
        },
      ],
    });
    assert.equal(bootstrapPrompt.purpose, "wikiwiz-home-bootstrap");
    assert.match(bootstrapPrompt.system, /Two-Horizon PM Seam/);
    assert.match(bootstrapPrompt.user, /<= 350 words/);
    assert.equal(bootstrapPrompt.user.includes("Existing Home"), false);

    // Deterministic offline template works for both populated and empty vaults
    const populatedDeterministic = buildDeterministicHomeMarkdown({
      workspaceId: "acme",
      workspaceName: "Acme Ledger",
      owners: ["alice"],
      scopes: ["domain:billing"],
      nodes: sampleNodes,
    });
    assert.deepEqual(hasMissingHomeStorySections(populatedDeterministic), []);
    assert.ok(countHomeMarkdownBodyWords(populatedDeterministic) <= HOME_MAX_WORDS_BUDGET);
    assert.equal(hasTwoHorizonPmLeakage(populatedDeterministic), false);
    assert.match(populatedDeterministic, /\[\[vision-acme\]\]/);
    assert.match(populatedDeterministic, /\[\[D001-storage\]\]/);
    assert.equal(
      /`\[\[/.test(populatedDeterministic),
      false,
      "Deterministic Home bootstrap must emit real [[wikilinks]], not backticked code spans",
    );

    const emptyDeterministic = buildDeterministicHomeMarkdown({
      workspaceId: "fresh-repo",
      workspaceName: "Fresh Repo",
      nodes: [],
    });
    assert.deepEqual(hasMissingHomeStorySections(emptyDeterministic), []);
    assert.ok(countHomeMarkdownBodyWords(emptyDeterministic) <= HOME_MAX_WORDS_BUDGET);
    assert.equal(hasTwoHorizonPmLeakage(emptyDeterministic), false);

    // Valid LLM output (with `Principles & values` ampersand, `UTF-8`/`SHA-256`, self-link `[[home]]`, and unknown `[[ghost-node]]`)
    const validIds = new Set(sampleNodes.map((n) => n.id));
    const parsedValid = parseHomeBootstrapLlmOutput(
      [
        "<home_markdown>",
        "# Acme Story",
        "",
        "Acme keeps UTF-8 and SHA-256 verified billing knowledge in Git (`[[vision-acme]]`, `[[home]]`, `[[ghost-node]]`).",
        "",
        "## History",
        "Started with Git Markdown storage (`[[D001-storage]]`).",
        "",
        "## Principles & values",
        "Deterministic checks beat guesswork (`[[principles-acme]]`).",
        "",
        "## Current state",
        "Ships the idempotent billing ledger (`[[spec-billing]]`).",
        "",
        "## Future direction",
        "Expanding into multi-currency settlement (`[[bet-multi-currency]]`) alongside `wizwork://` execution.",
        "</home_markdown>",
      ].join("\n"),
      {
        validNodeIds: validIds,
        defaultOwners: ["alice"],
        defaultScopes: ["domain:billing"],
        derivesFromIds: ["vision-acme"],
      },
    );
    assert.ok(parsedValid !== null);
    assert.match(parsedValid, /^---\nid: home\n/u);
    assert.match(parsedValid, /^# Home$/mu);
    assert.match(parsedValid, /^## Principles and values$/mu);
    assert.match(parsedValid, /\[\[vision-acme\]\]/);
    assert.equal(
      /`\[\[/.test(parsedValid),
      false,
      "parseHomeBootstrapLlmOutput must unwrap backticks around valid [[wikilinks]]",
    );
    assert.equal(
      parsedValid.includes("``"),
      false,
      "parseHomeBootstrapLlmOutput must never produce double-backticks when unwrapping [[home]] or unknown links",
    );
    assert.equal(parsedValid.includes("[[home]]"), false, "self-referential [[home]] must be unwrapped");
    assert.equal(parsedValid.includes("[[ghost-node]]"), false, "unknown wikilinks must be unwrapped");

    // Rejects Two-Horizon PM leakage (ticket IDs, checklists, `% complete`, sprint backlogs)
    const leakSamples = [
      "## History\nA.\n## Principles and values\nB.\n## Current state\nShipped WOS-58.\n## Future direction\nNext.",
      "## History\nA.\n## Principles and values\nB.\n## Current state\n75% complete.\n## Future direction\nNext.",
      "## History\nA.\n## Principles and values\nB.\n## Current state\nB.\n## Future direction\n- [ ] Finish sprint task",
      "## History\nA.\n## Principles and values\nB.\n## Current state\nTracked in linear://WOS-59.\n## Future direction\nNext.",
      "## History\nA.\n## Principles and values\nB.\n## Current state\nB.\n## Future direction\nSprint backlog items queued.",
    ];
    for (const leakSample of leakSamples) {
      assert.equal(hasTwoHorizonPmLeakage(leakSample), true, `Expected leakage detection on:\n${leakSample}`);
      assert.equal(parseHomeBootstrapLlmOutput(`<home_markdown>\n${leakSample}\n</home_markdown>`), null);
    }

    // Rejects > 350 words
    const overBudget = [
      "# Home",
      "## History",
      "word ".repeat(120),
      "## Principles and values",
      "word ".repeat(100),
      "## Current state",
      "word ".repeat(100),
      "## Future direction",
      "word ".repeat(60),
    ].join("\n");
    assert.equal(parseHomeBootstrapLlmOutput(`<home_markdown>\n${overBudget}\n</home_markdown>`), null);
  });

  it("locks buildHarvesterHomeStoryUpdatePrompt & parseHarvesterHomeStoryUpdateOutput with receipt ticket-stripping and drift detection", () => {
    const currentHome = buildDeterministicHomeMarkdown({
      workspaceId: "acme",
      workspaceName: "Acme",
      owners: ["alice"],
      scopes: ["domain:billing"],
      nodes: [
        {
          id: "vision-acme",
          title: "Acme Vision",
          type: "vision",
          status: "active-truth",
          thesis: "Acme verifies billing architecture in Git Markdown.",
        },
      ],
    });

    const harvesterPrompt = buildHarvesterHomeStoryUpdatePrompt({
      workspaceId: "acme",
      workspaceName: "Acme",
      currentHomeMarkdown: currentHome,
      completedReceipts: [
        {
          title: "[Economy] WOS-58: Ship offline deterministic Home bootstrap & UTF-8 parser (P-WOS-37)",
          summary: "Completed linear://WOS-58 with SHA-256 verification.",
          scopes: ["domain:billing"],
        },
      ],
      updatedNodes: [
        {
          id: "spec-settlement",
          title: "Settlement Engine",
          type: "spec",
          status: "active-truth",
          delivery: "shipped",
          thesis: "Real-time settlement engine is now shipped.",
        },
      ],
      validNodeIds: ["vision-acme", "spec-settlement", "home"],
    });

    assert.equal(harvesterPrompt.purpose, "wikiwiz-harvester-home-story-update");
    assert.equal(
      harvesterPrompt.user.includes("WOS-58") || harvesterPrompt.user.includes("P-WOS-37"),
      false,
      "Harvester prompt builder must strip tracker ticket IDs from receipt titles/summaries",
    );
    assert.ok(
      harvesterPrompt.user.includes("UTF-8") && harvesterPrompt.user.includes("SHA-256"),
      "Technical standard identifiers must survive receipt cleaning intact",
    );

    // 1. Routine non-drift returns `shouldUpdate: false`
    const noDrift = parseHarvesterHomeStoryUpdateOutput(
      '<home_story_update>{"shouldUpdate":false,"rationale":"Routine test cleanup with no capability change."}</home_story_update>',
    );
    assert.deepEqual(noDrift, {
      shouldUpdate: false,
      rationale: "Routine test cleanup with no capability change.",
    });

    // 2. Genuine capability update returns normalized `proposedMarkdown`
    const updatedMarkdownCandidate = [
      "---",
      "id: home",
      "type: playbook",
      "status: active-truth",
      'nav_title: "Home"',
      "owners: [alice]",
      "scopes:",
      "  - domain:billing",
      "---",
      "",
      "# Home",
      "",
      "Acme verifies billing architecture in Git Markdown (`[[vision-acme]]`).",
      "",
      "## History",
      "",
      "Started with canonical Git Markdown specifications.",
      "",
      "## Principles and values",
      "",
      "Keep specifications concise and trustworthy.",
      "",
      "## Current state",
      "",
      "Acme now ships the real-time settlement engine (`[[spec-settlement]]`).",
      "",
      "## Future direction",
      "",
      "Expand regional settlement rails while delegating sprint execution to `wizwork://`.",
    ].join("\n");

    const acceptedUpdate = parseHarvesterHomeStoryUpdateOutput(
      `<home_story_update>${JSON.stringify({
        shouldUpdate: true,
        rationale: "Adds the newly shipped real-time settlement engine to Current state.",
        proposedMarkdown: updatedMarkdownCandidate,
      })}</home_story_update>`,
      {
        currentHomeMarkdown: currentHome,
        validNodeIds: new Set(["vision-acme", "spec-settlement"]),
        defaultOwners: ["alice"],
        defaultScopes: ["domain:billing"],
      },
    );
    assert.ok(acceptedUpdate !== null);
    assert.equal(acceptedUpdate.shouldUpdate, true);
    assert.match(acceptedUpdate.rationale, /real-time settlement engine/);
    assert.ok(acceptedUpdate.proposedMarkdown?.includes("[[spec-settlement]]"));

    // 3. Unchanged `proposedMarkdown` collapses to `shouldUpdate: false`
    const unchanged = parseHarvesterHomeStoryUpdateOutput(
      `<home_story_update>${JSON.stringify({
        shouldUpdate: true,
        rationale: "No actual edits.",
        proposedMarkdown: currentHome,
      })}</home_story_update>`,
      { currentHomeMarkdown: currentHome },
    );
    assert.equal(unchanged?.shouldUpdate, false);

    // 4. Rejects Harvester output that tries to sneak ticket IDs or checklists into `wiki/home.md`
    const leakedHarvester = parseHarvesterHomeStoryUpdateOutput(
      `<home_story_update>${JSON.stringify({
        shouldUpdate: true,
        rationale: "Track active sprint.",
        proposedMarkdown: `${updatedMarkdownCandidate}\n- [ ] Ship WOS-60 next`,
      })}</home_story_update>`,
    );
    assert.equal(leakedHarvester, null);
  });
});
