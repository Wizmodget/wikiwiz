/**
 * Single static Turn-1 Tripwire Map injection tests (`D007`, `WOS-46`).
 *
 * Drives the audited `agent/pre-step` seam with offline mocks (no live Cordis context, no network):
 *
 * 1. Exactly one `<= 350`-token `<system-reminder>` map per workspace root.
 * 2. Byte-identical text across runtimes for the same catalog (100% KV-cache prefix determinism).
 * 3. Zero mid-turn injections: there is no `tools/result` listener any more.
 * 4. Silent no-op without a vault manifest, and no retry loop once a root was served.
 * 5. `{ ...decision, messages }` spread preservation and session replay safety.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { CanonicalVaultRootResolver } from "@wikiwiz/core";
import {
  WIKIWIZ_AUTO_CONTEXT_SOURCE_KIND,
  WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
  WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS,
} from "../../src/contracts/host-prompts.js";
import { createDshUserMessage } from "../../src/contracts/dsh-sdk.js";
import type {
  DshAgentContext,
  DshAgentHandle,
  DshPreStepDecision,
  DshPreStepNext,
  DshPreStepPayload,
  DshSessionEventRecord,
  DshSessionHandle,
  DshUserMessage,
} from "../../src/contracts/dsh-sdk.js";
import { estimateUtf8Tokens } from "../../src/contracts/rpc.js";
import {
  createWikiWizAutoContext,
  findAutoContextVaultRoot,
  registerWikiWizAutoContext,
  resolveAutoContextWorkspaceRoot,
  toWorkspaceRelativePath,
} from "../../src/host/auto-context.js";
import { findNearestVaultRoot } from "@wikiwiz/runtime/runtime.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import type { WikiWizTripwireCatalog } from "@wikiwiz/runtime/tripwire-catalog.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { FixtureNode } from "./helpers/vault-fixture.js";

let messageCounter = 0;

function userText(text: string): DshUserMessage {
  messageCounter += 1;
  return createDshUserMessage({ text, source: { kind: "dsh-user" } });
}

function messageText(message: DshUserMessage): string {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === "text" && typeof (block as { readonly text?: unknown }).text === "string") {
      parts.push((block as { readonly text: string }).text);
    }
  }
  return parts.join("\n");
}

interface MockSession extends DshSessionHandle {
  record(data: unknown): void;
}

/** Mock `agent.session` whose `surface.nodes` tracks recorded events, like the live Host. */
function makeSession(id = "sess-1"): MockSession {
  const nodes: number[] = [];
  const events = new Map<number, DshSessionEventRecord>();
  let nextSeq = 1;
  return {
    id,
    surface: { nodes },
    eventAt(seq: number): DshSessionEventRecord | undefined {
      return events.get(seq);
    },
    record(data: unknown): void {
      const seq = nextSeq;
      nextSeq += 1;
      nodes.push(seq);
      events.set(seq, { seq, type: "message", data });
    },
  };
}

type MockWorkingDirectory =
  | string
  | { ensure(agent: DshAgentHandle, signal: AbortSignal): Promise<string> };

function makeAgent(workingDirectory: MockWorkingDirectory, session: DshSessionHandle): DshAgentHandle {
  const ctx = {
    get: (key: string): unknown => (key === "workingDirectory" ? workingDirectory : undefined),
  } as unknown as DshAgentContext;
  return {
    id: "agent-1",
    sessionId: session.id,
    ctx,
    session,
  } as unknown as DshAgentHandle;
}

function makePayload(
  agent: DshAgentHandle,
  messages: readonly DshUserMessage[],
  turn = 1,
  step = 1,
): DshPreStepPayload {
  return {
    agent,
    messages: [...messages],
    turn,
    step,
    signal: new AbortController().signal,
    modelSelection: { provider: "mock-provider", model: "mock-model" },
  };
}

