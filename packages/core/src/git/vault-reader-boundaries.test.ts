/**
 * `D012` workspace-boundary suite for `GitRefVaultReadProvider` (`WOS-78` / `WOS-80`).
 *
 * Covers the three explicit boundary modes end to end:
 * - `"walled-garden"` isolation (local `wiki/` only, even with configured/sibling vaults),
 * - `"inherits"` parent merging from arbitrary `~` / absolute / relative paths with
 *   read-only `originKind: "inherited-parent"` provenance and local ID shadowing,
 * - `"peers"` opt-in one-hop sibling merging (`originKind: "peer-workspace"`) with
 *   canonical-path self-link/dedup guards, `A <-> B` cycle safety, and the
 *   non-transitive `A -> B -> C` wall.
 *
 * Fixtures are throwaway directories under the OS temp dir; only the two `git-ref`
 * cases create real offline Git repositories.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";

import type { NodeDiagnostic, VaultSnapshot } from "../contracts/index.js";
import { createVaultReadProvider } from "./vault-reader.js";

interface NodeFixture {
  readonly id: string;
  readonly body?: string;
}

interface VaultFixtureOptions {
  readonly id: string;
  readonly name?: string;
  readonly role?: "org-root" | "product-workspace";
  readonly boundaryMode?: "walled-garden" | "inherits" | "peers";
  readonly inheritsFrom?: string;
  readonly peers?: readonly string[];
  readonly nodes?: readonly NodeFixture[];
}

function makeTempRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos80-boundary-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function manifestYaml(options: VaultFixtureOptions): string {
  return [
    "schema_version: 0.1.0",
    "workspace:",
    `  id: ${options.id}`,
    `  name: ${options.name ?? options.id}`,
    `  role: ${options.role ?? "product-workspace"}`,
    ...(options.boundaryMode !== undefined ? [`  boundary_mode: ${options.boundaryMode}`] : []),
    ...(options.inheritsFrom !== undefined ? [`  inherits_from: ${options.inheritsFrom}`] : []),
    ...(options.peers !== undefined
      ? ["  peers:", ...options.peers.map((peer) => `    - ${peer}`)]
      : []),
    "  nodes_dir: wiki",
    "storage:",
    "  canonical_ref: refs/heads/main",
    "  derived_index: .wikiwiz/index.sqlite",
    "  staging_store: .wikiwiz/staging.sqlite",
    "  telemetry_store: .wikiwiz/telemetry.sqlite",
    "ontology:",
    "  packs:",
    "    - wizos-core-v1",
    "model_tiers:",
    "  frontier:",
    '    posture: "Ambiguity resolution, architecture"',
    "  economy:",
    '    posture: "Spec-locked execution, deterministic hygiene"',
    "",
  ].join("\n");
}

function nodeMarkdown(node: NodeFixture): string {
  return [
    "---",
    `id: ${node.id}`,
    "type: decision",
    "status: active-truth",
    "owners: [john]",
    "scopes:",
    "  - domain:boundary-test",
    "---",
    "",
    `# ${node.id}`,
    "",
    node.body ?? `Body for ${node.id}.`,
    "",
  ].join("\n");
}

function writeFile(root: string, relativePath: string, contents: string): void {
  const absolutePath = path.join(root, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, "utf8");
}

/** Creates a worktree-mode vault (no Git needed) and returns its root. */
function writeVault(root: string, options: VaultFixtureOptions): string {
  writeFile(root, ".wikiwiz/config.yaml", manifestYaml(options));
  for (const node of options.nodes ?? []) {
    writeFile(root, `wiki/nodes/${node.id}.md`, nodeMarkdown(node));
  }
  return root;
}

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function commitRepo(dir: string, message: string): string {
  execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-80",
      "-c",
      "user.email=wos80@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { encoding: "utf8" },
  );
  return git(dir, ["rev-parse", "HEAD"]);
}

/** Creates a committed Git vault and returns its root. */
function commitVault(root: string, options: VaultFixtureOptions): string {
  execFileSync("git", ["init", "-q", "-b", "main", root], { encoding: "utf8" });
  writeVault(root, options);
  commitRepo(root, `vault ${options.id}`);
  return root;
}

function nodeIds(snapshot: VaultSnapshot): readonly string[] {
  return snapshot.nodes.map((node) => node.id);
}

function findNode(snapshot: VaultSnapshot, id: string) {
  const node = snapshot.nodes.find((candidate) => candidate.id === id);
  assert.ok(node !== undefined, `expected node "${id}" in [${nodeIds(snapshot).join(", ")}]`);
  return node;
}

