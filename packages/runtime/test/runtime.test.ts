/**
 * `WorkspaceRuntime` integration tests (`D001`, `D008`, `D012`, `D013`).
 *
 * Every case runs against a real throwaway Git repository, so the `git-ref` read mode, the dirty
 * primary-vault overlay, `--git-common-dir` worktree unification, and the snapshot-digest skip are
 * exercised end-to-end instead of through a mock snapshot.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { ContextCompileRequest } from "@wikiwiz/core";

import { VaultReadError } from "@wikiwiz/core";

import {
  HOST_RPC_READ_MODE,
  HOST_TOOL_READ_MODE,
  defaultOverlayDirtyPrimaryWorktree,
  findNearestVaultRoot,
  openWorkspaceRuntime,
  resolveCanonicalWorkspaceRoot,
} from "../src/index.js";
import { nodeMarkdown, nodeRelativePath, seedVault, writeAndCommit, writeRepoFile } from "./support/vault-fixture.js";

test("read modes are locked: tools read canonical Git, RPC reads the working tree", () => {
  assert.equal(HOST_RPC_READ_MODE, "worktree");
  assert.equal(HOST_TOOL_READ_MODE, "git-ref");
  assert.equal(defaultOverlayDirtyPrimaryWorktree(HOST_TOOL_READ_MODE), true);
  assert.equal(defaultOverlayDirtyPrimaryWorktree(HOST_RPC_READ_MODE), false);
});

test("findNearestVaultRoot climbs to the nearest manifest and refuses non-vault trees", (t) => {
  const vault = seedVault(t, { nodes: [{ id: "D001-a", title: "A" }] });
  const nested = path.join(vault.dir, "packages", "core", "src");
  fs.mkdirSync(nested, { recursive: true });
  assert.equal(findNearestVaultRoot(nested), vault.dir);
  assert.equal(findNearestVaultRoot(vault.dir), vault.dir);
  assert.equal(findNearestVaultRoot(""), null);

  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "wos87-bare-"));
  t.after(() => {
    fs.rmSync(bare, { recursive: true, force: true });
  });
  assert.equal(findNearestVaultRoot(bare), null);
});

test("git-ref mode reads the committed tree and worktree mode serves uncommitted files", (t) => {
  const vault = seedVault(t, {
    workspaceId: "alpha",
    nodes: [{ id: "D001-alpha", title: "Alpha decision" }],
  });
  // A committed node, then an uncommitted sibling that only the working-tree read may serve.
  writeRepoFile(vault.dir, nodeRelativePath("N002-dirty"), nodeMarkdown({ id: "N002-dirty", title: "Dirty" }));

  const canonical = openWorkspaceRuntime({
    workspacePath: vault.dir,
    mode: HOST_TOOL_READ_MODE,
    overlayDirtyPrimaryWorktree: false,
  });
  const worktree = openWorkspaceRuntime({ workspacePath: vault.dir, mode: HOST_RPC_READ_MODE });
  try {
    const canonicalIds = canonical.readSnapshot().nodes.map((node) => node.id);
    const worktreeIds = worktree.readSnapshot().nodes.map((node) => node.id);
    assert.deepEqual(canonicalIds, ["D001-alpha"]);
    assert.ok(worktreeIds.includes("N002-dirty"), `worktree read saw [${worktreeIds.join(", ")}]`);
    assert.ok(!canonicalIds.includes("N002-dirty"));
  } finally {
    canonical.close();
    worktree.close();
  }
});

test("prepare() is snapshot-consistent and skips the index rebuild when the digest is unchanged", (t) => {
  const vault = seedVault(t, {
    workspaceId: "beta",
    nodes: [
      { id: "D001-beta", title: "Beta", body: "Landmine alpha beta.", links: { constrains: ["D002-beta"] } },
      { id: "D002-beta", title: "Beta two", type: "landmine", body: "Trap." },
    ],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: HOST_TOOL_READ_MODE });
  try {
    const first = runtime.prepare();
    assert.equal(first.snapshot.manifest.workspace.id, "beta");
    assert.equal(first.indexSummary.workspaceId, "beta");
    assert.equal(first.indexSummary.totalNodes, 2);
    assert.equal(first.indexSummary.edgeCount, 1);
    assert.equal(first.indexSummary.skippedUnchanged, false);
    assert.equal(first.snapshot.workspaceRoot, vault.dir);

    // The index must be queryable and carry the provenance columns (`WOS-85`).
    const row = first.indexStore.getNode("D001-beta");
    assert.ok(row !== null, "expected the derived index to hold the node row");
    assert.equal(row?.id, "D001-beta");

    const second = runtime.prepare();
    assert.equal(second.indexSummary.skippedUnchanged, true);
  } finally {
    runtime.close();
  }
});

test("compile() reuses one compiler while the snapshot digest is unchanged", (t) => {
  const vault = seedVault(t, {
    workspaceId: "gamma",
    nodes: [
      {
        id: "D001-gamma",
        title: "Gamma",
        body: "Gamma body.",
        scopes: ["path:packages/runtime/**"],
      },
    ],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: HOST_TOOL_READ_MODE });
  try {
    const request: ContextCompileRequest = {
      scopes: ["path:packages/runtime/**" as const],
      tokenBudget: 1200,
    };
    const first = runtime.compile(request);
    const second = runtime.compile(request);
    assert.equal(first.pack.workspaceId, "gamma");
    assert.equal(first.indexSummary.skippedUnchanged, false);
    assert.equal(second.indexSummary.skippedUnchanged, true);
    assert.deepEqual(first.pack.sections, second.pack.sections);
    assert.ok(
      first.pack.sections.some((section) => section.nodeIds.includes("D001-gamma")),
      "expected the guarded node in the compiled pack",
    );
  } finally {
    runtime.close();
  }
});

test("the dirty primary-vault wiki/ overlay makes an uncommitted node readable in git-ref mode", (t) => {
  const vault = seedVault(t, {
    workspaceId: "delta",
    nodes: [{ id: "D001-delta", title: "Delta" }],
  });
  // Simulate a WYSIWYG save / capture: a brand-new uncommitted node document.
  writeRepoFile(
    vault.dir,
    nodeRelativePath("N003-captured"),
    nodeMarkdown({ id: "N003-captured", title: "Captured", type: "note", status: "exploratory" }),
  );

  const overlaid = openWorkspaceRuntime({
    workspacePath: vault.dir,
    mode: HOST_TOOL_READ_MODE,
    overlayDirtyPrimaryWorktree: true,
  });
  const plain = openWorkspaceRuntime({
    workspacePath: vault.dir,
    mode: HOST_TOOL_READ_MODE,
    overlayDirtyPrimaryWorktree: false,
  });
  try {
    const overlaidIds = overlaid.readSnapshot().nodes.map((node) => node.id);
    assert.ok(overlaidIds.includes("N003-captured"), `overlay saw [${overlaidIds.join(", ")}]`);
    assert.ok(overlaidIds.includes("D001-delta"));
    const plainIds = plain.readSnapshot().nodes.map((node) => node.id);
    assert.deepEqual(plainIds, ["D001-delta"]);
  } finally {
    overlaid.close();
    plain.close();
  }
});

test("a linked .worktrees checkout unifies onto the primary vault through --git-common-dir (D008)", (t) => {
  const primary = seedVault(t, {
    workspaceId: "epsilon",
    nodes: [{ id: "D001-epsilon", title: "Epsilon" }],
  });
  const worktreePath = path.join(primary.dir, ".worktrees", "wos-1");
  execFileSync(
    "git",
    ["-C", primary.dir, "worktree", "add", "-q", "-b", "wos-1", worktreePath, "main"],
    { encoding: "utf8" },
  );

  const fromPrimary = openWorkspaceRuntime({ workspacePath: primary.dir, mode: HOST_TOOL_READ_MODE });
  const fromWorktree = openWorkspaceRuntime({ workspacePath: worktreePath, mode: HOST_TOOL_READ_MODE });
  try {
    assert.equal(fromPrimary.workspacePath, primary.dir);
    assert.equal(fromPrimary.requestedWorkspacePath, primary.dir);
    assert.equal(fromWorktree.requestedWorkspacePath, worktreePath);
    assert.equal(
      fs.realpathSync(fromWorktree.workspacePath),
      fs.realpathSync(primary.dir),
      "a linked worktree must share the primary vault's sidecars",
    );
    // One sidecar layout: both runtimes see the same index database.
    assert.equal(
      fromWorktree.prepare().indexSummary.workspaceId,
      fromPrimary.prepare().indexSummary.workspaceId,
    );
  } finally {
    fromPrimary.close();
    fromWorktree.close();
  }
});

test("resolveCanonicalWorkspaceRoot returns null outside a vault and the root inside one", (t) => {
  const vault = seedVault(t, { nodes: [{ id: "D001-zeta", title: "Zeta" }] });
  const expected = fs.realpathSync(vault.dir);
  assert.equal(resolveCanonicalWorkspaceRoot(vault.dir), expected);
  const nested = path.join(vault.dir, "nested", "deeper");
  fs.mkdirSync(nested, { recursive: true });
  assert.equal(resolveCanonicalWorkspaceRoot(nested), expected);
  assert.equal(resolveCanonicalWorkspaceRoot(undefined), null);
  assert.equal(resolveCanonicalWorkspaceRoot("   "), null);
});

test("a non-vault directory still opens honestly and reports no canonical commit", (t) => {
  const vault = seedVault(t, { nodes: [{ id: "D001-eta", title: "Eta" }] });
  const plain = path.join(vault.dir, "not-a-vault");
  fs.mkdirSync(plain, { recursive: true });
  const runtime = openWorkspaceRuntime({ workspacePath: plain, mode: HOST_RPC_READ_MODE });
  try {
    // A directory that is not a vault keeps its exact path (never silently upgraded to an ancestor
    // vault) and fails loudly instead of serving an empty snapshot as if it were real.
    assert.equal(runtime.workspacePath, plain);
    assert.throws(
      () => runtime.readSnapshot(),
      (error: unknown) =>
        error instanceof VaultReadError && error.code === "MISSING_MANIFEST",
    );
  } finally {
    runtime.close();
  }
});

test("close() is idempotent and further reads refuse to serve a closed runtime", (t) => {
  const vault = seedVault(t, { nodes: [{ id: "D001-theta", title: "Theta" }] });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: HOST_TOOL_READ_MODE });
  runtime.prepare();
  runtime.close();
  runtime.close();
  assert.throws(() => runtime.readSnapshot(), /closed/u);
});

test("the workspace id follows the manifest, and a new commit advances the served snapshot", (t) => {
  const vault = seedVault(t, {
    workspaceId: "iota",
    nodes: [{ id: "D001-iota", title: "Iota" }],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: HOST_TOOL_READ_MODE });
  try {
    assert.equal(runtime.readSnapshot().manifest.workspace.id, "iota");
    assert.equal(runtime.readSnapshot().commitSha, vault.commitSha);
    const added = writeAndCommit(
      vault.dir,
      nodeRelativePath("N004-later"),
      nodeMarkdown({ id: "N004-later", title: "Later", type: "note", status: "exploratory" }),
    );
    const advanced = runtime.readSnapshot();
    assert.equal(advanced.commitSha, added);
    assert.ok(advanced.nodes.some((node) => node.id === "N004-later"));
    // A changed snapshot must not be served as `skippedUnchanged`.
    assert.equal(runtime.prepare().indexSummary.skippedUnchanged, false);
  } finally {
    runtime.close();
  }
});
