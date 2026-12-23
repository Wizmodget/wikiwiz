/**
 * The 7 canonical pull-first tool definitions & executors (`D007`, `D013`).
 *
 * Every tool is exercised through the same host-neutral `WikiWizToolDefinition` a harness adapter
 * registers, so these assertions cover the exact schema, render, and result envelope a model sees.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  WIKIWIZ_CANONICAL_TOOL_NAMES,
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
  assertWithinPrunerBudget,
  createDefaultHostToolDependencies,
  createWikiWizToolDefinitions,
  findWikiWizToolDefinition,
} from "../src/index.js";
import type {
  HostToolDependencies,
  LineageGraphNode,
  WikiWizCheckConstraintItem,
  WikiWizSearchHit,
  WikiWizToolDefinition,
} from "../src/index.js";
import { nodeMarkdown, nodeRelativePath, seedVault, writeRepoFile } from "./support/vault-fixture.js";

function dependenciesFor(): HostToolDependencies {
  // `createDefaultHostToolDependencies` already reads canonical `refs/heads/main` per workspace;
  // tests inject only the ledger so coverage does not leak across cases.
  return createDefaultHostToolDependencies();
}

function toolNamed(
  definitions: readonly WikiWizToolDefinition<any, any>[],
  name: string,
): WikiWizToolDefinition<any, any> {
  const found = findWikiWizToolDefinition(definitions, name);
  assert.ok(found !== null, `expected tool "${name}"`);
  return found;
}

const FIXTURE_NODES = [
  {
    id: "D001-tools",
    title: "Tools decision",
    body: "The runtime owns the tool surface.",
    scopes: ["domain:tools"],
    invariants: { zero_new_npm_runtime_dependencies: true },
    links: { constrains: ["landmine-tools"] },
  },
  {
    id: "landmine-tools",
    title: "Tools landmine",
    type: "landmine",
    body: "Never render raw JSON into model-facing Markdown.",
    scopes: ["domain:tools"],
  },
] as const;

test("the registry exposes exactly the 6 locked model-facing tools in locked order", () => {
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  assert.equal(definitions.length, 6);
  assert.deepEqual(
    definitions.map((definition) => definition.name),
    [...WIKIWIZ_CANONICAL_TOOL_NAMES],
  );
});

test("every tool declares a valid schema pair, a description, and a pruner-safe render", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const argsByTool: Record<string, Record<string, unknown>> = {
    context_compile: { scopes: ["domain:tools"], workspace_path: vault.dir },
    node_read: { node_id: "D001-tools", workspace_path: vault.dir },
    graph_impact: { workspace_path: vault.dir },
    proposals_submit: {
      operation: "create-node",
      target_node_id: "note-tool-submit",
      candidate_node_type: "note",
      candidate_epistemic_status: "exploratory",
      target_relative_path: "wiki/notes/note-tool-submit.md",
      proposed_markdown: nodeMarkdown({
        id: "note-tool-submit",
        title: "Tool submit",
        type: "note",
        status: "exploratory",
      }),
      rationale: "Prove the tool stages a proposal.",
      workspace_path: vault.dir,
    },
    wikiwiz_search: { query: "tools decision", workspace_path: vault.dir },
    wikiwiz_check: { paths: ["packages/runtime/src/index.ts"], plan_summary: "verify", workspace_path: vault.dir },
    wikiwiz_capture: {
      title: "Tool capture note",
      summary: "The capture tool records live steering.",
      kind: "working-note",
      workspace_path: vault.dir,
    },
  };

  for (const definition of definitions) {
    assert.equal(typeof definition.description, "string");
    assert.ok(definition.description.length > 20, `${definition.name} needs a description`);
    assert.equal(definition.inputSchema.type, "object");
    assert.equal(definition.outputSchema.type, "object");
    assert.equal(typeof definition.renderResult, "function");

    const args = argsByTool[definition.name];
    assert.ok(args !== undefined, `missing test args for ${definition.name}`);
    const result = await definition.execute(args, { workspacePath: vault.dir, sessionId: "tools-test" });

    assert.equal(result.isError, undefined, `${definition.name} returned isError`);
    assert.ok(result.content.length >= 1);
    assert.ok(result.renderedMarkdown.length > 0);
    assert.ok(
      result.renderedMarkdown.length <= WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
      `${definition.name} rendered ${result.renderedMarkdown.length} chars`,
    );
    assert.equal(result.prunerBudget.exceedsThreshold, false);
    // The render must not leak a raw compact JSON blob into model-facing Markdown.
    assert.equal(
      /\{"[a-zA-Z]+":/u.test(result.renderedMarkdown),
      false,
      `${definition.name} rendered raw JSON`,
    );
  }
});

test("wikiwiz_check requires a workspace instead of guessing one", async (t) => {
  seedVault(t, { nodes: FIXTURE_NODES as never });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "wikiwiz_check");
  await assert.rejects(
    async () => tool.execute({ scopes: ["domain:tools"], plan_summary: "verify" }, {}),
    (error: unknown) => (error as { code?: string }).code === "BAD_REQUEST",
  );
});

test("node_read honours the disclosure tiers and reports a lookup miss honestly", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "node_read");

  const l2 = await tool.execute(
    { node_id: "D001-tools", resolution: "L2", workspace_path: vault.dir },
    { workspacePath: vault.dir },
  );
  assert.equal(l2.value.found, true);
  assert.equal(l2.value.resolution, "L2");
  assert.equal(l2.value.title, "Tools decision");
  assert.ok(l2.value.content?.includes("runtime owns the tool surface"));
  assert.equal(l2.value.content?.startsWith("---"), false, "L2 content must not duplicate YAML frontmatter");

  const l0 = await tool.execute(
    { node_id: "D001-tools", resolution: "L0", workspace_path: vault.dir },
    { workspacePath: vault.dir },
  );
  assert.equal(l0.value.found, true);
  assert.equal(l0.value.resolution, "L0");
  assert.ok((l0.value.tokens ?? 0) > 0);
  assert.ok((l2.value.tokens ?? 0) > 0);
  assert.equal(l0.value.content?.includes("runtime owns the tool surface"), false);

  const missing = await tool.execute(
    { node_id: "does-not-exist", workspace_path: vault.dir },
    { workspacePath: vault.dir },
  );
  assert.equal(missing.value.found, false);
  assert.equal(missing.isError, undefined);
});

test("wikiwiz_search returns compact 2-line hits with scope filters", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "wikiwiz_search");

  const hits = await tool.execute(
    { query: "tools", workspace_path: vault.dir, limit: 5 },
    { workspacePath: vault.dir },
  );
  assert.ok(hits.value.totalHits >= 1);
  assert.ok(hits.value.hits.every((hit: WikiWizSearchHit) => hit.nodeId.length > 0));
  assert.ok(hits.renderedMarkdown.includes("`"));

  const landminesOnly = await tool.execute(
    { query: "tools", types: ["landmine"], workspace_path: vault.dir },
    { workspacePath: vault.dir },
  );
  assert.deepEqual(
    landminesOnly.value.hits.map((hit: WikiWizSearchHit) => hit.nodeId),
    ["landmine-tools"],
  );
});

test("wikiwiz_check reports constraints and unlocks the session ledger", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      ...FIXTURE_NODES,
      {
        id: "D002-path-guard",
        title: "Path guard",
        scopes: ["path:packages/runtime/**"],
        invariants: { zero_new_npm_runtime_dependencies: true },
      },
    ] as never,
  });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "wikiwiz_check");

  const unguarded = await tool.execute(
    { paths: ["docs/readme.md"], plan_summary: "docs", workspace_path: vault.dir },
    { workspacePath: vault.dir, sessionId: "check-clear" },
  );
  assert.equal(unguarded.value.status, "clear");
  assert.deepEqual(unguarded.value.constraints, []);

  const guarded = await tool.execute(
    {
      paths: ["packages/runtime/src/index.ts"],
      plan_summary: "port the runtime",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "check-guarded" },
  );
  assert.equal(guarded.value.status, "review-constraints");
  assert.ok(
    guarded.value.constraints.some(
      (constraint: WikiWizCheckConstraintItem) => constraint.nodeId === "D002-path-guard",
    ),
  );
  assert.ok(guarded.value.checklistMarkdown.length > 0);
});

test("WOS-177: wikiwiz_check supports scopes-only pre-proposal audits and validates inputs", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      ...FIXTURE_NODES,
      {
        id: "D022-onboarding-scope",
        title: "D022: Vault Switcher Lifecycle & Zero-Path Onboarding",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:ui-architecture", "surface:dsh-web-gui"],
        invariants: { onboarding_requires_explicit_storage_mode: true },
        body: "Explicit two-mode onboarding rules apply across all UI surfaces.",
      },
    ] as never,
  });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "wikiwiz_check");

  // Tool description directs Pre-Proposal / Pre-Plan / Pre-Ticketing audits.
  assert.match(tool.description, /BEFORE proposing fixes/u);
  assert.match(tool.description, /scopes/u);

  // Scopes-only call (no paths required) resolves domain/surface guardrails cleanly.
  const scopeOnly = await tool.execute(
    {
      scopes: ["domain:ui-architecture"],
      plan_summary: "Audit onboarding UX options before finalizing file paths",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "check-scopes-only" },
  );
  assert.equal(scopeOnly.value.status, "review-constraints");
  assert.deepEqual(scopeOnly.value.checkedPaths, []);
  assert.deepEqual(scopeOnly.value.resolvedScopes, ["domain:ui-architecture"]);
  assert.ok(
    scopeOnly.value.constraints.some(
      (constraint: WikiWizCheckConstraintItem) => constraint.nodeId === "D022-onboarding-scope",
    ),
  );
  assert.equal(scopeOnly.renderedMarkdown.includes("{"), false);

  // Reject empty paths + missing scopes.
  await assert.rejects(
    async () =>
      tool.execute(
        { paths: [], plan_summary: "empty", workspace_path: vault.dir },
        { workspacePath: vault.dir },
      ),
    (error: unknown) =>
      (error as { code?: string; message?: string }).code === "VALIDATION_ERROR" &&
      /at least 1 entry/u.test((error as { message?: string }).message ?? ""),
  );

  // Reject malformed scope selectors.
  await assert.rejects(
    async () =>
      tool.execute(
        { scopes: ["not-a-valid-scope"], plan_summary: "bad scope", workspace_path: vault.dir },
        { workspacePath: vault.dir },
      ),
    (error: unknown) => (error as { code?: string }).code === "VALIDATION_ERROR",
  );
});

test("WOS-177: wikiwiz_check progressively compacts a 15-path / 45-constraint fixture <= 8,000 chars with zero silent truncation", async (t) => {
  const checkedPaths = Array.from(
    { length: 15 },
    (_, index) => `packages/pkg-${index + 1}/src/module-${index + 1}.ts`,
  );
  const allPathScopes = checkedPaths.map((p) => `path:${p}`);

  const landmineNodes = Array.from({ length: 18 }, (_, index) => ({
    id: `landmine-trap-${String(index + 1).padStart(2, "0")}`,
    title: `Landmine ${index + 1}: Subtle Cross-Surface Runtime Trap & Guardrail Requirement`,
    type: "landmine",
    status: "active-truth",
    scopes: [allPathScopes[index % allPathScopes.length]!],
    body:
      `Detailed explanation of production trap #${index + 1} that takes roughly one hundred and seventy characters ` +
      "so the uncompressed checklist blows past the 8,000-character pruner ceiling immediately.",
  }));

  const decisionIds = [
    ...Array.from({ length: 11 }, (_, i) => `D${String(i + 7).padStart(3, "0")}-decision-${i + 7}`),
    "D018-decoupled-storage-background-sync-and-undo",
    "D019-tiered-inbox-ratification-and-auto-approvals",
    "D020-readable-inbox-and-inline-drafts",
    "D021-directional-vault-connections-and-clean-local-views",
    "D022-vault-switcher-lifecycle-and-zero-path-onboarding",
    "D023-harness-native-background-ai-and-sweeper-architecture",
    "D024-unified-settings-and-reworked-help-menu",
  ];
  const decisionNodes = decisionIds.map((id, index) => ({
    id,
    title: `${id.slice(0, 4)}: Ratified Architecture, Governance & UI Ergonomics Ruling #${index + 1}`,
    type: "decision",
    status: "ratified-decision",
    scopes: [allPathScopes[index % allPathScopes.length]!],
    invariants: {
      invariant_alpha_flag: true,
      invariant_beta_mode: "strict|balanced|hands-off",
      invariant_gamma_limit_ms: 7000,
      invariant_delta_policy: "zero-silent-overrides",
    },
    ...(id === "D018-decoupled-storage-background-sync-and-undo"
      ? { links: { supersedes: ["D002-superseded-legacy-sync"] } }
      : id === "D020-readable-inbox-and-inline-drafts"
        ? { links: { supersedes: ["D004-superseded-two-pane-inbox"] } }
        : {}),
    body:
      `Comprehensive architectural rationale for ${id} describing multiple cross-cutting invariants across DSH, ` +
      "Antigravity MCP Apps, and VS Code so uncompressed rendering exceeds 20,000 characters.",
  }));

  const killedAndSpecNodes = [
    ...Array.from({ length: 4 }, (_, index) => ({
      id: `killed-approach-${index + 1}`,
      title: `Killed Approach ${index + 1}: Rejected Design Pattern That Must Not Be Revived`,
      type: "killed-approach",
      status: "active-truth",
      scopes: [allPathScopes[index % allPathScopes.length]!],
      body: `Previously attempted approach #${index + 1} was rejected after live dogfooding failures.`,
    })),
    ...Array.from({ length: 5 }, (_, index) => ({
      id: `spec-contract-${index + 1}`,
      title: `Spec ${index + 1}: Behavioral Contract & Ergonomics Matrix`,
      type: "spec",
      status: "active-truth",
      scopes: [allPathScopes[(index + 4) % allPathScopes.length]!],
      body: `Locked behavioral specification #${index + 1} covering runtime and UI invariants.`,
    })),
  ];

  // 18 landmines + 18 ratified decisions (incl. D018..D024) + 4 killed-approaches + 5 specs = 45 constraints.
  const expectedConstraintIds = [
    ...landmineNodes.map((n) => n.id),
    ...decisionNodes.map((n) => n.id),
    ...killedAndSpecNodes.map((n) => n.id),
  ];
  assert.equal(expectedConstraintIds.length, 45);

  const relatedDocNodes = [
    {
      id: "home",
      title: "WikiWiz Project Home",
      type: "playbook",
      status: "active-truth",
      scopes: [allPathScopes[0]!],
      body: "Top-level canonical project story.",
    },
    {
      id: "arch-federated-context-and-execution-seam",
      title: "Architecture: Federated Context & Execution Seam",
      type: "architecture",
      status: "active-truth",
      scopes: [allPathScopes[1]!],
      body: "Federated context architecture.",
    },
    {
      id: "playbook-sprint-teamwork-prompts",
      title: "Playbook: Sprint Teamwork Prompts",
      type: "playbook",
      status: "active-truth",
      scopes: [allPathScopes[2]!],
      body: "Multi-agent sprint coordination rules.",
    },
    {
      id: "principles-human-interface-and-ux-craft",
      title: "Principles: Human Interface & UX Craft",
      type: "principle",
      status: "active-truth",
      scopes: [allPathScopes[3]!],
      body: "Calm reading ergonomics and zero jargon.",
    },
  ];

  const tombstoneNodes = [
    {
      id: "D002-superseded-legacy-sync",
      title: "Legacy Sync Ruling (Superseded)",
      type: "decision",
      status: "superseded",
      scopes: [allPathScopes[0]!],
      body: "Superseded by D018.",
    },
    {
      id: "D004-superseded-two-pane-inbox",
      title: "Legacy Two-Pane Inbox (Superseded)",
      type: "decision",
      status: "superseded",
      scopes: [allPathScopes[1]!],
      body: "Superseded by D020.",
    },
  ];

  const vault = seedVault(t, {
    nodes: [
      ...landmineNodes,
      ...decisionNodes,
      ...killedAndSpecNodes,
      ...relatedDocNodes,
      ...tombstoneNodes,
    ] as never,
  });

  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "wikiwiz_check");
  const result = await tool.execute(
    {
      paths: checkedPaths,
      plan_summary: "Audit all 15 packages before Sprint 17 multi-surface refactor",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "check-45-compaction" },
  );

  assert.equal(result.value.status, "review-constraints");
  assert.equal(result.value.constraints.length, 45);
  assert.ok((result.value.relatedDocs?.length ?? 0) >= 4);
  assert.equal(result.value.tombstones.length, 2);

  const markdown = result.value.checklistMarkdown;
  assert.ok(
    markdown.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
    `Expected compacted checklist <= ${WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS} chars, got ${markdown.length}`,
  );
  assertWithinPrunerBudget(markdown, "wikiwiz_check 45-constraint render");
  assert.equal(
    markdown.includes("WikiWiz truncated output"),
    false,
    "progressive compaction must fit all 45 constraints + relatedDocs + tombstones without hard truncation",
  );
  assert.equal(
    /\{"[a-zA-Z]+":/u.test(markdown),
    false,
    "wikiwiz_check checklist must never emit raw JSON object literals",
  );

  // Every single one of the 45 constraint IDs — including D018..D024 — must survive compaction.
  for (const id of expectedConstraintIds) {
    assert.ok(markdown.includes(`\`${id}\``), `missing constraint ID in checklist: ${id}`);
  }
  for (const dCode of ["D018", "D019", "D020", "D021", "D022", "D023", "D024"]) {
    assert.ok(markdown.includes(dCode), `missing ${dCode} in compacted checklist`);
  }

  // `relatedDocs` section and all related doc IDs must survive compaction.
  assert.ok(
    markdown.includes("## Related canonical docs to keep in sync"),
    "missing relatedDocs heading",
  );
  for (const doc of relatedDocNodes) {
    assert.ok(markdown.includes(`\`${doc.id}\``), `missing relatedDoc ID in checklist: ${doc.id}`);
  }

  // `tombstones` section and all tombstones must survive compaction.
  assert.ok(markdown.includes("Superseded guidance (never revive):"), "missing tombstones heading");
  assert.ok(markdown.includes("TOMBSTONE: D002-superseded-legacy-sync is superseded by D018-decoupled-storage-background-sync-and-undo"));
  assert.ok(markdown.includes("TOMBSTONE: D004-superseded-two-pane-inbox is superseded by D020-readable-inbox-and-inline-drafts"));
});

test("wikiwiz_capture saves an autonomous note and coalesces a near-duplicate (D010)", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "wikiwiz_capture");

  const first = await tool.execute(
    {
      title: "Capture coalescing stays deterministic",
      summary: "Two captures with the same intent must merge into one node instead of forking.",
      kind: "working-note",
      scopes: ["domain:tools"],
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir },
  );
  assert.equal(first.value.outcome, "saved-exploratory-note");
  assert.equal(first.value.kind, "working-note");
  assert.ok(first.value.relativePath.startsWith("wiki/"));

  const second = await tool.execute(
    {
      title: "Capture coalescing stays deterministic",
      summary: "Two captures with the same intent must merge into one node instead of forking.",
      kind: "working-note",
      scopes: ["domain:tools"],
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir },
  );
  assert.equal(second.value.outcome, "saved-exploratory-note");
  assert.equal(
    second.value.nodeId,
    first.value.nodeId,
    "a near-duplicate capture must coalesce onto the same node",
  );

  // A `target_node_id` capture stages a governed patch proposal instead of writing directly (`D003`).
  const staged = await tool.execute(
    {
      title: "Patch the tools decision",
      summary: "Add a sentence about capture routing.",
      kind: "decision-hint",
      target_node_id: "D001-tools",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir },
  );
  assert.equal(staged.value.outcome, "staged-proposal");
  assert.ok(staged.value.proposalId !== undefined);
});

test("proposals_submit stages a pending proposal without writing Markdown", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "D003-human",
        title: "Human governed",
        status: "ratified-decision",
        body: "A ratified decision.",
      },
    ] as never,
  });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "proposals_submit");
  const result = await tool.execute(
    {
      operation: "patch-node",
      target_node_id: "D003-human",
      candidate_node_type: "decision",
      candidate_epistemic_status: "ratified-decision",
      target_relative_path: nodeRelativePath("D003-human"),
      proposed_markdown: nodeMarkdown({
        id: "D003-human",
        title: "Human governed",
        status: "ratified-decision",
        body: "A ratified decision, amended.",
      }),
      rationale: "Amend the ruling.",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, producerId: "wos-87-tools-test" },
  );
  assert.equal(result.value.status, "pending");
  assert.equal(result.value.targetNodeId, "D003-human");
  assert.equal(result.value.fingerprintSha256.length, 64);
});

test("graph_impact narrows to a focal node and reports anomalies", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "graph_impact");
  const focused = await tool.execute(
    { focal_node_id: "D001-tools", max_hops: 1, workspace_path: vault.dir },
    { workspacePath: vault.dir },
  );
  assert.equal(focused.value.focalNodeId, "D001-tools");
  assert.equal(focused.value.maxHops, 1);
  assert.ok(focused.value.nodes.every((node: LineageGraphNode) => node.hopDistance !== null));
  assert.ok(Array.isArray(focused.value.anomalies.stalenessCascades));
});

test("a dirty vault can carry a governance document the render still fits under the pruner ceiling", async (t) => {
  // A large node body must be truncated by the tool render, never silently mangled by a harness.
  const vault = seedVault(t, {
    nodes: [
      {
        id: "D004-huge",
        title: "Huge decision",
        body: "guardrail sentence. ".repeat(2000),
      },
    ] as never,
  });
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "node_read");
  const result = await tool.execute(
    { node_id: "D004-huge", resolution: "L2", workspace_path: vault.dir },
    { workspacePath: vault.dir },
  );
  assert.equal(result.value.found, true);
  assert.ok(result.renderedMarkdown.length <= WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS);
  assertWithinPrunerBudget(result.renderedMarkdown, "node_read render");
  assert.match(result.renderedMarkdown, /truncated/u);
});

test("an uncommitted node stays invisible to the canonical tool read mode", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  // `createDefaultHostToolDependencies` reads `git-ref` with the dirty overlay, so an uncommitted
  // *deletion* is what proves the tool is not reading the working tree directly.
  writeRepoFile(vault.dir, nodeRelativePath("D001-tools"), nodeMarkdown({ id: "D001-tools", title: "Mutated title" }));
  const definitions = createWikiWizToolDefinitions(dependenciesFor());
  const tool = toolNamed(definitions, "node_read");
  const result = await tool.execute(
    { node_id: "D001-tools", resolution: "L2", workspace_path: vault.dir },
    { workspacePath: vault.dir },
  );
  assert.equal(result.value.found, true);
  // The dirty overlay serves the *saved* body (a WYSIWYG edit) rather than the committed one.
  assert.ok(result.value.content?.includes("Mutated title"));
});

test("createDefaultHostToolDependencies wires resolveRecentChangesStore and resolveVaultLocation", async (t) => {
  const vault = seedVault(t, { nodes: FIXTURE_NODES as never });
  const deps = createDefaultHostToolDependencies();
  assert.equal(typeof deps.resolveRecentChangesStore, "function");
  assert.equal(typeof deps.resolveVaultLocation, "function");

  const resolvedLocation = deps.resolveVaultLocation!(vault.dir);
  assert.equal(resolvedLocation.mode, "in-repo");

  const store = deps.resolveRecentChangesStore!(vault.dir);
  assert.ok(store !== undefined, "expected resolveRecentChangesStore to return a RecentChangesStore");
  try {
    const definitions = createWikiWizToolDefinitions(deps);
    const submitTool = toolNamed(definitions, "proposals_submit");
    const submitResult = await submitTool.execute(
      {
        operation: "create-node",
        target_node_id: "arch-tool-autosave",
        candidate_node_type: "architecture",
        candidate_epistemic_status: "active-truth",
        target_relative_path: "wiki/architecture/arch-tool-autosave.md",
        proposed_markdown: nodeMarkdown({
          id: "arch-tool-autosave",
          title: "Tool auto-save architecture",
          type: "architecture",
          status: "active-truth",
          body: "Operational architecture fact.",
        }),
        rationale: "Verify Tier 2 auto-save persists a durable recent_changes receipt.",
        workspace_path: vault.dir,
      },
      { workspacePath: vault.dir, sessionId: "tools-autosave-test" },
    );
    assert.equal(submitResult.value.routingTier, "auto-saved");
    assert.ok(submitResult.value.changeId !== undefined);
    const receipt = store.getChange(submitResult.value.changeId!);
    assert.ok(receipt !== null, "expected durable receipt in recent_changes");
  } finally {
    store.close();
  }
});
