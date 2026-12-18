/**
 * Independent adversarial suite for `@wikiwiz/core/git` (`WOS-9`, `D001`).
 *
 * Authored by the reviewer from the locked contracts and the acceptance criteria:
 * - `packages/core/src/contracts/{ontology,validation,fixtures}.ts`
 * - `wiki/decisions/D001-hybrid-git-markdown-storage.md` (canonical reads never trust a
 *   drifted working tree; `refs/heads/main` or an explicit ref)
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md` §1 (layered inheritance)
 * - the WOS-9 acceptance criteria (git-ref provider, inheritance, verifyGraph, dogfood)
 *
 * Every Git fixture is a throwaway repository under the OS temp directory, created and
 * committed fully offline with inline `-c user.name/-c user.email/-c commit.gpgsign=false`
 * identity; cleanup is registered with `t.after`. No live-repo expectation is hardcoded:
 * counts and blob OIDs are derived from `git ls-tree` / `git cat-file` at run time.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { CUT1_FIXTURE_MANIFEST, CUT1_FIXTURE_NODES } from "../contracts/index.js";
import type { NodeDiagnostic, VaultSnapshot, WikiNode } from "../contracts/index.js";
import { computeContentSha256 } from "../parser/index.js";
import type { VaultReadErrorCode } from "./git-objects.js";
import { VaultReadError } from "./git-objects.js";
import {
  createVaultReadProvider,
  GitRefVaultReadProvider,
  readVaultSnapshot,
  verifyVaultGraph,
} from "./vault-reader.js";

const OID_PATTERN = /^[0-9a-f]{40}$/;
const CONTENT_SHA_PATTERN = /^[0-9a-f]{64}$/;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Offline Git fixture helpers
// ---------------------------------------------------------------------------

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
  }).trim();
}

function initRepo(dir: string): void {
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
}

function writeRepoFile(dir: string, relativePath: string, contents: string): void {
  const absolutePath = path.join(dir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, "utf8");
}

function removeRepoPath(dir: string, relativePath: string): void {
  fs.rmSync(path.join(dir, ...relativePath.split("/")), { recursive: true, force: true });
}

function commitAll(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-9-review",
      "-c",
      "user.email=wos9-review@example.invalid",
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

function makeTempRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos9-review-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

interface ManifestSpec {
  readonly workspaceId?: string;
  readonly role?: "org-root" | "product-workspace";
  readonly nodesDir?: string;
  readonly canonicalRef?: string;
  readonly inheritsFrom?: string;
}

function manifestYaml(options: ManifestSpec = {}): string {
  return [
    "# adversarial fixture manifest",
    "schema_version: 0.1.0",
    "workspace:",
    `  id: ${options.workspaceId ?? "review-ws"}`,
    "  name: Review Fixture Workspace",
    `  role: ${options.role ?? "product-workspace"}`,
    ...(options.inheritsFrom !== undefined ? [`  inherits_from: ${options.inheritsFrom}`] : []),
    `  nodes_dir: ${options.nodesDir ?? "wiki"}`,
    "storage:",
    `  canonical_ref: ${options.canonicalRef ?? "refs/heads/main"}`,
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
    '    posture: "Deterministic hygiene"',
    "",
  ].join("\n");
}

interface NodeSpec {
  readonly type?: string;
  readonly status?: string;
  readonly delivery?: string;
  readonly owners?: readonly string[];
  readonly scopes?: readonly string[];
  readonly links?: Readonly<Record<string, readonly string[]>>;
  readonly frontmatterExtra?: readonly string[];
  readonly body?: string;
}

/** Canonical, graph-safe node document whose `id` equals the file basename. */
function canonicalNode(id: string, spec: NodeSpec = {}): string {
  const owners = spec.owners ?? ["john"];
  const scopes = spec.scopes ?? ["domain:test"];
  return [
    "---",
    `id: ${id}`,
    `type: ${spec.type ?? "note"}`,
    `status: ${spec.status ?? "active-truth"}`,
    ...(spec.delivery !== undefined ? [`delivery: ${spec.delivery}`] : []),
    `owners: [${owners.join(", ")}]`,
    "scopes:",
    ...scopes.map((scope) => `  - ${scope}`),
    ...(spec.links !== undefined
      ? [
          "links:",
          ...Object.entries(spec.links).flatMap(([verb, targets]) => [
            `  ${verb}:`,
            ...targets.map((target) => `    - ${target}`),
          ]),
        ]
      : []),
    ...(spec.frontmatterExtra ?? []),
    "---",
    "",
    `# ${id}`,
    "",
    spec.body ?? `${id} body.`,
    "",
  ].join("\n");
}

interface SeedOptions extends ManifestSpec {
  readonly manifest?: boolean;
  readonly files?: Readonly<Record<string, string>>;
}

function seedVault(
  t: TestContext,
  options: SeedOptions = {},
): { readonly dir: string; readonly commitSha: string } {
  const dir = makeTempRoot(t);
  initRepo(dir);
  if (options.manifest !== false) {
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml(options));
  }
  const files = Object.entries(options.files ?? {});
  for (const [relativePath, contents] of files) {
    writeRepoFile(dir, relativePath, contents);
  }
  // `git commit` fails on a completely empty index; callers that seed an empty repo
  // (then write/commit themselves) get `commitSha: ""`.
  const hasContent = options.manifest !== false || files.length > 0;
  const commitSha = hasContent ? commitAll(dir, "fixture seed") : "";
  return { dir, commitSha };
}

/** Commits a node at `wiki/<id>.md` (optionally nested) and returns its repo-relative path. */
function writeNode(
  dir: string,
  id: string,
  spec: NodeSpec = {},
  directory = "wiki",
): string {
  const relativePath = `${directory}/${id}.md`;
  writeRepoFile(dir, relativePath, canonicalNode(id, spec));
  return relativePath;
}

// ---------------------------------------------------------------------------
// Assertion helpers
// ---------------------------------------------------------------------------

function findNode(snapshot: VaultSnapshot, id: string): WikiNode {
  const node = snapshot.nodes.find((candidate) => candidate.id === id);
  assert.ok(
    node !== undefined,
    `expected node "${id}" in [${snapshot.nodes.map((candidate) => candidate.id).join(", ")}]`,
  );
  return node;
}

function codes(diagnostics: readonly NodeDiagnostic[]): readonly string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

function errorDiagnostics(diagnostics: readonly NodeDiagnostic[]): readonly NodeDiagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.severity === "error");
}

function expectVaultReadError(
  action: () => unknown,
  expectedCode: VaultReadErrorCode,
): VaultReadError {
  let captured: VaultReadError | null = null;
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof VaultReadError, `expected VaultReadError, got ${String(error)}`);
    assert.equal(error.code, expectedCode);
    captured = error;
    return true;
  });
  assert.ok(captured !== null, `expected a thrown VaultReadError(${expectedCode})`);
  return captured;
}

