/**
 * Host working-directory resolution (`WOS-20B`, `test/host/workspace-resolution.test.ts`).
 *
 * DSH `0.2.2-rc.1` registers `WorkingDirectoryService` (`@deepseek-ai/dsh-working-directory`)
 * under the Cordis name `"workingDirectory"`, so a live tool exec context's
 * `agent.ctx.get("workingDirectory")` returns a SERVICE INSTANCE — not a string. The Host must
 * therefore `await service.ensure(exec.agent, exec.signal)` before opening a runtime; the old
 * synchronous string read silently produced `""` inside real agent sessions.
 *
 * This suite locks the audited resolution matrix:
 *
 * 1. explicit `workspace_path` override wins and never touches the service;
 * 2. live-style `{ ensure(agent, signal) }` service from `ctx.get` and `ctx.workingDirectory`;
 * 3. plain-string `ctx.get("workingDirectory")` and `ctx.workingDirectory` unit-test mocks;
 * 4. blank / non-absolute / non-string `ensure()` results fall through to the locked
 *    `BAD_REQUEST`; `ensure()` failures propagate; a hostile `ctx.get` never crashes resolution;
 * 5. `exec.signal` aborts before and after the await;
 * 6. all four real model-facing tool definitions execute with `workspace_path` omitted when the
 *    fake context provides a live-style service (called with the exact agent handle + signal).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { createVaultReadProvider } from "@wikiwiz/core";
import type { CanonicalVaultRootResolver, GitTreeReadOptions } from "@wikiwiz/core";
import type {
  DshAgentContext,
  DshAgentHandle,
  DshAgentWorkingDirectory,
  DshHostContext,
  DshToolDefinition,
  DshToolExecutionContext,
  DshToolsService,
  DshWorkingDirectoryService,
} from "../../src/contracts/dsh-sdk.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import {
  HOST_RPC_READ_MODE,
  HOST_TOOL_READ_MODE,
  defaultOverlayDirtyPrimaryWorktree,
  findNearestVaultRoot,
  openWorkspaceRuntime,
  resolveCanonicalWorkspaceRoot,
} from "@wikiwiz/runtime/runtime.js";
import { resolveToolWorkspacePath } from "../../src/host/agent-workspace.js";
import { registerWikiWizHostTools } from "../../src/host/tools.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { VaultFixture } from "./helpers/vault-fixture.js";

/** Locked no-workspace error message (must stay byte-identical to the WOS-5 contract). */
const NO_WORKSPACE_MESSAGE =
  "WikiWiz tool requires a workspace: set an explicit `workspace_path` or run inside an agent session with a working directory.";

// ============================================================================
// Fakes & helpers
// ============================================================================

type AnyTool = DshToolDefinition<any, any>;

interface FakeHost {
  readonly ctx: DshHostContext;
  tool(name: string): AnyTool;
}

function createFakeHost(): FakeHost {
  const registered = new Map<string, AnyTool>();
  const registry: DshToolsService = {
    register<TArgs = any, TResult = any>(
      definition: DshToolDefinition<TArgs, TResult>,
    ) {
      const entry = definition as unknown as AnyTool;
      registered.set(entry.name, entry);
      return () => {
        registered.delete(entry.name);
      };
    },
  };
  const ctx: DshHostContext = { tools: registry };
  return {
    ctx,
    tool(name: string): AnyTool {
      const found = registered.get(name);
      assert.ok(found, `tool not registered: ${name}`);
      return found;
    },
  };
}

interface EnsureCall {
  readonly agent: DshAgentHandle;
  readonly signal: AbortSignal;
}

/** Live-style service fake that records every `ensure(agent, signal)` invocation. */
function createRecordingService(
  impl: (agent: DshAgentHandle, signal: AbortSignal) => Promise<string> | string,
  calls: EnsureCall[] = [],
): DshWorkingDirectoryService {
  return {
    async ensure(agent, signal) {
      calls.push({ agent, signal });
      return impl(agent, signal);
    },
  };
}

function makeAgentContext(value: DshAgentWorkingDirectory | undefined): DshAgentContext {
  const get = ((key: string) =>
    key === "workingDirectory" ? value : undefined) as DshAgentContext["get"];
  return { get };
}

function makePropertyContext(
  value: DshAgentWorkingDirectory | undefined,
): DshAgentContext {
  const get = ((_key: string) => undefined) as DshAgentContext["get"];
  return { get, ...(value !== undefined ? { workingDirectory: value } : {}) };
}

