/**
 * DSH `auto-context` & `session-distiller` resolution for `managed-separate` vaults (`D018`, `WOS-222`).
 *
 * Verifies both hooks resolve a `managed-separate` vault from primary repo root and linked Git
 * worktree while still refusing unrelated uninitialized directories
 * (`host-runtime-must-not-climb-to-an-ancestor-vault-for`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";

import {
  createNoopLlmAdapter,
  openWorkspaceRuntime,
  resolveCanonicalProjectRoot,
  upsertStorageBinding,
  writeStorageBindings,
} from "@wikiwiz/runtime";

import {
  createWikiWizAutoContext,
  resolveAutoContextWorkspaceRoot,
} from "../../src/host/auto-context.js";
import type { DshAgentHandle, DshSessionHandle } from "../../src/contracts/dsh-sdk.js";
import {
  createDshSessionSlice,
  createWikiWizSessionDistiller,
} from "../../src/host/session-distiller.js";

const MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: wos-222-dsh-managed",
  "  name: WOS-222 DSH Managed",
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

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function initGitRepo(dir: string, message = "seed"): void {
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-222",
      "-c",
      "user.email=wos222@example.invalid",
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

interface ManagedDshFixture {
  readonly homeDir: string;
  readonly codeRepo: string;
  readonly worktree: string;
  readonly unrelatedDir: string;
  readonly vaultDir: string;
}

function createManagedDshFixture(t: TestContext): ManagedDshFixture {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos222-dsh-")));
  const prevHome = process.env["WIKIWIZ_HOME"];
  const homeDir = path.join(base, "home", ".wikiwiz");
  process.env["WIKIWIZ_HOME"] = homeDir;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
    fs.rmSync(base, { recursive: true, force: true });
  });

  const codeRepo = path.join(base, "code-repo");
  const worktree = path.join(base, "code-repo-wt");
  const unrelatedDir = path.join(base, "unrelated");
  const vaultDir = path.join(homeDir, "vaults", "wos-222-dsh-managed-deadbeef");

  fs.mkdirSync(codeRepo, { recursive: true });
  fs.writeFileSync(path.join(codeRepo, "README.md"), "# Code Repo\n", "utf8");
  initGitRepo(codeRepo);
  git(codeRepo, ["worktree", "add", "-q", "-b", "feature/dsh", worktree, "main"]);

  fs.mkdirSync(unrelatedDir, { recursive: true });

  fs.mkdirSync(path.join(vaultDir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, "wiki", "home"), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, ".wikiwiz", "config.yaml"), MANIFEST_YAML, "utf8");
  fs.writeFileSync(
    path.join(vaultDir, "wiki", "home", "home.md"),
    "---\nid: home\ntype: home\nstatus: active-truth\nowners: [john]\nscopes: [domain:dsh]\n---\n\n# Home\n\nBody.\n",
    "utf8",
  );
  initGitRepo(vaultDir, "seed vault");

  const canonical = resolveCanonicalProjectRoot(codeRepo);
  const doc = upsertStorageBinding(
    { version: 1, bindings: [] },
    {
      canonicalProjectKey: canonical.canonicalProjectKey,
      projectRoot: canonical.projectRoot,
      workspaceId: "wos-222-dsh-managed",
      isGitRepo: true,
      mode: "managed-separate",
      managedVaultPath: vaultDir,
      updatedAt: new Date().toISOString(),
    },
  );
  writeStorageBindings(doc, { homeDir });

  assert.equal(fs.existsSync(path.join(codeRepo, ".wikiwiz")), false);
  return { homeDir, codeRepo, worktree, unrelatedDir, vaultDir };
}

function makeAgent(cwd: string, sessionId: string): DshAgentHandle {
  const session: DshSessionHandle = {
    id: sessionId,
    surface: { nodes: [] },
    eventAt: () => undefined,
  };
  return {
    id: `agent-${sessionId}`,
    session,
    ctx: {
      get: (key: string) => (key === "workingDirectory" ? cwd : undefined),
      workingDirectory: cwd,
    },
  };
}

function makeDistillerSession(cwd: string, sessionId: string): DshSessionHandle {
  return {
    id: sessionId,
    cwd,
    seq: 0,
    surface: { nodes: [] },
    eventAt: () => undefined,
  };
}

describe("DSH auto-context & session-distiller managed-separate resolution (WOS-222)", () => {
  it("resolves managed-separate vault in auto-context from repo and worktree, refusing unrelated dirs", async (t) => {
    const f = createManagedDshFixture(t);
    const signal = new AbortController().signal;

    assert.equal(
      await resolveAutoContextWorkspaceRoot(makeAgent(f.codeRepo, "s1"), signal, {
        homeDir: f.homeDir,
      }),
      f.vaultDir,
    );
    assert.equal(
      await resolveAutoContextWorkspaceRoot(makeAgent(f.worktree, "s2"), signal, {
        homeDir: f.homeDir,
      }),
      f.vaultDir,
    );
    assert.equal(
      await resolveAutoContextWorkspaceRoot(makeAgent(f.unrelatedDir, "s3"), signal, {
        homeDir: f.homeDir,
      }),
      null,
    );

    const seenRoots: string[] = [];
    const runtime = createWikiWizAutoContext({
      readCatalog: (workspaceRoot) => {
        seenRoots.push(workspaceRoot);
        return {
          workspaceId: "wos-222-dsh-managed",
          workspaceName: "WOS-222 DSH Managed",
          landmineIds: [],
          decisionIds: [],
          governedScopes: ["domain:dsh"],
          scopeCounts: [],
          totalGuardrailCount: 0,
          totalLandmineCount: 0,
          totalDecisionCount: 0,
        };
      },
    });

    const next = async () => ({ kind: "enter" as const, messages: [] });
    const basePayload = {
      messages: [],
      turn: 1,
      step: 1,
      modelSelection: { provider: "test", model: "test" },
      signal,
    };
    await runtime.onPreStep({ ...basePayload, agent: makeAgent(f.codeRepo, "s-repo") }, next);
    await runtime.onPreStep({ ...basePayload, agent: makeAgent(f.worktree, "s-wt") }, next);
    await runtime.onPreStep({ ...basePayload, agent: makeAgent(f.unrelatedDir, "s-none") }, next);

    assert.deepEqual(seenRoots, [f.vaultDir, f.vaultDir]);
  });

  it("resolves managed-separate vault in session-distiller from repo and worktree, refusing unrelated dirs", async (t) => {
    const f = createManagedDshFixture(t);

    assert.equal(createDshSessionSlice(makeDistillerSession(f.codeRepo, "d1")).workspaceRoot, f.vaultDir);
    assert.equal(createDshSessionSlice(makeDistillerSession(f.worktree, "d2")).workspaceRoot, f.vaultDir);

    const distiller = createWikiWizSessionDistiller({
      openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, homeDir: f.homeDir }),
      llm: createNoopLlmAdapter(),
    });

    const repoResult = await distiller.distillSession(makeDistillerSession(f.codeRepo, "d-repo"));
    assert.equal(repoResult.workspacePath, f.vaultDir);
    assert.equal(repoResult.reason, "no-llm");

    const wtResult = await distiller.distillSession(makeDistillerSession(f.worktree, "d-wt"));
    assert.equal(wtResult.workspacePath, f.vaultDir);
    assert.equal(wtResult.reason, "no-llm");

    const unrelatedResult = await distiller.distillSession(makeDistillerSession(f.unrelatedDir, "d-none"));
    assert.equal(unrelatedResult.workspacePath, "");
    assert.equal(unrelatedResult.reason, "no-workspace");
  });
});
