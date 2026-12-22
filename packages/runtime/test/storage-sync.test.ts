/**
 * Offline Integration & Unit Tests for `D018` Decoupled Storage Modes, Zero-Footprint Backup,
 * Quiet Background Commits, Two-Tier Undo, and Conflict-Safe Sync (`WOS-133`).
 *
 * All tests run 100% offline against temporary directories and local bare Git remotes, isolating
 * `$WIKIWIZ_HOME` / `registryPath` so the host user's real `~/.wikiwiz` is never touched.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import test from "node:test";

import { openRecentChangesStore, openStagingStore, parseWorkspaceManifest } from "@wikiwiz/core";

import {
  commitWikiChanges,
  ensureManagedVaultGitRepo,
  inspectGitCommitSafety,
  openWorkspaceRuntime,
  QuietBackgroundCommitQueue,
  readWorkspaceRegistry,
  resolveCanonicalProjectRoot,
  resolveVaultLocation,
  WIKIWIZ_FALLBACK_AUTHOR_EMAIL,
} from "../src/index.js";
import {
  changesAskNextTime,
  changesListRecent,
  changesUndo,
  recordVaultWriteAndQueueBackgroundSync,
} from "../src/service/recent-changes.js";
import {
  connectUnifiedBackupAndMatch,
  normalizeGitRemoteUrl,
  storageConfigure,
  storageGetStatus,
  storageMoveLocation,
  storageSyncNow,
  storageSyncNowAsync,
  threeWayMergeMarkdown,
} from "../src/service/storage.js";
import { createWikiWizHostService } from "../src/service/index.js";
import { git, initRepo, makeTempRoot, nodeMarkdown, seedVault, writeRepoFile } from "./support/vault-fixture.js";

const AUTHOR = { name: "WOS-133", email: "wos133@example.invalid" } as const;
const TEAMMATE = { name: "Teammate", email: "teammate@example.invalid" } as const;

function makeIsolatedHome(t: TestContext): {
  readonly homeDir: string;
  readonly registryPath: string;
} {
  const homeDir = makeTempRoot(t, "wos133-home-");
  return {
    homeDir,
    registryPath: path.join(homeDir, "registry.json"),
  };
}

function initBareRemote(t: TestContext, prefix = "wos133-remote-"): string {
  const remoteDir = makeTempRoot(t, prefix);
  execFileSync("git", ["init", "--bare", "-q", "-b", "main", remoteDir], { encoding: "utf8" });
  return remoteDir;
}

test("managed-separate mode binds --git-common-dir across linked worktrees with zero repo pointer files", (t) => {
  const { homeDir, registryPath } = makeIsolatedHome(t);
  const projectDir = makeTempRoot(t, "wos133-code-repo-");
  initRepo(projectDir);
  writeRepoFile(projectDir, "src/index.ts", "export const hello = 'world';\n");
  git(projectDir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      projectDir,
      "-c",
      "user.name=WOS-133",
      "-c",
      "user.email=wos133@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "initial code commit",
    ],
    { encoding: "utf8" },
  );

  const linkedWorktree = path.join(makeTempRoot(t, "wos133-linked-"), "wt");
  git(projectDir, ["worktree", "add", "-q", linkedWorktree, "-b", "feature/test"]);

  const configured = storageConfigure(
    projectDir,
    { workspacePath: projectDir, mode: "managed-separate" },
    undefined,
    { registryPath, homeDir, author: AUTHOR },
  );

  assert.equal(configured.status.mode, "managed-separate");
  assert.equal(configured.status.isGitRepo, true);
  assert.ok(configured.status.vaultPath.startsWith(fs.realpathSync(homeDir)));

  // Zero pointer files inside code repo or linked worktree (`zero_code_repo_pointer_files: true`)
  assert.equal(fs.existsSync(path.join(projectDir, ".wikiwiz")), false);
  assert.equal(fs.existsSync(path.join(projectDir, "wiki")), false);
  assert.equal(git(projectDir, ["status", "--porcelain"]), "");

  // Linked worktree resolves to the exact same managed vault via `--git-common-dir`
  const primaryCanonical = resolveCanonicalProjectRoot(projectDir);
  const linkedCanonical = resolveCanonicalProjectRoot(linkedWorktree);
  assert.equal(linkedCanonical.canonicalProjectKey, primaryCanonical.canonicalProjectKey);
  const linkedStatus = storageGetStatus(linkedWorktree, { workspacePath: linkedWorktree }, undefined, {
    registryPath,
    homeDir,
  });
  assert.equal(linkedStatus.mode, "managed-separate");
  assert.equal(linkedStatus.vaultPath, configured.status.vaultPath);

  // Registry file respects isolated registryPath / homeDir
  assert.equal(fs.existsSync(registryPath), true);
  assert.equal(fs.existsSync(path.join(homeDir, "storage-bindings.json")), true);
});

test("storage.moveLocation reversibly moves in-repo <-> managed-separate preserving nodes and sidecars", (t) => {
  const { homeDir, registryPath } = makeIsolatedHome(t);
  const vault = seedVault(t, {
    workspaceId: "move-test-ws",
    nodes: [
      { id: "arch-core", title: "Core Architecture", type: "architecture", body: "Core design." },
      { id: "note-draft", title: "Draft Note", type: "note", status: "exploratory", body: "Draft." },
    ],
    files: { "src/app.ts": "export const x = 1;\n" },
  });

  // Seed an operational proposal in staging.sqlite so moveLocation preserves it
  const stagingBefore = openStagingStore(path.join(vault.dir, ".wikiwiz", "staging.sqlite"));
  stagingBefore.submitProposal({
    operation: "create-node",
    targetNodeId: "note-pending",
    candidateNodeType: "note",
    candidateEpistemicStatus: "exploratory",
    targetRelativePath: "wiki/notes/note-pending.md",
    proposedMarkdown: nodeMarkdown({
      id: "note-pending",
      title: "Pending",
      type: "note",
      status: "exploratory",
    }),
    rationale: "Preserve across move.",
    producerId: "test",
    modelTier: "economy",
    provenanceRefs: [{ uri: "dsh-session:test", kind: "dsh-session" }],
  });
  stagingBefore.close();

  // Move in-repo -> managed-separate
  const movedOut = storageMoveLocation(
    vault.dir,
    { workspacePath: vault.dir, targetMode: "managed-separate" },
    undefined,
    { registryPath, homeDir, author: AUTHOR },
  );
  assert.equal(movedOut.moved, true);
  assert.equal(movedOut.previousMode, "in-repo");
  assert.equal(movedOut.newMode, "managed-separate");
  assert.equal(movedOut.filesMovedCount, 2);
  assert.equal(fs.existsSync(path.join(vault.dir, ".wikiwiz")), false);
  assert.equal(fs.existsSync(path.join(vault.dir, "wiki")), false);
  assert.equal(fs.existsSync(path.join(movedOut.newVaultPath, "wiki", "arch-core.md")), true);

  const stagingMoved = openStagingStore(path.join(movedOut.newVaultPath, ".wikiwiz", "staging.sqlite"));
  assert.equal(stagingMoved.listProposals({ status: "pending" }).length, 1);
  stagingMoved.close();

  // Move back managed-separate -> in-repo
  const movedBack = storageMoveLocation(
    vault.dir,
    {
      workspacePath: vault.dir,
      targetMode: "in-repo",
      inRepoHistoryMode: "auto-background",
    },
    undefined,
    { registryPath, homeDir, author: AUTHOR },
  );
  assert.equal(movedBack.moved, true);
  assert.equal(movedBack.previousMode, "managed-separate");
  assert.equal(movedBack.newMode, "in-repo");
  assert.equal(movedBack.filesMovedCount, 2);
  assert.equal(movedBack.status.inRepoHistoryMode, "auto-background");
  assert.equal(fs.existsSync(path.join(vault.dir, "wiki", "arch-core.md")), true);
  assert.equal(fs.existsSync(path.join(vault.dir, ".wikiwiz", "config.yaml")), true);
  assert.equal(fs.existsSync(movedOut.newVaultPath), false);
});

test("plain folder -> git init triggers pendingGitInitChoice in in-repo mode and upgrades silently in managed-separate", (t) => {
  const { homeDir, registryPath } = makeIsolatedHome(t);

  // Case 1: in-repo plain folder later runs `git init`
  const plainInRepo = makeTempRoot(t, "wos133-plain-inrepo-");
  storageConfigure(
    plainInRepo,
    { workspacePath: plainInRepo, mode: "in-repo" },
    undefined,
    { registryPath, homeDir },
  );
  const beforeGitInit = storageGetStatus(plainInRepo, { workspacePath: plainInRepo }, undefined, {
    registryPath,
    homeDir,
  });
  assert.equal(beforeGitInit.isGitRepo, false);
  assert.equal(beforeGitInit.pendingGitInitChoice, undefined);

  initRepo(plainInRepo);
  const afterGitInit = storageGetStatus(plainInRepo, { workspacePath: plainInRepo }, undefined, {
    registryPath,
    homeDir,
  });
  assert.equal(afterGitInit.isGitRepo, true);
  assert.equal(afterGitInit.pendingGitInitChoice, true);

  const chosen = storageConfigure(
    plainInRepo,
    { workspacePath: plainInRepo, inRepoHistoryMode: "with-project" },
    undefined,
    { registryPath, homeDir },
  );
  assert.equal(chosen.status.inRepoHistoryMode, "with-project");
  assert.equal(chosen.status.pendingGitInitChoice, undefined);

  // Case 2: managed-separate plain folder later runs `git init` -> zero disruption
  const plainManaged = makeTempRoot(t, "wos133-plain-managed-");
  storageConfigure(
    plainManaged,
    { workspacePath: plainManaged, mode: "managed-separate" },
    undefined,
    { registryPath, homeDir, author: AUTHOR },
  );
  initRepo(plainManaged);
  const afterManagedGitInit = storageGetStatus(
    plainManaged,
    { workspacePath: plainManaged },
    undefined,
    { registryPath, homeDir },
  );
  assert.equal(afterManagedGitInit.isGitRepo, true);
  assert.equal(afterManagedGitInit.pendingGitInitChoice, undefined);
});

test("detached primary-checkout commitWikiChanges reconciles index cleanly for Scripts/start-session.sh and retries REF_MOVED", (t) => {
  const vault = seedVault(t, {
    workspaceId: "detached-reconcile",
    nodes: [{ id: "D001-base", title: "Base", body: "v1" }],
    files: { "src/code.ts": "export const v = 1;\n" },
  });
  const c1 = git(vault.dir, ["rev-parse", "HEAD"]);
  git(vault.dir, ["switch", "--detach", "main"]);

  // Simulate another worktree advancing refs/heads/main to c2 behind the detached checkout
  const wt = path.join(makeTempRoot(t, "wos133-wt-"), "wt");
  git(vault.dir, ["worktree", "add", "-q", wt, "-b", "landing-sim"]);
  writeRepoFile(wt, "src/code.ts", "export const v = 2;\n");
  git(wt, ["add", "-A"]);
  execFileSync(
    "git",
    ["-C", wt, "-c", "user.name=WOS", "-c", "user.email=w@e.invalid", "commit", "-q", "-m", "c2"],
    { encoding: "utf8" },
  );
  const c2 = git(wt, ["rev-parse", "HEAD"]);
  git(vault.dir, ["update-ref", "refs/heads/main", c2, c1]);

  // Write a modified and a brand-new wiki file in the detached primary checkout
  writeRepoFile(
    vault.dir,
    "wiki/d001-base.md",
    nodeMarkdown({ id: "D001-base", title: "Base", body: "v2 from primary" }),
  );
  writeRepoFile(
    vault.dir,
    "wiki/notes/new-detached.md",
    nodeMarkdown({ id: "new-detached", title: "New Detached", type: "note", status: "exploratory" }),
  );

  const manifest = parseWorkspaceManifest(
    fs.readFileSync(path.join(vault.dir, ".wikiwiz", "config.yaml"), "utf8"),
  ).manifest!;
  const res = commitWikiChanges({
    workspacePath: vault.dir,
    manifest,
    author: AUTHOR,
  });
  assert.equal(res.committed, true);
  // Detached HEAD stayed at c1 while refs/heads/main advanced to res.commitSha
  assert.equal(git(vault.dir, ["rev-parse", "HEAD"]), c1);
  assert.equal(git(vault.dir, ["rev-parse", "refs/heads/main"]), res.commitSha);

  // Now `git switch --detach main` (what Scripts/start-session.sh runs) MUST succeed with zero collision!
  git(vault.dir, ["switch", "--detach", "main"]);
  assert.equal(git(vault.dir, ["rev-parse", "HEAD"]), res.commitSha);
  assert.equal(git(vault.dir, ["status", "--porcelain"]), "");
});

test("inspectGitCommitSafety defers on unborn repos, index.lock, and active merge/rebase; ensureManagedVaultGitRepo sets fallback identity", (t) => {
  const unborn = makeTempRoot(t, "wos133-unborn-");
  initRepo(unborn);
  assert.equal(inspectGitCommitSafety(unborn).safe, false);
  const unbornRes = inspectGitCommitSafety(unborn);
  assert.equal(unbornRes.safe ? "" : unbornRes.reason, "unborn");

  // ensureManagedVaultGitRepo initializes with fallback local identity and initial commit
  const managedDir = path.join(makeTempRoot(t, "wos133-managed-"), "vault");
  const headSha = ensureManagedVaultGitRepo(managedDir);
  assert.match(headSha, /^[0-9a-f]{40}$/u);
  assert.equal(inspectGitCommitSafety(managedDir).safe, true);

  // index.lock defers cleanly
  const lockFile = path.join(managedDir, ".git", "index.lock");
  fs.writeFileSync(lockFile, "", "utf8");
  const lockCheck = inspectGitCommitSafety(managedDir);
  assert.equal(lockCheck.safe, false);
  assert.equal(lockCheck.safe ? "" : lockCheck.reason, "index-lock");
  fs.rmSync(lockFile, { force: true });

  // MERGE_HEAD defers cleanly
  const mergeHead = path.join(managedDir, ".git", "MERGE_HEAD");
  fs.writeFileSync(mergeHead, `${headSha}\n`, "utf8");
  const mergeCheck = inspectGitCommitSafety(managedDir);
  assert.equal(mergeCheck.safe, false);
  assert.equal(mergeCheck.safe ? "" : mergeCheck.reason, "merge");
  fs.rmSync(mergeHead, { force: true });
});

test("two-tier Undo: instant quiet-window Undo cancels commit & deletes net-new file; post-flush Undo restores cleanly without re-staging", async (t) => {
  const { homeDir, registryPath } = makeIsolatedHome(t);
  const vault = seedVault(t, {
    workspaceId: "undo-ws",
    nodes: [{ id: "playbook-dev", title: "Dev Playbook", type: "playbook", body: "Original playbook." }],
    files: { "src/app.ts": "export const code = 1;\n" },
  });
  // Configure auto-background mode so background commits trigger after quiet window
  storageConfigure(
    vault.dir,
    { workspacePath: vault.dir, mode: "in-repo", inRepoHistoryMode: "auto-background" },
    undefined,
    { registryPath, homeDir },
  );

  // Keep unrelated dirty code edit AND an external wiki edit that WikiWiz must NOT hijack
  writeRepoFile(vault.dir, "src/app.ts", "export const code = 2;\n");
  writeRepoFile(
    vault.dir,
    "wiki/notes/external-edit.md",
    nodeMarkdown({ id: "external-edit", title: "External", type: "note", status: "exploratory" }),
  );

  const queue = new QuietBackgroundCommitQueue({ quietWindowMs: 60 });
  t.after(() => queue.dispose());

  // 1. Auto-save a net-new landmine and reverse it via Instant Undo inside quiet window
  const landmineMarkdown = nodeMarkdown({
    id: "landmine-test",
    title: "Test Landmine",
    type: "landmine",
    status: "exploratory",
    body: "Trap details.",
  });
  const instantReceipt = recordVaultWriteAndQueueBackgroundSync({
    workspacePath: vault.dir,
    markdown: landmineMarkdown,
    receipt: {
      nodeId: "landmine-test",
      targetRelativePath: "wiki/landmines/landmine-test.md",
      tier: "auto-saved",
      category: "verified-runtime-traps",
      origin: "auto-saved",
      nodeTitle: "Test Landmine",
      summary: "Recorded new landmine.",
    },
    options: { registryPath, homeDir, queue, author: AUTHOR },
  });

  assert.equal(instantReceipt.beforeMarkdown, null);
  assert.equal(fs.existsSync(path.join(vault.dir, "wiki/landmines/landmine-test.md")), true);
  assert.equal(queue.getPendingCount(vault.dir), 1);

  const instantUndo = changesUndo(
    vault.dir,
    { workspacePath: vault.dir, changeId: instantReceipt.changeId },
    undefined,
    { registryPath, homeDir, queue, author: AUTHOR },
  );
  assert.equal(instantUndo.undone, true);
  assert.equal(instantUndo.receipt.mode, "instant");
  assert.equal(instantUndo.receipt.restoredPriorContent, false);
  assert.equal(instantUndo.receipt.restoreCommitSha, null);
  assert.equal(fs.existsSync(path.join(vault.dir, "wiki/landmines/landmine-test.md")), false);
  assert.equal(queue.getPendingCount(vault.dir), 0);

  // 2. Patch playbook-dev, let the quiet window flush, verify commit + attachCommitSha, then durable Undo
  const updatedPlaybook = nodeMarkdown({
    id: "playbook-dev",
    title: "Dev Playbook",
    type: "playbook",
    body: "Updated playbook.",
  });
  const durableReceipt = recordVaultWriteAndQueueBackgroundSync({
    workspacePath: vault.dir,
    markdown: updatedPlaybook,
    receipt: {
      nodeId: "playbook-dev",
      targetRelativePath: "wiki/playbook-dev.md",
      tier: "auto-saved",
      category: "factual-operational",
      origin: "from-chat",
      nodeTitle: "Dev Playbook",
      userDirectedQuote: "update dev playbook",
      transcriptVerified: true,
      summary: "Updated dev playbook from chat.",
    },
    options: { registryPath, homeDir, queue, author: AUTHOR },
  });

  // Wait for 60ms quiet window to flush
  await new Promise((resolve) => setTimeout(resolve, 140));

  const recent = changesListRecent(
    vault.dir,
    { workspacePath: vault.dir },
    undefined,
    { registryPath, homeDir, queue },
  );
  assert.equal(recent.items.length, 1);
  assert.ok(recent.items[0]?.gitCommitSha !== null, "quiet window must attach commit SHA");
  assert.equal(recent.autoSavedTodayCount, 1);

  // External wiki edit & code edit must NOT have been committed by the WikiWiz background flush!
  const committedFiles = git(vault.dir, ["show", "--name-only", "--format=", "HEAD"]);
  assert.equal(committedFiles.includes("wiki/playbook-dev.md"), true);
  assert.equal(committedFiles.includes("wiki/notes/external-edit.md"), false);
  assert.equal(committedFiles.includes("src/app.ts"), false);

  // Durable Restore
  const durableUndo = changesUndo(
    vault.dir,
    { workspacePath: vault.dir, changeId: durableReceipt.changeId },
    undefined,
    { registryPath, homeDir, queue, author: AUTHOR },
  );
  assert.equal(durableUndo.undone, true);
  assert.equal(durableUndo.receipt.mode, "durable-restore");
  assert.equal(durableUndo.receipt.restoredPriorContent, true);
  assert.ok(durableUndo.receipt.restoreCommitSha !== null);
  assert.match(fs.readFileSync(path.join(vault.dir, "wiki/playbook-dev.md"), "utf8"), /Original playbook\./);

  // Never stages a second Inbox proposal on Undo
  const staging = openStagingStore(path.join(vault.dir, ".wikiwiz", "staging.sqlite"));
  assert.equal(staging.listProposals({ status: "pending" }).length, 0);
  staging.close();

  // `changes.askNextTime` updates approvals.category_overrides cleanly
  const askRes = changesAskNextTime(
    vault.dir,
    { workspacePath: vault.dir, category: "factual-operational", action: "inbox" },
    undefined,
    { registryPath, homeDir },
  );
  assert.equal(askRes.updated, true);
  assert.equal(askRes.settings.categoryOverrides?.["factual-operational"], "inbox");
  const parsedManifest = parseWorkspaceManifest(
    fs.readFileSync(path.join(vault.dir, ".wikiwiz", "config.yaml"), "utf8"),
  );
  assert.ok(parsedManifest.manifest !== null);
});

test("unified backup flipped-pointer auto-matching reconnects a second computer with zero repo pointer files", (t) => {
  const backupRemote = initBareRemote(t, "wos133-unified-remote-");
  const machine1Home = makeIsolatedHome(t);
  const machine2Home = makeIsolatedHome(t);

  // Machine 1: code repo with remote URL
  const repo1 = makeTempRoot(t, "wos133-m1-repo-");
  initRepo(repo1);
  writeRepoFile(repo1, "README.md", "# My App\n");
  git(repo1, ["add", "-A"]);
  execFileSync(
    "git",
    ["-C", repo1, "-c", "user.name=Alice", "-c", "user.email=alice@example.invalid", "commit", "-q", "-m", "root"],
    { encoding: "utf8" },
  );
  git(repo1, ["remote", "add", "origin", "https://github.com/wizmodget/sample-app.git"]);

  storageConfigure(
    repo1,
    {
      workspacePath: repo1,
      mode: "managed-separate",
      backup: {
        enabled: true,
        scope: "unified",
        remoteUrl: backupRemote,
        branch: "main",
      },
    },
    undefined,
    { registryPath: machine1Home.registryPath, homeDir: machine1Home.homeDir, author: AUTHOR },
  );
  const loc1 = resolveVaultLocation(repo1, {
    registryPath: machine1Home.registryPath,
    homeDir: machine1Home.homeDir,
  });
  writeRepoFile(
    loc1.vaultRoot,
    "wiki/decisions/D001-sample.md",
    nodeMarkdown({ id: "D001-sample", title: "Sample Decision", type: "decision", body: "Backed up." }),
  );
  const synced1 = storageSyncNow(
    repo1,
    { workspacePath: repo1 },
    undefined,
    { registryPath: machine1Home.registryPath, homeDir: machine1Home.homeDir, author: AUTHOR },
  );
  assert.equal(synced1.synced, true);
  assert.equal(synced1.pushed, true);
  // Zero pointer files in repo1
  assert.equal(fs.existsSync(path.join(repo1, ".wikiwiz")), false);

  // Machine 2: cloned at a completely different local path, using SSH URL variant
  const repo2 = makeTempRoot(t, "wos133-m2-different-path-");
  initRepo(repo2);
  writeRepoFile(repo2, "README.md", "# My App\n");
  git(repo2, ["add", "-A"]);
  execFileSync(
    "git",
    ["-C", repo2, "-c", "user.name=Alice", "-c", "user.email=alice@example.invalid", "commit", "-q", "-m", "root"],
    { encoding: "utf8" },
  );
  git(repo2, ["remote", "add", "origin", "git@github.com:wizmodget/sample-app.git"]);
  assert.equal(
    normalizeGitRemoteUrl("git@github.com:wizmodget/sample-app.git"),
    normalizeGitRemoteUrl("https://github.com/wizmodget/sample-app.git"),
  );

  const reconnected = connectUnifiedBackupAndMatch(repo2, backupRemote, {
    registryPath: machine2Home.registryPath,
    homeDir: machine2Home.homeDir,
    author: AUTHOR,
  });
  assert.ok(reconnected.matched !== null);
  assert.equal(reconnected.matched.matchKind, "remote-url");
  assert.ok(reconnected.configured !== null);
  assert.equal(
    fs.existsSync(path.join(reconnected.configured.status.vaultPath, "wiki/decisions/D001-sample.md")),
    true,
  );
  assert.equal(fs.existsSync(path.join(repo2, ".wikiwiz")), false);
});

test("zero-loss conflict handling: 3-way merge auto-merges disjoint sections, solo keeps newest + stashes older, multi-author routes section-only to Inbox", (t) => {
  // 1. Pure 3-way section & frontmatter merge
  const baseMd = [
    "---",
    "id: arch-merge",
    "type: architecture",
    "status: active-truth",
    "owners: [alice]",
    "scopes:",
    "  - path:packages/core/**",
    "---",
    "",
    "# Arch Merge",
    "",
    "## Section A",
    "",
    "Original A",
    "",
    "## Section B",
    "",
    "Original B",
    "",
  ].join("\n");

  const oursMd = baseMd
    .replace("  - path:packages/core/**", "  - path:packages/core/**\n  - path:packages/runtime/**")
    .replace("Original A", "Ours A");
  const theirsMd = baseMd
    .replace("  - path:packages/core/**", "  - path:packages/core/**\n  - domain:storage-architecture")
    .replace("Original B", "Theirs B");

  const cleanMerge = threeWayMergeMarkdown(baseMd, oursMd, theirsMd);
  assert.equal(cleanMerge.clean, true);
  assert.match(cleanMerge.mergedMarkdown, /Ours A/);
  assert.match(cleanMerge.mergedMarkdown, /Theirs B/);
  assert.match(cleanMerge.mergedMarkdown, /packages\/runtime/);
  assert.match(cleanMerge.mergedMarkdown, /domain:storage-architecture/);
  assert.equal(cleanMerge.mergedMarkdown.includes("<<<<<<<"), false);

  // 2. Dedicated remote conflict tests: solo newest-wins + multi-author Inbox routing
  const remote = initBareRemote(t, "wos133-conflict-remote-");
  const homeA = makeIsolatedHome(t);
  const homeB = makeIsolatedHome(t);
  const projA = makeTempRoot(t, "wos133-projA-");
  const projB = makeTempRoot(t, "wos133-projB-");
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });

  // Device A sets up managed-separate with dedicated backup
  storageConfigure(
    projA,
    {
      workspacePath: projA,
      mode: "managed-separate",
      backup: { enabled: true, scope: "dedicated", remoteUrl: remote, branch: "main" },
    },
    undefined,
    { registryPath: homeA.registryPath, homeDir: homeA.homeDir, author: AUTHOR },
  );
  const locA = resolveVaultLocation(projA, { registryPath: homeA.registryPath, homeDir: homeA.homeDir });
  writeRepoFile(locA.vaultRoot, "wiki/doc-solo.md", baseMd.replace("id: arch-merge", "id: doc-solo"));
  writeRepoFile(locA.vaultRoot, "wiki/doc-team.md", baseMd.replace("id: arch-merge", "id: doc-team"));
  storageSyncNow(projA, { workspacePath: projA }, undefined, {
    registryPath: homeA.registryPath,
    homeDir: homeA.homeDir,
    author: AUTHOR,
  });

  // Device B clones dedicated backup into its managed vault
  storageConfigure(
    projB,
    {
      workspacePath: projB,
      mode: "managed-separate",
      backup: { enabled: true, scope: "dedicated", remoteUrl: remote, branch: "main" },
    },
    undefined,
    { registryPath: homeB.registryPath, homeDir: homeB.homeDir, author: AUTHOR },
  );
  const locB = resolveVaultLocation(projB, { registryPath: homeB.registryPath, homeDir: homeB.homeDir });
  storageSyncNow(projB, { workspacePath: projB }, undefined, {
    registryPath: homeB.registryPath,
    homeDir: homeB.homeDir,
    author: AUTHOR,
  });

  // Solo collision on doc-solo (same author email, Device B is newer)
  writeRepoFile(
    locA.vaultRoot,
    "wiki/doc-solo.md",
    baseMd.replace("id: arch-merge", "id: doc-solo").replace("Original A", "Device A older solo edit"),
  );
  commitWikiChanges({
    workspacePath: locA.vaultRoot,
    manifest: parseWorkspaceManifest(fs.readFileSync(path.join(locA.vaultRoot, ".wikiwiz/config.yaml"), "utf8")).manifest!,
    author: AUTHOR,
  });

  // Make Device B commit strictly newer timestamp by pushing with GIT_COMMITTER_DATE/AUTHOR_DATE in future
  writeRepoFile(
    locB.vaultRoot,
    "wiki/doc-solo.md",
    baseMd.replace("id: arch-merge", "id: doc-solo").replace("Original A", "Device B newer solo edit"),
  );
  execFileSync("git", ["-C", locB.vaultRoot, "add", "wiki/doc-solo.md"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      locB.vaultRoot,
      "-c",
      `user.name=${AUTHOR.name}`,
      "-c",
      `user.email=${AUTHOR.email}`,
      "commit",
      "-q",
      "-m",
      "solo newer on B",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: "2030-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2030-01-01T00:00:00Z",
      },
    },
  );
  storageSyncNow(projB, { workspacePath: projB }, undefined, {
    registryPath: homeB.registryPath,
    homeDir: homeB.homeDir,
    author: AUTHOR,
  });

  // Device A syncs: solo newest wins & older stashed in Recent changes!
  const soloSync = storageSyncNow(projA, { workspacePath: projA }, undefined, {
    registryPath: homeA.registryPath,
    homeDir: homeA.homeDir,
    author: AUTHOR,
  });
  assert.equal(soloSync.synced, true);
  assert.ok((soloSync.stashedChangeIds?.length ?? 0) >= 1);
  const soloDisk = fs.readFileSync(path.join(locA.vaultRoot, "wiki/doc-solo.md"), "utf8");
  assert.match(soloDisk, /Device B newer solo edit/);
  assert.equal(soloDisk.includes("<<<<<<<"), false);

  const recentA = openRecentChangesStore(path.join(locA.vaultRoot, ".wikiwiz/staging.sqlite"));
  const stashedRows = recentA.listChanges({ origin: "sync-stash" });
  assert.ok(stashedRows.some((r) => (r.beforeMarkdown ?? "").includes("Device A older solo edit")));
  recentA.close();

  // Multi-author collision on doc-team (different author email!)
  writeRepoFile(
    locA.vaultRoot,
    "wiki/doc-team.md",
    baseMd.replace("id: arch-merge", "id: doc-team").replace("Original A", "Alice local team edit"),
  );
  commitWikiChanges({
    workspacePath: locA.vaultRoot,
    manifest: parseWorkspaceManifest(fs.readFileSync(path.join(locA.vaultRoot, ".wikiwiz/config.yaml"), "utf8")).manifest!,
    author: AUTHOR,
  });

  storageSyncNow(projB, { workspacePath: projB }, undefined, {
    registryPath: homeB.registryPath,
    homeDir: homeB.homeDir,
    author: TEAMMATE,
  });
  writeRepoFile(
    locB.vaultRoot,
    "wiki/doc-team.md",
    baseMd.replace("id: arch-merge", "id: doc-team").replace("Original A", "Teammate remote edit"),
  );
  commitWikiChanges({
    workspacePath: locB.vaultRoot,
    manifest: parseWorkspaceManifest(fs.readFileSync(path.join(locB.vaultRoot, ".wikiwiz/config.yaml"), "utf8")).manifest!,
    author: TEAMMATE,
  });
  storageSyncNow(projB, { workspacePath: projB }, undefined, {
    registryPath: homeB.registryPath,
    homeDir: homeB.homeDir,
    author: TEAMMATE,
  });

  // Device A pulls teammate conflict -> keeps local intact (0 `<<<<<<<`), stages Inbox proposal!
  const multiSync = storageSyncNow(projA, { workspacePath: projA }, undefined, {
    registryPath: homeA.registryPath,
    homeDir: homeA.homeDir,
    author: AUTHOR,
  });
  assert.equal(multiSync.synced, false);
  assert.equal(multiSync.syncHealth, "conflict");
  assert.equal(multiSync.status.hasConflict, true);
  assert.equal(multiSync.conflictProposalIds?.length, 1);

  const teamDisk = fs.readFileSync(path.join(locA.vaultRoot, "wiki/doc-team.md"), "utf8");
  assert.match(teamDisk, /Alice local team edit/);
  assert.equal(teamDisk.includes("<<<<<<<"), false);

  const stagingA = openStagingStore(path.join(locA.vaultRoot, ".wikiwiz/staging.sqlite"));
  const conflictProposal = stagingA.getProposal(multiSync.conflictProposalIds![0]!);
  assert.ok(conflictProposal !== null);
  assert.equal(conflictProposal.proposedMarkdown.includes("<<<<<<<"), false);
  assert.match(conflictProposal.rationale, /## Section A/);
  stagingA.close();
});

test("QuietBackgroundCommitQueue flushAll, onFlush, and exit-hook listener cleanup", async (t) => {
  const vaultA = seedVault(t, { name: "Vault A" }).dir;
  const vaultB = seedVault(t, { name: "Vault B" }).dir;

  const manifestA = parseWorkspaceManifest(fs.readFileSync(path.join(vaultA, ".wikiwiz/config.yaml"), "utf8")).manifest!;
  const manifestB = parseWorkspaceManifest(fs.readFileSync(path.join(vaultB, ".wikiwiz/config.yaml"), "utf8")).manifest!;

  const beforeExitBefore = process.listenerCount("beforeExit");
  const sigintBefore = process.listenerCount("SIGINT");
  const sigtermBefore = process.listenerCount("SIGTERM");

  const flushedEvents: Array<{ vaultPath: string; commitSha: string | null }> = [];
  const queue = new QuietBackgroundCommitQueue({
    quietWindowMs: 5_000,
    onFlush: (vaultPath, result) => {
      flushedEvents.push({ vaultPath, commitSha: result.commitSha });
    },
  });

  writeRepoFile(vaultA, "wiki/a.md", nodeMarkdown({ id: "node-a", title: "Node A", body: "Alpha" }));
  writeRepoFile(vaultB, "wiki/b.md", nodeMarkdown({ id: "node-b", title: "Node B", body: "Beta" }));

  queue.enqueue({ vaultPath: vaultA, manifest: manifestA, relativePath: "wiki/a.md", author: AUTHOR });
  queue.enqueue({ vaultPath: vaultB, manifest: manifestB, relativePath: "wiki/b.md", author: AUTHOR });

  assert.equal(process.listenerCount("beforeExit"), beforeExitBefore + 1);
  assert.equal(process.listenerCount("SIGINT"), sigintBefore + 1);
  assert.equal(process.listenerCount("SIGTERM"), sigtermBefore + 1);

  const results = queue.flushAll();
  assert.equal(results.size, 2);
  for (const res of results.values()) {
    assert.equal(res.status, "committed");
    assert.equal(res.committed, true);
    assert.ok(res.commitSha !== null);
  }
  assert.equal(flushedEvents.length, 2);
  assert.equal(queue.getPendingCount(vaultA), 0);
  assert.equal(queue.getPendingCount(vaultB), 0);

  // Hooks unregister cleanly once drained.
  assert.equal(process.listenerCount("beforeExit"), beforeExitBefore);
  assert.equal(process.listenerCount("SIGINT"), sigintBefore);
  assert.equal(process.listenerCount("SIGTERM"), sigtermBefore);

  // Timer expiry also fires onFlush and unregisters hooks.
  writeRepoFile(vaultA, "wiki/a2.md", nodeMarkdown({ id: "node-a2", title: "Node A2", body: "Alpha2" }));
  const timerQueue = new QuietBackgroundCommitQueue({
    quietWindowMs: 25,
    onFlush: (vaultPath, result) => {
      flushedEvents.push({ vaultPath, commitSha: result.commitSha });
    },
  });
  timerQueue.enqueue({ vaultPath: vaultA, manifest: manifestA, relativePath: "wiki/a2.md", author: AUTHOR });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(flushedEvents.length, 3);
  assert.equal(process.listenerCount("beforeExit"), beforeExitBefore);
  timerQueue.dispose();
});

test("openWorkspaceRuntime resolves managed-separate vaults from primary and linked worktrees", (t) => {
  const { homeDir, registryPath } = makeIsolatedHome(t);
  const projectDir = makeTempRoot(t, "wos147-managed-proj-");
  initRepo(projectDir);
  writeRepoFile(projectDir, "README.md", "# Project\n");
  git(projectDir, ["add", "-A"]);
  execFileSync(
    "git",
    ["-C", projectDir, "-c", "user.name=WOS", "-c", "user.email=wos@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"],
    { encoding: "utf8" },
  );

  const linkedWt = path.join(makeTempRoot(t, "wos147-managed-wt-"), "wt");
  git(projectDir, ["worktree", "add", "-q", linkedWt, "-b", "feature/managed"]);

  const configured = storageConfigure(
    projectDir,
    { workspacePath: projectDir, mode: "managed-separate" },
    undefined,
    { registryPath, homeDir, author: AUTHOR },
  );

  recordVaultWriteAndQueueBackgroundSync({
    workspacePath: projectDir,
    markdown: nodeMarkdown({ id: "managed-doc", title: "Managed Doc", body: "Stored separately." }),
    receipt: {
      nodeId: "managed-doc",
      targetRelativePath: "wiki/managed-doc.md",
      tier: "auto-saved",
      origin: "your-edit",
      nodeTitle: "Managed Doc",
      summary: "Created managed-doc",
    },
    options: { registryPath, homeDir, author: AUTHOR },
  });

  const primaryRuntime = openWorkspaceRuntime({ workspacePath: projectDir, homeDir, registryPath });
  try {
    assert.equal(primaryRuntime.workspacePath, configured.status.vaultPath);
    const prepared = primaryRuntime.prepare();
    assert.ok(prepared.snapshot.nodes.some((n) => n.id === "managed-doc"));
  } finally {
    primaryRuntime.close();
  }

  const linkedRuntime = openWorkspaceRuntime({ workspacePath: linkedWt, homeDir, registryPath });
  try {
    assert.equal(linkedRuntime.workspacePath, configured.status.vaultPath);
    const prepared = linkedRuntime.prepare();
    assert.ok(prepared.snapshot.nodes.some((n) => n.id === "managed-doc"));
  } finally {
    linkedRuntime.close();
  }
});

test("storageConfigure and storageMoveLocation keep registry.json unified with storage-bindings.json", (t) => {
  const { homeDir, registryPath } = makeIsolatedHome(t);
  const projectDir = makeTempRoot(t, "wos147-registry-");
  initRepo(projectDir);
  writeRepoFile(projectDir, "index.ts", "export {};\n");
  git(projectDir, ["add", "-A"]);
  execFileSync(
    "git",
    ["-C", projectDir, "-c", "user.name=WOS", "-c", "user.email=wos@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"],
    { encoding: "utf8" },
  );

  const configured = storageConfigure(
    projectDir,
    { workspacePath: projectDir, mode: "managed-separate" },
    undefined,
    { registryPath, homeDir, author: AUTHOR },
  );

  const reg1 = readWorkspaceRegistry(registryPath).registry;
  const entry1 = reg1.workspaces.find((w) => w.workspacePath === fs.realpathSync(projectDir));
  assert.ok(entry1 !== undefined);
  assert.equal(entry1.storageMode, "managed-separate");
  assert.equal(entry1.managedVaultPath, fs.realpathSync(configured.status.vaultPath));

  storageMoveLocation(
    projectDir,
    { workspacePath: projectDir, targetMode: "in-repo", inRepoHistoryMode: "with-project" },
    undefined,
    { registryPath, homeDir, author: AUTHOR },
  );

  const reg2 = readWorkspaceRegistry(registryPath).registry;
  const entry2 = reg2.workspaces.find((w) => w.workspacePath === fs.realpathSync(projectDir));
  assert.ok(entry2 !== undefined);
  assert.equal(entry2.storageMode, "in-repo");
  assert.equal(entry2.managedVaultPath, undefined);
});

test("storageSyncNow in in-repo auto-background mode never sweeps external editor edits to wiki/*.md", (t) => {
  const { homeDir, registryPath } = makeIsolatedHome(t);
  const projectDir = seedVault(t, { name: "Ext Edit" }).dir;

  storageConfigure(
    projectDir,
    { workspacePath: projectDir, mode: "in-repo", inRepoHistoryMode: "auto-background" },
    undefined,
    { registryPath, homeDir, author: AUTHOR },
  );

  // External editor creates wiki/external-edit.md directly on disk (not via WikiWiz).
  writeRepoFile(
    projectDir,
    "wiki/external-edit.md",
    nodeMarkdown({ id: "external-edit", title: "External Edit", body: "Edited in VS Code." }),
  );

  // WikiWiz writes wiki/wikiwiz-edit.md via recordVaultWriteAndQueueBackgroundSync (with a queue we don't flush yet, or flushed).
  const queue = new QuietBackgroundCommitQueue({ quietWindowMs: 60_000 });
  recordVaultWriteAndQueueBackgroundSync({
    workspacePath: projectDir,
    markdown: nodeMarkdown({ id: "wikiwiz-edit", title: "WikiWiz Edit", body: "Written by WikiWiz." }),
    receipt: {
      nodeId: "wikiwiz-edit",
      targetRelativePath: "wiki/wikiwiz-edit.md",
      tier: "auto-saved",
      origin: "your-edit",
      nodeTitle: "WikiWiz Edit",
      summary: "WikiWiz edit",
    },
    options: { registryPath, homeDir, queue, author: AUTHOR },
  });

  const syncRes = storageSyncNow(
    projectDir,
    { workspacePath: projectDir },
    undefined,
    { registryPath, homeDir, queue, author: AUTHOR },
  );
  assert.equal(syncRes.synced, true);
  assert.ok(syncRes.commitSha !== null && syncRes.commitSha !== undefined);

  // WikiWiz-written file was committed, while external editor file remains untracked!
  const committedFiles = git(projectDir, ["show", "--name-only", "--pretty=format:", syncRes.commitSha!]);
  assert.match(committedFiles, /wiki\/wikiwiz-edit\.md/);
  assert.equal(committedFiles.includes("wiki/external-edit.md"), false);
  const statusPorcelain = git(projectDir, ["status", "--porcelain"]);
  assert.match(statusPorcelain, /\?\? wiki\/external-edit\.md/);
  queue.dispose();
});

test("reconcileDivergedMarkdownFile routes wikiwiz@local.invalid collisions to Inbox instead of solo newest-wins", (t) => {
  const remoteDir = initBareRemote(t, "wos147-placeholder-remote-");
  const homeA = makeIsolatedHome(t);
  const homeB = makeIsolatedHome(t);
  const projA = makeTempRoot(t, "wos147-placeholder-a-");
  const projB = makeTempRoot(t, "wos147-placeholder-b-");
  fs.mkdirSync(path.join(projA, "shared"), { recursive: true });
  fs.mkdirSync(path.join(projB, "shared"), { recursive: true });

  const placeholderAuthor = { name: "WikiWiz", email: WIKIWIZ_FALLBACK_AUTHOR_EMAIL } as const;

  storageConfigure(
    projA,
    {
      workspacePath: projA,
      mode: "managed-separate",
      backup: { enabled: true, scope: "dedicated", remoteUrl: remoteDir, branch: "main" },
    },
    undefined,
    { registryPath: homeA.registryPath, homeDir: homeA.homeDir, author: placeholderAuthor },
  );
  const locA = resolveVaultLocation(projA, { registryPath: homeA.registryPath, homeDir: homeA.homeDir });
  const baseMd = nodeMarkdown({
    id: "placeholder-doc",
    title: "Placeholder Doc",
    body: "## Section A\nBase line\n",
  });
  writeRepoFile(locA.vaultRoot, "wiki/placeholder-doc.md", baseMd);
  commitWikiChanges({
    workspacePath: locA.vaultRoot,
    manifest: parseWorkspaceManifest(fs.readFileSync(path.join(locA.vaultRoot, ".wikiwiz/config.yaml"), "utf8")).manifest!,
    author: placeholderAuthor,
  });
  storageSyncNow(projA, { workspacePath: projA }, undefined, {
    registryPath: homeA.registryPath,
    homeDir: homeA.homeDir,
    author: placeholderAuthor,
  });

  // Device B configures dedicated backup and pulls base.
  storageConfigure(
    projB,
    {
      workspacePath: projB,
      mode: "managed-separate",
      backup: { enabled: true, scope: "dedicated", remoteUrl: remoteDir, branch: "main" },
    },
    undefined,
    { registryPath: homeB.registryPath, homeDir: homeB.homeDir, author: placeholderAuthor },
  );
  const locB = resolveVaultLocation(projB, { registryPath: homeB.registryPath, homeDir: homeB.homeDir });
  storageSyncNow(projB, { workspacePath: projB }, undefined, {
    registryPath: homeB.registryPath,
    homeDir: homeB.homeDir,
    author: placeholderAuthor,
  });

  // Both devices edit Section A using the placeholder fallback email.
  writeRepoFile(locA.vaultRoot, "wiki/placeholder-doc.md", baseMd.replace("Base line", "Device A edit"));
  commitWikiChanges({
    workspacePath: locA.vaultRoot,
    manifest: parseWorkspaceManifest(fs.readFileSync(path.join(locA.vaultRoot, ".wikiwiz/config.yaml"), "utf8")).manifest!,
    author: placeholderAuthor,
  });

  writeRepoFile(locB.vaultRoot, "wiki/placeholder-doc.md", baseMd.replace("Base line", "Device B edit"));
  commitWikiChanges({
    workspacePath: locB.vaultRoot,
    manifest: parseWorkspaceManifest(fs.readFileSync(path.join(locB.vaultRoot, ".wikiwiz/config.yaml"), "utf8")).manifest!,
    author: placeholderAuthor,
  });
  storageSyncNow(projB, { workspacePath: projB }, undefined, {
    registryPath: homeB.registryPath,
    homeDir: homeB.homeDir,
    author: placeholderAuthor,
  });

  // Device A syncs: must route to Inbox conflict rather than silent newest-wins!
  const syncA = storageSyncNow(projA, { workspacePath: projA }, undefined, {
    registryPath: homeA.registryPath,
    homeDir: homeA.homeDir,
    author: placeholderAuthor,
  });
  assert.equal(syncA.synced, false);
  assert.equal(syncA.syncHealth, "conflict");
  assert.equal(syncA.conflictProposalIds?.length, 1);
  const diskA = fs.readFileSync(path.join(locA.vaultRoot, "wiki/placeholder-doc.md"), "utf8");
  assert.match(diskA, /Device A edit/);
  assert.equal(diskA.includes("<<<<<<<"), false);
});

test("WOS-179: unchanged unified backup pull performs 0 git show spawns, diff pull only reconciles changed files, and async sync does not block concurrent reads", async (t) => {
  const remoteDir = initBareRemote(t, "wos179-unified-");
  const homeA = makeIsolatedHome(t);
  const homeB = makeIsolatedHome(t);
  const projA = makeTempRoot(t, "wos179-proj-a-");
  const projB = makeTempRoot(t, "wos179-proj-b-");
  initRepo(projA);
  initRepo(projB);
  writeRepoFile(projA, "app.ts", "export const v = 1;\n");
  writeRepoFile(projB, "app.ts", "export const v = 2;\n");

  storageConfigure(
    projA,
    {
      workspacePath: projA,
      mode: "managed-separate",
      backup: { enabled: true, scope: "unified", remoteUrl: remoteDir, vaultSlug: "shared-vault" },
    },
    undefined,
    { registryPath: homeA.registryPath, homeDir: homeA.homeDir, author: AUTHOR },
  );
  storageConfigure(
    projB,
    {
      workspacePath: projB,
      mode: "managed-separate",
      backup: { enabled: true, scope: "unified", remoteUrl: remoteDir, vaultSlug: "shared-vault" },
    },
    undefined,
    { registryPath: homeB.registryPath, homeDir: homeB.homeDir, author: AUTHOR },
  );

  const locA = resolveVaultLocation(projA, {
    registryPath: homeA.registryPath,
    homeDir: homeA.homeDir,
  });
  const locB = resolveVaultLocation(projB, {
    registryPath: homeB.registryPath,
    homeDir: homeB.homeDir,
  });

  // Seed 6 wiki docs on A and push to unified backup.
  for (let i = 1; i <= 6; i += 1) {
    writeRepoFile(
      locA.vaultRoot,
      `wiki/notes/doc-${i}.md`,
      nodeMarkdown({ id: `doc-${i}`, title: `Doc ${i}`, type: "note", status: "exploratory", body: `Initial content ${i}.` }),
    );
  }
  const initialSync = await storageSyncNowAsync(
    projA,
    { workspacePath: projA, pull: false, push: true },
    undefined,
    { registryPath: homeA.registryPath, homeDir: homeA.homeDir, author: AUTHOR },
  );
  assert.equal(initialSync.synced, true);
  assert.equal(initialSync.pushed, true);

  // Install a tiny PATH git wrapper that counts `git show` calls in a log file.
  const shimDir = makeTempRoot(t, "wos179-git-shim-");
  const showLog = path.join(shimDir, "git-show.log");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const shimPath = path.join(shimDir, "git");
  fs.writeFileSync(
    shimPath,
    `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "show" ]; then
    echo "show" >> "${showLog}"
    break
  fi
done
exec "${realGit}" "$@"
`,
    { mode: 0o755 },
  );
  const originalPath = process.env["PATH"] ?? "";
  process.env["PATH"] = `${shimDir}:${originalPath}`;
  t.after(() => {
    process.env["PATH"] = originalPath;
  });

  const countGitShows = (): number =>
    fs.existsSync(showLog)
      ? fs
          .readFileSync(showLog, "utf8")
          .split(/\r?\n/u)
          .filter((line) => line.length > 0).length
      : 0;

  // 1. No-op pull when remoteHeadSha === lastSyncedRemoteSha must execute 0 `git show` spawns.
  const noopPull = await storageSyncNowAsync(
    projA,
    { workspacePath: projA, pull: true, push: false },
    undefined,
    { registryPath: homeA.registryPath, homeDir: homeA.homeDir, author: AUTHOR },
  );
  assert.equal(noopPull.synced, true);
  assert.equal(countGitShows(), 0, "no-op unified pull must spawn 0 git show calls");

  // 2. Concurrent RPC reads run while async storage.syncNow is in flight.
  const handle = createWikiWizHostService({
    defaultWorkspacePath: locA.vaultRoot,
    workspaceRegistryPath: homeA.registryPath,
    homeDir: homeA.homeDir,
  });
  t.after(() => handle.close());
  const [syncRes, listRes, nodesRes, statusRes] = await Promise.all([
    handle.service["storage.syncNow"]({ workspacePath: projA, pull: true, push: false }, {}),
    handle.service["proposals.list"]({ workspacePath: locA.vaultRoot, statuses: ["pending"] }, {}),
    handle.service["nodes.list"]({ workspacePath: locA.vaultRoot }, {}),
    handle.service["workspace.status"]({ workspacePath: locA.vaultRoot }, {}),
  ]);
  assert.equal(syncRes.synced, true);
  assert.equal(listRes.workspaceId, statusRes.currentWorkspace.workspaceId);
  assert.ok(nodesRes.items.length >= 6);
  assert.equal(countGitShows(), 0, "unchanged concurrent pull must still spawn 0 git show calls");

  // 3. Real diff pull: device B updates ONLY doc-3 (1 of 6 files) and pushes.
  await storageSyncNowAsync(
    projB,
    { workspacePath: projB, pull: true, push: false },
    undefined,
    { registryPath: homeB.registryPath, homeDir: homeB.homeDir, author: AUTHOR },
  );
  writeRepoFile(
    locB.vaultRoot,
    "wiki/notes/doc-3.md",
    nodeMarkdown({ id: "doc-3", title: "Doc 3", type: "note", status: "exploratory", body: "Updated by B." }),
  );
  await storageSyncNowAsync(
    projB,
    { workspacePath: projB, pull: false, push: true },
    undefined,
    { registryPath: homeB.registryPath, homeDir: homeB.homeDir, author: AUTHOR },
  );

  // Reset log and pull on device A: only 1 changed file => at most 2 `git show` calls (base + theirs), NOT 12!
  fs.rmSync(showLog, { force: true });
  const diffPull = await storageSyncNowAsync(
    projA,
    { workspacePath: projA, pull: true, push: false },
    undefined,
    { registryPath: homeA.registryPath, homeDir: homeA.homeDir, author: AUTHOR },
  );
  assert.equal(diffPull.synced, true);
  const diffShows = countGitShows();
  assert.ok(diffShows > 0 && diffShows <= 2, `expected 1..2 git show calls for 1-file diff, got ${diffShows}`);
  const updatedDoc3 = fs.readFileSync(path.join(locA.vaultRoot, "wiki/notes/doc-3.md"), "utf8");
  assert.match(updatedDoc3, /Updated by B\./);
});
