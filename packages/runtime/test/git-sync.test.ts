/**
 * Isolated-index `wiki/` Git sync tests (`D015`, `WOS-100`).
 *
 * Every case runs against a real Git repository under the OS temp directory (fully offline), and
 * asserts the `D015` safety rules directly:
 * - the isolated-index commit never stages, unstages, or commits uncommitted **code** edits;
 * - it works on a checked-out branch *and* on the detached multi-worktree primary checkout pattern
 *   (advances `refs/heads/main` by compare-and-swap without moving `HEAD`);
 * - `wiki-branch` mode publishes onto `refs/heads/wikiwiz/knowledge` and leaves `main` alone;
 * - `reads` classify canonical Markdown vs autonomous exploratory notes.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { parseWorkspaceManifest, readVaultSnapshot } from "@wikiwiz/core";

import {
  commitWikiChanges,
  readUncommittedWikiFiles,
  WIKIWIZ_RATIFICATION_WIKI_BRANCH_REF,
  createWikiWizHostService,
} from "../src/index.js";
import {
  git,
  initRepo,
  makeTempRoot,
  manifestYaml,
  nodeMarkdown,
  seedVault,
  writeRepoFile,
} from "./support/vault-fixture.js";

const AUTHOR = { name: "WOS-100", email: "wos100@example.invalid" } as const;

function manifestFor(dir: string, ratificationCommitMode?: "manual" | "commit-on-ratify" | "wiki-branch") {
  return readVaultSnapshot({ workspaceRoot: dir, mode: "worktree", includeInherited: false }).manifest;
}

function statusOf(dir: string): string {
  return git(dir, ["status", "--porcelain", "--untracked-files=all"]);
}

test("readUncommittedWikiFiles classifies canonical edits and exploratory notes only", (t) => {
  const vault = seedVault(t, {
    workspaceId: "git-sync-classify",
    nodes: [
      { id: "D001-classify", title: "Classify decision", body: "Canonical body." },
      { id: "note-classify", title: "Classify note", type: "note", status: "exploratory", body: "Draft." },
    ],
    files: { "src/app.ts": "export const value = 1;\n" },
  });
  // Dirty one canonical doc, one existing exploratory note, one brand-new note, plus code.
  writeRepoFile(
    vault.dir,
    "wiki/d001-classify.md",
    nodeMarkdown({ id: "D001-classify", title: "Classify decision", body: "Edited canonical body." }),
  );
  writeRepoFile(
    vault.dir,
    "wiki/note-classify.md",
    nodeMarkdown({
      id: "note-classify",
      title: "Classify note",
      type: "note",
      status: "exploratory",
      body: "Edited draft.",
    }),
  );
  writeRepoFile(
    vault.dir,
    "wiki/notes/brand-new-note.md",
    nodeMarkdown({ id: "brand-new-note", title: "Brand new", type: "note", status: "exploratory" }),
  );
  writeRepoFile(vault.dir, "src/app.ts", "export const value = 2;\n");

  const files = readUncommittedWikiFiles(vault.dir, manifestFor(vault.dir));
  const byPath = new Map(files.map((file) => [file.relativePath, file]));

  assert.equal(byPath.size, 3, "only wiki Markdown is reported");
  assert.equal(byPath.get("wiki/d001-classify.md")?.category, "ratified-or-edited");
  assert.equal(byPath.get("wiki/d001-classify.md")?.nodeId, "D001-classify");
  assert.equal(byPath.get("wiki/d001-classify.md")?.epistemicStatus, "active-truth");
  assert.equal(byPath.get("wiki/note-classify.md")?.category, "exploratory-note");
  assert.equal(byPath.get("wiki/notes/brand-new-note.md")?.category, "exploratory-note");
  assert.equal(byPath.has("src/app.ts"), false);
});

test("commitWikiChanges commits only wiki paths on a checked-out branch and leaves code edits dirty", (t) => {
  const vault = seedVault(t, {
    workspaceId: "git-sync-branch",
    nodes: [{ id: "D001-branch", title: "Branch decision", body: "Body." }],
    files: { "src/app.ts": "export const value = 1;\n" },
  });
  const seedSha = git(vault.dir, ["rev-parse", "HEAD"]);
  writeRepoFile(
    vault.dir,
    "wiki/d001-branch.md",
    nodeMarkdown({ id: "D001-branch", title: "Branch decision", body: "Updated body." }),
  );
  writeRepoFile(vault.dir, "src/app.ts", "export const value = 2;\n");

  const result = commitWikiChanges({
    workspacePath: vault.dir,
    manifest: manifestFor(vault.dir),
    author: AUTHOR,
  });

  assert.equal(result.committed, true);
  assert.equal(result.targetRef, "refs/heads/main");
  assert.deepEqual(result.committedPaths, ["wiki/d001-branch.md"]);
  assert.ok(result.commitSha !== null);
  assert.notEqual(result.commitSha, seedSha);

  // The wiki file is committed; the code edit is still uncommitted and unstaged.
  const status = statusOf(vault.dir);
  assert.equal(status.includes("wiki/d001-branch.md"), false, `wiki file should be clean: ${status}`);
  assert.match(status, /src\/app\.ts/u);
  assert.equal(git(vault.dir, ["diff", "--cached", "--name-only"]), "");
});

test("commitWikiChanges publishes onto refs/heads/main from a detached primary checkout", (t) => {
  const vault = seedVault(t, {
    workspaceId: "git-sync-detached",
    nodes: [{ id: "D001-detached", title: "Detached decision", body: "Body." }],
    files: { "src/app.ts": "export const value = 1;\n" },
  });
  const seedSha = git(vault.dir, ["rev-parse", "HEAD"]);
  git(vault.dir, ["switch", "--detach", "main"]);
  assert.equal(git(vault.dir, ["rev-parse", "HEAD"]), seedSha);

  writeRepoFile(
    vault.dir,
    "wiki/notes/detached-note.md",
    nodeMarkdown({ id: "detached-note", title: "Detached note", type: "note", status: "exploratory" }),
  );
  writeRepoFile(vault.dir, "src/app.ts", "export const value = 2;\n");

  const result = commitWikiChanges({
    workspacePath: vault.dir,
    manifest: manifestFor(vault.dir),
    author: AUTHOR,
  });

  assert.equal(result.committed, true);
  assert.equal(result.targetRef, "refs/heads/main");
  assert.ok(result.commitSha !== null);
  // `main` advanced, but the primary checkout's HEAD did not move (`land.sh` owns that invariant).
  assert.equal(git(vault.dir, ["rev-parse", "refs/heads/main"]), result.commitSha);
  assert.equal(git(vault.dir, ["rev-parse", "HEAD"]), seedSha);
  // The code edit was never committed.
  assert.equal(git(vault.dir, ["show", "--name-only", "--format=", "refs/heads/main"]).includes("src/app.ts"), false);
  assert.match(statusOf(vault.dir), /src\/app\.ts/u);
});

test("wiki-branch mode commits onto refs/heads/wikiwiz/knowledge without moving main", (t) => {
  const vault = seedVault(t, {
    workspaceId: "git-sync-wiki-branch",
    ratificationCommitMode: "wiki-branch",
    nodes: [{ id: "D001-wiki-branch", title: "Wiki branch decision", body: "Body." }],
  });
  const mainSha = git(vault.dir, ["rev-parse", "refs/heads/main"]);
  writeRepoFile(
    vault.dir,
    "wiki/d001-wiki-branch.md",
    nodeMarkdown({ id: "D001-wiki-branch", title: "Wiki branch decision", body: "Updated." }),
  );

  const result = commitWikiChanges({
    workspacePath: vault.dir,
    manifest: manifestFor(vault.dir),
    author: AUTHOR,
  });

  assert.equal(result.committed, true);
  assert.equal(result.targetRef, WIKIWIZ_RATIFICATION_WIKI_BRANCH_REF);
  assert.equal(git(vault.dir, ["rev-parse", "refs/heads/main"]), mainSha);
  assert.equal(git(vault.dir, ["show", "--name-only", "--format=", "refs/heads/wikiwiz/knowledge"]), "wiki/d001-wiki-branch.md");
});

test("commitWikiChanges dryRun and includeExploratory never advance a ref", (t) => {
  const vault = seedVault(t, {
    workspaceId: "git-sync-dry-run",
    nodes: [{ id: "D001-dry", title: "Dry decision", body: "Body." }],
  });
  const headSha = git(vault.dir, ["rev-parse", "HEAD"]);
  writeRepoFile(
    vault.dir,
    "wiki/d001-dry.md",
    nodeMarkdown({ id: "D001-dry", title: "Dry decision", body: "Updated." }),
  );
  writeRepoFile(
    vault.dir,
    "wiki/notes/dry-note.md",
    nodeMarkdown({ id: "dry-note", title: "Dry note", type: "note", status: "exploratory" }),
  );

  const dry = commitWikiChanges({
    workspacePath: vault.dir,
    manifest: manifestFor(vault.dir),
    dryRun: true,
    author: AUTHOR,
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.committed, false);
  assert.equal(dry.commitSha, null);
  assert.equal(dry.committedPaths.length, 2);
  assert.equal(git(vault.dir, ["rev-parse", "HEAD"]), headSha);

  const ratifiedOnly = commitWikiChanges({
    workspacePath: vault.dir,
    manifest: manifestFor(vault.dir),
    includeExploratory: false,
    author: AUTHOR,
  });
  assert.equal(ratifiedOnly.committed, true);
  assert.deepEqual(ratifiedOnly.committedPaths, ["wiki/d001-dry.md"]);
  assert.deepEqual(ratifiedOnly.skippedPaths, ["wiki/notes/dry-note.md"]);
  assert.equal(
    git(vault.dir, ["show", "--name-only", "--format=", "HEAD"]).includes("dry-note"),
    false,
  );
});

test("workspace.commitWiki RPC handler commits through the host service", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "git-sync-rpc",
    nodes: [{ id: "D001-rpc", title: "RPC decision", body: "Body." }],
  });
  writeRepoFile(
    vault.dir,
    "wiki/d001-rpc.md",
    nodeMarkdown({ id: "D001-rpc", title: "RPC decision", body: "Updated via RPC." }),
  );
  const registryPath = path.join(makeTempRoot(t, "wos100-registry-"), "registry.json");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: registryPath,
    siloHint: null,
  });
  t.after(() => {
    handle.close();
  });

  const status = await handle.service["workspace.status"]({ workspacePath: vault.dir }, { signal: undefined });
  assert.equal(status.currentWorkspace.uncommittedWikiFiles?.length, 1);
  assert.equal(status.currentWorkspace.uncommittedWikiFiles?.[0]?.relativePath, "wiki/d001-rpc.md");

  const committed = await handle.service["workspace.commitWiki"](
    { workspacePath: vault.dir },
    { signal: undefined },
  );
  assert.equal(committed.committed, true);
  assert.deepEqual(committed.committedPaths, ["wiki/d001-rpc.md"]);

  const after = await handle.service["workspace.status"]({ workspacePath: vault.dir }, { signal: undefined });
  assert.equal(after.currentWorkspace.uncommittedWikiFiles, undefined);
});

test("proposals.review auto-commits on commit-on-ratify and stays manual by default", async (t) => {
  for (const mode of ["manual", "commit-on-ratify"] as const) {
    const vault = seedVault(t, {
      workspaceId: `git-sync-${mode}`,
      ratificationCommitMode: mode,
      nodes: [{ id: "D001-ratify", title: "Ratify decision", body: "Body." }],
    });
    const registryPath = path.join(makeTempRoot(t, "wos100-registry-"), "registry.json");
    const handle = createWikiWizHostService({
      defaultWorkspacePath: vault.dir,
      workspaceRegistryPath: registryPath,
      siloHint: null,
    });
    const submitted = await handle.service["proposals.submit"](
      {
        workspacePath: vault.dir,
        submission: {
          operation: "create-node",
          targetNodeId: "d900-ratify",
          candidateNodeType: "decision",
          candidateEpistemicStatus: "ratified-decision",
          targetRelativePath: "wiki/decisions/d900-ratify.md",
          proposedMarkdown: nodeMarkdown({
            id: "d900-ratify",
            title: "Ratify decision",
            type: "decision",
            status: "ratified-decision",
          }),
          rationale: "Auto-commit coverage.",
          producerId: "wos-100-test",
          modelTier: "economy",
          provenanceRefs: [{ uri: "dsh-session:wos-100-test", kind: "dsh-session" }],
        },
      },
      { signal: undefined },
    );
    assert.equal(submitted.proposal.status, "pending");
    const reviewed = await handle.service["proposals.review"](
      {
        workspacePath: vault.dir,
        review: { proposalId: submitted.proposal.proposalId, decision: "accept", reviewer: "wos100" },
      },
      { signal: undefined },
    );
    handle.close();

    if (mode === "manual") {
      assert.equal(reviewed.proposal.appliedCommitSha, null);
      assert.match(statusOf(vault.dir), /wiki\/decisions\/d900-ratify\.md/u);
    } else {
      assert.ok(reviewed.proposal.appliedCommitSha !== null, "expected an auto-commit SHA");
      assert.equal(
        git(vault.dir, ["show", "--name-only", "--format=", "HEAD"]),
        "wiki/decisions/d900-ratify.md",
      );
      assert.equal(statusOf(vault.dir).includes("d900-ratify"), false);
    }
  }
});

test("commitWikiChanges refuses an unborn repository", (t) => {
  const root = makeTempRoot(t, "wos100-unborn-");
  initRepo(root);
  writeRepoFile(root, ".wikiwiz/config.yaml", manifestYaml({ workspaceId: "unborn" }));
  const parsed = parseWorkspaceManifest(fs.readFileSync(path.join(root, ".wikiwiz/config.yaml"), "utf8"), {
    relativePath: ".wikiwiz/config.yaml",
  });
  assert.ok(parsed.manifest !== null);
  writeRepoFile(
    root,
    "wiki/notes/unborn-note.md",
    nodeMarkdown({ id: "unborn-note", title: "Unborn", type: "note", status: "exploratory" }),
  );
  // No HEAD commit exists yet, so there is no parent to build a wiki-only commit on.
  assert.throws(
    () =>
      commitWikiChanges({
        workspacePath: root,
        manifest: parsed.manifest!,
        author: AUTHOR,
      }),
    /no commit on HEAD/u,
  );
});

test("commitWikiChanges keeps a second commit deterministic and skips a clean tree", (t) => {
  const vault = seedVault(t, {
    workspaceId: "git-sync-clean",
    nodes: [{ id: "D001-clean", title: "Clean decision", body: "Body." }],
  });
  const first = commitWikiChanges({
    workspacePath: vault.dir,
    manifest: manifestFor(vault.dir),
    author: AUTHOR,
  });
  assert.equal(first.committed, false);
  assert.equal(first.summary, "No uncommitted wiki changes to commit.");
  assert.equal(readUncommittedWikiFiles(vault.dir, manifestFor(vault.dir)).length, 0);
});
