/**
 * Integration tests for the canonical `GitRefVaultReadProvider` (`WOS-9`, `D001`).
 *
 * Fixtures are throwaway Git repositories under the OS temp directory, created and
 * committed entirely offline (inline `-c user.name`/`-c user.email`), including the
 * drift-immunity case, layered parent-vault inheritance, the shared Cut 1 golden
 * fixtures, and a live read of this checkout's own `refs/heads/main`.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { NodeDiagnostic, VaultSnapshot, WikiNode } from "../contracts/index.js";
import { CUT1_FIXTURE_MANIFEST, CUT1_FIXTURE_NODES } from "../contracts/index.js";
import { computeContentSha256 } from "../parser/index.js";
import type { VaultReadErrorCode } from "./git-objects.js";
import {
  readWorktreePorcelainStatus,
  resolveCanonicalVaultRoot,
  VaultReadError,
} from "./git-objects.js";
import {
  createVaultReadProvider,
  GitRefVaultReadProvider,
  readVaultSnapshot,
  verifyVaultGraph,
} from "./vault-reader.js";

const OID_PATTERN = /^[0-9a-f]{40}$/;
const CONTENT_SHA_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Locates this repository's root by walking up from the running test file until
 * `.wikiwiz/config.yaml` exists — works identically from `src/` and from `dist/`.
 */
function findDogfoodRoot(): string | null {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(override, "wiki"))) {
    return override;
  }
  let currentDirectory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (
      fs.existsSync(path.join(currentDirectory, ".wikiwiz", "config.yaml")) &&
      fs.existsSync(path.join(currentDirectory, "wiki"))
    ) {
      return currentDirectory;
    }
    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) {
      return null;
    }
    currentDirectory = parentDirectory;
  }
}

const DOGFOOD_ROOT = findDogfoodRoot();
const REPO_ROOT = DOGFOOD_ROOT ?? "";

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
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

function commitRepo(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-9",
      "-c",
      "user.email=wos9@example.invalid",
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos9-vault-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

interface ManifestOptions {
  readonly workspaceId?: string;
  readonly role?: "org-root" | "product-workspace";
  readonly nodesDir?: string;
  readonly inheritsFrom?: string;
  readonly canonicalRef?: string;
}

/** Minimal dogfooded-schema manifest accepted by `parseWorkspaceManifest`. */
function manifestYaml(options: ManifestOptions = {}): string {
  const workspaceId = options.workspaceId ?? "fixture-ws";
  const role = options.role ?? "product-workspace";
  const nodesDir = options.nodesDir ?? "wiki";
  const canonicalRef = options.canonicalRef ?? "refs/heads/main";
  return [
    "# Fixture manifest",
    "schema_version: 0.1.0",
    "workspace:",
    `  id: ${workspaceId}`,
    "  name: Fixture Workspace",
    `  role: ${role}`,
    ...(options.inheritsFrom !== undefined ? [`  inherits_from: ${options.inheritsFrom}`] : []),
    `  nodes_dir: ${nodesDir}`,
    "storage:",
    `  canonical_ref: ${canonicalRef}`,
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

interface NodeMarkdownOptions {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly type?: string;
  readonly status?: string;
  readonly owners?: readonly string[];
  readonly links?: Readonly<Record<string, readonly string[]>>;
}

function nodeMarkdown(options: NodeMarkdownOptions): string {
  const owners = options.owners ?? ["john"];
  const lines = [
    "---",
    `id: ${options.id}`,
    `type: ${options.type ?? "decision"}`,
    `status: ${options.status ?? "active-truth"}`,
    `owners: [${owners.join(", ")}]`,
    "scopes:",
    "  - domain:test",
    ...(options.links !== undefined
      ? [
          "links:",
          ...Object.entries(options.links).flatMap(([verb, targets]) => [
            `  ${verb}:`,
            ...targets.map((target) => `    - ${target}`),
          ]),
        ]
      : []),
    "---",
    "",
    `# ${options.title}`,
    "",
    options.body,
    "",
  ];
  return lines.join("\n");
}

interface SeedRepoOptions {
  readonly workspaceId?: string;
  readonly inheritsFrom?: string;
  readonly nodesDir?: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly manifest?: boolean;
}

function seedRepo(
  t: TestContext,
  options: SeedRepoOptions = {},
): { readonly dir: string; readonly commitSha: string } {
  const dir = makeTempRoot(t);
  initRepo(dir);
  if (options.manifest !== false) {
    writeRepoFile(
      dir,
      ".wikiwiz/config.yaml",
      manifestYaml({
        ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
        ...(options.inheritsFrom !== undefined ? { inheritsFrom: options.inheritsFrom } : {}),
        ...(options.nodesDir !== undefined ? { nodesDir: options.nodesDir } : {}),
      }),
    );
  }
  for (const [relativePath, contents] of Object.entries(options.files ?? {})) {
    writeRepoFile(dir, relativePath, contents);
  }
  const commitSha = commitRepo(dir, "fixture seed");
  return { dir, commitSha };
}

function findNode(snapshot: VaultSnapshot, id: string): WikiNode {
  const node = snapshot.nodes.find((candidate) => candidate.id === id);
  assert.ok(
    node !== undefined,
    `expected node "${id}" in snapshot [${snapshot.nodes.map((candidate) => candidate.id).join(", ")}]`,
  );
  return node;
}

function codes(diagnostics: readonly NodeDiagnostic[]): readonly string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

function errorDiagnostics(diagnostics: readonly NodeDiagnostic[]): readonly NodeDiagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.severity === "error");
}

function assertVaultReadError(action: () => unknown, expectedCode: VaultReadErrorCode): VaultReadError {
  let captured: VaultReadError | null = null;
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof VaultReadError, `expected VaultReadError, got ${String(error)}`);
    assert.equal(error.code, expectedCode);
    captured = error;
    return true;
  });
  assert.ok(captured !== null);
  return captured;
}

