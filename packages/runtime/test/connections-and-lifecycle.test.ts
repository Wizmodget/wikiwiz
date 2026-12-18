/**
 * Reciprocal 1-hop connections, clean local node/graph views, and workspace lifecycle tests
 * (`D021`, `D022`, `D024`, `WOS-135`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { openWorkspaceRuntime } from "../src/runtime.js";
import { saveAtlasNode } from "../src/service/atlas.js";
import { graphImpact } from "../src/service/graph.js";
import { getNode, listNodes } from "../src/service/nodes.js";
import { storageConfigure } from "../src/service/storage.js";
import {
  workspaceDiscoverOpenFolders,
  workspacePickFolder,
  workspaceSetConnectionEdge,
  workspaceStatus,
} from "../src/service/workspace.js";
import {
  workspaceRegister,
  workspaceRename,
  workspaceUnregister,
} from "../src/service/workspace-register.js";
import { readWorkspaceRegistry } from "../src/workspace-registry.js";
import {
  commitRepo,
  initRepo,
  makeTempRoot,
  manifestYaml,
  nodeMarkdown,
  nodeRelativePath,
  writeRepoFile,
} from "./support/vault-fixture.js";

function seedCustomVault(
  t: test.TestContext,
  root: string,
  options: {
    readonly workspaceId: string;
    readonly name: string;
    readonly extraManifestLines?: readonly string[];
    readonly nodes: readonly {
      readonly id: string;
      readonly title: string;
      readonly body?: string;
      readonly links?: Readonly<Record<string, readonly string[]>>;
    }[];
  },
): string {
  const dir = path.join(root, options.workspaceId);
  fs.mkdirSync(dir, { recursive: true });
  initRepo(dir);
  const baseYaml = manifestYaml({
    workspaceId: options.workspaceId,
    name: options.name,
  });
  const finalYaml =
    options.extraManifestLines !== undefined && options.extraManifestLines.length > 0
      ? `${baseYaml}${options.extraManifestLines.join("\n")}\n`
      : baseYaml;
  writeRepoFile(dir, ".wikiwiz/config.yaml", finalYaml);
  for (const node of options.nodes) {
    writeRepoFile(
      dir,
      nodeRelativePath(node.id),
      nodeMarkdown({
        id: node.id,
        title: node.title,
        body: node.body ?? `Body for ${node.id}.`,
        ...(node.links !== undefined ? { links: node.links } : {}),
      }),
    );
  }
  commitRepo(dir, `seed ${options.workspaceId}`);
  t.after(() => {
    // Cleanup handled by parent temp root.
  });
  return dir;
}

test("workspace.setConnectionEdge mirrors reciprocal 1-hop read-only edges and enforces privacy invariants (D021 + D024)", (t) => {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const wikiwizHome = makeTempRoot(t, "wos135-home-");
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });

  const root = makeTempRoot(t, "wos135-conn-");
  const registryPath = path.join(wikiwizHome, "registry.json");

  const mobileDir = seedCustomVault(t, root, {
    workspaceId: "mobile-app",
    name: "Mobile App",
    extraManifestLines: [
      "approvals:",
      "  preset: balanced",
      "  category_overrides:",
      "    housekeeping: auto-save",
    ],
    nodes: [
      {
        id: "D001-mobile",
        title: "Mobile architecture",
        body: "Mobile reads [[D001-acme-org]] when needed.",
        links: { "derives-from": ["D001-acme-org"] },
      },
      {
        id: "D002-mobile-local",
        title: "Mobile local only",
      },
    ],
  });
  const orgDir = seedCustomVault(t, root, {
    workspaceId: "acme-org",
    name: "Acme Org",
    nodes: [
      { id: "D001-acme-org", title: "Acme Org Policy" },
      { id: "D002-acme-unlinked", title: "Acme Unlinked Doc" },
    ],
  });
  const thirdDir = seedCustomVault(t, root, {
    workspaceId: "secret-third",
    name: "Secret Third",
    nodes: [{ id: "D001-third", title: "Third Hop Secret" }],
  });

  workspaceRegister({ workspacePath: mobileDir }, undefined, { registryPath });
  workspaceRegister({ workspacePath: orgDir }, undefined, { registryPath });
  workspaceRegister({ workspacePath: thirdDir }, undefined, { registryPath });

  // Connect org -> third (so we can verify strictly 1-hop non-transitivity from mobile)
  const orgRuntime0 = openWorkspaceRuntime({ workspacePath: orgDir, mode: "worktree" });
  const thirdRuntime0 = openWorkspaceRuntime({ workspacePath: thirdDir, mode: "worktree" });
  t.after(() => {
    orgRuntime0.close();
    thirdRuntime0.close();
  });

  workspaceSetConnectionEdge(
    orgRuntime0,
    {
      targetWorkspaceId: "secret-third",
      targetWorkspacePath: thirdDir,
      activeReadsPeer: true,
      peerReadsActive: false,
    },
    undefined,
    { registryPath },
  );

  // Default private before connecting mobile -> org
  let mobileRuntime = openWorkspaceRuntime({ workspacePath: mobileDir, mode: "worktree" });
  t.after(() => mobileRuntime.close());
  const initialStatus = workspaceStatus(mobileRuntime, {}, undefined, undefined, { registryPath });
  assert.equal(initialStatus.currentWorkspace.boundaryMode, "walled-garden");
  assert.equal(initialStatus.currentWorkspace.connections, undefined);
  assert.deepEqual(initialStatus.currentWorkspace.approvals, {
    preset: "balanced",
    categoryOverrides: { housekeeping: "auto-save" },
  });

  // Toggle "Acme Org reads Mobile App" (peerReadsActive: true) WITHOUT mobile reading org yet
  const oneWayResult = workspaceSetConnectionEdge(
    mobileRuntime,
    {
      targetWorkspaceId: "acme-org",
      targetWorkspacePath: orgDir,
      activeReadsPeer: false,
      peerReadsActive: true,
    },
    undefined,
    {
      registryPath,
      refreshRuntime: (wsPath) => {
        if (path.resolve(wsPath) === path.resolve(mobileDir)) {
          mobileRuntime.close();
          mobileRuntime = openWorkspaceRuntime({ workspacePath: mobileDir, mode: "worktree" });
          return mobileRuntime;
        }
        return openWorkspaceRuntime({ workspacePath: wsPath, mode: "worktree" });
      },
    },
  );
  assert.equal(oneWayResult.edge.activeReadsPeer, false);
  assert.equal(oneWayResult.edge.peerReadsActive, true);
  assert.equal(oneWayResult.status?.currentWorkspace.boundaryMode, "walled-garden");
  assert.equal(oneWayResult.status?.currentWorkspace.connections?.length, 1);

  // Reciprocal mirror: switching to Acme Org shows `activeReadsPeer: true` for Mobile App!
  const orgRuntime1 = openWorkspaceRuntime({ workspacePath: orgDir, mode: "worktree" });
  t.after(() => orgRuntime1.close());
  const orgStatus1 = workspaceStatus(orgRuntime1, {}, undefined, undefined, { registryPath });
  const edgeToMobile = orgStatus1.currentWorkspace.connections?.find(
    (e) => e.targetWorkspaceId === "mobile-app",
  );
  assert.ok(edgeToMobile);
  assert.equal(edgeToMobile.activeReadsPeer, true);
  assert.equal(edgeToMobile.peerReadsActive, false);

  // Now toggle Mobile reads Acme Org ON as well (Both read)
  const bothResult = workspaceSetConnectionEdge(
    mobileRuntime,
    {
      targetWorkspaceId: "acme-org",
      activeReadsPeer: true,
      peerReadsActive: true,
    },
    undefined,
    {
      registryPath,
      refreshRuntime: (wsPath) => {
        if (path.resolve(wsPath) === path.resolve(mobileDir)) {
          mobileRuntime.close();
          mobileRuntime = openWorkspaceRuntime({ workspacePath: mobileDir, mode: "worktree" });
          return mobileRuntime;
        }
        return openWorkspaceRuntime({ workspacePath: wsPath, mode: "worktree" });
      },
    },
  );
  assert.equal(bothResult.edge.activeReadsPeer, true);
  assert.equal(bothResult.edge.peerReadsActive, true);

  // Strictly 1-hop: mobile sees Acme Org nodes in snapshot, NEVER Secret Third's nodes
  const mobileSnapshot = mobileRuntime.prepare().snapshot;
  assert.equal(
    mobileSnapshot.nodes.some((n) => n.id === "D001-acme-org"),
    true,
  );
  assert.equal(
    mobileSnapshot.nodes.some((n) => n.id === "D001-third"),
    false,
    "1-hop connections must never transitively traverse peer's own peers",
  );

  // Read-only across vaults: direct overwrite of peer node is rejected with GOVERNANCE_VIOLATION
  assert.throws(
    () =>
      saveAtlasNode(mobileRuntime, {
        mode: "auto-governed",
        operation: "patch-node",
        nodeId: "D001-acme-org",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D001-acme-org.md",
        rawMarkdown: nodeMarkdown({
          id: "D001-acme-org",
          title: "Hacked",
          type: "decision",
          status: "ratified-decision",
          body: "Attempted direct edit.",
        }),
      }),
    /GOVERNANCE_VIOLATION|non-local|read-only|stage-proposal|Acme Org/u,
  );

  // Clean local sidebar (`nodes.list`): excludes ALL foreign docs (`D021`), tags local nodes
  const listed = listNodes(mobileRuntime, {});
  assert.deepEqual(
    listed.items.map((item) => item.id).sort(),
    ["D001-mobile", "D002-mobile-local"],
  );
  for (const item of listed.items) {
    assert.equal(item.isLocal, true);
    assert.equal(item.owningWorkspaceId, "mobile-app");
    assert.equal(item.owningWorkspaceName, "Mobile App");
  }

  // Active `/` search (`nodes.list` with non-empty `query`): includes 1-hop `activeReadsPeer`
  // connected peers with CrossVaultProvenance while excluding 2-hop transitive vaults (`D021` §3).
  const searched = listNodes(mobileRuntime, { query: "Policy" });
  const connectedHit = searched.items.find((item) => item.id === "D001-acme-org");
  assert.ok(connectedHit, "non-empty query surfaces 1-hop connected peer document");
  assert.equal(connectedHit.isLocal, false);
  assert.equal(connectedHit.owningWorkspaceId, "acme-org");
  assert.equal(connectedHit.owningWorkspaceName, "Acme Org");
  assert.equal(
    fs.realpathSync(connectedHit.owningWorkspacePath ?? ""),
    fs.realpathSync(orgDir),
  );
  const twoHopSearch = listNodes(mobileRuntime, { query: "Third Hop Secret" });
  assert.equal(
    twoHopSearch.items.some((item) => item.id === "D001-third"),
    false,
    "2-hop transitive connected vaults must stay excluded from search",
  );

  // `nodes.get` on foreign linked doc resolves CrossVaultProvenance + originWorkspacePath
  const foreignDetail = getNode(mobileRuntime, { nodeId: "D001-acme-org" });
  assert.ok(foreignDetail.node !== null);
  assert.equal(foreignDetail.isLocal, false);
  assert.equal(foreignDetail.owningWorkspaceId, "acme-org");
  assert.equal(foreignDetail.owningWorkspaceName, "Acme Org");
  assert.equal(
    fs.realpathSync(foreignDetail.owningWorkspacePath ?? ""),
    fs.realpathSync(orgDir),
  );

  // Clean local System flow (`graph.impact`): excludes unlinked foreign docs (`D002-acme-unlinked`)
  // while keeping explicitly linked foreign ref (`D001-acme-org`)
  const impact = graphImpact(mobileRuntime, {});
  const impactIds = impact.nodes.map((n) => n.id).sort();
  assert.deepEqual(impactIds, ["D001-acme-org", "D001-mobile", "D002-mobile-local"]);
  const localImpactNode = impact.nodes.find((n) => n.id === "D001-mobile");
  const linkedForeignImpactNode = impact.nodes.find((n) => n.id === "D001-acme-org");
  assert.equal(localImpactNode?.isLocal, true);
  assert.equal(localImpactNode?.owningWorkspaceId, "mobile-app");
  assert.equal(linkedForeignImpactNode?.isLocal, false);
  assert.equal(linkedForeignImpactNode?.owningWorkspaceId, "acme-org");
  assert.equal(linkedForeignImpactNode?.owningWorkspaceName, "Acme Org");
});

test("workspace.rename and strictly non-destructive workspace.unregister preserve files and clean edges (D022)", (t) => {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const wikiwizHome = makeTempRoot(t, "wos135-life-home-");
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });

  const root = makeTempRoot(t, "wos135-life-");
  const registryPath = path.join(wikiwizHome, "registry.json");

  const alphaDir = seedCustomVault(t, root, {
    workspaceId: "alpha-app",
    name: "Alpha App",
    nodes: [{ id: "D001-alpha", title: "Alpha doc" }],
  });
  const betaDir = seedCustomVault(t, root, {
    workspaceId: "beta-app",
    name: "Beta App",
    nodes: [{ id: "D001-beta", title: "Beta doc" }],
  });

  workspaceRegister({ workspacePath: alphaDir }, undefined, { registryPath });
  workspaceRegister({ workspacePath: betaDir }, undefined, { registryPath });

  const alphaRuntime = openWorkspaceRuntime({ workspacePath: alphaDir, mode: "worktree" });
  t.after(() => alphaRuntime.close());
  workspaceSetConnectionEdge(
    alphaRuntime,
    {
      targetWorkspaceId: "beta-app",
      targetWorkspacePath: betaDir,
      activeReadsPeer: true,
      peerReadsActive: true,
    },
    undefined,
    { registryPath },
  );

  // Rename Beta App -> Beta Core while keeping workspace.id = "beta-app"
  const renamed = workspaceRename(
    { workspaceId: "beta-app", name: "Beta Core" },
    undefined,
    { registryPath },
  );
  assert.equal(renamed.workspaceId, "beta-app");
  assert.equal(renamed.previousName, "Beta App");
  assert.equal(renamed.name, "Beta Core");
  assert.equal(renamed.workspace.name, "Beta Core");

  // Registry reflects new display name without changing workspaceId
  const regAfterRename = readWorkspaceRegistry(registryPath).registry;
  const betaRow = regAfterRename.workspaces.find((w) => w.workspaceId === "beta-app");
  assert.equal(betaRow?.name, "Beta Core");

  // Non-destructive remove of Beta Core: removes registry row + active connection edge on Alpha,
  // while leaving Beta's directory and wiki/ markdown 100% intact on disk!
  const unregistered = workspaceUnregister(
    { workspacePath: betaDir },
    undefined,
    { registryPath },
  );
  assert.equal(unregistered.unregistered, true);
  assert.equal(unregistered.deletedFiles, false);
  assert.equal(unregistered.removedConnectionCount, 1);
  assert.equal(unregistered.nextWorkspace?.workspaceId, "alpha-app");
  assert.equal(fs.existsSync(path.join(betaDir, ".wikiwiz", "config.yaml")), true);
  assert.equal(fs.existsSync(path.join(betaDir, "wiki", "D001-beta.md")), true);

  const alphaRuntimeAfter = openWorkspaceRuntime({ workspacePath: alphaDir, mode: "worktree" });
  t.after(() => alphaRuntimeAfter.close());
  const alphaStatusAfter = workspaceStatus(alphaRuntimeAfter, {}, undefined, undefined, {
    registryPath,
  });
  assert.equal(alphaStatusAfter.currentWorkspace.connections, undefined);
  assert.equal(alphaStatusAfter.currentWorkspace.boundaryMode, "walled-garden");
});

test("workspace.discoverOpenFolders and workspace.pickFolder handle host discovery and absent picker honestly (D022)", async (t) => {
  const wikiwizHome = makeTempRoot(t, "wos135-disc-home-");
  const registryPath = path.join(wikiwizHome, "registry.json");
  const root = makeTempRoot(t, "wos135-disc-");

  const openPlain = path.join(root, "customer-portal");
  fs.mkdirSync(openPlain, { recursive: true });
  fs.writeFileSync(path.join(openPlain, "README.md"), "# Portal\n", "utf8");

  const openInitialized = seedCustomVault(t, root, {
    workspaceId: "already-wiki",
    name: "Already Wiki",
    nodes: [{ id: "home", title: "Home" }],
  });

  const discoveredDefault = await workspaceDiscoverOpenFolders({}, undefined, {
    registryPath,
    openFolders: [
      { folderPath: openPlain, source: "mcp-roots" },
      { folderPath: openPlain, source: "recent" }, // duplicate should dedupe
      { folderPath: openInitialized, source: "vscode" },
      { folderPath: path.join(root, "missing-folder"), source: "dsh" },
    ],
    supportsNativePicker: false,
  });
  assert.equal(discoveredDefault.supportsNativePicker, false);
  assert.equal(discoveredDefault.folders.length, 1);
  assert.equal(discoveredDefault.folders[0]?.displayName, "Customer Portal");
  assert.equal(discoveredDefault.folders[0]?.source, "mcp-roots");
  assert.equal(discoveredDefault.folders[0]?.hasExistingProjectSignals, true);

  const discoveredAll = await workspaceDiscoverOpenFolders(
    { includeInitialized: true },
    undefined,
    {
      registryPath,
      openFolders: [
        { folderPath: openPlain, source: "mcp-roots" },
        { folderPath: openInitialized, source: "vscode" },
      ],
      supportsNativePicker: true,
    },
  );
  assert.equal(discoveredAll.supportsNativePicker, true);
  assert.equal(discoveredAll.folders.length, 2);

  // Unsupported native picker returns honest signal
  const unsupportedPick = await workspacePickFolder({}, undefined, {});
  assert.equal(unsupportedPick.supportsNativePicker, false);
  assert.equal(unsupportedPick.cancelled, false);
  assert.equal(unsupportedPick.folderPath, null);

  // Supported native picker returns humanized displayName
  const picked = await workspacePickFolder({}, undefined, {
    pickFolder: async () => openPlain,
  });
  assert.equal(picked.supportsNativePicker, true);
  assert.equal(picked.cancelled, false);
  assert.equal(picked.folderPath, fs.realpathSync(openPlain));
  assert.equal(picked.displayName, "Customer Portal");

  // Cancelled native picker
  const cancelled = await workspacePickFolder({}, undefined, {
    pickFolder: async () => null,
  });
  assert.equal(cancelled.supportsNativePicker, true);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.folderPath, null);
});

test("workspace.status omits absent legacy inherits_from/peers targets while keeping existing ones", (t) => {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const wikiwizHome = makeTempRoot(t, "wos-missing-legacy-home-");
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });

  const root = makeTempRoot(t, "wos-missing-legacy-");
  const registryPath = path.join(wikiwizHome, "registry.json");

  seedCustomVault(t, root, {
    workspaceId: "real-peer",
    name: "Real Peer",
    nodes: [{ id: "D001-real", title: "Real doc" }],
  });

  const appDir = path.join(root, "app");
  fs.mkdirSync(appDir, { recursive: true });
  initRepo(appDir);
  writeRepoFile(
    appDir,
    ".wikiwiz/config.yaml",
    manifestYaml({
      workspaceId: "app",
      name: "App",
      inheritsFrom: "../missing-wiki",
      peers: ["../missing-peer", "../real-peer"],
    }),
  );
  writeRepoFile(appDir, nodeRelativePath("D001-app"), nodeMarkdown({ id: "D001-app", title: "App" }));
  commitRepo(appDir, "seed app");

  const appRuntime = openWorkspaceRuntime({ workspacePath: appDir, mode: "worktree" });
  t.after(() => appRuntime.close());

  const status = workspaceStatus(appRuntime, {}, undefined, undefined, { registryPath });
  assert.equal(status.currentWorkspace.inheritsFrom, "../missing-wiki");
  assert.deepEqual(
    status.currentWorkspace.connections?.map((edge) => ({
      id: edge.targetWorkspaceId,
      name: edge.targetWorkspaceName,
      activeReadsPeer: edge.activeReadsPeer,
    })),
    [{ id: "real-peer", name: "Real Peer", activeReadsPeer: true }],
  );
});

test("workspace.setConnectionEdge clears dangling edges for missing peers and rejects enabling new ones", (t) => {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const wikiwizHome = makeTempRoot(t, "wos-dangling-edge-home-");
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });

  const root = makeTempRoot(t, "wos-dangling-edge-");
  const registryPath = path.join(wikiwizHome, "registry.json");

  const alphaDir = seedCustomVault(t, root, {
    workspaceId: "alpha-app",
    name: "Alpha App",
    nodes: [{ id: "D001-alpha", title: "Alpha" }],
  });
  const betaDir = seedCustomVault(t, root, {
    workspaceId: "beta-app",
    name: "Beta App",
    nodes: [{ id: "D001-beta", title: "Beta" }],
  });

  let alphaRuntime = openWorkspaceRuntime({ workspacePath: alphaDir, mode: "worktree" });
  t.after(() => alphaRuntime.close());
  const refreshedPaths: string[] = [];
  const refreshRuntime = (wsPath: string) => {
    refreshedPaths.push(path.resolve(wsPath));
    if (path.resolve(wsPath) === fs.realpathSync(alphaDir)) {
      alphaRuntime.close();
      alphaRuntime = openWorkspaceRuntime({ workspacePath: alphaDir, mode: "worktree" });
      return alphaRuntime;
    }
    throw new Error(`unexpected refresh of missing peer: ${wsPath}`);
  };

  workspaceSetConnectionEdge(
    alphaRuntime,
    {
      targetWorkspaceId: "beta-app",
      targetWorkspacePath: betaDir,
      activeReadsPeer: true,
      peerReadsActive: true,
    },
    undefined,
    { registryPath },
  );
  const canonicalBeta = fs.realpathSync(betaDir);
  fs.rmSync(betaDir, { recursive: true, force: true });

  // Turning off one direction of a bidirectional dangling edge succeeds without touching beta.
  const narrowed = workspaceSetConnectionEdge(
    alphaRuntime,
    {
      targetWorkspaceId: "beta-app",
      targetWorkspacePath: canonicalBeta,
      activeReadsPeer: false,
      peerReadsActive: true,
    },
    undefined,
    { registryPath, refreshRuntime },
  );
  assert.equal(narrowed.updatedPeerConfigPath, undefined);
  assert.deepEqual(refreshedPaths, [fs.realpathSync(alphaDir)]);
  assert.deepEqual(
    narrowed.connections.map((edge) => ({
      id: edge.targetWorkspaceId,
      activeReadsPeer: edge.activeReadsPeer,
      peerReadsActive: edge.peerReadsActive,
    })),
    [{ id: "beta-app", activeReadsPeer: false, peerReadsActive: true }],
  );

  // Re-enabling a direction or connecting an unrelated missing peer is still rejected.
  assert.throws(
    () =>
      workspaceSetConnectionEdge(
        alphaRuntime,
        {
          targetWorkspaceId: "beta-app",
          targetWorkspacePath: canonicalBeta,
          activeReadsPeer: true,
          peerReadsActive: true,
        },
        undefined,
        { registryPath },
      ),
    /does not exist/u,
  );
  assert.throws(
    () =>
      workspaceSetConnectionEdge(
        alphaRuntime,
        {
          targetWorkspaceId: "gamma-app",
          targetWorkspacePath: path.join(root, "gamma-app"),
          activeReadsPeer: false,
          peerReadsActive: false,
        },
        undefined,
        { registryPath },
      ),
    /does not exist/u,
  );

  // Turning off the remaining direction removes the dangling edge completely.
  const cleared = workspaceSetConnectionEdge(
    alphaRuntime,
    {
      targetWorkspaceId: "beta-app",
      activeReadsPeer: false,
      peerReadsActive: false,
    },
    undefined,
    { registryPath, refreshRuntime },
  );
  assert.equal(cleared.updatedPeerConfigPath, undefined);
  assert.deepEqual(cleared.connections, []);
  assert.equal(cleared.status?.currentWorkspace.boundaryMode, "walled-garden");

  // Also clears a dangling legacy `inherits_from` target by workspace id / basename.
  const legacyDir = path.join(root, "legacy-app");
  fs.mkdirSync(legacyDir, { recursive: true });
  initRepo(legacyDir);
  writeRepoFile(
    legacyDir,
    ".wikiwiz/config.yaml",
    manifestYaml({
      workspaceId: "legacy-app",
      name: "Legacy App",
      inheritsFrom: "../missing-wiki",
    }),
  );
  writeRepoFile(
    legacyDir,
    nodeRelativePath("D001-legacy"),
    nodeMarkdown({ id: "D001-legacy", title: "Legacy" }),
  );
  commitRepo(legacyDir, "seed legacy");

  let legacyRuntime = openWorkspaceRuntime({ workspacePath: legacyDir, mode: "worktree" });
  t.after(() => legacyRuntime.close());
  const legacyCleared = workspaceSetConnectionEdge(
    legacyRuntime,
    {
      targetWorkspaceId: "missing-wiki",
      activeReadsPeer: false,
      peerReadsActive: false,
    },
    undefined,
    {
      registryPath,
      refreshRuntime: () => {
        legacyRuntime.close();
        legacyRuntime = openWorkspaceRuntime({ workspacePath: legacyDir, mode: "worktree" });
        return legacyRuntime;
      },
    },
  );
  assert.equal(legacyCleared.updatedPeerConfigPath, undefined);
  assert.equal(legacyCleared.status?.currentWorkspace.inheritsFrom, undefined);
  assert.equal(legacyCleared.status?.currentWorkspace.boundaryMode, "walled-garden");
});

test("workspace.setConnectionEdge, workspace.discoverOpenFolders, and nodes.list search support managed-separate and legacy scopeMode=workspace (D021 + D022)", async (t) => {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const wikiwizHome = makeTempRoot(t, "wos149-conn-home-");
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });

  const root = makeTempRoot(t, "wos149-conn-");
  const registryPath = path.join(wikiwizHome, "registry.json");

  const activeDir = seedCustomVault(t, root, {
    workspaceId: "active-app",
    name: "Active App",
    nodes: [
      {
        id: "D001-active",
        title: "Active local decision",
        body: "Local active vault document.",
      },
    ],
  });

  const managedProjectDir = path.join(root, "separate-peer");
  fs.mkdirSync(managedProjectDir, { recursive: true });
  initRepo(managedProjectDir);
  writeRepoFile(managedProjectDir, "README.md", "# Separate Peer\n");
  commitRepo(managedProjectDir, "init separate peer");

  const configured = storageConfigure(
    managedProjectDir,
    { mode: "managed-separate" },
    undefined,
    { registryPath },
  );
  const managedVaultRoot = configured.status.vaultPath;
  writeRepoFile(
    managedVaultRoot,
    nodeRelativePath("D010-separate-policy"),
    nodeMarkdown({
      id: "D010-separate-policy",
      title: "Separate Vault Policy",
      body: "Managed separate guardrail keyword: quantum-otter.",
    }),
  );

  // `workspace.discoverOpenFolders` sees the managed-separate folder as alreadyInitialized via storage-bindings.json.
  const discoveredHidden = await workspaceDiscoverOpenFolders(
    { includeInitialized: false },
    undefined,
    { registryPath, openFolders: [managedProjectDir] },
  );
  assert.equal(discoveredHidden.folders.length, 0);

  const discoveredAll = await workspaceDiscoverOpenFolders(
    { includeInitialized: true },
    undefined,
    { registryPath, openFolders: [managedProjectDir] },
  );
  assert.equal(discoveredAll.folders.length, 1);
  assert.equal(discoveredAll.folders[0]?.alreadyInitialized, true);

  let activeRuntime = openWorkspaceRuntime({ workspacePath: activeDir, mode: "worktree" });
  t.after(() => activeRuntime.close());

  const edge = workspaceSetConnectionEdge(
    activeRuntime,
    {
      targetWorkspaceId: "separate-peer",
      targetWorkspacePath: managedProjectDir,
      activeReadsPeer: true,
      peerReadsActive: false,
    },
    undefined,
    {
      registryPath,
      refreshRuntime: (wsPath) => {
        if (wsPath === activeDir) {
          activeRuntime.close();
          activeRuntime = openWorkspaceRuntime({ workspacePath: activeDir, mode: "worktree" });
        }
        return activeRuntime;
      },
    },
  );
  assert.ok(edge.updatedPeerConfigPath?.startsWith(managedVaultRoot));
  assert.equal(edge.connections[0]?.activeReadsPeer, true);

  // Empty-query `nodes.list` remains strictly local.
  const sidebar = listNodes(activeRuntime, { scopeMode: "workspace" });
  assert.deepEqual(
    sidebar.items.map((item) => item.id),
    ["D001-active"],
  );

  // Non-empty search includes 1-hop `activeReadsPeer` hits even with legacy `scopeMode: "workspace"`.
  const searched = listNodes(activeRuntime, {
    query: "quantum-otter",
    scopeMode: "workspace",
  });
  assert.deepEqual(
    searched.items.map((item) => item.id),
    ["D010-separate-policy"],
  );
  assert.equal(searched.items[0]?.owningWorkspaceId, "separate-peer");
});