function makeThrowingGetContext(
  propertyValue: DshAgentWorkingDirectory | undefined,
): DshAgentContext {
  const get = ((_key: string): never => {
    throw new Error("ctx.get exploded");
  }) as DshAgentContext["get"];
  return { get, ...(propertyValue !== undefined ? { workingDirectory: propertyValue } : {}) };
}

interface MakeExecOptions {
  readonly agentContext?: DshAgentContext;
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
}

function makeExec(options: MakeExecOptions = {}): DshToolExecutionContext {
  const signal = options.signal ?? new AbortController().signal;
  const agentContext = options.agentContext;
  if (agentContext === undefined) {
    return { signal };
  }
  const agent: DshAgentHandle = {
    ...(options.agentId !== undefined ? { id: options.agentId } : {}),
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    ctx: agentContext,
  };
  return { signal, agent };
}

function makeFixture(t: { after(fn: () => void): void }): VaultFixture {
  const fixture = createVaultFixture({ workspaceId: "fixture-workspace" });
  t.after(() => fixture.cleanup());
  return fixture;
}

function expectHostErrorCode(error: unknown, code: WikiWizHostError["code"]): true {
  assert.ok(error instanceof WikiWizHostError, `expected WikiWizHostError, got ${String(error)}`);
  assert.equal(error.code, code);
  return true;
}

function expectNoWorkspaceError(error: unknown): true {
  expectHostErrorCode(error, "BAD_REQUEST");
  assert.equal((error as WikiWizHostError).message, NO_WORKSPACE_MESSAGE);
  return true;
}

function expectAbortError(error: unknown): true {
  assert.equal((error as { name?: unknown }).name, "AbortError");
  return true;
}

/** Valid `proposals_submit` args (the tool stages into the fixture's staging sidecar). */
const PROPOSAL_ARGS = {
  operation: "create-node",
  target_node_id: "landmine-service-resolution",
  candidate_node_type: "landmine",
  candidate_epistemic_status: "exploratory",
  target_relative_path: "wiki/landmines/landmine-service-resolution.md",
  proposed_markdown:
    "---\nid: landmine-service-resolution\ntype: landmine\nstatus: exploratory\nowners: [john]\n---\n\n# Service resolution landmine\n\nStaged by WOS-20B.\n",
  rationale: "Proves proposals_submit resolves its workspace from the live WorkingDirectoryService.",
} as const;

// ============================================================================
// 1. resolveToolWorkspacePath — agent working-directory sources
// ============================================================================

describe("resolveToolWorkspacePath working-directory resolution", () => {
  it("prefers an explicit workspace_path override and never calls ensure()", async (t) => {
    const fixture = makeFixture(t);
    const calls: EnsureCall[] = [];
    const service = createRecordingService(() => {
      throw new Error("ensure() must not run when workspace_path is explicit");
    }, calls);
    const exec = makeExec({ agentContext: makeAgentContext(service) });

    const resolved = await resolveToolWorkspacePath(exec, fixture.root);

    assert.equal(resolved, path.resolve(fixture.root));
    assert.equal(calls.length, 0);
  });

  it("awaits a live-style WorkingDirectoryService from ctx.get and forwards the agent handle + signal", async (t) => {
    const fixture = makeFixture(t);
    const calls: EnsureCall[] = [];
    const service = createRecordingService(() => fixture.root, calls);
    const exec = makeExec({
      agentContext: makeAgentContext(service),
      agentId: "agent-live",
      sessionId: "session-live",
    });

    const resolved = await resolveToolWorkspacePath(exec, undefined);

    assert.equal(resolved, path.resolve(fixture.root));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.agent, exec.agent, "ensure() must receive the exact tool exec agent handle");
    assert.equal(calls[0]?.signal, exec.signal, "ensure() must receive the exact tool exec signal");
  });

  it("awaits a live-style service exposed only through the ctx.workingDirectory accessor", async (t) => {
    const fixture = makeFixture(t);
    const calls: EnsureCall[] = [];
    const service = createRecordingService(() => fixture.root, calls);
    const exec = makeExec({ agentContext: makePropertyContext(service) });

    assert.equal(await resolveToolWorkspacePath(exec, undefined), path.resolve(fixture.root));
    assert.equal(calls.length, 1);
  });

  it("resolves a plain string from ctx.get(\"workingDirectory\")", async () => {
    const exec = makeExec({ agentContext: makeAgentContext("/tmp/wikiwiz-agent-workspace") });
    assert.equal(
      await resolveToolWorkspacePath(exec, undefined),
      path.resolve("/tmp/wikiwiz-agent-workspace"),
    );
  });

  it("resolves the ctx.workingDirectory sync accessor for string mocks", async () => {
    const exec = makeExec({
      agentContext: makePropertyContext("/tmp/wikiwiz-property-workspace"),
    });
    assert.equal(
      await resolveToolWorkspacePath(exec, undefined),
      path.resolve("/tmp/wikiwiz-property-workspace"),
    );
  });

  it("falls back to ctx.workingDirectory when ctx.get throws", async () => {
    const exec = makeExec({
      agentContext: makeThrowingGetContext("/tmp/wikiwiz-fallback-workspace"),
    });
    assert.equal(
      await resolveToolWorkspacePath(exec, undefined),
      path.resolve("/tmp/wikiwiz-fallback-workspace"),
    );
  });
});

