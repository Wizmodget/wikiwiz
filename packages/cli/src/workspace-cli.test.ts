/**
 * CLI tests for `wikiwiz workspace add` and `wikiwiz workspace list` (`D012`, `D016`, `WOS-115`).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { renderOnboardingWorkspaceConfig } from "@wikiwiz/runtime";
import type { WorkspaceRegisterResult } from "@wikiwiz/runtime";

import type { WorkspaceListJsonResult } from "./commands/workspace.js";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

function makeTempDir(t: TestContext, prefix = "wos115-cli-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function runWorkspaceCli(
  args: readonly string[],
  options: { readonly cwd?: string; readonly wikiwizHome: string },
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: options.cwd ?? options.wikiwizHome,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...process.env,
      NO_COLOR: "1",
      WIKIWIZ_HOME: options.wikiwizHome,
    },
  });
  assert.equal(result.error, undefined, `failed to spawn CLI: ${String(result.error)}`);
  return {
    status: result.status ?? -1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe("wikiwiz workspace CLI (`D012`, `D016`, `WOS-115`)", () => {
  it("prints help for workspace, workspace add, and workspace list with exit 0", (t) => {
    const home = makeTempDir(t);

    const mainHelp = runWorkspaceCli(["workspace", "--help"], { wikiwizHome: home });
    assert.equal(mainHelp.status, 0);
    assert.match(mainHelp.stdout, /Usage: wikiwiz workspace <subcommand>/u);

    const addHelp = runWorkspaceCli(["workspace", "add", "--help"], { wikiwizHome: home });
    assert.equal(addHelp.status, 0);
    assert.match(addHelp.stdout, /Usage: wikiwiz workspace add <path>/u);

    const listHelp = runWorkspaceCli(["workspace", "list", "--help"], { wikiwizHome: home });
    assert.equal(listHelp.status, 0);
    assert.match(listHelp.stdout, /Usage: wikiwiz workspace list/u);
  });

  it("exits 2 on missing/unknown subcommands or missing path", (t) => {
    const home = makeTempDir(t);

    assert.equal(runWorkspaceCli(["workspace"], { wikiwizHome: home }).status, 2);
    assert.equal(runWorkspaceCli(["workspace", "bogus"], { wikiwizHome: home }).status, 2);
    assert.equal(runWorkspaceCli(["workspace", "add"], { wikiwizHome: home }).status, 2);
    assert.equal(
      runWorkspaceCli(["workspace", "add", home, "--silo", ""], { wikiwizHome: home }).status,
      2,
    );
  });

  it("registers initialized vaults and uninitialized folders and lists them with --json and --silo", (t) => {
    const home = makeTempDir(t, "wos115-home-");
    const vaultDir = makeTempDir(t, "wos115-vault-");
    const plainDir = makeTempDir(t, "wos115-plain-");

    fs.mkdirSync(path.join(vaultDir, ".wikiwiz"), { recursive: true });
    fs.mkdirSync(path.join(vaultDir, "wiki"), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, ".wikiwiz", "config.yaml"),
      renderOnboardingWorkspaceConfig({ workspaceId: "alpha-vault", workspaceName: "Alpha Vault" }),
      "utf8",
    );

    // 1. Register initialized vault in silo "work"
    const addVault = runWorkspaceCli(
      ["workspace", "add", vaultDir, "--silo", "work", "--name", "Alpha", "--json"],
      { wikiwizHome: home },
    );
    assert.equal(addVault.status, 0, addVault.stderr);
    const addedVault = JSON.parse(addVault.stdout) as WorkspaceRegisterResult;
    assert.equal(addedVault.registered, true);
    assert.equal(addedVault.alreadyInitialized, true);
    assert.equal(addedVault.workspace.name, "Alpha");
    assert.equal(addedVault.workspace.siloId, "work");

    // 2. Register uninitialized folder in silo "personal" (human output)
    const addPlain = runWorkspaceCli(
      ["workspace", "add", plainDir, "--silo", "personal", "--name", "Side Project"],
      { wikiwizHome: home },
    );
    assert.equal(addPlain.status, 0, addPlain.stderr);
    assert.match(addPlain.stdout, /registered "Side Project"/u);
    assert.match(addPlain.stdout, /uninitialized folder/u);
    assert.equal(fs.existsSync(path.join(plainDir, ".wikiwiz")), false);

    // 3. List all workspaces (--json)
    const listAll = runWorkspaceCli(["workspace", "list", "--json"], { wikiwizHome: home });
    assert.equal(listAll.status, 0, listAll.stderr);
    const listedAll = JSON.parse(listAll.stdout) as WorkspaceListJsonResult;
    assert.equal(listedAll.workspaces.length, 2);
    const vaultEntry = listedAll.workspaces.find(
      (ws) => fs.realpathSync(ws.workspacePath) === fs.realpathSync(vaultDir),
    );
    const plainEntry = listedAll.workspaces.find(
      (ws) => fs.realpathSync(ws.workspacePath) === fs.realpathSync(plainDir),
    );
    assert.ok(vaultEntry !== undefined);
    assert.equal(vaultEntry.initialized, true);
    assert.equal(vaultEntry.siloId, "work");
    assert.ok(plainEntry !== undefined);
    assert.equal(plainEntry.initialized, false);
    assert.equal(plainEntry.siloId, "personal");

    // 4. Filter by --silo work
    const listWork = runWorkspaceCli(["workspace", "list", "--silo", "work", "--json"], {
      wikiwizHome: home,
    });
    assert.equal(listWork.status, 0, listWork.stderr);
    const listedWork = JSON.parse(listWork.stdout) as WorkspaceListJsonResult;
    assert.equal(listedWork.workspaces.length, 1);
    assert.equal(listedWork.workspaces[0]?.name, "Alpha");

    // 5. Human-readable list output
    const listHuman = runWorkspaceCli(["workspace", "list"], { wikiwizHome: home });
    assert.equal(listHuman.status, 0, listHuman.stderr);
    assert.match(listHuman.stdout, /2 registered workspaces/u);
    assert.match(listHuman.stdout, /Alpha \[initialized\]/u);
    assert.match(listHuman.stdout, /Side Project \[uninitialized\]/u);
  });

  it("exits 1 when adding a non-existent directory", (t) => {
    const home = makeTempDir(t);
    const missing = path.join(home, "does-not-exist");
    const res = runWorkspaceCli(["workspace", "add", missing], { wikiwizHome: home });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /does not exist/u);
  });

  it("supports workspace rename and strictly non-destructive remove/unregister (D022)", (t) => {
    const home = makeTempDir(t, "wos135-cli-home-");
    const vaultDir = makeTempDir(t, "wos135-cli-vault-");

    fs.mkdirSync(path.join(vaultDir, ".wikiwiz"), { recursive: true });
    fs.mkdirSync(path.join(vaultDir, "wiki"), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, ".wikiwiz", "config.yaml"),
      renderOnboardingWorkspaceConfig({ workspaceId: "alpha-vault", workspaceName: "Alpha Vault" }),
      "utf8",
    );
    const docPath = path.join(vaultDir, "wiki", "home.md");
    fs.writeFileSync(docPath, "---\nid: home\ntype: note\nstatus: exploratory\n---\n\n# Alpha\n", "utf8");

    const renameHelp = runWorkspaceCli(["workspace", "rename", "--help"], { wikiwizHome: home });
    assert.equal(renameHelp.status, 0);
    assert.match(renameHelp.stdout, /Usage: wikiwiz workspace rename/u);

    const removeHelp = runWorkspaceCli(["workspace", "remove", "--help"], { wikiwizHome: home });
    assert.equal(removeHelp.status, 0);
    assert.match(removeHelp.stdout, /Usage: wikiwiz workspace remove/u);

    assert.equal(runWorkspaceCli(["workspace", "rename"], { wikiwizHome: home }).status, 2);
    assert.equal(runWorkspaceCli(["workspace", "remove"], { wikiwizHome: home }).status, 2);

    const addRes = runWorkspaceCli(["workspace", "add", vaultDir, "--json"], { wikiwizHome: home });
    assert.equal(addRes.status, 0, addRes.stderr);

    // Rename by workspaceId while preserving workspace.id
    const renameRes = runWorkspaceCli(
      ["workspace", "rename", "alpha-vault", "--name", "Alpha Renamed", "--json"],
      { wikiwizHome: home },
    );
    assert.equal(renameRes.status, 0, renameRes.stderr);
    const renamed = JSON.parse(renameRes.stdout) as {
      workspaceId: string;
      previousName: string;
      name: string;
    };
    assert.equal(renamed.workspaceId, "alpha-vault");
    assert.equal(renamed.previousName, "Alpha Vault");
    assert.equal(renamed.name, "Alpha Renamed");

    const listAfterRename = runWorkspaceCli(["workspace", "list", "--json"], { wikiwizHome: home });
    const listed = JSON.parse(listAfterRename.stdout) as WorkspaceListJsonResult;
    assert.equal(listed.workspaces[0]?.name, "Alpha Renamed");
    assert.equal(listed.workspaces[0]?.workspaceId, "alpha-vault");

    // Non-destructive remove (and unregister alias)
    const removeRes = runWorkspaceCli(
      ["workspace", "remove", vaultDir, "--json"],
      { wikiwizHome: home },
    );
    assert.equal(removeRes.status, 0, removeRes.stderr);
    const removed = JSON.parse(removeRes.stdout) as {
      unregistered: boolean;
      deletedFiles: boolean;
    };
    assert.equal(removed.unregistered, true);
    assert.equal(removed.deletedFiles, false);

    // Project directory, config.yaml, and wiki/home.md remain untouched on disk!
    assert.equal(fs.existsSync(docPath), true);
    assert.equal(fs.existsSync(path.join(vaultDir, ".wikiwiz", "config.yaml")), true);

    const listAfterRemove = runWorkspaceCli(["workspace", "list", "--json"], { wikiwizHome: home });
    assert.equal((JSON.parse(listAfterRemove.stdout) as WorkspaceListJsonResult).workspaces.length, 0);

    // Re-add and unregister via alias
    assert.equal(
      runWorkspaceCli(["workspace", "add", vaultDir], { wikiwizHome: home }).status,
      0,
    );
    const unregRes = runWorkspaceCli(
      ["workspace", "unregister", "--id", "alpha-vault"],
      { wikiwizHome: home },
    );
    assert.equal(unregRes.status, 0, unregRes.stderr);
    assert.match(unregRes.stdout, /removed from WikiWiz registry/u);
    assert.match(unregRes.stdout, /files deleted: none/u);
    assert.equal(fs.existsSync(docPath), true);
  });
});
