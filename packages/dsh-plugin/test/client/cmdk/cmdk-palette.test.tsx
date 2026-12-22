/**
 * Offline unit tests for the floating `⌘K` Dual-Mode Palette (`WOS-30`).
 *
 * Covers `D005` §4 and `WOS-37`: global `/` + `Mod+Shift+K` opening (never hijacking typing),
 * grouped search + quick actions, debounced (`80ms`) `nodes.list` FTS5 body matches with their
 * 1-line `snippet`, gliding `ArrowUp`/`ArrowDown` selection with `Enter` execution,
 * `Escape`/backdrop close, `Tab` / `?` Cited Answer mode over `search.askCited`, the honest
 * `passages-only` receipt when no model route is active, and citation-span highlighting.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type JSX, useState } from "react";
import { createWikiWizRpcClient } from "../../../src/client/shell/rpc-client.js";
import { CmdkPalette } from "@wikiwiz/ui/views/cmdk";
import { normalizeFtsSnippet } from "@wikiwiz/ui/views/cmdk/model.js";
import {
  CMDK_GROUP_HEADING_HEIGHT_PX,
  CMDK_ROW_HEIGHT_PX,
} from "@wikiwiz/ui/views/cmdk/styles.js";
import type {
  AiChatHandoffPayload,
  CitedSourceSpan,
  NodeCatalogItem,
  SearchAskCitedResult,
} from "../../../src/contracts/rpc.js";
import type { CmdkPaletteProps, WikiWizDraftSeed } from "../../../src/contracts/views.js";
import type { WikiWebActiveScope, WikiWizRpcClient } from "../../../src/contracts/views.js";
import { measureToolPrunerBudget } from "../../../src/contracts/dsh-sdk.js";
import {
  mountTestComponent,
  type MountedTestTree,
  type RenderedElementNode,
} from "../../helpers/vnode-harness.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SCOPE: WikiWebActiveScope = {
  mode: "workspace",
  workspacePath: "/Users/test/WizOS/WikiWiz",
  workspaceSummary: null,
};

function makeCatalogItem(
  nodeId: string,
  title: string,
  type: NodeCatalogItem["type"],
  overrides: Partial<NodeCatalogItem> = {},
): NodeCatalogItem {
  return {
    id: nodeId,
    title,
    type,
    layer: "choices",
    status: type === "decision" ? "ratified-decision" : "active-truth",
    delivery: "shipped",
    owners: ["john"],
    scopes: ["domain:dsh-plugin"],
    invariants: {},
    needsReview: false,
    inherited: false,
    workspaceId: "wikiwiz",
    relativePath: `wiki/${nodeId}.md`,
    contentSha256: "a".repeat(64),
    governanceZone: "human-ratified",
    l0Signature: "",
    l0Tokens: 20,
    l1Tokens: 80,
    l2Tokens: 340,
    outboundEdgeCount: 1,
    inboundEdgeCount: 1,
    ...overrides,
  };
}

const CATALOG: readonly NodeCatalogItem[] = [
  makeCatalogItem("D005-calm-two-mode-spine", "D005: One calm place", "decision"),
  makeCatalogItem("spec-human-ui", "Human-first UI spec", "spec"),
  makeCatalogItem("arch-dsh-plugin-contracts", "DSH plugin contracts", "architecture"),
  makeCatalogItem("landmine-pruner", "Landmine: 8,192-char pruner", "landmine"),
  makeCatalogItem("ng-v1-cut-line", "Non-goal: v1 cut line", "non-goal"),
  makeCatalogItem("vision-wikiwiz", "Why WikiWiz exists", "vision"),
  makeCatalogItem("bet-future-ui", "Future direction bet", "strategic-bet", {
    delivery: "planned",
  }),
  makeCatalogItem("note-raw-hunch", "Note: unratified hunch", "note"),
];

const SOURCE_ONE: CitedSourceSpan = {
  citationNumber: 1,
  nodeId: "landmine-pruner",
  title: "Landmine: 8,192-char pruner",
  type: "landmine",
  status: "active-truth",
  delivery: "shipped",
  excerpt: "Tool results above 8,192 characters lose their middle.",
};

const SOURCE_TWO: CitedSourceSpan = {
  citationNumber: 2,
  nodeId: "spec-human-ui",
  title: "Human-first UI spec",
  type: "spec",
  status: "active-truth",
  delivery: "shipped",
  excerpt: "Reading measures stay near 68ch with quiet chrome.",
};

const ASK_RESULT: SearchAskCitedResult = {
  workspaceId: "wikiwiz",
  query: "pruner",
  sentences: [
    {
      sentenceIndex: 0,
      text: "Tool results are pruned above 8,192 characters.",
      citations: [SOURCE_ONE],
      citationNumbers: [1],
    },
    {
      sentenceIndex: 1,
      text: "Reading measures stay near 68ch.",
      citations: [SOURCE_TWO],
      citationNumbers: [2],
    },
  ],
  sources: [SOURCE_ONE, SOURCE_TWO],
  answerText:
    "Tool results are pruned above 8,192 characters [1]. Reading measures stay near 68ch [2].",
  empty: false,
  prunerBudget: measureToolPrunerBudget("a short answer"),
};

const EMPTY_ASK_RESULT: SearchAskCitedResult = {
  workspaceId: "wikiwiz",
  query: "zzz",
  sentences: [],
  sources: [],
  answerText: "",
  empty: true,
  prunerBudget: measureToolPrunerBudget("{}"),
};

interface CapturedCall {
  readonly method: string;
  readonly params: Record<string, any>;
}

interface MockRpcOptions {
  readonly askResult?: SearchAskCitedResult;
  readonly askError?: { readonly code: string; readonly message: string };
  /** `WOS-37`: FTS5 body matches returned from `nodes.list` while typing. */
  readonly nodesListItems?: readonly NodeCatalogItem[];
  readonly nodesListError?: { readonly code: string; readonly message: string };
  readonly handoffResult?: {
    readonly dispatched: boolean;
    readonly plane: "coding-agent-handoff" | "rules-only";
    readonly mode: "host-agent" | "chat-message" | "clipboard-fallback" | "unsupported";
    readonly message: string;
    readonly copyablePrompt?: string;
  };
}

