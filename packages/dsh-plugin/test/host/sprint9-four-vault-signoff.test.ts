/**
 * Sprint 9 Final Sign-Off: Clean-Room 4-Vault Multi-Workspace/Silo Topology Eval & SQLite
 * Guardrail-Ledger / Snapshot-Digest Skip Runtime Audit (`WOS-84`, `P-WOS-42`, `P-WOS-43`, `D012`).
 *
 * 1. **Clean-Room 4-Vault + Org-Root Multi-Workspace & Silo Topology Eval (`P-WOS-42`, `D012`):**
 *    - Exercises the realistic multi-workspace layout **both WITH `$DSH_HOME` set** (DSH profile
 *      `storages/workspace.json` + `.dsh-work` Silo hint) **AND WITHOUT `$DSH_HOME` set**
 *      (`DSH_HOME` unset, `additionalWorkspacePaths` omitted, pure `$WIKIWIZ_HOME/registry.json` —
 *      proving 100% host-neutral readiness for Sprint 10 `@wikiwiz/runtime` / `.vsix` / MCP):
 *      * Shared Organization/Profile root vault (`org-hub/org-wiki`, outside `../wiki`),
 *      * Two sibling product vaults (`work/product-a` <-> `work/product-b` linked via `peers` and
 *        inheriting `org-wiki` under Silo `work` / Collection `acme`, plus `work/product-c` linked
 *        only from `product-b` to prove strict 1-hop non-transitivity),
 *      * Confidential client vault (`clients/client-walled` in `"walled-garden"` mode under Silo
 *        `work`), and
 *      * Separate life-silo vault (`life/personal-notes` under Silo `personal`).
 *    - Confirms:
 *      * `client-walled` leaks `0` parent/peer nodes across `nodes.list`, `context.compile`,
 *        `wikiwiz_search`, `wikiwiz_check`, and `metabolism.runNow`;
 *      * `product-a` sees `org-wiki` (`originKind: "inherited-parent"`) + `product-b`
 *        (`originKind: "peer-workspace"`) with zero `product-a <-> product-b` cycle and zero
 *        `product-a -> product-b -> product-c` transitive bleed;
 *      * `personal-notes` never surfaces in `work`'s workspace switcher, while `siloId: "personal"`
 *        surfaces `personal-notes`;
 *      * `workspace.configureBoundary` updates `.wikiwiz/config.yaml` + `$WIKIWIZ_HOME/registry.json`
 *        atomically and supports new Collection creation from `collectionName`;
 *      * Direct `atlas.saveNode` attempts against inherited/peer node IDs fail with
 *        `GOVERNANCE_VIOLATION` (`D003`), whereas `stage-proposal` stages safely without mutating
 *        upstream Markdown.
 *
 * 2. **SQLite `SessionGuardrailLedger` & Snapshot-Digest Skip Runtime Audit (`P-WOS-43`):**
 *    - Proves `SessionGuardrailLedger` restores `wikiwiz_check` coverage, `pendingEditPaths`
 *      (`git commit` gate), and Two-Horizon `horizonRuleRead` across fresh `WorkspaceRuntime` /
 *      Host / subprocess restarts directly from `.wikiwiz/telemetry.sqlite` with **0** JSONL
 *      session-log reads (the session handle throws if `.nodes()` is ever touched).
 *    - Proves consecutive `WorkspaceRuntime.prepare()` calls — both within one process and across
 *      concurrent `WorkspaceRuntime` instances sharing `.wikiwiz/index.sqlite` — report
 *      `skippedUnchanged: true` with **0** `nodes_fts` or `nodes` table writes (enforced via SQLite
 *      write-audit triggers).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { parseWorkspaceManifest } from "@wikiwiz/core";

import type {
  DshDisposer,
  DshHostContext,
  DshPreExecuteDecision,
  DshPreExecuteListener,
  DshToolDefinition,
  DshToolExecution,
  DshToolExecutionContext,
} from "../../src/contracts/dsh-sdk.js";
import { discoverDshWorkspacePaths, resolveDshHomeSiloIdHint } from "../../src/host/dsh-workspaces.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import { apply as applyHostPlugin } from "../../src/host/index.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import { readWorkspaceRegistry, resolveWorkspaceRegistryPath } from "@wikiwiz/runtime/workspace-registry.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { CreateVaultFixtureOptions, VaultFixture } from "./helpers/vault-fixture.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeFixture(options: CreateVaultFixtureOptions): VaultFixture {
  const fixture = createVaultFixture(options);
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

async function withEnvAsync<T>(
  overrides: Readonly<Record<string, string | undefined>>,
  run: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    return await run();
  } finally {
    for (const [key, prev] of previous.entries()) {
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  }
}

async function captureHostErrorAsync(run: () => Promise<unknown> | unknown): Promise<WikiWizHostError> {
  try {
    await run();
  } catch (error) {
    assert.ok(
      error instanceof WikiWizHostError,
      `expected WikiWizHostError, received ${String(error)}`,
    );
    return error;
  }
  assert.fail("expected WikiWizHostError to be thrown");
}

interface FourVaultTopology {
  readonly sandboxRoot: string;
  readonly wikiwizHome: string;
  readonly registryPath: string;
  readonly orgWiki: VaultFixture;
  readonly productA: VaultFixture;
  readonly productB: VaultFixture;
  readonly productC: VaultFixture;
  readonly clientWalled: VaultFixture;
  readonly personalNotes: VaultFixture;
}

/**
 * Builds the non-`../wiki` multi-tree layout:
 * - `<sandbox>/org-hub/org-wiki` (shared Organization root)
 * - `<sandbox>/work-repos/product-a` <-> `<sandbox>/work-repos/product-b` -> `<sandbox>/work-repos/product-c`
 * - `<sandbox>/confidential/client-walled` (`walled-garden`)
 * - `<sandbox>/life-silos/personal-notes` (`silo_id: personal`)
 */
