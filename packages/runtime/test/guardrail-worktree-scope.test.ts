/**
 * Per-worktree / per-session commit-gate scoping tests (`WOS-174`, `D008`, `D012`, `D013`).
 *
 * Covers the runtime half of the locked `WOS-174` seam:
 * 1. Unchecked governed edits in linked Worktree A block `git commit` / `git merge` / `git push` /
 *    `gh pr create` in Worktree A.
 * 2. The same pending edits do NOT block sibling Worktree B or the primary checkout, even when all
 *    checkouts share the unified primary `.wikiwiz/telemetry.sqlite` and `session:active` mirror.
 * 3. `recordCheck` scoped to Worktree A (explicit `worktreeScope` OR absolute path inside Worktree
 *    A) clears Worktree A's pending edit WITHOUT clearing Worktree B's or primary's pending edit for
 *    the SAME relative path (`src/app.ts`).
 * 4. `pathIsCoveredByCheckEntry` never lets a scoped linked-worktree check clear primary or sibling
 *    worktree entries.
 * 5. `hydrateFromCoverageStore` unwraps scoped `coveredPaths` back into clean `path:` selectors.
 * 6. `managed-separate` vault with 2 linked Git worktrees isolates pending edits identically with
 *    zero `.wikiwiz/` files created inside either code checkout.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";

import {
  SessionGuardrailLedger,
  WorkspaceGuardrailIndex,
  evaluatePreToolGuardrail,
  formatScopedPendingEditKey,
  pathIsCoveredByCheckEntry,
  pendingEditMatchesWorktreeScope,
  resolveWorktreeCommitGateScope,
} from "../src/guardrail.js";
import type { NormalizedPreToolCall } from "../src/contracts.js";
import {
  resolveCanonicalProjectRoot,
  writeStorageBindings,
} from "../src/vault.js";
import { createWorkspaceSessionCoverageStore, withWorkspaceTelemetry } from "../src/telemetry.js";
import type { SessionGuardrailCoveragePatch, SessionGuardrailCoverageStore } from "../src/telemetry.js";
import { normalizeWorktreeRelativePath, scopesFromWorkspacePaths } from "../src/prompts.js";
import { openWorkspaceRuntime } from "../src/runtime.js";
import { createWikiWizCheckTool } from "../src/tools/check.js";

const MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: worktree-scope-fixture",
  "  name: Worktree Scope Fixture",
  "  role: product-workspace",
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
  '    posture: "Architecture"',
  "  economy:",
  '    posture: "Execution"',
  "",
].join("\n");

const LANDMINE_SRC = [
  "---",
  "id: landmine-wt-src-guard",
  "type: landmine",
  "status: active-truth",
  "owners: [john]",
  "scopes:",
  "  - path:src/**",
  "---",
  "",
  "# Guard src/**",
  "",
  "Inspect before editing and before committing.",
  "",
].join("\n");

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

function gitCommitAll(repoDir: string, message: string): void {
  execFileSync("git", ["-C", repoDir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      repoDir,
      "-c",
      "user.name=WOS-174",
      "-c",
      "user.email=wos174@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { encoding: "utf8" },
  );
}

function seedRepoWithTwoWorktrees(t: TestContext): {
  readonly primary: string;
  readonly wtA: string;
  readonly wtB: string;
} {
  const root = makeTempDir(t, "wos174-wt-");
  const primary = path.join(root, "repo");
  const wtA = path.join(primary, ".worktrees", "wt-a");
  const wtB = path.join(primary, ".worktrees", "wt-b");
  fs.mkdirSync(primary, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", primary], { encoding: "utf8" });
  writeFile(primary, ".wikiwiz/config.yaml", MANIFEST_YAML);
  writeFile(primary, ".gitignore", ".wikiwiz/*.sqlite*\n.worktrees/\n");
  writeFile(primary, "wiki/landmines/src.md", LANDMINE_SRC);
  writeFile(primary, "src/app.ts", "export const v = 1;\n");
  gitCommitAll(primary, "seed");
  execFileSync("git", ["-C", primary, "worktree", "add", "-q", "-b", "feat/a", wtA, "main"], {
    encoding: "utf8",
  });
  execFileSync("git", ["-C", primary, "worktree", "add", "-q", "-b", "feat/b", wtB, "main"], {
    encoding: "utf8",
  });
  return {
    primary: fs.realpathSync(primary),
    wtA: fs.realpathSync(wtA),
    wtB: fs.realpathSync(wtB),
  };
}

function makeEditCall(workspacePath: string, filePath: string, sessionId = "s-1"): NormalizedPreToolCall {
  return {
    harness: "claude-code",
    sessionId,
    toolName: "Edit",
    category: "file-mutation",
    workspacePath,
    cwd: workspacePath,
    targetPaths: [filePath],
    gitAction: null,
    arguments: { file_path: filePath },
  };
}

function makeGitCall(
  workspacePath: string,
  command: string,
  gitAction: NormalizedPreToolCall["gitAction"],
  sessionId = "s-1",
): NormalizedPreToolCall {
  return {
    harness: "claude-code",
    sessionId,
    toolName: "Bash",
    category: "shell-command",
    workspacePath,
    cwd: workspacePath,
    targetPaths: [],
    command,
    gitAction,
    arguments: { command },
  };
}

/** Mimics `@wikiwiz/mcp`'s `createActiveSessionCoverageStore` reconciliation logic. */
function wrapActiveMirror(inner: SessionGuardrailCoverageStore): SessionGuardrailCoverageStore {
  const ACTIVE_KEY = "session:active";
  return {
    readCoverage: (key) => inner.readCoverage(key),
    writeCoverage(key: string, patch: SessionGuardrailCoveragePatch): void {
      inner.writeCoverage(key, patch);
      if (key === ACTIVE_KEY) {
        return;
      }
      if (patch.pendingEditPaths === undefined) {
        inner.writeCoverage(ACTIVE_KEY, patch);
        return;
      }
      const existing = inner.readCoverage(ACTIVE_KEY)?.pendingEditPaths ?? [];
      const checked = patch.coveredPaths ?? [];
      const surviving = existing.filter(
        (pendingPath) => !checked.some((entry) => pathIsCoveredByCheckEntry(pendingPath, entry)),
      );
      inner.writeCoverage(ACTIVE_KEY, {
        ...patch,
        pendingEditPaths: [...new Set([...patch.pendingEditPaths, ...surviving])],
      });
    },
    close: () => inner.close(),
  };
}