function createMockRpc(options: MockRpcOptions = {}): {
  readonly client: WikiWizRpcClient;
  readonly calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const client = createWikiWizRpcClient({
    fetchImpl: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        id: string;
        method: string;
        params: Record<string, any>;
      };
      calls.push({ method: body.method, params: body.params });
      if (body.method === "nodes.list") {
        if (options.nodesListError !== undefined) {
          return Response.json(
            { ok: false, id: body.id, error: options.nodesListError },
            { status: 400 },
          );
        }
        const items = options.nodesListItems ?? [];
        return Response.json({
          ok: true,
          id: body.id,
          result: {
            workspaceId: "wikiwiz",
            sourceRef: "refs/heads/main",
            commitSha: null,
            totalCount: items.length,
            items,
          },
        });
      }
      if (body.method === "search.askCited") {
        if (options.askError !== undefined) {
          return Response.json(
            { ok: false, id: body.id, error: options.askError },
            { status: 400 },
          );
        }
        return Response.json({
          ok: true,
          id: body.id,
          result: options.askResult ?? ASK_RESULT,
        });
      }
      if (body.method === "ai.handoffAction") {
        return Response.json({
          ok: true,
          id: body.id,
          result: options.handoffResult ?? {
            dispatched: true,
            plane: "coding-agent-handoff",
            mode: "chat-message",
            message: "Sent to chat",
          },
        });
      }
      return Response.json(
        { ok: false, id: body.id, error: { code: "UNKNOWN_METHOD", message: body.method } },
        { status: 400 },
      );
    },
  });
  return { client, calls };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface PaletteHarnessState {
  closeCount: number;
}

interface PaletteHarnessProps extends CmdkPaletteProps {
  readonly harness: PaletteHarnessState;
}

/** Mirrors the shell's controlled `open` prop: `onClose` echoes back into local state. */
function PaletteHarness(props: PaletteHarnessProps): JSX.Element {
  const [open, setOpen] = useState<boolean>(props.open);
  return (
    <CmdkPalette
      {...props}
      open={open}
      onClose={() => {
        props.harness.closeCount += 1;
        props.onClose();
        setOpen(false);
      }}
    />
  );
}

interface PaletteSpies {
  readonly selected: string[];
  readonly modes: string[];
  readonly scratchNotes: (WikiWizDraftSeed | undefined)[];
  harvesterRuns: number;
  agentViews: number;
}

function createSpies(): PaletteSpies {
  return {
    selected: [],
    modes: [],
    scratchNotes: [],
    harvesterRuns: 0,
    agentViews: 0,
  };
}

interface MountedPalette {
  readonly mounted: MountedTestTree<Record<string, any>>;
  readonly spies: PaletteSpies;
  readonly harness: PaletteHarnessState;
}

interface PaletteMountExtras {
  readonly onJumpToWorkspace?: (workspacePath: string, nodeId?: string) => void;
  readonly onHandoffAction?: (handoff: AiChatHandoffPayload) => void | Promise<void>;
}

async function mountPalette(
  client: WikiWizRpcClient,
  overrides: Partial<CmdkPaletteProps> & PaletteMountExtras = {},
): Promise<MountedPalette> {
  const spies = createSpies();
  const harness: PaletteHarnessState = { closeCount: 0 };
  const props: Record<string, any> = {
    open: true,
    onClose: () => undefined,
    rpc: client,
    scope: SCOPE,
    catalogItems: CATALOG,
    locale: "en",
    t: (key: string) => key,
    onSelectDocument: (nodeId: string) => spies.selected.push(nodeId),
    onSwitchCanvasMode: (mode: string) => spies.modes.push(mode),
    onCreateScratchNote: (seed?: WikiWizDraftSeed) => spies.scratchNotes.push(seed),
    onRunHarvesterNow: () => {
      spies.harvesterRuns += 1;
    },
    onOpenAgentView: () => {
      spies.agentViews += 1;
    },
    ...overrides,
    harness,
  };
  const mounted = mountTestComponent<Record<string, any>>(
    (raw) => PaletteHarness(raw as unknown as PaletteHarnessProps),
    props,
  );
  await settle(mounted);
  return { mounted, spies, harness };
}

async function settle(mounted: MountedTestTree<Record<string, any>>): Promise<void> {
  for (let pass = 0; pass < 5; pass += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    await mounted.flushEffects();
  }
}

function dialog(mounted: MountedTestTree<Record<string, any>>): RenderedElementNode {
  const node = mounted.findByAttr("data-wikiweb-view", "cmdk");
  assert.ok(node, "the ⌘K dialog must be rendered");
  return node;
}

function input(mounted: MountedTestTree<Record<string, any>>): RenderedElementNode {
  const node = mounted.findByAttr("data-cmdk-input", "true");
  assert.ok(node, "the palette input must be rendered");
  return node;
}

function pressDialogKey(
  mounted: MountedTestTree<Record<string, any>>,
  key: string,
  shiftKey = false,
): void {
  let defaultPrevented = false;
  dialog(mounted).props.onKeyDown({
    key,
    shiftKey,
    metaKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    preventDefault() {
      defaultPrevented = true;
    },
  });
  assert.equal(defaultPrevented, true, `dialog must claim ${key}`);
}

function typeQuery(mounted: MountedTestTree<Record<string, any>>, value: string): void {
  input(mounted).props.onChange({ currentTarget: { value } });
}

function rows(mounted: MountedTestTree<Record<string, any>>): RenderedElementNode[] {
  return mounted.findAll((el) => typeof el.props["data-cmdk-row-id"] === "string");
}

function activeRowId(mounted: MountedTestTree<Record<string, any>>): string | null {
  for (const node of mounted.findAll((el) => el.props["data-active"] === "true")) {
    const rowId = node.props["data-cmdk-row-id"];
    if (typeof rowId === "string") {
      return rowId;
    }
  }
  return null;
}

function rowById(
  mounted: MountedTestTree<Record<string, any>>,
  rowId: string,
): RenderedElementNode {
  const node = mounted.findByAttr("data-cmdk-row-id", rowId);
  assert.ok(node, `expected row ${rowId}`);
  return node;
}

/**
 * Installs a minimal `window` with a real `keydown` listener registry so the palette's
 * global `Cmd+K` opener can be exercised offline (`node --test` has no DOM).
 */
function installFakeWindow(): {
  readonly dispatch: (event: Record<string, unknown>) => void;
  readonly restore: () => void;
  readonly listenerCount: () => number;
} {
  const listeners: Array<(event: any) => void> = [];
  (globalThis as any).window = {
    addEventListener(type: string, handler: (event: any) => void) {
      if (type === "keydown") {
        listeners.push(handler);
      }
    },
    removeEventListener(type: string, handler: (event: any) => void) {
      if (type !== "keydown") {
        return;
      }
      const index = listeners.indexOf(handler);
      if (index >= 0) {
        listeners.splice(index, 1);
      }
    },
  };
  return {
    dispatch(event) {
      for (const listener of [...listeners]) {
        listener({
          metaKey: false,
          ctrlKey: false,
          preventDefault() {},
          ...event,
        });
      }
    },
    restore() {
      delete (globalThis as any).window;
    },
    listenerCount() {
      return listeners.length;
    },
  };
}

