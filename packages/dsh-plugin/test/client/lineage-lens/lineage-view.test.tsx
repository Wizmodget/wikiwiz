/**
 * Offline vnode & source-purity tests for Sprint 2's Interactive 4-Column Bezier `System flow`
 * Explorer (`WOS-29`, `D005`, `spec-human-ui-and-reading-ergonomics`).
 *
 * Verifies:
 * 1. 4-column left-to-right placement with sentence-case headings:
 *    *Foundations* → *Decisions* → *Live systems* → *Guardrails*
 *    and `400`/`500` cards (`cleanDisplayTitle` + quiet 1-line subtitle, concentric `13px`/`20px`
 *    radii, zero raw slugs, zero uppercase eyebrows).
 * 2. Smooth cubic Bezier `<svg>` connector layer (`M x1 y1 C ...`) across headless fallback
 *    coordinates and live `getBoundingClientRect` / `ResizeObserver` / `requestAnimationFrame`
 *    DOM measurement.
 * 3. Default focus selection (`focalNodeId` → active `D001` → `vision`), transitive upstream &
 *    downstream hover/click trace highlighting in `--dsw-alias-brand-primary` (`stroke-width: 2.2`),
 *    unrelated card & path dimming (`opacity: 0.32`), and `Show all` reset.
 * 4. Bottom **Impact Detail Bar** showing full human title, 1-sentence thesis (`extractHumanThesis`),
 *    *Grounded in X · Shapes Y systems*, and primary `Read document` button calling
 *    `navigation.openAtlas(node.id)`.
 * 5. 100% `--dsw-alias-*` Light/Dark token purity, `400`/`500` weight scale, zero uppercase,
 *    zero em dashes in chrome dictionaries, and `en`/`zh` localization.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildNodeTitleIndex } from "@wikiwiz/ui/design-system";
import { createWikiWizRpcClient } from "../../../src/client/shell/rpc-client.js";
import {
  areFlowStagesEquivalent,
  buildCubicBezierConnector,
  buildFallbackFlowStage,
  FLOW_COLUMN_GAP_PX,
  measureDomFlowStage,
} from "@wikiwiz/ui/views/lineage/geometry.js";
import { LineageView } from "@wikiwiz/ui/views/lineage";
import { groupNodesIntoFlowColumns } from "@wikiwiz/ui/views/lineage/model.js";
import {
  createLineageTranslator,
  enLineageMessages,
  zhLineageMessages,
} from "@wikiwiz/ui/views/lineage/locales.js";
import { LINEAGE_VIEW_CSS } from "@wikiwiz/ui/views/lineage/styles.js";
import type {
  GraphImpactParams,
  GraphImpactResult,
  LineageGraphNode,
  NodeCatalogItem,
} from "../../../src/contracts/rpc.js";
import type {
  NodeTitleIndex,
  WikiWebActiveScope,
  WikiWebNavigationActions,
} from "../../../src/contracts/views.js";
import {
  mountTestComponent,
  type MountedTestTree,
  type RenderedElementNode,
} from "../../helpers/vnode-harness.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../../..");
const LINEAGE_SOURCE_DIR = path.resolve(PLUGIN_ROOT, "../ui/src/views/lineage");

const WORKSPACE_PATH = "/tmp/wikiwiz-vault";

const FIXTURE_NODES: readonly LineageGraphNode[] = [
  // Column 0: Foundations (`vision`, `principle`, `persona`, `problem`, `strategic-bet`, `evidence`, `metric`)
  {
    id: "vision-wizos",
    title: "Vision: Federated WizOS Context Memory",
    type: "vision",
    layer: "why",
    status: "active-truth",
    scopes: ["domain:governance"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: ["linear://P-WOS-18"],
  },
  {
    id: "principles-core",
    title: "Principle: Dual-Ergonomics & Calm Surfaces",
    type: "principle",
    layer: "choices",
    status: "active-truth",
    scopes: ["domain:design"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
  {
    id: "problem-stale-contracts",
    title: "Contracts drift without owner review",
    type: "problem",
    layer: "why",
    status: "hypothesis",
    scopes: ["path:packages/dsh-plugin/**"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
  {
    id: "strategic-bet-flow",
    title: "Interactive system flow over static lists",
    type: "strategic-bet",
    layer: "choices",
    status: "active-truth",
    delivery: "in-progress",
    scopes: ["domain:design"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
  // Column 1: Decisions (`decision`)
  {
    id: "D001-hybrid-git-markdown-storage",
    title: "D001: Hybrid Split-Plane Storage",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    scopes: ["domain:storage-architecture", "path:wiki/**"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: ["linear://WOS-1"],
  },
  {
    id: "D005-calm-two-mode-spine-and-inline-review",
    title: "D005: One Calm Place Two-Mode Canvas",
    type: "decision",
    layer: "choices",
    status: "ratified-decision",
    delivery: "in-progress",
    scopes: ["surface:dsh-web-gui"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: ["linear://WOS-25"],
  },
  // Column 2: Live systems (`architecture`, `spec`, `playbook`, `glossary`)
  {
    id: "arch-contracts",
    title: "Architecture: Locked Client & Host RPC Contracts",
    type: "architecture",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["path:packages/dsh-plugin/src/contracts/**"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: true,
    hopDistance: null,
    workRefUris: ["linear://WOS-4"],
  },
  {
    id: "spec-lineage",
    title: "Spec: Interactive System Flow Ergonomics",
    type: "spec",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "in-progress",
    scopes: ["path:packages/dsh-plugin/src/client/views/lineage/**"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: ["linear://WOS-29"],
  },
  {
    id: "playbook-harvest",
    title: "Playbook: Daily Session Receipt Harvesting",
    type: "playbook",
    layer: "what-and-how",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["domain:automation-metabolism"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
  {
    id: "glossary-terms",
    title: "Glossary: Core WikiWiz Terms",
    type: "glossary",
    layer: "what-and-how",
    status: "active-truth",
    scopes: ["domain:wizos"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
  // Column 3: Guardrails (`landmine`, `killed-approach`, `non-goal`, `env-fact`)
  {
    id: "landmine-ui",
    title: "Landmine: No DSH UI Primitive Value Imports",
    type: "landmine",
    layer: "empirical-guardrails",
    status: "active-truth",
    scopes: ["path:packages/dsh-plugin/**"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: ["linear://WOS-3"],
  },
  {
    id: "killed-approach-old",
    title: "Killed Approach: Polling-Based Impact Scan",
    type: "killed-approach",
    layer: "empirical-guardrails",
    status: "exploratory",
    scopes: ["domain:automation-metabolism"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
  {
    id: "ng-v1-cut-line",
    title: "Non-Goal: Deferred In-Session Workbench Drawer",
    type: "non-goal",
    layer: "why",
    status: "active-truth",
    scopes: ["surface:dsh-web-gui"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
  // Excluded from the 4 flow columns (`note`, `work-ref`, `archived`)
  {
    id: "note-raw-1",
    title: "Exploratory Note: Graph layout sketch",
    type: "note",
    layer: "raw-entry",
    status: "exploratory",
    scopes: ["domain:governance"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
  {
    id: "workref-wos29",
    title: "WOS-29 System Flow Explorer",
    type: "work-ref",
    layer: "execution-seam",
    status: "active-truth",
    delivery: "in-progress",
    scopes: ["path:packages/dsh-plugin/**"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: ["linear://WOS-29"],
  },
  {
    id: "spec-retired-old",
    title: "Spec: Archived Prototype",
    type: "spec",
    layer: "what-and-how",
    status: "archived",
    delivery: "retired",
    scopes: ["domain:design"],
    inherited: false,
    workspaceId: "wikiwiz",
    needsReview: false,
    hopDistance: null,
    workRefUris: [],
  },
];

function makeCatalogItem(
  node: LineageGraphNode,
  l0Signature: string,
): NodeCatalogItem {
  return {
    id: node.id,
    title: node.title,
    type: node.type,
    layer: node.layer,
    status: node.status,
    ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
    owners: ["john"],
    scopes: node.scopes,
    invariants: {},
    needsReview: node.needsReview,
    inherited: node.inherited,
    workspaceId: node.workspaceId,
    relativePath: `wiki/${node.id}.md`,
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature,
    l0Tokens: 24,
    l1Tokens: 120,
    l2Tokens: 480,
    outboundEdgeCount: 2,
    inboundEdgeCount: 2,
  };
}

const FIXTURE_CATALOG: readonly NodeCatalogItem[] = [
  makeCatalogItem(
    FIXTURE_NODES[0]!,
    "[vision-wizos | vision | active-truth] — Shared epistemic memory connecting strategy to execution. — scopes: domain:governance",
  ),
  makeCatalogItem(
    FIXTURE_NODES[1]!,
    "[principles-core | principle | active-truth] — Calm human reading paired with deterministic agent context.",
  ),
  makeCatalogItem(
    FIXTURE_NODES[4]!,
    "[D001-hybrid-git-markdown-storage | decision | ratified-decision] — Canonical Git Markdown paired with disposable SQLite sidecars. (scopes: domain:storage-architecture, path:wiki/**)",
  ),
  makeCatalogItem(
    FIXTURE_NODES[5]!,
    "[D005-calm-two-mode-spine-and-inline-review | decision | ratified-decision | in-progress] — Unifies WikiWiz into a quiet chapter spine and a two-mode Read and System flow stage.",
  ),
  makeCatalogItem(
    FIXTURE_NODES[6]!,
    "[arch-contracts | architecture | active-truth | shipped] — Typed RPC envelopes and view props shared across host and browser bundles. (scopes: path:packages/dsh-plugin/src/contracts/**)",
  ),
  makeCatalogItem(
    FIXTURE_NODES[7]!,
    "[spec-lineage | spec | active-truth | in-progress] — Four-column cubic Bezier flow explorer with hover and click impact tracing.",
  ),
  makeCatalogItem(
    FIXTURE_NODES[10]!,
    "[landmine-ui | landmine | active-truth] — Never import internal DSH UI primitive packages as runtime values in client bundles.",
  ),
];

const FIXTURE_CATALOG_INDEX: NodeTitleIndex =
  buildNodeTitleIndex(FIXTURE_CATALOG);

/**
 * Causal chain in fixture:
 * - Chain A (D001): `vision-wizos` -> `principles-core` -> `D001` -> `arch-contracts` -> `landmine-ui`
 *   plus `D001` -> `playbook-harvest` -> `killed-approach-old`
 * - Chain B (D005): `principles-core` -> `D005` -> `spec-lineage` and `D005` -> `ng-v1-cut-line`
 *   plus reciprocal `spec-lineage --derives-from--> D005` and `D005 --constrains--> spec-lineage` (deduped!)
 * - Isolated / separate: `glossary-terms` (`derives-from` `vision-wizos` only)
 */
