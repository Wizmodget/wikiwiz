/**
 * Sprint 4 pull-first tool suite (`D007`, `test/host/sprint4-tools.test.ts`).
 *
 * Exercises the three `WOS-46` tools end-to-end against disposable Git-backed vault fixtures:
 *
 * 1. `wikiwiz_search` — BM25 discovery, scope/type filtering, `<= 2` rendered lines per hit, and
 *    zero document bodies in the result.
 * 2. `wikiwiz_check` — landmine / ratified-decision / invariant / killed-approach / spec
 *    resolution, retired- and exploratory-node exclusion, and supersession tombstones.
 * 3. `wikiwiz_capture` — exploratory note writes in the Autonomous Agent Zone and staged
 *    proposals for `target_node_id` / human-ratified candidate types (`D003`: never a direct
 *    canonical rewrite).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { openStagingStore } from "@wikiwiz/core";

import type {
  DshAgentContext,
  DshAgentHandle,
  DshHostContext,
  DshPreExecuteDecision,
  DshPreExecuteNext,
  DshToolDefinition,
  DshToolExecutionContext,
  DshToolExecution,
  DshToolsService,
} from "../../src/contracts/dsh-sdk.js";
import {
  DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
} from "../../src/contracts/dsh-sdk.js";
import {
  WIKIWIZ_SEARCH_HIT_MAX_LINES,
  WIKIWIZ_SEARCH_MAX_LIMIT,
} from "../../src/contracts/rpc.js";
import type {
  WikiWizCaptureToolOutput,
  WikiWizCheckToolOutput,
  WikiWizSearchToolOutput,
} from "../../src/contracts/rpc.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import {
  SessionGuardrailLedger,
  createWikiWizPreExecuteGate,
} from "../../src/host/pre-execute-gate.js";
import { registerWikiWizHostTools } from "../../src/host/tools.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { FixtureNode, VaultFixture } from "./helpers/vault-fixture.js";

// ============================================================================
// Fixtures
// ============================================================================

/**
 * Fixture covering every constraint kind the `wikiwiz_check` resolver must distinguish, plus a
 * retired supersession pair, an unratified exploratory landmine that must NOT bind, and an
 * unrelated note that must never be returned.
 */
const SPRINT4_NODES: readonly FixtureNode[] = [
  {
    id: "landmine-pruner-ceiling",
    type: "landmine",
    status: "active-truth",
    scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
    body: "Tool output must stay below the 8192 character pruner ceiling. Never render a full L2 body.",
  },
  {
    id: "decision-rpc-on-connection-fetch",
    type: "decision",
    status: "ratified-decision",
    scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
    invariants: { rpc_on_connection_fetch: true },
    body: "Always register shared endpoints on ctx.connection.fetch, never on ctx.webServer.",
  },
  {
    id: "architecture-canonical-main",
    type: "architecture",
    status: "active-truth",
    scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
    invariants: { reads_canonical_main: true, serve_live_worktree: true },
    body: "Model-facing tools read canonical refs/heads/main while the RPC surface serves the live working tree.",
  },
  {
    id: "killed-approach-context-dump",
    type: "killed-approach",
    status: "active-truth",
    scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
    body: "Rejected preloading every L2 document body into the Turn-1 system reminder.",
  },
  {
    id: "spec-host-tool-surface",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
    body: "The Host exports exactly one search, one check, and one capture tool.",
  },
  {
    id: "decision-wrap-diff-old",
    type: "decision",
    status: "superseded",
    scopes: ["path:packages/dsh-plugin/**", "domain:review"],
    body: "Superseded ruling: interleave word-level diffs everywhere.",
  },
  {
    id: "decision-block-compare-new",
    type: "decision",
    status: "ratified-decision",
    scopes: ["path:packages/dsh-plugin/**", "domain:review"],
    links: { supersedes: ["decision-wrap-diff-old"] },
    body: "Replacement ruling: render clean prose and reserve inline highlights for tiny edits.",
  },
  {
    id: "landmine-unratified-candidate",
    type: "landmine",
    status: "exploratory",
    scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
    body: "Unratified candidate trap that must not bind an agent yet.",
  },
  {
    id: "note-unrelated-domain",
    type: "note",
    status: "exploratory",
    scopes: ["domain:marketing"],
    body: "Completely unrelated brainstorm about landing page copy.",
  },
];

