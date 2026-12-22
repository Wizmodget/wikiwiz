import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { enMessages, zhMessages } from "@wikiwiz/ui/shell/locales.js";
import { createWikiWizRpcClient } from "../../src/client/shell/rpc-client.js";
import {
  createWikiwizSearchShortcutCommand,
  isEditableShortcutTarget,
  registerWikiwizSearchShortcut,
  requestOpenSearch,
  searchOpenListenerCount,
  subscribeSearchOpenRequest,
} from "../../src/client/shell/search-shortcut.js";
import {
  DEFAULT_SHELL_STATE,
  hasPersistedSpineTarget,
  readPersistedShellState,
  resolveColdStartSpineTarget,
  resolveInitialShellState,
  WIKIWEB_SHELL_STORAGE_KEY,
  writePersistedShellState,
} from "@wikiwiz/ui/shell/state-persistence.js";
import { WIKIWEB_SHELL_CSS } from "@wikiwiz/ui/shell/styles.js";
import {
  dedupeAvailableWorkspaces,
  WikiWebShell,
} from "../../src/client/shell/index.js";
import { WikiWizSidebarIcon } from "../../src/client/shell/WikiWizSidebarIcon.js";
import {
  measureToolPrunerBudget,
  WIKIWIZ_SEARCH_SHORTCUT_COMMAND_ID,
  WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS,
} from "../../src/contracts/dsh-sdk.js";
import type {
  ContextCompileRpcResult,
  GraphImpactResult,
  InboxProposalItem,
  NodeCatalogItem,
  NodeGetResult,
  ProposalReviewResult,
  TelemetryCatchUpResult,
  WikiNode,
  WorkspaceStatusResult,
  WorkspaceSummary,
} from "../../src/contracts/rpc.js";
import {
  normalizeExpandedIds,
  toggleExpandedId,
  WikiWizRpcClientError,
} from "../../src/contracts/views.js";
import { createUninitializedWorkspaceSummary } from "../../src/contracts/rpc.js";
import { buildPendingTargetNodeSet } from "@wikiwiz/ui/views/catchup/model.js";
import { mountTestComponent, type MountedTestTree } from "../helpers/vnode-harness.js";

/**
 * `D009` / `WOS-60`: every spine chapter and nested topic folder starts closed. Tests that assert
 * on document rows expand each section through its own toggle, exercising the real user gesture
 * instead of pre-seeding shell state.
 */