const GRAPH_RESULT: GraphImpactResult = {
  workspaceId: "wikiwiz",
  sourceRef: "refs/heads/main",
  commitSha: "f0dd1b0111111111111111111111111111111111",
  focalNodeId: null,
  maxHops: 2,
  nodes: FIXTURE_NODES,
  edges: [
    {
      sourceId: "principles-core",
      verb: "derives-from",
      targetId: "vision-wizos",
      isExternalUri: false,
      ordinal: 0,
    },
    {
      sourceId: "D001-hybrid-git-markdown-storage",
      verb: "derives-from",
      targetId: "principles-core",
      isExternalUri: false,
      ordinal: 1,
    },
    {
      sourceId: "arch-contracts",
      verb: "derives-from",
      targetId: "D001-hybrid-git-markdown-storage",
      isExternalUri: false,
      ordinal: 2,
    },
    {
      sourceId: "arch-contracts",
      verb: "constrains",
      targetId: "landmine-ui",
      isExternalUri: false,
      ordinal: 3,
    },
    {
      sourceId: "D001-hybrid-git-markdown-storage",
      verb: "constrains",
      targetId: "playbook-harvest",
      isExternalUri: false,
      ordinal: 4,
    },
    {
      sourceId: "killed-approach-old",
      verb: "derives-from",
      targetId: "playbook-harvest",
      isExternalUri: false,
      ordinal: 5,
    },
    {
      sourceId: "D005-calm-two-mode-spine-and-inline-review",
      verb: "derives-from",
      targetId: "principles-core",
      isExternalUri: false,
      ordinal: 6,
    },
    // Reciprocal pair (`constrains` + `derives-from`) between D005 and spec-lineage -> deduplicated to 1 Bezier path!
    {
      sourceId: "D005-calm-two-mode-spine-and-inline-review",
      verb: "constrains",
      targetId: "spec-lineage",
      isExternalUri: false,
      ordinal: 7,
    },
    {
      sourceId: "spec-lineage",
      verb: "derives-from",
      targetId: "D005-calm-two-mode-spine-and-inline-review",
      isExternalUri: false,
      ordinal: 8,
    },
    {
      sourceId: "D005-calm-two-mode-spine-and-inline-review",
      verb: "constrains",
      targetId: "ng-v1-cut-line",
      isExternalUri: false,
      ordinal: 9,
    },
    {
      sourceId: "glossary-terms",
      verb: "derives-from",
      targetId: "vision-wizos",
      isExternalUri: false,
      ordinal: 10,
    },
    // External URI edge should never render as an SVG node-to-node connector
    {
      sourceId: "spec-lineage",
      verb: "tracked-by",
      targetId: "linear://WOS-29",
      isExternalUri: true,
      ordinal: 11,
    },
  ],
  anomalies: {
    stalenessCascades: [
      {
        upstreamNodeId: "arch-contracts",
        upstreamReason: "needs-review",
        impactedNodeIds: ["landmine-ui"],
      },
    ],
    unresolvedContradictions: [],
    supersededTombstones: [],
    unaddressedProblemIds: ["problem-stale-contracts"],
  },
};

