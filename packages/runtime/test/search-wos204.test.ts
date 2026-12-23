/**
 * Live `wikiwiz_search` integration tests for `WOS-204`.
 *
 * Covers:
 * - default exclusion of `archived` and `superseded` nodes;
 * - structured `tombstones` + active successor surfacing when querying a superseded node;
 * - `include_retired: true` returning historical records;
 * - epistemic authority ranking (`ratified-decision` ahead of `exploratory`);
 * - zero-ML glossary synonym expansion (`"dreaming"` -> Sweeper docs, `"DSH"` -> DeepSeek Harness);
 * - `D021` local-ahead-of-connected rendering & pruner safety (`< 8,000` chars).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  assertWithinPrunerBudget,
  createDefaultHostToolDependencies,
  createWikiWizToolDefinitions,
  findWikiWizToolDefinition,
  renderSearchOutput,
} from "../src/index.js";
import type { WikiWizSearchToolOutput } from "../src/index.js";
import { seedVault } from "./support/vault-fixture.js";

function searchTool() {
  const definitions = createWikiWizToolDefinitions(createDefaultHostToolDependencies());
  const tool = findWikiWizToolDefinition(definitions, "wikiwiz_search");
  assert.ok(tool !== null, "expected wikiwiz_search tool");
  return tool;
}

test("WOS-204: wikiwiz_search excludes retired by default, surfaces tombstones + successors, and honors include_retired", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "D100-legacy-auth",
        title: "Legacy zorbauth flow",
        type: "decision",
        status: "superseded",
        body: "Legacy zorbauth cookie handshake retired in Sprint 19.",
        scopes: ["domain:auth"],
      },
      {
        id: "D200-modern-auth",
        title: "Modern session flow",
        type: "decision",
        status: "ratified-decision",
        body: "Signed short-lived tokens for all local endpoints.",
        scopes: ["domain:auth"],
        links: { supersedes: ["D100-legacy-auth"] },
      },
      {
        id: "note-archived-auth",
        title: "Archived zorbauth scratchpad",
        type: "note",
        status: "archived",
        body: "Old zorbauth brainstorm.",
        scopes: ["domain:auth"],
      },
      {
        id: "D300-ratified-policy",
        title: "Snapshot retention policy",
        type: "decision",
        status: "ratified-decision",
        body: "Snapshot retention policy keeps canonical history compact.",
        scopes: ["domain:storage"],
      },
      {
        id: "note-exploratory-policy",
        title: "Snapshot retention policy",
        type: "note",
        status: "exploratory",
        body: "Snapshot retention policy keeps canonical history compact.",
        scopes: ["domain:storage"],
      },
      {
        id: "glossary-project",
        title: "Glossary: Project terms",
        type: "glossary",
        status: "active-truth",
        body: [
          "- **Sweeper** (dreaming, harvester, gardener): Background maintenance agent.",
          "",
          "### DeepSeek Harness",
          "Aliases: DSH",
        ].join("\n"),
        scopes: ["domain:docs"],
      },
      {
        id: "spec-sweeper",
        title: "Sweeper background service",
        type: "spec",
        status: "active-truth",
        body: "## Design\n\nKeeps docs fresh.\n\n## Budget\n\nOffline first.",
        scopes: ["domain:automation"],
      },
      {
        id: "arch-dsh",
        title: "DeepSeek Harness bridge",
        type: "architecture",
        status: "active-truth",
        body: "Connects host tools to the shared runtime.",
        scopes: ["domain:dsh"],
      },
    ] as never,
  });

  const tool = searchTool();
  const context = { workspacePath: vault.dir, signal: new AbortController().signal };

  // 1. Default query matching a superseded node emits tombstone + surfaces active successor.
  const tombstoneResult = (
    await tool.execute({ query: "zorbauth", workspace_path: vault.dir }, context)
  ).value as WikiWizSearchToolOutput;
  assert.deepEqual(tombstoneResult.tombstones, [
    {
      supersededNodeId: "D100-legacy-auth",
      supersededByNodeId: "D200-modern-auth",
      notice: "TOMBSTONE: D100-legacy-auth is superseded by D200-modern-auth",
    },
  ]);
  const hitIds = tombstoneResult.hits.map((hit) => hit.nodeId);
  assert.equal(hitIds.includes("D100-legacy-auth"), false);
  assert.equal(hitIds.includes("note-archived-auth"), false);
  assert.equal(hitIds.includes("D200-modern-auth"), true);
  assert.ok(tombstoneResult.renderedText.includes("## Superseded (never revive)"));
  assert.ok(tombstoneResult.renderedText.includes("TOMBSTONE: D100-legacy-auth is superseded by D200-modern-auth"));
  assertWithinPrunerBudget(tombstoneResult.renderedText, "wikiwiz_search tombstone render");

  // 2. include_retired: true returns archived and superseded docs.
  const retiredResult = (
    await tool.execute(
      { query: "zorbauth", include_retired: true, workspace_path: vault.dir },
      context,
    )
  ).value as WikiWizSearchToolOutput;
  const retiredIds = retiredResult.hits.map((hit) => hit.nodeId);
  assert.ok(retiredIds.includes("D100-legacy-auth"));
  assert.ok(retiredIds.includes("note-archived-auth"));

  // 3. Authority ranking: ratified-decision outranks exploratory draft with identical terms.
  const authorityResult = (
    await tool.execute(
      { query: "Snapshot retention policy", workspace_path: vault.dir },
      context,
    )
  ).value as WikiWizSearchToolOutput;
  assert.equal(authorityResult.hits[0]?.nodeId, "D300-ratified-policy");
  assert.ok(
    authorityResult.hits.findIndex((h) => h.nodeId === "D300-ratified-policy") <
      authorityResult.hits.findIndex((h) => h.nodeId === "note-exploratory-policy"),
  );

  // 4. Glossary synonym expansion through live wikiwiz_search.
  const dreamingResult = (
    await tool.execute({ query: "dreaming", workspace_path: vault.dir }, context)
  ).value as WikiWizSearchToolOutput;
  assert.ok(dreamingResult.hits.some((hit) => hit.nodeId === "spec-sweeper"));

  const dshResult = (
    await tool.execute({ query: "DSH", workspace_path: vault.dir }, context)
  ).value as WikiWizSearchToolOutput;
  assert.ok(dshResult.hits.some((hit) => hit.nodeId === "arch-dsh"));
});

test("WOS-204: renderSearchOutput preserves D021 local-ahead-of-connected partitioning and renders tombstones", () => {
  const rendered = renderSearchOutput({
    query: "auth",
    totalHits: 2,
    commitSha: "abcdef1234567",
    hits: [
      {
        nodeId: "D200-local",
        title: "Local auth",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:auth"],
        summary: "Local auth rule.",
        score: 2.5,
        isLocal: true,
      },
      {
        nodeId: "D050-shared",
        title: "Shared auth",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:auth"],
        summary: "Shared org auth rule.",
        score: 1.9,
        isLocal: false,
        owningWorkspaceName: "Org Root",
      },
    ],
    tombstones: [
      {
        supersededNodeId: "D100-old",
        supersededByNodeId: "D200-local",
        notice: "TOMBSTONE: D100-old is superseded by D200-local",
      },
    ],
  });
  const localIdx = rendered.indexOf("D200-local");
  const connectedHeadingIdx = rendered.indexOf("## From connected projects");
  const connectedIdx = rendered.indexOf("D050-shared");
  const tombstoneIdx = rendered.indexOf("## Superseded (never revive)");
  assert.ok(localIdx >= 0 && connectedHeadingIdx > localIdx && connectedIdx > connectedHeadingIdx);
  assert.ok(tombstoneIdx > connectedIdx);
  assertWithinPrunerBudget(rendered, "renderSearchOutput D021 + tombstones");
});