function warnings(snapshot: VaultSnapshot, code: NodeDiagnostic["code"]): readonly NodeDiagnostic[] {
  return snapshot.diagnostics.filter((diagnostic) => diagnostic.code === code);
}

function errorDiagnostics(snapshot: VaultSnapshot): readonly NodeDiagnostic[] {
  return snapshot.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
}

/** Runs `body` with `HOME` pointed at a throwaway directory (for `~/...` expansion). */
function withFakeHome<T>(t: TestContext, body: (home: string) => T): T {
  const home = makeTempRoot(t);
  const original = process.env["HOME"];
  process.env["HOME"] = home;
  try {
    return body(home);
  } finally {
    if (original === undefined) {
      delete process.env["HOME"];
    } else {
      process.env["HOME"] = original;
    }
  }
}

/* -------------------------------------------------------------------------------------------- */
/* walled-garden                                                                                 */
/* -------------------------------------------------------------------------------------------- */

test("walled-garden reads only local nodes even when sibling vaults exist nearby", (t) => {
  const root = makeTempRoot(t);
  // A sibling Org vault named `wiki/` next to the child, plus an unrelated sibling vault.
  writeVault(path.join(root, "wiki"), { id: "sibling-org", nodes: [{ id: "org-node" }] });
  writeVault(path.join(root, "other-peer"), { id: "other-peer", nodes: [{ id: "peer-node" }] });
  const child = writeVault(path.join(root, "child-vault"), {
    id: "child-vault",
    nodes: [{ id: "local-node" }],
  });

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: child, mode: "worktree" });

  assert.deepEqual(nodeIds(snapshot), ["local-node"]);
  assert.equal(snapshot.inheritedCommitSha, null);
  assert.equal(snapshot.peerSnapshots, undefined);
  assert.deepEqual(snapshot.diagnostics, []);

  const local = findNode(snapshot, "local-node");
  assert.equal(local.provenance.inherited, false);
  assert.equal(local.provenance.originKind, "local");
  assert.equal(local.provenance.originWorkspaceId, "child-vault");
  assert.equal(local.provenance.originWorkspaceName, "child-vault");
});

test("an explicit walled-garden suppresses configured inherits_from and peers", (t) => {
  const root = makeTempRoot(t);
  const parent = writeVault(path.join(root, "org"), {
    id: "org",
    nodes: [{ id: "org-node" }],
  });
  const peer = writeVault(path.join(root, "peer"), {
    id: "peer",
    nodes: [{ id: "peer-node" }],
  });
  const child = writeVault(path.join(root, "child"), {
    id: "child",
    boundaryMode: "walled-garden",
    inheritsFrom: parent,
    peers: [peer],
    nodes: [{ id: "local-node" }],
  });

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: child, mode: "worktree" });

  assert.deepEqual(nodeIds(snapshot), ["local-node"]);
  assert.equal(snapshot.peerSnapshots, undefined);
  assert.deepEqual(warnings(snapshot, "SHADOWED_INHERITED_NODE"), []);
  assert.deepEqual(errorDiagnostics(snapshot), []);
});

/* -------------------------------------------------------------------------------------------- */
/* inherits: arbitrary paths, provenance, shadowing                                              */
/* -------------------------------------------------------------------------------------------- */

test("inherits_from accepts an absolute parent far outside any ../wiki layout", (t) => {
  const root = makeTempRoot(t);
  const parent = writeVault(path.join(root, "profile", "student-profile"), {
    id: "student-profile",
    name: "Student Profile",
    role: "org-root",
    nodes: [
      { id: "profile-node" },
      { id: "shared-node", body: "Parent copy of the shared node." },
    ],
  });
  const child = writeVault(path.join(root, "products", "thesis"), {
    id: "thesis",
    name: "Thesis Workspace",
    inheritsFrom: parent,
    nodes: [{ id: "shared-node", body: "Local copy wins." }],
  });

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: child, mode: "worktree" });

  assert.deepEqual(nodeIds(snapshot), ["profile-node", "shared-node"]);
  const inherited = findNode(snapshot, "profile-node");
  assert.equal(inherited.provenance.inherited, true);
  assert.equal(inherited.provenance.originKind, "inherited-parent");
  assert.equal(inherited.provenance.originWorkspaceId, "student-profile");
  assert.equal(inherited.provenance.originWorkspaceName, "Student Profile");
  assert.equal(inherited.provenance.vaultRole, "org-root");

  // Local ID always shadows the inherited ID, with a warning and local content.
  const shared = findNode(snapshot, "shared-node");
  assert.equal(shared.provenance.inherited, false);
  assert.equal(shared.provenance.originKind, "local");
  assert.match(shared.body, /Local copy wins\./);
  const shadow = warnings(snapshot, "SHADOWED_INHERITED_NODE");
  assert.equal(shadow.length, 1);
  assert.equal(shadow[0]?.nodeId, "shared-node");
  assert.match(shadow[0]?.message ?? "", /shadowed by local node/);
  assert.deepEqual(errorDiagnostics(snapshot), []);
});

