/**
 * Custom Sidebar Project Selector, Unified Plain-English Settings Popover &
 * Non-Local Provenance Pills (`D012`, `D016`, `WOS-82`, `WOS-116`).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BoundaryStatusPill,
  DocumentOriginPill,
  WorkspaceSwitcherControls,
} from "@wikiwiz/ui/design-system/boundary-controls.js";
import { createWikiWizRpcClient } from "../../../src/client/shell/rpc-client.js";
import { zhMessages } from "@wikiwiz/ui/shell/locales.js";
import { WIKIWEB_SHELL_CSS } from "@wikiwiz/ui/shell/styles.js";
import type {
  WikiWizCollectionSummary,
  WikiWizSiloSummary,
  WorkspaceConfigureBoundaryParams,
  WorkspaceConfigureBoundaryResult,
  WorkspaceSummary,
} from "../../../src/contracts/rpc.js";
import { mountTestComponent, type RenderedElementNode } from "../../helpers/vnode-harness.js";

function makeWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace",
    workspacePath: "/Users/test/WizOS/WikiWiz",
    canonicalRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodeCount: 12,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
    ...overrides,
  };
}

const SILOS: readonly WikiWizSiloSummary[] = [
  { siloId: "work", name: "Work", workspaceCount: 3 },
  { siloId: "personal", name: "Personal", workspaceCount: 1 },
  { siloId: "school", name: "School", workspaceCount: 0 },
];

const COLLECTIONS: readonly WikiWizCollectionSummary[] = [
  {
    collectionId: "acme",
    siloId: "work",
    name: "Acme",
    parentVaultPath: "~/org-vault",
    workspaceIds: ["wikiwiz", "billing"],
  },
];

const CONFIGURE_RESULT: WorkspaceConfigureBoundaryResult = {
  updatedManifestPath: "/Users/test/WizOS/WikiWiz/.wikiwiz/config.yaml",
  registryPath: "/Users/test/.wikiwiz/registry.json",
  status: {
    activeScopeMode: "unified-wizos",
    currentWorkspace: makeWorkspace({
      boundaryMode: "inherits",
      inheritsFrom: "~/org-vault",
      siloId: "work",
    }),
    availableWorkspaces: [],
    initialized: true,
    activeSiloId: "work",
    silos: SILOS,
    collections: COLLECTIONS,
  },
};

interface BoundaryRpcHarness {
  readonly client: ReturnType<typeof createWikiWizRpcClient>;
  readonly calls: Array<{ method: string; params: unknown }>;
}

function makeBoundaryRpc(options: {
  readonly result?: WorkspaceConfigureBoundaryResult;
  readonly failWith?: { readonly code: string; readonly message: string };
} = {}): BoundaryRpcHarness {
  const calls: Array<{ method: string; params: unknown }> = [];
  const client = createWikiWizRpcClient({
    fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? "{}")) as {
        id: string;
        method: string;
        params: unknown;
      };
      calls.push({ method: request.method, params: request.params });
      if (options.failWith) {
        return Response.json(
          { ok: false, id: request.id, error: options.failWith },
          { status: 501 },
        );
      }
      if (request.method === "workspace.configurePlanning") {
        const params = request.params as { planning: unknown; workspacePath?: string };
        return Response.json({
          ok: true,
          id: request.id,
          result: {
            workspacePath: params.workspacePath ?? "/Users/test/WizOS/WikiWiz",
            configPath: "/Users/test/WizOS/WikiWiz/.wikiwiz/config.yaml",
            planning: params.planning,
            workspace: makeWorkspace(),
          },
        });
      }
      if (request.method === "workspace.pickFolder") {
        return Response.json({
          ok: true,
          id: request.id,
          result: {
            cancelled: false,
            folderPath: "/Users/test/Projects/NewApp",
            displayName: "NewApp",
            supportsNativePicker: true,
          },
        });
      }
      if (request.method === "workspace.discoverOpenFolders") {
        return Response.json({
          ok: true,
          id: request.id,
          result: {
            folders: [],
            supportsNativePicker: true,
          },
        });
      }
      if (request.method === "workspace.register") {
        const params = request.params as { workspacePath: string; name?: string };
        return Response.json({
          ok: true,
          id: request.id,
          result: {
            registered: true,
            alreadyInitialized: false,
            workspace: makeWorkspace({
              workspaceId: "new-proj",
              name: params.name ?? "New Project",
              workspacePath: params.workspacePath,
            }),
            registryPath: "/Users/test/.wikiwiz/registry.json",
          },
        });
      }
      if (request.method === "app.updateSettings") {
        const params = request.params as { updateCheckEnabled?: boolean };
        return Response.json({
          ok: true,
          id: request.id,
          result: {
            updateCheckEnabled: params.updateCheckEnabled ?? true,
            optOutEnvVar: null,
            persistencePath: "/Users/test/.wikiwiz/preferences.json",
          },
        });
      }
      if (request.method === "app.checkUpdate") {
        return Response.json({
          ok: true,
          id: request.id,
          result: {
            status: "up-to-date",
            currentVersion: "1.0.0",
            latestVersion: "1.0.0",
            updateAvailable: false,
            checkedAtIso: "2026-12-10T18:00:00Z",
            fromCache: false,
            updateCheckEnabled: true,
            optOutEnvVar: null,
            upgradeHint: "npm install -g wikiwiz",
            releaseUrl: "https://github.com/wizmodget/wikiwiz/releases",
          },
        });
      }
      return Response.json({
        ok: true,
        id: request.id,
        result: options.result ?? CONFIGURE_RESULT,
      });
    },
  });
  return { client, calls };
}

const zhTranslate = (key: string): string => String(zhMessages[key] ?? key);

function lastBoundaryParams(
  calls: ReadonlyArray<{ method: string; params: unknown }>,
): WorkspaceConfigureBoundaryParams | undefined {
  const call = calls.filter((entry) => entry.method === "workspace.configureBoundary").at(-1);
  return call?.params as WorkspaceConfigureBoundaryParams | undefined;
}

function tick(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function attr(
  mounted: { findByAttr(name: string, value?: unknown): RenderedElementNode | null },
  name: string,
  value?: unknown,
): RenderedElementNode {
  const found = mounted.findByAttr(name, value);
  assert.ok(found, `expected an element with ${name}=${String(value)}`);
  return found;
}

describe("D012 / D016 plain-English project switcher & settings controls (WOS-82, WOS-116)", () => {
  it("ships token-pure, 400/500-only boundary & settings chrome inside the shell stylesheet", () => {
    assert.match(WIKIWEB_SHELL_CSS, /\.ww-boundary-pill \{/u);
    assert.match(WIKIWEB_SHELL_CSS, /\.ww-boundary-pill\[data-boundary-quiet="true"\]/u);
    assert.match(WIKIWEB_SHELL_CSS, /\.ww-boundary-popover \{/u);
    assert.match(WIKIWEB_SHELL_CSS, /\.ww-project-switcher-trigger \{/u);
    assert.match(WIKIWEB_SHELL_CSS, /\.ww-settings-tabs \{/u);
    assert.match(WIKIWEB_SHELL_CSS, /\.ww-origin-pill/u);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/u.test(WIKIWEB_SHELL_CSS), false);
    assert.equal(/\b(?:rgba?|hsla?)\s*\(/u.test(WIKIWEB_SHELL_CSS), false);
    assert.equal(/text-transform\s*:\s*uppercase/iu.test(WIKIWEB_SHELL_CSS), false);
    for (const match of WIKIWEB_SHELL_CSS.matchAll(/font-weight\s*:\s*([^;{}]+);/giu)) {
      const value = (match[1] ?? "").trim();
      assert.ok(
        value === "400" ||
          value === "500" ||
          value === "var(--ww-weight-regular, 400)" ||
          value === "var(--ww-weight-medium, 500)",
        `boundary chrome must stay 400/500 only (found "${value}")`,
      );
    }
  });

  it("renders plain-English Private, Shared from <Parent>, linked projects, and combined pills", () => {
    let toggles = 0;
    const walled = mountTestComponent(BoundaryStatusPill, {
      workspace: makeWorkspace(),
      open: false,
      quiet: true,
      onToggle: () => {
        toggles += 1;
      },
    });
    const walledPill = walled.findByAttr("data-wikiweb-boundary-pill", "true");
    assert.ok(walledPill);
    assert.equal(walledPill.props["data-boundary-mode"], "walled-garden");
    assert.equal(walledPill.props["data-boundary-quiet"], "true");
    assert.equal(walledPill.props["aria-expanded"], false);
    assert.match(walled.textContent(walledPill), /Private/u);
    walledPill.props.onClick();
    assert.equal(toggles, 1);
    walled.unmount();

    const inherited = mountTestComponent(BoundaryStatusPill, {
      workspace: makeWorkspace({ boundaryMode: "inherits", inheritsFrom: "~/org-vault" }),
      open: true,
      onToggle: () => {},
    });
    const inheritedPill = inherited.findByAttr("data-wikiweb-boundary-pill", "true");
    assert.ok(inheritedPill);
    assert.equal(inheritedPill.props["data-boundary-mode"], "inherits");
    assert.equal(inheritedPill.props["aria-expanded"], true);
    assert.match(inherited.textContent(inheritedPill), /Shared from org-vault/u);
    inherited.unmount();

    const peers = mountTestComponent(BoundaryStatusPill, {
      workspace: makeWorkspace({ boundaryMode: "peers", peerPaths: ["../billing", "../mobile"] }),
      open: false,
      onToggle: () => {},
    });
    assert.match(
      peers.textContent(peers.findByAttr("data-wikiweb-boundary-pill", "true")),
      /2 linked projects/u,
    );
    peers.unmount();

    const combined = mountTestComponent(BoundaryStatusPill, {
      workspace: makeWorkspace({
        boundaryMode: "peers",
        inheritsFrom: "~/org-vault",
        peerPaths: ["../billing"],
      }),
      open: false,
      onToggle: () => {},
    });
    assert.match(
      combined.textContent(combined.findByAttr("data-wikiweb-boundary-pill", "true")),
      /org-vault \+ 1 linked/u,
    );
    combined.unmount();
  });

  it("renders an always-visible flat project switcher without Spaces/Groups, with chain-link icon, flush-right actions, and direct Add project picker", async () => {
    const rpc = makeBoundaryRpc();
    const workspaces: readonly WorkspaceSummary[] = [
      makeWorkspace({
        workspaceId: "wikiwiz",
        name: "WikiWiz",
        siloId: "work",
        collectionId: "acme",
        connections: [
          {
            targetWorkspaceId: "billing",
            targetWorkspaceName: "Billing",
            activeReadsPeer: true,
            peerReadsActive: false,
          },
        ],
      }),
      makeWorkspace({
        workspaceId: "billing",
        name: "Billing",
        workspacePath: "/Users/test/WizOS/Billing",
        siloId: "work",
        collectionId: "acme",
      }),
      makeWorkspace({
        workspaceId: "journal",
        name: "Journal",
        workspacePath: "/Users/test/WizOS/Journal",
        siloId: "work",
      }),
      makeWorkspace({
        workspaceId: "personal-vault",
        name: "Personal notes",
        workspacePath: "/Users/test/WizOS/Personal",
        siloId: "personal",
      }),
    ];

    const workspaceSelections: string[] = [];
    const registeredPaths: string[] = [];
    const mounted = mountTestComponent(WorkspaceSwitcherControls, {
      rpc: rpc.client,
      workspaces,
      collections: COLLECTIONS,
      silos: SILOS.slice(0, 2),
      activeSiloId: "work",
      activeWorkspacePath: "/Users/test/WizOS/WikiWiz",
      onSelectWorkspace: (path: string) => {
        workspaceSelections.push(path);
      },
      onWorkspaceRegistered: (res) => {
        registeredPaths.push(res.workspace.workspacePath);
      },
    });

    // Zero native <select> elements!
    assert.equal(mounted.findAll((el) => el.type === "select").length, 0);

    const trigger = attr(mounted, "data-wikiweb-workspace-select", "true");
    assert.equal(trigger.props["aria-haspopup"], "listbox");
    assert.equal(trigger.props["aria-expanded"], false);
    assert.ok(
      mounted.findByAttr("data-switcher-link-icon", "true"),
      "connected active project displays quiet chain-link icon",
    );

    // Open menu via click
    trigger.props.onClick();
    await mounted.flushEffects();
    assert.equal(attr(mounted, "data-wikiweb-workspace-select", "true").props["aria-expanded"], true);

    assert.equal(
      mounted.findByAttr("data-wikiweb-silo-select", "true"),
      null,
      "Spaces tabs are deferred post-v1.0.0 per D021/D022",
    );
    assert.equal(
      mounted.findAll((el) => el.props["data-switcher-group-label"] !== undefined).length,
      0,
      "Group headers are deferred post-v1.0.0 per D021/D022",
    );
    assert.equal(
      mounted.textContent().includes("Manage connections"),
      false,
      "Switcher excludes Manage connections link per D021",
    );

    const options = mounted.findAll((el) => el.props["data-workspace-option"] !== undefined);
    assert.deepEqual(
      options.map((option) => String(option.props["data-workspace-option"])),
      [
        "/Users/test/WizOS/WikiWiz",
        "/Users/test/WizOS/Billing",
        "/Users/test/WizOS/Journal",
        "/Users/test/WizOS/Personal",
      ],
      "All registered projects appear in one uniform flat list",
    );

    // Keyboard ArrowDown + Enter selects Billing
    attr(mounted, "data-project-switcher", "true").props.onKeyDown({
      key: "ArrowDown",
      preventDefault() {},
    });
    await mounted.flushEffects();
    attr(mounted, "data-project-switcher", "true").props.onKeyDown({
      key: "Enter",
      preventDefault() {},
    });
    await mounted.flushEffects();
    assert.deepEqual(workspaceSelections, ["/Users/test/WizOS/Billing"]);

    // Reopen and use "Add project" -> opens native folder picker directly (no manual path toggle on desktop)
    attr(mounted, "data-wikiweb-workspace-select", "true").props.onClick();
    await mounted.flushEffects();
    const addBtn = attr(mounted, "data-switcher-action", "add-project");
    assert.equal(mounted.textContent(addBtn), "+ Add project");
    assert.equal(mounted.findByAttr("data-switcher-action", "toggle-manual-path"), null);
    assert.equal(mounted.findByAttr("data-add-project-form", "true"), null);
    addBtn.props.onClick();
    await tick();
    await mounted.flushEffects();
    assert.deepEqual(registeredPaths, ["/Users/test/Projects/NewApp"]);
    mounted.unmount();
  });

  it("renders plain-English provenance pills for shared and linked documents only", () => {
    const local = mountTestComponent(DocumentOriginPill, { originKind: "local" });
    assert.equal(local.root, null);
    assert.equal(local.findByAttr("data-doc-origin-pill", "true"), null);
    local.unmount();

    const inherited = mountTestComponent(DocumentOriginPill, {
      originKind: "inherited-parent",
      originWorkspaceName: "Acme",
    });
    const inheritedPill = inherited.findByAttr("data-doc-origin-pill", "true");
    assert.ok(inheritedPill);
    assert.equal(inheritedPill.props["data-origin-kind"], "inherited-parent");
    assert.equal(inheritedPill.props["data-origin-variant"], "reader");
    assert.equal(inherited.textContent(inheritedPill), "Shared · Acme");
    inherited.unmount();

    const peerRow = mountTestComponent(DocumentOriginPill, {
      originKind: "peer-workspace",
      originWorkspaceName: "Billing",
      variant: "row",
    });
    const peerPill = peerRow.findByAttr("data-doc-origin-pill", "true");
    assert.ok(peerPill);
    assert.equal(peerRow.textContent(peerPill), "Linked", "dense rows stay to one quiet word");
    peerRow.unmount();

    const zhInherited = mountTestComponent(DocumentOriginPill, {
      t: zhTranslate,
      originKind: "inherited-parent",
      originWorkspaceName: "Acme",
    });
    assert.equal(
      zhInherited.textContent(zhInherited.findByAttr("data-doc-origin-pill", "true")),
      "共享 · Acme",
    );
    zhInherited.unmount();
  });
});