// ---------------------------------------------------------------------------
// Search & command mode
// ---------------------------------------------------------------------------

describe("CmdkPalette — search & command mode", () => {
  it("stays hidden while closed and appears when the shell opens it", async () => {
    const { client } = createMockRpc();
    const closed = await mountPalette(client, { open: false });
    assert.equal(closed.mounted.findByAttr("data-wikiweb-view", "cmdk"), null);
    closed.mounted.unmount();

    const opened = await mountPalette(client, { open: true });
    assert.ok(opened.mounted.findByAttr("data-wikiweb-view", "cmdk"));
    // Empty query is a quiet action launcher: zero "0 results" counter, exact D009 action labels,
    // and pressing Tab enters the Cited Answer idle prompt.
    assert.equal(
      opened.mounted.findAll((el) => "data-cmdk-match-count" in el.props).length,
      0,
      "empty `/` search must not display '0 results'",
    );
    assert.match(
      opened.mounted.textContent(rowById(opened.mounted, "action:new-scratch-note")),
      /New working note/,
    );
    assert.match(
      opened.mounted.textContent(rowById(opened.mounted, "action:switch-system-flow")),
      /Switch to System flow/,
    );
    assert.match(
      opened.mounted.textContent(rowById(opened.mounted, "action:run-harvester-now")),
      /Run Sweeper now/,
    );
    pressDialogKey(opened.mounted, "Tab");
    assert.equal(dialog(opened.mounted).props["data-cmdk-mode"], "ask");
    opened.mounted.unmount();
  });

  it("opens from `/` and `Mod+Shift+K` while never hijacking `/` typed into a text field", async () => {
    const fake = installFakeWindow();
    try {
      const { client } = createMockRpc();
      const { mounted } = await mountPalette(client, { open: false });
      assert.equal(fake.listenerCount(), 1, "palette owns exactly one keydown listener");
      assert.equal(mounted.findByAttr("data-wikiweb-view", "cmdk"), null);

      // `WOS-37` retired the `Mod+K` chord: plain `k` (and legacy `Mod+K`) no longer open.
      fake.dispatch({ key: "k" });
      assert.equal(mounted.findByAttr("data-wikiweb-view", "cmdk"), null);
      fake.dispatch({ key: "k", ctrlKey: true });
      assert.equal(
        mounted.findByAttr("data-wikiweb-view", "cmdk"),
        null,
        "the legacy Ctrl+K chord must not open the palette anymore",
      );

      // A bare `/` opens it from the document body.
      fake.dispatch({ key: "/", target: { tagName: "BODY" } });
      assert.ok(mounted.findByAttr("data-wikiweb-view", "cmdk"), "/ opens the palette");
      await mounted.flushEffects();

      // `/` toggles closed again, mirroring the previous chord's behaviour.
      fake.dispatch({ key: "/", target: { tagName: "BODY" } });
      assert.equal(mounted.findByAttr("data-wikiweb-view", "cmdk"), null);

      mounted.unmount();
      assert.equal(fake.listenerCount(), 0, "unmount removes the global listener");
    } finally {
      fake.restore();
    }
  });

  it("ignores `/` inside input, textarea, select, and contenteditable targets", async () => {
    const fake = installFakeWindow();
    try {
      const { client } = createMockRpc();
      const { mounted } = await mountPalette(client, { open: false });

      const editableTargets: Array<Record<string, unknown>> = [
        { tagName: "INPUT" },
        { tagName: "TEXTAREA" },
        { tagName: "SELECT" },
        { tagName: "DIV", getAttribute: (name: string) => (name === "contenteditable" ? "true" : null) },
        {
          tagName: "SPAN",
          parentElement: {
            tagName: "DIV",
            getAttribute: (name: string) => (name === "contenteditable" ? "true" : null),
          },
        },
      ];

      for (const target of editableTargets) {
        fake.dispatch({ key: "/", target });
        assert.equal(
          mounted.findByAttr("data-wikiweb-view", "cmdk"),
          null,
          "`/` typed into a text-entry surface must never open the palette",
        );
      }

      // The deliberate `Mod+Shift+K` chord still works from inside an editor.
      fake.dispatch({
        key: "K",
        metaKey: true,
        shiftKey: true,
        target: { tagName: "TEXTAREA" },
      });
      assert.ok(
        mounted.findByAttr("data-wikiweb-view", "cmdk"),
        "Cmd+Shift+K opens the palette from anywhere",
      );
      await mounted.flushEffects();

      fake.dispatch({ key: "k", ctrlKey: true, shiftKey: true });
      assert.equal(
        mounted.findByAttr("data-wikiweb-view", "cmdk"),
        null,
        "Ctrl+Shift+K closes the palette",
      );

      mounted.unmount();
    } finally {
      fake.restore();
    }
  });

  it("closes from the global Escape safety net", async () => {
    const fake = installFakeWindow();
    try {
      const { client } = createMockRpc();
      const { mounted, harness } = await mountPalette(client);
      fake.dispatch({ key: "Escape" });
      assert.equal(harness.closeCount, 1);
      assert.equal(mounted.findByAttr("data-wikiweb-view", "cmdk"), null);
      mounted.unmount();
    } finally {
      fake.restore();
    }
  });

  it("groups catalog documents into Foundations, Live systems, Decisions, Guardrails, and Future direction", async () => {
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client);
    // `D009`: document chapters appear only once the reader types a query.
    typeQuery(mounted, "i");

    const groupOrder = mounted
      .findAll((el) => typeof el.props["data-cmdk-group"] === "string")
      .map((el) => el.props["data-cmdk-group"]);
    assert.deepEqual(
      groupOrder.slice(1),
      ["why-we-build", "live-systems", "decisions", "guardrails", "future-direction"],
      "document chapters follow the updated spine reading order after quick actions",
    );

    assert.equal(
      rowById(mounted, "doc:D005-calm-two-mode-spine").props["data-cmdk-group-row"],
      "decisions",
    );
    assert.equal(
      rowById(mounted, "doc:landmine-pruner").props["data-cmdk-group-row"],
      "guardrails",
    );
    assert.equal(
      rowById(mounted, "doc:spec-human-ui").props["data-cmdk-group-row"],
      "live-systems",
    );
    assert.equal(
      rowById(mounted, "doc:vision-wikiwiz").props["data-cmdk-group-row"],
      "why-we-build",
    );
    assert.equal(
      rowById(mounted, "doc:bet-future-ui").props["data-cmdk-group-row"],
      "future-direction",
    );
    assert.equal(
      rowById(mounted, "doc:note-raw-hunch").props["data-cmdk-group-row"],
      "live-systems",
      "working notes stay discoverable through the nearest flow chapter",
    );

    mounted.unmount();
  });

  it("routes shipped strategic bets to Foundations while keeping planned, in-progress, and unset bets in Future direction (WOS-193)", async () => {
    const shippedCatalog: readonly NodeCatalogItem[] = [
      ...CATALOG,
      makeCatalogItem(
        "bet-shipped-onboarding",
        "Strategic Bet: Existing-project onboarding",
        "strategic-bet",
        { delivery: "shipped" },
      ),
      makeCatalogItem(
        "bet-active-search",
        "Strategic Bet: Active search polish",
        "strategic-bet",
        { delivery: "in-progress" },
      ),
      makeCatalogItem(
        "bet-unset-delivery",
        "Strategic Bet: Unset delivery bet",
        "strategic-bet",
        { delivery: undefined },
      ),
    ];
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client, { catalogItems: shippedCatalog });

    typeQuery(mounted, "bet");
    assert.equal(
      rowById(mounted, "doc:bet-shipped-onboarding").props["data-cmdk-group-row"],
      "why-we-build",
      "shipped strategic bets graduate into Foundations in CmdkPalette",
    );
    assert.equal(
      rowById(mounted, "doc:bet-future-ui").props["data-cmdk-group-row"],
      "future-direction",
      "planned strategic bets stay in Future direction",
    );
    assert.equal(
      rowById(mounted, "doc:bet-active-search").props["data-cmdk-group-row"],
      "future-direction",
      "in-progress strategic bets stay in Future direction",
    );
    assert.equal(
      rowById(mounted, "doc:bet-unset-delivery").props["data-cmdk-group-row"],
      "future-direction",
      "unset-delivery strategic bets stay in Future direction",
    );

    mounted.unmount();
  });

  it("renders every quick action exactly once and dispatches to the shell", async () => {
    const { client } = createMockRpc();
    const { mounted, spies, harness } = await mountPalette(client);

    const actions = mounted.findAll((el) => el.props["data-cmdk-row-kind"] === "action");
    assert.equal(actions.length, 3, "only the 3 non-document quick actions remain (`D009`)");
    assert.ok(mounted.findByAttr("data-cmdk-group", "actions"));

    rowById(mounted, "action:new-scratch-note").props.onClick();
    assert.equal(spies.scratchNotes.length, 1);
    assert.equal(spies.scratchNotes[0]?.suggestedType, "note");
    assert.equal(harness.closeCount, 1, "executing an action closes the palette");
    mounted.unmount();

    const flow = await mountPalette(client);
    rowById(flow.mounted, "action:switch-system-flow").props.onClick();
    assert.deepEqual(flow.spies.modes, ["flow"]);
    flow.mounted.unmount();

    const harvester = await mountPalette(client);
    rowById(harvester.mounted, "action:run-harvester-now").props.onClick();
    assert.equal(harvester.spies.harvesterRuns, 1);
    harvester.mounted.unmount();

    // `D009` / `WOS-60`: `Open Agent view` is retired from the palette entirely.
    assert.equal(mounted.findByAttr("data-cmdk-row-id", "action:open-agent-view"), null);
    assert.equal(spies.agentViews, 0);
  });

  it("filters by title, node id, and type with case-insensitive token matching", async () => {
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client);

    typeQuery(mounted, "PRUNER");
    assert.deepEqual(
      rows(mounted).map((el) => el.props["data-cmdk-row-id"]),
      ["doc:landmine-pruner"],
    );

    typeQuery(mounted, "decision");
    assert.ok(
      rows(mounted).some(
        (el) => el.props["data-cmdk-row-id"] === "doc:D005-calm-two-mode-spine",
      ),
      "type matching finds decisions",
    );

    typeQuery(mounted, "zzzz");
    assert.equal(rows(mounted).length, 0);
    assert.match(
      mounted.textContent(mounted.findByAttr("data-cmdk-empty", "true")),
      /No documents match/,
    );

    mounted.unmount();
  });

  it("glides the selection highlight by whole rows and wraps around", async () => {
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client);

    assert.equal(activeRowId(mounted), "action:new-scratch-note", "first row starts active");
    const firstGlide = mounted.findByAttr("data-cmdk-highlight", "true");
    assert.equal(firstGlide?.props["data-cmdk-highlight-index"], 0);
    assert.equal(
      firstGlide?.props["data-cmdk-highlight-offset"],
      CMDK_GROUP_HEADING_HEIGHT_PX,
      "the first row sits below its group heading",
    );

    pressDialogKey(mounted, "ArrowDown");
    assert.equal(activeRowId(mounted), "action:switch-system-flow");
    assert.equal(
      mounted.findByAttr("data-cmdk-highlight", "true")?.props["data-cmdk-highlight-offset"],
      CMDK_GROUP_HEADING_HEIGHT_PX + CMDK_ROW_HEIGHT_PX,
      "the highlight glides by exactly one row height",
    );

    pressDialogKey(mounted, "ArrowUp");
    assert.equal(activeRowId(mounted), "action:new-scratch-note");

    pressDialogKey(mounted, "ArrowUp");
    assert.equal(
      activeRowId(mounted),
      rows(mounted).at(-1)?.props["data-cmdk-row-id"],
      "ArrowUp wraps to the last row",
    );

    pressDialogKey(mounted, "ArrowDown");
    assert.equal(activeRowId(mounted), "action:new-scratch-note", "ArrowDown wraps to the top");

    // Moving past a group heading accounts for its fixed height, so the glide lands exactly
    // on the row box rather than drifting one heading per group.
    typeQuery(mounted, "landmine");
    assert.deepEqual(
      rows(mounted).map((el) => el.props["data-cmdk-row-id"]),
      ["doc:landmine-pruner"],
    );
    assert.equal(
      mounted.findByAttr("data-cmdk-highlight", "true")?.props["data-cmdk-highlight-offset"],
      CMDK_GROUP_HEADING_HEIGHT_PX,
      "a single match offsets by its group heading only",
    );

    mounted.unmount();
  });

  it("executes the active row with Enter and closes", async () => {
    const { client } = createMockRpc();
    const { mounted, spies, harness } = await mountPalette(client);

    typeQuery(mounted, "pruner");
    assert.equal(activeRowId(mounted), "doc:landmine-pruner");

    pressDialogKey(mounted, "Enter");
    assert.deepEqual(spies.selected, ["landmine-pruner"]);
    assert.equal(harness.closeCount, 1);
    assert.equal(mounted.findByAttr("data-wikiweb-view", "cmdk"), null, "Enter closes the palette");

    mounted.unmount();
  });

  it("closes on Escape and on backdrop click", async () => {
    const { client } = createMockRpc();
    const escape = await mountPalette(client);
    pressDialogKey(escape.mounted, "Escape");
    assert.equal(escape.harness.closeCount, 1);
    assert.equal(escape.mounted.findByAttr("data-wikiweb-view", "cmdk"), null);
    escape.mounted.unmount();

    const backdrop = await mountPalette(client);
    backdrop.mounted.findByAttr("data-cmdk-backdrop", "true")!.props.onClick();
    assert.equal(backdrop.harness.closeCount, 1);
    assert.equal(backdrop.mounted.findByAttr("data-wikiweb-view", "cmdk"), null);
    backdrop.mounted.unmount();
  });

  it("stays a quiet action launcher until the reader types a query (`D009`)", async () => {
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client);

    // Zero document rows at rest: no chapter groups and no `DOCS_PREVIEW_PER_GROUP_LIMIT` previews.
    assert.equal(mounted.findByAttr("data-cmdk-group", "decisions"), null);
    assert.equal(mounted.findByAttr("data-cmdk-group", "live-systems"), null);
    assert.equal(mounted.findByAttr("data-cmdk-group", "guardrails"), null);
    assert.deepEqual(
      rows(mounted).map((el) => el.props["data-cmdk-row-id"]),
      ["action:new-scratch-note", "action:switch-system-flow", "action:run-harvester-now"],
      "only the 3 non-document quick actions render while the query is empty",
    );
    assert.equal(
      rows(mounted).every((el) => el.props["data-cmdk-row-kind"] === "action"),
      true,
      "no document rows may render before the reader types",
    );

    // Typing restores grouped title hits.
    typeQuery(mounted, "pruner");
    assert.ok(
      rows(mounted).some((el) => el.props["data-cmdk-row-id"] === "doc:landmine-pruner"),
      "typing a query surfaces document hits again",
    );

    mounted.unmount();
  });
});

