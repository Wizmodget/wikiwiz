import assert from "node:assert/strict";
import test from "node:test";

import {
  createWikiWizMcpServer,
  type JsonRpcSuccessResponse,
} from "../src/index.js";
import { connectClient } from "./support/mcp-client.js";
import { seedVault } from "./support/vault-fixture.js";

test("prompts/get wikiwiz-protocol replaces retired context_compile with wikiwiz_check (include_context: true)", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "home",
        title: "Fixture home",
        type: "note",
        body: "# Home\n\nPrompt verification fixture.",
        scopes: ["domain:home"],
      },
    ] as never,
  });
  const server = createWikiWizMcpServer(
    { workspacePath: vault.dir },
    { env: {}, serverSessionId: "tripwire-prompt-test" },
  );
  t.after(async () => {
    await server.close();
  });
  const client = connectClient(server);
  t.after(async () => {
    await client.close();
  });

  await client.request("initialize", {
    protocolVersion: "2025-11-25",
    clientInfo: { name: "tripwire-prompt-test", version: "1.0.0" },
  });

  const frame = (await client.request("prompts/get", {
    name: "wikiwiz-protocol",
  })) as JsonRpcSuccessResponse;
  assert.ok(frame && "result" in frame, `expected success frame, got ${JSON.stringify(frame)}`);

  const result = frame.result as {
    messages?: Array<{ role: string; content: { type: string; text?: string } }>;
  };
  const promptText = (result.messages ?? [])
    .map((m) => (m.content.type === "text" ? (m.content.text ?? "") : ""))
    .join("\n");

  assert.ok(promptText.length > 0, "wikiwiz-protocol prompt must return non-empty text");
  assert.equal(
    promptText.includes("context_compile"),
    false,
    "wikiwiz-protocol must not reference retired context_compile",
  );
  assert.match(promptText, /wikiwiz_check.*include_context:\s*true/u);
});