describe("WOS-174: per-worktree / per-session commit-gate isolation", () => {
  it("isolates guarded git actions across sibling worktrees and primary checkout", (t) => {
    const { primary, wtA, wtB } = seedRepoWithTwoWorktrees(t);
    const scopePrimary = resolveWorktreeCommitGateScope({ workspacePath: primary });
    const scopeA = resolveWorktreeCommitGateScope({ workspacePath: primary, worktreeRoot: wtA });
    const scopeB = resolveWorktreeCommitGateScope({ workspacePath: primary, worktreeRoot: wtB });

    const coverageStore = wrapActiveMirror(createWorkspaceSessionCoverageStore(primary));
    t.after(() => coverageStore.close());
    const ledger = new SessionGuardrailLedger({ coverageStore });
    const index = new WorkspaceGuardrailIndex();
    const sessionKey = "session:s-1";

    // Pre-edit check unlocks editing `src/app.ts`.
    ledger.recordCheck(sessionKey, {
      paths: ["src/**"],
      workspacePath: primary,
      worktreeScope: scopeA,
    });

    // Governed edit in Worktree A creates a pending edit scoped strictly to Worktree A.
    const editA = evaluatePreToolGuardrail(makeEditCall(primary, "src/app.ts"), {
      ledger,
      index,
      worktreeScope: scopeA,
    });
    assert.equal(editA.kind, "allow");

    // All four guarded Git actions are blocked in Worktree A.
    for (const [cmd, action] of [
      ["git commit -m 'a'", "git commit"],
      ["git merge main", "git merge"],
      ["git push origin feat/a", "git push"],
      ["gh pr create --title a", "gh pr create"],
    ] as const) {
      const denied = evaluatePreToolGuardrail(makeGitCall(primary, cmd, action), {
        ledger,
        index,
        worktreeScope: scopeA,
      });
      assert.equal(denied.kind, "deny", `${cmd} must be denied in Worktree A`);
      assert.equal(denied.code, "WIKIWIZ_POST_EDIT_CHECK_REQUIRED");
    }

    // Sibling Worktree B and primary checkout are NOT blocked by Worktree A's edit.
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(primary, "git commit -m 'b'", "git commit"), {
        ledger,
        index,
        worktreeScope: scopeB,
      }).kind,
      "allow",
    );
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(primary, "git commit -m 'p'", "git commit"), {
        ledger,
        index,
        worktreeScope: scopePrimary,
      }).kind,
      "allow",
    );
  });

  it("clears Worktree A via recordCheck without clearing Worktree B or primary on the same relative path", (t) => {
    const { primary, wtA, wtB } = seedRepoWithTwoWorktrees(t);
    const scopePrimary = resolveWorktreeCommitGateScope({ workspacePath: primary });
    const scopeA = resolveWorktreeCommitGateScope({ workspacePath: primary, worktreeRoot: wtA });
    const scopeB = resolveWorktreeCommitGateScope({ workspacePath: primary, worktreeRoot: wtB });

    const innerStore = createWorkspaceSessionCoverageStore(primary);
    const coverageStore = wrapActiveMirror(innerStore);
    t.after(() => coverageStore.close());
    const ledger = new SessionGuardrailLedger({ coverageStore });
    const index = new WorkspaceGuardrailIndex();
    const sessionKey = "session:s-1";

    ledger.recordCheck(sessionKey, { paths: ["src/**"], workspacePath: primary });

    // Record pending governed edits for the SAME relative path in primary, Worktree A, and Worktree B.
    assert.equal(
      evaluatePreToolGuardrail(makeEditCall(primary, "src/app.ts"), {
        ledger,
        index,
        worktreeScope: scopePrimary,
      }).kind,
      "allow",
    );
    assert.equal(
      evaluatePreToolGuardrail(makeEditCall(primary, "src/app.ts"), {
        ledger,
        index,
        worktreeScope: scopeA,
      }).kind,
      "allow",
    );
    assert.equal(
      evaluatePreToolGuardrail(makeEditCall(primary, "src/app.ts"), {
        ledger,
        index,
        worktreeScope: scopeB,
      }).kind,
      "allow",
    );

    // Clear Worktree A using an explicit `worktreeScope`.
    const clearA = ledger.recordCheck(sessionKey, {
      paths: ["src/app.ts"],
      workspacePath: primary,
      worktreeScope: scopeA,
    });
    assert.equal(clearA.clearedEdits, 1);

    // Worktree A is now allowed; Worktree B and primary remain blocked!
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(primary, "git commit -m 'a'", "git commit"), {
        ledger,
        index,
        worktreeScope: scopeA,
      }).kind,
      "allow",
    );
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(primary, "git commit -m 'b'", "git commit"), {
        ledger,
        index,
        worktreeScope: scopeB,
      }).kind,
      "deny",
    );
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(primary, "git commit -m 'p'", "git commit"), {
        ledger,
        index,
        worktreeScope: scopePrimary,
      }).kind,
      "deny",
    );

    // Active mirror must still contain primary and Worktree B, and NOT Worktree A.
    const active = innerStore.readCoverage("session:active");
    const activePending = active?.pendingEditPaths ?? [];
    assert.equal(
      activePending.some((entry) => pendingEditMatchesWorktreeScope(entry, scopeA)),
      false,
    );
    assert.equal(
      activePending.some((entry) => pendingEditMatchesWorktreeScope(entry, scopeB)),
      true,
    );
    assert.equal(
      activePending.some((entry) => pendingEditMatchesWorktreeScope(entry, scopePrimary)),
      true,
    );

    // Clearing via absolute path inside Worktree B (with NO explicit worktreeScope) infers Worktree B
    // and leaves primary intact.
    const clearB = ledger.recordCheck(sessionKey, {
      paths: [path.join(wtB, "src", "app.ts")],
      workspacePath: primary,
    });
    assert.equal(clearB.clearedEdits, 1);
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(primary, "git commit -m 'b'", "git commit"), {
        ledger,
        index,
        worktreeScope: scopeB,
      }).kind,
      "allow",
    );
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(primary, "git commit -m 'p'", "git commit"), {
        ledger,
        index,
        worktreeScope: scopePrimary,
      }).kind,
      "deny",
    );

    // Fresh ledger hydrating from SQLite preserves scoped coverage cleanly as `path:` selectors.
    const freshLedger = new SessionGuardrailLedger({ coverageStore: innerStore });
    assert.equal(
      freshLedger.isNodeCovered(sessionKey, { id: "landmine-wt-src-guard", scopes: ["path:src/**"] }),
      true,
    );
  });

  it("never allows a scoped linked-worktree check entry to match primary or sibling entries", () => {
    const scopeA = resolveWorktreeCommitGateScope({
      workspacePath: "/repo",
      worktreeRoot: "/repo/.worktrees/wt-a",
    });
    const scopeB = resolveWorktreeCommitGateScope({
      workspacePath: "/repo",
      worktreeRoot: "/repo/.worktrees/wt-b",
    });
    const scopedCheckA = formatScopedPendingEditKey("src/app.ts", scopeA);
    const scopedPendingB = formatScopedPendingEditKey("src/app.ts", scopeB);

    assert.equal(pathIsCoveredByCheckEntry(scopedCheckA, scopedCheckA), true);
    assert.equal(pathIsCoveredByCheckEntry(scopedPendingB, scopedCheckA), false);
    assert.equal(pathIsCoveredByCheckEntry("src/app.ts", scopedCheckA), false);
    // Unscoped check from canonical primary `workspace_path` matches bare relativePath.
    assert.equal(pathIsCoveredByCheckEntry(scopedCheckA, "src/app.ts"), true);
    assert.equal(pathIsCoveredByCheckEntry("src/app.ts", "src/app.ts"), true);
  });

  it("isolates linked Git worktrees in a managed-separate vault with zero .wikiwiz/ in code checkouts", (t) => {
    const root = makeTempDir(t, "wos174-ms-");
    const wikiwizHome = path.join(root, "wikiwiz-home");
    const managedVault = path.join(root, "managed-vault");
    const codeRepo = path.join(root, "code-repo");
    const wtA = path.join(root, "code-wt-a");
    const wtB = path.join(root, "code-wt-b");
    const prevHome = process.env["WIKIWIZ_HOME"];
    process.env["WIKIWIZ_HOME"] = wikiwizHome;
    t.after(() => {
      if (prevHome === undefined) {
        delete process.env["WIKIWIZ_HOME"];
      } else {
        process.env["WIKIWIZ_HOME"] = prevHome;
      }
    });

    fs.mkdirSync(managedVault, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", managedVault], { encoding: "utf8" });
    writeFile(
      managedVault,
      ".wikiwiz/config.yaml",
      MANIFEST_YAML.replace("storage:\n", "storage:\n  mode: managed-separate\n"),
    );
    writeFile(managedVault, "wiki/landmines/src.md", LANDMINE_SRC);
    gitCommitAll(managedVault, "seed managed vault");

    fs.mkdirSync(codeRepo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
    writeFile(codeRepo, "src/app.ts", "export const v = 1;\n");
    gitCommitAll(codeRepo, "seed code repo");
    execFileSync("git", ["-C", codeRepo, "worktree", "add", "-q", "-b", "feat/a", wtA, "main"], {
      encoding: "utf8",
    });
    execFileSync("git", ["-C", codeRepo, "worktree", "add", "-q", "-b", "feat/b", wtB, "main"], {
      encoding: "utf8",
    });

    const canonical = resolveCanonicalProjectRoot(codeRepo);
    writeStorageBindings(
      {
        version: 1,
        bindings: [
          {
            canonicalProjectKey: canonical.canonicalProjectKey,
            projectRoot: canonical.projectRoot,
            workspaceId: "worktree-scope-fixture",
            workspaceName: "Managed Worktree Scope Fixture",
            isGitRepo: true,
            mode: "managed-separate",
            managedVaultPath: managedVault,
            updatedAt: "2026-12-21T00:00:00.000Z",
          },
        ],
      },
      { homeDir: wikiwizHome },
    );

    const realVault = fs.realpathSync(managedVault);
    const scopeA = resolveWorktreeCommitGateScope({
      workspacePath: realVault,
      worktreeRoot: fs.realpathSync(wtA),
    });
    const scopeB = resolveWorktreeCommitGateScope({
      workspacePath: realVault,
      worktreeRoot: fs.realpathSync(wtB),
    });

    const coverageStore = wrapActiveMirror(createWorkspaceSessionCoverageStore(realVault));
    t.after(() => coverageStore.close());
    const ledger = new SessionGuardrailLedger({ coverageStore });
    const index = new WorkspaceGuardrailIndex();
    const sessionKey = "session:ms-1";

    ledger.recordCheck(sessionKey, { paths: ["src/**"], workspacePath: realVault });
    assert.equal(
      evaluatePreToolGuardrail(makeEditCall(realVault, "src/app.ts", "ms-1"), {
        ledger,
        index,
        worktreeScope: scopeA,
      }).kind,
      "allow",
    );
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(realVault, "git commit -m 'a'", "git commit", "ms-1"), {
        ledger,
        index,
        worktreeScope: scopeA,
      }).kind,
      "deny",
    );
    assert.equal(
      evaluatePreToolGuardrail(makeGitCall(realVault, "git commit -m 'b'", "git commit", "ms-1"), {
        ledger,
        index,
        worktreeScope: scopeB,
      }).kind,
      "allow",
    );

    // Zero `.wikiwiz/` files written into code repo or linked worktrees (`D018`).
    assert.equal(fs.existsSync(path.join(codeRepo, ".wikiwiz")), false);
    assert.equal(fs.existsSync(path.join(wtA, ".wikiwiz")), false);
    assert.equal(fs.existsSync(path.join(wtB, ".wikiwiz")), false);
  });
});

