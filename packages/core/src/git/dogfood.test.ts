/**
 * Live-repo dogfood test (`WOS-9`): validates WikiWiz's own canonical graph.
 *
 * This is the end-to-end oracle. It resolves the real `.wikiwiz/config.yaml` and the
 * canonical Markdown nodes under `wiki/` from Git object storage at `refs/heads/main`
 * (never the possibly drifted worktree), parses them through the real parser + vault
 * reader, and checks that every node maps back to its exact committed blob (40-char
 * blob OID, SHA-256 content hash, id/filename parity), that the graph verifier is green,
 * and that the snapshot is byte-consistent with `git ls-tree` / `git cat-file`.
 *
 * The repo root is discovered by walking up from this file, so the suite works
 * identically from `src/git/`, `dist/git/`, the feature worktree, and
 * `.worktrees/land`. Counts are derived dynamically from Git, never hardcoded, so
 * future wiki commits cannot make this suite stale.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { computeContentSha256 } from "../parser/index.js";
import { readVaultSnapshot, verifyVaultGraph } from "./vault-reader.js";

function findDogfoodRoot(): string | null {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(override, "wiki"))) {
    return override;
  }
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (fs.existsSync(path.join(directory, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(directory, "wiki"))) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

const dogfoodRoot = findDogfoodRoot();
const repoRoot = dogfoodRoot ?? "";
const DOGFOOD_SKIP = dogfoodRoot === null ? "private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)" : false;

function git(...args: readonly string[]): string {
  return execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
}

/** `git ls-tree -r --name-only <ref> -- wiki`, sorted, `.md` only. */
function listCommittedWikiPaths(ref: string): string[] {
  return git("ls-tree", "-r", "--name-only", ref, "--", "wiki")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.endsWith(".md"))
    .sort();
}

/** Working-tree `wiki/**\/*.md` paths relative to the repo root, sorted (POSIX). */
function listWorktreeWikiPaths(): string[] {
  const walk = (directory: string): string[] => {
    const paths: string[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        paths.push(...walk(full));
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        paths.push(path.relative(repoRoot, full).split(path.sep).join("/"));
      }
    }
    return paths;
  };
  return walk(path.join(repoRoot, "wiki")).sort();
}

/** Commit OID -> `{ path: blob OID }` for every blob under `wiki/` at `ref`. */
function committedWikiBlobs(ref: string): Map<string, string> {
  const blobs = new Map<string, string>();
  for (const record of git("ls-tree", "-r", "-z", ref, "--", "wiki").split("\0")) {
    if (record.length === 0) {
      continue;
    }
    const [metadata, blobPath] = record.split("\t");
    assert.ok(metadata !== undefined && blobPath !== undefined);
    const oid = metadata.split(" ")[2];
    assert.ok(oid !== undefined);
    blobs.set(blobPath, oid);
  }
  return blobs;
}

test("live repo: git-ref snapshot at refs/heads/main matches the committed wiki tree exactly", { skip: DOGFOOD_SKIP }, () => {
  const snapshot = readVaultSnapshot({ workspaceRoot: repoRoot });
  const mainSha = git("rev-parse", "refs/heads/main").trim();

  assert.equal(snapshot.sourceRef, "refs/heads/main");
  assert.equal(snapshot.commitSha, mainSha);
  assert.equal(snapshot.inheritedCommitSha, null);
  assert.equal(snapshot.workspaceRoot, repoRoot);
  assert.equal(snapshot.manifest.workspace.id, "wikiwiz");
  assert.equal(snapshot.manifest.workspace.nodesDir, "wiki");
  assert.equal(snapshot.manifest.storage.canonicalRef, "refs/heads/main");

  const committedPaths = listCommittedWikiPaths("refs/heads/main");
  assert.ok(committedPaths.length >= 18, `expected at least 18 canonical nodes, found ${committedPaths.length}`);
  assert.deepEqual(
    snapshot.nodes
      .map((node) => node.provenance.relativePath)
      .sort(),
    committedPaths,
    "snapshot nodes must cover exactly the committed wiki Markdown set",
  );
  assert.deepEqual(snapshot.diagnostics, []);

  // This repository's manifest does not configure an inherited parent vault, so
  // zero nodes are inherited.
  assert.equal(snapshot.nodes.filter((node) => node.provenance.inherited).length, 0);
});

test("live repo: every parsed node is byte-identical to its committed blob and hash", { skip: DOGFOOD_SKIP }, () => {
  const snapshot = readVaultSnapshot({ workspaceRoot: repoRoot });
  const committed = committedWikiBlobs("refs/heads/main");

  for (const node of snapshot.nodes) {
    const { relativePath, blobSha, commitSha, contentSha256, sourceRef, inherited, vaultRole } =
      node.provenance;
    assert.equal(blobSha, committed.get(relativePath), `${relativePath}: blob OID mismatch`);
    assert.ok(blobSha !== null && /^[0-9a-f]{40}$/.test(blobSha), `${relativePath}: invalid blob OID`);
    assert.equal(commitSha, snapshot.commitSha);
    assert.equal(sourceRef, "refs/heads/main");
    assert.equal(inherited, false);
    assert.equal(vaultRole, "product-workspace");
    assert.match(contentSha256, /^[0-9a-f]{64}$/);

    const blobText = execFileSync("git", ["-C", repoRoot, "cat-file", "blob", blobSha], {
      encoding: "utf8",
    });
    assert.equal(node.rawMarkdown, blobText, `${relativePath}: rawMarkdown must be the committed blob`);
    assert.equal(contentSha256, computeContentSha256(blobText));
    assert.equal(path.basename(relativePath, ".md"), node.id, `${relativePath}: id/filename parity`);
    assert.ok(node.title.length > 0, `${relativePath}: title must never be empty`);
    assert.ok(node.owners.length > 0, `${relativePath}: ownerless node`);
    assert.ok(
      [...node.id].every((character) => /[A-Za-z0-9_.:-]/.test(character)),
      `${relativePath}: non-canonical node id`,
    );
  }
});

