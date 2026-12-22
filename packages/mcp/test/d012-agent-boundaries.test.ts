/**
 * `D012` agent-tool boundary enforcement over MCP (`D015`).
 *
 * `future-sprint-antigravity-global-mcp-d012-boundaries-and-discovery` recorded the gap: a globally
 * spawned server accepted any `workspace_path` override, so a walled-garden project could read a
 * neighbour's knowledge simply by passing a path. `D015` closes it in `@wikiwiz/mcp`:
 *
 * | server bound to        | override target      | expected |
 * | ---------------------- | -------------------- | -------- |
 * | walled-garden `wall`   | `org`                | denied   |
 * | `inherits` `product`   | its parent `org`     | allowed  |
 * | `inherits` `product`   | unrelated `studio`   | denied   |
 * | `peers` `studio`       | declared peer        | allowed  |
 * | `peers` `studio`       | `wall` (not a peer)  | denied   |
 * | workspace-neutral      | any initialized vault | allowed |
 * | workspace-neutral      | a non-vault folder    | denied   |
 *
 * The same file proves the two scopes stay separate: the human Workspace Switcher (`wikiwiz_ui_*`)
 * keeps roaming every registered vault, and `workspace.commitWiki` is reachable through
 * `wikiwiz_ui_mutate` (but not through the read-only `wikiwiz_ui_query`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createWorkspaceSessionCoverageStore,
  emptyWorkspaceRegistry,
  upsertRegistryWorkspace,
  writeWorkspaceRegistry,
} from "@wikiwiz/runtime";

import {
  GLOBAL_MCP_INSTRUCTIONS,
  WIKIWIZ_MCP_OPEN_TOOL_NAME,
  WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
  createWikiWizMcpServer,
} from "../src/index.js";
import type { JsonRpcSuccessResponse, WikiWizMcpServer } from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault, writeRepoFile } from "./support/vault-fixture.js";
import type { McpTestClient } from "./support/mcp-client.js";
import type { VaultFixture } from "./support/vault-fixture.js";

interface Session {
  readonly server: WikiWizMcpServer;
  readonly client: McpTestClient;
  readonly initializeResult: Readonly<Record<string, unknown>>;
  call(name: string, args: Record<string, unknown>): Promise<{
    readonly text: string;
    readonly isError: boolean;
  }>;
}

async function openSession(
  t: test.TestContext,
  serverOptions: Parameters<typeof createWikiWizMcpServer>[0],
  env: NodeJS.ProcessEnv = {},
  cwd?: string,
): Promise<Session> {
  const server = createWikiWizMcpServer(serverOptions, {
    env,
    ...(cwd !== undefined ? { cwd } : {}),
  });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  const initFrame = (await client.request("initialize", {
    protocolVersion: "2025-03-26",
  })) as JsonRpcSuccessResponse;
  return {
    server,
    client,
    initializeResult: (initFrame.result ?? {}) as Readonly<Record<string, unknown>>,
    async call(name: string, args: Record<string, unknown>) {
      const response = (await client.request("tools/call", {
        name,
        arguments: args,
        _meta: { sessionId: "d012-agent-boundary" },
      })) as JsonRpcSuccessResponse;
      const result = response.result as {
        readonly content: ReadonlyArray<{ readonly text: string }>;
        readonly isError?: boolean;
      };
      return {
        text: result.content.map((block) => block.text).join("\n"),
        isError: result.isError === true,
      };
    },
  };
}

interface BoundarySandbox {
  readonly wall: VaultFixture;
  readonly org: VaultFixture;
  readonly product: VaultFixture;
  readonly studio: VaultFixture;
}

function seedBoundarySandbox(t: test.TestContext): BoundarySandbox {
  const wall = seedVault(t, {
    workspaceId: "ws-wall",
    name: "Wall",
    boundaryMode: "walled-garden",
    nodes: [
      { id: "note-wall-local", title: "Wall local", type: "note", scopes: ["domain:wall"], body: "wall-local secret." },
    ],
  });
  const org = seedVault(t, {
    workspaceId: "ws-org",
    name: "Org",
    role: "org-root",
    boundaryMode: "walled-garden",
    nodes: [
      { id: "note-org-core", title: "Org core", type: "note", scopes: ["domain:org"], body: "org-core policy." },
    ],
  });
  const product = seedVault(t, {
    workspaceId: "ws-product",
    name: "Product",
    boundaryMode: "inherits",
    inheritsFrom: org.dir,
    nodes: [
      { id: "note-product-local", title: "Product local", type: "note", scopes: ["domain:product"], body: "product-local context." },
    ],
  });
  const studio = seedVault(t, {
    workspaceId: "ws-studio",
    name: "Studio",
    boundaryMode: "peers",
    peers: [product.dir],
    nodes: [
      { id: "note-studio-local", title: "Studio local", type: "note", scopes: ["domain:studio"], body: "studio-local context." },
    ],
  });
  return { wall, org, product, studio };
}

test("D012: agent tools honour the active workspace's boundary mode", async (t) => {
  const sandbox = seedBoundarySandbox(t);

  // Walled garden: every cross-vault override is denied, with an actionable reason.
  const wallSession = await openSession(t, { workspacePath: sandbox.wall.dir });
  const wallOverride = await wallSession.call("wikiwiz_search", {
    query: "org-core",
    workspace_path: sandbox.org.dir,
  });
  assert.equal(wallOverride.isError, true);
  assert.match(wallOverride.text, /walled-garden/u);
  assert.match(wallOverride.text, /D012/u);
  // Its own reads are untouched.
  const wallOwn = await wallSession.call("wikiwiz_search", { query: "wall-local" });
  assert.equal(wallOwn.isError, false);
  assert.match(wallOwn.text, /note-wall-local/u);

  // `inherits`: the declared parent is readable...
  const productSession = await openSession(t, { workspacePath: sandbox.product.dir });
  const toParent = await productSession.call("wikiwiz_search", {
    query: "org-core",
    workspace_path: sandbox.org.dir,
  });
  assert.equal(toParent.isError, false, toParent.text);
  assert.match(toParent.text, /note-org-core/u);
  // ...and anything else is not.
  const toStranger = await productSession.call("wikiwiz_search", {
    query: "studio-local",
    workspace_path: sandbox.studio.dir,
  });
  assert.equal(toStranger.isError, true);
  assert.match(toStranger.text, /inherits only from/u);

  // `peers`: the declared peer is readable (non-transitively), an undeclared sibling is not.
  const studioSession = await openSession(t, { workspacePath: sandbox.studio.dir });
  const toPeer = await studioSession.call("wikiwiz_search", {
    query: "product-local",
    workspace_path: sandbox.product.dir,
  });
  assert.equal(toPeer.isError, false, toPeer.text);
  assert.match(toPeer.text, /note-product-local/u);
  const toWall = await studioSession.call("wikiwiz_search", {
    query: "wall-local",
    workspace_path: sandbox.wall.dir,
  });
  assert.equal(toWall.isError, true);
  assert.match(toWall.text, /peers_transitive_traversal=false/u);

  // An explicit override naming the active vault itself is always fine.
  const sameVault = await studioSession.call("wikiwiz_search", {
    query: "studio-local",
    workspace_path: sandbox.studio.dir,
  });
  assert.equal(sameVault.isError, false, sameVault.text);
  assert.match(sameVault.text, /note-studio-local/u);
});

test("D015: a workspace-neutral global server binds per call and rejects non-vault targets", async (t) => {
  const sandbox = seedBoundarySandbox(t);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "d015-neutral-"));
  t.after(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  const neutral = await openSession(t, { workspacePath: scratch }, {});
  assert.equal(neutral.server.workspacePath, null);

  // No pin, so the harness-supplied project wins — including a walled-garden vault it is *inside*.
  const bound = await neutral.call("wikiwiz_search", {
    query: "org-core",
    workspace_path: sandbox.org.dir,
  });
  assert.equal(bound.isError, false, bound.text);
  assert.match(bound.text, /note-org-core/u);

  // A folder that is not a vault is refused rather than silently probed.
  const nonVault = fs.mkdtempSync(path.join(os.tmpdir(), "d015-nonvault-"));
  t.after(() => {
    fs.rmSync(nonVault, { recursive: true, force: true });
  });
  const rejected = await neutral.call("wikiwiz_search", {
    query: "anything",
    workspace_path: nonVault,
  });
  assert.equal(rejected.isError, true);
  assert.match(rejected.text, /not an initialized WikiWiz vault/u);
});

test("workspace.commitWiki is exposed through wikiwiz_ui_mutate and rejected by wikiwiz_ui_query", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "ws-commit",
    name: "Commit",
    nodes: [
      {
        id: "note-commit-base",
        title: "Base",
        type: "note",
        scopes: ["domain:commit"],
        body: "Seed node.",
      },
    ],
  });
  // A freshly captured/ ratified Markdown file that is not yet committed.
  writeRepoFile(
    vault.dir,
    "wiki/notes/note-uncommitted.md",
    [
      "---",
      "id: note-uncommitted",
      "type: note",
      "status: exploratory",
      "owners: [john]",
      "scopes:",
      "  - domain:commit",
      "---",
      "",
      "# Uncommitted note",
      "",
      "Written by the Inbox but never synced.",
      "",
    ].join("\n"),
  );

  const session = await openSession(t, { workspacePath: vault.dir, uiApps: "always" }, {});

  const mutated = (await session.client.request("tools/call", {
    name: "wikiwiz_ui_mutate",
    arguments: {
      id: "commit-1",
      method: "workspace.commitWiki",
      params: { workspacePath: vault.dir, dryRun: true },
    },
  })) as JsonRpcSuccessResponse;
  const mutation = mutated.result as {
    readonly content: ReadonlyArray<{ readonly text: string }>;
    readonly structuredContent?: {
      readonly response?: {
        ok: boolean;
        result?: { dryRun: boolean; committedPaths: string[]; targetRef: string };
      };
    };
    readonly isError?: boolean;
  };
  assert.notEqual(mutation.isError, true, mutation.content[0]?.text);
  assert.equal(mutation.content[0]?.text, "ok");
  const envelope = mutation.structuredContent?.response;
  assert.ok(envelope);
  assert.equal(envelope.ok, true, JSON.stringify(envelope));
  assert.equal(envelope.result?.dryRun, true);
  assert.equal(envelope.result?.committedPaths.includes("wiki/notes/note-uncommitted.md"), true);
  assert.match(envelope.result?.targetRef ?? "", /refs\/heads/u);

  // The read-only bridge must refuse the mutating method.
  const viaQuery = (await session.client.request("tools/call", {
    name: "wikiwiz_ui_query",
    arguments: { id: "commit-2", method: "workspace.commitWiki", params: {} },
  })) as JsonRpcSuccessResponse;
  const queryResult = viaQuery.result as {
    readonly content: ReadonlyArray<{ readonly text: string }>;
    readonly structuredContent?: {
      readonly response?: {
        ok: boolean;
        error?: { code: string; message: string };
      };
    };
    readonly isError?: boolean;
  };
  const queryEnvelope = queryResult.structuredContent?.response;
  assert.ok(queryEnvelope);
  assert.equal(queryEnvelope.ok, false);
  assert.equal(queryEnvelope.error?.code, "BAD_REQUEST");
  assert.match(queryEnvelope.error?.message ?? "", /wikiwiz_ui_mutate/u);
  assert.match(queryResult.content[0]?.text ?? "", /BAD_REQUEST/u);
  // The UI bridge is not subject to the agent-tool boundary: the human switcher keeps its reach.
  assert.equal(session.server.workspacePath, fs.realpathSync(vault.dir));
});

test("D015 / WOS-106: global --workspace-registry server stays workspace-neutral for agent tools, writes per-vault SQLite coverage, and keeps the UI switcher live", async (t) => {
  const org = seedVault(t, {
    workspaceId: "ws-reg-org",
    name: "Registry Org",
    role: "org-root",
    boundaryMode: "walled-garden",
    nodes: [
      { id: "note-reg-org", title: "Reg Org", type: "note", scopes: ["domain:org"], body: "org-root truth." },
    ],
  });
  const wall = seedVault(t, {
    workspaceId: "ws-reg-wall",
    name: "Registry Wall",
    boundaryMode: "walled-garden",
    nodes: [
      {
        id: "landmine-reg-wall-src",
        title: "Wall src guardrail",
        type: "landmine",
        scopes: ["path:src/**"],
        body: "Always check wall src before mutating.",
      },
    ],
    files: { "src/wall.ts": "export const wall = true;\n" },
  });
  const product = seedVault(t, {
    workspaceId: "ws-reg-product",
    name: "Registry Product",
    boundaryMode: "inherits",
    inheritsFrom: org.dir,
    nodes: [
      {
        id: "landmine-reg-product-src",
        title: "Product src guardrail",
        type: "landmine",
        scopes: ["path:src/**"],
        body: "Always check product src before mutating.",
      },
    ],
    files: { "src/product.ts": "export const product = true;\n" },
  });

  const nonVaultCwd = fs.mkdtempSync(path.join(os.tmpdir(), "wos106-plugin-cwd-"));
  const registryDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos106-registry-"));
  t.after(() => {
    fs.rmSync(nonVaultCwd, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  });
  const registryPath = path.join(registryDir, "registry.json");

  // Register `wall` first and `product` second so `product` has the newer `updatedAt` timestamp
  // and `resolveMcpWorkspace` selects `product` under `source: "registry"`.
  let registry = emptyWorkspaceRegistry();
  registry = upsertRegistryWorkspace(registry, {
    workspaceId: "ws-reg-wall",
    workspacePath: wall.dir,
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  registry = upsertRegistryWorkspace(registry, {
    workspaceId: "ws-reg-product",
    workspacePath: product.dir,
    updatedAt: "2026-01-02T00:00:00.000Z",
  });
  writeWorkspaceRegistry(registry, registryPath);

  // 1. Spawned from a non-vault directory (like `~/.gemini/config/plugins/wikiwiz/`), the global
  //    server stays workspace-neutral for agent tools while retaining `product` as the UI default.
  const globalSession = await openSession(
    t,
    { workspaceRegistryPath: registryPath, uiApps: "always" },
    {},
    nonVaultCwd,
  );
  assert.equal(globalSession.server.workspace.source, "registry");
  assert.equal(globalSession.server.workspace.workspacePath, fs.realpathSync(product.dir));
  assert.equal(globalSession.server.workspacePath, null);
  assert.equal(globalSession.initializeResult["instructions"], GLOBAL_MCP_INSTRUCTIONS);

  // Without `workspace_path`, an agent call fails loudly rather than silently targeting `product`.
  const missingWorkspace = await globalSession.call("wikiwiz_search", { query: "guardrail" });
  assert.equal(missingWorkspace.isError, true);
  assert.match(missingWorkspace.text, /workspace_path/u);

  // Both the walled-garden vault (`wall`) and the inherits vault (`product`) are served cleanly
  // through the same global server, while non-vault folders remain rejected.
  const wallSearch = await globalSession.call("wikiwiz_search", {
    query: "Wall src guardrail",
    workspace_path: wall.dir,
  });
  assert.equal(wallSearch.isError, false, wallSearch.text);
  assert.match(wallSearch.text, /landmine-reg-wall-src/u);

  const productSearch = await globalSession.call("wikiwiz_search", {
    query: "Product src guardrail",
    workspace_path: product.dir,
  });
  assert.equal(productSearch.isError, false, productSearch.text);
  assert.match(productSearch.text, /landmine-reg-product-src/u);

  const nonVaultRejected = await globalSession.call("wikiwiz_search", {
    query: "anything",
    workspace_path: nonVaultCwd,
  });
  assert.equal(nonVaultRejected.isError, true);
  assert.match(nonVaultRejected.text, /not an initialized WikiWiz vault/u);

  // 2. Durable per-workspace SQLite ledgers: `wikiwiz_check` and `node_read` write coverage strictly
  //    into the target vault's `.wikiwiz/telemetry.sqlite` (`session:active` + session key).
  const wallCheck = await globalSession.call("wikiwiz_check", {
    paths: ["src/wall.ts"],
    plan_summary: "edit wall src",
    workspace_path: wall.dir,
  });
  assert.equal(wallCheck.isError, false, wallCheck.text);
  assert.match(wallCheck.text, /landmine-reg-wall-src/u);

  const wallRead = await globalSession.call("node_read", {
    node_id: "landmine-reg-wall-src",
    resolution: "L1",
    workspace_path: wall.dir,
  });
  assert.equal(wallRead.isError, false, wallRead.text);

  const wallStore = createWorkspaceSessionCoverageStore(wall.dir);
  const productStoreBefore = createWorkspaceSessionCoverageStore(product.dir);
  try {
    const wallActive = wallStore.readCoverage("session:active");
    assert.ok(wallActive !== null, "wall check must persist session:active in wall telemetry.sqlite");
    assert.equal((wallActive.coveredPaths ?? []).includes("src/wall.ts"), true);
    assert.equal((wallActive.inspectedNodeIds ?? []).includes("landmine-reg-wall-src"), true);

    const productActiveBefore = productStoreBefore.readCoverage("session:active");
    assert.equal(
      productActiveBefore,
      null,
      "wall check must not leak coverage into product telemetry.sqlite",
    );
  } finally {
    wallStore.close();
    productStoreBefore.close();
  }

  const productCheck = await globalSession.call("wikiwiz_check", {
    paths: ["src/product.ts"],
    plan_summary: "edit product src",
    workspace_path: product.dir,
  });
  assert.equal(productCheck.isError, false, productCheck.text);
  assert.match(productCheck.text, /landmine-reg-product-src/u);

  const productStoreAfter = createWorkspaceSessionCoverageStore(product.dir);
  const wallStoreAfter = createWorkspaceSessionCoverageStore(wall.dir);
  try {
    const productActive = productStoreAfter.readCoverage("session:active");
    assert.ok(
      productActive !== null,
      "product check must persist session:active in product telemetry.sqlite",
    );
    assert.equal((productActive.coveredPaths ?? []).includes("src/product.ts"), true);
    assert.equal((productActive.coveredPaths ?? []).includes("src/wall.ts"), false);

    const wallActiveAfter = wallStoreAfter.readCoverage("session:active");
    assert.equal((wallActiveAfter?.coveredPaths ?? []).includes("src/product.ts"), false);
  } finally {
    productStoreAfter.close();
    wallStoreAfter.close();
  }

  // 3. The human MCP Apps UI Switcher keeps its default landing vault and lists every registered repo.
  const opened = (await globalSession.client.request("tools/call", {
    name: WIKIWIZ_MCP_OPEN_TOOL_NAME,
    arguments: {},
  })) as JsonRpcSuccessResponse;
  const openResult = opened.result as {
    structuredContent?: { workspacePath?: string };
  };
  assert.equal(openResult.structuredContent?.workspacePath, fs.realpathSync(product.dir));

  const uiStatus = (await globalSession.client.request("tools/call", {
    name: WIKIWIZ_MCP_UI_QUERY_TOOL_NAME,
    arguments: { id: "status-1", method: "workspace.status", params: {} },
  })) as JsonRpcSuccessResponse;
  const statusPayload = uiStatus.result as {
    structuredContent?: {
      response?: {
        ok: boolean;
        result?: {
          currentWorkspace?: { workspaceId?: string };
          availableWorkspaces?: ReadonlyArray<{ workspaceId: string }>;
        };
      };
    };
  };
  assert.equal(statusPayload.structuredContent?.response?.ok, true);
  assert.equal(
    statusPayload.structuredContent?.response?.result?.currentWorkspace?.workspaceId,
    "ws-reg-product",
  );
  const availableIds = (
    statusPayload.structuredContent?.response?.result?.availableWorkspaces ?? []
  ).map((ws) => ws.workspaceId);
  assert.equal(availableIds.includes("ws-reg-wall"), true);
  assert.equal(availableIds.includes("ws-reg-product"), true);

  // 4. Starting the exact same `--workspace-registry` server *inside* a walled-garden repo `cwd`
  //    binds to that repo (`source: "cwd"`) and keeps strict `D012` cross-vault denial intact.
  const boundWallSession = await openSession(
    t,
    { workspaceRegistryPath: registryPath, uiApps: "always" },
    {},
    wall.dir,
  );
  assert.equal(boundWallSession.server.workspace.source, "cwd");
  assert.equal(boundWallSession.server.workspacePath, fs.realpathSync(wall.dir));
  const blockedCrossRead = await boundWallSession.call("wikiwiz_search", {
    query: "Product src guardrail",
    workspace_path: product.dir,
  });
  assert.equal(blockedCrossRead.isError, true);
  assert.match(blockedCrossRead.text, /walled-garden/u);
  assert.match(blockedCrossRead.text, /D012/u);
});