test("inherits_from expands ~/... home-directory prefixes", (t) => {
  withFakeHome(t, (home) => {
    const parent = writeVault(path.join(home, "vaults", "org-vault"), {
      id: "org-vault",
      name: "Org Vault",
      nodes: [{ id: "org-node" }],
    });
    assert.ok(fs.existsSync(path.join(parent, ".wikiwiz", "config.yaml")));

    const childRoot = makeTempRoot(t);
    const child = writeVault(path.join(childRoot, "child"), {
      id: "child",
      inheritsFrom: "~/vaults/org-vault",
      nodes: [{ id: "local-node" }],
    });

    const snapshot = createVaultReadProvider().readSnapshot({
      workspaceRoot: child,
      mode: "worktree",
    });
    assert.deepEqual(nodeIds(snapshot), ["local-node", "org-node"]);
    assert.equal(findNode(snapshot, "org-node").provenance.originWorkspaceId, "org-vault");
  });
});

test("a self-referential inherits_from is ignored instead of duplicating local nodes", (t) => {
  const root = makeTempRoot(t);
  const child = writeVault(path.join(root, "child"), {
    id: "child",
    inheritsFrom: ".",
    nodes: [{ id: "local-node" }],
  });

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: child, mode: "worktree" });
  assert.deepEqual(nodeIds(snapshot), ["local-node"]);
  assert.deepEqual(warnings(snapshot, "SHADOWED_INHERITED_NODE"), []);
});

/* -------------------------------------------------------------------------------------------- */
/* peers: one hop, provenance, cycles, non-transitivity                                          */
/* -------------------------------------------------------------------------------------------- */

test("peers mode merges one-hop peer vaults with peer-workspace provenance", (t) => {
  const root = makeTempRoot(t);
  const peer = writeVault(path.join(root, "sibling"), {
    id: "sibling",
    name: "Sibling Vault",
    role: "org-root",
    nodes: [{ id: "peer-node" }],
  });
  const child = writeVault(path.join(root, "child"), {
    id: "child",
    boundaryMode: "peers",
    peers: [peer],
    nodes: [{ id: "local-node" }],
  });

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: child, mode: "worktree" });

  assert.deepEqual(nodeIds(snapshot), ["local-node", "peer-node"]);
  const peerNode = findNode(snapshot, "peer-node");
  assert.equal(peerNode.provenance.inherited, true);
  assert.equal(peerNode.provenance.originKind, "peer-workspace");
  assert.equal(peerNode.provenance.originWorkspaceId, "sibling");
  assert.equal(peerNode.provenance.originWorkspaceName, "Sibling Vault");
  assert.equal(peerNode.provenance.vaultRole, "org-root");

  assert.equal(snapshot.peerSnapshots?.length, 1);
  const summary = snapshot.peerSnapshots?.[0];
  assert.equal(summary?.workspaceId, "sibling");
  assert.equal(summary?.workspaceName, "Sibling Vault");
  assert.equal(summary?.workspaceRoot, peer);
  assert.equal(summary?.sourceRef, "worktree");
  assert.equal(summary?.commitSha, null);
  assert.equal(summary?.nodeCount, 1);
  assert.deepEqual(errorDiagnostics(snapshot), []);
});

test("peers mode also merges a configured inherits_from parent when present", (t) => {
  const root = makeTempRoot(t);
  const parent = writeVault(path.join(root, "org"), {
    id: "org",
    nodes: [{ id: "parent-node" }],
  });
  const peer = writeVault(path.join(root, "peer"), {
    id: "peer",
    nodes: [{ id: "peer-node" }],
  });
  const child = writeVault(path.join(root, "child"), {
    id: "child",
    boundaryMode: "peers",
    inheritsFrom: parent,
    peers: [peer],
    nodes: [{ id: "local-node" }],
  });

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: child, mode: "worktree" });

  assert.deepEqual(nodeIds(snapshot), ["local-node", "parent-node", "peer-node"]);
  assert.equal(findNode(snapshot, "parent-node").provenance.originKind, "inherited-parent");
  assert.equal(findNode(snapshot, "peer-node").provenance.originKind, "peer-workspace");
});

