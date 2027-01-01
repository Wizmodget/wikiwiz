/**
 * Regression & E2E tests for WOS-221:
 * 1. `assertSafeBoundaryTarget`, `workspace.setConnectionEdge`, and `workspace.configureBoundary`
 *    allow validated direct `managed-separate` vault directories under `<homeDir>/.wikiwiz/vaults/<dir>`
 *    while continuing to reject secret/config roots, traversal escapes, and symlink escapes.
 * 2. `wikiwiz_check` (including `include_context: true`), `node_read`, and `graph_impact`
 *    consistently apply `resolveDirectionalVaultSnapshot` (`D021` 1-hop directional edges).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createDefaultHostToolDependencies,
  createWikiWizToolDefinitions,
  findWikiWizToolDefinition,
  openWorkspaceRuntime,
} from "../src/index.js";
import type {
  GraphImpactResult,
  NodeReadToolOutput,
  WikiWizCheckToolOutput,
  WikiWizSearchToolOutput,
  WikiWizToolDefinition,
} from "../src/index.js";
import {
  assertSafeBoundaryTarget,
  workspaceConfigureBoundary,
  workspaceSetConnectionEdge,
} from "../src/service/workspace.js";
import { commitRepo, manifestYaml, seedVault, writeRepoFile } from "./support/vault-fixture.js";

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function toolNamed(
  definitions: readonly WikiWizToolDefinition<any, any>[],
  name: string,
): WikiWizToolDefinition<any, any> {
  const found = findWikiWizToolDefinition(definitions, name);
  assert.ok(found !== null, `expected tool "${name}"`);
  return found;
}

// ============================================================================
// Part 1: `assertSafeBoundaryTarget` & managed-separate vault connections
// ============================================================================

test("assertSafeBoundaryTarget permits concrete managed-separate vault dirs under <homeDir>/.wikiwiz/vaults/<dir>", (t) => {
  const fakeHome = makeTempDir(t, "wos221-home-");
  const wikiwizHome = path.join(fakeHome, ".wikiwiz");
  const vaultsRoot = path.join(wikiwizHome, "vaults");
  const vaultA = path.join(vaultsRoot, "alpha-1234abcd");
  const vaultNotCreatedYet = path.join(vaultsRoot, "beta-5678ef01");
  fs.mkdirSync(vaultA, { recursive: true });

  const opts = { homeDir: fakeHome, wikiwizHomeDir: wikiwizHome };

  assert.doesNotThrow(() => {
    assertSafeBoundaryTarget(vaultA, "targetWorkspacePath", opts);
  });
  assert.doesNotThrow(() => {
    assertSafeBoundaryTarget(vaultNotCreatedYet, "targetWorkspacePath", opts);
  });

  // Also permits symlink that stays strictly inside `vaultsRoot` pointing to a real directory.
  const inVaultSymlink = path.join(vaultsRoot, "gamma-symlink");
  fs.symlinkSync(vaultA, inVaultSymlink);
  assert.doesNotThrow(() => {
    assertSafeBoundaryTarget(inVaultSymlink, "targetWorkspacePath", opts);
  });
});

test("assertSafeBoundaryTarget rejects ~/.wikiwiz roots, config files, traversal, symlinks, ~/.ssh, and /etc", (t) => {
  const fakeHome = makeTempDir(t, "wos221-sec-home-");
  const outsideDir = makeTempDir(t, "wos221-outside-");
  const wikiwizHome = path.join(fakeHome, ".wikiwiz");
  const vaultsRoot = path.join(wikiwizHome, "vaults");
  const validVault = path.join(vaultsRoot, "alpha-1234abcd");
  const nestedSubdir = path.join(validVault, "subdir");
  const aiSettingsFile = path.join(wikiwizHome, "ai-settings.json");
  const registryFile = path.join(wikiwizHome, "registry.json");
  const regularFileInVaults = path.join(vaultsRoot, "not-a-dir.json");
  const sshDir = path.join(fakeHome, ".ssh");
  fs.mkdirSync(nestedSubdir, { recursive: true });
  fs.mkdirSync(sshDir, { recursive: true });
  fs.writeFileSync(aiSettingsFile, "{}\n", "utf8");
  fs.writeFileSync(registryFile, "{}\n", "utf8");
  fs.writeFileSync(regularFileInVaults, "{}\n", "utf8");

  const symlinkToEtc = path.join(vaultsRoot, "escape-etc");
  fs.symlinkSync("/etc", symlinkToEtc);
  const symlinkToRegistry = path.join(vaultsRoot, "escape-registry");
  fs.symlinkSync(registryFile, symlinkToRegistry);
  const symlinkToOutside = path.join(vaultsRoot, "escape-outside");
  fs.symlinkSync(outsideDir, symlinkToOutside);
  const danglingSymlink = path.join(vaultsRoot, "dangling-escape");
  fs.symlinkSync(path.join(outsideDir, "does-not-exist"), danglingSymlink);

  const opts = { homeDir: fakeHome, wikiwizHomeDir: wikiwizHome };
  const rejectedTargets: readonly [string, string][] = [
    [fakeHome, "home directory itself"],
    [wikiwizHome, "~/.wikiwiz root"],
    [vaultsRoot, "~/.wikiwiz/vaults root"],
    [aiSettingsFile, "~/.wikiwiz/ai-settings.json"],
    [registryFile, "~/.wikiwiz/registry.json"],
    [path.join(vaultsRoot, "..", "registry.json"), "vaults/../registry.json traversal"],
    [nestedSubdir, "nested subdir inside vault"],
    [regularFileInVaults, "regular file inside vaults/"],
    [symlinkToEtc, "symlink escaping to /etc"],
    [symlinkToRegistry, "symlink escaping to registry.json"],
    [symlinkToOutside, "symlink escaping outside vaults/"],
    [danglingSymlink, "dangling symlink inside vaults/"],
    [sshDir, "~/.ssh"],
    ["/etc", "/etc"],
  ];

  for (const [target, label] of rejectedTargets) {
    assert.throws(
      () => assertSafeBoundaryTarget(target, "targetWorkspacePath", opts),
      /must not point/i,
      `expected rejection for ${label} (${target})`,
    );
  }
});

test("workspaceSetConnectionEdge and workspaceConfigureBoundary connect managed-separate vaults under <homeDir>/.wikiwiz/vaults/", (t) => {
  const fakeHome = makeTempDir(t, "wos221-conn-home-");
  const wikiwizHome = path.join(fakeHome, ".wikiwiz");
  const vaultsRoot = path.join(wikiwizHome, "vaults");
  const registryPath = path.join(wikiwizHome, "registry.json");
  fs.mkdirSync(vaultsRoot, { recursive: true });

  const seedA = seedVault(t, {
    workspaceId: "managed-alpha",
    name: "Managed Alpha",
    nodes: [{ id: "alpha-home", title: "Alpha Home", body: "Alpha root." }],
  });
  const seedB = seedVault(t, {
    workspaceId: "managed-beta",
    name: "Managed Beta",
    nodes: [{ id: "beta-home", title: "Beta Home", body: "Beta root." }],
  });

  const vaultA = path.join(vaultsRoot, "managed-alpha-aaaa1111");
  const vaultB = path.join(vaultsRoot, "managed-beta-bbbb2222");
  fs.cpSync(seedA.dir, vaultA, { recursive: true });
  fs.cpSync(seedB.dir, vaultB, { recursive: true });

  const hooks = { homeDir: fakeHome, registryPath };
  const runtimeA = openWorkspaceRuntime({ workspacePath: vaultA, mode: "worktree" });
  t.after(() => runtimeA.close());

  const edgeResult = workspaceSetConnectionEdge(
    runtimeA,
    {
      targetWorkspaceId: "managed-beta",
      targetWorkspacePath: vaultB,
      activeReadsPeer: true,
      peerReadsActive: false,
    },
    undefined,
    hooks,
  );
  assert.ok(edgeResult.connections.some((edge) => edge.targetWorkspaceId === "managed-beta"));

  const boundaryResult = workspaceConfigureBoundary(
    runtimeA,
    {
      boundaryMode: "peers",
      peerPaths: [vaultB],
    },
    undefined,
    hooks,
  );
  assert.equal(boundaryResult.status.currentWorkspace.boundaryMode, "peers");
  assert.equal(fs.existsSync(path.join(vaultA, ".wikiwiz", "config.yaml")), true);
  assert.equal(fs.existsSync(path.join(vaultB, ".wikiwiz", "config.yaml")), true);
});

// ============================================================================
// Part 2: Directional 1-hop parity across check, node_read, and graph_impact
// ============================================================================

function seedThreeVaultChain(
  t: test.TestContext,
  options: { readonly activeReadsBeta: boolean },
) {
  const vaultC = seedVault(t, {
    workspaceId: "vault-c",
    name: "Vault C",
    nodes: [
      {
        id: "decision-c-transitive",
        title: "Vault C Transitive Rule",
        type: "decision",
        status: "ratified-decision",
        body: "Transitive token zorblax999 lives in Vault C.",
        scopes: ["domain:parity"],
        invariants: { c_transitive_rule: true },
      },
    ],
  });

  const vaultB = seedVault(t, {
    workspaceId: "vault-b",
    name: "Vault B",
    nodes: [
      {
        id: "decision-b-linked",
        title: "Vault B Linked Rule",
        type: "decision",
        status: "ratified-decision",
        body: "Linked token quux777 lives in Vault B.",
        scopes: ["domain:parity"],
        invariants: { b_linked_rule: true },
      },
      {
        id: "decision-b-unlinked",
        title: "Vault B Unlinked Rule",
        type: "decision",
        status: "ratified-decision",
        body: "Unlinked token plugh888 lives in Vault B.",
        scopes: ["domain:parity"],
        invariants: { b_unlinked_rule: true },
      },
    ],
  });

  // B reads C (1-hop from B, 2-hop from A -> must NEVER leak into A)
  writeRepoFile(
    vaultB.dir,
    ".wikiwiz/config.yaml",
    [
      manifestYaml({
        workspaceId: "vault-b",
        name: "Vault B",
        boundaryMode: "peers",
        peers: [JSON.stringify(vaultC.dir)],
      }),
      "connections:",
      "  vault-c:",
      `    target_workspace_path: ${JSON.stringify(vaultC.dir)}`,
      "    target_workspace_name: Vault C",
      "    active_reads_peer: true",
      "    peer_reads_active: false",
      "",
    ].join("\n"),
  );
  commitRepo(vaultB.dir, "connect B -> C");

  const vaultA = seedVault(t, {
    workspaceId: "vault-a",
    name: "Vault A",
    nodes: [
      {
        id: "decision-a-local",
        title: "Vault A Local Rule",
        type: "decision",
        status: "ratified-decision",
        body: "Local rule referencing [[decision-b-linked]].",
        scopes: ["domain:parity"],
        links: { constrains: ["decision-b-linked"] },
      },
    ],
  });

  // Declare vault-b in legacy `peers` AND explicitly control it via `connections.active_reads_peer`.
  writeRepoFile(
    vaultA.dir,
    ".wikiwiz/config.yaml",
    [
      manifestYaml({
        workspaceId: "vault-a",
        name: "Vault A",
        boundaryMode: "peers",
        peers: [JSON.stringify(vaultB.dir)],
      }),
      "connections:",
      "  vault-b:",
      `    target_workspace_path: ${JSON.stringify(vaultB.dir)}`,
      "    target_workspace_name: Vault B",
      `    active_reads_peer: ${options.activeReadsBeta ? "true" : "false"}`,
      "    peer_reads_active: true",
      "",
    ].join("\n"),
  );
  commitRepo(vaultA.dir, `configure A -> B activeReadsPeer=${String(options.activeReadsBeta)}`);

  return { vaultA, vaultB, vaultC };
}

test("wikiwiz_check, node_read, graph_impact, and wikiwiz_search honor activeReadsPeer: true and 1-hop non-transitivity", async (t) => {
  const { vaultA } = seedThreeVaultChain(t, { activeReadsBeta: true });
  const definitions = createWikiWizToolDefinitions(createDefaultHostToolDependencies());

  const searchRes = (
    await toolNamed(definitions, "wikiwiz_search").execute(
      { query: "quux777", workspace_path: vaultA.dir },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-true" },
    )
  ).value as WikiWizSearchToolOutput;
  assert.ok(searchRes.hits.some((hit) => hit.nodeId === "decision-b-linked"));

  const checkRes = (
    await toolNamed(definitions, "wikiwiz_check").execute(
      {
        scopes: ["domain:parity"],
        plan_summary: "Update parity behavior",
        include_context: true,
        workspace_path: vaultA.dir,
      },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-true" },
    )
  ).value as WikiWizCheckToolOutput;
  const checkIds = checkRes.constraints.map((item) => item.nodeId);
  assert.ok(checkIds.includes("decision-a-local"));
  assert.ok(checkIds.includes("decision-b-linked"), "activeReadsPeer: true peer must appear in wikiwiz_check");
  assert.ok(checkIds.includes("decision-b-unlinked"));
  assert.ok(
    !checkIds.includes("decision-c-transitive"),
    "2-hop peer Vault C must NOT leak into wikiwiz_check",
  );
  assert.ok(checkRes.includedContextMarkdown?.includes("quux777"));
  assert.ok(!checkRes.includedContextMarkdown?.includes("zorblax999"));

  const readLinked = (
    await toolNamed(definitions, "node_read").execute(
      { node_id: "decision-b-linked", workspace_path: vaultA.dir },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-true" },
    )
  ).value as NodeReadToolOutput;
  assert.equal(readLinked.found, true);

  const readTransitive = (
    await toolNamed(definitions, "node_read").execute(
      { node_id: "decision-c-transitive", workspace_path: vaultA.dir },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-true" },
    )
  ).value as NodeReadToolOutput;
  assert.equal(readTransitive.found, false, "2-hop peer Vault C must NOT be readable via node_read");

  const graphRes = (
    await toolNamed(definitions, "graph_impact").execute(
      { workspace_path: vaultA.dir },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-true" },
    )
  ).value as GraphImpactResult;
  const graphIds = graphRes.nodes.map((node) => node.id);
  assert.ok(graphIds.includes("decision-a-local"));
  assert.ok(
    graphIds.includes("decision-b-linked"),
    "linked foreign doc in activeReadsPeer: true vault must appear in graph_impact",
  );
  assert.ok(
    !graphIds.includes("decision-b-unlinked"),
    "unlinked foreign doc must remain excluded from graph_impact (D021)",
  );
  assert.ok(
    !graphIds.includes("decision-c-transitive"),
    "2-hop peer Vault C must NOT leak into graph_impact",
  );
});

test("wikiwiz_check, node_read, graph_impact, and wikiwiz_search honor activeReadsPeer: false override over legacy peers", async (t) => {
  const { vaultA } = seedThreeVaultChain(t, { activeReadsBeta: false });
  const definitions = createWikiWizToolDefinitions(createDefaultHostToolDependencies());

  const searchRes = (
    await toolNamed(definitions, "wikiwiz_search").execute(
      { query: "quux777", workspace_path: vaultA.dir },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-false" },
    )
  ).value as WikiWizSearchToolOutput;
  assert.ok(
    !searchRes.hits.some((hit) => hit.nodeId === "decision-b-linked"),
    "activeReadsPeer: false must exclude Vault B from wikiwiz_search",
  );

  const checkRes = (
    await toolNamed(definitions, "wikiwiz_check").execute(
      {
        scopes: ["domain:parity"],
        plan_summary: "Update parity behavior",
        include_context: true,
        workspace_path: vaultA.dir,
      },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-false" },
    )
  ).value as WikiWizCheckToolOutput;
  const checkIds = checkRes.constraints.map((item) => item.nodeId);
  assert.ok(checkIds.includes("decision-a-local"));
  assert.ok(
    !checkIds.includes("decision-b-linked"),
    "activeReadsPeer: false must override legacy peers in wikiwiz_check",
  );
  assert.ok(!checkIds.includes("decision-b-unlinked"));
  assert.ok(!checkIds.includes("decision-c-transitive"));
  assert.ok(!checkRes.includedContextMarkdown?.includes("quux777"));
  assert.ok(!checkRes.includedContextMarkdown?.includes("b_linked_rule"));

  const readLinked = (
    await toolNamed(definitions, "node_read").execute(
      { node_id: "decision-b-linked", workspace_path: vaultA.dir },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-false" },
    )
  ).value as NodeReadToolOutput;
  assert.equal(
    readLinked.found,
    false,
    "activeReadsPeer: false must block reading Vault B via node_read",
  );

  const graphRes = (
    await toolNamed(definitions, "graph_impact").execute(
      { workspace_path: vaultA.dir },
      { workspacePath: vaultA.dir, sessionId: "wos221-test-false" },
    )
  ).value as GraphImpactResult;
  const graphIds = graphRes.nodes.map((node) => node.id);
  assert.ok(graphIds.includes("decision-a-local"));
  assert.ok(
    !graphIds.includes("decision-b-linked"),
    "activeReadsPeer: false must exclude even linked Vault B docs from graph_impact",
  );
  assert.ok(!graphIds.includes("decision-b-unlinked"));
  assert.ok(!graphIds.includes("decision-c-transitive"));
});