// ============================================================================
// 2. resolveToolWorkspacePath — invalid / failing sources
// ============================================================================

describe("resolveToolWorkspacePath invalid working-directory sources", () => {
  it("surfaces the locked BAD_REQUEST when ensure() resolves a blank path", async () => {
    const service = createRecordingService(() => Promise.resolve("   "));
    const exec = makeExec({ agentContext: makeAgentContext(service) });
    await assert.rejects(resolveToolWorkspacePath(exec, undefined), expectNoWorkspaceError);
  });

  it("surfaces the locked BAD_REQUEST when ensure() resolves a non-absolute path", async () => {
    const service = createRecordingService(() => Promise.resolve("relative/wikiwiz-workspace"));
    const exec = makeExec({ agentContext: makeAgentContext(service) });
    await assert.rejects(resolveToolWorkspacePath(exec, undefined), expectNoWorkspaceError);
  });

  it("surfaces the locked BAD_REQUEST when ensure() resolves a non-string value", async () => {
    const service: DshWorkingDirectoryService = {
      ensure: () => Promise.resolve(42 as unknown as string),
    };
    const exec = makeExec({ agentContext: makeAgentContext(service) });
    await assert.rejects(resolveToolWorkspacePath(exec, undefined), expectNoWorkspaceError);
  });

  it("surfaces the locked BAD_REQUEST for a blank string ctx value", async () => {
    const exec = makeExec({ agentContext: makeAgentContext("  ") });
    await assert.rejects(resolveToolWorkspacePath(exec, undefined), expectNoWorkspaceError);
  });

  it("surfaces the locked BAD_REQUEST when no agent handle is available", async () => {
    await assert.rejects(resolveToolWorkspacePath(makeExec(), undefined), expectNoWorkspaceError);
  });

  it("surfaces the locked BAD_REQUEST when the agent context exposes no working directory", async () => {
    const exec = makeExec({ agentContext: makeAgentContext(undefined) });
    await assert.rejects(resolveToolWorkspacePath(exec, undefined), expectNoWorkspaceError);
  });

  it("propagates ensure() failures unchanged instead of swallowing them", async () => {
    const failure = new Error("working-directory service unavailable");
    const service = createRecordingService(() => Promise.reject(failure));
    const exec = makeExec({ agentContext: makeAgentContext(service) });
    await assert.rejects(
      resolveToolWorkspacePath(exec, undefined),
      (error: unknown) => error === failure,
    );
  });
});

// ============================================================================
// 3. resolveToolWorkspacePath — cancellation
// ============================================================================

describe("resolveToolWorkspacePath cancellation", () => {
  it("throws AbortError before calling ensure() when the signal is already aborted", async (t) => {
    const fixture = makeFixture(t);
    const controller = new AbortController();
    controller.abort();
    const calls: EnsureCall[] = [];
    const service = createRecordingService(() => fixture.root, calls);
    const exec = makeExec({
      agentContext: makeAgentContext(service),
      signal: controller.signal,
    });

    await assert.rejects(resolveToolWorkspacePath(exec, undefined), expectAbortError);
    assert.equal(calls.length, 0);
  });

  it("throws AbortError when the signal aborts while ensure() is in flight", async (t) => {
    const fixture = makeFixture(t);
    const controller = new AbortController();
    const calls: EnsureCall[] = [];
    const service = createRecordingService(() => {
      controller.abort();
      return fixture.root;
    }, calls);
    const exec = makeExec({
      agentContext: makeAgentContext(service),
      signal: controller.signal,
    });

    await assert.rejects(resolveToolWorkspacePath(exec, undefined), expectAbortError);
    assert.equal(calls.length, 1, "ensure() ran, but its post-await result must not be trusted");
  });
});

