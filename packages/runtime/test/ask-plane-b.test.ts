/**
 * Plane B instant cited passages & 1-hop directional cross-vault provenance tests (`D021`, `D023`, `WOS-137`).
 *
 * Verifies:
 * 1. When no direct Plane B inline model is active, `search.askCited` returns 0ms ranked cited
 *    passages + structured `AiChatHandoffPayload` (`Ask in chat →`) + `plane: "coding-agent-handoff"`
 *    (or `"rules-only"` when handoff is disabled), never failing with `"No model route is active"`.
 * 2. When a direct Plane B inline model is active, `search.askCited` returns `plane: "direct"`
 *    and `synthesisMode: "llm"` with zero handoff payload.
 * 3. `WOS-128`'s hardened `extractL1Summary` strips raw deterministic headers with zero leaks in
 *    cited excerpts and handoff context.
 * 4. Directional 1-hop cross-vault provenance (`owningWorkspaceId`, `owningWorkspaceName`,
 *    `owningWorkspacePath`, `isLocal`) across `search.askCited`, `wikiwiz_search`, and
 *    `context.compile`, keeping local hits first, separating `From connected projects`, and
 *    blocking `peerReadsActive`-only and 2-hop transitive vaults.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { WorkspaceConnectionEdge } from "@wikiwiz/core";
import {
  HOST_TOOL_READ_MODE,
  createNoopLlmAdapter,
  createWikiWizToolDefinitions,
  findWikiWizToolDefinition,
  openWorkspaceRuntime,
} from "../src/index.js";
import type {
  WikiWizLlmAdapter,
  WikiWizSearchToolOutput,
  WorkspaceRuntime,
} from "../src/index.js";
import { extractL1Summary, searchAskCited } from "../src/service/ask-cited.js";
import { compileContextRpc } from "../src/service/compile.js";
import { seedVault } from "./support/vault-fixture.js";

function withConnectionsRuntime(
  runtime: WorkspaceRuntime,
  connections: readonly WorkspaceConnectionEdge[],
): WorkspaceRuntime {
  return {
    workspacePath: runtime.workspacePath,
    requestedWorkspacePath: runtime.requestedWorkspacePath,
    mode: runtime.mode,
    overlayDirtyPrimaryWorktree: runtime.overlayDirtyPrimaryWorktree,
    readSnapshot() {
      const snap = runtime.readSnapshot();
      return {
        ...snap,
        manifest: {
          ...snap.manifest,
          connections,
        },
      };
    },
    prepare(signal) {
      const prepared = runtime.prepare(signal);
      return {
        ...prepared,
        snapshot: {
          ...prepared.snapshot,
          manifest: {
            ...prepared.snapshot.manifest,
            connections,
          },
        },
      };
    },
    compile(request, signal) {
      return runtime.compile(request, signal);
    },
    close() {
      runtime.close();
    },
  };
}

test("Plane B returns instant cited passages and Ask-in-chat handoff when no direct model is active", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "plane-b-app",
    name: "Plane B App",
    nodes: [
      {
        id: "D023-background-ai",
        title: "D023: Two-Plane Background AI",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:architecture"],
        body: [
          "Plane B keeps search Ask responsive by returning instant cited passages and an Ask in chat handoff when no direct inline model is active.",
          "",
          "Slow CLI subprocesses are never spawned for interactive UI search boxes.",
        ].join("\n"),
      },
      {
        id: "spec-search-ux",
        title: "Spec: Search & Ask Ergonomics",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        scopes: ["domain:ui-architecture"],
        body: "Pressing slash searches local documents first and cites matched passages cleanly.",
      },
    ],
  });

  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());

  // 1. No LLM adapter at all (Antigravity without Ollama/API key or closed-API editor)
  const noLlmResult = await searchAskCited(
    runtime,
    { query: "How does Plane B handle interactive search when no direct model is active?" },
    undefined,
    undefined,
  );
  assert.equal(noLlmResult.empty, false);
  assert.equal(noLlmResult.synthesisMode, "passages-only");
  assert.equal(noLlmResult.plane, "coding-agent-handoff");
  assert.ok(noLlmResult.sources.length >= 1);
  assert.ok(noLlmResult.sentences.length >= 1);
  assert.ok(noLlmResult.answerText.includes("[1]"));
  assert.equal(noLlmResult.prunerBudget.exceedsThreshold, false);

  assert.ok(noLlmResult.handoff !== undefined, "expected structured AiChatHandoffPayload");
  assert.equal(noLlmResult.handoff.action, "ask-in-chat");
  assert.equal(noLlmResult.handoff.label, "Ask in chat →");
  assert.equal(noLlmResult.handoff.workspacePath, runtime.workspacePath);
  assert.ok(noLlmResult.handoff.citedNodeIds?.includes("D023-background-ai"));
  assert.ok(noLlmResult.handoff.prompt.includes("Plane B"));
  assert.ok(noLlmResult.handoff.contextMarkdown?.includes("D023-background-ai"));

  // Provenance on local sources
  assert.equal(noLlmResult.sources[0]?.isLocal, true);
  assert.equal(noLlmResult.sources[0]?.owningWorkspaceId, "plane-b-app");
  assert.equal(noLlmResult.sources[0]?.owningWorkspaceName, "Plane B App");
  assert.equal(noLlmResult.sources[0]?.owningWorkspacePath, runtime.workspacePath);

  // 2. Explicit noop LLM adapter behaves identically to offline handoff
  const noopResult = await searchAskCited(
    runtime,
    { query: "Plane B cited passages" },
    undefined,
    createNoopLlmAdapter(),
  );
  assert.equal(noopResult.synthesisMode, "passages-only");
  assert.equal(noopResult.plane, "coding-agent-handoff");
  assert.equal(noopResult.handoff?.action, "ask-in-chat");

  // 3. Explicit rules-only mode suppresses handoff and reports plane: "rules-only"
  const rulesOnly = await searchAskCited(
    runtime,
    { query: "Plane B cited passages" },
    undefined,
    createNoopLlmAdapter(),
    { plane: "rules-only" },
  );
  assert.equal(rulesOnly.synthesisMode, "passages-only");
  assert.equal(rulesOnly.plane, "rules-only");
  assert.equal(rulesOnly.handoff, undefined);
});

test("Plane B direct LLM route returns plane: direct without a handoff payload", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "plane-b-direct",
    name: "Plane B Direct",
    nodes: [
      {
        id: "D023-direct",
        title: "D023: Direct Inline Route",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:architecture"],
        body: "Direct inline models synthesize grounded answers in sub-second Plane B.",
      },
    ],
  });

  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());

  const mockLlm: WikiWizLlmAdapter = {
    isAvailable: () => true,
    resolveRoute: async () => ({ provider: "local-ollama", model: "qwen2.5:7b" }),
    complete: async () =>
      '<cited_answer>{"sentences":[{"text":"Direct inline models synthesize grounded answers in Plane B.","citations":[1]}]}</cited_answer>',
  };

  const direct = await searchAskCited(
    runtime,
    { query: "How does Plane B synthesize answers?" },
    undefined,
    mockLlm,
  );
  assert.equal(direct.empty, false);
  assert.equal(direct.synthesisMode, "llm");
  assert.equal(direct.plane, "direct");
  assert.equal(direct.handoff, undefined);
  assert.ok(direct.answerText.includes("[1]"));
  assert.equal(direct.sources[0]?.isLocal, true);
  assert.equal(direct.sources[0]?.owningWorkspaceId, "plane-b-direct");
});

test("WOS-128 extractL1Summary stays header-free and never leaks metadata into handoff context", async (t) => {
  const truncatedHeader = [
    "node: spec-ui",
    "title: UI Spec",
    "type: spec | status: active-truth | delivery: shipped",
    "owners: john",
    "scopes: domain:ui",
    "invariants: prose_max_measure_ch=68",
    "links:",
    "- derives-from -> D003",
  ].join("\n");
  assert.equal(extractL1Summary(truncatedHeader), "");

  const vault = seedVault(t, {
    workspaceId: "l1-clean-ws",
    name: "L1 Clean",
    nodes: [
      {
        id: "spec-clean-summary",
        title: "Spec: Clean Digest Extraction",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        scopes: ["domain:ui-architecture"],
        invariants: { prose_max_measure_ch: 68 },
        links: { "derives-from": ["D023-clean"] },
        body: "Clean prose ensures search citations never leak raw frontmatter headers.",
      },
      {
        id: "D023-clean",
        title: "D023: Clean Summary Decision",
        type: "decision",
        status: "ratified-decision",
        body: "Summaries strip metadata headers cleanly.",
      },
    ],
  });

  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  t.after(() => runtime.close());

  const result = await searchAskCited(
    runtime,
    { query: "frontmatter headers clean digest" },
    undefined,
    undefined,
  );
  assert.equal(result.empty, false);
  for (const source of result.sources) {
    assert.doesNotMatch(source.excerpt, /^(?:node|title|type|owners|scopes|invariants|links):/mu);
  }
  assert.doesNotMatch(
    result.handoff?.contextMarkdown ?? "",
    /\b(?:invariants:|links:|type:\s*spec\s*\|)/u,
  );
});

test("1-hop directional cross-vault search & askCited separate connected hits and block peerReadsActive-only / 2-hop vaults", async (t) => {
  const twoHopVault = seedVault(t, {
    workspaceId: "hop2-vault",
    name: "Hop 2 Vault",
    nodes: [
      {
        id: "D900-hop2-secret",
        title: "Hop 2 Token Handling",
        scopes: ["domain:tokens"],
        body: "Token rotation secret from two hops away must never leak.",
      },
    ],
  });
  const peerBVault = seedVault(t, {
    workspaceId: "peer-b",
    name: "Acme Org",
    boundaryMode: "peers",
    peers: [twoHopVault.dir],
    nodes: [
      {
        id: "D100-org-tokens",
        title: "Acme Token Policy",
        scopes: ["domain:tokens"],
        body: "Token rotation requires short-lived bearer credentials in connected Acme Org.",
      },
    ],
  });
  const theyReadVault = seedVault(t, {
    workspaceId: "they-read-vault",
    name: "They Read Project",
    nodes: [
      {
        id: "D200-they-read-tokens",
        title: "Outbound Token Notes",
        scopes: ["domain:tokens"],
        body: "Token notes inside a vault that reads us (activeReadsPeer: false) must never appear.",
      },
    ],
  });
  const activeVault = seedVault(t, {
    workspaceId: "active-app",
    name: "Mobile App",
    nodes: [
      {
        id: "D001-local-tokens",
        title: "Mobile Token Cache",
        scopes: ["domain:tokens"],
        body: "Token cache in Mobile App expires every fifteen minutes.",
      },
    ],
  });

  const connections: readonly WorkspaceConnectionEdge[] = [
    {
      targetWorkspaceId: "peer-b",
      targetWorkspaceName: "Acme Org",
      targetWorkspacePath: peerBVault.dir,
      activeReadsPeer: true,
      peerReadsActive: false,
    },
    {
      targetWorkspaceId: "they-read-vault",
      targetWorkspaceName: "They Read Project",
      targetWorkspacePath: theyReadVault.dir,
      activeReadsPeer: false,
      peerReadsActive: true,
    },
  ];

  const baseRuntime = openWorkspaceRuntime({
    workspacePath: activeVault.dir,
    mode: HOST_TOOL_READ_MODE,
  });
  const runtime = withConnectionsRuntime(baseRuntime, connections);
  t.after(() => runtime.close());

  // 1. `search.askCited` cites both local and 1-hop connected `activeReadsPeer` sources with provenance
  const asked = await searchAskCited(
    runtime,
    { query: "token rotation cache", limit: 6 },
    undefined,
    undefined,
  );
  const askedIds = asked.sources.map((s) => s.nodeId);
  assert.ok(askedIds.includes("D001-local-tokens"), "local source must be cited");
  assert.ok(askedIds.includes("D100-org-tokens"), "1-hop activeReadsPeer source must be cited");
  assert.ok(!askedIds.includes("D200-they-read-tokens"), "peerReadsActive-only source must never leak");
  assert.ok(!askedIds.includes("D900-hop2-secret"), "2-hop transitive source must never leak");

  const localSpan = asked.sources.find((s) => s.nodeId === "D001-local-tokens");
  const orgSpan = asked.sources.find((s) => s.nodeId === "D100-org-tokens");
  assert.equal(localSpan?.isLocal, true);
  assert.equal(localSpan?.owningWorkspaceId, "active-app");
  assert.equal(localSpan?.owningWorkspaceName, "Mobile App");
  assert.equal(localSpan?.owningWorkspacePath, activeVault.dir);

  assert.equal(orgSpan?.isLocal, false);
  assert.equal(orgSpan?.owningWorkspaceId, "peer-b");
  assert.equal(orgSpan?.owningWorkspaceName, "Acme Org");
  assert.equal(orgSpan?.owningWorkspacePath, peerBVault.dir);

  // `scopeMode: "workspace"` excludes connected cross-vault nodes
  const localOnlyAsk = await searchAskCited(
    runtime,
    { query: "token rotation cache", scopeMode: "workspace", limit: 6 },
    undefined,
    undefined,
  );
  assert.deepEqual(
    localOnlyAsk.sources.map((s) => s.nodeId),
    ["D001-local-tokens"],
  );

  // 2. `wikiwiz_search` orders local hits first, separates `From connected projects`, and blocks 2-hop / They-read
  const toolDefs = createWikiWizToolDefinitions({
    openRuntime: () =>
      withConnectionsRuntime(
        openWorkspaceRuntime({ workspacePath: activeVault.dir, mode: HOST_TOOL_READ_MODE }),
        connections,
      ),
  });
  const searchTool = findWikiWizToolDefinition(toolDefs, "wikiwiz_search");
  assert.ok(searchTool !== null);
  const searchRes = await searchTool.execute(
    { query: "token", workspace_path: activeVault.dir, limit: 8 },
    { workspacePath: activeVault.dir },
  );
  const output = searchRes.value as WikiWizSearchToolOutput;
  const hitIds = output.hits.map((h) => h.nodeId);
  assert.deepEqual(hitIds, ["D001-local-tokens", "D100-org-tokens"]);
  assert.equal(output.hits[0]?.isLocal, true);
  assert.equal(output.hits[0]?.owningWorkspaceId, "active-app");
  assert.equal(output.hits[1]?.isLocal, false);
  assert.equal(output.hits[1]?.owningWorkspaceId, "peer-b");
  assert.equal(output.hits[1]?.owningWorkspaceName, "Acme Org");
  assert.equal(output.hits[1]?.owningWorkspacePath, peerBVault.dir);
  assert.match(output.renderedText, /## From connected projects/);
  assert.ok(output.renderedText.includes(`Acme Org ↗ · workspace_path: ${peerBVault.dir}`));
  assert.doesNotMatch(output.renderedText, /D200-they-read-tokens/);
  assert.doesNotMatch(output.renderedText, /D900-hop2-secret/);

  // 3. `compileContextRpc` also preserves CrossVaultProvenance cleanly
  const compileRes = compileContextRpc(runtime, {
    request: { scopes: ["domain:tokens"], tokenBudget: 6000 },
  });
  const compiledLocal = compileRes.pack.entries.find((e) => e.nodeId === "D001-local-tokens");
  assert.equal(compiledLocal?.isLocal, true);
  assert.equal(compiledLocal?.owningWorkspaceId, "active-app");
  assert.equal(compiledLocal?.owningWorkspacePath, activeVault.dir);
});