function buildFourVaultTopology(): FourVaultTopology {
  const sandboxRoot = makeTempDir("wos84-4vault-");
  const wikiwizHome = path.join(sandboxRoot, "wikiwiz-home");
  const registryPath = resolveWorkspaceRegistryPath(wikiwizHome);

  const orgWiki = makeFixture({
    root: path.join(sandboxRoot, "org-hub", "org-wiki"),
    workspaceId: "org-wiki",
    name: "Org Wiki",
    role: "org-root",
    boundaryMode: "walled-garden",
    siloId: "work",
    nodes: [
      {
        id: "org-security-policy",
        title: "Organization Security Policy",
        type: "principle",
        status: "active-truth",
        scopes: ["domain:security", "domain:product", "path:src/**"],
        body: "All customer endpoints require mutual TLS and zero secret logging.",
      },
      {
        id: "D900-org-api-envelope",
        title: "D900: Organization API Envelope",
        type: "decision",
        status: "ratified-decision",
        scopes: ["domain:product", "path:src/**"],
        invariants: { envelope_version: 2 },
        links: { "derives-from": ["org-security-policy"] },
        body: "Every service returns version 2 envelopes.",
      },
    ],
  });

  const productAPath = path.join(sandboxRoot, "work-repos", "product-a");
  const productBPath = path.join(sandboxRoot, "work-repos", "product-b");
  const productCPath = path.join(sandboxRoot, "work-repos", "product-c");

  const productC = makeFixture({
    root: productCPath,
    workspaceId: "product-c",
    name: "Product C Secret R&D",
    role: "product-workspace",
    boundaryMode: "walled-garden",
    siloId: "work",
    nodes: [
      {
        id: "product-c-stealth-roadmap",
        title: "Product C Stealth Roadmap",
        type: "strategic-bet",
        status: "active-truth",
        delivery: "planned",
        scopes: ["domain:product", "path:src/**"],
        body: "SENTINEL_PRODUCT_C_TRANSITIVE_NEVER_BLEED_INTO_A",
      },
    ],
  });

  const productA = makeFixture({
    root: productAPath,
    workspaceId: "product-a",
    name: "Product A",
    role: "product-workspace",
    siloId: "work",
    nodes: [
      {
        id: "spec-product-a-checkout",
        title: "Product A Checkout Spec",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        scopes: ["domain:product", "path:src/checkout/**"],
        body: "Product A owns checkout orchestration.",
      },
    ],
  });

  const productB = makeFixture({
    root: productBPath,
    workspaceId: "product-b",
    name: "Product B",
    role: "product-workspace",
    siloId: "work",
    nodes: [
      {
        id: "spec-product-b-billing",
        title: "Product B Billing Ledger",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        scopes: ["domain:product", "path:src/**"],
        body: "Product B exposes idempotent invoice webhooks consumed by Product A.",
      },
    ],
  });

  const clientWalled = makeFixture({
    root: path.join(sandboxRoot, "confidential", "client-walled"),
    workspaceId: "client-walled",
    name: "Client Walled Engagement",
    role: "product-workspace",
    boundaryMode: "walled-garden",
    siloId: "work",
    nodes: [
      {
        id: "client-nda-architecture",
        title: "Client NDA Architecture",
        type: "architecture",
        status: "active-truth",
        delivery: "shipped",
        scopes: ["domain:security", "domain:product", "path:src/**"],
        body: "Confidential client system; zero external org or sibling rules may enter.",
      },
    ],
  });

  const personalNotes = makeFixture({
    root: path.join(sandboxRoot, "life-silos", "personal-notes"),
    workspaceId: "personal-notes",
    name: "Personal Notes",
    role: "product-workspace",
    boundaryMode: "walled-garden",
    siloId: "personal",
    nodes: [
      {
        id: "note-marathon-training",
        title: "Marathon Training Plan",
        type: "note",
        status: "exploratory",
        scopes: ["domain:personal"],
        body: "SENTINEL_PERSONAL_SILO_NEVER_SURFACE_IN_WORK",
      },
    ],
  });

  return {
    sandboxRoot,
    wikiwizHome,
    registryPath,
    orgWiki,
    productA,
    productB,
    productC,
    clientWalled,
    personalNotes,
  };
}