test("A -> B -> C never leaks C into A (non-transitive peers)", (t) => {
  const root = makeTempRoot(t);
  const c = writeVault(path.join(root, "c"), { id: "c-vault", nodes: [{ id: "c-node" }] });
  const b = writeVault(path.join(root, "b"), {
    id: "b-vault",
    boundaryMode: "peers",
    peers: [c],
    nodes: [{ id: "b-node" }],
  });
  const a = writeVault(path.join(root, "a"), {
    id: "a-vault",
    boundaryMode: "peers",
    peers: [b],
    nodes: [{ id: "a-node" }],
  });

  const provider = createVaultReadProvider();
  const snapshotA = provider.readSnapshot({ workspaceRoot: a, mode: "worktree" });
  assert.deepEqual(nodeIds(snapshotA), ["a-node", "b-node"]);
  assert.equal(nodeIds(snapshotA).includes("c-node"), false);
  assert.equal(snapshotA.peerSnapshots?.length, 1);
  assert.equal(snapshotA.peerSnapshots?.[0]?.workspaceId, "b-vault");
});

test("A <-> B mutual peers terminate without cycling or duplicating nodes", (t) => {
  const root = makeTempRoot(t);
  const aRoot = path.join(root, "a");
  const bRoot = path.join(root, "b");
  writeVault(aRoot, {
    id: "a-vault",
    boundaryMode: "peers",
    peers: [bRoot],
    nodes: [{ id: "a-node" }],
  });
  writeVault(bRoot, {
    id: "b-vault",
    boundaryMode: "peers",
    peers: [aRoot],
    nodes: [{ id: "b-node" }],
  });

  const provider = createVaultReadProvider();
  const snapshotA = provider.readSnapshot({ workspaceRoot: aRoot, mode: "worktree" });
  const snapshotB = provider.readSnapshot({ workspaceRoot: bRoot, mode: "worktree" });

  assert.deepEqual(nodeIds(snapshotA), ["a-node", "b-node"]);
  assert.deepEqual(nodeIds(snapshotB), ["a-node", "b-node"]);
  assert.equal(new Set(nodeIds(snapshotA)).size, nodeIds(snapshotA).length);
  assert.equal(snapshotA.peerSnapshots?.length, 1);
});

test("self-links and duplicate peer entries are deduplicated by canonical path", (t) => {
  const root = makeTempRoot(t);
  const peer = writeVault(path.join(root, "peer"), { id: "peer", nodes: [{ id: "peer-node" }] });
  const childRoot = path.join(root, "child");
  const child = writeVault(childRoot, {
    id: "child",
    boundaryMode: "peers",
    peers: [childRoot, ".", peer, peer, `./../${path.basename(peer)}`],
    nodes: [{ id: "local-node" }],
  });

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: child, mode: "worktree" });
  assert.deepEqual(nodeIds(snapshot), ["local-node", "peer-node"]);
  assert.equal(snapshot.peerSnapshots?.length, 1);
  assert.deepEqual(warnings(snapshot, "SHADOWED_INHERITED_NODE"), []);
});

test("missing peer paths are the normal unfederated case (skipped silently)", (t) => {
  const root = makeTempRoot(t);
  const child = writeVault(path.join(root, "child"), {
    id: "child",
    boundaryMode: "peers",
    peers: [path.join(root, "does-not-exist"), path.join(root, "not-a-vault.txt")],
    nodes: [{ id: "local-node" }],
  });
  writeFile(root, "not-a-vault.txt", "not a directory");

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: child, mode: "worktree" });
  assert.deepEqual(nodeIds(snapshot), ["local-node"]);
  assert.equal(snapshot.peerSnapshots, undefined);
  assert.deepEqual(snapshot.diagnostics, []);
});

