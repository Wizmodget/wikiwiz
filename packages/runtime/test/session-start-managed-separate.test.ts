/**
 * `evaluateSessionStartTripwire` for `D018` `managed-separate` vaults (`WOS-187`).
 *
 * Verifies that `SessionStart` resolves a `managed-separate` vault from both the primary code
 * repository root and a linked Git worktree (with zero pointer files in the code repo), stays
 * within the `D008` `<= 250`-token Tripwire Map ceiling, fails open (`noop`) outside initialized
 * vaults, and never touches the real `~/.wikiwiz`.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";

import {
  SESSION_START_TRIPWIRE_MAX_TOKENS,
  evaluateSessionStartTripwire,
} from "../src/distill/session-start.js";
import {
  deriveManagedVaultPath,
  resolveCanonicalProjectRoot,
  writeStorageBindings,
} from "../src/vault.js";

const MANAGED_MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: managed-session-start",
  "  name: Managed Fixture",
  "  role: product-workspace",
  "  nodes_dir: wiki",
  "storage:",
  "  mode: managed-separate",
  "  canonical_ref: refs/heads/main",
  "  derived_index: .wikiwiz/index.sqlite",
  "  staging_store: .wikiwiz/staging.sqlite",
  "  telemetry_store: .wikiwiz/telemetry.sqlite",
  "ontology:",
  "  packs:",
  "    - wizos-core-v1",
  "model_tiers:",
  "  frontier:",
  '    posture: "Architecture"',
  "  economy:",
  '    posture: "Execution"',
  "",
].join("\n");

function gitCommitAll(dir: string, message: string): string {
  execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-187",
      "-c",
      "user.email=wos187@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { encoding: "utf8" },
  );
  return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function seedManagedSeparateFixture(t: TestContext): {
  readonly homeDir: string;
  readonly wikiwizHome: string;
  readonly codeRepo: string;
  readonly worktreeDir: string;
  readonly managedVault: string;
  readonly outsideDir: string;
} {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos187-managed-")));
  const homeDir = path.join(root, "home");
  const wikiwizHome = path.join(homeDir, ".wikiwiz");
  const codeRepo = path.join(root, "code-repo");
  const worktreeDir = path.join(root, "external-worktrees", "feature-branch");
  const outsideDir = path.join(root, "outside");

  fs.mkdirSync(wikiwizHome, { recursive: true });
  fs.mkdirSync(codeRepo, { recursive: true });
  fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const prevHome = process.env["HOME"];
  const prevWikiWizHome = process.env["WIKIWIZ_HOME"];
  process.env["HOME"] = homeDir;
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["HOME"];
    } else {
      process.env["HOME"] = prevHome;
    }
    if (prevWikiWizHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevWikiWizHome;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Code repository with zero `.wikiwiz/` or `wiki/` pointer files (`D018`).
  fs.writeFileSync(path.join(codeRepo, "README.md"), "# Managed Code Repo\n", "utf8");
  execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
  gitCommitAll(codeRepo, "seed code repo");

  // Linked Git worktree outside the primary repo (mirrors `~/.gemini/antigravity/worktrees/...`).
  execFileSync("git", ["-C", codeRepo, "worktree", "add", "-q", worktreeDir, "-b", "feature-branch"], {
    encoding: "utf8",
  });
  fs.writeFileSync(path.join(worktreeDir, "feature.txt"), "branch change\n", "utf8");
  gitCommitAll(worktreeDir, "feature commit");

  const canonical = resolveCanonicalProjectRoot(codeRepo);
  const managedVault = deriveManagedVaultPath(
    canonical.projectRoot,
    "managed-session-start",
    canonical.canonicalProjectKey,
    { homeDir: wikiwizHome },
  );

  // Separate Git-backed managed vault under `$WIKIWIZ_HOME/vaults/...`.
  fs.mkdirSync(path.join(managedVault, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(managedVault, "wiki", "home"), { recursive: true });
  fs.mkdirSync(path.join(managedVault, "wiki", "landmine"), { recursive: true });
  fs.writeFileSync(path.join(managedVault, ".wikiwiz", "config.yaml"), MANAGED_MANIFEST_YAML, "utf8");
  fs.writeFileSync(
    path.join(managedVault, ".gitignore"),
    [".wikiwiz/*.sqlite", ".wikiwiz/*.sqlite-shm", ".wikiwiz/*.sqlite-wal", ""].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(managedVault, "wiki", "home", "home.md"),
    [
      "---",
      "id: home",
      "type: home",
      "status: active-truth",
      "owners: [john]",
      "scopes:",
      "  - domain:managed",
      "---",
      "",
      "# Home",
      "",
      "Confidential body prose that must never appear in the SessionStart map.",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(managedVault, "wiki", "landmine", "landmine-zero-pointers.md"),
    [
      "---",
      "id: landmine-zero-pointers",
      "type: landmine",
      "status: active-truth",
      "owners: [john]",
      "scopes:",
      "  - path:src/**",
      "---",
      "",
      "# Zero pointers",
      "",
      "Never write `.wikiwiz/` inside the code repository.",
      "",
    ].join("\n"),
    "utf8",
  );
  execFileSync("git", ["init", "-q", "-b", "main", managedVault], { encoding: "utf8" });
  gitCommitAll(managedVault, "seed managed vault");

  writeStorageBindings(
    {
      version: 1,
      bindings: [
        {
          canonicalProjectKey: canonical.canonicalProjectKey,
          projectRoot: canonical.projectRoot,
          workspaceId: "managed-session-start",
          workspaceName: "Managed Fixture",
          isGitRepo: true,
          mode: "managed-separate",
          managedVaultPath: managedVault,
          updatedAt: "2026-12-21T00:00:00.000Z",
        },
      ],
    },
    { homeDir: wikiwizHome },
  );

  return { homeDir, wikiwizHome, codeRepo, worktreeDir, managedVault, outsideDir };
}

test("evaluateSessionStartTripwire resolves managed-separate vaults from primary root and linked worktree", (t) => {
  const fixture = seedManagedSeparateFixture(t);

  const primary = evaluateSessionStartTripwire({ workspacePath: fixture.codeRepo });
  assert.equal(primary.kind, "inject");
  assert.equal(primary.workspaceId, "managed-session-start");
  assert.equal(primary.workspacePath, fixture.managedVault);
  assert.ok(primary.tokensUsed <= SESSION_START_TRIPWIRE_MAX_TOKENS);
  assert.match(primary.tripwireMarkdown, /WikiWiz tripwire map \(Managed Fixture\)/u);
  assert.match(primary.tripwireMarkdown, /landmine-zero-pointers/u);
  assert.doesNotMatch(primary.tripwireMarkdown, /Confidential body prose/u);

  const worktree = evaluateSessionStartTripwire({ cwd: fixture.worktreeDir });
  assert.equal(worktree.kind, "inject");
  assert.equal(worktree.workspaceId, "managed-session-start");
  assert.equal(worktree.workspacePath, fixture.managedVault);
  assert.equal(worktree.mapDigest, primary.mapDigest);
  assert.ok(worktree.tokensUsed <= SESSION_START_TRIPWIRE_MAX_TOKENS);

  // Zero code-repo pointer files invariant (`D018`).
  assert.equal(fs.existsSync(path.join(fixture.codeRepo, ".wikiwiz")), false);
  assert.equal(fs.existsSync(path.join(fixture.worktreeDir, ".wikiwiz")), false);
});

test("evaluateSessionStartTripwire returns noop outside vaults and when managed vault manifest is missing", (t) => {
  const fixture = seedManagedSeparateFixture(t);

  const outside = evaluateSessionStartTripwire({ workspacePath: fixture.outsideDir });
  assert.deepEqual(outside, { kind: "noop", reason: "outside-wikiwiz-vault" });

  // Remove the managed vault manifest; a dangling binding must fail open to `noop`.
  fs.rmSync(path.join(fixture.managedVault, ".wikiwiz", "config.yaml"));
  const dangling = evaluateSessionStartTripwire({ workspacePath: fixture.codeRepo });
  assert.deepEqual(dangling, { kind: "noop", reason: "outside-wikiwiz-vault" });
});