describe("GitRefVaultReadProvider — git-ref vs worktree", () => {
  it("is immune to working-tree drift in git-ref mode while worktree mode sees it (D001)", (t) => {
    const dir = makeTempRoot(t);
    initRepo(dir);
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "drift-ws" }));
    const committedMarkdown = nodeMarkdown({
      id: "x",
      title: "X Decision",
      body: "Committed canonical body.",
    });
    writeRepoFile(dir, "wiki/decisions/x.md", committedMarkdown);
    const commitSha = commitRepo(dir, "commit v1");

    // Drift the working tree WITHOUT committing: canonical reads must ignore this.
    const driftedMarkdown = nodeMarkdown({
      id: "x",
      title: "X Decision",
      body: "Drifted working-tree body.",
    });
    writeRepoFile(dir, "wiki/decisions/x.md", driftedMarkdown);

    const provider = createVaultReadProvider();
    const gitSnapshot = provider.readSnapshot({ workspaceRoot: dir });
    assert.equal(gitSnapshot.sourceRef, "refs/heads/main");
    assert.equal(gitSnapshot.commitSha, commitSha);
    assert.equal(gitSnapshot.manifest.workspace.id, "drift-ws");
    const gitNode = findNode(gitSnapshot, "x");
    assert.match(gitNode.body, /Committed canonical body\./);
    assert.doesNotMatch(gitNode.body, /Drifted working-tree body\./);
    assert.equal(gitNode.rawMarkdown, committedMarkdown);
    assert.equal(gitNode.provenance.commitSha, commitSha);
    assert.equal(gitNode.provenance.sourceRef, "refs/heads/main");
    assert.match(gitNode.provenance.blobSha ?? "", OID_PATTERN);
    assert.equal(gitNode.provenance.contentSha256, computeContentSha256(committedMarkdown));
    assert.deepEqual(errorDiagnostics(gitSnapshot.diagnostics), []);

    const worktreeSnapshot = provider.readSnapshot({ workspaceRoot: dir, mode: "worktree" });
    assert.equal(worktreeSnapshot.sourceRef, "worktree");
    assert.equal(worktreeSnapshot.commitSha, null);
    const worktreeNode = findNode(worktreeSnapshot, "x");
    assert.match(worktreeNode.body, /Drifted working-tree body\./);
    assert.equal(worktreeNode.rawMarkdown, driftedMarkdown);
    assert.equal(worktreeNode.provenance.commitSha, null);
    assert.equal(worktreeNode.provenance.blobSha, null);
    assert.equal(worktreeNode.provenance.sourceRef, "worktree");
  });

  it("honors an explicit gitRef override (second branch) over the canonical ref", (t) => {
    const dir = makeTempRoot(t);
    initRepo(dir);
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "override-ws" }));
    writeRepoFile(
      dir,
      "wiki/decisions/x.md",
      nodeMarkdown({ id: "x", title: "X", body: "Version one." }),
    );
    const firstCommitSha = commitRepo(dir, "version one");
    git(dir, ["branch", "release", firstCommitSha]);

    writeRepoFile(
      dir,
      "wiki/decisions/x.md",
      nodeMarkdown({ id: "x", title: "X", body: "Version two." }),
    );
    const secondCommitSha = commitRepo(dir, "version two");

    const provider = createVaultReadProvider();
    const releaseSnapshot = provider.readSnapshot({
      workspaceRoot: dir,
      gitRef: "refs/heads/release",
    });
    assert.equal(releaseSnapshot.sourceRef, "refs/heads/release");
    assert.equal(releaseSnapshot.commitSha, firstCommitSha);
    assert.match(findNode(releaseSnapshot, "x").body, /Version one\./);

    const canonicalSnapshot = provider.readSnapshot({ workspaceRoot: dir });
    assert.equal(canonicalSnapshot.sourceRef, "refs/heads/main");
    assert.equal(canonicalSnapshot.commitSha, secondCommitSha);
    assert.match(findNode(canonicalSnapshot, "x").body, /Version two\./);

    // Raw commit OID refs work too and are reported verbatim as `sourceRef`.
    const shaSnapshot = provider.readSnapshot({ workspaceRoot: dir, gitRef: firstCommitSha });
    assert.equal(shaSnapshot.sourceRef, firstCommitSha);
    assert.equal(shaSnapshot.commitSha, firstCommitSha);
    assert.match(findNode(shaSnapshot, "x").body, /Version one\./);
  });

  it("throws MISSING_MANIFEST and reports ok:false when the manifest is absent", (t) => {
    const { dir } = seedRepo(t, {
      manifest: false,
      files: { "README.md": "# no manifest here\n" },
    });
    const provider = new GitRefVaultReadProvider();

    const thrown = assertVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir }),
      "MISSING_MANIFEST",
    );
    assert.equal(thrown.ref, "refs/heads/main");
    assert.ok(thrown.diagnostics.some((diagnostic) => diagnostic.code === "MISSING_MANIFEST"));

    assertVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir, mode: "worktree" }),
      "MISSING_MANIFEST",
    );

    const report = provider.verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    assert.equal(report.sourceRef, "refs/heads/main");
    assert.equal(report.commitSha, null);
    assert.equal(report.nodeCount, 0);
    assert.equal(report.inheritedNodeCount, 0);
    assert.equal(report.workspaceId, path.basename(dir));
    assert.ok(report.diagnostics.length > 0);
    assert.ok(
      report.diagnostics.some(
        (diagnostic) => diagnostic.code === "MISSING_MANIFEST" && diagnostic.severity === "error",
      ),
      `expected MISSING_MANIFEST diagnostic, got ${codes(report.diagnostics).join(",")}`,
    );
  });

  it("throws INVALID_MANIFEST and reports ok:false when the manifest schema is invalid", (t) => {
    const dir = makeTempRoot(t);
    initRepo(dir);
    // Valid YAML, missing every required schema field.
    writeRepoFile(dir, ".wikiwiz/config.yaml", "schema_version: 0.1.0\n");
    const commitSha = commitRepo(dir, "invalid manifest");
    const provider = new GitRefVaultReadProvider();

    const thrown = assertVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir }),
      "INVALID_MANIFEST",
    );
    assert.ok(thrown.diagnostics.some((diagnostic) => diagnostic.code === "INVALID_MANIFEST"));

    assertVaultReadError(
      () => provider.readSnapshot({ workspaceRoot: dir, mode: "worktree" }),
      "INVALID_MANIFEST",
    );

    const report = provider.verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    assert.ok(
      report.diagnostics.some(
        (diagnostic) => diagnostic.code === "INVALID_MANIFEST" && diagnostic.severity === "error",
      ),
      `expected INVALID_MANIFEST diagnostic, got ${codes(report.diagnostics).join(",")}`,
    );
    // The manifest read failed, but the ref still resolved; the report carries no commit.
    assert.equal(report.commitSha, null);
    assert.ok(OID_PATTERN.test(commitSha));
  });

  it("reports MISSING_WIKI_DIR (no throw) and zero nodes when the nodes dir is absent", (t) => {
    const { dir, commitSha } = seedRepo(t, { workspaceId: "empty-ws", files: {} });

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });

    assert.equal(snapshot.commitSha, commitSha);
    assert.equal(snapshot.nodes.length, 0);
    assert.ok(
      snapshot.diagnostics.some(
        (diagnostic) => diagnostic.code === "MISSING_WIKI_DIR" && diagnostic.severity === "error",
      ),
      `expected MISSING_WIKI_DIR diagnostic, got ${codes(snapshot.diagnostics).join(",")}`,
    );

    const worktreeSnapshot = readVaultSnapshot({ workspaceRoot: dir, mode: "worktree" });
    assert.equal(worktreeSnapshot.nodes.length, 0);
    assert.ok(
      worktreeSnapshot.diagnostics.some(
        (diagnostic) => diagnostic.code === "MISSING_WIKI_DIR" && diagnostic.severity === "error",
      ),
      `expected worktree MISSING_WIKI_DIR, got ${codes(worktreeSnapshot.diagnostics).join(",")}`,
    );

    const report = createVaultReadProvider().verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    assert.equal(report.nodeCount, 0);
    assert.ok(report.diagnostics.some((diagnostic) => diagnostic.code === "MISSING_WIKI_DIR"));
  });

  it("keeps the first file on duplicate node IDs and reports DUPLICATE_NODE_ID", (t) => {
    const { dir } = seedRepo(t, {
      workspaceId: "dup-ws",
      files: {
        "wiki/a/dup.md": nodeMarkdown({ id: "dup", title: "Dup A", body: "first file wins" }),
        "wiki/b/dup.md": nodeMarkdown({ id: "dup", title: "Dup B", body: "second file loses" }),
        "wiki/c/unique.md": nodeMarkdown({ id: "unique", title: "Unique", body: "unique body" }),
      },
    });

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });

    assert.equal(snapshot.nodes.length, 2);
    const duplicates = snapshot.nodes.filter((node) => node.id === "dup");
    assert.equal(duplicates.length, 1);
    const first = duplicates[0];
    assert.ok(first !== undefined);
    assert.equal(first.provenance.relativePath, "wiki/a/dup.md");
    assert.match(first.body, /first file wins/);

    const duplicateDiagnostics = snapshot.diagnostics.filter(
      (diagnostic) => diagnostic.code === "DUPLICATE_NODE_ID",
    );
    assert.equal(duplicateDiagnostics.length, 1);
    const duplicateDiagnostic = duplicateDiagnostics[0];
    assert.ok(duplicateDiagnostic !== undefined);
    assert.equal(duplicateDiagnostic.severity, "error");
    assert.equal(duplicateDiagnostic.nodeId, "dup");
    assert.equal(duplicateDiagnostic.relativePath, "wiki/b/dup.md");

    const report = createVaultReadProvider().verifyGraph({ workspaceRoot: dir });
    assert.equal(report.ok, false);
    assert.ok(report.diagnostics.some((diagnostic) => diagnostic.code === "DUPLICATE_NODE_ID"));
  });

  it("propagates node parse diagnostics (missing frontmatter / missing id) into the snapshot", (t) => {
    const { dir } = seedRepo(t, {
      workspaceId: "parse-ws",
      files: {
        "wiki/notes/valid.md": nodeMarkdown({ id: "valid", title: "Valid", body: "valid body" }),
        "wiki/notes/no-frontmatter.md": "# Heading Only\n\nNo frontmatter block here.\n",
        "wiki/notes/missing-id.md": [
          "---",
          "type: note",
          "status: exploratory",
          "owners: [john]",
          "scopes:",
          "  - domain:test",
          "---",
          "",
          "# Missing Id",
          "",
          "frontmatter without id",
          "",
        ].join("\n"),
      },
    });

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });

    assert.deepEqual(
      snapshot.nodes.map((node) => node.id),
      ["valid"],
    );
    const missingFrontmatter = snapshot.diagnostics.filter(
      (diagnostic) => diagnostic.code === "MISSING_FRONTMATTER",
    );
    assert.ok(
      missingFrontmatter.length > 0,
      `expected MISSING_FRONTMATTER, got ${codes(snapshot.diagnostics).join(",")}`,
    );
    assert.equal(missingFrontmatter[0]?.severity, "error");
    assert.equal(missingFrontmatter[0]?.relativePath, "wiki/notes/no-frontmatter.md");

    const missingId = snapshot.diagnostics.filter(
      (diagnostic) => diagnostic.code === "MISSING_NODE_ID",
    );
    assert.ok(
      missingId.length > 0,
      `expected MISSING_NODE_ID, got ${codes(snapshot.diagnostics).join(",")}`,
    );
    assert.equal(missingId[0]?.relativePath, "wiki/notes/missing-id.md");
    assert.ok(errorDiagnostics(snapshot.diagnostics).length > 0);
  });
});