// ============================================================================
// 4. Real model-facing tools with workspace_path omitted
// ============================================================================

describe("model-facing tools resolve from the live WorkingDirectoryService", () => {
  it("executes all four tools with workspace_path omitted through a live-style service", async (t) => {
    const fixture = makeFixture(t);
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const calls: EnsureCall[] = [];
    const service = createRecordingService(() => Promise.resolve(fixture.root), calls);
    const exec = makeExec({
      agentContext: makeAgentContext(service),
      agentId: "agent-live",
      sessionId: "session-live",
    });

    const checkResult = await host
      .tool("wikiwiz_check")
      .execute({ scopes: ["domain:context"], plan_summary: "live workspace check", include_context: true }, exec);
    assert.equal(checkResult.workspaceId, "fixture-workspace");
    assert.equal(checkResult.sourceRef, "refs/heads/main");
    assert.ok(checkResult.checklistMarkdown.length > 0);

    const readResult = await host
      .tool("node_read")
      .execute({ node_id: "principle-context-first", resolution: "L0" }, exec);
    assert.equal(readResult.found, true);
    assert.equal(readResult.nodeId, "principle-context-first");

    const impactResult = await host.tool("graph_impact").execute({}, exec);
    assert.equal(impactResult.workspaceId, "fixture-workspace");
    assert.equal(impactResult.nodes.length, fixture.nodes.length);

    const proposalResult = await host.tool("proposals_submit").execute(PROPOSAL_ARGS, exec);
    assert.equal(proposalResult.status, "pending");
    assert.equal(proposalResult.targetNodeId, "landmine-service-resolution");

    assert.equal(calls.length, 4, "each tool must resolve its workspace exactly once");
    for (const call of calls) {
      assert.equal(call.agent, exec.agent);
      assert.equal(call.signal, exec.signal);
    }
  });

  it("surfaces an ensure() rejection as the tool error, not a crash", async (t) => {
    makeFixture(t);
    const failure = new Error("working-directory service unavailable");
    const host = createFakeHost();
    registerWikiWizHostTools(host.ctx);
    const service: DshWorkingDirectoryService = {
      ensure: () => Promise.reject(failure),
    };
    const exec = makeExec({ agentContext: makeAgentContext(service) });

    await assert.rejects(
      host.tool("node_read").execute({ node_id: "principle-context-first" }, exec),
      (error: unknown) => error === failure,
    );
  });
});

// ============================================================================
// Canonical primary-vault routing (`D008`, `WOS-53`)
// ============================================================================

/** Deterministic temp root that is already `realpath`-canonical (macOS `/var` -> `/private/var`). */
function canonicalTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
}

/** Runs `git -C <cwd> ...` with a fixed identity so offline fixtures never touch global config. */
function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync(
    "git",
    [
      "-C",
      cwd,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.name=WikiWiz Fixture",
      "-c",
      "user.email=wikiwiz-fixture@example.com",
      ...args,
    ],
    { encoding: "utf8" },
  ).trim();
}

/**
 * Reference `D008` resolver (`resolveCanonicalVaultRoot` semantics) used to prove the **Host**
 * wiring. The production implementation lives in `@wikiwiz/core` (`WOS-52`); this double performs
 * the same `--git-common-dir` check against a real linked worktree.
 */