const CANDIDATE_PATHS = ["packages/dsh-plugin/src/host/tools/check.ts"];

// ============================================================================
// Fakes & helpers
// ============================================================================

type AnyTool = DshToolDefinition<any, any>;

interface FakeHost {
  readonly ctx: DshHostContext;
  readonly registered: AnyTool[];
  tool(name: string): AnyTool;
}

function createFakeHost(): FakeHost {
  const registered: AnyTool[] = [];
  const registry: DshToolsService = {
    register<TArgs = any, TResult = any>(definition: DshToolDefinition<TArgs, TResult>) {
      const entry = definition as unknown as AnyTool;
      registered.push(entry);
      return () => {
        const index = registered.indexOf(entry);
        if (index >= 0) {
          registered.splice(index, 1);
        }
      };
    },
  };
  return {
    ctx: { tools: registry },
    registered,
    tool(name: string): AnyTool {
      const found = registered.find((definition) => definition.name === name);
      if (found === undefined) {
        throw new Error(`tool not registered: ${name}`);
      }
      return found;
    },
  };
}

function makeExec(workingDirectory: string, signal?: AbortSignal): DshToolExecutionContext {
  const agentContext: DshAgentContext = {
    get: ((key: string) => (key === "workingDirectory" ? workingDirectory : undefined)) as DshAgentContext["get"],
  };
  const agent = {
    id: "agent-sprint4",
    sessionId: "sess-sprint4",
    ctx: agentContext,
  } as unknown as DshAgentHandle;
  return {
    signal: signal ?? new AbortController().signal,
    agent,
  };
}

function renderText(tool: AnyTool, args: unknown, value: unknown): string {
  const blocks = tool.output.render(args, value) as readonly { readonly type: string; readonly text: string }[];
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]!.type, "text");
  return blocks[0]!.text;
}

function createHarness(
  options: {
    readonly nodes?: readonly FixtureNode[];
    /** Shared session guardrail ledger; mirrors the Host wiring (`D008` / `WOS-54`). */
    readonly ledger?: SessionGuardrailLedger;
  } = {},
): {
  readonly fixture: VaultFixture;
  readonly host: FakeHost;
  readonly ledger: SessionGuardrailLedger;
  cleanup(): void;
} {
  const fixture = createVaultFixture({
    workspaceId: "sprint4-fixture",
    name: "Sprint 4 Fixture",
    nodes: options.nodes ?? SPRINT4_NODES,
  });
  const host = createFakeHost();
  const ledger = options.ledger ?? new SessionGuardrailLedger();
  const dispose = registerWikiWizHostTools(host.ctx, { ledger });
  return {
    fixture,
    host,
    ledger,
    cleanup(): void {
      try {
        dispose();
      } finally {
        fixture.cleanup();
      }
    },
  };
}

async function runSearch(
  harness: { readonly fixture: VaultFixture; readonly host: FakeHost },
  args: Record<string, unknown>,
): Promise<{ readonly value: WikiWizSearchToolOutput; readonly text: string }> {
  const tool = harness.host.tool("wikiwiz_search");
  const value = (await tool.execute(args, makeExec(harness.fixture.root))) as WikiWizSearchToolOutput;
  return { value, text: renderText(tool, args, value) };
}

async function runCheck(
  harness: { readonly fixture: VaultFixture; readonly host: FakeHost },
  args: Record<string, unknown>,
): Promise<{ readonly value: WikiWizCheckToolOutput; readonly text: string }> {
  const tool = harness.host.tool("wikiwiz_check");
  const value = (await tool.execute(args, makeExec(harness.fixture.root))) as WikiWizCheckToolOutput;
  return { value, text: renderText(tool, args, value) };
}

async function runCapture(
  harness: { readonly fixture: VaultFixture; readonly host: FakeHost },
  args: Record<string, unknown>,
): Promise<{ readonly value: WikiWizCaptureToolOutput; readonly text: string }> {
  const tool = harness.host.tool("wikiwiz_capture");
  const value = (await tool.execute(args, makeExec(harness.fixture.root))) as WikiWizCaptureToolOutput;
  return { value, text: renderText(tool, args, value) };
}