interface CapturedCall {
  readonly id: string;
  readonly method: string;
  readonly params: GraphImpactParams;
}

interface MountedLineage {
  readonly mounted: MountedTestTree<Record<string, any>>;
  readonly calls: CapturedCall[];
  readonly navigatedNodeIds: Array<string | null | undefined>;
  readonly focusedNodeIds: Array<string | null>;
}

interface MountLineageOptions {
  readonly focalNodeId?: string | null;
  readonly locale?: string;
  readonly catalogIndex?: NodeTitleIndex;
  readonly respond?: (call: CapturedCall) => Response | Promise<Response>;
}

function defaultRespond(call: CapturedCall): Response {
  return Response.json({ ok: true, id: call.id, result: GRAPH_RESULT });
}

function mountLineage(options: MountLineageOptions = {}): MountedLineage {
  const calls: CapturedCall[] = [];
  const navigatedNodeIds: Array<string | null | undefined> = [];
  const focusedNodeIds: Array<string | null> = [];
  const respond = options.respond ?? defaultRespond;

  const rpc = createWikiWizRpcClient({
    fetchImpl: async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as {
        id: string;
        method: string;
        params: GraphImpactParams;
      };
      const call: CapturedCall = {
        id: request.id,
        method: request.method,
        params: request.params,
      };
      calls.push(call);
      return respond(call);
    },
  });

  const navigation: WikiWebNavigationActions = {
    openAtlas: (nodeId) => {
      navigatedNodeIds.push(nodeId);
    },
    openInbox: () => {},
    openLineage: () => {},
    openLens: () => {},
    refreshWorkspaceStatus: async () => {},
  };
  const scope: WikiWebActiveScope = {
    mode: "workspace",
    workspacePath: WORKSPACE_PATH,
    workspaceSummary: null,
  };

  const mounted = mountTestComponent(LineageView, {
    rpc,
    scope,
    locale: options.locale ?? "en",
    t: (key: string) => key,
    navigation,
    catalogIndex:
      "catalogIndex" in options ? options.catalogIndex : FIXTURE_CATALOG_INDEX,
    focalNodeId: options.focalNodeId ?? null,
    onSelectFocalNode: (nodeId: string | null) => {
      focusedNodeIds.push(nodeId);
    },
  });

  return { mounted, calls, navigatedNodeIds, focusedNodeIds };
}

function lineageSection(
  mounted: MountedTestTree<Record<string, any>>,
): RenderedElementNode {
  const section = mounted.findByAttr("data-wikiweb-view", "lineage");
  assert.ok(section, "lineage section must be mounted");
  return section;
}

function flowColumns(
  mounted: MountedTestTree<Record<string, any>>,
): RenderedElementNode[] {
  return mounted.findAll(
    (element) => element.props["data-flow-column"] !== undefined,
  );
}

function cardElement(
  mounted: MountedTestTree<Record<string, any>>,
  nodeId: string,
): RenderedElementNode {
  const element = mounted.findByAttr("data-flow-card", nodeId);
  assert.ok(element, `flow card ${nodeId} must be rendered`);
  return element;
}

function svgPaths(
  mounted: MountedTestTree<Record<string, any>>,
): RenderedElementNode[] {
  return mounted.findAll(
    (element) =>
      element.type === "path" && element.props["data-flow-edge"] !== undefined,
  );
}