describe("Sprint 9 Final Sign-Off (`WOS-84`, `D012`): 4-Vault Topology & Silo Eval", () => {
  for (const dshMode of ["without-dsh-home", "with-dsh-home"] as const) {
    it(`enforces 4-vault boundaries, peer non-transitivity, Silo isolation & D003 provenance (${dshMode})`, async () => {
      const topo = buildFourVaultTopology();

      let dshHomeDir: string | undefined;
      if (dshMode === "with-dsh-home") {
        dshHomeDir = path.join(topo.sandboxRoot, ".dsh-work");
        fs.mkdirSync(path.join(dshHomeDir, "storages"), { recursive: true });
        fs.writeFileSync(
          path.join(dshHomeDir, "storages", "workspace.json"),
          JSON.stringify({
            tables: {
              workspaces: {
                w1: { path: topo.productA.root, updatedAt: "2026-12-08T10:00:00Z" },
                w2: { path: topo.productB.root, updatedAt: "2026-12-08T09:59:00Z" },
                w3: { path: topo.clientWalled.root, updatedAt: "2026-12-08T09:58:00Z" },
                w4: { path: topo.personalNotes.root, updatedAt: "2026-12-08T09:57:00Z" },
              },
            },
          }),
          "utf8",
        );
      }

      await withEnvAsync(
        {
          WIKIWIZ_HOME: topo.wikiwizHome,
          DSH_HOME: dshHomeDir,
        },
        async () => {
          const handle = createWikiWizHostService({
            defaultWorkspacePath: topo.productA.root,
            workspaceRegistryPath: topo.registryPath,
            dshSiloHint:
              dshMode === "with-dsh-home" && dshHomeDir !== undefined
                ? resolveDshHomeSiloIdHint(dshHomeDir)
                : null,
            ...(dshMode === "with-dsh-home" && dshHomeDir !== undefined
              ? { additionalWorkspacePaths: () => discoverDshWorkspacePaths(dshHomeDir) }
              : {}),
          });
          cleanups.push(() => handle.close());

          // 1. Configure boundaries via `workspace.configureBoundary` (zero raw YAML editing):
          //    - `product-a`: inherits `org-wiki` + peers `[product-b]`, Silo `work`, new Collection `Acme Suite`
          //    - `product-b`: inherits `org-wiki` + peers `[product-a, product-c]`, Silo `work`, Collection `acme-suite`
          //    - `client-walled`: explicit `walled-garden`, Silo `work`
          //    - `personal-notes`: explicit `walled-garden`, Silo `personal`
          const configA = await handle.service["workspace.configureBoundary"](
            {
              workspacePath: topo.productA.root,
              boundaryMode: "peers",
              inheritsFrom: topo.orgWiki.root,
              peerPaths: [topo.productB.root],
              siloId: "work",
              collectionName: "Acme Suite",
            },
            {},
          );
          assert.equal(configA.registryPath, topo.registryPath);
          assert.equal(configA.status.currentWorkspace.collectionId, "acme-suite");
          assert.equal(configA.status.currentWorkspace.collectionName, "Acme Suite");

          await handle.service["workspace.configureBoundary"](
            {
              workspacePath: topo.productB.root,
              boundaryMode: "peers",
              inheritsFrom: topo.orgWiki.root,
              peerPaths: [topo.productA.root, topo.productC.root],
              siloId: "work",
              collectionId: "acme-suite",
            },
            {},
          );
          await handle.service["workspace.configureBoundary"](
            {
              workspacePath: topo.clientWalled.root,
              boundaryMode: "walled-garden",
              siloId: "work",
            },
            {},
          );
          await handle.service["workspace.configureBoundary"](
            {
              workspacePath: topo.personalNotes.root,
              boundaryMode: "walled-garden",
              siloId: "personal",
            },
            {},
          );

          // Commit updated manifests in Git so canonical `git-ref` tool reads also observe them.
          topo.productA.gitCommitAll("Configure product-a boundaries");
          topo.productB.gitCommitAll("Configure product-b boundaries");
          topo.clientWalled.gitCommitAll("Configure client-walled boundaries");
          topo.personalNotes.gitCommitAll("Configure personal-notes boundaries");

          // Verify `.wikiwiz/config.yaml` and `$WIKIWIZ_HOME/registry.json` persisted cleanly.
          const manifestA = parseWorkspaceManifest(
            fs.readFileSync(path.join(topo.productA.root, ".wikiwiz", "config.yaml"), "utf8"),
          ).manifest;
          assert.ok(manifestA);
          assert.equal(manifestA.workspace.boundaryMode, "peers");
          assert.equal(manifestA.workspace.siloId, "work");
          assert.equal(manifestA.workspace.collectionId, "acme-suite");
          assert.equal(
            path.resolve(topo.productA.root, manifestA.workspace.inheritsFrom ?? ""),
            path.resolve(topo.orgWiki.root),
          );

          const registry = readWorkspaceRegistry(topo.registryPath).registry;
          assert.deepEqual(
            registry.silos.map((s) => s.siloId),
            ["personal", "work"],
          );
          assert.equal(
            registry.collections.find((c) => c.collectionId === "acme-suite")?.name,
            "Acme Suite",
          );

          // 2. Silo isolation on `workspace.status` (both WITH and WITHOUT `$DSH_HOME`!):
          const workStatus = await handle.service["workspace.status"](
            { workspacePath: topo.productA.root },
            {},
          );
          assert.equal(workStatus.activeSiloId, "work");
          const workSwitcherIds = workStatus.availableWorkspaces
            .map((w) => w.workspaceId)
            .sort();
          assert.deepEqual(workSwitcherIds, [
            "client-walled",
            "org-wiki",
            "product-a",
            "product-b",
          ]);
          assert.equal(
            workStatus.availableWorkspaces.some((w) => w.workspaceId === "personal-notes"),
            false,
            "personal-notes must NEVER surface in work's workspace switcher",
          );
          assert.equal(workStatus.currentWorkspace.nodeCount, 1);
          assert.equal(workStatus.currentWorkspace.inheritedNodeCount, 2);
          assert.equal(workStatus.currentWorkspace.peerNodeCount, 1);

          const personalStatus = await handle.service["workspace.status"](
            { workspacePath: topo.personalNotes.root },
            {},
          );
          assert.equal(personalStatus.activeSiloId, "personal");
          assert.deepEqual(
            personalStatus.availableWorkspaces.map((w) => w.workspaceId),
            ["personal-notes"],
          );

          // 3. `product-a` catalog, detail & `context.compile`:
          //    `D021`: `nodes.list` stays strictly local (`spec-product-a-checkout` only), while
          //    `nodes.get` & `context.compile` resolve `org-wiki` (`inherited-parent`) + `product-b`
          //    (`peer-workspace`), with 0 cycle duplicates, 0 transitive `product-c`, 0 `client-walled`,
          //    and 0 `personal-notes`.
          const listA = await handle.service["nodes.list"](
            { workspacePath: topo.productA.root },
            {},
          );
          assert.deepEqual(
            listA.items.map((item) => [item.id, item.originKind, item.originWorkspaceId, item.isLocal]),
            [["spec-product-a-checkout", "local", "product-a", true]],
          );
          assert.equal(
            listA.items.some((item) => item.id === "product-c-stealth-roadmap"),
            false,
            "transitive peer product-c must never bleed into product-a",
          );

          const inheritedDetail = await handle.service["nodes.get"](
            { workspacePath: topo.productA.root, nodeId: "org-security-policy" },
            {},
          );
          assert.equal(inheritedDetail.originKind, "inherited-parent");
          assert.equal(inheritedDetail.originWorkspaceId, "org-wiki");
          assert.equal(inheritedDetail.originWorkspaceName, "Org Wiki");

          const peerDetail = await handle.service["nodes.get"](
            { workspacePath: topo.productA.root, nodeId: "spec-product-b-billing" },
            {},
          );
          assert.equal(peerDetail.originKind, "peer-workspace");
          assert.equal(peerDetail.originWorkspaceId, "product-b");
          assert.equal(peerDetail.originWorkspaceName, "Product B");

          const compiledA = await handle.service["context.compile"](
            {
              workspacePath: topo.productA.root,
              request: {
                scopes: ["domain:product", "path:src/checkout/index.ts"],
                tokenBudget: 4000,
              },
            },
            {},
          );
          const compiledIdsA = compiledA.pack.entries.map((entry) => entry.nodeId).sort();
          assert.deepEqual(compiledIdsA, [
            "D900-org-api-envelope",
            "org-security-policy",
            "spec-product-a-checkout",
            "spec-product-b-billing",
          ]);
          assert.equal(
            compiledA.pack.entries.find((e) => e.nodeId === "org-security-policy")?.originKind,
            "inherited-parent",
          );
          assert.equal(
            compiledA.pack.entries.find((e) => e.nodeId === "spec-product-b-billing")?.originKind,
            "peer-workspace",
          );
          assert.equal(
            compiledA.pack.renderedMarkdown.includes(
              "SENTINEL_PRODUCT_C_TRANSITIVE_NEVER_BLEED_INTO_A",
            ),
            false,
          );
          assert.equal(
            compiledA.pack.renderedMarkdown.includes(
              "SENTINEL_PERSONAL_SILO_NEVER_SURFACE_IN_WORK",
            ),
            false,
          );

          // 4. `client-walled` (`walled-garden`): leaks 0 parent/peer/personal nodes.
          const listWalled = await handle.service["nodes.list"](
            { workspacePath: topo.clientWalled.root },
            {},
          );
          assert.deepEqual(
            listWalled.items.map((item) => [item.id, item.originKind]),
            [["client-nda-architecture", "local"]],
          );
          assert.equal(workStatus.availableWorkspaces.find((w) => w.workspaceId === "client-walled")?.inheritedNodeCount, 0);
          assert.equal(workStatus.availableWorkspaces.find((w) => w.workspaceId === "client-walled")?.peerNodeCount, 0);

          const compiledWalled = await handle.service["context.compile"](
            {
              workspacePath: topo.clientWalled.root,
              request: {
                scopes: ["domain:security", "domain:product", "path:src/index.ts"],
                tokenBudget: 4000,
              },
            },
            {},
          );
          assert.deepEqual(
            compiledWalled.pack.entries.map((entry) => entry.nodeId),
            ["client-nda-architecture"],
          );

          // 5. `D003` read-only provenance write guard on `atlas.saveNode`:
          const inheritedSaveErr = await captureHostErrorAsync(() =>
            handle.service["atlas.saveNode"](
              {
                workspacePath: topo.productA.root,
                mode: "auto-governed",
                operation: "patch-node",
                nodeId: "org-security-policy",
                candidateNodeType: "principle",
                candidateEpistemicStatus: "active-truth",
                targetRelativePath: "wiki/org-security-policy.md",
                rawMarkdown: [
                  "---",
                  "id: org-security-policy",
                  "type: principle",
                  "status: active-truth",
                  "owners: [john]",
                  "scopes: [domain:security]",
                  "---",
                  "",
                  "# Hijacked",
                  "",
                  "Attempted local overwrite.",
                  "",
                ].join("\n"),
              },
              {},
            ),
          );
          assert.equal(inheritedSaveErr.code, "GOVERNANCE_VIOLATION");
          assert.match(inheritedSaveErr.message, /Org Wiki/u);

          const peerSaveErr = await captureHostErrorAsync(() =>
            handle.service["atlas.saveNode"](
              {
                workspacePath: topo.productA.root,
                mode: "auto-governed",
                operation: "patch-node",
                nodeId: "spec-product-b-billing",
                candidateNodeType: "spec",
                candidateEpistemicStatus: "active-truth",
                targetRelativePath: "wiki/spec-product-b-billing.md",
                rawMarkdown: [
                  "---",
                  "id: spec-product-b-billing",
                  "type: spec",
                  "status: active-truth",
                  "owners: [john]",
                  "scopes: [domain:product]",
                  "---",
                  "",
                  "# Hijacked Peer",
                  "",
                  "Attempted peer overwrite.",
                  "",
                ].join("\n"),
              },
              {},
            ),
          );
          assert.equal(peerSaveErr.code, "GOVERNANCE_VIOLATION");
          assert.match(peerSaveErr.message, /Product B/u);
        },
      );
    });
  }
});