describe("GitRefVaultReadProvider — layered parent inheritance", () => {
  function seedFederatedVault(t: TestContext): {
    readonly root: string;
    readonly childDir: string;
    readonly parentDir: string;
    readonly parentCommitSha: string;
  } {
    const root = makeTempRoot(t);
    const parentDir = path.join(root, "parent");
    const childDir = path.join(root, "child");

    initRepo(parentDir);
    writeRepoFile(
      parentDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "parent-ws", role: "org-root" }),
    );
    writeRepoFile(
      parentDir,
      "wiki/decisions/parent-only.md",
      nodeMarkdown({ id: "parent-only", title: "Parent Only", body: "org-root body" }),
    );
    writeRepoFile(
      parentDir,
      "wiki/decisions/shared-node.md",
      nodeMarkdown({ id: "shared-node", title: "Parent Shared", body: "parent shared body" }),
    );
    const parentCommitSha = commitRepo(parentDir, "parent vault");

    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "child-ws", inheritsFrom: "../parent" }),
    );
    writeRepoFile(
      childDir,
      "wiki/decisions/local-node.md",
      nodeMarkdown({ id: "local-node", title: "Local Node", body: "local body" }),
    );
    writeRepoFile(
      childDir,
      "wiki/decisions/shared-node.md",
      nodeMarkdown({ id: "shared-node", title: "Local Shared", body: "local shared body" }),
    );
    commitRepo(childDir, "child vault");

    return { root, childDir, parentDir, parentCommitSha };
  }

  it("merges org-root parent nodes, lets local IDs win, and warns exactly once", (t) => {
    const { childDir, parentCommitSha } = seedFederatedVault(t);
    const provider = createVaultReadProvider();

    const snapshot = provider.readSnapshot({ workspaceRoot: childDir });

    assert.equal(snapshot.inheritedCommitSha, parentCommitSha);
    assert.deepEqual(
      snapshot.nodes.map((node) => node.id),
      ["local-node", "parent-only", "shared-node"],
    );

    const local = findNode(snapshot, "shared-node");
    assert.equal(local.provenance.inherited, false);
    assert.equal(local.provenance.workspaceId, "child-ws");
    assert.equal(local.provenance.vaultRole, "product-workspace");
    assert.match(local.body, /local shared body/);

    const inherited = findNode(snapshot, "parent-only");
    assert.equal(inherited.provenance.inherited, true);
    assert.equal(inherited.provenance.vaultRole, "org-root");
    assert.equal(inherited.provenance.workspaceId, "parent-ws");
    assert.equal(inherited.provenance.commitSha, parentCommitSha);
    assert.equal(inherited.provenance.sourceRef, "refs/heads/main");
    assert.match(inherited.provenance.blobSha ?? "", OID_PATTERN);
    assert.equal(
      inherited.provenance.contentSha256,
      computeContentSha256(findNode(snapshot, "parent-only").rawMarkdown),
    );

    const shadowDiagnostics = snapshot.diagnostics.filter(
      (diagnostic) => diagnostic.code === "SHADOWED_INHERITED_NODE",
    );
    assert.equal(shadowDiagnostics.length, 1);
    const shadowDiagnostic = shadowDiagnostics[0];
    assert.ok(shadowDiagnostic !== undefined);
    assert.equal(shadowDiagnostic.severity, "warning");
    assert.equal(shadowDiagnostic.nodeId, "shared-node");
    assert.equal(shadowDiagnostic.relativePath, "wiki/decisions/shared-node.md");
    assert.match(shadowDiagnostic.message, /shadowed by local node/);
    assert.deepEqual(errorDiagnostics(snapshot.diagnostics), []);

    const report = provider.verifyGraph({ workspaceRoot: childDir });
    assert.equal(report.ok, true);
    assert.equal(report.nodeCount, 3);
    assert.equal(report.inheritedNodeCount, 1);

    // `includeInherited: false` skips the parent vault entirely.
    const localOnly = provider.readSnapshot({ workspaceRoot: childDir, includeInherited: false });
    assert.deepEqual(
      localOnly.nodes.map((node) => node.id),
      ["local-node", "shared-node"],
    );
    assert.equal(localOnly.inheritedCommitSha, null);
    assert.equal(
      localOnly.diagnostics.filter((diagnostic) => diagnostic.code === "SHADOWED_INHERITED_NODE")
        .length,
      0,
    );

    // Worktree mode reads the parent from disk: inherited nodes carry null commit/blob.
    const worktreeSnapshot = provider.readSnapshot({ workspaceRoot: childDir, mode: "worktree" });
    const worktreeInherited = findNode(worktreeSnapshot, "parent-only");
    assert.equal(worktreeInherited.provenance.inherited, true);
    assert.equal(worktreeInherited.provenance.vaultRole, "org-root");
    assert.equal(worktreeInherited.provenance.workspaceId, "parent-ws");
    assert.equal(worktreeInherited.provenance.commitSha, null);
    assert.equal(worktreeInherited.provenance.blobSha, null);
    assert.equal(worktreeInherited.provenance.sourceRef, "worktree");
    assert.equal(worktreeSnapshot.inheritedCommitSha, null);
    assert.equal(
      worktreeSnapshot.diagnostics.filter(
        (diagnostic) => diagnostic.code === "SHADOWED_INHERITED_NODE",
      ).length,
      1,
    );
  });

  it("yields zero inherited nodes with no diagnostic when the parent path is absent", (t) => {
    const root = makeTempRoot(t);
    const childDir = path.join(root, "child");
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "orphan-ws", inheritsFrom: "../missing-parent" }),
    );
    writeRepoFile(
      childDir,
      "wiki/decisions/only.md",
      nodeMarkdown({ id: "only", title: "Only", body: "local only" }),
    );
    commitRepo(childDir, "orphan child");

    assert.equal(fs.existsSync(path.join(root, "missing-parent")), false);

    const snapshot = createVaultReadProvider().readSnapshot({ workspaceRoot: childDir });

    assert.deepEqual(
      snapshot.nodes.map((node) => node.id),
      ["only"],
    );
    assert.equal(snapshot.inheritedCommitSha, null);
    assert.deepEqual(
      snapshot.diagnostics.filter(
        (diagnostic) =>
          diagnostic.code === "SHADOWED_INHERITED_NODE" ||
          diagnostic.code === "MISSING_WIKI_DIR",
      ),
      [],
    );
    const report = createVaultReadProvider().verifyGraph({ workspaceRoot: childDir });
    assert.equal(report.ok, true);
    assert.equal(report.inheritedNodeCount, 0);
  });

  it("fails loudly with NOT_A_GIT_REPO when an existing parent is not a Git repository", (t) => {
    const root = makeTempRoot(t);
    const childDir = path.join(root, "child");
    fs.mkdirSync(path.join(root, "nonrepo"), { recursive: true });
    initRepo(childDir);
    writeRepoFile(
      childDir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "loud-ws", inheritsFrom: "../nonrepo" }),
    );
    writeRepoFile(
      childDir,
      "wiki/decisions/only.md",
      nodeMarkdown({ id: "only", title: "Only", body: "local only" }),
    );
    commitRepo(childDir, "loud child");

    const provider = new GitRefVaultReadProvider();
    assertVaultReadError(() => provider.readSnapshot({ workspaceRoot: childDir }), "NOT_A_GIT_REPO");

    const report = provider.verifyGraph({ workspaceRoot: childDir });
    assert.equal(report.ok, false);
    assert.equal(report.nodeCount, 0);
    assert.ok(report.diagnostics.length > 0);
    assert.ok(
      report.diagnostics.some((diagnostic) => diagnostic.message.includes("NOT_A_GIT_REPO")),
      `expected NOT_A_GIT_REPO in diagnostics, got ${codes(report.diagnostics).join(",")}`,
    );
  });
});