test("live repo: verifyVaultGraph is green and counts reconcile with the parsed nodes", { skip: DOGFOOD_SKIP }, () => {
  const snapshot = readVaultSnapshot({ workspaceRoot: repoRoot });
  const report = verifyVaultGraph({ workspaceRoot: repoRoot });

  assert.deepEqual(report.diagnostics, [], "live canonical graph must have zero diagnostics");
  assert.equal(report.ok, true);
  assert.equal(report.workspaceId, "wikiwiz");
  assert.equal(report.sourceRef, "refs/heads/main");
  assert.equal(report.commitSha, snapshot.commitSha);
  assert.equal(report.nodeCount, snapshot.nodes.length);
  assert.equal(report.inheritedNodeCount, 0);
  assert.ok(report.durationMs >= 0);

  const typedEdgeCount = snapshot.nodes.reduce(
    (total, node) =>
      total +
      Object.values(node.links).reduce(
        (nodeTotal, targets) => nodeTotal + (Array.isArray(targets) ? targets.length : 0),
        0,
      ),
    0,
  );
  const wikilinkCount = snapshot.nodes.reduce((total, node) => total + node.wikilinks.length, 0);
  assert.equal(report.typedEdgeCount, typedEdgeCount);
  assert.equal(report.wikilinkCount, wikilinkCount);
  assert.ok(typedEdgeCount > 0 && wikilinkCount > 0, "live graph must exercise typed and prose links");
});

test("live repo: authoritative nodes parse to their exact locked metadata", { skip: DOGFOOD_SKIP }, () => {
  const snapshot = readVaultSnapshot({ workspaceRoot: repoRoot });

  const d001 = snapshot.nodes.find((node) => node.id === "D001-hybrid-git-markdown-storage");
  assert.ok(d001, "D001 must be present in the canonical graph");
  assert.equal(d001.type, "decision");
  assert.equal(d001.status, "ratified-decision");
  assert.equal(d001.delivery, undefined);
  assert.equal(d001.title, "D001: Hybrid Split-Plane Storage (Canonical Git Markdown + Disposable SQLite Sidecars)");
  assert.deepEqual(d001.scopes, [
    "domain:storage-architecture",
    "path:.wikiwiz/**",
    "path:wiki/**",
  ]);
  assert.deepEqual(d001.invariants, {});
  assert.equal(d001.provenance.relativePath, "wiki/decisions/D001-hybrid-git-markdown-storage.md");

  const ddlSpec = snapshot.nodes.find((node) => node.id === "spec-sqlite-ddl-v1");
  assert.ok(ddlSpec, "spec-sqlite-ddl-v1 must be present");
  assert.equal(ddlSpec.type, "spec");
  assert.ok(
    ddlSpec.delivery === "planned" || ddlSpec.delivery === "shipped",
    "spec-sqlite-ddl-v1 delivery transitions cleanly from planned to shipped across WOS-16 landing",
  );
  assert.deepEqual(ddlSpec.invariants, {
    sqlite_schema_version: 1,
    fts5_tokenizer: "porter unicode61",
    token_estimator_id: "utf8-byte-ceil4-v1",
  });
  assert.ok(
    (ddlSpec.links["tracked-by"] ?? []).every((target) => target.startsWith("linear://")),
    "tracked-by execution-seam targets are external work-ref URIs",
  );

  // `arch-dsh-plugin-contracts` exercises every invariant scalar type in one node.
  const arch = snapshot.nodes.find((node) => node.id === "arch-dsh-plugin-contracts");
  assert.ok(arch);
  assert.equal(arch.invariants.audited_dsh_runtime_version, "0.2.2-rc.1");
  assert.equal(arch.invariants.standard_preset_tool_pruner_chars, 8192);
  assert.equal(arch.invariants.dsh_engines_range, ">=0.2.2-rc.1 <1.0.0");
});

test("live repo: worktree mode reads the current working tree (no Git provenance)", { skip: DOGFOOD_SKIP }, () => {
  const snapshot = readVaultSnapshot({ workspaceRoot: repoRoot, mode: "worktree" });

  assert.equal(snapshot.sourceRef, "worktree");
  assert.equal(snapshot.commitSha, null);
  assert.equal(snapshot.inheritedCommitSha, null);
  assert.deepEqual(snapshot.diagnostics, []);
  assert.deepEqual(
    snapshot.nodes
      .map((node) => node.provenance.relativePath)
      .sort(),
    listWorktreeWikiPaths(),
  );
  for (const node of snapshot.nodes) {
    assert.equal(node.provenance.blobSha, null);
    assert.equal(node.provenance.commitSha, null);
    assert.equal(node.provenance.sourceRef, "worktree");
  }
});

test("live repo: explicit gitRef override reads an arbitrary commit consistently", { skip: DOGFOOD_SKIP }, () => {
  const headSha = git("rev-parse", "HEAD").trim();
  const snapshot = readVaultSnapshot({ workspaceRoot: repoRoot, gitRef: "HEAD" });

  assert.equal(snapshot.sourceRef, "HEAD");
  assert.equal(snapshot.commitSha, headSha);
  assert.deepEqual(snapshot.diagnostics, []);
  assert.deepEqual(
    snapshot.nodes
      .map((node) => node.provenance.relativePath)
      .sort(),
    listCommittedWikiPaths("HEAD"),
  );
  assert.ok(snapshot.nodes.every((node) => node.provenance.commitSha === headSha));
});