// ---------------------------------------------------------------------------
// Tab Cited Answer mode
// ---------------------------------------------------------------------------

describe("CmdkPalette — Tab Cited Answer mode", () => {
  it("switches on Tab and calls search.askCited with the plain question", async () => {
    const { client, calls } = createMockRpc();
    const { mounted } = await mountPalette(client);

    typeQuery(mounted, "how are tool results pruned");
    pressDialogKey(mounted, "Tab");
    assert.equal(dialog(mounted).props["data-cmdk-mode"], "ask");
    await settle(mounted);

    const askCalls = calls.filter((call) => call.method === "search.askCited");
    assert.equal(askCalls.length, 1);
    assert.equal(askCalls[0]?.params.query, "how are tool results pruned");
    assert.equal(askCalls[0]?.params.scopeMode, "workspace");
    assert.equal(askCalls[0]?.params.workspacePath, SCOPE.workspacePath);

    const sentences = mounted.findAll((el) => typeof el.props["data-cmdk-sentence"] === "number");
    assert.deepEqual(
      sentences.map((el) => el.props["data-cmdk-sentence"]),
      [0, 1],
    );
    assert.match(mounted.textContent(sentences[0]), /pruned above 8,192 characters/);

    const citations = mounted.findAll(
      (el) => typeof el.props["data-cmdk-citation"] === "number",
    );
    assert.deepEqual(
      citations.map((el) => el.props["data-cmdk-citation"]),
      [1, 2],
    );
    assert.equal(mounted.textContent(citations[0]), "[1]");

    const sources = mounted.findAll((el) => typeof el.props["data-cmdk-source"] === "string");
    assert.deepEqual(
      sources.map((el) => el.props["data-cmdk-source"]),
      ["landmine-pruner", "spec-human-ui"],
    );

    mounted.unmount();
  });

  it("routes a `?` question into Cited Answer mode and strips the marker", async () => {
    const { client, calls } = createMockRpc();
    const { mounted } = await mountPalette(client);

    typeQuery(mounted, "?where is the pruner ceiling");
    assert.ok(mounted.findByAttr("data-cmdk-ask-intent", "true"));

    pressDialogKey(mounted, "Enter");
    await settle(mounted);

    assert.equal(dialog(mounted).props["data-cmdk-mode"], "ask");
    assert.equal(
      calls.filter((call) => call.method === "search.askCited").at(-1)?.params.query,
      "where is the pruner ceiling",
    );

    mounted.unmount();
  });

  it("highlights the supported sentence from a citation chip or a source row", async () => {
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client, {
      initialMode: "ask",
      initialQuery: "pruner",
    });

    const sentence = (index: number): RenderedElementNode =>
      mounted.findByAttr("data-cmdk-sentence", index)!;

    assert.equal(sentence(0).props["data-highlighted"], "false");

    const chip = mounted.findByAttr("data-cmdk-citation", 1)!;
    chip.props.onMouseEnter();
    assert.equal(sentence(0).props["data-highlighted"], "true", "[1] highlights sentence 0");
    assert.equal(sentence(1).props["data-highlighted"], "false", "other sentences stay quiet");
    assert.equal(
      mounted.findByAttr("data-cmdk-source", "landmine-pruner")!.props["data-highlighted"],
      "true",
      "the matching source row highlights too",
    );

    chip.props.onMouseLeave();
    assert.equal(sentence(0).props["data-highlighted"], "false");

    const source = mounted.findByAttr("data-cmdk-source", "spec-human-ui")!;
    source.props.onMouseEnter();
    assert.equal(sentence(1).props["data-highlighted"], "true", "source [2] highlights sentence 1");
    assert.equal(sentence(0).props["data-highlighted"], "false");

    source.props.onMouseLeave();
    assert.equal(sentence(1).props["data-highlighted"], "false");

    mounted.unmount();
  });

  it("opens a cited source document and closes", async () => {
    const { client } = createMockRpc();
    const { mounted, spies, harness } = await mountPalette(client, {
      initialMode: "ask",
      initialQuery: "pruner",
    });

    mounted.findByAttr("data-cmdk-source", "landmine-pruner")!.props.onClick();
    assert.deepEqual(spies.selected, ["landmine-pruner"]);
    assert.equal(harness.closeCount, 1);
    assert.equal(mounted.findByAttr("data-wikiweb-view", "cmdk"), null);

    mounted.unmount();
  });

  it("renders an empty-answer notice when no canonical passage matches", async () => {
    const { client } = createMockRpc({ askResult: EMPTY_ASK_RESULT });
    const { mounted } = await mountPalette(client, { initialMode: "ask", initialQuery: "zzz" });

    assert.ok(mounted.findByAttr("data-cmdk-ask-empty", "true"));
    assert.equal(
      mounted.findAll((el) => typeof el.props["data-cmdk-sentence"] === "number").length,
      0,
    );

    mounted.unmount();
  });

  it("surfaces UNIMPLEMENTED cited answers as a friendly notice without raw error codes", async () => {
    const { client } = createMockRpc({
      askError: { code: "UNIMPLEMENTED", message: "search.askCited is not wired" },
    });
    const { mounted } = await mountPalette(client, { initialMode: "ask", initialQuery: "pruner" });

    const errorNotice = mounted.findByAttr("data-cmdk-ask-error", "true");
    assert.ok(errorNotice);
    assert.equal(errorNotice.props["data-error-code"], "UNIMPLEMENTED");
    assert.match(mounted.textContent(errorNotice), /not available right now/i);
    assert.equal(mounted.textContent(errorNotice).includes("UNIMPLEMENTED"), false);

    mounted.unmount();
  });

  it("returns to search mode with Shift+Tab", async () => {
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client, {
      initialMode: "ask",
      initialQuery: "pruner",
    });
    assert.equal(dialog(mounted).props["data-cmdk-mode"], "ask");

    pressDialogKey(mounted, "Tab", true);
    assert.equal(dialog(mounted).props["data-cmdk-mode"], "search");

    mounted.unmount();
  });

  it("keeps a shell-seeded ask query visible", async () => {
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client, {
      initialMode: "ask",
      initialQuery: "reading measure",
    });

    assert.equal(input(mounted).props.value, "reading measure");
    assert.ok(mounted.findByAttr("data-cmdk-ask-query", "reading measure"));

    mounted.unmount();
  });
});

