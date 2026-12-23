/**
 * Dedicated Sprint 19 (`WOS-203`) verification suite:
 * - 6-verb model-facing tool surface (`context_compile` retired from catalog)
 * - `node_read` hub-node compaction, zero YAML duplication, critical edges, and `offset` pagination
 * - `wikiwiz_check` ranked bottom-up compaction (`tiered-tail`), `include_context`,
 *   `posture: "external-claims"`, and `context_misses` telemetry persistence
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  WIKIWIZ_CANONICAL_TOOL_NAMES,
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  WIKIWIZ_MODEL_FACING_TOOL_NAMES,
  WIKIWIZ_RETIRED_MODEL_TOOL_NAMES,
  WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
  createDefaultHostToolDependencies,
  createWikiWizToolDefinitions,
  findWikiWizToolDefinition,
  withWorkspaceTelemetry,
} from "../src/index.js";
import { seedVault } from "./support/vault-fixture.js";

function dependenciesFor() {
  return createDefaultHostToolDependencies();
}

function toolNamed(definitions: ReturnType<typeof createWikiWizToolDefinitions>, name: string) {
  const found = findWikiWizToolDefinition(definitions, name);
  assert.ok(found !== null, `expected tool "${name}"`);
  return found;
}

test("WOS-203: canonical tool surface is the 6 locked verbs without context_compile", () => {
  assert.deepEqual([...WIKIWIZ_CANONICAL_TOOL_NAMES], [...WIKIWIZ_MODEL_FACING_TOOL_NAMES]);
  assert.equal(WIKIWIZ_CANONICAL_TOOL_NAMES.length, 6);
  for (const retired of WIKIWIZ_RETIRED_MODEL_TOOL_NAMES) {
    assert.equal(
      (WIKIWIZ_CANONICAL_TOOL_NAMES as readonly string[]).includes(retired),
      false,
      `retired tool "${retired}" must not appear in WIKIWIZ_CANONICAL_TOOL_NAMES`,
    );
  }
  const defs = createWikiWizToolDefinitions(dependenciesFor());
  assert.equal(defs.length, 6);
  assert.equal(findWikiWizToolDefinition(defs, "context_compile"), null);
});

test("WOS-203: node_read compacts 40 inbound edges, omits duplicated YAML, and keeps critical edges", async (t) => {
  const hubBody = [
    "# Central Hub Decision",
    "",
    "This hub decision governs the entire architecture and must remain fully readable.",
    "",
    "Key paragraph: never dump forty inbound edges into the rendered output.",
  ].join("\n");

  const nodes = [
    {
      id: "D001-hub",
      title: "Central Hub Decision",
      type: "decision",
      status: "ratified-decision",
      scopes: ["domain:hub"],
      body: hubBody,
      links: {
        supersedes: ["D000-legacy-hub"],
      },
    },
    {
      id: "D000-legacy-hub",
      title: "Legacy Hub Decision",
      type: "decision",
      status: "superseded",
      scopes: ["domain:hub"],
      body: "Old hub decision.",
    },
    ...Array.from({ length: 40 }, (_, index) => ({
      id: `note-child-${String(index).padStart(2, "0")}`,
      title: `Child note ${index}`,
      type: "note",
      status: "exploratory",
      scopes: ["domain:hub"],
      body: `Child note referencing hub #${index}.`,
      links: {
        "derives-from": ["D001-hub"],
        ...(index === 7 ? { contradicts: ["D001-hub"] } : {}),
      },
    })),
  ];

  const vault = seedVault(t, { nodes: nodes as never });
  const defs = createWikiWizToolDefinitions(dependenciesFor());
  const nodeRead = toolNamed(defs, "node_read");

  const result = await nodeRead.execute(
    { node_id: "D001-hub", resolution: "L2", workspace_path: vault.dir },
    { workspacePath: vault.dir, sessionId: "wos203-hub" },
  );

  assert.equal(result.value.found, true);
  assert.equal(result.value.content?.startsWith("---"), false, "no duplicated YAML frontmatter");
  assert.ok(result.value.content?.includes("never dump forty inbound edges"));
  assert.equal(result.value.edgeSummary?.outboundCount, 1);
  assert.equal(result.value.edgeSummary?.inboundCount, 41);
  assert.equal(
    result.value.edgeSummary?.criticalEdges?.some(
      (e: { kind: string; targetId: string; direction: string }) =>
        e.kind === "supersedes" && e.targetId === "D000-legacy-hub" && e.direction === "outbound",
    ),
    true,
  );
  assert.equal(
    result.value.edgeSummary?.criticalEdges?.some(
      (e: { kind: string; targetId: string; direction: string }) =>
        e.kind === "contradicts" && e.targetId === "note-child-07" && e.direction === "inbound",
    ),
    true,
  );
  // Rendered Markdown uses compact 1-line summary instead of 41 child bullets.
  assert.ok(result.renderedMarkdown.includes("links: 1 outbound, 41 inbound"));
  assert.equal(result.renderedMarkdown.includes("note-child-00"), false);
  assert.ok(result.renderedMarkdown.includes("D000-legacy-hub"));
  assert.ok(result.renderedMarkdown.includes("note-child-07"));
  assert.ok(result.renderedMarkdown.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
});

test("WOS-203: node_read paginates a 16k-char L2 spec end-to-end with zero lost characters", async (t) => {
  const paragraphs = Array.from(
    { length: 120 },
    (_, i) =>
      `## Section ${i + 1}\n\nParagraph ${i + 1}: deterministic pagination preserves every byte of long specifications across multiple tool calls without silently dropping middle sections.`,
  );
  const longBody = paragraphs.join("\n\n");
  assert.ok(longBody.length > 16_000, `expected >16k chars, got ${longBody.length}`);

  const vault = seedVault(t, {
    nodes: [
      {
        id: "spec-long-pagination",
        title: "Long Pagination Spec",
        type: "spec",
        status: "active-truth",
        scopes: ["domain:pagination"],
        body: longBody,
      },
    ] as never,
  });

  const defs = createWikiWizToolDefinitions(dependenciesFor());
  const nodeRead = toolNamed(defs, "node_read");

  let offset = 0;
  let pages = 0;
  let reconstructed = "";
  let reportedTotalChars: number | undefined;
  while (pages < 10) {
    const res = await nodeRead.execute(
      { node_id: "spec-long-pagination", resolution: "L2", offset, workspace_path: vault.dir },
      { workspacePath: vault.dir, sessionId: "wos203-page" },
    );
    pages += 1;
    assert.equal(res.value.found, true);
    if (reportedTotalChars === undefined) {
      reportedTotalChars = res.value.totalChars;
      assert.ok((reportedTotalChars ?? 0) >= longBody.length);
    } else {
      assert.equal(res.value.totalChars, reportedTotalChars);
    }
    assert.ok(
      res.renderedMarkdown.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
      `page ${pages} rendered ${res.renderedMarkdown.length} chars`,
    );
    assert.ok(res.renderedMarkdown.length < WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS);
    reconstructed += res.value.content ?? "";

    if (res.value.nextOffset === null || res.value.nextOffset === undefined) {
      break;
    }
    assert.ok(res.value.nextOffset > offset, "nextOffset must strictly advance");
    assert.ok(
      res.renderedMarkdown.includes(`offset ${res.value.nextOffset}`),
      "footer must guide the caller to the exact next offset",
    );
    offset = res.value.nextOffset;
  }

  assert.ok(pages >= 3, `expected >= 3 pages for 16k+ spec, got ${pages}`);
  assert.equal(reconstructed.length, reportedTotalChars, "zero lost or duplicated characters");
  assert.ok(reconstructed.includes(longBody), "paginated reads must reconstruct the exact body");

  await assert.rejects(
    async () =>
      nodeRead.execute(
        { node_id: "spec-long-pagination", resolution: "L2", offset: -1, workspace_path: vault.dir },
        { workspacePath: vault.dir, sessionId: "wos203-page" },
      ),
    (error: unknown) => (error as { code?: string }).code === "VALIDATION_ERROR",
  );
});

test("WOS-203: wikiwiz_check uses ranked tiered-tail compaction across 50 constraints", async (t) => {
  const nodes = Array.from({ length: 50 }, (_, index) => {
    const isRelevant = index === 47;
    return {
      id: isRelevant ? "landmine-payment-webhook-retry" : `landmine-trap-${String(index).padStart(2, "0")}`,
      title: isRelevant
        ? "Payment webhook retry idempotency trap"
        : `Standing production trap number ${String(index).padStart(2, "0")} for runtime safety`,
      type: "landmine",
      status: "active-truth",
      scopes: ["domain:mass"],
      invariants: { [`guard_key_${index}`]: true },
      body: isRelevant
        ? "Always verify payment webhook retry idempotency keys before committing charge rows."
        : `Detailed explanation of trap #${index} taking roughly one hundred and seventy characters so that fifty matched entries easily overflow the full render mode budget.`,
    };
  });

  const vault = seedVault(t, { nodes: nodes as never });
  const defs = createWikiWizToolDefinitions(dependenciesFor());
  const check = toolNamed(defs, "wikiwiz_check");

  const result = await check.execute(
    {
      scopes: ["domain:mass"],
      plan_summary: "Fix payment webhook retry handling",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "wos203-ranked" },
  );

  assert.equal(result.value.status, "review-constraints");
  assert.equal(result.value.constraints.length, 50);
  assert.equal(result.value.rankedCompactionMode, "tiered-tail");
  assert.ok((result.value.compactedTailCount ?? 0) > 0);
  assert.ok(result.renderedMarkdown.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);

  // Relevant hit ranks #1 and keeps its full title.
  assert.equal(result.value.constraints[0]?.nodeId, "landmine-payment-webhook-retry");
  assert.ok(result.renderedMarkdown.includes("Payment webhook retry idempotency trap"));

  // Every single one of the 50 matched constraint IDs is preserved.
  for (const constraint of result.value.constraints) {
    assert.ok(
      result.renderedMarkdown.includes(`\`${constraint.nodeId}\``),
      `missing constraint ID ${constraint.nodeId} in rendered output`,
    );
  }
});

test("WOS-203: wikiwiz_check honors include_context, posture external-claims, and context_misses telemetry", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "spec-shipped-api",
        title: "Shipped API Spec",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        scopes: ["domain:claims"],
        body: "Public shipped API behavior guaranteed for external claims.",
      },
      {
        id: "spec-planned-api",
        title: "Planned Future API Spec",
        type: "spec",
        status: "active-truth",
        delivery: "planned",
        scopes: ["domain:claims"],
        body: "Future planned API feature not yet shipped.",
      },
    ] as never,
  });

  const defs = createWikiWizToolDefinitions(dependenciesFor());
  const check = toolNamed(defs, "wikiwiz_check");

  // 1. `external-claims` + `include_context: true` locks to shipped only.
  const external = await check.execute(
    {
      scopes: ["domain:claims"],
      plan_summary: "Draft external release notes",
      posture: "external-claims",
      include_context: true,
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "wos203-claims" },
  );
  assert.deepEqual(
    external.value.constraints.map((c: { nodeId: string }) => c.nodeId),
    ["spec-shipped-api"],
  );
  assert.ok(typeof external.value.includedContextMarkdown === "string");
  assert.ok(external.renderedMarkdown.includes("## Compiled context"));
  assert.ok(external.renderedMarkdown.includes("external-claims"));
  assert.ok(external.renderedMarkdown.length <= WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);

  // 2. Uncovered `path:` scope records a ContextMissRecord in telemetry.sqlite.
  const miss = await check.execute(
    {
      paths: ["packages/uncovered-feature/src/index.ts"],
      plan_summary: "Investigate uncovered module",
      workspace_path: vault.dir,
    },
    { workspacePath: vault.dir, sessionId: "wos203-miss" },
  );
  assert.equal(miss.value.status, "clear");
  assert.equal(miss.value.contextMissRecorded, true);

  const unresolved = withWorkspaceTelemetry(vault.dir, (handle) =>
    handle.telemetryStore.listUnresolvedContextMisses(10),
  );
  assert.ok(Array.isArray(unresolved) && unresolved.length >= 1);
  assert.equal(unresolved[0]?.reason, "zero-governing-nodes");
});