describe("GitRefVaultReadProvider — Cut 1 golden fixtures", () => {
  it("reads every CUT1 fixture node from Git and verifies the fixture graph subset", (t) => {
    const dir = makeTempRoot(t);
    initRepo(dir);
    writeRepoFile(
      dir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: CUT1_FIXTURE_MANIFEST.workspace.id, nodesDir: "wiki" }),
    );
    for (const fixtureNode of CUT1_FIXTURE_NODES) {
      writeRepoFile(dir, fixtureNode.provenance.relativePath, fixtureNode.rawMarkdown);
    }
    const commitSha = commitRepo(dir, "CUT1 fixture nodes");

    const provider = createVaultReadProvider();
    const snapshot = provider.readSnapshot({ workspaceRoot: dir });

    assert.equal(snapshot.sourceRef, "refs/heads/main");
    assert.equal(snapshot.commitSha, commitSha);
    assert.equal(snapshot.inheritedCommitSha, null);
    assert.equal(snapshot.nodes.length, CUT1_FIXTURE_NODES.length);

    for (const fixtureNode of CUT1_FIXTURE_NODES) {
      const node = findNode(snapshot, fixtureNode.id);
      const { provenance: fixtureProvenance, ...fixtureFields } = fixtureNode;
      const { provenance: nodeProvenance, ...nodeFields } = node;
      assert.deepEqual(nodeFields, fixtureFields, `non-provenance fields for "${fixtureNode.id}"`);
      assert.equal(nodeProvenance.commitSha, commitSha);
      assert.match(nodeProvenance.blobSha ?? "", OID_PATTERN);
      assert.equal(nodeProvenance.relativePath, fixtureProvenance.relativePath);
      assert.equal(nodeProvenance.contentSha256, computeContentSha256(fixtureNode.rawMarkdown));
      // The temp vault writes every fixture node as a local file, so provenance is local.
      assert.equal(nodeProvenance.inherited, false);
      assert.equal(nodeProvenance.vaultRole, "product-workspace");
      assert.equal(nodeProvenance.workspaceId, CUT1_FIXTURE_MANIFEST.workspace.id);
    }

    const expectedTypedEdgeCount = CUT1_FIXTURE_NODES.reduce((nodeSum, node) => {
      const edgeCount = Object.values(node.links).reduce(
        (edgeSum, targets) => edgeSum + (targets?.length ?? 0),
        0,
      );
      return nodeSum + edgeCount;
    }, 0);
    const expectedWikilinkCount = CUT1_FIXTURE_NODES.reduce(
      (sum, node) => sum + node.wikilinks.length,
      0,
    );

    const report = verifyVaultGraph({ workspaceRoot: dir });
    assert.equal(
      report.ok,
      true,
      `unexpected diagnostics: ${report.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`,
    );
    assert.equal(report.nodeCount, CUT1_FIXTURE_NODES.length);
    assert.equal(report.inheritedNodeCount, 0);
    assert.equal(report.typedEdgeCount, expectedTypedEdgeCount);
    assert.equal(report.wikilinkCount, expectedWikilinkCount);
  });
});

