import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  NODE_ORIGIN_KINDS,
  resolveEffectiveBoundaryMode,
  WORKSPACE_BOUNDARY_MODES,
} from "@wikiwiz/core/contracts/ontology.js";
import { createWikiWizRpcClient } from "../../src/client/shell/rpc-client.js";
import {
  computeVaultSnapshotDigest,
  createUninitializedWorkspaceSummary,
  isWikiWizRpcMethod,
  WIKIWIZ_RPC_METHODS,
} from "../../src/contracts/index.js";
import type {
  NodeDetail,
  NodeSummary,
  WikiWizCollectionSummary,
  WikiWizRpcClient,
  WikiWizSiloSummary,
  WorkspaceConfigureBoundaryParams,
  WorkspaceConfigureBoundaryResult,
  WorkspaceStatusResult,
  WorkspaceSummary,
} from "../../src/contracts/index.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import { createWikiWizHostService } from "../../src/host/service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../..");
const REPO_ROOT = (() => {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, "wiki"))) return override;
  const fallback = path.resolve(PLUGIN_ROOT, "../..");
  return fs.existsSync(path.join(fallback, "wiki")) ? fallback : "";
})();

function readWiki(relativePath: string): string {
  const full = path.join(REPO_ROOT, relativePath);
  assert.equal(fs.existsSync(full), true, `expected canonical node at ${relativePath}`);
  return fs.readFileSync(full, "utf8");
}