describe("System flow 4-column stage & quiet human cards (WOS-29)", () => {
  it("organizes active graph nodes left-to-right across the 4 sentence-case columns and excludes notes/work-refs/archived", async () => {
    const { mounted } = mountLineage();
    await mounted.flushEffects();

    const section = lineageSection(mounted);
    assert.equal(section.props["data-wikiweb-state"], "ready");

    const columns = flowColumns(mounted);
    assert.equal(columns.length, 4);
    assert.deepEqual(
      columns.map((col) => col.props["data-flow-column"]),
      ["why-we-build", "decisions", "live-systems", "guardrails"],
    );
    assert.deepEqual(
      columns.map((col) => col.props["data-flow-column-index"]),
      [0, 1, 2, 3],
    );

    // Exact sentence-case column headings
    const headings = columns.map((col) => {
      const h3 = mounted
        .findAll((el) => el.type === "h3")
        .find((el) => mounted.textContent(col).includes(mounted.textContent(el)));
      return h3 ? mounted.textContent(h3) : "";
    });
    assert.deepEqual(headings, [
      "Foundations",
      "Decisions",
      "Live systems",
      "Guardrails",
    ]);

    // Verify exact column membership by node type
    const cardsInColumn = (colId: string): string[] =>
      mounted
        .findAll((el) => el.props["data-flow-column-id"] === colId)
        .map((el) => String(el.props["data-flow-card"]));

    assert.deepEqual(cardsInColumn("why-we-build"), [
      "vision-wizos",
      "principles-core",
      "problem-stale-contracts",
      "strategic-bet-flow",
    ]);
    assert.deepEqual(cardsInColumn("decisions"), [
      "D001-hybrid-git-markdown-storage",
      "D005-calm-two-mode-spine-and-inline-review",
    ]);
    assert.deepEqual(cardsInColumn("live-systems"), [
      "arch-contracts",
      "spec-lineage",
      "playbook-harvest",
      "glossary-terms",
    ]);
    assert.deepEqual(cardsInColumn("guardrails"), [
      "landmine-ui",
      "killed-approach-old",
      "ng-v1-cut-line",
    ]);

    // Non-flow working notes (`note`), standalone `work-ref`s, and `archived` nodes are excluded
    assert.equal(mounted.findByAttr("data-flow-card", "note-raw-1"), null);
    assert.equal(mounted.findByAttr("data-flow-card", "workref-wos29"), null);
    assert.equal(mounted.findByAttr("data-flow-card", "spec-retired-old"), null);
  });

  it("excludes the canonical `home` front-door story from the 4 `System flow` buckets (`D009`)", () => {
    const homeNode: LineageGraphNode = {
      id: "home",
      title: "Home",
      type: "playbook",
      layer: "what-and-how",
      status: "active-truth",
      delivery: "shipped",
      scopes: ["domain:wizos"],
      inherited: false,
      workspaceId: "wikiwiz",
      needsReview: false,
      hopDistance: null,
      workRefUris: [],
    };

    const stage = groupNodesIntoFlowColumns([...FIXTURE_NODES, homeNode]);
    const flowIds = stage.flowNodes.map((node) => node.id);
    assert.equal(
      flowIds.includes("home"),
      false,
      "`wiki/home.md` must never clutter architecture lineage columns",
    );
    assert.equal(
      flowIds.includes("arch-contracts"),
      true,
      "real `live-systems` documents keep rendering",
    );
    assert.deepEqual(
      stage.columns.flatMap((column) => column.nodes.map((node) => node.id)),
      flowIds,
      "no column may still carry the excluded home node",
    );
  });

  it("renders clean human headlines and quiet 1-line subtitles with zero raw slugs and zero uppercase eyebrows", async () => {
    const { mounted } = mountLineage();
    await mounted.flushEffects();

    // Settled decision (`D001`): headline `Hybrid Split-Plane Storage` + quiet subtitle `Decision D001`
    const d001 = cardElement(mounted, "D001-hybrid-git-markdown-storage");
    const d001Text = mounted.textContent(d001);
    assert.match(d001Text, /Hybrid Split-Plane Storage/);
    assert.match(d001Text, /Decision D001/);
    assert.doesNotMatch(d001Text, /D001-hybrid-git-markdown-storage/);
    assert.doesNotMatch(d001Text, /ratified-decision/);

    // In-progress decision (`D005`): `Decision D005 · In progress`
    const d005 = cardElement(
      mounted,
      "D005-calm-two-mode-spine-and-inline-review",
    );
    assert.match(mounted.textContent(d005), /One Calm Place Two-Mode Canvas/);
    assert.match(mounted.textContent(d005), /Decision D005 · In progress/);
    assert.doesNotMatch(
      mounted.textContent(d005),
      /D005-calm-two-mode-spine-and-inline-review/,
    );

    // In-progress spec: stripped `Spec: ` prefix + `Specification · In progress`
    const spec = cardElement(mounted, "spec-lineage");
    assert.match(mounted.textContent(spec), /Interactive System Flow Ergonomics/);
    assert.doesNotMatch(mounted.textContent(spec), /Spec: Interactive/);
    assert.match(mounted.textContent(spec), /Specification · In progress/);
    assert.doesNotMatch(mounted.textContent(spec), /spec-lineage/);

    // Needs-review architecture: `Architecture · Needs review`
    const arch = cardElement(mounted, "arch-contracts");
    assert.match(mounted.textContent(arch), /Locked Client & Host RPC Contracts/);
    assert.match(mounted.textContent(arch), /Architecture · Needs review/);
    assert.doesNotMatch(mounted.textContent(arch), /arch-contracts/);

    // Settled guardrail: stripped `Landmine: ` prefix + quiet `Known pitfall` subtitle (zero noisy Active truth / Shipped badges)
    const landmine = cardElement(mounted, "landmine-ui");
    assert.match(mounted.textContent(landmine), /No DSH UI Primitive Value Imports/);
    assert.match(mounted.textContent(landmine), /Known pitfall/);
    assert.doesNotMatch(mounted.textContent(landmine), /Active truth|Shipped|landmine-ui/);

    // Explicit `navTitle` on catalog entry renders `resolveSpineNavTitle` as primary card headline (`WOS-39`)
    const navOverrideCatalog = buildNodeTitleIndex([
      {
        id: "D001-hybrid-git-markdown-storage",
        title: "D001: Hybrid Split-Plane Storage",
        navTitle: "D001 · Git + SQLite storage",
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
        contentSha256: "a".repeat(64),
        governanceZone: "human-ratified",
        l0Signature: "[D001 | decision | ratified-decision]",
        l1Summary: "Canonical Markdown in Git paired with fast disposable SQLite sidecars.",
        l0Tokens: 20,
        l1Tokens: 90,
        l2Tokens: 400,
        outboundEdgeCount: 1,
        inboundEdgeCount: 2,
      } satisfies NodeCatalogItem,
    ]);
    const { mounted: navMounted } = mountLineage({ catalogIndex: navOverrideCatalog });
    await navMounted.flushEffects();
    const d001NavCard = cardElement(navMounted, "D001-hybrid-git-markdown-storage");
    assert.match(navMounted.textContent(d001NavCard), /D001 · Git \+ SQLite storage/);
    assert.match(String(d001NavCard.props.className), /\bww-flow-node-focused\b/);
    const connectedUpstream = cardElement(navMounted, "principles-core");
    assert.match(String(connectedUpstream.props.className), /\bww-flow-node-connected\b/);
    navMounted.unmount();
  });
});