function makeWorktreeAwareResolver(): CanonicalVaultRootResolver {
  return (candidateDir: string): string | null => {
    const nearest = findNearestVaultRoot(candidateDir);
    if (nearest === null) {
      return null;
    }
    try {
      const commonDir = runGit(nearest, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
      const primaryRoot = path.dirname(commonDir);
      if (primaryRoot !== nearest && fs.existsSync(path.join(primaryRoot, ".wikiwiz", "config.yaml"))) {
        return fs.realpathSync(primaryRoot);
      }
    } catch {
      // Not a Git repo: the nearest vault root is canonical.
    }
    return fs.realpathSync(nearest);
  };
}

interface LinkedWorktreeFixture {
  readonly primary: VaultFixture;
  readonly worktreePath: string;
  cleanup(): void;
}

/** Real primary vault + one real `git worktree` checkout inside a sibling directory. */
function makeLinkedWorktreeFixture(): LinkedWorktreeFixture {
  const primary = createVaultFixture({
    root: canonicalTempDir("wikiwiz-primary-"),
    workspaceId: "linked-vault",
    name: "Linked Vault",
  });
  const worktreePath = path.join(path.dirname(primary.root), `wt-${path.basename(primary.root)}`);
  runGit(primary.root, ["worktree", "add", "-q", worktreePath, "-b", "feature/wos-53", "main"]);
  return {
    primary,
    worktreePath,
    cleanup(): void {
      try {
        runGit(primary.root, ["worktree", "remove", "--force", worktreePath]);
      } catch {
        // Best effort: the primary cleanup below removes the whole tree anyway.
      }
      primary.cleanup();
      fs.rmSync(worktreePath, { recursive: true, force: true });
    },
  };
}

describe("canonical primary-vault routing inside linked worktrees (`D008` / `WOS-53`)", () => {
  it("opens every sidecar in the primary vault when the workspace is a `.worktrees/*` checkout", (t) => {
    const linked = makeLinkedWorktreeFixture();
    t.after(() => linked.cleanup());

    const runtime = openWorkspaceRuntime({
      workspacePath: linked.worktreePath,
      mode: HOST_TOOL_READ_MODE,
      resolveCanonicalVaultRoot: makeWorktreeAwareResolver(),
    });
    t.after(() => runtime.close());

    assert.equal(
      runtime.requestedWorkspacePath,
      fs.realpathSync(linked.worktreePath),
      "the caller's directory stays observable",
    );
    assert.equal(runtime.workspacePath, fs.realpathSync(linked.primary.root));
    assert.equal(runtime.overlayDirtyPrimaryWorktree, true, "tools overlay dirty primary edits");

    const prepared = runtime.prepare();
    assert.equal(prepared.snapshot.manifest.workspace.id, "linked-vault");
    for (const sidecar of ["index.sqlite", "staging.sqlite", "telemetry.sqlite"]) {
      assert.ok(
        fs.existsSync(path.join(linked.primary.root, ".wikiwiz", sidecar)),
        `primary vault must own ${sidecar}`,
      );
      assert.equal(
        fs.existsSync(path.join(linked.worktreePath, ".wikiwiz", sidecar)),
        false,
        `${sidecar} must never fragment into the worktree`,
      );
    }
  });

  it("hands the vault reader the canonical root, git-ref mode and dirty-overlay flag", (t) => {
    const linked = makeLinkedWorktreeFixture();
    t.after(() => linked.cleanup());

    const canonicalReader = createVaultReadProvider();
    const calls: GitTreeReadOptions[] = [];
    const runtime = openWorkspaceRuntime({
      workspacePath: linked.worktreePath,
      mode: HOST_TOOL_READ_MODE,
      vaultSource: {
        readSnapshot: (options) => {
          calls.push(options);
          return canonicalReader.readSnapshot(options);
        },
      },
      resolveCanonicalVaultRoot: makeWorktreeAwareResolver(),
    });
    t.after(() => runtime.close());

    runtime.readSnapshot();
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.workspaceRoot, fs.realpathSync(linked.primary.root));
    assert.equal(calls[0]!.mode, HOST_TOOL_READ_MODE);
    assert.equal(calls[0]!.overlayDirtyPrimaryWorktree, true);
  });

  it("uses the vault reader's own `resolveCanonicalVaultRoot` seam when one is exposed", (t) => {
    const linked = makeLinkedWorktreeFixture();
    t.after(() => linked.cleanup());

    const canonicalReader = createVaultReadProvider();
    const resolver = makeWorktreeAwareResolver();
    const calls: GitTreeReadOptions[] = [];
    const runtime = openWorkspaceRuntime({
      workspacePath: linked.worktreePath,
      mode: HOST_TOOL_READ_MODE,
      // Production shape after `WOS-52`: the provider itself owns the resolver (`D008` seam).
      vaultSource: {
        readSnapshot: (options) => {
          calls.push(options);
          return canonicalReader.readSnapshot(options);
        },
        resolveCanonicalVaultRoot: resolver,
      },
    });
    t.after(() => runtime.close());

    assert.equal(runtime.workspacePath, fs.realpathSync(linked.primary.root));
    runtime.readSnapshot();
    assert.equal(calls[0]!.workspaceRoot, fs.realpathSync(linked.primary.root));
  });

  it("keeps the requested vault root when no worktree indirection exists", (t) => {
    const fixture = createVaultFixture({ root: canonicalTempDir("wikiwiz-plain-") });
    t.after(() => fixture.cleanup());

    const runtime = openWorkspaceRuntime({
      workspacePath: fixture.root,
      mode: HOST_TOOL_READ_MODE,
      resolveCanonicalVaultRoot: makeWorktreeAwareResolver(),
    });
    t.after(() => runtime.close());

    assert.equal(runtime.workspacePath, fs.realpathSync(fixture.root));
    assert.equal(runtime.prepare().snapshot.manifest.workspace.id, path.basename(fixture.root));
  });

  it("never upgrades an arbitrary directory to an ancestor vault it was not handed", (t) => {
    const fixture = createVaultFixture({ root: canonicalTempDir("wikiwiz-nested-") });
    t.after(() => fixture.cleanup());
    const nested = path.join(fixture.root, "packages", "core", "src");
    fs.mkdirSync(nested, { recursive: true });

    const runtime = openWorkspaceRuntime({
      workspacePath: nested,
      mode: HOST_TOOL_READ_MODE,
      resolveCanonicalVaultRoot: makeWorktreeAwareResolver(),
    });
    t.after(() => runtime.close());

    // The runtime owns exactly the workspace it was handed; vault *discovery* belongs to
    // `resolveAutoContextWorkspaceRoot` / the session distiller (see `auto-context.test.ts`).
    assert.equal(runtime.workspacePath, nested);
    assert.throws(() => runtime.prepare(), /config\.yaml|manifest|MISSING_MANIFEST/iu);
  });

  it("defaults the dirty-overlay flag per read mode and honours an explicit opt-out", (t) => {
    const fixture = createVaultFixture({ root: canonicalTempDir("wikiwiz-overlay-") });
    t.after(() => fixture.cleanup());

    assert.equal(defaultOverlayDirtyPrimaryWorktree(HOST_TOOL_READ_MODE), true);
    assert.equal(defaultOverlayDirtyPrimaryWorktree(HOST_RPC_READ_MODE), false);

    const toolRuntime = openWorkspaceRuntime({
      workspacePath: fixture.root,
      mode: HOST_TOOL_READ_MODE,
    });
    t.after(() => toolRuntime.close());
    assert.equal(toolRuntime.overlayDirtyPrimaryWorktree, true);

    const optOut = openWorkspaceRuntime({
      workspacePath: fixture.root,
      mode: HOST_TOOL_READ_MODE,
      overlayDirtyPrimaryWorktree: false,
    });
    t.after(() => optOut.close());
    assert.equal(optOut.overlayDirtyPrimaryWorktree, false);

    const rpcRuntime = openWorkspaceRuntime({
      workspacePath: fixture.root,
      mode: HOST_RPC_READ_MODE,
    });
    t.after(() => rpcRuntime.close());
    assert.equal(rpcRuntime.overlayDirtyPrimaryWorktree, false);
  });

  it("never throws for a blank, unresolvable or hostile resolver result", () => {
    assert.equal(resolveCanonicalWorkspaceRoot(undefined), null);
    assert.equal(resolveCanonicalWorkspaceRoot("   "), null);
    assert.equal(resolveCanonicalWorkspaceRoot(path.join(os.tmpdir(), "not-a-wikiwiz-vault-xyz")), null);

    const hostile: CanonicalVaultRootResolver = () => {
      throw new Error("resolver exploded");
    };
    // Falls back to the local climb instead of propagating, so `agent/pre-step` never breaks.
    const fixture = createVaultFixture({ root: canonicalTempDir("wikiwiz-hostile-") });
    try {
      assert.equal(resolveCanonicalWorkspaceRoot(fixture.root, { resolveCanonicalVaultRoot: hostile }), fixture.root);
    } finally {
      fixture.cleanup();
    }

    // A resolver's explicit `null` ("not inside any vault") is preserved, never replaced by a climb.
    const nullResolver: CanonicalVaultRootResolver = () => null;
    assert.equal(
      resolveCanonicalWorkspaceRoot(fixture.root, { resolveCanonicalVaultRoot: nullResolver }),
      null,
    );
  });
});