describe("Sprint 9 Contracts (`D012`, `WOS-78`): Host-neutral multi-workspace boundaries & silo registry", () => {
  it("verifies D012, the Sprint 10 continuity bet, and reconciled canonical wiki docs", (t) => {
    if (REPO_ROOT.length === 0) {
      t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
      return;
    }
    const d012 = readWiki(
      "wiki/decisions/D012-host-neutral-multi-workspace-boundaries-and-silo-registry.md",
    );
    assert.match(
      d012,
      /^id:\s*D012-host-neutral-multi-workspace-boundaries-and-silo-registry$/mu,
    );
    assert.match(d012, /^type:\s*decision$/mu);
    assert.match(d012, /^status:\s*ratified-decision$/mu);
    assert.match(d012, /^nav_title:\s*"D012 · Multi-workspace & silo boundaries"$/mu);
    assert.match(d012, /^topic:\s*"Core engine"$/mu);
    assert.match(d012, /default_workspace_boundary_mode:\s*"walled-garden"/);
    assert.match(d012, /peers_transitive_traversal:\s*false/);
    assert.match(d012, /dsh_home_never_required_by_service:\s*true/);
    assert.match(d012, /non_local_node_direct_save_allowed:\s*false/);
    assert.match(d012, /guardrail_coverage_meta_key_prefix:\s*"guardrail_coverage:"/);
    assert.match(d012, /skip_unchanged_snapshot_index_rebuild:\s*true/);
    assert.match(d012, /linear:\/\/P-WOS-42/);
    assert.match(d012, /linear:\/\/P-WOS-43/);
    assert.equal(d012.includes("\u2014"), false, "D012 prose must contain zero em dashes");
    assert.equal(
      /Captured live via `?wikiwiz_capture`?/iu.test(d012),
      false,
      "D012 must contain zero wikiwiz_capture tool tags",
    );

    const navTitle = /^nav_title:\s*"([^"]+)"$/mu.exec(d012)?.[1] ?? "";
    assert.ok(navTitle.length <= 42, `expected nav_title <= 42 chars, got ${navTitle.length}`);

    const harnessBet = readWiki(
      "wiki/strategic-bets/bet-multi-harness-portability-and-shared-ui.md",
    );
    assert.match(harnessBet, /^status:\s*active-truth$/mu);
    assert.match(harnessBet, /^delivery:\s*(?:planned|in-progress|shipped)$/mu);
    assert.match(
      harnessBet,
      /^## (?:Queued Next|In Progress|Shipped)[^\n]*Sprint 10 Phase 1 Rollout/mu,
    );
    assert.match(harnessBet, /@wikiwiz\/runtime/);
    assert.match(harnessBet, /@wikiwiz\/mcp/);
    assert.match(harnessBet, /wikiwiz hook pre-tool-use/);
    assert.match(harnessBet, /LlmAdapter/);
    assert.match(harnessBet, /\.vsix/);
    assert.match(harnessBet, /\[\[D012-host-neutral-multi-workspace-boundaries-and-silo-registry\]\]/);
    assert.equal(harnessBet.includes("\u2014"), false);
    assert.equal(
      /Captured live via `?wikiwiz_capture`?/iu.test(harnessBet),
      false,
      "the multi-harness bet must contain zero wikiwiz_capture tool tags",
    );

    const workspaceBet = readWiki(
      "wiki/strategic-bets/bet-multi-workspace-and-profile-boundaries.md",
    );
    assert.match(workspaceBet, /^status:\s*active-truth$/mu);
    assert.match(workspaceBet, /^delivery:\s*shipped$/mu);
    assert.match(workspaceBet, /linear:\/\/P-WOS-42/);
    assert.match(
      workspaceBet,
      /\[\[D012-host-neutral-multi-workspace-boundaries-and-silo-registry\]\]/,
    );
    assert.match(workspaceBet, /originKind: "inherited-parent"/);
    assert.match(workspaceBet, /originKind: "peer-workspace"/);
    assert.equal(workspaceBet.includes("Captured working note"), false);
    assert.equal(workspaceBet.includes("\u2014"), false);

    for (const relativePath of [
      "wiki/architecture/arch-dsh-plugin-contracts.md",
      "wiki/architecture/arch-federated-context-and-execution-seam.md",
      "wiki/specs/spec-node-anatomy-and-ontology.md",
      "wiki/specs/spec-human-ui-and-reading-ergonomics.md",
      "wiki/home.md",
    ]) {
      const content = readWiki(relativePath);
      assert.match(
        content,
        /\[\[D012-host-neutral-multi-workspace-boundaries-and-silo-registry\]\]/,
        `${relativePath} must link D012`,
      );
      assert.equal(
        content.includes("Captured working note"),
        false,
        `${relativePath} must contain zero "## Captured working note" appendices`,
      );
      assert.equal(content.includes("\u2014"), false, `${relativePath} must contain zero em dashes`);
    }

    const uiSpec = readWiki("wiki/specs/spec-human-ui-and-reading-ergonomics.md");
    assert.match(uiSpec, /workspace\.configureBoundary/);
    assert.match(uiSpec, /Inherited · <Org>/);
    assert.match(uiSpec, /originWorkspaceName/);

    const ontologySpec = readWiki("wiki/specs/spec-node-anatomy-and-ontology.md");
    assert.match(ontologySpec, /resolveEffectiveBoundaryMode/);
    assert.match(ontologySpec, /workspace\.silo_id/);
  });

  it("locks boundary-mode constants, silo/collection DTOs, provenance fields and workspace.configureBoundary wire types", () => {
    assert.deepEqual(WORKSPACE_BOUNDARY_MODES, ["walled-garden", "inherits", "peers"]);
    assert.deepEqual(NODE_ORIGIN_KINDS, ["local", "inherited-parent", "peer-workspace"]);

    assert.equal(resolveEffectiveBoundaryMode({}), "walled-garden");
    assert.equal(resolveEffectiveBoundaryMode({ inheritsFrom: "~/org-vault" }), "inherits");
    assert.equal(
      resolveEffectiveBoundaryMode({ inheritsFrom: "~/org-vault", peers: ["../billing"] }),
      "peers",
    );
    assert.equal(
      resolveEffectiveBoundaryMode({ boundaryMode: "walled-garden", peers: ["../billing"] }),
      "walled-garden",
    );

    // The snapshot digest is re-exported through the browser-safe contract barrel
    assert.equal(typeof computeVaultSnapshotDigest, "function");

    assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.configureBoundary"), true);
    assert.equal(isWikiWizRpcMethod("workspace.configureBoundary"), true);
    assert.equal(isWikiWizRpcMethod("workspace.configureSilo"), false);

    const silo: WikiWizSiloSummary = { siloId: "work", name: "Work", workspaceCount: 3 };
    const collection: WikiWizCollectionSummary = {
      collectionId: "acme",
      siloId: silo.siloId,
      name: "Acme",
      parentVaultPath: "~/org-vault",
      workspaceIds: ["wikiwiz", "billing"],
    };
    const summary: WorkspaceSummary = {
      ...createUninitializedWorkspaceSummary({ workspacePath: "/tmp/billing" }),
      boundaryMode: "peers",
      siloId: silo.siloId,
      collectionId: collection.collectionId,
      collectionName: collection.name,
      peerPaths: ["../mobile"],
      peerNodeCount: 12,
    };
    const status: WorkspaceStatusResult = {
      activeScopeMode: "unified-wizos",
      currentWorkspace: summary,
      availableWorkspaces: [summary],
      initialized: true,
      activeSiloId: silo.siloId,
      silos: [silo],
      collections: [collection],
    };
    assert.equal(status.activeSiloId, "work");
    assert.equal(status.silos?.[0]?.workspaceCount, 3);
    assert.equal(status.collections?.[0]?.workspaceIds.length, 2);
    assert.equal(status.currentWorkspace.peerNodeCount, 12);

    // `NodeSummary` / `NodeDetail` are locked vocabulary aliases for the catalog/detail payloads
    const assertCatalogAlias = (summaryItem: NodeSummary, detail: NodeDetail): string =>
      `${summaryItem.originKind ?? "local"}:${detail.originWorkspaceName ?? "local"}`;
    assert.equal(typeof assertCatalogAlias, "function");

    const params: WorkspaceConfigureBoundaryParams = {
      boundaryMode: "inherits",
      inheritsFrom: "~/org-vault",
      siloId: "school",
      collectionId: "cs-101",
      collectionName: "CS 101",
      createParentVaultIfMissing: true,
    };
    const result: WorkspaceConfigureBoundaryResult = {
      updatedManifestPath: "/tmp/cs-101/.wikiwiz/config.yaml",
      registryPath: "/Users/example/.wikiwiz/registry.json",
      status,
    };
    assert.equal(params.boundaryMode, "inherits");
    assert.equal(params.peerPaths, undefined);
    assert.equal(result.registryPath.endsWith("registry.json"), true);
  });

  it("ships a typed configureWorkspaceBoundary client wrapper and the WOS-83 Host implementation", async () => {
    const captured: Array<{ method: string; params: unknown }> = [];
    const client: WikiWizRpcClient = createWikiWizRpcClient({
      async fetchImpl(_input, init) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          id: string;
          method: string;
          params: unknown;
        };
        captured.push({ method: parsed.method, params: parsed.params });
        const uninitSummary = createUninitializedWorkspaceSummary({
          workspacePath: "/tmp/billing",
        });
        const configureResult: WorkspaceConfigureBoundaryResult = {
          updatedManifestPath: "/tmp/billing/.wikiwiz/config.yaml",
          registryPath: "/Users/example/.wikiwiz/registry.json",
          status: {
            activeScopeMode: "unified-wizos",
            currentWorkspace: { ...uninitSummary, boundaryMode: "peers" },
            availableWorkspaces: [{ ...uninitSummary, boundaryMode: "peers" }],
            initialized: true,
          },
        };
        return new Response(
          JSON.stringify({ ok: true, id: parsed.id, result: configureResult }),
          { status: 200 },
        );
      },
    });

    const response = await client.configureWorkspaceBoundary?.({
      boundaryMode: "peers",
      peerPaths: ["../mobile", "../billing"],
      siloId: "work",
    });

    assert.equal(captured.length, 1);
    assert.equal(captured[0]?.method, "workspace.configureBoundary");
    assert.deepEqual(captured[0]?.params, {
      boundaryMode: "peers",
      peerPaths: ["../mobile", "../billing"],
      siloId: "work",
    });
    assert.equal(response?.status.currentWorkspace.boundaryMode, "peers");
    assert.equal(response?.updatedManifestPath, "/tmp/billing/.wikiwiz/config.yaml");

    // `WOS-83` replaced the 501 placeholder with the real Host handler. An uninitialized workspace
    // is refused honestly (never silently onboarded) and nothing is written outside it.
    const hostHandle = createWikiWizHostService({
      defaultWorkspacePath: "/tmp/nonexistent-boundary-workspace",
    });
    try {
      await assert.rejects(
        async () =>
          hostHandle.service["workspace.configureBoundary"](
            { boundaryMode: "walled-garden" },
            {},
          ),
        (error: unknown) => {
          assert.ok(error instanceof WikiWizHostError);
          assert.notEqual(error.code, "UNIMPLEMENTED");
          assert.equal(error.code, "VALIDATION_ERROR");
          assert.match(error.message, /requires an initialized WikiWiz workspace/u);
          return true;
        },
      );
    } finally {
      hostHandle.close();
    }
  });
});
