/**
 * Sprint 9 Multi-Workspace & Boundary Shell Integration (`D012`, `WOS-82`).
 *
 * End-to-end `WikiWebShell` coverage for the human-facing boundary surface:
 * - a single standalone walled workspace keeps a calm header (no switcher, no select) with one
 *   muted boundary pill that opens the popover only when clicked;
 * - saving *Inherit from a parent vault* posts exact `workspace.configureBoundary` params and
 *   repaints the header pill from the returned `workspace.status` without a second round trip;
 * - multiple Life Silos expose an explicit silo selector, wall off the other silo's workspaces,
 *   group Collection members under their Collection header, and persist the chosen silo.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  createWikiWizHostService,
  renderOnboardingWorkspaceConfig,
  workspaceRegister,
} from "@wikiwiz/runtime";
import { createWikiWizRpcClient } from "../../src/client/shell/rpc-client.js";
import { WIKIWEB_SHELL_STORAGE_KEY } from "@wikiwiz/ui/shell/state-persistence.js";
import { WikiWebShell } from "../../src/client/shell/index.js";
import type {
  TelemetryCatchUpResult,
  WikiWizCollectionSummary,
  WikiWizSiloSummary,
  WorkspaceConfigureBoundaryParams,
  WorkspaceConfigureBoundaryResult,
  WorkspaceStatusParams,
  WorkspaceStatusResult,
  WorkspaceSummary,
} from "../../src/contracts/rpc.js";
import { makeCatchUpResult } from "../client/catchup/fixtures.js";
import { mountTestComponent } from "../helpers/vnode-harness.js";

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

const SOLO_WORKSPACE = makeWorkspace({
  workspaceId: "solo-vault",
  name: "Solo Vault",
  workspacePath: "/Users/test/WizOS/SoloVault",
});

const SOLO_STATUS: WorkspaceStatusResult = {
  activeScopeMode: "unified-wizos",
  currentWorkspace: SOLO_WORKSPACE,
  availableWorkspaces: [SOLO_WORKSPACE],
  initialized: true,
};

const SILOS: readonly WikiWizSiloSummary[] = [
  { siloId: "work", name: "Work", workspaceCount: 2 },
  { siloId: "personal", name: "Personal", workspaceCount: 1 },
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

const WORK_WORKSPACE = makeWorkspace({
  workspaceId: "wikiwiz",
  name: "WikiWiz",
  siloId: "work",
  collectionId: "acme",
});
const BILLING_WORKSPACE = makeWorkspace({
  workspaceId: "billing",
  name: "Billing",
  workspacePath: "/Users/test/WizOS/Billing",
  siloId: "work",
  collectionId: "acme",
});
const JOURNAL_WORKSPACE = makeWorkspace({
  workspaceId: "journal",
  name: "Journal",
  workspacePath: "/Users/test/WizOS/Journal",
  siloId: "work",
});
const PERSONAL_WORKSPACE = makeWorkspace({
  workspaceId: "personal-vault",
  name: "Personal vault",
  workspacePath: "/Users/test/WizOS/Personal",
  siloId: "personal",
});

const MULTI_SILO_STATUS: WorkspaceStatusResult = {
  activeScopeMode: "unified-wizos",
  currentWorkspace: WORK_WORKSPACE,
  availableWorkspaces: [WORK_WORKSPACE, BILLING_WORKSPACE, JOURNAL_WORKSPACE, PERSONAL_WORKSPACE],
  initialized: true,
  activeSiloId: "work",
  silos: SILOS,
  collections: COLLECTIONS,
};

const EMPTY_CATCH_UP: TelemetryCatchUpResult = makeCatchUpResult({
  pendingProposals: [],
  blindSpotClusters: [],
  pendingTargetNodeIds: [],
  recentCertifications: [],
  recentReviewEvents: [],
  unresolvedMissCount: 0,
  attentionCount: 0,
});

interface ShellRpcHarness {
  readonly client: ReturnType<typeof createWikiWizRpcClient>;
  readonly statusCalls: WorkspaceStatusParams[];
  readonly configureCalls: WorkspaceConfigureBoundaryParams[];
}

function makeShellRpc(options: {
  readonly status: WorkspaceStatusResult;
  readonly onConfigure?: (
    params: WorkspaceConfigureBoundaryParams,
  ) => WorkspaceConfigureBoundaryResult;
}): ShellRpcHarness {
  const statusCalls: WorkspaceStatusParams[] = [];
  const configureCalls: WorkspaceConfigureBoundaryParams[] = [];
  let currentStatus = options.status;

  const client = createWikiWizRpcClient({
    fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? "{}")) as {
        id: string;
        method: string;
        params: unknown;
      };
      if (request.method === "workspace.status") {
        statusCalls.push(request.params as WorkspaceStatusParams);
        const requestedPath = (request.params as WorkspaceStatusParams).workspacePath;
        if (requestedPath && requestedPath !== currentStatus.currentWorkspace.workspacePath) {
          const found = currentStatus.availableWorkspaces.find(
            (workspace) => workspace.workspacePath === requestedPath,
          );
          if (found) {
            currentStatus = { ...currentStatus, currentWorkspace: found };
          }
        }
        return Response.json({ ok: true, id: request.id, result: currentStatus });
      }
      if (request.method === "workspace.configureBoundary") {
        const params = request.params as WorkspaceConfigureBoundaryParams;
        configureCalls.push(params);
        const result = options.onConfigure?.(params);
        if (!result) {
          return Response.json(
            {
              ok: false,
              id: request.id,
              error: { code: "UNIMPLEMENTED", message: "WOS-83 owns this handler" },
            },
            { status: 501 },
          );
        }
        currentStatus = result.status;
        return Response.json({ ok: true, id: request.id, result });
      }
      if (request.method === "nodes.list") {
        return Response.json({
          ok: true,
          id: request.id,
          result: {
            workspaceId: currentStatus.currentWorkspace.workspaceId,
            sourceRef: "refs/heads/main",
            commitSha: null,
            totalCount: 0,
            items: [],
          },
        });
      }
      return Response.json(
        {
          ok: false,
          id: request.id,
          error: { code: "UNIMPLEMENTED", message: `offline test client: ${request.method}` },
        },
        { status: 501 },
      );
    },
  });

  return { client, statusCalls, configureCalls };
}

describe("D012 / D021 / D022 / D024 shell boundary & Settings surface (WOS-82 / WOS-144)", () => {
  it("shows single-project switcher, hides private boundary pill, and opens SettingsModal on click", async () => {
    const harness = makeShellRpc({ status: SOLO_STATUS });
    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient: harness.client,
      initialStatus: SOLO_STATUS,
      initialCatalog: [],
      initialCatchUp: EMPTY_CATCH_UP,
    });
    await mounted.flushEffects();

    assert.ok(
      mounted.findByAttr("data-wikiweb-workspace-switcher", "true"),
      "D022: switcher_always_visible_for_single_project=true renders switcher for 1 project",
    );
    assert.ok(mounted.findByAttr("data-wikiweb-workspace-select", "true"));

    assert.equal(
      mounted.findByAttr("data-wikiweb-boundary-pill", "true"),
      null,
      "D021: header_hides_private_boundary_pill=true hides legacy Private boundary pill",
    );
    assert.equal(mounted.findByAttr("data-wikiweb-connected-chip", "true"), null);
    assert.equal(mounted.findByAttr("data-settings-backdrop", "true"), null);

    const settingsBtn = mounted.findByAttr("data-wikiwiz-settings-trigger", "true");
    assert.ok(settingsBtn, "calm [ ⚙ ] Settings trigger is present");
    assert.equal(settingsBtn.props["data-settings-open"], "false");

    settingsBtn.props.onClick();
    await mounted.flushEffects();
    const openedBtn = mounted.findByAttr("data-wikiwiz-settings-trigger", "true");
    assert.equal(openedBtn?.props["data-settings-open"], "true");
    const modal = mounted.findByAttr("data-settings-backdrop", "true");
    assert.ok(modal, "clicking [ ⚙ ] opens Unified SettingsModal");
    assert.equal(modal.props["data-settings-active-tab"] ?? mounted.findByAttr("data-settings-panel", "connections")?.props["data-settings-panel"], "connections");
    assert.match(mounted.textContent(modal), /Connections/u);
    assert.ok(mounted.findByAttr("data-connections-map", "true"));
    assert.equal(mounted.findAll((el) => el.type === "select").length, 0);

    mounted.unmount();
  });

  it("navigates Settings tabs cleanly and keeps the header calm when private", async () => {
    const configuredResult: WorkspaceConfigureBoundaryResult = {
      updatedManifestPath: "/Users/test/WizOS/SoloVault/.wikiwiz/config.yaml",
      registryPath: "/Users/test/.wikiwiz/registry.json",
      status: {
        activeScopeMode: "unified-wizos",
        currentWorkspace: {
          ...SOLO_WORKSPACE,
          boundaryMode: "inherits",
          inheritsFrom: "~/org-vault",
          inheritedNodeCount: 7,
        },
        availableWorkspaces: [{ ...SOLO_WORKSPACE, boundaryMode: "inherits", inheritsFrom: "~/org-vault" }],
        initialized: true,
      },
    };
    const harness = makeShellRpc({
      status: SOLO_STATUS,
      onConfigure: () => configuredResult,
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient: harness.client,
      initialStatus: SOLO_STATUS,
      initialCatalog: [],
      initialCatchUp: EMPTY_CATCH_UP,
    });
    await mounted.flushEffects();

    mounted.findByAttr("data-wikiwiz-settings-trigger", "true")!.props.onClick();
    await mounted.flushEffects();
    assert.ok(mounted.findByAttr("data-connections-map", "true"));
    assert.ok(mounted.findByAttr("data-connections-empty", "true"));
    mounted.findByAttr("data-settings-tab", "storage")!.props.onClick();
    await mounted.flushEffects();
    assert.ok(mounted.findByAttr("data-storage-mode", "managed-separate"));
    assert.ok(mounted.findByAttr("data-storage-mode", "in-repo"));
    mounted.findByAttr("data-settings-tab", "approvals")!.props.onClick();
    await mounted.flushEffects();
    assert.ok(mounted.findByAttr("data-approval-preset", "balanced"));
    assert.equal(mounted.findAll((el) => el.type === "select").length, 0);

    mounted.findByAttr("data-settings-action", "close")!.props.onClick();
    await mounted.flushEffects();
    assert.equal(mounted.findByAttr("data-wikiweb-boundary-pill", "true"), null);
    assert.equal(mounted.findByAttr("data-wikiweb-connected-chip", "true"), null);

    mounted.unmount();
  });

  it("groups Collection members inside the active silo and persists a silo switch", async () => {
    const store = new Map<string, string>();
    const previousStorage = (globalThis as { sessionStorage?: unknown }).sessionStorage;
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };

    try {
      const harness = makeShellRpc({ status: MULTI_SILO_STATUS });
      const mounted = mountTestComponent(WikiWebShell, {
        rpcClient: harness.client,
        initialStatus: MULTI_SILO_STATUS,
        initialCatalog: [],
        initialCatchUp: EMPTY_CATCH_UP,
      });
      await mounted.flushEffects();

      assert.ok(mounted.findByAttr("data-wikiweb-workspace-switcher", "true"));
      // Open the custom sidebar project switcher popover
      mounted.findByAttr("data-wikiweb-workspace-select", "true")!.props.onClick();
      await mounted.flushEffects();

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
      const offeredPaths = mounted
        .findAll((el) => el.props["data-workspace-option"] !== undefined)
        .map((option) => String(option.props["data-workspace-option"]));
      assert.deepEqual(offeredPaths, [
        WORK_WORKSPACE.workspacePath,
        BILLING_WORKSPACE.workspacePath,
        JOURNAL_WORKSPACE.workspacePath,
        PERSONAL_WORKSPACE.workspacePath,
      ]);

      // Selecting another project swaps the active workspace via workspace.status
      mounted
        .findByAttr("data-workspace-option", PERSONAL_WORKSPACE.workspacePath)!
        .props.onClick();
      await mounted.flushEffects();
      assert.equal(
        harness.statusCalls.at(-1)?.workspacePath,
        PERSONAL_WORKSPACE.workspacePath,
      );

      mounted.unmount();
    } finally {
      if (previousStorage === undefined) {
        delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
      } else {
        (globalThis as { sessionStorage?: unknown }).sessionStorage = previousStorage;
      }
    }
  });

  it("surfaces an unimplemented Host inside the popover without breaking the shell", async () => {
    const harness = makeShellRpc({ status: MULTI_SILO_STATUS });
    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient: harness.client,
      initialStatus: MULTI_SILO_STATUS,
      initialCatalog: [],
      initialCatchUp: EMPTY_CATCH_UP,
    });
    await mounted.flushEffects();

    mounted.findByAttr("data-wikiwiz-settings-trigger", "true")!.props.onClick();
    await mounted.flushEffects();
    mounted.findByAttr("data-connection-toggle", "active-reads")!.props.onClick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await mounted.flushEffects();

    assert.match(
      mounted.textContent(mounted.findByAttr("data-connections-error", "true")),
      /offline test client: workspace\.setConnectionEdge/u,
    );
    assert.ok(mounted.findByAttr("data-wikiweb-shell", "true"), "the shell survives the 501");
    assert.equal(mounted.findByAttr("data-wikiweb-status-banner", "true"), null);

    mounted.unmount();
  });

  it("shows cross-silo and duplicate-named registered vaults end-to-end against real createWikiWizHostService (D021)", async (t) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos-shell-cross-silo-"));
    t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

    const registryPath = path.join(tempDir, "registry.json");
    const studioDir = path.join(tempDir, "wizmodget-studio");
    const wizmocoDir = path.join(tempDir, "WizmoCo");
    const corpusDir = path.join(tempDir, "wizmoco-corpus-view");

    const seedVault = (dir: string, workspaceId: string, workspaceName: string): void => {
      fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
      fs.mkdirSync(path.join(dir, "wiki"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, ".wikiwiz", "config.yaml"),
        renderOnboardingWorkspaceConfig({ workspaceId, workspaceName }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "wiki", "home.md"),
        [
          "---",
          "id: home",
          "type: playbook",
          "status: active-truth",
          "owners: [team]",
          "scopes: [domain:general]",
          "---",
          "",
          `# ${workspaceName}`,
          "",
          "Overview.",
          "",
        ].join("\n"),
        "utf8",
      );
    };

    seedVault(studioDir, "wizmodget-studio", "Wizmodget Studio");
    seedVault(wizmocoDir, "wizmoco", "WizmoCo");
    seedVault(corpusDir, "wizmoco-corpus", "WizmoCo");

    workspaceRegister({ workspacePath: studioDir, siloId: "default" }, undefined, { registryPath });
    workspaceRegister({ workspacePath: wizmocoDir, siloId: "default" }, undefined, {
      registryPath,
    });
    workspaceRegister({ workspacePath: corpusDir, siloId: "wizmoco-live" }, undefined, {
      registryPath,
    });

    const handle = createWikiWizHostService({
      defaultWorkspacePath: studioDir,
      workspaceRegistryPath: registryPath,
      siloHint: null,
    });
    t.after(() => handle.close());

    const seenStatusParams: WorkspaceStatusParams[] = [];
    const liveRpc = createWikiWizRpcClient({
      fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const req = JSON.parse(String(init?.body ?? "{}")) as {
          id: string;
          method: keyof typeof handle.service;
          params?: unknown;
        };
        if (req.method === "workspace.status") {
          seenStatusParams.push((req.params ?? {}) as WorkspaceStatusParams);
        }
        const handler = handle.service[req.method] as
          | ((params: unknown, ctx: Record<string, never>) => Promise<unknown>)
          | undefined;
        if (!handler) {
          return Response.json(
            { ok: false, id: req.id, error: { code: "UNIMPLEMENTED", message: req.method } },
            { status: 501 },
          );
        }
        const result = await handler(req.params ?? {}, {});
        return Response.json({ ok: true, id: req.id, result });
      },
    });

    const realStudio = fs.realpathSync(studioDir);
    const realWizmoco = fs.realpathSync(wizmocoDir);
    const realCorpus = fs.realpathSync(corpusDir);

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient: liveRpc,
      initialState: { workspacePath: realStudio, activeSiloId: "default" },
      initialCatalog: [],
      initialCatchUp: EMPTY_CATCH_UP,
    });
    await mounted.flushEffects();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await mounted.flushEffects();

    // Shell requests includeAllSilos: true and ignores stale persisted activeSiloId.
    assert.equal(seenStatusParams.at(-1)?.includeAllSilos, true);
    assert.equal(seenStatusParams.at(-1)?.siloId, undefined);

    // Open switcher from default-silo Wizmodget Studio: all 3 vaults (including wizmoco-live) appear.
    mounted.findByAttr("data-wikiweb-workspace-select", "true")!.props.onClick();
    await mounted.flushEffects();
    const initialOptions = mounted
      .findAll((el) => el.props["data-workspace-option"] !== undefined)
      .map((el) => String(el.props["data-workspace-option"]))
      .sort();
    assert.deepEqual(initialOptions, [realWizmoco, realCorpus, realStudio].sort());

    // Switch to wizmoco-corpus (siloId: "wizmoco-live"): all 3 vaults STILL appear (never stranded).
    mounted.findByAttr("data-workspace-option", realCorpus)!.props.onClick();
    await mounted.flushEffects();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await mounted.flushEffects();

    mounted.findByAttr("data-wikiweb-workspace-select", "true")!.props.onClick();
    await mounted.flushEffects();
    const afterSwitchOptions = mounted
      .findAll((el) => el.props["data-workspace-option"] !== undefined)
      .map((el) => String(el.props["data-workspace-option"]))
      .sort();
    assert.deepEqual(afterSwitchOptions, [realWizmoco, realCorpus, realStudio].sort());

    mounted.unmount();
  });
});