describe("GitRefVaultReadProvider — live repository dogfood", { skip: DOGFOOD_ROOT === null ? "private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)" : false }, () => {
  it("reads this checkout's refs/heads/main with blob provenance and verifies cleanly", () => {
    const provider = createVaultReadProvider();
    const snapshot = provider.readSnapshot({ workspaceRoot: REPO_ROOT });

    assert.equal(snapshot.workspaceRoot, REPO_ROOT);
    assert.equal(snapshot.sourceRef, "refs/heads/main");
    assert.equal(snapshot.manifest.workspace.id, "wikiwiz");
    assert.match(snapshot.commitSha ?? "", OID_PATTERN);
    // This repository's manifest does not configure an inherited parent vault.
    assert.equal(snapshot.inheritedCommitSha, null);
    assert.equal(
      snapshot.nodes.filter((node) => node.provenance.inherited).length,
      0,
    );

    const seenIds = new Set<string>();
    for (const node of snapshot.nodes) {
      assert.equal(seenIds.has(node.id), false, `duplicate node id "${node.id}"`);
      seenIds.add(node.id);
      assert.equal(node.id, path.posix.basename(node.provenance.relativePath, ".md"));
      assert.equal(node.provenance.commitSha, snapshot.commitSha);
      assert.match(node.provenance.blobSha ?? "", OID_PATTERN);
      assert.match(node.provenance.contentSha256, CONTENT_SHA_PATTERN);
      assert.equal(node.provenance.contentSha256, computeContentSha256(node.rawMarkdown));
      assert.equal(node.provenance.sourceRef, "refs/heads/main");
      assert.equal(node.provenance.workspaceId, "wikiwiz");
      assert.equal(node.provenance.vaultRole, "product-workspace");
    }
    assert.deepEqual(errorDiagnostics(snapshot.diagnostics), []);

    const expectedNodeCount = git(REPO_ROOT, [
      "ls-tree",
      "-r",
      "--name-only",
      "refs/heads/main",
      "--",
      "wiki",
    ])
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && line.endsWith(".md")).length;
    assert.ok(expectedNodeCount > 0);
    assert.equal(snapshot.nodes.length, expectedNodeCount);

    const report = verifyVaultGraph({ workspaceRoot: REPO_ROOT });
    assert.equal(
      report.ok,
      true,
      `unexpected diagnostics: ${report.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`,
    );
    assert.equal(report.nodeCount, expectedNodeCount);
    assert.equal(report.inheritedNodeCount, 0);
    assert.equal(report.sourceRef, "refs/heads/main");
    assert.equal(report.commitSha, snapshot.commitSha);
    assert.equal(report.workspaceId, "wikiwiz");
  });
});

// ---------------------------------------------------------------------------
// Canonical primary-vault resolution (`D008`, `WOS-52`)
// ---------------------------------------------------------------------------

/** `true` when `node`'s Markdown body contains `fragment` (title heading included). */
function bodyHas(node: WikiNode, fragment: string): boolean {
  return node.body.includes(fragment);
}

function addLinkedWorktree(primaryDir: string, t: TestContext): string {
  const linked = path.join(makeTempRoot(t), "linked");
  git(primaryDir, ["worktree", "add", "-q", linked, "-b", "feature"]);
  return linked;
}