describe("System flow cubic Bezier <svg> connector layer & DOM measurement (WOS-29)", () => {
  it("renders deduplicated cubic Bezier <path d='M ... C ...'> curves across columns in headless Node tests", async () => {
    const { mounted } = mountLineage();
    await mounted.flushEffects();

    const svg = mounted.findByAttr("data-flow-svg", "true");
    assert.ok(svg, "SVG Bezier connector layer must be mounted");

    const paths = svgPaths(mounted);
    // 10 unique internal causal pairs (reciprocal D005 <-> spec-lineage deduplicated to 1 path; external linear://WOS-29 skipped)
    assert.equal(paths.length, 10);

    for (const pathEl of paths) {
      const d = String(pathEl.props.d ?? "");
      assert.match(
        d,
        /^M -?\d+(?:\.\d+)? -?\d+(?:\.\d+)? C -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?, -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?, -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?$/,
        `SVG path "${d}" must be a valid cubic Bezier M ... C ... curve`,
      );
    }

    // Active paths are painted after dimmed paths so highlighted traces always sit on top
    const states = paths.map((p) => String(p.props["data-flow-edge-state"]));
    const firstActiveIdx = states.indexOf("active");
    const lastDimmedIdx = states.lastIndexOf("dimmed");
    assert.ok(firstActiveIdx > lastDimmedIdx, "active Bezier curves must paint above dimmed curves");
  });

  it("measures real getBoundingClientRect() card anchors with ResizeObserver / requestAnimationFrame safety", async () => {
    const columns = [
      { index: 0, nodeIds: ["vision-wizos"] },
      { index: 1, nodeIds: ["D001-hybrid-git-markdown-storage"] },
      { index: 2, nodeIds: ["arch-contracts"] },
      { index: 3, nodeIds: ["landmine-ui"] },
    ];

    // Safe null fallback when canvas element is missing or zero-sized
    assert.equal(measureDomFlowStage(null, new Map(), columns), null);
    assert.equal(
      measureDomFlowStage(
        {
          getBoundingClientRect: () => ({
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            width: 0,
            height: 0,
          }),
        },
        new Map(),
        columns,
      ),
      null,
    );

    // Pixel-accurate relative anchor computation from `getBoundingClientRect`
    const mockCanvas = {
      getBoundingClientRect: () => ({
        left: 100,
        right: 1100,
        top: 50,
        bottom: 450,
        width: 1000,
        height: 400,
      }),
    };
    const mockCards = new Map([
      [
        "D001-hybrid-git-markdown-storage",
        {
          getBoundingClientRect: () => ({
            left: 360,
            right: 560,
            top: 110,
            bottom: 170,
            width: 200,
            height: 60,
          }),
        },
      ],
      [
        "arch-contracts",
        {
          getBoundingClientRect: () => ({
            left: 620,
            right: 820,
            top: 150,
            bottom: 210,
            width: 200,
            height: 60,
          }),
        },
      ],
    ]);

    const measured = measureDomFlowStage(mockCanvas, mockCards, columns);
    assert.ok(measured);
    assert.equal(measured.source, "measured");
    assert.equal(measured.width, 1000);
    assert.equal(measured.height, 400);

    const d001Anchor = measured.anchors.get("D001-hybrid-git-markdown-storage");
    const archAnchor = measured.anchors.get("arch-contracts");
    assert.ok(d001Anchor && archAnchor);
    assert.equal(d001Anchor.rightX, 460);
    assert.equal(d001Anchor.centerY, 90);
    assert.equal(archAnchor.leftX, 520);
    assert.equal(archAnchor.centerY, 130);

    const connector = buildCubicBezierConnector(
      {
        key: "causal:D001::arch",
        fromId: "D001-hybrid-git-markdown-storage",
        toId: "arch-contracts",
        kind: "causal",
      },
      d001Anchor,
      archAnchor,
    );
    assert.match(connector.pathD, /^M 460 90 C 488 90, 492 130, 520 130$/);

    const fallback = buildFallbackFlowStage(columns);
    assert.equal(areFlowStagesEquivalent(measured, measured), true);
    assert.equal(areFlowStagesEquivalent(measured, fallback), false);
  });
});