// ---------------------------------------------------------------------------
// `WOS-37` FTS5 body search & passages-only receipts
// ---------------------------------------------------------------------------

function waitMs(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe("CmdkPalette — FTS5 body search & passages-only receipts (`WOS-37`)", () => {
  it("debounces `nodes.list` by 80ms while typing and renders FTS5 body snippets under the title", async () => {
    const ftsItems: readonly NodeCatalogItem[] = [
      makeCatalogItem("note-body-only", "Note: Body-only match", "note", {
        snippet: "…the <b>pruner</b> drops the middle of any long tool result…",
        lexicalScore: 9.5,
      }),
      makeCatalogItem("landmine-pruner", "Landmine: 8,192-char pruner", "landmine", {
        snippet: "\u0001pruner\u0002 budget keeps chrome quiet",
        lexicalScore: 4.1,
      }),
    ];
    const { client, calls } = createMockRpc({ nodesListItems: ftsItems });
    const { mounted } = await mountPalette(client);

    // No full-text query is issued before the user types.
    assert.equal(calls.filter((call) => call.method === "nodes.list").length, 0);

    // Three rapid keystrokes: each scheduled timer must be cleared by the next keystroke, so only
    // the final query survives the 80ms debounce window.
    typeQuery(mounted, "p");
    await mounted.flushEffects();
    typeQuery(mounted, "pr");
    await mounted.flushEffects();
    typeQuery(mounted, "pruner");
    await mounted.flushEffects();

    await waitMs(40);
    assert.equal(
      calls.filter((call) => call.method === "nodes.list").length,
      0,
      "no FTS5 query may fire inside the 80ms debounce window",
    );

    await waitMs(120);
    await settle(mounted);

    const nodesCalls = calls.filter((call) => call.method === "nodes.list");
    assert.equal(
      nodesCalls.length,
      1,
      "rapid keystrokes must coalesce into exactly one FTS5 query",
    );
    assert.equal(nodesCalls[0]?.params.query, "pruner");
    assert.equal(nodesCalls[0]?.params.limit, 24);

    // An FTS5 body match with no title match still surfaces, with its snippet under the title.
    const passageRow = mounted.findByAttr("data-cmdk-row-id", "passage:note-body-only");
    assert.ok(passageRow, "a body-only FTS5 match must still appear in the palette");
    assert.equal(passageRow.props["data-cmdk-row-variant"], "passage");

    const snippet = mounted.findByAttr("data-cmdk-row-snippet", "true");
    assert.ok(snippet, "the FTS5 snippet must render under the row title");
    const snippetText = mounted.textContent(snippet);
    assert.match(snippetText, /pruner drops the middle/);
    assert.ok(!snippetText.includes("<b>"), "FTS5 match markup must be stripped");
    assert.ok(!snippetText.includes("\u0001"), "FTS5 control markers must be stripped");

    const passagesHeading = mounted.findByAttr("data-cmdk-group", "passages");
    assert.ok(passagesHeading, "the *Matching passages* group heading must render");
    assert.match(mounted.textContent(passagesHeading), /Matching passages/);

    // Dedupe: `landmine-pruner` already matches on title and renders in a chapter group, so it
    // never doubles as a passage row.
    assert.ok(
      mounted.findByAttr("data-cmdk-row-id", "doc:landmine-pruner"),
      "the title-matched document renders in its guardrails group",
    );
    assert.equal(
      mounted.findByAttr("data-cmdk-row-id", "passage:landmine-pruner"),
      null,
      "a document already shown in a chapter group must not repeat as a passage row",
    );

    mounted.unmount();
  });

  it("keeps the local grouped results when the FTS5 query fails", async () => {
    const { client } = createMockRpc({
      nodesListError: { code: "SQLITE_ERROR", message: "no such table: nodes_fts" },
    });
    const { mounted } = await mountPalette(client);

    typeQuery(mounted, "pruner");
    await mounted.flushEffects();
    await waitMs(120);
    await settle(mounted);

    assert.equal(
      mounted.findByAttr("data-cmdk-group", "passages"),
      null,
      "a failed FTS5 query must not render an empty passages group",
    );
    const docRows = mounted.findAll((el) =>
      String(el.props["data-cmdk-row-id"] ?? "").startsWith("doc:"),
    );
    assert.ok(docRows.length > 0, "title-based grouped results must survive an FTS5 failure");

    mounted.unmount();
  });

  it("renders honest `passages-only` source cards instead of a synthesized answer when the model is offline", async () => {
    const passagesOnly: SearchAskCitedResult = {
      ...ASK_RESULT,
      sentences: [],
      answerText: "",
      synthesisMode: "passages-only",
    };
    const { client } = createMockRpc({ askResult: passagesOnly });
    const { mounted } = await mountPalette(client, {
      initialMode: "ask",
      initialQuery: "pruner",
    });
    await settle(mounted);

    const answer = mounted.findByAttr("data-cmdk-answer", "true");
    assert.ok(answer);
    assert.equal(answer.props["data-cmdk-synthesis-mode"], "passages-only");
    assert.ok(mounted.findByAttr("data-cmdk-passages-heading", "true"));
    assert.match(
      mounted.textContent(answer),
      /Matching passages \(model offline\)/,
      "the offline receipt must say so plainly",
    );

    // No fabricated prose, no sentence spans, no highlight-hint chrome.
    assert.equal(
      mounted.findAll((el) => el.props.className === "ww-cmdk-answer-prose").length,
      0,
      "passages-only mode must not render synthesized prose",
    );
    assert.equal(
      mounted.findAll((el) => typeof el.props["data-cmdk-sentence"] === "number").length,
      0,
    );

    // The canonical source cards still render and stay openable.
    const sources = mounted.findAll(
      (el) => typeof el.props["data-cmdk-source"] === "string",
    );
    assert.deepEqual(
      sources.map((el) => el.props["data-cmdk-source"]),
      ["landmine-pruner", "spec-human-ui"],
    );

    mounted.unmount();
  });

  it("renders the grounded cited answer when `synthesisMode` is `llm`", async () => {
    const { client } = createMockRpc({
      askResult: { ...ASK_RESULT, synthesisMode: "llm" },
    });
    const { mounted } = await mountPalette(client, {
      initialMode: "ask",
      initialQuery: "pruner",
    });
    await settle(mounted);

    const answer = mounted.findByAttr("data-cmdk-answer", "true");
    assert.ok(answer);
    assert.equal(answer.props["data-cmdk-synthesis-mode"], "llm");
    assert.ok(
      mounted.findAll((el) => el.props.className === "ww-cmdk-answer-prose").length > 0,
    );
    assert.equal(mounted.findByAttr("data-cmdk-passages-heading", "true"), null);

    mounted.unmount();
  });
});

describe("CmdkPalette — formatting hygiene & clickable mode chips (`WOS-129`)", () => {
  it("strips italic, bold-with-glob-code, and clipped FTS5 emphasis markers in normalizeFtsSnippet", () => {
    assert.equal(
      normalizeFtsSnippet("… **Rejected `docs/*.md` 1-for-1** and *important* rule …"),
      "… Rejected docs/*.md 1-for-1 and important rule …",
    );
    assert.equal(
      normalizeFtsSnippet(" … **clipped bold start and *clipped italic end*"),
      "… clipped bold start and clipped italic end",
    );
    assert.equal(
      normalizeFtsSnippet("clipped bold end** … "),
      "clipped bold end …",
    );
    assert.equal(
      normalizeFtsSnippet("… *clipped italic start"),
      "… clipped italic start",
    );
    assert.equal(
      normalizeFtsSnippet("clipped italic end* …"),
      "clipped italic end …",
    );
    assert.equal(
      normalizeFtsSnippet("… *split bold** and **other* …"),
      "… split bold and other …",
    );
    assert.equal(
      normalizeFtsSnippet("Keep `docs/*.md` and 2 * 3 intact"),
      "Keep docs/*.md and 2 * 3 intact",
    );
  });

  it("strips duplicate Strategic Bet prefix from palette document titles", async () => {
    const betCatalog: readonly NodeCatalogItem[] = [
      ...CATALOG,
      makeCatalogItem(
        "bet-workspace-boundaries",
        "Strategic Bet: Workspace Boundaries",
        "strategic-bet",
      ),
    ];
    const { client } = createMockRpc();
    const { mounted } = await mountPalette(client, { catalogItems: betCatalog });

    typeQuery(mounted, "Workspace Boundaries");
    const row = rowById(mounted, "doc:bet-workspace-boundaries");
    assert.match(mounted.textContent(row), /Workspace Boundaries/);
    assert.ok(
      !mounted.textContent(row).includes("Strategic Bet:"),
      "duplicate Strategic Bet: prefix must be stripped from palette row title",
    );

    mounted.unmount();
  });

  it("toggles between Search and Cited answer modes by clicking the mode chip or Tab-to-ask button", async () => {
    const { client, calls } = createMockRpc();
    const { mounted } = await mountPalette(client);

    // 1. Mode chip is an accessible <button type="button"> that toggles search <-> ask.
    const searchChip = mounted.findByAttr("data-cmdk-mode-chip", "search");
    assert.ok(searchChip);
    assert.equal(searchChip.type, "button");
    assert.equal(searchChip.props.type, "button");
    assert.equal(searchChip.props["aria-pressed"], false);

    // Before typing, Tab-to-ask button is hidden; clicking the mode chip toggles to Ask mode.
    assert.equal(mounted.findByAttr("data-cmdk-tab-hint", "true"), null);
    searchChip.props.onClick();
    assert.equal(dialog(mounted).props["data-cmdk-mode"], "ask");

    const askChip = mounted.findByAttr("data-cmdk-mode-chip", "ask");
    assert.ok(askChip);
    assert.equal(askChip.type, "button");
    assert.equal(askChip.props["aria-pressed"], true);

    askChip.props.onClick();
    assert.equal(dialog(mounted).props["data-cmdk-mode"], "search");

    // 2. Typing a query reveals the clickable Tab-to-ask button, which switches to Ask & queries RPC.
    typeQuery(mounted, "how are tool results pruned");
    const tabHintBtn = mounted.findByAttr("data-cmdk-tab-hint", "true");
    assert.ok(tabHintBtn);
    assert.equal(tabHintBtn.type, "button");
    assert.equal(tabHintBtn.props.type, "button");

    tabHintBtn.props.onClick();
    assert.equal(dialog(mounted).props["data-cmdk-mode"], "ask");
    await settle(mounted);

    const askCalls = calls.filter((call) => call.method === "search.askCited");
    assert.equal(askCalls.length, 1);
    assert.equal(askCalls[0]?.params.query, "how are tool results pruned");

    // Keyboard Shift+Tab still switches back cleanly.
    pressDialogKey(mounted, "Tab", true);
    assert.equal(dialog(mounted).props["data-cmdk-mode"], "search");

    mounted.unmount();
  });
});

// ---------------------------------------------------------------------------
// `WOS-141`: Cross-vault search provenance & Plane B `Ask in chat →` handoff
// ---------------------------------------------------------------------------

describe("CmdkPalette — Cross-vault provenance & Plane B handoff (`WOS-141`)", () => {
  it("groups connected hits under `From connected projects` (`zh`: `来自已连接项目`) with provenance badges and 1-click Jump", async () => {
    const orgPath = "/Users/test/WizOS/AcmeOrg";
    const localDoc = makeCatalogItem("spec-local-tokens", "Spec: Local token cache", "spec", {
      isLocal: true,
      owningWorkspaceName: "Mobile App",
      owningWorkspacePath: SCOPE.workspacePath,
    });
    const connectedDoc = makeCatalogItem("D003-org-tokens", "D003: Token rotation policy", "decision", {
      isLocal: false,
      inherited: true,
      owningWorkspaceId: "acme-org",
      owningWorkspaceName: "Acme Org",
      owningWorkspacePath: orgPath,
    });
    const { client } = createMockRpc({ nodesListItems: [localDoc, connectedDoc] });
    const jumped: Array<{ readonly workspacePath: string; readonly nodeId?: string }> = [];

    const { mounted, spies } = await mountPalette(client, {
      scope: {
        ...SCOPE,
        workspaceSummary: {
          workspaceId: "mobile-app",
          name: "Mobile App",
          role: "product-workspace",
          workspacePath: SCOPE.workspacePath ?? "/Users/test/WizOS/WikiWiz",
          canonicalRef: "refs/heads/main",
          commitSha: null,
          inheritedCommitSha: null,
          nodeCount: 2,
          inheritedNodeCount: 1,
          pendingProposalCount: 0,
          needsReviewCount: 0,
          unresolvedMissCount: 0,
        },
      },
      catalogItems: [localDoc, connectedDoc],
      onJumpToWorkspace: (workspacePath, nodeId) =>
        jumped.push(nodeId !== undefined ? { workspacePath, nodeId } : { workspacePath }),
    });

    typeQuery(mounted, "token");
    await settle(mounted);

    const localGroup = mounted.findByAttr("data-cmdk-group", "local");
    const connectedGroup = mounted.findByAttr("data-cmdk-group", "connected");
    assert.ok(localGroup);
    assert.ok(connectedGroup);
    assert.equal(mounted.textContent(localGroup), "In Mobile App");
    assert.equal(mounted.textContent(connectedGroup), "From connected projects");

    const localRow = rowById(mounted, "doc:spec-local-tokens");
    const connectedRow = rowById(mounted, `connected:${orgPath}:D003-org-tokens`);
    assert.equal(localRow.props["data-cmdk-local"], "true");
    assert.equal(connectedRow.props["data-cmdk-local"], "false");
    assert.match(mounted.textContent(connectedRow), /Acme Org ↗/);

    pressDialogKey(mounted, "ArrowDown");
    assert.equal(activeRowId(mounted), `connected:${orgPath}:D003-org-tokens`);
    pressDialogKey(mounted, "Enter");
    assert.deepEqual(jumped, [{ workspacePath: orgPath, nodeId: "D003-org-tokens" }]);
    assert.deepEqual(spies.selected, []);
    mounted.unmount();

    // Chinese locale + fallback to onSelectDocument when onJumpToWorkspace is omitted.
    const zhPalette = await mountPalette(client, {
      locale: "zh-CN",
      catalogItems: [localDoc, connectedDoc],
    });
    typeQuery(zhPalette.mounted, "token");
    await settle(zhPalette.mounted);
    assert.equal(
      zhPalette.mounted.textContent(zhPalette.mounted.findByAttr("data-cmdk-group", "connected")!),
      "来自已连接项目",
    );
    rowById(zhPalette.mounted, `connected:${orgPath}:D003-org-tokens`).props.onClick();
    assert.deepEqual(zhPalette.spies.selected, ["D003-org-tokens"]);
    zhPalette.mounted.unmount();
  });

  it("renders Plane B `coding-agent-handoff` passages with `Ask in chat →` confirmation and calm `rules-only` passages", async () => {
    const handoff: AiChatHandoffPayload = {
      action: "ask-in-chat",
      label: "Ask in chat →",
      prompt: "Explain pruner ceiling from [1].",
      citedNodeIds: ["landmine-pruner"],
    };
    const handoffResult: SearchAskCitedResult = {
      ...ASK_RESULT,
      sentences: [],
      answerText: "",
      synthesisMode: "passages-only",
      plane: "coding-agent-handoff",
      handoff,
    };

    const { client } = createMockRpc({ askResult: handoffResult });
    const handoffs: AiChatHandoffPayload[] = [];
    const { mounted } = await mountPalette(client, {
      initialMode: "ask",
      initialQuery: "pruner",
      onHandoffAction: (payload) => {
        handoffs.push(payload);
      },
    });
    await settle(mounted);

    assert.equal(mounted.findByAttr("data-cmdk-ask-error", "true"), null);
    const btn = mounted.findByAttr("data-cmdk-ask-handoff", "true");
    assert.ok(btn);
    assert.equal(mounted.textContent(btn), "Ask in chat →");
    btn.props.onClick();
    await settle(mounted);

    assert.deepEqual(handoffs, [handoff]);
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-cmdk-ask-handoff-status", "sent")!),
      "Sent to chat",
    );
    mounted.unmount();

    // `rules-only` renders calm passages with no error banner and no handoff button.
    const rulesOnlyRpc = createMockRpc({
      askResult: {
        ...ASK_RESULT,
        sentences: [],
        answerText: "",
        synthesisMode: "passages-only",
        plane: "rules-only",
      },
    });
    const rulesMount = await mountPalette(rulesOnlyRpc.client, {
      initialMode: "ask",
      initialQuery: "pruner",
    });
    await settle(rulesMount.mounted);

    assert.equal(rulesMount.mounted.findByAttr("data-cmdk-ask-error", "true"), null);
    assert.equal(rulesMount.mounted.findByAttr("data-cmdk-ask-handoff", "true"), null);
    assert.ok(rulesMount.mounted.findByAttr("data-cmdk-passages-heading", "true"));
    assert.ok(rulesMount.mounted.findByAttr("data-cmdk-source", "landmine-pruner"));
    rulesMount.mounted.unmount();
  });
});