describe("resolveCanonicalVaultRoot — canonical primary-vault resolution (`D008`)", () => {
  it("climbs to the nearest vault root, realpaths it, and returns null outside a vault", (t) => {
    const { dir } = seedRepo(t, {
      workspaceId: "climb-ws",
      files: { "wiki/a.md": nodeMarkdown({ id: "a", title: "A", body: "a" }) },
    });
    const nested = path.join(dir, "wiki", "deep", "deeper");
    fs.mkdirSync(nested, { recursive: true });

    assert.equal(resolveCanonicalVaultRoot(nested), fs.realpathSync(dir));
    assert.equal(resolveCanonicalVaultRoot(dir), fs.realpathSync(dir));
    assert.equal(resolveCanonicalVaultRoot(""), null);
    assert.equal(resolveCanonicalVaultRoot("   "), null);
    assert.equal(resolveCanonicalVaultRoot(makeTempRoot(t)), null);
    // The climb budget is honored.
    assert.equal(resolveCanonicalVaultRoot(nested, { maxAncestorDepth: 0 }), null);
  });

  it("unifies a linked git worktree onto the primary repository root when workspace ids match", (t) => {
    const { dir: primary } = seedRepo(t, {
      workspaceId: "linked-ws",
      files: { "wiki/a.md": nodeMarkdown({ id: "a", title: "A", body: "a" }) },
    });
    const linked = addLinkedWorktree(primary, t);
    // Sanity: a linked worktree carries a `.git` *file*, not a directory.
    assert.ok(fs.statSync(path.join(linked, ".git")).isFile());

    assert.equal(resolveCanonicalVaultRoot(linked), fs.realpathSync(primary));
    assert.equal(resolveCanonicalVaultRoot(path.join(linked, "wiki")), fs.realpathSync(primary));
    // The provider exposes the same resolver hook for Host runtimes (`WOS-55`).
    const provider = new GitRefVaultReadProvider();
    assert.equal(provider.resolveCanonicalVaultRoot(linked), fs.realpathSync(primary));
    assert.equal(provider.resolveCanonicalVaultRoot(primary), fs.realpathSync(primary));
  });

  it("keeps the linked worktree root when the primary declares a different workspace id", (t) => {
    const { dir: primary } = seedRepo(t, {
      workspaceId: "primary-ws",
      files: { "wiki/a.md": nodeMarkdown({ id: "a", title: "A", body: "a" }) },
    });
    const linked = addLinkedWorktree(primary, t);
    // The worktree's own (uncommitted) manifest names a different workspace.
    writeRepoFile(linked, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "child-ws" }));

    assert.equal(resolveCanonicalVaultRoot(linked), fs.realpathSync(linked));
  });

  it("keeps the linked worktree root when the primary has no vault manifest", (t) => {
    const { dir: primary } = seedRepo(t, {
      workspaceId: "no-primary-manifest-ws",
      files: { "wiki/a.md": nodeMarkdown({ id: "a", title: "A", body: "a" }) },
    });
    const linked = addLinkedWorktree(primary, t);
    fs.rmSync(path.join(primary, ".wikiwiz", "config.yaml"));

    assert.equal(resolveCanonicalVaultRoot(linked), fs.realpathSync(linked));
  });
});

// ---------------------------------------------------------------------------
// Branch-agnostic Git ref fallback (`D008`, `WOS-52`)
// ---------------------------------------------------------------------------

describe("GitRefVaultReadProvider — branch-agnostic ref fallback (`D008`)", () => {
  it("reads a master-only repository implicitly while leaving the manifest pin untouched", (t) => {
    const dir = makeTempRoot(t);
    execFileSync("git", ["init", "-q", "-b", "master", dir], { encoding: "utf8" });
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "master-ws" }));
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "master body" }));
    const commitSha = commitRepo(dir, "seed master");

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.equal(snapshot.sourceRef, "refs/heads/master");
    assert.equal(snapshot.commitSha, commitSha);
    // The manifest still *pins* `refs/heads/main`; the implicit fallback must not rewrite it.
    assert.equal(snapshot.manifest.storage.canonicalRef, "refs/heads/main");
    assert.equal(findNode(snapshot, "a").provenance.sourceRef, "refs/heads/master");
    assert.ok(bodyHas(findNode(snapshot, "a"), "master body"));
    assert.deepEqual(codes(snapshot.diagnostics), []);
  });

  it("falls back to HEAD for a detached repository with no main/master branch", (t) => {
    const { dir, commitSha } = seedRepo(t, {
      workspaceId: "head-ws",
      files: { "wiki/a.md": nodeMarkdown({ id: "a", title: "A", body: "detached body" }) },
    });
    git(dir, ["checkout", "-q", "--detach", "HEAD"]);
    git(dir, ["branch", "-D", "main"]);

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.equal(snapshot.sourceRef, "HEAD");
    assert.equal(snapshot.commitSha, commitSha);
    assert.ok(bodyHas(findNode(snapshot, "a"), "detached body"));
    assert.deepEqual(codes(snapshot.diagnostics), []);
  });

  it("reads a freshly initialized 0-commit vault from the working tree", (t) => {
    const dir = makeTempRoot(t);
    initRepo(dir); // no commit exists yet
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "unborn-ws" }));
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "unborn body" }));

    const snapshot = readVaultSnapshot({ workspaceRoot: dir });
    assert.equal(snapshot.sourceRef, "worktree");
    assert.equal(snapshot.commitSha, null);
    const node = findNode(snapshot, "a");
    assert.ok(bodyHas(node, "unborn body"));
    assert.equal(node.provenance.sourceRef, "worktree");
    assert.equal(node.provenance.commitSha, null);
    assert.equal(node.provenance.blobSha, null);
    assert.deepEqual(codes(snapshot.diagnostics), []);

    const report = verifyVaultGraph({ workspaceRoot: dir });
    assert.equal(report.ok, true);
    assert.equal(report.sourceRef, "worktree");
    assert.equal(report.commitSha, null);
  });

  it("never falls back for an explicit caller-pinned ref", (t) => {
    const dir = makeTempRoot(t);
    execFileSync("git", ["init", "-q", "-b", "master", dir], { encoding: "utf8" });
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "explicit-ws" }));
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a" }));
    commitRepo(dir, "seed master");

    // The fallback chain would reach `master`, but an explicit bogus ref must stay loud.
    assertVaultReadError(
      () => readVaultSnapshot({ workspaceRoot: dir, gitRef: "refs/heads/does-not-exist" }),
      "UNRESOLVABLE_REF",
    );
    // An explicit resolvable ref is honored verbatim.
    assert.equal(
      readVaultSnapshot({ workspaceRoot: dir, gitRef: "refs/heads/master" }).sourceRef,
      "refs/heads/master",
    );
  });

  it("honors a custom fallbackRefs list and throws when no candidate resolves", (t) => {
    const dir = makeTempRoot(t);
    execFileSync("git", ["init", "-q", "-b", "release", dir], { encoding: "utf8" });
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "custom-fallback-ws" }));
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "release body" }));
    commitRepo(dir, "seed release");

    const snapshot = readVaultSnapshot({
      workspaceRoot: dir,
      fallbackRefs: ["refs/heads/release"],
    });
    assert.equal(snapshot.sourceRef, "refs/heads/release");
    assert.ok(bodyHas(findNode(snapshot, "a"), "release body"));

    assertVaultReadError(
      () => readVaultSnapshot({ workspaceRoot: dir, fallbackRefs: [] }),
      "UNRESOLVABLE_REF",
    );
  });

  it("keeps a non-default manifest pin loud even when the read used a fallback ref", (t) => {
    const dir = makeTempRoot(t);
    execFileSync("git", ["init", "-q", "-b", "master", dir], { encoding: "utf8" });
    writeRepoFile(
      dir,
      ".wikiwiz/config.yaml",
      manifestYaml({ workspaceId: "bogus-pin-ws", canonicalRef: "refs/heads/never-existed" }),
    );
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a" }));
    commitRepo(dir, "seed master");

    // Only the *default* `refs/heads/main` pin may be ignored on a fallback ref; an explicit
    // bogus pin is still a loud configuration failure (`D001`).
    assertVaultReadError(() => readVaultSnapshot({ workspaceRoot: dir }), "UNRESOLVABLE_REF");
  });
});

