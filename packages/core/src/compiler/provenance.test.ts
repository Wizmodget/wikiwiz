/**
 * `D012` provenance & boundary suite for `context.compile` (`WOS-78` / `WOS-80`).
 *
 * The Context Compiler must:
 * - preserve `originKind` / `originWorkspaceId` / `originWorkspaceName` attribution in every
 *   compiled entry (hosts render calm provenance pills from them),
 * - pack local nodes ahead of inherited-parent / peer nodes (local truth wins), and
 * - never emit a node that the workspace boundary forbids: a `"walled-garden"` compile over a
 *   real vault with configured-but-forbidden parent/peer vaults contains zero foreign entries.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";

import { CUT1_FIXTURE_SNAPSHOT } from "../contracts/index.js";
import type {
  ContextPack,
  GitTreeReadOptions,
  NodeOriginKind,
  VaultSnapshot,
  WikiNode,
} from "../contracts/index.js";
import { computeContentSha256 } from "../parser/index.js";
import { createVaultReadProvider } from "../git/vault-reader.js";
import { createContextCompiler } from "./index.js";
import { createFixtureCompiler, entryById } from "./test-helpers.js";

const SCOPE = "domain:boundary-fixture";

interface ProvenanceNodeOptions {
  readonly id: string;
  readonly inherited: boolean;
  readonly originKind: NodeOriginKind;
  readonly workspaceId: string;
  readonly originWorkspaceId: string;
  readonly originWorkspaceName: string;
}

function makeNode(options: ProvenanceNodeOptions): WikiNode {
  const rawMarkdown = [
    "---",
    `id: ${options.id}`,
    "type: note",
    "status: active-truth",
    "owners: [john]",
    "scopes:",
    `  - ${SCOPE}`,
    "---",
    "",
    `# ${options.id}`,
    "",
    `Body for ${options.id}.`,
    "",
  ].join("\n");
  return {
    id: options.id,
    type: "note",
    status: "active-truth",
    owners: ["john"],
    scopes: [SCOPE],
    invariants: {},
    links: {},
    title: options.id,
    body: `Body for ${options.id}.`,
    rawMarkdown,
    wikilinks: [],
    provenance: {
      workspaceId: options.workspaceId,
      vaultRole: options.inherited ? "org-root" : "product-workspace",
      inherited: options.inherited,
      originKind: options.originKind,
      originWorkspaceId: options.originWorkspaceId,
      originWorkspaceName: options.originWorkspaceName,
      sourceRef: "refs/heads/main",
      commitSha: CUT1_FIXTURE_SNAPSHOT.commitSha,
      blobSha: null,
      contentSha256: computeContentSha256(rawMarkdown),
      relativePath: `wiki/nodes/${options.id}.md`,
    },
  };
}

const LOCAL_NODE = makeNode({
  id: "note-boundary-local",
  inherited: false,
  originKind: "local",
  workspaceId: "child-vault",
  originWorkspaceId: "child-vault",
  originWorkspaceName: "Child Vault",
});
const PARENT_NODE = makeNode({
  id: "note-boundary-parent",
  inherited: true,
  originKind: "inherited-parent",
  workspaceId: "org-vault",
  originWorkspaceId: "org-vault",
  originWorkspaceName: "Org Vault",
});
const PEER_NODE = makeNode({
  id: "note-boundary-peer",
  inherited: true,
  originKind: "peer-workspace",
  workspaceId: "peer-vault",
  originWorkspaceId: "peer-vault",
  originWorkspaceName: "Peer Vault",
});

function mixedSnapshot(): VaultSnapshot {
  return {
    ...CUT1_FIXTURE_SNAPSHOT,
    nodes: [LOCAL_NODE, PARENT_NODE, PEER_NODE].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    ),
  };
}

function compileMixed(): ContextPack {
  return createFixtureCompiler({ snapshot: mixedSnapshot() }).compile({
    scopes: [SCOPE],
    tokenBudget: 60_000,
  });
}

test("compiled entries preserve D012 origin provenance verbatim", () => {
  const pack = compileMixed();
  const expected = [
    { node: LOCAL_NODE, originKind: "local", originWorkspaceId: "child-vault", originWorkspaceName: "Child Vault" },
    { node: PARENT_NODE, originKind: "inherited-parent", originWorkspaceId: "org-vault", originWorkspaceName: "Org Vault" },
    { node: PEER_NODE, originKind: "peer-workspace", originWorkspaceId: "peer-vault", originWorkspaceName: "Peer Vault" },
  ] as const;

  for (const { node, originKind, originWorkspaceId, originWorkspaceName } of expected) {
    const entry = entryById(pack, node.id);
    assert.ok(entry !== undefined, `missing compiled entry for "${node.id}"`);
    assert.equal(entry.originKind, originKind);
    assert.equal(entry.originWorkspaceId, originWorkspaceId);
    assert.equal(entry.originWorkspaceName, originWorkspaceName);
    assert.equal(entry.inherited, node.provenance.inherited);
    assert.equal(entry.workspaceId, node.provenance.workspaceId);
  }
});

test("local nodes pack ahead of inherited-parent and peer nodes for the same scope", () => {
  const pack = compileMixed();
  const order = pack.entries.map((entry) => entry.nodeId);
  const localIndex = order.indexOf(LOCAL_NODE.id);
  const parentIndex = order.indexOf(PARENT_NODE.id);
  const peerIndex = order.indexOf(PEER_NODE.id);
  assert.ok(localIndex >= 0 && parentIndex >= 0 && peerIndex >= 0);
  assert.ok(localIndex < parentIndex, `local (${localIndex}) must precede parent (${parentIndex})`);
  assert.ok(localIndex < peerIndex, `local (${localIndex}) must precede peer (${peerIndex})`);
});

test("pre-D012 nodes without explicit origin fall back to local provenance", () => {
  const legacyNode: WikiNode = {
    ...LOCAL_NODE,
    id: "note-boundary-legacy",
    provenance: {
      ...LOCAL_NODE.provenance,
      originKind: undefined,
      originWorkspaceId: undefined,
      originWorkspaceName: undefined,
    },
  };
  const snapshot: VaultSnapshot = {
    ...CUT1_FIXTURE_SNAPSHOT,
    nodes: [legacyNode],
  };
  const pack = createFixtureCompiler({ snapshot }).compile({
    scopes: [SCOPE],
    tokenBudget: 60_000,
  });
  const entry = entryById(pack, legacyNode.id);
  assert.ok(entry !== undefined);
  assert.equal(entry.originKind, "local");
  assert.equal(entry.originWorkspaceId, legacyNode.provenance.workspaceId);
  assert.equal(entry.originWorkspaceName, undefined);
});

/* -------------------------------------------------------------------------------------------- */
/* End-to-end boundary isolation through the real vault reader                                   */
/* -------------------------------------------------------------------------------------------- */

function makeTempRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos80-compiler-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

interface BoundaryVaultOptions {
  readonly id: string;
  readonly boundaryMode?: "walled-garden" | "peers";
  readonly inheritsFrom?: string;
  readonly peers?: readonly string[];
  readonly nodeIds: readonly string[];
}

function writeVault(root: string, options: BoundaryVaultOptions): string {
  const manifest = [
    "schema_version: 0.1.0",
    "workspace:",
    `  id: ${options.id}`,
    `  name: ${options.id}`,
    "  role: product-workspace",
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
    '    posture: "Ambiguity resolution"',
    "  economy:",
    '    posture: "Spec-locked execution"',
    "",
  ].join("\n");
  fs.mkdirSync(path.join(root, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(path.join(root, ".wikiwiz", "config.yaml"), manifest, "utf8");
  for (const nodeId of options.nodeIds) {
    const absolutePath = path.join(root, "wiki", "nodes", `${nodeId}.md`);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(
      absolutePath,
      [
        "---",
        `id: ${nodeId}`,
        "type: note",
        "status: active-truth",
        "owners: [john]",
        "scopes:",
        `  - ${SCOPE}`,
        "---",
        "",
        `# ${nodeId}`,
        "",
        `Body for ${nodeId}.`,
        "",
      ].join("\n"),
      "utf8",
    );
  }
  return root;
}

/** Forces the real reader into worktree mode (fixtures are plain directories, not Git repos). */
function worktreeSource() {
  const provider = createVaultReadProvider();
  return {
    readSnapshot: (options: GitTreeReadOptions): VaultSnapshot =>
      provider.readSnapshot({ ...options, mode: "worktree" }),
  };
}

test("walled-garden compile excludes configured-but-forbidden parent and peer vaults", (t) => {
  const root = makeTempRoot(t);
  const parent = writeVault(path.join(root, "org"), {
    id: "org-vault",
    nodeIds: ["note-parent-forbidden"],
  });
  const peer = writeVault(path.join(root, "peer"), {
    id: "peer-vault",
    nodeIds: ["note-peer-forbidden"],
  });
  const child = writeVault(path.join(root, "child"), {
    id: "child-vault",
    boundaryMode: "walled-garden",
    inheritsFrom: parent,
    peers: [peer],
    nodeIds: ["note-child-local"],
  });

  const pack = createContextCompiler({
    workspaceRoot: child,
    vaultSource: worktreeSource(),
  }).compile({ scopes: [SCOPE], tokenBudget: 60_000 });

  const ids = [
    ...pack.entries.map((entry) => entry.nodeId),
    ...pack.workspaceMap.map((entry) => entry.nodeId),
  ];
  assert.deepEqual(ids, ["note-child-local"]);
  assert.doesNotMatch(pack.renderedMarkdown, /note-peer-forbidden/);
  assert.doesNotMatch(pack.renderedMarkdown, /note-parent-forbidden/);
  assert.equal(entryById(pack, "note-child-local")?.originKind, "local");
});

test("peers-mode compile merges peer nodes with peer provenance and local precedence", (t) => {
  const root = makeTempRoot(t);
  const peer = writeVault(path.join(root, "peer"), {
    id: "peer-vault",
    nodeIds: ["note-peer-visible"],
  });
  const child = writeVault(path.join(root, "child"), {
    id: "child-vault",
    boundaryMode: "peers",
    peers: [peer],
    nodeIds: ["note-child-local"],
  });

  const pack = createContextCompiler({
    workspaceRoot: child,
    vaultSource: worktreeSource(),
  }).compile({ scopes: [SCOPE], tokenBudget: 60_000 });

  const localEntry = entryById(pack, "note-child-local");
  const peerEntry = entryById(pack, "note-peer-visible");
  assert.ok(localEntry !== undefined);
  assert.ok(peerEntry !== undefined);
  assert.equal(peerEntry.originKind, "peer-workspace");
  assert.equal(peerEntry.originWorkspaceId, "peer-vault");
  assert.equal(peerEntry.originWorkspaceName, "peer-vault");

  const order = pack.entries.map((entry) => entry.nodeId);
  assert.ok(order.indexOf("note-child-local") < order.indexOf("note-peer-visible"));
});

test("compiled entries and workspaceMap preserve D021 CrossVaultProvenance across local and connected vaults", () => {
  const pack = compileMixed();

  const localEntry = entryById(pack, LOCAL_NODE.id);
  assert.ok(localEntry !== undefined);
  assert.equal(localEntry.isLocal, true);
  assert.equal(localEntry.owningWorkspaceId, "child-vault");
  assert.equal(localEntry.owningWorkspaceName, "Child Vault");
  assert.equal(localEntry.owningWorkspacePath, CUT1_FIXTURE_SNAPSHOT.workspaceRoot);

  const parentEntry = entryById(pack, PARENT_NODE.id);
  assert.ok(parentEntry !== undefined);
  assert.equal(parentEntry.isLocal, false);
  assert.equal(parentEntry.owningWorkspaceId, "org-vault");
  assert.equal(parentEntry.owningWorkspaceName, "Org Vault");

  const peerEntry = entryById(pack, PEER_NODE.id);
  assert.ok(peerEntry !== undefined);
  assert.equal(peerEntry.isLocal, false);
  assert.equal(peerEntry.owningWorkspaceId, "peer-vault");
  assert.equal(peerEntry.owningWorkspaceName, "Peer Vault");

  // Unmatched scope pushes nodes into `workspaceMap` (`L0` map), which must preserve provenance too.
  const mapOnlyPack = createFixtureCompiler({ snapshot: mixedSnapshot() }).compile({
    scopes: ["domain:no-match"],
    tokenBudget: 60_000,
  });
  const mapLocal = mapOnlyPack.workspaceMap.find((entry) => entry.nodeId === LOCAL_NODE.id);
  const mapPeer = mapOnlyPack.workspaceMap.find((entry) => entry.nodeId === PEER_NODE.id);
  assert.ok(mapLocal !== undefined);
  assert.ok(mapPeer !== undefined);
  assert.equal(mapLocal.isLocal, true);
  assert.equal(mapLocal.owningWorkspaceId, "child-vault");
  assert.equal(mapPeer.isLocal, false);
  assert.equal(mapPeer.owningWorkspaceId, "peer-vault");
});

test("directional 1-hop connections read activeReadsPeer vaults, block peerReadsActive-only and 2-hop vaults, and attach owningWorkspacePath", (t) => {
  const root = makeTempRoot(t);
  const twoHopDir = writeVault(path.join(root, "two-hop-c"), {
    id: "two-hop-c",
    nodeIds: ["note-two-hop-c"],
  });
  const peerBDir = writeVault(path.join(root, "peer-b"), {
    id: "peer-b",
    boundaryMode: "peers",
    peers: [twoHopDir],
    nodeIds: ["note-peer-b"],
  });
  const theyReadDir = writeVault(path.join(root, "they-read-d"), {
    id: "they-read-d",
    nodeIds: ["note-they-read-d"],
  });
  const activeDir = writeVault(path.join(root, "active-a"), {
    id: "active-a",
    nodeIds: ["note-active-a"],
  });

  const baseSnapshot = worktreeSource().readSnapshot({
    workspaceRoot: activeDir,
    mode: "worktree",
  });
  const snapshotWithConnections: VaultSnapshot = {
    ...baseSnapshot,
    manifest: {
      ...baseSnapshot.manifest,
      connections: [
        {
          targetWorkspaceId: "peer-b",
          targetWorkspaceName: "Peer B",
          targetWorkspacePath: peerBDir,
          activeReadsPeer: true,
          peerReadsActive: false,
        },
        {
          targetWorkspaceId: "they-read-d",
          targetWorkspaceName: "They Read D",
          targetWorkspacePath: theyReadDir,
          activeReadsPeer: false,
          peerReadsActive: true,
        },
      ],
    },
  };

  const pack = createContextCompiler({
    workspaceRoot: activeDir,
    vaultSource: {
      readSnapshot: (opts) =>
        opts.workspaceRoot === activeDir
          ? snapshotWithConnections
          : worktreeSource().readSnapshot(opts),
    },
  }).compile({ scopes: [SCOPE], tokenBudget: 60_000 });

  const localEntry = entryById(pack, "note-active-a");
  const peerBEntry = entryById(pack, "note-peer-b");
  assert.ok(localEntry !== undefined);
  assert.ok(peerBEntry !== undefined);
  assert.equal(localEntry.isLocal, true);
  assert.equal(localEntry.owningWorkspaceId, "active-a");
  assert.equal(localEntry.owningWorkspacePath, activeDir);

  assert.equal(peerBEntry.isLocal, false);
  assert.equal(peerBEntry.owningWorkspaceId, "peer-b");
  assert.equal(peerBEntry.owningWorkspaceName, "Peer B");
  assert.equal(peerBEntry.owningWorkspacePath, peerBDir);

  assert.equal(
    entryById(pack, "note-they-read-d"),
    undefined,
    "peerReadsActive-only edge (activeReadsPeer: false) must never be traversed",
  );
  assert.equal(
    entryById(pack, "note-two-hop-c"),
    undefined,
    "2-hop peer-of-peer must never leak across 1-hop directional connection",
  );
  assert.doesNotMatch(pack.renderedMarkdown, /note-they-read-d/);
  assert.doesNotMatch(pack.renderedMarkdown, /note-two-hop-c/);
});