/** `{ path -> blob OID }` for committed blobs at `ref` (optionally limited to a pathspec). */
function committedBlobOids(
  dir: string,
  ref: string,
  pathspec?: string,
): Map<string, string> {
  const args = ["ls-tree", "-r", "-z", ref, ...(pathspec !== undefined ? ["--", pathspec] : [])];
  const output = execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
  });
  const blobs = new Map<string, string>();
  for (const record of output.split("\0")) {
    if (record.length === 0) continue;
    const tabIndex = record.indexOf("\t");
    assert.ok(tabIndex > 0, `malformed ls-tree record: ${record}`);
    const metadata = record.slice(0, tabIndex).split(" ");
    const oid = metadata[2];
    assert.ok(oid !== undefined);
    blobs.set(record.slice(tabIndex + 1), oid);
  }
  return blobs;
}

function catFileBlob(dir: string, oid: string): string {
  return execFileSync("git", ["-C", dir, "cat-file", "blob", oid], {
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
  });
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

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

const DOGFOOD_ROOT = findDogfoodRoot();
const REPO_ROOT = DOGFOOD_ROOT ?? "";
const DOGFOOD_SKIP = DOGFOOD_ROOT === null ? "private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)" : false;

function liveGit(args: readonly string[]): string {
  return execFileSync("git", ["-C", REPO_ROOT, ...args], {
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
  });
}

// ---------------------------------------------------------------------------
// git-ref vs worktree mode (D001)
// ---------------------------------------------------------------------------

describe("vault reader — git-ref mode never trusts the working tree", () => {
  it("reads committed objects despite modified, added, and deleted working-tree files", (t) => {
    const { dir, commitSha } = seedVault(t, {
      workspaceId: "drift-ws",
      files: {
        "wiki/kept.md": canonicalNode("kept", { body: "committed kept body." }),
        "wiki/deleted.md": canonicalNode("deleted", { body: "committed deleted body." }),
      },
    });
    const committedKept = fs.readFileSync(path.join(dir, "wiki", "kept.md"), "utf8");
    const committedDeleted = fs.readFileSync(path.join(dir, "wiki", "deleted.md"), "utf8");

    // Drift the working tree WITHOUT committing.
    writeRepoFile(dir, "wiki/kept.md", canonicalNode("kept", { body: "DRIFTED kept body." }));
    writeRepoFile(dir, "wiki/added.md", canonicalNode("added", { body: "uncommitted added body." }));
    removeRepoPath(dir, "wiki/deleted.md");

    const provider = new GitRefVaultReadProvider();
    const gitSnapshot = provider.readSnapshot({ workspaceRoot: dir });

    assert.equal(gitSnapshot.sourceRef, "refs/heads/main");
    assert.equal(gitSnapshot.commitSha, commitSha);
    assert.deepEqual(
      gitSnapshot.nodes.map((node) => node.id),
      ["deleted", "kept"],
    );
    assert.equal(findNode(gitSnapshot, "kept").rawMarkdown, committedKept);
    assert.match(findNode(gitSnapshot, "deleted").rawMarkdown, /committed deleted body\./);
    assert.doesNotMatch(findNode(gitSnapshot, "kept").rawMarkdown, /DRIFTED/);
    assert.deepEqual(gitSnapshot.diagnostics, []);

    // Every node maps back to its committed blob OID and content hash.
    const blobs = committedBlobOids(dir, commitSha, "wiki");
    for (const node of gitSnapshot.nodes) {
      const blobSha = blobs.get(node.provenance.relativePath);
      assert.equal(node.provenance.blobSha, blobSha, node.id);
      assert.match(blobSha ?? "", OID_PATTERN);
      assert.equal(node.rawMarkdown, catFileBlob(dir, blobSha ?? ""));
      assert.equal(node.provenance.contentSha256, sha256Hex(node.rawMarkdown));
    }

    const worktreeSnapshot = provider.readSnapshot({ workspaceRoot: dir, mode: "worktree" });
    assert.equal(worktreeSnapshot.sourceRef, "worktree");
    assert.equal(worktreeSnapshot.commitSha, null);
    assert.deepEqual(
      worktreeSnapshot.nodes.map((node) => node.id),
      ["added", "kept"],
    );
    assert.match(findNode(worktreeSnapshot, "kept").rawMarkdown, /DRIFTED kept body\./);
    assert.equal(findNode(worktreeSnapshot, "kept").provenance.commitSha, null);
    assert.equal(findNode(worktreeSnapshot, "kept").provenance.blobSha, null);
  });

  it("still loads when the working tree has no files at all (manifest and nodes are in Git)", (t) => {
    const { dir, commitSha } = seedVault(t, {
      workspaceId: "bare-worktree-ws",
      files: { "wiki/node.md": canonicalNode("node", { body: "committed only." }) },
    });

    // Remove everything except .git from the working tree.
    for (const entry of fs.readdirSync(dir)) {
      if (entry !== ".git") {
        fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    }
    assert.equal(fs.existsSync(path.join(dir, ".wikiwiz", "config.yaml")), false);
    assert.equal(fs.existsSync(path.join(dir, "wiki")), false);

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.equal(snapshot.commitSha, commitSha);
    assert.equal(snapshot.manifest.workspace.id, "bare-worktree-ws");
    assert.deepEqual(snapshot.nodes.map((node) => node.id), ["node"]);
    assert.match(findNode(snapshot, "node").rawMarkdown, /committed only\./);

    // The same read in worktree mode is a loud failure, not a silent empty snapshot.
    expectVaultReadError(
      () => readVaultSnapshot({ workspaceRoot: dir, mode: "worktree" }),
      "MISSING_MANIFEST",
    );
  });

  it("reads the committed manifest in git-ref mode even when the working-tree manifest is broken", (t) => {
    const { dir } = seedVault(t, {
      workspaceId: "manifest-drift-ws",
      files: { "wiki/node.md": canonicalNode("node") },
    });

    removeRepoPath(dir, ".wikiwiz/config.yaml");
    expectVaultReadError(
      () => readVaultSnapshot({ workspaceRoot: dir, mode: "worktree" }),
      "MISSING_MANIFEST",
    );
    assert.deepEqual(
      readVaultSnapshot({ workspaceRoot: dir }).nodes.map((node) => node.id),
      ["node"],
    );

    writeRepoFile(dir, ".wikiwiz/config.yaml", 'workspace:\n  id: "unterminated\n');
    expectVaultReadError(
      () => readVaultSnapshot({ workspaceRoot: dir, mode: "worktree" }),
      "INVALID_MANIFEST",
    );
    const gitSnapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.equal(gitSnapshot.manifest.workspace.id, "manifest-drift-ws");
    assert.deepEqual(gitSnapshot.diagnostics, []);
  });

  it("honors an explicit gitRef (branch and raw commit SHA) over the canonical ref", (t) => {
    const { dir, commitSha: firstCommit } = seedVault(t, {
      workspaceId: "ref-override-ws",
      files: { "wiki/version.md": canonicalNode("version", { body: "Version one." }) },
    });
    git(dir, ["branch", "release", firstCommit]);

    writeRepoFile(dir, "wiki/version.md", canonicalNode("version", { body: "Version two." }));
    const secondCommit = commitAll(dir, "version two");

    const provider = new GitRefVaultReadProvider();

    const releaseSnapshot = provider.readSnapshot({
      workspaceRoot: dir,
      gitRef: "refs/heads/release",
    });
    assert.equal(releaseSnapshot.sourceRef, "refs/heads/release");
    assert.equal(releaseSnapshot.commitSha, firstCommit);
    assert.match(findNode(releaseSnapshot, "version").rawMarkdown, /Version one\./);

    const shaSnapshot = provider.readSnapshot({ workspaceRoot: dir, gitRef: firstCommit });
    assert.equal(shaSnapshot.sourceRef, firstCommit);
    assert.equal(shaSnapshot.commitSha, firstCommit);
    assert.match(findNode(shaSnapshot, "version").rawMarkdown, /Version one\./);

    const canonicalSnapshot = provider.readSnapshot({ workspaceRoot: dir });
    assert.equal(canonicalSnapshot.sourceRef, "refs/heads/main");
    assert.equal(canonicalSnapshot.commitSha, secondCommit);
    assert.match(findNode(canonicalSnapshot, "version").rawMarkdown, /Version two\./);
  });

  it("falls back to manifest.storage.canonical_ref when no explicit gitRef is passed", (t) => {
    const { dir, commitSha: firstCommit } = seedVault(t, {
      workspaceId: "pinned-ref-ws",
      canonicalRef: "refs/heads/canonical",
      files: { "wiki/pinned.md": canonicalNode("pinned", { body: "Canonical one." }) },
    });
    git(dir, ["branch", "canonical", firstCommit]);
    writeRepoFile(dir, "wiki/pinned.md", canonicalNode("pinned", { body: "Main two." }));
    const secondCommit = commitAll(dir, "main two");

    const provider = new GitRefVaultReadProvider();
    const pinned = provider.readSnapshot({ workspaceRoot: dir });
    assert.equal(pinned.sourceRef, "refs/heads/canonical");
    assert.equal(pinned.commitSha, firstCommit);
    assert.equal(pinned.manifest.storage.canonicalRef, "refs/heads/canonical");
    assert.match(findNode(pinned, "pinned").rawMarkdown, /Canonical one\./);

    const override = provider.readSnapshot({ workspaceRoot: dir, gitRef: "refs/heads/main" });
    assert.equal(override.commitSha, secondCommit);
    assert.match(findNode(override, "pinned").rawMarkdown, /Main two\./);
  });
});

// ---------------------------------------------------------------------------
// Manifest / nodes-dir failure codes
// ---------------------------------------------------------------------------

describe("vault reader — manifest and nodes-dir failures are loud and typed", () => {
  it("missing manifest: readSnapshot throws MISSING_MANIFEST and verifyGraph returns ok:false", (t) => {
    const { dir } = seedVault(t, { manifest: false, files: { "README.md": "# no manifest\n" } });
    const provider = new GitRefVaultReadProvider();

    const gitError = expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir }),
      "MISSING_MANIFEST",
    );
    assert.equal(gitError.ref, "refs/heads/main");
    assert.deepEqual(codes(gitError.diagnostics), ["MISSING_MANIFEST"]);
    assert.equal(gitError.diagnostics[0]?.relativePath, ".wikiwiz/config.yaml");

    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir, mode: "worktree" }),
      "MISSING_MANIFEST",
    );

    const report = provider.verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    assert.equal(report.nodeCount, 0);
    assert.equal(report.inheritedNodeCount, 0);
    assert.equal(report.commitSha, null);
    assert.equal(report.sourceRef, "refs/heads/main");
    assert.ok(
      report.diagnostics.some(
        (diagnostic) => diagnostic.code === "MISSING_MANIFEST" && diagnostic.severity === "error",
      ),
      `expected MISSING_MANIFEST, got ${codes(report.diagnostics).join(",")}`,
    );
  });

  it("invalid manifest: INVALID_MANIFEST carries the schema diagnostics; verifyGraph ok:false", (t) => {
    const { dir } = seedVault(t, { manifest: false });
    writeRepoFile(dir, ".wikiwiz/config.yaml", "schema_version: 0.1.0\n");
    commitAll(dir, "invalid manifest");

    const provider = new GitRefVaultReadProvider();
    const gitError = expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir }),
      "INVALID_MANIFEST",
    );
    assert.ok(gitError.diagnostics.length > 0);
    assert.ok(
      gitError.diagnostics.every((diagnostic) => diagnostic.code === "INVALID_MANIFEST"),
      `expected only INVALID_MANIFEST, got ${codes(gitError.diagnostics).join(",")}`,
    );

    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir, mode: "worktree" }),
      "INVALID_MANIFEST",
    );

    const report = provider.verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    assert.ok(
      report.diagnostics.some((diagnostic) => diagnostic.code === "INVALID_MANIFEST"),
      `expected INVALID_MANIFEST, got ${codes(report.diagnostics).join(",")}`,
    );
  });

  it("manifest with a YAML syntax error is INVALID_MANIFEST but preserves YAML_SYNTAX_ERROR", (t) => {
    const { dir } = seedVault(t, { manifest: false });
    writeRepoFile(dir, ".wikiwiz/config.yaml", 'workspace:\n  id: "unterminated\n');
    commitAll(dir, "broken yaml manifest");

    const error = expectVaultReadError(
      () => readVaultSnapshot({ workspaceRoot: dir }),
      "INVALID_MANIFEST",
    );
    assert.deepEqual(codes(error.diagnostics), ["YAML_SYNTAX_ERROR"]);
    assert.equal(error.diagnostics[0]?.line, 2);
    assert.equal(error.diagnostics[0]?.relativePath, ".wikiwiz/config.yaml");
  });

  it("missing nodes dir: MISSING_WIKI_DIR diagnostic (no throw), for default and custom dirs", (t) => {
    const defaultValue = seedVault(t, { workspaceId: "no-wiki-ws" });
    const customValue = seedVault(t, {
      workspaceId: "custom-nodes-ws",
      nodesDir: "knowledge",
      files: { "wiki/ignored.md": canonicalNode("ignored") },
    });

    for (const { dir, expectedDir } of [
      { dir: defaultValue.dir, expectedDir: "wiki" },
      { dir: customValue.dir, expectedDir: "knowledge" },
    ]) {
      const snapshot = readVaultSnapshot({ workspaceRoot: dir });
      assert.equal(snapshot.nodes.length, 0);
      assert.deepEqual(codes(snapshot.diagnostics), ["MISSING_WIKI_DIR"]);
      const diagnostic = snapshot.diagnostics[0];
      assert.equal(diagnostic?.severity, "error");
      assert.equal(diagnostic?.relativePath, expectedDir);

      const worktreeSnapshot = readVaultSnapshot({ workspaceRoot: dir, mode: "worktree" });
      assert.deepEqual(codes(worktreeSnapshot.diagnostics), ["MISSING_WIKI_DIR"]);

      const report = createVaultReadProvider().verifyGraph({ workspaceRoot: dir });
      assert.equal(report.ok, false);
      assert.equal(report.nodeCount, 0);
      assert.ok(report.diagnostics.some((entry) => entry.code === "MISSING_WIKI_DIR"));
    }
  });

  it("normalizes nodes_dir and loads only .md blobs under it", (t) => {
    const { dir } = seedVault(t, {
      workspaceId: "normalized-nodes-ws",
      nodesDir: "./wiki/",
      files: {
        "wiki/notes/nested.md": canonicalNode("nested"),
        "wiki/ignore.txt": "not markdown\n",
        "docs/outside.md": canonicalNode("outside"),
      },
    });

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.deepEqual(codes(snapshot.diagnostics), []);
    assert.deepEqual(snapshot.nodes.map((node) => node.id), ["nested"]);
    assert.equal(snapshot.nodes[0]?.provenance.relativePath, "wiki/notes/nested.md");
  });

  it("non-repo workspace: NOT_A_GIT_REPO in git-ref mode, MISSING_MANIFEST in worktree mode", (t) => {
    const dir = makeTempRoot(t);
    const provider = new GitRefVaultReadProvider();

    const error = expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir }),
      "NOT_A_GIT_REPO",
    );
    assert.deepEqual(error.diagnostics, []);

    // Worktree mode only needs a filesystem manifest; there is none here.
    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir, mode: "worktree" }),
      "MISSING_MANIFEST",
    );

    const report = provider.verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    assert.equal(report.nodeCount, 0);
    assert.equal(report.commitSha, null);
    assert.equal(report.sourceRef, "refs/heads/main");
    assert.equal(report.workspaceId, path.basename(dir));
    // NODE_DIAGNOSTIC_CODES has no Git plumbing code; the message must preserve the real code.
    assert.ok(
      report.diagnostics.some((diagnostic) => diagnostic.message.includes("[NOT_A_GIT_REPO]")),
      `expected [NOT_A_GIT_REPO] in ${report.diagnostics.map((d) => d.message).join(" | ")}`,
    );
  });

  it("unresolvable refs are loud: bogus gitRef, bogus manifest canonical_ref, empty repo", (t) => {
    const { dir } = seedVault(t, {
      workspaceId: "ref-failure-ws",
      files: { "wiki/node.md": canonicalNode("node") },
    });
    const provider = new GitRefVaultReadProvider();

    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir, gitRef: "refs/heads/does-not-exist" }),
      "UNRESOLVABLE_REF",
    );

    const bogusCanonical = seedVault(t, {
      workspaceId: "bogus-canonical-ws",
      canonicalRef: "refs/heads/never-existed",
      files: { "wiki/node.md": canonicalNode("node") },
    });
    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: bogusCanonical.dir }),
      "UNRESOLVABLE_REF",
    );

    const report = provider.verifyGraph({ workspaceRoot: bogusCanonical.dir });
    assert.equal(report.ok, false);
    assert.ok(
      report.diagnostics.some((diagnostic) => diagnostic.message.includes("[UNRESOLVABLE_REF]")),
      `expected [UNRESOLVABLE_REF], got ${report.diagnostics.map((d) => d.message).join(" | ")}`,
    );

    // A repository with no commits cannot resolve refs/heads/main, so an implicit read follows
    // `DEFAULT_GIT_REF_FALLBACKS` down to `"worktree"` (`D008`); this empty working tree — with no
    // manifest on disk — is then a plain MISSING_MANIFEST, not an unresolvable ref.
    const emptyDir = makeTempRoot(t);
    initRepo(emptyDir);
    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: emptyDir }),
      "MISSING_MANIFEST",
    );
    // An explicit caller-pinned ref never falls back (`D008`).
    const emptyError = expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: emptyDir, gitRef: "refs/heads/main" }),
      "UNRESOLVABLE_REF",
    );
    assert.deepEqual(emptyError.diagnostics, []);
    assert.equal(provider.verifyGraph({ workspaceRoot: emptyDir }).ok, false);
  });
});