test("peers expand ~/... entries and sort peer summaries deterministically", (t) => {
  withFakeHome(t, (home) => {
    writeVault(path.join(home, "vaults", "zeta"), {
      id: "zeta",
      nodes: [{ id: "zeta-node" }],
    });
    writeVault(path.join(home, "vaults", "alpha"), {
      id: "alpha",
      nodes: [{ id: "alpha-node" }],
    });
    const childRoot = makeTempRoot(t);
    const child = writeVault(path.join(childRoot, "child"), {
      id: "child",
      boundaryMode: "peers",
      peers: ["~/vaults/zeta", "~/vaults/alpha"],
      nodes: [{ id: "local-node" }],
    });

    const snapshot = createVaultReadProvider().readSnapshot({
      workspaceRoot: child,
      mode: "worktree",
    });
    assert.deepEqual(nodeIds(snapshot), ["alpha-node", "local-node", "zeta-node"]);
    assert.deepEqual(
      snapshot.peerSnapshots?.map((summary) => summary.workspaceId),
      ["alpha", "zeta"],
    );
  });
});

test("includePeers:false suppresses only peers; includeInherited:false suppresses only the parent", (t) => {
  const root = makeTempRoot(t);
  const parent = writeVault(path.join(root, "org"), { id: "org", nodes: [{ id: "parent-node" }] });
  const peer = writeVault(path.join(root, "peer"), { id: "peer", nodes: [{ id: "peer-node" }] });
  const child = writeVault(path.join(root, "child"), {
    id: "child",
    boundaryMode: "peers",
    inheritsFrom: parent,
    peers: [peer],
    nodes: [{ id: "local-node" }],
  });

  const provider = createVaultReadProvider();
  const withoutPeers = provider.readSnapshot({
    workspaceRoot: child,
    mode: "worktree",
    includePeers: false,
  });
  assert.deepEqual(nodeIds(withoutPeers), ["local-node", "parent-node"]);
  assert.equal(withoutPeers.peerSnapshots, undefined);

  const withoutParent = provider.readSnapshot({
    workspaceRoot: child,
    mode: "worktree",
    includeInherited: false,
  });
  assert.deepEqual(nodeIds(withoutParent), ["local-node", "peer-node"]);
});

/* -------------------------------------------------------------------------------------------- */
/* git-ref mode parity                                                                           */
/* -------------------------------------------------------------------------------------------- */

test("git-ref mode reads peers from their own canonical commit and stamps provenance", (t) => {
  const root = makeTempRoot(t);
  const peer = commitVault(path.join(root, "peer"), {
    id: "peer-vault",
    name: "Peer Vault",
    boundaryMode: "peers",
    peers: [path.join(root, "grandchild-that-must-not-leak")],
    nodes: [{ id: "peer-node" }],
  });
  const peerCommit = git(peer, ["rev-parse", "HEAD"]);

  // A configured but unreadable grandchild would fail loudly if A walked transitively.
  commitVault(path.join(root, "grandchild-that-must-not-leak"), {
    id: "grandchild",
    nodes: [{ id: "grandchild-node" }],
  });

  const childRoot = path.join(root, "child");
  execFileSync("git", ["init", "-q", "-b", "main", childRoot], { encoding: "utf8" });
  writeVault(childRoot, {
    id: "child-vault",
    boundaryMode: "peers",
    peers: [peer],
    nodes: [{ id: "local-node" }],
  });
  commitRepo(childRoot, "child vault");

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: childRoot });

  assert.equal(snapshot.sourceRef, "refs/heads/main");
  assert.deepEqual(nodeIds(snapshot), ["local-node", "peer-node"]);
  const peerNode = findNode(snapshot, "peer-node");
  assert.equal(peerNode.provenance.originKind, "peer-workspace");
  assert.equal(peerNode.provenance.originWorkspaceId, "peer-vault");
  assert.equal(peerNode.provenance.originWorkspaceName, "Peer Vault");
  assert.equal(peerNode.provenance.commitSha, peerCommit);
  assert.equal(snapshot.peerSnapshots?.[0]?.commitSha, peerCommit);
  assert.equal(nodeIds(snapshot).includes("grandchild-node"), false);
});

test("git-ref mode walled-garden ignores a neighbouring Git peer repository", (t) => {
  const root = makeTempRoot(t);
  commitVault(path.join(root, "peer"), { id: "peer", nodes: [{ id: "peer-node" }] });

  const childRoot = path.join(root, "child");
  execFileSync("git", ["init", "-q", "-b", "main", childRoot], { encoding: "utf8" });
  writeVault(childRoot, {
    id: "child",
    boundaryMode: "walled-garden",
    nodes: [{ id: "local-node" }],
  });
  commitRepo(childRoot, "child vault");

  const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: childRoot });
  assert.deepEqual(nodeIds(snapshot), ["local-node"]);
  assert.equal(snapshot.peerSnapshots, undefined);
});