describe("System flow hover/click trace highlighting & Bottom Impact Detail Bar (WOS-29)", () => {
  it("defaults initial selection to D001 (or vision when D001 is absent), traces multi-hop roots & dependents, and dims unrelated nodes/paths", async () => {
    const { mounted } = mountLineage();
    await mounted.flushEffects();

    // Default initial selection when `focalNodeId` is null -> `D001-hybrid-git-markdown-storage`
    const stage = mounted.findByAttr("data-flow-stage", "true");
    assert.ok(stage);
    assert.equal(
      stage.props["data-flow-active-node"],
      "D001-hybrid-git-markdown-storage",
    );

    // D001 is active; multi-hop upstream (`principles-core`, `vision-wizos`) and multi-hop downstream
    // (`arch-contracts`, `landmine-ui`, `playbook-harvest`, `killed-approach-old`) are lit!
    assert.equal(
      cardElement(mounted, "D001-hybrid-git-markdown-storage").props[
        "data-flow-state"
      ],
      "active",
    );
    assert.equal(
      cardElement(mounted, "principles-core").props["data-flow-state"],
      "upstream",
    );
    assert.equal(
      cardElement(mounted, "vision-wizos").props["data-flow-state"],
      "upstream",
    );
    assert.equal(
      cardElement(mounted, "arch-contracts").props["data-flow-state"],
      "downstream",
    );
    assert.equal(
      cardElement(mounted, "landmine-ui").props["data-flow-state"],
      "downstream",
    );
    assert.equal(
      cardElement(mounted, "playbook-harvest").props["data-flow-state"],
      "downstream",
    );
    assert.equal(
      cardElement(mounted, "killed-approach-old").props["data-flow-state"],
      "downstream",
    );

    // Unrelated cousins (`D005`, `spec-lineage`, `ng-v1-cut-line`, `glossary-terms`, `problem-stale-contracts`) are dimmed!
    assert.equal(
      cardElement(mounted, "D005-calm-two-mode-spine-and-inline-review").props[
        "data-flow-state"
      ],
      "dimmed",
    );
    assert.equal(
      cardElement(mounted, "spec-lineage").props["data-flow-state"],
      "dimmed",
    );
    assert.equal(
      cardElement(mounted, "glossary-terms").props["data-flow-state"],
      "dimmed",
    );

    // Bottom Impact Detail Bar shows D001's full human title, 1-sentence L0 thesis, and connection count
    const impactBar = mounted.findByAttr("data-flow-impact-bar", "true");
    assert.ok(impactBar);
    assert.equal(
      impactBar.props["data-flow-impact-node"],
      "D001-hybrid-git-markdown-storage",
    );
    const impactText = mounted.textContent(impactBar);
    assert.match(impactText, /D001: Hybrid Split-Plane Storage/);
    assert.match(
      impactText,
      /Canonical Git Markdown paired with disposable SQLite sidecars\./,
    );
    assert.match(impactText, /Grounded in 2 · Shapes 4 systems/);
    assert.match(impactText, /Read document/);

    // When D001 is absent and `focalNodeId` is null, default initial selection falls back to `vision`
    const withoutD001: GraphImpactResult = {
      ...GRAPH_RESULT,
      nodes: FIXTURE_NODES.filter(
        (n) => n.id !== "D001-hybrid-git-markdown-storage",
      ),
    };
    const { mounted: visionMount } = mountLineage({
      respond: (call) =>
        Response.json({ ok: true, id: call.id, result: withoutD001 }),
    });
    await visionMount.flushEffects();
    assert.equal(
      visionMount.findByAttr("data-flow-stage", "true")?.props[
        "data-flow-active-node"
      ],
      "vision-wizos",
    );
  });

  it("updates trace & Impact Detail Bar on hover and click, supports Show all reset, and navigates via Read document", async () => {
    const { mounted, focusedNodeIds, navigatedNodeIds } = mountLineage({
      focalNodeId: "arch-contracts",
    });
    await mounted.flushEffects();

    // Respects explicit `focalNodeId` prop on mount
    assert.equal(
      cardElement(mounted, "arch-contracts").props["data-flow-state"],
      "active",
    );
    assert.equal(
      cardElement(mounted, "landmine-ui").props["data-flow-state"],
      "downstream",
    );
    // Singular grammar check (`Shapes 1 system`)
    assert.equal(
      mounted.textContent(
        mounted.findByAttr("data-flow-impact-connections", "true"),
      ),
      "Grounded in 3 · Shapes 1 system",
    );

    // Hover `D005` -> previews D005's trace (`principles-core` + `vision-wizos` upstream; `spec-lineage` + `ng-v1-cut-line` downstream)
    cardElement(
      mounted,
      "D005-calm-two-mode-spine-and-inline-review",
    ).props.onMouseEnter();
    assert.equal(
      cardElement(mounted, "D005-calm-two-mode-spine-and-inline-review").props[
        "data-flow-state"
      ],
      "active",
    );
    assert.equal(
      cardElement(mounted, "spec-lineage").props["data-flow-state"],
      "downstream",
    );
    assert.equal(
      cardElement(mounted, "ng-v1-cut-line").props["data-flow-state"],
      "downstream",
    );
    assert.equal(
      cardElement(mounted, "arch-contracts").props["data-flow-state"],
      "dimmed",
    );

    // Leaving hover restores `arch-contracts` selection
    cardElement(
      mounted,
      "D005-calm-two-mode-spine-and-inline-review",
    ).props.onMouseLeave();
    assert.equal(
      cardElement(mounted, "arch-contracts").props["data-flow-state"],
      "active",
    );

    // Clicking `spec-lineage` locks selection onto `spec-lineage` and notifies `onSelectFocalNode`
    cardElement(mounted, "spec-lineage").props.onClick();
    assert.deepEqual(focusedNodeIds, ["spec-lineage"]);
    assert.equal(
      cardElement(mounted, "spec-lineage").props["data-flow-state"],
      "active",
    );
    assert.equal(
      cardElement(mounted, "D005-calm-two-mode-spine-and-inline-review").props[
        "data-flow-state"
      ],
      "upstream",
    );

    const impactBar = mounted.findByAttr("data-flow-impact-bar", "true");
    assert.ok(impactBar);
    assert.match(
      mounted.textContent(impactBar),
      /Interactive System Flow Ergonomics/,
    );
    assert.match(
      mounted.textContent(impactBar),
      /Four-column cubic Bezier flow explorer with hover and click impact tracing\./,
    );
    assert.match(mounted.textContent(impactBar), /Grounded in 3 · Shapes 0 systems/);

    // Clicking `Read document` calls `navigation.openAtlas("spec-lineage")`
    const readBtn = mounted.findByAttr("data-action", "read-document");
    assert.ok(readBtn);
    assert.equal(mounted.textContent(readBtn), "Read document");
    readBtn.props.onClick();
    assert.deepEqual(navigatedNodeIds, ["spec-lineage"]);

    // Clicking `Show all` clears active trace so all cards return to `"idle"` (no dimming)
    const showAllBtn = mounted.findByAttr("data-action", "clear-focal");
    assert.ok(showAllBtn);
    showAllBtn.props.onClick();
    assert.deepEqual(focusedNodeIds, ["spec-lineage", null]);
    assert.equal(
      cardElement(mounted, "glossary-terms").props["data-flow-state"],
      "idle",
    );
  });
});