// ---------------------------------------------------------------------------
// Node loading, dedupe, diagnostics propagation, determinism
// ---------------------------------------------------------------------------

describe("vault reader — node loading and diagnostics propagation", () => {
  it("keeps the first committed path on duplicate IDs (code-unit path order) and reports it", (t) => {
    const { dir } = seedVault(t, {
      workspaceId: "duplicate-ws",
      files: {
        // Code-unit order: "wiki/Z/dup.md" (Z=0x5A) sorts before "wiki/a/dup.md" (a=0x61).
        "wiki/Z/dup.md": canonicalNode("dup", { body: "Z first." }),
        "wiki/a/dup.md": canonicalNode("dup", { body: "a second." }),
        "wiki/unique.md": canonicalNode("unique"),
      },
    });

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.deepEqual(
      snapshot.nodes.map((node) => node.id),
      ["dup", "unique"],
    );
    assert.equal(findNode(snapshot, "dup").provenance.relativePath, "wiki/Z/dup.md");
    assert.match(findNode(snapshot, "dup").rawMarkdown, /Z first\./);

    const duplicates = snapshot.diagnostics.filter(
      (diagnostic) => diagnostic.code === "DUPLICATE_NODE_ID",
    );
    assert.equal(duplicates.length, 1);
    assert.equal(duplicates[0]?.severity, "error");
    assert.equal(duplicates[0]?.nodeId, "dup");
    assert.equal(duplicates[0]?.relativePath, "wiki/a/dup.md");

    const report = createVaultReadProvider().verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    assert.equal(report.nodeCount, 2);
    assert.ok(report.diagnostics.some((diagnostic) => diagnostic.code === "DUPLICATE_NODE_ID"));
  });

  it("propagates parser diagnostics into the snapshot with file-accurate lines", (t) => {
    const { dir } = seedVault(t, {
      workspaceId: "parser-diag-ws",
      files: {
        "wiki/notes/no-frontmatter.md": "# Heading only, no frontmatter\n",
        "wiki/notes/missing-id.md": ["---", "type: note", "owners: [john]", "---", "", "# No Id", ""].join(
          "\n",
        ),
        "wiki/notes/bad-yaml.md": [
          "---",
          "id: bad-yaml",
          "owners: [john]",
          'status: "unterminated',
          "---",
          "",
          "# Bad YAML",
          "",
        ].join("\n"),
        "wiki/notes/invalid-enum.md": [
          "---",
          "id: invalid-enum",
          "type: bogus-type",
          "owners: [john]",
          "---",
          "",
          "# Invalid Enum",
          "",
        ].join("\n"),
        "wiki/notes/valid.md": canonicalNode("valid"),
      },
    });

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.deepEqual(
      snapshot.nodes.map((node) => node.id),
      ["bad-yaml", "invalid-enum", "valid"],
    );

    const byCode = new Map<string, NodeDiagnostic[]>();
    for (const diagnostic of snapshot.diagnostics) {
      const bucket = byCode.get(diagnostic.code) ?? [];
      bucket.push(diagnostic);
      byCode.set(diagnostic.code, bucket);
    }

    const missingFrontmatter = byCode.get("MISSING_FRONTMATTER") ?? [];
    assert.equal(missingFrontmatter.length, 1);
    assert.equal(missingFrontmatter[0]?.relativePath, "wiki/notes/no-frontmatter.md");
    assert.equal(missingFrontmatter[0]?.line, 1);

    const missingId = byCode.get("MISSING_NODE_ID") ?? [];
    assert.equal(missingId.length, 1);
    assert.equal(missingId[0]?.relativePath, "wiki/notes/missing-id.md");

    const yamlError = byCode.get("YAML_SYNTAX_ERROR") ?? [];
    assert.equal(yamlError.length, 1);
    assert.equal(yamlError[0]?.relativePath, "wiki/notes/bad-yaml.md");
    assert.equal(yamlError[0]?.line, 4);

    const invalidType = byCode.get("INVALID_NODE_TYPE") ?? [];
    assert.equal(invalidType.length, 1);
    assert.equal(invalidType[0]?.relativePath, "wiki/notes/invalid-enum.md");
    assert.equal(invalidType[0]?.line, 3);

    assert.ok(errorDiagnostics(snapshot.diagnostics).length >= 4);
    assert.equal(createVaultReadProvider().verifyGraph({ workspaceRoot: dir }).ok, false);
  });

  it("sorts nodes by UTF-16 code unit and is deterministic across reads", (t) => {
    // Case-insensitively distinct filenames (macOS advisory: APFS temp dirs are
    // case-insensitive, so `A.md`/`a.md` would collapse into one file).
    const ids = ["b", "A", "Z", "c"];
    const files: Record<string, string> = {};
    for (const id of ids) {
      files[`wiki/${id}.md`] = canonicalNode(id);
    }
    const { dir } = seedVault(t, { workspaceId: "sort-ws", files });

    const provider = new GitRefVaultReadProvider();
    const first = provider.readSnapshot({ workspaceRoot: dir });
    const second = provider.readSnapshot({ workspaceRoot: dir });

    assert.deepEqual(
      first.nodes.map((node) => node.id),
      ["A", "Z", "b", "c"],
    );
    assert.deepEqual(
      second.nodes.map((node) => node.id),
      first.nodes.map((node) => node.id),
    );
    assert.deepEqual(
      second.nodes.map((node) => node.provenance.relativePath),
      first.nodes.map((node) => node.provenance.relativePath),
    );
    assert.deepEqual(second.diagnostics, first.diagnostics);
  });

  it("is byte-exact for UTF-8 blobs (multibyte/BOM) and worktree CRLF documents", (t) => {
    const unicodeContent = canonicalNode("unicode", { body: "caf\u00e9 \u2014 rocket \u{1f680}" });
    const { dir } = seedVault(t, {
      workspaceId: "bytes-ws",
      files: { "wiki/unicode.md": unicodeContent },
    });
    const blobOid = committedBlobOids(dir, "refs/heads/main", "wiki").get("wiki/unicode.md");
    assert.ok(blobOid !== undefined);
    const committedBytes = catFileBlob(dir, blobOid);

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    const unicodeNode = findNode(snapshot, "unicode");
    assert.equal(unicodeNode.rawMarkdown, committedBytes);
    assert.equal(unicodeNode.provenance.contentSha256, sha256Hex(committedBytes));
    assert.match(unicodeNode.provenance.contentSha256, CONTENT_SHA_PATTERN);

    // BOM-prefixed document: the parser tolerates the BOM and hashes the raw bytes.
    const bomContent = `\uFEFF${canonicalNode("bom", { body: "BOM body." })}`;
    writeRepoFile(dir, "wiki/bom.md", bomContent);
    commitAll(dir, "bom node");
    const bomSnapshot = readVaultSnapshot({ workspaceRoot: dir });
    const bomNode = findNode(bomSnapshot, "bom");
    assert.equal(bomNode.rawMarkdown, bomContent);
    assert.equal(bomNode.provenance.contentSha256, sha256Hex(bomContent));

    // Worktree mode reads the CRLF file verbatim (no Git checkout normalization involved).
    const crlfContent = canonicalNode("crlf", { body: "CRLF body." }).replace(/\n/g, "\r\n");
    writeRepoFile(dir, "wiki/crlf.md", crlfContent);
    const worktreeSnapshot = readVaultSnapshot({ workspaceRoot: dir, mode: "worktree" });
    const crlfNode = findNode(worktreeSnapshot, "crlf");
    assert.equal(crlfNode.rawMarkdown, crlfContent);
    assert.equal(crlfNode.provenance.contentSha256, sha256Hex(crlfContent));
    assert.match(crlfNode.body, /\r\n/);
  });

  it("full-pipeline FILENAME_ID_MISMATCH is reported exactly once (no load+graph double count)", (t) => {
    const { dir } = seedVault(t, {
      workspaceId: "mismatch-ws",
      files: {
        // id intentionally differs from the filename
        "wiki/actual-filename.md": canonicalNode("wrong-id"),
        "wiki/valid.md": canonicalNode("valid"),
      },
    });

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.equal(
      snapshot.diagnostics.filter((diagnostic) => diagnostic.code === "FILENAME_ID_MISMATCH")
        .length,
      1,
    );

    const report = createVaultReadProvider().verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    const mismatches = report.diagnostics.filter(
      (diagnostic) => diagnostic.code === "FILENAME_ID_MISMATCH",
    );
    assert.equal(
      mismatches.length,
      1,
      `expected exactly one FILENAME_ID_MISMATCH, got ${mismatches.length}`,
    );
    assert.equal(mismatches[0]?.relativePath, "wiki/actual-filename.md");
  });
});

