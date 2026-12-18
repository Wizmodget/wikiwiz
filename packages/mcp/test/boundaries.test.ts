/**
 * `D012` four-vault boundary isolation over MCP, with **zero `$DSH_HOME`** (`WOS-90`).
 *
 * Four real Git vaults model the whole boundary matrix:
 *
 * | vault     | boundary      | edge            | must see                      |
 * | --------- | ------------- | --------------- | ----------------------------- |
 * | `wall`    | walled-garden | —               | only its own nodes            |
 * | `org`     | walled-garden | —               | only its own nodes            |
 * | `product` | inherits      | → `org`         | its own + `org`'s local layer |
 * | `studio`  | peers         | → `product`     | its own + `product`'s local   |
 *
 * The last row is the important one: `peers_transitive_traversal=false` means `studio` must **not**
 * inherit `org`'s nodes through `product`. Every server is constructed with an empty environment
 * (`env: {}`), so nothing here can depend on `$DSH_HOME`, `$WIKIWIZ_HOME`, or `$WIKIWIZ_WORKSPACE`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createWikiWizMcpServer } from "../src/index.js";
import type { JsonRpcSuccessResponse, WikiWizMcpServer } from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";
import type { VaultFixture } from "./support/vault-fixture.js";
import type { McpTestClient } from "./support/mcp-client.js";

interface VaultSession {
  readonly server: WikiWizMcpServer;
  readonly client: McpTestClient;
  search(query: string): Promise<string>;
  nodeRead(nodeId: string): Promise<boolean>;
}

async function openSession(t: test.TestContext, vault: VaultFixture): Promise<VaultSession> {
  // `env: {}` is the "zero $DSH_HOME" guarantee: workspace resolution gets an explicit
  // `workspacePath` and must not consult any host environment to find the vault.
  const server = createWikiWizMcpServer({ workspacePath: vault.dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  await client.request("initialize", { protocolVersion: "2025-03-26" });
  return {
    server,
    client,
    async search(query: string): Promise<string> {
      const response = (await client.request("tools/call", {
        name: "wikiwiz_search",
        arguments: { query, limit: 10 },
        _meta: { sessionId: "boundary-session" },
      })) as JsonRpcSuccessResponse;
      const result = response.result as {
        readonly content: ReadonlyArray<{ readonly text: string }>;
        readonly isError?: boolean;
      };
      assert.notEqual(result.isError, true, `search failed: ${JSON.stringify(result)}`);
      return result.content.map((block) => block.text).join("\n");
    },
    async nodeRead(nodeId: string): Promise<boolean> {
      const response = (await client.request("tools/call", {
        name: "node_read",
        arguments: { node_id: nodeId, resolution: "L0" },
        _meta: { sessionId: "boundary-session" },
      })) as JsonRpcSuccessResponse;
      const result = response.result as {
        readonly content: ReadonlyArray<{ readonly text: string }>;
        readonly isError?: boolean;
      };
      assert.notEqual(result.isError, true, `node_read failed: ${JSON.stringify(result)}`);
      const text = result.content.map((block) => block.text).join("\n");
      return text.includes("# node_read:") && !text.includes("not found in the canonical");
    },
  };
}

test("D012 boundary matrix: walled-garden, inherits, peers (non-transitive) with zero $DSH_HOME", async (t) => {
  const savedDshHome = process.env["DSH_HOME"];
  delete process.env["DSH_HOME"];
  t.after(() => {
    if (savedDshHome !== undefined) {
      process.env["DSH_HOME"] = savedDshHome;
    }
  });

  // 1. The isolated walled-garden vault.
  const wall = seedVault(t, {
    workspaceId: "ws-wall",
    name: "Wall",
    boundaryMode: "walled-garden",
    nodes: [
      {
        id: "note-wall-local",
        title: "Wall local note",
        type: "note",
        scopes: ["domain:wall"],
        body: "Only this vault may read this wall-local content.",
      },
    ],
  });

  // 2. The parent org vault.
  const org = seedVault(t, {
    workspaceId: "ws-org",
    name: "Org",
    role: "org-root",
    boundaryMode: "walled-garden",
    nodes: [
      {
        id: "note-org-core",
        title: "Org core note",
        type: "note",
        scopes: ["domain:org"],
        body: "The org-core policy every product workspace inherits.",
      },
    ],
  });

  // 3. The child product vault (`inherits_from` the org).
  const product = seedVault(t, {
    workspaceId: "ws-product",
    name: "Product",
    boundaryMode: "inherits",
    inheritsFrom: org.dir,
    nodes: [
      {
        id: "note-product-local",
        title: "Product local note",
        type: "note",
        scopes: ["domain:product"],
        body: "Product-local context that peers may read as a local layer.",
      },
    ],
  });

  // 4. The peer studio vault (`peers` the product, which itself inherits the org).
  const studio = seedVault(t, {
    workspaceId: "ws-studio",
    name: "Studio",
    boundaryMode: "peers",
    peers: [product.dir],
    nodes: [
      {
        id: "note-studio-local",
        title: "Studio local note",
        type: "note",
        scopes: ["domain:studio"],
        body: "Studio-local context.",
      },
    ],
  });

  const wallSession = await openSession(t, wall);
  const orgSession = await openSession(t, org);
  const productSession = await openSession(t, product);
  const studioSession = await openSession(t, studio);

  // Every server resolved its vault with an empty environment.
  for (const session of [wallSession, orgSession, productSession, studioSession]) {
    assert.notEqual(session.server.workspacePath, null);
    assert.equal(session.server.workspace.source, "option");
  }

  // 1. `walled-garden`: sees only its own node — never a sibling vault's.
  const wallText = await wallSession.search("wall");
  assert.equal(wallText.includes("note-wall-local"), true);
  assert.equal(wallText.includes("note-org-core"), false);
  assert.equal(wallText.includes("note-product-local"), false);
  assert.equal(wallText.includes("note-studio-local"), false);

  // 2. `walled-garden` org: never sees a child or peer vault's local layer.
  const orgText = await orgSession.search("org");
  assert.equal(orgText.includes("note-org-core"), true);
  assert.equal(orgText.includes("note-product-local"), false);
  assert.equal(orgText.includes("note-studio-local"), false);

  // 3. `inherits`: sees its own node *and* the org's local layer...
  const productLocal = await productSession.search("product");
  assert.equal(productLocal.includes("note-product-local"), true);
  assert.equal(productLocal.includes("note-studio-local"), false);
  assert.equal(productLocal.includes("note-wall-local"), false);

  const productInherited = await productSession.search("org");
  assert.equal(productInherited.includes("note-org-core"), true);
  // The inherited node is a first-class read target inside the child vault...
  assert.equal(await productSession.nodeRead("note-org-core"), true);
  // ...and stays invisible to a walled-garden sibling.
  assert.equal(await wallSession.nodeRead("note-org-core"), false);

  // 4. `peers`: sees the peer's *local* layer...
  const studioLocal = await studioSession.search("studio");
  assert.equal(studioLocal.includes("note-studio-local"), true);
  assert.equal(studioLocal.includes("note-org-core"), false);
  assert.equal(studioLocal.includes("note-wall-local"), false);

  const studioPeer = await studioSession.search("product");
  assert.equal(studioPeer.includes("note-product-local"), true);
  assert.equal(await studioSession.nodeRead("note-product-local"), true);
  assert.equal(await studioSession.nodeRead("note-org-core"), false);
  // ...and never the peer's *inherited* layer (`peers_transitive_traversal=false`).
  assert.equal(studioPeer.includes("note-org-core"), false);
  assert.equal((await studioSession.search("org")).includes("note-org-core"), false);

  // A peer's inherited layer stays invisible even when queried by its exact id prefix.
  const studioOrgProbe = await studioSession.search("core");
  assert.equal(studioOrgProbe.includes("note-org-core"), false);
});

test("an explicit non-vault workspace path degrades to vault-less mode instead of borrowing a vault", async (t) => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "wos90-nonvault-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const server = createWikiWizMcpServer({ workspacePath: dir }, { env: {} });
  t.after(async () => {
    await server.close();
  });
  assert.equal(server.workspacePath, null);
  assert.equal(server.workspace.source, "option");

  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });
  const init = (await client.request("initialize", {})) as JsonRpcSuccessResponse;
  // `D015`: a workspace-neutral (vault-less) server now explains the *global* contract instead of
  // injecting one repository's Turn-1 map, and never leaks another vault's guardrails.
  const instructions = (init.result as { instructions?: string }).instructions;
  assert.equal(typeof instructions, "string");
  assert.match(String(instructions), /wikiwiz_capture/u);
  assert.match(String(instructions), /proposals_submit/u);
  assert.doesNotMatch(String(instructions), /landmine-/u);
});