describe("System flow resilience, localization & Arc token/source purity (WOS-29)", () => {
  it("renders synchronous loading (with unresolved focal fallback), empty, UNIMPLEMENTED, and INTERNAL_ERROR retry states", async () => {
    // Synchronous loading state with unresolved `focalNodeId` (shell compatibility)
    const { mounted: loadingMount, calls: loadingCalls } = mountLineage({
      focalNodeId: "arch-dsh-plugin-contracts",
      catalogIndex: new Map(),
    });
    assert.equal(loadingCalls.length, 0);
    assert.equal(
      lineageSection(loadingMount).props["data-wikiweb-state"],
      "loading",
    );
    assert.match(
      loadingMount.textContent(lineageSection(loadingMount)),
      /arch-dsh-plugin-contracts/,
    );

    // Empty state
    const emptyResult: GraphImpactResult = {
      ...GRAPH_RESULT,
      nodes: [],
      edges: [],
      anomalies: {
        stalenessCascades: [],
        unresolvedContradictions: [],
        supersededTombstones: [],
        unaddressedProblemIds: [],
      },
    };
    const { mounted: emptyMounted } = mountLineage({
      respond: (call) =>
        Response.json({ ok: true, id: call.id, result: emptyResult }),
    });
    await emptyMounted.flushEffects();
    assert.equal(
      lineageSection(emptyMounted).props["data-wikiweb-state"],
      "empty",
    );
    assert.ok(emptyMounted.findByAttr("data-lineage-empty", "true"));

    // UNIMPLEMENTED -> INTERNAL_ERROR -> ready recovery
    let attempts = 0;
    const { mounted } = mountLineage({
      respond: (call) => {
        attempts += 1;
        if (attempts === 1) {
          return Response.json(
            {
              ok: false,
              id: call.id,
              error: { code: "UNIMPLEMENTED", message: "Awaiting host" },
            },
            { status: 501 },
          );
        }
        if (attempts === 2) {
          return Response.json(
            {
              ok: false,
              id: call.id,
              error: { code: "INTERNAL_ERROR", message: "graph index offline" },
            },
            { status: 500 },
          );
        }
        return defaultRespond(call);
      },
    });
    await mounted.flushEffects();

    const notice = mounted.findByAttr("data-wikiweb-notice", "unimplemented");
    assert.ok(notice);
    assert.equal(notice.props["data-error-code"], "UNIMPLEMENTED");

    mounted.findByAttr("data-action", "retry")!.props.onClick();
    await mounted.flushEffects();

    const alert = mounted.find((el) => el.props.role === "alert");
    assert.ok(alert);
    assert.equal(alert.props["data-error-code"], "INTERNAL_ERROR");

    mounted.findByAttr("data-action", "retry")!.props.onClick();
    await mounted.flushEffects();
    assert.equal(lineageSection(mounted).props["data-wikiweb-state"], "ready");
  });

  it("enforces 100% --dsw-alias-* Light/Dark token purity, 400/500 font weights, concentric 13px/20px radii, and en/zh localization", async () => {
    const sourceFiles = fs
      .readdirSync(LINEAGE_SOURCE_DIR)
      .filter((entry) => entry.endsWith(".ts") || entry.endsWith(".tsx"))
      .sort();
    assert.ok(sourceFiles.includes("index.tsx"));
    assert.ok(sourceFiles.includes("geometry.ts"));
    assert.ok(sourceFiles.includes("model.ts"));
    assert.ok(sourceFiles.includes("styles.ts"));

    for (const fileName of sourceFiles) {
      const source = fs.readFileSync(
        path.join(LINEAGE_SOURCE_DIR, fileName),
        "utf8",
      );
      assert.equal(
        /#[0-9a-fA-F]{3,8}\b/.test(source),
        false,
        `${fileName} must not contain hardcoded hex colors`,
      );
      assert.equal(
        /\b(?:rgba?|hsla?)\s*\(/.test(source),
        false,
        `${fileName} must not contain rgb()/hsl() color literals`,
      );
      assert.equal(
        /@deepseek-ai\/dsh-client-ui-/.test(source),
        false,
        `${fileName} must not import internal DSH UI primitive modules`,
      );
      assert.equal(
        /from\s+["']node:[^"']+["']/.test(source),
        false,
        `${fileName} must not import node:* builtins`,
      );
      assert.equal(
        /\brequire\s*\(/.test(source),
        false,
        `${fileName} must not call require()`,
      );

      for (const match of source.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
        const specifier = match[1] ?? "";
        assert.ok(
          specifier.endsWith(".js"),
          `${fileName}: relative import "${specifier}" must end in .js`,
        );
      }
    }

    // Strict CSS invariants from `spec-human-ui-and-reading-ergonomics`, `WOS-29` & `WOS-39`
    assert.equal(FLOW_COLUMN_GAP_PX, 56);
    assert.match(LINEAGE_VIEW_CSS, /\.ww-flow-columns[\s\S]*?gap:\s*56px/);
    assert.match(LINEAGE_VIEW_CSS, /\.ww-flow-edge\[data-flow-edge-state="active"\][\s\S]*?stroke:\s*var\(--ww-accent\)/);
    assert.match(LINEAGE_VIEW_CSS, /\.ww-flow-node-focused[\s\S]*?border-color:\s*var\(--ww-accent\)/);
    assert.match(LINEAGE_VIEW_CSS, /\.ww-flow-node-connected[\s\S]*?background:\s*var\(--ww-accent-subtle\)/);
    assert.equal(
      LINEAGE_VIEW_CSS.includes("--dsw-alias-button-primary-fill"),
      false,
      "LINEAGE_VIEW_CSS must use semantic --ww-accent rather than monochrome --dsw-alias-button-primary-fill",
    );
    assert.equal(
      LINEAGE_VIEW_CSS.includes("--dsw-alias-brand-primary"),
      false,
      "LINEAGE_VIEW_CSS must use semantic --ww-accent rather than monochrome --dsw-alias-brand-primary",
    );
    assert.match(LINEAGE_VIEW_CSS, /stroke-width:\s*2\.2/);
    assert.match(LINEAGE_VIEW_CSS, /opacity:\s*0\.32/);
    assert.match(LINEAGE_VIEW_CSS, /--ww-radius-surface:\s*20px/);
    assert.match(LINEAGE_VIEW_CSS, /--ww-flow-card-radius:\s*13px/);
    assert.equal(
      /text-transform\s*:\s*uppercase/i.test(LINEAGE_VIEW_CSS),
      false,
      "LINEAGE_VIEW_CSS must have zero uppercase text-transform",
    );

    // Only 400 and 500 font weights allowed
    for (const match of LINEAGE_VIEW_CSS.matchAll(/font-weight\s*:\s*([^;]+);/g)) {
      const value = (match[1] ?? "").trim();
      assert.ok(
        value === "400" ||
          value === "500" ||
          value === "var(--ww-weight-regular, 400)" ||
          value === "var(--ww-weight-medium, 500)",
        `Disallowed font-weight "${value}" in LINEAGE_VIEW_CSS (only 400/500 permitted)`,
      );
    }

    // Zero em dashes in UI chrome dictionaries
    for (const [key, msg] of Object.entries(enLineageMessages)) {
      assert.equal(
        msg.includes("—"),
        false,
        `enLineageMessages.${key} must not contain em dashes`,
      );
    }
    for (const [key, msg] of Object.entries(zhLineageMessages)) {
      assert.equal(
        msg.includes("—"),
        false,
        `zhLineageMessages.${key} must not contain em dashes`,
      );
    }

    // Verify `en` fallback & `zh` localization
    const en = createLineageTranslator((key) => `shell:${key}:{count}`, "en");
    assert.equal(en("viewTitle"), "System flow");
    assert.equal(en("missingKey", { count: 5 }), "shell:missingKey:5");

    const { mounted: mountedZh } = mountLineage({ locale: "zh-CN" });
    await mountedZh.flushEffects();
    const zhText = mountedZh.textContent(lineageSection(mountedZh));
    assert.match(zhText, /系统流向/);
    assert.match(zhText, /核心基础/);
    assert.match(zhText, /关键决策/);
    assert.match(zhText, /在线系统/);
    assert.match(zhText, /运行护栏/);
    assert.match(zhText, /阅读文档/);
  });

  it("excludes linked foreign docs from column cards and renders quiet external-reference chips (D021 §3.4)", async () => {
    const foreignNode: LineageGraphNode = {
      id: "D003-api-tokens",
      title: "D003: API token handling",
      type: "decision",
      layer: "choices",
      status: "ratified-decision",
      scopes: [],
      inherited: true,
      workspaceId: "acme-org",
      isLocal: false,
      owningWorkspaceName: "Acme Org",
      owningWorkspacePath: "/Users/test/AcmeOrg",
      needsReview: false,
      hopDistance: 1,
      workRefUris: [],
    };
    const localNode: LineageGraphNode = {
      id: "spec-local-auth",
      title: "Local Auth Spec",
      type: "spec",
      layer: "what-and-how",
      status: "active-truth",
      scopes: [],
      inherited: false,
      workspaceId: "wikiwiz",
      isLocal: true,
      needsReview: false,
      hopDistance: 0,
      workRefUris: [],
    };
    const { mounted } = mountLineage({
      respond: (call) =>
        Response.json({
          ok: true,
          id: call.id,
          result: {
            ...GRAPH_RESULT,
            nodes: [localNode, foreignNode],
            edges: [
              {
                sourceId: "spec-local-auth",
                verb: "derives-from",
                targetId: "D003-api-tokens",
                isExternalUri: false,
                ordinal: 0,
              },
            ],
          },
        }),
    });
    await mounted.flushEffects();

    assert.ok(mounted.findByAttr("data-flow-card", "spec-local-auth"));
    assert.equal(mounted.findByAttr("data-flow-card", "D003-api-tokens"), null);
    const chip = mounted.findByAttr("data-flow-foreign-chip", "D003-api-tokens");
    assert.ok(chip, "linked foreign node must render as a quiet external-reference chip");
    assert.match(mounted.textContent(chip), /\(Acme Org ↗\)/);
  });
});