// ---------------------------------------------------------------------------
// Layered parent-vault inheritance
// ---------------------------------------------------------------------------

describe("vault reader — layered parent inheritance", () => {
  interface FederatedFixture {
    readonly root: string;
    readonly parentDir: string;
    readonly childDir: string;
    readonly parentCommitSha: string;
  }

  function seedFederatedVault(t: TestContext): FederatedFixture {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "parent-vault");
    const childDir = path.join(root, "child-vault");

    initRepo(parentDir);
    writeRepoFile(
      parentDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "parent-ws", role: "org-root" }),
    );
    writeRepoFile(
      parentDir,
      "wiki/org/parent-only.md",
      canonicalNode("parent-only", { body: "org-root parent body." }),
    );
    writeRepoFile(
      parentDir,
      "wiki/org/shared.md",
      canonicalNode("shared", { body: "parent shared body." }),
    );
    const parentCommitSha = commitAll(parentDir, "parent vault");

    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child-ws", inheritsFrom: "../parent-vault" }),
    );
    writeRepoFile(childDir, "wiki/local/local.md", canonicalNode("local"));
    writeRepoFile(
      childDir,
      "wiki/local/shared.md",
      canonicalNode("shared", { body: "local shared body." }),
    );
    commitAll(childDir, "child vault");

    return { root, parentDir, childDir, parentCommitSha };
  }

  it("absent parent degrades to zero inherited nodes with no diagnostic", (t) => {
    const root = makeTempRoot(t);
    const childDir = path.join(root, "orphan-child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "orphan-ws", inheritsFrom: "../does-not-exist" }),
    );
    writeRepoFile(childDir, "wiki/only.md", canonicalNode("only"));
    commitAll(childDir, "orphan child");
    assert.equal(fs.existsSync(path.join(root, "does-not-exist")), false);

    const snapshot = readVaultSnapshot({ workspaceRoot: childDir });
    assert.deepEqual(snapshot.nodes.map((node) => node.id), ["only"]);
    assert.equal(snapshot.inheritedCommitSha, null);
    assert.deepEqual(snapshot.diagnostics, []);

    const report = createVaultReadProvider().verifyGraph({ workspaceRoot: childDir });
    assert.equal(report.ok, true);
    assert.equal(report.inheritedNodeCount, 0);
    assert.equal(report.nodeCount, 1);
  });

  it("present parent: org-root provenance, parent OIDs, local shadow warning, includeInherited:false", (t) => {
    const { parentDir, childDir, parentCommitSha } = seedFederatedVault(t);
    const provider = new GitRefVaultReadProvider();

    const snapshot = provider.readSnapshot({ workspaceRoot: childDir });
    assert.equal(snapshot.inheritedCommitSha, parentCommitSha);
    assert.deepEqual(
      snapshot.nodes.map((node) => node.id),
      ["local", "parent-only", "shared"],
    );

    const parentBlobs = committedBlobOids(parentDir, parentCommitSha, "wiki");
    const inherited = findNode(snapshot, "parent-only");
    assert.equal(inherited.provenance.inherited, true);
    assert.equal(inherited.provenance.vaultRole, "org-root");
    assert.equal(inherited.provenance.workspaceId, "parent-ws");
    assert.equal(inherited.provenance.commitSha, parentCommitSha);
    assert.equal(inherited.provenance.sourceRef, "refs/heads/main");
    assert.equal(
      inherited.provenance.blobSha,
      parentBlobs.get("wiki/org/parent-only.md"),
    );
    assert.match(inherited.provenance.blobSha ?? "", OID_PATTERN);
    assert.equal(inherited.provenance.contentSha256, sha256Hex(inherited.rawMarkdown));

    const local = findNode(snapshot, "shared");
    assert.equal(local.provenance.inherited, false);
    assert.equal(local.provenance.workspaceId, "child-ws");
    assert.equal(local.provenance.vaultRole, "product-workspace");
    assert.match(local.rawMarkdown, /local shared body\./);
    assert.doesNotMatch(local.rawMarkdown, /parent shared body\./);

    const shadowWarnings = snapshot.diagnostics.filter(
      (diagnostic) => diagnostic.code === "SHADOWED_INHERITED_NODE",
    );
    assert.equal(shadowWarnings.length, 1);
    assert.equal(shadowWarnings[0]?.severity, "warning");
    assert.equal(shadowWarnings[0]?.nodeId, "shared");
    assert.equal(shadowWarnings[0]?.relativePath, "wiki/org/shared.md");
    assert.match(shadowWarnings[0]?.message ?? "", /shadowed by local node/);
    assert.deepEqual(errorDiagnostics(snapshot.diagnostics), []);

    const report = provider.verifyGraph({ workspaceRoot: childDir });
    assert.equal(report.ok, true);
    assert.equal(report.nodeCount, 3);
    assert.equal(report.inheritedNodeCount, 1);

    const localOnly = provider.readSnapshot({ workspaceRoot: childDir, includeInherited: false });
    assert.deepEqual(localOnly.nodes.map((node) => node.id), ["local", "shared"]);
    assert.equal(localOnly.inheritedCommitSha, null);
    assert.equal(
      localOnly.diagnostics.filter(
        (diagnostic) => diagnostic.code === "SHADOWED_INHERITED_NODE",
      ).length,
      0,
    );

    // Worktree mode reads the parent from disk: no commit/blob provenance.
    const worktreeSnapshot = provider.readSnapshot({ workspaceRoot: childDir, mode: "worktree" });
    const worktreeInherited = findNode(worktreeSnapshot, "parent-only");
    assert.equal(worktreeInherited.provenance.inherited, true);
    assert.equal(worktreeInherited.provenance.vaultRole, "org-root");
    assert.equal(worktreeInherited.provenance.workspaceId, "parent-ws");
    assert.equal(worktreeInherited.provenance.commitSha, null);
    assert.equal(worktreeInherited.provenance.blobSha, null);
    assert.equal(worktreeInherited.provenance.sourceRef, "worktree");
    assert.equal(worktreeSnapshot.inheritedCommitSha, null);
  });

  it("inheritance reads the parent's Git ref, not the parent working tree (drift immunity)", (t) => {
    const { parentDir, childDir } = seedFederatedVault(t);
    writeRepoFile(
      parentDir,
      "wiki/org/parent-only.md",
      canonicalNode("parent-only", { body: "DRIFTED parent worktree body." }),
    );

    const provider = new GitRefVaultReadProvider();

    const gitSnapshot = provider.readSnapshot({ workspaceRoot: childDir });
    assert.match(findNode(gitSnapshot, "parent-only").rawMarkdown, /org-root parent body\./);
    assert.doesNotMatch(findNode(gitSnapshot, "parent-only").rawMarkdown, /DRIFTED/);

    const worktreeSnapshot = provider.readSnapshot({ workspaceRoot: childDir, mode: "worktree" });
    assert.match(findNode(worktreeSnapshot, "parent-only").rawMarkdown, /DRIFTED parent worktree body\./);
  });

  it("parent without a manifest inherits its wiki/ nodes with a basename workspace id", (t) => {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "manifest-less-parent");
    initRepo(parentDir);
    writeRepoFile(parentDir, "wiki/legacy.md", canonicalNode("legacy", { body: "legacy org body." }));
    const parentCommitSha = commitAll(parentDir, "manifest-less parent");

    const childDir = path.join(root, "child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child", inheritsFrom: "../manifest-less-parent" }),
    );
    writeRepoFile(childDir, "wiki/local.md", canonicalNode("local"));
    commitAll(childDir, "child");

    const snapshot = readVaultSnapshot({ workspaceRoot: childDir });
    assert.equal(snapshot.inheritedCommitSha, parentCommitSha);
    assert.deepEqual(snapshot.nodes.map((node) => node.id), ["legacy", "local"]);
    const inherited = findNode(snapshot, "legacy");
    assert.equal(inherited.provenance.inherited, true);
    assert.equal(inherited.provenance.vaultRole, "org-root");
    assert.equal(inherited.provenance.workspaceId, path.basename(parentDir));
    assert.deepEqual(codes(snapshot.diagnostics), []);
  });

  it("resolves the parent's main ref when the child ref does not exist in the parent", (t) => {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "main-only-parent");
    initRepo(parentDir);
    writeRepoFile(parentDir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "parent" }));
    writeRepoFile(parentDir, "wiki/org.md", canonicalNode("org"));
    const parentCommitSha = commitAll(parentDir, "parent main only");

    const childDir = path.join(root, "release-child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child", inheritsFrom: "../main-only-parent" }),
    );
    writeRepoFile(childDir, "wiki/local.md", canonicalNode("local"));
    const childCommit = commitAll(childDir, "child");
    git(childDir, ["branch", "release", childCommit]);

    const snapshot = readVaultSnapshot({ workspaceRoot: childDir, gitRef: "refs/heads/release" });
    assert.equal(snapshot.sourceRef, "refs/heads/release");
    assert.equal(snapshot.inheritedCommitSha, parentCommitSha);
    assert.deepEqual(snapshot.nodes.map((node) => node.id), ["local", "org"]);
    assert.equal(findNode(snapshot, "org").provenance.inherited, true);
  });

  it("fails loudly when the parent manifest pins an unresolvable canonical ref", (t) => {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "bad-pin-parent");
    initRepo(parentDir);
    writeRepoFile(
      parentDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "parent", canonicalRef: "refs/heads/never-existed" }),
    );
    writeRepoFile(parentDir, "wiki/org.md", canonicalNode("org"));
    commitAll(parentDir, "parent bad pin");

    const childDir = path.join(root, "child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child", inheritsFrom: "../bad-pin-parent" }),
    );
    writeRepoFile(childDir, "wiki/local.md", canonicalNode("local"));
    commitAll(childDir, "child");

    const provider = new GitRefVaultReadProvider();
    // The parent's pinned `canonical_ref` is authoritative: a broken pin must never fall
    // back to the child-resolved ref, `HEAD`, or the bootstrap commit.
    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: childDir }),
      "UNRESOLVABLE_REF",
    );

    const report = provider.verifyGraph({ workspaceRoot: childDir });
    assert.equal(report.ok, false);
    assert.ok(
      report.diagnostics.some((diagnostic) => diagnostic.message.includes("[UNRESOLVABLE_REF]")),
      `expected [UNRESOLVABLE_REF], got ${report.diagnostics.map((d) => d.message).join(" | ")}`,
    );
  });

  it("existing parent with a malformed manifest is loud instead of heuristic fallback", (t) => {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "bad-manifest-parent");
    initRepo(parentDir);
    writeRepoFile(parentDir, ".wikiwiz/config.yaml", 'workspace:\n  id: "unterminated\n');
    writeRepoFile(parentDir, "wiki/org.md", canonicalNode("org"));
    commitAll(parentDir, "parent bad manifest");

    const childDir = path.join(root, "child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child", inheritsFrom: "../bad-manifest-parent" }),
    );
    writeRepoFile(childDir, "wiki/local.md", canonicalNode("local"));
    commitAll(childDir, "child");

    const provider = new GitRefVaultReadProvider();
    const error = expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: childDir }),
      "INVALID_MANIFEST",
    );
    // The real YAML cause is preserved (never swallowed into heuristic discovery).
    assert.ok(
      error.diagnostics.some((diagnostic) => diagnostic.code === "YAML_SYNTAX_ERROR"),
      `expected preserved YAML_SYNTAX_ERROR, got ${codes(error.diagnostics).join(",")}`,
    );

    const report = provider.verifyGraph({ workspaceRoot: childDir });
    assert.equal(report.ok, false);
    assert.ok(
      report.diagnostics.some((diagnostic) => diagnostic.code === "YAML_SYNTAX_ERROR"),
      `expected YAML_SYNTAX_ERROR, got ${codes(report.diagnostics).join(",")}`,
    );

    // Worktree mode is equally loud for a malformed parent manifest on disk.
    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: childDir, mode: "worktree" }),
      "INVALID_MANIFEST",
    );
  });

  it("manifest-less parent without the child ref or refs/heads/main never reads arbitrary HEAD", (t) => {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "trunk-parent");
    execFileSync("git", ["init", "-q", "-b", "trunk", parentDir], { encoding: "utf8" });
    writeRepoFile(parentDir, "wiki/org.md", canonicalNode("org"));
    commitAll(parentDir, "trunk only");

    const childDir = path.join(root, "child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child", inheritsFrom: "../trunk-parent" }),
    );
    writeRepoFile(childDir, "wiki/local.md", canonicalNode("local"));
    commitAll(childDir, "child");

    // `HEAD` (trunk) resolves in the parent, but a manifest-less parent must expose the
    // child's ref or `refs/heads/main`; an arbitrary HEAD may be a completely different
    // commit (silent drift), so the read must fail loudly instead.
    const provider = new GitRefVaultReadProvider();
    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: childDir }),
      "UNRESOLVABLE_REF",
    );
    assert.equal(provider.verifyGraph({ workspaceRoot: childDir }).ok, false);
  });

  it("dedupes duplicate inherited IDs within the parent vault", (t) => {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "dup-parent");
    initRepo(parentDir);
    writeRepoFile(parentDir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "parent" }));
    writeRepoFile(parentDir, "wiki/a/dup.md", canonicalNode("dup", { body: "a first." }));
    writeRepoFile(parentDir, "wiki/b/dup.md", canonicalNode("dup", { body: "b second." }));
    commitAll(parentDir, "dup parent");

    const childDir = path.join(root, "child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child", inheritsFrom: "../dup-parent" }),
    );
    writeRepoFile(childDir, "wiki/local.md", canonicalNode("local"));
    commitAll(childDir, "child");

    const snapshot = readVaultSnapshot({ workspaceRoot: childDir });
    const inheritedDups = snapshot.nodes.filter((node) => node.id === "dup");
    assert.equal(inheritedDups.length, 1);
    assert.match(inheritedDups[0]?.rawMarkdown ?? "", /a first\./);
    const duplicateDiagnostics = snapshot.diagnostics.filter(
      (diagnostic) => diagnostic.code === "DUPLICATE_NODE_ID",
    );
    assert.equal(duplicateDiagnostics.length, 1);
    assert.equal(duplicateDiagnostics[0]?.nodeId, "dup");
  });

  it("existing non-Git parent is loud in git-ref mode but readable in worktree mode", (t) => {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "plain-parent");
    fs.mkdirSync(parentDir, { recursive: true });
    writeRepoFile(parentDir, "wiki/plain.md", canonicalNode("plain", { body: "plain disk body." }));

    const childDir = path.join(root, "child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child", inheritsFrom: "../plain-parent" }),
    );
    writeRepoFile(childDir, "wiki/local.md", canonicalNode("local"));
    commitAll(childDir, "child");

    const provider = new GitRefVaultReadProvider();
    expectVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: childDir }),
      "NOT_A_GIT_REPO",
    );
    const report = provider.verifyGraph({ workspaceRoot: childDir });
    assert.equal(report.ok, false);
    assert.ok(
      report.diagnostics.some((diagnostic) => diagnostic.message.includes("NOT_A_GIT_REPO")),
      `expected NOT_A_GIT_REPO, got ${report.diagnostics.map((d) => d.message).join(" | ")}`,
    );

    // Worktree mode reads a plain-directory parent from disk (no Git requirement).
    const worktreeSnapshot = provider.readSnapshot({ workspaceRoot: childDir, mode: "worktree" });
    assert.deepEqual(worktreeSnapshot.nodes.map((node) => node.id), ["local", "plain"]);
    assert.equal(findNode(worktreeSnapshot, "plain").provenance.inherited, true);
    assert.match(findNode(worktreeSnapshot, "plain").rawMarkdown, /plain disk body\./);
  });
});