/** Resolves the `VALIDATION_ERROR` thrown by a tool execution. */
async function expectHostError(promise: Promise<unknown>): Promise<WikiWizHostError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof WikiWizHostError, `expected WikiWizHostError, got ${String(error)}`);
    return error;
  }
  throw new Error("expected the tool to throw, but it resolved");
}

// ============================================================================
// `wikiwiz_search`
// ============================================================================

describe("wikiwiz_search — pull-first BM25 discovery (`D007`)", () => {
  it("returns ultra-dense hits: two lines each, metadata inline, no body", async () => {
    const harness = createHarness();
    try {
      const { value, text } = await runSearch(harness, { query: "pruner ceiling output" });
      assert.ok(value.totalHits >= 1);
      const top = value.hits[0]!;
      assert.equal(top.nodeId, "landmine-pruner-ceiling");
      assert.equal(top.type, "landmine");
      assert.equal(top.status, "active-truth");
      assert.ok(top.score > 0);
      assert.ok(top.summary.length > 0);

      // Each rendered hit occupies at most two lines.
      const hitLines = text.split("\n").filter((line) => line.startsWith("- `"));
      assert.ok(hitLines.length >= 1);
      for (const line of hitLines) {
        assert.match(line, /^\- `[^`]+` \[[a-z-]+ \| [a-z-]+\]/);
      }
      const firstHitBlock = text.slice(text.indexOf(hitLines[0]!));
      const blockLines = firstHitBlock.split("\n");
      const continuation = blockLines.slice(1).findIndex((line) => line.startsWith("- `"));
      const linesInFirstHit = continuation === -1 ? blockLines.length : continuation + 1;
      assert.ok(linesInFirstHit <= WIKIWIZ_SEARCH_HIT_MAX_LINES + 2, `got ${linesInFirstHit} lines`);

      // No `L2` bodies: the doc body's second sentence never appears.
      assert.equal(text.includes("Never render a full L2 body."), false);
      assert.ok(text.length < WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
    } finally {
      harness.cleanup();
    }
  });

  it("filters by scope bidirectionally and by document type", async () => {
    const harness = createHarness();
    try {
      const scoped = await runSearch(harness, {
        query: "ruling",
        scopes: ["path:packages/dsh-plugin/**"],
      });
      assert.ok(scoped.value.hits.every((hit) => hit.scopes.length > 0));

      const outOfScope = await runSearch(harness, {
        query: "landing page copy brainstorm",
        scopes: ["path:packages/core/**"],
      });
      assert.equal(outOfScope.value.totalHits, 0);
      assert.match(outOfScope.text, /No canonical document matched/);

      const decisionsOnly = await runSearch(harness, {
        query: "ruling",
        types: ["decision"],
      });
      assert.ok(decisionsOnly.value.hits.length >= 1);
      assert.ok(decisionsOnly.value.hits.every((hit) => hit.type === "decision"));
    } finally {
      harness.cleanup();
    }
  });

  it("caps results at the requested limit and never exceeds the locked maximum", async () => {
    const harness = createHarness();
    try {
      const one = await runSearch(harness, { query: "ruling tool", limit: 1 });
      assert.equal(one.value.hits.length, Math.min(1, one.value.totalHits));

      const error = await expectHostError(
        runSearch(harness, { query: "tool", limit: WIKIWIZ_SEARCH_MAX_LIMIT + 1 }),
      );
      assert.match(error.message, /must be between 1 and/);
    } finally {
      harness.cleanup();
    }
  });

  it("reports a helpful zero-hit message and honors cancellation", async () => {
    const harness = createHarness();
    try {
      const none = await runSearch(harness, { query: "quantum chromodynamics recipes" });
      assert.equal(none.value.totalHits, 0);
      assert.match(none.text, /Broaden the query/);

      const controller = new AbortController();
      controller.abort();
      const tool = harness.host.tool("wikiwiz_search");
      await assert.rejects(
        () => tool.execute({ query: "tool" }, makeExec(harness.fixture.root, controller.signal)),
        (error: unknown) => (error as Error).name === "AbortError",
      );
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// `wikiwiz_check`
// ============================================================================

describe("wikiwiz_check — active constraint verification (`D007`)", () => {
  it("resolves landmines, ratified decisions, invariants, killed approaches, and specs", async () => {
    const harness = createHarness();
    try {
      const { value, text } = await runCheck(harness, {
        paths: CANDIDATE_PATHS,
        plan_summary: "Add a fourth host tool for sprint 4",
      });
      assert.equal(value.status, "review-constraints");
      const kinds = value.constraints.map((item) => item.kind);
      assert.ok(kinds.includes("landmine"));
      assert.ok(kinds.includes("ratified-decision"));
      assert.ok(kinds.includes("invariant"));
      assert.ok(kinds.includes("killed-approach"));
      assert.ok(kinds.includes("spec"));

      // Deterministic kind precedence ordering.
      const order = ["landmine", "ratified-decision", "invariant", "killed-approach", "spec"];
      const ranks = kinds.map((kind) => order.indexOf(kind));
      assert.deepEqual([...ranks].sort((a, b) => a - b), ranks);

      // Invariants ride along on the constraint item.
      const invariantItem = value.constraints.find((item) => item.kind === "invariant");
      assert.ok(invariantItem !== undefined);
      assert.equal(invariantItem!.invariants["reads_canonical_main"], true);
      assert.match(text, /reads_canonical_main=true/);

      // Resolved scopes include both the exact file and the package glob.
      assert.ok(value.resolvedScopes.includes("path:packages/dsh-plugin/src/host/tools/check.ts"));
      assert.ok(value.resolvedScopes.includes("path:packages/dsh-plugin/**"));

      // No unratified node ever binds.
      assert.equal(
        value.constraints.some((item) => item.nodeId === "landmine-unratified-candidate"),
        false,
      );
      assert.ok(text.length < WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
    } finally {
      harness.cleanup();
    }
  });

  it("returns a clean checklist for paths no guardrail governs", async () => {
    const harness = createHarness();
    try {
      const { value, text } = await runCheck(harness, {
        paths: ["apps/marketing/landing.tsx"],
        plan_summary: "Tweak the hero copy",
      });
      assert.equal(value.status, "clear");
      assert.deepEqual(value.constraints, []);
      assert.match(text, /No matching landmine/);
    } finally {
      harness.cleanup();
    }
  });

  it("surfaces superseded guidance as never-revive tombstones", async () => {
    const harness = createHarness();
    try {
      const { value, text } = await runCheck(harness, {
        paths: CANDIDATE_PATHS,
        plan_summary: "Rework inline diff rendering",
      });
      assert.ok(
        value.tombstones.some((line) => line.includes("decision-wrap-diff-old")),
        `expected a tombstone, got ${JSON.stringify(value.tombstones)}`,
      );
      assert.ok(
        value.tombstones.every((line) => line.startsWith("TOMBSTONE: ")),
        "every tombstone line must use the canonical TOMBSTONE: prefix",
      );
      assert.match(text, /never revive/);
    } finally {
      harness.cleanup();
    }
  });

  it("validates required arguments and honors cancellation", async () => {
    const harness = createHarness();
    try {
      const missingPaths = await expectHostError(
        runCheck(harness, { paths: [], plan_summary: "nothing" }),
      );
      assert.match(missingPaths.message, /at least 1 entry/);

      const missingPlan = await expectHostError(
        runCheck(harness, { paths: CANDIDATE_PATHS, plan_summary: "   " }),
      );
      assert.match(missingPlan.message, /plan_summary/);

      const controller = new AbortController();
      controller.abort();
      const tool = harness.host.tool("wikiwiz_check");
      await assert.rejects(
        () =>
          tool.execute(
            { paths: CANDIDATE_PATHS, plan_summary: "abort" },
            makeExec(harness.fixture.root, controller.signal),
          ),
        (error: unknown) => (error as Error).name === "AbortError",
      );
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// `wikiwiz_capture`
// ============================================================================

describe("wikiwiz_capture — live steering capture (`D007` / `D003`)", () => {
  it("writes an exploratory working note for an autonomous capture", async () => {
    const harness = createHarness();
    try {
      const { value, text } = await runCapture(harness, {
        title: "Prefer clean prose over word-salad diffs",
        summary:
          "Render the proposed paragraph as clean prose by default and reserve inline word highlights for tiny one to four word tweaks.",
        kind: "working-note",
        scopes: ["domain:design"],
      });

      assert.equal(value.outcome, "saved-exploratory-note");
      assert.equal(value.status, "exploratory");
      assert.equal(value.kind, "working-note");
      assert.equal(value.relativePath, `wiki/notes/${value.nodeId}.md`);
      assert.match(value.summaryLine, /Saved working-note exploratory note/);

      const markdown = harness.fixture.read(value.relativePath);
      assert.match(markdown, /^---\n/);
      assert.match(markdown, /type: note/);
      assert.match(markdown, /status: exploratory/);
      assert.match(markdown, /owners: \[john\]/);
      assert.match(markdown, /domain:design/);
      assert.match(markdown, /# Prefer clean prose over word-salad diffs/);
      assert.match(markdown, /Render the proposed paragraph as clean prose/);

      assert.match(text, /wikiwiz_capture: saved-exploratory-note/);
      // Nothing was staged: a direct exploratory note needs no human ratification.
      assert.equal(value.proposalId, undefined);
    } finally {
      harness.cleanup();
    }
  });

  it("escalates decision-hint and landmine-trap captures into Inbox with canonical chapters (D015)", async () => {
    const harness = createHarness();
    try {
      const decisionCapture = await runCapture(harness, {
        title: "Prefer clean prose over word-salad diffs",
        summary:
          "Render the proposed paragraph as clean prose by default and reserve inline word highlights for tiny one to four word tweaks.",
        kind: "decision-hint",
        scopes: ["domain:design"],
      });
      assert.equal(decisionCapture.value.outcome, "staged-proposal");
      assert.ok(decisionCapture.value.proposalId !== undefined);
      assert.ok(
        decisionCapture.value.relativePath.startsWith("wiki/decisions/"),
        `expected decisions chapter, got ${decisionCapture.value.relativePath}`,
      );

      const landmineCapture = await runCapture(harness, {
        title: "SQLite double-quoted string literals",
        summary:
          "Node 24 sqlite throws when a SQL string literal uses double quotes instead of single quotes.",
        kind: "landmine-trap",
        scopes: ["path:packages/core/**"],
      });
      assert.equal(landmineCapture.value.outcome, "staged-proposal");
      assert.ok(landmineCapture.value.proposalId !== undefined);
      assert.ok(
        landmineCapture.value.relativePath.startsWith("wiki/landmines/"),
        `expected landmines chapter, got ${landmineCapture.value.relativePath}`,
      );

      const staging = openStagingStore(path.join(harness.fixture.root, ".wikiwiz", "staging.sqlite"));
      try {
        const decRecord = staging.getProposal(decisionCapture.value.proposalId!);
        assert.ok(decRecord);
        assert.equal(decRecord.candidateNodeType, "decision");
        assert.equal(decRecord.candidateEpistemicStatus, "ratified-decision");
        assert.match(decRecord.proposedMarkdown, /type: decision/);
        assert.match(decRecord.proposedMarkdown, /status: ratified-decision/);

        const trapRecord = staging.getProposal(landmineCapture.value.proposalId!);
        assert.ok(trapRecord);
        assert.equal(trapRecord.candidateNodeType, "landmine");
        assert.equal(trapRecord.candidateEpistemicStatus, "active-truth");
        assert.match(trapRecord.proposedMarkdown, /type: landmine/);
        assert.match(trapRecord.proposedMarkdown, /status: active-truth/);
      } finally {
        staging.close();
      }
    } finally {
      harness.cleanup();
    }
  });

  it("coalesces a repeated exploratory capture instead of overwriting or duplicating it (D011)", async () => {
    const harness = createHarness();
    try {
      const first = await runCapture(harness, {
        title: "Single quote SQL literals",
        summary: "Always single-quote SQL string literals in Node sqlite.",
        kind: "working-note",
      });
      const second = await runCapture(harness, {
        title: "Single quote SQL literals",
        summary: "Always single-quote SQL string literals in Node sqlite.",
        kind: "working-note",
      });
      assert.equal(second.value.nodeId, first.value.nodeId);
      assert.equal(second.value.relativePath, first.value.relativePath);
      assert.match(second.value.summaryLine, /Coalesced into existing/);
      assert.ok(fs.existsSync(harness.fixture.absolutePath(first.value.relativePath)));
    } finally {
      harness.cleanup();
    }
  });

  it("stages a clean patch-node proposal when a target node is supplied", async () => {
    const harness = createHarness();
    try {
      const targetPath = "wiki/decision-block-compare-new.md";
      const before = harness.fixture.read(targetPath);

      const { value, text } = await runCapture(harness, {
        title: "Keep highlights under four words",
        summary:
          "Human ruling: never highlight more than four changed words inline; use the Before and after toggle instead.",
        kind: "decision-hint",
        target_node_id: "decision-block-compare-new",
      });

      assert.equal(value.outcome, "staged-proposal");
      assert.equal(value.nodeId, "decision-block-compare-new");
      assert.equal(value.status, "pending");
      assert.ok(typeof value.proposalId === "string" && value.proposalId.length > 0);
      assert.match(value.summaryLine, /Staged decision-hint proposal/);
      assert.match(text, /human certifies it in the Ratification Inbox/);

      // `D003`: the canonical document on refs/heads/main is untouched.
      assert.equal(harness.fixture.read(targetPath), before);

      const store = openStagingStore(path.join(harness.fixture.root, ".wikiwiz", "staging.sqlite"));
      try {
        const staged = store.getProposal(value.proposalId!);
        assert.ok(staged !== null);
        assert.equal(staged!.operation, "patch-node");
        assert.equal(staged!.targetNodeId, "decision-block-compare-new");
        assert.equal(staged!.status, "pending");
        assert.ok(
          typeof staged!.baseContentSha256 === "string" && staged!.baseContentSha256.length === 64,
          "staged proposal must record the canonical base SHA for stale-base detection",
        );
        assert.match(staged!.proposedMarkdown, /## Keep highlights under four words/);
        assert.equal(staged!.proposedMarkdown.includes("## Captured working note"), false);
        assert.match(staged!.proposedMarkdown, /never highlight more than four changed words/);
        assert.match(staged!.rationale, /Human ruling/);
      } finally {
        store.close();
      }
    } finally {
      harness.cleanup();
    }
  });

  it("maps a design-research kind onto an evidence note in the notes chapter", async () => {
    const harness = createHarness();
    try {
      const { value } = await runCapture(harness, {
        title: "Inline diffs stay under four words",
        summary:
          "Never render more than four changed words inline; rewrite the paragraph and offer a Before and after toggle.",
        kind: "design-research",
      });
      assert.equal(value.outcome, "saved-exploratory-note");
      assert.equal(value.relativePath, `wiki/notes/${value.nodeId}.md`);
      const markdown = harness.fixture.read(value.relativePath);
      assert.match(markdown, /type: evidence/);
      assert.match(markdown, /status: exploratory/);
    } finally {
      harness.cleanup();
    }
  });

  it("rejects an unknown target node and invalid kinds", async () => {
    const harness = createHarness();
    try {
      const unknownTarget = await expectHostError(
        runCapture(harness, {
          title: "Some ruling",
          summary: "A summary long enough to pass validation.",
          kind: "decision-hint",
          target_node_id: "decision-does-not-exist",
        }),
      );
      assert.match(unknownTarget.message, /is not a canonical node/);

      const badKind = await expectHostError(
        runCapture(harness, {
          title: "Some ruling",
          summary: "A summary long enough to pass validation.",
          kind: "random-kind",
        }),
      );
      assert.match(badKind.message, /kind must be one of/);
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// Pruner ceiling
// ============================================================================

describe("Sprint 4 tool renders stay below the DSH pruner ceiling", () => {
  it("keeps every rendered payload under 8,000 characters", async () => {
    const harness = createHarness();
    try {
      const search = await runSearch(harness, { query: "ruling tool pruner", limit: 20 });
      const check = await runCheck(harness, {
        paths: CANDIDATE_PATHS,
        plan_summary: "Verify every guardrail",
      });
      const capture = await runCapture(harness, {
        title: "Pruner ceiling check",
        summary: "Every render must stay below the DSH pruner ceiling.",
        kind: "working-note",
      });
      for (const text of [search.text, check.text, capture.text]) {
        assert.ok(
          text.length < DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
          `rendered ${text.length} chars, ceiling ${DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS}`,
        );
      }
    } finally {
      harness.cleanup();
    }
  });
});

// ============================================================================
// `tools/pre-execute` integration (`D008` / `WOS-54`)
// ============================================================================

/** One `packages/dsh-plugin/**` file governed by three SPRINT4 guardrails. */
const GATE_GUARDED_PATH = "packages/dsh-plugin/src/host/tools/check.ts";

let gateCallCounter = 0;

function makeGateExec(input: {
  readonly name: string;
  readonly args: unknown;
  readonly workingDirectory: string;
  readonly sessionId?: string;
  readonly parent?: symbol;
}): DshToolExecution {
  const sessionId = input.sessionId ?? "sess-sprint4-gate";
  const agentContext: DshAgentContext = {
    get: ((key: string) =>
      key === "workingDirectory" ? input.workingDirectory : undefined) as DshAgentContext["get"],
  };
  const agent = {
    id: `agent-${sessionId}`,
    sessionId,
    ctx: agentContext,
  } as unknown as DshAgentHandle;
  gateCallCounter += 1;
  return {
    callId: `gate-call-${gateCallCounter}`,
    rootCallId: "gate-root",
    token: Symbol(`gate-token-${gateCallCounter}`),
    ...(input.parent !== undefined ? { parent: input.parent } : {}),
    name: input.name,
    arguments: input.args,
    agent,
    signal: new AbortController().signal,
  };
}

function makeGateNext(): { readonly next: DshPreExecuteNext; readonly calls: number[] } {
  const calls: number[] = [];
  return {
    calls,
    next: async (): Promise<DshPreExecuteDecision> => {
      calls.push(calls.length + 1);
      return { kind: "allow" };
    },
  };
}

async function runGateDecision(
  harness: { readonly fixture: VaultFixture; readonly ledger: SessionGuardrailLedger },
  exec: DshToolExecution,
): Promise<{ readonly decision: DshPreExecuteDecision; readonly nextCalls: number }> {
  const gate = createWikiWizPreExecuteGate({ ledger: harness.ledger, guardrailCacheTtlMs: 0 });
  const spy = makeGateNext();
  const decision = await gate(exec, spy.next);
  return { decision, nextCalls: spy.calls.length };
}

describe("wikiwiz_check / node_read feed the shared tools/pre-execute ledger (`D008`)", () => {
  it("records resolved guardrail node IDs and path scopes on a successful check", async () => {
    const harness = createHarness();
    try {
      const sessionId = "sess-ledger";
      const exec = makeGateExec({
        name: "wikiwiz_check",
        args: {},
        workingDirectory: harness.fixture.root,
        sessionId,
      });
      const tool = harness.host.tool("wikiwiz_check");
      const value = (await tool.execute(
        { paths: [GATE_GUARDED_PATH], plan_summary: "verify the plugin tool surface" },
        exec,
      )) as WikiWizCheckToolOutput;

      assert.equal(value.status, "review-constraints");
      const resolvedIds = value.constraints.map((constraint) => constraint.nodeId);
      assert.ok(resolvedIds.includes("landmine-pruner-ceiling"));
      for (const nodeId of ["landmine-pruner-ceiling", "killed-approach-context-dump"]) {
        assert.equal(
          harness.ledger.isNodeCovered(`session:${sessionId}`, {
            id: nodeId,
            scopes: ["path:packages/dsh-plugin/**"],
          }),
          true,
          `${nodeId} must be covered after wikiwiz_check`,
        );
      }
      // A guardrail outside the checked scope must not be covered.
      assert.equal(
        harness.ledger.isNodeCovered(`session:${sessionId}`, {
          id: "note-unrelated-domain",
          scopes: ["domain:marketing"],
        }),
        false,
      );
    } finally {
      harness.cleanup();
    }
  });

  it("records a single guardrail node on node_read", async () => {
    const harness = createHarness();
    try {
      const sessionId = "sess-node-read";
      const exec = makeGateExec({
        name: "node_read",
        args: {},
        workingDirectory: harness.fixture.root,
        sessionId,
      });
      const value = (await harness.host.tool("node_read").execute(
        { node_id: "landmine-pruner-ceiling", resolution: "L1" },
        exec,
      )) as { readonly found: boolean };
      assert.equal(value.found, true);

      assert.equal(
        harness.ledger.isNodeCovered(`session:${sessionId}`, {
          id: "landmine-pruner-ceiling",
          scopes: ["path:packages/dsh-plugin/**"],
        }),
        true,
      );
      assert.equal(
        harness.ledger.isNodeCovered(`session:${sessionId}`, {
          id: "killed-approach-context-dump",
          scopes: ["path:packages/dsh-plugin/**"],
        }),
        false,
        "node_read must only cover the node it actually read",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("denies → checks → allows an edit, then denies → checks → allows a commit", async () => {
    const harness = createHarness();
    try {
      const sessionId = "sess-denythenallow";
      const editExec = makeGateExec({
        name: "edit",
        args: { file_path: GATE_GUARDED_PATH, old_string: "a", new_string: "b" },
        workingDirectory: harness.fixture.root,
        sessionId,
      });
      const denied = await runGateDecision(harness, editExec);
      assert.equal(denied.decision.kind, "deny");
      assert.equal(denied.nextCalls, 0);
      assert.ok(
        denied.decision.kind === "deny" && denied.decision.reason.includes("wikiwiz_check"),
      );

      const checkExec = makeGateExec({
        name: "wikiwiz_check",
        args: {},
        workingDirectory: harness.fixture.root,
        sessionId,
      });
      await harness.host.tool("wikiwiz_check").execute(
        { paths: [GATE_GUARDED_PATH], plan_summary: "intend to edit check.ts" },
        checkExec,
      );

      const allowed = await runGateDecision(harness, editExec);
      assert.equal(allowed.decision.kind, "allow");
      assert.equal(allowed.nextCalls, 1);
      assert.deepEqual(
        harness.ledger.pendingGovernedEdits(`session:${sessionId}`).map((edit) => edit.path),
        [GATE_GUARDED_PATH],
      );

      const commitDenied = await runGateDecision(
        harness,
        makeGateExec({
          name: "bash",
          args: { command: 'git commit -m "ship"', description: "commit" },
          workingDirectory: harness.fixture.root,
          sessionId,
        }),
      );
      assert.equal(commitDenied.decision.kind, "deny");
      assert.ok(
        commitDenied.decision.kind === "deny" &&
          commitDenied.decision.reason.includes("changes_summary"),
      );

      await harness.host.tool("wikiwiz_check").execute(
        {
          paths: [GATE_GUARDED_PATH],
          plan_summary: "verify the edit",
          changes_summary: "kept the 8,192-char pruner ceiling",
        },
        makeGateExec({
          name: "wikiwiz_check",
          args: {},
          workingDirectory: harness.fixture.root,
          sessionId,
        }),
      );
      const commitAllowed = await runGateDecision(
        harness,
        makeGateExec({
          name: "bash",
          args: { command: 'git commit -m "ship"', description: "commit" },
          workingDirectory: harness.fixture.root,
          sessionId,
        }),
      );
      assert.equal(commitAllowed.decision.kind, "allow");
      assert.equal(commitAllowed.nextCalls, 1);
    } finally {
      harness.cleanup();
    }
  });

  it("gates PTC nested sub-dispatches and isolates parallel sessions", async () => {
    const harness = createHarness();
    try {
      const parent = Symbol("ptc-root");
      const nested = makeGateExec({
        name: "write",
        args: { file_path: GATE_GUARDED_PATH, content: "x" },
        workingDirectory: harness.fixture.root,
        sessionId: "sess-nested",
        parent,
      });
      assert.equal((await runGateDecision(harness, nested)).decision.kind, "deny");

      // A different session must still be asked, even with the nested session unlocked below.
      await harness.host.tool("wikiwiz_check").execute(
        { paths: [GATE_GUARDED_PATH], plan_summary: "nested check" },
        makeGateExec({
          name: "wikiwiz_check",
          args: {},
          workingDirectory: harness.fixture.root,
          sessionId: "sess-nested",
        }),
      );
      assert.equal((await runGateDecision(harness, nested)).decision.kind, "allow");
      assert.equal(
        (
          await runGateDecision(
            harness,
            makeGateExec({
              name: "edit",
              args: { file_path: GATE_GUARDED_PATH, old_string: "a", new_string: "b" },
              workingDirectory: harness.fixture.root,
              sessionId: "sess-other",
            }),
          )
        ).decision.kind,
        "deny",
      );
    } finally {
      harness.cleanup();
    }
  });
});