async function expandAllSpineSections(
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

const MOCK_WIKIWIZ_WORKSPACE: WorkspaceSummary = {
  workspaceId: "wikiwiz",
  name: "WikiWiz",
  role: "product-workspace",
  workspacePath: "/Users/test/WizOS/WikiWiz",
  canonicalRef: "refs/heads/main",
  commitSha: "6f110ea111111111111111111111111111111111",
  inheritsFrom: "../wiki",
  inheritedCommitSha: "2222222222222222222222222222222222222222",
  nodeCount: 18,
  inheritedNodeCount: 5,
  pendingProposalCount: 2,
  needsReviewCount: 1,
  unresolvedMissCount: 1,
};

const MOCK_EXPLORE_WORKSPACE: WorkspaceSummary = {
  ...MOCK_WIKIWIZ_WORKSPACE,
  workspaceId: "explore",
  name: "Explore",
  workspacePath: "/Users/test/WizOS/Explore",
  nodeCount: 24,
  pendingProposalCount: 1,
};

const MOCK_STANDALONE_WORKSPACE: WorkspaceSummary = {
  workspaceId: "solo-vault",
  name: "Solo Vault",
  role: "product-workspace",
  workspacePath: "/Users/test/WizOS/SoloVault",
  canonicalRef: "refs/heads/main",
  commitSha: "3333333333333333333333333333333333333333",
  inheritedCommitSha: null,
  nodeCount: 8,
  inheritedNodeCount: 0,
  pendingProposalCount: 0,
  needsReviewCount: 0,
  unresolvedMissCount: 0,
};

const MOCK_STATUS: WorkspaceStatusResult = {
  activeScopeMode: "unified-wizos",
  currentWorkspace: MOCK_WIKIWIZ_WORKSPACE,
  availableWorkspaces: [MOCK_WIKIWIZ_WORKSPACE, MOCK_EXPLORE_WORKSPACE],
};

const MOCK_STANDALONE_STATUS: WorkspaceStatusResult = {
  activeScopeMode: "unified-wizos",
  currentWorkspace: MOCK_STANDALONE_WORKSPACE,
  availableWorkspaces: [MOCK_STANDALONE_WORKSPACE],
};

const MOCK_CATALOG: readonly NodeCatalogItem[] = [
  {
    id: "vision-wikiwiz",
    title: "WikiWiz Vision: The Shared Epistemic Memory Substrate for WizOS",
    type: "vision",
    layer: "why",
    status: "active-truth",
    owners: ["john"],
    scopes: ["domain:wizos"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: "wiki/vision/vision-wikiwiz.md",
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature:
      "[vision-wikiwiz | vision | active-truth] — Persistent working and constitutional memory for WizOS. — scopes: domain:wizos",
    l0Tokens: 28,
    l1Tokens: 160,
    l2Tokens: 520,
    outboundEdgeCount: 4,
    inboundEdgeCount: 2,
  },
  {
    id: "D005-calm-two-mode-spine-and-inline-review",
    title: "D005: One Calm Place (Dark-Cockpit Chapter Spine, Two-Mode Canvas & Inline Diff Certification)",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    owners: ["john"],
    scopes: ["path:packages/dsh-plugin/**", "domain:ui-architecture"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: "wiki/decisions/D005-calm-two-mode-spine-and-inline-review.md",
    contentSha256: "c".repeat(64),
    governanceZone: "human-ratified",
    l0Signature:
      "[D005-calm-two-mode-spine-and-inline-review | decision | ratified-decision] — Reconciles WikiWiz into a quiet spine, Read | System flow stage, and inline diff review.",
    l0Tokens: 30,
    l1Tokens: 190,
    l2Tokens: 780,
    outboundEdgeCount: 5,
    inboundEdgeCount: 1,
  },
  {
    id: "spec-sqlite-ddl-v1",
    title: "Spec: Disposable SQLite Sidecar Schemas (v1)",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
    owners: ["john"],
    scopes: ["domain:storage-architecture"],
    invariants: { sqlite_schema_version: 1 },
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: "wiki/specs/spec-sqlite-ddl-v1.md",
    contentSha256: "b".repeat(64),
    governanceZone: "human-ratified",
    l0Signature:
      "[spec-sqlite-ddl-v1 | spec | active-truth | shipped] — Disposable SQLite schemas for index, staging, and telemetry.",
    l0Tokens: 25,
    l1Tokens: 150,
    l2Tokens: 800,
    outboundEdgeCount: 3,
    inboundEdgeCount: 1,
  },
];

const SPEC_CANONICAL_MARKDOWN = `---
id: spec-sqlite-ddl-v1
type: spec
status: active-truth
delivery: in-progress
owners: [john]
scopes:
  - domain:storage-architecture
---

# Spec: Disposable SQLite Sidecar Schemas (v1)

## Overview

Sidecar tables keep fast local indexes synchronized with canonical Markdown files.

Sidecar databases stay gitignored across worktrees and rebuild cleanly on demand.

Each vault resolves its sidecar location deterministically from the canonical root.
`;

const SPEC_PROPOSED_MARKDOWN = `---
id: spec-sqlite-ddl-v1
type: spec
status: active-truth
delivery: shipped
owners: [john]
scopes:
  - domain:storage-architecture
---

# Spec: Disposable SQLite Sidecar Schemas (v1)

## Overview

Sidecar tables keep deterministic local SQLite indexes synchronized with canonical Markdown files.

Sidecar databases stay gitignored across worktrees and rebuild cleanly on demand.

Each vault resolves its sidecar location deterministically from the canonical root.
`;

const NEW_LANDMINE_PROPOSED_MARKDOWN = `---
id: landmine-window-focus-sync
type: landmine
status: active-truth
owners: [john]
scopes:
  - path:packages/dsh-plugin/**
---

# Landmine: Refresh Status Quietly on Window Focus

## The Trap

Manual refresh buttons add clutter; auto-syncing on focus keeps Catch up accurate.
`;

const MOCK_SPEC_WIKI_NODE: WikiNode = {
  id: "spec-sqlite-ddl-v1",
  title: "Spec: Disposable SQLite Sidecar Schemas (v1)",
  type: "spec",
  status: "active-truth",
  delivery: "in-progress",
  owners: ["john"],
  scopes: ["domain:storage-architecture"],
  invariants: { sqlite_schema_version: 1 },
  links: {},
  body: "## Overview\n\nSidecar tables keep fast local indexes synchronized with canonical Markdown files.\n",
  rawMarkdown: SPEC_CANONICAL_MARKDOWN,
  wikilinks: [],
  provenance: {
    workspaceId: "wikiwiz",
    vaultRole: "product-workspace",
    inherited: false,
    sourceRef: "refs/heads/main",
    commitSha: "6f110ea111111111111111111111111111111111",
    blobSha: "4444444444444444444444444444444444444444",
    contentSha256: "b".repeat(64),
    relativePath: "wiki/specs/spec-sqlite-ddl-v1.md",
  },
};

const MOCK_D005_WIKI_NODE: WikiNode = {
  id: "D005-calm-two-mode-spine-and-inline-review",
  title: "D005: One Calm Place (Dark-Cockpit Chapter Spine, Two-Mode Canvas & Inline Diff Certification)",
  type: "decision",
  status: "ratified-decision",
  owners: ["john"],
  scopes: ["path:packages/dsh-plugin/**", "domain:ui-architecture"],
  invariants: {},
  links: {},
  body: "## Decision\n\nWikiWiz consolidates reading, inline proposal review, and causal flow into one calm place.\n",
  rawMarkdown: `---\nid: D005-calm-two-mode-spine-and-inline-review\ntype: decision\nstatus: ratified-decision\n---\n\n# D005: One Calm Place\n\n## Decision\n\nWikiWiz consolidates reading, inline proposal review, and causal flow into one calm place.\n`,
  wikilinks: [],
  provenance: {
    workspaceId: "wikiwiz",
    vaultRole: "product-workspace",
    inherited: false,
    sourceRef: "refs/heads/main",
    commitSha: "6f110ea111111111111111111111111111111111",
    blobSha: "5555555555555555555555555555555555555555",
    contentSha256: "c".repeat(64),
    relativePath: "wiki/decisions/D005-calm-two-mode-spine-and-inline-review.md",
  },
};

const MOCK_CATCH_UP: TelemetryCatchUpResult = {
  workspaceId: "wikiwiz",
  pendingProposals: [
    {
      proposalId: "prop-spec-1",
      operation: "patch-node",
      targetNodeId: "spec-sqlite-ddl-v1",
      targetTitle: "Spec: Disposable SQLite Sidecar Schemas (v1)",
      targetNodeExists: true,
      supersedesNodeId: null,
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/specs/spec-sqlite-ddl-v1.md",
      rationale: "Mark sidecar schema spec shipped and clarify deterministic SQLite indexing.",
      producerId: "daily-harvester",
      modelTier: "economy",
      confidence: 0.92,
      scopes: ["domain:storage-architecture"],
      provenanceRefs: [{ kind: "work-ref", uri: "linear://WOS-28" }],
      createdAt: "2026-11-30T14:00:00.000Z",
      updatedAt: "2026-11-30T15:00:00.000Z",
    },
    {
      proposalId: "prop-new-2",
      operation: "create-node",
      targetNodeId: "landmine-window-focus-sync",
      targetTitle: "Landmine: Refresh Status Quietly on Window Focus",
      targetNodeExists: false,
      supersedesNodeId: null,
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/landmines/landmine-window-focus-sync.md",
      rationale: "Document auto-refreshing shell telemetry on focus instead of manual refresh buttons.",
      producerId: "daily-harvester",
      modelTier: "economy",
      confidence: 0.88,
      scopes: ["path:packages/dsh-plugin/**"],
      provenanceRefs: [{ kind: "work-ref", uri: "linear://WOS-31" }],
      createdAt: "2026-11-30T14:30:00.000Z",
      updatedAt: "2026-11-30T14:45:00.000Z",
    },
  ],
  pendingTargetNodeIds: ["spec-sqlite-ddl-v1", "landmine-window-focus-sync"],
  blindSpotClusters: [
    {
      clusterKey: "domain:billing",
      label: "Billing",
      scopes: ["domain:billing"],
      missIds: ["miss-1"],
      missCount: 2,
      reasons: ["zero-governing-nodes"],
      sampleQueries: ["How are WizOS subscription invoices reconciled?"],
      workRefs: ["linear://WOS-31"],
      latestMissAt: "2026-11-30T13:00:00.000Z",
      misses: [],
    },
  ],
  unresolvedMissCount: 2,
  recentCertifications: [],
  recentReviewEvents: [],
  latestHarvesterRun: null,
  latestMetabolismRun: null,
  harvesterSchedule: {
    label: "Harvester",
    localScheduleLabel: "6:00 am",
    rrule: "FREQ=DAILY;BYHOUR=6;BYMINUTE=0",
    taskTitle: "Harvest WikiWiz session receipts",
  },
  attentionCount: 3,
};

const MOCK_PROPOSAL_ITEMS: readonly InboxProposalItem[] = [
  {
    proposal: {
      proposalId: "prop-spec-1",
      fingerprintSha256: "1".repeat(64),
      status: "pending",
      operation: "patch-node",
      targetNodeId: "spec-sqlite-ddl-v1",
      supersedesNodeId: null,
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/specs/spec-sqlite-ddl-v1.md",
      baseContentSha256: "b".repeat(64),
      proposedMarkdown: SPEC_PROPOSED_MARKDOWN,
      structuredPatch: null,
      rationale: "Mark sidecar schema spec shipped and clarify deterministic SQLite indexing.",
      producerId: "daily-harvester",
      modelTier: "economy",
      confidence: 0.92,
      scopes: ["domain:storage-architecture"],
      provenanceRefs: [{ kind: "work-ref", uri: "linear://WOS-28" }],
      createdAt: "2026-11-30T14:00:00.000Z",
      updatedAt: "2026-11-30T15:00:00.000Z",
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: null,
      appliedCommitSha: null,
    },
    currentTargetNode: {
      id: "spec-sqlite-ddl-v1",
      title: "Spec: Disposable SQLite Sidecar Schemas (v1)",
      type: "spec",
      status: "active-truth",
      delivery: "in-progress",
      owners: ["john"],
      scopes: ["domain:storage-architecture"],
      invariants: { sqlite_schema_version: 1 },
      relativePath: "wiki/specs/spec-sqlite-ddl-v1.md",
      contentSha256: "b".repeat(64),
      rawMarkdown: SPEC_CANONICAL_MARKDOWN,
    },
  },
  {
    proposal: {
      proposalId: "prop-new-2",
      fingerprintSha256: "2".repeat(64),
      status: "pending",
      operation: "create-node",
      targetNodeId: "landmine-window-focus-sync",
      supersedesNodeId: null,
      candidateNodeType: "landmine",
      candidateEpistemicStatus: "active-truth",
      targetRelativePath: "wiki/landmines/landmine-window-focus-sync.md",
      baseContentSha256: null,
      proposedMarkdown: NEW_LANDMINE_PROPOSED_MARKDOWN,
      structuredPatch: null,
      rationale: "Document auto-refreshing shell telemetry on focus instead of manual refresh buttons.",
      producerId: "daily-harvester",
      modelTier: "economy",
      confidence: 0.88,
      scopes: ["path:packages/dsh-plugin/**"],
      provenanceRefs: [{ kind: "work-ref", uri: "linear://WOS-31" }],
      createdAt: "2026-11-30T14:30:00.000Z",
      updatedAt: "2026-11-30T14:45:00.000Z",
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: null,
      appliedCommitSha: null,
    },
    currentTargetNode: null,
  },
];

const MOCK_GRAPH_IMPACT: GraphImpactResult = {
  workspaceId: "wikiwiz",
  sourceRef: "refs/heads/main",
  commitSha: "6f110ea111111111111111111111111111111111",
  focalNodeId: null,
  maxHops: 2,
  nodes: [
    {
      id: "vision-wikiwiz",
      title: "WikiWiz Vision: The Shared Epistemic Memory Substrate for WizOS",
      type: "vision",
      layer: "why",
      status: "active-truth",
      scopes: ["domain:wizos"],
      inherited: false,
      workspaceId: "wikiwiz",
      needsReview: false,
      hopDistance: null,
      workRefUris: [],
    },
    {
      id: "D005-calm-two-mode-spine-and-inline-review",
      title: "D005: One Calm Place (Dark-Cockpit Chapter Spine, Two-Mode Canvas & Inline Diff Certification)",
      type: "decision",
      layer: "choices",
      status: "ratified-decision",
      scopes: ["path:packages/dsh-plugin/**"],
      inherited: false,
      workspaceId: "wikiwiz",
      needsReview: false,
      hopDistance: null,
      workRefUris: ["linear://WOS-25"],
    },
    {
      id: "spec-sqlite-ddl-v1",
      title: "Spec: Disposable SQLite Sidecar Schemas (v1)",
      type: "spec",
      layer: "what-and-how",
      status: "active-truth",
      delivery: "shipped",
      scopes: ["domain:storage-architecture"],
      inherited: false,
      workspaceId: "wikiwiz",
      needsReview: false,
      hopDistance: null,
      workRefUris: [],
    },
  ],
  edges: [
    {
      sourceId: "D005-calm-two-mode-spine-and-inline-review",
      verb: "derives-from",
      targetId: "vision-wikiwiz",
      isExternalUri: false,
      ordinal: 0,
    },
    {
      sourceId: "D005-calm-two-mode-spine-and-inline-review",
      verb: "constrains",
      targetId: "spec-sqlite-ddl-v1",
      isExternalUri: false,
      ordinal: 1,
    },
  ],
  anomalies: {
    stalenessCascades: [],
    unresolvedContradictions: [],
    supersededTombstones: [],
    unaddressedProblemIds: [],
  },
};

const MOCK_PACK_MARKDOWN = "# WikiWiz context pack\n\n# D005: One Calm Place\n";

const MOCK_COMPILE_RESULT: ContextCompileRpcResult = {
  pack: {
    packVersion: "1.0",
    workspaceId: "wikiwiz",
    sourceRef: "refs/heads/main",
    commitSha: "6f110ea111111111111111111111111111111111",
    audiencePosture: "builder",
    requestedScopes: ["path:packages/dsh-plugin/**"],
    tombstones: [],
    entries: [
      {
        nodeId: "D005-calm-two-mode-spine-and-inline-review",
        title: "D005: One Calm Place",
        type: "decision",
        status: "ratified-decision",
        inherited: false,
        workspaceId: "wikiwiz",
        relativePath: "wiki/decisions/D005-calm-two-mode-spine-and-inline-review.md",
        contentSha256: "c".repeat(64),
        resolution: "L2",
        tokens: 1800,
        epistemicWarning: false,
        needsReview: false,
        match: {
          stage: "stage2-exact-scope",
          priorityBand: 1,
          matchedScopes: ["path:packages/dsh-plugin/**"],
        },
        renderedContent: "# D005: One Calm Place",
      },
    ],
    workspaceMap: [],
    sections: [
      {
        id: "ratified-guardrails-and-truth",
        heading: "Ratified guardrails & truth",
        epistemicAuthority: "human-ratified",
        nodeIds: ["D005-calm-two-mode-spine-and-inline-review"],
        tokens: 1800,
      },
    ],
    budget: {
      tokenEstimatorId: "utf8-byte-ceil4-v1",
      tokenBudget: 6000,
      tokensUsed: 1800,
      tokensRemaining: 4200,
      tombstoneTokens: 0,
      band1Tokens: 1800,
      band2Tokens: 0,
      band3Tokens: 0,
      downgradedCount: 0,
      droppedForBudgetIds: [],
    },
    diagnostics: {
      governingHitCount: 1,
      contextMiss: false,
      excludedArchivedIds: [],
      excludedDeliveryIds: [],
      excludedSupersededIds: [],
      durationMs: 4,
    },
    renderedMarkdown: MOCK_PACK_MARKDOWN,
  },
  prunerBudget: measureToolPrunerBudget(MOCK_PACK_MARKDOWN),
};

describe("WikiWebShell (Sprint 2 / D005 Reconciled Two-Mode Shell)", () => {
  it("enforces macOS/Windows/responsive CSS clearances, Arc 400/500 weights, and 100% --dsw-alias-* tokens", () => {
    assert.match(WIKIWEB_SHELL_CSS, /\[data-platform="darwin"\]\s+\.ww-header/);
    assert.match(WIKIWEB_SHELL_CSS, /\[data-platform="darwin"\]\s+\.ww-spine-drag-clearance/);
    assert.match(WIKIWEB_SHELL_CSS, /var\(--dsh-frame-top-clearance,\s*0px\)/);
    assert.match(
      WIKIWEB_SHELL_CSS,
      /padding-inline-start:\s*max\(var\(--wikiwiz-page-inset\),\s*var\(--dsh-frame-leading-clearance,\s*0px\)\)/,
    );
    assert.match(WIKIWEB_SHELL_CSS, /--wikiwiz-spine-width:\s*234px/);
    assert.match(WIKIWEB_SHELL_CSS, /\.ww-shell\[data-ww-compact="true"\]\s*\{\s*--wikiwiz-page-inset:\s*16px;/);
    assert.match(WIKIWEB_SHELL_CSS, /\.ww-spine-shell\[data-mobile-open="false"\]\s*\{\s*display:\s*none;/);
    assert.match(WIKIWEB_SHELL_CSS, /-webkit-app-region:\s*no-drag/);
    assert.ok(
      !WIKIWEB_SHELL_CSS.includes("data-windows-titlebar"),
      "must not add a duplicate Windows caption offset",
    );
    assert.ok(
      !/#[0-9a-fA-F]{3,8}\b/.test(WIKIWEB_SHELL_CSS),
      "shell CSS must use --dsw-alias-* tokens without hardcoded hex colors",
    );
    assert.ok(
      !/\b(?:rgb|hsl)a?\s*\(/i.test(WIKIWEB_SHELL_CSS),
      "shell CSS must not contain hardcoded rgb/hsl color literals",
    );
    assert.ok(
      !/text-transform\s*:\s*uppercase/i.test(WIKIWEB_SHELL_CSS),
      "shell CSS must never use all-caps eyebrow text-transform",
    );
    assert.ok(
      !/font-weight\s*:\s*(?:[6-9]\d\d|bold|bolder)\b/i.test(WIKIWEB_SHELL_CSS),
      "shell CSS must strictly use 400 and 500 font weights only",
    );
  });

  it("renders WikiWizSidebarIcon with size and active state", () => {
    const idleIcon = mountTestComponent(WikiWizSidebarIcon, { size: 16, active: false });
    const svgIdle = idleIcon.find((el) => el.type === "svg");
    assert.ok(svgIdle);
    assert.equal(svgIdle.props.width, 16);
    assert.equal(svgIdle.props["data-wikiwiz-icon"], "idle");

    const activeIcon = mountTestComponent(WikiWizSidebarIcon, { size: 18, active: true });
    const svgActive = activeIcon.find((el) => el.type === "svg");
    assert.ok(svgActive);
    assert.equal(svgActive.props.width, 18);
    assert.equal(svgActive.props["data-wikiwiz-icon"], "active");
  });

  it("mounts Dark-Cockpit spine, retires 4-tab bar & manual Refresh, switches Read <-> System flow, and conditionally hides/shows workspace switcher", async () => {
    assert.equal(DEFAULT_SHELL_STATE.canvasMode, "read");
    assert.deepEqual(
      DEFAULT_SHELL_STATE.spineTarget,
      { kind: "primer" },
      "cold-start default must be the narrative Home (`P-WOS-28` / `D009`)",
    );

    const statusCalls: any[] = [];
    const catchUpCalls: any[] = [];

    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          statusCalls.push(req.params);
          return Response.json({ ok: true, id: req.id, result: MOCK_STATUS });
        }
        if (req.method === "telemetry.catchUp") {
          catchUpCalls.push(req.params);
          return Response.json({ ok: true, id: req.id, result: MOCK_CATCH_UP });
        }
        if (req.method === "nodes.get") {
          const node =
            req.params.nodeId === "D005-calm-two-mode-spine-and-inline-review"
              ? MOCK_D005_WIKI_NODE
              : MOCK_SPEC_WIKI_NODE;
          const payload: NodeGetResult = {
            node,
            digest: null,
            outboundEdges: [],
            inboundEdges: [],
            inboundWikilinks: [],
            governanceZone: "human-ratified",
          };
          return Response.json({ ok: true, id: req.id, result: payload });
        }
        if (req.method === "graph.impact") {
          return Response.json({ ok: true, id: req.id, result: MOCK_GRAPH_IMPACT });
        }
        if (req.method === "proposals.list") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspaceId: "wikiwiz",
              countsByStatus: { pending: 0, accepted: 0, rejected: 0, superseded: 0 },
              items: [],
            },
          });
        }
        throw new Error(`Unexpected method: ${req.method}`);
      },
    });

    let lastPanelSelection: string | null | undefined;
    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialStatus: MOCK_STATUS,
      initialCatalog: MOCK_CATALOG,
      layout: {
        selectPanel(panelId) {
          lastPanelSelection = panelId;
        },
      },
    });

    await mounted.flushEffects();
    assert.equal(statusCalls.length, 1);
    assert.equal(catchUpCalls.length, 1);

    // Zero legacy 4-tab strip and zero manual Refresh button in top stage header
    const header = mounted.find((el) => el.type === "header" && el.props.className === "ww-header");
    assert.ok(header);
    assert.equal("data-window-drag" in header.props, true);
    assert.equal(mounted.findByAttr("role", "tablist"), null);
    assert.equal(mounted.findByAttr("data-wikiweb-tab"), null);
    const headerButtons = mounted
      .findAll((el) => el.type === "button")
      .filter(
        (btn) =>
          mounted.textContent(btn).trim() === "Refresh" &&
          btn.props["data-action"] !== "refresh-inbox",
      );
    assert.equal(headerButtons.length, 0, "manual Refresh button must be retired from shell header");
    assert.ok(
      !mounted.textContent(header).includes("6f110ea"),
      "stage header must never leak raw git commit SHAs",
    );

    // Breadcrumb defaults to "Inbox" (`D010` rename) and unified InboxView (`D020`) is mounted
    const breadcrumb = mounted.findByAttr("data-stage-breadcrumb", "true");
    assert.ok(breadcrumb);
    assert.equal(mounted.textContent(breadcrumb), "Inbox");
    assert.ok(mounted.findByAttr("data-wikiweb-view", "inbox"));

    // `D009`: every chapter and topic folder starts closed behind a caret + item count
    assert.ok(mounted.findByAttr("data-spine-chapter", "decisions"));
    await expandAllSpineSections(mounted);

    // Dark-Cockpit spine: settled D005 row wears zero status badge; spec-sqlite-ddl-v1 wears 6px pending dot
    const spine = mounted.findByAttr("data-wikiwiz-spine", "true");
    assert.ok(spine);
    const d005SpineRow = mounted.findByAttr(
      "data-spine-doc",
      "D005-calm-two-mode-spine-and-inline-review",
    );
    assert.ok(d005SpineRow);
    assert.equal(d005SpineRow.props["data-settled-baseline"], "true");

    const specSpineRow = mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1");
    assert.ok(specSpineRow);
    const dotNodes = mounted.findAll((el) => el.props["data-spine-proposal-dot"] === "true");
    assert.equal(dotNodes.length, 1, "expected 6px proposal dot on pending spine document");

    // Narrow (<768px) mobile spine toggle opens and closes cleanly
    const spineShell = mounted.findByAttr("data-wikiwiz-spine-shell", "true");
    assert.equal(spineShell?.props["data-mobile-open"], "false");
    const mobileToggle = mounted.findByAttr("data-action", "toggle-mobile-spine");
    assert.ok(mobileToggle);
    mobileToggle.props.onClick();
    assert.equal(
      mounted.findByAttr("data-wikiwiz-spine-shell", "true")?.props["data-mobile-open"],
      "true",
    );

    // Clicking D005 in the spine closes mobile sheet, opens Read article with hideCatalogPane, and updates breadcrumb
    d005SpineRow.props.onClick();
    await mounted.flushEffects();
    assert.equal(
      mounted.findByAttr("data-wikiwiz-spine-shell", "true")?.props["data-mobile-open"],
      "false",
    );
    const updatedBreadcrumb = mounted.findByAttr("data-stage-breadcrumb", "true");
    assert.ok(updatedBreadcrumb);
    assert.match(mounted.textContent(updatedBreadcrumb), /Decisions\/D005: One Calm Place/);

    const atlasLayout = mounted.findByAttr("data-catalog", "hidden");
    assert.ok(atlasLayout, "AtlasView legacy left catalog column must be hidden behind WikiWizSpine");
    assert.match(
      mounted.textContent(mounted.findByAttr("data-wikiweb-view", "atlas")),
      /WikiWiz consolidates reading, inline proposal review, and causal flow/,
    );

    // Switch 2-stop segmented control from `Read` -> `System flow`
    const flowModeBtn = mounted.findByAttr("data-canvas-mode", "flow");
    assert.ok(flowModeBtn);
    flowModeBtn.props.onClick();
    await mounted.flushEffects();

    const flowStage = mounted.findByAttr("data-flow-stage", "true");
    assert.ok(flowStage, "System flow 4-column Bezier stage must render");
    assert.equal(
      flowStage.props["data-flow-active-node"],
      "D005-calm-two-mode-spine-and-inline-review",
      "System flow inherits the active document focus",
    );

    // Click `Read document` in System flow impact bar -> transitions back to `Read` mode
    const readDocBtn = mounted.findByAttr("data-action", "read-document");
    assert.ok(readDocBtn);
    readDocBtn.props.onClick();
    await mounted.flushEffects();
    assert.equal(
      mounted.findByAttr("data-canvas-mode", "read")?.props["aria-pressed"],
      true,
    );
    assert.ok(mounted.findByAttr("data-wikiweb-view", "atlas"));

    // Workspace switcher is visible and selects another workspace via workspace.status
    assert.ok(mounted.findByAttr("data-wikiweb-workspace-switcher", "true"));
    assert.equal(mounted.findByAttr("data-scope-mode", "workspace"), null);

    const wsSelect = mounted.findByAttr("data-wikiweb-workspace-select", "true");
    assert.ok(wsSelect);
    wsSelect.props.onClick();
    await mounted.flushEffects();
    const wsOption = mounted.findByAttr("data-workspace-option", MOCK_EXPLORE_WORKSPACE.workspacePath);
    assert.ok(wsOption);
    wsOption.props.onClick();
    await mounted.flushEffects();
    assert.equal(statusCalls.at(-1)?.workspacePath, MOCK_EXPLORE_WORKSPACE.workspacePath);

    // `D009` / `WOS-60`: the `Back to chat` button is retired from the stage toolbar
    assert.equal(mounted.findByAttr("data-action", "return-to-session"), null);
    assert.equal(lastPanelSelection, undefined);

    mounted.unmount();

    // `D022`: Standalone single-vault workspace still keeps the sidebar project switcher visible (`switcher_always_visible_for_single_project: true`)
    const soloRpc = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          return Response.json({ ok: true, id: req.id, result: MOCK_STANDALONE_STATUS });
        }
        if (req.method === "proposals.list") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspaceId: "wikiwiz",
              countsByStatus: { pending: 0, accepted: 0, rejected: 0, superseded: 0 },
              items: [],
            },
          });
        }
        return Response.json({
          ok: true,
          id: req.id,
          result: {
            ...MOCK_CATCH_UP,
            pendingProposals: [],
            pendingTargetNodeIds: [],
            blindSpotClusters: [],
            unresolvedMissCount: 0,
            attentionCount: 0,
          },
        });
      },
    });
    const soloMounted = mountTestComponent(WikiWebShell, {
      rpcClient: soloRpc,
      initialStatus: MOCK_STANDALONE_STATUS,
      initialCatalog: MOCK_CATALOG,
    });
    await soloMounted.flushEffects();
    assert.ok(
      soloMounted.findByAttr("data-wikiweb-workspace-switcher", "true"),
      "D022: workspace switcher stays visible even when only 1 local vault is active",
    );
    assert.equal(
      soloMounted.findByAttr("data-wikiweb-boundary-pill", "true"),
      null,
      "D021: private boundary pill stays hidden on lone workspace",
    );
    assert.equal(
      soloMounted.findByAttr("data-action", "return-to-session"),
      null,
      "the retired Back to chat button must never render",
    );
    soloMounted.unmount();
  });

  it("hands off Catch up & net-new proposals to inline diff hunks, morphs on ⌘↵ certify, and auto-refreshes on window focus", async () => {
    let statusFetchCount = 0;
    let catchUpFetchCount = 0;
    const reviewedIds: string[] = [];

    const prevWindow = (globalThis as any).window;
    const windowListeners = new Map<string, Set<(ev: any) => void>>();
    (globalThis as any).window = {
      addEventListener(type: string, fn: (ev: any) => void) {
        const set = windowListeners.get(type) ?? new Set();
        set.add(fn);
        windowListeners.set(type, set);
      },
      removeEventListener(type: string, fn: (ev: any) => void) {
        windowListeners.get(type)?.delete(fn);
      },
    };

    try {
      const rpcClient = createWikiWizRpcClient({
        fetchImpl: async (_input, init) => {
          const req = JSON.parse(String(init?.body));
          if (req.method === "workspace.status") {
            statusFetchCount += 1;
            return Response.json({ ok: true, id: req.id, result: MOCK_STATUS });
          }
          if (req.method === "telemetry.catchUp") {
            catchUpFetchCount += 1;
            const remaining = MOCK_CATCH_UP.pendingProposals.filter(
              (p) => !reviewedIds.includes(p.proposalId),
            );
            return Response.json({
              ok: true,
              id: req.id,
              result: {
                ...MOCK_CATCH_UP,
                pendingProposals: remaining,
                pendingTargetNodeIds: remaining.map((p) => p.targetNodeId),
                attentionCount: remaining.length + MOCK_CATCH_UP.blindSpotClusters.length,
              },
            });
          }
          if (req.method === "nodes.get") {
            if (req.params.nodeId === "spec-sqlite-ddl-v1") {
              const payload: NodeGetResult = {
                node: MOCK_SPEC_WIKI_NODE,
                digest: null,
                outboundEdges: [],
                inboundEdges: [],
                inboundWikilinks: [],
                governanceZone: "human-ratified",
              };
              return Response.json({ ok: true, id: req.id, result: payload });
            }
            return Response.json(
              {
                ok: false,
                id: req.id,
                error: { code: "NOT_FOUND", message: "Draft node not on main yet" },
              },
              { status: 404 },
            );
          }
          if (req.method === "proposals.list") {
            const targetId = req.params.targetNodeId;
            const items = MOCK_PROPOSAL_ITEMS.filter(
              (item) =>
                (targetId === undefined || item.proposal.targetNodeId === targetId) &&
                !reviewedIds.includes(item.proposal.proposalId),
            );
            return Response.json({
              ok: true,
              id: req.id,
              result: {
                workspaceId: "wikiwiz",
                countsByStatus: {
                  pending: items.length,
                  accepted: reviewedIds.length,
                  rejected: 0,
                  superseded: 0,
                },
                items,
              },
            });
          }
        if (req.method === "proposals.review") {
            reviewedIds.push(req.params.review.proposalId);
            const targetItem = MOCK_PROPOSAL_ITEMS.find(
              (i) => i.proposal.proposalId === req.params.review.proposalId,
            )!;
            const reviewRes: ProposalReviewResult = {
              proposal: {
                ...targetItem.proposal,
                status: "accepted",
                reviewedBy: req.params.review.reviewer,
                reviewedAt: "2026-11-30T16:00:00.000Z",
              },
              telemetryEvent: {
                reviewId: "rev-1",
                proposalId: targetItem.proposal.proposalId,
                targetNodeId: targetItem.proposal.targetNodeId,
                candidateNodeType: targetItem.proposal.candidateNodeType,
                operation: targetItem.proposal.operation,
                producerId: targetItem.proposal.producerId,
                producerModelTier: targetItem.proposal.modelTier,
                decision: "accept",
                reason: null,
                editDistanceChars: 0,
                reviewer: req.params.review.reviewer,
                createdAt: "2026-11-30T16:00:00.000Z",
              },
            };
            return Response.json({ ok: true, id: req.id, result: reviewRes });
          }
          throw new Error(`Unexpected RPC method: ${req.method}`);
        },
      });

      const mounted = mountTestComponent(WikiWebShell, {
        rpcClient,
        initialStatus: MOCK_STATUS,
        initialCatalog: MOCK_CATALOG,
      });

      await mounted.flushEffects();
      assert.equal(statusFetchCount, 1);
      assert.equal(catchUpFetchCount, 1);

      // 1. Clicking a dotted document in the spine (`spec-sqlite-ddl-v1`) opens the article with its inline diff hunk ready
      await expandAllSpineSections(mounted);
      const dottedSpineRow = mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1");
      assert.ok(dottedSpineRow, "expected dotted spine row for spec-sqlite-ddl-v1");
      dottedSpineRow.props.onClick();
      await mounted.flushEffects();
      assert.ok(mounted.findByAttr("data-atlas-inline-proposals", "true"));
      assert.ok(mounted.findByAttr("data-action", "inline-certify"));

      // `WOS-40`: the shell forwards a 2-arg `renderInlineProposals(node, sectionAnchorId)` so
      // `AtlasReaderPane` mounts a `##` section slot for the patch's resolved `sec-...` anchor.
      const sectionProposalSlot = mounted.findByAttr("data-atlas-inline-proposals", "section");
      assert.ok(
        sectionProposalSlot,
        "expected AtlasReaderPane to mount a section-anchored proposal slot",
      );
      assert.match(
        String(sectionProposalSlot.props["data-atlas-section-proposals"]),
        /^sec-/,
        "section slot must carry the resolved `sec-...` heading anchor",
      );
      const anchoredHunks = mounted.findAll(
        (el) =>
          typeof el.props["data-inline-section-anchor"] === "string" &&
          el.props["data-inline-section-anchor"].startsWith("sec-"),
      );
      assert.ok(
        anchoredHunks.length > 0,
        "inline hunks must receive the section anchor from the shell",
      );

      // `WOS-40`: the `Edit` slot must render the `WOS-38` visual `<WysiwygBodyEditor />`,
      // never the legacy raw-Markdown `<textarea>`.
      const inlineEditBtn = mounted.findByAttr("data-action", "inline-edit");
      assert.ok(inlineEditBtn, "expected inline hunk `Edit` action");
      inlineEditBtn.props.onClick();
      await mounted.flushEffects();
      assert.ok(
        mounted.findByAttr("data-inline-edit-wysiwyg", "true"),
        "inline edit slot must mount the WYSIWYG body editor",
      );
      assert.equal(
        mounted.findByAttr("data-inline-edit-draft", "true"),
        null,
        "raw Markdown textarea must be retired once renderDraftEditor is wired",
      );
      mounted.findByAttr("data-action", "inline-cancel")?.props.onClick();
      await mounted.flushEffects();

      // Return to Inbox (`catchup`) and verify true pending spine badge (`2`) with `InboxView` mounted
      mounted.findByAttr("data-spine-target", "catchup")?.props.onClick();
      await mounted.flushEffects();
      const initialBadge = mounted.findByAttr("data-spine-catchup-badge", "true");
      assert.ok(initialBadge);
      assert.equal(mounted.textContent(initialBadge), "2");
      assert.ok(mounted.findByAttr("data-wikiweb-view", "inbox"));
      assert.equal(mounted.findByAttr("data-catchup-action", "mark-all-read"), null);
      assert.equal(mounted.findByAttr("data-catchup-state", "caught-up"), null);

      const reviewBtn = mounted.find(
        (el) =>
          el.props["data-action"] === "open-in-doc" &&
          el.props["data-proposal-id"] === "prop-spec-1",
      );
      assert.ok(reviewBtn, "expected Open in doc button for prop-spec-1 in InboxView");
      reviewBtn.props.onClick();
      await mounted.flushEffects();

      // Verifies article opens in Read mode with InlineDocumentProposals word-level diff hunk
      const inlineSlot = mounted.findByAttr("data-atlas-inline-proposals", "true");
      assert.ok(inlineSlot);
      // A multi-word rewrite renders as clean proposed prose, never ransom-note word salad (WOS-47).
      assert.equal(mounted.findByAttr("data-inline-word", "removed"), null);
      assert.equal(mounted.findByAttr("data-inline-word", "added"), null);
      const proposedProse = mounted.findByAttr("data-inline-proposed-prose", "true");
      assert.ok(proposedProse, "expected clean rendered proposed prose");
      assert.match(mounted.textContent(proposedProse), /deterministic local SQLite indexes/);

      // 2. Certify change in place -> morphs to `✓ Certified in place · Undo ⌘Z` and auto-syncs Catch up
      const certifyBtn = mounted.findByAttr("data-action", "inline-certify");
      assert.ok(certifyBtn);
      certifyBtn.props.onClick();
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      await mounted.flushEffects();

      assert.deepEqual(reviewedIds, ["prop-spec-1"]);
      const confirmedBanner = mounted.findByAttr("data-inline-certified", "true");
      assert.ok(confirmedBanner, "expected inline hunk to morph into ✓ Approved");
      assert.match(mounted.textContent(confirmedBanner), /Approved/);
      assert.ok(mounted.findByAttr("data-action", "inline-undo"));
      assert.equal(statusFetchCount, 2, "post-certification must auto-refresh workspace.status");
      assert.equal(catchUpFetchCount, 2, "post-certification must auto-refresh telemetry.catchUp");

      // Spine 6px dot on `spec-sqlite-ddl-v1` clears immediately after certification, and Inbox badge decrements to 1
      assert.equal(mounted.findByAttr("data-spine-proposal-dot", "true"), null);
      const decrementedBadge = mounted.findByAttr("data-spine-catchup-badge", "true");
      assert.ok(decrementedBadge);
      assert.equal(mounted.textContent(decrementedBadge), "1");

      // 3. Navigate back to Inbox and open net-new `create-node` proposal (`prop-new-2`)
      const catchUpNavBtn = mounted.findByAttr("data-spine-target", "catchup");
      assert.ok(catchUpNavBtn);
      catchUpNavBtn.props.onClick();
      await mounted.flushEffects();

      const reviewNewDraftBtn = mounted.find(
        (el) =>
          el.props["data-action"] === "open-in-doc" &&
          el.props["data-proposal-id"] === "prop-new-2",
      );
      assert.ok(reviewNewDraftBtn);
      reviewNewDraftBtn.props.onClick();
      await mounted.flushEffects();

      const draftPreview = mounted.findByAttr(
        "data-atlas-draft-preview",
        "landmine-window-focus-sync",
      );
      assert.ok(draftPreview, "net-new create-node proposal must open directly inside AtlasReaderPane");
      assert.match(mounted.textContent(draftPreview), /Approve doc/);
      assert.match(mounted.textContent(draftPreview), /auto-syncing on focus/);

      // 4. Simulate window `focus` event -> auto-refreshes `workspace.status` + `telemetry.catchUp`
      for (const listener of windowListeners.get("focus") ?? []) {
        listener({});
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      await mounted.flushEffects();
      assert.equal(statusFetchCount, 3, "window focus must quietly refresh workspace.status");
      assert.equal(catchUpFetchCount, 3, "window focus must quietly refresh telemetry.catchUp");

      // 5. Return to Catch up -> retired `Blind spots` and blank `Draft spec` controls remain absent (`D007`, `WOS-48`)
      mounted.findByAttr("data-spine-target", "catchup")?.props.onClick();
      await mounted.flushEffects();
      assert.equal(mounted.findByAttr("data-spine-group", "blind-spots"), null);
      assert.equal(mounted.findByAttr("data-catchup-section", "blind-spots"), null);
      assert.equal(mounted.findByAttr("data-catchup-action", "draft-spec"), null);

      mounted.unmount();
    } finally {
      (globalThis as any).window = prevWindow;
    }
  });

  it("enforces shell source purity, en/zh locale key parity, and zero em dashes in shell UI chrome", () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const dshShellSrcDir = path.resolve(__dirname, "../../../../src/client/shell");
    const uiShellSrcDir = path.resolve(__dirname, "../../../../../ui/src/shell");
    const dshFiles = fs
      .readdirSync(dshShellSrcDir)
      .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
      .map((name) => ({ label: `dsh-plugin/shell/${name}`, fullPath: path.join(dshShellSrcDir, name) }));
    const uiFiles = fs
      .readdirSync(uiShellSrcDir)
      .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
      .map((name) => ({ label: `ui/shell/${name}`, fullPath: path.join(uiShellSrcDir, name) }));
    assert.ok(uiFiles.some((entry) => entry.label.endsWith("WikiWebShell.tsx")));
    assert.ok(dshFiles.some((entry) => entry.label.endsWith("WikiWizSidebarIcon.tsx")));

    for (const entry of [...dshFiles, ...uiFiles]) {
      const source = fs.readFileSync(entry.fullPath, "utf8");
      assert.ok(
        !source.includes("@deepseek-ai/dsh-client-ui-primitives"),
        `${entry.label} must never import DSH UI primitives`,
      );
      assert.ok(
        !/from\s+["']node:/.test(source),
        `${entry.label} must never import Node built-ins in browser shell code`,
      );
      assert.ok(
        !source.includes("dangerouslySetInnerHTML"),
        `${entry.label} must never use dangerouslySetInnerHTML`,
      );
    }

    const enKeys = Object.keys(enMessages).sort();
    const zhKeys = Object.keys(zhMessages).sort();
    assert.deepEqual(enKeys, zhKeys, "enMessages and zhMessages must maintain 100% key parity");

    for (const key of enKeys) {
      const enVal = enMessages[key];
      const zhVal = zhMessages[key];
      if (typeof enVal === "string") {
        assert.ok(
          !enVal.includes("\u2014"),
          `enMessages.${key} must not contain em dashes in UI chrome`,
        );
      }
      if (typeof zhVal === "string") {
        assert.ok(
          !zhVal.includes("\u2014"),
          `zhMessages.${key} must not contain em dashes in UI chrome`,
        );
      }
    }
  });

  it("wires conflict-free `/` + `Mod+Shift+K` search shortcuts to CmdkPalette and retires the Agent view drawer", async () => {
    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          return Response.json({ ok: true, id: req.id, result: MOCK_STATUS });
        }
        if (req.method === "telemetry.catchUp") {
          return Response.json({ ok: true, id: req.id, result: MOCK_CATCH_UP });
        }
        if (req.method === "nodes.get") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              node: MOCK_D005_WIKI_NODE,
              digest: null,
              outboundEdges: [],
              inboundEdges: [],
              inboundWikilinks: [],
              governanceZone: "human-ratified",
            } satisfies NodeGetResult,
          });
        }
        if (req.method === "proposals.list") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspaceId: "wikiwiz",
              countsByStatus: { pending: 0, accepted: 0, rejected: 0, superseded: 0 },
              items: [],
            },
          });
        }
        if (req.method === "context.compile") {
          return Response.json({ ok: true, id: req.id, result: MOCK_COMPILE_RESULT });
        }
        throw new Error(`Unexpected RPC method: ${req.method}`);
      },
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialStatus: MOCK_STATUS,
      initialCatalog: MOCK_CATALOG,
    });
    await mounted.flushEffects();

    // Zero pixels at rest for ⌘K palette
    assert.equal(mounted.findByAttr("data-cmdk-dialog", "true"), null);

    // 1. Spine search pill opens CmdkPalette
    const spineCmdkBtn = mounted.findByAttr("data-spine-action", "open-cmdk");
    assert.ok(spineCmdkBtn);
    spineCmdkBtn.props.onClick();
    await mounted.flushEffects();
    assert.ok(mounted.findByAttr("data-cmdk-dialog", "true"));

    // 2. `/` toggles CmdkPalette closed, and `Mod+Shift+K` toggles it open again
    const shellRoot = mounted.findByAttr("data-wikiwiz-shell", "true");
    assert.ok(shellRoot);
    shellRoot.props.onKeyDown({
      key: "/",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault() {},
    });
    assert.equal(mounted.findByAttr("data-cmdk-dialog", "true"), null);

    shellRoot.props.onKeyDown({
      key: "K",
      metaKey: false,
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      preventDefault() {},
    });
    await mounted.flushEffects();
    assert.ok(mounted.findByAttr("data-cmdk-dialog", "true"));

    // 3. The retired `Cmd+K` binding must never open the palette (`P-WOS-29`)
    shellRoot.props.onKeyDown({
      key: "k",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault() {},
    });
    await mounted.flushEffects();
    assert.ok(
      mounted.findByAttr("data-cmdk-dialog", "true"),
      "plain Cmd+K must be inert and leave the open palette untouched",
    );

    // 4. `/` typed inside an editable element must insert a literal slash, not open search
    const editable = { tagName: "TEXTAREA", isContentEditable: false };
    assert.equal(isEditableShortcutTarget(editable), true);
    const inputTarget = { tagName: "input" };
    assert.equal(isEditableShortcutTarget(inputTarget), true);
    assert.equal(isEditableShortcutTarget({ tagName: "DIV", isContentEditable: true }), true);
    assert.equal(isEditableShortcutTarget({ tagName: "DIV" }), false);
    assert.equal(isEditableShortcutTarget(null), false);

    // Selecting a document inside CmdkPalette closes palette and opens that document in Read mode.
    // `D009`: document rows surface only after the reader types a query.
    const cmdkInput = mounted.findByAttr("data-cmdk-input", "true");
    assert.ok(cmdkInput);
    cmdkInput.props.onChange({ currentTarget: { value: "two mode" } });
    await mounted.flushEffects();
    const d005CmdkRow = mounted.findByAttr(
      "data-cmdk-row-id",
      "doc:D005-calm-two-mode-spine-and-inline-review",
    );
    assert.ok(d005CmdkRow);
    d005CmdkRow.props.onClick();
    await mounted.flushEffects();
    assert.equal(mounted.findByAttr("data-cmdk-dialog", "true"), null);
    assert.ok(mounted.findByAttr("data-wikiweb-view", "atlas"));

    // 5. `D009` / `WOS-60`: the `Agent view` button and its 120-cell slide-over drawer are retired
    assert.equal(
      mounted.findByAttr("data-atlas-action", "open-lens"),
      null,
      "the reader must not offer the retired Agent view action",
    );
    assert.equal(mounted.findByAttr("data-wikiweb-drawer", "lens"), null);
    assert.equal(mounted.findByAttr("data-agent-cell", "0"), null);
    assert.equal(mounted.findByAttr("data-action", "close-agent-inspector"), null);
    assert.ok(
      mounted.findByAttr("data-wikiweb-view", "atlas"),
      "the Read article stays mounted now that no drawer can cover it",
    );

    mounted.unmount();
  });

  it("supports zh locale rendering, graceful UNIMPLEMENTED banner, and Sprint 2 sessionStorage persistence", async () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    writePersistedShellState(
      {
        activeView: "lineage",
        scopeMode: "workspace",
        workspacePath: "/tmp/ws",
        selectedNodeId: "D005-calm-two-mode-spine-and-inline-review",
        selectedProposalId: null,
        focalNodeId: "D005-calm-two-mode-spine-and-inline-review",
        lensScopes: ["domain:ui-architecture"],
        agentInspectorOpen: true,
        canvasMode: "flow",
        spineTarget: { kind: "doc", nodeId: "D005-calm-two-mode-spine-and-inline-review" },
        catchUpReadAtIso: "2026-11-30T16:30:00.000Z",
        spineWidthPx: 360,
        expandedChapterIds: ["decisions"],
        expandedTopicIds: ["topic:storage", "topic:ui"],
      },
      fakeStorage,
    );
    const restored = readPersistedShellState(fakeStorage);
    assert.equal(restored.canvasMode, "flow");
    assert.deepEqual(restored.spineTarget, {
      kind: "doc",
      nodeId: "D005-calm-two-mode-spine-and-inline-review",
    });
    assert.equal(restored.catchUpReadAtIso, "2026-11-30T16:30:00.000Z");
    // Legacy persisted "workspace" normalizes to "unified-wizos" under D021 so cross-vault search stays enabled.
    assert.equal(restored.scopeMode, "unified-wizos");
    assert.equal(restored.focalNodeId, "D005-calm-two-mode-spine-and-inline-review");
    assert.deepEqual(restored.lensScopes, ["domain:ui-architecture"]);
    assert.equal(restored.agentInspectorOpen, true);
    assert.equal(restored.spineWidthPx, 360, "resized spine width must survive HMR remounts");
    assert.deepEqual(restored.expandedChapterIds, ["decisions"]);
    assert.deepEqual(restored.expandedTopicIds, ["topic:storage", "topic:ui"]);
    assert.ok(store.has(WIKIWEB_SHELL_STORAGE_KEY));
    assert.equal(hasPersistedSpineTarget(fakeStorage), true);

    // Legacy activeView overrides derive Sprint 2 canvasMode + spineTarget cleanly
    const migrated = resolveInitialShellState(DEFAULT_SHELL_STATE, {
      activeView: "atlas",
      selectedNodeId: "spec-sqlite-ddl-v1",
    });
    assert.equal(migrated.canvasMode, "read");
    assert.deepEqual(migrated.spineTarget, { kind: "doc", nodeId: "spec-sqlite-ddl-v1" });

    const stubRpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        return Response.json(
          {
            ok: false,
            id: req.id,
            error: {
              code: "UNIMPLEMENTED",
              message: "Awaiting runtime activation",
            },
          },
          { status: 501 },
        );
      },
    });

    const mountedZh = mountTestComponent(WikiWebShell, {
      rpcClient: stubRpcClient,
      useLocale: () => "zh" as any,
      t: (key) => String(zhMessages[key] ?? key),
      layout: {
        selectPanel() {},
      },
    });

    await mountedZh.flushEffects();
    const banner = mountedZh.findByAttr("data-wikiweb-status-banner", "true");
    assert.ok(banner);
    assert.equal(mountedZh.textContent(banner), zhMessages.statusHostPendingEngine);

    // Verify zh chrome labels on the breadcrumb and the 2-mode switch.
    // The stub Host never yields catch-up data, so `unreadCatchUpCount === 0` and cold start
    // lands on the narrative Home (`P-WOS-28` / `D009`).
    assert.equal(
      mountedZh.textContent(mountedZh.findByAttr("data-stage-breadcrumb", "true")),
      zhMessages.breadcrumbPrimer,
    );
    assert.equal(
      mountedZh.textContent(mountedZh.findByAttr("data-canvas-mode", "read")),
      zhMessages.modeRead,
    );
    assert.equal(
      mountedZh.textContent(mountedZh.findByAttr("data-canvas-mode", "flow")),
      zhMessages.modeSystemFlow,
    );
    assert.equal(
      mountedZh.textContent(mountedZh.findByAttr("data-spine-target", "primer")),
      "主页",
      "zh locale localizes the spine Home row",
    );
    assert.match(
      mountedZh.textContent(mountedZh.findByAttr("data-spine-target", "catchup")),
      /收件箱/,
      "zh locale localizes the spine Inbox row",
    );
    assert.match(
      mountedZh.textContent(mountedZh.findByAttr("data-spine-action", "open-cmdk")),
      /搜索或提问/,
      "zh locale localizes the spine search pill",
    );
    assert.equal(mountedZh.findByAttr("data-action", "return-to-session"), null);

    mountedZh.unmount();
  });

  it("enforces document-relative RPC URLs, prefers globalThis.__DSH_TRANSPORT__.fetch, and wires Sprint 2 RPC helpers", async () => {
    assert.throws(
      () => createWikiWizRpcClient({ endpoint: "/api/wikiwiz/rpc" }),
      /must be document-relative/,
    );

    const prevTransport = (globalThis as any).__DSH_TRANSPORT__;
    const seenMethods: string[] = [];
    const seenUrls: string[] = [];
    try {
      (globalThis as any).__DSH_TRANSPORT__ = {
        fetch: async (url: string, init?: RequestInit) => {
          seenUrls.push(url);
          const body = JSON.parse(String(init?.body));
          seenMethods.push(body.method);
          if (body.method === "nodes.get") {
            return Response.json(
              {
                ok: false,
                id: body.id,
                error: { code: "NOT_FOUND", message: "Node missing" },
              },
              { status: 404 },
            );
          }
          if (body.method === "telemetry.catchUp") {
            return Response.json({ ok: true, id: body.id, result: MOCK_CATCH_UP });
          }
          return Response.json({
            ok: true,
            id: body.id,
            result: MOCK_STATUS,
          });
        },
      };

      const client = createWikiWizRpcClient();
      const status = await client.workspaceStatus();
      assert.equal(status.currentWorkspace.workspaceId, "wikiwiz");
      const catchUp = await client.catchUp?.();
      assert.equal(catchUp?.attentionCount, 3);
      assert.deepEqual(seenUrls, ["api/wikiwiz/rpc", "api/wikiwiz/rpc"]);
      assert.deepEqual(seenMethods, ["workspace.status", "telemetry.catchUp"]);

      await assert.rejects(
        () => client.getNode({ nodeId: "missing-id" }),
        (err: unknown) =>
          err instanceof WikiWizRpcClientError &&
          err.code === "NOT_FOUND" &&
          err.status === 404,
      );
    } finally {
      (globalThis as any).__DSH_TRANSPORT__ = prevTransport;
    }
  });

  it("declares the audited conflict-free wikiwiz.openSearch shortcut command", () => {
    const command = createWikiwizSearchShortcutCommand({ label: () => "Search WikiWiz" });

    assert.equal(command.id, WIKIWIZ_SEARCH_SHORTCUT_COMMAND_ID);
    assert.equal(command.id, "wikiwiz.openSearch");
    assert.match(
      command.id,
      /^[a-z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/u,
      "command id must satisfy the dsh-client-shortcuts id grammar",
    );
    assert.deepEqual([...command.regions], ["page"], "search must never steal editable regions");
    assert.deepEqual([...command.modals], []);
    assert.equal(command.label(), "Search WikiWiz");
    assert.deepEqual(command.defaults, WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS);

    // `web:linux` must stay unbound: the platform only admits Mod+Slash / Mod+Shift+Comma /
    // Mod+Shift+Period and throws on a Mod+Shift+K default.
    assert.equal(
      (command.defaults as Record<string, unknown>)["web:linux"],
      undefined,
      "web:linux must never declare Mod+Shift+K",
    );
    for (const profile of [
      "desktop:macos",
      "desktop:windows",
      "desktop:linux",
      "web:macos",
      "web:windows",
    ] as const) {
      assert.deepEqual(
        command.defaults[profile],
        { code: "KeyK", modifiers: ["primary", "shift"] },
        `expected Mod+Shift+K on ${profile}`,
      );
    }

    const opened: Array<string | undefined> = [];
    const baselineListeners = searchOpenListenerCount();

    // No mounted shell -> the keystroke falls through to DSH
    if (baselineListeners === 0) {
      assert.equal(
        command.resolve({ region: "page", modal: null, target: null }).status,
        "pass",
      );
    }

    const unsubscribe = subscribeSearchOpenRequest((query) => opened.push(query));
    assert.equal(searchOpenListenerCount(), baselineListeners + 1);

    const pageResolution = command.resolve({ region: "page", modal: null, target: null });
    assert.equal(pageResolution.status, "handled");
    if (pageResolution.status === "handled") {
      pageResolution.run();
    }
    assert.deepEqual(opened, [undefined], "handled resolution must open the palette");

    assert.equal(requestOpenSearch("invariants"), true);
    assert.deepEqual(opened, [undefined, "invariants"]);

    assert.equal(
      command.resolve({ region: "editable", modal: null, target: null }).status,
      "blocked",
      "typing in the WYSIWYG editor must never trigger search",
    );
    assert.equal(
      command.resolve({ region: "page", modal: "cmdk", target: null }).status,
      "blocked",
      "an open modal owns the keystroke",
    );

    unsubscribe();
    assert.equal(searchOpenListenerCount(), baselineListeners);

    // Optional service guard: absent `ctx.shortcuts` is a calm no-op, never a throw
    const noShortcuts: Parameters<typeof registerWikiwizSearchShortcut>[0] = {
      effect: (setup: () => () => void) => setup(),
    };
    assert.equal(registerWikiwizSearchShortcut(noShortcuts), null);

    let registered: unknown = null;
    let disposed = false;
    const withShortcuts: Parameters<typeof registerWikiwizSearchShortcut>[0] = {
      effect: (setup: () => () => void) => setup(),
      shortcuts: {
        runtime: "web",
        platform: "macos",
        register(candidate) {
          registered = candidate;
          return () => {
            disposed = true;
          };
        },
      },
    };
    const disposer = registerWikiwizSearchShortcut(withShortcuts, {
      label: () => "Search WikiWiz",
    });
    assert.ok(disposer);
    assert.equal((registered as { id: string }).id, WIKIWIZ_SEARCH_SHORTCUT_COMMAND_ID);
    disposer();
    assert.equal(disposed, true);
  });

  it("cold-starts on the narrative Home when nothing is unread and honours persisted spine targets", async () => {
    // Pure cold-start rule (`P-WOS-28`)
    assert.deepEqual(
      resolveColdStartSpineTarget({ hasPersistedTarget: false, unreadCatchUpCount: 0 }),
      { kind: "primer" },
    );
    assert.deepEqual(
      resolveColdStartSpineTarget({ hasPersistedTarget: false, unreadCatchUpCount: 4 }),
      { kind: "catchup" },
    );
    assert.deepEqual(
      resolveColdStartSpineTarget({ hasPersistedTarget: true, unreadCatchUpCount: 4 }),
      { kind: "primer" },
      "a persisted target suppresses the first-run catch-up jump",
    );

    const zeroUnread = (): TelemetryCatchUpResult => ({
      ...MOCK_CATCH_UP,
      pendingProposals: [],
      pendingTargetNodeIds: [],
      blindSpotClusters: [],
      unresolvedMissCount: 0,
      attentionCount: 0,
    });

    const zeroUnreadRpc = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          return Response.json({ ok: true, id: req.id, result: MOCK_STANDALONE_STATUS });
        }
        if (req.method === "telemetry.catchUp") {
          return Response.json({ ok: true, id: req.id, result: zeroUnread() });
        }
        if (req.method === "nodes.get") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              node: MOCK_D005_WIKI_NODE,
              digest: null,
              outboundEdges: [],
              inboundEdges: [],
              inboundWikilinks: [],
              governanceZone: "human-ratified",
            } satisfies NodeGetResult,
          });
        }
        return Response.json({
          ok: true,
          id: req.id,
          result: {
            workspaceId: "wikiwiz",
            countsByStatus: { pending: 0, accepted: 0, rejected: 0, superseded: 0 },
            items: [],
          },
        });
      },
    });

    const freshBoot = mountTestComponent(WikiWebShell, {
      rpcClient: zeroUnreadRpc,
      initialStatus: MOCK_STANDALONE_STATUS,
      initialCatalog: MOCK_CATALOG,
    });
    await freshBoot.flushEffects();

    assert.ok(
      freshBoot.findByAttr("data-home-view", "true"),
      "fresh boot with zero unread must land on the narrative Home",
    );
    assert.equal(freshBoot.findByAttr("data-wikiweb-view", "inbox"), null);
    assert.equal(
      freshBoot.textContent(freshBoot.findByAttr("data-stage-breadcrumb", "true")),
      enMessages.breadcrumbPrimer,
    );
    assert.equal(enMessages.breadcrumbPrimer, "Home");
    // The retired `Start here` primer sections never render.
    for (const sectionId of [
      "what-this-project-is",
      "key-architectural-choices",
      "reading-paths-by-goal",
      "live-status",
    ]) {
      assert.equal(
        freshBoot.findByAttr("data-primer-section", sectionId),
        null,
        `retired primer section ${sectionId} must not render`,
      );
    }
    // The Home stage keeps its direct WYSIWYG edit handoff.
    assert.ok(freshBoot.findByAttr("data-home-action", "edit"));

    // The spine's `Inbox` row navigates to InboxView
    const homeCatchUp = freshBoot.findByAttr("data-spine-target", "catchup");
    assert.ok(homeCatchUp, "spine must expose the Inbox target alongside Home");
    homeCatchUp.props.onClick();
    await freshBoot.flushEffects();
    assert.ok(freshBoot.findByAttr("data-wikiweb-view", "inbox"));
    assert.equal(freshBoot.findByAttr("data-home-view", "true"), null);

    // Returning to `Home` from the spine re-mounts the narrative Home
    freshBoot.findByAttr("data-spine-target", "primer")?.props.onClick();
    await freshBoot.flushEffects();
    assert.ok(freshBoot.findByAttr("data-home-view", "true"));
    freshBoot.unmount();

    // A caller-supplied `initialState.spineTarget` is never overridden by cold-start routing
    const pinned = mountTestComponent(WikiWebShell, {
      rpcClient: zeroUnreadRpc,
      initialStatus: MOCK_STANDALONE_STATUS,
      initialCatalog: MOCK_CATALOG,
      initialState: { spineTarget: { kind: "catchup" } },
    });
    await pinned.flushEffects();
    assert.ok(
      pinned.findByAttr("data-wikiweb-view", "inbox"),
      "explicit initialState.spineTarget must win over cold-start routing",
    );
    assert.equal(pinned.findByAttr("data-home-view", "true"), null);
    pinned.unmount();
  });

  it("keeps an uninitialized folder calm and completes guided onboarding into Inbox (`D011`, `WOS-76`)", async () => {
    const ONBOARDED_HOME_NODE = {
      id: "home",
      type: "playbook",
      status: "active-truth",
      owners: ["john"],
      scopes: [],
      invariants: {},
      links: {},
      title: "Home",
      body: "# Home\n\nAcme Payments settles card payments.\n",
      rawMarkdown: "# Home\n\nAcme Payments settles card payments.\n",
      wikilinks: [],
      provenance: {
        workspaceId: "acme-payments",
        vaultRole: "product-workspace",
        inherited: false,
        sourceRef: "refs/heads/main",
        commitSha: null,
        blobSha: null,
        contentSha256: "",
        relativePath: "wiki/home.md",
      },
    } as unknown as WikiNode;

    const uninitSummary = createUninitializedWorkspaceSummary({
      workspacePath: "/Users/test/acme-payments",
    });
    let initialized = false;
    const runCalls: Array<Record<string, unknown>> = [];

    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          const summary = initialized
            ? { ...uninitSummary, name: "Acme Payments", nodeCount: 5 }
            : uninitSummary;
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              activeScopeMode: "workspace",
              currentWorkspace: summary,
              availableWorkspaces: [summary],
              initialized,
            } satisfies WorkspaceStatusResult,
          });
        }
        if (req.method === "telemetry.catchUp") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              ...MOCK_CATCH_UP,
              pendingProposals: [],
              pendingTargetNodeIds: [],
              blindSpotClusters: [],
              unresolvedMissCount: 0,
              attentionCount: 0,
            } satisfies TelemetryCatchUpResult,
          });
        }
        if (req.method === "nodes.list") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspaceId: "acme-payments",
              items: initialized ? MOCK_CATALOG : [],
            },
          });
        }
        if (req.method === "onboarding.preview") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspacePath: "/Users/test/acme-payments",
              projectName: "Acme Payments",
              alreadyInitialized: false,
              sources: [
                {
                  relativePath: "README.md",
                  kind: "readme",
                  byteLength: 1024,
                  summary: "Payment settlement service.",
                },
                {
                  relativePath: "package.json",
                  kind: "manifest",
                  byteLength: 512,
                  summary: "Node package manifest.",
                },
              ],
              recentCommitSubjects: ["Add idempotency key validation"],
              totalScannedBytes: 1536,
              aiSettings: {
                autoCaptureEnabled: true,
                backgroundModel: null,
                defaultModel: { provider: "deepseek", model: "deepseek-chat" },
                effectiveModel: { provider: "deepseek", model: "deepseek-chat" },
                availableModels: [
                  {
                    provider: "deepseek",
                    providerName: "DeepSeek",
                    model: "deepseek-chat",
                    modelName: "DeepSeek Chat",
                  },
                ],
                persistenceMode: "memory",
              },
            },
          });
        }
        if (req.method === "onboarding.run" || req.method === "onboarding.initialize") {
          runCalls.push(req.params);
          initialized = true;
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              initialized: true,
              mode: "starter-pack",
              createdConfigPath: ".wikiwiz/config.yaml",
              stagedProposals: [
                {
                  proposalId: "prop-onboarding-home",
                  operation: "create-node",
                  targetNodeId: "home",
                  targetTitle: "Acme Payments settles card payments",
                  targetNodeExists: false,
                  supersedesNodeId: null,
                  candidateNodeType: "playbook",
                  candidateEpistemicStatus: "active-truth",
                  targetRelativePath: "wiki/home.md",
                  rationale: "Starter pack staged from the brownfield project scan.",
                  producerId: "project-onboarding",
                  modelTier: "economy",
                  confidence: 0.7,
                  scopes: ["domain:context-management"],
                  provenanceRefs: [],
                  createdAt: "2026-12-08T00:00:00.000Z",
                  updatedAt: "2026-12-08T00:00:00.000Z",
                },
              ],
              usedLlm: true,
            },
          });
        }
        if (req.method === "nodes.get") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              node: ONBOARDED_HOME_NODE,
              digest: null,
              outboundEdges: [],
              inboundEdges: [],
              inboundWikilinks: [],
              governanceZone: null,
            } satisfies NodeGetResult,
          });
        }
        return Response.json({
          ok: true,
          id: req.id,
          result: {
            workspaceId: "acme-payments",
            countsByStatus: { pending: 0, accepted: 0, rejected: 0, superseded: 0 },
            items: [],
          },
        });
      },
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialState: { spineTarget: { kind: "primer" } },
    });
    await mounted.flushEffects();
    await mounted.flushEffects();

    // Calm uninitialized state: Home selected, zero document rows, zero error banner (`D011`).
    assert.ok(mounted.findByAttr("data-home-view", "true"));
    assert.ok(mounted.findByAttr("data-home-onboarding", "true"));
    assert.equal(
      mounted.findByAttr("data-wikiweb-status-banner", "true"),
      null,
      "an uninitialized folder must not raise a red status banner",
    );
    assert.equal(
      mounted.findAll((el) => "data-spine-doc" in el.props).length,
      0,
      "an uninitialized folder shows zero documents in the spine",
    );
    const primerTarget = mounted.findByAttr("data-spine-target", "primer");
    assert.ok(primerTarget);
    assert.equal(primerTarget.props["aria-current"], "page");

    // Advance from Step 1 (Name & storage) to Step 2 (Starter docs).
    const continueBtn = mounted.findByAttr("data-home-onboarding-action", "continue-step-2");
    assert.ok(continueBtn);
    continueBtn.props.onClick();
    await mounted.flushEffects();

    // One click stages the starter pack, refreshes shell state, and lands on the Inbox review.
    const starter = mounted.findByAttr("data-home-onboarding-action", "starter-pack");
    assert.ok(starter);
    starter.props.onClick();
    for (let pass = 0; pass < 4; pass += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await mounted.flushEffects();
    }

    assert.deepEqual(runCalls, [
      {
        mode: "starter-pack",
        storageMode: "managed-separate",
        projectName: "Acme Payments",
        starterModelId: "deepseek-chat",
        planning: { mode: "knowledge-only", adapter: "none" },
      },
    ]);
    assert.ok(
      mounted.findByAttr("data-wikiweb-view", "inbox"),
      "staged starter documents must land the owner in InboxView",
    );
    assert.equal(mounted.findByAttr("data-home-onboarding", "true"), null);
    assert.equal(mounted.findByAttr("data-home-view", "true"), null);
    mounted.unmount();
  });

  it("completes the zero-token empty-vault branch back on the initialized Home (`D011`, `WOS-76`)", async () => {
    const ONBOARDED_HOME_NODE = {
      id: "home",
      type: "playbook",
      status: "active-truth",
      owners: ["john"],
      scopes: [],
      invariants: {},
      links: {},
      title: "Home",
      body: "# Home\n\nA brand new vault.\n",
      rawMarkdown: "# Home\n\nA brand new vault.\n",
      wikilinks: [],
      provenance: {
        workspaceId: "acme-payments",
        vaultRole: "product-workspace",
        inherited: false,
        sourceRef: "refs/heads/main",
        commitSha: null,
        blobSha: null,
        contentSha256: "",
        relativePath: "wiki/home.md",
      },
    } as unknown as WikiNode;

    const uninitSummary = createUninitializedWorkspaceSummary({
      workspacePath: "/Users/test/acme-payments",
    });
    let initialized = false;
    const runCalls: Array<Record<string, unknown>> = [];

    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          const summary = initialized
            ? { ...uninitSummary, name: "Acme Payments", nodeCount: 1 }
            : uninitSummary;
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              activeScopeMode: "workspace",
              currentWorkspace: summary,
              availableWorkspaces: [summary],
              initialized,
            } satisfies WorkspaceStatusResult,
          });
        }
        if (req.method === "telemetry.catchUp") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              ...MOCK_CATCH_UP,
              pendingProposals: [],
              pendingTargetNodeIds: [],
              blindSpotClusters: [],
              unresolvedMissCount: 0,
              attentionCount: 0,
            } satisfies TelemetryCatchUpResult,
          });
        }
        if (req.method === "nodes.list") {
          return Response.json({
            ok: true,
            id: req.id,
            result: { workspaceId: "acme-payments", items: [] },
          });
        }
        if (req.method === "onboarding.preview") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspacePath: "/Users/test/acme-payments",
              projectName: "Acme Payments",
              alreadyInitialized: false,
              sources: [],
              recentCommitSubjects: [],
              totalScannedBytes: 0,
              aiSettings: {
                autoCaptureEnabled: true,
                backgroundModel: null,
                defaultModel: null,
                effectiveModel: null,
                availableModels: [],
                persistenceMode: "memory",
              },
            },
          });
        }
        if (req.method === "onboarding.run" || req.method === "onboarding.initialize") {
          runCalls.push(req.params);
          initialized = true;
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              initialized: true,
              mode: "empty-vault",
              createdConfigPath: ".wikiwiz/config.yaml",
              stagedProposals: [],
              usedLlm: false,
            },
          });
        }
        if (req.method === "nodes.get") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              node: ONBOARDED_HOME_NODE,
              digest: null,
              outboundEdges: [],
              inboundEdges: [],
              inboundWikilinks: [],
              governanceZone: null,
            } satisfies NodeGetResult,
          });
        }
        return Response.json({
          ok: true,
          id: req.id,
          result: {
            workspaceId: "acme-payments",
            countsByStatus: { pending: 0, accepted: 0, rejected: 0, superseded: 0 },
            items: [],
          },
        });
      },
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialState: { spineTarget: { kind: "primer" } },
    });
    await mounted.flushEffects();
    await mounted.flushEffects();

    // With nothing discovered, explicit D018 storage cards render on Step 1; advance to Step 2 for offline notice.
    assert.ok(mounted.findByAttr("data-onboarding-storage-group", "true"));
    const continueBtn = mounted.findByAttr("data-home-onboarding-action", "continue-step-2");
    assert.ok(continueBtn);
    continueBtn.props.onClick();
    await mounted.flushEffects();
    const disclosure = mounted.findByAttr("data-home-onboarding-model", "offline");
    assert.ok(disclosure);

    const emptyVault = mounted.findByAttr("data-home-onboarding-action", "empty-vault");
    assert.ok(emptyVault);
    emptyVault.props.onClick();
    for (let pass = 0; pass < 4; pass += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await mounted.flushEffects();
    }

    assert.deepEqual(runCalls, [
      {
        mode: "empty-vault",
        storageMode: "managed-separate",
        projectName: "Acme Payments",
        planning: { mode: "knowledge-only", adapter: "none" },
      },
    ]);
    assert.ok(
      mounted.findByAttr("data-home-view", "true"),
      "the empty-vault branch returns to the initialized Home",
    );
    assert.ok(mounted.findByAttr("data-home-prose", "true"));
    assert.equal(mounted.findByAttr("data-home-onboarding", "true"), null);
    assert.equal(mounted.findByAttr("data-wikiwiz-catchup", "true"), null);
    mounted.unmount();
  });

  it("wires the Home stage's WYSIWYG edit handoff and 1-click home.bootstrap draft (`D009`, `WOS-60`)", async () => {
    const HOME_MARKDOWN = [
      "---",
      "id: home",
      "type: playbook",
      "status: active-truth",
      "owners: [john]",
      "scopes: [domain:wizos]",
      "---",
      "",
      "# Home",
      "",
      "## History",
      "",
      "A quiet origin story.",
      "",
    ].join("\n");
    const homeNode = {
      id: "home",
      type: "playbook",
      status: "active-truth",
      delivery: "shipped",
      navTitle: "Home",
      owners: ["john"],
      scopes: ["domain:wizos"],
      invariants: {},
      links: {},
      title: "Home",
      body: "# Home\n\n## History\n\nA quiet origin story.\n",
      rawMarkdown: HOME_MARKDOWN,
      wikilinks: [],
      provenance: {
        ref: "refs/heads/main",
        commitSha: "a".repeat(40),
        contentSha256: "b".repeat(64),
        workspaceId: "wikiwiz",
        inherited: false,
      },
    } as unknown as WikiNode;

    const DRAFT_MARKDOWN = HOME_MARKDOWN.replace(
      "A quiet origin story.",
      "Drafted from the knowledge base.",
    );
    const homeCatchUp: TelemetryCatchUpResult = {
      ...MOCK_CATCH_UP,
      pendingProposals: [],
      pendingTargetNodeIds: [],
      attentionCount: 0,
    };

    let homeBootstrapCalls = 0;
    let savedHomeCalls: Record<string, unknown>[] = [];
    let stagedHomeProposalId: string | null = null;
    let homeCertified = false;
    const makeHomeRpc = (homeExistsInitially: boolean) =>
      createWikiWizRpcClient({
        fetchImpl: async (_input, init) => {
          const req = JSON.parse(String(init?.body));
          if (req.method === "workspace.status") {
            return Response.json({ ok: true, id: req.id, result: MOCK_STANDALONE_STATUS });
          }
          if (req.method === "telemetry.catchUp") {
            const pending =
              stagedHomeProposalId && !homeCertified
                ? [
                    {
                      proposalId: stagedHomeProposalId,
                      operation: "create-node",
                      targetNodeId: "home",
                      targetNodeExists: false,
                      targetTitle: "Home",
                      candidateNodeType: "playbook",
                      candidateEpistemicStatus: "active-truth",
                      producerId: "atlas-editor",
                      modelTier: "human",
                      confidence: 1,
                      rationale: "Bootstrapped Home story",
                      scopes: ["domain:wizos"],
                      createdAt: "2026-12-04T19:00:00.000Z",
                      updatedAt: "2026-12-04T19:00:00.000Z",
                      baseFreshness: "fresh",
                    },
                  ]
                : [];
            return Response.json({
              ok: true,
              id: req.id,
              result: {
                ...homeCatchUp,
                pendingProposals: pending,
                pendingTargetNodeIds: pending.length > 0 ? ["home"] : [],
                attentionCount: pending.length,
              },
            });
          }
          if (req.method === "nodes.get") {
            const existsNow = homeExistsInitially || homeCertified;
            const payload: NodeGetResult = {
              node: req.params.nodeId === "home" && existsNow ? homeNode : null,
              digest: null,
              outboundEdges: [],
              inboundEdges: [],
              inboundWikilinks: [],
              governanceZone: "human-ratified",
            };
            return Response.json({ ok: true, id: req.id, result: payload });
          }
          if (req.method === "atlas.saveNode") {
            savedHomeCalls.push(req.params);
            stagedHomeProposalId = "prop-home-bootstrap-1";
            return Response.json({
              ok: true,
              id: req.id,
              result: {
                outcome: "staged-proposal",
                proposal: {
                  proposalId: stagedHomeProposalId,
                  status: "pending",
                  operation: req.params.operation,
                  targetNodeId: req.params.nodeId,
                  candidateNodeType: req.params.candidateNodeType,
                  candidateEpistemicStatus: req.params.candidateEpistemicStatus,
                  targetRelativePath: req.params.targetRelativePath,
                  proposedMarkdown: req.params.rawMarkdown,
                  rationale: req.params.rationale ?? "Bootstrapped Home",
                  producerId: "atlas-editor",
                  modelTier: "human",
                  confidence: 1,
                  scopes: req.params.scopes ?? ["domain:wizos"],
                  provenanceRefs: [],
                  structuredPatch: null,
                  baseContentSha256: null,
                  fingerprint: "fp-home-1",
                  createdAt: "2026-12-04T19:00:00.000Z",
                  updatedAt: "2026-12-04T19:00:00.000Z",
                  reviewedAt: null,
                  reviewerId: null,
                  reviewDecision: null,
                  rejectionReason: null,
                },
              },
            });
          }
          if (req.method === "proposals.list") {
            const items =
              stagedHomeProposalId && !homeCertified
                ? [
                    {
                      proposal: {
                        proposalId: stagedHomeProposalId,
                        status: "pending",
                        operation: "create-node",
                        targetNodeId: "home",
                        candidateNodeType: "playbook",
                        candidateEpistemicStatus: "active-truth",
                        targetRelativePath: "wiki/home.md",
                        proposedMarkdown: DRAFT_MARKDOWN,
                        rationale: "Bootstrapped Home story from 7 verified documents.",
                        producerId: "atlas-editor",
                        modelTier: "human",
                        confidence: 1,
                        scopes: ["domain:wizos"],
                        provenanceRefs: [],
                        structuredPatch: null,
                        baseContentSha256: null,
                        fingerprint: "fp-home-1",
                        createdAt: "2026-12-04T19:00:00.000Z",
                        updatedAt: "2026-12-04T19:00:00.000Z",
                        reviewedAt: null,
                        reviewerId: null,
                        reviewDecision: null,
                        rejectionReason: null,
                      },
                      currentTargetNode: null,
                      baseFreshness: "fresh",
                    },
                  ]
                : [];
            return Response.json({
              ok: true,
              id: req.id,
              result: {
                workspaceId: "wikiwiz",
                countsByStatus: {
                  pending: items.length,
                  accepted: homeCertified ? 1 : 0,
                  rejected: 0,
                  superseded: 0,
                },
                items,
              },
            });
          }
        if (req.method === "proposals.review") {
            homeCertified = true;
            return Response.json({
              ok: true,
              id: req.id,
              result: {
                decision: "accept",
                proposal: {
                  proposalId: req.params.proposalId,
                  status: "accepted",
                },
                writtenRelativePath: "wiki/home.md",
              },
            });
          }
          if (req.method === "home.bootstrap") {
            homeBootstrapCalls += 1;
            return Response.json({
              ok: true,
              id: req.id,
              result: {
                workspaceId: "wikiwiz",
                targetNodeId: "home",
                targetRelativePath: "wiki/home.md",
                draftMarkdown: DRAFT_MARKDOWN,
                synthesisMode: "deterministic-template",
                sourceNodeCount: 7,
                wordCount: 42,
              },
            });
          }
          throw new Error(`Unexpected RPC method: ${req.method}`);
        },
      });

    // 1. `Edit` opens AtlasEditorPane against canonical `wiki/home.md` (patch-node) AND mounts atlas.css.
    const prevDocument = (globalThis as any).document;
    const styleTags: Array<{ dataset: Record<string, string>; textContent: string; removed: boolean; remove: () => void }> = [];
    (globalThis as any).document = {
      head: {
        appendChild(el: any) {
          styleTags.push(el);
          return el;
        },
      },
      querySelector(selector: string) {
        const m = /data-plugin-css="([^"]+)"/.exec(selector);
        if (!m) return null;
        return styleTags.find((tag) => !tag.removed && tag.dataset.pluginCss === m[1]) ?? null;
      },
      createElement(_tag: string) {
        const el = {
          dataset: {} as Record<string, string>,
          textContent: "",
          removed: false,
          remove() {
            el.removed = true;
          },
        };
        return el;
      },
    };

    try {
      const editing = mountTestComponent(WikiWebShell, {
        rpcClient: makeHomeRpc(true),
        initialStatus: MOCK_STANDALONE_STATUS,
        initialCatalog: MOCK_CATALOG,
        initialCatchUp: homeCatchUp,
      });
      await editing.flushEffects();
      assert.ok(editing.findByAttr("data-home-view", "true"));

      editing.findByAttr("data-home-action", "edit")!.props.onClick();
      await editing.flushEffects();
      const editStage = editing.findByAttr("data-wikiwiz-home-editor", "true");
      assert.ok(editStage, "Home's Edit handoff mounts the WYSIWYG editor stage");
      assert.ok(
        styleTags.some((tag) => !tag.removed && tag.dataset.pluginCss === "@wikiwiz/ui/atlas.css"),
        "Home -> Edit must mount @wikiwiz/ui/atlas.css so .ww-atlas-* editor chrome is styled",
      );
      assert.equal(editing.findByAttr("data-home-view", "true"), null);
      const editPane = editing.findByAttr("data-atlas-editor", "true");
      assert.ok(editPane);
      assert.equal(
        editPane.props["data-atlas-editor-operation"],
        "patch-node",
        "editing an existing Home is a governed patch",
      );

      editing.findByAttr("data-atlas-editor-source-toggle", "true")!.props.onClick();
      await editing.flushEffects();
      assert.equal(
        editing.findByAttr("data-atlas-editor-field", "rawMarkdown")!.props.value,
        HOME_MARKDOWN,
        "the editor is seeded with the current canonical Markdown",
      );

      editing.findByAttr("data-atlas-action", "cancel-editor")!.props.onClick();
      await editing.flushEffects();
      assert.ok(editing.findByAttr("data-home-view", "true"), "Cancel returns to the Home stage");
      editing.unmount();
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as any).document;
      } else {
        (globalThis as any).document = prevDocument;
      }
    }

    // 2. `Draft Home from knowledge base` calls `home.bootstrap` and opens the draft in the editor.
    const drafting = mountTestComponent(WikiWebShell, {
      rpcClient: makeHomeRpc(false),
      initialStatus: MOCK_STANDALONE_STATUS,
      initialCatalog: MOCK_CATALOG,
      initialCatchUp: homeCatchUp,
    });
    await drafting.flushEffects();
    assert.ok(drafting.findByAttr("data-home-state", "empty"));

    drafting.findByAttr("data-home-action", "bootstrap")!.props.onClick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await drafting.flushEffects();

    assert.equal(homeBootstrapCalls, 1, "the 1-click draft calls `home.bootstrap` once");
    assert.ok(drafting.findByAttr("data-wikiwiz-home-editor", "true"));
    const createPane = drafting.findByAttr("data-atlas-editor", "true");
    assert.ok(createPane);
    assert.equal(
      createPane.props["data-atlas-editor-operation"],
      "create-node",
      "a bootstrapped Home draft begins as a net-new governed document",
    );
    drafting.findByAttr("data-atlas-editor-source-toggle", "true")!.props.onClick();
    await drafting.flushEffects();
    assert.equal(
      drafting.findByAttr("data-atlas-editor-field", "rawMarkdown")!.props.value,
      DRAFT_MARKDOWN,
      "the editor is pre-seeded with the bootstrapped draft Markdown",
    );
    assert.equal(
      drafting.findByAttr("data-atlas-editor-field", "nodeId")!.props.value,
      "home",
      "the bootstrapped Home draft pre-populates nodeId=home so 1-click save works immediately",
    );
    assert.equal(
      drafting.findByAttr("data-atlas-editor-field", "targetRelativePath")!.props.value,
      "wiki/home.md",
      "the bootstrapped Home draft pre-populates targetRelativePath=wiki/home.md",
    );
    assert.equal(
      createPane.props["data-atlas-editor-requires-staging"],
      "false",
      "local active-truth Home direct-saves per D019 §1 (only inherited/peer docs require staging)",
    );

    // 3. Proposing the bootstrapped draft stages `create-node` for `wiki/home.md`, routes back to
    // the Home stage (`data-spine-target="primer"`), and certifies in place (`Certify change`).
    drafting.findByAttr("data-atlas-save", "default")!.props.onClick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await drafting.flushEffects();
    assert.equal(savedHomeCalls.length, 1);
    assert.equal(savedHomeCalls[0]?.nodeId, "home");
    assert.equal(savedHomeCalls[0]?.targetRelativePath, "wiki/home.md");
    assert.equal(savedHomeCalls[0]?.candidateNodeType, "playbook");
    assert.equal(savedHomeCalls[0]?.candidateEpistemicStatus, "active-truth");
    assert.equal(savedHomeCalls[0]?.mode, "auto-governed");

    const openReviewBtn = drafting.findByAttr("data-atlas-action", "open-inbox");
    assert.ok(openReviewBtn, "staged Home draft exposes Open review handoff");
    openReviewBtn.props.onClick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await drafting.flushEffects();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await drafting.flushEffects();

    assert.ok(
      drafting.findByAttr("data-home-view", "true"),
      "opening review for `home` routes cleanly to the Home stage rather than AtlasReaderPane",
    );
    assert.equal(
      drafting.findByAttr("data-spine-target", "primer")?.props["data-active"],
      "true",
      "Home stays highlighted in the spine during in-place Home proposal review",
    );
    assert.equal(
      drafting.textContent(drafting.findByAttr("data-stage-breadcrumb", "true")),
      "Home",
    );
    const certifyBtn = drafting.findByAttr("data-action", "inline-certify");
    assert.ok(
      certifyBtn,
      "HomeView renders the staged create-node Home proposal in place for 1-click certification",
    );
    certifyBtn.props.onClick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await drafting.flushEffects();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await drafting.flushEffects();

    assert.equal(homeCertified, true);
    assert.ok(drafting.findByAttr("data-home-prose", "true"));
    assert.equal(drafting.findByAttr("data-home-state", "empty"), null);
    drafting.unmount();
  });

  it("persists drag-resizable spine width and expanded chapter/topic folders across remounts", async () => {
    // Clamp + fold helpers
    const clampedWide = resolveInitialShellState(DEFAULT_SHELL_STATE, { spineWidthPx: 9999 });
    assert.equal(clampedWide.spineWidthPx, 420);
    const clampedNarrow = resolveInitialShellState(DEFAULT_SHELL_STATE, { spineWidthPx: 12 });
    assert.equal(clampedNarrow.spineWidthPx, 220);
    // `D010` (`WOS-65`): a fresh cold boot opens only the `why-we-build` orientation chapter.
    assert.deepEqual(clampedNarrow.expandedChapterIds, ["why-we-build"]);
    assert.equal((clampedNarrow.expandedTopicIds ?? []).length, 0);

    assert.deepEqual(
      normalizeExpandedIds([" a ", "a", "", 7, "b"] as unknown as string[]),
      ["a", "b"],
    );
    assert.deepEqual(toggleExpandedId(["a"], "b"), ["a", "b"]);
    assert.deepEqual(toggleExpandedId(["a", "b"], "a"), ["b"]);
    assert.deepEqual(toggleExpandedId(["a"], "   "), ["a"]);

    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          return Response.json({ ok: true, id: req.id, result: MOCK_STATUS });
        }
        if (req.method === "telemetry.catchUp") {
          return Response.json({ ok: true, id: req.id, result: MOCK_CATCH_UP });
        }
        return Response.json({ ok: true, id: req.id, result: {} });
      },
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialStatus: MOCK_STATUS,
      initialCatalog: MOCK_CATALOG,
      initialState: {
        spineWidthPx: 380,
        expandedTopicIds: ["topic:storage"],
      },
    });
    await mounted.flushEffects();

    const spineShell = mounted.findByAttr("data-wikiwiz-spine-shell", "true");
    assert.ok(spineShell);
    assert.equal(spineShell.props["data-spine-width-px"], 380);
    assert.equal(spineShell.props.style["--wikiwiz-spine-width"], "380px");

    const spine = mounted.findByAttr("data-wikiwiz-spine", "true");
    assert.ok(spine);
    assert.equal(
      spine.props["data-spine-width-px"],
      380,
      "shell must drive the spine width (shell-controlled mode)",
    );

    // Nudging the resize handle flows through the shell's persisted `spineWidthPx`
    const resizeHandle = mounted.findByAttr("data-spine-resize-handle", "true");
    assert.ok(resizeHandle, "expected the drag-resize handle");
    resizeHandle.props.onKeyDown({ key: "End", preventDefault() {} });
    await mounted.flushEffects();
    assert.equal(
      mounted.findByAttr("data-wikiwiz-spine-shell", "true")?.props["data-spine-width-px"],
      420,
      "End must clamp to the 420px upper bound",
    );
    mounted
      .findByAttr("data-spine-resize-handle", "true")
      ?.props.onKeyDown({ key: "Home", preventDefault() {} });
    await mounted.flushEffects();
    assert.equal(
      mounted.findByAttr("data-wikiwiz-spine-shell", "true")?.props["data-spine-width-px"],
      220,
      "Home must clamp to the 220px lower bound",
    );
    assert.equal(
      mounted.findByAttr("data-wikiwiz-shell", "true")?.props.style["--wikiwiz-spine-width"],
      "220px",
      "root .ww-shell must also carry --wikiwiz-spine-width for header clearance math",
    );
    mounted.unmount();
  });

  it("preserves frontmatter in WYSIWYG inline hunk edits, keeps section-anchored hunks stable post-certify, keeps Blind spots retired, and deduplicates worktree vaults", async () => {
    // 1. Single-vault worktree deduplication: parallel `.worktrees/wos-*` checkouts sharing a
    //    `workspaceId` collapse to the primary vault so `<select>` stays hidden when standalone.
    const soloWorktreeA: WorkspaceSummary = {
      ...MOCK_STANDALONE_WORKSPACE,
      workspacePath: "/Users/test/WizOS/SoloVault/.worktrees/wos-38",
    };
    const soloWorktreeB: WorkspaceSummary = {
      ...MOCK_STANDALONE_WORKSPACE,
      workspacePath: "/Users/test/WizOS/SoloVault/.worktrees/wos-39",
    };
    const deduped = dedupeAvailableWorkspaces(
      [soloWorktreeA, MOCK_STANDALONE_WORKSPACE, soloWorktreeB],
      MOCK_STANDALONE_WORKSPACE,
    );
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0]?.workspacePath, MOCK_STANDALONE_WORKSPACE.workspacePath);

    let listProposalsCallCount = 0;
    let certifiedSpecOnMain = false;
    let capturedEditedMarkdown: string | undefined;

    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              activeScopeMode: "unified-wizos",
              currentWorkspace: MOCK_STANDALONE_WORKSPACE,
              availableWorkspaces: [soloWorktreeA, MOCK_STANDALONE_WORKSPACE, soloWorktreeB],
            } satisfies WorkspaceStatusResult,
          });
        }
        if (req.method === "telemetry.catchUp") {
          return Response.json({ ok: true, id: req.id, result: MOCK_CATCH_UP });
        }
        if (req.method === "nodes.get") {
          const activeSpecNode: WikiNode = certifiedSpecOnMain
            ? {
                ...MOCK_SPEC_WIKI_NODE,
                delivery: "shipped",
                rawMarkdown: capturedEditedMarkdown ?? SPEC_PROPOSED_MARKDOWN,
                body: "## Overview\n\nDeterministic FTS5 and digest sidecars.\n",
                provenance: {
                  ...MOCK_SPEC_WIKI_NODE.provenance,
                  contentSha256: "f".repeat(64),
                },
              }
            : MOCK_SPEC_WIKI_NODE;
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              node: activeSpecNode,
              digest: null,
              outboundEdges: [],
              inboundEdges: [],
              inboundWikilinks: [],
              governanceZone: "human-ratified",
            } satisfies NodeGetResult,
          });
        }
        if (req.method === "proposals.list") {
          if (req.params.targetNodeId === "spec-sqlite-ddl-v1") {
            listProposalsCallCount += 1;
          }
          const items = certifiedSpecOnMain
            ? []
            : MOCK_PROPOSAL_ITEMS.filter(
                (item) =>
                  req.params.targetNodeId === undefined ||
                  item.proposal.targetNodeId === req.params.targetNodeId,
              );
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspaceId: "solo-vault",
              countsByStatus: {
                pending: items.length,
                accepted: certifiedSpecOnMain ? 1 : 0,
                rejected: 0,
                superseded: 0,
              },
              items,
            },
          });
        }
        if (req.method === "proposals.review") {
          certifiedSpecOnMain = true;
          capturedEditedMarkdown = req.params.review.editedMarkdown;
          const targetItem = MOCK_PROPOSAL_ITEMS[0]!;
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              proposal: {
                ...targetItem.proposal,
                status: "accepted",
                reviewedBy: req.params.review.reviewer,
                reviewedAt: "2026-12-02T15:00:00.000Z",
              },
              telemetryEvent: {
                reviewId: "rev-edit-1",
                proposalId: targetItem.proposal.proposalId,
                targetNodeId: targetItem.proposal.targetNodeId,
                candidateNodeType: targetItem.proposal.candidateNodeType,
                operation: targetItem.proposal.operation,
                producerId: targetItem.proposal.producerId,
                producerModelTier: targetItem.proposal.modelTier,
                decision: req.params.review.decision,
                reason: null,
                editDistanceChars: 12,
                reviewer: req.params.review.reviewer,
                createdAt: "2026-12-02T15:00:00.000Z",
              },
            } satisfies ProposalReviewResult,
          });
        }
        throw new Error(`Unexpected RPC method: ${req.method}`);
      },
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialCatalog: MOCK_CATALOG,
      initialCatchUp: MOCK_CATCH_UP,
    });
    await mounted.flushEffects();

    // Fresh boot with `initialCatchUp` (`attentionCount: 3 > 0`) lands synchronously on InboxView,
    // and duplicate `.worktrees/*` entries collapse to 1 project in the D022 always-visible switcher.
    assert.ok(mounted.findByAttr("data-wikiweb-view", "inbox"));
    assert.ok(mounted.findByAttr("data-wikiweb-workspace-switcher", "true"));
    mounted.findByAttr("data-wikiweb-workspace-select", "true")!.props.onClick();
    await mounted.flushEffects();
    assert.equal(
      mounted.findAll((el) => el.props["data-workspace-option"] !== undefined).length,
      1,
      "duplicate .worktrees/* entries must collapse into 1 workspace option",
    );
    mounted.findByAttr("data-wikiweb-workspace-select", "true")!.props.onClick();
    await mounted.flushEffects();

    // 2. Desktop shortcut open/close parity via `requestOpenSearch()`
    assert.equal(requestOpenSearch(), true);
    assert.ok(mounted.findByAttr("data-cmdk-dialog", "true"));
    assert.equal(requestOpenSearch(), true);
    assert.equal(
      mounted.findByAttr("data-cmdk-dialog", "true"),
      null,
      "invoking wikiwiz.openSearch again with no query must toggle the palette closed",
    );

    // 3. Retired `Blind spots` / `Draft spec` never render in primary Spine or CatchUpView (`D007`, `WOS-48`)
    assert.equal(mounted.findByAttr("data-spine-group", "blind-spots"), null);
    assert.equal(mounted.findByAttr("data-catchup-section", "blind-spots"), null);
    assert.equal(mounted.findByAttr("data-catchup-action", "draft-spec"), null);

    // 4. Open `spec-sqlite-ddl-v1` -> top + section slots coalesce into 1 `proposals.list` RPC
    await expandAllSpineSections(mounted);
    mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1")?.props.onClick();
    await mounted.flushEffects();
    assert.equal(
      listProposalsCallCount,
      1,
      "top and section inline proposal slots must share a single coalesced proposals.list call",
    );

    // Click `Edit` on the section-anchored hunk: zero raw YAML frontmatter leaks, and editing +
    // `Edit and certify` preserves YAML frontmatter + `# H1` losslessly.
    mounted.findByAttr("data-action", "inline-edit")?.props.onClick();
    await mounted.flushEffects();
    const wysiwygSlot = mounted.findByAttr("data-inline-edit-wysiwyg", "true");
    assert.ok(wysiwygSlot);
    assert.equal(
      mounted.textContent(wysiwygSlot).includes("domain:storage-architecture"),
      false,
      "inline WYSIWYG editor must never leak raw YAML frontmatter into visual blocks",
    );

    mounted.findByAttr("data-action", "inline-ratify-edited")?.props.onClick();
    await mounted.flushEffects();
    assert.ok(capturedEditedMarkdown, "expected editedMarkdown payload on Edit and certify");
    assert.match(capturedEditedMarkdown!, /^---\nid: spec-sqlite-ddl-v1\n/);
    assert.match(capturedEditedMarkdown!, /# Spec: Disposable SQLite Sidecar Schemas \(v1\)/);

    // Even after `nodes.get` returns the newly certified `AFTER` Markdown, the certified hunk
    // stays anchored under its `sec-...` section with `Undo` intact and spawns zero ghost top hunk.
    assert.equal(
      mounted.findByAttr("data-inline-section-anchor", "top"),
      null,
      "must not spawn a ghost top-of-article hunk after the canonical node advances to AFTER",
    );
    assert.ok(
      mounted.findByAttr("data-action", "inline-undo"),
      "section-anchored `Certified in place · Undo` confirmation must remain mounted in place",
    );

    // 5. Clicking `Edit` on the reader opens `AtlasEditorPane` with structured WYSIWYG properties & body
    mounted.findByAttr("data-atlas-action", "edit-node")?.props.onClick();
    await mounted.flushEffects();
    assert.ok(
      mounted.findByAttr("data-wysiwyg-properties", "true"),
      "Edit must open AtlasEditorPane with structured WYSIWYG properties",
    );
    assert.ok(
      mounted.findByAttr("data-wysiwyg-body", "true"),
      "Edit must render the visual WysiwygBodyEditor surface",
    );

    mounted.unmount();
  });

  it("lights spine accent dots only for fresh actionable proposals and retires the dead `Blind spots` -> `Draft spec` routes (`WOS-49`)", async () => {
    const staleTargetNodeId = "D005-calm-two-mode-spine-and-inline-review";
    const catchUpPayload: TelemetryCatchUpResult = {
      ...MOCK_CATCH_UP,
      pendingProposals: [
        { ...MOCK_CATCH_UP.pendingProposals[0]!, baseFreshness: "fresh" },
        {
          ...MOCK_CATCH_UP.pendingProposals[1]!,
          proposalId: "prop-stale-3",
          targetNodeId: staleTargetNodeId,
          targetNodeExists: true,
          baseFreshness: "stale-base",
        },
      ],
      pendingTargetNodeIds: ["spec-sqlite-ddl-v1", staleTargetNodeId],
      blindSpotClusters: [],
      unresolvedMissCount: 0,
      attentionCount: 1,
    };

    // `D007` / `WOS-48` / `WOS-49`: the host's coarse id list still names the stale target, so the
    // dot calculation must drop it from the detailed proposal rows instead of trusting the fallback.
    assert.deepEqual(
      [...buildPendingTargetNodeSet(catchUpPayload)],
      ["spec-sqlite-ddl-v1"],
      "`buildPendingTargetNodeSet` must only include fresh (`baseFreshness !== \"stale-base\"`) proposals",
    );

    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          return Response.json({ ok: true, id: req.id, result: MOCK_STATUS });
        }
        if (req.method === "telemetry.catchUp") {
          return Response.json({ ok: true, id: req.id, result: catchUpPayload });
        }
        throw new Error(`Unexpected RPC method: ${req.method}`);
      },
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialStatus: MOCK_STATUS,
      initialCatalog: MOCK_CATALOG,
    });
    await mounted.flushEffects();
    await expandAllSpineSections(mounted);

    const proposalDots = mounted.findAll(
      (el) => el.props["data-spine-proposal-dot"] === "true",
    );
    assert.equal(
      proposalDots.length,
      1,
      "only the fresh actionable proposal may light a 6px accent dot in the spine",
    );
    assert.ok(
      mounted.findByAttr("data-spine-doc", "spec-sqlite-ddl-v1"),
      "the fresh proposal's document keeps its accent dot",
    );
    assert.ok(
      mounted.findByAttr("data-spine-doc", staleTargetNodeId),
      "a `stale-base` target still navigates normally, it just must not advertise itself as actionable",
    );
    assert.equal(
      mounted.findByAttr("data-spine-group", "blind-spots"),
      null,
      "`Blind spots` must never return to the primary spine",
    );
    assert.equal(
      mounted.findByAttr("data-catchup-section", "blind-spots"),
      null,
      "`Blind spots` must never return to the `Catch up` feed",
    );

    // Static guard: the shell must never re-introduce the retired `Blind spots` -> blank
    // `Draft spec` handoff, which produced an empty editor page for a raw `ScopeSelector` glob.
    const shellSrcDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../../../ui/src/shell",
    );
    for (const file of ["WikiWebShell.tsx", "locales.ts"]) {
      const source = fs.readFileSync(path.join(shellSrcDir, file), "utf8");
      assert.ok(
        !source.includes("onDraftFromBlindSpot"),
        `${file} must not wire the retired \`Blind spots\` -> \`Draft spec\` handoff`,
      );
    }

    mounted.unmount();
  });

  it("opens AtlasEditorPane against the current canonical Markdown plus the stale draft's summary on `Edit against current doc` (`WOS-49`)", async () => {
    const staleBaseItem: InboxProposalItem = {
      proposal: MOCK_PROPOSAL_ITEMS[0]!.proposal,
      currentTargetNode: MOCK_PROPOSAL_ITEMS[0]!.currentTargetNode,
      baseFreshness: "stale-base",
      currentHeadSha256: "b".repeat(64),
      plainSummary: "Clarifies that sidecar indexes are deterministic.",
    };

    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          return Response.json({ ok: true, id: req.id, result: MOCK_STATUS });
        }
        if (req.method === "telemetry.catchUp") {
          return Response.json({ ok: true, id: req.id, result: MOCK_CATCH_UP });
        }
        if (req.method === "nodes.get") {
          const payload: NodeGetResult = {
            node: MOCK_SPEC_WIKI_NODE,
            digest: null,
            outboundEdges: [],
            inboundEdges: [],
            inboundWikilinks: [],
            governanceZone: "human-ratified",
          };
          return Response.json({ ok: true, id: req.id, result: payload });
        }
        if (req.method === "proposals.list") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspaceId: "wikiwiz",
              countsByStatus: {
                pending: 1,
                accepted: 0,
                rejected: 0,
                superseded: 0,
              },
              items: [staleBaseItem],
            },
          });
        }
        throw new Error(`Unexpected RPC method: ${req.method}`);
      },
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialStatus: MOCK_STATUS,
      initialCatalog: MOCK_CATALOG,
    });
    await mounted.flushEffects();

    // 1. Open the stale target's article; the amber guard replaces blind one-click certification.
    await expandAllSpineSections(mounted);
    mounted
      .findByAttr("data-spine-doc", "spec-sqlite-ddl-v1")
      ?.props.onClick();
    await mounted.flushEffects();
    assert.ok(
      mounted.findByAttr("data-inline-stale-banner", "true"),
      "a `stale-base` proposal must render the amber outdated-draft guard",
    );
    const disabledCertify = mounted.findByAttr("data-action", "inline-certify");
    assert.equal(
      disabledCertify?.props.disabled,
      true,
      "blind `Certify change` must be disabled on a `stale-base` proposal",
    );
    assert.equal(
      disabledCertify?.props["data-inline-certify-disabled"],
      "true",
      "the disabled certification control must be visibly marked as stale-blocked",
    );
    assert.equal(
      disabledCertify?.props.onClick,
      undefined,
      "a `stale-base` proposal must expose zero blind one-click certify handler",
    );

    // 2. `Edit against current doc` rebases onto canonical `refs/heads/main` text, not the draft.
    mounted
      .findByAttr("data-action", "inline-edit-against-current")
      ?.props.onClick();
    // The handoff reads canonical `refs/heads/main` text first, so let its RPC promise chain settle.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await mounted.flushEffects();

    assert.ok(
      mounted.findByAttr("data-wikiwiz-rebase-editor", "true"),
      "`Edit against current doc` must open the governed rebase editor stage",
    );
    assert.equal(
      mounted.findByAttr("data-wikiweb-view", "catchup"),
      null,
      "the `Catch up` feed must not render behind the rebase editor",
    );
    assert.equal(
      mounted.findByAttr("data-wikiweb-view", "primer"),
      null,
      "`Start here` must not render behind the rebase editor",
    );
    assert.equal(
      mounted.findAll((el) => el.props["data-wikiweb-view"] === "atlas").length,
      1,
      "the rebase editor must exclusively own the `Read` stage",
    );
    assert.equal(
      mounted.findByAttr("data-atlas-pane", "editor")?.props[
        "data-atlas-editor-operation"
      ],
      "patch-node",
      "the rebase stage must edit the existing document, never create a duplicate node",
    );
    assert.equal(
      mounted.findByAttr("data-atlas-editor", "true")?.props["data-atlas-editor"],
      "true",
    );

    const editorText = mounted.textContent();
    assert.ok(
      editorText.includes("fast local indexes"),
      "the Edit & combine editor body must preserve the current canonical Markdown",
    );
    assert.ok(
      editorText.includes("deterministic local SQLite indexes"),
      "the Edit & combine editor body must preserve the draft's proposed text alongside current text (WOS-192)",
    );

    const rationaleValue = String(
      mounted.findByAttr("data-atlas-editor-field", "rationale")?.props.value ?? "",
    );
    assert.match(
      rationaleValue,
      /This draft was written against an older version of this document/,
      "the rebase rationale must explain why the author is editing the current text",
    );
    const summarySection =
      rationaleValue.split("Outdated draft summary")[1] ?? "";
    assert.match(
      summarySection,
      /\n\s*\S/,
      "the rebase rationale must carry the proposal's plain-English change summary",
    );
    const rationaleSection =
      rationaleValue.split("Original rationale")[1] ?? "";
    assert.ok(
      rationaleSection.includes(
        "Mark sidecar schema spec shipped and clarify deterministic SQLite indexing.",
      ),
      "the rebase rationale must carry the outdated draft's original rationale",
    );

    // 3. Cancelling returns the author to the reader without staging anything.
    mounted.findByAttr("data-atlas-action", "cancel-editor")?.props.onClick();
    await mounted.flushEffects();
    assert.equal(
      mounted.findByAttr("data-wikiwiz-rebase-editor", "true"),
      null,
      "cancelling the rebase must drop back to the reader",
    );
    assert.ok(
      mounted.findByAttr("data-atlas-inline-proposals", "true"),
      "the reader's inline proposal review must be restored after cancel",
    );

    mounted.unmount();
  });

  it("ignores stale catchUpReadAtIso for Inbox badge & subtitle and updates spine badge + Caught up ✓ when dismissing rows directly in Inbox", async () => {
    const dismissedIds = new Set<string>();
    const reviewPayloads: Array<{ proposalId: string; decision: string; reason?: string }> = [];

    const rpcClient = createWikiWizRpcClient({
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        if (req.method === "workspace.status") {
          const remaining = MOCK_CATCH_UP.pendingProposals.filter(
            (p) => !dismissedIds.has(p.proposalId),
          );
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              ...MOCK_STATUS,
              currentWorkspace: {
                ...MOCK_WIKIWIZ_WORKSPACE,
                pendingProposalCount: remaining.length,
              },
            },
          });
        }
        if (req.method === "telemetry.catchUp") {
          const remaining = MOCK_CATCH_UP.pendingProposals.filter(
            (p) => !dismissedIds.has(p.proposalId),
          );
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              ...MOCK_CATCH_UP,
              pendingProposals: remaining,
              pendingTargetNodeIds: remaining.map((p) => p.targetNodeId),
              attentionCount: remaining.length,
            },
          });
        }
        if (req.method === "proposals.list") {
          const remaining = MOCK_PROPOSAL_ITEMS.filter(
            (item) => !dismissedIds.has(item.proposal.proposalId),
          );
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              workspaceId: "wikiwiz",
              countsByStatus: {
                pending: remaining.length,
                accepted: 0,
                rejected: dismissedIds.size,
                superseded: 0,
              },
              items: remaining,
            },
          });
        }
        if (req.method === "proposals.review") {
          const review = req.params.review;
          reviewPayloads.push({
            proposalId: review.proposalId,
            decision: review.decision,
            reason: review.reason,
          });
          dismissedIds.add(review.proposalId);
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              proposal: MOCK_PROPOSAL_ITEMS[0]!.proposal,
              telemetryEvent: {
                reviewId: `rev-${review.proposalId}`,
                proposalId: review.proposalId,
                producerId: "daily-harvester",
                producerModelTier: "economy",
                operation: "patch-node",
                candidateNodeType: "spec",
                targetNodeId: "spec-sqlite-ddl-v1",
                decision: "reject",
                reason: review.reason ?? null,
                editDistanceChars: 0,
                reviewer: review.reviewer,
                createdAt: "2026-12-07T20:00:00.000Z",
              },
            } satisfies ProposalReviewResult,
          });
        }
        if (req.method === "ai.settings.get") {
          return Response.json({
            ok: true,
            id: req.id,
            result: {
              autoCaptureEnabled: true,
              backgroundModel: null,
              defaultModel: { provider: "deepseek", model: "deepseek-chat" },
              effectiveModel: { provider: "deepseek", model: "deepseek-chat" },
              availableModels: [],
            },
          });
        }
        return Response.json({
          ok: false,
          id: req.id,
          error: { code: "NOT_FOUND", message: `Unhandled method ${req.method}` },
        });
      },
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialStatus: MOCK_STATUS,
      initialCatalog: MOCK_CATALOG,
      initialCatchUp: MOCK_CATCH_UP,
      initialState: {
        spineTarget: { kind: "catchup" },
        activeView: "overview",
        // Even with a far-future legacy watermark, true pending count (2) must show everywhere
        catchUpReadAtIso: "2099-01-01T00:00:00.000Z",
      },
    });
    await mounted.flushEffects();

    // 1. Spine Inbox badge and InboxView pending count both report 2 pending changes
    const badgeBefore = mounted.findByAttr("data-spine-catchup-badge", "true");
    assert.ok(badgeBefore, "Inbox spine badge must stay visible even when catchUpReadAtIso is set");
    assert.equal(mounted.textContent(badgeBefore), "2");
    assert.ok(mounted.findByAttr("data-wikiweb-view", "inbox"));
    assert.equal(mounted.findByAttr("data-inbox-count-status", "pending"), null);
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-inbox-subtitle", "true")),
      "2 items waiting on your decision",
    );
    assert.equal(mounted.findByAttr("data-catchup-action", "mark-all-read"), null);
    assert.equal(mounted.findByAttr("data-catchup-state", "caught-up"), null);

    // 2. Dismiss `prop-spec-1` directly from InboxView -> badge drops to 1
    mounted
      .find(
        (el) =>
          el.props["data-action"] === "quick-dismiss-proposal" &&
          el.props["data-proposal-id"] === "prop-spec-1",
      )!
      .props.onClick();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await mounted.flushEffects();

    assert.equal(reviewPayloads.length, 1);
    assert.equal(reviewPayloads[0]!.proposalId, "prop-spec-1");
    assert.equal(reviewPayloads[0]!.decision, "reject");
    const badgeMid = mounted.findByAttr("data-spine-catchup-badge", "true");
    assert.ok(badgeMid);
    assert.equal(mounted.textContent(badgeMid), "1");
    assert.equal(mounted.findByAttr("data-inbox-count-status", "pending"), null);
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-inbox-subtitle", "true")),
      "1 item waiting on your decision",
    );

    // 3. Dismiss remaining `prop-new-2` -> spine badge disappears and InboxView displays "Review queue is clear"
    mounted
      .find(
        (el) =>
          el.props["data-action"] === "quick-dismiss-proposal" &&
          el.props["data-proposal-id"] === "prop-new-2",
      )!
      .props.onClick();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await mounted.flushEffects();

    assert.equal(reviewPayloads.length, 2);
    assert.equal(mounted.findByAttr("data-spine-catchup-badge", "true"), null);
    assert.match(mounted.textContent(mounted.findByAttr("data-wikiweb-view", "inbox")), /Review queue is clear/u);

    mounted.unmount();
  });
});