// ---------------------------------------------------------------------------
// Cut 1 golden fixtures + live-repository dogfood consistency
// ---------------------------------------------------------------------------

describe("vault reader — golden fixtures and live-repo consistency", () => {
  it("reads the CUT1 fixture vault from Git and verifies the graph with derived counts", (t) => {
    const files: Record<string, string> = {};
    for (const fixture of CUT1_FIXTURE_NODES) {
      files[fixture.provenance.relativePath] = fixture.rawMarkdown;
    }
    const { dir, commitSha } = seedVault(t, {
      workspaceId: CUT1_FIXTURE_MANIFEST.workspace.id,
      files,
    });

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.equal(snapshot.commitSha, commitSha);
    assert.equal(snapshot.inheritedCommitSha, null);
    assert.deepEqual(snapshot.diagnostics, []);
    assert.equal(snapshot.nodes.length, CUT1_FIXTURE_NODES.length);

    const blobs = committedBlobOids(dir, commitSha, "wiki");
    for (const fixture of CUT1_FIXTURE_NODES) {
      const node = findNode(snapshot, fixture.id);
      const expectedFields = { ...fixture } as Record<string, unknown>;
      const actualFields = { ...node } as Record<string, unknown>;
      delete expectedFields.provenance;
      delete actualFields.provenance;
      assert.deepEqual(actualFields, expectedFields, fixture.id);

      assert.equal(node.provenance.relativePath, fixture.provenance.relativePath);
      assert.equal(node.provenance.commitSha, commitSha);
      assert.equal(node.provenance.blobSha, blobs.get(fixture.provenance.relativePath));
      assert.equal(node.provenance.contentSha256, sha256Hex(fixture.rawMarkdown));
      assert.equal(node.provenance.contentSha256, computeContentSha256(fixture.rawMarkdown));
      assert.equal(node.provenance.inherited, false);
      assert.equal(node.provenance.vaultRole, "product-workspace");
      assert.equal(node.provenance.workspaceId, CUT1_FIXTURE_MANIFEST.workspace.id);
    }

    const expectedTypedEdges = CUT1_FIXTURE_NODES.reduce(
      (total, fixture) =>
        total +
        Object.values(fixture.links).reduce(
          (nodeTotal, targets) => nodeTotal + (targets?.length ?? 0),
          0,
        ),
      0,
    );
    const expectedWikilinks = CUT1_FIXTURE_NODES.reduce(
      (total, fixture) => total + fixture.wikilinks.length,
      0,
    );

    const report = createVaultReadProvider().verifyGraph({ workspaceRoot: dir });
    assert.equal(
      report.ok,
      true,
      `unexpected diagnostics: ${report.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`,
    );
    assert.equal(report.nodeCount, CUT1_FIXTURE_NODES.length);
    assert.equal(report.inheritedNodeCount, 0);
    assert.equal(report.typedEdgeCount, expectedTypedEdges);
    assert.equal(report.wikilinkCount, expectedWikilinks);
    assert.ok(Number.isInteger(report.durationMs) && report.durationMs >= 0);
  });

  it("live repo: refs/heads/main snapshot is byte-consistent with git ls-tree / git cat-file", { skip: DOGFOOD_SKIP }, () => {
    const snapshot = readVaultSnapshot({ workspaceRoot: REPO_ROOT });
    const mainCommit = liveGit(["rev-parse", "refs/heads/main"]).trim();

    assert.equal(snapshot.workspaceRoot, REPO_ROOT);
    assert.equal(snapshot.sourceRef, "refs/heads/main");
    assert.equal(snapshot.commitSha, mainCommit);
    assert.equal(snapshot.manifest.workspace.id, "wikiwiz");
    assert.equal(snapshot.manifest.workspace.nodesDir, "wiki");
    assert.equal(snapshot.manifest.storage.canonicalRef, "refs/heads/main");

    // Counts and blob OIDs are derived from Git at run time (never hardcoded).
    const committed = committedBlobOids(REPO_ROOT, "refs/heads/main", "wiki");
    const committedMarkdownPaths = [...committed.keys()].filter((entry) => entry.endsWith(".md"));
    assert.ok(committedMarkdownPaths.length > 0);
    assert.deepEqual(
      snapshot.nodes.map((node) => node.provenance.relativePath).sort(),
      [...committedMarkdownPaths],
    );
    assert.equal(snapshot.nodes.length, committedMarkdownPaths.length);

    // This repository's manifest does not configure an inherited parent vault;
    // zero nodes are inherited and no error diagnostics are emitted.
    assert.equal(snapshot.inheritedCommitSha, null);
    assert.equal(snapshot.nodes.filter((node) => node.provenance.inherited).length, 0);
    assert.deepEqual(errorDiagnostics(snapshot.diagnostics), []);

    for (const node of snapshot.nodes) {
      const expectedBlob = committed.get(node.provenance.relativePath);
      assert.equal(node.provenance.blobSha, expectedBlob, node.provenance.relativePath);
      assert.match(node.provenance.blobSha ?? "", OID_PATTERN);
      const blobText = catFileBlob(REPO_ROOT, expectedBlob ?? "");
      assert.equal(node.rawMarkdown, blobText, node.provenance.relativePath);
      assert.equal(node.provenance.contentSha256, sha256Hex(blobText));
      assert.equal(node.provenance.commitSha, mainCommit);
      assert.equal(node.provenance.sourceRef, "refs/heads/main");
      assert.equal(node.provenance.workspaceId, "wikiwiz");
      assert.equal(node.provenance.vaultRole, "product-workspace");
      assert.equal(path.posix.basename(node.provenance.relativePath, ".md"), node.id);
    }

    const report = verifyVaultGraph({ workspaceRoot: REPO_ROOT });
    assert.deepEqual(report.diagnostics, [], "live canonical graph must be green");
    assert.equal(report.ok, true);
    assert.equal(report.workspaceId, "wikiwiz");
    assert.equal(report.sourceRef, "refs/heads/main");
    assert.equal(report.commitSha, mainCommit);
    assert.equal(report.nodeCount, snapshot.nodes.length);
    assert.equal(report.inheritedNodeCount, 0);
    assert.equal(
      report.typedEdgeCount,
      snapshot.nodes.reduce(
        (total, node) =>
          total +
          Object.values(node.links).reduce(
            (nodeTotal, targets) => nodeTotal + (targets?.length ?? 0),
            0,
          ),
        0,
      ),
    );
    assert.equal(
      report.wikilinkCount,
      snapshot.nodes.reduce((total, node) => total + node.wikilinks.length, 0),
    );
  });

  it("live repo: explicit gitRef HEAD reads the working branch's committed tree", { skip: DOGFOOD_SKIP }, () => {
    const headSha = liveGit(["rev-parse", "HEAD"]).trim();
    const snapshot = readVaultSnapshot({ workspaceRoot: REPO_ROOT, gitRef: "HEAD" });

    assert.equal(snapshot.sourceRef, "HEAD");
    assert.equal(snapshot.commitSha, headSha);
    assert.deepEqual(errorDiagnostics(snapshot.diagnostics), []);

    const headBlobs = committedBlobOids(REPO_ROOT, "HEAD", "wiki");
    assert.deepEqual(
      snapshot.nodes.map((node) => node.provenance.relativePath).sort(),
      [...headBlobs.keys()].filter((entry) => entry.endsWith(".md")),
    );
    assert.ok(snapshot.nodes.every((node) => node.provenance.commitSha === headSha));
  });
});