function enterNext(
  messages: readonly DshUserMessage[],
  extra: Readonly<Record<string, unknown>> = {},
): DshPreStepNext {
  return async () =>
    ({ kind: "enter", messages: [...messages], ...extra }) as unknown as DshPreStepDecision;
}

function makeHarness() {
  const fixture = createVaultFixture({
    workspaceId: "autocontext-fixture",
    name: "Auto Context Fixture",
  });
  const handle = createWikiWizHostService({ defaultWorkspacePath: fixture.root });
  const runtime = createWikiWizAutoContext({
    readCatalog: (workspacePath, signal) => handle.readTripwireCatalog(workspacePath, signal),
  });
  return {
    fixture,
    handle,
    runtime,
    cleanup(): void {
      try {
        handle.close();
      } finally {
        fixture.cleanup();
      }
    },
  };
}

/**
 * Compares two absolute workspace paths after `realpath` resolution: the canonical `D008`
 * `resolveCanonicalVaultRoot` returns `realpathSync(...)` (`/private/var/...` on macOS) while
 * fixtures may start from `os.tmpdir()` (`/var/...`).
 */
function assertSamePath(actual: unknown, expected: string, message?: string): void {
  assert.equal(typeof actual, "string", message ?? `expected a path string, got ${String(actual)}`);
  const canonical = (value: string): string => {
    try {
      return fs.realpathSync(value);
    } catch {
      return value;
    }
  };
  assert.equal(canonical(actual as string), canonical(expected), message);
}

function innerOf(text: string): string {
  assert.ok(text.startsWith("<system-reminder>\n"), text.slice(0, 60));
  assert.ok(text.endsWith("\n</system-reminder>"), text.slice(-60));
  return text.slice("<system-reminder>\n".length, -"\n</system-reminder>".length);
}