describe("WOS-214: .worktrees/ and .git/worktrees/ scope normalization", () => {
  it("strips linked-worktree prefixes while preserving non-worktree dot-directories", () => {
    assert.deepEqual(
      scopesFromWorkspacePaths([".worktrees/wos-204/packages/core/src/storage/fts-query.ts"]),
      [
        "path:packages/core/src/storage/fts-query.ts",
        "path:packages/core/**",
      ],
    );
    assert.deepEqual(
      scopesFromWorkspacePaths(["./.worktrees/feat-a/packages/runtime/src/prompts.ts"]),
      [
        "path:packages/runtime/src/prompts.ts",
        "path:packages/runtime/**",
      ],
    );
    assert.deepEqual(
      scopesFromWorkspacePaths([".git/worktrees/my-wt/packages/core/src/a.ts"]),
      [
        "path:packages/core/src/a.ts",
        "path:packages/core/**",
      ],
    );
    assert.equal(
      normalizeWorktreeRelativePath(".worktrees/wos-204/packages/core/src/a.ts"),
      "packages/core/src/a.ts",
    );
    // Non-worktree dot-directories remain intact.
    assert.deepEqual(scopesFromWorkspacePaths([".github/workflows/release.yml"]), [
      "path:.github/workflows/release.yml",
      "path:.github/workflows/**",
    ]);
    assert.deepEqual(scopesFromWorkspacePaths([".wikiwiz/config.yaml"]), [
      "path:.wikiwiz/config.yaml",
      "path:.wikiwiz/**",
    ]);
    assert.deepEqual(scopesFromWorkspacePaths([".cursor/rules/style.mdc"]), [
      "path:.cursor/rules/style.mdc",
      "path:.cursor/rules/**",
    ]);
  });

  it("matches canonical guardrails in live wikiwiz_check and avoids spurious .worktrees/ context_misses", async (t) => {
    const { primary } = seedRepoWithTwoWorktrees(t);
    const ledger = new SessionGuardrailLedger();
    const checkTool = createWikiWizCheckTool({
      openRuntime: (wp) => openWorkspaceRuntime({ workspacePath: wp, mode: "worktree" }),
      resolveLedger: () => ledger,
    });
    const ctx = {
      workspacePath: primary,
      sessionId: "wos214-check",
      signal: new AbortController().signal,
    };

    const byPath = await checkTool.execute(
      {
        paths: [".worktrees/feat-x/src/a.ts"],
        plan_summary: "Update src/a.ts inside linked worktree",
        workspace_path: primary,
      },
      ctx,
    );
    assert.equal(byPath.value.status, "review-constraints");
    assert.deepEqual(byPath.value.resolvedScopes, ["path:src/a.ts", "path:src/**"]);
    assert.equal(
      byPath.value.constraints.some((c) => c.nodeId === "landmine-wt-src-guard"),
      true,
    );
    assert.equal(byPath.value.contextMissRecorded, undefined);

    const byScope = await checkTool.execute(
      {
        scopes: ["path:.worktrees/feat-x/src/**", "path:.git/worktrees/feat-y/src/**"],
        plan_summary: "Audit src/** via explicit worktree-prefixed scopes",
        workspace_path: primary,
      },
      ctx,
    );
    assert.equal(byScope.value.status, "review-constraints");
    assert.deepEqual(byScope.value.resolvedScopes, ["path:src/**"]);
    assert.equal(
      byScope.value.constraints.some((c) => c.nodeId === "landmine-wt-src-guard"),
      true,
    );
    assert.equal(byScope.value.contextMissRecorded, undefined);

    const recordedMisses = withWorkspaceTelemetry(primary, (handle) =>
      handle.telemetryStore.listUnresolvedContextMisses(50),
    );
    assert.equal(
      (recordedMisses ?? []).some((miss) =>
        miss.requestedScopes.some((scope) => scope.includes(".worktrees/")),
      ),
      false,
    );
  });
});