// ---------------------------------------------------------------------------
// Dirty-aware primary-vault overlay (`D008`, `WOS-52`)
// ---------------------------------------------------------------------------

describe("GitRefVaultReadProvider — dirty primary-vault overlay (`D008`)", () => {
  function seedOverlayRepo(t: TestContext): { readonly dir: string; readonly commitSha: string } {
    const dir = makeTempRoot(t);
    initRepo(dir);
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "overlay-ws" }));
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a v1" }));
    writeRepoFile(dir, "wiki/b.md", nodeMarkdown({ id: "b", title: "B", body: "b v1" }));
    writeRepoFile(dir, "wiki/c.md", nodeMarkdown({ id: "c", title: "C", body: "c v1" }));
    return { dir, commitSha: commitRepo(dir, "seed overlay") };
  }

  it("overlays modified/added/untracked nodes and drops deleted ones", (t) => {
    const { dir } = seedOverlayRepo(t);
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a v2" })); //  M
    writeRepoFile(dir, "wiki/d.md", nodeMarkdown({ id: "d", title: "D", body: "d new" })); // ??
    fs.rmSync(path.join(dir, "wiki", "c.md")); //  D
    writeRepoFile(dir, "wiki/e.md", nodeMarkdown({ id: "e", title: "E", body: "e staged" }));
    git(dir, ["add", "wiki/e.md"]); // A
    // Noise that the overlay must ignore: a non-Markdown file and a `.md` outside `wiki/`.
    writeRepoFile(dir, "wiki/notes.txt", "not markdown");
    writeRepoFile(dir, "outside/x.md", nodeMarkdown({ id: "outside", title: "Outside", body: "x" }));

    // Without the flag the snapshot is the pure `refs/heads/main` commit.
    const base = readVaultSnapshot({ workspaceRoot: dir });
    assert.deepEqual(base.nodes.map((node) => node.id), ["a", "b", "c"]);
    assert.ok(bodyHas(findNode(base, "a"), "a v1"));
    assert.equal(base.overlaidPaths, undefined);

    const snapshot = readVaultSnapshot({ workspaceRoot: dir, overlayDirtyPrimaryWorktree: true });
    assert.deepEqual(snapshot.nodes.map((node) => node.id), ["a", "b", "d", "e"]);
    assert.ok(bodyHas(findNode(snapshot, "a"), "a v2"));
    assert.ok(bodyHas(findNode(snapshot, "b"), "b v1"));
    assert.equal(findNode(snapshot, "a").provenance.sourceRef, "worktree");
    assert.equal(findNode(snapshot, "a").provenance.commitSha, null);
    assert.equal(findNode(snapshot, "a").provenance.blobSha, null);
    assert.equal(findNode(snapshot, "b").provenance.sourceRef, "refs/heads/main");
    assert.deepEqual(snapshot.overlaidPaths, [
      "wiki/a.md",
      "wiki/c.md",
      "wiki/d.md",
      "wiki/e.md",
    ]);
    // The snapshot as a whole is still anchored to the commit.
    assert.equal(snapshot.sourceRef, "refs/heads/main");
    assert.equal(snapshot.commitSha, base.commitSha);
  });

  it("never lets a drifted clean primary checkout shadow newer refs/heads/main blobs (D001)", (t) => {
    const dir = makeTempRoot(t);
    initRepo(dir);
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "drift-overlay-ws" }));
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a v1" }));
    const firstCommit = commitRepo(dir, "c1");
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a v2" }));
    const secondCommit = commitRepo(dir, "c2");

    // Drift the primary checkout back to c1 while refs/heads/main stays at c2; the working
    // tree is clean, so the overlay has nothing to say about `wiki/a.md`.
    git(dir, ["checkout", "-q", "--detach", firstCommit]);
    assert.equal(git(dir, ["rev-parse", "HEAD"]), firstCommit);

    const snapshot = readVaultSnapshot({ workspaceRoot: dir, overlayDirtyPrimaryWorktree: true });
    const node = findNode(snapshot, "a");
    assert.ok(bodyHas(node, "a v2"), "the newer main blob must win over the stale clean checkout");
    assert.equal(node.provenance.sourceRef, "refs/heads/main");
    assert.equal(node.provenance.commitSha, secondCommit);
    assert.deepEqual(snapshot.overlaidPaths, []);

    // A genuine local edit is still overlaid, and only that path.
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a v3 local" }));
    const edited = readVaultSnapshot({ workspaceRoot: dir, overlayDirtyPrimaryWorktree: true });
    assert.ok(bodyHas(findNode(edited, "a"), "a v3 local"));
    assert.equal(findNode(edited, "a").provenance.sourceRef, "worktree");
    assert.deepEqual(edited.overlaidPaths, ["wiki/a.md"]);
  });

  it("treats a rename as drop-source plus overlay-destination", (t) => {
    const { dir } = seedOverlayRepo(t);
    git(dir, ["mv", "wiki/b.md", "wiki/b-renamed.md"]);

    const entries = readWorktreePorcelainStatus(dir, "wiki/");
    assert.deepEqual(
      entries.map((entry) => ({
        status: entry.status,
        path: entry.path,
        originalPath: entry.originalPath,
      })),
      [{ status: "R ", path: "wiki/b-renamed.md", originalPath: "wiki/b.md" }],
    );

    const snapshot = readVaultSnapshot({ workspaceRoot: dir, overlayDirtyPrimaryWorktree: true });
    const renamed = findNode(snapshot, "b");
    assert.equal(renamed.provenance.relativePath, "wiki/b-renamed.md");
    assert.equal(renamed.provenance.sourceRef, "worktree");
    assert.deepEqual(snapshot.nodes.map((node) => node.id), ["a", "b", "c"]);
    assert.deepEqual(snapshot.overlaidPaths, ["wiki/b-renamed.md", "wiki/b.md"]);
  });

  it("overlays the canonical primary vault when the caller runs inside a linked worktree", (t) => {
    const { dir: primary } = seedOverlayRepo(t);
    const linked = addLinkedWorktree(primary, t);
    writeRepoFile(linked, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a linked dirty" }));
    writeRepoFile(primary, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a primary dirty" }));

    // No overlay: the read is the shared `refs/heads/main` commit, not either dirty tree.
    const base = readVaultSnapshot({ workspaceRoot: linked });
    assert.ok(bodyHas(findNode(base, "a"), "a v1"));
    assert.equal(base.workspaceRoot, linked);

    // With the overlay the *primary* vault's uncommitted edit wins (D008), never the linked one.
    const snapshot = readVaultSnapshot({ workspaceRoot: linked, overlayDirtyPrimaryWorktree: true });
    assert.ok(bodyHas(findNode(snapshot, "a"), "a primary dirty"));
    assert.equal(findNode(snapshot, "a").provenance.sourceRef, "worktree");
    assert.equal(snapshot.workspaceRoot, linked);
    assert.deepEqual(snapshot.overlaidPaths, ["wiki/a.md"]);
  });

  it("maps porcelain paths to vault-relative paths for a vault nested in a larger repository", (t) => {
    const repo = makeTempRoot(t);
    initRepo(repo);
    writeRepoFile(repo, "README.md", "# repo\n");
    writeRepoFile(repo, "sub/.wikiwiz/config.yaml", manifestYaml({ workspaceId: "nested-ws" }));
    writeRepoFile(repo, "sub/wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a v1" }));
    commitRepo(repo, "seed nested");
    const vaultRoot = path.join(repo, "sub");
    writeRepoFile(vaultRoot, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a v2" }));

    // Git reports repository-root-relative paths; the overlay needs vault-relative ones.
    assert.deepEqual(
      readWorktreePorcelainStatus(vaultRoot, "wiki/").map((entry) => entry.path),
      ["wiki/a.md"],
    );
  });

  it("D018: keeps committed feature-branch wiki/ changes visible when git status turns clean", (t) => {
    const dir = makeTempRoot(t);
    initRepo(dir);
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "feature-branch-ws" }));
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a on main" }));
    writeRepoFile(dir, "wiki/b.md", nodeMarkdown({ id: "b", title: "B", body: "b on main" }));
    commitRepo(dir, "seed main");

    git(dir, ["checkout", "-q", "-b", "feature/docs-update"]);
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a updated on feature" }));
    writeRepoFile(dir, "wiki/c.md", nodeMarkdown({ id: "c", title: "C", body: "c added on feature" }));
    fs.rmSync(path.join(dir, "wiki", "b.md"));
    const featureCommit = commitRepo(dir, "wiki: update on feature branch");
    assert.equal(git(dir, ["status", "--porcelain"]), "");

    // Plain canonical read without overlay stays anchored to refs/heads/main (`D001`).
    const mainOnly = readVaultSnapshot({ workspaceRoot: dir });
    assert.deepEqual(mainOnly.nodes.map((node) => node.id), ["a", "b"]);
    assert.ok(bodyHas(findNode(mainOnly, "a"), "a on main"));

    // With overlayDirtyPrimaryWorktree:true (used by HOST_TOOL_READ_MODE), active feature-branch
    // commits stay visible instead of vanishing behind refs/heads/main once git status turns clean.
    const overlaid = readVaultSnapshot({ workspaceRoot: dir, overlayDirtyPrimaryWorktree: true });
    assert.deepEqual(overlaid.nodes.map((node) => node.id), ["a", "c"]);
    assert.ok(bodyHas(findNode(overlaid, "a"), "a updated on feature"));
    assert.ok(bodyHas(findNode(overlaid, "c"), "c added on feature"));
    assert.equal(findNode(overlaid, "c").provenance.sourceRef, "refs/heads/feature/docs-update");
    assert.equal(findNode(overlaid, "c").provenance.commitSha, featureCommit);
  });

  it("D018: keeps committed wikiwiz/knowledge commits visible in wiki-branch mode", (t) => {
    const dir = makeTempRoot(t);
    initRepo(dir);
    writeRepoFile(
      dir,
      ".wikiwiz/config.yaml",
      [
        "schema_version: 0.1.0",
        "workspace:",
        "  id: wiki-branch-ws",
        "  name: Wiki Branch WS",
        "  role: product-workspace",
        "  nodes_dir: wiki",
        "storage:",
        "  canonical_ref: refs/heads/main",
        "  derived_index: .wikiwiz/index.sqlite",
        "  staging_store: .wikiwiz/staging.sqlite",
        "  telemetry_store: .wikiwiz/telemetry.sqlite",
        "  ratification_commit_mode: wiki-branch",
        "ontology:",
        "  packs:",
        "    - wizos-core-v1",
        "model_tiers:",
        "  frontier:",
        '    posture: "Frontier"',
        "  economy:",
        '    posture: "Economy"',
      ].join("\n") + "\n",
    );
    writeRepoFile(dir, "wiki/a.md", nodeMarkdown({ id: "a", title: "A", body: "a on main" }));
    const mainCommit = commitRepo(dir, "seed main");

    git(dir, ["branch", "wikiwiz/knowledge", mainCommit]);
    git(dir, ["checkout", "-q", "wikiwiz/knowledge"]);
    writeRepoFile(dir, "wiki/k.md", nodeMarkdown({ id: "k", title: "K", body: "knowledge branch node" }));
    const kbCommit = commitRepo(dir, "add k on wiki-branch");
    git(dir, ["checkout", "-q", "main"]);
    assert.equal(git(dir, ["status", "--porcelain"]), "");

    const overlaid = readVaultSnapshot({ workspaceRoot: dir, overlayDirtyPrimaryWorktree: true });
    assert.deepEqual(overlaid.nodes.map((node) => node.id), ["a", "k"]);
    assert.equal(findNode(overlaid, "k").provenance.sourceRef, "refs/heads/wikiwiz/knowledge");
    assert.equal(findNode(overlaid, "k").provenance.commitSha, kbCommit);
  });
});