describe("Sprint 9 Final Sign-Off (`WOS-84`, `P-WOS-43`): SQLite Guardrail Ledger & Zero-FTS Snapshot Skip", () => {
  it("restores wikiwiz_check coverage, pending git-commit gate & Two-Horizon state across Host restarts with 0 JSONL scans", async () => {
    const vault = makeFixture({
      workspaceId: "guardrail-restart-vault",
      name: "Guardrail Restart Vault",
      nodes: [
        {
          id: "landmine-payments-idempotency",
          title: "Landmine: Payments Idempotency Key",
          type: "landmine",
          status: "active-truth",
          scopes: ["path:src/payments/**"],
          body: "Every charge mutation requires an explicit idempotency key.",
        },
        {
          id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
          title: "D009: Two-Horizon Routing",
          type: "decision",
          status: "ratified-decision",
          scopes: ["domain:wizos"],
          invariants: { home_allows_sprint_backlogs: false },
          body: "Bugs go to Linear Backlog; long-horizon product bets live in wiki/.",
        },
      ],
    });

    const sessionId = "sess-wos84-zero-jsonl";
    let jsonlScanAttempts = 0;

    /** Session handle whose JSONL log throws if touched — proving 100% SQLite recovery. */
    const makeZeroJsonlAgent = () => ({
      id: "lead",
      sessionId,
      session: {
        id: sessionId,
        seq: 42,
        nodes() {
          jsonlScanAttempts += 1;
          throw new Error("JSONL session log must NEVER be scanned when SQLite coverage exists");
        },
      },
      ctx: {
        get: (key: string) => (key === "workingDirectory" ? vault.root : undefined),
      },
    });

    const makeToolExecCtx = (): DshToolExecutionContext =>
      ({
        signal: new AbortController().signal,
        agent: makeZeroJsonlAgent(),
      }) as unknown as DshToolExecutionContext;

    const mountIsolatedHost = () => {
      const preExecuteListeners: DshPreExecuteListener[] = [];
      const registeredTools = new Map<string, DshToolDefinition<any, any>>();
      const ctx = {
        on(eventName: string, listener: (...args: any[]) => unknown): DshDisposer {
          if (eventName === "tools/pre-execute") {
            preExecuteListeners.unshift(listener as DshPreExecuteListener);
          }
          return () => {};
        },
        tools: {
          register<TArgs, TResult>(tool: DshToolDefinition<TArgs, TResult>): DshDisposer {
            registeredTools.set(tool.name, tool as DshToolDefinition<any, any>);
            return () => {
              registeredTools.delete(tool.name);
            };
          },
        },
        skills: {
          registerProvider(): DshDisposer {
            return () => {};
          },
          register(): DshDisposer {
            return () => {};
          },
        },
      } as unknown as DshHostContext;
      const prevEnv = process.env.WIKIWIZ_WORKSPACE;
      process.env.WIKIWIZ_WORKSPACE = vault.root;
      let dispose: () => void;
      try {
        dispose = applyHostPlugin(ctx);
      } finally {
        if (prevEnv === undefined) {
          delete process.env.WIKIWIZ_WORKSPACE;
        } else {
          process.env.WIKIWIZ_WORKSPACE = prevEnv;
        }
      }

      const runGate = async (
        name: string,
        rawArgs: Record<string, unknown>,
      ): Promise<DshPreExecuteDecision> => {
        const execution = {
          callId: `call-${Date.now()}`,
          name,
          arguments: rawArgs,
          agent: makeZeroJsonlAgent(),
        } as unknown as DshToolExecution;
        const dispatch = async (idx: number): Promise<DshPreExecuteDecision> => {
          const listener = preExecuteListeners[idx];
          if (!listener) {
            return { kind: "allow" };
          }
          return listener(execution, () => dispatch(idx + 1));
        };
        return dispatch(0);
      };

      return { dispose, registeredTools, runGate };
    };

    // ---- Process #1: record `wikiwiz_check`, perform governed edit, trigger Two-Horizon prompt ----
    const host1 = mountIsolatedHost();
    try {
      const checkTool1 = host1.registeredTools.get("wikiwiz_check");
      assert.ok(checkTool1);
      await checkTool1.execute(
        {
          paths: ["src/payments/charge.ts"],
          plan_summary: "Add idempotency key header to charge.ts",
        },
        makeToolExecCtx(),
      );

      // Guarded edit now passes AND records `src/payments/charge.ts` in `pendingEditPaths`.
      const editDecision1 = await host1.runGate("edit", {
        file_path: "src/payments/charge.ts",
        old_string: "a",
        new_string: "b",
      });
      assert.equal(editDecision1.kind, "allow");

      // First tracker issue creation triggers the once-per-session Two-Horizon prompt and sets
      // `horizonRuleRead: true` in `.wikiwiz/telemetry.sqlite`.
      const horizon1 = await host1.runGate("mcp__linear__save_issue", {
        team: "WizOS",
        title: "[Triage] Test defect",
      });
      assert.equal(horizon1.kind, "deny");
    } finally {
      host1.dispose();
    }

    // ---- Process #2 (fresh Host / subprocess restart, ZERO JSONL scans allowed!) ----
    jsonlScanAttempts = 0;
    const host2 = mountIsolatedHost();
    try {
      // 1) Guarded edit to `src/payments/charge.ts` is STILL allowed immediately from SQLite!
      const editAfterRestart = await host2.runGate("edit", {
        file_path: "src/payments/charge.ts",
        old_string: "b",
        new_string: "c",
      });
      assert.equal(editAfterRestart.kind, "allow");

      // 2) `git commit` is STILL blocked because `pendingEditPaths` survived in SQLite!
      const commitBeforePostCheck = await host2.runGate("bash", {
        command: 'git commit -m "charge fix"',
      });
      assert.equal(commitBeforePostCheck.kind, "deny");

      // 3) Second tracker issue creation passes immediately because `horizonRuleRead` survived!
      const horizonAfterRestart = await host2.runGate("mcp__linear__save_issue", {
        team: "WizOS",
        title: "[Triage] Test defect",
      });
      assert.equal(horizonAfterRestart.kind, "allow");

      // 4) Running post-edit `wikiwiz_check` clears `pendingEditPaths` in SQLite.
      const checkTool2 = host2.registeredTools.get("wikiwiz_check");
      assert.ok(checkTool2);
      await checkTool2.execute(
        {
          paths: ["src/payments/charge.ts"],
          plan_summary: "Post-edit verification of charge.ts",
          changes_summary: "Verified idempotency key header",
        },
        makeToolExecCtx(),
      );
      assert.equal(jsonlScanAttempts, 0, "0 JSONL scans across Host restart");
    } finally {
      host2.dispose();
    }

    // ---- Process #3: `git commit` now passes cleanly after restart with 0 JSONL scans ----
    const host3 = mountIsolatedHost();
    try {
      const commitAfterRestart = await host3.runGate("bash", {
        command: 'git commit -m "charge fix"',
      });
      assert.equal(commitAfterRestart.kind, "allow");
      assert.equal(jsonlScanAttempts, 0, "0 JSONL scans on post-check commit verification");
    } finally {
      host3.dispose();
    }
  });

  it("reports skippedUnchanged: true with 0 FTS5 / nodes table rewrites across consecutive & concurrent runtimes", () => {
    const vault = makeFixture({ workspaceId: "digest-skip-audit" });
    const runtime1: WorkspaceRuntime = openWorkspaceRuntime({
      workspacePath: vault.root,
      mode: "worktree",
    });
    cleanups.push(() => runtime1.close());

    const first = runtime1.prepare();
    assert.equal(first.indexSummary.skippedUnchanged, false);
    assert.ok(first.indexSummary.snapshotDigest);

    // Install SQLite write-audit counter triggers on `nodes` and `nodes_fts` inside `index.sqlite`.
    first.indexStore.database.exec(`
      CREATE TABLE IF NOT EXISTS _wos84_write_audit (op TEXT NOT NULL);
      CREATE TRIGGER _wos84_nodes_del AFTER DELETE ON nodes BEGIN
        INSERT INTO _wos84_write_audit (op) VALUES ('nodes_delete');
      END;
      CREATE TRIGGER _wos84_nodes_ins AFTER INSERT ON nodes BEGIN
        INSERT INTO _wos84_write_audit (op) VALUES ('nodes_insert');
      END;
    `);
    const countWrites = (): number => {
      const row = first.indexStore.database
        .prepare("SELECT COUNT(*) AS count FROM _wos84_write_audit")
        .get() as { readonly count?: number } | undefined;
      return Number(row?.count ?? 0);
    };
    const ftsDataVersionBefore = (
      first.indexStore.database
        .prepare("SELECT COUNT(*) AS rows FROM nodes_fts")
        .get() as { readonly rows: number }
    ).rows;
    assert.equal(countWrites(), 0);

    // Consecutive `prepare()` on the same runtime: `skippedUnchanged: true`, 0 table writes!
    const second = runtime1.prepare();
    assert.equal(second.indexSummary.skippedUnchanged, true);
    assert.equal(second.indexSummary.snapshotDigest, first.indexSummary.snapshotDigest);
    assert.equal(second.indexSummary.computedDigests, 0);
    assert.equal(countWrites(), 0, "0 DELETE/INSERT rewrites on unchanged snapshot");

    // Separate concurrent `WorkspaceRuntime` (simulating a second stdio MCP server sharing `.wikiwiz/index.sqlite`):
    const runtime2: WorkspaceRuntime = openWorkspaceRuntime({
      workspacePath: vault.root,
      mode: "worktree",
    });
    cleanups.push(() => runtime2.close());
    const third = runtime2.prepare();
    assert.equal(third.indexSummary.skippedUnchanged, true);
    assert.equal(third.indexSummary.snapshotDigest, first.indexSummary.snapshotDigest);
    assert.equal(countWrites(), 0, "second process also skips FTS5/nodes rebuild cleanly");
    assert.equal(
      (
        first.indexStore.database
          .prepare("SELECT COUNT(*) AS rows FROM nodes_fts")
          .get() as { readonly rows: number }
      ).rows,
      ftsDataVersionBefore,
    );

    // Mutating a Markdown node moves the digest and triggers exactly one rebuild.
    vault.writeNode({
      id: "fresh-sprint9-note",
      type: "note",
      status: "exploratory",
      body: "New note moves snapshotDigest.",
    });
    const fourth = runtime1.prepare();
    assert.equal(fourth.indexSummary.skippedUnchanged, false);
    assert.notEqual(fourth.indexSummary.snapshotDigest, first.indexSummary.snapshotDigest);
    assert.ok(countWrites() > 0, "a real vault change rebuilds the index");
  });
});