describe("Single static Turn-1 Tripwire Map (`D007` / `WOS-46`)", () => {
  it("injects exactly one static <= 350-token tripwire map on the first pre-step", async () => {
    const harness = makeHarness();
    try {
      const session = makeSession();
      const agent = makeAgent(harness.fixture.root, session);
      const incoming = [userText("Let's fix the compiler")];

      const decision = await harness.runtime.onPreStep(
        makePayload(agent, incoming),
        enterNext(incoming),
      );

      assert.equal(decision.kind, "enter");
      if (decision.kind !== "enter") {
        return;
      }
      assert.equal(decision.messages.length, 2);

      const injected = decision.messages[0]!;
      // Ordered: injected map first, original human message untouched second.
      assert.equal(decision.messages[1], incoming[0]);
      assert.equal(injected.role, "user");
      assert.equal(injected.source.kind, WIKIWIZ_AUTO_CONTEXT_SOURCE_KIND);
      assertSamePath(injected.source.workspacePath, harness.fixture.root);

      const text = messageText(injected);
      const inner = innerOf(text);
      assert.ok(
        (injected.source.tokensUsed as number) <= WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS,
        `expected <= 350 tokens, got ${String(injected.source.tokensUsed)}`,
      );
      assert.equal(estimateUtf8Tokens(text), injected.source.tokensUsed);

      // The map teaches the pull-first protocol and names no document body.
      assert.match(inner, /wikiwiz_search/);
      assert.match(inner, /node_read/);
      assert.match(inner, /wikiwiz_check/);
      assert.match(inner, /wikiwiz_capture/);
      assert.equal(inner.includes("---"), false, "YAML fences must never leak");
      assert.equal(inner.includes("</system-reminder>"), false);

      // Guardrail IDs from the fixture catalog, not bodies.
      assert.match(inner, /landmine-tool-result-pruner/);
      assert.match(inner, /decision-ratified-compiler/);
      assert.equal(inner.includes("Tool output must stay below"), false);

      // Zero custom session event types: the message is lossless JSON.
      assert.deepEqual(JSON.parse(JSON.stringify(injected)), injected);
    } finally {
      harness.cleanup();
    }
  });

  it("renders byte-identical text across runtimes for the same catalog (KV-cache determinism)", async () => {
    const harness = makeHarness();
    try {
      const first = makeSession("sess-a");
      const second = makeSession("sess-b");
      const incoming = [userText("Same workspace")];

      const a = await harness.runtime.onPreStep(
        makePayload(makeAgent(harness.fixture.root, first), incoming),
        enterNext(incoming),
      );
      const freshRuntime = createWikiWizAutoContext({
        readCatalog: (workspacePath, signal) =>
          harness.handle.readTripwireCatalog(workspacePath, signal),
      });
      const b = await freshRuntime.onPreStep(
        makePayload(makeAgent(harness.fixture.root, second), incoming),
        enterNext(incoming),
      );

      assert.equal(a.kind, "enter");
      assert.equal(b.kind, "enter");
      const textA = messageText((a as { messages: readonly DshUserMessage[] }).messages[0]!);
      const textB = messageText((b as { messages: readonly DshUserMessage[] }).messages[0]!);
      assert.equal(textA, textB);
    } finally {
      harness.cleanup();
    }
  });

  it("never injects twice for one workspace root and has no tools/result delta listener", async () => {
    const harness = makeHarness();
    try {
      const session = makeSession();
      const agent = makeAgent(harness.fixture.root, session);

      const step1 = [userText("Start")];
      const first = await harness.runtime.onPreStep(makePayload(agent, step1, 1, 1), enterNext(step1));
      assert.equal((first as { messages: readonly DshUserMessage[] }).messages.length, 2);

      // Mid-turn steps — even ones naming files — stay untouched: the Host does not read them.
      for (const step of [2, 3, 4]) {
        const next = [userText(`Now look at @packages/core/src/compiler/compiler.ts (step ${step})`)];
        const decision = await harness.runtime.onPreStep(
          makePayload(agent, next, 1, step),
          enterNext(next),
        );
        assert.equal(decision.kind, "enter");
        const messages = (decision as { messages: readonly DshUserMessage[] }).messages;
        assert.equal(messages.length, 1, `step ${step} must not inject anything`);
        assert.equal(messages[0], next[0]);
      }
    } finally {
      harness.cleanup();
    }
  });

  it("spreads the enter decision so startsRequestSeries and extension fields survive", async () => {
    const harness = makeHarness();
    try {
      const session = makeSession();
      const agent = makeAgent(harness.fixture.root, session);
      const incoming = [userText("Hello")];

      const decision = await harness.runtime.onPreStep(
        makePayload(agent, incoming),
        enterNext(incoming, { startsRequestSeries: true, wikiwizExtension: "kept" }),
      );

      assert.equal(decision.kind, "enter");
      const record = decision as unknown as Record<string, unknown>;
      assert.equal(record.startsRequestSeries, true);
      assert.equal(record.wikiwizExtension, "kept");
      assert.equal((decision as { messages: readonly DshUserMessage[] }).messages.length, 2);
    } finally {
      harness.cleanup();
    }
  });

  it("is a silent no-op when no `.wikiwiz/config.yaml` exists in any ancestor", async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "ww-no-vault-"));
    try {
      const runtime = createWikiWizAutoContext({
        readCatalog: () => {
          throw new Error("readCatalog must never run without a vault manifest");
        },
      });
      const session = makeSession();
      const agent = makeAgent(bare, session);
      const incoming = [userText("No vault here")];

      const decision = await runtime.onPreStep(makePayload(agent, incoming), enterNext(incoming));

      assert.equal(decision.kind, "enter");
      assert.equal((decision as { messages: readonly DshUserMessage[] }).messages.length, 1);
      assert.equal((decision as { messages: readonly DshUserMessage[] }).messages[0], incoming[0]);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it("does not mark the root served when the catalog is unreadable, so it can retry", async () => {
    const harness = makeHarness();
    try {
      const session = makeSession();
      const agent = makeAgent(harness.fixture.root, session);
      let allowRead = false;
      const runtime = createWikiWizAutoContext({
        readCatalog: (workspacePath, signal) =>
          allowRead ? harness.handle.readTripwireCatalog(workspacePath, signal) : null,
      });

      const incoming = [userText("First try")];
      const first = await runtime.onPreStep(makePayload(agent, incoming), enterNext(incoming));
      assert.equal((first as { messages: readonly DshUserMessage[] }).messages.length, 1);

      allowRead = true;
      const retry = [userText("Second try")];
      const second = await runtime.onPreStep(makePayload(agent, retry, 1, 2), enterNext(retry));
      assert.equal((second as { messages: readonly DshUserMessage[] }).messages.length, 2);
    } finally {
      harness.cleanup();
    }
  });

  it("never re-splices a map the session already carries, even from a fresh runtime", async () => {
    const harness = makeHarness();
    try {
      const session = makeSession();
      const agent = makeAgent(harness.fixture.root, session);
      const incoming = [userText("Replayed turn")];

      const first = await harness.runtime.onPreStep(makePayload(agent, incoming), enterNext(incoming));
      assert.equal(first.kind, "enter");
      if (first.kind !== "enter") {
        return;
      }
      session.record(first.messages[0]!);

      const replayedRuntime = createWikiWizAutoContext({
        readCatalog: (workspacePath, signal) =>
          harness.handle.readTripwireCatalog(workspacePath, signal),
      });
      const second = await replayedRuntime.onPreStep(
        makePayload(agent, incoming),
        enterNext(incoming),
      );

      assert.equal(second.kind, "enter");
      assert.equal((second as { messages: readonly DshUserMessage[] }).messages.length, 1);
      assert.equal((second as { messages: readonly DshUserMessage[] }).messages[0], incoming[0]);
    } finally {
      harness.cleanup();
    }
  });

  it("serves one map per workspace root when the session moves between vaults", async () => {
    const first = createVaultFixture({ workspaceId: "vault-one", name: "Vault One" });
    const second = createVaultFixture({
      workspaceId: "vault-two",
      name: "Vault Two",
      nodes: [
        {
          id: "landmine-second-vault",
          type: "landmine",
          status: "active-truth",
          scopes: ["domain:second"],
          body: "Second vault trap.",
        },
      ],
    });
    const handle = createWikiWizHostService({ defaultWorkspacePath: first.root });
    try {
      const runtime = createWikiWizAutoContext({
        readCatalog: (workspacePath, signal) => handle.readTripwireCatalog(workspacePath, signal),
      });
      const session = makeSession();

      const a = [userText("Vault one")];
      const firstDecision = await runtime.onPreStep(
        makePayload(makeAgent(first.root, session), a),
        enterNext(a),
      );
      assert.equal((firstDecision as { messages: readonly DshUserMessage[] }).messages.length, 2);

      const b = [userText("Vault two")];
      const secondDecision = await runtime.onPreStep(
        makePayload(makeAgent(second.root, session), b, 2, 1),
        enterNext(b),
      );
      assert.equal((secondDecision as { messages: readonly DshUserMessage[] }).messages.length, 2);
      const injected = (secondDecision as { messages: readonly DshUserMessage[] }).messages[0]!;
      assertSamePath(injected.source.workspacePath, second.root);
      assert.match(messageText(injected), /landmine-second-vault/);

      // Each root is served exactly once.
      const again = [userText("Vault one again")];
      const thirdDecision = await runtime.onPreStep(
        makePayload(makeAgent(first.root, session), again, 3, 1),
        enterNext(again),
      );
      assert.equal((thirdDecision as { messages: readonly DshUserMessage[] }).messages.length, 1);
    } finally {
      handle.close();
      first.cleanup();
      second.cleanup();
    }
  });

  it("registers only the agent/pre-step seam and disposes it", () => {
    const registered: string[] = [];
    let disposed = 0;
    const ctx = {
      on(event: string) {
        registered.push(event);
        return () => {
          disposed += 1;
        };
      },
    };
    const dispose = registerWikiWizAutoContext(ctx as never, { readCatalog: () => null });
    assert.deepEqual(registered, ["agent/pre-step"]);
    dispose();
    assert.equal(disposed, 1);
  });

  it("resolves the vault root through WorkingDirectoryService.ensure plus ancestor climbing", async () => {
    const harness = makeHarness();
    try {
      const nested = path.join(harness.fixture.root, "packages", "core", "src");
      fs.mkdirSync(nested, { recursive: true });

      const session = makeSession();
      const viaService = makeAgent({ ensure: async () => nested }, session);
      const resolved = await resolveAutoContextWorkspaceRoot(
        viaService,
        new AbortController().signal,
      );
      assertSamePath(resolved, harness.fixture.root);

      const viaString = makeAgent(nested, makeSession());
      assertSamePath(
        await resolveAutoContextWorkspaceRoot(viaString, new AbortController().signal),
        harness.fixture.root,
      );

      assert.equal(findAutoContextVaultRoot(harness.fixture.root), harness.fixture.root);
      assert.equal(findAutoContextVaultRoot("/"), null);
    } finally {
      harness.cleanup();
    }
  });

  it("normalizes touched paths and rejects escapes outside the workspace", () => {
    assert.equal(toWorkspaceRelativePath("/workspace", "/workspace/a/b.ts"), "a/b.ts");
    assert.equal(toWorkspaceRelativePath("/workspace", "src/b.ts"), "src/b.ts");
    assert.equal(toWorkspaceRelativePath("/workspace", "./src/b.ts"), "src/b.ts");
    assert.equal(toWorkspaceRelativePath("/workspace", "/elsewhere/b.ts"), null);
    assert.equal(toWorkspaceRelativePath("/workspace", "../escape.ts"), null);
    assert.equal(toWorkspaceRelativePath("/workspace", "/workspace"), null);
  });

  it("builds a deterministic catalog that excludes retired guardrails", () => {
    const harness = makeHarness();
    try {
      const runtime = harness.handle.readTripwireCatalog(harness.fixture.root);
      assert.ok(runtime !== null);
      const catalog = runtime as WikiWizTripwireCatalog;
      assert.deepEqual(catalog.landmineIds, ["landmine-tool-result-pruner"]);
      assert.deepEqual(catalog.decisionIds, ["decision-ratified-compiler"]);
      assert.deepEqual(catalog.governedScopes, ["domain:context", "domain:dsh-plugin"]);
      assert.equal(catalog.workspaceId, "autocontext-fixture");
      assert.equal(catalog.workspaceName, "Auto Context Fixture");
    } finally {
      harness.cleanup();
    }
  });

  it("excludes superseded and archived nodes from the catalog", () => {
    const fixture = createVaultFixture({ workspaceId: "retired-vault" });
    try {
      fixture.writeNode({
        id: "landmine-retired-trap",
        type: "landmine",
        status: "superseded",
        scopes: ["domain:retired"],
        body: "Old trap.",
      });
      fixture.writeNode({
        id: "decision-archived-ruling",
        type: "decision",
        status: "archived",
        scopes: ["domain:retired"],
        body: "Old ruling.",
      });
      fixture.gitCommitAll("add retired nodes");
      const handle = createWikiWizHostService({ defaultWorkspacePath: fixture.root });
      try {
        const catalog = handle.readTripwireCatalog(fixture.root);
        assert.ok(catalog !== null);
        assert.equal(catalog!.landmineIds.includes("landmine-retired-trap"), false);
        assert.equal(catalog!.decisionIds.includes("decision-archived-ruling"), false);
      } finally {
        handle.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
});

// ============================================================================
// Canonical primary vault + scale-invariant Domain Summary Map (`D008`, `WOS-53`)
// ============================================================================

/** Deterministic temp root that is already `realpath`-canonical (macOS `/var` -> `/private/var`). */
function canonicalTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
}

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

/** Reference `D008` resolver double (production implementation lands in `@wikiwiz/core`). */
function makeWorktreeAwareResolver(): CanonicalVaultRootResolver {
  return (candidateDir: string): string | null => {
    const nearest = findNearestVaultRoot(candidateDir);
    if (nearest === null) {
      return null;
    }
    try {
      const commonDir = runGit(nearest, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
      const primaryRoot = path.dirname(commonDir);
      if (
        primaryRoot !== nearest &&
        fs.existsSync(path.join(primaryRoot, ".wikiwiz", "config.yaml"))
      ) {
        return fs.realpathSync(primaryRoot);
      }
    } catch {
      // Not a Git repo: the nearest vault root is canonical.
    }
    return fs.realpathSync(nearest);
  };
}

describe("canonical vault root and scale-invariant Turn-1 map (`D008` / `WOS-53`)", () => {
  it("injects exactly one map for the primary vault from inside a linked worktree", async (t) => {
    const primary = createVaultFixture({
      root: canonicalTempDir("wikiwiz-wt-autocontext-"),
      workspaceId: "linked-autocontext",
      name: "Linked Auto Context",
    });
    const worktreePath = path.join(
      path.dirname(primary.root),
      `wt-${path.basename(primary.root)}`,
    );
    runGit(primary.root, ["worktree", "add", "-q", worktreePath, "-b", "feature/wos-53", "main"]);
    const handle = createWikiWizHostService({ defaultWorkspacePath: primary.root });
    t.after(() => {
      try {
        runGit(primary.root, ["worktree", "remove", "--force", worktreePath]);
      } catch {
        // Best effort; the fixture cleanup removes the rest.
      }
      handle.close();
      primary.cleanup();
      fs.rmSync(worktreePath, { recursive: true, force: true });
    });

    const catalogRoots: string[] = [];
    let resolverCalls = 0;
    const countingResolver = makeWorktreeAwareResolver();
    const runtime = createWikiWizAutoContext({
      readCatalog: (workspacePath, signal) => {
        catalogRoots.push(workspacePath);
        return handle.readTripwireCatalog(workspacePath, signal);
      },
      resolveCanonicalVaultRoot: (candidateDir, resolverOptions) => {
        resolverCalls += 1;
        return countingResolver(candidateDir, resolverOptions);
      },
    });

    const session = makeSession("sess-worktree");
    const agent = makeAgent(worktreePath, session);
    const incoming = [userText("Start from the worktree")];

    const first = await runtime.onPreStep(makePayload(agent, incoming), enterNext(incoming));
    assert.equal(first.kind, "enter");
    if (first.kind !== "enter") {
      return;
    }
    assert.equal(first.messages.length, 2, "the map is spliced exactly once");

    const injected = first.messages[0]!;
    assert.equal(injected.source.workspacePath, fs.realpathSync(primary.root));
    assert.deepEqual(catalogRoots, [fs.realpathSync(primary.root)]);

    // A later step from the same (worktree) session never re-injects a second map.
    const second = await runtime.onPreStep(
      makePayload(agent, incoming, 2, 2),
      enterNext(incoming),
    );
    assert.equal(second.kind, "enter");
    if (second.kind !== "enter") {
      return;
    }
    assert.equal(second.messages.length, 1);
    assert.equal(catalogRoots.length, 1);

    // A second session in the same worktree costs one memoized lookup, not another `git` spawn.
    const otherSession = makeSession("sess-worktree-2");
    const other = await runtime.onPreStep(
      makePayload(makeAgent(worktreePath, otherSession), incoming, 1, 1),
      enterNext(incoming),
    );
    assert.equal(other.kind, "enter");
    if (other.kind !== "enter") {
      return;
    }
    assert.equal(other.messages.length, 2, "the second session still receives its own map");
    assert.equal(resolverCalls, 1, "canonical resolution is memoized per start directory");
  });

  it("stays <= 250 tokens with zero dropped governed areas on a 200-node vault", async (t) => {
    const areas = [
      "path:packages/dsh-plugin/src/host/auto-context.ts",
      "path:packages/core/src/git/vault-reader.ts",
      "path:packages/cli/src/commands/verify.ts",
      "path:src/billing/charge.ts",
      "path:src/auth/session.ts",
      "domain:dsh-plugin",
      "domain:storage-architecture",
      "domain:context-compiler",
      "domain:design",
      "surface:dsh-web-gui",
    ];
    const expectedAreaKeys = [
      "packages/dsh-plugin/**",
      "packages/core/**",
      "packages/cli/**",
      "src/billing/**",
      "src/auth/**",
      "domain:dsh-plugin",
      "domain:storage-architecture",
      "domain:context-compiler",
      "domain:design",
      "surface:dsh-web-gui",
    ];

    const nodes: FixtureNode[] = [];
    for (let index = 0; index < 200; index += 1) {
      const scopes = [areas[index % areas.length]!, areas[(index + 3) % areas.length]!];
      const suffix = String(index).padStart(3, "0");
      if (index % 3 === 0) {
        nodes.push({ id: `landmine-scaled-trap-${suffix}`, type: "landmine", status: "active-truth", scopes });
      } else if (index % 3 === 1) {
        nodes.push({
          id: `D${suffix}-ratified-ruling-${suffix}`,
          type: "decision",
          status: "ratified-decision",
          scopes,
        });
      } else {
        // Non-guardrail node keeps the vault at 200 nodes without inflating guardrail counts.
        nodes.push({ id: `note-scaled-${suffix}`, type: "note", status: "exploratory", scopes });
      }
    }

    const fixture = createVaultFixture({
      root: canonicalTempDir("wikiwiz-scale-autocontext-"),
      workspaceId: "scale-vault",
      name: "Scale Vault",
      nodes,
    });
    const handle = createWikiWizHostService({ defaultWorkspacePath: fixture.root });
    t.after(() => {
      handle.close();
      fixture.cleanup();
    });

    const catalog = handle.readTripwireCatalog(fixture.root);
    assert.ok(catalog, "the 200-node vault catalog must be readable");
    assert.equal(catalog.scopeCounts.length, 10, "every governed area is counted");
    assert.equal(catalog.totalLandmineCount, 67);
    assert.equal(catalog.totalDecisionCount, 67);
    assert.equal(catalog.totalGuardrailCount, 134);

    const runtime = createWikiWizAutoContext({
      readCatalog: (workspacePath, signal) => handle.readTripwireCatalog(workspacePath, signal),
    });
    const session = makeSession("sess-scale");
    const incoming = [userText("Start WOS-53")];
    const decision = await runtime.onPreStep(
      makePayload(makeAgent(fixture.root, session), incoming),
      enterNext(incoming),
    );
    assert.equal(decision.kind, "enter");
    if (decision.kind !== "enter") {
      return;
    }

    const injected = decision.messages[0]!;
    const text = messageText(injected);
    const inner = innerOf(text);
    const tokens = estimateUtf8Tokens(text);
    assert.equal(tokens, injected.source.tokensUsed);
    assert.ok(
      tokens <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
      `expected <= ${WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS} tokens on a 200-node vault, got ${tokens}`,
    );
    assert.ok(tokens < WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS);

    // Zero silent scope truncation: every governed area is represented, with no roll-up chip.
    assert.match(inner, new RegExp(`Guarded areas \\(${catalog.totalGuardrailCount} rules\\):`));
    for (const area of expectedAreaKeys) {
      assert.ok(inner.includes(area), `governed area ${area} must be represented`);
    }
    assert.equal(/\+\d+ more \(/u.test(inner), false, "no area may be rolled up at 10 areas");
    assert.equal(inner.includes("---"), false, "YAML fences must never leak");
  });
});
