/**
 * End-to-end runtime integration tests for canonical Git worktree collapsing,
 * managed-separate registration matching, and backup-slug suppression (`WOS-185`,
 * `D008`, `D012`, `D018`, `D022`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import test from "node:test";

import { renderOnboardingWorkspaceConfig } from "../src/index.js";
import { storageConfigure } from "../src/service/storage.js";
import { workspaceRegister } from "../src/service/workspace-register.js";
import { workspaceDiscoverOpenFolders } from "../src/service/workspace.js";
import {
  readWorkspaceRegistry,
  upsertRegistryWorkspace,
  writeWorkspaceRegistry,
} from "../src/workspace-registry.js";

function realTmpDir(t: TestContext, prefix: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = fs.realpathSync(raw);
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function isolateWikiWizHome(t: TestContext): {
  readonly homeDir: string;
  readonly registryPath: string;
} {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const homeDir = realTmpDir(t, "wos185-home-");
  process.env["WIKIWIZ_HOME"] = homeDir;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });
  return { homeDir, registryPath: path.join(homeDir, "registry.json") };
}

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", ["-C", cwd, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "WikiWiz Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "WikiWiz Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  });
}

function initGitRepoWithWorktree(
  t: TestContext,
  prefix: string,
  options: { readonly initInRepoVault?: boolean; readonly workspaceId?: string } = {},
): {
  readonly primaryRepo: string;
  readonly worktreeA: string;
  readonly worktreeB: string;
} {
  const root = realTmpDir(t, prefix);
  const primaryRepo = path.join(root, "repo");
  const worktreeA = path.join(root, "repo-wt-a");
  const worktreeB = path.join(root, "repo-wt-b");
  fs.mkdirSync(primaryRepo, { recursive: true });

  git(primaryRepo, ["init", "-b", "main"]);
  fs.writeFileSync(path.join(primaryRepo, "README.md"), "# Test Repo\n", "utf8");

  if (options.initInRepoVault === true) {
    const id = options.workspaceId ?? "in-repo-project";
    fs.mkdirSync(path.join(primaryRepo, ".wikiwiz"), { recursive: true });
    fs.mkdirSync(path.join(primaryRepo, "wiki"), { recursive: true });
    fs.writeFileSync(
      path.join(primaryRepo, ".wikiwiz", "config.yaml"),
      renderOnboardingWorkspaceConfig({ workspaceId: id, workspaceName: "In-Repo Project" }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(primaryRepo, "wiki", "home.md"),
      "---\nid: home\ntype: playbook\nstatus: active-truth\nowners: [team]\nscopes: [domain:general]\n---\n\n# Home\n",
      "utf8",
    );
  }

  git(primaryRepo, ["add", "-A"]);
  git(primaryRepo, ["commit", "-m", "initial"]);
  git(primaryRepo, ["worktree", "add", "-b", "feat/a", worktreeA, "main"]);
  git(primaryRepo, ["worktree", "add", "-b", "feat/b", worktreeB, "main"]);

  return {
    primaryRepo: fs.realpathSync(primaryRepo),
    worktreeA: fs.realpathSync(worktreeA),
    worktreeB: fs.realpathSync(worktreeB),
  };
}

test("workspaceDiscoverOpenFolders collapses in-repo linked Git worktrees and skips backup slug when initialized", async (t) => {
  const { registryPath } = isolateWikiWizHome(t);
  const { primaryRepo, worktreeA, worktreeB } = initGitRepoWithWorktree(t, "wos185-inrepo-", {
    initInRepoVault: true,
    workspaceId: "in-repo-app",
  });

  // Register only the canonical project root.
  workspaceRegister({ workspacePath: primaryRepo }, undefined, { registryPath });

  const resolverCalls: string[] = [];
  const discovered = await workspaceDiscoverOpenFolders(
    { includeInitialized: true },
    undefined,
    {
      registryPath,
      // List linked worktrees BEFORE the primary checkout to prove canonical folding order-independence.
      openFolders: [
        { folderPath: worktreeA, source: "dsh" },
        { folderPath: worktreeB, source: "vscode" },
        { folderPath: primaryRepo, source: "recent" },
      ],
      matchedBackupSlugResolver: (folderPath) => {
        resolverCalls.push(folderPath);
        return "stale-backup-slug";
      },
    },
  );

  assert.equal(discovered.folders.length, 1);
  const row = discovered.folders[0];
  assert.ok(row !== undefined);
  assert.equal(row.folderPath, primaryRepo);
  assert.equal(row.alreadyInitialized, true);
  assert.equal(row.alreadyRegistered, true);
  assert.equal(row.isGitRepo, true);
  assert.equal(row.matchedBackupVaultSlug, undefined);
  assert.equal("matchedBackupVaultSlug" in row, false);
  assert.deepEqual(resolverCalls, []);
});

test("workspaceDiscoverOpenFolders collapses uninitialized linked worktrees and resolves backup slug against canonical root", async (t) => {
  const { registryPath } = isolateWikiWizHome(t);
  const { primaryRepo, worktreeA, worktreeB } = initGitRepoWithWorktree(t, "wos185-uninit-");

  const resolverCalls: string[] = [];
  const discovered = await workspaceDiscoverOpenFolders({}, undefined, {
    registryPath,
    openFolders: [worktreeA, worktreeB],
    matchedBackupSlugResolver: (folderPath) => {
      resolverCalls.push(folderPath);
      return "my-backup-slug";
    },
  });

  assert.equal(discovered.folders.length, 1);
  const row = discovered.folders[0];
  assert.ok(row !== undefined);
  assert.equal(row.folderPath, primaryRepo);
  assert.equal(row.alreadyInitialized, false);
  assert.equal(row.alreadyRegistered, false);
  assert.equal(row.isGitRepo, true);
  assert.equal(row.matchedBackupVaultSlug, "my-backup-slug");
  assert.deepEqual(resolverCalls, [primaryRepo]);
});

test("workspaceDiscoverOpenFolders handles managed-separate linked worktrees, managedVaultPath registry matching, and backup suppression", async (t) => {
  const { registryPath } = isolateWikiWizHome(t);
  const { primaryRepo, worktreeA } = initGitRepoWithWorktree(t, "wos185-managed-");

  const configured = storageConfigure(
    primaryRepo,
    { mode: "managed-separate" },
    undefined,
    { registryPath },
  );
  const managedVaultPath = fs.realpathSync(configured.status.vaultPath);

  // Confirm zero code-repo pointer files were written (D018).
  assert.equal(fs.existsSync(path.join(primaryRepo, ".wikiwiz")), false);

  // Seed a registry entry keyed by the managedVaultPath directly (rather than projectRoot)
  // to verify alreadyRegistered matches via resolved managedVaultPath as well.
  const emptyReg = readWorkspaceRegistry(registryPath).registry;
  writeWorkspaceRegistry(
    upsertRegistryWorkspace(emptyReg, {
      workspaceId: "managed-repo",
      workspacePath: managedVaultPath,
      storageMode: "managed-separate",
      managedVaultPath,
      name: "Managed Repo",
    }),
    registryPath,
  );

  const resolverCalls: string[] = [];
  const discovered = await workspaceDiscoverOpenFolders(
    { includeInitialized: true },
    undefined,
    {
      registryPath,
      openFolders: [
        { folderPath: worktreeA, source: "dsh" },
        { folderPath: primaryRepo, source: "vscode" },
        { folderPath: managedVaultPath, source: "recent" },
      ],
      matchedBackupSlugResolver: (folderPath) => {
        resolverCalls.push(folderPath);
        return "should-not-be-used";
      },
    },
  );

  assert.equal(discovered.folders.length, 1);
  const row = discovered.folders[0];
  assert.ok(row !== undefined);
  assert.equal(row.folderPath, primaryRepo);
  assert.equal(row.alreadyInitialized, true);
  assert.equal(row.alreadyRegistered, true);
  assert.equal(row.matchedBackupVaultSlug, undefined);
  assert.equal("matchedBackupVaultSlug" in row, false);
  assert.deepEqual(resolverCalls, []);
});

test("workspaceRegister canonicalizes linked Git worktrees and cleans up duplicate entries", (t) => {
  const { registryPath } = isolateWikiWizHome(t);
  const { primaryRepo, worktreeA, worktreeB } = initGitRepoWithWorktree(t, "wos185-reg-inrepo-", {
    initInRepoVault: true,
    workspaceId: "canonical-app",
  });

  // Register via linked worktree A -> must record primaryRepo, not worktreeA.
  const first = workspaceRegister({ workspacePath: worktreeA }, undefined, { registryPath });
  assert.equal(first.registered, true);
  assert.equal(first.alreadyInitialized, true);
  assert.equal(first.workspace.workspacePath, primaryRepo);

  // Re-register via linked worktree B -> must still have exactly 1 canonical row.
  const second = workspaceRegister({ workspacePath: worktreeB }, undefined, { registryPath });
  assert.equal(second.workspace.workspacePath, primaryRepo);
  let reg = readWorkspaceRegistry(registryPath).registry;
  assert.equal(reg.workspaces.length, 1);
  assert.equal(reg.workspaces[0]?.workspacePath, primaryRepo);

  // Simulate legacy duplicate rows (canonical + worktreeA) and verify re-registration cleans it up
  // while preferring metadata from the canonical entry.
  reg = upsertRegistryWorkspace(reg, {
    workspaceId: "canonical-app",
    workspacePath: primaryRepo,
    name: "Canonical Name",
    siloId: "work",
  });
  reg = upsertRegistryWorkspace(reg, {
    workspaceId: "canonical-app",
    workspacePath: worktreeA,
    name: "Stale Worktree Name",
    siloId: "personal",
  });
  writeWorkspaceRegistry(reg, registryPath);
  assert.equal(readWorkspaceRegistry(registryPath).registry.workspaces.length, 2);

  const cleaned = workspaceRegister({ workspacePath: worktreeB }, undefined, { registryPath });
  assert.equal(cleaned.workspace.workspacePath, primaryRepo);
  assert.equal(cleaned.workspace.siloId, "work");

  const finalReg = readWorkspaceRegistry(registryPath).registry;
  assert.equal(finalReg.workspaces.length, 1);
  assert.equal(finalReg.workspaces[0]?.workspacePath, primaryRepo);
  assert.equal(finalReg.workspaces[0]?.siloId, "work");
});

test("workspaceRegister canonicalizes managed-separate linked Git worktrees without duplicate rows", (t) => {
  const { registryPath } = isolateWikiWizHome(t);
  const { primaryRepo, worktreeA, worktreeB } = initGitRepoWithWorktree(t, "wos185-reg-managed-");

  const configured = storageConfigure(
    primaryRepo,
    { mode: "managed-separate" },
    undefined,
    { registryPath },
  );
  const managedVaultPath = fs.realpathSync(configured.status.vaultPath);

  const resA = workspaceRegister({ workspacePath: worktreeA }, undefined, { registryPath });
  assert.equal(resA.alreadyInitialized, true);
  assert.equal(resA.workspace.workspacePath, primaryRepo);

  const resB = workspaceRegister({ workspacePath: worktreeB }, undefined, { registryPath });
  assert.equal(resB.alreadyInitialized, true);
  assert.equal(resB.workspace.workspacePath, primaryRepo);

  const reg = readWorkspaceRegistry(registryPath).registry;
  assert.equal(reg.workspaces.length, 1);
  assert.equal(reg.workspaces[0]?.workspacePath, primaryRepo);
  assert.equal(reg.workspaces[0]?.storageMode, "managed-separate");
  assert.equal(
    fs.realpathSync(reg.workspaces[0]?.managedVaultPath ?? ""),
    managedVaultPath,
  );
});
